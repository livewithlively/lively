// v2/browser-tabs.ts — 데스크톱 앱 안 브라우저의 **탭 대장 + 브라우저 층** (#4993).
//
// ── 왜 따로 있나 — 웹 칸 안에 `<webview>` 를 두면 AI 가 못 쓴다 ─────────────────────────
//  실측(Electron 43.8.3, 2026-10-25 — 지식 lively-browser-ai-control-design-4993):
//   · `<webview>` 는 **display:none(조상 포함)·visibility:hidden·화면 밖**이면 capturePage 가 영영 안 돌아온다
//     (메인 프로세스의 capturePage·CDP 도 같다). 클릭·입력·자바스크립트는 그 상태에서도 된다.
//   · 투명(opacity 0)이거나 축소(transform)돼 있어도 **화면 안에서 그려지면** 스크린샷이 된다(원래 해상도로).
//   · `<webview>` 를 DOM 의 다른 부모로 옮기면 페이지가 **다시 적재된다**(상태 유실).
//  셸은 안 보는 세션 탭·곁칸 탭을 display:none 으로 숨긴다. 그러니 웹 칸 안에 둔 webview 는 사람이 다른 세션을 보는
//  순간 AI 가 스크린샷을 못 찍는다 — AI 를 여럿 병렬로 돌리는 게 라이블리의 쓰임이라 이건 치명적이다.
//  그래서 webview 는 **처음부터 이 층(body 바로 아래)에서 태어나 평생 옮기지 않는다.** 웹 칸은 자리(anchor)만 내주고,
//  이 층이 그 자리 위에 webview 를 겹쳐 맞춘다(docked). 자리가 안 보이면:
//   · AI 가 최근에 썼으면 «따뜻한 대기»(warm) — 화면 안 왼쪽 위에 투명하게 세워 둔다(스크린샷·입력 다 된다)
//   · 아니면 «차가운 대기»(cold) — webview 자체를 display:none(페이지 상태는 남고 그리지 않는다)
//
// ── 탭의 열쇠 = 웹 칸의 저장 열쇠(slotKey) ──────────────────────────────────────────
//  `<세션>` 은 그 세션의 첫 웹 칸, `<세션>#2` 는 둘째 웹 칸(panes-kit slotStoreKey 와 같은 규칙). 그래서 사람이 그 세션의
//  웹 칸에서 보던 탭이 곧 AI 의 탭이다 — 둘이 같은 페이지를 같이 쓴다. 세션 밖에서 부른 AI(외부 하네스)는 'mcp'.
//
// ── 겹쳐 맞추기(docked)의 배율 ────────────────────────────────────────────────────
//  배율은 setZoomFactor 가 아니라 **배치 크기 ÷ 배율 + transform: scale** 이다(iframe 길과 같은 수법). 그래야 좁은 칸에서도
//  페이지는 넓은 화면(맞춤 기준 1280px)으로 배치되고 AI 의 스크린샷도 그 폭으로 찍힌다. 실측: transform 0.26 으로 줄인
//  webview 에도 창 수준 클릭이 제 버튼에 맞고(입력 라우팅이 transform 을 따른다) 스크린샷은 원래 해상도다.
//  ⚠ Electron 의 배율(zoom factor)은 출처마다 남을 수 있다 — 옛 웹 칸이 걸어 둔 0.26 이 살아나면 1280 배치 안에서 다시
//   줄어든다. 그래서 페이지가 열릴 때마다 1 로 되돌린다.
//
// ⚠ 이 모듈은 데스크톱 앱 안(hasBrowserSurface)에서만 쓴다. 브라우저에서 연 웹 UI 에는 webview 가 없다.
import { normWebUrl, webTabIcon, webTabName } from './web-url.js';
import { checkFrameFocus } from './frame-focus.js';
import { callSource, pageSameTab, sameTabUntil } from '../lib/browser-page.js';
import { handoffNoteOf, handoffReasonOf, type HandoffReason } from './browser-host-kit.js';   // #6509 [못 해요] 의 까닭

export const DEFAULT_W = 1280;
export const DEFAULT_H = 800;
/** AI 가 이 안에 쓴 탭은 안 보여도 «따뜻하게» 둔다(스크린샷이 바로 되게). */
export const AI_WARM_MS = 3 * 60_000;
/** 안 보이는 탭을 없애기까지(사람만 쓴 탭). 주소는 웹 칸 저장값에 남아 다시 보면 그 주소로 다시 연다. */
export const DESTROY_AFTER_MS = 10 * 60_000;
/** AI 가 쓴 탭은 이만큼 더 산다 — AI 가 작업 도중 잠깐 다른 일을 해도 페이지 상태(로그인 단계·입력)가 남게. */
export const AI_KEEP_MS = 30 * 60_000;
/** 웹 칸이 주소를 기억하는 열쇠(panes-parts WEB_URL_KEY 와 같은 값) — 아직 안 연 탭(dormant)의 주소를 여기서 읽는다.
 *  #6256 곁칸 동기(pane-sync)가 서버와 맞추는 열쇠(워크스페이스별)와 «고쳤다» 알림을 꽂는다(bindUrlStore) — 이 모듈은 화면 모듈을 직접 들이지
 *  않는다(노드 시험 browser-host-pure 가 이 모듈을 그대로 읽는다). 꽂기 전(이 모듈만 싣는 시험)은 primary 워크스페이스의 옛 열쇠를 쓴다. */
export let WEB_URL_KEY = 'pn_web_url';
let urlTouched: () => void = () => {};
/** 곁칸 동기가 부팅 때 한 번 — 웹 칸 주소의 저장 열쇠와 고친 뒤 부를 알림을 꽂는다. */
export function bindUrlStore(key: string, touched: () => void): void { WEB_URL_KEY = key; urlTouched = touched; }
/** 사람의 칸에 붙은 탭이 이만큼 안 보이면 재운다(about:blank — 다시 보이면 그 주소로). 옛 웹 칸의 규칙 그대로(#1819 — 띄워 둔 페이지가
 *  안 보이는 동안에도 타이머·폴링·영상이 돌아 화면 전체가 느려졌다). AI 가 AI_KEEP_MS 안에 쓴 탭은 재우지 않는다(이어 쓴다). */
export const SLEEP_AFTER_MS = 30_000;
const CONSOLE_MAX = 500;

export type TabMode = 'docked' | 'warm' | 'cold';

export interface ConsoleLine { level: number; message: string; source: string; line: number; at: number }

/**
 * 페이지가 띄운 대화상자(#5883) — alert · confirm · prompt. 데스크톱 앱이 시스템 창 대신 이 화면으로 넘긴다(desktop browser-surface
 *  createDialogBroker). 떠 있는 동안 그 페이지는 멈춰 있다(자바스크립트·입력이 안 돌아온다) — 사람이 탭 위 대화상자에서 누르거나
 *  AI 가 browser_dialog 로 답해야 풀린다. origin · url 은 데스크톱 메인이 본 프레임 값(페이지가 못 고친다).
 */
export interface TabDialog {
  id: string;
  kind: 'alert' | 'confirm' | 'prompt';
  message: string;
  defaultText: string;
  origin: string;
  url: string;
  mainFrame: boolean;
  at: number;
}

export interface DockOptions {
  /** 인증 중에는 다른 탭으로 옮겨도 입력값과 진행 상태를 잃지 않게 한다. */
  keepAwake?: boolean;
  /** 메일과 승인 링크 주소를 웹 칸에 저장하거나 다른 기기에 동기화하지 않는다. */
  temporary?: boolean;
}

