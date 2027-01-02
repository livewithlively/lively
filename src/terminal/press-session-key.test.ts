// #6707 — 사람의 컴퓨터(격리 실행 포함)에서 도는 세션을 화면의 [멈추기]로 멈춘다. 종전에는 «터미널에서 직접 눌러 주세요» 로 거절하고 턴은 계속 돌았다.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import testAll from "node:test";
import WebSocket from "ws";

// 이 서버의 tmux 에는 그 세션이 없다. 시험이 이 컴퓨터의 tmux 유무에 좌우되지 않게 그렇게 답하는 것을 둔다.
const dir = mkdtempSync(join(tmpdir(), "press-")); process.env.TMUX_BIN = join(dir, "tmux"); writeFileSync(process.env.TMUX_BIN, "#!/bin/sh\necho \"can't find session: x\" >&2; exit 1\n", { mode: 0o755 });
const { pressSessionKey } = await import("./chat-routes.js"), { nodeOfSession, setupNodeUpgrade } = await import("../node/registry.js"), { NODE_WS_PATH, PROTO_VER } = await import("../node/protocol.js"), { itemsPool } = await import("../db/client.js");
const test = Object.assign((name: string, fn: () => Promise<void>) => testAll(name, { skip: process.platform === "win32" }, fn), { before: testAll.before, after: testAll.after });

const pool = itemsPool as unknown as { query: (sql: string, args?: unknown[]) => Promise<unknown> }, real = pool.query, db = process.env.ITEMS_DATABASE_URL;
const server = http.createServer(), sockets: WebSocket[] = [], pause = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
let joining = "", n = 0, lag = 0;
test.before(async () => {
  process.env.ITEMS_DATABASE_URL = "postgres://127.0.0.1:1/none";
  pool.query = async (sql) => { const ms = lag; lag = 0; if (ms) await pause(ms); return { rowCount: 1, rows: sql.includes("n.token_hash = $1") ? [{ id: joining, kind: "member", owner_member: "kim", tok_label: `node:${joining}`, tok_scopes: [] }] : [] }; };
  setupNodeUpgrade(server); await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  await import("../agent-runtime/execution-watch.js");   // 첫 멈춤이 불러오는 것. 바쁜 기계에서는 그동안 tmux 답이 5초를 넘겨 다음 누름이 403 이 됐다
});
test.after(() => { rmSync(dir, { recursive: true, force: true }); for (const s of sockets) s.terminate(); server.close(); pool.query = real; if (db === undefined) delete process.env.ITEMS_DATABASE_URL; else process.env.ITEMS_DATABASE_URL = db; });

