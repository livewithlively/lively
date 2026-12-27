// 비밀값(#6811)을 넣고 하네스를 띄우는 껍데기. 저장한 것이 있는 사람이 **직접 연 샌드박스 세션**에만 씌운다. 그 밖의 실행 명령은 종전과 한 글자도 다르지 않다.
//
//  · 값은 여기 실리지 않는다 — 명령줄은 프로세스 목록에 보인다. 껍데기가 세션 안에서 키트의 도우미(kit/cli/lively-env.mjs)를 불러 서버에서 받는다.
//  · 도우미가 없거나(옛 키트) 서버가 안 닿아도 세션은 뜬다. 까닭은 도우미가 한 줄로 말한다.
//  · 셸은 제가 잠가 둔 이름(OPTIND · UID …)을 export 하면 그 자리에서 끝난다. 저장할 때 막지만(session-secret-rules) 셸마다 다르므로,
//    곁 셸에서 먼저 해 보고 끝까지 될 때만 넣는다. 셸의 오류 글에는 값이 실려 버린다.
//  · 끝은 exec 다. 받은 뒤에는 껍데기가 남지 않아 판의 첫 프로세스 · 신호 · 끝남이 씌우지 않은 것과 같다. 도우미에 넘기는 $$ 는 그래서 하네스의 번호다
//    (그 프로세스가 끝나면 파일 종류의 비밀값을 지워도 된다).
//  · 하네스가 없는 셸 세션은 빈 명령이다. 그때 띄울 로그인 셸은 deploy/linux/box-spawn 의 것과 같다.
import type { SessionKind } from "../sessions/session-kind.js";

const LOADER = '"$HOME/.lively/lib/lively-env.mjs"';
const SCRIPT = `LIVELY_ENV_LINES=$([ ! -f ${LOADER} ] || node ${LOADER} export $$)
if (eval "$LIVELY_ENV_LINES") >/dev/null 2>&1; then eval "$LIVELY_ENV_LINES"
else echo '라이블리: 셸이 받지 않는 이름이 있어 비밀값을 넣지 못했습니다. lively env -- <명령> 으로 부른 명령에는 들어갑니다.' >&2; fi
[ "$#" -eq 0 ] || exec "$@"
exec "\${SHELL:-/bin/bash}" -il`;

/** 샌드박스에서 띄울 명령. saved(이 사람이 저장해 둔 것이 있나)는 씌울 자리일 때만 묻고, 답을 못 받으면 없는 것으로 본다. */
export async function launchWithSecrets(
  launch: string[], s: { sandbox: boolean; kind: SessionKind; saved: () => Promise<boolean> | boolean | undefined },
): Promise<string[]> {
  if (!s.sandbox || s.kind !== "human") return launch;
  const saved = await (async () => s.saved())().catch(() => false);
  return saved ? ["sh", "-c", SCRIPT, "lively-env", ...launch] : launch;
}
