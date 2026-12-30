// org_classifier — 분류기 레지스트리 + **스코프된 인박스**(#1419 T4). 증류기(distill/distiller-store.ts)의 분류판.
//  #4194 — 사람·에이전트에겐 증류기의 **«카테고리 붙이기» 레인**이다(org/distill/lanes.ts). 이름(org_classifier·classifier*)은
//   저장소·롤백·컨트롤플레인 호환 때문에 그대로 둔다 — 까닭은 org/schema/connectors-ingest.ts 의 테이블 주석.
//
//  이 파일의 어려운 부분은 CRUD 가 아니라 `classifierInbox` 다 — "이 분류기가 지금 맡은 지식은 무엇인가".
//  배타 배정(한 지식은 가장 앞선 분류기 하나에만)을 SQL 한 번으로 풀어야 하고, 그게 아니면 분류기를 둘
//  만드는 순간 둘이 같은 지식을 동시에 분류해 서로의 제안을 덮는다.
import { audit, itemsPool, knowledgeVisWhere, q } from "../core.js";
import { takeOn } from "../agent/in-charge.js";
import { bumpCoverageVersion } from "../distill/coverage-version.js";   // #5147 레인 쓰기 → 커버리지 캐시 무효화
import { isClaimingLane } from "../distill/lanes.js";

export interface ClassifierRow {
  id: number; key: string; label: string | null; enabled: boolean; priority: number;
  target: string; confidence_below: number | null;
  match_types: string[] | null; match_provenance: string | null;
  match_systems: string[] | null; exclude_names: string[] | null;
  min_chars: number; lookback_days: number | null;
  criteria_md: string | null; candidate_categories: string[] | null; confirm_threshold: number;
  batch_size: number; mode: string; session_ref: string | null;
  harness: string | null; model: string | null; effort: string | null; requester: string | null;
  last_run_at: string | null; last_status: string | null; last_summary: unknown;
  note: string | null;
  /** 파생 — 화면용 '무엇을 맡나' 한 줄 요약. */
  scope_text?: string;
}

const COLS = `id, key, label, enabled, priority, target, confidence_below,
  match_types, match_provenance, match_systems, exclude_names,
  min_chars, lookback_days, criteria_md, candidate_categories, confirm_threshold,
  batch_size, mode, session_ref, harness, model, effort, requester,
  last_run_at, last_status, last_summary, note`;

/** 사람이 읽는 스코프 한 줄 — 목록에서 '이 분류기가 뭘 맡나'가 바로 보이게. */
function scopeText(r: ClassifierRow): string {
  const bits: string[] = [];
  //  #4194 — 재분류 모드는 폐지(scopeWhere 참조). low_confidence 레인은 아무것도 맡지 않는다는 사실을 그대로 말한다.
  if (r.target === "low_confidence") return "맡는 지식 없음(폐지된 재분류 모드 — 재분류는 점검이 합니다)";
  bits.push("미분류 지식");
  if (r.match_types?.length) bits.push(`유형 ${r.match_types.join("·")}`);
  if (r.match_provenance) bits.push(r.match_provenance === "authored" ? "직접 쓴 지식" : "수집해 바로 들어온 지식");
  if (r.match_systems?.length) bits.push(`출처 ${r.match_systems.join("·")}`);
  if (r.candidate_categories?.length) bits.push(`후보 카테고리 ${r.candidate_categories.length}개`);
  if (r.lookback_days) bits.push(`최근 ${r.lookback_days}일`);
  return bits.join(" · ") || "전체";
}

