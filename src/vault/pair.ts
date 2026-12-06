// 암호 관리(#5918) — **다른 컴퓨터 승인**(페어링)과 **믿는 컴퓨터끼리의 우편**을 나르는 서버 쪽. 서버는 나르기만 한다.
//
//  원준 2026-12-06 «다른 컴퓨터 접근 … 계정은 ㅇㅇ 코드 보고 확인 가능한 방식으로» · «우리 서버에 개인 비번 안오는 방식 · 너도 못봐야함».
//  · 번호는 서버로 오지 않는다(원래 컴퓨터의 앱 창에만 보이고 새 컴퓨터의 앱 창에만 넣는다).
//  · 서버가 보는 것: 두 컴퓨터가 주고받는 CPace 값(Y_a · Y_b · 확인값)과 잠긴 꾸러미 · 잠긴 우편 — 번호 없이는 못 연다(desktop/main/vault-pair.mjs).
//  · 모든 요청은 사람 세션 + 그 컴퓨터의 서명(h.device)이 있어야 한다. 남의 승인 · 남의 우편은 없는 것(404)과 같다.
import { randomUUID } from "node:crypto";
import { itemsPool, withTx } from "../db/client.js";
import { HttpError } from "../capabilities/rest-util.js";
import { deviceByKey, listDevices, type VaultDevice } from "./store.js";

export const PAIR_TTL_MS = 10 * 60_000;
export const PAIR_STARTS_PER_HOUR = 10;
export const MAX_BUNDLE_BYTES = 2 * 1024 * 1024;
export const MAX_MAIL_BYTES = 256 * 1024;
export const MAX_MAIL_PENDING = 5000;
export const MAX_MAIL_PER_CALL = 200;
/** 받는 컴퓨터가 이만큼 열지 않은 우편은 지운다 — 오래 꺼 둔 컴퓨터 앞에 끝없이 쌓이지 않게(그 컴퓨터는 다시 승인받으면 꾸러미로 따라잡는다). */
export const MAIL_TTL_DAYS = 30;

const B64U_RE = /^[A-Za-z0-9_-]+$/;
const RAW32_RE = /^[A-Za-z0-9_-]{43}$/;
const PAIR_ID_RE = /^vp_[0-9a-f-]{36}$/;
const KEY_ID_RE = /^[0-9a-f]{24}$/;

export type PairState = "waiting" | "offered" | "answered" | "done" | "aborted" | "expired";
interface PairRow {
  id: string; member_id: string; new_key: string; old_key: string | null; state: PairState;
  y_a: string | null; y_b: string | null; mac_b: string | null; bundle: unknown; reason: string | null; expires_at: Date; updated_at: Date;
}

const devView = (d: VaultDevice | undefined) => (d ? { key_id: d.key_id, label: d.label, enc_pub: d.enc_pub, sign_pub: d.sign_pub } : null);

/** 승인 한 건을 보는 쪽에 맞게 — 새 컴퓨터(B)는 Y_a · 꾸러미를, 원래 컴퓨터(A)는 Y_b · 확인값을 본다. */
export function pairView(p: PairRow, me: string, devices: VaultDevice[], now = Date.now()) {
  const state: PairState = (p.state === "waiting" || p.state === "offered" || p.state === "answered") && p.expires_at.getTime() <= now ? "expired" : p.state;
  const byKey = (k: string | null) => (k ? devices.find((d) => d.key_id === k) : undefined);
  const isNew = me === p.new_key, isOld = !!p.old_key && me === p.old_key;
  return {
    id: p.id, state, expires_at: p.expires_at.toISOString(), reason: p.reason,
    new_device: devView(byKey(p.new_key)), old_device: devView(byKey(p.old_key)),
    ...(isNew && p.y_a ? { y_a: p.y_a } : {}),
    ...(isNew && state === "done" && p.bundle ? { bundle: p.bundle } : {}),
    ...(isOld && p.y_b ? { y_b: p.y_b, mac_b: p.mac_b } : {}),
  };
}

