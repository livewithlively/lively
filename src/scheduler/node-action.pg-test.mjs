// 노드 작업(#6097 2차) — 큐 제약 · 기본 켬 · 손잡이 권한 · 크론 토글 · 울릴 때 판정 · 결과 되먹임 · 로그인 신호 제외의 DB 쪽.
//  실제 Postgres 필요(run-tests --pg 가 자동 수집).   npm run build && ITEMS_DATABASE_URL=... node src/scheduler/node-action.pg-test.mjs
//
//  이게 틀리면: 한 노드에 정리가 겹쳐 돌고, 사람이 지운 자동 정리가 재접속마다 되살아나고, 관리자가 남의 개인 컴퓨터에서 정리를 켜거나
//   돌리고, 정리 결과가 화면에 안 남고, 모든 노드 주인에게 «로그인 필요» 가 뜬다.
//
//  사양 엣지 표(순수 판정의 표는 node-action.test.ts)
//   Q1 같은 노드 노드 작업 둘째 → null · 다른 노드 → 됨 · 첫째가 끝나면 → 됨 · 인덱스에 tenant_id
//   Q2 위탁 슬롯 셈 — 노드 작업 running 은 세지 않는다(하네스 위탁만)
//   I1 정리 모르는 노드 → unsupported · 잡 없음 · 표시 없음
//   I2 정리 아는 노드 첫 알림 → installed · 잡 켜짐 · 의뢰자 주인 · enabled_by default · 30분
//   I3 두 번째 → already · 잡 한 벌
//   I4 사람이 잡을 지운 뒤 → already · 다시 안 생김
//   H1 개인 · 관리자 켜기 → 403 · 관리자 끄기 → 꺼짐 · 남 끄기 → 403
//   H2 개인 · 주인 켜기 + 기준 → 켜짐 · enabled_by 주인 · 기준 저장 · 목표<시작 → 400
//   H3 공유 · 관리자 켜기 → 켜짐
//   N1 지금 정리 — 정리 모르는 노드 → 409
//   N2 개인 · 관리자 미리보기 → 403 · 주인 미리보기 → 행(의뢰자 주인 · mode preview) · 둘째 → 409
//   N3 적용 — 남의 노드 계획 → 400 · 안 끝난 계획 → 400 · 끝난 내 계획 → 행(mode apply_plan · plan_task_id)
//   N4 보고 — 개인 노드 관리자 → 행(의뢰자 주인)
//   K1 크론 도구 — node_action 끄기만: 주인 → 꺼짐 · 남 켜기 → 403 · 주인이 params 바꾸기 → 400 · 관리자 끄기 → 꺼짐
//   F1 울릴 때 — 정리 모르는 노드 → skipped(node outdated) · 큐 0
//   F2 울릴 때 — 오프라인 → skipped · 큐 0
//   F3 울릴 때 — 온라인 → ok · 큐 1(cron 표식 · auto) · 대기 중 다시 → skipped(이미)
//   R1 결과 되먹임 — 노드 작업 종결 → 잡 last_summary.node_action(수치)
//   L1 로그인 신호 — 노드 작업 잡만 있으면 «이름 지정 레인» 아님 · 대조군(헤드리스 잡) → lane_names_me
import "../../scripts/test-apps-root.mjs";
import pg from "pg";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
const DB = "lively_pgt_node_action_6097";
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "pgt-6097-nodeact-"));
// 가상 노드의 정리 요청은 실제 하네스를 찾을 필요가 없다. 설치된 CLI가 개인 설정을 만들지 않게 한다.
process.env.LIVELY_HARNESS_BIN_DIR = TMP;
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
const { createNode } = await import(`${D}/node/store.js`);
const { createActionTask, runningCountByNode, markFinished } = await import(`${D}/node/task-store.js`);
const { ensureNodeActionDefaults, evictJobId } = await import(`${D}/scheduler/node-action-defaults.js`);
const { setNodeEvictAuto, runNodeActionNow } = await import(`${D}/scheduler/node-action-jobs.js`);
const { runNodeAction } = await import(`${D}/scheduler/actions/node-action.js`);
const { cronCapabilities } = await import(`${D}/capabilities/cron.js`);
const { headlessStatusFor } = await import(`${D}/org/credentials/headless-connect.js`);

