// delivery ▸ git-credentials — 본인(me/*)·게이트웨이(org/*) git 자격 등록·조회·삭제(#540/#1077).
import type { Capability } from "../types.js";
import { z } from "zod";
import { HttpError } from "../rest-util.js";
import type { LivelyUser } from "../../context.js";
import { reachableMemberHome } from "../../terminal/terminal-sessions.js";
import {
  GATEWAY_OWNER, memberOwner, listGitCredentialsPublic, setSshCredential, setHttpsCredential, deleteGitCredential, generateSshKeypair, leaseGitSecretForNode,
  type GitCredentialPublic
} from "../../org/credentials/git-credential-store.js";
// #1077 등록 직후 홈 즉시 반영 — materialize(홈 쓰기) + 그 멤버의 격리 계정 해소(ready·provisioned·osUser).
import { materializeMemberGit } from "../../org/credentials/git-credential-materialize-gateway.js";   // #2165 — DB 를 타는 조각은 게이트웨이 모듈에
import { secretsEnabled } from "../../org/credentials/secret-box.js";
import {
  connectedGithubLease, githubConnectFits, gitOriginOf, localGitLeaseDenial, localGitLeaseOf, sandboxGitSeat, type LocalGitLease, type LocalGitLeaseSource,
} from "../../org/credentials/git-credential-lease.js";
import { githubConnectToken } from "../../org/credentials/github-connect-lease.js";
import { resolveRepoInject, hostOf } from "../../project/project-provision.js";
import { logger } from "../../log.js";
import { actorOf, restOnly, restRead, str } from "./shared.js";

// git 자격 등록(#540) 입력 파싱·적용 — self(me/*)·gateway(org/*)·에이전트(capabilities/agent-git) 공용. SSH 는 박스가 키페어 생성(개인키 박스밖 유출 없음),
//  HTTPS 는 토큰. 시크릿은 secret-box 봉투 암호화로 DB 저장(secretsEnabled 아니면 503 — 평문 저장 금지).
const GIT_HOST_RE = /^[a-z0-9.-]{1,253}$/;
export function parseGitHost(input: Record<string, unknown>): string {
  const raw = (input.host === undefined || input.host === null || String(input.host).trim() === "") ? "github.com" : String(input.host).trim().toLowerCase();
  if (!GIT_HOST_RE.test(raw)) throw new HttpError(400, "git 호스트명 형식이 올바르지 않습니다 (예: github.com)");
  return raw;
}
export async function applyGitCredential(owner: string, input: Record<string, unknown>, actor: string): Promise<{ credential: GitCredentialPublic; public_key?: string }> {
  if (!secretsEnabled()) throw new HttpError(503, "CONNECTOR_SECRET_KEY 가 설정되지 않아 자격을 저장할 수 없습니다 — 관리자에게 게이트웨이 env(CONNECTOR_SECRET_KEY) 설정을 요청하세요.");
  const host = parseGitHost(input);
  const kind = str(input.kind, "kind", 10).trim();
  const label = input.label === undefined || input.label === null ? null : str(input.label, "label", 200).trim();
  if (kind === "ssh") {
    // SSH: 박스가 ed25519 키페어 생성 — 개인키는 DB(암호화)에만, 공개키만 반환·저장(사용자가 GitHub 에 등록).
    const kp = await generateSshKeypair(`${owner}@lively-box`);
    const credential = await setSshCredential(owner, host, { publicKey: kp.publicKey, privateKey: kp.privateKey, label }, actor);
    return { credential, public_key: kp.publicKey };
  }
  if (kind === "https") {
    const token = str(input.token, "token", 4000);
    if (!token.trim()) throw new HttpError(400, "HTTPS 토큰이 필요합니다");
    const username = input.username === undefined || input.username === null ? null : str(input.username, "username", 200).trim();
    const credential = await setHttpsCredential(owner, host, { username, token, label }, actor);
    return { credential };
  }
  throw new HttpError(400, "kind 는 ssh|https 여야 합니다");
}

