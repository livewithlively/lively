// 리더 지정과 검토 결과의 범위·감사를 도구 호출 기준으로 고정한다.
// 실제 검색 권한과 데이터 격리는 agent-memory.pg-test에서 검증한다.
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { itemsPool } from "../../db/client.js";
import { leaderSettings, memoryFeedback, reviewMemory, setLeaderSettings } from "./memory-review.js";
import type { MemoryScope } from "./memory-scope.js";

const liv: MemoryScope = { id:1, key:"liv", member:"agent-1", personal:"", requester:null, run:"leader-run", review:true };
const peer: MemoryScope = { id:2, key:"news", member:"agent-2", personal:"", requester:null, run:"peer-run", review:false };
const request = { target:"news", purpose:"출처 표기 검토" };
const advice = { version:3, observation:"문서의 판을 모릅니다.", suggestion:"작성일을 적어 주세요.", recheck:"다음 주" };
const doc = { id:"15", name:"memory:news", title:"출처 표시", body_md:"공개 전 확인", version:3,
  derived_from:["71"], updated_at:new Date(0), result_count:"1",origin:"memory",pinned:false };

function database(t: TestContext) {
  const state = {
    agents:[{ id:"1", key:"liv", name:"리브", member_id:"agent-1" }, { id:"2", key:"news", name:"소식", member_id:"agent-2" }],
    fallback:"1" as string | null,
    policy:null as null | { leader_id:string; target_ids:string[] | null; version:number },
    live:true, conflict:false, matched:true, evidence:"write-run" as string | null,
    docs:[doc], feedback:[] as { id:string }[], reads:[] as unknown[][], pages:[] as unknown[][],
    audits:[] as unknown[][], tx:[] as string[], previous:null as unknown,
  };
  async function query(sql: string, args: unknown[] = []) {
    const rows = (rs: unknown[]) => ({ rows:rs, rowCount:rs.length });
    if (/^(?:BEGIN|COMMIT|ROLLBACK)$/.test(sql)) { state.tx.push(sql); return rows([]); }
    if (sql.includes("SELECT leader_id,target_ids")) return rows(state.policy ? [state.policy] : []);
    if (sql.includes("SELECT id,key,name,member_id")) return rows(state.agents);
    if (sql.includes("FROM agent_default")) return rows(state.fallback ? [{ agent_id:state.fallback }] : []);
    if (sql.includes("INSERT INTO agent_memory_leadership")) {
      if (state.conflict) return rows([]);
      const [leader_id, target_ids, actor, version] = args as [string, string[] | null, string, number];
      assert.equal(actor, "admin");
      state.policy = { leader_id, target_ids, version:version+1 };
      return rows([{}]);
    }
    if (sql.includes("SELECT r.run_id")) return rows(state.live ? [{ trigger:"schedule" }] : []);
    if (sql.includes("pg_advisory_xact_lock") || sql.includes("SELECT id,detail FROM agent_memory_review")) return rows([]);
    if (sql.includes("FROM pg_attribute")) return rows([{}]);   // 표를 다 고친 뒤다
    if (sql.includes("WITH visible AS")) { state.reads.push(args); return rows(state.docs); }
    if (sql.includes("SELECT run_id FROM agent_memory_review")) {
      assert.deepEqual(args, ["2", "15", 3]);
      return rows(state.evidence ? [{ run_id:state.evidence }] : []);
    }
    if (sql.includes("SELECT m.id,m.version,(SELECT r.detail FROM agent_memory_review")) {
      assert.deepEqual(args,[2,"","agent-2",1]);
      assert.match(sql,/FOR SHARE OF f,m/);
      return rows(state.matched ? [{id:doc.id,version:doc.version,previous:state.previous}] : []);
    }
    if (sql.includes("INSERT INTO agent_memory_review")) {
      if (sql.includes("VALUES ('reply'")) state.previous=JSON.parse(String(args[7]));
      state.audits.push(args);
      return rows(state.matched ? [{ id:"48" }] : []);
    }
    if (sql.includes("SELECT f.id,m.name")) { state.pages.push(args); return rows(state.feedback); }
    assert.fail("예상하지 못한 조회 " + sql.slice(0,60));
  }
  const client = { query, release() {} };
  t.mock.method(itemsPool, "connect", async () => client);
  return { state, db:client as unknown as Parameters<typeof leaderSettings>[0] };
}

