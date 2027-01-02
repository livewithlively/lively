// 증류 앱을 끄고 켜기(#6744) — 끄면 증류만 멈추고 수집·검색·읽기는 돌며, 다시 켜면 그사이 모인 자료부터 이어 간다. **실제 Postgres 필요**.
//  실행: npm run build && ITEMS_DATABASE_URL=…(슈퍼유저) node apps/builtin/distill/server/app-switch.pg-test.mjs
//
//  왜 필요한가: 코어는 증류를 이름 붙은 자리(정기 작업 · 사건 · 조회)로만 부른다. 꺼졌을 때의 답을 자리마다 코어가 정하므로, 한 자리라도 빠뜨리면
//   «증류를 껐더니 현황이나 업로드가 깨진다» 또는 «껐는데 배치가 나간다» 가 된다. 켜진 동작은 distill-parity 가 본다.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import pg from "pg";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
const DB = "lively_pgt_distill_switch_" + randomUUID().replaceAll("-", "");
const su = new pg.Client({ connectionString: BASE });
await su.connect();
await su.query(`CREATE DATABASE ${DB}`);
const url = new URL(BASE); url.pathname = `/${DB}`;
process.env.ITEMS_DATABASE_URL = url.toString();
process.env.LIVELY_CENTRAL_TASK_CAP = "0";   // 이 기계에서 진짜 판을 띄우지 않는다
process.env.LIVELY_TASK_SANDBOX = "off";
process.env.LIVELY_MEMBER_TASK_CAP = "100";