// 등록·삭제 직후 그 멤버의 격리 홈에 즉시 반영(#1077) — SSH 키의 일이다. HTTPS 토큰은 git 이 쓸 때 서버에 물으므로(#6807) 반영할 것이 없고,
//  키트가 아직 옛것인 홈에만 종전처럼 적는다. materialize 는 세션이 아니라 **홈**(~/.ssh·~/.lively)에 쓰고
//  그 멤버의 모든 세션이 같은 홈을 보므로, 이미 열려 있는 세션에서도 다음 git 호출부터 바로 먹는다(재접속 불요).
//  createSession 에도 같은 호출이 있다(세션 시작 시 최신 DB 상태로 재생성) — 여기는 세션이 떠 있는 동안의 변경을 메운다.
//  best-effort: 손댈 홈이 없으면(비-Linux 개발박스 · 아직 세션을 연 적 없는 멤버) 조용히 건너뛴다. 실패해도 DB 등록 자체는 성립하고
//  다음 세션에서 어차피 반영되므로, 여기서 던져 등록을 실패로 만들지 않는다.
//  evenIfEmpty: 삭제 경로에서만 true — 마지막 자격을 지웠을 때도 홈에 뿌려둔 키를 거두기 위해서다(자격 0건이면
//  materialize 가 기본적으로 no-op 이라, 안 주면 "지웠는데 홈에선 계속 쓸 수 있는" 상태가 남는다).
async function syncMemberGitHome(memberId: string, evenIfEmpty = false): Promise<void> {
  try {
    const osUser = await reachableMemberHome(memberId);
    if (osUser) await materializeMemberGit(osUser, memberId, { evenIfEmpty });
  } catch (e) {
    console.warn(`[git-credential] 홈 즉시 반영 실패(${memberId}) — 등록은 성립, 다음 세션에서 반영됨:`, (e as Error)?.message ?? e);
  }
}

/** 이 자리(scheme://host:port)로 등록된 레포가 있나 — 기본 포트가 아닌 자리에 토큰을 내줄지 가른다. */
async function originRegistered(origin: string): Promise<boolean> {
  const { repoGitUrls } = await import("../../domainmap/core/repos.js");
  return (await repoGitUrls()).some((url) => gitOriginOf(url) === origin);
}

