// 열린 세션의 설정을 한 판으로 저장한다. 실행기와 맞춘 자격의 판과 편집 충돌을 막는 판은 구분한다.
import { dataStores } from "../db/data-stores.js";
import type { LivelyUser } from "../context.js";
import { itemsPool, withTx } from "../db/client.js";
import type { Tx } from "./store.js";
import { HttpError } from "../http-error.js";
import { logger } from "../log.js";
import { getSessionState, rowToState } from "../sessions/session-state.js";
import { restoreKey, restoreSerial } from "../terminal/restore-line.js";
import { agentAudience, agentViewers, checkOriginalViewers, confirmAgentUndo, historyNumber, historyRefusal } from "./session-agent-handoff.js";
import { getMember } from "../org/store/members.js";
import { appInstallations } from "../org/store/apps.js";
import { supportsSessionCredentials } from "../org/store/tokens.js";
import { toolAllowed } from "../apps/grant.js";
import { bumpSessionContext, confirmSessionAgent, detachSessionAgent, effectiveSessionAgentOf, forgetSessionAgentSection,
  resolveSessionAgent, sessionAgentOf, sessionAgentState, writeSessionAgent } from "../v6/record/session-agent.js";
import { readPreferences, savePreferences } from "./conversation-settings.js";
import { applySessionPatch, splitChoices, type SessionChoices, type SessionPatch, type SessionPreferences } from "./entry-settings.js";
import { listProductsOff, saveProductsOff } from "../apps/session-apps.js";
import { allowedAssets, appState, assertHooksRun, liveAssets, prepared, verifySwitch } from "./session-assets.js";
import { chosenForLaunch, sameSessionAsset, sessionAssetSupport, sessionIsolationReason, supportsSessionIsolation, type AssetSelection } from "./session-asset-plan.js";
import { productAssetOwner } from "../apps/provider.js";
import { boundTools, denied, getStored, matchesInstallation, sharesLogin, workspace, type Stored } from "./session-asset-access.js";

const stale = () => new HttpError(409,"이 대화의 설정이 바뀌었습니다. 다시 불러와 주세요.");
const fileKinds = ["skills","commands","subagents"] as const;
const selectionKey = {skill:"skills",command:"commands",subagent:"subagents",hook:"hooks"} as const;
const sorted = (v?:readonly string[]) => v && JSON.stringify([...new Set(v)].sort());
const withOff = (selection:AssetSelection,off:string[]):SessionChoices => off.length ? {...selection,apps_off:off} : selection;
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
  const [saved,old,agent,off] = await Promise.all([readPreferences(id,state.owner),getStored(id),sessionAgentState(id,state.owner),listProductsOff(id)]);
  if (old && (old.ended || old.memberId !== state.owner || old.appId || old.harness !== state.harness)) throw denied();
  return {state,old,agentKey:agent.usable ? agent.key : null,heldBy:agent.held && !agent.usable ? agent.key : null,view:{
    editable:true,...sessionAssetSupport(state.harness),revision:saved.revision,session_settings:saved.values,session_assets:withOff(old?.selection ?? {},off),
    restart_required:old ? old.applied.restartRequired === true : off.length>0 && await sharesLogin(id),
  }};
}

interface SessionChange {
  session_id:string; revision:string; session_assets?:SessionPatch<SessionChoices>; session_settings?:SessionPatch<SessionPreferences>;
}

/** 활성 세션에서 보낸 요청은 처음 받은 범위만 좁힐 수 있다. 웹에서 사람이 다시 고를 때도 현 권한을 모두 재검사한다. */
export function assertWithinSession(previous:SessionChoices,next:SessionChoices) {
  for (const [key,ids] of Object.entries(previous)) {
    const choice = next[key as keyof SessionChoices];
    // 사람이 끈 기본 앱을 대화 안에서 다시 켜지 못한다.
    if (key === "apps_off") {
      if (ids.some(id => !choice?.includes(id))) throw denied();
      continue;
    }
    if (!choice || choice.some(id => key === "tools" ? !toolAllowed(ids,id) : !ids.includes(id))) throw denied();
  }
}

