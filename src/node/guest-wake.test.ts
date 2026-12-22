// #6707 — 꺼 둔 격리 실행을 깨우면, 무엇을 할 수 있는지까지 들은 다음에 일을 시킨다.
//  붙기만 하고 hello 가 아직이면 옛 노드로 보인다. 그때 새 세션을 열면 첫 지시가 옛 길로 가고, 세션을 옮기는 요청은 거절된다(2026-12-23 QA에서 «쉬는 중» 인 컴퓨터를 골라 실측).
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import WebSocket from "ws";
import { ensureGuestAwake, wakeGuest } from "./guest.js";
import { nodeOnline, nodeSupports, setupNodeUpgrade } from "./registry.js";
import { NODE_WS_PATH, PROTO_VER } from "./protocol.js";
import type { OrgNode } from "./store.js";
import { subscribeNotify } from "../v6/notify-bus.js";
import { hereSlug } from "../v6/notify-scope.js";
import { itemsPool } from "../db/client.js";

const pool = itemsPool as unknown as { query: (sql: string, args?: unknown[]) => Promise<unknown> }, real = pool.query, db = process.env.ITEMS_DATABASE_URL;
const server = http.createServer(), sockets: WebSocket[] = [], pause = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
let joining = "", calls = 0;
test.before(async () => {
  process.env.ITEMS_DATABASE_URL = "postgres://127.0.0.1:1/none";
  pool.query = async (sql) => ({ rowCount: 1, rows: sql.includes("n.token_hash = $1") ? [{ id: joining, kind: "member", owner_member: "kim", tok_label: `node:${joining}`, tok_scopes: [] }] : [] });
  setupNodeUpgrade(server); await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
});
test.after(() => { for (const s of sockets) s.terminate(); server.close(); pool.query = real; if (db === undefined) delete process.env.ITEMS_DATABASE_URL; else process.env.ITEMS_DATABASE_URL = db; });

const guest = (id: string, state = "idle"): OrgNode => ({ id, owner_member: "kim", enabled: true, guest: { device: "a".repeat(16), os: "win32", state, reason: null, at: new Date().toISOString() } }) as unknown as OrgNode;
async function join(id: string): Promise<WebSocket> {
  joining = id; const ws = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}${NODE_WS_PATH}`, { headers: { authorization: "Bearer lvk_test" } }); sockets.push(ws);
  await new Promise((ok, no) => { ws.once("open", ok); ws.once("error", no); }); for (let i = 0; !nodeOnline(id) && i < 100; i++) await pause(10);
  assert.equal(nodeOnline(id), true); return ws;
}
const hello = (ws: WebSocket) => ws.send(JSON.stringify({ t: "hello", ver: PROTO_VER, agentVer: "test", platform: "linux", caps: ["create", "injectFirstPrompt"], harnesses: ["claude"] }));
/** 이 컴퓨터의 앱이 깨우라는 말을 듣고 있다. */
const app = (id: string, up: () => Promise<void>) => subscribeNotify([{ ws: hereSlug(), member: "kim", label: { slug: hereSlug(), name: "", current: true, via: "same" } }], (ev) => { const e = ev as { type: string; kind?: string; node?: string }; if (e.type === "device" && e.kind === "wake" && e.node === id) { calls++; void up(); } });

test("★ 붙은 것만으로 돌아오지 않는다. 할 수 있는 일을 알려 온 다음에 돌아온다", async () => {
  const id = "guest-wake-1"; let said = 0, ws: WebSocket | undefined; calls = 0;
  const a = app(id, async () => { ws = await join(id); await pause(700); said = Date.now(); hello(ws); });
  assert.equal(await wakeGuest(guest(id)), true); a.close();
  assert.ok(said, "hello 가 오기 전에 돌아왔다"); assert.equal(nodeSupports(id, "injectFirstPrompt"), true); assert.equal(calls, 1);
});
test("★ 방금 붙어 아직 알려 오지 않은 컴퓨터는 다시 깨우지 않고 기다린다", async () => {
  const id = "guest-wake-2", ws = await join(id); calls = 0; const a = app(id, async () => {});
  setTimeout(() => hello(ws), 500); assert.equal(nodeSupports(id, "injectFirstPrompt"), false);
  assert.equal(await ensureGuestAwake(guest(id, "ready")), true); a.close(); assert.equal(nodeSupports(id, "injectFirstPrompt"), true); assert.equal(calls, 0);
  const t = Date.now(); assert.equal(await ensureGuestAwake(guest(id, "ready")), true); assert.ok(Date.now() - t < 100, "이미 쓸 수 있는데 기다렸다");
});
test("붙고도 알려 오지 않으면 시간이 지난 뒤 깨우지 못했다고 한다", async () => { const id = "guest-wake-3"; await join(id); assert.equal(await wakeGuest(guest(id), 600), false); });
test("앱이 듣고 있지 않으면 바로 까닭을 말한다", async () => {
  const id = "guest-wake-4", t = Date.now(); assert.equal(await wakeGuest(guest(id)), false);
  await assert.rejects(ensureGuestAwake(guest(id)), (e: { status?: number }) => e.status === 409); assert.ok(Date.now() - t < 1000);
});
