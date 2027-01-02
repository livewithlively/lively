// org_harness_asset — 하네스 자산(스킬·서브에이전트·커맨드) + per-member 오버라이드 org_asset_pref(#699).
//  org_asset_pref 동거 이유: listEnabledAssets/listEnabledHooks 의 유효성 병합 JOIN 짝(정책+오버라이드가 한 쿼리).
//  (#1313 R18) 구 org/store.ts 에서 verbatim 분리.
import { dataStores } from "../../db/data-stores.js";
import { itemsPool } from "../../db/client.js";
import { audit, sha256, type WriteCtx } from "./audit.js";
import type { HookHarness } from "./hooks.js";
import { effectiveVisible } from "../asset-visibility.js";
import { ruleKey, rulesFor } from "./harness-rules.js";
import { skillHash, skillText, type SkillFile } from "../skill-bundle.js";

// ════════ 하네스 자산(스킬·서브에이전트·커맨드) — org_harness_asset ════════
// 훅과 같은 runtime 자산군이나 디스크 materialize 대상(하네스 스캔 발견). materializer(session-preload)가
//  런너 serve(listEnabledAssets)로 받아 ~/.claude|.codex/{skills,agents,commands} 에 비파괴 reconcile.
export type AssetKind = "skill" | "subagent" | "command";
export interface OrgHarnessAsset {
  id: string;
  kind: AssetKind;
  label: string | null;
  harness: HookHarness;
  description: string;
  // summary — 화면에 보이는 '쉬운 한 줄'(#1085). description 은 **하네스가 언제 이 스킬을 쓸지 판단하는 트리거
  //  문장**이라 길고 기술적이다. 그걸 그대로 사용자 화면에 깔면 무슨 기능인지 안 읽혀서, 표시용 문장을 따로 둔다.
  //  비어 있으면 화면이 description 첫 문장으로 폴백한다(지식의 summary 와 같은 관례).
  summary: string;
  body: string;
  frontmatter: Record<string, unknown>;
  target_members: string[] | null;
  paired_hook_id: string | null;
  enabled: boolean;
  sort: number;
  version: number;
  content_hash: string | null;
  created_by: string | null;
  updated_at: string | null;
  updated_by: string | null;
  /** #5827 4단계 — 주인 에이전트(있으면 구성원 컴퓨터에 깔지 않고 그 에이전트의 세션 · 실행에만 싣는다). 없으면 칸이 없다. */
  agent_key?: string;
  /** SKILL.md 말고 함께 설치하는 파일의 수(#7117). 내용은 listAssetFiles 로 따로 읽는다. 없으면 칸이 없다. */
  file_count?: number;
}

/** 함께 설치하는 파일의 수를 읽는 칸. 칸이 아직 없는 롤 창에서도 목록이 깨지지 않게 to_jsonb 로 읽는다. */
const fileCount = (t: string): string => `COALESCE(jsonb_array_length(NULLIF(to_jsonb(${t})->'files', 'null'::jsonb)), 0) AS file_count`;
/** 스킬과 함께 설치하는 파일. 파일이 없는 스킬은 결과에 없다. */
export async function listAssetFiles(ids: string[]): Promise<Map<string, SkillFile[]>> {
  const r = ids.length ? (await itemsPool.query(`SELECT id, to_jsonb(t)->'files' AS files FROM org_harness_asset t WHERE id = ANY($1::text[])`, [ids])).rows : [];
  return new Map(r.filter((x) => Array.isArray(x.files) && x.files.length).map((x) => [x.id as string, x.files as SkillFile[]]));
}

/** 파일을 따로 설치하지 못하는 자리(대화 · 실행에만 싣는 스킬)에서는 글 파일을 본문 뒤에 이어 붙인다. */
export async function inlineAssetFiles<T extends { id: string; body: string }>(assets: readonly T[], has: (a: T) => boolean): Promise<T[]> {
  const files = await listAssetFiles(assets.filter(has).map((a) => a.id));
  return assets.map((a) => {
    const texts = (files.get(a.id) ?? []).flatMap((f) => { const t = skillText(f); return t === null ? [] : [`<file path=${JSON.stringify(f.path)}>\n${t.trimEnd()}\n</file>`]; });
    return texts.length ? { ...a, body: `${a.body.trimEnd()}\n\n이 스킬의 파일은 따로 설치되지 않는다. 위에서 가리키는 파일의 내용은 아래와 같다.\n\n${texts.join("\n\n")}\n` } : a;
  });
}

