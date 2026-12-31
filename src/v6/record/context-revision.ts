import { dataStores } from "../../db/data-stores.js";
import type { Db } from "../../db/client.js";
import { columnReady } from "../../db/column-ready.js";

/** 대화에 저장한 담당 — 직접 고른 담당이 먼저이고, 없으면 그 대화를 맡고 있는 담당이다(session-agent.ts heldAgentOf). */
async function assigned(db:Db):Promise<string> {
  const settings=`FROM org_session_assets a WHERE a.tenant_id=e.tenant_id AND a.session_id=e.id::text AND a.member_id=e.owner`;
  return `(SELECT s.agent_key FROM org_session_agent s WHERE s.session_id=e.id::text AND s.member_id=e.owner
        AND s.detached_at IS NULL ORDER BY s.id DESC LIMIT 1),
      (SELECT COALESCE(a.agent_key,a.applied->>'heldBy') ${settings})`
    + (await columnReady("org_session_state","held_agent",db) ? `,
      (SELECT s.held_agent FROM org_session_state s WHERE s.tenant_id=e.tenant_id AND s.id=e.id::text AND s.owner=e.owner
        AND NOT EXISTS (SELECT 1 ${settings}))` : "");
}

/** 승인된 지시의 변경은 기본 담당을 따르는 대화에도 전달한다. 개인 기억은 소유자 본인의 대화에만 보낸다. */
export async function markAgentContextChanged(db:Db,key:string,owner:string|null=null):Promise<void> {
  await dataStores.agents(db).query(`UPDATE execution_session e SET desired_revision=desired_revision+1
    WHERE ($2::text IS NULL OR e.owner=$2) AND COALESCE(${await assigned(db)},
      (SELECT a.key FROM agent_default d JOIN agent a ON a.id=d.agent_id WHERE d.id=1)
    )=$1`,[key,owner]);
}

/** 웍스의 기본 담당이 바뀌었다. 담당을 저장하지 않은 대화(라이블리 밖에서 직접 연 대화)는 다음 요청부터 바뀐 담당이 맡으므로 그 담당의 글을 다시 보낸다. */
export async function markDefaultAgentChanged(db:Db):Promise<void> {
  await dataStores.agents(db).query(`UPDATE execution_session e SET desired_revision=desired_revision+1
    WHERE COALESCE(${await assigned(db)}) IS NULL`);
}
