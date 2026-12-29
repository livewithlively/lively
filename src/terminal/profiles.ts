// 중앙 박스 — 멤버 신원 파생(slug) + 멀티프로필(#346) + OS 유저 프로비저닝(#524) + AI 계정 상태/로그아웃(#1085).
//  terminal-sessions.ts 분할(#1313 R15). "이 멤버의 세션이 누구 계정·어느 홈으로 뜨나"의 단일 소유 모듈.
import { execFile } from "node:child_process";
import fs from "node:fs";
import { effectiveScopes } from "../auth/permissions.js";
import { promisify } from "node:util";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import type pg from "pg";
import type { LivelyUser } from "../context.js";
import { HttpError } from "../http-error.js";
import { getMember, otherMemberHomeIds } from "../org/store/members.js";
import { mintToken, listTokens, revokeToken, expireTokenSoon, SESSION_HOOK_END_GRACE_SEC } from "../org/store/tokens.js";   // #2165 — 배럴(org/store.js) 대신 좁은 모듈: 배럴을 타면 커넥터·수집기·토큰소스가 통째로 노드 번들에 실린다
import { SESSION_ID_RE } from "../org/auth/agent-identity.js"; // #852 세션 id 형식 — 게이트웨이 헤더 판정과 같은 자
import { DANGEROUS_SCOPES, isScope } from "../auth/scopes.js";
import { resolveMemberOsUser, osUsername, isolationInfraReady, osUserExists, memberSlug } from "./terminal-isolation.js";
import { memberSh, memberShOut, memberNodeJson, execAt, type ExecAt, type MemberExecAt } from "./terminal-member-fs.js";
import { exactProfileDirectory, fileAccountIdentity, fileIdentitySource, type IdentityProvider } from "../node/ai-account-identity.js";
import { codexAuthParserSource } from "../org/credentials/codex-auth.js";
import { sessionExecConfigured } from "./session-exec.js";   // #3668 T3 — 하네스 바이너리를 돌릴 자리가 세션 컨테이너인가
import { gatewayCapability } from "../sessions/gateway-capabilities.js";   // #2165 — 세션 생성은 게이트웨이 능력이다(노드 번들에 로그인 러너를 안 싣는다)
import { memberExecConfigured } from "./terminal-isolation.js";   // #2148 — 중계 배포에는 멤버 OS 계정이 없다(아래 memberOsStatus)
import { execTopology } from "../exec-topology.js";   // #4067 — 세션 이미지의 하네스 목록(설치 판정을 자리 없이)
import { roots, HARNESSES } from "./catalog.js";
import { getOpt } from "./tmux-exec.js";
import { perTenantState } from "../org/tenant-context.js";
import { loadDesiredOne } from "../sessions/session-desired.js";

const execFileAsync = promisify(execFile);
const ID_RE = SESSION_ID_RE;   // 세션 id 형식의 단일 진실원천 — 게이트웨이가 헤더로 받은 세션도 같은 자로 잰다(#852)

export const slug = memberSlug;   // 정본은 terminal-isolation.memberSlug — useradd 이름과 홈 경로가 같은 규칙을 쓰게 (#1884)
export const userSlug = (u: LivelyUser): string => slug(u.userId || u.email || "user");
export const ownerId = (u: LivelyUser): string => u.userId || u.email || "";
// 멤버 id → 그 사람의 OS 계정명. provision-member.sh 와 같은 규칙이어야 하므로 **여기가 유일한 파생지**다
//  (#1291 — os-acl 이 이 규칙을 손으로 다시 짰다가 `_` 처리·트림·비-ASCII 폴백 셋이 어긋났고, 그 결과
//   ACL 대상이 존재하지 않는 계정이 되어 **그룹 접근만 제거되고 대상은 못 들어가는** 상태가 될 뻔했다).
export const memberOsUser = (memberId: string): string => osUsername(slug(memberId));

// 격리(#524) 루트 베이스 — 세션이 멤버 uid 로 돌면 작업 디렉터리도 그 uid 로 접근가능해야 한다.
//  personal = 멤버 홈 하위(box_<slug> 소유), shared = lively-shared 그룹 공유 dir(게이트웨이·멤버 공동 rw).
export const MEMBER_HOME_BASE = process.env.LIVELY_MEMBER_HOME_BASE || "/home";       // useradd -m -d /home/box_<slug>
const PERSONAL_SUBDIR = "box";                                                        // 멤버 홈/box = '개인 폴더'
const SHARED_ISOLATED_BASE = process.env.LIVELY_SHARED_DIR || "/srv/lively/shared";   // root:lively-shared 2775(setgid)

// 허용 루트 기준 경로 해소(+봉쇄). subpath 의 .. 탈출은 거부.
//  격리+프로비저닝된 멤버면 멤버-접근가능 베이스로(세션 spawn 과 동일 게이트 = resolveMemberOsUser),
//  아니면 게이트웨이 홈 기준(종전, perUser=base/<userSlug>). 세션 생성·생성폼 폴더 탐색이 공유한다.
export async function resolveRootPath(user: LivelyUser, rootKey: string, subpath: string, osUser?: string | null): Promise<{ base: string; abs: string }> {
  const root = roots().find((r) => r.key === rootKey);
  if (!root) throw new HttpError(400, "허용되지 않은 루트입니다");
  // osUser: 호출자가 격리 여부를 강제한다(프로젝트 공동 세션은 null 로 격리 제외 — cwd 가 게이트웨이 소유라). undefined 면 여기서 파생.
  const iso = osUser === undefined ? await resolveMemberOsUser(userSlug(user)) : osUser;
  let base: string;
  if (iso) {
    //  자리마다 격리 기준이 다를 수 있다(#4673 apps — 매니지드 세션 경로 `/work/apps` 는 없고 파일 작업 헬퍼가 `<테넌트>/apps` 를 본다).
    //   isolatedBase 를 적지 않은 자리는 종전 규칙 그대로(공유 자리 하나).
    base = root.perUser ? path.join(MEMBER_HOME_BASE, iso, PERSONAL_SUBDIR) : (root.isolatedBase ?? SHARED_ISOLATED_BASE);
  } else {
    base = root.base;
    if (root.perUser) base = path.join(base, userSlug(user));
  }
  base = path.resolve(base);
  const sub = String(subpath || "").replace(/^[/\\]+/, "");
  const abs = path.resolve(base, sub);
  if (abs !== base && !abs.startsWith(base + path.sep)) throw new HttpError(400, "허용 루트를 벗어난 경로입니다");
  return { base, abs };
}

// (순수 — 테스트 seam) 루트 base 목록 중 이 절대경로를 담는 것을 골라 좌표로. 담는 게 없으면 null.
//  ⭐ **가장 깊은(구체적인) base 가 이긴다.** 왜 순서가 아니라 깊이인가: 루트가 서로 **중첩**되게 설정될 수 있다
//   (예: TERMINAL_ROOT_PERSONAL 을 공유 루트 안에 둔 배포). 그때 얕은 쪽(shared)으로 잡으면 **개인 파일에
//   root=shared 링크**가 나오고, shared 는 perUser 가 아니므로 그 링크는 **전원에게 같은 파일**로 열린다 —
//   즉 설정 실수 하나가 "나만 보는 파일"을 조용히 전원 공개 링크로 바꾼다. 깊은 쪽(personal)을 택하면
//   링크가 개인 좌표로 남아 남이 열어도 자기 폴더를 보게 된다(fail-closed).
//  ⚠ 담김 판정은 `base + 구분자` 로 잰다 — startsWith(base) 만 쓰면 이름이 겹치는 **형제** 디렉터리
//   (`<base>-other`)가 루트 안으로 오검출되고, 그 좌표는 `../` 가 섞여 전혀 다른 파일을 가리킨다.
export function pickRootCoord(bases: Array<{ root: string; base: string }>, abs: string): { root: string; rel: string } | null {
  const target = path.resolve(abs);
  let best: { root: string; rel: string; depth: number } | null = null;
  for (const { root, base } of bases) {
    const b = path.resolve(base);
    if (target !== b && !target.startsWith(b + path.sep)) continue;
    if (best && b.length <= best.depth) continue;
    best = { root, rel: target === b ? "" : path.relative(b, target).split(path.sep).join("/"), depth: b.length };
  }
  return best ? { root: best.root, rel: best.rel } : null;
}

// resolveRootPath 의 **역함수** — 절대경로를 허용 루트 좌표({root, rel})로 되돌린다(#1436 공유 링크).
//  왜 필요한가: 공유 링크의 주소 축은 root+path 하나다(세션 id·프로젝트 id 를 주소에 넣으면 세션이 죽거나
//  프로젝트가 보관될 때 링크가 죽는다). 그런데 세션 파일 API 는 세션 작업폴더의 **절대경로**만 알고 있어,
//  그 화면이 링크를 만들려면 좌표로 되돌릴 자가 필요하다. 규칙(격리 여부·perUser 하위)이 갈라지면 좌표가
//  어긋나므로 정방향과 **같은 함수**(resolveRootPath)로 베이스를 구해 비교한다 — 파생지가 둘이 되지 않게.
//  ⚠ 판정은 요청자 기준이다. 남의 개인 폴더는 베이스가 달라 매칭되지 않고 null → 호출부는 '공유 링크 없음'으로
//   다룬다(그게 맞다 — 개인 폴더는 경로로 남에게 건넬 수 없다). 루트 밖 경로(원격 노드 등)도 null.
//  해소에 실패한 루트는 건너뛴다 — 좌표를 못 구하는 건 부가기능의 부재일 뿐이라, 여기서 던지면 그 폴더의
//  **파일 목록 응답 자체**가 깨진다(공유 링크가 없어도 목록은 떠야 한다).
export async function rootRelOf(user: LivelyUser, abs: string): Promise<{ root: string; rel: string } | null> {
  const bases: Array<{ root: string; base: string }> = [];
  for (const r of roots()) {
    try { bases.push({ root: r.key, base: (await resolveRootPath(user, r.key, "")).base }); } catch { /* 이 루트는 해소 불가 */ }
  }
  return pickRootCoord(bases, abs);
}

