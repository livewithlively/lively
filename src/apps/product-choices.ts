// 앱별 선택은 기존 신원·역할·공개 범위·업무 한도를 넓히지 않는다. 적용 판정은 매 요청 새로 읽는다.
import { itemsPool, type Db } from "../db/client.js";
import { TENANT_DEFAULT_EXPR } from "../db/tenant-column.js";
import { toolCandidates } from "../mcp/mcp-surface.js";
import { productAssetOwner, productToolOwner } from "./provider.js";
import { keptTools } from "./product-access.js";
import { PRODUCT_PACKAGES, productStopped } from "./product-packages.js";
import { optionalAppGate } from "./optional-package-gate.js";

export type ProductChoice = {
  app:string; live:boolean; mode:"limit"|"off"; tools:string[]; assets:string[];
  stamp?:string;
};
const packages=new Set(PRODUCT_PACKAGES.map(a=>a.key));
export function selectProducts(rows:readonly ProductChoice[], disabled:readonly string[]) {
  const off=new Set(disabled);
  const choices=new Map(rows.map(r=>[r.app,r]));
  function allows(owner:string|null, field:"tools"|"assets", name:string) {
    if (!owner || !packages.has(owner)) return true;
    // 웍스에서 끈 앱은 관문과 같은 판정으로 닫는다. 가져오기를 꺼도 연결 관리, 자격 회수, 공용 봇은 남는다.
    if (field==="tools" ? optionalAppGate.needs(name).some(app=>off.has(app)) : off.has(owner)) return false;
    // 사람이 담당에서 뺀 앱은 그 앱의 도구를 모두 닫는다.
    const choice=choices.get(owner);
    return !choice || (choice.live && choice.mode==="limit" && choice[field].includes(name));
  }
  return {
    tool:(name:string)=>allows(productToolOwner(name),"tools",name),
    asset:(kind:string,id:string)=>allows(productAssetOwner(kind,id),"assets",kind+":"+id),
    has:(name:string)=>choices.has(name), explicit:(name:string)=>choices.get(name),
    disabled:(name:string)=>off.has(name),
    selected:rows.filter(r=>r.live && r.mode==="limit" && !off.has(r.app)),
  };
}

// 일반 구성원에게 전달할 때에는 앱의 설치 상태만 본다. 에이전트 모듈이 아직 설치되지 않은
// 웍스에서도 신원 테이블이나 배정 테이블 없이 공통 보호 훅을 받을 수 있어야 한다.
export async function productChoices(agent?:string|null, db:Db=itemsPool) {
  if (!agent) {
    const {rows}=await db.query(`SELECT id,source,enabled,status FROM org_app WHERE tenant_id=${TENANT_DEFAULT_EXPR}
      AND id=ANY($1::text[]) AND source->>'kind'='builtin'`,[[...packages]]);
    return selectProducts([],rows.filter(productStopped).map(r=>String(r.id)));
  }
  const ids=[...packages];
  const {rows}=await db.query(`SELECT a.id,a.source,a.status,a.enabled,g.agent_assignment AS choice,
           a.installed_at=(g.agent_assignment->>'installed')::timestamptz AS same_install
     FROM org_app a
     LEFT JOIN agent d ON d.tenant_id=a.tenant_id AND d.key=$1
     LEFT JOIN org_agent_app_grant g ON d.tenant_id=g.tenant_id AND d.member_id=g.member_id AND g.app_id=a.id
       AND g.revoked_at IS NULL AND g.agent_assignment->>'kind'='product'
       AND g.agent_assignment->>'agent'=d.key AND g.agent_assignment->>'subject'=d.id::text
     WHERE a.tenant_id=${TENANT_DEFAULT_EXPR} AND a.id=ANY($2::text[]) AND a.source->>'kind'='builtin'`,[agent??null,ids]);
  const disabled:string[]=[],choices:ProductChoice[]=[];
  const picked=rows.some(r=>r.choice);
  const writing=new Set(picked ? toolCandidates().filter(t=>t.mutates!==false).map(t=>t.name) : []);
  for (const row of rows) {
    if (productStopped(row)) disabled.push(row.id);
    const c=row.choice;
    if (!c) continue;
    // 앱의 판이 바뀌어도 고른 기능은 이어서 쓴다. 다시 설치한 앱에는 이전 선택을 적용하지 않는다.
    choices.push({app:row.id,live:row.same_install===true,mode:c.mode==="limit"?"limit":"off",
      stamp:c.id,tools:keptTools(c,name=>writing.has(name)),assets:Array.isArray(c.assets)?c.assets:[]});
  }
  return selectProducts(choices,disabled);
}
