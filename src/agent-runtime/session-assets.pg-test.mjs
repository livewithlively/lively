// #7044 · #7045 실제 DB에서 세션 자격·앱 접근·훅 전달을 함께 검증한다.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { withAppTestDb } from "../apps/test-tenant-db.mjs";

await withAppTestDb(async ({ A, B, withTenant, owner, sql }) => {
  const { prepareSessionAssets, resumeSessionAssets, endSessionAssets, sessionHooks, requireSessionAssetAccess, sessionAssetsFor } =
    await import("../../dist/agent-runtime/session-assets.js");
  const { mintSessionHookToken, mintSessionMcpToken } = await import("../../dist/terminal/profiles.js");
  const { verifyDbToken, mintToken } = await import("../../dist/org/store/tokens.js");
  const { listAttachedApps, detachAppRow, requireAttachedApp } = await import("../../dist/apps/session-apps.js");
  const { sessionAppsCapabilities } = await import("../../dist/capabilities/session-apps.js");
  const body = 'process.stdout.write("시험")';
  const hash = createHash("sha256").update(body).digest("hex");
  const r = (p) => assert.rejects(p, e => e?.status === 403);
  const memberId = "one", harness = "claude";
  await owner.query(`INSERT INTO org_member(tenant_id,id,kind,state,display_name,email,scopes)
    VALUES ($1,$2,'human','active','이름','one@example.test','["memory"]')`, [A.id, memberId]);
  await withTenant(A, async () => {
    for (const key of ["alpha", "beta"]) {
      await sql(`INSERT INTO org_app(id,status,content_hash) VALUES($1,'active','v1')`, [key]);
      await sql(`INSERT INTO org_app_grant(app_id,member_id,tools) VALUES($1,$2,'["store_*"]')`, [key, memberId]);
      await sql(`INSERT INTO org_hook(id,label,event,harness,source_code,content_hash,enabled,version)
        VALUES($1,$1,'PreToolUse','all',$2,$3,true,1)`, [key, body, hash]);
    }
    await sql(`INSERT INTO org_harness_asset(id,description,harness,body,frontmatter,content_hash)
      VALUES('alpha-greet','일정 정리','all','일정을 정리해 주세요.','{"model":"unexpected","hooks":{"Stop":[]}}','v1')`);
    await sql(`INSERT INTO org_app_component(app_id,kind,ref,orig_name)
      VALUES('alpha','harness_asset','alpha-greet','greet')`);
    await sql(`INSERT INTO org_harness_asset(id,kind,description,harness,body,content_hash)
      VALUES ('ambient','command','다른 명령','all','다른 명령을 실행해요.','a1')`);
    const issue = async (id, who = memberId) => ({
      id, hookToken: await mintSessionHookToken(who, id), mcpToken: await mintSessionMcpToken(who, id),
    });
    const start = async (id, name, runtime = harness, hookNames = [name], tools = ["store_query"], off) => {
      await sql(`INSERT INTO org_session_state(id,owner,label,dir) VALUES ($1,$2,$1,'/tmp')`, [id, memberId]);
      const preissued = await issue(id);
      const plan = { sessionId: id, revision: "r1", workspaceId: A.id, agentKey: null,
        settings: { values: { hooks: hookNames ?? undefined, skills: name === "alpha" ? ["app:alpha/alpha-greet"] : [], apps: [name], tools } } };
      const scope = await prepareSessionAssets({ plan, runId: "session:" + id, preissued, memberId, harness: runtime, off });
      const hook = await verifyDbToken(preissued.hookToken), mcp = await verifyDbToken(preissued.mcpToken);
      assert.equal(hook.sessionCredential.sessionId, id);
      assert.equal(mcp.sessionCredential.purpose, "mcp");
      return { hook, mcp, scope: { ...scope, harness: runtime }, preissued };
    };
    const appHook = "beta-private";
    const declaration = { key: appHook, title: "연결 확인", version: 1, content_hash: hash };
    await sql("UPDATE org_app SET manifest=$1 WHERE id='beta'", [{ provides: { hooks: [declaration] } }]);
    await sql(`INSERT INTO org_hook(id,label,event,harness,source_code,content_hash,enabled,version,app_id,app_enabled,app_installed_at)
      SELECT $1,$1,'PreToolUse','all',$2,$3,false,1,id,true,installed_at FROM org_app WHERE id='beta'`, [appHook, body, hash]);
    const one = await start("box-one-12345678", "alpha");
    const two = await start("box-one-abcdef12", "beta");
    const catalog = sessionAppsCapabilities.find(c => c.name === "session_asset_catalog");
    const options = await catalog.handler({ harness: "codex" }, one.mcp);
    assert.deepEqual(options.apps.map(a => a.id).sort(), ["alpha", "beta"]);
    assert.equal(options.assets.find(a => a.id === "ambient").supported, false);
    assert.equal(options.assets.find(a => a.id === "alpha-greet").source, "app:alpha");
    const found = options.assets.find(a => a.id === appHook);
    assert.equal(found?.source, "app:beta");
    assert.equal(found?.approved, true);
    assert.doesNotMatch(JSON.stringify(options), /process\.stdout|일정을 정리해|unexpected/);
    await r(catalog.handler({ harness }, { ...one.mcp, appId: "alpha" }));
    console.log("ok  시작 전 목록에는 본문과 실행 코드를 제외하고 하네스 지원 여부를 보여 준다");
    const hooks = async ({ hook, scope, claim }) => (await sessionHooks(hook, scope ?? claim)).hooks.map(h => h.id);
    assert.deepEqual(await hooks(one), ["alpha"]);
    assert.deepEqual(one.scope.activeHookIds, ["alpha"]);
    assert.deepEqual(await hooks(two), ["beta"]);
    const { listEnabledHooks } = await import("../../dist/org/store/hooks.js");
    assert.equal((await listEnabledHooks(harness, memberId)).some(h => h.id === appHook), false);
    const defaultHooks = await start("box-one-31001000", "beta", harness, null);
    assert.deepEqual((await hooks(defaultHooks)).sort(), ["alpha", "beta"]);
    assert.deepEqual(defaultHooks.scope.activeHookIds.sort(), ["alpha", "beta"]);
    assert.deepEqual(defaultHooks.scope.profileEvents, ["PreToolUse"]);
    assert.deepEqual(defaultHooks.scope.requiredHooks, [], "웍스의 선택 훅 자체는 필수가 아니다");
    // 별도 guards 설정 없이도 스킬과 함께 지정한 검사는 파일을 만든 뒤에 빠질 수 없다.
    await sql("UPDATE org_harness_asset SET paired_hook_id='alpha' WHERE id='alpha-greet'");
    const guarded = await start("box-one-31001001", "alpha");
    try {
      assert.deepEqual(guarded.scope.requiredEvents, ["PreToolUse"]);
      assert.deepEqual(guarded.scope.requiredByEvent, { PreToolUse: ["alpha"] });
      const { sessionKitReady } = await import("../../dist/terminal/member-kit-seed.js");
      const fs = await import("node:fs");
      const path = await import("node:path");
      const profile = fs.mkdtempSync(path.join((await import("node:os")).tmpdir(), "lively-paired-"));
      try {
        const kit = path.join(profile, ".lively"), files = {};
        for (const name of ["hooks/run-custom.mjs","hooks/work-flag.mjs","hooks/sync-harness-assets.mjs","lib/session-mcp.mjs",
          "lib/lively-mcp-gateway.mjs","lib/lively-mcp-local.mjs"]) {
          fs.mkdirSync(path.dirname(path.join(kit,name)), { recursive:true });
          fs.writeFileSync(path.join(kit,name), body);
          files[name] = hash;
        }
        const hooks = Object.fromEntries(["SessionStart","SessionEnd","PreToolUse"].map(event =>
          [event,[{ hooks:[{ type:"command", command:"run " + event }] }]]));
        fs.writeFileSync(path.join(kit,"lib/session-kit.json"), JSON.stringify({ version:2, files, runners:{ claude:hooks } }));
        const check = scope => sessionKitReady(profile,null,{ harness,source:profile,scope });
        const write = () => fs.writeFileSync(path.join(profile,"settings.json"),JSON.stringify({ hooks }));
        write();
        assert.equal(await check(guarded.scope),true);
        delete hooks.PreToolUse;
        write();
        assert.equal(await check(guarded.scope),false, "시작·종료만 설치하면 스킬의 짝훅을 실행할 수 없다");
        assert.equal(await check(defaultHooks.scope),false, "원래 홈에서 연결된 스킬의 검사도 필요하다");
      } finally { fs.rmSync(profile,{recursive:true,force:true}); }
      assert.deepEqual((await sessionHooks(guarded.hook, guarded.scope)).scope.requiredHooks, ["alpha"]);
      await sql("UPDATE org_hook SET enabled=false WHERE id='alpha'");
      await r(sessionHooks(guarded.hook, guarded.scope));
      assert.deepEqual(await hooks(one), [], "선택하지 않은 짝훅의 실패는 다른 대화에 옮기지 않는다");
    } finally {
      await sql("UPDATE org_hook SET enabled=true WHERE id='alpha'");
      await sql("UPDATE org_harness_asset SET paired_hook_id=NULL WHERE id='alpha-greet'");
    }
    console.log("ok  활성 웍스 훅 배선과 명시적으로 적용한 스킬의 필수 짝훅을 구분한다");
    const explicit = await start("box-one-31002000", "beta", harness, ["beta", "app:beta/" + appHook]);
    assert.deepEqual((await hooks(explicit)).sort(), ["beta", appHook]);
    assert.deepEqual(explicit.scope.activeHookIds, ["beta"]);
    const { appPropertiesCapability } = await import("../../dist/capabilities/app-properties.js");
    const reading = appPropertiesCapability(() => new Map());
    const shownHook = async session => (await reading.handler({
      id: "beta", kind: "installed", session_id: session.scope.sessionId,
    }, session.mcp, { source: "mcp" })).groups.find(group => group.kind === "hooks");
    assert.equal((await shownHook(explicit))?.items[0]?.applied, true);
    assert.doesNotMatch(JSON.stringify(await shownHook(explicit)),/content_hash|source_code|[a-f0-9]{64}/);
    assert.equal((await shownHook(defaultHooks))?.items[0]?.applied, false);
    assert.equal((await shownHook(one))?.items[0]?.applied, false);
    await assert.rejects(start("box-one-31003000", "alpha", harness, [appHook]), e => e.status === 400);
    await sql("UPDATE org_hook SET version=2 WHERE id=$1", [appHook]);
    assert.deepEqual(await hooks(explicit), ["beta"]);
    assert.equal((await shownHook(explicit))?.items[0]?.applied, false);
    await sql("UPDATE org_hook SET version=1, source_code='다른 내용' WHERE id=$1", [appHook]);
    assert.deepEqual(await hooks(explicit), ["beta"]);
    await sql("UPDATE org_hook SET source_code=$1 WHERE id=$2", [body, appHook]);
    assert.deepEqual((await hooks(explicit)).sort(), ["beta", appHook]);
    // 같은 초에 같은 버전과 본문으로 다시 설치하고 새 훅도 승인한다. 기존 대화에 새 설치를 승계하지 않는다.
    {
      const { sessionToolFilter, sessionFolderAppIds } = await import("../../dist/agent-runtime/session-assets.js");
      const stamp = (await sql("SELECT installed_at::text AS stamp FROM org_app WHERE id='beta'"))[0].stamp;
      const approve = () => sql("UPDATE org_hook SET app_installed_at=(SELECT installed_at FROM org_app WHERE id='beta') WHERE id=$1", [appHook]);
      await sql(`UPDATE org_app SET installed_at=installed_at + CASE WHEN extract(microseconds from installed_at)::int % 1000000 = 999999
        THEN -interval '1 microsecond' ELSE interval '1 microsecond' END WHERE id='beta'`);
      assert.deepEqual(await hooks(explicit), ["beta"]);
      await approve();
      const fresh = await start("box-one-31004000", "beta", harness, ["beta", "app:beta/" + appHook]);
      assert.deepEqual((await hooks(fresh)).sort(), ["beta", appHook]);
      assert.equal((await sessionToolFilter(fresh.mcp))("store_query", "beta"), true);
      assert.deepEqual(await hooks(explicit), ["beta"]);
      assert.equal((await sessionToolFilter(explicit.mcp))("store_query", "beta"), false);
      assert.deepEqual(await sessionFolderAppIds(explicit.scope.sessionId, memberId), []);
      await r(requireSessionAssetAccess(explicit.mcp, explicit.scope.sessionId, "beta", "store_query"));
      const prior = await sessionAssetsFor(explicit.mcp, explicit.scope.sessionId);
      assert.equal(prior.restartRequired, true);
      assert.notEqual(prior.apps.find(a => a.id === "beta")?.state, "connected");
      await sql("UPDATE org_app SET installed_at=$1 WHERE id='beta'", [stamp]);
      await approve();
      assert.deepEqual(await hooks(fresh), ["beta"]);
      console.log("ok  같은 판 재설치 뒤 재승인해도 새 세션만 그 앱의 훅·도구·폴더를 쓴다");
    }
    await detachAppRow(explicit.scope.sessionId, "beta");
    assert.deepEqual(await hooks(explicit), ["beta"]);
    assert.equal((await shownHook(explicit))?.items[0]?.applied, false);
    console.log("ok  앱 속성은 승인 판을 쓰는 대화에서만 전용 훅이 적용됐다고 표시한다");
    console.log("ok  파일 없는 앱도 승인된 판과 원문이 맞고 명시한 대화에 연결돼 있을 때만 전용 훅을 보낸다");
    await r(sessionHooks(one.hook, two.scope));
    await r(sessionHooks(one.mcp, one.scope));
    await r(sessionHooks(one.hook, { ...one.scope, revision: "r0" }));
    await r(sessionHooks(one.hook, { ...one.scope, runId: "past" }));
    await r(sessionHooks(one.hook, { ...one.scope, harness: "codex" }));
    await r(sessionHooks(one.hook, {}));
    const fake = await mintToken({ userId: memberId, memberId, scopes: ["memory"], label: "session-hooks:" + one.scope.sessionId });
    assert.equal(await verifyDbToken(fake.token), null);
    await r(sessionHooks({ ...one.hook, sessionCredential: undefined }, one.scope));
    await withTenant(B, () => r(sessionHooks(one.hook, one.scope)));
    console.log("ok  같은 사람의 동시 대화·자격 용도·웍스·실행 번호·판·하네스를 모두 대조한다");
    const sid = one.scope.sessionId, other = two.scope.sessionId;
    const { selectedSessionSkillIds } = await import("../../dist/agent-runtime/session-assets.js");
    assert.deepEqual(await selectedSessionSkillIds(sid, memberId, "next-agent"), new Set());
    assert.deepEqual(await selectedSessionSkillIds(sid, memberId, null), new Set());
    assert.equal(await selectedSessionSkillIds("box-one-unset", memberId, "next-agent"), null);
    const query = id => requireAttachedApp({ sessionId: id, member: memberId, tool: "store_query" });
    const { sessionToolFilter } = await import("../../dist/agent-runtime/session-assets.js");
    const initialFilter = await sessionToolFilter(one.mcp);
    assert.equal(initialFilter("store_query"), true);
    assert.equal(initialFilter("store_query", "alpha"), true);
    assert.equal(initialFilter("store_query", "beta"), false);
    assert.equal(initialFilter("store_write", "alpha"), false);
    assert.equal(initialFilter("store_write"), false);
    assert.equal((await sessionToolFilter({ userId: memberId }))("old_tool", "beta"), true);
    const dedicated = await sessionToolFilter({ userId: memberId, appId: "alpha" });
    assert.equal(dedicated("old_tool", "alpha"), true);
    assert.equal(dedicated("old_tool", "beta"), false);
    assert.equal((await sessionToolFilter(one.hook))("store_query", "alpha"), false);
    {
      const rest = await sessionToolFilter(one.hook,"rest");
      assert.equal(rest("org_runner_hooks"),true);
      for (const name of ["session_project_context","session_apps","me_liv_home","knowledge_recall","knowledge_recall_result","recall_route"])
        assert.equal(rest(name),false,name);
      await sql(`INSERT INTO org_hook(id,label,event,harness,source_code,content_hash,enabled,version)
        VALUES ('knowledge-recall','소환','UserPromptSubmit','all',$1,$2,true,1)`,[body,hash]);
      // 앱을 따로 고른 대화에서도 켜진 브레인의 소환을 쓴다. 이 대화에서 브레인을 끄면 독립적인 웍스 배정이 있을 때만 허용한다.
      const usual = await start("box-one-3100400c","alpha",harness,["knowledge-recall"],[]);
      assert.equal((await sessionToolFilter(usual.hook,"rest"))("knowledge_recall"),true);
      const off=["company-brain"];
      await assert.rejects(start("box-one-3100400d","alpha",harness,["knowledge-recall"],[],off),e=>e?.status===400);
      await sql(`INSERT INTO org_harness_rule(asset_kind,asset_id,subject_kind,subject_id,rule)
        VALUES('hook','knowledge-recall','member',$1,'on')`,[memberId]);
      const recall = await start("box-one-3100400e","alpha",harness,["knowledge-recall"],[],off);
      const live = await sessionToolFilter(recall.hook,"rest");
      assert.equal(live("knowledge_recall"),true);
      assert.equal(live("session_project_context"),false);
      assert.equal(live("knowledge_recall_result"),false);
      assert.equal((await sessionToolFilter(recall.mcp,"rest"))("knowledge_recall"),false);
      await sql("UPDATE org_hook SET enabled=false WHERE id='knowledge-recall'");
      assert.equal((await sessionToolFilter(recall.hook,"rest"))("knowledge_recall"),false);
      console.log("ok  소환 훅을 켠 대화에만 소환 경로가 열리고 끄면 닫힌다");
    }
    assert.equal((await sessionToolFilter({ ...one.mcp, userId: "other" }))("store_query"), false);
    await withTenant(B, async () => assert.equal((await sessionToolFilter(one.mcp))("store_query"), false));
    {
      await sql(`INSERT INTO org_hook(id,label,event,harness,source_code,content_hash,enabled,version)
        VALUES ('session-apps-inject','앱 안내','UserPromptSubmit','all',$1,$2,true,1)`,[body,hash]);
      await sql(`UPDATE org_app SET manifest='{"agent":{"instructions":"알림 확인"}}' WHERE id='alpha'`);
      const id="box-one-31441117";
      const live=await start(id,"alpha",harness,["session-apps-inject"],[]);
      const read = async () => (await reading.handler({id:"alpha",kind:"installed",session_id:id}, live.mcp))
        .groups.find(g=>g.kind==="instructions").items[0];
      const call = name => sessionAppsCapabilities.find(c=>c.name===name).handler;
      const guide = async () => (await call("session_apps")({session_id:id},live.hook)).apps[0].delivery;
      const delivery = await guide();
      assert.match(delivery,/^[a-f0-9]{64}$/);
      const reply = (who,tag=delivery)=>call("session_app_instructions_applied")({session_id:id,deliveries:[{app_id:"alpha",delivery:tag}]},who);
      assert.equal((await read()).applied,null);
      await r(reply(live.mcp));
      await r(reply(one.hook));
      assert.equal((await reply(live.hook,"b".repeat(64))).recorded,0);
      assert.equal((await read()).applied,null);
      assert.equal((await reply(live.hook)).recorded,1);
      assert.equal((await read()).applied,true);
      await sql(`UPDATE org_app SET manifest='{"agent":{"instructions":"고친 안내"}}' WHERE id='alpha'`);
      assert.equal((await read()).applied,false);
      assert.equal((await reply(live.hook)).recorded,0);
      assert.equal((await reply(live.hook,await guide())).recorded,1);
      await detachAppRow(id,"alpha");
      assert.equal((await read()).applied,false);
      assert.equal((await reply(live.hook)).recorded,0);
      await sql("UPDATE org_hook SET enabled=false WHERE id='session-apps-inject'");
      await sql(`UPDATE org_app SET manifest='{}' WHERE id='alpha'`);
      console.log("ok  선택한 앱의 현재 지침을 같은 실행의 허용된 훅이 회신해야 적용으로 보인다");
    }
    const limited = await start("box-one-88c9dd11", "alpha", "claude", ["alpha"], ["store_tables", "file_address"]);
    const limitedId = limited.scope.sessionId;
    const { attachAppRow } = await import("../../dist/apps/session-apps.js");
    const { folderAppsFor } = await import("../../dist/apps/session-app-folders.js");
    // 같은 대화에서 사람이 별도로 연 앱은 화면에 남지만, 선택 밖의 지침·폴더가 AI에 전달되면 안 된다.
    await attachAppRow(limitedId, "beta", memberId);
    const appCap = name => sessionAppsCapabilities.find(c => c.name === name).handler;
    const visibleApps = async user => (await appCap("session_apps")({ session_id: limitedId }, user)).apps.map(a => a.app_id).sort();
    assert.deepEqual(await visibleApps({ userId: memberId }), ["alpha", "beta"]);
    assert.deepEqual(await visibleApps(limited.hook), ["alpha"]);
    assert.deepEqual(await visibleApps(limited.mcp), ["alpha"]);
    assert.deepEqual(await folderAppsFor(limitedId), ["alpha"]);
    const { fileCapabilities } = await import("../../dist/capabilities/files.js");
    const address = async id => (await fileCapabilities.find(c => c.name === "file_address").handler(
      { path: "/tmp/.lively/apps/" + id + "/test.md" }, limited.mcp, { source: "mcp", session: limitedId })).address;
    assert.equal(await address("alpha"), "apps/alpha/test.md");
    assert.equal(await address("beta"), null);
    console.log("ok  세션 경로를 주소로 바꿀 때도 이 세션에서 보이는 앱 폴더만 처리한다");
    const { appStoreCapabilities } = await import("../../dist/capabilities/app-store.js");
    const tables = appStoreCapabilities.find(c => c.name === "store_tables").handler;
    assert.deepEqual((await tables({}, limited.mcp)).tables, []);
    await r(tables({ app_id: "beta" }, limited.mcp));
    const appliedToLimited = async id => (await reading.handler({
      id, kind: "installed", session_id: limitedId,
    }, limited.mcp, { source: "mcp" })).groups.some(group =>
      group.kind === "sessions" && group.items.some(item => item.name === limitedId));
    assert.equal(await appliedToLimited("alpha"), true);
    assert.equal(await appliedToLimited("beta"), false);
    console.log("ok  앱 속성은 사람이 따로 연 화면과 대화에 선택한 앱을 구분한다");
    const outside = { session_id: limitedId, app_id: "beta" };
    await r(appCap("session_app_detach")(outside, limited.mcp));
    await r(appCap("session_app_attach")(outside, limited.mcp));
    assert.deepEqual(await visibleApps({ userId: memberId }), ["alpha", "beta"]);
    console.log("ok  사람이 추가로 연 앱은 화면에 남고 AI의 지침·도구·폴더·연결 변경은 선택한 앱으로 제한한다");
    const { handoffSessionAssets } = await import("../../dist/agent-runtime/session-assets.js");
    const switchTo = async (source, id, values = {}, runtime = "codex") => {
      await sql("INSERT INTO org_session_state(id,owner,label,dir) VALUES($1,$2,$1,'/tmp')", [id, memberId]);
      const preissued = await issue(id);
      const scope = await handoffSessionAssets({ previousId: source, memberId, runId: "session:" + id, preissued,
        harness: runtime, plan: { sessionId: id, revision: "r-next", workspaceId: A.id, agentKey: null, settings: { values } } });
      return { scope: { ...scope, harness: runtime }, hook: await verifyDbToken(preissued.hookToken),
        mcp: await verifyDbToken(preissued.mcpToken) };
    };
    const { openConversationSession, sessionChoices } = await import("../../dist/terminal/opening.js");
    await sql(`INSERT INTO org_member(id,kind,state,display_name,email,scopes)
      VALUES('guest','human','active','초대받은 사람','guest@example.test','["memory"]')`);
    await sql("UPDATE org_session_state SET invites='[\"guest\"]' WHERE id=$1", [sid]);
    const started = [];
    const open = async (id, who, previousId, selection) => {
      const preissued = await issue(id, who);
      const input = { harness: "codex", kind: "human", preissued, sessionAssets: sessionChoices(selection) };
      await openConversationSession(input, who, null, async () => {
        started.push(id);
        await sql("INSERT INTO org_session_state(id,owner,label,dir,harness) VALUES($1,$2,$1,'/tmp',$3)", [id, who, input.harness]);
        return { id };
      }, async () => assert.fail("전환 중 기존 대화를 끄지 않는다"), "web", previousId);
      return { id, scope: input.assetScope && { ...input.assetScope, harness: input.harness }, claim: { sessionId: id, harness: input.harness },
        hook: await verifyDbToken(preissued.hookToken), mcp: await verifyDbToken(preissued.mcpToken) };
    };
    const ownerCopy = await open("box-one-39000001", memberId, sid);
    assert.deepEqual(await hooks(ownerCopy), ["alpha"]);
    assert.equal(await query(ownerCopy.id), "alpha");
    await r(open("box-guest-39000002", "guest", sid));
    assert.equal(started.includes("box-guest-39000002"), false);
    const guestCopy = await open("box-guest-39000003", "guest", undefined, {});
    // 고른 것이 없는 새 대화는 범위 없이 자기 자격으로 확인한다. 주인의 앱, 스킬과 도구 선택은 복사하지 않는다.
    assert.equal(guestCopy.scope,undefined);
    assert.equal(guestCopy.mcp.sessionCredential.sessionId,guestCopy.id);
    assert.equal(guestCopy.mcp.userId,"guest");
    const guestState=await sessionAssetsFor(guestCopy.mcp,guestCopy.id);
    assert.deepEqual(guestState.apps,[]);
    assert.equal(guestState.tools,undefined);
    assert.equal(guestState.active.some(a=>a.source.startsWith("app:")),false);
    assert.deepEqual((await hooks(guestCopy)).sort(),["alpha","beta"]);
    await r(requireSessionAssetAccess(guestCopy.mcp,sid));
    assert.deepEqual(await listAttachedApps(guestCopy.id), []);
    const empty = await open("box-one-39000004", memberId, undefined, { apps: [], hooks: [], skills: [] });
    const emptyCopy = await open("box-one-39000005", memberId, empty.id);
    assert.deepEqual(await hooks(emptyCopy), []);
    assert.deepEqual(await listAttachedApps(emptyCopy.id), []);
    await r(requireSessionAssetAccess(emptyCopy.mcp, emptyCopy.id, "alpha", "store_query"));
    assert.deepEqual(await hooks(one), ["alpha"]);
    console.log("ok  실제 대화 시작 경로에서 주인의 전환과 초대자의 개인 복제를 구분하고 빈 선택도 유지한다");
    const next = await switchTo(sid, "box-one-31007001");
    assert.deepEqual(await hooks(next), ["alpha"]);
    assert.deepEqual((await sessionHooks(next.hook, next.scope)).scope.skills, ["greet"]);
    assert.equal(await query(next.scope.sessionId), "alpha");
    await r(requireSessionAssetAccess(next.mcp, next.scope.sessionId, "alpha", "store_insert"));
    await r(requireSessionAssetAccess(next.mcp, next.scope.sessionId, "beta", "store_query"));
    await r(sessionHooks(one.hook, next.scope));
    assert.deepEqual(await hooks(one), ["alpha"]);
    for (const [index, attempted] of [
      { tools: ["store_*"] }, { apps: ["beta"] }, { hooks: ["beta"] }, { skills: ["other"] },
    ].entries()) await assert.rejects(switchTo(sid, "box-one-3100701" + index, attempted));
    const noReattach = await switchTo(explicit.scope.sessionId, "box-one-31007021");
    assert.deepEqual(await listAttachedApps(noReattach.scope.sessionId), []);
    assert.deepEqual(await hooks(noReattach), ["beta"]);
    assert.deepEqual(await hooks(one), ["alpha"]);
    console.log("ok  도구를 바꿔도 이전 대화는 살아 있고 현재 붙은 앱과 선택·도구 상한만 새 자격으로 넘긴다");
    const shown = await sessionAssetsFor(one.mcp, sid);
    assert.equal(shown.startAppId, null);
    assert.equal(shown.appsRestricted, true);
    assert.equal(shown.active.find(a => a.id === "alpha-greet").label, "greet");
    await sql(`INSERT INTO org_harness_asset(id,label,kind,description,harness,body,content_hash)
      VALUES('team-skill','팀의 검토 절차','skill','절차','all','검토해 주세요.','v1')`);
    const skillSession = "box-one-32000000";
    await sql("INSERT INTO org_session_state(id,owner,label,dir) VALUES($1,$2,$1,'/tmp')", [skillSession, memberId]);
    const skillCredentials = await issue(skillSession);
    const skillScope = await prepareSessionAssets({ memberId, harness, preissued: skillCredentials, runId: "session:" + skillSession,
      plan: { sessionId: skillSession, revision: "r2", workspaceId: A.id, agentKey: null,
        settings: { values: { skills: ["team-skill"] } } } });
    assert.deepEqual(await selectedSessionSkillIds(skillSession, memberId, null), new Set(["team-skill"]));
    const onlySkill = await sessionToolFilter(await verifyDbToken(skillCredentials.mcpToken));
    assert.equal(onlySkill("other_tool", "beta"), true);
    assert.equal((await sessionAssetsFor({ userId: memberId }, skillSession)).active.find(a => a.id === "team-skill").label, "팀의 검토 절차");
    await sql("UPDATE org_session_state SET owner='other' WHERE id=$1", [skillSession]);
    assert.deepEqual(await selectedSessionSkillIds(skillSession, memberId, null), new Set());
    await r(sessionHooks(await verifyDbToken(skillCredentials.hookToken), { ...skillScope,harness }));
    await r(resumeSessionAssets(skillSession,memberId,harness));
    console.log("ok  세션 주인이 바뀌면 옛 주인 자격으로 훅을 부르거나 설정을 복원하지 못한다");
    console.log("ok  현재 담당에게 보이는 항목만 이름을 붙이고 세션 소유자가 바뀌면 스킬 원문을 감춘다");
    await sql("UPDATE org_app SET visibility='me',owner_member='someone-else' WHERE id='alpha'");
    const hidden = await sessionAssetsFor(one.mcp, sid);
    assert.deepEqual(hidden.apps, []);
    assert.equal([...hidden.active, ...hidden.excluded].some(a => a.source === "app:alpha"), false);
    assert.deepEqual((await catalog.handler({ harness }, one.mcp)).apps.map(a => a.id), ["beta"]);
    await sql("UPDATE org_app SET visibility='all',owner_member=NULL WHERE id='alpha'");
    console.log("ok  공개를 거둔 앱은 선택·적용·제외 목록에 표시하지 않는다");
    assert.equal(shown.apps[0].state, "connected");
    assert.deepEqual(shown.apps[0].tools, ["store_query"]);
    assert.deepEqual(shown.active.map(v => v.id), ["alpha", "alpha-greet"]);
    assert.deepEqual(shown.active.map(v => v.source), ["workspace", "app:alpha"]);
    const skill = one.scope.files.find(v => v.path === "plugin/skills/greet/SKILL.md");
    assert.match(skill.body, /일정을 정리/);
    assert.doesNotMatch(skill.body, /unexpected|hooks:/);
    assert.doesNotMatch(JSON.stringify(shown), /일정을 정리|unexpected/);
    assert.equal(two.scope.files?.length ?? 0, 0);
    assert.equal((await sessionHooks(one.hook, one.scope)).scope.files, undefined);
    await sql("UPDATE org_app SET enabled=false WHERE id='alpha'");
    assert.equal((await sessionToolFilter(one.mcp))("store_query", "alpha"), false);
    const disabledCopy = await switchTo(sid, "box-one-31007030");
    assert.deepEqual(await listAttachedApps(disabledCopy.scope.sessionId), []);
    assert.deepEqual((await sessionHooks(disabledCopy.hook, disabledCopy.scope)).scope.skills, []);
    const disabled = await catalog.handler({ harness }, one.mcp);
    assert.deepEqual(disabled.apps.map(a => a.id), ["beta"]);
    assert.equal(disabled.assets.some(a => a.id === "alpha-greet"), false);
    assert.deepEqual((await sessionAssetsFor(one.mcp, sid)).active.map(v => v.id), ["alpha"]);
    assert.equal((await resumeSessionAssets(sid, memberId, harness)).files?.length ?? 0, 0);
    await sql("UPDATE org_app SET enabled=true WHERE id='alpha'");
    const restoredWhileDisabled = await sessionAssetsFor(one.mcp, sid);
    assert.equal(restoredWhileDisabled.restartRequired, true);
    assert.equal(restoredWhileDisabled.active.some(a => a.id === "alpha-greet"), false);
    assert.equal((await resumeSessionAssets(sid, memberId, harness)).files.length, 2);
    assert.equal((await sessionAssetsFor(one.mcp, sid)).restartRequired, false);
    console.log("ok  꺼진 앱 없이 복원하면 다시 켜도 아직 설치하지 않은 스킬을 적용으로 표시하지 않는다");
    const codex = await start("box-one-1234cdef", "alpha", "codex");
    assert.deepEqual((await sessionHooks(codex.hook, codex.scope)).scope.skills, ["greet"]);
    await sql("UPDATE org_app_grant SET revoked_at=now() WHERE app_id='alpha'");
    const withoutSkill=await resumeSessionAssets(codex.scope.sessionId,memberId,"codex");
    assert.equal(withoutSkill.files?.length ?? 0, 0);
    await sql("UPDATE org_app_grant SET revoked_at=NULL WHERE app_id='alpha'");
    assert.deepEqual((await sessionHooks(codex.hook, { ...withoutSkill, harness:"codex" })).scope.skills, []);
    const withSkill=await resumeSessionAssets(codex.scope.sessionId,memberId,"codex");
    assert.equal(withSkill.files.length, 2);
    assert.deepEqual((await sessionHooks(codex.hook, { ...withSkill, harness:"codex" })).scope.skills, ["greet"]);
    console.log("ok  코덱스는 복원 때 실제 파일을 받은 뒤에만 다시 동의한 앱의 스킬 이름을 받는다");
    await detachAppRow(codex.scope.sessionId, "alpha");
    assert.deepEqual((await sessionHooks(codex.hook, codex.scope)).scope.skills, []);
    console.log("ok  선택한 앱의 스킬만 별도로 내보내고 앱이 꺼졌을 때 회수한다");
    assert.equal(shown.restartRequired, false);
    assert.equal(await sessionAssetsFor({ ...one.mcp, userId: "other" }, sid), null);
    await r(sessionAssetsFor(one.mcp, other));
    assert.equal(await query(sid), "alpha");
    assert.equal(await query(other), "beta");
    await requireSessionAssetAccess(one.mcp, sid, "alpha", "store_query");
    await r(requireSessionAssetAccess(one.mcp, other, "beta", "store_query"));
    await r(requireSessionAssetAccess(one.mcp, sid, "beta", "store_query"));
    await r(requireSessionAssetAccess(one.mcp, sid, "alpha", "store_insert"));
    const attach = sessionAppsCapabilities.find(c => c.name === "session_app_attach");
    await r(attach.handler({ session_id: sid, app_id: "beta" }, { ...one.mcp, appId: "alpha" }));
    await r(attach.handler({ session_id: other, app_id: "beta" }, one.mcp));
    assert.equal(await detachAppRow(sid, "alpha"), true);
    assert.equal((await sessionToolFilter(one.mcp))("store_query", "alpha"), false);
    await r(query(sid));
    assert.equal(await query(other), "beta");
    await sql("UPDATE org_app_grant SET revoked_at=now() WHERE app_id='beta'");
    assert.equal((await sessionToolFilter(two.mcp))("store_query", "beta"), false);
    assert.equal((await sessionToolFilter(two.mcp))("store_query"), true);
    await r(query(other));
    assert.equal((await sessionAssetsFor(one.mcp, sid)).apps[0].state, "detached");
    assert.equal((await sessionAssetsFor(two.mcp, other)).apps[0].state, "revoked");
    assert.deepEqual((await sessionAssetsFor(two.mcp, other)).apps[0].tools, []);
    console.log("ok  실제 연결·도구 상한·회수 여부를 본인에게만 보여 준다");
    assert.deepEqual(await hooks(two), ["beta"]);
    console.log("ok  전용 앱 권한을 넓히지 않고 뗀 앱·회수한 동의만 즉시 차단한다");
    await sql("UPDATE org_hook SET enabled=false WHERE id='alpha'");
    assert.deepEqual(await hooks(one), []);
    assert.deepEqual(await hooks(two), ["beta"]);
    await sql(`UPDATE org_session_assets SET applied=jsonb_set(applied,'{active,0,required}','true') WHERE session_id=$1`, [other]);
    const required = (await sessionHooks(two.hook, two.scope)).scope;
    assert.deepEqual(required.requiredEvents, ["PreToolUse"]);
    assert.deepEqual(required.requiredHooks, ["beta"]);
    assert.deepEqual(required.requiredByEvent, { PreToolUse: ["beta"] });
    console.log("ok  필수 훅을 실행할 이벤트와 함께 전달하고 이전 판의 필드도 유지한다");
    await sql("UPDATE org_hook SET version=2 WHERE id='beta'");
    await assert.rejects(switchTo(other, "box-one-31007035"));
    assert.deepEqual(await listAttachedApps("box-one-31007035"), []);
    await sql(`UPDATE org_session_assets SET applied=applied #- '{active,0,required}' WHERE session_id=$1`, [other]);
    console.log("ok  바뀐 필수 검사를 빼고 새 대화로 전환하지 않는다");
    assert.deepEqual(await hooks(two), []);
    assert.equal((await sessionAssetsFor(two.mcp, other)).restartRequired, true);
    await endSessionAssets(sid, "other");
    assert.deepEqual(await hooks(one), []);
    await endSessionAssets(sid, one.scope.runId);
    assert.equal((await sessionToolFilter(one.mcp))("store_query"), false);
    console.log("ok  동적 등록 도구의 목록과 호출에서 신원·도구 상한·연결·회수·종료를 같은 기준으로 거른다");
    await r(hooks(one));
    const renewed = await issue(sid);
    assert.equal(await verifyDbToken(one.preissued.hookToken), null);
    const restored = await resumeSessionAssets(sid, memberId, harness);
    assert.equal(restored.revision, one.scope.revision);
    assert.equal(restored.files?.length ?? 0, 0);
    await assert.rejects(resumeSessionAssets(sid, memberId, harness, sid, false), e => e.status === 409);
    const freshId = "box-one-cafe1234";
    const resumed = await resumeSessionAssets(sid, memberId, harness, freshId);
    assert.equal(resumed.runId, "session:" + freshId);
    assert.equal(resumed.sessionId, freshId);
    assert.equal(resumed.files?.length ?? 0, 0);
    await r(resumeSessionAssets(sid, memberId, harness, freshId));
    await r(resumeSessionAssets(sid, "someone-else", harness));
    const nextTokens = await issue(freshId);
    await r(requireSessionAssetAccess(await verifyDbToken(nextTokens.mcpToken), freshId, "beta", "store_query"));
    console.log("ok  새 번호로 복원해도 상한과 해제를 유지하고 범위를 지키지 못하는 옛 노드는 거절한다");
    assert.deepEqual(await hooks({ hook: await verifyDbToken(renewed.hookToken), scope: one.scope }), []);
    assert.deepEqual(await listAttachedApps(sid), []);
    console.log("ok  회수와 버전 변경을 반영하고 같은 대화를 복구해도 옛 자격과 뗀 연결은 되살리지 않는다");

    {
      const endedId = "box-one-aedf2999", end = "session-log-capture-end", custom = "extra-end";
      await sql("INSERT INTO org_session_state(id,owner,label,dir) VALUES ($1,$2,$1,'/tmp')",[endedId,memberId]);
      for (const id of [end,custom]) await sql(`INSERT INTO org_hook(id,label,event,harness,source_code,content_hash,enabled,version)
        VALUES ($1,$1,'SessionEnd','all',$2,$3,true,1) ON CONFLICT (tenant_id,id) DO UPDATE SET enabled=true`,[id,body,hash]);
      const preissued = await issue(endedId);
      const plan = {sessionId:endedId,workspaceId:A.id,revision:"end-r1",agentKey:null,settings:{values:{hooks:[end,custom],tools:[]}}};
      const initial = await prepareSessionAssets({plan,runId:"session:"+endedId,preissued,memberId,harness});
      await sql(`UPDATE org_session_assets SET applied=jsonb_set(applied,'{active}',(
        SELECT jsonb_agg(CASE WHEN a->>'id'=$2 THEN a||'{"required":true}' ELSE a END)
        FROM jsonb_array_elements(applied->'active') a)) WHERE session_id=$1`,[endedId,custom]);
      const hook = await verifyDbToken(preissued.hookToken);
      const claim = {...initial,harness,event:"SessionEnd"};
      const running = await sessionHooks(hook,claim);
      const scope = running.scope;
      assert.equal(scope.fileKinds,undefined);
      assert.equal(scope.finalCapture,undefined);
      assert.deepEqual(scope.requiredByEvent.SessionEnd,[custom]);
      assert.deepEqual(running.hooks.map(h=>h.id).sort(),[custom,end].sort());
      await sql("DELETE FROM org_session_state WHERE id=$1",[endedId]);
      await r(sessionHooks(hook,claim)); // 종료되지 않은 실행에는 소유자 확인 예외가 없다.
      await sql("INSERT INTO org_session_state(id,owner,label,dir) VALUES ($1,$2,$1,'/tmp')",[endedId,memberId]);
      const {retireSessionTokens} = await import("../../dist/terminal/profiles.js");
      await retireSessionTokens(endedId);
      await endSessionAssets(endedId,scope.runId);
      assert.equal(await verifyDbToken(preissued.mcpToken),null);
      const finalHook = await verifyDbToken(preissued.hookToken);
      assert.ok(finalHook);
      const delivered = await sessionHooks(finalHook,claim);
      assert.deepEqual(delivered.hooks.map(h=>h.id),[end]);
      assert.notEqual(delivered.hooks[0].source_code,body);
      // 명시 종료는 보관과 달리 세션 상태도 지운다. 같은 자격의 마지막 녹취 한 건만 전달할 수 있다.
      await sql("DELETE FROM org_session_state WHERE id=$1",[endedId]);
      const ending = user => sessionToolFilter(user, "rest", "org_runner_hooks");
      const bearer = { ...finalHook, tokenSource: "db", tokenHashPrefix:
        createHash("sha256").update(preissued.hookToken).digest("hex").slice(0,12) };
      const onceClosed = await ending(bearer);
      assert.equal(onceClosed("org_runner_hooks"), true);
      assert.equal(onceClosed("org_runner_hook_report"), false);
      assert.equal(onceClosed("knowledge_recall"), false);
      assert.equal((await sessionToolFilter(finalHook, "mcp"))("org_runner_hooks"), false);
      assert.deepEqual((await sessionHooks(bearer,claim)).hooks.map(h=>h.id), [end]);
      // 실제 응답을 키트에 전달한다. 필수 사용자 훅이 빠졌음을 알리되 제품의 마지막 기록은 올려야 한다.
      const { hooksCapabilities } = await import("../../dist/capabilities/delivery/hooks.js");
      const runner = hooksCapabilities.find(c=>c.name==="org_runner_hooks").handler;
      const reply = await runner({session_id:endedId,run_id:scope.runId,revision:scope.revision,harness,event:"SessionEnd"},bearer);
      await checkFinalCaptureRunner(reply, scope, preissued.hookToken, endedId, harness);
      for (const patch of [{event:"Stop"},{harness:undefined},{harness:"codex"},{event:undefined},{runId:undefined},{revision:undefined},{runId:"old"},{revision:"old"},{sessionId:sid}]) {
        await r(sessionHooks(finalHook,{...claim,...patch}));
      }
      const forbid = async user => {
        assert.equal((await ending(user))("org_runner_hooks"), false);
        await r(sessionHooks(user, claim));
      };
      const credential = finalHook.sessionCredential;
      for (const patch of [{userId:"someone-else"},{appId:"alpha"},{tokenHashPrefix:"invalid"},
        {sessionCredential:{...credential,workspaceId:B.id}},{sessionCredential:{...credential,purpose:"mcp"}}]) {
        await forbid({...finalHook,...patch});
      }
      await sql("INSERT INTO org_session_state(id,owner,label,dir) VALUES ($1,'other',$1,'/tmp')",[endedId]);
      await forbid(finalHook);
      await sql("DELETE FROM org_session_state WHERE id=$1",[endedId]);
      await sql("UPDATE org_session_assets SET ended_at=now()-interval '16 minutes' WHERE session_id=$1",[endedId]);
      await forbid(finalHook);
      await sql("UPDATE org_session_assets SET ended_at=now() WHERE session_id=$1",[endedId]);
      const reissued = await issue(endedId);
      await retireSessionTokens(endedId);
      await forbid(await verifyDbToken(reissued.hookToken));
      const conflict = "box-one-aedf2998";
      await sql("INSERT INTO org_session_state(id,owner,label,dir) VALUES ($1,$2,$1,'/tmp')",[conflict,memberId]);
      const other = await issue(conflict);
      const conflictScope = await prepareSessionAssets({plan:{...plan,sessionId:conflict},runId:"session:"+conflict,preissued:other,memberId,harness});
      await sql("UPDATE org_session_state SET owner='other' WHERE id=$1",[conflict]);
      await retireSessionTokens(conflict);
      await endSessionAssets(conflict);
      await sql("DELETE FROM org_session_state WHERE id=$1",[conflict]);
      const unproved = await verifyDbToken(other.hookToken);
      assert.equal((await ending(unproved))("org_runner_hooks"), false);
      await r(sessionHooks(unproved,{...conflictScope,harness,event:"SessionEnd"}));
      console.log("ok  보관·명시 종료 모두 원래 소유자와 판의 유예 중인 마지막 기록만 보낸다");
    }

    // 이 시험 전용 빈 DB에서 자격 저장소만 이전 판으로 돌려 섞인 배포를 재현한다.
    await owner.query("ALTER TABLE auth_token RENAME COLUMN session_scope TO saved_session_scope");
    try {
      assert.equal(await verifyDbToken(renewed.mcpToken), null);
      assert.equal(await verifyDbToken(renewed.hookToken), null);
      const legacyId = "box-one-01010101";
      const old = await issue(legacyId);
      assert.equal((await verifyDbToken(old.mcpToken)).sessionCredential, undefined);
      assert.equal(await resumeSessionAssets(legacyId, memberId, harness), undefined);
      await assert.rejects(mintSessionMcpToken(memberId, sid), /세션 자격/);
      await assert.rejects(mintSessionHookToken(memberId, sid), /세션 자격/);
      await assert.rejects(resumeSessionAssets(sid, memberId, harness), e => e.status === 409);
      await assert.rejects(resumeSessionAssets(sid, memberId, harness, "box-one-a123bcdf"), e => e.status === 409);
      assert.equal((await sql("SELECT 1 FROM org_session_assets WHERE session_id='box-one-a123bcdf'")).length, 0);
    } finally {
      await owner.query("ALTER TABLE auth_token RENAME COLUMN saved_session_scope TO session_scope");
    }
    assert.equal((await resumeSessionAssets(sid, memberId, harness)).revision, one.scope.revision);
    console.log("ok  자격 저장소가 이전 판이면 일반 대화만 열고 자산을 고른 대화의 복원과 발급은 미룬다");
  });
});

