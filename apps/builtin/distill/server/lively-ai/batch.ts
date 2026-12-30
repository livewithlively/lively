// 라이블리 AI로 도는 배치의 일생(#6128) — 열기, 주고받기, 저장, 닫기, 끊긴 것 잇기.
//  게이트웨이는 배포할 때마다 꺼진다. 그래서 걸음마다 우리 서버의 마지막 답과 저장한 글을 org_distill_batch 에 적고, 다음 게이트웨이가 거기서 잇는다(tidy).
//   작업 행(org_task)에는 한 일의 수와 까닭만 적는다. 관리자가 작업 목록에서 그대로 읽으므로 본문은 적지 않는다.
//  자료의 판정 기록(seen)은 배치를 열 때 남기고, 다루지 못한 자료만 지워 대기열로 되돌린다.
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type pg from "pg";
import { currentTenant, itemsPool, lively, withTenant, withTx } from "../core.js";
import { bumpCoverageVersion } from "../distill/coverage-version.js";
import { getDistiller, markDistillerSeen, markStrandedSeen, type DistillerRow } from "../distill/distiller.js";
import { answer } from "./answer.js";
import { clean, LIMITS, type Item, type Missed } from "./contract.js";
import { Lost, NotSaved, rejected, save, type Scope } from "./documents.js";
import { audienceOf, fit, pack, readSources, sameAudience, type Row } from "./pack.js";
import { pace, talk, type Done, type End, type Kept, type TalkDeps } from "./talk.js";

/** 이 배치가 한 일. 작업 행에 그대로 적는다. */
export interface Tally { create: number; append: number; edit: number; cite: number; skipped: number; back: number; given_up: number; unsaved: number; read_units: number; credits: number; notes: string[];
  /** 쓰지 못한 내용. 닫힌 자료에서 무엇이 빠졌는지는 여기에만 남으므로, 다른 까닭에 밀려나지 않게 따로 둔다. 닫을 때 notes 의 맨 앞에 세운다. */
  lost: string[] }
const NOTHING: Tally = { create: 0, append: 0, edit: 0, cite: 0, skipped: 0, back: 0, given_up: 0, unsaved: 0, read_units: 0, credits: 0, notes: [], lost: [] };
interface Closing { ok: boolean; note: string | null; rest?: { reason: string; until: string | null } }
interface Batch {
  task: number; member: string; attempt: number; distiller_id: number | null; ids: number[]; again: boolean;
  /** 고를 때 이 자료들을 볼 수 있던 사람의 묶음(pack.ts audienceOf). */
  audience: string;
  kept: Kept | null; offered: string[]; saved: Record<string, string>; tally: Tally; closing: Closing | null;
}

/** 이만큼 이어받고도 끝나지 않으면 자료 탓으로 보고 닫는다. 같은 자리에서 계속 죽는 배치가 끝없이 돌지 않게. 받아 둔 결과는 몇 번째든 저장한다. */
const TAKES = 3;
/** 같은 자료를 이만큼 다루지 못했고 마지막에는 혼자였으면 넘긴다. */
export const TRIES = 3;
/** 한 워크스페이스에서 함께 도는 배치. 우리 서버의 상한과 같다. */
const AT_ONCE = 2;
const NOTES = 20;
/** 뺀 말을 적는 글 수. 다른 까닭(넘김, 저장하지 못함)을 밀어내지 않게 따로 묶고, 맨 뒤에 적는다. */
const DROPPED = 5;
/** 쓰지 못한 내용을 그대로 적는 수. 넘치면 자료 번호만 적는다. */
const LOST = 10;
const WHY_MISSED: Record<string, string> = { failed: "끝내 쓰지 못함", cost: "한 배치에 쓸 수 있는 비용이 다 됨" };

// ── 열기 ──
export interface Start {
  duty: DistillerRow | null; ids: readonly number[]; member: string;
  /** 같은 업무의 배치는 어느 정기 작업에서 냈든 한 번에 하나다(jobs/distill.ts). */
  marker: string; busyMarkers: readonly string[];
}
export type Started = { task: number; ids: number[] } | { busy: number } | { empty: true };

