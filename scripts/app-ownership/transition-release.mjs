// verify-transition.mjs 전용 자식 프로세스. 앱과 코어는 시험할 판에서만 가져온다.
import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { seedAgentApp, checkAgentApp, checkAgentAppIsolation } from "./transition-agent-app.mjs";

const [root, action, mode, consumer] = process.argv.slice(2);
assert.ok(process.send);
const target = new URL(process.env.ITEMS_DATABASE_URL);
assert.match(target.pathname, /^\/lively_pgt_transition_[a-f0-9]{32}$/);
const fresh = mode === "true";
const current = ["upgrade", "resume", "interrupt", "interrupt-isolated", "pending"].includes(action) || (fresh && action !== "rollback");
const load = (name, folder = root) => import(pathToFileURL(join(folder, "dist", name + ".js")).href);
const { itemsPool: pool } = await load("db/client");
const rows = async (sql, args = []) => (await pool.query(sql, args)).rows;
const one = async (sql, args) => {
  const result = await rows(sql, args);
  assert.equal(result.length, 1, sql);
  return result[0];
};
assert.equal((await one("SELECT current_database() AS db")).db, target.pathname.slice(1));
const oldTool = "org_distiller_list", newTool = "org_distill_duty_list";
const scheduled = "transition-once";
const owner = "pgt-owner", other = "pgt-other";

async function boot() {
  if (action === "source") await rows("CREATE EXTENSION IF NOT EXISTS vector");
  const { initAllSchemas } = await load("boot/schemas");
  await initAllSchemas({ quiet: true, onDataStep: s => {
    if (action === "interrupt" && s.phase === "schema" && s.name === "servers") process.exit(86);
    if (action === "interrupt-isolated" && s.phase === "isolate") process.exit(88);
  } });
  assert.ok(!action.startsWith("interrupt"), "중단 지점에 도달하지 않았습니다.");
  const { seedBuiltinApps } = await load("apps/seed");
  // 별도 새 웍스 표시를 받지 않는 자체 설치 첫 부팅과 주기 정비도 같은 기본값을 따라야 한다.
  await seedBuiltinApps(join(root, "apps/builtin"));
}

