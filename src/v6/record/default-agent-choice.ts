// 웍스의 기본 담당을 관리자가 고른다(#7056). 담당을 정하지 않은 대화와 메신저 요청을 맡는다.
//  담당을 저장한 대화는 그 담당으로 이어가고 다시 열 때 바뀐 담당이 맡는다(session-agent.ts). 직접 고른 담당은 그대로다.
//  기억을 검토하는 리더는 따라 바뀌지 않는다. 정한 적이 없으면 종전 기본 담당을 리더로 적어 둔다.
import { dataStores } from "../../db/data-stores.js";
import { itemsPool, withTx, type Db } from "../../db/client.js";
import { HttpError } from "../../http-error.js";
import { auditOrgContent } from "../content-audit.js";
import { effectiveRequesters } from "./agent-spec.js";
import { markDefaultAgentChanged } from "./context-revision.js";
import { lockDefaultAgent } from "./default-agent.js";

interface Candidate { id: string; key: string; name: string; requesters: unknown; like_member: boolean | null }
export interface DefaultAgentSettings {
  agent: string | null;
  /** everyone = 구성원 누구나 요청할 수 있다. 아니면 요청할 수 없는 사람은 담당 없이 대화한다. */
  agents: Array<{ key: string; name: string; everyone: boolean }>;
}

async function read(db: Db) {
  const agents = (await db.query(`SELECT id,key,name,requesters,like_member FROM agent
    WHERE stage NOT IN ('paused','retired') ORDER BY name,id`)).rows as Candidate[];
  const now = (await db.query(`SELECT d.agent_id,a.key FROM agent_default d JOIN agent a ON a.id=d.agent_id WHERE d.id=1`)).rows[0] as
    { agent_id: string; key: string } | undefined;
  return { agents, now };
}
const shown = ({ agents, now }: Awaited<ReturnType<typeof read>>): DefaultAgentSettings => ({ agent: now?.key ?? null,
  agents: agents.map(a => ({ key: a.key, name: a.name, everyone: effectiveRequesters(a.requesters).some(r => r.kind === "all") })) });

export async function defaultAgentSettings(db: Db = itemsPool): Promise<DefaultAgentSettings> {
  return shown(await read(db));
}

/** was — 화면이 보고 있던 기본 담당. 그사이 다른 관리자가 바꿨으면 덮어쓰지 않는다. */
export async function setDefaultAgent(member: string, choice: { agent: string; was: string | null }): Promise<DefaultAgentSettings> {
  return withTx(async db => {
    await lockDefaultAgent(db);
    const { agents, now } = await read(db);
    if ((now?.key ?? null) !== choice.was) throw new HttpError(409, "기본 담당이 바뀌었습니다. 다시 확인하세요.");
    const next = agents.find(a => a.key === choice.agent);
    if (!next) throw new HttpError(400, "활동 중인 에이전트를 선택하세요.");
    if (now?.key === next.key) return shown({ agents, now });
    if (now) await dataStores.agents(db).query(`INSERT INTO agent_memory_leadership(key,leader_id,target_ids,version,updated_by)
      VALUES ('leader',$1,NULL,1,$2) ON CONFLICT (tenant_id,key) DO NOTHING`, [now.agent_id, member]);
    const set = [next.id, next.like_member ?? true, member];
    const updated = await dataStores.agents(db).query(`UPDATE agent_default SET agent_id=$1,source='chosen',like_member=$2,change_request_id=NULL,set_by=$3,set_at=now() WHERE id=1`, set);
    if (!updated.rowCount) await dataStores.agents(db).query(`INSERT INTO agent_default(id,agent_id,source,like_member,set_by) VALUES (1,$1,'chosen',$2,$3)`, set);
    await markDefaultAgentChanged(db);
    await auditOrgContent("agent_default", "default", "update", { agent: now?.key ?? null }, { agent: next.key }, { actor: member, source: "web" }, undefined, db);
    return defaultAgentSettings(db);
  });
}
