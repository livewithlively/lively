// #6707 — 앱이 게스트를 껐다고 알리면 그 안의 세션은 끝난 것이다. 화면이 꺼진 노드에 재연결만 되풀이하지 않고 «이어 열기» 로 가야 한다.
import assert from "node:assert/strict";
import test from "node:test";
import { guestStopped, reportGuest, GUEST_STATES, type GuestInfo } from "./guest.js";
import { hydrateNodeStates, nodeCanAttach, nodeSessionGone, nodeSessionsFor } from "./registry.js";
import { itemsPool } from "../db/client.js";

const pool = itemsPool as unknown as { query: (sql: string, args: unknown[]) => Promise<unknown> }, real = pool.query;
test.after(() => { pool.query = real; });
const SESSION = { id: "box-kim-1", owner: "kim", invites: [], label: "일하던 세션", harness: "shell", kind: "human" };
let nodes = 0;
/** 게스트 노드 하나가 세션을 둔 채 끊겨 있다. 서버에는 마지막으로 본 목록이 남아 있다. */
async function left() {
  const id = `guest-${String(++nodes).padStart(16, "0")}`, saved: unknown[][] = [], info: GuestInfo = { device: "a".repeat(16), os: "win32", state: "ready", reason: null, at: new Date().toISOString() };
  pool.query = async (sql, args) => {
    if (sql.includes("UPDATE org_node SET guest")) return { rowCount: 1, rows: [{ enabled: true, guest: { ...info, ...JSON.parse(String(args[2])) } }] };
    if (sql.includes("INSERT INTO org_node_state")) { saved.push(args); return { rowCount: 1, rows: [] }; }
    return { rowCount: 1, rows: [{ node_id: id, reported_at: new Date(), sessions: [SESSION] }] };
  };
  await hydrateNodeStates();
  return { id, saved, listed: () => nodeSessionsFor("kim").some((s) => s.node?.id === id), report: (state: string, reason: string | null = null) => reportGuest("kim", id, { state, reason }) };
}

test("★ 끊긴 것만으로는 끝났다고 하지 않는다. 껐다고 알려 오면 목록에서 빼고 «끝났다» 고 답한다", async () => {
  const x = await left();
  assert.equal(x.listed(), true); assert.equal(await nodeSessionGone(x.id, SESSION.id), null); assert.deepEqual(await nodeCanAttach(x.id, SESSION.id, "kim"), { ok: false, code: 4462, reason: "node-offline" });
  await x.report("idle");
  assert.equal(x.listed(), false); assert.equal(await nodeSessionGone(x.id, SESSION.id), true); assert.deepEqual(await nodeCanAttach(x.id, SESSION.id, "kim"), { ok: false, code: 4410, reason: "session-gone" });
  //  서버가 다시 떠도 되살아나지 않게 저장한 목록도 비운다. 앱은 몇 분마다 같은 상태를 다시 알리므로 한 번만 쓴다.
  assert.equal(x.saved.length, 1); assert.equal(x.saved[0]![2], "[]"); await x.report("idle"); assert.equal(x.saved.length, 1);
});
test("★ 컴퓨터가 잠들었거나 준비 중이면 세션을 그대로 둔다. 멈춰 있을 뿐이다", async () => {
  for (const [state, reason] of [["ready", null], ["preparing", "starting"], ["off", "sleeping"]] as const) { const x = await left(); await x.report(state, reason); assert.equal(x.listed(), true, `${state}/${reason}`); assert.equal(await nodeSessionGone(x.id, SESSION.id), null); assert.equal(x.saved.length, 0); }
});
test("꺼진 상태는 모두 센다", () => {
  const g = (state: GuestInfo["state"], reason: string | null = null) => guestStopped({ device: "a".repeat(16), os: "darwin", state, reason, at: "" });
  assert.deepEqual(GUEST_STATES.filter((s) => g(s)), ["idle", "needs-consent", "needs-reboot", "unsupported", "off"]); for (const r of ["quit", "disabled", "start-failed", "disk-damaged", "signed-out"]) assert.equal(g("off", r), true, r);
});
