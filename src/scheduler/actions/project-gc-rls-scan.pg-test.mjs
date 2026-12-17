// 자동 생성 프로젝트 정리(project_gc) 후보 SQL 의 «붙은 세션» 계산(SESSION_CTES bound)이 사양대로 세고, 행 수준 보안(RLS)이 걸린
//  앱 역할에서 세션 표를 루트마다 다시 읽지 않는지 — 실제 Postgres 필요(기본 유닛 체인 밖, CI pg-test 잡 · .github/workflows/test.yml 의 pg 잡이 자동 수집).
//    npm run build && ITEMS_DATABASE_URL=postgres://postgres:test@localhost:5432/lively_test node src/scheduler/actions/project-gc-rls-scan.pg-test.mjs
//
// 왜 이 계층인가: 루트마다 도는 LATERAL 로 세션을 모으면 값은 같고 운영에서만 느려진다. org_session_state 는 project_id 로 인덱스를
//  타지 못해 루트 수 × 표 전체를 읽고, 앱 역할에서는 그 행마다 테넌트 정책 조건까지 평가해 statement_timeout 을 넘는다.
//  그래서 등록부 모드 게이트웨이와 같은 조건(비특권 앱 역할 · ensureTenantPolicies 가 건 FORCE RLS · 등록부 리졸버)에서 계획을 잰다.
//  하네스는 project-gc-tenant.pg-test.mjs 와 같다.
//
//  사양 · 엣지 표 — 루트마다 신호 하나만 심고 마지막 손길(last_touch)로 어느 신호가 잡혔는지 읽는다(가족 updated_at 은 40일 전):
//   S1  실행 세션의 현재 소속(desired_project_id)이 루트                         → 그 실행 세션 last_seen(16일)
//   S2  실행 세션의 태스크(task_id)가 손자 서브태스크                           → last_seen(17일)
//   S3  박스 행의 현재 프로젝트가 자식 태스크(project_src 'v6')                  → last_prompt_at(18일)
//   S4  박스 행의 현재 프로젝트가 루트지만 project_src 'org'(옛 계열 번호)        → 세지 않는다(40일)
//   S5  박스 행 project_src NULL                                               → last_busy(epoch 초, 19일)
//   S6  세션 구간이 루트를 거쳐 다른 프로젝트로 옮겨 갔다                         → 지금 붙은 세션이 아니다. 구간 시작만 센다(30일)
//   S7  세션의 마지막 구간이 자식 태스크 · 세션 id 가 대화 uuid                   → 대화 기록 미러 last_seen(20일)
//   S8  마지막 구간의 세션 id 가 외부 실행 id(codex-<id>)                        → 접두를 뗀 대화 기록 미러(21일)
//   S9  마지막 구간의 세션 id 가 대화 uuid · 박스는 대화 매핑으로만 이어진다        → 그 박스 행 last_prompt_at(22일)
//   S10 박스가 루트에 붙었고 대화는 대화 매핑으로만 이어진다                       → 대화 기록 미러(26일)
//   S11 박스가 루트에 붙었고 대화는 박스 행 claude_session_id 로만 이어진다         → 대화 기록 미러(27일)
//   R1  계획 — 앱 역할로 후보 SQL 을 EXPLAIN ANALYZE 하면 org_session_state 를 읽은 행의 합이 (표 크기 + 붙은 세션 수)의 작은 배수다.
//       루트마다 다시 읽으면 루트 수 × 표 크기로 커진다.
//   R2  계획 — 실행 세션 · 박스 행 · 세션 구간 세 표를 읽은 행과 조인 필터로 버린 행의 합도 같은 꼴의 상한 안이다.
import pg from "pg";
import { execFileSync } from "node:child_process";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
const DB = "lively_pgt_project_gc_rls_scan";
const ROLE = `lvly_app_${DB}`;            // org/tenancy/activate.ts appRoleName(current_database()) 과 같은 이름 — 정책이 이 역할에 걸린다
const ROLE_PW = "pgt-project-gc-rls";
const dsnFor = (db, role) => { const u = new URL(BASE); u.pathname = "/" + db; if (role) { u.username = role.name; u.password = role.pw; } return u.toString(); };
const D = new URL("../../../dist", import.meta.url).href.replace(/\/$/, "");
const J = JSON.stringify;
const TA = "aaaaaaaa-0000-4000-8000-0000000000d1", TB = "bbbbbbbb-0000-4000-8000-0000000000d2";

