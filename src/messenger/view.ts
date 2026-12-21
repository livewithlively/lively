// 실행 하나를 메신저에 어떻게 보일까(#6668) — 순수. «지금 모습(view)» 과 «보인 것(shown)» 을 견줘 다음에 할 일 하나를 고른다.
//
// ── 왜 «사건마다 한 번 보내기» 가 아닌가 ─────────────────────────────────────────────────────────────
//  메신저는 느려지고 · 막고(속도 제한) · 기능이 없고 · 게이트웨이는 보내다 죽는다. 사건마다 곧장 부르면 그때마다 답이 빠지거나 둘이 된다.
//  그래서 사건은 모습만 바꾸고(contract.applyEvent), 보이는 일은 늘 «모자란 만큼» 만 한다. 막혔다 풀리면 그사이 것이 한 번에 나가고,
//  죽었다 살아나면 남은 것부터 잇는다. 같은 자리를 두 번 채우지 않게 올린 글의 자리(ref)와 어디까지 보였나를 함께 적는다.
//
// ── 답 글(part) ─────────────────────────────────────────────────────────────────────────────
//  답 전체를 앞에서부터 나눈 글들이다. part 하나는 답의 [from, to) 를 보인다. 메신저가 한 글에 담는 양 · 열어 둘 수 있는 시간이 정해져 있어 나눈다.
//  끝나면 완성된 전문(completed.text)으로 맞춘다 — 부분 답변이 전문의 앞머리면 이어 붙이고, 아니면 이미 올린 글을 고쳐 쓴다. 그래서 중간 조각을
//   놓쳤거나 두 번 붙었어도 마지막에 남는 글은 전문과 같다.
import type { RunView } from "../agent-runtime/contract.js";
import type { MessengerErrorKind } from "./adapter.js";

/** 메신저가 지금 해 주는 것. 막히면 꺼지고(대체 표시로 돈다) 한참 뒤 다시 해 본다. */
export interface Caps {
  /** 처리 중 표시(슬랙 에이전트 세션) */
  session: boolean;
  /** 메신저가 그려 주는 중단 단추 */
  stop: boolean;
  /** 글을 이어 쓰는 표시(슬랙 스트리밍) */
  stream: boolean;
}
export type SessionStatus = "processing" | "suspended" | "active";

export interface Part {
  ref: string; from: number; to: number;
  /** 아직 이어 쓸 수 있는 글인가 */
  open: boolean;
  stream: boolean;
  startedAt: number; sentAt: number;
  /** 보낸 결과를 모르는 조각이 섞였다 — 끝날 때 전문으로 고쳐 쓴다 */
  unsure: boolean;
  /** 전문으로 맞춘 글 */
  final: boolean;
}
/** 올렸는지 모르는 글 — 다시 올리기 전에 먼저 찾아본다. final 은 전문의 조각인가(부분 답변이면 false). */
export interface Pending { what: "note" | "part" | "end" | "private"; at: number; /** 글의 앞머리 — 찾을 때 견준다 */ head: string; from: number; to: number; stream: boolean; final: boolean }
export interface Shown {
  session: { status: SessionStatus; at: number; agentName?: string } | null;
  /** 진행 글. at 은 마지막으로 고친 때, born 은 올린 때 — 고쳐도 자리는 올린 때 그대로다 */
  note: { ref: string; text: string; stop: boolean; at: number; born?: number } | null;
  parts: Part[];
  /** 고칠 수 없어 두고 새로 올린 글들 — 좁은 답으로 끝나면 이것도 걷는다 */
  strays: string[];
  /** 지금까지 보인 답 글(앞에서부터) */
  text: string;
  pending: Pending | null;
  /** 끝 배치 — 전문을 어떻게 나눠 보일지. 끝난 뒤 한 번 정한다 */
  layout: Array<{ from: number; to: number }> | null;
  rewrite: boolean;
  /** 본인에게만 보낸 답 — 보낸 글자 수 */
  privateTo: number;
  /** 끝 글(중단 · 실패 · «본인에게 보냈다»)까지 보였나 */
  ended: boolean;
  /** 끝까지 보였다 — 뒤에 물음 글만 고치러 다시 열려도 답은 건드리지 않는다 */
  done: boolean;
}
export const emptyShown = (): Shown => ({ session: null, note: null, parts: [], strays: [], text: "", pending: null, layout: null, rewrite: false, privateTo: 0, ended: false, done: false });

