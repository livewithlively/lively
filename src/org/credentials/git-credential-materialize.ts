// git 자격 materialize(#540, Slice 2) — DB에 저장된 멤버 git 자격을 그 멤버의 격리 홈(box_<slug>, 700)에 뿌려
//  세션 안 shell/Claude 의 git 이 **그 멤버 자격으로** 되게 한다(provision 클론은 게이트웨이가 주입, 여기는 세션-내부용).
//  게이트웨이(lively)는 멤버 700 홈에 직접 못 쓰므로 memberSh(멤버 uid, 시크릿은 stdin)로 쓴다. Linux 격리 전용.
//  호출: createSession 격리 분기에서 best-effort(실패해도 세션 생성 안 막음). 멱등(매 세션 최신 DB 상태로 재생성).
import { memberSh, type ExecAt } from "../../terminal/terminal-member-fs.js";

// 파일명 컴포넌트로 안전화(호스트는 이미 검증되지만 방어적: 영숫자만 남김 → 셸 인젝션·경로 표면 제거). (export=테스트용)
export const safeHost = (h: string): string => String(h).toLowerCase().replace(/[^a-z0-9]+/g, "_");
const encFor = (s: string): string => encodeURIComponent(s);          // git-credentials URL 컴포넌트 인코딩

// ~/.ssh/config 의 lively-managed 블록(마커 구분). 호스트별 IdentityFile·IdentitiesOnly. (export=테스트용·순수)
export function buildSshConfigBlock(hosts: string[]): string {
  return [
    "", "# >>> lively-managed git (#540) >>>",
    ...hosts.flatMap((h) => [
      `Host ${h}`,
      `  IdentityFile ~/.ssh/id_lively_${safeHost(h)}`,
      "  IdentitiesOnly yes",
      "  StrictHostKeyChecking accept-new",
    ]),
    "# <<< lively-managed git <<<", "",
  ].join("\n");
}

// ~/.lively/git-credentials 라인들 — https://<user>:<token>@<host>. user/token URL 인코딩(특수문자로 URL 안 깨지게). (export=테스트용·순수)
export function buildGitCredLines(https: Array<{ host: string; https_username: string | null; https_token: string }>): string {
  return https.map((s) => `https://${encFor(s.https_username || "x-access-token")}:${encFor(s.https_token)}@${s.host}`).join("\n");
}

