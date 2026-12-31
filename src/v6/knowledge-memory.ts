// #7052 지식 도구의 개인 기억. 팀 문서와 본문·제목·검색 색인·검색 기록을 공유하지 않는다.
// 조회와 수정 모두 현재 담당, 대화 상대, 원자료 전체를 확인한다. 직접 이름을 받아도 같다.
import { dataStores } from "../db/data-stores.js";
import { randomUUID } from "node:crypto";
import { itemsPool, withTx, type Db } from "../db/client.js";
import { HttpError } from "../http-error.js";
import { appendBody, applyKnowledgeEdits, isDuplicateAppend, type KnowledgeEdit } from "./knowledge-store.js";
import { parseQueryTerms, termPatterns } from "./query-terms.js";
import { sourceVisSql } from "./source-store.js";
import { isMemoryName, memoryTable, needMemory, type MemoryScope } from "./record/memory-scope.js";
export { isMemoryName } from "./record/memory-scope.js";

export interface MemoryDocument {
  id: string; name: string; title: string; body_md: string;
  origin: string; origin_ref?: string|null; pinned:boolean;
  version: number; updated_at: Date; derived_from: string[];
}
export interface MemoryInput {
  name?: string; title?: string; body_md?: string; derived_from?: number[];
  pinned?:boolean;
  mode?: "replace" | "append" | "edit"; edits?: KnowledgeEdit[]; expected_version?: number;
}
export const memoryMissing = () => new HttpError(404, "기억을 찾을 수 없습니다.");
export const memoryDenied = () => new HttpError(403, "이 실행에서는 개인 기억을 사용할 수 없습니다.");

export function memoryText(value: unknown, max: number, field: string): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text || text.length > max) throw new HttpError(400, `${field}에 1~${max}자를 입력하세요.`);
  return text;
}

// 잠긴 원문은 공개범위 축 설정·긴급열람 여부와 무관하게 각 당사자의 실제 허용 목록을 본다.
// 작성자와 검토자 가운데 한 명이라도 원자료를 잃으면 제목·건수·기존 피드백까지 함께 숨긴다.
function sourcesVisible(ids: string, reviewer: number | "f.actor" = 4): string {
  return `NOT EXISTS (SELECT 1 FROM unnest(${ids}) AS d(id)
    WHERE NOT EXISTS (SELECT 1 FROM source s WHERE s.id = d.id AND s.lifecycle = 'active'
      AND ${sourceVisSql(3)} AND ${sourceVisSql(reviewer)}))`;
}
// 일반 대화는 대화 상대가 만든 문서에 한정한다. 업무 지침과 옛 원칙·믿음에서 온 기억은 본인의 독립 실행에서만 연다.
const owned = `m.owner_agent = $1 AND m.personal_member = $2 AND NOT m.archived AND
  ((m.origin='memory' AND m.author = $3) OR (m.origin IN ('instruction','principle','belief') AND $2='' AND
    EXISTS(SELECT 1 FROM agent ag WHERE ag.id=m.owner_agent AND ag.member_id=$3)))`;
function beliefVisible(reader: number | "f.actor") {
  const id=typeof reader === "number" ? "$"+reader : reader;
  return `(m.origin<>'belief' OR EXISTS(SELECT 1 FROM belief b WHERE b.id=m.origin_ref AND b.status='active' AND
    (b.visibility='open' OR EXISTS(SELECT 1 FROM record_audience ra WHERE ra.record_kind='belief' AND ra.record_id=b.id AND
      ((ra.subject_kind='member' AND ra.subject_id=${id}) OR (ra.subject_kind='team' AND EXISTS(
        SELECT 1 FROM team_member tm WHERE tm.team_id::text=ra.subject_id AND tm.member_id=${id})))))))`;
}
const documentWhere = `${owned} AND ${beliefVisible(3)} AND ${beliefVisible(4)} AND ${sourcesVisible("m.derived_from")}`;
// 의견은 작성 당시 리더의 신원과 기억 주인의 현재 허용 범위를 모두 검사한다.
export const feedbackDocumentWhere = `${owned} AND ${beliefVisible(3)} AND ${beliefVisible("f.actor")} AND ${sourcesVisible("m.derived_from", "f.actor")}`;
/** 의견을 사람에게 보일 때는 그 사람도 기억의 근거 자료를 볼 수 있어야 한다. p는 보는 사람의 매개변수 번호다. */
export const readerDocumentWhere = (p: number) => `${beliefVisible(p)} AND ${sourcesVisible("m.derived_from", p)}`;