/** 배치를 열고 뒤에서 돌린다. 담은 자료의 번호를 돌려준다 — 상한을 넘겨 담지 못한 자료는 판정 기록 없이 남아 다음 배치로 간다. */
export async function start(o: Start): Promise<Started> {
  const rows = fit(sameAudience(await readSources(o.ids)));
  if (!rows.length) return { empty: true };
  const ids = rows.map((r) => r.id), owner = randomUUID();
  const t = await lively.appTasks.open({ requester: o.member, marker: o.marker, busyMarkers: o.busyMarkers, owner,
    label: `증류: ${o.duty ? o.duty.label || o.duty.key : "맡은 업무가 없는 자료"} ${ids.length}건 (라이블리 AI)`,
    also: async (db, id) => {
      await db.query(`INSERT INTO org_distill_batch(task_id, distiller_id, source_ids, audience) VALUES ($1, $2, $3, $4)`, [id, o.duty?.id ?? null, ids, audienceOf(rows)]);
      await (o.duty ? markDistillerSeen(o.duty.id, ids, id, db as pg.PoolClient) : markStrandedSeen(ids, id, db as pg.PoolClient));
    } });
  if ("busy" in t) return t;
  later(() => run(t.id, owner));
  return { task: t.id, ids };
}

/** 요청이 끝난 뒤에도 돈다. 한 게이트웨이가 여러 워크스페이스를 받으므로 지금 워크스페이스를 들고 간다. */
function later(fn: () => Promise<void>): void {
  const t = currentTenant();
  setImmediate(() => void Promise.resolve().then(() => (t ? withTenant(t, fn) : fn())).catch((err) => lively.log.warn("라이블리 AI 배치를 돌리다 멈췄다", { err })));
}

const lines = new Map<string, { on: number; wait: Array<() => void> }>();
/** 차례를 기다린다. 돌려받은 함수를 부르면 자리를 비운다. */
async function turn(signal: AbortSignal): Promise<() => void> {
  const key = currentTenant()?.id ?? "", line = lines.get(key) ?? { on: 0, wait: [] };
  lines.set(key, line);
  if (line.on < AT_ONCE) line.on++;
  else await new Promise<void>((go, no) => {
    line.wait.push(go);
    signal.addEventListener("abort", () => { const i = line.wait.indexOf(go); if (i >= 0) { line.wait.splice(i, 1); no(signal.reason); } }, { once: true });
  });
  return () => { const next = line.wait.shift(); if (next) next(); else if (--line.on === 0) lines.delete(key); };
}

// ── 돌리기 ──
/** 배치 하나를 끝까지 돌린다. 던지지 않는다. 도중에 멈춘 배치는 표시가 끊겨 다음 정비(tidy)가 잇는다. */
export async function run(task: number, owner: string): Promise<void> {
  const stop = new AbortController();
  const beat = setInterval(() => void lively.appTasks.hold(task, owner).then((mine) => { if (!mine) stop.abort(new Lost()); }, () => undefined), pace.beatMs);
  let free: (() => void) | undefined;
  try { free = await turn(stop.signal); await work(task, owner, stop.signal); }
  catch (e) {
    if (e instanceof Lost) await release(task).catch((err) => lively.log.warn("멈춘 배치의 자료를 되돌리지 못했다 — 다음 정비가 한다", { task, err }));
    else lively.log.warn("라이블리 AI 배치가 도중에 멈췄다 — 다음 정비가 잇는다", { task, err: (e as Error)?.message ?? String(e) });
  } finally { clearInterval(beat); free?.(); }
}

async function load(task: number, db: pg.PoolClient | typeof itemsPool = itemsPool): Promise<Batch | null> {
  const { rows: [r] } = await db.query(
    `SELECT t.requester AS member, t.attempt, b.* FROM org_distill_batch b JOIN org_task t ON t.id = b.task_id WHERE b.task_id = $1`, [task]);
  return r ? {
    task, member: r.member, attempt: Number(r.attempt), distiller_id: r.distiller_id, ids: r.source_ids.map(Number), again: r.again, audience: r.audience, kept: r.reply ? { step: r.step, reply: r.reply } : null,
    offered: r.offered, saved: r.saved, tally: { ...NOTHING, ...r.tally }, closing: r.closing,
  } : null;
}

/** 이 배치가 아직 내 것일 때만 쓴다. 확인과 쓰기가 한 트랜잭션이라, 취소되거나 넘어간 뒤에는 아무것도 바뀌지 않는다. */
async function mine(db: pg.PoolClient | typeof itemsPool, task: number, owner: string): Promise<void> {
  if (!(await lively.appTasks.hold(task, owner, db))) throw new Lost();
}
const change = <T>(b: Batch, owner: string, fn: (db: pg.PoolClient) => Promise<T>): Promise<T> => withTx(async (db) => { await mine(db, b.task, owner); return fn(db); });

