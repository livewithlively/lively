// 자동 소환 v2 회수 기록(#6183) — knowledge_recall_log 한 줄이 요청 하나다. 소환의 결과를 나중 전달(첫 도구 호출)에 넘기는 자리이기도 하다.
//  누가 읽나 — 그 요청을 한 구성원만(member 가 같아야 한다). 표는 db_query 내장 소스 목록에 없어 기본 차단이다.
//  프롬프트 원문 · 대화는 남기지 않는다. 후보 이름 · 점수 · 시간만 남긴다.
import { dataStores } from "../db/data-stores.js";
import { itemsPool } from "../db/client.js";
import { logger } from "../log.js";
import { type ArmKey, type GateStatsRow, type ImmediateGateStats, type QualityRow, type QualityStats, armQualityStats, immediateGateStats } from "./recall-v2-logic.js";

export const RECALL_LOG_KEEP_DAYS = 90;
/** 이보다 오래 «진행 중» 인 줄은 실패로 본다 — 게이트웨이가 그 사이 내려가 뒤의 일이 끊긴 것이다. */
export const RECALL_PENDING_STALE_MS = 120_000;

export interface RecallCand { name: string; chunk_id: number | null; score: number; vec: number | null; bm25: number | null }
export interface RecallLogRow {
  id: number; member: string | null; session_id: string | null; mode: "shadow" | "on"; status: "pending" | "done" | "failed";
  cands: RecallCand[] | null; scores: number[] | null; picked: string[] | null; reader: string | null; reader_status: string | null;
  delivered: string[] | null; delivered_at: string | null; ts: string;
  /** on: 요청 즉시 넣은 것(첫 단계 상위 2건) — 나중 전달에서 뺀다. 칸이 아직 없는 DB 면 null. */
  immediate: string[] | null;
}

/** Postgres: 없는 칸(42703) — 새 판이 떴는데 칸 추가가 아직 안 돈 DB(매니지드 롤은 게이트웨이를 먼저 바꾸고 스키마를 뒤에 맞춘다). */
const isMissingColumn = (e: unknown): boolean => String((e as { code?: string })?.code) === "42703";

/** on 의 견주기 — 같은 요청에 지금 소환(v1)이 넣었을 것. 넣지 않고 적기만 한다. */
export async function saveV1Names(id: number, names: readonly string[]): Promise<void> {
  await dataStores.brain(itemsPool).query(`UPDATE knowledge_recall_log SET v1_names=$2 WHERE id=$1`, [id, [...names]]);
}

/** 요청 즉시 넣은 것을 적는다. 칸이 아직 없으면 넘어간다(그때는 훅의 «이미 넣음» 기록이 겹침을 뺀다). */
export async function saveImmediate(id: number, names: readonly string[]): Promise<void> {
  try { await dataStores.brain(itemsPool).query(`UPDATE knowledge_recall_log SET immediate=$2 WHERE id=$1`, [id, [...names]]); }
  catch (e) { if (!isMissingColumn(e)) throw e; }
}

/** 요청 하나를 연다 — 진행 중으로. id 를 돌려준다. */
export async function openRecallAttempt(i: { member: string | null; session: string | null; mode: "shadow" | "on"; v1Names?: readonly string[] | null }): Promise<number> {
  const r = await dataStores.brain(itemsPool).query(
    `INSERT INTO knowledge_recall_log(member, session_id, mode, status, v1_names) VALUES($1,$2,$3,'pending',$4) RETURNING id`,
    [i.member, i.session, i.mode, i.v1Names ? [...i.v1Names] : null]);
  return Number(r.rows[0].id);
}

/** 첫 단계 결과. note = 첫 단계가 덜 선 사유(낱말 채널 실패 등) — 없으면 비운다. */
export async function saveStage1(id: number, s: { cands: RecallCand[]; pieces: number; ms: number; reader: string; note?: string | null }): Promise<void> {
  await dataStores.brain(itemsPool).query(
    `UPDATE knowledge_recall_log SET cands=$2::jsonb, pieces=$3, stage1_ms=$4, reader=$5, stage1_note=$6 WHERE id=$1`,
    [id, JSON.stringify(s.cands), s.pieces, Math.round(s.ms), s.reader, s.note ? String(s.note).slice(0, 300) : null]);
}