/** 대화 안에서 새로 여는 대화의 범위. 원래 대화에서 끈 기본 앱은 새 대화에서도 꺼 둔다. */
export async function assertChildScope(user:LivelyUser,next:SessionChoices = {}):Promise<SessionChoices> {
  const credential=user.sessionCredential;
  if (!credential) return next;
  if (credential.workspaceId!==workspace() || credential.purpose!=="mcp" || user.appId || user.appServer || user.entrustedBy || user.run) throw denied();
  const parent=await getStored(credential.sessionId);
  if (parent) {
    if(parent.ended || parent.applied.agentHandoff || parent.memberId!==user.userId || parent.appId) throw denied();
    assertWithinSession(parent.selection,next);
  }
  const off=await listProductsOff(credential.sessionId);
  return off.length ? {...next,apps_off:[...new Set([...next.apps_off ?? [],...off])]} : next;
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
  selection:AssetSelection,off:readonly string[],refresh:boolean,undo=false) {
  if ((old?.ended && !undo) || !await supportsSessionCredentials()) throw denied();
  if (off.length && !refresh && !supportsSessionIsolation(harness)) throw new HttpError(400,sessionIsolationReason);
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
  const available = await allowedAssets({ memberId,agentKey,harness,selection,off });
  await assertHooksRun(available,harness);
  const row:Stored = {
    sessionId:id, memberId, workspaceId:workspace(), runId:old?.runId ?? "session:"+id, revision:old?.revision ?? "0",
    harness, agentKey, appId:null, ended:!!old?.ended, selection, applied:selectSessionAssets(old,available,selection,harness,refresh),
  };
  if (old?.applied.agentHandoff) row.applied.agentHandoff=old.applied.agentHandoff;
  if (old?.ended && old.applied.endOwnerVerified) row.applied.endOwnerVerified=true;
  if (old?.applied.agentBoundary) row.applied.agentBoundary=true;
  row.applied.installations=Object.fromEntries(installed.map(a=>[a.id,a.installation]));
  row.applied.apps=await Promise.all(apps.map(a=>appState(a,user,true,selection,row)));
  if (row.applied.apps.some(a=>a.state !== "connected")) throw denied();
  prepared(row,available,liveAssets(row,available,true));
  // 범위 없이 연 대화의 도구와 훅은 서버가 요청마다 판정하므로 바꾸면 바로 적용된다. 파일, 앱 훅과 꼭 실행할 훅은 다시 열어야 실행기에 닿는다.
  const live=!old || !!old.applied.liveSelection;
  if (live) row.applied.liveSelection=true;
  const reaches=live ? Object.keys(selection).length>0 && (fileKinds.some(k=>selection[k]!==undefined) ||
    row.applied.active.some(a=>a.required || a.source.startsWith("app:"))) : old!.applied.restartRequired || !sameFiles(old,row);
  if (reaches || row.applied.agentHandoff || refresh && old?.agentKey !== agentKey || live && await sharesLogin(id)) row.applied.restartRequired=true;
  row.applied.fileKeys=row.applied.active.filter(a=>a.kind!=="hook" &&
    old?.applied.active.some(b=>sameSessionAsset(a,b)) &&
    (!old.applied.fileKeys || old.applied.fileKeys.includes(a.kind+":"+a.id))).map(a=>a.kind+":"+a.id);
  return row;
}

