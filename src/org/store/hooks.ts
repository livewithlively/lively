// org_hook — 커스텀 훅(런너 fetch·per-member 유효성 #699·실행 실패 health #892).
//  (#1313 R18) 구 org/store.ts 에서 verbatim 분리.
import { dataStores } from "../../db/data-stores.js";
import { itemsPool } from "../../db/client.js";
import { TENANT_DEFAULT_EXPR } from "../../db/tenant-column.js";
import { HttpError } from "../../http-error.js";
import { audit, sha256, type WriteCtx } from "./audit.js";
import { effectiveVisible, targetsMember } from "../asset-visibility.js";
import { ruleKey, rulesFor } from "./harness-rules.js";

// ════════ 커스텀 훅 — org_hook ════════
// #1689 — opencode(#1519 때 누락)·antigravity 보강 · #1701 grok · #4927 cursor. delivery/shared.ts HOOK_HARNESSES 와 일치 유지.
export type HookHarness = "claude" | "codex" | "openclaw" | "opencode" | "antigravity" | "grok" | "cursor" | "all";
export interface OrgHook {
  id: string;
  label: string | null;
  harness: HookHarness;
  event: string;
  matcher: string | null;
  source_code: string;
  timeout_sec: number;
  note: string | null;
  summary: string;             // 화면에 보이는 '쉬운 한 줄'(#1085) — note(운영 메모)와 별개
  target_members: string[] | null; // #699: NULL/빈=전원, 배열=그 멤버만(org_harness_asset 와 대칭)
  enabled: boolean;
  sort: number;
  version: number;
  content_hash: string | null;
  health: Record<string, OrgHookHealth>; // #892: member_id → 마지막 실패. 정상이면 {} (실패 시에만 기록)
  created_by: string | null;
  updated_at: string | null;
  updated_by: string | null;
  /** #5827 4단계 — 주인 에이전트(있으면 구성원 컴퓨터에서 돌리지 않는다). 없으면 칸이 없다. */
  agent_key?: string;
  /** 관리자에게 이 앱의 설치본으로 한정해 허용받은 훅이다. 일반 전달 경로에서는 제외한다. */
  app_id?: string;
}

// 훅 실행 실패 1건(멤버 러너 보고, #892). 성공은 기록하지 않는다 — '조용한 죽음'만 드러내면 된다.
export interface OrgHookHealth {
  at: string;               // ISO
  reason: string;           // crash | timeout | hash_mismatch | spawn_error
  exit_code: number | null;
  stderr: string;           // 꼬리 일부(진단용)
}

function mapHook(row: Record<string, unknown>): OrgHook {
  const tm = row.target_members;
  return {
    id: row.id as string,
    label: (row.label as string) ?? null,
    harness: row.harness as HookHarness,
    event: row.event as string,
    matcher: (row.matcher as string) ?? null,
    source_code: (row.source_code as string) ?? "",
    timeout_sec: (row.timeout_sec as number) ?? 10,
    note: (row.note as string) ?? null,
    summary: (row.summary as string) ?? "",
    target_members: Array.isArray(tm) ? (tm as string[]) : null,
    ...(row.agent_key ? { agent_key: String(row.agent_key) } : {}),
    ...(row.app_id ? { app_id: String(row.app_id) } : {}),
    enabled: row.app_id ? row.app_enabled === true : row.enabled !== false,
    sort: (row.sort as number) ?? 0,
    version: (row.version as number) ?? 1,
    content_hash: (row.content_hash as string) ?? null,
    health: (row.health && typeof row.health === "object" && !Array.isArray(row.health))
      ? (row.health as Record<string, OrgHookHealth>) : {},
    created_by: (row.created_by as string) ?? null,
    updated_at: (row.updated_at as string) ?? null,
    updated_by: (row.updated_by as string) ?? null,
  };
}

