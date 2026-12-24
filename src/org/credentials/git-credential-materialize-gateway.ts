// 멤버 git 자격을 홈에 반영/회수하는 **게이트웨이 전용** 조각 (#2165 에서 분리).
//
// 왜 갈랐나: 이 함수만 DB 를 탄다(`listGitCredentialsPublic`·`getGitSecret`·`memberOwner`). 종전엔 순수/fs 인
//  형제들(`ensureGitHome`·`buildSshConfigBlock`…)과 한 모듈에 있었고, `terminal/sessions.ts` 가 그
//  형제를 쓰느라 이 모듈을 import 하면서 **자격 금고·GitHub App·OAuth 브로커가 노드 에이전트 번들에 실렸다.**
//  노드엔 DB 가 없어 이 함수는 애초에 실패하고 호출부가 `.catch` 로 넘어갔다 — 즉 **노드에선 죽은 코드인데
//  무게만 실어 나르고 있었다.**
//
// 세션 시작 경로는 이제 이걸 직접 부르지 않고 `sessions/gateway-capabilities.ts` 를 통해 부른다
//  (게이트웨이가 부팅 때 등록 · 노드엔 등록이 없어 그냥 건너뛴다).
import { listGitCredentialsPublic, getGitSecret, memberOwner } from "./git-credential-store.js";
import { memberSh, execAt, type ExecAt } from "../../terminal/terminal-member-fs.js";
import { memberExecConfigured } from "../../terminal/terminal-isolation.js";
import { safeHost, buildSshConfigBlock, buildGitCredLines, GIT_STORE_CONFIG_SH, GIT_STORE_WRITE_SH } from "./git-credential-materialize.js";
import { getMember } from "../store/members.js";

// 멤버의 등록 자격(SSH/HTTPS)을 홈에 반영. 등록 자격이 없으면 기본 no-op(쓰기 안 함).
//  evenIfEmpty(#1077): 자격이 0건이어도 아래 ①③④(우리가 뿌린 것 회수)를 끝까지 돌린다. **회수 경로 전용**이다 —
//   자격 삭제(me_git_credential_delete)는 "홈에 뿌려둔 키도 함께 거둔다"가 계약인데, 마지막 한 건을 지우면
//   pubs 가 비어 early return 에 걸려 홈의 id_lively_* 가 남았다(= 지웠는데 계속 쓸 수 있는 상태). 오프보딩·회수가
//   이 자격 모델의 핵심 명분이라 그 구멍은 그냥 둘 수 없다.
//  세션 시작(createSession) 경로는 기본값 그대로 no-op 을 유지한다 — 자격을 한 번도 등록 안 한 멤버의 홈은
//   건드리지 않는다는 보수성(#524 격리 정신)이 거기선 여전히 옳고, 매 세션 불필요한 memberSh 왕복도 없다.
//  ★ #3668 T2 — 자리가 둘이다. ①②③④ 의 «파일 쓰기» 는 종전 멤버 경계(시크릿이 stdin 으로 흐르므로 거기여야 한다),
//   ④ 의 **`git config --global`** 만 그 세션의 컨테이너다(호출부가 sessionId 를 줄 때). git 을 부르는 순간 그 멤버의
//   `~/.gitconfig`(alias·core.pager)가 실행할 코드를 정하고, 파일 op 자리는 T3 에서 gVisor 밖으로 내려간다.
//   세션이 없는 호출(자격 등록·삭제 회수 경로)은 문자열 osUser 를 그대로 줘 종전과 같이 돈다.
export async function materializeMemberGit(at: ExecAt, memberId: string, opts: { evenIfEmpty?: boolean } = {}): Promise<void> {
  const { osUser } = execAt(at);
  const owner = memberOwner(memberId);
  const pubs = await listGitCredentialsPublic(owner);
  if (!pubs.length && !opts.evenIfEmpty) return; // 등록 자격 없음 → 손대지 않음(과쓰기 방지)

  const secrets = (await Promise.all(pubs.map((p) => getGitSecret(owner, p.host)))).filter((s): s is NonNullable<typeof s> => !!s);
  const ssh = secrets.filter((s) => s.kind === "ssh" && s.ssh_private_key);
  const https = secrets.filter((s) => s.kind === "https" && s.https_token);

  // ① 스테일 lively 키 제거(삭제/호스트변경 반영) — 우리가 관리하는 id_lively_* 만.
  await memberSh(osUser, 'rm -f "$HOME"/.ssh/id_lively_* 2>/dev/null || true');

  // ② SSH 개인키·공개키 파일(멤버 uid·600/644) — 시크릿은 stdin.
  for (const s of ssh) {
    const fn = `id_lively_${safeHost(s.host)}`;
    await memberSh(osUser, `umask 077; mkdir -p "$HOME/.ssh"; chmod 700 "$HOME/.ssh"; cat > "$HOME/.ssh/${fn}"; chmod 600 "$HOME/.ssh/${fn}"`, s.ssh_private_key!);
    if (s.ssh_public_key) {
      await memberSh(osUser, `cat > "$HOME/.ssh/${fn}.pub"; chmod 644 "$HOME/.ssh/${fn}.pub"`, s.ssh_public_key);
    }
  }

  // ③ ~/.ssh/config 의 lively-managed 블록(마커 구분 replace — 그 외 사용자 config 보존). Host→IdentityFile·IdentitiesOnly.
  {
    // 기존 블록 제거 후 새 블록 append(GNU sed — Linux 격리 전용). ssh 자격이 하나도 없으면 블록만 비우고 끝.
    await memberSh(
      osUser,
      'umask 077; mkdir -p "$HOME/.ssh"; chmod 700 "$HOME/.ssh"; f="$HOME/.ssh/config"; ' +
      '[ -f "$f" ] && sed -i "/# >>> lively-managed git/,/# <<< lively-managed git/d" "$f"; ' +
      'cat >> "$f"; chmod 600 "$f"',
      ssh.length ? buildSshConfigBlock(ssh.map((s) => s.host)) : "",
    );
  }

  // ④ HTTPS 자격 — 키트가 옛것인 홈에만 적는다. 새 키트의 홈에서는 git 이 쓸 때 서버에 묻는다(#6807 · git-credential-materialize.ts ②③). 종전에 적은 파일은 지운다.
  //  ~/.lively/git-credentials(600) + credential.helper=store(그 파일). 시크릿은 stdin. 자격이 없어도 파일을 비워 재생성(스테일 토큰 제거).
  //  ⚠ #3668 T2 — 종전엔 «파일 쓰기 + git config» 가 한 `sh -c` 였다. 자리가 갈렸으므로 둘로 나눈다:
  //   쓰기는 시크릿이 stdin 이라 멤버 경계에, git 호출은 세션 컨테이너에. **쓰기가 먼저**여야 한다 —
  //   helper 가 가리키는 파일이 없는 창을 만들지 않는다.
  {
    const lines = buildGitCredLines(https.map((s) => ({ host: s.host, https_username: s.https_username, https_token: s.https_token! })));
    await memberSh(osUser, GIT_STORE_WRITE_SH, lines);
    //  매니지드에서 세션 없이 온 호출(등록 · 삭제)은 git 을 부르지 않는다(위 ★). 남은 도우미 줄은 다음 세션이 뜰 때 정리된다(ensureGitHome).
    if (execAt(at).sessionId || !memberExecConfigured()) await memberSh(at, GIT_STORE_CONFIG_SH);
  }
}

