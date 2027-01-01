// 앱 자격 — 행 읽고 쓰기만 한다. 판정은 plan.ts · 부르기는 call.ts.
//  ⚠ 모든 조회는 요청 컨텍스트(RLS)의 테넌트로 좁혀진다 — 앱 자격 호출은 늘 요청 안(앱 서버의 REST)에서 돈다.
import { dataStores } from "../../db/data-stores.js";
import { itemsPool } from "../../db/client.js";
import { currentTenant } from "../../org/tenant-context.js";
import type { AppCredentialInput, AppCredentialRow, CredHeader } from "./plan.js";

const COLS = `id, app_id, enabled, hosts, headers, note, created_at, updated_at, updated_by`;
const iso = (v: unknown): string | null => (v instanceof Date ? v.toISOString() : typeof v === "string" ? v : null);

function headersOf(v: unknown): CredHeader[] {
  if (!Array.isArray(v)) return [];
  return v.map((h) => {
    const o = (h && typeof h === "object" ? h : {}) as Record<string, unknown>;
    const r = (o.secret_ref && typeof o.secret_ref === "object" ? o.secret_ref : {}) as Record<string, unknown>;
    return {
      name: String(o.name ?? ""), prefix: typeof o.prefix === "string" ? o.prefix : "",
      secret_ref: { owner: String(r.owner ?? "gateway"), kind: String(r.kind ?? ""), scope_key: String(r.scope_key ?? "") },
    };
  });
}
function norm(r: Record<string, unknown>): AppCredentialRow {
  return {
    id: String(r.id), app_id: String(r.app_id), enabled: r.enabled === true,
    hosts: Array.isArray(r.hosts) ? (r.hosts as unknown[]).map(String) : [], headers: headersOf(r.headers),
    note: (r.note as string | null) ?? null, created_at: iso(r.created_at), updated_at: iso(r.updated_at), updated_by: (r.updated_by as string | null) ?? null,
  };
}

export async function listAppCredentials(o: { appId?: string } = {}): Promise<AppCredentialRow[]> {
  const r = o.appId
    ? await itemsPool.query(`SELECT ${COLS} FROM org_app_credential WHERE app_id=$1 ORDER BY id`, [o.appId])
    : await itemsPool.query(`SELECT ${COLS} FROM org_app_credential ORDER BY id`);
  return (r.rows as Record<string, unknown>[]).map(norm);
}

export async function getAppCredential(id: string): Promise<AppCredentialRow | null> {
  const row = (await itemsPool.query(`SELECT ${COLS} FROM org_app_credential WHERE id=$1`, [id])).rows[0] as Record<string, unknown> | undefined;
  return row ? norm(row) : null;
}

/** 저장 — 있으면 고치고 없으면 만든다. */
export async function upsertAppCredential(c: AppCredentialInput, actor: string): Promise<AppCredentialRow> {
  const r = await dataStores.auth(itemsPool).query(
    `INSERT INTO org_app_credential(id, app_id, enabled, hosts, headers, note, updated_at, updated_by)
     VALUES ($1,$2,$3,$4::text[],$5::jsonb,$6,now(),$7)
     ON CONFLICT (tenant_id, id) DO UPDATE SET
       app_id=EXCLUDED.app_id, enabled=EXCLUDED.enabled, hosts=EXCLUDED.hosts, headers=EXCLUDED.headers, note=EXCLUDED.note,
       updated_at=now(), updated_by=EXCLUDED.updated_by
     RETURNING ${COLS}`,
    [c.id, c.app_id, c.enabled, c.hosts, JSON.stringify(c.headers), c.note, actor]);
  return norm(r.rows[0] as Record<string, unknown>);
}

/** 지운다. 호출 기록은 보존 기간까지 남긴다(누가 무엇을 불렀나). */
export async function removeAppCredential(id: string): Promise<boolean> {
  const r = await dataStores.auth(itemsPool).query(`DELETE FROM org_app_credential WHERE id=$1`, [id]);
  return (r.rowCount ?? 0) > 0;
}

export interface CredentialCallRecord {
  credential_id: string; app_id: string; member: string | null; job_id: number | null; method: string;
  host: string; path: string; status: number | null; ok: boolean; error: string | null; ms: number | null;
}

export const CALL_LOG_DAYS = 30;
const PRUNE_EVERY_MS = 60 * 60_000;
/** 워크스페이스마다 마지막으로 치운 때(프로세스 기억) — 한 시간에 한 번만 지운다. */
const lastPrune = new Map<string, number>();

/** 앱이 자격으로 부른 기록 — 메서드 · 호스트 · 경로 · 상태 · 결과만(본문은 적지 않는다). 한 시간에 한 번 30일 지난 기록을 치운다. */
export async function logCredentialCall(c: CredentialCallRecord, now: number = Date.now()): Promise<void> {
  await dataStores.auth(itemsPool).query(
    `INSERT INTO org_app_credential_call(credential_id, app_id, member, job_id, method, host, path, status, ok, error, ms) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [c.credential_id, c.app_id, c.member, c.job_id, c.method, c.host.slice(0, 255), c.path.slice(0, 1000), c.status, c.ok, c.error ? c.error.slice(0, 300) : null, c.ms]);
  const tk = currentTenant()?.id ?? "";
  if (now - (lastPrune.get(tk) ?? 0) < PRUNE_EVERY_MS) return;
  lastPrune.set(tk, now);
  if (lastPrune.size > 5000) lastPrune.clear();
  await pruneCredentialCalls().catch(() => { /* 보존 정리는 다음 기회 */ });
}

export async function recentCredentialCalls(credentialId: string, limit = 20): Promise<Array<Record<string, unknown>>> {
  const r = await itemsPool.query(
    `SELECT id, app_id, member, job_id, method, host, path, status, ok, error, ms, at FROM org_app_credential_call WHERE credential_id=$1 ORDER BY id DESC LIMIT $2`,
    [credentialId, Math.max(1, Math.min(100, limit))]);
  return (r.rows as Record<string, unknown>[]).map((x) => ({ ...x, id: Number(x.id), job_id: x.job_id == null ? null : Number(x.job_id), at: iso(x.at) }));
}

/** 보존 — 호출 기록은 30일. 지운 수. */
export async function pruneCredentialCalls(days = CALL_LOG_DAYS): Promise<number> {
  const r = await dataStores.auth(itemsPool).query(`DELETE FROM org_app_credential_call WHERE at < now() - make_interval(days => $1::int)`, [days]);
  return r.rowCount ?? 0;
}
