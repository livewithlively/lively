// 사람이 검사할 수 있는 것은 자신이 관리하는 같은 담당의 업무뿐이다. 예약의
// 작성자·비용 부담 주체와 원사건 번호는 현재 저장된 일정에서 확인한다.
import { randomUUID } from "node:crypto";
import type { LivelyUser } from "../context.js";
import type { Simulation } from "../capabilities/run-settings.js";
import type { CapabilityCtx } from "../capabilities/types.js";
import { itemsPool } from "../db/client.js";
import { HttpError } from "../http-error.js";
import { routineCronId } from "../v6/record/agent-run.js";
import { agentPolicyPort, previewPolicy } from "../v6/record/policy.js";
import { workError, runModeOf, type RunAccountRef, type WorkRequest } from "./contract.js";
import { workBrief } from "../v6/record/work-brief.js";
import type { TriggerSpec } from "./work-trigger.js";
import type { Guide } from "./guidance.js";
import { unavailable } from "./launch-preview.js";
import { agentAccounts } from "./live.js";
import { composePrompt } from "./plan.js";
import { kst, workAudience, workBriefFor, workLimit, WORK_INSTALLATION } from "./runtime.js";
import { evaluateSettings } from "./settings-evaluation.js";
import { currentWork, priorInbound } from "./store.js";
import { wakeRequest } from "./wake.js";
import { agentWorkRequest, type AgentWork } from "./work.js";

const billing:Record<RunAccountRef["kind"],string>={
  workspace_key:"웍스 API 사용량",service_seat:"배정된 서비스 계정의 사용량",member:"요청자의 AI 계정 사용량",
};

async function scheduled(agentKey:string,routine:string|null):Promise<AgentWork|null> {
  if(!routine) return null;
  const id=routineCronId(agentKey,routine);
  const r=(await itemsPool.query(`SELECT coalesce(c.updated_by,c.created_by) AS author,c.last_run_at,d->>'asked_by' AS asker
    FROM org_cron c JOIN agent a ON a.key=$2, jsonb_array_elements(a.routines) d
    WHERE c.id=$1 AND c.action='agent_routine' AND c.enabled AND d->>'key'=$3 AND c.cron_expr=d->>'cron'
      AND c.params->>'agent_key'=$2 AND c.params->>'routine'=$3`,[id,agentKey,routine])).rows[0];
  if(!r) return null;
  return {agentKey,routine,trigger:"schedule",createdBy:r.author?.startsWith("agent:") ? null : r.author,
    asker:r.asker || null,eventId:"cron:"+id+":"+(r.last_run_at ? +new Date(r.last_run_at) : "first")};
}

export async function previewWork(user:LivelyUser,guide:Guide,purpose:"manual"|"schedule"|"event"|"app",input:Simulation,ctx?:CapabilityCtx) {
  if(!input.agent_key) return unavailable("독립 업무를 맡길 담당 에이전트를 지정해 주세요.");
  if(input.session_id || input.session_assets || input.session_settings || input.harness || input.request_settings || input.model || input.effort || input.read_only!==undefined) {
    return unavailable("독립 업무에는 업무에 등록한 실행 환경과 도구를 적용합니다. 대화 설정을 빼 주세요.");
  }
  const wakeId=input.event_id ? (input.event_id.startsWith("wake:") ? input.event_id : "wake:"+input.event_id) : "wake:"+randomUUID();
  const {work}=await wakeRequest(user,input.agent_key,input.duty ?? null,wakeId).catch(error=>{
    // 실입구의 안내에 포함된 책임자의 구성원 번호를 미리보기 거절문으로 전달하지 않는다.
    if (error instanceof HttpError && error.status===403) {
      throw new HttpError(403,"업무 실행 설정은 에이전트의 책임자나 관리자만 확인할 수 있습니다.",{body:{code:"not_sponsor"}});
    }
    throw error;
  });
  if(purpose==="event" || purpose==="app") {
    // 사용자는 가상 사건의 번호와 필드만 제공한다. 호출 주체·수신자·변경 권한은 등록된 원본으로 확인한다.
    if(input.prompt || input.event_id || !input.sample || !input.trigger) return unavailable("시험할 사건의 번호와 필드를 입력해 주세요.");
    const {simulateSignal,requestOf}=await import("./event-queue.js");
    const target=(await itemsPool.query<Parameters<typeof simulateSignal>[0]>(`SELECT t.*,a.stage,a.routines,a.requesters,a.sponsor_member
      FROM agent_work_trigger t JOIN agent a ON a.tenant_id=t.tenant_id AND a.key=t.agent_key
      WHERE t.agent_key=$1 AND t.key=$2 AND NOT t.archived AND NOT t.locked`,[input.agent_key,input.trigger])).rows[0];
    const rule=target?.spec;
    if(!rule || (input.duty && input.duty!==rule.duty) || (rule.kind==="event")!==(purpose==="event")) {
      return unavailable("이 담당에게 등록된 업무와 호출 방식을 확인해 주세요.");
    }
    const signal={...input.sample,kind:rule.kind,name:rule.name};
    const trial=await simulateSignal(target,user.userId,signal);
    if(!trial.would_execute) {
      const failed=unavailable(trial.reasons.join(" "));
      return {...failed,decision:{...failed.decision,duplicate:trial.duplicate}};
    }
    // 이 번호는 접수·전송하지 않는다. 저장 대기열 검증은 위 모의 호출 검사가 대신한다.
    const request=requestOf({id:"preview:"+randomUUID(),app_id:rule.app,agent_key:work.agentKey,
      duty_key:rule.duty,sender:user.userId,signal},rule);
    return decideWork(request,guide,rule);
  }
  const chosen=purpose==="manual" ? work : await scheduled(work.agentKey,work.routine);
  if(!chosen) return unavailable("사용할 수 있는 정기 일정이 없습니다.");
  if(input.prompt && !chosen.member) return unavailable("저장된 업무의 실행 권한으로 받은 요청에 지시문을 추가할 수 없습니다.");
  const report=await decideWork(agentWorkRequest(input.prompt ? {...chosen,text:input.prompt} : chosen),guide);
  if (!("limitations" in report.decision)) return report;
  if (purpose==="schedule") {
    report.decision.limitations.push("실제 정기 업무는 저장한 일정의 요청자와 권한으로 실행합니다.");
  } else if (!(await (await import("../capabilities/record-identity.js")).isHumanSurface(user,ctx))) {
    // 책임자는 규칙과 비용을 볼 수 있다. 직접 시작할 권한은 사람이 화면에서 누른 요청에만 있다.
    const message="수동 업무는 사람이 에이전트 화면에서 시작할 수 있습니다.";
    if (report.decision.message) report.decision.limitations.push(report.decision.message);
    report.decision.ok=false;
    report.decision.message=message;
    report.decision.limitations.push(message);
  }
  return report;
}

