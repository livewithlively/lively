// 빌린 접근 토큰을 도는 중에 바꾸기(#6745 · RunnerJob.live) — 진짜 노드 프로세스로 판 본체를 돌려, 하네스가 실제로 받은 것을 본다(runner-live.test 와 같은 방식).
//  가짜 하네스는 실측한 claude 2.1.353 의 꼴을 흉내 낸다: 토큰을 파일 번호로 받고, 입력의 update_environment_variables 로 바꾸고, 모델이 거절하면(401) 알린 뒤 두 번 다시 해 본다.
//   그래도 안 되면 그 턴만 실패로 끝내고, 입력이 열려 있는 동안 다음 말을 기다린다(scripts/harness-probe/login-token/claude-after.mjs 로 실물에서 쟀다).
//  이게 틀리면: 긴 실행이 토큰이 끝나는 순간 죽거나 · 셸이 계정의 토큰을 읽거나 · 게이트웨이에 새 토큰을 쉬지 않고 청한다.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { BOOT_SOURCE, CARRY_ON, JOB_BOOT_ENV, JOB_ID_ENV, RENEW_BEFORE_MS, RUNNER_SOURCE, TOKEN_UNTIL_ENV } from "./runner.js";

let pass = 0;
const t = async (name: string, fn: () => Promise<void> | void): Promise<void> => { try { await fn(); } catch (e) { console.log(`not ok  ${name}`); throw e; } pass++; console.log(`ok  ${name}`); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lvly-job-token-")), FAKE = path.join(tmp, "fake-token.cjs");
fs.writeFileSync(FAKE, `
const fs = require("fs"), rec = process.env.FAKE_RECORD, mode = process.env.FAKE_MODE, ms = Number(process.env.FAKE_MS || 500);
const fd = Number(process.env.CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR || 0), t0 = Date.now(), log = { first: fd ? fs.readFileSync(fd, "utf8") : null, swaps: [], said: [], env: Object.keys(process.env), argv: process.argv.slice(2), leaks: 0 };
let token = log.first, buf = "", closed = false, done = false; const save = () => fs.writeFileSync(rec, JSON.stringify(log)), out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
for (const v of Object.values(process.env)) if (/SEAT-/.test(v)) log.leaks++;
let busy = false, queue = 0; const end = (ok) => { busy = false; if (queue) { queue--; setTimeout(begin, 0); } out({ type: "result", subtype: ok ? "success" : "error", is_error: !ok, result: ok ? "끝 " + token : "Failed to authenticate. API Error: 401", session_id: "0a1b2c3d-0000-4000-8000-000000000001" }); done = true; save(); if (closed) process.exit(0); };
const begin = () => {
  busy = true;
  if (mode === "break") return setTimeout(() => end(false), 100);
  if (mode === "limit") { out({ type: "system", subtype: "api_retry", attempt: 1, error_status: 401 }); return setTimeout(() => { out({ type: "result", subtype: "success", is_error: true, result: "You've hit your limit · resets 9pm (UTC)", session_id: "0a1b2c3d-0000-4000-8000-000000000001" }); done = true; busy = false; save(); if (closed) process.exit(0); }, 600); }
  if (mode === "refuse") { let n = 0; const again = () => { if (token !== "SEAT-1") return end(true); if (n++ === 2) return end(false); out({ type: "system", subtype: "api_retry", attempt: n, error_status: 401 }); setTimeout(again, 700); }; return again(); }
  setTimeout(() => end(true), ms);
};
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\\n")) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); if (m.type === "update_environment_variables") { token = m.variables.CLAUDE_CODE_OAUTH_TOKEN; log.swaps.push([token, Date.now() - t0]); save(); } else { if (m.message) log.said.push(m.message.content); if (busy) queue++; else begin(); } } });
process.stdin.on("end", () => { closed = true; save(); if (done) process.exit(0); });
`);
type Body = Record<string, any>;
interface Out { ticks: Body[]; result: Body; log: { first: string | null; said: string[]; swaps: Array<[string, number]>; env: string[]; argv: string[]; leaks: number }; asks: number }
async function run(o: { until?: number | null; mode?: string; ms?: number; tickMs?: number; live?: boolean; reply?: (n: number) => Body; tick?: (n: number, asks: number) => Body }): Promise<Out> {
  const record = path.join(tmp, `${Math.random().toString(36).slice(2)}.json`), ticks: Body[] = [], results: Body[] = []; let asks = 0, port = 0;
  const srv = http.createServer((req, res) => {
    let b = ""; req.on("data", (d) => { b += d; }); req.on("end", () => {
      const body = b ? JSON.parse(b) as Body : {}, json = (v: unknown): void => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(v)); };
      if (req.url!.endsWith("/boot")) return json({ id: 1, secret: "S", code: RUNNER_SOURCE.replace(/port: 8080/, `port: ${port}`), argv: [process.execPath, FAKE], ...(o.live === false ? {} : { live: true }), prompt: o.live === false ? '{"type":"user"}\n' : "할 일", mcp: null,
        env: { FAKE_MODE: o.mode ?? "", FAKE_RECORD: record, FAKE_MS: String(o.ms ?? 500), CLAUDE_CODE_OAUTH_TOKEN: "SEAT-1", ...(o.until != null ? { [TOKEN_UNTIL_ENV]: String(o.until) } : {}) }, cwd: tmp, timeoutMs: 20_000, tickMs: o.tickMs ?? 100, tailMax: 4000, resultMax: 1000, stderrMax: 500 });
      if (req.url!.endsWith("/tick")) { ticks.push(body); if (body.renew) asks++; return json({ cancel: false, ...(body.renew ? o.reply?.(asks) ?? {} : {}), ...o.tick?.(ticks.length, asks) }); }
      results.push(body); json({ ok: true });
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r())); port = (srv.address() as { port: number }).port;
  await new Promise<void>((resolve) => { const p = spawn(process.execPath, ["-e", BOOT_SOURCE.replace(/port:8080/, `port:${port}`)], { cwd: tmp, env: { ...process.env, [JOB_ID_ENV]: "1", [JOB_BOOT_ENV]: "B" }, stdio: "ignore" }); p.on("close", () => resolve()); });
  srv.close();
  return { ticks, result: results.at(-1)!, log: JSON.parse(fs.readFileSync(record, "utf8")), asks };
}
const soon = (): number => Date.now() + RENEW_BEFORE_MS - 1000, far = (): number => Date.now() + 8 * 3600_000, given = (token = "SEAT-2", until: number | null = far()): Body => ({ token, token_until: until });

try {
  await Promise.all([
    t("K1 넉넉히 남았거나 오래가는 토큰이면 새 토큰을 청하지 않는다", async () => { for (const until of [far(), null]) { const r = await run({ until }); assert.equal(r.asks, 0); assert.equal(r.log.first, "SEAT-1"); assert.deepEqual(r.log.swaps, []); assert.equal(r.result.result.text, "끝 SEAT-1"); } }),
    t("K2 ★ 끝나 가면 새 토큰을 받아 하네스에 바꿔 넣는다 — 받은 뒤에는 다시 청하지 않는다", async () => { const r = await run({ until: soon(), ms: 900, reply: () => given() }); assert.equal(r.asks, 1); assert.deepEqual(r.log.swaps.map((x) => x[0]), ["SEAT-2"]); assert.equal(r.result.result.text, "끝 SEAT-2"); }),
    t("K3 ★ 모델이 토큰을 거절하면 박동을 기다리지 않고 곧바로 청해, 하네스가 다시 해 보는 사이에 이어진다", async () => { const r = await run({ mode: "refuse", until: far(), tickMs: 15_000, reply: () => given() }); assert.equal(r.result.result.is_error, false, JSON.stringify(r.result.result)); assert.equal(r.result.result.text, "끝 SEAT-2"); assert.ok(r.log.swaps[0]![1] < 700, `늦었다 ${r.log.swaps[0]![1]}ms`); }),
    t("K4 못 받으면 하던 일은 그대로 두고, 잠시 뒤에만 다시 청한다", async () => { const r = await run({ until: soon(), ms: 1200, reply: () => ({}) }); assert.equal(r.asks, 1, "20초 안에 또 청했다"); assert.deepEqual(r.log.swaps, []); assert.equal(r.result.result.text, "끝 SEAT-1"); }),
    t("K5 줄 토큰이 없다고 하면 기다리지 않고 인증 실패로 끝난다 — 그 까닭으로 다음 계정으로 잇는다", async () => { const at = Date.now(), r = await run({ mode: "refuse", until: far(), reply: () => ({ token_gone: true }) }); assert.equal(r.result.result.is_error, true); assert.match(r.result.result.text, /authenticate/); assert.ok(Date.now() - at < 6000); assert.deepEqual(r.log.said, ["할 일"]); }),
    t("K9 ★ 새 토큰이 늦어 턴이 실패해도, 받을 때까지 기다렸다가 같은 대화를 잇는다 — 앞 턴의 실패는 결과가 아니다", async () => { const r = await run({ mode: "refuse", until: far(), reply: (n) => (n < 4 ? {} : given()) }); assert.equal(r.result.result.is_error, false, JSON.stringify(r.result.result)); assert.equal(r.result.result.text, "끝 SEAT-2"); assert.deepEqual(r.log.said, ["할 일", CARRY_ON]); assert.equal(r.log.swaps.length, 1); assert.ok(r.log.swaps[0]![1] > 1500, "턴이 실패하기 전에 받았다 — 이 시험이 보려는 것이 아니다"); }),
    t("K10 거절당한 그 토큰만 되풀이해 오면 오래 기다리지 않는다", async () => { const at = Date.now(), r = await run({ mode: "refuse", until: far(), reply: () => given("SEAT-1") }); assert.equal(r.result.result.is_error, true); assert.deepEqual(r.log.swaps, [], "같은 토큰을 다시 넣었다"); assert.deepEqual(r.log.said, ["할 일"]); assert.ok(Date.now() - at < 12_000, `${Date.now() - at}ms`); }),
    t("K11 다른 까닭으로 실패한 턴은 잇지 않는다", async () => { const r = await run({ mode: "break", until: far(), reply: () => given() }); assert.equal(r.result.result.is_error, true); assert.equal(r.asks, 0); assert.deepEqual(r.log.said, ["할 일"]); }),
    t("K12 ★ 기다리는 사이 온 말의 턴도 실패한다 — 잇는 말은 한 번만 넣는다", async () => { let sent = false; const r = await run({ mode: "refuse", until: far(), reply: (n) => (n < 6 ? {} : given()), tick: (_n, asks) => (asks >= 4 && !sent ? ((sent = true), { inputs: [{ id: 7, text: "추가" }] }) : {}) }); assert.equal(r.result.result.is_error, false, JSON.stringify(r.result.result)); assert.deepEqual(r.log.said, ["할 일", "추가", CARRY_ON]); assert.equal(r.ticks.at(-1)!.hold, undefined, "이어진 뒤에도 말을 막는다"); assert.ok(r.ticks.filter((x) => x.renew).every((x) => x.hold === true)); }),
    t("K13 ★ 새 토큰이 들어간 뒤 다른 까닭(한도)으로 실패했으면 잇지 않는다 — 다음 계정으로 넘어갈 일이다", async () => { const r = await run({ mode: "limit", until: far(), reply: () => given() }); assert.equal(r.log.swaps.length, 1); assert.match(r.result.result.text, /hit your limit/); assert.deepEqual(r.log.said, ["할 일"]); }),
    t("K6 ★ 토큰은 하네스의 env · 인자에 없고, 박동과 결과에도 실리지 않는다", async () => { const r = await run({ until: soon(), ms: 700, reply: () => given() }); assert.equal(r.log.leaks, 0); assert.ok(!r.log.env.includes("CLAUDE_CODE_OAUTH_TOKEN") && !r.log.env.includes(TOKEN_UNTIL_ENV), r.log.env.join()); assert.ok(!JSON.stringify([r.ticks, { ...r.result, result: null, tail: null }]).includes("SEAT-")); }),
    t("K7 입력을 열어 두지 않은 작업은 청하지 않는다", async () => { const r = await run({ live: false, until: soon(), reply: () => given() }); assert.equal(r.asks, 0); assert.equal(r.log.first, "SEAT-1"); }),
    t("K8 받은 토큰이 또 끝나 가도 곧바로 다시 청하지 않는다(20초)", async () => { let n = 1; const r = await run({ mode: "", until: soon(), ms: 700, reply: () => given(`SEAT-${++n}`, soon()) }); assert.equal(r.asks, 1); assert.equal(r.log.swaps.length, 1); }),
  ]);
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
console.log(`runner-token.test: ${pass} passed`);
