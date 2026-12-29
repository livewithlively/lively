// Claude 의 Microsoft 365 커넥터로 읽은 아웃룩 메일(#6921) — 부를 인자 · 결과 풀이 · «무엇을 열고 무엇을 뺄까» · «다 읽었나» 의 판정. **순수**.
//  직접 읽는 러너(direct/read-order)와 저장 단계(collect-plan harvestUnits)가 **같은 함수**를 쓴다 — 두 벌이면 러너가 안 연 메일을 저장 단계가
//   «다 읽었다» 로 적는다.
//
//  ── 도구의 모양 ──
//   근거 ① 우리 실측(2026-12-17, 지식 connector-direct-reader-design-5999) ② 도구 설명(커넥터의 tools/list 를 옮겨 둔 공개 기록 2026-12-23).
//   · get_me {} → {id, displayName, mail, userPrincipalName, …} — mail 이 대표 주소이고, 비어 있으면(null) userPrincipalName 이다(②).
//   · outlook_email_search {afterDateTime, beforeDateTime, folderName, limit(≤25), offset(≤1000) · cursor} →
//     메일마다 JSON 한 덩어리({uri:"mail:///messages/<id>", receivedDateTime, internetMessageId, …})가 이어지고, 맨 뒤에
//     {totalResultCount} 또는 다음 쪽 값({nextOffset} · {nextCursor})이 따로 온다(①). 맞는 메일이 없으면 글이 비어 있다(①).
//     - folderName 을 안 주면 메일함의 모든 폴더를 찾는다. **order 를 주면 받은 편지함만** 찾는다(②) — 그래서 order 를 싣지 않는다.
//     - query 와 함께 준 날짜는 folderName 과 못 쓴다(②) — 그래서 query 를 싣지 않는다(«다른 칸으로만 찾으려면 뺀다»).
//     - 'Deleted Items' · 'Junk Email' 은 메일함의 언어와 상관없이 그 폴더다(②). 모르는 이름은 오류로 온다고 한다(② — 재지 못했다. 아래에서 확인한다).
//   · read_resource {uri} → 메일 하나의 JSON({id, subject, sender{name,address}, body{contentType,content}, isDraft, parentFolderId, …})(①).
//
//  ── 받지 않는 메일 ── (구글 · 마이크로소프트 API 커넥터와 같은 기준 — 지운 편지함 · 정크 · 임시 보관)
//   임시 보관은 메일의 isDraft 로 안다. 전체 검색에는 지운 편지함 · 정크가 섞일 수 있어 같은 구간을 그 두 폴더로도 찾아 나온 메일을 뺀다.
//    두 검색의 id 가 서로 다른 글자로 올 수도 있어(폴더 검색의 메일이 전체 검색에 같은 id 로 없을 때) 그 폴더의 메일 하나를 열어 폴더 id 를
//    알아 두고, 연 메일의 parentFolderId 로 한 번 더 뺀다.
//   두 폴더를 끝까지 못 찾았으면 **하나도 저장하지 않는다** — 지운 메일인지 모르는 메일을 넣지 않는다.
//   폴더 검색이 비어 오면 «그 구간에 지운 메일이 없다» 인지 «폴더 이름을 못 알아들었다» 인지 모른다. 그 폴더를 구간 없이 찾아 메일이 하나라도
//    오면 이름을 알아들은 것이다. 그것도 비면 있을 수 없는 이름(OUTLOOK_NO_FOLDER)으로 찾아 본다 — 오류가 와야 빈 결과를 믿는다.
//
//  ── 안 열리는 메일 ──
//   다른 메일은 열리는데 그 메일만 안 열린 판을 센다(단위 위치의 unopened — id 는 해시로만). OUTLOOK_SKIP_AFTER 번이면 그 메일만 건너뛰고 앞으로
//    간다 — 한 통이 메일함 전체를 멈추지 않게. 하나도 안 열리는 판은 그 메일 탓이 아니므로 세지 않는다.
//   한계: 지운 편지함 «안의 폴더» 로 옮긴 메일은 이 검색에 안 잡힐 수 있다(폴더 하나씩만 찾는다).
import { createHash } from "node:crypto";
import { stripHtml } from "../../connectors/gmail-html.js";
import type { RawItem } from "../../items/store.js";
import type { Capture } from "./connector-parse.js";
import { walkChain, type Page } from "./page-chain.js";

