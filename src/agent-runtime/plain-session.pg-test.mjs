// #6933. 스킬, 명령, 서브에이전트, 훅, 앱과 도구를 하나도 고르지 않은 대화는 구성원의 설정 폴더와 지금의 훅을 그대로 쓴다.
// 실제 생성, 세션 자격, 훅 전달, 설정 변경과 다시 열기를 거친다. 기기에서 create를 받는 지점만 대신한다.
//
//  사양(경우 → 기대):
//   H1  고른 것 없음 · 새 대화, 복제, 이어 열기, AI 바꾸기         → 실행기에 범위를 보내지 않고 실행 설정도 저장하지 않는다
//   H2  고른 것 없음 + 꼭 실행할 훅                             → 구성원의 폴더를 그대로 쓰라는 범위를 보낸다
//   H3  하나라도 고름(빈 목록 포함)                             → 폴더를 따로 쓰는 범위를 보낸다
//   H4  기본 앱만 끔                                          → H1과 같다. 끈 앱의 훅과 도구는 받지 않는다
//   H5  고른 것 없음 · 대화별 설정을 모르는 컴퓨터                → 새 대화도 이어 열기도 된다
//   H6  대화 중에 스킬을 고르고 다시 엶 / 되돌리고 다시 엶          → 범위가 생긴다 / 다시 H1
//   H7  실행 번호가 없는 훅 요청                                → 고른 것 없이 연 대화는 지금의 훅, 대화 중에 고르면 고른 것만. 범위를 보낸 대화는 403
//   H8  연 뒤에 훅을 켬 / 고침 / 끔                             → 다음 이벤트부터 따르고, 다시 열라고 하지 않는다
//   H9  고른 것 없음 · 복제                                    → 새 대화에도 고른 것이 없고, 끈 앱은 꺼진 채다
//   H10 대화 안에서 띄운 다른 AI의 훅 요청                       → 고른 것 없음: 공통 훅 / 고름: 403
//   H11 끝낸 직후의 종료 훅 요청                                → 저장한 설정이 없는 대화: 종료 훅 모두 / 있는 대화: 마지막 기록 훅 하나
//   H12 꼭 실행할 훅을 연 뒤에 고침 / 끔 / 새로 정함               → 고친 것을 필수로 전한다 / 403 / 이미 연 대화에는 필수라고 알리지 않는다
//   H14 구성원의 공용 로그인으로 도는 대화의 설정을 바꿈            → 다시 열어야 적용된다고 알린다
//   G1  담당에서 에이전트 앱을 뺀 대화의 훅 자격으로 스킬 목록을 받음  → 받는다
import "../../scripts/test-apps-root.mjs";
import { flowTest } from "../messenger/test-world.mjs";
import { fakeComputers } from "../node/fake-computer.mjs";

