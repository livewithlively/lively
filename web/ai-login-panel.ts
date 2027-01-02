// ai-login-panel.ts — «이 자리에서 끝나는 AI 로그인» 칸 한 벌 (#2477 · #4970).
//
//  [나] 창 [AI 계정 연결](me-ai.ts)과 처음 설정 «AI 연결»(v2/onboarding-ai.ts)이 **같은 칸**을 쓴다. 종전엔 이 칸이 me-ai.ts 의 한 행 안에
//  묶여 있었는데, 처음 설정이 AI 연결을 다시 갖게 되면서(#4970 상민님 2026-10-23 «AI 연결 유도를 앱 연결 전에») 떼어 냈다 —
//  두 벌로 두면 실측으로 얻은 처방(카드를 지우지 않기 · 팝업 차단 · 카드가 못 뜨면 터미널로)이 갈린다.
//  주고받는 규약은 lib/ai-login-inline.ts 가 정본이고, 이 파일은 «어떻게 그리나» 만 갖는다.
//  · codex·claude·grok — 서버가 로그인 명령을 대신 돌리고 **주소·코드만** 이 칸에 펼친다.
//  · agy·그 밖        — 주소·코드로 안 끝나므로 **터미널을 이 칸에 액자로** 띄운다(?embed=1, #1744).
//  ⚠ 칸(panel)은 **부른 쪽이 화면에 붙인다.** 안 붙이면 `panel.hidden=false` 가 아무 데도 안 보이고,
//   `alive: () => document.body.contains(panel)` 이 늘 false 라 폴링도 즉시 죽는다 — 눌러도 아무 일도 안 일어난다(실측 2026-09-01).
import { api, el, sayInto, toast } from './core.js';
import { AI_BRAND } from './lib/ai-logos.js';
import { sessionTermUrl } from './lib/session-open.js';   // #1820 — 세션 주소는 한 곳에서만 만든다
import {
  isInlineCardHarness, startInlineAiLogin, ensureLoginTerminal, loginTerminalSrc, loginTerminalPopoutUrl,
  type InlineLoginHandle, type LoginTerminal,
} from './lib/ai-login-inline.js';
import { APP_LOGIN_STEP, appLoginRoute, readAppLoginBridge, readAppLoginProgress, runAppAiLogin, type AppLoginBridge } from './lib/app-ai-login.js';   // #6015 — 앱에서는 ChatGPT 를 기기 코드 없이
import { appToolRoute, readAppToolBridge, runAppTool, type AppToolBridge } from './lib/app-ai-login.js';   // #6220 — 앱에서는 Claude [연결] 이 Claude Code 를 먼저 깐다
import { appPcRoute, readAppPcBridge } from './lib/app-ai-login.js';   // #6237 — 앱에서는 [연결] 이 이 PC 에 로그인한다
import { touchText } from './lib/touch-only.js';

/**
 * 칸이 다루는 AI 한 줄 — /api/ui/me/ai-accounts 의 행.
 *  appLogin(#6015) — 이 서버가 그 AI 의 로그인을 앱에게서 넘겨받는다. 참이고 앱 안이면 앱의 브라우저 로그인으로 간다(lib/app-ai-login.ts).
 */
export interface AiLoginAccount { key: string; label: string; scope?: string; appLogin?: boolean }

/** 앱이 내어 주는 «이 컴퓨터» 다리에서 AI 로그인에 쓸 부분 — 구 앱 · 브라우저면 null. */
function appBridge(): AppLoginBridge | null {
  try { return readAppLoginBridge((window as unknown as { livelyDesktop?: { computer?: unknown } }).livelyDesktop?.computer); }
  catch (_) { return null; }
}
/** (#6237) 같은 다리에서 «이 PC 의 평소 자리에 로그인» 에 쓸 부분(AppLoginBridge 꼴 — login 이 이 PC 로그인) — 구 앱 · 브라우저면 null. */
function appPcBridge(): AppLoginBridge | null {
  try { return readAppPcBridge((window as unknown as { livelyDesktop?: { computer?: unknown } }).livelyDesktop?.computer); }
  catch (_) { return null; }
}
/** (#6220) 같은 다리에서 «이 PC 에 그 AI 도구가 있게» 에 쓸 부분 — 구 앱 · 브라우저면 null. */
function appToolBridge(): AppToolBridge | null {
  try { return readAppToolBridge((window as unknown as { livelyDesktop?: { computer?: unknown } }).livelyDesktop?.computer); }
  catch (_) { return null; }
}

//  ⚠ codex 는 하네스 세션을 열어선 안 된다(#1516): 자격이 만료된 상태에서 codex 는 로그인 화면을 띄우는 대신
//   `Error: … refresh token was already used …` 를 뱉고 exit 1 로 즉사하고, 그러면 pane 이 사라져 **세션까지
//   함께 닫힌다** → 로그인하려고 연 세션이 로그인 화면을 못 보여주는 데드락. 그래서 codex 는 셸 세션에서
//   로그인 명령(`codex login --device-auth`)을 직접 돌린다(서버 loginFor — catalog.ts harnessLoginArgv).
const AI_LOGIN_HINT: Record<string, string> = {
  claude: '열린 세션의 claude 에서 /login 을 실행하세요.',
  codex: '열린 세션에 나오는 주소와 일회용 코드를 브라우저에 입력하면 됩니다.',
};

/**
 * 공용 계정에서의 로그인은 **남의 것까지 바꾼다** — 이 서버의 그 AI 계정이 통째로 바뀌므로 먼저 알린다.
 *  (#4970) [AI 계정 연결]과 처음 설정이 같은 물음을 쓴다. 공용이 아니면 묻지 않고 true.
 */
export function confirmSharedLogin(a: AiLoginAccount): boolean {
  if (a.scope !== 'shared') return true;
  return confirm(a.label + ' 에 로그인할까요?\n\n이 서버는 구성원별 계정 격리가 없어, 여기서 로그인하면 이 서버의 ' + a.label + ' 계정이 모두 바뀝니다. 다른 구성원의 세션도 그 계정을 쓰게 됩니다.');
}

/**
 * 일회용 코드 한 줄 — 코드와 [복사] 버튼(#5058). 종전엔 코드 자체가 «눌러서 복사» 버튼이었는데, 그렇게 될 줄
 *  사람이 예측하지 못했다 → 복사는 이름 붙은 버튼이 맡고, 코드를 눌러도 여전히 복사된다(익숙해진 사람용).
 *  [나] 창 [AI 계정 연결](me-ai.ts)의 자동 작업용 카드도 이 한 벌을 쓴다.
 */
export function aiLoginCodeRow(manual?: () => void): { row: HTMLElement; set(c: string): void; copy(): Promise<boolean> } {
  const code = el('button', { type: 'button', class: 'aiacct-code', title: '눌러서 복사' });
  const btn = el('button', { type: 'button', class: 'btn btn-sm aiacct-copy', text: '복사' }) as HTMLButtonElement;
  const row = el('div', { class: 'aiacct-coderow', hidden: true }, code, btn);
  let t: ReturnType<typeof setTimeout> | undefined;
  const copy = async () => {
    const value = code.textContent;
    if (!value || row.hidden || !code.isConnected) return false;
    const current = () => !row.hidden && code.isConnected && code.textContent === value;
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      if (!current()) return false;
      if (manual) manual();
      else toast('코드를 복사할 수 없어요. 로그인 화면에 직접 입력해 주세요.', true);
      return false;
    }
    if (!current()) return false;
    btn.textContent = '복사됨 ✓'; clearTimeout(t); t = setTimeout(() => { btn.textContent = '복사'; }, 1800);
    toast('코드를 복사했습니다. 브라우저에 붙여넣으세요.');
    return true;
  };
  code.onclick = btn.onclick = () => { void copy(); };
  return { row, copy, set: (c) => {
    if (code.textContent !== c) {
      code.textContent = c;
      btn.textContent = '복사';
      clearManualValue(row);
      row.replaceChildren(code, btn);
    }
    row.hidden = false;
  } };
}

// 칸이 교체된 뒤에도 앞의 요소를 참조하는 곳에 이전 번호가 남지 않게 한다.
function clearManualValue(root: ParentNode) {
  root.querySelectorAll<HTMLInputElement>('.aiacct-manual-value').forEach(field => { field.value = ''; });
}

export interface AiLoginPanel {
  /** 펼쳐지는 칸 — 부른 쪽이 화면에 붙인다(머리말 ⚠). */
  panel: HTMLElement;
  /** 로그인을 띄운다. 사람이 [로그인]을 눌렀으면 restart — 지난 시도의 코드는 이미 죽었다(#2232). */
  run(restart?: boolean): void;
  dispose?(): void;
  /** (#6324) 로그인을 받는 중이거나, 끝났지만 같은 칸에서 둘째 걸음을 받는 중 — 부른 쪽은 그동안 칸을 걷지 않는다(줄이 «연결됨» 이 돼도). */
  holding?(): boolean;
  /** (#6324) 부른 쪽이 그 로그인이 된 것을 칸보다 먼저 봤다(목록을 다시 읽었다) — 칸이 끝을 기다리지 않고 지금 마친다(둘째 걸음을 묻는다). */
  settle?(): void;
}

