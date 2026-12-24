// #6706 — 답을 하던 도중의 저장: 언제 맡기고, 다음 도구를 언제까지 붙드나.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { sandboxEnv } from "../testlib/os-sandbox.mjs";
import { harness as harnessOf } from "./harness-registry.mjs";
import { EVERY_MS, HOLD_MS, hold, point } from "./save-point.mjs";

const ID = "box-me-0123abcd";
/** 시계를 손으로 돌리는 세션. answer 는 중앙의 답이다. */
function world(t, answer = () => ({ go: true, saving: true })) {
  const lively = mkdtempSync(join(tmpdir(), "point-")); t.after(() => rmSync(lively, { recursive: true, force: true }));
  const w = { lively, t: 1_000_000, sent: [], slept: 0, answer, file: join(lively, "exec", ID + ".point") };
  const o = { env: { LIVELY_SESSION_ID: ID }, lively, harness: "claude", now: () => w.t, pause: async (ms) => { w.slept += ms; w.t += ms; },
    post: async (b, ms) => { w.sent.push([b.phase, b.call ?? b.after, ...(b.quit ? ["거둠"] : []), ms]); w.held = b.hold ?? w.held; return w.answer(b, ms, w); } };
  let n = 0;
  w.pre = (x = {}, y = {}) => hold({ prompt_id: "턴1", tool_use_id: "t" + n, ...x }, { ...o, ...y });
  w.post = (x = {}, y = {}) => point({ prompt_id: "턴1", tool_use_id: "t" + n++, ...x }, { ...o, ...y });
  w.tool = async (ms, x, y) => { await w.pre(x, y); w.t += ms; return w.post(x, y); };
  w.take = () => w.sent.splice(0);
  return w;
}