/** 일반 지식에 대한 대여를 찾기 전에 이름 하나의 원래 담당과 출처만 확인한다. */
export async function hasMemory(scope: MemoryScope, name: string): Promise<boolean> {
  const hit = await itemsPool.query(`SELECT 1 FROM ${await memoryTable()} m WHERE ${documentWhere} AND m.name=$5`,
    [scope.id, scope.personal, scope.member, scope.member, name]);
  return !!hit.rowCount;
}

export async function findMemories(
  scope: MemoryScope, options: { name?: string; q?: string; limit?: number; offset?: number; orderBy?: string; pinnedOnly?:boolean;
    /** 멈추거나 물러난 담당의 기억도 읽는다. 책임자와 관리자의 화면에서만 쓴다. */ stopped?:boolean } = {},
  db: Db = itemsPool, reviewer = scope.member,
): Promise<{ rows: MemoryDocument[]; total: number }> {
  const { name, q, limit = 25, offset = 0 } = options;
  const patterns = q?.trim() ? parseQueryTerms(q).flatMap(termPatterns) : [];
  if (q?.trim() && !patterns.length) return { rows: [], total: 0 };
  const table = await memoryTable(db);
  // 마지막 페이지 뒤에서도 합계가 필요하다. 같은 시점에 권한을 확인한 번호만 세고 해당 페이지의 본문만 가져온다.
  const result = await db.query(
    `WITH visible AS (
       SELECT m.id, row_number() OVER (ORDER BY m.pinned DESC, (m.title ILIKE ANY($6)) DESC,
         ${options.orderBy === "name" ? "m.name" : "m.updated_at DESC, m.id DESC"}) AS pos
       FROM ${table} m
       JOIN agent a ON a.id = m.owner_agent ${options.stopped ? "" : "AND a.stage NOT IN ('paused','retired')"}
       WHERE ${documentWhere} AND ($5::text IS NULL OR m.name = $5)
         ${options.pinnedOnly ? "AND m.pinned AND m.origin<>'instruction'" : ""}
         AND (cardinality($6::text[]) = 0 OR m.title ILIKE ANY($6) OR m.body_md ILIKE ANY($6))
     )
     SELECT m.id, m.name, m.title, m.body_md, m.derived_from, m.version, m.updated_at,m.origin,m.origin_ref,m.pinned, summary.result_count
       FROM (SELECT count(*) AS result_count FROM visible) summary
       LEFT JOIN visible v ON v.pos > $8::bigint AND v.pos <= $8::bigint + $7::int
       LEFT JOIN ${table} m ON m.id=v.id
     ORDER BY v.pos`,
    [scope.id, scope.personal, scope.member, reviewer, name ?? null, patterns, Math.min(Math.max(limit, 1), 500), offset]);
  const rows = result.rows.filter(row => row.id != null) as MemoryDocument[];
  return { rows, total: Number(result.rows[0]?.result_count ?? 0) };
}

export function memoryView(doc: MemoryDocument, light = false) {
  return {
    name: doc.name, title: doc.title, version: doc.version, memory: true, updated_at: doc.updated_at, origin:doc.origin, pinned:doc.pinned,
    ...(light ? {} : { body_md: doc.body_md, derived_from: doc.derived_from.map(Number) }),
  };
}

/** 현재 열 수 있는 기억만, 자신이 접근할 수 있는 판부터 역순으로 돌려준다.
 *  이전 판에 잘못된 출처가 있어도 현재 판에 의존하지 않고 별도로 확인한다. */
