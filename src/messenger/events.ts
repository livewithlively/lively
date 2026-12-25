// 실행 코어의 사건을 받는다(#6668) — 사건은 표의 모습만 바꾼다. 메신저를 부르지 않으므로 메신저가 느려도 실행 코어를 붙잡지 않는다(보이는 일은 display.ts).
//  던지면 실행 코어가 다시 보낸다(적지 못한 것과 다리가 꺼져 있는 동안의 것만 던진다 — 다시 보내도 같을 일은 기록만 남기고 받은 것으로 둔다).
//  같은 사건이 두 번 와도, 끝난 뒤에 늦게 와도 모습은 한 번만 바뀐다(contract.applyEvent).
import { applyEvent, type ActorRef, type ApprovalChoice, type Audience, type DeliveryTarget, type OutboundEvent } from "../agent-runtime/contract.js";
import { currentWorkspaceId } from "../agent-runtime/ports.js";
import { withTx } from "../db/client.js";
import { logger } from "../log.js";
import { installationExists, openInstallation, type Installation } from "./installation.js";
import { parseConversationKey, placeKeyOf } from "./keys.js";
import { waitingText } from "./link.js";
import { runtimePort } from "./runtime.js";
import * as store from "./store.js";
import { APPROVAL_LABEL, CANCELLED, EMPTY_ANSWER, failureText, literal, mayBeWaiting, PRIVATE_UNSENT, REASON_STAYS, resourceText, SENT_PRIVATELY, STOPPED_BY_SYSTEM } from "./texts.js";
import { ANSWER_END, answerEnds, noMarks, type Finale } from "./view.js";

type EventOf<K extends OutboundEvent["kind"]> = Extract<OutboundEvent, { kind: K }>;

/** (순수) 답을 이 자리에 그대로 보여도 되나 — 답을 볼 수 있는 범위가 자리보다 좁으면 안 된다. */
export function fitsPlace(place: { scope: Audience["scope"]; placeKey: string; memberId: string | null; hasExternal: boolean }, visibleTo: Audience): boolean {
  if (place.scope === "person") return visibleTo.scope !== "person" || visibleTo.placeKey === place.placeKey || (!!place.memberId && visibleTo.memberId === place.memberId);
  if (visibleTo.scope === "person" || visibleTo.placeKey !== place.placeKey) return false;
  return visibleTo.hasExternal || !place.hasExternal;
}

/** 답을 볼 사람들을 이 메신저의 식별자로 — 다른 이름으로 온 사람은 구성원으로 찾는다. 못 찾은 사람은 뺀다. */
async function externalIds(inst: Installation, who: ActorRef[]): Promise<string[]> {
  const out = await Promise.all(who.map((a) => (a.system === inst.adapter.system ? a.externalId : a.memberId ? inst.externalOf(a.memberId) : null)));
  return [...new Set(out.filter((x): x is string => !!x))];
}

/** 이 실행의 자리에 그대로 보여도 되나, 아니면 누구에게만 보내나. to 가 null 이면 보낼 사람을 찾지 못했다. */
async function reachOf(inst: Installation, r: store.RunRow, v: Audience): Promise<{ here: true } | { here: false; to: string | null }> {
  const requester = r.requester ? await inst.actor(r.requester).catch(() => null) : null;
  const place = { scope: r.scope, placeKey: placeKeyOf(inst.adapter.system, r.scope, r.channel), memberId: r.scope === "person" ? requester?.memberId ?? null : null, hasExternal: r.outside };
  if (fitsPlace(place, v)) return { here: true };
  //  볼 수 있는 그 사람에게만. 맡긴 사람이 바로 그 사람이면 그대로, 아니면 확인된 신원으로 찾는다. 못 찾으면 어디에도 올리지 않는다.
  if (v.scope !== "person" || !v.memberId) return { here: false, to: null };
  return { here: false, to: requester?.memberId === v.memberId ? r.requester : await inst.externalOf(v.memberId) };
}

/**
 * 승인을 이 자리에서 물어도 되나 — 아니면 승인할 분마다 1:1 로 따로 묻는다.
 *  1:1 은 부탁한 사람만 보는 자리다: 본인이 답할 일이면 그 스레드에서 묻고(다른 관리자까지 부르지 않는다), 남이 답할 일이면 그 분께 보내야 한다.
 *  여럿이 보는 자리에서는 본인에게만 물을 일(alone)과, 승인할 분이 거기 없어 보지 못할 일을 따로 묻는다.
 */