/** 우리 서버에 걸음을 보내는 길. 시험도 같은 길로 간다. */
export const wire = (signal: AbortSignal): Pick<TalkDeps, "send" | "sleep" | "signal" | "now"> => ({
  send: (body) => lively.accountServer("/api/tenant/distill/step", body, { timeoutMs: LIMITS.stepMs, idleMs: LIMITS.idleMs, signal }),
  sleep: async (ms) => { await sleep(ms, undefined, { signal }).catch(() => { throw signal.reason; }); },
  signal, now: () => Date.now(),
});

async function work(task: number, owner: string, signal: AbortSignal): Promise<void> {
  for (;;) {
    //  바퀴마다 다시 읽는다 — 자료를 나누거나, 저장하지 못한 글의 자료로 한 번 더 할 때 앞 바퀴가 줄을 고쳐 두었다.
    const b = await load(task);
    if (!b) return;
    if (b.closing) return finish(b, owner, b.closing);
    const duty = b.distiller_id == null ? null : await getDistiller(b.distiller_id), rows = await readSources(b.ids), last = b.attempt > TAKES;
    const stop = (end: End): Promise<void> => settle(b, owner, rows, end, []);
    if (duty === undefined || !rows.length) { await stop({ end: "rest", reason: "gone", until: null, message: duty === undefined ? "업무가 지워졌습니다" : "자료가 지워졌습니다" }); continue; }
    if (audienceOf(rows) !== b.audience) { await stop(MOVED); continue; }
    if (last && b.kept?.reply.next !== "done") { await stop({ end: "bad", message: `${TAKES}번 이어받았지만 끝내지 못했습니다` }); continue; }
    const body = await pack(duty, rows);
    const scope: Scope = { ids: rows.map((r) => r.id), member: b.member, viewer: duty?.requester?.trim() ?? "", duty: body.duty, hide: new Set(), offered: new Set([...b.offered, ...body.known.map((k) => k.name)]) };
    const end = await talk({ run: `d${b.task}${b.again ? "b" : ""}`, purpose: "save", ...body }, b.kept, {
      ...wire(signal), answer: (asks) => answer(asks, scope),
      keep: (k) => change(b, owner, async (db) => { await db.query(`UPDATE org_distill_batch SET step = $2, reply = $3::jsonb, offered = $4 WHERE task_id = $1`, [b.task, k.step, JSON.stringify(k.reply), [...scope.offered]]); }),
    });
    if (end.end === "too_big" && rows.length > 1) { await halve(b, owner, rows); continue; }
    if (end.end !== "done") { await stop(end); continue; }
    if (audienceOf(await readSources(b.ids, 0)) !== b.audience) { await stop(MOVED); continue; }
    await settle(b, owner, rows, end, await saveAll(b, owner, end.reply, scope, last), last);
  }
}
/** 도중에 자료가 잠기거나 풀렸다. 어느 자료의 내용이 글에 섞였는지 알 수 없으니 저장하지 않고 다시 낸다. */
const MOVED: End = { end: "rest", reason: "moved", until: null, message: "자료를 볼 수 있는 사람이 바뀌어 다시 냅니다" };

const unsee = async (db: pg.PoolClient, task: number, ids?: readonly number[]): Promise<void> => {
  const where = "task_id = $1 AND ($2::int[] IS NULL OR source_id = ANY($2::int[]))";
  await db.query("DELETE FROM org_distiller_seen WHERE " + where, [task, ids ?? null]);
  await db.query("DELETE FROM org_stranded_seen WHERE " + where, [task, ids ?? null]);
};

/** 다루지 못한 자료를 대기열로 되돌린다. 이 배치가 글을 하나 이은 자료도 다시 보게 한다 — 다음 배치에는 그 글이 «이미 나온 지식» 으로 실려 나머지만 쓰게 된다. */
async function giveBack(db: pg.PoolClient, task: number, ids: readonly number[]): Promise<void> {
  await unsee(db, task, ids);
  await lively.knowledge.reopenSources(ids, db);
}

/** 한 번에 보내기에 크다 — 앞의 반만 남기고 나머지는 대기열로 되돌린다. */
const halve = (b: Batch, owner: string, rows: readonly Row[]): Promise<void> => change(b, owner, async (db) => {
  const half = Math.ceil(rows.length / 2);
  await unsee(db, b.task, rows.slice(half).map((r) => r.id));
  await db.query(`UPDATE org_distill_batch SET source_ids = $2, step = 0, reply = NULL WHERE task_id = $1`, [b.task, rows.slice(0, half).map((r) => r.id)]);
});

