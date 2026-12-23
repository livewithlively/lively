// #6237 — 노드가 «이 PC 의 AI 가 로그인돼 있나» 를 재서 게이트웨이에 알린다(harness-login.ts 판정 + protocol nodeLogins + 실물).
//
//  왜(상민 2026-12-14): «AI 로그인은 PC 에 한 번 · 이미 로그인된 노드면 로그인 과정 없이». 내 PC 세션은 그 PC 의 평소 로그인으로 돈다(#1541).
//   노드가 «깔려 있다» 만 알리면 화면은 AI 가 깔린 PC 를 골랐고(#6218 뒤), 그 PC 의 AI 가 로그인 전이면 세션이 로그인 화면에서 멈췄다.
//  A행은 **번들을 실제로 띄워** 본다(harness-recheck.test.ts 와 같은 임시 HOME · 가짜 고정판 tmux · 가짜 게이트웨이). 그 HOME 의 ~/.local/bin 에
//   가짜 claude · codex 를 두고(로그인 상태는 파일로 바꾼다), hello 의 logins 와 «앱이 알리는 파일» 뒤의 logins 알림을 본다.
// 실행: npm run build && node dist/node/harness-login.test.js
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { WebSocketServer, type WebSocket as WsSocket } from "ws";
import {
  LOGIN_FAST_MS, LOGIN_FAST_TRIES, LOGIN_OK_MS, LOGIN_POKE_FILE, LOGIN_PROBES, LOGIN_SLOW_MS,
  loginProbeKeys, mergeLogins, nextLoginCheckIn, readClaudeAuthStatus, readCodexLoginStatus, sameLogins,
} from "./harness-login.js";
import { NODE_WS_PATH, nodeLogins } from "./protocol.js";
import { TMUX_PIN, tmuxPinBin } from "../terminal/mux-pin.js";

// ── 출력 읽기 ─────────────────────────────────────────────────────────────────
//  실측 모양(2026-12-14 맥): claude 2.1.346 `auth status --json` — 로그인 0 · 아니면 1, stdout JSON(이메일 · 조직 칸이 함께 있다).
//   codex 0.172.0 `login status` — 로그인 0 + stderr «Logged in using ChatGPT» · 아니면 1 + stderr «Not logged in».
const CLAUDE_IN = '{\n  "loggedIn": true,\n  "authMethod": "claude.ai",\n  "email": "who@example.com",\n  "orgName": "Org"\n}\n';
const CLAUDE_OUT = '{\n  "loggedIn": false,\n  "authMethod": "none",\n  "apiProvider": "firstParty"\n}\n';

test("L1~L5 claude — loggedIn 칸만 읽는다 · JSON 이 아니면(옛 판 · 못 띄움) 모름", () => {
  assert.equal(readClaudeAuthStatus({ code: 0, stdout: CLAUDE_IN }), true, "L1 로그인");
  assert.equal(readClaudeAuthStatus({ code: 1, stdout: CLAUDE_OUT }), false, "L2 ★ 로그인 전(종료 1 이어도 JSON 을 읽는다)");
  assert.equal(readClaudeAuthStatus({ code: 1, stdout: "error: unknown command 'auth'\n" }), null, "L3 그 명령을 모르는 옛 Claude Code — 로그인 전으로 접지 않는다");
  assert.equal(readClaudeAuthStatus({ code: 0, stdout: '{"loggedIn":"true"}' }), null, "L4 불(boolean)이 아니면 모름");
  assert.equal(readClaudeAuthStatus({ code: 0, stdout: '{"authMethod":"claude.ai"}' }), null, "L4b 칸이 없으면 모름");
  assert.equal(readClaudeAuthStatus({ code: 0, stdout: "warning: update available\n" + CLAUDE_IN }), true, "L5 앞에 경고 줄이 붙어도 JSON 을 찾는다");
  assert.equal(readClaudeAuthStatus({ code: null, stdout: "" }), null, "L5b 못 띄움");
});

