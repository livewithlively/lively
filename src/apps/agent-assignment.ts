// 에이전트에게 직접 허용한 설치 앱. 업무를 호출하는 방향(app_signal)과 별개다.
// 업무용 배정은 구판에서도 개인 동의로 쓰일 수 없도록 전용 표에 저장한다.
import { dataStores } from "../db/data-stores.js";
import { createHash, randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { itemsPool, withTx } from "../db/client.js";
import { TENANT_DEFAULT_EXPR } from "../db/tenant-column.js";
import { HttpError } from "../http-error.js";
import { DANGEROUS_SCOPES } from "../auth/scopes.js";
import { getMember } from "../org/store/members.js";
import { effectiveScopes, memberGrants, permits } from "../auth/permissions.js";
import { appInstallations, type OrgApp } from "../org/store/apps.js";
import { appToolRelease, appMcpToolsOf, type AppMcpToolDecl } from "./app-mcp-decl.js";
import { appMcpExecutor } from "./app-mcp-executors.js";
import { parseAppManifest } from "./manifest.js";
import { resolveGrant } from "./grant.js";
import { isBuiltinSource } from "./store-ddl.js";
import { productAssetIds,productToolOwner } from "./provider.js";
import { PRODUCT_PACKAGES } from "./product-packages.js";
import { logAppPermission } from "../org/store/app-permission-log.js";

type Agent = { id:number|string; key:string; member_id:string|null; stage:string };
type Approval = { id:string; agent:string; release:string; kind?:"product"; mode?:"off"|"limit"; tools?:string[]; assets?:string[]; reason?:string };
type Stored = { app_id:string; approved:Approval|null; revoked:boolean };
export type AssignmentGrant = {app_id:string; scopes:string[]; tools:string[]; assignment:Approval};
type Edit = ProductAccessEdit & { revision:string; app:string; release:string; allow:boolean; reason:string };
export type AssignedTool = { name:string; title:string; write:boolean };
export type AssignedApp = { id:string; title:string; approval:string; release:string; tools:AssignedTool[] };

const active = (a:Agent) => ["learning","probation","working"].includes(a.stage);
const conflict = () => new HttpError(409,"에이전트 또는 앱이 바뀌었습니다. 현재 권한을 다시 확인해 주세요.");
const hash = (v:unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0,24);

const ready = (a:OrgApp) => a.enabled && a.status==="active" && a.visibility==="all" &&
  !a.draft_by && !!a.content_hash && !isBuiltinSource(a.source);
const tool = (d:AppMcpToolDecl):AssignedTool => ({name:d.name,title:d.title??d.name,write:d.level!=="L0"});
const toolsFor = (a:OrgApp) => appMcpToolsOf(a.manifest).filter(d=>!!appMcpExecutor(d.run.kind)).map(tool);

async function subject(key:string,db?:PoolClient):Promise<Agent> {
  const result = await (db??itemsPool).query<Agent>(`SELECT id,key,member_id,stage FROM agent WHERE key=$1 AND tenant_id=${TENANT_DEFAULT_EXPR}`+(db?" FOR NO KEY UPDATE":""),[key]);
  const agent=result.rows[0];
  if (!agent) throw new HttpError(404,"담당 에이전트를 찾을 수 없습니다.");
  return agent;
}
async function memberOf(a:Agent) {
  const m=a.member_id ? await getMember(a.member_id) : null;
  return m?.kind==="agent" && m.state==="active" && active(a) ? m : null;
}
async function approvals(member:string,db?:PoolClient) {
  if (!member) return [];
  const result = await (db??itemsPool).query<Stored>(`SELECT app_id, g.agent_assignment AS approved,
    revoked_at IS NOT NULL AS revoked FROM org_agent_app_grant g WHERE member_id=$1 AND tenant_id=${TENANT_DEFAULT_EXPR} ORDER BY app_id`
    +(db?" FOR UPDATE":""),[member]);
  return result.rows;
}
const revisionOf = (a:Agent, rows:Stored[]) => hash([a.id,a.stage,a.member_id,rows]);

// 구판과 신판의 공존 구간에는 표가 아직 없을 수 있다. 그때는 아무것도 허용하지 않는다.
// 현재 담당, 설치 판, 원본 해시와 설치 시각이 모두 같아야 한다.
export async function activeAssignments(member:string) {
  const empty:AssignmentGrant[]=[];
  if(!member) return empty;
  try {
    const {rows}=await itemsPool.query<AssignmentGrant>(`
      SELECT g.app_id,g.scopes,g.tools,g.agent_assignment AS assignment
        FROM org_agent_app_grant g
        JOIN org_app a ON a.tenant_id=g.tenant_id AND a.id=g.app_id
        JOIN agent d ON d.tenant_id=g.tenant_id AND d.member_id=g.member_id AND d.stage IN ('learning','probation','working')
         AND d.key=g.agent_assignment->>'agent' AND d.id::text=g.agent_assignment->>'subject'
       WHERE g.member_id=$1 AND g.tenant_id=${TENANT_DEFAULT_EXPR} AND g.revoked_at IS NULL
         AND g.agent_assignment->>'kind' IS DISTINCT FROM 'product'
         AND a.status='active' AND a.enabled AND a.visibility='all' AND a.draft_by IS NULL
         AND a.content_hash=g.agent_assignment->>'hash'
         AND a.current_version_no IS NOT DISTINCT FROM (g.agent_assignment->>'version')::integer
         AND a.installed_at=(g.agent_assignment->>'installed')::timestamptz
       ORDER BY g.app_id`,[member]);
    if (!rows.length) return empty;
    // 관리형은 현재 웍스의 행만, 자체 설치는 현재 행이 없을 때 공용 신원도 검사한다.
    const m=await getMember(member);
    return m?.kind==="agent" && m.state==="active" ? rows : empty;
  } catch(e) {
    if((e as {code?:string}).code==="42P01" && String(e).includes("org_agent_app_grant")) return empty;
    throw e;
  }
}


function permissions(a:OrgApp,scopes:string[]) {
  const grant=resolveGrant(parseAppManifest(a.manifest));
  if (grant.scopes.some(x=>DANGEROUS_SCOPES.has(x as never) || !scopes.includes(x))) return null;
  return grant;
}

export type ProductAccessEdit = {tools?:string[]; assets?:string[]; inherit?:boolean};
const productOf=(a:OrgApp)=>isBuiltinSource(a.source)&&PRODUCT_PACKAGES.some(p=>p.key===a.id);
const eligibleProduct=(a:OrgApp)=>productOf(a) && a.status==="active" && a.enabled && a.visibility==="all" && !a.draft_by;
async function productMenu(member:Awaited<ReturnType<typeof memberOf>>) {
  const [{ toolCandidates, gatedOffToolNames },{ grantableTools },{ listBuiltinOverrides },{ ALWAYS_TOOLS }] = await Promise.all([
    import("../mcp/mcp-surface.js"),import("../v6/record/ceiling.js"),import("../org/store/tools.js"),import("../v6/record/access-spec.js")]);
  const [can,hidden,overrides]=await Promise.all([grantableTools(),gatedOffToolNames(),listBuiltinOverrides()]);
  const as=member ? {grants:memberGrants(member),scopes:effectiveScopes(member)}:null;
  // 실제로 실행에 배정할 수 있는 도구만 제시한다. 관리·동의·실행 제어 자체는 이 화면에서 바꿀 수 없다.
  const menu=toolCandidates().filter(t=>can.has(t.name) && !ALWAYS_TOOLS.includes(t.name) &&
    !hidden.has(t.name) && (overrides.get(t.name)??t.defaultExposed) && as && permits(as,t.scope??null,t.need??null));
  return (app:string)=>{
    const tools=menu.filter(t=>productToolOwner(t.name)===app).map(t=>({name:t.name,title:t.title||t.name,write:t.mutates!==false}));
    const assets=productAssetIds(app).map(key=>{
      const [kind,id]=key.split(":");
      return {kind,id,title:id};
    });
    return {tools,assets};
  };
}

export async function agentAppsForAdmin(key:string) {
  const a=await subject(key);
  const [member,stored,installed]=await Promise.all([memberOf(a),approvals(a.member_id??""),appInstallations()]);
  const live=new Map(stored.filter(x=>!x.revoked).map(x=>[x.app_id,x]));
  const granted=new Map((member ? await activeAssignments(member.id):[]).map(g=>[g.app_id,g.assignment]));
  const apps=installed.flatMap(item=>{
    if(productOf(item)) return [];
    const given=live.get(item.id);
    const prior=given?.approved?.agent===key;
    const tools=ready(item)?toolsFor(item):[];
    const requested=member && tools.length ? permissions(item,effectiveScopes(member)):null;
    if (!prior && (!requested || given)) return [];
    const version=appToolRelease(item,false);
    const allowed=!!requested && !!prior && given?.approved?.release===version &&
      granted.get(item.id)?.id===given?.approved?.id;
    // 변경되거나 내려간 판의 배정은 거둘 수 있다. 비공개가 된 앱의 제목과 내용은 드러내지 않는다.
    return [{id:item.id,title:ready(item)?item.title:item.id,release:version,allowed,stale:!!prior && !allowed,
      available:!!requested,tools,permissions:requested??{scopes:[],tools:[]}}];
  });
  const menu=await productMenu(member);
  const products=installed.filter(item=>productOf(item) && item.visibility==="all").map(item=>{
    const {tools,assets}=menu(item.id);
    const setting=live.get(item.id)?.approved;
    const choice=setting?.agent===key && setting.kind==="product" ? setting : null;
    const release=appToolRelease(item,false), available=!!member && eligibleProduct(item);
    const stale=!!choice && choice.mode!=="off" && choice.release!==release;
    const disabled=!available || choice?.mode==="off" || stale;
    const reason=stale ? "앱이 바뀌었습니다. 사용할 판과 기능을 다시 확인해 주세요." :
      !available ? "설치 상태와 담당 에이전트를 확인해 주세요." : choice?.reason;
    return {id:item.id,title:item.title,release,builtin:true,inherited:!choice,allowed:!disabled,available,stale,
      permissions:{scopes:[],tools:[]},tools,assets,disabled,reason,
      selected_tools:choice?.tools ?? tools.map(t=>t.name),selected_assets:choice?.assets ?? assets.map(t=>t.kind+":"+t.id)};
  });
  return {agent:key,revision:revisionOf(a,stored),editable:!!member || apps.some(x=>x.stale),apps:[...products,...apps]};
}

function checkedNames(requested:string[]|undefined,available:string[]) {
  const given=requested??available, known=new Set(available);
  if(given.some(n=>!known.has(n)) || new Set(given).size!==given.length)
    throw new HttpError(400,"이 앱에 속하고 담당에게 허용된 기능만 선택해 주세요.");
  return given;
}

// 설정 화면에서 확인한 개별 판만 허용한다. 동시에 눌러도 먼저 적용한 기록을 덮지 않는다.
export async function setAgentApp(key:string,i:Edit,by:string) {
  return withTx(async db=>{
    const a=await subject(key,db);
    const member=a.member_id;
    if (!member) throw conflict();
    const rows=await approvals(member,db);
    if (revisionOf(a,rows)!==i.revision) throw conflict();
    const previous=rows.find(x=>x.app_id===i.app && !x.revoked);
    if (previous && previous.approved?.agent!==key) throw conflict();
    const [item]=await appInstallations([i.app],{client:db,lock:true});
    if (!item || appToolRelease(item,false)!==i.release) throw conflict();
    const change={actor:by,member,subject:"agent" as const,agent:key,source:"web",version:item.version,reason:i.reason};
    const product=productOf(item);
    if (!product && (i.inherit || i.tools || i.assets)) throw new HttpError(400,"이 앱은 설치한 판 단위로 허용합니다.");
    if (i.inherit || (!i.allow && !product)) {
      if(!previous) return {changed:false};
      await dataStores.agents(db).query(`UPDATE org_agent_app_grant SET revoked_at=clock_timestamp(),
        agent_assignment=agent_assignment||jsonb_build_object('revokedBy',$3::text,'revokedReason',$4::text)
        WHERE app_id=$1 AND member_id=$2 AND revoked_at IS NULL`,[item.id,member,by,i.reason]);
      await logAppPermission(db,item.id,{...change,action:product?"inherit":"revoke"});
      return {changed:true};
    }
    const m=await memberOf(a);
    if(!m) throw conflict();
    let choice:Pick<Approval,"kind"|"mode"|"tools"|"assets">={};
    let grant:{tools:string[];scopes:string[]} | null;
    if (product) {
      if (i.allow && !eligibleProduct(item)) throw conflict();
      const offered=(await productMenu(m))(item.id);
      choice={kind:"product",mode:i.allow?"limit":"off",
        tools:i.allow?checkedNames(i.tools,offered.tools.map(t=>t.name)):[],
        assets:i.allow?checkedNames(i.assets,offered.assets.map(t=>t.kind+":"+t.id)):[]};
      // 제품 기능의 선택은 앱 토큰의 권한, 도구, 조직 동의 어느 것도 추가하지 않는다.
      grant={scopes:[],tools:[]};
    } else {
      if(!ready(item) || !toolsFor(item).length) throw conflict();
      grant=permissions(item,effectiveScopes(m));
      if(!grant) throw new HttpError(403,"이 앱이 요청하는 권한을 담당 에이전트가 가지고 있지 않습니다.");
    }
    const assignment={id:randomUUID(),agent:key,subject:String(a.id),release:i.release,reason:i.reason,hash:item.content_hash,version:item.current_version_no,...choice};
    await dataStores.agents(db).query(`INSERT INTO org_agent_app_grant(app_id,member_id,granted_by,scopes,tools,agent_assignment)
      SELECT id,$2,$3,$4::jsonb,$5::jsonb,$6::jsonb||jsonb_build_object('installed',installed_at) FROM org_app WHERE id=$1
      ON CONFLICT (tenant_id,app_id,member_id) DO UPDATE SET granted_at=clock_timestamp(),revoked_at=NULL,
        granted_by=EXCLUDED.granted_by,scopes=EXCLUDED.scopes,tools=EXCLUDED.tools,agent_assignment=EXCLUDED.agent_assignment`,
      [item.id,member,by,JSON.stringify(grant.scopes),JSON.stringify(grant.tools),JSON.stringify(assignment)]);
    await logAppPermission(db,item.id,{...change,action:!i.allow?"revoke":product?"limit":"grant"});
    return {changed:true};
  });
}

// 배정 판과 동의 번호를 둘 다 고정한다. 허용 → 회수 → 재허용을 중간에 놓쳐도 과거 실행은 이어지지 않는다.
export async function assignedApps(member:string,key:string):Promise<AssignedApp[]> {
  if (!member) return [];
  const grants=(await activeAssignments(member)).filter(g=>g.assignment.agent===key);
  if (!grants.length) return [];
  const [m,apps]=await Promise.all([getMember(member),appInstallations(grants.map(g=>g.app_id))]);
  if (!m || m.kind!=="agent" || m.state!=="active" ||
      !permits({grants:memberGrants(m),scopes:effectiveScopes(m)},"memory",{perm:"content",level:"write"})) return [];
  return apps.flatMap(a=>{
    const stamp=grants.find(g=>g.app_id===a.id)?.assignment;
    if(!stamp || !ready(a) || stamp.release!==appToolRelease(a,false) || !permissions(a,effectiveScopes(m))) return [];
    const tools=toolsFor(a);
    return tools.length ? [{id:a.id,title:a.title,release:stamp.release,approval:stamp.id,tools}] : [];
  });
}
