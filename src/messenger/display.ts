// 실행 하나를 메신저에 그린다(#6668) — «다음에 할 일 하나»(view.plan)를 하고, 한 만큼 적고, 다시 고른다. 어디서 끊겨도 적어 둔 데서 잇는다.
//  한 실행은 한 프로세스만 그린다(leaseRun). 메신저가 느리면 이 고리만 늦어지고, 실행 코어와 다른 대화는 그대로 돈다.
import crypto from "node:crypto";
import { logger } from "../log.js";
import { MessengerError, type Controls, type MessengerAdapter, type OutMessage, type OutPlace, type ReplyProfile } from "./adapter.js";
import type { Installation } from "./installation.js";
import * as store from "./store.js";
import { ASKED_APPROVAL, ASKED_PRIVATELY, ASKED_YOUR_APPROVAL, NOBODY_TO_ASK, TAKEN_BACK, WHERE_ASKED } from "./texts.js";
import { afterFailure, applied, found, marked, NO_EDIT, plan, splitAnswers, type Caps, type Pending, type Shown, type Step } from "./view.js";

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

export interface DrawDeps { me: string; now(): number; open(id: string): Promise<Installation | null>; /** 프로세스가 꺼지는 중인가 */ stopping(): boolean }
/**
 * 못 잡은 자리를 다시 보는 때 — 풀리는 때에 맞추되 3초를 넘기지 않는다. 배포 교대에서 꺼지는 쪽은 남은 일을 두고 일찍 놓는데, 놓았다고 알려 줄 길이 없다.
 *  정비에 맡기지 않는 까닭: 매니지드의 정비는 그 워크스페이스에 요청이 와야 돈다(없으면 관리 서버의 5분 틱). 웹을 열지 않고 메신저만 쓰는 곳은 답을 그만큼 기다리게 된다.
 */
export const heldRetryMs = (left: number): number => Math.min(left + 200, 3_000);

