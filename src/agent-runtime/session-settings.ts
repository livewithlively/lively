// 열린 세션의 설정을 한 판으로 저장한다. 실행기와 맞춘 자격의 판과 편집 충돌을 막는 판은 구분한다.
import { dataStores } from "../db/data-stores.js";
import type { LivelyUser } from "../context.js";
import { withTx } from "../db/client.js";
import type { Tx } from "./store.js";
import { HttpError } from "../http-error.js";
import { getSessionState } from "../sessions/session-state.js";
import { getMember } from "../org/store/members.js";
import { appInstallations } from "../org/store/apps.js";
import { supportsSessionCredentials } from "../org/store/tokens.js";
import { toolAllowed } from "../apps/grant.js";
import { bumpSessionContext, confirmSessionAgent, effectiveSessionAgentOf, forgetSessionAgentSection,
  resolveSessionAgent, sessionAgentOf, writeSessionAgent } from "../v6/record/session-agent.js";
import { readPreferences, savePreferences } from "./conversation-settings.js";
import { applySessionPatch, type SessionPatch, type SessionPreferences } from "./entry-settings.js";
import { allowedAssets, appState, liveAssets, prepared } from "./session-assets.js";
import { chosenForLaunch, sameSessionAsset, sessionAssetSupport, type AssetSelection } from "./session-asset-plan.js";
import { productAssetOwner } from "../apps/provider.js";
import { boundTools, denied, getStored, matchesInstallation, workspace, type Stored } from "./session-asset-access.js";

const stale = () => new HttpError(409,"이 대화의 설정이 바뀌었습니다. 다시 불러와 주세요.");
const fileKinds = ["skills","commands","subagents"] as const;
const selectionKey = {skill:"skills",command:"commands",subagent:"subagents",hook:"hooks"} as const;
const sorted = (v?:readonly string[]) => v && JSON.stringify([...new Set(v)].sort());
const sameFiles = (a:Stored | null,b:Stored) => fileKinds.every(k => sorted(a?.selection[k]) === sorted(b.selection[k]))
  && !(a?.applied.active ?? []).some(x => x.kind !== "hook" && !b.applied.active.some(y => sameSessionAsset(x,y)))
  && !b.applied.active.some(x => x.kind !== "hook" && !a?.applied.active.some(y => sameSessionAsset(x,y)));

export async function currentSessionSettings(user:LivelyUser,id:string) {
  const credential = user.sessionCredential;
  if (!user.userId || user.entrustedBy || user.run || user.appId || user.appServer || user.toolCeiling != null ||
    credential && (credential.workspaceId !== workspace() || credential.sessionId !== id || credential.purpose !== "mcp")) throw denied();
  const [state,member] = await Promise.all([getSessionState(id),getMember(user.userId)]);
  if (state?.owner !== user.userId || member?.state !== "active" || state.app_id || state.incognito || state.read_only ||
    state.superseded_by || state.exited_at || state.discovered || state.harness === "shell" || state.kind && !["human","auxiliary"].includes(state.kind)) throw denied();
  const [saved,old,agentKey] = await Promise.all([readPreferences(id,state.owner),getStored(id),effectiveSessionAgentOf(id,state.owner)]);
  if (old && (old.ended || old.memberId !== state.owner || old.appId || old.harness !== state.harness)) throw denied();
  return {state,old,agentKey,view:{
    editable:true,...sessionAssetSupport(state.harness),revision:saved.revision,session_settings:saved.values,session_assets:old?.selection ?? {},
    restart_required:old?.applied.restartRequired === true,
  }};
}

interface SessionChange {
  session_id:string; revision:string; session_assets?:SessionPatch<AssetSelection>; session_settings?:SessionPatch<SessionPreferences>;
}

/** 활성 세션에서 보낸 요청은 처음 받은 범위만 좁힐 수 있다. 웹에서 사람이 다시 고를 때도 현 권한을 모두 재검사한다. */
export function assertWithinSession(previous:AssetSelection,next:AssetSelection) {
  for (const [key,ids] of Object.entries(previous)) {
    const choice = next[key as keyof AssetSelection];
    if (!choice || choice.some(id => key === "tools" ? !toolAllowed(ids,id) : !ids.includes(id))) throw denied();
  }
}

