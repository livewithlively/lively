// 받은 일 하나를 처리한다(#6668) — 무엇으로 볼지 고르고(decide) · 누가 · 어디서를 서버가 확인한 사실로 채워 실행 코어에 넘기고 · 답할 자리를 적는다.
//
// ── 실행 계정 ────────────────────────────────────────────────────────────────────────────────
//  이 파일은 어떤 AI 계정으로 돌지 모른다. 실행 코어에 넘기는 요청(InboundRequest)에는 계정 칸이 없고, 사람의 글 · 단추 값은 payload 의 정해진 칸에만 들어간다.
//  그래서 누가 말하든, 글에 무엇을 적든 계정은 바뀌지 않는다(시험: inbound.test «계정»).
import {
  CONTEXT_LINES_MAX, CONTRACT_VERSION, TEXT_MAX, type ActorRef, type Audience, type ContextLine, type InboundKind, type InboundPayloads, type InboundRequest,
  type ReceiveResult, type RuntimePort,
} from "../agent-runtime/contract.js";
import { currentWorkspaceId } from "../agent-runtime/ports.js";
import type { OutPlace } from "./adapter.js";
import { answerOf, decidePost, NOTHING_RUNNING, runToStop, type Decision } from "./decide.js";
import type { Installation } from "./installation.js";
import { linkByText, notLinkedText, offerText, waitingText } from "./link.js";
import { placeKeyOf } from "./keys.js";
import type { Signal, SignalPlace } from "./signal.js";
import { holdNotice, type RouteHold } from "../org/bridge/route-rule.js";
import { routeHoldNow } from "../org/bridge/route-use.js";
import * as store from "./store.js";
import { ALREADY_ANSWERED, literal, NOT_YOURS, PAST_ITEM, PICK_FIRST, READ_THREAD, refusalText, RUN_ENDED, SAY_SOMETHING, SORRY, TASK_BUSY, TASK_SKIPPED, taskHeld, taskMissed } from "./texts.js";

type Post = Extract<Signal, { kind: "post" }>;
/** 조금 뒤 다시 할 일 — 아직 준비되지 않았다(물음을 올리는 중). */
export class NotYet extends Error { constructor(readonly afterMs: number) { super("아직 준비되지 않았습니다"); } }

/** 처리 결과 — outcome 은 기록에 남는 말, runs 는 다시 그릴 실행. */
export interface Handled { outcome: string; runs: string[] }
const done = (outcome: string, ...runs: Array<string | null>): Handled => ({ outcome, runs: runs.filter((x): x is string => !!x) });

/** 답을 달 자리(그 글의 스레드) · 본인에게만 보일 안내의 자리. 답글이 하나도 없는 채널 글 아래에는 «본인에게만» 글이 보이지 않아 채널에 바로 보인다. */
const threadOf = (p: SignalPlace): string | null => p.root ?? p.ts;
const quietPlace = (p: SignalPlace): OutPlace => ({ channel: p.channel, thread: p.scope === "person" || p.channel.startsWith("D") ? threadOf(p) : p.root });

interface Where { audience: Audience; scope: Audience["scope"]; outside: boolean }
/** 답을 볼 수 있는 범위 — 자리의 종류를 이벤트가 말하지 않았으면 메신저에 묻는다. 바깥 사람이 부른 자리는 바깥 사람이 보는 자리다. */
async function whereOf(inst: Installation, p: SignalPlace, actor: ActorRef | null): Promise<Where> {
  const known = p.scope === "person" ? { scope: "person" as const, external: false } : await inst.adapter.placeOf(p.channel);
  const scope = p.scope ?? known.scope;
  const outside = known.external || actor?.standing === "external" || actor?.standing === "unknown";
  return { scope, outside, audience: { scope, placeKey: placeKeyOf(inst.adapter.system, scope, p.channel), memberId: scope === "person" ? actor?.memberId ?? null : null, hasExternal: outside } };
}

