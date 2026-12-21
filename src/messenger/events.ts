// 실행 코어의 사건을 받는다(#6668) — 사건은 표의 모습만 바꾼다. 메신저를 부르지 않으므로 메신저가 느려도 실행 코어를 붙잡지 않는다(보이는 일은 display.ts).
//  던지면 실행 코어가 다시 보낸다(적지 못한 것과 다리가 꺼져 있는 동안의 것만 던진다 — 다시 보내도 같을 일은 기록만 남기고 받은 것으로 둔다).
//  같은 사건이 두 번 와도, 끝난 뒤에 늦게 와도 모습은 한 번만 바뀐다(contract.applyEvent).
import { applyEvent, type ActorRef, type Audience, type DeliveryTarget, type OutboundEvent } from "../agent-runtime/contract.js";
import { currentWorkspaceId } from "../agent-runtime/ports.js";
import { withTx } from "../db/client.js";
import { logger } from "../log.js";
import { installationExists, openInstallation, type Installation } from "./installation.js";
import { parseConversationKey, placeKeyOf } from "./keys.js";
import * as store from "./store.js";
import { APPROVAL_LABEL, CANCELLED, EMPTY_ANSWER, failureText, PRIVATE_UNSENT, resourceText, SENT_PRIVATELY, STOPPED_BY_SYSTEM } from "./texts.js";
import { ANSWER_END, type Finale } from "./view.js";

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

/** 끝난 실행에 보일 것. */
/** 답 사이의 표시로 쓰는 글자가 답 안에 있으면 빈칸으로 — 글자 수는 그대로다(부분 답변의 자리가 어긋나지 않게). */
const plain = (s: string): string => s.replaceAll(ANSWER_END, " ");
/** 부분 답변이 다음 답으로 넘어간 자리들 — 새 답의 첫 조각은 빈 줄로 시작한다. 첫 조각을 놓쳤으면 자리를 모르므로 두고, 끝에 전문으로 맞춘다. */
export function endsOf(r: store.RunRow, e: OutboundEvent): number[] | undefined {
  if (e.kind !== "text_delta") return r.view.ends;
  const p = e.payload as { offset: number; text: string; part?: number }, ends = r.view.ends ?? [];
  return p.part && p.part > ends.length && p.offset === r.view.text.length && p.text.startsWith("\n\n") ? [...ends, p.offset] : r.view.ends;
}
async function finaleOf(inst: Installation, r: store.RunRow, e: OutboundEvent): Promise<Finale | null> {
  if (e.kind === "cancelled") return { kind: "notice", text: e.payload.by === "system" ? STOPPED_BY_SYSTEM : CANCELLED, keep: true };
  if (e.kind === "failed") return { kind: "notice", text: failureText(e.payload.code, e.payload.message, e.payload.retryable, r.scope === "person"), keep: true };
  if (e.kind !== "completed") return null;
  const files = e.payload.files.map((f) => f.name).filter(Boolean);
  //  도는 중에 말을 보태 답이 여럿이면 답마다 글을 따로 올린다.
  const answers = ((e.payload as { answers?: string[] }).answers ?? []).map(plain).filter((x) => x.trim());
  const text = [answers.length > 1 ? answers.join(ANSWER_END) : e.payload.text.trim() ? plain(e.payload.text) : EMPTY_ANSWER, files.length ? `파일: ${files.join(", ")} (라이블리에서 볼 수 있어요)` : ""].filter(Boolean).join("\n\n");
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
    requester: src?.sender ?? (accepted && accepted.requester.system === inst.adapter.system ? accepted.requester.externalId : null), title: null,
  };
}

/** 받지 않는 사건 — 어느 쪽 연결이 어긋났는지 찾을 수 있게 남긴다. 사건의 글은 적지 않는다. */
const drop = (e: OutboundEvent, why: string): null => { logger.error({ run: e.runId, kind: e.kind, seq: e.seq, why }, "[messenger] 받지 않는 사건"); return null; };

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
      const p = e.payload;
      await store.addPrompt(db, r, {
        kind: "approval", waitId: p.waitId, approvalId: p.approvalId,
        body: { text: `**${p.title}**`, fields: [{ name: "까닭", value: p.reason }, { name: "대상", value: resourceText(p.resource) }, { name: "결과를 보는 사람", value: p.audienceText }].filter((f) => f.value.trim()) },
        options: p.choices.map((c) => ({ id: c, label: APPROVAL_LABEL[c] })), multiple: false, allowText: false, answerers, private: p.delivery === "private", expiresAt: p.answerBy,
      });
    } else if (r.view.waiting && !a.view.waiting) await store.closePrompts(db, r.runId);
    const ends = endsOf(r, e);
    await store.saveView(db, r, ends ? { ...a.view, ends } : a.view, { finale, ...(e.kind === "accepted" ? { ahead: e.payload.ahead } : {}) });
    return r.runId;
  });
}
