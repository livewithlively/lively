// http_proxy 도구의 응답 추리기 · 낱말 찾기(#6921). 순수 함수만 — 실제 호출은 mcp/dynamic-tools.ts 가 한다.
//
//  왜 있나: 상류에 개수 상한도 필드 고르기도 검색도 없는 API 가 있다. ClickUp 작업 목록은 한 쪽에 최대 100건을 통째로 주는데(실측
//  2026-12-29: 43건 101KB, 64건 137KB) 도구 응답 상한은 256KiB 라, 큰 목록은 JSON 중간이 잘려 한 건도 못 읽는다. 검색어를 받는 인자도 없다
//  (search · query · name 을 붙여도 결과가 그대로다). 그래서 게이트웨이가 넉넉히 받아 필요한 칸만 남기고, 필요하면 여러 쪽을 읽어 낱말로 거른다.
//  앱을 가리지 않는다 — 묶음의 도구에 view 를 적으면 어느 앱이든 쓴다.

/** 남길 칸 하나. 문자열이면 그 경로의 값 그대로. 경로는 점으로 잇고 `*` 는 배열의 모든 칸이다(`assignees.*.username`). */
export type ViewField = string | { from: string; time?: true; clip?: number };

export interface HttpToolView {
  /** 응답에서 목록이 든 칸. 이 목록의 항목마다 fields 만 남기고, 목록 밖의 칸은 keep 에 적은 것만 남긴다. */
  list: string;
  fields: Record<string, ViewField>;
  keep?: string[];
  /** 여러 쪽을 읽어 낱말로 거른다. arg 는 상류로 보내지 않는다. */
  search?: { arg: string; in: string[]; pageArg: string; lastKey: string; maxPages: number; enough: number };
}

/** 상류에서 한 번에 받는 상한 — 추리기 전의 크기다. 100건에 사용자 지정 칸이 많아도 들어가게 넉넉히 둔다. */
export const VIEW_FETCH_MAX_BYTES = 4 * 1024 * 1024;
export const VIEW_TIMEOUT_MS = 20_000;
/** 여러 쪽을 읽는 데 쓰는 시간 — 넘으면 다음 쪽을 부르지 않고 어디까지 봤는지 답한다(호출한 AI 쪽 시간 제한보다 짧게). */
export const VIEW_SEARCH_BUDGET_MS = 25_000;
/** 추린 뒤의 상한 — 도구 응답 상한(256KiB) 안에 남게. 넘으면 뒤에서부터 항목째 뺀다(JSON 을 자르지 않는다). */
export const VIEW_OUT_MAX_BYTES = 200 * 1024;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

export function readPath(v: unknown, path: string): unknown {
  let cur: unknown = v;
  const parts = path.split(".");
  for (let i = 0; i < parts.length; i++) {
    if (parts[i] === "*") {
      const rest = parts.slice(i + 1).join(".");
      return Array.isArray(cur) ? cur.map((x) => (rest ? readPath(x, rest) : x)).filter((x) => x !== undefined && x !== null) : undefined;
    }
    if (!isObj(cur)) return undefined;
    cur = cur[parts[i]];
  }
  return cur;
}

function fieldValue(item: unknown, f: ViewField): unknown {
  if (typeof f === "string") return readPath(item, f);
  const v = readPath(item, f.from);
  if (f.time) {
    const n = typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v) ? Number(v) : NaN;
    //  Date 가 못 다루는 값(8.64e15 밖)은 toISOString 이 던진다 — 칸을 비우지 않고 온 값을 그대로 둔다.
    return Number.isFinite(n) && Math.abs(n) <= 8.64e15 ? new Date(n).toISOString() : v;
  }
  if (f.clip && typeof v === "string") { const cs = [...v]; return cs.length > f.clip ? `${cs.slice(0, f.clip).join("")}…` : v; }
  return v;
}

/** 항목 하나를 추린다. 값이 없는 칸(null · 빈 글 · 빈 배열)은 싣지 않는다. */
export function pickItem(item: unknown, fields: Record<string, ViewField>): Obj {
  const out: Obj = {};
  for (const [k, f] of Object.entries(fields)) {
    const v = fieldValue(item, f);
    if (v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length)) continue;
    out[k] = v;
  }
  return out;
}

