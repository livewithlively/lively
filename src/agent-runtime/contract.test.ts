// 대화 · 실행 규약의 순수 판정(#6647) — 입력 검사 · 도는 방식 · 맥락 넘기기 · 사건 적용. 저장 · 실행기는 pg-test 가 본다.
//  이게 틀리면: 모호한 신원이 개인 권한으로 돌거나, DM 의 맥락이 채널로 새거나, 중단한 뒤 온 늦은 답이 화면에 뜬다.
//
//  사양 엣지 표
//   I1 받는다 — 다섯 종류의 바른 입력 · 가입 전 사람
//   I2 거른다 — 판 다름 · 빈 열쇠 · 긴 열쇠(경계) · 제어 문자 · 모르는 종류 · 빈 글 · 긴 글(경계) · 고른 것 없음 · 승인 선택 모름 · 인용 줄 수(경계)
//   I3 거른다 — standing · assurance · memberId 가 어긋난 신원
//   I4 거른다 — 한 사람 자리가 아닌데 audience.memberId 를 채움 · hasExternal 을 안 채움
//   I5 받는다 — 글 없이 파일만 · 버튼 없이 글로만 답한 선택
//   M1 personal — 증명된 본인이 혼자 보는 DM 뿐
//   M2 shared — 채널 · 이메일만 맞음 · 남의 DM · 바깥 사람이 볼 수 있는 자리 · 가입 전 · 봇
//   M3 autonomous — 정기 · 이벤트 계기(그 사람의 DM 이라도)
//   C1 맥락 — 같은 자리만 넘긴다. DM → 채널 · 채널 → DM · 다른 채널 · 다른 사람의 DM 은 아니다
//   C2 맥락 — 바깥 사람이 새로 들어온 자리로는 넘기지 않는다. 그 반대는 된다
//   W1 맡긴 일 — 받는다: 네 계기 · 답할 대화가 있는 일 · 부르는 쪽이 답을 전하는 일(how 1,000자까지)
//   W2 맡긴 일 — 거른다: 판 · 모르는 계기(message) · 봇이 깨움 · 앱 id 가 계기와 어긋남 · 긴 글 · 앞 글 줄 수 · 대화와 전하기를 함께 · 전할 곳 없음 · 긴 how · 볼 사람이 어긋남
//   E1 사건 — 같은 번호 · 뒤바뀐 번호는 한 번만 · 건너뛴 번호는 적용
//   E2 사건 — 끝난 뒤의 부분 답 · 두 번째 끝은 버린다(먼저 온 끝이 남는다)
//   E3 사건 — 부분 답이 빠지면 gap 을 세우고, completed 의 전체 글로 메운다
//   E4 사건 — 선택 · 승인 대기는 이어 가면 풀린다 · cancelling 은 끝이 아니다
//   E5 사건 — 다른 실행의 것은 적용하지 않는다
import assert from "node:assert/strict";
import {
  applyEvent, emptyRunView, inboundError, workError, isTerminalKind, mayCarryContext, runModeOf, sameAudience, CONTEXT_LINES_MAX, CONTRACT_VERSION, KEY_MAX, TEXT_MAX,
  type ActorRef, type Audience, type ContextLine, type OutboundEvent, type OutboundPayloads, type OutboundKind, type Requester, type RunView,
} from "./contract.js";
import { D1, KEY_D1, T1, U1, U1_MATCHED, U2, U3_COLLEAGUE, U4_EXTERNAL, W1, inbound } from "./examples.js";

let pass = 0;
const t = (name: string, fn: () => void): void => {
  try { fn(); } catch (e) { console.log(`not ok  ${name}`); throw e; }
  pass++;
  console.log(`ok  ${name}`);
};