/** 끝난 실행에 보일 것. */
export type Finale =
  | { kind: "answer"; text: string }
  /** 대화의 자리보다 좁은 답 — to 에게만 보내고 원래 자리에는 notice 만. to 가 null 이면 보낼 자리를 찾지 못했다 */
  | { kind: "private"; to: string | null; text: string; notice: string }
  /** 중단 · 실패. keep 이면 진행 글을 그 자리에서 바꿔 쓴다(새 글을 더하지 않는다) */
  | { kind: "notice"; text: string; keep: boolean };

export interface PlanInput {
  view: RunView;
  shown: Shown;
  caps: Caps;
  finale: Finale | null;
  /** 접수한 때 · 먼저 끝나야 할 일이 있나 · 같은 스레드에 다른 열린 일이 있나 */
  createdAt: number; ahead: number; othersOpen: boolean;
  /** 아직 그리지 않은 물음이 있나(물음은 답 글을 닫은 뒤에 그린다) */
  promptsWaiting: boolean;
  /** 올린 글을 고칠 수 없는 자리다 — 부분 답변을 고쳐 쓰며 보이지 않고, 끝에 새 글로만 올린다 */
  frozen?: boolean;
  /** 물음을 본인에게만 보냈으면 이 자리에 보일 말(내용은 싣지 않는다) — 여기서는 왜 멈췄는지 보이지 않으므로 늘 알린다 */
  askedPrivately?: string | null;
  now: number;
  partMax: number;
}
export type Step =
  | { do: "find"; pending: Pending }
  | { do: "session"; status: SessionStatus }
  | { do: "note_post"; text: string; stop: boolean }
  | { do: "note_edit"; text: string; stop: boolean }
  | { do: "note_remove" }
  | { do: "part_post"; from: number; to: number; text: string; stream: boolean; final: boolean }
  /** 이어 쓰기 — add 는 새로 붙일 글, whole 은 이 글 전체(이어 쓰기가 없는 메신저는 전체를 고쳐 쓴다) */
  | { do: "part_add"; index: number; to: number; add: string; whole: string }
  | { do: "part_close"; index: number; to: number; add: string; status: SessionStatus; final: boolean }
  | { do: "part_edit"; index: number; from: number; to: number; text: string }
  | { do: "part_remove"; index: number }
  | { do: "stray_remove"; ref: string }
  /** 보이는 것은 그대로 두고 적어 둔 것만 바꾼다 — 닫기(더 이어 쓰지 않는다) · 맞춤(전문과 이미 같다) */
  | { do: "part_seal"; index: number }
  | { do: "part_settle"; index: number }
  | { do: "layout"; layout: Array<{ from: number; to: number }>; rewrite: boolean }
  | { do: "prompts" }
  | { do: "private_post"; to: string; from: number; upto: number; text: string }
  | { do: "end_post"; text: string }
  | { do: "end_note"; text: string }
  | { do: "wait"; until: number }
  | { do: "settled" };

export const APPEND_GAP_MS = 1_200;
export const EDIT_GAP_MS = 3_000;
export const NOTE_GAP_MS = 3_000;
/** 처리 중 표시가 있는 메신저에서 진행 글을 따로 올리기까지 — 금방 끝나는 일에는 올리지 않는다. */
export const NOTE_AFTER_MS = 5_000;
/** 처음 몇 글자가 온 뒤 답 글을 열기까지 — 한두 글자짜리 글이 먼저 뜨지 않게. */
export const FIRST_PART_MIN = 12;
/** 이어 쓰는 글은 표식을 싣지 못해 앞머리로만 다시 찾는다 — 기호뿐인 앞머리로는 열지 않는다. */
const HEAD_LETTERS_MIN = 6;
const letters = (s: string): number => s.replace(/[^\p{L}\p{N}]+/gu, "").length;
/** 이어 쓰는 글 하나를 열어 두는 시간 — 슬랙은 10분에 스스로 닫는다(chat.startStream «Stream timeout»). 그 전에 우리가 닫고 다음 글로 넘긴다. */
export const STREAM_MAX_AGE_MS = 9 * 60_000;
/** 처리 중 표시를 다시 거는 간격 — 슬랙은 한 시간 뒤 스스로 푼다(agent sessions «Session timeouts»). */
export const SESSION_REFRESH_MS = 45 * 60_000;

export const NOTE_CHECKING = "요청을 확인하고 있어요.";
export const NOTE_QUEUED = "앞에 맡은 일을 마치면 시작할게요.";
export const NOTE_WAITING = "답을 기다리고 있어요.";
export const NOTE_CANCELLING = "중단하고 있어요.";

const oneLine = (s: string, n: number): string => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