// ── 멀티프로필 / 프로필별 Claude 계정(#346) ──
//  M1: 프로필 = 세션 owner(멤버). 프로필별 격리된 CLAUDE_CONFIG_DIR(=config·자격증명·MCP)로 claude 를 띄운다.
//  각 프로필 dir 은 1회 로그인(CLAUDE_CONFIG_DIR=<dir> claude)으로 프로비저닝된다(+키트로 lively MCP·훅 주입).
//  ⚠ 신원 불변식(#1014): 멀티프로필이 켜진 한(기본), 세션은 **항상 이 멤버 전용 CLAUDE_CONFIG_DIR** 로 뜬다 —
//    로그인 전이어도. 예전엔 미로그인이면 CLAUDE_CONFIG_DIR 을 안 줘 호스트 공유 ~/.claude 로 폴백했는데, 그
//    공유 config 엔 설치 때 구워진 **특정 멤버의 lively 토큰**이 있어 신규/미로그인 프로필이 조용히 그 사람으로
//    인증되는 구멍이었다(fail-open 임퍼스네이션). 그래서 공유 폴백을 폐기했다: 자기 dir 을 가리키면 claude /login
//    자격도 lively MCP(멤버 토큰, provisionProfile 이 구움)도 이 멤버 dir 에만 격리된다.
//    LIVELY_MULTIPROFILE=0 이면 전면 비활성(항상 공유) — 단일-유저 박스 전용 kill-switch(계정이 하나라 임퍼스네이션 위험 0).
export const PROFILES_ROOT = process.env.LIVELY_PROFILES_ROOT || path.join(os.homedir(), ".lively", "profiles");
export function profileConfigDir(user: LivelyUser): string {
  return path.join(PROFILES_ROOT, userSlug(user), "claude");
}
// 프로필이 로그인된 자격증명(.credentials.json)을 가졌으면 그 CLAUDE_CONFIG_DIR, 아니면 null.
//  ⚠ null 의 의미는 호출자가 정한다 — createSession(웹터미널)은 #1014 이후 null 이어도 공유로 폴백하지 않고
//    항상 자기 dir 을 만들어 쓴다(profileConfigDir). 이 함수는 위탁 러너 node/tasks.ts 의 노드-로컬 폴백 판정에만 쓰인다.
export async function resolveProfileConfigDir(user: LivelyUser): Promise<string | null> {
  if (process.env.LIVELY_MULTIPROFILE === "0") return null;
  const dir = profileConfigDir(user);
  try { await fsp.access(path.join(dir, ".credentials.json")); return dir; }
  catch { return null; }
}

// 프로필 상태(멀티프로필 #346) — UI 표시용. 이 사용자의 세션이 '내 계정'을 쓸지 '공유 계정'으로 폴백할지.
//  active = 멀티프로필 켜짐 && 로그인됨(=seam 이 실제로 CLAUDE_CONFIG_DIR 을 주입하는 조건).
export async function profileStatus(user: LivelyUser): Promise<{
  multiprofile: boolean; dir: string; provisioned: boolean; loggedIn: boolean; active: boolean;
}> {
  const multiprofile = process.env.LIVELY_MULTIPROFILE !== "0";
  const dir = profileConfigDir(user);
  let provisioned = false; let loggedIn = false;
  try { await fsp.access(dir); provisioned = true; } catch { /* 미프로비저닝 */ }
  try { await fsp.access(path.join(dir, ".credentials.json")); loggedIn = true; } catch { /* 미로그인 */ }
  return { multiprofile, dir, provisioned, loggedIn, active: multiprofile && loggedIn };
}

// 특정 멤버 id 기준 프로필 상태(관리탭 목록용 — owner 파생과 동일 slug 규칙).
export function profileStatusFor(memberId: string): ReturnType<typeof profileStatus> {
  return profileStatus({ userId: memberId } as LivelyUser);
}

// 프로필 프로비저닝(#442) — 프로필 dir + 키트(settings·MCP)를 설치한다. **로그인(OAuth)은 별도**(사람이 웹터미널에서
//  claude /login). 기존 deploy/provision-profile.sh(테스트된 로직) 재활용 — admin 라우트에서만 호출(게이트는 라우트가).
//  ⚠ member 는 실재 org_member.id 여야(라우트가 검증). execFile(셸 미경유)라 인젝션 없음. 스크립트가 slug→dir 계산.
//
//  ⭐ per-member lively 신원: 프로필 .claude.json 의 lively MCP 를 '공용 agent' 가 아니라 '이 멤버' 토큰으로 굽는다.
//   → 그 프로필로 뜬 세션의 MCP 쓰기(knowledge_save 등)가 멤버로 귀속(updated_by=멤버)·토큰탭 표시·회수가능.
//   멤버 DB 토큰(lvk_)을 발급 → LIVELY_TOKEN 으로 넘김(register-clients 가 프로필 .claude.json 에 구움).
//   유효권한 = **그때그때의 멤버 scope**(#2174 멤버 추종) — 퇴사·강등이 즉시 무효인 건 종전 그대로고, 승격도
//   재발급 없이 닿는다. 세션 권한 = 멤버 권한이 정책이라 '관리 권한 포함' opt-in(#549)은 없어졌다.
//   ⚠ KIT_PROFILE_ONLY=1 — install-kit 이 공유 ~/.lively/token(훅 fetch·전 세션 공유)을 멤버 토큰으로 덮지 않게(프로필 .claude.json 만).
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");   // dist/terminal/ → 리포 루트

// 중앙박스 프로필/OS 유저 토큰 발급 — 기존 central-box 토큰 회수 후 새로 굽는다(평문은 못 되찾으니 매번 새로).
//  #2174 — **멤버 추종**(followMemberScopes)으로 굽는다: 이 토큰의 유효권한은 발급 시점 값이 아니라 **그때그때의
//  멤버 scope** 다. 멤버가 상한이라는 규칙은 그대로고(멤버에 admin 이 없으면 여전히 안 실린다), 달라지는 건
//  승격이 재발급 없이 닿는다는 것 하나다.
//  왜 바꿨나(2026-08-28 실측) — 이 토큰은 사람이 들고 다니는 게 아니라 **박스 홈(~/.lively/token)에 심긴 것**이라,
//   관리자가 권한을 올려도 그 파일이 다시 심겨야 반영됐다. 그런데 격리 박스에서 재프로비저닝이 그 파일까지
//   닿지 못하는 일이 실제로 났고(다른 키트 파일은 갱신되는데 토큰만 옛것), 그러면 올린 권한이 영영 도달하지 않는다.
//   종전 설계는 강등만 즉시 반영하고 승격은 재발급을 요구하는 비대칭이었는데, 그 '재발급'이 사람 눈에 안 보이는
//   경로라 실패해도 아무도 모른다 — 그래서 비대칭을 없앴다.
//  ⚠ 그래서 includeControlPlane opt-in 은 사라졌다. 세션 권한 = 멤버 권한이 정책이다(관리 행위는 감사 로그에 남는다).
//  발급은 org_content_audit 에 남는다(누가 어느 에이전트에 이 토큰을 실었나).
export async function mintCentralBoxToken(memberId: string, memberScopes: string[], slug: string): Promise<string> {
  // 재프로비저닝 누적 방지 — 이 멤버의 기존 central-box 토큰 회수(평문은 못 되찾으니 매번 새로 굽는다).
  for (const t of await listTokens()) {
    if (t.member_id === memberId && !t.revoked_at && (t.label || "").startsWith("central-box:")) {
      await revokeToken(t.token_hash, "provisionCentralBox", "terminal-sessions");
    }
  }
  // scopes 는 '발급 당시 스냅샷'으로 남긴다 — 유효권한은 추종 플래그가 정하지만, 토큰탭·감사가 그때 무엇이었는지
  //  읽을 수 있어야 하고 추종을 끄면 이 값이 그대로 상한으로 돌아온다.
  const scopes = (memberScopes || []).filter((s) => isScope(s));
  const { token } = await mintToken(
    { userId: memberId, memberId, scopes, label: `central-box:${slug}`, followMemberScopes: true },
    "provisionCentralBox", "terminal-sessions",
  );
  return token;
}

// 세션 훅 신원(#1719 후속) — **비격리(공유 홈) 박스**의 세션 pane 에 실어 주는 '그 세션 소유자' 토큰.
//  왜: 훅(work-flag 등)은 토큰을 `LIVELY_TOKEN` env → 없으면 공유 `~/.lively/token` 에서 읽는다. 홈이 공유인 박스는
//   그 파일이 **키트를 설치한 사람 것**이라, 다른 멤버 세션이 보내는 보고(대화 uuid 매핑·활동/단계·정상종료)가 전부
//   남의 신원으로 나가 owner 게이트에 걸려 **조용히 버려졌다**(실측 2026-08-18 dev: yoon 아닌 살아있는 세션 24개
//   매핑 0건 → 그 세션들의 대화창이 영영 "기록 없음"). 격리(리눅스 OS유저) 박스는 provision-member.sh 가 멤버 홈에
//   각자 토큰을 심어 이미 옳으므로, 이 주입은 비격리 경로에서만 한다.
//  ⚠ 이건 격리가 아니라 **귀속**이다 — 같은 박스에서 서로 읽을 수 있다는 사실은 그대로다(맥=단일유저 공유, #1048).
//  MCP·CLI 신원은 안 바뀐다: 그쪽은 **파일이 정본이고 env 는 캐시**다(#916 — lively.mjs token()). env 를 우선하는 건
//   훅뿐이라 이 주입의 영향 범위가 정확히 '세션 보고'다. 훅이 부르는 나머지 엔드포인트(런너 훅·자산·runtime-config)는
//   scope null(인증된 멤버면 OK)이고, 오히려 per-member 타깃팅이 그 세션 주인 기준으로 맞아진다.
//  세션 스코프 자격이라 세션이 죽으면 회수한다(killSession). 같은 id 로 다시 뜨면 옛 것을 회수하고 새로 굽는다.
const SESSION_TOKEN_LABEL = "session-hooks:";
// #2234 — MCP 신원도 **그 세션 주인**이어야 한다. 훅 토큰과 **따로** 굽는 이유는 권한 폭이 다르기 때문이다:
//  훅은 세션 최소권한(admin/runtime 제외)이 맞고, MCP 는 사람이 세션에서 실제로 쓰는 표면이라 그 멤버가
//  가진 만큼을 그대로 들어야 한다(오늘도 공유 파일 토큰으로 그만큼 쓰고 있다 — 다만 **남의 것**으로).
const SESSION_MCP_TOKEN_LABEL = "session-mcp:";
export function sessionTokenLabels(boxId: string) {
  return { hook: SESSION_TOKEN_LABEL + boxId, mcp: SESSION_MCP_TOKEN_LABEL + boxId };
}
/** 살아 있는 세션 훅 토큰이 걸린 세션 id 들 — 노드 세션 되채우기(node-session-token-backfill)가 «이미 실어 준 세션인가» 를 이걸로 본다.
 *  한 번에 통째로 읽는다(listTokens 는 표 전체다) — 호출부가 스냅샷 한 판에 한 번만 부른다. */
export async function sessionHookTokenIds(): Promise<Set<string>> {
  const out = new Set<string>();
  for (const t of await listTokens()) {
    //  만료가 걸린 훅 토큰은 **내려간 세션의 유예분**이다(retireSessionTokens · #5611) — 살아 있는 세션의 자격으로 세지 않는다.
    if (!t.revoked_at && !t.expires_at && t.label && t.label.startsWith(SESSION_TOKEN_LABEL)) out.add(t.label.slice(SESSION_TOKEN_LABEL.length));
  }
  return out;
}
/** 라벨 하나에 걸린 살아있는 자격을 전부 회수 — 재생성 때 옛 것을 즉시 죽인다. 돌려주는 값 = **실제로 죽인 개수**. */
async function revokeSessionTokensLabeled(labels: Set<string>, why: string, issued?: ReadonlySet<string>): Promise<number> {
  let revoked = 0;
  for (const t of await listTokens()) {
    if (!t.revoked_at && t.label && labels.has(t.label) && (!issued || issued.has(t.token_hash))) {
      if (await revokeToken(t.token_hash, why, "terminal-sessions") === "revoked") revoked++;
    }
  }
  return revoked;
}
/**
 * 세션이 죽을 때 — 그 세션에 실어 준 자격(훅·MCP)을 **둘 다** 회수한다. 돌려주는 값 = 실제로 죽인 개수(#2646).
 *
 * ⚠ 여기서 **0 은 오류가 아니다** — 그 세션에 토큰을 실어 준 적이 없으면(멤버 디렉터리에 없는 소유자 → mint 가
 *  null, 또는 격리 박스라 주입 자체를 안 한 경우) 회수할 것도 없다. 그래서 0 을 경고로 올리지 않는다.
 *  종전과 달라진 것은 「몇 개를 죽였나」가 **호출부에서 보인다**는 것뿐이다. 이 자리는 회수 대상을 살아있는
 *  목록에서 골라 부르므로(위 필터) '0건인데 성공' 이 구조적으로 안 생긴다 — 거짓 성공은 해시를 직접 받는
 *  창구(org_token_revoke·revokeNodeToken) 쪽 문제였다.
 */
