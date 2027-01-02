// 구성원이 과업과 지식의 검토를 연결된 담당에게 맡기고 답을 받는 데까지 잇는다. 도구와 주소를 실제 토큰으로 부른다.
//  외부 계정과 하네스는 쓰지 않는다. 대기 시각만 앞당기고 전용 실행기로 끝낸다.
//
//  사양
//   01 맡을 담당이 없다 → 담당 목록이 비고, 요청은 거절되며 접수도 없다
//   02 맡을 업무가 하나다 → 그 업무에 한 건 접수한다 · 도구와 주소의 응답이 같다 · 앱 동의가 없어도 된다
//   03 이어서 또 · 동시에 두 번 맡긴다 → 같은 번호의 한 건뿐이다
//   04 시작한다 → 그 과업을 다루는 실행으로 이어지고 답은 공개할 수 있는 자리로만 받는다
//   05 끝난다 → 맡긴 사람은 답을 읽고 알림을 한 번 받는다 · 과업에는 본문 없이 결과만 남고 저절로 완료하지 않는다(맡은 담당이 과업의 담당자이고 확인 항목이 모두 끝나 있어도)
//   06 다른 사람이 본다 → 남의 요청과 답은 보이지 않는다 · 맡길 수 있는 사람이면 담당은 보인다
//   07 다시 맡긴다 → 새 번호다
//   08 시작하기 전에 취소한다 · 도는 중에 취소한다 · 끝난 것을 취소한다 → 취소 · 중지 · 거절
//   09 볼 수 없는 과업과 지식 → 없는 것과 같다
//   10 맡을 업무가 둘이다 → 고르지 않으면 고를 것을 돌려준다 · 고르면 그 업무만 맡는다 · 맡을 수 없는 담당은 거절한다
//   11 앱의 자격 · 에이전트의 실행 자격 → 거절한다
//   12 담당이 볼 수 없는 자료 · 요청을 받지 않는 담당 · 꺼진 규칙 → 목록에서 뺀다
//   13 접수한 뒤 규칙이 바뀐다 · 기한이 지난다 → 시작하지 않고 까닭을 문장으로 주며 맡긴 사람에게 알린다
//   14 지식 → 같은 순서로 맡기고 답을 받는다 · 개인 기억은 맡길 수 없다
//   15 앱을 끈다 → 새로 맡기지 못한다
//   16 실패로 끝난다 → 답 없이 실패로 보이고 알린다 · 알림을 끈 사람에게는 보내지 않는다
import { readFileSync } from "node:fs";
import { D, policyWorld } from "../v6/record/test-world.mjs";

