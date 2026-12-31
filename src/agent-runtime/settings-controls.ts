// 상속표는 값을 합칠 때 쓰는 규칙이다. 실제로 변경을 요청할 수 있는 항목은
// 대상의 현재 권한과 저장 요청이 받는 필드가 일치하는 경우에만 알려 준다.
import { sessionAssetChoices,sessionPreferences,requestPreferences } from "./entry-settings.js";
import { dutyOptions,triggerOptions } from "./work-settings.js";
import { SETTING_FIELDS, SETTING_LAYERS, type SettingKey, type SettingLayer } from "./setting-fields.js";
import { evaluateSettings } from "./settings-evaluation.js";
import { elsewhereOf } from "./settings-elsewhere.js";

type Path = Partial<Record<SettingKey,string>>;
const workspace:Path={workspaceGuide:"common",purposeGuides:"purposes"};
// 에이전트의 업무에만 거는 웍스 한도. 사람의 대화에는 걸리지 않는다(v6/record/work-limits.ts limitedWorkSettings).
const limits:Path={
  timeoutSec:"default_timeout_min",budget:"max_timeout_min",queueTimeoutSec:"queue_wait_min",concurrency:"max_running",
  resources:"memory_max_mb",retention:"transcript_keep_days",
};
const agent:Path={
  profile:"name",reviewers:"sponsor_member",lifecycle:"stage",role:"charter_md",requesters:"requesters",
  workingStyle:"instructions_md",tools:"tools",memberDefaults:"like_member",model:"model",effort:"effort",node:"node",
};
const duty:Path={task:"patch.task_md",project:"patch.task_id",dutyEnabled:"patch.enabled",timeoutSec:"patch.timeout_min",dutyState:"remove"};
const trigger:Path={
  trigger:"kind",source:"app",event:"name",target:"duty",triggerEnabled:"enabled",delaySeconds:"delay_seconds",
  description:"description",activeWindow:"active_window",exceptions:"exceptions",debounce:"debounce_seconds",
  queueTimeoutSec:"queue_timeout_sec",backoff:"retry_seconds",retries:"retries",filter:"match",dependsOn:"depends_on",
  mapping:"mapping",dedupeBy:"dedupe_fields",dedupeSeconds:"dedupe_seconds",maxDepth:"max_depth",priority:"priority",
};
const create:Path={
  harness:"harness",model:"flags.--model",effort:"flags.--effort",node:"node",sessionAgent:"agent_key",
  project:"projectId",checkout:"subpath",audience:"invites",readOnly:"readOnly",
};

interface ControlTarget {
  workspace:boolean;
  /** 웍스의 업무 실행 한도와 시간대를 바꿀 수 있는지. 생략하면 이 요청에서는 안내하지 않는다. */
  limits?:boolean;
  timezone?:boolean;
  create?:boolean;
  /** say — 이 대화에 말을 보낼 수 있는지. 생략하면 editable 을 따른다. */
  session?:{editable:boolean;assets?:boolean;say?:boolean};
  work?:{agent:boolean;duty?:boolean;trigger?:boolean};
}
type Operation="run_settings_set"|"agent_job_limits_set"|"org_update_profile"|"session_create"|"session_assets_set"|"run_say"|"agent_define"|"agent_duty_set"|"agent_trigger_set";
type Change={layer:SettingLayer;operation:Operation;path:string};
type Availability="none"|"fixed"|"inherit"|"editable"|"restricted"|"unselected"|"separate";
const empty=evaluateSettings({sources:{},values:{},excluded:[]});

