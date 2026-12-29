// 그 컴퓨터의 AI 가 실제로 고를 수 있는 모델(5577 · #5962) — 손으로 적는 카탈로그 대신 그 컴퓨터의 codex 가 받아 둔 목록을 쓴다.
//
//  원준 2026-12-06 «코덱스 모델 최신본 업데이트 … 다 되게끔 해놨던거 같은데 다시 사라졌다? … 맥미니 기준 또 안뜬다 6.2sol».
//   되돌려진 것은 없었다. 카탈로그(catalog.ts codex --model choices · effortsByModel)는 **사람이 적는 표**인데, 새 모델은 codex 를
//   올리지 않아도 OpenAI 서버가 내려준다(0.172.0 그대로 gpt-6.2-sol 이 생겼다). 표는 새 모델마다 뒤처졌고(11-04 6.1 추가 → 11-06
//   중앙 0.157.1 이 몰라 뺌 → 11-24 다시 넣음 → 12-06 6.2 없음), 한 표가 판이 다른 모든 컴퓨터를 대신했다.
//
//  codex 는 서버에서 받은 목록을 `<CODEX_HOME|홈/.codex>/models_cache.json` 에 둔다(실측 0.172.0):
//   { fetched_at, etag, client_version, identity, models: [{ slug, visibility: "list"|"hide", priority,
//     supported_reasoning_levels: [{ effort }], default_reasoning_level, … }] }
//   `codex debug models` 가 보여 주는 것과 같다. visibility "hide"(gpt-reserve · codex-auto-review)는 고르는 모델이 아니다.
//   ⚠ identity 같은 계정 값은 읽지 않는다 — slug 와 강도만 꺼낸다(이 값은 노드 → 게이트웨이 → 화면으로 흐른다).
//
//  쓰는 자리(모두 «없으면 카탈로그» — 구 노드 · codex 를 한 번도 안 켠 홈 · 깨진 파일):
//   · 노드 에이전트가 hello 로 보고하고 파일이 바뀌면 다시 보낸다 → 게이트웨이가 config nodes[].models 로 화면에 준다.
//   · 중앙은 그 멤버 홈의 파일을 게이트웨이가 읽는다 → config central.models.
//   · 서버 검사(세션 만들기 · 떠 있는 세션 전환)는 «카탈로그 ∪ 그 컴퓨터의 목록» 을 받는다.
import os from "node:os";
import path from "node:path";

/** 그 컴퓨터의 목록을 읽을 줄 아는 하네스 — 이 밖의 하네스는 읽지 않는다(카탈로그 그대로 · 멤버 경계 왕복을 아낀다). */
export const MENU_HARNESSES: readonly string[] = ["codex"];

/** 한 하네스의 모델 메뉴 — 고를 모델(순서 그대로)과 모델별 강도. */
export interface ModelMenu { models: string[]; efforts: Record<string, string[]> }
/** 하네스 키 → 모델 메뉴. 지금은 codex 만 채운다. */
export type ModelMenus = Record<string, ModelMenu>;

const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;   // argv `--model <v>` 로 그대로 나가는 값 — 셸 특수문자 없이
const EFFORT_RE = /^[a-z]{1,16}$/;
const MAX_MODELS = 64;

/** 모양만 믿을 수 있게 거른다(순수) — 남의 PC 가 보낸 값도 이 함수를 지난다. 비었으면 null. */
export function cleanModelMenu(raw: unknown): ModelMenu | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as { models?: unknown; efforts?: unknown };
  const models: string[] = [];
  for (const m of Array.isArray(o.models) ? o.models : []) {
    if (typeof m === "string" && SLUG_RE.test(m) && !models.includes(m)) models.push(m);
    if (models.length >= MAX_MODELS) break;
  }
  if (!models.length) return null;
  const efforts: Record<string, string[]> = {};
  const src = o.efforts && typeof o.efforts === "object" ? o.efforts as Record<string, unknown> : {};
  for (const m of models) {
    const list = Array.isArray(src[m]) ? (src[m] as unknown[]).filter((e): e is string => typeof e === "string" && EFFORT_RE.test(e)) : [];
    if (list.length) efforts[m] = [...new Set(list)];
  }
  return { models, efforts };
}

/** 하네스별 메뉴 묶음을 거른다(순수). 아는 하네스 키 모양만 · 빈 메뉴는 뺀다. 남는 게 없으면 null. */
export function cleanModelMenus(raw: unknown): ModelMenus | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out: ModelMenus = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^[a-z][a-z0-9-]{0,31}$/.test(k)) continue;
    const m = cleanModelMenu(v);
    if (m) out[k] = m;
  }
  return Object.keys(out).length ? out : null;
}

