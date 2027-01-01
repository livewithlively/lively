// 세션 = 태스크(#4084) PG 통합 테스트 — **실제 Postgres 필요**(기본 npm test 체인 밖).
//  CI 의 services:postgres 잡에서, 또는 로컬에서 수동 실행:
//    npm run build && node --env-file=.env src/v6/session-task.pg-test.mjs
//
// 왜 이 계층인가: 이 기능의 약속은 전부 SQL 조건이다 — «비어 있을 때만 잇는다(한 번만 만든다)» · «이 프로젝트의
//  태스크만» · «주인만» · «소속이 바뀌면 연결을 푼다» · «휴지통 세션은 칩에 안 뜬다». 목 풀로는 조건 하나를 지워도
//  초록이다. 그래서 **부작용을 SELECT 로 되읽어** 판정한다(태스크 행 수 · task_id · status · assignee).
//
//  사양·엣지 표: 스크래치패드 spec.md — D1~D13 · N1~N2(이름 승계) · I1~I2(복원 이어받기) · T1(휴지통) · R1~R2(배선)
//   · G1~G8c(#6006 복원이 끝나는 순간 옛 태스크를 잇는다 — inheritSessionTask).
const DIST = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
const { itemsPool } = await import(`${DIST}/db/client.js`);
const st = await import(`${DIST}/v6/session-task.js`);
const es = await import(`${DIST}/v6/execution-session-store.js`);
const { relabelSession } = await import(`${DIST}/terminal/session-relabel.js`);
const ps = await import(`${DIST}/v6/project-store.js`);

let pass = 0, fail = 0;
const ok = (n) => { pass++; console.log(`ok  ${n}`); };
const bad = (n, why) => { fail++; console.error(`FAIL ${n} — ${why}`); };
const chk = (n, c, why) => (c ? ok(n) : bad(n, why || ""));

const A = "__sesstask_pg_a__", B = "__sesstask_pg_b__";
const S = (x) => `box-__pgtest-sesstask-${x}`;
const ALL_S = Array.from({ length: 30 }, (_, i) => S(i));

const mkProject = async (name) => (await itemsPool.query(
  `INSERT INTO project(level, name, status, created_by) VALUES('project',$1,'active',$2) RETURNING id`, [name, A])).rows[0].id;
const mkTask = async (pid, name, extra = {}) => (await itemsPool.query(
  `INSERT INTO project(level, parent_id, name, status, status_category, created_by, assignee, status_raw)
   VALUES('task',$1,$2,$3,$4,$5,$6,$7) RETURNING id`,
  [pid, name, extra.status ?? "todo", extra.status === "done" ? "done" : "unstarted", A, extra.assignee ?? null, extra.status_raw ?? null])).rows[0].id;
const bind = (sid, owner, pid) => es.setExecutionSessionProject({ id: sid, owner, harness: "claude", projectId: pid });
const tasksOf = async (pid) => (await itemsPool.query(
  `SELECT id, name, status, assignee, status_raw, completed_at FROM project WHERE parent_id=$1 AND level='task' ORDER BY id`, [pid])).rows;
const taskIdOf = async (sid) => (await itemsPool.query(`SELECT task_id FROM execution_session WHERE id=$1`, [sid])).rows[0]?.task_id ?? null;
const taskRow = async (id) => (await itemsPool.query(`SELECT id, status, assignee, status_raw, completed_at FROM project WHERE id=$1`, [id])).rows[0];

async function cleanup() {
  await itemsPool.query(`DELETE FROM org_session_trash WHERE session_id = ANY($1::text[])`, [ALL_S]);
  await itemsPool.query(`DELETE FROM org_session_state WHERE id = ANY($1::text[])`, [ALL_S]);
  await itemsPool.query(`DELETE FROM session_project WHERE session_id = ANY($1::text[])`, [ALL_S]);
  await itemsPool.query(`DELETE FROM execution_session_task WHERE session_id = ANY($1::text[])`, [ALL_S]);
  await itemsPool.query(`DELETE FROM execution_session WHERE id = ANY($1::text[])`, [ALL_S]);
  await itemsPool.query(`DELETE FROM project WHERE created_by=$1 AND level<>'project'`, [A]);
  await itemsPool.query(`DELETE FROM project WHERE created_by=$1`, [A]);
}

