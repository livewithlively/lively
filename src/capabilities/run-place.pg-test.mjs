// 실행이 도는 컴퓨터를 보고 바꾸는 도구(#6704) — 누가 볼 수 있고 어느 컴퓨터를 고를 수 있나. **실제 Postgres 필요**(node scripts/run-tests.mjs --pg).
// 옮기는 절차는 agent-runtime/run-move.pg-test 가 본다. 여기서는 청이 거기까지 닿기 전에 걸러야 할 것을 진짜 표로 잰다. 남의 개인 컴퓨터에서 셸이 돌면 안 된다.
const DIST = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
if (!process.env.ITEMS_DATABASE_URL) { console.error("ITEMS_DATABASE_URL 이 필요하다(실 Postgres)"); process.exit(2); }
const { itemsPool } = await import(`${DIST}/db/client.js`), { registry } = await import(`${DIST}/capabilities/index.js`), X = await import(`${DIST}/agent-runtime/examples.js`);
const { bindTransferBackend } = await import(`${DIST}/agent-runtime/transfer-control.js`), { currentWorkspaceId } = await import(`${DIST}/agent-runtime/ports.js`);
const J = JSON.stringify, P = "__run_place_", AG = "run-place-ag";
let pass = 0, fail = 0;
const chk = (n, c, why = "") => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${typeof why === "string" ? why : J(why)}`); } };
const sql = async (s, a = []) => (await itemsPool.query(s, a)).rows, id = async (s, a) => Number((await sql(`${s} RETURNING id`, a))[0].id);
const errOf = async (p) => { try { await p; return null; } catch (e) { return [e.status, e.body?.code]; } };
const U = (m, o = {}) => ({ userId: P + m, email: "", scopes: ["memory", "context", "items"], projects: ["*"], ...o });
const alice = U("alice"), bob = U("bob"), carol = U("carol"), admin = U("admin", { scopes: ["admin", "memory", "context", "items"] });
const web = { source: "rest" }, person = (u) => ({ ...u, tokenSource: "session" });   // 화면에서 누른 사람
const call = (name, input, user, ctx = { source: "mcp" }) => registry.get(name).handler(input, user, ctx);
const clean = async () => {
  const runs = `SELECT id FROM org_agent_run WHERE conversation_id IN (SELECT id FROM org_agent_conversation WHERE installation_id LIKE '${P}%')`;
  await sql(`DELETE FROM org_execution_transfer WHERE run_ref IN (SELECT 'r'||id FROM (${runs}) x)`); await sql(`DELETE FROM org_agent_job WHERE requester LIKE '${P}%'`); await sql(`DELETE FROM org_agent_run_segment WHERE run_id IN (${runs})`);
  await sql(`DELETE FROM org_agent_run WHERE id IN (${runs})`); await sql(`DELETE FROM org_agent_conversation WHERE installation_id LIKE '${P}%'`); await sql(`DELETE FROM org_node WHERE id LIKE '${P}%'`); await sql("DELETE FROM agent WHERE key=$1", [AG]);
};
try {
  await clean();
  const node = (n, owner, shared = false) => sql("INSERT INTO org_node(id, name, owner_member, shared) VALUES ($1,$2,$3,$4)", [P + n, n, owner.userId, shared]);
  await node("home", bob); await node("alices", alice); await node("carols", carol); await node("team", carol, true);
  await sql("INSERT INTO agent(key, name, sponsor_member, created_by, run_setup) VALUES ($1,'시험',$2,$2,$3::jsonb)", [AG, bob.userId, J({ node: P + "home" })]);
  const conv = await id("INSERT INTO org_agent_conversation(system, installation_id, conversation_key, audience) VALUES ('slack',$1,'k',$2::jsonb)", [P + "inst", J(X.D1)]);
  let session = "";
  const talk = async (o = {}) => {
    const actor = { system: "slack", externalId: "S-alice", kind: "person", memberId: alice.userId, standing: "member", assurance: "proven" };
    const run = await id(`INSERT INTO org_agent_run(conversation_id, requester, requester_key, requester_member, mode, audience, asked_agent, prompt, state, agent, identity, account, ended_at) VALUES ($1,$2::jsonb,'slack:S-alice',$3,'personal',$4::jsonb,$5,'해 줘','running',$6::jsonb,$7::jsonb,'{"kind":"workspace_key"}'::jsonb,$8)`,
      [conv, J({ trigger: "message", actor }), alice.userId, J(X.D1), AG, J({ key: AG, name: "시험", home: "own" }), J({ memberId: P + "agent" }), o.ended ? new Date() : null]);
    const seg = await id("INSERT INTO org_agent_run_segment(run_id, n, why, state, executor) VALUES ($1,1,'start','running','agent-job')", [run]);
    const job = await id("INSERT INTO org_agent_job(status, requester, account_kind, account_member, cwd, prompt, timeout_sec, label, started_at, run_segment, node_id) VALUES ('running',$1,'api_key',$1,'/work','해 줘',600,'시험',now(),$2,$3)", [alice.userId, seg, P + "home"]);
    await sql("UPDATE org_agent_job SET session_id=$2 WHERE id=$1", [job, session = `job-${job}-0a1b2c3d`]); return "r" + run;
  };
  const done = await talk({ ended: true }), open = await talk(), ref = "conversation:" + open;
  // 옮기는 절차의 자리에는 고른 것만 받아 적는 상대를 둔다.
  const asked = [], seat = (n, o = {}) => ({ workspace: currentWorkspaceId(), place: n ? { kind: "node", id: P + n } : { kind: "central" }, os: "linux", tools: [], harnesses: ["claude"], online: true, isolated: !n || n === "home", availableCpus: 8, availableMb: 8192, ...o });
  const seats = () => [seat(null, asked.shut ? { blocked: "no-seat" } : {}), seat("home"), seat("alices"), seat("carols"), seat("team")];
  const attempt = async (r) => ({ workspace: currentWorkspaceId(), conversation: "c" + conv, run: r, attempt: session, place: { kind: "node", id: P + "home" }, identity: P + "agent", account: "a", audience: "b", harness: "claude" });
  bindTransferBackend(() => ({ now: Date.now, later: () => {}, resolve: async (r) => (r === open ? attempt(r) : null), current: async () => "active", allowed: async () => true, seats: async () => seats(), relayAvailable: async () => false, resizeAvailable: async () => false,
    reserve: async (a) => { asked.push(a.place.id ?? "central"); return { id: P + a.attempt, attempt: a.attempt, place: a.place, expiresAt: Date.now() + 60_000 }; }, valid: async () => true, release: async () => {}, checkpoint: async () => null, stop: async () => "gone", start: async () => "refused", status: async () => "gone" }));
  const ids = (v) => v.choices.map((c) => (c.place.id ?? "central").replace(P, "")).sort(), move = (to, user, ctx) => call("run_move", { ref, to: to === "central" ? to : P + to }, user, ctx);

  const mine = await call("run_place", { ref }, alice);
  chk("P1 맡긴 사람은 지금 자리와, 함께 쓰는 것 · 본인 것 · 에이전트에 정해 둔 것 · 중앙만 본다", mine.place.id === P + "home" && J(ids(mine)) === J(["alices", "central", "home", "team"]), ids(mine));
  chk("P2 책임자와 관리자도 볼 수 있지만 남의 개인 컴퓨터는 누구에게도 보이지 않는다", J(ids(await call("run_place", { ref }, bob))) === J(["central", "home", "team"]) && J(ids(await call("run_place", { ref }, admin))) === J(["central", "home", "team"]));
  chk("P3 그 밖의 사람 · 끝난 실행 · 다른 길의 실행 · 도는 에이전트의 자격은 거절한다", J([await errOf(call("run_place", { ref }, carol)), await errOf(call("run_place", { ref: "conversation:" + done }, alice)), await errOf(call("run_place", { ref: "node:1" }, alice)),
    await errOf(call("run_place", { ref }, { ...alice, run: { runId: open } })), await errOf(move("central", { ...alice, appId: "crm" }))]) === J([[404, "no_such_run"], [409, "ended"], [409, "cannot_move"], [403, "person_only"], [403, "person_only"]]));
  chk("P4 남의 개인 컴퓨터는 번호를 알아도 고르지 못한다. 사람이 눌러도 같다", J([await errOf(move("carols", alice)), await errOf(move("carols", person(alice), web)), await errOf(move("alices", person(bob), web))]) === J(Array(3).fill([404, "no_such_node"])));
  chk("P5 AI 는 중앙과 정해 둔 컴퓨터만 고른다. 본인의 컴퓨터라도 사람이 화면에서 골라야 한다", J([await errOf(move("alices", alice)), await errOf(move("team", alice))]) === J(Array(2).fill([403, "human_only"])) && !asked.length, asked);
  chk("P6 이미 도는 자리와 고를 수 없는 자리는 까닭과 함께 거절한다", J(await errOf(move("home", person(alice), web))) === J([409, "here"]) && (asked.shut = true) && J(await errOf(move("team", person(alice), web))) === "null" && asked.splice(0).length === 1, asked);
  await call("run_move", { ref, cancel: true }, alice); asked.shut = false;
  const picked = await move("alices", person(alice), web);
  chk("P7 사람이 고르면 옮기기로 하고, 떠나기 전에는 그만둘 수 있다", picked.status === "reserved" && J(asked) === J([P + "alices"]) && (await call("run_place", { ref }, alice)).move?.to.id === P + "alices" && (await call("run_move", { ref, cancel: true }, alice)).ok === true && (await call("run_place", { ref }, alice)).move === null, { picked, asked });
  //  지금 컴퓨터가 꺼져 있고(이 시험의 노드는 붙은 적이 없다) 저장해 둔 지점도 없으면 중앙에서 이을 수 없다. 그 까닭을 말한다.
  chk("P8 꺼진 컴퓨터의 실행은 저장해 둔 것이 있을 때만 중앙에서 잇는다", J(await errOf(move("central", person(alice), web))) === J([409, "unconfirmed"]));
  chk("P9 어디로 옮길지 없으면 되묻는다", J(await errOf(call("run_move", { ref }, alice))) === J([400, "bad_input"]));
} catch (e) { fail++; console.error("FAIL 시험이 멈췄다", e); }
finally { await clean().catch(() => {}); await itemsPool.end().catch(() => {}); }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
