#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════════════════════
// lively-mcp-gateway — 게이트웨이 MCP 를 감싸는 로컬 stdio 프록시 (`lively mcp` 가 실행)
// ═══════════════════════════════════════════════════════════════════════════
//
// 무엇 · 왜 (#1079)
//   종전엔 하네스가 게이트웨이 `/mcp` 에 **http 로 직결**했다. 그러면 세션이 뜨는 순간
//   게이트웨이에 못 닿을 때(사내 게이트웨이 + VPN 미접속이 대표 사례) 하네스가 그 서버를
//   **failed 로 마킹**하고, **그 세션 안에서는 다시 붙지 않는다** — 도중에 VPN 을 연결해도
//   lively 툴이 0개인 채로 세션 내내 간다(사람이 `/mcp reconnect lively` 를 직접 쳐야 복구).
//
//   이 프록시는 그 실패 자체를 없앤다. stdio 서버는 하네스가 spawn 한 **로컬 프로세스**라
//   네트워크와 무관하게 항상 connected 다. 상류(게이트웨이)는 툴을 **부를 때** 닿으면 되고,
//   부팅 시 못 닿아도 마지막 성공 스냅샷으로 툴 목록을 세우며, 상류가 살아나면
//   `notifications/tools/list_changed` 를 쏴서 하네스가 목록을 다시 가져가게 한다
//   (클코 2.1.216 실측: 알림 후 8ms 만에 tools/list 재요청).
//
//   ⚠ 이 프로세스는 **죽으면 안 된다** — stdio 서버는 하네스가 자동 재시작해 주지 않는다.
//     그래서 모든 상류 오류는 잡아서 JSON-RPC 결과로 바꾸고, 최상위 예외 핸들러를 단다.
//
// 상류 프로토콜
//   게이트웨이 `/mcp` 는 기본 **무상태**다(src/index.ts — LIVELY_MCP_SESSIONED off).
//   요청마다 새 서버/트랜스포트라 `initialize` 세션 수립이 필요 없고, `tools/list`·`tools/call`
//   을 곧바로 POST 하면 된다(실측). 응답은 SSE(`text/event-stream`) 프레임이라 data: 를 판다.
//
// 전달·업데이트
//   lively-mcp-local 과 같은 레일 — 번들 동봉(build-context.mjs) → lib/ 설치(user-install.mjs)
//   → self-update 가 매 세션 최신화. 등록은 command 절대경로만이라 코드가 바뀌어도 재등록 불요.
//   ⚠ 새 파일을 추가할 땐 그 두 매니페스트 배선을 반드시 함께 넣어라(#905 회귀).
// ═══════════════════════════════════════════════════════════════════════════