/** 실행 코어에 넘길 요청 — 정해진 칸만 채운다. */
function request<K extends InboundKind>(row: store.InboxRow, actor: ActorRef, audience: Audience, kind: K, payload: InboundPayloads[K], o: { target?: string | null; suffix?: string } = {}): InboundRequest {
  return {
    v: CONTRACT_VERSION, workspaceId: currentWorkspaceId(), installationId: row.install, conversationKey: row.key, eventId: `${row.eventKey}${o.suffix ?? ""}`,
    actorRef: actor, audience, kind, payload, targetRunId: o.target ?? null,
  } as InboundRequest;
}

export async function handleSignal(row: store.InboxRow, inst: Installation, rt: RuntimePort, now: number): Promise<Handled> {
  const s = row.inbound.signal;
  const say = (text: string): Promise<void> => inst.adapter.whisper(quietPlace(s.place), s.sender.externalId, text).catch((e) => { inst.problem(`안내를 보내지 못했습니다: ${String((e as Error)?.message ?? e).slice(0, 200)}`); });
  if (s.kind === "press") return press(row, s, inst, rt, say, now);
  if (s.kind === "post" && await routeStopped(row)) return done("filtered:호출 중단");
  //  계정을 잇는 말(번호 · «계정 연결») — 일을 시키는 말이 아니라서 에이전트에게 넘기지 않는다. 업무를 깨우는 경로보다도 먼저 본다.
  if (s.kind === "post" && s.called && !s.sender.bot && !row.inbound.byRoute && !s.attachments.length) {
    const l = await linkByText(inst, s.sender.externalId, await inst.adapter.readable(s.text), rt);
    if (l) { await say(l.say); await store.forgetUnstarted(row); return done(l.outcome); }
  }
  if (s.kind === "post" && row.inbound.task && row.inbound.agentKey) return startTask(row, { ...s, text: await inst.adapter.readable(s.text) }, row.inbound.agentKey, row.inbound.task, inst, rt, say);
  const facts = await store.factsOf(row);
  if (s.kind === "stop") {
    const run = runToStop(facts, s.place.root, s.sender.externalId);
    if (run) return cancel(row, run.runId, inst, rt, say);
    //  보이는 표시만 남았다 — 실행은 이미 끝났다. 표시를 푼다.
    await inst.adapter.session({ channel: s.place.channel, thread: s.place.root }, "active", {}).catch(() => undefined);
    await say(NOTHING_RUNNING);
    return done("nothing_running");
  }
  const post: Post = { ...s, text: await inst.adapter.readable(s.text) };
  const d = decidePost(post, facts, inst.settings, now);
  switch (d.do) {
    case "legacy": return done("filtered:대화의 글이 아님");
    case "remember": {
      const a = await inst.actor(post.sender.externalId);
      await store.rememberLine(row, { who: a.displayName ?? "이름 모름", standing: a.standing, text: post.text });
      return done("remembered");
    }
    case "reply": await say(d.text); return done("answered");
    case "cancel": return cancel(row, d.runId, inst, rt, say);
    case "choice": case "approval": {
      const p = await store.promptByToken(row.install, d.token);
      return p ? answer(row, p, d, inst, rt, say, now) : done("stale");
    }
    case "message": return ask(row, post, null, inst, rt, say);
    case "followup": return ask(row, post, d.runId, inst, rt, say);
  }
}

// ── 새 요청 · 추가 지시 ────────────────────────────────────────────────────────────────────────
type Say = (text: string) => Promise<void>;

// 참여자와 앞 글을 가져오는 동안에도 외부 허용 또는 담당이 바뀔 수 있다.
async function routeStopped(row: store.InboxRow): Promise<boolean> {
  if (!row.inbound.agentKey || await store.routeStillAssigned(row)) return false;
  await store.forgetUnstarted(row);
  return true;
}

