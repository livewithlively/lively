// AI 의 클릭이 사람의 키보드 초점을 가져가지 않게 — 웹 칸 초점 지킴이 (#5577)
//
//  원준 2026-11-30: «웹 브라우저를 너가 조작하는 동안 내가 여기 타이핑을 하면 그게 너의 웹브라우저 조작에 간섭되네.
//   내가 명시적으로 웹 브라우저를 클릭하거나 이러지 않는다면 … 간섭 안되게. 다만 내가 원한다면 웹브라우저 쪽 클릭해서
//   간섭하는건 가능하도록.»
//
//  왜 그랬나 (Electron 43.3 실측, 2026-11-30 — 지식 browser-ai-click-steals-human-focus-5577):
//   · AI 의 클릭(webview.sendInputEvent mouseDown)을 받은 게스트는 **앱 창의 키보드 초점을 통째로 가져간다** —
//     셸의 document.activeElement 가 입력칸에서 <webview> 로 바뀌고, 그 뒤 사람이 치는 글은 그 페이지(AI 가 막 누른 칸)로 들어갔다.
//   · 페이지 스크립트의 focus()·autofocus 는 셸의 초점을 **안 뺏는다** — 뺏는 것은 마우스 누르기뿐이다.
//   · AI 의 글 넣기(insertText)·키(sendInputEvent key)는 웹 칸이 초점을 안 쥐어도 그 페이지의 초점 요소에 그대로 들어간다.
//  그래서 AI 가 누르는 동안(+꼬리 FOCUS_TAIL_MS)만 «지킴» 을 걸고, 그 사이 웹 칸이 초점을 쥐면 사람이 있던 자리로 돌려준다.
//
//  사람이 원하면 끼어든다: 사람이 웹 칸을 직접 눌러 초점을 쥐고 있으면(activeElement = 그 webview) 지키지 않는다 —
//   그때는 사람이 고른 «같이 쓰기» 다. 지킴은 AI 가 누르는 짧은 창에만 걸리므로 그 밖의 사람 클릭은 그대로 웹 칸으로 간다.
//   ⚠ 한계: AI 가 누르는 바로 그 순간(누르기 수십 ms · 끌기 0.2초 + 꼬리 0.3초)에 사람이 웹 칸을 누르면 그 초점도 돌려준다 —
//    게스트 안 클릭은 셸 문서에 사건이 오지 않아(실측: pointerdown·:hover 모두 없음) 사람 클릭과 AI 클릭을 가를 수 없다.
//    그 틈을 지나 한 번 더 누르면 된다.
//
//  한글 조합: 초점이 잠깐이라도 입력칸을 떠나면 조합 중이던 글자가 확정된다(실측: «하» 조합 중 AI 클릭 → «하»+«한»).
//   사람이 막 치고 있으면(마지막 키 TYPING_LULL_MS 안) 누르기를 잠시 미룬다 — 최대 TYPING_WAIT_MAX_MS, 그 뒤엔 그냥 누른다.
//
//  숨은 웹 칸(#6106 — 상민 2026-12-11 «다른 세션에 프롬프트 입력중이었는데 … 키 인 포커스가 빠지면서 키보드입력이 안들어갔음»):
//   사람이 다른 세션을 보는 동안 AI 가 그 세션 밖의 웹 칸(warm — 거의 투명 · pointer-events:none)을 누르자, 무거운 페이지(슬랙)가
//   누르기를 꼬리(FOCUS_TAIL_MS)보다 늦게 처리해 초점을 가져갔고, 지킴이 이미 끝나 사람이 치던 글이 그 페이지로 들어갔다.
//   사람에게 안 보이는 웹 칸은 사람이 누를 수 없다 — 그래서 그 칸이 쥔 초점은 **때와 상관없이** AI 가 가져간 것으로 보고,
//   사람이 마지막으로 있던 자리(웹 칸이 아닌 곳)로 돌려준다. 보이는 웹 칸은 종전대로 — 사람이 눌러 같이 쓸 수 있다.
//
//  AI 의 Tab(#6540 — 상민 2026-12-17 «어 고쳐»): Tab 이 페이지의 마지막 칸을 넘으면 Chromium 이 초점을 웹 칸 «밖», 셸의 다음 칸으로
//   옮기고 그 칸이 보이게 셸을 굴린다(실측 Electron 43.3: 사람 입력칸 → 셸 단추로 초점이 옮겨 가 이어 친 글이 사라졌고, 600 까지 굴려 둔
//   셸 목록이 맨 위로 굴렀다). 그래서 AI 의 Tab 은 «셸 초점 붙들기»(holdFocus) 안에서 보낸다 — 보내는 동안 + 꼬리 사이 셸의 초점이
//   시작 때 자리에서 다른 셸 칸으로 옮겨 가면 그 자리로 돌려주고(자리가 없었으면 옮겨 간 칸만 놓는다), 그 칸을 보이게 굴린 스크롤 칸들도
//   시작 때 자리로 되돌린다(env.scroll). 그 사이 사람이 셸을 누르거나 · 휠로 굴리거나 · 초점을 옮기는 키(Tab · Esc · ⌘/Ctrl/Alt 조합 ·
//   글 칸 밖의 Enter·Space)를 치면 사람 것으로 보고 손대지 않는다. AI 의 키 · 클릭은 셸 문서에 사건을 남기지 않는다(실측: keydown 0건 ·
//   pointerdown 없음) — 셸에 온 사건은 사람 것이다.
//   ⚠ 한계: 붙드는 그 짧은 창(보내기 + 0.3초)에 앱이 사람 입력 없이 스스로 옮긴 초점(창이 열리며 자동 초점 등)도 되돌린다 — 셸 사건이 없는
//    초점 이동은 AI 의 Tab 과 가를 수 없다. 사람이 셸 액자(터미널 등) 안을 누른 것도 셸 문서에 사건이 안 와 가를 수 없다. 한 번 더 누르면 된다.
//    스크롤은 Tab 이 초점을 옮긴 그 박자에만 되돌린다 — 그 박자에 앱이 같은 조상 칸을 스스로 굴렸다면(자동으로 맨 아래로 등) 그것도 되돌린다.
//
//  DOM 없이 시험한다(scripts/browser-focus-guard.test.mjs) — 문서·요소·시계·타이머를 주입받는다.

