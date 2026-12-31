// 실행 정책이 «어떤 컴퓨터에서 도나» 를 돌려주는가(#6666) — 판정의 표는 run-setup.test 가 재고, 여기서는 진짜 정책 · 허용 · 저장된 설정과 이어지는지를 잰다. 실제 Postgres 필요.
//    npm run build && ITEMS_DATABASE_URL=... node src/v6/record/run-setup.pg-test.mjs
//
//  사양 엣지 표(행 = 확인 하나 이상)
//   T1  구성원이 채널에서 부탁 → 켬 · 제 홈 · 지시가 그렇게 말한다 / 1:1 → 켬 · 그 대화만의 홈
//   T2  가입하지 않은 사람의 부탁(그 에이전트가 받는다) → 끔 · 지시가 «이 자리에 없다» 고 말한다
//   T3  실행 도중 한 사람의 자료를 허락받음 → 다시 물으면 그 대화만의 홈으로 바뀌고 판도 바뀐다 · 거두어도 읽은 뒤면 돌아가지 않는다
//   T4  에이전트 설정의 모델 · 생각 깊이 · 컴퓨터 → 그대로 실린다 · 다른 에이전트에는 섞이지 않는다
//   T5  정해 둔 업무(그 에이전트 자신) → 켬 · 제 홈 / 다른 에이전트의 이름을 댄 업무 → 끔
//   T7  관리자가 만든 경로의 신호 — 봇을 못 박지 않았으면 끔(손발은 그대로) · 못 박은 봇의 글은 에이전트 자신의 일이라 켬
//   T6  칸이 아직 없는 DB(롤 창) → 기본값으로 돈다
//   C1  설정 화면 — 모델 · 생각 깊이 · 컴퓨터와 고를 수 있는 컴퓨터를 준다(남의 컴퓨터는 이름도 없다)
//   C2  책임자가 모델만 바꾼다 → 바로 된다 · 컴퓨터를 바꾼다 → 관리자의 판정을 기다린다 · 확정하면 다음 실행부터 그 컴퓨터다 · 기다리는 사이 바꾼 모델은 되돌아가지 않는다
//   C4  판정함의 글 — 바뀌는 칸만 · 컴퓨터는 이름과 주인으로
//   C3  고를 수 없는 컴퓨터 · 모르는 깊이 → 거절되고 그대로다 · 책임자를 바꾸면 그 사람의 컴퓨터를 다시 고르라고 한다
//   R1  최근 실행 — 실행 코어의 것과 옛 길의 것이 때 차례로 섞인다 · 다른 에이전트의 것은 없다
//   R2  대화는 어디서 돌아 어떻게 끝났는지만 — 물은 말 · 답 · 실패한 까닭이 책임자에게도 실리지 않는다 / 맡긴 일의 결과와 실패한 까닭은 책임자와 관리자만 본다
//   R3  쓴 토큰과 비용 — 이어 돈 구간의 것을 더한다 · 남의 실행 것은 섞이지 않는다 · 작업 기록이 없거나(지워짐 · 아직 안 띄움) 꼴이 이상하면 비우고 목록은 그대로 나온다
//       맡긴 일의 것은 화면을 보는 누구에게나(옛 길과 같다) · 대화의 것은 책임자와 관리자에게만
//   H7  도구를 적었는데 읽을 이름이 없는 서브에이전트 → 싣지 않고(H1 의 목록에 없다) 설정 화면이 까닭을 말한다(H5)
//   H1  모두에게 가는 훅 — 도구에 붙는 것만 에이전트에게 실린다 · 세션의 시작과 끝에 붙는 것은 실리지 않는다 · 기본 에이전트가 아니어도 같다
//   H2  세션에 붙는 훅도 그 에이전트에게 따로 배정하면 실린다 · 금지하면 도구에 붙는 것도 빠진다 · 몇 사람만 받는 훅은 오지 않는다
//   H3  짝훅이 있는 스킬 — 컴퓨터를 쓰는 실행에는 훅과 함께 오고, 쓰지 않는 실행에는 오지 않는다 · 짝훅이 실리지 않으면 스킬도 오지 않는다
//   H4  컴퓨터를 쓰지 않는 실행(가입하지 않은 사람의 부탁) → 훅 · 서브에이전트 · 커맨드가 하나도 없다
//   H5  설정 화면이 같은 말을 한다 — 실리는 것과 까닭
//   H6  끝난 실행 · 없는 실행에는 주지 않는다
//   H8  훅을 부르지 못하는 AI 도구(코덱스)로 도는 실행 → 기본값으로 온 훅과 그 훅이 지키는 스킬이 빠지고 뺀 이름이 남는다 · 에이전트에게 짚어 켠 훅 · 필수 훅은 남는다(그것 없이 돌지 않게)
//   H8b 같은 정기 업무의 계정을 바꾸면 공용과 실제 하네스 전용 스킬만 간다. 코덱스에서 실행할 수 없는 필수 훅은 조용히 생략하지 않는다.
//   H9  라이블리가 심은 훅 → 도구에 붙어도 싣지 않는다 · 이 에이전트에게 따로 배정하면 싣는다
import { policyWorld } from "./test-world.mjs";