/**
 * 한 분류기의 스코프 WHERE 절 — 인박스·커버리지·미리보기가 **같은 조건**을 쓰게 한 곳에서 만든다.
 *  (화면의 '남은 건수'와 실제로 배치에 실리는 것이 다르면 그 화면은 거짓말을 하는 것이다.)
 *
 *  ⚠ params 를 **공유 배열로 이어 받는다** — 배타 배정이 이 함수를 여러 번(나 + 앞선 분류기 수만큼) 부르고
 *   그 조각들이 한 쿼리에 합쳐지기 때문이다. 그래서 자리표시자 번호는 반드시 배열 길이에서 파생해야 한다.
 *   여기서 번호가 어긋나면 **엉뚱한 값으로 필터링되면서도 쿼리는 성공한다**(조용한 오작동) — 그래서 테스트로 잠갔다.
 *  @internal 테스트 전용 노출(classifier-scope.test.ts).
 */
export function scopeWhere(r: ClassifierRow, params: unknown[]): string {
  const w: string[] = ["k.lifecycle='active'"];

  // 대상 — 카테고리 행이 0건인 지식(미분류)만.
  //  ⚠ #4194 — 재분류 모드(target=low_confidence · both 의 절반)는 폐지했다. 이 레인의 쓰기 도구
  //   knowledge_propose_category 는 카테고리 행이 **하나라도 있으면 no-op** 인데, low_confidence 인박스는 정의상
  //   이미 proposed 행이 있는 지식만 집는다 — LLM 을 부르고 '봤다' 만 찍을 뿐 아무것도 못 바꿨다.
  //   이미 붙은 카테고리를 고치는 일은 점검(관리기 «분류 어긋남 보정» move_category)이 한다.
  //   값은 DB CHECK 에 그대로 남긴다(옛 이미지로 롤백해도 행이 유효하다). low_confidence = 빈 인박스(FALSE 를 AND 로 —
  //   앞선 레인으로서 그 스코프가 FALSE 라 배타 배정의 부정에 아무것도 더하지 않아 뒤 레인 몫을 빼앗지 않는다) · both = 미분류만.
  const unmapped = `NOT EXISTS (SELECT 1 FROM knowledge_category kc WHERE kc.name=k.name)`;
  w.push(r.target === "low_confidence" ? "FALSE" : unmapped);

  if (r.match_types?.length) { params.push(r.match_types); w.push(`k.type = ANY($${params.length}::text[])`); }
  if (r.match_provenance) { params.push(r.match_provenance); w.push(`k.provenance = $${params.length}`); }
  if (r.match_systems?.length) { params.push(r.match_systems); w.push(`k.external_system = ANY($${params.length}::text[])`); }
  if (r.exclude_names?.length) { params.push(r.exclude_names); w.push(`NOT (k.name = ANY($${params.length}::text[]))`); }
  if (r.min_chars > 0) { params.push(r.min_chars); w.push(`char_length(COALESCE(k.body_md,'')) >= $${params.length}`); }
  if (r.lookback_days) { params.push(r.lookback_days); w.push(`k.updated_at >= now() - ($${params.length} || ' days')::interval`); }
  //  (#1631) 종전엔 '분류의 space 로 좁히기'가 있었다. 그 공간 자체를 걷어냈으므로 축도 함께 없앤다 —
  //   좁히고 싶으면 candidate_categories(후보 축)를 쓴다.
  return w.join(" AND ");
}

/**
 * DB 행 → ClassifierRow. id 를 여기서 숫자로 맞춘다(#5235).
 *  ⚠ id 는 BIGSERIAL 이라 드라이버가 **문자열**로 주는데 타입은 number 라 컴파일러가 못 잡는다. 그 값을 getClassifier 에 되넘기면
 *   key 로 찾다 못 찾아 null 이 된다 — 삭제가 아무것도 안 지운 채 { ok: true } 로 끝났고(화면엔 «삭제했습니다»), 수정 응답의 레인이 null 이었다.
 */
function toRow(r: unknown): ClassifierRow {
  const row = r as ClassifierRow;
  row.id = Number(row.id);
  row.scope_text = scopeText(row);
  return row;
}

export async function listClassifiers(): Promise<ClassifierRow[]> {
  const rows = await q(itemsPool, `SELECT ${COLS} FROM org_classifier ORDER BY priority DESC, id`);
  return rows.map(toRow);
}

