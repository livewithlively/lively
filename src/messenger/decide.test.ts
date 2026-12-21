// 메신저 대화 — 들어온 글을 무엇으로 볼까(#6668). 순수 판정.
//  표(행 = 시험 하나 이상)
//   D1 부르지 않은 글 · 모르는 스레드 → 종전 경로(라온 · 앱의 글 경로가 그대로 산다)
//   D2 부른 글 · DM → 새 요청   D3 도는 일의 스레드에 맡긴 사람이 쓴 글 → 추가 지시(부르지 않아도)
//   D4 도는 일이 있어도 DM 꼭대기에 새로 쓴 글 → 새 요청   D5 다른 사람이 같은 스레드에서 부른 글 → 그 사람의 새 요청(남의 일에 붙지 않는다)
//   D6 다른 사람의 부르지 않은 답글 · 남을 부른 글 → 기억만   D7 mention 설정이면 맡긴 사람의 답글도 기억만
//   D8 끝난 일에 이어 쓴 글 — 24시간 안이면 새 요청 · 지나면 기억만
//   S1 «중단» 만 쓴 글 → 중단 · 문장 속의 중단은 지시   S2 도는 일이 없으면 안내   S3 남의 일을 멈추라는 말도 넘긴다(자격은 실행 코어가 본다)
//   P1 번호 · 단추 글자 답 → 선택   P2 답할 사람이 아니면 답이 아니라 새 요청   P3 글로 답하기는 켠 물음만   P4 승인은 하나만 · 모르는 값은 받지 않는다
//   P6 본인 확인 카드(지우기)는 단추로만 — 단추와 같은 글을 써도 허락이 아니다 · «취소» 는 중단
//   P5 물음이 둘이면 꼭대기 글의 번호를 답으로 보지 않는다   P7 1:1 로 따로 물은 승인은 이 대화의 글로 받지 않는다
import test from "node:test";
import assert from "node:assert/strict";
import { answerOf, decidePost, DEFAULT_SETTINGS, isStopText, NOTHING_RUNNING, parsePick, REPLY_WINDOW_MS, runToStop, type ConversationFacts, type OpenPrompt, type OpenRun } from "./decide.js";
import type { Signal } from "./signal.js";
import { PRESS_ONLY, PRESS_THERE } from "./texts.js";

const NOW = 1_800_000_000_000;
const ON = { ...DEFAULT_SETTINGS, enabled: true };
const post = (o: { by?: string; text?: string; root?: string | null; called?: boolean; forOthers?: boolean; files?: number } = {}): Extract<Signal, { kind: "post" }> => ({
  kind: "post", sender: { externalId: o.by ?? "U1" }, text: o.text ?? "정리해 줘", called: o.called ?? true, forOthers: o.forOthers ?? false,
  attachments: Array.from({ length: o.files ?? 0 }, (_, n) => ({ id: `F${n}`, name: `${n}.pdf` })),
  place: { channel: "C1", scope: "channel", ts: "200.1", root: o.root === undefined ? null : o.root, external: false },
});
const run = (o: Partial<OpenRun> = {}): OpenRun => ({ runId: "r1", requesterExt: "U1", threadTs: "100.1", stage: "working", ...o });
const ask = (o: Partial<OpenPrompt> = {}): OpenPrompt => ({
  token: "tok", runId: "r1", kind: "choice", threadTs: "100.1", options: [{ id: "a", label: "이번 주" }, { id: "b", label: "다음 주" }], multiple: false, allowText: false, answerers: ["U1"], ...o,
});
const facts = (o: Partial<ConversationFacts> = {}): ConversationFacts => ({ known: true, open: [], prompts: [], last: null, ...o });

test("D1 부르지 않은 글이 모르는 스레드에 있으면 종전 경로", () => {
  assert.deepEqual(decidePost(post({ called: false }), facts({ known: false }), ON, NOW), { do: "legacy" });
  assert.deepEqual(decidePost(post({ called: false, text: "중단" }), facts({ known: false }), ON, NOW), { do: "legacy" }, "중단이라는 말이어도 우리 대화가 아니면 가로채지 않는다");
});