/** (#6324) 로그인 뒤 같은 칸에서 이어 받을 둘째 걸음의 칸 — [AI 계정 연결] 의 자료 정리 승인 칸(me-ai headlessLoginPanel)과 같은 꼴. */
export interface AiLoginSeatPart { panel: HTMLElement; run(restart?: boolean): void; stop(): void }
/**
 * (#6324) 로그인을 마친 뒤 같은 칸에서 이어 받을 것 — 부른 쪽이 서버에 물어 정한다(apps/builtin/connect/ui/hub-model.ts loginNext).
 *  central — 이 PC 로그인 뒤 라이블리 서버(중앙 컴퓨터) 로그인(more — 그 뒤에 자료 정리 승인이 하나 더 남는다: 세션 로그인을 빌려 쓰지 않는 워크스페이스)
 *  seat — 자료 정리 승인 칸(make 가 만든다 · done 은 승인이 끝났을 때 부른다).
 */
export type AiLoginNext = { kind: 'central'; more?: boolean } | { kind: 'seat'; make(done: () => void): AiLoginSeatPart } | null;
/** (#6324) 둘째 걸음의 말 — 첫 로그인을 시작할 때(미리) · 마친 뒤(머리 줄). */
export const LOGIN_NEXT_COPY = {
  aheadCentral: '로그인을 두 번 해야 합니다. 이 컴퓨터의 로그인을 마치면 라이블리 서버 로그인 화면이 이어서 열립니다.',
  aheadSeat: '로그인을 두 번 해야 합니다. 첫 로그인을 마치면 자료 정리용 허용 화면이 이어서 열립니다.',
  aheadThree: '로그인을 세 번 해야 합니다. 이 컴퓨터의 로그인을 마치면 라이블리 서버 로그인과 자료 정리용 허용 화면이 차례로 열립니다.',
  doneCentral: '✓ 이 컴퓨터에 로그인했습니다',
  nextCentral: '라이블리 서버에도 한 번 로그인하면 끝납니다. (2/2)',
  nextCentralMore: '라이블리 서버에도 한 번 로그인해 주세요. (2/3)',
  doneSeat: '✓ 로그인했습니다',
  nextSeat: '자료 정리용으로 한 번만 더 허용하면 끝납니다. (2/2)',
  doneServer: '✓ 라이블리 서버에 로그인했습니다',
  nextSeatLast: '자료 정리용으로 한 번만 더 허용하면 끝납니다. (3/3)',
} as const;

/**
 * (#5965) 로그인의 모양 — 사람이 브라우저에서 무엇을 하나. 서버 ai-login-flow.ts 의 SHOWS_CODE 와 같은 갈래다.
 *  · paste   — 브라우저가 준 코드를 받아 와 이 창에 넣는다(claude).
 *  · code    — 이 창이 보여 준 코드를 브라우저에 넣는다(codex · grok).
 *  · browser — 브라우저에서 허용만 한다(cursor).
 *  모르는 하네스는 browser 로 그리고, 서버가 코드를 보내거나(code) 붙여넣기를 부탁하면(needsPaste) 그 칸을 그때 연다.
 */
export type AiLoginShape = 'paste' | 'code' | 'browser';
const LOGIN_SHAPE: Readonly<Record<string, AiLoginShape>> = Object.freeze({ claude: 'paste', codex: 'code', grok: 'code', cursor: 'browser' });
export function aiLoginShape(key: string): AiLoginShape { return LOGIN_SHAPE[key] || 'browser'; }

/** (#5965) 번호 붙은 안내의 걸음 — 할 일만 짧게(2026-12-09 원준 «안내가 불친절하다 · 줄글 말고 번호로»). */
export const AI_GUIDE_STEPS: Readonly<Record<AiLoginShape, readonly string[]>> = Object.freeze({
  paste: ['브라우저에서 로그인', '권한 승인 (Authorize)', '코드를 복사해 여기에 붙여넣기'],
  code: ['브라우저에서 로그인', '아래 코드 입력', '권한 허용'],
  browser: ['브라우저에서 로그인', '권한 허용'],
});

/** (#6065) 앱이 이 컴퓨터에 깔고 브라우저로 로그인하는 길의 걸음 — 끝날 때까지 지금 할 일을 걸음마다 알린다(원준 2026-12-11
 *   «윈도우 확인 창이 떴는지 모르고 한참 기다렸다 · 브라우저에서 로그인해야 하는데 안내가 없다»). 2번 걸음의 이름은 AI 이름을 넣는다. */
export const APP_GUIDE = {
  install: '이 컴퓨터에 설치',
  login: (brand: string): string => `브라우저에서 ${brand} 로그인`,
  allow: '권한 허용',
  winAsk: 'Windows 확인 창이 뜨면 [예]를 눌러 주세요. 안 보이면 작업 표시줄에서 찾아 주세요.',
  loginDo: (brand: string): string => `열린 브라우저에서 ${brand} 계정으로 로그인해 주세요.`,
  //  자료 정리용 · 내 작업용 로그인을 따로 받는다(lib/app-ai-login.ts 머리말 — 하나를 나눠 쓰면 서로를 끊는다). 둘째 창이 «왜 또?» 가 되지 않게.
  //  (#6173 윈도우 피드백 2026-12-13) 첫 말은 «우리가 한 번 더 띄워 준다» 가 느껴지게, 둘째 말은 «이미 열어 둔 탭으로 돌아가라» 가 되게 —
  //   사람은 대개 첫 로그인을 마치고 앱으로 돌아온다. 둘째 로그인 탭은 그때 이미 브라우저에 떠 있다.
  twice1: '로그인을 두 번 해야 합니다. 첫 로그인을 마치면 브라우저에 로그인 창이 하나 더 열립니다.',
  twice2: (brand: string): string => `브라우저에 로그인 창을 하나 더 열었습니다. 브라우저로 돌아가 같은 ${brand} 계정으로 다시 로그인해 주세요.`,
  allowDo: '로그인한 뒤 나오는 화면에서 [허용]을 눌러 주세요.',
  installed: '설치됐습니다',
} as const;
/** (#6205) 안내 줄 아이콘 — 방패(Windows 확인 창) · 두 창(한 번 더 로그인). 상자 · 색 띠 대신 아이콘 하나로 «할 일» 을 알린다. */
const NOTE_ICON = {
  shield: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 5 6v5c0 4.4 3 8.3 7 9.5 4-1.2 7-5.1 7-9.5V6z"/><path d="m9.2 12 2 2 3.6-3.8"/></svg>',
  again: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="7" width="14" height="13" rx="2.5"/><path d="M7 4h11.5A2.5 2.5 0 0 1 21 6.5V16"/><path d="M7 12h6"/><path d="M7 15.5h4"/></svg>',
} as const;
/** 안내 한 줄 — 아이콘 + 글. tone: note(흐린 보조) · act(지금 할 일 — 흰 판 위 진한 글). */
const noteLine = (icon: keyof typeof NOTE_ICON, cls: string, text = ''): HTMLElement => {
  const i = el('span', { class: 'ob-gs-note-i', 'aria-hidden': 'true' }) as HTMLElement; i.innerHTML = NOTE_ICON[icon];
  const t = el('span', { class: 'ob-gs-note-t', text });
  return el('div', { class: 'ob-gs-note ' + cls }, i, t) as HTMLElement;
};
/**
 * (#6205) 설치 막대가 기어갈 수 있는 끝 — 지금 눈금(target)과 다음 걸음이 끝났을 때의 눈금 사이 85% 지점(88% 를 넘지 않는다).
 *  눈금은 «100 - 88 × 0.55^끝난 걸음» 이라, 다음 눈금은 100 - (100 - target) × 0.55 다. 다음 알림이 오면 막대는 그 눈금으로 건너뛴다.
 */
export function creepCap(target: number): number {
  const t = Math.max(0, Math.min(90, target));
  const next = Math.min(90, 100 - (100 - t) * 0.55);
  return Math.min(88, t + (next - t) * 0.85);
}
const onWindows = (): boolean => { try { return /Windows/i.test(navigator.userAgent); } catch (_) { return false; } };

/**
 * 설치 막대 — 앱이 설치 도구의 걸음 · 글줄을 그대로 보내오는데, 사람에게는 막대 하나만 보인다(CLI 글을 비추지 않는다 — 원준 2026-12-11).
 *  Windows 는 설치 중에 확인 창(UAC)이 뜨는데, 작업 표시줄에 숨어 뜨기도 해 사람이 못 보고 기다린다 — 막대 아래에 무엇을 누를지 적는다.
 *  (#6205 원준 2026-12-14 «프로그레스바가 가만히 멈춰 있어서 진척되는 느낌이 없다») 앱은 걸음이 끝날 때만 알린다 — 한 걸음이 몇 분이면
 *   막대가 몇 분 서 있다. 그래서 다음 눈금(creepCap)을 향해 조금씩 기어가게 한다(남은 거리의 3% 씩 · 눈금은 넘지 않는다).
 *   막대 위에는 빛이 흐른다(41-onboarding.css .ob-gs-bar i::after) — 숫자가 멈춰도 «돌고 있다» 가 보인다.
 *  (#6220) ChatGPT 의 앱 로그인(runApp)과 Claude 의 도구 설치(runTool)가 같이 쓴다.
 *  alive — 거짓이면 기어가기를 멈춘다 · onPct — 보이는 % 가 바뀔 때마다(정수).
 */
