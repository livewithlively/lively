// 증류기의 레인 두 종류(#4194) — 자료 레인 · 카테고리 붙이기 레인. 이 파일은 **순수 판정**만 한다(DB 무의존).
//
//  증류기는 «지식을 완성시킨다»(완성 = 본문·유형·카테고리가 다 있는 상태 — upsertKnowledge 가 새 지식에 강제하는
//  바로 그 불변식). 두 레인이 그 일을 입력별로 나눠 맡는다:
//   · source    — 자료(source)를 읽어 지식을 새로 쓴다. 저장소 org_distiller.
//   · knowledge — 카테고리 행이 0건인 지식(노션 같은 지식 직행 미러·시드·카테고리 삭제·휴지통 복원·검토 반려로 생긴다)에
//                 카테고리를 제안한다. 본문은 건드리지 않는다. 저장소 org_classifier(옛 이름 «분류기» — 롤백·컨트롤플레인
//                 호환 때문에 테이블·크론 액션 이름은 그대로 둔다. 까닭은 org/schema/connectors-ingest.ts 의 그 테이블 주석).
//
//  ⚠ 두 레인은 **id·key 공간이 다르다** — 매니지드 테넌트는 자료 레인 "default" 와 카테고리 붙이기 레인 "default" 를 둘 다
//   가진다(컨트롤플레인 프로비저너가 둘 다 심는다). 그래서 쓰기 op 도 둘로 갈랐다(자료 레인 org_distiller_* ·
//   카테고리 붙이기 레인 org_distiller_category_*). 한 op 에 갈래 파라미터를 얹으면 그 파라미터를 모르는 옛 코어가
//   요청을 자료 레인에 적용한다(delivery/classifiers.ts 머리말 — #4194 적대검증).
//  ⚠ 종류에 안 맞는 필드는 **거부한다**(조용히 무시하지 않는다) — 무시하면 호출자는 «저장됐다» 를 보고, 실제로는
//   아무 일도 안 일어난 설정을 믿게 된다(카테고리 붙이기 레인에 include_channels 를 넣고 채널이 좁혀졌다고 믿는 식).

export type LaneInput = "source" | "knowledge";

/** 자료 레인에만 뜻이 있는 필드 — 자료의 종류·채널·작성자·사전필터와, 새로 쓰는 지식의 형식. */
export const SOURCE_ONLY_FIELDS: readonly string[] = [
  "match_kinds", "match_system", "include_channels", "exclude_channels", "include_authors", "exclude_authors",
  "exclude_bots", "format_md", "target_category", "default_type", "name_prefix", "thread_aware",
  "prefilter_level", "prefilter_rules", "prompt_sections", "batch_max_msgs",
];

/** 카테고리 붙이기 레인에만 뜻이 있는 필드 — 지식의 유형·출처·이름과, 제안의 후보·확정 문턱. */
export const KNOWLEDGE_ONLY_FIELDS: readonly string[] = [
  "target", "confidence_below", "match_types", "match_provenance", "match_systems", "exclude_names",
  "candidate_categories", "confirm_threshold",
];

/**
 * 이 카테고리 붙이기 레인이 **실제로 일하는가** — 켜져 있고, 폐지된 재분류 모드(target=low_confidence)가 아니다.
 *  크론의 접수 대상·커버리지·파이프라인의 «켜진 수» 가 **이 한 판정**을 쓴다(#4194 적대검증). 폐지 레인을 «켜짐» 으로 세면
 *  그 레인만 켜진 조직에서 기본 기준 폴백(레인이 하나도 없을 때 도는 전역 경로)이 영영 안 돈다 — 인박스가 빈 레인이
 *  자리만 차지하고 미분류 지식은 아무도 안 본다.
 */
export function isActiveLane(l: { enabled: boolean; target?: string | null }): boolean {
  return l.enabled === true && l.target !== "low_confidence";
}

/** 자동 정지 표식 키 — 자격 실패 대응(node/auth-failure-response.stopLanes)이 last_summary 에 남기고, 사람이 레인 스위치를 바꿔 저장하면 지운다. 레인 종류(증류·분류·관리) 공용. */
export const AUTO_DISABLED_MARK = "auto_disabled";

/**
 * 실행 계정의 자격 실패로 **자동으로** 꺼진 레인인가.
 *  이런 레인은 위탁을 내지 않지만 자기 몫은 계속 «맡는다» — 안 그러면 그 몫이 다른 레인·전역 폴백으로 넘어가
 *  잡 계정과 기본 기준으로 처리되고, 사람이 다시 켜도 되돌릴 수 없다(종전 크론 정지에선 아무것도 안 돌았다).
 *  표식은 정확히 JSON true 만 인정한다 — 사람이 끈 레인이 몫을 붙잡으면 그 몫이 영영 처리되지 않는다.
 */
export function isAutoDisabledLane(l: { enabled: boolean; last_summary?: unknown }): boolean {
  if (l.enabled) return false;
  const s = l.last_summary;
  return !!s && typeof s === "object" && (s as Record<string, unknown>)[AUTO_DISABLED_MARK] === true;
}

/**
 * 이 카테고리 붙이기 레인이 자기 몫을 **맡는가** — 일하는 레인(isActiveLane) 또는 자동 정지 레인.
 *  배타 배정(앞선 레인)·사각지대·레거시 전역 폴백 판정이 이 기준을 쓴다. 위탁을 내는 건 isActiveLane 뿐이다.
 *  폐지된 재분류 모드는 자동 정지여도 맡지 않는다 — 인박스가 원래 비어 있어 폴백만 막는다.
 */
