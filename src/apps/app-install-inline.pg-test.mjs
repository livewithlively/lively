// 앱 설치 끝단(#4224) PG 통합 테스트 — **실제 Postgres 필요**(기본 npm test 체인 밖, CI services:postgres 스텝).
//    npm run build && ITEMS_DATABASE_URL=postgres://postgres:test@localhost:5432/lively_test node src/apps/app-install-inline.pg-test.mjs
//
// 설치 능력(org_app_install) 핸들러를 inline 소스로 부르고 store_* 로 읽고 쓴다 — 목이 아니라 initAllSchemas 를 적용한
//  **새 DB** 위에서(주어진 DSN 의 서버에 전용 DB 를 만들고 끝나면 지운다). 단일 테넌트(스키마 app)·DDL 전용 자격 없음 =
//  자가호스팅 모양이라, 앱 DDL 이 itemsPool(풀이 소유자) 분기로 돈다 — 워크스페이스별 스키마·role 분리는
//  store-schema.pg-test.mjs 가 따로 본다(그쪽은 전용 DDL 연결 분기만 탄다).
//
//  E1 inline 첫 설치(하이픈 id) → 물리 테이블 · store 쓰기 · 화면 HTML · 출처엔 모양만
//  E2 갱신 — 칸 추가 · 빠진 테이블(데이터 있음) 보관 · 선언 밖 테이블 store 거부 · 설치한 사람에게 알림
//  E3 빠진 빈 테이블은 삭제(알림 없음) · E4 타입 불일치는 바꾸지 않고 알림 · E5 퓨즈 409 + 알림 + 무변경
//  E6 연속 하이픈 id + 테이블은 400 · E7 제거하면 하이픈 id 앱 테이블도 사라진다
//  E8 앱이 까는 AI 예약 — 새 예약은 기본 에이전트가 맡고, 다시 설치해도 정해 둔 담당과 담당 없이 돌던 예약은 그대로다
import "../../scripts/test-apps-root.mjs";   // #4778 앱 폴더 자리를 임시 폴더로 — 앱을 만들고 지우는 시험이 실제 ~/apps 를 옮기지 않게
import pg from "pg";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
const DB = "lively_pgt_app_install_4224";
const dsnFor = (db) => { const u = new URL(BASE); u.pathname = "/" + db; return u.toString(); };
const su = new pg.Client({ connectionString: BASE }); await su.connect();
await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
await su.query(`CREATE DATABASE ${DB}`);
const dbc = new pg.Client({ connectionString: dsnFor(DB) }); await dbc.connect();
await dbc.query("CREATE EXTENSION IF NOT EXISTS vector").catch(() => { /* pgvector 없는 로컬 PG — 렉시컬 폴백 */ });
process.env.ITEMS_DATABASE_URL = dsnFor(DB);
delete process.env.LIVELY_APP_DDL_DATABASE_URL;
delete process.env.LIVELY_OWNER_DATABASE_URL;
delete process.env.LIVELY_APP_DB_ROLE;
delete process.env.LIVELY_APP_TABLE_FUSE;
const D = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
const { initAllSchemas } = await import(`${D}/boot/schemas.js`);
await initAllSchemas({ quiet: true });
const { appCapabilities } = await import(`${D}/capabilities/apps.js`);
const { appStoreCapabilities } = await import(`${D}/capabilities/app-store.js`);
const { itemsPool } = await import(`${D}/db/client.js`);
const cap = (n) => [...appCapabilities, ...appStoreCapabilities].find((c) => c.name === n);
const admin = { userId: "pgt-installer", email: "pgt@x", scopes: ["admin"] };
const ctx = { source: "mcp" };
let pass = 0, fail = 0;
const chk = (n, c, why = "") => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${why}`); } };
const manifest = (tables, extra = {}) => JSON.stringify({ id: "probe-app", title: "시험 앱", version: "0.1.0",
  permissions: { tools: ["store_insert", "store_query"] }, data: { tables }, ui: { pages: [{ key: "main", title: "시험", entry: "ui/index.html" }] }, ...extra });
const files = (tables) => [{ path: "lively-app.json", content: manifest(tables) }, { path: "ui/index.html", content: "<!doctype html><p>시험</p>" }];
const install = (tables) => cap("org_app_install").handler({ source: { kind: "inline", files: files(tables) } }, admin, ctx);
const appUser = { userId: "pgt-installer", appId: "probe-app" };
const notes = (extra = []) => ({ name: "notes", columns: [{ name: "body", type: "text" }, ...extra] });
const logs = { name: "logs", columns: [{ name: "line", type: "text" }] };
const tags = { name: "tags", columns: [{ name: "label", type: "text" }] };
const notifs = async () => (await itemsPool.query(`SELECT app_id, title, body FROM org_app_notification WHERE member_id='pgt-installer' ORDER BY created_at`)).rows;
try {
  // 1) 첫 설치 — 하이픈 id · inline
  const r1 = await install([notes(), logs]);
  chk("E1 inline 첫 설치 — created=true · 테이블 둘 생성 · 출처는 모양만", r1.created === true && r1.tables.created.join() === "notes,logs"
    && r1.app.source.kind === "inline" && r1.app.source.files === 2 && !("content" in r1.app.source), JSON.stringify({ t: r1.tables, s: r1.app.source }));
  const phys = (await itemsPool.query(`SELECT tablename FROM pg_tables WHERE schemaname='app' ORDER BY 1`)).rows.map((r) => r.tablename);
  chk("E1b 하이픈 id 의 물리 테이블(probe_app__*)", phys.includes("probe_app__notes") && phys.includes("probe_app__logs"), JSON.stringify(phys));
  await cap("store_insert").handler({ table: "logs", row: { line: "남길 기록" } }, appUser, ctx);
  await cap("store_insert").handler({ table: "notes", row: { body: "메모" } }, appUser, ctx);
  chk("E1c 앱 principal 로 store_insert/query(하이픈 id)", (await cap("store_query").handler({ table: "logs" }, appUser, ctx)).rows[0]?.line === "남길 기록");
  const ui = await cap("org_app_ui").handler({ app_id: "probe-app" }, admin, ctx);
  chk("E1d 화면 HTML 이 inline 에서 온 그대로", ui.html === "<!doctype html><p>시험</p>");

  // 2) 갱신 — notes 에 칸 추가, logs 빠짐(데이터 있음), tags 새로
  const r2 = await install([notes([{ name: "done", type: "bool" }]), tags]);
  chk("E2 같은 id 재설치 = 갱신(created=false)", r2.created === false);
  chk("E2b 늘어난 칸 ADD COLUMN(notes.done) · 새 테이블 tags", r2.tables.added_columns.map((c) => `${c.table}.${c.column}`).join() === "notes.done" && r2.tables.created.join() === "tags", JSON.stringify(r2.tables));
  chk("E2c 빠진 logs(1행)는 보관", r2.tables.archived.length === 1 && r2.tables.archived[0].table === "logs" && r2.tables.archived[0].rows === 1 && /^app_archive\.probe_app__logs__\d{14}$/.test(r2.tables.archived[0].archived_as), JSON.stringify(r2.tables.archived));
  const kept = (await cap("store_query").handler({ table: "notes" }, appUser, ctx)).rows;
  chk("E2d 기존 행 보존 + 새 칸에 쓴다", kept[0]?.body === "메모" && kept[0]?.done === null
    && (await cap("store_insert").handler({ table: "notes", row: { body: "둘", done: true } }, appUser, ctx)).id != null, JSON.stringify(kept));
  let gone = null; try { await cap("store_query").handler({ table: "logs" }, appUser, ctx); } catch (e) { gone = e; }
  chk("E2e 매니페스트에서 빠진 테이블은 store 가 거부(선언 밖)", gone && gone.status === 404, String(gone?.message));
  const n2 = await notifs();
  chk("E2f 보관 알림이 설치한 사람에게 간다", n2.length === 1 && n2[0].app_id === "probe-app" && /보관/.test(n2[0].title) && /logs/.test(n2[0].body ?? ""), JSON.stringify(n2));

  // 3) tags 가 빠짐(비어 있음) → 삭제 · 알림 없음
  const r3 = await install([notes([{ name: "done", type: "bool" }])]);
  chk("E3 빈 테이블(tags)은 지운다 · 알림은 늘지 않는다", r3.tables.dropped.join() === "tags" && r3.tables.archived.length === 0 && (await notifs()).length === 1, JSON.stringify(r3.tables));

  // 4) 타입 변경 선언 → 안 바꾸고 알림(응답)
  const r4 = await install([{ name: "notes", columns: [{ name: "body", type: "int" }, { name: "done", type: "bool" }] }]);
  chk("E4 타입이 다르면 바꾸지 않고 type_mismatches 로 알린다", r4.tables.type_mismatches.length === 1 && r4.tables.type_mismatches[0].column === "body", JSON.stringify(r4.tables));

  // 5) 퓨즈 — 상한을 지금 수에 맞춰 두고 새 테이블 하나를 더하면 409 + 알림, 아무것도 안 바뀐다
  const now = Number((await itemsPool.query(`SELECT count(*)::int n FROM pg_tables WHERE schemaname IN ('app','app_archive')`)).rows[0].n);
  process.env.LIVELY_APP_TABLE_FUSE = String(now);
  let fuseErr = null; try { await install([notes([{ name: "done", type: "bool" }]), { name: "extra", columns: [{ name: "x", type: "text" }] }]); } catch (e) { fuseErr = e; }
  chk("E5 퓨즈를 넘기는 설치는 409", fuseErr && fuseErr.status === 409 && /상한/.test(fuseErr.message), String(fuseErr?.message));
  chk("E5b 거절한 설치는 테이블을 만들지 않았다", (await itemsPool.query(`SELECT to_regclass('app.probe_app__extra') r`)).rows[0].r === null);
  const n5 = await notifs();
  chk("E5c 거절 알림", n5.length === 2 && /거절/.test(n5[1].title), JSON.stringify(n5));
  delete process.env.LIVELY_APP_TABLE_FUSE;

  // 6) 이름 검사는 400 으로(503 에 뭉개지지 않게)
  const bad = JSON.parse(manifest([notes()])); bad.id = "probe--app";
  let e6 = null; try { await cap("org_app_install").handler({ source: { kind: "inline", files: [{ path: "lively-app.json", content: JSON.stringify(bad) }, { path: "ui/index.html", content: "x" }] } }, admin, ctx); } catch (e) { e6 = e; }
  chk("E6 연속 하이픈 id + 테이블은 400", e6 && e6.status === 400 && /데이터 테이블을 가질 수 없습니다/.test(e6.message), String(e6?.message));

  // 7) 제거 — 하이픈 id 앱의 테이블도 지운다
  await cap("org_app_remove").handler({ app_id: "probe-app" }, admin, ctx);
  chk("E7 제거하면 하이픈 id 앱 테이블도 사라진다", (await itemsPool.query(`SELECT to_regclass('app.probe_app__notes') r`)).rows[0].r === null);

  // 8) 앱이 까는 AI 예약의 담당(#6933)
  const { connectDefaultAgent } = await import(`${D}/agent-runtime/live.js`), { setAgentRecordEnabled } = await import(`${D}/v6/record/enabled.js`);
  let liv = "liv"; connectDefaultAgent(async () => liv);
  const withJobs = (prompt, ...keys) => cap("org_app_install").handler({ source: { kind: "inline", files: [{ path: "lively-app.json", content: JSON.stringify({ id: "job-app", title: "예약 앱", version: "0.1.0",
    ui: { pages: [{ key: "main", title: "시험", entry: "ui/index.html" }] }, jobs: keys.map((key) => ({ key, schedule: "0 9 * * *", run: { kind: "headless", prompt } })) }) }, { path: "ui/index.html", content: "x" }] } }, admin, ctx);
  const jobs = async () => Object.fromEntries((await itemsPool.query(`SELECT id, action, params->>'agent_key' AS who, params->>'prompt' AS prompt FROM org_cron WHERE id LIKE 'app:job-app:%'`)).rows.map((r) => [r.id.split(":")[2], [r.action, r.who, r.prompt]]));
  await withJobs("첫 판", "daily", "weekly");
  const j1 = await jobs();
  chk("E8 새 AI 예약은 기본 에이전트가 맡는다", ["daily", "weekly"].every((k) => JSON.stringify(j1[k]) === JSON.stringify(["agent_headless", "liv", "첫 판"])), JSON.stringify(j1));
  const labels = (await itemsPool.query(`SELECT label FROM org_cron WHERE id LIKE 'app:job-app:%' ORDER BY id`)).rows.map((r) => r.label);
  chk("E8 예약 목록에서 어느 앱의 작업인지 알 수 있다", labels.join() === "예약 앱 · daily,예약 앱 · weekly", labels.join());
  await itemsPool.query(`UPDATE org_cron SET params = jsonb_set(params, '{agent_key}', '"editor"') WHERE id = 'app:job-app:daily'`);   // 담당을 다른 에이전트로 넘겼다
  await itemsPool.query(`UPDATE org_cron SET params = params - 'agent_key' WHERE id = 'app:job-app:weekly'`);                         // 종전 판이 담당 없이 깐 예약
  liv = "other"; await withJobs("둘째 판", "daily", "weekly", "extra");
  const j2 = await jobs();
  chk("E8 다시 설치해도 정해 둔 담당은 그대로고, 담당 없이 돌던 예약에는 정하지 않는다", j2.daily?.[1] === "editor" && j2.weekly?.[1] === null && j2.extra?.[1] === "other" && Object.values(j2).every((x) => x[2] === "둘째 판"), JSON.stringify(j2));
  await cap("org_app_remove").handler({ app_id: "job-app" }, admin, ctx);
  await setAgentRecordEnabled(false, "pgt", "pgt"); await withJobs("셋째 판", "daily");
  const j3 = await jobs();
  chk("E8 에이전트 앱을 끈 웍스에서는 담당 없이 깔린다", j3.daily?.[0] === "agent_headless" && j3.daily[1] === null, JSON.stringify(j3));

  // 9) 예약을 실행하는 사람이 기본 담당에게 요청할 수 없으면 그 담당을 붙이지 않고, 담당을 정할 때까지 켜지 않는다(#6933)
  await setAgentRecordEnabled(true, "pgt", "pgt");
  await itemsPool.query(`INSERT INTO org_member(id, display_name, email, kind, state) VALUES ('pgt-installer', '설치한 사람', 'pgt@x', 'human', 'active'), ('pgt-other', '다른 관리자', 'pgt-other@x', 'human', 'active')`);
  await itemsPool.query(`INSERT INTO agent(key, name, sponsor_member, created_by, stage, requesters) VALUES
    ('closed', '비공개 담당', 'pgt-other', 'pgt-other', 'working', '[{"kind":"member","id":"pgt-other"}]'), ('survey', '조사 담당', 'pgt-other', 'pgt-other', 'working', '[{"kind":"all"}]')`);
  const { appScheduleCapabilities } = await import(`${D}/capabilities/app-schedule.js`), { runAgentHeadless } = await import(`${D}/scheduler/actions/agent.js`);
  const state = async (key) => (await itemsPool.query(`SELECT enabled, params->>'agent_key' AS who, params->>'requester' AS by, params AS all, auto_disabled_reason AS why, auto_disabled_at IS NOT NULL AS stopped FROM org_cron WHERE id = $1`, ["app:job-app:" + key])).rows[0];
  const other = { userId: "pgt-other", scopes: ["admin"] };
  let said = "";
  const set = (job, o, user = admin) => appScheduleCapabilities[0].handler({ app_id: "job-app", job, ...o }, user, ctx).then(() => 200, (e) => { said = e.message; return e.status; });
  liv = "closed"; await withJobs("넷째 판", "daily", "nightly");
  const held = await state("nightly"), before = await state("daily");
  chk("★ E9 요청할 수 없는 기본 담당은 붙이지 않고 까닭과 함께 꺼 둔 채 깐다", held.enabled === false && held.who === null && held.stopped && /요청할 수 없습니다/.test(held.why), JSON.stringify(held));
  chk("E9 담당 없이 깔려 있던 예약은 그대로 돈다", before.enabled === true && before.who === null, JSON.stringify(before));
  chk("E9 담당을 정하지 않고는 켜거나 지금 실행할 수 없고, 차례가 와도 돌지 않는다", await set("nightly", { enabled: true }) === 400 && await set("nightly", { run_now: true }) === 400 &&
    (await runAgentHeadless(held.all, "app:job-app:nightly", "pgt-installer")).status === "error" && (await state("nightly")).enabled === false, said);
  await withJobs("다섯째 판", "daily", "nightly");
  chk("E9 다시 설치해도 담당을 정할 때까지 켜지 않는다", (await state("nightly")).enabled === false && (await state("nightly")).stopped);
  chk("E9 관리자도 요청할 수 없는 에이전트나 없는 에이전트에게는 맡기지 못한다", await set("nightly", { agent: "closed" }) === 403 && await set("nightly", { agent: "nobody" }) === 400 && (await state("nightly")).who === null, said);
  //  설치한 사람은 요청할 수 없는 에이전트라도, 요청할 수 있는 관리자가 자기 이름으로 맡긴다
  chk("★ E9 다른 관리자가 담당을 정해 켜면 그 관리자의 이름으로 맡기고 멈춘 까닭이 사라진다", await set("nightly", { agent: "closed", enabled: true }, other) === 200 &&
    JSON.stringify([(await state("nightly")).enabled, (await state("nightly")).who, (await state("nightly")).by, (await state("nightly")).why]) === JSON.stringify([true, "closed", "pgt-other", null]), said + JSON.stringify(await state("nightly")));
  chk("E9 다른 관리자의 이름으로 도는 작업은 지금 실행하지 못하지만 끌 수는 있다", await set("nightly", { run_now: true }) === 403 && await set("nightly", { enabled: false }) === 200, said);
  await withJobs("여섯째 판", "daily", "nightly");
  chk("E9 정한 담당과 맡긴 사람, 꺼 둔 것은 다시 설치해도 그대로다", JSON.stringify([(await state("nightly")).who, (await state("nightly")).by, (await state("nightly")).enabled, (await state("nightly")).all.prompt]) === JSON.stringify(["closed", "pgt-other", false, "여섯째 판"]), JSON.stringify(await state("nightly")));
  liv = "survey"; await withJobs("일곱째 판", "daily", "nightly", "later");
  chk("E9 요청할 수 있는 기본 담당은 새 예약을 맡는다", (await state("later")).who === "survey" && (await state("later")).enabled === true, JSON.stringify(await state("later")));
  chk("E9 에이전트가 하는 작업에는 실행할 구성원을 정하지 않는다", await set("later", { run_as: "pgt-installer" }) === 400);
  //  담당이 없어 꺼진 작업에 관리자가 담당만 정하거나 끈다. 켠 적이 없으므로 다시 설치해도 꺼져 있어야 한다.
  const all = ["daily", "nightly", "later", "draft", "paused"];
  liv = "closed"; await withJobs("여덟째 판", ...all);
  const waiting = [await state("draft"), await state("paused")];
  const picked = await set("draft", { agent: "survey" }), drafted = await state("draft"), off = await set("paused", { enabled: false }), paused = await state("paused");
  await withJobs("아홉째 판", ...all); const again = await state("paused");
  liv = "survey"; await withJobs("열째 판", ...all);
  chk("★ E9 담당만 정하고 켜지 않은 작업은 멈춘 까닭이 사라지고 다시 설치해도 켜지지 않는다", waiting.every((x) => x.stopped && !x.enabled) && picked === 200 && drafted.who === "survey" && drafted.enabled === false && !drafted.stopped && drafted.why === null
    && (await state("draft")).enabled === false && (await state("draft")).who === "survey", JSON.stringify([waiting, drafted, await state("draft")]));
  chk("★ E9 관리자가 끈 작업은 나중에 맡을 담당이 생겨도 다시 설치할 때 켜지지 않는다", off === 200 && !paused.stopped && !again.enabled && !again.stopped && (await state("paused")).enabled === false && (await state("paused")).who === "survey", JSON.stringify([paused, again, await state("paused")]));
  const broke = (key) => itemsPool.query(`UPDATE org_cron SET enabled = false, auto_disabled_at = now(), auto_disabled_reason = '연속 실패 3회' WHERE id = $1`, ["app:job-app:" + key]);
  await broke("later"); await broke("nightly"); const ended = await set("nightly", { enabled: false });
  await withJobs("열한째 판", ...all);
  chk("E9 연속 실패로 멈춘 작업은 다시 설치하면 켜지고, 그 뒤 관리자가 끈 것은 꺼져 있다", (await state("later")).enabled === true && !(await state("later")).stopped && ended === 200 && (await state("nightly")).enabled === false, JSON.stringify([await state("later"), await state("nightly")]));
} catch (e) { fail++; console.error("FAIL 예외 —", e); }
finally {
  await itemsPool.end().catch(() => {});
  await dbc.end().catch(() => {});
  await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch((e) => console.error("정리 실패", e));
  await su.end();
}
console.log(`\n${pass} 통과 · ${fail} 실패`);
process.exit(fail ? 1 : 0);