/**
 * 끝 — 고른 것과 읽는 모델의 결과. picked 가 비어도 done 이다(넣을 것이 없다는 답).
 *  reader = 실제로 고른 읽는 모델(결정모델이 실패해 대체 읽는 모델이 골랐을 때) — 주면 첫 단계 때 적은 계획을 덮는다.
 */
export async function finishRecallAttempt(id: number, f: {
  status: "done" | "failed"; picked: readonly string[]; readerStatus?: "ok" | "failed" | "skipped"; readerError?: string | null;
  //  usage.key = 누구 자격으로 냈나(workspace · platform «우리 키» · member 본인 구독) — 우리가 낸 몫을 워크스페이스별로 센다.
  readerMs?: number | null; usage?: { input_tokens?: number; output_tokens?: number; cost_usd?: number; key?: string | null } | null; scores?: readonly number[] | null;
  reader?: string | null;
  /** AI 크레딧(#6493) — 이 회상이 쓴 크레딧(recall-v2-logic recallAiCredits). 0 이면 칸을 비운다. */
  aiCredits?: number;
}): Promise<void> {
  const credits = f.aiCredits && f.aiCredits > 0 ? Math.round(f.aiCredits) : null;
  const sql = (withCredits: boolean) =>
    `UPDATE knowledge_recall_log SET status=$2, picked=$3, reader_status=$4, reader_error=$5, reader_ms=$6, reader_usage=$7::jsonb, scores=$8,
            reader=COALESCE($9, reader), done_at=now()${withCredits ? ", ai_credits=$10" : ""} WHERE id=$1`;
  const params: unknown[] = [id, f.status, [...f.picked], f.readerStatus ?? null, f.readerError ? String(f.readerError).slice(0, 300) : null,
    f.readerMs != null ? Math.round(f.readerMs) : null, f.usage ? JSON.stringify(f.usage) : null,
    f.scores ? f.scores.map((x) => Math.max(0, Math.min(100, Math.round(x)))) : null, f.reader ?? null];
  if (credits === null) { await dataStores.brain(itemsPool).query(sql(false), params); return; }
  //  칸이 아직 없는 DB(게이트웨이가 스키마보다 먼저 바뀐 사이)면 크레딧만 빼고 닫는다 — 회상 기록을 잃지 않는다(그 회상은 세지 않는다).
  //   조용히 빠지지 않게 프로세스마다 한 번 알린다(운영이 «안 센 회상» 을 볼 수 있게).
  try { await dataStores.brain(itemsPool).query(sql(true), [...params, credits]); }
  catch (e) {
    if (!isMissingColumn(e)) throw e;
    if (!warnedNoCreditColumn) { warnedNoCreditColumn = true; logger.warn("[recall-v2] knowledge_recall_log.ai_credits 칸이 아직 없다 — 스키마가 따라올 때까지 우리 키 회상을 AI 크레딧으로 세지 못한다"); }
    await dataStores.brain(itemsPool).query(sql(false), params);
  }
}
let warnedNoCreditColumn = false;

/**
 * AI 크레딧(#6493) — 이 워크스페이스가 최근 쓴 크레딧, KST 날짜별 합계(계정 서버로 보내는 장부). 요청의 테넌트 문맥에서 부른다(RLS 가 그 워크스페이스로 좁힌다).
 *  days = 오늘을 넣어 며칠을 볼지(이번 주 + 어제를 닫는 몫 = 8). 칸이 아직 없는 DB 면 빈 목록이다.
 *  ⚠ 창의 시작은 «KST 날짜 → ::timestamp → AT TIME ZONE» 이다. date 에 바로 AT TIME ZONE 을 걸면 date 가 세션 시간대의 timestamptz 로
 *   먼저 바뀌어 반대 방향 변환이 된다(9시간 어긋남 — recall-v2-ai-credit.pg-test A3 가 잰다).
 */
