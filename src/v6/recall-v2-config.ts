// 자동 소환 v2(#6183) 워크스페이스 설정 — 켜는 시점을 워크스페이스가 정한다(머지된 코드는 매니지드 · 구축형 다음 배포에 함께 실려 나가므로).
//  값은 org_runtime_config.recall_v2 한 칸(JSONB)이다. 그 표의 긴 읽기 · 쓰기 문장(org/store/runtime-config)에 끼우지 않고 여기서 따로 읽고 쓴다 —
//   새 판이 떴는데 칸이 아직 없는 DB 에서 다른 설정의 읽기가 «없는 칸» 으로 깨지지 않게(그때 이 설정은 꺼짐으로 읽힌다 · vault/enabled.ts 와 같은 까닭).
//
//  기본값 — 매니지드는 mode=on · reader=decision(2026-12-14 상민 — 키가 없으면 «우리 키» · 나중 전달 훅도 시딩 때 켠다),
//   셀프호스트 · 구축형은 mode=off · reader=auto(외부 LLM 을 못 쓰는 고객 · 우리 키 없음). 관리자가 저장한 칸이 언제나 이긴다.
//  mode
//   · off    — 지금 소환 그대로(셀프호스트 기본).
//   · shadow — 지금 소환을 그대로 넣고, v2 는 뒤에서 돌려 기록(knowledge_recall_log)만 남긴다. 넣는 것은 바뀌지 않는다.
//   · on     — v2 가 고른 것을 넣는다. 읽는 모델이 훅 시간(4초) 안에 못 끝나므로 첫 도구 호출 때 넣는다(실험 E6 — 정답 512건 중 480건이 도구 1번 이상 뒤에 열렸다).
//              나중 전달을 못 받는 하네스(훅이 defer 를 안 보낸 요청)는 shadow 처럼 지금 소환을 넣는다.
//  reader — 읽는 모델(후보 15건을 읽고 고르는 작은 LLM)을 무엇으로 부르나. 둘 다 게이트웨이가 직접 부른다(컨테이너 없음).
//   · auto         — 워크스페이스 API 키가 있으면 그것, 없으면 그 구성원 본인의 Claude 구독(본인이 등록한 헤드리스 토큰).
//   · api_key      — 워크스페이스 API 키만.
//   · subscription — 그 구성원 본인의 구독만. ⚠ 남의 구독으로 다른 사람의 요청을 읽지 않는다(#4423 — Pro·Max 금지 · 앱 AI 구독 선 결정과 같다).
//   · none         — 읽는 모델 없이 첫 단계 상위 2건(실험에서 지금 소환과 같은 주입량).
//   · decision     — 결정모델 둘(Microsoft Decision-1.1 · OpenAI luna 결정 API)을 워크스페이스 OpenRouter 키(openrouter_api_key)로 동시에(2026-12-14 상민).
//                    0.7초 안팎이라 on 에서는 요청 안에서 기다려 고른 것을 곧바로 넣는다(늦거나 실패하면 두 단계 전달 · 대체 읽는 모델).
//                    키가 없으면 auto 와 같은 차례로 간다. 규칙은 recall-v2-decision.ts.
//  immediate_gap — on 의 요청 즉시 넣기 문턱(후보 벡터 점수 중앙값보다 이만큼 튀어야 즉시 넣는다 · 0~0.2 · 기본 0.025 · recall-v2-logic IMMEDIATE_GAP).
import { dataStores } from "../db/data-stores.js";
import { itemsPool } from "../db/client.js";
import { TENANT_DEFAULT_EXPR } from "../db/tenant-column.js";
import { audit } from "../org/store/audit.js";
import { managedMode } from "../org/tenancy/state.js";
import { tenantTtlCache } from "../org/tenant-ttl-cache.js";
import { IMMEDIATE_GAP, IMMEDIATE_GAP_MAX } from "./recall-v2-logic.js";

export const RECALL_V2_MODES = ["off", "shadow", "on"] as const;
export const RECALL_V2_READERS = ["auto", "api_key", "subscription", "none", "decision"] as const;
export type RecallV2Mode = (typeof RECALL_V2_MODES)[number];
export type RecallV2Reader = (typeof RECALL_V2_READERS)[number];
/**
 * compare_rate · judge_rate(#6183, 2026-12-14 상민 «세 방식 나란히 기록 · 품질 관리») — 요청 가운데 몇 몫을
 *  다른 읽는 방식으로도 돌려 기록할지(넣지 않는다) · 판정 모델(Sonnet)로 채점할지. 0~1. 규칙은 recall-v2.ts sideRuns.
 */