async function askHere(inst: Installation, r: store.RunRow, answerers: string[], alone: boolean): Promise<boolean> {
  const mine = r.requester !== null && answerers.includes(r.requester);
  if (r.scope === "person") return mine || !answerers.length;
  return !alone && (mine || !answerers.length || await inst.adapter.anyoneIn(r.channel, answerers));
}

/** 끝난 실행에 보일 것. */
async function finaleOf(inst: Installation, r: store.RunRow, e: OutboundEvent): Promise<Finale | null> {
  if (e.kind === "cancelled") return { kind: "notice", text: e.payload.by === "system" ? STOPPED_BY_SYSTEM : CANCELLED, keep: true };
  if (e.kind === "failed") {
    const rt = mayBeWaiting(e.payload.code) ? runtimePort() : null, waiting = rt && !r.outside ? await waitingText(inst, rt) : null;
    if (waiting) return { kind: "notice", text: waiting, keep: true };
  }
  if (e.kind === "failed") return { kind: "notice", text: failureText(e.payload.code, e.payload.message, e.payload.retryable, r.scope === "person"), keep: true };
  if (e.kind !== "completed") return null;
  const files = e.payload.files.map((f) => f.name).filter(Boolean);
  //  도는 중에 말을 보태 답이 여럿이면 답마다 글을 따로 올린다.
  const answers = ((e.payload as { answers?: string[] }).answers ?? []).map(noMarks).filter((x) => x.trim());
  const text = [answers.length > 1 ? answers.join(ANSWER_END) : e.payload.text.trim() ? noMarks(e.payload.text) : EMPTY_ANSWER, files.length ? `파일: ${files.join(", ")} (라이블리에서 볼 수 있어요)` : ""].filter(Boolean).join("\n\n");
  const reach = await reachOf(inst, r, e.payload.visibleTo);
  if (reach.here) return { kind: "answer", text };
  //  보낼 사람을 못 찾았어도 «좁은 답» 이다 — 먼저 보인 부분 답변이 있으면 걷는다. 글은 적지 않는다.
  return reach.to ? { kind: "private", to: reach.to, text, notice: SENT_PRIVATELY } : { kind: "private", to: null, text: "", notice: PRIVATE_UNSENT };
}

/** 모르는 실행의 첫 사건 — 그 실행을 낳은 글의 자리를 찾는다. 글이 아니라 다른 계기로 생긴 실행이면 대화의 자리에 보인다. */
async function placeOfRun(inst: Installation, t: DeliveryTarget, e: OutboundEvent): Promise<store.NewRun> {
  const c = { install: t.installationId, key: t.conversationKey };
  const conv = parseConversationKey(t.conversationKey)!;
  const accepted = e.kind === "accepted" ? (e as EventOf<"accepted">).payload : null;
  const src = accepted?.sourceEventId ? await store.placeOfEvent(c, accepted.sourceEventId.replace(/:new$/, "")) : null;
  const known = conv.scope === "dm" ? { scope: "person" as const, external: false } : await inst.adapter.placeOf(conv.channel);
  return {
    ...c, runId: e.runId, channel: conv.channel, thread: conv.root ?? src?.root ?? src?.ts ?? null, sourceTs: src?.ts ?? null, scope: known.scope, outside: known.external,
    //  에이전트 자신의 일(봇 글 신호 · 정기 업무)에는 맡긴 사람이 없다 — 그 글을 쓴 봇을 사람으로 적지 않는다.
    requester: accepted && accepted.requester.kind !== "person" ? null : src?.sender ?? (accepted && accepted.requester.system === inst.adapter.system ? accepted.requester.externalId : null), title: null,
  };
}

/** 받지 않는 사건 — 어느 쪽 연결이 어긋났는지 찾을 수 있게 남긴다. 사건의 글은 적지 않는다. */
const drop = (e: OutboundEvent, why: string): null => { logger.error({ run: e.runId, kind: e.kind, seq: e.seq, why }, "[messenger] 받지 않는 사건"); return null; };

/** 본인 확인 카드의 칸(#6666) — 단추 글자 · 제목 아래 한 줄 · 단추로만 받는가. 없으면 보통 승인 카드다. */
interface ConfirmCard { labels?: Partial<Record<ApprovalChoice, string>>; detail?: string; confirm?: boolean }