export interface BTab {
  dockOptions?: DockOptions;
  key: string;
  view: any;                 // <webview>
  overlay: HTMLElement;      // webview 위에 같은 자리로 겹쳐 그리는 판(배율 알약·AI 표시) — 층 밖 요소는 webview 를 못 이긴다
  url: string;
  title: string;
  /** 페이지가 알린 파비콘(page-favicon-updated)과 그것을 알린 페이지 주소 — 탭 아이콘은 지금 주소와 같은 사이트의 것만 쓴다(webTabIcon). */
  favicon: { href: string; page: string } | null;
  loading: boolean;
  isReady: boolean;
  ready: Promise<void>;
  mode: TabMode;
  anchor: HTMLElement | null;
  anchorId: number;
  scale: () => number;
  layoutW: number;
  layoutH: number;
  dockZ: number;
  createdAt: number;
  touchedAt: number;         // 사람이 보거나(docked) AI 가 쓴 마지막 시각
  aiAt: number;              // AI 가 마지막으로 쓴 시각(0 = 쓴 적 없음)
  aiBusy: number;
  paused: boolean;           // 사람이 [AI 멈춤] — 이 탭의 AI 명령을 거절한다
  /** 암호 관리(#5918) — AI 가 이 탭에서 browser_eval 을 돌린 시각(0 = 없음). 탭이 닫힐 때까지 남는다 — 이 탭에는 값을 넣지 않는다
   *  (eval 이 심어 둔 코드 · 열어 둔 같은 출처 창이 페이지가 바뀐 뒤에도 남아 넣은 값을 읽을 수 있다). */
  aiEvalAt: number;
  /** 암호 관리(#5918) — 값을 넣은 시각(0 = 없음). 페이지가 바뀔 때(did-navigate)까지 eval · console 을 막고 읽기는 값 없이. */
  secretAt: number;
  console: ConsoleLine[];
  lastError: string;
  handoff: { message: string; resolve: (r: HandoffEnd) => void } | null;
  /** 마지막으로 입힌 인라인 스타일 — 매 틀 같은 값을 다시 쓰지 않게(읽은 cssText 는 브라우저가 정규화해 내 문자열과 늘 다르다). */
  lastCss: string;
  lastOverlayCss: string;
  /** 재우기 전에 보던 주소('' = 깨어 있음) — 자는 동안 webview 는 about:blank 다. */
  asleep: string;
  /** 사람의 칸에서 안 보이기 시작한 시각(0 = 보이는 중이거나 칸이 없다). */
  hiddenAt: number;
  /** 페이지가 띄워 답을 기다리는 대화상자(먼저 뜬 것부터, #5883). 비어 있지 않으면 그 페이지는 멈춰 있다. */
  dialogs: TabDialog[];
  /** (#6584) AI(또는 가져오기 화면)가 마지막으로 연 주소 — 페이지가 스스로 창을 닫으면 빈 화면 대신 이리로 돌아간다. '' = 없다. */
  home: string;
  /** (#6584) home 으로 되돌린 시각 — 돌아간 페이지가 곧바로 또 닫히면 되풀이하지 않고 빈 화면으로 둔다. */
  homeAt: number;
  /** (#6584) AI 가 오기 전에 화면이 미리 연 주소('' = 아니다) — AI 의 첫 이동이 사람이 쓰던 화면을 다시 싣지 않게 한다. */
  primed: string;
}

/** 되돌아간 페이지가 이 안에 또 닫히면 다시 되돌리지 않는다. */
export const HOME_AGAIN_MS = 30_000;

/**
 * 웹 칸 페이지가 새 탭으로 연 링크(#6305) — 셸의 곁칸(panes)이 받아 그 탭 옆에 새 웹 탭을 세운다. 받은 칸이 claimed 를 true 로 바꾼다.
 *  두 번 묻는다: exact(연 탭이 바로 그 칸에 붙어 있다 — 사람이 누른 그 자리)로 먼저, 아무도 안 받으면 같은 세션(memKey)을 보는 보이는 칸으로.
 *  그래도 아무도 안 받으면(연결 창에도 붙지 않은 탭 · 'mcp') 종전대로 시스템 브라우저로 연다(openNewTabRequest).
 */
export interface TabOpenRequest {
  type: 'open';
  /** 연 탭의 열쇠(`<세션>` · `<세션>#N` · 세션 없는 프로젝트 칸이면 `p<id>` …) */
  from: string;
  /** 그 열쇠의 세션 부분(sessionOfKey) — 칸의 memKey 와 견준다 */
  session: string;
  url: string;
  /** ⌘/가운데 클릭 — 켜지 않고 둔다(연 탭과 같은 칸일 때만 뜻이 있다) */
  background: boolean;
  exact: boolean;
  claimed: boolean;
}

/**
 * 넘기기의 끝맺음 — 사람이 누른 답이면 byHuman. [못 해요] 는 사람이 고른 까닭(reason)과 적은 말(note)을 싣는다(#6509).
 *  탭이 닫히거나 비워져 끝난 부탁은 byHuman 없이 { done:false, declined:true } 다(사람의 답이 아니다).
 */
export type HandoffEnd = { done: boolean; declined?: boolean; byHuman?: boolean; reason?: HandoffReason; note?: string };
/** 사람이 넘김에 답했다 — 탭 사건에 실려 가져오기 화면이 그 차례를 잇는다(#6509). */
export type HandoffReply = { done: boolean; reason?: HandoffReason; note?: string };

export type TabEvent =
  | { type: 'tabs' }
  | { type: 'nav'; key: string }
  | { type: 'ai'; key: string }
  | { type: 'handoff'; key: string; answer?: HandoffReply }
  | { type: 'dialog'; key: string }
  | { type: 'closed'; key: string }
  | { type: 'reveal'; key: string; session: string; slot: string }
  | TabOpenRequest;

const tabs = new Map<string, BTab>();
const listeners = new Set<(ev: TabEvent) => void>();
let layer: HTMLElement | null = null;
let raf = 0;
let anchorSeq = 0;
let sweeper = 0;

/** 탭 열쇠의 세션 부분 — `<세션>#2` → `<세션>`. */
export function sessionOfKey(key: string): string {
  const i = key.lastIndexOf('#');
  return i > 0 && /^\d+$/.test(key.slice(i + 1)) ? key.slice(0, i) : key;
}
/** 탭 열쇠의 번호(AI 에게 보이는 tab) — `<세션>` → '1', `<세션>#3` → '3'. */
export function tabNoOfKey(key: string): string {
  const i = key.lastIndexOf('#');
  return i > 0 && /^\d+$/.test(key.slice(i + 1)) ? key.slice(i + 1) : '1';
}
/** 세션 + 번호 → 탭 열쇠. 번호가 1(또는 빈 값)이면 세션 그대로. */
export function keyOfTab(session: string, tabNo: string | number | null | undefined): string {
  const n = Math.max(1, Math.floor(Number(tabNo) || 1));
  return n >= 2 ? session + '#' + n : session;
}
/** 탭 열쇠 → 곁칸 탭 열쇠(panes 의 TabKey) — 첫 웹 칸은 'web', 둘째부터 'web#N'. */
export function slotOfKey(key: string): string {
  const n = tabNoOfKey(key);
  return n === '1' ? 'web' : 'web#' + n;
}