test("기본 리더를 표시하고 보이는 에이전트의 키로 검토 대상을 저장한다", async t => {
  const { state, db } = database(t);
  const initial = await leaderSettings(db);
  assert.deepEqual(initial, { leader:"liv", version:0, targets:null, results:"sponsor",
    agents:[{ key:"liv", name:"리브" }, { key:"news", name:"소식" }] });
  const next = { leader:"news", version:0, targets:["liv"] };
  assert.deepEqual(await setLeaderSettings("admin", next), { ...next, version:1, results:"sponsor", agents:initial.agents });
  assert.deepEqual(state.policy, { leader_id:"2", target_ids:["1"], version:1 });
  assert.deepEqual(state.audits, [["admin", "2", JSON.stringify(next)]]);
  state.agents.pop();
  assert.equal((await leaderSettings(db)).leader, null);
  assert.deepEqual(state.tx, ["BEGIN","COMMIT"]);
});

test("리더를 정하지 않으면 key 이름이 아니라 웍스의 기본 담당이 리더다", async t => {
  const { state, db } = database(t);
  state.agents = [{ id:"1", key:"liv", name:"이름만 리브", member_id:"agent-1" }, { id:"2", key:"team-agent", name:"팀 에이전트", member_id:"agent-2" }];
  state.fallback = "2";
  assert.equal((await leaderSettings(db)).leader, "team-agent");
  // 멈췄거나 물러난 기본 담당은 활동 중인 목록에 없다. 남은 liv 를 대신 세우지 않는다.
  state.agents = state.agents.slice(0,1);
  assert.equal((await leaderSettings(db)).leader, null);
  state.fallback = null;
  assert.equal((await leaderSettings(db)).leader, null);
  // 정한 리더는 기본 담당과 관계없이 그대로다.
  state.policy = { leader_id:"1", target_ids:null, version:1 };
  state.fallback = "2";
  assert.equal((await leaderSettings(db)).leader, "liv");
});

test("자신·없는 대상·중복·지난 설정과 쓰기 경합은 저장 전에 중단한다", async t => {
  const { state } = database(t);
  for (const targets of [["liv"],["unknown"],["news","news"]]) {
    await assert.rejects(setLeaderSettings("admin", { leader:"liv", version:0, targets }), { status:400 });
  }
  await assert.rejects(setLeaderSettings("admin", { leader:"unknown", version:0, targets:null }), { status:400 });
  await assert.rejects(setLeaderSettings("admin", { leader:"liv", version:1, targets:null }), { status:409 });
  state.conflict = true;
  await assert.rejects(setLeaderSettings("admin", { leader:"liv", version:0, targets:null }), { status:409 });
  assert.equal(state.tx.filter(x => x === "ROLLBACK").length, 6);
  assert.deepEqual(state.audits, []);
});

test("사적인 대화·종료된 실행·다른 담당·자기 자신은 기억 목록도 볼 수 없다", async t => {
  const { state } = database(t);
  for (const scope of [{ ...liv, review:false }, { ...liv, run:null }, { ...liv, personal:"person" },
    { ...liv, member:"agent-9" }, { ...liv, id:9 }]) {
    await assert.rejects(reviewMemory(scope, request), { status:403 });
  }
  await assert.rejects(reviewMemory(liv, { ...request, target:"liv" }), { status:403 });
  await assert.rejects(reviewMemory(liv, { ...request, target:"unknown" }), { status:403 });
  state.policy = { leader_id:"1", target_ids:[], version:1 };
  await assert.rejects(reviewMemory(liv, request), { status:403 });
  state.policy = null;
  state.live = false;
  await assert.rejects(reviewMemory(liv, request), { status:403 });
  assert.deepEqual([state.reads, state.pages, state.audits], [[],[],[]]);
});