const HOOK_COLS = "id, label, harness, event, matcher, source_code, timeout_sec, note, summary, target_members, enabled, sort, version, content_hash, health, created_by, updated_at, updated_by";
const HOOK_COLS_Q = HOOK_COLS.split(", ").map((c) => "h." + c).join(", "); // JOIN 용 정규화(updated_at/updated_by 모호성 회피, #699)

export async function listOrgHooks(appId?: string): Promise<OrgHook[]> {
  const r = await itemsPool.query(`SELECT ${HOOK_COLS}, to_jsonb(t)->>'agent_key' AS agent_key,
      to_jsonb(t)->>'app_id' AS app_id, (to_jsonb(t)->>'app_enabled')::boolean AS app_enabled
    FROM org_hook t WHERE (to_jsonb(t)->>'app_id') IS NOT DISTINCT FROM $1
      AND t.tenant_id=${TENANT_DEFAULT_EXPR} ORDER BY sort, id`, [appId ?? null]);
  return r.rows.map(mapHook);
}

/** 그 에이전트에게만 배정한 훅. listOrgHooks 가 주는 것 가운데 이 에이전트의 것과 같다. */
export async function listAgentHooks(agentKey: string): Promise<OrgHook[]> {
  const r = await itemsPool.query(`SELECT ${HOOK_COLS}, to_jsonb(t)->>'agent_key' AS agent_key
    FROM org_hook t WHERE to_jsonb(t)->>'agent_key'=$1 AND to_jsonb(t)->>'app_id' IS NULL
      AND t.tenant_id=${TENANT_DEFAULT_EXPR} ORDER BY sort, id`, [agentKey]);
  return r.rows.map(mapHook);
}

// 런너 fetch 용 — enabled 훅만. harness 지정 시 그 하네스 또는 'all' 만. memberId 지정 시 per-member 유효성
//  적용(#699) — 판정은 org/asset-visibility.effectiveVisible(배정 규칙 #6666 · 개인 오버라이드 · target_members). enabled=false=마스터킬.
export async function listEnabledHooks(harness?: string, memberId?: string | null, { includeApps = false } = {}): Promise<OrgHook[]> {
  const { productChoices } = await import("../../apps/product-choices.js");
  const [rules,products] = await Promise.all([rulesFor({ member: memberId ?? null }, ["hook"]),productChoices()]);
  const r = await itemsPool.query(
    `SELECT ${HOOK_COLS_Q}, p.state AS pref_state,
            to_jsonb(h)->>'app_id' AS app_id, (to_jsonb(h)->>'app_enabled')::boolean AS app_enabled
       FROM org_hook h
       LEFT JOIN org_asset_pref p ON p.tenant_id=h.tenant_id AND p.target_kind='org_hook' AND p.ref_id=h.id AND p.member_id=$2
      WHERE h.tenant_id=${TENANT_DEFAULT_EXPR}
        AND ((h.enabled AND (to_jsonb(h)->>'app_id') IS NULL)
          OR ($3 AND (to_jsonb(h)->>'app_id') IS NOT NULL AND (to_jsonb(h)->>'app_enabled')::boolean))
        AND (to_jsonb(h)->>'agent_key') IS NULL   -- #5827 4단계 — 주인 에이전트가 있는 훅은 아직 돌리지 않는다(머신의 훅은 기본 에이전트의 것만)
        AND ($1::text IS NULL OR h.harness=$1 OR h.harness='all')
      ORDER BY h.sort, h.id`,
    [harness ?? null, memberId ?? null, includeApps],
  );
  return r.rows.filter(row => {
    const targetMembers = Array.isArray(row.target_members) ? row.target_members : null;
    // 예전 동명의 훅에 남긴 개인 선택으로 관리자가 이 앱에 허용한 대상을 늘리지 않는다.
    if (!row.app_id && !products.asset("hook",String(row.id))) return false;
    if (row.app_id && !targetsMember(targetMembers, memberId ?? null)) return false;
    return effectiveVisible({ enabled: true, targetMembers, memberId: memberId ?? null,
      override: typeof row.pref_state === "boolean" ? row.pref_state : null, rule: rules.get(ruleKey("hook", String(row.id))) ?? null });
  }).map(mapHook);
}

