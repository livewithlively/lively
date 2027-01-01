// 권한을 부여하는 자료와 실행 내역에 공개할 자료를 구분한다.
// 원문·자격·주소·파일명·허용 번호는 담지 않는다. 권한을 나중에 잃어도 내역은 안전해야 한다.
import { createHash } from "node:crypto";
import type { EffectiveSettings, Settings } from "./settings.js";
import { SETTING_FIELDS, settingField, type SettingKey } from "./setting-fields.js";
import type { LaunchPlan } from "./launch-plan.js";
import { decisionsByNumber } from "./settings-evaluation.js";
import { configuredExecution } from "./execution-evidence.js";

export function settingsRevision(settings:EffectiveSettings) {
  // 표 순서에 맞춰 직렬화하므로 저장소가 키 순서를 바꿔도 같은 선택은 같은 판이다.
  const fields=SETTING_FIELDS.filter(f=>Object.hasOwn(settings.values,f.key))
    .map(f=>{
      const value = settings.values[f.key];
      // 자원 한도처럼 이름으로 접근하는 값은 순서를 무시한다. 목록의 순서는 실행에 영향을 줄 수 있다.
      const normalized = value && typeof value === "object" && !Array.isArray(value)
        ? Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]])) : value;
      return [f.key,settings.sources[f.key],normalized];
    });
  return createHash("sha256").update(JSON.stringify(fields)).digest("hex").slice(0,24);
}

// 요청 본문은 설정이 아니다. 요청별 답변 방식은 실행기가 보고한 지문으로 대조하되
// 그 지문도 별도 저장하지 않는다. 대화 미리보기와 실제 수신 시 같은 판을 계산한다.
const responseReference=(ref?:string)=>ref && /^[a-f0-9]{64}$/.test(ref) ? ref : undefined;
export function conversationRevision(settings:EffectiveSettings,received?:string) {
  const {prompt:_prompt,...values}=settings.values;
  const sources={...settings.sources};
  const once=responseReference(received) ?? (sources.response==="request" && typeof values.response==="string" && values.response
    ? createHash("sha256").update(values.response).digest("hex") : undefined);
  if (once) {
    values.response=once;
    sources.response="request";
  }
  return settingsRevision({...settings,values,sources});
}

const publicFields:readonly SettingKey[]=[
  "dutyEnabled","schedule","triggerEnabled","delaySeconds","queueTimeoutSec","backoff","retries","trigger","source","event","filter",
  "harness","model","effort","node","sessionAgent","workspaceGuide","purpose","purposeGuides",
  "groupBy","resultTarget","budget","resources",
  "completion","response","feedback","goals","timeoutSec","readOnly","apps","skills","commands","subagents","hooks","tools",
];
type Totals = Partial<Record<"apps"|"skills"|"hooks"|"commands"|"subagents"|"tools",number>>;

export function settingsReport(plan:Pick<LaunchPlan,"settings"|"revision">,work?:EffectiveSettings,applied?:Totals,actual?:Settings) {
  const {values,sources,excluded}=plan.settings;
  const origins:EffectiveSettings["sources"]={};
  for (const k of publicFields) if(sources[k]) origins[k]=sources[k];
  return {
    purpose:values.purpose,guideRevision:plan.revision,sources:origins,
    ...configuredExecution(values),
    ...(actual?.harness==="codex" || actual?.harness==="claude" ? {harness:actual.harness} : {}),
    decisions:decisionsByNumber(plan.settings,actual),
    ...(typeof values.timeoutSec==="number"?{timeoutSec:values.timeoutSec}:{}),
    ...(typeof values.readOnly==="boolean"?{readOnly:values.readOnly}:{}),
    ...(work?{settingsRevision:settingsRevision(work)}:{}),
    ...(applied?{applied}:{}),
    ...(excluded.length?{unsupported:excluded.filter(e=>publicFields.includes(e.key)).map(e=>e.key)}:{}),
  };
}
export type SettingsReport = ReturnType<typeof settingsReport>;

/** 이력에 남길 번호별 판정. 값은 적지 않는다. */
export const decided=(as:string,...keys:SettingKey[])=>Object.fromEntries(keys.map(k=>[settingField(k)!.id,[as]]));
/** 대화와 위탁은 담당을 번호로만 안다. 담당의 정보는 담당 쪽에서 판정하므로 «해당 없음» 이 아니다. 훅이나 시작 글이 따로 정하는 글(texts)도 같다. */
export const decidedByAgent=(key:string|null|undefined,texts:readonly SettingKey[]=["role","workingStyle"])=>key ?
  decided("separate","profile","lifecycle","reviewers",...texts) : {};

export function conversationReport(plan:LaunchPlan,submitted:boolean,responseRef?:string) {
  const details=settingsReport(plan);
  Object.assign(details.decisions,decidedByAgent(plan.agentKey));
  if (submitted) details.decisions[settingField("prompt")!.id]=["request"];
  if (submitted && responseReference(responseRef)) {
    details.sources.response="request";
    details.decisions[settingField("response")!.id]=["request"];
  }
  return {...details,settingsRevision:conversationRevision(plan.settings,responseRef)};
}