let pass = 0, fail = 0;
const chk = (n, c, why = "") => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${why}`); } };

const su = new pg.Client({ connectionString: BASE }); await su.connect();
await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
await su.query(`DROP ROLE IF EXISTS ${ROLE}`);
let dbc = null, itemsPool = null;
try {
  await su.query(`CREATE DATABASE ${DB}`);
  await su.query(`CREATE ROLE ${ROLE} LOGIN PASSWORD '${ROLE_PW}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE`);
  const OWNER = dsnFor(DB);
  dbc = new pg.Client({ connectionString: OWNER }); await dbc.connect();
  await dbc.query("CREATE EXTENSION IF NOT EXISTS vector");
  const childEnv = { ...process.env, ITEMS_DATABASE_URL: OWNER };
  for (const k of ["LIVELY_APP_DDL_DATABASE_URL", "LIVELY_OWNER_DATABASE_URL", "LIVELY_APP_DB_ROLE", "LIVELY_APP_TABLE_FUSE", "LIVELY_TENANT_BINDING", "LIVELY_TENANT_ID", "LIVELY_TENANCY_MODE", "EMBEDDINGS_PROVIDER"]) delete childEnv[k];
  execFileSync(process.execPath, ["--input-type=module", "-e", `
    const { initAllSchemas } = await import(${J(`${D}/boot/schemas.js`)});
    await initAllSchemas({ quiet: true });
    const { ensureTenantPolicies } = await import(${J(`${D}/org/tenancy/activate.js`)});
    await ensureTenantPolicies();
    const { itemsPool } = await import(${J(`${D}/db/client.js`)});
    await itemsPool.end();
    process.exit(0);`], { env: childEnv, stdio: ["ignore", "ignore", "inherit"], timeout: 300_000 });
  await dbc.query(`GRANT USAGE ON SCHEMA public TO ${ROLE}`);
  await dbc.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${ROLE}`);
  await dbc.query(`GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO ${ROLE}`);

  const forced = (await dbc.query(`SELECT count(*)::int AS n FROM pg_class WHERE relforcerowsecurity AND relname = ANY($1::text[])`,
    [["execution_session", "org_session_state", "project", "session_project"]])).rows[0].n;
  if (forced !== 4) throw new Error(`FORCE RLS 가 걸린 세션 표가 ${forced}/4 개다`);

  process.env.ITEMS_DATABASE_URL = dsnFor(DB, { name: ROLE, pw: ROLE_PW });
  for (const k of ["LIVELY_APP_DDL_DATABASE_URL", "LIVELY_OWNER_DATABASE_URL", "LIVELY_APP_DB_ROLE", "LIVELY_APP_TABLE_FUSE", "LIVELY_TENANT_ID"]) delete process.env[k];
  //  ⚠ dist 모듈은 풀을 앱 역할로 바꾼 뒤에 import 한다 — 먼저 부르면 db/client 가 소유자 DSN 으로 풀을 만들어 RLS 를 안 탄다.
  itemsPool = (await import(`${D}/db/client.js`)).itemsPool;
  const { installTenantBinding } = await import(`${D}/db/tenant-binding-boot.js`);
  installTenantBinding({ LIVELY_TENANT_BINDING: "rls", LIVELY_TENANCY_MODE: "registry" });
  const { withTenant } = await import(`${D}/org/tenant-context.js`);
  const { candidateRows, CANDIDATE_SQL } = await import(`${D}/scheduler/actions/project-gc.js`);
  const { AUTO_CREATED_MARK } = await import(`${D}/project/first-prompt-project.js`);
  const A = { id: TA, slug: "ws-a" };

  // ── 심기(소유자 연결) ──
  const base = Math.floor(Date.now() / 1000) * 1000;
  const ago = (d) => new Date(base - d * 86_400_000).toISOString();
  const epochAgo = (d) => Math.floor((base - d * 86_400_000) / 1000);
  const node = async (t, level, parent, name) => (await dbc.query(
    `INSERT INTO project(tenant_id, level, parent_id, name, description, status, created_by, name_source, draft, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, '__gc_rls__', 'rule', $7, $8) RETURNING id`,
    [t, level, parent, name, level === "project" ? `첫 지시\n\n${AUTO_CREATED_MARK}` : null, level === "project" ? "active" : "todo",
      level === "project", ago(40)])).rows[0].id;
  const family = async (name, t = TA) => {
    const root = await node(t, "project", null, name);
    const task = await node(t, "task", root, `${name} 태스크`);
    const sub = await node(t, "subtask", task, `${name} 서브`);
    return { root, task, sub };
  };
  const xs = (id, o) => dbc.query(`INSERT INTO execution_session(tenant_id, id, owner, desired_project_id, task_id, last_seen) VALUES ($1,$2,'__o__',$3,$4,$5)`,
    [TA, id, o.project ?? null, o.task ?? null, o.seen ?? ago(45)]);
  const box = (id, o) => dbc.query(`INSERT INTO org_session_state(tenant_id, id, owner, project_id, project_src, claude_session_id, last_prompt_at, last_busy, last_seen)
     VALUES ($1,$2,'__o__',$3,$4,$5,$6,$7,$8)`,
    [TA, id, o.project ?? null, o.src ?? null, o.conv ?? null, o.prompt ?? null, o.busy ?? 0, ago(45)]);
  const sp = (sid, project, d) => dbc.query(`INSERT INTO session_project(tenant_id, session_id, project_id, valid_from, created_at) VALUES ($1,$2,$3,$4,$4)`,
    [TA, sid, project, ago(d)]);
  const mirror = (sid, d) => dbc.query(`INSERT INTO session(tenant_id, node_id, session_id, owner, first_seen, last_seen) VALUES ($1,'',$2,'__o__',$3,$4)`,
    [TA, sid, ago(45), ago(d)]);
  const conv = (boxId, convId, d) => dbc.query(`INSERT INTO org_session_conv(tenant_id, box_id, conv_uuid, owner, first_seen, last_seen) VALUES ($1,$2,$3,'__o__',$4,$5)`,
    [TA, boxId, convId, ago(45), ago(d)]);

  const want = new Map();   // root → 기대 손길(일)
  const other = await node(TA, "project", null, "다른 프로젝트");
  await dbc.query(`UPDATE project SET description = '사람 본문', draft = false WHERE id = $1`, [other]);

  { const f = await family("S1"); await xs("pgt-rls-s1", { project: f.root, seen: ago(16) }); want.set(f.root, 16); }
  { const f = await family("S2"); await xs("pgt-rls-s2", { task: f.sub, seen: ago(17) }); want.set(f.root, 17); }
  { const f = await family("S3"); await box("box-pgt-rls-s3", { project: f.task, src: "v6", prompt: ago(18) }); want.set(f.root, 18); }
  { const f = await family("S4"); await box("box-pgt-rls-s4", { project: f.root, src: "org", prompt: ago(15) }); want.set(f.root, 40); }
  { const f = await family("S5"); await box("box-pgt-rls-s5", { project: f.root, busy: epochAgo(19) }); want.set(f.root, 19); }
  { const f = await family("S6"); await sp("pgt-rls-s6", f.root, 30); await sp("pgt-rls-s6", other, 29); await mirror("pgt-rls-s6", 15); want.set(f.root, 30); }
  { const f = await family("S7"); await sp("conv-pgt-rls-s7", f.task, 30); await mirror("conv-pgt-rls-s7", 20); want.set(f.root, 20); }
  { const f = await family("S8"); await sp("codex-pgtrlss8", f.root, 30); await mirror("pgtrlss8", 21); want.set(f.root, 21); }
  { const f = await family("S9"); await sp("conv-pgt-rls-s9", f.root, 30); await conv("box-pgt-rls-s9", "conv-pgt-rls-s9", 25);
    await box("box-pgt-rls-s9", { prompt: ago(22) }); want.set(f.root, 22); }
  { const f = await family("S10"); await box("box-pgt-rls-s10", { project: f.root, src: "v6", prompt: ago(29) });
    await conv("box-pgt-rls-s10", "conv-pgt-rls-s10", 28); await mirror("conv-pgt-rls-s10", 26); want.set(f.root, 26); }
  { const f = await family("S11"); await box("box-pgt-rls-s11", { project: f.root, src: "v6", conv: "conv-pgt-rls-s11", prompt: ago(29) });
    await mirror("conv-pgt-rls-s11", 27); want.set(f.root, 27); }

  // 계획용 바탕: 루트 ROOTS 개(각 태스크 하나)와 그 루트에 붙은 박스 행 둘씩, 어디에도 안 붙은 박스 행 · 실행 세션 · 세션 구간.
  //  다른 워크스페이스(TB)에도 같은 꼴을 조금 심는다 — 앱 역할 계획에 정책 필터가 실제로 걸리게.
  const ROOTS = 200, LOOSE_BOXES = 3000;
  for (const [t, n] of [[TA, ROOTS], [TB, 20]]) {
    await dbc.query(`
      WITH r AS (
        INSERT INTO project(tenant_id, level, name, description, status, created_by, name_source, draft, updated_at)
        SELECT $1, 'project', 'bulk ' || g, $3, 'active', '__gc_rls__', 'rule', true, now() - interval '40 days' FROM generate_series(1, $2::int) g
        RETURNING id
      ), t AS (
        INSERT INTO project(tenant_id, level, parent_id, name, status, created_by, name_source, draft, updated_at)
        SELECT $1, 'task', r.id, 'bulk task', 'todo', '__gc_rls__', 'session', false, now() - interval '40 days' FROM r
        RETURNING id, parent_id
      )
      INSERT INTO org_session_state(tenant_id, id, owner, project_id, project_src, last_prompt_at, last_seen)
      SELECT $1, 'box-bulk-' || t.id || '-' || k, '__o__', CASE k WHEN 1 THEN t.parent_id ELSE t.id END, 'v6', now() - interval '35 days', now() - interval '35 days'
        FROM t CROSS JOIN generate_series(1, 2) k`, [t, n, `첫 지시\n\n${AUTO_CREATED_MARK}`]);
  }
  await dbc.query(`
    INSERT INTO org_session_state(tenant_id, id, owner, project_id, project_src, last_prompt_at, last_seen)
    SELECT CASE WHEN g % 10 = 0 THEN $2::uuid ELSE $1::uuid END, 'box-loose-' || g, '__o__', NULL, NULL, now() - interval '50 days', now() - interval '50 days'
      FROM generate_series(1, $3::int) g`, [TA, TB, LOOSE_BOXES]);
  await dbc.query(`
    INSERT INTO execution_session(tenant_id, id, owner, last_seen) SELECT $1, 'claude-loose-' || g, '__o__', now() - interval '50 days' FROM generate_series(1, 1000) g`, [TA]);
  await dbc.query(`
    WITH h AS (
      INSERT INTO project(tenant_id, level, name, description, status, created_by, name_source, draft)
      SELECT $1, 'project', 'human ' || g, '사람 본문', 'active', '__gc_rls__', 'human', false FROM generate_series(1, 250) g RETURNING id
    ), hn AS (SELECT id, row_number() OVER (ORDER BY id) AS rn FROM h)
    INSERT INTO session_project(tenant_id, session_id, project_id, valid_from, created_at)
    SELECT $1, 'claude-loose-' || g, hn.id, now() - interval '50 days', now() - interval '50 days'
      FROM generate_series(1, 1000) g JOIN hn ON hn.rn = 1 + g % 250`, [TA]);
  for (const t of ["project", "execution_session", "org_session_state", "session_project", "session", "org_session_conv"]) await dbc.query(`ANALYZE ${t}`);

  // ── 값 ──
  const rows = await withTenant(A, () => candidateRows(14));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const labels = ["S1", "S2", "S3", "S4", "S5", "S6", "S7", "S8", "S9", "S10", "S11"];
  [...want.entries()].forEach(([root, d], i) => {
    const r = byId.get(root);
    const gotDays = r ? (base - r.lastTouch.getTime()) / 86_400_000 : null;
    chk(`${labels[i]} 마지막 손길 = ${d}일 전`, gotDays === d, J({ root, gotDays }));
  });

  // ── 계획 ──
  const counts = (await dbc.query(`SELECT
      (SELECT count(*) FROM org_session_state WHERE tenant_id = $1)::int AS oss,
      (SELECT count(*) FROM execution_session WHERE tenant_id = $1)::int AS xs,
      (SELECT count(*) FROM session_project WHERE tenant_id = $1)::int AS sp`, [TA])).rows[0];
  const BOUND_SESSIONS = 2 * ROOTS + want.size;
  const work = (n, acc = { rel: {}, joinRemoved: 0 }) => {
    if (Array.isArray(n)) { for (const v of n) work(v, acc); return acc; }
    if (n && typeof n === "object") {
      const loops = Number(n["Actual Loops"] ?? 1);
      const rel = n["Relation Name"];
      if (rel) acc.rel[rel] = (acc.rel[rel] ?? 0) + (Number(n["Actual Rows"] ?? 0) + Number(n["Rows Removed by Filter"] ?? 0)
        + Number(n["Rows Removed by Index Recheck"] ?? 0)) * loops;
      acc.joinRemoved += Number(n["Rows Removed by Join Filter"] ?? 0) * loops;
      if (n.Plans) work(n.Plans, acc);
      if (n.Plan) work(n.Plan, acc);
    }
    return acc;
  };
  const plan = await withTenant(A, async () => {
    const { localDateOf } = await import(`${D}/scheduler/actions/project-gc-plan.js`);
    const { substantiveDraftIds } = await import(`${D}/v6/project-draft.js`);
    const r = await itemsPool.query(`EXPLAIN (ANALYZE, FORMAT JSON) ${CANDIDATE_SQL}`,
      [AUTO_CREATED_MARK, 14, localDateOf(new Date(), "UTC"), await substantiveDraftIds()]);
    return r.rows[0]["QUERY PLAN"];
  });
  const text = J(plan);
  chk("R0 계획에 테넌트 정책 조건이 걸렸다(앱 역할로 쟀다)", /current_setting\('app\.tenant_id'/.test(text), "정책 필터가 계획에 없다 — 소유자로 쟀다");
  const w = work(plan);
  const oss = Math.round(w.rel.org_session_state ?? 0);
  const ossBound = 4 * (counts.oss + BOUND_SESSIONS);
  chk(`R1 org_session_state 를 루트마다 다시 읽지 않는다(${oss}행 ≤ ${ossBound})`, oss <= ossBound,
    `앱 역할에서 ${oss}행 읽었다(상한 ${ossBound}, 표 ${counts.oss}행 · 루트 ${ROOTS + want.size}개). 루트마다 도는 LATERAL 로 박스 행을 찾으면 루트 수 × 표 크기가 된다`);
  const three = Math.round(oss + (w.rel.execution_session ?? 0) + (w.rel.session_project ?? 0));
  const threeBound = 4 * (counts.oss + counts.xs + counts.sp + 3 * BOUND_SESSIONS);
  chk(`R2 세션 세 표를 읽은 행 + 조인 필터로 버린 행이 상한 안이다(${three + Math.round(w.joinRemoved)}행 ≤ ${threeBound})`, three + w.joinRemoved <= threeBound,
    `세 표 ${three}행 · 조인 필터 ${w.joinRemoved}행(상한 ${threeBound}, ${J(w.rel)})`);
} catch (e) {
  fail++; console.error("FAIL 예외", e);
} finally {
  await itemsPool?.end().catch(() => {});
  await dbc?.end().catch(() => {});
  await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => {});
  await su.query(`DROP ROLE IF EXISTS ${ROLE}`).catch(() => {});
  await su.end().catch(() => {});
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
