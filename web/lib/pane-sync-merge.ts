// lib/pane-sync-merge.ts — 곁칸 상태 맞추기(#6256)의 **순수 규칙**. 화면 · 저장소 · 서버를 모른다(시험이 값으로 잰다).
//  배선(저장소 열쇠 · 서버 왕복 · 사건)은 web/v2/pane-sync.ts, 서버 쪽 정본 규격은 src/v6/pane-state-store.ts.
//
//  ── 이 파일이 정하는 것 ──
//   ① 저장소마다 «이 기기 저장값 ↔ 서버 항목» 을 오가는 꼴(flat · build) — 무엇을 맞추고 무엇을 이 기기에 남기나.
//   ② 항목마다 이 창 값 · 서버 값 · 기준판에서 무엇을 고르나(mergeEntries) · 무엇을 보내나(planPush).
//   ③ 서버와 같은 자(키 · 값 모양 · 웹 주소는 http(s) 만) — 서버가 버릴 값을 보내지 않고, 서버에서 온 값도 한 번 더 거른다.
//
//  ── ⚠ 배치에서 맞추지 않는 것 ──
//  배치(layout)는 프로젝트마다 한 벌을 그 프로젝트의 세션들이 같이 쓰는데, 그 안에 «지금 보는 세션» 에 따라 화면이 스스로 고쳐 적는 값이
//   섞여 있다 — 켜진 탭(act) · 뷰어 탭(그 세션이 펴 둔 파일만 선다, #5577) · 접힘(sideOn · bottomOn). 두 기기가 같은 프로젝트의 **다른
//   세션**을 보고 있을 때 이것들까지 맞추면, 받은 쪽이 제 세션에 맞게 고쳐 적고 그걸 다시 보내 둘이 끝없이 주고받는다.
//   그래서 탭 목록(main · side · bottom · pin — 뷰어 탭 빼고)만 맞추고 나머지는 이 기기 값을 지킨다. 켜진 탭과 뷰어 탭은 세션마다
//   따로 맞춘다(act · viewers 저장소). `last`(처음 여는 프로젝트가 물려받을 배치) · `seeded`(한 번만 하는 이관 표식)도 이 기기 것이다.
import { tabBase } from './tab-key.js';

export type Flat = Record<string, unknown>;
/** 서버 저장소 이름 — src/v6/pane-state-store.ts PANE_STATE_STORES 와 짝(src/v6/pane-state.test.ts 가 소스에서 읽어 잠근다). */
export type PaneStoreName = 'layout' | 'act' | 'web' | 'viewer' | 'viewers' | 'kdoc' | 'apps';
export const PANE_SYNC_STORES: readonly PaneStoreName[] = ['layout', 'act', 'web', 'viewer', 'viewers', 'kdoc', 'apps'];
/** 이미 떠 있는 탭의 «내용» 을 담는 저장소 — 사람이 그 창에 돌아왔을 때 따라간다(v2/pane-sync.ts 머리말). */
export const CONTENT_STORES: ReadonlySet<PaneStoreName> = new Set(['web', 'viewer', 'kdoc']);

/** 저장소 하나의 꼴 — 이 기기 저장값 ↔ 서버 항목. */
export interface PaneAdapter {
  name: PaneStoreName;
  /** 이 기기 저장값 → 서버 모양의 항목들(맞출 수 없는 항목은 빠진다 — 그건 이 기기에만 남는다). */
  flat(local: unknown): Flat;
  /** 맞춘 항목들 + 이 기기 저장값(이 기기에만 남는 부분) → 새 저장값. */
  build(entries: Flat, prev: unknown): unknown;
  /** 기기가 **처음** 맞출 때 같은 항목이 양쪽에 다르게 있으면 — 있으면 둘을 합친 값을, 없으면 서버 값을 쓴다(mergeEntries 'first').
   *  탭 목록처럼 «둘 다 열어 둔 것» 이 뜻인 저장소만 갖는다 — 맥북에만 열어 둔 탭이 첫 맞춤에서 사라지지 않게. */
  unite?: (local: unknown, server: unknown) => unknown;
}