export async function getClassifier(idOrKey: number | string): Promise<ClassifierRow | null> {
  const rows = typeof idOrKey === "number"
    ? await q(itemsPool, `SELECT ${COLS} FROM org_classifier WHERE id=$1`, [idOrKey])
    : await q(itemsPool, `SELECT ${COLS} FROM org_classifier WHERE key=$1`, [idOrKey]);
  return rows[0] ? toRow(rows[0]) : null;
}

/**
 * 이 레인이 지금 맡은 지식의 WHERE 절 — **배타 배정**이 여기 들어 있다. 인박스(표본)와 잔량(COUNT)이 같은 조건을 쓴다.
 *
 *  한 지식은 스코프가 겹치는 레인 중 **우선순위가 가장 높은 하나**에만 배정된다. 안 그러면 레인을 둘
 *  만드는 순간 둘이 같은 지식을 동시에 분류해 서로의 제안을 덮어쓴다(마지막에 쓴 쪽이 이긴다 — 비결정적).
 *  구현: 나보다 앞선(우선순위 높은) **맡은**(isClaimingLane — 일하는 레인 + 자격 실패로 자동 정지된 레인, 폐지 모드 제외)
 *  레인의 스코프에 걸리는 지식을 뺀다. 자동 정지 레인을 빼면 그 몫이 뒤 레인으로 넘어가 다른 계정·기준으로 분류된다.
 *
 *  ⚠ 이미 판정한 것(org_classifier_seen)도 뺀다 — 증류기 실측(#1289)에서 'skip 한 것이 매 배치 재등장'이
 *   진행을 0 으로 만들었다. 분류는 updated_at DESC 정렬이라 더 나쁘다(못 정한 것이 영원히 맨 앞).
 *   (카테고리를 잃은 지식은 그 순간 '봤다' 기록이 지워진다 — v6/knowledge-store unlink·restore, category-store delete.)
 *
 *  ⚠ 앞선 레인들은 **부정 하나**로 묶는다 — NOT COALESCE((a1) OR (a2) …, false). 레인마다 NOT (스코프) 를 이어 붙이면 둘이 깨진다:
 *   ① 칸이 빈 지식(출처 · 종류가 NULL)에서 앞선 레인 스코프가 NULL 이 되고 NOT NULL = NULL 이라, 그 지식이 앞선 레인 몫도
 *      이 레인 몫도 아닌 채 **조용히 빠진다**(사각지대에도 안 잡힌다 — 증류 레인의 «채널 NULL 자료» 사고와 같은 꼴).
 *   ② 플래너가 부정 절마다 추정을 곱해 레인 수만큼 후보를 1행으로 무너뜨리고, 미분류 · 판정 기록 anti-join 이 Nested Loop 가
 *      되어 후보마다 안쪽 표를 다시 훑는다. 묶은 부정은 3값 논리로 «어느 앞선 스코프도 참이 아님» 이고, 추정이 레인 수와 무관하다.
 *   (classifier-lanes.pg-test.mjs ⑦ · classifier-lane-stack.pg-test.mjs)
 *  @internal 테스트 노출(classifier-lane-stack.pg-test.mjs — 앱 역할에서 계획을 잰다).
 */
export async function inboxWhere(r: ClassifierRow, viewer?: string | null): Promise<{ where: string; params: unknown[] }> {
  const params: unknown[] = [];
  const where = scopeWhere(r, params);
  //  SQL 은 상위집합만 거르고 «맡은» 판정은 isClaimingLane 한 곳에서 한다 — 크론·커버리지와 판정이 갈리지 않게.
  const ahead = ((await q(itemsPool,
    `SELECT ${COLS} FROM org_classifier
      WHERE target <> 'low_confidence' AND (priority > $1 OR (priority = $1 AND id < $2))
      ORDER BY priority DESC, id`, [r.priority, r.id])) as ClassifierRow[]).filter(isClaimingLane);
  const aheadScopes = ahead.map((a) => scopeWhere(a, params));
  params.push(r.id);
  const seenP = `$${params.length}`;
  const visible = viewer === undefined ? "TRUE" : await knowledgeVisWhere(viewer, params);
  return {
    where: `${where} AND ${visible}
       ${aheadScopes.length ? `AND NOT COALESCE((${aheadScopes.join(") OR (")}), false)` : ""}
       AND NOT EXISTS (SELECT 1 FROM org_classifier_seen s WHERE s.classifier_id=${seenP} AND s.knowledge_name=k.name)`,
    params,
  };
}