import { readFileSync, writeFileSync, mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { createInterface } from "node:readline";
import { entrypointHostEffects } from "./host-effects.mjs";

const hostEffects = entrypointHostEffects();
const fetch = (...args) => hostEffects.fetch(...args);
import { fileURLToPath } from "node:url";

const PROTOCOL = "2025-06-18";
const HOME = process.env.LIVELY_HOME || homedir();
const LIVELY = join(HOME, ".lively");
const cacheFile = () => join(currentRoute()?.link?.lively || LIVELY, "mcp-tools-cache.json");

// 서버 안내문(instructions) — 도구는 이름만 먼저 보이므로 언제 찾아야 하는지를 여기서 알린다(lively-local 과 같은 자리 · #6705).
//  시작 훅의 글은 길면 하네스가 앞부분만 보여 주는데(#4503) 이 칸은 그대로 닿는다. 첫 문장은 게이트웨이가 작업에 싣는 글과 같다(src/org/delivery/computer-note.ts).
const COMPUTER_NOTE = "명령이 메모리가 모자라 종료됐거나(종료 코드 137) 큰 빌드·시험·데이터 처리를 시작하려면, 더 큰 환경이 필요하다고 답하기 전에 라이블리 MCP의 `session_resources`로 지금 도는 이 자리의 메모리와 CPU를 조회해 늘린다. 다시 띄우지 않고 바로 적용된다. 일이 끝나면 돌려준다. "
  + "늘릴 수 있는 만큼으로도 모자라면 `session_move`로 여유가 있는 컴퓨터로 옮겨 달라고 청한다. 이번 턴을 마치면 같은 대화와 작업 폴더로 이어진다. "
  + "어떤 컴퓨터에만 있는 파일이나 프로그램이 필요하면 사용자에게 「세션 정보」의 «사용하는 컴퓨터»에서 그 컴퓨터로 바꿔 달라고 한다.";
/** 라이블리가 띄운 세션에만 싣는다. 그 밖의 창에는 바꿀 자리가 없고, 읽기전용 · 인코그니토 세션에는 이 도구들이 없다. */
export const sessionInstructions = (env = process.env) =>
  String(env.LIVELY_SESSION_ID || "").trim() && !String(env.LIVELY_MODE || "").trim() ? COMPUTER_NOTE : undefined;

// 상류 타임아웃 — tools/list 는 짧게(부팅을 오래 붙잡지 않는다).
//  tools/call 기본 60초의 근거(#1080 실측): 라이블리 툴의 실제 소요는 0.03~0.36초다
//  (tools/list 0.025 · db_query 0.051 · project_list_v6 0.122 · whoami 0.127 · knowledge_search 0.355)
//  → 60초면 150배 이상 여유다. 종전 600초는 "http 직결의 하네스 상한보다 짧으면 회귀"라는 판단이었는데,
//  그 상한은 실측상 **무응답 300초 · 끊김 120초**여서 600초는 오히려 종전보다 길었다 —
//  게이트웨이가 멎으면 10분을 매단다. 짧게 잡되, 오래 걸리는 게 정상인 툴은 아래 callTimeoutFor 가 예외로 뺀다.
const LIST_TIMEOUT_MS = Number(process.env.LIVELY_MCP_LIST_TIMEOUT_MS || 8_000);
const CALL_TIMEOUT_MS = Number(process.env.LIVELY_MCP_CALL_TIMEOUT_MS || 60_000);
// 위 타임아웃은 «아무것도 오지 않은 시간»이다 — SSE 응답은 바이트가 올 때마다 다시 잰다. 앱이 선언한 백그라운드 도구는
//  게이트웨이가 진행 알림(notifications/progress)을 BG_PROGRESS_SEC(10초)마다 흘리며 BG_WAIT_SEC(200초)까지 붙잡으므로
//  (src/apps/app-server-call.ts runServerToolJob), 처음부터 끝까지를 60초로 재면 그 도구는 늘 끊겨 작업 번호를 잃었다.
//  끝없이 흐르는 응답을 막는 상한은 따로 둔다.
const CALL_MAX_MS = Number(process.env.LIVELY_MCP_CALL_MAX_MS || 15 * 60_000);
// delegate_run 전용 — 서버가 wait 모드에서 wait_sec 만큼 붙잡는다(src/capabilities/delegate.ts).
//  그 상한을 넘겨 우리가 먼저 끊으면 '완주한 위탁의 결과를 잃는' 회귀가 되므로 여유를 얹어 맞춘다.
const DELEGATE_DEFAULT_WAIT_SEC = 120;   // = delegate.ts DEFAULT_WAIT_SEC
const DELEGATE_SLACK_MS = 30_000;        // 서버 wait 상한 + 왕복 여유
const PROBE_TIMEOUT_MS = Number(process.env.LIVELY_MCP_PROBE_TIMEOUT_MS || 4_000);
// 상류 복구 감시 주기 — 상류가 죽어 있을 때만 돈다. 테스트가 짧게 줄여 쓴다.
const WATCH_INTERVAL_MS = Number(process.env.LIVELY_MCP_WATCH_MS || 20_000);

// ── 상류 연결 방식 ─────────────────────────────────────────────────────────────
//  fresh(기본) = 호출마다 새 연결(`connection: close`) · reuse = keep-alive 로 연결을 재사용(종전 동작).
//  왜 fresh 가 기본인가: 이 프로세스가 컨테이너·VM 의 NAT 뒤에서 돌 때 호스트 네트워크가 바뀌면(Wi-Fi ↔ 테더링·VPN 재접속)
//   풀에 남은 연결은 RST 도 FIN 도 받지 못한 채 ESTABLISHED 로 남는다. 다음 호출이 그 연결을 집으면 요청이 상류에 닿지 않고
//   CALL_TIMEOUT_MS 를 다 쓴 뒤 «응답 없음»으로 끝난다 — 게이트웨이의 툴 호출 기록에도 남지 않아 서버 쪽에선 보이지 않는다.
//   새 연결은 그 순간의 경로로 맺어지므로 이 실패가 없다. 대가는 호출마다 TCP·TLS 왕복 한 번이다.
//  우선순위: env LIVELY_MCP_CONNECTION > ~/.lively/mcp-connection > fresh. 호출마다 읽으므로 바꾸면 다음 호출부터 적용된다.
//   모르는 값은 fresh 로 본다(오타가 종전의 실패 모드로 조용히 되돌리지 않게).
function connectionMode() {
  const v = String(process.env.LIVELY_MCP_CONNECTION || readLively("mcp-connection") || "").trim().toLowerCase();
  return v === "reuse" ? "reuse" : "fresh";
}

// ── 기록 범위(#5016) ──────────────────────────────────────────────────────────
//  작업 폴더 밖에서 켠 세션이면 라이블리 도구를 0개로 세운다 — 상류(게이트웨이)에 아무것도 묻지 않는다(인코그니토와 같다).
//  판정은 훅과 **같은 파일**(~/.lively/hooks/record-scope.mjs)로 한다 — 갈리면 «훅은 꺼졌는데 도구는 있는» 반쪽 세션이 된다.
//  이 프로세스는 클로드가 세션 폴더에서 띄우고 CLAUDE_PROJECT_DIR 도 싣는다(2.1.310 실측) — 그래서 폴더를 안다.
//  그 파일을 못 찾으면(부트스트랩만 된 CLI·구 설치) 종전 동작(켬)이다 — 그런 설치엔 판정하는 훅도 없다.
//  세션 중간에 폴더를 등록하면(/lively-connect) 주기 검사가 바뀐 판정을 보고 tools/list_changed 로 목록을 다시 받게 한다.
const SCOPE_WATCH_MS = Number(process.env.LIVELY_SCOPE_WATCH_MS || 2_000);
//  셸 명령은 훅과 같은 판정 파일이 낸다 — 배치 실행이 막힌 윈도우 PC 에선 `lively` 대신 node 로 바로 부르는 꼴(record-scope.mjs workRootAddVia).
//  범위 밖이라고 판정했으면 그 파일은 이미 불러와져 있다. 그 함수가 없는 옛 훅 폴더면 종전 문구.
export const outsideToolText = () => "이 폴더는 라이블리 작업 폴더가 아니라서 라이블리가 꺼져 있습니다. "
  + `여기서 쓰려면 /lively-mode on(코덱스는 $lively-mode on)나 ${scopeMod?.workRootAddVia?.({ cliPath: join(LIVELY, "lib", "lively.mjs") }) || "셸의 `lively work-root add`"} 로 이 폴더를 등록하세요 — 다음 메시지부터 연결됩니다.`;
let scopeMod;   // undefined = 아직 안 불러옴 · null = 못 찾음(종전 동작)
async function loadScopeModule() {
  if (scopeMod !== undefined) return scopeMod;
  try { scopeMod = await import(new URL("../hooks/record-scope.mjs", import.meta.url).href); }
  catch { scopeMod = null; log("기록 범위 판정 모듈(../hooks/record-scope.mjs)을 못 찾아 판정하지 않습니다 — 키트를 다시 받으세요(lively update)."); }
  return scopeMod;
}
// 이 프로세스가 세션 폴더를 믿을 만하게 아는가 — 클로드는 CLAUDE_PROJECT_DIR 를 싣고(2.1.310 실측) 코덱스는 세션 폴더에서 띄운다.
//  그 밖의 하네스는 MCP 프로세스의 cwd 가 세션 자리라는 근거가 없다(어댑터 주석: 훅 프로세스 cwd 도 세션 자리가 아니었다).
//  그런 데서 판정하면 작업 폴더에서도 도구가 사라지는 회귀가 되므로 판정하지 않는다 — 맥락 주입·기록은 훅이 따로 막는다.
//  어댑터·설정이 LIVELY_SESSION_DIR(커서는 CURSOR_PROJECT_DIR)를 실어 주면 그때는 판정한다.
export function scopeKnowsFolder(env = process.env) {
  const h = String(env.LIVELY_HARNESS || "claude").trim().toLowerCase().replace(/-code$/, "");
  if (String(env.LIVELY_SESSION_DIR || "").trim()) return true;
  if (h === "claude" || h === "codex") return true;
  return h === "cursor" && !!String(env.CURSOR_PROJECT_DIR || "").trim();
}
let foldLogged = false;
/** 지금 이 세션이 기록 범위 안인가 — 판정이 터지면 종전 동작(켬). */
function scopeInNow() {
  if (currentRoute()) return scopeMod.inScopeNow({ lively: LIVELY }).inScope && !!scopedCredentials()?.token;
  if (!scopeMod?.workspaceRoute && readLively("workspace-links/index.json")) return false;
  if (!scopeMod) return true;
  if (!scopeKnowsFolder()) {
    if (!foldLogged) { foldLogged = true; log(`이 하네스(${process.env.LIVELY_HARNESS || "?"})에선 세션 폴더를 알 수 없어 MCP 도구의 기록 범위를 판정하지 않습니다(훅은 판정합니다).`); }
    return true;
  }
  try { return scopeMod.inScopeNow({ env: process.env, cwd: process.cwd(), lively: LIVELY }).inScope; }
  catch { return true; }
}

const readLively = (n) => { try { return readFileSync(join(LIVELY, n), "utf8").trim(); } catch { return ""; } };
const normGw = (u) => String(u || "").trim().replace(/\/+$/, "").replace(/\/mcp$/, "").replace(/\/+$/, "");
// ⚠ **파일이 env 를 이긴다(#916 의 런타임 판).** 설치기가 codex 용으로 rc 에
//  `export LIVELY_TOKEN="$(cat ~/.lively/token)"` 를 심으므로, 재로그인 뒤 같은 셸에서 뜬 세션의 env 는
//  **옛 토큰**이다. 종전 http 직결에선 설치가 파일 토큰을 구워 이 문제를 설치 시점에 막았는데(#916),
//  프록시는 매 호출 런타임에 신원을 고르므로 여기서 같은 규칙을 지켜야 한다 — 안 그러면 옛 신원으로
//  조용히 붙는다(둘 다 유효하니 401 도 안 난다 = 조용한 파손). 파일이 없을 때만 env 로 떨어진다
//  (프로비저닝·컨테이너처럼 파일 없이 env 로만 주는 경로 보존).
const currentRoute = () => scopeMod?.workspaceRoute?.();
const scopedCredentials = () => {
  const route = currentRoute();
  if (route) return scopeMod.workspaceCreds(route, "mcp");
  return null;
};
const gateway = () => scopedCredentials()?.gw ?? normGw(
  (process.env.LIVELY_SESSION_ID && process.env.LIVELY_GATEWAY_URL) || readLively("gateway-url") || process.env.LIVELY_GATEWAY_URL);
// ★ **세션 토큰이 있으면 그게 이긴다(#2234)** — 위 '파일이 env 를 이긴다' 규칙의 유일한 예외이자, 그 규칙이
//  지키려던 것을 오히려 지키는 자리다. 두 값의 성격이 다르다:
//   · LIVELY_TOKEN — 설치기가 셸 rc 에 심은 `export LIVELY_TOKEN="$(cat ~/.lively/token)"` 의 결과일 수 있다.
//     그건 **파일의 스냅샷**이라 재로그인 뒤 늙는다 → 파일이 이겨야 한다(#916). 종전 규칙 그대로 둔다.
//   · LIVELY_MCP_TOKEN — 게이트웨이가 이 pane 을 띄우며 **그 세션 주인 앞으로 발급해 심은** 세션 스코프
//     자격이다(src/terminal/profiles.ts mintSessionMcpToken). 셸이 만든 값이 아니라 늙지 않고, 세션이 죽으면
//     회수된다. 이건 캐시가 아니라 **정본**이다.
//  왜 필요한가: 홈이 공유인 박스(맥 단일유저·중앙박스)는 `~/.lively/token` 이 **키트를 깐 사람 것 하나뿐**이라,
//   다른 멤버의 세션이 MCP 로 하는 모든 일이 남의 신원으로 나갔다. 실측 2026-08-27(laibeulliui-Macmini):
//   `whoami` → member_id=yoon + session_id=box-jang-…, `session_rename` → "내 세션만 이름을 바꿀 수 있습니다"
//   → #1979 세션 자동 이름짓기가 그 박스에서 구조적으로 불가능했다(그날 17건 중 12건이 첫 지시 원문 그대로).
//   종전 http 직결 등록은 멤버 토큰을 프로필 .claude.json 에 구워 이 문제가 없었다 — #1079 의 프록시 전환이
//   #346/#916 이 세운 프로필 격리를 MCP 에서 조용히 되돌린 것이라, 여기서 되돌린다.
//  ⚠ 없으면 종전과 **글자 그대로 같다**(구 게이트웨이·격리 박스·개인 노트북) — 무회귀.
//  ★ #4135 — 그리고 **세션 토큰 파일이 그 위다.** env 의 LIVELY_MCP_TOKEN 은 판을 띄울 때 한 번 실리는 스냅샷이고, 토큰 없이 뜬 세션
//   (이 변경 전의 모든 노드 세션)엔 그것조차 없다. 게이트웨이가 살아 있는 세션 앞으로 나중에 구운 자격은 노드가
//   `~/.lively/session-tokens/<세션id>.json` 에 심는다(terminal/session-token-file — kit/hooks/harness-registry sessionTokenFile 과 같은 자리).
//   매 호출 그 파일을 먼저 본다 — 없으면 아래 종전 순서 그대로다(무회귀).
const sessionFileToken = () => {
  const sid = (process.env.LIVELY_SESSION_ID || "").trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(sid)) return "";
  try { const j = JSON.parse(readFileSync(join(LIVELY, "session-tokens", `${sid}.json`), "utf8")); return typeof j?.mcp === "string" ? j.mcp.trim() : ""; }
  catch { return ""; }
};
const token = () => scopedCredentials()?.token ?? (
  sessionFileToken()
  || (process.env.LIVELY_MCP_TOKEN || "").trim()
  || readLively("token")
  || (process.env.LIVELY_TOKEN || "").trim()
).trim();

