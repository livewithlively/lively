// 수집 단위 표(#4213 T10 #4742) — 저장·조회. 판정(담당·알림·분류·공개범위 계산·권한)은 unit-plan.ts(순수)가 하고,
//  여기는 DB 와 그 판정을 잇는다. 설계 정본: 지식 connect-collect-tobe-claude-connector-4213 §2.
//
//  ── 다른 과업이 부르는 함수(이름·인자 고정 — 태스크 #4742 «병렬 착수 경계») ──
//   T11 수집 실행: listAssignedUnits(member) → 맡은 단위·읽은 위치 · storeUnitItems(unit, items, {member}) → 원문 저장(같은 외부
//     좌표는 한 건 · 볼 수 있는 사람 합치기) · advanceUnitCursor(unit, {member}, {cursor}) → 읽은 위치 · recordUnitListing({…, verified:true})
//     → 서버가 연 목록 실행의 결과 · recordCollectOutcome(…) → 실행 결과로 담당 건강을 바꾸고 멈춘 단위의 볼 사람에게 «다시 로그인».
//   T6 커넥터 상태·로그인: markAssigneeHealthy(member, connector?) — 다시 연결된 것을 본 쪽이 부른다.
//   리브·화면(capabilities/collect-units.ts): listUnitsFor · updateUnit · splitUnit · recordUnitListing(본인 신고) · syncCollectorUnits.
//
//  ⚠ 원문 저장은 upsertSource 가 아니라 mirrorSourceV6 다 — upsertSource 는 id 가 없으면 그냥 INSERT 해 같은 외부 좌표가
//   두 행이 된다. 외부 좌표 합치기(source_external_uidx ON CONFLICT)의 정본은 mirrorSourceV6 다(태스크 #4742 댓글 #408).
//  ⚠ 볼 수 있는 사람은 단위의 공개범위가 정한다 — 나만(정한 사람 · 그 사람이 확인된 구성원일 때) · 볼 수 있는 사람만(**확인된**
//   구성원 — unit-plan 머리말 ★) · 모두(잠그지 않음). 어느 쪽이든 조직 정책 안으로만. 본인 신고는 후보로만 선다.
//  ⚠ 잠금 순서는 단위 → 자료다. 저장·대상 맞추기는 단위 행을 FOR SHARE 로, 공개범위 바꾸기·구성원 빠짐은 FOR UPDATE 로 잡아
//   «옛 공개범위로 계산한 대상이 새 공개범위 뒤에 커밋되는» 일을 막는다(리뷰 2026-10-16 B1).
import { dataStores } from "../../db/data-stores.js";
import type pg from "pg";
import { itemsPool } from "../../db/client.js";
import { logger } from "../../log.js";
import type { RawItem } from "../../items/store.js";
import { mirrorSourceV6 } from "../../v6/mirror/mirror-source.js";
import { pickRule, sourceVisRules, type ResolvedSourceVis, type SourceVisRule } from "../../v6/source-vis-policy.js";
import { axisOn } from "../../v6/visibility-axes.js";
import { auditOrgContent, type WriteCtx } from "../../v6/content-audit.js";
import { derivedEnforced, reconcileDerivedVisibility } from "../../v6/derived-visibility.js";
import { failReason } from "../store/run-fail-reason.js";
import { dueSinceMs, effectiveIntervalSec, isUnitDue, isUnitSoon } from "./schedule-plan.js";
import { currentTenant } from "../tenant-context.js";
import { HEADLESS_NOTICE_APP, HEADLESS_NOTICE_HREF } from "../credentials/headless-connect.js";
import { PLAN_FIX } from "../../ai-accounts/choose.js";
import { firstReadDaysOf } from "./collect-plan.js";   // T13 — 단위 meta.first_days(처음 기간)를 읽는 한 벌(collect-plan 은 이 파일을 import 하지 않는다)
import {
  ANY_CONNECTOR, COLLECT_ROUTES, MAIL_APPS, UNIT_STATES, UNIT_VISIBILITIES,
  assigneeProvider, canAdvanceCursor, canEditUnit, canonicalCoord, classifyCollectRun, collectorAuthFailed, computeAudience, connectorKey,
  defaultVisibilityForKind, healthIndex, healthKey, healthRowOf, isCollectorRoute, isWidening, listingClaimAllowed, noticeTargets, normalizeListing,
  parseHealthKey, planUnit, retryDelayMs, splitOverreach, unitAccess, visibilityChangeError,
  type AssigneeState, type AudienceUnit, type CollectRoute, type CollectRunExit, type CollectRunSummary,
  type HealthChange, type HealthIndex, type NoticeTarget, type PlanCollector, type PlanHealth, type PlanUnit, type UnitKind,
  type UnitPlan, type UnitState, type UnitVisibility,
} from "./unit-plan.js";
import { unitEmbeddingText } from "./unit-find-plan.js";   // #4744 설명 벡터의 글(순수) — 바뀌었을 때만 다시 임베딩
import { eligibleRoom, personalCandidates } from "./personal-scope.js";
import { collectProviderOf, isCollectProvider, type CollectProvider } from "./run-provider.js";   // #5999 건강 칸의 제공자 축(순수)
import { chatgptCollectEnabled } from "../store/member-ai-connectors.js";   // #5999 ChatGPT 길의 출시 스위치(담당 판정의 관문)
import { loadAiOffRows, lockAiCollectionAllowed } from "../store/connect-pref.js";
import { aiOffIndex, aiOffPairs, aiOffProvidersFor, type AiOffIndex } from "../connect-ai-off.js";

type Q = Pick<pg.PoolClient, "query">;

/** 단위가 주기를 아직 안 가졌을 때 «다시 읽을 때가 됐나» 의 기본 간격(T12 가 단위 글 빈도로 덮는다). */
export const DEFAULT_UNIT_INTERVAL_SEC = 3600;
/** 목록 한 번에 받는 단위 수 상한 — 넘는 목록은 «전부(complete)» 일 수 없다(잘린 꼬리를 «빠졌다» 로 읽으면 볼 수 있는 사람이 지워진다). */
export const LISTING_CAP = 5000;

//  앱 키 → claude.ai 커넥터 이름 표는 순수 모듈(connector-names.ts)에 있다 — 화면 역매핑과의 계약 시험이 DB 없이 불러오게(T13).
import { connectorOfApp } from "./connector-names.js";
export { connectorOfApp };

/** 앱 키 — source.external_system 과 같은 공간(slack·notion·gmail·gdrive·github …). */
export function normalizeAppKey(v: unknown): string {
  const s = String(v ?? "").trim().toLowerCase().replace(/[^a-z0-9_.-]/g, "").slice(0, 40);
  if (!s) throw new UnitError(400, "앱(app)이 비었습니다 — source 의 외부 시스템 키(slack·notion·gmail …)를 주세요");
  return s;
}

export class UnitError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

// ── 행 모양 ──────────────────────────────────────────────────────────────────

export interface UnitMember {
  member_id: string; priority: number; via: string; added_at: string; seen_at: string;
  verified: boolean; verified_at: string | null;
  /** 구성원 상태가 inactive(내보낸 사람)면 false — 후보 줄에서 뺀다(그 사람은 실행이 없으니 끊김으로도 안 잡힌다). */
  active: boolean;
  /** (#5999) AI 계정(Claude 커넥터) 후보인가 — false 면 토큰 수집기로 «볼 수 있다» 만 확인된 사람이다(자료는 열리고 AI 후보 줄엔 안 선다). */
  ai: boolean;
  /**
   * (#5999) 어느 제공자의 계정으로 이 단위를 봤나(collect_unit_member.seen_via) — 그 제공자로만 담당 후보다. ai 가 거짓인 줄의 값은
   *  믿지 않는다(AI 계정으로 본 적이 없는데 칸의 기본값 {claude} 가 들어 있다 — 그 줄은 ai 가 후보에서 뺀다).
   */
  seen_via: CollectProvider[];
}
/** (#5999) 이 단위를 읽을 수 있는 수집기(인증 하나) — collect_unit_reader 한 줄. */
export interface UnitReader {
  collector_id: number; priority: number; added_at: string;
  /** 그 수집기의 토큰으로 이 단위를 실제로 봤다(목록 · 읽은 글). */
  verified: boolean;
}
export interface UnitRow {
  id: number; app: string; instance: string; ref: string; kind: UnitKind; name: string | null;
  parent_id: number | null; route: CollectRoute; collector_id: number | null; connector: string | null;
  state: UnitState; cursor: Record<string, unknown>; read_at: string | null; read_by: string | null;
  last_item_at: string | null; interval_sec: number | null; description: string | null; meta: Record<string, unknown>;
  /** 공개범위 — 나만(me)·볼 수 있는 사람만(viewers)·모두(all). owner_member = «나만» 으로 정한 사람. */
  visibility: UnitVisibility; owner_member: string | null;
  /** #4744 지속 수집 — 다음에 «새 글 있나» 를 볼 시각 · 주기를 빈도가 정하나(아니면 리브·사람이 고정) · 판정 재료(서버 전용). */
  next_at: string | null; interval_auto: boolean; sched: Record<string, unknown>;
  created_at: string; updated_at: string; updated_by: string | null;
  members: UnitMember[];
  /** (#5999) 인증 후보 줄 — 이 단위를 읽을 수 있는 수집기(우선순위 순). */
  readers: UnitReader[];
}

const UNIT_COLS = `u.id, u.app, u.instance, u.ref, u.kind, u.name, u.parent_id, u.route, u.collector_id, u.connector, u.state,
  u.cursor, u.read_at, u.read_by, u.last_item_at, u.interval_sec, u.description, u.meta, u.visibility, u.owner_member,
  u.next_at, u.interval_auto, (u.sched - 'hist') AS sched,
  u.created_at, u.updated_at, u.updated_by`;

const iso = (v: unknown): string | null => (v == null ? null : new Date(v as string).toISOString());
const ms = (v: unknown): number | null => (v == null ? null : new Date(v as string).getTime());

function mapUnit(r: Record<string, any>): UnitRow {
  const members = (Array.isArray(r.members) ? r.members : []) as Array<Record<string, unknown>>;
  return {
    id: Number(r.id), app: String(r.app), instance: String(r.instance ?? ""), ref: String(r.ref),
    kind: String(r.kind) as UnitKind, name: r.name ?? null, parent_id: r.parent_id == null ? null : Number(r.parent_id),
    route: String(r.route) as CollectRoute, collector_id: r.collector_id == null ? null : Number(r.collector_id),
    connector: r.connector ?? null, state: String(r.state) as UnitState,
    cursor: (r.cursor && typeof r.cursor === "object") ? r.cursor : {},
    read_at: iso(r.read_at), read_by: r.read_by ?? null, last_item_at: iso(r.last_item_at),
    interval_sec: r.interval_sec == null ? null : Number(r.interval_sec), description: r.description ?? null,
    meta: (r.meta && typeof r.meta === "object") ? r.meta : {},
    visibility: ((UNIT_VISIBILITIES as readonly string[]).includes(String(r.visibility)) ? String(r.visibility) : "viewers") as UnitVisibility,
    owner_member: r.owner_member ?? null,
    next_at: iso(r.next_at), interval_auto: r.interval_auto !== false,
    sched: (r.sched && typeof r.sched === "object" && !Array.isArray(r.sched)) ? r.sched : {},
    created_at: iso(r.created_at)!, updated_at: iso(r.updated_at)!, updated_by: r.updated_by ?? null,
    members: members.map((m) => ({
      member_id: String(m.member_id), priority: Number(m.priority), via: String(m.via ?? "listing"),
      added_at: iso(m.added_at)!, seen_at: iso(m.seen_at)!, verified: m.verified_at != null, verified_at: iso(m.verified_at),
      active: m.inactive !== true, ai: m.ai !== false,
      //  칸이 없는 행(이 칸이 생기기 전 모양)은 Claude 로 본 것이다. 모르는 값은 버린다 — 아는 제공자로만 후보를 세운다.
      seen_via: Array.isArray(m.seen_via) ? m.seen_via.filter(isCollectProvider) : ["claude"],
    })),
    readers: ((Array.isArray(r.readers) ? r.readers : []) as Array<Record<string, unknown>>).map((x) => ({
      collector_id: Number(x.collector_id), priority: Number(x.priority), added_at: iso(x.added_at)!,
      verified: x.verified_at != null,
    })),
  };
}

/** 단위 + 볼 수 있는 구성원(후보 줄 순서) + 읽을 수 있는 수집기(#5999). where 는 u 별칭 기준 SQL 조각. */
export async function loadUnits(q: Q, where = "TRUE", params: unknown[] = []): Promise<UnitRow[]> {
  const r = await q.query(
    `SELECT ${UNIT_COLS},
            COALESCE(json_agg(json_build_object('member_id', m.member_id, 'priority', m.priority, 'via', m.via,
                                                'added_at', m.added_at, 'seen_at', m.seen_at, 'verified_at', m.verified_at, 'ai', m.ai,
                                                'seen_via', m.seen_via,
                                                'inactive', EXISTS (SELECT 1 FROM org_member om WHERE om.id = m.member_id AND om.state = 'inactive'))
                     ORDER BY (m.verified_at IS NULL), m.priority, m.added_at, m.member_id) FILTER (WHERE m.member_id IS NOT NULL), '[]') AS members,
            (SELECT COALESCE(json_agg(json_build_object('collector_id', rd.collector_id, 'priority', rd.priority, 'added_at', rd.added_at,
                                                        'verified_at', rd.verified_at)
                              ORDER BY rd.priority, rd.added_at, rd.collector_id), '[]')
               FROM collect_unit_reader rd WHERE rd.unit_id = u.id) AS readers
       FROM collect_unit u LEFT JOIN collect_unit_member m ON m.unit_id = u.id
      WHERE ${where}
      GROUP BY u.id
      ORDER BY u.app, u.instance, u.name NULLS LAST, u.ref`, params);
  return r.rows.map(mapUnit);
}

export async function getUnit(id: number, q: Q = itemsPool): Promise<UnitRow | null> {
  return (await loadUnits(q, "u.id = $1", [id]))[0] ?? null;
}

const accessInput = (u: UnitRow) => ({ route: u.route, members: u.members.map((m) => ({ member_id: m.member_id, verified: m.verified, active: m.active })) });

// ── 담당 건강 · 수집기 상태 ──────────────────────────────────────────────────

/**
 * 구성원들의 건강 줄 — 두 제공자의 줄이 한 표에 있다. 칸의 값(connector)에 실린 제공자를 여기서 풀어 준다(unit-plan.healthKey 의 거꾸로).
 *  (#5999) reason 도 읽는다 — 적기만 하고 읽지 않던 칸이다. ChatGPT 줄은 사유마다 다시 해 볼 간격 · 알림이 달라 판정이 이 값을 본다(설계 §5).
 */
export async function loadHealth(q: Q, members: readonly string[]): Promise<PlanHealth[]> {
  if (!members.length) return [];
  const r = await q.query(
    `SELECT member_id, connector, state, reason, since, retry_at, notified_at FROM collect_assignee_state WHERE member_id = ANY($1::text[])`,
    [members]);
  return r.rows.map((x: any) => {
    const k = parseHealthKey(String(x.connector));
    return {
      member_id: String(x.member_id), provider: k.provider, connector: k.connector, state: String(x.state) as AssigneeState,
      since: ms(x.since) ?? 0, retry_at: ms(x.retry_at), notified_at: ms(x.notified_at),
      reason: x.reason == null ? null : String(x.reason),
    };
  });
}

export interface CollectorInfo {
  id: number; preset: string; enabled: boolean; broken: boolean; include: string[]; exclude: string[]; token_source: string;
  /** 이 수집기가 모으는 외부 인스턴스 — 슬랙 bot:<팀> · 노션 config.instance. null 이면 가리지 않는다. */
  instance: string | null;
  /** (#5999) 단위 관리 수집기 — 무엇을 읽는지는 설정 범위가 아니라 collect_unit_reader(실제로 본 단위)가 말한다. */
  managed: boolean;
  /** (#5999) 토큰 주인 — token_source 가 member:<id> 면 그 사람(구성원 토큰), 아니면 null(조직 토큰 · 붙여 넣은 토큰). */
  member: string | null;
  /** (#5999) 제 토큰으로 목록을 올린 적이 있다 — 그러면 후보 줄(실제로 본 단위)만 근거로 삼는다(unit_listed_at). */
  listed: boolean;
}