/** 이 레인이 지금 맡은 지식 표본(배치·미리보기) — 최근 갱신순, 상한 500. */
export async function classifierInbox(
  r: ClassifierRow, limit?: number, viewer?: string | null,
): Promise<Array<{ name: string; title: string | null; type: string | null; provenance: string }>> {
  const { where, params } = await inboxWhere(r, viewer);
  params.push(Math.min(Math.max(1, limit ?? r.batch_size), 500));
  const rows = await q(itemsPool, `
    SELECT k.name, k.title, k.type, k.provenance
      FROM knowledge k
     WHERE ${where}
     ORDER BY k.updated_at DESC
     LIMIT $${params.length}`, params);
  return rows.map((x) => ({
    name: x.name as string, title: (x.title ?? null) as string | null,
    type: (x.type ?? null) as string | null, provenance: x.provenance as string,
  }));
}

/** 이 레인이 지금 맡은 지식 **수** — 인박스와 같은 조건을 상한 없이 센다(#4194 — 종전엔 표본 500 을 세어 500 에서 멈췄다). */
export async function classifierBacklog(r: ClassifierRow, viewer?: string | null): Promise<number> {
  const { where, params } = await inboxWhere(r, viewer);
  const rows = await q(itemsPool, `SELECT count(*)::int AS n FROM knowledge k WHERE ${where}`, params);
  return Number((rows[0] as { n: number } | undefined)?.n ?? 0);
}

// 미리보기에서는 전사 집계 대신 표본과 같은 공개 범위에서 이 업무 하나만 센다.
export async function classifierPreviewCounts(r: ClassifierRow, viewer: string | null) {
  if (!isClaimingLane(r)) return undefined;
  const params: unknown[] = [r.id];
  const visible = await knowledgeVisWhere(viewer, params);
  const rows = await q(itemsPool, `
    SELECT count(*)::int AS n FROM org_classifier_seen s
    JOIN knowledge k ON k.name = s.knowledge_name
    WHERE s.classifier_id=$1 AND ${visible}`, params);
  return { backlog: await classifierBacklog(r, viewer), reviewed: Number(rows[0]?.n ?? 0) };
}

/**
 * 어느 맡은 레인(isClaimingLane)의 **스코프**에도 안 드는 미분류 지식을 세는 쿼리 — 맡은 레인이 없으면 null(= 0: 기본 기준 하나가 전부 받는다).
 *  ⚠ 인박스(‘봤다’ 제외·상한)로 세면 안 된다 — 레인이 이미 보고 넘긴 지식까지 사각지대로 세어 «영영 못 받는다» 고 거짓 경보를 낸다(#4194 적대검증).
 *  @internal 테스트 노출(classifier-scope.test.ts [U1]~[U3] — 순수 조립 · classifier-lanes.pg-test.mjs — 실DB 수).
 */
export function uncoveredQuery(active: ClassifierRow[]): { sql: string; params: unknown[] } | null {
  if (!active.length) return null;
  const params: unknown[] = [];
  //  레인들의 스코프를 부정 하나로 묶는다 — 레인마다 NOT (스코프) 면 칸이 빈 지식이 NOT NULL = NULL 로 사각지대에서도 빠지고
  //   추정이 레인 수만큼 무너진다(inboxWhere 머리말과 같은 이유).
  const scopes = active.map((c) => scopeWhere(c, params));
  return {
    sql: `SELECT count(*)::int AS n FROM knowledge k WHERE k.lifecycle='active'
       AND NOT EXISTS (SELECT 1 FROM knowledge_category kc WHERE kc.name=k.name)
       AND NOT COALESCE((${scopes.join(") OR (")}), false)`,
    params,
  };
}

