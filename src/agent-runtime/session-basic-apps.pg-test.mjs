// 기본 앱은 설치 앱의 선택과 상관없이 쓰고, 끈 대화에서만 멈춘다. 실제 저장과 도구·훅 판정을 함께 확인한다.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { withAppTestDb } from "../apps/test-tenant-db.mjs";
await withAppTestDb(async ({A, withTenant, owner, sql}) => {
  const at = p => import("../../dist/" + p);
  const {registry} = await at("capabilities/index.js");
  const {prepareSessionAssets, handoffSessionAssets, resumeSessionAssets, sessionHooks, sessionToolFilter, sessionAssetsFor} = await at("agent-runtime/session-assets.js");
  const {assertChildScope} = await at("agent-runtime/session-settings.js");
  const {splitChoices} = await at("agent-runtime/entry-settings.js");
  const {sessionChoices} = await at("terminal/opening.js");
  const {carrySessionApps, listAttachedApps} = await at("apps/session-apps.js");
  const {appPropertiesCapability} = await at("capabilities/app-properties.js");
  const {mintSessionHookToken, mintSessionMcpToken} = await at("terminal/profiles.js");
  const {verifyDbToken} = await at("org/store/tokens.js");
  const member = "owner", brain = "company-brain";
  const caller = {userId:member,scopes:["items","context","memory"],email:"owner@example.test",tokenSource:"session",projects:[]};
  const cap = (name, input, user = caller, ctx) => registry.get(name).handler(input, user, ctx);
  const get = async id => (await cap("run_settings", {session_id:id})).session;
  const denied = p => assert.rejects(p, e => e?.status === 403);
  await owner.query(`INSERT INTO org_member(tenant_id,id,kind,state,display_name,email,scopes)
    VALUES ($1,$2,'human','active','본인','owner@example.test','["items","context","memory"]')`, [A.id, member]);
  const body = "process.stdout.write('시험')", hash = createHash("sha256").update(body).digest("hex");
  await withTenant(A, async () => {
    for (const id of [brain, "projects", "browser", "connect"]) await sql(`INSERT INTO org_app(id,title,manifest,source,status,enabled,content_hash)
      VALUES($1,$1,'{}','{"kind":"builtin"}','active',$2,'test') ON CONFLICT (tenant_id,id) DO UPDATE SET enabled=$2,status='active'`, [id, id !== "browser"]);
    await sql(`INSERT INTO org_app(id,title,manifest,source,status,enabled,content_hash) VALUES('crm','고객 관리','{}','{"kind":"inline"}','active',true,'v1')`);
    await sql(`INSERT INTO org_app_grant(app_id,member_id,tools) VALUES ('crm',$1,'["store_*"]')`, [member]);
    // 소환 훅은 컴퍼니 브레인, 앱 안내 훅은 공통 기능이 제공한다.
    for (const id of ["knowledge-recall", "session-apps-inject"]) await sql(`INSERT INTO org_hook(id,label,event,harness,source_code,content_hash,enabled,version)
      VALUES($1,$1,'UserPromptSubmit','all',$2,$3,true,1) ON CONFLICT (tenant_id,id) DO UPDATE SET source_code=$2,content_hash=$3,enabled=true,version=1`, [id, body, hash]);
    const start = async (id, values = {}, off, previousId) => {
      await sql("INSERT INTO org_session_state(id,owner,label,dir,harness) VALUES($1,$2,$1,'/tmp','claude')", [id, member]);
      const preissued = {id, hookToken:await mintSessionHookToken(member, id), mcpToken:await mintSessionMcpToken(member, id)};
      const input = {plan:{sessionId:id,revision:"0",workspaceId:A.id,agentKey:null,settings:{values}}, memberId:member, harness:"claude",
        preissued, runId:"session:" + id, off, pinScope:true};
      const scope = await (previousId ? handoffSessionAssets({...input, previousId}) : prepareSessionAssets(input));
      return {id, mcp:await verifyDbToken(preissued.mcpToken), hook:await verifyDbToken(preissued.hookToken), scope:{...scope, harness:"claude"}};
    };
    const hooks = async s => (await sessionHooks(s.hook, s.scope)).hooks.map(h => h.id).sort();
    const state = async s => {
      const tools = await sessionToolFilter(s.mcp);
      return {brain:tools("knowledge_get"), projects:tools("project_get_v6"), crm:tools("store_query", "crm"),
        other:tools("store_query", "memo"), recall:(await hooks(s)).includes("knowledge-recall")};
    };
    const all = {brain:true, projects:true, crm:true, other:false, recall:true}, noBrain = {...all, brain:false, recall:false};

    const picked = await start("box-owner-a1234567", {apps:["crm"]});
    assert.deepEqual(await state(picked), all, "설치 앱을 고른 대화에서도 켜진 기본 앱의 도구와 훅을 쓴다");
    assert.deepEqual((await sessionAssetsFor(caller, picked.id)).apps_off, undefined);
    const none = await start("box-owner-a1234568", {apps:[]});
    assert.deepEqual(await state(none), {...all, crm:false}, "설치 앱을 모두 뺀 대화에서도 기본 앱은 남는다");
    console.log("ok  설치 앱을 직접 고르거나 모두 빼도 켜진 기본 앱의 도구와 훅은 그대로 쓰고 고르지 않은 설치 앱은 막는다");

    const off = await start("box-owner-b1234567", {apps:["crm"]}, [brain]);
    assert.deepEqual(await state(off), noBrain, "시작할 때 끈 기본 앱만 빠진다");
    assert.deepEqual((await listAttachedApps(off.id)).map(a => a.app_id), ["crm"], "끈 기록을 연결로 세지 않는다");
    assert.deepEqual((await get(off.id)).session_assets, {apps:["crm"], apps_off:[brain]});
    assert.deepEqual((await sessionAssetsFor(caller, off.id)).apps_off, [{id:brain, title:"컴퍼니 브레인"}]);
    assert.deepEqual(await state(picked), all, "다른 대화에는 영향을 주지 않는다");
    const props = async id => (await appPropertiesCapability(() => registry).handler({id:brain, kind:"installed", session_id:id}, caller, {source:"web"})).groups;
    const shown = (groups, kind, name) => groups.find(g => g.kind === kind).items.find(i => i.name === name);
    const recallOff = shown(await props(off.id), "hooks", "knowledge-recall"), toolOff = shown(await props(off.id), "mcp", "knowledge_get");
    assert.deepEqual([recallOff.selected, recallOff.applied, recallOff.reason], [false, false, "이 대화에서 앱을 껐습니다."]);
    assert.deepEqual([toolOff.selected, toolOff.applied], [false, false]);
    const toolOn = shown(await props(picked.id), "mcp", "knowledge_get");
    assert.deepEqual([toolOn.selected, toolOn.applied], [null, true], "고르지 않아도 쓰는 기본 앱을 선택하지 않은 앱으로 표시하지 않는다");
    console.log("ok  시작할 때 끈 기본 앱은 그 대화에서만 멈추고 대화 설정과 앱 속성에 같은 상태로 나온다");

    const change = (s, session_assets, user = caller) => get(s.id).then(v => cap("session_assets_set", {session_id:s.id, revision:v.revision, session_assets}, user));
    const saved = await change(picked, {apps_off:["projects", brain]});
    assert.deepEqual(saved.session_assets, {apps:["crm"], apps_off:["projects", brain]});
    assert.deepEqual(await state(picked), {...noBrain, projects:false}, "열린 대화에서도 바로 멈춘다");
    const previewed = await cap("run_settings_preview", {purpose:"conversation", simulation:{session_id:picked.id, session_assets:{apps_off:["projects"]}}});
    assert.ok(previewed.decision.tools.includes("knowledge_get") && !previewed.decision.tools.includes("project_get_v6"), "저장하기 전에 같은 판정으로 확인한다");
    assert.ok(previewed.decision.limitations.includes("이 대화에서 끈 앱: 프로젝트"), previewed.decision.limitations.join());
    await denied(change(picked, {apps_off:["projects"]}, picked.mcp));
    await denied(change(picked, {apps_off:null}, picked.mcp));
    assert.deepEqual((await change(picked, {apps_off:["projects"]})).session_assets.apps_off, ["projects"]);
    assert.deepEqual(await state(picked), {...all, projects:false}, "다시 켠 앱의 도구와 훅이 돌아온다");
    assert.deepEqual((await change(picked, {apps_off:null})).session_assets, {apps:["crm"]});
    assert.deepEqual(await state(picked), all);
    await change(off, {apps_off:null});
    assert.deepEqual(await state(off), all, "꺼 둔 채 시작한 대화에서도 다시 켜면 도구와 훅을 함께 쓴다");
    await change(off, {apps_off:[brain]});
    console.log("ok  열린 대화에서 끄고 켠 결과가 바로 반영되고 대화 안에서는 다시 켤 수 없다");

    const detach = await cap("session_app_detach", {session_id:none.id, app_id:brain}, none.mcp, {session:none.id});
    assert.equal(detach.detached, true);
    assert.deepEqual(await state(none), {...noBrain, crm:false}, "앱 선택에 없는 기본 앱도 앱 떼기로 끈다");
    assert.deepEqual((await get(none.id)).session_assets, {apps:[], apps_off:[brain]});
    assert.equal((await cap("session_app_detach", {session_id:none.id, app_id:brain}, none.mcp, {session:none.id})).detached, false);
    await sql("INSERT INTO org_session_state(id,owner,label,dir,harness) VALUES('box-owner-c1234567',$1,'이전','/tmp','cursor')", [member]);
    await assert.rejects(cap("session_app_detach", {session_id:"box-owner-c1234567", app_id:brain}), e => e?.status === 409);
    assert.equal((await sql("SELECT 1 FROM org_session_app WHERE session_id='box-owner-c1234567'")).length, 0, "막지 못하는 대화에는 끈 기록을 남기지 않는다");
    console.log("ok  앱 떼기도 같은 기록과 판정을 쓰고 대화별 제한을 적용할 수 없는 대화에서는 거절한다");

    assert.deepEqual(await assertChildScope(none.mcp, {apps:[]}), {apps:[], apps_off:[brain]});
    assert.deepEqual((await assertChildScope(off.mcp, {apps:["crm"], apps_off:["projects"]})).apps_off, ["projects", brain]);
    assert.deepEqual(await assertChildScope(picked.mcp, {apps:["crm"]}), {apps:["crm"]});
    const child = await cap("run_settings_preview", {purpose:"conversation", simulation:{harness:"claude", session_assets:{apps:[]}}}, none.mcp, {session:none.id});
    assert.ok(!child.decision.tools.includes("knowledge_get") && child.decision.tools.includes("project_get_v6"), "대화 안에서 여는 새 대화도 끈 앱을 이어받는다");
    console.log("ok  대화 안에서 새로 여는 대화는 원래 대화에서 끈 기본 앱을 켜지 못한다");

    const copy = await start("box-owner-d1234567", {}, undefined, off.id);
    assert.deepEqual(await state(copy), noBrain, "복제한 대화");
    const undo = [];
    assert.equal(await carrySessionApps(off.id, "box-owner-e1234567", undo), 1, "넘긴 수에는 연결한 앱만 센다");
    const rows = () => sql("SELECT app_id, detached_at IS NULL AS live FROM org_session_app WHERE session_id='box-owner-e1234567' ORDER BY app_id");
    assert.deepEqual(await rows(), [{app_id:brain, live:false}, {app_id:"crm", live:true}]);
    await undo[0]();
    assert.deepEqual(await rows(), [], "되돌리면 이번에 넘긴 기록만 지운다");
    await sql("UPDATE org_session_assets SET ended_at=now(),applied=applied||'{\"endOwnerVerified\":true}' WHERE session_id=$1", [off.id]);
    off.scope = {...await resumeSessionAssets(off.id, member, "claude"), harness:"claude"};
    assert.deepEqual(await state(off), noBrain, "같은 번호로 다시 연 대화");
    console.log("ok  복제하거나 다시 연 대화에서도 끈 상태를 유지하고 연결 수를 부풀리지 않는다");

    const list = (await cap("session_asset_catalog", {harness:"claude"})).product_apps;
    assert.deepEqual(list.filter(a => [brain, "projects", "browser", "connect"].includes(a.id)),
      [{id:brain, title:"컴퍼니 브레인"}, {id:"projects", title:"프로젝트"}, {id:"connect", title:"가져오기"}], "웍스에서 끈 앱은 고를 목록에 넣지 않는다");
    assert.throws(() => sessionChoices({apps_off:["crm"]}), e => e.status === 400);
    assert.throws(() => splitChoices({apps:[brain], apps_off:[brain]}), e => e.status === 400);
    assert.equal(sessionChoices({apps_off:[]}), undefined);
    await assert.rejects(change(picked, {apps_off:["crm"]}), e => e?.status === 400);
    console.log("ok  켜진 기본 앱만 목록에 나오고 설치 앱 이름이나 서로 어긋난 선택은 저장 전에 거절한다");
  });
});