t("I1 다섯 종류의 바른 입력은 받는다", () => {
  assert.equal(inboundError(inbound("message", { text: "이번 주 회의 정리해줘" }, { eventId: "E1" })), null);
  assert.equal(inboundError(inbound("followup", { text: "표로 부탁해" }, { eventId: "E2", targetRunId: "r1" })), null);
  assert.equal(inboundError(inbound("choice", { waitId: "w1", optionIds: ["a"] }, { eventId: "E3" })), null);
  assert.equal(inboundError(inbound("approval", { waitId: "w1", approvalId: "p1", choice: "once" }, { eventId: "E4" })), null);
  assert.equal(inboundError(inbound("cancel", {}, { eventId: "E5" })), null);
  assert.equal(inboundError(inbound("message", { text: "안녕" }, { eventId: "E6", actorRef: U3_COLLEAGUE })), null);
  assert.equal(inboundError(inbound("message", { text: "안녕" }, { eventId: "E7", actorRef: U1_MATCHED })), null);
});

t("I2 꼴이 틀린 입력은 까닭과 함께 거른다", () => {
  const ok = inbound("message", { text: "일" }, { eventId: "E1" });
  assert.match(inboundError(null) ?? "", /객체/);
  assert.match(inboundError({ ...ok, v: CONTRACT_VERSION + 1 }) ?? "", /판이 다릅니다/);
  for (const k of ["workspaceId", "installationId", "conversationKey", "eventId"]) assert.match(inboundError({ ...ok, [k]: " " }) ?? "", new RegExp(k), k);
  assert.match(inboundError({ ...ok, conversationKey: "k".repeat(KEY_MAX + 1) }) ?? "", /너무 깁니다/);
  assert.equal(inboundError({ ...ok, conversationKey: "k".repeat(KEY_MAX) }), null);
  assert.match(inboundError({ ...ok, eventId: "a\nb" }) ?? "", /쓸 수 없는 문자/);
  assert.match(inboundError({ ...ok, kind: "edit" }) ?? "", /kind/);
  assert.match(inboundError(inbound("message", { text: "  " }, { eventId: "E1" })) ?? "", /비었습니다/);
  assert.equal(inboundError(inbound("message", { text: "가".repeat(TEXT_MAX) }, { eventId: "E1" })), null);
  assert.match(inboundError(inbound("message", { text: "가".repeat(TEXT_MAX + 1) }, { eventId: "E1" })) ?? "", /너무 깁니다/);
  const line: ContextLine = { who: "유하나", standing: "member", text: "앞 글" };
  assert.equal(inboundError(inbound("message", { text: "일", context: Array(CONTEXT_LINES_MAX).fill(line) }, { eventId: "E1" })), null);
  assert.match(inboundError(inbound("message", { text: "일", context: Array(CONTEXT_LINES_MAX + 1).fill(line) }, { eventId: "E1" })) ?? "", /줄까지/);
  assert.match(inboundError(inbound("choice", { waitId: "w1", optionIds: [] }, { eventId: "E1" })) ?? "", /고른 것/);
  assert.match(inboundError(inbound("choice", { waitId: "", optionIds: ["a"] }, { eventId: "E1" })) ?? "", /waitId/);
  assert.match(inboundError(inbound("approval", { waitId: "w1", approvalId: "p1", choice: "forever" as never }, { eventId: "E1" })) ?? "", /choice/);
});

t("I3 앞뒤가 안 맞는 신원은 거른다", () => {
  const bad = (a: ActorRef): string => inboundError(inbound("message", { text: "일" }, { eventId: "E1", actorRef: a })) ?? "";
  assert.match(bad({ ...U1, memberId: null }), /맞지 않습니다/, "구성원이라면서 id 없음");
  assert.match(bad({ ...U4_EXTERNAL, memberId: "u1" }), /맞지 않습니다/, "바깥 사람인데 id 있음");
  assert.match(bad({ ...U1, assurance: "none" }), /맞지 않습니다/, "잇지 못했다면서 id 있음");
  assert.match(bad({ ...U3_COLLEAGUE, assurance: "proven" }), /맞지 않습니다/, "증명됐다면서 id 없음");
  assert.match(bad({ ...U1, standing: "vip" as never }), /standing/);
  assert.match(bad({ ...U1, assurance: undefined as never }), /assurance/);
  assert.match(bad({ ...U1, externalId: "" }), /externalId/);
});