// ── stdio 피어(하네스)가 사라진 경우 — 이 프로세스가 «죽어야 하는» 유일한 경우 ─────────
//  머리말의 "죽으면 안 된다"는 **상류(게이트웨이)** 오류에 대한 규칙이다. 반대쪽, 즉 우리를 spawn 한
//  하네스가 사라지면 말을 걸 상대도 답을 받을 상대도 없다 — 그때 살아 있는 것은 순수 낭비다.
//
//  ⚠ 왜 이 자리가 필요한가(2026-08-28 dev 맥미니 실측): 이게 없어서 고아 19개가 코어 9.4개(CPU 1,540%)를
//   태우고 있었다. 가장 오래된 것은 1일 11시간째였다. 기전은 **재귀**다 —
//     ① 하네스가 죽어 stdout 읽는 쪽이 사라진다
//     ② send() 의 output.write() 가 **비동기** EPIPE 를 낸다(try/catch 로는 안 잡힌다)
//     ③ error 리스너가 없어 uncaughtException 으로 올라온다
//     ④ 그 핸들러가 log() 를 부르는데 **stderr 도 같이 깨져 있어** 또 EPIPE
//     ⑤ ③으로 돌아간다 — 무한 고리, 100% CPU
//   재현: stdout 읽기단만 끊으면 100.4%, 계속 읽어주면 0.5%(대조군).
const PEER_GONE_CODES = new Set(["EPIPE", "ERR_STREAM_DESTROYED", "ERR_STREAM_WRITE_AFTER_END", "EBADF"]);
const isPeerGone = (e) => !!e && PEER_GONE_CODES.has(e.code);
let peerExiting = false;
/** 피어가 사라졌다 → 조용히 정상 종료. ⚠ 여기서 로그를 남기지 마라 — 그 쓰기가 위 고리의 ④다. */
function peerGone() {
  if (peerExiting) return;
  peerExiting = true;
  process.exit(0);
}

