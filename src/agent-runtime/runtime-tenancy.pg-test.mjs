// 대화 · 실행 코어의 워크스페이스 격리 PG 통합 시험(#6667) — **실제 Postgres 필요**(기본 npm test 체인 밖 · node scripts/run-tests.mjs --pg).
//    npm run build && ITEMS_DATABASE_URL=postgres://… node src/agent-runtime/runtime-tenancy.pg-test.mjs
//
// 매니지드와 같은 조건 — 비특권 앱 역할 · 강제 행 보안 · 워크스페이스 둘 — 에서 돈다. 컨텍스트를 잃으면 오류가 아니라 primary 로 새게 두고, primary 에 아무것도 안 생기는지로 그 회귀를 잡는다.
//  T1 표 전부에 정책이 걸린다 · T2 같은 설치 · 대화 · 이벤트 번호가 두 워크스페이스에 와도 일이 각자 하나 · T3 남의 실행 · 질문 · 사건은 번호를 알아도 안 보인다
//  · T4 정비는 제 워크스페이스 것만 만진다 · T5 타이머(나중에 도는 일)도 제 워크스페이스에서 돈다 · T6 실행 계정과 막힘 기록도 각자 · T7 primary 에는 아무것도 없다
import pg from "pg";
import { execFileSync } from "node:child_process";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
const DB = `lively_pgt_agent_runtime_${process.pid}`, ROLE = `lvly_app_${DB}`, ROLE_PW = "pgt-agent-runtime";
const D = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
const J = JSON.stringify;
const dsn = (role) => { const u = new URL(BASE); u.pathname = `/${DB}`; if (role) { u.username = ROLE; u.password = ROLE_PW; } return u.toString(); };
let pass = 0, fail = 0;
const chk = (n, c, why = "") => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${typeof why === "string" ? why : J(why)}`); } };

const su = new pg.Client({ connectionString: BASE }); await su.connect();
const drop = async () => { await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`); await su.query(`DROP ROLE IF EXISTS ${ROLE}`); };
let owner = null, itemsPool = null;
try {
  await drop(); await su.query(`CREATE DATABASE ${DB}`);
  await su.query(`CREATE ROLE ${ROLE} LOGIN PASSWORD '${ROLE_PW}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE`);
  owner = new pg.Client({ connectionString: dsn() }); await owner.connect();
  await owner.query("CREATE EXTENSION IF NOT EXISTS vector").catch(() => {});
  const env = { ...process.env, ITEMS_DATABASE_URL: dsn() };
  for (const k of ["LIVELY_APP_DDL_DATABASE_URL", "LIVELY_OWNER_DATABASE_URL", "LIVELY_APP_DB_ROLE", "LIVELY_TENANT_BINDING", "LIVELY_TENANT_ID", "EMBEDDINGS_PROVIDER"]) delete env[k];
  execFileSync(process.execPath, ["--input-type=module", "-e", `const { initAllSchemas } = await import(${J(`${D}/boot/schemas.js`)}); await initAllSchemas({ quiet: true });
    const { ensureTenantPolicies } = await import(${J(`${D}/org/tenancy/activate.js`)}); await ensureTenantPolicies(); process.exit(0);`], { env, stdio: ["ignore", "ignore", "inherit"], timeout: 120_000 });
  for (const g of [`USAGE ON SCHEMA public`, `SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public`, `USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public`]) await owner.query(`GRANT ${g} TO ${ROLE}`);
  const all = async (sql, p = []) => (await owner.query(sql, p)).rows;

  process.env.ITEMS_DATABASE_URL = dsn(true);
  const db = await import(`${D}/db/client.js`); itemsPool = db.itemsPool;
  const { SINGLE_TENANT_ID } = await import(`${D}/db/tenant-column.js`);
  const { currentTenant, withTenant } = await import(`${D}/org/tenant-context.js`);
  db.installTenantResolver(() => currentTenant()?.id ?? SINGLE_TENANT_ID);
  const { createRuntime } = await import(`${D}/agent-runtime/runtime.js`);
  const X = await import(`${D}/agent-runtime/examples.js`);
  const KEY = { kind: "workspace_key", provider: "anthropic" }, READY = { available: true, code: "ready", message: "", fix: null, until: null };
  const make = () => {
    const w = { policy: new X.FixedPolicy(), messenger: new X.MemoryMessenger(), exec: new X.FakeExecutor(), timers: 0 };
    //  진짜 타이머 — 요청이 끝난 뒤에 도는 일도 그 워크스페이스에서 도는지 본다.
    w.rt = createRuntime({ policy: () => w.policy, messenger: () => w.messenger, executor: w.exec, account: async () => ({ account: KEY, use: KEY, availability: READY }), isManager: async () => false, now: () => Date.now(),
      later: (fn, ms) => { w.timers++; setTimeout(() => { void fn().finally(() => w.timers--); }, ms); } });
    return w;
  };
  const w = make();
  const A = { id: X.W1, slug: "wa" }, B = { id: X.W2, slug: "wb" };
  const at = (t, fn) => withTenant(t, fn);
  const quiet = async () => { for (let i = 0; i < 400 && w.timers > 0; i++) await new Promise((r) => setTimeout(r, 10)); };

  const tables = (await all(`SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename IN ('org_agent_conversation','org_agent_inbound','org_agent_run','org_agent_run_segment','org_agent_run_input','org_agent_wait','org_agent_event','org_agent_account','org_model_account_state')`)).map((r) => r.tablename);
  const policed = (await all(`SELECT tablename FROM pg_policies WHERE policyname='tenant_isolation' AND tablename = ANY($1::text[])`, [tables])).map((r) => r.tablename);
  chk("T1 새 표 아홉 개 전부에 워크스페이스 정책이 걸렸다", tables.length === 9 && policed.length === 9, { tables, policed });

  const msg = (t, eventId, text) => X.inbound("message", { text }, { workspaceId: t.id, eventId });
  const [a, b] = await Promise.all([at(A, () => w.rt.receive(msg(A, "same", "가의 일"))), at(B, () => w.rt.receive(msg(B, "same", "나의 일")))]);
  await quiet();
  const runs = await all(`SELECT id, tenant_id, prompt, state FROM org_agent_run ORDER BY id`);
  chk("T2 같은 설치 · 대화 · 이벤트 번호여도 일이 각자 하나", a.status === "accepted" && b.status === "accepted" && a.runId !== b.runId && a.conversationId !== b.conversationId && runs.length === 2
    && runs.find((r) => r.prompt === "가의 일").tenant_id === A.id && runs.find((r) => r.prompt === "나의 일").tenant_id === B.id, { a, b, runs });
  chk("T5 나중에 도는 일도 제 워크스페이스에서 — 둘 다 떠서 돌고, 사건은 제 워크스페이스 번호를 단다", runs.every((r) => r.state === "running") && w.messenger.sent.length > 0
    && w.messenger.sent.every((s) => s.event.workspaceId === (s.event.runId === a.runId ? A.id : B.id) && s.target.workspaceId === s.event.workspaceId), runs);

  const peek = await at(B, async () => ({ ev: await w.rt.eventsSince(a.runId, 0), cancel: await w.rt.receive(X.inbound("cancel", {}, { workspaceId: B.id, eventId: "steal", targetRunId: a.runId })) }));
  const asked = await at(A, () => w.rt.askChoice(a.runId, { question: "어느 쪽?", options: [{ id: "a", label: "가" }, { id: "b", label: "나" }], multiple: false, allowText: false }));
  const pick = await at(B, () => w.rt.receive(X.inbound("choice", { waitId: asked.waitId, optionIds: ["a"] }, { workspaceId: B.id, eventId: "steal2" })));
  const cross = await at(B, () => w.rt.receive(msg(A, "x", "남의 워크스페이스로")));
  chk("T3 남의 실행 · 질문 · 사건은 번호를 알아도 안 보이고 못 만진다", peek.ev.length === 0 && peek.cancel.status === "refused" && pick.status === "refused" && cross.code === "wrong_workspace"
    && (await all(`SELECT cancel_requested_at FROM org_agent_run WHERE id=$1`, [a.runId.slice(1)]))[0].cancel_requested_at === null, { peek, pick, cross });

  w.exec.end(w.exec.of(a.runId)[0].ref, { status: "done", text: "가의 답" }); w.exec.end(w.exec.of(b.runId)[0].ref, { status: "done", text: "나의 답" });
  await at(B, () => w.rt.sweep()); await quiet();
  const mid = await all(`SELECT tenant_id, state, result_text FROM org_agent_run ORDER BY id`);
  chk("T4 정비는 제 워크스페이스 것만 끝낸다", mid.find((r) => r.tenant_id === B.id).result_text === "나의 답" && mid.find((r) => r.tenant_id === A.id).state === "running", mid);

  for (const [t, who] of [[A, "u1"], [B, "u2"]]) await at(t, () => itemsPool.query(`INSERT INTO org_agent_account(agent_key, account, chosen_by) VALUES ('liv', $1::jsonb, 'boss')`, [J({ kind: "member", provider: "anthropic", memberId: who })]));
  const seen = await at(B, async () => (await itemsPool.query(`SELECT account FROM org_agent_account`)).rows);
  chk("T6 같은 이름의 에이전트여도 실행 계정은 워크스페이스마다", seen.length === 1 && seen[0].account.memberId === "u2", seen);

  const stray = []; for (const tbl of tables) stray.push(...(await all(`SELECT '${tbl}' AS t FROM ${tbl} WHERE tenant_id = $1 LIMIT 1`, [SINGLE_TENANT_ID])));
  chk("T7 primary 로 샌 행이 없다", stray.length === 0, stray);
} catch (e) { chk("던지지 않는다", false, e?.stack ?? String(e)); }
finally { await itemsPool?.end().catch(() => {}); await owner?.end().catch(() => {}); await drop().catch(() => {}); await su.end(); }
console.log(`\n${pass} 통과 · ${fail} 실패`);
process.exit(fail || !pass ? 1 : 0);
