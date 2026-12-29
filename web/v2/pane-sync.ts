// v2/pane-sync.ts — 곁칸 상태의 정본은 서버(#6256).
//
// ── 무엇이 문제였나 (상민님 2026-12-15) ─────────────────────────────────────────
//  «세션 곁칸에 열린 앱들이랑 그 앱 안에서 열린 탭들(웹 앱 안에 열린 탭들 등)이 공유가 안 돼서 내 맥미니에서 열었던 게
//   맥북에는 안 보이고 그럼»
//  곁칸 상태(어떤 앱 · 탭이 떠 있나, 켜 둔 탭, 웹 탭 주소, 뷰어 파일, 지식 문서 탭, 기본 앱)는 이 브라우저(localStorage)에만
//   있었다 — #2460 이 «이 창의 사실»로 분류했다. 그래서 맥미니 · 맥북 · 데스크톱 앱 · 브라우저마다 곁칸이 따로 놀았다.
//   이 모듈이 그 저장소들을 서버(src/v6/pane-state-store.ts)와 맞춘다.
//
// ── 방식 — 셸 개인화(shell-prefs.ts)와 같은 뼈대, 맞추는 단위는 «항목» ─────────────────
//  · 서버가 정본 · localStorage 는 첫 그림용 사본이다. 곁칸 코드는 지금처럼 localStorage 를 읽고 쓰고, 서버와는 이 모듈만 오간다.
//  · 단위는 저장소 통째가 아니라 **항목**(세션 하나의 웹 주소 · 프로젝트 하나의 배치)이다 — 두 기기가 서로 다른 항목을 동시에 고친다.
//  · 기준판(bases) — 항목마다 «서버와 같다고 아는 값». 이 창이 고친 항목 = 지금 값 ≠ 기준판. 보낼 때는 그것만, 받을 때는 그 밖의
//    항목만 서버 값으로 덮는다(이 창이 고쳤는데 아직 못 보낸 항목을 서버의 옛 값으로 되돌리지 않게).
//  · 받는 때: 부팅 · 다른 창이 저장했다는 사건(live-sync «pane») · 창이 다시 보일 때.
//  · 보내는 때: 곁칸이 저장소를 고칠 때마다(paneSyncTouch) 짧게 모아서. 부르는 자리를 놓쳤어도 몇 초마다 한 번 훑어 따라잡는다.
//
// ── ⚠ 맞추지 않는 것 — 기기의 화면 사실 · 보는 세션에 따라 화면이 스스로 고쳐 적는 값 ────────────
//  배치(layout)는 프로젝트마다 한 벌을 그 프로젝트의 세션들이 같이 쓴다. 그런데 그 안에 «지금 보는 세션» 에 따라 화면이 스스로 고쳐
//   적는 값이 섞여 있다 — 켜진 탭(act) · 뷰어 탭(그 세션이 펴 둔 파일만 선다, #5577) · 접힘(sideOn · bottomOn). 두 기기가 같은
//   프로젝트의 **다른 세션**을 보고 있을 때 이 값들까지 맞추면, 받은 쪽이 제 세션에 맞게 고쳐 적고 그걸 다시 보내 끝없이 주고받는다.
//   그래서 배치에서는 탭 목록(main · side · bottom · pin — 뷰어 탭 빼고)만 맞추고 나머지는 이 기기 값을 지킨다.
//   켜진 탭과 뷰어 탭은 **세션마다**(act · viewers 저장소) 맞춘다 — 같은 세션을 다른 기기에서 열면 그대로 돌아온다.
//  배치의 `last`(처음 여는 프로젝트가 물려받을 배치) · `seeded`(한 번만 하는 이관 표식)도 이 기기 것이다.
//  곁칸 폭 · 높이 · 접힘(pn_view_by_sess) · 배율 · 머리 줄 높이는 그 기기의 화면 크기에 딸린 것이라 이 모듈이 다루지 않는다.
//
// ── ⚠ 이미 떠 있는 탭의 «내용»은 사람이 이 창에 돌아왔을 때 따라간다 ─────────────────────
//  다른 기기에서 웹 탭 주소가 바뀌었다고 지금 떠 있는 페이지를 바로 옮기지 않는다. 두 기기의 웹 탭이 둘 다 떠 있으면 한쪽의 이동
//   (리다이렉트 포함 — 데스크톱 앱은 그것까지 적는다)이 다른 쪽을 옮기고, 그쪽의 리다이렉트가 다시 이쪽을 옮겨 끝없이 오갈 수 있다
//   (로그인 페이지처럼 열 때마다 다른 주소로 가는 사이트). 사람이 보고 있지 않은 기기의 페이지를 몰래 바꿀 까닭도 없다.
//  그래서 «무엇이 열려 있나»(탭 구성 · 켜진 탭)는 바로 따라가고, 이미 떠 있는 탭의 **내용**(웹 주소 · 뷰어 파일 · 지식 문서)은
//   사람이 이 창에 돌아왔을 때(창이 다시 보이거나 · 창을 고르거나 · 이 창을 누르거나 칠 때) 따라간다 — PaneSyncEvent.content.
//
// ── ⚠ 웹 주소는 http(s) 만 ────────────────────────────────────────────────────────
//  서버의 이 저장소는 그 사람의 토큰이면 누구든(그 사람의 AI 세션 포함) 쓸 수 있다. 받은 주소는 웹 칸의 iframe src 로 그대로 실린다 —
//   `javascript:` 가 들어오면 라이블리 화면 안에서 실행되는 문이 된다. 서버도 막지만(pane-state-store isPaneWebUrl) 여기서도 한 번 더 막는다.
import { api, wsKey } from '../core.js';
import { EMBEDDED } from './embed.js';
import { onPaneEvent } from './live-sync.js';
import { bindUrlStore } from './browser-tabs.js';
import { CONTENT_STORES, PANE_ADAPTERS, PANE_SYNC_STORES, canon, isObj, mergeEntries, planPush, pushStorm, type Flat, type MergeMode, type PaneAdapter, type PaneStoreName } from '../lib/pane-sync-merge.js';
export { safeWebUrl, type PaneStoreName } from '../lib/pane-sync-merge.js';

