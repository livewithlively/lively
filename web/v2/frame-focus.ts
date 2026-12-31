// 셸에서 액자(iframe)가 사라진 뒤 웹 칸에 글이 안 들어가던 것 (#6721)
//
//  신고(2026-12-22): 데스크톱 [웹] 탭의 글 칸을 눌러 커서가 보이는데도 한글 · 영문이 모두 안 들어간다. 메시지 칸을 눌렀다 돌아와도 그대로다.
//
//  왜 — 사람의 키가 어느 화면으로 갈지는 브라우저 쪽(Chromium 메인 프로세스)이 «초점을 쥔 프레임» 으로 정한다. 셸 안의 액자(터미널 · 파일 보기)가
//   초점을 쥔 채 사라지면 그 기록이 **비어 버린다**(FrameTree::FrameRemoved). 비어 있으면 웹 칸을 눌렀을 때
//   WebContentsImpl::GetFocusedRenderWidgetHost 가 «누른 그 칸이 이미 초점이다» 로 답해(초점 프레임이 없으면 받은 위젯을 그대로 돌려준다)
//   초점을 웹 칸으로 넘기는 일(FocusOwningWebContents)을 건너뛴다. 그 뒤의 키는 셸로 간다 — 웹 칸 안의 커서 · 마우스는 멀쩡하다.
//   웹 칸에서 곧바로 그 액자를 눌렀던 경우에는 렌더러가 «셸이 이미 초점» 으로 알고 있어 메시지 칸을 눌러도 새로 알리지 않는다 — 그래서
//   메시지 칸을 오가도 안 풀린다(Electron 43.10.0 실측 · desktop/tools/key-probe 의 frame-gone · frame-gone-back 칸).
//
//  무엇을 하나 — 액자가 사라지면 빈 액자에 초점을 잠깐 줬다 원래 자리로 돌린다. 렌더러의 초점 프레임이 «액자 → 셸» 로 실제로 바뀌므로
//   브라우저 쪽에 다시 알려진다. 셸 요소에 focus 만 주는 것으로는 안 풀리는 판이 있다(위 — 렌더러가 바뀐 것이 없다고 본다).
//
//  지킬 것
//   · 사람이 글 칸에서 치는 중(마지막 키 · 조합에서 TYPING_LULL_MS)이거나 한글을 조합 중이면 기다린다 — 초점을 옮기면 조합이 끊긴다.
//     글 칸이 아니면 기다리지 않는다 — 끊길 글이 없고, 기다리는 동안 누른 웹 칸에는 글이 안 들어간다(맥 실측 frame-gone-late).
//   · 고르기 목록(select 등)이 펼쳐져 있으면 기다린다 — 초점을 잃으면 목록이 닫힌다.
//   · 초점이 웹 칸이나 다른 액자에 있으면 아무것도 안 한다 — 그쪽이 초점 기록을 쥐고 있고, 옮기면 사람이 치던 글을 뺏는다.
//   · window.focus() 를 쓰지 않는다 — 사람이 다른 앱을 쓰는 중이면 이 창이 앞으로 나올 수 있다. 요소의 focus 만 쓴다.
//   · 이 오감은 앱의 다른 코드에 안 보이게 한다(창 blur 로 닫히는 메뉴 · 창 focus 로 «사람이 만졌다» 를 적는 자리가 있다).
//    입력칸은 초점을 잃을 때 change 도 낸다 — 쓰다 만 값이 확정되지 않게 막아 두었다가, 사람이 정말 그 칸을 떠날 때 낸다.
//    창에 난 focus · blur 는 캡처 여부와 관계없이 등록 순서로 불린다 — 그래서 부팅 맨 앞에서 건다(main.ts bootV2).
import { type FocusEl, TYPING_LULL_MS, isTextEntry } from './browser-focus-guard.js';

/** 기다리는 동안 다시 보는 간격. */
export const RESYNC_POLL_MS = 200;