interface Failed { item?: Item; name: string; sources: readonly number[]; why: string }
/** 제안만 내는 글의 표시 앞에 붙인다 — 근거는 이었고 제안은 아직 확인하지 못했다. */
const PROPOSING = "?";
/**
 * 글을 하나씩 저장한다. 글, 근거 연결, «저장했다» 는 표시가 함께 확정되므로 끊겼다 이어도 같은 글을 두 번 저장하지 않는다.
 *  last = 더 이어받지 않는다. 데이터베이스가 받지 않는 글 하나 때문에 나머지까지 버리지 않게, 그 글만 저장하지 못한 것으로 두고 끝낸다.
 */
async function saveAll(b: Batch, owner: string, reply: Done, scope: Scope, last: boolean): Promise<Failed[]> {
  const failed: Failed[] = reply.broken.map((x) => ({ ...x, why: "글의 모양이 규약과 다르다" }));
  for (const [i, item] of reply.items.entries()) {
    const done = b.saved[i];
    if (done && (!done.startsWith(PROPOSING) || await proposed(item.name))) { scope.offered.add(item.name); continue; }
    const mark = (db: pg.PoolClient | typeof itemsPool, how = ""): Promise<unknown> =>
      db.query(`UPDATE org_distill_batch SET saved = saved || jsonb_build_object($2::text, $3::text) WHERE task_id = $1`, [b.task, String(i), how + item.name]);
    let proposal = false;
    try {
      await save(item, scope, async (db, s) => {
        await mine(db as pg.PoolClient, b.task, owner);
        //  검토를 거치는 고침은 이 트랜잭션이 끝난 뒤에 제안을 쓴다. 여기서는 «내는 중» 이라고만 적고, 끊겼다 이으면 제안이 나갔는지 본다.
        proposal = s.proposal;
        await mark(db as pg.PoolClient, proposal ? PROPOSING : "");
      });
      if (proposal) await mark(itemsPool);
    } catch (e) {
      if (!(e instanceof NotSaved) && !(last && rejected(e))) throw e;
      failed.push({ item, name: item.name, sources: item.sources, why: e instanceof NotSaved ? e.message : "데이터베이스가 이 글을 받지 않았다" });
    }
  }
  return failed;
}
const proposed = async (name: string): Promise<boolean> => (await itemsPool.query(`SELECT 1 FROM knowledge_revision WHERE name = $1 AND status = 'pending' AND mode = 'staged'`, [name])).rows.length > 0;

// ── 닫기 ──
/**
 * 한 바퀴의 결과를 적는다. 다루지 못한 자료를 대기열로 되돌리고, 더 할 것이 있으면 다음 바퀴를, 없으면 닫을 말을 적어 둔다.
 *  저장하지 못한 글이 있으면 그 자료들로 한 번 더 한다. 더 이어받지 않는 배치(last)면 하지 않는다 — 데이터베이스가 받지 않는 글 하나로 끝없이 되풀이하게 된다.
 */
