// 위탁과 «새 세션에서 AI 작업 실행» 예약을 맡기기 전에 검사한다. 작업을 만들거나 로그인 정보를 읽지 않는다.
// 다른 자리의 자격·계정 전환·실제 실행 결과는 이 요청에서 판단하지 않는다.
import type { CapabilityCtx } from "../capabilities/types.js";
import { delegateRequest } from "../capabilities/delegate.js";
import type { Simulation } from "../capabilities/run-settings.js";
import type { LivelyUser } from "../context.js";
import { HttpError } from "../http-error.js";
import { productToolOwner } from "../apps/provider.js";
import { savedLogins } from "../node/headless-harness.js";
import { originSessionOf } from "../node/task-origin.js";
import { taskDelivery, previewDelegatePlace } from "../node/task-scheduler.js";
import { taskDraft, type TaskDraft } from "../node/task-store.js";
import { acceptedTaskFlags } from "../node/tasks.js";
import type { CronJobState } from "../org/cron-store.js";
import { clockOf } from "../org/timezone.js";
import { assignedSettings } from "../v6/record/guidance-memory.js";
import type { Guide } from "./guidance.js";
import { unavailable } from "./launch-preview.js";
import { currentSessionSettings } from "./session-settings.js";
import { evaluateSettings, withhold } from "./settings-evaluation.js";
import type { EffectiveSettings, Settings } from "./settings.js";

export async function previewDelegate(user:LivelyUser,guide:Guide,input:Simulation,ctx?:CapabilityCtx) {
  const {prompt,harness,delegate,session_id:id}=input;
  if (!prompt?.trim()) return unavailable("위탁할 작업 내용을 입력해 주세요.");
  if (input.duty || input.event_id || input.trigger || input.sample || input.request_settings ||
    input.session_assets || input.session_settings || input.read_only!==undefined) {
    return unavailable("위탁에는 담당 업무나 대화의 실행 설정을 직접 지정할 수 없습니다.");
  }
  const bound=user.sessionCredential?.sessionId;
  const session=originSessionOf(id ?? bound ?? ctx?.session);
  if (id && (!session || bound && bound!==id)) throw new HttpError(403,"이 대화에서 위탁할 수 없습니다.");
  if (session) await currentSessionSettings(user,session);
  const flags={...delegate?.flags,...(input.model ? {"--model":input.model} : {}),...(input.effort ? {"--effort":input.effort} : {})};
  const limitations=["실행 시점에 컴퓨터와 AI 계정의 사용 가능 여부를 다시 확인합니다."];
  const request=await delegateRequest(user.userId,{...delegate,prompt,harness,flags},session,savedLogins(()=>limitations.push(
    "AI 로그인을 확인하지 못해 Claude Code로 가정했습니다. 실행할 때 다시 확인합니다."))).catch(error=>{
    if(error instanceof HttpError && [400,403,404,409].includes(error.status)) return error;
    throw error;
  });
  if(request instanceof HttpError) return unavailable(request.message);
  const task=taskDraft(request);
  if(input.agent_key && input.agent_key!==task.agent_key) return unavailable("위탁은 이 대화에 배정된 담당에게만 맡길 수 있습니다.");
  if (ctx?.readOnly) limitations.push("위탁은 읽기 전용 요청에서도 허용됩니다.");
  if (Object.keys(flags).some(name=>!Object.hasOwn(acceptedTaskFlags(task.harness,flags),name))) {
    limitations.push("실행 도구가 받지 않는 인자는 제외했습니다.");
  }
  // 위탁은 부를 때마다 새 작업이 된다. 같은 내용이 이미 있는지 보지 않으므로 중복 여부는 모른다.
  return decideTask(user,guide,task,{limitations,duplicate:null,recipient:"위탁을 요청한 본인",payer:"요청자가"});
}

/** 저장된 예약이 지금 울렸을 때를 가정한다. 예약과 같은 판정(headlessWork · headlessTask)을 쓰고 작업은 만들지 않는다. */
export async function previewJob(user:LivelyUser,guide:Guide,id:string,ctx?:CapabilityCtx) {
  const [{assertMayRun,jobToRun},{headlessWork},{headlessTask,HEADLESS_REQUESTER_MISSING}]=await Promise.all([
    import("../capabilities/cron.js"),import("../scheduler/actions/agent.js"),import("../scheduler/actions/_headless.js")]);
  const job=await jobToRun(id);
  if(job.action!=="agent_headless") return unavailable("새 세션에서 AI 작업을 실행하는 예약만 확인할 수 있습니다.");
  await assertMayRun(job,user,ctx);
  const params=job.params ?? {};
  if(typeof params.prompt!=="string" || !params.prompt.trim()) return unavailable("예약의 지시 내용을 입력해 주세요.");
  const next=await headlessWork(params,job.id,job.created_by,{run_once:job.run_once},true);
  if("stop" in next) return unavailable(next.stop===HEADLESS_REQUESTER_MISSING
    ? "실행하는 사람이 정해지지 않았습니다. 예약을 다시 저장해 주세요." : whyStopped(next.stop.summary));
  const made=await headlessTask(next.work,true);
  if("stop" in made) {
    const stopped=unavailable(made.busy ? "앞선 실행이 아직 끝나지 않아 이번 차례는 건너뜁니다." : whyStopped(made.stop.summary));
    return {...stopped,decision:{...stopped.decision,duplicate:!!made.busy}};
  }
  const limitations=["실행 시점에 컴퓨터와 AI 계정의 사용 가능 여부를 다시 확인합니다.",...made.unknown];
  if(!job.enabled) limitations.push("꺼 둔 예약입니다. 켜야 정해진 시각에 실행합니다.");
  if(made.run.dropped.length) limitations.push("이 AI가 받지 않는 모델이나 생각할 정도는 기본값으로 바꿨습니다.");
  const {active_window:activeWindow,exceptions}=params;
  const when={schedule:clockWords(job),triggerEnabled:job.enabled,
    ...(activeWindow ? {activeWindow} : {}),...(Array.isArray(exceptions) && exceptions.length ? {exceptions} : {})} as Settings;
  return decideTask(user,guide,taskDraft(made.input),{limitations,duplicate:false,recipient:"예약을 실행하는 사람의 위탁 기록",payer:"예약을 실행하는 사람이",when});
}

