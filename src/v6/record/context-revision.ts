import { dataStores } from "../../db/data-stores.js";
import type { Db } from "../../db/client.js";

/** 승인된 지시의 변경은 기본 담당을 따르는 대화에도 전달한다. 개인 기억은 소유자 본인의 대화에만 보낸다. */
export async function markAgentContextChanged(db:Db,key:string,owner:string|null=null):Promise<void> {
  await dataStores.agents(db).query(`UPDATE execution_session e SET desired_revision=desired_revision+1
    WHERE ($2::text IS NULL OR e.owner=$2) AND COALESCE(
      (SELECT s.agent_key FROM org_session_agent s WHERE s.session_id=e.id::text AND s.member_id=e.owner
        AND s.detached_at IS NULL ORDER BY s.id DESC LIMIT 1),
      (SELECT a.key FROM agent_default d JOIN agent a ON a.id=d.agent_id WHERE d.id=1)
    )=$1`,[key,owner]);
}
