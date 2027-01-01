// 형식만 갖춘 모의 계정·가짜 이벤트를 신뢰하지 않는다. 실제 요청과 같은 로그인 및 저장된
// 담당 관계를 사용하고 접수·자격 발급·세션/업무 저장·전송 전에 결과를 돌려준다.
import type { LivelyUser } from "../context.js";
import type { Simulation } from "../capabilities/run-settings.js";
import type { CapabilityCtx } from "../capabilities/types.js";
import { operationRestrictions } from "./permission-preview.js";
import { HttpError } from "../http-error.js";
import { productToolOwner } from "../apps/provider.js";
import { readDefaultAgent } from "../v6/record/default-agent.js";
import { assignedSettings } from "../v6/record/guidance-memory.js";
import { composeAgentContext, extraBudget, sessionAgentState, sessionAgentWhyNot } from "../v6/record/session-agent.js";
import { conversationPlan } from "./admission.js";
import { conversationGuide } from "./conversation-settings.js";
import { AGENT_TEXT_HOOK, hookTextRoom, readsHookText, sessionIsolationReason, supportsSessionIsolation } from "./session-asset-plan.js";
import { requestMessage, conversationRuntime, applySessionPatch, splitChoices, type SessionChoices, type SessionPreferences } from "./entry-settings.js";
import { PRODUCT_PACKAGES } from "../apps/product-keys.js";
import { listProductsOff } from "../apps/session-apps.js";
import type { Guide, Purpose } from "./guidance.js";
import { currentWorkspaceId } from "./ports.js";
import { currentSessionSettings, previewSessionAssets } from "./session-settings.js";
import { evaluateSettings, withhold } from "./settings-evaluation.js";
import { effectiveSettings } from "./settings.js";
import { conversationRevision } from "./settings-report.js";

export function unavailable(message:string) {
  return {text:"",parts:[],excluded:[],decision:{ok:false,message,tools:[],
    settings:evaluateSettings(effectiveSettings({})).map(row=>({...row,status:"blocked",reason:message}))}};
}

function selectedTools(catalog:Awaited<ReturnType<typeof import("../capabilities/operation-catalog.js").sessionToolCatalog>>,
  assets:Awaited<ReturnType<typeof previewSessionAssets>>) {
  const tool_sources=catalog.flatMap(({name,app})=>{
    const permit=assets.bound.check(name,app);
    return permit.allowed ? [{name,app:app ?? productToolOwner(name) ?? undefined,source:permit.source,reason:permit.reason}] : [];
  }).sort((a,b)=>a.name<b.name ? -1 : a.name>b.name ? 1 : 0);
  const tools=tool_sources.map(t=>t.name);
  return {tools,tool_sources};
}

const offNote=(off:readonly string[]) => off.length
  ? ["이 대화에서 끈 앱: "+PRODUCT_PACKAGES.filter(p=>off.includes(p.key)).map(p=>p.label).join(", ")] : [];

async function previewScheduled(user:LivelyUser,guide:Guide,input:Simulation,id:string) {
  if(!input.prompt?.trim() || Object.keys(input).some(k=>k!=="session_id" && k!=="prompt"))
    return unavailable("예약문을 전달할 대화와 요청문만 지정해 주세요.");
  const {scheduledSeat,scheduledOpening}=await import("./dispatched-turn.js");
  const {getMember}=await import("../org/store/members.js");
  const seat=await scheduledSeat(id);
  if(seat.owner!==user.userId || user.sessionCredential && user.sessionCredential.sessionId!==id ||
    (await getMember(user.userId))?.state!=="active") throw new HttpError(403,"본인 대화에 전달할 일정만 확인할 수 있습니다.");
  const {plan,current,guidance,carried}=await scheduledOpening(seat,"preview",guide);
  const session=current?.selection ?? {};
  const {sessionToolCatalog}=await import("../capabilities/operation-catalog.js");
  const [catalog,assets]=await Promise.all([
    sessionToolCatalog(user,false,session.apps),
    previewSessionAssets(user,id,seat.harness,plan.agentKey,current,{...session,apps_off:await listProductsOff(id)}),
  ]);
  const {tools,tool_sources}=selectedTools(catalog,assets);
  return {parts:guidance.parts,excluded:guidance.excluded,text:[guidance.text,input.prompt].filter(Boolean).join("\n\n"),
    decision:{ok:true,tools,tool_sources,asset_sources:assets.sources,identity:plan.identity.kind,
      agent:plan.agentKey ?? undefined,source:plan.source,revision:conversationRevision(plan.settings),guide_revision:guidance.revision,
      settings:evaluateSettings(plan.settings,{...assets.included,tools,prompt:input.prompt,...await assignedSettings(plan.agentKey)},
        carried ? withhold("separate","대화의 첫 요청 때 한 번 전달하고 예약문에는 넣지 않습니다.") : {}),
      recipient:seat.invites?.length ? "대화를 공유한 구성원" : "본인 대화",
      cost:"대화에 연결된 AI 계정의 사용량을 따릅니다.",duplicate:null,restart_required:assets.restartRequired,
      limitations:["예약 시점에 대화 주인의 권한으로 전달합니다. 실제 전달문 맨 앞에는 새로 발급한 예약 요청 번호가 붙습니다.",...offNote(assets.off),
        ...(carried ? ["담당의 역할과 기억은 이 대화의 첫 요청 때 한 번 전달하므로 예약문에는 넣지 않습니다."] : [])],
    }};
}

