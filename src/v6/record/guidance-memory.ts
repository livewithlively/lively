// 승인한 업무 지침과 판단 기준은 지식 저장소의 담당별 문서다. 승인은 기존 변경안으로 받는다.
// 문서의 출처를 고정해 두면 판을 바꾸거나 원칙을 내린 뒤에도 같은 출처로 새 문서가 생기지 않는다.
import type pg from "pg";
import { dataStores } from "../../db/data-stores.js";
import { randomUUID } from "node:crypto";
import { itemsPool, withTx, type Db } from "../../db/client.js";
import { HttpError } from "../../http-error.js";
import type { Settings } from "../../agent-runtime/settings.js";
import { findMemories, memoryDenied, memoryMissing, memoryView } from "../knowledge-memory.js";
import { markAgentContextChanged } from "./context-revision.js";
import { memoryReady, needMemory, type MemoryScope } from "./memory-scope.js";
import type { Q, Row } from "./service.js";

/** 다른 에이전트의 개인 기록을 읽을 수 없는 화면도 승인한 업무 지침은 예전과 같이 읽는다.
 *  갱신 중 구버전이 생성한 행은 첫 이전 전에만 원래 지침 칸을 읽는다. 출처 칸을 더하기 전에도 같다. */
export async function agentGuidance(agent:Row, db:Db=itemsPool):Promise<string|null> {
  const doc=await memoryReady(db) ? (await db.query(`SELECT body_md,pinned,archived FROM knowledge_agent_memory
    WHERE owner_agent=$1 AND personal_member='' AND origin='instruction' AND origin_ref=$1`,[agent.id])).rows[0] : null;
  if (doc) return doc.pinned && !doc.archived ? doc.body_md : null;
  return typeof agent.instructions_md==="string" ? agent.instructions_md : null;
}
/** 담당의 정보가 실행 설정에서 차지하는 자리. 역할과 일하는 방식은 그 글을 실은 실행에만 넣는다. */
export const agentSettings = (agent:Row, role:unknown, style:string|null):Settings => ({
  profile:{name:String(agent.name)},lifecycle:String(agent.stage),
  ...(agent.sponsor_member ? {reviewers:[String(agent.sponsor_member)]} : {}),
  ...(role ? {role:String(role)} : {}),...(style ? {workingStyle:style} : {}),
});
/** 대화와 위탁처럼 담당을 번호로만 아는 실행의 미리보기가 쓴다. 담당이 없으면 빈 값이다. */
export async function assignedSettings(key:string|null|undefined, sent:boolean):Promise<Settings> {
  const agent=key ? (await itemsPool.query("SELECT * FROM agent WHERE key=$1",[key])).rows[0] : null;
  return agent ? agentSettings(agent,sent && agent.charter_md,sent ? await agentGuidance(agent) : null) : {};
}
/** 고정을 풀어 실행에 싣지 않는 업무 지침이 기억에 남아 있나. */
export async function guidanceUnpinned(agentId:unknown, db:Db):Promise<boolean> {
  return await memoryReady(db) && (await db.query(`SELECT 1 FROM knowledge_agent_memory
    WHERE owner_agent=$1 AND personal_member='' AND origin='instruction' AND origin_ref=$1 AND NOT pinned AND NOT archived`,[agentId])).rows.length>0;
}

type Guideline = {
  agentId:number; origin:"instruction"|"principle"|"belief"; ref:number;
  actor:string; title:string; value:string|null; sources?:number[]; pinned:boolean;
};

/** 같은 거래 안에서 원문, 변경 전 판, 승인자, 출처를 함께 보관한다. 일반 지식 검색에는 넣지 않는다.
 *  출처 칸을 더하기 전이면 종전 칸에만 적는다 — 표를 고치는 절차(migrateAgentGuidance)가 그 글을 옮긴다. */