/** 이 호출에 정해 둔 기간 · 제외일 · 하루 횟수 — 새로 시작할 때만 본다. 이미 하는 일에 덧붙이는 말과 중단은 막지 않는다. */
const routeHeld = (row: store.InboxRow): Promise<RouteHold | null> => (row.inbound.agentKey && row.inbound.routeSeq
  ? routeHoldNow(row.install, row.inbound.routeSeq, row.inbound.agentKey, row.id) : Promise.resolve(null));

/** 이 사람의 요청을 받나 — 구성원은 받는다. 가입하지 않은 같은 팀 사람은 켠 다리만, 그 밖(다른 회사 · 모르는 사람)은 바깥 사람을 받기로 한 경로만. */
function admits(a: ActorRef, inst: Installation, outside: boolean): boolean {
  if (a.kind !== "person") return false;
  return a.standing === "member" || outside || (a.standing === "colleague" && inst.settings.colleagues);
}

async function ask(row: store.InboxRow, s: Post, followRun: string | null, inst: Installation, rt: RuntimePort, say: Say): Promise<Handled> {
  const actor = await inst.actor(s.sender.externalId);
  if (!admits(actor, inst, row.inbound.outside)) {
    //  (#6783) 팀 온보딩이 끝나기 전에는 계정을 이어도 일을 시작하지 못한다 — 같은 팀 사람에게는 무엇을 기다리는지 말한다.
    if (actor.kind === "person" && !row.inbound.byRoute) await say((actor.standing === "colleague" ? await waitingText(inst, rt) : null) ?? await notLinkedText(actor, inst));
    await store.forgetUnstarted(row);
    return done(`filtered:받지 않는 사람(${actor.standing})`);
  }
  if (!s.text.trim() && !s.attachments.length && s.place.root === null) { await say(SAY_SOMETHING); return done("empty"); }
  const where = await whereOf(inst, s.place, actor);
  // 관리자가 정한 다리 경로가 우선이다. 사람 멘션을 표시 이름으로 바꾸기 전의 원문만 해석한다.
  const raw = row.inbound.signal;
  const pick = inst.assign && raw.kind === "post" && !row.inbound.agentKey && !where.outside && actor.standing === "member" && actor.memberId
    ? await inst.assign(raw.text, s.place.root && !followRun ? { install: row.install, key: row.key, thread: s.place.root, sender: s.sender.externalId, member: actor.memberId } : null)
    : null;
  if (pick && "problem" in pick) { await say(pick.problem); await store.forgetUnstarted(row); return done("assignment_question"); }
  const text = pick ? await inst.adapter.readable(pick.text) : s.text;
  const base = { ...(pick ? { assignedAgent: pick.key } : {}), text: (text.trim() || (s.attachments.length ? "" : READ_THREAD)).slice(0, TEXT_MAX), ...(s.attachments.length ? { attachments: s.attachments } : {}) };
  if (followRun) {
    if (await routeStopped(row)) return done("filtered:호출 중단");
    const res = await rt.receive(request(row, actor, where.audience, "followup", base, { target: followRun }));
    //  그사이 끝났다 — 새 요청으로 잇는다(번호를 달리해 «이미 받음» 으로 버려지지 않게).
    if (res.status !== "stale" && !(res.status === "refused" && res.code === "no_such_run")) return took(row, s, res, actor, where, inst, say);
  }
  const held = await routeHeld(row);
  if (held) {
    if (!row.inbound.byRoute) await say(holdNotice(literal(await store.agentName(row.inbound.agentKey!)), held));
    await store.forgetUnstarted(row);
    return done(`filtered:${held.why}`);
  }
  const { lines, started } = await store.aheadLines(row);
  const context = [...(!started && s.place.root !== null && s.place.ts ? await pastLines(inst, s.place) : []), ...lines].slice(-CONTEXT_LINES_MAX);
  const payload = { ...base, ...(row.inbound.agentKey ? { agentKey: row.inbound.agentKey } : {}), ...(context.length ? { context } : {}) };
  if (await routeStopped(row)) return done("filtered:호출 중단");
  const out = await took(row, s, await rt.receive(request(row, actor, where.audience, "message", payload, followRun ? { suffix: ":new" } : {})), actor, where, inst, say);
  //  1:1 대화의 첫 요청 — 아직 이어지지 않은 사람에게 한 번 권한다(잇기 전에는 개인 설정 · 권한을 쓰지 않는다). 가입하지 않은 사람을 받는 다리에서는 이메일이 다른 구성원도 여기서 처음 안다.
  if (!started && where.scope === "person" && out.runs.length) await offerConfirm(actor, inst, say);
  return out;
}
/** 계정을 잇는 링크를 본인에게만 보낸다. */
async function offerConfirm(actor: ActorRef, inst: Installation, say: Say): Promise<void> {
  const text = await offerText(actor, inst);
  if (text) await say(text);
}

