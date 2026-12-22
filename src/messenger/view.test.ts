// 실행 하나를 어떻게 보일까 — 순수 시험(#6668). 가짜 메신저(글 목록)에 plan → applied 를 끝까지 돌려 «사람 눈에 남는 것» 을 잰다.
//  이게 틀리면: 답이 빠지거나 겹치고, 중단했다고 거짓으로 말하고, 처리 중 표시가 영영 남고, 남이 보면 안 되는 답이 채널에 남는다.
//  표
//   V1 이어 쓰는 메신저 — 끝나면 전문 하나 · 처리 중 표시가 풀린다   V2 기능이 없는 메신저 — 진행 글 + [중단] 단추 + 고쳐 쓰기 · 끝나면 진행 글이 사라진다
//   V3 긴 답은 나뉘고 코드 묶음이 깨지지 않는다   V4 부분 답과 전문이 다르면 고쳐 쓴다(남는 글은 걷는다)   V5 조각이 빠져도 전문으로 채운다
//   V6 이어 쓰는 글은 9분에 닫고 다음 글로   V7 물음은 답 글을 닫은 뒤 · 기다리는 동안은 suspended · 답하면 새 글로 잇는다
//   V8 중단은 확인된 뒤에만 «중단했다»   V9 실패   V10 좁은 답은 채널에서 걷고 본인에게만   V11 줄 선 일   V12 같은 스레드에 다른 일이 돌면 표시를 풀지 않는다
//   V13 메신저가 처리 중 표시와 중단 단추를 보여 주면 진행 글을 올리지 않는다(글마다 알림이 간다) — 오래 걸려도 · 말이 바뀌어도   V14 45분마다 표시를 다시 건다   V15 올렸는지 모르는 글은 먼저 찾아본다
//   V16 다 보인 실행은 물음 글만 고친다   V17 아무렇게나 섞어도(기능 꺼짐 · 결과 모름 · 조각 빠짐) 끝에 남는 글은 전문과 같다
//   V18 메신저를 부른 뒤 적기 전에(또는 부르기 직전에) 죽기와, 메신저가 받지 않기(답을 못 들음 · 속도 제한 · 기능 없음 · 거절)를 되풀이해도 — 글이 겹치거나 빠지지 않고 · 좁은 답은 채널에 남지 않고 · 중단한 글에 같은 조각이 둘이 아니다
//   V22 답이 여럿이면(도는 중에 말을 보탰다) 답마다 글이 따로다 — 이어 쓰든 고쳐 쓰든 · 한 글에 두 답이 섞이지 않는다
//   V19 부분 답변을 올리던 사이에 끝났으면 전문으로 고쳐 쓴다   V20 보낼 사람을 못 찾은 좁은 답도 앞부분을 걷는다   V21 글을 고칠 수 없는 자리는 끝에 한 번만 올린다
import test from "node:test";
import assert from "node:assert/strict";
import { applyEvent, emptyRunView, type OutboundEvent, type OutboundPayloads, type RunView } from "../agent-runtime/contract.js";
import {
  afterFailure, ANSWER_END, answerEnds, applied, cutAt, emptyShown, fenceAt, found, layoutOf, marked, NO_EDIT, NOTE_CANCELLING, NOTE_CHECKING, NOTE_QUEUED, partText, pendingOf, plan, SESSION_REFRESH_MS, splitAnswers, STREAM_MAX_AGE_MS,
  type Caps, type Finale, type PlanInput, type SessionStatus, type Shown, type Step,
} from "./view.js";
import type { MessengerErrorKind } from "./adapter.js";
import { D1 } from "../agent-runtime/examples.js";

const FULL: Caps = { session: true, stop: true, stream: true };
const NONE: Caps = { session: false, stop: false, stream: false };

class Sim {
  view: RunView = emptyRunView("r1");
  shown: Shown = emptyShown();
  finale: Finale | null = null;
  caps: Caps; partMax: number;
  now = 1_000_000;
  ahead = 0; others = false; prompts = false; frozen = false;
  /** 채널에 보이는 글. mark = 다시 찾을 표식(이어 쓰는 글에는 실을 수 없다) */
  msgs: Array<{ ref: string; text: string; open: boolean; stop: boolean; note: boolean; mark?: string }> = [];
  /** 이 걸음에서 죽나 — before: 부르기 직전 · after: 부른 뒤 적기 전 */
  dies: ((s: Step) => "before" | "after" | null) | null = null;
  dms: string[] = [];
  session: SessionStatus | null = null;
  readonly log: string[] = [];
  private n = 0; private seq = 0;
  constructor(caps: Caps = FULL, partMax = 100) { this.caps = { ...caps }; this.partMax = partMax; }