test("L6~L9 codex — 종료 0 이면 로그인 · 1 + «Not logged in» 이면 로그인 전 · 그 밖은 모름", () => {
  assert.equal(readCodexLoginStatus({ code: 0, stdout: "", stderr: "Logged in using ChatGPT\n" }), true, "L6");
  assert.equal(readCodexLoginStatus({ code: 1, stdout: "", stderr: "Not logged in\n" }), false, "L7 ★ 로그인 전");
  assert.equal(readCodexLoginStatus({ code: 1, stdout: "", stderr: "error: config.toml is invalid\n" }), null, "L8 다른 오류 — 로그인 전으로 단정하지 않는다");
  assert.equal(readCodexLoginStatus({ code: null, stdout: "", stderr: "" }), null, "L9 못 띄움 · 시간 초과");
  assert.equal(readCodexLoginStatus({ code: 2, stdout: "Not logged in", stderr: "" }), null, "L9b 종료 1 이 아니면 문구가 있어도 모름");
});

test("K1 잴 줄 아는 AI 는 claude · codex 둘 — 깔린 순서 그대로 고른다 · 셸 · 그 밖은 빠진다", () => {
  assert.deepEqual(Object.keys(LOGIN_PROBES).sort(), ["claude", "codex"]);
  assert.deepEqual(loginProbeKeys(["shell", "codex", "grok", "claude"]), ["codex", "claude"]);
  assert.deepEqual(loginProbeKeys([]), [], "K1b 깔린 것이 없으면 잴 것도 없다");
});

// ── 다시 잴 때 ────────────────────────────────────────────────────────────────
test("N1~N3 로그인됨 5분 · 로그인 전은 여덟 번째까지 15초 · 그 뒤 1분 · 모름은 로그인 전처럼", () => {
  assert.equal(nextLoginCheckIn(true, 0), LOGIN_OK_MS, "N1");
  assert.equal(LOGIN_OK_MS, 5 * 60_000);
  assert.equal(nextLoginCheckIn(false, 1), LOGIN_FAST_MS, "N2 첫 번째");
  assert.equal(nextLoginCheckIn(false, LOGIN_FAST_TRIES - 1), LOGIN_FAST_MS, "N2 ★ 경계 — 일곱 번째까지 15초");
  assert.equal(nextLoginCheckIn(false, LOGIN_FAST_TRIES), LOGIN_SLOW_MS, "N2 ★ 경계 — 여덟 번째부터 1분");
  assert.equal(nextLoginCheckIn(null, 3), LOGIN_FAST_MS, "N3 모름");
  assert.deepEqual([LOGIN_FAST_MS, LOGIN_FAST_TRIES, LOGIN_SLOW_MS], [15_000, 8, 60_000]);
  //  N4 — 시간 초과로 끊긴 확인은 5분 쉬었다 다시(윈도우는 셸이 끝나도 걸린 AI 프로세스가 남을 수 있다 — 15초마다 쌓이지 않게).
  assert.equal(nextLoginCheckIn(null, 1, true), LOGIN_OK_MS, "N4 ★ 시간 초과 → 5분");
  assert.equal(nextLoginCheckIn(false, 1, false), LOGIN_FAST_MS, "N4b 시간 초과가 아니면 종전");
});

test("M1~M5 알릴 표 — 이번 답이 덮는다 · 이번에 모름이면 앞의 답을 지킨다 · 지워진 AI 와 잴 줄 모르는 AI 는 빠진다", () => {
  assert.deepEqual(mergeLogins({ claude: false }, { claude: true }, ["claude"]), { claude: true }, "M1");
  assert.deepEqual(mergeLogins({ claude: true }, { claude: null }, ["claude"]), { claude: true }, "M2 ★ 한 번의 시간 초과로 로그인된 PC 를 떨구지 않는다");
  assert.deepEqual(mergeLogins({ claude: true, codex: false }, { claude: true }, ["claude"]), { claude: true }, "M3 지워진 AI(codex)는 빠진다");
  assert.deepEqual(mergeLogins({}, { grok: true } as Record<string, boolean | null>, ["grok"]), {}, "M4 잴 줄 모르는 AI 는 싣지 않는다");
  assert.deepEqual(mergeLogins({}, {}, []), {}, "M5 아무것도 없으면 빈 표");
  assert.deepEqual(mergeLogins({ codex: true }, { claude: false }, ["claude", "codex"]), { claude: false, codex: true }, "M6 이번에 안 잰 AI 는 앞의 답 그대로");
});

