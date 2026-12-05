// 암호 관리(#5918) — 행 읽고 쓰기만 한다. 판정은 plan.ts · 사람 길은 routes.ts · AI 도구는 capabilities/vault.ts.
//  ⚠ 값(아이디 · 비밀번호 · 씨앗)은 늘 secret-box 로 잠가 둔다(_enc). 이 파일 밖으로 평문이 나가는 길은 둘뿐이다:
//   ① revealItemValue — 사람 화면이 [보기]·[복사] 를 눌렀을 때(routes.ts 의 사람 문을 지난 뒤)
//   ② fillValue — AI 가 넣기를 부탁했을 때, 곧바로 기기 열쇠로 잠근다(capabilities/vault.ts).
//  모든 조회는 요청 컨텍스트(RLS)의 테넌트로 좁혀진다. 표 셋은 db_query 에서 막혀 있다(db/firewall.ts DENIED_TABLES).
import { randomUUID } from "node:crypto";
import { itemsPool } from "../db/client.js";
import { encryptSecret, tryDecryptSecret } from "../org/credentials/secret-box.js";
import { memberTeams } from "../v6/team-store.js";
import type { AiPolicy, ItemPatch, VaultField } from "./plan.js";
import { parseOtpSeed, totpCode } from "./totp.js";

const iso = (v: unknown): string | null => (v instanceof Date ? v.toISOString() : typeof v === "string" ? v : null);

export interface VaultItem {
  id: string;
  owner: string;                 // member:<id> | team:<id>
  title: string;
  hosts: string[];
  ai_policy: AiPolicy;
  note: string | null;
  fields: VaultField[];          // 들어 있는 칸
  created_by: string | null;
  updated_by: string | null;
  created_at: string | null;
  updated_at: string | null;
  last_used_at: string | null;
}

const ITEM_COLS = `id, owner, title, hosts, ai_policy, note, created_by, updated_by, created_at, updated_at, last_used_at,
  (username_enc IS NOT NULL) AS has_username, (password_enc IS NOT NULL) AS has_password, (otp_enc IS NOT NULL) AS has_otp`;

function itemOf(r: Record<string, unknown>): VaultItem {
  const fields: VaultField[] = [];
  if (r.has_username) fields.push("username");
  if (r.has_password) fields.push("password");
  if (r.has_otp) fields.push("otp");
  return {
    id: String(r.id), owner: String(r.owner), title: String(r.title),
    hosts: Array.isArray(r.hosts) ? (r.hosts as unknown[]).map(String) : [],
    ai_policy: (["always", "ask", "never"].includes(String(r.ai_policy)) ? r.ai_policy : "ask") as AiPolicy,
    note: (r.note as string | null) ?? null, fields,
    created_by: (r.created_by as string | null) ?? null, updated_by: (r.updated_by as string | null) ?? null,
    created_at: iso(r.created_at), updated_at: iso(r.updated_at), last_used_at: iso(r.last_used_at),
  };
}

/** 이 사람이 볼 수 있는 칸의 주인 열쇠 — 자기 것 + 속한 팀(활성) 것. */
export async function ownerKeysOf(memberId: string): Promise<{ owners: string[]; teams: Array<{ id: number; name: string }> }> {
  const teams = (await memberTeams(memberId)).map((t) => ({ id: Number(t.id), name: String(t.name || t.key) }));
  return { owners: [`member:${memberId}`, ...teams.map((t) => `team:${t.id}`)], teams };
}

export async function listItems(owners: readonly string[]): Promise<VaultItem[]> {
  if (!owners.length) return [];
  const r = await itemsPool.query(`SELECT ${ITEM_COLS} FROM vault_item WHERE owner = ANY($1::text[]) ORDER BY lower(title), id`, [owners]);
  return (r.rows as Record<string, unknown>[]).map(itemOf);
}

export async function getItem(id: string): Promise<VaultItem | null> {
  const row = (await itemsPool.query(`SELECT ${ITEM_COLS} FROM vault_item WHERE id=$1`, [id])).rows[0] as Record<string, unknown> | undefined;
  return row ? itemOf(row) : null;
}

const enc = (v: string | null | undefined): string | null | undefined => (v === undefined ? undefined : v === null ? null : encryptSecret(v));