  event<K extends OutboundEvent["kind"]>(kind: K, payload: OutboundPayloads[K], finale?: Finale): void {
    const e = { v: 1, workspaceId: "w", conversationId: "c1", runId: "r1", seq: ++this.seq, kind, payload, at: "" } as OutboundEvent;
    const a = applyEvent(this.view, e);
    if (a.applied) { this.view = a.view; if (finale) this.finale = finale; }
  }
  delta(text: string, offset = this.view.text.length): void { this.event("text_delta", { offset, text }); }
  complete(text: string): void { this.event("completed", { text, files: [], visibleTo: D1 }, { kind: "answer", text }); }
  step(): Step {
    return plan({ view: this.view, shown: this.shown, caps: this.caps, finale: this.finale, ahead: this.ahead, othersOpen: this.others, promptsWaiting: this.prompts, now: this.now, partMax: this.partMax, frozen: this.frozen } satisfies PlanInput);
  }
  private msg(ref: string): (typeof this.msgs)[number] { const m = this.msgs.find((x) => x.ref === ref); assert.ok(m, `없는 글 ${ref}`); return m; }
  /** 할 일 하나를 가짜 메신저에 한다. */
  act(s: Step): string | null {
    this.log.push(s.do);
    const add = (text: string, o: Partial<(typeof this.msgs)[number]> = {}): string => { const ref = `m${++this.n}`; this.msgs.push({ ref, text, open: false, stop: false, note: false, ...o }); return ref; };
    switch (s.do) {
      case "session": this.session = s.status; return null;
      case "find": {
        const p = s.pending, known = [...this.shown.parts.map((x) => x.ref), ...this.shown.strays, this.shown.note?.ref];
        if (p.what === "private") return this.dms.some((t, i) => i === this.dms.length - 1 && t.startsWith(p.head)) ? "dm" : null;
        return this.msgs.find((m) => !known.includes(m.ref) && (p.stream ? !m.mark && m.text.startsWith(p.head) : m.mark === `${p.what}|${p.from}`))?.ref ?? null;
      }
      case "note_post": return add(s.text, { stop: s.stop, note: true, mark: "note|0" });
      case "note_edit": { const m = this.msg(this.shown.note!.ref); m.text = s.text; m.stop = s.stop; return null; }
      case "end_note": { const m = this.msg(this.shown.note!.ref); m.text = s.text; m.stop = false; m.note = false; return null; }
      case "note_remove": this.msgs = this.msgs.filter((m) => m.ref !== this.shown.note!.ref); return null;
      case "part_post": if (s.stream) this.session = "processing"; return add(s.text, { open: s.stream, ...(s.stream ? {} : { mark: `part|${s.from}` }) });
      case "part_add": { const p = this.shown.parts[s.index]!, m = this.msg(p.ref); if (p.stream) { assert.ok(m.open, "닫힌 글에 이어 썼다"); m.text += s.add; } else m.text = s.whole; return null; }
      case "part_close": { const m = this.msg(this.shown.parts[s.index]!.ref); assert.ok(m.open, "닫힌 글을 다시 닫았다"); m.text += s.add; m.open = false; this.session = s.status; return null; }
      case "part_edit": { const m = this.msg(this.shown.parts[s.index]!.ref); assert.ok(!m.open, "이어 쓰는 글을 고쳤다"); m.text = s.text; return null; }
      case "part_remove": this.msgs = this.msgs.filter((m) => m.ref !== this.shown.parts[s.index]!.ref); return null;
      case "stray_remove": this.msgs = this.msgs.filter((m) => m.ref !== s.ref); return null;
      case "private_post": this.dms.push(s.text); return "dm";
      case "end_post": return add(s.text, { mark: "end|0" });
      case "prompts": this.prompts = false; add("물음"); return null;
      default: return null;
    }
  }
  /** 메신저가 이 걸음을 받지 않나 — lost 면 하고도 답을 잃은 것이다. 받지 않은 뒤의 일은 실제 판정(afterFailure)이 고른다. */
  fails: ((s: Step) => { kind: MessengerErrorKind; lost?: boolean; feature?: keyof Caps } | null) | null = null;
  closed = false;
  private advance(s: Step): void {
    const before = this.shown, ahead = marked(before, s, this.now), death = this.dies?.(s) ?? null;
    this.shown = ahead;
    if (death === "before") return;
    const fail = death ? null : this.fails?.(s) ?? null;
    let kind = fail?.kind ?? null, ref: string | null = null;
    if (!fail || fail.lost) {
      //  메신저가 스스로 거절하는 두 가지 — 이미 닫힌 글에 이어 쓰기 · 아직 이어 쓰는 글 고치기.
      if ((s.do === "part_add" || s.do === "part_close") && before.parts[s.index]!.stream && !this.msg(before.parts[s.index]!.ref).open) kind = "closed";
      else if (s.do === "part_edit" && this.msg(before.parts[s.index]!.ref).open) kind = "streaming";
      else ref = this.act(s);
    }
    if (death === "after") return;
    if (kind) {
      this.log.push(`!${kind}`);
      const f = afterFailure({ step: s, before, ahead, view: this.view, finale: this.finale, kind, feature: fail?.feature, now: this.now });
      this.shown = f.shown;
      if (f.off === NO_EDIT) this.frozen = true; else if (f.off) this.caps = { ...this.caps, [f.off]: false, ...(f.off === "session" ? { stop: false } : {}) };
      if (f.next === "close") this.closed = true;
      return;
    }
    this.shown = s.do === "find" ? found(before, this.view, this.finale, ref, this.now) : applied(before, this.view, this.finale, s, this.now, ref);
  }
  /** 지금 할 수 있는 것을 다 한다 — 돌려주는 것은 «언제 깨울까» 또는 끝. */
  pump(): Step {
    for (let i = 0; i < 300; i++) {
      const s = this.step();
      if (s.do === "wait" || s.do === "settled") return s;
      this.advance(s);
    }
    throw new Error(`끝나지 않는다: ${this.log.slice(-12).join(" ")}`);
  }
  tick(ms: number): Step { this.now += ms; return this.pump(); }
  /** 한 번 죽을 때까지만 — 그 뒤는 다시 뜬 쪽이 잇는다. */
  pumpOnce(): void { let dead = false; const was = this.dies; this.dies = (x) => { const d = was?.(x) ?? null; if (d) dead = true; return d; }; for (let i = 0; i < 50 && !dead; i++) { const x = this.step(); if (x.do === "wait" || x.do === "settled") break; this.advance(x); } this.dies = was; }
  answer(): string { return this.msgs.filter((m) => !m.note).map((m) => m.text).join(""); }
}
const words = (n: number, tag = "말"): string => Array.from({ length: n }, (_, i) => `${tag}${i}`).join(" ");