function installBar(alive: () => boolean, onPct: (pct: number) => void): { node: HTMLElement; step(step: string, text: string): void; stop(): void } {
  const bar = el('i');
  const winAsk = onWindows() ? noteLine('shield', 'ob-gs-win', APP_GUIDE.winAsk) : null;
  const pctEl = el('b', { class: 'ob-gs-inst-p' });
  const node = el('div', { class: 'ob-gs-inst', hidden: true }, el('span', { class: 'ob-gs-inst-t' }, el('span', { text: '설치하는 중' }), pctEl), el('div', { class: 'ob-gs-bar', 'aria-hidden': 'true' }, bar), winAsk) as HTMLElement;
  const done = new Set<string>();
  let shown = 0; let target = 0; let now: number | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;
  const show = (v: number): void => {
    shown = v; bar.style.width = v.toFixed(1) + '%';
    const r = Math.round(v);
    if (r !== now) { now = r; pctEl.textContent = r + '%'; onPct(r); }
  };
  const stop = (): void => { if (timer !== undefined) { clearInterval(timer); timer = undefined; } };
  return {
    node, stop,
    step(step: string, text: string): void {
      if (!done.has(step) && /— (완료|건너뜀)$/.test(text)) done.add(step);
      //  모두 몇 걸음인지 앱이 말하지 않는다 — 끝난 걸음마다 남은 길의 반씩 채워 90% 에서 멈춘다(로그인 화면이 뜨면 걷힌다).
      target = Math.min(90, Math.round(100 - 88 * Math.pow(0.55, done.size)));
      node.hidden = false;
      if (shown < target) show(target); else if (now === null) show(shown);
      if (timer === undefined) timer = setInterval(() => {
        if (!alive() || node.hidden) { stop(); return; }
        const cap = creepCap(target);
        if (shown < cap - 0.05) show(shown + Math.max(0.08, (cap - shown) * 0.03));
      }, 900);
    },
  };
}

/**
 * (#6173) 앱 로그인 칸이 지금 어디에 있나 — 칸(panel)의 data-phase 와 같은 값이고, 바뀔 때마다 칸에서 AI_LOGIN_PHASE 사건이 위로 오른다.
 *  가져오기(apps/builtin/connect/ui/app.ts)가 이걸 읽어 처음 설정의 말풍선에 진행을 적고(설치 몇 % · 브라우저에서 로그인), 사람 차례(login)인 칸을 밝힌다.
 *  · prep — 준비 · install — 설치 중(pct) · login — 브라우저에서 사람이 로그인할 차례(칸에 data-wait="login") · done · failed · cancelled · code(코드로 옮김)
 */
export type AiLoginPhase = 'prep' | 'install' | 'login' | 'done' | 'failed' | 'cancelled' | 'code';
export interface AiLoginPhaseDetail { key: string; brand: string; phase: AiLoginPhase; pct: number | null; index: number; total: number }
export const AI_LOGIN_PHASE = 'ai-login-phase';

/** 붙여넣은 코드를 확인하는 동안의 말 · 이만큼 답이 없으면 코드 칸으로 돌려준다(#6911). */
const CHECKING_TEXT = '로그인을 확인하고 있습니다';
const CHECK_LATE_MS = 25_000;

/**
 * 한 AI 의 로그인 칸을 만든다. reload — 끝났거나 사람이 [상태 새로고침]을 눌렀을 때 부른다(부른 쪽이 상태를 다시 읽는다).
 *   ⚠ 카드를 **지우는 경로를 두지 않는다.** 실측(2026-08-31): 조회가 30초 끊기자 탈출로가 카드를 덮어
 *    받은 주소와 사람이 치던 코드까지 지웠다. 여기서는 채우기만 하고, 실패·정체는 잔글씨로만 말한다.
 *  opts.guide(#5965 처음 설정) — 주소 · 코드 카드를 **번호 붙은 안내** 로 그린다(주고받는 것 · 탈출로는 같다). [나] 창은 종전 카드 그대로.
 *  opts.central(#6237) — **중앙 컴퓨터(서버의 내 홈)** 에 로그인한다. 이 PC 에 AI 도구를 까는 걸음(#6220 runTool)을 건너뛴다 —
 *   중앙 로그인에는 이 PC 의 도구가 필요 없다. 중앙에서는 앱 로그인을 건너뛰고 제공자의 코드 로그인 경로를 쓴다.
 *  opts.onDone(#5999) — **이번 시도로** 로그인이 새로 됐다. 이미 로그인돼 있던 사람의 [다시 로그인] 은 서버의 «로그인됨» 만으로는 끝을 알 수 없다.
 *  opts.then(#6324 원준 2026-12-20 «왜 일을 여러번하게하는거야») — 로그인을 마치면 묻는다: 서버가 더 필요하다고 하면 **이 칸에서** 둘째 걸음을 잇는다
 *   (이 PC 로그인 뒤 서버 로그인 · 로그인 뒤 자료 정리 승인). 나중에 다른 창이 «한 번 더 로그인» 을 묻지 않게. peek — 시작할 때 미리 물어 «두 번» 을 알린다.
 */