function mapAsset(row: Record<string, unknown>): OrgHarnessAsset {
  const fm = row.frontmatter;
  const tm = row.target_members;
  return {
    id: row.id as string,
    kind: row.kind as AssetKind,
    label: (row.label as string) ?? null,
    harness: row.harness as HookHarness,
    description: (row.description as string) ?? "",
    summary: (row.summary as string) ?? "",
    body: (row.body as string) ?? "",
    frontmatter: fm && typeof fm === "object" && !Array.isArray(fm) ? (fm as Record<string, unknown>) : {},
    target_members: Array.isArray(tm) ? (tm as string[]) : null,
    paired_hook_id: (row.paired_hook_id as string) ?? null,
    ...(row.agent_key ? { agent_key: String(row.agent_key) } : {}),
    ...(Number(row.file_count) ? { file_count: Number(row.file_count) } : {}),
    enabled: row.enabled !== false,
    sort: (row.sort as number) ?? 0,
    version: (row.version as number) ?? 1,
    content_hash: (row.content_hash as string) ?? null,
    created_by: (row.created_by as string) ?? null,
    updated_at: (row.updated_at as string) ?? null,
    updated_by: (row.updated_by as string) ?? null,
  };
}

const ASSET_COLS =
  "id, kind, label, harness, description, summary, body, frontmatter, target_members, paired_hook_id, enabled, sort, version, content_hash, created_by, updated_at, updated_by";
const ASSET_COLS_Q = ASSET_COLS.split(", ").map((c) => "a." + c).join(", "); // JOIN 용 정규화(updated_at/updated_by 모호성 회피, #699)

// ── 본문은 내용으로 기억한다 (#6887) ─────────────────────────────────────────
// 자산 목록은 대화가 시작될 때마다 읽는다. 종전엔 그때마다 본문까지 모두 DB 에서 받았다. 2026-12-25 매니지드에서 재니 한 번이 1MB · 분당 21번인데,
//  워크스페이스 47곳의 2,104건 중 서로 다른 본문은 66개(1.2MB)뿐이었다. 그래서 줄에는 본문 대신 지문(sha256)을 받고, 처음 보는 지문의 본문만 더 받는다.
//  본문을 고치면 지문이 달라지므로 낡은 본문이 나갈 수 없다.
const BODY_SHA = "encode(sha256(convert_to(body, 'UTF8')), 'hex')";
const BODY_KEEP_CHARS = 8_000_000;
const bodies = new Map<string, string>();
let bodyChars = 0;

/** 본문 자리에 지문(body_sha)을 받는 칸 목록. */
const withoutBody = (cols: string, a = ""): string => cols.replace(`${a}body,`, `${BODY_SHA.replace("body", `${a}body`)} AS body_sha,`);

/** body_sha 만 있는 줄에 본문을 채운다. 그사이 본문이 바뀌어 지문이 안 맞는 줄이 있으면 null — 부른 쪽이 본문까지 함께 다시 읽는다. */
async function fillBodies(rows: Array<Record<string, unknown>>): Promise<Array<Record<string, unknown>> | null> {
  const got = new Map<string, string>();
  const need: string[] = [];
  for (const r of rows) {
    const sha = String(r.body_sha);
    const body = bodies.get(sha);
    if (body !== undefined) got.set(sha, body); else need.push(String(r.id));
  }
  if (need.length) {
    const r = await itemsPool.query(`SELECT body, ${BODY_SHA} AS body_sha FROM org_harness_asset WHERE id = ANY($1::text[])`, [need]);
    for (const x of r.rows as Array<{ body: string; body_sha: string }>) {
      got.set(x.body_sha, x.body);
      if (!bodies.has(x.body_sha)) { bodies.set(x.body_sha, x.body); bodyChars += x.body.length; }
    }
    // 오래된 것부터 내린다. 방금 채운 답(got)은 따로 쥐고 있어 이 호출에는 영향이 없다.
    for (const [sha, body] of bodies) { if (bodyChars <= BODY_KEEP_CHARS) break; bodies.delete(sha); bodyChars -= body.length; }
  }
  return rows.every((r) => got.has(String(r.body_sha))) ? rows.map((r) => ({ ...r, body: got.get(String(r.body_sha)) })) : null;
}