test("D2 · D4 부른 글은 새 요청 — 앞 일이 돌아도 꼭대기에 새로 쓴 글이면 새 요청", () => {
  assert.deepEqual(decidePost(post(), facts({ known: false }), ON, NOW), { do: "message" });
  assert.deepEqual(decidePost(post({ root: null }), facts({ open: [run()] }), ON, NOW), { do: "message" });
});

test("D3 맡긴 사람이 그 스레드에 이어 쓴 글은 추가 지시 — 도는 일이 먼저, 없으면 줄 선 일", () => {
  assert.deepEqual(decidePost(post({ root: "100.1", called: false }), facts({ open: [run()] }), ON, NOW), { do: "followup", runId: "r1" });
  assert.deepEqual(decidePost(post({ root: "100.1" }), facts({ open: [run({ runId: "r1" }), run({ runId: "r2", stage: "queued" })] }), ON, NOW), { do: "followup", runId: "r1" });
  assert.deepEqual(decidePost(post({ root: "100.1" }), facts({ open: [run({ runId: "r3", stage: "queued" })] }), ON, NOW), { do: "followup", runId: "r3" });
});

test("D5 같은 스레드에서 다른 사람이 부르면 그 사람의 새 요청", () => {
  assert.deepEqual(decidePost(post({ by: "U2", root: "100.1" }), facts({ open: [run()] }), ON, NOW), { do: "message" });
});

test("D6 · D7 부르지 않은 남의 답글 · 남을 부른 글 · mention 설정은 기억만", () => {
  const f = facts({ open: [run()] });
  assert.deepEqual(decidePost(post({ by: "U2", root: "100.1", called: false }), f, ON, NOW), { do: "remember" });
  assert.deepEqual(decidePost(post({ root: "100.1", called: false, forOthers: true }), f, ON, NOW), { do: "remember" }, "맡긴 사람이 남에게 한 말");
  assert.deepEqual(decidePost(post({ root: "100.1", called: false }), f, { ...ON, thread_replies: "mention" }, NOW), { do: "remember" });
});

test("D8 끝난 일에 이어 쓴 글 — 하루 안이면 새 요청, 지나면 기억만", () => {
  const at = (age: number): ConversationFacts => facts({ last: { requesterExt: "U1", endedAt: NOW - age } });
  assert.deepEqual(decidePost(post({ root: "100.1", called: false }), at(60_000), ON, NOW), { do: "message" });
  assert.deepEqual(decidePost(post({ root: "100.1", called: false }), at(REPLY_WINDOW_MS), ON, NOW), { do: "remember" });
  assert.deepEqual(decidePost(post({ by: "U2", root: "100.1", called: false }), at(60_000), ON, NOW), { do: "remember" }, "맡기지 않은 사람");
});

test("S1 중단이라는 말 — 글 전체일 때만", () => {
  for (const t of ["중단", "중단해줘", " 멈춰주세요. ", "그만!", "Stop", "!stop", "/cancel", "취소해 주세요"]) assert.equal(isStopText(t), true, t);
  for (const t of ["중단 사유를 정리해 줘", "그만두는 절차 알려줘", "stop loss 가 뭐야", "", "취소 정책"]) assert.equal(isStopText(t), false, t);
  assert.deepEqual(decidePost(post({ root: "100.1", text: "중단", called: false }), facts({ open: [run()] }), ON, NOW), { do: "cancel", runId: "r1" });
  assert.deepEqual(decidePost(post({ root: "100.1", text: "중단 사유를 정리해 줘" }), facts({ open: [run()] }), ON, NOW), { do: "followup", runId: "r1" });
  assert.deepEqual(decidePost(post({ root: "100.1", text: "취소", files: 1 }), facts({ open: [run()] }), ON, NOW), { do: "followup", runId: "r1" }, "파일을 붙인 글은 지시다");
});