export async function memoryHistory(scope:MemoryScope,name:string,beforeVersion?:number,
  reviewer=scope.member,stopped=false) {
  const {rows}=await itemsPool.query(`SELECT rev.version,rev.title,rev.body_md,rev.pinned,rev.updated_at
    FROM ${await memoryTable()} m JOIN agent a ON a.id=m.owner_agent ${stopped ? "" : "AND a.stage NOT IN ('paused','retired')"}
    CROSS JOIN LATERAL jsonb_to_recordset(m.history || jsonb_build_array(to_jsonb(m)-'history'-'tenant_id'))
      AS rev(version int,title text,body_md text,pinned boolean,updated_at timestamptz,
        owner_agent bigint,personal_member text,author text,derived_from bigint[],archived boolean)
    WHERE ${documentWhere} AND m.name=$5 AND rev.owner_agent=m.owner_agent AND rev.personal_member=m.personal_member
      AND (m.origin<>'memory' OR rev.author=m.author) AND NOT rev.archived
      AND ${sourcesVisible("rev.derived_from")} AND ($6::int IS NULL OR rev.version<$6)
    ORDER BY rev.version DESC LIMIT 26`,[scope.id,scope.personal,scope.member,reviewer,name,beforeVersion ?? null]);
  if (!rows.length) throw memoryMissing();
  return {name,versions:rows.slice(0,25),next_before_version:rows.length>25 ? rows[24].version : null};
}

