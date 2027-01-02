// 에이전트가 자기에게 배정된 슬랙 호출을 업무 호출 규칙과 같은 도구로 고친다(#6933). 실제 Postgres 필요. 슬랙에는 아무것도 보내지 않는다.
//    npm run build && ITEMS_DATABASE_URL=... node src/v6/record/slack-rule.pg-test.mjs
//  이게 틀리면: 에이전트가 응답하는 채널 · 외부 사람 · 봇을 스스로 넓히거나, 사람이 끈 호출을 다시 켜거나, 제외일 · 하루 상한을 정할 곳이 없다.
import { policyWorld } from "./test-world.mjs";
await policyWorld("slack_rule", async ({ W1, inW, sql, chk, define, record, open, callIt, token, attempt, rest, scopes, mintToken, own }) => {
  const key = "editor", C1 = "C0AAAAAA1", C2 = "C0AAAAAA2", C3 = "C0AAAAAA3", J = JSON.stringify;
  await define(W1, { key, name: "편집", sponsor_member: "sp", charter_md: "공유 문서를 정리한다", requesters: [{ kind: "all" }],
    routines: [{ key: "digest", title: "정리", cron: "", task_md: "공유 문서를 확인한다", enabled: true }] });
  await define(W1, { key: "other", name: "다른 담당", sponsor_member: "sp", charter_md: "문의에 답한다" });
  await sql(W1, "INSERT INTO org_slack_bridge(id,app_id,route) VALUES ('team','desk','/team')");
  const reset = async () => {
    await sql(W1, "DELETE FROM org_bridge_agent_route");
    for (const [seq, agent, match, routine, external] of [[1, key, { on: "mention", places: [C1, C2] }, null, false], [2, key, { on: "dm" }, null, false],
      [3, key, { on: "message", from_bot: true, bots: ["B0REMIND1", "B0REMIND2"], text_has: "정리" }, "digest", false], [4, "other", { on: "message" }, null, false]])
      await sql(W1, "INSERT INTO org_bridge_agent_route(bridge_id,seq,agent_key,match,routine,external,created_by) VALUES ('team',$1,$2,$3::jsonb,$4,$5,'boss')", [seq, agent, J(match), routine, external]);
  };
  await reset();
  const row = async (seq = 1) => (await sql(W1, "SELECT match,external,enabled,created_by,extract(epoch FROM created_at)::text AS at,to_jsonb(r)->'rule' AS rule FROM org_bridge_agent_route r WHERE bridge_id='team' AND seq=$1", [seq]))[0];

  // 에이전트가 스스로 시작한 실행의 자격 — 사람이 시킨 것이 아니다.
  const run = await open({ agent: key, conv: null, mode: "autonomous", requester: { actor: { system: "lively", externalId: "agent:" + key, kind: "automation", memberId: null, standing: "unknown", assurance: "none" },
    trigger: "schedule", createdBy: null, appId: null }, audience: { scope: "group", placeKey: "lively:work:" + key, memberId: null, hasExternal: false } });
  const credential = await token(run.id);
  const list = async () => (await callIt(credential, "agent_triggers", { agent: key })).json?.slack ?? [];
  const rule = async (seq = 1) => (await list()).find((x) => x.key === `slack:team:${seq}`);
  /** 최신 판을 읽어 한 번 바꾼다. */
  const change = async (patch, { seq = 1, tool = "agent_trigger_set", ...more } = {}) => callIt(credential, tool, { agent: key, trigger: `slack:team:${seq}`, revision: (await rule(seq))?.revision ?? 0,
    ...(patch ? { patch } : {}), ...(tool === "agent_trigger_set" ? { reason: "요청이 몰리는 날을 뺀다" } : {}), ...more });
  const person = (name, input, who = {}) => attempt(() => inW(W1, () => record.call(name, { surface: "web", member: "sp", asker: "sp", ...who }, { agent: key, ...input })));
  const byPerson = async (patch, { seq = 1, who = {}, ...more } = {}) => person("agent_trigger_set", { trigger: `slack:team:${seq}`, revision: (await rule(seq))?.revision ?? 0, patch, reason: "사람이 바꾼다", apply: true, ...more }, who);
  const boss = { member: "boss", asker: "boss", admin: true };
  const review = (id, who = {}) => attempt(() => inW(W1, () => record.call("change_review", { surface: "web", member: "sp", asker: "sp", ...who }, { id, action: "approve", note: "확인했다" })));

  { const [first, , third] = await list();
    chk("S1 배정된 슬랙 호출만 업무 호출과 같은 항목으로 보인다", (await list()).length === 3 && first?.spec.kind === "slack" && first.spec.enabled === true && J(first.spec.slack.places) === J([C1, C2]) && first.spec.slack.external === false &&
      first.locked === false && first.stopped_by === null && J(first.allowed.places) === J([C1, C2]) && first.allowed.daily_limit === 300 && third?.spec.duty === "digest" && J(third.allowed.bots) === J(["B0REMIND1", "B0REMIND2"]), await list());
    const plan = await callIt(credential, "agent_triggers", { agent: key });
    chk("S1 앱 호출의 목록과 다른 묶음이 쓰는 이름은 그대로다", Array.isArray(plan.json?.triggers) && !J(plan.json?.slack).includes("\"blocked\""), Object.keys(plan.json ?? {})); }

  const window = { start: "2026-12-01T00:00:00Z", end: "2027-12-01T00:00:00Z" };
  { const was = await row(), items = { description: "급한 문의만 받는다", active_window: window, exceptions: ["2027-01-01"], daily_limit: 20 };
    const tool = await change(items, { tool: "agent_trigger_preview" }), api = await rest(credential, "POST", `/api/ui/record/agents/${key}/trigger/preview`, { trigger: "slack:team:1", revision: (await rule()).revision, patch: items });
    chk("S2 미리보기는 API 와 MCP 가 같고 저장하지 않는다", tool.json?.decision === "apply" && tool.json.after?.daily_limit === 20 && J(tool.json) === J(api.json) && J(await row()) === J(was), [tool.text?.slice(0, 200), api.text]);
    const done = await change(items), now = await row();
    chk("S2 기간 · 제외일 · 하루 상한 · 설명을 승인 없이 바로 바꾼다", done.json?.status === "applied" && now.rule?.daily_limit === 20 && J(now.rule.exceptions) === J(["2027-01-01"]) && now.rule.active_window?.start === window.start && now.rule.active_window.end === window.end && (await rule()).spec.description === items.description, [done.text?.slice(0, 300), now.rule]);
    chk("S2 이미 받은 요청이 무효가 되지 않는다 — 조건과 만든 사람은 그대로다", now.at === was.at && J(now.match) === J(was.match) && now.created_by === "boss", now);
    chk("S2 같은 값을 다시 보내면 바꾸지 않는다", (await change(items)).json?.status === "unchanged" && (await row()).at === was.at);
    chk("S2 항목은 null 로 비운다", (await change({ exceptions: null, active_window: null })).json?.status === "applied" && !("exceptions" in (await rule()).spec) && (await rule()).spec.daily_limit === 20); }

  { const was = await row();
    const wide = [{ slack: { places: [C1, C3] } }, { slack: { places: null } }, { slack: { external: true } }, { slack: { bots: ["B0OTHER01"] } }, { daily_limit: 301 }, { agent: "other" }, { duty: "digest" }, { slack: { from_bot: false } }];
    const out = []; for (const patch of wide) out.push(await change(patch));
    chk("S3 채널 · 외부 사람 · 봇 · 상한을 넓히거나 받는 종류와 업무를 바꾸지 못한다", out.every((x) => !x.ok) && J(await row()) === J(was) && (await change({ slack: { bots: ["B0REMIND1", "B0OTHER01"] } }, { seq: 3 })).ok === false, out.map((x) => x.text?.slice(0, 80)));
    chk("S3 남의 호출과 지난 판은 거절한다", !(await change({ enabled: false }, { seq: 4 })).ok && !(await callIt(credential, "agent_trigger_set", { agent: key, trigger: "slack:team:1", revision: 1, patch: { enabled: false }, reason: "시험" })).ok && (await row(4)).enabled);
    chk("S3 지우기는 거절하고 끄는 길을 알려 준다", /enabled/.test((await change(null, { remove: true })).text ?? "")); }

  { const was = await row(), one = await change({ slack: { places: [C1], text_has: "정리" } }), now = await row();
    chk("S4 허용된 조건 안에서 좁히면 이미 받은 요청도 새 조건으로 다시 판정된다", one.json?.status === "applied" && J(now.match) === J({ on: "mention", places: [C1], text_has: "정리" }) && Number(now.at) > Number(was.at) && now.created_by === "boss", now);
    const undo = await callIt(credential, "agent_trigger_set", { agent: key, trigger: "slack:team:1", revision: (await rule()).revision, undo: one.json?.change_request_id, reason: "되돌린다" });
    chk("S4 마지막 변경을 되돌린다 — 그 변경이 바꾸지 않은 상한은 그대로다", undo.json?.status === "applied" && J((await row()).match) === J(was.match) && (await row()).rule.daily_limit === 20, [undo.text?.slice(0, 200), (await row()).match]);
    chk("S4 그 뒤에 바뀌었으면 되돌리지 않는다", !(await callIt(credential, "agent_trigger_set", { agent: key, trigger: "slack:team:1", revision: (await rule()).revision, undo: one.json?.change_request_id, reason: "되돌린다" })).ok); }

  { const off = await change({ enabled: false }), stopped = await rule(), on = await change({ enabled: true });
    chk("S5 자기가 끈 호출은 스스로 다시 켠다", off.json?.status === "applied" && stopped.stopped_by === "self" && stopped.locked === false && on.json?.status === "applied" && (await row()).enabled === true, [off.text?.slice(0, 160), stopped, on.text?.slice(0, 160)]);
    const person = await byPerson({ enabled: false }), held = await rule(), ask = await change({ enabled: true });
    chk("S5 사람이 끈 호출은 다시 켜지지 않고 승인을 기다린다", person.out?.status === "applied" && held.stopped_by === "member" && held.locked === true && ask.json?.status === "proposed" && (await row()).enabled === false, [person, held, ask.text?.slice(0, 200)]);
    const ok = await review(ask.json?.change_request_id);
    chk("S5 책임자가 승인하면 켜진다", ok.out?.status === "applied" && (await row()).enabled === true && (await rule()).stopped_by === null, ok); }

  { await sql(W1, "UPDATE org_bridge_agent_route SET enabled=false WHERE seq=2");   // 관리자가 다리 설정에서 껐거나, 표시를 모르는 판이 껐다
    const held = await rule(2), ask = await change({ enabled: true }, { seq: 2 }), sponsor = await byPerson({ enabled: true }, { seq: 2 });
    chk("S6 관리자가 끈 호출은 에이전트도 책임자도 켜지 못한다", held.stopped_by === "admin" && ask.json?.status === "proposed" && ask.json?.judge === "role:admin" && sponsor.out?.status === "proposed" && (await row(2)).enabled === false && (await review(ask.json?.change_request_id)).threw === true, [ask.text?.slice(0, 200), sponsor]);
    const ok = await review(ask.json?.change_request_id, boss);
    chk("S6 관리자가 승인하면 켜진다", ok.out?.status === "applied" && (await row(2)).enabled === true, ok); }

  { const lower = await byPerson({ slack: { places: [C2] }, daily_limit: 5 }), wide = await change({ slack: { places: [C1, C2] } }), more = await change({ daily_limit: 6 });
    chk("S7 사람이 좁힌 채널과 상한을 에이전트가 넓히면 승인을 기다린다", lower.out?.status === "applied" && wide.json?.status === "proposed" && more.json?.status === "proposed" && J((await row()).match.places) === J([C2]) && (await row()).rule.daily_limit === 5, [lower, wide.text?.slice(0, 200), more.text?.slice(0, 200)]);
    const less = await change({ daily_limit: 2 }), late = await review(more.json?.change_request_id);
    chk("S7 그 안에서는 바로 바뀌고, 그 뒤에 승인한 옛 신청은 적용되지 않는다", less.json?.status === "applied" && late.threw === true && (await row()).rule.daily_limit === 2, [less.text?.slice(0, 200), late]);
    const wider = await byPerson({ slack: { places: [C1, C2] } }), beyond = await byPerson({ slack: { places: [C3] } }, { who: boss });
    chk("S7 책임자는 관리자가 허용한 데까지 되돌리고, 관리자도 이 도구로는 더 넓히지 못한다", wider.out?.status === "applied" && J((await row()).match.places) === J([C1, C2]) && beyond.threw === true, [wider, beyond]); }

  { await reset(); await sql(W1, "INSERT INTO org_bridge_agent_run(run_id,bridge_id,agent_key,channel,route_seq) VALUES (910001,'team',$1,'C0AAAAAA1',1),(910002,'team',$1,'C0AAAAAA1',1)", [key]);
    const count = async () => (await sql(W1, "SELECT (SELECT count(*) FROM change_request)::int AS c,(SELECT count(*) FROM org_bridge_agent_run)::int AS r,(SELECT count(*) FROM org_messenger_inbox)::int AS i"))[0], before = await count(), was = await row();
    const simulate = async (fields, patch, seq = 1) => (await change(patch, { seq, tool: "agent_trigger_preview", sample: { event_id: "try-1", fields } })).json?.simulation;
    const yes = await simulate({ channel: C1, text: "정리해 줘" }), no = await simulate({ channel: C3 }), full = await simulate({ channel: C1 }, { daily_limit: 2 }), left = await simulate({ channel: C1 }, { daily_limit: 3 }), day = await simulate({ channel: C1 }, { active_window: { end: "2026-12-02T00:00:00Z" } });
    chk("S8 가상의 글로 조건 · 기간 · 남은 횟수를 시험한다", yes?.matched === true && yes.would_execute === true && yes.daily_remaining === null && no?.matched === false && no.would_execute === false && full?.would_execute === false && full.daily_remaining === 0 && left?.would_execute === true && left.daily_remaining === 1 && day?.would_execute === false, [yes, no, full, left, day]);
    chk("S8 보낸 사람의 자격은 받아야 알 수 있다고 적는다", yes?.allowed === null && yes.sender_check === "unchecked" && yes.duplicate === null, yes);
    chk("S8 시험은 규칙 · 실행 · 변경안을 남기지 않는다", J(await count()) === J(before) && J(await row()) === J(was), [before, await count()]);
    const mine = (await sql(W1, "SELECT to_jsonb(r)->>'uid' AS uid FROM org_bridge_agent_route r WHERE bridge_id='team' AND seq=1"))[0].uid;
    await sql(W1, "INSERT INTO org_bridge_agent_run(run_id,bridge_id,agent_key,channel,route_seq,route_uid) VALUES (910003,'team',$1,'C0AAAAAA1',2,$2),(910004,'team',$1,'C0AAAAAA1',1,'지운 규칙')", [key, mine]);
    chk("S8 남은 횟수는 차례가 바뀐 이 규칙의 기록까지 세고, 같은 차례에 있던 다른 규칙의 기록은 세지 않는다", !!mine && (await simulate({ channel: C1 }, { daily_limit: 5 }))?.daily_remaining === 2, mine);
    const later = await simulate({ bot: "B0REMIND1", text: "정리 시작" }, null, 3), wrong = await simulate({ bot: "B0OTHER01", text: "정리 시작" }, null, 3);
    chk("S8 봇 글의 호출은 고른 봇만 받는다", later?.matched === true && wrong?.matched === false, [later, wrong]); }

  { await sql(W1, "INSERT INTO decision_right(agent_id,area,tier,ratifier,basis_md,valid_from,created_by,created_at) SELECT id,'authority','pre_approval','sp','시험',now(),'sp',now() FROM agent WHERE key=$1", [key]);
    const ask = await change({ daily_limit: 9 });
    chk("S9 책임자가 사전 승인으로 정했으면 바로 적용하지 않는다", ask.json?.status === "proposed" && (await row()).rule === null, ask.text?.slice(0, 200));
    const shown = await attempt(() => inW(W1, () => record.call("change_get", { surface: "web", member: "sp", asker: "sp" }, { id: ask.json?.change_request_id })));
    chk("S9 판정 화면에 무엇이 바뀌는지 적힌다", /team 1번.*하루 9회/.test(J(shown.out ?? {})), J(shown).slice(0, 500));
    await sql(W1, "DELETE FROM decision_right"); }

  { const plain = (await inW(W1, () => mintToken({ userId: "sp", memberId: "sp", scopes, label: "device-cli" }, "pgt"))).token, seen = await rest(plain, "GET", `/api/ui/record/agents/${key}/triggers`);
    chk("S10 책임자도 화면에서 같은 목록을 본다", seen.status === 200 && seen.json?.slack?.length === 3, [seen.status, seen.text]);
    await sql(W1, "UPDATE org_bridge_agent_route SET retired_at=now(),enabled=false WHERE seq=2");
    const gone = await rule(2); chk("S11 물러날 때 멈춘 호출은 고칠 수 없다", gone?.editable === false && !(await change({ enabled: true }, { seq: 2 })).ok && !(await change({ description: "메모" }, { seq: 2 })).ok, gone); }

  { await reset(); await own.query("ALTER TABLE org_bridge_agent_route DROP COLUMN rule, DROP COLUMN IF EXISTS uid");
    chk("S12 새 칸을 만들기 전의 표에서도 읽는다", (await list()).length === 3 && (await rule()).spec.daily_limit === undefined, await list()); }
});