export async function aiCreditDays(days = 8): Promise<Array<{ date: string; credits: number }>> {
  try {
    const r = await itemsPool.query(
      `SELECT to_char((ts AT TIME ZONE 'Asia/Seoul')::date, 'YYYY-MM-DD') AS date, sum(ai_credits)::int AS credits
         FROM knowledge_recall_log
        WHERE ai_credits > 0 AND ts >= ((now() AT TIME ZONE 'Asia/Seoul')::date - ($1::int - 1))::timestamp AT TIME ZONE 'Asia/Seoul'
        GROUP BY 1 ORDER BY 1`, [Math.max(1, Math.floor(days))]);
    return (r.rows as Array<{ date: string; credits: number | string }>).map((x) => ({ date: String(x.date), credits: Number(x.credits) }));
  } catch (e) {
    if (isMissingColumn(e)) return [];
    throw e;
  }
}

/** 그 구성원의 줄 하나. 다른 사람의 줄 · 없는 줄은 null 이다. 오래 진행 중인 줄은 실패로 읽는다. */
export async function getRecallAttempt(id: number, member: string, nowMs = Date.now()): Promise<RecallLogRow | null> {
  if (!Number.isSafeInteger(id) || id < 1) return null;
  //  칸을 이름으로 고르지 않고 줄째(to_jsonb) 읽는다 — 새 칸이 아직 없는 DB 에서도 읽힌다(없는 칸은 null).
  const r = await itemsPool.query(`SELECT to_jsonb(k) AS row FROM knowledge_recall_log k WHERE k.id=$1 AND k.member=$2`, [id, member]);
  const row = (r.rows[0] as { row?: Record<string, unknown> } | undefined)?.row;
  if (!row) return null;
  const ts = String(row.ts ?? "");
  const out: RecallLogRow = {
    id: Number(row.id), member: (row.member as string) ?? null, session_id: (row.session_id as string) ?? null,
    mode: row.mode as RecallLogRow["mode"], status: row.status as RecallLogRow["status"],
    cands: (row.cands as RecallCand[]) ?? null, scores: (row.scores as number[]) ?? null, picked: (row.picked as string[]) ?? null,
    reader: (row.reader as string) ?? null, reader_status: (row.reader_status as string) ?? null,
    delivered: (row.delivered as string[]) ?? null, delivered_at: (row.delivered_at as string) ?? null, ts,
    immediate: (row.immediate as string[]) ?? null,
  };
  if (out.status === "pending" && nowMs - Date.parse(ts) > RECALL_PENDING_STALE_MS) out.status = "failed";
  return out;
}

/**
 * 넣었다고 적는다 — 한 번만이다. 같은 요청을 두 도구 호출이 동시에 물어도 한쪽만 true 를 받는다(받은 쪽만 넣는다).
 *  names = 실제로 넣을 것(훅이 이미 넣은 것을 빼기 전 — 빼는 것은 훅이 한다).
 *  via = 넣은 자리('tool' 도구 결과 뒤 · 'stop' 턴 끝 · 'prompt' 요청 시점 — 결정모델이 요청 안에 고른 것).
 */
export async function markDelivered(id: number, member: string, names: readonly string[], via?: "tool" | "stop" | "prompt", versions?:readonly (number | undefined)[]): Promise<boolean> {
  const sql = (withVia: boolean) => `UPDATE knowledge_recall_log SET delivered=$3, delivered_at=now()${withVia ? ", delivered_via=$4, delivered_versions=$5" : ""}
     WHERE id=$1 AND member=$2 AND delivered_at IS NULL RETURNING id`;
  try {
    const r = await dataStores.brain(itemsPool).query(sql(true), [id, member, [...names], via ?? null, versions ?? null]);
    return (r.rowCount ?? 0) > 0;
  } catch (e) {
    if (!isMissingColumn(e)) throw e;
    const r = await dataStores.brain(itemsPool).query(sql(false), [id, member, [...names]]);
    return (r.rowCount ?? 0) > 0;
  }
}

// ── 세 방식 나란히 기록(#6183, 2026-12-14) ─────────────────────────────────────────
/**
 * 방식 하나의 기록 — role: baseline(지금 소환) · primary(그 요청의 설정이 고른 읽는 방식) · compare(표본으로 더 돌린 다른 방식 — 넣지 않는다).
 *  usage.key = 누구 자격으로 냈나. 요청 글 · 대화는 싣지 않는다(이름 · 점수 · 시간 · 사용량만).
 */