export interface FrameFocusEnv {
  active: () => FocusEl | null;
  now: () => number;
  later: (fn: () => void, ms: number) => void;
  /** 이 요소의 고르기 목록이 펼쳐져 있나. */
  picking: (el: FocusEl) => boolean;
  /** 초점 프레임을 셸로 다시 알린다 — 끝나면 초점은 원래 자리다. */
  resync: () => void;
}
export interface FrameFocus {
  /** 셸에서 액자가 사라졌다(옮긴 것도 — 옮기면 그 안의 문서가 새로 선다). */
  gone: () => void;
  /** 사람이 셸에서 키를 쳤다. */
  typed: () => void;
  /** 글 조합이 시작됐다 / 끝났다(null). */
  composing: (at: FocusEl | null) => void;
}

/** 다른 문서를 품은 요소 — 초점이 여기 있으면 브라우저의 초점 기록도 그 문서의 것이다. */
const HOLDS_DOC = new Set(['IFRAME', 'WEBVIEW']);

export function createFrameFocus(env: FrameFocusEnv): FrameFocus {
  let pending = false;
  let waiting = false;
  let lastKeyAt = Number.NEGATIVE_INFINITY;
  let composingAt: FocusEl | null = null;

  const run = (): void => {
    if (!pending) return;
    const a = env.active();
    if (a && HOLDS_DOC.has(String(a.tagName || '').toUpperCase())) { pending = false; return; }
    //  조합하던 칸이 초점을 잃었거나 사라졌으면 조합도 끝난 것이다(칸이 통째로 지워지면 compositionend 가 문서까지 안 온다).
    const busy = (composingAt !== null && composingAt === a) || (isTextEntry(a) && env.now() - lastKeyAt < TYPING_LULL_MS) || (a !== null && env.picking(a));
    if (!busy) { pending = false; env.resync(); return; }
    if (waiting) return;
    waiting = true;
    env.later(() => { waiting = false; run(); }, RESYNC_POLL_MS);
  };

  return {
    gone(): void { pending = true; run(); },
    typed(): void { lastKeyAt = env.now(); },
    composing(at): void { composingAt = at; },
  };
}

/** `:open` 을 모르는 판(크롬 133 앞)에서는 안 펼친 것으로 본다. */
const isOpen = (el: Element): boolean => { try { return el.matches(':open'); } catch { return false; } };

let installed = false;

// #7099 안쪽 문서나 섀도 DOM에서 초점이 있던 iframe을 없애면 아래 MutationObserver에는 보이지 않는다.
// 이때 셸은 blur를 받고 다른 문서로 넘어간 뒤 focus 없이 BODY로 돌아온다. 웹 칸을 눌러도 그대로다.
// 문서가 닫힐 때와 웹 칸을 배치할 때 확인한다. 앱 전환만으로는 복구를 시작하지 않는다.
let childFocus: FrameFocus | null = null;
export function checkFrameFocus(): void {
  if (!childFocus || document.activeElement !== document.body || document.hasFocus()) return;
  const lost = childFocus;
  childFocus = null;
  lost.gone();
}