const norm = (s: unknown): string => String(s ?? "").normalize("NFC").toLowerCase();
/** 공백으로 나눈 낱말이 in 칸들 어딘가에 모두 들어 있는가(대소문자 무시). 낱말이 없으면 모두 맞는다. */
export function matchesWords(item: unknown, q: string, paths: string[]): boolean {
  const words = norm(q).split(/\s+/).filter(Boolean);
  const hay = paths.map((p) => { const v = readPath(item, p); return norm(Array.isArray(v) ? v.join("\n") : v); }).join("\n");
  return words.every((w) => hay.includes(w));
}

export interface ViewPage { status: number; body: string; truncated: boolean }

/** 추린 결과를 상한 안의 JSON 으로. 넘치면 뒤 항목을 빼고 뺀 수를 적는다. */
function pack(list: string, items: Obj[], extra: Obj, maxBytes: number): string {
  const kept: Obj[] = [];
  let bytes = Buffer.byteLength(JSON.stringify(extra)) + 200;
  for (const it of items) {
    bytes += Buffer.byteLength(JSON.stringify(it)) + 1;
    if (bytes > maxBytes) break;
    kept.push(it);
  }
  const dropped = items.length - kept.length;
  return JSON.stringify({ ...extra, ...(dropped ? { dropped_for_size: dropped } : {}), [list]: kept });
}

/**
 * 상류를 부르고 추린다. fetchPage 는 상류 인자(검색어를 뺀 것)로 한 번 부른다.
 *  상류의 실패 답 · 모르는 모양은 고치지 않고 그대로 돌려준다 — 추리다가 오류 글을 지우면 원인을 알 수 없다.
 */
export async function runView(
  view: HttpToolView, args: Record<string, unknown>, fetchPage: (args: Record<string, unknown>) => Promise<ViewPage>, maxOut = VIEW_OUT_MAX_BYTES, now: () => number = Date.now,
): Promise<ViewPage> {
  const parse = (p: ViewPage): Obj | null => {
    if (p.status < 200 || p.status >= 300 || p.truncated) return null;
    try { const j = JSON.parse(p.body) as unknown; return isObj(j) && Array.isArray(j[view.list]) ? j : null; } catch { return null; }
  };
  const s = view.search;
  if (!s) {
    const page = await fetchPage(args), j = parse(page);
    if (!j) return page;
    const extra = Object.fromEntries((view.keep ?? []).filter((k) => j[k] !== undefined).map((k) => [k, j[k]]));
    return { status: page.status, truncated: false, body: pack(view.list, (j[view.list] as unknown[]).map((x) => pickItem(x, view.fields)), extra, maxOut) };
  }
  const { [s.arg]: q, ...rest } = args;
  const start = Math.max(0, Math.trunc(Number(rest[s.pageArg] ?? 0)) || 0);
  const hits: Obj[] = [];
  const until = now() + VIEW_SEARCH_BUDGET_MS;
  let scanned = 0, page = start, complete = false, status = 200, stopped: string | undefined;
  for (let n = 0; n < s.maxPages; n++) {
    let res: ViewPage;
    try { res = await fetchPage({ ...rest, [s.pageArg]: page }); }
    catch (e) { if (n === 0) throw e; stopped = `${page}쪽을 읽지 못했습니다`; break; }
    const j = parse(res);
    if (!j) { if (n === 0) return res; stopped = `${page}쪽에서 상류가 ${res.status} 로 답해 멈췄습니다`; break; }
    status = res.status;
    const items = j[view.list] as unknown[];
    scanned += items.length;
    for (const it of items) if (matchesWords(it, String(q ?? ""), s.in)) hits.push(pickItem(it, view.fields));
    page++;
    //  끝 표시가 없는 응답은 빈 쪽으로 끝을 안다.
    if (j[s.lastKey] === true || !items.length) { complete = true; break; }
    if (hits.length >= s.enough || now() >= until) break;
  }
  return { status, truncated: false, body: pack(view.list, hits, {
    matched: hits.length, scanned, complete,
    ...(complete ? {} : { next_page: page, note: `${stopped ? `${stopped}. ` : ""}아직 다 찾아보지 않았습니다. 이어서 찾으려면 ${s.pageArg}=${page} 로 다시 부르세요.` }),
  }, maxOut) };
}