/** 자산 목록 조회 — sql 은 칸 목록을 받아 문장을 만든다. */
async function queryAssets(sql: (cols: string) => string, cols: string, a: string, params: unknown[] = []): Promise<Array<Record<string, unknown>>> {
  const r = await itemsPool.query(sql(withoutBody(cols, a)), params);
  return await fillBodies(r.rows) ?? (await itemsPool.query(sql(cols), params)).rows;
}

// content_hash — materialize 결과에 영향 주는 필드만 정규화 해시(클라 변경감지=재작성 skip). 관리메타(label·sort·enabled)는 제외.
//  export: 시딩(seed-content.ts)이 "손 안 댄 시드만 갱신"을 이 해시의 IS DISTINCT 로 판정한다(관리메타 제외라 토글·정렬 변경엔 재시딩 안 함, #878).
export function assetContentHash(a: { kind: string; harness: string; description: string; body: string; frontmatter: Record<string, unknown>; files?: readonly SkillFile[] }): string {
  const fmSorted: Record<string, unknown> = {};
  for (const k of Object.keys(a.frontmatter).sort()) fmSorted[k] = a.frontmatter[k];
  return sha256(JSON.stringify({ kind: a.kind, harness: a.harness, description: a.description, body: a.body, frontmatter: fmSorted,
    //  파일이 없을 때는 칸을 넣지 않는다. 넣으면 지금까지의 모든 자산이 바뀐 것으로 보여 모든 컴퓨터가 다시 쓴다.
    ...(a.files?.length ? { files: skillHash(a.files) } : {}) }));
}

export async function listOrgHarnessAssets(): Promise<OrgHarnessAsset[]> {
  //  주인 에이전트는 to_jsonb 로 읽는다 — 칸이 아직 없는 롤 창에도 목록이 깨지지 않게(#5827 4단계 격리 리뷰 R1 F7).
  const rows = await queryAssets((cols) => `SELECT ${cols}, to_jsonb(t)->>'agent_key' AS agent_key, ${fileCount("t")} FROM org_harness_asset t ORDER BY kind, sort, id`, ASSET_COLS, "");
  return rows.map(mapAsset);
}

// materializer fetch 용 — enabled 자산만. harness(그 하네스 또는 'all'), kind 옵션, memberId 로 per-member 유효성.
//  누구에게 가나는 org/asset-visibility.effectiveVisible 하나가 정한다(배정 규칙 #6666 · 개인 오버라이드 #699 · target_members). 여기서는 재료만 읽는다.
export async function listEnabledAssets(harness?: string, kind?: string, memberId?: string | null): Promise<OrgHarnessAsset[]> {
  const { productChoices } = await import("../../apps/product-choices.js");
  const [rules,products] = await Promise.all([rulesFor({ member: memberId ?? null }, ["skill", "subagent", "command"]),productChoices()]);
  const rows = await queryAssets((cols) => `SELECT ${cols}, p.state AS pref_state, ${fileCount("a")} FROM org_harness_asset a
       LEFT JOIN org_asset_pref p ON p.target_kind='harness_asset' AND p.ref_id=a.id AND p.member_id=$3
      WHERE a.enabled=true
        AND (to_jsonb(a)->>'agent_key') IS NULL   -- #5827 4단계 — 주인 에이전트가 있는 자산은 머신에 깔지 않는다(그 에이전트의 세션 · 실행에만 실린다)
        AND ($1::text IS NULL OR a.harness=$1 OR a.harness='all')
        AND ($2::text IS NULL OR a.kind=$2)
      ORDER BY a.kind, a.sort, a.id`, ASSET_COLS_Q, "a.", [harness ?? null, kind ?? null, memberId ?? null]);
  return rows.filter((row) => products.asset(String(row.kind),String(row.id)) && effectiveVisible({ enabled: true, targetMembers: Array.isArray(row.target_members) ? row.target_members : null, memberId: memberId ?? null,
    override: typeof row.pref_state === "boolean" ? row.pref_state : null, rule: rules.get(ruleKey(String(row.kind), String(row.id))) ?? null })).map(mapAsset);
}

export async function getOrgHarnessAsset(id: string): Promise<OrgHarnessAsset | null> {
  const r = await itemsPool.query(`SELECT ${ASSET_COLS}, to_jsonb(t)->>'agent_key' AS agent_key, ${fileCount("t")} FROM org_harness_asset t WHERE id=$1`, [id]);
  return r.rows[0] ? mapAsset(r.rows[0]) : null;
}

