// 실행 하나를 메신저에 그린다(#6668) — «다음에 할 일 하나»(view.plan)를 하고, 한 만큼 적고, 다시 고른다. 어디서 끊겨도 적어 둔 데서 잇는다.
//  한 실행은 한 프로세스만 그린다(leaseRun). 메신저가 느리면 이 고리만 늦어지고, 실행 코어와 다른 대화는 그대로 돈다.
import crypto from "node:crypto";
import { logger } from "../log.js";
import { MessengerError, type Controls, type OutMessage, type OutPlace } from "./adapter.js";
import type { Installation } from "./installation.js";
import * as store from "./store.js";
import { ASKED_APPROVAL, ASKED_PRIVATELY, NOBODY_TO_ASK, TAKEN_BACK } from "./texts.js";
import { applied, found, marked, plan, unsureAt, type Caps, type Pending, type Shown, type Step } from "./view.js";

const LEASE_S = 90;
/** 이만큼 잇달아 안 되면 다리 상태에 남긴다. */
const TRIES_MAX = 12;
/** 끝난 답을 보이려고 애쓰는 동안 — 메신저가 몇 시간 멈춰도 답을 버리지 않는다. 이 뒤에는 닫고 다리 상태에 남긴다. */
const GIVE_UP_MS = 24 * 3600_000;
/** 다리가 꺼져 있는 동안 다시 보는 간격. */
const OFF_RETRY_MS = 60_000;
export const backoffMs = (tries: number): number => (tries > TRIES_MAX ? 600_000 : Math.min(120_000, 1_000 * 2 ** Math.max(0, Math.min(tries, 7))));
const why = (e: unknown): string => String((e as Error)?.message ?? e).slice(0, 200);

/** 글을 나중에 찾을 표식 — 실행의 무작위 열쇠에서 뽑는다. 메신저의 다른 앱이 볼 수 있는 칸이라 뜻이 있는 값을 싣지 않는다. */
const markOf = (r: store.RunRow, what: string, n: number): string => crypto.createHash("sha256").update(`${r.stopToken}|${what}|${n}`).digest("hex").slice(0, 24);

export interface DrawDeps { me: string; now(): number; open(id: string): Promise<Installation | null> }

/** 그릴 것이 없을 때까지 그린다. 돌려주는 수 = 다음에 깨울 때(ms), null = 더 깨울 일이 없다(다 보였거나 다른 프로세스가 그린다). */
export async function draw(runId: string, d: DrawDeps): Promise<number | null> {
  for (let n = 0; n < 1000; n++) {
    const r = await store.leaseRun(runId, d.me, LEASE_S);
    if (!r) return null;
    let until: Next;
    try { until = await once(r, d); }
    catch (e) {
      //  우리 쪽 고장(금고에 토큰이 없다 · 표를 읽지 못했다) — 간격을 늘려 가며 다시 한다. 적어 두므로 다른 프로세스와 정비도 그때까지 기다린다.
      const tries = r.attempts + 1;
      logger.warn({ install: r.install, run: runId, tries, err: why(e) }, "[messenger] 그리지 못했다 — 잠시 뒤 다시");
      await store.saveDrawn(runId, d.me, { attempts: tries, error: why(e) });
      until = d.now() + backoffMs(tries);
    }
    if (until === null) continue;
    if (until === "stop") return null;
    const rev = await store.releaseRun(runId, d.me, until);
    if (rev !== null && rev === r.rev) return until;   // 그사이 새 일이 왔으면(rev 가 커졌다) 곧바로 다시 그린다
  }
  return d.now() + 5_000;
}