export function isClaimingLane(l: { enabled: boolean; target?: string | null; last_summary?: unknown }): boolean {
  return l.target !== "low_confidence" && (l.enabled === true || isAutoDisabledLane(l));
}

/**
 * 레인별 헤드리스 배치의 중첩 방지 표식 — 레인마다 따로(`cron:<잡>#<레인 key>`).
 *  하나로 두면(종전 `cron:<잡>`) 앞 레인의 배치가 도는 동안 뒤 레인은 전부 «이전 실행 아직 진행 중» 으로 건너뛰어
 *  레인들이 병렬이 아니라 한 줄로 선다 — 자료 레인(distill.ts)·관리기(manage.ts)가 이미 이 모양이다.
 */
export function laneMarker(jobId: string, key: string): string {
  return "cron:" + jobId + "#" + key;
}

/**
 * 이 레인 종류에 안 맞는 필드가 **값과 함께** 왔는지 — 왔으면 그 이름들을 담아 던진다.
 *  undefined 는 «안 보냄»이라 통과시킨다(부분 저장). null·빈 배열도 «비움» 이라 통과 — 값을 **주려는** 시도만 막는다.
 *  ⚠ 자료 레인 화면은 저장할 때 자기 필드 전부를 되보낸다(settable) — 그 목록에 이 파일의 KNOWLEDGE_ONLY 가 섞이면
 *   여기서 막혀 저장 자체가 안 된다. 그게 의도다(어느 쪽 필드인지 코드가 한 번은 정해야 한다).
 */
export function assertLaneFields(input: Record<string, unknown>, kind: LaneInput): void {
  const foreign = kind === "source" ? KNOWLEDGE_ONLY_FIELDS : SOURCE_ONLY_FIELDS;
  const given = foreign.filter((f) => carriesValue(input[f]));
  //  target 은 카테고리 붙이기 레인 필드지만 'unmapped'(기본값) 만 뜻이 있다 — 재분류 모드(low_confidence·both)는
  //   폐지했다(org/store/classifiers.ts scopeWhere). 새로 그 값을 **설정**하려는 시도는 이유와 함께 거부한다.
  if (kind === "knowledge" && carriesValue(input.target) && String(input.target) !== "unmapped") {
    throw new Error(`target='${String(input.target)}' 는 폐지됐습니다 — 카테고리 붙이기 레인은 미분류 지식(카테고리가 없는 지식)만 맡습니다. ` +
      "이미 붙은 카테고리를 고치는 일은 이 레인이 하지 않습니다 — 점검(분류 어긋남 보정)을 켜거나 사람이 옮기세요.");
  }
  //  confidence_below 는 그 폐지된 재분류 모드의 문턱이다 — 받아 주면 아무 효과 없는 설정을 «저장됐다» 로 믿게 된다.
  if (kind === "knowledge" && carriesValue(input.confidence_below)) {
    throw new Error("confidence_below 는 폐지된 재분류 모드의 설정입니다 — 이미 붙은 카테고리를 고치는 일은 이 레인이 하지 않습니다(점검의 분류 어긋남 보정 또는 사람).");
  }
  if (!given.length) return;
  const what = kind === "source" ? "자료 레인" : "카테고리 붙이기 레인";
  const other = kind === "source" ? "카테고리 붙이기 레인(input='knowledge')" : "자료 레인(input='source')";
  throw new Error(`${what}에는 없는 설정입니다: ${given.join(", ")} — ${other}의 설정이거나 오타입니다.`);
}

/** 값이 실려 있나 — 부분 저장(undefined)·비움(null·''·[]·{})은 «안 줌» 으로 본다. */
function carriesValue(v: unknown): boolean {
  if (v === undefined || v === null || v === "") return false;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === "object") return Object.keys(v as Record<string, unknown>).length > 0;
  return true;
}

export interface LaneError { distiller: string; error: string }

/**
 * 레인마다 배치를 준비한다 — 한 레인의 실패가 다른 레인을 세우지 않는다.
 *  실패를 밖으로 던지면 크론 브레이커가 잡 전체의 연속 실패로 세어 잡을 끄고, 멀쩡한 레인까지 멈춘다
 *  (실측: 레인 하나의 인박스 조회가 statement timeout 을 내자 전체 잡이 5회 연속 실패로 자동 정지돼 나머지 레인 8개가 2.5일 멈췄다).
 *  allFailed 는 준비를 시도한 레인이 하나 이상이고 **전부** 실패했을 때만 참이다 — 그때는 DB 장애 같은 공통 원인일 수 있어 잡 실패로 올린다.
 *  build 가 null 을 주면 그 레인은 낼 것이 없는 것이다(실패 아님). one=true 면 첫 배치에서 멈춘다.
 */
export async function collectLaneBatches<L, B>(
  lanes: readonly L[], keyOf: (l: L) => string, build: (l: L) => Promise<B | null>,
  opt: { one: boolean; onError?: (l: L, error: string) => Promise<void> },
): Promise<{ batches: B[]; laneErrors: LaneError[]; allFailed: boolean }> {
  const batches: B[] = [];
  const laneErrors: LaneError[] = [];
  let tried = 0;
  for (const l of lanes) {
    tried++;
    let b: B | null;
    try { b = await build(l); }
    catch (e) {
      const error = (e as Error)?.message ?? String(e);
      laneErrors.push({ distiller: keyOf(l), error });
      if (opt.onError) await opt.onError(l, error).catch(() => undefined);
      continue;
    }
    if (b == null) continue;
    batches.push(b);
    if (opt.one) break;
  }
  return { batches, laneErrors, allFailed: tried > 0 && laneErrors.length === tried };
}