// ── 저장소 열쇠 — 곁칸 코드는 모두 여기서 가져다 쓴다(키 문자열은 한 파일에 한 벌 · #1875 E7) ──────────
//  워크스페이스의 내용(세션 · 프로젝트 id)을 가리키므로 워크스페이스별이다(wsKey — primary 는 접미사 없이 옛 키 그대로라 쓰던 기억이 산다).
/** 프로젝트마다 곁칸 · 가운데 · 아래 칸에 떠 있는 탭 — { last, p: { [프로젝트 id]: Layout }, seeded } (v2/panes.ts). */
export const PANE_LAYOUT_KEY = wsKey('lively_panes_layout_v2');
/** 세션마다 마지막으로 켜 둔 탭 — { [세션 id | p<프로젝트 id>]: { main?, side?, bottom? } }. */
export const PANE_ACT_KEY = wsKey('pn_act_by_sess');
/** 웹 탭의 주소 — { [슬롯 키(세션 id · 세션 id#n)]: 주소 } (panes-parts webPart · browser-tabs). */
export const PANE_WEB_URL_KEY = wsKey('pn_web_url');
/** 뷰어 탭이 펴 둔 파일 — { [슬롯 키]: 경로 } (panes-kit rememberViewerPath). */
export const PANE_ED_PATH_KEY = wsKey('pn_ed_path');
/** 세션마다 열어 둔 뷰어 탭 — { [세션 열쇠]: 탭 열쇠[] } (panes-kit noteViewerTabs · #5577). */
export const PANE_ED_TABS_KEY = wsKey('pn_ed_tabs');
/** 지식 문서 탭이 펴 둔 문서 — { [<프로젝트 id>:<탭 열쇠>]: { n, t? } } (panes-kit rememberKdoc). */
export const PANE_KDOC_KEY = wsKey('pn_kdoc_v1');
/** 사람이 더한 기본 앱(#5319) — 탭 열쇠[]. */
export const PANE_DEFAULT_APPS_KEY = wsKey('v2.side.defaultApps');
/** 이 기기가 서버와 한 번이라도 맞춘 적이 있나(첫 맞춤만 합치기 — lib/pane-sync-merge mergeEntries). 사람이 바뀌면 local-owner 가 함께 지운다. */
const SEEN_KEY = wsKey('pn_sync_seen');