async function source() {
  if (fresh) {
    for (const id of ["learn", "sources", "agent-record", "agile", "connect", "builder", "browser", "passwords", "previews"]) {
      const app = await one("SELECT enabled,status FROM org_app WHERE id=$1", [id]);
      assert.equal(app.status, "active", id);
      assert.equal(app.enabled, !["builder", "passwords", "previews"].includes(id), id);
    }
  } else {
    // 기준판도 새 웍스에 안내문을 켠다. 여기서는 이전부터 안내문과 선택 앱을 따로 관리한 웍스를 재현한다.
    await rows("UPDATE org_runtime_config SET agile=false,vault=false WHERE id=1");
    const prior = await one("SELECT to_jsonb(c) AS opts FROM org_runtime_config c WHERE id=1");
    if ("use_run_guide" in prior.opts) await rows("UPDATE org_runtime_config SET use_run_guide=false WHERE id=1");
    if ("optional_apps_start_disabled" in prior.opts) await rows("UPDATE org_runtime_config SET optional_apps_start_disabled=false WHERE id=1");
    await rows("UPDATE org_app SET enabled=false WHERE id IN ('agile','passwords','connect','browser')");
  }
  await rows(`
    INSERT INTO org_member(id, display_name, scopes) VALUES
      ('pgt-owner','관리자','["memory","runtime","admin"]'), ('pgt-other','구성원','["memory"]');
    INSERT INTO agent(key,name,sponsor_member,created_by,stage,charter_md) VALUES
      ('pgt-worker','처리 담당','pgt-owner','pgt-owner','working','자료 정리'),
      ('pgt-retired','이전 담당','pgt-owner','pgt-owner','retired','은퇴 전 역할');
    INSERT INTO knowledge(name,title,body_md,visibility)
      VALUES ('pgt-memory','개인 메모','저장된 본문','members');
    INSERT INTO knowledge_member(name,subject_kind,member_id) VALUES ('pgt-memory','member','pgt-owner');
    WITH src AS (INSERT INTO source(title,visibility) VALUES ('비공개 자료','members') RETURNING id)
      INSERT INTO source_member(source_id,subject_kind,member_id) SELECT id,'member','pgt-owner' FROM src;
    WITH p AS (INSERT INTO project(name,created_by,invite_only) VALUES ('기존 프로젝트','pgt-owner',true) RETURNING id),
      members AS (INSERT INTO project_member(project_id,member_id,status_message) SELECT id,'pgt-owner','검토' FROM p)
      INSERT INTO task_attachment(task_id,external_id,title,url) SELECT id,'pgt-ref','첨부','fixture.txt' FROM p;
    INSERT INTO org_tool(name,kind,enabled,auto_approve) VALUES ('org_distiller_list','builtin',false,false);
    INSERT INTO org_hook(id,event,source_code,enabled) VALUES ('pgt-common','PreToolUse','process.exit(0)',true);
    UPDATE org_app SET source='{"kind":"builtin","overrides_builtin":true,"builtin_id":"browser"}',
      version='3.2.0' WHERE id='browser';
    INSERT INTO org_app(id,title,manifest,source,status,enabled,visibility,made_by,owner_member)
      VALUES ('pgt-private','개인 앱','{"id":"pgt-private","version":"1.0.0","title":"개인 앱"}','{"kind":"inline"}',
        'active',true,'me','pgt-owner','pgt-owner');
    INSERT INTO org_app_grant(app_id,member_id,scopes,tools,revoked_at) VALUES
      ('pgt-private','pgt-owner','["memory"]','["org_distiller_list"]',NULL),
      ('pgt-private','pgt-other','["memory"]','["org_distiller_list"]',now());
    INSERT INTO org_task(requester,prompt,harness,status,agent_key)
      VALUES ('pgt-owner','대기 중인 위탁','codex','queued','pgt-worker');
    INSERT INTO agent_run_policy(run_id,agent_id,mode,identity_kind,identity_member,requester,
      requester_key,audience,output,version)
      SELECT 'pgt-run',id,'autonomous','agent','agent:pgt-worker','{"trigger":"schedule"}',
        'pgt-owner','{"scope":"private","memberId":"pgt-owner"}','{}','1' FROM agent WHERE key='pgt-worker';
    INSERT INTO agent_access_request(run_id,agent_id,requester,requester_key,kind,capability,resource,audience,
      audience_key,title,what,reason,approver,choices,expires_at,input)
      SELECT 'pgt-run',id,'{"system":"lively","externalId":"pgt-owner","memberId":"pgt-owner"}','pgt-owner','data','knowledge_get','pgt-memory',
        '{"scope":"private","memberId":"pgt-owner","placeKey":"pgt-private"}',
        'pgt-owner','확인 요청','메모 읽기','검토 필요','pgt-owner','["once","deny"]',now()+interval '1 day','{"name":"pgt-memory"}'
      FROM agent WHERE key='pgt-worker';
    UPDATE org_cron SET enabled=false;
    INSERT INTO org_cron(id,label,action,params,interval_sec,enabled,run_once) VALUES
      ('transition-once','한 번만 실행','metric_measure','{}',86400,true,true),
      ('transition-off','멈춘 일정','metric_measure','{}',86400,false,false);
    INSERT INTO mcp_call_log(tool,harness,actor,called_at,ok) VALUES
      ('org_distiller_list','codex','pgt-owner','2025-01-17T02:01Z',true),
      ('knowledge_get','codex','pgt-owner','2025-01-17T02:02Z',false),
      ('knowledge_get','app-ui','pgt-owner','2025-01-17T02:14Z',true);
  `);
  if (fresh) {
    const { registry } = await load("capabilities/index");
    const admin = { userId: owner, scopes: ["memory", "runtime", "admin"], projects: ["*"] };
    const choose = (app_id, enabled) => registry.get("org_app_set_enabled").handler({ app_id, enabled }, admin, { source: "web" });
    await choose("builder", true);
    await choose("previews", true);
    await choose("previews", false);
  }
  await seedAgentApp(rows, owner);
  const result = await notify("pgt-before");
  assert.ok(result.ok && result.notification, "기준판 알림을 저장하지 못했습니다.");
}

async function notify(key) {
  const { notifySystem } = await load("apps/notify");
  return notifySystem({ memberId: owner, title: "승인 대기", kind: "app", dedupe_key: key, cooldownMs: 86_400_000 });
}

