// #6549 상태 값 통일 — 옛 값 active 의 부팅 이주 · 쓰는 길 · 읽는 필터. 실제 Postgres 필요(CI pg 잡이 자동 수집).
//    node node_modules/typescript-native/bin/tsc -p tsconfig.json && ITEMS_DATABASE_URL=postgres://postgres:test@localhost:5432/lively_test node src/v6/project-status-migrate.pg-test.mjs
//
//  이주는 project 표 **전체**를 훑는다 — 다른 시험의 행을 건드리지 않게 전용 데이터베이스를 만든다(project-gc.pg-test 와 같은 까닭).
//  이주는 스키마 부팅(initV6ProjectCore)이 돈다. 시험도 그 함수를 그대로 다시 불러 «부팅 한 번» 을 재현한다.
//
//  사양 · 엣지 표:
//   M1 라이블리 행(external_id 없음) 프로젝트 active            → in_progress · status_category(started) 그대로
//   M2 라이블리 행 태스크 active                                → in_progress
//   M3 ClickUp 미러 행 active · 카테고리 unstarted(원문 to do)  → todo  — 미러 행은 status_raw · status_category 가 정본이고
//      status 는 그 투영이다. 커넥터가 쓰는 투영(nativeStatusOf)과 같게 옮긴다. status_raw · status_category 는 그대로.
//   M4 미러 행 active · started → in_progress / done · canceled → done / backlog → todo
//   M5 active 가 아닌 행(todo · in_progress · done)은 그대로
//   M6 이주는 바깥으로 밀지 않는다 — external_outbox 0건 · 감사(org_content_audit) 0건 · updated_at 그대로
//   M7 두 번째 부팅은 아무것도 바꾸지 않는다(멱등) · 남은 active 0건
//   W1 프로젝트를 만들면(createProject) in_progress 로 저장된다(종전 active)
//   W2 project_set_status_v6 에 active 를 주면 in_progress 로 저장된다
//   W3 task_set_status_v6 에 active 를 주면 in_progress, todo 를 주면 todo(할 일로 되돌리기)
//   W4 updateTask(status:active) → in_progress
//   W5 보드 칸 앵커(getOrCreateBoardAnchor)도 in_progress 로 만든다
//   R1 목록 필터 in_progress 는 아직 안 옮겨진 active 행(롤링 배포 중 옛 판이 쓴 행)도 잡는다 · active 필터도 같은 집합
//   R2 목록 필터 todo 는 active 행을 잡지 않는다
import pg from "pg";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
const DB = "lively_pgt_project_status";
const u = new URL(BASE); u.pathname = "/" + DB;
const su = new pg.Client({ connectionString: BASE }); await su.connect();
await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
await su.query(`CREATE DATABASE ${DB}`);
{ const c = new pg.Client({ connectionString: u.toString() }); await c.connect(); await c.query("CREATE EXTENSION IF NOT EXISTS vector"); await c.end(); }
process.env.ITEMS_DATABASE_URL = u.toString();   // 아래 dist 모듈의 풀이 전용 DB 를 보게 — import 전에 바꾼다

const DIST = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
await (await import(`${DIST}/boot/schemas.js`)).initAllSchemas({ quiet: true });
const { itemsPool } = await import(`${DIST}/db/client.js`);
const { initV6ProjectCore } = await import(`${DIST}/v6/schema/project.js`);
const ps = await import(`${DIST}/v6/project-store.js`);
const { projectV6Capabilities } = await import(`${DIST}/capabilities/projects-v6.js`);