// ⚠ 무장은 **진짜 stdio 로 서빙할 때만** 한다 — 모듈을 import 하는 것만으로 걸리면 안 된다.
//  테스트는 `serveMcpGateway({ input, output })` 에 가짜 스트림을 넘긴다(lively-mcp-gateway.test.mjs:61).
//  거기서 process.exit(0) 이 나가면 러너가 그 자리에서 끝나고 **실패가 성공(exit 0)으로 둔갑**한다.
let peerGuardsArmed = false;
function armPeerGuards() {
  if (peerGuardsArmed) return;
  peerGuardsArmed = true;
  // 스트림에 error 리스너를 달아 EPIPE 가 uncaughtException 으로 올라가지 않게 한다(고리의 ③ 차단).
  for (const s of [process.stdout, process.stderr]) {
    try { s.on("error", (e) => { if (isPeerGone(e)) peerGone(); }); } catch { /* 스트림 없음 */ }
  }
  // 부모 감시 — 아래 §부모 감시 주석 참조.
  const ms = Number(process.env.LIVELY_MCP_PARENT_WATCH_MS || 30_000);
  if (ms > 0) {
    const initialPpid = process.ppid;
    const pw = setInterval(() => { if (process.ppid !== initialPpid) peerGone(); }, ms);
    if (typeof pw.unref === "function") pw.unref();   // 이 타이머가 종료를 막지 않게
  }
}

// stdout 은 JSON-RPC 전용 — 실수로 샌 console.log 가 프로토콜을 깨지 않게 stderr 로 묶는다.
//  ⚠ 두 함수 모두 **절대 던지지 않는다**: 로그가 실패해서 예외가 나면 그 예외를 로그하려다 고리가 된다.
const writeErr = (s) => { try { process.stderr.write(s); } catch { /* stderr 끊김 — 보고를 포기한다 */ } };
console.log = (...a) => writeErr(a.map(String).join(" ") + "\n");
const log = (m) => writeErr("[lively-mcp] " + m + "\n");

// ── 부모 감시 (armPeerGuards 안에서 켠다) ───────────────────────────────────
//  EPIPE 를 못 보는 경우가 있다: 형제 프로세스가 파이프의 반대편을 물고 있으면 우리 쪽 쓰기는
//  안 깨지고 stdin 에도 EOF 가 안 온다(실측: 그 상태로 유휴 생존 = 메모리만 축낸다).
//  그때 남는 유일한 신호가 «부모가 바뀌었다» 다.
//  ⚠ `ppid === 1` 이 아니라 **기동 시점의 ppid 와 달라졌는지**를 본다 — 리눅스 subreaper·
//   컨테이너 `--init`(PID 1 = docker-init) 에서는 고아가 1 이 아닌 다른 PID 로 재부모화되고,
//   반대로 init 이 직접 띄운 경우엔 처음부터 1 이라 «1이면 고아»가 오판이 된다.

// ── 툴 스냅샷 캐시 ─────────────────────────────────────────────────────────
//  게이트웨이가 안 닿을 때 이 목록으로 툴 표면을 세운다. 게이트웨이 주소를 함께 저장해
//  다른 조직/게이트웨이의 스냅샷을 잘못 쓰지 않게 한다(주소가 다르면 캐시 무시).
function loadCache(gw) {
  try {
    const c = JSON.parse(readFileSync(cacheFile(), "utf8"));
    if (!c || c.gateway !== gw || !Array.isArray(c.tools)) return null;
    return c;
  } catch { return null; }
}
function saveCache(gw, tools) {
  try {
    mkdirSync(LIVELY, { recursive: true });
    writeFileSync(cacheFile(), JSON.stringify({ gateway: gw, tools, saved_at: new Date().toISOString() }, null, 2) + "\n", { mode: 0o600 });
  } catch { /* fail-soft — 캐시를 못 써도 이번 세션엔 영향 없다 */ }
}