// 생성 직후의 취소는 이 시도가 발급한 것만 회수한다. 같은 번호의 다음 실행은 유지한다.
export async function revokeSessionHookToken(boxId: string, issued?: ReadonlySet<string>): Promise<number> {
  return revokeSessionTokensLabeled(new Set([`${SESSION_TOKEN_LABEL}${boxId}`, `${SESSION_MCP_TOKEN_LABEL}${boxId}`]), "killSession", issued);
}
/** 세션이 내려간 뒤 훅 토큰이 더 사는 시간(초) — 세션 기록 캡처의 «뒤에서 올리는 판» 이 스스로 접는 시간(BG_HARD_MS 15분)과 같다. */
export { SESSION_HOOK_END_GRACE_SEC };
/**
 * 세션을 **내릴 때**(사람의 보관·끄기 · 자동 끄기 · 박스 kill) — MCP 자격은 즉시 회수하고, 훅 자격은
 *  SESSION_HOOK_END_GRACE_SEC 뒤에 죽도록 만료를 당긴다(#5611).
 *
 * 왜 훅만 유예하나: 세션이 내려가며 뜨는 SessionEnd 훅(session-log-capture-end)이 **이 훅 토큰으로** 훅 목록을 받고
 *  끊긴 턴·한도로 끝난 턴의 마지막 답을 중앙 기록에 올린다. 종전처럼 kill 직후 회수하면 러너의 목록 조회부터 401 이라
 *  아무 훅도 안 돌았다(실측 2026-11-20 매니지드: 보관 직후 30초 동안 중앙 기록 0바이트 그대로 · SessionEnd 목록 캐시 미갱신).
 *  훅 토큰은 세션 최소권한(admin/runtime 제외)이고 그 세션에서 뜬 프로세스만 들고 있다. MCP 토큰(구성원 권한 그대로)은 유예할 이유가 없다.
 *
 * 생성 실패 정리·과업 세션 회수처럼 «훅이 올릴 대화가 없는» 자리는 종전대로 revokeSessionHookToken(즉시)을 쓴다.
 */
export async function retireSessionTokens(boxId: string, captured?: { client: pg.PoolClient; tokens: { token_hash: string; label: string; revoked_at?: unknown }[] }): Promise<{ revoked: number; expiring: number }> {
  const { hook, mcp } = sessionTokenLabels(boxId);
  let revoked = 0, expiring = 0;
  for (const t of captured?.tokens ?? await listTokens()) {
    if (t.revoked_at || !t.label) continue;
    if (t.label === mcp) { if (await revokeToken(t.token_hash, "killSession", "terminal-sessions", captured?.client) === "revoked") revoked++; }
    else if (t.label === hook) { if (await expireTokenSoon(t.token_hash, SESSION_HOOK_END_GRACE_SEC, "killSession", "terminal-sessions", captured?.client)) expiring++; }
  }
  return { revoked, expiring };
}
export async function mintSessionHookToken(memberId: string, boxId: string): Promise<string | null> {
  const member = await getMember(memberId);
  if (!member) return null;                       // 멤버 디렉터리에 없는 소유자 — 종전대로 공유 토큰(무회귀)
  await revokeSessionTokensLabeled(new Set([`${SESSION_TOKEN_LABEL}${boxId}`]), "createSession");   // 같은 box id 재생성 — 옛 자격은 즉시 죽인다
  const dangerous = DANGEROUS_SCOPES as ReadonlySet<string>;
  const scopes = effectiveScopes(member).filter((s) => isScope(s) && !dangerous.has(s));   // 세션 최소권한(admin/runtime 제외)
  const { token } = await mintToken(
    { userId: memberId, memberId, scopes, sessionCredential: { sessionId: boxId, purpose: "hook" }, label: `${SESSION_TOKEN_LABEL}${boxId}` },
    "createSession", "terminal-sessions",
  );
  return token;
}

// 세션 MCP 신원(#2234) — 비격리(공유 홈) 박스의 pane 에 실어 주는 '그 세션 소유자' MCP 토큰.
//
//  왜 필요한가: MCP 는 #1079 부터 **로컬 stdio 프록시**로 붙고, 프록시는 매 호출 `~/.lively/token` 을 읽는다
//   (kit/cli/lively-mcp-gateway.mjs). 그 파일은 홈이 공유인 박스에서 **키트를 깐 사람 것 하나뿐**이다
//   (deploy/install-kit.sh: 프로필 모드는 공유 토큰을 일부러 보존한다). 그래서 다른 멤버의 세션이 MCP 로 하는
//   모든 일이 **남의 신원**으로 나간다. 종전 http 직결 등록은 멤버 토큰을 프로필 .claude.json 에 구워
//   이 문제가 없었다 — 즉 #1079 가 #346/#916 이 세운 프로필 격리를 MCP 에서 조용히 되돌린 것이다.
//
//  실측(laibeulliui-Macmini, 2026-08-27): `~/.lively/token`=yoon 인데 pane 은 box-jang-*.
//   `whoami` → member_id=yoon + session_id=box-jang-4e2de346, `session_rename` → "내 세션만 이름을 바꿀 수
//   있습니다". 그래서 #1979 의 세션 자동 이름짓기가 이 박스에선 **구조적으로 불가능**했다 —
//   jang 계정 그날 세션 17건 중 12건이 첫 지시 원문(rule 이름) 그대로였다.
//
//  ⚠ 이건 격리가 아니라 **귀속**이다(훅 토큰 주석과 같다) — 같은 박스에서 서로 읽을 수 있다는 사실은 그대로다.
//  ⚠ 권한은 **그 멤버 것으로 캡**된다. 오늘 세션이 쓰는 권한은 '박스를 깐 사람'의 것이라, 관리자가 깐 박스에서는
//   비관리자 세션도 관리 표면을 들고 있었다(교차 상승). 이 토큰은 그 상승을 닫으면서, 각자 자기 권한은 그대로 쓴다.
//  세션 스코프 자격이라 세션이 죽으면 회수한다(revokeSessionHookToken 이 둘 다 회수).
export async function mintSessionMcpToken(memberId: string, boxId: string): Promise<string | null> {
  const member = await getMember(memberId);
  if (!member) return null;                       // 멤버 디렉터리에 없는 소유자 — 종전대로 공유 토큰(무회귀)
  await revokeSessionTokensLabeled(new Set([`${SESSION_MCP_TOKEN_LABEL}${boxId}`]), "createSession");
  const scopes = effectiveScopes(member).filter((s) => isScope(s));
  if (!scopes.length) return null;                // 실어 봐야 아무것도 못 한다 — 종전 경로를 막지 않는다
  // #2174 — 추종으로 굽는다. 이 토큰은 세션 수명 내내 살아 있어서, 그 사이 멤버 권한이 바뀌면 세션만 옛 권한에
  //  묶인다(세션을 껐다 켜야 반영되는 건 사람이 알 길이 없다). 추종이면 다음 호출부터 바로 맞는다.
  const { token } = await mintToken(
    { userId: memberId, memberId, scopes, sessionCredential: { sessionId: boxId, purpose: "mcp" }, label: `${SESSION_MCP_TOKEN_LABEL}${boxId}`, followMemberScopes: true },
    "createSession", "terminal-sessions",
  );
  return token;
}

export async function provisionProfile(memberId: string): Promise<{ slug: string; dir: string }> {
  const u = { userId: memberId } as LivelyUser;
  const member = await getMember(memberId);
  if (!member) throw new HttpError(404, `구성원 없음: ${memberId}`);
  const slug = userSlug(u);
  const token = await mintCentralBoxToken(memberId, effectiveScopes(member), slug);

  const script = path.join(REPO_ROOT, "deploy", "provision-profile.sh");
  // 게이트웨이 env 상속 + 멤버 토큰(프로필 .claude.json 에 구움) + KIT_PROFILE_ONLY(공유 ~/.lively 보존). 최대 3분(키트 다운로드+등록).
  await execFileAsync("bash", [script, memberId], {
    timeout: 180_000,
    env: { ...process.env, LIVELY_TOKEN: token, KIT_PROFILE_ONLY: "1" },
    cwd: REPO_ROOT, maxBuffer: 4 * 1024 * 1024,
  });
  return { slug, dir: profileConfigDir(u) };
}

// 웹 OS-유저 프로비저닝(#524) — 관리자 버튼이 이 함수로 멤버의 OS 유저(box_<slug>)를 프로비저닝한다.
//  root 가 필요한 useradd 등은 **root 소유 고정 스크립트**(PROVISION_BIN, install-isolation.sh 가 설치)만
//  잠긴 sudoers 로 실행(게이트웨이 비-root). 게이트웨이가 쓰기 가능한 레포 경로를 sudo 대상으로 두면 위험하므로
//  반드시 /opt/lively/libexec 의 root 소유본을 쓴다. 멤버 토큰은 provisionProfile 과 동일하게 민팅해 넘긴다
//  (sudoers env_keep=LIVELY_TOKEN/MEMBER_NAME/MEMBER_EMAIL 로 통과 — PATH 는 미보존이라 secure_path). admin 게이트는 라우트가.
const PROVISION_BIN = process.env.LIVELY_PROVISION_BIN || "/opt/lively/libexec/provision-member";
export async function provisionMemberOs(memberId: string): Promise<{ slug: string; osUser: string }> {
  const u = { userId: memberId } as LivelyUser;
  const member = await getMember(memberId);
  if (!member) throw new HttpError(404, `구성원 없음: ${memberId}`);
  const slug = userSlug(u);
  const token = await mintCentralBoxToken(memberId, effectiveScopes(member), slug);
  await execFileAsync("sudo", ["-n", PROVISION_BIN, memberId], {
    timeout: 180_000,
    env: { ...process.env, LIVELY_TOKEN: token, MEMBER_NAME: member.display_name || slug, MEMBER_EMAIL: member.email || "" },
    cwd: REPO_ROOT, maxBuffer: 4 * 1024 * 1024,
  }).finally(() => forgetMemberOsStatus(memberId));   // 계정만 만들고 뒤에서 실패할 수 있다
  return { slug, osUser: osUsername(slug) };
}