async function settle(b: Batch, owner: string, rows: readonly Row[], end: End, failed: readonly Failed[], last = false): Promise<void> {
  const t: Tally = { ...b.tally, notes: [...b.tally.notes], lost: [...b.tally.lost] }, own = rows.map((r) => r.id), open = rows.every((r) => r.visibility !== "members");
  //  잠긴 자료의 배치에는 까닭을 적지 않는다. 작업 목록은 그 자료를 볼 수 없는 관리자도 읽는다.
  const note = (text: string, max = 300): void => { if (open && t.notes.length < NOTES) t.notes.push(clean(text.slice(0, max))); };
  const told = (text: string, instead: string): string => (open ? clean(text.slice(0, 300)) : instead);
  const back = new Map<number, string | null>();   // 되돌릴 자료 → 실패로 세는 까닭(서비스 탓이면 null)
  let retry: number[] = [], cut: Item[] = [], lost: Missed[] = [], closing: Closing = { ok: true, note: null };
  if (end.end === "done") {
    const { items, skipped, left, missed = [], used } = end.reply,   // 이 칸이 생기기 전의 판이 받아 둔 답을 이어받을 수 있다
       bad = new Set(failed.map((f) => f.item));   // 저장하지 못한 글의 자료도 다룬 것이다 — 아래 retry 로 간다
    for (const i of items) if (!bad.has(i)) t[i.op]++;
    cut = items.filter((i) => i.dropped && !bad.has(i));
    t.read_units += used.read_units; t.credits += used.credits;
    const dealt = new Set([...items, ...skipped, ...failed].flatMap((x) => x.sources));
    t.skipped += new Set(skipped.flatMap((x) => x.sources)).size;
    for (const x of skipped) note(`넘김 ${x.sources.length}건: ${x.why || "까닭을 받지 못했다"}`);
    for (const x of left) for (const id of x.sources) if (!dealt.has(id)) back.set(id, x.why === "time" ? null : x.why || "failed");
    for (const id of own) if (!dealt.has(id) && !back.has(id)) back.set(id, "답에 나오지 않음");
    t.unsaved = failed.length;
    for (const f of failed) note(`저장하지 못함 ${f.name}: ${f.why}`);
    if (failed.length && !b.again && !last) retry = own.filter((id) => failed.some((f) => f.sources.includes(id)));
    //  한 번 더 하는 자료는 거기서 다시 쓴다 — 지금 적으면 다 쓴 뒤에도 «쓰지 못했다» 가 남는다.
    lost = missed.map((m) => ({ ...m, sources: m.sources.filter((id) => dealt.has(id) && !retry.includes(id)) })).filter((m) => m.sources.length);
  } else {
    const why = end.end === "rest" ? end.message : end.end === "too_big" ? "자료 하나가 한 번에 보내기에 큽니다"
      : told(end.message, end.end === "bad" ? "이 자료를 다루지 못했습니다" : "우리 서버와 끝까지 주고받지 못했습니다");
    for (const id of own) back.set(id, end.end === "bad" || end.end === "too_big" ? why : null);
    closing = { ok: end.end === "rest", note: why, ...(end.end === "rest" ? { rest: { reason: end.reason, until: end.until } } : {}) };
  }
  await change(b, owner, async (db) => {
    const counted = [...back].filter(([, why]) => why !== null).map(([id]) => id);
    const { rows: fails } = await db.query(
      `SELECT s.id, 1 + CASE WHEN x.at >= s.updated_at THEN x.fails ELSE 0 END AS n FROM source s LEFT JOIN org_distill_trouble x ON x.source_id = s.id WHERE s.id = ANY($1::int[])`, [counted]);
    for (const { id, n } of fails as Array<{ id: number; n: number }>) {
      const why = back.get(Number(id))!;
      if (n >= TRIES && own.length === 1) { back.delete(Number(id)); t.given_up++; note(`${n}번 다루지 못해 넘김(자료 ${id}): ${WHY_MISSED[why] ?? why}`); continue; }
      await db.query(`INSERT INTO org_distill_trouble(source_id, fails, why) VALUES ($1, $2, $3) ON CONFLICT ON CONSTRAINT org_distill_trouble_pkey DO UPDATE SET fails = $2, why = $3, at = now()`, [id, n, clean(why.slice(0, 300))]);
    }
    if (open && lost.length) {
      const room = Math.max(0, LOST - t.lost.length), rest = [...new Set(lost.slice(room).flatMap((m) => m.sources))];
      for (const m of lost.slice(0, room)) t.lost.push(clean(`쓰지 못한 내용(자료 ${m.sources.join(", ")} · ${WHY_MISSED[m.why] ?? (m.why || "까닭을 받지 못했다")}): ${m.points.join(" / ")}`));
      if (rest.length) t.lost.push(`다 쓰지 못한 자료가 더 있다: ${rest.join(", ")}`);
    }
    for (const i of cut.slice(0, DROPPED)) note(`${i.name}에서 뺀 말(원문에서 확인하지 못함): ${i.dropped}`, 600);
    if (cut.length > DROPPED) note(`뺀 말이 있는 글이 ${cut.length - DROPPED}개 더 있다`);
    //  한 번 더 하는 자료의 실패한 수는 두고 간다. 지우면 첫 바퀴마다 0이 되어, 두 번째에서 늘 막히는 자료가 끝없이 나간다.
    const settled = own.filter((id) => !back.has(id) && !retry.includes(id));
    await db.query(`DELETE FROM org_distill_trouble WHERE source_id = ANY($1::int[])`, [settled]);
    await lively.knowledge.closeSources(settled, db);
    await giveBack(db, b.task, [...back.keys()]);
    t.back += back.size;
    if (end.end === "rest" && end.reason === "off") await restUntil(db, end);
    if (retry.length) { await db.query(`UPDATE org_distill_batch SET source_ids = $2, again = true, step = 0, reply = NULL, saved = '{}'::jsonb, tally = $3::jsonb WHERE task_id = $1`, [b.task, retry, JSON.stringify(t)]); return; }
    //  실패로 닫으면 이 배치의 판정 기록이 모두 지워진다(markFinished). 하나라도 다룬 것이 있으면 실패로 닫지 않는다.
    if (t.create + t.append + t.edit + t.cite + t.skipped + t.given_up > 0) closing.ok = true;
    await db.query(`UPDATE org_distill_batch SET reply = NULL, tally = $2::jsonb, closing = $3::jsonb WHERE task_id = $1`, [b.task, JSON.stringify(t), JSON.stringify(closing)]);
  });
}

