// 되풀이해 읽는 세 목록(세션 · 앱 창 · 하네스 자산)이 종전처럼 전부 읽은 것과 같은 답을 주는지 실제 Postgres 로 잰다 (#6887).
//    npm run build && ITEMS_DATABASE_URL=<버려도 되는 DB, 슈퍼유저> node src/sessions/list-reads.pg-test.mjs
//
//  이게 틀리면: 세션 목록의 이름 · 시킨 말 · 실행 모드가 틀리게 붙고, 앱 창의 차례가 바뀌고, 고친 스킬이 구성원 컴퓨터에 옛 본문으로 깔린다.
//   S1 목록용 행의 모든 칸이 getSessionStates 와 같다(현재 · 이어진 · 정리 작업 행)     S2 이어진 행은 현재 행에 없고, 찾으면 준다 · 없는 id 는 없다
//   S3 시킨 말 · 이름 · 대화 uuid 를 적은 직후의 목록에 바로 보인다                    S4 표시용 목록은 종전 조회와 같은 행 · 최근 순
//   L1 실제 응답(GET /api/ui/terminal/sessions)에 도는 세션 · 지난 세션 · 위탁 세션의 값이 실리고, 이어진 옛 세션은 빠진다
//   L2 시작하지 못하고 셸만 남은 세션은 떠 있어도 «꺼짐» 으로 나간다(#6999). 그 뒤에 일했으면 컴퓨터가 보고한 대로 나간다
//   I1 앱 창 목록이 종전 조회와 같은 줄 · 같은 차례(마이크로초 차이까지)                 I2 연 창 · 닫은 창 · 고친 창이 바로 보인다
//   W1 세션과 앱 창의 기억은 워크스페이스마다 따로다
//   H1 자산 목록이 종전 조회와 같다                                                  H2 두 번째부터 본문을 다시 받지 않는다
//   H3 본문을 고치면(판 번호 · 지문 칸을 안 고쳐도) 새 본문이 나온다                     H4 줄과 본문 사이에 본문이 바뀌어도 맞는 짝이 나온다
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import express from "express";
import pg from "pg";
import { WebSocket } from "ws";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
const DB = "lively_pgt_list_reads_6887";
const su = new pg.Client({ connectionString: BASE }); await su.connect();
await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
await su.query(`CREATE DATABASE ${DB}`);
const url = new URL(BASE); url.pathname = "/" + DB; process.env.ITEMS_DATABASE_URL = url.toString();
process.env.CONNECTOR_SECRET_KEY ??= "pgt-only-key-not-for-prod-0123456789abcdef";
for (const k of ["LIVELY_APP_DDL_DATABASE_URL", "LIVELY_OWNER_DATABASE_URL", "LIVELY_APP_DB_ROLE", "EMBEDDINGS_PROVIDER"]) delete process.env[k];

// 보낸 문장을 적는다 — 본문을 다시 받았는지, 어느 문장 뒤에 끼어들지를 이것으로 안다.
const sent = []; let after = null, hold = null;
const q0 = pg.Client.prototype.query;
pg.Client.prototype.query = function (...a) {
  const text = typeof a[0] === "string" ? a[0] : String(a[0]?.text ?? "");
  sent.push(text);
  const hook = after;
  if (hold && this !== su && this !== db && hold.when(text)) {   // DB 는 지금 읽고, 답만 붙잡아 둔다
    const { until, arrived } = hold, done = a.pop(); hold = null;
    return q0.apply(this, [...a, (...r) => { arrived(); until.then(() => done(...r)); }]);
  }
  if (hook && this !== su && this !== db && hook.when(text)) { after = null; hook.run().then(() => q0.apply(this, a)); return undefined; }
  return q0.apply(this, a);
};
const db = new pg.Client({ connectionString: process.env.ITEMS_DATABASE_URL }); await db.connect();

const D = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
const { initAllSchemas } = await import(`${D}/boot/schemas.js`);
await initAllSchemas({ quiet: true });
const { itemsPool, installTenantResolver, clearTenantResolver } = await import(`${D}/db/client.js`);
const { withTenant } = await import(`${D}/org/tenant-context.js`);
const st = await import(`${D}/sessions/session-state.js`);
const inst = await import(`${D}/org/store/app-instances.js`);
const assets = await import(`${D}/org/store/harness-assets.js`);

