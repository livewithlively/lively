// 옛 방식 구성원을 역할로 옮기기 — 저장 (#5799).
//  계획(누가 어느 역할로 · 무엇을 얻고 잃는가)은 auth/role-migration.ts 가 계산한다(순수). 여기는 그 계획을 저장한다.
//  부르는 곳 둘: 관리자가 고르는 적용(capabilities/delivery/members.ts org_member_role_apply)과, 워크스페이스마다 도는 자동 이관(sweepLegacyMembers).
import { itemsPool } from "../db/client.js";
import { logger } from "../log.js";
import { getMember, listMembers, upsertMember } from "./store/members.js";
import { addDbSourceMembers } from "./store/db-source-grants.js";
import { listSourceConfigs, refreshSources } from "../db/sources.js";
import { SELF_SOURCE } from "../db/self-source.js";
import { planMigration, type MigrationPlan } from "../auth/role-migration.js";

/** 자동 이관이 저장할 때 쓰는 행위자 — 되돌리기는 이 행위자가 바꾼 행만 본다(관리자가 적용한 이관은 그 사람 id 라 건드리지 않는다). */
export const AUTO_MIGRATION_ACTOR = "system:role-migration";

/**
 * 공용 시트 계정(#5081) — 실행 계정 설정의 service_seats 에 오른 사람(관리자 승인 · 본인 동의 중 하나라도). 이관하지 않는다(role-migration.ts MigrationSkip).
 *  설정을 못 읽으면 던진다 — 시트를 모른 채 옮기지 않는다(닫힌 쪽).
 */
export async function sharedSeatMembers(): Promise<Set<string>> {
  const [{ aiAccountRow }, { parseAccountSettings }] = await Promise.all([import("../ai-runs/store.js"), import("../ai-runs/plan.js")]);
  const s = parseAccountSettings(await aiAccountRow());
  return new Set(Object.keys(s.service_seats ?? {}));
}

/**
 * 옛 방식 구성원 전원의 이관 계획 — DB 소스는 지금 등록된 것(내장 self 제외). 공용 시트 계정은 늘 뺀다.
 *  humanOnly — 사람이 아닌 계정도 뺀다(자동 이관 — 자동화가 그 계정의 scope 에 기대고 있을 수 있다).
 */
export async function legacyMemberPlans(keep: boolean, opts: { humanOnly?: boolean } = {}): Promise<MigrationPlan[]> {
  await refreshSources(true);
  const sources = listSourceConfigs().map((s) => s.name).filter((n) => n !== SELF_SOURCE);
  return planMigration(await listMembers(), { sources, keep, seats: await sharedSeatMembers(), humanOnly: opts.humanOnly === true });
}

export interface MigrationResult { moved: Array<{ id: string; role: string; custom: boolean }>; skipped: Array<{ id: string; reason: string }>; dbGrants: number }

/**
 * 고른 계획을 저장한다 — DB 소스 지정을 **먼저** 넣고 역할을 바꾼다(역할이 먼저 바뀌면 그 사이 조회가 끊긴다. 옛 방식 구성원에게
 *  지정은 아무 효과가 없어 먼저 넣어도 넓어지지 않는다). 옮기지 않을 계획(role 없음)은 건너뛴다. 옛 scopes 값은 감사 로그(before)에 남는다.
 */
export async function applyMigrationPlans(picked: readonly MigrationPlan[], actor: string | null): Promise<MigrationResult> {
  const bySource = new Map<string, string[]>();
  for (const p of picked) if (p.role) for (const src of p.dbSources) bySource.set(src, [...(bySource.get(src) ?? []), p.id]);
  let dbGrants = 0;
  for (const [src, members] of bySource) dbGrants += await addDbSourceMembers(src, members, actor);
  const moved: MigrationResult["moved"] = [];
  const skipped: MigrationResult["skipped"] = [];
  for (const p of picked) {
    if (!p.role) { skipped.push({ id: p.id, reason: p.skip ?? "skip" }); continue; }
    await upsertMember({ id: p.id, role: p.role, grants: p.grants }, actor ?? undefined, "role-migration");
    moved.push({ id: p.id, role: p.role, custom: p.custom });
  }
  return { moved, skipped, dbGrants };
}