export async function createItem(owner: string, p: ItemPatch, by: string): Promise<VaultItem> {
  const id = `vi_${randomUUID()}`;
  await itemsPool.query(
    `INSERT INTO vault_item(id, owner, title, hosts, username_enc, password_enc, otp_enc, note, ai_policy, created_by, updated_by)
     VALUES ($1,$2,$3,$4::text[],$5,$6,$7,$8,$9,$10,$10)`,
    [id, owner, p.title, p.hosts ?? [], enc(p.username) ?? null, enc(p.password) ?? null, enc(p.otp) ?? null, p.note ?? null, p.ai_policy ?? "ask", by],
  );
  return (await getItem(id)) as VaultItem;
}

export async function updateItem(id: string, p: ItemPatch, by: string): Promise<VaultItem | null> {
  const sets: string[] = [];
  const vals: unknown[] = [];
  const put = (col: string, v: unknown, cast = ""): void => { vals.push(v); sets.push(`${col}=$${vals.length}${cast}`); };
  if (p.title !== undefined) put("title", p.title);
  if (p.hosts !== undefined) put("hosts", p.hosts, "::text[]");
  if (p.username !== undefined) put("username_enc", enc(p.username));
  if (p.password !== undefined) put("password_enc", enc(p.password));
  if (p.otp !== undefined) put("otp_enc", enc(p.otp));
  if (p.note !== undefined) put("note", p.note);
  if (p.ai_policy !== undefined) put("ai_policy", p.ai_policy);
  put("updated_by", by);
  vals.push(id);
  await itemsPool.query(`UPDATE vault_item SET ${sets.join(", ")}, updated_at=now() WHERE id=$${vals.length}`, vals);
  return getItem(id);
}

export async function deleteItem(id: string): Promise<boolean> {
  return ((await itemsPool.query(`DELETE FROM vault_item WHERE id=$1`, [id])).rowCount ?? 0) > 0;
}

/** 칸의 평문 하나(사람 화면의 [보기]·[복사] 또는 기기 앞으로 잠그기 직전). otp 는 씨앗이 아니라 지금의 번호. */
export async function itemValue(id: string, field: VaultField): Promise<string | null> {
  const col = field === "username" ? "username_enc" : field === "password" ? "password_enc" : "otp_enc";
  const row = (await itemsPool.query(`SELECT ${col} AS v FROM vault_item WHERE id=$1`, [id])).rows[0] as { v: string | null } | undefined;
  if (!row?.v) return null;
  const plain = tryDecryptSecret(row.v);
  if (plain === null) throw new Error("저장된 값을 풀지 못했습니다(게이트웨이 비밀 열쇠가 바뀌었을 수 있습니다) — 값을 다시 넣어 주세요");
  if (field !== "otp") return plain;
  const seed = parseOtpSeed(plain);
  return seed ? totpCode(seed) : null;
}

/** 일회용 번호의 주기(초) — 화면이 남은 초를 그린다. */
export async function otpPeriod(id: string): Promise<number> {
  const row = (await itemsPool.query(`SELECT otp_enc AS v FROM vault_item WHERE id=$1`, [id])).rows[0] as { v: string | null } | undefined;
  const plain = row?.v ? tryDecryptSecret(row.v) : null;
  return (plain && parseOtpSeed(plain)?.period) || 30;
}

export async function touchItem(id: string): Promise<void> {
  await itemsPool.query(`UPDATE vault_item SET last_used_at=now() WHERE id=$1`, [id]);
}

// ── 기기 ─────────────────────────────────────────────────────────────────────────────

export interface VaultDevice {
  id: string;
  member_id: string;
  key_id: string;
  label: string;
  enc_pub: string;
  sign_pub: string;
  created_at: string | null;
  last_seen_at: string | null;
  revoked_at: string | null;
}
const DEV_COLS = `id, member_id, key_id, label, enc_pub, sign_pub, created_at, last_seen_at, revoked_at`;
function devOf(r: Record<string, unknown>): VaultDevice {
  return {
    id: String(r.id), member_id: String(r.member_id), key_id: String(r.key_id), label: String(r.label), enc_pub: String(r.enc_pub), sign_pub: String(r.sign_pub),
    created_at: iso(r.created_at), last_seen_at: iso(r.last_seen_at), revoked_at: iso(r.revoked_at),
  };
}

export async function listDevices(memberId: string, opts: { active?: boolean } = {}): Promise<VaultDevice[]> {
  const r = await itemsPool.query(
    `SELECT ${DEV_COLS} FROM vault_device WHERE member_id=$1 ${opts.active ? "AND revoked_at IS NULL" : ""} ORDER BY created_at DESC`, [memberId]);
  return (r.rows as Record<string, unknown>[]).map(devOf);
}