let pass = 0, fail = 0;
const chk = (n, c, why = "") => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${why}`); } };
const J = (x) => JSON.stringify(x);
const A = "__status_pg__";
const OLD = "2026-01-02T03:04:05.000Z";
let ext = 0;

const ins = async (o) => (await itemsPool.query(
  `INSERT INTO project(level, parent_id, name, status, status_category, status_raw, external_system, external_instance, external_id, created_by, updated_at)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::timestamptz) RETURNING id`,
  [o.level ?? "project", o.parent ?? null, o.name, o.status, o.cat, o.raw ?? null,
    o.mirror ? "clickup" : null, o.mirror ? "pgt" : null, o.mirror ? `ext-${++ext}` : null, o.mirror ? "connector:clickup" : A, OLD])).rows[0].id;
const rowOf = async (id) => (await itemsPool.query(
  `SELECT id, status, status_category, status_raw, updated_at FROM project WHERE id=$1`, [id])).rows[0];
const rowsOf = async (ids) => Promise.all(ids.map(rowOf));
const outboxN = async (ids) => Number((await itemsPool.query(`SELECT count(*)::int AS n FROM external_outbox WHERE entity_id = ANY($1::int[])`, [ids])).rows[0].n);
const auditN = async (ids) => Number((await itemsPool.query(
  `SELECT count(*)::int AS n FROM org_content_audit WHERE entity='project' AND entity_key = ANY($1::text[])`, [ids.map(String)])).rows[0].n);

try {
  // ── 이주 전 상태 심기 ──
  const nP = await ins({ name: "라이블리 프로젝트", status: "active", cat: "started" });
  const nT = await ins({ level: "task", parent: nP, name: "라이블리 태스크", status: "active", cat: "started" });
  const mP = await ins({ name: "미러 프로젝트", status: "active", cat: "started", raw: "in-progress", mirror: true });
  const mTodo = await ins({ level: "task", parent: mP, name: "미러 할 일", status: "active", cat: "unstarted", raw: "to-do", mirror: true });
  const mDone = await ins({ level: "task", parent: mP, name: "미러 완료", status: "active", cat: "done", raw: "complete", mirror: true });
  const mCancel = await ins({ level: "task", parent: mP, name: "미러 취소", status: "active", cat: "canceled", raw: "cancelled", mirror: true });
  const mBacklog = await ins({ level: "task", parent: mP, name: "미러 백로그", status: "active", cat: "backlog", raw: "backlog", mirror: true });
  const kTodo = await ins({ name: "그대로 할 일", status: "todo", cat: "unstarted" });
  const kProg = await ins({ name: "그대로 진행 중", status: "in_progress", cat: "started" });
  const kDone = await ins({ name: "그대로 완료", status: "done", cat: "done" });
  const kMirror = await ins({ level: "task", parent: mP, name: "그대로 미러", status: "todo", cat: "unstarted", raw: "to-do", mirror: true });
  const all = [nP, nT, mP, mTodo, mDone, mCancel, mBacklog, kTodo, kProg, kDone, kMirror];
  const before = await rowsOf(all);
  const outbox0 = await outboxN(all), audit0 = await auditN(all);

  await initV6ProjectCore(itemsPool);   // 부팅 한 번

  const r = Object.fromEntries((await rowsOf(all)).map((x) => [x.id, x]));
  chk("M1 라이블리 프로젝트 active → in_progress · 카테고리 started 그대로",
    r[nP].status === "in_progress" && r[nP].status_category === "started", J(r[nP]));
  chk("M2 라이블리 태스크 active → in_progress", r[nT].status === "in_progress", J(r[nT]));
  chk("M3 미러 행 active · unstarted → todo · status_raw · 카테고리 그대로",
    r[mTodo].status === "todo" && r[mTodo].status_raw === "to-do" && r[mTodo].status_category === "unstarted", J(r[mTodo]));
  chk("M4 미러 행 started → in_progress · done → done · canceled → done · backlog → todo",
    r[mP].status === "in_progress" && r[mDone].status === "done" && r[mCancel].status === "done" && r[mBacklog].status === "todo"
      && r[mP].status_raw === "in-progress" && r[mCancel].status_category === "canceled",
    J([r[mP], r[mDone], r[mCancel], r[mBacklog]]));
  chk("M5 active 가 아닌 행은 그대로",
    r[kTodo].status === "todo" && r[kProg].status === "in_progress" && r[kDone].status === "done" && r[kMirror].status === "todo",
    J([r[kTodo], r[kProg], r[kDone], r[kMirror]]));
  const updAt = (x) => new Date(x.updated_at).toISOString();
  chk("M6 바깥으로 밀지 않는다 — outbox 0건 · 감사 0건 · updated_at 그대로",
    (await outboxN(all)) === outbox0 && (await auditN(all)) === audit0 && all.every((id) => updAt(r[id]) === OLD),
    J({ outbox: [outbox0, await outboxN(all)], audit: [audit0, await auditN(all)], upd: all.map((id) => updAt(r[id])) }));

  const once = await rowsOf(all);
  await initV6ProjectCore(itemsPool);   // 두 번째 부팅
  const twice = await rowsOf(all);
  const left = Number((await itemsPool.query(`SELECT count(*)::int AS n FROM project WHERE status='active'`)).rows[0].n);
  chk("M7 두 번째 부팅은 아무것도 바꾸지 않는다 · 남은 active 0건", J(once) === J(twice) && left === 0, J({ left, before: before.map((x) => x.status) }));

  // ── 쓰는 길 ──
  const ctx = { actor: A, source: "web" };
  const made = await ps.createProject({ name: "새 프로젝트 W1", dedupe: false }, ctx);
  chk("W1 createProject → in_progress · started", made.status === "in_progress" && made.status_category === "started", J({ status: made.status, cat: made.status_category }));

  const human = { userId: A, email: "", scopes: [], projects: ["*"] };
  const capCtx = { actor: A, source: "mcp", viewer: null };
  const cap = (name) => projectV6Capabilities.find((c) => c.name === name);
  const w2 = await ins({ name: "W2", status: "todo", cat: "unstarted" });
  await cap("project_set_status_v6").handler({ id: w2, status: "active", status_raw: null }, human, capCtx);
  const w2r = await rowOf(w2);
  chk("W2 project_set_status_v6(active) → in_progress 로 저장", w2r.status === "in_progress" && w2r.status_category === "started", J(w2r));

  const w3 = await ins({ level: "task", parent: w2, name: "W3", status: "done", cat: "done" });
  await cap("task_set_status_v6").handler({ id: w3, status: "active" }, human, capCtx);
  const w3a = await rowOf(w3);
  await cap("task_set_status_v6").handler({ id: w3, status: "todo" }, human, capCtx);
  const w3b = await rowOf(w3);
  chk("W3 task_set_status_v6 — active 는 in_progress · todo 로 되돌릴 수 있다",
    w3a.status === "in_progress" && w3b.status === "todo" && w3b.status_category === "unstarted", J([w3a, w3b]));

  const w4 = await ins({ level: "task", parent: w2, name: "W4", status: "todo", cat: "unstarted" });
  await ps.updateTask(w4, { status: "active" }, ctx);
  const w4r = await rowOf(w4);
  chk("W4 updateTask(active) → in_progress", w4r.status === "in_progress" && w4r.status_category === "started", J(w4r));

  const anchor = await ps.getOrCreateBoardAnchor();
  const ar = await rowOf(anchor);
  chk("W5 보드 칸 앵커도 in_progress", ar.status === "in_progress", J(ar));

  // ── 읽는 필터 ──
  const legacy = await ins({ name: "R 옛 판이 쓴 active", status: "active", cat: "started" });   // 롤링 배포 중 옛 판이 쓴 행
  const ids = (rows) => new Set(rows.map((x) => Number(x.id)));
  const prog = ids(await ps.listProjects({ status: "in_progress" }));
  const act = ids(await ps.listProjects({ status: "active" }));
  const todo = ids(await ps.listProjects({ status: "todo" }));
  chk("R1 in_progress 필터는 옛 active 행 · in_progress 행을 함께 잡고 active 필터도 같은 집합",
    prog.has(legacy) && prog.has(kProg) && prog.has(nP) && !prog.has(kTodo) && !prog.has(kDone)
      && act.size === prog.size && [...prog].every((x) => act.has(x)),
    J({ prog: [...prog], act: [...act] }));
  chk("R2 todo 필터는 active 행을 잡지 않는다", todo.has(kTodo) && !todo.has(legacy) && !todo.has(nP), J([...todo]));
} catch (e) {
  fail++; console.error("FAIL 예외 —", e);
} finally {
  await itemsPool.end().catch(() => {});
  await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => {});
  await su.end();
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
