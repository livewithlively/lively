// 앱이 연 대화의 담당, 도구 상한, 개인 기억을 확인한다. 화면·API가 부르는 입구로 실제로 열고, 터미널만 대역으로 바꾼다.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { withAppTestDb } from "../apps/test-tenant-db.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lively-app-talk-")), at = (...p) => path.join(root, ...p), argv = at("argv");
for (const d of ["bin", "home", "shared"]) fs.mkdirSync(at(d));
// 떠 있는 세션은 없다고 답하고, 새로 띄우라는 명령만 적어 둔다.
fs.writeFileSync(at("bin", "tmux"), `#!/bin/sh\nfor a in "$@"; do case "$a" in new-session) printf '%s\\0' "$@" > "${argv}"; exit 0;; has-session) echo "can't find session: x" >&2; exit 1;; esac; done\n`, { mode: 0o755 });
Object.assign(process.env, { HOME: at("home"), TERMINAL_ROOT_SHARED: at("shared"), TMUX_BIN: at("bin", "tmux"),
  LIVELY_MULTIPROFILE: "0", LIVELY_MEMBER_ISOLATION: "off" });
for (const k of ["CODEX_HOME", "LIVELY_HOME", "LIVELY_NODE_TOKEN", "LIVELY_GUEST_MEMBER", "LIVELY_MEMBER_EXEC", "LIVELY_SESSION_ENSURE"]) delete process.env[k];