export async function assertChildScope(user:LivelyUser,next:AssetSelection = {}) {
  const credential=user.sessionCredential;
  if (!credential) return;
  if (credential.workspaceId!==workspace() || credential.purpose!=="mcp" || user.appId || user.appServer || user.entrustedBy || user.run) throw denied();
  const parent=await getStored(credential.sessionId);
  if(!parent) return;
  if(parent.ended || parent.memberId!==user.userId || parent.appId) throw denied();
  assertWithinSession(parent.selection,next);
}

export function selectSessionAssets(old:Stored | null,available:Awaited<ReturnType<typeof allowedAssets>>,selection:AssetSelection,harness:string,refresh:boolean) {
  // 담당을 바꾸면서 같은 이름의 다른 원본을 자동 배정하지 않는다.
  if (old && refresh) for (const key of ["hooks",...fileKinds] as const) {
    const matches = available.catalog.filter(a=>selectionKey[a.kind]===key &&
      (a.required || old.applied.active.some(b=>sameSessionAsset(a,b))));
    if (old.selection[key]) selection[key]=matches.map(a=>a.source+"/"+a.id);
  }
  try {
    return chosenForLaunch({catalog:available.catalog,selection,harness});
  } catch(error) {
    if(error instanceof HttpError) throw error;
    throw new HttpError(400,error instanceof Error ? error.message : "현재 담당과 실행 도구에서 사용할 수 있는 항목을 골라 주세요.");
  }
}

async function reselect(user:LivelyUser,id:string,harness:string,agentKey:string|null,old:Stored|null,
  selection:AssetSelection,refresh:boolean) {
  if (old?.ended || !await supportsSessionCredentials()) throw denied();
  const memberId=user.userId;
  if (selection.tools?.length && !refresh) {
    const {sessionToolNames}=await import("../capabilities/operation-catalog.js");
    const allowed=new Set(await sessionToolNames(user,false,selection.apps));
    if (selection.tools.some(name=>!allowed.has(name))) throw denied();
  }
  const apps = [...new Set(selection.apps ?? [])];
  const installed = await appInstallations(apps);
  if (installed.length !== apps.length) throw denied();
  if (old && installed.some(app=>old.selection.apps?.includes(app.id) && !matchesInstallation(old,app))) throw denied();
  const available = await allowedAssets({ memberId,agentKey,harness,selection });
  const row:Stored = {
    sessionId:id, memberId, workspaceId:workspace(), runId:old?.runId ?? "session:"+id, revision:old?.revision ?? "0",
    harness, agentKey, appId:null, ended:false, selection, applied:selectSessionAssets(old,available,selection,harness,refresh),
  };
  row.applied.installations=Object.fromEntries(installed.map(a=>[a.id,a.installation]));
  row.applied.apps=await Promise.all(apps.map(a=>appState(a,user,true,selection,row)));
  if (row.applied.apps.some(a=>a.state !== "connected")) throw denied();
  prepared(row,available,liveAssets(row,available,true));
  if (!old || old.applied.liveSelection) { row.applied.liveSelection=true; row.applied.restartRequired=true; }
  if (old?.applied.restartRequired || !sameFiles(old,row) || refresh && old?.agentKey !== agentKey) row.applied.restartRequired=true;
  row.applied.fileKeys=row.applied.active.filter(a=>a.kind!=="hook" &&
    old?.applied.active.some(b=>sameSessionAsset(a,b)) &&
    (!old.applied.fileKeys || old.applied.fileKeys.includes(a.kind+":"+a.id))).map(a=>a.kind+":"+a.id);
  return row;
}