async function previewConversation(user:LivelyUser,guide:Guide,simulation:Simulation,callerReadOnly=false) {
  const {session_id:id,agent_key:key,session_assets:choices,session_settings:saved,request_settings:once,prompt}=simulation;
  const previous=id ? await currentSessionSettings(user,id) : null;
  const harness=simulation.harness ?? previous?.state.harness ?? "claude";
  const assignment=previous ? await sessionAgentState(previous.state.id,user.userId) : null;
  const followsDefault=!key && (assignment?.followsDefault ?? true);
  const agent=key ?? assignment?.key ?? (await readDefaultAgent())?.key ?? null;
  if(agent) {
    const why=await sessionAgentWhyNot(agent,user.userId);
    if(why) return unavailable(why);
  }
  const sessionId=id ?? "preview", chosen=applySessionPatch<SessionChoices>(previous?.view.session_assets ?? {},choices);
  const {selection:session}=splitChoices(chosen);
  const preferences=applySessionPatch<SessionPreferences>(previous?.view.session_settings ?? {},saved);
  const state=previous?.state;
  const readOnly=callerReadOnly || !!state?.read_only || !!simulation.read_only;
  if(readOnly && saved) return unavailable("읽기 전용 대화에는 작업 메모와 답변 방식을 저장할 수 없습니다.");
  const flags:Record<string,unknown>={...(state?.harness===harness ? state.flags : {}),
    ...(simulation.model ? {"--model":simulation.model} : {}), ...(simulation.effort ? {"--effort":simulation.effort} : {})};
  const model=String(flags["--model"] ?? ""),effort=String(flags["--effort"] ?? "");
  if (model || effort) {
    const {HARNESSES}=await import("../terminal/catalog.js");
    const target=HARNESSES.find(h=>h.key===harness);
    if (!target) return unavailable("지원하는 실행 도구를 선택해 주세요.");
    const {sessionModelMenu}=await import("../terminal/session-model-menu.js");
    const menu=model ? await sessionModelMenu(target,state?.node_id ?? "",user.userId,model).catch(()=>null) : null;
    const {checkModel,settleModel}=await import("../terminal/launch-model.js");
    try {
      const asked=checkModel(target,{model,effort},menu,!!state && !simulation.model && !simulation.effort);
      const resolved=settleModel(target,asked,null,menu);
      flags["--model"]=resolved.model;
      flags["--effort"]=resolved.effort;
    } catch(error) {
      if (error instanceof HttpError && error.status===400) return unavailable(error.message);
      throw error;
    }
  }
  const runtime=conversationRuntime({flags,readOnly,rootKey:state?.root_key ?? undefined,subpath:state?.subpath ?? undefined,
    projectId:state?.project_id,invites:state?.invites,autoApprove:state?.auto_approve});
  const {sessionToolCatalog}=await import("../capabilities/operation-catalog.js");
  const catalog=await sessionToolCatalog(user,readOnly,session.apps);
  const available=catalog.map(c=>c.name);
  const source=state ? (await (await import("./session-ledger.js")).sessionEntry(state)).source : "web";
  const decision=conversationPlan({
    workspaceId:currentWorkspaceId(),member:user.userId,sessionId,source,
    agentKey:agent,harness,node:state?.node_id ?? null,guide,revision:guide.revision,runtime,
    preferences,session,request:once,prompt,defaultAgent:followsDefault ? agent : null,ceilings:{tools:{allowed:available}},
  });
  if(!decision.ok) return unavailable(decision.field==="tools" ? "허용된 도구를 선택해 주세요."
    : "대화와 이번 요청의 설정을 확인해 주세요.");
  const {plan}=decision;
  const assets=await previewSessionAssets(user,sessionId,harness,agent,previous?.old ?? null,chosen,!!previous)
    .catch(error=>{
      if(error instanceof HttpError && [400,403,409].includes(error.status)) return error;
      throw error;
    });
  if(assets instanceof HttpError) return unavailable(assets.status===403 ? "이 대화에서 해당 항목을 사용할 수 없습니다." : assets.message);
  const {tools,tool_sources}=selectedTools(catalog,assets);
  const selected=assets.included.skills ? new Set(assets.included.skills) : null;
  // 훅의 글을 버리는 하네스에는 안내문과 담당의 글이 가지 않는다.
  const reads=readsHookText(harness),delivers=reads && assets.sources.some(a=>a.kind==="hook" && a.id===AGENT_TEXT_HOOK);
  const room=hookTextRoom(harness),stored={revision:previous?.view.revision ?? "0",values:preferences};
  const spare=room-conversationGuide(guide,"conversation",stored).text.length-2;
  // 프로젝트의 대화에서는 규칙과 태스크도 같은 글에 실린다. 실제 전달과 같은 계산으로 그 자리를 남긴다.
  const inProject=id && agent && reads ? await (await import("../terminal/session-project-routes.js")).sessionRoleRoom(user,id,spare) : null;
  const role=agent && reads ? await composeAgentContext(agent,user.userId,selected,{budget:extraBudget(room),most:inProject ?? spare}) : "";
  const opening=conversationGuide(guide,"conversation",stored,role);
  const input=prompt ? requestMessage(prompt,once) : "";
  const text=[reads ? opening.text : "",input].filter(Boolean).join("\n\n");
  return {parts:reads ? opening.parts : [],excluded:opening.excluded,text,
    decision:{ok:true,tools,tool_sources,asset_sources:assets.sources,identity:plan.identity.kind,agent:agent ?? undefined,source:plan.source,
      revision:conversationRevision(plan.settings),guide_revision:opening.revision,
      settings:evaluateSettings(plan.settings,{...assets.included,tools,...await assignedSettings(agent)},delivers ? {} : withhold("absent",
        reads ? "안내문을 전달하는 훅이 이 대화에 없어 전달하지 않습니다." : "이 실행 도구는 대화에 보내는 안내문을 읽지 못합니다.",
        ["workspaceGuide","purposeGuides","role","workingStyle","notes",...(once?.response ? [] : ["response" as const])])),
      recipient:state?.invites?.length ? "대화를 공유한 구성원" : "본인 대화",
      cost:"대화에 연결된 AI 계정의 사용량을 따릅니다.",duplicate:null,restart_required:assets.restartRequired,
      limitations:[...offNote(assets.off),...(supportsSessionIsolation(harness) ? [] : [sessionIsolationReason]),
        ...(!reads ? ["이 실행 도구는 대화에 보내는 안내문과 담당의 역할을 읽지 못합니다. 라이블리를 설치할 때 만든 안내 파일만 읽습니다."]
          : delivers ? []
          : ["안내문을 전달하는 훅이 이 대화에 없어 위 안내문과 담당의 역할은 전달되지 않습니다."]),
        ...(inProject !== null ? ["프로젝트의 규칙과 맡은 태스크도 이 글 뒤에 함께 전달합니다."] : []),
        "사람마다 다르게 보이는 고정 기억은 대화 상대를 확인한 뒤 실행할 때만 전달합니다."],
    }};
}

