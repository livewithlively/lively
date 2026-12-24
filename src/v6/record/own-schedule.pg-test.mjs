// 에이전트가 자기 일정을 스스로 바꾸는가(#6802 · 대표 결정 2026-12-24 «에이전트면 자기가 언제 도는지 정할 수 있어야 한다»). 실제 Postgres 필요.
//    npm run build && ITEMS_DATABASE_URL=... node src/v6/record/own-schedule.pg-test.mjs
//  진짜 실행 토큰으로 진짜 /mcp 의 agent_define 을 부른다 — 누가 시킨 실행인지는 토큰에서만 나온다.
//  이게 틀리면: 에이전트가 제 일정을 못 바꾸고 사람을 기다리거나, 슬랙의 아무 글이나 남의 에이전트를 깨우고 멈추거나, 사람이 멈춰 둔 일이 말없이 다시 돌거나,
//   일정을 바꾸는 척하며 할 일 · 권한까지 판정 없이 바꾼다.
//
//  사양 엣지 표(행 = 확인 하나 이상)
//   S1  정기 업무 중 스스로 때를 바꿈 → 바로 반영 · 정기 작업 행도 바뀜 · 안 적은 칸(이름 · 할 일 · 시간 상한)은 그대로
//   S2  스스로 끄고 다시 켬 → 둘 다 바로
//   S3  사람이 끈 것을 스스로 켬 → 판정을 기다림 · 그 사이 스스로 껐던 적이 있어도 마지막에 끈 쪽을 본다
//   S4  한 시간에 한 번 → 바로 · 30분마다 → 판정 · 사람이 정해 둔 잦은 때는 그대로 두고 끄기만 → 바로
//   S5  할 일 · 이름 · 시간 상한 · 더하기 · 빼기 · 다른 설정과 함께 → 판정
//   S6  메신저에서 책임자가 시킴 → 바로(책임자의 이름으로) · 사람이 끈 것도 켠다 · 책임자가 시켜 끈 것은 스스로 못 켠다
//   S7  메신저에서 다른 구성원 · 가입하지 않은 사람이 시킴 · 봇 글 신호 → 판정
//   S8  남의 에이전트의 일정 → 판정
//   S9  책임자가 권한 유형을 «사전 승인» 으로 적어 둠 → 판정 · «금지» → 거절
//   S10 부탁한 사람(asked_by)이 있는 리듬의 때를 스스로 바꿈 → 바로 · 그 사람은 지워진다(그 사람의 계정을 쓰지 않는다)
//   S11 «지금 깨우기» 로 도는 중 → 스스로 한 것으로 본다(책임자가 눌렀어도 사람이 끈 것은 못 켠다)
import { policyWorld } from "./test-world.mjs";

