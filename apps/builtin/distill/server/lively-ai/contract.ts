// 라이블리 AI(우리 계정 서버)와 주고받는 글의 모양(#6128). 전문은 지식 distill-lively-ai-contract-6128 이고, 예시는 fixtures/distill-step.v1.json 이다.
//  우리 서버의 답도 그대로 믿지 않는다. 모양이 어긋난 글과 이 배치에 없는 자료 번호는 저장까지 가지 않는다.

export const LIMITS = {
  /** 한 배치에 싣는 자료 수와 본문 글자 합계(앞글 포함). */
  sources: 200, chars: 300_000,
  /** 자료 하나의 본문. */
  sourceChars: 200_000,
  requestBytes: 16 * 1024 * 1024, stateChars: 1024 * 1024, asks: 12,
  steps: 40, runMs: 30 * 60_000,
  /** 한 걸음을 기다리는 시간과, 아무것도 오지 않을 때 끊긴 것으로 보는 시간. */
  stepMs: 3 * 60_000, idleMs: 30_000,
  /** 물음에 답할 때 — 찾은 것의 발췌, 읽은 지식 하나와 합계. */
  hits: 10, snippet: 400, names: 8, doc: 60_000, docs: 300_000,
  /** 한 걸음에 싣는 원본 파일의 합계. 사진이 image 를 넘으면 줄여서 보낸다. */
  files: 8 * 1024 * 1024, image: 3_000_000,
} as const;

// ── 보내는 것 ──
export interface SourceOut {
  id: number; kind: string; system: string | null; title: string | null; at: string | null; by: string | null; channel: string | null;
  thread: string; marks: string[]; meta: Record<string, string>; locked: boolean; context: boolean; body: string; cut: boolean;
  file: { name: string; mime: string; bytes: number } | null;
}
export interface DutyOut {
  key: string | null; label: string | null; scope: string | null; criteria: string | null; format: string | null;
  target_category: string | null; default_type: string | null; name_prefix: string | null; by_thread: boolean;
}
/** review = 사람이 확인한 뒤에 쓰는 곳인가. false 면 우리 서버는 pending 글을 내지 않는다. */
export interface WorkspaceOut { today: string; policy: string; review: boolean; writing: string; locks: boolean; categories: Array<{ key: string; name: string | null; covers: string | null }> }
export interface KnownOut { name: string; title: string | null; thread: string }
/** 배치 하나에서 걸음이 바뀌어도 그대로인 부분. */
export interface BatchOut { run: string; purpose: "save" | "trial"; duty: DutyOut; workspace: WorkspaceOut; sources: SourceOut[]; known: KnownOut[] }

export interface HitOut { name: string; title: string | null; type: string | null; category: string | null; updated: string; snippet: string }
export type DocOut = { name: string; missing: true }
  | { name: string; title: string | null; type: string | null; category: string | null; version: number; can: Can; body: string; cut: boolean };
/** 이 지식에 할 수 있는 일. edit 은 덧붙이기도 된다. */
export type Can = "none" | "append" | "edit";
export type ProblemCode = "name_taken" | "not_found" | "cannot_edit" | "old_not_found" | "old_many" | "bad_category" | "bad_type" | "style" | "secret" | "too_long" | "under_review" | "bad_shape";
export interface Problem { code: ProblemCode; message: string }
export type Answer = { id: string } & ({ hits: HitOut[] } | { docs: DocOut[] } | { checks: Array<{ problems: Problem[] }> } | { file: { mime: string; bytes: number; data: string } } | { missing: true } | { unsupported: true });

// ── 돌아오는 것 ──
/** dropped = 원문과 견주어 확인하지 못해 이 글에서 뺀 말. */
interface ItemBase { name: string; sources: number[]; why: string | null; dropped?: string | null }
export type Item = ItemBase & (
  | { op: "create"; title: string; type: string; category: string | null; lifecycle: "active" | "pending"; body: string }
  | { op: "append"; title: string | null; body: string }
  | { op: "edit"; title: string | null; edits: Array<{ old: string; new: string }> }
  | { op: "cite" });
export type Ask = { id: string } & (
  | { kind: "search"; queries: string[]; limit: number }
  | { kind: "read"; names: string[] }
  /** 자료의 원본 파일. 이 배치의 자료가 아니면 null. */
  | { kind: "file"; source: number | null }
  /** 모양이 어긋난 글은 null 이다 — 답에서 그 자리에 bad_shape 를 적는다. */
  | { kind: "check"; items: Array<Item | null> }
  /** 모르는 물음. */
  | { kind: "other" });
export interface Settled { sources: number[]; why: string }
export interface Broken { name: string; sources: number[] }
/** 글은 나왔지만 다 쓰지 못한 자료 — 쓰지 못한 내용(points). 글이 하나도 없는 자료는 left 로 온다. */
export interface Missed { sources: number[]; why: string; points: string[] }
export type Reply =
  | { next: "ask"; state: string | null; asks: Ask[] }
  /** broken = 모양이 규약과 달라 저장할 수 없는 글. 저장하지 못한 글로 다룬다. */
  | { next: "done"; items: Item[]; broken: Broken[]; skipped: Settled[]; left: Settled[]; missed: Missed[]; used: { read_units: number; items: number; credits: number } }
  | { next: "wait"; reason: string; until: string | null; message: string }
  | { next: "error"; code: string; fault: "source" | "service"; message: string };

