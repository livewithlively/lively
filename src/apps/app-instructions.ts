// 앱 안내문의 본문은 보관하지 않는다. 하네스가 같은 실행·연결에서 실제로 출력한 판만 대조한다.
import { dataStores } from "../db/data-stores.js";
import { createHash } from "node:crypto";
import { itemsPool } from "../db/client.js";
import type { sessionAssetsFor } from "../agent-runtime/session-assets.js";
import type { OrgApp } from "../org/store/apps.js";
import { workspace } from "../agent-runtime/session-asset-access.js";
import type { SessionAppRow } from "./session-apps.js";

export type SessionState = NonNullable<Awaited<ReturnType<typeof sessionAssetsFor>>>;
type Attachment = Pick<SessionAppRow,"app_id"|"attached_at"|"session_id">;
type Version = Pick<OrgApp,"current_version_no"|"version">;
export function instructionsSelected(session:SessionState, id:string):boolean {
  return !session.ended && session.apps.some(a=>a.id===id && a.state==="connected") &&
    session.active.some(a=>a.kind==="hook" && a.id==="session-apps-inject" && a.source==="workspace" && a.approved!==false);
}

export function instructionMark(session:SessionState,memberId:string,row:Attachment,
  version:Version,text:string):string {
  return createHash("sha256").update(JSON.stringify([workspace(),row.session_id,memberId,session.runId,
    session.revision,row.app_id,row.attached_at,version.current_version_no??null,version.version??null,text.trim()])).digest("hex");
}

// 일치하던 연결이 회신 전에 해제·재연결되면 기록하지 않는다. 구 실행의 응답은 새 실행에 남기지 않는다.
// 고른 것이 없는 대화에는 저장한 설정이 없으므로 연 사람과 열려 있는지만 본다.
export async function markInstructions(session:SessionState,memberId:string,verified:readonly {app_id:string;attached_at:string;delivery:string}[]) {
  if (!verified.length) return 0;
  const res=await dataStores.agents(itemsPool).query(`UPDATE org_session_app a SET instruction_receipt=r.delivery
    FROM jsonb_to_recordset($1::jsonb) AS r(app_id text, attached_at timestamptz, delivery text)
    WHERE a.tenant_id=$2 AND a.session_id=$3
      AND a.app_id=r.app_id AND a.detached_at IS NULL AND date_trunc('milliseconds',a.attached_at)=r.attached_at
      AND (EXISTS (SELECT 1 FROM org_session_assets s WHERE s.tenant_id=a.tenant_id AND s.session_id=a.session_id
          AND s.member_id=$4 AND s.run_id=$5 AND s.revision=$6 AND s.ended_at IS NULL)
        OR NOT EXISTS (SELECT 1 FROM org_session_assets s WHERE s.tenant_id=a.tenant_id AND s.session_id=a.session_id)
          AND EXISTS (SELECT 1 FROM org_session_state s WHERE s.tenant_id=a.tenant_id AND s.id=a.session_id AND s.owner=$4 AND s.exited_at IS NULL))`,
    [JSON.stringify(verified),workspace(),session.sessionId,memberId,session.runId,session.revision]);
  return res.rowCount??0;
}

export async function instructionStatus(session:SessionState|null,memberId:string,app:OrgApp) {
  if (!session) return undefined;
  const guide=(app.manifest as {agent?:{instructions?:unknown}}|null)?.agent?.instructions;
  if (typeof guide!=="string" || !guide.trim()) return undefined;
  if (!instructionsSelected(session,app.id)) return {applied:false,
    reason:session.ended?"대화가 끝났습니다.":"이 대화에서 앱 안내를 전달하는 훅을 사용할 수 없습니다."};
  const {rows}=await itemsPool.query(`SELECT instruction_receipt,attached_at FROM org_session_app
    WHERE tenant_id=$1 AND session_id=$2 AND app_id=$3 AND detached_at IS NULL`,[workspace(),session.sessionId,app.id]);
  if (!rows[0]?.instruction_receipt) return {applied:null,reason:"이 대화에서 안내를 전달한 기록이 없습니다."};
  const current=instructionMark(session,memberId,{session_id:session.sessionId,app_id:app.id,
    attached_at:new Date(rows[0].attached_at).toISOString()},app,guide);
  return current===rows[0].instruction_receipt ? {applied:true,reason:"이 대화의 훅이 현재 안내를 출력했습니다."} :
    {applied:false,reason:"현재 안내는 다음 입력에서 다시 전달합니다."};
}
