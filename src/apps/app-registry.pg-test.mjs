import "../../scripts/test-apps-root.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import pg from "pg";

test("기본 앱과 커스텀 앱의 실제 등록·변경·중지·복원", async t => {
  const base = process.env.ITEMS_DATABASE_URL;
  assert.ok(base, "시험용 PostgreSQL 주소가 필요합니다.");
  const db = "lively_pgt_registry_" + randomUUID().replaceAll("-", "");
  const owner = new pg.Client({ connectionString: base });
  await owner.connect();
  const root = mkdtempSync(path.join(tmpdir(), "app-registry-"));
  let created = false, pool;
  try {
    await owner.query("CREATE DATABASE " + db);
    created = true;
    const dsn = new URL(base);
    dsn.pathname = "/" + db;
    process.env.ITEMS_DATABASE_URL = dsn.toString();
    for (const key of ["LIVELY_APP_DDL_DATABASE_URL", "LIVELY_OWNER_DATABASE_URL", "LIVELY_APP_DB_ROLE",
      "LIVELY_APP_TABLE_FUSE", "LIVELY_SKIP_SCHEMA_INIT"]) delete process.env[key];
    const { itemsPool } = await import("../../dist/db/client.js");
    pool = itemsPool;
    await pool.query("CREATE EXTENSION IF NOT EXISTS vector").catch(() => {});
    const { initAllSchemas } = await import("../../dist/boot/schemas.js");
    await initAllSchemas({ quiet: true });
    const { seedBuiltinApps } = await import("../../dist/apps/seed.js");
    const { appIsOn, setBuiltinServersForTest, askApp } = await import("../../dist/apps/builtin-servers.js");
    const { getApp } = await import("../../dist/org/store/apps.js");
    const { registry } = await import("../../dist/capabilities/index.js");
    const props = registry.get("app_properties");
    const admin = { userId: "admin-test", email: "admin@example.invalid", scopes: ["memory", "runtime", "admin"], projects: ["*"] };
    const call = (name, input) => registry.get(name).handler(input, admin, { source: "mcp" });
    const detail = (id, kind = "installed", user = admin) => props.handler({ id, kind }, user, { source: "mcp" });
    const toggle = (app_id, enabled) => call("org_app_set_enabled", { app_id, enabled });
    const install = (id, extra = {}, rest = []) => call("org_app_install", { source: { kind: "inline", files: [
      { path: "lively-app.json", content: JSON.stringify({ id, title: id, version: "1.0.0", ...extra }) }, ...rest,
    ] } });
    const optional = ["builder", "passwords", "previews"];
    const switchable = [...optional, "browser"];
    const main = ["learn", "company-brain", "projects", "dashboard", "browser", "sources", "agent-record", "agile", "connect"];

    await t.test("빈 설치 목록에서 새 웍스·구판과 타 웍스의 선택을 혼동하지 않는다", async () => {
      const missing = await detail("context", "screen");
      assert.equal(missing.status, null, "설치 기록이 없는데 사용 가능으로 표시했다.");
      assert.equal(missing.groups.find(g => g.kind === "screens")?.items.find(i => i.name === "#/context")?.workspace, null);
      assert.equal((await call("app_properties", {})).apps.find(a => a.kind === "screen" && a.id === "company-brain")?.status, null);
      const foreign = randomUUID();
      await pool.query(`INSERT INTO org_app(tenant_id,id,title,manifest,source,status,enabled)
        VALUES ($1,'browser','다른 웍스의 앱','{}','{"kind":"builtin"}','active',true)`, [foreign]);
      try {
        assert.equal(await appIsOn("browser"), true);
        assert.equal(await appIsOn("passwords"), false);
      } finally {
        await pool.query("DELETE FROM org_app WHERE tenant_id=$1 AND id='browser'", [foreign]);
      }
      const { rows: [config] } = await pool.query("SELECT tenant_id FROM org_runtime_config WHERE id=1");
      await pool.query("UPDATE org_runtime_config SET tenant_id=$1,optional_apps_start_disabled=false WHERE tenant_id=$2",
        [foreign, config.tenant_id]);
      try {
        assert.equal(await appIsOn("browser"), true, "브라우저는 기본 설치한다.");
        assert.equal(await appIsOn("passwords"), false, "신규 웍스의 설정이 아직 도착하지 않았다.");
      } finally {
        await pool.query("UPDATE org_runtime_config SET tenant_id=$1,optional_apps_start_disabled=true WHERE tenant_id=$2",
          [config.tenant_id, foreign]);
      }
      await pool.query("ALTER TABLE org_runtime_config RENAME COLUMN optional_apps_start_disabled TO before_install_default");
      try {
        assert.equal(await appIsOn("browser"), true, "구판에서는 종전의 기본값을 쓴다.");
        assert.equal(await appIsOn("passwords"), true, "구판의 암호 접근 설정을 보존한다.");
      } finally {
        await pool.query("ALTER TABLE org_runtime_config RENAME COLUMN before_install_default TO optional_apps_start_disabled");
      }
    });

    await t.test("실제 배포 묶음은 첫 설치 이후 정비해도 웍스의 선택을 보존한다", async () => {
      for (const id of optional) assert.equal(await appIsOn(id), false, "등록 전 " + id);
      const first = await seedBuiltinApps(undefined, undefined, { newWorkspace: true });
      const second = await seedBuiltinApps();
      const modules = ["agile","ai-session","archive","automation","distill","passwords","sources","taxonomy"];
      assert.deepEqual(first.seeded.filter(id => modules.includes(id)), [], "내부 화면을 따로 설치했습니다.");
      assert.deepEqual(first.seeded.filter(id => id !== "previews").sort(),
        ["agent-record","browser","builder","company-brain","connect","dashboard","learn","projects"]);
      assert.deepEqual(second.updated, []);
      assert.deepEqual(second.seeded, []);
      for (const id of [...main, ...optional]) {
        const app = await getApp(id);
        assert.equal(app?.source.kind, "builtin", id);
        assert.equal(app.status, "active", id);
        assert.equal(app.enabled, main.includes(id), id);
      }
      assert.equal((await detail("projects2", "screen")).version, (await getApp("projects")).version);
      assert.equal((await detail("knowledge", "screen")).version, (await getApp("company-brain")).version);
      const installed = await call("org_apps", {});
      const keys = ["company-brain", "agent-record", "projects", "connect", "learn", "dashboard", "browser", "builder"].sort();
      assert.deepEqual(installed.apps.map(a => a.id).sort(), keys);
      assert.deepEqual((await call("app_properties", {})).apps.map(a => a.id).sort(), keys);
      for (const [id,owner] of [["passwords","browser"],["agile","projects"],["sources","company-brain"],["ai-session","agent-record"]])
      {
        assert.equal(installed.modules.find(m => m.id === id)?.product, owner, id);
        const m = await getApp(id), product = await getApp(owner);
        assert.equal(m.source.product, owner, id);
        assert.equal(m.source.product_version, product.version, id);
      }
      for (const id of ["agent-record", "company-brain", "projects"]) await assert.rejects(toggle(id, false), /필수/);
      for(const id of ["company-brain","agent-record","projects"]) assert.equal((await detail(id)).can_toggle,false);
      assert.equal((await detail("browser")).can_toggle,true);
      assert.equal((await detail("browser")).enabled,true);
      assert.equal((await detail("browser","installed",{...admin,scopes:[]})).can_toggle,false);
      await toggle("browser",false);
      assert.equal((await detail("browser")).enabled,false);
      await seedBuiltinApps();
      assert.equal(await appIsOn("browser"), false, "기존 브라우저 중지 상태 보존");
      await toggle("browser",true);
      assert.equal(await appIsOn("passwords"), false, "브라우저를 켜도 암호 사용 권한은 생기지 않는다");
      assert.equal(await getApp("deck-edit"), null);
      await toggle("builder", true);
      await seedBuiltinApps();
      assert.equal(await appIsOn("builder"), true);
      await toggle("builder", false);
      await seedBuiltinApps();
      assert.equal(await appIsOn("builder"), false);
    });

    await t.test("브레인 하위 화면은 함께 갱신하고 한 화면에 실패하면 개인 동의·주소와 이전 판을 모두 유지한다", async () => {
      const dir = mkdtempSync(path.join(root, "brain-"));
      const screens = ["distill","sources","taxonomy"];
      for (const id of ["company-brain", ...screens]) {
        const dst = path.join(dir, id);
        cpSync(new URL("../../apps/builtin/" + id, import.meta.url), dst, { recursive: true });
        if (id === "company-brain") continue;
        const file = path.join(dst, "lively-app.json");
        writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), version: "2.2.0" }));
      }
      await pool.query("INSERT INTO org_app_grant(app_id,member_id,tools) VALUES ('sources','before-member','[\"source_get\"]')");
      await pool.query("INSERT INTO org_app_instance(id,app_id,owner_member) VALUES ('previous-link','sources','before-member')");
      await pool.query("UPDATE org_app SET source='{\"kind\":\"builtin\"}' WHERE id=ANY($1)", [screens]);
      const state = async () => (await pool.query("SELECT id,version,source,content_hash,status,enabled FROM org_app WHERE id=ANY($1) ORDER BY id", [screens])).rows;
      const prior = await state();
      await pool.query("ALTER TABLE org_app ADD CONSTRAINT stop_last CHECK(id <> 'taxonomy' OR version <> '2.2.0')");
      try {
        const attempt = await seedBuiltinApps(dir, undefined, { only:["company-brain"] });
        assert.deepEqual(attempt.skipped, ["company-brain"]);
        assert.deepEqual(await state(), prior);
      } finally { await pool.query("ALTER TABLE org_app DROP CONSTRAINT stop_last"); }
      const repaired = await seedBuiltinApps(dir, undefined, { only:["company-brain"] });
      assert.deepEqual(repaired.synced, screens);
      assert.equal((await getApp("company-brain")).status, "active");
      for (const s of await state()) {
        assert.equal(s.source.product, "company-brain");
        assert.equal(s.version, "2.2.0");
      }
      assert.deepEqual((await pool.query("SELECT tools FROM org_app_grant WHERE member_id='before-member' AND app_id='sources' AND revoked_at IS NULL")).rows, [{ tools: ["source_get"] }]);
      assert.deepEqual((await pool.query("SELECT id FROM org_app_instance WHERE owner_member='before-member' AND app_id='sources'")).rows, [{ id:"previous-link" }]);
      await seedBuiltinApps(undefined, undefined, { only: ["company-brain"] });
    });

    await t.test("자료와 수집·증류의 속성은 화면별 상태와 직접 도구의 허용 여부가 서로 같다", async () => {
      const ids = ["sources", "distill"];
      const original = (await pool.query("SELECT id,enabled FROM org_app WHERE id=ANY($1)", [ids])).rows;
      const tool = (await pool.query("SELECT enabled FROM org_tool WHERE name='source_get' AND kind='builtin'")).rows[0];
      assert.equal(tool?.enabled, true, "새 웍스의 자료 조회 기본 도구");
      assert.equal(original.length, 2);
      const item = (info, kind, name) => info.groups.find(g => g.kind === kind)?.items.find(i => i.name === name);
      try {
        for (const [sources, distill] of [[false,true], [true,false]]) {
          await pool.query("UPDATE org_app SET enabled=CASE WHEN id='sources' THEN $2::boolean ELSE $3::boolean END WHERE id=ANY($1)", [ids,sources,distill]);
          const fromSources = await detail("sources", "screen");
          const fromDistill = await detail("context", "screen");
          assert.equal(fromSources.status, sources ? "active" : "disabled");
          assert.equal(fromDistill.status, distill ? "active" : "disabled");
          for (const info of [fromSources, fromDistill]) {
            assert.equal(item(info,"screens","#/sources")?.workspace, sources);
            assert.equal(item(info,"screens","#/context")?.workspace, distill);
            // 자료와 증류 화면을 닫아도 자료 직접 조회와 지식 검색은 계속 제공된다.
            for (const name of ["source_get", "knowledge_search"]) assert.equal(item(info,"mcp",name)?.allowed, true, name);
            assert.equal(item(info,"api","GET /api/ui/sources/:id")?.workspace, true);
          }
        }
        await pool.query("UPDATE org_tool SET enabled=false WHERE name='source_get' AND kind='builtin'");
        for (const route of ["sources","context"]) {
          const info = await detail(route, "screen");
          assert.equal(item(info,"mcp","source_get")?.allowed, false);
          assert.equal(item(info,"mcp","knowledge_search")?.allowed, true);
          assert.equal(item(info,"api","GET /api/ui/sources/:id")?.workspace, true);
        }
      } finally {
        await pool.query("UPDATE org_tool SET enabled=$1 WHERE name='source_get' AND kind='builtin'", [tool.enabled]);
        for (const row of original) await pool.query("UPDATE org_app SET enabled=$2 WHERE id=$1", [row.id, row.enabled]);
      }
    });

    await t.test("필요한 전개가 실패한 앱은 다음 등록 때 상태만 복구하고 사용을 켜지 않는다", async () => {
      const { installLoadedApp } = await import("../../dist/apps/install-run.js");
      const { loadAppPackage } = await import("../../dist/apps/loader.js");
      const id = "failed-install";
      const dir = mkdtempSync(path.join(root, "retry-"));
      writeFileSync(path.join(dir, "lively-app.json"), JSON.stringify({ id, title: id, version: "1.0.0" }));
      const loaded = await loadAppPackage(dir, { builtin: true });
      await pool.query("ALTER TABLE org_app ADD CONSTRAINT fail_completion CHECK (id <> 'failed-install' OR status <> 'active')");
      try {
        await assert.rejects(installLoadedApp(loaded, { kind: "builtin" }, { actor: "system" },
          { automatic: true, initialEnabled: false }), /설치 실패/);
      } finally { await pool.query("ALTER TABLE org_app DROP CONSTRAINT fail_completion"); }
      assert.equal((await getApp(id)).status, "failed");
      assert.equal((await getApp(id)).enabled, false);
      assert.deepEqual((await seedBuiltinApps(root, undefined, { only: [id] })).updated, [id]);
      assert.equal((await getApp(id)).status, "active");
      assert.equal((await getApp(id)).enabled, false);
      assert.deepEqual((await seedBuiltinApps(root, undefined, { only: [id] })).skipped, [id]);
    });

    await t.test("담당 배정 회수가 실패하면 개인 동의만 회수한 상태로 남기지 않는다", async () => {
      const { revokeAllGrantsForMember } = await import("../../dist/org/store/apps.js");
      const who = "grant-transaction";
      await pool.query("INSERT INTO org_app_grant(app_id,member_id) VALUES ('browser',$1)", [who]);
      await pool.query(`INSERT INTO org_agent_app_grant(app_id,member_id,granted_by,agent_assignment)
        VALUES ('browser',$1,'boss','{}')`, [who]);
      const times = async () => (await pool.query(`SELECT revoked_at FROM org_app_grant WHERE member_id=$1
        UNION ALL SELECT revoked_at FROM org_agent_app_grant WHERE member_id=$1`, [who])).rows.map(r => r.revoked_at);
      await pool.query("ALTER TABLE org_agent_app_grant ADD CONSTRAINT block_revoke CHECK (member_id <> 'grant-transaction' OR revoked_at IS NULL)");
      try {
        await assert.rejects(revokeAllGrantsForMember(who), { code: "23514" });
        assert.deepEqual(await times(), [null, null]);
      } finally { await pool.query("ALTER TABLE org_agent_app_grant DROP CONSTRAINT block_revoke"); }
      assert.equal(await revokeAllGrantsForMember(who), 2);
      const after = await times();
      assert.ok(after[0]);
      assert.deepEqual(after[0], after[1]);
      assert.equal(await revokeAllGrantsForMember(who), 0);
    });

    await t.test("구판에서도 개인 동의를 회수하고 같은 이름으로 가입한 다른 웍스는 그대로 둔다", async () => {
      const { revokeAllGrantsForMember } = await import("../../dist/org/store/apps.js");
      const who = "grant-legacy", foreign = randomUUID();
      await pool.query("INSERT INTO org_app_grant(app_id,member_id) VALUES ('browser',$1)", [who]);
      await pool.query(`INSERT INTO org_app(tenant_id,id,title,manifest,source,status,enabled)
        VALUES ($1,'browser','다른 웍스의 브라우저','{}','{"kind":"builtin"}','active',true)`, [foreign]);
      try {
        await pool.query("INSERT INTO org_app_grant(tenant_id,app_id,member_id) VALUES ($1,'browser',$2)", [foreign, who]);
        await pool.query("ALTER TABLE org_agent_app_grant RENAME TO before_agent_app_grant");
        try {
          assert.equal(await revokeAllGrantsForMember(who), 1);
          const current = await pool.query("SELECT tenant_id FROM org_app_grant WHERE member_id=$1 AND revoked_at IS NULL", [who]);
          assert.deepEqual(current.rows, [{ tenant_id: foreign }]);
        } finally { await pool.query("ALTER TABLE before_agent_app_grant RENAME TO org_agent_app_grant"); }
      } finally { await pool.query("DELETE FROM org_app WHERE tenant_id=$1 AND id='browser'", [foreign]); }
    });

    await t.test("미리보기에 다른 레포를 저장하면 다시 열 때도 새 레포와 작업 경로가 일치한다", async () => {
      const { canonicalWorktree, getPreviewEnvForRoute, upsertPreviewEnv } = await import("../../dist/preview/preview-envs.js");
      const id = "check-repo-update", project_id = 856791;
      await upsertPreviewEnv({ id, project_id, repo: "first" });
      await upsertPreviewEnv({ id, repo: "second" });
      const saved = await getPreviewEnvForRoute(id);
      assert.equal(saved?.repo, "second");
      assert.equal(saved?.worktree_path, canonicalWorktree(project_id, "second"));
    });

    await t.test("소유 앱과 등록 판을 확인하고 이전 버전·다른 세션의 일반 훅으로는 전달하지 않는다", async () => {
      const { approvedAppHooks } = await import("../../dist/apps/app-hook-references.js");
      const { listOrgHooks, listEnabledHooks } = await import("../../dist/org/store/hooks.js");
      const { visibleInstalledComponents } = await import("../../dist/apps/app-registration-assets.js");
      const id = "verify-report", app_id = "reviewed-app";
      const save = (fields, user = admin) => registry.get("org_hook_upsert").handler({ id, app_id, ...fields }, user, { source: "mcp" });
      const active = async () => approvedAppHooks([app_id]);
      await install(app_id);
      const create = { event: "PreToolUse", source_code: "process.exit(0)", target_members: [admin.userId] };
      for (const changed of [{ appId: app_id }, { toolCeiling: [] }, { entrustedBy: "someone" },
        { sessionCredential: { purpose: "mcp" } }, { tokenSource: "static" }, { tokenSource: "surface" },
        { scopes: ["runtime"] }, { scopes: ["admin"] }]) {
        await assert.rejects(save(create, { ...admin, ...changed }), /관리자|권한/);
      }
      await assert.rejects(save({ ...create, agent_key: "test" }), /에이전트/);
      await assert.rejects(save({ ...create, enabled: "false" }), /사용 여부/);
      const first = (await save(create)).hook;
      assert.equal(first.enabled, false);
      const { hook } = await save({ enabled: true });
      assert.equal(hook.app_id, app_id);
      assert.equal(hook.enabled, true);
      assert.deepEqual(await active(), []);
      const ref = { key: id, title: "검사", version: hook.version, content_hash: hook.content_hash };
      await install(app_id, { version: "1.0.1", provides: { hooks: [ref] } });
      await install("reviewed-copy", { provides: { hooks: [ref] } });
      assert.deepEqual(await approvedAppHooks(["reviewed-copy"]), []);
      await assert.rejects(save({ app_id: "reviewed-copy" }), /소유자/);
      await assert.rejects(save({ app_id: undefined }), /소유자/);
      const stored = (await pool.query("SELECT enabled, app_enabled FROM org_hook WHERE id=$1", [id])).rows[0];
      assert.deepEqual(stored, { enabled: false, app_enabled: true });
      await assert.rejects(pool.query("UPDATE org_hook SET enabled=true WHERE id=$1", [id]), { code: "23514" });
      const has = rows => rows.some(x => x.id === id);
      assert.equal(has(await listOrgHooks()), false);
      assert.equal(has(await listEnabledHooks("claude", admin.userId)), false);
      assert.equal(has(await listEnabledHooks("claude", "other", { includeApps: true })), false);
      await pool.query("INSERT INTO org_asset_pref(target_kind,ref_id,member_id,state) VALUES ('org_hook',$1,'other',true)", [id]);
      assert.equal(has(await listEnabledHooks("claude", "other", { includeApps: true })), false);
      assert.equal(has(await listEnabledHooks("claude", admin.userId, { includeApps: true })), true);
      assert.deepEqual(await active(), [{ appId: app_id, id, title: "검사", version: hook.version + ":" + hook.content_hash }]);
      const applied = { id, kind: "hook", source: "app:" + app_id, approved: true, version: hook.version + ":" + hook.content_hash };
      const refs = await visibleInstalledComponents(app_id, admin.userId);
      assert.equal(refs.find(x => x.kind === "hook")?.ref, id);
      const { describeApp } = await import("../../dist/apps/property-model.js");
      const installed = await (await import("../../dist/org/store/apps.js")).getApp(app_id);
      const hookInfo = active => describeApp({ app:installed, view:"installed", components:refs, scopes:[],
        sessionId:"mine", attached:true, grant:null, server:null,
        session:{ active, ended:false, restartRequired:false, excluded:[] } }).groups.find(g=>g.kind==="hooks")?.items[0];
      assert.equal(hookInfo([applied])?.applied,true);
      for (const active of [[], [{ ...applied, approved: false }], [{ ...applied, source: "app:reviewed-copy" }]]) {
        assert.equal(hookInfo(active)?.applied,false);
        assert.doesNotMatch(JSON.stringify(hookInfo(active)), /process.exit|[a-f0-9]{64}|source_code/);
      }
      assert.doesNotMatch(JSON.stringify(refs), /process.exit/);
      const advertised=(await detail(app_id)).groups.find(g => g.kind === "hooks")?.items[0];
      assert.equal(advertised?.name,"검사");
      assert.equal(advertised?.applied,null);
      assert.doesNotMatch(JSON.stringify(advertised), /process.exit|[a-f0-9]{64}|source_code/);
      await toggle(app_id, false);
      assert.deepEqual(await active(), []);
      await toggle(app_id, true);
      assert.equal((await active()).length, 1);
      await pool.query("UPDATE org_app SET installed_at=installed_at+interval '1 second' WHERE id=$1", [app_id]);
      assert.deepEqual(await active(), []);
      const changed = (await save({ enabled: true, source_code: "process.exit(1)" })).hook;
      assert.notEqual(changed.content_hash, ref.content_hash);
      assert.deepEqual(await active(), []);
      await call("org_hook_remove", { id, app_id });
      assert.equal(has(await listOrgHooks(app_id)), false);
    });

    await t.test("직접 만든 앱을 설치하고 기본 키·버전·순환 오류에서 이전 판을 지킨다", async () => {
      const requires = [{ app: "provider", min_version: "1.0.0" }];
      await install("provider");
      await install("client-test", { dependencies: requires });
      const old = await getApp("client-test");
      assert.equal(old.source.kind, "inline");
      await assert.rejects(install("builder"), /식별자/);
      await assert.rejects(install("projects"), /식별자/);
      await assert.rejects(install("client-test", { version: "02.0.0" }), /semver/);
      await assert.rejects(install("client-test", { min_core: "999999.0.0" }), /코어/);
      await assert.rejects(install("provider", { dependencies: [{ app: "client-test" }] }), /순환/);
      await toggle("provider", false);
      await assert.rejects(install("client-test", { version: "2.0.0", dependencies: requires }), /필요/);
      assert.equal((await getApp("client-test")).content_hash, old.content_hash);
      await toggle("client-test", false);
      await assert.rejects(toggle("client-test", true), /필요/);
      assert.equal((await detail("client-test")).status, "disabled");
      await toggle("provider", true);
      await toggle("client-test", true);
      await install("client-test", { version: "2.0.0", dependencies: requires });
      assert.equal((await detail("client-test")).version, "2.0.0");
    });

    await t.test("예전에 끄거나 설치가 끝나지 않은 필수 앱이 화면·도구·정기 작업을 막지 않는다", async () => {
      const { productChoices } = await import("../../dist/apps/product-choices.js");
      const { seedDefaultContent } = await import("../../dist/org/delivery/seed-content.js");
      await seedDefaultContent();
      const member = { userId: "member-test", scopes: ["memory"], projects: ["*"] };
      const offered = app => app.groups.filter(g => ["hooks", "skills"].includes(g.kind)).flatMap(g => g.items.map(i => [i.name, i.workspace]));
      const assets = offered(await detail("agent-record"));
      assert.ok(assets.some(([, on]) => on), "에이전트 앱의 훅과 스킬");
      const screens = async id => Object.fromEntries((await detail(id)).groups.find(g => g.kind === "screens").items.map(i => [i.name, i.workspace]));
      const sessions = { "#/home": true, "#/s": true, "#/archive": true, "#/automation": true, "#/terminal": true, "#/sessions": true };
      const check = async (agents, why) => {
        const app = await detail("agent-record");
        assert.equal(app.status, "active", why);
        assert.equal(app.enabled, true, why);
        assert.deepEqual(await screens("agent-record"), { ...sessions, "#/agents": agents }, why);
        assert.deepEqual(app.modules, agents ? [] : [{ id: "agents", title: "담당 에이전트와 업무", enabled: false, can: "enable" }], why);
        assert.deepEqual(offered(app), assets, why + " 훅과 스킬");
        assert.equal((await call("app_properties", {})).apps.find(a => a.id === "agent-record").status, "active", why);
        for (const id of ["agent-record", "ai-session", "archive", "automation"]) assert.equal(await appIsOn(id), true, why + " " + id);
        assert.equal((await productChoices()).disabled("agent-record"), false, why);
      };
      await check(true, "사용 중");
      await pool.query("UPDATE org_app SET enabled=false WHERE id='agent-record'");
      await check(false, "앱 등록부에서 끔");
      assert.equal((await detail("agent-record", "installed", member)).modules.find(m => m.id === "agents").can, undefined, "구성원");
      await seedBuiltinApps();
      assert.equal((await getApp("agent-record")).enabled, false, "정비가 꺼 둔 값을 켰다");
      await call("org_agent_record_set", { enabled: true });
      assert.equal((await getApp("agent-record")).enabled, true);
      await check(true, "다시 켬");
      await call("org_agent_record_set", { enabled: false });
      await check(false, "에이전트를 끔");
      await call("org_agent_record_set", { enabled: true });

      const brain = { "#/company-brain": true, "#/knowledge": true, "#/context": true, "#/sources": true, "#/taxonomy": true };
      for (const status of ["installing", "failed"]) {
        await pool.query("UPDATE org_app SET status=$1 WHERE id IN ('company-brain','connect')", [status]);
        assert.deepEqual(await screens("company-brain"), brain, status);
        assert.equal(await appIsOn("distill"), true, status);
        const choices = await productChoices();
        assert.equal(choices.disabled("company-brain"), false, status);
        assert.equal(choices.disabled("connect"), true, status + " 끌 수 있는 앱");
        assert.equal(await appIsOn("connect"), false, status);
      }
      assert.equal((await detail("company-brain")).status, "failed", "설치 실패는 그대로 알린다");
      await pool.query("UPDATE org_app SET status='active' WHERE id IN ('company-brain','connect')");
    });

    await t.test("꺼 둔 기능마다 앱 속성의 켜기로 실제로 돌아오고, 켤 수 없는 상태를 꺼짐으로 보이지 않는다", async () => {
      const { currentProductStates } = await import("../../dist/apps/builtin-switches.js");
      const { getAppsByIds } = await import("../../dist/org/store/apps.js");
      const { joinAppTools } = await import("../../dist/apps/builtin-tools.js");
      if (!registry.has("org_vault_set")) await joinAppTools();
      const web = (name, input) => registry.get(name).handler(input, admin, { source: "web" });
      const flag = (column, value) => pool.query(`UPDATE org_runtime_config SET ${column}=$1 WHERE id=1`, [value]);
      const row = (id, enabled, status = "active") => pool.query("UPDATE org_app SET enabled=$2,status=$3 WHERE id=$1", [id, enabled, status]);
      const on = async (key, id) => (await currentProductStates(await getAppsByIds([key, id]))).find(p => p.id === key).modules[id];
      const listed = async (key, id) => (await detail(key)).modules.find(m => m.id === id);
      // 화면의 켜기가 부르는 창구(web/app-impact.ts moduleWrites)와 같은 순서다.
      const enable = async id => {
        if (id === "agents") return web("org_agent_record_set", { enabled: true });
        if (id === "agile") return web("org_agent_record_set", { agile: true });
        if (id === "passwords") await web("org_vault_set", { enabled: true });
        return web("org_app_set_enabled", { app_id: id, enabled: true });
      };
      await web("org_vault_set", { enabled: true });
      const parts = [["company-brain", "sources"], ["company-brain", "taxonomy"], ["company-brain", "distill"],
        ["agent-record", "ai-session"], ["agent-record", "archive"], ["agent-record", "automation"],
        ["agent-record", "agents", "agent_record"], ["projects", "agile", "agile"], ["browser", "passwords", "vault"]];
      for (const [key, id, column] of parts) {
        const target = id === "agents" ? "agent-record" : id;
        const causes = [["앱 등록부에서 끔", () => row(target, false)], ["설치에 실패한 채로 끔", () => row(target, false, "failed")]];
        if (column) causes.push(["설정에서 끔", () => flag(column, false)], ["둘 다 끔", async () => { await row(target, false); await flag(column, false); }]);
        for (const [why, stop] of causes) {
          await stop();
          assert.equal(await on(key, id), false, id + " " + why);
          assert.equal((await listed(key, id))?.can, "enable", id + " " + why + " — 앱 속성에 켜기가 있다");
          await enable(id);
          assert.equal(await on(key, id), true, id + " " + why + " — 켜기를 누르면 열린다");
          assert.notEqual((await listed(key, id))?.can, "enable", id + " " + why);
          if (key !== "browser") await row(target, true);
        }
      }
      for (const id of ["sources", "distill", "archive", "agile"]) for (const status of ["installing", "failed"]) {
        await row(id, true, status);
        const key = parts.find(p => p[1] === id)[0];
        assert.equal(await on(key, id), true, id + " " + status + " — 켜기로 풀 수 없는 상태로 화면을 닫지 않는다");
        await row(id, true);
      }
      await flag("agent_record", false);
      const waiting = await listed("projects", "agile");
      assert.deepEqual([waiting.enabled, waiting.can, waiting.needs], [false, undefined, "에이전트 앱에서 담당 에이전트와 업무를 먼저 켜세요."]);
      await enable("agents");
      assert.equal(await on("projects", "agile"), true, "담당을 켜면 계획도 함께 열린다");
    });

    await t.test("웍스 앱을 실행한 채로 선택 앱마다 독립적으로 중지하고 갱신한다", async () => {
      const { appStoreCapabilities } = await import("../../dist/capabilities/app-store.js");
      const appId = "sales-test";
      await toggle("builder", true);
      await pool.query("INSERT INTO org_member(id,kind,display_name,state,scopes) VALUES ($1,'human',$1,'active',$2::jsonb)",
        [admin.userId, JSON.stringify(admin.scopes)]);
      const manifest = { id: appId, title: "거래", version: "1.0.0", permissions: { scopes: [], tools: ["store_insert", "store_query"] },
        data: { tables: [{ name: "sales", columns: [{ name: "label", type: "text" }] }] },
        ui: { pages: [{ key: "main", title: "거래", entry: "ui/index.html" }] } };
      const save = declaration => call("app_save", { files: [
        { path: "lively-app.json", content: JSON.stringify(declaration) },
        { path: "ui/index.html", content: "<p>거래</p>" },
      ] });
      await save(manifest);
      // 예전 웍스 앱의 설치 키는 기본 앱의 화면 주소와 같을 수 있다.
      await save({ ...manifest, id: "agents", title: "별도 앱", version: "0.5.0" });
      assert.equal((await detail("agents")).origin, "custom");
      assert.equal((await detail("agents", "screen")).origin, "builtin");
      assert.equal((await detail("agents", "screen")).version, (await getApp("agent-record")).version);
      const other = { userId: "member-test", scopes: ["memory"], projects: ["*"] };
      await assert.rejects(detail(appId, "installed", other), /찾지/);
      await assert.rejects(detail("builder", "installed", { ...admin, appId }), /찾지/);
      const data = (name, input, owner = appId) => appStoreCapabilities.find(c => c.name === name).handler(
        input, { ...admin, appId: owner, scopes: [] }, { source: "app-ui" });
      await data("store_insert", { table: "sales", row: { label: "first" } });
      await data("store_insert", { table: "sales", row: { label: "second" } }, "agents");
      const before = await data("store_query", { table: "sales" });
      const otherRows = await data("store_query", { table: "sales" }, "agents");
      assert.match(JSON.stringify(before), /first/);
      assert.doesNotMatch(JSON.stringify(before), /second/);
      assert.match(JSON.stringify(otherRows), /second/);
      assert.doesNotMatch(JSON.stringify(otherRows), /first/);
      await toggle("agents", false);
      assert.equal((await detail("agents")).status, "disabled");
      assert.equal((await detail("agents", "screen")).status, "active");
      assert.equal(await appIsOn("agent-record"), true);
      await toggle("agents", true);

      let calls = 0;
      try {
        setBuiltinServersForTest([...switchable, "ai-session"].map(id => ({ id,
          server: { functions: { [id]: async () => { calls++; return id; } } } })));
        for (const id of switchable) await toggle(id, true);
        for (const id of switchable) {
          await toggle(id, false);
          const n = calls;
          const app = await detail(id);
          assert.equal(app.status, "disabled");
          assert.equal(app.version, (await getApp(id)).version);
          assert.equal(calls, n, "앱 속성은 코드를 실행하지 않는다");
          assert.equal(await askApp(id, null), null);
          assert.equal(await appIsOn("ai-session"), true);
          assert.equal(await askApp("ai-session", null), "ai-session");
          for (const other of switchable.filter(x => x !== id)) assert.equal(await askApp(other, null), other, "암호 관리를 비롯한 다른 앱은 계속 돈다");
          assert.deepEqual(await data("store_query", { table: "sales" }), before);
          assert.deepEqual(await data("store_query", { table: "sales" }, "agents"), otherRows);
          await toggle(id, true);
          assert.equal(await askApp(id, null), id);
          const dir = path.join(root, id);
          cpSync(new URL("../../apps/builtin/" + id, import.meta.url), dir, { recursive: true });
          const file = path.join(dir, "lively-app.json");
          const bundle = JSON.parse(readFileSync(file, "utf8"));
          writeFileSync(file, JSON.stringify({ ...bundle, version: "9.0.0" }));
          if (id === "passwords") {
            const alone = await seedBuiltinApps(root, undefined, { only: [id] });
            assert.deepEqual(alone.updated, [], "브라우저 없이 암호 화면만 설치했습니다.");
            assert.ok(alone.skipped.includes("browser"));
            assert.notEqual((await getApp(id)).version, "9.0.0");
            cpSync(new URL("../../apps/builtin/browser", import.meta.url), path.join(root, "browser"), { recursive: true });
          }
          const result = await seedBuiltinApps(root, undefined, { only: [id] });
          if (id === "passwords") {
            assert.deepEqual(result.synced, [id]);
            assert.deepEqual(result.updated, []);
            assert.equal((await getApp(id)).source.product, "browser");
          } else assert.deepEqual(result.updated, [id]);
          assert.equal((await getApp(id)).version, "9.0.0");
          assert.deepEqual(await data("store_query", { table: "sales" }), before);
          assert.deepEqual(await data("store_query", { table: "sales" }, "agents"), otherRows);
        }
      } finally { setBuiltinServersForTest(null); }
    });


    await t.test("기존 계정·등록부 설정과 사용자 정보 복구 권한을 따로 확인한다", async () => {
      const { joinAppTools } = await import("../../dist/apps/builtin-tools.js");
      const { gatedOffToolNames } = await import("../../dist/mcp/mcp-surface.js");
      const { vaultAvailable } = await import("../../dist/vault/enabled.js");
      if (!registry.has("org_vault_set")) await joinAppTools();
      const actor = { ...admin, sessionCredential: { sessionId: "running" } };
      const callVault = (enabled, user = admin) => registry.get("org_vault_set").handler({ enabled }, user, { source: "web" });
      const held = registry.get("browser_status");
      assert.ok(held);
      for (const [id, name] of [["builder", "app_save"], ["browser", "browser_status"], ["passwords", "vault_list"], ["previews", "preview_env_list"]]) {
        await toggle(id, false);
        const off = await gatedOffToolNames();
        assert.ok(off.has(name), id);
        assert.ok(!off.has("org_app_set_enabled") && !off.has("org_vault_set"));
        await assert.rejects(registry.get(name).handler({}, actor, { source: "mcp" }), /꺼져/);
        if (id === "previews") {
          assert.ok(!off.has("repo_list"), "저장소는 미리보기를 쓰지 않는 웍스에도 필요하다");
          assert.ok(Array.isArray((await registry.get("repo_list").handler({}, actor, { source: "web" })).domainmapRepos));
        }
        if (id === "browser") {
          await assert.rejects(held.handler({}, actor, { source: "web" }), /꺼져/);
          // 암호 관리는 웹 브라우저를 꺼도 그대로 쓴다. 브라우저에 로그인을 넣고 받는 기능만 함께 멈춘다.
          assert.equal(await vaultAvailable(), true);
          for (const tool of ["vault_list", "vault_save_ask"]) assert.ok(!off.has(tool), tool);
          for (const tool of ["browser_fill_secret", "browser_capture_secret"]) assert.ok(off.has(tool), tool);
          const props = await detail("browser"), tools = props.groups.find(g => g.kind === "mcp").items;
          assert.deepEqual(props.modules.map(m => [m.id, m.enabled, m.can]), [["passwords", true, "disable"]]);
          assert.deepEqual(["vault_list", "browser_status"].map(n => tools.find(t => t.name === n).workspace), [true, false]);
          const screens = props.groups.find(g => g.kind === "screens").items;
          assert.deepEqual(["#/passwords", "#/browser"].map(n => screens.find(s => s.name === n).workspace), [true, false]);
          await callVault(false);
          assert.equal(await vaultAvailable(), false);
          assert.deepEqual((await detail("browser")).modules.map(m => [m.id, m.enabled, m.can]), [["passwords", false, "enable"]]);
          assert.equal((await getApp("browser")).enabled, false, "암호 관리를 바꿔도 웹 브라우저는 그대로다");
          await callVault(true);
        }
        if (id === "passwords") {
          assert.equal(await vaultAvailable(), false);
          assert.ok(off.has("browser_fill_secret"));
          assert.ok(!off.has("browser_status"));
          await assert.rejects(callVault(true, { ...admin, appId: "sales-test" }), /자격/);
          assert.equal(await vaultAvailable(), false);
          await callVault(true);
          assert.equal(await vaultAvailable(), true);
        }
        await toggle(id, true);
        assert.ok(!(await gatedOffToolNames()).has(name));
      }
      const protectedApp = "vault-use";
      const needsVault = { dependencies: [{ app: "passwords" }] };
      await install(protectedApp, needsVault);
      await install("vault-middle", needsVault);
      await toggle(protectedApp, false);
      await callVault(false);
      await toggle("passwords", true);
      assert.equal(await vaultAvailable(), false, "기존 관리자 설정을 등록부가 우회하지 않는다");
      assert.equal((await detail("passwords")).status, "disabled");
      assert.ok((await gatedOffToolNames()).has("vault_list"));
      try {
        await assert.rejects(install("vault-dependent", needsVault), /필요/);
        await assert.rejects(install("vault-indirect", { dependencies: [{ app: "vault-middle" }] }), /필요/);
        await assert.rejects(toggle(protectedApp, true), /필요/);
        assert.equal((await getApp(protectedApp)).enabled, false);
        assert.equal(await getApp("vault-dependent"), null);
      } finally { await callVault(true); }
      await toggle(protectedApp, true);
      assert.equal((await getApp(protectedApp)).enabled, true);
      assert.equal(await vaultAvailable(), true);
    });


    await t.test("비활성 전에 발급한 로그인으로 열린 연결에서 목록과 호출을 즉시 갱신한다", async () => {
      const { default: express } = await import("express");
      const { mintToken } = await import("../../dist/org/store/tokens.js");
      const { BearerVerifier } = await import("../../dist/auth/bearer.js");
      const { bearerWithResourceMetadata } = await import("../../dist/auth/http-auth.js");
      const { registerMcpTransport } = await import("../../dist/boot/mcp-transport.js");
      const { getSession } = await import("../../dist/mcp-sessions.js");
      const app = express().use(express.json());
      const saved = process.env.LIVELY_MCP_SESSIONED;
      process.env.LIVELY_MCP_SESSIONED = "on";
      const login = await mintToken({ userId: admin.userId, memberId: admin.userId, scopes: admin.scopes, label: "device-cli" }, "pgt");
      registerMcpTransport(app, bearerWithResourceMetadata(new BearerVerifier()));
      const server = app.listen(0, "127.0.0.1");
      await new Promise((resolve, reject) => { server.once("listening", resolve); server.once("error", reject); });
      const address = "http://127.0.0.1:" + server.address().port + "/mcp";
      let seq = 0;
      const headers = { authorization: "Bearer " + login.token, "content-type": "application/json", accept: "application/json, text/event-stream" };
      const rpc = async (method, params = {}) => {
        const notification = method.startsWith("notifications/");
        const response = await fetch(address, { method: "POST", headers, signal: AbortSignal.timeout(30_000),
          body: JSON.stringify({ jsonrpc: "2.0", ...(notification ? {} : { id: ++seq }), method, params }) });
        assert.ok(response.ok, method + " " + response.status);
        if (method === "initialize") {
          const session = response.headers.get("mcp-session-id");
          assert.ok(session);
          headers["mcp-session-id"] = session;
        }
        const text = await response.text();
        if (notification) return;
        const payload = text.startsWith("{") ? text : text.split("\n").find(line => line.startsWith("data:"))?.slice(5);
        assert.ok(payload, method);
        return JSON.parse(payload);
      };
      const list = async () => new Set((await rpc("tools/list")).result.tools.map(tool => tool.name));
      try {
        await rpc("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "test", version: "1" }, capabilities: {} });
        await rpc("notifications/initialized");
        assert.ok((await list()).has("browser_status"));
        await toggle("browser", false);
        const after = await list();
        assert.ok(!after.has("browser_status"));
        assert.ok(after.has("repo_list"));
        const denied = await rpc("tools/call", { name: "browser_status", arguments: {} });
        assert.ok(denied.error || denied.result?.isError);
        assert.match(JSON.stringify(denied), /꺼져/);
        await toggle("browser", true);
        assert.ok((await list()).has("browser_status"));
        const closed = await fetch(address, { method: "DELETE", headers });
        assert.ok(closed.ok);
        assert.equal(getSession(headers["mcp-session-id"]), undefined);
        delete headers["mcp-session-id"];
      } finally {
        if (headers["mcp-session-id"]) await fetch(address, { method: "DELETE", headers }).catch(() => {});
        await new Promise(resolve => server.close(resolve));
        if (saved === undefined) delete process.env.LIVELY_MCP_SESSIONED;
        else process.env.LIVELY_MCP_SESSIONED = saved;
      }
    });

    await t.test("기본 제공이 끝난 앱의 웍스 수정판과 자료는 정비 뒤에도 남는다", async () => {
      const { installLoadedApp } = await import("../../dist/apps/install-run.js");
      const { loadAppPackage } = await import("../../dist/apps/loader.js");
      const { qualifiedAppTable, SHARED_APP_SCHEMA } = await import("../../dist/apps/store-ddl.js");
      const id = "deck-edit";
      assert.equal(await getApp(id), null);
      const dir = mkdtempSync(path.join(root, "old-"));
      writeFileSync(path.join(dir, "lively-app.json"), JSON.stringify({
        id, title: "이전 수정판", version: "3.0.0",
        data: { tables: [{ name: "docs", columns: [{ name: "note", type: "text" }] }] },
      }));
      const loaded = await loadAppPackage(dir, { builtin: true });
      await installLoadedApp(loaded, { kind: "builtin", builtin_id: id, overrides_builtin: true }, { actor: admin.userId });
      const table = qualifiedAppTable(SHARED_APP_SCHEMA, id, "docs");
      const original = (await pool.query("INSERT INTO " + table + "(note) VALUES ('원래 문서') RETURNING id,note")).rows;
      await seedBuiltinApps();
      const kept = await detail(id);
      assert.equal(kept.origin, "modified");
      assert.equal(kept.version, "3.0.0");
      assert.equal(kept.status, "active");
      assert.deepEqual((await pool.query("SELECT id,note FROM " + table)).rows, original);
    });

    await t.test("같은 키를 쓰는 기존 웍스 앱과 수정판을 자동 갱신에서 보존한다", async () => {
      await pool.query("UPDATE org_app SET source=$1::jsonb, version='3.1.0' WHERE id='builder'",
        [JSON.stringify({ kind: "inline" })]);
      await pool.query("UPDATE org_app SET source=$1::jsonb, version='3.2.0' WHERE id='browser'",
        [JSON.stringify({ kind: "builtin", overrides_builtin: true, builtin_id: "browser" })]);
      await seedBuiltinApps();
      const own = await detail("builder");
      assert.equal(own.origin, "custom");
      assert.equal(own.version, "3.1.0");
      assert.equal((await detail("builder", "screen")).status, "uninstalled");
      const override = await detail("browser");
      assert.equal(override.origin, "modified");
      assert.equal(override.version, "3.2.0");
      assert.notEqual((await getApp("browser")).builtin_version, override.version);
    });

    await t.test("기본 앱 설치에 실패한 행이 남아 있어도 두 설정에서 변경 없음으로 응답하지 않는다", async () => {
      const { switchAgentRecord } = await import("../../dist/capabilities/record-switch.js");
      const turnOn = async () => [
        (await registry.get("org_vault_set").handler({ enabled: true }, admin, { source: "web" })).app,
        (await switchAgentRecord(true, admin.userId, "web", {}, { withoutDefaultAgent: true })).app,
      ];
      await pool.query("UPDATE org_app SET status='failed' WHERE id IN ('passwords','agent-record')");
      await pool.query("ALTER TABLE org_app ADD CONSTRAINT fail_retry CHECK (id NOT IN ('passwords','agent-record') OR status <> 'active')");
      try {
        assert.deepEqual(await turnOn(), ["failed", "failed"]);
      } finally { await pool.query("ALTER TABLE org_app DROP CONSTRAINT fail_retry"); }
      assert.deepEqual(await turnOn(), ["installed", "installed"]);
      assert.deepEqual(await turnOn(), ["unchanged", "unchanged"]);
      await pool.query("UPDATE org_app SET source=$1::jsonb WHERE id IN ('passwords','agent-record')", [JSON.stringify({ kind: "inline" })]);
      assert.deepEqual(await turnOn(), ["failed", "failed"], "같은 키의 웍스 앱이 기본 앱 설치를 대신할 수 없다");
    });
  } finally {
    await pool?.end().catch(() => {});
    if (created) await owner.query("DROP DATABASE " + db + " WITH (FORCE)");
    await owner.end();
    rmSync(root, { recursive: true, force: true });
  }
});