/** 한 걸음 — 모습과 보인 것을 견줘 할 일 하나를 한다. */
async function once(r: store.RunRow, d: DrawDeps): Promise<Next> {
  const settle = async (error: string | null): Promise<Next> => ((await store.settleRun(r, d.me, error)) ? "stop" : null);
  if (r.endedAt !== null && !r.shown.done && d.now() - r.endedAt > GIVE_UP_MS) {
    logger.warn({ install: r.install, run: r.runId, ended: r.view.ended }, "[messenger] 답을 기한 안에 보이지 못했다");
    (await d.open(r.install).catch(() => null))?.problem(`답을 기한 안에 보이지 못했습니다(실행 ${r.runId}): ${r.error ?? "다리가 꺼져 있었습니다"}`);
    return settle("기한 안에 보이지 못했습니다");
  }
  //  다리가 꺼져 있다 — 다시 켜면 이어서 보인다. 다리를 지우면 이 행도 함께 지워진다(forgetInstallation).
  const inst = await d.open(r.install);
  if (!inst) return d.now() + OFF_RETRY_MS;
  const asks = await store.undrawnPrompts(r.runId);
  const own = inst.adapter.caps(), off = new Set(r.capsOff);
  const caps: Caps = { session: own.session && !off.has("session"), stop: own.stop && !off.has("session") && !off.has("stop"), stream: own.stream && !off.has("stream") };
  const priv = r.view.stage === "waiting" ? await store.privateAsk(r.runId) : null;
  const step = plan({
    askedPrivately: priv === "approval" ? ASKED_APPROVAL : priv === "choice" ? ASKED_PRIVATELY : null, frozen: off.has(NO_EDIT),
    view: r.view, shown: r.shown, caps, finale: r.finale, createdAt: r.createdAt, ahead: r.ahead, othersOpen: await store.othersOpen(r), promptsWaiting: asks.length > 0, now: d.now(), partMax: inst.adapter.partMax,
  });
  if (step.do === "settled") return settle(null);
  return step.do === "wait" ? step.until : perform(inst, r, step, asks, d);
}
/** 이 실행의 자리에서는 올린 글을 고칠 수 없다(caps_off 에 적는다). */
const NO_EDIT = "edit";

type Next = number | null | "stop";

/** 메신저에 쓰지 않는 걸음 — 되었다고 막힌 것이 풀린 것이 아니다. 실패 횟수를 되돌리면 읽기만 되는 장애에서 쉬지 않고 다시 올리게 된다. */
const SILENT: ReadonlySet<Step["do"]> = new Set(["find", "layout", "part_seal", "part_settle"]);
/** 할 일 하나를 한다. null = 곧바로 다음 것 · 수 = 그때까지 쉰다 · "stop" = 닫았다. */
async function perform(inst: Installation, r: store.RunRow, step: Step, asks: store.PromptRow[], d: DrawDeps): Promise<Next> {
  const save = (p: store.DrawnPatch): Promise<boolean> => store.saveDrawn(r.runId, d.me, p);
  //  부르기 전에 적는다 — 부른 뒤 적기 전에 죽어도 다음에 찾아보거나 고쳐 써서 잇는다. 적지 못했으면 자리를 잃은 것이다: 새로 쥔 쪽이 그린다.
  const ahead = marked(r.shown, step, d.now());
  if (ahead !== r.shown && !(await save({ shown: ahead }))) return "stop";
  try {
    const ref = await run(inst, r, step, asks, step.do === "find" ? null : ahead.pending, d);
    const shown = step.do === "find" ? found(r.shown, r.view, r.finale, ref, d.now()) : step.do === "prompts" ? r.shown : applied(r.shown, r.view, r.finale, step, d.now(), ref);
    return (await save({ shown, ...(r.attempts && !SILENT.has(step.do) ? { attempts: 0, error: null } : {}) })) ? null : "stop";
  } catch (e) {
    if (!(e instanceof MessengerError)) throw e;
    return failed(inst, r, ahead, step, e, d, save);
  }
}

