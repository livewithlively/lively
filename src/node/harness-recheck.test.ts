// #6218 — 노드가 붙은 **뒤에** 깔린 AI 를, 다시 붙지 않고 게이트웨이에 알린다(실물) + 게이트웨이가 그 알림을 받는 규칙.
//
//  사고(원준 2026-12-14, 윈도우 PC 를 초기화 스크립트로 지우고 처음부터): 앱의 처음 설정은 노드를 먼저 켜고(AI 없음 → hello «셸만»)
//   «AI 연결» 에서 claude · codex 를 나중에 깐다. 노드는 붙을 때 한 번만 재서 알렸고 에이전트의 PATH 는 설치 전 것이라,
//   서버는 그 컴퓨터를 계속 «셸만» 으로 알았다 → 홈이 «AI를 못 찾음» 으로 잠그고 «자동» 을 중앙으로 풀었다.
//
//  A행은 **번들을 실제로 띄워** 본다(agent-boot-tenant.test.ts 와 같은 임시 HOME · 가짜 고정판 tmux). 가짜 게이트웨이를 세우고,
//   hello 를 받은 뒤 그 HOME 의 ~/.local/bin(claude 공급사 설치 자리 — 에이전트 PATH 밖)에 claude 를 «설치» 한다.
//   고치기 전 번들은 다시 붙을 때까지 아무것도 안 보낸다(이 시험이 빨갛다).
// 실행: npm run build && node dist/node/harness-recheck.test.js
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { WebSocketServer, type WebSocket as WsSocket } from "ws";
import { harnessesFromUpdate, NODE_WS_PATH } from "./protocol.js";
import { TMUX_PIN, tmuxPinBin } from "../terminal/mux-pin.js";

// ── 게이트웨이가 받는 규칙(순수) ───────────────────────────────────────────────────
test("G1 harnesses 알림 — 노드가 보낸 목록 그대로 받는다", () => {
  assert.deepEqual(harnessesFromUpdate(["claude", "codex", "shell"]), ["claude", "codex", "shell"]);
});

test("G2 ★ 꼴이 틀린 알림은 null(= 아무것도 안 바꾼다) — hello 처럼 기준선(claude·codex·shell)으로 읽으면 «모른다» 가 «둘 다 있다» 가 된다", () => {
  for (const bad of [undefined, null, "claude", { 0: "claude" }, [], [1, null, ""], [{}]]) {
    assert.equal(harnessesFromUpdate(bad), null, `${JSON.stringify(bad)} 는 무시해야 한다`);
  }
});

test("G3 섞여 온 값 — 문자열이 아닌 것 · 빈 문자열은 거르고 중복은 한 번만", () => {
  assert.deepEqual(harnessesFromUpdate(["shell", 3, "", "claude", "shell"]), ["shell", "claude"]);
});

// ── 게이트웨이 배선 ──────────────────────────────────────────────────────────────
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const code = (rel: string): string => readFileSync(path.join(REPO, rel), "utf8").replace(/^\s*\/\/.*$/gm, "");

test("W1 ★ 게이트웨이 — harnesses 알림을 그 연결의 목록과 DB 미러(touchNode harnesses) 둘 다에 넣는다(새 세션 칸은 DB 를 읽는다)", () => {
  const reg = code("src/node/registry.ts");
  const at = reg.indexOf('m.t === "harnesses"');
  assert.ok(at > 0, "registry 가 harnesses 알림을 받지 않는다");
  const body = reg.slice(at, reg.indexOf("return;\n  }", at));
  assert.match(body, /harnessesFromUpdate\(m\.harnesses\)/, "꼴 검사를 거치지 않는다");
  assert.match(body, /c\.harnesses = next/, "연결의 목록을 안 바꾼다(세션 생성 관문이 이 값을 본다)");
  const guard = body.indexOf("if (!next) return;");
  assert.ok(guard > 0 && guard < body.indexOf("c.harnesses = next"), "꼴이 틀린 알림(null)은 목록을 바꾸기 **전에** 돌아가야 한다");
  assert.match(body, /touchNode\(c\.node\.id, \{ harnesses: \[\.\.\.c\.harnesses\] \}\)/, "DB 미러를 안 바꾼다(홈의 실행 컴퓨터 칸이 이 값을 본다)");
});

// ── 실물 — 번들을 띄워 본다 ───────────────────────────────────────────────────────
const BUNDLE = path.join(REPO, "dist", "node-agent", "agent.mjs");
const SANDBOX = mkdtempSync(path.join(os.tmpdir(), "harness-recheck-"));
const HOME = path.join(SANDBOX, "home");
const SOCK = path.join(SANDBOX, "sock");
const FAKE_PINNED = tmuxPinBin(HOME);
mkdirSync(path.dirname(FAKE_PINNED), { recursive: true });
mkdirSync(SOCK);
//  고정판 tmux 자리에 가짜 — `-V` 에만 그 판을 답하고 나머지엔 «서버 없음»(agent-boot-tenant.test.ts 와 같다: 내려받기 · 진짜 서버 없음).
writeFileSync(FAKE_PINNED, `#!/bin/sh
[ "$1" = "-V" ] && { echo "tmux ${TMUX_PIN.version}"; exit 0; }
echo "no server running on ${SOCK}/fake" >&2
exit 1
`, { mode: 0o755 });

