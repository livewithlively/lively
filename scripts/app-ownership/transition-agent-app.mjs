// verify-transition 전용. 구판도 아는 설치 앱과 철회한 개인 동의를 먼저 만든다.
// 신판에서 관리자가 같은 사람에게 맡긴 일이 구판의 일반 사용 동의로 보이면 안 된다.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const member = "pgt-assignee", agent = "pgt-worker", app = "pgtnotes", name = "pgtnotes_read";
const manifest = {
  id: app, title: "설치 판 확인", version: "1.0.0",
  mcp_tools: [{ name, description: "승인한 도구입니다.", level: "L0", run: { kind: "transition" } }],
};

export async function seedAgentApp(rows, owner) {
  await rows(`INSERT INTO org_member(id,kind,display_name,scopes)
    VALUES ($1,'agent','처리 담당','["items","context","memory"]')`, [member]);
  await rows("UPDATE agent SET member_id=$1 WHERE key=$2", [member, agent]);
  await rows(`INSERT INTO org_app(id,title,version,manifest,source,status,enabled,visibility,made_by,owner_member,
      content_hash,current_version_no)
    VALUES ($1,$2,$3,$4::jsonb,'{"kind":"inline"}','active',true,'all',$5,$5,repeat('d',64),1)`,
    [app, manifest.title, manifest.version, JSON.stringify(manifest), owner]);
  await rows(`INSERT INTO org_app_grant(app_id,member_id,scopes,tools,revoked_at) VALUES
      ($1,$2,'["memory"]','[]',NULL), ($1,$3,'["memory"]','[]',now())`, [app, owner, member]);
}

export async function checkAgentApp({ load, owner, current, grant }) {
  const { registerAppMcpExecutor } = await load("apps/app-mcp-executors");
  const { getActiveGrant, listActiveGrants } = await load("org/store/apps");
  const { registerAppDeclaredTools } = await load("mcp/app-declared-tools");
  const { CONSENT_REQUIRED } = await load("apps/app-consent");
  const calls = [];
  const off = registerAppMcpExecutor({
    kind: "transition", call: async c => { calls.push(c.caller.userId); return { data: { ok: true } }; },
  });
  try {
    if (current) {
      const { agentAppsForAdmin, assignedApps, setAgentApp } = await load("apps/agent-assignment");
      if (grant) {
        const before = await agentAppsForAdmin(agent);
        const item = before.apps.find(a => a.id === app);
        assert.ok(item?.available && !item.allowed, "이전 판의 동의를 에이전트 배정으로 가져오지 않습니다.");
        await setAgentApp(agent, {
          app, release: item.release, revision: before.revision, allow: true, reason: "자료 정리",
        }, owner);
      }
      const assigned = await assignedApps(member, agent);
      assert.deepEqual(assigned.map(x => [x.id, x.tools.map(t => t.name)]), [[app, [name]]]);
      assert.deepEqual(await assignedApps(member, "pgt-retired"), []);
    }

    // 구판은 동의 전 일반 공개 앱도 안내 문구로 목록에 올린다. 실제 호출·개인 동의도 별도로 검사한다.
    assert.equal(await getActiveGrant(app, member), null, "배정이 일반 사용 동의로 넘어갔습니다.");
    assert.equal((await listActiveGrants(member)).some(g => g.app_id === app), false);
    for (const userId of [member, owner]) {
      const user = { userId, scopes: ["items", "context", "memory"], projects: ["*"] };
      let registered;
      const server = { registerTool(key, opts, handler) { if (key === name) registered = { opts, handler }; } };
      await registerAppDeclaredTools(server, user, { readOnly: false });
      assert.ok(registered, "구판부터 사용하던 공개 앱의 안내 또는 도구가 사라졌습니다.");
      const result = await registered.handler({}, { authInfo: { extra: user } });
      if (userId === member) {
        assert.notEqual(registered.opts.description, manifest.mcp_tools[0].description);
        assert.equal(result._meta?.["lively/code"], CONSENT_REQUIRED);
      } else {
        assert.equal(registered.opts.description, manifest.mcp_tools[0].description);
        assert.ok(!result.isError);
      }
    }
    assert.deepEqual(calls, [owner], "사용 동의가 있는 사람만 일반 도구를 실행해야 합니다.");
  } finally { off(); }
}