export async function getOrgHook(id: string): Promise<OrgHook | null> {
  const r = await itemsPool.query(`SELECT ${HOOK_COLS}, to_jsonb(t)->>'agent_key' AS agent_key,
      to_jsonb(t)->>'app_id' AS app_id, (to_jsonb(t)->>'app_enabled')::boolean AS app_enabled FROM org_hook t WHERE id=$1 AND tenant_id=${TENANT_DEFAULT_EXPR}`, [id]);
  return r.rows[0] ? mapHook(r.rows[0]) : null;
}

// 시드 기본 sort 이행(delivery/seed-content.ts LEGACY_SEED_SORT) — sort 한 칸만 옮긴다(감사는 남긴다).
//  upsertOrgHook 을 쓰면 updated_by 가 호출자('system')로 덮인다 — 사람이 끈 훅이 '손 안 댄 시드'로 보여, 기본값 승격
//  블록(PROMOTE_ENABLED)이 다음 부팅에 다시 켠다. 그래서 enabled·updated_by·target_members 는 건드리지 않는다.
//  옛 값일 때만(CAS) 바꾼다 — 그 사이 조직이 바꾼 sort 는 덮지 않는다. 바꿨으면 true.
export async function moveOrgHookSort(id: string, from: number, to: number, ctx: WriteCtx): Promise<boolean> {
  const before = await getOrgHook(id);
  if (!before || before.sort !== from) return false;
  const r = await dataStores.agents(itemsPool).query(
    `UPDATE org_hook SET sort=$3, version=version+1, updated_at=now() WHERE id=$1 AND sort=$2`, [id, from, to]);
  if (!r.rowCount) return false;
  await audit("org_hook", id, "update", before, await getOrgHook(id), ctx.actor, ctx.source, ctx);
  return true;
}

// 멤버 러너가 보고한 훅 실행 실패를 health 에 기록(#892). 멤버당 마지막 1건만 — 멤버 수로 유계라 정리 불요.
//  audit 은 남기지 않는다: 설정 변경이 아니라 런타임 텔레메트리이고, 크래시마다 감사로그를 채우면 노이즈다.
//  존재하지 않는 hook_id 는 UPDATE 가 0행으로 조용히 무시한다(멤버가 임의 키를 심을 수 없다).
export async function recordHookFailures(
  memberId: string,
  failures: { hook_id: string; reason: string; exit_code?: number | null; stderr?: string }[],
): Promise<void> {
  for (const f of failures) {
    const entry: OrgHookHealth = {
      at: new Date().toISOString(),
      reason: f.reason,
      exit_code: f.exit_code ?? null,
      stderr: (f.stderr ?? "").slice(-800),
    };
    await dataStores.agents(itemsPool).query(
      `UPDATE org_hook SET health = jsonb_set(COALESCE(health,'{}'::jsonb), ARRAY[$2::text], $3::jsonb, true) WHERE id=$1`,
      [f.hook_id, memberId, JSON.stringify(entry)],
    );
  }
}

export interface OrgHookInput {
  id: string;
  app_id?: string;
  label?: string | null;
  harness?: HookHarness;
  event?: string;
  matcher?: string | null;
  source_code?: string;
  timeout_sec?: number;
  note?: string | null;
  summary?: string;            // 표시용 한 줄(#1085) — 미전송=보존
  target_members?: string[] | null; // #699: undefined=보존, null/빈=전원, 배열=지정
  enabled?: boolean;
  sort?: number;
}

