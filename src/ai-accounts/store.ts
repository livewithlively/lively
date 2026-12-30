// AI 계정 보관소 — 목록 · 차례 · 승격 · 할당 · 막힘의 저장(#6745). 누가 무엇을 할 수 있는지는 부르는 쪽이 본다. 고르는 규칙은 choose.ts 다.
//  자격(토큰 · 키)은 여기 없다. 표가 아직 없는 배포 창에서는 «적힌 것이 없다» 로 읽는다 — 이미 연결한 로그인은 행이 없어도 쓰인다.
import { dataStores } from "../db/data-stores.js";
import { itemsPool, one, q, type Db } from "../db/client.js";
import { accountId, type Account, type AccountBlock } from "./choose.js";

export interface AccountRow extends Account {
  /** 로그인한 사람. 워크스페이스에 바로 등록한 로그인과 API 키는 null. */
  owner: string | null;
  name: string | null;
  mineSort: number | null;
  /** null 이면 워크스페이스 계정이 아니다. */
  workspaceSort: number | null;
  /** 승격할 때의 로그인 표지. */
  sharedRef: string | null;
  sharedBy: string | null;
  sharedAt: string | null;
}
export interface AssignedRow extends Account { agentKey: string; owner: string; ref: string | null; at: string }
type Settable = Partial<Pick<AccountRow, "owner" | "name" | "mineSort" | "workspaceSort" | "sharedRef" | "sharedBy" | "sharedAt">>;
type Raw = Record<string, any>;

export const missingTable = (e: unknown): boolean => ["42P01", "42703"].includes((e as { code?: string })?.code ?? "");
/** 표가 없으면 «없다» 로 읽는다 — 트랜잭션 안에서는 그대로 던진다(이미 깨진 트랜잭션이라 삼키면 까닭이 엉뚱한 오류로 바뀐다). */
const orEmpty = <T>(db: Db, p: Promise<T[]>): Promise<T[]> => p.catch((e) => { if (db === itemsPool && missingTable(e)) return []; throw e; });
const orNull = <T>(db: Db, p: Promise<T | null>): Promise<T | null> => p.catch((e) => { if (db === itemsPool && missingTable(e)) return null; throw e; });
const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const iso = (v: unknown): string | null => (v ? new Date(v as string).toISOString() : null);

/**
 * 있으면 준 칸만 고치고, 없으면 만든다. `ON CONFLICT (칸)` 을 쓰지 않는다 — 초기화가 끝나면 기본키 앞에 워크스페이스 칸이 붙어(db/tenant-column) 그 표기가 42P10 으로 죽는다.
 *  표 · 칸 이름은 이 파일의 상수다.
 */
async function put(db: Db, table: string, key: Record<string, unknown>, set: Record<string, unknown>): Promise<void> {
  db=dataStores.agents(db);
  const ks = Object.keys(key), ss = Object.keys(set), args = [...Object.values(key), ...Object.values(set)];
  const update = `UPDATE ${table} SET ${[...ss.map((c, i) => `${c}=$${ks.length + i + 1}`), "updated_at=now()"].join(", ")} WHERE ${ks.map((c, i) => `${c}=$${i + 1}`).join(" AND ")}`;
  if ((await db.query(update, args)).rowCount) return;
  const made = await db.query(`INSERT INTO ${table}(${[...ks, ...ss].join(", ")}) VALUES (${args.map((_, i) => `$${i + 1}`).join(", ")}) ON CONFLICT DO NOTHING`, args);
  if (!made.rowCount) await db.query(update, args);   // 그 사이 다른 쪽이 만들었다
}