// ── 상류 호출 ──────────────────────────────────────────────────────────────
//  헤더 세트는 http 직결 등록과 **같은 의미**를 유지해야 한다(kit/cli/lively.mjs·register-clients.sh).
//   · Authorization  — 종전엔 설정 파일에 리터럴로 박혀 있었다. stdio 는 여기서 ~/.lively/token 을 읽으므로
//                      하네스 설정에서 평문 토큰이 사라진다(부수 효과: 시크릿 노출면 축소).
//   · x-lively-harness — 종전엔 하네스가 제 User-Agent 로 알렸다. 프록시를 거치면 UA 가 우리 것이 되므로
//                      **명시 stamp 가 필수**다(src/org/auth/agent-identity.ts — 헤더가 UA 보다 우선).
//   · x-lively-session / x-lively-mode — 종전엔 하네스가 `${LIVELY_SESSION_ID:-}` 를 제 env 로 확장해 보냈다.
//                      stdio 는 그 env 를 그대로 상속하므로 여기서 읽어 붙이면 같은 값이 된다.
// x-lively-session 값. 라이블리가 띄운 창이 아니면(LIVELY_SESSION_ID 없음) 하네스 네이티브 id 로 떨어진다 —
//  훅이 stdin session_id 로 만드는 `claude-<id>`·`codex-<id>`(kit/hooks/run-custom.mjs executionSessionId)와
//  같은 값이어야 게이트웨이가 훅 호출과 툴 호출을 한 세션으로 묶는다. 어긋나면 session_rename·session_task 가
//  "세션을 특정할 수 없습니다" 로 막힌다.
//  🔴 Claude Code 가 자식 프로세스(이 stdio 서버)에 싣는 이름은 CLAUDE_CODE_SESSION_ID 다 — CLAUDE_SESSION_ID 는
//   싣지 않는다(확인법: 떠 있는 `lively mcp` 프로세스의 /proc/<pid>/environ). 훅 stdin session_id 와 같은 값이라 먼저 보고,
//   CLAUDE_SESSION_ID 는 호환용으로 뒤에 둔다(앞에 두면 셸에 남은 값이 훅과 다른 신원을 만든다).
//  ⚠ 네이티브 id 는 **이 프록시를 띄운 하네스(LIVELY_HARNESS stamp) 것부터** 본다 — 훅도 LIVELY_HARNESS 로 고른다.
//   codex 는 셸 도구 자식에 CODEX_THREAD_ID 를 싣는다. 그래서 코덱스가 셸로 띄운 claude 의 프록시는 부모의
//   CODEX_THREAD_ID 와 자기 CLAUDE_CODE_SESSION_ID 를 함께 갖고, codex 를 고정으로 먼저 보면 자식 claude 의 툴 호출이
//   부모 코덱스 세션으로 붙는다(session_rename 이 부모 세션 이름을 바꾼다). stamp 가 없으면 claude 다(x-lively-harness 기본값과 같다).
//  ⚠ 한 창에서 대화 id 가 바뀌면(/clear · /branch · 다른 계정으로 이어받기) env 의 CLAUDE_CODE_SESSION_ID 는 옛 대화 id 로 남는다
//   (stdio MCP 서버는 재시작되지 않는다). 그래서 훅이 적어 둔 지금 대화 id 를 먼저 본다(../hooks/claude-lineage.mjs — liveClaudeSession).
//   플러그인 설치는 이 프록시가 아니라 http 직결이라 여전히 옛 id 로 부른다.
export function sessionHeaderValue(env = {}, liveClaude = "") {
  const direct = String(env.LIVELY_SESSION_ID || "").trim();
  if (direct) return direct;
  const codex = String(env.CODEX_THREAD_ID || env.CODEX_SESSION_ID || "").trim();
  const envClaude = String(env.CLAUDE_CODE_SESSION_ID || env.CLAUDE_SESSION_ID || "").trim();
  const claude = envClaude && liveClaude ? liveClaude : envClaude;
  const native = String(env.LIVELY_HARNESS || "").trim().toLowerCase() === "codex"
    ? [["codex", codex], ["claude", claude]]
    : [["claude", claude], ["codex", codex]];
  const hit = native.find(([, id]) => id);
  return hit ? `${hit[0]}-${hit[1]}` : "";
}

//  이 프록시를 띄운 Claude 프로세스의 지금 대화 id. 부모가 바뀌지 않으므로 뜬 시각은 알아낼 때까지만 잰다. 옛 설치(모듈 없음)·모르는 자리에서는 "".
let lineage = null;
try { lineage = await import(new URL("../hooks/claude-lineage.mjs", import.meta.url).href); } catch { lineage = null; }
let parentBorn;
function liveClaudeSession(env = process.env) {
  if (!lineage || String(env.LIVELY_SESSION_ID || "").trim() || !String(env.CLAUDE_CODE_SESSION_ID || "").trim()) return "";
  try {
    if (!parentBorn) parentBorn = lineage.processBorn(process.ppid);
    return lineage.currentClaudeSession(process.ppid, parentBorn);
  } catch { return ""; }
}

//  #6123 — 이 프록시를 띄운 하네스가 **사람 세션 안에서 띄운 안쪽 실행**(AI 가 셸로 돌린 `claude -p` 등)인가. 그 실행은 세션 env 를 물려받아
//   x-lively-session 이 바깥 세션을 가리킨다 — 그대로 두면 session_rename · session_task 가 바깥 세션 이름을 짓고 태스크를 끝낸다(실측 2026-12-12).
//   판정은 훅과 같은 한 자리(../hooks/nested-run.mjs — record-scope 처럼 ../hooks/ 로 찾아온다). 못 찾으면(옛 설치) 종전대로 표식 없음.
//   프록시는 대화 파일을 모르므로 env 로 가려지는 것(Claude 의 비대화 진입점)만 잡는다 — Codex 의 `codex exec` 는 게이트웨이가 하네스로 가른다.
let nestedRunFn = null;
try { nestedRunFn = (await import(new URL("../hooks/nested-run.mjs", import.meta.url).href)).nestedRun; } catch { nestedRunFn = null; }
//  판정은 env 만 보는 순수 함수라 요청마다 재도 값싸다(시험이 env 를 바꿔 가며 잴 수 있게 — 모듈을 실을 때 한 번 굳히지 않는다).
//  ⚠ 하네스 stamp 가 없으면 Claude 로 **추측하지 않는다**(격리 리뷰) — Claude Code 가 자식(이 stdio 서버)에 싣는 CLAUDE_CODE_SESSION_ID 가
//   있을 때만 Claude 로 본다. 다른 하네스의 설정은 LIVELY_HARNESS 를 반드시 싣는다(user-install). 모르면 판정하지 않는다(본 AI 를 침묵시키지 않는 쪽).
//  Codex — 프록시는 대화 파일을 모른다. 그래서 이 프록시를 띄운 codex 프로세스의 하위 명령(exec)을 본다(nested-run.mjs 머리말 codex ②).
//   codex 는 MCP 서버를 직접 띄우고(`lively mcp` 런처가 node 로 exec) 계보는 프로세스마다 한 번만 잰다. opts 는 시험이 판정 재료를 갈아 끼우는 자리다.
export function nestedRunNow(env = process.env, opts = {}) {
  if (typeof nestedRunFn !== "function") return false;
  const stamp = String(env.LIVELY_HARNESS || (String(env.CLAUDE_CODE_SESSION_ID || "").trim() ? "claude" : "")).trim().toLowerCase();
  if (!stamp) return false;
  try { return !!nestedRunFn({ harnessId: stamp === "claude-code" ? "claude" : stamp, env, ...opts }); } catch { return false; }
}