/** 불리기 전부터 있던 스레드의 앞 글 — 누가 쓴 글인지 붙여 자료로 넘긴다. 못 읽으면 그 사실 한 줄. */
async function pastLines(inst: Installation, p: SignalPlace): Promise<ContextLine[]> {
  try {
    const past = await inst.adapter.past({ channel: p.channel, thread: p.root }, p.ts!, 30);
    const people = new Map<string, ActorRef>();
    for (const id of [...new Set(past.map((l) => l.externalId).filter((x): x is string => !!x))].slice(0, 15)) people.set(id, await inst.actor(id));
    return store.trimLines(past.filter((l) => l.text.trim()).map((l): ContextLine => {
      const a = l.externalId ? people.get(l.externalId) : undefined;
      return { who: l.mine ? "이 봇" : a?.displayName ?? (l.botId ? "다른 봇" : "이름 모름"), standing: l.mine ? "self" : l.botId ? "bot" : a?.standing ?? "unknown", text: l.text, at: l.at };
    }));
  } catch (e) {
    inst.problem(`스레드의 앞 글을 읽지 못했습니다: ${String((e as Error)?.message ?? e).slice(0, 200)}`);
    return [{ who: "라이블리", standing: "bot", text: "(이 스레드의 앞 글을 읽지 못했다)" }];
  }
}

const titleOf = (text: string): string | null => text.split("\n").map((l) => l.trim()).find(Boolean)?.slice(0, 80) ?? null;

/** 실행을 이 글의 스레드에 잇는다 — 진행과 답이 거기에 보인다. who 가 null 이면 맡긴 사람이 없는 일이다(봇 글 신호). */
async function bindRun(row: store.InboxRow, s: Post, where: Where, who: string | null, runId: string, conversationId: string | null): Promise<void> {
  await store.ensureRun({
    install: row.install, key: row.key, runId, channel: s.place.channel, thread: threadOf(s.place), sourceTs: s.place.ts, scope: where.scope, outside: where.outside,
    requester: who, title: titleOf(s.text),
  });
  if (conversationId) await store.conversationTook(row, conversationId, who);
}

// ── 에이전트의 업무 ────────────────────────────────────────────────────────────────────────────
/** 신원을 준비하는 중이라는 거절을 다시 넘겨 보는 횟수 — 3초씩 약 1분. */
const STARTING_TRIES = 20;
/** 봇 글 신호 · 정기 업무는 그 에이전트 자신의 일이다(contract.WorkRequest «맡긴 쪽 적기»). */
const itself = (agentKey: string): ActorRef => ({ system: "lively", externalId: `agent:${agentKey}`, kind: "automation", memberId: null, standing: "unknown", assurance: "none" });
/** 경로에 못 박지 않은 봇의 글 — 그 봇이 맡긴 일이다. 정책이 에이전트 자신의 일보다 좁게 연다. */
const theBot = (system: string, externalId: string): ActorRef => ({ system, externalId, kind: "automation", memberId: null, standing: "unknown", assurance: "none" });

