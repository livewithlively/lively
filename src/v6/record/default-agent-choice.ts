// 웍스의 기본 담당을 관리자가 고른다(#7056). 담당을 정하지 않은 새 대화와 메신저 요청을 맡는다.
//  라이블리에서 이미 연 대화는 지금까지의 담당이 계속 맡고, 문답만 넘길 수 있는 대화는 다시 열 때 바뀐 담당이 이어받는다(session-agent.ts). 직접 고른 담당은 그대로다.
//  기억을 검토하는 리더는 따라 바뀌지 않는다. 정한 적이 없으면 종전 기본 담당을 리더로 적어 둔다.
import { dataStores } from "../../db/data-stores.js";
import { itemsPool, withTx, type Db } from "../../db/client.js";
import { needColumn } from "../../db/column-ready.js";
import { currentWorkspaceId } from "../../agent-runtime/ports.js";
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

/** 담당을 저장하지 않은 대화에 지금까지의 기본 담당을 적는다. 적지 않으면 다음 요청부터 바뀐 담당이 이전 담당의 글과 기억이 실린 원문을 이어받는다.
 *  담당을 직접 고른 대화에는 적지 않는다. 라이블리가 열지 않은 대화(discovered)에도 적지 않는다. 담당의 개인 기억이 실리지 않고 다시 여는 자리도 없다. */
async function holdOpenConversations(db: Db, agent: string): Promise<void> {
  await needColumn("org_session_state", "held_agent", db);
  const at = [agent, currentWorkspaceId()];
  await dataStores.agents(db).query(`UPDATE org_session_state s SET held_agent=$1
    WHERE s.tenant_id=$2 AND s.held_agent IS NULL AND s.superseded_by IS NULL AND NOT s.discovered
      AND NOT EXISTS (SELECT 1 FROM org_session_agent g WHERE g.session_id=s.id AND g.member_id=s.owner AND g.detached_at IS NULL)
      AND NOT EXISTS (SELECT 1 FROM org_session_assets a WHERE a.tenant_id=s.tenant_id AND a.session_id=s.id AND a.member_id=s.owner)`, at);
  await dataStores.agents(db).query(`UPDATE org_session_assets a SET applied=applied||jsonb_build_object('heldBy',$1::text)
    WHERE a.tenant_id=$2 AND a.agent_key IS NULL AND NOT a.applied ? 'heldBy' AND NOT a.applied ? 'agentHandoff'
      AND NOT EXISTS (SELECT 1 FROM org_session_agent g WHERE g.session_id=a.session_id AND g.member_id=a.member_id AND g.detached_at IS NULL)`, at);
}

/** was — 화면이 보고 있던 기본 담당. 그사이 다른 관리자가 바꿨으면 덮어쓰지 않는다. */
export async function setDefaultAgent(member: string, choice: { agent: string; was: string | null }): Promise<DefaultAgentSettings> {
  try { return await change(member, choice); }
  catch (e) {
    // 여러 대화의 행을 한 번에 잠그므로 같은 대화를 저장하던 쪽과 서로 기다릴 수 있다. 되돌려진 뒤 한 번 더 한다.
    if ((e as { code?: string })?.code !== "40P01") throw e;
    return change(member, choice);
  }
}

async function change(member: string, choice: { agent: string; was: string | null }): Promise<DefaultAgentSettings> {
  return withTx(async db => {
    await lockDefaultAgent(db);
    const { agents, now } = await read(db);
    if ((now?.key ?? null) !== choice.was) throw new HttpError(409, "기본 담당이 바뀌었습니다. 다시 확인하세요.");
    const next = agents.find(a => a.key === choice.agent);
    if (!next) throw new HttpError(400, "활동 중인 에이전트를 선택하세요.");
    if (now?.key === next.key) return shown({ agents, now });
    if (now) await dataStores.agents(db).query(`INSERT INTO agent_memory_leadership(key,leader_id,target_ids,version,updated_by)
      VALUES ('leader',$1,NULL,1,$2) ON CONFLICT (tenant_id,key) DO NOTHING`, [now.agent_id, member]);
    // 대화를 다시 여는 쪽도 대화를 잠근 다음에 기본 담당을 읽는다. 순서가 다르면 서로 기다린다.
    if (now) await holdOpenConversations(db, now.key);
    const set = [next.id, next.like_member ?? true, member];
    const updated = await dataStores.agents(db).query(`UPDATE agent_default SET agent_id=$1,source='chosen',like_member=$2,change_request_id=NULL,set_by=$3,set_at=now() WHERE id=1`, set);
    if (!updated.rowCount) await dataStores.agents(db).query(`INSERT INTO agent_default(id,agent_id,source,like_member,set_by) VALUES (1,$1,'chosen',$2,$3)`, set);
    await markDefaultAgentChanged(db);
    await auditOrgContent("agent_default", "default", "update", { agent: now?.key ?? null }, { agent: next.key }, { actor: member, source: "web" }, undefined, db);
    return defaultAgentSettings(db);
  });
}
