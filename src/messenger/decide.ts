// 들어온 일 하나를 무엇으로 볼까(#6668) — 순수 판정. 새 요청 · 추가 지시 · 선택 · 승인 · 중단 · 기억만 · 이 대화의 일이 아님.
//  마지막 판단은 실행 코어(receive)가 한다. 여기서는 사람이 무엇을 하려 했는지만 고른다 — 자격 · 권한 · 실행 계정은 보지 않는다.
//
//  고르는 기준(사람 눈에 보이는 것과 같게):
//   · 도는 일이 보이는 스레드에 맡긴 사람이 쓴 글 = 그 일에 보태는 말. DM 에 새로 쓴 꼭대기 글 = 새 요청(앞 일이 돌고 있어도).
//   · 다른 사람이 부른 글 = 그 사람의 새 요청. 앞 사람의 일에 붙이지 않는다.
//   · 부르지 않은 글 = 맡긴 사람이 이어 쓴 것만 받는다. 나머지는 다음 요청의 앞 글로 적어 둔다.
import type { ApprovalChoice, ProgressStage } from "../agent-runtime/contract.js";
import { APPROVAL_LABEL, PRESS_ONLY, PRESS_THERE } from "./texts.js";
import type { Signal } from "./signal.js";

export interface OpenRun { runId: string; requesterExt: string; threadTs: string | null; stage: ProgressStage }
export interface OpenPrompt {
  token: string; runId: string; kind: "choice" | "approval"; threadTs: string | null;
  /** 단추에 적힌 차례 그대로. 승인이면 id 가 ApprovalChoice 다 */
  options: Array<{ id: string; label: string }>;
  multiple: boolean; allowText: boolean;
  /** 답할 수 있는 사람(메신저 식별자) */
  answerers: string[];
  /** 단추로만 받는다(본인 확인 카드) */
  pressOnly?: boolean;
  /** 이 대화가 아니라 1:1 로 따로 물었다 — 여기 쓴 글로는 받지 않는다 */
  away?: true;
}
export interface ConversationFacts {
  /** 이 자리에서 이미 시작한 대화인가 */
  known: boolean;
  /** 아직 끝나지 않은 실행 — 먼저 생긴 것부터 */
  open: OpenRun[];
  prompts: OpenPrompt[];
  /** 마지막으로 맡긴 사람과, 그 일이 끝난 때(ms). 없으면 null */
  last: { requesterExt: string; endedAt: number } | null;
}
export interface ConversationSettings {
  enabled: boolean;
  /** 라이블리에 가입하지 않은 같은 팀 사람의 요청도 넘긴다(기본 꺼짐 — 켜도 받을지는 에이전트의 요청 관계가 정한다) */
  colleagues: boolean;
  /** 부르지 않은 스레드 답글 — requester: 맡긴 사람이 이어 쓴 것은 받는다 · mention: 부른 글만 */
  thread_replies: "requester" | "mention";
}
export const DEFAULT_SETTINGS: ConversationSettings = { enabled: false, colleagues: false, thread_replies: "requester" };

export type Decision =
  | { do: "legacy" }
  | { do: "remember" }
  | { do: "reply"; text: string }
  | { do: "message" }
  | { do: "followup"; runId: string }
  | { do: "choice"; token: string; optionIds: string[]; text?: string }
  | { do: "approval"; token: string; choice: ApprovalChoice }
  | { do: "cancel"; runId: string };

/** 끝난 일에 부르지 않고 이어 쓴 글을 받아 주는 동안. 이 뒤에는 다시 불러야 한다. */
export const REPLY_WINDOW_MS = 24 * 3600_000;
export const NOTHING_RUNNING = "지금 하고 있는 일이 없어요.";

const STOP_WORDS: ReadonlySet<string> = new Set([
  "중단", "중단해", "중단해줘", "중단해주세요", "중지", "중지해", "중지해줘", "중지해주세요", "멈춰", "멈춰줘", "멈춰주세요",
  "그만", "그만해", "그만해줘", "그만해주세요", "스톱", "취소", "취소해", "취소해줘", "취소해주세요", "stop", "cancel",
]);
/** 글 전체가 중단하라는 말인가 — 문장 속의 «중단» 은 지시의 일부라 여기 걸리지 않는다. */
export function isStopText(text: string): boolean {
  const s = String(text ?? "").trim().toLowerCase().replace(/^[!/]+/, "").replace(/[\s.!~…]+$/u, "").replace(/\s+/g, "");
  return STOP_WORDS.has(s);
}

const plain = (s: string): string => String(s ?? "").trim().toLowerCase().replace(/\s+/g, " ").replace(/[.!]+$/, "");
/** 번호(1 · 2번 · «1, 3») 또는 단추 글자 그대로 — 고른 것의 차례(0부터). 고른 말이 아니면 null. */
export function parsePick(text: string, options: ReadonlyArray<{ label: string }>, multiple: boolean): number[] | null {
  const t = plain(text);
  if (!t) return null;
  const label = options.findIndex((o) => plain(o.label) === t);
  if (label >= 0) return [label];
  const words = t.split(/[\s,·/]+/).filter(Boolean);
  if (!words.length || (!multiple && words.length > 1)) return null;
  const picked: number[] = [];
  for (const w of words) {
    const m = /^(\d{1,2})(?:번|\)|\.)?$/.exec(w);
    const n = m ? Number(m[1]) - 1 : -1;
    if (n < 0 || n >= options.length) return null;
    if (!picked.includes(n)) picked.push(n);
  }
  return picked;
}