/** 사건 하나를 모습에 더한다. 바뀌었으면 그 실행 번호를, 바뀐 것이 없으면 null 을 돌려준다. */
export async function takeEvent(t: DeliveryTarget, e: OutboundEvent): Promise<string | null> {
  if (t.workspaceId !== currentWorkspaceId() || e.workspaceId !== t.workspaceId) return drop(e, "다른 워크스페이스의 사건");
  if (!parseConversationKey(t.conversationKey)) return drop(e, "모르는 대화 자리");
  const inst = await openInstallation(t.installationId);
  if (!inst) {
    //  꺼져 있을 뿐이면 던진다 — 실행 코어가 다시 보내고, 다시 켜면 이어서 보인다. 지운 설치면 보일 자리가 없어 받은 것으로 둔다.
    if (await installationExists(t.installationId)) throw new Error("다리가 꺼져 있어 사건을 적지 못했습니다");
    return null;
  }
  if (!(await store.getRun(e.runId))) await store.ensureRun(await placeOfRun(inst, t, e));
  const before = await store.getRun(e.runId);
  if (!before || before.install !== t.installationId || before.key !== t.conversationKey) return drop(e, "다른 대화의 실행");
  const finale = await finaleOf(inst, before, e);
  let answerers = e.kind === "choice_required" ? await externalIds(inst, e.payload.answerers) : e.kind === "approval_required" ? await externalIds(inst, e.payload.approvers) : [];
  //  개인 자료를 읽은 실행의 물음에는 그 내용이 실릴 수 있다 — 볼 수 있는 그 사람에게만 묻는다.
  const ask = e.kind === "choice_required" ? await reachOf(inst, before, e.payload.visibleTo) : { here: true as const };
  if (!ask.here) answerers = answerers.filter((x) => x === ask.to);
  //  이미 받은 사건이 다시 왔으면 누가 있는지 또 찾지 않는다(아래에서 버린다).
  const here = e.kind !== "approval_required" || !applyEvent(before.view, e).applied || await askHere(inst, before, answerers, e.payload.delivery === "private");
  const mine = before.requester !== null && answerers.includes(before.requester);
  if (!here && mine) answerers = [before.requester!];   // 따로 물을 때 부탁한 본인이 답할 수 있으면 본인에게만
  //  그 대화를 보지 못하는 분께 묻는다 — 까닭 · 대상에 대화의 내용이 실려 나가지 않게 한다. 공개 채널은 누구나 볼 수 있어 그대로 싣는다.
  const stranger = !here && !mine && before.scope !== "channel";
  return withTx(async (db) => {
    const r = await store.lockRun(db, e.runId);
    if (!r) return null;
    const a = applyEvent(r.view, e);
    if (!a.applied) return null;
    if (e.kind === "choice_required") {
      await store.addPrompt(db, r, {
        kind: "choice", waitId: e.payload.waitId, approvalId: null, body: { text: e.payload.question }, options: e.payload.options, multiple: e.payload.multiple, allowText: e.payload.allowText,
        answerers, private: !ask.here, expiresAt: e.payload.answerBy,
      });
    } else if (e.kind === "approval_required") {
      const p: typeof e.payload & ConfirmCard = e.payload;
      await store.addPrompt(db, r, {
        kind: "approval", waitId: p.waitId, approvalId: p.approvalId,
        body: { text: [`**${literal(p.title)}**`, p.detail?.trim() ? literal(p.detail) : ""].filter(Boolean).join("\n\n"), ...(p.confirm ? { confirm: true as const } : {}), fields: (stranger ? [{ name: "까닭", value: REASON_STAYS }] : [{ name: "까닭", value: p.reason }, { name: "대상", value: resourceText(p.resource) }, { name: "결과를 보는 사람", value: p.audienceText }]).filter((f) => f.value.trim()) },
        options: p.choices.map((c) => ({ id: c, label: p.labels?.[c]?.trim() || APPROVAL_LABEL[c] })), multiple: false, allowText: false, answerers, private: !here, expiresAt: p.answerBy,
      });
    } else if (r.view.waiting && !a.view.waiting) await store.closePrompts(db, r.runId);
    const was = r.view.ends ?? [], ends = e.kind === "text_delta" ? answerEnds(r.view.text, was, e.payload) : was;
    await store.saveView(db, r, ends.length ? { ...a.view, ends } : a.view, { finale, ...(e.kind === "accepted" ? { ahead: e.payload.ahead } : {}) });
    return r.runId;
  });
}
