// AI 계정 보관소 — 목록 · 차례 · 승격 · 할당의 저장(#6745). 누가 무엇을 할 수 있는지는 부르는 쪽이 본다. 고르는 규칙은 choose.ts 다.
//  자격(토큰 · 키)은 여기 없다. 표가 아직 없는 배포 창에서는 «적힌 것이 없다» 로 읽는다 — 이미 연결한 로그인은 행이 없어도 쓰인다.
import { itemsPool, one, q, type Db } from "../db/client.js";
import type { Account } from "./choose.js";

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

export const missingTable = (e: unknown): boolean => ["42P01", "42703"].includes((e as { code?: string })?.code ?? "");
const orEmpty = <T>(p: Promise<T[]>): Promise<T[]> => p.catch((e) => { if (missingTable(e)) return []; throw e; });
const orNull = <T>(p: Promise<T | null>): Promise<T | null> => p.catch((e) => { if (missingTable(e)) return null; throw e; });

const COLS = "kind, provider, id, owner_member, name, mine_sort, workspace_sort, shared_ref, shared_by, shared_at";
type Raw = Record<string, any>;
const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const iso = (v: unknown): string | null => (v ? new Date(v as string).toISOString() : null);
const rowOf = (r: Raw): AccountRow => ({
  kind: r.kind, provider: r.provider, id: r.id, owner: r.owner_member ?? null, name: r.name ?? null, mineSort: num(r.mine_sort), workspaceSort: num(r.workspace_sort),
  sharedRef: r.shared_ref ?? null, sharedBy: r.shared_by ?? null, sharedAt: iso(r.shared_at),
});
const assignedOf = (r: Raw): AssignedRow => ({ agentKey: r.agent_key, kind: r.kind, provider: r.provider, id: r.account_id, owner: r.owner_member, ref: r.ref ?? null, at: iso(r.created_at)! });

/** 워크스페이스 계정 — 정한 차례대로. */
export async function workspaceRows(db: Db = itemsPool): Promise<AccountRow[]> {
  return (await orEmpty(q(db, `SELECT ${COLS} FROM org_ai_account WHERE workspace_sort IS NOT NULL ORDER BY workspace_sort, created_at, id`, []))).map(rowOf);
}
/** 그 사람의 계정 가운데 적힌 것이 있는 것 — 정한 차례대로. */
export async function ownedRows(memberId: string, db: Db = itemsPool): Promise<AccountRow[]> {
  return (await orEmpty(q(db, `SELECT ${COLS} FROM org_ai_account WHERE owner_member=$1 ORDER BY mine_sort NULLS LAST, created_at, id`, [memberId]))).map(rowOf);
}
export async function accountRow(a: Account, db: Db = itemsPool): Promise<AccountRow | null> {
  const r = await orNull(one(db, `SELECT ${COLS} FROM org_ai_account WHERE kind=$1 AND provider=$2 AND id=$3`, [a.kind, a.provider, a.id]));
  return r ? rowOf(r) : null;
}
/** 할당 — 에이전트로 찾거나 주인으로 찾는다. 먼저 할당한 것이 앞이다. */
export async function assignedRows(o: { agentKey?: string; owner?: string }, db: Db = itemsPool): Promise<AssignedRow[]> {
  return (await orEmpty(q(db, `SELECT * FROM org_ai_account_agent WHERE ($1::text IS NULL OR agent_key=$1) AND ($2::text IS NULL OR owner_member=$2) ORDER BY created_at, account_id`,
    [o.agentKey ?? null, o.owner ?? null]))).map(assignedOf);
}
/** 이 에이전트가 워크스페이스 API 키를 쓰지 않게 관리자가 껐나. */
export async function keysOff(agentKey: string, db: Db = itemsPool): Promise<boolean> {
  return (await orNull(one(db, `SELECT keys_off FROM org_ai_agent_setting WHERE agent_key=$1`, [agentKey])))?.keys_off === true;
}
export async function setKeysOff(db: Db, agentKey: string, off: boolean, by: string): Promise<void> {
  await db.query(`INSERT INTO org_ai_agent_setting(agent_key, keys_off, updated_by) VALUES ($1,$2,$3)
    ON CONFLICT (agent_key) DO UPDATE SET keys_off=EXCLUDED.keys_off, updated_by=EXCLUDED.updated_by, updated_at=now()`, [agentKey, off, by]);
}