const PAIR_COLS = "id, member_id, new_key, old_key, state, y_a, y_b, mac_b, bundle, reason, expires_at, updated_at";
async function pairOf(member: string, id: string): Promise<PairRow | null> {
  if (!PAIR_ID_RE.test(id)) return null;
  return ((await itemsPool.query(`SELECT ${PAIR_COLS} FROM vault_pair WHERE id=$1 AND member_id=$2`, [id, member])).rows[0] as PairRow | undefined) ?? null;
}
const live = (p: PairRow, now = Date.now()) => p.expires_at.getTime() > now;
const notFound = () => new HttpError(404, "그런 승인 요청이 없습니다");
const gone = () => new HttpError(410, "승인 요청이 끝났거나 10분이 지났습니다 — 새 컴퓨터에서 처음부터 다시 하세요");

/** 새 컴퓨터(B)가 승인을 부탁한다. 같은 컴퓨터의 열린 요청은 끝낸다 · 한 시간 10번까지. */
export async function startPair(member: string, newKey: string, now = Date.now()) {
  await itemsPool.query(`DELETE FROM vault_pair WHERE member_id=$1 AND created_at < now() - interval '1 day'`, [member]);
  const n = Number((await itemsPool.query(`SELECT count(*)::int AS n FROM vault_pair WHERE member_id=$1 AND created_at > now() - interval '1 hour'`, [member])).rows[0]?.n ?? 0);
  if (n >= PAIR_STARTS_PER_HOUR) throw new HttpError(429, `한 시간에 ${PAIR_STARTS_PER_HOUR}번까지 승인을 부탁할 수 있습니다 — 잠시 뒤에 다시 하세요`);
  const id = `vp_${randomUUID()}`;
  await withTx(async (c) => {
    await c.query(`UPDATE vault_pair SET state='aborted', reason='새 요청으로 바뀜', updated_at=now() WHERE member_id=$1 AND new_key=$2 AND state IN ('waiting','offered','answered')`, [member, newKey]);
    await c.query(`INSERT INTO vault_pair(id, member_id, new_key, state, expires_at) VALUES ($1,$2,$3,'waiting',$4)`, [id, member, newKey, new Date(now + PAIR_TTL_MS)]);
  });
  return (await pairOf(member, id))!;
}
/** 다른 컴퓨터가 부탁한, 아직 아무도 받지 않은 승인 요청 — 원래 컴퓨터의 화면에 «새 컴퓨터가 …» 로 뜬다. */
export async function waitingPairsFor(member: string, myKey: string): Promise<PairRow[]> {
  return (await itemsPool.query(`SELECT ${PAIR_COLS} FROM vault_pair WHERE member_id=$1 AND new_key<>$2 AND state='waiting' AND expires_at > now() ORDER BY created_at DESC LIMIT 5`, [member, myKey])).rows as PairRow[];
}

/** 한 단계 나아간다 — 상태 · 보는 쪽 · 만료를 한 줄 잠금 안에서 본다(둘이 동시에 받지 못하게). */
async function step(member: string, id: string, me: string, from: PairState, who: "old" | "new" | "any", set: (p: PairRow) => { sql: string; args: unknown[] }) {
  return withTx(async (c) => {
    if (!PAIR_ID_RE.test(id)) throw notFound();
    const p = (await c.query(`SELECT ${PAIR_COLS} FROM vault_pair WHERE id=$1 AND member_id=$2 FOR UPDATE`, [id, member])).rows[0] as PairRow | undefined;
    if (!p) throw notFound();
    const role = me === p.new_key ? "new" : p.old_key && me === p.old_key ? "old" : from === "waiting" ? "old" : null;
    if (!role || (who !== "any" && role !== who)) throw notFound();
    if (p.state !== from || !live(p)) throw gone();
    //  상대 컴퓨터가 그사이 연결이 끊겼으면 더 나아가지 않는다(끊긴 컴퓨터로 꾸러미를 보내지 않게).
    const other = role === "new" ? p.old_key : p.new_key;
    if (other && !(await deviceByKey(member, other))) throw new HttpError(410, "상대 컴퓨터의 연결이 끊겼습니다 — 처음부터 다시 하세요");
    const s = set(p);
    await c.query(`UPDATE vault_pair SET ${s.sql}, updated_at=now() WHERE id=$1`, [id, ...s.args]);
    return true;
  });
}
const raw32 = (v: unknown, label: string): string => { if (typeof v !== "string" || !RAW32_RE.test(v)) throw new HttpError(400, `${label} 의 모양이 맞지 않습니다`); return v; };