async function checks() {
  const { listEnabledHooks } = await load("org/store/hooks");
  const hooks = (await listEnabledHooks("codex", owner)).map(h => h.id);
  assert.ok(hooks.includes("pgt-common"));
  assert.equal(hooks.includes("pgt-private-hook"), false, "일반 대화로 앱 전용 훅이 전달됐습니다.");
  const { getApp, getActiveGrant } = await load("org/store/apps");
  const { viewAppFor } = await load("apps/app-view");
  const app = await getApp("pgt-private");
  assert.equal((await viewAppFor(app, { userId: owner, scopes: ["memory"] })).view, "installed");
  assert.equal((await viewAppFor(app, { userId: other, scopes: ["memory"] })).view, "none");
  const { joinAppTools } = await load("apps/builtin-tools");
  const { registry } = await load("capabilities/index");
  if (!registry.has(newTool)) {
    await joinAppTools();
    assert.ok(registry.has(newTool), "기준판과 현재 판의 기본 앱을 빌드하세요.");
  }
  const { currentToolName, namesTool, useCurrentNames } = await load("mcp/tool-names");
  const { listBuiltinOverrides } = await load("org/store/tools");
  const grant = await getActiveGrant("pgt-private", owner);
  assert.ok(namesTool(grant.tools, newTool));
  assert.equal(await getActiveGrant("pgt-private", other), null);
  assert.equal(currentToolName(oldTool), newTool);
  assert.equal((await listBuiltinOverrides()).get(newTool), false);
  const request = { id: 171, method: "tools/call", params: { name: oldTool } };
  useCurrentNames(request);
  assert.equal(request.params.name, newTool);
  assert.equal(request.id, 171);
  const { pendingFor } = await load("v6/record/access");
  assert.equal((await pendingFor(owner)).length, 1, "본인의 기존 요청을 찾을 수 없습니다.");
  assert.equal((await pendingFor(other)).length, 0);
}

async function snapshot(specs) {
  const result = {};
  for (const [name, sql] of Object.entries(specs)) {
    result[name] = await rows(sql);
    assert.ok(result[name].length > 0, name + " 기록이 사라졌습니다.");
  }
  return result;
}
async function legacy() {
  await checks();
  const state = await snapshot({
    config: "SELECT tenant_id,id,hooks,agile,vault,agent_record FROM org_runtime_config WHERE id=1",
    people: "SELECT id,kind,scopes,state FROM org_member WHERE id IN ('pgt-owner','pgt-other','pgt-assignee') ORDER BY id",
    agents: "SELECT id,key,member_id,sponsor_member,stage,charter_md FROM agent WHERE key LIKE 'pgt-%' ORDER BY id",
    memory: "SELECT name,title,body_md,visibility FROM knowledge WHERE name='pgt-memory'",
    access: "SELECT name,subject_kind,member_id FROM knowledge_member WHERE name='pgt-memory' ORDER BY member_id",
    source: "SELECT s.id,s.visibility,m.subject_kind,m.member_id FROM source s JOIN source_member m ON s.id=m.source_id WHERE s.title='비공개 자료' ORDER BY member_id",
    project: `SELECT p.id,p.name,m.member_id,m.role,m.status_message,a.id AS attachment,a.url,a.external_id
      FROM project p JOIN project_member m ON p.id=m.project_id JOIN task_attachment a ON p.id=a.task_id
      WHERE a.external_id='pgt-ref' ORDER BY m.member_id`,
    tools: "SELECT name,kind,enabled,auto_approve FROM org_tool WHERE name IN ('org_distiller_list','org_distill_duty_list') ORDER BY name",
    apps: "SELECT id,enabled,status,visibility,owner_member FROM org_app WHERE id NOT IN ('dashboard','company-brain','projects')" +
      (fresh ? " AND id <> 'trash'" : "") + " ORDER BY id",
    override: "SELECT id,version,source FROM org_app WHERE id='browser'",
    consent: "SELECT * FROM org_app_grant WHERE app_id IN ('pgt-private','pgtnotes') ORDER BY app_id,member_id",
    paused: "SELECT id,params,enabled,run_once,last_run_at FROM org_cron WHERE id='transition-off'",
    pending: "SELECT id,run_id,agent_id,approver,capability,resource,input,status,choice,decided_by,expires_at FROM agent_access_request WHERE run_id='pgt-run'",
    task: "SELECT id,requester,agent_key,prompt,status FROM org_task WHERE requester='pgt-owner'",
    notice: "SELECT id,app_id,member_id,title,dedupe_key FROM org_app_notification WHERE dedupe_key='pgt-before'",
    calls: "SELECT tool,harness,actor,called_at,ok FROM mcp_call_log WHERE actor='pgt-owner' ORDER BY called_at",
  });
  assert.equal(state.override[0].version, "3.2.0");
  assert.equal(state.apps.find(a => a.id === "browser")?.enabled, fresh, "새 웍스에서만 브라우저를 켜고 기존의 끔 설정은 보존합니다.");
  const { canSeeProjectRow, canSeeKnowledge } = await load("v6/visibility");
  const { canSeeSource } = await load("v6/source-store");
  for (const viewer of [owner, other]) {
    assert.equal(await canSeeProjectRow(Number(state.project[0].id), viewer), viewer === owner, "초대제 프로젝트");
    assert.equal(await canSeeSource(Number(state.source[0].id), viewer), viewer === owner, "비공개 자료");
    assert.equal(await canSeeKnowledge(state.memory[0].name, viewer), viewer === owner, "비공개 지식");
  }
  assert.equal(state.pending[0].status, "pending");
  assert.equal(state.task[0].status, "queued");
  assert.equal(state.apps.find(a => a.id === "connect")?.enabled, fresh);
  if (fresh) {
    const trash = await rows("SELECT status,source->>'kind' AS kind FROM org_app WHERE id='trash'");
    if (action === "rollback" || action === "resume") {
      // 구판이 되살려도 설치 위조나 데이터 유실이 없어야 한다. 신판 런처에는 별도 휴지통이 없다.
      assert.deepEqual(trash, [{status: "active",kind: "builtin"}]);
    } else assert.deepEqual(trash, []);
    assert.equal(state.apps.find(a => a.id === "builder")?.enabled, true, "사용자가 켠 앱");
    assert.equal(state.apps.find(a => a.id === "previews")?.enabled, false, "사용자가 끈 앱");
  }
  assert.equal(state.agents.find(a => a.key === "pgt-retired")?.stage, "retired");
  assert.equal((await rows("SELECT * FROM agent_access_grant")).length, 0);
  return state;
}

