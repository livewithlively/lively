import assert from "node:assert/strict";
import { itemsPool } from "../db/client.js";
import { currentTenant, withTenant } from "../org/tenant-context.js";
import { listReapSessionStates, listSessionStatesForDisplay, updateSessionStateMeta } from "./session-state.js";
import { backfillSessionStates } from "./session-state-backfill.js";
import { listRestorableSessions } from "../terminal/sessions.js";

const a = { id: "a", slug: "a" }, b = { id: "b", slug: "b" };
let queries = 0, reaper = 0, ids = 0, fail = false;
let first: (() => void) | undefined;
const gate = new Promise<void>(resolve => { first = resolve; });
const calls: string[] = [];
(itemsPool as unknown as { query: unknown }).query = async (sql: string) => {
  const q = sql.replace(/\s+/g, " ").trim();
  if (q.startsWith("UPDATE org_session_state SET invites=")) return { rows: [] };
  if (!q.includes("FROM org_session_state WHERE superseded_by IS NULL")) throw new Error("unrelated query");
  if (q.startsWith("SELECT id FROM")) { ids++; return { rows: [{ id: "live" }] }; }
  if (q.startsWith("SELECT id, kind, claude_session_id FROM")) { reaper++; return { rows: [] }; }
  queries++;
  const tenant = currentTenant()?.id;
  calls.push(tenant ?? "single");
  if (queries === 1) await gate;
  if (fail) throw new Error("query failed");
  const cols = q.slice(7, q.indexOf(" FROM")).split(", ");
  const project = (row: Record<string, unknown>) => Object.fromEntries(cols.map(k => [k, row[k]]));
  return { rows: [
    project({ id: "old", owner: "kim", created: "20", dir: "/personal", invites: [] }),
    project({ id: tenant, owner: "lee", created: "10", last_busy: "30", dir: "/personal", invites: ["kim"],
      stop_note: { why: "done", at: 20 }, node_id: "node-a", claude_session_id: "conv", exited_at: new Date(0) }),
  ] };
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