test("S1 같은 사실인가 — 키 순서는 보지 않는다 · 값이나 키 모음이 다르면 다르다", () => {
  assert.equal(sameLogins({ claude: true, codex: false }, { codex: false, claude: true }), true);
  assert.equal(sameLogins({ claude: true }, { claude: false }), false);
  assert.equal(sameLogins({ claude: true }, { claude: true, codex: false }), false);
  assert.equal(sameLogins({}, {}), true);
});

// ── 게이트웨이가 받는 규칙 ─────────────────────────────────────────────────────
test("G1~G5 게이트웨이 — 로그인 표는 하네스 키 꼴 × 불(boolean) 칸만 · 객체가 아니면 null(바꾸지 않는다) · 상한 16칸", () => {
  assert.deepEqual(nodeLogins({ claude: true, codex: false }), { claude: true, codex: false }, "G1");
  for (const bad of [null, undefined, "claude", 1, ["claude"], true]) assert.equal(nodeLogins(bad), null, `G2 ${JSON.stringify(bad)}`);
  assert.deepEqual(nodeLogins({ claude: "true", "../x": true, Codex: true, codex: false, "": true }), { codex: false }, "G3 꼴이 아닌 키 · 불이 아닌 값은 뺀다");
  const many: Record<string, boolean> = {};
  for (let i = 0; i < 40; i++) many[`h${i}`] = true;
  assert.equal(Object.keys(nodeLogins(many)!).length, 16, "G4 상한");
  assert.deepEqual(nodeLogins({}), {}, "G5 빈 표는 꼴이 맞다(아는 것이 없다)");
});

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const code = (rel: string): string => readFileSync(path.join(REPO, rel), "utf8").replace(/^\s*\/\/.*$/gm, "");
test("W1 ★ 게이트웨이 배선 — hello · logins 알림을 연결에 넣고, 꼴이 틀린 알림은 넣기 **전에** 돌아간다 · liveNodes 가 내준다", () => {
  const reg = code("src/node/registry.ts");
  assert.match(reg, /c\.logins = m\.logins === undefined \? null : nodeLogins\(m\.logins\)/, "hello 의 logins 를 안 받는다(구 번들 = null 모름)");
  const at = reg.indexOf('m.t === "logins"');
  assert.ok(at > 0, "registry 가 logins 알림을 받지 않는다");
  const body = reg.slice(at, reg.indexOf("return;\n  }", at));
  const guard = body.indexOf("if (!next) return;");
  assert.ok(guard > 0 && guard < body.indexOf("c.logins = next"), "꼴이 틀린 알림(null)은 표를 바꾸기 전에 돌아가야 한다");
  assert.match(reg, /logins: c\.logins \}\);/, "liveNodes 가 로그인 표를 안 내준다(화면 · 연결 도우미가 못 본다)");
  const routes = code("src/terminal/routes.ts");
  assert.match(routes, /op === "pcAi" \? peer\?\.logins \?\? null : null/, "소유자에게만 호스트 로그인 표를 준다");
  assert.match(routes, /op === "pcAiMember" && remoteAi[\s\S]*?member: me, action: "status"/, "공유받은 컴퓨터는 요청자의 로그인 표를 조회한다");
  assert.match(routes, /logins, memberProfile, remoteAi,/, "새 세션 칸의 컴퓨터 목록에 프로필별 로그인 표가 없다");
  assert.match(code("src/capabilities/delivery/connect-run.ts"), /logins: !guest \? lv\?\.logins \?\? null : \{ \.\.\.\(lv\?\.online \? lv\.logins : guest\.logins\)/, "연결 도우미의 컴퓨터 목록에 로그인 표가 없다(지금 붙어 있지 않은 격리 실행은 마지막으로 알린 표 #6707)");
});

