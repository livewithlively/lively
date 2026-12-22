// 도는 중에 말을 더 받는 작업(#6667 · RunnerJob.live) — 진짜 노드 프로세스로 판 본체를 돌려 부작용을 본다(runner.test 와 같은 방식).
//  가짜 하네스는 실측한 claude 2.1.353 의 꼴을 흉내 낸다: 입력을 줄마다 읽고, 말을 읽을 때 같은 uuid 로 되비추고, 도구를 부르는 사이 들어온 말은 그 턴 안에서 · 답을 쓰는 사이
//  들어온 말은 다음 턴에서 읽고, 입력이 닫히면 남은 말을 다 처리하고 끝난다.
//  L1 말이 더 없으면 한 번 더 묻고 끝낸다 · L2 같은 턴에서 읽음 · L3 다음 턴이 됨(답을 잇는다) · L4 턴이 끝난 직후 온 말 · L5 못 읽고 죽음 · L6 중단 · L7 오류로 끝난 턴 · L8 입력을 닫은 뒤 온 말 · L9 인자.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { JOB_BOOT_ENV, JOB_ID_ENV, BOOT_SOURCE, RUNNER_SOURCE, claudeJobArgv } from "./runner.js";

let pass = 0;
const t = async (name: string, fn: () => Promise<void> | void): Promise<void> => { try { await fn(); } catch (e) { console.log(`not ok  ${name}`); throw e; } pass++; console.log(`ok  ${name}`); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lvly-job-live-"));
const FAKE = path.join(tmp, "fake-live.cjs");
fs.writeFileSync(FAKE, `
const fs = require("fs"), mode = process.env.FAKE_MODE, rec = process.env.FAKE_RECORD;
const queue = [], heard = []; let busy = false, closed = false, buf = "", turns = 0;
const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
const read = () => { const m = queue.shift(); heard.push(m.message.content); out({ type: "user", isReplay: true, uuid: m.uuid, message: m.message }); return m.message.content; };
const save = () => fs.writeFileSync(rec, JSON.stringify({ heard, closed, turns, queued: queue.map((m) => m.message.content) }));
//  끊으라고 해도 잠시 버티며 입력을 계속 읽는 하네스 — 중단 뒤에 넣은 말이 있으면 여기 걸린다.
if (mode === "stubborn") process.on("SIGTERM", () => setTimeout(() => { save(); process.exit(143); }, 500));
const pump = () => {
  if (busy) return;
  if (!queue.length) { if (closed) { save(); process.exit(0); } return; }
  busy = true; turns++;
  const got = [read()]; save();
  setTimeout(() => {
    if (mode === "tool" || mode === "toolerror") while (queue.length) got.push(read());
    if (mode === "die" && turns === 1) { save(); process.exit(2); }
    const bad = mode === "error" || mode === "toolerror";
    out({ type: "result", subtype: bad ? "error_during_execution" : "success", is_error: bad, result: bad ? "한도 초과" : "답[" + got.join("+") + "]", session_id: "0a1b2c3d-0000-4000-8000-000000000001" });
    save(); busy = false; pump();
  }, Number(process.env.FAKE_TURN_MS || 400));
};
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\\n")) >= 0) { queue.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } pump(); });
process.stdin.on("end", () => { closed = true; pump(); });
`);

type Body = Record<string, any>;
interface Run { ticks: Body[]; result: Body; code: number | null; heard: { heard: string[]; closed: boolean; turns: number; queued: string[] } }
/** 판을 끝까지 돌린다. answer 는 박동마다 게이트웨이가 줄 답이다(몇 번째 박동인지 · 그 본문). */
async function run(o: { mode: string; answer: (n: number, body: Body) => Body; turnMs?: number; tickMs?: number }): Promise<Run> {
  const record = path.join(tmp, `${Math.random().toString(36).slice(2)}.json`), ticks: Body[] = [], results: Body[] = [];
  const srv = http.createServer((req, res) => {
    let b = ""; req.on("data", (d) => { b += d; }); req.on("end", () => {
      const body = b ? JSON.parse(b) as Body : {}, json = (v: unknown): void => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(v)); };
      if (req.url!.endsWith("/boot")) return json({ id: 1, secret: "S", code: RUNNER_SOURCE.replace(/port: 8080/, `port: ${port}`), argv: [process.execPath, FAKE], live: true, prompt: "첫 말\n둘째 줄", mcp: null,
        env: { FAKE_MODE: o.mode, FAKE_RECORD: record, FAKE_TURN_MS: String(o.turnMs ?? 400) }, cwd: tmp, timeoutMs: 20_000, tickMs: o.tickMs ?? 120, tailMax: 4000, resultMax: 1000, stderrMax: 500 });
      if (req.url!.endsWith("/tick")) { ticks.push(body); return json({ cancel: false, ...o.answer(ticks.length, body) }); }
      results.push(body); json({ ok: true });
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  const port = (srv.address() as { port: number }).port;
  const code = await new Promise<number | null>((resolve) => {
    const p = spawn(process.execPath, ["-e", BOOT_SOURCE.replace(/port:8080/, `port:${port}`)], { cwd: tmp, env: { ...process.env, [JOB_ID_ENV]: "1", [JOB_BOOT_ENV]: "B" }, stdio: "ignore" });
    const k = setTimeout(() => p.kill("SIGKILL"), 20_000); p.on("close", (c) => { clearTimeout(k); resolve(c); });
  });
  await new Promise<void>((r) => srv.close(() => r()));
  assert.equal(results.length, 1, "결과 보고는 한 번");
  return { ticks, result: results[0]!, code, heard: JSON.parse(fs.readFileSync(record, "utf8")) };
}
/** 읽었다고 알린 번호 — 답을 못 받은 박동과 마지막 보고가 같은 번호를 함께 실을 수 있다. 받는 쪽은 번호마다 한 번만 적는다(agent-runtime/store.markRead). */
const readOf = (r: Run): number[] => [...new Set([...r.ticks.flatMap((x) => x.read as number[]), ...(r.result.read as number[])])];
const once = (at: number, inputs: unknown[]) => (n: number): Body => (n === at ? { inputs } : {});

await t("L1 말이 더 없으면 첫 말만 읽고, 턴이 끝나자마자 한 번 더 물은 뒤 입력을 닫아 끝난다", async () => {
  const r = await run({ mode: "plain", answer: () => ({}) });
  assert.deepEqual(r.heard.heard, ["첫 말\n둘째 줄"]); assert.equal(r.heard.closed, true); assert.equal(r.result.result.text, "답[첫 말\n둘째 줄]"); assert.equal(r.code, 0);
  assert.ok(r.ticks.length >= 1 && r.ticks.every((x) => x.live === true && Array.isArray(x.read))); assert.deepEqual(readOf(r), []);
});
await t("L2 도구를 부르는 사이 온 말은 그 턴 안에서 읽고, 읽은 번호를 알린다", async () => {
  const r = await run({ mode: "tool", answer: once(1, [{ id: 7, text: "표로" }]) });
  assert.equal(r.heard.turns, 1); assert.equal(r.result.result.text, "답[첫 말\n둘째 줄+표로]"); assert.deepEqual(readOf(r), [7]);
});
await t("L3 답을 쓰는 사이 온 말은 다음 턴이 되고, 앞 답을 버리지 않는다", async () => {
  const r = await run({ mode: "plain", answer: once(1, [{ id: 7, text: "표로" }, { id: 8, text: "짧게" }]) });
  assert.equal(r.heard.turns, 3); assert.equal(r.result.result.text, "답[첫 말\n둘째 줄]\n\n답[표로]\n\n답[짧게]"); assert.deepEqual(readOf(r).sort(), [7, 8]);
});
await t("L4 턴이 끝난 직후의 물음에 온 말도 이어서 한다 — 박동 사이에 온 말을 놓치지 않는다", async () => {
  //  박동 간격이 길어 첫 박동은 «턴이 끝난 직후» 의 것이다.
  const r = await run({ mode: "plain", tickMs: 15_000, answer: once(1, [{ id: 9, text: "하나 더" }]) });
  assert.equal(r.heard.turns, 2); assert.equal(r.result.result.text, "답[첫 말\n둘째 줄]\n\n답[하나 더]"); assert.deepEqual(readOf(r), [9]);
});
await t("L5 넣었지만 하네스가 읽기 전에 죽으면 읽었다고 하지 않는다", async () => {
  const r = await run({ mode: "die", answer: once(1, [{ id: 7, text: "표로" }]) });
  assert.deepEqual(readOf(r), []); assert.equal(r.result.exit_code, 2); assert.equal(r.result.result, null);
});
await t("L6 중단이면 하네스를 끊는다 — 함께 온 말은 넣지 않는다", async () => {
  // 느린 컴퓨터에서는 두 번째 박동에도 시험 실행기가 뜨지 않을 수 있다. 첫 입력을 읽은 뒤 취소해야 함께 보낸 말이 들어갔는지 잴 수 있다.
  const r = await run({ mode: "stubborn", turnMs: 5_000, answer: (n, body) => (n >= 2 && body.events > 0 ? { cancel: true, inputs: [{ id: 7, text: "표로" }] } : {}) });
  assert.equal(r.result.stopped, "canceled"); assert.deepEqual(readOf(r), []); assert.deepEqual(r.heard.queued, []);
});
await t("L8 읽은 말이 든 턴이 오류로 끝나도 읽었다는 것은 마지막 보고에 실린다 — 같은 말을 다시 하지 않게", async () => {
  const r = await run({ mode: "toolerror", answer: once(1, [{ id: 7, text: "표로" }]) });
  assert.equal(r.result.result.is_error, true); assert.deepEqual(readOf(r), [7]);
});
await t("L7 오류로 끝난 턴이면 입력을 닫고 그 오류를 알린다", async () => {
  const r = await run({ mode: "error", answer: () => ({}) });
  assert.equal(r.result.result.is_error, true); assert.equal(r.result.result.text, "한도 초과"); assert.equal(r.heard.closed, true);
});
await t("L9 인자 — 도는 중에 말을 더 받는 작업만 줄마다 읽고 되비춘다", () => {
  const a = claudeJobArgv({ mcp: true, live: true, resume: "x" });
  assert.equal(a[a.indexOf("--input-format") + 1], "stream-json"); assert.ok(a.includes("--replay-user-messages")); assert.ok(a.includes("--resume"));
  assert.ok(!claudeJobArgv({ mcp: true }).includes("--input-format")); assert.deepEqual(claudeJobArgv({ mcp: true, live: false }), claudeJobArgv({ mcp: true }));
});
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`# ${pass} pass`);