export const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const CTRL = /[\u0000-\u001f\u007f]/;
const line = (v: unknown, max: number): string | null => (typeof v === 'string' && v.length > 0 && v.length <= max && !CTRL.test(v) ? v : null);
/** 서버의 일반 키 자(src/v6/pane-state-store.ts KEY_RE)와 같다. */
export const KEY_OK = /^[^\s\p{Cc}<>"'`\\]{1,200}$/u;
/** 지식 문서 탭 키 `<프로젝트 id>:<탭 열쇠>` — 서버 PANE_STATE_STORES.kdoc.key 와 같다. */
export const KDOC_KEY_OK = /^\d{1,12}:[A-Za-z0-9_:#-]{1,64}$/;

/** 곁칸 웹 칸에 실어도 되는 주소인가 — http(s) 만. 아니면 ''. 서버의 같은 자는 pane-state-store isPaneWebUrl.
 *  ⚠ 서버의 이 저장소는 그 사람의 토큰이면 누구든(그 사람의 AI 세션 포함) 쓸 수 있고, 받은 주소는 웹 칸의 iframe src 로 그대로 실린다 —
 *   `javascript:` 가 들어오면 라이블리 화면 안에서 실행되는 문이 된다. */
export function safeWebUrl(v: unknown): string {
  const s = line(v, 4096);
  if (!s || !/^https?:\/\//i.test(s)) return '';
  try { const u = new URL(s); return u.protocol === 'http:' || u.protocol === 'https:' ? s : ''; } catch (_) { return ''; }
}

/** 탭 열쇠 목록 — 문자열만 · 겹침 없이 · 상한까지. 배열이 아니면 null. */
export function tabList(v: unknown, max: number): string[] | null {
  if (!Array.isArray(v)) return null;
  const out: string[] = [];
  for (const x of v) { const s = line(x, 64); if (s && !out.includes(s)) out.push(s); if (out.length >= max) break; }
  return out;
}

/** 키 → 값 저장소 하나(서버와 같은 자로 거른다 — 못 받는 항목은 이 기기에만 남는다). */
export function mapAdapter(name: PaneStoreName, clean: (v: unknown) => unknown | null, keyOk: RegExp = KEY_OK): PaneAdapter {
  return {
    name,
    flat(local) {
      const out: Flat = {};
      if (!isObj(local)) return out;
      for (const [k, v] of Object.entries(local)) { if (!keyOk.test(k)) continue; const c = clean(v); if (c !== null && c !== undefined) out[k] = c; }
      return out;
    },
    build(entries, prev) {
      //  이 기기에만 남는 항목(서버 자를 못 넘는 것)을 앞에 — 곁칸 코드의 상한은 앞(오래된 것)부터 접는다.
      const out: Flat = {};
      if (isObj(prev)) for (const [k, v] of Object.entries(prev)) { if (!keyOk.test(k) || clean(v) === null || clean(v) === undefined) out[k] = v; }
      for (const [k, v] of Object.entries(entries)) out[k] = v;
      return out;
    },
  };
}

// ── 배치 — 탭 목록만 맞춘다(머리말 ⚠) ─────────────────────────────────────────────────
/** 뷰어(파일) 탭인가 — 그 세션이 펴 둔 파일만 서는 탭이라 배치로 맞추지 않는다(viewers 저장소가 세션마다 맞춘다). */
export const isViewerTab = (k: string): boolean => tabBase(k) === 'editor';
const ZONES = ['main', 'side', 'bottom'] as const;
export interface SharedLayout { main: string[]; side: string[]; bottom: string[]; pin: string[] }
/** 배치 하나 → 맞추는 부분(탭 목록 · 고정 — 뷰어 탭 빼고). 객체가 아니면 null. */
export function sharedLayout(l: unknown): SharedLayout | null {
  if (!isObj(l)) return null;
  const keys = (v: unknown): string[] => (tabList(v, 200) || []).filter((k) => !isViewerTab(k));
  return { main: keys(l.main), side: keys(l.side), bottom: keys(l.bottom), pin: keys(l.pin) };
}
/** 맞춘 배치 + 이 기기의 옛 배치 → 새 배치. 켜진 탭 · 접힘 · 뷰어 탭은 이 기기 것을 지킨다(뷰어 탭은 그 칸의 끝 — 화면이 세션에 맞게 다시 고른다). */
export function withDeviceLayout(shared: unknown, prev: unknown): Record<string, unknown> {
  const s = sharedLayout(shared) || { main: [], side: [], bottom: [], pin: [] };
  const p = isObj(prev) ? prev : {};
  const out: Record<string, unknown> = { ...p };
  for (const z of ZONES) {
    const mine = (tabList(p[z], 200) || []).filter(isViewerTab).filter((k) => !s[z].includes(k));
    out[z] = [...s[z], ...mine];
  }
  out.pin = [...s.pin, ...(tabList(p.pin, 200) || []).filter(isViewerTab).filter((k) => !s.pin.includes(k))];
  if (!isObj(p.act)) out.act = { main: 'sessions', side: null, bottom: null };
  if (typeof p.sideOn !== 'boolean') out.sideOn = true;
  if (typeof p.bottomOn !== 'boolean') out.bottomOn = false;
  return out;
}
/** 배치 저장값 { last, p: { [프로젝트 id]: Layout }, seeded } ↔ 항목 `p:<프로젝트 id>`. last · seeded 는 이 기기 것이다. */
/** 두 배치의 탭 목록을 합친다 — 서버 순서를 그대로 두고, 이 기기에만 있는 탭을 그 칸 뒤에 붙인다(다른 칸에 이미 있는 탭은 다시 넣지 않는다). */
export function uniteLayouts(local: unknown, server: unknown): SharedLayout {
  const s = sharedLayout(server) || { main: [], side: [], bottom: [], pin: [] };
  const l = sharedLayout(local) || { main: [], side: [], bottom: [], pin: [] };
  const all = new Set<string>([...s.main, ...s.side, ...s.bottom]);
  const out: SharedLayout = { main: [...s.main], side: [...s.side], bottom: [...s.bottom], pin: [...s.pin] };
  for (const z of ZONES) for (const k of l[z]) if (!all.has(k)) { out[z].push(k); all.add(k); }
  for (const k of l.pin) if (!out.pin.includes(k) && all.has(k)) out.pin.push(k);
  return out;
}
export const layoutAdapter: PaneAdapter = {
  name: 'layout',
  unite: uniteLayouts,
  flat(local) {
    const out: Flat = {};
    if (!isObj(local) || !isObj(local.p)) return out;
    for (const [pid, l] of Object.entries(local.p)) {
      if (!/^\d{1,12}$/.test(pid)) continue;
      const s = sharedLayout(l);
      if (s) out['p:' + pid] = s;
    }
    return out;
  },
  build(entries, prev) {
    const st = isObj(prev) ? prev : {};
    const prevP = isObj(st.p) ? st.p : {};
    const p: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(entries)) { if (k.startsWith('p:') && isObj(v)) { const pid = k.slice(2); p[pid] = withDeviceLayout(v, prevP[pid]); } }
    return { ...st, p };
  },
};

/** 저장소 이름 → 꼴. 키(localStorage)는 배선(v2/pane-sync.ts)이 붙인다. */
export const PANE_ADAPTERS: Readonly<Record<PaneStoreName, PaneAdapter>> = {
  layout: layoutAdapter,
  act: mapAdapter('act', (v) => {
    if (!isObj(v)) return null;
    const out: Record<string, string> = {};
    for (const z of ZONES) { const s = line(v[z], 64); if (s) out[z] = s; }
    return Object.keys(out).length ? out : null;
  }),
  web: mapAdapter('web', (v) => safeWebUrl(v) || null),
  viewer: mapAdapter('viewer', (v) => line(v, 2048)),
  viewers: mapAdapter('viewers', (v) => tabList(v, 100)),
  kdoc: mapAdapter('kdoc', (v) => {
    if (!isObj(v)) return null;
    const n = line(v.n, 200);
    if (!n) return null;
    const t = line(v.t, 300);
    return t ? { n, t } : { n };
  }, KDOC_KEY_OK),
  apps: {
    name: 'apps',
    flat: (local) => { const l = tabList(local, 40); return l && l.length ? { list: l } : {}; },
    build: (entries) => tabList(entries.list, 40) || [],
    //  사람이 더한 기본 앱 — 두 기기에서 각각 더한 것을 다 남긴다(항목 값은 { list } 꼴이 아니라 목록 그 자체로 온다 — flat 의 값).
    unite: (local, server) => {
      const pick = (v: unknown): string[] => (isObj(v) ? tabList(v.list, 40) : tabList(v, 40)) || [];
      return tabList([...pick(server), ...pick(local)], 40) || [];
    },
  },
};

// ── 비교 — 객체 키 순서는 보지 않는다(jsonb 가 다시 늘어놓는다), 배열 순서는 본다(뜻이다) ─────────────
function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (isObj(v)) { const o: Record<string, unknown> = {}; for (const k of Object.keys(v).sort()) o[k] = sortKeys(v[k]); return o; }
  return v;
}
export const canon = (v: unknown): string => JSON.stringify(sortKeys(v));

// ── 합치기 — 이 창의 값 · 서버 값 · 기준판 → 둘 값 · 새 기준판 · 서버 값으로 바뀐 항목 ─────────────────
export type MergeMode = 'first' | 'server' | 'normal';
export interface MergeOut {
  /** 이 기기에 둘 항목(서버 순서 먼저 — 서버는 오래 안 쓴 것부터 준다 — 이 창에만 있는 것은 뒤). */
  entries: Flat;
  /** 새 기준판 — 서버 값(서버에 없으면 없음). 이 창이 고친 항목은 기준판과 달라 다음 보내기에 실린다. */
  base: Record<string, string>;
  /** 서버 값을 받아 이 기기 값이 바뀐 항목(들어옴 · 바뀜 · 지워짐). */
  changed: string[];
  /** 이 창이 고쳐 아직 서버에 없는 항목이 있나(곧 보낸다). */
  pending: boolean;
}
/**
 * 항목마다 고른다 — 이 창이 안 고친 항목(지금 값 = 기준판)은 서버 값, 고친 항목은 이 창 값(곧 보낸다).
 *  mode
 *   · 'normal' — 기준판이 있다(이 창이 서버와 맞춘 뒤).
 *   · 'server' — 이 기기가 전에 맞춘 적이 있는데 이 창은 처음이다: **서버가 이긴다**(지금 값을 기준판으로 본다). 창을 닫기 전에
 *                못 보낸 고침은 잃는다 — 대신 다른 기기에서 닫은 탭 · 지운 주소가 이 기기의 옛 사본에서 되살아나 다시 올라가지 않는다.
 *   · 'first'  — 이 기기가 처음 맞춘다: **합친다** — 이 기기에만 있는 항목은 올리고, 둘 다 있는 항목은 합칠 줄 알면(unite — 배치 · 기본 앱)
 *                합치고 아니면 서버가 이긴다(옛 기억을 잃지 않는다 — 맥북에만 열어 둔 탭이 첫 맞춤에서 사라지지 않는다).
 */
export function mergeEntries(local: Flat, server: Flat, base: Readonly<Record<string, string>>, mode: MergeMode, unite?: (local: unknown, server: unknown) => unknown): MergeOut {
  const entries: Flat = {};
  const nextBase: Record<string, string> = {};
  const changed: string[] = [];
  let pending = false;
  const keys = [...new Set([...Object.keys(server), ...Object.keys(local)])];
  for (const k of keys) {
    const l = k in local ? canon(local[k]) : undefined;
    const s = k in server ? canon(server[k]) : undefined;
    const b = mode === 'normal' ? base[k] : mode === 'server' ? l : (s !== undefined ? l : undefined);
    if (s !== undefined) nextBase[k] = s;
    //  처음 맞추는데 양쪽에 다르게 있고 합칠 줄 아는 저장소면 — 합친 값(서버와 다르면 올리고, 이 기기와 다르면 받은 것으로 알린다).
    if (mode === 'first' && unite && l !== undefined && s !== undefined && l !== s) {
      const u = unite(local[k], server[k]);
      const cu = canon(u);
      entries[k] = u;
      if (cu !== l) changed.push(k);
      if (cu !== s) pending = true;
      continue;
    }
    if (l === b) {
      if (s !== undefined) entries[k] = server[k];
      if (s !== l) changed.push(k);
    } else {
      if (l !== undefined) entries[k] = local[k];
      if (l !== s) pending = true;
    }
  }
  return { entries, base: nextBase, changed, pending };
}

/** 보낼 것 — 기준판과 다른 항목은 set, 기준판에만 있는 항목은 del. */
export function planPush(local: Flat, base: Readonly<Record<string, string>>): { set: Flat; del: string[] } {
  const set: Flat = {};
  const del: string[] = [];
  for (const [k, v] of Object.entries(local)) if (base[k] !== canon(v)) set[k] = v;
  for (const k of Object.keys(base)) if (!(k in local)) del.push(k);
  return { set, del };
}

/**
 * 폭주 막이 — 사람이 손대지 않았는데 보내기가 몰리면(1분에 limit 번 넘게) 멈춘다. 받은 것을 고쳐 적고 그걸 다시 보내는 고리가
 *  어디서 생기든, 서버와 그 사람의 모든 창을 두드리는 것만은 막는다. 사람이 이 창을 만지면(lastInput) 다시 보낸다.
 *  AI 가 데스크톱 앱 탭을 옮기는 것처럼 사람 손 없이 보내는 일은 1분에 몇 번이라 걸리지 않는다.
 */
export function pushStorm(times: readonly number[], now: number, lastInput: number, limit = 30, windowMs = 60_000): boolean {
  if (now - lastInput < windowMs) return false;
  let n = 0;
  for (const t of times) if (now - t < windowMs) n++;
  return n >= limit;
}