await policyWorld("run_setup", async ({ D1, P, U1, U3_COLLEAGUE, W1, ask, chk, decide, inW, open, own, record, sql }) => {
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

  //  ★ 만든 사람(관리자)을 적어도 그 사람이 맡긴 일이 되지 않는다 — 그렇게 읽던 때에는 아무 봇의 글이나 셸을 켜고 기본 에이전트의 도구를 37개에서 160개로 늘렸다(2026-12-22 실측).
  const bot = { actor: { system: "slack", externalId: "B1", kind: "automation", memberId: null, standing: "unknown", assurance: "none" }, trigger: "event", createdBy: "boss", appId: null }, like = (on) => inW(W1, () => record.call("agent_define", { surface: "web", member: "boss", admin: true }, { key: "liv", like_member: on, reason: "시험", apply: true }));
  const t7 = await open({ conv: "t7", agent: "closed", requester: bot, mode: "autonomous" }), t7own = await open({ conv: "t7o", agent: "closed", requester: { ...work("closed"), trigger: "event" }, mode: "autonomous" }); await like(true);
  const t7liv = await open({ conv: "t7l", agent: "liv", requester: bot, mode: "autonomous" }), t7ask = await open({ conv: "t7a", agent: "liv" }); await like(false); const MAKE = "project_create_v6", at = (r) => (r.r.ok ? [r.r.policy.setup.builtin, r.r.policy.setup.home, r.r.policy.tools.includes(MAKE)] : r.r);
  //  관리자가 아닌 사람이 만든 것으로 적힌 경로 — 강등된 관리자다. 요청할 수 있는 사람이면 살고, 좁혀 둔 에이전트에서는 멈춘다.
  const by = async (createdBy, agent, conv) => (await open({ conv, agent, requester: { ...bot, createdBy }, mode: "autonomous" })).r.ok, demoted = [await by("u2", "liv", "t7d1"), await by("u2", "closed", "t7d2"), await by("u1", "closed", "t7d3")];
  chk("T7 강등된 관리자의 경로는 요청할 수 있는 사람의 것일 때만 산다", eq(demoted, [true, false, true]), demoted);
  //  떠난 관리자 — 관리 권한이 적힌 채 비활성이 된 사람이다.
  const { upsertMember } = await import(new URL("../../../dist/org/store/members.js", import.meta.url).href), ex = (state) => inW(W1, () => upsertMember({ id: "exboss", display_name: "떠날 관리자", state, scopes: ["items", "context", "memory", "admin", "runtime"] }, "pgt"));
  await ex("active"); const before = [await by("exboss", "closed", "t7e1"), await by("exboss", "liv", "t7e2")]; await ex("inactive"); const left = [await by("exboss", "closed", "t7e3"), await by("exboss", "liv", "t7e4")];
  chk("★ T7 관리자가 떠나면 그 사람이 만든 경로는 어느 에이전트에서도 멈춘다", eq(before, [true, true]) && eq(left, [false, false]), [before, left]);
  chk("★ T7 못 박지 않은 봇의 신호는 컴퓨터도 구성원의 도구도 열지 않는다 — 경로를 만든 관리자를 적어도 같다 · 못 박은 봇의 글(에이전트 자신의 일)은 컴퓨터를 켠다", eq(at(t7), [false, "fresh", false]) && /이 자리에 없고/.test(t7.r.policy.instructions) && eq(at(t7liv), [false, "fresh", false]) && eq(at(t7own), [true, "own", false]) && eq(at(t7ask), [true, "own", true]), [at(t7), at(t7liv), at(t7own), at(t7ask)]);

  // ══════════ 설정 — 모델 · 생각 깊이 · 컴퓨터 ══════════
  await sql(W1, `UPDATE agent SET run_setup = NULL WHERE key = 'closed'`);
  for (const [id, name, owner, shared, on] of [["mac-sp", "책임자의 맥", "sp", false, true], ["team-mac", "함께 쓰는 맥", "boss", true, true], ["mac-u2", "두리의 맥", "u2", false, true], ["mac-off", "꺼 둔 맥", "sp", false, false]]) await sql(W1, `INSERT INTO org_node(id, name, kind, owner_member, shared, enabled) VALUES ($1, $2, 'member', $3, $4, $5)`, [id, name, owner, shared, on]);
  const as = (who, admin) => (o) => inW(W1, async () => { try { return await record.call("agent_define", { surface: "web", member: who, admin }, { key: "closed", reason: "시험", apply: true, ...o }); } catch (e) { return { threw: true, msg: String(e?.message ?? e) }; } }), sponsor = as("sp", false), boss = as("boss", true);
  const saved = async () => (await sql(W1, `SELECT run_setup FROM agent WHERE key = 'closed'`))[0].run_setup, see = (who, admin = false) => inW(W1, () => record.call("agent_overview", { surface: "web", member: who, admin }, { agent: "closed" }));
  const o1 = await see("sp");
  chk("★ C1 설정 화면은 고를 수 있는 컴퓨터만 준다 — 함께 쓰는 것과 책임자의 것", eq([o1.spec.run.model, o1.spec.run.effort, o1.spec.run.node], [null, null, null]) && o1.spec.run.nodes.map((n) => n.id).sort().join() === "mac-sp,team-mac" && !JSON.stringify(o1.spec.run).includes("두리의 맥"), o1.spec.run);
  const judge = (tool, o) => inW(W1, () => record.call(tool, { surface: "web", member: "boss", admin: true }, o));
  const m1 = await sponsor({ model: "claude-opus-5-5", effort: "high" }), after1 = await saved(), m2 = await sponsor({ node: "mac-sp" }), after2 = await saved(), m2b = await sponsor({ model: "claude-haiku-5-5" }), card = await judge("change_get", { id: m2.change_request_id });
  const m3 = await judge("change_review", { id: m2.change_request_id, action: "approve" }), t5n = await open({ conv: "c2", agent: "closed" });
  chk("★ C2 모델은 책임자가 바로 바꾸고, 컴퓨터는 관리자가 확정한다 · 기다리는 사이 바꾼 모델은 되돌아가지 않는다 · 다음 실행부터 실린다", m1.status === "applied" && after1.model === "claude-opus-5-5" && after1.effort === "high" && after1.node === null && m2.status === "proposed" && m2.judge === "role:admin" && after2.node === null && m2b.status === "applied"
    && m3.status === "applied" && eq([t5n.r.policy.setup.model, t5n.r.policy.setup.effort, t5n.r.policy.setup.node], ["claude-haiku-5-5", "high", "mac-sp"]), [m1, after1, m2, after2, m2b, m3, t5n.r.policy?.setup]);
  chk("★ C4 판정하는 사람은 바뀌는 것만, 누구의 컴퓨터인지까지 읽는다", card.effect === "에이전트를 고친다 — 도는 컴퓨터 워크스페이스의 실행 자리 → «책임자의 맥»(책임자의 컴퓨터)", card.effect);
  const bad = [await boss({ node: "mac-u2" }), await boss({ node: "mac-off" }), await boss({ effort: "아주 깊게" }), await boss({ sponsor_member: "sp2" })], kept = await saved(), moved = await boss({ sponsor_member: "sp2", node: "" });
  chk("★ C3 고를 수 없는 것은 거절되고 그대로다 · 책임자를 바꾸면 그 사람의 컴퓨터를 다시 고르게 한다", bad.every((x) => x.threw) && /책임자의 컴퓨터/.test(bad[0].msg) && /node 를 다시 정한다/.test(bad[3].msg) && kept.node === "mac-sp" && moved.status === "applied" && (await saved()).node === null, [bad.map((x) => x.msg), kept, moved]);
  await boss({ sponsor_member: "sp", model: "", effort: "" });

  // ══════════ 최근 실행 ══════════
  const conv = async (key, scope) => Number((await sql(W1, `INSERT INTO org_agent_conversation(system, installation_id, conversation_key, agent_key, audience) VALUES ('slack', 'i1', $1, 'closed', $2::jsonb) RETURNING id`, [key, JSON.stringify({ scope, placeKey: key, memberId: null, hasExternal: false })]))[0].id);
  const run = async (o) => sql(W1, `INSERT INTO org_agent_run(conversation_id, state, requester, requester_key, requester_member, mode, audience, asked_agent, agent, prompt, result_text, error_message, work, created_at, ended_at) VALUES ($1, $2, '{}'::jsonb, 'k', $3, $4, $5::jsonb, $6, $7::jsonb, $8, $9, $10, $11::jsonb, now() - ($12 || ' minutes')::interval, now()) RETURNING id`,
    [o.conv, o.state, o.by ?? "u1", o.mode ?? "shared", JSON.stringify({ scope: o.scope, placeKey: o.work ? "lively:work:closed" : "p", memberId: null, hasExternal: false }), o.key ?? "closed", JSON.stringify({ key: o.key ?? "closed", name: "x" }), o.prompt ?? "연봉이 얼마인지 알려 줘", o.result ?? null, o.error ?? null, o.work ? JSON.stringify(o.work) : null, String(o.ago)]);
  const cDm = await conv("dm1", "person"), cCh = await conv("ch1", "channel"), cW = await conv("w1", "group");
  await run({ conv: cDm, state: "done", scope: "person", mode: "personal", result: "연봉은 비밀입니다", ago: 5 }); await run({ conv: cCh, state: "failed", scope: "channel", error: "채널에서 물은 것이 실패한 까닭", ago: 4 }); await run({ conv: cW, state: "done", scope: "group", mode: "autonomous", work: { agentKey: "closed", routine: "daily", title: "매일 점검" }, result: "점검 결과 이상 없음", ago: 3 }); await run({ conv: cW, state: "failed", scope: "group", mode: "autonomous", work: { agentKey: "closed", routine: "daily", title: "저녁 점검" }, error: "고객 명단을 읽다 멈췄다", ago: 6 }); await run({ conv: cCh, state: "waiting", scope: "channel", ago: 2 }); await run({ conv: cCh, state: "done", scope: "channel", key: "liv", ago: 1 });
  await sql(W1, `INSERT INTO org_app_ai_run(app_id, label, status, source, record_agent, requester, requester_kind, kind, account_kind, executor, prompt, created_at) VALUES ('agent-record', '옛 길의 실행', 'done', 'schedule', 'closed', 'boss', 'member', 'agent', 'api_key', 'job', 'p', now() - interval '210 seconds')`).catch(async (e) => { chk("준비 — 옛 길의 실행 행", false, String(e?.message ?? e)); });
  const bySp = (await see("sp")).runs, byU2 = (await see("u2")).runs, byBoss = (await see("boss", true)).runs, list = (await inW(W1, () => record.call("agent_list", { surface: "web", member: "u2" }, {}))).agents.find((a) => a.key === "closed").last_run;
  chk("★ R1 실행 코어와 옛 길의 것이 때 차례로 섞인다 · 다른 에이전트의 것은 없다 · 목록의 마지막 실행도 같다", bySp.map((r) => `${r.label}:${r.status}`).join(" | ") === "채널 대화:waiting | 매일 점검:done | 옛 길의 실행:done | 채널 대화:failed | 1:1 대화:done | 저녁 점검:failed" && list.status === "waiting", [bySp.map((r) => `${r.label}:${r.status}`), list]);
  chk("★ R2 대화의 내용은 책임자에게도 실리지 않는다 · 맡긴 일의 결과와 실패한 까닭은 책임자와 관리자만 본다", [bySp, byU2, byBoss].every((x) => !/연봉|실패한 까닭/.test(JSON.stringify(x))) && [bySp, byBoss].every((x) => /점검 결과 이상 없음/.test(JSON.stringify(x)) && /고객 명단/.test(JSON.stringify(x))) && !/점검 결과|고객 명단/.test(JSON.stringify(byU2)) && byU2.some((r) => r.label === "저녁 점검" && r.status === "failed"), [bySp, byU2]);

  //  쓴 양 — 구간마다 작업 하나가 돌고, 그 작업의 결과에 토큰과 비용이 남는다.
  const spent = async (o, results) => { const id = Number((await run(o))[0].id); for (const [i, result] of results.entries()) { const seg = Number((await sql(W1, `INSERT INTO org_agent_run_segment(run_id, n, why, state, executor) VALUES ($1, $2, 'start', 'ended', 'job') RETURNING id`, [id, i + 1]))[0].id);
    if (result !== undefined) await sql(W1, `INSERT INTO org_agent_job(status, requester, account_kind, cwd, prompt, timeout_sec, reaped, run_segment, result) VALUES ('done', 'boss', 'api_key', '/w', 'p', 60, true, $1, $2::jsonb)`, [seg, JSON.stringify(result)]); } return id; };
  const use = (i, o, c) => ({ usage: { input_tokens: i, output_tokens: o, cache_read_input_tokens: 90000 }, cost_usd: c }), W = { conv: cW, state: "done", scope: "group", mode: "autonomous" }, T = (title) => ({ agentKey: "closed", routine: "daily", title });
  const codex = (i, cached, wrote, o) => ({ usage: { input_tokens: i, cached_input_tokens: cached, cache_write_input_tokens: wrote, output_tokens: o } });
  await spent({ ...W, work: T("코덱스로 돈 일"), ago: 1 }, [codex(5000, 4000, 300, 7), codex(10, 4000, 0, 2)]);
  await spent({ ...W, work: T("두 번에 나눠 돈 일"), ago: 0.9 }, [use(10, 2000, 0.25), use(5, 1000, 0.5)]); await spent({ ...W, work: T("기록이 지워진 일"), ago: 0.8 }, [undefined]); await spent({ ...W, work: T("꼴이 이상한 일"), ago: 0.7 }, [{ usage: { input_tokens: "많이", output_tokens: null }, cost_usd: "비쌈" }, null, { usage: [] }]);
  await spent({ conv: cDm, state: "done", scope: "person", mode: "personal", ago: 0.6 }, [use(1, 700, 0.75)]); await spent({ ...W, work: { ...T("남의 일"), agentKey: "liv" }, key: "liv", ago: 0.5 }, [use(1, 99999, 99)]);
  const used = async (who, admin) => (await see(who, admin)).runs.slice(0, 5).map((r) => [r.label, r.tokens, r.cost_usd]), WORK = [["꼴이 이상한 일", null, null], ["기록이 지워진 일", null, null], ["두 번에 나눠 돈 일", 3015, 0.75], ["코덱스로 돈 일", 709, null]];
  const u = { sp: await used("sp"), boss: await used("boss", true), u2: await used("u2") };
  chk("★ R3 맡긴 일이 쓴 토큰과 비용은 이어 돈 구간까지 더해 보인다 · 입력은 하네스와 관계없이 캐시를 뺀 것이다 · 기록이 없거나 이상하면 비운다 · 대화가 쓴 것은 책임자와 관리자에게만 보인다", eq(u.sp, [["1:1 대화", 701, 0.75], ...WORK]) && eq(u.boss, u.sp) && eq(u.u2, [["1:1 대화", null, null], ...WORK]), u);

  //  #6745 어느 계정으로 왜 — 마지막 구간의 것. 로그인한 적이 없어 지나친 것은 까닭이 아니다.
  const acct = (id, provider = "anthropic") => ({ kind: "login", provider, id }), noted = async (o, notes) => { const id = Number((await run(o))[0].id); for (const [i, n] of notes.entries()) await sql(W1, `INSERT INTO org_agent_run_segment(run_id, n, why, state, executor, account) VALUES ($1, $2, 'start', 'ended', 'job', $3::jsonb)`, [id, i + 1, n ? JSON.stringify(n) : null]); return id; };
  await sql(W1, `INSERT INTO org_ai_account(kind, provider, id, name, workspace_sort) VALUES ('login', 'anthropic', 'shared-claude-0000000c', '운영팀 Max', 0)`);
  await noted({ conv: cDm, state: "done", scope: "person", mode: "personal", ago: 0.4 }, [{ account: acct("u1"), why: "requester", passed: [] }, { account: acct("shared-claude-0000000c"), why: "workspace", passed: [{ account: acct("u1"), why: "requester", code: "limit", until: 1797955371394 }, { account: acct("u2"), why: "assigned", code: "none", until: null }] }]);
  await noted({ ...W, work: T("키로 돈 일"), ago: 0.3 }, [{ account: { kind: "key", provider: "anthropic", id: "workspace" }, why: "workspace", passed: [] }]); await noted({ ...W, work: T("적힌 것이 없는 일"), ago: 0.2 }, [null]);
  const paid = async (who, admin) => (await see(who, admin)).runs.slice(0, 3).map((r) => [r.label, r.account ?? null]), who = { sp: await paid("sp"), boss: await paid("boss", true), u1: await paid("u1") }, first = who.sp[2]?.[1];
  chk("★ R4 실행이 쓴 계정과 까닭 — 이어 돈 실행은 마지막 구간의 것이고, 막혀서 지나친 계정이 함께 온다 · 계정의 id 는 싣지 않는다", first?.name === "운영팀 Max" && first.owner_name === null && first.why === "workspace" && first.passed.length === 1 && first.passed[0].code === "limit" && !!first.passed[0].owner_name && who.sp[1][1]?.kind === "key" && who.sp[0][1] === null && !/shared-claude|"u1"|"id"/.test(JSON.stringify(who.sp)), who.sp);
  chk("★ R5 계정은 책임자와 관리자에게만 — 대화를 한 본인에게도 실행 목록으로는 보이지 않는다", eq(who.boss, who.sp) && who.u1.every((x) => x[1] === null), who.u1);

  // ══════════ 훅 · 서브에이전트 · 커맨드 ══════════
  const D = new URL("../../../dist", import.meta.url).href.replace(/\/$/, ""), { upsertOrgHook } = await import(`${D}/org/store/hooks.js`), { upsertOrgHarnessAsset } = await import(`${D}/org/store/harness-assets.js`), { setHarnessRule } = await import(`${D}/org/store/harness-rules.js`), { agentAssets } = await import(`${D}/v6/record/run-assets.js`);
  const ctx = { actor: "boss", source: "pgt" }, mkHook = (id, event, matcher, more = {}) => inW(W1, () => upsertOrgHook({ id, harness: "all", event, matcher, source_code: `process.exit(0); // ${id}`, enabled: true, ...more }, ctx)), mkAsset = (id, kind, more = {}) => inW(W1, () => upsertOrgHarnessAsset({ id, kind, description: `${id} 설명`, body: `${id} 본문`, enabled: true, ...more }, ctx));
  await mkHook("guard-shell", "PreToolUse", "Bash"); await mkHook("name-session", "SessionStart", null); await mkHook("few-only", "PreToolUse", "Bash", { target_members: ["u2"] }); await mkHook("codex-only", "PreToolUse", "Bash", { harness: "codex" });
  await mkAsset("reviewer", "subagent"); await mkAsset("wide", "subagent", { frontmatter: { tools: "Bash(git status:*)" } }); await mkAsset("greet", "command"); await mkAsset("danger", "skill", { paired_hook_id: "guard-shell" }); await mkAsset("loose", "skill", { paired_hook_id: "name-session" }); await mkAsset("plain", "skill");
  const rule = (kind, id, agent, r) => inW(W1, () => setHarnessRule({ kind, id, subject: { kind: "agent", id: agent } }, r, null, ctx)), kit = (id) => inW(W1, () => P.runKit(id)), skills = async (id) => (await inW(W1, () => P.runSkills(id))).map((s) => s.id).filter((x) => ["danger", "loose", "plain"].includes(x)).sort().join();
  const mine = (k) => k.files.map((f) => f.path).filter((p) => /guard-shell|name-session|few-only|codex-only|reviewer|wide|greet/.test(p)).sort().join(" "), LIV = "agents/reviewer.md commands/greet.md hooks/guard-shell.mjs";
  const h1 = await open({ conv: "h1" }), k1 = await kit(h1.id), k1o = await kit((await open({ conv: "h1o", agent: "closed" })).id);
  chk("★ H1 에이전트는 모두에게 가는 것 가운데 도구에 붙는 훅과 서브에이전트 · 커맨드를 싣는다 — 기본 에이전트가 아니어도 같다", mine(k1) === LIV && k1.hooks.PreToolUse.some((e) => /guard-shell/.test(e.hooks[0].command) && e.matcher === ".*(?:Bash).*") && !k1.hooks.SessionStart && mine(k1o) === LIV, [mine(k1), mine(k1o)]);
  chk("★ H3 짝훅이 있는 스킬은 훅과 함께 온다 · 짝훅이 실리지 않는 스킬은 오지 않는다", (await skills(h1.id)) === "danger,plain", await skills(h1.id));
  await rule("hook", "name-session", "liv", "on"); const k2 = await kit(h1.id), s2 = await skills(h1.id); await rule("hook", "guard-shell", "liv", "forbid"); const k3 = await kit(h1.id), s3 = await skills(h1.id);
  chk("★ H2 세션에 붙는 훅도 따로 배정하면 실린다(그 훅을 기다리던 스킬도) · 금지한 훅은 빠지고 그 훅이 지키던 스킬도 빠진다", !!k2.hooks.SessionStart && /name-session/.test(mine(k2)) && s2 === "danger,loose,plain" && !/guard-shell/.test(mine(k3)) && s3 === "loose,plain", [mine(k2), s2, mine(k3), s3]);
  const view = Object.fromEntries((await inW(W1, () => agentAssets("liv"))).assets.map((a) => [`${a.kind}:${a.id}`, `${a.on ? "받음" : "안 받음"} ${a.not_carried ?? "-"}`]));
  await rule("hook", "guard-shell", "liv", null); await rule("hook", "name-session", "liv", null);
  const view2 = Object.fromEntries((await inW(W1, () => agentAssets("liv"))).assets.map((a) => [`${a.kind}:${a.id}`, `${a.on ? "받음" : "안 받음"} ${a.not_carried ?? "-"}`]));
  chk("★ H5 설정 화면이 실행과 같은 말을 한다", view["hook:guard-shell"].startsWith("안 받음") && view["hook:name-session"] === "받음 -" && view["skill:danger"].endsWith("paired_hook") && view2["hook:name-session"] === "받음 session_hook" && view2["hook:guard-shell"] === "받음 -" && view2["hook:codex-only"].endsWith("other_harness") && view2["skill:loose"] === "받음 paired_hook" && view2["subagent:reviewer"] === "받음 -" && view2["subagent:wide"] === "받음 unread_tools" && view2["hook:few-only"].startsWith("안 받음"), [view, view2]);
  //  라이블리가 심은 훅은 도구에 붙는 것도 사람의 작업 세션(프로젝트 폴더 맞추기 · 세션을 프로젝트에 붙이기)을 본다 — 사람의 컴퓨터에서 도는 실행이면 그 컴퓨터 주인의 토큰으로 라이블리를 부른다.
  await mkHook("project-push-tool", "PostToolUse", ".*"); await mkHook("project-bind-nudge", "PreToolUse", "Write"); await mkHook("after-tool", "PostToolUse", ".*");
  const seeds = (k) => k.files.map((f) => f.path).filter((p) => /project-push-tool|project-bind-nudge|after-tool/.test(p)).sort().join(" "), k6 = await kit(h1.id), v6 = (await inW(W1, () => agentAssets("liv"))).assets.find((a) => a.id === "project-push-tool");
  await rule("hook", "project-push-tool", "liv", "on"); const k6b = await kit(h1.id); await rule("hook", "project-push-tool", "liv", null);
  chk("★ H9 라이블리가 심은 훅은 도구에 붙어도 싣지 않는다 — 워크스페이스가 만든 훅은 싣고, 이 에이전트에게 따로 배정한 것은 싣는다 · 설정 화면도 같은 말을 한다", seeds(k6) === "hooks/after-tool.mjs" && v6?.on === true && v6.not_carried === "session_hook" && seeds(k6b) === "hooks/after-tool.mjs hooks/project-push-tool.mjs", [seeds(k6), v6, seeds(k6b)]);
  const h4 = await open({ conv: "h4", actor: U3_COLLEAGUE, agent: "open-out" }); for (const [k, id] of [["hook", "guard-shell"], ["subagent", "reviewer"], ["skill", "danger"], ["skill", "plain"]]) await rule(k, id, "open-out", "on");
  const k4 = await kit(h4.id), same4 = await kit((await open({ conv: "h4b", agent: "open-out" })).id);
  chk("★ H4 · H3 컴퓨터를 쓰지 않는 실행에는 훅 · 서브에이전트가 없고 짝훅이 있는 스킬도 오지 않는다 · 같은 에이전트라도 구성원의 부탁이면 온다", eq(k4, { files: [], hooks: null }) && (await skills(h4.id)) === "plain" && mine(same4) === LIV, [k4, await skills(h4.id), mine(same4)]);
  //  훅을 부르지 못하는 AI 도구(코덱스)로 도는 실행 — 기본값으로 온 훅은 빠지고, 이 에이전트나 에이전트 전체에 정해 준 것과 필수는 남는다(판을 세우는 쪽이 그것을 보고 멈춘다)
  const noHooks = (id) => inW(W1, () => P.runKit(id, { hooks: false })), noHookSkills = async (id) => (await inW(W1, () => P.runSkills(id, { hooks: false }))).map((s) => s.id).filter((x) => ["danger", "loose", "plain"].includes(x)).sort().join();
  const h7 = await open({ conv: "h7", agent: "closed" }), k7 = await noHooks(h7.id), s7 = await noHookSkills(h7.id), k7all = await kit(h7.id), kept7 = [];
  for (const [subject, r] of [[{ kind: "agent", id: "closed" }, "on"], [{ kind: "agents", id: "" }, "on"], [{ kind: "all", id: "" }, "require"], [{ kind: "people", id: "" }, "on"], [{ kind: "all", id: "" }, "on"]]) {
    await inW(W1, () => setHarnessRule({ kind: "hook", id: "guard-shell", subject }, r, null, ctx)); kept7.push(!!(await noHooks(h7.id)).hooks); await inW(W1, () => setHarnessRule({ kind: "hook", id: "guard-shell", subject }, null, null, ctx));
  }
  chk("★ H8 훅을 부르지 못하는 AI 도구에는 기본값으로 온 훅과 그 훅이 지키는 스킬이 빠지고, 무엇을 뺐는지 남는다 — 서브에이전트 · 커맨드는 그대로다", k7.hooks === null && k7.left?.includes("guard-shell") && !k7.files.some((f) => f.path.startsWith("hooks/")) && mine(k7) === "agents/reviewer.md commands/greet.md" && s7 === "plain" && k7all.left === undefined && !!k7all.hooks, [k7.left, mine(k7), s7]);
  chk("★ H8 에이전트에게 짚어 켠 훅과 필수로 정한 훅은 남는다 — 그것 없이 돌지 않게 · 사람 전체나 모두에게 켠 기본값은 남지 않는다", kept7.join() === "true,true,true,false,false", kept7);
  {
    await mkHook("claude-only", "PreToolUse", "Bash", { harness: "claude" });
    for (const harness of ["all", "claude", "codex"]) {
      await mkAsset("h8-" + harness, "skill", { harness });
      await rule("skill", "h8-" + harness, "closed", "on");
    }
    await mkAsset("h8-guarded", "skill", { paired_hook_id: "codex-only" });
    const h8 = await open({ conv: "h8", agent: "closed", requester: work("closed"), audience: place, mode: "autonomous" });
    chk("H8e 계정 자동 선택 전에는 공용 스킬만 미리 안내한다",
      h8.r.ok && h8.r.policy.setup.model === null && h8.r.policy.instructions.includes("h8-all")
      && !/h8-claude|h8-codex/.test(h8.r.policy.instructions), h8.r.ok && h8.r.policy.setup.model);
    const claude = { harness: "claude", hooks: true }, codex = { harness: "codex", hooks: false };
    const evaluate=(runId,harness)=>inW(W1,()=>P.resolvePolicy({...h8.input,runId,boundHarness:harness}));
    const fixed=await evaluate("h8-auto-codex","codex");
    chk("H8f 배정한 계정의 하네스를 확인하고 실제 실을 스킬만 안내한다",
      fixed.ok && fixed.policy.kitHarness==="codex" && fixed.policy.instructions.includes("h8-codex") &&
      !fixed.policy.instructions.includes("h8-claude") && !fixed.policy.instructions.includes("h8-guarded"));
    const selected = async (can) => (await inW(W1, () => P.runSkills(h8.id, can)))
      .map((s) => s.id).filter((id) => id.startsWith("h8-")).sort().join();
    const lists = [await selected(claude), await selected(codex), await selected(claude)];
    chk("H8b 같은 정기 업무에 계정을 바꿔도 그 하네스의 스킬만 오고 짝훅이 없는 스킬은 오지 않는다",
      eq(lists, ["h8-all,h8-claude", "h8-all,h8-codex", "h8-all,h8-claude"]), lists);
    const files = async (can) => inW(W1, () => P.runKit(h8.id, can));
    const c = await files(claude), x = await files(codex);
    chk("H8b 클로드에는 클로드 전용 훅이 오고 코덱스에는 기본 훅 파일이 오지 않는다",
      c.files.some((f) => f.path === "hooks/claude-only.mjs") && !c.files.some((f) => f.path === "hooks/codex-only.mjs")
      && x.hooks === null && !x.files.some((f) => f.path.startsWith("hooks/")) && x.left?.includes("codex-only"),
      [c.files.map((f) => f.path), x.files.map((f) => f.path), x.left]);
    for (const id of ["guard-shell", "codex-only", "claude-only"]) {
      const target = { kind: "hook", id, subject: { kind: "all", id: "" } };
      await inW(W1, () => setHarnessRule(target, "require", null, ctx));
      let blocked;
      try {
        // 실행 정책이 거절하거나, 남은 훅을 본 작업 실행기가 시작을 거절한다.
        const first=await evaluate("h8-required-"+id,"codex");
        chk("H8f 지정한 훅 없이는 계정이 정해진 순간부터 실행을 거절한다 "+id,
          !first.ok && first.code==="policy_denied" && /훅/.test(first.message));
        const next = await files(codex);
        blocked = !!next.hooks && Object.keys(next.hooks).length > 0;
      } catch (e) {
        if (!/훅/.test(e.message)) throw e;
        blocked = true;
      } finally {
        await inW(W1, () => setHarnessRule(target, null, null, ctx));
      }
      chk(`H8b 필수 훅 ${id} 없이 코덱스 업무를 시작할 수 없다`, blocked);
    }
    chk("H8b 필수 설정을 풀면 같은 업무의 코덱스 실행에 차단이 남지 않는다", (await files(codex)).hooks === null);
    // 실행을 접수할 때의 선택만 고정한다. 대기 중 웍스에서 배정을 거두면 시작 직전에 다시 확인한다.
    const assign = (id) => sql(W1, "UPDATE agent_run_policy SET execution=$2::jsonb WHERE run_id=$1",
      [h8.id, JSON.stringify({ hooks:[id] })]);
    const loadKit = (can) => inW(W1, () => P.runKit(h8.id, can, {includeSkills:true}));
    const refusal = async (can) => {
      try { await loadKit(can); return ""; } catch(e) { if (!/훅/.test(e.message)) throw e; return e.message; }
    };
    await assign("guard-shell");
    const ok = await loadKit(claude);
    const unsupported = await refusal(codex);
    await rule("hook", "guard-shell", "closed", "forbid");
    const revoked = await refusal(claude);
    await rule("hook", "guard-shell", "closed", null);
    await mkHook("guard-shell", "PreToolUse", "Bash", {enabled:false});
    const disabled = await refusal(claude);
    await mkHook("guard-shell", "PreToolUse", "Bash");
    await assign("no-such-guard");
    const absent = await refusal(claude);
    await assign("guard-shell");
    chk("H8c 업무에서 직접 고른 훅과 스킬의 배정을 함께 읽고 미지원·회수·중지·부재 시 시작하지 않는다",
      ok.files.some(f=>f.path==="hooks/guard-shell.mjs") && ok.skills?.some(s=>s.id==="danger")
      && unsupported && revoked && revoked===disabled && disabled===absent && !absent.includes("no-such-guard")
      && !!(await loadKit(claude)).hooks, [!!ok.skills,!!unsupported,!!revoked,!!disabled,!!absent]);
    await sql(W1, "UPDATE agent_run_policy SET execution=$2::jsonb WHERE run_id=$1",
      [h8.id, JSON.stringify({hooks:["guard-shell"],readOnly:true})]);
    let skipped=false;
    try { await selected(claude); } catch (e) { if (!/훅/.test(e.message)) throw e; skipped=true; }
    chk("H8d 구판에 저장된 읽기 전용 업무도 스킬만 준비하다가 직접 고른 훅을 빼고 시작할 수 없다",
      skipped && !!(await refusal(claude)));
  }
  await inW(W1, () => P.closeRun(h1.id, "시험")); const gone = []; for (const id of [h1.id, "no-such-run"]) { try { await kit(id); gone.push("줌"); } catch { gone.push("거절"); } }
  chk("H6 끝난 실행 · 없는 실행에는 주지 않는다", gone.join() === "거절,거절", gone);

  await own.query(`ALTER TABLE agent DROP COLUMN run_setup`);
  const t6 = await open({ conv: "t6", agent: "closed" });
  chk("T6 칸이 아직 없는 DB 에서도 기본값으로 돈다", t6.r.ok && eq(t6.r.policy.setup, { builtin: true, home: "own", ...bare }), t6.r.ok ? t6.r.policy.setup : t6.r);
});