let pool, fail = 0;
const step = async (name, fn) => { try { await fn(); console.log(`ok  ${name}`); } catch (e) { fail++; console.error(`FAIL  ${name}\n`, e); } };
try {
  const D = new URL("../../../../dist", import.meta.url).href;
  const { itemsPool } = await import(`${D}/db/client.js`);
  pool = itemsPool;
  const sql = (text, values = []) => itemsPool.query(text, values).then((r) => r.rows);
  await sql("CREATE EXTENSION IF NOT EXISTS vector");
  await (await import(`${D}/boot/schemas.js`)).initAllSchemas({ quiet: true });
  await (await import(`${D}/apps/builtin-tools.js`)).joinAppTools();
  const { registry } = await import(`${D}/capabilities/index.js`);
  const { ingestLocalUpload } = await import(`${D}/ingest/local-file.js`);
  const { welcomeSetup } = await import(`${D}/capabilities/delivery/welcome.js`);
  const { seedBuiltinApps } = await import(`${D}/apps/seed.js`);
  const { emitToApps } = await import(`${D}/apps/builtin-servers.js`);

  const ME = "sw-owner";
  await sql(`INSERT INTO org_member(id, display_name, email, status, role) VALUES($1,'가온','sw@example.com','active','admin') ON CONFLICT DO NOTHING`, [ME])
    .catch(() => sql(`INSERT INTO org_member(id, display_name) VALUES($1,'가온') ON CONFLICT DO NOTHING`, [ME]));
  const user = { userId: ME, scopes: ["admin", "items", "context", "memory", "db", "code"] };
  const call = (name, input = {}) => registry.get(name).handler(input, user, { userId: ME, actor: ME, source: "user" });
  const source = (id) => sql(`INSERT INTO source(id, name, kind, title, body_md, provenance, external_system, external_instance, external_id, fields, occurred_at, visibility)
    VALUES($1, 'src-' || $1::int, 'slack', '자료', '본문', 'observed', 'slack', 'default', 'x-' || $1::int, '{"container_name":"결정"}', now(), 'open')`, [id]);
  /** 위탁마다 그 지시문에 실린 자료 번호(심은 것은 9001 부터). 맡은 레인이 없는 올린 파일의 배치는 빈 목록이다. */
  const batches = async () => (await sql(`SELECT prompt FROM org_task ORDER BY id`)).map((r) => [...new Set([...r.prompt.matchAll(/\b(9\d{3})\b/g)].map((m) => Number(m[1])))]);
  const sent = async () => (await batches()).flat();
  /** 나간 위탁이 끝난 것으로 둔다 — 실린 자료는 지식이 됐다. 그대로 두면 앞 위탁이 진행 중이라 같은 레인이 또 나가지 않는다. */
  const finish = async () => {
    for (const id of await sent()) {
      await sql(`INSERT INTO knowledge(name, title, body_md, provenance, lifecycle, visibility, type) VALUES($1,$1,'정리했다.','authored','active','open','reference') ON CONFLICT DO NOTHING`, [`from-${id}`]);
      await sql(`INSERT INTO knowledge_source(name, source_id, relation) VALUES($1,$2,'derived_from') ON CONFLICT DO NOTHING`, [`from-${id}`, id]);
    }
    await sql(`UPDATE org_task SET status='done'`);
  };
  const run = async (id) => { await finish(); await call("cron_run_now", { id }); return (await sql(`SELECT last_status, last_summary FROM org_cron WHERE id=$1`, [id]))[0]; };
  const power = (on, status = "active") => sql(`INSERT INTO org_app(id, title, version, enabled, status, source)
    VALUES('distill','증류','0.1.0',$1,$2,'{"kind":"builtin"}')
    ON CONFLICT (tenant_id, id) DO UPDATE SET enabled=EXCLUDED.enabled, status=EXCLUDED.status`, [on, status]);

  const JOBS = [["lanes", "distill_sources_headless"], ["inject", "distill_sources"], ["cat", "classify_knowledge_headless"], ["cat-inject", "classify_knowledge"], ["manage", "run_managers"]];
  for (const [id, action] of JOBS) await sql(`INSERT INTO org_cron(id, label, action, params, interval_sec, enabled, created_by) VALUES($1,$1,$2,'{"harness":"claude"}',600,true,$3)`, [id, action, ME]);
  await sql(`INSERT INTO org_distiller(key, label, enabled, thread_aware, batch_size, match_kinds) VALUES('lane','레인',true,false,5,'{slack}')`);
  await source(9001);

  await step("설치 기록이 없으면 켜진 앱이다 — 배치가 나간다", async () => {
    assert.equal((await run("lanes")).last_status, "ok");
    assert.deepEqual(await batches(), [[9001]]);
  });

  await step("증류는 필수 앱 안의 기능이라 설치 중이거나 설치에 실패한 표시로는 멈추지 않는다", async () => {
    for (const [status, id] of [["installing", 9011], ["failed", 9012]]) {
      await source(id);
      await power(true, status);
      assert.equal((await run("lanes")).last_status, "ok", status);
      assert.deepEqual((await batches()).at(-1), [id], status);
    }
  });
  await step("중지한 판은 켜 둔 값이 남아 있어도 작업을 맡지 않는다", async () => {
    await source(9013);
    await power(true, "disabled");
    assert.equal((await run("lanes")).last_status, "skipped");
    assert.equal((await batches()).length, 3);
    await sql(`DELETE FROM source WHERE id = 9013`);
  });
  await power(false);
  await source(9002);
  await step("끄면 증류의 정기 작업 다섯이 모두 건너뛴다 — 위탁도 판정 기록도 안 생긴다", async () => {
    const seen = await sql(`SELECT count(*)::int AS n FROM org_distiller_seen`);
    for (const [id] of JOBS) {
      const r = await run(id);
      assert.deepEqual([id, r.last_status, r.last_summary], [id, "skipped", { reason: "앱이 꺼져 있습니다", app: "distill" }]);
    }
    assert.equal((await batches()).length, 3);
    assert.deepEqual(await sql(`SELECT count(*)::int AS n FROM org_distiller_seen`), seen);
  });
  await step("한 번만 도는 작업은 꺼진 동안 쓰이지 않고 기다린다", async () => {
    await sql(`INSERT INTO org_cron(id, label, action, params, run_once, enabled, created_by) VALUES('once','한 번','distill_sources_headless','{"harness":"claude"}',true,true,$1)`, [ME]);
    assert.equal((await run("once")).last_status, null);
    assert.deepEqual(await sql(`SELECT enabled FROM org_cron WHERE id='once'`), [{ enabled: true }]);
  });
  await step("꺼져 있어도 «지금 돌리면 무엇이 나가나» 는 까닭을 말한다", async () => {
    await assert.rejects(call("cron_run_plan", { id: "lanes" }), (e) => e.status === 409 && /증류 앱이 꺼져/.test(e.message));
  });
  await step("꺼져 있어도 현황 · 지식 읽기 · 검색 · 처음 설정의 단계 조회는 답한다", async () => {
    const o = await call("org_pipeline_overview");
    assert.deepEqual([o.stages.distill.job.enabled, o.stages.distill.job.any_enabled], [true, false], "스위치는 켜져 있어도 돌지 않는다");
    await sql(`INSERT INTO knowledge(name, title, body_md, provenance, lifecycle, visibility, type) VALUES('sw-k','스위치 지식','회의에서 정했다.','authored','active','open','reference')`);
    const [m] = await sql(`INSERT INTO org_manager(key, label, kind, enabled) VALUES('sw-m','점검','outdated',true) RETURNING id`);
    await sql(`INSERT INTO org_manager_finding(manager_id, kind, target_kind, target_ref, severity, summary, state, dedup_key) VALUES($1,'outdated','knowledge','sw-k','warn','다시 본다','open','sw')`, [m.id]);
    const k = await call("knowledge_get", { name: "sw-k" });
    assert.equal(k.review_hint, undefined, "관리기의 발견은 앱이 답하는 몫이다");
    assert.match(JSON.stringify(await call("knowledge_grep", { q: "스위치" })), /sw-k/);
    const at = new Date(Date.now() - 60_000).toISOString();
    assert.equal(await welcomeSetup(ME, { flow: "files", done_at: at, upload_started_at: at, upload_done_at: at, distill_at: at }), null);
  });
  await step("꺼져 있어도 파일을 올리면 자료가 되고, 증류기 초안은 꺼진 채로 준비된다", async () => {
    const base = mkdtempSync(path.join(tmpdir(), "lively-switch-"));
    try {
      const abs = path.join(base, "계약서.md");
      writeFileSync(abs, "# 계약서\n본문이다.\n");
      const r = await ingestLocalUpload({ root: { kind: "personal", id: ME }, folder: null, base, abs, osUser: null, uploader: { id: ME, name: "가온" }, channelFallback: "uploads", entry: { name: "계약서.md", rel: "계약서.md" } });
      assert.equal(r.ingested, true, JSON.stringify(r));
      await new Promise((ok) => setTimeout(ok, 300));   // 올린 자리는 앱의 답을 기다리지 않는다
      assert.deepEqual(await sql(`SELECT key, enabled FROM org_distiller ORDER BY id`), [{ key: "lane", enabled: true }, { key: "local-files", enabled: false }]);
    } finally { rmSync(base, { recursive: true, force: true }); }
  });

  await step("꺼진 동안 모으기를 켜도 그 자료를 받을 증류기가 준비되고, 배치는 나가지 않는다", async () => {
    const [answer] = await emitToApps("collect.enabled", { app: "gdrive", actor: ME, source: "switch", via: "collector" });
    assert.equal(answer?.enabled, true, JSON.stringify(answer));
    assert.deepEqual(await sql(`SELECT enabled FROM org_distiller WHERE key=$1`, [answer.key]), [{ enabled: true }]);
    assert.equal((await batches()).length, 3);
  });
  await step("목록은 앱이 꺼져 있음을 말하고, 켜져 있으면 말하지 않는다", async () => {
    assert.equal((await call("org_distill_duty_list")).app_off, true);
    await power(true);
    assert.ok(!("app_off" in await call("org_distill_duty_list")));
    await power(false);
  });

  await step("다시 켜면 꺼진 사이에 모인 자료부터 이어 간다", async () => {
    await power(true);
    assert.equal((await run("lanes")).last_status, "ok");
    assert.deepEqual(await sent(), [9001, 9011, 9012, 9002]);
    assert.equal((await call("knowledge_get", { name: "sw-k" })).review_hint?.length, 1);
    assert.equal((await run("once")).last_status, "ok");
    assert.deepEqual(await sql(`SELECT enabled FROM org_cron WHERE id='once'`), [{ enabled: false }]);
  });

  await step("워크스페이스가 같은 id 로 직접 만든 앱은 증류의 스위치가 아니고, 시더가 덮지도 않는다", async () => {
    await sql(`UPDATE org_app SET enabled=false, title='우리 증류', source='{"kind":"inline"}' WHERE id='distill'`);
    await source(9003);
    assert.equal((await run("lanes")).last_status, "ok");
    assert.deepEqual(await sent(), [9001, 9011, 9012, 9002, 9003]);
    await seedBuiltinApps();
    assert.deepEqual(await sql(`SELECT title, source FROM org_app WHERE id='distill'`), [{ title: "우리 증류", source: { kind: "inline" } }]);
  });
} catch (e) { fail++; console.error("FAIL", e); }
finally {
  await pool?.end().catch(() => {});
  await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
  await su.end();
}
console.log(`\n${fail ? "✗" : "✓"} 증류 앱 끄고 켜기 — 실패 ${fail}`);
process.exit(fail ? 1 : 0);