export async function previewSessionAssets(user:LivelyUser,id:string,harness:string,agent:string|null,
  previous:Stored|null,choices:SessionChoices,open=!!previous) {
  const {selection,off}=splitChoices(user.sessionCredential ? await assertChildScope(user,choices) : choices);
  const row=await reselect(user,id,harness,agent,previous,selection,off,false);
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
  return {included,sources,off,bound:await boundTools(row,user,null,{apps:selection.apps,off}),
    restartRequired:open && !!row.applied.restartRequired};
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
    AND (ended_at IS NOT NULL)=$13 AND selection=$10::jsonb AND applied=$11::jsonb AND agent_key IS NOT DISTINCT FROM $12`,
    [...common,old.selection,old.applied,old.agentKey,old.ended]) :
    await dataStores.agents(db).query(`INSERT INTO org_session_assets(tenant_id,session_id,member_id,run_id,revision,harness,agent_key,selection,applied)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING`,common);
  if (!saved.rowCount) throw stale();
  if (chosenApps) for(const appId of new Set(apps)) {
    const linked=await dataStores.agents(db).query(`INSERT INTO org_session_app(session_id,app_id,member_id)
      SELECT $1,$2,$3 FROM org_app a WHERE a.tenant_id=$4 AND a.id=$2 AND a.enabled AND a.status='active'
       AND (EXISTS (SELECT 1 FROM org_app_grant g WHERE g.tenant_id=a.tenant_id AND g.app_id=a.id AND g.member_id=$3 AND g.revoked_at IS NULL)
         OR (a.org_grant IS NOT NULL AND EXISTS (SELECT 1 FROM org_member m WHERE m.tenant_id=a.tenant_id AND m.id=$3 AND m.kind='human' AND m.state='active')))
      ON CONFLICT(tenant_id,session_id,app_id) DO UPDATE SET detached_at=NULL,member_id=EXCLUDED.member_id,attached_at=clock_timestamp(),
        instruction_receipt=CASE WHEN org_session_app.member_id=EXCLUDED.member_id THEN org_session_app.instruction_receipt END
      RETURNING app_id`,[sessionId,appId,memberId,workspaceId]);
    if(!linked.rowCount) throw denied();
  }
}

async function lockConversation(db:Tx,id:string,undo=false) {
  const state=(await db.query(`SELECT id,owner,harness,superseded_by,exited_at,incognito,read_only,app_id,discovered,kind,
      invites,project_id,project_src,write_vis,restrict_read,claude_session_id,transcript_path
    FROM org_session_state WHERE tenant_id=$1 AND id=$2 FOR UPDATE`,[workspace(),id])).rows[0];
  if (state && (state.superseded_by || (state.exited_at && !undo) || state.incognito || state.read_only || state.app_id ||
    state.discovered || state.harness==="shell" || state.kind && !["human","auxiliary"].includes(state.kind))) throw denied();
  return state;
}

export async function updateSessionSettings(user:LivelyUser,change:SessionChange) {
  if (!change.session_assets && !change.session_settings) throw new HttpError(400,"바꿀 항목을 입력해 주세요.");
  const {session_id:id,session_settings:settings,session_assets:assets}=change;
  const {state,agentKey,heldBy,view,old}=await currentSessionSettings(user,id);
  if (view.revision!==change.revision) throw stale();
  const choices=applySessionPatch<SessionChoices>(view.session_assets,assets);
  if (user.sessionCredential) assertWithinSession(view.session_assets,choices);
  const {selection,off}=splitChoices(choices);
  // 고른 것이 없으면 실행 설정을 저장하지 않는다. 끈 기본 앱은 앱 연결에 남고, 서버가 요청마다 그것을 보고 막는다.
  const plain=!old && !Object.keys(selection).length;
  if (assets && plain) {
    if (!await supportsSessionCredentials()) throw denied();
    if (off.length && !supportsSessionIsolation(state.harness)) throw new HttpError(400,sessionIsolationReason);
  }
  const row=assets && !plain ? await reselect(user,id,state.harness,agentKey,old,selection,off,false) : old;
  if (assets && row && heldBy) row.applied.heldBy=heldBy; // 쉬는 담당의 대화에서 설정을 고쳐도 다른 담당에게 넘어가지 않는다
  const saved=await withTx(async db=>{
    const owned=await lockConversation(db,id);
    if (owned?.owner!==state.owner || owned.harness!==state.harness) throw denied();
    const prior=await readPreferences(id,state.owner,db);
    if(prior.revision!==change.revision) throw stale();
    if(assets && row) await storeSelection(db,old,row,assets.apps!==undefined);
    if(assets?.apps_off!==undefined) await saveProductsOff(db,id,state.owner,off);
    return savePreferences(db,id,state.owner,prior.revision,applySessionPatch(prior.values,settings));
  });
  forgetSessionAgentSection(id,state.owner);
  if (assets?.apps!==undefined) {
    const {syncSessionAppFolders}=await import("../apps/session-app-folders.js");
    await syncSessionAppFolders(id);
  }
  return {editable:true,...sessionAssetSupport(state.harness),revision:saved.revision,session_settings:saved.values,session_assets:withOff(selection,off),
    restart_required:row ? !!row.applied.restartRequired : off.length>0 && await sharesLogin(id)};
}

/** 사람이 화면에서 직접 보낸 요청인가. 대화 안의 AI와 실행, 앱, 제한한 자격은 보관한 대화의 담당을 바꾸지 않는다. */
const inPerson=(user:LivelyUser) => !(user.sessionCredential || user.run || user.appId || user.appServer || user.entrustedBy ||
  user.toolCeiling!=null || user.oauthClientId || user.tokenSource==="surface");

/** 기본 담당을 따르는 대화를 연 사람이 다시 열 때, 그사이 바뀐 기본 담당에게 문답을 넘길 준비를 한다. 실행이 꺼진 것을 확인한 뒤에만 부른다.
 * 바뀌지 않았거나 지금 넘길 수 없으면 null이고 대화는 지금까지의 담당이 계속 맡는다. 돌려준 함수는 문답을 옮기지 못했을 때 준비를 되돌린다. */
export async function followDefaultAgent(user:LivelyUser,id:string):Promise<(()=>Promise<boolean>) | null> {
  if (!inPerson(user)) return null;
  const member=user.userId;
  const [old,initial,now,choice]=await Promise.all([getStored(id),getSessionState(id),sessionAgentState(id,member),resolveSessionAgent(null,member)]);
  const harness=old?.harness ?? initial?.harness ?? "";
  if (!now.held || !choice.usable || choice.key===now.key || !supportsSessionIsolation(harness) ||
      old && (old.appId || old.memberId!==member || old.applied.agentHandoff) || !initial || !await historyNumber(initial)) return null;
  try {
    const row=await reselect(user,id,harness,choice.key,old,{...old?.selection},await listProductsOff(id),true,true);
    // 꺼진 하네스가 끝 보고를 남기지 못한 요청은 먼저 닫는다. 컴퓨터의 답을 기다리는 동안 잠금을 쥐지 않는다.
    await (await import("./execution-watch.js")).settleTurns(id,member);
    const ready=await withTx(async db=>{
      const state=await lockConversation(db,id,true);
      if (state?.owner!==member || state.harness!==harness || !await confirmSessionAgent(db,member,choice)) return false;
      const {lockAgentChange}=await import("./session-ledger.js");
      if (!await lockAgentChange(db,id,member,true)) return false;
      row.applied.agentHandoff={from:now.key,followedDefault:true,audience:agentAudience(rowToState(state)),viewers:agentViewers(rowToState(state))};
      await storeSelection(db,old,row,false);
      return true;
    });
    if (!ready) return null;
    forgetSessionAgentSection(id,member);
    const mine=[workspace(),id,member,row.applied.agentHandoff];
    return async()=>{
      const undone=old ? await dataStores.agents(itemsPool).query(`UPDATE org_session_assets SET agent_key=$5,selection=$6,applied=$7
        WHERE tenant_id=$1 AND session_id=$2 AND member_id=$3 AND applied->'agentHandoff'=$4::jsonb`,
        [...mine,old.agentKey,old.selection,old.applied])
        : await dataStores.agents(itemsPool).query(`DELETE FROM org_session_assets
        WHERE tenant_id=$1 AND session_id=$2 AND member_id=$3 AND applied->'agentHandoff'=$4::jsonb`,mine);
      forgetSessionAgentSection(id,member);
      return !!undone.rowCount;
    };
  } catch(error) {
    // 담당을 넘기지 못한 것이 대화를 다시 여는 일을 막지 않는다. 거래는 되돌려졌고 지금까지의 담당이 잇는다.
    if (!(error instanceof HttpError)) logger.warn({err:error,id},"바뀐 기본 담당에게 대화를 넘기지 못했습니다.");
    return null;
  }
}

/** 담당을 바꾸는 동안에도 화면 편집과 같은 순서로 대화와 설정을 잠근다.
 * 실행 세션만 남은 예전 대화에는 다른 사람의 실행 권한을 만들거나 바꾸지 않는다. */
export function changeSessionAgent(user:LivelyUser,id:string,fixed:string|null) {
  return restoreSerial.run(restoreKey(id),()=>changeAssignment(user,id,fixed));
}

/** guest는 초대받은 사람이 부른 것이다. 본인 배정이 있으면 그것만 떼고, 대화의 담당은 그대로다. */
interface AssignmentChange { changed:boolean; bumped:boolean; archived:boolean; restart_required:boolean; handoff_pending:boolean; guest?:true }

async function changeAssignment(user:LivelyUser,id:string,fixed:string|null):Promise<AssignmentChange> {
  const member=user.userId;
  const unchanged:AssignmentChange={changed:false,bumped:false,archived:false,restart_required:false,handoff_pending:false};
  const priorFixed=await sessionAgentOf(id,member);
  if (!fixed && !priorFixed) {
    const s=await getSessionState(id);
    return s && s.owner!==member ? {...unchanged,guest:true} : unchanged;
  }
  const [old,choice,initial]=await Promise.all([getStored(id),resolveSessionAgent(fixed,member),getSessionState(id)]);
  // 한 대화의 담당은 대화를 연 사람이 정한다. 초대받은 사람은 예전에 붙여 둔 본인 배정만 떼고, 대화의 실행 설정과 인계 상태는 그대로 둔다.
  if (initial && initial.owner!==member) {
    if (fixed) throw new HttpError(403,"담당은 이 대화를 연 사람만 정할 수 있습니다. 바꾸려면 대화를 연 사람에게 요청해 주세요.",{body:{code:"not_session_owner"}});
    return {...unchanged,changed:await detachSessionAgent(id,member),guest:true};
  }
  const assigned=choice.usable ? choice.key : null;
  const pending=old?.applied.agentHandoff;
  // 보관한 뒤 재개에 실패해도 대화를 연 본인이 원래 배정으로 돌아갈 수 있다. 보관·종료 상태는 바꾸지 않는다.
  const undo=!!pending && pending.from===assigned && (assigned!==null || choice.key===null);
  if (fixed && !choice.usable || old?.appId || old && old.memberId!==member ||
      (old?.ended || initial?.exited_at) && (!undo || !initial || !inPerson(user))) throw denied();
  if (undo && initial) await checkOriginalViewers(initial,pending);
  // 대화 설정이 도입되기 전에 열린 세션도 복원할 파일이 있으면 담당이 바뀌었음을 저장한다.
  const previous=old ? old.agentKey : priorFixed ?? (initial ? await effectiveSessionAgentOf(id,member) : null);
  // 문답을 다른 하네스에 옮긴 직후에는 원래 실행 설정이 보관 중이다. 담당만 되돌리고
  // 새 하네스의 설정과 필수 훅은 보통의 재개 절차에서 다시 판정한다.
  const switched=undo && pending.prepared && old && initial && old.harness!==initial.harness;
  const row=initial && previous!==assigned
    ? await reselect(user,id,switched ? old.harness : initial.harness,assigned,old,{...old?.selection},await listProductsOff(id),true,undo) : null;
  // 끝났다는 보고 없이 실행 중으로 남은 요청은 하네스가 쉬는 것을 확인해 먼저 닫는다. 컴퓨터의 답을 기다리는 동안 잠금을 쥐지 않는다.
  if (row) await (await import("./execution-watch.js")).settleTurns(id,member);
  const result=await withTx(async db=>{
    const state=await lockConversation(db,id,undo && !user.sessionCredential);
    if (!!state?.exited_at!==!!initial?.exited_at || state?.owner!==initial?.owner || state?.harness!==initial?.harness ||
        old && (state?.owner!==old.memberId || (!switched && state.harness!==old.harness))) throw denied();
    const actor=await db.query(`SELECT 1 FROM org_member WHERE tenant_id=$1 AND id=$2 AND state='active' AND kind='human' FOR SHARE`,
      [workspace(),member]);
    if (!actor.rowCount) throw denied();
    if (!await confirmSessionAgent(db,member,choice)) throw stale();
    if (row) {
      const {lockAgentChange}=await import("./session-ledger.js");
      if (!await lockAgentChange(db,id,member)) throw new HttpError(409,"보내는 중이거나 진행 중인 요청이 있습니다. 답변을 마친 뒤 담당을 바꿔 주세요.",{body:{code:"agent_busy"}});
      if (undo) {
        if (initial && agentAudience(rowToState(state))!==agentAudience(initial)) throw stale();
        // 문답을 이미 옮겼다면 그 사본만 잇는다. 예전 실행 기록이나 다른 대화가 후보로 섞이면 안 된다.
        if (pending.prepared) {
          await confirmAgentUndo(db,id,member,pending);
          if (switched) await verifySwitch(db,old,state.harness);
          row.applied.agentBoundary=true;
        }
        delete row.applied.agentHandoff;
      } else {
        // 다시 열 때 반드시 막힐 변경은 대화를 닫기 전에 알린다. 붙인 담당을 떼는 것도 같다. 담당 기능이 꺼져 있으면 되돌릴 수도 없다.
        if (!supportsSessionIsolation(row.harness)) throw historyRefusal("이 실행 도구에서는 문답만 이어갈 수 없습니다. 새 세션에서 담당을 골라 주세요.");
        if (!pending && !await historyNumber(rowToState(state),db)) throw historyRefusal(
          "이 대화에서 말을 주고받았는지 확인할 수 없어 담당을 바꾸지 못했습니다. 말을 한 번 주고받은 뒤 바꾸거나 새 세션에서 담당을 골라 주세요.");
        row.applied.agentHandoff=pending ?? {from:previous,audience:agentAudience(rowToState(state)),viewers:agentViewers(rowToState(state)),
          ...(!priorFixed ? {followedDefault:true} : {})};
      }
    }
    if (!await writeSessionAgent(db,id,member,fixed)) return unchanged;
    const live=await getStored(id,db);
    if (live?.ended!==old?.ended || live?.appId || live?.memberId!==old?.memberId || live?.agentKey!==old?.agentKey) throw stale();
    if (row) await storeSelection(db,old,row,false);
    if (row || (!old && state?.owner===member)) {
      const prior=await readPreferences(id,member,db);
      await savePreferences(db,id,member,prior.revision,prior.values,true);
    }
    const bumped=await bumpSessionContext(id,member,db);
    const applied=(row ?? live)?.applied;
    return {changed:true,bumped,archived:!!(state?.exited_at || live?.ended),restart_required:!!applied?.restartRequired,handoff_pending:!!applied?.agentHandoff};
  });
  if (result.changed) forgetSessionAgentSection(id,member);
  return result;
}
