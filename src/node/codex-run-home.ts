// 빌린 Codex 로그인으로 도는 위탁 판의 폴더(#6830) — 그 판만의 CODEX_HOME 을 만들고, 끝나면 지운다.
//  ★ Codex 는 토큰만 바꿔 끼우는 옵션이 없고 로그인을 CODEX_HOME/auth.json 에서만 읽는다(0.180.0). 그 컴퓨터의 ~/.codex/auth.json 에 쓰면 사람이 쓰던 로그인이 덮인다.
//  폴더를 새로 만들면 그 안의 것이 전부 비므로 셋으로 나눠 옮긴다.
//   · 이어 둔다(링크) — 지침 · 스킬 · 훅 · 플러그인처럼 읽기만 하는 것. 대화 기록과 상태 DB 는 잇지 않는다: 새 판이 그 사람의 옛 대화를 모두 다시 훑는다.
//   · 베낀다 — config.toml. 훅 신뢰가 설정 파일의 경로로 적혀 있어, 그 경로를 새 폴더로 바꾸지 않으면 훅이 모두 신뢰를 잃는다(실측: 28개가 untrusted, 경로만 바꾸면 28개가 trusted).
//   · 같은 파일로 둔다(하드 링크) — 다른 서비스(MCP)의 로그인. 갱신하면 옛 토큰이 죽으므로 원래 자리에도 남아야 한다. Codex 는 심볼릭 링크인 이 파일에 쓰지 못한다(실측: ELOOP).
//  값은 아무 데도 싣지 않는다 — 받은 로그인 파일을 그대로 옮긴다. 셸은 sh(dash · macOS 의 bash 3.2)라 POSIX 만 쓴다.
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { logger } from "../log.js";
import { CODEX_APPS_OFF_ARGV } from "../terminal/claude-ai-connectors-off.js";

/** 자격 리스의 이름 — 값은 auth.json 한 벌이다. */
export const CODEX_LOGIN_LEASE = "CODEX_AUTH_JSON";
const LINKED = ["*.md", "*.toml", "agents", "hooks", "hooks.json", "plugins", "prompts", "rules", "skills", "packages", "installation_id", "mcp-oauth-locks"];
/** 세션이 통째로 죽어 남은 폴더를 치우는 때 — 위탁은 길어야 6시간이다. */
const STALE_MIN = 24 * 60;
const RETARGET = 'BEGIN{p="[hooks.state.\\"";a=p ENVIRON["LV_A"];r=p ENVIRON["LV_R"];b=p ENVIRON["LV_B"]} index($0,a)==1{$0=b substr($0,length(a)+1)} index($0,r)==1{$0=b substr($0,length(r)+1)} {print}';

/** 강제로 끝난 판(전원 · kill -9)이 남긴 폴더를 치운다. 다음 판의 스크립트도 치우지만, 다음 판이 오지 않는 컴퓨터에는 빌린 토큰이 남는다. */
export async function sweepCodexRuns(home: string = os.homedir(), now: number = Date.now()): Promise<number> {
  const dir = path.join(home, ".lively", "codex-run");
  let n = 0;
  for (const e of await fsp.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const p = path.join(dir, e.name), st = e.isDirectory() ? await fsp.stat(p).catch(() => null) : null;
    if (st && now - st.mtimeMs > STALE_MIN * 60_000) n += await fsp.rm(p, { recursive: true, force: true }).then(() => 1, () => 0);
  }
  return n;
}

/** 지금과 한 시간마다 치운다 — 위탁의 판을 띄우는 두 곳(노드 에이전트 · 셀프호스팅의 게이트웨이)이 켤 때 부른다. */
export function keepCodexRunsSwept(): void {
  const run = (): void => { void sweepCodexRuns().then((n) => { if (n) logger.info({ removed: n }, "강제로 끝난 위탁이 남긴 Codex 폴더를 치웠다"); }, () => undefined); };
  run();
  setInterval(run, 60 * 60_000).unref();
}