export interface RecallV2Config { mode: RecallV2Mode; reader: RecallV2Reader; immediate_gap: number; compare_rate: number; judge_rate: number }

/** 셀프호스트 · 구축형의 기본값 — 꺼짐(외부 LLM 을 못 쓰는 고객이 있고 «우리 키» 도 없다). 구성원이 아닌 요청(앱 토큰)도 이 값으로 본다. */
export const RECALL_V2_DEFAULT: Readonly<RecallV2Config> = Object.freeze({ mode: "off", reader: "auto", immediate_gap: IMMEDIATE_GAP, compare_rate: 0, judge_rate: 0 });
/**
 * 매니지드의 기본값 — 결정모델로 켜짐(2026-12-14 상민 «다른 워크스페이스도 기본을 v2 결정모델 방식으로»). 키는 워크스페이스 것이 없으면
 *  «우리 키»(recall-v2-platform-key), 나중 전달 훅 둘도 시딩 때 켠다(promoteDeliverHooks). 관리자가 저장한 칸은 그대로다.
 */
//  나란히 기록 10% · 판정 2% — 품질 · 시간 · 비용을 워크스페이스마다 재되, 우리 키로 내는 몫을 작게 둔다(우리 워크스페이스는 설정으로 올린다).
export const RECALL_V2_MANAGED_DEFAULT: Readonly<RecallV2Config> = Object.freeze({ mode: "on", reader: "decision", immediate_gap: IMMEDIATE_GAP, compare_rate: 0.1, judge_rate: 0.02 });

/** 이 배포의 기본값 — 매니지드(테넌트 머리 비밀이 있는 중앙 게이트웨이)면 결정모델 on, 아니면 꺼짐. */
export function defaultRecallV2Config(env: NodeJS.ProcessEnv = process.env): Readonly<RecallV2Config> {
  return managedMode(env) ? RECALL_V2_MANAGED_DEFAULT : RECALL_V2_DEFAULT;
}

/** 받는 문턱인가 — 0 이상 상한 이하의 유한한 숫자(문자열 숫자는 받지 않는다 · 저장 쪽이 숫자로 넣는다). */
export const validImmediateGap = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= IMMEDIATE_GAP_MAX;
/** 받는 비율인가 — 0 이상 1 이하의 유한한 숫자(문자열 숫자는 받지 않는다). */
export const validRate = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1;
const sameConfig = (a: RecallV2Config, b: RecallV2Config) => a.mode === b.mode && a.reader === b.reader && a.immediate_gap === b.immediate_gap
  && a.compare_rate === b.compare_rate && a.judge_rate === b.judge_rate;

/** 저장된 값 → 설정. 모르는 값 · 빈 칸은 기본값(base — 이 배포의 기본값)이다(읽기가 설정 때문에 깨지지 않게). */
export function parseRecallV2Config(v: unknown, base: Readonly<RecallV2Config> = defaultRecallV2Config()): RecallV2Config {
  const o = v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
  const mode = (RECALL_V2_MODES as readonly string[]).includes(String(o.mode)) ? o.mode as RecallV2Mode : base.mode;
  const reader = (RECALL_V2_READERS as readonly string[]).includes(String(o.reader)) ? o.reader as RecallV2Reader : base.reader;
  const immediate_gap = validImmediateGap(o.immediate_gap) ? o.immediate_gap : base.immediate_gap;
  const compare_rate = validRate(o.compare_rate) ? o.compare_rate : base.compare_rate;
  const judge_rate = validRate(o.judge_rate) ? o.judge_rate : base.judge_rate;
  return { mode, reader, immediate_gap, compare_rate, judge_rate };
}

/** Postgres: 없는 칸(42703) · 없는 표(42P01) — 이 기능이 올라오기 전의 DB. */
const NOT_INSTALLED: ReadonlySet<string> = new Set(["42703", "42P01"]);

/** 저장값 + 이 배포의 기본값(env — 시험이 매니지드를 흉내 낼 때 준다). */
async function loadRecallV2Config(env: NodeJS.ProcessEnv = process.env): Promise<RecallV2Config> {
  try {
    const r = await itemsPool.query(`SELECT recall_v2 FROM org_runtime_config WHERE id = 1 AND tenant_id = ${TENANT_DEFAULT_EXPR}`);
    return parseRecallV2Config((r.rows[0] as { recall_v2?: unknown } | undefined)?.recall_v2, defaultRecallV2Config(env));
  } catch (e) {
    if (NOT_INSTALLED.has(String((e as { code?: string })?.code))) return { ...defaultRecallV2Config(env) };
    throw e;
  }
}