export async function previewSessionAssets(user:LivelyUser,id:string,harness:string,agent:string|null,
  previous:Stored|null,selection:AssetSelection) {
  if(user.sessionCredential) await assertChildScope(user,selection);
  const row=await reselect(user,id,harness,agent,previous,selection,false);
  const included:AssetSelection={};
  for(const key of ["skills","subagents","commands","hooks"] as const){
    const ids=row.applied.active.filter(a=>selectionKey[a.kind]===key).map(a=>a.id);
    if(ids.length || selection[key]) included[key]=ids;
  }
  if(selection.apps) included.apps=row.applied.apps?.filter(a=>a.state==="connected").map(a=>a.id) ?? [];
  const sources=row.applied.active.map(({kind,id,source,required})=>({
    kind,id,required:!!required,
    app:source.startsWith("app:") ? source.slice(4) : source==="workspace" ? productAssetOwner(kind,id) ?? undefined : undefined,
  }));
  return {included,sources,bound:await boundTools(row,user,null,selection.apps),
    restartRequired:!!previous && !!row.applied.restartRequired};
}

async function storeSelection(db:Tx,old:Stored|null,row:Stored,chosenApps:boolean) {
  const {workspaceId,sessionId,memberId,runId,revision,harness,agentKey,selection,applied}=row;
  const apps=selection.apps ?? [];
  if (apps.length) {
    const current=await appInstallations(apps,{client:db,lock:true});
    if(current.length!==new Set(apps).size || current.some(a=>!a.enabled || a.status!=="active" || !matchesInstallation(row,a))) throw denied();
    // 앱을 고른 시점과 대화 설정 저장 사이에 개인 동의를 취소했을 수 있다.
    const grants=await db.query(`SELECT app_id FROM org_app_grant WHERE tenant_id=$1 AND member_id=$2
      AND app_id=ANY($3::text[]) AND revoked_at IS NULL FOR SHARE`,[workspaceId,memberId,apps]);
    const active=new Set(grants.rows.map(g=>g.app_id));
    if (current.some(app=>!app.org_grant && !active.has(app.id))) throw denied();
  }
  const common=[workspaceId,sessionId,memberId,runId,revision,harness,agentKey,selection,applied];
  const saved=old ? await dataStores.agents(db).query(`UPDATE org_session_assets SET agent_key=$7,selection=$8,applied=$9
    WHERE tenant_id=$1 AND session_id=$2 AND member_id=$3 AND run_id=$4 AND revision=$5 AND harness=$6
    AND ended_at IS NULL AND selection=$10::jsonb AND applied=$11::jsonb AND agent_key IS NOT DISTINCT FROM $12`,
    [...common,old.selection,old.applied,old.agentKey]) :
    await dataStores.agents(db).query(`INSERT INTO org_session_assets(tenant_id,session_id,member_id,run_id,revision,harness,agent_key,selection,applied)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING`,common);
  if (!saved.rowCount) throw stale();
  if (chosenApps) for(const appId of new Set(apps)) {
    const linked=await dataStores.agents(db).query(`INSERT INTO org_session_app(session_id,app_id,member_id)
      SELECT $1,$2,$3 FROM org_app a WHERE a.tenant_id=$4 AND a.id=$2 AND a.enabled AND a.status='active'
       AND (EXISTS (SELECT 1 FROM org_app_grant g WHERE g.tenant_id=a.tenant_id AND g.app_id=a.id AND g.member_id=$3 AND g.revoked_at IS NULL)
         OR (a.org_grant IS NOT NULL AND EXISTS (SELECT 1 FROM org_member m WHERE m.tenant_id=a.tenant_id AND m.id=$3 AND m.kind='human' AND m.state='active')))
      ON CONFLICT(tenant_id,session_id,app_id) DO UPDATE SET detached_at=NULL,member_id=EXCLUDED.member_id,attached_at=clock_timestamp()
      WHERE org_session_app.member_id=EXCLUDED.member_id RETURNING app_id`,[sessionId,appId,memberId,workspaceId]);
    if(!linked.rowCount) throw denied();
  }
}