function upstreamHeaders() {
  const h = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "x-lively-harness": (process.env.LIVELY_HARNESS || "claude-code").trim(),
  };
  const tok = token();
  if (tok) h.authorization = `Bearer ${tok}`;
  const sid = sessionHeaderValue(process.env, liveClaudeSession());
  if (sid) h["x-lively-session"] = sid;
  const mode = (process.env.LIVELY_MODE || "").trim();
  if (mode) h["x-lively-mode"] = mode;
  if (nestedRunNow()) h["x-lively-nested"] = "1";   // #6123 — 안쪽 실행의 호출은 바깥 세션에 적용하지 않는다(게이트웨이 nested-caller)
  // #1750 S3 — 셀프호스트 다중 워크스페이스: 세션 spawn 이 pane env 로 심은 소속(LVLY_TENANT_SLUG)을
  //  그대로 알린다. 게이트웨이 미들웨어가 이 헤더로 그 워크스페이스 컨텍스트를 연다(없으면 primary = 종전).
  const wsSlug = (process.env.LVLY_TENANT_SLUG || "").trim();
  if (wsSlug) h["x-lively-workspace"] = wsSlug;
  //  내장 fetch 는 이 헤더를 지켜 응답 뒤 연결을 닫고 풀에 돌려놓지 않는다(테스트 E37 이 연결 수로 확인한다).
  if (connectionMode() === "fresh") h.connection = "close";
  return h;
}

// SSE 한 줄 → JSON-RPC 메시지(data: 줄만 · 부분 프레임은 null). 통째 읽기(parseUpstreamBody)와 흘려 읽기(readUpstreamSse)가 같은 규칙을 쓴다.
function sseMessage(line) {
  if (!line.startsWith("data:")) return null;
  const payload = line.slice(5).trim();
  if (!payload) return null;
  try { const m = JSON.parse(payload); return m && typeof m === "object" ? m : null; } catch { return null; /* 부분 프레임 — 무시 */ }
}
const isResponse = (m) => m.result !== undefined || m.error !== undefined;

// SSE(text/event-stream) 또는 JSON 응답에서 JSON-RPC 메시지를 뽑는다.
//  무상태 단일 요청이라 보통 프레임 하나지만, 여러 개 오면 **응답(result/error)** 인 마지막 것을 쓴다.
function parseUpstreamBody(text, contentType) {
  if (contentType.includes("text/event-stream")) {
    let last = null;
    for (const line of text.split(/\r?\n/)) {
      const m = sseMessage(line);
      if (m && isResponse(m)) last = m;
    }
    return last;
  }
  try { return JSON.parse(text); } catch { return null; }
}

// SSE 응답을 흘러오는 대로 읽는다 — 응답(result/error) 프레임이 오면 거기서 멈춘다(무상태 /mcp 는 응답 뒤에 보낼 것이 없다 ·
//  그 뒤 연결이 끊기거나 열린 채 남아도 받은 응답을 잃지 않게). 알림(method 있고 id 없음)은 onNotification 으로 곧바로 넘기고,
//  바이트가 올 때마다 onBytes(응답 없음 시계를 다시 잰다). 덜 끝난 줄은 조각으로 모아 두고 새로 온 글에서만 줄끝을 찾는다
//  (한 프레임이 수 MB 여도 다시 훑지 않게).
async function readUpstreamSse(stream, { onBytes, onNotification } = {}) {
  const dec = new TextDecoder();
  let pending = [];
  let response = null;
  const take = (line) => {
    const m = sseMessage(line.replace(/\r$/, ""));
    if (!m) return;
    if (isResponse(m)) { response = m; return; }
    if (typeof m.method === "string" && m.id === undefined && onNotification) {
      try { onNotification(m); } catch { /* 알림 전달 실패가 응답을 막지 않는다 */ }
    }
  };
  const feed = (text) => {
    let from = 0;
    let i;
    while (!response && (i = text.indexOf("\n", from)) >= 0) {
      pending.push(text.slice(from, i));
      take(pending.join(""));
      pending = [];
      from = i + 1;
    }
    if (!response && from < text.length) pending.push(text.slice(from));
  };
  try {
    for await (const chunk of stream) {
      if (onBytes) onBytes();
      feed(dec.decode(chunk, { stream: true }));
      if (response) return response;   // 나머지는 읽지 않는다(반복을 끝내면 스트림을 닫는다)
    }
  } catch (e) {
    if (!response) throw e;
  }
  feed(dec.decode());
  if (!response && pending.length) take(pending.join(""));
  return response;
}

// 상류로 JSON-RPC 한 건을 보낸다. 반환: {ok:true, message} | {ok:false, reason}
//  네트워크·타임아웃·HTTP 오류를 **전부 여기서 삼킨다**(throw 금지 — 서버가 죽으면 안 된다).
//  idle: true(tools/call)면 timeoutMs 는 «아무것도 오지 않은 시간»이다 — SSE 는 바이트가 올 때마다 다시 재고, CALL_MAX_MS 가 전체 상한이다.
//   그 밖(tools/list · 복구 확인 · 위임)은 종전처럼 처음부터 끝까지를 잰다 — 목록은 하네스가 기다리다 포기하기 전에 스냅샷으로라도 답해야 한다(#1079).
//  onNotification 을 주면 응답 앞에 흘러온 상류 알림(진행 알림 등)을 그대로 넘긴다.
async function callUpstream(body, timeoutMs, { onNotification, idle = false } = {}) {
  const gw = gateway();
  if (!gw) return { ok: false, reason: "게이트웨이 주소를 모릅니다(lively login 필요)" };
  if (!token()) return { ok: false, reason: "로그인이 필요합니다(lively login)" };
  const ctl = new AbortController();
  let cut = "silence";
  let timer = setTimeout(() => ctl.abort(), timeoutMs);
  const rearm = () => { clearTimeout(timer); timer = setTimeout(() => ctl.abort(), timeoutMs); };
  const capMs = Math.max(timeoutMs, CALL_MAX_MS);
  const cap = idle ? setTimeout(() => { cut = "cap"; ctl.abort(); }, capMs) : null;
  try {
    const res = await fetch(gw + "/mcp", { method: "POST", signal: ctl.signal, headers: upstreamHeaders(), body: JSON.stringify(body) });
    const contentType = String(res.headers.get("content-type") || "");
    if (!res.ok) { await res.text().catch(() => ""); return { ok: false, reason: `게이트웨이 ${res.status}` }; }
    const msg = contentType.includes("text/event-stream") && res.body
      ? await readUpstreamSse(res.body, { onBytes: idle ? rearm : undefined, onNotification })
      : parseUpstreamBody(await res.text(), contentType);
    if (!msg) return { ok: false, reason: "게이트웨이 응답을 해석하지 못했습니다" };
    return { ok: true, message: msg };
  } catch (e) {
    const m = String((e && e.message) || e);
    if (!/abort/i.test(m)) return { ok: false, reason: `게이트웨이에 닿지 못했습니다: ${m}` };
    if (cut === "cap") return { ok: false, reason: `게이트웨이 응답이 전체 상한 ${capMs}ms 안에 끝나지 않았습니다(진행 알림은 오고 있었습니다)` };
    return { ok: false, reason: idle ? `게이트웨이 응답 없음(${timeoutMs}ms 넘게 아무것도 오지 않았습니다)` : `게이트웨이 응답 없음(${timeoutMs}ms 초과)` };
  } finally { clearTimeout(timer); if (cap) clearTimeout(cap); }
}

