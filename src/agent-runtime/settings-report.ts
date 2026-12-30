// 권한을 부여하는 자료와 실행 내역에 공개할 자료를 구분한다.
// 원문·자격·주소·파일명·허용 번호는 담지 않는다. 권한을 나중에 잃어도 내역은 안전해야 한다.
import { createHash } from "node:crypto";
import type { EffectiveSettings } from "./settings.js";
import { SETTING_FIELDS, type SettingKey } from "./setting-fields.js";
import type { LaunchPlan } from "./launch-plan.js";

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

const publicFields:readonly SettingKey[]=[
  "dutyEnabled","schedule","triggerEnabled","delaySeconds","queueTimeoutSec","backoff","retries","trigger","source","event","filter",
  "harness","model","effort","node","sessionAgent","workspaceGuide","purpose","purposeGuides",
  "completion","response","feedback","goals","timeoutSec","readOnly","apps","skills","commands","subagents","hooks","tools",
];
type Totals = Partial<Record<"apps"|"skills"|"hooks"|"commands"|"subagents"|"tools",number>>;

export function settingsReport(plan:LaunchPlan,work?:EffectiveSettings,applied?:Totals) {
  const {values,sources,excluded}=plan.settings;
  const origins:EffectiveSettings["sources"]={};
  for (const k of publicFields) if(sources[k]) origins[k]=sources[k];
  return {
    purpose:values.purpose,guideRevision:plan.revision,sources:origins,
    ...(typeof values.timeoutSec==="number"?{timeoutSec:values.timeoutSec}:{}),
    ...(typeof values.readOnly==="boolean"?{readOnly:values.readOnly}:{}),
    ...(work?{settingsRevision:settingsRevision(work)}:{}),
    ...(applied?{applied}:{}),
    ...(excluded.length?{unsupported:excluded.filter(e=>publicFields.includes(e.key)).map(e=>e.key)}:{}),
  };
}
export type SettingsReport = ReturnType<typeof settingsReport>;
