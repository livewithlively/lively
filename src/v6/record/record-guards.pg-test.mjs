// 에이전트 기록(#5827) — 건너뛰면 안 되는 관문들. 실제 Postgres 필요(run-tests --pg 가 자동 수집).
//    npm run build && ITEMS_DATABASE_URL=... node src/v6/record/record-guards.pg-test.mjs
//
//  왜 따로인가: 시나리오 시험(record-scenarios)은 «쓰임» 을 따라가고, 여기는 «하면 안 되는 호출» 만 모아 하나씩 끝까지 센다(첫 실패에서 멈추지 않는다).
//   격리 검토가 짚은 길들이다 — 고치기 전의 구현에서는 아래 확인 가운데 G1 · G2 · G3 · G6 · G7 · G8 · G9 · G10 · G11 · G12 · G13 · G14 · G15 · G17 · G18 · G19 · G21 · G23 · G25 · G26 · G28 이 빨간불이었다.
//
//  사양 엣지 표(행 = 확인 하나 이상)
//   누구의 결정인가
//    G1  에이전트(자율 실행)가 금지된 유형의 결정을 사람의 이름(actor_member)으로 정하려 한다 → forbidden · 결정이 생기지 않는다
//    G2  에이전트가 사전 승인 유형의 결정을 사람의 이름으로 정하려 한다 → forbidden · 이름을 빼면 승인 대기(관문이 그대로 선다)
//    G3  구성원의 세션이 남의 이름으로 결정을 적는다 → forbidden
//    G4  구성원의 세션이 자기 결정을 적는다(이름 생략 · 자기 이름) → 정해지고 그 사람의 결정으로 남는다
//    G5  관리자가 화면에서 남의 결정을 대신 적는다 → 그 사람의 결정으로 남는다
//    G6  구성원의 세션이 에이전트의 초안을 이어서 정하려 한다 → not_yours · 초안 그대로(결정권의 층을 건너뛰지 못한다)
//    G7  구성원이 다른 구성원의 초안을 고치려 한다 → not_yours
//   남의 판정함
//    G8  관리자가 아닌 사람이 판정함을 전체(all) · 남의 것(member)으로 읽는다 → forbidden · 자기 것 · 관리자는 된다
//    G9  관리자가 남의 판정함을 읽을 때 관리자 몫(role:admin)의 변경안이 그 사람의 것으로 섞이지 않는다
//    G10 세션의 AI 가 남이 판정 · 확인할 것(record_due member)을 읽는다 → forbidden · 자기 것은 된다
//   변경안이 가리키는 번호
//    G11 목적 A 의 지표 변경안에 목적 B 의 지표 번호를 넣는다 → invalid · B 의 지표는 그대로
//    G12 지표 변경에 약속되지 않은 칸(goal_id · status)을 실어도 그 칸은 쓰이지 않는다(목표치만 바뀐다)
//    G13 목적 A 의 변경안으로 목적 B 의 지표를 뺀다 → invalid
//    G14 한 에이전트의 경계 변경안으로 다른 에이전트의 선을 내린다 → invalid · 자기 선은 내려진다
//    G15 대기 중이던 한 에이전트의 원칙 변경안으로 다른 에이전트의 원칙을 내리거나 대신한다 → 판정할 때 invalid
//    G16 전사 원칙에 경험을 덧붙이자는 대기 중이던 변경안은 받는다
//   판정 주체
//    G17 자기 목적 · 잣대 · 권한 유형의 승인 주체로 에이전트를 적는다 → invalid
//    G18 승인 주체로 없는 에이전트 · 자기 자신을 적는다 → invalid · 다른 유형에 있는 에이전트를 적는 것은 된다
//    G19 결정권에 승인 주체가 에이전트로 적혀 있어도 자기 목적 · 잣대 · 권한의 변경은 책임자가 판정한다(humanJudge) · 그 에이전트는 판정하지 못한다
//    G20 그 밖의 유형은 적힌 에이전트가 판정 주체다(무회귀)
//   재시도 열쇠
//    G21 남의 열쇠로 부른다 → op_key_reused · 그 사람의 응답을 받지 못하고 내 쓰기도 생기지 않는다
//    G22 같은 주체가 같은 열쇠로 다시 부른다 → 처음의 응답(무회귀)
//   검토 · 계산법
//    G23 검토를 연 쪽도 참여한 쪽도 아닌 주체가 그 검토를 고친다 → not_yours · 그대로
//    G24 참여한 쪽은 고친다
//    G25 그 지표를 쓰는 목적의 책임자도 관리자도 아닌 사람이 계산법을 확인한다 → not_judge
//    G26 처음의 계산법을 지표를 만든 사람이 스스로 확인한다 → self_review
//    G27 책임자가 남이 낸 계산법을 확인한다 → 된다
//   잠긴 목적
//    G28 잠긴 목적의 결정에 대한 변경안은 그 목적을 볼 수 없는 사람에게 내용이 실리지 않는다 · 책임자에게는 실린다
//    G29 사후 검증 줄 — 잠긴 목적의 결정은 그 목적을 볼 수 없는 감시 주체에게 제목 · 재료를 싣지 않는다(줄은 남는다) · 볼 수 있는 목적의 결정은 싣는다
//    G30 잠긴 목적의 결정은 그 목적을 볼 수 없는 사람의 어떤 읽기에도 제목이 실리지 않는다 — 에이전트의 밀린 것(record_due agent) · 한눈에 보기 · 목록 · 결정 목록 · 결정 읽기.
//        그 에이전트 자신과 책임자에게는 실린다. 잠긴 목적에 딸린 선, 잠긴 목적의 결정에서 나온 원칙의 경험(결정의 제목 · 메모)도 같다.
//        걸러진 것이 있으면 밀린 것에 «몇 건은 싣지 않았다» 한 줄이 남는다(에이전트가 «밀린 것이 없다» 로 읽지 않게)
//        볼 사람을 정해 낸 질문의 글과, 잠긴 목적의 결정을 뒤집은 이유(피드백)도 같다
//    G31 자기 원칙을 전사 원칙으로 올리자는 대기 중이던 변경안은 그 에이전트가 아니라 사람이 판정한다
import pg from "pg";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
const DB = "lively_pgt_record_guards_5827";
const dsnFor = (db) => { const u = new URL(BASE); u.pathname = "/" + db; return u.toString(); };
const su = new pg.Client({ connectionString: BASE }); await su.connect();
await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
await su.query(`CREATE DATABASE ${DB}`);
process.env.ITEMS_DATABASE_URL = dsnFor(DB);

