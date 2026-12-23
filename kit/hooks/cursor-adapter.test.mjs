#!/usr/bin/env node
// cursor 어댑터 사양테스트(#4927) — 어댑터를 **직접 실행**해 검증한다(순수 stdin/stdout 이라 모델·계정 없이 된다).
//  실행: node scripts/run-tests.mjs cursor-adapter   (kit/**/*.test.mjs 라 npm test 체인에 자동 포함)
//  사양·엣지 표: 스크래치패드 spec.md §A — 케이스 이름의 [A#] 가 그 행 번호다. 근거는 지식 cursor-harness-judgment-4927.
//
// Cursor 계약의 요점(번들 실측 — cursor-agent 2026.10.19):
//  · 권한 단계(preToolUse·beforeMCPExecution)는 **비어 있지 않은 비JSON 출력이면 툴을 막는다** → 1급 불변식은
//    "어떤 경로에서도 stdout 에 유효 JSON 객체 정확히 한 줄"이다(antigravity 와 같은 극, grok 과 반대 극).
//  · MCP 는 preToolUse·postToolUse 에 `MCP:<툴>`(서버 없음)로 오고 서버는 beforeMCPExecution 에만 있다 — 잇기 계약.
//  단언은 문구가 아니라 **부작용**으로: stdout JSON · 스텁 러너가 기록한 argv/stdin/env · 호출 0건의 무기록.
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, readdirSync, utimesSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { spawnSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { HARNESS, mcpMatcher, toolMatcher } from "./harness-registry.mjs";
import { HOOK_SCRIPTS } from "../setup/kit-manifest.mjs";
import { CURSOR_HOOK_EVENTS } from "../setup/user-install.mjs";
import { offlineLivelyEnv } from "../testlib/os-sandbox.mjs";

const HOOKS_DIR = dirname(fileURLToPath(import.meta.url));
const ADAPTER = join(HOOKS_DIR, "cursor-adapter.mjs");
let pass = 0, fail = 0;
const ok = (n) => { pass++; console.log(`ok  ${n}`); };
const bad = (n, why) => { fail++; console.error(`FAIL ${n} — ${why}`); };
const eq = (n, got, want) => (JSON.stringify(got) === JSON.stringify(want) ? ok(n) : bad(n, `got ${JSON.stringify(got)} want ${JSON.stringify(want)}`));

const SRC = readFileSync(ADAPTER, "utf8");

// ── P1. 자립성 — 상대 import 0(설치되면 ~/.lively/hooks 에 혼자 놓인다) ──
{
  const rel = [...SRC.matchAll(/from\s+["']\.\.?\//g)];
  rel.length ? bad("P1 자립(상대 import 0)", `${rel.length}건`) : ok("P1 자립(상대 import 0)");
}

// ── P2. 인라인 상수 ↔ 레지스트리 — 어긋나면 그 방향의 판정만 조용히 무음이 된다 ──
{
  const m = SRC.match(/WORK_FLAG_TOOLS\s*=\s*\/(.+)\/;/);
  if (!m) bad("P2 WORK_FLAG_TOOLS 존재", "정규식을 못 찾음");
  else {
    const re = new RegExp(m[1]);
    const t = HARNESS.cursor.tools;
    const want = [t.mcp("lively", "knowledge_save"), ...t.edit, ...t.shell];
    eq("P2a 우리 MCP·편집·셸이 work-flag 범위", want.map((x) => re.test(x)), want.map(() => true));
    eq("P2b 남의 MCP·읽기·Cursor 원래 이름은 범위 밖",
      [re.test("mcp__notion__search"), re.test("Read"), re.test("Shell"), re.test("MCP:knowledge_save")], [false, false, false, false]);
  }
  // 번역표(TOOL_MAP)의 목적지 = 레지스트리 tools 축(어댑터 번역 뒤 이름이라는 규약).
  const tm = SRC.match(/TOOL_MAP\s*=\s*(\{[^}]+\})/);
  let map = null; try { map = tm ? Function(`return (${tm[1]})`)() : null; } catch { map = null; }
  if (!map) bad("P2c TOOL_MAP 존재", "객체를 못 읽음");
  else eq("P2c 번역 목적지 = 레지스트리 edit·shell·read", [map.Write, map.Shell, map.Read, map.Grep],
    [HARNESS.cursor.tools.edit[0], HARNESS.cursor.tools.shell[0], HARNESS.cursor.tools.read[0], HARNESS.cursor.tools.read[1]]);
  eq("P2d 레지스트리 matcher 정합(claude 형 — 어댑터 정규화 규약)", [mcpMatcher("cursor", "lively"), toolMatcher("cursor", "edit")],
    ["mcp__lively__.*", "Write"]);
}

// ── P3. 매니페스트 등재 — 누락 시 설치 자리에 어댑터가 없어 hooks.json 이 죽은 경로를 가리킨다 ──
HOOK_SCRIPTS.includes("cursor-adapter.mjs") ? ok("P3 HOOK_SCRIPTS 등재") : bad("P3 HOOK_SCRIPTS 등재", "누락");

// ── P4. ⭐ 배선 이벤트 이름 ⊆ Cursor 가 아는 이벤트 — 모르는 이름이 하나라도 있으면 Cursor 가 **hooks.json 전체**를
//   버린다(사용자 훅까지 — 번들 실측 `Unknown hook type`). 목록은 cursor-agent 2026.10.19 의 훅 스텝 전수다.
{
  const KNOWN = new Set(["sessionStart", "sessionEnd", "preToolUse", "postToolUse", "postToolUseFailure", "subagentStart", "subagentStop",
    "beforeShellExecution", "afterShellExecution", "beforeMCPExecution", "afterMCPExecution", "beforeReadFile", "afterFileEdit",
    "beforeSubmitPrompt", "preCompact", "stop", "afterAgentResponse", "afterAgentThought", "beforeTabFileRead", "afterTabFileEdit", "workspaceOpen"]);
  const unknown = CURSOR_HOOK_EVENTS.map(([e]) => e).filter((e) => !KNOWN.has(e));
  eq("P4 배선 이벤트가 전부 Cursor 이벤트", unknown, []);
  // 배선한 이벤트는 어댑터가 전부 다룬다(모르는 이벤트 분기로 떨어지면 그 훅은 하는 일이 없다).
  const handled = CURSOR_HOOK_EVENTS.map(([e]) => e).filter((e) => !SRC.includes(`"${e}"`));
  eq("P4b 배선 이벤트마다 어댑터 분기가 있다", handled, []);
}

// ── P5. 시간 예산 ↔ hooks.json timeout — 어댑터는 동기라 상한이 러너 타임박스의 합이다. 그 합(+stdin+여유 1초)이
//   Cursor 가 우리를 죽이는 시간보다 짧아야 유효 출력·부작용(쉼 보고 등)이 끝까지 간다(격리 리뷰: 세 이벤트가 0초 여유였다).
{
  const r = spawnSync(process.execPath, [ADAPTER, "--budget"], { encoding: "utf8", timeout: 10000 });
  let b = null; try { b = JSON.parse(r.stdout); } catch { b = null; }
  if (!b || !b.events) bad("P5 예산 표 읽기", JSON.stringify([r.status, String(r.stdout).slice(0, 80)]));
  else {
    const short = CURSOR_HOOK_EVENTS.filter(([e, sec]) => !(Number.isFinite(b.events[e]) && b.events[e] + b.stdinMs + 1000 <= sec * 1000))
      .map(([e, sec]) => `${e}: 예산 ${b.events[e]}ms+stdin ${b.stdinMs}ms > ${sec}s`);
    eq("P5 배선 이벤트마다 예산(+stdin+1초) ≤ hooks.json timeout", short, []);
  }
}

// ── R. 실행 검증 — 스텁 러너를 심은 샌드박스(LIVELY_HOME·TMPDIR 격리)에서 어댑터를 직접 실행 ──
const SB = mkdtempSync(join(tmpdir(), "cursor-adapter-test-"));
const HOOKS = join(SB, ".lively", "hooks");
const CAP = join(SB, "captures");
const TMP = join(SB, "tmp");
const BG_DIR = join(SB, ".lively", "cursor-bg");
const BG_PROCS = join(SB, "deferred-processes");
mkdirSync(CAP, { recursive: true }); mkdirSync(TMP, { recursive: true }); mkdirSync(BG_PROCS, { recursive: true });

// 스텁 — 이름·argv·stdin·하네스 env 를 캡처 파일에 기록하고 지정 응답을 stdout 에 쓴다(부작용 관측 장치).
const stub = (name, out = "") => writeFileSync(join(HOOKS, name), `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
let stdin = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => { stdin += c; });
process.stdin.on("end", () => {
  appendFileSync(${JSON.stringify(join(CAP, name + ".log"))}, JSON.stringify({ argv: process.argv.slice(2), stdin, harness: process.env.LIVELY_HARNESS || "", only: process.env.LIVELY_HOOK_ONLY || "", skip: process.env.LIVELY_HOOK_SKIP || "", budget: process.env.LIVELY_HOOK_EVENT_BUDGET_MS || "" }) + "\\n");
  process.stdout.write(${JSON.stringify(out)});
  process.exit(0);
});
`);
const envelope = (ev, text) => JSON.stringify({ hookSpecificOutput: { hookEventName: ev, additionalContext: text } });

// 실기기에서 어댑터는 Cursor 훅 프로세스로 스폰된다 — CURSOR_VERSION·CURSOR_PROJECT_DIR 가 실려 있고 자식(러너)에게 상속된다.
//  러너의 이중발화 가드는 LIVELY_HARNESS=cursor 스탬프 덕에 통과해야 한다(R3e 가 그 스탬프를 고정).
// 제품 번호표가 걷히기 전에 실제 분리 프로세스의 시작을 적고 종료 때 걷는다. 제품이 잠금 없이 실행하는 경우도 관측한다.
const observeDeferred = `
if (process.argv[2] === "--deferred") {
  const { writeFileSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const marker = join(${JSON.stringify(BG_PROCS)}, String(process.pid));
  writeFileSync(marker, "", { flag: "wx" });
  process.on("exit", () => rmSync(marker, { force: true }));
}`;
const runAdapter = (event, payload, extraEnv = {}) => {
  const env = { ...process.env, ...offlineLivelyEnv(), LIVELY_HOST_EFFECTS_TEST_MODE: "sandbox", LIVELY_HOME: SB, TMPDIR: TMP, TEMP: TMP, TMP,
    CURSOR_VERSION: "2026.10.19-test", CURSOR_PROJECT_DIR: "/ws-env", CLAUDECODE: "", ...extraEnv };
  env.NODE_OPTIONS = `${env.NODE_OPTIONS || ""} --import=data:text/javascript,${encodeURIComponent(observeDeferred)}`.trim();
  return spawnSync(process.execPath, [ADAPTER, event], {
    input: typeof payload === "string" ? payload : JSON.stringify(payload), encoding: "utf8", timeout: 30000, env,
  });
};
const lines = (r) => String(r.stdout || "").split("\n").filter((l) => l.trim());
const outOf = (r) => { const ls = lines(r); try { return ls.length === 1 ? JSON.parse(ls[0]) : { __lines: ls.length }; } catch { return { __invalid: ls[0]?.slice(0, 120) }; } };
const isOneObject = (r) => { const ls = lines(r); try { const v = JSON.parse(ls[0]); return r.status === 0 && ls.length === 1 && !!v && typeof v === "object" && !Array.isArray(v); } catch { return false; } };
const capOf = (name) => { try { return readFileSync(join(CAP, name + ".log"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const sentOf = (name, i = 0) => { try { return JSON.parse(capOf(name)[i]?.stdin || "{}"); } catch { return {}; } };
// 뒤로 미룬 이벤트(#5647)의 러너는 응답 뒤에 분리된 프로세스로 돈다 — 기대 건수가 찰 때까지 기다린다(최대 ms).
const sleepMs = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const waitCap = (name, n, ms = 10000) => { const end = Date.now() + ms; while (capOf(name).length < n && Date.now() < end) sleepMs(50); return capOf(name).length; };
const bgFiles = () => { try { return readdirSync(join(SB, ".lively", "cursor-bg")).filter((f) => f.startsWith("job.")); } catch { return []; } };
// 붙잡힌 스텁 — 그 세션의 문 파일(SB/release.<session_id>)이 설 때까지(상한 capMs) 기록을 미룬다. 시험이 어댑터의 **응답 뒤에** 문을 연다:
//  어댑터가 러너를 기다리는 판이면 응답이 상한만큼 늦고, 기다리지 않으면 러너는 기동 시간만 쓴다(느린 자리에서도 제품 타임박스에 안 걸린다).
const heldStub = (name, capMs, out = "") => writeFileSync(join(HOOKS, name), `#!/usr/bin/env node
import { appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";
let stdin = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => { stdin += c; });
process.stdin.on("end", () => {
  let sid = ""; try { sid = String(JSON.parse(stdin).session_id || ""); } catch { /* */ }
  const until = Date.now() + ${capMs};
  const go = () => {
    if (!existsSync(join(${JSON.stringify(SB)}, "release." + sid)) && Date.now() < until) return void setTimeout(go, 20);
    appendFileSync(${JSON.stringify(join(CAP, name + ".log"))}, JSON.stringify({ argv: process.argv.slice(2), stdin, harness: process.env.LIVELY_HARNESS || "", only: process.env.LIVELY_HOOK_ONLY || "", skip: process.env.LIVELY_HOOK_SKIP || "", budget: process.env.LIVELY_HOOK_EVENT_BUDGET_MS || "" }) + "\\n");
    process.stdout.write(${JSON.stringify(out)});
    process.exit(0);
  };
  go();
});
`);
// 뒤 작업이 남았나 — 번호표(job.*)는 아직 뜨지 않은 프로세스도 덮고, 독립 표지는 잠금을 잡지 못한 프로세스도 종료까지 덮는다.
//  자물쇠와 번호표, 프로세스 표지가 모두 없어야 실제 러너 호출까지 끝났다고 판정한다.
const bgBusy = () => {
  let pending = [];
  try { pending = readdirSync(BG_DIR).filter((f) => /^(job|lock)\./.test(f)); }
  catch (e) { if (e?.code !== "ENOENT") throw e; }
  return [...pending, ...readdirSync(BG_PROCS).map((pid) => `process.${pid}`)];
};
const waitBgIdle = (ms = 30000) => {
  const end = Date.now() + ms;
  let pending = bgBusy();
  while (pending.length) {
    const left = end - Date.now();
    if (left <= 0) break;
    sleepMs(Math.min(50, left));
    pending = bgBusy();
  }
  return pending;
};
const drainBg = (ms) => {
  const pending = waitBgIdle(ms);
  if (pending.length) throw new Error(`뒤 작업이 대기 상한 안에 끝나지 않았습니다 (${pending.join(", ")})`);
};
// 캡처를 비우거나 샌드박스를 지우기 전에 뒤 작업이 실제로 끝나야 한다(CI ENOTEMPTY: 49249580455, 51115616057).
const resetCaps = (ms) => {
  drainBg(ms);
  rmSync(CAP, { recursive: true, force: true });
  mkdirSync(CAP, { recursive: true });
};
const RUNNERS = ["run-custom.mjs", "work-flag.mjs", "session-preload.mjs", "sync-harness-assets.mjs", "stop-writeback-gate.mjs"];
const BASE = { conversation_id: "conv-1", generation_id: "gen-1", model: "m", cursor_version: "2026.10.19", workspace_roots: ["/ws"], transcript_path: "/t/conv-1.jsonl", session_id: "sess-1" };

try {
  // 완료를 확인할 폴더가 아직 없는 경우와 읽을 수 없는 경우를 구분한다.
  {
    resetCaps(0);
    eq("R0a[E9] 뒤 작업 폴더가 없으면 캡처를 비울 수 있다", [existsSync(BG_DIR), readdirSync(CAP)], [false, []]);
    const sentinel = join(CAP, "pending-sentinel");
    writeFileSync(sentinel, "pending");
    mkdirSync(dirname(BG_DIR), { recursive: true });
    writeFileSync(BG_DIR, "not a directory");
    let refused = false;
    try { resetCaps(0); } catch (e) { refused = !!e?.code && e.code !== "ENOENT"; }
    finally { rmSync(BG_DIR); }
    eq("R0b[E9] 뒤 작업 폴더를 읽지 못하면 캡처를 보존한다", [refused, existsSync(sentinel)], [true, true]);
    resetCaps(0);
  }
  // [A1] 러너 전무(~/.lively/hooks 자체 없음) → 유효 JSON 한 줄. beforeSubmitPrompt 는 continue:true(프롬프트를 막지 않는다).
  {
    const r = runAdapter("preToolUse", { ...BASE, tool_name: "Shell", tool_input: { command: "ls" } });
    isOneObject(r) ? ok("R1a[A1] 러너 부재 → 유효 JSON 한 줄") : bad("R1a[A1] 러너 부재 → 유효 JSON 한 줄", JSON.stringify([r.status, r.stdout]));
    eq("R1b[A1] beforeSubmitPrompt 는 continue:true", outOf(runAdapter("beforeSubmitPrompt", { ...BASE, prompt: "hi" })), { continue: true });
    // 배선하는 **모든** 이벤트에서 같은 불변식 — 한 이벤트라도 비JSON·두 줄이면 그 단계가 권한 단계일 때 툴이 막힌다.
    const broken = CURSOR_HOOK_EVENTS.map(([e]) => e).filter((e) => !isOneObject(runAdapter(e, { ...BASE, tool_name: "Shell", tool_input: {} })));
    eq("R1c[A1] 배선 이벤트 전부 유효 JSON 한 줄(러너 부재)", broken, []);
  }
  // [A2] 비JSON stdin → 유효 JSON 한 줄(입력 파손이 툴을 막지 않는다).
  {
    const r = runAdapter("preToolUse", "not json!!");
    isOneObject(r) ? ok("R2[A2] 비JSON stdin → 유효 JSON 한 줄") : bad("R2[A2] 비JSON stdin → 유효 JSON 한 줄", JSON.stringify([r.status, r.stdout]));
  }

  // 위 행들이 띄운 뒤 작업(#5647 — 미룬 이벤트)이 **다 끝난 뒤에** 스텁을 심는다. 아니면 늦게 도는 자식이 스텁을 불러 다음 행을 오염시킨다.
  //  ⚠ 끝남을 시간으로 어림하지 않는다(종전 고정 2초): 위 행들은 한 세션(sess-1)에 뒤 작업 여섯을 띄우고, 그것들은 세션별 차례로 하나씩
  //   돈다 — 작업마다 node 를 셋(뒤 작업 · 없는 러너 둘) 띄우는 값이 느린 자리(윈도우 CI)에선 2초를 넘었다. 늦게 돈 뒤 작업이 막 심은
  //   스텁을 불러 R3b 가 «run-custom 2회»(첫째가 Stop · 또는 둘째가 늦은 것)로 빨갰다(run 48133394183 · 48791558766). 맥에서 뒤 작업 기동을
  //   3초 늦추는 주입으로 같은 오염을 재현했다(그땐 R9 · R14 · R16 · R18a 가 빨갰다 — 늦은 작업이 어느 행에 닿느냐의 차이).
  eq("R2b[E9] 앞 행들의 뒤 작업이 끝나 번호표·자물쇠가 남지 않는다(상한 30초 — 그 뒤에 스텁을 심는다)", waitBgIdle(30000), []);
  mkdirSync(HOOKS, { recursive: true });
  for (const f of RUNNERS) stub(f);

  // [A3] Shell → Bash · 같은 입력 · 러너 argv/env 계약.
  {
    resetCaps();
    const r = runAdapter("preToolUse", { ...BASE, tool_name: "Shell", tool_input: { command: "ls -la", cwd: "/ws" }, tool_use_id: "t1" });
    eq("R3a[A3] 결정 없음 → {}", outOf(r), {});
    const c = capOf("run-custom.mjs");
    eq("R3b[A3] run-custom 1회 · argv(이벤트+하네스)", [c.length, c[0]?.argv], [1, ["PreToolUse", "--harness", "cursor"]]);
    const s = sentOf("run-custom.mjs");
    eq("R3c[A3] claude 형 이름·같은 입력·원래 이름 보존", [s.hook_event_name, s.tool_name, s.tool_input, s.cursor_tool_name, s.tool_use_id],
      ["PreToolUse", "Bash", { command: "ls -la", cwd: "/ws" }, "Shell", "t1"]);
    eq("R3e[A3] LIVELY_HARNESS stamp(가드 통과 계약)", c[0]?.harness, "cursor");
  }
  // [A4] Write → Write(입력 그대로) · [A5] 모르는 툴은 이름 그대로.
  {
    resetCaps();
    runAdapter("preToolUse", { ...BASE, tool_name: "Write", tool_input: { file_path: "/ws/a.test.ts", content: "x" } });
    eq("R4[A4] Write 그대로", [sentOf("run-custom.mjs").tool_name, sentOf("run-custom.mjs").tool_input], ["Write", { file_path: "/ws/a.test.ts", content: "x" }]);
    resetCaps();
    runAdapter("preToolUse", { ...BASE, tool_name: "Delete", tool_input: { file_path: "/ws/x" } });
    eq("R5[A5] 모르는 툴은 그대로", sentOf("run-custom.mjs").tool_name, "Delete");
  }
  // [A6] deny → permission:deny + 사유. [A7] allow·ask 는 싣지 않는다. [A8] 러너 비JSON → 막지 않는다.
  {
    stub("run-custom.mjs", JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "정책상 금지" } }));
    const r = runAdapter("preToolUse", { ...BASE, tool_name: "Shell", tool_input: { command: "rm -rf /" } });
    const o = outOf(r);
    o.permission === "deny" && /정책상 금지/.test(o.user_message || "") && /정책상 금지/.test(o.agent_message || "")
      ? ok("R6[A6] org deny → permission:deny + 사유") : bad("R6[A6] org deny → permission:deny + 사유", JSON.stringify(o));
    isOneObject(r) ? ok("R6b[A6] deny 도 JSON 정확히 한 줄") : bad("R6b[A6] deny 도 JSON 정확히 한 줄", r.stdout);
    for (const d of ["allow", "ask"]) {
      stub("run-custom.mjs", JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: d } }));
      eq(`R7[A7] org ${d} → permission 없음`, "permission" in outOf(runAdapter("preToolUse", { ...BASE, tool_name: "Shell", tool_input: {} })), false);
    }
    stub("run-custom.mjs", "garbage not json");
    const g = runAdapter("preToolUse", { ...BASE, tool_name: "Shell", tool_input: {} });
    eq("R8[A8] 러너 비JSON → 유효 {}", [isOneObject(g), outOf(g)], [true, {}]);
    stub("run-custom.mjs");
  }
  // [A9] preToolUse 의 MCP 는 org 훅을 안 돌린다(서버를 모르는 자리).
  {
    resetCaps();
    const r = runAdapter("preToolUse", { ...BASE, tool_name: "MCP:knowledge_save", tool_input: { name: "x" }, tool_use_id: "m0" });
    eq("R9[A9] MCP preToolUse → {} · org 훅 0회", [outOf(r), capOf("run-custom.mjs").length], [{}, 0]);
  }
  // [A10][A11] beforeMCPExecution — 서버 정규화 · 문자열 입력 해석 · deny 전파(컨텍스트 없음).
  {
    resetCaps();
    runAdapter("beforeMCPExecution", { ...BASE, tool_name: "knowledge_save", tool_input: JSON.stringify({ name: "k" }), mcp_server_name: "lively", command: "lively mcp", tool_use_id: "m1" });
    const s = sentOf("run-custom.mjs");
    eq("R10[A10] mcp__<server>__<tool> · 객체 입력", [s.hook_event_name, s.tool_name, s.tool_input], ["PreToolUse", "mcp__lively__knowledge_save", { name: "k" }]);
    stub("run-custom.mjs", JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "쓰기 금지", additionalContext: "ctx" } }));
    const o = outOf(runAdapter("beforeMCPExecution", { ...BASE, tool_name: "knowledge_save", tool_input: "{}", mcp_server_name: "lively", tool_use_id: "m2" }));
    eq("R11[A11] deny 전파 · additional_context 없음", [o.permission, /쓰기 금지/.test(o.user_message || ""), "additional_context" in o], ["deny", true, false]);
    stub("run-custom.mjs");
  }
  // [A12] 서버 이름 없음 → org 훅 안 돌림.
  {
    resetCaps();
    const r = runAdapter("beforeMCPExecution", { ...BASE, tool_name: "x", tool_input: "{}", tool_use_id: "m3" });
    eq("R12[A12] 서버 없음 → {} · org 훅 0회", [outOf(r), capOf("run-custom.mjs").length], [{}, 0]);
  }
  // [A13] 같은 tool_use_id 의 postToolUse 는 서버를 이어받는다 · lively 면 work-flag 1회.
  {
    resetCaps();
    runAdapter("beforeMCPExecution", { ...BASE, tool_name: "knowledge_save", tool_input: "{}", mcp_server_name: "lively", tool_use_id: "m4" });
    resetCaps();
    runAdapter("postToolUse", { ...BASE, tool_name: "MCP:knowledge_save", tool_input: { name: "k" }, tool_output: JSON.stringify({ ok: true }), tool_use_id: "m4" });
    eq("R13a[A13] org PostToolUse 가 서버 정규화 이름", sentOf("run-custom.mjs").tool_name, "mcp__lively__knowledge_save");
    eq("R13b[A13] lively → work-flag 1회", capOf("work-flag.mjs").length, 1);
    // 같은 id 로 다시 오면 메모는 이미 걷혔다 — 두 번째는 서버를 모른다(메모가 영원히 쌓이지 않는다).
    resetCaps();
    runAdapter("postToolUse", { ...BASE, tool_name: "MCP:knowledge_save", tool_input: {}, tool_use_id: "m4" });
    eq("R13c[A13] 메모는 한 번 쓰고 걷힌다", capOf("run-custom.mjs").length, 0);
  }
  // [A14] 앞선 beforeMCPExecution 없음 → 서버 모름 → 추측하지 않는다.
  {
    resetCaps();
    const r = runAdapter("postToolUse", { ...BASE, tool_name: "MCP:knowledge_save", tool_input: {}, tool_use_id: "never-seen" });
    eq("R14[A14] 서버 모름 → {} · org 훅·work-flag 0회", [outOf(r), capOf("run-custom.mjs").length, capOf("work-flag.mjs").length], [{}, 0, 0]);
  }
  // [A15] 남의 서버 → work-flag 0회(동명 툴 오탐 방지) · org 훅은 1회.
  {
    resetCaps();
    runAdapter("beforeMCPExecution", { ...BASE, tool_name: "knowledge_save", tool_input: "{}", mcp_server_name: "notion", tool_use_id: "m5" });
    resetCaps();
    runAdapter("postToolUse", { ...BASE, tool_name: "MCP:knowledge_save", tool_input: {}, tool_use_id: "m5" });
    eq("R15[A15] 남의 서버 → org 1회 · work-flag 0회", [sentOf("run-custom.mjs").tool_name, capOf("work-flag.mjs").length], ["mcp__notion__knowledge_save", 0]);
  }
  // [A16] tool_output(JSON 문자열) → tool_response 객체. [A17] Read 는 work-flag 범위 밖. [A18] Write·Shell 은 안.
  {
    resetCaps();
    runAdapter("postToolUse", { ...BASE, tool_name: "Shell", tool_input: { command: "ls" }, tool_output: JSON.stringify({ output: "a", exitCode: 0 }), tool_use_id: "s1" });
    eq("R16[A16] tool_response 가 풀린 객체", sentOf("run-custom.mjs").tool_response, { output: "a", exitCode: 0 });
    eq("R18a[A18] Shell → work-flag 1회", capOf("work-flag.mjs").length, 1);
    resetCaps();
    runAdapter("postToolUse", { ...BASE, tool_name: "Read", tool_input: { file_path: "/x" }, tool_output: "{}" });
    eq("R17[A17] Read → org 1회 · work-flag 0회", [capOf("run-custom.mjs").length, capOf("work-flag.mjs").length], [1, 0]);
    resetCaps();
    runAdapter("postToolUse", { ...BASE, tool_name: "Write", tool_input: { file_path: "/x", content: "y" }, tool_output: "{}" });
    eq("R18b[A18] Write → work-flag 1회", capOf("work-flag.mjs").length, 1);
  }
  // [A19] sessionStart — 셋의 컨텍스트가 봉투를 벗고 한데 실린다 · [A20] 아무도 안 내면 {}.
  {
    resetCaps();
    stub("session-preload.mjs", envelope("SessionStart", "ORG-CONTEXT"));
    stub("run-custom.mjs", envelope("SessionStart", "HOOK-CONTEXT"));
    stub("work-flag.mjs", envelope("SessionStart", "RESUME-CONTEXT"));
    const o = outOf(runAdapter("sessionStart", { ...BASE, is_background_agent: false, composer_mode: "agent" }));
    const t = String(o.additional_context || "");
    eq("R19a[A19] 셋 다 실림 · 봉투 없음", [t.includes("ORG-CONTEXT"), t.includes("HOOK-CONTEXT"), t.includes("RESUME-CONTEXT"), t.includes("hookSpecificOutput")], [true, true, true, false]);
    eq("R19b[A19] 부수효과 4종 각 1회", ["session-preload.mjs", "sync-harness-assets.mjs", "run-custom.mjs", "work-flag.mjs"].map((f) => capOf(f).length), [1, 1, 1, 1]);
    eq("R19c[A19] preload argv", capOf("session-preload.mjs")[0]?.argv, ["--harness", "cursor"]);
    for (const f of ["session-preload.mjs", "run-custom.mjs", "work-flag.mjs"]) stub(f);
    eq("R20[A20] 컨텍스트 없음 → {}", outOf(runAdapter("sessionStart", { ...BASE })), {});
  }
  // [E11] 맥락 상한 — postToolUse(Cursor 가 맥락을 받는 턴 중 자리) 1만 자 이상이면 잘라서 < 10000. 경계: 9500자는 그대로.
  {
    stub("run-custom.mjs", envelope("PostToolUse", "가".repeat(12000)));
    const o = outOf(runAdapter("postToolUse", { ...BASE, tool_name: "Read", tool_input: { file_path: "/x" }, tool_output: "{}" }));
    eq("R21[E11] postToolUse 길이 < 10000", typeof o.additional_context === "string" && o.additional_context.length < 10000 && o.additional_context.length > 9000, true);
    const exact = "나".repeat(9500);
    stub("run-custom.mjs", envelope("PostToolUse", exact));
    eq("R22[E11] 상한 이하 원문 그대로", outOf(runAdapter("postToolUse", { ...BASE, tool_name: "Read", tool_input: { file_path: "/x" }, tool_output: "{}" })).additional_context, exact);
    stub("run-custom.mjs");
  }
  // [E1][E2] beforeSubmitPrompt(#5675) — 맥락 훅만 기다려 additional_context 로 싣고(Cursor 는 <system_reminder> 로 감싸 모델에만
  //  보낸다), 동기화 훅(pull·push)과 work-flag 는 응답 뒤에 띄운다. 옛 앱(2.x — 맥락을 버림)은 종전처럼 전부 뒤에서.
  {
    resetCaps();
    stub("run-custom.mjs", envelope("UserPromptSubmit", "CTX-" + "다".repeat(500)));
    const release = join(SB, `release.${BASE.session_id}`);
    heldStub("work-flag.mjs", 4000);
    const r = runAdapter("beforeSubmitPrompt", { ...BASE, prompt: "한 줄 질문" });
    eq("R40[E1] 응답 continue:true + 맥락 · 유효 JSON 한 줄", [isOneObject(r), outOf(r)], [true, { continue: true, additional_context: "CTX-" + "다".repeat(500) }]);
    eq("R40b[E1] work-flag가 끝나기 전에 응답한다", capOf("work-flag.mjs").length, 0);
    writeFileSync(release, "");
    eq("R40c[E1] run-custom 2회(앞: 맥락 몫 · 뒤: 동기화 몫) · work-flag 1회", [waitCap("run-custom.mjs", 2), waitCap("work-flag.mjs", 1)], [2, 1]);
    const [front, back] = capOf("run-custom.mjs");
    eq("R40d[E1] 앞 몫 = 동기화 훅 제외 · 예산 4초 · 늦은 맥락 허용(only 없음)", [front?.skip, front?.only, front?.budget], ["project-pull-turn,project-push-turn", "", "4000"]);
    eq("R40e[E1] 뒤 몫 = 동기화 훅만", [back?.only, back?.skip], ["project-pull-turn,project-push-turn", ""]);
    const s0 = sentOf("run-custom.mjs");
    eq("R40f[E1] 러너 argv·페이로드(prompt·session)", [front?.argv, s0.hook_event_name, s0.prompt, s0.session_id, front?.harness],
      [["UserPromptSubmit", "--harness", "cursor"], "UserPromptSubmit", "한 줄 질문", "sess-1", "cursor"]);
    drainBg();
    eq("R40g[E9] 뒤 작업 입력파일이 남지 않는다", bgFiles(), []);
    stub("run-custom.mjs", envelope("UserPromptSubmit", "가".repeat(12000)));
    const o = outOf(runAdapter("beforeSubmitPrompt", { ...BASE, prompt: "q" }));
    eq("R41[E2] 큰 맥락은 상한(1만 자) 안으로", [o.continue, typeof o.additional_context === "string" && o.additional_context.length < 10000], [true, true]);
    waitCap("run-custom.mjs", 4); waitCap("work-flag.mjs", 2);
    resetCaps();
    stub("run-custom.mjs");
    eq("R41b[E2] 맥락이 없으면 continue:true 만", outOf(runAdapter("beforeSubmitPrompt", { ...BASE, prompt: "q" })), { continue: true });
    waitCap("run-custom.mjs", 2); waitCap("work-flag.mjs", 1);
    // 옛 앱(2.6.13 — additional_context 를 버림): 기다리지 않고, 조직 훅 전부를 뒤에서 한 번.
    resetCaps();
    rmSync(release);
    heldStub("run-custom.mjs", 4000, envelope("UserPromptSubmit", "CTX"));
    const r2 = runAdapter("beforeSubmitPrompt", { ...BASE, prompt: "q" }, { CURSOR_VERSION: "2.6.13" });
    eq("R41c[E2] 옛 앱 → continue:true 만", outOf(r2), { continue: true });
    eq("R41d[E2] 옛 앱은 러너가 끝나기 전에 응답한다", capOf("run-custom.mjs").length, 0);
    writeFileSync(release, "");
    eq("R41e[E2] 옛 앱 — run-custom 1회(뒤에서, 훅 전부)", [waitCap("run-custom.mjs", 1), capOf("run-custom.mjs")[0]?.only, capOf("run-custom.mjs")[0]?.skip], [1, "", ""]);
    waitCap("work-flag.mjs", 1);
    rmSync(release);
    stub("run-custom.mjs"); stub("work-flag.mjs");
  }
  // [E3][E4][E5] stop — 기록 게이트는 기다리되 block 을 followup_message 로 내지 않는다(#5922 — Cursor 는 그것을 사용자 말풍선으로
  //  자동 제출해 대화에 끼어든다). 넛지는 다음 질문에 숨겨 실을 CARRY 파일로 남긴다(행은 cursor-adapter-record-remind.test.mjs).
  //  조직 Stop 훅·work-flag 는 뒤에서 각 1회(게이트를 기다리는 동안 그것들까지 기다리지 않는다). 중단·오류 턴은 게이트 0회.
  {
    resetCaps();
    stub("stop-writeback-gate.mjs", JSON.stringify({ decision: "block", reason: "기록을 남기세요" }));
    eq("R23[E3] completed + 게이트 block → {}(followup 없음) · 넛지는 CARRY 로",
      [outOf(runAdapter("stop", { ...BASE, status: "completed", loop_count: 0 })), (() => { try { return readFileSync(join(TMP, "lively-hooks", "sess-1.cursor-carry"), "utf8"); } catch { return null; } })()],
      [{}, "기록을 남기세요"]);
    eq("R23b[E3] org·work-flag 각 1회(뒤에서)", [waitCap("run-custom.mjs", 1), waitCap("work-flag.mjs", 1)], [1, 1]);
    eq("R23c[E3] 게이트 1회 · 페이로드 Stop·stop_hook_active:false · harness=cursor",
      [capOf("stop-writeback-gate.mjs").length, sentOf("stop-writeback-gate.mjs").hook_event_name, sentOf("stop-writeback-gate.mjs").stop_hook_active, capOf("stop-writeback-gate.mjs")[0]?.harness],
      [1, "Stop", false, "cursor"]);
    eq("R23d[E3] org Stop 페이로드 stop_hook_active:false", sentOf("run-custom.mjs").stop_hook_active, false);
    resetCaps();
    stub("stop-writeback-gate.mjs", "");
    eq("R23e[E3] 게이트 통과(출력 없음) → {}", outOf(runAdapter("stop", { ...BASE, status: "completed", loop_count: 0 })), {});
    waitCap("run-custom.mjs", 1); waitCap("work-flag.mjs", 1);
    resetCaps();
    stub("stop-writeback-gate.mjs", JSON.stringify({ decision: "block", reason: "기록을 남기세요" }));
    eq("R24a[E4] aborted → {}", outOf(runAdapter("stop", { ...BASE, status: "aborted", loop_count: 0 })), {});
    eq("R24b[E4] 게이트 0회 · org·work-flag 1회", [waitCap("run-custom.mjs", 1), waitCap("work-flag.mjs", 1), capOf("stop-writeback-gate.mjs").length], [1, 1, 0]);
    resetCaps();
    runAdapter("stop", { ...BASE, status: "completed", loop_count: 1 });
    waitCap("run-custom.mjs", 1);
    eq("R25[E5] loop_count 1 → 게이트·org 페이로드 stop_hook_active:true", [sentOf("stop-writeback-gate.mjs").stop_hook_active, sentOf("run-custom.mjs").stop_hook_active], [true, true]);
    waitCap("work-flag.mjs", 1);
    stub("stop-writeback-gate.mjs");
    rmSync(join(TMP, "lively-hooks", "sess-1.cursor-carry"), { force: true });   // 다음 행의 beforeSubmitPrompt 맥락에 새지 않게
  }
  // [E6] 출력이 안 쓰이는 이벤트 — 즉시 {} · 러너는 뒤에서 각 1회.
  //  세 이벤트를 **다른 세션**으로 먼저 다 보내고 뒤 작업을 한꺼번에 기다린다(뒤 작업은 세션마다 차례로 돈다 — R45).
  //  러너는 붙잡힌 스텁(상한 4초)이고, 시험은 어댑터가 답한 **뒤에** 그 세션의 문을 연다 — 어댑터가 러너를 기다리는 판이면 응답이
  //   상한만큼(러너 둘이면 8초) 늦어 R42 의 «즉시» 가 빨갛다.
  //  ⚠ 종전엔 러너를 3초씩 재웠다: 윈도우 CI 에서 스텁 node 기동이 2초를 넘으면 work-flag(제품 타임박스 T.workFlag 5초)가 기록 전에
  //   잘려 R42b 가 «sessionEnd work-flag 0회» 로 빨갰다(run 48832740448 — got [1,0,"SessionEnd"], 그 파일 60초). 문은 응답 직후 열리므로
  //   이제 러너는 기동 시간만 쓴다(종전 3초+3초 기다림도 사라졌다 — 맥 실측 이 블록 6.3~6.7초 → 0.3~0.4초 · 리눅스 CI 파일 예산 45초).
  {
    resetCaps();
    heldStub("run-custom.mjs", 4000); heldStub("work-flag.mjs", 4000);
    const evs = [["sessionEnd", "SessionEnd"], ["subagentStop", "SubagentStop"], ["preCompact", "PreCompact"]];
    const sidOf = (ev) => `e6-${ev}`;
    for (const [ev] of evs) {
      const t0 = Date.now();
      const r = runAdapter(ev, { ...BASE, conversation_id: sidOf(ev), session_id: sidOf(ev) });
      const took = Date.now() - t0;
      writeFileSync(join(SB, `release.${sidOf(ev)}`), "");
      eq(`R42[E6] ${ev} → {} · ${took < 2500 ? "즉시" : took + "ms"}`, [outOf(r), took < 2500], [{}, true]);
    }
    waitCap("run-custom.mjs", evs.length, 20000); waitCap("work-flag.mjs", evs.length, 20000);
    const of = (name, ev) => capOf(name).filter((c) => { try { return JSON.parse(c.stdin).session_id === sidOf(ev); } catch { return false; } });
    for (const [ev, claudeEv] of evs)
      eq(`R42b[E6] ${ev} 러너 각 1회 · 이벤트 ${claudeEv}`, [of("run-custom.mjs", ev).length, of("work-flag.mjs", ev).length, of("run-custom.mjs", ev)[0]?.argv?.[0]], [1, 1, claudeEv]);
    stub("run-custom.mjs"); stub("work-flag.mjs");
  }
  // [E12] 세션별 차례 — 짧은 턴: beforeSubmitPrompt 의 뒤 작업이 늦게 떠도(기동 1초) 바로 뒤 stop 의 보고가 먼저 도착하지 않는다.
  //  (차례가 없으면 stop 의 «쉼» 이 먼저 기록되고 «작업 중» 이 뒤늦게 덮는다.) 다른 세션은 서로 기다리지 않는다.
  //  기동 지연 주입: CI 에서 부하로 앞 뒤 작업의 node 기동이 늦어 stop 의 뒤 작업이 자물쇠를 먼저 잡았다(run 48999455013 · 48939321000
  //   — 자연스러운 앞섬은 0.1~0.4초뿐). 차례가 «자물쇠에 먼저 닿은 쪽» 이면 이 행이 매번 빨갛다.
  //  미끼 번호표 둘 — 같은 세션의 죽은 번호표(1분 묵음)는 넘고, 다른 세션의 번호표는 기다리지 않는다(못 하면 상한 25초를 기다려 빨갛다).
  //  ⚠ 시간 여유에 기대지 않는다: 앞 턴(beforeSubmitPrompt)의 뒤 작업은 동기화 몫(run-custom · LIVELY_HOOK_ONLY)에서 시험이 문 파일로
  //   풀어 줄 때까지 붙잡힌다(그 세션의 줄을 쥔 채로). 종전엔 앞 턴의 work-flag 를 2초(→ 0.8초) 늦춰 두고 그 안에 stop 이 돌아오기를
  //   바랐다 — 부하로 stop 응답이 그보다 늦으면 R23a 가 «got 1·2» 였다(run 49011130054 · stop 게이트를 2.5초 늦추는 주입으로 재현).
  {
    resetCaps();
    const release = (sid) => writeFileSync(join(SB, `release.${sid}`), "");
    writeFileSync(join(HOOKS, "run-custom.mjs"), `#!/usr/bin/env node
import { appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";
let stdin = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => { stdin += c; });
process.stdin.on("end", () => {
  let sid = ""; try { sid = String(JSON.parse(stdin).session_id || ""); } catch { /* */ }
  const held = process.argv[2] === "UserPromptSubmit" && !!process.env.LIVELY_HOOK_ONLY;   // 미룬 beforeSubmitPrompt 의 동기화 몫
  const until = Date.now() + 12000;   // 러너 상한(15초) 안 — 시험이 넘어져도 영영 붙잡지 않는다
  const go = () => {
    if (held && !existsSync(join(${JSON.stringify(SB)}, "release." + sid)) && Date.now() < until) return void setTimeout(go, 20);
    appendFileSync(${JSON.stringify(join(CAP, "run-custom.mjs.log"))}, JSON.stringify({ argv: process.argv.slice(2), stdin, harness: process.env.LIVELY_HARNESS || "", only: process.env.LIVELY_HOOK_ONLY || "", skip: process.env.LIVELY_HOOK_SKIP || "", budget: process.env.LIVELY_HOOK_EVENT_BUDGET_MS || "" }) + "\\n");
    process.exit(0);
  };
  go();
});
`);
    const evOf = (c) => { try { return JSON.parse(c.stdin); } catch { return {}; } };
    const BG = join(SB, ".lively", "cursor-bg");
    const ticket = (ago, key) => join(BG, `job.${String(Date.now() - ago).padStart(13, "0")}.1.decoy.${key}.json`);
    const decoys = [ticket(60000, "sess-1"), ticket(1000, "sess-other")];
    mkdirSync(BG, { recursive: true });
    for (const d of decoys) writeFileSync(d, "{}");
    utimesSync(decoys[0], new Date(Date.now() - 60000), new Date(Date.now() - 60000));
    const lateD1 = `if(process.argv.includes("--deferred")&&process.argv.includes("beforeSubmitPrompt"))Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,1000)`;
    runAdapter("beforeSubmitPrompt", { ...BASE, prompt: "q" }, { NODE_OPTIONS: `${process.env.NODE_OPTIONS || ""} --import=data:text/javascript,${encodeURIComponent(lateD1)}`.trim() });
    runAdapter("stop", { ...BASE, status: "completed", loop_count: 0 });
    // [E3] stop 은 게이트만 기다린다 — 자기 work-flag·조직 Stop 훅은 앞 턴의 뒤 작업(문 파일로 붙잡힘) 뒤에 돌므로, 응답 시점엔 0건이어야 한다.
    const stopWork = () => [...capOf("work-flag.mjs"), ...capOf("run-custom.mjs")].filter((c) => evOf(c).hook_event_name === "Stop").length;
    eq("R23a[E3] stop 응답은 뒤 작업(work-flag·조직 Stop 훅)을 기다리지 않는다", stopWork(), 0);
    release("sess-1");
    waitCap("work-flag.mjs", 2);
    eq("R45[E12] 같은 세션 — 보고 순서 UserPromptSubmit → Stop", capOf("work-flag.mjs").map((c) => evOf(c).hook_event_name), ["UserPromptSubmit", "Stop"]);
    // run-custom 3회 = beforeSubmitPrompt 의 맥락 몫(기다림)·동기화 몫(뒤) + stop 의 조직 훅(뒤). 다 끝날 때까지 기다려야 다음 블록에 새지 않는다.
    waitCap("run-custom.mjs", 3);
    for (const d of decoys) rmSync(d, { force: true });
    //  다른 세션 — A 의 뒤 작업을 붙잡아 둔 채로 B 의 뒤 작업(work-flag · 조직 Stop 훅)이 끝나는지 본다(A 를 기다리면 10초 안에 안 끝난다).
    resetCaps();
    runAdapter("beforeSubmitPrompt", { ...BASE, session_id: "sess-A", prompt: "q" });
    runAdapter("stop", { ...BASE, session_id: "sess-B", status: "completed", loop_count: 0 });
    const bDone = () => ["work-flag.mjs", "run-custom.mjs"].map((n) => capOf(n).filter((c) => evOf(c).session_id === "sess-B" && evOf(c).hook_event_name === "Stop").length);
    for (const end = Date.now() + 10000; bDone().some((n) => n < 1) && Date.now() < end;) sleepMs(50);
    eq("R45b[E12] 다른 세션은 기다리지 않는다(A 의 뒤 작업이 붙잡혀 있어도 B 의 work-flag·조직 Stop 훅이 끝난다)",
      [...bDone(), capOf("run-custom.mjs").filter((c) => c.only && evOf(c).session_id === "sess-A").length], [1, 1, 0]);
    release("sess-A");
    waitCap("run-custom.mjs", 3); waitCap("work-flag.mjs", 2);
    stub("run-custom.mjs");
  }
  // [E7] 뒤 작업을 못 띄워도(외부 실행 금지) 유효 JSON 한 줄 · 입력파일 누수 없음.
  {
    resetCaps();
    const r = runAdapter("beforeSubmitPrompt", { ...BASE, prompt: "q" }, { LIVELY_HOST_EFFECTS: "deny", LIVELY_HOST_EFFECTS_TEST_MODE: "" });
    eq("R43[E7] spawn 금지 → continue:true 한 줄 · 입력파일 0", [isOneObject(r), outOf(r), bgFiles()], [true, { continue: true }, []]);
    sleepMs(300);
    eq("R43b[E7] 러너 0회", capOf("run-custom.mjs").length, 0);
  }
  // [E8] 뒤 작업 입력파일이 없음 → 조용히 끝남(stdout 빈 · exit 0 · 러너 0회).
  {
    resetCaps();
    const r = spawnSync(process.execPath, [ADAPTER, "--deferred", "stop", join(TMP, "nope.json")], { encoding: "utf8", timeout: 10000,
      env: { ...process.env, ...offlineLivelyEnv(), LIVELY_HOME: SB, TMPDIR: TMP } });
    eq("R44[E8] 입력 없음 → exit 0 · stdout 빈 · 러너 0회", [r.status, r.stdout, capOf("run-custom.mjs").length], [0, "", 0]);
  }
  // [E10] 자물쇠 자리(~/.lively/cursor-bg)가 사라졌다(지운 홈 · 걷힌 샌드박스) → 기다리지 않고 돌고 끝난다. 종전엔 자물쇠 만들기가
  //  ENOENT 로 실패할 때마다 곧바로 다시 해 CPU 하나를 끝없이 썼다(이 시험이 샌드박스를 지운 뒤 남은 뒤 작업이 몇 시간씩 돌았다).
  //  러너는 띄우지 않는다(외부 실행 금지 — R43 과 같다) — 도는 자리는 러너 앞의 자물쇠이고, 러너 두 번이면 이 행이 0.4~1초 든다.
  {
    const f = join(TMP, "job.orphan.json");
    writeFileSync(f, JSON.stringify({ input: { ...BASE, session_id: "gone-1", status: "aborted" }, sessionDir: "", opts: {} }));
    const r = spawnSync(process.execPath, [ADAPTER, "--deferred", "stop", f], { encoding: "utf8", timeout: 8000, killSignal: "SIGKILL",
      env: { ...process.env, ...offlineLivelyEnv(), LIVELY_HOST_EFFECTS: "deny", LIVELY_HOST_EFFECTS_TEST_MODE: "", LIVELY_HOME: join(SB, "no-home"), TMPDIR: TMP } });
    eq("R46[E10] 자물쇠 자리가 없으면 영영 돌지 않고 끝난다", [r.status, r.error?.code || ""], [0, ""]);
  }
  // [E11 · #6174] 묵은 자물쇠를 **걷을 수 없다**(자물쇠 자리에 디렉터리 — 권한이 없거나 디스크가 읽기 전용이 된 것과 같은 꼴: 만들기는
  //  EEXIST · 걷기는 매번 실패). 같은 잠금을 다시 열기 전에 실제 대기가 끝났는지 자식 안에서 세 번 확인한다.
  //  윈도우에서 실패할 수 있는 외부 CPU 측정(#6310) 없이, 바로 재시도하는 회귀도 잡는다.
  {
    const home = join(SB, "stuck-home");
    const lock = join(home, ".lively", "cursor-bg", "lock.stuck-1");
    mkdirSync(lock, { recursive: true });
    const old = new Date(Date.now() - 3600_000);
    utimesSync(lock, old, old);
    const f = join(TMP, "job.stuck.json");
    writeFileSync(f, JSON.stringify({ input: { ...BASE, session_id: "stuck-1", status: "aborted" }, sessionDir: "", opts: {} }));
    const probe = join(TMP, "lock-retry.cjs");
    writeFileSync(probe, `
const fs = require("node:fs");
const { syncBuiltinESMExports } = require("node:module");
const writeFile = fs.writeFileSync;
const wait = Atomics.wait;
let attempts = 0;
const waits = [];
fs.writeFileSync = function (file, ...args) {
  if (file === ${JSON.stringify(lock)} && ++attempts === 4) {
    fs.writeSync(1, JSON.stringify(waits) + "\\n");
    process.exit(0);
  }
  return writeFile.call(this, file, ...args);
};
Atomics.wait = function (array, index, value, ms) {
  const result = wait(array, index, value, ms);
  if (attempts > 0) waits.push([attempts, ms, result]);
  return result;
};
syncBuiltinESMExports();
`);
    const r = spawnSync(process.execPath, ["--require", probe, ADAPTER, "--deferred", "stop", f], {
      encoding: "utf8", timeout: 8000, killSignal: "SIGKILL",
      env: { ...process.env, ...offlineLivelyEnv(), LIVELY_HOST_EFFECTS: "deny", LIVELY_HOST_EFFECTS_TEST_MODE: "", LIVELY_HOME: home, TMPDIR: TMP } });
    eq("R47[E11] 못 걷는 자물쇠 앞에서 세 번 연속 기다린 뒤 다시 시도한다",
      [r.status, r.error?.code ?? "", outOf(r)], [0, "", [[1, 100, "timed-out"], [2, 100, "timed-out"], [3, 100, "timed-out"]]]);
  }
  // [E12 · #6174] 묵은 자물쇠(파일)는 걷고 곧바로 돈다 — 위 고침이 «걷은 뒤 곧바로 다시» 를 깨지 않았다. 자물쇠는 남지 않는다.
  {
    const home = join(SB, "stale-home");
    const bg = join(home, ".lively", "cursor-bg");
    mkdirSync(bg, { recursive: true });
    writeFileSync(join(bg, "lock.stale-1"), "99999");
    const old = new Date(Date.now() - 3600_000);
    utimesSync(join(bg, "lock.stale-1"), old, old);
    const f = join(TMP, "job.stale.json");
    writeFileSync(f, JSON.stringify({ input: { ...BASE, session_id: "stale-1", status: "aborted" }, sessionDir: "", opts: {} }));
    const r = spawnSync(process.execPath, [ADAPTER, "--deferred", "stop", f], { encoding: "utf8", timeout: 8000, killSignal: "SIGKILL",
      env: { ...process.env, ...offlineLivelyEnv(), LIVELY_HOST_EFFECTS: "deny", LIVELY_HOST_EFFECTS_TEST_MODE: "", LIVELY_HOME: home, TMPDIR: TMP } });
    eq("R48[E12] 묵은 자물쇠는 걷고 돌아 끝난다 · 자물쇠가 남지 않는다", [r.status, r.error?.code || "", existsSync(join(bg, "lock.stale-1"))], [0, "", false]);
  }
  // [A26] 페이로드 폴백 — session_id ?? conversation_id · cwd ?? workspace_roots[0] ?? CURSOR_PROJECT_DIR.
  {
    resetCaps();
    const { session_id: _s, ...noSid } = BASE;
    runAdapter("preToolUse", { ...noSid, tool_name: "Shell", tool_input: {} });
    eq("R26a[A26] session_id 없음 → conversation_id · cwd=workspace_roots[0]", [sentOf("run-custom.mjs").session_id, sentOf("run-custom.mjs").cwd], ["conv-1", "/ws"]);
    resetCaps();
    runAdapter("preToolUse", { ...BASE, workspace_roots: [], tool_name: "Shell", tool_input: { command: "x", cwd: "/ws/sub" }, cwd: "/ws/sub" });
    eq("R26b[A26] 페이로드 cwd 우선", sentOf("run-custom.mjs").cwd, "/ws/sub");
    resetCaps();
    runAdapter("preToolUse", { conversation_id: "c2", tool_name: "Shell", tool_input: {} });
    eq("R26c[A26] cwd 마지막 폴백 = CURSOR_PROJECT_DIR", sentOf("run-custom.mjs").cwd, "/ws-env");
  }
  // [A27] 모르는 이벤트 → {}.
  eq("R27[A27] 모르는 이벤트 → {}", outOf(runAdapter("afterAgentThought", { ...BASE })), {});

  // [A31] transcript_path 는 .jsonl 만 러너에 넘긴다(기록 수집 기본 켬 — 못 읽는 형식을 올리지 않게). .txt·확장자 없음은 "".
  {
    const sent = (tp) => { resetCaps(); runAdapter("stop", { ...BASE, status: "aborted", transcript_path: tp }); waitCap("run-custom.mjs", 1); waitCap("work-flag.mjs", 1); return sentOf("run-custom.mjs").transcript_path; };
    eq("R31[A31] .jsonl 은 그대로 · .txt·확장자 없음·null 은 빈 값", [sent("/t/c.jsonl"), sent("/t/c.txt"), sent("/t/c"), sent(null)], ["/t/c.jsonl", "", "", ""]);
  }

  // [A28] MCP 의 org ask → permission:ask(+사유). beforeMCPExecution 검증기는 ask 를 받는다(번들 실측) — preToolUse 는 R7 대로 안 싣는다.
  {
    stub("run-custom.mjs", JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: "외부 전송 확인" } }));
    const o = outOf(runAdapter("beforeMCPExecution", { ...BASE, tool_name: "slack_send_message", tool_input: "{}", mcp_server_name: "lively", tool_use_id: "m9" }));
    eq("R28[A28] MCP ask → permission:ask · 사유", [o.permission, /외부 전송 확인/.test(o.user_message || ""), /외부 전송 확인/.test(o.agent_message || "")], ["ask", true, true]);
    stub("run-custom.mjs", JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow" } }));
    eq("R28b[A28] MCP allow → permission 없음(allow 는 승인을 못 건너뛴다)", "permission" in outOf(runAdapter("beforeMCPExecution", { ...BASE, tool_name: "x", tool_input: "{}", mcp_server_name: "lively", tool_use_id: "m10" })), false);
    stub("run-custom.mjs");
  }

  // [A29] 러너가 멈춰도(끝나지 않음) 타임박스 뒤 유효 JSON 한 줄 · exit 0 · 제때 끝난다. 타임박스는 시험 env 로 줄인다(제품 15초).
  {
    const hang = `setInterval(() => {}, 1000);\n`;
    for (const f of RUNNERS) writeFileSync(join(HOOKS, f), hang);
    const times = [];
    const results = CURSOR_HOOK_EVENTS.map(([e]) => {
      const t0 = Date.now();
      const r = runAdapter(e, { ...BASE, status: "completed", tool_name: "Shell", tool_input: {} }, { LIVELY_TEST_CURSOR_TIMEBOX_MS: "300" });
      times.push(Date.now() - t0);
      return [e, r];
    });
    eq("R29[A29] 러너 hang → 배선 이벤트 전부 유효 JSON 한 줄", results.filter(([, r]) => !isOneObject(r)).map(([e]) => e), []);
    eq("R29b[A29] hang 중 beforeSubmitPrompt 는 continue:true", outOf(results.find(([e]) => e === "beforeSubmitPrompt")[1]), { continue: true });
    //  «제때» 는 이벤트 하나씩 잰다 — 시험 타임박스(300ms)를 안 따르면 그 이벤트는 제품 타임박스(15초)까지 붙잡힌다.
    //   종전엔 전부의 합을 20초로 잘랐는데, node 를 이벤트마다 띄우는 비용이 느린 자리(중앙 박스 gVisor, 2코어)에선
    //   합만으로 20초를 넘겨 타임박스를 지켰는데도 빨갰다(#5029 실측 24.6초). 한 이벤트가 10초를 넘으면 그때가 결함이다.
    const slowest = Math.max(...times);
    slowest < 10000 ? ok(`R29c[A29] 타임박스대로 끝남(가장 느린 이벤트 ${slowest}ms · 합 ${times.reduce((a, b) => a + b, 0)}ms, 이벤트 ${results.length}개)`)
      : bad("R29c[A29] 타임박스대로 끝남", `가장 느린 이벤트 ${slowest}ms`);
    drainBg();   // 늦게 뜬 뒤 작업도 hang 스텁을 실행하고 끝난 뒤에 다음 행의 스텁을 심는다.
    for (const f of RUNNERS) stub(f);
  }

  // [A30] 64KB 를 넘는 sessionStart 맥락이 **온전히** 나간다(종전: 쓰자마자 exit → macOS 파이프에서 65,537바이트에서 잘린 JSON).
  //  스텁은 자기 쓰기가 끝난 뒤에 끝낸다(관측 장치가 먼저 자르면 이 행은 아무것도 못 본다).
  {
    const big = "가나다라마바사".repeat(30000);   // 21만 자 ≈ 63만 바이트
    writeFileSync(join(HOOKS, "session-preload.mjs"), `process.stdout.write(${JSON.stringify(envelope("SessionStart", big))} + "\\n", () => process.exit(0));\n`);
    const r = runAdapter("sessionStart", { ...BASE });
    const o = outOf(r);
    eq("R30[A30] 큰 맥락 — 유효 JSON 한 줄 · 본문 전부", [isOneObject(r), typeof o.additional_context === "string" && o.additional_context.includes(big), Buffer.byteLength(String(r.stdout)) > 600000], [true, true, true]);
    stub("session-preload.mjs");
  }

  // [E9] 응답과 뒤 작업의 종료는 다르다. 작업이 캡처를 쓸 수 있는 동안은 시험이 그 폴더를 지우면 안 된다.
  {
    eq("R49a[E9] 앞 행들의 뒤 작업이 끝난다", waitBgIdle(30000), []);
    resetCaps();
    const sid = "cleanup-wait";
    const sentinel = join(CAP, "pending-sentinel");
    heldStub("run-custom.mjs", 12000);
    runAdapter("stop", { ...BASE, session_id: sid, status: "aborted" });
    writeFileSync(sentinel, "pending");
    eq("R49b[E9] 실제 뒤 작업은 아직 캡처를 쓰지 않았다",
      [waitCap("work-flag.mjs", 1), bgBusy().length > 0, capOf("run-custom.mjs").length], [1, true, 0]);
    let refused = false;
    try { resetCaps(0); } catch (e) { if (e?.code) throw e; refused = true; }
    finally { writeFileSync(join(SB, `release.${sid}`), ""); }
    eq("R49c[E9] 뒤 작업이 남으면 정리하지 않고 실패한다", [refused, existsSync(sentinel)], [true, true]);
    resetCaps();
    eq("R49d[E9] 뒤 작업이 끝난 뒤 캡처를 비운다", [bgBusy(), readdirSync(CAP)], [[], []]);
  }
  // [E9] 제품은 잠금 자리가 사라져도 뒤 작업을 한다. 번호표와 잠금이 없어도 이 작업이 끝날 때까지 캡처를 보존한다.
  {
    const sid = "cleanup-without-lock";
    const lock = join(BG_DIR, `lock.${sid}`);
    const noLock = `
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
if (process.argv[2] === "--deferred") {
  const write = fs.writeFileSync;
  fs.writeFileSync = function (file, ...args) {
    if (file === ${JSON.stringify(lock)}) throw Object.assign(new Error("잠금 자리 없음"), { code: "ENOENT" });
    return write.call(this, file, ...args);
  };
  syncBuiltinESMExports();
}`;
    resetCaps();
    heldStub("run-custom.mjs", 12000);
    runAdapter("stop", { ...BASE, session_id: sid, status: "aborted" }, {
      NODE_OPTIONS: `${process.env.NODE_OPTIONS || ""} --import=data:text/javascript,${encodeURIComponent(noLock)}`.trim(),
    });
    const sentinel = join(CAP, "pending-sentinel");
    writeFileSync(sentinel, "pending");
    eq("R50a[E9] 번호표와 잠금 없이 실제 뒤 작업이 실행 중이다",
      [waitCap("work-flag.mjs", 1), readdirSync(BG_DIR).filter((f) => /^(job|lock)\./.test(f)), readdirSync(BG_PROCS).length, capOf("run-custom.mjs").length], [1, [], 1, 0]);
    let refused = false;
    try { resetCaps(0); } catch (e) { if (e?.code) throw e; refused = true; }
    finally { writeFileSync(join(SB, `release.${sid}`), ""); }
    eq("R50b[E9] 잠금 없는 뒤 작업도 정리 전에 기다린다", [refused, existsSync(sentinel)], [true, true]);
    resetCaps();
    eq("R50c[E9] 잠금 없는 작업의 종료 뒤 캡처를 비운다", [bgBusy(), readdirSync(CAP)], [[], []]);
  }
} finally {
  try {
    drainBg();
    rmSync(SB, { recursive: true, force: true });
  } catch (e) { bad("E9 시험 폴더 정리", e?.message || String(e)); }
}

console.log(`\n${fail ? "✗" : "✓"} cursor-adapter: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