let pass = 0;
const ok = (name) => { pass++; console.log(`ok  ${name}`); };
const all = async (sql, args = []) => (await db.query(sql, args)).rows;
try {
  // ── 세션 ─────────────────────────────────────────────────────────────────
  await db.query(`INSERT INTO org_session_state(id, owner, label, label_source, harness, dir, root_key, subpath, flags, auto_approve, invites, project_id, app_id, kind,
      read_only, incognito, created, last_busy, claude_session_id, exited_at, exit_reason, node_id, discovered, superseded_by, last_prompt, last_prompt_at, end_note, stop_note, last_run_state)
    SELECT 'box-' || i, CASE i % 3 WHEN 0 THEN 'kim' ELSE 'lee' END, CASE WHEN i % 5 > 0 THEN '이름 ' || i END, CASE WHEN i % 4 = 0 THEN 'human' END,
      CASE i % 7 WHEN 0 THEN 'action' WHEN 1 THEN 'shell' ELSE 'claude' END, '/work/' || i, 'personal', 'p' || i, jsonb_build_object('model', 'm' || i), i % 2 = 0,
      CASE WHEN i % 6 = 0 THEN '["park"]'::jsonb ELSE '[]'::jsonb END, CASE WHEN i % 3 = 1 THEN i END, CASE WHEN i % 9 = 0 THEN 'memo' END,
      CASE i % 8 WHEN 0 THEN NULL WHEN 1 THEN 'task' ELSE 'human' END, i % 11 = 0, i % 13 = 0, 1000 + i, CASE WHEN i % 2 = 0 THEN 5000 - i END, CASE WHEN i % 4 > 0 THEN 'conv-' || i END,
      CASE WHEN i % 10 = 0 THEN now() END, CASE WHEN i % 10 = 0 THEN 'logout' END, CASE WHEN i % 5 = 0 THEN 'node-1' END, i % 17 = 0, CASE WHEN i % 12 = 0 THEN 'box-1' END,
      CASE WHEN i % 3 = 0 THEN '시킨 말 ' || i WHEN i % 3 = 1 THEN '' END, CASE WHEN i % 3 = 0 THEN to_timestamp(1700000000.9 + i) END,
      CASE WHEN i % 14 = 0 THEN '{"v":1,"why":"stopped","at":5}'::jsonb END, CASE WHEN i % 15 = 0 THEN '{"why":"done","at":7}'::jsonb END, CASE WHEN i % 16 = 0 THEN '{"at":9,"run":"working"}'::jsonb END
    FROM generate_series(1, 600) i`);
  const ids = Array.from({ length: 600 }, (_, i) => `box-${i + 1}`);
  const check = async (name) => {
    const [mine, full, raw] = [await st.sessionListRowsFor(ids), await st.getSessionStates(ids), new Map((await all("SELECT id, last_prompt, floor(extract(epoch FROM last_prompt_at))::int AS at FROM org_session_state")).map((r) => [r.id, r]))];
    assert.equal(mine.size, full.size, name);
    for (const [id, row] of mine) {
      const { last_prompt, last_prompt_at, ...cols } = row, want = full.get(id);
      // 목록이 안 받는 칸은 비어 있다. 타입(SessionListRow)에 없어 쓰는 쪽이 읽지 못한다.
      for (const k of ["last_seen", "transcript_path", "project_src", "write_vis", "restrict_read"]) { delete cols[k]; delete want[k]; }
      assert.deepEqual(cols, want, `${name} ${id}`);
      assert.deepEqual([last_prompt, last_prompt_at], [raw.get(id).last_prompt || null, raw.get(id).at || 0], `${name} ${id} 시킨 말`);
    }
  };
  await check("S1"); ok("S1 목록용 행의 모든 칸이 getSessionStates 와 같다");
  const cur = await st.currentSessionRows();
  assert.equal(cur.has("box-12"), false); assert.equal((await st.sessionListRowsFor(["box-12", "없는 id"])).get("box-12").superseded_by, "box-1");
  assert.deepEqual([...(await st.sessionListRowsFor(["box-12", "없는 id", ""])).keys()], ["box-12"]);
  assert.equal(cur.size, (await all("SELECT count(*)::int AS n FROM org_session_state WHERE superseded_by IS NULL"))[0].n); ok("S2 이어진 행은 현재 행에 없고, 찾으면 준다");
  // 옛 값을 이미 읽은 요청이 아직 안 끝났을 때 적는다. 다음 요청이 그 읽기에 얹히면 적기 전의 값이 나간다.
  const writes = [
    ["box-3", () => st.setLastPrompt("box-3", "새로 시킨 말", "kim"), (r) => r.last_prompt, "새로 시킨 말"],
    ["box-6", () => st.claimSessionLabel("box-6", "사람이 지은 이름", "human", "kim"), (r) => `${r.label_source} ${r.label}`, "human 사람이 지은 이름"],
    ["box-9", () => st.setClaudeSessionId("box-9", "conv-new", "kim"), (r) => r.claude_session_id, "conv-new"],
    ["box-15", () => st.markSessionAuxiliary("box-15", "kim", { via: "test" }), (r) => r.kind, "auxiliary"],
  ];
  await db.query("UPDATE org_session_state SET harness='shell', kind='human', app_id=NULL WHERE id='box-15'");
  for (const [id, write, pick, want] of writes) {
    let release, arrived; const read = new Promise((r) => { arrived = r; });
    hold = { when: (t) => /GROUP BY 1/.test(t), until: new Promise((r) => { release = r; }), arrived };
    const running = st.currentSessionRows();
    await read; await write();
    const next = st.sessionListRowsFor([id]);
    release();
    assert.equal(pick((await next).get(id)), want, id); await running;
  }
  await st.markSessionSuperseded("box-2", "box-4"); await st.deleteSessionState("box-5");
  await check("S3"); ok("S3 적은 직후의 목록에 바로 보인다");
  const shown = (await st.listSessionStatesForDisplay()).map((s) => s.id);
  const was = await all("SELECT id, COALESCE(last_busy, created, 0)::int AS at FROM org_session_state WHERE superseded_by IS NULL AND harness IS DISTINCT FROM 'action'");
  const at = new Map(was.map((r) => [r.id, r.at]));
  assert.deepEqual([...shown].sort(), was.map((r) => r.id).sort()); assert.ok(shown.every((id, i) => i === 0 || at.get(shown[i - 1]) >= at.get(id))); ok("S4 표시용 목록은 종전과 같은 행 · 최근 순");

  // ── 응답 ─────────────────────────────────────────────────────────────────
  const app = express(), server = createServer(app); app.use(express.json());
  const { registerTerminal } = await import(`${D}/terminal/routes.js`), { setupNodeUpgrade } = await import(`${D}/node/registry.js`), { createNode } = await import(`${D}/node/store.js`);
  registerTerminal(app, server, { verifyAccessToken: async (who) => ({ token: who, clientId: who, expiresAt: Math.floor(Date.now() / 1000) + 600, scopes: [], extra: { userId: who, scopes: [], projects: [] } }) });
  setupNodeUpgrade(server); server.listen(0, "127.0.0.1"); await once(server, "listening");
  await db.query("INSERT INTO org_member(id, display_name, updated_by) VALUES('kim', '김', 't')");
  const { token } = await createNode({ id: "pgt-mini", owner: "kim" });
  const [LIVE, OLD, DEAD, WORKER, ASKED] = ["a", "b", "c", "d", "e"].map((x) => `box-kim-0000${x.repeat(4)}`);
  const add = (id, o) => db.query(`INSERT INTO org_session_state(id, owner, label, label_source, dir, kind, read_only, incognito, claude_session_id, superseded_by, last_prompt, last_prompt_at, created, node_id)
    VALUES($1, 'kim', $2, $3, $4, $5, $6, $7, $8, $9, $10, CASE WHEN $10::text IS NOT NULL THEN to_timestamp(1790000000) END, 1000, $11)`,
    [id, o.label ?? id, o.source ?? null, o.dir ?? "/w", o.kind ?? "human", !!o.readonly, !!o.incognito, o.conv ?? null, o.next ?? null, o.said ?? null, o.node ?? null]);
  await add(LIVE, { label: "도는 세션", source: "human", readonly: true, conv: "conv-live", said: "도는 세션에 시킨 말", node: "pgt-mini" });
  await add(OLD, { next: LIVE, node: "pgt-mini" });                                   // 이어진 뒤에도 옛 화면이 남아 컴퓨터가 계속 보고한다
  await add(DEAD, { label: "지난 세션", incognito: true, said: "지난 세션에 시킨 말" });
  await add(WORKER, { dir: "/w/delegated/task-77", kind: "task" });
  await add(ASKED, { label: "시킨 세션", next: LIVE });                                // 위탁을 시킨 세션은 이어져서 목록에 없다
  await db.query("INSERT INTO org_task(id, requester, prompt, harness, status, session_id, requester_session) VALUES(77, 'kim', '할 일', 'claude', 'done', $1, $2)", [WORKER, ASKED]);
  const node = new WebSocket(`ws://127.0.0.1:${server.address().port}/node/ws`, { headers: { authorization: `Bearer ${token}` } }); await once(node, "open");
  node.send(JSON.stringify({ t: "state", res: null, sessions: [LIVE, OLD].map((id) => ({ id, label: id, harness: "claude", dir: "/w", owner: "kim", owned: false, created: 1000, attached: false, invites: [], flags: {}, projectId: 0, agentState: "idle" })) }));
  const list = async () => (await (await fetch(`http://127.0.0.1:${server.address().port}/api/ui/terminal/sessions?includeProjects=1`, { headers: { authorization: "Bearer kim" } })).json()).sessions;
  let rows = await list();
  for (let i = 0; i < 100 && !rows.find((r) => r.id === LIVE)?.node?.online; i++) { await new Promise((r) => setTimeout(r, 30)); rows = await list(); }
  const by = (id) => rows.find((r) => r.id === id), of = (id, ...keys) => keys.map((k) => by(id)?.[k]);
  assert.deepEqual(of(LIVE, "claudeSessionId", "lastPrompt", "lastPromptAt", "labelSource", "livelyMode", "kind"), ["conv-live", "도는 세션에 시킨 말", 1790000000, "human", "readonly", "human"]);
  assert.equal(by(OLD), undefined, "이어진 옛 세션이 목록에 남았다");
  assert.deepEqual(of(DEAD, "restorable", "lastPrompt", "livelyMode"), [true, "지난 세션에 시킨 말", "incognito"]);
  assert.deepEqual([by(WORKER).kind, by(WORKER).task.originLabel], ["task", "시킨 세션"]);
  assert.deepEqual(await list(), rows, "바뀐 것이 없으면 같은 응답이다");
  ok("L1 실제 응답에 값이 실리고 이어진 옛 세션은 빠진다");
  await st.markSessionEnded(LIVE, { why: "launch_fail", code: 1, prov: true }, {}, 2000); rows = await list();
  assert.deepEqual(of(LIVE, "agentState", "endNote"), ["exited", { why: "launch_fail", at: 2000, code: 1 }], "시작하지 못한 세션이 쉬는 중으로 나갔다");
  await st.touchSessionBusy(LIVE, 2001); rows = await list();
  assert.deepEqual(of(LIVE, "agentState", "endNote"), ["idle", undefined], "다시 켜서 일한 세션이 꺼짐으로 나갔다");
  node.close(); server.close(); ok("L2 시작하지 못하고 셸만 남은 세션은 꺼짐으로 나간다");

  // ── 앱 창 ────────────────────────────────────────────────────────────────
  await db.query("INSERT INTO org_app(id, title, status) VALUES('pgt-memo', '메모', 'active')");
  await db.query(`INSERT INTO org_app_instance(id, app_id, owner_member, subject_kind, subject_ref, title, state, status, updated_at)
    SELECT 'ai-' || i, 'pgt-memo', CASE WHEN i % 4 = 0 THEN 'lee' ELSE 'kim' END, 'session', 'box-' || i, '창 ' || i, jsonb_build_object('n', i), CASE WHEN i % 5 = 0 THEN 'closed' ELSE 'active' END,
      timestamptz '2026-12-25 00:00:00+00' + ((i * 7919) % 400) * interval '1 microsecond' FROM generate_series(1, 400) i`);
  // 앱을 지정하면 종전 조회(SQL 이 고르고 줄 세운다)로 읽는다. 이 표의 창은 모두 같은 앱이라 두 길의 답이 같아야 한다.
  const sameWindows = async (name) => {
    for (const who of ["kim", "lee", "없는 사람"]) assert.deepEqual(await inst.listAppInstances(who), await inst.listAppInstances(who, { appId: "pgt-memo" }), `${name} ${who}`);
  };
  await sameWindows("I1"); assert.equal((await inst.listAppInstances("kim")).length, 240); ok("I1 앱 창 목록이 종전 조회와 같은 줄 · 같은 차례");
  await inst.closeAppInstance("ai-1", "kim", "user"); await inst.patchAppInstance("ai-2", "kim", { title: "고친 이름" });
  await inst.createAppInstance({ appId: "pgt-memo", owner: "kim", projectId: null, title: "새 창" });
  await sameWindows("I2"); assert.equal((await inst.listAppInstances("kim"))[0].title, "새 창"); ok("I2 연 창 · 닫은 창 · 고친 창이 바로 보인다");

  // ── 워크스페이스 ───────────────────────────────────────────────────────────
  const rowReads = () => sent.filter((t) => t.includes("AS _bucket")).length;
  const bound = async (id, fn) => { installTenantResolver(() => id); try { return await fn(); } finally { clearTenantResolver(); } };
  for (const [what, read] of [["세션", () => st.currentSessionRows()], ["앱 창", () => inst.listAppInstances("kim")]]) {
    for (const [how, as] of [["요청의 워크스페이스", (id, fn) => withTenant({ id, slug: id.slice(0, 8) }, fn)], ["DB 의 워크스페이스", bound]]) {
      const [a, b] = [randomUUID(), randomUUID()];
      await as(a, read); const n = rowReads(); await as(a, read); assert.equal(rowReads(), n, `${what} · ${how}: 같은 곳은 기억을 쓴다`);
      await as(b, read); assert.ok(rowReads() > n, `${what} · ${how}: 다른 곳의 기억을 썼다`);
    }
  }
  ok("W1 기억은 워크스페이스마다 따로다");

  // ── 하네스 자산 ───────────────────────────────────────────────────────────
  await db.query(`INSERT INTO org_harness_asset(id, kind, label, harness, description, body, sort) SELECT 'pgt-' || i, CASE i % 3 WHEN 0 THEN 'command' ELSE 'skill' END, '라벨 ' || i,
      CASE i % 4 WHEN 0 THEN 'codex' ELSE 'all' END, '설명 ' || i, CASE WHEN i % 10 = 0 THEN '' ELSE '본문 ' || (i % 20) || repeat('가나다 ', 300) END, i % 5 FROM generate_series(1, 60) i`);
  const full = async () => (await all("SELECT id, body, description, version, content_hash FROM org_harness_asset ORDER BY kind, sort, id")).map((r) => [r.id, r.body, r.description, r.version, r.content_hash]);
  const mineAll = async () => (await assets.listOrgHarnessAssets()).map((r) => [r.id, r.body, r.description, r.version, r.content_hash]);
  const bodyReads = () => sent.filter((t) => /^SELECT body,/.test(t)).length;
  assert.deepEqual(await mineAll(), await full());
  const enabled = await assets.listEnabledAssets("claude", "skill", "kim");
  const wantEnabled = await all("SELECT id, body FROM org_harness_asset WHERE enabled AND harness IN ('claude','all') AND kind='skill' ORDER BY kind, sort, id");
  assert.deepEqual(enabled.map((r) => [r.id, r.body]), wantEnabled.map((r) => [r.id, r.body])); ok("H1 자산 목록이 종전 조회와 같다");
  let n = bodyReads(); await mineAll(); await assets.listEnabledAssets("codex", undefined, null);
  assert.equal(bodyReads(), n); ok("H2 두 번째부터 본문을 다시 받지 않는다");
  await db.query("UPDATE org_harness_asset SET body='고친 본문' WHERE id='pgt-7'");
  n = bodyReads(); assert.deepEqual(await mineAll(), await full()); assert.equal(bodyReads(), n + 1);
  assert.equal((await assets.listOrgHarnessAssets()).find((r) => r.id === "pgt-7").body, "고친 본문"); ok("H3 본문을 고치면 새 본문이 나온다");
  await db.query("UPDATE org_harness_asset SET body='하나' WHERE id='pgt-8'");
  after = { when: (t) => /^SELECT body,/.test(t), run: () => q0.call(db, "UPDATE org_harness_asset SET body='둘', description='둘째 설명' WHERE id='pgt-8'") };
  const raced = (await assets.listOrgHarnessAssets()).find((r) => r.id === "pgt-8");
  assert.equal(after, null); assert.deepEqual([raced.body, raced.description], ["둘", "둘째 설명"]); assert.deepEqual(await mineAll(), await full()); ok("H4 줄과 본문 사이에 본문이 바뀌어도 맞는 짝이 나온다");
  console.log(`list-reads: ${pass} ok`);
} finally {
  await itemsPool.end(); await db.end();
  await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`); await su.end();
}