let agent: ChildProcess | null = null;
let wss: WebSocketServer | null = null;
after(() => {
  try { agent?.kill("SIGKILL"); } catch { /* 이미 죽음 */ }
  try { wss?.close(); } catch { /* noop */ }
  rmSync(SANDBOX, { recursive: true, force: true });
});

interface Seen { t: string; harnesses?: string[] }
const skipA = !existsSync(BUNDLE) ? "노드 번들 미빌드" : process.platform === "win32" ? "가짜 실행 파일이 sh 스크립트다" : false;

test("A1 ★ 붙은 뒤 ~/.local/bin 에 claude 가 깔리면 — 다시 붙지 않고 harnesses 알림으로 claude 를 알린다", { skip: skipA, timeout: 60_000 }, async (t) => {
  const seen: Seen[] = [];
  let conns = 0;
  const waiters: Array<() => void> = [];
  wss = new WebSocketServer({ port: 0, path: NODE_WS_PATH });
  wss.on("connection", (ws: WsSocket) => {
    conns++;
    //  링크 생존 감시(45초)가 우리를 끊지 않게 박동을 준다 — 끊겼다 다시 붙으면 hello 가 claude 를 싣고 와 «다시 붙어서» 통과하게 된다.
    const ping = setInterval(() => { try { ws.ping(); } catch { /* 닫힘 */ } }, 3_000);
    ws.on("close", () => clearInterval(ping));
    ws.on("message", (raw, isBinary) => {
      if (isBinary) return;
      let m: Seen | null = null;
      try { m = JSON.parse(String(raw)) as Seen; } catch { return; }
      if (!m || (m.t !== "hello" && m.t !== "harnesses")) return;
      seen.push(m);
      for (const w of waiters.splice(0)) w();
    });
  });
  await new Promise<void>((r) => wss!.once("listening", () => r()));
  const port = (wss.address() as { port: number }).port;

  const err: Buffer[] = [];
  agent = spawn(process.execPath, [BUNDLE], {
    env: {
      //  claude 가 PATH 에 없는 컴퓨터 — 시스템 폴더만(설치 자리 ~/.local/bin 은 PATH 밖이다: 설치기가 PATH 를 고쳐도 도는 프로세스는 모른다).
      PATH: "/usr/bin:/bin", HOME, TMUX_TMPDIR: SOCK,
      LIVELY_GATEWAY_URL: `http://127.0.0.1:${port}`, LIVELY_NODE_TOKEN: "lvk_test", LIVELY_NODE_ID: "t6218",
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  agent.stderr?.on("data", (d: Buffer) => err.push(d));

  const waitFor = async (pred: () => Seen | undefined, ms: number, what: string): Promise<Seen> => {
    const until = Date.now() + ms;
    for (;;) {
      const hit = pred();
      if (hit) return hit;
      const left = until - Date.now();
      if (left <= 0 || agent?.exitCode != null) {
        throw new Error(`${what} — 못 받았다(받은 것: ${JSON.stringify(seen)} · 연결 ${conns}번 · exit=${agent?.exitCode}) stderr=${Buffer.concat(err).toString().slice(-600)}`);
      }
      await new Promise<void>((r) => { const tm = setTimeout(r, Math.min(left, 1_000)); waiters.push(() => { clearTimeout(tm); r(); }); });
    }
  };

  const hello = await waitFor(() => seen.find((m) => m.t === "hello"), 25_000, "hello");
  assert.ok(Array.isArray(hello.harnesses) && hello.harnesses.includes("shell"), `배선 — hello 가 감지 결과를 싣고 왔다: ${JSON.stringify(hello)}`);
  if (hello.harnesses!.includes("claude")) { t.skip("이 컴퓨터의 /usr/bin · /bin 에 claude 가 있다 — «나중에 깔린» 상황을 만들 수 없다"); return; }

  //  «설치» — claude 공급사 설치기가 놓는 자리(kit harness-registry install.posix.binDir = ~/.local/bin).
  const bin = path.join(HOME, ".local", "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(bin, "claude"), "#!/bin/sh\necho '2.1.0 (Claude Code)'\n", { mode: 0o755 });

  const upd = await waitFor(() => seen.find((m) => m.t === "harnesses" && (m.harnesses ?? []).includes("claude")), 40_000, "claude 를 실은 harnesses 알림");
  assert.ok(upd.harnesses!.includes("shell"), `알린 목록은 줄지 않는다(셸 그대로): ${JSON.stringify(upd)}`);
  assert.equal(conns, 1, "다시 붙어서(hello) 알게 된 것이 아니다 — 같은 연결에서 알렸다");
  assert.equal(seen.filter((m) => m.t === "hello").length, 1, "hello 는 한 번뿐");
});
