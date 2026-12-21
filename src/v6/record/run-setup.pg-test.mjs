// 실행 정책이 «어떤 컴퓨터에서 도나» 를 돌려주는가(#6666) — 판정의 표는 run-setup.test 가 재고, 여기서는 진짜 정책 · 허용 · 저장된 설정과 이어지는지를 잰다. 실제 Postgres 필요.
//    npm run build && ITEMS_DATABASE_URL=... node src/v6/record/run-setup.pg-test.mjs
//
//  사양 엣지 표(행 = 확인 하나 이상)
//   T1  구성원이 채널에서 부탁 → 켬 · 제 홈 · 지시가 그렇게 말한다 / 1:1 → 켬 · 그 대화만의 홈
//   T2  가입하지 않은 사람의 부탁(그 에이전트가 받는다) → 끔 · 지시가 «이 자리에 없다» 고 말한다
//   T3  실행 도중 한 사람의 자료를 허락받음 → 다시 물으면 그 대화만의 홈으로 바뀌고 판도 바뀐다 · 거두어도 읽은 뒤면 돌아가지 않는다
//   T4  에이전트 설정의 모델 · 생각 깊이 · 컴퓨터 → 그대로 실린다 · 다른 에이전트에는 섞이지 않는다
//   T5  정해 둔 업무(그 에이전트 자신) → 켬 · 제 홈 / 다른 에이전트의 이름을 댄 업무 → 끔
//   T6  칸이 아직 없는 DB(롤 창) → 기본값으로 돈다
import { policyWorld } from "./test-world.mjs";

await policyWorld("run_setup", async ({ D1, P, U1, U3_COLLEAGUE, W1, ask, chk, decide, inW, itemsPool, open, own, sql }) => {
  const bare = { model: null, effort: null, node: null, timeoutMin: null }, eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const c1 = await open({ conv: "t1" }), d1 = await open({ conv: "t1d", audience: D1 });
  chk("★ T1 채널의 부탁은 제 홈, 1:1 은 그 대화만의 홈에서 컴퓨터를 쓴다 · 지시도 그렇게 말한다", eq(c1.r.policy.setup, { builtin: true, home: "own", ...bare }) && eq(d1.r.policy.setup, { builtin: true, home: "conversation", ...bare })
    && /다음 실행에도 남아/.test(c1.r.policy.instructions) && /이 대화의 것이다/.test(d1.r.policy.instructions), [c1.r.policy?.setup, d1.r.policy?.setup]);
  const c2 = await open({ conv: "t2", actor: U3_COLLEAGUE, agent: "open-out" });
  chk("★ T2 가입하지 않은 사람의 부탁에는 컴퓨터를 켜지 않는다", c2.r.ok && c2.r.policy.setup.builtin === false && c2.r.policy.setup.home === "fresh" && /이 자리에 없고 청해도 받을 수 없다/.test(c2.r.policy.instructions), c2.r.ok ? c2.r.policy.setup : c2.r);

  const t3 = await open({ conv: "t3" }), asked = await ask(t3.id, "knowledge_get", "knowledge:doc-u1"), given = await decide(asked.approvalId, U1, "once"), again = await inW(W1, () => P.resolvePolicy(t3.input));
  chk("★ T3 한 사람의 자료를 허락받으면 다음 구간은 그 대화만의 홈이고 판이 바뀐다", t3.r.policy.setup.home === "own" && given.status === "granted" && again.policy.setup.home === "conversation" && again.policy.setup.builtin === true && again.policy.version !== t3.r.policy.version, [asked, given, again.policy?.setup]);
  await sql(W1, `UPDATE agent_run_policy SET private_owner = 'u1' WHERE run_id = $1`, [t3.id]); await sql(W1, `UPDATE agent_access_grant SET ended_at = now(), ended_by = 'u1', ended_why = 'test' WHERE run_id = $1`, [t3.id]);
  chk("T3 읽은 뒤에는 허락을 거두어도 제 홈으로 돌아가지 않는다", (await inW(W1, () => P.resolvePolicy(t3.input))).policy.setup.home === "conversation");

  await sql(W1, `UPDATE agent SET run_setup = '{"model":"claude-opus-5-5","effort":"high","node":"macmini-1"}'::jsonb WHERE key = 'closed'`);
  const t4 = await open({ conv: "t4", agent: "closed" }), t4b = await open({ conv: "t4b" });
  chk("★ T4 설정의 모델 · 생각 깊이 · 컴퓨터가 그 에이전트에만 실린다", eq(t4.r.policy.setup, { builtin: true, home: "own", model: "claude-opus-5-5", effort: "high", node: "macmini-1", timeoutMin: null }) && eq(t4b.r.policy.setup, { builtin: true, home: "own", ...bare }), [t4.r.policy?.setup, t4b.r.policy?.setup]);

  const work = (key) => ({ actor: { system: "lively", externalId: `agent:${key}`, kind: "automation", memberId: null, standing: "unknown", assurance: "none" }, trigger: "schedule", createdBy: null, appId: null }), place = { scope: "group", placeKey: "lively:work:closed", memberId: null, hasExternal: false };
  const t5 = await open({ conv: "t5", agent: "closed", requester: work("closed"), audience: place, mode: "autonomous" }), t5b = await open({ conv: "t5b", agent: "closed", requester: work("liv"), audience: place, mode: "autonomous" });
  chk("★ T5 정해 둔 업무는 제 홈에서 컴퓨터를 쓴다 · 다른 에이전트의 이름을 댄 업무에는 켜지 않는다", t5.r.ok && t5.r.policy.setup.builtin && t5.r.policy.setup.home === "own" && (!t5b.r.ok || t5b.r.policy.setup.builtin === false), [t5.r.ok ? t5.r.policy.setup : t5.r, t5b.r.ok ? t5b.r.policy.setup : t5b.r]);

  await own.query(`ALTER TABLE agent DROP COLUMN run_setup`);
  const t6 = await open({ conv: "t6", agent: "closed" });
  chk("T6 칸이 아직 없는 DB 에서도 기본값으로 돈다", t6.r.ok && eq(t6.r.policy.setup, { builtin: true, home: "own", ...bare }), t6.r.ok ? t6.r.policy.setup : t6.r);
});