// ── 실물 — 번들을 띄워 본다 ───────────────────────────────────────────────────────
const BUNDLE = path.join(REPO, "dist", "node-agent", "agent.mjs");
const SANDBOX = mkdtempSync(path.join(os.tmpdir(), "harness-login-"));
const HOME = path.join(SANDBOX, "home");
const SOCK = path.join(SANDBOX, "sock");
const BIN = path.join(HOME, ".local", "bin");   // 공급사 설치 자리 — 에이전트가 뜰 때 PATH 에 더한다(#6218)
const FAKE_PINNED = tmuxPinBin(HOME);
mkdirSync(path.dirname(FAKE_PINNED), { recursive: true });
mkdirSync(SOCK); mkdirSync(BIN, { recursive: true });
writeFileSync(FAKE_PINNED, `#!/bin/sh
[ "$1" = "-V" ] && { echo "tmux ${TMUX_PIN.version}"; exit 0; }
echo "no server running on ${SOCK}/fake" >&2
exit 1
`, { mode: 0o755 });
//  가짜 claude — 로그인 상태는 $HOME/claude-in 파일로 정한다. 답에 이메일을 일부러 싣는다(게이트웨이로 새지 않는지 본다).
const SECRET = "leak-check@example.invalid";
writeFileSync(path.join(BIN, "claude"), `#!/bin/sh
if [ "$1" = "--version" ]; then echo "2.1.346 (Claude Code)"; exit 0; fi
if [ "$1" = "auth" ] && [ "$2" = "status" ]; then
  if [ -f "$HOME/claude-in" ]; then echo '{"loggedIn": true, "authMethod": "claude.ai", "email": "${SECRET}"}'; exit 0; fi
  echo '{"loggedIn": false, "authMethod": "none"}'; exit 1
fi
exit 2
`, { mode: 0o755 });
//  가짜 codex — 로그인 상태는 $HOME/codex-in 파일로 정한다.
writeFileSync(path.join(BIN, "codex"), `#!/bin/sh
if [ "$1" = "--version" ]; then echo "codex-cli 0.172.0"; exit 0; fi
if [ "$1" = "login" ] && [ "$2" = "status" ]; then
  if [ -f "$HOME/codex-in" ]; then echo "Logged in using ChatGPT" >&2; exit 0; fi
  echo "Not logged in" >&2; exit 1
fi
exit 2
`, { mode: 0o755 });
writeFileSync(path.join(HOME, "claude-in"), "1");   // 처음: claude 는 로그인돼 있고(라이블리 전부터) codex 는 로그인 전

let agent: ChildProcess | null = null;
let wss: WebSocketServer | null = null;
after(() => {
  try { agent?.kill("SIGKILL"); } catch { /* 이미 죽음 */ }
  try { wss?.close(); } catch { /* noop */ }
  rmSync(SANDBOX, { recursive: true, force: true });
});

interface Seen { t: string; harnesses?: string[]; logins?: Record<string, boolean>; raw: string }
const skipA = !existsSync(BUNDLE) ? "노드 번들 미빌드" : process.platform === "win32" ? "가짜 실행 파일이 sh 스크립트다" : false;

