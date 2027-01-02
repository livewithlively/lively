// 자동 인입 라인 — org_ingest_policy(허용선 정책 #638) · 인입 게이트 관측(#656). 자료 증류기 저장은 apps/builtin/distill/server/distill/distiller-store.ts 다.
//  (#1313 R18) 구 org/store.ts 에서 verbatim 분리.
import { dataStores } from "../../db/data-stores.js";
import { itemsPool } from "../../db/client.js";
import { invalidateIngestPolicyCache } from "../ingest/ingest-policy-load.js";   // #783 정책 쓰기 → 캐시 즉시 무효화(스위치가 곧바로 먹게)
import { audit } from "./audit.js";

// ════════ 자동 인입 허용선 정책 — org_ingest_policy (프로젝트 #638) ════════
//  distill/mirror 가 지식을 auto(즉시 active)|confirm(pending 격리→검토 큐)|drop(미적재) 중 어디로 보낼지 오너가 조절.
//  평가는 순수함수 resolveIngestPolicy(org/ingest/ingest-policy.ts) — 여기선 CRUD 만. 디폴트(규칙 0)=auto(현행 무변).

export interface IngestPolicyRow {
  id: number; enabled: boolean;
  match_category: string | null; match_system: string | null; match_channel: string | null;
  match_provenance: string | null; match_sensitive: string | null;
  match_actor_kind: string | null; match_agent: string | null; match_type: string | null;
  action: string; action_update: string; is_exception: boolean; preset: string | null;
  priority: number; note: string | null; updated_at: string | null;
}
const IPOL_SEL = `id, enabled, match_category, match_system, match_channel, match_provenance, match_sensitive,
  match_actor_kind, match_agent, match_type, action, action_update, is_exception, preset, priority, note, updated_at`;

export async function listIngestPolicies(): Promise<IngestPolicyRow[]> {
  const r = await itemsPool.query(`SELECT ${IPOL_SEL} FROM org_ingest_policy ORDER BY priority DESC, id`);
  return r.rows;
}

export interface IngestPolicyUpsertInput {
  id?: number; enabled?: boolean;
  match_category?: string | null; match_system?: string | null; match_channel?: string | null;
  match_provenance?: string | null; match_sensitive?: string | null;
  match_actor_kind?: string | null; match_agent?: string | null; match_type?: string | null;
  action?: string; action_update?: string; is_exception?: boolean; preset?: string | null;
  priority?: number; note?: string | null;
}

// 매치 축 정규화 — 빈 문자열/undefined/null → null(any). axisMatch(ingest-policy.ts) 와 일관되게 '없음'은 항상 null 로 저장.
function normMatch(v: string | null | undefined): string | null {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  return s === "" ? null : s;
}

/** 저장될 값 — 적지 않은 칸은 지금 값이 아니라 기본값이다(통째로 바꾸는 저장). 확인 카드(#6818)도 이것으로 «바꾼 뒤» 를 적는다. */
export function ingestPolicyValues(input: IngestPolicyUpsertInput): Omit<IngestPolicyRow, "id" | "updated_at"> {
  const action = input.action ?? "confirm";
  if (!["auto", "confirm", "drop"].includes(action)) throw new Error("action 은 auto|confirm|drop");
  const actionUpdate = input.action_update ?? "auto";
  if (!["auto", "review", "stage", "drop"].includes(actionUpdate)) throw new Error("action_update 는 auto|review|stage|drop");
  const prov = normMatch(input.match_provenance);
  if (prov !== null && !["authored", "observed"].includes(prov)) throw new Error("match_provenance 는 authored|observed 또는 비움");
  const actorKind = normMatch(input.match_actor_kind);
  if (actorKind !== null && !["ai", "human"].includes(actorKind)) throw new Error("match_actor_kind 는 ai|human 또는 비움");
  return {
    enabled: input.enabled ?? true,
    match_category: normMatch(input.match_category),
    match_system: normMatch(input.match_system),
    match_channel: normMatch(input.match_channel),
    match_provenance: prov,
    match_sensitive: normMatch(input.match_sensitive),
    match_actor_kind: actorKind,
    match_agent: normMatch(input.match_agent),
    match_type: normMatch(input.match_type),
    action,
    action_update: actionUpdate,
    is_exception: input.is_exception ?? false,
    preset: normMatch(input.preset),
    priority: Number.isFinite(input.priority) ? Math.trunc(input.priority as number) : 0,
    note: input.note === undefined || input.note === "" ? null : input.note,
  };
}