// 주기는 예약 목록(web/lib/cron-words.ts)과 같은 말로, 시각은 담당 업무의 표와 같이 식 그대로 적는다.
const clockWords=({cron_expr:expr,interval_sec:sec,run_once:once}:CronJobState)=>{
  if (once) return expr ? `한 번만 · ${expr}` : "한 번만";
  const [size,unit]=([[86400,"일"],[3600,"시간"],[60,"분"]] as const).find(([n])=>sec%n===0) ?? [1,"초"];
  return expr || (sec===86400 ? "하루에 한 번" : `${sec/size}${unit}마다`);
};
// 예약이 정한 값은 위탁의 설정에 없다. 담당 업무의 정기 실행과 같이 호출에서 온 것으로 보인다.
const triggered=(s:EffectiveSettings,when:Settings):EffectiveSettings=>({...s,values:{...s.values,...when},
  sources:{...s.sources,...Object.fromEntries(Object.keys(when).map(k=>[k,"trigger"]))}});

const whyStopped=(summary:unknown)=>{
  const s=(summary ?? {}) as Record<string,unknown>;
  return String(s.error ?? s.reason ?? s.skipped ?? s.deferred ?? "지금은 이 예약을 실행할 수 없습니다.");
};

// 정해진 위탁을 어느 컴퓨터에서 무엇으로 돌지. 작업 행을 만들지 않고 실제 배정과 같은 판정을 쓴다.
async function decideTask(user:LivelyUser,guide:Guide,task:TaskDraft,said:{limitations:string[];duplicate:boolean|null;recipient:string;payer:string;when?:Settings}) {
  const place=await previewDelegatePlace(task).catch(error=>{
    if(error instanceof HttpError && [400,403,409,503].includes(error.status)) return {ok:false as const,reason:error.message};
    throw error;
  });
  if(!place.ok) return unavailable(place.reason);
  const delivery=await taskDelivery({...task,id:0},place.node,guide);
  const {opening,context,role}=delivery;
  if (!opening || !context) return unavailable("위탁을 시작할 설정을 확인할 수 없습니다.");
  const {plan,parts}=context, {limitations,when={}}=said;
  if(opening.settings.omitted==="size") limitations.push("입력 크기 제한으로 시작 안내문을 제외했습니다.");
  if(role==="cut") limitations.push("입력 크기 제한으로 담당의 역할을 제외했습니다.");
  const tools=task.requester===user.userId ? await memberTools(user) : [];
  if(task.requester!==user.userId) limitations.push("다른 구성원의 권한으로 실행하므로 사용할 도구를 확인하지 못했습니다.");
  return {text:delivery.prompt,parts:opening.included ? parts : [],excluded:opening.included ? [] : parts,
    decision:{ok:true,agent:plan.agentKey ?? undefined,identity:plan.identity.kind,source:plan.source,
      revision:opening.settings.settingsRevision,guide_revision:opening.version,
      settings:evaluateSettings(triggered(plan.settings,when),{...await clockOf(when),...await assignedSettings(plan.agentKey),prompt:task.prompt},
        role==="later" ? {...withhold("separate","지시에 넣지 않습니다. 대화를 시작할 때의 안내에 실을지는 그때 정합니다.",["role"]),
          ...withhold("absent","기본 담당을 따르는 위탁에는 싣지 않습니다.",["workingStyle"])}
          : role==="cut" ? withhold("absent","지시가 길어 지시에 넣지 못합니다.") : {}),
      tools:tools.map(t=>t.name),tool_sources:tools,duplicate:said.duplicate,
      recipient:said.recipient,cost:(place.canLease ? `${said.payer} 등록한 AI 계정을 먼저 사용합니다.`
        : "실행할 컴퓨터에 로그인한 AI 계정을 먼저 사용합니다.")+" 한도나 로그인 때문에 멈추면 담당 에이전트와 웍스의 AI 계정으로 이어갑니다.",
      limitations,
    }};
}

// 위탁은 새 세션에서 맡긴 사람의 권한으로 돈다. 지금 대화에서 고른 도구는 물려받지 않는다.
async function memberTools({sessionCredential:_,...member}:LivelyUser) {
  const {sessionToolCatalog}=await import("../capabilities/operation-catalog.js");
  return (await sessionToolCatalog(member,false)).map(({name,app})=>({name,app:app ?? productToolOwner(name) ?? undefined,source:"member" as const}))
    .sort((a,b)=>a.name<b.name ? -1 : a.name>b.name ? 1 : 0);
}