test("A1 ★ 라이블리 전부터 로그인된 AI 는 hello 에 «로그인됨» · 붙은 뒤 로그인하고 앱이 알리면 곧바로 logins 알림 · 이메일은 어디에도 없다", { skip: skipA, timeout: 60_000 }, async () => {
  const seen: Seen[] = [];
  let conns = 0;
  const waiters: Array<() => void> = [];
  wss = new WebSocketServer({ port: 0, path: NODE_WS_PATH });
  wss.on("connection", (ws: WsSocket) => {
    conns++;
    const ping = setInterval(() => { try { ws.ping(); } catch { /* 닫힘 */ } }, 3_000);
    ws.on("close", () => clearInterval(ping));
    ws.on("message", (raw, isBinary) => {
      if (isBinary) return;
      const text = String(raw);
      let m: Seen | null = null;
      try { m = { ...(JSON.parse(text) as Seen), raw: text }; } catch { return; }
      if (!m || (m.t !== "hello" && m.t !== "logins" && m.t !== "harnesses")) return;
      seen.push(m);
      for (const w of waiters.splice(0)) w();
    });
  });
  await new Promise<void>((r) => wss!.once("listening", () => r()));
  const port = (wss.address() as { port: number }).port;

  const err: Buffer[] = [];
  agent = spawn(process.execPath, [BUNDLE], {
    env: {
      PATH: "/usr/bin:/bin", HOME, TMUX_TMPDIR: SOCK,
      LIVELY_GATEWAY_URL: `http://127.0.0.1:${port}`, LIVELY_NODE_TOKEN: "lvk_test", LIVELY_NODE_ID: "t6237",
    },
    stdio: ["ignore", "pipe", "pipe"],   // 로그는 두 줄기 다 받는다 — 이메일이 어느 쪽에도 남지 않는지 본다
  });
  agent.stdout?.on("data", (d: Buffer) => err.push(d));
  agent.stderr?.on("data", (d: Buffer) => err.push(d));
  const waitFor = async (pred: () => Seen | undefined, ms: number, what: string): Promise<Seen> => {
    const until = Date.now() + ms;
    for (;;) {
      const hit = pred();
      if (hit) return hit;
      const left = until - Date.now();
      if (left <= 0 || agent?.exitCode != null) {
        throw new Error(`${what} — 못 받았다(받은 것: ${JSON.stringify(seen.map((s) => ({ t: s.t, logins: s.logins })))} · 연결 ${conns}번 · exit=${agent?.exitCode}) stderr=${Buffer.concat(err).toString().slice(-600)}`);
      }
      await new Promise<void>((r) => { const tm = setTimeout(r, Math.min(left, 1_000)); waiters.push(() => { clearTimeout(tm); r(); }); });
    }
  };

  const hello = await waitFor(() => seen.find((m) => m.t === "hello"), 25_000, "hello");
  assert.ok(hello.harnesses?.includes("claude") && hello.harnesses?.includes("codex"), `배선 — 가짜 claude · codex 를 찾았다: ${JSON.stringify(hello.harnesses)}`);
  //  로그인은 hello 를 붙잡지 않는다 — hello 뒤 곧바로(15초 판을 기다리지 않고) logins 로 온다.
  const helloAt = Date.now();
  const first = await waitFor(() => seen.find((m) => m.t === "logins"), 10_000, "hello 뒤 첫 logins 알림");
  assert.deepEqual(first.logins, { claude: true, codex: false }, "★ 이 PC 의 로그인이 곧바로 실린다(claude 는 라이블리 전부터 로그인)");
  assert.ok(Date.now() - helloAt < 10_000, "hello 뒤 곧바로");
  assert.equal(hello.logins, undefined, "hello 는 잴 때까지 기다리지 않는다(로그인을 싣지 않는다)");

  //  붙은 뒤 codex 에 로그인한다(앱의 [연결] · 터미널) — 그리고 앱이 알리는 파일을 바꾼다. 15초 판을 기다리지 않고 곧바로 알려야 한다.
  writeFileSync(path.join(HOME, "codex-in"), "1");
  mkdirSync(path.join(HOME, ".lively"), { recursive: true });
  const t0 = Date.now();
  writeFileSync(path.join(HOME, ".lively", LOGIN_POKE_FILE), String(Date.now()));
  const upd = await waitFor(() => seen.find((m) => m.t === "logins" && m.logins?.codex === true), 12_000, "codex 로그인을 실은 logins 알림");
  assert.deepEqual(upd.logins, { claude: true, codex: true }, "알린 표는 전체 — 앞서 알린 claude 도 그대로");
  assert.equal(seen.filter((m) => m.t === "logins").length, 2, "바뀐 것이 없는 판은 알리지 않는다(첫 알림 · 이번 알림 둘뿐)");
  assert.ok(Date.now() - t0 < 12_000, "앱이 알린 뒤 곧바로");
  assert.equal(conns, 1, "다시 붙어서(hello) 알게 된 것이 아니다 — 같은 연결에서 알렸다");
  assert.equal(seen.filter((m) => m.t === "hello").length, 1, "hello 는 한 번뿐");

  //  로그아웃도 안다(claude) — 앱이 다시 알리면 곧바로.
  rmSync(path.join(HOME, "claude-in"));
  writeFileSync(path.join(HOME, ".lively", LOGIN_POKE_FILE), String(Date.now() + 1));
  const out = await waitFor(() => seen.find((m) => m.t === "logins" && m.logins?.claude === false), 12_000, "claude 로그아웃을 실은 logins 알림");
  assert.deepEqual(out.logins, { claude: false, codex: true });

  //  ★ 비밀 — claude 의 답에 있던 이메일이 게이트웨이로 간 글자에도, 에이전트 로그에도 없다(loggedIn 칸만 읽는다).
  for (const m of seen) assert.ok(!m.raw.includes(SECRET), `게이트웨이로 이메일이 샜다: ${m.t}`);
  assert.ok(!Buffer.concat(err).toString().includes(SECRET), "에이전트 로그에 이메일이 남았다");
});