/** 그릴 것이 없을 때까지 그린다. 돌려주는 수 = 다음에 깨울 때(ms), null = 더 깨울 일이 없다(다 보였거나, 꺼지는 중이라 다음 프로세스에 넘긴다). */
export async function draw(runId: string, d: DrawDeps): Promise<number | null> {
  for (let n = 0; n < 1000; n++) {
    if (d.stopping()) { await store.releaseRun(runId, d.me, null); return null; }   // 깨울 때는 그대로 둔다 — 다음 프로세스가 그때 잇는다
    const r = await store.leaseRun(runId, d.me, LEASE_S);
    if (!r) {
      //  다른 프로세스가 그린다 — 살아 있으면 새 일도 그쪽이 본다(releaseRun 의 rev). 꺼지는 중이거나 꺼졌으면 볼 쪽이 없으므로 다시 온다.
      const left = await store.runHeldFor(runId);
      return left === null ? null : d.now() + heldRetryMs(left);
    }
    //  막혀서 쉬는 중이다 — 새 사건이 왔어도 메신저가 말한 때(또는 늘려 온 간격)까지는 부르지 않는다.
    if (r.attempts > 0 && r.nextAt > d.now()) { await store.releaseRun(runId, d.me, r.nextAt); return r.nextAt; }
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

/** 그릴 모습 — 답 글은 이 메신저가 제대로 그리게 다듬고, 끝 글은 진행 글 뒤로 사람이 쓴 글이 있으면(«중단» 이라고 쓴 글 · 추가 지시) 맨 아래에 새로 올린다. 표에는 받은 그대로 둔다. */
async function dressed(r: store.RunRow, a: MessengerAdapter): Promise<store.RunRow> {
  const f = r.finale, note = r.shown.note;
  const below = f?.kind === "notice" && f.keep && note !== null && !r.shown.ended && await store.saidAfter(r, note.born ?? note.at);
  return { ...r, view: { ...r.view, text: a.tidy(splitAnswers(r.view.text, r.view.ends ?? []), r.view.ended === null) }, finale: !f ? f : f.kind === "notice" ? { ...f, keep: f.keep && !below } : { ...f, text: a.tidy(f.text, false) } };
}

/** 한 걸음 — 모습과 보인 것을 견줘 할 일 하나를 한다. */
async function once(row: store.RunRow, d: DrawDeps): Promise<Next> {
  const settle = async (error: string | null): Promise<Next> => ((await store.settleRun(row, d.me, error)) ? "stop" : null);
  if (row.endedAt !== null && !row.shown.done && d.now() - row.endedAt > GIVE_UP_MS) {
    logger.warn({ install: row.install, run: row.runId, ended: row.view.ended }, "[messenger] 답을 기한 안에 보이지 못했다");
    (await d.open(row.install).catch(() => null))?.problem(`답을 기한 안에 보이지 못했습니다(실행 ${row.runId}): ${row.error ?? "다리가 꺼져 있었습니다"}`);
    return settle("기한 안에 보이지 못했습니다");
  }
  //  다리가 꺼져 있다 — 다시 켜면 이어서 보인다. 다리를 지우면 이 행도 함께 지워진다(forgetInstallation).
  const inst = await d.open(row.install);
  if (!inst) return d.now() + OFF_RETRY_MS;
  const r = await dressed(row, inst.adapter);
  const asks = await store.undrawnPrompts(r.runId);
  const own = inst.adapter.caps(), off = new Set(r.capsOff);
  const caps: Caps = { session: own.session && !off.has("session"), stop: own.stop && !off.has("session") && !off.has("stop"), stream: own.stream && !off.has("stream") && (r.scope === "person" || r.requester !== null) };   // 채널의 이어 쓰기는 읽을 사람을 정해야 한다 — 맡긴 사람이 없으면 고쳐 쓰기로 보인다
  const priv = r.view.stage === "waiting" ? await store.privateAsk(r.runId) : null;
  // 접수 뒤 실행 정책이 담당자를 확정하면 진행 중 표시도 새 담당자로 한 번 갱신한다.
  let pending: Promise<ReplyProfile | null> | undefined;
  const profile = () => pending ??= inst.profile?.(r.runId).catch(() => null) ?? Promise.resolve(null);
  if (caps.session && r.shown.session && !r.shown.session.agentName && !r.view.ended && await profile()) {
    r.shown = { ...r.shown, session: { ...r.shown.session, at: 0 } };
  }
  const step = plan({
    askedPrivately: !priv ? null : priv.kind === "choice" ? ASKED_PRIVATELY : r.requester && priv.answerers.includes(r.requester) ? ASKED_YOUR_APPROVAL : ASKED_APPROVAL, frozen: off.has(NO_EDIT),
    view: r.view, shown: r.shown, caps, finale: r.finale, createdAt: r.createdAt, ahead: r.ahead, othersOpen: await store.othersOpen(r), promptsWaiting: asks.length > 0, now: d.now(), partMax: inst.adapter.partMax,
  });
  if (step.do === "settled") return settle(null);
  if (step.do !== "wait") {
    const sends = ["session", "part_post", "part_edit", "part_add", "part_close", "private_post", "find"].includes(step.do);
    return perform(inst, r, step, asks, d, sends ? await profile() : null);
  }
  //  지금 할 것이 없다 = 막혔던 것이 풀렸다. 횟수를 되돌려야 다음 사건을 곧바로 보인다(attempts 가 남아 있으면 «쉬는 중» 으로 읽는다).
  if (r.attempts > 0 && !(await store.saveDrawn(r.runId, d.me, { attempts: 0, error: null }))) return "stop";
  return step.until;
}

type Next = number | null | "stop";

/** 메신저에 쓰지 않는 걸음 — 되었다고 막힌 것이 풀린 것이 아니다. 실패 횟수를 되돌리면 읽기만 되는 장애에서 쉬지 않고 다시 올리게 된다. */
const SILENT: ReadonlySet<Step["do"]> = new Set(["find", "layout", "part_seal", "part_settle"]);
/** 할 일 하나를 한다. null = 곧바로 다음 것 · 수 = 그때까지 쉰다 · "stop" = 닫았다. */
async function perform(inst: Installation, r: store.RunRow, step: Step, asks: store.PromptRow[], d: DrawDeps, profile: ReplyProfile | null): Promise<Next> {
  const save = (p: store.DrawnPatch): Promise<boolean> => store.saveDrawn(r.runId, d.me, p);
  //  부르기 전에 적는다 — 부른 뒤 적기 전에 죽어도 다음에 찾아보거나 고쳐 써서 잇는다. 적지 못했으면 자리를 잃은 것이다: 새로 쥔 쪽이 그린다.
  const ahead = marked(r.shown, step, d.now());
  if (ahead !== r.shown && !(await save({ shown: ahead }))) return "stop";
  try {
    const ref = await run(inst, r, step, asks, step.do === "find" ? null : ahead.pending, d, profile);
    const shown = step.do === "find" ? found(r.shown, r.view, r.finale, ref, d.now()) : step.do === "prompts" ? r.shown : applied(r.shown, r.view, r.finale, step, d.now(), ref);
    if (step.do === "session" && step.status !== "active" && shown.session && profile) shown.session.agentName = profile.name;
    return (await save({ shown, ...(r.attempts && !SILENT.has(step.do) ? { attempts: 0, error: null } : {}) })) ? null : "stop";
  } catch (e) {
    if (!(e instanceof MessengerError)) throw e;
    return failed(inst, r, ahead, step, e, d, save);
  }
}

async function run(inst: Installation, r: store.RunRow, step: Step, asks: store.PromptRow[], fresh: Pending | null, d: DrawDeps, profile: ReplyProfile | null): Promise<string | null> {
  const a = inst.adapter, at: OutPlace = { channel: r.channel, thread: r.thread };
  // 설정은 설치 전체가 아니라 지금 보낼 답 하나에만 붙인다. 사진 조회가 실패해도 답은 보낸다.
  if (profile) at.profile = profile;
  const mark = fresh ? markOf(r, fresh.what, fresh.from) : undefined;
  const stop = (on: boolean): { controls?: Controls } => (on ? { controls: { kind: "stop", token: r.stopToken } } : {});
  const part = (n: number): string => r.shown.parts[n]!.ref;
  const known = [...r.shown.parts.map((p) => p.ref), ...r.shown.strays, ...(r.shown.note ? [r.shown.note.ref] : [])];
  //  지울 수 없는 자리면 내용을 비운다 — 보이면 안 되는 답의 일부나 옛 조각이 남지 않게.
  const takeBack = (ref: string): Promise<void> => a.remove(at, ref).catch((e) => { if (!(e instanceof MessengerError) || e.kind !== "refused") throw e; return a.edit(at, ref, { text: TAKEN_BACK }); });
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
    case "part_remove": await takeBack(part(step.index)); return null;
    case "stray_remove": await takeBack(step.ref); return null;
    case "private_post": await a.direct(step.to, { text: step.text, mark, profile: at.profile }); return null;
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
    ? { kind: "approval", token: p.token, options: p.options.map((o) => ({ label: o.label, tone: o.id === "deny" ? (p.body?.confirm ? "back" : "no") : p.body?.confirm ? "risky" : "yes" })) }
    : { kind: "choice", token: p.token, options: p.options.map((o) => ({ label: o.label, ...(o.description ? { description: o.description } : {}) })), multiple: p.multiple, allowText: p.allowText };
  //  승인할 분은 이 대화를 보고 있지 않을 수 있다 — 스레드에서는 이름을 불러 알린다(1:1 은 본인뿐이라 부를 것이 없다). 다른 분께 따로 물을 때는 누가 부탁했는지 적는다.
  const mine = r.requester !== null && p.answerers.includes(r.requester);
  const call = p.kind !== "approval" || !p.answerers.length ? null : !p.private ? (r.scope === "person" ? null : { label: "승인할 분", people: p.answerers }) : mine || !r.requester ? null : { label: "부탁한 분", people: [r.requester] };
  const m: OutMessage = {
    text: p.body?.text ?? "", ...(p.body?.fields?.length ? { fields: p.body.fields } : {}), ...(controls ? { controls } : {}), rich: true,
    ...(call ? { call } : {}),
  };
  const posts = [...p.posts];
  //  앞서 올리다 끊겼으면 먼저 찾아본다 — 같은 물음이 둘 뜨지 않게.
  if (!p.tried) await store.promptTrying(p.id);
  const past = (what: string): { mark: string; head: string; since: number } => ({ mark: markOf(r, what, 0), head: "", since: p.createdAt });
  if (p.private && p.answerers.length) {
    //  따로 묻는다 — 대화에는 «따로 물었다» 까지만 보인다(진행 글 · view.askedPrivately). 1:1 에서는 어느 대화의 일인지 보이지 않으므로 부탁한 글로 가는 줄을 단다(그 글을 열 수 있는 사람에게만).
    const from = (r.scope === "channel" || (mine && r.scope !== "person")) && r.sourceTs && posts.length < p.answerers.length ? await a.linkTo(at, r.sourceTs) : null;
    if (from) m.fields = [...(m.fields ?? []), { name: WHERE_ASKED, value: `[열기](${from})` }];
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
/** 받지 않은 까닭에 따라 적고 이어 간다 — 무엇을 할지는 view.afterFailure 가 고른다. */
async function failed(inst: Installation, r: store.RunRow, ahead: Shown, step: Step, e: MessengerError, d: DrawDeps, save: (p: store.DrawnPatch) => Promise<boolean>): Promise<Next> {
  const f = afterFailure({ step, before: r.shown, ahead, view: r.view, finale: r.finale, kind: e.kind, feature: e.o.feature, code: e.o.code, now: d.now() });
  const patch: store.DrawnPatch = { shown: f.shown, error: why(e), ...(f.off ? { capsOff: [...new Set([...r.capsOff, f.off])] } : {}) };
  if (e.kind === "unsupported" && e.o.feature && !e.o.here) inst.adapter.disable(e.o.feature, why(e));
  if (f.leftBehind) inst.problem(`본인에게만 보일 답의 앞부분을 대화에서 걷지 못했습니다(실행 ${r.runId}) — 메신저에서 직접 지워 주세요: ${why(e)}`);
  if (f.next === "now") return (await save(patch)) ? null : "stop";
  const attempts = r.attempts + 1;
  //  끝난 답은 메신저가 몇 시간 멈춰도 버리지 않는다(GIVE_UP_MS 까지). 도는 일의 표시는 잠시 접고 다음 사건을 기다린다.
  if (f.next === "later" && (attempts < TRIES_MAX || e.kind === "retry" || (r.view.ended && e.kind === "unknown"))) {
    if (attempts === TRIES_MAX) inst.problem(`메신저가 받지 않아 대화에 보이지 못하고 있습니다(실행 ${r.runId} · 다시 해 보는 중): ${why(e)}`);
    await save({ ...patch, attempts });
    return d.now() + (f.afterMs ?? e.o.afterMs ?? backoffMs(attempts));
  }
  inst.problem(`대화에 답을 보이지 못했습니다(실행 ${r.runId}): ${why(e)}`);
  logger.warn({ install: r.install, run: r.runId, step: step.do, err: why(e) }, "[messenger] 답을 보이지 못했다");
  //  아직 도는 실행이면 닫지 않고 끝을 기다린다 — 진행 표시가 안 되는 것일 뿐, 답은 올릴 수 있을지 모른다.
  if (!r.view.ended) { await save({ ...patch, attempts: 0 }); return d.now() + 60_000; }
  await save(patch);
  return (await store.settleRun({ ...r, shown: f.shown }, d.me, why(e))) ? "stop" : null;
}