test("V1 이어 쓰는 메신저 — 이어 쓰고, 끝나면 전문 하나와 풀린 표시만 남는다", () => {
  const s = new Sim(FULL, 1000);
  s.event("accepted", { ahead: 0, agent: null, sourceEventId: null, requester: { system: "slack", externalId: "U1", kind: "person", memberId: null, standing: "unknown", assurance: "none" } });
  assert.equal(s.pump().do, "wait"); assert.equal(s.session, "processing"); assert.equal(s.msgs.length, 0, "표시가 있으면 «확인 중» 글을 따로 올리지 않는다");
  s.delta("지난주 "); s.pump(); assert.equal(s.msgs.length, 0, "한두 마디로 글을 먼저 띄우지 않는다");
  s.delta("회의록을 찾아 정리했습니다. "); s.pump();
  assert.equal(s.msgs.length, 1); assert.equal(s.msgs[0]!.open, true);
  s.delta("첫째, "); assert.equal(s.pump().do, "wait"); assert.equal(s.msgs[0]!.text.endsWith("첫째, "), false, "방금 보냈으면 잠깐 모은다");
  s.tick(1_300); assert.equal(s.msgs[0]!.text, "지난주 회의록을 찾아 정리했습니다. 첫째, ");
  s.complete("지난주 회의록을 찾아 정리했습니다. 첫째, 일정을 맞춥니다.");
  assert.equal(s.pump().do, "settled");
  assert.deepEqual(s.msgs.map((m) => [m.text, m.open]), [["지난주 회의록을 찾아 정리했습니다. 첫째, 일정을 맞춥니다.", false]]);
  assert.equal(s.session, "active");
  assert.equal(s.log.includes("part_edit"), false, "이어 붙이면 되는 것을 고쳐 쓰지 않는다");
});

test("V2 기능이 없는 메신저 — 진행 글에 [중단], 답은 고쳐 쓰고, 끝나면 진행 글이 사라진다", () => {
  const s = new Sim(NONE, 1000);
  s.pump();
  assert.deepEqual(s.msgs.map((m) => [m.text, m.stop, m.note]), [[NOTE_CHECKING, true, true]]);
  s.event("progress", { stage: "working", text: "회의록 12건을 읽고 있어요." }); s.tick(3_100);
  assert.equal(s.msgs[0]!.text, "회의록 12건을 읽고 있어요."); assert.equal(s.msgs[0]!.stop, true);
  s.delta("지난주 회의록을 찾아 정리했습니다. "); s.pump(); s.delta("둘째 문장."); s.tick(3_100);
  assert.equal(s.msgs[1]!.text, "지난주 회의록을 찾아 정리했습니다. 둘째 문장.");
  s.complete("지난주 회의록을 찾아 정리했습니다. 둘째 문장. 끝.");
  assert.equal(s.pump().do, "settled");
  assert.deepEqual(s.msgs.map((m) => m.text), ["지난주 회의록을 찾아 정리했습니다. 둘째 문장. 끝."]);
  assert.equal(s.log.includes("session"), false);
});