async function decideWork(request:WorkRequest,guide:Guide,condition?:TriggerSpec) {
  const issue=workError(request);
  if(issue) return unavailable(issue);
  const {requester,eventId,workspaceId,agentKey,routine}=request;
  const audience=request.reply?.audience ?? request.handed?.audience ?? workAudience(agentKey);
  const mode=request.reply || request.handed ? runModeOf(requester,audience) : "autonomous";
  const incoming=workBriefFor(request,audience);
  const brief=condition ? await workBrief(incoming,undefined,condition) : await agentPolicyPort.workBrief(incoming);
  if(!brief.ok) return unavailable(brief.message);
  const {availability,use}=await (await agentAccounts()).judge({agentKey,requester,target:brief.target});
  const {result,projection}=await previewPolicy({
    ...(use ? {boundHarness:use.provider==="openai" ? "codex" : "claude"} : {}),
    workspaceId,eventId,runId:"preview:"+randomUUID(),conversationId:null,
    requester,agentKey,audience,mode,dutyId:routine,dutyRevision:brief.dutyRevision,
    input:{prompt:request.text,attachments:request.attachments ?? [],taskId:brief.brief.taskId},
  },guide,condition);
  if(!result.ok) return unavailable(result.message);
  if(!projection) return unavailable("현재 업무의 설정을 확인할 수 없습니다.");
  const [prior,busy,limit]=await Promise.all([
    priorInbound(itemsPool,{installationId:WORK_INSTALLATION,eventId}),
    routine ? currentWork(itemsPool,agentKey,routine) : null,
    workLimit(itemsPool,request,WORK_INSTALLATION),
  ]);
  const {policy}=result,{plan,parts,excluded,applied}=projection;
  const duplicate=!!prior || !!busy;
  const message = prior ? "같은 요청이 이미 접수되었습니다." : busy ? "이 업무가 이미 실행 중입니다."
    : limit ?? (availability.available ? undefined : availability.message);
  const task=composePrompt({requester,audience,eventId,mode,text:request.text,attachments:request.attachments ?? [],past:[],inputs:[],
    nowText:kst(Date.now()),work:{text:brief.brief.text,title:brief.brief.title,placed:!!request.reply,handed:request.handed?.how}});
  const cost=use ? billing[use.kind] : availability.message;
  const extra=use ? {billing:use.kind,account:use.kind,harness:use.provider==="openai" ? "codex" : "claude"} : {};
  return {parts,excluded,text:[policy.instructions,task].join("\n\n"),
    decision:{ok:!message, message, tools:policy.tools,settings:evaluateSettings(plan.settings,{...applied,...extra}),
      identity:plan.identity.kind,source:plan.source,agent:agentKey,revision:projection.settingsRevision,
      guide_revision:guide.revision,cost,duplicate,recipient:request.handed ? "요청한 앱" :
        brief.brief.delivery?.resultMember ? "담당 업무의 실행 기록과 책임자 알림" : "담당 업무의 실행 기록",
      tool_sources:projection.tool_sources,asset_sources:projection.asset_sources,
      limitations:[...projection.limitations,"담당자의 개인 고정 기억은 실제 실행에서만 전달합니다."],
    }};
}