/** codex models_cache.json 본문 → 메뉴(순수). 고르는 모델(visibility "list")만, priority 오름차순(같으면 파일 순서). 못 읽으면 null. */
export function parseCodexModelsCache(text: string | null | undefined): ModelMenu | null {
  if (!text) return null;
  let j: unknown;
  try { j = JSON.parse(text); } catch { return null; }
  const list = j && typeof j === "object" && Array.isArray((j as { models?: unknown }).models) ? (j as { models: unknown[] }).models : [];
  const rows = list
    .map((m, i) => ({ m: (m && typeof m === "object" ? m : {}) as Record<string, unknown>, i }))
    .filter(({ m }) => m.visibility === "list" && typeof m.slug === "string")
    .sort((a, b) => {
      const pa = typeof a.m.priority === "number" ? a.m.priority : Infinity, pb = typeof b.m.priority === "number" ? b.m.priority : Infinity;
      return pa === pb ? a.i - b.i : pa - pb;
    });
  const efforts: Record<string, string[]> = {};
  for (const { m } of rows) {
    if (Object.prototype.hasOwnProperty.call(efforts, m.slug as string)) continue;   // 같은 슬러그가 또 오면 먼저 온 것(앞 순위)
    const lv = Array.isArray(m.supported_reasoning_levels) ? m.supported_reasoning_levels : [];
    efforts[m.slug as string] = lv.map((x) => (x && typeof x === "object" ? (x as { effort?: unknown }).effort : null)).filter((e): e is string => typeof e === "string");
  }
  return cleanModelMenu({ models: rows.map(({ m }) => m.slug), efforts });
}

/** 그 홈의 codex 목록 파일 자리 — 세션에 CODEX_HOME 을 주입하지 않으므로(sessions.ts) 늘 `<홈>/.codex`. 이 프로세스 자신이면 CODEX_HOME 을 따른다. */
export function codexModelsCacheFile(home?: string, env: NodeJS.ProcessEnv = process.env): string {
  const dir = home ? path.join(home, ".codex") : (env.CODEX_HOME || path.join(env.HOME || os.homedir(), ".codex"));
  return path.join(dir, "models_cache.json");
}

/** 그 홈의 하네스별 메뉴 — read 는 부르는 쪽이 준다(로컬 fs · 격리 멤버 중계). 없으면 null. */
export async function readModelMenus(read: (file: string) => Promise<string | null>, home?: string): Promise<ModelMenus | null> {
  const codex = parseCodexModelsCache(await read(codexModelsCacheFile(home)).catch(() => null));
  return codex ? { codex } : null;
}

/**
 * 카탈로그 하네스에 그 컴퓨터의 메뉴를 입힌다(순수) — `--model` 선택지는 그 컴퓨터의 목록으로 **바꾸고**(빈 값 '' 은 맨 앞에 남긴다),
 *  강도 표는 그 목록이 아는 모델만 덮는다. 메뉴가 없으면 하네스 그대로.
 *  바꾸는 이유: 그 컴퓨터의 codex 가 모르는 모델을 고르면 매 턴 400 model_not_found 다(11-06 중앙 0.157.1 · gpt-6.1-sol).
 */
export function withModelMenu<F extends { name: string; choices?: string[] }, H extends { flags: F[]; effortsByModel?: Record<string, string[]> }>(
  h: H, menu: ModelMenu | null | undefined,
): H {
  if (!menu || !menu.models.length || !h.flags.some((f) => f.name === "--model" && Array.isArray(f.choices))) return h;
  return {
    ...h,
    flags: h.flags.map((f) => (f.name === "--model" && Array.isArray(f.choices) ? { ...f, choices: ["", ...menu.models] } : f)),
    effortsByModel: { ...(h.effortsByModel ?? {}), ...menu.efforts },
  };
}

/** 서버 검사용 — 카탈로그가 허용하거나 그 컴퓨터의 목록에 있으면 그 모델을 받는다(순수). */
export function modelAllowed(catalogChoices: readonly string[] | undefined, menu: ModelMenu | null | undefined, v: string): boolean {
  return !!catalogChoices?.includes(v) || !!menu?.models.includes(v);
}

/**
 * 세션을 만들 때 쓸 모델(순수, #6830) — 저장해 둔 설정이 그 회사가 없앤 모델을 들고 있으면 대신할 모델로 바꾼다(catalog movedModels).
 *  지금 고를 수 있는 이름은 그대로 둔다: 카탈로그에서 뺐어도 그 컴퓨터의 목록에 남아 있으면(API 키 로그인) 그 이름으로 뜬다.
 *  표에 없는 이름도 그대로 돌려준다 — 틀린 이름을 거절하는 일은 modelAllowed 가 한다.
 */
export function currentModel(
  moved: Record<string, string> | undefined, catalogChoices: readonly string[] | undefined, menu: ModelMenu | null | undefined, v: string,
): string {
  if (!v || modelAllowed(catalogChoices, menu, v)) return v;
  return moved && Object.hasOwn(moved, v) ? moved[v]! : v;
}