// 상류 tools/list — 성공 시 툴 배열, 실패 시 null.
async function fetchUpstreamTools(timeoutMs) {
  const r = await callUpstream({ jsonrpc: "2.0", id: "gw-tools", method: "tools/list" }, timeoutMs);
  if (!r.ok || !r.message || !r.message.result || !Array.isArray(r.message.result.tools)) return null;
  return r.message.result.tools;
}

// tools/call 의 상류 타임아웃 — **툴별**로 고른다.
//  하네스가 주는 노브는 서버별 하나뿐이라(툴별은 없다 — #1080 실측), 거기선 "가장 오래 걸리는 툴"에
//  전체를 맞출 수밖에 없었다. 프록시는 우리 코드라 그 트레이드오프를 풀 수 있다 —
//  기본은 짧게(끊기거나 멎은 게이트웨이를 오래 붙잡지 않는다), 오래 기다리는 게 정상인 툴만 길게.
//  지금 그런 툴은 delegate_run 뿐이다(무거운 작업 위탁 — 서버가 wait_sec 만큼 붙잡는다).
export function callTimeoutFor(params) {
  if (!params || params.name !== "delegate_run") return CALL_TIMEOUT_MS;
  const a = params.arguments || {};
  if (a.wait === false) return CALL_TIMEOUT_MS;   // 즉시 접수 모드 — 길게 줄 이유가 없다
  const sec = Number(a.wait_sec);
  return (Number.isFinite(sec) && sec > 0 ? sec : DELEGATE_DEFAULT_WAIT_SEC) * 1000 + DELEGATE_SLACK_MS;
}

const toolKey = (tools) => tools.map((t) => t && t.name).sort().join(" ");