try {
  await cleanup();
  const P1 = await mkProject("세션태스크 PG 1");
  const P2 = await mkProject("세션태스크 PG 2");

  // ── D1 프로젝트 세션의 첫 이름 → 태스크 1개·연결·진행 중·담당자=주인 ──
  {
    await bind(S(1), A, P1);
    const t = await st.ensureSessionTask({ sessionId: S(1), owner: A, name: "결제 백오프" });
    const rows = await tasksOf(P1);
    chk("D1 첫 이름으로 태스크 1개가 생기고 이 세션에 이어진다(진행 중·담당자=주인·created)",
      !!t && t.created === true && rows.length === 1 && rows[0].name === "결제 백오프" && rows[0].status === "in_progress"
        && rows[0].assignee === A && (await taskIdOf(S(1))) === rows[0].id && t.id === rows[0].id,
      JSON.stringify({ t, rows, taskId: await taskIdOf(S(1)) }));
  }

  // ── D2 같은 세션 두 번째 보장 → 같은 태스크, 새 행 0 ──
  {
    const before = (await tasksOf(P1)).length;
    const t = await st.ensureSessionTask({ sessionId: S(1), owner: A, name: "다른 이름" });
    const rows = await tasksOf(P1);
    chk("D2 두 번째 보장은 같은 태스크(created=false)·행 증가 0·이름 불변",
      !!t && t.created === false && rows.length === before && rows[0].name === "결제 백오프" && t.id === rows[0].id,
      JSON.stringify({ t, rows }));
  }

  // ── D3 프로젝트 없는 세션 → null, 태스크 0 (새로 도입한 연결 칸이 빈 경우) ──
  {
    await bind(S(3), A, null);
    const t = await st.ensureSessionTask({ sessionId: S(3), owner: A, name: "소속 없음" });
    const t2 = await st.ensureSessionTask({ sessionId: S(19), owner: A, name: "행조차 없음" });
    chk("D3 소속 없는 세션·실행 세션 행이 없는 세션은 태스크를 만들지 않는다", t === null && t2 === null && (await taskIdOf(S(3))) === null,
      JSON.stringify({ t, t2 }));
  }

  // ── D4 남의 세션 → null, 아무것도 안 바뀐다 ──
  {
    const before = (await tasksOf(P1)).length;
    const t = await st.ensureSessionTask({ sessionId: S(1), owner: B, name: "가로채기" });
    const seen = await st.sessionTaskOf(S(1), B);
    chk("D4 남의 세션으로는 만들지도 보지도 못한다", t === null && seen === null && (await tasksOf(P1)).length === before,
      JSON.stringify({ t, seen }));
  }

  // ── D5 동시 보장 2건 → 태스크 정확히 1개 ──
  {
    await bind(S(5), A, P2);
    const [x, y] = await Promise.all([
      st.ensureSessionTask({ sessionId: S(5), owner: A, name: "경합" }),
      st.ensureSessionTask({ sessionId: S(5), owner: A, name: "경합" }),
    ]);
    const rows = (await tasksOf(P2)).filter((r) => r.name === "경합");
    const tid = await taskIdOf(S(5));
    chk("D5 동시 두 요청이어도 남는 태스크는 하나이고 둘 다 그 태스크를 가리킨다",
      rows.length === 1 && tid === rows[0].id && x?.id === tid && y?.id === tid && [x, y].filter((r) => r?.created).length === 1,
      JSON.stringify({ x, y, rows, tid }));
  }

  // ── D6 다른 프로젝트의 태스크를 잇기 → 거부, 연결 불변 ──
  {
    await bind(S(6), A, P1);
    const foreign = await mkTask(P2, "남의 프로젝트 태스크");
    const r = await st.bindSessionTask({ sessionId: S(6), owner: A, taskId: foreign });
    const also = await st.taskForProjectSession(P1, foreign);
    chk("D6 다른 프로젝트의 태스크는 잇지도(null) 세션 열기 재료로 받지도(null) 않는다",
      r === null && also === null && (await taskIdOf(S(6))) === null && (await taskRow(foreign)).status === "todo",
      JSON.stringify({ r, also, tid: await taskIdOf(S(6)) }));
  }

  // ── D7 할 일(담당자 없음) / 완료(담당자 있음) 태스크 잇기 ──
  {
    await bind(S(7), A, P1);
    const todo = await mkTask(P1, "환불 버튼");
    const r = await st.bindSessionTask({ sessionId: S(7), owner: A, taskId: todo });
    const row = await taskRow(todo);
    chk("D7a 할 일 태스크를 이으면 진행 중·담당자=연 사람", !!r && (await taskIdOf(S(7))) === todo && row.status === "in_progress" && row.assignee === A,
      JSON.stringify({ r, row }));

    await bind(S(8), A, P1);
    const done = await mkTask(P1, "영수증 메일", { status: "done", assignee: B });
    const r2 = await st.bindSessionTask({ sessionId: S(8), owner: A, taskId: done });
    const row2 = await taskRow(done);
    chk("D7b 완료된 태스크를 이으면 다시 진행 중(completed_at 비움)·기존 담당자는 유지",
      !!r2 && row2.status === "in_progress" && row2.assignee === B && row2.completed_at === null, JSON.stringify({ r2, row2 }));
  }

  // ── D8 이은 뒤 이름짓기 보장 → 이은 태스크 그대로, 새 태스크 0 ──
  {
    const before = (await tasksOf(P1)).length;
    const t = await st.ensureSessionTask({ sessionId: S(7), owner: A, name: "세션이 지은 이름" });
    chk("D8 태스크에서 연 세션은 이름을 지어도 새 태스크를 만들지 않는다",
      !!t && t.created === false && t.name === "환불 버튼" && (await tasksOf(P1)).length === before, JSON.stringify({ t }));
  }

  // ── D9 완료로(커스텀 상태 키 있음) → done·완료시각·status_raw 비움 ──
  {
    await bind(S(9), A, P1);
    const custom = await mkTask(P1, "커스텀 상태", { status: "todo", status_raw: "review" });
    await st.bindSessionTask({ sessionId: S(9), owner: A, taskId: custom });
    await itemsPool.query(`UPDATE project SET status_raw='review' WHERE id=$1`, [custom]);   // 잇기가 비운 키를 다시 세운다(완료 경로만 본다)
    const r = await st.setSessionTaskStatus({ sessionId: S(9), owner: A, status: "done" });
    const row = await taskRow(custom);
    chk("D9 세션이 완료로 바꾸면 done·완료시각·커스텀 상태 키 비움", r?.status === "done" && row.status === "done" && !!row.completed_at && row.status_raw === null,
      JSON.stringify({ r, row }));
    const back = await st.setSessionTaskStatus({ sessionId: S(9), owner: A, status: "in_progress" });
    const row2 = await taskRow(custom);
    chk("D9b 후속 작업이면 다시 진행 중(완료시각 비움)", back?.status === "in_progress" && row2.status === "in_progress" && row2.completed_at === null,
      JSON.stringify({ back, row2 }));
  }

  // ── D10 세션이 다른 프로젝트로 옮겨지면 연결이 풀린다(태스크 상태는 그대로) ──
  {
    const tid = await taskIdOf(S(1));
    await bind(S(1), A, P2);
    const row = await taskRow(tid);
    chk("D10 프로젝트를 옮기면 task_id 가 비고, 옛 태스크 상태는 건드리지 않는다",
      (await taskIdOf(S(1))) === null && row.status === "in_progress", JSON.stringify({ now: await taskIdOf(S(1)), row }));
    const again = await st.ensureSessionTask({ sessionId: S(1), owner: A, name: "결제 백오프" });
    const inP2 = (await tasksOf(P2)).filter((r) => r.name === "결제 백오프");
    chk("D10b 옮긴 뒤 보장은 새 프로젝트에 새로 만든다", !!again && again.created && again.project_id === P2 && inP2.length === 1,
      JSON.stringify({ again, inP2 }));
  }

  // ── D11 태스크별 세션 — 최근 것 먼저, 휴지통 세션 제외 ──
  {
    const tid = await mkTask(P1, "여러 세션");
    await bind(S(11), A, P1); await st.bindSessionTask({ sessionId: S(11), owner: A, taskId: tid });
    await itemsPool.query(`UPDATE execution_session SET created_at = now() - interval '1 hour' WHERE id=$1`, [S(11)]);
    await bind(S(12), A, P1); await st.bindSessionTask({ sessionId: S(12), owner: A, taskId: tid });
    await bind(S(13), A, P1); await st.bindSessionTask({ sessionId: S(13), owner: A, taskId: tid });
    await itemsPool.query(`INSERT INTO org_session_state(id, owner, label, label_source) VALUES($1,$2,'두번째','agent')`, [S(12), A]);
    await itemsPool.query(`INSERT INTO org_session_trash(session_id, owner) VALUES($1,$2)`, [S(13), A]);
    const m = await st.sessionsOfTasks([tid]);
    const got = (m.get(tid) || []).map((x) => x.id);
    const lbl = (m.get(tid) || []).find((x) => x.id === S(12))?.label;
    chk("D11 태스크의 세션은 최근 것 먼저·휴지통 세션 제외·이름은 세션 미러에서",
      JSON.stringify(got) === JSON.stringify([S(12), S(11)]) && lbl === "두번째", JSON.stringify({ got, lbl }));
  }

  // ── D12 태스크 삭제 → 세션 연결만 풀린다 ──
  {
    const tid = await taskIdOf(S(7));
    await itemsPool.query(`DELETE FROM project WHERE id=$1`, [tid]);
    const exists = (await itemsPool.query(`SELECT 1 FROM execution_session WHERE id=$1`, [S(7)])).rowCount;
    chk("D12 태스크가 지워지면 세션은 남고 task_id 만 빈다", exists === 1 && (await taskIdOf(S(7))) === null && (await st.sessionTaskOf(S(7), A)) === null);
  }

  // ── D13 맡은 태스크 없는 세션의 상태 변경 → null, 아무것도 안 바뀐다 ──
  {
    const before = JSON.stringify(await tasksOf(P1));
    const r = await st.setSessionTaskStatus({ sessionId: S(3), owner: A, status: "done" });
    chk("D13 맡은 태스크가 없으면 상태 변경은 null·무변경", r === null && JSON.stringify(await tasksOf(P1)) === before, JSON.stringify({ r }));
  }

  // ── N1·N2 이름 승계 — 자동으로 만든 태스크만, 사람이 손댔으면 물러난다(#4418 — 판정은 출처 칸. 표는 session-naming.pg-test) ──
  {
    await bind(S(16), A, P1);
    const t = await st.ensureSessionTask({ sessionId: S(16), owner: A, name: "사이드바 검색창 제거" });
    const r1 = await st.renameSessionTaskForLabel({ sessionId: S(16), owner: A, name: "검색창 제거" });
    const row1 = await taskRow(t.id);
    chk("N1 세션이 더 나은 이름을 등록하면 태스크 이름이 한 번 따라간다", r1?.name === "검색창 제거" && (await tasksOf(P1)).some((x) => x.id === t.id && x.name === "검색창 제거"),
      JSON.stringify({ r1, row1 }));
    await ps.updateTask(t.id, { name: "사람이 고친 이름" }, { actor: A, source: "web" });
    const r2 = await st.renameSessionTaskForLabel({ sessionId: S(16), owner: A, name: "또 다른 이름" });
    chk("N2 사람이 태스크 이름을 고쳤으면 승계가 물러난다", r2 === null && (await tasksOf(P1)).some((x) => x.id === t.id && x.name === "사람이 고친 이름"), JSON.stringify({ r2 }));
  }

  // ── I1·I2 복원 이어받기 — 이정표(superseded_by)를 따라 옛 세션의 태스크를 물려받는다 ──
  {
    await bind(S(17), A, P1);
    const old = await st.ensureSessionTask({ sessionId: S(17), owner: A, name: "복원 전 세션" });
    await itemsPool.query(`INSERT INTO org_session_state(id, owner, label, label_source, superseded_by) VALUES($1,$2,'복원 전 세션','agent',$3)`, [S(17), A, S(18)]);
    await bind(S(18), A, P1);
    const before = (await tasksOf(P1)).length;
    const got = await st.ensureSessionTask({ sessionId: S(18), owner: A, name: "복원 전 세션" });
    chk("I1 복원으로 id 가 바뀐 세션은 옛 태스크를 이어받는다(새로 만들지 않는다)",
      got?.id === old.id && got?.created === false && (await tasksOf(P1)).length === before && (await taskIdOf(S(18))) === old.id,
      JSON.stringify({ old: old?.id, got, n: (await tasksOf(P1)).length, before }));

    // I2 — 옛 세션의 태스크가 **다른 프로젝트**면 물려받지 않는다(새로 만든다)
    await itemsPool.query(`UPDATE execution_session SET task_id=NULL WHERE id=$1`, [S(18)]);
    const foreign = await mkTask(P2, "남의 프로젝트 태스크(이어받기 금지)");
    await itemsPool.query(`UPDATE execution_session SET task_id=$2 WHERE id=$1`, [S(17), foreign]);
    const n2 = await st.ensureSessionTask({ sessionId: S(18), owner: A, name: "복원 전 세션" });
    chk("I2 옛 세션의 태스크가 다른 프로젝트면 이어받지 않고 새로 만든다", !!n2 && n2.created === true && n2.id !== foreign && n2.project_id === P1,
      JSON.stringify({ n2, foreign }));
  }

  // ── T1 휴지통에 든 태스크는 «맡은 태스크 없음» 이다 ──
  {
    await bind(S(10), A, P1);
    const t = await st.ensureSessionTask({ sessionId: S(10), owner: A, name: "곧 버릴 태스크" });
    await itemsPool.query(`UPDATE project SET trashed_at=now() WHERE id=$1`, [t.id]);
    chk("T1 태스크가 휴지통에 들어가면 그 세션은 «맡은 태스크 없음»", (await st.sessionTaskOf(S(10), A)) === null);
    await itemsPool.query(`UPDATE project SET trashed_at=NULL WHERE id=$1`, [t.id]);
  }

  // ── R1·R2 이름짓기(relabelSession) 배선 — 첫 이름이면 태스크가 결과에 실린다 · 걸쇠에 져도 실린다 ──
  {
    await bind(S(15), A, P1);
    await itemsPool.query(`INSERT INTO org_session_state(id, owner, label, label_source) VALUES($1,$2,$1,'id')`, [S(15), A]);
    const r1 = await relabelSession({ userId: A, scopes: ["memory"] }, S(15), "배선 확인", "agent");
    const tid = await taskIdOf(S(15));
    chk("R1 첫 이름(agent)이면 applied 이고 결과에 방금 만든 태스크(created)가 실린다",
      r1.applied === true && r1.task?.created === true && r1.task?.id === tid && tid != null && typeof r1.task_hint === "string",
      JSON.stringify({ r1, tid }));
    const r2 = await relabelSession({ userId: A, scopes: ["memory"] }, S(15), "두 번째 이름", "agent");
    chk("R2 걸쇠에 진 두 번째 이름(applied:false)에도 맡은 태스크가 실린다(created=false)",
      r2.applied === false && r2.task?.id === tid && r2.task?.created === false, JSON.stringify(r2));
  }

  // ── Q1~Q8 한 세션 · 여러 태스크(#4135) — 순서 목록 · 지금 하는 것 = 맨 앞의 안 끝난 것 ──
  {
    const orderOf = async (sid) => (await itemsPool.query(`SELECT task_id FROM execution_session_task WHERE session_id=$1 ORDER BY pos`, [sid])).rows.map((r) => r.task_id);
    const a = await mkTask(P1, "순서 A"), b = await mkTask(P1, "순서 B"), c = await mkTask(P1, "순서 C");
    await bind(S(20), A, P1);
    const l1 = await st.setSessionTaskOrder({ sessionId: S(20), owner: A, taskIds: [a, b, c] });
    const refB = ((await st.sessionsOfTasks([b])).get(b) || []).find((x) => x.id === S(20));
    chk("Q1 순서를 정하면 목록이 그 순서로 서고, 맨 앞(A)이 지금 하는 것·진행 중 · B 는 «3개 중 2번째»",
      JSON.stringify(await orderOf(S(20))) === JSON.stringify([a, b, c]) && (await taskIdOf(S(20))) === a
        && (await taskRow(a)).status === "in_progress" && (await taskRow(b)).status === "todo"
        && l1?.map((x) => x.id).join() === [a, b, c].join() && l1?.[0].current === true
        && refB?.order === 2 && refB?.count === 3 && refB?.current === false,
      JSON.stringify({ l1, refB, cur: await taskIdOf(S(20)) }));

    await st.setSessionTaskOrder({ sessionId: S(20), owner: A, taskIds: [b, a, c] });
    chk("Q2 B 를 1번으로 올리면 B 가 지금 하는 것(진행 중) · A 의 상태는 그대로",
      (await taskIdOf(S(20))) === b && (await taskRow(b)).status === "in_progress" && (await taskRow(a)).status === "in_progress",
      JSON.stringify({ cur: await taskIdOf(S(20)) }));

    const d = await st.setSessionTaskStatus({ sessionId: S(20), owner: A, status: "done" });
    chk("Q3 지금 것(B)을 끝내면 다음 안 끝난 것(A)으로 넘어가고 next 로 알린다",
      (await taskRow(b)).status === "done" && (await taskIdOf(S(20))) === a && d?.next?.id === a && d?.status === "done",
      JSON.stringify({ d, cur: await taskIdOf(S(20)) }));

    const foreign = await mkTask(P2, "남의 프로젝트(순서 금지)");
    const before = JSON.stringify(await orderOf(S(20)));
    const r4 = await st.setSessionTaskOrder({ sessionId: S(20), owner: A, taskIds: [a, foreign] });
    const r5 = await st.setSessionTaskOrder({ sessionId: S(20), owner: B, taskIds: [c] });
    chk("Q4·Q5 다른 프로젝트 태스크가 섞이거나 남의 세션이면 null · 목록 그대로",
      r4 === null && r5 === null && JSON.stringify(await orderOf(S(20))) === before && (await taskIdOf(S(20))) === a,
      JSON.stringify({ r4, r5, now: await orderOf(S(20)) }));

    const x = await mkTask(P1, "허브에서 붙인 것");
    await st.bindSessionTask({ sessionId: S(20), owner: A, taskId: x });
    chk("Q6 목록이 있는 세션에 태스크를 잇면(허브 «태스크에 붙이기») 그 태스크가 맨 앞으로",
      (await orderOf(S(20)))[0] === x && (await taskIdOf(S(20))) === x && (await orderOf(S(20))).length === 4,
      JSON.stringify({ now: await orderOf(S(20)) }));

    const e = await st.setSessionTaskOrder({ sessionId: S(20), owner: A, taskIds: [] });
    chk("Q7 빈 목록 = 이 세션에서 다 뺀다(task_id 도 빈다)",
      Array.isArray(e) && e.length === 0 && (await orderOf(S(20))).length === 0 && (await taskIdOf(S(20))) === null,
      JSON.stringify({ e, cur: await taskIdOf(S(20)) }));

    await st.setSessionTaskOrder({ sessionId: S(20), owner: A, taskIds: [a, c] });
    await bind(S(20), A, P2);
    chk("Q8 세션이 다른 프로젝트로 옮겨지면 순서 목록도 풀린다",
      (await orderOf(S(20))).length === 0 && (await taskIdOf(S(20))) === null, JSON.stringify({ now: await orderOf(S(20)) }));

    chk("Q9 순수 — mergeTaskOrder(목록 밖 task_id 는 맨 앞 · 중복 제거) · nextTaskInOrder · tasksKickoffPrompt(1번 본문 + 덧붙인 말)",
      st.mergeTaskOrder(9, [3, 4, 3]).join() === "9,3,4" && st.mergeTaskOrder(4, [3, 4]).join() === "3,4" && st.mergeTaskOrder(null, []).length === 0
        && st.nextTaskInOrder([{ id: 1, done: true }, { id: 2, done: false }]) === 2 && st.nextTaskInOrder([{ id: 1, done: true }]) === null
        && /태스크 2개를 \*\*순서대로\*\*/.test(st.tasksKickoffPrompt([{ id: 1, name: "가", description: "본문가" }, { id: 2, name: "나" }], "더할 말"))
        && /본문가/.test(st.tasksKickoffPrompt([{ id: 1, name: "가", description: "본문가" }, { id: 2, name: "나" }]))
        && /## 덧붙인 말\n\n더할 말$/.test(st.tasksKickoffPrompt([{ id: 1, name: "가" }, { id: 2, name: "나" }], "더할 말"))
        && st.tasksKickoffPrompt([{ id: 1, name: "가" }]) === st.taskKickoffPrompt({ id: 1, name: "가" }));
  }

  // ── G1~G8c #6006 복원이 끝나는 순간 옛 태스크를 잇는다(inheritSessionTask) — 이름짓기·session_task 를 기다리지 않는다 ──
  {
    const B = "__sesstask_pg_b__";
    const supersede = (oldId, newId, owner = A) => itemsPool.query(
      `INSERT INTO org_session_state(id, owner, label, label_source, superseded_by) VALUES($1,$2,'복원 전','agent',$3)`, [oldId, owner, newId]);
    const allTasks = async () => (await itemsPool.query(`SELECT count(*)::int AS n FROM project WHERE created_by=$1 AND level='task'`, [A])).rows[0].n;

    // G1 — 같은 프로젝트의 옛 태스크(완료 상태)를 잇는다 · 태스크 수·상태 그대로
    const done = await mkTask(P1, "끝난 일(복원 전)", { status: "done" });
    await bind(S(21), A, P1);
    await itemsPool.query(`UPDATE execution_session SET task_id=$2 WHERE id=$1`, [S(21), done]);
    await supersede(S(21), S(22));
    await bind(S(22), A, P1);
    const n0 = await allTasks();
    const g1 = await st.inheritSessionTask(S(22), A);
    chk("G1 복원한 새 id 가 옛 세션의 태스크를 바로 잇는다(새 태스크 0 · 완료 상태 그대로)",
      g1 === done && (await taskIdOf(S(22))) === done && (await allTasks()) === n0 && (await taskRow(done)).status === "done",
      JSON.stringify({ g1, done, cur: await taskIdOf(S(22)), n0, n: await allTasks(), row: await taskRow(done) }));

    // G2 — 옛 세션이 태스크가 없었다
    await bind(S(23), A, P1);
    await supersede(S(23), S(24));
    await bind(S(24), A, P1);
    const n2 = await allTasks();
    const g2 = await st.inheritSessionTask(S(24), A);
    chk("G2 옛 세션에 태스크가 없었으면 아무것도 잇지도 만들지도 않는다",
      g2 === null && (await taskIdOf(S(24))) === null && (await allTasks()) === n2, JSON.stringify({ g2, cur: await taskIdOf(S(24)) }));

    // G3 — 새 세션이 이미 맡은 태스크는 덮지 않는다
    const mine = await mkTask(P1, "새 세션이 이미 맡은 일");
    await itemsPool.query(`UPDATE execution_session SET task_id=$2 WHERE id=$1`, [S(24), mine]);
    await itemsPool.query(`UPDATE execution_session SET task_id=$2 WHERE id=$1`, [S(23), done]);
    const g3 = await st.inheritSessionTask(S(24), A);
    chk("G3 새 세션이 이미 맡은 태스크가 있으면 덮지 않는다", g3 === null && (await taskIdOf(S(24))) === mine,
      JSON.stringify({ g3, cur: await taskIdOf(S(24)) }));

    // G4 — 옛 태스크가 다른 프로젝트 것
    const foreign = await mkTask(P2, "남의 프로젝트 일");
    await bind(S(25), A, P1);
    await itemsPool.query(`UPDATE execution_session SET task_id=$2 WHERE id=$1`, [S(25), foreign]);
    await supersede(S(25), S(26));
    await bind(S(26), A, P1);
    const g4 = await st.inheritSessionTask(S(26), A);
    chk("G4 옛 태스크가 다른 프로젝트 것이면 잇지 않는다", g4 === null && (await taskIdOf(S(26))) === null,
      JSON.stringify({ g4, cur: await taskIdOf(S(26)) }));

    // G5 — 새 세션이 프로젝트에 안 붙어 있다(소속 행 없음)
    await bind(S(27), A, P1);
    await itemsPool.query(`UPDATE execution_session SET task_id=$2 WHERE id=$1`, [S(27), done]);
    await supersede(S(27), S(28));
    const g5 = await st.inheritSessionTask(S(28), A);
    chk("G5 새 세션이 프로젝트에 안 붙어 있으면 잇지 않는다", g5 === null && (await taskIdOf(S(28))) === null,
      JSON.stringify({ g5, cur: await taskIdOf(S(28)) }));

    // G6 — 이정표가 없다(복원이 아닌 새 세션)
    await bind(S(29), A, P1);
    const g6 = await st.inheritSessionTask(S(29), A);
    chk("G6 이정표가 없으면(복원 아님) 잇지 않는다", g6 === null && (await taskIdOf(S(29))) === null,
      JSON.stringify({ g6, cur: await taskIdOf(S(29)) }));

    // G7 — 옛 태스크가 휴지통에 있다(S(21)→S(22) 를 풀고 S(22) 에 다시 잇기 시도)
    await itemsPool.query(`UPDATE execution_session SET task_id=NULL WHERE id=$1`, [S(22)]);
    await itemsPool.query(`UPDATE project SET trashed_at=now() WHERE id=$1`, [done]);
    const g7 = await st.inheritSessionTask(S(22), A);
    chk("G7 옛 태스크가 휴지통에 있으면 잇지 않는다", g7 === null && (await taskIdOf(S(22))) === null,
      JSON.stringify({ g7, cur: await taskIdOf(S(22)) }));
    await itemsPool.query(`UPDATE project SET trashed_at=NULL WHERE id=$1`, [done]);

    // G8 — 이정표 행의 주인이 다른 사람(같은 새 id 를 가리켜도 남의 세션 것은 안 물려받는다)
    await itemsPool.query(`DELETE FROM org_session_state WHERE id=$1`, [S(21)]);
    await supersede(S(21), S(22), B);
    const g8 = await st.inheritSessionTask(S(22), A);
    chk("G8 이정표 행 주인이 다른 사람이면 잇지 않는다", g8 === null && (await taskIdOf(S(22))) === null,
      JSON.stringify({ g8, cur: await taskIdOf(S(22)) }));

    // G8b — 이정표는 내 것인데 옛 **실행 세션** 행의 주인이 다른 사람(격리 리뷰: G8 은 이정표 주인만 바꿨다)
    await itemsPool.query(`DELETE FROM org_session_state WHERE id=$1`, [S(21)]);
    await supersede(S(21), S(22));
    await itemsPool.query(`UPDATE execution_session SET owner=$2 WHERE id=$1`, [S(21), B]);
    const g8b = await st.inheritSessionTask(S(22), A);
    chk("G8b 옛 실행 세션 행의 주인이 다른 사람이면 잇지 않는다", g8b === null && (await taskIdOf(S(22))) === null,
      JSON.stringify({ g8b, cur: await taskIdOf(S(22)) }));
    await itemsPool.query(`UPDATE execution_session SET owner=$2 WHERE id=$1`, [S(21), A]);
    const g8c = await st.inheritSessionTask(S(22), A);
    chk("G8c 같은 꾸밈에서 주인을 되돌리면 잇는다(G8b 가 다른 까닭으로 null 이 아님을 보인다)", g8c === done && (await taskIdOf(S(22))) === done,
      JSON.stringify({ g8c, done, cur: await taskIdOf(S(22)) }));
  }
} catch (e) {
  bad("예외", e?.stack || String(e));
} finally {
  await cleanup().catch(() => {});
  await itemsPool.end().catch(() => {});
}

console.log(`\n${pass} passed · ${fail} failed`);
process.exit(fail ? 1 : 0);