test("V2b 중단 단추만 없는 메신저 — 진행 글에 우리 단추를 붙인다", () => {
  const s = new Sim({ session: true, stop: false, stream: true });
  s.pump();
  assert.equal(s.session, "processing"); assert.deepEqual(s.msgs.map((m) => [m.note, m.stop]), [[true, true]]);
});

test("V3 긴 답 — 자리를 골라 나누고 코드 묶음은 글마다 닫고 연다", () => {
  const text = `머리말입니다.\n\n\`\`\`ts\n${Array.from({ length: 12 }, (_, i) => `const v${i} = ${i};`).join("\n")}\n\`\`\`\n\n맺음말입니다.`;
  const s = new Sim(NONE, 120);
  s.complete(text); assert.equal(s.pump().do, "settled");
  assert.ok(s.msgs.length >= 2);
  for (const m of s.msgs) assert.equal((m.text.match(/^```/gm) ?? []).length % 2, 0, `짝이 맞지 않는 코드 묶음: ${m.text}`);
  assert.equal(layoutOf(text, 120).map((p) => text.slice(p.from, p.to)).join(""), text, "나눈 것을 이으면 원문이다");
  assert.equal(fenceAt("```ts\nx", 7), "```ts"); assert.equal(fenceAt("```ts\nx\n```\ny", 13), null);
  assert.equal(cutAt("가".repeat(5) + "😀", 0, 6), 5, "글자 하나를 반으로 가르지 않는다");
  assert.equal(partText("abc", 0, 3), "abc");
  const live = new Sim(FULL, 120);
  for (const ch of text.match(/[\s\S]{1,17}/g)!) { live.delta(ch); live.tick(1_300); }
  live.complete(text); assert.equal(live.pump().do, "settled");
  for (const m of live.msgs) assert.equal((m.text.match(/^```/gm) ?? []).length % 2, 0, `이어 쓴 글의 코드 묶음: ${m.text}`);
});

test("V4 전문이 부분 답과 다르면 고쳐 쓰고, 남는 글은 걷는다", () => {
  const s = new Sim(FULL, 60);
  s.delta(words(40)); for (let i = 0; i < 8; i++) s.tick(1_300);
  assert.ok(s.msgs.length >= 3);
  s.complete("다시 보니 답은 하나입니다.");
  assert.equal(s.pump().do, "settled");
  assert.deepEqual(s.msgs.map((m) => [m.text, m.open]), [["다시 보니 답은 하나입니다.", false]]);
});

test("V5 조각이 빠지면 더 잇지 않고, 끝에 전문으로 채운다", () => {
  const s = new Sim(FULL, 1000), whole = `${words(10)} ${words(10, "뒤")}`;
  s.delta(words(10)); s.pump();
  s.delta(words(5, "뒤"), 500); s.tick(2_000);
  assert.equal(s.msgs[0]!.text, words(10));
  s.complete(whole); s.pump();
  assert.equal(s.answer(), whole);
});

test("V6 이어 쓰는 글은 메신저가 닫기 전에 우리가 닫고 다음 글로 넘긴다", () => {
  const s = new Sim(FULL, 10_000);
  s.delta(words(10)); s.pump();
  const w = s.step(); assert.equal(w.do, "wait"); assert.ok(w.do === "wait" && w.until <= s.now + STREAM_MAX_AGE_MS, "쓸 글이 없어도 닫을 때 깬다");
  s.tick(STREAM_MAX_AGE_MS + 1); assert.equal(s.msgs[0]!.open, false); assert.equal(s.session, "processing", "닫아도 일은 계속이다");
  s.delta(` ${words(10, "뒤")}`); s.pump(); assert.equal(s.msgs.length, 2); assert.equal(s.msgs[1]!.open, true);
  s.complete(`${words(10)} ${words(10, "뒤")} 끝`); assert.equal(s.pump().do, "settled");
  assert.equal(s.answer(), `${words(10)} ${words(10, "뒤")} 끝`);
});

test("V7 물음 — 답 글을 닫은 뒤에 묻고, 기다리는 동안은 suspended, 답하면 새 글로 잇는다", () => {
  const s = new Sim(FULL, 1000);
  s.delta("두 가지 방법이 있습니다. 골라 주세요. "); s.pump();
  s.event("choice_required", { waitId: "w1", question: "어느 쪽?", options: [], multiple: false, allowText: false, answerers: [], answerBy: null, visibleTo: D1 }); s.prompts = true;
  s.pump();
  assert.deepEqual(s.msgs.map((m) => [m.text, m.open]), [["두 가지 방법이 있습니다. 골라 주세요. ", false], ["물음", false]]);
  assert.equal(s.session, "suspended");
  s.event("progress", { stage: "resuming", text: "" }); s.pump(); assert.equal(s.session, "processing");
  s.delta("첫째로 진행하겠습니다. 결과는 다음과 같습니다."); s.tick(2_000);
  assert.equal(s.msgs.length, 3); assert.equal(s.msgs[2]!.open, true, "물음 아래에 새 글로 잇는다");
  s.complete("두 가지 방법이 있습니다. 골라 주세요. 첫째로 진행하겠습니다. 결과는 다음과 같습니다."); s.pump();
  assert.equal(s.msgs[2]!.text, "첫째로 진행하겠습니다. 결과는 다음과 같습니다."); assert.equal(s.session, "active");
});