// #783 프리셋 규칙(관리탭 스위치가 관리)은 id 없이도 preset 키로 찾아 갱신한다 — 스위치 토글이 중복 행을 만들지 않게.
export async function upsertIngestPolicy(input: IngestPolicyUpsertInput, actor?: string, source?: string): Promise<IngestPolicyRow> {
  const vals = ingestPolicyValues(input);
  // 대상 행 결정 — id 우선, 없으면 preset 키(스위치 경로).
  let targetId = input.id ?? null;
  if (!targetId && vals.preset) {
    const p = await itemsPool.query(`SELECT id FROM org_ingest_policy WHERE preset=$1`, [vals.preset]);
    targetId = p.rows[0]?.id ?? null;
  }
  if (targetId) {
    const cur = await itemsPool.query(`SELECT ${IPOL_SEL} FROM org_ingest_policy WHERE id=$1`, [targetId]);
    const before = cur.rows[0];
    if (!before) throw new Error(`org_ingest_policy #${targetId} 없음`);
    const r = await dataStores.brain(itemsPool).query(
      `UPDATE org_ingest_policy SET enabled=$2, match_category=$3, match_system=$4, match_channel=$5,
         match_provenance=$6, match_sensitive=$7, action=$8, priority=$9, note=$10,
         match_actor_kind=$12, match_agent=$13, match_type=$14, action_update=$15, is_exception=$16, preset=$17,
         version=version+1, updated_at=now(), updated_by=$11
       WHERE id=$1 RETURNING ${IPOL_SEL}`,
      [targetId, vals.enabled, vals.match_category, vals.match_system, vals.match_channel, vals.match_provenance,
       vals.match_sensitive, vals.action, vals.priority, vals.note, actor ?? null,
       vals.match_actor_kind, vals.match_agent, vals.match_type, vals.action_update, vals.is_exception, vals.preset]);
    await audit("org_ingest_policy", String(targetId), "update", before, r.rows[0], actor, source);
    invalidateIngestPolicyCache();   // 관리탭 저장 즉시 반영(캐시 TTL 대기 없이)
    return r.rows[0];
  }
  const r = await dataStores.brain(itemsPool).query(
    `INSERT INTO org_ingest_policy(enabled, match_category, match_system, match_channel, match_provenance, match_sensitive,
       action, priority, note, created_by, updated_by, match_actor_kind, match_agent, match_type, action_update, is_exception, preset)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10,$11,$12,$13,$14,$15,$16) RETURNING ${IPOL_SEL}`,
    [vals.enabled, vals.match_category, vals.match_system, vals.match_channel, vals.match_provenance, vals.match_sensitive,
     vals.action, vals.priority, vals.note, actor ?? null,
     vals.match_actor_kind, vals.match_agent, vals.match_type, vals.action_update, vals.is_exception, vals.preset]);
  await audit("org_ingest_policy", String(r.rows[0].id), "insert", null, r.rows[0], actor, source);
  invalidateIngestPolicyCache();
  return r.rows[0];
}

export async function removeIngestPolicy(id: number, actor?: string, source?: string): Promise<void> {
  const cur = await itemsPool.query(`SELECT ${IPOL_SEL} FROM org_ingest_policy WHERE id=$1`, [id]);
  if (!cur.rows[0]) return;
  await dataStores.brain(itemsPool).query(`DELETE FROM org_ingest_policy WHERE id=$1`, [id]);
  await audit("org_ingest_policy", String(id), "delete", cur.rows[0], null, actor, source);
  invalidateIngestPolicyCache();
}