/**
 * 자동 이관을 켜나 — `LIVELY_ROLE_MIGRATION=auto`(또는 on) 일 때만. **기본은 끔**(2026-12-02 셀프호스트 사고).
 *  왜 끄나: 자동 이관은 게이트웨이를 올리기만 해도 구성원 권한을 바꾼다. 옛 scope 셋(items · context · memory)과 새 역할 사이는 정확히 같게 옮길 수
 *  없어(«맥락» · «코드» 가 합쳐졌다) 잃는 것이 없게 옮기면 얻는 것이 생긴다 — 레포 파일 읽기 · 미리보기 · 브로커 · 하네스 정의 보기 등. 그리고 옛 scope
 *  이름에 기대는 판정(공용 시트)이 뒤집혔다. 그래서 이관은 관리자가 미리보기(실제로 열리는 기능까지)를 보고 적용한다(org_member_role_apply).
 */
export const autoMigrationOn = (env: NodeJS.ProcessEnv = process.env): boolean => ["auto", "on"].includes((env.LIVELY_ROLE_MIGRATION || "").trim().toLowerCase());

/** 행의 권한 칸이 같은가 — 역할 · 개별 권한 · scopes(순서 무관). 되돌리기가 «자동 이관 뒤로 아무도 고치지 않았나» 를 이것으로 본다. */
function sameAccess(cur: { role?: unknown; grants?: unknown; scopes?: unknown }, rec: { role?: unknown; grants?: unknown; scopes?: unknown } | null): boolean {
  if (!rec) return false;
  const norm = (g: unknown): string => JSON.stringify(Object.entries(g && typeof g === "object" && !Array.isArray(g) ? g as Record<string, unknown> : {}).sort());
  const sc = (x: unknown): string => JSON.stringify((Array.isArray(x) ? x.map(String) : []).sort());
  return (cur.role ?? null) === (rec.role ?? null) && norm(cur.grants) === norm(rec.grants) && sc(cur.scopes) === sc(rec.scopes);
}

/**
 * 자동 이관이 꺼뜨린 공용 시트 되돌리기(2026-12-02 셀프호스트 사고) — 자동 이관(행위자 AUTO_MIGRATION_ACTOR)이 옮긴 공용 시트 계정 가운데
 *  **그 뒤로 권한 칸이 그대로인** 계정을 이관 전 값(감사 기록의 before: 역할 없음 · 옛 scopes)으로 되돌린다. 시트 판정은 옛 scope 이름을 기본 셋과 견주는데
 *  이관이 사본에 code · db 를 더해 시트를 껐다.
 *  · 공용 시트 계정만 — 다른 구성원은 이관된 채로 며칠씩 돌았을 수 있어(관리형 워크스페이스) 되돌리면 그것이 또 «업데이트가 바꾼 것» 이 된다.
 *  · 그 뒤로 누가 그 계정의 권한을 고쳤으면(사람이 시트를 손으로 살렸으면) 건드리지 않는다. 관리자가 적용한 이관(행위자 = 그 사람)도 보지 않는다.
 *  · 멱등 — 되돌린 계정은 역할이 없어 다시 걸리지 않고, 자동 이관은 공용 시트를 옮기지 않는다(role-migration.ts MigrationSkip).
 */