let pass = 0, fail = 0;
process.on("unhandledRejection", (e) => { console.error(`FAIL 처리되지 않은 거절 — ${e?.message ?? e}`); process.exit(1); });
const chk = (n, c, why) => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${typeof why === "string" ? why : JSON.stringify(why ?? "")}`); } };
const one = async (sql, args = []) => (await itemsPool.query(sql, args)).rows[0];
const all = async (sql, args = []) => (await itemsPool.query(sql, args)).rows;
const OWNER = "na-owner", OTHER = "na-other", ADMIN = "na-admin";
const U = (id, admin = false) => ({ userId: id, scopes: ["memory", ...(admin ? ["admin"] : [])] });
const CAPS = ["runWork", "runAction", "actionArtifact", "action:storage.evict@1", "action:storage.report@1"];
/** 던지면 { ok:false, status } 로 접는다(HttpError 의 status 를 본다). */
const tryit = async (fn) => { try { return { ok: true, out: await fn() }; } catch (e) { return { ok: false, status: e?.status ?? e?.statusCode ?? 500, message: e?.message }; } };
const cap = (name) => cronCapabilities.find((c) => c.name === name);
const cron = (name, input, user) => tryit(() => cap(name).handler(input, user, { actor: user.userId }));
const job = (id) => one(`SELECT id, action, params, enabled, interval_sec, last_summary FROM org_cron WHERE id=$1`, [id]);
const actionRows = (node) => all(`SELECT id, status, requester, requester_session, prompt, flags FROM org_task WHERE node_pref=$1 AND exec_profile='action' ORDER BY id`, [node]);
const clearActions = () => itemsPool.query(`UPDATE org_task SET status='canceled', finished_at=now() WHERE exec_profile='action' AND status IN ('queued','running')`);

try {
  await upsertMember({ id: OWNER, display_name: "주인", state: "active", scopes: ["memory"] }, "pgt");
  await upsertMember({ id: OTHER, display_name: "남", state: "active", scopes: ["memory"] }, "pgt");
  await upsertMember({ id: ADMIN, display_name: "관리자", state: "active", scopes: ["memory", "admin"] }, "pgt");
  await createNode({ id: "pc-owner", owner: OWNER }, "pgt");                  // 개인 노드
  await createNode({ id: "mini-shared", owner: OWNER, shared: true }, "pgt");  // 공유 노드
  await createNode({ id: "pc-old", owner: OWNER }, "pgt");                    // 옛 kit(정리 모름)

  // ── Q1 · Q2 ────────────────────────────────────────────────────────────────
  const mk = (node) => createActionTask({ requester: OWNER, requesterSession: null, nodeId: node, action: "storage.evict", params: { v: 1, mode: "auto" } });
  const a1 = await mk("pc-owner");
  // #6472 이미 남은 정리 터미널도 목록에서 제외한다. 같은 이름을 붙인 사람 세션은 남는다.
  const { insertDiscoveredSessionState, listSessionStatesForDisplay, getSessionStates } = await import(`${D}/sessions/session-state.js`);
  const ids = ["box-6472-machine", "box-6472-person"];
  for (const [i, id] of ids.entries()) {
    await insertDiscoveredSessionState({ id, owner: OWNER, harness: i ? "shell" : "action", label: "노드 작업 storage.evict #21099",
      node_id: "pc-owner", root_key: null, subpath: null, dir: "/tmp", created: 1000, flags: {}, invites: [] });
  }
  const shown = (await listSessionStatesForDisplay()).map(s => s.id);
  chk("S1 정리 이력은 보존하되 세션 목록에는 일반 셸만", (await getSessionStates(ids)).size === 2 && !shown.includes(ids[0]) && shown.includes(ids[1]), shown);
  const a2 = await mk("pc-owner");
  const b1 = await mk("mini-shared");
  chk("Q1 같은 노드 둘째 → null · 다른 노드 → 됨", !!a1 && a2 === null && !!b1, { a1: !!a1, a2, b1: !!b1 });
  await itemsPool.query(`UPDATE org_task SET status='done', finished_at=now() WHERE id=$1`, [a1.id]);
  const a3 = await mk("pc-owner");
  chk("Q1 첫째가 끝나면 → 됨", !!a3);
  const idx = await one(`SELECT indexdef FROM pg_indexes WHERE indexname='org_task_action_node_uniq'`);
  chk("Q1 인덱스에 tenant_id", /tenant_id/.test(idx?.indexdef ?? ""), idx?.indexdef);
  await itemsPool.query(`UPDATE org_task SET status='running', node_id='pc-owner' WHERE id=$1`, [a3.id]);
  await itemsPool.query(`INSERT INTO org_task(requester, prompt, harness, status, node_id) VALUES($1,'p','claude','running','pc-owner')`, [OWNER]);
  const counts = await runningCountByNode();
  chk("Q2 위탁 슬롯 셈 — 노드 작업 running 은 세지 않는다", counts.get("pc-owner") === 1, Object.fromEntries(counts));
  await itemsPool.query(`UPDATE org_task SET status='done', finished_at=now() WHERE status IN ('queued','running')`);

  // ── I1~I4 ──────────────────────────────────────────────────────────────────
  const i1 = await ensureNodeActionDefaults("pc-old", ["runWork"]);
  const old = await one(`SELECT action_defaults_at FROM org_node WHERE id='pc-old'`);
  chk("I1 정리 모르는 노드 → unsupported · 잡 없음 · 표시 없음", i1 === "unsupported" && !(await job(evictJobId("pc-old"))) && old.action_defaults_at === null, { i1, old });
  const i2 = await ensureNodeActionDefaults("pc-owner", CAPS);
  const j2 = await job(evictJobId("pc-owner"));
  chk("I2 첫 알림 → installed · 켜짐 · 의뢰자 주인 · default · 30분",
    i2 === "installed" && j2?.enabled === true && j2.params.requester === OWNER && j2.params.enabled_by === "default" && j2.interval_sec === 1800 && j2.action === "node_action",
    { i2, j2 });
  const i3 = await ensureNodeActionDefaults("pc-owner", CAPS);
  const n3 = await one(`SELECT count(*)::int AS n FROM org_cron WHERE action='node_action' AND params->>'node'='pc-owner'`);
  chk("I3 두 번째 → already · 한 벌", i3 === "already" && n3.n === 1, { i3, n3 });
  await ensureNodeActionDefaults("mini-shared", CAPS);
  await itemsPool.query(`DELETE FROM org_cron WHERE id=$1`, [evictJobId("mini-shared")]);
  const i4 = await ensureNodeActionDefaults("mini-shared", CAPS);
  chk("I4 사람이 지운 뒤 → already · 다시 안 생김", i4 === "already" && !(await job(evictJobId("mini-shared"))), i4);

  // ── H1~H3 ──────────────────────────────────────────────────────────────────
  let r = await tryit(() => setNodeEvictAuto({ nodeId: "pc-owner", actor: ADMIN, admin: true, enable: true, thresholds: { pressure_free_gb: 5 } }));
  chk("H1 개인 · 관리자 켜기·기준 → 403", !r.ok && r.status === 403, r);
  r = await tryit(() => setNodeEvictAuto({ nodeId: "pc-owner", actor: ADMIN, admin: true, enable: false }));
  chk("H1 개인 · 관리자 끄기 → 꺼짐", r.ok && (await job(evictJobId("pc-owner"))).enabled === false, r);
  r = await tryit(() => setNodeEvictAuto({ nodeId: "pc-owner", actor: OTHER, admin: false, enable: false }));
  chk("H1 개인 · 남 끄기 → 403", !r.ok && r.status === 403, r);
  r = await tryit(() => setNodeEvictAuto({ nodeId: "pc-owner", actor: OWNER, admin: false, enable: true, thresholds: { pressure_free_gb: 15, target_free_gb: 30, idle_days: 5 } }));
  let jj = await job(evictJobId("pc-owner"));
  chk("H2 주인 켜기 + 기준 → 켜짐 · enabled_by 주인 · 기준",
    r.ok && jj.enabled === true && jj.params.enabled_by === OWNER && jj.params.pressure_free_gb === 15 && jj.params.target_free_gb === 30 && jj.params.idle_days === 5 && jj.params.requester === OWNER, { r, jj });
  r = await tryit(() => setNodeEvictAuto({ nodeId: "pc-owner", actor: OWNER, admin: false, thresholds: { pressure_free_gb: 30, target_free_gb: 10 } }));
  chk("H2 목표 < 시작 → 400", !r.ok && r.status === 400, r);
  r = await tryit(() => setNodeEvictAuto({ nodeId: "mini-shared", actor: ADMIN, admin: true, enable: true }));
  chk("H3 공유 · 관리자 켜기 → 켜짐(지운 잡을 다시 만든다)", r.ok && (await job(evictJobId("mini-shared")))?.enabled === true, r);

  // ── N1~N4 ──────────────────────────────────────────────────────────────────
  r = await tryit(() => runNodeActionNow({ nodeId: "pc-owner", actor: OWNER, admin: false, kind: "preview" }));
  chk("N1 정리 모르는 노드(능력 미보고) → 409", !r.ok && r.status === 409, r);
  await itemsPool.query(`UPDATE org_node SET agent_caps=$2 WHERE id=ANY($1::text[])`, [["pc-owner", "mini-shared"], CAPS]);
  r = await tryit(() => runNodeActionNow({ nodeId: "pc-owner", actor: ADMIN, admin: true, kind: "preview" }));
  chk("N2 개인 · 관리자 미리보기 → 403", !r.ok && r.status === 403, r);
  r = await tryit(() => runNodeActionNow({ nodeId: "pc-owner", actor: OWNER, admin: false, kind: "preview" }));
  let rows = await actionRows("pc-owner");
  const pv = rows.at(-1);
  chk("N2 주인 미리보기 → 행(의뢰자 주인 · preview · 기준 idle_days 실음)",
    r.ok && pv?.requester === OWNER && JSON.parse(pv.prompt).mode === "preview" && JSON.parse(pv.prompt).idle_days === 5 && pv.flags.action === "storage.evict", { r, pv });
  r = await tryit(() => runNodeActionNow({ nodeId: "pc-owner", actor: OWNER, admin: false, kind: "preview" }));
  chk("N2 대기 중 둘째 → 409", !r.ok && r.status === 409, r);
  const otherPlan = await createActionTask({ requester: OWNER, requesterSession: null, nodeId: "mini-shared", action: "storage.evict", params: { v: 1, mode: "preview" } });
  await itemsPool.query(`UPDATE org_task SET status='done', node_id='mini-shared', finished_at=now() WHERE id=$1`, [otherPlan.id]);
  await clearActions();
  r = await tryit(() => runNodeActionNow({ nodeId: "pc-owner", actor: OWNER, admin: false, kind: "apply_plan", planTaskId: otherPlan.id }));
  chk("N3 남의 노드 계획 → 400", !r.ok && r.status === 400, r);
  r = await tryit(() => runNodeActionNow({ nodeId: "pc-owner", actor: OWNER, admin: false, kind: "apply_plan", planTaskId: pv.id }));
  chk("N3 안 끝난(취소된) 계획 → 400", !r.ok && r.status === 400, r);
  await itemsPool.query(`UPDATE org_task SET status='done', node_id='pc-owner' WHERE id=$1`, [pv.id]);
  r = await tryit(() => runNodeActionNow({ nodeId: "pc-owner", actor: OWNER, admin: false, kind: "apply_plan", planTaskId: pv.id }));
  rows = await actionRows("pc-owner");
  const ap = JSON.parse(rows.at(-1).prompt);
  chk("N3 끝난 내 계획 → 행(apply_plan · plan_task_id) · 작업 번호는 숫자", r.ok && ap.mode === "apply_plan" && ap.plan_task_id === Number(pv.id) && r.out.task_id === Number(rows.at(-1).id), { r, ap });
  await clearActions();
  r = await tryit(() => runNodeActionNow({ nodeId: "pc-owner", actor: ADMIN, admin: true, kind: "report" }));
  rows = await actionRows("pc-owner");
  chk("N4 보고 — 개인 노드 관리자 → 행(의뢰자 주인 · storage.report)", r.ok && rows.at(-1).requester === OWNER && rows.at(-1).flags.action === "storage.report", { r, last: rows.at(-1) });
  await clearActions();

  // ── K1 ─────────────────────────────────────────────────────────────────────
  const JID = evictJobId("pc-owner");
  r = await cron("cron_set", { id: JID, enabled: false }, U(OWNER));
  chk("K1 주인 끄기만 → 꺼짐", r.ok && (await job(JID)).enabled === false, r);
  r = await cron("cron_set", { id: JID, enabled: true }, U(OTHER));
  chk("K1 남 켜기 → 403", !r.ok && r.status === 403, r);
  r = await cron("cron_set", { id: JID, params: { node: "pc-owner", action_key: "storage.evict", pressure_free_gb: 1 } }, U(OWNER));
  chk("K1 주인이 params 바꾸기 → 400", !r.ok && r.status === 400, r);
  r = await cron("cron_set", { id: JID, enabled: true }, U(OWNER));
  r = await cron("cron_set", { id: JID, enabled: false }, U(ADMIN, true));
  chk("K1 관리자 끄기 → 꺼짐", r.ok && (await job(JID)).enabled === false, r);

  // ── F1~F3 · R1 ─────────────────────────────────────────────────────────────
  const fire = (node, id) => runNodeAction({ node, action_key: "storage.evict", requester: OWNER, enabled_by: "default" }, { id, run_once: false });
  await itemsPool.query(`UPDATE org_node SET last_seen=now() WHERE id='pc-old'`);   // 온라인이어야 능력 판정까지 간다(오프라인이 먼저다)
  let f = await fire("pc-old", "jf-old");
  chk("F1 정리 모르는 노드 → skipped(node outdated) · 큐 0", f.status === "skipped" && /node outdated/.test(f.summary.skipped) && (await actionRows("pc-old")).length === 0, f);
  await itemsPool.query(`UPDATE org_node SET last_seen=NULL WHERE id='pc-owner'`);
  f = await fire("pc-owner", "jf-1");
  chk("F2 오프라인 → skipped · 큐 0", f.status === "skipped" && (await actionRows("pc-owner")).filter((x) => x.status === "queued").length === 0, f);
  await itemsPool.query(`UPDATE org_node SET last_seen=now() WHERE id='pc-owner'`);
  f = await fire("pc-owner", "jf-1");
  rows = (await actionRows("pc-owner")).filter((x) => x.status === "queued");
  chk("F3 온라인 → ok · 큐 1(cron 표식 · auto)", f.status === "ok" && rows.length === 1 && rows[0].requester_session === "cron:jf-1" && JSON.parse(rows[0].prompt).mode === "auto", { f, rows });
  const f2 = await fire("pc-owner", "jf-1");
  chk("F3 대기 중 다시 → skipped(이미)", f2.status === "skipped" && /이미/.test(f2.summary.skipped), f2);
  await itemsPool.query(`INSERT INTO org_cron(id, action, params, interval_sec) VALUES('jf-1','node_action',$1,1800)`, [JSON.stringify({ node: "pc-owner", action_key: "storage.evict" })]);
  await markFinished(rows[0].id, true, { summary: JSON.stringify({ type: "result", v: 1, ok: true, outcome: "done", freed_bytes: 3e9, shortfall_bytes: 1e9, worktree: "/x" }) });
  const jf = await job("jf-1");
  const na = jf?.last_summary?.node_action;
  chk("R1 결과 되먹임 → last_summary.node_action(수치 · 경로 없음)", na?.outcome === "done" && na.freed_bytes === 3e9 && na.shortfall_bytes === 1e9 && !JSON.stringify(na).includes("/x"), jf?.last_summary);

  // ── L1 ─────────────────────────────────────────────────────────────────────
  const reasonOf = async () => (await headlessStatusFor({ memberId: OWNER, isAdmin: false })).harnesses.find((h) => h.key === "claude")?.need_reason;
  await itemsPool.query(`UPDATE org_cron SET enabled=true, params = params || $2::jsonb WHERE id=$1`, [JID, JSON.stringify({ requester: OWNER })]);
  const l1 = await reasonOf();
  chk("L1 노드 작업 잡만 → «이름 지정 레인» 아님", l1 !== "lane_names_me" && typeof l1 === "string", l1);
  await itemsPool.query(`INSERT INTO org_cron(id, action, params, interval_sec, enabled) VALUES('jl-h','agent_headless',$1,3600,true)`, [JSON.stringify({ prompt: "p", requester: OWNER })]);
  const l2 = await reasonOf();
  chk("L1 대조군 — 헤드리스 잡에 이름 → lane_names_me", l2 === "lane_names_me", l2);

  // 같은 자동 정리 번호로 두 번 조회하는 사이에 담당자가 달라진 경우.
  const oldQuery = itemsPool.query;
  let changed = false;
  try {
    itemsPool.query = async function (...args) {
      const result = await oldQuery.apply(this, args);
      if (!changed && args[1]?.[0]===JID && /SELECT[\s\S]+FROM org_cron WHERE id=\$1/.test(args[0])) {
        changed = true;
        await oldQuery.call(this,"UPDATE org_cron SET params=params || $2::jsonb WHERE id=$1",[JID, { requester: OTHER }]);
      }
      return result;
    };
    r = await cron("cron_set", { id:JID, enabled:false }, U(OWNER));
  } finally { itemsPool.query = oldQuery; }
  const replacement = await job(JID);
  chk("L2 정리 예약의 담당이 바뀌면 새 담당의 예약을 끄거나 덮어쓰지 않는다",
    changed && r.status===409 && replacement.enabled && replacement.params.requester===OTHER, r.status);

  // 예전에 일반 예약이 정리 전용 번호를 먼저 차지한 경우도 새 정리 예약으로 쓰지 않는다.
  await itemsPool.query("UPDATE org_cron SET action='metric_measure',enabled=false,params=$2 WHERE id=$1",[JID, { requester: OTHER }]);
  r = await tryit(() => setNodeEvictAuto({ nodeId:"pc-owner", actor:OWNER, admin:false, enable:true }));
  const unrelated = await job(JID);
  chk("L3 다른 작업이 같은 번호를 쓰면 자동 정리를 켜도 그 작업을 활성화하지 않는다",
    r.status===409 && !unrelated.enabled && unrelated.params.requester===OTHER, r.status);
} finally {
  await itemsPool.end().catch(() => {});
  await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => {});
  await su.end().catch(() => {});
  fs.rmSync(TMP, { recursive: true, force: true });
}
console.log(`\n${pass} pass · ${fail} fail`);
process.exit(fail ? 1 : 0);
