// 암호 관리(#5918) — 행 읽고 쓰기만 한다. 판정은 plan.ts · 사람 길은 routes.ts · AI 도구는 tools.ts.
//  두 가지 칸이 있다 — store = server(팀 공용 · 옛 개인 칸: 값을 secret-box 로 잠가 _enc 칸에) | device(개인 칸: 값은 그 컴퓨터에만 — local.ts).
//   device 칸은 _enc 칸이 늘 비었고, 서버는 그 값을 꺼낼 길이 없다(itemValue 가 null).
//  ⚠ server 칸의 값(아이디 · 비밀번호 · 씨앗)은 늘 secret-box 로 잠가 둔다(_enc). 이 파일 밖으로 평문이 나가는 길은 둘뿐이다:
//   ① revealItemValue — 사람 화면이 [보기]·[복사] 를 눌렀을 때(routes.ts 의 사람 문을 지난 뒤)
//   ② fillValue — AI 가 넣기를 부탁했을 때, 곧바로 기기 열쇠로 잠근다(tools.ts).
//  모든 조회는 요청 컨텍스트(RLS)의 테넌트로 좁혀진다. 표 셋은 db_query 에서 막혀 있다(db/firewall.ts DENIED_TABLES).
import { randomUUID } from "node:crypto";
import type pg from "pg";
import { lively } from "./lively.js";
import type { AiPolicy, ItemPatch, VaultField } from "./plan.js";
import { parseOtpSeed, totpCode } from "./totp.js";

const iso = (v: unknown): string | null => (v instanceof Date ? v.toISOString() : typeof v === "string" ? v : null);

export interface VaultItem {
  id: string;
  owner: string;                 // member:<id> | group:<id>(공유 그룹) | team:<id>(옛 팀 공유 칸)
  title: string;
  hosts: string[];
  ai_policy: AiPolicy;
  note: string | null;
  fields: VaultField[];          // 들어 있는 칸
  store: "server" | "device";    // 값이 있는 곳 — device = 그 컴퓨터에만(서버에는 값이 없다)
  device_key: string | null;     // store=device 일 때 값을 가진 컴퓨터(vault_device.key_id) — 처음 저장한 컴퓨터
  holders: string[];             // store=device 일 때 값을 가진 컴퓨터 전부(처음 컴퓨터 + 다른 컴퓨터 승인으로 받은 컴퓨터) — 값은 없다
  people: string[];              // 이 계정에 붙인 사람 — member:<id> | name:<글>(plan.ts normalizePeople). 볼 수 있는 사람과는 상관없다
  created_by: string | null;
  updated_by: string | null;
  created_at: string | null;
  updated_at: string | null;
  last_used_at: string | null;
}

const ITEM_COLS = `id, owner, title, hosts, ai_policy, note, created_by, updated_by, created_at, updated_at, last_used_at, store, device_key, device_fields, device_keys, people,
  (username_enc IS NOT NULL) AS has_username, (password_enc IS NOT NULL) AS has_password, (otp_enc IS NOT NULL) AS has_otp`;

/** DB 행 → 칸(시험이 device 행의 칸 종류 규칙을 직접 본다). */
export function itemOf(r: Record<string, unknown>): VaultItem {
  //  device 칸의 칸 종류는 컴퓨터가 알려 준 목록(device_fields)이다 — _enc 칸은 비어 있으니 거기서 읽으면 «아무것도 없다» 가 된다.
  const device = r.store === "device";
  const fields: VaultField[] = [];
  if (device) {
    const df = Array.isArray(r.device_fields) ? (r.device_fields as unknown[]).map(String) : [];
    for (const f of ["username", "password", "otp"] as const) if (df.includes(f)) fields.push(f);
  } else {
    if (r.has_username) fields.push("username");
    if (r.has_password) fields.push("password");
    if (r.has_otp) fields.push("otp");
  }
  return {
    id: String(r.id), owner: String(r.owner), title: String(r.title),
    hosts: Array.isArray(r.hosts) ? (r.hosts as unknown[]).map(String) : [],
    ai_policy: (["always", "ask", "never"].includes(String(r.ai_policy)) ? r.ai_policy : "ask") as AiPolicy,
    note: (r.note as string | null) ?? null, fields,
    store: device ? "device" : "server", device_key: device ? ((r.device_key as string | null) ?? null) : null,
    holders: device ? [...new Set([r.device_key, ...(Array.isArray(r.device_keys) ? (r.device_keys as unknown[]) : [])].filter((x): x is string => typeof x === "string" && !!x))] : [],
    people: Array.isArray(r.people) ? (r.people as unknown[]).map(String) : [],
    created_by: (r.created_by as string | null) ?? null, updated_by: (r.updated_by as string | null) ?? null,
    created_at: iso(r.created_at), updated_at: iso(r.updated_at), last_used_at: iso(r.last_used_at),
  };
}