async function checkFinalCaptureRunner(reply, scope, hookToken, endedId, harness) {
  const { mkdtemp, rm, writeFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const { execFile } = await import("node:child_process");
  const { createServer } = await import("node:http");
  const root = await mkdtemp(join((await import("node:os")).tmpdir(),"lively-session-end-"));
  const contents = '{"type":"assistant","message":{"role":"assistant","content":"마지막 줄"}}\n';
  const transcript = join(root,"finish.jsonl");
  const uploaded = [];
  let serverReply = reply;
  const server = createServer(async (req,res)=>{
    const url = new URL(req.url,"http://localhost");
    if (req.headers.authorization !== "Bearer " + hookToken) return res.writeHead(403).end();
    res.setHeader("Content-Type","application/json");
    if (url.pathname==="/api/ui/org/runner/hooks" && req.headers["x-lively-session"]===endedId
      && url.searchParams.get("event")==="SessionEnd" && url.searchParams.get("run_id")===scope.runId
      && url.searchParams.get("revision")===scope.revision) return res.end(JSON.stringify(serverReply));
    if (url.pathname.endsWith("/log/watermark"))
      return res.end(JSON.stringify({bytes:0,capture:{enabled:true,harnesses:[harness],scope:"main",store:"raw"}}));
    if (req.method==="POST" && url.pathname.endsWith("/log")) {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const content = Buffer.concat(chunks);
      uploaded.push(content.toString());
      return res.end(JSON.stringify({ok:true,verdict:"append",bytes:content.length}));
    }
    res.writeHead(403).end();
  });
  try {
    await writeFile(transcript,contents);
    await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
    const env = { PATH:process.env.PATH, HOME:root, LIVELY_HOME:root, LIVELY_LOGCAP_BG_OFF:"1",
      LIVELY_GATEWAY_URL:"http://127.0.0.1:"+server.address().port, LIVELY_SESSION_ID:endedId,
      LIVELY_TOKEN:hookToken, LIVELY_ASSET_SCOPE:JSON.stringify(scope) };
    const file = fileURLToPath(new URL("../../kit/hooks/run-custom.mjs",import.meta.url));
    const run = () => new Promise((resolve,reject)=>{
      const child = execFile(process.execPath,[file,"SessionEnd","--harness",harness],{cwd:root,env,timeout:15000},
        (error,out,err)=>error ? reject(error) : resolve({out,err}));
      child.stdin.end(JSON.stringify({session_id:"finish",transcript_path:transcript,cwd:root,hook_event_name:"SessionEnd",reason:"other"}));
    });
    const result = await run();
    assert.deepEqual(uploaded,[contents],result.err);
    assert.equal(reply.scope.finalCapture,true);
    assert.match(result.err,/extra-end.*missing_required/);
    assert.equal(JSON.parse(result.out).decision,"block");

    // 제품 훅 한 건만 온 것을 종료로 추측하지 않는다. 다른 코드·판이나 실행 중 누락에도 예외가 없다.
    for (const invalid of [
      {scope:{...reply.scope,finalCapture:undefined}},
      {scope:{...reply.scope,revision:"old"}},
      {hooks:[...reply.hooks,...reply.hooks]},
      {hooks:[{...reply.hooks[0],seed:false}]},
      {hooks:[{...reply.hooks[0],id:"other"}]},
    ]) {
      serverReply = {...reply,...invalid};
      const failed = await run();
      assert.equal(JSON.parse(failed.out).decision,"block");
      assert.deepEqual(uploaded,[contents]);
    }
  } finally {
    server.close();
    await rm(root,{recursive:true,force:true});
  }
}