export function aiLoginPanel(a: AiLoginAccount, reload: () => void | Promise<void>, opts: { guide?: boolean; copyDeviceCode?: boolean; headless?: boolean; central?: boolean; onCentral?: () => void; onDone?: () => void; then?: (o: { pc: boolean; peek?: boolean }) => Promise<AiLoginNext> } = {}): AiLoginPanel {
  const panel = el('div', { class: 'aiacct-login' + (opts.guide ? ' ob-guide' : ''), hidden: true });
  let handle: InlineLoginHandle | null = null;
  //  (#6324) 둘째 걸음 — 어느 것을 잇는 중인가(null = 아직 첫 로그인) · 그동안 칸을 붙들어 둔다 · 서버 로그인으로 잇는 중이면 이 PC · 앱 길을 타지 않는다.
  let chained: 'central' | 'seat' | null = null;
  let holding = false;
  //  잇는 칸(opts.then)은 로그인을 **시작할 때부터** 붙든다 — 칸이 끝을 알아채기(2초마다 잰다) 전에 목록이 먼저 다시 읽어(8초마다)
  //   줄이 «연결됨» 이 되면 칸이 걷혀 둘째 걸음을 잃는다(격리 리뷰 2026-12-20). 끝(end)에서 놓는다.
  let armed = false;
  let more = false;   // 서버 로그인 뒤에 승인이 하나 더 남는다(세 걸음)
  let routePc = false;   // 지금 받는 로그인이 이 PC 의 것인가 — 부른 쪽이 먼저 끝을 봤을 때(settle) 쓴다
  const arm = (): void => { if (opts.then && !chained) armed = true; };
  //  취소 · 실패 · 중앙 로그인으로 옮김 — 이 칸은 더 받지 않는다(둘째 걸음을 받는 중이면 그대로 둔다).
  const disarm = (): void => { if (!chained && !holding) armed = false; };
  let serverNext = false;
  let nextHead: HTMLElement | null = null;
  let lastPc = false;   // 방금 마친 로그인이 이 PC 의 것인가(runApp pc)
  let seated = false;   // 이 칸이 자료 정리용(서버로 올리는 로그인)까지 이미 했다(runApp withHeadless) — 서버가 늦게 알아도 승인을 또 잇지 않는다
  //  (#6015) 앱 로그인 — 사람이 [코드로 로그인] 을 골랐거나 이 서버가 넘겨받지 않으면 종전 길로 옮기고 돌아오지 않는다.
  let viaCode = false;
  //  (#6220) 사람이 [설치 없이 로그인] 을 골랐다 — 이 칸에서는 다시 도구를 청하지 않고 종전 로그인으로 간다(viaCode 와 같은 뜻).
  let toolSkipped = false;
  let appSeq = 0;   // [다시 시도] 로 밀린 앞 로그인의 늦은 답을 칠하지 않는다
  let term: LoginTerminal | null = null;
  let fellBack = false;   // 카드가 못 떠서 터미널로 옮겼나(한 번만)
  let noteEl: HTMLElement | null = null;
  let waitEl: HTMLElement | null = null;   // 지금 카드의 «기다리는 중» 글 — 실패하면 걷는다(#6870)
  const note = (t: string) => { if (noteEl) sayInto(noteEl, t || ''); };

  /**
   * «터미널에서 직접 로그인 (개발자용)» — 어떤 갈래에서도 갇히지 않게 늘 곁에 둔다. 이미 만든 세션이 있으면 **그것**을 연다.
   *  (#5058) 종전 이름 «창으로 열기» 는 비개발자가 «로그인 창이 열리나» 하고 눌렀다가 터미널을 만났다 — 무엇이 열리는지
   *   이름에 밝히고 회색 잔글씨로 낮춰, 주소·코드 카드로 끝낼 사람은 누를 일이 없게 한다.
   *
   *  ⚠ 창은 **사람이 누른 그 순간** 연다. `await` 뒤의 `window.open` 은 그 제스처와 끊겨 **팝업차단에
   *   조용히 막힌다**(#2055 에서 실제로 밟았다 — 오류도 안 난다). 그래서 빈 탭을 먼저 열어 두고,
   *   세션이 생기면 그 탭을 그 주소로 보낸다. 차단돼 탭을 못 받았으면(w=null) 그 사실을 말한다.
   */
  const openWindow = () => {
    const w = window.open('', '_blank');
    const send = (url: string, msg: string) => {
      if (w) { w.location.href = url; toast(msg); }
      else toast('브라우저가 새 탭 열기를 차단했습니다. 팝업 차단을 해제한 뒤 다시 눌러 주세요.', true);
    };
    if (term) { send(loginTerminalPopoutUrl(term), '같은 로그인 창을 새 탭에서 열었습니다.'); return; }
    void (async () => {
      try {
        const viaShell = a.key === 'codex' || a.key === 'grok' || a.key === 'cursor';   // 셸에서 로그인 명령을 돌린다(catalog.harnessLoginArgv)
        const out: any = await api('/api/ui/terminal/sessions', { method: 'POST', body: JSON.stringify({
          label: '내 계정 로그인 (' + a.label + ')', rootKey: 'personal', subpath: '',
          harness: viaShell ? 'shell' : a.key, loginFor: viaShell ? a.key : undefined,
          flags: {}, autoApprove: false, loginProfile: true,
        }) });
        if (!(out && out.session)) throw new Error('세션을 만들지 못했습니다');
        send(sessionTermUrl(out.session.id, { label: out.session.label }),
          '로그인용 세션을 열었습니다. ' + (AI_LOGIN_HINT[a.key] || '그 세션에서 로그인하세요.'));
      } catch (e: any) {
        try { w?.close(); } catch (_) { /* 이미 사람이 닫았을 수 있다 */ }
        toast('로그인 세션을 열지 못했습니다. ' + ((e && e.message) || e), true);
      }
    })();
  };

  /** 주소·코드 카드(codex·claude·grok) — 터미널이 아예 필요 없는 하네스. */
  const paintCard = () => {
    const addr = el('code', { class: 'aiacct-addr', text: '주소를 받는 중입니다…' });
    const open = el('a', { class: 'btn btn-primary btn-sm', target: '_blank', rel: 'noopener', glyph: '열기 ↗', hidden: true });
    const code = aiLoginCodeRow();
    const pasteRow = el('div', { class: 'aiacct-paste', hidden: true });
    const inp = el('input', { class: 'input', type: 'text', placeholder: '브라우저에서 받은 코드' }) as HTMLInputElement;
    const put = el('button', { class: 'btn btn-primary btn-sm', text: '넣기' }) as HTMLButtonElement;
    const submit = async () => {
      const v = inp.value.trim(); if (!v || !handle) return;
      put.disabled = true; put.textContent = '넣는 중…';
      try { await handle.paste(v); put.textContent = '입력했습니다'; note('코드를 입력했습니다. 확인하고 있습니다'); }
      catch (e: any) { put.disabled = false; put.textContent = '넣기'; note('코드를 입력하지 못했습니다. ' + ((e && e.message) || e)); }
    };
    put.onclick = submit;
    inp.onkeydown = (ev) => { if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); void submit(); } };
    pasteRow.append(inp, put);
    noteEl = el('span', { class: 'aiacct-note' }); waitEl = addr;
    panel.replaceChildren(
      el('div', { class: 'aiacct-addrrow' }, addr, open),
      code.row, pasteRow,
      el('div', { class: 'aiacct-foot' },
        el('button', { type: 'button', class: 'ob-linkbtn', text: '다시 시도', onclick: () => { handle?.stop(); run(true); } }),
        noteEl,
        el('button', { type: 'button', class: 'ob-linkbtn aiacct-dev', glyph: '터미널에서 직접 로그인 (개발자용) ↗', onclick: () => openWindow() })));
    return {
      url: (u) => { waitEl = null; addr.hidden = false; addr.textContent = u.replace(/^https?:\/\//, ''); open.setAttribute('href', u); open.hidden = false; },
      code: (c) => code.set(c),
      needsPaste: () => { pasteRow.hidden = false; setTimeout(() => inp.focus(), 100); },
      done: () => finish('✓ 로그인이 끝났습니다'),
      failed: cardFailed,
      stalled: cardStalled,
    };
  };

  /** 끝났다 — 칸을 한 줄로 접고 잠시 뒤 부른 쪽이 상태를 다시 읽게 한다(두 카드 공통). */
  const end = (text: string) => { holding = false; armed = false; delete panel.dataset.chain; note(''); panel.replaceChildren(el('div', { class: 'aiacct-ok', text })); setTimeout(() => void reload(), 800); };
  //  (#6324) 첫 로그인을 마쳤다 — opts.then 이 있으면 둘째 걸음을 물어 이 칸에서 잇는다. 묻는 동안 칸을 붙들고(줄이 «연결됨» 이 돼도 걷지 않게) 마친 줄을 보인다.
  //   목록은 첫 로그인이 끝난 그때 새로 읽는다(카드가 «연결됨» 이 된다) — 둘째 걸음을 잇는 동안 칸은 holding 이 붙든다.
  const finish = (text: string) => {
    if (opts.copyDeviceCode) clearManualValue(panel);
    try { opts.onDone?.(); } catch (_) { /* 비치명 */ }
    if (!opts.then || chained === 'seat') { end(text); return; }
    setTimeout(() => void reload(), 800);
    //  prev — null: 첫 로그인을 마쳤다 · 'central': 둘째 걸음(서버 로그인)까지 마쳤다(세 걸음이면 승인이 남는다).
    const prev = chained;
    holding = true; panel.dataset.chain = 'ask';
    note(''); panel.replaceChildren(el('div', { class: 'aiacct-ok', text }));
    void opts.then({ pc: prev ? false : lastPc }).catch(() => null).then((n) => {
      if (!holding || chained !== prev) return;
      //  이 칸이 자료 정리용을 이미 올렸다(seated) · 서버 로그인 뒤에는 승인만 잇는다.
      if (!n || !document.body.contains(panel) || (n.kind === 'seat' && seated) || (prev && n.kind !== 'seat')) { end(text); return; }
      if (!prev && n.kind === 'central') more = n.more === true;
      chained = n.kind; panel.dataset.chain = n.kind;
      const done = prev ? LOGIN_NEXT_COPY.doneServer : n.kind === 'central' ? LOGIN_NEXT_COPY.doneCentral : LOGIN_NEXT_COPY.doneSeat;
      const next = n.kind === 'central' ? (more ? LOGIN_NEXT_COPY.nextCentralMore : LOGIN_NEXT_COPY.nextCentral) : prev ? LOGIN_NEXT_COPY.nextSeatLast : LOGIN_NEXT_COPY.nextSeat;
      nextHead = el('div', { class: 'aiacct-next', role: 'status' }, el('b', { text: done }), el('span', { text: next })) as HTMLElement;
      if (n.kind === 'central') { serverNext = true; appSeq++; handle?.stop(); handle = null; panel.classList.toggle('ob-guide', !!opts.guide); run(true); return; }
      handle?.stop(); handle = null;
      const part = n.make(() => { if (holding) end(opts.guide ? '✓ 연결됐습니다' : '✓ 로그인이 끝났습니다'); });
      part.panel.hidden = false; part.panel.classList.add('aiacct-inner');
      panel.replaceChildren(nextHead, part.panel);
      part.run(true);
    });
  };
  /** (#6324) 시작할 때 둘째 걸음이 있을지 미리 묻고, 있으면 «로그인은 두 번이에요» 를 칸 맨 위에 둔다(첫 로그인이 끝나면 이어 열린다는 것). */
  const ahead = (put: (line: HTMLElement) => void, alive: () => boolean, pc: boolean): void => {
    if (!opts.then || chained) return;
    void opts.then({ pc, peek: true }).catch(() => null).then((n) => {
      //  늦게 온 답이 이미 마친 칸(✓ 줄)에 붙지 않게 — 마친 뒤(holding)에는 붙이지 않는다.
      if (!n || !alive() || chained || holding) return;
      put(noteLine('again', 'ob-gs-twice aiacct-ahead', n.kind === 'central' ? (n.more ? LOGIN_NEXT_COPY.aheadThree : LOGIN_NEXT_COPY.aheadCentral) : LOGIN_NEXT_COPY.aheadSeat));
    });
  };
  //  ⚠ **시작 자체가 실패하면 터미널로 떨어진다**(막다른 카드 금지의 실물). 두 카드(종전 카드 · 번호 안내)가 같이 쓴다.
  //   매니지드에서 이 카드는 멤버 중계 = **tmux 컨테이너**에서 로그인 명령을 돌리는데, #2454(이미지
  //   역할 분할)가 거기서 하네스 4종을 걷어냈다 — 그래서 «grok 없음» 이 난다(실측 2026-09-01).
  //   반면 터미널 경로는 **세션 컨테이너**를 만들고 그쪽엔 하네스가 있다. 그러니 사람을 막다른 곳에
  //   세우지 말고 되는 길로 옮긴다. (근본 수정은 카드도 세션 경계에서 돌리는 것 — 별건.)
  let uncheck = (): void => {};   // (#6911) 확인하던 코드 칸을 되돌린다 — 번호 안내가 세운다
  const clearFailedCode = () => {
    if (opts.copyDeviceCode) (panel as HTMLElement).querySelectorAll<HTMLAnchorElement>('a.ob-gs-open').forEach(open => {
      panel.dataset.deviceFailed = 'true';
      open.hidden = true;
      open.removeAttribute('href');
    });
    // 서버가 이번 시도를 실패로 확정한 경우만 번호를 지운다. 상태 조회 지연은 그대로 기다린다.
    (panel as HTMLElement).querySelectorAll<HTMLElement>('.aiacct-coderow').forEach(row => {
      row.hidden = true;
      const code = row.querySelector('.aiacct-code');
      if (code) code.textContent = '';
      const manual = row.querySelector<HTMLInputElement>('.aiacct-manual-value');
      if (manual) { clearManualValue(row); row.replaceChildren(); }
    });
  };
  const cardFailed = (m: string) => {
    uncheck();
    clearFailedCode();
    if (/device/i.test(m) && /timeout|timed out|expir/i.test(m)) {
      m = '기기 코드의 유효 시간이 지났어요. [다시 시도]를 눌러 새 코드를 받으세요.';
    }
    if (/없음|not found|127/.test(String(m)) && !fellBack) {
      fellBack = true; handle?.stop();
      note('');
      void paintTerminal();
      return;
    }
    if (waitEl) waitEl.hidden = true;
    note(/다시 시도/.test(m) ? m : String(m).replace(/[.\s]*$/, '') + '. [다시 시도]를 누르세요.');   // 서버의 글이 이미 그렇게 말하면 되풀이하지 않는다
  };
  const cardStalled = () => note('로그인 주소를 아직 받지 못했습니다. 계속 기다리거나 [다시 시도]를 누르세요.');

  /**
   * (#5965) 번호 붙은 안내 — 처음 설정의 줄 아래(opts.guide). 주고받는 것(startInlineAiLogin 의 콜백)과 탈출로는 종전 카드와 같고,
   *  보이는 모양만 다르다: 사람이 할 일을 차례대로 적고, 할 일이 있는 걸음에 그 자리의 단추를 둔다.
   *  · 1 브라우저에서 로그인 — 서버가 띄우면 브라우저가 저절로 열린다. 안 열렸을 때를 위해 주소가 오면 [브라우저 열기].
   *  · (code) 보여 준 코드 + [복사] · (paste) 받아 온 코드를 넣는 칸 + [넣기]. 칸에 붙여넣으면 [넣기]를 누르지 않아도 바로 확인한다.
   *  붙여넣을 칸은 claude 면 처음부터 보인다 — 사람이 코드를 들고 돌아왔을 때 찾을 자리가 이미 있어야 한다(종전엔 서버가 묻기 전엔 숨었다).
   */
  const paintGuide = () => {
    const shape = aiLoginShape(a.key);
    const steps = AI_GUIDE_STEPS[shape];
    const list = el('ol', { class: 'ob-guide-steps' });
    const step = (text: string, ...body: (Node | null)[]): HTMLElement => {
      const n = list.children.length + 1;
      //  괄호 속 영어 단추 이름은 따로 감싼다 — 팀 온보딩은 한국어 화면을 그림으로 보여 주므로 걷는다(connect.css .ob-gs-en · 원준 2026-12-25 «이건 또 왜 영어야»).
      const en = text.match(/ \([A-Za-z ]+\)$/)?.[0] ?? '';
      const li = el('li', { class: 'ob-gs', 'data-step': String(n) },
        el('span', { class: 'ob-gs-n', 'aria-hidden': 'true', text: String(n) }),
        el('div', { class: 'ob-gs-b' }, el('span', { class: 'ob-gs-t' }, en ? text.slice(0, -en.length) : text, en ? el('span', { class: 'ob-gs-en', text: en }) : null), ...body));
      list.append(li);
      return li;
    };
    const wait = el('span', { class: 'ob-gs-wait', text: '로그인 주소를 받는 중…' });
    const open = el('a', { class: 'btn btn-ghost btn-sm ob-gs-open', target: '_blank', rel: 'noopener', glyph: '브라우저 열기 ↗', hidden: true }) as HTMLAnchorElement;
    // 복사에 실패한 채로 다른 창을 열면 사용자가 이전 창을 찾아 돌아와야 한다.
    // 개인용 웹에서만 복사 성공을 기다리고 실패하면 현재 화면에서 직접 복사하도록 한다.
    delete panel.dataset.deviceFailed;
    const activeDevice = opts.copyDeviceCode && a.key === 'codex' && shape === 'code';
    const deviceAddress = () => /^https:\/\/(auth\.openai\.com|chatgpt\.com)\/codex\/device\/?$/.test(open.getAttribute('href') ?? '');
    let copying = false, copied = false;
    const showManual = () => {
      const value = code.row.querySelector('.aiacct-code')?.textContent;
      if (!value || !deviceAddress() || !panel.contains(code.row) || code.row.hidden) return;
      const tip = el('p', { class: 'aiacct-manual-tip', role: 'status',
        text: '자동 복사가 차단됐어요. 아래 코드를 직접 복사한 다음 ChatGPT를 열어 붙여넣으세요.' });
      const field = el('input', { type: 'text', autocomplete: 'off', spellcheck: 'false',
        class: 'aiacct-code aiacct-manual-value', 'aria-label': '직접 복사할 코드' }) as HTMLInputElement;
      field.readOnly = true;
      field.value = value;
      field.onclick = () => field.select();
      code.row.replaceChildren(tip, field);
      refreshDeviceLink();
      field.focus();
      field.select();
    };
    const code = aiLoginCodeRow(activeDevice ? showManual : undefined);
    const manual = () => !!code.row.querySelector('.aiacct-manual-value');
    const refreshDeviceLink = () => {
      if (!activeDevice) return;
      open.hidden = code.row.hidden || !deviceAddress();
      wait.hidden = !open.hidden;
      wait.textContent = open.hasAttribute('href') && !deviceAddress()
        ? '로그인 주소를 확인할 수 없어요. 새 코드를 받아 주세요.' : 'ChatGPT 로그인 코드를 받고 있어요.';
      open.textContent = manual() ? '직접 복사했어요. ChatGPT 열기' : copied ? 'ChatGPT 다시 열기' : '코드 복사하고 ChatGPT 열기';
      open.setAttribute('rel', 'noreferrer noopener');
    };
    if (activeDevice) open.addEventListener('click', async ev => {
      if (ev.defaultPrevented) return;
      if (!deviceAddress() || code.row.hidden || open.hidden || !panel.contains(open)) {
        ev.preventDefault();
        return;
      }
      if (manual() || copied) return;
      ev.preventDefault();
      if (!ev.isTrusted || copying) return;
      copying = true;
      try {
        if (!await code.copy() || !panel.contains(open) || open.hidden || code.row.hidden || !deviceAddress()) return;
        // 브라우저가 비동기 처리 뒤의 새 창을 막아도, 다음 클릭은 복사 없이 바로 연다.
        copied = true;
        refreshDeviceLink();
        open.click();
      } finally { copying = false; }
    });
    const inp = el('input', { class: 'input ob-gs-in', type: 'text', placeholder: '복사한 코드를 여기에 붙여넣으세요', 'aria-label': '인증 코드', spellcheck: 'false' }) as HTMLInputElement;
    const put = el('button', { type: 'button', class: 'btn btn-primary btn-sm ob-gs-put', text: '확인' }) as HTMLButtonElement;
    const pasteRow = el('div', { class: 'ob-gs-paste' }, inp, put);
    //  (#6911) 넣은 코드를 확인하는 동안 — 누른 그 순간 칸이 «확인하고 있어요» 로 바뀐다(팀 온보딩의 창만 크게 보인다 — connect.css .ob-gs-check).
    //   틀린 코드 · 끊김 · CHECK_LATE_MS 동안 답이 없으면 코드 칸으로 돌아온다.
    const checking = el('div', { class: 'ob-gs-check', role: 'status', hidden: true }, el('i', { 'aria-hidden': 'true' }), el('b', { text: CHECKING_TEXT })) as HTMLElement;
    let late: ReturnType<typeof setTimeout> | undefined;
    const check = (on: boolean): void => {
      clearTimeout(late); checking.hidden = !on;
      if (on) panel.dataset.check = 'true'; else delete panel.dataset.check;
      put.disabled = on; put.textContent = on ? '확인 중…' : '확인';
      if (on) late = setTimeout(() => { if (!panel.contains(checking)) return; check(false); note('로그인을 확인하지 못했습니다. 브라우저에서 코드를 다시 복사해 붙여넣으세요.'); }, CHECK_LATE_MS);
    };
    uncheck = () => check(false);
    const submit = async () => {
      const v = inp.value.trim();
      if (!v) { inp.focus(); return; }
      if (!handle || panel.dataset.check) return;
      note(''); check(true);
      try { await handle.paste(v); }
      catch (e: any) { check(false); note('코드를 보내지 못했습니다. ' + ((e && e.message) || e)); }
    };
    put.onclick = () => { void submit(); };
    inp.addEventListener('paste', () => { setTimeout(() => { void submit(); }, 0); });   // 붙여넣은 값이 칸에 들어간 뒤
    inp.onkeydown = (ev) => { if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); void submit(); } };
    let pasteShown = false;
    const showPaste = () => { if (pasteShown) return; pasteShown = true; step(AI_GUIDE_STEPS.paste[2]!, pasteRow); };

    step(steps[0]!, el('div', { class: 'ob-gs-row' }, wait, open));
    // ChatGPT에서 먼저 만료됐다고 해도 라이블리의 확인이 끝날 때까지 기다리지 않는다.
    // 새 번호는 본인이 눌렀을 때만 요청한다. 앞의 로그인과 함께 이 단추도 즉시 걷는다.
    const renew = activeDevice ? el('button', { type: 'button', class: 'ob-linkbtn aiacct-renew', text: '새 코드 받기',
      onclick: () => { if (code.row.hidden || !panel.contains(code.row)) return; handle?.stop(); run(true); } }) : null;
    step(steps[1]!, code.row, renew);   // 코드는 서버가 보낼 때만 보인다(codex · grok)
    if (shape === 'paste') { pasteShown = true; step(steps[2]!, pasteRow); }
    else if (steps[2]) step(steps[2]);
    noteEl = el('span', { class: 'aiacct-note' }); waitEl = wait;
    delete panel.dataset.check;
    panel.replaceChildren(list, checking,
      el('div', { class: 'aiacct-foot' },
        el('button', { type: 'button', class: 'ob-linkbtn', text: '다시 시도', onclick: () => { handle?.stop(); run(true); } }),
        noteEl,
        el('button', { type: 'button', class: 'ob-linkbtn aiacct-dev', glyph: '터미널에서 직접 로그인 (개발자용) ↗', onclick: () => openWindow() })));
    return {
      url: (u: string) => { note(''); open.setAttribute('href', u); open.hidden = false; wait.hidden = true; refreshDeviceLink(); },
      code: (c: string) => {
        if (code.row.querySelector('.aiacct-code')?.textContent !== c) copied = false;
        code.set(c);
        refreshDeviceLink();
      },
      needsPaste: () => { showPaste(); setTimeout(() => inp.focus(), 100); },
      done: () => finish('✓ 연결됐습니다'),
      failed: cardFailed,
      stalled: cardStalled,
    };
  };

  /**
   * (#6015) 앱의 브라우저 로그인 — ChatGPT 를 기기 코드 없이. 앱이 이 컴퓨터의 Codex 로 로그인을 돌리면 브라우저가 저절로 열리고,
   *  사람은 거기서 허용만 한다. 결과는 앱이 워크스페이스로 올린다(화면으로 오지 않는다). 규칙은 lib/app-ai-login.ts.
   *  · opts.headless(처음 설정) — 자료 정리용도 이어서 받는다. 그러면 허용을 두 번 묻는다는 말을 2번 걸음에 적는다.
   *  · [코드로 로그인] — 종전 길(서버가 띄우는 로그인)로 옮긴다. 이 서버가 넘겨받지 않으면 스스로 옮긴다.
   *  (#6237) pc — 이 PC 의 평소 자리에 로그인하는 길(readAppPcBridge — 같은 칸 · 같은 걸음). 이 PC 에서 끝나므로 아래 링크는 [중앙 컴퓨터에 로그인]
   *   (종전 서버 로그인으로 옮긴다)이고, 자료 정리용은 ChatGPT 만 이어 받는다(Claude 의 그 승인은 처음 설정 끝의 승인 칸).
   *   끝나면 노드가 다시 재서 알릴 때까지 몇 번 더 읽는다(앱이 노드에 알린다 — 보통 몇 초).
   */
  const runApp = (bridge: AppLoginBridge, pc = false) => {
    const seq = ++appSeq;
    routePc = pc;
    //  (#6237) 이 PC 로그인 길에서 자료 정리용(서버로 올리는 로그인)은 ChatGPT 이고 이 서버가 앱의 로그인을 넘겨받을 때만 잇는다 —
    //   못 받는 서버에서 «unsupported» 가 나면 이 PC 로그인까지 중앙 로그인으로 밀려난다.
    const withHeadless = opts.headless === true && (!pc || (a.key === 'codex' && a.appLogin === true));
    const live = () => seq === appSeq && document.body.contains(panel);
    panel.classList.add('ob-guide');
    const list = el('ol', { class: 'ob-guide-steps' });
    //  걸음마다 상태(data-state) — on(지금 할 일 · 파란 번호) · done(끝 · 초록 체크). 없으면 아직.
    const step = (text: string, ...body: (Node | null)[]): HTMLElement => {
      const n = list.children.length + 1;
      const li = el('li', { class: 'ob-gs', 'data-step': String(n) },
        el('span', { class: 'ob-gs-n', 'aria-hidden': 'true', text: String(n) }),
        el('div', { class: 'ob-gs-b' }, el('span', { class: 'ob-gs-t', text }), ...body)) as HTMLElement;
      list.append(li);
      return li;
    };
    const mark = (li: HTMLElement, st: 'on' | 'done' | ''): void => {
      if (st) li.dataset.state = st; else delete li.dataset.state;
      const n = li.querySelector('.ob-gs-n');
      if (n) n.textContent = st === 'done' ? '✓' : String(li.dataset.step || '');
    };
    const brand = AI_BRAND[a.key] || a.label;
    const prep = el('span', { class: 'ob-gs-wait', text: '준비하는 중…' });
    const wait = el('span', { class: 'ob-gs-wait', text: '브라우저를 여는 중…', hidden: true });
    const reopen = el('button', { type: 'button', class: 'btn btn-ghost btn-sm ob-gs-open ob-gs-reopen', text: '브라우저 다시 열기', hidden: true }) as HTMLButtonElement;
    reopen.onclick = async () => {
      let ok = false;
      try { const r = await bridge.aiLoginReopen?.() as { ok?: unknown } | undefined; ok = !!r && r.ok === true; } catch (_) { ok = false; }
      if (!ok && live()) note('브라우저를 열지 못했습니다.');
    };
    //  설치 — 앱이 설치 도구의 걸음 · 글줄을 그대로 보내온다. 사람에게는 막대 하나만 보인다(installBar 머리말).
    const bar = installBar(() => live() && !ended, (r) => { pctNow = r; phase('install'); });
    const inst = bar.node;
    const creepStop = bar.stop;
    const installing = (step: string, text: string): void => { prep.hidden = true; bar.step(step, text); };
    //  (#6205 원준 2026-12-14 «카드 옆에 빨간 줄 · 디자인 너무 짜침») 빨간 글 · 빨간 왼쪽 띠를 걷고 아이콘 줄로 — 1/2 는 흐린 보조 줄,
    //   2/2 는 걸음의 유일한 할 일이라 흰 판(data-round="2")으로 세운다.
    const twice = noteLine('again', 'ob-gs-twice'); twice.hidden = true;
    const twiceT = twice.querySelector('.ob-gs-note-t') as HTMLElement;
    //  (#6173) 둘째 로그인(2/2)에서는 이 한 줄이 그 걸음의 유일한 말이다 — 검은 «기다리는 말» 은 걷고(같은 글이 위아래로 두 번 섰다),
    //   이 빨간 줄을 [브라우저 다시 열기] 위로 올려 크게 보인다(data-round="2").
    const loginRow = el('div', { class: 'ob-gs-row' }, wait, reopen);
    //  끝나지 않은 사유 — 걸음 아래에 걸음 제목 크기로 적는다(바닥줄의 작은 글씨로는 안 보였다 — 원준 2026-12-09).
    const failEl = el('p', { class: 'ob-gs-fail', role: 'alert', hidden: true });
    const sInst = step(APP_GUIDE.install, prep, inst);
    const sLogin = step(APP_GUIDE.login(brand), loginRow, twice);
    const sAllow = step(APP_GUIDE.allow, el('span', { class: 'ob-gs-hint', say: APP_GUIDE.allowDo }));
    let round = { index: 1, total: 1 };
    let pctNow: number | null = null;
    /** 지금 단계를 칸에 적고 위로 알린다(머리말 AiLoginPhase). 밀린 앞 로그인(live 거짓)은 알리지 않는다. */
    const phase = (ph: AiLoginPhase): void => {
      if (!live()) return;
      panel.dataset.phase = ph;
      if (ph === 'login') panel.dataset.wait = 'login'; else delete panel.dataset.wait;
      const detail: AiLoginPhaseDetail = { key: a.key, brand, phase: ph, pct: ph === 'install' ? pctNow : null, index: round.index, total: round.total };
      try { panel.dispatchEvent(new CustomEvent(AI_LOGIN_PHASE, { bubbles: true, detail })); } catch (_) { /* 비치명 — 칸은 그대로 돈다 */ }
    };
    mark(sInst, 'on');
    noteEl = el('span', { class: 'aiacct-note' });
    let ended = false;
    let off: (() => void) | undefined;
    const stop = () => { ended = true; creepStop(); try { off?.(); } catch (_) { /* 이미 끊겼다 */ } off = undefined; };
    const toCode = () => { phase('code'); stop(); if (pc && opts.onCentral) { phase('cancelled'); appSeq++; disarm(); void bridge.aiLoginCancel?.().catch(() => {}); panel.replaceChildren(el('p', { text: '중앙 컴퓨터 로그인으로 이동했습니다.' }), el('button', { type: 'button', class: 'ob-linkbtn', text: '이 컴퓨터에 다시 연결', onclick: () => run(true) })); opts.onCentral(); return; } viaCode = true; appSeq++; void bridge.aiLoginCancel?.().catch(() => { /* 멈출 것이 없다 */ }); panel.classList.toggle('ob-guide', !!opts.guide); run(true); };
    phase('prep');
    panel.replaceChildren(list, failEl,
      el('div', { class: 'aiacct-foot' },
        //  도는 로그인을 먼저 멈춘다 — 새 로그인을 부르기까지(자료 정리용이 필요한지 묻는 동안) 앞 브라우저 탭에서 끝내면
        //   그 결과는 올라가는데 이 칸은 그 답을 버리고 또 묻게 된다.
        el('button', { type: 'button', class: 'ob-linkbtn', text: '다시 시도', onclick: () => { stop(); void bridge.aiLoginCancel?.().catch(() => { /* 멈출 것이 없다 */ }); run(true); } }),
        noteEl,
        el('button', { type: 'button', class: 'ob-linkbtn aiacct-code-login', text: pc ? '중앙 컴퓨터에 로그인' : '코드로 로그인', onclick: toCode })));
    //  (#6324) 이 길이 스스로 두 번 받지 않으면(ChatGPT 의 1/2 · 2/2 가 아니면) 둘째 걸음이 있을지 미리 알린다 — 칸 맨 위 한 줄.
    if (!withHeadless) ahead((line) => panel.prepend(line), live, pc);
    //  앱이 알리는 진행 — 도구를 깔 때는 그 걸음을, 브라우저 로그인을 띄웠으면 그 말을 1번 걸음에 적는다.
    //   브라우저는 앱이 연다. 띄우고 잠깐 뒤에도 사람이 여기 있으면 다시 열 길을 준다.
    let reopenTimer: ReturnType<typeof setTimeout> | undefined;
    //  브라우저가 뜨면 설치는 끝났다(이미 깔려 있었으면 곧바로 여기) — 1번에 체크, 2 · 3번이 지금 할 일이다(둘 다 브라우저에서 한다).
    //  (#6173) 둘째 로그인(2/2)이면 기다리는 말은 세우지 않는다 — 빨간 한 줄(twice2)이 이미 «열어 둔 창으로 돌아가라» 를 말한다.
    const browserUp = () => {
      creepStop(); inst.hidden = true; prep.hidden = false; prep.textContent = APP_GUIDE.installed;
      mark(sInst, 'done'); mark(sLogin, 'on'); mark(sAllow, 'on');
      const second = round.index > 1;
      wait.hidden = second; wait.textContent = '브라우저를 여는 중…'; reopen.hidden = true;
      clearTimeout(reopenTimer);
      reopenTimer = setTimeout(() => { if (live() && !ended) { if (!second) wait.textContent = APP_GUIDE.loginDo(brand); reopen.hidden = false; } }, 4000);
      phase('login');
    };
    try {
      off = bridge.onProgress?.((raw) => {
        if (!live() || ended) return;
        const p = readAppLoginProgress(raw);
        if (!p) return;
        if (p.step === APP_LOGIN_STEP) browserUp();
        //  글줄(log) · 알림(notice) · 오류는 비추지 않는다 — 실패는 끝난 뒤 사유 한 줄로 적힌다. 나머지는 설치 걸음이다.
        else if (p.step !== 'error' && p.step !== 'log' && p.step !== 'notice') { clearTimeout(reopenTimer); reopen.hidden = true; installing(p.step, p.text); }
      });
    } catch (_) { off = undefined; }
    void runAppAiLogin({
      key: a.key, bridge, withHeadless,
      readHeadless: () => api('/api/ui/me/headless'),
      alive: live,
      onStage: (st) => {
        if (!live() || st.total < 2) return;
        round = { index: st.index, total: st.total };
        const t = sLogin.querySelector('.ob-gs-t');
        if (t) t.textContent = `${APP_GUIDE.login(brand)} (${st.index}/${st.total})`;
        twice.hidden = false;
        twiceT.textContent = st.index < 2 ? APP_GUIDE.twice1 : APP_GUIDE.twice2(brand);
        if (st.index >= 2) {
          //  둘째 로그인 — 빨간 줄을 걸음 제목 바로 아래(단추 위)로 올리고 검은 말은 걷는다. 앞 로그인은 끝났다 — 사람 차례는 브라우저가 뜰 때 다시 알린다.
          twice.dataset.round = '2'; loginRow.before(twice);
          wait.hidden = true; clearTimeout(reopenTimer);
          phase('prep');
        }
      },
    }).then((out) => {
      const mine = live();
      stop(); clearTimeout(reopenTimer);
      if (!mine) return;
      phase(out.state === 'done' ? 'done' : out.state === 'failed' ? 'failed' : out.state === 'cancelled' ? 'cancelled' : 'code');
      if (out.state === 'done') {
        seated = withHeadless && out.headless === 'done';   // 올리기를 **해냈을 때만** — 실패 · 건너뜀이면 승인을 이 칸에서 잇는다
        if (pc) {
          lastPc = true;
          finish('✓ 이 컴퓨터에 연결됐습니다');
          //  노드가 다시 재서 알리는 데 몇 초 걸린다(앱이 알림 파일을 바꾼다 → 노드가 2초 안에 본다) — 줄이 «연결됨» 으로 바뀔 때까지 몇 번 더 읽는다.
          for (const ms of [2500, 6000, 12000]) setTimeout(() => { if (document.body.contains(panel)) void reload(); }, ms);
          return;
        }
        lastPc = false;
        finish(opts.guide ? '✓ 연결됐습니다' : '✓ 로그인이 끝났습니다'); return;
      }
      if (out.state === 'unsupported') { toCode(); return; }
      disarm();   // 취소 · 실패 — 이 칸은 더 받지 않는다([다시 시도] 가 다시 붙든다). 나중에 줄이 «연결됨» 이 돼도 이 칸을 되살리지 않는다.
      wait.hidden = true; prep.hidden = true; reopen.hidden = true; twice.hidden = true; inst.hidden = true;
      //  취소는 오류가 아니다 — 다만 빈 칸으로 두면 기다리는 중인지 멈춘 것인지 알 수 없다. 한 줄만 적는다.
      if (out.state === 'failed') { sayInto(failEl, out.error); failEl.hidden = false; note(''); }
      else note('취소했습니다.');
    });
  };

  /** 인라인 터미널(agy·미지) — 주소·코드로 안 끝나므로 그 자리에 터미널을 얹는다. */
  const paintTerminal = async () => {
    const st = el('span', { class: 'aiacct-note', text: '터미널을 여는 중입니다…' });
    const out = el('a', { class: 'aiacct-pop', target: '_blank', rel: 'noopener', glyph: '새 탭에서 크게 보기 ↗', hidden: true });
    const frame = el('iframe', { class: 'aiacct-term', title: '로그인 터미널' }) as HTMLIFrameElement;
    panel.replaceChildren(
      el('div', { class: 'aiacct-termbar' }, st, out),
      frame,
      el('div', { class: 'aiacct-foot' },
        el('span', { class: 'aiacct-note', say: touchText('창 안을 누르면 글자를 입력할 수 있습니다. 붙여넣으려면 입력칸을 길게 누르세요. 끝나면 [상태 새로고침]을 누르세요.', '창 안을 누르면 글자를 입력할 수 있습니다. 붙여넣으려면 ⌘V(윈도우는 Ctrl+V)를 누르세요. 끝나면 [상태 새로고침]을 누르세요.') }),
        el('button', { type: 'button', class: 'ob-linkbtn', text: '상태 새로고침', onclick: () => void reload() })));
    try {
      term = await ensureLoginTerminal(a.key, a.label, term);
      frame.setAttribute('src', loginTerminalSrc(term));
      st.textContent = a.label + ' 로그인을 이 화면에서 할 수 있습니다.';
      out.setAttribute('href', loginTerminalPopoutUrl(term)); out.hidden = false;
    } catch (e: any) {
      //  막다른 액자를 만들지 않는다 — 여기서 못 띄웠으면 그렇게 말하고 **사람이 누르는** 탈출로를 준다.
      sayInto(st, '여기에 로그인 화면을 띄우지 못했습니다. ' + ((e && e.message) || e));
      out.textContent = '새 탭에서 열기 ↗'; out.hidden = false;
      out.onclick = (ev) => { ev.preventDefault(); openWindow(); };
    }
  };

  /** 종전 로그인 — 서버가 띄우는 주소 · 코드 카드(처음 설정은 번호 안내). 카드로 안 끝나는 AI 는 이 칸에 터미널을 얹는다. */
  const startServer = (restart?: boolean) => {
    if (!isInlineCardHarness(a.key)) { void paintTerminal(); return; }
    const view = opts.guide ? paintGuide() : paintCard();
    lastPc = false; routePc = false;
    //  (#6324) 둘째 걸음으로 온 서버 로그인 — 첫 로그인을 마쳤다는 줄과 이 걸음이 마지막이라는 줄을 맨 위에(다시 시도로 다시 그려도).
    if (serverNext && nextHead) panel.prepend(nextHead);
    else ahead((line) => panel.prepend(line), () => document.body.contains(panel) && !serverNext, false);
    handle = startInlineAiLogin(a.key, view, { restart, alive: () => document.body.contains(panel) });
  };

  /**
   * (#6220, 상민 2026-12-14 «하네스는 가져오기에서 클로드 누르면 그때 클로드 코드 깔게») 연결할 때 도구만 까는 길 —
   *  앱 안에서 Claude 의 [연결] 을 누르면 먼저 앱이 이 PC 에 Claude Code 가 있게 하고(없으면 앱이 무엇을 까는지 적어 묻고 깐다),
   *  그다음 종전 로그인(startServer)을 이어 간다. 이미 있으면 앱이 묻지 않고 곧바로 답해 사람은 곧장 로그인 걸음을 본다.
   *  · 까는 동안은 «이 컴퓨터에 설치» 걸음과 설치 막대(installBar — ChatGPT 의 앱 로그인과 같은 막대).
   *  · 취소 · 실패면 로그인을 시작하지 않고 그 사실을 적는다. [다시 시도] 와 [설치 없이 로그인] 을 준다 — 막다른 칸을 만들지 않는다
   *    (로그인은 서버에서 받을 수 있다. 이 PC 에서 Claude 세션을 열려면 나중에라도 Claude Code 가 있어야 한다).
   */
  const runTool = (tool: AppToolBridge, restart?: boolean) => {
    const seq = ++appSeq;
    const live = () => seq === appSeq && document.body.contains(panel);
    const brand = AI_BRAND[a.key] || a.label;
    let ended = false;
    let pct: number | null = null;
    /** 지금 단계를 칸에 적고 위로 알린다(runApp 과 같은 사건 — 처음 설정의 말풍선이 설치 % 를 말한다). 서버 로그인으로 넘어가면 code. */
    const phase = (ph: AiLoginPhase): void => {
      if (!live()) return;
      panel.dataset.phase = ph; delete panel.dataset.wait;
      const detail: AiLoginPhaseDetail = { key: a.key, brand, phase: ph, pct: ph === 'install' ? pct : null, index: 1, total: 1 };
      try { panel.dispatchEvent(new CustomEvent(AI_LOGIN_PHASE, { bubbles: true, detail })); } catch (_) { /* 비치명 — 칸은 그대로 돈다 */ }
    };
    panel.classList.add('ob-guide');
    const prep = el('span', { class: 'ob-gs-wait', text: '준비하는 중…' });
    const bar = installBar(() => live() && !ended, (r) => { pct = r; phase('install'); });
    const failEl = el('p', { class: 'ob-gs-fail', role: 'alert', hidden: true });
    const sInst = el('li', { class: 'ob-gs', 'data-step': '1', 'data-state': 'on' },
      el('span', { class: 'ob-gs-n', 'aria-hidden': 'true', text: '1' }),
      el('div', { class: 'ob-gs-b' }, el('span', { class: 'ob-gs-t', text: APP_GUIDE.install }), prep, bar.node));
    //  [설치 없이 로그인] — 까는 중(몇 분일 수 있다)에는 기다리지 않고 로그인으로 갈 길, 끝난 뒤(취소 · 실패)에는 막다른 칸을 막는 길.
    //   설치는 앱이 뒤에서 마저 한다(멈추지 않는다). 도구가 있는지 아직 모를 때(준비하는 중)는 보이지 않는다 — 있으면 곧바로 로그인이다.
    const skip = el('button', { type: 'button', class: 'ob-linkbtn aiacct-tool-skip', text: '설치 없이 로그인', hidden: true }) as HTMLButtonElement;
    //  [다시 시도] 는 이 걸음이 끝난 뒤(취소 · 실패)에만 — 까는 중에 누르면 앱이 «작업 중» 으로 거절하고, 도는 설치의 답은 밀려 버려진다(격리 리뷰 2026-12-14).
    const retry = el('button', { type: 'button', class: 'ob-linkbtn', text: '다시 시도', hidden: true }) as HTMLButtonElement;
    noteEl = el('span', { class: 'aiacct-note' });
    let off: (() => void) | undefined;
    const stop = (): void => { ended = true; bar.stop(); try { off?.(); } catch (_) { /* 이미 끊겼다 */ } off = undefined; };
    /** 서버 로그인으로 — 앱 길에서 붙인 번호 안내 모양을 걷고(처음 설정이면 종전 안내가 다시 붙인다) 종전 칸을 그린다. */
    const toServer = (): void => { stop(); phase('code'); appSeq++; arm(); panel.classList.toggle('ob-guide', !!opts.guide); note(''); startServer(restart); };
    skip.onclick = () => { toolSkipped = true; toServer(); };
    retry.onclick = () => { stop(); run(true); };
    panel.replaceChildren(el('ol', { class: 'ob-guide-steps' }, sInst), failEl,
      el('div', { class: 'aiacct-foot' }, retry, noteEl, skip));
    phase('prep');
    try {
      off = tool.onProgress?.((raw) => {
        if (!live() || ended) return;
        const p = readAppLoginProgress(raw);
        //  설치 걸음만 막대로 — 글줄(log) · 알림(notice) · 오류 · 로그인 걸음은 비추지 않는다(runApp 과 같다).
        if (!p || p.step === 'error' || p.step === 'log' || p.step === 'notice' || p.step === APP_LOGIN_STEP) return;
        prep.hidden = true; skip.hidden = false; bar.step(p.step, p.text);
      });
    } catch (_) { off = undefined; }
    void runAppTool({ key: a.key, bridge: tool, alive: live }).then((out) => {
      const mine = live();
      if (!mine) { if (seq === appSeq) stop(); return; }
      if (out.state === 'ready') { toServer(); return; }
      stop(); disarm();
      bar.node.hidden = true; prep.hidden = true; skip.hidden = false; retry.hidden = false;
      phase(out.state === 'failed' ? 'failed' : 'cancelled');
      //  취소는 오류가 아니다 — 다만 빈 칸으로 두면 기다리는 중인지 멈춘 것인지 알 수 없다. 한 줄만 적는다.
      if (out.state === 'failed') { sayInto(failEl, out.error); failEl.hidden = false; note(''); }
      else note('취소했습니다.');
    });
  };

  const run = (restart?: boolean) => {
    if (opts.copyDeviceCode) clearManualValue(panel);
    panel.hidden = false;
    //  (#6324) 잇는 칸은 시작부터 붙든다(armed 머리말). 목록이 먼저 끝을 보면 settle 로 마친다.
    arm();
    //  (#6237) 앱 안의 Claude · ChatGPT — [연결] 은 이 PC 에 로그인한다(서버로 올리지 않는다). 중앙 로그인 자리(opts.central) ·
    //   사람이 [중앙 컴퓨터에 로그인] 을 고른 뒤(viaCode)는 아래 종전 길이다.
    const pcb = appPcBridge();
    if (!serverNext && pcb && appPcRoute({ key: a.key, bridge: pcb, central: opts.central, forced: viaCode }) === 'pc') { handle?.stop(); handle = null; runApp(pcb, true); return; }
    const bridge = appBridge();
    if (!serverNext && !opts.central && bridge && appLoginRoute({ appLogin: a.appLogin, bridge, forced: viaCode }) === 'app') { handle?.stop(); handle = null; runApp(bridge); return; }
    //  (#6220) 앱 안의 Claude — 이 PC 에 Claude Code 가 있게 한 뒤 종전 로그인으로 잇는다(runTool 머리말). 구 앱 · 브라우저는 곧바로 종전 로그인.
    const tool = opts.central || serverNext ? null : appToolBridge();
    if (tool && appToolRoute({ key: a.key, bridge: tool, skipped: toolSkipped }) === 'ensure') { handle?.stop(); handle = null; runTool(tool, restart); return; }
    startServer(restart);
  };
  //  ⚠ dispose 를 두지 않는다 — 목록은 dispose 가 있는 칸을 «닫으면 걷는다»(onboarding-ai showPanel). 이 칸은 닫아도 숨긴 채 이어 간다.
  //   이어 받던 승인 칸은 이 칸 안에 붙어 있어 이 칸이 떨어지면 같이 떨어지고, 제 폴링도 스스로 멈춘다(alive).
  const settle = (): void => {
    if (!armed || holding || chained) return;
    appSeq++; handle?.settle?.(); handle?.stop(); handle = null;
    lastPc = routePc;
    delete panel.dataset.wait; panel.dataset.phase = 'done';
    try { panel.dispatchEvent(new CustomEvent(AI_LOGIN_PHASE, { bubbles: true, detail: { key: a.key, brand: AI_BRAND[a.key] || a.label, phase: 'done', pct: null, index: 1, total: 1 } as AiLoginPhaseDetail })); } catch (_) { /* 비치명 */ }
    finish(routePc ? '✓ 이 컴퓨터에 연결됐습니다' : opts.guide ? '✓ 연결됐습니다' : '✓ 로그인이 끝났습니다');
  };
  return { panel, run, holding: () => holding || armed, settle };
}