const KEY_OF: Readonly<Record<PaneStoreName, string>> = {
  layout: PANE_LAYOUT_KEY, act: PANE_ACT_KEY, web: PANE_WEB_URL_KEY, viewer: PANE_ED_PATH_KEY,
  viewers: PANE_ED_TABS_KEY, kdoc: PANE_KDOC_KEY, apps: PANE_DEFAULT_APPS_KEY,
};
//  데스크톱 앱 탭 대장(browser-tabs)은 화면 모듈을 들이지 않으므로 웹 칸 주소 열쇠와 «고쳤다» 알림을 여기서 꽂는다(그 모듈 머리말).
bindUrlStore(PANE_WEB_URL_KEY, () => paneSyncTouch());
interface SyncStore extends PaneAdapter { key: string }
const STORES: readonly SyncStore[] = PANE_SYNC_STORES.map((name) => ({ ...PANE_ADAPTERS[name], key: KEY_OF[name] }));

// ── 바깥(곁칸 셸)에 알리기 ──────────────────────────────────────────────────────────
export interface PaneSyncEvent {
  /** 서버 값을 받아 바뀐 저장소 → 항목들. */
  changed: Partial<Record<PaneStoreName, ReadonlySet<string>>>;
  /** 이미 떠 있는 탭의 **내용**(웹 주소 · 뷰어 파일 · 지식 문서)도 따라가도 되나 — 사람이 이 창에 있다(머리말 ⚠). */
  content: boolean;
}
const listeners = new Set<(ev: PaneSyncEvent) => void>();
/** 서버에서 받은 곁칸 상태가 이 기기 저장소에 얹혔다 — 곁칸 셸이 다시 읽어 그린다. 돌려주는 함수로 끊는다. */
export function onPaneSync(fn: (ev: PaneSyncEvent) => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
function emit(ev: PaneSyncEvent): void {
  for (const fn of [...listeners]) { try { fn(ev); } catch (_) { /* 한 화면이 넘어져도 나머지는 그린다 */ } }
}

// ── 이 기기 저장소 ───────────────────────────────────────────────────────────────
function readRaw(key: string): string | null { try { return localStorage.getItem(key); } catch (_) { return null; } }
function parse(raw: string | null): unknown { if (raw == null) return null; try { return JSON.parse(raw); } catch (_) { return null; } }
function writeLocal(st: SyncStore, v: unknown): void {
  try {
    const empty = Array.isArray(v) ? !v.length : !isObj(v) || !Object.keys(v).length;
    if (empty) localStorage.removeItem(st.key); else localStorage.setItem(st.key, JSON.stringify(v));
  } catch (_) { /* 저장이 막힌 문맥 — 이번 화면은 그대로다 */ }
}

// ── 서버 왕복 ─────────────────────────────────────────────────────────────────────
const API = '/api/ui/v6/pane-state';
/** 이 창의 표식 — 서버가 «바뀌었다» 사건에 실어 돌려준다. 제 사건은 건너뛴다. */
const ORIGIN = ((): string => { try { return crypto.randomUUID().replace(/-/g, '').slice(0, 24); } catch (_) { return Math.random().toString(36).slice(2) + Date.now().toString(36); } })();
const CHUNK = 150;          // 한 번에 보내는 항목 수(첫 이관은 수백 항목일 수 있다 — 서버 본문 상한 256kb)
const SWEEP_MS = 4_000;     // 부르는 자리를 놓친 고침을 따라잡는 간격
const DEBOUNCE_MS = 450;

type Reason = 'boot' | 'remote' | 'visible';
let started = false;
/** 저장소 → 항목 → «서버와 같다고 아는 값». null = 아직 서버와 맞추지 못했다 — 그동안은 보내지 않는다(서버 정본을 받기도 전에 옛 사본으로 덮지 않게). */
let bases: Record<string, Record<string, string>> | null = null;
/** 마지막으로 본 저장값(글자 그대로) — 훑기가 바뀐 저장소만 다시 읽게. */
const lastRaw = new Map<string, string | null>();
let busy = false;
let wantPull: Reason | null = null;
let wantFlush = false;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retries = 0;
/** 서버에서 받았지만 아직 떠 있는 탭에 얹지 않은 «내용» 변화(머리말 ⚠) — 사람이 돌아오면 한 번에 알린다. */
let heldContent: Partial<Record<PaneStoreName, Set<string>>> = {};
/** 폭주 막이(lib/pane-sync-merge pushStorm) — 실제로 보낸 때들 · 사람이 이 창을 마지막으로 만진 때 · 막혀 쥐고 있나. */
const pushTimes: number[] = [];
let lastInput = Date.now();
let stormHeld = false;
/** 다른 창의 저장 사건이 몰려 올 때(첫 이관은 조각 여럿) 한 번만 묻는다. */
let remoteTimer: ReturnType<typeof setTimeout> | null = null;
const REMOTE_GATHER_MS = 150;

const strongest = (a: Reason | null, b: Reason): Reason => (a === 'boot' || b === 'boot' ? 'boot' : a === 'visible' || b === 'visible' ? 'visible' : 'remote');

function kick(): void {
  if (busy) return;
  busy = true;
  void (async () => {
    try {
      while (wantPull || wantFlush) {
        if (wantPull) { const r = wantPull; wantPull = null; await doPull(r); continue; }
        wantFlush = false;
        await doFlush();
      }
    } finally { busy = false; }
  })();
}

function requestPull(r: Reason): void { wantPull = strongest(wantPull, r); kick(); }
function requestFlush(ms = DEBOUNCE_MS): void {
  if (!bases) return;
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = setTimeout(() => { flushTimer = null; wantFlush = true; kick(); }, ms);
}

/** 곁칸 코드가 이 모듈이 맞추는 저장소를 고쳤다 — 짧게 모아 서버에 보낸다. 어디서 불러도 된다(맞추지 않는 문맥에선 아무 일도 안 한다). */
export function paneSyncTouch(): void {
  if (!started) return;
  requestFlush();
}

function isStateResponse(v: any): v is { entries: Record<string, Flat>; saved: boolean } {
  return !!v && typeof v === 'object' && typeof v.saved === 'boolean' && isObj(v.entries);
}

async function doPull(reason: Reason): Promise<void> {
  let res: any = null;
  try { res = await api(API, { revalidate: reason !== 'boot' }); } catch (_) { res = null; }
  if (!isStateResponse(res)) return;   // 옛 서버(404) · 끊김 — 이 기기 사본 그대로 간다(다음 때에 다시 묻는다)
  const seen = readRaw(SEEN_KEY) === '1';
  const mode: MergeMode = bases ? 'normal' : res.saved && seen ? 'server' : 'first';
  const next: Record<string, Record<string, string>> = {};
  const changed: Partial<Record<PaneStoreName, Set<string>>> = {};
  let pending = false;
  for (const st of STORES) {
    const raw = readRaw(st.key);
    const prev = parse(raw);
    const server = isObj(res.entries[st.name]) ? res.entries[st.name] : {};
    const m = mergeEntries(st.flat(prev), st.flat(st.build(server, null)), bases?.[st.name] ?? {}, mode, st.unite);
    next[st.name] = m.base;
    if (m.pending) pending = true;
    if (m.changed.length) {
      const built = st.build(m.entries, prev);
      if (JSON.stringify(built) !== raw) writeLocal(st, built);
      changed[st.name] = new Set(m.changed);
    }
    lastRaw.set(st.key, readRaw(st.key));
  }
  bases = next;
  try { localStorage.setItem(SEEN_KEY, '1'); } catch (_) { /* 표식을 못 남기면 다음 창도 «처음» 으로 합친다 — 잃는 것은 없다 */ }
  //  내용 저장소의 변화 — 사람이 이 창에 있을 때(부팅 · 다시 보임)만 떠 있는 탭에 얹는다. 아니면 쥐고 있다가 돌아오면(머리말 ⚠).
  announce(changed, reason !== 'remote');
  if (pending) requestFlush(0);
}

async function doFlush(): Promise<void> {
  if (!bases) return;
  const now = Date.now();
  while (pushTimes.length && now - pushTimes[0] > 60_000) pushTimes.shift();
  if (pushStorm(pushTimes, now, lastInput)) {
    //  사람 손 없이 보내기가 몰렸다 — 받은 것을 고쳐 적고 다시 보내는 고리일 수 있다. 사람이 이 창을 만질 때까지 쥔다(이 기기 사본엔 남아 있다).
    if (!stormHeld) console.warn('[pane-sync] 사람 손 없이 저장이 몰려 잠시 멈춥니다 — 이 창을 누르면 이어서 보냅니다.');
    stormHeld = true;
    return;
  }
  const plans: Array<{ store: PaneStoreName; set: Flat; del: string[] }> = [];
  for (const st of STORES) {
    const raw = readRaw(st.key);
    lastRaw.set(st.key, raw);
    const p = planPush(st.flat(parse(raw)), bases[st.name] ?? {});
    if (Object.keys(p.set).length || p.del.length) plans.push({ store: st.name, ...p });
  }
  if (!plans.length) return;
  //  잘라 보낸다 — 첫 이관은 수백 항목일 수 있다. 조각마다 성공한 만큼만 기준판에 적는다(실패한 조각은 다음에 다시 실린다).
  const items: Array<{ store: PaneStoreName; k: string; v?: unknown; del?: true }> = [];
  for (const p of plans) {
    for (const [k, v] of Object.entries(p.set)) items.push({ store: p.store, k, v });
    for (const k of p.del) items.push({ store: p.store, k, del: true });
  }
  try {
    for (let i = 0; i < items.length; i += CHUNK) {
      const part = items.slice(i, i + CHUNK);
      const set: Record<string, Flat> = {};
      const del: Record<string, string[]> = {};
      for (const it of part) { if (it.del) (del[it.store] ??= []).push(it.k); else (set[it.store] ??= {})[it.k] = it.v; }
      //  창이 숨는 중(닫기 · 다른 앱으로)이면 keepalive — 페이지가 내려가도 요청은 끝까지 간다(본문 64KB 안일 때. 넘으면 실패로 보고 다음에 다시).
      pushTimes.push(Date.now());
      await api(API, { method: 'POST', body: JSON.stringify({ set, del, origin: ORIGIN }), ...(document.visibilityState === 'hidden' ? { keepalive: true } : {}) });
      const b = bases;
      if (!b) return;
      for (const it of part) {
        const sb = (b[it.store] ??= {});
        if (it.del) delete sb[it.k]; else sb[it.k] = canon(it.v);
      }
    }
    retries = 0;
  } catch (_) {
    //  조용히 — 이 기기 사본엔 이미 있고 기준판이 그대로라 다음 보내기에 같은 항목이 다시 실린다.
    const ms = Math.min(60_000, 2_000 * 2 ** Math.min(retries, 5));
    retries++;
    if (!retryTimer) retryTimer = setTimeout(() => { retryTimer = null; wantFlush = true; kick(); }, ms);
  }
}

/** 부르는 자리를 놓친 고침을 따라잡는다 — 저장값의 글자가 바뀐 저장소가 있으면 보내기를 건다. */
function sweep(): void {
  if (!bases || document.hidden) return;
  for (const st of STORES) {
    if (readRaw(st.key) !== (lastRaw.has(st.key) ? lastRaw.get(st.key) : undefined)) { requestFlush(0); return; }
  }
}

/** 받은 변화를 곁칸에 알린다 — 내용 저장소의 변화는 사람이 이 창에 있을 때만 떠 있는 탭에 얹고, 아니면 쥐고 있다가 돌아오면(머리말 ⚠). */
function announce(changed: Partial<Record<PaneStoreName, Set<string>>>, content: boolean): void {
  if (!content) for (const s of CONTENT_STORES) { const ks = changed[s]; if (ks) { const held = (heldContent[s] ??= new Set()); for (const k of ks) held.add(k); } }
  if (content) { for (const s of CONTENT_STORES) { const held = heldContent[s]; if (held) { const ks = (changed[s] ??= new Set()); for (const k of held) ks.add(k); } } heldContent = {}; }
  if (Object.keys(changed).length) emit({ changed, content });
}

/**
 * 같은 브라우저의 **다른 창**(탭)이 이 저장소를 고쳤다(storage 사건) — 서버를 거치지 않고 이 창의 곁칸에 알린다.
 *  맞추는 부분(flat)이 바뀐 항목만 알린다: 뷰어 탭 · 켜진 탭 · 접힘처럼 창마다 다른 값만 바뀐 쓰기는 알리지 않는다 — 두 창이 같은
 *  프로젝트의 다른 세션을 보며 서로의 쓰기에 반응해 다시 쓰는 고리가 생기지 않게(서버 왕복과 같은 규칙).
 *  보내기는 고친 그 창이 한다 — 이 창의 훑기가 같은 것을 또 보내지 않게 마지막으로 본 글자를 맞춰 둔다.
 */
function onStorage(e: StorageEvent): void {
  if (!e.key) return;
  const st = STORES.find((x) => x.key === e.key);
  if (!st) return;
  lastRaw.set(st.key, e.newValue);
  const before = st.flat(parse(e.oldValue));
  const after = st.flat(parse(e.newValue));
  const ks = new Set<string>();
  for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if ((k in before ? canon(before[k]) : undefined) !== (k in after ? canon(after[k]) : undefined)) ks.add(k);
  }
  //  ★ 그 항목은 고친 창이 서버로 보낸다 — 이 창의 기준판도 그 값으로 맞춘다. 안 맞추면 이 창은 그 값을 «내가 고쳤는데 아직 못 보낸 것» 으로
  //   읽어, 다른 기기에서 더 새 값이 왔을 때 받지 않고 옛 값을 다시 올려 덮는다(같은 브라우저 창 둘 + 다른 기기 하나의 경합).
  if (bases && ks.size) {
    const b = (bases[st.name] ??= {});
    for (const k of ks) { if (k in after) b[k] = canon(after[k]); else delete b[k]; }
  }
  if (ks.size) announce({ [st.name]: ks }, false);
}

