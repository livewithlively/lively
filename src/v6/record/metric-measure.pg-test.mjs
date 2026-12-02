// 지표 계산법 실행기(#5827 3단계) — 시스템이 재는 지표의 계산법을 정해진 때 돌려 지표값을 남기는 DB 쪽.
//  실제 Postgres 필요(run-tests --pg 가 자동 수집).   npm run build && ITEMS_DATABASE_URL=... node src/v6/record/metric-measure.pg-test.mjs
//
//  조회는 db_query 와 같은 길(tools/db.runReadQuery)로 내장 self 소스를 친다.
//  이게 틀리면: 계산법 하나로 자기가 못 보는 데이터를 지표값으로 꺼내거나(시스템 권한으로 돎), 같은 기간 값이 두 번 남거나,
//   고장이 조용히 0 으로 남거나, 아무나 cron_set 으로 실행기 잡을 만든다.
//
//  사양 엣지 표(행 = 확인 하나 이상)
//   S1 계산법을 정하면 정한 신원(defined_by)이 남고 실행기 잡(record:metric_measure · 1시간)이 깔린다 · 두 번 정해도 잡은 하나
//   M1 day · 그 기간 값이 없음 → 값 하나 · at = 조직 시간대의 어제 0시 · {{from}} · {{to}} 가 들어간 조회(하루 = 24시간)
//   M2 그 기간 값이 이미 있음 → 건너뜀(값이 늘지 않음)
//   M3 정한 사람에게 소스 권한이 없음 → 고장 · 값 없음 · measure_error 가 남는다
//   M4 정한 사람이 비활성 → 고장(활성 구성원이 아님)
//   M5 정한 쪽이 에이전트인데 에이전트 신원이 없음 → 건너뜀(까닭) · 값 없음
//   M6 나눈 축 → 줄마다 값
//   M7 줄 없음 · M8 수가 아님 → 고장
//   M10 스위치 꺼짐 → 건너뜀
//   M11 대상 아님 — event 빈도 · 사람이 재는 지표 · 닫힌 판
//   M13 잡 id 가 record:metric_measure 가 아님 → error
//   M14 고친 뒤 성공 → 값이 남고 measure_error 를 지운다
//   M16 판정을 거친 판 → 정한 신원 = 변경안을 낸 쪽(판정한 사람이 아니다)
import "../../../scripts/test-apps-root.mjs";
import pg from "pg";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
const DB = "lively_pgt_metric_measure_5827";
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "pgt-5827-measure-"));
process.env.TERMINAL_ROOT_PERSONAL = path.join(TMP, "personal");
process.env.TERMINAL_ROOT_SHARED = path.join(TMP, "shared");
process.env.CONNECTOR_SECRET_KEY ??= "pgt-only-key-not-for-prod-0123456789abcdef";
const dsnFor = (db) => { const u = new URL(BASE); u.pathname = "/" + db; return u.toString(); };
const su = new pg.Client({ connectionString: BASE }); await su.connect();
await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
await su.query(`CREATE DATABASE ${DB}`);
process.env.ITEMS_DATABASE_URL = dsnFor(DB);
for (const k of ["LIVELY_APP_DDL_DATABASE_URL", "LIVELY_OWNER_DATABASE_URL", "LIVELY_APP_DB_ROLE", "LIVELY_APP_TABLE_FUSE", "EMBEDDINGS_PROVIDER", "MCP_SESSIONED"]) delete process.env[k];

const D = new URL("../../../dist", import.meta.url).href.replace(/\/$/, "");
const { initAllSchemas } = await import(`${D}/boot/schemas.js`);
await initAllSchemas({ quiet: true });
const { itemsPool } = await import(`${D}/db/client.js`);
const { upsertMember } = await import(`${D}/org/store/members.js`);
const { setAgentRecordEnabled } = await import(`${D}/v6/record/enabled.js`);
const { runMetricMeasure } = await import(`${D}/scheduler/actions/metric-measure.js`);
const { previousPeriod } = await import(`${D}/v6/record/measure-plan.js`);
const { orgTimezone } = await import(`${D}/org/timezone.js`);
const record = await import(`${D}/v6/record/index.js`);

