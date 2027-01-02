// 대화 기록 변환 (#6520) — 한 하네스의 대화 파일을 **다른 하네스가 제 대화로 이어 여는 파일**로 바꾼다. 파일을 읽고 쓰지 않는다(순수).
//
//  ── 왜 ──
//  종전 «다른 AI 로 전환» 은 화면이 읽은 최근 문답을 16,000자까지 잘라 새 세션의 첫 지시에 넣었다. 도구 결과가 빠지고, 마지막 문답 하나가
//   한도를 넘으면 맥락이 통째로 비었다. 원래 AI 가 꺼졌으면 아예 전환할 수 없었다(원준 2026-12-24 «코덱스 토큰이 다 떨어져 클로드로 옮기고
//   싶은데 이전 코덱스는 이미 죽었고 맥락이 유실되는 게 싫다»).
//  대화 파일은 AI 가 꺼져도 디스크에 남는다. 그 파일을 옮겨 갈 AI 의 형식으로 바꿔 두고 `claude --resume` · `codex resume` 으로 열면,
//   옮겨 간 AI 에게 이전 대화는 «전해 들은 요약» 이 아니라 **제 대화 기록**이다. 원래 AI 를 한 번도 부르지 않는다 — 한도가 끝났어도 된다.
//
//  ── 길 ──
//   원본 줄 → 어댑터 parse(공통 ChatLine) → collectItems(옮길 것만) → fitItems(양 맞추기) → toClaudeTranscript | toCodexRollout
//   읽기는 어댑터가 있는 하네스 전부, 쓰기는 형식을 실측한 둘(CONVERT_TARGETS)이다.
//
//  ── 넘기는 것과 못 넘기는 것 ──
//   넘긴다: 사람 말 · AI 답 · 도구 호출(이름과 입력) · 도구 결과(성패 포함) · 순서와 시각.
//   못 넘긴다: 생각(codex 는 암호문이고 claude 는 서명이 그 모델의 것이다) · 이미지 바이트(자리만 표시) · 도는 중이던 프로그램.
//
//  ── 양 맞추기 ──
//   통째로 옮기면 긴 대화는 첫 답도 못 한다 — 2026-12-16 codex 자체 가져오기로 옮긴 10.5MB 대화가 `context_window_exceeded` 로 두 번 멈췄다
//   (지식 claude-to-codex-session-handoff). 그래서 예산 안에 들 때까지 **오래된 도구 결과부터** 줄인다. 사람 말은 맨 나중이다.
//   줄인 것은 어디서 다시 읽는지(원본 파일 경로)를 마지막 안내에 적는다.
import crypto from "node:crypto";
import type { ChatLine } from "./chat-line.js";
import { INJECTED_RE } from "../terminal-transcript.js";

/** 이 하네스의 형식으로 **쓸 수** 있다(실측한 것만). */
export const CONVERT_TARGETS: readonly string[] = ["claude", "codex"];
export const canConvertTo = (harness: string): boolean => CONVERT_TARGETS.includes(harness);

/**
 * 옮긴 대화가 차지할 토큰 상한(어림값). 새 AI 는 여기에 제 지침·도구 설명·조직 맥락(실측 4~5만)을 더 얹는다 — 20만 창에서 첫 답과
 *  이어지는 일이 들어갈 자리를 남긴 값이다. 크게 잡으면 전환 직후 첫 턴의 사용량도 그만큼 는다.
 */
export const CONVERT_BUDGET_TOKENS = 110_000;

export type ConvertItem =
  | { k: "user"; ts: string; text: string }
  | { k: "ai"; ts: string; text: string }
  | { k: "call"; ts: string; id: string; name: string; input: unknown }
  | { k: "result"; ts: string; id: string; text: string; error: boolean };