const COLUMN: Readonly<Record<keyof Settable, string>> = { owner: "owner_member", name: "name", mineSort: "mine_sort", workspaceSort: "workspace_sort", sharedRef: "shared_ref", sharedBy: "shared_by", sharedAt: "shared_at" };
/** 준 칸만 적는다. 행이 없으면 만든다. */
export async function putAccount(db: Db, a: Account, set: Settable): Promise<AccountRow> {
  const given = (Object.keys(COLUMN) as Array<keyof Settable>).filter((k) => set[k] !== undefined), names = given.map((k) => COLUMN[k]);
  const r = await one(db,
    `INSERT INTO org_ai_account(${["kind", "provider", "id", ...names].join(", ")}) VALUES (${[1, 2, 3, ...names.map((_, i) => i + 4)].map((i) => `$${i}`).join(", ")})
     ON CONFLICT (kind, provider, id) DO UPDATE SET ${[...names.map((c) => `${c}=EXCLUDED.${c}`), "updated_at=now()"].join(", ")} RETURNING ${COLS}`,
    [a.kind, a.provider, a.id, ...given.map((k) => set[k])]);
  return rowOf(r!);
}
/** 계정 하나를 목록과 할당에서 뺀다(자격은 부르는 쪽이 지운다). */
export async function dropAccount(db: Db, a: Account): Promise<void> {
  const args = [a.kind, a.provider, a.id];
  await db.query(`DELETE FROM org_ai_account WHERE kind=$1 AND provider=$2 AND id=$3`, args);
  await db.query(`DELETE FROM org_ai_account_agent WHERE kind=$1 AND provider=$2 AND account_id=$3`, args);
}
export async function assignAccount(db: Db, a: Account, o: { agentKey: string; owner: string; ref: string | null }): Promise<void> {
  await db.query(
    `INSERT INTO org_ai_account_agent(agent_key, kind, provider, account_id, owner_member, ref) VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (agent_key, kind, provider, account_id) DO UPDATE SET owner_member=EXCLUDED.owner_member, ref=EXCLUDED.ref, created_at=now()`,
    [o.agentKey, a.kind, a.provider, a.id, o.owner, o.ref]);
}
export async function unassignAccount(db: Db, a: Account, agentKey: string): Promise<boolean> {
  return !!(await db.query(`DELETE FROM org_ai_account_agent WHERE agent_key=$1 AND kind=$2 AND provider=$3 AND account_id=$4`, [agentKey, a.kind, a.provider, a.id])).rowCount;
}
/** 내 계정 · 워크스페이스 계정의 차례를 통째로 적는다(앞이 0). */
export async function orderMine(db: Db, owner: string, list: readonly Account[]): Promise<void> {
  for (const [i, a] of list.entries()) await putAccount(db, a, { mineSort: i, owner });
}
export async function orderWorkspace(db: Db, list: readonly Account[]): Promise<void> {
  for (const [i, a] of list.entries()) await putAccount(db, a, { workspaceSort: i });
}
/** 이 워크스페이스의 계정 목록을 고치는 동안 다른 쪽을 기다리게 한다(트랜잭션이 끝나면 풀린다). */
export async function lockAccounts(db: Db): Promise<void> {
  await db.query(`SELECT pg_advisory_xact_lock(hashtextextended('ai-accounts:' || COALESCE(NULLIF(current_setting('app.tenant_id', true), ''), '-'), 0))`);
}