export function settingsControls(target:ControlTarget) {
  return SETTING_FIELDS.map((field,index)=>{
    const {key,modes}=field;
    const asset=Object.hasOwn(sessionAssetChoices.shape,key);
    const changes:Change[]=[];
    const availability={} as Record<SettingLayer,Availability>;
    for(const layer of SETTING_LAYERS) {
      const mode=modes[layer];
      if(mode==="none" || mode==="inherit" || mode==="fixed") {
        availability[layer]=mode;
        continue;
      }
      availability[layer]="separate";
      const edit=(allowed:boolean|undefined,operation:Operation,path?:string)=>{
        if (!path || (availability[layer]==="editable" && !allowed)) return;
        if (allowed===undefined) { availability[layer]="unselected"; return; }
        if (!allowed) { availability[layer]="restricted"; return; }
        availability[layer]="editable";
        changes.push({layer,operation,path});
      };
      if(layer==="workspace") {
        edit(target.workspace,"run_settings_set",workspace[key]);
        if(!target.session && target.limits!==undefined) edit(target.limits,"agent_job_limits_set",limits[key]);
        if(!target.session && target.timezone!==undefined && key==="timezone") edit(target.timezone,"org_update_profile","timezone");
      }
      if(layer==="agent") edit(target.work?.agent,"agent_define",agent[key]);
      if(layer==="duty") edit(target.work?.duty,"agent_duty_set",
        Object.hasOwn(dutyOptions.shape,key) ? "patch.execution."+key : duty[key]);
      if(layer==="trigger") {
        if(key==="schedule") edit(target.work?.duty,"agent_duty_set","patch.cron");
        else {
          const patch=trigger[key];
          edit(target.work?.trigger,"agent_trigger_set",Object.hasOwn(triggerOptions.shape,key) ? "patch.execution."+key :
            key==="triggerState" ? "remove" : patch ? "patch."+patch : undefined);
        }
      }
      if(layer==="session") {
        const choice=asset ? "session_assets."+key :
          Object.hasOwn(sessionPreferences.shape,key) ? "session_settings."+key : undefined;
        if(target.session) edit(target.session.editable && (!asset || target.session.assets!==false),"session_assets_set",choice);
        else edit(target.create,"session_create",choice ?? create[key]);
      }
      if(layer==="request") {
        if(key==="revision" || key==="changeReason") {
          const path=key==="revision" ? "revision" : "reason";
          if(key==="revision" && target.workspace) edit(true,"run_settings_set",path);
          if(target.session && key==="revision") edit(target.session.editable,"session_assets_set",path);
          if(target.work?.duty!==undefined) edit(target.work.duty,"agent_duty_set",path);
          if(target.work?.trigger!==undefined) edit(target.work.trigger,"agent_trigger_set",path);
        } else {
          // 이미 열린 대화에서는 말을 보낼 때 그 요청에만 적용할 방식을 함께 준다.
          const once=Object.hasOwn(requestPreferences.shape,key) ? "request_settings."+key : undefined;
          if(target.session) edit(target.session.say ?? target.session.editable,"run_say",once ?? (key==="prompt" ? "text" : undefined));
          else edit(target.create,"session_create",once ?? (key==="prompt" ? "initialPrompt" : undefined));
        }
      }
    }
    const {consumer}=empty[index], elsewhere=elsewhereOf(key);
    const reason=asset && target.session?.assets===false ? "이 실행 도구는 대화마다 자산을 따로 적용할 수 없습니다." : empty[index].reason;
    return {...field,consumer,availability,changes,...(elsewhere ? {elsewhere} : {}),...(!changes.length ? {reason} : {}),
      ...(Object.values(availability).includes("separate") ? {separate_reason:reason} : {})};
  });
}

/** 지금 바꿀 수 있는 항목만 저장 요청별로 묶는다. path 는 그 요청에서 값을 넣을 자리다. */
export function editableSettings(controls:ReturnType<typeof settingsControls>) {
  const groups=new Map<string,{operation:Operation;layer:SettingLayer;settings:Array<{key:SettingKey;title:string;path:string}>}>();
  for(const {key,title,changes} of controls) for(const {operation,layer,path} of changes) {
    const id=operation+":"+layer;
    if(!groups.has(id)) groups.set(id,{operation,layer,settings:[]});
    groups.get(id)!.settings.push({key,title,path});
  }
  return [...groups.values()];
}