/** 한 항목이 처음부터 넘지 못하는 길이(글자) — 읽으면서 자른다(수십 MB 기록을 메모리에 다 들지 않게). */
const CAP = { user: 40_000, ai: 24_000, input: 8_000, result: 12_000 } as const;
/** 줄일 때의 길이. */
const SHORT = { user: 2_000, ai: 600, input: 300, result: 500 } as const;
/** 마지막 이만큼의 항목은 오래된 것을 다 줄인 뒤에야 건드린다 — 이어서 할 일이 여기 있다. */
const RECENT_ITEMS = 60;

/** 앞뒤를 남기고 가운데를 줄인다 — 붙여넣은 글 아래에 지시가 있는 일이 많아 꼬리도 남긴다(chat-line clipEnds 와 같은 이유). */
export function clipMiddle(s: string, max: number): string {
  if (s.length <= max) return s;
  const head = Math.floor(max * 0.6), tail = Math.max(0, max - head);
  return `${wellFormed(s.slice(0, head))}\n…(가운데 ${s.length - head - tail}자 줄임)…\n${wellFormed(s.slice(s.length - tail))}`;
}
/** 서로게이트 쌍을 가른 자리의 반쪽 글자를 떼어 낸다 — 반쪽이 남으면 모델 API 가 그 요청을 거절한다. */
const wellFormed = (s: string): string => s.replace(/^[\uDC00-\uDFFF]/, "").replace(/[\uD800-\uDBFF]$/, "");

/** 토큰 어림 — 한글은 글자당 약 1, 영문·코드는 약 3.5자당 1로 본다. 모자라게 세면 새 AI 가 첫 답을 못 하므로 넉넉히 센다. */
export function estimateTokens(s: string): number {
  let wide = 0;
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) > 0x7f) wide++;
  return Math.ceil(wide + (s.length - wide) / 3.5);
}

// ── ① 옮길 것만 모으기 ────────────────────────────────────────────────────────────────

/** 하네스·훅이 사람 자리에 끼워 넣은 글을 뗀다 — 새 AI 의 세션에는 제 지침과 훅이 따로 들어온다(옛것을 옮기면 두 벌이 된다). */
function humanText(raw: string): string {
  const t = raw.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").trim();
  //  빗금 명령(/model · /compact …)의 기록 줄과 그 출력 — 대화가 아니다.
  if (/^<(command-name|command-message|command-args|local-command-[a-z]+|task-notification)>/.test(t)) return "";
  return t;
}

const textOf = (content: unknown): string => {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((b) => (b?.type === "text" ? String(b.text ?? "") : b?.type === "image" ? "[이미지]" : "")).filter(Boolean).join("\n");
};

/** 도구 입력을 길이 안에 넣는다 — 값 하나가 길면 그 값만 줄여 나머지 칸(파일 경로 등)을 살린다. */
function capInput(input: unknown, max: number): unknown {
  const size = (v: unknown): number => (typeof v === "string" ? v.length : (JSON.stringify(v) ?? "").length);
  if (size(input) <= max) return input;
  if (typeof input === "string") return clipMiddle(input, max);
  if (!input || typeof input !== "object" || Array.isArray(input)) return clipMiddle(JSON.stringify(input) ?? "", max);
  const entries = Object.entries(input as Record<string, unknown>);
  const each = Math.max(80, Math.floor(max / Math.max(1, entries.length)));
  return Object.fromEntries(entries.slice(0, 40).map(([k, v]) => [k, size(v) <= each ? v : clipMiddle(typeof v === "string" ? v : JSON.stringify(v) ?? "", each)]));
}

/**
 * 공통 줄에서 옮길 것만 뽑는다. 큰 기록은 창마다 불러 이어 붙인다(상태가 없다).
 *  버리는 것: 주입(isMeta) · 곁가지(isSidechain) · 하네스가 만든 압축 요약(원문이 앞에 그대로 있다) · 생각 ·
 *   «한도에 닿았습니다» 같은 하네스의 오류 줄(isApiErrorMessage — 새 AI 가 제 한도로 읽는다).
 */