// 시드 갱신은 조직 설정과 마지막 설정 변경자를 DB에서 보존한다. 배포 기록은 별도로 감사에 남긴다.
export async function upsertOrgHook(h: OrgHookInput, ctx: WriteCtx = {}, { preserveOrgSettings = false } = {}): Promise<OrgHook> {
  const before = await getOrgHook(h.id);
  if (before && before.app_id !== h.app_id) throw new HttpError(409, "훅 소유자를 바꿀 수 없습니다. 다른 이름을 사용해 주세요.");
  const harness = h.harness ?? before?.harness ?? "all";
  const event = h.event ?? before?.event;
  if (!event) throw new Error("event 필수"); // delivery 가 먼저 검증하지만 store 계층 방어
  const sourceCode = h.source_code ?? before?.source_code ?? "";
  const contentHash = sha256(sourceCode);
  const targetMembers = h.target_members === undefined ? (before?.target_members ?? null) : h.target_members;
  // matcher — target_members 와 동형(#970): null 은 '전체 매칭'이라는 의미 있는 값이라 `?? before`(nullish 보존)로는
  //  '명시적 전체매칭'과 '미지정'을 못 가른다. undefined(미지정)만 보존, null/문자열은 그 값을 그대로 쓴다.
  const matcher = h.matcher === undefined ? (before?.matcher ?? null) : h.matcher;
  const summary = h.summary ?? before?.summary ?? "";
  const enabled = h.enabled ?? before?.enabled ?? !h.app_id;
  const result = await dataStores.agents(itemsPool).query(
    `INSERT INTO org_hook(id,label,harness,event,matcher,source_code,timeout_sec,note,summary,target_members,enabled,sort,version,content_hash,created_by,updated_at,updated_by,
                         app_id,app_enabled,app_installed_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$15,$14,$9,$10,1,$11,$12,now(),$13,$17,$18,
              ${h.app_id ? `(SELECT installed_at FROM org_app WHERE id=$17 AND tenant_id=${TENANT_DEFAULT_EXPR})` : "NULL"})
     ON CONFLICT (tenant_id, id) DO UPDATE SET
       label=EXCLUDED.label, harness=EXCLUDED.harness, event=EXCLUDED.event, matcher=EXCLUDED.matcher,
       source_code=EXCLUDED.source_code, timeout_sec=EXCLUDED.timeout_sec, note=EXCLUDED.note, summary=EXCLUDED.summary,
       target_members=CASE WHEN $16 THEN org_hook.target_members ELSE EXCLUDED.target_members END,
       enabled=CASE WHEN $16 THEN org_hook.enabled ELSE EXCLUDED.enabled END,
       app_enabled=EXCLUDED.app_enabled, app_installed_at=CASE WHEN $19 THEN EXCLUDED.app_installed_at ELSE org_hook.app_installed_at END,
       sort=CASE WHEN $16 THEN org_hook.sort ELSE EXCLUDED.sort END,
       content_hash=EXCLUDED.content_hash,
       -- 본문이 바뀌면 건강 기록을 비운다(#892): 옛 본문의 실패는 새 본문과 무관한데, 안 지우면 고친 뒤에도
       -- '⚠ 실패' 배지가 영영 남아 지표를 못 믿게 된다(경보 피로). 본문이 그대로면(토글·라벨만 수정) 유지.
       health=CASE WHEN org_hook.content_hash IS DISTINCT FROM EXCLUDED.content_hash THEN '{}'::jsonb ELSE org_hook.health END,
       version=org_hook.version+1, updated_at=now(),
       updated_by=CASE WHEN $16 THEN org_hook.updated_by ELSE EXCLUDED.updated_by END
     WHERE org_hook.app_id IS NOT DISTINCT FROM EXCLUDED.app_id`,
    [h.id, h.label ?? before?.label ?? null, harness, event, matcher,
     sourceCode, h.timeout_sec ?? before?.timeout_sec ?? 10, h.note ?? before?.note ?? null,
     h.app_id ? false : enabled, h.sort ?? before?.sort ?? 0, contentHash,
     before?.created_by ?? ctx.actor ?? null, ctx.actor ?? null,
     targetMembers === null ? null : JSON.stringify(targetMembers), summary, preserveOrgSettings, h.app_id ?? null, !!h.app_id && enabled, h.enabled === true],
  );
  if (!result.rowCount) throw new HttpError(409, "다른 소유자가 이미 등록한 훅입니다.");
  const after = await getOrgHook(h.id);
  await audit("org_hook", h.id, before ? "update" : "insert", before, after, ctx.actor, ctx.source, ctx);
  return after as OrgHook;
}