async function run(inst: Installation, r: store.RunRow, step: Step, asks: store.PromptRow[], fresh: Pending | null, d: DrawDeps): Promise<string | null> {
  const a = inst.adapter, at: OutPlace = { channel: r.channel, thread: r.thread };
  const mark = fresh ? markOf(r, fresh.what, fresh.from) : undefined;
  const stop = (on: boolean): { controls?: Controls } => (on ? { controls: { kind: "stop", token: r.stopToken } } : {});
  const part = (n: number): string => r.shown.parts[n]!.ref;
  const known = [...r.shown.parts.map((p) => p.ref), ...(r.shown.note ? [r.shown.note.ref] : [])];
  switch (step.do) {
    case "find": {
      const q = { mark: markOf(r, step.pending.what, step.pending.from), head: step.pending.head, since: step.pending.at };
      if (step.pending.what !== "private") return a.find(at, { ...q, known });
      return r.finale?.kind === "private" && r.finale.to ? (await inDirect(inst, r.finale.to, q))?.ref ?? null : null;
    }
    case "session": await a.session(at, step.status, r.shown.session ? {} : { ...(r.title ? { title: r.title } : {}), initiator: r.requester }); return null;
    case "note_post": return a.post(at, { text: step.text, ...stop(step.stop), mark, rich: true });
    case "note_edit": await a.edit(at, r.shown.note!.ref, { text: step.text, ...stop(step.stop), rich: true }); return null;
    case "end_note": await a.edit(at, r.shown.note!.ref, { text: step.text, rich: true }); return null;
    case "note_remove": await a.remove(at, r.shown.note!.ref); return null;
    case "part_post": return step.stream ? a.streamStart(at, step.text, r.scope === "person" ? null : r.requester) : a.post(at, { text: step.text, mark });
    case "part_add":
      if (r.shown.parts[step.index]!.stream) await a.streamAppend(at, part(step.index), step.add); else await a.edit(at, part(step.index), { text: step.whole });
      return null;
    case "part_close": await a.streamStop(at, part(step.index), step.add, step.status); return null;
    case "part_edit": await a.edit(at, part(step.index), { text: step.text }); return null;
    case "part_remove": {
      //  지울 수 없는 자리면 내용을 비운다 — 보이면 안 되는 답의 일부나 옛 조각이 남지 않게.
      const ref = part(step.index);
      await a.remove(at, ref).catch((e) => { if (!(e instanceof MessengerError) || e.kind !== "refused") throw e; return a.edit(at, ref, { text: TAKEN_BACK }); });
      return null;
    }
    case "private_post": await a.direct(step.to, { text: step.text, mark }); return null;
    case "end_post": return a.post(at, { text: step.text, mark });
    case "prompts": for (const p of asks) await drawPrompt(inst, r, p, d); return null;
    default: return null;   // part_seal · part_settle · layout — 메신저를 부르지 않는다
  }
}
/** 그 사람과의 1:1 자리에서 앞서 올린 글을 찾는다 — 올렸는지 모를 때만 부른다. */
async function inDirect(inst: Installation, who: string, q: { mark: string; head: string; since: number }): Promise<store.PromptPost | null> {
  const channel = await inst.adapter.directPlace(who);
  const ref = channel ? await inst.adapter.find({ channel, thread: null }, { ...q, known: [] }) : null;
  return ref ? { channel: channel!, ref } : null;
}

// ── 물음 ────────────────────────────────────────────────────────────────────────────────────
/** 물음 하나를 올리거나 고친다 — 승인자마다 하나씩이면 올린 데까지 적으며 간다. */
async function drawPrompt(inst: Installation, r: store.RunRow, p: store.PromptRow, d: DrawDeps): Promise<void> {
  const a = inst.adapter, at: OutPlace = { channel: r.channel, thread: p.thread };
  if (p.state === "answered" || p.state === "closed") {
    const text = p.state === "answered" ? `${p.body?.text ?? ""}\n\n답: **${p.answer ?? ""}**${p.answeredBy ? ` (${p.answeredBy})` : ""}` : `${p.body?.text ?? ""}\n\n지난 항목이에요.`;
    for (const x of p.posts) {
      await a.edit({ channel: x.channel, thread: null }, x.ref, { text: text.trim(), rich: true }).catch((e) => { if (!(e instanceof MessengerError) || (e.kind !== "gone" && e.kind !== "refused")) throw e; });
    }
    await store.promptRedrawn(p.id);
    return;
  }
  const controls: Controls | undefined = !p.answerers.length ? undefined : p.kind === "approval"
    ? { kind: "approval", token: p.token, options: p.options.map((o) => ({ label: o.label, tone: o.id === "deny" ? "no" : "yes" })) }
    : { kind: "choice", token: p.token, options: p.options.map((o) => ({ label: o.label, ...(o.description ? { description: o.description } : {}) })), multiple: p.multiple, allowText: p.allowText };
  const m: OutMessage = {
    text: p.body?.text ?? "", ...(p.body?.fields?.length ? { fields: p.body.fields } : {}), ...(controls ? { controls } : {}), rich: true,
    //  승인할 사람은 이 대화를 보고 있지 않을 수 있다 — 이름을 불러 알린다.
    ...(p.kind === "approval" && !p.private && p.answerers.length ? { call: { label: "승인할 분", people: p.answerers } } : {}),
  };
  const posts = [...p.posts];
  //  앞서 올리다 끊겼으면 먼저 찾아본다 — 같은 물음이 둘 뜨지 않게.
  if (!p.tried) await store.promptTrying(p.id);
  const past = (what: string): { mark: string; head: string; since: number } => ({ mark: markOf(r, what, 0), head: "", since: p.createdAt });
  if (p.private && p.answerers.length) {
    //  본인에게만 묻는다 — 대화에는 «따로 물었다» 까지만 보인다(진행 글 · view.askedPrivately).
    for (const who of p.answerers.slice(posts.length)) {
      const q = past(`ask:${p.id}:${who}`);
      posts.push((p.tried ? await inDirect(inst, who, q) : null) ?? await a.direct(who, { ...m, mark: q.mark }));
      await store.promptPosted(p.id, posts, false);
      if (!(await store.leaseRun(r.runId, d.me, LEASE_S))) return;   // 받는 사람이 많으면 오래 걸린다 — 자리를 이어 쥐고, 잃었으면 새로 쥔 쪽이 잇는다
    }
  } else if (!posts.length) {
    const q = past(`ask:${p.id}`);
    const text = p.private ? NOBODY_TO_ASK : controls ? m.text : `${m.text}\n\n${NOBODY_TO_ASK}`;
    posts.push({ channel: r.channel, ref: (p.tried ? await a.find(at, { ...q, known: [] }) : null) ?? await a.post(at, { ...(p.private ? { rich: true } : m), text, mark: q.mark }) });
  }
  await store.promptPosted(p.id, posts, true);
}

