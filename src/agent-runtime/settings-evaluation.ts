// 실행에서 판단을 끝내는 값과 별도 정책이 뒤에 판단하는 값을 같은 값으로 표시하지 않는다.
// 화면은 전체 설명을, 영구 이력은 숫자별 출처만 받는다. 원문·비밀값은 복사하지 않는다.
import { SETTING_FIELDS, type SettingKey, type SettingLayer } from "./setting-fields.js";
import { elsewhereOf, type ElsewhereKey } from "./settings-elsewhere.js";
import type { EffectiveSettings, Settings, SettingValue } from "./settings.js";

type Disposition = "separate" | "absent";
type Rule = readonly [string,Disposition,string];
const handled = (by:string,why:string):Rule=>[by,"separate",why];
const optional = (by:string,why:string):Rule=>[by,"absent",why];
const schedule = optional("일정 계산","이번 요청에 적용할 일정이 없습니다.");
const event = optional("호출 규칙 검사","이번 요청에 적용할 사건 규칙이 없습니다.");
const duty = optional("업무 접수","이 업무에서 정하지 않았습니다.");
const request = optional("요청 전달","이번 요청에서 지정하지 않았습니다.");
const assignment = optional("담당 확인","담당 정보에 이 항목이 없습니다.");
const guidance = optional("시작 안내문 조립","적용할 문구를 선택하지 않았습니다.");
const registry = handled("자산 배정","사용 가능한 원본과 필수 항목을 실행 도구별로 확인합니다.");
const resource = handled("실행 자리 배정","배정 시점의 컴퓨터와 웍스 한도로 결정합니다.");
const account = handled("AI 사용 계정 배정","실행 직전의 계정 권한과 남은 사용량으로 결정합니다.");
const access = handled("권한 판정","요청자가 접근할 수 있는 범위를 호출할 때 다시 확인합니다.");
const metadata = optional("설정 저장","설정을 바꾸는 요청이 아닙니다.");

// 이 표의 저장 요청으로 바꾸는 항목. 나머지는 settings-elsewhere.ts 가 정하는 곳을 적는다.
// 항목을 더하면 둘 중 한 곳에만 적어야 형식 검사를 통과한다. 소비 코드는 settings-consumers.test.ts 가 확인한다.
const rules:Record<Exclude<SettingKey,ElsewhereKey>,Rule> = {
  timezone:schedule,schedule,dutyEnabled:duty,triggerEnabled:event,activeWindow:schedule,exceptions:schedule,
  delaySeconds:event,debounce:event,queueTimeoutSec:event,
  timeoutSec:handled("실행 시간 제한","대화에는 업무의 실행 시간 제한을 적용하지 않습니다."),
  concurrency:handled("대기열","접수 시점의 웍스와 담당별 대기열 한도를 따릅니다."),
  retries:event,backoff:event,triggerState:event,
  harness:account,model:account,effort:optional("모델 실행","별도 추론 강도를 고르지 않아 실행 도구 기본값을 씁니다."),
  node:resource,resources:resource,
  checkout:optional("작업 폴더 준비","별도 작업 폴더를 지정하지 않았습니다."),
  profile:assignment,lifecycle:assignment,reviewers:assignment,target:event,
  sessionAgent:optional("담당 확인","대화 담당을 따로 고르지 않았습니다."),requesters:access,
  workspaceGuide:guidance,purposeGuides:guidance,purpose:guidance,role:guidance,workingStyle:guidance,
  goals:guidance,task:duty,completion:guidance,response:guidance,prompt:request,
  project:optional("프로젝트 연결","프로젝트나 과업을 지정하지 않았습니다."),
  feedback:handled("업무 접수","아직 전달하지 않은 피드백과 작성자의 권한을 검사합니다."),
  notes:guidance,dutyState:duty,groupBy:optional("대화 연결","이어서 처리할 대화를 지정하지 않았습니다."),
  audience:optional("대화 공유","추가로 지정한 공유 대상이 없습니다."),
  retention:handled("대화 보존","대화별 공개 범위와 웍스의 보존 정책을 따릅니다."),
  memberDefaults:registry,tools:registry,apps:registry,skills:registry,subagents:registry,commands:registry,hooks:registry,
  readOnly:access,budget:handled("실행 한도 검사","실행 전에 웍스의 사용 한도와 잔여량을 확인합니다."),
  trigger:event,source:event,event,filter:event,dependsOn:event,mapping:event,
  dedupeBy:handled("접수 중복 검사","실행 요청 번호를 기준으로 중복을 검사합니다."),
  dedupeSeconds:event,priority:event,
  resultTarget:optional("결과 전달","답변을 별도로 보낼 곳을 지정하지 않았습니다."),
  description:event,changeReason:metadata,revision:metadata,maxDepth:event,
};
/** 값이 정해지지 않았을 때 누가 보고 왜 비어 있는지. 아직 지원하지 않는 항목은 비어 있는 것으로 본다. */
function ruleOf(key:SettingKey):Rule {
  const at=elsewhereOf(key);
  return at ? [at.by,at.state==="unsupported" ? "absent" : "separate",at.how] : rules[key as keyof typeof rules];
}