// 멤버가 올린 비활성 초안 개수(#990 셀프 업로드 쿼터) — created_by=멤버 AND enabled=false.
//  공유 테이블 무한 적재 + 관리 검토 화면(org_overview 가 전량 로드) DoS 를 막는 상한의 근거.
export async function countMemberDraftAssets(createdBy: string): Promise<number> {
  const r = await itemsPool.query(`SELECT count(*)::int AS n FROM org_harness_asset WHERE created_by=$1 AND enabled=false`, [createdBy]);
  return (r.rows[0]?.n as number) ?? 0;
}

export interface OrgHarnessAssetInput {
  id: string;
  kind?: AssetKind;
  label?: string | null;
  harness?: HookHarness;
  description?: string;
  summary?: string;            // 표시용 한 줄(#1085) — 미전송=보존
  body?: string;
  frontmatter?: Record<string, unknown>;
  target_members?: string[] | null;
  paired_hook_id?: string | null;
  enabled?: boolean;
  sort?: number;
  files?: SkillFile[];         // 함께 설치하는 파일(#7117) — 미전송=보존
}

export async function upsertOrgHarnessAsset(a: OrgHarnessAssetInput, ctx: WriteCtx = {}): Promise<OrgHarnessAsset> {
  const before = await getOrgHarnessAsset(a.id);
  const kind = a.kind ?? before?.kind ?? "skill";
  const harness = a.harness ?? before?.harness ?? "all";
  const description = a.description ?? before?.description ?? "";
  const summary = a.summary ?? before?.summary ?? "";   // 표시용 한 줄(#1085) — 미전송이면 보존
  const body = a.body ?? before?.body ?? "";
  const frontmatter = a.frontmatter ?? before?.frontmatter ?? {};
  const targetMembers = a.target_members === undefined ? (before?.target_members ?? null) : a.target_members;
  const files = a.files ?? (before?.file_count ? (await listAssetFiles([a.id])).get(a.id) : undefined) ?? [];
  const contentHash = assetContentHash({ kind, harness, description, body, frontmatter, files });
  await dataStores.agents(itemsPool).query(
    `INSERT INTO org_harness_asset(id,kind,label,harness,description,summary,body,frontmatter,target_members,paired_hook_id,enabled,sort,version,content_hash,created_by,updated_at,updated_by,files)
       VALUES($1,$2,$3,$4,$5,$15,$6,$7::jsonb,$8::jsonb,$9,$10,$11,1,$12,$13,now(),$14,$16::jsonb)
     ON CONFLICT (tenant_id, id) DO UPDATE SET
       kind=EXCLUDED.kind, label=EXCLUDED.label, harness=EXCLUDED.harness, description=EXCLUDED.description,
       summary=EXCLUDED.summary, body=EXCLUDED.body, frontmatter=EXCLUDED.frontmatter, target_members=EXCLUDED.target_members,
       paired_hook_id=EXCLUDED.paired_hook_id, enabled=EXCLUDED.enabled, sort=EXCLUDED.sort, files=EXCLUDED.files,
       content_hash=EXCLUDED.content_hash, version=org_harness_asset.version+1, updated_at=now(), updated_by=EXCLUDED.updated_by`,
    [a.id, kind, a.label ?? before?.label ?? null, harness, description, body,
     JSON.stringify(frontmatter), targetMembers === null ? null : JSON.stringify(targetMembers),
     a.paired_hook_id === undefined ? (before?.paired_hook_id ?? null) : a.paired_hook_id,
     a.enabled ?? before?.enabled ?? true, a.sort ?? before?.sort ?? 0, contentHash,
     before?.created_by ?? ctx.actor ?? null, ctx.actor ?? null, summary, files.length ? JSON.stringify(files) : null],
  );
  const after = await getOrgHarnessAsset(a.id);
  await audit("org_harness_asset", a.id, before ? "update" : "insert", before, after, ctx.actor, ctx.source, ctx);
  return after as OrgHarnessAsset;
}