async function lockConversation(db:Tx,id:string) {
  const state=(await db.query(`SELECT owner,harness,superseded_by,exited_at,incognito,read_only,app_id,discovered,kind
    FROM org_session_state WHERE tenant_id=$1 AND id=$2 FOR UPDATE`,[workspace(),id])).rows[0];
  if (state && (state.superseded_by || state.exited_at || state.incognito || state.read_only || state.app_id ||
    state.discovered || state.harness==="shell" || state.kind && !["human","auxiliary"].includes(state.kind))) throw denied();
  return state;
}

export async function updateSessionSettings(user:LivelyUser,change:SessionChange) {
  if (!change.session_assets && !change.session_settings) throw new HttpError(400,"바꿀 항목을 입력해 주세요.");
  const {session_id:id,session_settings:settings,session_assets:assets}=change;
  const {state,agentKey,view,old}=await currentSessionSettings(user,id);
  if (view.revision!==change.revision) throw stale();
  const selection=applySessionPatch<AssetSelection>(view.session_assets,assets);
  if (user.sessionCredential) assertWithinSession(view.session_assets,selection);
  const row=assets ? await reselect(user,id,state.harness,agentKey,old,selection,false) : old;
  const saved=await withTx(async db=>{
    const owned=await lockConversation(db,id);
    if (owned?.owner!==state.owner || owned.harness!==state.harness) throw denied();
    const prior=await readPreferences(id,state.owner,db);
    if(prior.revision!==change.revision) throw stale();
    if(assets && row) await storeSelection(db,old,row,assets.apps!==undefined);
    return savePreferences(db,id,state.owner,prior.revision,applySessionPatch(prior.values,settings));
  });
  forgetSessionAgentSection(id,state.owner);
  if (assets?.apps!==undefined) {
    const {syncSessionAppFolders}=await import("../apps/session-app-folders.js");
    await syncSessionAppFolders(id);
  }
  return {editable:true,...sessionAssetSupport(state.harness),revision:saved.revision,session_settings:saved.values,session_assets:selection,restart_required:!!row?.applied.restartRequired};
}

/** 담당을 바꾸는 동안에도 화면 편집과 같은 순서로 대화와 설정을 잠근다.
 * 실행 세션만 남은 예전 대화에는 다른 사람의 실행 권한을 만들거나 바꾸지 않는다. */
export async function changeSessionAgent(user:LivelyUser,id:string,fixed:string|null) {
  const member=user.userId;
  const unchanged={changed:false,bumped:false,restart_required:false};
  if (!fixed && !await sessionAgentOf(id,member)) return unchanged;
  const [old,choice]=await Promise.all([getStored(id),resolveSessionAgent(fixed,member)]);
  if (fixed && !choice.usable || old?.ended || old?.appId) throw denied();
  const assigned=choice.usable ? choice.key : null;
  const owned=old?.memberId===member;
  const row=owned && old.agentKey!==assigned
    ? await reselect(user,id,old.harness,assigned,old,{...old.selection},true) : null;
  const result=await withTx(async db=>{
    const state=await lockConversation(db,id);
    if (old && (state?.owner!==old.memberId || state.harness!==old.harness)) throw denied();
    const actor=await db.query(`SELECT 1 FROM org_member WHERE tenant_id=$1 AND id=$2 AND state='active' AND kind='human' FOR SHARE`,
      [workspace(),member]);
    if (!actor.rowCount) throw denied();
    if (!await confirmSessionAgent(db,member,choice)) throw stale();
    if (!await writeSessionAgent(db,id,member,fixed)) return unchanged;
    const live=await getStored(id,db);
    if (live?.ended || live?.appId || live?.memberId!==old?.memberId || live?.agentKey!==old?.agentKey) throw stale();
    if (row) await storeSelection(db,old,row,false);
    if (row || (!old && state?.owner===member)) {
      const prior=await readPreferences(id,member,db);
      await savePreferences(db,id,member,prior.revision,prior.values,true);
    }
    const bumped=await bumpSessionContext(id,member,db);
    return {changed:true,bumped,restart_required:owned && !!(row??live)?.applied.restartRequired};
  });
  if (result.changed) forgetSessionAgentSection(id,member);
  return result;
}
