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
//   S4b 리듬마다는 한 시간에 한 번이어도 합쳐서 하루 24번을 넘음 → 판정 · 때를 빈 글로 없앰(S5 blank) → 판정
//   S4d 합계가 이미 24번을 넘게 정해 둔 것 → 어느 리듬도 늘지 않을 때만 바로(꺼 둔 것의 횟수를 켠 것으로 옮기지 못한다)
//   S7w 업무를 깨우는 메신저 글(trigger manual)로 시킴 → 사람이 시킨 것이다(책임자 본인이 아니면 판정)
//   S12 고장으로 멈춘 리듬 · 안 바뀐 리듬 · 만든 사람 → 스스로 바꿔도 그대로다
//   S13 방금 돌았는데 가까운 때로 거듭 바꿈 → 마지막 실행에서 한 시간이 지난 뒤부터 돈다
//   S11 «지금 깨우기» 로 도는 중 → 스스로 한 것으로 본다(책임자가 눌렀어도 사람이 끈 것은 못 켠다)
import { D, policyWorld } from "./test-world.mjs";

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
  /** 메신저의 사람 글 가운데 업무를 깨우는 글은 trigger 가 manual 이다(messenger/inbound.startTask · org/bridge/agent) — message 만 보면 이 길을 놓친다. */
  const wakes = (actor) => ({ ...said(actor), requester: { actor, trigger: "manual", createdBy: null, appId: null }, mode: "autonomous" });
  const slackPerson = (id, o = {}) => ({ system: "slack", externalId: `U-${id}`, kind: "person", memberId: id, standing: "member", assurance: "proven", displayName: id, ...o });
  const now = async (key = KEY) => (await sql(W1, `SELECT routines FROM agent WHERE key = $1`, [key]))[0].routines, one = async (k = "daily") => (await now()).find((r) => r.key === k);
  const row = async (id = CRON) => (await sql(W1, `SELECT cron_expr, enabled, updated_by, fail_streak, auto_disabled_at IS NOT NULL AS broken, last_run_at FROM org_cron WHERE id = $1`, [id]))[0];
  const direct = (x) => x.ok && x.status === "applied" && x.by === "policy:own-schedule" && x.from === `agent:${KEY}`, waits = (x) => x.ok && x.status === "proposed" && x.by === null;

  const s1 = await change(daily({ cron: "30 7 * * 1-5" })), s1r = await one(), s1c = await row();
  chk("★ S1 정기 업무 중 스스로 때를 바꾸면 바로 반영된다 · 정기 작업 행도 바뀐다 · 안 적은 칸은 그대로다", direct(s1) && s1r.cron === "30 7 * * 1-5" && s1r.title === "아침 점검" && s1r.task_md === "어제 것을 본다" && s1r.timeout_min === 40
    && (await now()).length === 2 && s1c.cron_expr === "30 7 * * 1-5" && s1c.enabled === true && s1c.updated_by === "boss", { s1, s1r, s1c });

  await reset();
  const s2off = await change(daily({ enabled: false })), s2mid = await row(), s2on = await change(daily({ enabled: true })), s2end = await row();
  chk("★ S2 스스로 끄고 스스로 다시 켠다", direct(s2off) && s2mid.enabled === false && direct(s2on) && s2end.enabled === true, { s2off, s2mid, s2on, s2end });

  await human([{ ...BASE[0], enabled: false }, BASE[1]]);
  const s3 = await change(daily({ enabled: true })), s3r = await one(), s3move = await change(daily({ cron: "0 9 * * *" }));
  const { enabled: _on, ...silent } = BASE[0]; await human([silent, BASE[1]]); const s3keep = (await one()).enabled;
  chk("S3 켬 · 끔을 적지 않고 저장하면 지금 값을 잇는다 — 꺼 둔 것이 말없이 켜지지 않는다", s3keep === false, s3keep);
  chk("★ S3 사람이 끈 리듬은 스스로 켜지 못한다(앞서 스스로 껐던 적이 있어도) · 꺼진 채 때만 바꾸는 것은 된다", waits(s3) && /사람이 꺼 둔/.test(s3.note) && s3r.enabled === false && direct(s3move) && (await row()).enabled === false, { s3, s3r, s3move });

  await reset();
  const s4 = { hourly: await change(daily({ cron: "15 0-22 * * *" })), half: await change(daily({ cron: "*/30 * * * *" })), after: (await one()).cron };
  await human([{ ...BASE[0], cron: "*/10 * * * *" }, BASE[1]]);
  s4.offOften = await change(daily({ enabled: false })); s4.onOften = await change(daily({ enabled: true })); s4.toLess = await change(daily({ cron: "40 6 * * *" }));
  chk("★ S4 한 시간에 한 번까지는 바로 · 더 잦으면 판정 · 사람이 정한 잦은 때는 켜고 끄기만 한다", direct(s4.hourly) && waits(s4.half) && /한 시간에 한 번/.test(s4.half.note) && s4.after === "15 0-22 * * *" && direct(s4.offOften) && direct(s4.onOften) && direct(s4.toLess), s4);

  await human([{ ...BASE[0], cron: "0 * * * *" }, BASE[1]]);
  const s4b = { more: await change([{ key: "daily" }, { key: "weekly", cron: "30 * * * *" }]), swap: await change([{ key: "daily", cron: "0 9 * * *" }, { key: "weekly", cron: "30 0-20 * * *" }]) };
  chk("★ S4b 리듬을 모두 합쳐 하루 24번까지다 — 하나씩은 한 시간에 한 번이어도 합쳐서 넘으면 판정", waits(s4b.more) && /하루/.test(s4b.more.note) && direct(s4b.swap), s4b);

  //  끄고 · 다른 리듬을 늘리고 · 다시 켜는 순서로 상한이 올라가지 않는다(격리 리뷰 2차)
  await reset();
  const climb = [await change([{ key: "daily", cron: "0 0-22 * * *" }, { key: "weekly" }]), await change(daily({ enabled: false })), await change([{ key: "daily" }, { key: "weekly", cron: "30 1-23 * * *" }]), await change(daily({ enabled: true }))];
  const total = (await now()).filter((r) => r.enabled !== false).map((r) => r.cron);
  chk("★ S4c 끄고 다른 리듬을 늘린 뒤 다시 켜도 합계는 하루 24번을 넘지 못한다 — 꺼 둔 것도 센다", direct(climb[0]) && direct(climb[1]) && waits(climb[2]) && direct(climb[3]) && total.join("|") === "0 0-22 * * *|0 10 * * 1", { climb, total });

  //  사람이 합계 24번을 넘게 정해 둔 에이전트 — 꺼 둔 리듬의 횟수를 켠 리듬으로 옮겨 실제로 도는 수를 늘리지 못한다(격리 리뷰 3차)
  const [A, B, C] = [{ key: "daily" }, { key: "weekly" }, { key: "third" }], over = () => human([{ ...BASE[0], cron: "0 * * * *", enabled: false }, { ...BASE[1], cron: "0 9 * * *" }, { key: "third", title: "셋째", cron: "0 10 * * *", task_md: "셋째 일", enabled: true }]);
  await over();
  const s4d = { shift: await change([{ ...A, cron: "0 3 * * *" }, { ...B, cron: "0 * * * *" }, C]), kept: (await now()).map((r) => r.cron).join("|"), move: await change([A, { ...B, cron: "0 11 * * *" }, C]), off: await change([A, { ...B, enabled: false }, C]), on: await change([A, { ...B, enabled: true }, C]),
    less: await change([{ ...A, cron: "0 0-21 * * *" }, B, C]), again: await change([{ ...A, cron: "0 * * * *" }, B, C]) };
  chk("★ S4d 합계가 이미 24번을 넘으면 어느 리듬도 늘리지 못한다 — 꺼 둔 것의 횟수를 켠 것으로 옮겨도 판정 · 때 옮기기 · 켜고 끄기 · 줄이기는 바로 · 줄인 뒤 되돌리지 못한다", waits(s4d.shift) && /하루/.test(s4d.shift.note) && s4d.kept === "0 * * * *|0 9 * * *|0 10 * * *"
    && [s4d.move, s4d.off, s4d.on, s4d.less].every(direct) && waits(s4d.again), s4d);

  await reset();
  const s5 = {};
  for (const [k, routines, more] of [["task", daily({ cron: "0 7 * * *", task_md: "다른 일" })], ["title", daily({ cron: "0 7 * * *", title: "새 이름" })], ["timeout", daily({ cron: "0 7 * * *", timeout_min: 180 })], ["timeoutGone", daily({ cron: "0 7 * * *", timeout_min: null })],
    ["add", [...daily({ cron: "0 7 * * *" }), { key: "extra", title: "덤", cron: "0 1 * * *", task_md: "더 한다" }]], ["drop", [{ key: "daily", cron: "0 7 * * *" }]], ["swap", [{ key: "daily" }, { key: "weekly2", title: "주간 정리", cron: "0 10 * * 1", task_md: "한 주를 묶는다" }]],
    ["with", daily({ cron: "0 7 * * *" }), { instructions_md: "내 마음대로 한다" }], ["tools", daily({ cron: "0 7 * * *" }), { tools: ["knowledge_search"] }], ["blank", daily({ cron: "" })], ["same", all]]) s5[k] = await change(routines, { more });
  chk("★ S5 할 일 · 이름 · 시간 상한 · 더하기 · 빼기 · 다른 설정이 섞이거나 바뀌는 것이 없으면 판정을 기다린다 · 아무것도 바뀌지 않는다", Object.values(s5).every(waits) && JSON.stringify(await now()) === JSON.stringify((await human(BASE), await now())), s5);

  const s6 = { move: await change(daily({ cron: "0 9 * * *" }), said(sponsor)) }; s6.cron = (await one()).cron;
  s6.off = await change(daily({ enabled: false }), said(sponsor)); s6.selfOn = await change(daily({ enabled: true })); s6.stillOff = (await one()).enabled; s6.on = await change(daily({ enabled: true }), said(sponsor)); s6.often = await change(daily({ cron: "*/5 * * * *" }), said(sponsor));
  const bySponsor = (x) => x.ok && x.status === "applied" && x.by === "sp";
  chk("★ S6 메신저에서 책임자가 시키면 책임자의 이름으로 바로 된다 · 책임자가 시켜 끈 것은 스스로 켜지 못한다 · 너무 잦은 때는 책임자가 시켜도 판정함을 거친다", bySponsor(s6.move) && s6.cron === "0 9 * * *" && bySponsor(s6.off) && waits(s6.selfOn) && s6.stillOff === false && bySponsor(s6.on) && waits(s6.often), s6);

  await reset();
  const bot = { requester: { actor: { system: "slack", externalId: "B1", kind: "automation", memberId: null, standing: "unknown", assurance: "none" }, trigger: "event", createdBy: "boss", appId: null } };
  const s7w = { member: await change(daily({ enabled: false }), wakes(slackPerson("u1"))), matched: await change(daily({ enabled: false }), wakes(slackPerson("u1", { assurance: "matched" }))), outside: await change(daily({ enabled: false }), wakes(U4_EXTERNAL)), sponsorUnproven: await change(daily({ enabled: false }), wakes(slackPerson("sp", { assurance: "matched" }))) };
  chk("★ S7w 업무를 깨우는 메신저 글도 사람이 시킨 것이다 — «스스로 한 것» 으로 읽지 않는다 · 본인 확인이 안 된 책임자도 판정", Object.values(s7w).every((x) => x.refused || waits(x)) && waits(s7w.member) && waits(s7w.sponsorUnproven) && (await one()).enabled === true, s7w);
  const s7s = await change(daily({ cron: "0 9 * * *" }), wakes(slackPerson("sp")));
  chk("S7w 본인 확인이 끝난 책임자가 업무를 깨우며 시킨 것은 책임자의 이름으로 바로 된다", s7s.ok && s7s.status === "applied" && s7s.by === "sp", s7s);
  await reset();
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

  //  S12 · S13 — 정기 작업 행: 바뀐 리듬만 맞추고, 만든 사람과 고장으로 멈춘 것은 그대로 둔다
  const WEEKLY = `agent:${KEY}:weekly`;
  await reset(); await sql(W1, `UPDATE org_cron SET enabled = false, fail_streak = 5, auto_disabled_at = now() WHERE id = ANY($1)`, [[CRON, WEEKLY]]);
  const s12 = { x: await change([{ key: "daily" }, { key: "weekly", cron: "0 11 * * 1" }]), daily: await row(), weekly: await row(WEEKLY) };
  s12.sponsor = await change([{ key: "daily" }, { key: "weekly", cron: "0 12 * * 1" }], said(sponsor)); s12.fixed = await row(WEEKLY); s12.still = await row();
  chk("★ S12 고장으로 멈춘 리듬은 스스로 때를 바꿔도 되살아나지 않는다 · 안 바뀐 리듬은 건드리지 않는다 · 책임자가 시키면 그 리듬만 되살아난다", direct(s12.x) && s12.weekly.cron_expr === "0 11 * * 1" && s12.weekly.enabled === false && s12.weekly.broken && s12.daily.broken && s12.daily.updated_by === "boss"
    && s12.sponsor.status === "applied" && s12.fixed.enabled === true && !s12.fixed.broken && s12.fixed.updated_by === "boss" && s12.still.broken && s12.still.enabled === false, s12);

  //  S13 — 방금 돈 에이전트가 «1분 뒤» 로 거듭 바꿔도 마지막 실행에서 한 시간은 지나야 돈다
  await reset();
  const ran = async (ago) => sql(W1, `INSERT INTO org_agent_run(conversation_id, state, requester, requester_key, mode, audience, asked_agent, prompt, work, created_at) VALUES (1, 'done', '{}', 'k', 'autonomous', '{}', $1, 'p', jsonb_build_object('agentKey', $1::text), now() - $2::interval)`, [KEY, ago]);
  const gap = async () => Number((await sql(W1, `SELECT extract(epoch FROM (c.last_run_at - now()))::int AS s FROM org_cron c WHERE id = $1`, [CRON]))[0].s);
  await ran("3 hours"); await change(daily({ cron: "0 9 * * *" })); const free = await gap();
  await ran("10 minutes"); await change(daily({ cron: "0 10 * * *" })); const held = await gap(); await change(daily({ cron: "0 11 * * *" })); const again = await gap();
  //  10분 뒤부터 거의 매시(합계 24번 안에 들게 한참 뒤의 한 시만 뺀다) — 시험을 돌리는 시각에 기대지 않는다
  const hours = Array.from({ length: 24 }, (_, h) => h).filter((h) => h !== (new Date().getUTCHours() + 12) % 24).join(","), soonCron = `${new Date(Date.now() + 10 * 60_000).getMinutes()} ${hours} * * *`;
  const { routineStatusOf } = await import(`${D}/v6/record/agent-run.js`), soon = await change(daily({ cron: soonCron })), shown = (await inW(W1, () => routineStatusOf({ all: async (t, p) => (await itemsPool.query(t, p)).rows }, KEY))).daily.next_at;
  const wait = (new Date(shown).getTime() - Date.now()) / 60_000;
  await change(daily({ cron: "0 12 * * *" }), said(sponsor)); const told = await gap();
  chk("★ S13 스스로 정한 때는 마지막 실행에서 한 시간이 지난 뒤부터 돈다 · 거듭 바꿔도 더 밀리지 않는다 · 책임자가 시킨 때는 미루지 않는다", Math.abs(free) < 30 && held > 47 * 60 && held < 50 * 60 && Math.abs(again - held) < 30 && Math.abs(told) < 30, { free, held, again, told });
  chk("S13 화면의 «다음» 은 건너뛸 때를 보이지 않는다 — 한 시간을 띄운 뒤의 첫 때다", direct(soon) && wait > 45, { soon, shown, wait });
});