t("I4 범위가 모호한 자리는 거른다", () => {
  const bad = (a: Audience): string => inboundError(inbound("message", { text: "일" }, { eventId: "E1", audience: a })) ?? "";
  assert.match(bad({ ...T1, memberId: "u1" }), /한 사람만/);
  assert.match(bad({ ...T1, hasExternal: undefined as never }), /hasExternal/);
  assert.match(bad({ ...T1, scope: "world" as never }), /scope/);
  assert.match(bad({ ...T1, placeKey: "" }), /placeKey/);
});

t("I5 글 없이 파일만 · 버튼 없이 글로만 답한 선택도 받는다", () => {
  assert.equal(inboundError(inbound("message", { text: "", attachments: [{ id: "F1", name: "보고서.pdf" }] }, { eventId: "E1" })), null);
  assert.equal(inboundError(inbound("choice", { waitId: "w1", optionIds: [], text: "둘 다 아니에요" }, { eventId: "E1" })), null);
});

const req = (actor: ActorRef, trigger: Requester["trigger"] = "message"): Requester => ({ actor, trigger, createdBy: null, appId: null });

t("M1 증명된 본인이 혼자 보는 DM 만 개인으로 돈다", () => assert.equal(runModeOf(req(U1), D1), "personal"));

t("M2 그 밖의 자리는 에이전트 신원으로 돈다", () => {
  assert.equal(runModeOf(req(U1), T1), "shared", "채널");
  assert.equal(runModeOf(req(U1_MATCHED), D1), "shared", "이메일만 맞은 사람");
  assert.equal(runModeOf(req(U2), D1), "shared", "남의 DM");
  assert.equal(runModeOf(req(U1), { ...D1, hasExternal: true }), "shared", "바깥 사람이 볼 수 있는 자리");
  assert.equal(runModeOf(req(U3_COLLEAGUE), { ...D1, memberId: null }), "shared", "가입 전");
  assert.equal(runModeOf(req({ ...U1, kind: "bot" }), D1), "shared", "봇");
});

t("M3 정기 · 이벤트 계기는 자율로 돈다", () => {
  assert.equal(runModeOf(req(U1, "schedule"), D1), "autonomous");
  assert.equal(runModeOf(req(U1, "event"), T1), "autonomous");
});

t("C1 맥락은 같은 자리로만 넘긴다", () => {
  assert.equal(mayCarryContext(T1, T1), true);
  assert.equal(mayCarryContext(D1, D1), true);
  assert.equal(mayCarryContext(D1, T1), false, "DM → 채널");
  assert.equal(mayCarryContext(T1, D1), false, "채널 → DM");
  assert.equal(mayCarryContext(T1, { ...T1, placeKey: "slack:channel:C0000002" }), false, "다른 채널");
  assert.equal(mayCarryContext(D1, { ...D1, memberId: "u2" }), false, "다른 사람의 DM");
  assert.equal(sameAudience(T1, { ...T1 }), true);
  assert.equal(sameAudience(T1, { ...T1, hasExternal: true }), false);
});

t("C2 바깥 사람이 새로 들어온 자리로는 앞 맥락을 넘기지 않는다", () => {
  assert.equal(mayCarryContext(T1, { ...T1, hasExternal: true }), false);
  assert.equal(mayCarryContext({ ...T1, hasExternal: true }, T1), true);
});

const ev = <K extends OutboundKind>(seq: number, kind: K, payload: OutboundPayloads[K], runId = "r1"): OutboundEvent =>
  ({ v: CONTRACT_VERSION, workspaceId: W1, conversationId: "c1", runId, seq, kind, payload, at: "2026-12-21T00:00:00.000Z" }) as OutboundEvent;