async function metrics(tenant) {
  if (!consumer) return null;
  const api = await load("workspace-metrics", consumer);
  const old = await load("fixtures/workspace-metrics", consumer);
  const date = [new Date("2025-01-17T00:00Z"), new Date("2025-01-18T00:00Z")];
  const collect = async sql => {
    const c = await pool.connect();
    try {
      const result = await api.readMetrics(c, tenant, [
        [sql.STOCK_SQL, []], [sql.TOOL_SQL, date], [sql.MINUTES_SQL, date],
        // 이전 집계는 종료 시각을 인수로 받지 않는다. 같은 시험 기간에 발생한 행만 입력했다.
        [sql.SIGNAL_SQL, sql === old ? [date[0]] : date],
      ]);
      return result.map(group => group.map(row => JSON.stringify(row)).sort());
    } finally { c.release(); }
  };
  const reference = await collect(old);
  assert.equal(reference[1].length, 2);
  assert.equal(reference[2].length, 1);
  assert.equal(Number(JSON.parse(reference[2][0]).n), 10);
  if (current) assert.deepEqual(await collect(api), reference, "두 집계 경로가 다릅니다.");
  return reference;
}

async function addCurrentData() {
  await rows(`
    -- 같은 대화에 진행 중인 독립 요청 두 개와 아직 닫히지 않은 처리 구간을 남긴다.
    WITH ongoing AS (
      INSERT INTO session_run(session_id,owner,agent_key,source,revision,event_key,current_event,audience,state,request_ref)
        SELECT 'box-pgt-owner-5432abcd','pgt-owner','pgt-worker','web','r1',e,e,'pgt-owner','running',e
          FROM (VALUES ('pgt-open-a'),('pgt-open-b')) AS requests(e)
        RETURNING id,session_id,current_event
    )
    INSERT INTO session_run_segment(run_id,session_id,n,harness,reason,events)
      SELECT id,session_id,1,'claude','start',ARRAY[current_event] FROM ongoing;
    WITH memory AS (
      INSERT INTO knowledge_agent_memory(name,owner_agent,author,personal_member,title,body_md,derived_from)
        SELECT 'pgt-private-memory',a.id,'pgt-owner','pgt-owner','개인 기억','개인 기록',ARRAY[s.id]
        FROM agent a,source s WHERE a.key='pgt-worker' AND s.title='비공개 자료'
        RETURNING id,owner_agent,version
    ) INSERT INTO agent_memory_review(kind,actor,agent_id,purpose,memory_id,memory_version)
        SELECT 'save','pgt-owner',owner_agent,'기록 보존',id,version FROM memory;
    INSERT INTO agent_run_settings(layer,subject,revision,settings,updated_by)
      VALUES ('agent','pgt-worker',1,'{"model":"fixture"}','pgt-owner');
    INSERT INTO org_hook(id,event,enabled,app_id,app_installed_at,app_enabled,source_code)
      SELECT 'pgt-private-hook','PreToolUse',false,id,installed_at,true,'process.exit(0)' FROM org_app WHERE id='pgt-private';
  `);
}