export interface ArmRecord {
  role: "baseline" | "primary" | "compare"; status: "ok" | "failed"; picked: string[];
  scores?: number[] | null; ms?: number | null; error?: string | null;
  usage?: { input_tokens?: number; output_tokens?: number; cost_usd?: number; key?: string | null } | null;
}
export interface JudgeRecord {
  model: string; status: "ok" | "failed"; scores: Record<string, number> | null; ms: number | null; error?: string | null;
  usage?: { input_tokens?: number; output_tokens?: number; key?: string | null } | null;
}

/** 방식 하나를 적는다 — 같은 줄의 다른 방식은 그대로 둔다(동시에 적어도 한 문장 안의 합치기라 서로 지우지 않는다). 칸이 없는 DB 면 넘어간다. */
export async function saveArm(id: number, arm: ArmKey, rec: ArmRecord): Promise<void> {
  const r = { ...rec, error: rec.error ? String(rec.error).slice(0, 300) : rec.error ?? null };
  try { await dataStores.brain(itemsPool).query(`UPDATE knowledge_recall_log SET arms = COALESCE(arms, '{}'::jsonb) || jsonb_build_object($2::text, $3::jsonb) WHERE id=$1`, [id, arm, JSON.stringify(r)]); }
  catch (e) { if (!isMissingColumn(e)) throw e; }
}

/** 표본 판정을 적는다. 칸이 없는 DB 면 넘어간다. */
export async function saveJudge(id: number, j: JudgeRecord): Promise<void> {
  const r = { ...j, error: j.error ? String(j.error).slice(0, 300) : j.error ?? null };
  try { await dataStores.brain(itemsPool).query(`UPDATE knowledge_recall_log SET judge=$2::jsonb WHERE id=$1`, [id, JSON.stringify(r)]); }
  catch (e) { if (!isMissingColumn(e)) throw e; }
}

/** 방식별 품질 · 시간 · 비용(recall-v2-logic armQualityStats). 줄째 읽어 칸이 없는 DB 에서도 돈다. 못 읽으면 빈 통계. 숫자만 — 지식 이름은 안 나간다. */
export async function recallV2QualityStats(days = 7): Promise<QualityStats & { days: number }> {
  const d = Math.max(1, Math.min(90, Math.round(days)));
  try {
    const r = await itemsPool.query(
      `SELECT to_jsonb(k) AS row FROM knowledge_recall_log k
        WHERE k.ts > now() - ($1 || ' days')::interval ORDER BY k.ts DESC LIMIT ${GATE_STATS_MAX_ROWS}`, [String(d)]);
    const rows: QualityRow[] = r.rows.map((x) => {
      const o = (x as { row: Record<string, unknown> }).row;
      const obj = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? v : null);
      return { arms: obj(o.arms) as QualityRow["arms"], judge: obj(o.judge) as QualityRow["judge"] };
    }).filter((x) => x.arms || x.judge);
    return { days: d, ...armQualityStats(rows) };
  } catch { return { days: d, ...armQualityStats([]) }; }
}

/** 묵은 기록을 지운다 — 세션 기록 보존 정리(session-log-reap, 6시간)에 얹혀 돈다. */
export async function reapRecallLog(days: number = RECALL_LOG_KEEP_DAYS): Promise<number> {
  const r = await dataStores.brain(itemsPool).query(`DELETE FROM knowledge_recall_log WHERE ts < now() - ($1 || ' days')::interval`, [String(Math.max(1, Math.round(days)))]);
  return r.rowCount ?? 0;
}

export interface RecallV2Stats {
  days: number; requests: number; by_mode: Record<string, number>; by_reader: Record<string, number>;
  reader_failed: number; reader_ms_p50: number | null; reader_ms_p95: number | null; stage1_ms_p50: number | null;
  picked_avg: number | null; delivered: number; overlap_with_v1_avg: number | null;
}

/** 즉시 넣기 통계가 읽는 최대 줄 수 — 상태 화면 한 번에 읽는 양을 막는다(하루 수백 줄 · 최근 것부터). */
export const GATE_STATS_MAX_ROWS = 5000;

/**
 * 즉시 넣기의 실제 모양과 문턱 곡선(recall-v2-logic immediateGateStats). 줄째(to_jsonb) 읽어 immediate 칸이 아직 없는 DB 에서도 돈다.
 *  표가 없거나 못 읽으면 빈 통계다(상태 화면을 막지 않는다).
 */