// #656 인입 게이트 관측 — org_content_audit(knowledge insert/set_lifecycle/delete) + pending 카운트를 집계.
//  파일럿 1순위 지표('오너가 어디까지 자동 허용하나')의 데이터화. after/before 스냅샷의 lifecycle 로 auto/pending 판별.
//  · mirror_auto = 커넥터 미러가 즉시 active 로 적재(자동 통과). channel='connector' AND after.lifecycle='active'.
//  · pending_created = 게이트가 검토 큐로 보낸 것(정책 confirm). after.lifecycle='pending' AND 자동경로(connector 또는 ai).
//  · approved/rejected = pending 을 승인(set_lifecycle→active)/반려(delete). before.lifecycle='pending'.
//  · pending_now = 현재 검토 대기(knowledge.lifecycle='pending').
//  #783 추가 축(에이전트 저작 — 게이트의 실제 대상):
//   · agent_auto = 에이전트(MCP)가 쓴 신규 지식이 게이트 없이 즉시 active(=지금 무검증으로 라이브에 박히는 양. 게이트를 켜야 할 이유의 크기).
//   · rev_pending = 검토 대기 '수정' 건수 · rev_approved/rev_rejected = 기간 내 처리량.
export interface IngestObservability {
  days: number; mirror_auto: number; pending_created: number; approved: number; rejected: number; pending_now: number;
  agent_auto: number; rev_pending: number; rev_approved: number; rev_rejected: number;
}
export async function ingestObservability(days = 30): Promise<IngestObservability> {
  const d = Math.max(1, Math.min(365, Math.trunc(Number(days) || 30)));
  const iv = `${d} days`;
  const one = async (sql: string, params: unknown[] = [iv]): Promise<number> =>
    Number((await itemsPool.query(sql, params)).rows[0]?.n ?? 0);
  const zero = async (sql: string, params: unknown[] = [iv]): Promise<number> => {
    try { return await one(sql, params); } catch { return 0; }   // knowledge_revision 미생성(구 DB) → 0
  };
  const [mirror_auto, pending_created, approved, rejected, pending_now, agent_auto, rev_pending, rev_approved, rev_rejected] = await Promise.all([
    one(`SELECT count(*)::int AS n FROM org_content_audit
         WHERE entity='knowledge' AND op='insert' AND at >= now() - $1::interval
           AND (after->>'lifecycle')='active' AND channel='connector'`),
    one(`SELECT count(*)::int AS n FROM org_content_audit
         WHERE entity='knowledge' AND op='insert' AND at >= now() - $1::interval
           AND (after->>'lifecycle')='pending' AND (channel='connector' OR actor_kind='ai')`),
    one(`SELECT count(*)::int AS n FROM org_content_audit
         WHERE entity='knowledge' AND op='set_lifecycle' AND at >= now() - $1::interval
           AND (before->>'lifecycle')='pending' AND (after->>'lifecycle')='active'`),
    one(`SELECT count(*)::int AS n FROM org_content_audit
         WHERE entity='knowledge' AND op='delete' AND at >= now() - $1::interval
           AND (before->>'lifecycle')='pending'`),
    one(`SELECT count(*)::int AS n FROM knowledge WHERE lifecycle='pending'`, []),
    one(`SELECT count(*)::int AS n FROM org_content_audit
         WHERE entity='knowledge' AND op='insert' AND at >= now() - $1::interval
           AND (after->>'lifecycle')='active' AND actor_kind='ai' AND channel='mcp'`),
    zero(`SELECT count(*)::int AS n FROM knowledge_revision WHERE status='pending'`, []),
    zero(`SELECT count(*)::int AS n FROM knowledge_revision WHERE status='approved' AND reviewed_at >= now() - $1::interval`),
    zero(`SELECT count(*)::int AS n FROM knowledge_revision WHERE status='rejected' AND reviewed_at >= now() - $1::interval`),
  ]);
  return { days: d, mirror_auto, pending_created, approved, rejected, pending_now, agent_auto, rev_pending, rev_approved, rev_rejected };
}