await policyWorld("review_request", async ({ W1, P, chk, sql, record, define, inW, mintToken, callIt, rest, scopes, token }) => {
  const here = (fn) => inW(W1, fn), q = (t, p) => sql(W1, t, p);
  const { createRuntime } = await import(D + "/agent-runtime/runtime.js");
  const { FakeExecutor } = await import(D + "/agent-runtime/examples.js");
  const { deliverSignals, sourceTaskForRun } = await import(D + "/agent-runtime/event-queue.js");
  const { notifyReviewEnded } = await import(D + "/agent-runtime/review-request.js");
  const { parseAppManifest } = await import(D + "/apps/manifest.js");
  const { setTaskCompletionRule } = await import(D + "/apps/task-results.js");
  const mint = (id, o = {}) => here(() => mintToken({ userId: id, memberId: id, scopes, followMemberScopes: true, expiresInSec: 600, label: "검토 요청 시험", ...o }, "pgt")).then((x) => x.token);
  const me = await mint("u1"), other = await mint("u2");
  for (const app of ["projects", "company-brain", "ai-session"]) {
    let manifest;
    try { manifest = parseAppManifest(JSON.parse(readFileSync(new URL("../../apps/builtin/" + app + "/lively-app.json", import.meta.url), "utf8"))); }
    catch (e) { if (app !== "ai-session") throw e; continue; }
    await q(`INSERT INTO org_app(id,version,title,manifest,status,content_hash,source,enabled)
      VALUES ($1,$2,$3,$4,'active','test','{"kind":"builtin"}',true) ON CONFLICT DO NOTHING`, [app, manifest.version, manifest.title, JSON.stringify(manifest)]);
  }
  const quick = [], executor = new FakeExecutor(), account = { kind: "workspace_key", provider: "anthropic" };
  const runtime = createRuntime({ policy: () => P, messenger: () => null, executor,
    account: async () => ({ account, use: account, availability: { available: true, code: "ready", message: "", fix: null, until: null } }),
    isManager: async () => false, later: (fn, ms) => { if (ms <= 100) quick.push(fn); }, now: Date.now });
  const drain = () => here(async () => { while (quick.length) await quick.shift()(); });
  // 취소 도구는 이 프로세스의 실행 코어를 부른다. 정책을 이어 두지 않으면 준비되지 않았다고 거절한다.
  (await import(D + "/agent-runtime/ports.js")).registerPolicy(P);

  const [{ id: open }] = await q("INSERT INTO project(name,created_by,invite_only) VALUES('공개 프로젝트','u1',false) RETURNING id");
  const [{ id: closed }] = await q("INSERT INTO project(name,created_by,invite_only) VALUES('비공개 프로젝트','u1',true) RETURNING id");
  await q("INSERT INTO project_member(project_id,member_id) VALUES($1,'u1')", [closed]);
  const newTask = async (title, projectId = open) => {
    const res = await callIt(me, "task_create_v6", { projectId, name: title });
    if (!res.json?.task) throw new Error("과업 생성 실패 " + res.text.slice(0, 240));
    return res.json.task.id;
  };
  const rows = (where = "true", args = []) => q(`SELECT * FROM agent_event_queue WHERE signal->>'kind'='request' AND ${where} ORDER BY created_at,id`, args);
  const ofTask = (id) => rows("signal->'fields'->>'task_id'=$1", [String(id)]);
  const look = (id, t = me) => callIt(t, "task_review_get_v6", { id }).then((r) => r.json);
  const ask = (id, input = {}, t = me) => callIt(t, "task_review_request_v6", { id, ...input });
  const url = (id) => `/api/ui/v6/tasks/${id}/review`;
  /** 이 요청만 지금 시작할 차례로 둔다. */
  const turn = (row, past = "1 second") => q("UPDATE agent_event_queue SET available_at=now()+CASE WHEN id=$1 THEN -$2::interval ELSE interval '1 hour' END WHERE state='queued'", [row.id, past]);
  const start = async (row) => {
    await turn(row);
    let launched, asked;
    await here(() => deliverSignals(async (r) => (asked = r, launched = await runtime.startWork(r)), 1));
    await drain();
    return { run: launched?.runId, asked };
  };
  const finish = async (run, out = { status: "done", text: "기한을 이틀 늦추고 확인할 자료를 적었습니다." }) => {
    const last = executor.of(run).at(-1);
    if (!last) throw new Error("업무가 시작되지 않았습니다. " + run);
    executor.end(last.ref, out);
    await here(() => runtime.segmentEnded(last.ref));
    await drain();
    await here(() => notifyReviewEnded(run));
    await here(() => notifyReviewEnded(run));   // 완료 사건은 다시 올 수 있다
  };
  const told = (member) => q("SELECT title,href,event_id FROM org_app_notification WHERE member_id=$1 AND event_id LIKE 'review:%' ORDER BY created_at,id", [member]);

  const first = await newTask("견적서 확인");
  const none = await look(first), refused = await ask(first);
  chk("01 맡을 담당이 없으면 목록이 비고 요청은 할 일을 알려 주며 거절된다", none?.agents?.length === 0 && none.latest === null &&
    !refused.ok && /맡을 담당이 없습니다/.test(refused.text) && !(await rows()).length, [none, refused.text]);

  const listen = (agent, trigger, name, duty, app = "projects") => here(() => record.call("agent_trigger_set", { surface: "web", member: "sp", asker: "sp" },
    { agent, trigger, revision: 0, apply: true, reason: "검토 요청을 받습니다.", patch: { app, kind: "request", name, duty, delay_seconds: 600 } }));
  const both = [{ kind: "app", id: "projects" }, { kind: "app", id: "company-brain" }];
  await define(W1, { key: "checker", name: "과업 검토 담당", sponsor_member: "sp", charter_md: "확인 항목을 검토합니다.",
    routines: [{ key: "review", title: "진행 확인", task_md: "기한과 진행 상황을 확인합니다.", enabled: true, cron: "" }], requesters: [{ kind: "all" }, ...both] });
  await listen("checker", "ask", "task.review", "review");
  const ready = await look(first), viaUrl = await rest(me, "GET", url(first));
  chk("02 맡을 업무가 하나면 그 담당과 업무가 보이고 도구와 주소의 응답이 같다", ready?.agents?.length === 1 && ready.agents[0].agent === "checker" &&
    ready.agents[0].name === "과업 검토 담당" && ready.agents[0].title === "진행 확인" && JSON.stringify(viaUrl.json) === JSON.stringify(ready), [ready, viaUrl.text]);
  const [a, b] = await Promise.all([ask(first), rest(me, "POST", url(first), {})]);
  const again = await ask(first), sent = await ofTask(first);
  chk("02a 앱 동의 없이 맡긴 사람의 이름으로 접수한다", a.ok && b.status === 200 && sent[0]?.sender === "u1" && sent[0].origin?.source === "person" &&
    sent[0].agent_key === "checker" && sent[0].signal.fields.task_id === first && !(await q("SELECT 1 FROM org_app_grant LIMIT 1")).length, [a.text, b.text, sent]);
  chk("★ 03 동시에 두 번 눌러도, 이어서 또 맡겨도 한 건뿐이다", sent.length === 1 && a.json?.id === sent[0].id && b.json?.id === sent[0].id &&
    again.json?.id === sent[0].id && again.json.replayed === true && again.json.latest.state === "waiting", [sent.length, a.json?.id, b.json?.id, again.json]);

  const { run, asked } = await start(sent[0]);
  chk("04 그 과업을 다루는 실행으로 이어지고 답은 누구나 볼 수 있는 자리로만 받는다", !!run && await here(() => sourceTaskForRun(run)) === first &&
    asked.requester.actor.memberId === "u1" && asked.handed.audience.scope === "group" && /요청한 구성원/.test(asked.handed.how) &&
    (await look(first)).latest.state === "running", [run, asked?.handed]);
  await finish(run);
  const done = (await look(first)).latest, notes = await told("u1");
  chk("05 끝나면 맡긴 사람이 답을 읽는다", done.state === "done" && done.result === "기한을 이틀 늦추고 확인할 자료를 적었습니다." && !!done.ended_at && done.note === null, done);
  chk("05a 알림은 한 번 남고 그 과업으로 이어진다", notes.length === 1 && notes[0].href === "#/projects2/p/" + first && notes[0].title === "과업 검토 담당이 검토를 마쳤습니다.", notes);
  const proof = (await callIt(me, "task_work_results_v6", { id: first })).json?.results;
  chk("05b 과업의 담당자가 아니어도 과업에는 본문 없이 결과로 남고 저절로 완료하지 않는다", proof?.length === 1 && proof[0].run_id === run && proof[0].proof === "recorded" &&
    !JSON.stringify(proof).includes("이틀") && (await q("SELECT status FROM project WHERE id=$1", [first]))[0].status === "todo", proof);
  const seen = await look(first, other);
  chk("★ 06 다른 구성원에게는 남의 요청과 답이 보이지 않고 맡길 수 있는 담당만 보인다", seen?.latest === null && seen.agents.length === 1 && !JSON.stringify(seen).includes("이틀"), seen);
  const [{ visible_to: shownTo }] = await q("SELECT visible_to FROM org_agent_run WHERE id=$1", [run.slice(1)]);
  await q("UPDATE org_agent_run SET visible_to=jsonb_set(visible_to,'{scope}','\"person\"') WHERE id=$1", [run.slice(1)]);
  const kept = (await look(first)).latest;
  chk("★ 06a 답의 공개 범위가 요청과 다르면 답 대신 까닭을 준다", kept.state === "done" && kept.result === null && /공개 범위가 달라/.test(kept.note), kept);
  await q("UPDATE org_agent_run SET visible_to=$2 WHERE id=$1", [run.slice(1), JSON.stringify(shownTo)]);
  const next = await ask(first);
  chk("07 끝난 뒤 다시 맡기면 새 요청이다", next.ok && next.json.id !== sent[0].id && next.json.replayed === false && (await ofTask(first)).length === 2, next.text);

  const dropped = await ask(first, { cancel: true });
  chk("08 시작하기 전에 취소하면 실행하지 않는다", dropped.ok && dropped.json.latest.state === "canceled" && dropped.json.latest.note === "요청을 취소했습니다." &&
    (await ofTask(first))[1].state === "canceled", dropped.text);
  const twice = await ask(first, { cancel: true });
  chk("08a 끝난 요청은 취소할 것이 없다고 답한다", !twice.ok && /취소할 요청이 없습니다/.test(twice.text), twice.text);
  const busy = await newTask("도중에 멈추기");
  await ask(busy);
  const mid = await start((await ofTask(busy))[0]);
  const halted = await ask(busy, { cancel: true });
  const [{ asked_by }] = await q("SELECT cancel_by AS asked_by FROM org_agent_run WHERE id=$1", [mid.run.slice(1)]);
  await finish(mid.run, { status: "cancelled" });
  const stopped = (await look(busy)).latest;
  chk("08b 도는 중에 취소하면 맡긴 사람의 이름으로 실행을 멈춘다", halted.ok && asked_by === "requester", [halted.text, asked_by]);
  chk("08c 멈춘 요청은 답 없이 중지로 보이고 알림을 보내지 않는다", stopped.state === "canceled" && stopped.result === null && stopped.note === "검토를 중지했습니다." &&
    (await told("u1")).length === 1, stopped);

  const secret = await newTask("비공개 과업", closed);
  const blind = await look(secret, other), poke = await ask(secret, {}, other), hidden = await rest(other, "GET", url(secret)), gone = await rest(other, "GET", url(99999999));
  chk("★ 09 볼 수 없는 과업은 없는 과업과 같은 답을 받고 접수되지 않는다", !blind?.agents && !poke.ok && hidden.status === 404 && gone.status === 404 &&
    hidden.json?.error === gone.json?.error && !(await ofTask(secret)).length, [hidden, gone, poke.text]);

  await define(W1, { key: "second", name: "둘째 담당", sponsor_member: "sp", charter_md: "따로 검토합니다.",
    routines: [{ key: "look", title: "빠른 확인", task_md: "간단히 확인합니다.", enabled: true, cron: "" }], requesters: [{ kind: "all" }, ...both] });
  await listen("second", "ask", "task.review", "look");
  const pair = await newTask("담당 고르기");
  const vague = await rest(me, "POST", url(pair), {}), wrong = await ask(pair, { agent: "liv" }), chosen = await ask(pair, { agent: "second" });
  chk("10 맡을 업무가 둘이면 고를 것을 돌려주고 접수하지 않는다", vague.status === 409 && vague.json?.choices?.length === 2 && !wrong.ok, [vague, wrong.text]);
  chk("10a 고른 담당의 업무에만 맡긴다", chosen.ok && (await ofTask(pair)).length === 1 && (await ofTask(pair))[0].agent_key === "second" && (await ofTask(pair))[0].duty_key === "look", chosen.text);
  const side = await ask(pair, { agent: "checker" });
  chk("10b 한 담당의 요청이 남아 있어도 다른 담당에게 따로 맡길 수 있다", side.ok && (await ofTask(pair)).length === 2 && side.json.latest.agent === "checker", side.text);

  const solo = await newTask("자격 확인");
  const { registry } = await import(D + "/capabilities/index.js");
  const tool = registry.get("task_review_request_v6");
  const direct = (user) => here(() => tool.handler({ id: solo }, { userId: "u1", scopes, projects: ["*"], ...user }, { viewer: "u1" })).then(() => "됨", (e) => e.status);
  const working = await start((await ofTask(await (async () => { const id = await newTask("실행 자격 시험"); await ask(id, { agent: "checker" }); return id; })()))[0]);
  const agentRun = await callIt(await token(working.run), "task_review_request_v6", { id: solo });
  chk("★ 11 앱의 자격과 에이전트의 실행 자격으로는 맡길 수 없다", await direct({ appId: "projects" }) === 403 && await direct({ run: { runId: run } }) === 403 &&
    !agentRun.ok && !(await ofTask(solo)).length, [agentRun.text]);
  await finish(working.run);   // 끝내지 않으면 다음 요청이 이 담당의 차례를 기다린다

  await q("UPDATE agent SET requesters=$1 WHERE key='second'", [JSON.stringify(both)]);
  const narrowed = await look(solo), forSponsor = await look(solo, await mint("sp"));
  chk("12 요청을 받지 않는 담당은 책임자에게만 보인다", narrowed.agents.length === 1 && narrowed.agents[0].agent === "checker" && forSponsor.agents.length === 2, [narrowed.agents, forSponsor.agents]);
  const mine = await newTask("담당이 볼 수 없는 과업", closed);
  chk("12a 담당이 볼 수 없는 과업에는 맡길 담당이 없다", (await look(mine)).agents.length === 0 && !(await ask(mine)).ok);
  await here(() => record.call("agent_trigger_set", { surface: "web", member: "sp", asker: "sp" },
    { agent: "second", trigger: "ask", revision: 1, apply: true, reason: "잠시 받지 않습니다.", patch: { enabled: false } }));
  chk("12b 꺼진 호출 규칙은 목록에서 뺀다", (await look(solo, await mint("sp"))).agents.length === 1);
  // 10a에서 둘째 담당에게 맡긴 요청은 시작하지 않은 채 규칙이 꺼졌다. 알림은 저장이 확정된 뒤에 간다.
  const cutOff = (n) => n.title === "둘째 담당이 검토를 시작하지 못했습니다." && n.href === "#/projects2/p/" + pair;
  for (let i = 0; i < 80 && !(await told("u1")).some(cutOff); i++) await new Promise((r) => setTimeout(r, 100));
  const [left] = (await ofTask(pair)).filter((r) => r.agent_key === "second");
  chk("12d 호출 규칙이 바뀌어 취소된 요청도 맡긴 사람에게 한 번 알린다", left.state === "canceled" && left.reason === "changed" && (await told("u1")).filter(cutOff).length === 1, [left.reason, await told("u1")]);

  const [{ id: turned }] = await q("INSERT INTO project(name,created_by,invite_only) VALUES('나중에 닫는 프로젝트','u1',false) RETURNING id");
  const shut = await newTask("맡긴 뒤 볼 수 없게 된 과업", turned), byOther = await ask(shut, {}, other);
  await q("UPDATE project SET invite_only=true WHERE id=$1", [turned]);
  await q("INSERT INTO project_member(project_id,member_id) SELECT $1,member_id FROM agent WHERE key='checker'", [turned]);
  let started = false;
  await turn((await ofTask(shut))[0]);
  await here(() => deliverSignals(async () => { started = true; return { status: "refused", code: "x" }; }, 1));
  chk("★ 12c 맡긴 사람이 과업을 볼 수 없게 되면 시작하지 않고, 그 과업의 알림도 보내지 않는다", byOther.ok && !started && (await ofTask(shut))[0].state === "canceled" &&
    (await ofTask(shut))[0].reason === "access" && !(await told("u2")).length, [await ofTask(shut), await told("u2")]);

  await ask(solo);
  const waiting = (await ofTask(solo))[0];
  await turn(waiting, "2 hours");
  await q("UPDATE agent_event_queue SET expires_at=now()-interval '1 hour' WHERE id=$1", [waiting.id]);
  let began = false;
  const sofar = (await told("u1")).length;
  await here(() => deliverSignals(async () => { began = true; return { status: "refused", code: "x" }; }, 1));
  const late = (await look(solo)).latest, news = await told("u1");
  chk("13 기한이 지나면 시작하지 않고 까닭을 문장으로 준다", !began && late.state === "canceled" && /제시간에 시작하지 못해/.test(late.note), late);
  chk("13b 시작하지 못하고 끝난 요청은 맡긴 사람에게 한 번 알린다", news.length === sofar + 1 && news.at(-1).title === "과업 검토 담당이 검토를 시작하지 못했습니다." &&
    news.at(-1).href === "#/projects2/p/" + solo, news);
  await ask(solo);
  const revised = (await ofTask(solo))[1];
  await q("UPDATE agent SET routines=jsonb_set(routines,'{0,task_md}','\"달라진 업무\"') WHERE key='checker'");
  await turn(revised);
  await here(() => deliverSignals(async () => { began = true; return { status: "refused", code: "x" }; }, 1));
  const moved = (await look(solo)).latest;
  chk("13a 접수한 뒤 업무가 바뀌면 앞의 업무로 시작하지 않는다", !began && moved.state === "canceled" && /업무나 호출 규칙이 바뀌어/.test(moved.note), moved);

  await q("INSERT INTO category(key,name) VALUES ('work-docs','업무 문서') ON CONFLICT DO NOTHING");
  await callIt(me, "knowledge_save", { name: "guide-6933", category: "work-docs", type: "reference", title: "환불 안내", body_md: "환불 기준" });
  await listen("checker", "note", "knowledge.review", "review", "company-brain");
  const doc = "/api/ui/knowledge/guide-6933/review";
  const card = await rest(me, "GET", doc), handed = await rest(me, "POST", doc, {}), [note] = await rows("signal->>'name'='knowledge.review'");
  chk("14 지식도 같은 순서로 맡긴다", card.json?.agents?.length === 1 && handed.status === 200 && note?.signal.fields.knowledge_id === "guide-6933" && note.app_id === "company-brain", [card, handed]);
  const read = await start(note);
  await finish(read.run, { status: "done", text: "출처를 확인했습니다." });
  const answer = (await callIt(me, "knowledge_review_get", { name: "guide-6933" })).json;
  chk("14a 답을 받고 알림은 그 지식으로 이어진다", answer.latest.state === "done" && answer.latest.result === "출처를 확인했습니다." &&
    (await told("u1")).at(-1)?.href === "#/k/guide-6933", answer);
  await callIt(me, "knowledge_save", { name: "private-6933", category: "work-docs", type: "reference", title: "비공개 지식", body_md: "비공개" });
  await q("UPDATE knowledge SET visibility='members' WHERE name='private-6933'");
  const noDoc = await rest(other, "POST", "/api/ui/knowledge/private-6933/review", {}), memory = await rest(me, "POST", "/api/ui/knowledge/" + encodeURIComponent("memory:checker:rule") + "/review", {});
  chk("★ 14b 볼 수 없는 지식과 개인 기억은 맡길 수 없다", noDoc.status === 404 && [403, 404, 409].includes(memory.status) && (await rows("signal->>'name'='knowledge.review'")).length === 1, [noDoc, memory]);

  await ask(solo);
  const bad = await start((await ofTask(solo)).at(-1));
  const before = (await told("u1")).length;
  await finish(bad.run, { status: "failed", error: "모델 오류", code: "executor" });
  const failed = (await look(solo)).latest, after = await told("u1");
  chk("16 실패로 끝나면 답 없이 실패로 보이고 알린다", failed.state === "failed" && failed.result === null && /마치지 못했습니다/.test(failed.note) &&
    !JSON.stringify(failed).includes("모델 오류") && after.length === before + 1 && after.at(-1).title === "과업 검토 담당이 검토를 마치지 못했습니다.", [failed, after]);
  await callIt(me, "notify_prefs_set", { session_done: false });
  await ask(solo);
  const quiet = await start((await ofTask(solo)).at(-1));
  await finish(quiet.run);
  chk("16a 응답 알림을 끈 사람에게는 보내지 않는다", (await look(solo)).latest.state === "done" && (await told("u1")).length === after.length, await told("u1"));

  // 담당이 자기 과업으로 받은 업무라면 저절로 완료되는 조건이다.
  const owned = await newTask("담당자에게 맡긴 검토");
  await q("INSERT INTO task_assignee(task_id,member_id) SELECT $1,member_id FROM agent WHERE key='checker'", [owned]);
  const [{ id: checks }] = await q("INSERT INTO task_checklist(task_id,name) VALUES($1,'점검') RETURNING id", [owned]);
  await q("INSERT INTO task_checklist_item(checklist_id,name,done) VALUES($1,'원문 확인',true)", [checks]);
  await here(() => setTaskCompletionRule(owned, "checklist", { userId: "u1" }, false));
  await ask(owned);
  await finish((await start((await ofTask(owned))[0])).run);
  const ends = (await callIt(me, "task_work_results_v6", { id: owned })).json?.results;
  chk("★ 05c 맡은 담당이 과업의 담당자이고 확인 항목이 모두 끝나 있어도 검토만으로 과업을 완료하지 않는다", ends?.length === 1 && ends[0].proof === "recorded" &&
    ends[0].checks === 1 && (await q("SELECT status FROM project WHERE id=$1", [owned]))[0].status === "todo", ends);

  await q("UPDATE org_app SET enabled=false WHERE id='projects'");
  const offCount = (await rows()).length, off = await rest(me, "POST", url(solo), {});
  chk("15 프로젝트 앱을 끄면 새로 맡기지 못한다", off.status >= 400 && (await rows()).length === offCount, off);
});