// 하네스별 자격증명 파일(홈 기준 상대경로) — 로그인 여부 판정·로그아웃 대상의 단일 출처.
//  ⚠ 값은 이 상수에서만 온다(사용자 입력이 셸 문자열에 들어가지 않는다).
// ⚠ #1695 판정: 세션 카탈로그에 opencode·antigravity 를 넣었지만 **이 표에는 넣지 않는다.**
//  여기 실리면 [연결된 AI 계정]이 '그 파일이 있나'로 로그인 여부를 말하는데, agy 는 자격을 keyring 에 두고
//  (~/.gemini 트리에 자격 파일이 없다 — 실측) opencode 는 제공자마다 자리가 갈린다. 없는 파일을 기준으로 하면
//  로그인돼 있는 사람에게 '연결 안 됨'이라고 **거짓말**을 한다(맥 claude 키체인에서 이미 겪은 실패 — 아래 참조).
//  표에 없으면 aiAccountStatus 가 그 하네스를 건너뛴다 = 목록에 안 나온다(정직한 침묵). 자격 위치를 실측하면 그때 연다.
const HARNESS_CRED: Record<string, string> = {
  claude: ".claude/.credentials.json",
  codex: ".codex/auth.json",
  // grok 은 자격이 **파일**이다(#1701 실측: `grok login` 이 ~/.grok/auth.json 0600 을 만든다 — agy 의 keyring 과 다름).
  grok: ".grok/auth.json",
};

// 자격 **파일이 없는** 하네스의 로그인 판정(#1879) — 위 표가 못 답하는 자리를 프로브로 답한다.
//  ⚠ 위 HARNESS_CRED 머리말은 "자격 위치를 실측하면 그때 연다" 고 했다. antigravity 는 자격이 파일로 안 남아
//   (~/.gemini 트리 전체에 자격 파일 0건 — 2026-08-26 재실측) 그 문은 영영 안 열린다. 대신 **CLI 에게 직접 묻는다**:
//     실측(agy 1.1.x): `agy models` → 로그인 exit 0(모델 목록) · 미로그인 exit 1
//                      ("Error: Please sign in to view available models."). HOME 을 비우면 재현된다.
//  이 표가 없으면 온보딩에서 제미나이를 고른 사람은 로그인을 마쳐도 영원히 «아직 로그인이 안 보여요» 를 본다
//  (고르게는 해 놓고 이을 수는 없는 막다른 길이었다).
//
// ⚠ **뜨거운 경로에 올리지 마라.** 프로브는 네트워크를 타서 실측 4.3초다. memberLoggedInHarnessesAny 는
//  /api/ui/me/welcome 이 폴링하는 자리라 파일 표만 쓰고, 프로브는 사람이 «로그인했어요» 를 누른 그 순간에만 돈다.
const HARNESS_PROBE: Record<string, string[]> = {
  antigravity: ["models"],
  // Cursor 2026.11.19: `cursor-agent status` 는 로그아웃 상태에도 exit 0 이다(#6120 전엔 `agent status` — agent 는 Grok 이 덮는 이름).
  // JSON 의 isAuthenticated 가 true 인 경우에만 성공으로 판정한다.
  cursor: ["status", "--format", "json", "|", "grep", "-Eq", "'\"isAuthenticated\"[[:space:]]*:[[:space:]]*true'"],
};
const PROBE_TIMEOUT_MS = 25_000;   // 네트워크 왕복(실측 4.3초)의 여유배 — 넘으면 '미로그인'이 아니라 **모름**이다

// #1884 — 이 하네스에 '로그인'이라는 개념이 있나(= 위 표에 자격 위치가 실측돼 있나). 세션 폼의 [내 계정 로그인]이
//  어느 AI 를 고르게 할지 이걸로 정한다. 표에 없는 하네스(opencode·antigravity)는 로그인 여부를 정직하게 말할 수
//  없으므로 고르게 하지 않는다 — 위 ⚠ 주석과 같은 이유다.
export function harnessHasCredential(key: string): boolean {
  return Object.prototype.hasOwnProperty.call(HARNESS_CRED, key);
}

/** 이 하네스는 **프로브로** 로그인을 잴 수 있나(#1879) — 자격 파일이 없는 하네스의 유일한 판정 수단.
 *  harnessHasCredential 과 짝이다: 둘 다 false 면 그 하네스는 «이어졌나» 를 정직하게 답할 수 없다.
 *  ⚠ 온보딩이 **고르게 하는** AI 는 반드시 둘 중 하나를 만족해야 한다 — 아니면 로그인을 마쳐도 화면이
 *   영영 «아직 로그인이 안 보여요» 를 반복하는 막다른 길이 된다(제미나이가 정확히 그랬다). */
export function harnessLoginProbe(key: string): readonly string[] | null {
  return HARNESS_PROBE[key] ?? null;
}

/** 온보딩 «AI 잇기»(#1879)가 **고른 AI 하나**에 대해 묻는 것 — 셋을 따로 답한다.
 *  종전 판정(ai_ready)은 «아무 하네스나 하나라도» 였다. 그래서 그록을 고른 사람에게 claude 로그인을 근거로
 *  «이어졌어요» 라고 했고, 제미나이를 고른 사람에겐 설치가 없다는 사실을 «로그인이 안 보여요» 로 잘못 옮겼다.
 *  설치와 로그인은 사람이 할 일이 완전히 다른 두 사건이라 화면이 갈라 말해야 한다. */
export interface AiLoginCheck {
  harness: string;
  label: string;
  bin: string;
  /** 이 자리에서 그 CLI 를 실행할 수 있나. null = 확인 못 함(win32 게이트웨이·중계 오류). */
  installed: boolean | null;
  /** 로그인돼 있나. null = **모름**(프로브 시간초과·맥 키체인 접근 불가 등) — 모르는 것을 false 로 접지 않는다
   *  (aiAccountStatus 와 같은 교리: 모르면서 «미로그인» 이라고 하면 로그인한 사람을 막는다). */
  loggedIn: boolean | null;
  /** 무엇으로 쟀나 — file=자격 파일 존재 · probe=`<bin> <args>` exit 0 · none=잴 방법이 없다 */
  how: "file" | "probe" | "none";
  /** 사람이 밟을 로그인 절차(catalog.loginSteps — 실측된 것만). */
  steps: string[];
}

/**
 * 하네스 바이너리(`command -v <bin>` · 로그인 프로브)를 돌릴 자리 — 매니지드면 **그 사람의 세션 컨테이너**다.
 *
 *  ⚠ #3668 T3 — 종전엔 파일 op 자리(`memberSh(osUser, …)` = 테넌트 파일 op 컨테이너)로 나갔다. 그 자리는 T3 에서
 *   gVisor 를 걷고 게이트웨이 박스의 상주 헬퍼로 내려간다 — 거기서 하네스 바이너리가 돌면 «우리가 안 쓴 코드»가
 *   샌드박스 없이 CP 박스에서 도는 것이 되고, 커널 LPE 한 발의 폭발반경이 CP 전체가 된다. T2 가 세운 판별 기준
 *   («누가 코드를 정하나») 으로 이건 명백히 프로그램 실행이라 세션 컨테이너로 보낸다 — ai-login-run.spawnAt 이
 *   로그인 러너에 대해 이미 하는 일이고, 자리(ensureHarnessSeat)도 그것과 공유한다.
 *  반환 null = 세션 경계 중계가 없는 배포(셀프호스트) — 거기선 한 박스에 다 있어 호출부가 종전 자리를 쓴다.
 *  ⚠ 던지면 «자리를 못 얻었다» 다. 호출부는 그걸 **모름**으로 옮겨야 한다 — 게이트웨이 자리로 접으면 아래
 *   aiLoginCheck ① 머리말의 거짓 «미설치» 가 그대로 돌아온다.
 */
async function harnessSeat(user: LivelyUser, key: string, osUser: string): Promise<MemberExecAt | null> {
  if (!sessionExecConfigured()) return null;
  const seat = gatewayCapability("harnessSeat");
  if (!seat) return null;   // 노드 에이전트 — 세션을 만들 수 없다(DB 없음이 계약). 종전 자리를 쓴다
  return { osUser, sessionId: await seat.ensure(user, key) };
}

/**
 * (#4067) 자리를 띄우지 않고 «설치됨» 을 답할 수 있으면 그 답 — 아니면 undefined(호출부가 종전대로 자리를 본다).
 *
 *  ⚠ 왜(실측 2026-09-17, 상민님 새 워크스페이스): 확인 한 번에 멤버 세션 컨테이너(노드 예약 1024MB)를 띄웠다.
 *   붐비는 노드에선 그 확인조차 `LVLY_NODE_CAPACITY` 로 못 섰고, 로그인 판을 CP 로 옮긴 뒤에도 이 확인이 남으면
 *   «로그인했어요» 한 번에 여전히 컨테이너가 뜬다. 설치 여부는 **이미지의 성질**이지 사람마다 다른 사실이 아니다 —
 *   배포가 이미지와 함께 싣는 목록(execTopology.sessionHarnesses)으로 답한다.
 *  · 자리를 쓰는 배포(세션 경계 중계 + 자리 능력)에서만 대신한다 — 그 밖은 원래 자리를 안 띄운다.
 *  · 자격 **파일** 하네스만 — 프로브 하네스(agy)는 로그인 판정 자체가 그 자리에서 CLI 를 돌려야 해서 자리가 남는다(예외).
 *  · 목록이 없거나 깨졌으면(null) 모름 → 종전 자리. 대리값을 지어내지 않는다.
 */
export function listedHarnessInstalled(key: string): boolean | undefined {
  if (!harnessHasCredential(key)) return undefined;
  if (!sessionExecConfigured() || !gatewayCapability("harnessSeat")) return undefined;
  const listed = execTopology().sessionHarnesses;
  return listed ? listed.includes(key) : undefined;
}

// `sh -c` 한 줄을 주어진 자리에서 돌린다. 자리가 있으면 그 경계(세션 컨테이너 또는 멤버 uid), 없으면 게이트웨이 로컬.
//  ⚠ 경계로 나갈 때 HOME 을 **명시**한다: 중계 exec 환경엔 그 유저의 passwd 항목이 없어 $HOME 이 다르고(memberLoggedInHarnesses
//   머리말과 같은 함정), agy 는 자격을 HOME 기준으로 찾으므로 그 한 글자에 판정이 통째로 뒤집힌다.
//  반환: true=exit 0 · false=exit≠0 · null=상한 초과/실행 자체 실패(=모름).
//  ⚠ **stdin 을 반드시 닫는다**(`< /dev/null`). execFile 은 자식에게 stdin 파이프를 주고 **EOF 를 안 보내는데**,
//   agy 는 그 자리에서 영원히 멈춘다 — 실측(2026-08-26, 프리뷰 라이브): 파이프면 25초 상한까지 매달렸고
//   `< /dev/null` 이면 3.1초에 exit 0 이었다. 이 함정은 특히 고약하다: 셸에서 손으로 치면 TTY 라 잘 되고
//   **서버에서만** 조용히 '모름' 이 된다 → 제미나이 사용자 전원이 «확인하지 못했어요» 를 본다(고친 것을
//   다시 반쯤 고장 낸 셈이 된다). 로그인 프로브는 사람 입력을 받을 일이 없으므로 닫는 것이 늘 옳다.
async function runAtSeat(at: ExecAt | null, line: string): Promise<boolean | null> {
  const cmd = `${line} < /dev/null`;
  let t: ReturnType<typeof setTimeout> | undefined;
  const timer = new Promise<null>((r) => { t = setTimeout(() => r(null), PROBE_TIMEOUT_MS); });
  const run = (async (): Promise<boolean | null> => {
    try {
      if (at) {
        const osUser = execAt(at).osUser;
        await memberSh(at, `HOME="${MEMBER_HOME_BASE}/${osUser}" ${cmd}`);
        return true;
      }
      if (process.platform === "win32") return null;   // 게이트웨이가 윈도우면 `sh -c` 가 없다 — 지어내지 않고 '모름'
      await execFileAsync("sh", ["-c", cmd], { timeout: PROBE_TIMEOUT_MS });
      return true;
    } catch { return false; }
  })();
  try { return await Promise.race([run, timer]); } finally { clearTimeout(t); }
}

