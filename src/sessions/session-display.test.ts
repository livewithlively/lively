import assert from "node:assert/strict";
import { itemsPool } from "../db/client.js";
import { currentTenant, withTenant } from "../org/tenant-context.js";
import { listReapSessionStates, listSessionStatesForDisplay, updateSessionStateMeta } from "./session-state.js";
import { backfillSessionStates } from "./session-state-backfill.js";
import { listRestorableSessions } from "../terminal/sessions.js";

const a = { id: "a", slug: "a" }, b = { id: "b", slug: "b" };
let queries = 0, rowReads = 0, reaper = 0, ids = 0, fail = false;
let first: (() => void) | undefined;
const gate = new Promise<void>(resolve => { first = resolve; });
const calls: string[] = [];
// 묶음 둘짜리 표 — «old» 는 0번, 워크스페이스 이름을 딴 행은 1번 묶음이다. 판 번호(version)가 그 행의 지문이다.
let version = 5;
(itemsPool as unknown as { query: unknown }).query = async (sql: string, params: unknown[] = []) => {
  const q = sql.replace(/\s+/g, " ").trim();
  if (q.startsWith("UPDATE org_session_state SET invites=")) return { rows: [] };
  if (!q.includes("FROM org_session_state WHERE superseded_by IS NULL")) throw new Error("unrelated query");
  if (q.startsWith("SELECT id FROM")) { ids++; return { rows: [{ id: "live" }] }; }
  if (q.startsWith("SELECT id, kind, claude_session_id FROM")) { reaper++; return { rows: [] }; }
  const tenant = currentTenant()?.id;
  if (q.includes("GROUP BY 1")) {   // 묶음마다 지문
    queries++;
    calls.push(tenant ?? "single");
    if (queries === 1) await gate;
    if (fail) throw new Error("query failed");
    return { rows: [{ bucket: 0, mark: "1" }, { bucket: 1, mark: String(version) }] };
  }
  const only = params[0] as number[];   // 지문이 달라진 묶음의 행 · 그 행들의 지문
  const cols = q.slice(7, q.indexOf(" FROM org_session_state")).split(", ");
  const project = (row: Record<string, unknown>) => Object.fromEntries(Object.entries(row).filter(([k]) => k.startsWith("_") || cols.includes(k)));
  const rows = [
    project({ _id: "old", _bucket: 0, _mark: "1", id: "old", owner: "kim", created: "20", dir: "/personal", invites: [] }),
    project({ _id: tenant, _bucket: 1, _mark: String(version), id: tenant, owner: "lee", created: "10", last_busy: "30", dir: "/personal", invites: ["kim"],
      stop_note: { why: "done", at: 20 }, node_id: "node-a", claude_session_id: "conv", exited_at: new Date(0) }),
  ].filter((r) => only.includes(r._bucket as number));
  rowReads += rows.length;
  return { rows };
};
const read = () => withTenant(a, listSessionStatesForDisplay);
const firstReads = Array.from({ length: 10 }, read);
assert.equal(queries, 1);
assert.equal((await withTenant(b, listSessionStatesForDisplay))[0]!.id, "b");
await withTenant(a, listReapSessionStates);
assert.equal(reaper, 1, "회수 판단은 목록 진행 중에도 독립 조회");
await withTenant(a, () => updateSessionStateMeta("old", { invites: [] }));
const fresh = await read();
assert.deepEqual(calls, ["a", "b", "a"]);
assert.deepEqual(fresh.map(s => s.id), ["a", "old"]);
first!();
await Promise.all(firstReads);
rowReads = 0;
const again = await read();
assert.equal(again, await read(), "바뀐 행이 없으면 같은 목록을 준다");
assert.equal(rowReads, 0, "바뀐 행이 없으면 행을 다시 받지 않는다");
version++;
assert.deepEqual((await read()).map(s => s.id), ["a", "old"]);
assert.equal(rowReads, 1, "바뀐 묶음의 행만 다시 받는다");
fail = true;
await assert.rejects(read(), /query failed/);
fail = false;
const userList = (userId: string) => withTenant(a, () =>
  listRestorableSessions({ userId } as Parameters<typeof listRestorableSessions>[0], new Set()));
const before = queries;
const [kim, lee, other] = await Promise.all([userList("kim"), userList("lee"), userList("other")]);
assert.equal(queries, before + 1);
assert.deepEqual(kim.map(s => s.id), ["a", "old"]);
assert.equal(kim[0]!.stopNote, undefined);
assert.equal(kim[0]!.owned, false);
assert.equal(kim[0]!.claudeSessionId, "conv");
assert.equal(kim[0]!.node?.id, "node-a");
assert.ok(kim[0]!.exitedByUser);
assert.equal(lee.length, 1);
assert.equal(lee[0]!.stopNote?.why, "done");
assert.equal(other.length, 0);
const res = await backfillSessionStates({
  listLive: async () => [{
    id: "live", label: "test", harness: "claude", dir: "/personal", autoApprove: false, owner: "kim",
    owned: true, created: 1, attached: false, invites: [], flags: {}, agentState: "idle", projectId: 0,
  }],
  listManaged: async () => [],
});
assert.equal(ids, 1);
assert.equal(res.skipped.hasState, 1);
console.log("session-display: ok");