const visible = new Set<SettingKey>([
  "timezone","schedule","dutyEnabled","triggerEnabled","activeWindow","exceptions","delaySeconds","debounce","catchUp",
  "queueTimeoutSec","timeoutSec","concurrency","overlap","retries","backoff","triggerState",
  "harness","model","effort","placement","isolation","workspaceMode","autoScale","cpu","memoryMb",
  "storage","resources","lifecycle","identity","failover","consent","external","billing","purpose",
  "feedback","contextBudget","dutyState","continuation","keepThread","history","idleTimeout","restore","retention",
  "memberDefaults","tools","skills","hooks","commands","apps","subagents","readOnly","selfManagement","approval",
  "budget","calls","children","versionPolicy","trigger","dedupeSeconds","priority","maxDepth",
]);

/** 값은 있지만 이 실행의 글에 넣지 않은 항목과 그 까닭. 다른 때에 실으면 separate, 어디에도 싣지 않으면 absent 다. */
export type Withheld = Partial<Record<SettingKey,{status:Disposition; reason:string}>>;
export const withhold=(status:Disposition,reason:string,keys:readonly SettingKey[]=["role","workingStyle"]):Withheld=>
  Object.fromEntries(keys.map(k=>[k,{status,reason}]));

type Status = Disposition | "unsupported" | "resolved" | "enforced" | "adjusted";
export interface EvaluatedSetting {
  id:number; key:SettingKey; title:string; consumer:string; status:Status;
  source?:SettingLayer; value?:SettingValue; reason?:string;
}

// 예약이 부른 실행이 그 예약의 내용을 갖고 있지 않으면 일정은 없는 것이 아니라 예약 쪽에서 정한 것이다.
// 대화 예약과 위탁, 자료 정리는 무엇으로 불렸는지만 안다. 담당 업무와 저장된 예약의 미리보기는 일정을 함께 준다.
const onSchedule=({schedule,trigger,purpose}:Settings)=>schedule===undefined &&
  (trigger==="schedule" || trigger===undefined && (purpose==="schedule" || purpose==="collect"));
const BY_SCHEDULE=withhold("separate","이 실행을 부르는 예약이 정합니다.",["timezone","schedule","triggerEnabled","activeWindow","exceptions"]);

/** applied는 권한 검사와 실행기별 선별이 끝난 실제 값이다. 사용자 입력을 허용하지 않는다.
 *  withheld는 그 값 가운데 이 글에 넣지 않은 것이다. 값이 없는 항목에는 쓰지 않는다. */
export function evaluateSettings(effective:EffectiveSettings,applied:Settings={},withheld:Withheld={}):EvaluatedSetting[] {
  const clock:Withheld=onSchedule(effective.values) ? BY_SCHEDULE : {};
  return SETTING_FIELDS.map(({id,key,title}):EvaluatedSetting=>{
    const [consumer,unselected,reason]=ruleOf(key);
    const field={id,key,title,consumer};
    if (effective.excluded.some(e=>e.key===key)) return {...field,status:"unsupported",reason:"선택한 실행 도구에서 지원하지 않습니다."};
    const chosen=effective.values[key], source=effective.sources[key];
    const value=applied[key] ?? chosen;
    if (value===undefined) return {...field,...(clock[key] ?? {status:unselected,reason})};
    if (withheld[key]) return {...field,...withheld[key]};
    const status = chosen===undefined ? "enforced" :
      applied[key]!==undefined && JSON.stringify(value)!==JSON.stringify(chosen) ? "adjusted" : "resolved";
    const safeRouting=(key==="groupBy" && (value==="request" || value==="duty")) ||
      (key==="resultTarget" && (value==="source" || value==="sponsor" || value==="record"));
    const details = !safeRouting && !visible.has(key) ? {reason:"원문과 식별 정보는 이 표에 표시하지 않습니다."}
      : {value,...(status==="adjusted" ? {reason:safeRouting ? "원래 요청에 답할 자리가 있어 그 대화에만 답합니다." :
          "현재 권한과 필수 항목, 실행 도구의 지원 범위를 적용했습니다."} : {})};
    return {...field,status,...(source ? {source} : {}),...details};
  });
}

/** 값이 정해졌거나 실행 도구가 지원하지 않아 적용하지 못한 항목. 정하지 않은 것과 나중에 판정할 것은 뺀다. */
export const decidedSettings = (rows:EvaluatedSetting[]):EvaluatedSetting[] => rows.filter(r=>r.status!=="absent" && r.status!=="separate");

/** 값 없이도 판정 당시의 출처와 추후 판단 사항을 구분할 수 있다. */
export function decisionsByNumber(effective:EffectiveSettings,applied:Settings={}) {
  return Object.fromEntries(evaluateSettings(effective,applied).map(({id,status,source})=>[
    id,source ? status==="resolved" ? [source] : [source,status] : [status],
  ]));
}