async function publish(q:Q,d:Guideline) {
  const body=d.value?.trim() ? d.value : "";
  if (!await memoryReady(q.tx)) return body;
  const previous=await q.one(`SELECT * FROM knowledge_agent_memory
    WHERE owner_agent=$1 AND personal_member='' AND origin=$2 AND origin_ref=$3 FOR UPDATE`,[d.agentId,d.origin,d.ref]);
  const refs=[...new Set<number>([...previous?.derived_from ?? [],...d.sources ?? []])].sort((a,b)=>a-b);
  // 판단 기준은 고정하지 않고 저장하되, 사람이 고정해 둔 것은 새 판에서도 고정한다.
  const pinned=!!body && (d.pinned || (!!previous?.pinned && !previous.archived));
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

/** 승인을 거친 기억의 출처와 그 내용을 바꾸는 변경안. 고정은 그 변경을 판정하는 사람이 바꾼다. */
const CHANGE_OF:Readonly<Record<string,string>> = { instruction:"agent_change", principle:"principle_change", belief:"belief_decision" };
/** 이 사람이 담당의 독립 업무 기억을 고정하거나 해제할 수 있는 출처. 멈추거나 물러난 담당의 기억은 바꾸지 않는다. */
export async function mayPin(db:pg.PoolClient,agentId:number,person:string,admin:boolean) {
  const { judgeOf, wrap } = await import("./service.js");
  const q=wrap(db,{},"agent_memory_pin");
  const a=await q.one("SELECT sponsor_member FROM agent WHERE id=$1 AND stage NOT IN ('paused','retired')",[agentId]);
  const by=new Map<string,boolean>([["memory",!!a && (admin || a.sponsor_member===person)]]);
  for (const [origin,kind] of Object.entries(CHANGE_OF)) by.set(origin,!!a && (admin ||
    await judgeOf(q,{kind,agent_id:agentId,payload:{patch:{instructions_md:null}}})===person));
  return (origin:string)=>by.get(origin)===true;
}

/** 사람이 화면에서 담당의 업무 기억을 고정하거나 해제한다. 본문·출처·승인 이력은 그대로 두고 이전 판을 남긴다. */
export async function pinWorkMemory(scope:MemoryScope,person:string,admin:boolean,input:{name:string;expected_version:number;pinned:boolean}) {
  return withTx(async db=>{
    await needMemory(db);
    const live=await db.query("SELECT id FROM agent WHERE id=$1 AND stage NOT IN ('paused','retired') FOR UPDATE",[scope.id]);
    if (!live.rowCount) throw memoryDenied();
    const old=(await findMemories(scope,{name:input.name},db,person)).rows[0];
    if (!old) throw memoryMissing();
    if (!(await mayPin(db,scope.id,person,admin))(old.origin)) throw new HttpError(403,"이 지침의 변경을 판정하는 사람만 고정을 바꿀 수 있습니다.");
    if (old.version!==input.expected_version) throw new HttpError(409,"최신 기억을 읽고 그 버전으로 저장하세요.");
    if (old.pinned===input.pinned) return {knowledge:memoryView(old,true),unchanged:true};
    const doc=(await dataStores.brain(db).query(`UPDATE knowledge_agent_memory m SET pinned=$2,version=version+1,updated_at=now(),
      history=history||jsonb_build_array(to_jsonb(m)-'history'-'tenant_id') WHERE id=$1 AND version=$3 RETURNING *`,
      [old.id,input.pinned,old.version])).rows[0];
    if (!doc) throw new HttpError(409,"최신 기억을 다시 읽어 주세요.");
    if (old.origin==="instruction") {
      // 구판 서버는 옛 칸을 읽는다. 해제하면 비우고 다시 고정하면 같은 본문을 되돌린다.
      await dataStores.agents(db).query("UPDATE agent SET instructions_md=$2 WHERE id=$1",[scope.id,input.pinned ? doc.body_md : null]);
      await markAgentContextChanged(db,scope.key);
    }
    await dataStores.agents(db).query(`INSERT INTO agent_memory_review (kind,actor,requester,agent_id,target_id,purpose,memory_id,memory_version)
      VALUES ('save',$1,$1,$2,$2,$3,$4,$5)`,[person,scope.id,input.pinned ? "사람이 화면에서 고정" : "사람이 화면에서 고정 해제",doc.id,doc.version]);
    return {knowledge:memoryView(doc,true)};
  });
}

/** 시작 글에 싣는 고정 기억 한 건. 원칙은 번호를 밝힌다 — agent_brief 가 같은 번호로 가리킨다. */
export const pinnedEntry = (body:string,principle:unknown=null):string =>
  (principle == null ? body : `[원칙 ${principle}] ${body}`).split("\n").map(line=>"> "+line).join("\n");

/** 승인한 원칙의 글. 담당이 제 기억에서 고친 글은 본인의 실행만 읽는다 — 화면 · 그린 문서 · 전사 승격은 승인한 글을 쓴다.
 *  중간 판은 글 자리에 기억의 이름을 적었다. 그 행은 이름이 가리키는 글을 읽는다. */
export const principleStatement = `coalesce((SELECT m.body_md FROM knowledge_agent_memory m WHERE
  m.name=p.statement AND m.owner_agent=p.agent_id),p.statement)`;
/** 아직 싣는 원칙인가 — 담당이 고정을 풀었거나 보관한 원칙은 이력으로만 남는다. 고정 칸을 더하기 전에는 승인한 원칙을 모두 싣는다. */
export const principleHeld = async (db:Db):Promise<string> => await memoryReady(db) ? `NOT EXISTS (SELECT 1 FROM knowledge_agent_memory m
  WHERE m.owner_agent=p.agent_id AND m.personal_member='' AND m.origin='principle' AND m.origin_ref=p.id AND (m.archived OR NOT m.pinned))` : "true";

/** 늘 따르는 글 한 건 — id 가 있으면 원칙이고, memory 가 있으면 본인이 knowledge_save 로 고칠 수 있는 기억이다. */
export interface Standing { id:number|null; statement:string; rationale_md:string|null; company:boolean; cases:number; memory?:string }
/**
 * 에이전트가 늘 따르는 글 — 웍스 공통 원칙과 그 에이전트의 고정 기억(#6933). agent_brief 와 그 지문, 결정을 정할 때 다시 보이는 목록이 함께 쓴다.
 *  scope 는 본인의 독립 실행에만 있다. 그때는 지금의 기억을 싣고, 다른 자리에는 승인한 원칙의 글만 싣는다.
 */
export async function standingPrinciples(q:Q,agent:Row,scope?:MemoryScope|null):Promise<Standing[]> {
  const rows=await q.all(`SELECT p.id, ${principleStatement} AS statement, p.rationale_md, (p.agent_id IS NULL) AS company,
      (SELECT count(*)::int FROM principle_case pc WHERE pc.principle_id=p.id) AS cases
    FROM principle p WHERE p.status='active' AND (p.agent_id IS NULL OR p.agent_id=$1) AND ${await principleHeld(q.tx)} ORDER BY p.agent_id NULLS FIRST, p.id`,[agent.id]) as Standing[];
  if (!scope || scope.personal || Number(scope.id)!==Number(agent.id)) return rows;
  const pinned=(await findMemories(scope,{pinnedOnly:true,limit:500},q.tx)).rows;
  const [company,mine]=[true,false].map(all=>rows.filter(p=>p.company===all)), docs=new Map(pinned.map(m=>[m.origin==="principle" ? Number(m.origin_ref) : m.name,m]));
  // 승인한 원칙을 같은 순서로 먼저 둔다. 다른 자리의 목록과 순서가 다르면 지문이 달라진다. 아직 기억으로 옮기지 못한 원칙은 승인한 글을 싣는다.
  const approved=mine.map(p=>{ const m=docs.get(Number(p.id)); docs.delete(Number(p.id)); return m ? {...p,statement:m.body_md,memory:m.name} : p; });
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
  if (!await memoryReady(q.tx)) return;
  await dataStores.brain(q.tx).query(`UPDATE knowledge_agent_memory m SET author=$2,pinned=false,archived=true,version=version+1,updated_at=now(),
    history=history||jsonb_build_array(to_jsonb(m)-'history'-'tenant_id')
    WHERE origin='principle' AND origin_ref=$1 AND personal_member='' AND NOT archived`,[id,actor]);
}

/** 신념의 검증 수치와 과거 판은 결정·측정의 근거로 남긴다. 현재 채택된 담당의 정성적 판단만 소환한다. */
export async function adoptBelief(q:Q,beliefId:number,actor:string) {
  if (!await memoryReady(q.tx)) return;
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