export const OUTLOOK_CONNECTOR = "Microsoft 365";
/** 검색 한 쪽의 메일 수 — 도구의 상한이 25다. */
export const OUTLOOK_PAGE = 25;
/** 도구가 받는 offset 의 상한 — 넘으면 거절된다. 그 구간은 «못 다 읽음» 으로 두고 줄인다. */
export const OUTLOOK_MAX_OFFSET = 1000;
/** 받지 않는 폴더 — 도구가 언어와 상관없이 알아듣는 이름. 임시 보관함은 메일의 isDraft 로 거른다. */
export const OUTLOOK_SKIP_FOLDERS = ["Deleted Items", "Junk Email"] as const;
/** 구간 양 끝에 겹쳐 찾는 시간 — 도구가 끝 시각을 넣는지 빼는지 재지 못했다. 겹쳐 온 메일은 받은 시각으로 다시 거른다. */
export const OUTLOOK_EDGE_SEC = 60;
/** 있을 수 없는 폴더 이름 — 모르는 이름에 도구가 어떻게 답하는지 볼 때만 쓴다. */
export const OUTLOOK_NO_FOLDER = "lively-no-such-folder";
/** 그 메일만 안 열린 판이 이만큼 이어지면 건너뛴다 — 판 사이는 10분에서 두 배씩 벌어져(schedule-plan retryDelaySec) 다섯 번이면 두 시간 반이다. */
export const OUTLOOK_SKIP_AFTER = 5;

const isRec = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);
const MAIL = /^[^@\s"<>]+@[^@\s"<>]+$/;
const mailOf = (v: unknown): string | null => { const s = str(v)?.trim().toLowerCase() ?? null; return s && MAIL.test(s) ? s : null; };
const clean = (s: string | null | undefined): string | undefined => (s == null ? undefined : s.replace(/\u0000/g, "") || undefined);
const msOf = (v: unknown): number | null => { const t = typeof v === "string" ? Date.parse(v) : NaN; return Number.isFinite(t) ? t : null; };

// ── 부를 인자 ────────────────────────────────────────────────────────────────

type Window = { since: string | null; until?: string | null };
const isoSec = (sec: number): string => new Date(sec * 1000).toISOString().replace(".000Z", "Z");

/** 한 구간의 검색 인자(첫 쪽) — folder 를 주면 그 폴더만. 저장 단계가 이 값과 같은 호출만 증거로 센다. */
export function outlookSearchArgs(u: Window, folder?: string): Record<string, unknown> {
  return {
    ...(folder ? { folderName: folder } : {}),
    afterDateTime: isoSec(Math.floor(Number(u.since)) - OUTLOOK_EDGE_SEC),
    ...(u.until != null ? { beforeDateTime: isoSec(Math.floor(Number(u.until)) + OUTLOOK_EDGE_SEC) } : {}),
    limit: OUTLOOK_PAGE,
  };
}

/** 구간 없이 몇 통만 찾는 확인 검색 — 메일함(folder 를 주면 그 폴더)에 메일이 있으면 반드시 온다. */
export const outlookProbeArgs = (folder?: string): Record<string, unknown> => ({ ...(folder ? { folderName: folder } : {}), afterDateTime: "1990-01-01T00:00:00Z", limit: 5 });

/** 다음 쪽 값(«o:25» · «c:…») → 첫 쪽 인자에 더할 칸. */
export const outlookNextArgs = (cursor: string): Record<string, unknown> =>
  cursor.startsWith("o:") ? { offset: Number(cursor.slice(2)) } : { cursor: cursor.slice(2) };