test("목록에는 본문과 출처를 빼고 해당 쪽에서 읽은 문서와 판만 감사에 남긴다", async t => {
  const { state } = database(t);
  state.docs = [{ ...doc, result_count:"27" }];
  const result = await reviewMemory(liv, { ...request, offset:25, feedback_before_id:80 });
  assert.equal(result.has_more, true);
  assert.deepEqual(result.entries, [{ name:doc.name, title:doc.title, version:3, updated_at:doc.updated_at, memory:true,origin:"memory",pinned:false }]);
  assert.deepEqual(state.reads, [[2,"","agent-2","agent-1",null,[],25,25]]);
  assert.deepEqual(state.pages, [[2,"","agent-2",80,1,["15"],101]]);
  assert.deepEqual(state.audits, [["review","agent-1",null,1,"2","leader-run",request.purpose,null,null,
    JSON.stringify({ documents:[{ id:"15", version:3 }] }),null]]);
});

test("검토 의견에는 읽은 판의 작성 실행만 인용하고 기억 본문은 고치지 않는다", async t => {
  const { state } = database(t);
  state.policy = { leader_id:"1", target_ids:["2"], version:1 };
  for (const evidence of ["write-run", null]) {
    state.evidence = evidence;
    const result = await reviewMemory(liv, { ...request, name:doc.name, feedback:advice });
    assert.equal(result.review_id, 48);
    assert.deepEqual(result.entries[0]?.derived_from, [71]);
    assert.equal(result.entries[0]?.body_md, doc.body_md);
    assert.deepEqual(state.audits.at(-1), ["feedback","agent-1",null,1,"2","leader-run",request.purpose,
      "15",3,JSON.stringify({ ...advice, evidence_run_id:evidence }),null]);
  }
  assert.equal(state.audits.length, 2);
});

test("판을 지정하지 않거나 동시 수정·삭제된 기억에는 의견을 남기지 않는다", async t => {
  const { state } = database(t);
  await assert.rejects(reviewMemory(liv, { ...request, feedback:advice }), { status:409 });
  await assert.rejects(reviewMemory(liv, { ...request, name:doc.name, feedback:{ ...advice, version:1 } }), { status:409 });
  state.docs = [];
  await assert.rejects(reviewMemory(liv, { ...request, name:doc.name, feedback:advice }), { status:404 });
  assert.deepEqual([state.audits, state.pages], [[],[]]);
});

test("대상은 의견 100건 다음부터 계속 읽고 보이는 의견에만 답한다", async t => {
  const { state } = database(t);
  state.feedback = Array.from({ length:101 }, (_, i) => ({ id:String(101-i) }));
  const result = await memoryFeedback(peer);
  assert.equal(result.feedback.length, 100);
  assert.equal(result.next_feedback_before_id, 2);
  assert.deepEqual(result.feedback[99], { id:2 });
  state.feedback = [{ id:"1" }];
  const reply = { feedback_id:1, state:"hold", reason:"다음 발행 때 다시 확인합니다." } as const;
  const next = await memoryFeedback(peer, reply, 2);
  assert.deepEqual(next, { feedback:[{ id:1 }], next_feedback_before_id:null });
  assert.deepEqual(state.pages[1], [2,"","agent-2",2,null,null,101]);
  assert.deepEqual(state.audits[0], ["agent-2",null,2,"peer-run","15",3,1,JSON.stringify(reply)]);
  await memoryFeedback(peer,reply);
  assert.equal(state.audits.length,1);
  const changed={...reply,reason:"근거를 보완할 때까지 보류합니다."};
  await memoryFeedback(peer,changed);
  assert.deepEqual(state.audits[1], ["agent-2",null,2,"peer-run","15",3,1,JSON.stringify(changed)]);
  state.matched = false;
  await assert.rejects(memoryFeedback(peer, reply), { status:404 });
  assert.equal(state.pages.length, 4);
  assert.equal(state.audits.length,2);
  assert.equal(state.tx.at(-1), "ROLLBACK");
});