/**
 * 커버리지 — 레인별 잔량(아직 안 본 몫) · '봤다' 수 + 어느 맡은 레인에도 안 걸리는 사각지대. 화면 최상단(#1289 UX 계승).
 *  classifiers[] 는 **맡은 레인만**(isClaimingLane) — 사람이 끈 레인·폐지 모드 레인은 아무것도 맡지 않는다.
 *  자동 정지 레인의 몫은 사각지대가 아니다 — 계정을 다시 연결해 켜면 그 레인이 처리한다(classify.ts 폴백 판정과 같은 집합).
 */
export async function classifierCoverage(): Promise<{
  total_unclassified: number; uncovered: number;
  classifiers: Array<{ id: number; key: string; backlog: number; reviewed: number }>;
}> {
  const all = await listClassifiers();
  const on = all.filter(isClaimingLane);
  const totalRow = await q(itemsPool,
    `SELECT count(*)::int AS n FROM knowledge k WHERE k.lifecycle='active'
       AND NOT EXISTS (SELECT 1 FROM knowledge_category kc WHERE kc.name=k.name)`);
  const total = Number((totalRow[0] as { n: number } | undefined)?.n ?? 0);

  const per: Array<{ id: number; key: string; backlog: number; reviewed: number }> = [];
  for (const c of on) {
    const rv = await q(itemsPool, `SELECT count(*)::int AS n FROM org_classifier_seen WHERE classifier_id=$1`, [c.id]);
    per.push({ id: c.id, key: c.key, backlog: await classifierBacklog(c), reviewed: Number((rv[0] as { n: number } | undefined)?.n ?? 0) });
  }
  //  사각지대 — 맡은 레인이 없으면 0(크론이 기본 기준 하나로 전부 본다 — classify.ts 레거시 경로). 있으면 스코프로 센다.
  const uq = uncoveredQuery(on);
  const uncovered = uq ? Number(((await q(itemsPool, uq.sql, uq.params))[0] as { n: number } | undefined)?.n ?? 0) : 0;
  return { total_unclassified: total, uncovered, classifiers: per };
}

/** 배치를 낸 시점에 '봤다'를 기록 — LLM 자기보고에 의존하지 않는다(#1289 교훈). */
export async function markClassifierSeen(classifierId: number, names: string[], taskId?: number | null): Promise<void> {
  if (!names.length) return;
  await itemsPool.query(
    `INSERT INTO org_classifier_seen(classifier_id, knowledge_name, task_id)
       SELECT $1, unnest($2::text[]), $3
     ON CONFLICT (classifier_id, knowledge_name) DO NOTHING`, [classifierId, names, taskId ?? null]);
}

export interface ClassifierUpsertInput {
  id?: number; key?: string; label?: string | null; enabled?: boolean; priority?: number;
  target?: string; confidence_below?: number | null;
  match_types?: string[] | string | null;
  match_provenance?: string | null; match_systems?: string[] | string | null;
  exclude_names?: string[] | string | null;
  min_chars?: number; lookback_days?: number | null;
  criteria_md?: string | null; candidate_categories?: string[] | string | null; confirm_threshold?: number;
  batch_size?: number; mode?: string; session_ref?: string | null;
  harness?: string | null; model?: string | null; effort?: string | null; requester?: string | null; note?: string | null;
  /** 기준을 바꿔 다시 보고 싶을 때 — '봤다' 기록을 비운다. */
  reset_seen?: boolean;
}