const PAGE_KEYS = new Set(["offset", "cursor"]);
/** 쪽 칸을 뺀 나머지가 want 와 글자까지 같은가 — 모르는 칸(남의 메일함 · 낱말 거르개)이 하나라도 있으면 아니다. */
function sameArgs(input: Record<string, unknown>, want: Record<string, unknown>): boolean {
  const keys = Object.keys(input).filter((k) => !PAGE_KEYS.has(k));
  return keys.length === Object.keys(want).length && keys.every((k) => Object.hasOwn(want, k) && input[k] === want[k]);
}
const inCursorOf = (input: Record<string, unknown>): string | null =>
  typeof input.cursor === "string" && input.cursor ? `c:${input.cursor}` : Number(input.offset) > 0 ? `o:${Number(input.offset)}` : null;

// ── 결과 풀이 ────────────────────────────────────────────────────────────────

/** 이어 붙은 JSON 객체들 → 값들. 사이에 빈칸 말고 다른 글이 있거나 하나라도 안 풀리면 null(잘린 결과를 «여기까지가 전부» 로 읽지 않게). */
export function jsonObjects(text: string): Record<string, unknown>[] | null {
  const out: Record<string, unknown>[] = [];
  let start = -1, depth = 0, quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (start < 0) {
      if (/\s/.test(ch)) continue;
      if (ch !== "{") return null;
      start = i; depth = 1;
      continue;
    }
    if (quoted) { if (ch === "\\") i++; else if (ch === '"') quoted = false; continue; }
    if (ch === '"') quoted = true;
    else if (ch === "{" || ch === "[") depth++;
    else if ((ch === "}" || ch === "]") && --depth === 0) {
      try { out.push(JSON.parse(text.slice(start, i + 1)) as Record<string, unknown>); } catch { return null; }
      start = -1;
    }
  }
  return start < 0 ? out : null;
}

/** 메일함 주소 — get_me 의 mail, 비었으면 userPrincipalName. 모르면 null. */
export function outlookMailbox(cap: Capture): string | null {
  const j = isRec(cap.json) ? cap.json : null;
  if (cap.connector !== OUTLOOK_CONNECTOR || cap.tool !== "get_me" || !j || j.error != null) return null;
  return str(j.mail) ? mailOf(j.mail) : mailOf(j.userPrincipalName);
}