/**
 * (#4970) 게이트웨이 자리에서 `sh -c` 한 줄 — 셀프호스트 설치 확인(harness-installed.ts)이 runAtSeat 의 처방(stdin 닫기·상한·윈도우 모름)을
 *  그대로 쓰게 내보낸다. 설치 확인 자체는 노드 번들 밖(게이트웨이 전용)에 둔다 — 노드 에이전트는 «DB 없음» 이 계약이라 딸려 오는 모듈을 늘리지 않는다.
 */
export function runAtGatewaySeat(line: string): Promise<boolean | null> { return runAtSeat(null, line); }

/** 고른 AI 하나를 판정한다. 뜨거운 경로가 아니다 — 사람이 «로그인했어요» 를 누른 그 순간에만 부른다. */
export async function aiLoginCheck(user: LivelyUser, key: string): Promise<AiLoginCheck> {
  const h = HARNESSES.find((x) => x.key === key);
  if (!h || !h.bin) throw new HttpError(404, `모르는 AI: ${key}`);
  const osSt = await memberOsStatus(ownerId(user));
  //  #2232 — 매니지드 중계 배포(LIVELY_MEMBER_EXEC)에선 게이트웨이에 멤버 OS 유저가 없어 provisioned=false 지만, 프로브(agy 등)는
  //   **그 사람 자리(멤버 홈)** 에서 돌아야 한다. null 로 접으면 게이트웨이 자기 자리에서 돌아 늘 «미로그인» — 원준님 실측(2026-08-28):
  //   Antigravity 로그인을 끝내고 입력칸까지 봤는데 «아직 로그인이 안 보여요». aiAccountStatus 의 relayed 분기와 같은 사고.
  const osUser = (osSt.ready && osSt.provisioned) || memberExecConfigured() ? osSt.osUser : null;
  const out: AiLoginCheck = {
    harness: h.key, label: h.label, bin: h.bin,
    installed: null, loggedIn: null, how: "none", steps: h.loginSteps ?? [],
  };
  // #4067 — 자리 없이 답할 수 있으면 자리를 띄우지 않는다(listedHarnessInstalled 머리말). 로그인은 ② 와 같은 판정이다.
  const listed = osUser ? listedHarnessInstalled(h.key) : undefined;
  if (listed !== undefined) {
    out.installed = listed;
    if (!listed) return out;
    out.how = "file";
    out.loggedIn = (await aiAccountStatus(user, osSt)).find((a) => a.key === h.key)?.loggedIn ?? null;
    return out;
  }
  // 하네스 바이너리를 돌릴 자리(#3668 T3) — 매니지드면 세션 컨테이너, 셀프호스트면 null(호출부가 종전 자리를 쓴다).
  //  자리를 못 얻으면 **모름**으로 끝낸다(installed=null) — 게이트웨이 자리로 접으면 아래 ① 의 거짓 «미설치» 다.
  let seat: MemberExecAt | null = null;
  if (osUser) {
    try { seat = await harnessSeat(user, h.key, osUser); } catch { return out; }
  }

  // ① 설치 — **새 세션이 실제로 뜰 자리**에서 본다. 매니지드면 그 사람의 세션 컨테이너(seat), 셀프호스트면
  //  게이트웨이 자신(seat=null — 한 박스라 같은 자리다). bin 은 우리 상수표에서만 오므로 셸 문자열에 사용자 입력이 없다.
  //  ⚠ 여기서 **파일 op 자리(memberSh(osUser,…))를 보면 틀린다**(2026-08-27 라이브 실측). 그 중계는 테넌트의 파일 op
  //   컨테이너로 exec 하는데, 하네스가 실제로 도는 곳은 **멤버 세션 컨테이너**다. 그 둘은 이미지가 다를 수 있다.
  //  ⚠ **게이트웨이 자신을 보는 것도 매니지드에선 틀린다**(#3668 T3, 실측 2026-09-08). 종전 판이 그렇게 했고 근거는
  //   «게이트웨이는 롤마다 테넌트 이미지와 같은 태그로 뜬다» 였는데, 그 전제는 #2454(이미지 역할 분할)가 없앴고
  //   #3630 2단계(게이트웨이를 gVisor 밖 호스트 프로세스로)가 확정적으로 깼다 — 지금 게이트웨이의 PATH 는 **gw 이미지**
  //   rootfs 이고 거기엔 agy·claude·codex·grok 이 **하나도 없다**(lvly-box 실측: `/usr/local/bin` = corepack·node·npm·npx·yarn).
  //   그대로 두면 매니지드 온보딩이 **모두에게** «이 자리엔 <AI> 가 없어요» 라고 말한다. 대리값을 고치는 대신 **실물**
  //   (그 사람의 세션 컨테이너)을 본다 — 대리값이 다시 어긋날 축이 없어진다.
  //  자격(loggedIn)도 같은 자리가 맞다: 홈은 볼륨이라 어느 컨테이너에서 봐도 같은 파일이다.
  out.installed = await runAtSeat(seat, `command -v "${h.bin}" >/dev/null 2>&1`);
  if (out.installed !== true) { await releaseSeat(user, h.key); return out; }   // 없는 CLI 에 로그인을 물어봐야 답은 늘 '미로그인' 이다 — 묻지 않는다

  // ② 로그인 — 자격 파일이 있는 하네스는 **aiAccountStatus 를 그대로 쓴다**(맥 키체인·멀티프로필·격리 분기가
  //  전부 그 안에 있고, 여기서 다시 짜면 그중 하나를 빠뜨려도 아무 오류가 안 난다).
  if (harnessHasCredential(h.key)) {
    out.how = "file";
    out.loggedIn = (await aiAccountStatus(user, osSt)).find((a) => a.key === h.key)?.loggedIn ?? null;
    return out;
  }
  // 자격 파일이 없는 하네스(antigravity)는 CLI 에게 직접 묻는다.
  const probe = HARNESS_PROBE[h.key];
  if (!probe) return out;   // 잴 방법이 없으면 정직하게 침묵한다(how="none") — 화면이 지어내지 않는다
  out.how = "probe";
  // ⚠ 프로브는 **그 사람의 자리에서** 돌아야 한다 — 그 사람의 자격(HOME)을 봐야 하기 때문이다. 그런데 그 자리에
  //  바이너리가 없을 수 있다(위 ① 머리말의 이미지 어긋남). 그러면 프로브의 실패는 «미로그인» 이 아니라
  //  «잴 수 없음» 이다 — 그걸 false 로 접으면 로그인한 사람에게 «아직 로그인이 안 보여요» 라고 한다.
  const probeAt: ExecAt | null = seat ?? osUser;   // 매니지드=세션 컨테이너(#3668 T3) · 셀프호스트 격리=멤버 자리(종전)
  if (await runAtSeat(probeAt, `command -v "${h.bin}" >/dev/null 2>&1`) !== true) {
    out.loggedIn = null;   // 모름 — 화면은 절차를 보여 주고 «확인하지 못했어요» 를 덧붙인다
    return out;
  }
  out.loggedIn = await runAtSeat(probeAt, `${h.bin} ${probe.join(" ")} >/dev/null 2>&1`);
  if (out.loggedIn === true) await releaseSeat(user, h.key);   // 이어졌다 — 더 물어볼 게 없으니 자리를 놓는다
  return out;
}

/** 판정이 끝났으면 하네스 자리를 놓는다(#3668 T3). 로그인 러너가 쓰는 하네스면 no-op — dropProbeSeat 머리말. */
async function releaseSeat(user: LivelyUser, key: string): Promise<void> {
  try { await gatewayCapability("harnessSeat")?.drop(user, key); }
  catch { /* 못 치웠다 — 판정 결과를 뒤집을 일이 아니다(회수기가 거둔다) */ }
}

// box_ 홈의 파일 삭제(로그아웃) — 같은 drop-priv 경계. rm -f 라 없는 파일에도 성공(멱등).
async function memberFileRemove(osUser: string, rel: string): Promise<void> {
  await memberSh(osUser, `rm -f "/home/${osUser}/${rel}"`);
}
// box_ 홈에 자격 파일이 있는 하네스들(#1884) — 종전 `memberClaudeLoggedIn` 은 claude 파일만 봐서, codex 로만 로그인한
//  멤버는 memberOsStatus.loggedIn=false → 컨트롤플레인 T9 관문(자율 파이프라인 가동)이 영영 안 열렸다. 표(HARNESS_CRED)의
//  하네스를 전부 본다.
//
//  ⚠ **한 번의 왕복으로 전부 본다.** 종전 판은 하네스마다 `await memberFileExists` 를 순차로 걸었다. 로컬 격리에서는
//   drop-priv 한 번이라 싸지만, **중계 배포(매니지드)에서는 한 번이 게이트웨이 → 허브 → 노드 → docker exec 이다.**
//   실측 2026-08-28(프로덕션): 그래서 온보딩의 «ChatGPT 가 연결돼 있는지 확인하고 있어요…» 와 [로그인했어요] 가
//   **10초 넘게** 걸렸다 — 사람은 그 사이 로그인이 안 된 줄 안다. 표가 늘어날수록 더 느려지는 모양이라 접는다.
//   (키·경로는 우리 표의 리터럴이고 osUser 는 슬러그라 셸 주입 여지가 없다.)
//  ⚠ 왜 게이트웨이 로컬 fs 를 안 보나: 게이트웨이는 멤버 700 홈을 '읽지' 못하고(격리의 본질), 중계 배포에서는
//   그 홈이 **게이트웨이가 아니라 실행 노드**에 있다. 로컬에서 보면 늘 false = #1471 부류의 거짓 '미로그인'이다.
//   경로도 $HOME 이 아니라 명시 /home/<osUser> 다 — 중계 exec 환경엔 그 유저의 passwd 항목이 없어 $HOME 이 다르다.
//  반환 null = **확인 자체를 못 했다**(중계 실패). 빈 배열(= 확인했고 하나도 없다)과 다르다 — 아래 judgeMemberOs
//   가 그 둘을 «미로그인» 과 «모름» 으로 갈라 읽는다.
async function memberLoggedInHarnesses(osUser: string): Promise<string[] | null> {
  const entries = Object.entries(HARNESS_CRED);
  //  마지막 `true` 가 없으면 아무 파일도 없을 때 스크립트가 1 로 끝나 «중계 실패» 와 구분되지 않는다.
  const script = entries.map(([key, rel]) => `[ -f "/home/${osUser}/${rel}" ] && echo ${key}`).join("\n") + "\ntrue";
  try {
    const seen = new Set((await memberShOut(osUser, script)).split(/\s+/).filter(Boolean));
    return entries.map(([key]) => key).filter((key) => seen.has(key));
  } catch { return null; }   // 중계가 안 되면 «없다» 가 아니라 **판정 불가** — 상위가 그 뜻으로 읽는다
}
// box_ 홈 dir 존재 — **OS 유저와 별개**로 본다. 홈 부모(/home)는 755 라 게이트웨이가 stat 할 수 있고
//  (내용은 700 이라 여전히 못 읽는다), 이 한 비트가 아래 '고아 홈' 판정의 유일한 근거다.
async function memberHomeExists(osUser: string): Promise<boolean> {
  // 중계 배포(매니지드)는 홈이 **게이트웨이가 아니라 실행 노드**에 있다 — 로컬 stat 은 늘 false 다
  //  (memberLoggedInHarnesses 머리말과 같은 함정). 자격 확인과 같은 자리에서 본다.
  if (memberExecConfigured()) {
    try { await memberSh(osUser, `test -d "/home/${osUser}"`); return true; } catch { return false; }
  }
  try { return (await fsp.stat(path.join(MEMBER_HOME_BASE, osUser))).isDirectory(); }
  catch { return false; }
}