/** 줄바꿈·쉼표 구분 텍스트 또는 배열 → 배열. 화면이 textarea 로 주므로 둘 다 받는다. */
function toList(v: unknown): string[] | null {
  if (v == null || v === "") return null;
  const arr = Array.isArray(v) ? v.map(String) : String(v).split(/[\n,]/);
  const out = arr.map((s) => s.trim()).filter(Boolean);
  return out.length ? out : null;
}

export async function upsertClassifier(input: ClassifierUpsertInput, actor?: string, source?: string): Promise<ClassifierRow> {
  const cur = input.id ? await getClassifier(input.id) : (input.key ? await getClassifier(input.key) : null);
  if (input.id && !cur) throw new Error(`카테고리 붙이기 업무를 찾을 수 없습니다: id=${input.id}`);
  const key = String(input.key ?? cur?.key ?? "").trim().toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64);
  if (!key) throw new Error("카테고리 붙이기 업무 식별자(key)가 필요합니다");

  const pick = <T>(v: T | undefined, prev: T): T => (v === undefined ? prev : v);
  const row = {
    key,
    label: pick(input.label, cur?.label ?? null),
    enabled: pick(input.enabled, cur?.enabled ?? false),
    priority: Number(pick(input.priority, cur?.priority ?? 0)) || 0,
    target: pick(input.target, cur?.target ?? "unmapped"),
    confidence_below: input.confidence_below === undefined ? (cur?.confidence_below ?? null) : input.confidence_below,
    match_types: input.match_types === undefined ? (cur?.match_types ?? null) : toList(input.match_types),
    match_provenance: input.match_provenance === undefined ? (cur?.match_provenance ?? null) : (input.match_provenance || null),
    match_systems: input.match_systems === undefined ? (cur?.match_systems ?? null) : toList(input.match_systems),
    exclude_names: input.exclude_names === undefined ? (cur?.exclude_names ?? null) : toList(input.exclude_names),
    min_chars: Number(pick(input.min_chars, cur?.min_chars ?? 0)) || 0,
    lookback_days: input.lookback_days === undefined ? (cur?.lookback_days ?? null) : input.lookback_days,
    criteria_md: input.criteria_md === undefined ? (cur?.criteria_md ?? null) : input.criteria_md,
    candidate_categories: input.candidate_categories === undefined ? (cur?.candidate_categories ?? null) : toList(input.candidate_categories),
    confirm_threshold: Math.min(1, Math.max(0, Number(pick(input.confirm_threshold, cur?.confirm_threshold ?? 0.8)))),
    batch_size: Math.min(500, Math.max(1, Number(pick(input.batch_size, cur?.batch_size ?? 50)) || 50)),
    mode: pick(input.mode, cur?.mode ?? "headless"),
    session_ref: input.session_ref === undefined ? (cur?.session_ref ?? null) : input.session_ref,
    harness: input.harness === undefined ? (cur?.harness ?? null) : input.harness,
    model: input.model === undefined ? (cur?.model ?? null) : input.model,
    effort: input.effort === undefined ? (cur?.effort ?? null) : input.effort,
    requester: input.requester === undefined ? (cur?.requester ?? null) : input.requester,
    note: input.note === undefined ? (cur?.note ?? null) : input.note,
  };

  const vals = [row.key, row.label, row.enabled, row.priority, row.target, row.confidence_below,
    row.match_types, row.match_provenance, row.match_systems, row.exclude_names,
    row.min_chars, row.lookback_days, row.criteria_md, row.candidate_categories, row.confirm_threshold,
    row.batch_size, row.mode, row.session_ref, row.model, row.effort, row.requester, row.note, actor ?? null,
    row.harness];

  let id: number;
  if (cur) {
    await itemsPool.query(
      `UPDATE org_classifier SET key=$1, label=$2, enabled=$3, priority=$4, target=$5, confidence_below=$6,
              match_types=$7, match_provenance=$8, match_systems=$9, exclude_names=$10,
              min_chars=$11, lookback_days=$12, criteria_md=$13, candidate_categories=$14, confirm_threshold=$15,
              batch_size=$16, mode=$17, session_ref=$18, model=$19, effort=$20, requester=$21, note=$22,
              harness=$24,
              --  스위치(enabled)를 **바꿔** 저장했을 때만 자동 정지 표식을 지운다. 관리탭 폼은 바꾸지 않은 스위치 값도
              --   늘 보내므로 «명시» 로 판정하면 폼 저장 한 번에 자동 정지 레인이 «사람이 끈 레인» 이 되어 그 몫이 샌다
              --   (org/distill/lanes.isClaimingLane · 증류기 upsertDistiller 와 같은 규칙).
              last_summary=(CASE WHEN $26::boolean AND jsonb_typeof(last_summary)='object' THEN last_summary - 'auto_disabled' ELSE last_summary END),
              version=version+1, updated_at=now(), updated_by=$23
         WHERE id=$25`, [...vals, cur.id, input.enabled !== undefined && Boolean(input.enabled) !== Boolean(cur.enabled)]);
    id = cur.id;
  } else {
    const ins = await itemsPool.query(
      `INSERT INTO org_classifier(key, label, enabled, priority, target, confidence_below,
         match_types, match_provenance, match_systems, exclude_names,
         min_chars, lookback_days, criteria_md, candidate_categories, confirm_threshold,
         batch_size, mode, session_ref, model, effort, requester, note, created_by, updated_by, harness)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$23,$24)
       RETURNING id`, vals);
    id = Number((ins.rows[0] as { id: string | number }).id);
  }

  // 기준을 바꿨으면 '봤다'를 비운다 — 안 그러면 새 기준으로 다시 볼 기회가 영영 없다.
  if (input.reset_seen) await itemsPool.query(`DELETE FROM org_classifier_seen WHERE classifier_id=$1`, [id]);

  await audit("org_classifier", String(id), cur ? "update" : "insert",
    cur ? { key: cur.key, enabled: cur.enabled, priority: cur.priority, target: cur.target } : null,
    { key: row.key, enabled: row.enabled, priority: row.priority, target: row.target }, actor, source);

  bumpCoverageVersion();
  await takeOn("org_classifier", id, input);
  return (await getClassifier(id))!;
}

