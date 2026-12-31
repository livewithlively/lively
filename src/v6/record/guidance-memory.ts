// 승인한 업무 지침과 판단 기준은 지식 저장소의 담당별 문서다. 승인은 기존 변경안으로 받는다.
// 문서의 출처를 고정해 두면 판을 바꾸거나 원칙을 내린 뒤에도 같은 출처로 새 문서가 생기지 않는다.
import { dataStores } from "../../db/data-stores.js";
import { randomUUID } from "node:crypto";
import { itemsPool, type Db } from "../../db/client.js";
import type { MemoryScope } from "./memory-scope.js";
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

/** 시작 글에 싣는 고정 기억 한 건. 원칙은 번호를 밝힌다 — agent_brief 가 같은 번호로 가리킨다. */
export const pinnedEntry = (body:string,principle:unknown=null):string =>
  (principle == null ? body : `[원칙 ${principle}] ${body}`).split("\n").map(line=>"> "+line).join("\n");

/** 승인한 원칙의 글. 담당이 제 기억에서 고친 글은 본인의 실행만 읽는다 — 화면 · 그린 문서 · 전사 승격은 승인한 글을 쓴다.
 *  중간 판은 글 자리에 기억의 이름을 적었다. 그 행은 이름이 가리키는 글을 읽는다. */
export const principleStatement = `coalesce((SELECT m.body_md FROM knowledge_agent_memory m WHERE
  m.name=p.statement AND m.owner_agent=p.agent_id),p.statement)`;
/** 아직 싣는 원칙인가 — 담당이 고정을 풀었거나 보관한 원칙은 이력으로만 남는다. */
export const principleHeld = `NOT EXISTS (SELECT 1 FROM knowledge_agent_memory m WHERE m.owner_agent=p.agent_id AND m.personal_member=''
  AND m.origin='principle' AND m.origin_ref=p.id AND (m.archived OR NOT m.pinned))`;

/** 늘 따르는 글 한 건 — id 가 있으면 원칙이고, memory 가 있으면 본인이 knowledge_save 로 고칠 수 있는 기억이다. */
export interface Standing { id:number|null; statement:string; rationale_md:string|null; company:boolean; cases:number; memory?:string }
/**
 * 에이전트가 늘 따르는 글 — 웍스 공통 원칙과 그 에이전트의 고정 기억(#6933). agent_brief 와 그 지문, 결정을 정할 때 다시 보이는 목록이 함께 쓴다.
 *  scope 는 본인의 독립 실행에만 있다. 그때는 지금의 기억을 싣고, 다른 자리에는 승인한 원칙의 글만 싣는다.
 */
export async function standingPrinciples(q:Q,agent:Row,scope?:MemoryScope|null):Promise<Standing[]> {
  const rows=await q.all(`SELECT p.id, ${principleStatement} AS statement, p.rationale_md, (p.agent_id IS NULL) AS company,
      (SELECT count(*)::int FROM principle_case pc WHERE pc.principle_id=p.id) AS cases
    FROM principle p WHERE p.status='active' AND (p.agent_id IS NULL OR p.agent_id=$1) AND ${principleHeld} ORDER BY p.agent_id NULLS FIRST, p.id`,[agent.id]) as Standing[];
  if (!scope || scope.personal || Number(scope.id)!==Number(agent.id)) return rows;
  const { findMemories }=await import("../knowledge-memory.js");
  const pinned=(await findMemories(scope,{pinnedOnly:true,limit:500},q.tx)).rows;
  const [company,mine]=[true,false].map(all=>rows.filter(p=>p.company===all)), docs=new Map(pinned.map(m=>[m.origin==="principle" ? Number(m.origin_ref) : m.name,m]));
  // 승인한 원칙을 같은 순서로 먼저 둔다. 다른 자리의 목록과 순서가 다르면 지문이 달라진다.
  const approved=mine.flatMap(p=>{ const m=docs.get(Number(p.id)); docs.delete(Number(p.id)); return m ? [{...p,statement:m.body_md,memory:m.name}] : []; });
  return [...company,...approved,...[...docs.values()].map(m=>({id:null,statement:m.body_md,rationale_md:null,company:false,cases:0,memory:m.name}))];
}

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