/**
 * 게이트웨이가 지금 손댈 수 있는 그 멤버의 격리 홈(OS 이름). 없으면 null.
 *  매니지드에는 멤버 OS 계정이 없어(memberOsStatus 의 ★) 계정이 아니라 홈이 있는지를 중계로 본다.
 */
export async function reachableMemberHome(memberId: string): Promise<string | null> {
  const osUser = osUsername(userSlug({ userId: memberId } as LivelyUser));
  const there = memberExecConfigured() ? await memberHomeExists(osUser) : isolationInfraReady() && await osUserExists(osUser);
  return there ? osUser : null;
}

// OS 격리 상태(#524) — UI 표시용 + 컨트롤플레인의 '이 멤버가 로그인했나' 판정 입력.
//  ready=인프라 준비(활성+Linux+box-spawn) · provisioned=이 멤버 box_<slug> 존재 · loggedIn=box_ 홈에
//  **어느 하네스든**(claude·codex·grok — HARNESS_CRED) 자격증명 있음(drop-priv 확인, #1884) · orphanHome=홈은 남았는데 OS 유저가 없음(아래).
export interface MemberOsStatus {
  ready: boolean;
  provisioned: boolean;
  osUser: string;
  /** null = **알 수 없음**(orphanHome). false 는 '확실히 미로그인'일 때만 — aiAccountStatus 와 같은 교리. */
  loggedIn: boolean | null;
  /** 자격 파일이 확인된 하네스 key 목록(#1884). loggedIn=true 면 ≥1개. 컨트롤플레인·화면이 "어느 AI 로 로그인됐나"를 말할 때 쓴다. */
  loggedInHarnesses: string[];
  /** 홈(/home/box_<slug>)은 실재하는데 그 OS 유저가 없다 = passwd 초기화 드리프트. 아래 판정 주석 참조. */
  orphanHome: boolean;
}

/**
 * (순수 — 테스트 seam) OS 격리 신호에서 로그인 판정. **미탐이 아니라 '모름'을 정직하게 낸다.**
 *
 * ⚠ 왜 세 갈래인가: 홈(/home/box_<slug>)과 OS 유저(/etc/passwd)의 수명이 **다를 수 있다**.
 *   컨테이너 배포(매니지드 테넌트)에서 /home 은 영속 볼륨이고 /etc/passwd 는 컨테이너 수명이라,
 *   컨테이너를 다시 만들면 **자격증명이 든 홈은 그대로인데 그 홈의 주인 유저만 사라진다**.
 *   그 상태에서 종전 코드는 `provisioned=false → loggedIn=false`(= '이 사람은 로그인 안 했다')로 단정했는데,
 *   그건 거짓말이다 — 자격은 디스크에 있고 다음 세션의 lazy provision(ensureMemberOsUser)이 되살린다.
 *   실측(#1471): 매니지드 테넌트에서 이 거짓 false 때문에 컨트롤플레인이 자율 파이프라인을 영영 안 켰다.
 *   드롭-프리브할 유저가 없어 **확인할 방법 자체가 없으므로** 답은 false 가 아니라 null(모름)이다.
 */
export function judgeMemberOs(i: {
  ready: boolean; provisioned: boolean; homeExists: boolean; credExists: boolean;
  /**
   * 자격 확인을 **실제로 돌렸나**(#2148). 로컬 확인은 drop-priv 가 필요해 passwd 항목(provisioned)이 전제지만,
   * 중계 확인은 경로만 있으면 된다 — 그래서 provisioned 가 false 여도 답을 얻을 수 있다.
   */
  credChecked?: boolean;
  /**
   * 확인을 **시도했는데 중계가 실패**했나(#2055 후속). true 면 답은 false 가 아니라 null(모름)이다.
   *  ⚠ 실측 2026-08-28 프로덕션: 컨트롤플레인이 두 프로세스로 떠(reusePort) 노드 채널이 한쪽에만 붙는 바람에
   *   멤버 중계 호출의 **절반이 503** 이었다. 그 실패를 «파일 없음» 으로 삼키던 종전 코드는, codex 로그인을
   *   막 마친 사람에게 «아직 로그인이 안 보여요» 를 반복해서 보여 줬다. 인프라 장애가 사람에게 거짓말이 된다.
   */
  credScanFailed?: boolean;
}): { loggedIn: boolean | null; orphanHome: boolean } {
  // 시도했으나 확인하지 못했다 = 모름. 이 파일의 나머지 판정과 같은 원칙이다(머리말: "미탐이 아니라 '모름'").
  if (i.credScanFailed) return { loggedIn: null, orphanHome: false };
  // 확인을 실제로 돌렸으면 **그 답이 권위다.** passwd 항목 유무는 그 답을 뒤집을 근거가 아니다 — 매니지드에서는
  //  멤버 OS 계정이 아예 없는 것이 정상이고(uid 는 테넌트, member-exec-relay 머리말), 그걸 '미로그인'으로 읽으면
  //  자율 파이프라인이 영영 안 켜진다(2026-08-27 실측: 가동 성공 누적 0건).
  if (i.provisioned || i.credChecked) return { loggedIn: i.credExists, orphanHome: false };
  const orphanHome = i.ready && i.homeExists;                                 // 홈만 남음 → 확인 불가
  return { loggedIn: orphanHome ? null : false, orphanHome };                 // 홈도 없으면 확실히 미로그인
}

/**
 * 방금 확인한 로그인 상태(#6820) — 확인 한 번이 도우미 프로그램 둘을 띄우고, 매니지드에서는 그것이 모두 게이트웨이의 CPU 를 쓴다.
 *  열어 둔 «가져오기» 화면 하나가 8초마다 일곱 번 물었다.
 *  보여 주기만 하는 화면은 5초 안에 확인한 답을 함께 쓴다(recentMemberOsStatus). 화면이 되묻는 8초보다 짧아, 되물을 때마다 새로 본다.
 *  로그인을 보고 무엇을 정하는 곳(로그인 확인 · 로그아웃 · 작업 접수)은 memberOsStatus 를 부른다. 늘 새로 보고, 그 답을 다음 화면이 쓴다.
 *  확인하지 못한 답은 남기지 않는다. 서버가 그 사람의 계정이나 로그인 파일을 바꾸면 forgetMemberOsStatus 로 버린다.
 */
const RECENT_LOGIN_MS = 5_000;
const recentLogins = perTenantState(() => new Map<string, { at: number; out: Promise<MemberOsStatus> }>());   // 구성원 id 는 워크스페이스마다 겹친다

export function recentMemberOsStatus(memberId: string): Promise<MemberOsStatus> {
  const kept = recentLogins().get(memberId);
  return kept && performance.now() - kept.at < RECENT_LOGIN_MS ? kept.out : memberOsStatus(memberId);
}

export function forgetMemberOsStatus(memberId: string): void { recentLogins().delete(memberId); }

export function memberOsStatus(memberId: string): Promise<MemberOsStatus> {
  const recent = recentLogins(), asked = { at: performance.now(), out: readMemberOsStatus(memberId) };
  recent.set(memberId, asked);
  const drop = (): void => { if (recent.get(memberId) === asked) recent.delete(memberId); };
  asked.out.then((st) => { if (st.loggedIn === null) drop(); }, drop);
  return asked.out;
}

async function readMemberOsStatus(memberId: string): Promise<MemberOsStatus> {
  const osUser = osUsername(userSlug({ userId: memberId } as LivelyUser));
  const ready = isolationInfraReady();
  const provisioned = await osUserExists(osUser);
  // ★ 중계 배포(매니지드)에는 **멤버 OS 계정이 아예 없다** — 중계는 테넌트 tmux 컨테이너로 나가고 그 안의 uid 는
  //  테넌트다(member-exec-relay 머리말: "컨테이너 안엔 멤버 계정이 없어 uid 는 테넌트다"). 즉 provisioned 는
  //  구조적으로 영원히 false 인데, 종전엔 그걸 자격 확인의 **전제**로 삼아 로그인이 영영 안 보였다.
  //  자격 확인 자체는 경로만 있으면 되므로(자격 확인은 중계를 탄다) 중계가 있으면 그냥 돌린다.
  const credChecked = provisioned || memberExecConfigured();
  const scan = credChecked ? await memberLoggedInHarnesses(osUser) : null;
  const loggedInHarnesses = scan ?? [];
  const credExists = loggedInHarnesses.length > 0;
  const homeExists = provisioned ? true : await memberHomeExists(osUser);
  return {
    ready, provisioned, osUser, loggedInHarnesses,
    ...judgeMemberOs({ ready, provisioned, homeExists, credExists, credChecked, credScanFailed: credChecked && scan === null }),
  };
}

