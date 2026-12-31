// #6933. 스킬, 명령, 서브에이전트, 훅, 앱과 도구를 하나도 고르지 않은 대화는 구성원의 설정 폴더와 지금의 훅을 그대로 쓴다.
// 실제 생성, 세션 자격, 훅 전달, 설정 변경과 다시 열기를 거친다. 기기에서 create를 받는 지점만 대신한다.
//
//  사양(경우 → 기대):
//   H1  고른 것 없음 · 새 대화, 복제, 이어 열기, AI 바꾸기         → 실행기에 범위를 보내지 않고 실행 설정도 저장하지 않는다
//   H2  고른 것 없음 + 꼭 실행할 훅                             → 구성원의 폴더를 그대로 쓰라는 범위를 보낸다. 그 범위를 모르는 컴퓨터에는 새로 열 때도 옮겨 열 때도 보내지 않는다
//   H3  하나라도 고름(빈 목록 포함)                             → 폴더를 따로 쓰는 범위를 보낸다
//   H4  기본 앱만 끔                                          → H1과 같다. 끈 앱의 훅과 도구는 받지 않는다
//   H5  고른 것 없음 · 대화별 설정을 모르는 컴퓨터                → 새 대화도 이어 열기도 된다
//   H6  대화 중에 스킬을 고르고 다시 엶 / 되돌리고 다시 엶          → 범위가 생긴다 / 다시 H1
//   H7  실행 번호가 없는 훅 요청                                → 고른 것 없이 연 대화는 지금의 훅, 대화 중에 고르면 고른 것만. 범위를 보낸 대화는 403
//   H8  연 뒤에 훅을 켬 / 고침 / 끔                             → 다음 이벤트부터 따르고, 다시 열라고 하지 않는다
//   H9  고른 것 없음 · 복제                                    → 새 대화에도 고른 것이 없고, 끈 앱은 꺼진 채다
//   H10 대화 안에서 띄운 다른 AI의 훅 요청                       → 고른 것 없음(되돌린 대화 포함): 공통 훅, 꼭 실행할 훅에는 필수 표시 / 고름: 403
//   H11 끝낸 직후의 종료 훅 요청                                → 저장한 설정이 없는 대화: 종료 훅 모두 / 있는 대화: 마지막 기록 훅 하나
//   H12 꼭 실행할 훅을 연 뒤에 고침 / 끔 / 새로 정함               → 고친 것을 필수로 전한다 / 403 / 이미 연 대화에는 필수라고 알리지 않는다
//   H14 구성원의 공용 로그인으로 도는 대화의 설정을 바꿈            → 다시 열어야 적용된다고 알린다
//   H17 끝났거나 새 번호로 이어진 대화에 남은 자격               → 끈 앱과 담당에서 뺀 앱은 계속 막고, 나머지 도구와 훅은 받는다. 끈 앱을 다시 붙이지도 못한다
//   H18 이 대화에서 끈 기본 앱을 다시 붙임                       → 대화 안의 AI는 403 / 사람은 된다. 기본 앱만 끌 수 없는 하네스의 대화에서는 AI도 뗀 화면을 다시 붙인다
//   H19 담당에게만 배정한 훅                                   → 그 담당의 대화는 받고, 다른 담당의 훅은 받지 않는다
//   H20 꼭 실행할 훅 + 대화별로 나눌 수 없는 AI                   → 그 AI가 그 이벤트를 실행하면 범위 없이 연다. 실행하지 못하면 새 대화, 이어 열기, 앱 대화를
//                                                             띄우기 전에 훅과 AI의 이름을 알리며 거절하고, 미리보기도 같은 글로 답한다
//   G1  담당에서 에이전트 앱을 뺀 대화의 훅 자격으로 스킬 목록을 받음  → 구성원의 폴더를 쓰는 대화는 받고, 폴더를 따로 쓰며 도구를 비운 대화는 받지 못한다
//   G2  훅이 자료를 읽음                                       → 쓸 수 있는 앱의 자료만 받는다. 읽을 때마다 모든 훅의 본문을 꺼내지 않는다
import "../../scripts/test-apps-root.mjs";
import pg from "pg";
import { flowTest } from "../messenger/test-world.mjs";
import { fakeComputers } from "../node/fake-computer.mjs";