/**
 * 기본 훅에서 뺀 시드 훅을 거둔다(#6822) — ids 가운데 **하나라도 누가 손댔으면 하나도 지우지 않는다**. 지운 id 를 돌려준다.
 *  함께 넘긴 id 는 한 몸이다: 막는 훅만 남고 그것을 풀어 주는 짝이 사라지면, 남은 훅이 풀 길 없이 막기만 한다.
 *  손댄 것으로 보는 것:
 *   · 행 — updated_by 가 'system' 이 아니다 · 꺼져 있다 · 대상이 정해져 있다(은퇴한 시드는 전부 «전원에게 켬» 으로 심었다).
 *     ⚠ updated_by 만으로는 모른다: 2026-08-20 ~ 12-15 판의 시딩은 사람이 끄거나 대상을 정한 행도 본문을 갱신하며 'system' 으로 덮었다.
 *   · 감사 — 사람이 바꾼 기록이 있다(껐다 다시 켠 것까지 여기서 잡힌다).
 *   · 구성원이 본인 것을 켜거나 껐다(org_asset_pref) · 신원별로 배정했다(org_harness_rule) · 조직이 만든 자산의 짝훅이다(org_harness_asset).
 *  그런 행은 직접 만든 훅으로 남아 종전처럼 돌고, 지우는 것도 조직이 정한다. 판정과 삭제가 한 문장이라 읽은 뒤 누가 손대도 지우지 않는다.
 */
export async function retireSeedHooks(ids: readonly string[], ctx: WriteCtx = {}): Promise<string[]> {
  const before = new Map<string, OrgHook>();
  for (const id of ids) { const h = await getOrgHook(id); if (h) before.set(id, h); }
  if (!before.size) return [];
  const r = await dataStores.agents(itemsPool).query(
    `WITH touched AS (
       SELECT 1 FROM org_hook h WHERE h.id = ANY($1::text[]) AND (
            h.updated_by IS DISTINCT FROM 'system' OR NOT h.enabled OR h.target_members IS NOT NULL
         OR EXISTS (SELECT 1 FROM org_content_audit c WHERE c.entity='org_hook' AND c.entity_key=h.id AND c.actor IS DISTINCT FROM 'system')
         OR EXISTS (SELECT 1 FROM org_asset_pref p WHERE p.target_kind='org_hook' AND p.ref_id=h.id)
         OR EXISTS (SELECT 1 FROM org_harness_rule u WHERE u.asset_kind='hook' AND u.asset_id=h.id)
         OR EXISTS (SELECT 1 FROM org_harness_asset a WHERE a.paired_hook_id=h.id AND a.created_by IS DISTINCT FROM 'system')))
     DELETE FROM org_hook h WHERE h.id = ANY($1::text[]) AND NOT EXISTS (SELECT 1 FROM touched) RETURNING h.id`, [ids]);
  const gone = r.rows.map((x) => String(x.id));
  for (const id of gone) await audit("org_hook", id, "delete", before.get(id) ?? null, null, ctx.actor, ctx.source, ctx);
  return gone;
}

export async function removeOrgHook(id: string, ctx: WriteCtx = {}, appId?: string): Promise<void> {
  const before = await getOrgHook(id);
  if (!before) return;
  const result = await dataStores.agents(itemsPool).query(`DELETE FROM org_hook WHERE id=$1 AND app_id IS NOT DISTINCT FROM $2 AND tenant_id=${TENANT_DEFAULT_EXPR}`, [id, appId ?? null]);
  if (!result.rowCount) throw new HttpError(409, "해당 소유자의 훅을 찾을 수 없습니다.");
  await audit("org_hook", id, "delete", before, null, ctx.actor, ctx.source, ctx);
}
