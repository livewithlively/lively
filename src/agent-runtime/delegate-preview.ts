// 작업을 만들거나 로그인 정보를 읽을 필요가 없는 첫 위탁만 검사한다.
// 다른 자리의 자격·계정 전환·실제 실행 결과는 이 요청에서 판단하지 않는다.
import { capAllowed } from "../capabilities/cap-permission.js";
import { delegateCapabilities, delegateRequest } from "../capabilities/delegate.js";
import type { Simulation } from "../capabilities/run-settings.js";
import type { LivelyUser } from "../context.js";
import { HttpError } from "../http-error.js";
import { originSessionOf } from "../node/task-origin.js";
import { taskDelivery, previewDelegatePlace } from "../node/task-scheduler.js";
import { taskDraft } from "../node/task-store.js";
import { acceptedTaskFlags } from "../node/tasks.js";
import type { Guide } from "./guidance.js";
import { unavailable } from "./launch-preview.js";
import { sessionToolFilter } from "./session-assets.js";
import { currentSessionSettings } from "./session-settings.js";
import { evaluateSettings } from "./settings-evaluation.js";

export async function previewDelegate(user:LivelyUser,guide:Guide,input:Simulation,origin?:string|null) {
  const run=delegateCapabilities.find(c=>c.name==="delegate_run");
  if (!run || !capAllowed(user,run) || !(await sessionToolFilter(user))(run.name)) {
    throw new HttpError(403,"이 요청에서 작업을 위탁할 수 없습니다.");
  }
  const {prompt,harness,delegate,session_id:id}=input;
  if (!prompt?.trim()) return unavailable("위탁할 작업 내용을 입력해 주세요.");
  if (input.duty || input.event_id || input.trigger || input.sample || input.request_settings ||
    input.session_assets || input.session_settings || input.read_only!==undefined) {
    return unavailable("위탁에는 담당 업무나 대화의 실행 설정을 직접 지정할 수 없습니다.");
  }
  const bound=user.sessionCredential?.sessionId;
  const session=originSessionOf(id ?? bound ?? origin);
  if (id && (!session || bound && bound!==id)) throw new HttpError(403,"이 대화에서 위탁할 수 없습니다.");
  if (session) await currentSessionSettings(user,session);
  const flags={...delegate?.flags,...(input.model ? {"--model":input.model} : {}),...(input.effort ? {"--effort":input.effort} : {})};
  const request=await delegateRequest(user.userId,{...delegate,prompt,harness,flags},session).catch(error=>{
    if(error instanceof HttpError && [400,403,404,409].includes(error.status)) return error;
    throw error;
  });
  if(request instanceof HttpError) return unavailable(request.message);
  const task=taskDraft(request);
  if(input.agent_key && input.agent_key!==task.agent_key) return unavailable("위탁은 이 대화에 배정된 담당에게만 맡길 수 있습니다.");
  const place=await previewDelegatePlace(task).catch(error=>{
    if(error instanceof HttpError && [400,403,409,503].includes(error.status)) return {ok:false as const,reason:error.message};
    throw error;
  });
  if(!place.ok) return unavailable(place.reason);
  const delivery=await taskDelivery({...task,id:0},place.node,guide);
  const {opening,context}=delivery;
  if (!opening || !context) return unavailable("위탁을 시작할 설정을 확인할 수 없습니다.");
  const {plan,parts}=context;
  const accepted=acceptedTaskFlags(task.harness,flags);
  const limitations=["실행 시점에 컴퓨터와 AI 계정의 사용 가능 여부를 다시 확인합니다."];
  if (Object.keys(flags).some(name=>!Object.hasOwn(accepted,name))) {
    limitations.push("실행 도구가 받지 않는 인자는 제외했습니다.");
  }
  if(opening.settings.omitted==="size") limitations.push("입력 크기 제한으로 시작 안내문을 제외했습니다.");
  return {text:delivery.prompt,parts:opening.included ? parts : [],excluded:opening.included ? [] : parts,
    decision:{ok:true,agent:plan.agentKey ?? undefined,identity:plan.identity.kind,source:plan.source,
      revision:opening.settings.settingsRevision,guide_revision:opening.version,
      settings:evaluateSettings(plan.settings),tools:[],duplicate:false,
      recipient:"위탁을 요청한 본인",cost:place.canLease ? "요청자가 등록한 AI 계정을 먼저 사용합니다."
        : "실행할 컴퓨터에 로그인한 AI 계정을 사용합니다.",
      limitations,
    }};
}