/**
 * 업무를 깨우는 글(리마인더 봇의 «스크럼» · 사람의 «스크럼 다시»)을 그 에이전트의 업무로 시작한다 — 할 일은 에이전트 설정에 있고, 이 글은 덧붙이는 말이다.
 *  사람이 깨웠으면 그 사람이 맡긴 일이라 대화처럼 되묻고 허락을 청한다. 봇 글이면 앞에 사람이 없다: 묻지 않고, 받지 못했으면 그 글의 스레드에 남긴다.
 */
async function startTask(row: store.InboxRow, s: Post, agentKey: string, task: store.Task, inst: Installation, rt: RuntimePort, say: Say): Promise<Handled> {
  const person = s.sender.bot ? null : await inst.actor(s.sender.externalId);
  if (person && !admits(person, inst, row.inbound.outside)) {
    if (person.kind === "person" && !row.inbound.byRoute) await say(await notLinkedText(person, inst));
    await store.forgetUnstarted(row);
    return done(`filtered:받지 않는 사람(${person.standing})`);
  }
  //  신호에는 안내할 사람이 없다 — 시작하지 못한 까닭을 그 글의 스레드에 남긴다. 남기지 못해도 일은 끝난 것이다(다시 넘기면 같은 말이 또 나간다).
  const tell = async (toPerson: string, toThread: string): Promise<void> => {
    await store.forgetUnstarted(row);
    if (person) return say(toPerson);
    await inst.adapter.post({ channel: s.place.channel, thread: threadOf(s.place) }, { text: toThread }).catch((e) => { inst.problem(`업무를 시작하지 못한 것을 스레드에 남기지 못했습니다: ${String((e as Error)?.message ?? e).slice(0, 200)}`); });
  };
  const held = await routeHeld(row);
  if (held) {
    if (person && row.inbound.byRoute) await store.forgetUnstarted(row);
    else await tell(holdNotice(literal(await store.agentName(agentKey)), held), taskHeld(held.cause));
    return done(`filtered:${held.why}`);
  }
  const where = await whereOf(inst, s.place, person), who = person?.externalId ?? null;
  const context = s.place.root !== null && s.place.ts ? (await pastLines(inst, s.place)).slice(-CONTEXT_LINES_MAX) : [];
  if (!(await store.routeStillAssigned(row))) return done("filtered:호출 중단");
  const res = await rt.startWork({
    v: CONTRACT_VERSION, workspaceId: currentWorkspaceId(), eventId: row.eventKey, agentKey, routine: task.routine,
    requester: { actor: person ?? (task.own ? itself(agentKey) : theBot(inst.adapter.system, s.sender.externalId)), trigger: person ? "manual" : "event", createdBy: person ? null : task.maker ?? null, appId: null },
    text: s.text.trim().slice(0, TEXT_MAX), ...(context.length ? { context } : {}), ...(s.attachments.length ? { attachments: s.attachments } : {}),
    reply: { system: inst.adapter.system, installationId: row.install, conversationKey: row.key, audience: where.audience },
  });
  switch (res.status) {
    case "accepted": await bindRun(row, s, where, who, res.runId, res.conversationId); return done(`run:${res.runId}`, res.runId);
    case "duplicate": if (res.runId) await bindRun(row, s, where, who, res.runId, res.conversationId); return done("duplicate", res.runId);
    //  앞의 것이 아직 돈다. 신호도 조용히 넘기지 않는다 — 앞의 것이 멈춰 있으면 날마다 빠지는데 아무도 모르게 된다.
    case "busy": await tell(TASK_BUSY, TASK_SKIPPED); return done(`busy:${res.runId}`);
    case "refused":
      if (!(await store.routeStillAssigned(row))) return done("filtered:호출 중단");
      if (res.code === "policy_unavailable" && row.attempts < STARTING_TRIES) throw new NotYet(3_000);   // 배포 직후 잠깐이다
      inst.problem(`업무를 시작하지 못했습니다(에이전트 ${agentKey}${task.routine ? ` · 업무 ${task.routine}` : ""} · ${res.code}): ${res.message}`);
      await tell(refusalText(res.code, res.message), taskMissed(res.code));
      return done(`refused:${res.code}`);
    default: return done(res.status);
  }
}