/** 사람이 이 창에 돌아왔다 — 쥐고 있던 «내용» 변화를 떠 있는 탭에 얹는다(머리말 ⚠). 폭주 막이에 쥐고 있던 보내기도 푼다. */
function release(): void {
  lastInput = Date.now();
  if (stormHeld) { stormHeld = false; requestFlush(0); }
  const keys = Object.keys(heldContent) as PaneStoreName[];
  if (!keys.length) return;
  const changed: Partial<Record<PaneStoreName, ReadonlySet<string>>> = {};
  for (const k of keys) changed[k] = heldContent[k]!;
  heldContent = {};
  emit({ changed, content: true });
}

/**
 * 부팅 1회 — 서버 정본을 받아 이 기기 사본과 맞추고, 그 뒤로 다른 창의 저장 · 이 창의 고침을 따라간다.
 *  끼워 넣은 판(미리보기 안 라이블리)은 맞추지 않는다 — 그 판은 바깥 사람의 저장소를 쓰지도 않는다(EMBEDDED).
 */
export function startPaneSync(): void {
  if (started || EMBEDDED) return;
  started = true;
  for (const st of STORES) lastRaw.set(st.key, readRaw(st.key));
  requestPull('boot');
  onPaneEvent((ev) => {
    if (ev.origin === ORIGIN || remoteTimer) return;
    remoteTimer = setTimeout(() => { remoteTimer = null; requestPull('remote'); }, REMOTE_GATHER_MS);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { if (bases) { wantFlush = true; kick(); } return; }   // 숨기 전에 보낼 것을 보낸다(창을 닫으면 못 보낸다)
    release();
    requestPull('visible');   // 숨은 동안 놓친 사건이 있을 수 있다(스트림은 숨으면 끊긴다 — live-sync ③). 바뀐 게 없으면 304 로 끝난다
  });
  window.addEventListener('focus', release);
  //  사람이 이 창을 누르거나 쳤다 — 돌아온 것이다. 붙잡는 단계에서 보되 아무것도 막지 않는다.
  document.addEventListener('pointerdown', release, true);
  //  Esc 만 전달이 끝난 뒤에 얹는다 — 그 사이 화면이 바뀌면 창이 닫힌 것으로 보여 세션이 멈추지 않는다(lib/esc-used.ts).
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setTimeout(release); else release(); }, true);
  window.addEventListener('pagehide', () => { if (bases) { wantFlush = true; kick(); } });
  window.addEventListener('storage', onStorage);
  setInterval(sweep, SWEEP_MS);
}