await policyWorld("own_schedule", async ({ U1, U4_EXTERNAL, W1, callIt, chk, define, inW, itemsPool, lively, open, record, sql, token }) => {
  const KEY = "clock", CRON = `agent:${KEY}:daily`, sponsor = lively("sp"), work = { scope: "group", placeKey: `lively:work:${KEY}`, memberId: null, hasExternal: false };
  const BASE = [{ key: "daily", title: "아침 점검", cron: "0 8 * * 1-5", task_md: "어제 것을 본다", timeout_min: 40, enabled: true }, { key: "weekly", title: "주간 정리", cron: "0 10 * * 1", task_md: "한 주를 묶는다", enabled: true }];
  const all = [{ key: "daily" }, { key: "weekly" }], daily = (o) => [{ key: "daily", ...o }, { key: "weekly" }];
  await define(W1, { key: KEY, name: "시계", sponsor_member: "sp", charter_md: "제때 돈다", requesters: [{ kind: "all" }, { kind: "external" }], routines: BASE });
  await define(W1, { key: "other", name: "다른 에이전트", sponsor_member: "sp", charter_md: "다른 일", routines: BASE });
  const human = (routines, extra = {}) => define(W1, { key: KEY, routines, ...extra }), reset = () => human(BASE);
  const self = (key = KEY) => ({ actor: { system: "lively", externalId: `agent:${key}`, kind: "automation", memberId: null, standing: "unknown", assurance: "none" }, trigger: "schedule", createdBy: null, appId: null });
  /** 그 실행의 토큰으로 agent_define 을 부른다. who 를 안 주면 제 정기 업무다. */
  const change = async (routines, { requester = self(), audience = work, mode = "autonomous", key = KEY, more = {} } = {}) => {
    const run = await open({ conv: null, requester, audience, mode, agent: KEY });
    if (!run.r.ok) return { refused: run.r };
    const x = await callIt(await token(run.id), "agent_define", { key, routines, reason: "이때가 낫다", ...more });
    const cr = x.json?.change_request_id ? (await sql(W1, `SELECT status, reviewed_by, proposed_by FROM change_request WHERE id = $1`, [x.json.change_request_id]))[0] : null;
    return { ok: x.ok, status: x.json?.status, note: x.json?.note, by: cr?.reviewed_by ?? null, from: cr?.proposed_by, text: x.ok ? undefined : x.text };
  };
  const said = (actor) => ({ requester: { actor, trigger: "message", createdBy: null, appId: null }, audience: { scope: "channel", placeKey: "C1", memberId: null, hasExternal: false }, mode: "shared" });
  const now = async (key = KEY) => (await sql(W1, `SELECT routines FROM agent WHERE key = $1`, [key]))[0].routines, one = async (k = "daily") => (await now()).find((r) => r.key === k);
  const row = async () => (await sql(W1, `SELECT cron_expr, enabled, updated_by FROM org_cron WHERE id = $1`, [CRON]))[0];
  const direct = (x) => x.ok && x.status === "applied" && x.by === "policy:own-schedule" && x.from === `agent:${KEY}`, waits = (x) => x.ok && x.status === "proposed" && x.by === null;

  const s1 = await change(daily({ cron: "30 7 * * 1-5" })), s1r = await one(), s1c = await row();
  chk("★ S1 정기 업무 중 스스로 때를 바꾸면 바로 반영된다 · 정기 작업 행도 바뀐다 · 안 적은 칸은 그대로다", direct(s1) && s1r.cron === "30 7 * * 1-5" && s1r.title === "아침 점검" && s1r.task_md === "어제 것을 본다" && s1r.timeout_min === 40
    && (await now()).length === 2 && s1c.cron_expr === "30 7 * * 1-5" && s1c.enabled === true && s1c.updated_by === `agent:${KEY}`, { s1, s1r, s1c });

  await reset();
  const s2off = await change(daily({ enabled: false })), s2mid = await row(), s2on = await change(daily({ enabled: true })), s2end = await row();
  chk("★ S2 스스로 끄고 스스로 다시 켠다", direct(s2off) && s2mid.enabled === false && direct(s2on) && s2end.enabled === true, { s2off, s2mid, s2on, s2end });

  await human([{ ...BASE[0], enabled: false }, BASE[1]]);
  const s3 = await change(daily({ enabled: true })), s3r = await one(), s3move = await change(daily({ cron: "0 9 * * *" }));
  const { enabled: _on, ...silent } = BASE[0]; await human([silent, BASE[1]]); const s3keep = (await one()).enabled;
  chk("S3 켬 · 끔을 적지 않고 저장하면 지금 값을 잇는다 — 꺼 둔 것이 말없이 켜지지 않는다", s3keep === false, s3keep);
  chk("★ S3 사람이 끈 리듬은 스스로 켜지 못한다(앞서 스스로 껐던 적이 있어도) · 꺼진 채 때만 바꾸는 것은 된다", waits(s3) && /사람이 꺼 둔/.test(s3.note) && s3r.enabled === false && direct(s3move) && (await row()).enabled === false, { s3, s3r, s3move });

  await reset();
  const s4 = { hourly: await change(daily({ cron: "15 * * * *" })), half: await change(daily({ cron: "*/30 * * * *" })), after: (await one()).cron };
  await human([{ ...BASE[0], cron: "*/10 * * * *" }, BASE[1]]);
  s4.offOften = await change(daily({ enabled: false })); s4.onOften = await change(daily({ enabled: true })); s4.toLess = await change(daily({ cron: "" }));
  chk("★ S4 한 시간에 한 번까지는 바로 · 더 잦으면 판정 · 사람이 정한 잦은 때는 켜고 끄기만 한다", direct(s4.hourly) && waits(s4.half) && /한 시간에 한 번/.test(s4.half.note) && s4.after === "15 * * * *" && direct(s4.offOften) && direct(s4.onOften) && direct(s4.toLess), s4);

  await reset();
  const s5 = {};
  for (const [k, routines, more] of [["task", daily({ cron: "0 7 * * *", task_md: "다른 일" })], ["title", daily({ cron: "0 7 * * *", title: "새 이름" })], ["timeout", daily({ cron: "0 7 * * *", timeout_min: 180 })], ["timeoutGone", daily({ cron: "0 7 * * *", timeout_min: null })],
    ["add", [...daily({ cron: "0 7 * * *" }), { key: "extra", title: "덤", cron: "0 1 * * *", task_md: "더 한다" }]], ["drop", [{ key: "daily", cron: "0 7 * * *" }]], ["swap", [{ key: "daily" }, { key: "weekly2", title: "주간 정리", cron: "0 10 * * 1", task_md: "한 주를 묶는다" }]],
    ["with", daily({ cron: "0 7 * * *" }), { instructions_md: "내 마음대로 한다" }], ["tools", daily({ cron: "0 7 * * *" }), { tools: ["knowledge_search"] }], ["same", all]]) s5[k] = await change(routines, { more });
  chk("★ S5 할 일 · 이름 · 시간 상한 · 더하기 · 빼기 · 다른 설정이 섞이거나 바뀌는 것이 없으면 판정을 기다린다 · 아무것도 바뀌지 않는다", Object.values(s5).every(waits) && JSON.stringify(await now()) === JSON.stringify((await human(BASE), await now())), s5);

  const s6 = { move: await change(daily({ cron: "0 9 * * *" }), said(sponsor)) }; s6.cron = (await one()).cron;
  s6.off = await change(daily({ enabled: false }), said(sponsor)); s6.selfOn = await change(daily({ enabled: true })); s6.stillOff = (await one()).enabled; s6.on = await change(daily({ enabled: true }), said(sponsor)); s6.often = await change(daily({ cron: "*/5 * * * *" }), said(sponsor));
  const bySponsor = (x) => x.ok && x.status === "applied" && x.by === "sp";
  chk("★ S6 메신저에서 책임자가 시키면 책임자의 이름으로 바로 된다 · 책임자가 시켜 끈 것은 스스로 켜지 못한다 · 너무 잦은 때는 책임자가 시켜도 판정함을 거친다", bySponsor(s6.move) && s6.cron === "0 9 * * *" && bySponsor(s6.off) && waits(s6.selfOn) && s6.stillOff === false && bySponsor(s6.on) && waits(s6.often), s6);

  await reset();
  const bot = { requester: { actor: { system: "slack", externalId: "B1", kind: "automation", memberId: null, standing: "unknown", assurance: "none" }, trigger: "event", createdBy: "boss", appId: null } };
  const s7 = { member: await change(daily({ cron: "0 3 * * *" }), said(U1)), outside: await change(daily({ cron: "0 3 * * *" }), said(U4_EXTERNAL)), bot: await change(daily({ enabled: false }), bot) };
  chk("★ S7 다른 구성원 · 가입하지 않은 사람 · 봇의 글이 시킨 것은 판정을 기다린다", waits(s7.member) && /책임자가 아닌/.test(s7.member.note) && (s7.outside.refused || !s7.outside.ok || waits(s7.outside)) && waits(s7.bot) && (await one()).cron === "0 8 * * 1-5" && (await one()).enabled === true, s7);

  const s8 = await change(daily({ cron: "0 3 * * *" }), { key: "other" });
  chk("★ S8 남의 에이전트의 일정은 바로 바꾸지 못한다", s8.status !== "applied" && (await now("other"))[0].cron === "0 8 * * 1-5", s8);

  const right = (tier) => inW(W1, () => record.call("right_propose", { surface: "web", member: "sp" }, { agent: KEY, area: "authority", tier, basis_md: "일정도 내가 본다", reason: "시험", apply: true }));
  await right("pre_approval"); const s9 = { pre: await change(daily({ cron: "0 7 * * *" })) };
  await right("forbidden"); s9.forbidden = await change(daily({ cron: "0 7 * * *" }));
  chk("★ S9 책임자가 권한 유형을 «사전 승인» 으로 적어 두면 일정도 판정을 기다리고 «금지» 면 거절된다", waits(s9.pre) && s9.forbidden.ok === false && /금지/.test(s9.forbidden.text) && (await one()).cron === "0 8 * * 1-5", s9);
  await sql(W1, `UPDATE decision_right SET valid_to = now() WHERE agent_id = (SELECT id FROM agent WHERE key = $1) AND valid_to IS NULL`, [KEY]);

  await sql(W1, `UPDATE agent SET routines = jsonb_set(routines, '{0,asked_by}', '"u1"') WHERE key = $1`, [KEY]);
  const s10off = await change(daily({ enabled: false })), s10kept = (await one()).asked_by, s10 = await change(daily({ cron: "0 7 * * *" })), s10r = await one();
  chk("★ S10 누군가 부탁한 리듬도 때를 바꾼다 — 그 사람은 지워져 그 사람의 AI 계정을 쓰지 않는다 · 끄기만 하면 남는다", direct(s10off) && s10kept === "u1" && direct(s10) && s10r.cron === "0 7 * * *" && !s10r.asked_by, { s10off, s10kept, s10, s10r });

  await reset(); await human([{ ...BASE[0], enabled: false }, BASE[1]]);
  const woke = { requester: { actor: sponsor, trigger: "manual", createdBy: null, appId: null } }, s11 = { on: await change(daily({ enabled: true }), woke), move: await change(daily({ cron: "0 6 * * *" }), woke) };
  chk("★ S11 «지금 깨우기» 로 도는 중에 바꾼 것은 스스로 한 것이다 — 누른 사람이 책임자여도 사람이 끈 것은 켜지 못한다", waits(s11.on) && direct(s11.move), s11);
  void itemsPool;
});
