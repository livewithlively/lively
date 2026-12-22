#!/usr/bin/env node
// Cursor 기록 알림 — 끼어드는 메시지 대신 숨은 리마인더(#5922). 어댑터·게이트를 직접 실행한다(모델·계정 없이).
//  실행: node scripts/run-tests.mjs cursor-adapter-record-remind
//
//  왜 이 시험이 있나: Cursor 의 stop 은 넛지를 followup_message 로만 낼 수 있고, Cursor 는 그것을 사용자 말풍선으로 자동 제출한다
//   — 고객(커서 앱 사용자)이 그 끼어듦 때문에 훅을 지웠다(#5675 녹화). 그래서 넛지를 모델에만 가는 두 자리로 옮겼다:
//   ① 턴 도중(postToolUse additional_context) — 게이트 --peek 가 «넛지할 상황» 이면 «하던 일을 마치고 끝내기 전에 기록».
//   ② 다음 턴(beforeSubmitPrompt additional_context) — stop 의 게이트가 막은 넛지를 CARRY 로 넘겨 다음 질문에 싣는다.
//  행 이름의 [E#]·[G#] 는 사양 엣지 표의 행이다(stop 끼어듦 0 · 턴당 1회 · 세션당 2회 · CARRY 1회 · 기록했으면 버림 · 옛 앱 제외 ·
//   peek 는 .blocked 무관). 단언은 문구가 아니라 부작용으로 — 출력 JSON 의 맥락 유무 · 게이트 스텁 호출 argv/건수 · 플래그 파일.
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { spawnSync, execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { offlineLivelyEnv, sandboxEnv } from "../testlib/os-sandbox.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ADAPTER = join(HERE, "cursor-adapter.mjs");
const GATE = join(HERE, "stop-writeback-gate.mjs");
let pass = 0, fail = 0;
const ok = (n) => { pass++; console.log(`ok  ${n}`); };
const bad = (n, why) => { fail++; console.error(`FAIL ${n} — ${why}`); };
const eq = (n, got, want) => (JSON.stringify(got) === JSON.stringify(want) ? ok(n) : bad(n, `got ${JSON.stringify(got)} want ${JSON.stringify(want)}`));

const SB = mkdtempSync(join(tmpdir(), "cursor-remind-test-"));
const HOOKS = join(SB, ".lively", "hooks");
const CAP = join(SB, "captures");
const BG = join(SB, ".lively", "cursor-bg");
const HELD_RUNNER_RELEASE = join(SB, "held-runner.release");
const HELD_RUNNER_DONE = join(SB, "held-runner.done");
const TMP = join(SB, "tmp");
const FLAGS = join(TMP, "lively-hooks");
mkdirSync(HOOKS, { recursive: true }); mkdirSync(CAP, { recursive: true }); mkdirSync(FLAGS, { recursive: true });

// 스텁 — argv·stdin 을 캡처하고, 응답은 파일에서 읽는다(행마다 응답을 바꾸려고 스텁을 다시 쓰지 않게).
const outFile = (name) => join(SB, `${name}.out`);
const stub = (name) => writeFileSync(join(HOOKS, name), `#!/usr/bin/env node
import { appendFileSync, readFileSync, writeFileSync, existsSync } from "node:fs";
let stdin = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => { stdin += c; });
process.stdin.on("end", () => {
  ${name === "run-custom.mjs" ? `const hold = process.env.STUB_HOLD_RUNNER === "1";
  if (hold) {
    const until = Date.now() + 10000;
    while (!existsSync(${JSON.stringify(HELD_RUNNER_RELEASE)})) {
      if (Date.now() >= until) process.exit(1);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }` : ""}
  appendFileSync(${JSON.stringify(join(CAP, name + ".log"))}, JSON.stringify({ argv: process.argv.slice(2), stdin }) + "\\n");
  ${name === "run-custom.mjs" ? `if (hold) writeFileSync(${JSON.stringify(HELD_RUNNER_DONE)}, "");` : ""}
  ${name === "work-flag.mjs" ? `// 진짜 work-flag 처럼 편집 뒤 .worked 를 세운다 — STUB_NO_WORK=1 이면 안 세운다(범위 밖 세션 흉내).
  try { const sid = JSON.parse(stdin).session_id; if (sid && process.env.STUB_NO_WORK !== "1") writeFileSync(${JSON.stringify(FLAGS)} + "/" + sid + ".worked", ""); } catch {}` : ""}
  try { process.stdout.write(readFileSync(${JSON.stringify(outFile(name))}, "utf8")); } catch {}
  process.exit(0);
});
`);
for (const f of ["run-custom.mjs", "work-flag.mjs", "session-preload.mjs", "sync-harness-assets.mjs", "stop-writeback-gate.mjs"]) stub(f);
const says = (name, text) => writeFileSync(outFile(name), text);
const gateSays = (reason) => says("stop-writeback-gate.mjs", reason ? JSON.stringify({ decision: "block", reason }) + "\n" : "");
const orgSays = (ev, text) => says("run-custom.mjs", text ? JSON.stringify({ hookSpecificOutput: { hookEventName: ev, additionalContext: text } }) : "");

// 게이트 peek 상한 — 제품은 1초(T.peek)다. 이 시험은 게이트가 **답한 뒤** 의 자리·횟수를 재므로 시험에선 넉넉히 준다(제품 경로엔 없는 env).
//  ⚠ 왜: 윈도우 CI 병렬에서 스텁 게이트의 node 기동이 1초를 넘으면 답하기 전에 잘려 알림이 빠진다 — [E19] 가 got [false,true] 로 빨갰다
//   (run 47887454794). 맥에서 peek 게이트 기동을 1.3초 늦추는 주입으로 같은 꼴을 재현했다(E9 · E9b · E12 · E13 · E15b · E18 · E19 · E20 이
//   함께 빨갛다 — 잘린 게이트는 기록도 못 남겨 «안 물었다» 와 가를 수 없어 재시도로는 못 고친다).
const PEEK_MS = "10000";
const runAdapter = (event, payload, extraEnv = {}) => spawnSync(process.execPath, [ADAPTER, event], {
  input: JSON.stringify(payload), encoding: "utf8", timeout: 30000,
  env: { ...process.env, ...offlineLivelyEnv(), LIVELY_HOST_EFFECTS_TEST_MODE: "sandbox", LIVELY_HOME: SB, TMPDIR: TMP, TEMP: TMP, TMP,
    CURSOR_VERSION: "3.32.25", CURSOR_PROJECT_DIR: "/ws-env", CLAUDECODE: "", LIVELY_TEST_CURSOR_PEEK_MS: PEEK_MS, STUB_HOLD_RUNNER: "", ...extraEnv },
});
const lines = (r) => String(r.stdout || "").split("\n").filter((l) => l.trim());
const outOf = (r) => { const ls = lines(r); try { return ls.length === 1 ? JSON.parse(ls[0]) : { __lines: ls.length }; } catch { return { __invalid: ls[0] }; } };
const capOf = (name) => { try { return readFileSync(join(CAP, name + ".log"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const sleepMs = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
// 뒤 작업은 자물쇠(lock.*)를 잡은 뒤에 번호표(job.*)를 걷고, 훅 호출을 끝낸 뒤 자물쇠를 걷는다.
// 리눅스와 윈도우 CI에서 늦게 도는 훅이 captures를 비우는 중에 다시 쓰며 ENOTEMPTY가 났다.
const bgBusy = () => {
  try { return readdirSync(BG).filter((f) => /^(job|lock)\./.test(f)); }
  catch (e) { if (e?.code === "ENOENT") return []; throw e; }
};
const settle = (ms = 30000) => {
  const end = Date.now() + ms;
  let pending = bgBusy();
  while (pending.length) {
    const left = end - Date.now();
    if (left <= 0) throw new Error(`뒤 작업이 대기 상한 안에 끝나지 않았습니다 (${pending.join(", ")})`);
    sleepMs(Math.min(50, left));
    pending = bgBusy();
  }
};
const resetCaps = (ms) => {
  settle(ms);
  rmSync(CAP, { recursive: true, force: true });
  mkdirSync(CAP, { recursive: true });
};
const gateCalls = () => capOf("stop-writeback-gate.mjs");
const flag = (sid, name) => join(FLAGS, `${sid}.${name}`);
const ctxOf = (r) => String(outOf(r).additional_context || "");
// 동시에 N 개 — 병렬 툴콜의 postToolUse 훅들(턴당 1회는 O_EXCL 점유 하나가 지킨다).
const runAdapterAsync = (event, payload) => new Promise((resolve) => {
  const c = spawn(process.execPath, [ADAPTER, event], { env: { ...process.env, ...offlineLivelyEnv(), LIVELY_HOST_EFFECTS_TEST_MODE: "sandbox", LIVELY_HOME: SB, TMPDIR: TMP, TEMP: TMP, TMP,
    CURSOR_VERSION: "3.32.25", CURSOR_PROJECT_DIR: "/ws-env", CLAUDECODE: "", LIVELY_TEST_CURSOR_PEEK_MS: PEEK_MS, STUB_HOLD_RUNNER: "" } });
  let stdout = ""; c.stdout.on("data", (d) => { stdout += d; }); c.on("close", () => resolve({ stdout }));
  c.stdin.end(JSON.stringify(payload));
});
const base = (sid) => ({ conversation_id: sid, generation_id: "g", model: "m", workspace_roots: ["/ws"], session_id: sid });
const edit = (sid) => runAdapter("postToolUse", { ...base(sid), tool_name: "Write", tool_input: { file_path: "/ws/a.py", content: "x" }, tool_output: "{}", tool_use_id: "t" });
const prompt = (sid, env) => runAdapter("beforeSubmitPrompt", { ...base(sid), prompt: "다음 질문" }, env);
const stop = (sid, status = "completed") => runAdapter("stop", { ...base(sid), status, loop_count: 0 });
// 알림의 «자리» 만 본다 — 머리말이 어느 자리(턴 도중/다음 턴)에서 났는지 가르는 최소 표지. 본문은 게이트가 준 문자열 그대로여야 한다.
const MID = "[라이블리 기록 알림";
const isMid = (t) => t.startsWith(MID) && t.includes("하던 일을");
const isNext = (t) => t.startsWith(MID) && t.includes("앞선 턴");

try {
  // ── ① 턴 도중 알림 ──
  {
    gateSays("기록 안내 본문");
    resetCaps(0);
    eq("[E0] 뒤 작업 폴더가 아직 없어도 캡처를 비울 수 있다", [existsSync(BG), readdirSync(CAP)], [false, []]);
    const t = ctxOf(edit("s1"));
    eq("[E9] 편집 + 게이트 «넛지할 상황» → 턴-도중 알림 · 본문 그대로", [isMid(t), t.includes("기록 안내 본문")], [true, true]);
    eq("[E9b] 게이트는 --peek 로 1회 · 세션 id 전달", [gateCalls().length, gateCalls()[0]?.argv, JSON.parse(gateCalls()[0]?.stdin || "{}").session_id], [1, ["--peek"], "s1"]);
    resetCaps();
    eq("[E10] 같은 턴의 다음 편집 → 알림 없음 · 게이트 0회", [ctxOf(edit("s1")).startsWith(MID), gateCalls().length], [false, 0]);
    resetCaps();
    //  새 세션에서 — 같은 턴의 표시가 이미 서 있으면 툴 종류와 무관하게 0회라 이 행이 아무것도 못 본다(mutation 으로 확인).
    runAdapter("postToolUse", { ...base("s1r"), tool_name: "Read", tool_input: { file_path: "/ws/a.py" }, tool_output: "{}" });
    eq("[E11] 읽기 → 게이트 0회(새 세션 — 턴 표시 없음)", gateCalls().length, 0);
    prompt("s1"); settle();
    eq("[E13] 새 질문 뒤 편집 → 다시 알림(세션 2회째 — 경계 허용)", isMid(ctxOf(edit("s1"))), true);
    prompt("s1"); settle();
    resetCaps();
    eq("[E14] 세 번째 턴 → 알림 없음 · 게이트 0회(경계 거부)", [ctxOf(edit("s1")).startsWith(MID), gateCalls().length], [false, 0]);
    stop("s1"); settle();
  }
  {
    gateSays("");
    eq("[E15] 게이트 통과(기록함·작업 없음·범위 밖) → 알림 없음", ctxOf(edit("s2")).startsWith(MID), false);
    gateSays("기록 안내 본문");
    eq("[E15b] 그 턴은 소비되지 않았다 — 같은 턴 다음 편집에서 다시 묻고 알린다", isMid(ctxOf(edit("s2"))), true);
    resetCaps();
    runAdapter("postToolUse", { ...base("s2b"), tool_name: "Shell", tool_input: { command: "sed -i '' s/a/b/ a.py" }, tool_output: "{}" });
    eq("[E12] 셸(→Bash) 뒤에도 게이트에 묻는다", gateCalls().length, 1);
    resetCaps();
    const odd = edit("../x"); const empty = runAdapter("postToolUse", { conversation_id: "", session_id: "", tool_name: "Write", tool_input: {}, tool_output: "{}" });
    eq("[E16] 세션 id 이상·빈 값 → 알림 없음 · 게이트 0회 · 플래그 없음",
      [ctxOf(odd).startsWith(MID), ctxOf(empty).startsWith(MID), gateCalls().length, existsSync(join(TMP, "x.cursor-remind-turn"))], [false, false, 0, false]);
    const par = await Promise.all([1, 2, 3, 4].map((i) => runAdapterAsync("postToolUse", { ...base("s2p"), tool_name: "Write", tool_input: { file_path: `/ws/${i}.py`, content: "x" }, tool_output: "{}", tool_use_id: `p${i}` })));
    eq("[E20] 병렬 편집 4개(같은 턴) → 알림 정확히 1개 · 세션 칸 1개만", [par.filter((r) => ctxOf(r).startsWith(MID)).length, existsSync(flag("s2p", "cursor-remind.1")), existsSync(flag("s2p", "cursor-remind.2"))], [1, true, false]);
    writeFileSync(flag("s2w", "writeback"), "");
    resetCaps();
    eq("[E21] 이미 기록한 세션(.writeback) → 게이트를 띄우지 않는다", [ctxOf(edit("s2w")).startsWith(MID), gateCalls().length], [false, 0]);
    resetCaps();
    const noWork = runAdapter("postToolUse", { ...base("s2n"), tool_name: "Write", tool_input: { file_path: "/ws/a.py", content: "x" }, tool_output: "{}", tool_use_id: "t" }, { STUB_NO_WORK: "1" });
    // work-flag는 이 세션(s2n)의 호출을 센다. 앞 행의 뒤 작업은 resetCaps에서 모두 끝낸다.
    eq("[E22] 작업 표시(.worked)가 안 선 편집 → 게이트를 띄우지 않는다", [ctxOf(noWork).startsWith(MID), gateCalls().length,
      capOf("work-flag.mjs").filter((c) => { try { return JSON.parse(c.stdin).session_id === "s2n"; } catch { return false; } }).length], [false, 0, 1]);
    orgSays("PostToolUse", "조직 맥락");
    const both = ctxOf(edit("s2c"));
    eq("[E19] 조직 맥락이 있어도 알림이 맨 앞", [isMid(both), both.includes("조직 맥락")], [true, true]);
    orgSays("PostToolUse", "");
    stop("s2"); stop("s2b"); stop("s2c"); stop("s2p"); settle();
  }
  // ── stop · ② 다음 턴 알림 ──
  {
    gateSays("기록 안내 본문");
    eq("[E1] stop + 게이트 block → {}(followup 없음 — 끼어듦 0)", outOf(stop("s3")), {});
    eq("[E1b] 넛지는 CARRY 로 남는다", (() => { try { return readFileSync(flag("s3", "cursor-carry"), "utf8"); } catch { return null; } })(), "기록 안내 본문");
    settle();
    orgSays("UserPromptSubmit", "조직 맥락");
    const t = ctxOf(prompt("s3"));
    eq("[E4] 다음 질문 맥락 맨 앞에 다음-턴 알림 · 본문 · 조직 맥락도 함께", [isNext(t), t.includes("기록 안내 본문"), t.includes("조직 맥락")], [true, true, true]);
    orgSays("UserPromptSubmit", "");
    settle();
    eq("[E5] CARRY 는 한 번만", [existsSync(flag("s3", "cursor-carry")), ctxOf(prompt("s3")).startsWith(MID)], [false, false]);
    settle();
  }
  {
    gateSays("기록 안내 본문");
    stop("s4"); settle();
    writeFileSync(flag("s4", "writeback"), "");
    eq("[E6] 그 사이 기록했으면(.writeback) 싣지 않고 버린다", [ctxOf(prompt("s4")).startsWith(MID), existsSync(flag("s4", "cursor-carry"))], [false, false]);
    stop("s5"); settle();
    eq("[E7] 옛 앱(2.x — 맥락을 버림) → continue:true 만", outOf(prompt("s5", { CURSOR_VERSION: "2.6.13" })), { continue: true });
    runAdapter("stop", { ...base("s5o"), status: "completed", loop_count: 0 }, { CURSOR_VERSION: "2.6.13" });
    eq("[E7b] 옛 앱의 stop → 실을 수 없는 CARRY 를 남기지 않는다", existsSync(flag("s5o", "cursor-carry")), false);
    runAdapter("stop", { ...base("s5-drain"), status: "aborted", loop_count: 0 }, { STUB_HOLD_RUNNER: "1" });
    const sentinel = join(CAP, "pending-sentinel");
    writeFileSync(sentinel, "pending");
    const pending = bgBusy().length > 0;
    let timedOut = false;
    try { resetCaps(0); } catch (e) { if (e?.code) throw e; timedOut = true; }
    eq("[E7c] 뒤 작업이 남으면 대기 마감에서 실패하고 캡처를 보존한다",
      [pending, timedOut, existsSync(HELD_RUNNER_DONE), existsSync(sentinel)], [true, true, false, true]);
    writeFileSync(HELD_RUNNER_RELEASE, "");
    resetCaps();
    eq("[E7d] 뒤 작업의 쓰기가 끝난 뒤 캡처를 비운다", [existsSync(HELD_RUNNER_DONE), bgBusy(), readdirSync(CAP)], [true, [], []]);
    stop("s6", "aborted");
    eq("[E2] 중단된 턴 → 게이트 0회 · CARRY 없음", [gateCalls().length, existsSync(flag("s6", "cursor-carry"))], [0, false]);
    gateSays("");
    stop("s7");
    eq("[E3] 게이트 통과 → CARRY 없음", existsSync(flag("s7", "cursor-carry")), false);
    writeFileSync(flag("s7b", "cursor-carry"), "");
    eq("[E8] CARRY 파일이 비었으면 알림 없음", outOf(prompt("s7b")), { continue: true });
    settle();
  }
  {
    gateSays("기록 안내 본문");
    edit("s8");
    stop("s8"); settle();
    eq("[E18] 턴-도중 알림 받은 턴의 stop 이 턴 표시를 걷는다", [existsSync(flag("s8", "cursor-remind.1")), existsSync(flag("s8", "cursor-remind-turn"))], [true, false]);
    rmSync(join(HOOKS, "stop-writeback-gate.mjs"));
    const r = edit("s9");
    eq("[E17] 게이트 스크립트 부재 → 알림 없음 · 유효 JSON 한 줄", [lines(r).length, ctxOf(r).startsWith(MID), JSON.stringify(outOf(r)).startsWith("{")], [1, false, true]);
    stub("stop-writeback-gate.mjs");
    settle();
  }

  // ── G. 실제 게이트 --peek(샌드박스 HOME/TMPDIR — 실제 ~/.lively·/tmp 무접촉) ──
  {
    const HOME = join(SB, "home"); const GTMP = join(SB, "gtmp"); const GFLAGS = join(GTMP, "lively-hooks");
    mkdirSync(join(HOME, ".lively"), { recursive: true }); mkdirSync(GFLAGS, { recursive: true });
    const env = { ...process.env, ...sandboxEnv({ home: HOME, tmp: GTMP }), LIVELY_OFF: "", LIVELY_HOOKS_OFF: "", LIVELY_MODE: "" };
    const gf = (sid, f) => join(GFLAGS, `${sid}.${f}`);
    const gate = (sid, args = []) => execFileSync(process.execPath, [GATE, ...args], {
      input: JSON.stringify({ session_id: sid, hook_event_name: "Stop", stop_hook_active: false, cwd: GTMP }), env, encoding: "utf8" });
    const reasonOf = (out) => { try { const j = JSON.parse(out.trim()); return j.decision === "block" ? j.reason : null; } catch { return null; } };
    const ready = (sid) => { writeFileSync(gf(sid, "lively"), ""); writeFileSync(gf(sid, "worked"), ""); };
    ready("p1");
    eq("[G1] peek — 넛지할 상황이면 block · .blocked 를 안 쓴다", [!!reasonOf(gate("p1", ["--peek"])), existsSync(gf("p1", "blocked"))], [true, false]);
    eq("[G2] peek 뒤에도 종료 게이트는 1회 넛지한다", [!!reasonOf(gate("p1")), existsSync(gf("p1", "blocked"))], [true, true]);
    eq("[G3] 종료 게이트 두 번째엔 통과", reasonOf(gate("p1")), null);
    eq("[G4] peek 는 .blocked 와 무관 — 여전히 block", !!reasonOf(gate("p1", ["--peek"])), true);
    writeFileSync(gf("p1", "writeback"), "");
    eq("[G5] 기록했으면(.writeback) peek 도 통과", reasonOf(gate("p1", ["--peek"])), null);
    writeFileSync(gf("p2", "lively"), "");
    eq("[G6] 작업 없음(.worked 없음) → peek 통과", reasonOf(gate("p2", ["--peek"])), null);
    ready("p3");
    writeFileSync(join(HOME, ".lively", "hooks-config.json"), JSON.stringify({ writeback_notice: "어드민 문구" }));
    eq("[G7] peek 본문 = 어드민 문구(writeback_notice)", reasonOf(gate("p3", ["--peek"])), "어드민 문구");
  }
} finally {
  settle();
  rmSync(SB, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