export const offerPair = (member: string, id: string, me: string, yA: unknown) =>
  //  부탁한 그 컴퓨터(new_key)는 step 이 «새 컴퓨터» 로 보아 404 — 제 요청을 스스로 승인하지 못한다.
  step(member, id, me, "waiting", "old", () => ({ sql: "state='offered', old_key=$2, y_a=$3", args: [me, raw32(yA, "Y_a")] }));
export const answerPair = (member: string, id: string, me: string, yB: unknown, macB: unknown) =>
  step(member, id, me, "offered", "new", () => ({ sql: "state='answered', y_b=$2, mac_b=$3", args: [raw32(yB, "Y_b"), raw32(macB, "확인값")] }));
export const bundlePair = (member: string, id: string, me: string, bundle: unknown) =>
  step(member, id, me, "answered", "old", () => {
    const text = JSON.stringify(bundle ?? null);
    const b = bundle as Record<string, unknown> | null;
    if (!b || b.v !== 1 || ![b.iv, b.ct, b.tag].every((x) => typeof x === "string" && B64U_RE.test(x))) throw new HttpError(400, "꾸러미의 모양이 맞지 않습니다");
    if (Buffer.byteLength(text, "utf8") > MAX_BUNDLE_BYTES) throw new HttpError(413, "꾸러미가 너무 큽니다");
    return { sql: "state='done', bundle=$2::jsonb", args: [text] };
  });
/** 그만두기 — 두 컴퓨터 누구나(틀린 번호 · 사람이 [아니요]). 끝난 것은 그대로. */
export async function abortPair(member: string, id: string, me: string, reason: unknown) {
  const p = await pairOf(member, id);
  if (!p || (me !== p.new_key && me !== p.old_key && p.state !== "waiting")) throw notFound();
  await itemsPool.query(`UPDATE vault_pair SET state='aborted', reason=$3, updated_at=now() WHERE id=$1 AND member_id=$2 AND state IN ('waiting','offered','answered')`,
    [id, member, String(typeof reason === "string" ? reason : "").replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 200) || null]);
}
/** 새 컴퓨터가 꾸러미를 받은 뒤(또는 못 넣고 그만둘 때) — 서버에 남기지 않는다. received = 끝난 승인의 꾸러미를 넣었다 → 놓친 우편 표시를 지운다. */
export async function finishPair(member: string, id: string, me: string, received = false) {
  const p = await pairOf(member, id);
  if (!p || me !== p.new_key) throw notFound();
  await itemsPool.query(`UPDATE vault_pair SET bundle=NULL, updated_at=now() WHERE id=$1 AND member_id=$2`, [id, member]);
  //  꾸러미가 올라온 뒤(done 이 된 때 = updated_at) 새로 놓친 우편은 꾸러미에 없으니 그 표시는 남긴다.
  if (received && p.state === "done") await itemsPool.query(`DELETE FROM vault_mail_gap WHERE member_id=$1 AND to_key=$2 AND since <= $3`, [member, me, p.updated_at]);
}
export async function readPair(member: string, id: string, me: string) {
  const p = await pairOf(member, id);
  if (!p || (me !== p.new_key && me !== p.old_key && p.state !== "waiting")) throw notFound();
  return pairView(p, me, await listDevices(member, { active: true }));
}

// ── 우편 ───────────────────────────────────────────────────────────────────────────────
/** 믿는 컴퓨터에게 보내는 잠긴 우편 — 받는 컴퓨터는 이 사람의 연결된 기기여야 한다. 서버는 열지 못한다.
 *  받는 컴퓨터 앞에 이미 너무 많이 쌓였으면 그 컴퓨터 앞 것만 빼고 나머지는 쌓는다(한 대 때문에 다른 컴퓨터로 가는 우편까지 막히지 않게). */