test("S2 · S3 멈출 일이 없으면 안내 · 남의 일도 그 스레드면 넘긴다", () => {
  assert.deepEqual(decidePost(post({ text: "중단" }), facts(), ON, NOW), { do: "reply", text: NOTHING_RUNNING });
  assert.deepEqual(decidePost(post({ by: "U2", root: "100.1", text: "중단" }), facts({ open: [run()] }), ON, NOW), { do: "cancel", runId: "r1" });
  assert.deepEqual(decidePost(post({ by: "U2", text: "중단" }), facts({ open: [run()] }), ON, NOW), { do: "reply", text: NOTHING_RUNNING }, "꼭대기에서 남의 일을 찾아 멈추지 않는다");
  assert.equal(runToStop(facts({ open: [run({ runId: "r2", stage: "queued" }), run({ runId: "r1" })] }), "100.1", "U1")?.runId, "r1", "도는 것이 먼저");
});

test("P1 번호 · 단추 글자로 답한다", () => {
  const o = [{ label: "이번 주" }, { label: "다음 주" }, { label: "10" }];
  assert.deepEqual(parsePick("1", o, false), [0]);
  assert.deepEqual(parsePick("2번", o, false), [1]);
  assert.deepEqual(parsePick("다음 주", o, false), [1]);
  assert.deepEqual(parsePick("10", o, false), [2], "단추 글자가 번호보다 먼저다");
  assert.equal(parsePick("4", o, false), null, "없는 번호");
  assert.equal(parsePick("1, 2", o, false), null, "하나만 고르는 물음에 둘");
  assert.deepEqual(parsePick("1, 2 2", o, true), [0, 1]);
  assert.equal(parsePick("1번으로 하되 금요일은 빼 줘", o, false), null, "말이 섞이면 고른 것이 아니다");
  assert.deepEqual(decidePost(post({ root: "100.1", text: "2", called: false }), facts({ open: [run({ stage: "waiting" })], prompts: [ask()] }), ON, NOW), { do: "choice", token: "tok", optionIds: ["b"] });
});

test("P2 · P3 답할 사람 · 글로 답하기", () => {
  const f = (o: Partial<OpenPrompt> = {}): ConversationFacts => facts({ open: [run({ stage: "waiting" })], prompts: [ask(o)] });
  assert.deepEqual(decidePost(post({ by: "U2", root: "100.1", text: "2" }), f(), ON, NOW), { do: "message" }, "답할 사람이 아니면 물음에 닿지 않는다");
  assert.deepEqual(decidePost(post({ root: "100.1", text: "금요일만" }), f({ allowText: true }), ON, NOW), { do: "choice", token: "tok", optionIds: [], text: "금요일만" });
  assert.deepEqual(decidePost(post({ root: "100.1", text: "금요일만" }), f(), ON, NOW), { do: "followup", runId: "r1" });
});

test("P6 본인 확인 카드 — 단추로만 받는다", () => {
  const p = ask({ kind: "approval", options: [{ id: "once", label: "지우기" }, { id: "deny", label: "취소" }], pressOnly: true });
  const say = (text: string, o: Partial<OpenPrompt> = {}): unknown => decidePost(post({ text, root: "100.1" }), facts({ open: [run({ stage: "waiting" })], prompts: [{ ...p, ...o }] }), ON, NOW);
  assert.deepEqual([say("지우기"), say(" 지우기. ")], [{ do: "reply", text: PRESS_ONLY }, { do: "reply", text: PRESS_ONLY }]);
  assert.deepEqual(say("취소"), { do: "cancel", runId: "r1" }, "글로 쓴 취소는 하던 일을 멈춘다");
  assert.deepEqual(say("지우기 전에 내용부터 보여 줘"), { do: "followup", runId: "r1" });
  assert.deepEqual(say("지우기", { pressOnly: false }), { do: "reply", text: PRESS_ONLY }, "그 일의 말로 바꾼 단추는 표시가 없어도 단추로만");
  assert.deepEqual(say("이번만 허용", { pressOnly: false, options: [{ id: "once", label: "이번만 허용" }, { id: "deny", label: "거절" }] }), { do: "approval", token: "tok", choice: "once" }, "보통 승인은 종전대로");
  assert.deepEqual([answerOf(p, [0]), answerOf(p, [1])], [{ do: "approval", token: "tok", choice: "once" }, { do: "approval", token: "tok", choice: "deny" }], "단추");
});