// ── 목록 ──────────────────────────────────────────────────────────────────────────────────
const COLS = "kind, provider, id, owner_member, name, mine_sort, workspace_sort, shared_ref, shared_by, shared_at";
const rowOf = (r: Raw): AccountRow => ({
  kind: r.kind, provider: r.provider, id: r.id, owner: r.owner_member ?? null, name: r.name ?? null, mineSort: num(r.mine_sort), workspaceSort: num(r.workspace_sort),
  sharedRef: r.shared_ref ?? null, sharedBy: r.shared_by ?? null, sharedAt: iso(r.shared_at),
});
/** 워크스페이스 계정 — 정한 차례대로. */
export async function workspaceRows(db: Db = itemsPool): Promise<AccountRow[]> {
  return (await orEmpty(db, q(db, `SELECT ${COLS} FROM org_ai_account WHERE workspace_sort IS NOT NULL ORDER BY workspace_sort, created_at, id`, []))).map(rowOf);
}
/** 그 사람의 계정 가운데 적힌 것이 있는 것 — 정한 차례대로. */
export async function ownedRows(memberId: string, db: Db = itemsPool): Promise<AccountRow[]> {
  return (await orEmpty(db, q(db, `SELECT ${COLS} FROM org_ai_account WHERE owner_member=$1 ORDER BY mine_sort NULLS LAST, created_at, id`, [memberId]))).map(rowOf);
}
export async function accountRow(a: Account, db: Db = itemsPool): Promise<AccountRow | null> {
  const r = await orNull(db, one(db, `SELECT ${COLS} FROM org_ai_account WHERE kind=$1 AND provider=$2 AND id=$3`, [a.kind, a.provider, a.id]));
  return r ? rowOf(r) : null;
}
const COLUMN: Readonly<Record<keyof Settable, string>> = { owner: "owner_member", name: "name", mineSort: "mine_sort", workspaceSort: "workspace_sort", sharedRef: "shared_ref", sharedBy: "shared_by", sharedAt: "shared_at" };
/** 준 칸만 적는다. 행이 없으면 만든다. */
export async function putAccount(db: Db, a: Account, set: Settable): Promise<void> {
  const given = (Object.keys(COLUMN) as Array<keyof Settable>).filter((k) => set[k] !== undefined);
  await put(db, "org_ai_account", { kind: a.kind, provider: a.provider, id: a.id }, Object.fromEntries(given.map((k) => [COLUMN[k], set[k]])));
}
/** 계정 하나를 목록과 할당에서 뺀다(자격은 부르는 쪽이 지운다). */
export async function dropAccount(db: Db, a: Account): Promise<void> {
  const args = [a.kind, a.provider, a.id];
  await dataStores.agents(db).query(`DELETE FROM org_ai_account WHERE kind=$1 AND provider=$2 AND id=$3`, args);
  await dataStores.agents(db).query(`DELETE FROM org_ai_account_agent WHERE kind=$1 AND provider=$2 AND account_id=$3`, args);
}
/** 내 계정 · 워크스페이스 계정의 차례를 통째로 적는다(앞이 0). */
export async function orderMine(db: Db, owner: string, list: readonly Account[]): Promise<void> {
  for (const [i, a] of list.entries()) await putAccount(db, a, { mineSort: i, owner });
}
export async function orderWorkspace(db: Db, list: readonly Account[]): Promise<void> {
  for (const [i, a] of list.entries()) await putAccount(db, a, { workspaceSort: i });
}

// ── 할당 ──────────────────────────────────────────────────────────────────────────────────
/** 에이전트로 찾거나 주인으로 찾는다. 먼저 할당한 것이 앞이다. */
export async function assignedRows(o: { agentKey?: string; owner?: string }, db: Db = itemsPool): Promise<AssignedRow[]> {
  const rows = await orEmpty(db, q(db, `SELECT * FROM org_ai_account_agent WHERE ($1::text IS NULL OR agent_key=$1) AND ($2::text IS NULL OR owner_member=$2) ORDER BY created_at, account_id`, [o.agentKey ?? null, o.owner ?? null]));
  return rows.map((r: Raw) => ({ agentKey: r.agent_key, kind: r.kind, provider: r.provider, id: r.account_id, owner: r.owner_member, ref: r.ref ?? null, at: iso(r.created_at)! }));
}
export async function assignAccount(db: Db, a: Account, o: { agentKey: string; owner: string; ref: string | null }): Promise<void> {
  await put(db, "org_ai_account_agent", { agent_key: o.agentKey, kind: a.kind, provider: a.provider, account_id: a.id }, { owner_member: o.owner, ref: o.ref });
}
export async function unassignAccount(db: Db, a: Account, agentKey: string): Promise<boolean> {
  return !!(await dataStores.agents(db).query(`DELETE FROM org_ai_account_agent WHERE agent_key=$1 AND kind=$2 AND provider=$3 AND account_id=$4`, [agentKey, a.kind, a.provider, a.id])).rowCount;
}
/** 주인이 아닌 사람의 일에도 쓰이는 로그인(할당 · 승격한 것)의 id. */
export async function lentLoginIds(db: Db = itemsPool): Promise<string[]> {
  return (await orEmpty(db, q(db, `SELECT id FROM org_ai_account WHERE kind='login' AND workspace_sort IS NOT NULL UNION SELECT account_id FROM org_ai_account_agent WHERE kind='login'`, []))).map((r: Raw) => String(r.id));
}
/** 이 에이전트가 워크스페이스 API 키를 써도 되는지 관리자가 정한 값. 정하지 않았으면 null. */
export async function keysSetting(agentKey: string, db: Db = itemsPool): Promise<boolean | null> {
  const r = await orNull(db, one(db, `SELECT use_keys FROM org_ai_agent_setting WHERE agent_key=$1`, [agentKey]));
  return r ? r.use_keys === true : null;
}
export async function setKeys(db: Db, agentKey: string, on: boolean, by: string): Promise<void> {
  await put(db, "org_ai_agent_setting", { agent_key: agentKey }, { use_keys: on, updated_by: by });
}

