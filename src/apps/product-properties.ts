import { itemsPool } from "../db/client.js";
import { productAssetIds,productAssetOwner } from "./provider.js";
import { addProperty, type AppDetail, type Property } from "./property-model.js";
import type { ProductPackage } from "./product-packages.js";
import { effectiveVisible } from "../org/asset-visibility.js";
import { rulesFor,ruleKey } from "../org/store/harness-rules.js";
import { productChoices } from "./product-choices.js";
import type { LivelyUser } from "../context.js";
import type { SessionAsset,Exclusion } from "../agent-runtime/session-asset-plan.js";
import { supportsSessionAsset } from "../agent-runtime/session-asset-plan.js";
import { conversationRow,boundTools } from "../agent-runtime/session-asset-access.js";
import { listProductsOff } from "./session-apps.js";
import type { sessionAssetsFor } from "../agent-runtime/session-assets.js";

type Actual=NonNullable<Awaited<ReturnType<typeof sessionAssetsFor>>>;
const names:Record<string,string>={hook:"hooks",skill:"skills",subagent:"subagents",command:"commands"};
const reasons:Record<Exclusion["reason"],string>={
  unapproved:"이 판에 동의하지 않았습니다.",unsupported:"이 하네스에서 지원하지 않습니다.",
  not_selected:"이 대화에서 선택하지 않았습니다.",paired_hook:"함께 필요한 훅을 사용할 수 없습니다.",
  changed:"시작한 뒤에 등록한 판이 달라졌습니다.",disconnected:"시작한 뒤에 연결이나 권한이 달라졌습니다.",
};
type Row={kind:SessionAsset["kind"];id:string;label:string;event:string|null;enabled:boolean;content_hash:string;version:number;
  target_members:string[]|null;harness:string;pref:boolean|null};

export async function productSession(info:AppDetail,user:LivelyUser,session?:Actual|null) {
  if(!session || session.ended || user.run || user.appId || !info.session_id) return null;
  const row=await conversationRow(info.session_id,user.userId);
  if (!row || row.memberId!==user.userId || row.ended || row.runId!==session.runId ||
      row.revision!==session.revision) return null;
  const [tools,off]=await Promise.all([boundTools(row,user,row.appId),listProductsOff(row.sessionId)]);
  return {row,tools,off:new Set(off)};
}

// 목록에는 공개된 이름과 판만 싣고, 실제 내용과 해시는 이 자리에서만 대조한다.
export async function describeProductAssets(info:AppDetail,product:ProductPackage,user:LivelyUser,
  current:Awaited<ReturnType<typeof productSession>>,session?:Actual|null) {
  const ids=productAssetIds(product.key).map(key=>key.slice(key.indexOf(":")+1));
  if (!ids.length) return;
  const [rules,choices,rows]=await Promise.all([
    rulesFor({member:user.userId},["hook","skill","subagent","command"]),productChoices(current?.row.agentKey),
    itemsPool.query<Row>(`WITH offered AS (
       SELECT id,label,'hook'::text AS kind,event,enabled,target_members,version,content_hash,harness,'org_hook'::text AS target
       FROM org_hook WHERE id=ANY($1::text[]) AND agent_key IS NULL AND app_id IS NULL
       UNION ALL
       SELECT id,label,kind,NULL::text,enabled,target_members,version,content_hash,harness,'harness_asset'
       FROM org_harness_asset WHERE id=ANY($1::text[]) AND agent_key IS NULL
     ) SELECT a.*,p.state AS pref FROM offered a
       LEFT JOIN org_asset_pref p ON p.target_kind=a.target AND p.ref_id=a.id AND p.member_id=$2
     ORDER BY a.kind,a.id`,[ids,user.userId]),
  ]);
  for(const r of rows.rows) {
    if (productAssetOwner(r.kind,r.id)!==product.key) continue;
    const rule=rules.get(ruleKey(r.kind,r.id))??null;
    const workspace=(product.install==="required" || info.status==="active") && r.enabled && !choices.disabled(product.key);
    const permitted=effectiveVisible({enabled:workspace,targetMembers:r.target_members,memberId:user.userId,
      override:typeof r.pref==="boolean"?r.pref:null,rule});
    const assigned=current?.row.agentKey ? choices.asset(r.kind,r.id) : null;
    const allowed=permitted && assigned!==false;
    const match=(a:SessionAsset)=>a.kind===r.kind && a.id===r.id && a.source==="workspace";
    const active=session?.active.find(match),excluded=session?.excluded.find(match);
    const version=String(r.version)+":"+(r.content_hash??"");
    const item:Property={name:r.label||r.id,source:product.label,version:String(r.version),provided:true,workspace,allowed,
      assigned,settings:info.settings,selected:null,applied:null};
    if (!workspace) item.reason="웍스에서 꺼져 있습니다.";
    else if (!permitted) item.reason="이 구성원에게 배정되지 않았습니다.";
    else if (assigned===false) item.reason="담당 에이전트 설정에서 제외했습니다.";
    if (info.session_id) {
      if (session?.ended) Object.assign(item,{applied:false,reason:"대화가 끝났습니다."});
      else if (!current) item.reason??="이 대화에서 적용한 판을 확인하지 못했습니다.";
      else if (!allowed) item.applied=false;
      else if (current.off.has(product.key)) {
        // 훅은 바로 멈춘다. 대화마다 따로 고르지 않은 스킬 파일은 실행 도구의 공용 폴더에 남아 있을 수 있다.
        const key=names[r.kind] as "hooks"|"skills"|"subagents"|"commands";
        Object.assign(item,{selected:false,applied:r.kind==="hook"||current.row.selection[key] ? false : null,reason:"이 대화에서 앱을 껐습니다."});
      }
      else if (active) {
        item.selected=true;
        item.applied=active.version===version;
        if(!item.applied) { item.restart_required=true;item.reason=reasons.changed; }
      } else if (excluded) {
        item.selected=excluded.reason!=="not_selected";
        item.applied=false;item.reason=reasons[excluded.reason];
        item.restart_required=excluded.reason==="changed"||excluded.reason==="disconnected";
      } else {
        const key=r.kind==="hook"?"hooks":r.kind==="skill"?"skills":r.kind==="subagent"?"subagents":"commands";
        const selected=current.row.selection[key];
        item.selected=selected?.includes(r.id)??null;
        const supports=supportsSessionAsset({kind:r.kind,id:r.id,harness:r.harness,source:"workspace",version,event:r.event??undefined},current.row.harness);
        if (!supports || item.selected===false) {
          item.applied=false;item.reason=supports ? reasons.not_selected : reasons.unsupported;
        } else item.reason="이 대화에서 해당 판을 받았는지 확인되지 않았습니다.";
      }
    }
    addProperty(info.groups,names[r.kind],item);
  }
}
