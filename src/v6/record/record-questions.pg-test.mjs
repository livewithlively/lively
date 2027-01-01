// 질문의 답 · 뒤집은 이유 · 결정의 조건 · 연결의 근거(#6933). 믿음과 원칙을 새로 적던 도구를 없앤 뒤 그 자리를 대신하는 길을 실제 Postgres 로 확인한다.
//    npm run build && ITEMS_DATABASE_URL=... node src/v6/record/record-questions.pg-test.mjs
//  Q1 에이전트는 책임자에게, 세션은 정한 사람에게 묻는다. 같은 쪽이 같은 글로 다시 물으면 횟수만 오른다
//  Q2 답은 물은 에이전트의 다음 실행에 한 번만 간다
//  Q3 일을 맡길 수 없는 사람도 물음을 받았으면 답이 전달되고, 물음을 받지 않은 사람은 답하지 못한다
//  Q4 구성원을 정해 둔 질문과 그 답은 물은 에이전트 · 책임자 · 물음을 받은 사람만 본다. 관리자도 같다
//  Q7 그 답은 실행의 답을 볼 사람이 볼 수 있을 때만 실린다 — 못 실은 답은 전하지 않은 채로 남아 담당의 업무가 한 번 받는다
//  Q5 옛 믿음에 붙은 열린 질문도 같은 방식으로 묻고 답한다. 대기 중이던 옛 답은 그대로 판정한다
//  Q6 전환 중 열려 있던 옛 화면의 입력을 답으로 받는다. 닫은 질문은 전하지 않는다
//  D1 시험하려는 결정은 «이러면 틀린 것으로 본다» 가 있어야 하고, 결과가 모두 적히면 바로 넘어간다
//  D2 결과가 모두 있는데 멈춘 옛 결정만 한 번 넘긴다
//  D3 사람이 이유를 적고 뒤집은 결정은 그 에이전트의 다음 실행에 한 번 간다
//  L1 인과 · 가설 연결은 근거 글로 적는다. 옛 제약이 있는 표에 두 번 돌려도 같다
//  T1 저장된 설정에 없앤 도구의 이름이 있어도 읽고 실행하고 다시 저장한다. 처음부터 없던 이름은 거절한다
//  W1 원칙이 실린 채 남은 문서는 실을 줄이 없거나 물러난 담당의 것도 원칙 없는 글로 바뀐다
//  W2 웍스 공통 원칙은 agent_brief 로만 전한다. 내리면 기본 담당의 시작 글 · 대화별 글 · agent_brief 어디에도 다시 싣지 않는다
import { D, policyWorld } from "./test-world.mjs";
import { oldRecords } from "./testdata/old-records.mjs";