export function onTabEvent(fn: (ev: TabEvent) => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
function emit(ev: TabEvent): void {
  for (const fn of [...listeners]) { try { fn(ev); } catch { /* 한 구독자의 오류가 나머지를 막지 않는다 */ } }
}

function ensureLayer(): HTMLElement {
  if (layer && layer.isConnected) return layer;
  // display:contents — 층 자체는 상자를 만들지 않는다(쌓임 맥락도 만들지 않는다). 그래야 탭마다 제 자리(anchor)의
  //  쌓임 높이에 맞춘 z-index 로 뿌리 맥락에서 겨룬다. 층에 position·z-index 를 주면 모든 탭이 그 높이에 갇힌다.
  layer = document.createElement('div');
  layer.className = 'bt-layer';
  document.body.appendChild(layer);
  // 끌기 보호 — 셸에서 시작한 끌기(경계·탭·글 선택)가 webview 위를 지나가면 webview 가 마우스를 삼켜 끌기가 끊긴다.
  //  webview 안에서 시작한 누름은 문서로 오지 않으므로(그건 게스트 몫) 여기 오는 pointerdown 은 전부 «바깥에서 시작한 것»이다.
  document.addEventListener('pointerdown', () => { layer?.classList.add('bt-passive'); }, true);
  const off = (): void => { layer?.classList.remove('bt-passive'); };
  document.addEventListener('pointerup', off, true);
  document.addEventListener('pointercancel', off, true);
  window.addEventListener('blur', off);
  if (!sweeper) sweeper = window.setInterval(sweep, 5_000);
  listenDialogs();
  listenNewTabs();
  return layer;
}

/** 저장된 웹 칸 주소들 — 아직 webview 를 안 만든 탭(dormant)도 AI 에게 보이게. */
export function storedUrls(): Record<string, string> {
  try { return JSON.parse(localStorage.getItem(WEB_URL_KEY) || '{}') || {}; } catch { return {}; }
}
export function rememberUrl(key: string, url: string): void {
  if (tabs.get(key)?.dockOptions?.temporary) return;
  try {
    const m = storedUrls();
    if (m[key] === url) return;
    m[key] = url;
    localStorage.setItem(WEB_URL_KEY, JSON.stringify(m));
    urlTouched();
  } catch { /* 저장소가 막혀도 탭은 산다 */ }
}

/** 웹 칸 저장값에서 그 열쇠의 주소를 잊는다(다음에 그 열쇠로 탭을 열면 빈 페이지). 떠 있는 탭은 건드리지 않는다 — 떠 있으면 blankTab. */
export function forgetUrl(key: string): void {
  retired.delete(key);
  try {
    const m = storedUrls();
    if (!(key in m)) return;
    delete m[key];
    localStorage.setItem(WEB_URL_KEY, JSON.stringify(m));
    urlTouched();
  } catch { /* 저장소가 막혀도 탭은 산다 */ }
}

// #7010 오래 안 본 탭을 내린 뒤에도 같은 창에서 같은 세션·탭·주소로 돌아오면 이름과 그림을 쓴다.
// 임시 로그인 탭은 제외하고, 페이지가 준 제목과 그림은 서버나 디스크에 따로 저장하지 않는다.
const retired = new Map<string, { url: string; name: string | null; icon: string | null }>();
export function webTabPreview(key: string, savedUrl: string): { name: string | null; icon: string | null } {
  const t = getTab(key);
  if (t) return { name: webTabName(t.title, t.url), icon: webTabIcon(t.url, t.favicon) };
  const old = retired.get(key);
  if (old && old.url === savedUrl) return old;
  return { name: webTabName(null, savedUrl), icon: webTabIcon(savedUrl) };
}

export function getTab(key: string): BTab | null { return tabs.get(key) || null; }
export function allTabs(): BTab[] { return [...tabs.values()]; }
export function tabsOfSession(session: string): BTab[] { return allTabs().filter((t) => sessionOfKey(t.key) === session); }

/** 탭이 지금 사람에게 보이나 — 자리에 겹쳐 있고 그 자리가 보이며 창도 보일 때. */
export function tabVisible(t: BTab): boolean {
  return t.mode === 'docked' && document.visibilityState === 'visible';
}

/**
 * 탭을 만든다(이미 있으면 그대로). 처음엔 «차가운 대기» — 자리가 생기면 겹쳐 맞추고, AI 가 쓰면 따뜻하게 세운다.
 *  url 을 안 주면 웹 칸 저장값(그 열쇠로 사람이 마지막에 본 주소)으로 연다.
 */
export function ensureTab(key: string, url?: string): BTab {
  const had = tabs.get(key);
  if (had) return had;
  retired.delete(key);
  const host = ensureLayer();
  //  'about:blank' 은 «빈 탭으로» 라는 뜻이다 — 주소 정규화에 넣으면 검색어로 읽혀 구글 검색이 열린다.
  const start = url === 'about:blank' ? '' : url ? (normWebUrl(url) || url) : (storedUrls()[key] || '');
  const overlay = document.createElement('div');
  overlay.className = 'bt-overlay';
  const t: BTab = {
    key, view: null, overlay, url: start, title: '', loading: !!start, isReady: false,
    ready: Promise.resolve(),
    mode: 'cold', anchor: null, anchorId: 0, scale: () => 1,
    layoutW: DEFAULT_W, layoutH: DEFAULT_H, dockZ: 6,
    createdAt: Date.now(), touchedAt: Date.now(), aiAt: 0, aiBusy: 0, paused: false, aiEvalAt: 0, secretAt: 0, favicon: null,
    console: [], lastError: '', handoff: null, lastCss: '', lastOverlayCss: '', asleep: '', hiddenAt: 0, dialogs: [], home: '', homeAt: 0, primed: '',
  };
  mountView(t, start);
  //  처음엔 «따뜻한 대기»로 붙인다 — display:none 으로 태어난 webview 가 붙기(attach)를 미루는 경우를 피한다.
  //   AI 도 자리도 안 쓰면 다음 청소(5초)에 차가운 대기로 식는다.
  applyMode(t, 'warm');
  host.appendChild(t.view);
  host.appendChild(overlay);
  tabs.set(key, t);
  emit({ type: 'tabs' });
  return t;
}

/** 페이지가 스스로 창을 닫아 탭을 다시 세웠을 때 탭에 적는 말(AI 응답의 error · 사람 칸의 오류 줄). */
export const CLOSED_BY_PAGE = '페이지가 스스로 창을 닫았습니다 — 탭을 비워 다시 세웠습니다. 팝업으로 여는 로그인(«Google 로 계속하기» 등)이 같은 탭에서 열리면 이렇게 됩니다. 그 로그인은 사람에게 넘기세요(browser_handoff).';

/**
 * webview 하나를 만들어 탭에 건다(사건 듣개 포함) — 탭을 처음 만들 때와, 게스트가 사라져 다시 세울 때(reviveTab) 쓴다.
 *  DOM 에 붙이는 것은 부르는 쪽이 한다.
 */
function mountView(t: BTab, start: string, note = ''): void {
  const key = t.key;
  const view = document.createElement('webview') as any;
  view.className = 'bt-view';
  view.dataset.btKey = key;
  if (start) view.setAttribute('src', start); else view.setAttribute('src', 'about:blank');
  let markReady: () => void = () => {};
  t.view = view;
  t.isReady = false;
  t.ready = new Promise<void>((r) => { markReady = r; });
  //  다시 세운 사정(note)은 **다른 주소로 실제로 갈 때까지** 오류 줄에 남긴다 — 새 webview 의 빈 화면 적재(did-start-loading)가
  //   곧바로 지우면 AI 도 사람도 왜 빈 화면인지 모른다.
  let hold = !!note;
  if (note) t.lastError = note;
  const syncUrl = (): void => {
    if (t.asleep) return;   // 절전용 about:blank 는 원래 페이지의 제목과 주소를 바꾸지 않는다
    try {
      const u = view.getURL();
      if (u && u !== 'about:blank' && u !== t.url && getTab(key) === t) { t.url = u; rememberUrl(key, u); }
    } catch { /* 아직 안 붙었다 */ }
    try { t.title = view.getTitle() || t.title; } catch { /* noop */ }
    emit({ type: 'nav', key });
  };
  const zoomOne = (): void => { try { if (view.getZoomFactor && view.getZoomFactor() !== 1) view.setZoomFactor(1); } catch { /* 아직 안 붙었다 */ } };
  view.addEventListener('dom-ready', () => {
    zoomOne();
    if (!t.isReady) { t.isReady = true; markReady(); }
    //  «새 창 → 같은 탭» 고리는 AI 가 최근(AI_WARM_MS)에 쓴 탭의 새 페이지에만 — 사람만 둘러보는 페이지는 사이트 그대로 둔다.
    if (t.aiAt && Date.now() - t.aiAt < AI_WARM_MS) void sameTab(t);
    syncUrl();
  });
  view.addEventListener('did-start-loading', () => { t.loading = true; if (!hold) t.lastError = ''; emit({ type: 'nav', key }); });
  view.addEventListener('did-stop-loading', () => { t.loading = false; syncUrl(); });
  //  #5918 넣은 값이 있던 문서는 떠났다 — 읽기 잠금을 푼다(eval 표시는 남는다). 앞 문서의 제목도 버린다 — 새 문서의 제목(page-title-updated)이
  //   오기 전까지 새 주소 옆에 옛 제목이 탭 이름으로 남았다(격리 리뷰). 그사이 탭 이름은 사이트 이름이다(webTabName).
  view.addEventListener('did-navigate', () => { t.secretAt = 0; if (t.asleep) return; t.title = ''; zoomOne(); syncUrl(); });
  //  다시 세운 사정(hold)은 다른 주소로 실제로 갔을 때 놓는다(위 mountView 머리).
  view.addEventListener('did-navigate', () => {
    if (!hold) return;
    let u = '';
    try { u = String(view.getURL() || ''); } catch { /* 아직 안 붙었다 */ }
    if (u && u !== 'about:blank') { hold = false; t.lastError = ''; emit({ type: 'nav', key }); }
  });
  view.addEventListener('did-navigate-in-page', (e: any) => { if (!e || e.isMainFrame !== false) syncUrl(); });
  view.addEventListener('page-title-updated', (e: any) => { if (t.asleep) return; t.title = String(e?.title || t.title); emit({ type: 'nav', key }); });
  //  탭 아이콘 = 그 사이트의 파비콘(원준 2026-12-07). 알린 페이지의 주소를 같이 적는다 — 다른 사이트로 옮겨 간 뒤엔 쓰지 않는다(webTabIcon).
  view.addEventListener('page-favicon-updated', (e: any) => {
    if (t.asleep) return;
    const href = String((Array.isArray(e?.favicons) && e.favicons[0]) || '');
    let page = t.url;
    try { page = String(view.getURL() || t.url); } catch (_) { /* 아직 붙지 않은 webview — 알던 주소로 */ }
    t.favicon = href ? { href, page } : null;
    emit({ type: 'nav', key });
  });
  view.addEventListener('did-fail-load', (e: any) => {
    // -3(ERR_ABORTED) 는 리다이렉트·중복 적재의 부수 신호라 오류가 아니다(데스크톱 main.mjs 와 같은 판정).
    if (!e || e.isMainFrame === false || e.errorCode === -3) return;
    t.lastError = `${e.errorDescription || '알 수 없는 오류'}(${e.errorCode}) — ${e.validatedURL || ''}`;
    emit({ type: 'nav', key });
  });
  view.addEventListener('console-message', (e: any) => {
    //  Electron 이 게스트에 끼워 넣는 자기 경고(개발판의 «Electron Security Warning» 등 — 출처 node:electron/…)는 페이지의 말이 아니다.
    if (String(e?.sourceId || '').startsWith('node:electron')) return;
    t.console.push({ level: Number(e?.level) || 0, message: String(e?.message ?? '').slice(0, 4_000), source: String(e?.sourceId || ''), line: Number(e?.line) || 0, at: Date.now() });
    if (t.console.length > CONSOLE_MAX) t.console.splice(0, t.console.length - CONSOLE_MAX);
  });
  view.addEventListener('render-process-gone', () => {
    t.lastError = '페이지 프로세스가 죽었습니다 — 다시 열어야 합니다'; t.isReady = false;
    //  죽은 페이지의 대화상자는 답할 곳이 없다(데스크톱도 거둔다 — 그 «닫힘» 을 기다리지 않고 여기서 먼저 지운다).
    if (t.dialogs.length) { t.dialogs.length = 0; emit({ type: 'dialog', key }); }
    emit({ type: 'nav', key });
  });
  //  (#5999 · 운영 실측 2026-12-13) 페이지가 스스로 창을 닫으면(window.close) 게스트가 사라진다 — 그 뒤 이 webview 의 모든 호출이
  //   «Invalid guestInstanceId» 로 실패하고 탭은 영영 죽은 채 남았다(피그마의 구글 로그인: 팝업용 마무리 페이지가 같은 탭에서 열려 창을 닫았다).
  //   새 webview 로 다시 세운다. 우리가 내린 것(destroyTab · reviveTab)은 건드리지 않는다 — 그때는 이 webview 가 이미 탭의 것이 아니다.
  const gone = (): void => { if (tabs.get(key) === t && t.view === view) reviveTab(t, CLOSED_BY_PAGE); };
  view.addEventListener('close', gone);
  view.addEventListener('destroyed', gone);
}

/** (#6584) 사람이 로그인하던 탭이 닫혀 처음 주소로 돌아갔을 때 탭에 적는 말. */
export const CLOSED_BACK_HOME = '페이지가 스스로 창을 닫았습니다 — 처음 연 주소를 다시 열었습니다. 로그인이 끝났는지 화면을 읽어 확인하세요.';

/**
 * (#6584) AI 가 오기 전에 첫 화면을 미리 연다 — 가져오기가 도우미를 부르는 동안(수십 초) 사람이 빈 화면만 보지 않고 로그인을 시작할 수 있게.
 *  since 뒤에 AI 가 이미 쓴 탭 · 부탁이 걸린 탭 · 다른 페이지가 열린 탭은 건드리지 않는다. 열었으면 true.
 */
export function primeTab(key: string, url: string, since: number): boolean {
  const u = normWebUrl(url);
  if (!/^https:\/\//i.test(u)) return false;
  const t = ensureTab(key, 'about:blank');
  if (t.aiAt >= since || t.aiBusy > 0 || t.handoff || t.paused || t.url) return false;
  t.home = u;
  t.primed = u;
  try { if (t.isReady) void t.view.loadURL(u).catch(() => { /* 실패는 did-fail-load 가 적는다 */ }); else t.view.setAttribute('src', u); }
  catch { t.view.setAttribute('src', u); }
  return true;
}

/**
 * 게스트가 사라진 탭을 새 webview 로 다시 세운다 — AI 가 열었던 주소(home)로, 없으면 빈 화면으로. 자리(칸) · 걸린 부탁 · AI 표시는 그대로 둔다.
 *  ⚠ 저장된 주소를 잊는다 — 창을 닫는 그 페이지가 저장돼 있으면 다음에 열 때 또 닫히고 또 죽는다.
 */
function reviveTab(t: BTab, why: string): void {
  if (tabs.get(t.key) !== t) return;
  const old = t.view;
  try { const m = storedUrls(); if (m[t.key]) { delete m[t.key]; localStorage.setItem(WEB_URL_KEY, JSON.stringify(m)); urlTouched(); } } catch { /* noop */ }
  //  (#6584) 빈 화면에 사람을 두지 않는다 — «[허용]을 눌러 주세요» 라는 부탁 아래 빈 화면만 남아, AI 가 다시 열 때까지 약 1분을 기다렸다(2026-12-28 QA).
  const back = t.home && Date.now() - t.homeAt > HOME_AGAIN_MS ? t.home : '';
  if (back) { t.homeAt = Date.now(); why = CLOSED_BACK_HOME; }
  t.url = back;
  t.title = '';
  t.loading = !!back;
  t.asleep = '';
  t.secretAt = 0;
  t.favicon = null;
  t.console.length = 0;
  //  사라진 페이지의 대화상자는 답할 곳이 없다(render-process-gone 과 같은 처리).
  if (t.dialogs.length) { t.dialogs.length = 0; emit({ type: 'dialog', key: t.key }); }
  mountView(t, back, why);
  try { if (old && old.parentNode) old.replaceWith(t.view); else ensureLayer().insertBefore(t.view, t.overlay.parentNode ? t.overlay : null); }
  catch { try { ensureLayer().appendChild(t.view); } catch { /* noop */ } }
  //  새 webview 에 보임새를 다시 입힌다 — 자리에 겹친 탭(docked)은 다음 틀(frame)이 맞춘다(lastCss 를 비워 다시 쓰게 한다).
  applyMode(t, t.mode);
  if (t.anchor) kick();
  emit({ type: 'nav', key: t.key });
  emit({ type: 'closed', key: t.key });
}

/** 탭을 없앤다 — webview 를 내리고 대장에서 뺀다. 주소는 웹 칸 저장값에 남는다(다시 보면 그 주소로 연다). */
export function destroyTab(key: string, forget = false): void {
  const t = tabs.get(key);
  if (!t) return;
  if (!forget && !t.dockOptions?.temporary && t.url && storedUrls()[key] === t.url) {
    retired.set(key, { url: t.url, ...webTabPreview(key, t.url) });
    if (retired.size > 128) retired.delete(retired.keys().next().value!);
  }
  tabs.delete(key);
  if (t.handoff) { const h = t.handoff; t.handoff = null; h.resolve({ done: false, declined: true }); }
  t.dialogs.length = 0;   // webview 를 내리면 게스트가 닫히고 데스크톱이 그 대화상자를 거둔다(콜백 없이) — 여기선 목록만 비운다
  try { t.view.remove(); } catch { /* noop */ }
  try { t.overlay.remove(); } catch { /* noop */ }
  if (forget) { try { const m = storedUrls(); delete m[key]; localStorage.setItem(WEB_URL_KEY, JSON.stringify(m)); urlTouched(); } catch { /* noop */ } }
  emit({ type: 'tabs' });
}

/**
 * 탭을 비운다(빈 페이지 · 주소 잊기) — AI 가 «닫은» 탭을 사람의 칸이 쥐고 있을 때 없애지 않고 이렇게 남긴다. 없애면 칸에는 빈 자리만
 *  남고 같은 번호로 다시 연 탭이 칸에 안 붙어 사람에게 안 보인다(#4993 격리 리뷰). 걸려 있던 부탁은 거절로 끝낸다.
 */
export function blankTab(t: BTab): void {
  // 로그인 부탁이 걸린 탭을 비우면 가져오기 창도 원래 탭으로 돌아가야 한다.
  if (t.handoff) { const h = t.handoff; cancelHandoff(t); h.resolve({ done: false, declined: true }); }
  try { const m = storedUrls(); delete m[t.key]; localStorage.setItem(WEB_URL_KEY, JSON.stringify(m)); urlTouched(); } catch { /* noop */ }
  t.url = '';
  t.title = '';
  t.favicon = null;
  t.asleep = '';
  t.lastError = '';
  t.home = '';
  t.primed = '';
  t.console.length = 0;
  const go = (): void => {
    try { if (t.isReady) void t.view.loadURL('about:blank').catch(() => { /* noop */ }); else t.view.setAttribute('src', 'about:blank'); }
    catch { /* noop */ }
  };
  //  대화상자에 멈춘 페이지는 먼저 풀어 준 뒤 비운다 — 떠 있던 것을 취소로 닫는다(멈춘 채 이동을 걸면 그 물음이 어디로 갔는지 아무도 모른다).
  if (t.dialogs.length) void dismissDialogs(t).finally(go); else go();
  emit({ type: 'nav', key: t.key });
}

/**
 * 탭을 자리(anchor)에 겹쳐 맞춘다. 같은 탭을 다른 자리가 이미 쥐고 있으면 **나중 자리가 이긴다**(앞 자리는 release 가 noop 이 된다).
 * @param scale 지금 배율(맞춤·고정) — 매 틀마다 읽는다(칸 폭이 바뀌면 맞춤 배율도 바뀐다)
 * @returns 자리를 놓는 함수(웹 칸이 세션을 갈아 끼우거나 사라질 때)
 */
export function dockTab(key: string, anchor: HTMLElement, scale: () => number, options?: DockOptions): () => void {
  const t = ensureTab(key);
  const id = ++anchorSeq;
  t.anchor = anchor;
  t.dockOptions = options;
  t.anchorId = id;
  t.scale = scale;
  t.touchedAt = Date.now();
  kick();
  return () => {
    if (t.anchorId !== id) return;
    t.anchor = null;
    t.dockOptions = undefined;
    t.anchorId = 0;
    park(t);
  };
}

/** AI 가 이 탭을 쓴다 — 시각을 적고, 안 보이는 탭이면 따뜻하게 세운다(스크린샷이 되게). 같은 탭 고리의 «AI 쓰는 중» 시한도 늘린다. */
export function markAi(t: BTab): void {
  t.aiAt = Date.now();
  t.touchedAt = t.aiAt;
  if (t.mode === 'cold') applyMode(t, 'warm');
  if (t.isReady) void sameTab(t);
  emit({ type: 'ai', key: t.key });
}

/** 재운 탭을 깨운다(재우기 전 주소를 다시 싣는다) — 깨웠으면 true. 부른 쪽이 다 실릴 때까지 기다린다. */
export function wakeTab(t: BTab): boolean {
  const u = t.asleep;
  if (!u) return false;
  t.asleep = '';
  try { if (t.isReady) void t.view.loadURL(u).catch(() => { /* 실패는 did-fail-load 가 적는다 */ }); else t.view.setAttribute('src', u); }
  catch { t.view.setAttribute('src', u); }
  return true;
}

/** 탭을 재운다 — 안쪽 페이지를 통째로 내린다(타이머·폴링·소켓·영상이 함께 멈춘다). 주소(t.url)·웹 칸 저장값은 그대로 남는다. */
function sleepTab(t: BTab): void {
  const u = t.url;
  if (!u || t.asleep) return;
  t.asleep = u;
  try { if (t.isReady) void t.view.loadURL('about:blank').catch(() => { /* noop */ }); else t.view.setAttribute('src', 'about:blank'); }
  catch { /* 이미 내려간 webview */ }
}
export function aiBusy(t: BTab, d: 1 | -1): void {
  t.aiBusy = Math.max(0, t.aiBusy + d);
  t.overlay.classList.toggle('bt-ai-on', t.aiBusy > 0);
  emit({ type: 'ai', key: t.key });
}
export function setPaused(t: BTab, on: boolean): void { t.paused = on; emit({ type: 'ai', key: t.key }); }

/** 사람에게 넘기기 — 탭에 부탁 글을 걸고 [완료]·[못 해요]를 기다린다. 새 부탁이 오면 앞 부탁은 거절로 끝낸다. */
export function requestHandoff(t: BTab, message: string): Promise<HandoffEnd> {
  if (t.handoff) { const prev = t.handoff; t.handoff = null; prev.resolve({ done: false, declined: true }); }
  return new Promise((resolve) => {
    t.handoff = { message, resolve };
    //  사람 차례 — «새 창 → 같은 탭» 고리를 끈다(sameTabUntil). 팝업 로그인은 팝업 창으로 열려야 결과가 원래 페이지로 돌아온다.
    if (t.isReady) void sameTab(t);
    emit({ type: 'handoff', key: t.key });
  });
}
/**
 * 사람이 넘김에 답한다 — [완료](done) · [못 해요](done=false, 까닭 why). 까닭은 넘김 띠의 고르기가 준다(#6509 — 무엇이 막혔는지 모른 채
 *  «못 한다» 만 가면 AI 는 다른 길을 찾지 못하고 그 앱을 건너뛰었다). 탭 사건에 답을 실어 가져오기 화면이 그 차례를 잇게 한다.
 */
export function answerHandoff(t: BTab, done: boolean, why?: { reason: HandoffReason; note?: string } | null): void {
  const h = t.handoff;
  if (!h) return;
  t.handoff = null;
  const reason = done ? null : handoffReasonOf(why?.reason);
  const note = reason ? handoffNoteOf(why?.note) : '';
  const told = reason ? { reason, ...(note ? { note } : {}) } : {};
  //  byHuman — 사람이 단추를 눌러 낸 답이다. 탭이 닫히거나 비워져 끝난 부탁(destroyTab · blankTab)과 가른다 — 그건 사람의 답이 아니다.
  h.resolve(done ? { done: true, byHuman: true } : { done: false, declined: true, byHuman: true, ...told });
  emit({ type: 'handoff', key: t.key, answer: { done, ...told } });
}
export function cancelHandoff(t: BTab): void {
  if (!t.handoff) return;
  t.handoff = null;
  emit({ type: 'handoff', key: t.key });
}
/** 셸에게 «이 세션의 웹 칸을 보이게 해 달라» — 세션 화면이 떠 있는 곳(panes)이 듣는다. */
export function requestReveal(t: BTab): void {
  emit({ type: 'reveal', key: t.key, session: sessionOfKey(t.key), slot: slotOfKey(t.key) });
}

// ── 페이지 대화상자(#5883) ──────────────────────────────────────────────────
//  데스크톱 앱이 게스트의 alert · confirm · prompt 를 시스템 창(앱 창 전체를 막는 맥 시트) 대신 이 화면으로 넘긴다
//  (desktop/main browser-surface createDialogBroker · preload browserDialogs). 이 화면은 그 탭의 대화상자 목록을 들고 있고,
//  사람(웹 칸 위 대화상자 — panes-parts liveWebPart)과 AI(browser_dialog — browser-host)가 같은 answerDialog 로 답한다.
//  ⚠ 구독이 곧 «이 화면이 받는다» 선언이다 — 층을 처음 세울 때(탭이 생길 때) 한다. 구 앱이면 다리가 없어 종전 시스템 창 그대로다.

/** 데스크톱이 주는 대화상자 다리(preload web.cjs browserDialogs). */
export interface DialogBridge {
  subscribe(cb: (ev: unknown) => void): () => void;
  answer(arg: { id: string; accept: boolean; text?: string }): Promise<{ ok?: boolean; error?: string } | null | undefined>;
}
let dialogSub: (() => void) | null = null;

/** 이 앱이 대화상자를 넘겨주나 — 없으면 null(구 앱: 대화상자는 시스템 창으로 뜨고 이 화면은 모른다). */
export function dialogBridge(): DialogBridge | null {
  const b = (globalThis as { livelyDesktop?: { browserDialogs?: DialogBridge | null } }).livelyDesktop?.browserDialogs;
  return b && typeof b.subscribe === 'function' && typeof b.answer === 'function' ? b : null;
}

function listenDialogs(): void {
  if (dialogSub) return;
  const b = dialogBridge();
  if (!b) return;
  dialogSub = b.subscribe((ev) => onDialogEvent(ev));
}

/** 게스트 webContents id → 탭. 아직 안 붙은 탭은 건너뛴다. */
function tabOfGuest(guest: number): BTab | null {
  if (!guest) return null;
  for (const t of tabs.values()) {
    try { if (Number(t.view.getWebContentsId()) === guest) return t; } catch { /* 아직 안 붙었다 */ }
  }
  return null;
}

/** 데스크톱이 보낸 대화상자 사건 — open(떴다) · close(거뒀다: 이동 · 닫기 · 프로세스 죽음). */
function onDialogEvent(raw: unknown): void {
  const ev = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const id = String(ev.id || '');
  if (!id) return;
  if (ev.type === 'open') {
    const t = tabOfGuest(Number(ev.guest) || 0);
    //  이 화면에 그 탭이 없다(막 닫혔다) — 답할 자리가 없으니 취소로 닫아 그 페이지를 풀어 준다(안 그러면 영영 멈춘다).
    if (!t) { void Promise.resolve(dialogBridge()?.answer({ id, accept: false })).catch(() => { /* 이미 닫혔다 */ }); return; }
    if (t.dialogs.some((d) => d.id === id)) return;
    const kind = ev.kind === 'confirm' || ev.kind === 'prompt' ? ev.kind : 'alert';
    t.dialogs.push({
      id, kind, message: String(ev.message ?? ''), defaultText: String(ev.default_text ?? ''),
      origin: String(ev.origin || ''), url: String(ev.url || ''), mainFrame: ev.main_frame !== false, at: Date.now(),
    });
    t.touchedAt = Date.now();
    if (t.mode === 'cold') applyMode(t, 'warm');   // 누군가 답하러 올 페이지다 — 찍을 수 있게 세워 둔다
    emit({ type: 'dialog', key: t.key });
    return;
  }
  if (ev.type === 'close') {
    for (const t of tabs.values()) {
      const i = t.dialogs.findIndex((d) => d.id === id);
      if (i >= 0) { t.dialogs.splice(i, 1); emit({ type: 'dialog', key: t.key }); }
    }
  }
}

/**
 * 탭의 맨 앞 대화상자에 답한다 — 사람의 단추와 AI 의 browser_dialog 가 같은 길이다. 먼저 답한 쪽이 이긴다
 *  (늦은 쪽은 «이미 닫힌 대화상자» 로 실패하고 목록에서만 빠진다).
 * @param text prompt 에 넣을 글(확인일 때만 뜻이 있다 — 없으면 데스크톱이 페이지의 기본값을 쓴다)
 * @returns 답한 대화상자
 */
export async function answerDialog(t: BTab, accept: boolean, text?: string): Promise<TabDialog> {
  const d = t.dialogs[0];
  if (!d) throw new Error('떠 있는 대화상자가 없습니다');
  const b = dialogBridge();
  if (!b) throw new Error('이 앱은 대화상자에 답하는 길이 없습니다');
  let r: { ok?: boolean; error?: string } | null | undefined = null;
  let err = '';
  try { r = await b.answer({ id: d.id, accept, ...(typeof text === 'string' ? { text } : {}) }); }
  catch (e) { err = String((e as Error)?.message || e); }
  //  받았든 못 받았든(이미 닫혔다) 이 화면 목록에선 뺀다 — 닫힌 대화상자를 계속 그리면 사람이 누를 수 없는 단추만 남는다.
  const i = t.dialogs.findIndex((x) => x.id === d.id);
  if (i >= 0) { t.dialogs.splice(i, 1); emit({ type: 'dialog', key: t.key }); }
  if (err || !r || r.ok !== true) throw new Error((r && r.error) || err || '대화상자에 답하지 못했습니다');
  return d;
}

/** 떠 있는 대화상자를 전부 취소로 닫는다(이동 · 비우기 앞에서 — 멈춘 페이지는 다른 주소로 못 간다). @returns 닫은 것들 */
export async function dismissDialogs(t: BTab): Promise<TabDialog[]> {
  const out: TabDialog[] = [];
  //  지금 떠 있는 것만 — 닫자마자 페이지가 새로 띄우는 것까지 쫓으면 끝없이 돌 수 있다.
  for (let n = t.dialogs.length; n > 0 && t.dialogs.length; n--) {
    const d = t.dialogs[0];
    try { out.push(await answerDialog(t, false)); } catch { if (t.dialogs[0] === d) t.dialogs.shift(); }
  }
  return out;
}

/** 이 탭에 대화상자가 새로 뜨면 풀리는 약속 — 멈춘 페이지를 하염없이 기다리지 않게(browser-host). off 로 듣기를 끊는다. */
export function dialogOpened(t: BTab): { promise: Promise<TabDialog>; off: () => void } {
  let off: () => void = () => {};
  const seen = new Set(t.dialogs.map((d) => d.id));
  const promise = new Promise<TabDialog>((resolve) => {
    off = onTabEvent((ev) => {
      if (ev.type !== 'dialog' || ev.key !== t.key) return;
      const d = t.dialogs.find((x) => !seen.has(x.id));
      if (d) { off(); resolve(d); }
    });
  });
  return { promise, off: () => off() };
}

// ── 새 탭으로 여는 링크(#6305) ──────────────────────────────────────────────
//  데스크톱 앱이 게스트의 새 탭 요청(target=_blank 링크 · 기능 없는 window.open · ⌘/Shift/가운데 클릭)을 시스템 브라우저 대신 이 화면으로
//  넘긴다(desktop/main browser-surface surfaceWindowOpenTarget "tab" · preload browserNewTabs). 이 화면은 연 탭을 찾아 셸의 곁칸에게
//  새 웹 탭을 세우라고 묻고(TabOpenRequest), 아무도 안 받으면 종전대로 시스템 브라우저로 연다.
//  왜: 종전엔 늘 시스템 브라우저였다 — 웹 칸에서 시작한 로그인의 이메일 인증 링크(프로톤 메일의 Claude 로그인 버튼)가 크롬에서 열려
//   로그인 상태가 갈라졌다(상민 2026-12-15). 새 웹 탭은 웹 칸과 같은 저장소라 그 로그인이 이어진다.
//  ⚠ 구독이 곧 «이 화면이 받는다» 선언이다 — 층을 처음 세울 때 한다(대화상자와 같다). 구 앱이면 다리가 없어 종전대로 시스템 브라우저다.

/** 데스크톱이 주는 새 탭 다리(preload web.cjs browserNewTabs). */
export interface NewTabBridge {
  subscribe(cb: (ev: unknown) => void): () => void;
}
let newTabSub: (() => void) | null = null;

/** 이 앱이 새 탭 요청을 넘겨주나 — 없으면 null(구 앱: 새 탭 링크는 시스템 브라우저로 가고 이 화면은 모른다). */
export function newTabBridge(): NewTabBridge | null {
  const b = (globalThis as { livelyDesktop?: { browserNewTabs?: NewTabBridge | null } }).livelyDesktop?.browserNewTabs;
  return b && typeof b.subscribe === 'function' ? b : null;
}

function listenNewTabs(): void {
  if (newTabSub) return;
  const b = newTabBridge();
  if (!b) return;
  newTabSub = b.subscribe((ev) => { openNewTabRequest(ev); });
}

// 웹 브라우저 앱도 같은 새 탭 알림을 받는다. 앱의 페이지는 세션 탭 목록과 주소 동기화에 넣지 않는다.
type AppGuest = { getWebContentsId(): number };
const appGuests = new Map<AppGuest, (url: string, background: boolean) => void>();
export function registerAppGuest(view: AppGuest, open: (url: string, background: boolean) => void): () => void {
  listenNewTabs();
  appGuests.set(view, open);
  return () => { appGuests.delete(view); };
}

/** 새 탭으로 열 주소 — http(s) 만(데스크톱이 이미 거른다 · 여기서도 못 박는다 — file: · javascript: 를 싣지 않게). 아니면 ''. */
export function newTabUrl(raw: unknown): string {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s || s.length > 8_192) return '';
  try {
    const u = new URL(s);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : '';
  } catch { return ''; }
}

/**
 * 데스크톱이 넘긴 새 탭 요청을 연 쪽에서 처리한다. 앱은 자기 탭으로, 세션은 곁칸으로 보낸다.
 * @returns 'tab' 앱 또는 곁칸이 받았다 · 'outside' 아무도 안 받아 시스템 브라우저로 넘겼다(연 탭을 못 찾은 것 포함) · '' 열 수 없는 주소라 버렸다
 */
export function openNewTabRequest(raw: unknown): 'tab' | 'outside' | '' {
  const ev = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const url = newTabUrl(ev.url);
  if (!url) return '';
  const guest = Number(ev.guest) || 0;
  if (guest) {
    for (const [view, open] of appGuests) {
      try { if (view.getWebContentsId() !== guest) continue; } catch { continue; } // 아직 붙지 않은 탭
      open(url, ev.background === true);
      return 'tab';
    }
  }
  const from = tabOfGuest(guest);
  if (from) {
    const req: TabOpenRequest = {
      type: 'open', from: from.key, session: sessionOfKey(from.key), url, background: ev.background === true, exact: true, claimed: false,
    };
    emit(req);
    if (!req.claimed) { req.exact = false; emit(req); }
    if (req.claimed) return 'tab';
  }
  openOutside(url);
  return 'outside';
}

/** 시스템 브라우저로(종전 동작) — 우리 화면의 window.open 은 데스크톱이 게이트웨이 밖 주소를 시스템 브라우저로 보낸다(web-shell openTargetFor). */
function openOutside(url: string): void {
  try { window.open(url, '_blank', 'noopener'); } catch { /* 막혔다 — 더 할 수 있는 게 없다 */ }
}

/** 스크린샷이 되는 상태로 — 차가운 대기면 따뜻하게 세우고 한 박자 기다린다(합성기가 그 webview 를 다시 그리게). */
export async function ensureCapturable(t: BTab): Promise<void> {
  if (t.mode !== 'cold') return;
  applyMode(t, 'warm');
  // 한 박자 — 숨은 창에선 타이머가 1초로 묶이므로 게스트와의 빈 왕복으로 잰다(browser-host nap 과 같은 이유).
  if (!document.hidden) { await new Promise((r) => setTimeout(r, 350)); return; }
  const end = performance.now() + 350;
  //  왕복 한 번에 한도(2초)를 둔다 — 페이지가 바쁜 고리에 빠져 있으면 executeJavaScript 가 끝나지 않아 그 세션의 명령 줄 전체가 멈춘다.
  while (performance.now() < end) {
    const r = await Promise.race([t.view.executeJavaScript('0').then(() => 'ok', () => 'err'), new Promise((res) => setTimeout(() => res('slow'), 2_000))]);
    if (r !== 'ok') return;
  }
}

// ── 자리 맞추기 ─────────────────────────────────────────────────────────────

function anchorShown(a: HTMLElement): boolean {
  if (!a.isConnected) return false;
  const r = a.getBoundingClientRect();
  if (r.width < 2 || r.height < 2) return false;
  if (r.right <= 0 || r.bottom <= 0 || r.left >= window.innerWidth || r.top >= window.innerHeight) return false;
  const cv = (a as any).checkVisibility;
  if (typeof cv === 'function') { try { return !!cv.call(a, { checkVisibilityCSS: true, checkOpacity: false }); } catch { /* 구형 */ } }
  return a.getClientRects().length > 0;
}

/** 자리의 쌓임 높이 + 1 — 자리를 품은 서랍(z 40) 같은 조상이 있으면 그 위로, 없으면 칸 장식(z ≤ 5) 위로. 팝오버(30+)는 그 위에 남는다. */
function dockZOf(a: HTMLElement): number {
  let z = 0;
  for (let n: HTMLElement | null = a; n && n !== document.body; n = n.parentElement) {
    try {
      const cs = getComputedStyle(n);
      if (cs.position !== 'static' && cs.zIndex !== 'auto') z = Math.max(z, parseInt(cs.zIndex, 10) || 0);
    } catch { /* noop */ }
  }
  return Math.max(6, z + 1);
}

function applyMode(t: BTab, mode: TabMode): void {
  t.mode = mode;
  t.lastCss = '';
  t.lastOverlayCss = '';
  const v = t.view as HTMLElement;
  const o = t.overlay;
  if (mode === 'cold') {
    v.style.cssText = `position:fixed;left:0;top:0;width:${t.layoutW}px;height:${t.layoutH}px;display:none;`;
    v.setAttribute('aria-hidden', 'true');
    o.style.display = 'none';
    try { if (document.activeElement === v) v.blur(); } catch { /* noop */ }
    return;
  }
  if (mode === 'warm') {
    // 화면 안(왼쪽 위)에 거의 투명하게 — 그려지므로 스크린샷이 되고, 눌리지 않으며(pointer-events) 맨 뒤에 깔린다.
    //  ⚠ opacity 를 **0 으로 두지 않는다** — 실측(2026-10-25): opacity:0 이면 Chromium 이 그 게스트의 그리기 박자(rAF)를
    //   초당 1번으로 낮춰(두 번째 박자 993ms) 박자에 맞춰 도는 입력·화면 갱신(리액트 등)이 1초씩 밀린다.
    //   0.01 은 사람 눈엔 안 보이고(게다가 셸 뒤에 깔린다) 박자는 정상(16ms)이다.
    v.style.cssText = `position:fixed;left:0;top:0;width:${t.layoutW}px;height:${t.layoutH}px;opacity:0.01;pointer-events:none;z-index:-1;transform:none;`;
    v.setAttribute('aria-hidden', 'true');
    o.style.display = 'none';
    try { if (document.activeElement === v) v.blur(); } catch { /* noop */ }
  }
}

/** 칸이 준 배율을 겹쳐 맞추기에 쓸 값으로 — 0.1~4 로 자르고, 못 읽으면 1. */
export function clampScale(v: unknown): number {
  return Math.max(0.1, Math.min(4, Number(v) || 1));
}

/**
 * 지금 이 탭에 걸린 배율 — 사람 칸에 겹쳐 있으면(docked) 칸 배율, 아니면 1(대기는 transform 이 없다).
 *  휠 거리는 이 배율의 역수만큼 커져 들어간다(실측 2026-10-25 상민님 앱: 칸 배율 ≈0.755 에서 1200→1590 · 600→795) —
 *  browser-host 가 휠에 이 값을 곱해 보낸다(browser-host-kit scrollPlan).
 */
export function dockScale(t: Pick<BTab, 'mode' | 'scale'>): number {
  return t.mode === 'docked' ? clampScale(t.scale()) : 1;
}

function place(t: BTab): void {
  checkFrameFocus();
  const a = t.anchor!;
  const r = a.getBoundingClientRect();
  const z = clampScale(t.scale());
  const lw = Math.max(50, Math.round(r.width / z));
  const lh = Math.max(50, Math.round(r.height / z));
  if (t.mode !== 'docked') t.dockZ = dockZOf(a);
  t.layoutW = lw;
  t.layoutH = lh;
  const v = t.view as HTMLElement;
  const css = `position:fixed;left:${Math.round(r.left)}px;top:${Math.round(r.top)}px;width:${lw}px;height:${lh}px;` +
    `transform:scale(${z});transform-origin:0 0;z-index:${t.dockZ};`;
  if (t.lastCss !== css) { v.style.cssText = css; t.lastCss = css; }
  v.removeAttribute('aria-hidden');
  const o = t.overlay;
  const ocss = `position:fixed;left:${Math.round(r.left)}px;top:${Math.round(r.top)}px;width:${Math.round(r.width)}px;height:${Math.round(r.height)}px;z-index:${t.dockZ + 1};`;
  if (t.lastOverlayCss !== ocss) { o.style.cssText = ocss; t.lastOverlayCss = ocss; }
  t.mode = 'docked';
  t.touchedAt = Date.now();
}

function park(t: BTab): void {
  const warm = t.aiAt && Date.now() - t.aiAt < AI_WARM_MS;
  applyMode(t, warm ? 'warm' : 'cold');
}

/** 한 틀 — 자리를 쥔 탭을 자리에 맞추고, 자리가 안 보이는 탭은 대기로. 자리를 쥔 탭이 있는 동안만 돈다. */
function frame(): void {
  raf = 0;
  let any = false;
  for (const t of tabs.values()) {
    if (!t.anchor) continue;
    any = true;
    if (anchorShown(t.anchor)) {
      if (t.asleep) wakeTab(t);          // 다시 보인다 — 재우기 전 주소로
      t.hiddenAt = 0;
      place(t);
    } else {
      if (t.mode === 'docked') { park(t); t.dockZ = 6; }
      if (!t.hiddenAt) t.hiddenAt = Date.now();
    }
  }
  if (any) raf = requestAnimationFrame(frame);
}
function kick(): void { if (!raf) raf = requestAnimationFrame(frame); }

/**
 * 5초마다 — 따뜻한 대기의 식히기 · 오래 안 본 탭 내리기 · 사람의 칸에 붙은 채 안 보이는 탭 재우기. (창이 숨어 rAF 가 멈춰도 이건 돈다.)
 *  ⚠ 사람의 칸에 붙은 탭(anchor)도 식히고 재운다 — 셸은 안 보는 세션 화면을 숨긴 채 살려 두므로 칸이 사라지지 않는다. 종전엔
 *   붙은 탭을 통째로 건너뛰어 AI 가 쓴 직후 숨은 칸의 탭이 투명도 1% 로 영영 그려지고, 숨은 페이지가 끝없이 돌았다(#4993 격리 리뷰).
 */
function sweep(): void {
  const now = Date.now();
  for (const t of [...tabs.values()]) {
    if (t.mode === 'docked') continue;
    //  대화상자가 떠 있는 탭은 식히지도 재우지도 내리지도 않는다 — 누군가(사람 · AI) 답해야 하는 페이지다(재우면 그 물음이 사라진다).
    if (t.aiBusy > 0 || t.handoff || t.dialogs.length) continue;
    if (t.mode === 'warm' && !(t.aiAt && now - t.aiAt < AI_WARM_MS)) applyMode(t, 'cold');
    if (t.anchor) {
      //  사람의 칸 — 내리지 않는다(칸이 그 탭을 쥐고 있다). 오래 안 보이면 재우고, 다시 보이면 frame() 이 깨운다.
      if (!t.hiddenAt) t.hiddenAt = now;
      const aiRecent = t.aiAt > 0 && now - t.aiAt < AI_KEEP_MS;
      if (!t.dockOptions?.keepAwake && !t.asleep && !aiRecent && !t.paused && now - t.hiddenAt >= SLEEP_AFTER_MS) sleepTab(t);
      continue;
    }
    const keep = t.aiAt ? Math.max(DESTROY_AFTER_MS, AI_KEEP_MS - (now - t.aiAt)) : DESTROY_AFTER_MS;
    if (now - t.touchedAt > keep) destroyTab(t.key);
  }
  if ([...tabs.values()].some((t) => t.anchor)) kick();
}

/** AI 가 쓰는 탭에만 거는 «새 창 → 같은 탭» 고리(browser-page pageSameTab). 데스크톱 앱은 새 창을 시스템 브라우저로 보낸다. */
async function sameTab(t: BTab): Promise<void> {
  //  시한 = AI 가 마지막으로 쓴 때 + AI_WARM_MS — 그 뒤엔 고리가 아무것도 바꾸지 않는다(사람이 둘러볼 땐 사이트 그대로).
  //   사람에게 넘긴 동안은 0(꺼짐) — sameTabUntil.
  try { await t.view.executeJavaScript(callSource(pageSameTab, sameTabUntil(t.aiAt, !!t.handoff, Date.now(), AI_WARM_MS))); }
  catch { /* 페이지가 막 바뀌는 중 — 다음 dom-ready 에서 다시 건다 */ }
}
