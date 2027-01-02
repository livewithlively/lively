// 노드 지정 잡(#6097) — cron_set · cron_run_now · cron_delete 손잡이 · 울릴 때 판정 · 공유 해제 전이 · 노드 삭제 정리의 DB 쪽.
//  실제 Postgres 필요(run-tests --pg 가 자동 수집).   npm run build && ITEMS_DATABASE_URL=... node src/scheduler/node-pin.pg-test.mjs
//
//  이게 틀리면: 남이 내 개인 컴퓨터에 내 이름으로 잡을 걸거나 돌리거나 지우고, 공유를 끈 뒤에도 남이 켠 잡이 내 PC 에서 계속 돌고,
//   지운 노드의 잡이 주기마다 실패하며, 배정 불가 잡이 큐에서 10분씩 썩는다.
//
//  사양 엣지 표(행 = 확인 하나 이상 · 순수 판정의 표는 node-pin.test.ts)
//   S1 개인 노드 · 주인 저장 → 저장됨 · requester=주인 · enabled_by=주인(주입한 enabled_by 는 버린다)
//   S2 개인 노드 · 남이 저장 → 403 · 행 없음
//   S3 개인 노드 · 주인이 남을 의뢰자로 → 400
//   S4 개인 노드 잡 · 관리자가 «끄기만»(enabled:false 한 칸) → 꺼짐 · 관리자가 다른 칸까지 → 403
//   S5 개인 노드 잡 · 남이 run_now → 403 · 남이 delete → 403 · 관리자 delete → 지워짐
//   S6 공유 노드 · 남 · 리스 없음 → 400 · 주인 · codex · 리스 없음 → 저장됨
//   S7 node_action — cron_set 생성 400 · nodeact- id 신규 400
//   S8 하네스 빈 값 → 400 · 노드가 선언하지 않은 하네스 → 400
//   F1 울릴 때 — 노드 오프라인(연결 없음 · last_seen 없음) · 주기 → skipped · 1회성 → deferred · 큐에 행 없음
//   F2 울릴 때 — 의뢰자 ≠ 주인(DB 를 손으로 바꿈) → error · 큐에 행 없음
//   F3 울릴 때 — 온라인(last_seen 방금) → 큐에 행 · node_pref = 그 노드 · requester = 주인
//   U1 공유 해제 → 주인이 켜지 않은 잡(enabled_by ≠ 주인) 꺼짐 · 주인 잡 유지 · 의뢰자 ≠ 주인 잡 꺼짐 · 그 잡의 대기 위탁 취소
//   D1 노드 삭제 정리 → node_action 잡 지워짐 · agent_headless 잡 꺼짐 · node_pref 대기 위탁 취소
import "../../scripts/test-apps-root.mjs";
import pg from "pg";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
const DB = "lively_pgt_node_pin_6097";
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "pgt-6097-nodepin-"));
process.env.TERMINAL_ROOT_PERSONAL = path.join(TMP, "personal");
process.env.TERMINAL_ROOT_SHARED = path.join(TMP, "shared");
process.env.CONNECTOR_SECRET_KEY ??= "pgt-only-key-not-for-prod-0123456789abcdef";
const dsnFor = (db) => { const u = new URL(BASE); u.pathname = "/" + db; return u.toString(); };
const su = new pg.Client({ connectionString: BASE }); await su.connect();
await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
await su.query(`CREATE DATABASE ${DB}`);
process.env.ITEMS_DATABASE_URL = dsnFor(DB);
for (const k of ["LIVELY_APP_DDL_DATABASE_URL", "LIVELY_OWNER_DATABASE_URL", "LIVELY_APP_DB_ROLE", "LIVELY_APP_TABLE_FUSE", "EMBEDDINGS_PROVIDER", "MCP_SESSIONED"]) delete process.env[k];

const D = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
const { initAllSchemas } = await import(`${D}/boot/schemas.js`);
await initAllSchemas({ quiet: true });
const { itemsPool } = await import(`${D}/db/client.js`);
const { upsertMember } = await import(`${D}/org/store/members.js`);
const { createNode, setNodeShared } = await import(`${D}/node/store.js`);
const { cronCapabilities } = await import(`${D}/capabilities/cron.js`);
const { runAgentHeadless } = await import(`${D}/scheduler/actions/agent.js`);
const { disablePinnedJobsOnUnshare, cleanupJobsOfDeletedNode } = await import(`${D}/scheduler/node-pin-store.js`);