// ═══════════════════════════════════════════════════════════════════════════
//  런타임 — MCP stdio(JSON-RPC 2.0, newline-delimited)
// ═══════════════════════════════════════════════════════════════════════════
export function serveMcpGateway({ input = process.stdin, output = process.stdout } = {}) {
  // 진짜 stdio 로 서빙할 때만 피어 감시를 켠다(테스트의 가짜 스트림에는 안 건다 — §피어 주석).
  const realStdio = input === process.stdin && output === process.stdout;
  if (realStdio) armPeerGuards();
  //  ⚠ try/catch 만으로는 **모자란다**: 깨진 파이프에 쓰면 예외가 동기로 나지 않고 비동기 error 로 온다.
  //   그래서 write 콜백으로도 받는다. 가짜 스트림(테스트)일 때는 종료하지 않는다.
  const send = (m) => {
    const onWritten = realStdio ? (err) => { if (isPeerGone(err)) peerGone(); } : undefined;
    try { output.write(JSON.stringify(m) + "\n", onWritten); }
    catch (e) { if (realStdio && isPeerGone(e)) peerGone(); /* 그 외엔 무시 — 보고 실패가 서빙을 멈추진 않는다 */ }
  };
  const okr = (id, result) => send({ jsonrpc: "2.0", id, result });

  let lastTools = null;      // 하네스에 마지막으로 보여준 툴 목록(= list_changed 판정 기준)
  let upstreamDown = false;  // 마지막 상류 접촉이 실패했나 — 워처는 이때만 폴링한다
  let watcher = null;
  const scopeReady = loadScopeModule();
  let inScope = null;        // 마지막으로 하네스에 보여 준 기록 범위 판정(null = 아직 안 보여 줌)
  let scopeWatch = null;
  const scopeIn = () => (inScope = scopeInNow());
  // 기록 범위 검사(#5016) — 판정이 바뀌면 목록을 다시 받게 한다. 로컬 파일만 본다(네트워크 0)라 주기를 짧게 둔다.
  function ensureScopeWatch() {
    if (scopeWatch || !(SCOPE_WATCH_MS > 0)) return;
    scopeWatch = setInterval(() => {
      if (scopeMod === undefined || inScope === null) return;   // 아직 목록을 안 보여 줬다 — 그때 판정한다
      const now = scopeInNow();
      if (now === inScope) return;
      inScope = now;
      lastTools = now ? null : [];
      log(now ? "기록 범위 안으로 — 이 폴더가 작업 폴더로 등록됨. tools/list_changed 발신" : "기록 범위 밖으로 — 라이블리 도구를 내림. tools/list_changed 발신");
      send({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
    }, SCOPE_WATCH_MS);
    if (typeof scopeWatch.unref === "function") scopeWatch.unref();
  }

  // 상류가 살아나면(또는 툴이 바뀌면) 하네스에 목록 재조회를 요청한다.
  //  ⚠ 폴링은 **상류가 죽어 있을 때만** 돈다 — 정상 세션에 배경 트래픽을 만들지 않는다.
  let probing = false;       // 재진입 가드 — 프로브가 주기보다 느리면 알림이 중복 발신된다
  function ensureWatcher() {
    if (watcher) return;
    watcher = setInterval(async () => {
      if (!upstreamDown || probing || inScope === false) return;   // 기록 범위 밖이면 상류를 찾지도 않는다(#5016)
      probing = true;
      try { await probeOnce(); } finally { probing = false; }
    }, WATCH_INTERVAL_MS);
    if (typeof watcher.unref === "function") watcher.unref(); // 프로세스 종료를 막지 않는다
  }
  async function probeOnce() {
    const tools = await fetchUpstreamTools(PROBE_TIMEOUT_MS);
    if (!tools) return;                         // 아직 안 닿음 — 조용히 다음 주기
    upstreamDown = false;
    saveCache(gateway(), tools);
    // 툴 구성이 그대로면 알리지 않는다 — 알림 한 번이 하네스의 tools/list 한 번이다.
    if (lastTools && toolKey(tools) === toolKey(lastTools)) { log("상류 복구 — 툴 목록 동일(알림 생략)"); return; }
    lastTools = tools;
    log(`상류 복구 — tools/list_changed 발신(툴 ${tools.length}개)`);
    send({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
  }

  const rl = createInterface({ input });
  //  ⚠ readline 은 input 의 error 를 자기에게 **재방출**하는데 여기 리스너가 0개면 EventEmitter 규칙상
  //   throw → uncaughtException 으로 올라간다. 그러면 위 §피어 고리의 또 다른 입구가 된다(pane pty 가
  //   사라진 뒤 stdin read 가 EIO 를 내는 경로). 입력이 깨진 것도 «피어가 사라졌다» 로 읽는다.
  rl.on("error", () => { if (realStdio) peerGone(); });
  rl.on("line", async (line) => {
    line = line.trim();
    if (!line) return;
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    const { id, method, params } = msg;
    try {
      if (method === "initialize") {
        // 상류 없이 즉답한다 — 이 즉답이 이 프록시의 존재 이유다(게이트웨이가 죽어 있어도 connected).
        okr(id, {
          protocolVersion: (params && params.protocolVersion) || PROTOCOL,
          capabilities: { tools: { listChanged: true } },   // ★ 복구 시 목록 갱신을 밀어넣기 위해 필수
          serverInfo: { name: "lively", version: readLively("kit-version") || "0.1.0" },
          instructions: sessionInstructions(),
        });
        ensureWatcher();
        ensureScopeWatch();
        return;
      }
      if (method && method.startsWith("notifications/")) return; // 알림 — 응답 없음
      if (method === "ping") { okr(id, {}); return; }

      // 기록 범위 밖(#5016) — 상류에 묻지 않고 여기서 끝낸다: 목록은 0개, 부르면 왜 꺼졌는지와 켜는 법을 돌려준다.
      await scopeReady;
      if (!scopeIn()) {
        if (method === "tools/list") { lastTools = []; okr(id, { tools: [] }); return; }
        if (method === "tools/call") { okr(id, { content: [{ type: "text", text: outsideToolText() }], isError: true }); return; }
        if (id !== undefined) send({ jsonrpc: "2.0", id, error: { code: -32603, message: outsideToolText() } });
        return;
      }

      if (method === "tools/list") {
        const gw = gateway();
        const tools = await fetchUpstreamTools(LIST_TIMEOUT_MS);
        if (tools) {
          upstreamDown = false;
          saveCache(gw, tools);
          lastTools = tools;
          okr(id, { tools });
          return;
        }
        // 상류 미도달 — 마지막 성공 스냅샷으로 표면을 세운다(없으면 빈 목록).
        //  어느 쪽이든 서버는 connected 로 남고, 상류가 살아나면 워처가 목록을 밀어 넣는다.
        upstreamDown = true;
        ensureWatcher();
        const cached = loadCache(gw);
        const fallback = cached ? cached.tools : [];
        lastTools = fallback;
        log(`상류 미도달 — ${cached ? `캐시 스냅샷 ${fallback.length}개로 응답(${cached.saved_at})` : "캐시 없음 → 빈 목록"}. 복구되면 자동 갱신.`);
        okr(id, { tools: fallback });
        return;
      }

      if (method === "tools/call") {
        //  진행 알림은 하네스에 그대로 넘긴다 — 하네스가 실은 progressToken 이 그대로 돌아온다(게이트웨이는 그 토큰이 있을 때만 알린다).
        const r = await callUpstream({ jsonrpc: "2.0", id: id ?? "gw-call", method: "tools/call", params }, callTimeoutFor(params),
          { idle: true, onNotification: (n) => { if (n.method === "notifications/progress") send(n); } });
        if (r.ok && r.message) {
          upstreamDown = false;
          if (r.message.error) { okr(id, { content: [{ type: "text", text: `오류: ${r.message.error.message || "게이트웨이 오류"}` }], isError: true }); return; }
          okr(id, r.message.result);
          return;
        }
        // 상류 실패는 **툴 오류**로 돌려준다(JSON-RPC 오류가 아니라) — 세션·연결은 그대로 살아 있고,
        //  VPN 이 붙는 즉시 다음 호출부터 정상 동작한다. 사람이 뭘 해야 하는지도 여기서 알린다.
        upstreamDown = true;
        ensureWatcher();
        okr(id, { content: [{ type: "text", text: `오류: ${r.reason}\n(게이트웨이 연결이 끊긴 상태입니다 — VPN·네트워크를 확인하세요. 연결되면 재시작 없이 그대로 다시 동작합니다.)` }], isError: true });
        return;
      }

      // 그 밖의 메서드(resources/*·prompts/* 등)는 상류에 그대로 위임한다.
      if (id !== undefined) {
        const r = await callUpstream({ jsonrpc: "2.0", id, method, params }, LIST_TIMEOUT_MS);
        if (r.ok && r.message) { send({ ...r.message, jsonrpc: "2.0", id }); return; }
        upstreamDown = true;
        send({ jsonrpc: "2.0", id, error: { code: -32603, message: r.reason } });
      }
    } catch (e) {
      // 여기까지 오면 우리 버그다 — 그래도 프로세스는 살린다(죽으면 하네스가 못 되살린다).
      log(`처리 중 예외(무시하고 계속): ${(e && e.stack) || e}`);
      if (id !== undefined) send({ jsonrpc: "2.0", id, error: { code: -32603, message: String((e && e.message) || e) } });
    }
  });
  // stdin 이 닫히면(하네스 종료) 감시도 멈춘다 — 실제 프로세스는 곧 끝나지만, 한 프로세스가
  //  여러 서버를 띄우는 경우(테스트)에 죽은 인스턴스의 워처가 계속 도는 것을 막는다.
  return new Promise((resolve) => rl.on("close", () => {
    if (watcher) { clearInterval(watcher); watcher = null; }
    if (scopeWatch) { clearInterval(scopeWatch); scopeWatch = null; }
    resolve();
  }));
}

// 최상위 안전망 — 어떤 예외도 이 프로세스를 죽이지 못하게(stdio MCP 는 재시작이 없다).
//  ⚠ 단 하나의 예외가 «피어가 사라졌다» 다. 그건 버그가 아니라 **끝났다는 신호**이므로 살려두면 안 된다.
//   여기서 무시하면 위 §피어 주석의 고리가 그대로 돈다(실측 100% CPU · 최장 1일 11시간).
const onFatal = (kind) => (e) => {
  if (isPeerGone(e)) return peerGone();
  log(`${kind}(무시): ${(e && e.stack) || e}`);
};
process.on("uncaughtException", onFatal("uncaughtException"));
process.on("unhandledRejection", onFatal("unhandledRejection"));

// direct run — `node lively-mcp-gateway.mjs` (테스트/디버그) 일 때만. lively.mjs 가 import 하면 안 돈다.
const DIRECT_RUN = (() => {
  try { return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1] || ""); }
  catch { return false; }
})();
if (DIRECT_RUN) serveMcpGateway().then(() => process.exit(0));

export { loadCache, saveCache, parseUpstreamBody, upstreamHeaders, toolKey };