await flowTest("plainsession", async ({ chk, T1, withTenant }) => {
  const at = p => import("../../dist/" + p), inT = fn => withTenant(T1, fn);
  const {itemsPool} = await at("db/client.js"), {upsertMember} = await at("org/store/members.js");
  const {runSettingsCapabilities} = await at("capabilities/run-settings.js"), {hooksCapabilities} = await at("capabilities/delivery/hooks.js");
  const {getStored} = await at("agent-runtime/session-asset-access.js");
  const {sessionToolFilter, sessionAssetsFor, endSessionAssets, resumeSessionAssets, checkSessionHarnessSwitch} = await at("agent-runtime/session-assets.js");
  const {openConversationSession} = await at("terminal/opening.js"), {boxRow, launch} = await at("agent-runtime/box-live.js");
  const {sessionAppsCapabilities} = await at("capabilities/session-apps.js"), {upsertGrant} = await at("org/store/apps.js");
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
    // 폴더를 따로 쓰는 범위까지만 아는 컴퓨터. 이번 변경 전의 라이블리가 그렇다.
    const earlier = await add("earlier", "alpha", OPS.filter(op => op !== "sessionAssetsV3"));
    station.onCreate = outdated.onCreate = earlier.onCreate = async ({input}) => {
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

    const reset = await open();
    await change(reset, {hooks:[]}); await change(reset, {hooks:null});
    chk("H10 ★ 골랐다가 되돌린 대화에서도 다른 AI는 공통 훅을 받는다", !!await stored(reset) && (await heard(reset, {harness:"codex"})).names === "everyone" && (await heard(later, {harness:"codex"})).names === "everyone",
      [await heard(reset, {harness:"codex"}), await heard(later, {harness:"codex"})]);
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
    const midway = await open();
    await change(midway, {tools:[]});
    chk("G1 ★ 스킬 목록의 예외는 구성원의 폴더를 그대로 쓰는 대화에만 준다", await starts(midway, "org_runner_assets") && !await starts(empty, "org_runner_assets") && await starts(empty, "org_runner_hooks"));

    chk("G2 ★ 훅은 쓸 수 있는 앱의 자료만 읽는다", await starts(mind, "knowledge_recall") && !await starts(quiet, "knowledge_recall"));
    const query = pg.Client.prototype.query, bodies = [];
    pg.Client.prototype.query = function (q, ...rest) { if (/source_code/.test(q?.text ?? q)) bodies.push(q?.text ?? q); return query.call(this, q, ...rest); };
    try { await starts(mind, "knowledge_recall"); chk("G2 ★ 훅이 자료를 읽을 때마다 모든 훅의 본문을 꺼내지 않는다", bodies.length === 0, bodies.length); await heard(mind); chk("G2 훅 목록을 달라고 할 때는 본문을 꺼낸다", bodies.length > 0); }
    finally { pg.Client.prototype.query = query; }

    // 사람이 대화에서 끈 기본 앱. 동의가 남아 있어도 대화 안의 AI가 다시 켜지 못한다.
    await inT(() => upsertGrant("company-brain", "alpha", ["memory"], ["*"], {}));
    const attach = async (id, by) => why(inT(async () => (await sessionAppsCapabilities.find(c => c.name === "session_app_attach").handler({app_id:"company-brain", session_id:id}, by ?? await verifyDbToken(issued.get(id).mcpToken))).attached));
    chk("H18 ★ 대화 안의 AI는 이 대화에서 끈 기본 앱을 다시 붙이지 못한다", await attach(quiet) === 403 && !await tools(quiet, "knowledge_get"));
    chk("H18 사람은 같은 앱을 다시 켤 수 있다", await attach(quiet, user) === true && await tools(quiet, "knowledge_get"));
    const whole = await open({harness:"grok"}), detach = async id => why(inT(async () => (await sessionAppsCapabilities.find(c => c.name === "session_app_detach").handler({app_id:"company-brain", session_id:id}, await verifyDbToken(issued.get(id).mcpToken))).detached));
    const again = [await detach(whole), await attach(whole), await detach(whole), await attach(whole)];
    chk("H18 ★ 기본 앱만 따로 끌 수 없는 하네스에서는 대화 안의 AI가 뗀 화면을 다시 붙인다", again.join() === "409,true,true,true" && await tools(whole, "knowledge_get"), again);

    for (const [id, agent] of [["for-liv", "liv"], ["for-other", "other"]]) { await hook(id); await sql("UPDATE org_hook SET agent_key=$2 WHERE id=$1", [id, agent]); }
    const mine = await open(), chosenTools = await open({session_assets:{skills:[]}});
    chk("H19 ★ 담당에게만 배정한 훅은 그 담당의 대화가 받고, 다른 담당의 훅은 받지 않는다", (await heard(mine)).names === "everyone,for-liv" && (await heard(chosenTools)).names === "everyone,for-liv", [await heard(mine), await heard(chosenTools)]);
    await sql("DELETE FROM org_hook WHERE id=ANY($1)", [["for-liv", "for-other"]]);

    for (const [name, end] of [["보관한", id => sql("UPDATE org_session_state SET exited_at=now() WHERE id=$1", [id])], ["새 번호로 이어진", id => sql("UPDATE org_session_state SET superseded_by='box-alpha-0b0b0b0b' WHERE id=$1", [id])]]) {
      const past = await open({session_assets:{apps_off:["company-brain"]}});
      const has = async () => [...await Promise.all(["knowledge_get", "run_list", "project_get_v6"].map(t => tools(past, t))), ...await Promise.all(["UserPromptSubmit", "PreToolUse", "SessionEnd"].map(async event => (await heard(past, {event})).names))].join(" ");
      const open3 = await has();
      await end(past);
      chk(`H17 ★ ${name} 대화에 남은 자격으로도 끈 앱과 담당에서 뺀 앱은 쓰지 못하고, 나머지 도구와 훅은 끝나기 전과 같다`, open3 === "false false true  everyone tidy" && await has() === open3, [open3, await has()]);
      chk(`H17 ★ ${name} 대화에 남은 자격으로도 끈 앱을 다시 붙이지 못한다`, await attach(past) === 403 && (await inT(() => listProductsOff(past))).join() === "company-brain");
    }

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
    const before3 = await open({}, earlier);
    chk("H2 ★ 폴더를 따로 쓰는 범위까지만 아는 컴퓨터에도 보내지 않고, 고른 대화의 범위는 보낸다", await plain(before3) && (await heard(before3)).names === "everyone,must" && issued.get(await open({session_assets:{tools:[]}}, earlier)).scope.requiredHooks.join() === "must",
      issued.get(before3).scope);
    const inner = await heard(guard, {harness:"codex"});
    chk("H10 ★ 꼭 실행할 훅이 있는 대화 안의 다른 AI도 그 훅을 필수로 받는다", inner.names === "everyone,must" && inner.must === "must" && inner.scoped, inner);
    await sql("UPDATE org_hook SET harness='claude' WHERE id='must'");
    chk("H10 다른 AI가 그 훅을 실행하지 못하면 거절한다", await heard(guard, {harness:"codex"}) === 403 && (await heard(guard)).must === "must");
    await sql("UPDATE org_hook SET harness='all' WHERE id='must'");
    const moving = await open();
    const moved = async to => { await inT(() => endSessionAssets(moving)); return inT(async () => (await launch(await boxRow(moving), {place:{kind:"node", id:to.id}}, "00000000-0000-4000-8000-00000000c0de")).input.assetScope); };
    const [old, now] = [await moved(earlier), await moved(station)];
    chk("H2 ★ 다른 컴퓨터로 옮겨 열 때도 그 범위를 아는 컴퓨터에만 보낸다", old === undefined && now?.sharedHome === true && now.requiredHooks.join() === "must", {old, now});
    await sql("UPDATE org_hook SET source_code=$1,content_hash=$2,version=2 WHERE id='must'", [newer, sha256(newer)]);
    const fresh = await heard(guard);
    chk("H12 ★ 꼭 실행할 훅을 고치면 고친 것을 필수로 전한다", fresh.must === "must" && fresh.code.filter(c => c === newer).length === 2, fresh);
    await sql("UPDATE org_hook SET enabled=false WHERE id='must'");
    chk("H12 ★ 꼭 실행할 훅이 사라지면 그 대화의 훅 요청을 거절한다", await heard(guard) === 403);
    chk("H12 다른 대화는 이어진다", (await heard(before)).names === "everyone");
    await sql("UPDATE org_hook SET enabled=true WHERE id='must'");

    // 대화별로 나눌 수 없는 AI는 컴퓨터에 설치한 키트가 훅을 실행한다. 실행하지 못하는 이벤트의 훅을 꼭 실행하라고 정했으면 열기 전에 안다.
    const others = {opencode:"OpenCode", antigravity:"Antigravity", grok:"Grok", cursor:"Cursor"}, said = p => p.then(() => "열림", e => e.status + " " + e.message);
    const preview = harness => inT(() => cap("run_settings_preview")({purpose:"conversation", simulation:{harness}}, user));
    const need = (event, more = "") => sql(`UPDATE org_hook SET label='결재 확인',event=$1${more} WHERE id='must'`, [event]);
    for (const [event, blocked] of [["PreToolUse", []], ["UserPromptSubmit", ["antigravity"]], ["SessionEnd", ["opencode", "antigravity"]], ["Notification", ["opencode", "antigravity", "cursor"]]]) {
      await need(event);
      for (const [harness, label] of Object.entries(others)) {
        const known = issued.size, opened = await said(open({harness})), shownAs = (await preview(harness)).decision;
        if (blocked.includes(harness)) chk(`H20 ★ ${label}에서 실행하지 못하는 ${event} 훅을 꼭 실행하도록 정했으면 띄우기 전에 거절하고 미리보기도 같은 글로 답한다`,
          /^400 .*«결재 확인»/.test(opened) && opened.includes(label) && issued.size === known && shownAs.ok === false && "400 " + shownAs.message === opened, {opened, shownAs});
        else { const id = [...issued.keys()].at(-1); chk(`H20 ★ ${label}에서 실행하는 ${event} 훅이면 범위 없이 열고 그 훅을 받는다`,
          opened === "열림" && shownAs.ok === true && await plain(id) && (await heard(id, {event})).names.split(",").includes("must"), {opened, shownAs}); }
      }
    }
    chk("H20 클로드와 코덱스는 그 이벤트를 모두 실행하므로 연다", await said(open()) === "열림" && await said(open({harness:"codex"})) === "열림");
    const start = async (from, more) => {
      const id = "box-alpha-" + Math.random().toString(16).slice(2, 10).padEnd(8, "0"); let launched = false;
      const preissued = {id, hookToken:await inT(() => mintSessionHookToken("alpha", id)), mcpToken:await inT(() => mintSessionMcpToken("alpha", id))};
      return [await said(inT(() => openConversationSession({harness:"antigravity", preissued, ...more}, "alpha", station.id, async () => { launched = true; return {id}; }, async () => {}, "web", from))), launched];
    };
    const origin = await open(), over = await start(origin, {kind:"human"}), inApp = await start(undefined, {kind:"app", appId:"company-brain"});
    chk("H20 ★ 열려 있는 대화를 그 AI로 이어 열 때도 거절하고 원래 대화는 그대로다", over[0].startsWith("400") && over[0].includes("«결재 확인»") && !over[1] && (await heard(origin)).names === "everyone", over);
    chk("H20 ★ 앱이 여는 대화도 같다", inApp[0].startsWith("400") && inApp[0].includes("«결재 확인»") && !inApp[1], inApp);
    await need("UserPromptSubmit", ",harness='claude'");
    chk("H20 다른 AI에만 쓰는 훅은 막지 않는다", await said(open({harness:"antigravity"})) === "열림");
    await need("UserPromptSubmit", ",harness='all'");
    await inT(() => setHarnessRule({kind:"hook", id:"must", subject:{kind:"member", id:"alpha"}}, null, null, {actor:"beta", source:"web"}));
    chk("H20 꼭 실행하도록 정하지 않은 훅은 막지 않는다", await said(open({harness:"antigravity"})) === "열림");
    await inT(() => setHarnessRule({kind:"hook", id:"must", subject:{kind:"agent", id:"liv"}}, "require", null, {actor:"beta", source:"web"}));
    chk("H20 ★ 담당에게 꼭 실행하도록 정한 훅도 그 담당의 대화에서 확인한다", (await said(open({harness:"antigravity"}))).includes("«결재 확인»"));
    await inT(() => setHarnessRule({kind:"hook", id:"must", subject:{kind:"agent", id:"liv"}}, null, null, {actor:"beta", source:"web"}));
    await inT(() => setHarnessRule({kind:"hook", id:"must", subject:{kind:"member", id:"alpha"}}, "require", null, {actor:"beta", source:"web"}));
    await need("PreToolUse");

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
