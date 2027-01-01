// v2/browser-host.ts — 데스크톱 앱 화면이 **AI 의 브라우저 명령을 받아 실행하는 자리** (#4993).
//
//  게이트웨이(src/browser/relay.ts)가 SSE 로 명령을 밀면 여기서 그 세션의 탭(browser-tabs.ts)을 골라 실행하고 결과를 POST 로
//  돌려준다. AI 쪽 툴 이름과 인자 뜻은 src/capabilities/browser.ts 가 정본이다.
//
//  ⚠ 화면이 숨어도(창을 닫아 트레이로 · 최소화 · 다른 앱이 앞) **연결을 끊지 않는다.** AI 는 사람이 안 볼 때 일한다 —
//   알림 스트림(live-sync)처럼 숨으면 끊는 규칙을 여기 쓰면 창을 닫는 순간 AI 의 브라우저가 사라진다.
//   실측: 숨은 창·최소화한 창에서도 webview 의 스크린샷·클릭·입력이 된다(2026-10-25, Electron 43.8.3).
//  ⚠ 끼워 넣은 판(?embed=1)·팝아웃(?solo=1)·브라우저에서 연 웹 UI 에서는 켜지 않는다(main.ts 가 거른다).
import { TOKEN_KEY, apiUrl, toast } from '../core.js';
import { currentWorkspace } from '../lib/net.js';
import { parseSse, retryDelay, stableConnection } from './sse.js';
import { normWebUrl } from './web-url.js';
import {
  type BTab, type TabDialog, AI_WARM_MS, CLOSED_BACK_HOME, aiBusy, allTabs, answerDialog, blankTab, cancelHandoff, destroyTab, dialogBridge, dialogOpened, dismissDialogs, dockScale,
  ensureCapturable, ensureTab, getTab, keyOfTab, markAi, onTabEvent, requestHandoff, requestReveal, sessionOfKey, storedUrls, tabNoOfKey,
  tabVisible, tabsOfSession, wakeTab,
} from './browser-tabs.js';
import { type UploadFile, callSource, evalSource, pageCaretEnd, pageEditCommand, pageFill, pageFocus, pageHasText, pagePopupSince, pageRead, pageRefPoint, pageScrollBy, pageScrollState, pageText, pageUpload } from '../lib/browser-page.js';
import {
  DIALOG_ON_LOAD_NOTE, DIALOG_STUCK_HINT, DIALOG_UNSUPPORTED_MSG, DialogBlockedError, NO_DIALOG_MSG, NO_TAB_MSG, PAUSED_MSG, captureFrame, describeDialog,
  activeAtField, dialogAnswer, dialogHeadText, dialogOpenedNote, editKeyCommand, editResultNote, humanTouchAt, isBlankUrl, loadAndWait, loadThroughDialogs, missingTabMsg, scrollPlan, HANDOFF_WAKE_FAIL, HANDOFF_WAKE_MS, type HandoffAnswer, handoffByHuman, handoffReplay, handoffShouldWake, handoffWakeText } from './browser-host-kit.js';
import { type FocusEl, createFocusGuard, createScrollKeeper } from './browser-focus-guard.js';
import { askAppUi, type UiFunctions } from '../app-ui.js';   // #5918 — 이 컴퓨터의 열쇠 · AI 가 부탁한 로그인 저장(save_login)은 암호 관리 앱이 답한다
import { type ComputerMark, COMPUTER_STORE_KEY, computerIdFrom, computerQuery, computerReport, mergeComputer, newComputerId } from './browser-computer.js';   // #6211
import { featureOn } from '../lib/state.js';
import { sessionRoute, takeUnheardHandoff } from '../lib/helper-sessions.js';   // #5999 — 도우미 세션의 알림은 가져오기(#/connect)로
import { type HandoffReason, handoffDeclineFields, leftLogin, samePrimed, SIGNED_IN_SETTLE_MS } from './browser-host-kit.js';   // #6509 — [못 해요] 의 까닭(따로 둔 줄 — 위 묶음 줄을 여러 판이 함께 고친다)

/** 게이트웨이와 맞춘 규약 판(src/browser/relay.ts BROWSER_PROTOCOL). */
const PROTOCOL = 1;
/** 스크린샷 긴 변 상한 — 모델이 줄이지 않고 그대로 보는 크기(이보다 크면 비용만 들고 모델 쪽에서 다시 줄인다). */
const SHOT_MAX = 1568;
const SESSIONLESS = 'mcp';

interface Cmd { id: string; op: string; session: string | null; args: Record<string, any>; ttl_ms?: number }

let started = false;
let hostId = '';
let ctl: AbortController | null = null;
let tries = 0;
let retryTimer = 0;
let dead = false;
/** 세션 → AI 가 지금 쓰는 탭 열쇠(browser_tabs select·new 가 바꾼다). */
const current = new Map<string, string>();
/** 탭 → 마지막 스크린샷 배율(스크린샷 좌표 → 페이지 좌표). */
const shotScale = new Map<string, number>();
/** 탭 → 마지막으로 셸에 «보이게 해 달라» 한 시각(계속 화면을 뺏지 않게). */
const revealedAt = new Map<string, number>();
/** AI 의 클릭이 사람의 키보드 초점을 가져가지 않게(#5577 — browser-focus-guard 머리말). */
/** (#6106) 이 요소가 AI 웹 칸이면 지금 사람에게 보이는지 — 자리에 겹친(docked) 칸만 보인다. warm(거의 투명 · pointer-events:none) · cold(display:none) 칸은 사람이 누를 수 없다. */
const viewOf = (el: FocusEl): 'shown' | 'hidden' | null => {
  const h = el as unknown as HTMLElement;
  const key = h?.dataset?.btKey;
  if (!key || String(h.tagName || '').toUpperCase() !== 'WEBVIEW') return null;
  const t = getTab(key);
  return t && tabVisible(t) ? 'shown' : 'hidden';
};
//  scroll(#6540) — AI 의 Tab 이 셸 칸으로 초점을 옮기며 굴린 셸 스크롤을 붙들기 시작 때 자리로 되돌린다.
const focusGuard = createFocusGuard({ doc: document, now: () => performance.now(), later: (fn, ms) => { window.setTimeout(fn, ms); }, viewOf, scroll: createScrollKeeper(document) });

/**
 * 이 컴퓨터의 표시(#6211 — browser-computer.ts 머리말). id 는 앱 저장소에 두어 화면을 다시 실어도 같다 —
 *  그래야 게이트웨이가 «그 세션이 쓰던 컴퓨터» 로 곧바로 이어 준다. 이름 · 노드 · 열쇠 번호는 다리에서 늦게 알아 와 상태로 다시 알린다.
 */
const computer: ComputerMark = { id: '' };
function loadComputerId(): string {
  const fresh = (): string => newComputerId((n) => crypto.getRandomValues(new Uint8Array(n)));
  try {
    const r = computerIdFrom(localStorage.getItem(COMPUTER_STORE_KEY), fresh);
    if (r.save) localStorage.setItem(COMPUTER_STORE_KEY, r.id);
    return r.id;
  } catch { return fresh(); }   // 저장소를 못 쓰면 이번 화면만 쓰는 id(종전과 같다 — 다시 실으면 새 컴퓨터로 보인다)
}
let learning = false;
/** 다리에서 컴퓨터 이름 · 노드 · 암호 관리 열쇠 번호를 알아 온다(바뀌었으면 상태를 다시 보고). 암호 관리 열쇠는 그 기능이 켜진 워크스페이스에서만 묻는다. */
async function learnComputer(): Promise<void> {
  if (learning) return;
  learning = true;
  try {
    const d = (window as unknown as { livelyDesktop?: { computer?: { state?: () => Promise<any> } } }).livelyDesktop;
    let node: unknown;
    try { node = (await d?.computer?.state?.())?.node?.id; } catch { /* 구 앱 · 설정 다리 없음 */ }
    let vault: { ok?: unknown; key_id?: unknown; label?: unknown } | null = null;
    if (featureOn('vault')) { try { vault = await askAppUi('vaultComputer'); } catch { /* 키체인을 못 씀 — 이름 없이 */ } }
    if (mergeComputer(computer, { node, vault })) scheduleState();
  } finally { learning = false; }
}

/** 셸이 부른다 — 데스크톱 앱 안의 본 창에서 한 번. */
export function startBrowserHost(): void {
  if (started) return;
  started = true;
  hostId = 'h' + Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(36).padStart(2, '0')).join('').slice(0, 20);
  computer.id = loadComputerId();
  void learnComputer();
  //  내 정보(암호 관리가 켜졌나)는 조금 뒤에 온다 — 한 번 더, 그 뒤로는 드물게 다시 본다(노드를 나중에 등록했을 때).
  window.setTimeout(() => { void learnComputer(); }, 15_000);
  window.setInterval(() => { void learnComputer(); }, 10 * 60_000);
  void connect();
  onTabEvent((ev) => {
    if (ev.type === 'tabs') scheduleState();
    else if (ev.type === 'dialog') noticeDialog(ev.key);
  });
  //  (#5999 · 2026-12-15) «사람이 만졌다» 는 창에 초점을 준 것 · 사람의 입력뿐이다(humanTouchAt). 초점을 잃은 것 · 창이 보이게 된 것은
  //   상태만 다시 보고한다 — 종전엔 창이 보이게 될 때도 «만짐» 으로 쳤다(화면이 깨어나기만 해도 올랐다).
  //  ⚠ 남는 한계(격리 리뷰 2026-12-15): 사람이 웹 칸(다른 문서) 안에서만 누르고 치는 동안에는 이 문서에 입력 사건이 오지 않아 만진 시각이
  //   오르지 않는다(종전부터). 새 세션은 보통 이 문서의 입력칸 · 단추로 시작하니 그때 잡힌다. AI 의 누르기 뒤 초점 오감은 누르기(pressing)에만
  //   표시한다 — AI 의 다른 입력(치기 · 굴리기)이 창 초점 사건을 내는지는 재지 못했다.
  window.addEventListener('focus', () => touched('focus'));
  window.addEventListener('blur', () => scheduleState());
  document.addEventListener('visibilitychange', () => scheduleState());
  let lastPoke = 0;
  const poke = (): void => { const n = Date.now(); if (n - lastPoke > 15_000) { lastPoke = n; touched('input'); } };
  document.addEventListener('pointerdown', poke, true);
  document.addEventListener('keydown', poke, true);
  focusGuard.install();
}

// ── 연결 ────────────────────────────────────────────────────────────────────

/** 게이트웨이가 쿠키 세션 화면을 받는 표시(src/browser/routes.ts BROWSER_HOST_HEADER) — 스트림·답·상태·표시 요청에 늘 싣는다(#5470).
 *  계정 로그인(#5430)으로 들어온 앱 창은 토큰 없이 쿠키 세션뿐이라, 이게 없으면 게이트웨이에 화면이 영영 붙지 않는다. */
const HOST_HEADER = { 'x-lively-browser-host': '1' } as const;

function headers(): Record<string, string> {
  const h: Record<string, string> = { ...HOST_HEADER };
  try { const t = localStorage.getItem(TOKEN_KEY); if (t) h.Authorization = 'Bearer ' + t; } catch { /* noop */ }
  const ws = currentWorkspace();
  if (ws && ws !== 'primary') h['x-lively-workspace'] = ws;
  return h;
}

/**
 * 화면 → 게이트웨이 POST(상태·답·표시). api() 를 쓰지 않는다 — api() 는 401 이면 토큰을 지우고 **앱 전체를 로그인 게이트로** 보낸다.
 *  이 표면은 화면 뒤에서 도는 부속이라, 여기서의 거절이 사람을 로그아웃시키면 안 된다(#5470 2차 사고: 답 경로 401 → 앱 화면이 로그인 창으로 튕겼다).
 *  401 은 다른 실패처럼 던지기만 한다 — 진짜 세션 만료는 사람 화면의 다음 api() 가 알아서 게이트를 띄운다.
 */