/** (순수) 스크립트에 끼울 조각들. login = 받은 로그인 파일, nonce = 판마다 다른 값.
 *  setup 은 맨 앞에(함수 정의), open 은 하네스 앞에(실패하면 하네스를 띄우지 않는다), close 는 종료 코드를 적기 전에 — 적는 순간 세션이 걷힐 수 있다. */
export function codexRunHome(login: string, nonce: string): { setup: string; open: string; env: string; flags: string; close: string } {
  const open = [
    `lv_src=$(cd "\${CODEX_HOME:-$HOME/.codex}" 2>/dev/null && pwd)`,
    `lv_ch="$HOME/.lively/codex-run/${nonce}"`,
    `(umask 077 && mkdir -p "$lv_ch") && lv_ch=$(cd "$lv_ch" && pwd -P) || return 1`,
    `find "\${lv_ch%/*}" -mindepth 1 -maxdepth 1 -type d -mmin +${STALE_MIN} -exec rm -rf {} +`,
    `if [ -n "$lv_src" ]; then for lv_f in ${LINKED.map((n) => `"$lv_src"/${n}`).join(" ")}; do if [ -e "$lv_f" ] && [ "\${lv_f##*/}" != config.toml ]; then ln -s "$lv_f" "$lv_ch/" || return 1; fi; done`,
    `if [ -f "$lv_src/config.toml" ]; then LV_A="$lv_src/" LV_R="$(cd "$lv_src" && pwd -P)/" LV_B="$lv_ch/" awk '${RETARGET}' "$lv_src/config.toml" > "$lv_ch/config.toml" || return 1; fi`,
    `if [ -f "$lv_src/.credentials.json" ]; then cp -p "$lv_src/.credentials.json" "$lv_ch/.mcp-was" || return 1; ln "$lv_src/.credentials.json" "$lv_ch/.credentials.json" 2>/dev/null || cp -p "$lv_ch/.mcp-was" "$lv_ch/.credentials.json" || return 1; fi; fi`,
    `mv -f "${login}" "$lv_ch/auth.json"`,
  ].join("; ");
  const close = [
    `[ -n "$lv_ch" ] || return 0`,
    `rm -f "$lv_ch/auth.json"`,
    `if [ -n "$lv_src" ]; then (cd "$lv_ch/sessions" 2>/dev/null && find . -type f -exec sh -c 'for f do mkdir -p "$0/\${f%/*}" && mv -n "$f" "$0/$f"; done' "$lv_src/sessions" {} +)`,
    //  같은 파일로 두지 못했거나(다른 디스크) Codex 가 새 파일로 바꿔 놓은 때만 여기서 돌려준다. 그 사이 원래 자리도 바뀌었으면 그쪽이 새것이다.
    `if [ -f "$lv_ch/.credentials.json" ] && ! cmp -s "$lv_ch/.credentials.json" "$lv_ch/.mcp-was" && cmp -s "$lv_src/.credentials.json" "$lv_ch/.mcp-was"; then chmod 600 "$lv_ch/.credentials.json" && mv -f "$lv_ch/.credentials.json" "$lv_src/.credentials.json"; fi; fi`,
    `rm -rf "$lv_ch"; lv_ch=`,
  ].join("; ");
  return {
    setup: `lv_ch=; lv_src=; lv_open() { ${open}; }; lv_close() { ${close}; }; `,
    open: "lv_open", close: "lv_close",
    //  자동 갱신을 끈다 — 킷이 곧 지울 이 폴더에 배선을 새로 깐다. 앱을 끈다 — 빌린 계정에 연결된 메일 · 드라이브는 이 판의 것이 아니다.
    env: `CODEX_HOME="$lv_ch" LIVELY_NO_AUTO_UPDATE=1 `,
    flags: ` -c 'cli_auth_credentials_store="file"' ${CODEX_APPS_OFF_ARGV.join(" ")}`,
  };
}