// ── 막힘 — 사용 한도 · 로그인 끊김 · 구독을 쓸 수 없음. 실행이 그 까닭으로 끝났을 때 적고, 다음 실행을 띄우기 전에 본다. ──
/** again = 거절된 뒤 다시 해 봤는데 또 거절됐다 — 정리 업무가 적고, 정리 업무만 본다(duty.ts). */
export async function blockOf(a: Account, db: Db = itemsPool): Promise<AccountBlock & { again: boolean }> {
  const r = await orNull(db, one(db, `SELECT * FROM org_model_account_state WHERE account_key=$1`, [accountId(a)]));
  return { limitedUntil: r?.limited_until ? +new Date(r.limited_until) : null, refusedAt: r?.login_failed_at ? +new Date(r.login_failed_at) : null, ...(r?.login_failed_at && r.login_failed_why === "plan" ? { plan: true } : {}), again: r?.login_failed_again === true };
}
/** null 이면 막힘을 지운다(잘 돌았거나 다시 로그인했다). */
export async function setBlock(a: Account, b: AccountBlock | null, db: Db = itemsPool): Promise<void> {
  const at = (ms: number | null): Date | null => (ms === null ? null : new Date(ms));
  try {
    if (!b) await dataStores.agents(db).query(`DELETE FROM org_model_account_state WHERE account_key=$1`, [accountId(a)]);
    else await put(db, "org_model_account_state", { account_key: accountId(a) }, { limited_until: at(b.limitedUntil), login_failed_at: at(b.refusedAt) });
    //  한도에 닿았으면 로그인은 살아 있었다 — 그 전에 되풀이해 거절된 것을 다음 거절에 이어서 세지 않는다.
    if (b && b.refusedAt === null) await markRefusedAgain(a, false, db);
    //  거절된 까닭 — 비어 있으면 로그인이다. 위와 따로, 맨 나중에 쓴다 — 이 칸이 아직 없는 배포 창에서도 막힘은 적힌다.
    if (b) await dataStores.agents(db).query(`UPDATE org_model_account_state SET login_failed_why=$2 WHERE account_key=$1 AND login_failed_why IS DISTINCT FROM $2`, [accountId(a), b.refusedAt !== null && b.plan ? "plan" : null]);
  } catch (e) { if (!missingTable(e)) throw e; }
}

/** setBlock 이 적은 거절이 «다시 해 봤는데 또» 인가. 따로 쓴다 — 이 칸이 아직 없는 배포 창에서도 거절은 적힌다. */
export async function markRefusedAgain(a: Account, again: boolean, db: Db = itemsPool): Promise<void> {
  try { await dataStores.agents(db).query(`UPDATE org_model_account_state SET login_failed_again=$2 WHERE account_key=$1`, [accountId(a), again]); } catch (e) { if (!missingTable(e)) throw e; }
}

/** 이 워크스페이스의 계정 목록을 고치는 동안 다른 쪽을 기다리게 한다(트랜잭션이 끝나면 풀린다). */
export async function lockAccounts(db: Db): Promise<void> {
  await db.query(`SELECT pg_advisory_xact_lock(hashtextextended('ai-accounts:' || COALESCE(NULLIF(current_setting('app.tenant_id', true), ''), '-'), 0))`);
}