const run = (events: OutboundEvent[], from: RunView = emptyRunView("r1")): RunView => events.reduce((v, e) => applyEvent(v, e).view, from);

const BOT: ActorRef = { system: "slack", externalId: "B1", kind: "automation", memberId: null, standing: "unknown", assurance: "none" };
const work = (o: Record<string, unknown> = {}): Record<string, unknown> => ({ v: CONTRACT_VERSION, workspaceId: W1, eventId: "w1", agentKey: "raon", routine: null, requester: req(U1, "manual"), text: "정리해 줘", reply: null, ...o });
const PLACE_AT = { system: "slack", installationId: "i1", conversationKey: "slack:C1:1.0", audience: T1 }, HANDED = { audience: T1, how: "네 답은 이 앱이 받아 쓴다." };
t("W1 맡긴 일 — 네 계기, 답할 대화가 있는 일, 부르는 쪽이 답을 전하는 일을 받는다", () => {
  const byApp = { ...req(U1, "app_call"), appId: "crm" };
  for (const o of [{}, { text: "" }, { routine: "daily", requester: req(BOT, "schedule") }, { requester: req(BOT, "event"), reply: PLACE_AT }, { requester: byApp }, { requester: byApp, handed: HANDED }, { handed: null }, { handed: { ...HANDED, how: "가".repeat(1000) } }, { text: "가".repeat(TEXT_MAX) }, { context: Array.from({ length: CONTEXT_LINES_MAX }, () => ({ who: "가", standing: "member", text: "글" })) }])
    assert.equal(workError(work(o)), null, JSON.stringify(o).slice(0, 120));
});
t("W2 맡긴 일 — 어긋난 것은 까닭과 함께 거른다", () => {
  const bad: Array<[Record<string, unknown> | null, RegExp]> = [
    [null, /객체/], [work({ v: 999 }), /규약 판/], [work({ agentKey: " " }), /agentKey/], [work({ eventId: "가".repeat(KEY_MAX + 1) }), /eventId/], [work({ routine: "" }), /routine/], [work({ text: undefined }), /text/], [work({ text: "가".repeat(TEXT_MAX + 1) }), /너무 깁니다/],
    [work({ context: Array.from({ length: CONTEXT_LINES_MAX + 1 }, () => ({})) }), /줄까지/], [work({ requester: null }), /requester 가 없습니다/], [work({ requester: req(U1, "message") }), /trigger/], [work({ requester: req(BOT, "manual") }), /깨우기는 사람이/],
    [work({ requester: req(U1, "app_call") }), /appId/], [work({ requester: { ...req(U1, "manual"), appId: "crm" } }), /appId/], [work({ handed: HANDED, reply: PLACE_AT }), /reply 가 없을 때만/], [work({ handed: "앱이 받는다" }), /reply 가 없을 때만/],
    [work({ handed: { ...HANDED, how: " " } }), /어디로 가는지/], [work({ handed: { ...HANDED, how: "가".repeat(1001) } }), /어디로 가는지/], [work({ handed: { how: HANDED.how } }), /./], [work({ handed: { ...HANDED, audience: { ...T1, memberId: "u1" } } }), /./], [work({ reply: { ...PLACE_AT, conversationKey: "" } }), /conversationKey/], [work({ reply: "slack" }), /reply 는/],
  ];
  for (const [w, why] of bad) assert.match(workError(w) ?? "", why, JSON.stringify(w)?.slice(0, 160));
});

t("E1 같은 번호 · 뒤바뀐 번호는 한 번만 적용한다", () => {
  const v = run([ev(1, "accepted", { ahead: 0, agent: null, sourceEventId: "E1", requester: U1 }), ev(2, "text_delta", { offset: 0, text: "안녕" })]);
  const again = applyEvent(v, ev(2, "text_delta", { offset: 2, text: "하세요" }));
  assert.deepEqual([again.applied, again.applied ? "" : again.why, again.view.text], [false, "duplicate", "안녕"]);
  assert.equal(applyEvent(v, ev(1, "progress", { stage: "working", text: "" })).applied, false);
  assert.equal(run([ev(5, "progress", { stage: "working", text: "찾는 중" })], v).note, "찾는 중", "번호는 건너뛸 수 있다");
});