// 자산의 판 이력 — 저장마다 감사 기록(org_content_audit)에 남은 저장 전·후 판의 번호와 content_hash. 구성원이 보고한 받은 판(hash)을
//  판 번호로 풀 때 쓴다. 감사를 남기지 않는 저장(기본 스킬 시드)은 그 뒤 관리자 저장의 «저장 전» 으로만 잡히고, 그 전에 끝난 판은
//  이력에 없다(그 판을 받은 구성원은 «판 미상» 으로 보인다). 같은 id 를 지웠다 다시 만들면 판 번호가 1 부터 다시 시작하므로
//  마지막 삭제 이후의 기록만 본다.
export async function listAssetVersionMarks(id: string): Promise<{ version: number; hash: string }[]> {
  const r = await itemsPool.query(
    `WITH life AS (
       SELECT COALESCE(max(id), 0) AS since FROM org_content_audit
        WHERE entity='org_harness_asset' AND entity_key=$1 AND op='delete')
     SELECT DISTINCT (s->>'version')::int AS version, s->>'content_hash' AS hash
       FROM org_content_audit a CROSS JOIN life CROSS JOIN LATERAL (VALUES (a.before), (a.after)) v(s)
      WHERE a.entity='org_harness_asset' AND a.entity_key=$1 AND a.id > life.since
        AND s->>'version' ~ '^[0-9]+$' AND COALESCE(s->>'content_hash','') <> ''`, [id]);
  return r.rows.map((row) => ({ version: row.version as number, hash: row.hash as string }));
}

export async function removeOrgHarnessAsset(id: string, ctx: WriteCtx = {}): Promise<void> {
  const before = await getOrgHarnessAsset(id);
  if (!before) return;
  await dataStores.agents(itemsPool).query(`DELETE FROM org_harness_asset WHERE id=$1`, [id]);
  await audit("org_harness_asset", id, "delete", before, null, ctx.actor, ctx.source, ctx);
}

// ── 위험 패턴 차단 정책 한 칸 — org_runtime_config.block_risky_harness_assets ──
//  member-ai-connectors 정책과 같은 «한 칸 전용 입구» 다(getRuntimeConfig·org_runtime_update 에 섞지 않는다).

/** unknown = 못 읽었다. 집행하는 자리는 unknown 을 «켜짐» 으로 읽는다(보안 기본값 fail-closed). */
export type HarnessAssetRiskPolicy = "block" | "warn" | "unknown";

export async function harnessAssetRiskPolicy(): Promise<HarnessAssetRiskPolicy> {
  try {
    const r = await itemsPool.query(`SELECT block_risky_harness_assets FROM org_runtime_config WHERE id=1`);
    return r.rows[0]?.block_risky_harness_assets === true ? "block" : "warn";
  } catch {
    return "unknown";
  }
}

/** 돌려주는 값 = 바뀌었나. 지금 값을 못 읽으면 던진다(못 읽음을 «같은 값» 으로 접지 않는다). */
export async function setHarnessAssetRiskBlock(block: boolean, ctx: WriteCtx = {}): Promise<boolean> {
  const r = await itemsPool.query(`SELECT block_risky_harness_assets FROM org_runtime_config WHERE id=1`);
  const before = r.rows[0]?.block_risky_harness_assets === true;
  if (before === block) return false;
  await dataStores.agents(itemsPool).query(`UPDATE org_runtime_config SET block_risky_harness_assets=$1 WHERE id=1`, [block]);
  await audit("org_runtime_config", "1", "block_risky_harness_assets", before, block, ctx.actor, ctx.source, ctx);
  return true;
}

/** 차단을 risk_ack 로 넘긴 저장 — 누가 어떤 규칙을 어떤 사유로 넘겼나. 저장 감사(insert/update)와 별도 행이라 op 로 골라 볼 수 있다. */
export async function recordHarnessAssetRiskAck(
  id: string, ack: { reason: string; findings: Array<{ rule: string; field: string; line: number }> }, ctx: WriteCtx = {},
): Promise<void> {
  await audit("org_harness_asset", id, "risk_ack", null, ack, ctx.actor, ctx.source, ctx);
}

// ════════ per-member 개인 오버라이드 — org_asset_pref (#699) ════════
//  관리자 정책(enabled+target_members) 위에 얹는 멤버별 on/off. 유효성 병합은 listEnabledHooks/listEnabledAssets 참조.
//  target_kind='harness_asset'|'org_hook'. 행 없음=관리자 기본값 사용, state=true=강제 on(opt-in), false=강제 off(opt-out).
export type AssetPrefKind = "harness_asset" | "org_hook";
export interface OrgAssetPref {
  target_kind: AssetPrefKind;
  ref_id: string;
  member_id: string;
  state: boolean;
  updated_at: string | null;
  updated_by: string | null;
}
const PREF_COLS = "target_kind, ref_id, member_id, state, updated_at, updated_by";
function mapPref(row: Record<string, unknown>): OrgAssetPref {
  return {
    target_kind: row.target_kind as AssetPrefKind,
    ref_id: row.ref_id as string,
    member_id: row.member_id as string,
    state: row.state === true,
    updated_at: (row.updated_at as string) ?? null,
    updated_by: (row.updated_by as string) ?? null,
  };
}