/** 이 사람이 볼 수 있는 칸의 주인 열쇠 — 자기 것 + 속한 공유 그룹 것 + 속한 조직 팀(옛 팀 공유 칸 — 2026-12-06 전에 만든 것) 것. */
export async function ownerKeysOf(memberId: string): Promise<{ owners: string[]; teams: Array<{ id: number; name: string }>; groups: VaultGroup[] }> {
  const [teamRows, groups] = await Promise.all([lively.memberTeams(memberId), groupsOf(memberId)]);
  const teams = teamRows.map((t) => ({ id: Number(t.id), name: String(t.name || t.key) }));
  return { owners: [`member:${memberId}`, ...groups.map((g) => `group:${g.id}`), ...teams.map((t) => `team:${t.id}`)], teams, groups };
}

// ── 공유 그룹 ──────────────────────────────────────────────────────────────────────────────────
//  사람이 직접 만들고 이름 짓고 사람을 고른다(조직 팀에서 저절로 생기지 않는다 — 원준 2026-12-06 «누구 맘대로 근로팀 금고»).
//  그룹 사람이면 누구나 이름 · 사람을 고친다. 그룹의 로그인 값은 팀 공유 칸처럼 서버에 잠가 둔다(store = server).
export interface VaultGroup { id: string; name: string; members: string[]; created_by: string | null; created_at: string | null }

const GROUP_SELECT = `SELECT g.id, g.name, g.created_by, g.created_at,
    (SELECT array_agg(gm.member_id ORDER BY gm.added_at, gm.member_id) FROM vault_group_member gm WHERE gm.group_id = g.id) AS members
  FROM vault_group g`;
const groupOf = (r: Record<string, unknown>): VaultGroup => ({
  id: String(r.id), name: String(r.name), members: Array.isArray(r.members) ? (r.members as unknown[]).map(String) : [],
  created_by: (r.created_by as string | null) ?? null, created_at: iso(r.created_at),
});