try {
  await withAppTestDb(async ({ A, withTenant, owner, sql }) => {
    const load = p => import("../../dist/" + p);
    const { registry } = await load("capabilities/index.js");
    const { createMemberSession } = await load("terminal/routes.js");
    const { registerGatewayCapabilities, stageSessionCarry } = await load("sessions/gateway-capabilities.js");
    const { mintAppToken, appToolAllowed, _clearAppToolCache } = await load("apps/principal.js");
    const { materializeAppAssets } = await load("apps/session-assets-gateway.js");
    const { carrySessionApps } = await load("apps/session-apps.js");
    const { carrySessionAgents, carryHeldAgent, effectiveSessionAgentOf, privateSessionScope, sessionAgentOf } = await load("v6/record/session-agent.js");
    const { verifyDbToken } = await load("org/store/tokens.js");
    const { getSessionState } = await load("sessions/session-state.js");
    const { observeInput } = await load("agent-runtime/session-ledger.js");
    const { sessionProjectContext } = await load("terminal/session-project-routes.js");
    registerGatewayCapabilities({ mintAppToken, materializeAppAssets, sessionAppFolders: { listFor: async () => [],
      carry: (from, to) => stageSessionCarry(from, to, carrySessionApps, carrySessionAgents), afterCreate() {}, carryHeld: carryHeldAgent } });

    const member = "alpha", scopes = ["items", "context", "memory"];
    const user = { userId: member, scopes, email: "alpha@example.test", tokenSource: "session", projects: [] };
    await owner.query(`INSERT INTO org_member(tenant_id,id,kind,state,display_name,email,scopes)
      VALUES ($1,$2,'human','active','본인','alpha@example.test',$3)`, [A.id, member, JSON.stringify(scopes)]);
    await withTenant(A, async () => {
      await sql("INSERT INTO org_runtime_config(id) VALUES (1) ON CONFLICT DO NOTHING");
      await sql(`INSERT INTO agent(key,name,charter_md,sponsor_member,created_by,stage) VALUES
        ('liv','리브','기본 담당의 역할이다.',$1,$1,'working'),('writer','글쓴이','글쓴이의 역할이다.',$1,$1,'working'),
        ('away','자리 비움','쉬는 중이다.',$1,$1,'paused')`, [member]);
      await sql("INSERT INTO agent_default(id,agent_id,source,set_by) SELECT 1,id,'created',$1 FROM agent WHERE key='liv'", [member]);
      await sql(`INSERT INTO org_app(id,title,manifest,source,status,enabled,visibility,owner_member,content_hash) VALUES
        ('crm','고객 관리',$1,'{"kind":"inline"}','active',true,'all',$2,'v1')`,
        [JSON.stringify({ id: "crm", version: "1.0.0", title: "고객 관리", agent: { instructions: "고객 이름을 먼저 확인한다." }, permissions: { scopes: ["context"], tools: ["store_*", "knowledge_search"] } }), member]);
      await sql(`INSERT INTO org_app_grant(app_id,member_id,scopes,tools) VALUES ('crm',$1,'["context"]','["store_*","knowledge_search"]')`, [member]);

      /** 대화를 열고, 실제로 띄우려던 명령의 환경변수를 함께 돌려준다. */
      const open = async (body = {}, as = user) => {
        fs.rmSync(argv, { force: true });
        const { session } = await createMemberSession({ headers: {}, auth: { extra: as }, body: { label: "고객 문의", harness: "claude", appId: "crm", rootKey: "personal", ...body } });
        const args = fs.readFileSync(argv, "utf8").split("\0"), env = {};
        args.forEach((a, i) => { if (a === "-e") { const [k, ...v] = args[i + 1].split("="); env[k] = v.join("="); } });
        return { id: session.id, session, env };
      };
      const turn = async (id, ref) => observeInput(await getSessionState(id), ref);
      const runs = id => sql("SELECT r.agent_key,e.source,e.purpose,e.app_id FROM session_run r JOIN session_entry e USING (session_id) WHERE r.session_id=$1 ORDER BY r.id", [id]);
      const code = p => p.then(() => 200, e => e.status);
      /** 그 대화의 AI가 도구를 부를 때 쓰는 자격 — 프록시와 같은 순서로 고른다. */
      const caller = async env => {
        const file = path.join(env.LIVELY_HOME, ".lively", "token");
        return verifyDbToken((env.LIVELY_MCP_TOKEN || "").trim() || fs.readFileSync(file, "utf8").trim());
      };

      const base = await open();
      assert.equal(base.env.LIVELY_APP_ID, "crm");
      await turn(base.id, "first");
      assert.deepEqual(await runs(base.id), [{ agent_key: "liv", source: "app_call", purpose: "app", app_id: "crm" }]);
      assert.equal(await sessionAgentOf(base.id, member), null, "기본 담당은 고정하지 않고 웍스의 기본값을 따른다");
      console.log("ok  담당을 고르지 않은 앱 대화는 기본 에이전트가 맡고 실행 이력에 담당과 앱을 남긴다");

      const picked = await open({ agent_key: "writer" });
      assert.equal(await sessionAgentOf(picked.id, member), "writer");
      await turn(picked.id, "first");
      assert.deepEqual((await runs(picked.id)).map(r => [r.agent_key, r.app_id]), [["writer", "crm"]]);
      assert.equal(await code(open({ agent_key: "away" })), 403, "쉬는 담당에게는 맡기지 않는다");
      assert.equal(await code(open({ agent_key: "writer" }, { ...user, appId: "crm" })), 403, "앱 자격으로는 담당을 고르지 못한다");
      console.log("ok  앱 대화도 열 때 담당을 고르고, 멈춘 담당과 앱 자격의 선택은 거절한다");

      for (const s of [base, picked]) {
        const as = await caller(s.env);
        assert.equal(as?.appId, "crm", "앱 대화의 도구 자격은 그 앱의 것이다");
        assert.equal(await appToolAllowed(as, "store_query"), true);
        assert.equal(await appToolAllowed(as, "knowledge_search"), true, "앱이 선언하고 사람이 동의한 도구");
        for (const name of ["knowledge_save", "project_create_v6", "agent_duty_set"]) assert.equal(await appToolAllowed(as, name), false, name);
      }
      // 화면에서 앱을 떼어도 이 대화의 상한은 그대로다. 다른 앱을 붙여도 넓어지지 않는다.
      const cap = (name, input, as = user) => registry.get(name).handler(input, as, { source: "web" });
      await cap("session_app_detach", { app_id: "crm", session_id: base.id });
      _clearAppToolCache();
      const after = await caller(base.env);
      assert.deepEqual([after.appId, await appToolAllowed(after, "knowledge_save"), await appToolAllowed(after, "store_query")], ["crm", false, true]);
      assert.equal(await code(cap("session_app_attach", { app_id: "crm", session_id: base.id }, after)), 403);
      console.log("ok  앱 대화의 AI는 동의한 앱 도구만 쓰고 앱을 떼어도 상한이 풀리지 않는다");

      const props = async (kind, id, group) => (await cap("app_properties", { kind, id, session_id: picked.id })).groups.find(g => g.kind === group)?.items ?? [];
      const [guide] = await props("installed", "crm", "instructions");
      assert.deepEqual([guide.selected, guide.applied], [true, null], "대화를 연 앱은 붙이지 않아도 연결된 앱이다");
      const basics = await props("screen", "company-brain", "mcp");
      const of = name => basics.find(i => i.name === name);
      assert.deepEqual([of("knowledge_save").applied, of("knowledge_save").reason], [false, "이 앱의 도구만 쓰는 대화입니다."]);
      assert.notEqual(of("knowledge_search").applied, false, "앱이 허용받은 기본 도구는 막혔다고 하지 않는다");
      console.log("ok  앱 속성은 대화를 연 앱을 연결된 앱으로, 허용받지 않은 기본 도구를 쓸 수 없는 도구로 보인다");

      const [{ id: writer }] = await sql("SELECT id FROM agent WHERE key='writer'");
      await sql(`INSERT INTO knowledge_agent_memory(name,owner_agent,author,personal_member,title,body_md,derived_from,pinned)
        VALUES ('memory:test',$1,$2,$2,'비공개','본인만 볼 기억','{}',true)`, [writer, member]);
      const roleOf = async id => {
        const got = await sessionProjectContext({ ...user, sessionCredential: { sessionId: id, workspaceId: A.id, purpose: "hook" } }, id, -1);
        return [got.content, got.agent_context, got.run_guide?.body].filter(Boolean).join("\n");
      };
      // 실행 범위를 따로 저장하지 않는 AI로 연다. 이 시험 컴퓨터에는 라이블리 키트가 없다.
      const plain = await open({ appId: undefined, agent_key: "writer", harness: "opencode" });
      assert.match(await roleOf(plain.id), /글쓴이의 역할이다[\s\S]*본인만 볼 기억/, "일반 대화에는 고정한 기억을 싣는다");
      assert.equal(await privateSessionScope(picked.id, member, "writer"), null);
      const [first, second] = [await roleOf(base.id), await roleOf(picked.id)];
      assert.match(first, /기본 담당의 역할이다/, "프로젝트가 없는 앱 대화에도 기본 담당의 역할을 전달한다");
      assert.match(second, /글쓴이의 역할이다/);
      for (const text of [first, second]) assert.doesNotMatch(text, /본인만 볼 기억|고정한 기억/);
      const shown = await cap("session_agent", { session: picked.id });
      assert.deepEqual([shown.agent.key, shown.default, shown.usable], ["writer", false, true]);
      assert.deepEqual(shown.app, { id: "crm", title: "고객 관리" });
      assert.doesNotMatch(shown.context_md, /본인만 볼 기억|고정한 기억/);
      console.log("ok  앱 대화에는 담당의 역할만 전달하고 개인 기억은 싣지 않는다");

      const { launchSession, sessionInputFromBody } = await load("terminal/session-launch.js");
      const next = await launchSession(user, sessionInputFromBody({}, { label: "이어서", harness: "claude", appId: "crm", rootKey: "personal" }, user),
        { nodeId: "", invites: [], previousId: picked.id });
      assert.equal(await effectiveSessionAgentOf(next.id, member), "writer", "다른 AI로 이어도 담당이 유지된다");
      for (const [name, to] of [["session_agent_attach", { agent: "liv" }], ["session_agent_detach", {}]]) {
        assert.equal(await code(cap(name, { session: picked.id, ...to })), 403, "열린 앱 대화의 담당은 바꾸지 않는다");
      }
      assert.equal(await sessionAgentOf(picked.id, member), "writer");
      console.log("ok  다른 AI로 이어도 담당이 유지되고 열린 앱 대화의 담당은 바뀌지 않는다");
    });
  });
} finally { fs.rmSync(root, { recursive: true, force: true }); }