async function hostPost(path: string, body: unknown): Promise<any> {
  const res = await fetch(apiUrl(path), { method: 'POST', headers: { ...headers(), 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  let data: any = null;
  try { data = await res.json(); } catch { /* 빈 바디 */ }
  if (!res.ok) throw new Error((data && data.error) || ('HTTP ' + res.status));
  return data;
}

async function connect(): Promise<void> {
  if (dead || ctl) return;
  const h = headers();
  //  토큰이 없어도 붙어 본다 — 계정 로그인(#5430) 화면은 쿠키 세션으로만 들어와 있다. 로그인 전이면 401 이 오고 아래에서 다시 본다.
  const bearer = !!h.Authorization;
  const mine = new AbortController();
  ctl = mine;
  let openedAt = 0;
  try {
    const d = (window as any).livelyDesktop || {};
    const q = '?host=' + encodeURIComponent(hostId) + '&app=' + encodeURIComponent(String(d.appVersion || '')) + '&platform=' + encodeURIComponent(String(d.platform || '')) + '&resume=1' + computerQuery(computer);
    // apiUrl 이 프리뷰 접두사와 워크스페이스 표(lvly_ws)를 붙인다 — 쿼리를 먼저 붙여 넘겨야 '&' 로 잇는다.
    const res = await fetch(apiUrl('/api/ui/browser/host/stream' + q), {
      headers: { ...h, Accept: 'text/event-stream' }, signal: mine.signal,
    });
    //  토큰으로 401 = 죽은 토큰 — 로그인 게이트는 api() 가 띄운다. 다시 붙어도 같은 답이다.
    //  토큰 없이 401 = 아직 로그인 전(쿠키 세션 없음) — 백오프로 다시 본다(로그인하면 붙는다).
    if (res.status === 401) { if (bearer) dead = true; return; }
    if (!res.ok || !res.body) return;                   // 구 게이트웨이(404) · 재시작 중 — 백오프로 다시 두드린다
    openedAt = Date.now();
    //  서버에 붙은 것은 사람이 만진 것이 아니다 — 상태만 보고한다(종전엔 붙을 때마다 «방금 만짐» 으로 올렸다 · #5999 2026-12-15).
    scheduleState();
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const out = parseSse<any>(buf);
      buf = out.rest;
      for (const ev of out.events) {
        if (ev && typeof ev.op === 'string' && typeof ev.id === 'string') void run(ev as Cmd);
        else if (ev && ev.protocol && ev.protocol !== PROTOCOL) console.warn('[browser-host] 게이트웨이 규약 판이 다르다', ev.protocol);
      }
    }
  } catch { /* 끊김·재시작·abort — 아래에서 다시 붙는다 */ }
  finally {
    if (ctl === mine) {
      ctl = null;
      //  (#6584) 잘 붙어 있다가 끊긴 것이면 곧바로 다시 붙는다 — 명령을 기다리던 AI 는 끊긴 줄 모른다. 그래도 안 붙으면 종전 간격으로 늦춘다.
      const quick = !!openedAt && stableConnection(Date.now() - openedAt);
      if (quick) tries = 0;
      scheduleRetry(quick ? 100 + Math.floor(Math.random() * 300) : undefined);
    }
  }
}

function scheduleRetry(ms?: number): void {
  if (dead || retryTimer) return;
  retryTimer = window.setTimeout(() => { retryTimer = 0; void connect(); }, ms ?? retryDelay(tries++));
}

let stateTimer = 0;
/** 사람이 이 화면을 마지막으로 실제로 만진 시각(ms) — 0 = 아직 모른다(페이지가 실린 것은 만진 것이 아니다 · browser-host-kit humanTouchAt). */
let lastActive = 0;
/** AI 가 이 화면의 웹 칸을 마지막으로 누른 시각(ms) — 그 직후의 창 초점은 사람이 준 것으로 치지 않는다(AI_FOCUS_ECHO_MS). */
let aiPressAt = 0;
/** 사람이 만졌을 수 있는 사건 — 만진 시각을 고치고 상태를 보고한다. */
function touched(ev: 'focus' | 'input'): void {
  lastActive = humanTouchAt(lastActive, ev, Date.now(), aiPressAt);
  scheduleState();
}
function scheduleState(): void {
  if (stateTimer) return;
  stateTimer = window.setTimeout(() => {
    stateTimer = 0;
    if (!ctl) return;
    //  (#6211) 페이지가 열린 탭의 세션만 «그 세션 탭을 쥔 화면» 으로 알린다 — 칸을 열기만 해서 생긴 빈 탭이 있다고
    //   그 컴퓨터로 첫 명령을 끌어오면, 사람이 로그인해 둔 다른 컴퓨터를 두고 빈 브라우저에서 시작한다.
    const sessions = [...new Set(allTabs().filter((t) => t.url && !isBlankUrl(t.url)).map((t) => sessionOfKey(t.key)))];
    void hostPost('/api/ui/browser/host/state', { host: hostId, focused: document.hasFocus() && document.visibilityState === 'visible', ...activeAtField(lastActive), sessions, computer: computerReport(computer) }).catch(() => { /* 다음 보고에서 맞는다 */ });
  }, 400);
}

async function reply(id: string, ok: boolean, payload: unknown): Promise<void> {
  const body = ok ? { host: hostId, id, ok: true, result: payload } : { host: hostId, id, ok: false, error: String(payload || '실패') };
  try { await hostPost('/api/ui/browser/host/reply', body); }
  catch (e) {
    // 결과가 너무 크거나(413) 잠깐 끊겼다 — 실패로라도 한 번 더 알린다(AI 가 시간 초과까지 기다리지 않게).
    //  fetch 가 던진 TypeError 는 줄이 끊긴 것이다(서버의 거절이 아니다) — 답을 들고 있다가 다시 붙은 뒤 보낸다(run · seen).
    if (e instanceof TypeError) { seen.set(id, body); return; }
    if (ok) { try { await hostPost('/api/ui/browser/host/reply', { host: hostId, id, ok: false, error: '결과를 돌려보내지 못했습니다: ' + ((e as Error)?.message || e) }); } catch { /* 포기 */ } }
  }
}

/** 세션마다 명령을 한 줄로 — 같은 탭에 클릭과 스크린샷이 겹치면 순서가 뒤엉킨다.
 *  사람에게 넘기기(handoff) · 로그인 저장 부탁(save_login)만 줄 밖이다 — 몇 분을 기다리는 명령이 그 세션의 다른 명령(상태 보기 등)을 막으면 안 된다. */
const queues = new Map<string, Promise<unknown>>();
const UNQUEUED = new Set(['handoff', 'save_login']);
/**
 * (#6584) 이미 받은 명령 — 스트림이 끊겼다 이어지면 게이트웨이가 기다리던 명령을 다시 민다(relay resume). 두 번 하지 않는다(누르기 · 치기가 두 번 간다).
 *  답을 보내지 못한 채 끝난 것은 그 답을 다시 보낸다.
 */
const seen = new Map<string, unknown>();
const SEEN_MAX = 200;
async function run(cmd: Cmd): Promise<void> {
  if (seen.has(cmd.id)) {
    const unsent = seen.get(cmd.id);
    if (unsent) { seen.set(cmd.id, null); void hostPost('/api/ui/browser/host/reply', unsent).catch(() => { seen.set(cmd.id, unsent); }); }
    return;
  }
  seen.set(cmd.id, null);
  if (seen.size > SEEN_MAX) seen.delete(seen.keys().next().value as string);
  const qk = cmd.session || SESSIONLESS;
  const prev = UNQUEUED.has(cmd.op) ? Promise.resolve() : (queues.get(qk) || Promise.resolve());
  //  시간 한도(ttl_ms — 게이트웨이가 이 명령을 기다리는 길이)를 **받은 때부터** 잰다(두 기계의 시계를 맞출 필요가 없다).
  //   ① 앞 명령 때문에 한도를 넘긴 명령은 실행하지 않는다 — AI 는 이미 시간 초과로 들었고 다시 보냈을 수 있어, 늦게 실행하면 두 번 누른다.
  //   ② 한도를 넘겨도 안 끝나는 일은 줄에서 놓아준다 — 페이지가 멈춰 한 명령이 안 끝나면 그 세션의 뒤 명령이 영영 막혔다(#4993 격리 리뷰).
  //   한도가 없는 명령(옛 게이트웨이)은 종전대로 끝까지 기다린다.
  const ttl = Number(cmd.ttl_ms) > 0 ? Number(cmd.ttl_ms) : 0;
  const deadline = performance.now() + ttl - 250;
  const job = prev.catch(() => null).then(() => {
    if (!ttl) return handle(cmd);
    const left = deadline - performance.now();
    if (left <= 0) throw new Error('앞 명령이 오래 걸려 시간 한도가 지났습니다 — 이 명령은 실행하지 않았습니다. 상태를 확인하고 다시 시도하세요.');
    return within(handle(cmd), left, '시간 한도를 넘겼습니다 — 페이지가 아직 처리 중일 수 있습니다. 같은 동작을 다시 보내기 전에 화면을 확인하세요.');
  });
  if (!UNQUEUED.has(cmd.op)) queues.set(qk, job);
  try { await reply(cmd.id, true, await job); }
  catch (e) { await reply(cmd.id, false, (e as Error)?.message || String(e)); }
  finally { if (queues.get(qk) === job) queues.delete(qk); }
}

// ── 명령 ────────────────────────────────────────────────────────────────────

async function handle(cmd: Cmd): Promise<unknown> {
  const S = cmd.session || SESSIONLESS;
  const a = cmd.args || {};
  switch (cmd.op) {
    case 'tabs': return opTabs(S, a);
    case 'navigate': return opNavigate(S, a);
    case 'screenshot': return withTab(S, a, false, (t) => {
      //  값을 넣은 탭은 찍지 않는다 — 아이디 · 일회용 번호는 글자 그대로 보이고, 사이트의 [비밀번호 보기]를 누르면 비밀번호도 보인다(#5918).
      if (t.secretAt) throw new Error(SECRET_LOCK_MSG);
      return opShot(t, a);
    }, false, true);
    case 'act': return opAct(S, a);
    case 'read': return withTab(S, a, false, async (t) => ({ tab: tabNoOfKey(t.key), ...(t.secretAt ? { note: SECRET_READ_NOTE } : {}), ...(await exec(t, callSource(pageRead, { filter: a.filter || 'interactive', query: a.query || '', ref: a.ref || '', max: a.max_nodes || 400, hideValues: !!t.secretAt }))) }));
    case 'fill': return withTab(S, a, false, async (t) => {
      let r: any;
      //  값을 넣자(input · change) 페이지가 대화상자를 띄우면 그 자리에서 돌려준다 — 값은 들어갔고 페이지는 그 창에서 멈춰 있다.
      try { r = await exec(t, callSource(pageFill, String(a.ref || ''), a.value)); }
      catch (e) { if (e instanceof DialogBlockedError) return { ...summary(t), ref: a.ref, note: dialogOpenedNote('값을 넣자', e.dialog) }; throw e; }
      if (!r?.ok) throw new Error(r?.error || '값을 넣지 못했습니다');
      return { ...summary(t), ref: a.ref, value: r.value };
    });
    case 'text': return withTab(S, a, false, async (t) => ({ tab: tabNoOfKey(t.key), ...(await exec(t, callSource(pageText, a.max_chars || 40_000))) }));
    case 'upload': return withTab(S, a, false, (t) => opUpload(t, a));
    case 'eval': return withTab(S, a, false, (t) => {
      if (t.secretAt) throw new Error(SECRET_LOCK_MSG);
      //  표시는 실행 전에 — 돌다 실패해도 페이지엔 이미 무언가 심겼을 수 있다(#5918).
      t.aiEvalAt = Date.now();
      try { noteEvalOrigin(new URL(t.url).origin); } catch { /* about:blank 등 */ }
      return opEval(t, String(a.code || ''));
    });
    case 'console': {
      const ct = pickTab(S, a.tab, false);
      if (ct.secretAt) throw new Error(SECRET_LOCK_MSG);
      return opConsole(S, a);
    }
    case 'fill_secret': return withTab(S, a, false, (t) => opFillSecret(t, a));
    case 'handoff': return opHandoff(S, a);
    case 'save_login': return opSaveLogin(S, a);
    case 'dialog': return opDialog(S, a);
    default: throw new Error('모르는 명령입니다: ' + cmd.op + ' — 데스크톱 앱 화면을 새로고침해 최신으로 맞추세요.');
  }
}

// ── 암호 관리(#5918) ─────────────────────────────────────────────────────────────
//  값은 이 화면을 지나지 않는다 — 게이트웨이가 이 사람의 기기 열쇠로 잠근 상자(sealed)를 데스크톱 앱 메인에 넘기고, 메인이 열어 탭에 친다.
//  여기서 하는 일: ① AI 가 eval 을 돌린 탭 · 출처에는 넣지 않는다 ② ref 칸에 초점만 준다 ③ 넣은 탭은 페이지가 바뀔 때까지 읽기 잠금.
const SECRET_LOCK_MSG = '이 탭에는 방금 암호 관리 값을 넣었습니다 — 페이지가 바뀔 때까지 browser_eval · browser_console · browser_screenshot 은 막혀 있습니다(browser_read 는 값 없이 됩니다). 받아 둔 ref 로 [로그인]을 누르세요. 로그인 뒤에도 페이지가 그대로면 browser_navigate 로 같은 주소를 다시 여세요.';
const SECRET_READ_NOTE = '암호 관리 값을 넣은 탭이라 입력칸 값은 가려 읽었습니다(페이지가 바뀌면 풀립니다).';
/** AI 가 eval 을 돌린 출처 — 같은 출처의 다른 탭에도 넣지 않는다(같은 출처 저장소 · 서비스 워커로 이어질 수 있다).
 *  화면을 새로고침해도 남게 sessionStorage 에 둔다(앱을 다시 켜면 지워진다 — 격리 리뷰 2026-12-05 6번). */
const EVAL_ORIGINS_KEY = 'lively.browser.evalOrigins';
const evalOrigins = new Set<string>((() => { try { return JSON.parse(sessionStorage.getItem(EVAL_ORIGINS_KEY) || '[]') as string[]; } catch { return []; } })());
function noteEvalOrigin(origin: string): void {
  evalOrigins.add(origin);
  try { sessionStorage.setItem(EVAL_ORIGINS_KEY, JSON.stringify([...evalOrigins].slice(-200))); } catch { /* 프라이빗 모드 */ }
}

async function opFillSecret(t: BTab, a: Record<string, any>): Promise<Record<string, unknown>> {
  const base = { tab: tabNoOfKey(t.key), ref: String(a.ref || '') };
  const vault = (window as unknown as { livelyDesktop?: { browserVault?: { fill?: (x: unknown) => Promise<any> } } }).livelyDesktop?.browserVault;
  if (!vault?.fill) throw new Error('이 화면은 암호 관리 값을 넣지 못합니다 — 라이블리 데스크톱 앱(최신)의 웹 칸에서만 넣습니다. 앱을 업데이트하거나 browser_handoff 로 사람에게 넘기세요.');
  let origin = '';
  try { origin = new URL(t.url).origin; } catch { /* noop */ }
  if (t.aiEvalAt || (origin && evalOrigins.has(origin))) {
    return { ...base, outcome: 'refused', reason: 'AI 가 이 탭(또는 같은 사이트)에서 browser_eval 을 돌렸습니다 — 그 코드가 넣은 값을 읽을 수 있어 넣지 않습니다. 사람에게 넘기거나(browser_handoff), 사람이 앱을 다시 연 뒤 새 탭에서 하세요.' };
  }
  const f = await exec(t, callSource(pageFocus, base.ref));
  if (!f?.ok) return { ...base, outcome: 'refused', reason: f?.error || '입력칸에 초점을 주지 못했습니다.' };
  let id = 0;
  try { id = Number(t.view.getWebContentsId()); } catch { /* 아직 안 붙은 탭 */ }
  if (!id) return { ...base, outcome: 'failed', reason: '탭이 아직 준비되지 않았습니다 — 잠시 뒤 다시 하세요.' };
  //  잠금은 넣기 **전에** 건다 — 메인이 치는 동안 · 친 뒤에 들어오는 읽기 명령이 값을 보지 못하게. 넣지 않았으면(거절 · 막힘) 되돌린다.
  const was = t.secretAt;
  t.secretAt = Date.now();
  let r: any = null;
  //  local = 이 컴퓨터에만 둔 개인 로그인 — 상자 없이 칸 번호만 온다. 메인이 제 파일에서 값을 골라 친다(사이트 · 권한도 그 파일 기준 + 더 엄한 쪽).
  const local = a.local && typeof a.local === 'object' ? { ...a.local, ws: currentWorkspace() } : null;
  try { r = await vault.fill({ id, sealed: local ? null : (a.sealed || null), ...(local ? { local } : {}) }); }
  catch (e) { r = { outcome: 'failed', reason: (e as Error)?.message || String(e) }; }
  const outcome = String(r?.outcome || 'failed');
  if ((outcome === 'refused' || outcome === 'declined') && !was) t.secretAt = 0;
  return { ...base, outcome, reason: r?.reason || null, host: r?.host || null };
}

/**
 * AI 의 «이 로그인 저장할까요?»(vault_save_ask) — 데스크톱 앱이 직접 저장 창을 띄운다. 사람이 값을 그 창에 넣는다 — 이 화면 · 서버 · AI 는 값을 보지 않는다.
 *  사이트는 탭의 실제 주소(메인이 그 탭에서 읽는다 — AI 가 고르지 않는다). 돌아오는 것은 앱이 서명한 메타(값 없음)와 «어디에 저장됐나».
 *  여기서는 탭과 되묻기만 맡는다. 창을 띄우고 그 뒤 컴퓨터를 연결하고 목록에 올리는 것은 암호 관리 앱이다(saveLogin).
 */
//  사람이 [저장 안 함]을 고른 뒤 같은 세션 · 같은 사이트로 다시 묻지 않는다(10분) — AI 가 같은 창을 되풀이해 띄워 앱을 막지 못하게(격리 리뷰 2026-12-06 2번).
const SAVE_DECLINE_HOLD_MS = 10 * 60_000;
const saveDeclinedAt = new Map<string, number>();
async function opSaveLogin(S: string, a: Record<string, any>): Promise<Record<string, unknown>> {
  if (S === SESSIONLESS) throw new Error('vault_save_ask 는 세션 안에서만 부를 수 있습니다.');
  let me: Awaited<ReturnType<UiFunctions['vaultComputer']>>;
  try { me = await askAppUi('vaultComputer'); }
  catch (e) { return { outcome: 'failed', reason: '암호 관리 화면을 불러오지 못했습니다 — ' + ((e as Error)?.message || String(e)) }; }
  if (!me?.saves) {
    return { outcome: 'refused', reason: '이 데스크톱 앱은 «이 컴퓨터에 로그인 저장» 이 들어가기 전 판입니다 — 사람에게 앱을 새 버전으로 다시 시작해 달라고 하거나, browser_handoff 로 직접 로그인을 부탁하세요.' };
  }
  //  이 컴퓨터가 [암호 관리]에 연결돼 있어야 서버가 저장 결과(서명 메타)를 받는다(격리 리뷰 2026-12-06 1번).
  //   (#6211) 연결 전이어도 저장 창은 띄운다 — 사람이 [저장]한 뒤에 앱이 연결한다.
  const keys: string[] = Array.isArray(a.keys) ? a.keys.map(String) : [];
  if (!me.ok || !me.key_id) return { outcome: 'failed', reason: '이 컴퓨터의 암호 관리 열쇠를 열지 못했습니다 — ' + (me.error || '키체인을 확인하세요') };
  const connected = keys.includes(me.key_id);
  const t = pickTab(S, a.tab, false);
  let site = '';
  try { site = new URL(t.url).host; } catch { /* about:blank — 메인이 거절한다 */ }
  const hold = `${S}|${site}`;
  const last = saveDeclinedAt.get(hold) || 0;
  if (Date.now() - last < SAVE_DECLINE_HOLD_MS) {
    return { outcome: 'declined', reason: '사람이 방금 이 사이트의 로그인을 [저장 안 함]으로 골랐습니다 — 다시 묻지 마세요. 로그인이 필요하면 browser_handoff.' };
  }
  markAi(t);
  reveal(t);
  let id = 0;
  try { id = Number(t.view.getWebContentsId()); } catch { /* 아직 안 붙은 탭 */ }
  if (!id) return { outcome: 'failed', reason: '탭이 아직 준비되지 않았습니다 — 잠시 뒤 다시 하세요.' };
  const message = String(a.message || '').slice(0, 400);
  notifyHuman(S, 'AI가 로그인을 저장할지 묻고 있습니다', message || '열린 창에서 저장할지 골라 주세요.');
  const r = await askAppUi('saveLogin', { id, member: String(a.member || ''), title: String(a.title || '').slice(0, 120), message, connected })
    .catch((e) => ({ outcome: 'failed', reason: (e as Error)?.message || String(e) }));
  if (r.outcome === 'declined') saveDeclinedAt.set(hold, Date.now());
  return r.outcome === 'saved' ? { ...r, tab: tabNoOfKey(t.key) } : { ...r };
}

/** 이 세션의 탭을 고른다 — tab 을 주면 그 번호, 아니면 AI 가 지금 쓰는 탭 → 사람에게 보이는 탭 → 아무 탭 → 저장된 주소(dormant). */
function pickTab(S: string, tabArg: unknown, create: boolean, makeNumbered = false): BTab {
  if (tabArg !== undefined && tabArg !== null && String(tabArg) !== '') {
    const key = keyOfTab(S, String(tabArg));
    let t = getTab(key) || (storedUrls()[key] ? ensureTab(key) : null);
    //  이동(navigate)만 그 번호의 탭이 없으면 만든다 — 웹 판 원격 화면이 칸의 탭 번호로 처음 주소를 열 때(#4993 (A)).
    //   보기 · 누르기 · 사람에게 넘기기는 만들지 않는다(없는 탭을 «본» 결과가 빈 페이지면 그게 거짓이고, 넘기기는 빈 탭에 부탁을 건다).
    //   번호를 짚어 만든 탭은 AI 의 기본 탭(current)으로 삼지 않는다 — 있는 탭을 번호로 짚을 때와 같다(사람이 웹 판에서 연 탭이
    //   AI 의 «지금 쓰는 탭» 이 되지 않게 — 격리 리뷰).
    if (!t && makeNumbered) t = ensureTab(key, 'about:blank');
    if (!t) throw new Error(missingTabMsg(tabArg));
    return t;
  }
  const cur = current.get(S);
  const ct = cur ? getTab(cur) : null;
  if (ct) return ct;
  const mine = tabsOfSession(S);
  const vis = mine.find((t) => t.mode === 'docked') || mine.sort((x, y) => Number(tabNoOfKey(x.key)) - Number(tabNoOfKey(y.key)))[0];
  if (vis) { current.set(S, vis.key); return vis; }
  const stored = Object.entries(storedUrls()).filter(([k, u]) => u && sessionOfKey(k) === S).map(([k]) => k)
    .sort((x, y) => Number(tabNoOfKey(x)) - Number(tabNoOfKey(y)))[0];
  if (stored) { const t = ensureTab(stored); current.set(S, t.key); return t; }
  if (!create) throw new Error(NO_TAB_MSG);
  const t = ensureTab(S, 'about:blank');
  current.set(S, t.key);
  return t;
}

/**
 * 탭을 골라 AI 표시를 켠 채 일을 시킨다. 사람이 [AI 멈춤]을 눌러 둔 탭이면 거절한다.
 *  페이지가 대화상자를 띄워 멈춰 있으면(#5883) 페이지를 건드리는 명령은 **곧바로** 거절한다 — 무엇이 떠 있고 어떻게 답하는지와 함께.
 *  종전엔 멈춘 페이지에 자바스크립트를 보내 20~30초 시간 초과를 되풀이했고, 대화상자가 닫히는 순간 쌓인 명령이 한꺼번에 돌았다.
 *  dialogOk = 대화상자가 떠 있어도 할 수 있는 명령(찍기 · 답하기 — 페이지 자바스크립트를 안 부른다).
 */
async function withTab<T>(S: string, a: Record<string, any>, create: boolean, fn: (t: BTab) => Promise<T>, makeNumbered = false, dialogOk = false): Promise<T> {
  const t = pickTab(S, a.tab, create, makeNumbered);
  if (t.paused) throw new Error(PAUSED_MSG);
  if (!dialogOk) blockIfDialog(t);
  markAi(t);
  revealOnce(t);
  aiBusy(t, 1);
  try {
    await within(t.ready, 15_000, '탭이 준비되지 않았습니다(15초)');
    //  사람의 칸에서 오래 안 보여 재운 탭 — 재우기 전 주소를 다시 싣고 다 실릴 때까지(최대 15초) 기다린 뒤 일한다.
    if (t.asleep) await loadAndWait(t.view, () => wakeTab(t), 15_000);
    keepAiFocus(t);
    return await fn(t);
  } finally { aiBusy(t, -1); }
}

/**
 * AI 가 쓰는 탭은 «초점을 쥔 것처럼» 굴게 한다 — 데스크톱 앱이 그 게스트에 초점 흉내(CDP Emulation.setFocusEmulationEnabled)를 건다(#5577).
 *  지킴이(browser-focus-guard)가 AI 클릭 뒤 초점을 사람 자리로 돌려주면 그 페이지는 blur 를 받는다 — 눌러서 연 자동완성·콤보 목록이
 *  곧바로 닫혀 AI 가 고를 수 없다(실측: 흉내 없으면 focus→blur 로 목록 닫힘 · 흉내 있으면 열린 채). 흉내를 걸면 초점이 사람에게 있어도
 *  페이지는 계속 초점을 가진 줄 안다(헤드리스 자동화가 뒤에 깔린 페이지에 쓰는 것과 같은 방법).
 *  능력이 없는 구 앱이면 아무것도 안 한다(지킴은 그대로 — 사람 입력이 우선이다). 앱이 이미 건 탭은 그쪽에서 바로 돌아온다.
 */
function keepAiFocus(t: BTab): void {
  const keep = (window as unknown as { livelyDesktop?: { browserKeepFocus?: (id: number) => Promise<unknown> } }).livelyDesktop?.browserKeepFocus;
  if (typeof keep !== 'function') return;
  let id = 0;
  try { id = Number(t.view.getWebContentsId()); } catch { return; }   // 아직 안 붙은 탭 — 다음 명령에서 건다
  if (!id) return;
  void Promise.resolve().then(() => keep(id)).then((r) => {
    //  흉내는 보탬일 뿐이라 명령은 계속한다 — 다만 실패는 한 번 남긴다(증상은 «AI 가 연 목록이 닫힌다» 라 원인을 찾기 어렵다).
    const res = r as { ok?: boolean; error?: string } | undefined;
    if (res && res.ok === false && !keepWarned.has(t.view)) { keepWarned.add(t.view); console.warn('[browser] 초점 흉내를 못 걸었습니다:', res.error); }
  }).catch(() => { /* 다리 자체가 실패 — 구 앱 · 창이 닫히는 중 */ });
}
const keepWarned = new WeakSet<object>();

/** 처음 쓸 때(또는 5분 만에) 셸에게 «이 세션 웹 칸을 보이게» — 사람이 AI 가 무엇을 하는지 보게. 매번 화면을 뺏지는 않는다. */
function revealOnce(t: BTab): void {
  const last = revealedAt.get(t.key) || 0;
  if (Date.now() - last < 5 * 60_000) return;
  revealedAt.set(t.key, Date.now());
  reveal(t);
}

/** 같은 창은 로컬 사건으로, 다른 창은 서버 사건으로 보인다. 서버 전송 실패는 브라우저 명령을 막지 않는다. */
function reveal(t: BTab): void {
  if (t.mode !== 'docked') requestReveal(t);
  const session = sessionOfKey(t.key);
  const tab = tabNoOfKey(t.key);
  if (session === SESSIONLESS || !session || !tab) return;
  void hostPost('/api/ui/browser/host/reveal', { session, tab }).catch(() => { /* 표시 힌트가 끊겨도 실제 브라우저 명령은 계속한다 */ });
}

function summary(t: BTab): Record<string, unknown> {
  return {
    tab: tabNoOfKey(t.key), url: t.url, title: t.title, loading: t.loading,
    visible_to_human: tabVisible(t),
    ...(t.lastError ? { error: t.lastError } : {}),
    ...dialogFields(t),
  };
}

/** 결과에 싣는 대화상자 칸 — 떠 있으면 맨 앞 것과(AI 가 다음에 답할 것) 줄 선 수. */
function dialogFields(t: BTab): Record<string, unknown> {
  if (!t.dialogs.length) return {};
  return { dialog: describeDialog(t.dialogs[0]), ...(t.dialogs.length > 1 ? { dialogs_pending: t.dialogs.length } : {}) };
}

/** 대화상자가 떠 있으면 그 내용으로 곧바로 거절한다(페이지가 멈춰 있어 자바스크립트도 입력도 안 돌아온다). */
function blockIfDialog(t: BTab): void {
  if (t.dialogs.length) throw new DialogBlockedError(t.dialogs[0], t.dialogs.length - 1);
}

function within<T>(p: Promise<T>, ms: number, msg: string): Promise<T> {
  let timer = 0;
  return Promise.race([p, new Promise<T>((_, rej) => { timer = window.setTimeout(() => rej(new Error(msg)), ms); })]).finally(() => clearTimeout(timer));
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/**
 * 잠깐 기다리기 — 창이 보이면 타이머, **숨어 있으면 게스트와의 빈 왕복**으로 잰다.
 *  ⚠ 숨은 화면(트레이로 닫은 창·최소화)의 타이머는 Chromium 이 1초 단위로 묶고, 숨은 지 5분이 지나면 연달아 거는 타이머를
 *   **1분에 한 번**으로 묶는다(intensive throttling). 실측(2026-10-25): 숨긴 창에서 16ms 쉬기가 0.9초 → 끌기 한 번 11초.
 *   IPC 왕복(executeJavaScript)은 묶이지 않는다.
 *  ⚠ 데스크톱 앱 쪽에서 backgroundThrottling 을 끄는 길은 쓰지 않는다 — Electron 문서상 끄면 창을 숨겨도 visibilityState 가 visible 로
 *   남아, 앱 곳곳의 «document.hidden 이면 쉰다»(폴링·스트림)가 트레이에서도 계속 돈다(#4993 격리 리뷰). 그래서 이 화면이 스스로 잰다.
 */
async function nap(t: BTab, ms: number): Promise<void> {
  if (ms <= 0) return;
  //  대화상자에 멈춘 페이지와는 왕복이 안 된다(ping 이 곧바로 false) — 그땐 (숨은 창에선 묶이더라도) 타이머로 쉰다.
  //   왕복으로 재면 곧바로 끝나는 쉬기를 고리마다 되풀이해 화면 스레드를 붙잡는다(빈 고리 · #5883 격리 리뷰).
  if (!document.hidden || t.dialogs.length) { await sleep(ms); return; }
  const end = performance.now() + ms;
  while (performance.now() < end) {
    if (!(await ping(t))) return;
  }
}

/** 게스트와의 빈 왕복 한 번 — 2초 안에 끝나면 true. 페이지가 바쁜 고리에 빠지면 executeJavaScript 가 끝나지 않으므로 한도를 둔다. */
async function ping(t: BTab): Promise<boolean> {
  if (t.dialogs.length) return false;   // 대화상자에 멈춘 페이지 — 왕복이 안 돌아온다(기다리지 않는다)
  const r = await Promise.race([
    Promise.resolve().then(() => t.view.executeJavaScript('0')).then(() => 'ok', () => 'err'),
    sleep(2_000).then(() => 'slow'),
  ]);
  return r === 'ok';
}

/**
 * 페이지에서 자바스크립트 한 번 — 한도 안에서. 대화상자가 떠 있으면 보내지 않고, 도중에 뜨면 기다리지 않고 DialogBlockedError 로 끝낸다
 *  (그 실행은 대화상자가 닫힌 뒤 마저 돈다 — 결과는 버린다). 구 앱(대화상자를 못 넘겨받는다)에서 답이 없으면 시스템 창일 수 있다고 덧붙인다.
 */
async function exec(t: BTab, src: string, ms = 20_000): Promise<any> {
  blockIfDialog(t);
  const watch = dialogOpened(t);
  const stuck = `페이지가 ${Math.round(ms / 1000)}초 안에 답하지 않았습니다` + (dialogBridge() ? '' : DIALOG_STUCK_HINT);
  try {
    return await Promise.race([
      within(t.view.executeJavaScript(src, false), ms, stuck),
      watch.promise.then((d) => { throw new DialogBlockedError(d, Math.max(0, t.dialogs.length - 1)); }),
    ]);
  } finally { watch.off(); }
}

async function opTabs(S: string, a: Record<string, any>): Promise<unknown> {
  const action = String(a.action || 'list');
  if (action === 'new') {
    const nos = new Set<number>([...tabsOfSession(S).map((t) => Number(tabNoOfKey(t.key))),
      ...Object.keys(storedUrls()).filter((k) => sessionOfKey(k) === S).map((k) => Number(tabNoOfKey(k)))]);
    let n = 1;
    while (nos.has(n)) n++;
    const key = keyOfTab(S, n);
    //  주소를 먼저 검사한다 — 정규화는 지금 http(s) 아니면 검색어로 바꾸지만, 그 불변식을 여기서도 못 박는다(file: · javascript: 를 싣지 않게).
    //  `about:blank` 은 «빈 새 탭» 이다 — 주소 없이 여는 것과 같다(정규화에 넣으면 구글 검색이 열린다 — isBlankUrl).
    const u = a.url && !isBlankUrl(a.url) ? normWebUrl(String(a.url)) : '';
    if (a.url && !isBlankUrl(a.url) && !/^https?:\/\//i.test(u)) throw new Error('http(s) 주소만 열 수 있습니다: ' + a.url);
    const t = ensureTab(key, 'about:blank');
    current.set(S, key);
    markAi(t);
    reveal(t);
    revealedAt.set(key, Date.now());
    if (u) {
      await within(t.ready, 15_000, '새 탭이 준비되지 않았습니다(15초)');
      await loadAndWait(t.view, () => t.view.loadURL(u), 30_000);
    }
  } else if (action === 'close') {
    const key = a.tab ? keyOfTab(S, String(a.tab)) : current.get(S);
    if (!key || (!getTab(key) && !storedUrls()[key])) throw new Error('닫을 탭이 없습니다 — browser_tabs 로 탭 번호를 확인하세요.');
    const t = getTab(key);
    if (t?.paused) throw new Error(PAUSED_MSG);
    //  떠 있던 대화상자는 취소로 닫고 닫는다(없애는 탭은 게스트가 닫히며 데스크톱이 거둔다 — 그래도 페이지에 «취소» 를 먼저 준다).
    if (t && t.dialogs.length && !t.anchor) await dismissDialogs(t);
    let note = '';
    if (t && t.anchor) {
      //  사람의 칸이 쥔 탭 — 없애면 칸에 빈 자리만 남고, 같은 번호로 다시 연 탭이 칸에 안 붙어 사람에게 안 보인다(#4993 격리 리뷰).
      blankTab(t);
      note = '사람의 화면에 열려 있던 탭이라 닫지 않고 비웠습니다(빈 페이지).';
    } else destroyTab(key, true);
    if (current.get(S) === key) current.delete(S);
    return note ? { ...listTabs(S), note } : listTabs(S);
  } else if (action === 'select') {
    if (!a.tab) throw new Error('select 에는 tab 이 필요합니다');
    const t = pickTab(S, a.tab, false);
    if (t.paused) throw new Error(PAUSED_MSG);
    current.set(S, t.key);
    markAi(t);
    revealOnce(t);
  }
  return listTabs(S);
}

function listTabs(S: string): Record<string, unknown> {
  const live = tabsOfSession(S);
  const keys = new Set(live.map((t) => t.key));
  const stored = storedUrls();
  const dormant = Object.keys(stored).filter((k) => stored[k] && sessionOfKey(k) === S && !keys.has(k));
  const cur = current.get(S) || '';
  const rows = [
    ...live.map((t) => ({ tab: tabNoOfKey(t.key), url: t.url, title: t.title, current: t.key === cur, open: true, visible_to_human: tabVisible(t), loading: t.loading, ...(t.paused ? { paused: true } : {}), ...(t.asleep ? { asleep: true } : {}), ...dialogFields(t) })),
    ...dormant.map((k) => ({ tab: tabNoOfKey(k), url: stored[k], title: '', current: k === cur, open: false, visible_to_human: false, loading: false })),
  ].sort((x, y) => Number(x.tab) - Number(y.tab));
  return {
    tabs: rows,
    session_visible: live.some((t) => tabVisible(t)),
    note: rows.length ? undefined : '이 세션엔 아직 탭이 없습니다 — browser_navigate 로 열면 사람의 화면(세션 우측 사이드바 [웹])에도 뜹니다.',
  };
}

async function opNavigate(S: string, a: Record<string, any>): Promise<unknown> {
  return withTab(S, a, true, async (t) => {
    const ms = Math.max(1_000, Math.min(120_000, Number(a.timeout_ms) || 30_000));
    //  대화상자에 멈춘 페이지는 다른 주소로 못 간다 — 떠 있던 것을 취소로 닫고 간다(브라우저도 이동하면 그 창을 거둔다). 무엇을 닫았는지 알린다.
    const closed: TabDialog[] = t.dialogs.length ? await dismissDialogs(t) : [];
    if (a.url && isBlankUrl(a.url)) {
      //  «빈 화면으로» — 정규화에 넣으면 검색어로 읽혀 구글 검색이 열린다(browser-host-kit isBlankUrl). 탭을 비우고 주소도 잊는다.
      blankTab(t);
    } else if (a.url) {
      const u = normWebUrl(String(a.url));
      if (!/^https?:\/\//i.test(u)) throw new Error('http(s) 주소만 열 수 있습니다: ' + a.url);
      //  (#6584) 화면이 미리 연 그 주소다 — 사람이 이미 로그인하는 중일 수 있어 다시 싣지 않는다(한 번만 — 다시 부르면 연다).
      const primed = samePrimed(t.primed, u, t.url);
      t.primed = '';
      t.home = u;
      if (primed) {
        const end = Date.now() + 8_000;
        while (t.loading && !t.dialogs.length && Date.now() < end) await nap(t, 150);
        return { ...summary(t), note: '가져오기 화면이 이 주소를 미리 열어 두어 다시 열지 않았습니다. 사람이 이미 로그인하고 있을 수 있습니다. 지금 화면에서 이어서 하세요. 새로 열어야 하면 한 번 더 부르세요.' };
      }
      await navThrough(t, () => t.view.loadURL(u), ms, closed);
    } else if (a.action === 'back') {
      if (!t.view.canGoBack()) throw new Error('뒤로 갈 곳이 없습니다');
      await navThrough(t, () => t.view.goBack(), ms, closed);
    } else if (a.action === 'forward') {
      if (!t.view.canGoForward()) throw new Error('앞으로 갈 곳이 없습니다');
      await navThrough(t, () => t.view.goForward(), ms, closed);
    } else if (a.action === 'reload') {
      await navThrough(t, () => t.view.reload(), ms, closed);
    }
    const notes = [
      ...(closed.length ? [`떠나는 페이지에 떠 있던 대화상자 ${closed.length}개를 취소로 닫고 이동했습니다.`] : []),
      ...(t.dialogs.length ? [DIALOG_ON_LOAD_NOTE] : []),
    ];
    return { ...summary(t), ...(closed.length ? { closed_dialogs: closed.map((d) => describeDialog(d)) } : {}), ...(notes.length ? { note: notes.join(' ') } : {}) };
  }, true, true);   // 이동만 그 번호의 탭이 없으면 만든다(pickTab makeNumbered) · 대화상자가 떠 있어도 된다(위에서 닫고 간다)
}

/** 이동 — 이동 중 뜬 대화상자의 판정은 browser-host-kit loadThroughDialogs(떠나는 페이지의 것은 닫고 · 새 페이지의 것은 돌려준다). */
function navThrough(t: BTab, kick: () => unknown, ms: number, closed: TabDialog[]): Promise<'done' | 'dialog'> {
  return loadThroughDialogs(t.view, kick, ms, { opened: () => dialogOpened(t), dismissAll: () => dismissDialogs(t) }, closed);
}

/** 찍기 — 대화상자가 떠 있어도 찍는다(이미 그린 화면이 온다 — 대화상자는 페이지 밖 사람의 칸에 그려지므로 사진엔 없다. 내용은 dialog 칸). */
async function opShot(t: BTab, a: Record<string, any>): Promise<unknown> {
  try { return { ...summary(t), ...(await shot(t, Array.isArray(a.region) ? a.region : null)) }; }
  catch (e) {
    //  멈춘 페이지가 새 화면을 못 그려 찍기가 시간을 넘겼으면, «창이 안 그려진다» 보다 대화상자가 진짜 이유다.
    if (t.dialogs.length) throw new DialogBlockedError(t.dialogs[0], t.dialogs.length - 1);
    throw e;
  }
}

/**
 * 보이는 영역을 찍어 긴 변 SHOT_MAX 이하 JPEG 로. 좌표 배율을 기억해 다음 클릭 좌표를 페이지 좌표로 되돌린다.
 *  region([x0,y0,x1,y1], 직전 스크린샷 좌표)이면 그 부분만 **화면 화소 그대로** 찍는다(확대해 보기) — 좌표 배율은 바꾸지 않는다.
 */
async function shot(t: BTab, region?: unknown[] | null): Promise<{ image: { mime: string; data: string }; width: number; height: number; scale: number; region?: number[] }> {
  await ensureCapturable(t);
  const s0 = shotScale.get(t.key) || 1;
  let rect: { x: number; y: number; width: number; height: number } | null = null;
  if (region) {
    const [x0, y0, x1, y1] = region.map((n) => Number(n));
    if (![x0, y0, x1, y1].every(Number.isFinite)) throw new Error('region 은 [x0, y0, x1, y1] 숫자 넷입니다');
    rect = {
      x: Math.max(0, Math.round(Math.min(x0, x1) / s0)), y: Math.max(0, Math.round(Math.min(y0, y1) / s0)),
      width: Math.max(1, Math.round(Math.abs(x1 - x0) / s0)), height: Math.max(1, Math.round(Math.abs(y1 - y0) / s0)),
    };
  }
  // 숨은 창(트레이·최소화)에선 첫 캡처가 **마지막으로 그린 프레임(옛 화면)** 을 준다 — 한 번 버리고 다시 찍는다
  //  (실측 2026-10-25: 숨긴 창에서 끌기 뒤 첫 캡처는 옛 자리, 둘째는 새 자리에 상자). 창이 다른 데스크톱 공간에 있으면
  //  찍기가 영영 안 끝나므로 시간 예산(첫 3초 · 본 5초) 안에서만 — 넘으면 다시 기다리지 않고 안내로 실패한다(browser-host-kit).
  const img: any = await captureFrame(() => (rect ? t.view.capturePage(rect) : t.view.capturePage()), {
    hidden: document.hidden, firstMs: 3_000, mainMs: 5_000, ping: () => ping(t), nap: (ms) => nap(t, ms),
  });
  const size = img.getSize();
  if (!size.width || !size.height) throw new Error('찍힌 화면이 비었습니다 — region 이 화면 밖이면 고치세요');
  const dpr = window.devicePixelRatio || 1;
  //  전체: CSS 화소 기준(좌표 = 페이지 px × s) · 확대: 화면 화소 기준(레티나면 두 배 선명)
  const baseW = rect ? size.width : Math.max(1, Math.round(size.width / dpr));
  const baseH = rect ? size.height : Math.max(1, Math.round(size.height / dpr));
  const s = Math.min(1, SHOT_MAX / Math.max(baseW, baseH));
  const w = Math.max(1, Math.round(baseW * s));
  const h = Math.max(1, Math.round(baseH * s));
  const pic = await new Promise<HTMLImageElement>((resolve, reject) => {
    const im = new Image();
    im.onload = () => resolve(im);
    im.onerror = () => reject(new Error('스크린샷을 읽지 못했습니다'));
    im.src = img.toDataURL();
  });
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  if (!g) throw new Error('스크린샷을 줄이지 못했습니다');
  // 바탕을 흰색으로 먼저 — webview 캡처는 페이지가 칠하지 않은 자리가 **투명**으로 온다(배경색 없는 페이지).
  //  브라우저는 그 자리를 흰 바탕으로 보여 주는데, 그대로 JPEG 로 바꾸면 검정이 되어 글자가 안 보인다(실측 2026-10-25).
  g.fillStyle = '#fff';
  g.fillRect(0, 0, w, h);
  g.drawImage(pic, 0, 0, w, h);
  const url = c.toDataURL('image/jpeg', 0.72);
  const image = { mime: 'image/jpeg', data: url.slice(url.indexOf(',') + 1) };
  if (rect) return { image, width: w, height: h, scale: Math.round(s0 * 1000) / 1000, region: (region as unknown[]).map((n) => Number(n)) };
  shotScale.set(t.key, s);
  return { image, width: w, height: h, scale: Math.round(s * 1000) / 1000 };
}

const MOD: Record<string, string> = { cmd: 'meta', command: 'meta', meta: 'meta', super: 'meta', win: 'meta', ctrl: 'control', control: 'control', shift: 'shift', alt: 'alt', option: 'alt', opt: 'alt' };
const KEY: Record<string, string> = {
  enter: 'Enter', return: 'Enter', tab: 'Tab', escape: 'Escape', esc: 'Escape', backspace: 'Backspace', delete: 'Delete', del: 'Delete',
  arrowup: 'Up', up: 'Up', arrowdown: 'Down', down: 'Down', arrowleft: 'Left', left: 'Left', arrowright: 'Right', right: 'Right',
  home: 'Home', end: 'End', pageup: 'PageUp', pagedown: 'PageDown', space: 'Space', ' ': 'Space', insert: 'Insert',
};

async function opAct(S: string, a: Record<string, any>): Promise<unknown> {
  return withTab(S, a, false, async (t) => {
    const v = t.view;
    const act = String(a.action);
    //  페이지 대화상자(#5883) — 입력을 하나라도 보낸 뒤에 뜨면 그 동작이 띄운 것이다: 기다리지 않고 결과로 돌려준다(AI 는 browser_dialog 로 답한다).
    //   입력을 보내기 전에 떠 있었으면 오류다(아무것도 안 눌렀다). 떠 있는 동안 보낸 입력은 페이지에 쌓였다가 닫히는 순간 한꺼번에 들어가므로
    //   그 뒤의 입력은 하나도 보내지 않는다(input 앞에서 막는다). 기다리기(wait)는 입력이 없어도 «기다리는 동안 떴다» 를 결과로 준다.
    let sent = act === 'wait';
    const input = <R>(fn: () => R): R => { blockIfDialog(t); const r = fn(); sent = true; return r; };
    // ⚠ sendInputEvent 는 메인 프로세스를 거치는 비동기 호출이다 — 결과를 안 기다리면 뒤이은 캡처(다른 통로)가 입력보다 먼저
    //  처리돼 «누르기 전/끌기 도중» 화면을 찍는다(실측 2026-10-25: 끌기 직후 스크린샷이 12단계 중 9단계 화면). 하나씩 기다린다.
    const send = (ev: Record<string, unknown>): Promise<void> => input(() => Promise.resolve(v.sendInputEvent(ev)).catch(() => { /* 탭이 바뀌는 중 */ }));
    const s = shotScale.get(t.key) || 1;
    const out: Record<string, unknown> = { action: act };
    // 단계별 소요(ms) — 느릴 때 어디서 느린지 결과만 보고 안다(입력 · 박자 · 안정 · 적재 대기).
    const T0 = performance.now();
    const startedAt = Date.now();
    const timing: Record<string, number> = {};
    const lap = (k: string): void => { timing[k] = Math.round(performance.now() - T0); };
    /** 대상 좌표(페이지 px). ref 면 화면 안으로 굴려 가운데를, 좌표면 스크린샷 배율을 되돌려. */
    const point = async (ref: unknown, x: unknown, y: unknown): Promise<{ x: number; y: number }> => {
      if (ref) {
        const p = await exec(t, callSource(pageRefPoint, String(ref)));
        if (p?.error) throw new Error(p.error);
        if (p?.covered) out.warning = `그 자리를 다른 요소(${p.covered})가 덮고 있었습니다 — 누른 결과를 확인하세요.`;
        out.target = { tag: p.tag, name: p.name };
        await nap(t, 60);   // 굴린 뒤 한 박자 — 그림이 따라오기 전에 누르면 옛 자리를 누른다
        return { x: p.x, y: p.y };
      }
      return { x: Math.round(Number(x) / s), y: Math.round(Number(y) / s) };
    };
    /**
     * 마우스 누르기는 지킴 안에서 — 누른 게스트가 앱 창의 키보드 초점을 가져가므로, 사람이 다른 데서 치던 글이 이 페이지로 새지 않게
     *  초점을 사람 자리로 돌려준다(#5577 browser-focus-guard). 사람이 막 치는 중이면 잠깐 쉴 때까지 미룬다(결과에 typing_wait_ms).
     */
    const pressing = async (fn: () => Promise<void>): Promise<void> => {
      //  누르기 앞뒤로 시각을 적는다 — 이 누르기가 일으킨 창 초점을 «사람이 만짐» 으로 세지 않게(#5999 · AI_FOCUS_ECHO_MS).
      const marked = async (): Promise<void> => { aiPressAt = Date.now(); try { await fn(); } finally { aiPressAt = Date.now(); } };
      const r = await focusGuard.press(v as HTMLElement, marked, (ms) => nap(t, ms));
      if (r.waitedMs >= 50) out.typing_wait_ms = Math.round(Number(out.typing_wait_ms || 0) + r.waitedMs);
    };
    const click = async (p: { x: number; y: number }, button: 'left' | 'right', count: number): Promise<void> => {
      await send({ type: 'mouseMove', x: p.x, y: p.y });
      await pressing(async () => {
        for (let i = 1; i <= count; i++) {
          await send({ type: 'mouseDown', x: p.x, y: p.y, button, clickCount: i });
          await send({ type: 'mouseUp', x: p.x, y: p.y, button, clickCount: i });
        }
      });
    };
    let settle = 300;
    let dlgMid: DialogBlockedError | null = null;   // 동작 도중 뜬 대화상자(그 뒤 입력은 안 보냈다)
    try {
      //  누르는 동작은 자리를 잡기 **전에** 사람이 쉴 때까지 기다린다 — 기다리는 동안 페이지가 굴러가면 먼저 잡은 좌표가 낡는다(#5577).
      if (act === 'click' || act === 'double_click' || act === 'drag' || (act === 'type' && a.ref)) {
        const waited = await focusGuard.settle(v as HTMLElement, (ms) => nap(t, ms));
        if (waited >= 50) out.typing_wait_ms = Math.round(waited);
      }
      if (act === 'click' || act === 'double_click') {
        const p = await point(a.ref, a.x, a.y);
        await click(p, 'left', act === 'double_click' ? 2 : 1);
        out.x = Math.round(p.x * s); out.y = Math.round(p.y * s);
      } else if (act === 'right_click') {
        // ⚠ 진짜 오른쪽 버튼을 보내지 않는다 — 데스크톱 앱이 그걸 받아 **네이티브 우클릭 메뉴**를 사람의 화면(마우스 자리)에 띄우고,
        //  맥은 그 메뉴가 닫힐 때까지 앱의 메인 프로세스가 멈춘다(desktop/main context-menu). 마우스만 옮기고 페이지에는
        //  contextmenu 이벤트를 그 자리 요소에 직접 일으킨다 — 사이트가 만든 우클릭 메뉴는 이걸로 뜬다.
        const p = await point(a.ref, a.x, a.y);
        await send({ type: 'mouseMove', x: p.x, y: p.y });
        out.menu = await exec(t, `(() => { const el = document.elementFromPoint(${p.x}, ${p.y}); if (!el) return 'none';
          const o = { bubbles: true, cancelable: true, composed: true, clientX: ${p.x}, clientY: ${p.y}, button: 2, buttons: 2, view: window };
          el.dispatchEvent(new PointerEvent('pointerdown', o)); el.dispatchEvent(new MouseEvent('mousedown', o));
          el.dispatchEvent(new PointerEvent('pointerup', { ...o, buttons: 0 })); el.dispatchEvent(new MouseEvent('mouseup', { ...o, buttons: 0 }));
          const shown = !el.dispatchEvent(new MouseEvent('contextmenu', o));
          return shown ? 'page-menu' : 'no-page-menu'; })()`);
        out.x = Math.round(p.x * s); out.y = Math.round(p.y * s);
        if (out.menu === 'no-page-menu') out.note = '이 페이지는 자체 우클릭 메뉴가 없습니다(브라우저 기본 메뉴는 열지 않습니다).';
      } else if (act === 'hover') {
        const p = await point(a.ref, a.x, a.y);
        await send({ type: 'mouseMove', x: p.x, y: p.y });
      } else if (act === 'drag') {
        const p = await point(a.ref, a.x, a.y);
        const q = { x: Math.round(Number(a.to_x) / s), y: Math.round(Number(a.to_y) / s) };
        await send({ type: 'mouseMove', x: p.x, y: p.y });
        await pressing(async () => {
          await send({ type: 'mouseDown', x: p.x, y: p.y, button: 'left', clickCount: 1 });
          const steps = 12;
          for (let i = 1; i <= steps; i++) {
            await send({ type: 'mouseMove', x: Math.round(p.x + ((q.x - p.x) * i) / steps), y: Math.round(p.y + ((q.y - p.y) * i) / steps), modifiers: ['leftButtonDown'] });
            await nap(t, 16);
          }
          await send({ type: 'mouseUp', x: q.x, y: q.y, button: 'left', clickCount: 1 });
        });
      } else if (act === 'type') {
        if (a.ref) {
          const p = await point(a.ref, 0, 0);
          await click(p, 'left', 1);
          await nap(t, 80);
          await exec(t, callSource(pageCaretEnd, String(a.ref)));
        }
        await input(() => v.insertText(String(a.text ?? '')));
        settle = 150;
      } else if (act === 'key') {
        //  한도 — 키 글은 툴 입력에서도 100자로 막지만 화면이 한 번 더 자른다(긴 글 하나가 그 세션의 명령 줄을 몇 분 붙잡지 않게).
        const skipped: string[] = [];
        const notes: string[] = [];
        for (const combo of String(a.keys || '').slice(0, 200).trim().split(/\s+/).filter(Boolean).slice(0, 50)) {
          const parts = combo.split('+').filter((x, i, arr) => x !== '' || i === arr.length - 1);
          const raw = parts.pop() || '';
          const mods = [...new Set(parts.map((m) => MOD[m.toLowerCase()]).filter(Boolean))];
          const k = raw.toLowerCase();
          const cmdLike = mods.includes('meta') || mods.includes('control');
          //  편집 단축키(⌘A·⌘Z·⌘⇧Z — Ctrl 도 같다)는 키로 보내지 않고 **페이지 안에서** 편집 명령으로 한다(#6522 · browser-host-kit editKeyCommand).
          //   ⚠ webview.selectAll()·undo()·redo() 를 쓰지 않는다 — Chromium 이 그 명령을 앱 창에서 지금 초점을 쥔 화면으로 보내는데, AI 가 누른 뒤엔
          //    초점 지킴이(#5577)가 초점을 셸로 돌려준다. 그래서 «전체 선택»이 라이블리 앱 화면 전체(또는 사람이 치던 입력칸)를 골랐고, 페이지 칸은
          //    안 골라져 이어 친 글이 덧붙었다(상민 2026-12-17 — 가져오기 깃랩 만료일 «2027-01-162027-12-16»).
          //   ⌘C·⌘V·⌘X 는 **사람의 운영체제 클립보드**를 건드린다 — 붙여넣기는 사람이 복사해 둔 것(비밀번호 · 계좌번호)을 페이지에 넣고
          //    (페이지 지시에 속은 AI 가 그걸 보내거나 다시 읽을 수 있다), 복사·잘라내기는 사람의 클립보드를 덮어쓴다(#4993 격리 리뷰).
          //    AI 는 쓰지 않는다 — 글은 action=type, 고른 글 읽기는 browser_eval(window.getSelection()).
          const edit = editKeyCommand(mods, k);
          if (edit === 'clipboard') { skipped.push(combo); continue; }
          if (edit) {
            const r = await input(() => exec(t, callSource(pageEditCommand, edit), 5_000));
            const note = editResultNote(edit, r);
            if (note) notes.push(note);
            continue;
          }
          const code = KEY[k] || (raw.length === 1 ? raw.toUpperCase() : raw);
          const stroke = async (): Promise<void> => {
            await send({ type: 'keyDown', keyCode: code, modifiers: mods });
            if (!cmdLike) {
              const ch = code === 'Enter' ? '\r' : code === 'Space' ? ' ' : raw.length === 1 ? raw : '';
              if (ch) await send({ type: 'char', keyCode: ch, modifiers: mods });
            }
            await send({ type: 'keyUp', keyCode: code, modifiers: mods });
          };
          //  (#6540) Tab 이 페이지의 마지막 칸을 넘으면 Chromium 이 초점을 셸(라이블리 앱 화면)의 다음 칸으로 옮긴다 — 붙들기 안에서 보내
          //   셸 초점을 제자리에 둔다(browser-focus-guard holdFocus). 다른 키는 셸 초점을 옮기지 않는다(실측).
          if (code === 'Tab') await focusGuard.holdFocus(v as HTMLElement, stroke);
          else await stroke();
          await nap(t, 40);
        }
        if (skipped.length) notes.unshift(`클립보드 단축키(${skipped.join(' ')})는 누르지 않았습니다 — 사람의 클립보드를 건드립니다. 글은 action=type, 고른 글은 browser_eval 로 읽으세요.`);
        if (notes.length) out.note = [...new Set(notes)].join(' ');
      } else if (act === 'scroll') {
        const p = a.ref ? await point(a.ref, 0, 0)
          : (a.x !== undefined && a.y !== undefined ? { x: Math.round(Number(a.x) / s), y: Math.round(Number(a.y) / s) } : { x: Math.round(t.layoutW / 2), y: Math.round(t.layoutH / 2) });
        //  보이는 창은 진짜 휠(300px 씩), 숨은 창은 페이지에서 바로 굴린다 — 숨은 창의 휠은 뒤늦게 처리돼 잰 값이 틀린다(scrollPlan 머리말).
        //  거리 상한 20,000px 도 거기서 건다(JSON 의 1e999 는 Infinity — #4993 격리 리뷰).
        const plan = scrollPlan(document.hidden, Number(a.amount), String(a.direction || 'down'), dockScale(t));
        if ('page' in plan) {
          await exec(t, callSource(pageScrollBy, p.x, p.y, plan.page.dx, plan.page.dy), 3_000);
          try { out.scroll = await exec(t, callSource(pageScrollState, p.x, p.y), 3_000); } catch { /* 이동 중 */ }
          out.note = '창이 화면에 그려지지 않는 동안이라 휠 대신 페이지에서 바로 굴렸습니다(휠을 가로채는 페이지 — 지도·캐러셀 — 는 휠과 다르게 움직일 수 있습니다).';
        } else {
          let before = '';
          try { before = JSON.stringify(await exec(t, callSource(pageScrollState, p.x, p.y), 3_000)); } catch { /* noop */ }
          for (const w of plan.wheel) {
            await send({ type: 'mouseWheel', x: p.x, y: p.y, deltaX: w.deltaX, deltaY: w.deltaY, canScroll: true });
            await nap(t, 16);
          }
          //  «멈췄다» = 두 번 연달아 같고, 시작 위치에서 이미 움직였거나(굴렀다) 0.45초가 지났다(끝에 닿아 못 구른다).
          //   시작 전 두 번이 같다고 멈춘 것으로 보면 덜 간 값을 보고한다(실측: 위로 500 이 그대로 1500).
          let last = '';
          const t0 = Date.now();
          while (Date.now() - t0 < 2_000) {
            await nap(t, 100);
            let cur = '';
            try { cur = JSON.stringify(await exec(t, callSource(pageScrollState, p.x, p.y), 3_000)); } catch { break; }
            if (cur === last && (cur !== before || Date.now() - t0 > 450)) break;
            last = cur;
          }
          try { out.scroll = last ? JSON.parse(last) : undefined; } catch { /* noop */ }
        }
        settle = 0;
      } else if (act === 'wait') {
        const ms = Math.max(0, Math.min(30_000, Number(a.ms) || (a.text ? 10_000 : 1_000)));
        if (a.text) {
          const end = Date.now() + ms;
          let seen = false;
          while (Date.now() < end) {
            try { if (await exec(t, callSource(pageHasText, String(a.text)), 5_000)) { seen = true; break; } }
            catch (e) { if (e instanceof DialogBlockedError) throw e; /* 이동 중 — 다시 */ }
            await nap(t, 300);
          }
          out.found = seen;
          if (!seen) out.warning = `${Math.round(ms / 1000)}초 안에 «${String(a.text).slice(0, 40)}» 가 나타나지 않았습니다.`;
        } else await nap(t, ms);
        settle = 0;
      } else {
        throw new Error('모르는 action 입니다: ' + act);
      }
      // 게스트에서 그리기 두 박자 — 박자에 맞춰 처리되는 입력(mousemove 등)이 다 처리되고 한 번 그려진 뒤에 결과를 낸다.
      //  박자가 멈춘 문서(가려진 탭)면 시간으로 끝낸다.
      lap('input');
      if (act !== 'wait') {
        try {
          //  숨은 창엔 박자가 없다 — 박자를 기다리면 시간 한도까지 간다. 빈 왕복 한 번이면 앞서 보낸 입력 작업이 처리된 뒤다.
          if (document.hidden) await exec(t, '0', 2_000);
          else await exec(t, 'new Promise(r=>{requestAnimationFrame(()=>requestAnimationFrame(()=>r(1)));setTimeout(()=>r(0),700)})', 2_000);
        } catch (e) { if (e instanceof DialogBlockedError) throw e; /* 이동 중 */ }
      }
    } catch (e) {
      //  입력을 보내기 전이면(이미 떠 있었다 · 자리를 잡다가 떴다) 아무것도 안 했다 — 오류로. 보낸 뒤면 그 동작이 띄운 것 — 결과로.
      if (!(e instanceof DialogBlockedError) || !sent) throw e;
      dlgMid = e;
    }
    lap('frames');
    if (dlgMid || t.dialogs.length) {
      //  대화상자에 멈춘 페이지는 더 그리지도 옮겨 가지도 않는다 — 기다릴 것이 없다. 찍기도 하지 않는다(대화상자는 사진에 없다 — 내용은 dialog 칸).
      const d = t.dialogs[0] || dlgMid!.dialog;
      out.note = dialogOpenedNote(act === 'wait' ? '기다리는 동안' : '이 동작 뒤', d) + (dlgMid && act !== 'wait' ? ' 대화상자가 뜬 뒤의 입력은 보내지 않았습니다.' : '');
      if (a.screenshot) out.screenshot_error = '페이지가 대화상자에 멈춰 있어 찍지 않았습니다 — 대화상자에 답한 뒤 다시 찍으세요.';
      return { ...summary(t), ...out, timing };
    }
    if (settle) await nap(t, settle);
    //  (#6584) 누른 것이 팝업 로그인을 열었으면 알린다 — 그 창은 AI 가 볼 수 없다(사람이 마친다).
    if ((act === 'click' || act === 'double_click' || act === 'key') && !t.dialogs.length) {
      try {
        const pop = await exec(t, callSource(pagePopupSince, startedAt), 1_500);
        if (pop) out.popup = pop === 'opened' ? '로그인 같은 창이 따로 열렸습니다. AI 는 그 창을 볼 수 없습니다. browser_handoff 로 사람에게 그 창에서 마쳐 달라고 부탁하세요.'
          : '이 단추는 창을 따로 여는데 지금은 열리지 않았습니다(라이블리 창이 앞에 있을 때만 엽니다). 다시 누르지 말고 browser_handoff 로 사람에게 이 단추를 눌러 달라고 부탁하세요.';
      } catch { /* 이동 중이거나 대화상자가 떴다 — 표시만 못 싣는다 */ }
    }
    lap('settle');
    // 누른 결과로 페이지가 바뀌는 중이면 끝날 때까지 조금 기다린다(최대 8초) — 바로 스크린샷을 찍으면 반쯤 그린 화면이다.
    if (t.loading) {
      const end = Date.now() + 8_000;
      //  새 페이지가 열리며 대화상자를 띄우면 그 열기는 멈춘다 — 더 기다리지 않고 아래에서 대화상자로 돌려준다.
      while (t.loading && !t.dialogs.length && Date.now() < end) await nap(t, 150);
      lap('load');
    }
    //  기다리는 사이에 뜬 대화상자(누른 뒤 조금 있다 뜨는 확인 창 등) — 결과에 실리고, 찍지 않는다.
    if (t.dialogs.length) {
      out.note = dialogOpenedNote('이 동작 뒤', t.dialogs[0]);
      if (a.screenshot) out.screenshot_error = '페이지가 대화상자에 멈춰 있어 찍지 않았습니다 — 대화상자에 답한 뒤 다시 찍으세요.';
      return { ...summary(t), ...out, timing };
    }
    //  찍기가 안 돼도 동작은 이미 했다 — 동작을 실패로 돌려주면 AI 가 같은 클릭·입력을 다시 한다. 결과에 이유만 싣는다.
    let pic: Record<string, unknown> = {};
    if (a.screenshot) {
      try { pic = await shot(t); } catch (e) { out.screenshot_error = String((e as Error)?.message || e); }
      lap('shot');
    }
    return { ...summary(t), ...out, timing, ...pic };
  });
}

/** 올리기 상한(전부 합쳐) — 파일 바이트가 base64 로 페이지 원문에 실린다. 이보다 크면 사이트의 다른 길(드라이브 링크 등)을 쓴다. */
const UPLOAD_MAX = 15 * 1024 * 1024;

/**
 * 파일 올리기 — file_url 이 준 받기 주소(같은 게이트웨이의 /api/files/s/…)만 받는다. 이 화면이 사람 PC 에서 아무 주소나 받아
 *  남의 페이지에 넣는 통로가 되지 않게(사람 PC 의 localhost·사내망 주소를 AI 가 시켜 가져오는 길을 막는다).
 */
async function opUpload(t: BTab, a: Record<string, any>): Promise<unknown> {
  const urls: string[] = Array.isArray(a.urls) ? a.urls.map((u: unknown) => String(u)) : [];
  const names: string[] = Array.isArray(a.names) ? a.names.map((n: unknown) => String(n)) : [];
  if (!urls.length) throw new Error('urls 가 필요합니다 — file_url(method GET)이 준 받기 주소');
  const files: UploadFile[] = [];
  let total = 0;
  for (let i = 0; i < urls.length; i++) {
    let u: URL;
    try { u = new URL(urls[i], location.href); } catch { throw new Error('주소가 올바르지 않습니다: ' + urls[i]); }
    if (!/^(\/preview\/[^/]+)?\/api\/files\/s\/[^/]+$/.test(u.pathname)) {
      throw new Error('file_url 이 준 받기 주소(/api/files/s/…)만 올릴 수 있습니다: ' + urls[i]);
    }
    // 주소의 호스트는 믿지 않는다 — 같은 길(경로·쿼리)을 **이 화면이 붙은 게이트웨이**에서 받는다. 공개 주소와 앱이 연 주소가
    //  다를 수 있고(dev.lvly.io → 테넌트 주소 308 실측), 다른 호스트를 받아 주면 사람 PC 에서 아무 곳이나 긁어 오는 통로가 된다.
    const src = new URL(u.pathname + u.search, location.origin);
    const res = await within(fetch(src.href), 30_000, '파일을 받는 데 30초가 넘었습니다');
    if (!res.ok) throw new Error(`파일을 받지 못했습니다(${res.status}) — 주소가 만료됐으면 file_url 로 다시 받으세요.`);
    const blob = await res.blob();
    total += blob.size;
    if (total > UPLOAD_MAX) throw new Error(`파일이 너무 큽니다(합 ${Math.round(total / 1024 / 1024)}MB > ${UPLOAD_MAX / 1024 / 1024}MB).`);
    const cd = res.headers.get('content-disposition') || '';
    const m = /filename\*=UTF-8''([^;]+)|filename="?([^";]+)"?/i.exec(cd);
    const fromHeader = m ? decodeURIComponent(m[1] || m[2] || '') : '';
    const name = (names[i] || fromHeader || 'file').replace(/[\\/]/g, '_').slice(0, 200);
    const b64 = await new Promise<string>((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => { const s = String(fr.result || ''); resolve(s.slice(s.indexOf(',') + 1)); };
      fr.onerror = () => reject(new Error('파일을 읽지 못했습니다'));
      fr.readAsDataURL(blob);
    });
    files.push({ name, type: blob.type || 'application/octet-stream', b64 });
  }
  //  과녁 — ref(입력칸·단추·라벨·자리) 또는 끌어 놓을 자리의 좌표(스크린샷 좌표 → 페이지 px)
  const s = shotScale.get(t.key) || 1;
  const target = a.ref ? { ref: String(a.ref) } : { x: Math.round(Number(a.x) / s), y: Math.round(Number(a.y) / s) };
  let r: any;
  try { r = await exec(t, callSource(pageUpload, target, files), 60_000); }
  catch (e) {
    //  넣자(change · drop) 페이지가 대화상자를 띄웠다 — 파일은 들어갔고 페이지는 그 창에서 멈춰 있다(«파일이 너무 큽니다» 같은 검사 창이 흔하다).
    if (e instanceof DialogBlockedError) return { ...summary(t), ...(a.ref ? { ref: a.ref } : { x: a.x, y: a.y }), note: dialogOpenedNote('파일을 넣자', e.dialog) };
    throw e;
  }
  if (!r?.ok) throw new Error(r?.error || '파일을 넣지 못했습니다');
  return { ...summary(t), ...(a.ref ? { ref: a.ref } : { x: a.x, y: a.y }), via: r.via, ...(r.target ? { target: r.target } : {}), files: r.files };
}

async function opEval(t: BTab, code: string): Promise<unknown> {
  type Try = { value?: any; kind?: 'compile' | 'timeout' | 'nav' | 'dialog' | 'other'; msg?: string; mark: number };
  /**
   * 한 번 실행 — 결과 · 문법 오류(곧바로 오는 «Script failed to execute») · 시간 초과 · **페이지 이동**(코드가 다른 페이지로 보냄)을 가른다.
   *  ⚠ 이동하면 그 문서의 실행은 끝나지 않는다(답이 영영 안 온다) — 이동 시작을 함께 기다려 곧바로 돌려준다(실측: 30초를 기다렸다).
   */
  const once = async (expr: boolean): Promise<Try> => {
    const mark = t.console.length;
    const url0 = t.url;
    const t0 = performance.now();
    let offNav = (): void => { /* noop */ };
    const nav = new Promise<'nav'>((res) => {
      const f = (): void => res('nav');
      t.view.addEventListener('did-start-loading', f);
      offNav = () => t.view.removeEventListener('did-start-loading', f);
    });
    const run = exec(t, evalSource(code, expr), 30_000);
    run.catch(() => { /* 이동으로 버린 실행의 늦은 실패 — 아래 race 가 이미 끝났다 */ });
    try {
      const out = await Promise.race([run, nav]);
      return out === 'nav' ? { kind: 'nav', mark } : { value: out, mark };
    } catch (e) {
      //  코드가 대화상자를 띄웠다(alert(…) · 확인 창을 띄우는 단추를 눌렀다) — 코드는 그 창에서 멈춰 있고 답하면 마저 돈다. 다시 돌리지 않는다.
      if (e instanceof DialogBlockedError) return { kind: 'dialog', mark };
      const msg = String((e as Error)?.message || e);
      if (/Script failed to execute/i.test(msg) && performance.now() - t0 < 2_000 && t.url === url0) return { kind: 'compile', msg, mark };
      return { kind: /답하지 않았습니다/.test(msg) ? 'timeout' : 'other', msg, mark };
    } finally { offNav(); }
  };
  //  식으로 감싼 원문이 문법 오류면(문장 여러 개·return 등) 본문으로 **한 번만** 다시 — 문법 오류는 실행 전에 거절되므로 두 번 돌 일이 없다.
  //   그 밖의 실패(시간 초과 · 이동)에 다시 돌리면 같은 코드가 **두 번** 돈다(클릭 두 번 · 새 문서에서 또 실행) — 다시 돌리지 않는다(#4993 격리 리뷰).
  let r = await once(true);
  if (r.kind === 'compile') r = await once(false);
  if (r.kind === 'nav') return { ...summary(t), navigated: true, note: '코드가 페이지를 이동시켜 결과를 받지 못했습니다(코드는 실행됐습니다) — 지금 페이지를 확인하세요.' };
  if (r.kind === 'dialog' && t.dialogs.length) {
    return { ...summary(t), note: dialogOpenedNote('코드가 도는 중', t.dialogs[0]) + ' 코드는 그 창에서 멈춰 있어 결과를 받지 못했습니다(답하면 나머지가 이어서 돕니다 — 같은 코드를 다시 보내지 마세요).' };
  }
  if (r.kind === 'timeout') throw new Error('코드가 30초 안에 끝나지 않았습니다 — 페이지에서 아직 돌고 있을 수 있습니다(같은 코드를 다시 보내기 전에 상태를 확인하세요).');
  if (r.kind === 'compile') {
    //  원문의 문법 오류 사유는 Electron 이 주지 않는다 — **이번 시도** 뒤 페이지 콘솔에 남은 줄에서 읽는다(앞 시도의 줄이 섞이지 않게).
    const why = t.console.slice(r.mark).reverse().find((l) => l.level >= 3)?.message || '';
    throw new Error('코드를 실행하지 못했습니다' + (why ? ' — ' + why : ' — 문법을 확인하세요(마지막 값을 돌려받으려면 식 하나로, 문장이 여럿이면 return 으로)'));
  }
  if (r.kind === 'other') throw new Error('코드를 실행하지 못했습니다 — ' + r.msg);
  const v = r.value;
  if (!v || v.ok !== true) throw new Error(String(v?.error || '코드가 오류를 냈습니다'));
  return { ...summary(t), value: v.value };
}

function opConsole(S: string, a: Record<string, any>): Record<string, unknown> {
  const t = pickTab(S, a.tab, false);
  if (t.paused) throw new Error(PAUSED_MSG);
  const min = a.level === 'error' ? 3 : a.level === 'warning' ? 2 : 0;
  //  pattern — 기본은 «이 글이 든 줄»(대소문자 무시). 정규식은 /…/ 로 감쌌을 때만: 정규식은 이 화면(사람이 쓰는 앱의 화면 스레드)에서
  //   돌고, 페이지가 남긴 줄에 되돌이가 폭발하는 식이 걸리면 앱 전체가 멈춘다(#4993 격리 리뷰) — 그래서 명시했을 때만, 줄은 2,000자까지.
  const pat = String(a.pattern || '').slice(0, 200);
  let match: (m: string) => boolean = () => true;
  if (pat) {
    const rx = /^\/(.+)\/([a-z]*)$/i.exec(pat);
    if (rx) {
      let re: RegExp;
      try { re = new RegExp(rx[1], rx[2].replace(/[gy]/g, '')); } catch { throw new Error('pattern 의 정규식(/…/)이 올바르지 않습니다'); }
      match = (m) => re.test(m.slice(0, 2_000));
    } else {
      const needle = pat.toLowerCase();
      match = (m) => m.toLowerCase().includes(needle);
    }
  }
  const name = (l: number) => (l >= 3 ? 'error' : l === 2 ? 'warning' : l === 1 ? 'info' : 'log');
  const lines = t.console.filter((l) => l.level >= min && match(l.message));
  const limit = Math.max(1, Math.min(500, Number(a.limit) || 100));
  const out = lines.slice(-limit).map((l) => ({ level: name(l.level), message: l.message, at: new Date(l.at).toISOString(), ...(l.source ? { source: l.source.slice(0, 200) + (l.line ? ':' + l.line : '') } : {}) }));
  if (a.clear) t.console.length = 0;
  return { tab: tabNoOfKey(t.key), url: t.url, total: lines.length, lines: out };
}

/**
 * 페이지 대화상자에 답한다(#5883 browser_dialog) — 맨 앞 것 하나. 사람이 탭 위 대화상자에서 누르는 것과 같은 길(answerDialog)이다.
 *  답한 뒤엔 잠깐 지켜본다: 이어서 뜬 대화상자(확인 → «발급되었습니다» 알림 같은 사슬) · 페이지가 다시 도는지 · 이동(확인이 페이지를 옮기는
 *  흔한 모양)이 끝나는지. 그래서 결과의 dialog 칸이 «다음에 답할 것» 이다.
 */
async function opDialog(S: string, a: Record<string, any>): Promise<unknown> {
  if (!dialogBridge()) throw new Error(DIALOG_UNSUPPORTED_MSG);
  return withTab(S, a, false, async (t) => {
    const d = t.dialogs[0];
    if (!d) throw new Error(NO_DIALOG_MSG);
    const ans = dialogAnswer(d.kind, a.action, a.text, d.defaultText);
    if ('error' in ans) throw new Error(ans.error);
    const T0 = performance.now();
    const next = dialogOpened(t);
    try {
      try { await answerDialog(t, ans.accept, ans.text); }
      catch (e) { throw new Error(NO_DIALOG_MSG + ' (' + String((e as Error)?.message || e) + ')'); }
      //  풀린 페이지가 다시 도는지(빈 왕복이 돌아온다) · 곧바로 다음 대화상자를 띄우는지 — 먼저 오는 쪽까지(최대 3초).
      const alive = (async (): Promise<void> => {
        const end = performance.now() + 3_000;
        while (performance.now() < end && !t.dialogs.length) {
          const r = await Promise.race([
            Promise.resolve().then(() => t.view.executeJavaScript('0')).then(() => 'ok', () => 'err'),
            sleep(1_000).then(() => 'slow'),
          ]);
          if (r === 'ok') return;
          await sleep(100);
        }
      })();
      await Promise.race([next.promise, alive]);
    } finally { next.off(); }
    //  확인이 페이지를 옮기는 중이면 다 열릴 때까지(최대 8초) — 그 사이 또 뜬 대화상자가 있으면 거기서 멈춘다.
    if (!t.dialogs.length && t.loading) {
      const end = Date.now() + 8_000;
      while (t.loading && !t.dialogs.length && Date.now() < end) await nap(t, 150);
    }
    return {
      ...summary(t),
      answered: { type: d.kind, action: ans.accept ? 'accept' : 'dismiss', message: describeDialog(d).message },
      ...(t.dialogs.length ? { note: '이어서 다음 대화상자가 떴습니다 — dialog 칸을 보고 다시 browser_dialog 로 답하세요.' } : {}),
      timing_ms: Math.round(performance.now() - T0),
    };
  }, false, true);
}

/**
 * 대화상자가 뜬 탭이 사람에게 안 보이고 AI 도 쓰고 있지 않으면 사람에게 알린다 — 종전 시스템 창은 화면 한가운데 떠서 눈에 띄었지만,
 *  이제 그 탭 위에만 뜨므로 다른 세션을 보는 사람은 모를 수 있다(예: 홈택스 «세션 연장» 확인 창). AI 가 쓰는 탭이면 AI 가 답한다.
 */
const noticed = new Set<string>();
/** 탭마다 마지막으로 알린 시각 — 대화상자를 거듭 띄우는 페이지(setInterval 알림)가 사람 화면에 토스트를 쏟지 못하게 30초에 한 번(격리 리뷰). */
const noticedAt = new Map<string, number>();
const NOTICE_EVERY_MS = 30_000;
function noticeDialog(key: string): void {
  const t = getTab(key);
  const d = t?.dialogs[0];
  if (!t || !d || noticed.has(d.id)) return;
  noticed.add(d.id);
  if (noticed.size > 200) noticed.clear();
  if (tabVisible(t) || t.aiBusy > 0 || (t.aiAt > 0 && Date.now() - t.aiAt < AI_WARM_MS)) return;
  if (Date.now() - (noticedAt.get(key) || 0) < NOTICE_EVERY_MS) return;
  if (noticedAt.size > 200) noticedAt.clear();   // 탭 열쇠마다 하나 — 닫힌 탭의 것까지 끝없이 쌓이지 않게
  noticedAt.set(key, Date.now());
  toast(`웹 페이지가 답을 기다리고 있습니다. ${dialogHeadText(d)}`, { kind: 'ask', action: { label: '웹 페이지 보기', run: () => openWeb(sessionOfKey(key), t) } });
  requestReveal(t);
}

/** 떠 있는 넘기기의 답 — 탭 열쇠마다. 나눠 기다리는 다음 부름이 같은 답을 기다린다. [못 해요] 는 까닭(reason · note)을 싣는다(#6509). */
type HandoffEnd = { done: boolean; declined?: boolean; byHuman?: boolean; reason?: HandoffReason; note?: string };
const handoffWaits = new Map<string, Promise<HandoffEnd>>();
/** (#5999) 지금 그 탭의 답을 기다리는 도구 호출 수 · 아직 아무 AI 도 안 가져간 사람의 답. */
const handoffWaiters = new Map<string, number>();
const handoffAnswers = new Map<string, HandoffAnswer>();
async function opHandoff(S: string, a: Record<string, any>): Promise<unknown> {
  //  세션 밖 호출의 탭('mcp')은 어느 칸에도 안 붙는다 — 사람은 그 탭을 볼 수도 [완료]를 누를 수도 없다(툴도 같은 판정으로 막는다).
  if (S === SESSIONLESS) throw new Error('browser_handoff 는 세션 안에서만 부를 수 있습니다 — 사람이 [완료]를 누를 자리가 그 세션 화면입니다.');
  const t = pickTab(S, a.tab, true);
  markAi(t);
  reveal(t);
  revealedAt.set(t.key, Date.now());
  const msg = String(a.message || '').slice(0, 500);
  const wait = Math.max(0, Math.min(880, Number(a.wait_seconds) || 0));   // 게이트웨이 한도(15분)가 기다림+20초를 품게
  //  (#5999) 같은 부탁을 다시 불렀는데 단추가 없다 — 나눠 기다리던 틈에 사람이 이미 답했다. 그 답을 준다(새 단추를 띄우지 않는다).
  if (!t.handoff) {
    const again = handoffReplay(handoffAnswers.get(t.key), msg, Date.now());
    if (again) { handoffAnswers.delete(t.key); return { ...summary(t), done: again.done, ...handoffDeclineFields(again) }; }
  }
  //  나눠 기다리기(keep) — 도구를 짧게 끊는 하네스(Codex)는 같은 부탁을 여러 번 불러 이어서 기다린다.
  //  단추가 아직 떠 있으면 새로 띄우지 않고(알림도 다시 안 울린다) 그 부탁의 답을 그대로 기다린다.
  const was = t.handoff ? handoffWaits.get(t.key) : undefined;
  let p: Promise<HandoffEnd>;
  if (was) p = was;
  else {
    const told = notifyHuman(S, 'AI가 브라우저에서 도움을 요청했습니다', msg, t);
    focusGuard.handoff(t.view);
    p = requestHandoff(t, msg);
    dismissWhenSeen(t, told);
    handoffWaits.set(t.key, p);
    void p.finally(() => { if (handoffWaits.get(t.key) === p) handoffWaits.delete(t.key); });
    //  (#5999) 답이 오면 적어 두고, 그때 기다리는 AI 가 없으면 잠시 뒤에도 아무도 안 가져갔을 때 세션에 말을 넣어 깨운다 —
    //   AI 가 기다리다 떠난 뒤에 사람이 [완료]를 눌러도 연결이 그 자리에서 멈추지 않게(리니어 실측 2026-12-12).
    void p.then((r) => {
      //  사람이 누른 답만 적는다 — 탭이 닫히거나 비워져 끝난 부탁은 사람의 답이 아니다(handoffByHuman).
      if (!handoffByHuman(r)) return;
      //  (#6509) [못 해요] 는 사람이 고른 까닭을 함께 적는다 — 다시 부른 AI · 깨우는 말이 그 까닭을 싣는다.
      const ans: HandoffAnswer = { message: msg, at: Date.now(), r: { done: r.done, ...(r.declined ? { declined: true } : {}), ...(r.reason ? { reason: r.reason } : {}), ...(r.note ? { note: r.note } : {}) } };
      handoffAnswers.set(t.key, ans);
      if ((handoffWaiters.get(t.key) ?? 0) > 0) return;
      window.setTimeout(() => {
        const stillMine = handoffAnswers.get(t.key) === ans;   // 아니면 그 사이 AI 가 다시 불러 가져갔다
        if (stillMine) handoffAnswers.delete(t.key);
        //  새 부탁이 떠 있으면(AI 가 이미 다음 걸음 — 2단계 인증 등) 옛 답으로 깨우지 않는다.
        if (!handoffShouldWake({ stillMine, newRequestUp: !!t.handoff, waiters: handoffWaiters.get(t.key) ?? 0 })) return;
        void hostPost('/api/ui/terminal/sessions/' + encodeURIComponent(S) + '/prompt', { text: handoffWakeText(ans.r) })
          .catch((e) => {
            //  세션이 멈췄거나 그 컴퓨터가 답하지 않는다 — 조용히 버리지 않는다(눌렀는데 아무 일도 없는 화면을 막는다).
            console.warn('[browser] 넘기기 답을 세션에 넣지 못했습니다:', (e as Error)?.message);
            //  (#5999 · 2026-12-15) 가져오기 화면이 그 연결을 기억하면 화면이 받아 도우미를 다시 부른다(사람이 단추를 한 번 더 누르지 않게).
            //   받을 곳이 없으면(가져오기 밖의 일반 세션 화면 · 사람이 그만둔 연결) 종전대로 알린다.
            if (takeUnheardHandoff(S, { done: ans.r.done, ...(ans.r.reason ? { reason: ans.r.reason } : {}) })) return;
            toast(HANDOFF_WAKE_FAIL);
          });
      }, HANDOFF_WAKE_MS);
    });
  }
  if (!wait) return { ...summary(t), done: false, waiting: true, note: '사람에게 알렸습니다 — 그 탭에 부탁 글과 [완료] 단추가 떠 있습니다.' };
  let timer = 0;
  handoffWaiters.set(t.key, (handoffWaiters.get(t.key) ?? 0) + 1);
  let r: HandoffEnd | { timeout: true } | { closed: true } | { signedIn: true };
  const watch = watchHandoffPage(t);
  try {
    r = await Promise.race([p, watch.promise, new Promise<{ timeout: true }>((res) => { timer = window.setTimeout(() => res({ timeout: true }), wait * 1000); })]);
  } finally {
    clearTimeout(timer);
    watch.off();
    handoffWaiters.set(t.key, Math.max(0, (handoffWaiters.get(t.key) ?? 1) - 1));
  }
  //  (#6584) 페이지가 스스로 창을 닫았다 — 50초를 채우지 않고 곧바로 알린다. 단추는 그대로 두고 AI 가 새 화면에 맞는 부탁으로 바꾼다.
  if ('closed' in r) {
    return { ...summary(t), done: false, page_closed: true, note: `${CLOSED_BACK_HOME} 로그인돼 있으면 이어서 하고, 로그인 화면이면 지금 화면에 맞는 새 부탁으로 browser_handoff 를 다시 부르세요.` };
  }
  //  (#6584) 로그인 화면을 벗어났다 — 사람이 [완료]를 누르지 않아도 이어 간다. 단추는 걷는다(할 일이 끝났는데 «내 차례» 로 남지 않게).
  if ('signedIn' in r) {
    if (t.handoff) cancelHandoff(t);
    return { ...summary(t), done: true, auto: true, note: '로그인 화면을 벗어나 다음 화면이 열렸습니다(사람이 [완료]를 누르지는 않았습니다). 화면을 읽어 로그인됐는지 확인하고 이어서 하세요.' };
  }
  if (!('timeout' in r)) handoffAnswers.delete(t.key);   // 이 호출이 답을 가져갔다
  if ('timeout' in r && a.keep) return { ...summary(t), done: false, waiting: true, note: '사람이 아직 하는 중입니다 — [완료] 단추는 그대로 떠 있습니다. 같은 탭으로 browser_handoff 를 다시 불러 이어서 기다리세요.' };
  if ('timeout' in r) { cancelHandoff(t); return { ...summary(t), done: false, timeout: true, note: `${wait}초 동안 사람이 [완료]를 누르지 않았습니다.` }; }
  //  (#6509) [못 해요] 면 사람이 고른 까닭(reason · why · note)을 싣는다 — AI 가 그 까닭에 맞는 다른 길을 찾는다.
  return { ...summary(t), done: r.done, ...handoffDeclineFields(r) };
}

/** (#6584) 부탁을 건 탭의 주소 — 나눠 기다리는 동안(AI 가 여러 번 부른다) «처음에 로그인 화면이었나» 를 잃지 않게 부탁마다 적는다. */
const handoffFrom = new WeakMap<object, string>();
/** (#6584) 넘긴 동안 그 탭을 본다 — 페이지가 스스로 닫혔거나(closed) 로그인 화면을 벗어나 머물렀으면(signedIn) 풀린다. */
function watchHandoffPage(t: BTab): { promise: Promise<{ closed: true } | { signedIn: true }>; off: () => void } {
  const ask = t.handoff;
  if (ask && !handoffFrom.has(ask)) handoffFrom.set(ask, t.url);
  const from = (ask && handoffFrom.get(ask)) || '';
  let settle = 0;
  let stop: () => void = () => { /* 아직 안 걸었다 */ };
  const promise = new Promise<{ closed: true } | { signedIn: true }>((res) => {
    const look = (): void => {
      clearTimeout(settle);
      if (!leftLogin(from, t.url, t.home)) return;
      const at = t.url;
      //  사람이 답하면(탭의 부탁이 바뀐다) 그 답이 이긴다. 아직 싣는 중이면 멈출 때의 사건(nav)이 다시 부른다.
      settle = window.setTimeout(() => { if (t.handoff === ask && !t.loading && (t.url === at || leftLogin(from, t.url, t.home))) res({ signedIn: true }); }, SIGNED_IN_SETTLE_MS);
    };
    stop = onTabEvent((ev) => {
      if (ev.type === 'closed' && ev.key === t.key) res({ closed: true });
      else if (ev.type === 'nav' && ev.key === t.key) look();
    });
    look();
  });
  return { promise, off: () => { clearTimeout(settle); stop(); } };
}

/** 사람에게 알린다 — OS 알림(누르면 그 세션으로) + 셸 토스트. t 를 주면 그 탭의 일이 끝날 때까지 두는 알림이다(부르는 쪽이 dismiss 로 닫는다). */
function notifyHuman(S: string, title: string, msg: string, t?: BTab): { dismiss(): void } {
  const h = toast(`${title}. ${msg}`, { kind: 'ask', sticky: !!t, ...(t ? { action: { label: '브라우저 열기', run: () => openWeb(S, t) } } : {}) });
  try {
    if (typeof Notification === 'function') {
      const n = new Notification(title, { body: msg, silent: false });
      n.onclick = () => {
        try { window.focus(); } catch { /* noop */ }
        openWeb(S);
      };
    }
  } catch { /* 알림 권한 없음 — 토스트는 이미 떴다 */ }
  return h;
}

/** 그 세션으로 가서 웹 페이지를 보인다. (#5999) 연결 도우미의 세션이면 가져오기 창으로 간다. */
function openWeb(S: string, t?: BTab): void {
  if (S && S !== SESSIONLESS) location.hash = sessionRoute(S);
  if (t) requestReveal(t);
}
/** 부탁 알림을 언제 닫나 — 그 부탁이 끝났거나(답함 · 시간 지남 · 탭 닫힘) 사람이 그 웹 페이지를 보고 있으면 닫는다(페이지 위에 같은 글과 [완료]가 있다). */
function dismissWhenSeen(t: BTab, told: { dismiss(): void }): void {
  const mine = t.handoff;
  const look = (): void => { if (t.handoff !== mine || tabVisible(t)) told.dismiss(); else window.setTimeout(look, 1000); };
  window.setTimeout(look, 4000);
}

/** 시험·진단 — 이 화면의 호스트 id(없으면 ''). */
export function browserHostId(): string { return hostId; }