export async function getAssetPref(target_kind: AssetPrefKind, ref_id: string, member_id: string): Promise<OrgAssetPref | null> {
  const r = await itemsPool.query(`SELECT ${PREF_COLS} FROM org_asset_pref WHERE target_kind=$1 AND ref_id=$2 AND member_id=$3`, [target_kind, ref_id, member_id]);
  return r.rows[0] ? mapPref(r.rows[0]) : null;
}

// 오버라이드 목록(관리자 '일괄 조회' / 멤버 본인분). 필터 옵션 전부 AND.
export async function listAssetPrefs(filter: { target_kind?: AssetPrefKind; ref_id?: string; member_id?: string } = {}): Promise<OrgAssetPref[]> {
  const r = await itemsPool.query(
    `SELECT ${PREF_COLS} FROM org_asset_pref
      WHERE ($1::text IS NULL OR target_kind=$1)
        AND ($2::text IS NULL OR ref_id=$2)
        AND ($3::text IS NULL OR member_id=$3)
      ORDER BY target_kind, ref_id, member_id`,
    [filter.target_kind ?? null, filter.ref_id ?? null, filter.member_id ?? null],
  );
  return r.rows.map(mapPref);
}

export async function setAssetPref(target_kind: AssetPrefKind, ref_id: string, member_id: string, state: boolean, ctx: WriteCtx = {}): Promise<OrgAssetPref> {
  const before = await getAssetPref(target_kind, ref_id, member_id);
  await dataStores.agents(itemsPool).query(
    `INSERT INTO org_asset_pref(target_kind, ref_id, member_id, state, updated_at, updated_by)
       VALUES($1,$2,$3,$4,now(),$5)
     ON CONFLICT (tenant_id, target_kind, ref_id, member_id) DO UPDATE SET
       state=EXCLUDED.state, updated_at=now(), updated_by=EXCLUDED.updated_by`,
    [target_kind, ref_id, member_id, state, ctx.actor ?? null],
  );
  const after = await getAssetPref(target_kind, ref_id, member_id);
  await audit("org_asset_pref", `${target_kind}:${ref_id}:${member_id}`, before ? "update" : "insert", before, after, ctx.actor, ctx.source, ctx);
  return after as OrgAssetPref;
}

// 기본값 복귀(오버라이드 제거).
export async function clearAssetPref(target_kind: AssetPrefKind, ref_id: string, member_id: string, ctx: WriteCtx = {}): Promise<void> {
  const before = await getAssetPref(target_kind, ref_id, member_id);
  if (!before) return;
  await dataStores.agents(itemsPool).query(`DELETE FROM org_asset_pref WHERE target_kind=$1 AND ref_id=$2 AND member_id=$3`, [target_kind, ref_id, member_id]);
  await audit("org_asset_pref", `${target_kind}:${ref_id}:${member_id}`, "delete", before, null, ctx.actor, ctx.source, ctx);
}

// 자산/훅 1건의 오버라이드 전부 제거 — 관리탭 '전체 기본값 복귀'(전원이 정책을 따르게).
//  삭제는 DELETE 한 방(RETURNING)으로 원자적으로 하고, 감사만 지워진 행마다 남긴다(clearAssetPref 와 같은 입도 —
//  누가 누구의 예외를 언제 지웠는지). select-후-행별-delete 로 짜면 그 사이 멤버가 me_asset_pref 로 새로 만든
//  오버라이드가 스냅샷에 없어 조용히 살아남는다(TOCTOU) — '전원이 정책을 따른다'는 이 연산의 약속이 깨진다.
export async function clearAssetPrefs(target_kind: AssetPrefKind, ref_id: string, ctx: WriteCtx = {}): Promise<number> {
  const r = await dataStores.agents(itemsPool).query(
    `DELETE FROM org_asset_pref WHERE target_kind=$1 AND ref_id=$2 RETURNING ${PREF_COLS}`, [target_kind, ref_id]);
  for (const row of r.rows) {
    const before = mapPref(row);
    await audit("org_asset_pref", `${target_kind}:${ref_id}:${before.member_id}`, "delete", before, null, ctx.actor, ctx.source, ctx);
  }
  return r.rows.length;
}