test("P7 1:1 로 따로 물은 승인 — 이 대화의 글로는 받지 않고, 단추의 말이면 어디를 누르면 되는지 말한다", () => {
  const p = ask({ kind: "approval", token: "far", options: [{ id: "once", label: "이번만 허용" }, { id: "deny", label: "거절" }], away: true });
  const say = (text: string, o: Partial<OpenPrompt> = {}, more: OpenPrompt[] = [], by = "U1"): unknown => decidePost(post({ text, by, root: "100.1" }), facts({ open: [run({ stage: "waiting" })], prompts: [{ ...p, ...o }, ...more] }), ON, NOW);
  assert.deepEqual([say("이번만 허용"), say("거절")], [{ do: "reply", text: PRESS_THERE }, { do: "reply", text: PRESS_THERE }]);
  assert.deepEqual(say("이번만 허용", { pressOnly: true }), { do: "reply", text: PRESS_THERE }, "본인 확인 카드여도 누를 곳은 1:1 이다");
  assert.deepEqual(say("왜 필요한데?"), { do: "followup", runId: "r1" }, "다른 말은 그대로 보탠다");
  assert.deepEqual(say("이번만 허용", { threadTs: "200.1" }), { do: "followup", runId: "r1" }, "다른 스레드에서 물은 것은 여기 말과 상관없다");
  assert.deepEqual(say("이번만 허용", {}, [], "U2"), { do: "message" }, "답할 사람이 아니면 물음에 닿지 않는다");
  assert.deepEqual(say("2", {}, [ask()]), { do: "choice", token: "tok", optionIds: ["b"] }, "여기서 물은 것이 함께 있으면 그것에 답한다");
});

test("P4 승인 — 하나만 · 아는 값만", () => {
  const p = ask({ kind: "approval", options: [{ id: "once", label: "이번만 허용" }, { id: "deny", label: "거절" }, { id: "root", label: "모두" }], multiple: true });
  assert.deepEqual(answerOf(p, [0]), { do: "approval", token: "tok", choice: "once" });
  assert.equal(answerOf(p, [0, 1]), null);
  assert.equal(answerOf(p, []), null);
  assert.equal(answerOf(p, [2]), null, "승인에 없는 값은 넘기지 않는다");
  assert.equal(answerOf(p, [9]), null);
  assert.equal(answerOf(ask(), [0, 1]), null, "하나만 고르는 물음");
  //  글로 하는 승인은 단추에 적힌 글자 그대로만 — 번호나 짧은 말이 뜻하지 않게 허락이 되지 않게.
  const f = facts({ open: [run({ stage: "waiting" })], prompts: [ask({ kind: "approval", options: [{ id: "once", label: "이번만 허용" }, { id: "deny", label: "거절" }] })] });
  for (const t of ["1", "1번", "2", "응", "허용"]) assert.deepEqual(decidePost(post({ root: "100.1", text: t }), f, ON, NOW), { do: "followup", runId: "r1" }, t);
  assert.deepEqual(decidePost(post({ root: "100.1", text: "이번만 허용" }), f, ON, NOW), { do: "approval", token: "tok", choice: "once" });
  assert.deepEqual(decidePost(post({ root: "100.1", text: "거절" }), f, ON, NOW), { do: "approval", token: "tok", choice: "deny" });
});

test("P5 걸린 물음이 둘이면 꼭대기 글의 번호를 짐작해 답으로 넘기지 않는다", () => {
  const f = facts({ open: [run({ stage: "waiting" })], prompts: [ask(), ask({ token: "tok2", threadTs: "300.1", runId: "r2" })] });
  assert.deepEqual(decidePost(post({ text: "1" }), f, ON, NOW), { do: "message" });
  assert.deepEqual(decidePost(post({ root: "300.1", text: "1" }), f, ON, NOW), { do: "choice", token: "tok2", optionIds: ["a"] }, "스레드 안이면 그 스레드의 물음");
});