test("V8 중단 — 확인되기 전에는 «중단하고 있다» 까지만, cancelled 가 와야 «중단했다»", () => {
  for (const caps of [FULL, NONE]) {
    const s = new Sim(caps, 1000);
    s.delta("작업을 진행하는 중입니다. 첫 결과를 적습니다."); s.pump();
    s.event("progress", { stage: "cancelling", text: "" }); s.tick(5_000);
    assert.ok(s.msgs.some((m) => m.text === NOTE_CANCELLING)); assert.equal(s.msgs.some((m) => m.text === "작업을 중단했어요."), false);
    assert.equal(s.msgs.some((m) => m.stop), false, "멈추는 중에는 중단 단추를 거둔다");
    s.event("cancelled", { by: "requester", message: "" }, { kind: "notice", text: "작업을 중단했어요.", keep: true });
    assert.equal(s.pump().do, "settled");
    assert.equal(s.msgs.filter((m) => m.text === "작업을 중단했어요.").length, 1); assert.equal(s.msgs.some((m) => m.text === NOTE_CANCELLING), false);
    assert.equal(s.msgs.some((m) => m.open), false, "이어 쓰던 글이 열린 채 남지 않는다");
    if (caps.session) assert.equal(s.session, "active");
    s.delta("늦게 온 조각"); s.event("completed", { text: "늦은 답", files: [], visibleTo: D1 }, { kind: "answer", text: "늦은 답" });
    assert.equal(s.pump().do, "settled"); assert.equal(s.msgs.some((m) => m.text.includes("늦")), false, "끝난 뒤 온 것은 보이지 않는다");
  }
});

test("V9 실패 — 진행 글 자리에 까닭 한 번", () => {
  const s = new Sim(NONE); s.pump();
  s.event("failed", { code: "x", message: "자료를 읽지 못했어요.", retryable: false }, { kind: "notice", text: "자료를 읽지 못했어요.", keep: true });
  assert.equal(s.pump().do, "settled");
  assert.deepEqual(s.msgs.map((m) => [m.text, m.stop]), [["자료를 읽지 못했어요.", false]]);
});

test("V10 좁은 답 — 채널에 보인 부분 답까지 걷고 본인에게만 보낸다", () => {
  for (const caps of [FULL, NONE]) {
    const s = new Sim(caps, 50);
    s.delta(words(20)); s.pump(); s.tick(4_000); s.tick(4_000);
    const text = `${words(20)} 연봉 표`;
    s.event("completed", { text, files: [], visibleTo: D1 }, { kind: "private", to: "U1", text, notice: "본인에게 보냈어요." });
    assert.equal(s.pump().do, "settled");
    assert.deepEqual(s.msgs.map((m) => m.text), ["본인에게 보냈어요."]);
    assert.equal(s.dms.join(""), text);
  }
});

test("V11 · V12 줄 선 일은 기다린다고 말하고, 같은 스레드에 다른 일이 돌면 표시를 풀지 않는다", () => {
  const q = new Sim(FULL); q.ahead = 1; q.pump();
  assert.deepEqual(q.msgs.map((m) => m.text), [NOTE_QUEUED]);
  const s = new Sim(FULL, 1000); s.others = true;
  s.delta(words(10)); s.pump(); s.complete(words(12)); s.pump();
  assert.equal(s.session, "processing"); assert.equal(s.answer(), words(12));
});

test("V13 · V14 처리 중 표시가 있으면 오래 걸려도 진행 글을 올리지 않고, 표시를 다시 건다", () => {
  const s = new Sim(FULL, 1000);
  s.event("progress", { stage: "starting", text: "시작하고 있어요" }); s.pump(); s.tick(60_000);
  s.event("progress", { stage: "working", text: "자료를 찾고 있어요." }); s.tick(60_000);
  assert.equal(s.session, "processing"); assert.equal(s.msgs.length, 0); assert.equal(s.log.includes("note_post"), false);
  const n = s.log.filter((x) => x === "session").length;
  s.tick(SESSION_REFRESH_MS + 1); assert.equal(s.log.filter((x) => x === "session").length, n + 1);
  s.delta(words(10)); s.pump(); assert.deepEqual(s.msgs.map((m) => m.text), [words(10)], "먼저 오는 글은 답이다");
});