/** 답의 모양이 규약과 다르다. 서비스 탓으로 본다. */
export class BadReply extends Error { override name = "BadReply"; }

/** 데이터베이스가 받지 않는 글자(NUL, 짝이 깨진 이모지)를 뺀다. 긴 글을 자르다 보면 이모지가 반으로 갈린다. */
export const clean = (s: string): string => s.replace(/\u0000|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "");
const cleanAll = (v: unknown): unknown => typeof v === "string" ? clean(v) : Array.isArray(v) ? v.map(cleanAll)
  : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, cleanAll(x)])) : v;

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? v as Obj : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);
const line = (v: unknown, max = 300): string => clean(text(v).replace(/\s+/g, " ").slice(0, max));

/** 이 배치의 자료 번호만 남긴다. */
const ids = (v: unknown, own: ReadonlySet<number>): number[] => [...new Set(list(v).map(Number))].filter((n) => own.has(n));

/** 글 하나. 모양이 어긋나거나 근거 자료가 이 배치의 것이 아니면 null. */
export function itemOf(raw: unknown, own: ReadonlySet<number>): Item | null {
  const o = obj(raw), base = { name: text(o.name), sources: ids(o.sources, own), why: line(o.why) || null, ...(line(o.dropped, 500) ? { dropped: line(o.dropped, 500) } : {}) };
  if (!base.name || base.name.length > 64 || !base.sources.length) return null;
  const title = text(o.title) || null, body = typeof o.body === "string" ? o.body : "";
  switch (o.op) {
    case "create":
      return title && text(body) && text(o.type) ? { ...base, op: "create", title, type: text(o.type), category: text(o.category) || null, lifecycle: o.lifecycle === "pending" ? "pending" : "active", body } : null;
    case "append":
      return text(body) ? { ...base, op: "append", title, body } : null;
    case "edit": {
      const edits = list(o.edits).map(obj).filter((e): e is { old: string; new: string } => typeof e.old === "string" && !!e.old && typeof e.new === "string");
      return edits.length && edits.length === list(o.edits).length ? { ...base, op: "edit", title, edits: edits.map((e) => ({ old: e.old, new: e.new })) } : null;
    }
    case "cite": return { ...base, op: "cite" };
    default: return null;
  }
}

const settled = (v: unknown, own: ReadonlySet<number>): Settled[] => list(v).map(obj).map((s) => ({ sources: ids(s.sources, own), why: line(s.why, 200) })).filter((s) => s.sources.length);

const missed = (v: unknown, own: ReadonlySet<number>): Missed[] => list(v).map(obj)
  .map((m) => ({ sources: ids(m.sources, own), why: line(m.why, 200), points: list(m.points).map((p) => line(p, 200)).filter(Boolean).slice(0, 20) })).filter((m) => m.sources.length && m.points.length);

function askOf(raw: unknown, own: ReadonlySet<number>): Ask {
  const o = obj(raw), id = text(o.id);
  if (!id) throw new BadReply("물음에 번호가 없다");
  switch (o.kind) {
    case "search": return { id, kind: "search", queries: list(o.queries).map((q) => line(q)).filter(Boolean).slice(0, 5), limit: Math.min(Math.max(1, Math.trunc(num(o.limit)) || 8), LIMITS.hits) };
    case "read": return { id, kind: "read", names: [...new Set(list(o.names).map(text).filter(Boolean))].slice(0, LIMITS.names) };
    case "file": return { id, kind: "file", source: ids([o.source], own)[0] ?? null };
    case "check": return { id, kind: "check", items: list(o.items).map((i) => itemOf(i, own)) };
    default: return { id, kind: "other" };
  }
}

/** 우리 서버의 답을 읽는다. own = 이 배치의 자료(앞글은 빼고). 규약과 다르면 BadReply. */
export function parseReply(raw: unknown, own: ReadonlySet<number>): Reply {
  const o = obj(cleanAll(raw));
  if (o.v !== 1) throw new BadReply("규약의 판이 다르다");
  switch (o.next) {
    case "ask": {
      const asks = list(o.asks).map((a) => askOf(a, own)), state = typeof o.state === "string" ? o.state : null;
      if (asks.length > LIMITS.asks || (state?.length ?? 0) > LIMITS.stateChars) throw new BadReply("물음이나 상태가 상한을 넘는다");
      return { next: "ask", state, asks };
    }
    case "done": {
      const raw = list(o.items), items = raw.map((i) => itemOf(i, own)), used = obj(o.used);
      const broken = raw.flatMap((r, n) => (items[n] ? [] : [{ name: line(obj(r).name, 64) || "이름 없는 글", sources: ids(obj(r).sources, own) }]));
      return { next: "done", items: items.filter((i) => i !== null), broken, skipped: settled(o.skipped, own), left: settled(o.left, own), missed: missed(o.missed, own),
        used: { read_units: num(used.read_units), items: num(used.items), credits: num(used.credits) } };
    }
    case "wait": return { next: "wait", reason: text(o.reason) || "off", until: text(o.until) || null, message: line(o.message) || "지금은 증류를 쉽니다" };
    case "error": return { next: "error", code: text(o.code) || "unknown", fault: o.fault === "source" ? "source" : "service", message: line(o.message) || "까닭을 받지 못했다" };
    default: throw new BadReply("모르는 답이다");
  }
}
