import { dataStores } from "../db/data-stores.js";
import { createHash } from "node:crypto";
import { itemsPool, type Db } from "../db/client.js";
import { TENANT_DEFAULT_EXPR } from "../db/tenant-column.js";
import { HttpError } from "../http-error.js";
import { preferencesFor, sessionPreferences, type SessionPreferences } from "./entry-settings.js";
import { explainGuide, type Guide, type Purpose } from "./guidance.js";

// 한 명이 같은 번호를 이어 열 때만 유지한다. 권한을 나타내는 항목과 일회 선택은 저장하지 않는다.
export type SavedPreferences = { revision:string; values:SessionPreferences };
const subject = (session:string, owner:string) => JSON.stringify([session,owner]);

export async function readPreferences(session:string, owner:string, db:Db = itemsPool):Promise<SavedPreferences> {
  try {
    const row = (await db.query(`SELECT revision,settings FROM agent_run_settings WHERE tenant_id=${TENANT_DEFAULT_EXPR}
      AND layer='session' AND subject=$1 AND updated_by=$2 ORDER BY revision DESC LIMIT 1`,[subject(session,owner),owner])).rows[0];
    return {revision:String(row?.revision ?? "0"),values:preferencesFor(sessionPreferences,row?.settings) ?? {}};
  } catch(error) {
    if(db===itemsPool && ["42P01","42703"].includes(String((error as {code?:unknown}).code))) return {revision:"0",values:{}};
    throw error;
  }
}

export async function savePreferences(db:Db,session:string,owner:string,previous:string,next:SessionPreferences,opening=false):Promise<SavedPreferences> {
  const revision = (BigInt(previous)+1n).toString();
  const values = preferencesFor(sessionPreferences,next) ?? {};
  const updated = await dataStores.agents(db).query(`INSERT INTO agent_run_settings(layer,subject,revision,settings,updated_by)
    VALUES ('session',$1,$2,$3::jsonb,$4) ON CONFLICT DO NOTHING RETURNING revision`,[subject(session,owner),revision,values,owner]);
  if (!updated.rowCount) throw new HttpError(409,"이 대화의 설정이 바뀌었습니다. 다시 불러와 주세요.");
  // 첫 담당은 이미 주입할 판을 예약했다. 실패하면 예약한 그 판만 해제할 수 있어야 한다.
  if(!opening) await dataStores.agents(db).query(`UPDATE execution_session SET desired_revision=desired_revision+1
    WHERE tenant_id=${TENANT_DEFAULT_EXPR} AND id=$1 AND owner=$2`,[session,owner]);
  return {revision,values};
}

/** 새 세션을 열지 못했을 때 이 생성이 작성한 첫 설정만 정리한다. */
export async function releaseOpeningPreferences(db:Db,session:string,owner:string):Promise<void> {
  await dataStores.agents(db).query(`DELETE FROM agent_run_settings a WHERE a.tenant_id=${TENANT_DEFAULT_EXPR}
    AND a.layer='session' AND a.subject=$1 AND a.updated_by=$2 AND a.revision=1
    AND NOT EXISTS (SELECT 1 FROM agent_run_settings b WHERE b.tenant_id=a.tenant_id
      AND b.layer=a.layer AND b.subject=a.subject AND b.revision>a.revision)`,[subject(session,owner),owner]);
}

// 후속 요청에서 이미 받은 판인지 확인하는 번호다. 기존 훅이 읽는 15자리 이내의 숫자를 유지한다.
// carried — 역할은 대화에 따로 실린다. 이 글에는 넣지 않되 역할과 같은 문단은 안내에서도 뺀다.
export function conversationGuide(guide:Guide, purpose:Purpose, preferences:SavedPreferences,role="",carried=false) {
  const {notes,response} = preferences.values;
  const revision = preferences.revision === "0" && !role ? guide.revision : Number.parseInt(createHash("sha256")
    .update(JSON.stringify([guide.revision,preferences.revision,purpose,role])).digest("hex").slice(0,12),16).toString();
  const result = explainGuide(guide,purpose,[
    ...(notes ? [{id:"이 대화의 작업 메모",body:notes,version:preferences.revision}] : []),
    ...(response ? [{id:"이번 요청에 따로 정한 답변 방식이 없을 때",body:response,version:preferences.revision}] : []),
  ],role ? role.split(/\n\n+/).map(x=>x.replace(/^## [^\n]+\n/,"")) : []);
  return {...result,text:[result.text,carried ? "" : role].filter(Boolean).join("\n\n"),revision};
}