async function took(row: store.InboxRow, s: Post, res: ReceiveResult, actor: ActorRef, where: Where, inst: Installation, say: Say): Promise<Handled> {
  const bind = (runId: string, conversationId: string | null): Promise<void> => bindRun(row, s, where, actor.externalId, runId, conversationId);
  switch (res.status) {
    case "accepted": await bind(res.runId, res.conversationId); return done(`run:${res.runId}`, res.runId);
    case "delivered":
      if (res.how === "next") { await bind(res.runId, res.conversationId); return done(`run:${res.runId}`, res.runId); }
      //  도는 일에 전해졌다 — 그 글에 받았다는 표시만 단다. «반영했다» 고 말하지 않는다(일을 하는 쪽이 정한다).
      if (s.place.ts) await inst.adapter.ack({ channel: s.place.channel, thread: s.place.root }, s.place.ts);
      return done(`followup:${res.runId}`, res.runId);
    //  답을 받기 전에 죽었다가 다시 처리하는 중이다 — 실행이 있으면 자리만 잇는다.
    case "duplicate": if (res.runId) await bind(res.runId, res.conversationId); return done("duplicate", res.runId);
    case "recorded": return done(`recorded:${res.runId}`, res.runId);
    case "stale": await say(PAST_ITEM); return done("stale");
    case "refused":
      if (res.code === "bad_input" || res.code === "wrong_workspace" || res.code === "off" || res.code === "policy_unavailable") inst.problem(`요청을 넘기지 못했습니다(${res.code}): ${res.message}`);
      await say(refusalText(res.code, res.message));
      if (res.code === "policy_denied" || res.code === "not_allowed") await offerConfirm(actor, inst, say);   // 이어지지 않아 자격이 모자란 것일 수 있다
      await store.forgetUnstarted(row);
      return done(`refused:${res.code}`);
  }
}

// ── 중단 ────────────────────────────────────────────────────────────────────────────────────
async function cancel(row: store.InboxRow, runId: string, inst: Installation, rt: RuntimePort, say: Say): Promise<Handled> {
  const s = row.inbound.signal, actor = await inst.actor(s.sender.externalId), where = await whereOf(inst, s.place, actor);
  const res = await rt.receive(request(row, actor, where.audience, "cancel", {}, { target: runId }));
  switch (res.status) {
    //  받았다는 답일 뿐이다 — «중단하고 있다» 까지만 보이고, 멈춘 것은 cancelled 사건이 온 뒤에 말한다.
    case "recorded":
      await store.markCancelling(runId);
      //  글로 멈췄으면 그 글에 받았다는 표시를 단다 — 1:1 에서는 다른 스레드의 일을 멈추는 말일 수 있어, 쓴 자리에서도 알아듣게.
      if (s.kind === "post" && s.place.ts) await inst.adapter.ack({ channel: s.place.channel, thread: s.place.root }, s.place.ts);
      return done(`cancel:${runId}`, runId);
    case "refused": await say(refusalText(res.code, res.message)); return done(`refused:${res.code}`, runId);
    case "stale": await say(RUN_ENDED); return done("stale", runId);
    default: return done(res.status, runId);
  }
}