// 저장된 예약은 예약 시점의 실행 주체로, 앱 사건은 실제 등록된 호출 규칙으로 평가한다.
// 직접 시작하는 작업은 해당 쓰기 권한으로, 슬랙·사건의 원본은 내역·규칙을 보는 권한으로 검사한다.
function operations(purpose: Purpose, input: Simulation): string[] {
  switch (purpose) {
    case "slack": return ["session_runs"];
    case "collect": return ["collect_claude_run"];
    case "delegate": return ["delegate_run"];
    // 독립 업무의 최종 지시에는 저장한 업무 본문이 포함된다. 대화로 예약문만 보낼 때는 읽지 않는다.
    case "schedule": return input.cron_id ? ["cron_list"] : input.session_id ? [] : ["agent_duties"];
    case "manual": return input.duty ? ["agent_run_now", "agent_duties"] : ["agent_run_now"];
    case "app": case "event": return ["agent_trigger_preview", "agent_duties"];
    case "conversation":
      if (!input.session_id) return ["session_create"];
      return [
        ...(input.session_assets || input.session_settings ? ["session_assets_set"] : []),
        ...(input.agent_key ? ["session_agent_attach"] : []),
      ];
    default: return [];
  }
}

export async function previewLaunch(user:LivelyUser,guide:Guide,purpose:Purpose,input:Simulation,ctx?:CapabilityCtx) {
  if(user.entrustedBy || user.run || user.appId || user.appServer || user.toolCeiling!=null) {
    throw new HttpError(403,"본인의 권한으로만 실행을 미리 확인할 수 있습니다.");
  }
  const restriction = operationRestrictions(user,ctx);
  for (const name of operations(purpose,input)) {
    const issue = await restriction(name);
    if (issue) {
      if (purpose === "delegate") throw new HttpError(403,issue);
      return unavailable(issue);
    }
  }
  if (purpose === "slack" || purpose === "collect") {
    if (purpose === "slack" && input.slack && Object.keys(input).every(k => k === "slack" || k === "prompt")) {
      const { previewSlack } = await import("./slack-preview.js");
      return previewSlack(user, guide, input.slack.run_id, input.prompt);
    }
    if (purpose === "collect" && input.collect && Object.keys(input).length === 1) {
      const { previewCollect } = await import("./collect-preview.js");
      return previewCollect(user, guide, input.collect);
    }
    return unavailable(purpose === "slack"
      ? "본인이 슬랙에서 요청한 실행 번호와 시험할 메시지만 입력해 주세요."
      : "수집 방식과 앱을 확인해 주세요. 수집 지시는 서버에서 정합니다.");
  }
  if (input.slack || input.collect) return unavailable("선택한 실행 목적에 맞는 설정만 보내 주세요.");
  if(purpose==="delegate") {
    const {previewDelegate}=await import("./delegate-preview.js");
    return previewDelegate(user,guide,input,ctx);
  }
  if(input.delegate) return unavailable("위탁 설정은 작업을 위탁할 때만 사용할 수 있습니다.");
  if(input.cron_id) {
    if(purpose!=="schedule" || Object.keys(input).length!==1) return unavailable("예약은 번호만 지정해 주세요. 지시와 담당, 실행 설정은 저장된 예약에서 읽습니다.");
    const {previewJob}=await import("./delegate-preview.js");
    return previewJob(user,guide,input.cron_id,ctx);
  }
  if(input.sample || input.trigger) {
    if(!input.sample || !input.trigger || (purpose!=="event" && purpose!=="app"))
      return unavailable("등록한 사건 또는 앱 요청의 호출 이름과 시험할 항목을 함께 입력해 주세요.");
    const {previewWork}=await import("./work-preview.js");
    return previewWork(user,guide,purpose,input);
  }
  if(purpose==="conversation" && !input.duty && !input.event_id) return previewConversation(user,guide,input,ctx?.readOnly);
  if(purpose==="schedule" && input.session_id) return previewScheduled(user,guide,input,input.session_id);
  if(purpose==="manual" || purpose==="schedule") {
    const {previewWork}=await import("./work-preview.js");
    return previewWork(user,guide,purpose,input,ctx);
  }
  return unavailable("호출한 앱과 자리, 사건의 출처가 확인된 요청에서만 이 실행을 검사할 수 있습니다.");
}