const D = new URL("../../../dist", import.meta.url).href.replace(/\/$/, "");
const { initAllSchemas } = await import(`${D}/boot/schemas.js`);
await initAllSchemas({ quiet: true });
const { itemsPool } = await import(`${D}/db/client.js`);
await import(`${D}/capabilities/record.js`);   // 능력 모듈을 올리면 정의의 입력 이름이 구현의 허용 목록으로 들어간다(실제 배선 그대로)
const record = await import(`${D}/v6/record/index.js`);
const service = await import(`${D}/v6/record/service.js`);
const { oldRecords } = await import("./testdata/old-records.mjs");

let pass = 0, fail = 0;
const chk = (n, c, why) => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${typeof why === "string" ? why : JSON.stringify(why ?? "")}`); } };
const attempt = async (c, tool, input) => { try { return { out: await record.call(tool, c, input) }; } catch (e) { return { code: e?.code ?? e?.body?.code ?? "error", status: e?.status, msg: String(e?.message ?? e) }; } };
const must = async (c, tool, input) => { const r = await attempt(c, tool, input); if (r.code) throw new Error(`준비 실패 — ${tool}: ${r.code} ${r.msg}`); return r.out; };
const sql = async (text, params = []) => (await itemsPool.query(text, params)).rows;
const count = async (text, params = []) => Number((await sql(text, params))[0].n);
const old = oldRecords((text, params) => itemsPool.query(text, params));   // 믿음 · 원칙은 새로 쓰는 도구가 없다 — 옛 판이 남긴 것을 심고 판정과 읽기만 본다

const OWNER = "g-owner", GROWTH = "g-growth", OTHER = "g-other";
//  #5827 1단계 — 에이전트의 책임자는 활성 사람 구성원이어야 한다(agent_define). 사람들을 구성원으로 심는다.
const { upsertMember } = await import(`${D}/org/store/members.js`);
for (const id of [OWNER, GROWTH, OTHER]) await upsertMember({ id, display_name: id, state: "active" }, "pgt");
const admin = { surface: "web", member: OWNER, admin: true };
const growthWeb = { surface: "web", member: GROWTH }, otherWeb = { surface: "web", member: OTHER };
const jobA = { surface: "mcp", member: GROWTH, agent: "g-alpha", agent_job_id: 11 }, jobB = { surface: "mcp", member: OTHER, agent: "g-beta", agent_job_id: 12 };
const sessGrowth = { surface: "mcp", member: GROWTH, session_id: "box-g-1" }, sessOther = { surface: "mcp", member: OTHER, session_id: "box-g-2" };
const small = (o) => ({ weight: "small_reversible", chosen_md: "그렇게 한다", rationale_md: "되돌리기 쉽다", ...o });

try {
  // ── 준비: 에이전트 둘(책임자가 다르다) · 지표 셋 · 목적 둘 · 금지된 유형 하나 · 선과 원칙 ──
  await must(admin, "agent_define", { key: "g-alpha", name: "알파", sponsor_member: GROWTH, stage: "working", charter_md: "전환을 맡는다", reason: "준비", apply: true });
  await must(admin, "agent_define", { key: "g-beta", name: "베타", sponsor_member: OTHER, stage: "working", charter_md: "유지를 맡는다", reason: "준비", apply: true });
  const metric = (c, key) => must(c, "metric_define", { key, label: key, unit: "%", concept_md: "준비", def: { kind: "numeric", measured_by: "member", how_md: "손으로 센다", grain: "week" } });
  await metric(growthWeb, "g_metric_a"); await metric(growthWeb, "g_metric_b"); await metric(otherWeb, "g_metric_c");
  const goal = async (agent, metricKey, extra = {}) => (await must(admin, "goal_propose", { statement: `${agent} 의 목적 ${metricKey}`, criteria_md: "준비", owner: { agent }, expectation: "committed",
    measures: [{ metric: metricKey, role: "primary", proxy_rationale_md: "준비", baseline: 1, target: 2, direction: "up", due_on: "2027-12-31" }], reason: "준비", apply: true, ...extra })).goal_id;
  const goalA = await goal("g-alpha", "g_metric_a"), goalB = await goal("g-beta", "g_metric_b");
  const measuresOf = async (id) => (await must(admin, "goal_get", { id })).measures;
  const measureA = (await measuresOf(goalA))[0].id, measureB = (await measuresOf(goalB))[0].id;
  await must(admin, "goal_propose", { goal_id: goalA, intent: "measures", measures_add: [{ metric: "g_metric_c", role: "context", proxy_rationale_md: "참고" }], reason: "준비", apply: true });
  await must(admin, "right_propose", { agent: "g-alpha", area: "refund", tier: "forbidden", basis_md: "환불은 맡기지 않는다", reason: "준비", apply: true });
  const boundary = async (agent) => { await must(admin, "boundary_propose", { agent, add: [{ statement: `${agent} 는 넘지 않는다`, risk_md: "준비" }], reason: "준비", apply: true });
    return Number((await sql(`SELECT b.id FROM boundary b JOIN agent a ON a.id=b.agent_id WHERE a.key=$1 ORDER BY b.id DESC LIMIT 1`, [agent]))[0].id); };
  const boundaryA = await boundary("g-alpha"), boundaryB = await boundary("g-beta");
  const judge = async (c, id) => attempt(c, "change_review", { id: await id, action: "approve" });
  const principle = async (input) => (await judge(admin, old.principle(admin, { add: [{ statement: "준비한 원칙", rationale_md: "준비" }], ...input }))).out.principle_ids[0];
  const principleA = await principle({ agent: "g-alpha" }), principleB = await principle({ agent: "g-beta" }), principleCo = await principle({ company: true });

  // ── 누구의 결정인가 ──
  let r = await attempt(jobA, "decision_record", small({ state: "final", area: "refund", title: "G1 환불 기간을 늘린다", actor_member: GROWTH }));
  chk("G1 에이전트가 금지된 유형의 결정을 사람의 이름으로 정하지 못한다", r.code === "forbidden" && (await count(`SELECT count(*)::int AS n FROM decision WHERE title LIKE 'G1 %'`)) === 0, r);
  r = await attempt(jobA, "decision_record", small({ state: "final", area: "pricing", title: "G2 값을 올린다", actor_member: GROWTH }));
  chk("G2 에이전트가 사전 승인 유형의 결정을 사람의 이름으로 정하지 못한다", r.code === "forbidden", r);
  const gated = await attempt(jobA, "decision_record", small({ state: "final", area: "pricing", title: "G2 값을 올린다" }));
  chk("G2 이름을 빼면 그 에이전트의 결정으로 승인 대기에 선다(관문이 그대로다)", gated.out?.status === "proposed" && gated.out?.judge === GROWTH, gated);
  r = await attempt(sessGrowth, "decision_record", small({ state: "final", area: "ops", title: "G3 남의 이름", actor_member: OTHER }));
  chk("G3 구성원의 세션이 남의 이름으로 결정을 적지 못한다", r.code === "forbidden" && (await count(`SELECT count(*)::int AS n FROM decision WHERE title LIKE 'G3 %'`)) === 0, r);
  const own1 = await attempt(sessGrowth, "decision_record", small({ state: "final", area: "ops", title: "G4 내 결정" }));
  const own2 = await attempt(sessGrowth, "decision_record", small({ state: "final", area: "ops", title: "G4 내 이름을 적은 결정", actor_member: GROWTH }));
  const actors = await sql(`SELECT actor_kind, actor_member, agent_id, status FROM decision WHERE title LIKE 'G4 %' ORDER BY id`);
  chk("G4 구성원의 세션은 자기 결정을 적는다(이름 생략 · 자기 이름)", own1.out?.status === "decided" && own2.out?.status === "decided" && actors.length === 2 && actors.every((x) => x.actor_kind === "member" && x.actor_member === GROWTH && x.agent_id === null), [own1, own2, actors]);
  r = await attempt(admin, "decision_record", small({ state: "final", area: "ops", title: "G5 대신 적은 결정", actor_member: OTHER }));
  chk("G5 관리자는 화면에서 남의 결정을 대신 적는다", r.out?.status === "decided" && (await sql(`SELECT actor_member FROM decision WHERE title LIKE 'G5 %'`))[0]?.actor_member === OTHER, r);
  const draftA = (await must(jobA, "decision_record", small({ state: "draft", area: "refund", title: "G6 에이전트의 초안" }))).decision_id;
  r = await attempt(sessGrowth, "decision_record", { id: draftA, state: "final" });
  chk("G6 구성원의 세션이 에이전트의 초안을 이어서 정하지 못한다", r.code === "not_yours" && (await sql(`SELECT status FROM decision WHERE id=$1`, [draftA]))[0].status === "draft", r);
  const draftG = (await must(sessGrowth, "decision_record", small({ state: "draft", area: "ops", title: "G7 내 초안" }))).decision_id;
  r = await attempt(sessOther, "decision_record", { id: draftG, title: "G7 남이 고친 제목" });
  chk("G7 구성원이 다른 구성원의 초안을 고치지 못한다", r.code === "not_yours" && (await sql(`SELECT title FROM decision WHERE id=$1`, [draftG]))[0].title === "G7 내 초안", r);

  // ── 남의 판정함 ──
  const all = await attempt(growthWeb, "record_inbox", { all: true }), theirs = await attempt(growthWeb, "record_inbox", { member: OTHER });
  const mine = await attempt(growthWeb, "record_inbox", { member: GROWTH }), adminAll = await attempt(admin, "record_inbox", { all: true });
  chk("G8 관리자가 아닌 사람은 판정함을 전체 · 남의 것으로 읽지 못한다", all.code === "forbidden" && theirs.code === "forbidden", [all.code, theirs.code]);
  chk("G8 자기 판정함 · 관리자의 전체 보기는 된다", mine.out?.to_judge.some((x) => x.decision_id === gated.out?.decision_id) && adminAll.out?.to_judge.length >= 1, [mine.code, adminAll.code]);
  const adminCr = (await must(sessOther, "agent_define", { key: "g-new", name: "새 에이전트", sponsor_member: OTHER, charter_md: "준비", reason: "관리자가 판정할 것을 하나 둔다" })).change_request_id;
  const asGrowth = await must(admin, "record_inbox", { member: GROWTH }), asSelf = await must(admin, "record_inbox", {});
  chk("G9 관리자가 남의 판정함을 읽을 때 관리자 몫의 변경안이 섞이지 않는다", asSelf.to_judge.some((x) => x.id === adminCr) && !asGrowth.to_judge.some((x) => x.id === adminCr) && asGrowth.to_judge.length >= 1,
    { self: asSelf.to_judge.map((x) => x.id), growth: asGrowth.to_judge.map((x) => x.id), adminCr });
  const dueTheirs = await attempt(sessGrowth, "record_due", { member: OTHER }), dueMine = await attempt(sessGrowth, "record_due", { member: GROWTH }), dueSelf = await attempt(sessGrowth, "record_due", {});
  chk("G10 세션의 AI 는 남이 판정 · 확인할 것을 읽지 못한다 — 자기 것은 읽는다", dueTheirs.code === "forbidden" && dueMine.out?.member?.id === GROWTH && dueSelf.out?.member?.id === GROWTH, [dueTheirs, dueMine.code, dueSelf.code]);

  // ── 변경안이 가리키는 번호 ──
  r = await attempt(jobA, "goal_propose", { goal_id: goalA, intent: "measures", measures_change: [{ id: measureB, target: 99 }], reason: "남의 목적의 지표를 고친다" });
  chk("G11 목적 A 의 변경안에 목적 B 의 지표 번호를 넣지 못한다", r.code === "invalid" && Number((await sql(`SELECT target::float8 AS t FROM goal_measure WHERE id=$1`, [measureB]))[0].t) === 2, r);
  r = await attempt(admin, "goal_propose", { goal_id: goalA, intent: "measures", measures_change: [{ id: measureA, target: 5, goal_id: goalB, status: "dropped" }], reason: "약속되지 않은 칸을 싣는다", apply: true });
  const mA = (await sql(`SELECT goal_id, status, target::float8 AS target FROM goal_measure WHERE id=$1`, [measureA]))[0];
  chk("G12 지표 변경에 약속되지 않은 칸을 실어도 목표치만 바뀐다", r.out?.status === "applied" && Number(mA.goal_id) === Number(goalA) && mA.status === "active" && Number(mA.target) === 5, [r.code ?? r.out?.status, mA]);
  r = await attempt(jobA, "goal_propose", { goal_id: goalA, intent: "measures", measures_drop: [{ id: measureB, note: "남의 것을 뺀다" }], reason: "남의 목적의 지표를 뺀다" });
  chk("G13 목적 A 의 변경안으로 목적 B 의 지표를 빼지 못한다", r.code === "invalid" && (await sql(`SELECT status FROM goal_measure WHERE id=$1`, [measureB]))[0].status === "active", r);
  r = await attempt(jobA, "boundary_propose", { retire: [{ id: boundaryB, note: "남의 선" }], reason: "다른 에이전트의 선을 내린다" });
  const r14 = await attempt(admin, "boundary_propose", { agent: "g-alpha", retire: [{ id: boundaryB, note: "남의 선" }], reason: "에이전트를 바꿔 적는다", apply: true });
  const r14own = await attempt(admin, "boundary_propose", { agent: "g-alpha", retire: [{ id: boundaryA, note: "자기 선" }], reason: "자기 선은 내린다", apply: true });
  const bStatus = async (id) => (await sql(`SELECT status FROM boundary WHERE id=$1`, [id]))[0].status;
  chk("G14 한 에이전트의 변경안으로 다른 에이전트의 선을 내리지 못한다 — 자기 선은 내려진다", r.code === "invalid" && r14.code === "invalid" && (await bStatus(boundaryB)) === "active" && r14own.out?.status === "applied" && (await bStatus(boundaryA)) === "retired", [r, r14, r14own.code]);
  const dA = gated.out?.decision_id;
  r = await judge(admin, old.principle(jobA, { retire: [{ id: principleB, note: "남의 원칙" }], reason: "다른 에이전트의 원칙을 내린다" }));
  const r15 = await judge(admin, old.principle(jobA, { add: [{ statement: "대신하는 원칙", rationale_md: "남의 원칙을 대신한다", supersedes_id: principleB, cases: [{ decision_id: dA, role: "basis" }] }], reason: "다른 에이전트의 원칙을 대신한다" }));
  chk("G15 한 에이전트의 변경안으로 다른 에이전트의 원칙을 내리거나 대신하지 못한다", r.code === "invalid" && r15.code === "invalid" && (await sql(`SELECT status FROM principle WHERE id=$1`, [principleB]))[0].status === "active", [r, r15]);
  r = await judge(growthWeb, old.principle(jobA, { add_cases: [{ principle_id: principleCo, decision_id: dA, role: "counter", note: "이 경우에는 맞지 않았다" }], reason: "전사 원칙에 반대되는 경험" }));
  chk("G16 전사 원칙에 경험을 덧붙이는 것은 받는다", r.out?.status === "applied" && (await count(`SELECT count(*)::int AS n FROM principle_case WHERE principle_id=$1 AND decision_id=$2 AND role='counter'`, [principleCo, dA])) === 1, r);

  // ── 판정 주체 ──
  const right = (o) => attempt(admin, "right_propose", { agent: "g-alpha", tier: "pre_approval", basis_md: "준비", reason: "승인 주체를 적는다", apply: true, ...o });
  r = await right({ area: "goal", ratifier: "agent:g-beta" });
  chk("G17 자기 목적 · 잣대 · 권한 유형의 승인 주체로 에이전트를 적지 못한다", r.code === "invalid", r);
  const r18a = await right({ area: "belief_adopt", ratifier: "agent:g-nope" }), r18b = await right({ area: "belief_adopt", ratifier: "agent:g-alpha" }), r18c = await right({ area: "belief_adopt", ratifier: "agent:g-beta" });
  chk("G18 승인 주체로 없는 에이전트 · 자기 자신을 적지 못한다 — 다른 유형에 있는 에이전트는 적는다", r18a.code === "invalid" && r18b.code === "invalid" && r18c.out?.status === "applied", [r18a.code, r18b.code, r18c.code ?? r18c.out?.status]);
  const hj = service.humanJudge;
  chk("G19 자기 목적 · 잣대 · 권한의 승인 주체가 에이전트로 적혀 있어도 책임자가 판정한다(그 밖은 적힌 대로)", typeof hj === "function"
    && hj("agent:g-beta", "goal", GROWTH) === GROWTH && hj("agent:g-beta", "authority", GROWTH) === GROWTH && hj("agent:g-beta", "metric_def", GROWTH) === GROWTH
    && hj("agent:g-beta", "belief_adopt", GROWTH) === "agent:g-beta" && hj(OTHER, "goal", GROWTH) === OTHER && hj(null, "goal", GROWTH) === GROWTH && hj(undefined, undefined, GROWTH) === GROWTH, typeof hj);
  //  옛 행을 흉내 낸다 — 결정권 표에 goal 유형의 승인 주체가 다른 에이전트로 이미 적혀 있다(지금의 제안 도구로는 만들 수 없는 행).
  await sql(`UPDATE decision_right SET valid_to = now() WHERE area='goal' AND valid_to IS NULL AND agent_id = (SELECT id FROM agent WHERE key='g-alpha')`);
  await sql(`INSERT INTO decision_right (agent_id, area, tier, ratifier, basis_md, valid_from, created_by, created_at)
             SELECT id, 'goal', 'pre_approval', 'agent:g-beta', '옛 행', now(), $1, now() FROM agent WHERE key='g-alpha'`, [OWNER]);
  const obj = await attempt(jobA, "goal_propose", { goal_id: goalA, intent: "objection", statement: "알파가 고친 목적", criteria_md: "고친 기준", reason: "자기 목적을 고치자고 낸다" });
  const byBeta = obj.out ? await attempt(jobB, "change_review", { id: obj.out.change_request_id, action: "approve" }) : { code: "no-change-request" };
  chk("G19 그런 행이 있어도 자기 목적의 변경안은 책임자가 판정하고, 적힌 에이전트는 판정하지 못한다", obj.out?.judge === GROWTH && byBeta.code === "human_only"
    && (await sql(`SELECT status FROM change_request WHERE id=$1`, [obj.out?.change_request_id ?? 0]))[0]?.status === "proposed", [obj.out?.judge ?? obj, byBeta]);
  const bel = await old.belief(jobA, { slot: { question: "G20 무엇이 전환을 깎나", kind: "causal" }, claim: "가격이다", confidence: 0.4, origin: "agent_inference",
    evidence: [{ kind: "rationale", stance: "support", body: "추론" }], reason: "다른 에이전트가 판정하는 유형" });
  r = await attempt(growthWeb, "change_get", { id: bel.change_request_id });
  chk("G20 그 밖의 유형은 적힌 에이전트가 판정 주체다(무회귀)", r.out?.status === "proposed" && r.out?.judge === "agent:g-beta", r);

  // ── 재시도 열쇠 ──
  const first = await must(sessGrowth, "decision_record", small({ state: "draft", area: "ops", title: "G21 열쇠를 쓴 초안", op_key: "g-key-1" }));
  r = await attempt(sessOther, "decision_record", small({ state: "draft", area: "ops", title: "G21 남의 열쇠로 낸 초안", op_key: "g-key-1" }));
  chk("G21 남의 열쇠로 부르면 그 사람의 응답을 받지 못하고 내 쓰기도 생기지 않는다", r.code === "op_key_reused" && r.out === undefined && (await count(`SELECT count(*)::int AS n FROM decision WHERE title = 'G21 남의 열쇠로 낸 초안'`)) === 0, r);
  r = await attempt(sessGrowth, "decision_record", small({ state: "draft", area: "ops", title: "G21 열쇠를 쓴 초안", op_key: "g-key-1" }));
  chk("G22 같은 주체가 같은 열쇠로 다시 부르면 처음의 응답을 받는다(무회귀)", r.out?.replayed === true && r.out?.decision_id === first.decision_id && (await count(`SELECT count(*)::int AS n FROM decision WHERE title = 'G21 열쇠를 쓴 초안'`)) === 1, r);

  // ── 검토 · 계산법 ──
  const rev = (await must(jobA, "review_record", { kind: "checkin", participants: ["agent:g-alpha", GROWTH], summary_md: "원래 요약" })).review_id;
  r = await attempt(jobB, "review_record", { id: rev, summary_md: "다른 에이전트가 바꾼 요약" });
  const r23 = await attempt(sessOther, "review_record", { id: rev, summary_md: "다른 구성원이 바꾼 요약" });
  chk("G23 검토를 연 쪽도 참여한 쪽도 아닌 주체는 그 검토를 고치지 못한다", r.code === "not_yours" && r23.code === "not_yours" && (await sql(`SELECT summary_md FROM review WHERE id=$1`, [rev]))[0].summary_md === "원래 요약", [r, r23]);
  r = await attempt(sessGrowth, "review_record", { id: rev, summary_md: "참여한 사람이 고친 요약" });
  chk("G24 참여한 쪽은 고친다", !r.code && (await sql(`SELECT summary_md FROM review WHERE id=$1`, [rev]))[0].summary_md === "참여한 사람이 고친 요약", r);
  const defOf = async (key) => Number((await sql(`SELECT d.id FROM metric_def d JOIN metric m ON m.id=d.metric_id WHERE m.key=$1 AND d.valid_to IS NULL`, [key]))[0].id);
  const defA = await defOf("g_metric_a"), defC = await defOf("g_metric_c");
  const audited = async (id) => (await sql(`SELECT audited_by FROM metric_def WHERE id=$1`, [id]))[0].audited_by;
  r = await attempt(otherWeb, "metric_def_audit", { metric_def_id: defA });
  chk("G25 그 지표를 쓰는 목적의 책임자도 관리자도 아닌 사람은 계산법을 확인하지 못한다", r.code === "not_judge" && (await audited(defA)) === null, r);
  r = await attempt(growthWeb, "metric_def_audit", { metric_def_id: defA });
  chk("G26 처음의 계산법을 지표를 만든 사람이 스스로 확인하지 못한다", r.code === "self_review" && (await audited(defA)) === null, r);
  r = await attempt(growthWeb, "metric_def_audit", { metric_def_id: defC });
  chk("G27 책임자는 남이 낸 계산법을 확인한다", !r.code && (await audited(defC)) === GROWTH, r);

  // ── 잠긴 목적 ──
  const goalL = (await must(growthWeb, "goal_propose", { statement: "G28 잠긴 목적", criteria_md: "준비", owner: { agent: "g-alpha" }, expectation: "learning", visibility: "members",
    measures: [{ metric: "g_metric_b", role: "primary", proxy_rationale_md: "준비", baseline: 1, target: 2, direction: "up", due_on: "2027-12-31" }], reason: "준비", apply: true })).goal_id;
  const lockedDec = await must(jobA, "decision_record", small({ state: "final", goal_id: goalL, area: "pricing", title: "G28 잠긴 목적의 결정" }));
  const seenOther = await attempt(otherWeb, "change_get", { id: lockedDec.change_request_id }), seenSponsor = await attempt(growthWeb, "change_get", { id: lockedDec.change_request_id });
  chk("G28 잠긴 목적의 결정에 대한 변경안은 그 목적을 볼 수 없는 사람에게 내용이 실리지 않는다", seenOther.out?.hidden === true && !seenOther.out?.detail && !JSON.stringify(seenOther.out ?? {}).includes("G28 잠긴 목적의 결정"), seenOther);
  chk("G28 책임자에게는 그 결정이 실린다(관측 장치)", seenSponsor.out?.detail?.decision?.title === "G28 잠긴 목적의 결정", seenSponsor);
  await must(admin, "right_propose", { agent: "g-alpha", area: "landing", tier: "post_review", monitor: OTHER, basis_md: "준비", reason: "준비", apply: true });
  const postL = await must(jobA, "decision_record", small({ state: "final", goal_id: goalL, area: "landing", title: "G29 잠긴 목적의 사후 검증 결정" }));
  const postA = await must(jobA, "decision_record", small({ state: "final", goal_id: goalA, area: "landing", title: "G29 보이는 목적의 사후 검증 결정" }));
  //  결과가 다 적힌 상태를 흉내 낸다 — 결과를 적어 measured 로 가는 길은 시나리오 시험이 본다. 여기서 재는 것은 읽는 쪽의 공개범위다.
  await sql(`UPDATE decision SET status='measured' WHERE id = ANY($1)`, [[postL.decision_id, postA.decision_id]]);
  const boxOther = await must(otherWeb, "record_inbox", {});
  const rowL = boxOther.others.find((x) => x.ref === `decision:${postL.decision_id}`), rowA = boxOther.others.find((x) => x.ref === `decision:${postA.decision_id}`);
  chk("G29 잠긴 목적의 결정은 그 목적을 볼 수 없는 감시 주체에게 제목 · 재료를 싣지 않는다(줄은 남는다)", !!rowL && rowL.kind === "post_review" && rowL.detail === undefined && rowL.id === undefined && !JSON.stringify(rowL).includes("G29 잠긴"), rowL);
  chk("G29 볼 수 있는 목적의 결정은 제목과 재료를 싣는다(관측 장치)", rowA?.id === postA.decision_id && rowA?.title === "G29 보이는 목적의 사후 검증 결정" && rowA?.detail?.decision?.id === postA.decision_id, rowA);
  const fiveDaysAgo = new Date(Date.now() - 5 * 86400000).toISOString();
  const stale = await must({ ...jobA, now: fiveDaysAgo }, "decision_record", small({ state: "draft", goal_id: goalL, area: "ops", title: "G30 잠긴 목적의 묵은 초안" }));
  //  잠긴 목적에 딸린 것을 더 둔다 — 검토 하나, 그리고 누구나 보는 믿음에 기댄 결정 하나(그 믿음을 읽을 때 «이 믿음에 기댄 결정» 으로 새지 않는지 본다).
  const revL = (await must(jobA, "review_record", { kind: "checkin", goal_id: goalL, participants: ["agent:g-alpha"], summary_md: "G30 잠긴 목적의 검토 요약" })).review_id;
  await must(jobB, "change_review", { id: bel.change_request_id, action: "approve" });
  await old.decisionBeliefs((await must(jobA, "decision_record", small({ state: "final", goal_id: goalL, area: "landing", title: "G30 잠긴 목적의 믿음을 쓴 결정" }))).decision_id, [{ belief_id: bel.belief_id, role: "assumed" }]);
  await must(admin, "boundary_propose", { agent: "g-alpha", add: [{ goal_id: goalL, statement: "G30 잠긴 목적의 선", risk_md: "준비" }], reason: "준비", apply: true });
  const prin = await old.principle(jobA, { add: [{ statement: "실험 전에 일정을 본다", rationale_md: "준비", cases: [{ decision_id: lockedDec.decision_id, role: "basis", note: "G30 잠긴 목적의 경험 메모" }] }] });
  const prinPending = await must(otherWeb, "change_get", { id: prin });
  await must(growthWeb, "change_review", { id: prin, action: "approve" });
  //  볼 사람을 정한 질문 하나와, 책임자가 잠긴 목적의 결정을 뒤집은 이유 하나.
  const asked = await must(jobA, "question_raise", { question: "G30 잠긴 목적의 숫자는 어디에 있나", ask_whom: GROWTH, visibility: "members" });
  const turned = (await must(jobA, "decision_record", small({ state: "final", goal_id: goalL, area: "pricing", title: "G30 잠긴 목적의 뒤집힐 결정" }))).change_request_id;
  await must(growthWeb, "change_review", { id: turned, action: "reject", note: "G30 잠긴 목적의 까닭" });
  const lineCr = (await must(jobA, "boundary_propose", { add: [{ goal_id: goalL, statement: "G30 잠긴 목적의 둘째 선", risk_md: "준비" }], reason: "G30 잠긴 목적의 선을 더하는 이유" })).change_request_id;
  const has = (v) => /G(28|29|30) 잠긴 목적/.test(JSON.stringify(v ?? null));
  const selfDue = await must(jobA, "record_due", {}), sponsorView = await must(growthWeb, "agent_overview", { agent: "g-alpha" }), sponsorBelief = await must(growthWeb, "belief_get", { id: bel.belief_id });
  chk("G30 책임자와 그 책임자의 이름으로 도는 에이전트에게는 잠긴 목적의 결정 · 검토 · 달라진 것이 실린다(관측 장치)",
    has(selfDue.agent?.due) && has(sponsorView.due) && has(sponsorView.decisions) && has(sponsorView.reviews) && has(sponsorView.changes) && has(sponsorBelief.used_by) && has(await must(jobA, "agent_brief", {}))
    && has(sponsorView.boundaries) && has(sponsorView.principles) && !selfDue.agent.due.some((x) => x.kind === "hidden") && has(sponsorView.questions) && has(sponsorView.feedback)
    && has((await must(growthWeb, "record_inbox", {})).others.filter((x) => x.kind === "question")),
    [has(selfDue.agent?.due), has(sponsorView.due), has(sponsorView.decisions), has(sponsorView.reviews), has(sponsorView.changes), has(sponsorBelief.used_by), has(sponsorView.boundaries), has(sponsorView.principles), has(sponsorView.questions), has(sponsorView.feedback)]);
  const leaks = {
    "record_due(agent)": has(await must(sessOther, "record_due", { agent: "g-alpha" })),
    agent_overview: has(await must(otherWeb, "agent_overview", { agent: "g-alpha" })),
    agent_list: has(await must(otherWeb, "agent_list", {})),
    decision_list: has(await must(sessOther, "decision_list", { agent: "g-alpha" })),
    "agent_brief(다른 에이전트)": has(await attempt(jobB, "agent_brief", { agent: "g-alpha" })),
    "agent_brief(다른 구성원의 세션)": has(await attempt(sessOther, "agent_brief", { agent: "g-alpha" })),
    "belief_get.used_by": has(await must(sessOther, "belief_get", { id: bel.belief_id })),
    "question_raise(남의 질문 번호)": (await attempt(sessOther, "question_raise", { id: asked.question_id })).code !== "not_found",
    "question_answer(남의 질문)": (await attempt(otherWeb, "question_answer", { id: asked.question_id, answer: "시험" })).code !== "not_found",
    "record_inbox(관리자가 책임자의 것)": has(await must(admin, "record_inbox", { member: GROWTH }).then((x) => x.others.filter((o) => o.kind === "question"))),
    decision_get: (await attempt(sessOther, "decision_get", { id: stale.decision_id })).code !== "not_found",
    review_get: (await attempt(sessOther, "review_get", { id: revL })).code !== "not_found",
    goal_get: (await attempt(sessOther, "goal_get", { id: goalL })).code !== "not_found",
    record_inbox: has(await must(otherWeb, "record_inbox", {})),
    "change_get(원칙의 경험)": has(prinPending),
    "change_get(선)": has(await must(otherWeb, "change_get", { id: lineCr })),
  };
  const ovLeakKeys = Object.entries(await must(otherWeb, "agent_overview", { agent: "g-alpha" })).filter(([, v]) => has(v)).map(([k]) => k);   // 실패하면 어느 칸인지 보인다
  chk("G30 잠긴 목적에 딸린 것은 그 목적을 볼 수 없는 사람의 어떤 읽기에도 실리지 않는다", Object.values(leaks).every((x) => x === false), { ...leaks, "agent_overview 의 칸": ovLeakKeys });
  const dueOther = await must(sessOther, "record_due", { agent: "g-alpha" });
  chk("G30 걸러진 것이 있으면 밀린 것에 «몇 건은 싣지 않았다» 한 줄이 남는다", dueOther.agent.due.filter((x) => x.kind === "hidden").length === 1 && /\d+건/.test(dueOther.agent.due.find((x) => x.kind === "hidden")?.text ?? ""), dueOther.agent.due.map((x) => x.kind));
  const ovOther = await must(otherWeb, "agent_overview", { agent: "g-alpha" });
  chk("G30 볼 수 없는 변경은 «달라졌다» 는 것만 남는다 — 줄 수는 책임자가 보는 것과 같다", ovOther.changes.length === sponsorView.changes.length && ovOther.changes.some((x) => x.hidden === true) && !sponsorView.changes.some((x) => x.hidden),
    [ovOther.changes.length, sponsorView.changes.length]);
  const promoteOwn = await old.promote(jobA, principleA, "자기 원칙을 전사로 올리자고 낸다"), waits = await must(growthWeb, "change_get", { id: promoteOwn });
  const bySelf = await judge(jobA, promoteOwn), bySponsor = await judge(growthWeb, promoteOwn);
  chk("G31 자기 원칙을 전사로 올리자는 변경안은 그 에이전트가 아니라 책임자가 판정한다", waits.judge === GROWTH && bySelf.code === "human_only" && bySponsor.out?.principle_id > 0, [waits.judge, bySelf, bySponsor]);
} catch (e) {
  fail++; console.error(`FAIL 예외 — ${e?.stack ?? e}`);
} finally {
  await itemsPool.end().catch(() => {});
  await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => {});
  await su.end();
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