test("V13b 처리 중 표시를 쓸 수 없게 되면 진행 글로 바꾸고, 다시 쓸 수 있으면 걷는다", () => {
  const s = new Sim(FULL, 1000); s.event("progress", { stage: "working", text: "자료를 찾고 있어요." }); s.pump(); assert.equal(s.msgs.length, 0);
  s.caps = { ...NONE }; s.pump(); assert.deepEqual(s.msgs.map((m) => [m.text, m.stop]), [["자료를 찾고 있어요.", true]]);
  s.caps = { ...FULL }; s.pump(); assert.equal(s.msgs.length, 0);
});

test("V15 올렸는지 모르는 글 — 먼저 찾아보고, 있으면 잇고 없으면 다시 올린다", () => {
  const s = new Sim(FULL, 1000); s.pump(); s.delta(words(10));
  const step = s.step(); assert.equal(step.do, "part_post");
  s.shown = { ...s.shown, pending: pendingOf(step, s.now) };
  const f = s.step(); assert.equal(f.do, "find", "«올리는 중» 이면 다른 일보다 먼저 찾는다");
  const ref = s.act(step)!;   // 사실은 올라가 있었다
  const seen = found(s.shown, s.view, s.finale, ref, s.now);
  assert.equal(seen.pending, null); assert.deepEqual(seen.parts.map((p) => [p.ref, p.open, p.stream]), [[ref, true, true]]); assert.equal(seen.text, words(10));
  s.shown = seen; s.complete(words(12)); s.pump();
  assert.deepEqual(s.msgs.map((m) => m.text), [words(12)], "글이 둘이 되지 않는다");
  const none = found({ ...emptyShown(), pending: pendingOf(step, s.now) }, s.view, s.finale, null, s.now);
  assert.equal(none.pending, null); assert.equal(none.parts.length, 0, "없으면 다시 올리게 비운다");
});

test("V16 다 보인 실행은 다시 열려도 답을 건드리지 않는다", () => {
  const s = new Sim(FULL); s.complete("끝"); s.pump();
  s.shown = { ...s.shown, done: true, text: "", layout: null }; s.finale = null; s.view = { ...s.view, text: "" };
  assert.equal(s.step().do, "settled"); s.prompts = true; assert.equal(s.step().do, "prompts");
});

/** 남은 글들이 전문과 같고, 답과 답 사이마다 글이 나뉘었나. */
const splitRight = (left: string[], whole: string, why: string): void => {
  assert.equal(left.join(""), whole.replaceAll(ANSWER_END, ""), why);
  const edges = new Set<number>(); let at = 0; for (const t of left) edges.add(at += t.length);
  let seen = 0; for (const a of whole.split(ANSWER_END).slice(0, -1)) assert.ok(edges.has(seen += a.length), `한 글에 두 답이 섞였다 ${why}`);
};

test("V22 답이 여럿이면 답마다 글이 따로다", () => {
  const one = words(12, "첫"), two = words(9, "둘"), whole = one + ANSWER_END + two;
  for (const caps of [FULL, { ...FULL, stream: false }, NONE]) {
    const s = new Sim(caps, 1000); s.pump();
    for (let at = 0; at < whole.length; at += 17) { s.delta(whole.slice(at, at + 17), at); s.tick(3_000); }
    const live = s.msgs.filter((m) => !m.note); assert.deepEqual(live.map((m) => m.text), [one, two], "도는 중에도 다음 답은 새 글로 이어진다"); assert.equal(live[0]!.open, false, "앞 답의 글은 닫혔다");
    s.complete(whole); s.pump(); assert.deepEqual(s.msgs.map((m) => m.text), [one, two]);
    const b = new Sim(caps, 1000); b.complete(whole); b.pump(); assert.deepEqual(b.msgs.map((m) => m.text), [one, two], "조각 없이 한꺼번에 와도");
    const p = new Sim(caps, 1000); p.delta(one); p.pump(); p.event("completed", { text: whole, files: [], visibleTo: D1 }, { kind: "private", to: "U1", text: whole, notice: "본인에게 보냈어요." }); p.pump();
    assert.deepEqual([p.msgs.map((m) => m.text), p.dms], [["본인에게 보냈어요."], [one, two]], "본인에게만 보낼 때도");
  }
  //  앞 답이 닫지 않은 코드 묶음은 뒤 답과 상관없다.
  const open = "```js\nconst a = 1;", s = new Sim(FULL, 1000); s.complete(open + ANSWER_END + two); s.pump(); assert.deepEqual(s.msgs.map((m) => m.text), [open + "\n```", two]);
  assert.deepEqual(layoutOf(`가${ANSWER_END}${ANSWER_END}나`, 100), [{ from: 0, to: 1 }, { from: 3, to: 4 }], "빈 답은 글이 되지 않는다");
});