t("E2 끝난 뒤에 온 것은 버린다", () => {
  const v = run([ev(1, "text_delta", { offset: 0, text: "부분" }), ev(2, "cancelled", { by: "requester", message: "멈췄어요" })]);
  assert.equal(v.ended, "cancelled");
  for (const late of [ev(3, "text_delta", { offset: 2, text: "늦은 답" }), ev(4, "completed", { text: "늦은 완성", files: [], visibleTo: T1 }), ev(5, "failed", { code: "x", message: "x", retryable: false })]) {
    const r = applyEvent(v, late);
    assert.equal(r.applied, false);
    assert.equal(r.applied ? "" : r.why, "ended");
    assert.deepEqual([r.view.ended, r.view.text], ["cancelled", "부분"]);
  }
  assert.deepEqual(["completed", "failed", "cancelled", "progress"].map((k) => isTerminalKind(k as OutboundKind)), [true, true, true, false]);
});

t("E3 빠진 부분 답은 완성된 글로 메운다", () => {
  const v = run([ev(1, "text_delta", { offset: 0, text: "하나" }), ev(3, "text_delta", { offset: 5, text: "셋" })]);
  assert.deepEqual([v.gap, v.text], [true, "하나"]);
  const done = run([ev(4, "completed", { text: "하나 둘 셋", files: [], visibleTo: T1 })], v);
  assert.deepEqual([done.gap, done.text, done.ended], [false, "하나 둘 셋", "completed"]);
});

t("E3b 답이 둘이어도 조각을 이으면 전문이다 — part 는 글을 나눌 자리만 말한다", () => {
  const answers = ["첫 답", "둘째 답"], done = { text: answers.join("\n\n"), answers, files: [], visibleTo: T1 };
  const v = run([ev(1, "text_delta", { offset: 0, text: "첫 답" }), ev(2, "text_delta", { offset: 3, text: "\n\n둘째", part: 1 }), ev(3, "text_delta", { offset: 7, text: " 답", part: 1 })]);
  assert.deepEqual([v.gap, v.text], [false, done.text]); assert.equal(run([ev(4, "completed", done)], v).text, v.text);
});

t("E4 기다림은 이어 가면 풀리고, 멈추는 중은 끝이 아니다", () => {
  const ask = run([ev(1, "choice_required", { waitId: "w1", question: "어느 쪽?", options: [{ id: "a", label: "가" }], multiple: false, allowText: true, answerers: [U1], answerBy: null, visibleTo: T1 })]);
  assert.deepEqual([ask.stage, ask.waiting], ["waiting", { kind: "choice", waitId: "w1" }]);
  assert.equal(run([ev(2, "progress", { stage: "waiting", text: "답을 기다려요" })], ask).waiting?.waitId, "w1");
  assert.equal(run([ev(2, "progress", { stage: "resuming", text: "이어서 해요" })], ask).waiting, null);
  const stopping = run([ev(2, "progress", { stage: "cancelling", text: "멈추는 중" })], ask);
  assert.deepEqual([stopping.stage, stopping.ended], ["cancelling", null]);
});

t("E5 다른 실행의 사건은 적용하지 않는다", () => {
  const r = applyEvent(emptyRunView("r1"), ev(1, "completed", { text: "남의 답", files: [], visibleTo: T1 }, "r2"));
  assert.deepEqual([r.applied, r.applied ? "" : r.why, r.view.text], [false, "other_run", ""]);
});

t("예시의 열쇠와 자리가 서로 맞는다", () => {
  assert.equal(D1.placeKey, KEY_D1);
  assert.notEqual(D1.placeKey, T1.placeKey);
});

console.log(`\n${pass} passed`);