type Asked = { op: string; args: Record<string, unknown> };
/** 그 사람의 컴퓨터 하나. 세션 하나가 돌고, 서버가 시킨 일을 적어 두고 정한 답을 준다. */
async function pc(answer: unknown, o: { caps?: string[]; harness?: string } = {}) {
  const node = `press-node-${++n}`, id = `box-kim-${String(n).padStart(8, "0")}`, asked: Asked[] = [];
  joining = node; const ws = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}${NODE_WS_PATH}`, { headers: { authorization: "Bearer lvk_test" } }); sockets.push(ws);
  ws.on("message", (raw) => { const m = JSON.parse(String(raw)); if (m.t !== "req") return; asked.push({ op: m.op, args: m.args }); if (m.op === "outboxStep" && answer !== "silent") ws.send(JSON.stringify(answer instanceof Error ? { t: "res", id: m.id, ok: false, error: answer.message } : { t: "res", id: m.id, ok: true, data: answer })); });
  await new Promise((ok, no) => { ws.once("open", ok); ws.once("error", no); });
  ws.send(JSON.stringify({ t: "hello", ver: PROTO_VER, agentVer: "test", platform: "linux", caps: o.caps ?? ["list", "gone", "outboxStep"], harnesses: ["claude"] }));
  ws.send(JSON.stringify({ t: "state", sessions: [{ id, owner: "kim", invites: [], label: "일", harness: o.harness ?? "claude", kind: "human" }] }));
  for (let i = 0; nodeOfSession(id) !== node && i < 200; i++) await pause(10);
  return { id, node, ws, steps: () => asked.filter((a) => a.op === "outboxStep").map((a) => a.args), press: (who = "kim", action: "approve" | "deny" | "interrupt" = "interrupt") => pressSessionKey(id, who, action).then((k) => k, (e: { status: number; message: string }) => [e.status, e.message]) };
}

test("★ 그 컴퓨터에 키 하나를 보낸다. 멈춤과 거부는 Esc, 승인은 Enter 다", async () => {
  const x = await pc({ ok: true }); assert.equal(await x.press(), "Escape"); assert.equal(await x.press("kim", "deny"), "Escape"); assert.equal(await x.press("kim", "approve"), "Enter");
  assert.deepEqual(x.steps(), [{ step: "press", id: x.id, key: "Escape" }, { step: "press", id: x.id, key: "Escape" }, { step: "press", id: x.id, key: "Enter" }]);
});
// #6933. 하네스는 사람이 멈춘 것을 알려 오지 않는다. 거부도 Esc 한 번으로 그 턴을 멈추므로 멈춤과 같이 확인해야 요청이 «실행 중»으로 남지 않는다.
test("★ 멈춤과 거부 뒤에는 그 요청이 정말 멈췄는지 확인한다. 승인 뒤에는 확인하지 않는다", async () => {
  const was = pool.query, looked: unknown[] = [];
  pool.query = (sql, args) => { if (sql.includes("FROM session_run r")) looked.push(args?.[0]); return was(sql, args); };
  try {
    const [yes, no, stop] = [await pc({ ok: true }), await pc({ ok: true }), await pc({ ok: true })];
    await yes.press("kim", "approve"); await no.press("kim", "deny"); await stop.press();
    for (let i = 0; looked.length < 2 && i < 200; i++) await pause(10);
    assert.deepEqual(looked, [no.id, stop.id]);
  } finally { pool.query = was; }
});
test("★ 들어갈 수 없는 사람의 키는 그 컴퓨터에 닿지 않는다", async () => { const x = await pc({ ok: true }); assert.equal((await x.press("lee") as unknown[])[0], 403); assert.deepEqual(x.steps(), []); });
test("★ 이 걸음을 모르는 옛 판이면 누르지 못했다고 하고 터미널을 안내한다", async () => {
  const old = await pc({ ok: false, unsupported: true, reason: "모르는 걸음: press" }), older = await pc({ ok: true }, { caps: ["list", "gone"] });
  for (const x of [old, older]) { const [status, message] = await x.press() as [number, string]; assert.equal(status, 409); assert.match(message, /터미널에서 직접/); }
  assert.deepEqual(older.steps(), []);
});
test("★ 눌렀다고 확인하지 못하면 됐다고 하지 않는다", async () => {
  assert.deepEqual(await (await pc({ ok: false, at: "check", reach: "gone" })).press(), [404, "이미 끝난 세션이라 승인하거나 중단할 수 없습니다."]);
  for (const a of [{ ok: false, at: "check", reach: "unknown" }, { ok: false, at: "key" }, new Error("고장")]) { const [status, message] = await (await pc(a)).press() as [number, string]; assert.equal(status, 503); assert.match(message, /확인한 뒤/); }
});
test("키로 답하지 않는 하네스면 종전처럼 터미널을 안내한다", async () => { const x = await pc({ ok: true }, { harness: "grok" }); assert.equal((await x.press() as unknown[])[0], 409); assert.deepEqual(x.steps(), []); });

// #6844 — 한 세션에 멈춤이 여섯 번 눌린 적이 있다. 첫 번째 뒤의 Esc 는 빈 입력칸에 들어가고, Claude Code 는 그 두 번을 되감기(/rewind)로 받는다.
const escs = (x: { steps: () => Record<string, unknown>[] }) => x.steps().filter((s) => s.key === "Escape").length;
test("★ 한꺼번에 온 멈춤 여섯은 Esc 한 번이다. 조금 뒤에 다시 누른 멈춤은 또 간다", async () => {
  const x = await pc({ ok: true });
  assert.deepEqual(await Promise.all(Array.from({ length: 6 }, () => x.press())), Array(6).fill("Escape")); assert.equal(escs(x), 1);
  await pause(1100); await x.press(); assert.equal(escs(x), 2);
  await x.press(); assert.equal(escs(x), 2, "연달아 누른 것은 같은 멈춤이다");
});
test("★ 먼저 들어왔지만 서버가 밀려 늦게 차례가 온 멈춤은 그새 누른 멈춤으로 친다", async () => {
  const x = await pc({ ok: true });
  lag = 1500; const late = x.press(); await x.press(); assert.equal(escs(x), 1);
  assert.equal(await late, "Escape"); assert.equal(escs(x), 1);
});
test("★ 누르지 못했으면 함께 온 멈춤도 못 눌렀다고 한다. 다음 멈춤은 곧바로 다시 누른다", async () => {
  const x = await pc({ ok: false, at: "key" });
  for (const r of await Promise.all([x.press(), x.press()])) assert.equal((r as unknown[])[0], 503);
  const was = escs(x); await x.press(); assert.equal(escs(x), was + 1);
});
test("승인하고 나서 누른 멈춤은 앞 멈춤에 묻히지 않는다", async () => {
  const x = await pc({ ok: true });
  await x.press(); await x.press("kim", "approve"); await x.press(); assert.equal(escs(x), 2);
});
test("멈춤을 누른 직후의 거부 · 다른 세션의 멈춤은 그대로 간다", async () => {
  const x = await pc({ ok: true }), y = await pc({ ok: true });
  await x.press(); await x.press("kim", "deny"); await y.press(); assert.equal(escs(x), 2); assert.equal(escs(y), 1);
});
