// #6707 — 앱이 게스트를 껐다고 알리면 그 안의 세션은 끝난 것이다. 화면이 꺼진 노드에 재연결만 되풀이하지 않고 «이어 열기» 로 가야 한다.
import assert from "node:assert/strict";
import test from "node:test";
import { guestEnded, guestStopped, reportGuest, GUEST_STATES, type GuestInfo } from "./guest.js";
import { hydrateNodeStates, nodeCanAttach, nodeSessionGone, nodeSessionsFor } from "./registry.js";
import { itemsPool } from "../db/client.js";

const pool = itemsPool as unknown as { query: (sql: string, args: unknown[]) => Promise<unknown> }, real = pool.query;
test.after(() => { pool.query = real; });
const SESSION = { id: "box-kim-1a2b3c4d", owner: "kim", invites: [], label: "일하던 세션", harness: "shell", kind: "human" };
const OFFLINE = { ok: false, code: 4462, reason: "node-offline" }, GONE = { ok: false, code: 4410, reason: "session-gone" };
let nodes = 0;
/** 노드 하나가 세션을 둔 채 끊겨 있다. 서버에는 마지막으로 본 목록이 남아 있다(기억이 없는 서버면 hydrate 하지 않는다). */
async function left(o: { id?: string; forgot?: boolean } = {}) {
  const id = o.id ?? `guest-${String(++nodes).padStart(16, "0")}`; let guest: GuestInfo = { device: "a".repeat(16), os: "win32", state: "ready", reason: null, at: new Date().toISOString() }, stored: unknown[] = [SESSION];
  pool.query = async (sql, args) => {
    if (sql.includes("UPDATE org_node SET guest")) { guest = { ...guest, ...JSON.parse(String(args[2])) }; return { rowCount: 1, rows: [{ enabled: true, guest }] }; }
    if (sql.includes("org_session_assets")) return { rowCount: 0, rows: [] };   // 담당을 바꾸는 중인 대화가 아니다
    if (sql.includes("FROM org_node WHERE id=$1")) return { rowCount: 1, rows: args[0] === id ? [{ id, guest: o.id ? null : guest }] : [] };
    if (/^\s*SELECT[^]*org_session_state/.test(sql)) return { rowCount: 1, rows: [{ id: SESSION.id, session_id: SESSION.id, owner: "kim", node_id: id, invites: [], root_key: "shared" }] };
    if (sql.startsWith("UPDATE org_node_state SET sessions='[]'")) { assert.equal(args[0], id); stored = []; return { rowCount: 1, rows: [] }; }
    return { rowCount: 1, rows: [{ node_id: id, reported_at: new Date(), sessions: stored }] };
  };
  if (!o.forgot) await hydrateNodeStates();
  return { id, stored: () => stored, listed: () => nodeSessionsFor("kim").some((s) => s.node?.id === id), attach: () => nodeCanAttach(id, SESSION.id, "kim"), report: (state: string, reason: string | null = null) => reportGuest("kim", id, { state, reason }) };
}

test("★ 끊긴 것만으로는 끝났다고 하지 않는다. 껐다고 알려 오면 목록에서 빼고 «끝났다» 고 답한다", async () => {
  const x = await left(); assert.equal(x.listed(), true); assert.equal(await nodeSessionGone(x.id, SESSION.id), null); assert.deepEqual(await x.attach(), OFFLINE);
  await x.report("idle"); assert.equal(x.listed(), false); assert.equal(await nodeSessionGone(x.id, SESSION.id), true); assert.deepEqual(await x.attach(), GONE);
  assert.deepEqual(x.stored(), [], "서버가 다시 뜨면 끝난 세션이 되살아나 보인다");
});
test("★ 서버가 다시 떠 기억이 없어도, 앞서 껐다고 적어 둔 게스트의 세션은 끝났다고 답한다", async () => {
  const x = await left({ forgot: true }); await x.report("off", "quit"); assert.deepEqual(x.stored(), []); assert.deepEqual(await x.attach(), GONE); assert.equal(await nodeSessionGone(x.id, SESSION.id), true);
});
test("★ 꺼진 게스트의 세션에 말을 보내면 «나중에 다시» 가 아니라 «멈춘 세션» 이라고 답한다. 화면이 그 말을 들고 다시 연다", async () => {
  const { deliverPromptForMember } = await import("../terminal/deliver-prompt.js"), said = (x: { id: string }) => deliverPromptForMember(SESSION.id, "kim", "이어서 해 줘").then(() => null, (e: { status: number; body?: unknown }) => [e.status, e.body, x.id && ""]);
  const x = await left({ forgot: true }); await x.report("idle"); assert.deepEqual((await said(x))?.slice(0, 2), [409, { stopped: true, canRevive: true, moved: false }]);
  const y = await left({ forgot: true }); await y.report("off", "sleeping"); assert.deepEqual((await said(y))?.slice(0, 2), [409, { stopped: false }], "잠든 컴퓨터의 세션을 끝났다고 한다");
});
test("★ 컴퓨터가 잠들었거나 준비 중이면 세션을 그대로 둔다. 멈춰 있을 뿐이다", async () => {
  for (const [state, reason] of [["ready", null], ["preparing", "starting"], ["off", "sleeping"]] as const) { const x = await left(); await x.report(state, reason); assert.equal(x.listed(), true, `${state}/${reason}`); assert.deepEqual(await x.attach(), OFFLINE); assert.equal(await nodeSessionGone(x.id, SESSION.id), null); assert.equal(x.stored().length, 1); }
});
test("직접 도는 컴퓨터는 끊겨도 종전처럼 «모른다» 고 답한다", async () => { const x = await left({ id: "macmini" }); assert.deepEqual(await x.attach(), OFFLINE); assert.equal(await nodeSessionGone(x.id, SESSION.id), null); });
test("꺼진 상태는 모두 센다", () => {
  const g = (state: GuestInfo["state"], reason: string | null = null) => guestStopped({ device: "a".repeat(16), os: "darwin", state, reason, at: "" });
  assert.deepEqual(GUEST_STATES.filter((s) => g(s)), ["idle", "needs-consent", "needs-reboot", "unsupported", "off"]); for (const r of ["quit", "disabled", "start-failed", "disk-damaged", "signed-out"]) assert.equal(g("off", r), true, r);
});
test("끝난 격리 실행은 지웠거나 껐다고 알려 온 것뿐이다. 잠든 것과 연결만 끊긴 것은 그 안의 세션이 살아 있다", () => {
  const id = "guest-00000000000000ab", at = (state: GuestInfo["state"], reason: string | null = null) => ({ guest: { device: "a".repeat(16), os: "darwin", state, reason, at: "" } }), ended = (node: { guest: unknown } | undefined, online = false, who = id) => guestEnded(who, node as never, online);
  assert.deepEqual([ended(at("idle")), ended(at("off", "quit")), ended(undefined)], [true, true, true]);
  assert.deepEqual([ended(at("off", "sleeping")), ended(at("ready")), ended(at("preparing", "starting")), ended(at("idle"), true)], [false, false, false, false]);
  assert.deepEqual([ended(undefined, false, "macmini"), ended(undefined, false, "guest-room-pc"), ended({ guest: null })], [false, false, false], "격리 실행이 아닌 컴퓨터");
});
