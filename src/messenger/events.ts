// 실행 코어의 사건을 받는다(#6668) — 사건은 표의 모습만 바꾼다. 메신저를 부르지 않으므로 메신저가 느려도 실행 코어를 붙잡지 않는다(보이는 일은 display.ts).
//  던지면 실행 코어가 다시 보낸다. 같은 사건이 두 번 와도, 끝난 뒤에 늦게 와도 모습은 한 번만 바뀐다(contract.applyEvent).
import { applyEvent, type ActorRef, type Audience, type DeliveryTarget, type OutboundEvent } from "../agent-runtime/contract.js";
import { currentWorkspaceId } from "../agent-runtime/ports.js";
import { withTx } from "../db/client.js";
import { openInstallation, type Installation } from "./installation.js";
import { parseConversationKey, placeKeyOf } from "./keys.js";
import * as store from "./store.js";
import { APPROVAL_LABEL, CANCELLED, EMPTY_ANSWER, failureText, PRIVATE_UNSENT, SENT_PRIVATELY } from "./texts.js";
import type { Finale } from "./view.js";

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

/** 끝난 실행에 보일 것. */
async function finaleOf(inst: Installation, r: store.RunRow, e: OutboundEvent): Promise<Finale | null> {
  if (e.kind === "cancelled") return { kind: "notice", text: e.payload.by === "system" && e.payload.message.trim() ? e.payload.message : CANCELLED, keep: true };
  if (e.kind === "failed") return { kind: "notice", text: failureText(e.payload.code, e.payload.message, e.payload.retryable), keep: true };
  if (e.kind !== "completed") return null;
  const files = e.payload.files.map((f) => f.name).filter(Boolean);
  const text = [e.payload.text.trim() ? e.payload.text : EMPTY_ANSWER, files.length ? `파일: ${files.join(", ")} (라이블리에서 볼 수 있어요)` : ""].filter(Boolean).join("\n\n");
  const v = e.payload.visibleTo;
  const requester = r.requester ? await inst.actor(r.requester).catch(() => null) : null;
  const place = { scope: r.scope, placeKey: placeKeyOf(inst.adapter.system, r.scope, r.channel), memberId: r.scope === "person" ? requester?.memberId ?? null : null, hasExternal: r.outside };
  if (fitsPlace(place, v)) return { kind: "answer", text };
  //  좁은 답 — 볼 수 있는 그 사람에게만. 맡긴 사람이 바로 그 사람이면 그대로, 아니면 확인된 신원으로 찾는다. 못 찾으면 어디에도 올리지 않는다.
  const to = v.scope !== "person" || !v.memberId ? null : requester?.memberId === v.memberId ? r.requester : await inst.externalOf(v.memberId);
  return to ? { kind: "private", to, text, notice: SENT_PRIVATELY } : { kind: "notice", text: PRIVATE_UNSENT, keep: false };
}

/** 모르는 실행의 첫 사건 — 그 실행을 낳은 글의 자리를 찾는다. 글이 아니라 다른 계기로 생긴 실행이면 대화의 자리에 보인다. */
async function placeOfRun(inst: Installation, t: DeliveryTarget, e: OutboundEvent): Promise<store.NewRun> {
  const c = { install: t.installationId, key: t.conversationKey };
  const conv = parseConversationKey(t.conversationKey);
  if (!conv) throw new Error("대화 자리의 꼴이 아닙니다");
  const accepted = e.kind === "accepted" ? (e as EventOf<"accepted">).payload : null;
  const src = accepted?.sourceEventId ? await store.placeOfEvent(c, accepted.sourceEventId.replace(/:new$/, "")) : null;
  const known = conv.scope === "dm" ? { scope: "person" as const, external: false } : await inst.adapter.placeOf(conv.channel);
  return {
    ...c, runId: e.runId, channel: conv.channel, thread: conv.root ?? src?.root ?? src?.ts ?? null, sourceTs: src?.ts ?? null, scope: known.scope, outside: known.external,
    requester: src?.sender ?? (accepted && accepted.requester.system === inst.adapter.system ? accepted.requester.externalId : null), title: null,
  };
}

/** 사건 하나를 모습에 더한다. 바뀌었으면 그 실행 번호를, 바뀐 것이 없으면 null 을 돌려준다. */
export async function takeEvent(t: DeliveryTarget, e: OutboundEvent): Promise<string | null> {
  if (t.workspaceId !== currentWorkspaceId() || e.workspaceId !== t.workspaceId) throw new Error("다른 워크스페이스의 사건입니다");
  const inst = await openInstallation(t.installationId);
  if (!inst) return null;   // 지웠거나 꺼진 설치 — 보일 자리가 없다. 다시 보내지 않게 받은 것으로 둔다
  if (!(await store.getRun(e.runId))) await store.ensureRun(await placeOfRun(inst, t, e));
  const before = await store.getRun(e.runId);
  if (!before || before.install !== t.installationId || before.key !== t.conversationKey) throw new Error("다른 대화의 실행입니다");
  const [finale, answerers] = await Promise.all([
    finaleOf(inst, before, e),
    e.kind === "choice_required" ? externalIds(inst, e.payload.answerers) : e.kind === "approval_required" ? externalIds(inst, e.payload.approvers) : [],
  ]);
  return withTx(async (db) => {
    const r = await store.lockRun(db, e.runId);
    if (!r) return null;
    const a = applyEvent(r.view, e);
    if (!a.applied) return null;
    if (e.kind === "choice_required") {
      await store.addPrompt(db, r, {
        kind: "choice", waitId: e.payload.waitId, approvalId: null, body: { text: e.payload.question }, options: e.payload.options, multiple: e.payload.multiple, allowText: e.payload.allowText,
        answerers, private: false, expiresAt: e.payload.answerBy,
      });
    } else if (e.kind === "approval_required") {
      const p = e.payload;
      await store.addPrompt(db, r, {
        kind: "approval", waitId: p.waitId, approvalId: p.approvalId,
        body: { text: `**${p.title}**`, fields: [{ name: "까닭", value: p.reason }, { name: "대상", value: p.resource }, { name: "결과를 보는 사람", value: p.audienceText }].filter((f) => f.value.trim()) },
        options: p.choices.map((c) => ({ id: c, label: APPROVAL_LABEL[c] })), multiple: false, allowText: false, answerers, private: p.delivery === "private", expiresAt: p.answerBy,
      });
    } else if (r.view.waiting && !a.view.waiting) await store.closePrompts(db, r.runId);
    await store.saveView(db, r, a.view, { finale, ...(e.kind === "accepted" ? { ahead: e.payload.ahead } : {}) });
    return r.runId;
  });
}