/** 이 창의 셸 문서에 건다 — 웹 칸을 띄울 수 있는 데스크톱 앱 창에서 한 번. */
export function installFrameFocus(): void {
  if (installed) return;
  installed = true;
  let own: HTMLIFrameElement | null = null;   // 되맞추느라 세운 빈 액자 — 이것이 사라진 것은 세지 않는다
  let quiet = false;
  for (const ty of ['focus', 'blur', 'focusin', 'focusout']) {
    window.addEventListener(ty, (ev) => { if (quiet) ev.stopImmediatePropagation(); }, true);
  }
  //  되맞추느라 난 change 는 막고 그 칸에 «빚» 으로 적는다. 크롬은 그때 값을 확정된 것으로 치므로, 사람이 더 고치지 않고 떠나면 다시 안 낸다 —
  //   그래서 떠날 때(blur) · 한 줄 칸에서 Enter 를 칠 때 우리가 낸다. 더 고쳤으면 크롬이 스스로 낸다(그러면 빚은 없어진다).
  let owed: EventTarget | null = null;
  const pay = (at: EventTarget | null): void => {
    if (!owed || at !== owed) return;
    const el = owed;
    owed = null;
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  window.addEventListener('change', (ev) => {
    if (quiet) { ev.stopImmediatePropagation(); owed = ev.target; } else if (ev.target === owed) owed = null;
  }, true);
  window.addEventListener('blur', (ev) => { if (!quiet) pay(ev.target); }, true);
  window.addEventListener('keypress', (ev) => { if (ev.key === 'Enter' && ev.target instanceof HTMLInputElement) pay(ev.target); }, true);

  const resync = (): void => {
    childFocus = null;
    const back = document.activeElement as HTMLElement | null;
    const f = document.createElement('iframe');
    f.tabIndex = -1;
    f.setAttribute('aria-hidden', 'true');
    f.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;border:0;opacity:0;pointer-events:none';
    own = f;
    quiet = true;
    try {
      //  모달 창이 떠 있으면 그 밖의 요소는 초점을 못 받는다 — 맨 위 모달 안에 세운다. 여럿이면 어느 것이 맨 위인지 문서 순서로는 모르니 되는 곳을 찾는다.
      const modals = Array.from(document.querySelectorAll('dialog:modal')).reverse();
      for (const host of [...modals, document.body]) {
        host.append(f);
        f.focus({ preventScroll: true });
        if (document.activeElement === f) break;
      }
      if (back && back !== document.body && back.isConnected) back.focus({ preventScroll: true });
      if (document.activeElement === f) f.blur();
    } finally {
      f.remove();
      quiet = false;
    }
  };

  const ff = createFrameFocus({
    active: () => document.activeElement,
    now: () => performance.now(),
    later: (fn, ms) => { window.setTimeout(fn, ms); },
    picking: (el) => (el instanceof HTMLSelectElement || el instanceof HTMLInputElement) && isOpen(el),
    resync,
  });
  // 셸 창의 blur 시점에도 문서 트리가 초점을 가졌다면 안쪽 문서로 넘어갔다.
  // 외부 앱이나 웹 칸으로 넘어갈 때는 hasFocus()가 false다.
  // 같은 출처의 안쪽 문서가 닫히면 다음 화면 갱신을 기다리지 않는다. 다른 출처는 읽지 않는다.
  const leaving = (): void => { window.setTimeout(checkFrameFocus, 0); };
  const watchChild = (): void => {
    if (!childFocus) return;
    let el = document.activeElement;
    while (el) {
      if (el.shadowRoot?.activeElement) { el = el.shadowRoot.activeElement; continue; }
      if (el.tagName !== 'IFRAME') break;
      const doc = (el as HTMLIFrameElement).contentDocument;
      doc?.defaultView?.addEventListener('pagehide', leaving, { once: true });
      el = doc?.activeElement ?? null;
    }
  };
  window.addEventListener('blur', () => {
    childFocus = document.hasFocus() ? ff : null;
    if (childFocus) window.setTimeout(watchChild, 0);
  });
  window.addEventListener('focus', () => { childFocus = null; });
  document.addEventListener('keydown', () => ff.typed(), true);
  document.addEventListener('compositionstart', () => ff.composing(document.activeElement), true);
  document.addEventListener('compositionupdate', () => ff.typed(), true);
  document.addEventListener('compositionend', () => { ff.composing(null); ff.typed(); }, true);

  const hasFrame = (n: Node): boolean => n !== own && n instanceof Element && (n.tagName === 'IFRAME' || !!n.querySelector('iframe'));
  new MutationObserver((recs) => {
    for (const r of recs) for (const n of Array.from(r.removedNodes)) if (hasFrame(n)) { ff.gone(); return; }
  }).observe(document, { childList: true, subtree: true });
}
