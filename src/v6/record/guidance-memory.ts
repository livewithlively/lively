// 승인한 업무 지침과 판단 기준은 지식 저장소의 담당별 문서다. 승인은 기존 변경안으로 받는다.
// 문서의 출처를 고정해 두면 판을 바꾸거나 원칙을 내린 뒤에도 같은 출처로 새 문서가 생기지 않는다.
import { dataStores } from "../../db/data-stores.js";
import { randomUUID } from "node:crypto";
import { itemsPool, type Db } from "../../db/client.js";
import type { Q, Row } from "./service.js";

/** 다른 에이전트의 개인 기록을 읽을 수 없는 화면도 승인한 업무 지침은 예전과 같이 읽는다.
 *  갱신 중 구버전이 생성한 행은 첫 이전 전에만 원래 지침 칸을 읽는다. */
export async function agentGuidance(agent:Row, db:Db=itemsPool):Promise<string|null> {
  const doc=(await db.query(`SELECT body_md,pinned,archived FROM knowledge_agent_memory
    WHERE owner_agent=$1 AND personal_member='' AND origin='instruction' AND origin_ref=$1`,[agent.id])).rows[0];
  if (doc) return doc.pinned && !doc.archived ? doc.body_md : null;
  return typeof agent.instructions_md==="string" ? agent.instructions_md : null;
}

type Guideline = {
  agentId:number; origin:"instruction"|"principle"|"belief"; ref:number;
  actor:string; title:string; value:string|null; sources?:number[]; pinned:boolean;
};

/** 같은 거래 안에서 원문, 변경 전 판, 승인자, 출처를 함께 보관한다. 일반 지식 검색에는 넣지 않는다. */
async function publish(q:Q,d:Guideline) {
  const previous=await q.one(`SELECT * FROM knowledge_agent_memory
    WHERE owner_agent=$1 AND personal_member='' AND origin=$2 AND origin_ref=$3 FOR UPDATE`,[d.agentId,d.origin,d.ref]);
  const body=d.value?.trim() ? d.value : "";
  const refs=[...new Set<number>([...previous?.derived_from ?? [],...d.sources ?? []])].sort((a,b)=>a-b);
  const pinned=!!body && d.pinned;
  if (previous) {
    if (previous.body_md===body && previous.pinned===pinned && previous.archived===!body &&
        previous.title===d.title && refs.join(",")===previous.derived_from.join(",")) return body;
    await dataStores.brain(q.tx).query(`UPDATE knowledge_agent_memory m SET title=$2,body_md=$3,author=$4,derived_from=$5,
      pinned=$6,archived=$7,version=version+1,updated_at=now(),
      history=history||jsonb_build_array(to_jsonb(m)-'history'-'tenant_id') WHERE id=$1`,
      [previous.id,d.title,body,d.actor,refs,pinned,!body]);
  } else {
    await dataStores.brain(q.tx).query(`INSERT INTO knowledge_agent_memory(name,owner_agent,author,title,body_md,derived_from,
      pinned,origin,origin_ref,archived) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      ["memory:"+randomUUID(),d.agentId,d.actor,d.title,body,refs,pinned,d.origin,d.ref,!body]);
  }
  return body;
}

export async function setAgentGuidance(q:Q,id:number,actor:string,value:string|null) {
  const body=await publish(q,{agentId:id,origin:"instruction",ref:id,actor,title:"일하는 방식",value,pinned:true});
  // 전환 중 구판도 현재 승인한 본문만 읽도록 같은 거래에서 맞춘다. 철회하면 옛 칸도 비운다.
  await dataStores.agents(q.tx).query(`UPDATE agent SET instructions_md=$2
    WHERE id=$1 AND instructions_md IS DISTINCT FROM $2`,[id,body || null]);
}

/** 시작 글에 싣는 고정 기억 한 건. 원칙은 번호를 밝힌다 — agent_brief 와 원칙 변경 제안이 같은 번호로 가리킨다. */
export const pinnedEntry = (body:string,principle:unknown=null):string =>
  (principle == null ? body : `[원칙 ${principle}] ${body}`).split("\n").map(line=>"> "+line).join("\n");

/** 원칙의 결정·사례·승격 이력은 원래 번호로 이어진다. 구판도 승인된 원문을 읽고 전사 승격에 쓴다. */
export const principleStatement = `coalesce((SELECT m.body_md FROM knowledge_agent_memory m WHERE
  m.owner_agent=p.agent_id AND m.personal_member='' AND m.origin='principle' AND m.origin_ref=p.id),p.statement)`;

export async function addPrinciple(q:Q,entry:Row) {
  if (entry.agent_id == null) return q.ins("principle",entry);
  const pr=await q.ins("principle",entry);
  await publish(q,{agentId:entry.agent_id,origin:"principle",ref:pr.id,actor:entry.created_by,
    title:"업무 원칙",value:entry.statement,pinned:true});
  return pr;
}

export async function retirePrinciple(q:Q,id:number,now:string,actor:string) {
  await q.upd("principle",{id},{status:"retired",valid_to:now});
  await dataStores.brain(q.tx).query(`UPDATE knowledge_agent_memory m SET author=$2,pinned=false,archived=true,version=version+1,updated_at=now(),
    history=history||jsonb_build_array(to_jsonb(m)-'history'-'tenant_id')
    WHERE origin='principle' AND origin_ref=$1 AND personal_member='' AND NOT archived`,[id,actor]);
}

/** 신념의 검증 수치와 과거 판은 결정·측정의 근거로 남긴다. 현재 채택된 담당의 정성적 판단만 소환한다. */
export async function adoptBelief(q:Q,beliefId:number,actor:string) {
  const b=await q.one(`SELECT a.id,b.question,v.claim,ARRAY(SELECT DISTINCT e.source_id FROM belief_evidence e
      WHERE e.belief_id=b.id AND e.source_id IS NOT NULL AND e.status='active') AS sources
    FROM belief b JOIN belief_version v ON v.belief_id=b.id AND v.valid_to IS NULL
    JOIN belief_candidate c ON c.id=v.candidate_id AND c.status='adopted'
    JOIN agent a ON c.created_by='agent:'||a.key
    WHERE b.id=$1 AND b.kind IN ('criterion','fact') AND b.status='active' AND v.state='claim'`,[beliefId]);
  await dataStores.brain(q.tx).query(`UPDATE knowledge_agent_memory m SET pinned=false,archived=true,version=version+1,updated_at=now(),
    history=history||jsonb_build_array(to_jsonb(m)-'history'-'tenant_id')
    WHERE origin='belief' AND origin_ref=$1 AND owner_agent IS DISTINCT FROM $2 AND NOT archived`,[beliefId,b?.id ?? null]);
  if (b) await publish(q,{agentId:b.id,origin:"belief",ref:beliefId,actor,title:String(b.question).slice(0,120),
    value:b.claim,pinned:false,sources:b.sources});
}