/** 이 사람이 든 공유 그룹(이름 순). */
export async function groupsOf(memberId: string): Promise<VaultGroup[]> {
  const r = await lively.db.query(`${GROUP_SELECT} WHERE EXISTS (SELECT 1 FROM vault_group_member m WHERE m.group_id = g.id AND m.member_id = $1) ORDER BY lower(g.name), g.id`, [memberId]);
  return (r.rows as Record<string, unknown>[]).map(groupOf);
}
export async function getGroup(id: string): Promise<VaultGroup | null> {
  const row = (await lively.db.query(`${GROUP_SELECT} WHERE g.id = $1`, [id])).rows[0] as Record<string, unknown> | undefined;
  return row ? groupOf(row) : null;
}
/** 주어진 id 중 그룹에 넣을 수 있는 사람(활성 · 사람 구성원 — AI 구성원은 넣지 않는다). */
export async function humanMemberIdsAmong(ids: readonly string[]): Promise<string[]> {
  if (!ids.length) return [];
  const r = await lively.db.query<{ id: string }>(`SELECT id FROM org_member WHERE id = ANY($1::text[]) AND state = 'active' AND kind = 'human'`, [ids]);
  return r.rows.map((x) => String(x.id));
}
async function putMembers(c: pg.PoolClient, groupId: string, members: readonly string[], by: string): Promise<void> {
  await c.query(`DELETE FROM vault_group_member WHERE group_id = $1 AND NOT (member_id = ANY($2::text[]))`, [groupId, members]);
  for (const m of members) await c.query(`INSERT INTO vault_group_member(group_id, member_id, added_by) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [groupId, m, by]);
}
export async function createGroup(name: string, members: readonly string[], by: string): Promise<VaultGroup> {
  const id = `vg_${randomUUID()}`;
  await lively.withTx(async (c) => {
    await c.query(`INSERT INTO vault_group(id, name, created_by, updated_by) VALUES ($1,$2,$3,$3)`, [id, name, by]);
    await putMembers(c, id, members, by);
  });
  return (await getGroup(id))!;
}
/**
 * 그룹 줄을 잠그고 지금 사람으로 판정한다 — 없거나 actor 가 안 들었으면 null.
 *  같은 그룹을 고치는 · 나가는 · 지우는 · 그 그룹에 저장하는 요청은 이 잠금에서 한 줄로 선다.
 *  (잠그지 않으면 둘이 동시에 나가 아무도 없는 그룹이 되거나, 지우는 사이 저장된 칸이 주인 없이 남는다.)
 */
async function lockedGroup(c: pg.PoolClient, id: string, actor: string, mode: "UPDATE" | "SHARE"): Promise<{ name: string; members: string[] } | null> {
  const row = (await c.query(`SELECT name FROM vault_group WHERE id = $1 FOR ${mode}`, [id])).rows[0] as { name?: string } | undefined;
  if (!row) return null;
  const members = (await c.query(`SELECT member_id FROM vault_group_member WHERE group_id = $1 ORDER BY added_at, member_id`, [id])).rows.map((r) => String((r as { member_id: string }).member_id));
  return members.includes(actor) ? { name: String(row.name), members } : null;
}
/**
 * 이름 · 사람 고치기 — plan 은 잠근 뒤의 지금 사람을 받아 바꿀 것(준 것만)을 돌려준다(던지면 아무것도 바뀌지 않는다).
 *  사람은 통째로 바꾼다. actor 가 그 그룹에 없으면 null.
 */
export async function editGroup(id: string, actor: string, plan: (now: { name: string; members: string[] }) => { name?: string; members?: readonly string[] }): Promise<VaultGroup | null> {
  const done = await lively.withTx(async (c) => {
    const now = await lockedGroup(c, id, actor, "UPDATE");
    if (!now) return false;
    const p = plan(now);
    await c.query(`UPDATE vault_group SET name = COALESCE($2, name), updated_by = $3, updated_at = now() WHERE id = $1`, [id, p.name ?? null, actor]);
    if (p.members) await putMembers(c, id, p.members, actor);
    return true;
  });
  return done ? getGroup(id) : null;
}
/** 빈 그룹만 지운다. actor 가 그 그룹에 없으면 null · 로그인이 남았으면 { left: n }(아무것도 안 지운다). */
export async function deleteEmptyGroup(id: string, actor: string): Promise<{ deleted: true } | { left: number; name: string } | null> {
  return lively.withTx(async (c) => {
    const now = await lockedGroup(c, id, actor, "UPDATE");
    if (!now) return null;
    const left = Number((await c.query(`SELECT count(*)::int AS n FROM vault_item WHERE owner = $1 AND deleted_at IS NULL`, [`group:${id}`])).rows[0]?.n ?? 0);
    if (left > 0) return { left, name: now.name };
    await c.query(`DELETE FROM vault_group_member WHERE group_id = $1`, [id]);
    await c.query(`DELETE FROM vault_group WHERE id = $1`, [id]);
    return { deleted: true as const };
  });
}
class NothingToMove extends Error {}
/**
 * 옛 팀 공유 칸을 새 공유 그룹으로 옮긴다 — 사람이 [공유 그룹으로 옮기기]를 눌렀을 때만(저절로 하지 않는다).
 *  옮길 칸이 없으면(다른 팀 사람이 먼저 옮겼으면) 그룹도 만들지 않고 null.
 */
export async function moveTeamItemsToGroup(teamId: number, name: string, members: readonly string[], by: string): Promise<{ group: VaultGroup; moved: number } | null> {
  const id = `vg_${randomUUID()}`;
  try {
    const moved = await lively.withTx(async (c) => {
      await c.query(`INSERT INTO vault_group(id, name, created_by, updated_by) VALUES ($1,$2,$3,$3)`, [id, name, by]);
      await putMembers(c, id, members, by);
      const n = (await c.query(`UPDATE vault_item SET owner = $2, updated_by = $3, updated_at = now() WHERE owner = $1 AND deleted_at IS NULL`, [`team:${teamId}`, `group:${id}`, by])).rowCount ?? 0;
      if (n === 0) throw new NothingToMove();
      return n;
    });
    return { group: (await getGroup(id))!, moved };
  } catch (e) {
    if (e instanceof NothingToMove) return null;
    throw e;
  }
}

export async function listItems(owners: readonly string[]): Promise<VaultItem[]> {
  if (!owners.length) return [];
  const r = await lively.db.query(`SELECT ${ITEM_COLS} FROM vault_item WHERE owner = ANY($1::text[]) AND deleted_at IS NULL ORDER BY lower(title), id`, [owners]);
  return (r.rows as Record<string, unknown>[]).map(itemOf);
}

export async function getItem(id: string): Promise<VaultItem | null> {
  const row = (await lively.db.query(`SELECT ${ITEM_COLS} FROM vault_item WHERE id=$1 AND deleted_at IS NULL`, [id])).rows[0] as Record<string, unknown> | undefined;
  return row ? itemOf(row) : null;
}

/** 컴퓨터 보관 칸의 메타를 만들거나 고친다(값 없음 — local.ts 의 서명 판정을 지난 것만). 무덤표 · 남의 칸 · 서버 칸 · 다른 컴퓨터 칸이면 «conflict». */
export async function putDeviceItem(owner: string, m: { id: string; key_id: string; ts: number; title: string; hosts: string[]; fields: VaultField[]; ai_policy: AiPolicy }, by: string): Promise<{ item: VaultItem; created: boolean; stale?: boolean } | { conflict: string }> {
  //  화면(앱이 돌려준 메타)과 AI 도구(vault_save_ask)가 같은 메타를 거의 동시에 올린다 — 넣기는 ON CONFLICT 로 한 번만, 고치기는 서명 시각(ts)이
  //   지금 것보다 이르면 하지 않는다(±5분 안의 옛 서명을 되풀이해 권한 · 이름을 되돌리지 못하게). 같은 ts 는 같은 메타라 다시 써도 같다.
  //   ⚠ 충돌 대상을 적지 않는다 — 멀티테넌트 배포에서 PK 가 (tenant_id, id) 로 바뀌어 `ON CONFLICT (id)` 는 맞는 제약이 없다(db/tenant-column.ts · CI pg 잡이 잡았다).
  const ins = await lively.db.query(
    `INSERT INTO vault_item(id, owner, title, hosts, ai_policy, store, device_key, device_fields, device_ts, created_by, updated_by)
     VALUES ($1,$2,$3,$4::text[],$5,'device',$6,$7::text[],$8,$9,$9) ON CONFLICT DO NOTHING`,
    [m.id, owner, m.title, m.hosts, m.ai_policy, m.key_id, m.fields, m.ts, by]);
  if ((ins.rowCount ?? 0) > 0) return { item: (await getItem(m.id)) as VaultItem, created: true };
  const cur = (await lively.db.query(`SELECT owner, store, device_key, deleted_at FROM vault_item WHERE id=$1`, [m.id])).rows[0] as
    { owner: string; store: string; device_key: string | null; deleted_at: unknown } | undefined;
  if (!cur) return { conflict: "로그인을 저장하지 못했습니다 — 다시 하세요" };
  if (cur.deleted_at) return { conflict: "지운 로그인입니다 — 이 컴퓨터에서도 지우거나 새로 저장하세요" };
  if (cur.owner !== owner || cur.store !== "device") return { conflict: "같은 번호의 다른 로그인이 있습니다" };
  //  같은 사람의 다른 컴퓨터(다른 컴퓨터 승인으로 값을 받은 곳)가 같은 칸의 메타를 올렸다 — 값을 가진 컴퓨터에 더한다.
  //   부르는 쪽(routes)이 이미 «이 사람의 연결된 컴퓨터가 서명한 메타» 인지 확인했다(localMetaVerdict). 주인(owner)이 같아야 한다 — 남의 칸에 끼지 못한다.
  if (cur.device_key !== m.key_id) {
    await lively.db.query(`UPDATE vault_item SET device_keys = array_append(device_keys, $2) WHERE id=$1 AND NOT ($2 = ANY(device_keys))`, [m.id, m.key_id]);
  }
  const up = await lively.db.query(
    `UPDATE vault_item SET title=$2, hosts=$3::text[], device_fields=$4::text[], ai_policy=$5, device_ts=$6, updated_by=$7, updated_at=now()
      WHERE id=$1 AND deleted_at IS NULL AND (device_ts IS NULL OR device_ts <= $6)`,
    [m.id, m.title, m.hosts, m.fields, m.ai_policy, m.ts, by]);
  //  stale = 이미 더 나중 서명이 있어 이번 것은 쓰지 않았다(컴퓨터 시계가 뒤로 갔을 때 등) — 돌려주는 item 은 서버에 있는 지금 것이다.
  return { item: (await getItem(m.id)) as VaultItem, created: false, ...((up.rowCount ?? 0) === 0 ? { stale: true } : {}) };
}

/** 계정에 붙인 사람을 바꾼다 — 서버 칸 · 컴퓨터 칸 모두. updated_at 은 그대로 둔다(로그인 값이 바뀐 때를 말하는 칸이다). */
export async function setItemPeople(id: string, people: readonly string[], by: string): Promise<VaultItem | null> {
  await lively.db.query(`UPDATE vault_item SET people=$2::text[], updated_by=$3 WHERE id=$1 AND deleted_at IS NULL`, [id, [...people], by]);
  return getItem(id);
}

/** 컴퓨터 보관 칸 지우기 = 무덤표(행은 남긴다 — 기록의 이름이 남고, 그 컴퓨터의 동기화가 되살리지 않게). 값은 원래 서버에 없다. */
export async function tombstoneItem(id: string, by: string): Promise<boolean> {
  const r = await lively.db.query(
    //  사이트 · 칸 종류는 비운다(지운 개인 로그인의 «어느 사이트» 가 서버에 남지 않게 — 격리 리뷰 3번). 이름은 AI 사용 기록이 읽을 수 있게 남긴다.
    `UPDATE vault_item SET deleted_at=now(), updated_by=$2, hosts='{}'::text[], device_fields='{}'::text[], people='{}'::text[] WHERE id=$1 AND store='device' AND deleted_at IS NULL`, [id, by]);
  return (r.rowCount ?? 0) > 0;
}

/** 이 사람의 이 컴퓨터 칸 중 지워진 것(무덤표) — 그 컴퓨터가 제 파일에서도 지우게(90일까지). */
export async function tombstonesFor(owner: string, keyId: string): Promise<string[]> {
  const r = await lively.db.query(
    `SELECT id FROM vault_item WHERE owner=$1 AND store='device' AND (device_key=$2 OR $2 = ANY(device_keys)) AND deleted_at IS NOT NULL AND deleted_at > now() - interval '90 days' ORDER BY deleted_at DESC LIMIT 500`,
    [owner, keyId]);
  return (r.rows as Array<{ id: string }>).map((x) => String(x.id));
}

const enc = (v: string | null | undefined): string | null | undefined => (v === undefined ? undefined : v === null ? null : lively.encryptSecret(v));

const INSERT_ITEM = `INSERT INTO vault_item(id, owner, title, hosts, username_enc, password_enc, otp_enc, note, ai_policy, created_by, updated_by)
     VALUES ($1,$2,$3,$4::text[],$5,$6,$7,$8,$9,$10,$10)`;
const insertArgs = (id: string, owner: string, p: ItemPatch, by: string): unknown[] =>
  [id, owner, p.title, p.hosts ?? [], enc(p.username) ?? null, enc(p.password) ?? null, enc(p.otp) ?? null, p.note ?? null, p.ai_policy ?? "ask", by];
export async function createItem(owner: string, p: ItemPatch, by: string): Promise<VaultItem> {
  const id = `vi_${randomUUID()}`;
  await lively.db.query(INSERT_ITEM, insertArgs(id, owner, p, by));
  return (await getItem(id)) as VaultItem;
}
/** 공유 그룹에 저장 — 그룹 줄을 잠근 채 지금 든 사람인지 다시 보고 넣는다(지우기 · 빼기와 한 줄로 선다). 못 넣으면 null. */
export async function createGroupItem(groupId: string, p: ItemPatch, by: string): Promise<VaultItem | null> {
  const id = `vi_${randomUUID()}`;
  const ok = await lively.withTx(async (c) => {
    if (!(await lockedGroup(c, groupId, by, "SHARE"))) return false;
    await c.query(INSERT_ITEM, insertArgs(id, `group:${groupId}`, p, by));
    return true;
  });
  return ok ? ((await getItem(id)) as VaultItem) : null;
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
  await lively.db.query(`UPDATE vault_item SET ${sets.join(", ")}, updated_at=now() WHERE id=$${vals.length}`, vals);
  return getItem(id);
}

export async function deleteItem(id: string): Promise<boolean> {
  return ((await lively.db.query(`DELETE FROM vault_item WHERE id=$1`, [id])).rowCount ?? 0) > 0;
}

/** 칸의 평문 하나(사람 화면의 [보기]·[복사] 또는 기기 앞으로 잠그기 직전). otp 는 씨앗이 아니라 지금의 번호. */
export async function itemValue(id: string, field: VaultField): Promise<string | null> {
  const col = field === "username" ? "username_enc" : field === "password" ? "password_enc" : "otp_enc";
  //  컴퓨터 보관 칸은 서버에 값이 없다 — 늘 null(그 칸의 _enc 가 비어 있지만, 행 종류로도 한 번 더 막는다).
  const row = (await lively.db.query(`SELECT ${col} AS v FROM vault_item WHERE id=$1 AND store <> 'device' AND deleted_at IS NULL`, [id])).rows[0] as { v: string | null } | undefined;
  if (!row?.v) return null;
  const plain = lively.tryDecryptSecret(row.v);
  if (plain === null) throw new Error("저장된 값을 풀지 못했습니다(게이트웨이 비밀 열쇠가 바뀌었을 수 있습니다) — 값을 다시 넣어 주세요");
  if (field !== "otp") return plain;
  const seed = parseOtpSeed(plain);
  return seed ? totpCode(seed) : null;
}

/** 일회용 번호의 주기(초) — 화면이 남은 초를 그린다. */
export async function otpPeriod(id: string): Promise<number> {
  const row = (await lively.db.query(`SELECT otp_enc AS v FROM vault_item WHERE id=$1`, [id])).rows[0] as { v: string | null } | undefined;
  const plain = row?.v ? lively.tryDecryptSecret(row.v) : null;
  return (plain && parseOtpSeed(plain)?.period) || 30;
}

export async function touchItem(id: string): Promise<void> {
  await lively.db.query(`UPDATE vault_item SET last_used_at=now() WHERE id=$1`, [id]);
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
  const r = await lively.db.query(
    `SELECT ${DEV_COLS} FROM vault_device WHERE member_id=$1 ${opts.active ? "AND revoked_at IS NULL" : ""} ORDER BY created_at DESC`, [memberId]);
  return (r.rows as Record<string, unknown>[]).map(devOf);
}

export async function deviceByKey(memberId: string, keyId: string): Promise<VaultDevice | null> {
  const row = (await lively.db.query(`SELECT ${DEV_COLS} FROM vault_device WHERE member_id=$1 AND key_id=$2 AND revoked_at IS NULL`, [memberId, keyId])).rows[0];
  return row ? devOf(row as Record<string, unknown>) : null;
}

export async function addDevice(d: { member_id: string; key_id: string; label: string; enc_pub: string; sign_pub: string }): Promise<VaultDevice> {
  const id = `vd_${randomUUID()}`;
  await lively.db.query(
    `INSERT INTO vault_device(id, member_id, key_id, label, enc_pub, sign_pub, last_seen_at) VALUES ($1,$2,$3,$4,$5,$6,now())`,
    [id, d.member_id, d.key_id, d.label, d.enc_pub, d.sign_pub]);
  return (await listDevices(d.member_id)).find((x) => x.id === id) as VaultDevice;
}

export async function revokeDevice(memberId: string, id: string, by: string): Promise<boolean> {
  const r = await lively.db.query(`UPDATE vault_device SET revoked_at=now(), revoked_by=$3 WHERE id=$1 AND member_id=$2 AND revoked_at IS NULL RETURNING key_id`, [id, memberId, by]);
  const key = (r.rows[0] as { key_id?: string } | undefined)?.key_id;
  //  끊긴 컴퓨터 앞 우편 · «우편을 놓침» 표시는 받을 곳이 없다 — 남기지 않는다(다시 연결하면 승인으로 꾸러미부터 받는다).
  if (key) {
    await lively.db.query(`DELETE FROM vault_mail WHERE member_id=$1 AND to_key=$2`, [memberId, key]);
    await lively.db.query(`DELETE FROM vault_mail_gap WHERE member_id=$1 AND to_key=$2`, [memberId, key]);
  }
  return (r.rowCount ?? 0) > 0;
}

export async function seeDevice(id: string): Promise<void> {
  await lively.db.query(`UPDATE vault_device SET last_seen_at=now() WHERE id=$1`, [id]);
}

// ── 쓴 기록 ──────────────────────────────────────────────────────────────────────────

export type UseOutcome = "sent" | "filled" | "declined" | "refused" | "failed";
export interface VaultUse {
  id: number; item_id: string; item_title: string | null; member_id: string; session_id: string | null;
  field: VaultField; host: string | null; outcome: UseOutcome; reason: string | null; at: string | null;
}

const lastSweep = new Map<string, number>();   // 워크스페이스 → 마지막으로 치운 때
export async function logUse(u: { item_id: string; member_id: string; session_id: string | null; field: VaultField; outcome: UseOutcome; reason?: string | null; host?: string | null }): Promise<number> {
  const r = await lively.db.query(
    `INSERT INTO vault_use(item_id, member_id, session_id, field, outcome, reason, host) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [u.item_id, u.member_id, u.session_id, u.field, u.outcome, u.reason ?? null, u.host ?? null]);
  //  90일 지난 기록은 한 시간에 한 번 치운다(쓰는 길에서 — 읽기 길이 지우지 않게).
  const ws = lively.currentTenant()?.id ?? "";
  if (Date.now() - (lastSweep.get(ws) ?? 0) > 3_600_000) { lastSweep.set(ws, Date.now()); await lively.db.query(`DELETE FROM vault_use WHERE at < now() - interval '90 days'`).catch(() => {}); }
  return Number((r.rows[0] as { id: unknown }).id);
}