const APPROVAL_IDS: ReadonlySet<string> = new Set(["once", "conversation", "always", "deny"]);

/** 고른 차례 → 답. 승인은 하나만 고를 수 있다. 차례가 범위를 벗어나면 null. */
export function answerOf(p: OpenPrompt, picked: readonly number[], text?: string): Extract<Decision, { do: "choice" | "approval" }> | null {
  if (picked.some((n) => !Number.isInteger(n) || n < 0 || n >= p.options.length)) return null;
  const ids = picked.map((n) => p.options[n]!.id);
  if (p.kind === "approval") {
    return ids.length === 1 && APPROVAL_IDS.has(ids[0]!) ? { do: "approval", token: p.token, choice: ids[0] as ApprovalChoice } : null;
  }
  if (!ids.length && !(p.allowText && text?.trim())) return null;
  if (ids.length > 1 && !p.multiple) return null;
  return { do: "choice", token: p.token, optionIds: ids, ...(text?.trim() ? { text: text.trim() } : {}) };
}

/** 이 글이 답할 수 있는 걸린 물음 하나 — 스레드 안의 글은 그 스레드의 물음만, 꼭대기 글은 하나뿐일 때만. */
function promptFor(s: Extract<Signal, { kind: "post" }>, f: ConversationFacts): OpenPrompt | null {
  const mine = f.prompts.filter((p) => !p.away && p.answerers.includes(s.sender.externalId) && (s.place.root === null || p.threadTs === s.place.root));
  return mine.length === 1 ? mine[0]! : null;
}

/** 보태는 말이 갈 실행 — 이 스레드에 보이는, 이 사람이 맡긴 열린 일. 도는 것이 먼저다(없으면 가장 나중에 줄 선 것). */
function mineHere(s: Extract<Signal, { kind: "post" }>, f: ConversationFacts): OpenRun | null {
  if (s.place.root === null) return null;
  const mine = f.open.filter((r) => r.requesterExt === s.sender.externalId && r.threadTs === s.place.root);
  return mine.find((r) => r.stage !== "queued") ?? mine[mine.length - 1] ?? null;
}

/** 멈출 실행 — 그 스레드에서 도는 일. 꼭대기에 쓴 말이면 이 사람이 맡긴 일. 남의 일이어도 넘긴다(멈출 자격은 실행 코어가 본다). */
export function runToStop(f: ConversationFacts, threadTs: string | null, ext: string): OpenRun | null {
  const here = threadTs === null ? f.open.filter((r) => r.requesterExt === ext) : f.open.filter((r) => r.threadTs === threadTs);
  return here.find((r) => r.stage !== "queued") ?? here[0] ?? null;
}

/** 사람이 쓴 글 하나. */
export function decidePost(s: Extract<Signal, { kind: "post" }>, f: ConversationFacts, set: ConversationSettings, now: number): Decision {
  if (!s.called) {
    if (!f.known) return { do: "legacy" };
    const continuing = f.open.some((r) => r.requesterExt === s.sender.externalId && r.threadTs === s.place.root)
      || (f.open.length === 0 && f.last?.requesterExt === s.sender.externalId && now - f.last.endedAt < REPLY_WINDOW_MS);
    if (s.forOthers || set.thread_replies === "mention" || !continuing) return { do: "remember" };
  }
  if (isStopText(s.text) && !s.attachments.length) {
    const run = runToStop(f, s.place.root, s.sender.externalId);
    return run ? { do: "cancel", runId: run.runId } : { do: "reply", text: NOTHING_RUNNING };
  }
  const p = promptFor(s, f);
  if (p) {
    //  승인은 단추에 적힌 글자를 그대로 쓴 것만 받는다 — «1» 같은 짧은 말이 뜻하지 않게 허락이 되지 않게.
    const said = p.options.findIndex((o) => plain(o.label) === plain(s.text));
    //  지우기 같은 일은 «지우기» 라고 쓴 글을 허락으로 치지 않는다 — 다른 뜻으로 쓴 말일 수 있다. 그 일의 말로 바꾼 단추(지우기 · 공개하기)는 표시가 없어도 같다.
    const own = p.kind === "approval" && p.options.some((o) => o.label !== APPROVAL_LABEL[o.id as ApprovalChoice]);
    if ((p.pressOnly || own) && said >= 0) return { do: "reply", text: PRESS_ONLY };
    const picked = p.kind === "approval" ? (said >= 0 ? [said] : null) : parsePick(s.text, p.options, p.multiple);
    const a = picked ? answerOf(p, picked) : p.kind === "choice" && p.allowText ? answerOf(p, [], s.text) : null;
    if (a) return a;
  }
  //  따로 물은 것에 단추의 말을 여기 썼다 — 허락으로 치지도, 실행에 보태지도 않고 어디를 누르면 되는지 말한다.
  else if (f.prompts.some((x) => x.away && x.threadTs === s.place.root && x.answerers.includes(s.sender.externalId) && x.options.some((o) => plain(o.label) === plain(s.text)))) return { do: "reply", text: PRESS_THERE };
  const run = mineHere(s, f);
  return run ? { do: "followup", runId: run.runId } : { do: "message" };
}