// ── 막혔을 때 ────────────────────────────────────────────────────────────────────────────────
/** 보이는 것이 조금 덜할 뿐 답에는 영향이 없는 일 — 안 되면 한 것으로 치고 넘어간다. 좁은 답을 걷는 일은 여기 들지 않는다: 걷힐 때까지 다시 한다. */
const cosmetic = (step: Step, r: store.RunRow): boolean => step.do === "note_edit" || step.do === "note_remove" || step.do === "session" || (step.do === "part_remove" && r.finale?.kind !== "private");

/** ahead = 부르기 전에 적어 둔 모습(올리는 중 · 모르는 글). 메신저가 받지 않은 것이 분명하면 그 표시를 거둔 r.shown 에서 잇는다. */
async function failed(inst: Installation, r: store.RunRow, ahead: Shown, step: Step, e: MessengerError, d: DrawDeps, save: (p: store.DrawnPatch) => Promise<boolean>): Promise<Next> {
  const now = d.now(), before = r.shown;
  const cleared: Shown = { ...before, pending: step.do === "find" ? before.pending : null };
  const setPart = (o: Partial<Shown["parts"][number]>): Shown => ({ ...cleared, parts: cleared.parts.map((p, n) => ("index" in step && n === step.index ? { ...p, ...o } : p)) });
  const later = async (shown: Shown, afterMs?: number): Promise<Next> => {
    const attempts = r.attempts + 1;
    if (attempts === TRIES_MAX) inst.problem(`메신저가 받지 않아 대화에 보이지 못하고 있습니다(실행 ${r.runId} · 다시 해 보는 중): ${why(e)}`);
    //  끝난 답은 메신저가 몇 시간 멈춰도 버리지 않는다(GIVE_UP_MS 까지). 도는 일의 표시는 잠시 접고 다음 사건을 기다린다.
    if (attempts >= TRIES_MAX && e.kind !== "retry" && !(r.view.ended && e.kind === "unknown")) return close(shown);
    await save({ shown, attempts, error: why(e) });
    return now + (afterMs ?? backoffMs(attempts));
  };
  const close = async (shown: Shown): Promise<Next> => {
    inst.problem(`대화에 답을 보이지 못했습니다(실행 ${r.runId}): ${why(e)}`);
    logger.warn({ install: r.install, run: r.runId, step: step.do, err: why(e) }, "[messenger] 답을 보이지 못했다");
    //  아직 도는 실행이면 닫지 않고 끝을 기다린다 — 진행 표시가 안 되는 것일 뿐, 답은 올릴 수 있을지 모른다.
    if (!r.view.ended) { await save({ shown, attempts: 0, error: why(e) }); return now + 60_000; }
    await save({ shown, error: why(e) });
    return (await store.settleRun({ ...r, shown }, d.me, why(e))) ? "stop" : null;
  };
  const skip = async (): Promise<Next> => { await save({ shown: applied(cleared, r.view, r.finale, step, now), error: why(e) }); return null; };
  const streaming = (step.do === "part_add" || step.do === "part_close") && !!before.parts[step.index]?.stream;
  //  곁들인 표시는 잠깐 막혔다고 답을 붙잡지 않는다. 끝난 뒤의 마무리(표시 풀기 · 진행 글 걷기)만 다시 해 본다.
  if (cosmetic(step, r) && (r.view.ended ? e.kind === "unsupported" || (r.attempts >= 5 && (e.kind === "retry" || e.kind === "unknown")) : e.kind === "retry" || e.kind === "unknown")) return skip();
  switch (e.kind) {
    case "unsupported": {
      const f = e.o.feature;
      if (!f) return close(cleared);
      if (!e.o.here) inst.adapter.disable(f, why(e));
      await save({ shown: cleared, capsOff: [...new Set([...r.capsOff, f])], error: why(e) });
      return null;
    }
    case "retry": return later(cleared, e.o.afterMs);
    case "unknown":
      //  새 글이면 «올리는 중» 을 남긴다 — 다음에 찾아본 뒤 다시 한다. 이어 쓰기는 됐는지 알 수 없어 된 것으로 치고, 끝에 전문으로 고쳐 쓴다.
      if (streaming) {
        const as: Step = step.do === "part_close" ? { ...step, final: false } : step;
        await save({ shown: unsureAt(applied(cleared, r.view, r.finale, as, now), (step as { index: number }).index), error: why(e) });
        return null;
      }
      return later(ahead.pending ? ahead : cleared);
    //  메신저가 이미 닫은 글이다(시간 상한 · 사람의 중단) — 보인 데까지만 닫힌 글로 두고, 남은 글은 다음 글이나 고쳐 쓰기로 잇는다.
    //   그때 처리 중 표시가 어떻게 됐는지는 알 수 없다(시간 상한이면 풀리고, 사람이 중단했으면 그대로다) — «걸려 있을 수 있다» 로 적는다: 도는 중이면 곧바로 다시 걸고, 끝나면 푼다.
    case "closed": await save({ shown: { ...setPart({ open: false }), session: { status: "processing", at: 0 } } }); return null;
    //  닫힌 줄 알았는데 아직 이어 쓰는 중이다 — 다시 닫는다.
    case "streaming": return later(setPart({ open: true, stream: true, final: false }), 1_000);
    case "gone":
      //  사람이 그 글을 지웠다 — 다시 올리지 않는다.
      if (step.do === "note_edit" || step.do === "note_remove" || step.do === "end_note") { await save({ shown: { ...cleared, note: null } }); return null; }
      if (step.do === "part_remove") return skip();
      if ("index" in step) { await save({ shown: setPart({ open: false, unsure: false, final: true }) }); return null; }
      return close(cleared);
    case "refused":
      if (cosmetic(step, r)) return skip();
      //  걷지도 비우지도 못했다 — 더 할 수 있는 것이 없다. 관리자가 알 수 있게 남긴다.
      if (step.do === "part_remove") { inst.problem(`본인에게만 보일 답의 앞부분을 대화에서 걷지 못했습니다(실행 ${r.runId}) — 슬랙에서 직접 지워 주세요: ${why(e)}`); return skip(); }
      //  이어 쓰기를 더 받지 않는다 — 그 글은 거기서 닫고 이 실행은 대체 표시로 돈다.
      if (streaming) { await save({ shown: setPart({ open: false, unsure: true }), capsOff: [...new Set([...r.capsOff, "stream"])], error: why(e) }); return null; }
      //  올린 글을 고칠 수 없다(메신저의 고치기 제한) — 앞 글은 두고 답 전체를 새로 올린다. 답이 빠지는 것보다 겹치는 편이 낫다.
      if ((step.do === "part_edit" || step.do === "part_add") && e.o.code !== "channel_not_found") {
        await save({ shown: { ...cleared, parts: [], text: "", layout: null, rewrite: false }, capsOff: [...new Set([...r.capsOff, NO_EDIT])], error: why(e) });
        return null;
      }
      return close(cleared);
  }
}