/** AI 가 손을 뗀 뒤에도 지키는 시간 — 게스트가 누르기를 처리해 초점을 옮기는 것은 보낸 뒤 조금 늦게 올 수 있다. */
export const FOCUS_TAIL_MS = 300;
/** «지금 치는 중» 의 기준 — 마지막 키가 이보다 가까우면 누르기를 미룬다. */
export const TYPING_LULL_MS = 800;
/** 누르기를 미루는 최대 시간 — 쉬지 않고 쳐도 AI 가 영영 멈추지는 않게. */
export const TYPING_WAIT_MAX_MS = 4_000;
/** 미루는 동안 다시 보는 간격. */
export const TYPING_POLL_MS = 100;
/**
 * (#6540) 붙들기 하나가 초점을 되돌리는(또는 놓는) 최대 횟수 — 넘으면 손을 뗀다. 다른 무엇(앱 코드 · 다른 지킴)이 계속 초점을 옮기면
 *  서로 끝없이 주고받는다(실측: 붙들기는 웹 칸으로, 누르기 지킴은 사람 칸으로 되돌리게 만든 변형에서 시험이 멈췄다).
 */
export const MAX_HOLD_ACTS = 3;

/** 지킴이가 만지는 요소의 최소 모양 — 실제로는 HTMLElement · <webview>. */
export interface FocusEl {
  focus?: (opts?: { preventScroll?: boolean }) => void;
  blur?: () => void;
  isConnected?: boolean;
  tagName?: string;
  type?: string;
  isContentEditable?: boolean;
  readOnly?: boolean;
  disabled?: boolean;
}

/** 셸 문서 사건에서 지킴이가 읽는 칸 — 키(keydown)의 key · 수식 키. 그 밖의 사건은 비어 온다. */
export interface GuardEvent { key?: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean }

export interface FocusGuardEnv {
  doc: {
    readonly activeElement: FocusEl | null;
    readonly body: FocusEl | null;
    addEventListener: (type: string, fn: (ev?: GuardEvent) => void, capture?: boolean) => void;
  };
  now: () => number;
  later: (fn: () => void, ms: number) => void;
  /**
   * (#6106) el 이 AI 웹 칸이면 지금 사람에게 보이는지 — 'shown' · 'hidden', 웹 칸이 아니면 null.
   *  안 보이는 칸('hidden')이 쥔 초점은 언제든 사람 자리로 돌려준다. 주지 않으면 이 규칙은 꺼진다(종전 동작).
   */
  viewOf?: (el: FocusEl) => 'shown' | 'hidden' | null;
  /**
   * (#6540) 셸 스크롤 되돌리기 — Tab 이 옮겨 간 셸 칸을 Chromium 이 보이게 굴린다(실측: 600 까지 굴려 둔 목록이 맨 위로).
   *  주지 않으면 스크롤은 안 본다. DOM 판은 createScrollKeeper(document).
   */
  scroll?: ScrollKeeper;
}

/**
 * (#6540) 셸 스크롤 되돌리기. 실측(Electron 43.3): Chromium 은 Tab 이 옮겨 간 셸 칸을 **focusin 보다 먼저** 굴리고, 그 굴림의 scroll 사건은
 *  그 뒤(다음 박자)에 온다 — 그래서 focusin 때 «굴리기 전» 자리는 DOM 에 없고, scroll 사건으로 적어 둔 «마지막으로 본 자리» 에만 남아 있다.
 */
export interface ScrollKeeper {
  /** 붙들기를 시작할 때 부른다 — 처음 한 번만 문서를 훑어 이미 굴러 있는 칸을 적고 scroll 사건 듣기를 건다(그 뒤로는 사건이 적는다). */
  prime: () => void;
  /** Tab 이 옮겨 간 칸 el 의 조상 스크롤 칸들의 «옮기기 전» 자리 — 적어 둔 자리(없으면 0). focusin 때 부른다. */
  mark: (el: FocusEl) => unknown;
  /** mark 의 자리로 되돌린다(같은 자리면 손대지 않는다). */
  undo: (mark: unknown) => void;
}

/** (#6540) ScrollKeeper 의 DOM 판에 넘기는 문서 모양 — 실제로는 document. */
export interface ScrollDoc {
  querySelectorAll: (sel: string) => ArrayLike<ScrollEl>;
  readonly scrollingElement: ScrollEl | null;
  addEventListener: (type: string, fn: (ev: { target: unknown }) => void, opts?: { capture?: boolean; passive?: boolean }) => void;
}
interface ScrollEl { scrollTop: number; scrollLeft: number; parentElement: ScrollEl | null }

/**
 * (#6540) ScrollKeeper 의 DOM 판. 칸마다 «마지막으로 본 스크롤 자리» 를 적는다 — 처음 붙들 때 한 번 문서를 훑어 굴러 있는 칸을 적고,
 *  그 뒤로는 셸 문서의 scroll 사건(capture)이 적는다(AI 의 Tab 마다 문서를 다시 훑지 않는다 — 2만 칸 문서에서 한 번에 43~92ms 였다).
 *  적히지 않은 칸은 0 이었다. mark 는 옮겨 간 칸의 조상만 뜬다(셸의 다른 스크롤은 건드리지 않는다). 그림자 DOM 안은 보지 않는다.
 */
export function createScrollKeeper(doc: ScrollDoc): ScrollKeeper {
  const seen = new WeakMap<object, [number, number]>();
  let primed = false;
  const note = (el: ScrollEl | null): void => { if (el && typeof el.scrollTop === 'number') seen.set(el, [el.scrollTop, el.scrollLeft]); };
  return {
    prime(): void {
      if (primed) return;
      primed = true;
      const all = doc.querySelectorAll('*');
      for (let i = 0; i < all.length; i++) { const el = all[i]; if (el.scrollTop || el.scrollLeft) note(el); }
      doc.addEventListener('scroll', (ev) => { note(ev.target === doc ? doc.scrollingElement : (ev.target as ScrollEl)); }, { capture: true, passive: true });
    },
    mark(el: FocusEl): unknown {
      const out: Array<[ScrollEl, number, number]> = [];
      for (let a = (el as unknown as ScrollEl).parentElement; a; a = a.parentElement) {
        const [top, left] = seen.get(a) || [0, 0];
        out.push([a, top, left]);
      }
      return out;
    },
    undo(mark: unknown): void {
      if (!Array.isArray(mark)) return;
      for (const [a, top, left] of mark as Array<[ScrollEl, number, number]>) {
        if (a.scrollTop !== top) a.scrollTop = top;
        if (a.scrollLeft !== left) a.scrollLeft = left;
      }
    },
  };
}