export const gitCredentialCapabilities: Capability[] = [
  // ── git 자격(#540) — 레포 클론·세션 git 용 SSH/HTTPS 자격. 본인 자가등록(me/*, 인증만) + 게이트웨이 머신계정(org/*, admin). ──
  //  provision 클론은 요청 멤버 자격(없으면 gateway)을 주입, 세션 안 git 은 SSH 키를 멤버 홈에서, HTTPS 토큰을 아래 리스로 받는다.
  //  #1077: me_* 를 MCP 에도 노출(mcp=true) + 등록·삭제 직후 즉시 materialize.
  //   그 전엔 웹 UI 가 유일한 표면이라, 세션 안에서 클론이 막힌 사람은 브라우저로 나가 등록하고 **세션을 새로 떠야** 했다
  //   (materialize 가 createSession 에만 있었으므로). 그 왕복 때문에 실사용에선 셸 `ssh-keygen` 으로 홈에 키를 직접
  //   만드는 우회가 나왔고 — 되긴 되지만 자격이 DB 밖이라 관리탭·회수·재프로비저닝 복원에서 전부 빠졌다.
  //   → 에이전트가 세션 안에서 대행하고 그 자리에서 반영되게 한다. input 스키마는 #923 규약(helper 통째전달은 손선언).
  restRead("me_git_credential_get", "내 git 인증 조회",
    "현재 로그인한 구성원의 등록된 git 자격(호스트·종류·SSH 공개키·존재 플래그)을 반환한다 — 시크릿(개인키·토큰)은 절대 반환하지 않는다.",
    [{ method: "GET", paths: ["/api/ui/me/git-credential"], parse: () => ({}) }],
    async (_input: unknown, user: LivelyUser) => {
      const userId = user?.userId;
      if (!userId) throw new HttpError(401, "인증이 필요합니다");
      return { credentials: await listGitCredentialsPublic(memberOwner(userId)), encryption_ready: secretsEnabled() };
    }, true),
  restRead("me_git_credential_set", "내 git 인증 등록",
    "본인 git 자격을 등록한다. kind=ssh 면 박스가 키페어를 생성해 공개키를 반환(개인키는 박스밖 유출 없음), kind=https 면 토큰을 저장. host 기본 github.com. " +
    "격리 박스면 이미 열려 있는 세션에서도 바로 쓰인다. HTTPS 토큰은 내 컴퓨터의 격리 실행에서도 쓰이고, gh 도 github.com 토큰을 쓴다 — ⚠ kind=ssh 는 새 키페어라, 반환된 공개키를 그 호스트(GitHub·GitLab) 계정에 등록해야 인증이 선다.",
    [{ method: "POST", paths: ["/api/ui/me/git-credential"], parse: (req) => req.body ?? {} }],
    async (input: Record<string, unknown>, user: LivelyUser) => {
      const userId = user?.userId;
      if (!userId) throw new HttpError(401, "인증이 필요합니다");
      const res = await applyGitCredential(memberOwner(userId), input, actorOf(user));
      await syncMemberGitHome(userId);
      return res;
    }, true, {
      // 필드는 applyGitCredential/parseGitHost 가 읽는다(핸들러가 input 을 통째로 넘김) — 거기 바뀌면 여기도 같이(#923 규약4).
      kind: z.enum(["ssh", "https"]).describe("ssh=박스가 ed25519 키페어 생성·공개키 반환(개인키는 박스 밖으로 안 나감) / https=토큰 저장"),
      host: z.string().optional().describe("git 호스트(기본 github.com) — 예: git.example.com"),
      label: z.string().optional().describe("자격 라벨(메모용)"),
      token: z.string().optional().describe("kind=https 일 때 필수 — 개인 액세스 토큰(봉투 암호화 저장)"),
      username: z.string().optional().describe("kind=https 일 때 사용자명(선택)"),
    }),
  restRead("me_git_credential_delete", "내 git 인증 삭제",
    "본인 git 자격을 삭제한다(host 지정, 기본 github.com). 이미 열려 있는 세션에서도 곧바로 쓰이지 않는다(SSH 키는 박스의 내 홈에서 거두고, HTTPS 토큰은 더 내주지 않는다).",
    [{ method: "POST", paths: ["/api/ui/me/git-credential/delete"], parse: (req) => req.body ?? {} }],
    async (input: Record<string, unknown>, user: LivelyUser) => {
      const userId = user?.userId;
      if (!userId) throw new HttpError(401, "인증이 필요합니다");
      const deleted = await deleteGitCredential(memberOwner(userId), parseGitHost(input));
      await syncMemberGitHome(userId, true); // 마지막 한 건을 지운 경우까지 홈에서 거둔다
      return { deleted };
    }, true, {
      host: z.string().optional().describe("삭제할 자격의 git 호스트(기본 github.com) — parseGitHost 가 읽는다"),
    }),
  // ── 리스 — 본인 HTTPS 토큰을 그 사람의 로컬 도구(lively_local_repo_* · `lively repo`)와 샌드박스 안의 git · gh 에게 내준다. ──
  //  누가 · 무엇을 받는지와 그 까닭은 org/credentials/git-credential-lease.ts 머리말. 요지:
  //   · **REST 전용**(mcp:false) — AI 가 부르는 도구가 아니다. 로컬 도구가 git 을 띄우기 직전에(kit/cli/repo-worktree-core.mjs gitAuthEnv),
  //     샌드박스의 git 은 자격이 필요해진 순간에(kit/cli/lively-credential.mjs) 부른다. 받은 값은 그 한 번에만 쓰고 파일 · 출력에 남기지 않는다.
  //   · 본인 것만 — 레지스트리 주소 + 자격 정책은 노드 provision 과 같은 관문(resolveRepoInject → leaseGitSecretForNode "member")을 탄다.
  //     여기서 getGitSecret · resolveGitSecret 을 직접 부르면 조직 자격이 개인 머신으로 샌다.
  //   · 응답이 곧 시크릿이다. REST 호출은 호출 기록(mcp_call_log)에 남지 않는다 — 내준 사실(누가 · 어느 레포나 자리 · 어느 열쇠로)만 아래 감사 로그로 남긴다.
  //  POST 인 까닭: 시크릿을 담은 응답이 GET 캐시 · 주소 기록에 실리지 않게. 저장소를 바꾸지 않으므로 mutates:false(읽기전용 세션도 레포를 읽는다).
  {
    name: "me_git_credential_lease", title: "내 git 토큰 받기(로컬 도구 · 샌드박스 전용)",
    description: "git 이 쓸 **내** HTTPS 토큰을 돌려준다. 로컬 도구(lively_local_repo_worktree · lively_local_repo_pin · `lively repo`)는 레포 이름으로, 샌드박스 안의 git 과 gh 는 자리(https://호스트)로 묻는다. "
      + "본인이 등록한 HTTPS 토큰이다. 자리로 물을 때 그것이 없으면 [가져오기]에서 연결한 깃허브 계정의 짧은 토큰을 준다(조직 자격 · SSH 개인키는 내주지 않는다). 회수할 수 있는 접속 열쇠로 온 구성원 본인만 부를 수 있다(웹 세션 · 앱 · 작업 토큰 거절).",
    scope: "context", mutates: false,
    input: {
      repo: z.string().optional().describe("레포 이름(repo_list 의 name). origin 과 함께 주지 않는다"),
      origin: z.string().optional().describe("토큰을 쓸 자리 — https://호스트. 기본 포트가 아니면 그 자리로 등록된 레포가 있어야 한다"),
    },
    expose: { mcp: false, rest: [{ method: "POST", paths: ["/api/ui/me/git-credential/lease"], parse: (req) => req.body ?? {} }] },
    handler: async (input: Record<string, unknown>, user: LivelyUser, ctx) => {
      const denied = localGitLeaseDenial(user);
      if (denied) throw new HttpError(user?.userId ? 403 : 401, denied);
      const byOrigin = input.origin !== undefined && input.origin !== null;
      if (byOrigin && input.repo !== undefined && input.repo !== null) throw new HttpError(400, "repo 와 origin 가운데 하나만 주세요");
      let repo: string | null = null;
      let lease: LocalGitLease;
      let source: LocalGitLeaseSource = "registered";
      if (byOrigin) {
        const seat = sandboxGitSeat(str(input.origin, "origin", 300));
        if (!seat) throw new HttpError(400, "origin 은 https://호스트 꼴이어야 합니다");
        lease = seat.port && !(await originRegistered(seat.origin))
          ? { host: seat.host, origin: seat.origin, credential: null, reason: "port-unregistered" }
          : localGitLeaseOf(seat.origin, seat.host, await leaseGitSecretForNode(user.userId, seat.host, "member"));
        if (githubConnectFits(lease)) { lease = connectedGithubLease(lease, await githubConnectToken(user.userId)); source = "github-connect"; }
      } else {
        repo = str(input.repo, "repo", 100).trim();
        if (!/^(?!\.+$)[A-Za-z0-9._-]{1,100}$/.test(repo)) throw new HttpError(400, "repo 는 레포 이름이어야 합니다");
        const inj = await resolveRepoInject(repo, user.userId, "member");
        lease = localGitLeaseOf(inj.gitUrl, hostOf(inj.gitUrl), inj.secret ?? null);
      }
      if (lease.credential) {
        logger.info({ audit: "git_credential_lease", user: user.userId, repo, host: lease.host, source, token: ctx?.tokenHashPrefix ?? null, ip: ctx?.ip ?? null },
          "git 자격 리스 — 본인 HTTPS 토큰");
      }
      return { repo, ...lease, source: lease.credential ? source : null };
    },
  },
  restOnly("org_git_credential_get", "게이트웨이 git 계정 조회",
    "게이트웨이(조직 머신 계정) git 자격을 조회한다 — provision 클론에서 멤버 자격이 없을 때 폴백으로 쓰인다. 시크릿은 반환하지 않는다.",
    [{ method: "GET", paths: ["/api/ui/org/git-credential"], parse: () => ({}) }],
    async (_input: unknown, _user: LivelyUser) => ({ credentials: await listGitCredentialsPublic(GATEWAY_OWNER), encryption_ready: secretsEnabled() })),
  restOnly("org_git_credential_set", "게이트웨이 git 계정 등록",
    "게이트웨이(조직 머신 계정) git 자격을 등록한다. kind=ssh 면 박스가 키페어 생성·공개키 반환, kind=https 면 토큰 저장.",
    [{ method: "POST", paths: ["/api/ui/org/git-credential"], parse: (req) => req.body ?? {} }],
    async (input: Record<string, unknown>, user: LivelyUser) => applyGitCredential(GATEWAY_OWNER, input, actorOf(user)), {
      // 필드는 applyGitCredential/parseGitHost 가 읽는다(핸들러가 input 을 통째로 넘김) — 거기 바뀌면 여기도 같이.
      kind: z.enum(["ssh", "https"]).describe("ssh=박스가 ed25519 키페어 생성·공개키 반환(개인키는 박스 밖으로 안 나감) / https=토큰 저장"),
      host: z.string().optional().describe("git 호스트(기본 github.com)"),
      label: z.string().optional().describe("자격 라벨(메모용)"),
      token: z.string().optional().describe("kind=https 일 때 필수 — 개인 액세스 토큰(봉투 암호화 저장)"),
      username: z.string().optional().describe("kind=https 일 때 사용자명(선택)"),
    }),
  restOnly("org_git_credential_delete", "게이트웨이 git 계정 삭제",
    "게이트웨이 git 자격을 삭제한다(host 지정, 기본 github.com).",
    [{ method: "POST", paths: ["/api/ui/org/git-credential/delete"], parse: (req) => req.body ?? {} }],
    async (input: Record<string, unknown>, _user: LivelyUser) => ({ deleted: await deleteGitCredential(GATEWAY_OWNER, parseGitHost(input)) }), {
      host: z.string().optional().describe("삭제할 자격의 git 호스트(기본 github.com) — parseGitHost 가 읽는다"),
    }),
];