// ── 나누기 ──────────────────────────────────────────────────────────────────────────────────
/**
 * 한 실행에 답이 여럿일 때(도는 중에 말을 보탰다) 답과 답 사이 — 여기서 반드시 새 글로 넘긴다. 사람이 말을 보탠 뒤의 답이 앞 답 끝에 붙으면 어느 것이 새 답인지 모른다.
 *  보이는 글에는 넣지 않는다. 실행 코어의 글에 든 같은 글자는 받을 때 뺀다(events.ts).
 */
export const ANSWER_END = "\f";
/** 다음 글이 시작할 자리 — 답 사이의 표시는 건너뛴다. */
export function skipEnd(text: string, at: number): number { let n = at; while (text[n] === ANSWER_END) n++; return n; }
/** 답 사이의 표시로 쓰는 글자가 답 안에 있으면 빈칸으로 — 글자 수는 그대로다(부분 답변의 자리가 어긋나지 않게). */
export const noMarks = (s: string): string => s.replaceAll(ANSWER_END, " ");
/**
 * 부분 답변이 다음 답으로 넘어간 자리들에 이 조각을 더한다. part = 몇 번째 답의 조각인가(첫 답이면 없다) · 새 답의 첫 조각은 앞 글에 바로 이어지고 빈 줄로 시작한다.
 *  첫 조각을 놓쳤으면 자리를 짐작하지 않는다 — 끝에 전문으로 맞춘다.
 */