export function collectItems(lines: readonly ChatLine[], agentChange = false): ConvertItem[] {
  const out: ConvertItem[] = [];
  const say = (k: "user" | "ai", ts: string, text: string): void => {
    const value = text.trim();
    if (!value) return;
    // 담당이 바뀌면 대화창에서 숨기는 자동 지시·알림과 하네스가 사용자 줄에 쓴 지시를 넘기지 않는다.
    if (agentChange && k === "user" && (INJECTED_RE.test(value) ||
      /^(#\s*AGENTS\.md instructions\b|<(?:environment_context|recommended_plugins|permissions instructions|skills_instructions)>)/i.test(value))) return;
    // 담당 변경은 화면의 문답을 옮긴다. 도구·내부 기록은 제외하고 각 발화는 그대로 둔다.
    out.push({ k, ts, text: agentChange ? value : clipMiddle(value, CAP[k]) });
  };
  for (const line of lines) {
    const o = line as any;
    if (!o || typeof o !== "object" || o.isSidechain === true || o.isMeta === true || o.isCompactSummary === true) continue;
    const ts = String(o.timestamp || "");
    if (agentChange && (o.type === "user" || o.type === "attachment") &&
        (o.origin?.kind && o.origin.kind !== "human" || o.turnOrigin && o.turnOrigin !== "human" ||
         o.promptSource === "system" || o.attachment?.origin?.kind && o.attachment.origin.kind !== "human")) continue;
    if (o.type === "attachment") {                                  // claude — 일하는 중에 사람이 친 말은 이 줄로만 남는다(chat-line thinQueued)
      const a = o.attachment;
      if (a?.type === "queued_command" && a.isMeta !== true && (a.commandMode === undefined || a.commandMode === "prompt")) say("user", ts, humanText(textOf(a.prompt)));
      continue;
    }
    if (agentChange && o.message?.role && o.message.role !== o.type) continue;
    const content = o.message?.content;
    if (o.type === "user") {
      if (typeof content === "string") { say("user", ts, humanText(content)); continue; }
      if (!Array.isArray(content)) continue;
      for (const b of content) {
        if (agentChange || b?.type !== "tool_result") continue;
        out.push({ k: "result", ts, id: String(b.tool_use_id ?? ""), text: clipMiddle(textOf(b.content), CAP.result), error: b.is_error === true });
      }
      say("user", ts, humanText(textOf(content.filter((b: any) => b?.type !== "tool_result"))));
    } else if (o.type === "assistant" && o.isApiErrorMessage !== true) {
      if (typeof content === "string") { say("ai", ts, content); continue; }
      if (!Array.isArray(content)) continue;
      for (const b of content) {
        if (b?.type === "text") say("ai", ts, String(b.text ?? ""));
        else if (!agentChange && b?.type === "tool_use") out.push({ k: "call", ts, id: String(b.id ?? ""), name: String(b.name || "tool"), input: capInput(b.input ?? {}, CAP.input) });
      }
    }
  }
  return out;
}

export const NO_RESULT = "(이 도구의 결과는 기록에 남지 않았습니다 — 끝났는지 직접 확인하세요.)";

/**
 * 호출 바로 뒤에 그 결과가 오게 세운다. 모델 API 는 호출마다 결과가 짝지어 있어야 받는다 — 원본은 여러 호출이 겹쳐 돌면 순서가 섞이고,
 *  일하다 죽은 세션은 마지막 호출에 결과가 없다. 결과가 없는 호출에는 «없다» 고 적은 결과를 붙인다(끝났다고 믿지 않게).
 */
export function pairItems(items: readonly ConvertItem[]): { items: ConvertItem[]; openCalls: number } {
  const results = new Map<string, Extract<ConvertItem, { k: "result" }>>();
  for (const it of items) if (it.k === "result" && it.id && !results.has(it.id)) results.set(it.id, it);
  const seen = new Set<string>();
  const out: ConvertItem[] = [];
  let openCalls = 0;
  for (const it of items) {
    if (it.k === "result") continue;
    if (it.k !== "call") { out.push(it); continue; }
    if (!it.id || seen.has(it.id)) continue;                         // 같은 호출이 두 번 적힌 기록 — 번호가 겹치면 API 가 거절한다
    seen.add(it.id);
    const r = results.get(it.id);
    if (!r) openCalls++;
    out.push(it, r ?? { k: "result", ts: it.ts, id: it.id, text: NO_RESULT, error: true });
  }
  return { items: out, openCalls };
}

// ── ② 양 맞추기 ───────────────────────────────────────────────────────────────────────

const itemText = (it: ConvertItem): string => (it.k === "call" ? `${it.name} ${typeof it.input === "string" ? it.input : JSON.stringify(it.input) ?? ""}` : it.text);
const cost = (it: ConvertItem): number => estimateTokens(itemText(it)) + 12;   // 12 = 역할·번호 같은 겉껍질

export interface FitReport {
  tokens: number;
  /** 본문을 줄인 도구 호출·결과 수. */
  toolsClipped: number;
  /** 통째로 뺀 도구 호출 수(결과도 함께). */
  toolsDropped: number;
  /** 줄이거나 뺀 사람 말·AI 답 수. */
  saysCut: number;
  /** 그중 통째로 뺀 수 — 0 이 아니면 옮긴 기록만으로는 대화가 다 보이지 않는다. */
  saysDropped: number;
}

/**
 * 예산 안에 들 때까지 줄인다 — 아래에 적힌 차례대로, 한 칸 안에서는 오래된 것부터.
 *  사람 말은 어느 쪽이든 맨 나중이다: 최근 도구 결과가 커서 자리가 모자라도 옛 지시를 버리기 전에 그 결과부터 줄인다.
 */
export function fitItems(items: readonly ConvertItem[], budget = CONVERT_BUDGET_TOKENS): { items: ConvertItem[]; report: FitReport } {
  const list: Array<ConvertItem | null> = [...items];
  let total = 0;
  for (const it of items) total += cost(it);
  const clipped = new Set<string>(), dropped = new Set<string>();
  const cut = new Set<number>(); let gone = 0;
  const put = (i: number, next: ConvertItem | null): void => {
    const before = list[i];
    total += (next ? cost(next) : 0) - (before ? cost(before) : 0);
    list[i] = next;
  };
  type Step = (it: ConvertItem, i: number) => void;
  const clipResult: Step = (it, i) => { if (it.k === "result" && it.text.length > SHORT.result) { put(i, { ...it, text: clipMiddle(it.text, SHORT.result) }); clipped.add(it.id); } };
  const clipInput: Step = (it, i) => {
    if (it.k !== "call") return;
    const input = capInput(it.input, SHORT.input);
    if (input !== it.input) { put(i, { ...it, input }); clipped.add(it.id); }
  };
  const dropTool: Step = (it, i) => { if (it.k === "call" || it.k === "result") { put(i, null); dropped.add(it.id); } };
  const clipSay = (k: "ai" | "user"): Step => (it, i) => { if (it.k === k && it.text.length > SHORT[k]) { put(i, { ...it, text: clipMiddle(it.text, SHORT[k]) }); cut.add(i); } };
  const dropSay = (k: "ai" | "user"): Step => (it, i) => { if (it.k === k) { put(i, null); cut.add(i); gone++; } };
  const sweep = (from: number, to: number, step: Step): void => {
    for (let i = from; i < to; i++) {
      const it = list[i];
      if (!it) continue;
      //  호출을 빼면 바로 뒤의 짝도 함께 빼야 한다 — 짝 사이에서 멈추지 않는다(멈추면 결과 없는 호출이 남아 API 가 거절한다).
      if (total <= budget && !(it.k === "result" && dropped.has(it.id))) return;
      step(it, i);
    }
  };
  //  경계가 호출과 결과 사이에 떨어지면 한 칸 당긴다(짝을 가르지 않게).
  let edge = Math.max(0, list.length - RECENT_ITEMS);
  if (edge > 0 && list[edge]?.k === "result") edge--;
  const old = (step: Step): void => sweep(0, edge, step), recent = (step: Step): void => sweep(edge, list.length, step);
  for (const step of [clipResult, clipInput, dropTool, clipSay("ai")]) old(step);
  for (const step of [clipResult, clipInput]) recent(step);
  old(clipSay("user")); old(dropSay("ai"));
  for (const step of [dropTool, clipSay("ai"), clipSay("user")]) recent(step);
  old(dropSay("user"));
  for (const step of [dropSay("ai"), dropSay("user")]) recent(step);
  for (const id of dropped) clipped.delete(id);
  return { items: list.filter((x): x is ConvertItem => !!x), report: { tokens: total, toolsClipped: clipped.size, toolsDropped: dropped.size, saysCut: cut.size, saysDropped: gone } };
}

// ── ③ 새 AI 에게 주는 안내 ───────────────────────────────────────────────────────────────

export interface ConvertNote {
  fromLabel: string;
  toLabel: string;
  /** 원본 대화 파일 — 새 AI 가 같은 컴퓨터·같은 계정으로 읽을 수 있을 때만 준다. */
  sourceFile?: string | null;
  /** 이미 한 번 옮긴 대화면 그보다 앞의 원본들(오래된 순) — sourceFile 자체가 줄어든 사본일 수 있다. */
  earlierFiles?: readonly string[];
  report: FitReport;
  /** 결과 없이 끝난 호출이 있나(일하다 멈췄다). */
  openCalls: number;
  /** 마지막 사람 말에 답이 없나. */
  unanswered: boolean;
  /** 원본이 너무 커서 읽지 않은 앞부분(바이트). */
  skippedBytes?: number;
}

/** 그 안내의 머리글. 여기서 앞 AI 의 일은 끝났고 새 AI 는 다음 말을 기다린다 — 꺼진 세션이 하던 일이 있었나 볼 때 이 글로 알아본다(transfer-artifacts unfinishedIn, #6827). */
export const SWITCH_NOTE = "[라이블리 — AI 전환]";
/** 기록 끝에 붙는 안내 — 사람 화면에는 안 보인다(claude 는 isMeta · codex 는 developer 채널). */
export function convertNote(n: ConvertNote): string {
  const cut = [
    n.report.toolsClipped ? `도구 ${n.report.toolsClipped}건의 입력·결과를 줄였습니다` : "",
    n.report.toolsDropped ? `오래된 도구 ${n.report.toolsDropped}건을 뺐습니다` : "",
    n.report.saysCut ? `오래된 말 ${n.report.saysCut}건을 줄이거나 뺐습니다` : "",
  ].filter(Boolean);
  return [
    SWITCH_NOTE,
    `여기까지는 같은 세션에서 ${n.fromLabel}가 진행한 대화입니다. 사용자가 AI 를 바꿔 지금부터 ${n.toLabel}인 당신이 이어서 맡습니다. 작업 폴더와 프로젝트는 그대로입니다.`,
    `- 위 기록의 도구 이름과 입력 형식은 ${n.fromLabel}의 것입니다. 지금 당신에게 있는 도구만 부르세요.`,
    "- 이미 끝낸 일을 다시 하지 마세요. 배포·발송·결제·삭제처럼 되돌리기 어려운 일은 결과부터 확인하세요.",
    "- 파일은 기록 뒤에 바뀌었을 수 있습니다. 고치기 전에 다시 읽으세요.",
    n.openCalls ? "- 마지막 작업은 결과가 기록되기 전에 멈췄습니다. 어디까지 됐는지 확인한 뒤 이어가세요." : "",
    n.unanswered ? "- 사용자의 마지막 말에는 아직 답하지 않았습니다." : "",
    n.skippedBytes ? `- 원본 기록이 커서 앞부분 ${Math.ceil(n.skippedBytes / 1048576)}MB 는 옮기지 않았습니다.` : "",
    cut.length ? `- 길이를 맞추려고 ${cut.join(", ")}.` : "",
    n.sourceFile ? `- 줄이지 않은 원본 기록은 ${n.sourceFile} 에 있습니다(한 줄에 JSON 하나). 빠진 내용이 필요하면 추측하지 말고 여기서 찾아 읽으세요.` : "",
    n.sourceFile && n.earlierFiles?.length ? `- 이 세션은 전에도 AI 를 바꿨습니다. 그 앞의 원본 기록: ${n.earlierFiles.join(" , ")}` : "",
    "사용자의 다음 말을 기다리세요. 전환했다는 설명은 하지 않아도 됩니다.",
  ].filter(Boolean).join("\n");
}

// ── ④ 쓰기 ─────────────────────────────────────────────────────────────────────────────

export interface WriteOpts { convId: string; cwd: string; note: string; now?: Date }

/** 도구 이름 · 호출 번호 — 두 API 가 함께 받는 글자만 남긴다(codex 의 `server.tool` 같은 이름은 거절된다). */
const apiName = (s: string): string => s.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64) || "tool";
const apiIds = (): ((id: string) => string) => {
  const used = new Map<string, string>(), taken = new Set<string>();
  return (id) => {
    const have = used.get(id); if (have) return have;
    let v = id.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 60) || "call";
    while (taken.has(v)) v = `${v.slice(0, 50)}_${taken.size}`;
    used.set(id, v); taken.add(v);
    return v;
  };
};
/** 시각은 뒤로 가지 않게 — 화면과 하네스가 줄의 시각으로 순서를 읽는다. 시각을 모르는 줄은 앞줄의 것을 쓴다. */
const clock = (now: Date): ((ts: string) => string) => {
  let last = 0;
  return (ts) => {
    const ms = Date.parse(ts);
    last = Math.max(last, Number.isFinite(ms) ? ms : last || now.getTime());
    return new Date(last).toISOString();
  };
};

/** 이 형식을 실측한 Claude Code 판 — 줄마다 적는 version 칸에 쓴다. */
export const CLAUDE_FORMAT_VERSION = "2.1.358";

/**
 * Claude Code 대화 파일(`<대화 id>.jsonl`). 줄은 parentUuid 로 앞줄을 가리키는 사슬이고, `--resume` 은 마지막 줄에서 거슬러 올라간다.
 *  모델 이름은 «<synthetic>» 이다 — 하네스가 스스로 만든 줄에 쓰는 이름이라, 옮긴 답을 특정 Claude 모델이 한 것처럼 적지 않는다.
 *  usage 는 0 이다 — 이 줄들은 여기서 토큰을 쓰지 않았다(어림값을 적으면 쓴 양으로 읽힌다).
 */
export function toClaudeTranscript(items: readonly ConvertItem[], o: WriteOpts): string {
  const at = clock(o.now ?? new Date()), idOf = apiIds();
  const out: Record<string, unknown>[] = [];
  let parent: string | null = null;
  const push = (type: "user" | "assistant", ts: string, message: Record<string, unknown>, extra: Record<string, unknown> = {}): void => {
    const uuid = crypto.randomUUID();
    out.push({
      parentUuid: parent, isSidechain: false, userType: "external", entrypoint: "cli", cwd: o.cwd, sessionId: o.convId,
      version: CLAUDE_FORMAT_VERSION, gitBranch: "", type, message, uuid, timestamp: at(ts), ...extra,
    });
    parent = uuid;
  };
  const ai = (ts: string, block: Record<string, unknown>, stop: string): void => push("assistant", ts, {
    id: `msg_lively_${crypto.randomBytes(10).toString("hex")}`, type: "message", role: "assistant", model: "<synthetic>", content: [block],
    stop_reason: stop, stop_sequence: null,
    usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
  });
  //  대화는 사람 말로 시작해야 한다(API 규칙) — 앞이 잘렸으면 그렇다고 적는다.
  if (items.length && items[0].k !== "user") push("user", items[0].ts, { role: "user", content: "(이전 대화의 앞부분은 생략했습니다.)" }, { isMeta: true });
  for (const it of items) {
    if (it.k === "user") push("user", it.ts, { role: "user", content: it.text });
    else if (it.k === "ai") ai(it.ts, { type: "text", text: it.text }, "end_turn");
    else if (it.k === "call") {
      const input = it.input && typeof it.input === "object" && !Array.isArray(it.input) ? it.input : { input: it.input };
      ai(it.ts, { type: "tool_use", id: idOf(it.id), name: apiName(it.name), input }, "tool_use");
    } else {
      const content = it.text.trim() ? it.text : "(출력 없음)";
      push("user", it.ts, { role: "user", content: [{ type: "tool_result", tool_use_id: idOf(it.id), content, ...(it.error ? { is_error: true } : {}) }] });
    }
  }
  if (o.note) push("user", (o.now ?? new Date()).toISOString(), { role: "user", content: o.note }, { isMeta: true });
  return out.map((l) => JSON.stringify(l)).join("\n") + "\n";
}

/** codex 대화 id 는 시각이 앞에 오는 UUIDv7 이다(목록이 이 순서로 선다). */
export function uuidV7(now = Date.now()): string {
  const b = crypto.randomBytes(16);
  b.writeUIntBE(now, 0, 6);
  b[6] = (b[6] & 0x0f) | 0x70;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/**
 * Codex 대화 파일(rollout). 뼈대(session_meta · 턴 시작과 끝 · user_message 와 agent_message 짝)는 Codex 가 제 가져오기
 *  (`externalAgentConfig/import`, 0.178.0)로 쓰는 파일과 같다. 다른 점 하나: 가져오기는 도구 호출을 **글로** 적는데 여기서는 제 형식
 *  (function_call · function_call_output)으로 적는다 — 화면이 도구로 그리고, 다시 claude 로 돌아갈 때 구조가 남는다.
 *  cli_version 은 0.0.0 이다: 어느 판이 이어 열지 모른다. 상단 모델 선택기는 판이 낮으면 «이어 열기» 로 바꾸는데, 그 길은 모든 판에서 맞는다
 *  (codex-runtime-switch 머리말).
 */
export function toCodexRollout(items: readonly ConvertItem[], o: WriteOpts): string {
  const now = o.now ?? new Date();
  const at = clock(now), idOf = apiIds();
  const out: string[] = [];
  const line = (ts: string, type: string, payload: Record<string, unknown>): void => { out.push(JSON.stringify({ timestamp: ts, type, payload })); };
  const born = now.toISOString();
  line(born, "session_meta", { session_id: o.convId, id: o.convId, timestamp: born, cwd: o.cwd, originator: "lively", cli_version: "0.0.0", source: "cli", model_provider: "openai" });
  const secs = (ts: string): number => Math.floor(Date.parse(ts) / 1000);
  let turn = 0, started = "", last = born, tokens = 0;
  const begin = (ts: string): void => { turn++; started = ts; line(ts, "event_msg", { type: "task_started", turn_id: `lively-handoff-${turn}`, started_at: secs(ts), model_context_window: null, collaboration_mode_kind: "default" }); };
  const end = (): void => { if (started) line(last, "event_msg", { type: "task_complete", turn_id: `lively-handoff-${turn}`, last_agent_message: null, started_at: secs(started), completed_at: secs(last) }); started = ""; };
  for (const it of items) {
    const ts = at(it.ts);
    tokens += cost(it);
    if (it.k === "user") {
      end(); begin(ts);
      //  둘 다 적는다 — response_item 은 모델이 읽고, user_message 는 codex 화면이 그린다(parseCodex 는 연달아 온 같은 말을 한 번만 센다).
      line(ts, "response_item", { type: "message", role: "user", content: [{ type: "input_text", text: it.text }] });
      line(ts, "event_msg", { type: "user_message", message: it.text, local_images: [], text_elements: [] });
    } else {
      if (!started) begin(ts);
      if (it.k === "ai") {
        line(ts, "event_msg", { type: "agent_message", message: it.text, phase: null, memory_citation: null });
        line(ts, "response_item", { type: "message", role: "assistant", content: [{ type: "output_text", text: it.text }] });
      } else if (it.k === "call") {
        line(ts, "response_item", { type: "function_call", name: apiName(it.name), arguments: JSON.stringify(typeof it.input === "string" ? { input: it.input } : it.input ?? {}), call_id: idOf(it.id) });
      } else {
        line(ts, "response_item", { type: "function_call_output", call_id: idOf(it.id), output: `${it.error ? "[실패] " : ""}${it.text.trim() ? it.text : "(출력 없음)"}` });
      }
    }
    last = ts;
  }
  if (o.note) line(born, "response_item", { type: "message", role: "developer", content: [{ type: "input_text", text: o.note }] });
  const usage = { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0, reasoning_output_tokens: 0, total_tokens: tokens };
  line(born, "event_msg", { type: "token_count", info: { total_token_usage: usage, last_token_usage: usage, model_context_window: null }, rate_limits: null });
  end();
  return out.join("\n") + "\n";
}

// ── 한 번에 ─────────────────────────────────────────────────────────────────────────────

export interface Converted { convId: string; body: string; report: FitReport; items: number; says: number; openCalls: number; unanswered: boolean }

/** 모은 항목 → 옮겨 갈 하네스의 대화 파일. 옮길 말이 한마디도 없으면 null(빈 대화를 «이어졌다» 고 말하지 않게 부르는 쪽이 멈춘다). */
export function convertItems(raw: readonly ConvertItem[], o: {
  to: string; fromLabel: string; toLabel: string; cwd: string; agentChange?: boolean; sourceFile?: string | null; earlierFiles?: readonly string[]; skippedBytes?: number; budget?: number; now?: Date; convId?: string;
}): Converted | null {
  if (!canConvertTo(o.to)) throw new Error(`대화 기록을 ${o.to} 형식으로 쓸 수 없습니다`);
  // 새 담당은 대화창에 보이던 문답만 이어받는다. 같은 담당의 하네스 전환에서는 기존 도구 기록을 보존한다.
  const paired = pairItems(o.agentChange ? raw.filter(it => it.k === "user" || it.k === "ai") : raw);
  // 새 담당의 대화 파일은 화면에서도 과거 문답을 대신한다. 실행 도구 전환용 축약을 적용하지 않는다.
  if (o.agentChange && o.skippedBytes) throw new Error("대화 일부만 읽어 담당을 변경할 수 없습니다.");
  const fit = fitItems(paired.items, o.agentChange ? Infinity : o.budget);
  const says = fit.items.filter((x) => x.k === "user" || x.k === "ai").length;
  if (!says) return null;
  const lastUser = paired.items.reduce((a, it, i) => (it.k === "user" ? i : a), -1);
  const unanswered = lastUser >= 0 && !paired.items.slice(lastUser + 1).some((it) => it.k === "ai");
  const note = o.agentChange ? "" : convertNote({ fromLabel: o.fromLabel, toLabel: o.toLabel, sourceFile: o.sourceFile, earlierFiles: o.earlierFiles, skippedBytes: o.skippedBytes, report: fit.report, openCalls: paired.openCalls, unanswered });
  const convId = o.convId ?? (o.to === "codex" ? uuidV7(o.now?.getTime()) : crypto.randomUUID());
  const w: WriteOpts = { convId, cwd: o.cwd, note, now: o.now };
  return { convId, body: o.to === "codex" ? toCodexRollout(fit.items, w) : toClaudeTranscript(fit.items, w), report: fit.report, items: fit.items.length, says, openCalls: paired.openCalls, unanswered };
}