export async function finishUse(id: number, outcome: UseOutcome, reason: string | null, host: string | null): Promise<void> {
  await lively.db.query(`UPDATE vault_use SET outcome=$2, reason=$3, host=COALESCE($4, host) WHERE id=$1`, [id, outcome, reason, host]);
}

/** 기록 — 볼 수 있는 칸들의 것(팀 칸은 팀원 누구의 AI 가 썼는지까지 보인다). 90일이 지난 것은 지운다. */
export async function listUses(itemIds: readonly string[], limit = 200): Promise<VaultUse[]> {
  if (!itemIds.length) return [];
  const r = await lively.db.query(
    `SELECT u.id, u.item_id, i.title AS item_title, u.member_id, u.session_id, u.field, u.host, u.outcome, u.reason, u.at
       FROM vault_use u LEFT JOIN vault_item i ON i.id=u.item_id
      WHERE u.item_id = ANY($1::text[]) ORDER BY u.id DESC LIMIT $2`, [itemIds, Math.max(1, Math.min(500, limit))]);
  return (r.rows as Record<string, unknown>[]).map((x) => ({
    id: Number(x.id), item_id: String(x.item_id), item_title: (x.item_title as string | null) ?? null, member_id: String(x.member_id),
    session_id: (x.session_id as string | null) ?? null, field: x.field as VaultField, host: (x.host as string | null) ?? null,
    outcome: x.outcome as UseOutcome, reason: (x.reason as string | null) ?? null, at: iso(x.at),
  }));
}