async function runOnce(first) {
  // 앱의 외부 작업만 시험 함수로 바꾼다. 예약, 점유, 결과 기록, 알림 중복 방지는 제품 경로를 탄다.
  assert.equal((await notify("pgt-before")).suppressed, true);
  const { CRON_ACTIONS } = await load("scheduler/registry");
  const { runSchedulerTickOnce } = await load("scheduler/engine");
  const task = CRON_ACTIONS.find(a => a.key === "metric_measure");
  const original = task.run;
  let calls = 0;
  task.run = async () => {
    calls++;
    const result = await notify("pgt-fired");
    assert.ok(result.notification, "같은 예약이 다시 실행됐습니다.");
    return { status: "ok", summary: { accepted: true } };
  };
  const job = () => one("SELECT enabled,last_run_at,last_status FROM org_cron WHERE id=$1", [scheduled]);
  try {
    assert.deepEqual((await rows("SELECT id FROM org_cron WHERE enabled ORDER BY id")).map(r => r.id), first ? [scheduled] : []);
    await runSchedulerTickOnce();
    for (let n = 0; n < 200 && (await job()).enabled; n++) await delay(25);
    await runSchedulerTickOnce();
    const state = await job();
    assert.equal(state.enabled, false);
    assert.equal(state.last_status, "ok");
    assert.equal(calls, first ? 1 : 0);
    assert.equal((await notify("pgt-fired")).suppressed, true);
  } finally { task.run = original; }
}

async function compareGuide() {
  const config = await one("SELECT to_jsonb(c)->'use_run_guide' AS use_guide, " +
    "to_jsonb(c)->'optional_apps_start_disabled' AS optional_off FROM org_runtime_config c WHERE id=1");
  if (current || action === "rollback") assert.equal(config.optional_off, fresh);
  if (current) {
    const { readGuide } = await load("agent-runtime/guide-store");
    const { defaultGuide } = await load("agent-runtime/guidance");
    const guide = await readGuide();
    assert.deepEqual(guide, defaultGuide(fresh), "실행기의 안내문이 다릅니다.");
    assert.equal(Object.keys(guide.purposes).length, 8);
    for (const text of [guide.common, ...Object.values(guide.purposes)]) assert.equal(Boolean(text), fresh);
    assert.equal(config.use_guide, fresh);
  } else if (action === "rollback") assert.equal(config.use_guide, fresh);
  return config;
}

async function sendOperation(key, invoke) {
  const { requestOnce } = await load("capabilities/request-once");
  return requestOnce("app_notify", { userId: owner, appId: "pgt-private" }, { member: owner }, key, invoke);
}

async function interruptedRequest() {
  await sendOperation("pgt-done", async () => assert.ok((await notify("pgt-done")).notification));
  await assert.rejects(sendOperation("pgt-unknown", async () => { throw Error("처리 중 연결 종료"); }), /연결 종료/);
  await sendOperation("pgt-partial", async () => {
    assert.ok((await notify("pgt-partial")).notification);
    process.exit(87);
  });
  assert.fail("진행 중인 작업을 중단하지 못했습니다.");
}