// ── 샌드박스 홈의 git 설정 — 매 격리 세션에서 보장한다(best-effort · 멱등) ──
//  ★ #3668 T2 — **자리는 그 세션의 컨테이너다**(호출부가 sessionId 를 주면). `git` 을 부르는 순간 그 멤버의
//   `~/.gitconfig` 가 실행할 코드를 정한다(alias·core.pager·credential.helper) — 즉 이건 파일 op 가 아니라
//   «우리가 안 쓴 코드가 도는» op 다.
//
//  ① safe.directory — 게이트웨이(lively)가 클론한 공유 레포를 멤버(box_<slug>, 다른 uid)의 git 이 CVE-2022-24765(소유 uid ≠ 실행 uid) 로
//   거부하는 것을 연다(#522). 자격 유무와 무관하다.
//   · 값 = 블랭킷 '*'. 처음엔 스코프 'PROJECT_SHARED_BASE/*'(디렉터리 접두사)를 썼으나 **고객사 A 실박스 git 2.34.1 이 '/*'
//     접두사 글롭을 미지원**(그 기능은 후대 git) → 무효였다(2026-07-06 실측). '*' 는 git 2.35.2+(배포판 백포트 포함) 전부 지원 → 버전-견고.
//   · 보안: 멤버 자기 홈 gitconfig 에만 쓰이고 owner-uid 가드만 완화한다. #524 의 실제 경계(크레덴셜 격리 = 홈700·uid)와 무관하고,
//     planted-repo 공격면은 group-writable 공유 dir 이라 스코프 '/*' 였어도 못 막았으므로 '*' 로의 delta 는 미미.
//   · '*' 는 큰따옴표로 감싸 셸 글롭 확장 방지(git 이 리터럴 '*' 수신).
//
//  ② 자격 도우미(#6807) — git 이 https 자격을 필요로 하는 순간 서버에 물어 받는다(kit/cli/lively-credential.mjs). 토큰을 홈에 적지 않으므로
//   컴퓨터마다 다시 로그인하지 않아도 되고, 등록을 지우면 다음 물음부터 나가지 않는다.
//   · 키트가 아직 그 파일을 갖지 않은 홈에서는 아무 일도 하지 않는 도우미다. 키트가 새로워지면 그때부터 답한다.
//   · 사람이 걸어 둔 도우미는 그대로 두고 뒤에 더한다. git 은 위에서부터 물으므로 그쪽이 먼저다.
//   · 격리 밖에서 직접 도는 컴퓨터에는 걸지 않는다(호출부가 격리 홈에서만 부른다). 거기서는 그 컴퓨터의 git 설정이 그대로 쓰인다.
//   · 받을 때(get)와 거절당했을 때(erase)만 부른다. 성공할 때마다 오는 store 에는 node 를 띄우지 않는다.
//   · ⚠ 사람이 스스로 저장하는 도우미(store · cache)를 걸어 두었으면 git 이 우리가 준 토큰도 거기에 적는다. 그 사람이 시킨 일이라 막지 않는다.
//  ③ 종전에 토큰을 적어 두던 파일(~/.lively/git-credentials, #540)을 가리키는 도우미는, 위 도우미가 답할 수 있게 되면 읽기만 하는 것으로 바꾼다.
//   · 그대로 두면 git 이 성공할 때마다(store) 서버에서 받은 토큰을 그 파일에 적는다. 키트는 세션이 도는 중에도 새로워지므로 부를 때마다 가른다.
//   · 파일은 여기서 지우지 않는다. 등록이 없는데 남아 있으면 사람이 이 홈에서 로그인해 git 이 적어 둔 토큰일 수 있고, 여기서는 가를 수 없다.
//     등록이 있는 사람의 파일은 등록을 아는 쪽이 지운다(git-credential-materialize-gateway.ts ④). 파일이 비었거나 없으면 줄을 지운다.
export const GIT_HELPER = '!f() { s="$HOME/.lively/lib/lively-credential.mjs"; [ "$1" = store ] || [ ! -f "$s" ] || node "$s" git "$1"; }; f';
/** 그 도우미의 줄(옛 글도). 아래 ③ 의 도우미도 같은 파일 이름을 담으므로 node 를 부르는 것만 고른다. */
const HELPER_RE = "lively-credential[.]mjs.* node ";
/** 홈의 키트가 토큰을 서버에서 받을 줄 아나 — 셸 조건식. */
const HELPER_READY = '[ -f "$HOME/.lively/lib/lively-credential.mjs" ]';
/** 종전 도우미 줄(git config 의 값 정규식). */
const STORE_RE = "^store --file=.*/[.]lively/git-credentials$";
/** 그 줄을 바꾼 것(③). 거절당한 토큰(erase)은 git 이 그 항목만 지운다. */
export const GIT_FILE_HELPER = `!f() { [ "$1" = store ] && ${HELPER_READY} || git credential-store --file="$HOME/.lively/git-credentials" "$1"; }; f`;
const FILE_HELPERS_RE = `${STORE_RE}|credential-store --file="[$]HOME/[.]lively/git-credentials"`;
const UNSET_FILE_HELPERS = `git config --global --unset-all credential.helper '${FILE_HELPERS_RE}' || true`;
export const GIT_HOME_SH = [
  'g() { git config --global "$@"; }',
  'g --get-all safe.directory 2>/dev/null | grep -qxF "*" || g --add safe.directory "*"',
  `h='${GIT_HELPER}'`,
  `g --get-all credential.helper 2>/dev/null | grep -qxF "$h" || g --replace-all credential.helper "$h" '${HELPER_RE}'`,
  `if ${HELPER_READY} && [ ! -s "$HOME/.lively/git-credentials" ]; then ${UNSET_FILE_HELPERS}; `
  + `elif g --get-all credential.helper '${STORE_RE}' >/dev/null; then g --replace-all credential.helper '${GIT_FILE_HELPER}' '${STORE_RE}'; fi`,
].join("\n");

export async function ensureGitHome(at: ExecAt): Promise<void> {
  await memberSh(at, GIT_HOME_SH);
}

/** 종전처럼 토큰을 홈에 적는 두 걸음 — 키트가 아직 옛것인 홈에만 적는다(위 ③). 토큰은 표준 입력으로 흐른다. */
export const GIT_STORE_WRITE_SH = 'umask 077; mkdir -p "$HOME/.lively"; chmod 700 "$HOME/.lively"; f="$HOME/.lively/git-credentials"; '
  + `if ${HELPER_READY}; then cat > /dev/null; rm -f "$f"; else cat > "$f"; chmod 600 "$f"; fi`;
export const GIT_STORE_CONFIG_SH = `if ${HELPER_READY}; then ${UNSET_FILE_HELPERS}; else git config --global --replace-all credential.helper '${GIT_FILE_HELPER}' '${FILE_HELPERS_RE}'; fi`;