//  소환은 사람 프롬프트마다 부른다 — 워크스페이스마다 30초 기억한다(바꾼 프로세스는 곧바로, 다른 프로세스는 30초 안에 따른다).
//   테넌트 열쇠 기억이라 한 워크스페이스의 값이 다른 워크스페이스로 새지 않는다(tenant-ttl-cache 머리말).
const cache = tenantTtlCache<RecallV2Config>(30_000, () => ({ ...RECALL_V2_DEFAULT }));

/** 지금 설정 — 읽지 못하면 마지막 값, 그것도 없으면 꺼짐이다(소환을 막지 않는다). */
export function recallV2Config(): Promise<RecallV2Config> {
  return cache.get(loadRecallV2Config);
}

/** 시험 · 저장 직후 — 기억을 비운다(설정 · 전달 훅 상태 둘 다). */
export function resetRecallV2Config(): void { cache.invalidateAll(); hookCache.invalidateAll(); }

/** 첫 도구 호출 때 넣는 시드 훅 — on 인 워크스페이스에서만 켠다(나머지 워크스페이스의 도구 호출마다 훅이 하나 더 돌지 않게). */
export const DELIVER_HOOK_ID = "knowledge-recall-deliver";

//  전달 훅의 지금 상태 — 워크스페이스마다 30초 기억(소환 요청마다 읽는다). 못 읽으면 «꺼짐» 이다.
const hookCache = tenantTtlCache<{ enabled: boolean; targets: string[] | null } | null>(30_000, () => null);

/**
 * 이 구성원에게 나중 전달 훅이 도나. on 인데 훅이 꺼져 있으면(켜기 실패 · 관리자가 훅 화면에서 끔 · 대상 구성원에서 빠짐)
 *  pending 으로 답하면 아무도 결과를 가져가지 않아 그 사람의 소환이 통째로 사라진다 — 부르는 쪽은 그때 지금 소환으로 간다.
 */
export async function deliverHookOn(member: string): Promise<boolean> {
  const row = await hookCache.get(async () => {
    const { getOrgHook } = await import("../org/store/hooks.js");
    const h = await getOrgHook(DELIVER_HOOK_ID);
    if (!h) return null;
    const t = (h as { target_members?: unknown }).target_members;
    return { enabled: h.enabled === true, targets: Array.isArray(t) && t.length ? t.map(String) : null };
  });
  return !!row && row.enabled && (!row.targets || row.targets.includes(member));
}

/** 턴 끝에 넣는 시드 훅(Stop) — 도구 없이 끝나는 턴(실측 17%)과 마지막 도구 뒤에 결과가 나온 턴에 고른 것을 넣는다. on 일 때만 켠다. */
export const STOP_HOOK_ID = "knowledge-recall-stop";
/** on 에 묶인 시드 훅 둘 — 함께 켜고 함께 끈다. */
export const DELIVER_HOOK_IDS: readonly string[] = Object.freeze([DELIVER_HOOK_ID, STOP_HOOK_ID]);

async function syncOneHook(id: string, on: boolean, actor?: string): Promise<"on" | "off" | "unchanged" | "failed"> {
  try {
    const { getOrgHook, upsertOrgHook } = await import("../org/store/hooks.js");
    const before = await getOrgHook(id);
    if (before ? before.enabled === on : !on) return "unchanged";
    if (before) { await upsertOrgHook({ id, enabled: on }, { actor, source: "recall-v2" }); return on ? "on" : "off"; }
    const { DEFAULT_HOOKS } = await import("../org/delivery/default-content.js");
    const s = DEFAULT_HOOKS.find((h) => h.id === id);
    if (!s) return "failed";
    await upsertOrgHook({
      id: s.id, label: s.label ?? undefined, harness: s.harness as never, event: s.event, matcher: s.matcher, source_code: s.source_code,
      timeout_sec: s.timeout_sec, note: s.note, summary: s.summary, enabled: true, sort: s.sort,
    }, { actor, source: "recall-v2" });
    return "on";
  } catch { return "failed"; }
}