async function checkInterruptedRequest() {
  assert.deepEqual((await rows("SELECT state FROM org_operation_request ORDER BY state")).map(r => r.state),
    ["finished", "pending", "unknown"]);
  if (action === "resume") {
    for (const [id, state] of [["done", "finished"], ["partial", "pending"], ["unknown", "unknown"]]) {
      await assert.rejects(sendOperation("pgt-" + id, async () => assert.fail("같은 요청을 다시 실행했습니다.")),
        e => e.status === 409 && e.body?.code === "request_" + state);
    }
  }
  for (const id of ["pgt-partial", "pgt-done"]) {
    await one("SELECT id FROM org_app_notification WHERE dedupe_key=$1", [id]);
  }
}

async function run() {
  if (action === "pending") return interruptedRequest();
  if (action === "inspect") assert.equal((await one("SHOW default_transaction_read_only")).default_transaction_read_only, "on");
  if (action !== "inspect") await boot();
  if (action === "source") await source();
  if (action === "upgrade") await addCurrentData();
  const active = ["upgrade", "resume", "rollback"].includes(action);
  if (active) await checkAgentApp({ load, owner, current, grant: action === "upgrade" });
  if (action === "upgrade") await checkAgentAppIsolation({ load, pool, consumer: fresh ? "" : consumer });
  if (action === "resume" || action === "rollback") await checkInterruptedRequest();
  if (active) await runOnce(action === "upgrade");
  const state = async () => {
    const old = await legacy();
    const guide = await compareGuide();
    const counts = await metrics(old.config[0].tenant_id);
    const extension = !active ? null : await snapshot({
      requests: `SELECT r.id,r.session_id,r.request_ref,r.owner,r.agent_key,r.current_event,r.state,r.ended_at,
                        s.id AS segment,s.n,s.events,s.ended_at AS segment_end
                   FROM session_run r JOIN session_run_segment s ON s.run_id=r.id
                  WHERE r.session_id='box-pgt-owner-5432abcd' ORDER BY r.request_ref,s.n`,
      products: "SELECT id,enabled,status FROM org_app WHERE id IN ('dashboard','company-brain','projects') ORDER BY id",
      memory: "SELECT * FROM knowledge_agent_memory WHERE personal_member='pgt-owner'",
      review: "SELECT * FROM agent_memory_review WHERE actor='pgt-owner'",
      settings: "SELECT * FROM agent_run_settings WHERE subject='pgt-worker'",
      assignedApp: "SELECT * FROM org_agent_app_grant WHERE app_id='pgtnotes' AND member_id='pgt-assignee'",
      privateHook: "SELECT id,enabled,app_id,app_installed_at,app_enabled FROM org_hook WHERE id='pgt-private-hook'",
      done: "SELECT id,enabled,last_run_at,last_status,last_summary FROM org_cron WHERE id='transition-once'",
      sent: "SELECT id,member_id,dedupe_key FROM org_app_notification WHERE dedupe_key='pgt-fired'",
    });
    if (active) {
      assert.deepEqual(extension.requests.map(r => r.request_ref), ["pgt-open-a","pgt-open-b"]);
      assert.ok(extension.requests.every(r => r.state === "running" && !r.ended_at && !r.segment_end));
      assert.deepEqual(extension.products.map(a => a.id), ["company-brain","dashboard","projects"]);
      assert.ok(extension.products.every(a => a.status === "active" && a.enabled));
      assert.equal(extension.sent.length, 1);
      assert.equal(extension.privateHook[0].enabled, false);
      assert.equal(extension.privateHook[0].app_enabled, true);
    }
    return { legacy: old, metrics: counts, guide, extension };
  };
  const result = await state();
  if (action === "upgrade" || action === "resume") {
    await boot();
    await checkAgentApp({ load, owner, current, grant: false });
    await runOnce(false);
    assert.deepEqual(await state(), result, "같은 판에서 초기화를 반복한 뒤 달라졌습니다.");
  }
  if (action === "resume") {
    const { decideFromInbox, pendingFor } = await load("v6/record/access");
    const approval = "a" + result.legacy.pending[0].id;
    assert.equal((await decideFromInbox(approval, other, "deny")).status, "not_allowed");
    assert.equal((await decideFromInbox(approval, owner, "deny")).status, "denied");
    assert.equal((await pendingFor(owner)).length, 0);
    assert.equal((await rows("SELECT * FROM agent_access_grant")).length, 0);
    assert.equal((await rows("SELECT * FROM knowledge WHERE name='pgt-memory'")).length, 1);
  }
  return result;
}

try {
  const result = await run();
  process.send(result);
} finally { await pool.end(); }