// ── 내 AI 계정(#1085) — 관리탭 [내 설정 ▸ 내 AI 계정] 카드. "내 AI 세션이 어느 AI(Claude Code·Codex)로,
//  누구 계정으로 뜨나" 를 한 자리에서 보고 로그인/로그아웃한다. 자격증명이 **어디 사는지**(scope)가 셋으로 갈리고,
//  로그아웃 가능 여부는 전적으로 거기서 결정된다:
//   · isolated — 멤버 OS 계정(box_) 홈(#524). 게이트웨이는 700 홈을 못 읽으니 drop-priv 로 존재확인·삭제만 한다.
//   · profile  — 비격리 박스의 멤버별 dir(~/.lively/profiles/<slug>/claude, #346·#1014). 게이트웨이 소유 → 직접.
//   · shared   — 호스트 공유 홈. **다른 구성원 세션이 쓰는 바로 그 자격**이라 로그아웃을 막는다(남의 세션이 끊긴다).
//  ⚠ Codex 는 비격리 경로에 멤버별 홈 주입(CODEX_HOME)이 없다 — claude 의 CLAUDE_CONFIG_DIR(#1014) 에 해당하는 게
//   아직 없어서다. 그래서 그 박스에서는 shared 로 **정직하게** 표시하고 로그아웃을 잠근다(있는 척하지 않는다).
export interface AiAccountStatus {
  key: string; label: string;
  scope: "isolated" | "profile" | "shared";
  loggedIn: boolean | null;   // null = **알 수 없음**(아래 키체인 한계). false 는 '확실히 미로그인'일 때만.
  canLogout: boolean;
  where: string;   // 자격증명이 사는 자리(사람이 읽는 설명)
  /**
   * 무엇으로 쟀나 — `file`=자격 파일/키체인 · `probe`=CLI 에게 직접 물어야 안다(agy).
   *
   *  ⚠ probe 인 행은 이 목록에서 **재지 않는다**(loggedIn=null 로 나간다). 프로브는 네트워크를 타서
   *   실측 4.3초인데 이 목록은 여러 화면이 부르기 때문이다. 화면이 필요할 때
   *   `POST /api/ui/me/ai-accounts/check` 로 그 행만 따로 묻는다.
   */
  how: "file" | "probe";
  /**
   * (#5031) 이 사람의 서버 개인 계정(격리 박스의 box_<사람>)이 **아직 없다** — 그래서 어느 AI 에도 로그인돼 있을 수 없다(false 가 사실이다).
   *  처음 설정은 이 줄의 [연결]을 누를 때 계정을 만든다(login-seat-prep). 격리 박스가 아니거나 계정이 있으면 없다(생략).
   */
  pending?: boolean;
}
// macOS 키체인의 Claude 자격 존재 확인 — Claude Code 는 **맥에서 자격을 파일이 아니라 키체인**
//  ("Claude Code-credentials")에 넣는다. 그래서 `.credentials.json` 부재를 '미로그인'으로 읽으면 거짓말이 된다
//  (실측: 키체인엔 로그인돼 있는데 파일은 없음 → 화면이 '연결 안 됨'으로 나와 사용자가 바로 잡아냈다).
//  ⚠ **비밀은 읽지 않는다** — `-g`(비밀 출력) 없이 항목 존재만 exit code 로 본다(토큰이 로그·응답에 안 실린다).
//  ⚠ 키체인은 **OS 유저 단위**다 → 프로필 dir(CLAUDE_CONFIG_DIR)로 갈리지 않는다. 그래서 맥에서 claude 는
//   구조적으로 '이 서버 공용'이다(아래 scope='shared' 강제). launchd 처럼 키체인에 못 닿는 맥락이면 실패 →
//   그 땐 알 수 없음(null)으로 남는다(종전 동작, 무회귀).
async function macClaudeKeychainHas(): Promise<boolean> {
  try {
    await execFileAsync("security", ["find-generic-password", "-s", "Claude Code-credentials"], { timeout: 5000 });
    return true;
  } catch { return false; }
}
//  osSt — 호출자가 방금 잰 OS 격리 상태를 넘기면 다시 재지 않는다(drop-priv 확인을 아낀다 — memberLoggedInHarnessesAny).
//  isMember — 계정을 만들 수 있는 사람인가(memberOsState 의 getMember 와 같은 축). 시험이 DB 없이 갈아 끼운다.
export async function aiAccountStatus(user: LivelyUser, osSt?: MemberOsStatus,
  deps: { isMember?: (id: string) => Promise<boolean> } = {}): Promise<AiAccountStatus[]> {
  osSt ??= await memberOsStatus(ownerId(user));
  const isolated = osSt.ready && osSt.provisioned;
  //  #2232 — 매니지드(중앙 게이트웨이 + 노드의 세션 컨테이너, LIVELY_MEMBER_EXEC 중계)에선 게이트웨이에 멤버 OS 유저가 없어
  //   provisioned=false 다. 그런데 자격 판정은 memberOsStatus 가 이미 **중계로 멤버 홈(/home/box_*)을 봤다**(credChecked).
  //   그걸 안 쓰고 아래 프로필/공유 분기로 떨어지면 게이트웨이 **자기 홈**(/root)을 보고 «미로그인» 이 된다 —
  //   실측 2026-08-28(원준님): 로그인 창에서 /login 을 끝냈는데도 «아직 로그인이 안 보여요». 자격 파일은
  //   homes/box_<id>/.claude/.credentials.json 에 멀쩡히 있었다. 중계 배포도 멤버 축으로 본다.
  const relayed = !isolated && memberExecConfigured();
  //  (#5031) 격리 박스인데 이 사람 계정이 아직 없다 — 종전엔 아래 프로필/공유 분기로 떨어져 **게이트웨이 공용 홈**의 자격을 그 사람 것처럼
  //   «연결됨» 으로 보였다(그래서 처음 설정은 계정이 다 만들어질 때까지 목록을 숨겨야 했다). 계정이 없으면 그 사람 자격은 어디에도 없다 —
  //   공용을 재지 않고 «연결 전» 으로 답한다. 계정은 [연결] 때 만든다. 판정은 memberOsState 의 absent 와 같은 축(격리 장치 · 사람 id ·
  //   구성원) — 구성원이 아닌 주체(에이전트 토큰 등)는 계정이 만들어지지 않고 공용으로 돌므로 종전 판정 그대로다.
  //   홈만 남은 계정(orphanHome — OS 유저는 지워졌는데 홈이 남음)은 다시 만들면 그 홈의 자격을 이어받을 수 있어 «모름»(null)이다.
  const ownId = ownerId(user);
  const isMember = deps.isMember ?? (async (id: string) => !!(await getMember(id)));
  const pending = !isolated && !relayed && osSt.ready && !!ownId && await isMember(ownId).catch(() => false);
  const pendingWhere = `내 격리 계정(${osSt.osUser}) — 아직 없어요. 이 서버에서 AI 를 연결할 때 만들어요`;
  const pendingLogin: boolean | null = osSt.orphanHome ? null : false;
  const darwin = process.platform === "darwin";
  const out: AiAccountStatus[] = [];
  for (const h of HARNESSES) {
    const rel = HARNESS_CRED[h.key];
    if (!rel) {
      //  ★ #2477 — 자격이 **파일로 안 남는** 하네스(agy)도 목록에 낸다. 종전엔 여기서 그냥 건너뛰어
      //   [내 AI 계정]에 **아예 안 보였고**, 그래서 온보딩을 끝낸 사람에게는 agy 를 잇는 자리가
      //   화면 어디에도 없었다(상민님 2026-09-01 지적으로 드러났다).
      //   ⚠ 그렇다고 여기서 프로브를 돌리지 않는다 — 4.3초·네트워크인데 이 목록은 여러 화면이 부른다.
      //    «모름(null)» 으로 내보내고, 그 행이 궁금한 화면이 check 로 따로 묻는다. 모르는 것을 false 로
      //    접지 않는 것이 이 파일의 교리다(모르면서 «미로그인» 이라 하면 로그인한 사람을 막는다).
      if (!h.bin || !harnessLoginProbe(h.key)) continue;   // 셸 등 — 로그인 개념도 잴 방법도 없다
      if (pending) { out.push({ key: h.key, label: h.label, scope: "isolated", where: pendingWhere, loggedIn: pendingLogin, canLogout: false, how: "probe", pending: true }); continue; }
      out.push({
        key: h.key, label: h.label,
        scope: isolated || relayed ? "isolated" : "shared",
        where: isolated || relayed ? `내 세션 홈(${osSt.osUser}) — 자격이 파일로 남지 않아 CLI 에게 물어 확인합니다`
          : "이 서버의 그 CLI — 자격이 파일로 남지 않아 CLI 에게 물어 확인합니다",
        loggedIn: null, canLogout: false, how: "probe",
      });
      continue;
    }
    let scope: AiAccountStatus["scope"]; let where: string;
    let loggedIn: boolean | null;
    if (pending) {
      out.push({ key: h.key, label: h.label, scope: "isolated", where: pendingWhere, loggedIn: pendingLogin, canLogout: false, how: "file", pending: true });
      continue;
    }
    if (isolated || relayed) {
      scope = "isolated"; where = relayed ? `내 세션 홈(${osSt.osUser})의 ${rel}` : `내 격리 계정(${osSt.osUser}) 홈의 ${rel}`;
      // memberOsStatus 가 같은 표(HARNESS_CRED)로 이미 drop-priv/중계 확인했다. 그 확인이 실패했으면(null) 여기서도 모르는 것이다.
      loggedIn = osSt.loggedIn === null ? null : osSt.loggedInHarnesses.includes(h.key);
    } else if (h.key === "claude" && darwin) {
      // 맥 = 키체인(OS 유저 단위) → 멤버별로 갈릴 수 없다. 공용으로 **정직하게** 표시한다.
      scope = "shared"; where = "이 서버 macOS 키체인(Claude Code-credentials)";
      loggedIn = await macClaudeKeychainHas() ? true : null;   // 못 찾음 = 미로그인일 수도, 키체인 접근 불가일 수도
    } else if (h.key === "claude" && process.env.LIVELY_MULTIPROFILE !== "0") {
      const file = path.join(profileConfigDir(user), ".credentials.json");
      scope = "profile"; where = file;
      loggedIn = await fsp.access(file).then(() => true, () => false);
    } else {
      const file = path.join(os.homedir(), rel);
      scope = "shared"; where = file;
      loggedIn = await fsp.access(file).then(() => true, () => false);
    }
    // 지울 수 있을 때만 로그아웃을 연다 — 공용 계정(남의 세션까지 끊김)·미로그인·탐지불가는 잠근다.
    out.push({ key: h.key, label: h.label, scope, where, loggedIn, canLogout: loggedIn === true && scope !== "shared", how: "file" });
  }
  return out;
}

/** 보여 주기만 하는 화면이 읽는 AI 계정 목록 — 로그인은 5초 안에 확인한 답이 있으면 그것을 쓴다(recentMemberOsStatus). */
export async function recentAiAccounts(user: LivelyUser): Promise<AiAccountStatus[]> {
  return aiAccountStatus(user, await recentMemberOsStatus(ownerId(user)));
}

// #1884 헤드리스 하네스 선택 입력 — 이 멤버가 **어느 하네스로든** 로그인돼 있나. 격리 홈(box_) drop-priv 확인과
//  비격리 프로필/공유 경로 판정을 aiAccountStatus 한 번으로 합친다(격리면 그 안에서 memberOsStatus 결과를 재사용).
//  loggedIn=null('모름' — 맥 키체인 접근 불가 등)은 넣지 않는다: 모르는 걸 로그인으로 치면 자격 없는 하네스로 잡이
//  나가 무출력 hang 이 된다(#1101 부류). 못 찾으면 [] — 호출자(node/headless-harness)가 claude 기본으로 접는다.
export async function memberLoggedInHarnessesAny(memberId: string, osSt?: MemberOsStatus): Promise<string[]> {
  const user = { userId: memberId, email: "", scopes: [], projects: [] } as LivelyUser;
  osSt ??= await memberOsStatus(memberId);
  const accts = await aiAccountStatus(user, osSt);
  return [...new Set([...osSt.loggedInHarnesses, ...accts.filter((a) => a.loggedIn === true).map((a) => a.key)])];
}