/**
 * 에이전트의 새 홈에 둘 git 파일(#6667) — 그 에이전트 구성원에게 등록된 자격. 디스크에 남기지 않는다: 판이 구간마다 새 홈에 쓰고, 컨테이너와 함께 사라진다.
 *  {{HOME}} 은 판이 홈의 경로로 바꾼다. 이름은 커밋에 적힐 그 에이전트의 이름이다(메일이 없으면 받는 사람이 없는 주소). withKeys 가 false 면 이름과 신뢰만 — 자격을 넘기지 않는 일(앱의 부탁)이다.
 */
export async function gitHomeFiles(memberId: string, withKeys = true): Promise<Array<{ path: string; text: string; mode?: number }>> {
  const owner = memberOwner(memberId), pubs = withKeys ? await listGitCredentialsPublic(owner) : [], m = await getMember(memberId);
  const secrets = (await Promise.all(pubs.map((p) => getGitSecret(owner, p.host)))).filter((s): s is NonNullable<typeof s> => !!s);
  const ssh = secrets.filter((s) => s.kind === "ssh" && s.ssh_private_key), https = secrets.filter((s) => s.kind === "https" && s.https_token);
  const quote = (v: string): string => `"${v.replace(/[\r\n]/g, " ").replace(/["\\]/g, "\\$&")}"`;
  return [
    { path: ".gitconfig", text: `[safe]\n\tdirectory = *\n[user]\n\tname = ${quote(m?.display_name || memberId)}\n\temail = ${quote(m?.email || `${memberId}@localhost`)}\n${https.length ? `[credential]\n\thelper = "store --file={{HOME}}/.lively/git-credentials"\n` : ""}` },
    ...(https.length ? [{ path: ".lively/git-credentials", text: `${buildGitCredLines(https.map((s) => ({ host: s.host, https_username: s.https_username, https_token: s.https_token! })))}\n` }] : []),
    ...ssh.flatMap((s) => [{ path: `.ssh/id_lively_${safeHost(s.host)}`, text: s.ssh_private_key!.endsWith("\n") ? s.ssh_private_key! : `${s.ssh_private_key}\n` }, ...(s.ssh_public_key ? [{ path: `.ssh/id_lively_${safeHost(s.host)}.pub`, text: s.ssh_public_key, mode: 0o644 }] : [])]),
    ...(ssh.length ? [{ path: ".ssh/config", text: buildSshConfigBlock(ssh.map((s) => s.host)) }] : []),
  ];
}
