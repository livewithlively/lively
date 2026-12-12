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
//  DOM 없이 시험한다(scripts/browser-focus-guard.test.mjs) — 문서·요소·시계·타이머를 주입받는다.

/** AI 가 손을 뗀 뒤에도 지키는 시간 — 게스트가 누르기를 처리해 초점을 옮기는 것은 보낸 뒤 조금 늦게 올 수 있다. */
export const FOCUS_TAIL_MS = 300;
/** «지금 치는 중» 의 기준 — 마지막 키가 이보다 가까우면 누르기를 미룬다. */
export const TYPING_LULL_MS = 800;
/** 누르기를 미루는 최대 시간 — 쉬지 않고 쳐도 AI 가 영영 멈추지는 않게. */
export const TYPING_WAIT_MAX_MS = 4_000;
/** 미루는 동안 다시 보는 간격. */
export const TYPING_POLL_MS = 100;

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

export interface FocusGuardEnv {
  doc: {
    readonly activeElement: FocusEl | null;
    readonly body: FocusEl | null;
    addEventListener: (type: string, fn: () => void, capture?: boolean) => void;
  };
  now: () => number;
  later: (fn: () => void, ms: number) => void;
  /**
   * (#6106) el 이 AI 웹 칸이면 지금 사람에게 보이는지 — 'shown' · 'hidden', 웹 칸이 아니면 null.
   *  안 보이는 칸('hidden')이 쥔 초점은 언제든 사람 자리로 돌려준다. 주지 않으면 이 규칙은 꺼진다(종전 동작).
   */
  viewOf?: (el: FocusEl) => 'shown' | 'hidden' | null;
}

const TEXT_INPUT = new Set(['text', 'search', 'email', 'url', 'tel', 'password', 'number', '']);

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

interface Armed { prev: FocusEl | null; until: number; busy: number }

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
  /** 지금 지키는 웹 칸들을 한 번 본다(시험·사건 처리기). */
  check: () => void;
}

export function createFocusGuard(env: FocusGuardEnv): FocusGuard {
  const armed = new Map<FocusEl, Armed>();
  let lastKeyAt = Number.NEGATIVE_INFINITY;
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

  return {
    install(): void {
      if (installed) return;
      installed = true;
      const typed = (): void => { lastKeyAt = env.now(); };
      for (const ty of ['keydown', 'compositionstart', 'compositionupdate', 'compositionend']) env.doc.addEventListener(ty, typed, true);
      //  웹 칸이 초점을 쥐는 순간 — 보통은 webview 의 focus(→ 문서 focusin)가 오지만, 게스트에 초점 흉내(Emulation.setFocusEmulationEnabled)가
      //   걸려 있으면 그 사건이 안 온다(실측). 그때도 사람 자리의 focusout 은 오므로 거기서 한 박자 뒤에 본다(그 순간엔 아직 바뀌기 전이다).
      noteHuman();
      env.doc.addEventListener('focusin', () => { noteHuman(); if (armed.size) check(); else checkHidden(); }, true);
      env.doc.addEventListener('focusout', () => {
        if (armed.size) env.later(check, 0);
        //  (#6106) 숨은 웹 칸은 지킴 밖에서도 본다 — 초점 흉내가 걸린 게스트는 webview 의 focus 사건 없이 사람 자리의 focusout 만 준다.
        else if (env.viewOf) { env.later(checkHidden, 0); env.later(checkHidden, 50); }
      }, true);
    },

    settle,

    async press<T>(view: FocusEl, fn: () => Promise<T>, wait: (ms: number) => Promise<void>): Promise<{ value: T; waitedMs: number }> {
      const waitedMs = await settle(view, wait);
      const p = plan(view);   // 기다리는 동안 사람이 다른 데(또는 이 웹 칸)를 눌렀을 수 있다 — 기다린 뒤의 자리로 정한다
      if (p === 'owned') return { value: await fn(), waitedMs };
      let a = armed.get(view);
      if (!a) { a = { prev: p.prev, until: Number.POSITIVE_INFINITY, busy: 0 }; armed.set(view, a); }
      else if (a.busy === 0) a.prev = p.prev;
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

    check,
  };
}