/** 열쇠가 거절된 것처럼 걸음에서만 드러나는 까닭이면 그 시각까지 새로 내지 않는다(use.ts useNow). 길어도 한 시간이다 — 틀린 시각 하나로 오래 멈추지 않게. */
async function restUntil(db: pg.PoolClient, end: Extract<End, { end: "rest" }>): Promise<void> {
  const at = Date.parse(end.until ?? "");
  if (!(at > Date.now())) return;
  await db.query(`INSERT INTO org_distill_setting(id, rest_until, rest_why) VALUES (1, LEAST($1::timestamptz, now() + interval '1 hour'), $2)
    ON CONFLICT ON CONSTRAINT org_distill_setting_pkey DO UPDATE SET rest_until = EXCLUDED.rest_until, rest_why = EXCLUDED.rest_why`, [new Date(at), end.message]);
}

const say = (t: Tally, note: string | null): string => {
  const did = ([["새 글", t.create], ["덧붙인 글", t.append], ["고친 글", t.edit], ["근거만 이은 글", t.cite], ["넘긴 자료", t.skipped + t.given_up], ["되돌린 자료", t.back], ["저장하지 못한 글", t.unsaved]] as const).filter(([, n]) => n).map(([what, n]) => `${what} ${n}건`);
  return [did.join(", "), t.lost.length ? "다 쓰지 못한 자료가 있습니다" : "", note].filter(Boolean).join(". ") || "다룰 것이 없었습니다";
};

async function finish(b: Batch, owner: string, c: Closing): Promise<void> {
  const { lost, ...t } = b.tally;
  if (!(await lively.appTasks.close(b.task, owner, c.ok, { by: "lively", summary: say(b.tally, c.note), ...t, notes: [...lost, ...t.notes], ...(c.rest ? { rest: c.rest } : {}) }, c.ok ? null : c.note))) throw new Lost();
  await itemsPool.query(`DELETE FROM org_distill_batch WHERE task_id = $1`, [b.task]);
  bumpCoverageVersion();
}

/** 내 것이 아니게 된 배치. 취소됐으면 자료를 되돌리고 적어 둔 것을 지운다. 다른 게이트웨이가 돌리고 있으면 손대지 않는다. */
const release = (task: number): Promise<void> => withTx(async (db) => {
  const status = (await db.query(`SELECT status FROM org_task WHERE id = $1 FOR UPDATE`, [task])).rows[0]?.status;
  if (status === "running" || status === "queued") return;
  const b = status === "done" ? null : await load(task, db);
  if (b) {
    await unsee(db, task);
    //  글을 일부만 저장한 채 취소됐으면 남은 글의 자료를 다시 보게 한다.
    const kept = b.kept?.reply;
    await giveBack(db, task, kept?.next === "done" ? [...new Set(kept.items.filter((_, i) => !b.saved[i]).flatMap((i) => i.sources))] : b.again ? b.ids : []);
  }
  await db.query(`DELETE FROM org_distill_batch WHERE task_id = $1`, [task]);
});

/** 10분 정비 — 돌리던 게이트웨이가 사라진 배치를 잇고, 취소되거나 닫다가 끊긴 것을 치운다. 할 일이 없으면 조회 한 번이다. */
export async function tidy(): Promise<void> {
  const { rows } = await itemsPool.query(`SELECT b.task_id, t.status FROM org_distill_batch b JOIN org_task t ON t.id = b.task_id`);
  if (!rows.length) return;
  for (const r of rows as Array<{ task_id: unknown; status: string }>) {
    const task = Number(r.task_id), owner = randomUUID();
    if (r.status !== "running") await release(task);
    else if (await lively.appTasks.take(task, owner)) later(() => run(task, owner));
  }
}