test("턴의 첫 도구부터 1분이 지나기 전에는 아무 데도 묻지 않고, 지나면 도구가 끝난 자리에서 한 번 맡긴다", async (t) => {
  const w = world(t); await w.tool(20_000); await w.tool(20_000); assert.deepEqual(w.take(), []); await w.tool(19_999); assert.deepEqual(w.take(), []);
  await w.tool(1); assert.deepEqual(w.take(), [["point", "t3", 2_000]]); assert.equal(w.held, HOLD_MS.claude, "언제까지 붙들어 두는지 함께 알린다");
  // 새 턴은 다시 처음부터 센다. 앞 턴의 끝은 따로 저장한다.
  w.t += 600_000; await w.tool(30_000, { prompt_id: "턴2" }); assert.deepEqual(w.take(), []); await w.tool(30_000, { prompt_id: "턴2" }); assert.deepEqual(w.take(), [["point", "t5", 2_000]]);
});
test("다음에 물을 때는 중앙이 정한다. 저장을 시작했으면 잠깐 뒤에 다시 묻고, 잇달아 닿지 않으면 두 배씩 뜸하게 묻는다", async (t) => {
  const w = world(t); let say = { go: true, saving: true }; w.answer = () => say; await w.tool(EVERY_MS); w.take();
  const next = async () => { let ms = 0; for (; !w.sent.some((x) => x[0] === "point"); ms += 1_000) { await w.post(); w.t += 1_000; if (ms > 7_200_000) return Infinity; } w.t -= 1_000; w.take(); return ms - 1_000; };
  say = { go: true, wait: 48_000 }; assert.equal(await next(), 10_000); say = { go: true, wait: 3_600_000 }; assert.equal(await next(), 48_000); say = null; assert.equal(await next(), 3_600_000);
  say = { unsent: true }; assert.equal(await next(), EVERY_MS); say = null; assert.equal(await next(), 2 * EVERY_MS); for (let i = 0; i < 3; i++) await next(); say = { go: true }; assert.equal(await next(), 10 * EVERY_MS);
  say = { go: true, saving: true }; assert.equal(await next(), EVERY_MS, "저장을 모르는 옛 서버의 답이다. 닿았으니 다시 1분이다");
});
test("맡긴 다음에는 저장이 끝났다는 답을 들을 때까지 다음 도구를 시작하지 않는다. 답을 듣지 못하면 약속한 때까지 기다린다", async (t) => {
  const most = HOLD_MS.claude, w = world(t); await w.tool(EVERY_MS); w.take(); w.t += 3_000; w.answer = () => ({ go: true }); await w.pre(); assert.deepEqual(w.take(), [["hold", "t0", most - 3_000]]); assert.equal(w.slept, 0); await w.pre(); assert.deepEqual(w.take(), [], "한 번 들었으면 다시 묻지 않는다");
  const b = world(t); await b.tool(EVERY_MS); b.answer = () => null; b.t += 3_000; await b.pre(); assert.equal(b.slept, most - 3_000); await b.pre(); assert.equal(b.slept, most - 3_000);
  // 한참 뒤에 시작하는 도구, 저장하지 않기로 한 답 뒤의 도구, 보내지도 못한 부탁 뒤의 도구는 묻지 않는다.
  const d = world(t); await d.tool(EVERY_MS); d.take(); d.t += most; await d.pre(); assert.deepEqual(d.take(), []); for (const say of [{ go: true, wait: 9_000 }, { unsent: true }]) { const e = world(t, () => say); await e.tool(EVERY_MS); e.take(); await e.pre(); assert.deepEqual([e.take(), e.slept], [[], 0]); }
});
test("부탁의 답을 잃었으면 그 부탁을 거둔 다음에 시작한다. 중앙에 뒤늦게 닿아도 다음 도구가 한 일을 담지 않는다", async (t) => {
  // 곧 이어지는 도구: 중앙이 아직 모르는 부탁이면 바로 놓아주고, 그 번호는 더 받지 않는다. 닿지 않으면 약속한 때까지 기다린다.
  const w = world(t, () => null); await w.tool(EVERY_MS); w.take(); w.t += 2_000; w.answer = () => ({ go: true }); await w.pre(); assert.deepEqual([w.take(), w.slept], [[["hold", "t0", HOLD_MS.claude - 2_000]], 0]);
  const x = world(t, () => null); await x.tool(EVERY_MS); x.take(); x.t += 2_000; await x.pre(); assert.deepEqual([x.take(), x.slept], [[["hold", "t0", HOLD_MS.claude - 2_000], ["hold", "t0", "거둠", 2_000]], HOLD_MS.claude - 2_000], "기다린 다음 한 번 더 거둔다"); await x.pre(); assert.deepEqual(x.take(), []);
  // 한참 뒤의 도구: 약속한 때가 지났어도 한 번은 거둔다.
  for (const say of [{ go: true }, null]) { const v = world(t, () => null); await v.tool(EVERY_MS); v.take(); v.t += 40_000; v.answer = () => say; await v.pre(); assert.deepEqual([v.take(), v.slept], [[["hold", "t0", "거둠", 2_000]], 0]); await v.pre(); assert.deepEqual(v.take(), [], "한 번이면 된다"); }
});
test("코덱스는 도구 앞의 훅을 일찍 끊으므로 덜 붙든다. 옮길 수 없는 하네스에서는 하지 않는다", async (t) => {
  const cap = harnessOf("codex").runnerCapMs.PreToolUse; assert.ok(HOLD_MS.codex + 2_000 + 2_000 < cap, "붙든 다음에 바깥 동작을 적어 볼 때가 남는다");
  const w = world(t), y = { harness: "codex" }; await w.tool(EVERY_MS, { prompt_id: undefined, turn_id: "a" }, y); assert.equal(w.held, HOLD_MS.codex); w.take(); w.answer = () => null; await w.pre({ prompt_id: undefined, turn_id: "a" }, y); assert.equal(w.slept, HOLD_MS.codex);
  const c = world(t); for (let i = 0; i < 3; i++) await c.tool(EVERY_MS, {}, { harness: "cursor" }); assert.deepEqual([c.take(), existsSync(c.file)], [[], false]);
});
test("하위 에이전트의 도구는 저장이 끝나기를 기다리지만, 때를 세거나 저장을 맡기지 않는다. 안쪽 실행도 같다", async (t) => {
  for (const [x, y] of [[{ agent_id: "a1" }, {}], [{ prompt_id: "안쪽" }, { nested: true }]]) {
    const w = world(t); await w.pre(); w.t += EVERY_MS; await w.pre(x, y); await w.post(x, y); assert.deepEqual(w.take(), []); await w.post(); assert.equal(w.take().length, 1, "본 대화의 때는 그대로다"); await w.pre(x, y); assert.equal(w.take()[0][0], "hold");
  }
});
test("읽기전용이거나 라이블리가 연 세션이 아니면 맡기지 않는다", async (t) => {
  const w = world(t); await w.pre(); w.t += EVERY_MS; await w.post({}, { quiet: true }); assert.deepEqual(w.take(), []);
  for (const id of ["", "claude-1", "../x"]) { const e = { env: { LIVELY_SESSION_ID: id } }; await w.pre({}, e); w.t += EVERY_MS; await w.post({}, e); } assert.deepEqual(w.take(), []); assert.deepEqual(readdirSync(join(w.lively, "exec")), [ID + ".point"]);
});
test("아직 올라온 기록이 없으면 기록을 올릴 훅의 이름을 주고, 그 훅을 돌린 다음 한 번만 다시 맡긴다", async (t) => {
  const w = world(t, () => ({ go: true, wait: 0, record: "session-log-capture" })); await w.pre(); w.t += EVERY_MS; assert.equal(await w.post(), "session-log-capture");
  assert.equal(await w.post({}, { again: true }), ""); assert.equal(w.take().length, 2); w.t += 10 * EVERY_MS - 1; await w.post(); assert.equal(w.take().length, 0, "훅을 돌려도 없으면 한참 뒤에 다시 본다"); w.t += 1; await w.post(); assert.equal(w.take().length, 1);
});
test("깨진 기록은 처음부터 세고, 오래전에 끝난 세션의 기록은 새 세션이 치운다", async (t) => {
  const w = world(t), dir = join(w.lively, "exec"); mkdirSync(dir); for (const n of ["box-old.point", "box-new.point", "box-old.json"]) writeFileSync(join(dir, n), "{}"); for (const n of ["box-old.point", "box-old.json"]) utimesSync(join(dir, n), 1, 1);
  await w.pre(); assert.deepEqual(readdirSync(dir).sort(), ["box-me-0123abcd.point", "box-new.point", "box-old.json"]); writeFileSync(w.file, '{"next":'); w.t += EVERY_MS; await w.post(); assert.deepEqual(w.take(), []); assert.ok(JSON.parse(readFileSync(w.file, "utf8")).next > w.t); assert.ok(existsSync(w.file)); assert.deepEqual(readdirSync(dir).filter((n) => n.includes("next")), [], "쓰다 만 것을 남기지 않는다");
});