/** 수집기 설정에서 «무엇을 모으나» 를 담는 칸 — 비면 «전부». 앱마다 이름이 다르다(connectors/config.ts CONNECTOR_SPECS). */
const SCOPE_KEYS: Record<string, { include: string[]; exclude: string[] }> = {
  slack: { include: ["channels"], exclude: ["noise_exclude"] },
  github: { include: ["repos"], exclude: [] },
  gitlab: { include: ["projects"], exclude: [] },
  linear: { include: ["teams"], exclude: [] },
  discord: { include: ["channels"], exclude: [] },
  gdrive: { include: ["folders"], exclude: [] },
  figma: { include: ["file_keys", "team_ids"], exclude: ["exclude_files"] },
  notion: { include: ["root_pages"], exclude: ["exclude_pages"] },
};
const scopeToken = (s: string): string => s.trim().replace(/^#/, "").toLowerCase().replace(/-/g, "");
function scopeList(config: Record<string, unknown>, keys: readonly string[]): string[] {
  const out: string[] = [];
  for (const k of keys) for (const t of String(config?.[k] ?? "").split(/[\s,]+/)) if (t.trim()) out.push(scopeToken(t));
  return out;
}

/**
 * 수집기 목록 + «끊겼나» — 마지막으로 끝난 실행이 오류이고 그 로그가 **수집기 자격 실패**(unit-plan.collectorAuthFailed —
 *  슬랙 invalid_auth·token_revoked · 노션 401 API token is invalid · 구글 invalid_grant …)면 끊김이다. 실행 기록이 없으면 끊기지 않은 것.
 */
export async function loadCollectors(q: Q): Promise<CollectorInfo[]> {
  let rows: any[] = [];
  try {
    rows = (await q.query(`SELECT id, preset_key, enabled, config, unit_managed, unit_listed_at FROM org_collector`)).rows;
  } catch (e) {
    logger.warn({ err: (e as Error)?.message }, "[collect-unit] 수집기 목록을 못 읽었다 — 수집기 경로 단위는 «꺼짐» 으로 본다");
    return [];
  }
  const broken = new Set<number>();
  const ids = rows.filter((r) => r.enabled).map((r) => Number(r.id));
  if (ids.length) {
    try {
      //  수집기마다 LIMIT 1 로 connector_run_collector_idx 를 탄다. DISTINCT ON 으로 되돌리지 마라 — 전 실행 행의
      //   log 꼬리가 정렬에 실려 임시 파일을 쓴다.
      const runs = await q.query(
        `SELECT c.id AS collector_id, r.status, right(r.log, 4000) AS tail
           FROM unnest($1::bigint[]) AS c(id)
           CROSS JOIN LATERAL (
             SELECT status, log FROM connector_run
              WHERE collector_id = c.id AND status <> 'running'
              ORDER BY started_at DESC LIMIT 1) r`, [ids]);
      for (const r of runs.rows as any[]) {
        if (r.status !== "error") continue;
        if (collectorAuthFailed(`${failReason(r.tail) ?? ""}\n${String(r.tail ?? "")}`)) broken.add(Number(r.collector_id));
      }
    } catch (e) {
      //  표가 아직 없는 것(첫 실행 전 — 42P01)만 «끊김 없음» 이다. 그 밖의 오류는 알린다(조용히 «멀쩡하다» 로 삼키지 않는다).
      if ((e as { code?: string })?.code !== "42P01") {
        logger.warn({ err: (e as Error)?.message }, "[collect-unit] 수집기 실행 기록을 못 읽었다 — 이번 판정은 끊김 없음으로 본다");
      }
    }
  }
  //  (#5999) 끊김으로 보는 것 둘 더 — 다른 인증이 그 수집기가 맡은 단위를 이어받게.
  //   · 자동 정지: 연속 실패로 그 수집기의 주기 잡이 꺼졌다(collectors.collectorStalled 와 같은 판정). 사람이 다시 켤 때까지 안 돈다.
  //   · 주인이 나감: 구성원 토큰 수집기의 주인이 비활성 구성원이다.
  if (ids.length) {
    try {
      const st = await q.query(
        `SELECT id FROM org_cron WHERE id = ANY($1::text[]) AND enabled = false AND auto_disabled_at IS NOT NULL`,
        [ids.map((id) => `collector-${id}`)]);
      for (const r of st.rows as any[]) broken.add(Number(String(r.id).slice("collector-".length)));
    } catch { /* org_cron 미생성 — 정지 없음으로 본다 */ }
    const owners = new Map<number, string>();
    for (const r of rows) {
      const ts = String((r.config as Record<string, unknown> | null)?.token_source ?? "");
      if (r.enabled && ts.startsWith("member:") && ts.length > "member:".length) owners.set(Number(r.id), ts.slice("member:".length));
    }
    if (owners.size) {
      try {
        const gone = new Set((await q.query(
          `SELECT id FROM org_member WHERE id = ANY($1::text[]) AND state = 'inactive'`, [[...new Set(owners.values())]])).rows.map((r: any) => String(r.id)));
        for (const [cid, m] of owners) if (gone.has(m)) broken.add(cid);
      } catch { /* 구성원 표를 못 읽으면 끊김 없음으로 본다 */ }
    }
  }
  return rows.map((r) => {
    const preset = String(r.preset_key);
    const cfg = (r.config && typeof r.config === "object") ? r.config as Record<string, unknown> : {};
    const keys = SCOPE_KEYS[preset] ?? { include: [], exclude: [] };
    const ts = String(cfg.token_source ?? "");
    const team = /^bot:([A-Za-z0-9]+)$/.exec(ts)?.[1] ?? null;
    const inst = preset === "notion" && cfg.instance && cfg.instance !== "default" ? String(cfg.instance) : null;
    return {
      id: Number(r.id), preset, enabled: !!r.enabled, broken: broken.has(Number(r.id)),
      include: scopeList(cfg, keys.include), exclude: scopeList(cfg, keys.exclude), token_source: ts,
      instance: preset === "slack" ? team : inst,
      managed: r.unit_managed === true,
      member: ts.startsWith("member:") ? ts.slice("member:".length) || null : null,
      listed: r.unit_listed_at != null,
    };
  });
}

/** 수집기 경로 단위의 수집기 — 그 단위를 모으는 켜진 수집기(설정 범위가 덮는 것)를 모아 하나로 본다. */
function unitCollector(u: Pick<UnitRow, "app" | "instance" | "ref" | "name" | "collector_id">, collectors: readonly CollectorInfo[]): PlanCollector | null {
  const ref = scopeToken(u.ref), name = u.name ? scopeToken(u.name) : null;
  const hit = (list: string[]): boolean => list.includes(ref) || (!!name && list.includes(name));
  const covering = collectors.filter((c) =>
    c.id === u.collector_id
    || (c.preset === u.app && (c.instance == null || c.instance === u.instance)
        && (c.include.length === 0 || hit(c.include)) && !hit(c.exclude)));
  const on = covering.filter((c) => c.enabled);
  if (!on.length) return covering.length ? { id: covering[0].id, enabled: false, broken: false } : null;
  const healthy = on.find((c) => !c.broken);
  return healthy ? { id: healthy.id, enabled: true, broken: false } : { id: on[0].id, enabled: true, broken: true };
}

/**
 * (#5999) 이 단위의 인증 후보 줄 — 읽을 수 있는 수집기를 모으는 순서대로.
 *  · 후보 줄(collect_unit_reader)에 있는 수집기: 그 토큰이 이 단위를 실제로 본 것(목록 · 읽은 글).
 *  · 단위 관리 수집기와 목록을 올린 적 있는 수집기는 **줄이 있어야만** 후보다 — 설정 범위가 비어 있다고 «전부 덮는다» 로 읽지
 *    않는다(구성원 토큰은 사람마다 보는 범위가 다르고, 봇은 초대된 채널만 읽는다).
 *  · 그 밖의 수집기(손으로 만든 것 · 아직 목록을 올린 적 없는 것): 종전대로 설정 범위가 덮으면 후보다(줄이 없어도).
 *  순서: ① 줄이 있는 조직 토큰(주인 없는 수집기) → ② 줄이 있는 구성원 토큰 → ③ 설정 범위로만 덮는 수집기.
 *   · 조직 토큰이 먼저인 까닭: 연결한 사람이 나가도 멈추지 않고, 범위를 외부 서비스에서 조직이 정한 것이기 때문이다.
 *   · 설정 범위로만 덮는 수집기가 맨 뒤인 까닭: «덮는다» 는 추정이라, 실제로 본 수집기가 있으면 그쪽이 읽어야 빠지는 그릇이 없다
 *     (그 수집기도 제 설정대로 따로 돌므로 겹쳐 읽을 수는 있다 — 자료는 좌표로 합쳐진다).
 *  같은 묶음 안에서는 줄의 우선순위 → 들어온 순서 → 수집기 id.
 */
export function unitCollectors(
  u: Pick<UnitRow, "app" | "instance" | "ref" | "name" | "collector_id" | "readers">, collectors: readonly CollectorInfo[],
): PlanCollector[] {
  const byId = new Map(collectors.map((c) => [c.id, c]));
  const ref = scopeToken(u.ref), name = u.name ? scopeToken(u.name) : null;
  const hit = (list: string[]): boolean => list.includes(ref) || (!!name && list.includes(name));
  const rows: Array<{ c: CollectorInfo; tier: number; priority: number; added: number }> = [];
  const seen = new Set<number>();
  for (const r of u.readers) {
    const c = byId.get(r.collector_id);
    if (!c || seen.has(c.id)) continue;
    seen.add(c.id);
    rows.push({ c, tier: c.member ? 1 : 0, priority: r.priority, added: ms(r.added_at) ?? 0 });
  }
  for (const c of collectors) {
    if (seen.has(c.id) || c.managed || c.listed) continue;
    const covers = c.id === u.collector_id
      || (c.preset === u.app && (c.instance == null || c.instance === u.instance)
          && (c.include.length === 0 || hit(c.include)) && !hit(c.exclude));
    if (!covers) continue;
    seen.add(c.id);
    rows.push({ c, tier: 2, priority: 100, added: 0 });
  }
  rows.sort((a, b) => (a.tier - b.tier) || (a.priority - b.priority) || (a.added - b.added) || (a.c.id - b.c.id));
  return rows.map(({ c }) => ({ id: c.id, enabled: c.enabled, broken: c.broken }));
}

function toPlanUnit(u: UnitRow, collectors: readonly CollectorInfo[], off: AiOffIndex = NO_OFF): PlanUnit {
  const connector = u.connector ?? connectorOfApp(u.app);
  return {
    id: u.id, route: u.route, state: u.state,
    connector,
    collector: null,
    collectors: isCollectorRoute(u.route) ? unitCollectors(u, collectors) : undefined,
    candidates: u.members.filter((m) => m.active)
      .map((m) => {
        //  (#5999) 이 사람이 이 단위의 앱을 모으지 않기로 한 제공자 — 끈 줄이 없으면 칸 자체를 싣지 않는다(종전 후보와 같은 모양).
        const offVia = aiOffProvidersFor(off, m.member_id, { app: u.app, connector });
        return {
          member_id: m.member_id, priority: m.priority, added_at: ms(m.added_at) ?? 0, verified: m.verified, ai: m.ai, seen_via: m.seen_via,
          ...(offVia.length ? { off_via: offVia } : {}),
        };
      }),
    visibility: u.visibility, owner: u.owner_member,
  };
}
const NO_OFF: AiOffIndex = new Set<string>();

export interface PlannedUnits { units: UnitRow[]; plans: Map<number, UnitPlan>; idx: HealthIndex }

/**
 * (#5999 · 설계 #4930 §5 «planUnits 안 관문») 지금 담당이 될 수 있는 Claude 밖의 제공자 — ChatGPT 는 출시 스위치가 켜진 워크스페이스에서만.
 *  · ChatGPT 로 본 줄이 하나도 없으면 스위치를 **읽지 않는다** — Claude 만 있는 워크스페이스의 담당 판정이 문장 하나 더 내지 않는다.
 *  · 스위치는 받은 q 로 읽는다 — 담당 판정은 단위 행을 잡은 트랜잭션 안에서도 불린다(unit-schedule.noteUnitRead). 풀에서 연결을 하나 더
 *    집으면 풀이 찬 순간 잡은 채로 기다린다. 못 읽으면 꺼짐(chatgptCollectEnabled — fail-closed).
 *  · «그 구성원에게 전용 홈이 있나»(설계의 관문 둘째 항)는 여기서 보지 않는다 — 판을 어디서 띄우나를 아는 쪽(러너)이 놓일 때 함께 놓는다.
 */
async function openProviders(units: readonly UnitRow[], q: Q): Promise<CollectProvider[]> {
  const seen = units.some((u) => u.members.some((m) => m.ai && m.seen_via.includes("chatgpt")));
  const enabled = seen && await chatgptCollectEnabled({ q })
    && await import("../../terminal/direct-collect-seat.js").then((m) => m.directCollectionAvailable());
  return enabled ? ["chatgpt"] : [];
}

/**
 * (#5999 · 2026-12-14) 구성원이 가져오기에서 끈 «내 AI 계정으로 모으기» — 담당 판정이 그 (구성원, 제공자) 쌍을 건너뛰게 색인으로 준다.
 *  · AI 계정으로 모을 수 있는 후보(ai)가 하나도 없으면 **읽지 않는다** — 수집기만 있는 워크스페이스의 판정은 문장이 늘지 않는다.
 *    후보가 있으면 문장 하나다(끈 줄이 없어도 — 없다는 것을 알려면 읽어야 한다). 캐시하지 않는다: 끄자마자 다음 판정부터 건너뛴다.
 *  · 받은 q 로 읽는다 — openProviders 와 같은 까닭(단위 행을 잡은 트랜잭션 안에서 풀의 연결을 하나 더 집지 않는다).
 *  · ★ 못 읽으면 **모으지 않는 쪽**이다(unread — planUnit 이 구성원 쌍을 모두 건너뛴다). «내 직접 사용»(tools_off)은 못 읽으면 열린
 *    쪽이지만(편의 설정 — DB 순단 한 번에 모든 도구가 멈추는 쪽이 더 나쁘다), 이것은 «내 메일함을 모으지 마라» 는 뜻이다. 못 읽은 사이에
 *    한 판이라도 모으면 되돌릴 수 없고, 안 모은 쪽은 다음 판정에 이어서 모으면 된다(읽은 위치는 그대로다).
 *  · 트랜잭션 안(q 가 BEGIN 뒤의 연결 — unit-schedule.noteUnitRead)에서 이 문장이 실패하면 아래 catch 로 접어도 그 트랜잭션은 이미
 *    깨져 있다: 뒤따르는 문장이 던지고 부른 쪽이 통째로 되돌린다(읽은 위치를 옮기지 않는다). 끝은 같은 쪽이다 — 모으지 않는다.
 */
async function memberAiOff(units: readonly UnitRow[], q: Q): Promise<{ off: AiOffIndex; unread: boolean }> {
  const members = [...new Set(units.flatMap((u) => u.members.filter((m) => m.active && m.ai).map((m) => m.member_id)))];
  if (!members.length) return { off: NO_OFF, unread: false };
  try {
    return { off: aiOffIndex(aiOffPairs(await loadAiOffRows(q, members))), unread: false };
  } catch (err) {
    logger.error({ err: String(err) }, "[collect-unit] 구성원이 끈 «AI 계정으로 모으기» 설정을 읽지 못했다 — 이번 판정은 구성원 계정으로 모으지 않는다(fail-closed, #5999)");
    return { off: NO_OFF, unread: true };
  }
}

/** 단위들의 담당을 지금 기준으로 정한다(저장하지 않는다 — 담당은 늘 그 자리에서 다시 판정한다: 건강·수집기·구성원이 바뀌면 바로 따라간다). */
export async function planUnits(units: UnitRow[], q: Q = itemsPool, now = Date.now()): Promise<PlannedUnits> {
  const members = [...new Set(units.flatMap((u) => u.members.map((m) => m.member_id)))];
  const [health, collectors] = await Promise.all([
    loadHealth(q, members),
    units.some((u) => isCollectorRoute(u.route)) ? loadCollectors(q) : Promise.resolve([] as CollectorInfo[]),
  ]);
  const providers = await openProviders(units, q);
  const { off, unread } = await memberAiOff(units, q);
  const idx = healthIndex(health);
  const plans = new Map<number, UnitPlan>();
  // 두 제공자에서 확인한 같은 채널을 기본 순서(Claude 우선)로 읽지 않는다.
  const scope = currentTenant() && units.some(u => u.app === "slack" && u.members.some(m => m.seen_via.length > 1))
    ? (await q.query("SELECT personal_liv_sources AS ids, personal_liv_source_provider AS provider FROM org_runtime_config WHERE id=1")).rows[0]
    : null;
  for (const u of units) {
    const row = scope?.ids?.includes(u.id) && isCollectProvider(scope.provider) ? personalCandidates(u,scope.provider) : u;
    plans.set(u.id, planUnit(toPlanUnit(row, collectors, off), idx, { now, providers, ...(unread ? { prefUnread: true } : {}) }));
  }
  return { units, plans, idx };
}

// ── T11: 담당자별 맡은 단위 · 읽은 위치 ───────────────────────────────────────

export interface AssignedUnit {
  id: number; app: string; instance: string; ref: string; kind: UnitKind; name: string | null;
  connector: string; rank: number;
  cursor: Record<string, unknown>; read_at: string | null; last_item_at: string | null;
  /** due — 지금 읽을 때가 됐나(#4744: 다음 확인 시각이 있으면 그것, 없으면 읽은 시각 + 주기 — schedule-plan.isUnitDue). */
  interval_sec: number; due: boolean; next_at: string | null;
  description: string | null; knowhow: unknown;
  /** 이 단위에서 떼어 낸 자식 단위의 ref — 이 단위를 읽을 때 건너뛴다(자식은 볼 수 있는 사람이 달라 따로 모은다). */
  exclude_refs: string[];
  /** 수집기가 끊겨 넘어온 단위 — 읽은 위치가 수집기 쪽에 있어 last_item_at 부터 읽는다. */
  from_collector: boolean;
  /** 처음 읽을 때 거슬러 갈 날 수 — meta.first_days(리브가 대화로 정한다, T13). 없거나 범위 밖이면 null(기본 FIRST_READ_DAYS). */
  first_days: number | null;
}

/**
 * 이 구성원이 **지금** 모아야 할 단위 — 구성원 경로에서 이 사람이 담당(건강한 첫 후보)인 수집 중 단위.
 *  수집기 경로 단위도 수집기가 끊겨 넘어왔으면 들어간다. connector 를 주면 그 커넥터 단위만, dueOnly 면 주기가 된 것만.
 *  ⚠ 같은 사람의 실행은 한 번에 하나다(T11 collect-run 409) — 호출부가 앱들을 한 판에 묶는다.
 */
export async function listAssignedUnits(memberId: string, opts: {
  connector?: string | null; dueOnly?: boolean; now?: number;
  /** #4744 dueOnly 와 함께 — 곧 때가 될 단위(주기대로 기다리는 중 · 남은 시간이 주기의 절반 이하)도 싣는다(due:false). 주기 판이 판 수를 줄이려고 쓴다. */
  soon?: boolean;
  /**
   * (#5999) 어느 제공자의 판이 실을 단위인가 — 담당은 (구성원, 제공자) 쌍이라, 같은 사람이어도 그 제공자로 맡은 단위만 준다.
   *  비우면 claude. Claude 판이 그 사람이 ChatGPT 로 맡은 단위를 실으면, Claude 계정으로는 못 보는 단위를 «새 글 없음» 으로 읽는다.
   */
  provider?: CollectProvider;
} = {}): Promise<AssignedUnit[]> {
  if (!memberId) return [];
  const now = opts.now ?? Date.now();
  const provider = opts.provider ?? "claude";
  const units = await loadUnits(itemsPool,
    `u.state = 'active' AND EXISTS (SELECT 1 FROM collect_unit_member x WHERE x.unit_id = u.id AND x.member_id = $1)`, [memberId]);
  const { plans } = await planUnits(units, itemsPool, now);
  const mine = units.filter((u) => {
    const a = plans.get(u.id)?.assignee;
    return a?.kind === "member" && a.member_id === memberId && assigneeProvider(a) === provider;
  });
  const want = opts.connector ? connectorKey(opts.connector) : null;
  const children = mine.length
    ? await itemsPool.query(`SELECT parent_id, ref FROM collect_unit WHERE parent_id = ANY($1::int[])`, [mine.map((u) => u.id)])
    : { rows: [] as any[] };
  const kids = new Map<number, string[]>();
  for (const r of children.rows as any[]) kids.set(Number(r.parent_id), [...(kids.get(Number(r.parent_id)) ?? []), String(r.ref)]);
  const out: AssignedUnit[] = [];
  for (const u of mine) {
    const connector = u.connector ?? connectorOfApp(u.app);
    if (want && connectorKey(connector) !== want) continue;
    const interval = u.interval_sec ?? DEFAULT_UNIT_INTERVAL_SEC;
    const due = isUnitDue(u, now);
    if (opts.dueOnly && !due && !(opts.soon && isUnitSoon(u, now))) continue;
    const a = plans.get(u.id)!.assignee as { kind: "member"; rank: number };
    out.push({
      id: u.id, app: u.app, instance: u.instance, ref: u.ref, kind: u.kind, name: u.name, connector, rank: a.rank,
      cursor: u.cursor, read_at: u.read_at, last_item_at: u.last_item_at, interval_sec: interval, due, next_at: u.next_at,
      description: u.description, knowhow: (u.meta as Record<string, unknown>).knowhow ?? null,
      exclude_refs: kids.get(u.id) ?? [], from_collector: isCollectorRoute(u.route),
      first_days: firstReadDaysOf(u.meta),
    });
  }
  return out;
}

export interface DueAssignment { member: string; unit_id: number; app: string; ref: string; due_since_ms: number }

/**
 * #4744 지금 때가 된 단위와 그 담당자 — 기본 주기 틱(collect-schedule)이 «누구의 수집 실행을 띄우나» 를 고르는 재료.
 *  구성원이 담당인 수집 중 단위만이다 — 라이블리 수집기가 모으는 단위는 수집기가 제 주기로 돌고, 볼 수 있는 구성원이 하나도 없는
 *  수집기 단위는 구성원에게 넘어갈 일이 없어 처음부터 읽지 않는다(수집기 단위가 수천이어도 틱이 가볍게).
 *  담당은 listAssignedUnits 와 같은 판정(planUnits)이라 «틱이 고른 사람» 과 «그 사람 실행이 실을 단위» 가 어긋나지 않는다.
 *  (#5999) provider = 어느 제공자의 판을 띄울 재료인가(비우면 claude) — 그 제공자로 맡은 단위만 준다. 주기 틱은 Claude 판을 띄우므로,
 *   ChatGPT 로 맡은 단위까지 주면 그 사람의 Claude 판이 «맡은 단위 없음» 으로 틱마다 되풀이된다.
 */
export async function dueAssignments(now = Date.now(), provider: CollectProvider = "claude"): Promise<DueAssignment[]> {
  const units = await loadUnits(itemsPool,
    `u.state = 'active' AND (u.next_at IS NULL OR u.next_at <= $1::timestamptz)
       AND (u.route = 'member_ai' OR EXISTS (SELECT 1 FROM collect_unit_member x WHERE x.unit_id = u.id))`, [new Date(now)]);
  const due = units.filter((u) => isUnitDue(u, now));
  if (!due.length) return [];
  const { plans } = await planUnits(due, itemsPool, now);
  const out: DueAssignment[] = [];
  for (const u of due) {
    const a = plans.get(u.id)?.assignee;
    if (a?.kind !== "member" || assigneeProvider(a) !== provider) continue;
    out.push({ member: a.member_id, unit_id: u.id, app: u.app, ref: u.ref, due_since_ms: dueSinceMs(u) });
  }
  return out;
}

/**
 * 읽은 위치를 옮긴다 — **지금 담당만**. 담당이 아니면(1순위가 회복돼 담당이 바뀐 뒤 늦게 끝난 실행 등) 거절한다.
 *  자료 저장은 외부 좌표로 합쳐지므로 거절돼도 해가 없다 — 다음 담당이 옛 위치부터 다시 읽어도 중복 행이 생기지 않는다.
 */
export async function advanceUnitCursor(
  unitId: number, by: { member?: string | null; collector_id?: number | null; provider?: CollectProvider | null },
  next: { cursor?: Record<string, unknown> | null; readAt?: string | Date | null; lastItemAt?: string | Date | null; markRead?: boolean },
): Promise<{ ok: boolean; reason?: string }> {
  const u = await getUnit(unitId);
  if (!u) return { ok: false, reason: "no_unit" };
  const { plans } = await planUnits([u]);
  const plan = plans.get(u.id)!;
  if (!canAdvanceCursor(plan, by)) return { ok: false, reason: plan.assignee ? "not_assignee" : plan.reason };
  const readBy = by.member ? String(by.member) : `collector:${by.collector_id}`;
  await dataStores.brain(itemsPool).query(
    `UPDATE collect_unit SET
        cursor = COALESCE($2::jsonb, cursor),
        read_at = CASE WHEN $6::boolean THEN COALESCE($3::timestamptz, now()) ELSE read_at END,
        read_by = CASE WHEN $6::boolean THEN $4 ELSE read_by END,
        last_item_at = CASE WHEN $5::timestamptz IS NULL THEN last_item_at
                            WHEN last_item_at IS NULL OR $5::timestamptz > last_item_at THEN $5::timestamptz
                            ELSE last_item_at END,
        updated_at = now()
      WHERE id = $1`,
    [unitId, next.cursor == null ? null : JSON.stringify(next.cursor), next.readAt ?? null, readBy, next.lastItemAt ?? null, next.markRead !== false]);
  return { ok: true };
}

// ── 자료 저장 · 볼 수 있는 사람 ──────────────────────────────────────────────

const AUDIENCE_BATCH = 500;

/** 정책을 못 읽었을 때의 몫 — 닫는다(대상 0). stampSourceVisibility 와 같은 규칙. */
const POLICY_CLOSED: ResolvedSourceVis = { visibility: "members", members: [], ruleId: null };

/**
 * 자료들의 볼 수 있는 사람을 다시 맞춘다 — 단위가 공개범위를 정하는 연결(audience=true)만 본다.
 *  그 자료를 들여온 단위마다 «그 단위의 공개범위 몫(나만 · 볼 수 있는 사람만 · 모두) ∩ 조직 정책» 의 합집합(unit-plan.computeAudience).
 *  지금 대상과 같은 자료는 건드리지 않는다.
 *  · 조직 정책은 자료가 태어날 때의 도장(stampSourceVisibility)과 **같은 키**로 찾는다 — 단위의 ref·이름에 그 자료의 그릇 좌표·이름을
 *    더한다. 키가 다르면 «모두» 단위에서 정책을 못 찾아, 도장이 건 정책 잠금을 풀어 버린다(리뷰 2026-10-16 B4 — 정책 «finance» ·
 *    단위 이름 «#finance»). 그래서 묶음은 «같은 단위들 · 같은 정책» 이다(대개 하나).
 *  · 줄 세우기(리뷰 B1)는 부르는 쪽이 한다 — 저장은 제 단위를 FOR SHARE, 공개범위 바꾸기·구성원 변경은 FOR UPDATE 로 먼저 잡는다.
 *    여기서 «함께 묶인 다른 단위» 까지 잡지 않는다: 저장은 자료 행을 이미 쥐고(mirror) 있고 공개범위 바꾸기는 단위 행을 쥔 채 그 자료를
 *    쓰려 하므로 서로 기다리는 교착이 된다. 잡지 않아도 자료 행 잠금이 쓰기 순서를 정해, 결과는 맞거나 더 좁다(닫히는 쪽).
 *    더 좁아진 자료는 같은 자료를 다시 저장하거나 그 단위를 다시 맞출 때 돌아온다 — 증분 수집은 옛 자료를 다시 읽지 않아 한동안 남을 수 있다.
 *  ⚠ 자료마다 문장을 돌리지 않는다 — 한 채널 5만 건이면 구성원 한 명이 들어올 때마다 15만 문장이 된다(리뷰 2026-10-16).
 *   묶음마다 대상을 한 번 계산해 500건씩 세 문장(UPDATE·DELETE·INSERT)으로 쓴다. 정책 고르기는 자료마다지만 메모리 안 계산이다.
 *  정책을 못 읽으면 닫는 쪽(대상 0)으로 — 열어 두면 정책 위반이 유출로 굳는다(stampSourceVisibility 와 같은 규칙).
 */
export async function applySourceAudience(q: Q, sourceIds: readonly number[], ctx?: WriteCtx): Promise<number> {
  const ids = [...new Set(sourceIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (!ids.length) return 0;
  //  #4824 — 축 상태는 자료 행을 잡기 **전에** 읽어 둔다(잡은 채 풀을 기다리지 않게 — derived-visibility.ts 머리말).
  const enforced = await derivedEnforced();
  let rules: SourceVisRule[] | null = null;
  try { rules = await sourceVisRules(); }
  catch { logger.warn({ n: ids.length }, "[collect-unit] 공개범위 정책을 못 읽었다 — 단위 자료를 닫힌 채로 둔다(정책 복구 뒤 다시 맞춘다)"); }
  //  ① 자료 → 공개범위를 정하는 단위들 · 정책 키(그릇 좌표·이름 — 도장과 같은 칸).
  const links = await q.query(
    `SELECT us.source_id, array_agg(us.unit_id ORDER BY us.unit_id) AS units, min(s.external_system) AS system,
            min(s.fields->>'container_ref') AS cref, min(s.fields->>'container_name') AS cname
       FROM collect_unit_source us JOIN source s ON s.id = us.source_id
      WHERE us.source_id = ANY($1::int[]) AND us.audience GROUP BY us.source_id`, [ids]);
  if (!links.rows.length) return 0;
  //  ② 단위들의 공개범위 · 확인된 구성원 · 좌표.
  const allUnits = [...new Set((links.rows as any[]).flatMap((r) => ((r.units ?? []) as unknown[]).map(Number)))];
  const uRows = await q.query(
    `SELECT u.id, u.app, u.ref, u.name, u.visibility, u.owner_member,
            COALESCE(array_agg(m.member_id) FILTER (WHERE m.member_id IS NOT NULL AND m.verified_at IS NOT NULL), '{}') AS viewers
       FROM collect_unit u LEFT JOIN collect_unit_member m ON m.unit_id = u.id
      WHERE u.id = ANY($1::int[]) GROUP BY u.id`, [allUnits]);
  const unitInfo = new Map<number, { app: string; ref: string; name: string | null; visibility: UnitVisibility; owner: string | null; viewers: string[] }>();
  for (const r of uRows.rows as any[]) {
    const visibility = ((UNIT_VISIBILITIES as readonly string[]).includes(String(r.visibility)) ? String(r.visibility) : "viewers") as UnitVisibility;
    unitInfo.set(Number(r.id), {
      app: String(r.app), ref: String(r.ref), name: r.name ?? null, visibility, owner: r.owner_member ?? null,
      viewers: (r.viewers ?? []).map(String),
    });
  }
  //  ③ 자료마다 단위별 정책을 고르고, «같은 단위들 · 같은 정책» 인 자료끼리 묶는다.
  const groups = new Map<string, { units: AudienceUnit[]; sources: number[] }>();
  const teamIds = new Set<string>();
  for (const r of links.rows as any[]) {
    const parts: string[] = [];
    const units: AudienceUnit[] = [];
    for (const uid of ((r.units ?? []) as unknown[]).map(Number)) {
      const u = unitInfo.get(uid);
      if (!u) continue;
      const pol = rules ? pickRule(rules, r.system ? String(r.system) : u.app, [u.ref, u.name, r.cref, r.cname]) : POLICY_CLOSED;
      for (const m of pol.members) if (m.subject_kind === "team") teamIds.add(m.member_id);
      parts.push(`${uid}:${pol.ruleId ?? pol.visibility}`);
      units.push({ visibility: u.visibility, owner: u.owner, viewers: u.viewers, policy: { visibility: pol.visibility, members: pol.members } });
    }
    const k = parts.join(",");
    const g = groups.get(k) ?? { units, sources: [] as number[] };
    g.sources.push(Number(r.source_id));
    groups.set(k, g);
  }
  const teamMembers = new Map<string, Set<string>>();
  if (teamIds.size) {
    const t = await q.query(`SELECT team_id::text AS team_id, member_id FROM team_member WHERE team_id::text = ANY($1::text[])`, [[...teamIds]]);
    for (const r of t.rows as any[]) teamMembers.set(String(r.team_id), (teamMembers.get(String(r.team_id)) ?? new Set()).add(String(r.member_id)));
  }
  //  ⑤ 먼저 **읽기만** 해서 묶음마다 바꿀 자료(todo)를 모은다. 이미 그 대상인 자료는 뺀다(행 교체·잠금 소음 없음).
  const plans: Array<{ want: ReturnType<typeof computeAudience>; todo: number[] }> = [];
  for (const g of groups.values()) {
    const want = computeAudience({ units: g.units, teamMembers });
    const wantKey = want.members.map((m) => `member:${m}`).join("\u0001");
    const todo: number[] = [];
    for (let i = 0; i < g.sources.length; i += AUDIENCE_BATCH) {
      const chunk = g.sources.slice(i, i + AUDIENCE_BATCH);
      const cur = await q.query(
        `SELECT s.id, s.visibility,
                COALESCE(string_agg(sm.subject_kind || ':' || sm.member_id, E'\\u0001' ORDER BY sm.subject_kind || ':' || sm.member_id)
                         FILTER (WHERE sm.member_id IS NOT NULL), '') AS aud
           FROM source s LEFT JOIN source_member sm ON sm.source_id = s.id
          WHERE s.id = ANY($1::int[]) GROUP BY s.id`, [chunk]);
      const same = (r: any): boolean => want.open
        ? r.visibility === "open" && String(r.aud) === ""
        : r.visibility === "members" && String(r.aud) === wantKey;
      for (const r of cur.rows as any[]) if (!same(r)) todo.push(Number(r.id));
    }
    if (todo.length) plans.push({ want, todo });
  }
  if (!plans.length) return 0;
  //  ⑥ 바꿀 자료 **전부**를 한 문장으로, 전역 id 순으로 잡는다(#4824 · 격리 리뷰 차단). 묶음마다 따로 id 순으로 잡으면 묶음을 넘어서는
  //   순서가 엇갈려(묶음 A 의 5·15 를 쥔 뒤 묶음 B 의 10) 연결(자료를 한 문장 id 순 FOR SHARE — derived-visibility lockSources)과
  //   서로 기다린다. FOR NO KEY UPDATE — 자료를 가리키는 FK 삽입(knowledge_source 등)의 KEY SHARE 와는 안 부딪친다.
  const allTodo = [...new Set(plans.flatMap((p) => p.todo))].sort((a, b) => a - b);
  await q.query(`SELECT id FROM source WHERE id = ANY($1::int[]) ORDER BY id FOR NO KEY UPDATE`, [allTodo]);
  let changed = 0;
  const touched: number[] = [];
  for (const { want, todo } of plans) {
    for (let i = 0; i < todo.length; i += AUDIENCE_BATCH) {
      const chunk = todo.slice(i, i + AUDIENCE_BATCH);
      //  모두(open) — 잠금을 풀고 대상을 지운다. 그 밖 — 잠그고 대상을 갈아 끼운다.
      await dataStores.brain(q).query(`UPDATE source SET visibility=$2 WHERE id = ANY($1::int[])`, [chunk, want.open ? "open" : "members"]);
      await dataStores.brain(q).query(`DELETE FROM source_member WHERE source_id = ANY($1::int[])`, [chunk]);
      if (!want.open && want.members.length) {
        await dataStores.brain(q).query(
          `INSERT INTO source_member(source_id, subject_kind, member_id)
           SELECT s, 'member', m FROM unnest($1::int[]) AS s CROSS JOIN unnest($2::text[]) AS m
           ON CONFLICT DO NOTHING`, [chunk, want.members]);
      }
      changed += chunk.length;
    }
    //  열린 쪽으로 바뀐 자료는 맞출 것이 없다(지식은 넓히지 않는다). 잠긴 쪽은 좁아졌든 넓어졌든 넘긴다 — 맞추기는 멱등이고
    //   이미 맞은 지식은 읽기만 한다. 넓어진 판도 넘기는 까닭: 정책을 못 읽어 닫혔던 자료가 돌아오는 판이 곧 «진짜 대상» 을
    //   처음 정하는 판이라, 거기서 안 맞추면 그 사이 좁아진 것이 지식에 영영 안 닿는다.
    if (!want.open) touched.push(...todo);
  }
  //  #4824 빈틈 ③ — 자료가 좁혀졌으면 그 자료로 이미 만든 지식(derived_from)도 **같은 트랜잭션에서** 같은 범위로 맞춘다.
  //   종전엔 상속이 연결 때 한 번뿐이라 단위를 «모두» → «나만» 으로 바꿔도 지식은 공개로 남았다(T10 격리 리뷰 N2).
  //   좁히기만 한다 — 자료를 넓혀도(모두로) 지식은 그대로다. 잠금 순서: 단위 → 자료(위) → 지식(여기).
  //  ⚠ 정책을 못 읽어 닫는 쪽(대상 0)으로 맞춘 판에서는 지식을 맞추지 않는다 — 자료는 정책이 돌아오면 다시 맞춰지지만
  //   지식은 넓히지 않으므로, 순간 장애가 그 자료로 만든 지식 전부를 영구히 닫게 된다(격리 검토). 이 판의 지식은 그대로 두고,
  //   정책이 돌아온 뒤 자료가 실제로 좁아지는 판에서 맞춘다.
  if (touched.length && rules) await reconcileDerivedVisibility(q, { sourceIds: touched }, ctx, "source_narrowed", enforced);
  else if (touched.length) logger.warn({ n: touched.length }, "[collect-unit] 정책을 못 읽은 판 — 그 자료로 만든 지식은 이번엔 맞추지 않는다(정책이 돌아온 판에서 맞춘다)");
  return changed;
}

/** 단위들이 공개범위를 정하는 자료 전부를 다시 맞춘다 — 확인된 구성원이 바뀐 뒤(목록 반영·쪼개기·저장으로 확인됨). */
export async function syncUnitAudience(q: Q, unitIds: readonly number[], ctx?: WriteCtx): Promise<number> {
  const ids = [...new Set(unitIds)].filter((n) => Number.isInteger(n) && n > 0);
  if (!ids.length) return 0;
  const r = await q.query(`SELECT DISTINCT source_id FROM collect_unit_source WHERE unit_id = ANY($1::int[]) AND audience`, [ids]);
  return applySourceAudience(q, r.rows.map((x: any) => Number(x.source_id)), ctx);
}

/** 이 사람을 이 단위의 «확인된» 볼 수 있는 구성원으로 — 그 사람 커넥터로 그 단위를 실제로 읽은 것이 확인됐을 때. 새로 확인되면 true. */
async function verifyMember(q: Q, unitId: number, member: string): Promise<boolean> {
  const r = await dataStores.brain(q).query(
    `UPDATE collect_unit_member SET verified_at = now(), seen_at = now()
      WHERE unit_id = $1 AND member_id = $2 AND verified_at IS NULL RETURNING 1`, [unitId, member]);
  return r.rows.length > 0;
}

/** 읽기와 저장 사이에 사용자가 범위를 줄이거나 다른 AI를 선택할 수 있다. */
async function lockPersonalRead(q: Q, member: string, u: UnitRow, provider: CollectProvider, it: RawItem) {
  if (u.app !== "slack" || it.provenance.external_id.split(":")[0] !== u.ref) return false;
  const consent = await q.query(
    `SELECT 1 FROM org_runtime_config WHERE id=1 AND $1=ANY(personal_liv_sources)
       AND personal_liv_source_provider=$2 AND personal_liv_provider=$2
       AND (personal_liv_member IS NULL OR personal_liv_member=$3)
       AND EXISTS (SELECT 1 FROM org_member WHERE kind='human' AND state='active' AND id=$3)
       AND NOT EXISTS (SELECT 1 FROM org_member WHERE kind='human' AND state='active' AND id<>$3)
       AND coalesce(visibility_axes->>'source','true')<>'false' FOR SHARE`, [u.id, provider, member]);
  if (!consent.rowCount) return false;
  const current = (await q.query(
    `SELECT ref,kind,name FROM collect_unit WHERE id=$1 AND app='slack' AND route='member_ai'
       AND instance=$2 AND ref=$3 AND state='active' AND visibility='me' AND owner_member=$4 FOR SHARE`,
    [u.id, u.instance, u.ref, member])).rows[0];
  if (!current || !eligibleRoom(current)) return false;
  const access = await q.query(
    `SELECT 1 FROM collect_unit_member WHERE unit_id=$1 AND member_id=$2 AND ai
       AND verified_at IS NOT NULL AND $3=ANY(seen_via) FOR SHARE`, [u.id, member, provider]);
  return !!access.rowCount;
}

export interface StoreResult {
  stored: number; inserted: number; skipped: number; conflicts: number; failed: number;
  /** 저장 도중 단위가 «나만» 으로 바뀌어(주인이 아닌 실행) 버린 항목 · 그새 지워진 단위. */
  refused: number;
  source_ids: number[];
}

/**
 * 단위로 읽은 원문을 자료로 저장한다(T11 의 원문 저장 입구가 부른다). by = 그 실행의 주인(그 단위의 볼 수 있는 구성원이어야 한다).
 *  · 같은 외부 좌표(앱 + 인스턴스 + 항목 id)는 자료 한 건이다 — mirrorSourceV6(source_external_uidx ON CONFLICT).
 *    좌표 공간은 단위의 것으로 맞춘다(system = 단위 앱 · instance = 단위 인스턴스 · 그릇 = 단위 ref).
 *  · 그릇이 이 단위가 아닌 항목은 버린다(conflicts) — 쪼갠 자식 단위의 글이 부모의 넓은 대상으로 들어가거나, 다른 단위의 좌표를
 *    빌린 항목이 그 자료를 덮어쓰고 대상을 넓히지 못하게. 메일만은 같은 메일이 여러 메일함에 있는 게 정상이라 합친다.
 *  · 새로 들어온 자료는 그 단위의 공개범위대로 보인다(나만 · 볼 수 있는 사람만 = 확인된 구성원 · 모두). 같은 자료가 여러 단위로
 *    들어오면 합집합이다. «나만» 단위는 정한 사람의 실행만 받는다(남의 로그인으로 모은 자료가 주인 한 명에게만 열리지 않게 — 리뷰 N1).
 *  · 항목마다 단위 행을 먼저 잡는다(FOR SHARE) — 공개범위 바꾸기와 줄을 세워 옛 공개범위로 계산한 대상이 남지 않게(리뷰 B1).
 *  · 단위 체계 밖에서 먼저 들어와 있던 자료(봇 수집기가 모은 것)는 연결만 하고 공개범위를 건드리지 않는다(조용히 좁히지 않는다).
 *  · 한 건이라도 저장되면 by 를 «확인됨» 으로 올린다 — 그 사람 커넥터가 이 단위를 실제로 읽었다는 증거다.
 *  항목마다 트랜잭션이다(ingestItems 와 같은 결) — 하나가 실패해도 나머지는 들어가고, 실패 수를 돌려준다.
 *  한계: 쪼개기 전에 부모로 모은 자료는 부모 대상 그대로다(쪼개기는 앞으로 모을 것만 나눈다).
 */
export async function storeUnitItems(
  unitId: number, items: readonly RawItem[], by: {
    member?: string | null; collector_id?: number | null;
    directProvider?: CollectProvider; personalProvider?: CollectProvider;
  },
): Promise<StoreResult> {
  const u = await getUnit(unitId);
  if (!u) throw new UnitError(404, `수집 단위 #${unitId} 가 없습니다`);
  const member = by.member ? String(by.member) : null;
  if (member ? !u.members.some((m) => m.member_id === member) : by.collector_id == null) {
    throw new UnitError(403, "이 단위를 볼 수 있는 구성원(또는 그 수집기)의 실행만 자료를 넣을 수 있습니다");
  }
  if (member && u.visibility === "me" && u.owner_member !== member) {
    throw new UnitError(403, "«나만» 단위는 정한 사람의 실행만 자료를 넣을 수 있습니다");
  }
  const kids = new Set((await itemsPool.query(`SELECT ref FROM collect_unit WHERE parent_id = $1`, [unitId])).rows.map((r: any) => String(r.ref)));
  const shareable = MAIL_APPS.has(u.app);
  //  #4824 — 저장이 자료를 좁혀 지식까지 맞출 때 감사에 남길 «누가»(그 사람의 실행 · 또는 그 수집기).
  const storeCtx: WriteCtx = { actor: member ?? (by.collector_id != null ? `collector:${by.collector_id}` : null), source: "collect_unit_store" };
  const res: StoreResult = { stored: 0, inserted: 0, skipped: 0, conflicts: 0, failed: 0, refused: 0, source_ids: [] };
  const client = await itemsPool.connect();
  try {
    for (const raw of items) {
      const ext = String(raw?.provenance?.external_id ?? "").trim();
      if (!ext) { res.skipped++; continue; }
      const given = raw.container_ref == null ? null : String(raw.container_ref).trim();
      if (given && (given !== u.ref || kids.has(given))) { res.conflicts++; continue; }
      const it: RawItem = {
        ...raw,
        provenance: { ...raw.provenance, system: u.app, instance: u.instance, external_id: ext },
        container_ref: u.ref,
        container_name: raw.container_name ?? u.name ?? undefined,
      };
      await client.query("BEGIN");
      try {
        if (member && by.directProvider && !await lockAiCollectionAllowed(client, member, by.directProvider, [u.app])) {
          await client.query("ROLLBACK");
          res.refused++;
          continue;
        }
        // 개인용은 동의 → 단위 → 구성원 순서로 잠근다(commitRooms와 같은 순서).
        // 따로 설정한 수집으로 단위가 계속 active여도 해제된 리브가 가져온 글은 저장하지 않는다.
        if (by.personalProvider && (!member || !await lockPersonalRead(client, member, u, by.personalProvider, it))) {
          await client.query("ROLLBACK");
          res.refused++;
          continue;
        }
        const now = by.personalProvider ? u :
          (await client.query(`SELECT visibility, owner_member FROM collect_unit WHERE id=$1 FOR SHARE`, [unitId])).rows[0];
        if (!now || (member && now.visibility === "me" && now.owner_member !== member)) {
          await client.query("ROLLBACK");
          res.refused++;
          continue;
        }
        const coord = [u.app, u.instance, ext];
        const before = await client.query(
          `SELECT id, fields->>'container_ref' AS container FROM source WHERE external_system=$1 AND external_instance=$2 AND external_id=$3`, coord);
        const prev = before.rows[0] as { id: number; container: string | null } | undefined;
        if (prev && !shareable && prev.container && prev.container !== u.ref) {
          await client.query("ROLLBACK");
          res.conflicts++;
          continue;
        }
        await mirrorSourceV6(client, it, u.app, ext);
        const sid = Number((await client.query(
          `SELECT id FROM source WHERE external_system=$1 AND external_instance=$2 AND external_id=$3`, coord)).rows[0].id);
        const inserted = !prev;
        //  공개범위를 단위가 정하나: 새 자료 · 또는 이미 다른 단위가 정하고 있던 자료(합집합에 보탠다).
        const owned = inserted
          || (await client.query(`SELECT 1 FROM collect_unit_source WHERE source_id=$1 AND audience LIMIT 1`, [sid])).rows.length > 0;
        await dataStores.brain(client).query(
          `INSERT INTO collect_unit_source(unit_id, source_id, audience) VALUES($1,$2,$3)
           ON CONFLICT (unit_id, source_id) DO UPDATE SET audience = collect_unit_source.audience OR EXCLUDED.audience`,
          [unitId, sid, owned]);
        if (owned) await applySourceAudience(client, [sid], storeCtx);
        await client.query("COMMIT");
        res.stored++; if (inserted) res.inserted++;
        res.source_ids.push(sid);
      } catch (e) {
        await client.query("ROLLBACK").catch(() => {});
        res.failed++;
        logger.warn({ unitId, externalId: ext, err: (e as Error)?.message }, "[collect-unit] 자료 저장 실패 — 다음 실행이 같은 좌표로 다시 합친다");
      }
    }
    //  그 사람 커넥터가 이 단위를 실제로 읽었다 → 확인됨. 새로 확인되면 이 단위의 자료가 그 사람에게도 열린다.
    //   이미 확인된 사람이면 건너뛴다(단위 행을 괜히 FOR UPDATE 로 잡지 않게).
    if (member && res.stored > 0 && !u.members.some((m) => m.member_id === member && m.verified)) {
      await client.query("BEGIN");
      try {
        await client.query(`SELECT 1 FROM collect_unit WHERE id=$1 FOR UPDATE`, [unitId]);   // 구성원이 바뀐다 — 진행 중인 저장과 줄을 세운다
        if (await verifyMember(client, unitId, member)) await syncUnitAudience(client, [unitId], storeCtx);
        await client.query("COMMIT");
      } catch (e) {
        await client.query("ROLLBACK").catch(() => {});
        logger.warn({ unitId, member, err: (e as Error)?.message }, "[collect-unit] 확인됨 표시 실패 — 다음 저장에서 다시 한다");
      }
    }
  } finally {
    client.release();
  }
  return res;
}

// ── 목록 반영(listing) ───────────────────────────────────────────────────────

export interface ListingInput {
  /** 목록을 훑은 구성원 — 그 사람 것만 반영한다(표면은 호출자로 못박는다). */
  member: string;
  app: string;
  /** claude.ai 커넥터 이름(«claude.ai » 뒤 그대로 — 예 Slack · Google Drive). 새 단위의 connector 가 된다. */
  connector?: string | null;
  instance?: string | null;
  items: ReadonlyArray<{ ref?: unknown; name?: unknown; kind?: unknown }>;
  /** 이 앱·인스턴스에서 이 사람이 볼 수 있는 것 **전부**인가 — 그렇다면 목록에 없는 단위에서 이 사람을 뺀다. 빈 목록·상한 초과면 무시. */
  complete?: boolean;
  /**
   * 그 사람 커넥터로 읽은 것이 **확인된** 목록인가 — 서버가 연 목록 실행(T11)의 결과만 true. 본인 신고 표면은 false 다.
   *  true 면 볼 수 있는 구성원(자료가 열린다), false 면 후보로만 선다(확인된 사람 뒤 · 자료는 안 열린다).
   */
  verified?: boolean;
  /**
   * (#5999 · 설계 #4930 §5) 어느 제공자의 계정으로 훑은 목록인가 — 그 줄의 seen_via 에 적힌다(그 제공자로만 담당 후보가 된다).
   *  비우면 claude: 이 축이 생기기 전부터 부르던 자리 · 접속한 하네스를 모르는 본인 신고는 지금처럼 Claude 로 본 것으로 적는다
   *  (바꾸면 그 신고가 Claude 담당 후보에서 빠진다). 모르는 값은 400 — claude 로 접으면 다른 제공자가 본 것을 Claude 가 본 것으로 적는다.
   */
  provider?: CollectProvider | null;
  direct?: boolean;
}
export interface ListingResult {
  created: number; joined: number; seen: number; verified: number; left: number; refused: string[]; audience_changed: number;
  complete_ignored: boolean;
}

/**
 * 신고로만 생긴 채 아직 검토 전인 단위 — 서버 목록($10 = verified)이 처음 오면 종류·첫 제안·주인을 다시 정한다(ON CONFLICT 의 옛 행 기준).
 *  모은 자료가 하나라도 있으면 사람이 검토한 단위다 — 보류로 돌리고 확인된 구성원이 다 빠졌어도 다시 정하지 않는다
 *  (다시 정하면 이미 모은 자료가 확인 없이 소급해 열린다 · 재검토 B5).
 */
const PROVISIONAL = `($10::boolean AND collect_unit.route = 'member_ai' AND collect_unit.state = 'candidate'
  AND NOT EXISTS (SELECT 1 FROM collect_unit_member x WHERE x.unit_id = collect_unit.id AND x.verified_at IS NOT NULL)
  AND NOT EXISTS (SELECT 1 FROM collect_unit_source us WHERE us.unit_id = collect_unit.id))`;

/**
 * 구성원 한 명이 커넥터로 훑은 «무엇이 있나» 를 표에 반영한다.
 *  새 단위는 «후보(candidate)» 로 생긴다 — 모을지는 리브·사람이 정한다(수집 범위는 고정 규칙이 없다, 설계 §1-3).
 *  이미 있는 단위(수집기 단위 포함)는 경로·상태를 바꾸지 않는다 — 이 사람은 후보 줄 맨 뒤에 선다.
 */
export async function recordUnitListing(input: ListingInput, ctx?: WriteCtx): Promise<ListingResult> {
  const member = String(input.member || "").trim();
  if (!member) throw new UnitError(400, "목록을 훑은 구성원이 비었습니다");
  const app = normalizeAppKey(input.app);
  const instance = canonicalCoord(app, String(input.instance ?? "").slice(0, 200), "x").instance;
  const connector = input.connector ? String(input.connector).trim().slice(0, 80) || null : null;
  const verified = input.verified === true;
  const provider = collectProviderOf(input.provider);
  if (!provider) throw new UnitError(400, "provider 는 claude · chatgpt 가운데 하나입니다");
  const raw = normalizeListing(input.items ?? []);
  //  같은 단위가 두 줄이 되지 않게 좌표를 맞추고(메일 소문자 · 노션 하이픈), 잠금 순서를 정렬로 고정한다(겹치는 목록 둘이 교착하지 않게).
  const byRef = new Map<string, (typeof raw)[number]>();
  for (const it of raw) {
    const ref = canonicalCoord(app, instance, it.ref).ref;
    if (ref && !byRef.has(ref)) byRef.set(ref, { ...it, ref });
  }
  const items = [...byRef.values()].sort((a, b) => (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0));
  const res: ListingResult = {
    created: 0, joined: 0, seen: 0, verified: 0, left: 0, refused: [], audience_changed: 0,
    complete_ignored: !!input.complete && (items.length === 0 || (input.items?.length ?? 0) > LISTING_CAP),
  };
  const emails = (await itemsPool.query(`SELECT email FROM org_member WHERE id=$1`, [member])).rows
    .map((x: any) => String(x.email ?? "")).filter(Boolean);
  const existingKinds = new Map<string, string>();
  if (items.length) {
    const ex = await itemsPool.query(`SELECT ref, kind FROM collect_unit WHERE app=$1 AND instance=$2 AND ref = ANY($3::text[])`,
      [app, instance, items.map((i) => i.ref)]);
    for (const r of ex.rows as any[]) existingKinds.set(String(r.ref), String(r.kind));
  }
  const allowed = items.filter((i) => {
    const ok = listingClaimAllowed(i, { app, existingKind: existingKinds.get(i.ref) ?? null, memberEmails: emails });
    if (!ok) res.refused.push(i.ref);
    return ok;
  });
  const run = async (): Promise<void> => {
    const client = await itemsPool.connect();
    const touched = new Set<number>();
    try {
      await client.query("BEGIN");
      if (input.direct && !await lockAiCollectionAllowed(client, member, provider, [app])) {
        throw new UnitError(403, "꺼 둔 연결로 수집 목록을 저장할 수 없습니다");
      }
      for (const it of allowed) {
        const kind = MAIL_APPS.has(app) ? "mailbox" : it.kind;
        //  공개범위의 첫 제안(종류별 — 공개 채널=모두 · DM·메일함=나만)은 **서버가 연 목록(verified)만** 쓴다. 본인 신고는 종류를 믿지
        //   않고 늘 «볼 수 있는 사람만»(주인 없음)이다 — 신고 한 번으로 비공개 채널을 «모두» 로, 남의 DM 을 «나만» 으로 잡는 길을 막는다(리뷰 B2).
        //  신고로만 생긴 채 아직 검토 전(candidate)인 구성원 경로 단위는 처음 오는 서버 목록이 종류·첫 제안·주인을 다시 정한다(PROVISIONAL).
        //  그 밖의 이미 있는 단위는 건드리지 않는다 — 사람이 수집 전 검토에서 정한 값이다.
        const vis = verified ? defaultVisibilityForKind(kind) : "viewers";
        const up = await dataStores.brain(client).query(
          `INSERT INTO collect_unit(app, instance, ref, kind, name, connector, route, state, visibility, owner_member, updated_by)
           VALUES($1,$2,$3,$4,$5,$6,'member_ai','candidate',$8,$9,$7)
           ON CONFLICT (tenant_id, app, instance, ref) DO UPDATE SET
              name = COALESCE(collect_unit.name, EXCLUDED.name),
              kind = CASE WHEN collect_unit.kind = 'other' OR ${PROVISIONAL} THEN EXCLUDED.kind ELSE collect_unit.kind END,
              visibility = CASE WHEN ${PROVISIONAL} THEN EXCLUDED.visibility ELSE collect_unit.visibility END,
              owner_member = CASE WHEN ${PROVISIONAL} THEN EXCLUDED.owner_member ELSE collect_unit.owner_member END,
              connector = COALESCE(collect_unit.connector, EXCLUDED.connector)
           RETURNING id, (xmax = 0) AS created`,
          [app, instance, it.ref, kind, it.name, connector, member, vis, vis === "me" ? member : null, verified]);
        const id = Number(up.rows[0].id);
        if (up.rows[0].created) res.created++;
        //  (#5999) 본 제공자를 적는다 — 새 줄은 그 제공자 하나, 있던 줄에는 덧붙인다(같은 사람이 두 제공자로 보면 둘 다 후보다).
        //   단, AI 계정으로 본 적이 없는 줄(ai=false — 토큰 수집기가 올린 줄)에 든 {claude} 는 칸의 기본값일 뿐 Claude 가 본 것이 아니다.
        //   거기에 덧붙이면 «Claude 로도 봤다» 가 지어진다 — 그 줄은 이 제공자 하나로 **바꾼다**. (ai 자체는 여기서 건드리지 않는다 —
        //   그 줄을 AI 후보로 올릴지는 Claude 목록도 지금 정하지 않는 일이다.)
        const m = await dataStores.brain(client).query(
          `INSERT INTO collect_unit_member(unit_id, member_id, priority, via, verified_at, seen_via)
           VALUES($1, $2, COALESCE((SELECT max(priority) FROM collect_unit_member WHERE unit_id=$1), 0) + 10, 'listing',
                  CASE WHEN $3::boolean THEN now() END, ARRAY[$4::text])
           ON CONFLICT (unit_id, member_id) DO UPDATE SET seen_at = now(),
              verified_at = COALESCE(collect_unit_member.verified_at, EXCLUDED.verified_at),
              seen_via = CASE WHEN NOT collect_unit_member.ai AND collect_unit_member.seen_via = ARRAY['claude'] THEN EXCLUDED.seen_via
                              WHEN collect_unit_member.seen_via @> EXCLUDED.seen_via THEN collect_unit_member.seen_via
                              ELSE collect_unit_member.seen_via || EXCLUDED.seen_via END
           RETURNING (xmax = 0) AS joined`, [id, member, verified, provider]);
        if (m.rows[0].joined) res.joined++; else res.seen++;
        //  자료가 열리는 건 확인된 구성원이 생길 때뿐이다(신고만으로는 대상이 안 바뀐다).
        if (verified) { touched.add(id); res.verified++; }
      }
      if (input.complete && !res.complete_ignored) {
        //  빠질 단위의 행을 먼저 잡는다(FOR UPDATE · id 순) — 진행 중인 저장(FOR SHARE)이 옛 구성원으로 계산한 대상이 뒤에 커밋되지 않게(B1).
        await client.query(
          `SELECT u.id FROM collect_unit u JOIN collect_unit_member m ON m.unit_id = u.id
            WHERE m.member_id = $1 AND u.app = $2 AND u.instance = $3 AND m.via IN ('listing', 'split')
              AND NOT (u.ref = ANY($4::text[]))
            ORDER BY u.id FOR UPDATE OF u`, [member, app, instance, allowed.map((i) => i.ref)]);
        //  (#5999 · 설계 #4930 §5) 목록에 없는 줄은 **제공자와 무관하게** 지운다 — 다른 제공자로 본 줄(seen_via)이어도 남기지 않는다.
        //   · 왜: 볼 수 있는 구성원을 거두는 길은 이 «전부» 빼기 하나다. 제공자별로 빼면(이 제공자만 떼고 줄을 남기면) 채널에서 빠진
        //     사람이 다른 제공자의 낡은 seen_via 때문에 «확인된 구성원» 으로 남아 이미 모은 자료를 계속 본다 — 공개범위가 새는 쪽이다.
        //     확인(verified_at)은 «이 사람이 이 단위를 볼 수 있다» 는 사람에 관한 사실 하나라, 한 계정이 «더는 안 보인다» 고 하면 닫는다.
        //   · 알려진 대가: 한 제공자의 «전부» 목록이 그 사람이 다른 제공자로만 본 줄까지 지운다. 두 제공자가 서로 다른 외부 계정 ·
        //     워크스페이스에 붙어 있으면 잘못 지우고, 그때 자료가 닫히며 좁아진 지식은 다시 넓어지지 않는다. 잘못 지운 줄은 그 제공자의
        //     다음 목록 실행이 다시 세운다. 다른 워크스페이스로 보이는 목록의 «전부» 를 무시하는 겹침 검사(설계 §5)는 저장 단계와 함께 놓는다.
        const left = await dataStores.brain(client).query(
          `DELETE FROM collect_unit_member m USING collect_unit u
            WHERE m.unit_id = u.id AND m.member_id = $1 AND u.app = $2 AND u.instance = $3
              AND m.via IN ('listing', 'split')
              AND NOT (u.ref = ANY($4::text[]))
          RETURNING m.unit_id, m.verified_at`, [member, app, instance, allowed.map((i) => i.ref)]);
        res.left = left.rows.length;
        for (const r of left.rows as any[]) if (r.verified_at != null) touched.add(Number(r.unit_id));
      }
      res.audience_changed = await syncUnitAudience(client, [...touched], ctx);
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  };
  try { await run(); }
  catch (e) {
    if ((e as { code?: string })?.code !== "40P01") throw e;
    //  교착(다른 목록과 겹친 행) — 정렬로 드물지만 한 번 더 한다(목록 반영은 멱등이다).
    Object.assign(res, { created: 0, joined: 0, seen: 0, verified: 0, left: 0, audience_changed: 0 });
    await run();
  }
  if (res.created || res.joined || res.left || res.refused.length || res.verified) {
    await auditOrgContent("collect_unit", `${app}:${instance}`, "listing", null,
      { member, app, instance, verified, complete: !!input.complete && !res.complete_ignored,
        created: res.created, joined: res.joined, left: res.left, refused: res.refused.length,
        ...(provider === "claude" ? {} : { provider }) },
      ctx).catch(() => undefined);
  }
  return res;
}

// ── 실행 결과 → 담당 건강 → «다시 로그인» 알림 ──────────────────────────────

/** 같은 끊김을 다시 울리지 않는 간격 — notified_at 이 끊김 한 번에 한 번을 보장하고, 이건 앱 알림 층의 겹 방어다. */
const NOTICE_COOLDOWN_MS = 12 * 60 * 60_000;

type NotifyFn = (input: {
  appId: string; memberId: string; title: string; body: string; href: string; dedupe_key: string; cooldownMs: number;
}) => Promise<{ ok: boolean; denial?: string }>;

/** (순수) «다시 로그인» 알림 한 건의 모양. connectorLabel = 사람에게 보일 커넥터 이름(단위에 적힌 그대로). provider 를 생략하면 claude. */
export function collectNotice(
  t: Pick<NoticeTarget, "kind" | "connector" | "plan">, unitNames: readonly string[], connectorLabel?: string | null, provider: CollectProvider = "claude",
): { title: string; body: string; href: string; dedupe_key: string } {
  const shown = unitNames.slice(0, 3).join(", ") + (unitNames.length > 3 ? ` 외 ${unitNames.length - 3}개` : "");
  if (t.plan) {
    const ai = provider === "chatgpt" ? "ChatGPT" : "Claude";
    return {
      title: `${ai} 구독을 쓸 수 없어 수집이 멈췄어요`,
      body: `${shown} 수집을 맡은 내 ${ai} 구독을 쓸 수 없어요. 대신 모을 수 있는 사람이 없어 멈춰 있어요. ${PLAN_FIX}`,
      href: HEADLESS_NOTICE_HREF, dedupe_key: `collect-unit:${provider}:plan`,
    };
  }
  if (provider === "chatgpt") {
    //  (#6533) ChatGPT 쌍의 끊김 — 고칠 곳이 다르다(로그인은 내 AI 계정의 ChatGPT · 앱은 ChatGPT 의 앱 설정). 중복 막기 키도 Claude 와 나눈다.
    if (t.kind === "login") {
      return {
        title: "ChatGPT 로그인이 끊겨 수집이 멈췄어요",
        body: `${shown} 수집을 맡은 내 ChatGPT 로그인이 끊겼어요. 대신 모을 수 있는 사람이 없어 멈춰 있어요. 내 AI 계정에서 ChatGPT 에 다시 로그인해 주세요.`,
        href: HEADLESS_NOTICE_HREF, dedupe_key: "collect-unit:chatgpt:login",
      };
    }
    const app = connectorLabel || t.connector;
    return {
      title: `ChatGPT 에서 ${app} 연결이 필요해요`,
      body: `${shown} 수집에 쓰는 내 ChatGPT 계정에 ${app} 앱이 연결돼 있지 않아요(연결이 끊겼을 수도 있어요). 대신 모을 수 있는 사람이 없어 멈춰 있어요. ChatGPT 의 앱 설정에서 ${app} 를 다시 연결해 주세요.`,
      href: HEADLESS_NOTICE_HREF, dedupe_key: `collect-unit:chatgpt:connector:${connectorKey(t.connector)}`,
    };
  }
  if (t.kind === "login") {
    return {
      title: "Claude 로그인이 끊겨 수집이 멈췄어요",
      body: `${shown} 수집을 맡은 내 Claude 로그인이 끊겼어요. 대신 모을 수 있는 사람이 없어 멈춰 있어요. 내 AI 계정에서 Claude 에 다시 로그인해 주세요.`,
      href: HEADLESS_NOTICE_HREF,
      dedupe_key: "collect-unit:login",
    };
  }
  const name = connectorLabel || t.connector;
  return {
    title: `Claude 에서 ${name} 연결이 필요해요`,
    body: `${shown} 수집에 쓰는 내 Claude 계정에서 ${name} 커넥터가 연결돼 있지 않아요(로그인이 끊겼을 수도 있어요). 대신 모을 수 있는 사람이 없어 멈춰 있어요. claude.ai 의 커넥터 설정에서 ${name} 를 다시 연결해 주세요.`,
    href: HEADLESS_NOTICE_HREF,
    dedupe_key: `collect-unit:connector:${connectorKey(t.connector)}`,
  };
}

/**
 * 건강 칸 하나를 바꾼다. at = 그 결과가 난 시각(실행이 끝난 시각) — 그 칸이 이미 더 나중 결과로 바뀌었으면 손대지 않는다
 *  (게이트웨이 재기동 뒤 옛 실행을 다시 읽어 «끊김» 이 나중의 «정상» 을 덮지 않게). 같은 실행은 두 번 반영하지 않는다.
 */
async function setHealth(q: Q, member: string, provider: CollectProvider, change: HealthChange, runId: string | null, at: Date): Promise<void> {
  //  (#5999) 칸의 키에 제공자가 실린다 — ChatGPT 판의 결과가 그 사람의 Claude 줄을 바꾸지 않는다(반대도). Claude 키는 종전 그대로다.
  const conn = healthKey(provider, change.connector);
  const prev = (await q.query(
    `SELECT state, fails, last_run_id, updated_at FROM collect_assignee_state WHERE member_id=$1 AND connector=$2`, [member, conn])).rows[0] as
    { state: string; fails: number; last_run_id: string | null; updated_at: Date } | undefined;
  if (runId && prev?.last_run_id === runId) return;
  if (prev && new Date(prev.updated_at).getTime() > at.getTime()) return;
  if (change.state === "ok") {
    if (!prev) return;                                            // 끊긴 적 없는 칸은 만들지 않는다
    await dataStores.brain(q).query(
      `UPDATE collect_assignee_state SET state='ok', reason=NULL, fails=0, retry_at=NULL, notified_at=NULL,
              since = CASE WHEN state <> 'ok' THEN $3 ELSE since END, last_run_id=$4, updated_at=$3
        WHERE member_id=$1 AND connector=$2`, [member, conn, at, runId]);
    return;
  }
  const same = prev?.state === change.state;
  const fails = same ? Number(prev!.fails) + 1 : 1;
  const retryAt = new Date(at.getTime() + retryDelayMs(change.state, fails));
  await dataStores.brain(q).query(
    `INSERT INTO collect_assignee_state(member_id, connector, state, reason, since, retry_at, fails, last_run_id, notified_at, updated_at)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,NULL,$5)
     ON CONFLICT (tenant_id, member_id, connector) DO UPDATE SET
        state=EXCLUDED.state, reason=EXCLUDED.reason, retry_at=EXCLUDED.retry_at, fails=EXCLUDED.fails,
        last_run_id=EXCLUDED.last_run_id, updated_at=EXCLUDED.updated_at,
        since = CASE WHEN collect_assignee_state.state = EXCLUDED.state THEN collect_assignee_state.since ELSE EXCLUDED.since END,
        notified_at = CASE WHEN collect_assignee_state.state = EXCLUDED.state THEN collect_assignee_state.notified_at ELSE NULL END`,
    [member, conn, change.state, change.reason, at, retryAt, fails, runId]);
}

/**
 * 멈춘 단위(아무도 못 메우는 단위)의 볼 사람에게 «다시 로그인» 을 알린다. **던지지 않는다**(호출부는 실행 정리 중이다).
 *  대상 고르기는 unit-plan.noticeTargets — 볼 사람이 한 명뿐이면 그 사람, 여럿이 다 끊겼으면 우선순위가 가장 높은 사람.
 *  알림이 실제로 나갔을 때만 «이번 끊김에 알렸다» 를 적는다 — 못 나갔는데 적으면 그 끊김 동안 사람이 영영 모른다.
 *  provider = 방금 끝난 판의 제공자 — 그 제공자의 끊김만 알린다(noticeTargets). 생략하면 claude.
 */
export async function notifyStalledUnits(
  memberScope: readonly string[] | null, notify?: NotifyFn, now = Date.now(), provider: CollectProvider = "claude",
): Promise<number> {
  try {
    const units = memberScope && memberScope.length
      ? await loadUnits(itemsPool, `u.state='active' AND EXISTS (SELECT 1 FROM collect_unit_member x WHERE x.unit_id=u.id AND x.member_id = ANY($1::text[]))`, [memberScope])
      : await loadUnits(itemsPool, `u.state='active'`);
    if (!units.length) return 0;
    const { plans, idx } = await planUnits(units, itemsPool, now);
    const targets = noticeTargets([...plans.values()], idx, provider);
    if (!targets.length) return 0;
    const send: NotifyFn = notify ?? (async (i) => (await import("../../apps/notify.js")).notifyMember(i));
    const byId = new Map(units.map((u) => [u.id, u]));
    let sent = 0;
    for (const t of targets) {
      const us = t.unit_ids.map((id) => byId.get(id)).filter((u): u is UnitRow => !!u);
      const names = us.map((u) => u.name || u.ref);
      const label = us.find((u) => u.connector)?.connector ?? (us[0] ? connectorOfApp(us[0].app) : null);
      const n = collectNotice(t, names, label, provider);
      let r: { ok: boolean; denial?: string };
      try { r = await send({ appId: HEADLESS_NOTICE_APP, memberId: t.member_id, ...n, cooldownMs: NOTICE_COOLDOWN_MS }); }
      catch (e) { r = { ok: false, denial: (e as Error)?.message }; }
      if (!r.ok) {
        logger.warn({ member: t.member_id, kind: t.kind, denial: r.denial }, "[collect-unit] «다시 로그인» 알림을 못 보냈다 — 다음 실행 결과에서 다시 보낸다");
        continue;
      }
      //  GREATEST — 끊김 시각(since)은 그 사람 컨테이너 시계(실행이 끝난 시각)라 게이트웨이 시계보다 조금 앞설 수 있다.
      //   «이번 끊김에 알렸다(notified_at ≥ since)» 가 시계 차이로 거짓이 되어 매 결과마다 다시 알리지 않게.
      //  (#5999) 알림 대상은 그 제공자의 줄에서 나온다(unit-plan.noticeTargets) — 표시도 그 줄에 한다.
      await dataStores.brain(itemsPool).query(
        `UPDATE collect_assignee_state SET notified_at = GREATEST($3::timestamptz, since) WHERE member_id=$1 AND connector=$2`,
        [t.member_id, healthKey(provider, t.kind === "login" ? ANY_CONNECTOR : t.connector), new Date(now)]);
      sent++;
    }
    return sent;
  } catch (e) {
    logger.warn({ err: (e as Error)?.message }, "[collect-unit] 멈춘 단위 알림 실패 — 다음 실행 결과에서 다시 본다");
    return 0;
  }
}

/**
 * 수집 실행 한 판의 결과로 담당 건강을 바꾼다(T11 collect-run 이 실행이 끝나면 부른다). **던지지 않는다.**
 *  로그인 끊김·커넥터 끊김·한도 초과면 그 사람을 건너뛰게 되어 다음 후보가 이어받고, 아무도 못 메우는 단위가 생기면
 *  그 단위의 볼 사람에게 알린다. 정상이면 끊김 기록을 지워 1순위가 다시 담당이 된다.
 *  at = 실행이 끝난 시각(exit.endedAt) — 없으면 지금.
 *  (#5999) provider = 그 판의 제공자(실행 기록의 계획에 적힌 값 — run-provider.ts). 그 제공자의 건강 줄만 바꾼다. 생략하면 claude
 *   (이 축이 생기기 전부터 부르던 자리가 그대로 돌게). 모르는 값이면 아무것도 바꾸지 않는다 — claude 로 접으면 남의 줄을 바꾼다.
 */
export async function recordCollectOutcome(input: {
  member: string; runId?: string | null; exit: CollectRunExit | null; summary: (CollectRunSummary & { apps?: string[] | null }) | null;
  requested?: readonly string[] | null; at?: Date | string | null; notify?: NotifyFn; now?: number;
  provider?: CollectProvider | null;
}): Promise<{ changes: HealthChange[]; notified: number }> {
  const member = String(input.member || "").trim();
  if (!member) return { changes: [], notified: 0 };
  const provider = collectProviderOf(input.provider);
  if (!provider) {
    logger.warn({ member, runId: input.runId ?? null }, "[collect-unit] 실행 결과의 제공자를 모른다 — 담당 건강은 그대로");
    return { changes: [], notified: 0 };
  }
  try {
    const verdict = classifyCollectRun({
      exit: input.exit, summary: input.summary,
      requested: input.requested ?? input.summary?.apps ?? [],
    });
    if (!verdict.changes.length) return { changes: [], notified: 0 };
    const nowMs = input.now ?? Date.now();
    const atRaw = input.at ? new Date(input.at) : null;
    const at = atRaw && Number.isFinite(atRaw.getTime()) ? atRaw : new Date(nowMs);
    for (const c of verdict.changes) await setHealth(itemsPool, member, provider, c, input.runId ?? null, at);
    //  (#5999 · #6533) 그 제공자의 끊김만 알린다 — 다른 제공자의 판이 끝났다고 Claude 끊김 알림을 띄우거나 그 줄에 «알렸다» 를 적지 않는다.
    const notified = verdict.changes.some((c) => c.state !== "ok") ? await notifyStalledUnits([member], input.notify, nowMs, provider) : 0;
    return { changes: verdict.changes, notified };
  } catch (e) {
    logger.warn({ member, err: (e as Error)?.message }, "[collect-unit] 실행 결과 반영 실패 — 담당 건강은 그대로");
    return { changes: [], notified: 0 };
  }
}

/**
 * 다시 연결된 것을 본 쪽(T6 커넥터 상태 · [로그인했어요] 확인)이 부른다 — 끊김 기록을 지워 그 사람이 다시 후보 줄에 선다.
 *  (#5999) 그 제공자의 줄만 되살린다. 생략하면 claude — 지금 부르는 두 자리(Claude 커넥터 확인 · Claude [로그인했어요])가 본 것이 Claude 다.
 */
export async function markAssigneeHealthy(member: string, connector: string = ANY_CONNECTOR, provider: CollectProvider = "claude"): Promise<void> {
  if (!member) return;
  await setHealth(itemsPool, member, provider, { connector, state: "ok", reason: null }, null, new Date());
}

// ── 조회 · 수정 · 쪼개기(리브·화면) ─────────────────────────────────────────

/** 다 보는 사람(확인된 볼 수 있는 구성원 · 수집기 단위의 관리자)의 한 줄. */
export interface UnitView extends Omit<UnitRow, "members" | "sched"> {
  access: "full";
  /** #4744 주기 판정의 겉 — 마지막 판정(주기 뒤 · 곧바로 · 물러섬) · 연달아 진척 없는 판 수. 판정 재료(표본)는 싣지 않는다. */
  schedule: { why: string | null; fails: number; at: string | null };
  candidates: Array<{ member_id: string; priority: number; via: string; seen_at: string; verified: boolean; active: boolean; health: AssigneeState; retry_at: string | null }>;
  assignee: UnitPlan["assignee"];
  assignee_reason: UnitPlan["reason"];
}
/**
 * 일부만 보는 사람의 한 줄 — 수집기 단위의 다른 구성원 · 신고만 한 본인. 후보 줄·건강·설명·메타·읽은 위치는 없다.
 *  비공개 대화(private_channel·group_dm·dm·mailbox)는 이름도 뺀다(신고한 본인에게는 자기가 적은 이름이라 보인다).
 */
export interface UnitCoarseView {
  access: "coarse";
  id: number; app: string; kind: UnitKind; name: string | null; route: CollectRoute; state: UnitState; visibility: UnitVisibility;
  assignee_kind: "collector" | "member" | null; assignee_reason: UnitPlan["reason"]; candidate_count: number;
  /** 신고만 한 본인이면 그 자리(확인되면 다 보인다). */
  mine: { verified: false; priority: number } | null;
}

const PRIVATE_KINDS: ReadonlySet<string> = new Set(["private_channel", "group_dm", "dm", "mailbox"]);

function viewOf(u: UnitRow, plan: UnitPlan, idx: HealthIndex): UnitView {
  const { members, sched, ...rest } = u;
  const connector = u.connector ?? connectorOfApp(u.app);
  return {
    ...rest, access: "full",
    schedule: {
      why: typeof sched.why === "string" ? sched.why : null,
      fails: Number.isFinite(Number(sched.fails)) ? Number(sched.fails) : 0,
      at: typeof sched.at === "string" ? sched.at : null,
    },
    candidates: members.map((m) => {
      //  (#5999) 이 표시는 아직 그 사람의 Claude 줄만 보인다 — 담당 판정은 제공자를 보지만(planUnit), 후보 줄에 제공자를 나눠 보이는 것은
      //   표면의 모양이 바뀌는 일이라 ChatGPT 길의 화면 · 도구와 함께 놓는다.
      const h = [healthRowOf(idx, m.member_id, "claude", ANY_CONNECTOR), healthRowOf(idx, m.member_id, "claude", connector)]
        .find((x) => x && x.state !== "ok");
      return {
        member_id: m.member_id, priority: m.priority, via: m.via, seen_at: m.seen_at, verified: m.verified, active: m.active,
        health: h?.state ?? "ok", retry_at: h?.retry_at != null ? new Date(h.retry_at).toISOString() : null,
      };
    }),
    assignee: plan.assignee, assignee_reason: plan.reason,
  };
}

function coarseOf(u: UnitRow, plan: UnitPlan, member: string): UnitCoarseView {
  const me = u.members.find((m) => m.member_id === member && !m.verified);
  return {
    access: "coarse", id: u.id, app: u.app, kind: u.kind, name: PRIVATE_KINDS.has(u.kind) && !me ? null : u.name,
    route: u.route, state: u.state, visibility: u.visibility, assignee_kind: plan.assignee?.kind ?? null, assignee_reason: plan.reason,
    candidate_count: u.members.length, mine: me ? { verified: false, priority: me.priority } : null,
  };
}

export interface Actor { member: string; isAdmin: boolean }

/**
 * 이 사람에게 보이는 단위 — unit-plan.unitAccess: 다 보이는 것(full)과 일부만 보이는 것(coarse). 못 보는 단위는 관리자에게 개수만.
 *  SQL 에서 먼저 거른다(수집기 경로이거나 이 사람이 후보인 단위) — 워크스페이스 전체를 읽어 JS 로 거르지 않는다.
 */
export async function listUnitsFor(actor: Actor, f: { app?: string | null; state?: string | null; mine?: boolean } = {}): Promise<{
  units: Array<UnitView | UnitCoarseView>; hidden: number;
  /** 이 워크스페이스가 자료 공개범위를 적용하나 — false 면 단위에 무엇을 골라도 모은 자료가 모두에게 보인다(수집 전 검토에서 리브가 알린다). */
  visibility_enforced: boolean;
}> {
  const params: unknown[] = [actor.member];
  const where: string[] = [`(u.route IN ('lively_collector','liv_direct') OR EXISTS (SELECT 1 FROM collect_unit_member x WHERE x.unit_id = u.id AND x.member_id = $1))`];
  if (f.app) { params.push(normalizeAppKey(f.app)); where.push(`u.app = $${params.length}`); }
  if (f.state) {
    if (!(UNIT_STATES as readonly string[]).includes(f.state)) throw new UnitError(400, `state 는 ${UNIT_STATES.join("·")} 중 하나입니다`);
    params.push(f.state); where.push(`u.state = $${params.length}`);
  }
  const units = await loadUnits(itemsPool, where.join(" AND "), params);
  const { plans, idx } = await planUnits(units);
  let views: Array<UnitView | UnitCoarseView> = [];
  for (const u of units) {
    const a = unitAccess(accessInput(u), actor.member, actor.isAdmin);
    if (a === "full") views.push(viewOf(u, plans.get(u.id)!, idx));
    else if (a === "coarse") views.push(coarseOf(u, plans.get(u.id)!, actor.member));
  }
  if (f.mine) views = views.filter((v) => v.access === "full" && v.assignee?.kind === "member" && v.assignee.member_id === actor.member);
  let hidden = 0;
  if (actor.isAdmin) {
    const h = await itemsPool.query(
      `SELECT count(*)::int AS n FROM collect_unit u
        WHERE u.route = 'member_ai' AND NOT EXISTS (SELECT 1 FROM collect_unit_member x WHERE x.unit_id = u.id AND x.member_id = $1)`, [actor.member]);
    hidden = Number(h.rows[0]?.n ?? 0);
  }
  return { units: views, hidden, visibility_enforced: await axisOn("source") };
}

export interface UnitPatch {
  state?: UnitState; interval_sec?: number | null; description?: string | null;
  meta?: Record<string, unknown> | null; priorities?: string[]; route?: CollectRoute; name?: string | null;
  /** 공개범위 — 나만(me: 바꾸는 사람이 주인)·볼 수 있는 사람만(viewers)·모두(all). 바꾸면 이미 모은 자료도 다시 맞춘다. */
  visibility?: UnitVisibility;
  /** 넓히기(나만 → 볼 수 있는 사람만 → 모두)로 이미 모은 자료가 더 많은 사람에게 열릴 때 — 사람에게 확인받았다는 표시. 없으면 409. */
  confirm?: boolean;
}

/** 이 사람이 이 단위를 고칠 수 있나 — 못 보면 404(없는 단위로 답한다) · 보지만 못 고치면 403. 통과하면 그 단위를 돌려준다. */
function assertCanEdit(u: UnitRow | null, id: number, actor: Actor): UnitRow {
  if (!u || unitAccess(accessInput(u), actor.member, actor.isAdmin) !== "full") throw new UnitError(404, `수집 단위 #${id} 가 없습니다`);
  if (!canEditUnit(accessInput(u), actor.member, actor.isAdmin)) {
    throw new UnitError(403, "이 단위를 고칠 권한이 없습니다 — 수집기 단위는 관리자 또는 확인된 볼 수 있는 구성원, 그 밖은 확인된 볼 수 있는 구성원만");
  }
  return u;
}

const VIS_AUDIENCE_LABEL: Record<UnitVisibility, string> = {
  me: "정한 사람 한 명", viewers: "이 단위를 볼 수 있는 것이 확인된 구성원", all: "워크스페이스 전원",
};

/** 리브·사람이 단위를 고친다 — 상태(모을지)·공개범위·주기·설명·메타데이터·후보 순서·경로. 권한은 unit-plan.canEditUnit · 경로는 관리자만 ·
 *  «나만» 단위의 공개범위는 정한 사람만(unit-plan.visibilityChangeError) · 이미 모은 자료를 넓히면 confirm 이 있어야 한다.
 *  단위 행을 먼저 잡고(FOR UPDATE) **잡은 뒤의 최신 행으로** 권한·공개범위를 판정한다 — 판정과 쓰기 사이에 남이 공개범위·주인을 바꿔
 *  «나만» 단위를 주인 아닌 사람이 넓히는 틈을 막고(리뷰 2026-10-16 B3), 진행 중인 저장(FOR SHARE)과 줄을 세운다(B1). */
export async function updateUnit(id: number, patch: UnitPatch, actor: Actor, ctx?: WriteCtx): Promise<UnitView> {
  //  값 모양은 잠그기 전에 본다.
  if (patch.route != null && !(COLLECT_ROUTES as readonly string[]).includes(patch.route)) throw new UnitError(400, `route 는 ${COLLECT_ROUTES.join("·")} 중 하나입니다`);
  if (patch.state != null && !(UNIT_STATES as readonly string[]).includes(patch.state)) throw new UnitError(400, `state 는 ${UNIT_STATES.join("·")} 중 하나입니다`);
  if (patch.visibility != null && !(UNIT_VISIBILITIES as readonly string[]).includes(patch.visibility)) {
    throw new UnitError(400, `visibility 는 ${UNIT_VISIBILITIES.join("·")} 중 하나입니다`);
  }
  if (patch.interval_sec != null && !(Number.isInteger(patch.interval_sec) && patch.interval_sec >= 60 && patch.interval_sec <= 30 * 86400)) {
    throw new UnitError(400, "interval_sec 는 60~2592000 초입니다");
  }
  //  #4744 활동량(meta.activity)은 서버가 수집 판마다 잰다(unit-schedule.noteUnitRead) — 작성자를 하나로 두려고 고치기 입력에서는 뺀다.
  if (patch.meta && Object.prototype.hasOwnProperty.call(patch.meta, "activity")) {
    const { activity: _measured, ...rest } = patch.meta;
    patch = { ...patch, meta: Object.keys(rest).length ? rest : null };
  }
  //  잠그기 전에 한 번 거른다 — 단위를 못 보거나 못 고치는 사람은 잠금을 기다리지 않고 바로 404/403 이다(남의 단위 id 를 돌려
  //   진행 중인 저장을 막거나 연결을 붙들지 못하게 · 재검토 N-a). 통과한 호출만 잠근 뒤 최신 행으로 같은 판정을 다시 한다.
  assertCanEdit(await getUnit(id), id, actor);
  let before: Record<string, unknown> = {};
  let textBefore: string | null = null;   // #4744 설명 벡터의 글(고치기 전)
  const client = await itemsPool.connect();
  try {
    await client.query("BEGIN");
    const got = await client.query(`SELECT id FROM collect_unit WHERE id=$1 FOR UPDATE`, [id]);
    const u = assertCanEdit(got.rows.length ? await getUnit(id, client) : null, id, actor);
    textBefore = unitEmbeddingText(u);
    const viewers = u.members.map((m) => m.member_id);
    //  경로를 바꾸면 누가 모으나가 바뀐다(수집기는 제 설정대로 따로 돈다 — 구성원 경로로 돌리면 둘이 겹쳐 모은다).
    if (patch.route != null && patch.route !== u.route && !actor.isAdmin) throw new UnitError(403, "수집 경로는 관리자만 바꿀 수 있습니다");
    if (patch.priorities) {
      const extra = patch.priorities.filter((m) => !viewers.includes(m));
      if (extra.length) throw new UnitError(400, `후보 순서에 이 단위를 볼 수 없는 구성원이 있습니다: ${extra.join(", ")}`);
    }
    const next = patch.visibility;
    const visChanged = next != null && (next !== u.visibility || (next === "me" && u.owner_member !== actor.member));
    if (visChanged) {
      const err = visibilityChangeError({ ...accessInput(u), visibility: u.visibility, owner: u.owner_member }, next, actor.member, actor.isAdmin);
      if (err) throw new UnitError(403, err);
      //  넓히기는 이미 모은 자료를 소급해 연다 — 도구 호출 한 번으로 일어나지 않게 사람의 확인을 받는다(축 끄기와 같은 결 · 리뷰 N5).
      if (isWidening(u.visibility, next) && patch.confirm !== true) {
        const n = Number((await client.query(`SELECT count(*)::int AS n FROM collect_unit_source WHERE unit_id=$1 AND audience`, [id])).rows[0].n);
        if (n > 0) {
          throw new UnitError(409, `이미 모은 자료 ${n}건이 ${VIS_AUDIENCE_LABEL[next]}에게 열립니다 — 사람에게 확인받은 뒤 confirm:true 로 다시 보내세요`);
        }
      }
    }
    before = { state: u.state, visibility: u.visibility, owner_member: u.owner_member, interval_sec: u.interval_sec, interval_auto: u.interval_auto, description: u.description, route: u.route, priorities: viewers };
    //  #4744 주기 — 값을 주면 그 값으로 고정(빈도가 더는 안 바꾼다), null 이면 다시 자동(최근 14일 글 빈도로 지금 바로 다시 맞춘다).
    //   다음 확인 시각은 «읽은 시각 + 새 주기» 로 옮긴다(아직 안 읽은 단위는 그대로 곧바로다). 모으기로 새로 켠 단위는 다음 틱에 곧바로.
    const ivSet = patch.interval_sec !== undefined;
    const ivAuto = ivSet ? patch.interval_sec === null : null;
    //   표본(sched.hist)은 단위 조회 칸에서 뺐다(판마다 쌓여 무겁다 — 목록·틱은 안 쓴다) — 자동으로 되돌릴 때만 따로 읽는다.
    const hist = ivAuto ? (await client.query(`SELECT sched->'hist' AS hist FROM collect_unit WHERE id = $1`, [id])).rows[0]?.hist : null;
    const ivVal = !ivSet ? null : patch.interval_sec ?? effectiveIntervalSec({ interval_sec: null, interval_auto: true }, hist, Math.floor(Date.now() / 1000));
    await dataStores.brain(client).query(
      `UPDATE collect_unit SET
          state = COALESCE($2, state),
          interval_sec = CASE WHEN $3::boolean THEN $4::int ELSE interval_sec END,
          interval_auto = CASE WHEN $3::boolean THEN $12::boolean ELSE interval_auto END,
          next_at = CASE WHEN $2::text = 'active' AND state <> 'active' THEN NULL
                         WHEN $3::boolean AND read_at IS NOT NULL THEN read_at + make_interval(secs => $4::int)
                         ELSE next_at END,
          description = CASE WHEN $5::boolean THEN $6 ELSE description END,
          meta = CASE WHEN $7::jsonb IS NULL THEN meta ELSE meta || $7::jsonb END,
          route = COALESCE($8, route),
          name = CASE WHEN $9::boolean THEN $10 ELSE name END,
          updated_at = now(), updated_by = $11
        WHERE id = $1`,
      [id, patch.state ?? null,
        ivSet, ivVal,
        patch.description !== undefined, patch.description == null ? null : String(patch.description).slice(0, 4000),
        patch.meta == null ? null : JSON.stringify(patch.meta),
        patch.route ?? null,
        patch.name !== undefined, patch.name == null ? null : String(patch.name).slice(0, 200),
        actor.member, ivAuto]);
    if (patch.priorities?.length) {
      //  준 순서대로 10·20·30… — 빠진 후보는 그 뒤에 원래 순서로 남는다(확인된 사람이 먼저인 규칙은 판정이 따로 지킨다).
      const rest = viewers.filter((m) => !patch.priorities!.includes(m));
      const order = [...patch.priorities, ...rest];
      for (let i = 0; i < order.length; i++) {
        await dataStores.brain(client).query(`UPDATE collect_unit_member SET priority=$3 WHERE unit_id=$1 AND member_id=$2`, [id, order[i], (i + 1) * 10]);
      }
    }
    if (visChanged) {
      await dataStores.brain(client).query(`UPDATE collect_unit SET visibility=$2, owner_member=$3 WHERE id=$1`, [id, next, next === "me" ? actor.member : null]);
      //  이미 모은 자료도 새 공개범위로 — 같은 트랜잭션이라 좁힌 순간 빠진 사람이 계속 보는 틈이 없다.
      //  그 자료로 이미 증류한 지식도 같은 트랜잭션에서 좁혀진다(applySourceAudience → reconcileDerivedVisibility · #4824).
      //  넓히기(모두로)는 지식에 따라가지 않는다 — 지식 넓히기는 사람 몫이다.
      await syncUnitAudience(client, [id], ctx);
    }
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
  const after = (await getUnit(id))!;
  //  #4744 설명 벡터 — 임베딩할 글(앱·종류 · 이름 · 설명 · 연결된 맥락)이 **실제로 바뀌었을 때만** 벡터를 비워 임베딩 대기로 돌린다
  //   (embedding-backfill 의 «입력 글이 바뀐 경우에만» 계약 · 리브가 판마다 같은 값을 다시 써도 벡터가 비지 않게). 기다리지 않는다.
  if (textBefore != null && unitEmbeddingText(after) !== textBefore) {
    void import("../../v6/embedding-backfill.js").then((m) => m.markEmbeddingPending(m.COLLECT_UNIT_TARGET, id)).catch(() => undefined);
  }
  await auditOrgContent("collect_unit", String(id), "update", before,
    { state: after.state, visibility: after.visibility, owner_member: after.owner_member, interval_sec: after.interval_sec, interval_auto: after.interval_auto,
      description: after.description, route: after.route, priorities: after.members.map((m) => m.member_id) },
    ctx).catch(() => undefined);
  const { plans, idx } = await planUnits([after]);
  return viewOf(after, plans.get(id)!, idx);
}

/**
 * 단위 쪼개기 — 볼 수 있는 범위가 사람마다 다르면 «같은 사람들이 같은 내용을 보는 묶음» 으로 나눈다(설계 §2).
 *  쪼개기는 **좁히기만** 한다: 자식의 볼 수 있는 구성원은 부모의 볼 수 있는 구성원 안에서만(넓히면 남의 자료가 열린다).
 *  자식은 부모와 같은 앱·인스턴스·경로·상태로 생기고, 부모를 읽을 때는 자식 ref 를 건너뛴다(listAssignedUnits.exclude_refs).
 *  이미 있는 단위를 자식으로 데려오려면: 그 단위를 다 볼 수 있고 고칠 수 있어야 하며, 다른 부모가 없고, 그 구성원이 부모 안이어야 한다
 *   (아니면 남의 단위를 데려와 옛 부모의 넓은 대상이 그 그릇을 다시 모으게 된다 — 리뷰 2026-10-16).
 *  자식의 구성원은 부모에서의 «확인됨» 을 그대로 물려받는다.
 */
export async function splitUnit(
  parentId: number, children: ReadonlyArray<{ ref?: unknown; name?: unknown; kind?: unknown; viewers?: readonly string[] }>,
  actor: Actor, ctx?: WriteCtx,
): Promise<UnitView[]> {
  const p = await getUnit(parentId);
  if (!p || unitAccess(accessInput(p), actor.member, actor.isAdmin) !== "full") throw new UnitError(404, `수집 단위 #${parentId} 가 없습니다`);
  if (!canEditUnit(accessInput(p), actor.member, actor.isAdmin)) throw new UnitError(403, "이 단위를 쪼갤 권한이 없습니다");
  const parentViewers = p.members.map((m) => m.member_id);
  const items = normalizeListing(children).map((it) => ({ ...it, ref: canonicalCoord(p.app, p.instance, it.ref).ref }));
  if (!items.length) throw new UnitError(400, "쪼갤 자식 단위(ref)를 하나 이상 주세요");
  const want = new Map<string, string[]>();
  children.forEach((c) => {
    const ref = canonicalCoord(p.app, p.instance, c?.ref).ref;
    if (ref) want.set(ref, [...new Set(Array.isArray(c?.viewers) ? c.viewers.map(String) : [])]);
  });
  const existing = new Map((await loadUnits(itemsPool, `u.app = $1 AND u.instance = $2 AND u.ref = ANY($3::text[])`,
    [p.app, p.instance, items.map((i) => i.ref)])).map((u) => [u.ref, u]));
  for (const it of items) {
    if (it.ref === p.ref) throw new UnitError(400, "자식 ref 가 부모와 같습니다");
    const over = splitOverreach(parentViewers, want.get(it.ref) ?? []);
    if (over.length) throw new UnitError(400, `자식 «${it.ref}» 에 부모 단위를 볼 수 없는 구성원이 있습니다: ${over.join(", ")} — 쪼개기는 좁히기만 합니다`);
    const ex = existing.get(it.ref);
    if (!ex) continue;
    if (unitAccess(accessInput(ex), actor.member, actor.isAdmin) !== "full" || !canEditUnit(accessInput(ex), actor.member, actor.isAdmin)) {
      throw new UnitError(404, `자식으로 데려올 단위 «${it.ref}» 가 없습니다`);
    }
    if (ex.parent_id != null && ex.parent_id !== p.id) throw new UnitError(400, `«${it.ref}» 는 이미 다른 단위(#${ex.parent_id})의 자식입니다`);
    if (ex.id === p.parent_id) throw new UnitError(400, `«${it.ref}» 이 이 단위의 부모입니다 — 고리를 만들 수 없습니다`);
    const exOver = splitOverreach(parentViewers, ex.members.map((m) => m.member_id));
    if (exOver.length) throw new UnitError(400, `«${it.ref}» 에 부모 단위를 볼 수 없는 구성원이 있습니다(${exOver.join(", ")}) — 자식이 될 수 없습니다`);
  }
  const ids: number[] = [];
  const client = await itemsPool.connect();
  try {
    await client.query("BEGIN");
    for (const it of items) {
      //  공개범위는 부모를 따른다. 다만 부모가 «나만» 인데 그 사람이 자식을 볼 수 없으면 «볼 수 있는 사람만» 으로(못 보는 사람의 것이 되지 않게).
      const kidViewers = want.get(it.ref) ?? [];
      const vis: UnitVisibility = p.visibility === "me" && (!p.owner_member || !kidViewers.includes(p.owner_member)) ? "viewers" : p.visibility;
      const r = await dataStores.brain(client).query(
        `INSERT INTO collect_unit(app, instance, ref, kind, name, parent_id, route, collector_id, connector, state, visibility, owner_member, updated_by)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         ON CONFLICT (tenant_id, app, instance, ref) DO UPDATE SET parent_id = EXCLUDED.parent_id, updated_at = now(), updated_by = EXCLUDED.updated_by
         RETURNING id, (xmax = 0) AS created`,
        [p.app, p.instance, it.ref, it.kind === "other" ? p.kind : it.kind, it.name, p.id, p.route, p.collector_id, p.connector, p.state,
          vis, vis === "me" ? p.owner_member : null, actor.member]);
      const cid = Number(r.rows[0].id);
      ids.push(cid);
      //  이미 있던 단위는 그 구성원(목록이 확인한 사실)을 건드리지 않는다 — 부모만 잇는다.
      if (!r.rows[0].created) continue;
      for (const m of want.get(it.ref) ?? []) {
        const pm = p.members.find((x) => x.member_id === m);
        //  (#5999) 본 제공자도 부모 줄에서 물려받는다 — 자식은 부모의 한 조각이라, 그 사람이 부모를 본 계정으로 자식도 본다.
        await dataStores.brain(client).query(
          `INSERT INTO collect_unit_member(unit_id, member_id, priority, via, verified_at, seen_via) VALUES($1,$2,$3,'split',$4,$5::text[])
           ON CONFLICT (unit_id, member_id) DO NOTHING`, [cid, m, pm?.priority ?? 100, pm?.verified_at ?? null, pm?.seen_via ?? ["claude"]]);
      }
    }
    await syncUnitAudience(client, ids, ctx);
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
  await auditOrgContent("collect_unit", String(parentId), "split", null, { children: ids }, ctx).catch(() => undefined);
  const units = await loadUnits(itemsPool, `u.id = ANY($1::int[])`, [ids]);
  const { plans, idx } = await planUnits(units);
  return units.filter((u) => unitAccess(accessInput(u), actor.member, actor.isAdmin) === "full").map((u) => viewOf(u, plans.get(u.id)!, idx));
}

// ── 라이블리 수집기 → 단위 이관 ─────────────────────────────────────────────

/** 자료(source)로 들어오고 그릇(채널·저장소·팀·폴더·파일)이 있는 수집기 — 모인 그릇이 곧 단위다. */
export const CONTAINER_KIND: Record<string, UnitKind> = {
  slack: "channel", github: "repo", gitlab: "project", linear: "team", discord: "channel", gdrive: "folder", figma: "file",
};

export interface ReconcileResult {
  created: number; updated: number; rerouted: number; mailboxes: number; notion_roots: number; skipped_presets: string[];
}

const freshAt = new Map<string, number>();
const FRESH_MS = 6 * 3600_000;
const RETRY_MS = 10 * 60_000;

/**
 * 이관을 워크스페이스마다 6시간에 한 번 — 스케줄러 틱(scheduler/engine.ts, 워크스페이스 컨텍스트 안)이 부른다.
 *  읽기 경로(collect_units·listAssignedUnits)에서 부르지 않는다 — 읽기 도구가 쓰기를 하게 되고 첫 조회가 느려진다(리뷰 2026-10-16).
 *  실패하면 10분 뒤 다시.
 */
export async function ensureCollectorUnitsFresh(force = false): Promise<void> {
  const key = currentTenant()?.id ?? "_";
  const at = freshAt.get(key) ?? 0;
  if (!force && Date.now() - at < FRESH_MS) return;
  freshAt.set(key, Date.now());
  try { await syncCollectorUnits(); }
  catch (e) {
    freshAt.set(key, Date.now() - FRESH_MS + RETRY_MS);
    logger.warn({ err: (e as Error)?.message }, "[collect-unit] 수집기 단위 이관 실패 — 10분 뒤 다시 한다");
  }
}

/** (시험용) 게으른 이관 시각을 지운다. */
export function _resetCollectorUnitsFreshForTest(): void { freshAt.clear(); }

/**
 * 지금 수집기 설정을 단위로 풀어 등록한다(설계 §2 «이관», 태스크 #4742 10/15 범위 추가). 멱등이다.
 *  · 그릇이 있는 수집기(슬랙·GitHub·GitLab·Linear·Discord·Drive·Figma): 켜진 수집기의 범위 안에서 **실제로 모인 그릇**을
 *    단위로 만든다. 설정의 채널 목록은 대개 이름이라(슬랙) 이름만으로는 좌표(채널 id)를 모른다 — 모인 자료가 이름 ↔ id 를 잇는다.
 *    «비면 전부» 인 설정도 모인 그릇으로 풀린다. 구성원 경로로 모은 자료(단위가 공개범위를 정하는 자료)는 세지 않는다.
 *  · 메일함(Gmail·Outlook): 자격 주인의 메일 주소가 단위다. 주인은 그 단위의 확인된 볼 수 있는 구성원이다(서버가 아는 사실).
 *  · 노션: 지식으로 들어오므로 그릇 대신 맨 위 페이지(부모가 들어와 있지 않은 페이지)가 단위다.
 *  · 단위는 «수집 중(active)» · 경로 라이블리 수집기로 생긴다. 이미 구성원 경로로 있던 단위는 수집기 경로로 바뀐다(수집기 1순위).
 *    사람이 «모으지 않기(excluded)» 로 둔 단위는 그대로 둔다.
 */
export async function syncCollectorUnits(): Promise<ReconcileResult> {
  const res: ReconcileResult = { created: 0, updated: 0, rerouted: 0, mailboxes: 0, notion_roots: 0, skipped_presets: [] };
  const collectors = (await loadCollectors(itemsPool)).filter((c) => c.enabled);
  const presets = [...new Set(collectors.map((c) => c.preset))];
  const upsert = async (u: { app: string; instance: string; ref: string; kind: UnitKind; name: string | null; collector_id: number; last_at: unknown; owner?: string | null }): Promise<number> => {
    const c = canonicalCoord(u.app, u.instance, u.ref);
    //  공개범위는 처음 생길 때만 종류별 첫 제안으로(메일함 = 나만, 주인 = 수집기 자격 주인). 주인을 모르는 «나만» 은 «볼 수 있는 사람만» 으로.
    //   수집기가 모은 자료 자체는 수집기 쪽 정책을 따른다 — 이 칸은 수집기가 끊겨 구성원이 이어 모은 자료에만 쓰인다.
    const first = defaultVisibilityForKind(u.kind);
    const vis = first === "me" && !u.owner ? "viewers" : first;
    const r = await dataStores.brain(itemsPool).query(
      `INSERT INTO collect_unit(app, instance, ref, kind, name, route, collector_id, state, last_item_at, visibility, owner_member, updated_by)
       VALUES($1,$2,$3,$4,$5,'lively_collector',$6,'active',$7,$8,$9,'system:collect-unit-migrate')
       ON CONFLICT (tenant_id, app, instance, ref) DO UPDATE SET
          route = CASE WHEN collect_unit.route = 'member_ai' THEN 'lively_collector' ELSE collect_unit.route END,
          collector_id = CASE WHEN collect_unit.route = 'liv_direct' THEN collect_unit.collector_id ELSE EXCLUDED.collector_id END,
          state = CASE WHEN collect_unit.state = 'candidate' THEN 'active' ELSE collect_unit.state END,
          name = COALESCE(collect_unit.name, EXCLUDED.name),
          kind = CASE WHEN collect_unit.kind = 'other' THEN EXCLUDED.kind ELSE collect_unit.kind END,
          last_item_at = GREATEST(collect_unit.last_item_at, EXCLUDED.last_item_at),
          updated_at = CASE WHEN collect_unit.route = 'member_ai' OR collect_unit.collector_id IS DISTINCT FROM EXCLUDED.collector_id
                            THEN now() ELSE collect_unit.updated_at END
       RETURNING id, (xmax = 0) AS created`,
      [u.app, c.instance, c.ref, u.kind, u.name, u.collector_id, u.last_at ?? null, vis, vis === "me" ? (u.owner ?? null) : null]);
    const row = r.rows[0] as { id: number; created: boolean };
    if (row.created) res.created++; else res.updated++;
    //  (#5999) 인증 후보 줄에도 올린다 — 이 수집기가 이 단위를 읽는다는 사실(모인 자료 · 자격 주인)이 근거라 확인된 줄이다.
    await dataStores.brain(itemsPool).query(
      `INSERT INTO collect_unit_reader(unit_id, collector_id, verified_at) VALUES($1,$2,now())
       ON CONFLICT (unit_id, collector_id) DO UPDATE SET seen_at = now(),
          verified_at = COALESCE(collect_unit_reader.verified_at, EXCLUDED.verified_at)`, [Number(row.id), u.collector_id]);
    return Number(row.id);
  };
  for (const preset of presets) {
    //  (#5999) 단위 관리 수집기 · 목록을 올리는 수집기는 여기서 빼고 본다 — 그 수집기의 단위와 후보 줄은 제 토큰으로 본 목록·읽은 글이 올린다
    //   (unit-readers.ts). 설정 범위가 비었다고 «전부 덮는다» 로 읽으면 그 사람이 못 보는 그릇까지 그 수집기 몫이 된다.
    //   메일함만은 자격 주인이 곧 단위라 그대로 둔다.
    const mine = collectors.filter((c) => c.preset === preset && ((!c.managed && !c.listed) || MAIL_APPS.has(preset)));
    if (!mine.length) continue;
    if (CONTAINER_KIND[preset]) {
      const seen = await itemsPool.query(
        `SELECT COALESCE(s.external_instance, '') AS instance, s.fields->>'container_ref' AS ref,
                max(s.fields->>'container_name') AS name, max(s.occurred_at) AS last_at,
                bool_or(COALESCE(s.fields->>'channel_is_private', '') = 'true') AS private
           FROM source s
          WHERE s.external_system = $1 AND COALESCE(s.fields->>'container_ref', '') <> ''
            AND NOT EXISTS (SELECT 1 FROM collect_unit_source us WHERE us.source_id = s.id AND us.audience)
          GROUP BY 1, 2`, [preset]);
      const before = await itemsPool.query(`SELECT ref, instance, route FROM collect_unit WHERE app = $1`, [preset]);
      const routeOf = new Map((before.rows as any[]).map((r) => [`${r.instance}\u0000${r.ref}`, String(r.route)]));
      for (const s of seen.rows as any[]) {
        const unit = { app: preset, instance: String(s.instance), ref: String(s.ref), name: s.name ?? null };
        const col = unitCollector({ ...unit, collector_id: null }, mine);
        if (!col || !col.enabled) continue;                     // 지금 켜진 수집기의 범위 밖(옛 채널 등) — 단위로 올리지 않는다
        const kind: UnitKind = preset === "slack" && s.private ? "private_channel" : CONTAINER_KIND[preset];
        if (routeOf.get(`${unit.instance}\u0000${unit.ref}`) === "member_ai") res.rerouted++;
        await upsert({ ...unit, kind, collector_id: col.id, last_at: s.last_at });
      }
    } else if (MAIL_APPS.has(preset)) {
      for (const c of mine) {
        const owner = c.token_source.startsWith("member:") ? c.token_source.slice("member:".length) : "";
        if (!owner) continue;
        const em = await itemsPool.query(`SELECT email FROM org_member WHERE id=$1`, [owner]);
        const email = String(em.rows[0]?.email ?? "").trim().toLowerCase();
        if (!email) continue;
        const last = await itemsPool.query(`SELECT max(occurred_at) AS at FROM source WHERE external_system=$1`, [preset]);
        const id = await upsert({ app: preset, instance: "default", ref: email, kind: "mailbox", name: email, collector_id: c.id, last_at: last.rows[0]?.at, owner });
        //  메일함 주인은 서버가 아는 사실(수집기 자격 주인)이라 처음부터 확인된 구성원이다.
        await dataStores.brain(itemsPool).query(
          `INSERT INTO collect_unit_member(unit_id, member_id, priority, via, verified_at) VALUES($1,$2,10,'migrate',now())
           ON CONFLICT (unit_id, member_id) DO UPDATE SET verified_at = COALESCE(collect_unit_member.verified_at, now())`,
          [id, owner]);
        res.mailboxes++;
      }
    } else if (preset === "notion") {
      const roots = await itemsPool.query(
        `SELECT COALESCE(k.external_instance, '') AS instance, k.external_id AS ref, k.title AS name, k.updated_at AS last_at
           FROM knowledge k
          WHERE k.external_system = 'notion' AND k.external_id IS NOT NULL
            AND (k.parent_external_id IS NULL OR NOT EXISTS (
                  SELECT 1 FROM knowledge p WHERE p.external_system = 'notion'
                     AND COALESCE(p.external_instance, '') = COALESCE(k.external_instance, '') AND p.external_id = k.parent_external_id))
          ORDER BY k.external_instance, k.external_id
          LIMIT 2000`);
      for (const r of roots.rows as any[]) {
        const col = mine.find((c) => c.instance === String(r.instance)) ?? mine.find((c) => c.instance == null) ?? null;
        if (!col) continue;
        await upsert({ app: "notion", instance: String(r.instance), ref: String(r.ref), kind: "page", name: r.name ?? null, collector_id: col.id, last_at: r.last_at });
        res.notion_roots++;
      }
    } else {
      res.skipped_presets.push(preset);
    }
  }
  return res;
}