/** 자격 **파일이 없는** 하네스(antigravity) — 로그인 여부를 프로브로만 잴 수 있는 것들. */
export function probeOnlyHarnessKeys(): string[] {
  return Object.keys(HARNESS_PROBE).filter((k) => !harnessHasCredential(k));
}

/**
 * 이 멤버가 **실제로 돌릴 수 있는** 하네스(#1631). 위 함수는 자격 **파일**만 보므로 자격 파일이 없는
 *  하네스(antigravity=제미나이)를 구조적으로 못 본다 — 그래서 제미나이만 이은 사람은
 *  `welcome.ai_harnesses` 가 비어 리브가 안 열리고(planLivKickoff skip), 헤드리스 잡은 기본값 `claude` 로
 *  떨어져 무출력 hang 이 됐다. 화면은 그 사람에게 «Gemini 로그인이 확인됐어요» 라고 확정해 준 뒤였다.
 *
 * ⚠ 프로브는 비싸다(실측 4.3초·상한 25초). 그래서 **파일 표가 빈 경우에만** 돌린다 — 그 순간이 곧
 *  «AI 안 이었음» 이라 말하려는 순간이라, 비용은 어차피 막힐 사람에게만 들고 나머지는 프로브 0회다.
 *  판정 자체는 순수 함수로 갈라 뒀다(harness-login-probe.ts) — 표로 테스트한다.
 */
export async function memberUsableHarnesses(memberId: string): Promise<string[]> {
  const { planLoginProbe, mergeProbeResults } = await import("./harness-login-probe.js");
  const fileList = await memberLoggedInHarnessesAny(memberId).catch(() => [] as string[]);
  const todo = planLoginProbe(fileList, probeOnlyHarnessKeys());
  if (!todo.length) return fileList;
  const user = { userId: memberId, email: "", scopes: [], projects: [] } as LivelyUser;
  const probed = await Promise.all(todo.map(async (key) => ({
    key,
    loggedIn: await aiLoginCheck(user, key).then((c) => c.loggedIn).catch(() => null),
  })));
  return mergeProbeResults(fileList, probed);
}

export async function centralAccountIdentity(user: LivelyUser, ai: IdentityProvider): Promise<string | null> {
  const id = ownerId(user), homeSlug = userSlug(user);
  // Older member homes use a truncated slug. A collision must never expose a different member's identity.
  if (!id || (await otherMemberHomeIds(id)).some(other => slug(other) === homeSlug)) return null;
  const osSt = await memberOsStatus(id);
  const account = (await aiAccountStatus(user, osSt)).find(a => a.key === ai);
  if (account?.loggedIn !== true || account.scope === "shared") return null;
  if (account.scope === "profile") {
    const dir = profileConfigDir(user);
    return exactProfileDirectory(PROFILES_ROOT, dir, fs, path) ? fileAccountIdentity(ai, path.join(dir, ".claude.json"), fs) : null;
  }
  const home = path.join(MEMBER_HOME_BASE, osSt.osUser);
  const file = path.join(home, ai === "claude" ? ".claude.json" : HARNESS_CRED.codex!);
  const program = fileIdentitySource(codexAuthParserSource()) + '\n' +
    'const fs = require("node:fs"), path = require("node:path"); const { ai, file, root } = JSON.parse(fs.readFileSync(0, "utf8"));' +
    'process.stdout.write(JSON.stringify(exactProfileDirectory(root, path.dirname(file), fs, path) ? fileAccountIdentity(ai, file, fs) : null));';
  return memberNodeJson<string | null>(osSt.osUser, program, { ai, file, root: MEMBER_HOME_BASE }, { timeoutMs: 5000 }).catch(() => null);
}

// 로그아웃 = 자격증명 파일 삭제(재로그인으로 되돌릴 수 있다). **본인 것만** — 호출자(라우트)가 principal 을 넘긴다.
//  ⚠ 이미 떠 있는 세션의 하네스는 메모리에 인증을 들고 있을 수 있어 그 자리에서 끊기지 않는다(다음 로그인부터 적용).
export async function aiAccountLogout(user: LivelyUser, key: string): Promise<void> {
  const acct = (await aiAccountStatus(user)).find((a) => a.key === key);
  if (!acct) throw new HttpError(404, `모르는 AI: ${key}`);
  if (acct.loggedIn === false) throw new HttpError(409, `${acct.label}에 로그인돼 있지 않습니다.`);
  if (acct.loggedIn === null) {
    throw new HttpError(409, `${acct.label}의 로그인 상태를 여기서 확인할 수 없습니다. 인증 정보가 이 서버의 키체인에 저장돼 있습니다. 세션에서 ${key}을(를) 실행해 직접 로그아웃해 주세요.`);
  }
  if (!acct.canLogout) {
    throw new HttpError(409, `${acct.label}은(는) 이 서버의 공유 계정으로 실행됩니다. 로그아웃하면 다른 구성원의 세션도 끊깁니다. 서버에 계정을 나누는 기능을 설치하면 구성원마다 자기 계정을 씁니다.`);
  }
  const rel = HARNESS_CRED[key];
  if (acct.scope === "isolated") {
    await memberFileRemove(osUsername(userSlug(user)), rel);
    forgetMemberOsStatus(ownerId(user));
    return;
  }
  await fsp.rm(path.join(profileConfigDir(user), ".credentials.json"), { force: true });
}

// 구성원 OS 유저 lazy 프로비저닝(#524) — 격리 인프라가 준비됐는데 이 멤버 box_ 가 아직 없으면 '첫 세션'에서 자동 생성.
//  → 멤버추가 시 일괄 자동(터미널 안 쓰는 멤버·에이전트까지 생성)이 아니라, 실제 세션 열 때만(과프로비저닝 방지·수동버튼 불요).
//  실패·비멤버(에이전트=getMember null)·인프라미설치 = 비격리 폴백(무회귀·secure-by-default 3중 게이트 그대로).
//  동시 세션 레이스는 in-flight 프로미스로 dedupe(한 멤버 provision 1회). #346 멀티프로필(CLAUDE_CONFIG_DIR)을 흡수 — UI 프로필 버튼 은퇴.
const inflightProvision = new Map<string, Promise<string | null>>();
export async function ensureMemberOsUser(user: LivelyUser): Promise<string | null> {
  const existing = await resolveMemberOsUser(userSlug(user));
  if (existing) return existing;                          // 이미 프로비저닝됨 → 빠른 경로(대부분)
  if (!isolationInfraReady()) return null;                // 인프라 미설치/off/비-Linux → 비격리 폴백
  const memberId = ownerId(user);
  if (!memberId) return null;
  let p = inflightProvision.get(memberId);
  if (!p) {
    p = (async (): Promise<string | null> => {
      try {
        if (!(await getMember(memberId))) return null;    // 에이전트/비-멤버 → 프로비저닝 안 함(비격리)
        await provisionMemberOs(memberId);                // useradd·홈700·그룹·키트(첫 세션만; 수 초)
        provisionFailedAt.delete(memberId);
        return await resolveMemberOsUser(userSlug(user)); // 이제 box_ 존재 → 격리
      } catch (e) {
        console.warn(`[terminal] 구성원 OS 유저 lazy 프로비저닝 실패(${memberId}) — 비격리 폴백:`, (e as Error)?.message ?? e);
        provisionFailedAt.set(memberId, Date.now());
        return null;
      } finally { inflightProvision.delete(memberId); }
    })();
    inflightProvision.set(memberId, p);
  }
  return p;
}

/** (#4970) 만들기가 실패한 시각 — 그 뒤 잠깐은 «실패» 로 답한다(화면이 몇 초마다 묻는데 그때마다 오래 걸리는 만들기를 다시 띄우지 않게). */
const provisionFailedAt = new Map<string, number>();
export const PROVISION_RETRY_MS = 5 * 60_000;
/** 사람이 «다시 해 보기» 를 눌렀다 — 실패 표식을 지운다(다음 state 가 absent 가 되어 다시 만든다). */
export function clearProvisionFailure(user: LivelyUser): void { const id = ownerId(user); if (id) provisionFailedAt.delete(id); }

/** (#4970) 그 사람의 OS 계정을 **지금** 만드는 중이면 그 일(끝나면 OS 유저 이름 또는 null). 아니면 undefined.
 *  ⚠ ensureMemberOsUser 의 빠른 길은 계정이 «있으면» 곧바로 돌아온다 — 그런데 계정(useradd)은 만들기 초반에 생기고, 걸리는 시간의
 *   대부분은 그 뒤(키트 · 구성원 몫 claude·codex 설치)다. 그래서 «다 만들어질 때까지» 기다려야 하는 쪽(화면 안 로그인 시작)은 이걸 먼저 본다(격리 리뷰). */
export function memberProvisioning(user: LivelyUser): Promise<string | null> | undefined {
  const id = ownerId(user);
  return id ? inflightProvision.get(id) : undefined;
}

/** (#4970) 그 사람의 OS 계정 상태 — 처음 설정 «AI 연결» 이 로그인 전에 묻는다.
 *  none = 계정이 필요 없다(격리 박스가 아님 · 매니지드 중계 · 구성원이 아님) · absent = 아직 없다 · preparing = 만드는 중 ·
 *  ready = 있다 · failed = 방금 만들다 실패했다(PROVISION_RETRY_MS 동안). */
export type MemberOsState = "none" | "absent" | "preparing" | "ready" | "failed";
export async function memberOsState(user: LivelyUser): Promise<MemberOsState> {
  if (memberExecConfigured() || !isolationInfraReady()) return "none";
  const id = ownerId(user);
  if (!id) return "none";
  if (inflightProvision.has(id)) return "preparing";
  if (await resolveMemberOsUser(userSlug(user))) return "ready";
  if (!(await getMember(id))) return "none";
  const failed = provisionFailedAt.get(id);
  if (failed !== undefined && Date.now() - failed < PROVISION_RETRY_MS) return "failed";
  return "absent";
}

// 세션 owner 의 OS 계정(#524) — 파일 API 가 격리 홈(멤버 700)의 op 를 그 uid 로 내릴 때 쓴다.
//  @box_owner(세션 소유자 id) → slug → resolveMemberOsUser. 파일은 세션 셸과 같은 uid(=owner)로 만들어지므로,
//  누가 브라우징하든(초대 멤버 포함) op 는 owner osUser 로 수행해야 소유·권한이 맞다. off/미프로비저닝=null(게이트웨이 직접).
export async function sessionOsUser(id: string): Promise<string | null> {
  if (!ID_RE.test(id)) return null;
  // desired(DB) 우선 · tmux 폴백 — ownerMeta 와 같은 규율(파일 op 의 uid 도 소유자 판정이다).
  const db = await loadDesiredOne(id);
  const owner = db?.owner || (await getOpt(id, "@box_owner"));
  if (!owner) return null;
  return resolveMemberOsUser(slug(owner));
}

// 현재 사용자의 OS 계정(#524) — 세션 무관 파일 API(생성폼 폴더 피커 browse)가 그 uid 로 op 를 내릴 때.
export async function userOsUser(user: LivelyUser): Promise<string | null> {
  return resolveMemberOsUser(userSlug(user));
}
