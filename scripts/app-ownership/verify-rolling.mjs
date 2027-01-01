// 같은 시험 웍스에서 구판으로 읽는 동안 신판을 준비하고, 구판 재기동과 신판 복귀도 확인한다.
// node scripts/app-ownership/verify-rolling.mjs <이전 판 루트>
import assert from "node:assert/strict";
import { realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { productRoot, withProductGateway } from "../../src/apps/product-test-gateway.mjs";
import { localTestDatabase } from "./test-database.mjs";

assert.ok(process.argv[2], "이전 게이트웨이 빌드가 필요합니다.");
const previous = await realpath(process.argv[2]);
assert.notEqual(previous, await realpath(productRoot));
for (const release of [previous, productRoot]) await stat(join(release,"dist/index.js"));
// 로컬 시험 관리 DB만 허용한다. 실제로는 withProductGateway가 별도로 만든 빈 DB만 사용한다.
localTestDatabase(process.env.ITEMS_DATABASE_URL);
const member = "rolling-owner";
const session = "box-rolling-owner-aacc0011";
const measurements = new Map();

async function seed({home, dsn, client}) {
  const old = name => import(pathToFileURL(join(previous, "dist", name + ".js")).href);
  Object.assign(process.env, {
    ITEMS_DATABASE_URL: dsn, LIVELY_WORKSPACE_REGISTRY: "off", LIVELY_NO_SCHEDULER: "1",
    LIVELY_APPS_DIR: join(home,"apps"), TERMINAL_ROOT_APPS: join(home,"apps"),
    TERMINAL_ROOT_SHARED: join(home, "shared"), TERMINAL_ROOT_PERSONAL: join(home, "personal"),
  });
  const { itemsPool, installTenantResolver } = await old("db/client");
  try {
    const { SINGLE_TENANT_ID } = await old("db/tenant-column");
    installTenantResolver(() => SINGLE_TENANT_ID);
    const { upsertMember } = await old("org/store/members");
    const { mintToken } = await old("org/store/tokens");
    const { ensureDefaultAgent } = await old("v6/record/default-agent");
    const scopes = ["items","context","memory","admin","runtime"];
    await upsertMember({ id:member, display_name:"전환 확인", state:"active",
      identities:[{system:"lvly_account", external_id:member}], scopes }, "pgt");
    await ensureDefaultAgent({sponsor:member});
    // 구판의 공개 조회 결과를 비어 있는 배열과 구분한다. 실행기 없이 읽기만 하는 합성 규칙이다.
    await client.query(`INSERT INTO agent_work_trigger(agent_key,key,spec,revision,app_install,updated_by)
      VALUES('liv','rolling-rule',$1,7,'fixture',$2)`,[JSON.stringify({
        app:"rolling-fixture",kind:"event",name:"checked",duty:"inspect",enabled:true,delay_seconds:120,
      }),member]);
    const {token} = await mintToken({ userId:member, memberId:member, scopes,
      followMemberScopes:true, label:"device-cli", expiresInSec:600 }, "pgt");
    await client.query(`
      WITH accepted AS (
        INSERT INTO session_run(session_id,owner,agent_key,source,revision,event_key,current_event,audience,state,ended_at)
          VALUES ($1,$2,'liv','web','v1','sample','sample',$2,'done',now())
          RETURNING id,session_id,current_event
      )
      INSERT INTO session_run_segment(run_id,session_id,n,harness,reason,events,ended_at)
        SELECT id,session_id,1,'claude','start',ARRAY[current_event],now() FROM accepted`,[session,member]);
    return {authorization:"Bearer "+token,"x-lively-client":"web-ui"};
  } finally { await itemsPool.end(); }
}

await withProductGateway(async fixture => {
  const {base,alongside} = fixture;
  const headers = await seed(fixture);
  async function inspect(address, phase) {
    async function read(path) {
      const response = await fetch(address + "/api/ui/" + path, {headers,signal:AbortSignal.timeout(15000)});
      assert.equal(response.status,200,phase+" "+path+" 응답 "+response.status);
      return response.json();
    }
    const [rules,history] = await Promise.all([read("record/agents/liv/triggers"),read("session-runs")]);
    assert.equal(rules.agent,"liv",phase);
    const linked = rules.triggers.filter(t=>t.key==="rolling-rule");
    assert.equal(linked.length,1,phase+" 규칙");
    assert.equal(linked[0].revision,7,phase+" 규칙 판");
    assert.equal(linked[0].spec?.enabled,true,phase+" 활성화");
    assert.equal(linked[0].archived,false,phase+" 보관");
    assert.equal(linked[0].locked,false,phase+" 중지 여부");
    const runs = history.runs.filter(r=>r.session===session);
    assert.equal(runs.length,1,phase+" 접수");
    assert.equal(runs[0].state,"done",phase+" 결과");
    assert.equal(runs[0].segments.length,1,phase+" 구간");
    measurements.set(phase,(measurements.get(phase)??0)+1);
  }
  await inspect(base,"구판");
  async function during(address,phase,perform) {
    let polling=true;
    const reader=(async()=>{
      do { await inspect(address,phase); await delay(200); } while (polling);
    })();
    // 한쪽이 실패하면 두 자식 프로세스를 모두 정리하고 원래 오류를 보고한다.
    const [attempt,check] = await Promise.allSettled([perform().finally(()=>{polling=false;}),reader]);
    for (const item of [attempt,check]) if (item.status==="rejected") throw item.reason;
    assert.ok(measurements.get(phase)>1,phase+" 표본이 부족합니다.");
  }
  await during(base,"신판 준비 중 구판",()=>alongside({root:productRoot},async next=>{
    await inspect(next,"신판 준비 완료");
    await inspect(base,"구판 동시 조회");
  }));
  await alongside({root:productRoot,skipSchema:true},async next=>{
    await inspect(next,"스키마 준비 뒤 신판");
    await during(next,"구판 재기동 중 신판",()=>alongside({root:previous},async fallback=>{
      await inspect(fallback,"복귀한 구판");
      await inspect(next,"신판 동시 조회");
    }));
  });
  await alongside({root:productRoot},next=>inspect(next,"재전환한 신판"));
  await inspect(base,"첫 구판 최종");
},{root:previous});

console.table(Object.fromEntries(measurements));
console.log("호출 규칙·실행 내역 검사",2*[...measurements.values()].reduce((a,b)=>a+b,0),"건");
