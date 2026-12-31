// 직접 만든 앱을 설치하고 동의하고 끄고 지우고 다시 설치한다. 멈추는 것은 볼 수 있는 이름과 볼 수 없는 건수로 나눠 확인한다.
import "../../scripts/test-apps-root.mjs";
import "../../scripts/test-tmux-isolation.mjs";
import assert from "node:assert/strict";
import { withAppTestDb } from "./test-tenant-db.mjs";

await withAppTestDb(async ({ A, withTenant, owner, sql }) => {
  const { registry } = await import("../../dist/capabilities/index.js");
  const people = { boss: ["admin", "memory", "items", "runtime"], maker: ["memory", "items"], peer: ["memory", "items"] };
  for (const [id, scopes] of Object.entries(people)) await owner.query(`INSERT INTO org_member(tenant_id,id,kind,state,display_name,email,scopes)
    VALUES ($1,$2,'human','active',$3,$4,$5)`, [A.id, id, { boss: "관리자", maker: "만든이", peer: "동료" }[id], id + "@example.test", JSON.stringify(scopes)]);
  const as = id => ({ userId: id, scopes: people[id], email: id + "@example.test", tokenSource: "session", projects: [] });
  const { capAllowed } = await import("../../dist/capabilities/cap-permission.js");
  const call = async (name, input, who) => {
    const cap = registry.get(name);
    if (!capAllowed(as(who), cap)) throw Object.assign(new Error(name + " 권한 없음"), { status: 403 });
    return cap.handler(input, as(who), { source: "web" });
  };
  const status = p => p.then(() => 200, e => e.status);

  await withTenant(A, async () => {
    await sql("INSERT INTO org_runtime_config(id,agent_record) VALUES (1,true) ON CONFLICT (tenant_id,id) DO UPDATE SET agent_record=true");
    const files = version => [
      { path: "lively-app.json", content: JSON.stringify({ id: "crm", title: "고객 관리", version, permissions: { scopes: ["memory"], tools: ["knowledge_search"] } }) },
      { path: "skills/greet/SKILL.md", content: "---\nname: greet\ndescription: 고객에게 답할 때 쓴다\n---\n\n이름을 먼저 확인한다.\n" }];
    const install = (version, who = "boss") => call("org_app_install", { source: { kind: "inline", files: files(version) } }, who);
    const props = (who, extra = {}) => call("app_properties", { kind: "installed", id: "crm", ...extra }, who);
    const group = (info, kind) => info.groups.find(g => g.kind === kind)?.items ?? [];
    const impact = async (who, id = "crm") => Object.fromEntries(group(await props(who, { id }), "impact").map(i => [i.name, i.reason]));

    assert.equal(await status(install("1.0.0", "peer")), 403, "관리자가 아니면 설치하지 못한다");
    assert.equal((await install("1.0.0")).created, true);
    await call("app_owner_set", { app_id: "crm", member_id: "maker" }, "boss");
    for (const who of ["maker", "peer"]) await call("me_app_grant", { app_id: "crm" }, who);
    const first = await props("peer");
    assert.deepEqual([first.status, first.provider, first.version, first.can_toggle, first.can_remove], ["active", "워크스페이스", "1.0.0", false, false]);
    assert.deepEqual(group(first, "skills").map(i => [i.name, i.workspace, i.allowed]), [["greet", true, true]]);
    const [consent] = group(first, "permissions_history");
    assert.equal(consent.name, "내 동의 · 허용", "이력의 이름에 기계용 시각을 붙이지 않는다");
    assert.ok(!Number.isNaN(Date.parse(consent.at)));
    console.log("ok  관리자가 설치하고 구성원이 동의하면 속성에 스킬과 동의 이력이 보인다");

    await sql(`INSERT INTO agent(key,name,charter_md,sponsor_member,created_by,stage,member_id,requesters) VALUES
      ('liv','리브','기본 담당',$1,$1,'working','agent-liv','[{"kind":"all"}]'),
      ('sales','영업 담당','견적을 맡는다',$1,$1,'working','agent-sales','[{"kind":"member","id":"boss"},{"kind":"app","id":"crm"}]'),
      ('away','쉬는 담당','쉰다',$1,$1,'paused','agent-away','[{"kind":"app","id":"crm"}]')`, ["boss"]);
    const talk = (id, who, label, extra = {}) => sql(`INSERT INTO org_session_state(id,owner,label,harness,app_id,exited_at) VALUES ($1,$2,$3,'claude',$4,$5)`,
      [id, who, label, extra.app ?? null, extra.ended ? new Date() : null]);
    await talk("s-mine", "maker", "견적 검토");
    await talk("s-app", "maker", "고객 문의", { app: "crm" });
    await talk("s-ended", "maker", "끝난 대화", { app: "crm", ended: true });
    await talk("s-trash", "maker", "버린 대화", { app: "crm" });
    await sql("INSERT INTO org_session_trash(session_id,owner) VALUES ('s-trash','maker')");
    await talk("s-peer", "peer", "동료의 비공개 대화");
    await talk("s-plain", "peer", "앱을 쓰지 않는 대화");
    for (const [id, who] of [["s-mine", "maker"], ["s-peer", "peer"]]) await sql("INSERT INTO org_session_app(session_id,app_id,member_id) VALUES ($1,'crm',$2)", [id, who]);
    await sql(`INSERT INTO org_cron(id,label,action,enabled) VALUES ('app:crm:weekly','주간 고객 정리','agent_headless',true),('app:crm:off','꺼 둔 예약','agent_headless',false)`);

    const seen = await props("maker");
    assert.deepEqual([seen.can_toggle, seen.can_remove], [true, false], "책임자는 끄고 켤 수 있고, 공개한 앱은 관리자가 지운다");
    assert.deepEqual(group(seen, "sessions").map(i => [i.name, i.settings]).sort(), [["견적 검토", "#/s/s-mine"], ["고객 문의", "#/s/s-app"]],
      "앱이 연 대화도 연결된 대화이고, 번호 대신 이름을 보인다");
    assert.deepEqual(await impact("maker"), { "담당 에이전트 1건": "볼 권한이 없는 항목 1건", "예약 작업 1건": "볼 권한이 없는 항목 1건",
      "열린 대화 3건": "고객 문의, 견적 검토, 볼 권한이 없는 항목 1건" });
    const all = await impact("boss");
    assert.deepEqual([all["담당 에이전트 1건"], all["예약 작업 1건"], all["열린 대화 3건"]], ["영업 담당", "주간 고객 정리", "볼 권한이 없는 항목 3건"]);
    assert.doesNotMatch(JSON.stringify(await props("boss")), /동료의 비공개 대화|견적 검토/, "관리자에게도 남의 대화 이름은 알리지 않는다");
    const outside = await props("peer");
    assert.doesNotMatch(JSON.stringify(outside), /견적 검토|고객 문의|주간 고객 정리|볼 권한이 없는/);
    console.log("ok  끄거나 지울 때 멈추는 담당, 예약, 대화를 종류별로 알리고 볼 수 없는 것은 건수만 알린다");

    assert.equal(await status(call("org_app_set_enabled", { app_id: "crm", enabled: false }, "peer")), 403);
    await call("org_app_set_enabled", { app_id: "crm", enabled: false }, "maker");
    const off = await props("peer");
    assert.deepEqual([off.status, off.enabled, group(off, "skills")[0].allowed], ["disabled", false, false]);
    await call("org_app_set_enabled", { app_id: "crm", enabled: true }, "maker");
    assert.deepEqual([(await props("peer")).status, group(await props("peer"), "skills")[0].allowed], ["active", true]);
    assert.equal((await sql("SELECT count(*)::int AS n FROM org_app_grant WHERE app_id='crm' AND revoked_at IS NULL"))[0].n, 2, "껐다 켜도 동의는 그대로다");
    console.log("ok  책임자가 껐다 켜면 스킬이 함께 멈췄다 돌아오고 동의는 그대로다");

    const basic = await props("peer", { id: "connect" }).catch(() => null);
    assert.equal(basic, null, "설치하지 않은 앱은 찾지 못한다");
    await sql(`INSERT INTO org_app(id,title,manifest,source,status,enabled,visibility) VALUES ('connect','가져오기','{"id":"connect","version":"1.0.0"}','{"kind":"builtin"}','active',true,'all'),
      ('company-brain','컴퍼니 브레인','{"id":"company-brain","version":"1.0.0"}','{"kind":"builtin"}','active',true,'all')`);
    await sql("INSERT INTO org_session_app(session_id,app_id,member_id,detached_at) VALUES ('s-plain','connect','peer',now())");
    const connect = await props("peer", { id: "connect" }), brain = await props("peer", { id: "company-brain" });
    assert.deepEqual(group(connect, "sessions").map(i => i.name), ["동료의 비공개 대화"], "기본 앱은 끄지 않은 내 대화가 모두 쓴다");
    assert.deepEqual(group(brain, "sessions").map(i => i.name).sort(), ["동료의 비공개 대화", "앱을 쓰지 않는 대화"]);
    assert.deepEqual(group(brain, "agents").map(i => [i.name, i.reason]), [["리브", "기본으로 사용합니다."]], "부를 수 있는 담당만 보인다");
    assert.equal(group(brain, "impact").length, 0, "끌 수 없는 필수 앱에는 멈추는 것을 적지 않는다");
    assert.equal((await impact("peer", "connect"))["열린 대화 2건"], "동료의 비공개 대화, 볼 권한이 없는 항목 1건");
    await sql(`INSERT INTO org_collector(key,preset_key,instance_key,label,enabled,sort) VALUES
      ('team','slack','team','제품팀 슬랙',true,1),('docs','notion','docs','회의록 노션',true,2),('old','slack','old','꺼 둔 슬랙',false,3)`);
    await sql(`INSERT INTO org_cron(id,label,action,enabled) VALUES ('collector-1','제품팀 슬랙 수집','connector_sync',true),
      ('push-1','프로젝트 내보내기','connector_push',true),('collector-3','꺼 둔 수집','connector_sync',false)`);
    const stops = await impact("peer", "connect"), known = await impact("boss", "connect");
    assert.equal(stops["켜진 수집기 2건"], "제품팀 슬랙, 회의록 노션", "가져오기를 끄기 전에 멈추는 수집기를 이름으로 알린다");
    assert.equal(stops["예약 작업 2건"], "볼 권한이 없는 항목 2건");
    assert.equal(known["예약 작업 2건"], "제품팀 슬랙 수집, 프로젝트 내보내기", "수집과 내보내기 예약을 함께 센다");
    assert.deepEqual([connect.settings, connect.home, brain.settings, brain.can_remove], [undefined, "#/connect", "#/context/deliver", false]);
    console.log("ok  기본 앱에는 끄지 않은 대화와 기본으로 쓰는 담당을 연결로 보인다");

    for (const who of ["peer", "maker"]) assert.equal(await status(call("org_app_remove", { app_id: "crm" }, who)), 403);
    assert.equal((await props("boss")).can_remove, true);
    assert.equal((await call("org_app_remove", { app_id: "crm" }, "boss")).removed, "crm");
    assert.equal(await status(props("boss")), 404);
    for (const [table, what] of [["org_session_app", "대화 연결"], ["org_app_grant", "동의"], ["org_app_component", "설치한 스킬"]]) {
      assert.equal((await sql(`SELECT count(*)::int AS n FROM ${table} WHERE app_id='crm'`))[0].n, 0, what + "이 남지 않는다");
    }
    assert.equal((await sql("SELECT count(*)::int AS n FROM org_session_state WHERE id IN ('s-mine','s-app','s-peer')"))[0].n, 3, "대화는 남는다");
    console.log("ok  관리자가 지우면 연결, 동의, 스킬이 사라지고 대화는 남는다");

    assert.equal((await install("1.1.0")).created, true);
    const again = await props("peer");
    assert.deepEqual([again.status, again.version, group(again, "permissions").every(i => i.allowed === false)], ["active", "1.1.0", true]);
    assert.deepEqual(group(again, "sessions"), [], "다시 설치해도 예전 연결을 되살리지 않는다");
    console.log("ok  다시 설치하면 새로 동의할 때까지 권한이 없다");
  });
});