let pass = 0, fail = 0;
process.on("unhandledRejection", (e) => { console.error(`FAIL 처리되지 않은 거절 — ${e?.message ?? e}`); process.exit(1); });
const chk = (n, c, why) => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${typeof why === "string" ? why : JSON.stringify(why ?? "")}`); } };
const one = async (sql, args = []) => (await itemsPool.query(sql, args)).rows[0];
const all = async (sql, args = []) => (await itemsPool.query(sql, args)).rows;
const cap = (name) => cronCapabilities.find((c) => c.name === name);
const OWNER = "np-owner", OTHER = "np-other", ADMIN = "np-admin";
const U = (id, admin = false) => ({ userId: id, scopes: ["memory", ...(admin ? ["admin"] : [])] });
/** 핸들러를 부르고 { ok, status, out } 로 접는다(HttpError 의 status 를 본다). */
async function call(name, input, user) {
  try { return { ok: true, out: await cap(name).handler(input, user, { actor: user.userId }) }; }
  catch (e) { return { ok: false, status: e?.status ?? e?.statusCode ?? 500, message: e?.message }; }
}
const job = (id) => one(`SELECT id, action, params, enabled FROM org_cron WHERE id=$1`, [id]);
const tasksOf = (jobId) => all(`SELECT id, status, node_pref, requester FROM org_task WHERE split_part(requester_session,'#',1) = $1 ORDER BY id`, [`cron:${jobId}`]);

try {
  await upsertMember({ id: OWNER, display_name: "주인", state: "active", scopes: ["memory"] }, "pgt");
  await upsertMember({ id: OTHER, display_name: "남", state: "active", scopes: ["memory"] }, "pgt");
  await upsertMember({ id: ADMIN, display_name: "관리자", state: "active", scopes: ["memory", "admin"] }, "pgt");
  await createNode({ id: "pc-owner", owner: OWNER }, "pgt");                 // 개인 노드
  await createNode({ id: "mini-shared", owner: OWNER, shared: true }, "pgt"); // 공유 노드
  await itemsPool.query(`UPDATE org_node SET agent_harnesses = ARRAY['claude','codex','shell'] WHERE id IN ('pc-owner','mini-shared')`);

  await itemsPool.query(`INSERT INTO agent(key, name, sponsor_member, created_by, stage) VALUES('np-helper', '담당', $1, $1, 'working')`, [OWNER]);

  const base = (over = {}) => ({ action: "agent_headless", interval_sec: 3600, params: { prompt: "p", node: "pc-owner", harness: "claude", agent_key: "np-helper", ...over } });

  // S1
  let r = await call("cron_set", { id: "np-s1", ...base({ enabled_by: OTHER }) }, U(OWNER));
  let j = await job("np-s1");
  chk("S1 주인 저장 → 저장됨", r.ok && !!j, r.message);
  chk("S1 requester=주인", j?.params?.requester === OWNER, j?.params);
  chk("S1 enabled_by=주인(주입값 버림)", j?.params?.enabled_by === OWNER, j?.params);

  // S2
  r = await call("cron_set", { id: "np-s2", ...base() }, U(OTHER));
  chk("S2 남이 개인 노드에 저장 → 403", !r.ok && r.status === 403, r);
  chk("S2 행 없음", !(await job("np-s2")));

  // S3
  r = await call("cron_set", { id: "np-s3", ...base({ requester: OTHER }) }, U(OWNER));
  chk("S3 주인이 남을 의뢰자로 → 400", !r.ok && r.status === 400, r);

  // S4
  r = await call("cron_set", { id: "np-s1", enabled: false }, U(ADMIN, true));
  chk("S4 관리자 «끄기만» → 꺼짐", r.ok && (await job("np-s1"))?.enabled === false, r);
  r = await call("cron_set", { id: "np-s1", enabled: false, label: "바꿈" }, U(ADMIN, true));
  chk("S4 관리자가 다른 칸까지 → 403", !r.ok && r.status === 403, r);
  r = await call("cron_set", { id: "np-s1", enabled: true }, U(OWNER));
  chk("S4 주인이 다시 켬 → 켜짐", r.ok && (await job("np-s1"))?.enabled === true, r);

  // S5
  r = await call("cron_run_now", { id: "np-s1" }, U(OTHER));
  chk("S5 남이 run_now → 403", !r.ok && r.status === 403, r);
  r = await call("cron_delete", { id: "np-s1" }, U(OTHER));
  chk("S5 남이 delete → 403", !r.ok && r.status === 403, r);
  await call("cron_set", { id: "np-s5", ...base() }, U(OWNER));
  r = await call("cron_delete", { id: "np-s5" }, U(ADMIN, true));
  chk("S5 관리자 delete → 지워짐", r.ok && !(await job("np-s5")), r);

  // S6
  r = await call("cron_set", { id: "np-s6a", ...base({ node: "mini-shared" }) }, U(OTHER));
  chk("S6 공유 노드 · 남 · 리스 없음 → 400", !r.ok && r.status === 400, r);
  r = await call("cron_set", { id: "np-s6b", ...base({ node: "mini-shared", harness: "codex" }) }, U(OWNER));
  chk("S6 공유 노드 · 주인 · codex · 리스 없음 → 저장됨", r.ok && !!(await job("np-s6b")), r);

  // S7
  r = await call("cron_set", { id: "np-s7", action: "node_action", params: { node: "pc-owner" } }, U(ADMIN, true));
  chk("S7 node_action 생성 → 400", !r.ok && r.status === 400, r);
  r = await call("cron_set", { id: "nodeact-abc", action: "agent_headless", params: { prompt: "p" } }, U(ADMIN, true));
  chk("S7 nodeact- id 신규 → 400", !r.ok && r.status === 400, r);

  // S8
  r = await call("cron_set", { id: "np-s8a", ...base({ harness: "" }) }, U(OWNER));
  chk("S8 하네스 빈 값 → 400", !r.ok && r.status === 400, r);
  r = await call("cron_set", { id: "np-s8b", ...base({ harness: "grok" }) }, U(OWNER));
  chk("S8 노드가 선언하지 않은 하네스 → 400", !r.ok && r.status === 400, r);

  // F1 — 오프라인(이 프로세스엔 노드 연결이 없고 last_seen 도 없다)
  await itemsPool.query(`UPDATE org_node SET last_seen = NULL WHERE id='pc-owner'`);
  j = await job("np-s1");
  let res = await runAgentHeadless(j.params, "np-s1", OWNER, { run_once: false });
  chk("F1 오프라인 · 주기 → skipped", res.status === "skipped", res);
  res = await runAgentHeadless(j.params, "np-s1", OWNER, { run_once: true });
  chk("F1 오프라인 · 1회성 → deferred", res.status === "deferred", res);
  chk("F1 큐에 행 없음", (await tasksOf("np-s1")).length === 0);

  // F2 — 의뢰자를 손으로 바꾼 행(옛 데이터 · 우회 시도)
  res = await runAgentHeadless({ ...j.params, requester: OTHER }, "np-s1", OWNER, { run_once: false });
  chk("F2 의뢰자 ≠ 주인 → error", res.status === "error", res);
  chk("F2 큐에 행 없음", (await tasksOf("np-s1")).length === 0);

  // F3 — 온라인(last_seen 방금)
  await itemsPool.query(`UPDATE org_node SET last_seen = now() WHERE id='pc-owner'`);
  res = await runAgentHeadless(j.params, "np-s1", OWNER, { run_once: false });
  const t3 = await tasksOf("np-s1");
  chk("F3 온라인 → 큐에 행", t3.length === 1, { res, t3 });
  chk("F3 node_pref = 그 노드 · requester = 주인", t3[0]?.node_pref === "pc-owner" && t3[0]?.requester === OWNER, t3[0]);

  // U1 — 공유 해제 전이
  await itemsPool.query(`INSERT INTO org_cron(id, label, action, params, interval_sec, enabled) VALUES
    ('np-u-owner', 'u', 'agent_headless', $1::jsonb, 3600, true),
    ('np-u-other', 'u', 'agent_headless', $2::jsonb, 3600, true),
    ('np-u-req',   'u', 'agent_headless', $3::jsonb, 3600, true)`,
    [JSON.stringify({ prompt: "p", node: "mini-shared", harness: "claude", requester: OWNER, enabled_by: OWNER }),
     JSON.stringify({ prompt: "p", node: "mini-shared", harness: "claude", requester: OWNER, enabled_by: OTHER }),
     JSON.stringify({ prompt: "p", node: "mini-shared", harness: "claude", requester: OTHER, enabled_by: OWNER })]);
  await itemsPool.query(`INSERT INTO org_task(requester, requester_session, prompt, node_pref) VALUES ($1, 'cron:np-u-other', 'p', 'mini-shared')`, [OWNER]);
  await setNodeShared("mini-shared", false);
  const off = await disablePinnedJobsOnUnshare("mini-shared", OWNER);
  chk("U1 주인이 켜지 않은 잡 꺼짐", (await job("np-u-other"))?.enabled === false && off.includes("np-u-other"), off);
  chk("U1 의뢰자 ≠ 주인 잡 꺼짐", (await job("np-u-req"))?.enabled === false, off);
  chk("U1 주인이 켠 주인 잡 유지", (await job("np-u-owner"))?.enabled === true, off);
  chk("U1 꺼진 잡의 대기 위탁 취소", (await tasksOf("np-u-other"))[0]?.status === "canceled", await tasksOf("np-u-other"));

  // D1 — 노드 삭제 정리
  await itemsPool.query(`INSERT INTO org_cron(id, label, action, params, interval_sec, enabled) VALUES
    ('nodeact-d1', 'd', 'node_action', $1::jsonb, 1800, true)`, [JSON.stringify({ node: "pc-owner", action_key: "storage.evict", requester: OWNER, enabled_by: "default" })]);
  await itemsPool.query(`INSERT INTO org_task(requester, requester_session, prompt, node_pref) VALUES ($1, 'manual', 'p', 'pc-owner')`, [OWNER]);
  const cl = await cleanupJobsOfDeletedNode("pc-owner");
  chk("D1 node_action 잡 지워짐", !(await job("nodeact-d1")) && cl.deleted.includes("nodeact-d1"), cl);
  chk("D1 agent_headless 잡 꺼짐", (await job("np-s1"))?.enabled === false && cl.disabled.includes("np-s1"), cl);
  chk("D1 node_pref 대기 위탁 취소", (await all(`SELECT status FROM org_task WHERE node_pref='pc-owner' AND status='queued'`)).length === 0, cl);
} finally {
  await itemsPool.end().catch(() => {});
  await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => {});
  await su.end().catch(() => {});
  fs.rmSync(TMP, { recursive: true, force: true });
}
console.log(`\n${pass} pass · ${fail} fail`);
process.exit(fail ? 1 : 0);