test("설치된 러너로 끝까지: 조직 훅이 끝난 다음 맨 끝에 맡기고, 첫 턴이면 기록 훅부터 돌린다. 다음 도구는 저장이 끝난 다음에 시작한다", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "point-run-")), seen = [], exec = join(home, ".lively", "exec"), file = join(exec, ID + ".point"); mkdirSync(exec, { recursive: true });
  let recorded = false, hold = 0; const due = (o = {}) => writeFileSync(file, JSON.stringify({ turn: "턴1", next: 1, ...o }));
  const hook = (id, event, source_code) => ({ id, event, matcher: "", sort: 1, source_code, content_hash: createHash("sha256").update(source_code).digest("hex") });
  const say = (what) => `let d = ""; process.stdin.on("data", (c) => (d += c)).on("end", async () => { await fetch(process.env.LIVELY_GATEWAY_URL + "/${what}", { method: "POST", body: JSON.stringify({ ...JSON.parse(d), mode: process.env.LIVELY_MODE ?? "" }) }); process.exit(0); });`;
  const hooks = [hook("slow", "PostToolUse", "setTimeout(() => {}, 300); " + say("slow")), hook("session-log-capture", "Stop", say("record")), hook("other-stop", "Stop", say("other"))];
  const srv = createServer((q, r) => { let b = ""; q.on("data", (d) => (b += d)).on("end", async () => {
    const json = (v) => { r.setHeader("content-type", "application/json"); r.end(JSON.stringify(v)); }, body = b ? JSON.parse(b) : {};
    if (q.url.includes("/org/runner/hooks")) return json({ hooks: hooks.filter((h) => q.url.includes("event=" + h.event)) });
    seen.push(q.url.endsWith("/effect") ? body.phase : q.url.slice(1)); if (q.url === "/record") { recorded = body.session_id === "대화" && body.transcript_path === "/t.jsonl" && body.hook_event_name === "Stop" && !("tool_response" in body); return json({}); }
    if (body.phase === "hold") await new Promise((f) => setTimeout(f, hold)); json(body.phase === "point" ? (recorded ? { go: true, saving: true } : { go: true, wait: 0, record: "session-log-capture" }) : { go: true });
  }); });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r)); t.after(() => { srv.close(); rmSync(home, { recursive: true, force: true }); });
  const run = (event, more = {}) => new Promise((ok) => {
    const c = spawn(process.execPath, [fileURLToPath(new URL("./run-custom.mjs", import.meta.url)), event], { env: { PATH: process.env.PATH, ...sandboxEnv({ home, tmp: home }), LIVELY_HOST_EFFECTS_TEST_MODE: "sandbox", LIVELY_SESSION_ID: ID, LIVELY_TOKEN: "tok-1", LIVELY_GATEWAY_URL: `http://127.0.0.1:${srv.address().port}`, ...more } });
    const from = Date.now(); c.on("close", () => ok(Date.now() - from)); c.stdin.end(JSON.stringify({ hook_event_name: event, cwd: home, session_id: "대화", transcript_path: "/t.jsonl", prompt_id: "턴1", tool_name: "Read", tool_input: { file_path: "a" }, tool_use_id: "u1", tool_response: "끝" }));
  }), take = () => seen.splice(0);
  await run("PostToolUse"); assert.deepEqual(take(), ["slow"], "턴의 처음에는 때만 적는다"); due(); await run("PostToolUse"); assert.deepEqual(take(), ["slow", "point", "record", "point"], "다른 턴 끝 훅은 돌리지 않는다"); assert.ok(recorded);
  hold = 700; assert.ok(await run("PreToolUse") >= 700); assert.deepEqual(take(), ["hold"]); await run("PreToolUse"); assert.deepEqual(take(), []); due(); await run("PostToolUse"); assert.deepEqual(take(), ["slow", "point"], "기록이 있으면 바로 저장한다");
  // 서버가 내려가 있으면 보내지도 못한 것이다. 다음 도구를 붙들지 않는다.
  const gone = createServer(); await new Promise((r) => gone.listen(0, "127.0.0.1", r)); const down = { LIVELY_GATEWAY_URL: `http://127.0.0.1:${gone.address().port}` }; await new Promise((r) => gone.close(r)); due(); await run("PostToolUse", down); assert.equal(JSON.parse(readFileSync(file, "utf8")).until, 0); assert.ok(await run("PreToolUse", down) < 5_000); take();
  for (const env of [{ LIVELY_MODE: "readonly" }, { LIVELY_READONLY: "1" }, { LIVELY_OFF: "1" }]) { due(); await run("PostToolUse", env); assert.ok(!take().includes("point"), JSON.stringify(env)); }
});