export async function removeClassifier(id: number, actor?: string, source?: string): Promise<void> {
  const cur = await getClassifier(id);
  if (!cur) return;
  // seen 은 FK CASCADE 로 함께 사라진다. 이미 만들어진 분류 제안은 남는다(지식의 자산이지 분류기의 것이 아니다).
  await itemsPool.query(`DELETE FROM org_classifier WHERE id=$1`, [id]);
  bumpCoverageVersion();
  await audit("org_classifier", String(id), "delete", { key: cur.key, enabled: cur.enabled }, null, actor, source);
}

/** 실행 결과 기록 — 크론 액션이 배치를 접수한 뒤 부른다(증류기 recordDistillerRun 과 동형). */
export async function recordClassifierRun(id: number, status: string, summary: unknown): Promise<void> {
  await itemsPool.query(
    //  자동 정지 표식은 보존한다 — 틱이 배치를 낸 직후 같은 계정의 형제 레인이 401 로 이 레인을 자동 정지시키면,
    //   뒤이은 이 기록이 표식을 덮어 «사람이 끈 레인» 으로 바뀌고 그 몫이 샌다(node/auth-failure-response.stopLanes).
    `UPDATE org_classifier SET last_run_at=now(), last_status=$2,
            last_summary=(CASE WHEN jsonb_typeof(last_summary)='object' AND last_summary ? 'auto_disabled'
                               THEN $3::jsonb || jsonb_build_object('auto_disabled', last_summary->'auto_disabled', 'auto_disabled_reason', last_summary->'auto_disabled_reason')
                               ELSE $3::jsonb END)
      WHERE id=$1`,
    [id, status, JSON.stringify(summary ?? {})]).catch(() => undefined);
}