await flowTest("plainsession", async ({ chk, T1, withTenant }) => {
  const at = p => import("../../dist/" + p), inT = fn => withTenant(T1, fn);
  const {itemsPool} = await at("db/client.js"), {upsertMember} = await at("org/store/members.js");
  const {runSettingsCapabilities} = await at("capabilities/run-settings.js"), {hooksCapabilities} = await at("capabilities/delivery/hooks.js");
  const {getStored} = await at("agent-runtime/session-asset-access.js");
  const {sessionToolFilter, sessionAssetsFor, endSessionAssets, resumeSessionAssets, checkSessionHarnessSwitch} = await at("agent-runtime/session-assets.js");
  const {openConversationSession} = await at("terminal/opening.js");
  const {listProductsOff} = await at("apps/session-apps.js");
  const {agentAppsForAdmin, setAgentApp} = await at("apps/agent-assignment.js");
  const {mintSessionHookToken, mintSessionMcpToken, retireSessionTokens} = await at("terminal/profiles.js");
  const {verifyDbToken} = await at("org/store/tokens.js"), {setHarnessRule} = await at("org/store/harness-rules.js");
  const {sha256} = await at("org/store/audit.js"), {currentTenant} = await at("org/tenant-context.js");
  (await at("terminal/catalog.js")).installTenantSlugResolver(() => currentTenant()?.slug ?? null);

  const scopes = ["items", "context", "memory"], user = {userId:"alpha", email:"alpha@example.test", scopes, projects:[], tokenSource:"session"};
  const sql = (s, p = []) => inT(async () => (await itemsPool.query(s, p)).rows);
  const code = "process.exit(0)", LAST = "session-log-capture-end", RECALL = "knowledge-recall";
  const hook = (id, event = "PreToolUse", enabled = true) => sql(`INSERT INTO org_hook(id,label,event,harness,source_code,content_hash,enabled,version)
    VALUES($1,$1,$2,'all',$3,$4,$5,1)`, [id, event, code, sha256(code), enabled]);
  await inT(async () => {
    for (const id of ["alpha", "beta"]) await upsertMember({id, display_name:id, state:"active", scopes, identities:[{system:"lvly_account", external_id:"plain-" + id}]}, "test");
    await upsertMember({id:"liv-member", display_name:"리브", state:"active", kind:"agent", scopes, identities:[]}, "test");
    await itemsPool.query("INSERT INTO org_runtime_config(id) VALUES (1) ON CONFLICT DO NOTHING");
    await itemsPool.query("INSERT INTO agent(key,name,sponsor_member,created_by,stage,member_id) VALUES('liv','리브','beta','beta','working','liv-member')");
    await itemsPool.query("INSERT INTO agent_default(id,agent_id,source,set_by) SELECT 1,id,'created','beta' FROM agent WHERE key='liv'");
    await (await at("apps/seed.js")).seedBuiltinApps(undefined, undefined, {only:["ai-session", "agent-record", "projects", "company-brain"]});
    await itemsPool.query(`INSERT INTO org_harness_asset(id,label,kind,description,harness,body,content_hash)
      VALUES('team-skill','팀의 검토 절차','skill','절차','all','검토해 주세요.','v1')`);
  });
  await hook("everyone"); await hook("later", "PreToolUse", false); await hook("must"); await sql("UPDATE org_hook SET enabled=false WHERE id='must'");
  await hook("tidy", "SessionEnd"); await hook(LAST, "SessionEnd"); await hook(RECALL, "UserPromptSubmit");

  const {add, close, OPS} = await fakeComputers({at, inT, T1});
  try {
    const issued = new Map(), station = await add("station", "alpha"), outdated = await add("outdated", "alpha", OPS.filter(op => !/^sessionAssets/.test(op)));
    station.onCreate = outdated.onCreate = async ({input}) => {
      issued.set(input.preissued.id, {...input.preissued, scope:input.assetScope, harness:input.harness});
      return {id:input.preissued.id, owner:"alpha", dir:"/work", harness:input.harness, label:"제목", flags:{}, created:Math.floor(Date.now() / 1000)};
    };
    const cap = name => runSettingsCapabilities.find(c => c.name === name).handler;
    const open = async (more = {}, node = station) => (await inT(() => cap("session_create")({node:node.id, subpath:"work", harness:"claude", ...more}, user))).session.id;
    const why = p => p.then(v => v, e => e?.status ?? String(e));
    const stored = id => inT(() => getStored(id));
    const runner = hooksCapabilities.find(c => c.name === "org_runner_hooks").handler;
    /** 그 대화의 훅 실행기가 받는 것. 범위를 받은 실행기는 실행 번호와 판을 함께 보낸다. */
    const heard = async (id, {event = "PreToolUse", harness, pinned = true} = {}) => {
      const {hookToken, scope, harness:own} = issued.get(id);
      return why(inT(async () => {
        const r = await runner({session_id:id, harness:harness ?? own, event, ...(scope && pinned ? {run_id:scope.runId, revision:scope.revision} : {})}, await verifyDbToken(hookToken));
        return {names:r.hooks.map(h => h.id).sort().join(), must:r.hooks.filter(h => h.required).map(h => h.id).join(), scoped:"scope" in r, code:r.hooks.map(h => h.source_code)};
      }));
    };
    const change = async (id, session_assets) => {
      const {session} = await inT(() => cap("run_settings")({session_id:id}, user));
      return inT(() => cap("session_assets_set")({session_id:id, revision:session.revision, session_assets}, user));
    };
    const shown = async id => inT(async () => sessionAssetsFor(await verifyDbToken(issued.get(id).mcpToken), id));
    /** 끝난 대화를 같은 번호나 새 번호로 다시 연다. 부르는 쪽은 실행기에 돌려받은 범위를 보낸다. */
    const reopen = async (id, {harness = issued.get(id).harness, to = id, supported = true} = {}) => {
      await inT(() => endSessionAssets(id));
      const pre = {id:to, hookToken:await inT(() => mintSessionHookToken("alpha", to)), mcpToken:await inT(() => mintSessionMcpToken("alpha", to))};
      const scope = await why(inT(() => resumeSessionAssets(id, "alpha", harness, to, supported, pre, supported)));
      issued.set(to, {...pre, harness, scope});
      return scope;
    };
    const copy = async from => {
      const id = "box-alpha-" + Math.random().toString(16).slice(2, 10).padEnd(8, "0"), {harness} = issued.get(from);
      const preissued = {id, hookToken:await inT(() => mintSessionHookToken("alpha", id)), mcpToken:await inT(() => mintSessionMcpToken("alpha", id))};
      const input = {harness, kind:"human", preissued};
      await inT(() => openConversationSession(input, "alpha", station.id, async () => {
        await itemsPool.query("INSERT INTO org_session_state(id,owner,harness,dir,created) VALUES($1,'alpha',$2,'/work',1)", [id, harness]); return {id};
      }, async () => {}, "web", from));
      issued.set(id, {...preissued, harness, scope:input.assetScope});
      return id;
    };
    const plain = async id => !issued.get(id).scope && !await stored(id);

    for (const harness of ["claude", "codex"]) {
      const id = await open({harness}), got = await heard(id);
      chk(`H1 ★ ${harness} · 새 대화 — 범위를 보내지 않고 실행 설정을 저장하지 않으며 지금의 훅을 받는다`,
        await plain(id) && got.names === "everyone" && !got.scoped && !got.must, {got, scope:issued.get(id).scope});
      const twin = await copy(id);
      chk(`H1 · H9 ★ ${harness} · 복제 — 새 대화에도 고른 것이 없다`, await plain(twin) && (await heard(twin)).names === "everyone", await stored(twin));
      chk(`H1 ★ ${harness} · 같은 번호와 새 번호로 이어 열기 — 범위가 없다`,
        await reopen(id) === undefined && await reopen(id, {to:"box-alpha-0a0a0a0" + (harness === "claude" ? 1 : 2)}) === undefined && await plain(id));
      const other = harness === "claude" ? "codex" : "claude";
      chk(`H1 ★ ${harness} · AI 바꾸기 — 막지 않고 범위도 없다`,
        await why(inT(() => checkSessionHarnessSwitch(id, "alpha", harness, other, true))) === undefined && await reopen(id, {harness:other}) === undefined);
    }
    const far = await open({}, outdated);
    chk("H5 ★ 대화별 설정을 모르는 컴퓨터에서도 새 대화를 열고 이어 연다", await plain(far) && await reopen(far, {supported:false}) === undefined && (await heard(far)).names === "everyone");
    chk("H5 무언가를 고르면 그 컴퓨터에서는 열지 않는다", await why(open({session_assets:{skills:[]}}, outdated)) === 409);

    const picked = await open({session_assets:{hooks:["everyone"]}}), empty = await open({session_assets:{tools:[]}});
    chk("H3 하나라도 고른 대화에는 폴더를 따로 쓰는 범위를 보내고 실행 설정을 저장한다", [picked, empty].every(id => issued.get(id).scope && !issued.get(id).scope.sharedHome) &&
      (await stored(picked)).selection.hooks.join() === "everyone" && (await stored(empty)).selection.tools.length === 0);

    const quiet = await open({session_assets:{apps_off:["company-brain"]}});
    const tools = async (id, name) => inT(async () => (await sessionToolFilter(await verifyDbToken(issued.get(id).mcpToken)))(name));
    chk("H4 ★ 기본 앱만 끈 대화도 범위와 실행 설정이 없다", await plain(quiet) && (await inT(() => listProductsOff(quiet))).join() === "company-brain", await stored(quiet));
    const mind = await open();
    chk("H4 ★ 끈 앱의 훅과 도구만 빠진다", (await heard(quiet, {event:"UserPromptSubmit"})).names === "" && (await heard(mind, {event:"UserPromptSubmit"})).names === RECALL &&
      !await tools(quiet, "knowledge_get") && await tools(quiet, "project_get_v6") && await tools(mind, "knowledge_get") && (await heard(quiet)).names === "everyone");
    const quietTwin = await copy(quiet);
    chk("H4 · H9 ★ 복제한 대화에서도 그 앱은 꺼져 있다", await plain(quietTwin) && !await tools(quietTwin, "knowledge_get") && (await heard(quietTwin, {event:"UserPromptSubmit"})).names === "");

    const live = await open();
    await sql("UPDATE org_hook SET enabled=true WHERE id='later'");
    const added = await heard(live), pinnedStill = await heard(picked);
    const newer = "process.exit(0) // 고친 판";
    await sql("UPDATE org_hook SET source_code=$1,content_hash=$2,version=2 WHERE id='everyone'", [newer, sha256(newer)]);
    const edited = await heard(live), view = await shown(live), pinnedView = await shown(picked);
    chk("H8 ★ 연 뒤에 켠 훅과 고친 훅을 다음 이벤트부터 받는다", added.names === "everyone,later" && edited.names === "everyone,later" && edited.code.includes(newer), {added, edited});
    chk("H8 ★ 다시 열라고 하지 않고, 이어 열어도 지금의 훅을 받는다", view.restartRequired === false && await reopen(live) === undefined && (await heard(live)).code.includes(newer), view);
    chk("H8 고른 대화는 고른 판만 받고 다시 열어야 한다고 알린다", pinnedStill.names === "everyone" && (await heard(picked)).names === "" && pinnedView.restartRequired === true, {pinnedStill, pinnedView});
    await sql("UPDATE org_hook SET enabled=false WHERE id='later'");
    chk("H8 ★ 끈 훅은 더 받지 않는다", (await heard(live)).names === "everyone");

    chk("H7 범위를 보낸 대화가 실행 번호 없이 물으면 거절한다", await heard(picked, {pinned:false}) === 403);
    const later = await open();
    await change(later, {hooks:[]});
    chk("H7 ★ 대화 중에 고르면 실행 번호가 없는 실행기도 고른 것만 받는다", (await heard(later)).names === "" && (await stored(later)).applied.liveSelection === true);
    await change(later, {hooks:null});
    chk("H7 ★ 되돌리면 지금의 훅을 모두 받는다", (await heard(later)).names === "everyone");
    await change(later, {skills:["team-skill"]});
    const chosen = await reopen(later);
    chk("H6 ★ 대화 중에 스킬을 고르고 다시 열면 그 스킬을 담은 범위를 보낸다", chosen?.fileKinds?.join() === "skill" && !chosen.sharedHome && chosen.files.some(f => f.path.includes("team-skill")), chosen);
    await change(later, {skills:null});
    chk("H6 ★ 되돌리고 다시 열면 범위가 없다", await reopen(later) === undefined && (await heard(later)).names === "everyone");

    chk("H10 ★ 대화 안에서 띄운 다른 AI는 공통 훅을 받는다", (await heard(live, {harness:"codex"})).names === "everyone" && (await heard(live, {harness:"grok"})).names === "everyone");
    const fixed = await open({session_assets:{hooks:["everyone"]}});
    chk("H10 고른 대화에서는 다른 AI의 요청을 거절한다", await heard(fixed, {harness:"codex"}) === 403);

    // 담당에서 에이전트 앱을 빼도 실행기의 시작 준비는 끊기지 않는다.
    await inT(async () => {
      const {revision, apps} = await agentAppsForAdmin("liv"), app = apps.find(a => a.id === "agent-record");
      await setAgentApp("liv", {app:"agent-record", revision, release:app.release, allow:false, reason:"에이전트 앱은 맡기지 않는다."}, "beta");
    });
    const starts = async (id, name) => inT(async () => (await sessionToolFilter(await verifyDbToken(issued.get(id).hookToken), "rest", name))(name));
    chk("G1 ★ 담당에서 에이전트 앱을 뺀 대화도 훅 자격으로 팀 스킬 목록과 훅을 받는다", await starts(live, "org_runner_assets") && await starts(live, "org_runner_hooks") && !await tools(live, "run_list") && await tools(live, "knowledge_get"));
    chk("G1 담당에서 뺀 앱의 업무 도구는 훅 자격으로도 쓰지 못한다", !await starts(live, "run_list"));

    // 꼭 실행할 훅이 생기면 새로 여는 대화부터 실행기가 그 훅을 확인한다.
    const before = await open();
    await sql("UPDATE org_hook SET enabled=true WHERE id='must'");
    await inT(() => setHarnessRule({kind:"hook", id:"must", subject:{kind:"member", id:"alpha"}}, "require", null, {actor:"beta", source:"web"}));
    const early = await heard(before);
    chk("H12 ★ 이미 연 대화도 그 훅을 받지만 실행기가 모르는 필수 표시는 붙이지 않는다", early.names === "everyone,must" && !early.must && !early.scoped, early);
    const guard = await open(), scope = issued.get(guard).scope, first = await heard(guard);
    chk("H2 ★ 꼭 실행할 훅이 있으면 구성원의 폴더를 그대로 쓰라는 범위를 보낸다", scope?.sharedHome === true && scope.requiredHooks.join() === "must" && !scope.fileKinds && !scope.files, scope);
    chk("H2 ★ 그 대화는 지금의 훅을 모두 받고 꼭 실행할 훅에만 필수 표시가 있다", first.names === "everyone,must" && first.must === "must" && first.scoped, first);
    const unaware = await open({}, outdated);
    chk("H2 그 범위를 모르는 컴퓨터에는 보내지 않는다", await plain(unaware) && (await heard(unaware)).names === "everyone,must");
    await sql("UPDATE org_hook SET source_code=$1,content_hash=$2,version=2 WHERE id='must'", [newer, sha256(newer)]);
    const fresh = await heard(guard);
    chk("H12 ★ 꼭 실행할 훅을 고치면 고친 것을 필수로 전한다", fresh.must === "must" && fresh.code.filter(c => c === newer).length === 2, fresh);
    await sql("UPDATE org_hook SET enabled=false WHERE id='must'");
    chk("H12 ★ 꼭 실행할 훅이 사라지면 그 대화의 훅 요청을 거절한다", await heard(guard) === 403);
    chk("H12 다른 대화는 이어진다", (await heard(before)).names === "everyone");
    await sql("UPDATE org_hook SET enabled=true WHERE id='must'");

    // 끝난 뒤에는 유예 중인 훅 자격으로 마지막 보고만 한다.
    for (const [name, end] of [["보관", id => sql("UPDATE org_session_state SET exited_at=now() WHERE id=$1", [id])], ["명시 종료", id => sql("DELETE FROM org_session_state WHERE id=$1", [id])]]) {
      const usual = await open({session_assets:{apps_off:["projects"]}}, outdated), kept = await open();
      for (const id of [usual, kept]) { await inT(() => retireSessionTokens(id)); await inT(() => endSessionAssets(id)); await end(id); }
      chk(`H11 ★ ${name} 직후 — 저장한 설정이 없는 대화는 종료 훅을 모두 받는다`, (await heard(usual, {event:"SessionEnd"})).names === [LAST, "tidy"].join(), await heard(usual, {event:"SessionEnd"}));
      chk(`H11 ${name} 직후 — 저장한 설정이 있는 대화는 마지막 기록 훅만 받는다`, (await heard(kept, {event:"SessionEnd"})).names === LAST && await heard(kept) === 403);
    }

    await inT(() => setHarnessRule({kind:"hook", id:"must", subject:{kind:"member", id:"alpha"}}, null, null, {actor:"beta", source:"web"}));
    const shared = await open({}, outdated), own = await open({}, outdated);
    await sql(`UPDATE org_session_state SET node_id=NULL,end_note=jsonb_build_object('reportId','r','reportShared',id=$1) WHERE id=ANY($2)`, [shared, [shared, own]]);
    const [asked, ownAsked] = [await change(shared, {tools:[]}), await change(own, {tools:[]})];
    chk("H14 ★ 공용 로그인으로 도는 대화에서 도구를 고르면 다시 열어야 적용된다고 알린다", asked.restart_required === true && ownAsked.restart_required === false, {asked, ownAsked});
    const [off, ownOff] = [await open({}, outdated), await open({}, outdated)];
    await sql(`UPDATE org_session_state SET node_id=NULL,end_note=jsonb_build_object('reportId','r','reportShared',id=$1) WHERE id=ANY($2)`, [off, [off, ownOff]]);
    chk("H14 ★ 기본 앱만 꺼도 같다", (await change(off, {apps_off:["projects"]})).restart_required === true && (await change(ownOff, {apps_off:["projects"]})).restart_required === false && !await stored(off));
  } finally { await close(); }
});