let pass = 0, fail = 0;
process.on("unhandledRejection", (e) => { console.error(`FAIL 처리되지 않은 거절 — ${e?.message ?? e}`); process.exit(1); });
const chk = (n, c, why) => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${typeof why === "string" ? why : JSON.stringify(why ?? "")}`); } };
const JOB = { id: "record:metric_measure", action: "metric_measure", interval_sec: 3600 };
const ADMIN = "mm-admin", PLAIN = "mm-plain", GONE = "mm-gone";
const one = async (sql, args = []) => (await itemsPool.query(sql, args)).rows[0];
const all = async (sql, args = []) => (await itemsPool.query(sql, args)).rows;
const defOf = async (key) => one(`SELECT d.* FROM metric_def d JOIN metric m ON m.id = d.metric_id WHERE m.key = $1 AND d.valid_to IS NULL`, [key]);
const pointsOf = async (key) => all(`SELECT p.at, p.segment, p.value::float8 AS value FROM metric_point p JOIN metric_def d ON d.id = p.metric_def_id JOIN metric m ON m.id = d.metric_id WHERE m.key = $1 ORDER BY p.segment`, [key]);
const define = (who, key, def) => record.call("metric_define", { surface: "web", member: who, admin: who === ADMIN },
  { key, label: key, concept_md: "시험 지표", unit: "건", def: { kind: "numeric", measured_by: "system", source: "self", grain: "day", ...def } });

try {
  const scopes = ["items", "context", "memory"];
  await upsertMember({ id: ADMIN, display_name: "관리자", state: "active", scopes: [...scopes, "admin", "runtime"] }, "pgt");
  await upsertMember({ id: PLAIN, display_name: "구성원", state: "active", scopes }, "pgt");
  await upsertMember({ id: GONE, display_name: "떠난 사람", state: "active", scopes: [...scopes, "admin"] }, "pgt");
  await setAgentRecordEnabled(true, "pgt", "pgt");
  const tz = await orgTimezone();
  const period = previousPeriod("day", new Date(), tz);

  // S1 — 정한 신원과 실행기 잡
  await define(ADMIN, "mm-hours", { query_sql: "SELECT EXTRACT(EPOCH FROM ({{to}} - {{from}})) / 3600 AS value" });
  await define(ADMIN, "mm-seg", { query_sql: "SELECT * FROM (VALUES ('a', 1), ('b', 2)) AS t(segment, value)" });
  const cronRows = await all(`SELECT id, action, interval_sec, enabled FROM org_cron WHERE action = 'metric_measure'`);
  chk("S1 정한 신원이 남고 실행기 잡이 하나 깔린다(두 번 정해도 하나)",
    (await defOf("mm-hours"))?.defined_by === ADMIN && cronRows.length === 1 && cronRows[0].id === JOB.id && cronRows[0].interval_sec === 3600 && cronRows[0].enabled === true, cronRows);

  // M3 · M4 · M5 · M7 · M8 · M11 재료
  await define(PLAIN, "mm-noaccess", { query_sql: "SELECT 1 AS value" });
  await define(GONE, "mm-gone", { query_sql: "SELECT 1 AS value" });
  await upsertMember({ id: GONE, display_name: "떠난 사람", state: "inactive" }, "pgt");
  await define(ADMIN, "mm-empty", { query_sql: "SELECT 1 AS value WHERE false" });
  await define(ADMIN, "mm-text", { query_sql: "SELECT 'abc' AS value" });
  await define(ADMIN, "mm-event", { query_sql: "SELECT 1 AS value", grain: "event" });
  await record.call("metric_define", { surface: "web", member: ADMIN, admin: true },
    { key: "mm-human", label: "사람이 잼", concept_md: "시험", def: { kind: "numeric", measured_by: "member", how_md: "손으로 센다", grain: "day" } });
  //  에이전트가 정한 계산법 — 에이전트 신원이 아직 없는 경우(defined_by 'agent:ghost')
  await define(ADMIN, "mm-agent", { query_sql: "SELECT 1 AS value" });
  await itemsPool.query(`UPDATE metric_def SET defined_by = 'agent:ghost' WHERE id = $1`, [(await defOf("mm-agent")).id]);

  // M13 — 잡 id 가 앵커가 아니면 error
  const bad = await runMetricMeasure({}, { ...JOB, id: "other" });
  chk("M13 잡 id 가 record:metric_measure 가 아니면 error", bad.status === "error", bad);

  // M10 — 스위치 꺼짐
  await setAgentRecordEnabled(false, "pgt", "pgt");
  const off = await runMetricMeasure({}, JOB);
  chk("M10 스위치 꺼짐 → 건너뜀 · 값 없음", off.status === "skipped" && (await pointsOf("mm-hours")).length === 0, off);
  await setAgentRecordEnabled(true, "pgt", "pgt");

  // 한 번 돈다
  const r1 = await runMetricMeasure({}, JOB);
  const hours = await pointsOf("mm-hours");
  chk("M1 값 하나 · at = 조직 시간대의 어제 0시 · {{from}} · {{to}} 로 하루 = 24시간",
    r1.status === "ok" && hours.length === 1 && hours[0].value === 24 && new Date(hours[0].at).getTime() === period.from.getTime(), { r1, hours, from: period.from });
  const seg = await pointsOf("mm-seg");
  chk("M6 나눈 축 → 줄마다 값", seg.length === 2 && seg[0].segment === "a" && seg[0].value === 1 && seg[1].segment === "b" && seg[1].value === 2, seg);
  const noacc = await defOf("mm-noaccess");
  chk("M3 정한 사람에게 소스 권한이 없음 → 고장 · 값 없음 · measure_error",
    (await pointsOf("mm-noaccess")).length === 0 && /Forbidden|권한/.test(noacc?.measure_error ?? "") && noacc?.measure_error_at != null
      && (r1.summary?.failures ?? []).some((f) => f.metric === "mm-noaccess"), { err: noacc?.measure_error, r1 });
  const seen = await record.call("metric_get", { surface: "web", member: PLAIN }, { key: "mm-noaccess" });
  const openDef = (seen?.defs ?? []).find((d) => d.until == null);
  chk("M3' 지표 보기에 정한 신원과 고장이 보인다(사람이 고칠 수 있게)",
    openDef?.defined_by === PLAIN && /Forbidden|권한/.test(openDef?.measure_error ?? "") && openDef?.measure_error_at != null, openDef);
  chk("M4 정한 사람이 비활성 → 고장", /활성 구성원이 아닙니다/.test((await defOf("mm-gone"))?.measure_error ?? "") && (await pointsOf("mm-gone")).length === 0, (await defOf("mm-gone"))?.measure_error);
  chk("M5 정한 쪽이 에이전트인데 신원이 없음 → 건너뜀(까닭) · 값 없음",
    (await pointsOf("mm-agent")).length === 0 && (r1.summary?.notes ?? []).some((n) => n.metric === "mm-agent" && /신원이 아직 없어/.test(n.reason)), r1.summary);
  chk("M7 줄 없음 → 고장 «결과 없음»", /결과 없음/.test((await defOf("mm-empty"))?.measure_error ?? ""), (await defOf("mm-empty"))?.measure_error);
  chk("M8 수가 아님 → 고장", /수가 아닌/.test((await defOf("mm-text"))?.measure_error ?? ""), (await defOf("mm-text"))?.measure_error);
  chk("M11 event 빈도 · 사람이 재는 지표는 대상이 아니다", (await pointsOf("mm-event")).length === 0 && (await pointsOf("mm-human")).length === 0
    && !(r1.summary?.failures ?? []).some((f) => f.metric === "mm-event" || f.metric === "mm-human"), r1.summary);

  // M2 — 두 번째는 건너뜀
  const r2 = await runMetricMeasure({}, JOB);
  //  값 중복은 표의 유일 제약도 막는다 — 그래서 «다시 재지 않았다»(measured 0)를 함께 본다.
  chk("M2 그 기간 값이 있으면 건너뜀(다시 재지 않음 · 값이 늘지 않음)",
    r2.summary?.measured === 0 && (await pointsOf("mm-hours")).length === 1 && (await pointsOf("mm-seg")).length === 2, r2.summary);

  // M14 — 고친 뒤 성공하면 measure_error 를 지운다
  await itemsPool.query(`UPDATE metric_def SET query_sql = 'SELECT 3 AS value' WHERE id = $1`, [(await defOf("mm-text")).id]);
  await runMetricMeasure({}, JOB);
  const fixed = await defOf("mm-text");
  chk("M14 고친 뒤 성공 → 값이 남고 measure_error 를 지운다", fixed.measure_error == null && fixed.measure_error_at == null && (await pointsOf("mm-text"))[0]?.value === 3, fixed);

  // M11' — 닫힌 판은 대상이 아니다 · M16 — 판정을 거친 판의 정한 신원은 변경안을 낸 쪽
  const prop = await record.call("metric_propose", { surface: "web", member: PLAIN },
    { intent: "def_change", metric: "mm-hours", reason: "시험", def: { kind: "numeric", measured_by: "system", source: "self", grain: "day", query_sql: "SELECT 5 AS value" } });
  const cr = prop.change_request_id;
  const rev = await record.call("change_review", { surface: "web", member: ADMIN, admin: true }, { id: cr, action: "approve", note: "시험" });
  const after = await defOf("mm-hours");
  chk("M16 판정을 거친 판 → 정한 신원 = 변경안을 낸 쪽(판정한 사람이 아니다)", after?.defined_by === PLAIN && after?.change_request_id != null, { prop, rev, after });
  const closed = await one(`SELECT count(*)::int AS n FROM metric_def d JOIN metric m ON m.id = d.metric_id WHERE m.key = 'mm-hours' AND d.valid_to IS NOT NULL`);
  await runMetricMeasure({}, JOB);
  const afterRun = await defOf("mm-hours");
  chk("M11' 닫힌 판은 다시 재지 않고, 새 판은 그 판을 정한 사람(권한 없음)으로 돌아 고장",
    closed.n === 1 && (await pointsOf("mm-hours")).length === 1 && /Forbidden|권한/.test(afterRun?.measure_error ?? ""), { closed, err: afterRun?.measure_error });
} catch (e) {
  fail++;
  console.error("FAIL 예외 —", e?.stack || e);
} finally {
  await itemsPool.end().catch(() => {});
  await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => {});
  await su.end().catch(() => {});
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