test("V22 조각으로 온 답 여럿 — 빈 줄로 시작하는 다음 답의 첫 조각에서만 나눈다", () => {
  const answers = ["첫 답.\n\n둘째 문단\f끝", "둘째 답.\n\n또 문단", "셋째"], pieces: Array<{ text: string; part?: number }> = [];
  for (const [n, a] of answers.entries()) { const t = (n ? "\n\n" : "") + a; for (let i = 0; i < t.length; i += 4) pieces.push({ text: t.slice(i, i + 4), ...(n ? { part: n } : {}) }); }
  const run = (skip = -1): string => { let text = "", ends: number[] = [], offset = 0; for (const [i, p] of pieces.entries()) { if (i !== skip) { ends = answerEnds(text, ends, { ...p, offset }); if (offset === text.length) text += p.text; } offset += p.text.length; } return splitAnswers(text, ends); };
  assert.equal(run(), answers.map((a) => a.replaceAll("\f", " ")).join(ANSWER_END), "답 안의 빈 줄에서는 나누지 않고, 답 안에 든 표시 글자는 빈칸이 된다");
  const lost = pieces.findIndex((p) => p.part === 1); assert.equal(run(lost).includes(ANSWER_END), false, "첫 조각을 놓치면 자리를 짐작하지 않는다");
  assert.deepEqual([answerEnds("가나", [2], { offset: 2, text: "\n\n다", part: 1 }), answerEnds("가나", [], { offset: 2, text: "\n\n다", part: 2 }), answerEnds("가나", [], { offset: 1, text: "\n\n다", part: 1 }), answerEnds("가나", [], { offset: 2, text: "다", part: 1 })], [[2], [], [], []], "이미 적은 답 · 건너뛴 답 · 어긋난 자리 · 빈 줄이 아닌 시작");
  assert.equal(splitAnswers("가나다라", [1]), "가나다라", "적어 둔 자리에 빈 줄이 없으면 건드리지 않는다");
});

test("V17 아무렇게나 섞어도 끝에 남는 글은 전문과 같다", () => {
  let x = 20261221;
  const rnd = (n: number): number => { x = (Math.imul(x, 1103515245) + 12345) >>> 0; return x % n; };
  for (let round = 0; round < 400; round++) {
    const s = new Sim({ session: rnd(2) === 0, stop: rnd(2) === 0, stream: rnd(3) > 0 }, 40 + rnd(80));
    const whole = words(5 + rnd(80), "낱") + (rnd(3) === 0 ? ANSWER_END + words(2 + rnd(30), "뒤") : ""), said = rnd(4) === 0 ? words(5 + rnd(60), "틀") : whole;
    for (let at = 0; at < said.length && rnd(20) > 0;) {
      const len = 1 + rnd(30), skip = rnd(25) === 0;
      if (!skip) s.delta(said.slice(at, at + len), at);
      at += len;
      if (rnd(3) === 0) s.tick(rnd(6_000)); else s.now += rnd(400);
      if (rnd(15) === 0) s.caps = { session: s.caps.session && rnd(2) === 0, stop: s.caps.stop && rnd(2) === 0, stream: s.caps.stream && rnd(2) === 0 };
      if (rnd(12) === 0 && s.shown.parts.length) s.shown = { ...s.shown, parts: s.shown.parts.map((p, n) => (n === s.shown.parts.length - 1 ? { ...p, unsure: true } : p)) };
    }
    s.complete(whole);
    assert.equal(s.pump().do, "settled", `${round}`);
    splitRight(s.msgs.filter((m) => !m.note).map((m) => m.text), whole, `${round}번째: ${s.log.join(" ")}`);
    assert.equal(s.msgs.some((m) => m.open || m.note || m.stop), false, `${round}: 열린 글 · 진행 글 · 단추가 남았다`);
    if (s.session) assert.equal(s.session, "active", `${round}`);
  }
});