export async function restoreAutoMigratedSeats(opts: { only?: (memberId: string) => boolean } = {}): Promise<{ restored: string[] }> {
  const rows = (await itemsPool.query(
    `SELECT DISTINCT ON (entity_key) entity_key AS id, before, after FROM org_content_audit
      WHERE entity='org_member' AND source='role-migration' AND actor=$1
      ORDER BY entity_key, id DESC`, [AUTO_MIGRATION_ACTOR])).rows as Array<{ id: string; before: Record<string, unknown> | null; after: Record<string, unknown> | null }>;
  if (!rows.length) return { restored: [] };
  const seats = await sharedSeatMembers();
  const restored: string[] = [];
  for (const r of rows) {
    if (!seats.has(r.id) || (opts.only && !opts.only(r.id))) continue;
    const before = r.before;
    if (!before || before.role != null || !Array.isArray(before.scopes)) continue;   // 이관 전이 옛 방식이 아니면(있을 수 없는 행) 손대지 않는다
    const cur = await getMember(r.id);
    if (!cur || !cur.role || !sameAccess(cur, r.after)) continue;   // 그 뒤로 누가 고쳤다(또는 이미 되돌렸다)
    await upsertMember({ id: r.id, role: null, scopes: (before.scopes as unknown[]).map(String) }, AUTO_MIGRATION_ACTOR, "role-migration-restore-seat");
    restored.push(r.id);
  }
  if (restored.length) logger.warn({ restored }, "[role-migration] 자동 이관이 꺼뜨린 공용 시트를 이관 전 권한으로 되돌렸다");
  return { restored };
}

/**
 * 워크스페이스마다 도는 주기 정비(sessions/outbox-request-sweep.ts SWEEP_JOBS · member-role-migration).
 *  · 먼저 자동 이관이 꺼뜨린 공용 시트를 되돌린다(restoreAutoMigratedSeats — 켜고 끔과 무관).
 *  · 기본(자동 이관 끔): 새로 옮기지 않는다 — 게이트웨이를 올려도 구성원 권한은 그대로다. 이관은 관리자가 미리보기를 보고 적용한다(org_member_role_apply).
 *  · LIVELY_ROLE_MIGRATION=auto: 옛 방식 구성원을 **잃는 것 없이** 옮긴다(keep) — 공용 시트 계정 · 사람이 아닌 계정은 빼고.
 *  · 할 일이 없으면 조회 한두 번으로 끝난다(멱등).
 */
export async function sweepLegacyMembers(
  env: NodeJS.ProcessEnv = process.env,
  /** only — 이 구성원만(시험용: 같은 DB 를 쓰는 다른 시험의 구성원을 건드리지 않게). 운영 배선은 주지 않는다. */
  opts: { only?: (memberId: string) => boolean } = {},
): Promise<{ moved: number; restored: number }> {
  const { restored } = await restoreAutoMigratedSeats({ only: opts.only });
  if (!autoMigrationOn(env)) return { moved: 0, restored: restored.length };
  //  역할 칸은 행에서 꺼낸다(롤 창에 칸이 아직 없으면 NULL — 그때는 아래 계획도 전원을 옛 방식으로 보지만, 저장이 칸 없이 실패하고 다음 판에 다시 돈다).
  const any = await itemsPool.query(
    `SELECT 1 FROM org_member WHERE to_jsonb(org_member) ->> 'role' IS NULL AND scopes IS NOT NULL AND scopes <> '[]'::jsonb LIMIT 1`);
  if (!(any.rowCount ?? 0)) return { moved: 0, restored: restored.length };
  const plans = (await legacyMemberPlans(true, { humanOnly: true })).filter((p) => p.role && (!opts.only || opts.only(p.id)));
  if (!plans.length) return { moved: 0, restored: restored.length };
  const r = await applyMigrationPlans(plans, AUTO_MIGRATION_ACTOR);
  logger.info({ moved: r.moved.length, dbGrants: r.dbGrants }, "[role-migration] 옛 방식 구성원을 역할로 자동 이관(잃는 것 없이 · 켜 둔 워크스페이스)");
  return { moved: r.moved.length, restored: restored.length };
}