// 임시 역할과 행은 한 트랜잭션에서만 만든다. 비로그인 역할이고 실패해도 모두 롤백한다.
// 기존 웍스에는 관리형 설정을, 신규 웍스에는 자체 설치 설정을 적용한다.
export async function checkAgentAppIsolation({ load, pool, consumer }) {
  const { appRoleName, ensureTenantPolicies } = await load("org/tenancy/activate");
  const client = await pool.connect();
  const sql = (q, args) => client.query(q, args);
  const count = async () => (await sql("SELECT 1 FROM org_agent_app_grant")).rowCount;
  const tenant = id => sql("SELECT set_config('app.tenant_id',$1,true)", [id]);
  const reject = async (q, args, code) => {
    await sql("SAVEPOINT blocked");
    await assert.rejects(sql(q, args), e => e.code === code);
    await sql("ROLLBACK TO blocked");
    await sql("RELEASE blocked");
  };
  try {
    await sql("BEGIN");
    const [{ db, owner, first }] = (await sql(`SELECT current_database() AS db, current_user AS owner,
      tenant_id AS first FROM org_agent_app_grant WHERE app_id=$1 AND member_id=$2`, [app, member])).rows;
    assert.match(db, /^lively_pgt_transition_[a-f0-9]{32}$/);
    const role = appRoleName(db);
    assert.match(role, /^lvly_app_[a-z0-9_]+$/);
    await sql("CREATE ROLE " + role + " NOLOGIN NOSUPERUSER NOBYPASSRLS");
    if (consumer) {
      const { readRlsStatus, buildTenantizeSql, analyzeRls } = await load("tenantrls", consumer);
      const inspect = async () => (await readRlsStatus(client)).filter(
        t => ["org_app", "org_agent_app_grant", "org_app_grant"].includes(t.table));
      const tables = await inspect();
      assert.equal(tables.length, 3);
      for (const t of tables) for (const stmt of buildTenantizeSql(t, owner, role)) await sql(stmt);
      assert.deepEqual(analyzeRls(await inspect()), []);
    } else {
      await ensureTenantPolicies(client);
    }
    const [policy] = (await sql(`SELECT relrowsecurity, relforcerowsecurity FROM pg_class
      WHERE oid='org_agent_app_grant'::regclass`)).rows;
    assert.ok(policy.relrowsecurity && policy.relforcerowsecurity);
    await sql("GRANT USAGE ON SCHEMA public TO " + role);
    await sql("GRANT SELECT, INSERT, UPDATE, DELETE ON org_app, org_app_grant, org_agent_app_grant TO " + role);
    await sql("SET LOCAL ROLE " + role);
    const [access] = (await sql(`SELECT rolsuper, rolbypassrls, row_security_active('org_agent_app_grant') AS active,
      has_table_privilege('org_agent_app_grant','TRUNCATE') AS truncate FROM pg_roles WHERE rolname=current_user`)).rows;
    assert.deepEqual(access, { rolsuper: false, rolbypassrls: false, active: true, truncate: false });
    await tenant("");
    await reject("SELECT 1 FROM org_agent_app_grant", [], "22P02");
    await tenant(first);
    assert.equal(await count(), 1);
    const second = randomUUID();
    await tenant(second);
    assert.equal(await count(), 0);
    assert.equal((await sql("UPDATE org_agent_app_grant SET revoked_at=now()")).rowCount, 0);
    assert.equal((await sql("DELETE FROM org_agent_app_grant")).rowCount, 0);
    const insert = `INSERT INTO org_agent_app_grant(app_id, member_id, granted_by, agent_assignment)
      VALUES ($1, $2, 'pgt-admin', '{}'::jsonb)`;
    await reject(insert, [app, member], "23503");
    await sql("INSERT INTO org_app(id) VALUES ($1)", [app]);
    await sql(insert, [app, member]);
    assert.equal(await count(), 1);
    await reject("UPDATE org_agent_app_grant SET tenant_id=$1", [first], "42501");
    await sql("DELETE FROM org_app WHERE id=$1", [app]);
    assert.equal(await count(), 0);
    await tenant(first);
    assert.equal(await count(), 1);
    assert.equal((await sql("SELECT 1 FROM org_agent_app_grant WHERE revoked_at IS NULL")).rowCount, 1);
  } finally {
    try { await sql("ROLLBACK"); } finally { client.release(); }
  }
}
