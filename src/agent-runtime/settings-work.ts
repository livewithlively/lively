// 읽기와 변경은 기존 업무·호출 규칙의 권한과 판을 공유한다. 여기서 별도 저장소나
// 승인 절차를 만들지 않는다. 주체와 실제 수신자가 결정되는 모의 실행은 previewWork에서 한다.
import { capAllowed } from "../capabilities/cap-permission.js";
import { recordCapabilities } from "../capabilities/record.js";
import type { CapabilityCtx } from "../capabilities/types.js";
import type { LivelyUser } from "../context.js";
import { itemsPool } from "../db/client.js";
import { HttpError } from "../http-error.js";
import type { Routine } from "../v6/record/agent-spec.js";
import { dutyRevision } from "../v6/record/self-duty.js";
import { proposedWorkSettings, limitedWorkSettings } from "../v6/record/work-limits.js";
import { evaluateSettings } from "./settings-evaluation.js";
import { settingsRevision } from "./settings-report.js";
import { SettingError } from "./settings.js";
import type { TriggerSpec } from "./work-trigger.js";
import { sessionToolFilter } from "./session-assets.js";

type Duties={revision:string;editable:boolean;apply_allowed:boolean};
type Query={agent_key:string;duty?:string;trigger?:string};

export async function storedWorkSettings(user:LivelyUser,ctx:CapabilityCtx|undefined,input:Query) {
  const allowed=await sessionToolFilter(user);
  const access=(name:string)=>{
    const cap=recordCapabilities.find(c=>c.name===name);
    return cap && capAllowed(user,cap) && allowed(name) ? cap : undefined;
  };
  const read=access("agent_duties");
  if (!read || (input.trigger && !access("agent_triggers"))) {
    throw new HttpError(403,"이 업무와 호출 규칙의 설정을 조회할 권한이 없습니다.");
  }
  const rights=await read.handler({agent:input.agent_key},user,ctx) as Duties;
  // 승인자와 업무가 조회 도중 교체되면 서로 다른 판의 결과를 합치지 않는다.
  const row=(await itemsPool.query(`SELECT a.id,a.updated_at,a.routines,a.run_setup,
    t.spec,t.revision AS trigger_revision,t.locked
    FROM agent a LEFT JOIN agent_work_trigger t ON t.tenant_id=a.tenant_id AND t.agent_key=a.key
      AND t.key=$2 AND NOT t.archived WHERE a.key=$1`,[input.agent_key,input.trigger ?? null])).rows[0];
  // 기록 서비스의 조회는 bigint 기본키를 정수로 읽고 일반 저장소는 문자열로 돌려준다.
  if(!row || dutyRevision({...row,id:Number(row.id)})!==rights.revision) throw new HttpError(409,"업무 설정이 변경되었습니다. 다시 불러와 주세요.");
  const spec:TriggerSpec|undefined=row.spec ?? undefined;
  const dutyKey=input.duty ?? spec?.duty;
  const duty=(row.routines as Routine[]|undefined)?.find(d=>d.key===dutyKey);
  if ((input.trigger && (!spec || dutyKey!==spec.duty)) || (dutyKey && !duty)) {
    throw new HttpError(404,"이 담당의 업무와 호출 규칙을 확인해 주세요.");
  }
  const editable={
    agent:!!access("agent_define") && rights.editable,
    ...(duty ? {duty:rights.editable && !!access("agent_duty_set")} : {}),
    ...(spec ? {trigger:rights.editable && !row.locked && !!access("agent_trigger_set")} : {}),
  };
  try {
    const {effective,requestedTimeout}=await limitedWorkSettings(proposedWorkSettings(row,duty,spec));
    return {agent_key:input.agent_key,duty:dutyKey,trigger:input.trigger,editable,
      duty_revision:rights.revision,trigger_revision:spec ? Number(row.trigger_revision) : undefined,
      settings_revision:settingsRevision(effective),settings:evaluateSettings(effective),
      ...(requestedTimeout ? {requested_timeout:requestedTimeout} : {})};
  } catch(e) {
    if (e instanceof SettingError) throw new HttpError(409,"저장된 업무가 현재 실행 한도를 넘습니다. 실행 설정을 확인해 주세요.");
    throw e;
  }
}