export async function postMail(member: string, me: string, boxes: unknown): Promise<{ posted: number; skipped: number }> {
  if (!Array.isArray(boxes) || boxes.length > MAX_MAIL_PER_CALL) throw new HttpError(400, `우편은 한 번에 ${MAX_MAIL_PER_CALL}개까지입니다`);
  const active = new Set((await listDevices(member, { active: true })).map((d) => d.key_id));
  const rows: Array<[string, string, string]> = [];
  for (const raw of boxes) {
    const b = raw as Record<string, unknown> | null;
    const text = JSON.stringify(raw ?? null);
    if (!b || b.v !== 1 || b.from !== me || typeof b.to !== "string" || !KEY_ID_RE.test(b.to) || b.to === me) throw new HttpError(400, "우편의 모양이 맞지 않습니다");
    if (![b.epk, b.iv, b.ct, b.tag, b.sig].every((x) => typeof x === "string" && B64U_RE.test(x))) throw new HttpError(400, "우편의 모양이 맞지 않습니다");
    if (Buffer.byteLength(text, "utf8") > MAX_MAIL_BYTES) throw new HttpError(413, "우편이 너무 큽니다");
    if (!active.has(b.to)) continue;   // 연결이 끊긴 컴퓨터 앞 우편은 버린다(받을 곳이 없다)
    rows.push([`vm_${randomUUID()}`, b.to, text]);
  }
  const full = new Set<string>();   // 건너뛴 컴퓨터는 «우편을 놓쳤다» 로 적는다 — 그 컴퓨터 화면이 다시 가져오기를 권한다
  for (const to of new Set(rows.map((r) => r[1]))) {
    const n = Number((await itemsPool.query(`SELECT count(*)::int AS n FROM vault_mail WHERE member_id=$1 AND to_key=$2`, [member, to])).rows[0]?.n ?? 0);
    if (n + rows.filter((r) => r[1] === to).length > MAX_MAIL_PENDING) full.add(to);
  }
  for (const to of full) await markGap(member, to);
  let posted = 0;
  for (const [id, to, text] of rows) {
    if (full.has(to)) continue;
    await itemsPool.query(`INSERT INTO vault_mail(id, member_id, to_key, from_key, box) VALUES ($1,$2,$3,$4,$5::jsonb)`, [id, member, to, me, text]);
    posted++;
  }
  return { posted, skipped: rows.length - posted };
}
/** 이 컴퓨터 앞 우편(오래된 것부터 200개) — at = 서버가 받은 때(열지 못한 채 남겨 둔 것을 7일 뒤 치우는 데 쓴다). */
export async function readMail(member: string, me: string) {
  const old = await itemsPool.query(`DELETE FROM vault_mail WHERE member_id=$1 AND to_key=$2 AND created_at < now() - interval '${MAIL_TTL_DAYS} days'`, [member, me]);
  if ((old.rowCount ?? 0) > 0) await markGap(member, me);
  const r = await itemsPool.query(`SELECT id, box, created_at FROM vault_mail WHERE member_id=$1 AND to_key=$2 ORDER BY created_at, id LIMIT ${MAX_MAIL_PER_CALL}`, [member, me]);
  return (r.rows as Array<{ id: string; box: unknown; created_at: Date | string }>).map((x) => ({ id: x.id, box: x.box, at: new Date(x.created_at).toISOString() }));
}
/** 이 컴퓨터가 우편을 놓친 적이 있나(꽉 차 건너뜀 · 30일 지나 지움) — 다시 승인받아 꾸러미를 넣을 때까지. */
async function markGap(member: string, to: string) {
  await itemsPool.query(`INSERT INTO vault_mail_gap(member_id, to_key) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [member, to]);
}
export async function mailBehind(member: string, me: string): Promise<boolean> {
  return ((await itemsPool.query(`SELECT 1 FROM vault_mail_gap WHERE member_id=$1 AND to_key=$2`, [member, me])).rowCount ?? 0) > 0;
}
export async function ackMail(member: string, me: string, ids: unknown) {
  if (!Array.isArray(ids) || ids.length > MAX_MAIL_PER_CALL || !ids.every((x) => typeof x === "string" && /^vm_[0-9a-f-]{36}$/.test(x))) throw new HttpError(400, "받은 우편 번호가 맞지 않습니다");
  const r = await itemsPool.query(`DELETE FROM vault_mail WHERE member_id=$1 AND to_key=$2 AND id = ANY($3::text[])`, [member, me, ids]);
  return r.rowCount ?? 0;
}