test("V18 죽기 · 답을 못 듣기 · 속도 제한 · 기능 없음 · 거절을 되풀이해도 글이 겹치거나 빠지지 않는다", () => {
  let x = Number(process.env.VIEW_SEED ?? 6668);
  const rnd = (n: number): number => { x = (Math.imul(x, 1103515245) + 12345) >>> 0; return (x >>> 8) % n; };
  const seen: Record<string, number> = {};
  const count = (k: string): void => { seen[k] = (seen[k] ?? 0) + 1; };
  for (let round = 0; round < Number(process.env.VIEW_ROUNDS ?? 1_500); round++) {
    const s = new Sim({ session: rnd(2) === 0, stop: rnd(2) === 0, stream: rnd(4) > 0 }, 40 + rnd(80)), rough = rnd(2) === 0;
    s.dies = (step) => { if (step.do === "prompts" || rnd(6) > 0) return null; count("죽음"); return rnd(3) === 0 ? "before" : "after"; };
    s.fails = (step) => {
      if (step.do === "prompts" || rnd(5) > 0) return null;
      const streaming = (step.do === "part_add" || step.do === "part_close") && s.shown.parts[step.index]!.stream, pick = rnd(8);
      if (pick === 0) { count("속도 제한"); return { kind: "retry" }; }
      if (pick === 1 && step.do === "session") { count("표시 없음"); return { kind: "unsupported", feature: "session" }; }
      if (pick === 1 && step.do === "part_post" && step.stream) { count("이어 쓰기 없음"); return { kind: "unsupported", feature: "stream" }; }
      if (pick === 1 && streaming) { count("이어 쓰기 거절"); return { kind: "refused" }; }
      if (pick === 1 && rough && (step.do === "part_edit" || step.do === "part_add")) { count("고치기 거절"); return { kind: "refused" }; }
      count("못 들음"); return { kind: "unknown", lost: rnd(2) === 0 };
    };
    const whole = words(5 + rnd(60), "낱") + (rnd(3) === 0 ? ANSWER_END + words(2 + rnd(30), "뒤") : ""), end = rnd(4);
    for (let at = 0; at < whole.length && rnd(25) > 0;) { const len = 1 + rnd(30); s.delta(whole.slice(at, at + len), at); at += len; s.tick(rnd(6_000)); }
    const said = s.view.text;
    if (end === 0) s.event("completed", { text: whole, files: [], visibleTo: D1 }, { kind: "private", to: "U1", text: whole, notice: "본인에게 보냈어요." });
    else if (end === 1) s.event("cancelled", { by: "requester", message: "" }, { kind: "notice", text: "작업을 중단했어요.", keep: true });
    else s.complete(whole);
    assert.equal(s.pump().do, "settled", `${round}`);
    const left = s.msgs.map((m) => m.text), log = `${round}번째(${end}): ${s.log.join(" ")}`;
    assert.equal(s.closed, false, `포기했다 ${log}`);
    if (end === 0) { assert.deepEqual(left, ["본인에게 보냈어요."], log); splitRight(s.dms, whole, log); }
    else if (end === 1) { assert.equal(left.filter((t) => t === "작업을 중단했어요.").length, 1, log); if (!s.frozen) assert.ok(said.replaceAll(ANSWER_END, "").startsWith(left.filter((t) => t !== "작업을 중단했어요.").join("")), log); }
    //  고칠 수 없는 자리는 앞의 글을 두고 전문을 새로 올린다 — 새로 올린 글들이 전문이다.
    else splitRight(s.frozen ? s.shown.parts.map((p) => s.msgs.find((m) => m.ref === p.ref)!.text) : left, whole, log);
    assert.equal(s.msgs.some((m) => m.note || m.stop || (m.open && !s.shown.strays.includes(m.ref))), false, log);
    if (s.session && s.caps.session) assert.equal(s.session, "active", log);
  }
  for (const k of ["죽음", "못 들음", "속도 제한", "표시 없음", "이어 쓰기 없음", "이어 쓰기 거절", "고치기 거절"]) assert.ok((seen[k] ?? 0) > 20, `${k} 를 거의 겪지 않았다(${seen[k] ?? 0})`);
});

test("V19 · V20 · V21 부분 답변이 남은 채 끝나는 자리", () => {
  const s = new Sim({ ...FULL, stream: false }, 1000); s.pump(); s.delta("먼저 이렇게 답하려고 했습니다."); s.dies = (x) => (x.do === "part_post" ? "after" : null); s.pumpOnce();
  s.dies = null; s.complete("다시 보니 답은 이렇습니다."); assert.equal(s.pump().do, "settled");
  assert.deepEqual(s.msgs.map((m) => m.text), ["다시 보니 답은 이렇습니다."], "V19 올리던 부분 답변이 전문으로 굳지 않는다");

  const u = new Sim(FULL, 1000); u.delta(words(10)); u.pump(); u.event("completed", { text: "연봉 표", files: [], visibleTo: D1 }, { kind: "private", to: null, text: "", notice: "올리지 않았어요." }); u.pump();
  assert.deepEqual([u.msgs.map((m) => m.text), u.dms], [["올리지 않았어요."], []], "V20");

  const f = new Sim(NONE, 1000); f.frozen = true; f.delta(words(10)); f.pump(); f.tick(5_000); assert.deepEqual(f.msgs.map((m) => m.note), [true], "V21 진행 글만 있다");
  f.complete(words(12)); f.pump(); assert.deepEqual(f.msgs.map((m) => m.text), [words(12)], "V21");
  assert.equal(cutAt("😀😀", 0, 1), 2, "한 글자도 못 담는 폭에서 제자리를 돌지 않는다");
});