export async function recallV2GateStats(days = 7): Promise<ImmediateGateStats & { days: number }> {
  const d = Math.max(1, Math.min(90, Math.round(days)));
  try {
    const r = await itemsPool.query(
      `SELECT to_jsonb(k) AS row FROM knowledge_recall_log k
        WHERE k.ts > now() - ($1 || ' days')::interval AND k.cands IS NOT NULL
        ORDER BY k.ts DESC LIMIT ${GATE_STATS_MAX_ROWS}`, [String(d)]);
    const rows: GateStatsRow[] = r.rows.map((x) => {
      const o = (x as { row: Record<string, unknown> }).row;
      return {
        mode: o.mode === "on" ? "on" : "shadow",
        cands: Array.isArray(o.cands) ? (o.cands as { name: string; vec: number | null }[]) : null,
        scores: Array.isArray(o.scores) ? (o.scores as number[]) : null,
        immediate: Array.isArray(o.immediate) ? (o.immediate as string[]) : null,
        reader_ok: o.reader_status === "ok",
        delivered_via: typeof o.delivered_via === "string" ? o.delivered_via : null,
      };
    });
    return { days: d, ...immediateGateStats(rows) };
  } catch { return { days: d, ...immediateGateStats([]) }; }
}

/** 최근 며칠의 모양 — 관리자 상태 화면 · 그림자 비교용. 표가 없으면 0 으로. */
export async function recallV2Stats(days = 7): Promise<RecallV2Stats> {
  const d = Math.max(1, Math.min(90, Math.round(days)));
  const empty: RecallV2Stats = { days: d, requests: 0, by_mode: {}, by_reader: {}, reader_failed: 0, reader_ms_p50: null, reader_ms_p95: null, stage1_ms_p50: null, picked_avg: null, delivered: 0, overlap_with_v1_avg: null };
  try {
    const r = await itemsPool.query(
      `SELECT COALESCE(jsonb_object_agg(m.mode, m.n), '{}'::jsonb) AS by_mode
         FROM (SELECT mode, count(*)::int AS n FROM knowledge_recall_log WHERE ts > now() - ($1 || ' days')::interval GROUP BY mode) m`, [String(d)]);
    const r2 = await itemsPool.query(
      `SELECT COALESCE(jsonb_object_agg(x.reader, x.n) FILTER (WHERE x.reader IS NOT NULL), '{}'::jsonb) AS by_reader
         FROM (SELECT reader, count(*)::int AS n FROM knowledge_recall_log WHERE ts > now() - ($1 || ' days')::interval GROUP BY reader) x`, [String(d)]);
    const r3 = await itemsPool.query(
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE reader_status='failed' OR status='failed')::int AS reader_failed,
              percentile_disc(0.5) WITHIN GROUP (ORDER BY reader_ms) AS p50,
              percentile_disc(0.95) WITHIN GROUP (ORDER BY reader_ms) AS p95,
              percentile_disc(0.5) WITHIN GROUP (ORDER BY stage1_ms) AS s1p50,
              avg(cardinality(picked)) FILTER (WHERE status='done') AS picked_avg,
              count(*) FILTER (WHERE delivered_at IS NOT NULL)::int AS delivered,
              avg((SELECT count(*) FROM unnest(picked) p WHERE p = ANY(v1_names))::float8) FILTER (WHERE status='done' AND v1_names IS NOT NULL) AS overlap
         FROM knowledge_recall_log WHERE ts > now() - ($1 || ' days')::interval`, [String(d)]);
    const a = r3.rows[0] as Record<string, unknown>;
    const num = (v: unknown) => (v == null ? null : Number(v));
    return {
      days: d, requests: Number(a.total ?? 0), by_mode: (r.rows[0]?.by_mode ?? {}) as Record<string, number>,
      by_reader: (r2.rows[0]?.by_reader ?? {}) as Record<string, number>, reader_failed: Number(a.reader_failed ?? 0),
      reader_ms_p50: num(a.p50), reader_ms_p95: num(a.p95), stage1_ms_p50: num(a.s1p50),
      picked_avg: a.picked_avg == null ? null : Math.round(Number(a.picked_avg) * 100) / 100,
      delivered: Number(a.delivered ?? 0), overlap_with_v1_avg: a.overlap == null ? null : Math.round(Number(a.overlap) * 100) / 100,
    };
  } catch { return empty; }
}
