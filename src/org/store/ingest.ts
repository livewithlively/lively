// 자동 인입 라인 — org_ingest_policy(허용선 정책 #638) · org_distiller(자료 증류기 #1289) · 인입 게이트 관측(#656).
//  (#1313 R18) 구 org/store.ts 에서 verbatim 분리.
import { itemsPool } from "../../db/client.js";
import { HttpError } from "../../http-error.js";
import { invalidateIngestPolicyCache } from "../ingest/ingest-policy-load.js";   // #783 정책 쓰기 → 캐시 즉시 무효화(스위치가 곧바로 먹게)
import { audit } from "./audit.js";
import { bumpCoverageVersion } from "../distill/coverage-version.js";   // #5147 레인 쓰기 → 커버리지 캐시 무효화
import { drawerOfLane, settleDrawerTarget } from "../liv/lane-skeleton.js";   // #1631 · #5235 — 서랍 레인의 목적지
import type { LaneJobPlan } from "../distill/ensure-job.js";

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

// #783 프리셋 규칙(관리탭 스위치가 관리)은 id 없이도 preset 키로 찾아 갱신한다 — 스위치 토글이 중복 행을 만들지 않게.
export async function upsertIngestPolicy(input: IngestPolicyUpsertInput, actor?: string, source?: string): Promise<IngestPolicyRow> {
  const action = input.action ?? "confirm";
  if (!["auto", "confirm", "drop"].includes(action)) throw new Error("action 은 auto|confirm|drop");
  const actionUpdate = input.action_update ?? "auto";
  if (!["auto", "review", "stage", "drop"].includes(actionUpdate)) throw new Error("action_update 는 auto|review|stage|drop");
  const prov = normMatch(input.match_provenance);
  if (prov !== null && !["authored", "observed"].includes(prov)) throw new Error("match_provenance 는 authored|observed 또는 비움");
  const actorKind = normMatch(input.match_actor_kind);
  if (actorKind !== null && !["ai", "human"].includes(actorKind)) throw new Error("match_actor_kind 는 ai|human 또는 비움");
  const vals = {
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
    const r = await itemsPool.query(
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
  const r = await itemsPool.query(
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
  await itemsPool.query(`DELETE FROM org_ingest_policy WHERE id=$1`, [id]);
  await audit("org_ingest_policy", String(id), "delete", cur.rows[0], null, actor, source);
  invalidateIngestPolicyCache();
}

// ════════ 자료 증류기 — org_distiller (프로젝트 #1289) ════════
//  "어떤 자료를 · 무슨 기준으로 · 어떤 형식의 지식으로" 를 n개 정의. 스코프·배타배정·프롬프트는 org/distill/distiller.ts,
//  여기선 CRUD 만(ingest-policy 와 동형). 실행은 scheduler 의 distill_sources[_headless] 액션.
//  ⚠ 정책(밸브)이 아니라 생산 라인이다 — 캐시 무효화 대상 없음(매 배치 DB 를 읽는다).

export interface DistillerUpsertInput {
  id?: number;
  key?: string;
  label?: string | null;
  enabled?: boolean;
  priority?: number;
  match_kinds?: string[] | string | null;
  match_system?: string | null;
  include_channels?: string[] | string | null;
  exclude_channels?: string[] | string | null;
  include_authors?: string[] | string | null;
  exclude_authors?: string[] | string | null;
  exclude_bots?: boolean;
  min_chars?: number;
  /** (#5999) 자료의 공개범위로 거른다 — "open" | "members" · null·빈 값 = 가리지 않음. */
  match_visibility?: string | null;
  lookback_days?: number | null;
  criteria_md?: string | null;
  format_md?: string | null;
  target_category?: string | null;
  default_type?: string | null;
  name_prefix?: string | null;
  thread_aware?: boolean;
  prefilter_level?: number;
  prefilter_rules?: Record<string, unknown> | null;
  prompt_sections?: Record<string, unknown> | null;
  batch_size?: number;
  batch_max_msgs?: number;
  mode?: string;
  session_ref?: string | null;
  harness?: string | null;
  model?: string | null;
  effort?: string | null;
  requester?: string | null;
  note?: string | null;
}

// 리스트 축 정규화 — 관리탭은 줄바꿈/쉼표로 받고(사람이 채널명을 붙여넣는다), API 는 배열로도 받는다. 둘 다 여기서 흡수.
//  ⚠ export 인 이유: **미리보기(mergeDraftDistiller)가 같은 함수를 써야** "저장하면 이렇게 된다"가 참이 된다.
//   따로 구현하면 규칙이 둘로 갈려 미리보기가 거짓이 되고, 실제로 그렇게 깨졌다(#1557).
export function normList(v: string[] | string | null | undefined): string[] | null {
  if (v === undefined || v === null) return null;
  const arr = Array.isArray(v) ? v : String(v).split(/[\n,]/);
  const out = arr.map((s) => String(s).trim().replace(/^#/, "")).filter(Boolean);   // 슬랙 '#채널' 붙여넣기 흡수
  return out.length ? out : null;
}
/** (#5999) 증류기의 공개범위 필터 — "open" | "members" 만 받는다. 그 밖(빈 값 · 모르는 값)은 «가리지 않음»(null). */
export function normMatchVisibility(v: unknown): "open" | "members" | null {
  const s = String(v ?? "").trim().toLowerCase();
  return s === "open" || s === "members" ? s : null;
}

export function normText(v: string | null | undefined): string | null {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  return s === "" ? null : s;
}
const DKEY_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

const D_SEL = `id, key, label, enabled, priority,
  match_kinds, match_system, include_channels, exclude_channels, include_authors, exclude_authors,
  exclude_bots, min_chars, lookback_days, match_visibility,
  criteria_md, format_md, target_category, default_type, name_prefix, thread_aware,
  prefilter_level, prefilter_rules, prompt_sections,
  batch_size, batch_max_msgs, mode, session_ref, harness, model, effort, requester,
  last_run_at, last_status, last_summary, note, updated_at`;

// 부분 갱신의 병합 규칙(순수 — 테스트 seam). 이 결함의 전부가 이 한 줄의 판정이다:
//  · 입력에 그 키가 있고 undefined 가 아니면 → 보낸 값을 쓴다(명시적 null 은 '지우기'라 그대로 반영).
//  · 없으면 → 기존 행의 값을 유지한다. 기존 행이 없으면(신규) 기본값.
//  ⚠ truthy 검사로 바꾸지 마라 — enabled:false·priority:0 을 '미지정'으로 오해해 증류기를 못 끄게 된다.
// 조각 오버라이드 위생(#1419-B) — 알려진 **편집 가능** 조각만, 문자열만 남긴다.
//  불변 조각(targeting·guards)은 조립부가 무시하지만 저장 단계에서도 걸러 DB 에 오해를 남기지 않는다
//  (관리탭이 그걸 편집란으로 오인하면 안 된다). 오타 키·비문자열도 여기서 버린다.
const EDITABLE_SECTIONS = new Set(["intro", "criteria", "format", "thread", "procedure"]);
export function sanitizePromptSections(v: unknown): Record<string, string> | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (EDITABLE_SECTIONS.has(k) && typeof val === "string") out[k] = val;
  }
  return Object.keys(out).length ? out : null;
}

export function pickDistillerField<T>(
  input: Record<string, unknown>, before: Record<string, unknown> | undefined, key: string, computed: T,
): T {
  const given = Object.prototype.hasOwnProperty.call(input, key) && input[key] !== undefined;
  return given || !before ? computed : (before[key] as T);
}

// #2415 — 켜진 채로 저장된 증류기는 **그것을 돌릴 잡**이 있어야 한다. 없으면 마련한다(정책은 distill/ensure-job.ts).
//  실패는 삼킨다: 증류기 저장은 이미 끝났고, 잡 정비 실패가 그것을 되돌릴 이유는 아니다.
//  (#5235) 결과를 돌려준다 — 잡이 새로 생기거나 돌릴 잡이 없는 것을 저장한 사람이 몰랐다(고객사 첫 세팅 실측).
async function ensureJobForEnabled(row: Record<string, unknown>, actor?: string): Promise<LaneJobPlan | null> {
  if (!row?.enabled) return null;
  const key = String(row.key ?? "").trim();
  if (!key) return null;
  try {
    const { ensureDistillJob, laneJobPlan } = await import("../distill/ensure-job.js");
    const plan = await ensureDistillJob(key, actor ?? null);
    if (plan.action !== "none") console.info(`[distill] 증류기 '${key}' 를 켜며 잡 정비: ${plan.action} — ${plan.reason}`);
    return laneJobPlan(plan);
  } catch (e) {
    console.warn(`[distill] 증류기 '${key}' 잡 정비 실패: ${(e as Error)?.message ?? e}`);
    return null;
  }
}

/**
 * 레인 목적지 판정(순수) — 이 `target_category` 를 저장해도 되나. (#1631)
 *
 *  왜 막나: 이 값은 TEXT 컬럼이라 지금껏 **무엇이든** 들어갔고, 증류 프롬프트가 그걸 그대로
 *   *"분류(category)는 'comms' 로 고정해 저장한다"* 로 싣는다(distiller.ts). 그 축이 없으면 LLM 이
 *   알아서 다른 데 넣는데 — 실측(2026-09-02, 서리재): 가장 많이 일한 레인 `liv-comms` 의 목적지 `comms` 가
 *   실존하지 않았고, 자료 54건에서 나온 지식 17건이 다른 5축으로 흩어졌다. **결과는 나쁘지 않았지만
 *   화면은 여전히 «목적지: comms» 라고 말한다** — 설정이 사실이 아니다. 그걸 저장 시점에 막는다.
 *
 *  비활성(deprecated) 축도 거절한다 — 새 지식을 그리로 보내는 건 «비활성» 의 뜻과 정반대다.
 *  빈 값·null 은 통과: catch-all 레인의 정상 상태다(목적지를 안 정하고 분류기에 맡긴다).
 */
export function judgeTargetCategory(
  target: string | null | undefined,
  stateByKey: ReadonlyMap<string, string>,
): { ok: true } | { ok: false; reason: "unknown" | "deprecated" } {
  const t = String(target ?? "").trim();
  if (!t) return { ok: true };
  const state = stateByKey.get(t);
  if (state === undefined) return { ok: false, reason: "unknown" };
  return state === "active" ? { ok: true } : { ok: false, reason: "deprecated" };
}

/** 위 판정의 재료 — 분류축 key → state. merged 는 이미 사라진 축이라 담지 않는다(=unknown 취급). */
async function categoryStateByKey(): Promise<Map<string, string>> {
  const r = await itemsPool.query(`SELECT key, state FROM category WHERE state <> 'merged'`);
  return new Map(r.rows.map((x: { key: string; state: string }) => [String(x.key), String(x.state)]));
}

export async function upsertDistiller(input: DistillerUpsertInput, actor?: string, source?: string): Promise<Record<string, unknown>> {
  return (await saveDistiller(input, actor, source)).row;
}

/** upsertDistiller + 이 레인을 돌릴 잡(job_plan) — 저장한 사람에게 응답으로 말하는 자리만 쓴다(#5235). 켜진 채 저장했을 때만 있다. */
export async function saveDistiller(input: DistillerUpsertInput, actor?: string, source?: string, options?: { createOnly: boolean }): Promise<{ row: Record<string, unknown>; job_plan: LaneJobPlan | null }> {
  // 가져오기 기본값은 두 연결이 함께 들어와도 사람이 먼저 저장한 설정을 절대 갱신하지 않는다.
  if (options?.createOnly && input.id != null) throw new Error("기본 증류기는 key로만 만듭니다.");
  // 대상 행 — id 우선, 없으면 key(멱등 upsert: 같은 key 로 다시 저장하면 갱신).
  let targetId = input.id ?? null;
  const key = normText(input.key);
  if (options?.createOnly && key) {
    const row = (await itemsPool.query(`SELECT ${D_SEL} FROM org_distiller WHERE key=$1`, [key])).rows[0];
    if (row) return { row, job_plan: null };
  } else if (!targetId && key) {
    const r = await itemsPool.query(`SELECT id FROM org_distiller WHERE key=$1`, [key]);
    targetId = r.rows[0]?.id ?? null;
  }
  if (!targetId && !key) throw new Error("key 가 필요합니다(증류기 식별자).");
  if (key && !DKEY_RE.test(key)) throw new Error("key 는 소문자 슬러그(a-z0-9._-, 64자 이내)");

  //  목적지 검증(#1631) — 없는 축·비활성 축으로는 저장할 수 없다. 판정은 위 순수 함수가 한다.
  //  ⚠ undefined(미지정)는 부분 갱신에서 «안 건드림» 이라 검사하지 않는다 — 명시한 값만 본다.
  if (input.target_category !== undefined) {
    const verdict = judgeTargetCategory(input.target_category, await categoryStateByKey());
    if (!verdict.ok) {
      const live = [...(await categoryStateByKey())].filter(([, st]) => st === "active").map(([k]) => k);
      //  ⚠ **HttpError(400) 로 던진다.** 평범한 Error 면 rest-util 이 500 «internal_error» 로 뭉개서
      //   «있는 축은 이것들이다» 라는 안내가 통째로 사라진다(dev 실측 2026-09-03: 실제로 그랬다).
      //   막는 것보다 **왜 막혔고 무엇을 넣어야 하나**가 이 검증의 값어치다 — #2474 가 배운 그 자리다.
      //   (스토어가 HttpError 를 쓰는 전례: v6/shared-folder-store.ts. http-error.ts 는 독립 모듈이라 순환 없음.)
      throw new HttpError(400, verdict.reason === "unknown"
        ? `목적지 분류축 '${String(input.target_category).trim()}' 이(가) 없습니다 — 있는 축: ${live.join(", ") || "(없음)"}`
        : `목적지 분류축 '${String(input.target_category).trim()}' 은(는) 비활성입니다 — 새 지식을 비활성 축으로 보낼 수 없습니다. 있는 축: ${live.join(", ") || "(없음)"}`);
    }
  }

  // ⚠ **부분 갱신** — 기존 행이 있으면 입력에 없는 필드는 현 값을 유지한다.
  //  종전엔 미지정 필드를 기본값으로 덮어써서, `{key, batch_size}` 한 줄이 그 증류기의 기준·형식·채널·
  //  사전필터를 **통째로 날렸다**(실측 2026-07-31: batch_size 만 바꾸려다 튜닝한 키워드 62개와 criteria 3,458자가
  //  사라지고 enabled 까지 false 로 꺼졌다 — 잔량이 24→306 으로 튀었다). 툴 설명은 "같은 key 로 다시 저장하면
  //  갱신"이라 부분 갱신을 약속하는데 동작은 전체 치환이었다. 모든 필드가 optional 인 스키마도 같은 약속이다.
  //  ⚠ 없음(undefined)과 비움(null)은 다르다 — 명시적 null 은 그 필드를 지우는 뜻이므로 그대로 반영한다.
  const before0 = targetId
    ? (await itemsPool.query(`SELECT ${D_SEL} FROM org_distiller WHERE id=$1`, [targetId])).rows[0] as Record<string, unknown> | undefined
    : undefined;
  if (targetId && !before0) throw new Error(`org_distiller #${targetId} 없음`);
  const pick = <T>(k: keyof DistillerUpsertInput, next: T): T =>
    pickDistillerField(input as Record<string, unknown>, before0, k as string, next);

  //  목적지(#1631 · #5235) — 서랍 레인의 빈 목적지는 되살리거나 거절한다. 판정은 settleDrawerTarget 이 한다(왜·표 = 그 머리말).
  //   위의 명시값 검증과 달리 **비었을 때** 도는 판정이라 여기서 따로 부른다 — 비어 있지 않으면 카테고리 표를 안 읽는다.
  const laneKey = key || (before0?.key as string | undefined) || null;
  const pickedTarget = pick("target_category", normText(input.target_category));
  const stateByKey = !normText(pickedTarget) && drawerOfLane(laneKey) ? await categoryStateByKey() : new Map<string, string>();
  const settled = settleDrawerTarget({
    key: laneKey, given: pickedTarget, stateOf: (k) => stateByKey.get(k),
    clearing: input.target_category !== undefined && !normText(input.target_category)
      && (!before0 || !!normText(before0.target_category as string | null | undefined)),
  });
  if ("refuse" in settled) {
    throw new HttpError(400, `레인 '${laneKey}' 은(는) key 가 곧 목적지라 카테고리 '${settled.refuse}' 로 정해져 있어 목적지를 비울 수 없습니다 — 다른 카테고리로 옮기려면 그 카테고리를 목적지로 넣고, AI 가 내용으로 고르게 하려면 'liv-' 로 시작하지 않는 key 로 새 증류기를 만드세요.`);
  }

  const mode = pick("mode", input.mode ?? "headless") as string;
  if (!["headless", "session"].includes(mode)) throw new Error("mode 는 headless|session");
  const sessionRef = pick("session_ref", normText(input.session_ref));
  if (mode === "session" && !sessionRef) throw new Error("mode=session 이면 타깃 상시 세션(session_ref)이 필요합니다.");
  // batch_size = 스레드 상한(자료 건수가 아니다) · batch_max_msgs = 메시지 상한. 첫 스레드는 메시지 상한 예외.
  const batch = Number(pick("batch_size", Number.isFinite(input.batch_size) ? Math.trunc(input.batch_size as number) : 3));
  if (!Number.isFinite(batch) || batch < 1 || batch > 200) throw new Error("batch_size(스레드 수) 는 1~200");
  const batchMsgs = Number(pick("batch_max_msgs", Number.isFinite(input.batch_max_msgs) ? Math.trunc(input.batch_max_msgs as number) : 20));
  if (!Number.isFinite(batchMsgs) || batchMsgs < 1 || batchMsgs > 2000) throw new Error("batch_max_msgs 는 1~2000");
  const lookback = pick("lookback_days",
    input.lookback_days === undefined || input.lookback_days === null || !Number.isFinite(input.lookback_days)
      ? null : Math.max(0, Math.trunc(input.lookback_days as number)) || null);

  const vals = {
    key: key || (before0?.key as string | undefined) || null,
    label: pick("label", normText(input.label)),
    enabled: pick("enabled", input.enabled ?? false),
    priority: pick("priority", Number.isFinite(input.priority) ? Math.trunc(input.priority as number) : 0),
    match_kinds: pick("match_kinds", normList(input.match_kinds)),
    match_system: pick("match_system", normText(input.match_system)),
    include_channels: pick("include_channels", normList(input.include_channels)),
    exclude_channels: pick("exclude_channels", normList(input.exclude_channels)),
    include_authors: pick("include_authors", normList(input.include_authors)),
    exclude_authors: pick("exclude_authors", normList(input.exclude_authors)),
    exclude_bots: pick("exclude_bots", input.exclude_bots ?? true),
    min_chars: pick("min_chars", Number.isFinite(input.min_chars) ? Math.max(0, Math.trunc(input.min_chars as number)) : 0),
    lookback_days: lookback,
    criteria_md: pick("criteria_md", normText(input.criteria_md)),
    format_md: pick("format_md", normText(input.format_md)),
    target_category: settled.target,
    default_type: pick("default_type", normText(input.default_type)),
    name_prefix: pick("name_prefix", normText(input.name_prefix)),
    thread_aware: pick("thread_aware", input.thread_aware ?? true),
    // 사전 필터 — 레버(0~100)와 축별 덮어쓰기. 레버 0 = 필터 끔(구 동작 그대로).
    prefilter_level: pick("prefilter_level", Number.isFinite(input.prefilter_level) ? Math.max(0, Math.min(100, Math.trunc(input.prefilter_level as number))) : 0),
    prefilter_rules: pick("prefilter_rules", (input.prefilter_rules && typeof input.prefilter_rules === "object") ? input.prefilter_rules : null),
    prompt_sections: pick("prompt_sections", sanitizePromptSections(input.prompt_sections)),
    batch_size: batch,
    batch_max_msgs: batchMsgs,
    mode,
    session_ref: sessionRef,
    harness: pick("harness", normText(input.harness)),
    model: pick("model", normText(input.model)),
    effort: pick("effort", normText(input.effort)),
    requester: pick("requester", normText(input.requester)),
    match_visibility: pick("match_visibility", normMatchVisibility(input.match_visibility)),
    note: pick("note", normText(input.note)),
  };

  if (targetId) {
    const before = before0!;   // 위에서 조회·존재확인 완료(부분 갱신의 기준값)
    const r = await itemsPool.query(
      `UPDATE org_distiller SET key=COALESCE($2,key), label=$3, enabled=$4, priority=$5,
         match_kinds=$6, match_system=$7, include_channels=$8, exclude_channels=$9,
         include_authors=$10, exclude_authors=$11, exclude_bots=$12, min_chars=$13, lookback_days=$14,
         criteria_md=$15, format_md=$16, target_category=$17, default_type=$18, name_prefix=$19, thread_aware=$20,
         batch_size=$21, mode=$22, session_ref=$23, model=$24, effort=$25, requester=$26, note=$27,
         prefilter_level=$29, prefilter_rules=$30::jsonb, batch_max_msgs=$31, prompt_sections=$32::jsonb,
         harness=$33, match_visibility=$35,
         --  레인 스위치(enabled)를 **바꿔** 저장했을 때만 자동 정지 표식을 지운다(다시 켰다).
         --   «명시» 로 판정하면 안 된다 — 관리탭 폼은 바꾸지 않은 스위치 값도 늘 함께 보낸다. 스위치를 그대로 둔 저장
         --   (프리셋 재실행·배치 크기 한 줄 수정·폼 저장)이 지우면 자동 정지 레인이 조용히
         --   «사람이 끈 레인» 이 되어 그 몫이 다른 레인·방치 폴백으로 샌다(org/distill/distiller.isAutoDisabledLane).
         last_summary=(CASE WHEN $34::boolean AND jsonb_typeof(last_summary)='object' THEN last_summary - 'auto_disabled' ELSE last_summary END),
         version=version+1, updated_at=now(), updated_by=$28
       WHERE id=$1 RETURNING ${D_SEL}`,
      [targetId, vals.key, vals.label, vals.enabled, vals.priority,
       vals.match_kinds, vals.match_system, vals.include_channels, vals.exclude_channels,
       vals.include_authors, vals.exclude_authors, vals.exclude_bots, vals.min_chars, vals.lookback_days,
       vals.criteria_md, vals.format_md, vals.target_category, vals.default_type, vals.name_prefix, vals.thread_aware,
       vals.batch_size, vals.mode, vals.session_ref, vals.model, vals.effort, vals.requester, vals.note, actor ?? null,
       vals.prefilter_level, vals.prefilter_rules ? JSON.stringify(vals.prefilter_rules) : null, vals.batch_max_msgs,
       vals.prompt_sections ? JSON.stringify(vals.prompt_sections) : null, vals.harness,
       input.enabled !== undefined && Boolean(input.enabled) !== Boolean(before.enabled), vals.match_visibility]);
    await audit("org_distiller", String(targetId), "update", before, r.rows[0], actor, source);
    bumpCoverageVersion();
    return { row: r.rows[0], job_plan: await ensureJobForEnabled(r.rows[0], actor) };
  }

  const r = await itemsPool.query(
    `INSERT INTO org_distiller(key, label, enabled, priority,
       match_kinds, match_system, include_channels, exclude_channels, include_authors, exclude_authors,
       exclude_bots, min_chars, lookback_days,
       criteria_md, format_md, target_category, default_type, name_prefix, thread_aware,
       batch_size, mode, session_ref, model, effort, requester, note, created_by, updated_by,
       prefilter_level, prefilter_rules, batch_max_msgs, prompt_sections, harness, match_visibility)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$27,$28,$29::jsonb,$30,$31::jsonb,$32,$33)
     ${options?.createOnly ? "ON CONFLICT DO NOTHING" : ""}
     RETURNING ${D_SEL}`,
    [vals.key, vals.label, vals.enabled, vals.priority,
     vals.match_kinds, vals.match_system, vals.include_channels, vals.exclude_channels,
     vals.include_authors, vals.exclude_authors, vals.exclude_bots, vals.min_chars, vals.lookback_days,
     vals.criteria_md, vals.format_md, vals.target_category, vals.default_type, vals.name_prefix, vals.thread_aware,
     vals.batch_size, vals.mode, vals.session_ref, vals.model, vals.effort, vals.requester, vals.note, actor ?? null,
     vals.prefilter_level, vals.prefilter_rules ? JSON.stringify(vals.prefilter_rules) : null, vals.batch_max_msgs,
     vals.prompt_sections ? JSON.stringify(vals.prompt_sections) : null, vals.harness, vals.match_visibility]);
  if (options?.createOnly && !r.rows.length) {
    const existing = (await itemsPool.query(`SELECT ${D_SEL} FROM org_distiller WHERE key=$1`, [key])).rows[0];
    if (!existing) throw new Error("기본 증류기 생성 결과를 확인하지 못했습니다.");
    return { row: existing, job_plan: null };
  }
  await audit("org_distiller", String(r.rows[0].id), "insert", null, r.rows[0], actor, source);
  bumpCoverageVersion();
  return { row: r.rows[0], job_plan: await ensureJobForEnabled(r.rows[0], actor) };
}

export async function removeDistiller(idOrKey: number | string, actor?: string, source?: string): Promise<void> {
  const isId = typeof idOrKey === "number" || /^\d+$/.test(String(idOrKey));
  const cur = isId
    ? await itemsPool.query(`SELECT ${D_SEL} FROM org_distiller WHERE id=$1`, [Number(idOrKey)])
    : await itemsPool.query(`SELECT ${D_SEL} FROM org_distiller WHERE key=$1`, [String(idOrKey)]);
  const row = cur.rows[0];
  if (!row) return;
  await itemsPool.query(`DELETE FROM org_distiller WHERE id=$1`, [row.id]);
  bumpCoverageVersion();
  await audit("org_distiller", String(row.id), "delete", row, null, actor, source);
}

// 실행 결과 기록 — 잡이 매 배치 끝에 호출(관리탭이 '마지막 실행'을 여기서 읽는다).
export async function recordDistillerRun(id: number, status: string, summary: unknown): Promise<void> {
  await itemsPool.query(
    //  자동 정지 표식은 보존한다 — 틱이 배치를 낸 직후 같은 계정의 형제 레인이 401 로 이 레인을 자동 정지시키면,
    //   뒤이은 이 기록이 표식을 덮어 «사람이 끈 레인» 으로 바뀌고 그 몫이 샌다(auth-failure-response.stopLanes).
    `UPDATE org_distiller SET last_run_at=now(), last_status=$2,
            last_summary=(CASE WHEN jsonb_typeof(last_summary)='object' AND last_summary ? 'auto_disabled'
                               THEN $3::jsonb || jsonb_build_object('auto_disabled', last_summary->'auto_disabled', 'auto_disabled_reason', last_summary->'auto_disabled_reason')
                               ELSE $3::jsonb END)
      WHERE id=$1`,
    [id, String(status).slice(0, 40), JSON.stringify(summary ?? {})]);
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