/** 서버 검사용 — 강도 값 자체를 아나: 카탈로그의 강도 선택지이거나, 그 컴퓨터의 목록이 그 모델에 대해 말한 강도(순수). */
export function effortAllowed(catalogChoices: readonly string[] | undefined, menu: ModelMenu | null | undefined, model: string | undefined, v: string): boolean {
  return !!catalogChoices?.includes(v) || (!!model && !!menu?.efforts[model]?.includes(v));
}

/** 그 모델이 받는 강도 — 그 컴퓨터의 목록이 알면 그것(withModelMenu 와 같은 우선), 아니면 카탈로그(순수). 둘 다 모르면 undefined(거르지 않는다). */
export function modelEfforts(catalog: Record<string, string[]> | undefined, menu: ModelMenu | null | undefined, model: string): string[] | undefined {
  return menu?.efforts[model] ?? catalog?.[model];
}

/**
 * 목록 읽기 기억(순수 — 읽기·시계는 부르는 쪽이 준다). 격리 멤버 홈 읽기는 멤버 경계 왕복이라(0.5~1초) 생성폼·세션 만들기를 붙잡지 않게:
 *  · 기억이 있으면 **바로 준다**. 오래됐으면(ttl) 뒤에서 새로 읽는다(지난 값을 주며 갱신).
 *  · 같은 키의 읽기는 하나만 돈다 — 탭 여럿 · 노드 축 재조회가 겹쳐도 왕복은 한 번.
 *  · 기억이 없거나 fresh(카탈로그에 없는 모델을 검사할 때)면 기다리되 timeout 까지만 — 넘으면 지난 값(없으면 null)을 주고,
 *    그 값을 retryMs 동안 기억해 둔다(느린 동안 부를 때마다 timeout 을 다시 치르지 않게). 읽기는 계속 돌고 끝나면 기억을 갈아 끼운다.
 *  · 읽기가 던지면 null(카탈로그로)을 기억한다.
 */
export function makeMenuMemo(
  load: (key: string) => Promise<ModelMenus | null>,
  o: { now?: () => number; ttlMs?: number; timeoutMs?: number; retryMs?: number } = {},
): (key: string, opts?: { fresh?: boolean }) => Promise<ModelMenus | null> {
  const now = o.now ?? Date.now;
  const ttl = o.ttlMs ?? 5 * 60_000, timeout = o.timeoutMs ?? 3_000, retry = o.retryMs ?? 30_000;
  const memo = new Map<string, { at: number; v: ModelMenus | null }>();
  const inflight = new Map<string, Promise<ModelMenus | null>>();
  const refresh = (key: string): Promise<ModelMenus | null> => {
    let p = inflight.get(key);
    if (!p) {
      p = load(key).catch(() => null)
        .then((v) => { memo.set(key, { at: now(), v }); return v; })
        .finally(() => { inflight.delete(key); });
      inflight.set(key, p);
    }
    return p;
  };
  return async (key, opts = {}) => {
    const hit = memo.get(key);
    if (hit && !opts.fresh) {
      if (now() - hit.at >= ttl) void refresh(key);
      return hit.v;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<"timeout">((r) => { timer = setTimeout(() => r("timeout"), timeout); });
    const v = await Promise.race([refresh(key), late]).finally(() => clearTimeout(timer));
    if (v !== "timeout") return v;
    const stale = hit?.v ?? null;
    if (inflight.has(key)) memo.set(key, { at: now() - ttl + retry, v: stale });
    return stale;
  };
}

/**
 * #6782 — 옮겨 온 클로드 대화를 이어 열 때 `--model` 에 쓸 값(순수). 빈 글이면 세션의 flags 대로 뜬다.
 * 별칭(opus)은 뜨는 컴퓨터의 Claude Code 가 제 버전대로 푼다. 버전이 다른 곳으로 옮기면 모델이 말없이 바뀌고, 캐시는 모델마다 따로라
 * 대화 전체를 다시 쓴다(실측 2026-12-23: 2.1.353 은 opus-5-5, 2.1.355 는 opus-5-6 · 캐시 읽기 130,724 → 0). 정확한 이름을 주면
 * 버전이 달라도 이어진다. Bedrock · Vertex 를 거치는 컴퓨터는 모델 이름이 달라 쓰지 않는다.
 */
export function resumeModelArg(
  harness: string, input: { resume?: string; resumeModel?: string }, env: NodeJS.ProcessEnv = process.env,
): string {
  if (harness !== "claude" || !input.resume || env.CLAUDE_CODE_USE_BEDROCK || env.CLAUDE_CODE_USE_VERTEX) return "";
  const model = input.resumeModel ?? "";
  return /^(?:claude-[a-z0-9-]{1,60}|fable|opus|sonnet|haiku)$/.test(model) ? model : "";
}
