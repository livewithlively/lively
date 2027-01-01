// #7047 권한이 같은 두 신원으로 계획과 과업을 실제 호출한다. 외부 연결은 만들지 않는다.
import { randomBytes } from "node:crypto";
import { D, policyWorld } from "./test-world.mjs";

await policyWorld("planning_" + randomBytes(4).toString("hex"), async ({
  W1, open, token, scopes, sql, own, callIt, chk, inW, mintToken, rest, verifyDbToken, attempt,
}) => {
  await (await import(D + "/apps/builtin-tools.js")).joinAppTools();
  (await import(D + "/mcp/mcp-surface.js")).setToolCandidates((await import(D + "/capabilities/index.js")).buildToolCandidates());
  const person = (id, allowed) => inW(W1, () => mintToken({
    userId: id, memberId: id, scopes: allowed, expiresInSec: 600, label: "프로젝트 참여 시험",
  }, "pgt")).then(t => t.token);
  const actor = { system: "lively", externalId: "agent:plain", kind: "automation",
    memberId: null, standing: "unknown", assurance: "none" };
  const run = await open({ conv: null, agent: "plain", mode: "autonomous",
    requester: { actor, trigger: "schedule", createdBy: null, appId: null },
    audience: { scope: "group", placeKey: "lively:work:plain", memberId: null, hasExternal: false } });
  const agent = await token(run.id), user = await person("u1", scopes);
  const actorId = (await inW(W1, () => verifyDbToken(agent))).userId;
  const query = (text, params) => sql(W1, text, params);
  const submit = (auth, name, input) => callIt(auth, name, input);
  const putItem = (auth, input) => submit(auth, "plan_item_set", input);
  const putCycle = (auth, input) => submit(auth, "plan_cycle_set", input);
  const cycle = await putCycle(user, { period_start: "2030-01-01", status: "active" });
  const cycleId = cycle.json?.cycle_id;
  chk("사람이 계획 주기를 시작한다", cycle.ok && !!cycleId, cycle.text);
  const suggested = await putItem(user, { cycle_id: cycleId, statement: "같이 점검한다", status: "proposed",
    owner: { member: "u1" }, with: [{ agent: "plain" }, { member: actorId }] });
  const id = suggested.json?.item_id;
  const accepted = await putItem(agent, { id, status: "planned" });
  const inspected = await putItem(agent, { id, status: "done", close_note: "확인 자료를 첨부했습니다." });
  const row = (await query("SELECT status,owner,co_owners,close_note FROM plan_item WHERE id=$1", [id]))[0];
  chk("공동 담당자가 계획을 확정하고 종료한다. 중복 담당은 한 명으로 남는다",
    accepted.ok && inspected.ok && row?.status === "done" && row.owner === "u1"
    && row.co_owners.length === 1 && row.co_owners[0] === "agent:plain" && !!row.close_note, [accepted.text, row]);
  const active = await putItem(agent, { cycle_id: cycleId, statement: "둘째 항목", status: "planned" });
  chk("에이전트가 바로 계획을 적는다", active.ok && active.json?.status === "planned", active.text);
  const closing = await putCycle(agent, { id: cycleId, status: "closed", close_note: "정리 완료" });
  const proof = (await query("SELECT planned_by,closed_by FROM plan_cycle WHERE id=$1", [cycleId]))[0];
  chk("사람이 연 주기를 에이전트가 닫고 두 주체를 구분해 기록한다",
    closing.ok && proof?.planned_by === "u1" && proof.closed_by === "agent:plain", [closing.text, proof]);
  const next = await putCycle(agent, { period_start: "2030-01-08", status: "active" });
  const end = await putCycle(user, { id: next.json?.cycle_id, status: "closed" });
  chk("반대 방향의 생성과 종료도 허용한다", next.ok && end.ok, [next.text, end.text]);
  const denied = await person("u2", ["items"]);
  const forbidden = await putItem(denied, { id, status: "planned" });
  const forbiddenRest = await rest(denied, "POST", "/api/ui/record/plan/items", { id, status: "planned" });
  chk("권한이 없는 구성원이 두 경로에서 쓰지 못한다", !forbidden.ok && forbiddenRest.status !== 200);
  const create = async auth => submit(auth, "task_create_v6", {
    name: "작업 자료를 검토합니다", projectId: project, assignees: ["u1", actorId, "u1"],
  });
  const project = Number((await query(`INSERT INTO project(name,level,status,created_by)
    VALUES('공동 업무','project','active','u1') RETURNING id`))[0].id);
  const assigned = id => query("SELECT member_id FROM task_assignee WHERE task_id=$1 ORDER BY sort", [id])
    .then(rows => rows.map(r => r.member_id));
  const made = await create(user);
  const task = made.json?.task?.id;
  chk("사람과 에이전트가 같은 작업을 맡는다", made.ok && task
    && JSON.stringify(await assigned(task)) === JSON.stringify(["u1", actorId]), made.text);
  const { listMyTasks, getProject } = await import(D + "/v6/project-store.js");
  const mine = who => inW(W1, () => listMyTasks(who, 100, who)).then(rows => rows.some(row => row.id === task));
  chk("공동 담당 두 사람의 '내 작업'에는 있고 다른 사람의 목록에는 없다",
    await mine("u1") && await mine(actorId) && !await mine("u2"));
  // 두 참여자가 자기 이름으로 남긴 결과와 다른 사람의 줄에 접근했을 때를 실제 등록부에서 확인한다.
  const day = "2030-01-02";
  const writers = [
    { auth: user, who: "사람", author: "u1", owner: "u1" },
    { auth: agent, who: "에이전트", author: actorId, owner: "agent:plain" },
  ];
  const scrum = (auth, input) => submit(auth, "scrum_write", { day, ...input });
  const retro = (auth, input) => submit(auth, "retro_write", { cycle_id: cycleId, ...input });
  const comment = (auth, text) => submit(auth, "task_comment_v6", { id: task, text });
  for (const w of writers) {
    const replied = await comment(w.auth, w.who + " 담당 소견");
    const daily = await scrum(w.auth, { note_md: w.who + " 진행 기록", plan: [{ body: w.who + " 점검", plan_item_id: id }] });
    const review = await retro(w.auth, { tries: [{ body: w.who + "의 다음 시도" }] });
    w.daily = daily.json?.line_ids?.plan?.[0];
    w.review = review.json?.line_ids?.tries?.[0];
    const comments = await query("SELECT author FROM task_comment WHERE task_id=$1 AND body=$2", [task,w.who+" 담당 소견"]);
    const activity = await query(`SELECT e.owner,e.note_md,l.plan_item_id FROM scrum_entry e
      JOIN scrum_line l ON l.entry_id=e.id WHERE e.day=$1 AND l.id=$2`,[day,w.daily]);
    const notes = await query("SELECT author,body FROM retro_note WHERE id=$1 AND cycle_id=$2",[w.review,cycleId]);
    chk(w.who + "의 과업 댓글에 본인 신원을 기록한다", replied.ok && comments.length===1 &&
      comments[0].author===w.author, [comments,replied.ok]);
    chk(w.who + "의 스크럼과 회고가 같은 계획에 본인 이름으로 남는다", daily.ok && review.ok && !!w.daily && !!w.review &&
      activity.length===1 && activity[0].owner===w.owner && activity[0].note_md===w.who+" 진행 기록" &&
      Number(activity[0].plan_item_id)===Number(id) && notes.length===1 && notes[0].author===w.owner &&
      notes[0].body===w.who+"의 다음 시도", [activity,notes,daily.ok,review.ok]);
  }
  for (const [w,other] of [[writers[0],writers[1]],[writers[1],writers[0]]]) {
    const daily = await scrum(w.auth,{check:[{id:other.daily,done:true}]});
    const review = await retro(w.auth,{check:[{id:other.review,done:true}]});
    const unchanged = await query(`SELECT l.done AS daily, n.done AS review FROM scrum_line l
      CROSS JOIN retro_note n WHERE l.id=$1 AND n.id=$2`,[other.daily,other.review]);
    chk(w.who + (w.auth===agent?"가 ":"이 ") + "다른 담당의 스크럼과 회고를 대신 끝낼 수 없다", !daily.ok && !review.ok &&
      unchanged.length===1 && !unchanged[0].daily && !unchanged[0].review, [daily.ok, review.ok, unchanged]);
  }
  for (const w of writers) {
    const ownDaily = await scrum(w.auth, {check:[{id:w.daily,done:true}]});
    const ownReview = await retro(w.auth, {check:[{id:w.review,done:true}]});
    chk(w.who + (w.auth===agent?"가 ":"이 ") + "자신의 스크럼과 회고를 직접 끝낸다", ownDaily.ok && ownReview.ok &&
      ownDaily.json?.checked?.map(Number).includes(Number(w.daily)) &&
      ownReview.json?.checked?.map(Number).includes(Number(w.review)), [ownDaily.ok,ownReview.ok]);
  }
  // 예전 화면은 task_assignee를 채우지 않고 한 줄에 배열을 적었다. 이름 속 따옴표는 담당자가 아니다.
  const historic = async (assignee, due) => Number((await query(
    "INSERT INTO project(name,level,parent_id,status,assignee,due_date) VALUES('옛 담당','task',$1,'todo',$2,$3) RETURNING id",
    [project, assignee, due]))[0].id);
  const wrong = await historic('[보관] "u1"', "1990-01-01");
  const right = await historic('  [" u1 ", "u2"] ', "1990-01-02");
  const mixed = await historic('["u1", 3]', "1990-01-03");
  const top = await inW(W1, () => listMyTasks("u1", 1, "u1"));
  const all = await inW(W1, () => listMyTasks("u1", 100, "u1"));
  chk("예전 담당 표기에서 이름 속 인용과 잘못된 배열을 제외한 뒤 개수 제한을 적용한다",
    top.length === 1 && top[0].id === right && top[0].assignees.join(",") === "u1,u2"
    && !all.some(r => [wrong, mixed].includes(r.id)), all.map(r => [r.id, r.assignees]));

  // 먼저 편집한 사람이 외부 이름을 해제하고 거래를 끝낼 때까지 다른 사람이 같은 작업을 저장한다.
  // 두 번째 편집이 행 잠금을 기다린 사실을 확인한다. 일정 시간을 자고 순서를 가정하지 않는다.
  const race = await historic("gone", null);
  await own.query("BEGIN");
  let waited = false, save;
  try {
    await own.query("UPDATE project SET assignee=NULL WHERE id=$1", [race]);
    save = submit(user, "task_update_v6", { id: race, assignees: ["gone"] });
    const end = Date.now() + 15_000;
    while (Date.now() < end) {
      const result = await own.query(`SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
        AND pid<>pg_backend_pid() AND pg_backend_pid()=ANY(pg_blocking_pids(pid))`);
      if (result.rowCount) { waited = true; break; }
      await new Promise(resolve => setTimeout(resolve, 30));
    }
  } finally { await own.query("COMMIT"); }
  const stale = await save;
  const [now] = await query("SELECT assignee FROM project WHERE id=$1", [race]);
  chk("해제된 담당을 이전 담당으로 보고 다시 넣을 수 없다",
    waited && !stale.ok && now.assignee === null && !(await assigned(race)).length, [waited,stale.ok,now]);
  const legacy = await rest(user, "POST", "/api/ui/v6/tasks/" + task, { assignee: JSON.stringify([actorId, "u1"]) });
  const detail = await inW(W1, () => getProject(project, "u1"));
  const assignedIds = detail?.tasks.find(t => t.id === task)?.assignees;
  chk("기존 화면이 쓰는 배열과 담당자별 행의 순서가 같다", legacy.status === 200
    && JSON.stringify(assignedIds) === JSON.stringify([actorId, "u1"])
    && JSON.stringify(await assigned(task)) === JSON.stringify([actorId, "u1"]), legacy.status);
  const linked = await submit(agent, "plan_item_link", { id, add_project_ids: [task], note: "확인 자료" });
  const stored = (await query("SELECT linked_by,linked_via FROM plan_item_project WHERE project_id=$1 AND plan_item_id=$2", [task, id]))[0];
  chk("담당과 연결 근거·실행 주체가 이력에 남는다", linked.ok && stored?.linked_by === "agent:plain"
    && stored.linked_via === "agent", linked.text);
  const removed = await submit(user, "plan_item_link", { id, remove_project_ids: [task] });
  chk("같은 역할의 구성원이 작업 연결을 뗀다", removed.ok && removed.json?.removed?.includes(task), removed.text);
  const bad = await submit(user, "task_update_v6", { id: task, assignees: ["gone"] });
  chk("활동 중이 아닌 구성원을 추가해도 기존 담당은 그대로다", !bad.ok && (await assigned(task)).length === 2);
  const onlyOne = await submit(agent, "task_update_v6", { id: task, assignees: ["u1"] });
  chk("에이전트가 본인을 빼고 사람이 맡는 업무로 바꾼다", onlyOne.ok && await mine("u1") && !await mine(actorId), onlyOne.text);
  const failed = await submit(denied, "task_update_v6", { id: task, assignees: [] });
  chk("권한을 주지 않은 사람의 담당 해제 요청을 거절한다", !failed.ok && await mine("u1"));
  const reassign = await submit(agent, "task_update_v6", { id: task, assignees: [actorId] });
  chk("담당이 바뀌면 예전 목록에서 사라진다", reassign.ok && !await mine("u1") && await mine(actorId), reassign.text);
  const complete = await submit(user, "task_update_v6", { id: task, status: "done", reason: "확인 완료" });
  chk("완료한 작업은 열린 작업 목록에서 빠진다", complete.ok && !await mine(actorId), complete.text);
  const privateId = Number((await query(`INSERT INTO project(name,level,status,created_by,invite_only)
    VALUES('나만 보는 계획','project','active','u1',true) RETURNING id`))[0].id);
  const person2 = await person("u2", scopes);
  const linkPrivate = (auth, remove = false) => submit(auth, "plan_item_link",
    { id, [remove ? "remove_project_ids" : "add_project_ids"]: [privateId], note: "대상 확인" });
  const privateTask = auth => submit(auth, "task_create_v6",
    { name: "초대한 담당만 참가", projectId: privateId, assignees: ["u1", actorId] });
  const createdPrivate = await linkPrivate(user);
  chk("초대제 프로젝트는 주인만 연결하고 초대 전에는 배정으로 열람권을 얻지 않는다",
    createdPrivate.ok && !(await privateTask(user)).ok && !(await privateTask(agent)).ok, createdPrivate.text);
  for (const [name, auth] of [["에이전트는", agent], ["사람은", person2]]) {
    const hidden = await linkPrivate(auth, true);
    const data = await submit(auth, "plan_item_get", { id });
    chk(name + " 감춘 프로젝트의 연결을 떼거나 제목을 볼 수 없다", !hidden.ok && data.ok
      && !data.text.includes("나만 보는 계획"));
  }
  const set = await inW(W1, async () => (await import(D + "/v6/project-store.js"))
    .setProjectMembers(privateId, [actorId], { actor: "u1", source: "web" }));
  const allowedRemoval = await linkPrivate(agent, true);
  chk("초대 후에는 같은 에이전트에게 작업 생성과 연결 해제를 허용한다", set.includes(actorId) &&
    (await privateTask(agent)).ok && allowedRemoval.ok && allowedRemoval.json?.removed?.includes(privateId), allowedRemoval.text);
  const hiddenRemoval = await linkPrivate(person2, true);
  chk("다른 사람은 감춘 연결이 이미 없어도 같은 응답을 받는다", !hiddenRemoval.ok);
  const noImport = await submit(agent, "plan_import", { source: "시험", scrums: [] });
  chk("다른 사람 이름으로 옮겨 적는 권한은 별도로 검사한다", !noImport.ok);
  // 구성원의 편집 권한이 있더라도 담당이 없는 앱이 그 사람으로 확정할 수 없다.
  // 앱의 도구 허용 목록을 통과한 뒤 실제로 불리는 공통 핸들러에서 확인한다.
  const { registry } = await import(D + "/capabilities/index.js");
  const editor = await inW(W1, () => verifyDbToken(user));
  for (const [who, credential] of [["앱", { appId: "no-agent" }], ["앱 서버", { appId: "no-agent", appServer: true }]]) {
    for (const [name, input] of [
      ["plan_cycle_set", { period_start: "2031-02-03", status: "active" }],
      ["plan_item_set", { statement: "다른 신원으로 확정할 수 없는 항목", status: "planned", track: "fundamental" }],
      ["plan_item_link", { id, add_project_ids: [task] }],
    ]) {
      const caller = { ...editor, tokenSource: "db", ...credential, toolCeiling: [name] };
      const result = await attempt(() => inW(W1, () => registry.get(name).handler(input, caller, { source: "mcp" })));
      chk(who + " 자체 자격은 " + name + "에서 사람의 계획 편집 권한을 빌릴 수 없다",
        result.status === 403, [result.status, result.code, result.msg]);
    }
  }
  chk("담당 없는 앱으로 주기나 계획 항목을 추가하지 않았다",
    !(await query("SELECT 1 FROM plan_cycle WHERE period_start='2031-02-03'")).length &&
    !(await query("SELECT 1 FROM plan_item WHERE statement='다른 신원으로 확정할 수 없는 항목'")).length);
  await own.query(`UPDATE org_member SET role='guest', grants='{"content":"read"}'::jsonb WHERE id=ANY($1::text[])`,
    [["u1", actorId]]);
  for (const [name, auth] of [["에이전트는", agent], ["사람은", user]]) {
    const rejected = await comment(auth, "기록되면 안 되는 댓글");
    const daily = await scrum(auth, { note_md: "기록되면 안 되는 메모" });
    const review = await retro(auth, { tries: [{body:"기록되면 안 되는 회고"}] });
    const writes = await query(`SELECT 1 FROM task_comment WHERE task_id=$1 AND body='기록되면 안 되는 댓글'
      UNION ALL SELECT 1 FROM scrum_entry WHERE day=$2 AND note_md='기록되면 안 되는 메모'
      UNION ALL SELECT 1 FROM retro_note WHERE cycle_id=$3 AND body='기록되면 안 되는 회고'`, [task,day,cycleId]);
    chk(name + " 편집 권한 회수 뒤 댓글·스크럼·회고를 남기지 못한다",
      !rejected.ok && !daily.ok && !review.ok && !writes.length, [rejected.ok,daily.ok,review.ok,writes.length]);
    const stopped = await putItem(auth, { id, statement: "변경하면 안 되는 항목" });
    const blocked = await submit(auth, "task_update_v6", { id: task, assignees: [] });
    const proof = (await query("SELECT statement FROM plan_item WHERE id=$1", [id]))[0];
    chk(name + " 기존 실행 중에 편집 권한을 잃어도 같은 두 쓰기를 할 수 없다", !stopped.ok && !blocked.ok &&
      proof.statement === "같이 점검한다" && (await assigned(task))[0] === actorId, [stopped.ok, blocked.ok]);
  }
});