/**
 * 시딩 때 — 매니지드에서 v2 가 실제로 on(저장값이든 기본값이든)이면 나중 전달 훅 둘을 켠다(2026-12-14 상민 «나중 전달 훅을 기본 시딩해서
 *  우리 워크스페이스랑 recall 동작을 똑같이»). 손 안 댄 행(updated_by='system')만 — 관리자가 한 번이라도 만진 행(끈 행)은 그대로다.
 *  셀프호스트는 켜지 않는다(org_recall_v2_set mode=on 때 syncDeliverHook 이 켠다). seed-content 가 시드 훅 행을 만든 뒤 부른다.
 *  켠 수를 돌려준다. 던지지 않는다(시딩을 막지 않는다).
 */
export async function promoteDeliverHooks(env: NodeJS.ProcessEnv = process.env): Promise<number> {
  if (!managedMode(env)) return 0;
  try {
    if ((await loadRecallV2Config(env)).mode !== "on") return 0;
    const { getOrgHook, upsertOrgHook } = await import("../org/store/hooks.js");
    let n = 0;
    for (const id of DELIVER_HOOK_IDS) {
      const h = await getOrgHook(id);
      if (!h || h.enabled || h.updated_by !== "system") continue;
      await upsertOrgHook({ id, enabled: true }, { actor: "system", source: "migration" });
      n++;
    }
    if (n) hookCache.invalidateAll();
    return n;
  } catch { return 0; }
}

/**
 * 나중 전달 훅 둘(도구 결과 뒤 · 턴 끝)을 켜거나 끈다. 이 워크스페이스에 아직 시드되지 않았으면(새 판이 막 떴다) 코드의 시드 정의로 행을 만든다.
 *  시딩은 그 뒤에도 조직이 정한 enabled 를 그대로 둔다(seed-hook-lock). 실패는 던지지 않고 말한다 — 설정은 이미 바뀌었다.
 *  결과는 둘을 합친 말이다: 하나라도 실패면 failed, 둘 다 그대로면 unchanged.
 */
export async function syncDeliverHook(on: boolean, actor?: string): Promise<"on" | "off" | "unchanged" | "failed"> {
  hookCache.invalidateAll();
  const rs = [];
  for (const id of DELIVER_HOOK_IDS) rs.push(await syncOneHook(id, on, actor));
  if (rs.includes("failed")) return "failed";
  return rs.every((r) => r === "unchanged") ? "unchanged" : on ? "on" : "off";
}

/**
 * 설정을 바꾼다. 준 칸만 바뀐다. 설정 행이 아직 없는 워크스페이스면 행을 만든다. 값이 바뀌었을 때만 감사 기록에 남긴다.
 *  on 이 되면 나중 전달 훅을 켜고, on 에서 벗어나면 끈다.
 *  누가 바꿀 수 있는가(관리자 · 앱 자격은 안 됨)는 부르는 쪽(capabilities/recall.ts org_recall_v2_set)이 본다.
 */
export async function setRecallV2Config(
  patch: Partial<RecallV2Config>, actor?: string, source?: string, meta?: { tokenHashPrefix?: string | null; ip?: string | null },
): Promise<{ config: RecallV2Config; changed: boolean; deliver_hook: "on" | "off" | "unchanged" | "failed" }> {
  const before = await loadRecallV2Config();
  const given = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
  let next = parseRecallV2Config({ ...before, ...given });
  let changed = !sameConfig(next, before);
  if (changed) {
    //  준 칸만 DB 에서 합친다 — 두 관리자가 다른 칸을 동시에 바꿔도 한쪽이 지워지지 않는다.
    const r = await dataStores.agents(itemsPool).query(
      `INSERT INTO org_runtime_config(id, recall_v2) VALUES(1, $1::jsonb)
       ON CONFLICT (tenant_id, id) DO UPDATE SET recall_v2 = COALESCE(org_runtime_config.recall_v2, '{}'::jsonb) || EXCLUDED.recall_v2
       RETURNING recall_v2`, [JSON.stringify(given)]);
    next = parseRecallV2Config((r.rows[0] as { recall_v2?: unknown } | undefined)?.recall_v2);
    changed = !sameConfig(next, before);
    if (changed) await audit("org_runtime_config", "1", "update", { recall_v2: before }, { recall_v2: next }, actor, source, meta);
  }
  cache.invalidateAll();
  const deliver_hook = next.mode === "on" || before.mode === "on" ? await syncDeliverHook(next.mode === "on", actor) : "unchanged";
  return { config: next, changed, deliver_hook };
}