// ── 선택 · 승인 ──────────────────────────────────────────────────────────────────────────────
async function press(row: store.InboxRow, s: Extract<Signal, { kind: "press" }>, inst: Installation, rt: RuntimePort, say: Say, now: number): Promise<Handled> {
  if (s.act === "stop") {
    const run = await store.runByStopToken(row.install, s.token);
    if (run) return cancel(row, run.runId, inst, rt, say);
    await say(PAST_ITEM);
    return done("stale");
  }
  const p = await store.promptByToken(row.install, s.token);
  if (p?.state === "new") throw new NotYet(1_000);
  //  다른 글에 옮겨 붙은 단추는 받지 않는다 — 우리가 올린 바로 그 글이어야 한다.
  if (!p || !p.posts.some((x) => x.channel === s.place.channel && x.ref === s.place.ts)) { await say(PAST_ITEM); return done("stale"); }
  const a = answerOf({ ...p, threadTs: p.thread }, s.selected);
  if (!a) { await say(PICK_FIRST); return done("nothing_picked"); }
  return answer(row, p, a, inst, rt, say, now);
}

async function answer(row: store.InboxRow, p: store.PromptRow, a: Extract<Decision, { do: "choice" | "approval" }>, inst: Installation, rt: RuntimePort, say: Say, now: number): Promise<Handled> {
  const s = row.inbound.signal;
  const picked = (a.do === "approval" ? [p.options.find((o) => o.id === a.choice)?.label ?? a.choice] : [...a.optionIds.map((id) => p.options.find((o) => o.id === id)?.label ?? id), ...(a.text ? [a.text] : [])]).join(", ");
  //  같은 단추를 두 번 누른 것이면 말하지 않는다 — 카드에 그 답이 이미 적혀 있다.
  if (p.state === "answered") { if (p.answer !== picked) await say(ALREADY_ANSWERED); return done("already_answered"); }
  if (p.state === "closed" || (p.expiresAt !== null && p.expiresAt <= now)) { await say(PAST_ITEM); return done("stale"); }
  if (!p.answerers.includes(s.sender.externalId)) { await say(NOT_YOURS); return done("refused:not_allowed"); }
  if (!(await store.takePrompt(p.id))) throw new NotYet(1_000);   // 다른 답을 넘기는 중이다 — 그 결과를 보고 다시 가른다
  let res: ReceiveResult;
  try {
    const actor = await inst.actor(s.sender.externalId), where = await whereOf(inst, s.place, actor);
    res = await rt.receive(a.do === "approval"
      ? request(row, actor, where.audience, "approval", { waitId: p.waitId, approvalId: p.approvalId ?? "", choice: a.choice }, { target: p.runId })
      : request(row, actor, where.audience, "choice", { waitId: p.waitId, optionIds: a.optionIds, ...(a.text ? { text: a.text.slice(0, TEXT_MAX) } : {}) }, { target: p.runId }));
    if (res.status === "refused") {
      //  이 사람이 답할 수 없었을 뿐이다 — 물음은 열어 둔다.
      await store.reopenPrompt(p.id);
      await say(refusalText(res.code, res.message));
      if (a.do === "approval") await offerConfirm(actor, inst, say);   // 승인은 본인 확인이 된 사람만 할 수 있다
      return done(`refused:${res.code}`);
    }
    if (res.status === "stale") { await store.closePrompt(p, null); await say(PAST_ITEM); return done("stale", p.runId); }
    await store.closePrompt(p, { text: picked, by: actor.displayName ?? null });
    return done(`${a.do}:${p.runId}`, p.runId);
  } catch (e) { await store.reopenPrompt(p.id).catch(() => undefined); throw e; }
}

/** 여러 번 해도 되지 않은 일 — 부른 사람에게 한 번 알린다. */
export async function giveUp(row: store.InboxRow, inst: Installation): Promise<void> {
  const s = row.inbound.signal;
  //  봇에게는 말할 수 없다 — 신호로 시작하려던 일이면 그 글의 스레드에 남긴다.
  if (s.sender.bot) { await inst.adapter.post({ channel: s.place.channel, thread: threadOf(s.place) }, { text: taskMissed("unknown") }).catch(() => undefined); return; }
  await inst.adapter.whisper(quietPlace(s.place), s.sender.externalId, SORRY).catch(() => undefined);
}