const MESSAGE_URI = /^mail:\/\/\/messages\/([^?#\s]{8,1024})$/;
/** 메일 id 의 비교 글자 — 같은 id 가 주소 안전 글자(-, _)로도 원래 글자(/, +)로도 온다. */
function idKey(id: string): string {
  let s = id;
  try { s = decodeURIComponent(id); } catch { /* 그대로 */ }
  return s.replace(/\//g, "-").replace(/\+/g, "_");
}
/** 메일 하나의 주소 → 비교 열쇠. 내 메일함의 메일 주소가 아니면(다른 자원 · 남의 메일함 ?owner=) null. */
export const outlookUriKey = (uri: unknown): string | null => { const m = typeof uri === "string" ? MESSAGE_URI.exec(uri) : null; return m ? idKey(m[1]) : null; };

export interface OutlookHit { uri: string; key: string; received: number | null }
export interface OutlookSearch extends Page { wellFormed: boolean; hits: OutlookHit[]; total: number | null }

const TAIL_KEYS = new Set(["totalResultCount", "nextOffset", "nextCursor", "moreResults"]);
const MALFORMED = { wellFormed: false, hits: [], total: null, outCursor: null, end: false };

/** 검색 결과 한 쪽. 메일도 꼬리도 아닌 덩어리가 있으면 제 모양이 아니다. */
export function parseOutlookSearch(cap: Capture): OutlookSearch {
  const inCursor = inCursorOf(cap.input);
  const vals = jsonObjects(cap.text);
  if (!vals) return { ...MALFORMED, inCursor };
  const hits: OutlookHit[] = [];
  let tail: Record<string, unknown> | null = null;
  for (const [i, v] of vals.entries()) {
    const key = outlookUriKey(v.uri);
    if (key) { hits.push({ uri: v.uri as string, key, received: msOf(v.receivedDateTime) }); continue; }
    if (i !== vals.length - 1 || !Object.keys(v).length || Object.keys(v).some((k) => !TAIL_KEYS.has(k))) return { ...MALFORMED, inCursor };
    tail = v;
  }
  const from = Number(cap.input.offset) || 0;
  const off = tail?.nextOffset, cur = str(tail?.nextCursor);
  if (off != null && !(typeof off === "number" && Number.isInteger(off) && off > from)) return { ...MALFORMED, inCursor };
  const total = typeof tail?.totalResultCount === "number" ? tail.totalResultCount : null;
  const more = off != null || !!cur || tail?.moreResults === true;
  return {
    wellFormed: true, hits, total, inCursor,
    outCursor: cur ? `c:${cur}` : typeof off === "number" && off <= OUTLOOK_MAX_OFFSET ? `o:${off}` : null,
    //  꼬리가 없는데 쪽이 꽉 찼으면 더 있는지 모른다 — 끝으로 보지 않는다.
    end: !more && (tail != null || hits.length < (Number(cap.input.limit) || OUTLOOK_PAGE)),
  };
}

export interface OutlookMsg {
  id: string; subject: string | null; from: { email: string; name: string | null } | null; to: string[]; cc: string[];
  received: number; body: string; isDraft: boolean; folderId: string | null; conversationId: string | null; internetMessageId: string | null;
  webLink: string | null; hasAttachments: boolean; categories: string[];
}

/** 주소 하나 — {name, address} · {emailAddress:{…}} · 글. */
function person(v: unknown): { email: string; name: string | null } | null {
  const o = isRec(v) ? (isRec(v.emailAddress) ? v.emailAddress : v) : { address: v };
  const email = mailOf(o.address);
  return email ? { email, name: str(o.name)?.trim() ?? null } : null;
}
const emails = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => person(x)?.email).filter((x): x is string => !!x) : []);

/** read_resource 로 연 메일. 임시 보관 표시 · 본문 · 받은 시각이 없으면 제 모양이 아니다(null) — 모르는 채로 넣지 않는다. */
export function parseOutlookMessage(cap: Capture): OutlookMsg | null {
  const vals = jsonObjects(cap.text);
  const j = vals?.length === 1 ? vals[0] : null;
  if (!j || j.error != null) return null;
  const id = str(j.id), received = msOf(j.receivedDateTime) ?? msOf(j.sentDateTime), content = isRec(j.body) && typeof j.body.content === "string" ? j.body.content : null;
  if (!id || received == null || content == null || typeof j.isDraft !== "boolean") return null;
  const html = isRec(j.body) && String(j.body.contentType ?? "").toLowerCase() === "html";
  return {
    id, received, isDraft: j.isDraft, subject: str(j.subject)?.trim() ?? null, from: person(j.sender) ?? person(j.from), to: emails(j.toRecipients), cc: emails(j.ccRecipients),
    //  본문 규칙은 connectors/outlook.ts outlookBodyText 와 같다 — 같은 메일이 두 길로 와도 본문이 같게.
    body: (html ? stripHtml(content) : content.trim()) || (str(j.bodyPreview)?.trim() ?? ""),
    folderId: str(j.parentFolderId), conversationId: str(j.conversationId), internetMessageId: str(j.internetMessageId)?.trim() ?? null,
    webLink: str(j.webLink), hasAttachments: j.hasAttachments === true,
    categories: Array.isArray(j.categories) ? j.categories.filter((x): x is string => typeof x === "string") : [],
  };
}

/** 메일 → RawItem. 좌표와 칸은 connectors/outlook.ts toRawItem 과 같다(온 길 표시 via 만 더한다 · 폴더 이름은 모르므로 비운다). */
export function outlookItem(m: OutlookMsg, ctx: { instance: string; mailbox: string }): RawItem {
  const when = new Date(m.received).toISOString();
  return {
    type: "message",
    provenance: {
      category: "messenger", system: "outlook", instance: ctx.instance, external_id: m.id,
      ...(m.webLink && /^https:\/\//i.test(m.webLink) ? { external_url: m.webLink } : {}),
    },
    actor: m.from ? { external_id: m.from.email, display_name: clean(m.from.name), email: m.from.email } : undefined,
    container_ref: ctx.mailbox,
    title: clean(m.subject),
    body: clean(m.body),
    occurred_at: when,
    updated_at: when,
    fields: {
      ...(m.conversationId ? { thread_ts: m.conversationId, conversationId: m.conversationId } : {}),
      to: m.to, cc: m.cc, internetMessageId: m.internetMessageId ?? undefined, hasAttachments: m.hasAttachments,
      ...(m.categories.length ? { categories: m.categories } : {}),
      via: "claude_connector",
    },
  };
}

// ── 무엇을 열고 무엇을 뺄까 · 다 읽었나 ──────────────────────────────────────

export interface OutlookPlan {
  /** 계획한 전체 검색이 제 모양으로 한 번은 왔나. */
  primary: boolean;
  /** 열어 볼 메일(받지 않는 폴더의 것을 뺀, 구간 안의 메일). 폴더를 확인하지 못했으면 비어 있다. */
  open: OutlookHit[];
  /** 폴더 id 를 알기 위해 열어 볼 메일 — 폴더마다 하나면 된다. */
  samples: Array<{ folder: string; hits: OutlookHit[] }>;
  /** 받지 않는 폴더를 다 찾았나(찾을 까닭이 없으면 true). */
  sorted: boolean;
  /** 폴더 검색의 답을 믿어도 되는지 확인하려면 더 부를 검색 — 러너가 부르고 다시 묻는다. */
  ask: Array<Record<string, unknown>>;
  /** 다 찾지 못한 첫 이유 — null 이면 이 구간의 메일을 다 찾았다. */
  why: string | null;
}

const FOLDERS_UNKNOWN = "받지 않는 폴더(지운 편지함 · 정크)를 확인하지 못함";
/** 폴더 id 를 알려고 여는 메일의 상한 — 폴더마다. */
const SAMPLES_MAX = 5;
/** 그 호출이 메일이나 폴더 이름 때문에 실패했다고 볼 수 있는 사유 — 로그인 · 한도 · 마감으로 못 부른 것은 아니다. */
const REFUSED: ReadonlySet<string> = new Set(["other", "bad-args", "tool-missing"]);

/** 부른 검색들(failed = 실패한 것) → 열 것 · 뺄 것. 러너는 이걸 보고 열고, 저장 단계는 같은 답과 연 것을 맞춰 본다. */
export function outlookPlan(u: Window, searches: readonly Capture[], failed: readonly Capture[] = []): OutlookPlan {
  const all = searches.map((c) => ({ c, r: parseOutlookSearch(c) }));
  const parsed = all.filter((x) => x.r.wellFormed && x.c.input.folderName !== OUTLOOK_NO_FOLDER);
  const chainOf = (folder?: string): { asked: boolean; done: boolean; hits: OutlookHit[] } => {
    const want = outlookSearchArgs(u, folder);
    const pages = parsed.filter((x) => sameArgs(x.c.input, want)).map((x) => x.r);
    const ch = walkChain(pages);
    const hits = [...new Map(ch.used.flatMap((p) => p.hits).map((h) => [h.key, h])).values()];
    //  넘기는 사이 목록이 밀려 빠진 메일이 있으면 도구가 말한 전체 수보다 적게 모인다.
    return { asked: pages.length > 0, done: ch.done && hits.length >= Math.max(0, ...ch.used.map((p) => p.total ?? 0)), hits };
  };
  const lo = Number(u.since) * 1000, hi = u.until != null ? Number(u.until) * 1000 : Infinity;
  const inWindow = (h: OutlookHit): boolean => h.received == null || (h.received >= lo && h.received <= hi);
  const main = chainOf();
  const base = { primary: main.asked, open: [], samples: [], ask: [] };
  if (!main.asked) return { ...base, sorted: true, why: searches.length ? "계획과 다른 검색" : "검색을 안 함" };
  //  빈 결과는 글이 비어 온다 — 같은 판의 다른 검색이 메일을 하나라도 주었을 때만 «없다» 로 믿는다.
  if (!parsed.some((x) => x.r.hits.length)) return { ...base, sorted: true, why: "빈 검색 결과를 확인하지 못함" };
  const why = main.done ? null : "쪽을 끝까지 못 읽음";
  const mine = main.hits.filter(inWindow);
  if (!mine.length) return { ...base, sorted: true, why };
  const skipped = OUTLOOK_SKIP_FOLDERS.map((folder) => ({ folder, ...chainOf(folder) }));
  if (skipped.some((s) => !s.done)) return { ...base, sorted: false, why: FOLDERS_UNKNOWN };
  const out = new Set(skipped.flatMap((s) => s.hits.map((h) => h.key)));
  const open = mine.filter((h) => !out.has(h.key));

  //  폴더 검색의 답을 믿어도 되나 — 비었거나(이름을 못 알아들었을 수 있다) 구간의 메일을 전부 뺐으면(이름을 무시하고 다 주었을 수 있다) 확인한다.
  const asked = (args: Record<string, unknown>): boolean => [...searches, ...failed].some((c) => c.tool === "outlook_email_search" && sameArgs(c.input, args));
  const probed = (folder: string): OutlookHit[] => parsed.filter((x) => sameArgs(x.c.input, outlookProbeArgs(folder))).flatMap((x) => x.r.hits);
  const blank = skipped.filter((s) => !s.hits.length && !probed(s.folder).length).map((s) => outlookProbeArgs(s.folder));
  const first = blank.filter((args) => !asked(args));
  if (first.length) return { ...base, sorted: false, ask: first, why: FOLDERS_UNKNOWN };
  if (blank.length || !open.length) {
    const none = outlookProbeArgs(OUTLOOK_NO_FOLDER);
    //  모르는 이름은 오류로 온다 — 실패한 호출이거나, 메일도 빈 결과도 아닌 글.
    const refuses = failed.some((c) => sameArgs(c.input, none) && REFUSED.has(c.error ?? "")) || all.some((x) => sameArgs(x.c.input, none) && !x.r.wellFormed);
    //  확인 검색이 실패한 폴더는 비었는지조차 모른다.
    const unread = blank.some((args) => !parsed.some((x) => sameArgs(x.c.input, args)));
    if (unread || !refuses) return { ...base, sorted: false, ask: unread || asked(none) ? [] : [none], why: FOLDERS_UNKNOWN };
  }
  const known = new Set(main.hits.map((h) => h.key));
  //  폴더 검색의 메일이 전체 검색에 같은 id 로 없다 — 전체 검색이 그 폴더를 빼고 준 것인지 id 의 글자가 다른 것인지는 폴더 id 로만 안다.
  const samples = open.length ? skipped.map((s) => ({ folder: s.folder, hits: s.hits.filter(inWindow) })).filter((s) => s.hits.some((h) => !known.has(h.key)))
    .map((s) => ({ folder: s.folder, hits: [...s.hits.slice(0, SAMPLES_MAX), ...probed(s.folder)] })) : [];
  return { primary: true, open, samples, sorted: true, ask: [], why };
}

export interface OutlookVerdict {
  primary: boolean; keep: OutlookMsg[]; why: string | null;
  /** 다른 메일은 열리는데 몇 통만 안 열려 이 구간에 머문다 — 구간을 줄여도 같으므로 물러섰다 다시 연다. */
  held: boolean;
  /** 안 열린 메일(id 의 해시)마다 이어서 안 열린 판 수 — 위치와 함께 저장해 다음 판이 잇는다. */
  unopened: Record<string, number>;
  /** 정한 횟수에 닿아 이번에 건너뛴 메일. */
  skipped: OutlookHit[];
}

const hashOf = (key: string): string => createHash("sha256").update(key).digest("hex").slice(0, 16);

/** 저장된 칸 → 안 열린 메일의 셈. 모양이 다르면 버린다(처음부터 다시 센다). */
export function unopenedOf(v: unknown): Record<string, number> {
  return Object.fromEntries(Object.entries(isRec(v) ? v : {}).filter((e): e is [string, number] => /^[0-9a-f]{16}$/.test(e[0]) && Number.isInteger(e[1]) && Number(e[1]) > 0));
}

/** 연 메일까지 맞춰 본 답 — keep 만 저장한다. */
export function outlookVerdict(u: Window & { unopened?: Record<string, number> }, searches: readonly Capture[], opened: readonly Capture[],
  failed: readonly Capture[] = []): OutlookVerdict {
  const plan = outlookPlan(u, searches, failed);
  const before = unopenedOf(u.unopened);
  const stay = { primary: plan.primary, keep: [], why: plan.why, held: false, unopened: before, skipped: [] };
  if (!plan.sorted) return stay;
  const got = new Map<string, OutlookMsg>();
  //  열려고 했는데 못 연 메일 — 답이 메일의 모양이 아니거나, 그 메일을 여는 호출이 실패했다(제때 안 끝난 것도). 부르지 못한 메일은 아니다.
  const lost = new Set<string>();
  for (const c of opened) {
    const key = outlookUriKey(c.input.uri), m = key ? parseOutlookMessage(c) : null;
    //  물은 메일이 온 것만 — 다른 메일이 왔으면 못 연 것으로 센다.
    if (key && m && idKey(m.id) === key) got.set(key, m);
    else if (key) lost.add(key);
  }
  for (const c of failed) {
    const key = c.tool === "read_resource" ? outlookUriKey(c.input.uri) : null;
    if (key && (REFUSED.has(c.error ?? "") || c.error === "timeout")) lost.add(key);
  }
  const folders = new Set<string>();
  for (const s of plan.samples) {
    const id = s.hits.map((h) => got.get(h.key)?.folderId).find((x) => !!x);
    if (!id) return { ...stay, why: FOLDERS_UNKNOWN };
    folders.add(id);
  }
  const lo = Number(u.since) * 1000, hi = u.until != null ? Number(u.until) * 1000 : Infinity;
  const keep: OutlookMsg[] = [];
  const left: OutlookHit[] = [];
  for (const h of plan.open) {
    const m = got.get(h.key);
    if (m && folders.size && !m.folderId) lost.add(h.key);   // 열었지만 지운 메일인지 모른다
    if (!m || (folders.size && !m.folderId)) { left.push(h); continue; }
    if (m.isDraft || (m.folderId && folders.has(m.folderId)) || m.received < lo || m.received > hi) continue;
    keep.push(m);
  }
  const missing = (n: number): string | null => (n ? `메일 ${n}통을 못 읽음` : null);
  if (plan.why || !left.length || !got.size || left.some((h) => !lost.has(h.key))) return { ...stay, keep, why: plan.why ?? missing(left.length) };
  const times = new Map(left.map((h) => [h, (before[hashOf(h.key)] ?? 0) + 1]));
  const skipped = left.filter((h) => times.get(h)! >= OUTLOOK_SKIP_AFTER);
  const why = missing(left.length - skipped.length);
  return { primary: plan.primary, keep, why, held: !!why, unopened: Object.fromEntries(left.map((h) => [hashOf(h.key), times.get(h)!])), skipped };
}