export async function deviceByKey(memberId: string, keyId: string): Promise<VaultDevice | null> {
  const row = (await itemsPool.query(`SELECT ${DEV_COLS} FROM vault_device WHERE member_id=$1 AND key_id=$2 AND revoked_at IS NULL`, [memberId, keyId])).rows[0];
  return row ? devOf(row as Record<string, unknown>) : null;
}

export async function addDevice(d: { member_id: string; key_id: string; label: string; enc_pub: string; sign_pub: string }): Promise<VaultDevice> {
  const id = `vd_${randomUUID()}`;
  await itemsPool.query(
    `INSERT INTO vault_device(id, member_id, key_id, label, enc_pub, sign_pub, last_seen_at) VALUES ($1,$2,$3,$4,$5,$6,now())`,
    [id, d.member_id, d.key_id, d.label, d.enc_pub, d.sign_pub]);
  return (await listDevices(d.member_id)).find((x) => x.id === id) as VaultDevice;
}

export async function revokeDevice(memberId: string, id: string, by: string): Promise<boolean> {
  const r = await itemsPool.query(`UPDATE vault_device SET revoked_at=now(), revoked_by=$3 WHERE id=$1 AND member_id=$2 AND revoked_at IS NULL`, [id, memberId, by]);
  return (r.rowCount ?? 0) > 0;
}

export async function seeDevice(id: string): Promise<void> {
  await itemsPool.query(`UPDATE vault_device SET last_seen_at=now() WHERE id=$1`, [id]);
}

// ── 쓴 기록 ──────────────────────────────────────────────────────────────────────────

export type UseOutcome = "sent" | "filled" | "declined" | "refused" | "failed";
export interface VaultUse {
  id: number; item_id: string; item_title: string | null; member_id: string; session_id: string | null;
  field: VaultField; host: string | null; outcome: UseOutcome; reason: string | null; at: string | null;
}

let lastSweep = 0;
export async function logUse(u: { item_id: string; member_id: string; session_id: string | null; field: VaultField; outcome: UseOutcome; reason?: string | null; host?: string | null }): Promise<number> {
  const r = await itemsPool.query(
    `INSERT INTO vault_use(item_id, member_id, session_id, field, outcome, reason, host) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [u.item_id, u.member_id, u.session_id, u.field, u.outcome, u.reason ?? null, u.host ?? null]);
  //  90일 지난 기록은 한 시간에 한 번 치운다(쓰는 길에서 — 읽기 길이 지우지 않게).
  if (Date.now() - lastSweep > 3_600_000) { lastSweep = Date.now(); await itemsPool.query(`DELETE FROM vault_use WHERE at < now() - interval '90 days'`).catch(() => {}); }
  return Number((r.rows[0] as { id: unknown }).id);
}

export async function finishUse(id: number, outcome: UseOutcome, reason: string | null, host: string | null): Promise<void> {
  await itemsPool.query(`UPDATE vault_use SET outcome=$2, reason=$3, host=COALESCE($4, host) WHERE id=$1`, [id, outcome, reason, host]);
}

/** 기록 — 볼 수 있는 칸들의 것(팀 칸은 팀원 누구의 AI 가 썼는지까지 보인다). 90일이 지난 것은 지운다. */
export async function listUses(itemIds: readonly string[], limit = 200): Promise<VaultUse[]> {
  if (!itemIds.length) return [];
  const r = await itemsPool.query(
    `SELECT u.id, u.item_id, i.title AS item_title, u.member_id, u.session_id, u.field, u.host, u.outcome, u.reason, u.at
       FROM vault_use u LEFT JOIN vault_item i ON i.id=u.item_id
      WHERE u.item_id = ANY($1::text[]) ORDER BY u.id DESC LIMIT $2`, [itemIds, Math.max(1, Math.min(500, limit))]);
  return (r.rows as Record<string, unknown>[]).map((x) => ({
    id: Number(x.id), item_id: String(x.item_id), item_title: (x.item_title as string | null) ?? null, member_id: String(x.member_id),
    session_id: (x.session_id as string | null) ?? null, field: x.field as VaultField, host: (x.host as string | null) ?? null,
    outcome: x.outcome as UseOutcome, reason: (x.reason as string | null) ?? null, at: iso(x.at),
  }));
}