const TEXT_INPUT = new Set(['text', 'search', 'email', 'url', 'tel', 'password', 'number', '']);
/** (#6540) 글 칸 밖에서 치면 사람이 초점 · 스크롤을 옮긴 것으로 보는 키 — 단추 누르기 · 셸 굴리기. */
const OUTSIDE_TEXT_MOVE_KEYS = new Set(['Enter', ' ', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End']);

/** 사람이 글을 치는 자리인가 — 거기서 치는 중이면 AI 의 누르기를 잠시 미룬다(한글 조합이 끊기지 않게). */
export function isTextEntry(el: FocusEl | null | undefined): boolean {
  if (!el) return false;
  if (el.isContentEditable) return true;
  const tag = String(el.tagName || '').toUpperCase();
  if (el.readOnly || el.disabled) return false;
  if (tag === 'TEXTAREA') return true;
  if (tag === 'INPUT') return TEXT_INPUT.has(String(el.type ?? '').toLowerCase());
  return false;
}

/**
 * AI 가 누르기 직전 — 무엇을 지키나.
 *  'owned'    사람이 이 웹 칸을 눌러 초점을 쥐고 있다 → 지키지 않는다(사람이 원한 같이 쓰기).
 *  { prev }   누른 뒤 초점을 prev 로 돌려준다. prev=null 이면 아무 데도 초점이 없었다 → 웹 칸만 놓게 한다.
 *  armedPrevOf(el) — el 이 **다른 AI 탭**이라 지금 막 돌려주는 중이면 그 탭이 돌려줄 자리(그게 사람의 자리다).
 *   지킴 중이 아니면 undefined.
 */
export function guardPlan(
  active: FocusEl | null,
  view: FocusEl,
  body: FocusEl | null,
  armedPrevOf: (el: FocusEl) => FocusEl | null | undefined,
): 'owned' | { prev: FocusEl | null } {
  if (!active || active === body) return { prev: null };
  //  지킴 중인 웹 칸(이 칸이든 다른 AI 탭이든)이 쥔 초점은 AI 가 가져간 것이다 — 그 칸이 돌려줄 사람 자리를 이어 지킨다.
  //   이 칸 자신이 지킴 중인데 «사람이 쥐었다» 로 보면, 앞 클릭이 가져간 초점을 미처 돌려주기 전에 다음 클릭이 지킴 없이 나간다.
  const p = armedPrevOf(active);
  if (p !== undefined) return { prev: p };
  if (active === view) return 'owned';
  return { prev: active };
}

/** 지킴 중에 초점을 봤을 때 할 일 — 웹 칸이 쥐었으면 사람 자리로(restore), 돌려줄 자리가 없으면 웹 칸만 놓는다(release). */
export function focusAction(active: FocusEl | null, view: FocusEl, prev: FocusEl | null): 'none' | 'restore' | 'release' {
  if (active !== view) return 'none';
  if (prev && prev !== view && prev.isConnected !== false && typeof prev.focus === 'function') return 'restore';
  return 'release';
}

/**
 * (#6540) AI 의 Tab 을 붙드는 동안(holdFocus) 셸의 초점을 봤을 때 할 일.
 *  'none' 그대로 · 'restore' 시작 때 자리(prev)로 돌려준다 · 'release' 옮겨 간 셸 칸만 놓는다(돌려줄 자리가 없거나 사라졌다).
 *  웹 칸(isPane)으로 들어간 초점은 건드리지 않는다 — Tab 은 웹 칸 «밖»으로 나가고, 웹 칸에 들어간 것은 사람이 그 칸을 누른 것일 수 있다.
 *  초점이 BODY 로 떨어졌으면 돌려줄 자리가 있을 때만 돌려준다(없으면 이미 아무 칸도 쥐지 않았다).
 */
export function holdAction(active: FocusEl | null, prev: FocusEl | null, body: FocusEl | null, isPane: (el: FocusEl) => boolean): 'none' | 'restore' | 'release' {
  if (active === prev) return 'none';
  const canRestore = !!prev && prev.isConnected !== false && typeof prev.focus === 'function';
  if (!active || active === body) return canRestore ? 'restore' : 'none';
  if (isPane(active)) return 'none';
  return canRestore ? 'restore' : 'release';
}

interface Armed { prev: FocusEl | null; until: number; busy: number; restored: boolean }

export interface FocusGuard {
  /** 셸 문서에 사람 입력(키·조합)·초점 이동 관찰을 건다. 한 번만. */
  install: () => void;
  /**
   * AI 의 누르기(fn)를 지킴 안에서 한다. 사람이 막 치는 중이면 먼저 쉬기를 기다린다(wait 로 잰다 — 숨은 창에선 호출부가 다른 시계를 준다).
   *  돌려주는 waitedMs = 사람 때문에 미룬 시간.
   */
  press: <T>(view: FocusEl, fn: () => Promise<T>, wait: (ms: number) => Promise<void>) => Promise<{ value: T; waitedMs: number }>;
  /**
   * 누를 자리를 정하기 **전에** 사람이 쉴 때까지 기다린다(press 안의 기다림과 같은 규칙) — 기다리는 동안 페이지가 굴러가면
   *  먼저 잡아 둔 좌표가 낡는다. 지킬 게 없으면(사람이 웹 칸을 쥠·글 칸이 아님) 바로 돌아온다. 돌려주는 값 = 기다린 ms.
   */
  settle: (view: FocusEl, wait: (ms: number) => Promise<void>) => Promise<number>;
  /**
   * (#6540) AI 의 Tab(fn)을 «셸 초점 붙들기» 안에서 보낸다 — 보내는 동안 + 꼬리(FOCUS_TAIL_MS) 사이 셸 초점이 시작 때 자리에서
   *  다른 셸 칸으로 옮겨 가면 그 자리로 돌려준다. 그 사이 사람이 셸을 누르거나 초점을 옮기는 키를 치면 손대지 않는다.
   */
  holdFocus: <T>(view: FocusEl, fn: () => Promise<T>) => Promise<T>;
  /** [내 차례]로 넘길 때, 이미 초점을 돌려준 클릭의 남은 대기만 끝낸다. */
  handoff: (view: FocusEl) => void;
  /** 지금 지키는 웹 칸들을 한 번 본다(시험·사건 처리기). */
  check: () => void;
}

/** prev = 시작 때 셸 자리 · moved = Tab 이 옮겨 간 셸 칸 · mark = 그 칸을 보이게 굴리기 전의 조상 스크롤 자리(env.scroll) · acts = 되돌린 횟수. */
interface Hold { prev: FocusEl | null; since: number; until: number; busy: number; moved: FocusEl | null; mark: unknown; acts: number }

export function createFocusGuard(env: FocusGuardEnv): FocusGuard {
  const armed = new Map<FocusEl, Armed>();
  /** (#6540) AI 의 Tab 을 붙드는 웹 칸마다 — 시작 때 셸 자리 · 시작 시각 · 꼬리 끝. */
  const holds = new Map<FocusEl, Hold>();
  let lastKeyAt = Number.NEGATIVE_INFINITY;
  /** (#6540) 사람이 셸에서 초점 · 스크롤을 옮길 수 있는 입력을 한 때 — 누르기 · 휠 · Tab · Esc · ⌘/Ctrl/Alt 조합 · 글 칸 밖의 Enter·Space. */
  let lastHumanMoveAt = Number.NEGATIVE_INFINITY;
  let installed = false;
  /** (#6106) 사람이 마지막으로 초점을 둔 자리 — 웹 칸 · body 가 아닌 곳. 숨은 웹 칸이 초점을 쥐면 여기로 돌려준다. */
  let lastHuman: FocusEl | null = null;

  const isHiddenView = (el: FocusEl | null | undefined): boolean => !!el && !!env.viewOf && env.viewOf(el) === 'hidden';
  const usable = (el: FocusEl | null): el is FocusEl =>
    !!el && el !== env.doc.body && el.isConnected !== false && typeof el.focus === 'function' && !(env.viewOf && env.viewOf(el) !== null);
  /** 지금 초점이 사람 자리(웹 칸 · body 가 아닌 곳)면 기억한다. */
  const noteHuman = (): void => {
    const a = env.doc.activeElement;
    if (a && a !== env.doc.body && !(env.viewOf && env.viewOf(a) !== null)) lastHuman = a;
  };
  /** (#6106) 안 보이는 웹 칸이 초점을 쥐고 있으면 — 누르는 창(지킴) 밖이라도 — 사람 자리로 돌려주고, 자리가 없으면 웹 칸만 놓는다. */
  const checkHidden = (): void => {
    const a = env.doc.activeElement;
    if (!isHiddenView(a)) return;
    if (usable(lastHuman) && lastHuman !== a) {
      try { lastHuman.focus!({ preventScroll: true }); } catch { /* 자리가 사라지는 중 */ }
      if (env.doc.activeElement !== a) return;
    }
    try { a!.blur?.(); } catch { /* noop */ }
  };

  const check = (): void => {
    const t = env.now();
    for (const [view, a] of armed) {
      if (a.busy === 0 && t > a.until) { armed.delete(view); continue; }
      const act = focusAction(env.doc.activeElement, view, a.prev);
      if (act === 'restore') { try { a.prev!.focus!({ preventScroll: true }); } catch { /* 자리가 사라지는 중 */ } }
      else if (act === 'release') { try { view.blur?.(); } catch { /* noop */ } }
      if (act !== 'none' && env.doc.activeElement !== view) a.restored = true;
    }
    checkHidden();
  };

  /** 지킴 중인 칸이 돌려줄 자리 — 꼬리가 지난 것은 지킴이 아니다(숨은 창에선 정리 타이머가 늦게 돈다). */
  const armedPrevOf = (el: FocusEl): FocusEl | null | undefined => {
    const a = armed.get(el);
    if (!a || (a.busy === 0 && env.now() > a.until)) return undefined;
    return a.prev;
  };
  const plan = (view: FocusEl): 'owned' | { prev: FocusEl | null } => {
    const p = guardPlan(env.doc.activeElement, view, env.doc.body, armedPrevOf);
    //  (#6106) 안 보이는 웹 칸은 사람이 쥔 칸이 아니다(누를 수 없다) — 남아 있던 초점이라도 사람이 마지막에 있던 자리를 지킨다.
    if (p === 'owned' && isHiddenView(view)) return { prev: usable(lastHuman) ? lastHuman : null };
    return p;
  };

  const settle = async (view: FocusEl, wait: (ms: number) => Promise<void>): Promise<number> => {
    const p = plan(view);
    if (p === 'owned' || !isTextEntry(p.prev)) return 0;
    const t0 = env.now();
    while (env.now() - lastKeyAt < TYPING_LULL_MS && env.now() - t0 < TYPING_WAIT_MAX_MS) await wait(TYPING_POLL_MS);
    return env.now() - t0;
  };

  /** (#6540) AI 웹 칸인가 — 붙드는 그 칸이거나 viewOf 가 아는 웹 칸. 셸의 다른 액자(터미널 등)는 셸 칸이다. */
  const isPaneOf = (view: FocusEl) => (el: FocusEl): boolean => el === view || (!!env.viewOf && env.viewOf(el) !== null);
  /** (#6540) 붙들기를 시작할 때 지킬 셸 자리 — BODY 면 없음. 숨은 웹 칸 · 누르기 지킴 중인 웹 칸이 쥔 초점은 사람 것이 아니라 그 칸이 돌려줄 자리. */
  const holdPrev = (): FocusEl | null => {
    const a = env.doc.activeElement;
    if (!a || a === env.doc.body) return null;
    const p = armedPrevOf(a);
    if (p !== undefined) return p;
    if (isHiddenView(a)) return usable(lastHuman) ? lastHuman : null;
    return a;
  };
  /**
   * (#6540) 붙들기의 «돌려줄 자리» 를 볼 때마다 다시 푼다 — 그 사이 그 자리가 숨은 웹 칸이 됐거나(#6106) 누르기 지킴이 걸린 웹 칸이면,
   *  그 규칙들이 보는 사람 자리로. 두 지킴이 서로 다른 자리로 초점을 되돌리면 끝없이 주고받는다.
   */
  const resolvePrev = (p: FocusEl | null): FocusEl | null => {
    if (!p) return null;
    const a = armedPrevOf(p);
    if (a !== undefined) return a;
    if (isHiddenView(p)) return usable(lastHuman) && lastHuman !== p ? lastHuman : null;
    return p;
  };
  /**
   * (#6540) 붙드는 칸마다 셸 초점을 본다 — 꼬리가 지났거나 사람이 셸에서 초점 · 스크롤을 옮길 입력을 했으면 그 붙들기는 끝낸다.
   *  Tab 이 셸 칸으로 초점을 옮겼으면 초점을 되돌리고, 그 칸을 보이게 굴린 조상 스크롤도 굴리기 전 자리로 되돌린다 — **되돌린 그 박자에만**
   *  (Chromium 은 focusin 보다 먼저 굴린다 — 실측). 그 뒤의 박자에 다시 되돌리면 그새 사람 · 앱이 굴린 스크롤까지 되돌린다.
   *  되돌리기 · 놓기가 MAX_HOLD_ACTS 를 넘으면 다른 무엇이 계속 초점을 옮기는 것이다 — 다투지 않고 손을 뗀다.
   */
  const checkHolds = (): void => {
    const t = env.now();
    for (const [view, h] of holds) {
      if ((h.busy === 0 && t > h.until) || lastHumanMoveAt >= h.since) { holds.delete(view); continue; }
      const active = env.doc.activeElement;
      const prev = resolvePrev(h.prev);
      const act = holdAction(active, prev, env.doc.body, isPaneOf(view));
      if (act === 'none') continue;
      if (++h.acts > MAX_HOLD_ACTS) { holds.delete(view); continue; }
      //  옮겨 간 셸 칸이 새로 생겼으면 그 칸 조상의 «굴리기 전» 자리를 뜬다(같은 칸으로 또 옮겨 왔으면 처음 뜬 자리를 그대로 쓴다).
      if (active && active !== env.doc.body && active !== h.moved && env.scroll) {
        h.moved = active;
        try { h.mark = env.scroll.mark(active); } catch { h.mark = undefined; }
      }
      if (act === 'restore') { try { prev!.focus!({ preventScroll: true }); } catch { /* 자리가 사라지는 중 */ } }
      else { try { active?.blur?.(); } catch { /* noop */ } }
      if (h.mark !== undefined && env.scroll) { try { env.scroll.undo(h.mark); } catch { /* 칸이 사라지는 중 */ } }
    }
  };

  return {
    install(): void {
      if (installed) return;
      installed = true;
      const typed = (): void => { lastKeyAt = env.now(); };
      for (const ty of ['compositionstart', 'compositionupdate', 'compositionend']) env.doc.addEventListener(ty, typed, true);
      //  (#6540) 사람의 키 — Tab · Esc · ⌘/Ctrl/Alt 조합은 초점을 옮길 수 있다(앱 단축키가 다른 칸을 열고, Esc 는 창을 닫는다).
      //   Enter · Space · 화살표 · PageUp/Down · Home/End 는 글 칸 밖에서만 — 단추를 누르거나(창이 열리며 그 칸으로 초점) 셸을 굴린다.
      //   글 칸에서는 글자 · 커서 움직임이라 초점 · 스크롤을 안 옮긴다(이것까지 «사람이 옮김» 으로 보면 사람이 치는 동안 붙들기가 풀려
      //   고치려던 일이 그대로 난다).
      env.doc.addEventListener('keydown', (ev?: GuardEvent) => {
        typed();
        if (!ev) return;
        const k = ev.key;
        if (k === 'Tab' || k === 'Escape' || ev.ctrlKey || ev.metaKey || ev.altKey
          || (k !== undefined && OUTSIDE_TEXT_MOVE_KEYS.has(k) && !isTextEntry(env.doc.activeElement))) lastHumanMoveAt = env.now();
      }, true);
      //  (#6540) 사람의 누르기 · 휠 — AI 의 누르기 · 휠은 게스트로만 가서 셸 문서에 사건이 오지 않는다(실측).
      const moved = (): void => { lastHumanMoveAt = env.now(); };
      for (const ty of ['pointerdown', 'mousedown', 'wheel', 'touchstart']) env.doc.addEventListener(ty, moved, true);
      //  웹 칸이 초점을 쥐는 순간 — 보통은 webview 의 focus(→ 문서 focusin)가 오지만, 게스트에 초점 흉내(Emulation.setFocusEmulationEnabled)가
      //   걸려 있으면 그 사건이 안 온다(실측). 그때도 사람 자리의 focusout 은 오므로 거기서 한 박자 뒤에 본다(그 순간엔 아직 바뀌기 전이다).
      //  (#6540) 붙들기를 먼저 본다 — AI 의 Tab 이 옮긴 셸 칸을 «사람이 머문 자리»(lastHuman)로 적지 않게.
      noteHuman();
      env.doc.addEventListener('focusin', () => { if (holds.size) checkHolds(); noteHuman(); if (armed.size) check(); else checkHidden(); }, true);
      env.doc.addEventListener('focusout', () => {
        if (holds.size) env.later(checkHolds, 0);
        if (armed.size) env.later(check, 0);
        //  (#6106) 숨은 웹 칸은 지킴 밖에서도 본다 — 초점 흉내가 걸린 게스트는 webview 의 focus 사건 없이 사람 자리의 focusout 만 준다.
        else if (env.viewOf) { env.later(checkHidden, 0); env.later(checkHidden, 50); }
      }, true);
    },

    settle,

    async holdFocus<T>(view: FocusEl, fn: () => Promise<T>): Promise<T> {
      try { env.scroll?.prime(); } catch { /* 스크롤은 보탬이다 — 못 적어도 초점은 지킨다 */ }
      let h = holds.get(view);
      if (!h) { h = { prev: holdPrev(), since: env.now(), until: Number.POSITIVE_INFINITY, busy: 0, moved: null, mark: undefined, acts: 0 }; holds.set(view, h); }
      else if (h.busy === 0) { h.prev = holdPrev(); h.since = env.now(); h.moved = null; h.mark = undefined; h.acts = 0; }
      h.busy++;
      h.until = Number.POSITIVE_INFINITY;
      const mine = h;
      try {
        return await fn();
      } finally {
        mine.busy--;
        if (mine.busy === 0) mine.until = env.now() + FOCUS_TAIL_MS;
        checkHolds();
        env.later(checkHolds, 50);
        env.later(checkHolds, FOCUS_TAIL_MS + 20);
      }
    },

    async press<T>(view: FocusEl, fn: () => Promise<T>, wait: (ms: number) => Promise<void>): Promise<{ value: T; waitedMs: number }> {
      const waitedMs = await settle(view, wait);
      const p = plan(view);   // 기다리는 동안 사람이 다른 데(또는 이 웹 칸)를 눌렀을 수 있다 — 기다린 뒤의 자리로 정한다
      if (p === 'owned') return { value: await fn(), waitedMs };
      let a = armed.get(view);
      if (!a) { a = { prev: p.prev, until: Number.POSITIVE_INFINITY, busy: 0, restored: false }; armed.set(view, a); }
      else if (a.busy === 0) a.prev = p.prev;
      a.restored = false;
      a.busy++;
      a.until = Number.POSITIVE_INFINITY;
      const mine = a;
      try {
        return { value: await fn(), waitedMs };
      } finally {
        mine.busy--;
        if (mine.busy === 0) mine.until = env.now() + FOCUS_TAIL_MS;
        check();
        env.later(check, 50);
        env.later(check, FOCUS_TAIL_MS + 20);
      }
    },

    handoff(view): void {
      // #7099 이미 돌려준 초점을 사람이 곧바로 다시 잡으면 그대로 둔다.
      // 아직 진행 중이거나 초점 이동이 늦게 오는 클릭과 숨은 탭은 계속 지킨다.
      const a = armed.get(view);
      if (a && !a.busy && a.restored) armed.delete(view);
    },

    check,
  };
}