export async function saveMemory(
  scope: MemoryScope, input: MemoryInput, validateContent: (text: string) => void,
) {
  const mode = input.mode ?? "replace";
  if (input.pinned !== undefined && typeof input.pinned !== "boolean") throw new HttpError(400,"고정 여부를 확인해 주세요.");
  if ((mode === "append" && !input.body_md?.trim()) || (mode === "edit" && !input.edits?.length)) {
    throw new HttpError(400, "변경할 내용을 지정하세요.");
  }
  if (input.name && !isMemoryName(input.name)) throw new HttpError(400, "새 기억은 이름을 비우고 저장하세요.");
  if (!input.name && (mode !== "replace" || input.expected_version != null)) throw memoryMissing();
  await needMemory();
  return withTx(async db => {
    // 같은 에이전트가 동시에 같은 교훈을 남겨도 한 번만 저장한다.
    const live = await db.query(`SELECT id FROM agent WHERE id=$1 AND key=$2 AND stage NOT IN ('paused','retired')
      AND ($3::text <> '' OR member_id=$4) FOR UPDATE`, [scope.id, scope.key, scope.personal, scope.member]);
    if (!live.rowCount) throw memoryDenied();
    const old = input.name ? (await findMemories(scope, { name: input.name }, db)).rows[0] : undefined;
    if (input.name && !old) throw memoryMissing();
    // 옛 원칙과 믿음에서 온 기억은 본인이 고치고 고정을 푼다. 일하는 방식만 승인을 거친다.
    if (old?.origin === "instruction") throw new HttpError(403,"일하는 방식은 agent_define 으로 변경을 제안하세요.");
    if (old && input.expected_version !== old.version) throw new HttpError(409, "최신 기억을 읽고 그 버전으로 저장하세요.");
    const title = memoryText(input.title ?? old?.title, 120, "제목").replace(/\s+/g, " ");
    const patch = mode === "edit" ? applyKnowledgeEdits(old!.body_md, input.edits ?? [])
      : mode === "append" ? (isDuplicateAppend(old!.body_md, input.body_md ?? "") ? old!.body_md
        : appendBody(old!.body_md, input.body_md ?? "")) : input.body_md ?? (input.pinned !== undefined ? old?.body_md : undefined);
    // 옮겨 온 옛 원칙은 2,000자를 넘기도 한다. 글을 그대로 두고 고정만 바꿀 때는 길이를 보지 않는다.
    const body = old && patch === old.body_md ? old.body_md : memoryText(patch, 2000, "기억");
    const pinned = input.pinned ?? old?.pinned ?? false;
    validateContent(body);
    // 한 번 걸린 원문 범위는 수정으로 줄일 수 없다. 원문 하나라도 없어지면 수정도 못 한다.
    const ids = [...new Set([...(old?.derived_from.map(Number) ?? []), ...(input.derived_from ?? [])])].sort((a,b) => a-b);
    if (ids.length > 500 || ids.some(id => !Number.isSafeInteger(id) || id < 1)) throw new HttpError(400, "원자료 번호를 확인하세요.");
    if (ids.length) {
      const sources = await db.query(`SELECT s.id FROM source s WHERE s.id=ANY($1::bigint[])
        AND s.lifecycle='active' AND ${sourceVisSql(2)} ORDER BY s.id FOR SHARE`, [ids, scope.member]);
      if (sources.rowCount !== ids.length) throw memoryDenied();
    }
    if (old && old.body_md === body && old.title === title && old.pinned === pinned && ids.join(",") === old.derived_from.join(",")) {
      return { knowledge: memoryView(old, true), unchanged: true };
    }
    const same = (await db.query(`SELECT m.name, m.title, m.version, m.updated_at,m.origin,m.pinned FROM knowledge_agent_memory m
      WHERE ${documentWhere} AND m.id IS DISTINCT FROM $5::bigint AND m.derived_from=$6::bigint[]
        AND regexp_replace(m.body_md, '[[:space:]]+', ' ', 'g')=regexp_replace($7, '[[:space:]]+', ' ', 'g') LIMIT 1`,
      [scope.id, scope.personal, scope.member, scope.member, old?.id ?? null, ids, body])).rows[0] as MemoryDocument | undefined;
    if (same) return { knowledge: memoryView(same, true), duplicate: true };
    if (!old || title !== old.title) {
      const conflict=(await db.query(`SELECT m.name,m.version FROM knowledge_agent_memory m WHERE ${documentWhere}
        AND m.origin='memory' AND m.id IS DISTINCT FROM $5::bigint AND lower(m.title)=lower($6)
        AND m.derived_from=$7::bigint[] LIMIT 1`,
        [scope.id,scope.personal,scope.member,scope.member,old?.id ?? null,title,ids])).rows[0];
      if (conflict) throw new HttpError(409,"같은 제목의 기억이 있습니다. 내용을 비교해 기존 판을 수정하거나 다른 제목을 쓰세요.",
        {body:{code:"memory_conflict",name:conflict.name,version:conflict.version}});
    }
    const saved = old
      ? await dataStores.brain(db).query(`UPDATE knowledge_agent_memory m SET title=$2, body_md=$3, derived_from=$4,pinned=$6,author=$7,
          history=history||jsonb_build_array(to_jsonb(m)-'history'-'tenant_id'),
          version=version+1, updated_at=now() WHERE id=$1 AND version=$5 RETURNING *`,
          [old.id, title, body, ids, old.version,pinned,scope.member])
      : await dataStores.brain(db).query(`INSERT INTO knowledge_agent_memory (name, owner_agent, author, personal_member, title, body_md, derived_from,pinned)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
          [`memory:${randomUUID()}`, scope.id, scope.member, scope.personal, title, body, ids,pinned]);
    const doc = saved.rows[0] as MemoryDocument | undefined;
    if (!doc) throw new HttpError(409, "최신 기억을 다시 읽어 주세요.");
    if (scope.personal && (old?.pinned || doc.pinned))
      await (await import("./record/context-revision.js")).markAgentContextChanged(db,scope.key,scope.personal);
    await dataStores.agents(db).query(`INSERT INTO agent_memory_review (kind,actor,requester,agent_id,target_id,run_id,purpose,memory_id,memory_version)
      VALUES ('save',$1,$2,$3,$3,$4,$5,$6,$7)`, [scope.member, scope.requester, scope.id, scope.run,
      old ? "개인 기억 수정" : "개인 기억 등록", doc.id, doc.version]);
    return { knowledge: memoryView(doc, true) };
  });
}