await policyWorld("record_questions", async ({ W1, W2, U2, chk, sql, inW, own, itemsPool, define, open, record, attempt, upgrade, lively, token, callIt }) => {
  const old = oldRecords((text, params) => itemsPool.query(text, params));
  const web = (member, admin = false) => ({ surface: "web", member, admin }), chat = (member) => ({ surface: "mcp", member }), job = (agent) => ({ surface: "mcp", member: "sp", agent, agent_job_id: 1 });
  const call = (who, tool, input = {}, ws = W1) => attempt(() => inW(ws, () => record.call(tool, who, input)));
  const must = async (...a) => { const r = await call(...a); if (r.threw) throw new Error(`${a[1]}: ${r.msg}`); return r.out; };
  const count = async (table) => Number((await sql(W1, `SELECT count(*)::int AS n FROM ${table}`))[0].n);
  const { workBrief, workTaken } = await import(D + "/v6/record/work-brief.js");
  await define(W1, { key: "plain", sponsor_member: "sp2", routines: [{ key: "morning", title: "아침 점검", cron: "", enabled: true, task_md: "공지를 확인한다" }] });
  await define(W1, { key: "closed", routines: [{ key: "morning", title: "아침 점검", cron: "", enabled: true, task_md: "공지를 확인한다" }] });
  let n = 76000;
  /** 다음 업무 실행이 받는 할 일 글. taken 이면 실제로 시작한 것으로 적는다. */
  const next = async (agentKey, { taken = true, viewer } = {}) => {
    const b = await inW(W1, () => workBrief({ agentKey, routine: "morning", trigger: "manual", wokenBy: null, ...(viewer ? { viewer } : {}) }));
    if (!b.ok) throw new Error(b.message);
    if (taken) await inW(W1, () => workTaken(`r${++n}`, b.brief));
    return b.brief;
  };
  const row = async (id) => (await sql(W1, "SELECT * FROM open_question WHERE id=$1", [id]))[0];

  // ── Q1 ──
  const first = await must(job("closed"), "question_raise", { question: "공지는 몇 시에 올리나" });
  const again = await must(job("closed"), "question_raise", { question: " 공지는  몇 시에 올리나" }), other = await must(job("plain"), "question_raise", { question: "공지는 몇 시에 올리나" });
  chk("★ Q1 에이전트의 질문은 책임자에게 가고, 같은 글이면 새로 만들지 않고 횟수만 오른다", first.ask_whom === "sp" && first.status === "asked" && again.question_id === first.question_id && again.ask_count === 2, [first, again]);
  chk("Q1 다른 에이전트의 같은 글은 따로 남는다", other.question_id !== first.question_id && other.ask_whom === "sp2", other);
  chk("★ Q1 질문은 믿음의 자리를 만들지 않는다", (await row(first.question_id)).belief_id === null && await count("belief") === 0 && await count("change_request WHERE kind LIKE 'belief%'") === 0);
  const bare = await call(chat("u1"), "question_raise", { question: "누가 확인하나" }), gone = await call(chat("u1"), "question_raise", { question: "누가 확인하나", ask_whom: "gone" });
  chk("Q1 에이전트가 없는 세션은 물을 사람을 적어야 하고, 활동하지 않는 사람은 거절하며 무엇을 넣을지 알린다", bare.code === "incomplete" && bare.msg.includes("ask_whom") && gone.code === "invalid" && gone.msg.includes("활동 중인 구성원의 id"), [bare, gone]);
  const byPerson = await must(chat("u1"), "question_raise", { question: "누가 확인하나", ask_whom: "u2" });
  const moved = await must(job("closed"), "question_raise", { id: first.question_id, ask_whom: "u2" }), stolen = await call(job("plain"), "question_raise", { id: first.question_id });
  chk("Q1 번호를 주면 물을 사람을 바꾸고, 남이 낸 질문은 바꾸지 못한다", moved.ask_whom === "u2" && moved.ask_count === 3 && stolen.code === "not_yours", [moved, stolen]);

  // ── Q2 · Q3 ──
  const outsider = await call(web("u2"), "feedback_add", { agent: "closed", body_md: "제목을 짧게" });
  const wrong = await call(web("sp2"), "question_answer", { id: first.question_id, answer: "열 시" });
  chk("★ Q3 물음을 받지 않았고 일을 맡길 수도 없는 사람의 답은 거절한다", wrong.code === "not_judge" && (await row(first.question_id)).status === "asked", wrong);
  const said = await must(web("u2"), "question_answer", { id: first.question_id, answer: "아침 아홉 시에 올린다" }), kept = await row(first.question_id);
  chk("Q2 답을 질문에 적고 답한 사람을 남긴다", kept.status === "answered" && kept.answer_md === "아침 아홉 시에 올린다" && kept.answered_by === "u2" && kept.closed_at !== null, kept);
  const seen = await next("closed", { taken: false }), one = await next("closed"), two = await next("closed");
  chk("★ Q3 일을 맡길 수 없는 사람도 물음을 받았으면 질문과 답이 다음 실행에 간다", outsider.threw && seen.text.includes("질문: 공지는 몇 시에 올리나") && seen.text.includes("답: 아침 아홉 시에 올린다") && seen.text.includes("유두리"), [outsider, seen.text]);
  chk("★ Q2 답은 한 번만 간다", one.text.includes("아침 아홉 시에 올린다") && !two.text.includes("아침 아홉 시에 올린다") && two.feedbackIds.length === 0, [one.text, two.text]);
  chk("Q2 어느 질문의 답인지와 전한 실행을 남긴다", (await sql(W1, "SELECT question_id,delivered_run FROM agent_feedback WHERE id=$1", [said.feedback_id])).every((f) => Number(f.question_id) === first.question_id && f.delivered_run !== null));
  const twice = await call(web("sp"), "question_answer", { id: first.question_id, answer: "열 시" }), later = await must(job("closed"), "question_raise", { id: first.question_id });
  chk("Q2 답한 질문에는 다시 답하지 못하고, 물은 쪽은 답을 다시 읽는다", twice.code === "bad_state" && later.status === "answered" && later.answer_md === "아침 아홉 시에 올린다", [twice, later]);
  await must(web("u2"), "question_answer", { id: byPerson.question_id, answer: "제가 확인합니다" });
  chk("Q2 사람이 세션에서 낸 질문의 답은 피드백을 만들지 않는다", await count("agent_feedback") === 1 && (await must(chat("u1"), "question_raise", { id: byPerson.question_id })).answer_md === "제가 확인합니다");
  const asked = async (who, input) => (await must(job(who), "question_raise", input)).question_id;
  const byRequester = await must(web("u1"), "question_answer", { id: await asked("closed", { question: "맡길 수 있는 사람이 답하나" }), answer: "예" }), byAdmin = await must(web("boss", true), "question_answer", { id: await asked("closed", { question: "관리자가 답하나" }), answer: "예" });
  chk("Q3 일을 맡길 수 있는 사람과 관리자도 답한다", byRequester.feedback_id > 0 && byAdmin.feedback_id > 0 && (await next("closed")).feedbackIds.length === 2);

  // ── Q4 ──
  const locked = await asked("plain", { question: "급여 조정은 누가 보나", visibility: "members", ask_whom: "u2" });
  const eyes = async (member, admin = false) => {
    const page = await must(web(member, admin), "agent_overview", { agent: "plain" }), brief = await must(web(member, admin), "agent_brief", { agent: "plain" }), due = await must(web(member, admin), "record_due", admin ? { member: "u2" } : {}), inbox = await must(web(member, admin), "record_inbox", admin ? { member: "u2" } : {});
    return { page: page.questions.some((x) => Number(x.id) === locked), brief: brief.open_questions.some((x) => Number(x.id) === locked), due: JSON.stringify(due).includes("급여 조정"), inbox: JSON.stringify(inbox).includes("급여 조정") };
  };
  const [asker, sponsor, stranger, boss] = [await eyes("u2"), await eyes("sp2"), await eyes("u1"), await eyes("boss", true)];
  chk("★ Q4 책임자와 물음을 받은 사람은 화면 · 시작 글 · 할 일에서 그 질문을 본다", asker.page && asker.brief && asker.due && asker.inbox && sponsor.page && sponsor.brief, { asker, sponsor });
  chk("★ Q4 다른 구성원과 관리자에게는 어느 화면에도 그 글이 없다", ![...Object.values(stranger), ...Object.values(boss)].some(Boolean), { stranger, boss });
  const shut = await Promise.all([call(web("boss", true), "question_answer", { id: locked, answer: "제가" }), call(web("u1"), "question_answer", { id: locked, answer: "제가" })]);
  chk("Q4 볼 수 없는 질문에는 답하지 못한다", shut.every((r) => r.code === "not_found"), shut);
  await must(web("u2"), "question_answer", { id: locked, answer: "인사 담당이 본다" });
  const views = Object.fromEntries(await Promise.all(["boss", "u1", "sp2", "u2"].map(async (v) => [v, await next("plain", { taken: false, viewer: v })])));
  chk("★ Q4 그 답은 미리 보는 사람에게도 같은 범위로 보인다", ["boss", "u1"].every((v) => !views[v].text.includes("인사 담당이 본다") && views[v].feedbackHidden === 1) && ["sp2", "u2"].every((v) => views[v].text.includes("인사 담당이 본다")), Object.fromEntries(Object.entries(views).map(([k, v]) => [k, [v.text, v.feedbackHidden]])));
  chk("Q4 에이전트의 실행은 그 답을 받는다", (await next("plain")).text.includes("인사 담당이 본다"));

  // ── Q7 ── 같은 답이라도 그 실행의 답을 볼 사람이 볼 수 있을 때만 싣는다
  {
    const bonus = await asked("plain", { question: "상여는 언제 주나", visibility: "members", ask_whom: "u2" }), leave = await asked("plain", { question: "휴가 규정은 누가 고치나", visibility: "members", ask_whom: "u2" });
    const noted = await must(web("u2"), "question_answer", { id: bonus, answer: "유월에 준다" });
    chk("Q7 볼 사람을 정한 질문에 답하면 어디에 전하는지도 그에 맞게 알려 준다", /볼 수 있는 사람과의 대화/.test(noted.note) && /다음 실행에/.test(byRequester.note), [noted.note, byRequester.note]);
    await sql(W1, "INSERT INTO org_app(id,version,manifest,status,title,content_hash) VALUES('notes','1.0.0','{}','active','메모','test')");
    await define(W1, { key: "plain", requesters: [{ kind: "all" }, { kind: "app", id: "notes" }] });
    const by = (trigger, actor, appId = null) => ({ trigger, actor, appId, createdBy: null }), robot = (externalId) => ({ system: "lively", externalId, kind: "automation", memberId: null, standing: "unknown", assurance: "none" });
    const place = (scope, placeKey, memberId = null) => ({ scope, placeKey, memberId, hasExternal: false }), WORK = place("group", "lively:work:plain"), DM = place("person", "slack:dm:D2", "u2");
    const shut = { "다른 구성원이 화면에서 깨움": [by("manual", lively("u1")), WORK, "autonomous"], "물음을 받은 사람이 채널에서 부름": [by("manual", U2), place("channel", "slack:channel:C1"), "shared"], "앱의 부탁": [by("app_call", lively("u2"), "notes"), place("group", "app:notes:7"), "autonomous"] };
    const wide = { "물음을 받은 사람과의 1:1": [by("manual", U2), DM, "personal"], "담당의 업무": [by("event", robot("agent:plain")), WORK, "autonomous"] };
    const start = async ([requester, audience], taken) => {
      const b = await inW(W1, () => workBrief({ agentKey: "plain", routine: "morning", trigger: requester.trigger, wokenBy: requester.actor.memberId, request: { requester, audience, eventId: `probe-${++n}` } }));
      if (!b.ok) throw new Error(b.message);
      if (taken) await inW(W1, () => workTaken(`r${++n}`, b.brief));
      return b.brief.text.includes("유월에 준다");
    };
    const tools = async ([requester, audience, mode]) => {
      const run = await open({ agent: "plain", conv: null, mode, audience, requester, run: `r${++n}` });
      if (!run.r.ok) throw new Error(JSON.stringify(run.r));
      const tok = await token(run.id), read = async (tool, input = {}) => (await callIt(tok, tool, input)).text, brief = await read("agent_brief");
      return [brief.includes("유월에 준다"), brief.includes("휴가 규정은"), (await read("question_raise", { id: bonus })).includes("유월에 준다")];
    };
    const each = async (places, fn) => { const out = {}; for (const [k, v] of Object.entries(places)) out[k] = await fn(v); return out; };
    const read = { ...await each(shut, tools), ...await each(wide, tools) };
    chk("★ Q7 여럿이 보거나 다른 사람이 받을 실행에는 볼 사람을 정한 질문도 그 답도 도구로 주지 않는다", Object.keys(shut).every((k) => read[k].every((x) => x === false)), read);
    chk("★ Q7 물음을 받은 사람과의 1:1 과 담당의 업무에는 도구가 준다", Object.keys(wide).every((k) => read[k].every((x) => x === true)), read);
    const missed = await each(shut, (v) => start(v, true)), kept = await start(wide["물음을 받은 사람과의 1:1"], false), work = await start(wide["담당의 업무"], true), again = await start(wide["담당의 업무"], false);
    chk("★ Q7 그런 실행의 할 일 글에도 싣지 않고, 전하지 않은 채로 남겨 담당의 업무가 한 번 받는다", Object.values(missed).every((x) => x === false) && kept && work && !again, { missed, kept, work, again });
    await must(web("sp2"), "question_answer", { id: leave, close: "정했다" });
  }

  // ── Q5 ──
  const slot = await inW(W1, () => old.slot(job("plain"), { question: "환불은 며칠 안에 되나", kind: "fact", visibility: "members", audience: [{ id: "u1" }] }));
  const legacy = await inW(W1, () => old.question(job("plain"), { belief_id: slot.id, question: "환불은 며칠 안에 되나" }));
  const unasked = JSON.stringify(await must(web("u1"), "record_due", { agent: "plain" }));
  chk("Q5 물을 사람이 없는 옛 질문은 할 일로 남고 새 도구로 안내한다", unasked.includes("question_raise {id:" + legacy + "}"), unasked);
  const redo = await must({ ...job("plain"), member: "u1" }, "question_raise", { id: legacy, ask_whom: "u1" });
  const legacyHidden = await call(web("boss", true), "question_answer", { id: legacy, answer: "사흘" }), before = await count("belief_candidate");
  await must(web("u1"), "question_answer", { id: legacy, answer: "사흘 안에 됩니다" });
  chk("★ Q5 옛 질문도 답을 질문에 적고 전한다. 믿음의 후보나 변경안은 만들지 않는다", redo.status === "asked" && legacyHidden.code === "not_found" && (await row(legacy)).answer_md === "사흘 안에 됩니다" && await count("belief_candidate") === before
    && await count("change_request WHERE kind LIKE 'belief%'") === 0 && (await next("plain")).text.includes("답: 사흘 안에 됩니다"), [redo, legacyHidden]);
  const slot2 = await inW(W1, () => old.slot(job("plain"), { question: "발송은 언제 하나", kind: "fact" })), waiting = await inW(W1, () => old.question(job("plain"), { belief_id: slot2.id, question: "발송은 언제 하나", ask_whom: "sp2" }));
  const oldAnswer = await inW(W1, () => old.belief(web("u2"), { belief_id: Number(slot2.id), claim: "매주 화요일이다", origin: "human_statement", answers_question_id: waiting }));
  await must(web("boss", true), "change_review", { id: oldAnswer.change_request_id, action: "approve" });
  const settled = await row(waiting), [version] = await sql(W1, "SELECT claim FROM belief_version WHERE belief_id=$1 AND valid_to IS NULL", [slot2.id]);
  chk("★ Q5 대기 중이던 옛 답은 그대로 판정하고 질문이 닫힌다", settled.status === "answered" && Number(settled.answer_candidate_id) === oldAnswer.candidate_id && version?.claim === "매주 화요일이다", [settled, version]);

  // ── Q6 ──
  const q6 = [await asked("plain", { question: "옛 화면 하나" }), await asked("plain", { question: "옛 화면 둘" }), await asked("plain", { question: "필요 없어진 질문" })];
  await must(web("sp2"), "question_answer", { id: q6[0], claim: "그렇다" }); await must(web("sp2"), "question_answer", { id: q6[1], state: "unknown", note: "법무에 물어야 한다" });
  const shutDown = await must(web("sp2"), "question_answer", { id: q6[2], close: "이미 정했다" }), [a, b, c] = await Promise.all(q6.map(row)), empty = await call(web("sp2"), "question_answer", { id: other.question_id });
  chk("★ Q6 옛 화면의 주장과 «모른다» 를 답으로 받는다", a.answer_md === "그렇다" && b.answer_md === "모른다 — 법무에 물어야 한다" && empty.code === "incomplete", [a, b, empty]);
  const q6text = (await next("plain")).text;
  chk("Q6 닫은 질문은 까닭을 남기고 에이전트에게 전하지 않는다", shutDown.status === "closed" && c.close_note === "이미 정했다" && !q6text.includes("필요 없어진 질문") && q6text.includes("옛 화면 둘"), q6text);

  // ── D1 ──
  const due = "2027-03-01", decide = (o = {}) => call(job("plain"), "decision_record", { state: "final", weight: "small_reversible", area: "ops", title: "제목을 줄인다", chosen_md: "스무 글자로 줄인다", rationale_md: "잘린다", ...o });
  const signal = (o = {}) => ({ kind: "signal", signal_md: "문의가 준다", due_at: due, ...o });
  const tries = [await decide({ exploratory: true }), await decide({ exploratory: true, predictions: [signal()] })];
  chk("★ D1 시험하려는 결정은 틀렸다고 볼 조건이 없으면 정하지 못한다", tries.every((r) => r.code === "incomplete" && r.msg.includes("falsify_md")), tries);
  const trial = (await decide({ exploratory: true, predictions: [signal({ falsify_md: "두 주 뒤에도 문의가 그대로다" }), signal({ signal_md: "열람이 는다" })] })).out;
  await must(web("sp2"), "change_review", { id: trial.change_request_id, action: "approve" });
  const removed = [await decide({ beliefs: [] }), await call(job("plain"), "outcome_record", { prediction_id: 1, belief_effects: [] })];
  chk("D1 믿음을 받던 입력은 없는 입력이다", removed.every((r) => r.code === "unknown_input"), removed);
  const preds = (await sql(W1, "SELECT id FROM decision_prediction WHERE decision_id=$1 ORDER BY id", [trial.decision_id])).map((p) => p.id);
  const result = (id) => must(job("plain"), "outcome_record", { prediction_id: id, signal_observed: "yes", method: "observational", action_sensitive: "yes", interpretation_md: "줄었다" });
  const half = await result(preds[0]), full = await result(preds[1]);
  chk("★ D1 결과가 모두 적히면 다른 근거를 기다리지 않고 넘어간다", half.decision_status !== "measured" && full.decision_status === "measured", [half, full]);

  // ── D2 ──
  const seed = async (ws, title, status, outcomes, kinds = ["signal", "signal"]) => {
    const [d] = await sql(ws, `INSERT INTO decision(actor_kind,actor_member,area,weight,title,chosen_md,exploratory,status,cancel_note,decided_at,created_by,updated_at)
      VALUES('member','sp','ops','small_reversible',$1,'고른 것',true,$2,CASE WHEN $2='cancelled' THEN '접음' END,now()-interval '30 days','sp','2026-01-01') RETURNING id`, [title, status]);
    for (const [i, kind] of kinds.entries()) {
      const [p] = await sql(ws, "INSERT INTO decision_prediction(decision_id,kind,signal_md,due_at,none_reason) VALUES($1,$2,$3,$4,$5) RETURNING id", kind === "none" ? [d.id, kind, null, null, "적지 않음"] : [d.id, kind, "신호", due, null]);
      if (i < outcomes) await sql(ws, "INSERT INTO decision_outcome(prediction_id,signal_observed,method,action_sensitive,interpretation_md,measured_by,measured_at) VALUES($1,'yes','judgment','yes','봤다','sp','2026-06-01')", [p.id]);
    }
    return d.id;
  };
  const stuck = [];
  for (const ws of [W1, W2]) stuck.push([ws, await seed(ws, "멈춘 결정", "awaiting_result", 2), "measured"], [ws, await seed(ws, "멈춘 실행", "executing", 1, ["signal", "none"]), "measured"], [ws, await seed(ws, "결과 하나 남음", "awaiting_result", 1), "awaiting_result"],
    [ws, await seed(ws, "접은 결정", "cancelled", 2), "cancelled"], [ws, await seed(ws, "예상 없음", "decided", 0, ["none"]), "decided"]);
  const { migrateMeasuredDecisions } = await import(D + "/v6/schema/record.js");
  const state = () => Promise.all(stuck.map(async ([ws, id]) => (await sql(ws, "SELECT status,updated_at::text AS at FROM decision WHERE id=$1", [id]))[0]));
  await migrateMeasuredDecisions(own); const after = await state(); await migrateMeasuredDecisions(own);
  chk("★ D2 결과가 모두 있는데 멈춘 결정만 두 웍스에서 넘어간다", after.every((d, i) => d.status === stuck[i][2]), after);
  chk("D2 다시 돌려도 그대로이고, 넘어가지 않은 결정은 고친 때도 바뀌지 않는다", JSON.stringify(await state()) === JSON.stringify(after) && after.every((d) => d.at.startsWith(d.status === "measured" ? "2026-06-01" : "2026-01-01")), after);

  // ── D3 ──
  await next("plain");
  const feedback = () => sql(W1, "SELECT f.* FROM agent_feedback f JOIN agent a ON a.id=f.agent_id WHERE a.key='plain' AND f.decision_id IS NOT NULL ORDER BY f.id");
  const options = [{ label: "월요일", chosen: true }, { label: "화요일", rejected_reason_md: "늦다" }];
  const no = (await decide({ title: "공지를 월요일로 옮긴다" })).out, change = (await decide({ title: "발송일을 정한다", chosen_md: "월요일", options })).out, stop = (await decide({ title: "자동 발송을 켠다" })).out;
  await must(web("sp2"), "change_review", { id: no.change_request_id, action: "reject", note: "월요일은 회의가 많다" });
  await must(web("sp2"), "change_review", { id: change.change_request_id, action: "approve", edits: { choose_seq: 2, reason: "화요일에 읽는 사람이 많다" } });
  await must(web("sp2"), "decision_update", { id: stop.decision_id, status: "cancelled", note: "법무 검토가 먼저다" });
  const told = await feedback(), overruled = await next("plain"), silent = await next("plain");
  chk("★ D3 반려 · 다른 선택지 · 멈춤의 이유가 어느 결정인지와 함께 다음 실행에 간다", told.length === 3 && told.every((f) => f.author_member === "sp2")
    && [["공지를 월요일로 옮긴다", "월요일은 회의가 많다"], ["발송일을 정한다", "화요일에 읽는 사람이 많다"], ["자동 발송을 켠다", "법무 검토가 먼저다"]].every(([title, why], i) => told[i].body_md.includes(title) && overruled.text.includes(why)), [told, overruled.text]);
  chk("★ D3 한 번만 간다", silent.feedbackIds.length === 0 && !silent.text.includes("회의가 많다"), silent.text);
  const { tellOverride, wrap } = await import(D + "/v6/record/service.js"), { withTx } = await import(D + "/db/client.js");
  const types = { agent_feedback: { agent_id: "bigint", author_member: "text", body_md: "text", created_at: "timestamptz", decision_id: "bigint" } };
  const retell = (who, by, why) => inW(W1, () => withTx(async (tx) => tellOverride(wrap(tx, types, "시험"), { now: new Date().toISOString(), after: [], ...who }, (await tx.query("SELECT * FROM decision WHERE id=$1", [no.decision_id])).rows[0], by, "제안한 결정을 받아들이지 않았습니다.", why)));
  const dup = [await retell(web("sp2"), "sp2", "두 번 적는 이유"), await retell(web("sp2"), "sp2", "두 번 적는 이유"), await retell(web("sp2"), "sp2", " "), await retell({ surface: "mcp", member: "sp", agent: { key: "liv" } }, "agent:liv", "에이전트의 판정")];
  chk("★ D3 같은 이유는 한 번만 남고, 이유가 없거나 판정한 쪽이 사람이 아니면 남기지 않는다", dup.join() === "true,false,false,false" && (await feedback()).length === 4, dup);
  await sql(W1, "INSERT INTO decision_right(agent_id,area,tier,ratifier,basis_md,created_by) SELECT id,'copy','pre_approval','agent:liv','글은 리브가 본다','pgt' FROM agent WHERE key='plain'");
  const byAgent = (await decide({ area: "copy", title: "말투를 바꾼다" })).out, rejected = await must(job("liv"), "change_review", { id: byAgent.change_request_id, action: "reject", note: "지금 말투가 낫다" });
  chk("★ D3 다른 에이전트가 반려한 결정은 사람의 피드백으로 남지 않는다", rejected.status === "rejected" && (await feedback()).length === 4, rejected);

  // ── L1 ──
  const constraint = async () => (await own.query("SELECT conname,pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname IN ('gl_causal_has_belief','ml_hypothesis_has_belief') ORDER BY conname")).rows;
  await own.query(`ALTER TABLE goal_link DROP CONSTRAINT gl_causal_has_belief, ADD CONSTRAINT gl_causal_has_belief CHECK (kind <> 'causal' OR belief_id IS NOT NULL);
    ALTER TABLE metric_link DROP CONSTRAINT ml_hypothesis_has_belief, ADD CONSTRAINT ml_hypothesis_has_belief CHECK (kind <> 'hypothesis' OR belief_id IS NOT NULL)`);
  const tight = await constraint();
  await upgrade(); const relaxed = await constraint(); await upgrade();
  chk("★ L1 옛 제약이 있던 표에 두 번 돌리면 근거 글도 받는 같은 제약이 된다", tight.length === 2 && tight.every((x) => !x.def.includes("basis_md")) && relaxed.length === 2 && relaxed.every((x) => x.def.includes("basis_md")) && JSON.stringify(await constraint()) === JSON.stringify(relaxed), [tight, relaxed]);
  for (const [key, label] of [["inquiries", "문의 수"], ["title_length", "제목 길이"]]) await must(web("boss", true), "metric_define", { key, label, concept_md: label, unit: "건", def: { kind: "numeric", how_md: "센다", grain: "week", measured_by: "member" } });
  const goal = (statement, more = {}) => call(web("boss", true), "goal_propose", { intent: "new", owner: { agent: "plain" }, statement, criteria_md: "문의가 준다", rationale_md: "읽지 않는다", expectation: "learning", reason: "시험", apply: true,
    measures: [{ metric: "inquiries", role: "primary", proxy_rationale_md: "문의를 센다", baseline: 10, target: 5, direction: "down", due_on: due }], ...more });
  const parent = await goal("문의를 줄인다"), causal = parent.out && await goal("제목을 짧게 쓴다", { links: [{ to_goal_id: parent.out.goal_id, kind: "causal", basis_md: "긴 제목은 읽지 않는다는 답을 셋 받았다" }] }), baseless = parent.out && await goal("근거 없는 목적", { links: [{ to_goal_id: parent.out.goal_id, kind: "causal" }] });
  const [link] = await sql(W1, "SELECT belief_id,basis_md FROM goal_link WHERE kind='causal'");
  chk("★ L1 인과 연결은 근거 글로 적고, 근거가 없으면 받지 않는다", link?.belief_id === null && link.basis_md.startsWith("긴 제목은") && baseless.threw && baseless.msg.includes("basis_md"), [parent, causal, baseless]);
  const join = (more) => call(web("boss", true), "metric_propose", { intent: "link", add: [{ from: "title_length", to: "inquiries", kind: "hypothesis", ...more }], reason: "시험", apply: true });
  const loose = await join({}), linked = await join({ basis_md: "짧은 제목의 공지에 문의가 적었다" }), [ml] = await sql(W1, "SELECT belief_id,basis_md FROM metric_link WHERE kind='hypothesis'");
  chk("★ L1 가설 연결도 같다", loose.threw && loose.msg.includes("basis_md") && !linked.threw && ml?.belief_id === null && ml.basis_md.startsWith("짧은 제목"), [loose, linked, ml]);

  // ── T1 ──
  const GONE = ["belief_propose", "principle_propose"];
  await sql(W1, "UPDATE agent SET tools=$1,tools_off=$2 WHERE key='plain'", [JSON.stringify(["knowledge_get", ...GONE]), JSON.stringify(["knowledge_delete", "belief_evidence_add"])]);
  await sql(W1, "UPDATE decision_right SET limits='{\"tools\":[\"belief_propose\",\"knowledge_delete\"]}' WHERE area='copy'");
  const running = await open({ agent: "plain", conv: "gone-tools" }), page = await call(web("sp2"), "agent_overview", { agent: "plain" }), saved = await attempt(() => define(W1, { key: "plain", name: "이름만 바꾼 에이전트" }));
  chk("★ T1 없앤 도구의 이름이 남은 설정도 읽히고 실행되고 다른 칸을 저장한다", running.r.ok && !running.r.policy.tools.some((t) => GONE.includes(t)) && !page.threw && !saved.threw, [running.r.ok ? null : running.r, page.threw && page, saved]);
  const resave = await attempt(() => define(W1, { key: "plain", tools: ["knowledge_get", ...GONE], tools_off: ["knowledge_delete", "belief_evidence_mark"] })), [now] = await sql(W1, "SELECT tools,tools_off FROM agent WHERE key='plain'");
  const typo = await attempt(() => define(W1, { key: "plain", tools: ["knowledge_get", "no_such_tool"] }));
  chk("★ T1 다시 저장하면 없앤 이름만 빠지고, 처음부터 없던 이름은 거절한다", !resave.threw && now.tools.join() === "knowledge_get" && now.tools_off.join() === "knowledge_delete" && typo.threw && typo.msg.includes("no_such_tool"), [resave, now, typo]);
  await must(web("boss", true), "right_propose", { agent: "plain", area: "copy", tier: "pre_approval", basis_md: "글은 리브가 본다", reason: "다시 저장", apply: true });
  chk("T1 결정권의 도구 목록도 다시 저장할 때 없앤 이름이 빠진다", (await sql(W1, "SELECT limits FROM decision_right WHERE area='copy' AND valid_to IS NULL"))[0].limits.tools.join() === "knowledge_delete");

  // ── W2 ── (기본 담당 = liv. 표를 다시 고쳐도 돌아오지 않는다)
  {
    const RULE = "고객에게 보내는 글은 두 사람이 확인한다", admin = web("boss", true);
    const { sessionAgentSection, agentContextMd } = await import(D + "/v6/record/session-agent.js"), { memberStartContext } = await import(D + "/org/delivery/publish.js");
    const shared = (await must(admin, "change_review", { id: await inW(W1, () => old.principle(admin, { company: true, add: [{ statement: RULE, rationale_md: "보낸 글은 되돌릴 수 없다" }] })), action: "approve" })).principle_ids[0];
    await sql(W1, "UPDATE agent SET charter_md='공지를 맡는다' WHERE key='liv'");
    const place = { scope: "group", placeKey: "lively:work:liv", memberId: null, hasExternal: false };
    const by = { trigger: "schedule", appId: null, createdBy: null, actor: { system: "lively", externalId: "agent:liv", kind: "automation", memberId: null, standing: "unknown", assurance: "none" } };
    /** 기본 담당이 받는 글 전부 — 독립 실행의 시작 글과 할 일, 사람 세션의 시작 글, 기본 담당 대화와 직접 고른 대화의 글. */
    const texts = async () => ({
      run: (await open({ agent: "liv", conv: null, mode: "autonomous", audience: place, requester: by })).r.policy.instructions,
      work: (await inW(W1, () => workBrief({ agentKey: "liv", routine: null, trigger: "schedule", wokenBy: null }))).brief.text,
      start: (await inW(W1, () => memberStartContext("시험", "u1"))).full,
      chat: await inW(W1, () => sessionAgentSection("box-u1-default0", "u1")),
      picked: await inW(W1, () => agentContextMd("liv", "u1")),
    });
    const inBrief = async () => (await must(job("liv"), "agent_brief")).principles.some((p) => p.statement === RULE);
    const carrying = (t) => Object.keys(t).filter((k) => t[k].includes(RULE)).join();
    const given = await texts(), listed = await inBrief();
    chk("★ W2 웍스 공통 원칙은 agent_brief 로만 전하고 기본 담당의 시작 글과 대화별 글에는 없다", listed && carrying(given) === "" && ["run", "start", "chat", "picked"].every((k) => given[k].includes("공지를 맡는다")), [listed, carrying(given), given.start.length, given.chat.length]);
    await must(admin, "principle_retire", { id: shared, note: "발송 도구가 두 사람의 확인을 받는다" });
    const dropped = await texts(), gone = !(await inBrief());
    await upgrade();
    chk("★ W2 내리면 agent_brief 에서도 빠지고, 표를 다시 고쳐도 기본 담당의 어느 글에도 돌아오지 않는다", gone && carrying(dropped) === "" && carrying(await texts()) === "" && !(await inBrief())
      && (await sql(W1, "SELECT count(*)::int AS n FROM knowledge_agent_memory WHERE body_md=$1", [RULE]))[0].n === 0, [gone, carrying(dropped)]);
  }

  // ── W1 ──
  const draw = () => must({ surface: "system", member: null }, "draw_docs"), way = async (key) => (await sql(W1, "SELECT body_md FROM knowledge WHERE name=$1", ["record-principles-" + key]))[0]?.body_md;
  const stale = (key) => sql(W1, "UPDATE knowledge SET body_md=body_md||E'\\n## 원칙\\n- [원칙 1] 구판이 실은 원칙' WHERE name=$1", ["record-principles-" + key]).then(() => sql(W1, "UPDATE record_doc SET body_sha256='old' WHERE name=$1", ["record-principles-" + key]));
  await sql(W1, "INSERT INTO decision_right(agent_id,area,tier,ratifier,basis_md,created_by) SELECT id,'ops','pre_approval','sp','사람이 본다','pgt' FROM agent WHERE key='closed'");
  await draw();
  const drawnFor = await Promise.all(["plain", "closed", "open-out"].map(way));
  await stale("plain"); await stale("closed");
  await sql(W1, "UPDATE decision_right SET valid_to=now() WHERE valid_to IS NULL"); await sql(W1, "UPDATE agent SET stage='retired' WHERE key='closed'");
  const redrawn = await draw(), clean = await Promise.all(["plain", "closed", "open-out"].map(way));
  chk("★ W1 결정권을 모두 거둔 담당과 물러난 담당의 남은 문서에서 원칙이 빠진다", drawnFor[0].includes("[결정권 ") && drawnFor[1] && redrawn.drawn.filter((x) => x.startsWith("record-principles-")).length === 2
    && clean.slice(0, 2).every((t) => t.startsWith("# 일하는 방식") && !t.includes("원칙")), [redrawn, clean]);
  const history = await sql(W1, "SELECT count(*)::int AS n FROM org_content_audit WHERE entity='knowledge' AND before->>'body_md' LIKE '%구판이 실은 원칙%'");
  chk("W1 앞의 글은 수정 이력에 남고, 문서가 없던 담당의 것은 만들지 않는다. 다시 그려도 같다", history[0].n === 2 && drawnFor[2] === undefined && clean[2] === undefined && !(await draw()).drawn.some((x) => x.startsWith("record-principles-")), history);
});