export function answerEnds(text: string, ends: number[], piece: { offset: number; text: string; part?: number }): number[] {
  return piece.part === ends.length + 1 && piece.offset === text.length && piece.text.startsWith("\n\n") ? [...ends, piece.offset] : ends;
}
/** 그 자리들의 빈 줄을 글을 나누는 표시로 바꾼다 — 끝의 전문(events.finaleOf)과 같은 꼴이 된다. */
export function splitAnswers(text: string, ends: number[]): string {
  return ends.reduceRight((s, at) => (s.startsWith("\n\n", at) ? `${s.slice(0, at)}${ANSWER_END}${s.slice(at + 2)}` : s), noMarks(text));
}
/** from 부터 max 글자 안에서 끊을 자리 — 답이 끝나는 자리를 넘지 않는다. 문단 · 줄 · 빈칸 순서로 뒤쪽 절반에서 찾고, 없으면 그대로 자른다(글자 하나를 반으로 가르지 않는다). */
export function cutAt(text: string, from: number, max: number): number {
  const stop = text.indexOf(ANSWER_END, from), upto = stop < 0 ? text.length : stop;
  if (upto - from <= max) return upto;
  const end = from + max;
  for (const sep of ["\n\n", "\n", " "]) {
    const at = text.lastIndexOf(sep, end - sep.length);
    if (at >= from + Math.floor(max / 2)) return at + sep.length;
  }
  const c = text.charCodeAt(end - 1);
  if (c < 0xd800 || c > 0xdbff) return end;
  return end - 1 > from ? end - 1 : end + 1;   // 한 글자도 못 담는 폭이면 넘치더라도 그 글자까지 — 제자리에서 돌지 않게
}
/** 전문을 글 여럿으로. 빈 글이면 빈 목록. */
export function layoutOf(text: string, max: number, start = 0): Array<{ from: number; to: number }> {
  const out: Array<{ from: number; to: number }> = [];
  for (let from = skipEnd(text, start); from < text.length;) { const to = cutAt(text, from, max); out.push({ from, to }); from = skipEnd(text, to); }
  return out;
}
/** 그 자리가 코드 묶음(```) 안이면 여는 줄, 아니면 null. */
export function fenceAt(text: string, pos: number): string | null {
  let open: string | null = null;
  const start = pos > 0 ? text.lastIndexOf(ANSWER_END, pos - 1) + 1 : 0;   // 앞 답이 닫지 않은 묶음은 이 답과 상관없다
  for (const m of text.slice(start, pos).matchAll(/^[ \t]*(`{3,}|~{3,})([^\n`]*)$/gm)) {
    if (open === null) open = `${m[1]}${m[2]!.trim()}`;
    else if (m[1]![0] === open[0] && m[2]!.trim() === "") open = null;
  }
  return open;
}
const openerFor = (text: string, from: number): string => { const f = fenceAt(text, from); return f ? `${f}\n` : ""; };
const closerFor = (text: string, to: number): string => { const f = fenceAt(text, to); return f ? `${text[to - 1] === "\n" ? "" : "\n"}${/^[`~]+/.exec(f)![0]}` : ""; };
/** 답의 [from, to) 를 글 하나로 — 코드 묶음 가운데서 나뉘면 앞 글은 닫고 뒤 글은 다시 연다. */
export const partText = (text: string, from: number, to: number): string => `${openerFor(text, from)}${text.slice(from, to)}${closerFor(text, to)}`;

// ── 진행 글 ─────────────────────────────────────────────────────────────────────────────────
/** 진행 글에 쓸 말과 중단 단추. 지금 보일 까닭이 없으면 null. */
export function noteFor(i: Pick<PlanInput, "view" | "caps" | "createdAt" | "ahead" | "now" | "shown" | "askedPrivately">): { text: string; stop: boolean; from: number } | null {
  const { view: v, caps } = i;
  const stop = !caps.stop && v.stage !== "cancelling";
  const always = !caps.session || !caps.stop;
  if (v.stage === "cancelling") return { text: NOTE_CANCELLING, stop: false, from: 0 };
  if (v.stage === "waiting") return i.askedPrivately ? { text: i.askedPrivately, stop, from: 0 } : always ? { text: NOTE_WAITING, stop, from: 0 } : null;
  if (v.stage === "queued" && i.ahead > 0) return { text: NOTE_QUEUED, stop, from: 0 };
  const said = v.stage === "queued" ? "" : oneLine(v.note, 200);
  if (always) return { text: said || NOTE_CHECKING, stop, from: 0 };
  return said && i.shown.parts.length === 0 ? { text: said, stop: false, from: i.createdAt + NOTE_AFTER_MS } : null;
}

// ── 다음 할 일 ───────────────────────────────────────────────────────────────────────────────
const lastPart = (s: Shown): { p: Part; index: number } | null => (s.parts.length ? { p: s.parts[s.parts.length - 1]!, index: s.parts.length - 1 } : null);

function liveText(i: PlanInput, waits: number[], closing: boolean): Step | null {
  const { view: v, shown: s, now } = i;
  //  앞에서 보인 글과 어긋난 부분 답변은 이어 붙이지 않는다 — 끝날 때 전문으로 맞춘다.
  if (!v.text.startsWith(s.text)) return null;
  const from = s.text.length, rest = v.text.length - from;
  const l = lastPart(s);
  const open = l && l.p.open ? l : null;
  if (open) {
    const room = v.text[from] === ANSWER_END ? 0 : i.partMax - (open.p.to - open.p.from);
    const ready = open.p.sentAt + (open.p.stream ? APPEND_GAP_MS : EDIT_GAP_MS);
    if (!open.p.stream) {
      //  고쳐 쓰는 글 — 닫을 때 부를 것이 없다. 남은 글을 마저 싣고 닫은 것으로 적기만 한다.
      if (rest > 0 && room > 0 && !closing && now < ready) { waits.push(ready); return null; }
      if (rest > 0 && room > 0) { const to = cutAt(v.text, from, room); return { do: "part_add", index: open.index, to, add: v.text.slice(from, to), whole: partText(v.text, open.p.from, to) }; }
      return closing || room <= 0 ? { do: "part_seal", index: open.index } : null;
    }
    const old = now - open.p.startedAt >= STREAM_MAX_AGE_MS;
    if (closing || old || room <= 0) {
      const to = rest > 0 && !old && room > 0 ? cutAt(v.text, from, room) : from;
      return { do: "part_close", index: open.index, to, add: v.text.slice(from, to) + closerFor(v.text, to), status: closing ? "suspended" : "processing", final: false };
    }
    if (rest <= 0) { waits.push(open.p.startedAt + STREAM_MAX_AGE_MS); return null; }
    if (now < ready) { waits.push(ready); return null; }
    const to = cutAt(v.text, from, room);
    return { do: "part_add", index: open.index, to, add: v.text.slice(from, to), whole: partText(v.text, open.p.from, to) };
  }
  const at = skipEnd(v.text, from), next = v.text.slice(at);
  if (!next) return null;
  const stream = i.caps.stream && !closing;
  if (i.frozen && !stream) return null;
  //  다음 조각이나 끝이 이어서 연다.
  if (!closing && ((next.length < FIRST_PART_MIN && !next.includes("\n")) || (stream && letters(next) < HEAD_LETTERS_MIN))) return null;
  const to = cutAt(v.text, at, i.partMax);
  return { do: "part_post", from: at, to, text: stream ? openerFor(v.text, at) + v.text.slice(at, to) : partText(v.text, at, to), stream, final: false };
}

function finalText(i: PlanInput, text: string): Step | null {
  const s = i.shown;
  const status: SessionStatus = i.othersOpen ? "processing" : "active";
  if (!s.layout) {
    //  이어 붙일 수 있으면 이미 올린 글의 범위를 그대로 두고 마지막 열린 글부터 늘린다. 아니면 처음부터 다시 나눠 고쳐 쓴다.
    const clean = text.startsWith(s.text) && s.parts.every((p) => !p.unsure);
    if (!clean) return { do: "layout", layout: layoutOf(text, i.partMax), rewrite: true };
    const l = lastPart(s);
    const kept = s.parts.map((p) => ({ from: p.from, to: p.to }));
    if (l?.p.open) kept[l.index] = { from: l.p.from, to: Math.max(l.p.to, cutAt(text, l.p.from, i.partMax)) };
    const next = kept.length ? kept[kept.length - 1]!.to : 0;
    return { do: "layout", layout: [...kept, ...layoutOf(text, i.partMax, next)], rewrite: false };
  }
  for (let n = 0; n < s.layout.length; n++) {
    const want = s.layout[n]!, p = s.parts[n];
    if (!p) return { do: "part_post", from: want.from, to: want.to, text: partText(text, want.from, want.to), stream: false, final: true };
    if (p.final) continue;
    if (p.open && p.stream) {
      return s.rewrite
        ? { do: "part_close", index: n, to: p.to, add: "", status, final: false }
        : { do: "part_close", index: n, to: want.to, add: text.slice(p.to, want.to) + closerFor(text, want.to), status, final: true };
    }
    if (!s.rewrite && !p.unsure && p.from === want.from && p.to === want.to) return { do: "part_settle", index: n };
    return { do: "part_edit", index: n, from: want.from, to: want.to, text: partText(text, want.from, want.to) };
  }
  return s.parts.length > s.layout.length ? dropLast(s, status) : null;
}

/** 마지막 답 글을 걷는다 — 이어 쓰던 글이면 닫고 나서. */
function dropLast(s: Shown, status: SessionStatus): Step {
  const index = s.parts.length - 1, p = s.parts[index]!;
  return p.open && p.stream ? { do: "part_close", index, to: p.to, add: "", status, final: false } : { do: "part_remove", index };
}

function endStep(i: PlanInput, f: Finale): Step {
  const s = i.shown;
  if (i.promptsWaiting) return { do: "prompts" };
  if (f.kind === "answer") {
    const t = finalText(i, f.text);
    if (t) return t;
  } else if (f.kind === "private") {
    //  좁은 답 — 먼저 보인 부분 답변이 있으면 모두 걷는다.
    if (s.parts.length) return dropLast(s, i.othersOpen ? "processing" : "active");
    if (s.strays.length) return { do: "stray_remove", ref: s.strays[0]! };
    if (f.to !== null && s.privateTo < f.text.length) {
      const from = skipEnd(f.text, s.privateTo), upto = cutAt(f.text, from, i.partMax);
      return { do: "private_post", to: f.to, from, upto, text: partText(f.text, from, upto) };
    }
    if (!s.ended) return { do: "end_post", text: f.notice };
  } else {
    //  이어 쓰던 글을 모두 닫는다 — 닫으라는 말이 닿지 않아 앞의 글이 열려 있을 수도 있다.
    const open = s.parts.findIndex((p) => p.open && p.stream);
    if (open >= 0) return { do: "part_close", index: open, to: s.parts[open]!.to, add: "", status: i.othersOpen ? "processing" : "active", final: false };
    //  같은 조각이 두 번 붙었을 수 있는 글 — 보인 데까지로 고쳐 쓴다.
    const torn = s.parts.findIndex((p) => p.unsure);
    if (torn >= 0) { const p = s.parts[torn]!; return { do: "part_edit", index: torn, from: p.from, to: p.to, text: partText(s.text, p.from, p.to) }; }
    if (!s.ended) return f.keep && s.note ? { do: "end_note", text: f.text } : { do: "end_post", text: f.text };
  }
  if (s.note) return { do: "note_remove" };
  //  걸어 둔 표시는 그사이 기능이 꺼졌어도 풀어 본다 — 끝난 일이 «처리 중» 으로 남지 않게.
  if (!i.othersOpen && s.session && s.session.status !== "active") return { do: "session", status: "active" };
  return { do: "settled" };
}

/** (순수) 다음에 할 일 하나. 지금 할 것이 없으면 wait(깨울 때) 또는 settled(끝까지 보였다). */
export function plan(i: PlanInput): Step {
  const { view: v, shown: s, caps, now } = i;
  if (s.done) return i.promptsWaiting ? { do: "prompts" } : { do: "settled" };
  if (s.pending) return { do: "find", pending: s.pending };
  if (v.ended) return endStep(i, i.finale ?? { kind: "notice", text: "", keep: true });
  const waits: number[] = [now + SESSION_REFRESH_MS];
  const waiting = v.stage === "waiting";
  //  물음은 답 글을 닫은 뒤에 — 그래야 물음이 글 아래에 온다.
  const t = liveText(i, waits, waiting);
  if (waiting && t) return t;
  if (i.promptsWaiting) return { do: "prompts" };
  if (caps.session) {
    const want: SessionStatus = waiting ? "suspended" : "processing";
    if (!s.session || s.session.status !== want || now - s.session.at >= SESSION_REFRESH_MS) return { do: "session", status: want };
    waits.push(s.session.at + SESSION_REFRESH_MS);
  }
  const n = noteFor(i);
  if (n && now >= n.from) {
    if (!s.note) return { do: "note_post", text: n.text, stop: n.stop };
    if (s.note.text !== n.text || s.note.stop !== n.stop) {
      if (now >= s.note.at + NOTE_GAP_MS || v.stage === "cancelling") return { do: "note_edit", text: n.text, stop: n.stop };
      waits.push(s.note.at + NOTE_GAP_MS);
    }
  } else if (n) waits.push(n.from);
  else if (s.note) return { do: "note_remove" };
  if (t) return t;
  return { do: "wait", until: Math.min(...waits) };
}

/** 찾을 때 견줄 앞머리의 길이. */
const HEAD_MAX = 200;
// ── 한 일 적기 ───────────────────────────────────────────────────────────────────────────────
/** 새 글을 올리는 일인가 — 올리기 전에 pending 으로 적어 둔다(올렸는지 모르는 채 끊겨도 두 번 올리지 않게). */
export function pendingOf(step: Step, now: number): Pending | null {
  switch (step.do) {
    case "note_post": return { what: "note", at: now, head: step.text.slice(0, HEAD_MAX), from: 0, to: 0, stream: false, final: false };
    case "part_post": return { what: "part", at: now, head: step.text.slice(0, HEAD_MAX), from: step.from, to: step.to, stream: step.stream, final: step.final };
    case "end_post": return { what: "end", at: now, head: step.text.slice(0, HEAD_MAX), from: 0, to: 0, stream: false, final: true };
    case "private_post": return { what: "private", at: now, head: step.text.slice(0, HEAD_MAX), from: step.from, to: step.upto, stream: false, final: true };
    default: return null;
  }
}

/** 그 글에 무엇이 들어갔는지 모른다 — 끝에 전문으로 고쳐 쓴다. */
export const unsureAt = (s: Shown, index: number): Shown => ({ ...s, parts: s.parts.map((p, n) => (n === index ? { ...p, unsure: true, final: false } : p)) });
const partAt = (s: Shown, index: number, o: Partial<Part>): Shown => ({ ...s, parts: s.parts.map((p, n) => (n === index ? { ...p, ...o } : p)) });
/** 처리 중 표시가 어떻게 됐는지 모른다 — «걸려 있을 수 있다» 로 적는다: 도는 중이면 곧바로 다시 걸고, 끝나면 푼다. */
const MAYBE_ON: NonNullable<Shown["session"]> = { status: "processing", at: 0 };
/** (순수) 이어 쓰기의 답을 듣지 못했다 — 됐는지 알 수 없어 된 것으로 치되 모르는 글로 적는다(끝에 전문으로 고쳐 쓴다). 닫기였으면 함께 바꾸려던 표시도 모른다. */
export function unheard(s: Shown, view: RunView, finale: Finale | null, step: Extract<Step, { do: "part_add" | "part_close" }>, now: number): Shown {
  const next = unsureAt(applied(s, view, finale, step, now), step.index);
  return step.do === "part_close" ? { ...next, session: MAYBE_ON } : next;
}
/**
 * (순수) 메신저가 이미 닫은 글이라고 답했다(시간 상한 · 사람의 중단) — 보인 데까지만 닫힌 글로 두고, 남은 글은 다음 글이나 고쳐 쓰기로 잇는다.
 *  그때 처리 중 표시가 어떻게 됐는지도 모른다(시간 상한이면 풀리고, 사람이 중단했으면 그대로다).
 */
export const closedElsewhere = (s: Shown, index: number): Shown => ({ ...partAt(s, index, { open: false }), session: MAYBE_ON });
/** (순수) 닫힌 줄 알았는데 아직 이어 쓰는 중이라고 답했다 — 다시 닫는다. */
export const stillOpen = (s: Shown, index: number): Shown => partAt(s, index, { open: true, stream: true, final: false });

/** 올린 글을 고칠 수 없는 자리 — caps_off 에 적는 이름(PlanInput.frozen). */
export const NO_EDIT = "edit";
export interface FailureInput { step: Step; before: Shown; /** 부르기 전에 적어 둔 모습(marked) */ ahead: Shown; view: RunView; finale: Finale | null; kind: MessengerErrorKind; feature?: keyof Caps; code?: string; now: number }
export interface AfterFailure {
  shown: Shown;
  /** now — 곧바로 다음 걸음 · later — 간격을 두고 다시(afterMs 가 있으면 그만큼) · close — 더 할 수 있는 것이 없다 */
  next: "now" | "later" | "close";
  afterMs?: number;
  /** 이 실행에서 끌 기능 */
  off?: keyof Caps | typeof NO_EDIT;
  /** 좁은 답의 앞부분을 대화에서 걷지 못했다 — 관리자에게 알린다 */
  leftBehind?: true;
}
/** (순수) 메신저가 받지 않았다 — 무엇을 적고 어떻게 이어 가나. 받지 않은 것이 분명하면 «부르기 전» 의 표시를 거둔 before 에서 잇는다. */
export function afterFailure(i: FailureInput): AfterFailure {
  const { step, before, view, finale, kind, now } = i;
  const cleared: Shown = { ...before, pending: step.do === "find" ? before.pending : null };
  const skip = (): AfterFailure => ({ shown: applied(cleared, view, finale, step, now), next: "now" });
  const index = "index" in step ? step.index : null;
  const streaming = (step.do === "part_add" || step.do === "part_close") && before.parts[step.index]?.stream ? step : null;
  //  보이는 것이 조금 덜할 뿐 답에는 영향이 없는 일 — 도는 동안에는 잠깐 막혔다고 답을 붙잡지 않는다. 끝난 뒤의 마무리(표시 풀기 · 진행 글 걷기)는 답을 다 보인 다음이라 될 때까지 다시 한다:
  //   그만두면 «확인하고 있어요» 와 [중단] 단추가 영영 남는다. 좁은 답을 걷는 일도 여기 들지 않는다.
  const cosmetic = step.do === "note_edit" || step.do === "note_remove" || step.do === "session" || (step.do === "part_remove" && finale?.kind !== "private");
  if (cosmetic && (view.ended ? kind === "unsupported" : kind === "retry" || kind === "unknown")) return { ...skip(), ...(kind === "unsupported" && i.feature ? { off: i.feature } : {}) };
  switch (kind) {
    case "unsupported": return i.feature ? { shown: cleared, next: "now", off: i.feature } : { shown: cleared, next: "close" };
    case "retry": return { shown: cleared, next: "later" };
    //  새 글이면 «올리는 중» 을 남긴다 — 다음에 찾아본 뒤 다시 한다.
    case "unknown": return streaming ? { shown: unheard(cleared, view, finale, streaming, now), next: "now" } : { shown: i.ahead.pending ? i.ahead : cleared, next: "later" };
    case "closed": return index === null ? { shown: cleared, next: "close" } : { shown: closedElsewhere(cleared, index), next: "now" };
    case "streaming": return index === null ? { shown: cleared, next: "close" } : { shown: stillOpen(cleared, index), next: "later", afterMs: 1_000 };
    case "gone":
      //  사람이 그 글을 지웠다 — 다시 올리지 않는다.
      if (step.do === "note_edit" || step.do === "note_remove" || step.do === "end_note") return { shown: { ...cleared, note: null }, next: "now" };
      if (step.do === "part_remove" || step.do === "stray_remove") return skip();
      return index === null ? { shown: cleared, next: "close" } : { shown: partAt(cleared, index, { open: false, unsure: false, final: true }), next: "now" };
    case "refused":
      if (cosmetic) return skip();
      if (step.do === "part_remove" || step.do === "stray_remove") return { ...skip(), leftBehind: true };
      //  이어 쓰기를 더 받지 않는다 — 그 글은 거기서 닫고 이 실행은 대체 표시로 돈다.
      if (streaming) return { shown: partAt(cleared, streaming.index, { open: false, unsure: true }), next: "now", off: "stream" };
      //  올린 글을 고칠 수 없다(메신저의 고치기 제한) — 앞 글은 두고 답 전체를 새로 올린다. 답이 빠지는 것보다 겹치는 편이 낫다.
      if ((step.do === "part_edit" || step.do === "part_add") && i.code !== "channel_not_found") return { shown: { ...cleared, parts: [], strays: [...before.strays, ...before.parts.map((p) => p.ref)], text: "", layout: null, rewrite: false }, next: "now", off: NO_EDIT };
      return { shown: cleared, next: "close" };
  }
}

/**
 * (순수) 메신저를 부르기 전에 적어 둘 모습 — 부른 뒤 적기 전에 죽어도 같은 글을 두 번 올리거나 같은 조각을 두 번 붙인 채 끝나지 않게. 적을 것이 없으면 받은 그대로.
 *  새 글은 «올리는 중»(다음에 찾아본다), 이어 쓰기는 «모르는 글»(끝에 전문으로 고쳐 쓴다)로 적는다. 고쳐 쓰기 · 지우기는 다시 해도 같아 적지 않는다.
 */
export function marked(shown: Shown, step: Step, now: number): Shown {
  const fresh = pendingOf(step, now);
  if (fresh) return { ...shown, pending: fresh };
  return (step.do === "part_add" || step.do === "part_close") && step.add && shown.parts[step.index]?.stream ? unsureAt(shown, step.index) : shown;
}

/** (순수) 한 일을 적는다. ref 는 새로 올린 글의 자리. 순서 · 뜻은 plan 이 고른 그대로다. */
export function applied(shown: Shown, view: RunView, finale: Finale | null, step: Step, now: number, ref: string | null = null): Shown {
  const s: Shown = { ...shown, parts: shown.parts.map((p) => ({ ...p })) };
  const source = view.ended && finale?.kind === "answer" ? finale.text : view.text;
  const setPart = (n: number, o: Partial<Part>): void => { s.parts[n] = { ...s.parts[n]!, ...o }; };
  switch (step.do) {
    case "session": s.session = { status: step.status, at: now }; break;
    case "note_post": s.pending = null; s.note = { ref: ref!, text: step.text, stop: step.stop, at: now, born: now }; break;
    case "note_edit": s.note = { ...s.note!, text: step.text, stop: step.stop, at: now }; break;
    case "note_remove": s.note = null; break;
    case "part_post":
      s.pending = null;
      s.parts.push({ ref: ref!, from: step.from, to: step.to, open: step.stream || (!step.final && !view.ended), stream: step.stream, startedAt: now, sentAt: now, unsure: false, final: step.final });
      if (!s.rewrite) s.text = source.slice(0, step.to);
      //  이어 쓰기를 시작하면 메신저가 처리 중 표시도 함께 건다 — 끝에 풀어야 할 것으로 적어 둔다.
      if (step.stream) s.session = { status: "processing", at: now };
      break;
    case "part_add": setPart(step.index, { to: step.to, sentAt: now }); s.text = source.slice(0, step.to); break;
    case "part_close":
      //  무엇이 들어갔는지 모르는 글은 닫혔어도 맞춘 글이 아니다 — 전문으로 고쳐 쓴 뒤에 맞춘 글이 된다.
      setPart(step.index, { open: false, to: step.to, sentAt: now, final: step.final && !s.parts[step.index]!.unsure });
      if (step.add && !s.rewrite) s.text = source.slice(0, step.to);
      s.session = { status: step.status, at: now };
      break;
    case "part_edit": setPart(step.index, { from: step.from, to: step.to, open: false, unsure: false, final: true, sentAt: now }); break;
    case "part_remove": s.parts.splice(step.index, 1); if (!s.parts.length && !s.layout) s.text = ""; break;
    case "stray_remove": s.strays = s.strays.filter((x) => x !== step.ref); break;
    case "part_seal": setPart(step.index, { open: false }); break;
    case "part_settle": setPart(step.index, { open: false, final: true }); break;
    case "layout": s.layout = step.layout; s.rewrite = step.rewrite; break;
    case "private_post": s.pending = null; s.privateTo = step.upto; break;
    case "end_post": s.pending = null; s.ended = true; break;
    case "end_note": s.note = null; s.ended = true; break;
    default: break;
  }
  return s;
}

/** (순수) 찾아본 결과를 적는다 — 있으면 올린 것으로, 없으면 다시 올리게 비운다. */
export function found(shown: Shown, view: RunView, finale: Finale | null, ref: string | null, now: number): Shown {
  const p = shown.pending;
  if (!p) return shown;
  if (!ref) return { ...shown, pending: null };
  switch (p.what) {
    case "note": return { ...shown, pending: null, note: { ref, text: p.head, stop: false, at: now, born: p.at } };
    case "end": return { ...shown, pending: null, ended: true };
    case "private": return { ...shown, pending: null, privateTo: p.to };
    //  새 글은 «있거나 없거나» 둘 중 하나다 — 있으면 처음 보낸 글이 다 들어 있다. 부분 답변을 올리던 사이에 끝났으면 전문과 같은지 알 수 없어 고쳐 쓴다.
    case "part": {
      const s = applied(shown, view, finale, { do: "part_post", from: p.from, to: p.to, text: p.head, stream: p.stream, final: p.final }, now, ref);
      return view.ended && !p.final ? unsureAt(s, s.parts.length - 1) : s;
    }
  }
}
