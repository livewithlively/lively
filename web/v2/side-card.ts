// v2/side-card.ts: 우측 사이드바가 화면을 다 차지하면 세션이 카드가 된다 (#3870, 원준 2026-09-27)
//
//  ── 무엇을 하나 ──
//  세션과 사이드바 사이의 손잡이를 세션 쪽 끝까지 끌면, 세션 열이 최소 폭(360px)에서 멈춘 뒤에도 손잡이는 손을
//  따라간다. 그 구간이 카드 전환 구간이다. 구간의 30% 를 넘겨 손을 놓으면 사이드바가 격자 전체를 차지하고
//  세션은 그 위에 놓인 카드가 된다. 카드는 머리줄을 끌어 옮기고, 가장자리를 끌어 크기를 바꾼다. 자리와 크기는
//  브라우저에 적어 사람마다 자기 크기로 쓴다.
//
//  ── ⚠ 지키는 제약: 세션 화면은 iframe 이다 ──
//  iframe 은 부모가 바뀌면 다시 로드된다(v2/side-swap.ts 머리말). 그래서 세션 열(.pn-col)을 옮겨 붙이지 않는다.
//  같은 요소를 격자 안에서 position: absolute 로 놓고 자리와 크기만 바꾼다. scale 로 줄이지도 않는다. 터미널
//  글자가 찌그러진다. 크기가 바뀌면 터미널이 스스로 다시 맞춘다.
//
//  ── 끄는 방향 ──
//  평소엔 세션이 왼쪽이라 왼쪽 끝까지, 자리바꿈 뒤엔 세션이 오른쪽이라 오른쪽 끝까지 끈다. 손잡이의 부호는
//  panes.ts 가 이미 자리(sw-left)에 맞춰 뒤집으므로, 여기서는 «상한을 넘겨 끈 거리» 만 받는다.
//
//  ── 움직임 ──
//  끄는 동안: 사이드바가 세션 위를 덮고 세션은 흐려진다(--cm-over, --cm-p 두 변수를 CSS 가 읽는다).
//  놓을 때: 사이드바가 끝까지 덮은 뒤 카드가 제자리에서 28px 아래부터 올라오며 나타난다.
//  되돌릴 때: 카드가 사라지고, 사이드바가 **기본 폭(SIDE_DEF)** 까지 물러나며 세션 열이 가운데에서 또렷해진다.
//   작은 카드를 키우려는 사람은 세션을 크게 보려는 것이라 상한(세션 최소 폭)이 아니라 처음 열 때의 배치로 돌린다(원준 2026-09-30).
//
//  ── 비침(원준 2026-09-30) ──
//  카드는 쉬는 동안 비친다: 바탕을 반쯤 비우고 뒤(사이드바)를 흐린다(CSS). 터미널 바탕도 비워야 뒤가 보이므로
//  카드인 동안 터미널 액자에 «glass» 를 보낸다(terminal.ts 가 xterm 바탕을 투명으로 바꾼다).
//  또렷해지는 것은 둘뿐이다 — 마우스가 카드 위에 있다(CSS :hover) · 사람이 카드를 골랐다(누름·초점 = 격자의 cm-live).
//  세션이 답을 기다려도 사람이 사이드바를 골랐으면 비친다. 무엇을 보고 있는지는 사람이 고른 칸이 정한다.
//  비친 카드에서 사이드바를 한 번 더 누르면 알약으로 접는다(원준 2026-10-11). 최소화는 언제나 가장 작은 폭(PILL_W)이다.
import { el } from '../core.js';
import { MOBILE_MQ } from './mobile.js';
import { pnIcon } from './panes-kit.js';
import { SESSION_INPUT_EVENT } from './sess-input.js';   // 세션 입력칸에 글이 들어왔다(잎 모듈)
import {
  PILL_W, SIDE_DEF, type Box, type CardAnchor, type CardEdge, type CardRect, anchorFromRect, defaultAnchor, defaultCardSize, liftAbove,
  moveCard, overProgress, overZone, parsePrefs, rectFromAnchor, resizeCard, shouldCommit, sideCap,
} from '../lib/side-card-geom.js';
import { isLive, nextPicked } from '../lib/side-card-live.js';   // 또렷 · 비침의 판정(순수 함수)

//  사람이 옮긴 자리 · 바꾼 크기(lib parsePrefs). 브라우저마다(사람마다) 하나다. 최소화 · 고름은 여기 적지 않는다 — 셸이 세션마다
//   적는다(onState → restore, 2026-10-10). 손잡이를 끌어 카드가 되면 늘 펼친 카드다.
//  ⚠ 3 판(2026-10-09)부터 자리를 «가장 가까운 모서리 + 거리» 로 적고 옮김 · 바꿈을 따로 기억한다. 그 전 키(…card2)는
//   r · b 와 접힘을 한 덩이로 적어서, 한 번 접기만 눌러도 기본 자리가 «옮긴 자리» 로 굳었다 — 읽지 않는다.
const KEY_CARD = 'lively_v2_side_card4';
//  ⚠ 4 = 기본 크기를 줄인 판(2026-10-11). 3 의 «바꾼 크기» 는 버린다 — 그 크기는 대개 10-09 판에서 알약 폭을 넓히다 카드 폭까지
//   커진 것이라(그때는 알약 폭 = 카드 폭) 새 기본 크기가 안 보였다. «옮긴 자리» · 세션 쪽은 이어 받는다.
const KEY_CARD_OLD = 'lively_v2_side_card3';
/** 알약(최소화한 카드)을 한 번 누르면 편다 — 두 번 누르기(크게)와 섞이지 않게 이만큼 기다린다. */
const PILL_CLICK_MS = 220;
/** 곁칸 «누름» 의 허용 흔들림 — 이보다 멀리 끌고 놓으면 끌기 · 글자 고르기다(최소화하지 않는다). */
const SIDE_PRESS_PX = 6;
/** 카드가 다 뜬 뒤 또렷하게 보여 주는 시간. 그 뒤 사람이 카드를 고르지 않았으면 비친다. */
const ENTER_LIVE_MS = 1200;
const EDGES: CardEdge[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];

export interface SideCardHost {
  body: HTMLElement;        // .pn-body 격자
  colMain: HTMLElement;     // 세션 열. 카드가 되는 요소다
  sidePane: HTMLElement;    // 우측 사이드바
  sideOn: () => boolean;    // 사이드바가 펴져 있나
  /** 사이드바 폭을 상한으로 맞춘다. persist 가 참이면 이 세션의 폭으로 적는다. 세션에 들어올 때는 화면만 맞춘다. */
  setSideW: (px: number, persist: boolean) => void;
  /** 카드가 되거나 풀릴 때. 셸이 이 세션의 것으로 적는다. */
  onChange?: (card: boolean) => void;
  /** 사이드바가 상한 폭일 때의 자리를 조용히 정한다(자리바꿈 판정, 움직임과 안내 없음). 카드가 된 직후와 돌아오기 직전에 부른다. */
  settle?: (sideW: number) => void;
  /** 세션이 열로 돌아온 직후. */
  onLeft?: () => void;
  /** 세션 열이 지금 격자의 왼쪽에 서 있나(자리바꿈 전이면 참). 카드가 처음 뜨는 모서리를 고른다 — 세션이 줄어든 쪽. */
  sessionLeft?: () => boolean;
  /** 카드의 최소화 · 고름(카드를 골랐나 = 불투명)이 바뀌었을 때. 셸이 이 세션의 것으로 적는다 — 새로고침 · 세션 전환 뒤
   *  restore 로 되돌려 준다(원준 2026-10-10 «새로고침하면 상태가 계속 달라짐»). */
  onState?: (s: CardState) => void;
}
/** 세션마다 적어 두는 카드 상태. fold = 최소화(알약) · pick = 사람이 카드를 골랐나(불투명 · 터미널 초점). */
export interface CardState { fold: boolean; pick: boolean }

export interface SideCardHandle {
  active: () => boolean;
  /** 끄는 중. 상한을 넘긴 거리(px, 0 이상). */
  onOver: (overPx: number) => void;
  /** 손을 놓았다. 카드 전환 구간에서 놓았으면 true. 덜 넘겨 놓았으면(카드가 안 된다) 사이드바가 상한으로 물러난 **뒤**
   *  `back` 을 부른다 — 셸은 거기서 자리바꿈을 판정하고 폭을 적는다. 세션 열이 최소 폭에 닿고 손이 조금이라도 더 가면
   *  이 구간이라, 여기서 판정을 건너뛰면 자리바꿈이 사라진다(원준 2026-10-01 «세션이 30% 로 작아져도 좌우가 안 바뀐다»). */
  onRelease: (back?: () => void) => boolean;
  /** 세션에 들어올 때. 움직임 없이 그 세션의 상태를 입힌다. st = 그 세션에 적어 둔 최소화 · 고름(없으면 펼침 · 고름). */
  restore: (card: boolean, st?: Partial<CardState>) => void;
  /** 사이드바 여닫기 · 폭 문턱이 바뀐 뒤 다시 그린다. */
  sync: () => void;
  /** 세션을 열로 되돌린다. */
  leave: () => void;
  destroy: () => void;
}

const reduceMotion = (): boolean => {
  try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (_) { return false; }
};
const narrow = (): boolean => { try { return window.matchMedia(MOBILE_MQ).matches; } catch (_) { return false; } };

// cubic-bezier(.2,.8,.2,1) 과 (0,0,.2,1). 변수 값을 프레임마다 적어야 해서 CSS transition 대신 직접 센다.
const bez = (x1: number, y1: number, x2: number, y2: number) => {
  const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx, cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
  const fx = (t: number) => ((ax * t + bx) * t + cx) * t, fy = (t: number) => ((ay * t + by) * t + cy) * t, dfx = (t: number) => (3 * ax * t + 2 * bx) * t + cx;
  return (x: number): number => {
    if (x <= 0) return 0; if (x >= 1) return 1;
    let t = x;
    for (let i = 0; i < 8; i++) { const d = fx(t) - x, s = dfx(t); if (Math.abs(d) < 1e-5 || !s) break; t -= d / s; }
    return fy(t);
  };
};
const EASE = bez(.2, .8, .2, 1), OUT = bez(0, 0, .2, 1);

/** alive 가 거짓이 되면 그 자리에서 멈춘다(마지막 프레임을 그리지 않는다). 세션이 바뀌었거나 화면이 걷힌 뒤다. */
function tween(ms: number, ease: (x: number) => number, fn: (t: number) => void, alive: () => boolean): Promise<void> {
  return new Promise((res) => {
    if (!alive()) { res(); return; }
    if (reduceMotion() || ms <= 0) { fn(1); res(); return; }
    const t0 = performance.now();
    const step = (now: number): void => {
      if (!alive()) { res(); return; }
      const x = Math.max(0, Math.min(1, (now - t0) / ms));
      fn(ease(x));
      if (x < 1) requestAnimationFrame(step); else res();
    };
    requestAnimationFrame(step);
  });
}

export function mountSideCard(h: SideCardHost): SideCardHandle {
  const { body, colMain } = h;
  let on = false;           // 이 세션이 카드 상태인가
  let busy = false;         // 움직이는 중(겹쳐 누르지 않게)
  let over = 0;             // 지금 상한을 넘겨 끈 거리
  let dead = false;
  //  움직임의 판 번호. 세션이 바뀌거나(restore) 화면이 걷히면(destroy) 올린다. 움직이던 함수는 기다린 뒤마다
  //  자기 판이 아직 살아 있는지 보고, 아니면 아무것도 적지 않고 끝난다. 안 그러면 움직이는 도중 세션을 바꿨을 때
  //  앞 세션의 «카드가 됐다» 가 새로 연 세션에 적힌다(격리 리뷰 지적, 2026-09-27).
  let gen = 0;
  let stopDrag: (() => void) | null = null;   // 카드를 끌고 있으면 그 끌기를 끝내는 함수
  //  사람이 카드를 골랐나(카드를 눌렀다 · 초점이 카드 안에 있다). 사이드바를 누르면 풀린다. 참이면 비치지 않는다.
  let picked = false;
  //  액자에 마지막으로 알린 «보임:고름» 과 셸에 마지막으로 보고한 «최소화:고름». 바뀐 것만 보낸다(paintLive · report).
  //   ⚠ 여기(마운트 맨 앞)에 둔다 — 아래 함수들이 마운트 끝의 첫 paint() 에서 읽는다.
  let glassKey = '';
  let lastState = '';
  let entering = false;                        // 막 떠오른 참이다(ENTER_LIVE_MS 동안 또렷)
  let enterTimer = 0;
  //  ── 카드의 크기 · 자리 · 접힘 ──
  //  size · anchor 가 null 이면 «사람이 정한 적 없음» 이다 — 그리는 순간의 창 · 격자로 기본값을 다시 센다(창 크기가 바뀌어도
  //  기본 자리는 늘 세션 쪽 사이드바 아래 모서리). 사람이 크기를 바꾸거나 옮기면 그 값을 쥐고 브라우저에 적는다.
  const prefs = ((): ReturnType<typeof parsePrefs> => {
    try {
      const cur = localStorage.getItem(KEY_CARD);
      if (cur !== null) return parsePrefs(cur);
      return { ...parsePrefs(localStorage.getItem(KEY_CARD_OLD)), sized: false, w: 0, h: 0 };
    } catch (_) { return parsePrefs(null); }
  })();
  let size: { w: number; h: number } | null = prefs.sized ? { w: prefs.w, h: prefs.h } : null;
  let anchor: CardAnchor | null = prefs.placed ? { corner: prefs.corner, dx: prefs.dx, dy: prefs.dy } : null;
  let fold = false;                            // 최소화(알약). 셸이 세션마다 적는다(report → onState)
  let pillW: number = PILL_W;                  // 알약 폭 — 최소화할 때마다 가장 작은 폭으로 돌아간다. 적지 않는다
  let sessLeft = prefs.left;                   // 카드가 될 때 세션이 줄어든 쪽(기본 자리를 고른다) · 다시 불러온 카드는 마지막 값

  const bw = (): number => body.clientWidth;
  //  카드가 움직일 수 있는 범위는 **창 전체**다(원준 2026-10-07 «곁칸 안쪽으로 너무 제한적»). 카드는 position: fixed 라
  //   자리(r · b)도 창의 오른쪽 · 아래 가장자리에서 센다. 사이드바 폭 셈(상한 · 전환 구간)은 그대로 격자(bw)로 한다.
  //   격자가 화면에 없으면(다른 탭) 카드도 없다 — 창 크기는 늘 재지므로 판정은 bw() > 0 으로 한다.
  const vw = (): number => document.documentElement.clientWidth || window.innerWidth;
  const vh = (): number => document.documentElement.clientHeight || window.innerHeight;
  //  이 칸 셸이 화면에 없을 수 있다(다른 탭을 보고 있다). 그때 격자 폭은 0 이고, 0 으로 센 상한은 뜻이 없다.
  //  폭을 못 재면 사이드바 폭을 적지 않는다(잴 수 있을 때 다시 맞춘다).
  const capNow = (): number | null => (bw() > 0 ? sideCap(bw()) : null);
  const shown = (): boolean => on && h.sideOn() && !narrow();
  const save = (): void => {
    const v = { w: size?.w ?? 0, h: size?.h ?? 0, sized: !!size, corner: anchor?.corner ?? 'br', dx: anchor?.dx ?? 0, dy: anchor?.dy ?? 0, placed: !!anchor, left: sessLeft };
    try { localStorage.setItem(KEY_CARD, JSON.stringify(v)); } catch (_) { /* 적지 못해도 이번 화면은 된다 */ }
  };

  // ── 끄는 중 예고 ──
  const hint = el('div', { class: 'sw-hint cm-hint', hidden: true }) as HTMLElement;
  // ── 카드 머리줄 오른쪽의 단추 둘: 최소화(접기) · 크게 보기(세션을 가운데로) ──
  //  창 단추의 관례대로 가로줄 = 최소화, 대각선 화살표 = 크게. 접혀 있으면 최소화 단추가 «다시 펴기»(창 그림)가 된다(원준 2026-10-01).
  //  머리줄 두 번 누르기는 «크게» 다 — 작은 카드를 두 번 누르는 사람은 크게 보려는 것이다(종전엔 접기였다).
  const minBtn = el('button', { class: 'cm-ic cm-min-b', type: 'button', onclick: () => setFold(!fold) },
    pnIcon('minus', 'pn-i sm')) as HTMLButtonElement;
  const maxBtn = el('button', { class: 'cm-ic cm-max-b', type: 'button', title: '크게 봅니다. 세션을 가운데로 되돌립니다 (위쪽 막대를 두 번 누르기)', 'aria-label': '세션 크게 보기', onclick: () => leave() },
    pnIcon('expand', 'pn-i sm')) as HTMLButtonElement;
  const ctl = el('div', { class: 'cm-ctl', hidden: true }, minBtn, maxBtn) as HTMLElement;
  // ── 크기 조절 손잡이 여덟 ──
  const grips = EDGES.map((e) => el('div', { class: 'cm-grip cm-grip-' + e, 'data-edge': e, hidden: true, 'aria-hidden': 'true' }) as HTMLElement);
  colMain.append(ctl, ...grips);
  body.append(hint);

  function paintFold(): void {
    minBtn.title = fold ? '다시 폅니다 (알약을 눌러도 펴집니다)' : '최소화합니다. 위쪽 막대만 남습니다';
    minBtn.setAttribute('aria-label', fold ? '카드 다시 펴기' : '카드 최소화');
    minBtn.setAttribute('aria-expanded', String(!fold));
    minBtn.replaceChildren(pnIcon(fold ? 'window' : 'minus', 'pn-i sm'));
  }

  /** 최소화한 카드의 보이는 높이(머리줄 + 테두리) — 자리의 세로 범위를 이 높이로 센다(lib clampCard). 펴 있으면 undefined. */
  const foldH = (): number | undefined => {
    if (!fold) return undefined;
    const head = colMain.querySelector('.sc-head') as HTMLElement | null;
    return (head?.offsetHeight || 42) + 2;
  };
  /** 아래쪽에 떠 있는 막대 — 곁칸 앱 막대(.pn-dock-shelf, 사람이 끌어 옮길 수 있다). 기본 자리는 이것을 덮지 않는다. */
  function obstacles(): Box[] {
    const out: Box[] = [];
    for (const n of Array.from(h.sidePane.querySelectorAll('.pn-dock-shelf')) as HTMLElement[]) {
      const q = n.getBoundingClientRect();
      if (q.width > 0 && q.height > 0) out.push({ left: q.left, top: q.top, right: q.right, bottom: q.bottom });
    }
    return out;
  }
  /** 기본 자리 — 세션 쪽 아래 모서리, 아래 막대와 겹치면 그 위로. w · seenH = 그릴 폭 · 보이는 높이. */
  function defaultPlace(w: number, seenH: number): CardAnchor {
    const g = body.getBoundingClientRect();
    return liftAbove(defaultAnchor(sessLeft, g.left, g.right, vw()), w, seenH, obstacles(), vw(), vh());
  }
  /** 지금 그릴 자리(창 기준 r · b). 사람이 정한 크기 · 자리가 없으면 창 · 격자로 기본값을 센다 — 아래 막대와 겹치면 그 위로. */
  function currentRect(): CardRect {
    const s = size ?? defaultCardSize(vh());
    const fh = foldH();
    //  알약은 알약 폭으로 그린다 — 붙은 모서리 쪽으로 줄어든다(왼쪽 모서리면 왼쪽 가장자리, 오른쪽이면 오른쪽 가장자리가 그대로).
    const w = fold ? pillW : s.w;
    const a = anchor ?? defaultPlace(w, fh ?? s.h);
    return rectFromAnchor(w, s.h, a, vw(), vh(), fh);
  }
  /** 크기를 바꾼 뒤의 자리. 옮긴 적이 없고 자리(붙은 모서리와 거리)가 기본 자리 그대로면 «옮긴 자리» 로 굳히지 않는다 —
   *  폭만 바꿨는데 자리가 사람이 고른 것으로 적히면 막대 피하기 · 세션 쪽 고르기가 거기서 멈춘다(리뷰 2026-10-09). */
  function placeAfterResize(c: CardRect, fh: number | undefined, wasPlaced: boolean): CardAnchor | null {
    const a = anchorFromRect(c, vw(), vh(), fh);
    if (wasPlaced) return a;
    const d = defaultPlace(c.w, fh ?? c.h);
    return a.corner === d.corner && a.dx === d.dx && a.dy === d.dy ? null : a;
  }
  /** 카드의 자리와 크기를 화면에 입힌다. */
  function paintRect(): void {
    if (!(bw() > 0 && vw() > 0 && vh() > 0)) return;
    const c = currentRect();
    //  카드가 사이드바의 왼쪽 절반에 있나 — 뷰어의 배율 단추를 카드 반대쪽 아래에 둔다(CSS cm-card-left).
    //  창이 아니라 사이드바 기준: 창 폭 1116 에서 기본 카드(왼쪽 422)는 창 가운데를 넘지만 사이드바로는 왼쪽이다(프리뷰 실측).
    //  카드가 아닐 때(크게 본 뒤 남은 그리기)는 떼어 둔다.
    const sp = h.sidePane.getBoundingClientRect();
    body.classList.toggle('cm-card-left', shown() && vw() - c.r - c.w / 2 < (sp.left + sp.right) / 2);
    body.style.setProperty('--cm-w', c.w + 'px');
    body.style.setProperty('--cm-h', c.h + 'px');
    body.style.setProperty('--cm-r', c.r + 'px');
    body.style.setProperty('--cm-b', c.b + 'px');
  }

  let wasShown = false;
  function paint(): void {
    const s = shown();
    //  카드가 다시 보이기 시작했다(사이드바를 접었다 폈다 · 좁은 폭에서 넓어졌다). 안 보이는 동안의 누름은 세지 않았으므로
    //  예전 고름을 물려받지 않고 지금 초점으로 다시 정한다(리뷰 지적).
    if (s && !wasShown) picked = focusInCard();
    wasShown = s;
    body.classList.toggle('cm', s);
    body.classList.toggle('cm-fold', s && fold);
    ctl.hidden = !s;
    //  알약(최소화)은 좌우 가장자리로 폭만 바꾼다 — 높이는 머리줄 한 줄이라 위아래 · 모서리 손잡이는 없다.
    for (const g of grips) g.hidden = !s || (fold && g.dataset.edge !== 'e' && g.dataset.edge !== 'w');
    if (s) { paintRect(); paintFold(); } else body.classList.remove('cm-card-left');
    paintLive();
    postGlass();
    syncWatch();
  }

  // ── 비침 · 또렷 ──
  /** 초점이 카드 안에 있나. 터미널 액자에 입력 중이면 이 문서의 activeElement 는 그 액자다. */
  const focusInCard = (): boolean => {
    const a = document.activeElement;
    return !!a && a !== document.body && colMain.contains(a);
  };
  function paintLive(): void {
    body.classList.toggle('cm-live', isLive({ shown: shown(), entering, picked }));
    //  고름이 바뀌면 액자에도 알린다 — 비치는(고르지 않은) 카드의 터미널은 연결될 때 스스로 초점을 가져가지 않는다.
    const k = shown() + ':' + picked;
    if (k !== glassKey) { glassKey = k; postGlass(); }
    report();
  }
  /** 최소화 · 고름이 바뀌었으면 셸에 알린다(카드가 보일 때만 — 안 보이는 동안의 값은 사람이 고른 것이 아니다).
   *  ⚠ 지킬 것: fold · picked 를 바꾸는 곳은 모두 곧바로 paintLive(→ report)를 거친다. 그래야 카드가 보이는 동안 늘
   *   lastState = 지금 값이고, 세션을 바꾸는 순간(셸이 새 세션을 고른 뒤 restore 전) 누가 report 를 불러도 앞 세션의 값을
   *   새 세션 기록에 적지 않는다(같은 값이라 아무것도 안 보낸다). restore 는 되살린 값으로 lastState 를 맞춘다. */
  function report(): void {
    if (dead || !shown()) return;
    const k = fold + ':' + picked;
    if (k === lastState) return;
    lastState = k;
    try { h.onState?.({ fold, pick: picked }); } catch (_) { /* 셸이 못 적어도 화면은 된다 */ }
  }
  /** 액자에 보낼 비침 상태. idle = 비치고 있고 사람이 카드를 고르지 않았다(곁칸을 골랐다). */
  const glassMsg = (): { type: string; cmd: string; on: boolean; idle: boolean } => ({ type: 'lively-term', cmd: 'glass', on: shown(), idle: shown() && !picked });
  /** 카드 안의 터미널 액자에 비침을 켜고 끈다. 액자가 아직 안 떴으면 받지 못하는데, 뜨면 상태를 알려 오므로(onFrameMsg) 그때 다시 보낸다. */
  function postGlass(): void {
    for (const f of Array.from(colMain.querySelectorAll('iframe.sc-term-frame')) as HTMLIFrameElement[]) {
      try { f.contentWindow?.postMessage(glassMsg(), location.origin); } catch (_) { /* 액자가 닫혔다 */ }
    }
  }
  function onFrameMsg(ev: MessageEvent): void {
    const m = ev.data as { type?: string } | null;
    if (ev.origin !== location.origin || !m || m.type !== 'lively-term-status') return;
    for (const f of Array.from(colMain.querySelectorAll('iframe.sc-term-frame')) as HTMLIFrameElement[]) {
      const w = f.contentWindow;
      if (w && w === ev.source) { try { w.postMessage(glassMsg(), location.origin); } catch (_) { /* noop */ } }
    }
  }
  //  사람이 무엇을 골랐나 — 카드 안이면 고름, 사이드바 안이면 풂. 그 밖(카드에서 연 창 · 왼쪽 목록 · 레일)은 그대로 둔다
  //   (카드에서 이름 바꾸기 창을 열었는데 카드가 제 창 뒤에서 비치면 안 된다 — 리뷰 지적).
  //  액자 안을 누르면 이 문서에는 누름이 오지 않고 창 blur 만 온다 — 그때 activeElement 로 가른다.
  function pickFrom(n: Node | null): void {
    if (!n) return;
    picked = nextPicked(picked, colMain.contains(n) ? 'card' : h.sidePane.contains(n) ? 'side' : 'other');
  }
  //  ── 곁칸을 한 번 더 누르면 최소화(원준 2026-10-11 «한 번 밖에 누르면 투명해지잖아. 투명해진 다음에 한 번 더 누르면 최소화») ──
  //   카드가 비친 상태(고르지 않음 · 막 떠오르는 중 아님 · 펼침)일 때 곁칸을 누르면(6px 안에서 놓음) 알약으로 접는다.
  //   또렷할 때 누르면 종전대로 비치기만 한다. 비친 상태인지는 **누르는 순간**(고름을 바꾸기 전)에 잰다.
  //   곁칸 안 액자(웹 칸 · 앱 화면) 안의 누름은 이 문서에 오지 않는다 — 초점 이동만 오는데, 그건 앱이 스스로 옮길 때도 생겨 세지 않는다.
  const seeThrough = (): boolean => shown() && !picked && !entering && !fold;
  let sideDown: { id: number; x: number; y: number; was: boolean } | null = null;
  const onDownCap = (e: PointerEvent): void => {
    sideDown = null;                     // 앞 누름의 놓기를 못 들었어도(카드가 숨은 사이) 남기지 않는다
    if (!shown()) return;
    const t = e.target as Node | null;
    //  세션에 글을 넣는 단추([본문 넣기] · [이 세션에 넣기], data-card-keep)는 접지 않는다 — 넣은 글이 접힌 카드 속에 숨는다(리뷰).
    const keep = t instanceof Element && !!t.closest('[data-card-keep]');
    sideDown = t && h.sidePane.contains(t) && e.button === 0 && e.isPrimary && !keep ? { id: e.pointerId, x: e.clientX, y: e.clientY, was: seeThrough() } : null;
    pickFrom(t);
    paintLive();
  };
  const onUpCap = (e: PointerEvent): void => {
    const d = sideDown;
    sideDown = null;
    if (!d || d.id !== e.pointerId || dead) return;
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > SIDE_PRESS_PX) return;   // 끌기 · 글자 고르기는 누름이 아니다
    if (d.was && shown() && !fold) setFold(true);
  };
  const onCancelCap = (e: PointerEvent): void => { if (sideDown && sideDown.id === e.pointerId) sideDown = null; };
  //  세션 입력칸에 글이 들어왔다(곁칸 «프로젝트» 앱의 [본문 넣기] 등 — session-chat.ts 가 입력칸에서 알린다). 사람이 읽고 고쳐 보내야
  //   하므로 카드를 펴고 고른 것으로(또렷) 둔다 — 접힌 카드 · 비친 카드 속으로 글이 숨지 않게.
  const onSessInput = (): void => {
    if (dead || !shown()) return;
    picked = true;
    if (fold) setFold(false); else paintLive();
  };
  colMain.addEventListener(SESSION_INPUT_EVENT, onSessInput);
  const onFocusIn = (e: FocusEvent): void => { if (!shown()) return; pickFrom(e.target as Node | null); paintLive(); };
  const onWinBlur = (): void => { window.setTimeout(() => { if (dead || !shown()) return; pickFrom(document.activeElement); paintLive(); }, 0); };
  document.addEventListener('pointerdown', onDownCap, true);
  document.addEventListener('pointerup', onUpCap, true);
  document.addEventListener('pointercancel', onCancelCap, true);
  document.addEventListener('focusin', onFocusIn);
  window.addEventListener('blur', onWinBlur);
  window.addEventListener('message', onFrameMsg);
  //  액자에서 다른 액자로 초점이 옮겨 가면(터미널 → 사이드바 안의 파일 보기) 이 문서에는 누름도 blur 도 오지 않는다.
  //  카드가 떠 있는 동안만 activeElement 가 바뀌었는지 가볍게 본다 — 바뀌었을 때만 고름을 다시 정한다
  //  (카드 머리줄처럼 초점을 안 받는 곳을 누른 고름은 activeElement 가 그대로라 지워지지 않는다).
  let lastActive: Element | null = null;
  let watchFocus = 0;
  /** 카드가 떠 있을 때만 돈다(paint 가 켜고 끈다). */
  function syncWatch(): void {
    const want = !dead && shown();
    if (want && !watchFocus) {
      lastActive = document.activeElement;
      watchFocus = window.setInterval(() => {
        if (dead || !shown()) return;
        const a = document.activeElement;
        if (a === lastActive) return;
        lastActive = a;
        pickFrom(a);
        paintLive();
      }, 400);
    } else if (!want && watchFocus) { window.clearInterval(watchFocus); watchFocus = 0; lastActive = null; }
  }
  /** 막 떠오른 카드를 잠깐 또렷하게 두었다가, 사람이 고르지 않았으면 비치게 한다. */
  function liveForAWhile(): void {
    entering = true;
    window.clearTimeout(enterTimer);
    enterTimer = window.setTimeout(() => { entering = false; paintLive(); }, ENTER_LIVE_MS);
    paintLive();
  }

  /** 최소화 ↔ 펼침. 카드가 붙은 모서리 쪽으로 접히고 펴진다(아래 모서리면 위로 펴지고, 위 모서리면 아래로). 브라우저 기억(KEY_CARD)에는
   *  적지 않고 셸이 세션마다 적는다(paint → paintLive → report). */
  function setFold(v: boolean): void {
    window.clearTimeout(pillTimer);
    if (v) pillW = PILL_W;               // 최소화는 언제나 가장 작은 폭에서 시작한다
    fold = v;
    paint();
  }
  let pillTimer = 0;

  // ── 끄는 중: 사이드바가 세션 위를 덮는다 ──
  function paintOver(px: number): void {
    const p = overProgress(px, bw());
    body.classList.toggle('cm-over', px > 0);
    body.style.setProperty('--cm-over', Math.max(0, Math.round(px)) + 'px');
    body.style.setProperty('--cm-p', String(Math.round(p * 1000) / 1000));
  }
  function clearOver(): void {
    body.classList.remove('cm-over');
    body.style.removeProperty('--cm-over');
    body.style.removeProperty('--cm-p');
  }

  function onOver(px: number): void {
    if (dead || busy || on || !h.sideOn() || narrow() || !(bw() > 0)) return;
    over = Math.max(0, Math.min(px, overZone(bw())));
    paintOver(over);
    if (over <= 0) { hint.hidden = true; return; }
    hint.textContent = shouldCommit(overProgress(over, bw())) ? '놓으면 세션이 카드로 바뀝니다' : '더 끌면 세션이 카드로 바뀝니다';
    hint.hidden = false;
  }

  function onRelease(back?: () => void): boolean {
    hint.hidden = true;
    if (dead || busy || on || over <= 0) { over = 0; return false; }
    const from = over;
    over = 0;
    if (shouldCommit(overProgress(from, bw()))) void enter(from);
    else void cancel(from, back);
    return true;
  }

  /** 덜 넘기고 놓았다. 사이드바가 상한으로 물러난 뒤 back(자리바꿈 판정)을 부른다 — 물러나는 동안 자리가 미끄러지면 두 움직임이 겹친다. */
  async function cancel(from: number, back?: () => void): Promise<void> {
    const g = ++gen, alive = (): boolean => !dead && g === gen;
    busy = true;
    await tween(200, EASE, (t) => paintOver(from * (1 - t)), alive);
    if (!alive()) return;
    clearOver();
    busy = false;
    back?.();
  }

  /** 카드로 바꾼다. from = 놓은 순간 넘겨 있던 거리. */
  async function enter(from: number): Promise<void> {
    const g = ++gen, alive = (): boolean => !dead && g === gen;
    busy = true;
    //  카드가 뜰 모서리 = 세션이 줄어든 쪽. 자리바꿈 판정(settle)이 자리를 바꾸기 **전에** 잰다. 카드는 늘 펼쳐서 뜬다.
    sessLeft = h.sessionLeft ? h.sessionLeft() : true;
    fold = false;
    save();                              // 세션 쪽을 적어 둔다(다시 불러온 카드도 같은 모서리)
    const zone = overZone(bw());
    const p0 = overProgress(from, bw());
    await tween(Math.max(120, 220 * (1 - p0)), OUT, (t) => paintOver(from + (zone - from) * t), alive);
    if (!alive()) return;
    // 사이드바가 다 덮었다. 여기서 배치를 카드로 바꾼다(세션 열은 가려져 있어 바뀌는 순간이 안 보인다).
    on = true;
    //  손잡이를 끌어 카드가 됐다. 초점이 터미널에 남아 있으면(입력하던 중) 고른 채로 둔다 — restore 와 같은 판정.
    picked = focusInCard();
    entering = true;                     // 떠오르는 동안 또렷하다. 1.2초는 다 올라온 뒤부터 센다(아래 liveForAWhile)
    const cap = capNow();
    if (cap !== null) h.setSideW(cap, true);
    clearOver();
    paint();
    h.onChange?.(true);
    if (cap !== null) h.settle?.(cap);
    settleSoon();
    if (!reduceMotion() && typeof colMain.animate === 'function') {
      try {
        await colMain.animate(
          [{ opacity: 0, transform: 'translateY(28px) scale(.94)' }, { opacity: 1, transform: 'none' }],
          { duration: 280, easing: 'cubic-bezier(.2,.8,.2,1)' }).finished;
      } catch (_) { /* 움직임이 끊겨도 카드는 서 있다 */ }
    }
    if (!alive()) return;
    liveForAWhile();
    busy = false;
  }

  /** 세션을 열로 되돌린다. */
  async function leave(): Promise<void> {
    if (dead || busy || !on) return;
    const g = ++gen, alive = (): boolean => !dead && g === gen;
    busy = true;
    stopDrag?.();
    const vis = shown() && bw() > 0;
    if (vis && !reduceMotion() && typeof colMain.animate === 'function') {
      try {
        await colMain.animate(
          [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(16px) scale(.97)' }],
          { duration: 160, easing: 'cubic-bezier(0,0,.2,1)', fill: 'forwards' }).finished;
      } catch (_) { /* noop */ }
    }
    if (!alive()) return;
    on = false;
    fold = false;                        // 다음에 카드가 되면 다시 펼친 카드다(최소화한 채 크게 봤어도)
    const cap = capNow();
    //  물러날 폭 = 기본 폭(SIDE_DEF). 창이 좁아 상한이 그보다 작으면 상한.
    const to = cap === null ? null : Math.min(SIDE_DEF, cap);
    const back = vis && to !== null;     // 물러나는 움직임을 보여 줄 수 있나
    //  덮는 거리 = 사이드바가 기본 폭에서 격자 왼쪽 끝(0)까지 늘어나는 만큼. 카드 상태의 사이드바 왼쪽 끝과 딱 붙는다.
    //   거기서 0 으로 줄이면 사이드바가 오른쪽으로 물러나며 세션 열이 가운데에서 드러난다.
    const from = back ? Math.max(0, Math.round(bw()) - (to as number)) : 0;
    if (to !== null) { h.setSideW(to, true); h.settle?.(to); }
    if (back) paintOver(from);           // 세션 열이 제자리로 가는 순간은 사이드바가 덮고 있다
    paint();
    h.onChange?.(false);
    for (const a of colMain.getAnimations?.() ?? []) a.cancel();
    if (back) await tween(300, EASE, (t) => paintOver(from * (1 - t)), alive);
    if (!alive()) return;
    clearOver();
    busy = false;
    h.onLeft?.();
  }

  /** 움직이던 것을 그 자리에서 끝낸다. 세션이 바뀌었거나 화면이 걷힐 때. 아무것도 적지 않는다. */
  function halt(): void {
    gen++;
    busy = false;
    over = 0;
    entering = false;
    window.clearTimeout(enterTimer);
    hint.hidden = true;
    stopDrag?.();
    for (const a of colMain.getAnimations?.() ?? []) a.cancel();
    clearOver();
  }

  function restore(v: boolean, st?: Partial<CardState>): void {
    halt();
    on = !!v;
    //  그 세션에 적어 둔 최소화 · 고름을 되살린다(새로고침 · 세션 전환). 앞 세션의 값은 따라오지 않는다 — 세션마다 적는다.
    //   적어 둔 값이 없으면(옛 기록) 펼친 카드 · 고른 것 = 종전에 새로고침 뒤 터미널이 초점을 가져가 끝나던 모습.
    fold = st?.fold === true;
    pillW = PILL_W;                      // 되살린 알약도 가장 작은 폭
    window.clearTimeout(pillTimer);
    picked = typeof st?.pick === 'boolean' ? st.pick : true;
    lastState = fold + ':' + picked;     // 되살린 값을 도로 적지 않는다
    const cap = capNow();
    if (on && cap !== null && h.sideOn() && !narrow()) h.setSideW(cap, false);
    wasShown = shown();                  // 되살린 고름을 «다시 보이기 시작함» 의 초점 판정이 덮지 않게(paint)
    paint();
    if (on) settleSoon();
  }
  //  카드가 된 직후엔 곁칸 앱 막대가 아직 옛 자리다(막대는 다음 그림 틀에서 다시 놓인다) — 두 틀 뒤 기본 자리를 다시 잰다.
  let settleRaf = 0;
  function settleSoon(): void {
    cancelAnimationFrame(settleRaf);
    settleRaf = requestAnimationFrame(() => {
      settleRaf = requestAnimationFrame(() => { if (!dead && shown() && !busy && !anchor) paintRect(); });
    });
  }

  // ── 카드 옮기기(머리줄을 끈다) · 크기 바꾸기(가장자리를 끈다) ──
  let dragged = false;                         // 이번 누름이 끌기였나(알약 누름과 가른다)
  const INTERACTIVE = 'button, a, input, select, textarea, [contenteditable], [role="button"], .cm-grip';
  function dragStart(e: PointerEvent, kind: 'move' | CardEdge, grab: HTMLElement): void {
    if (e.button !== 0 || !shown() || busy || stopDrag || !(bw() > 0)) return;     // 끌기는 한 번에 하나(손가락 둘이 서로 다른 손잡이를 잡지 않게)
    e.preventDefault();
    const fh = foldH();
    const base = currentRect();
    const wasPlaced = anchor !== null;
    const x0 = e.clientX, y0 = e.clientY;
    dragged = false;
    window.clearTimeout(pillTimer);              // 알약을 누르고 곧장 끌기 시작했다 — 끄는 도중에 펴지지 않게
    try { grab.setPointerCapture(e.pointerId); } catch (_) { /* noop */ }
    document.body.classList.add('cm-dragging');
    const move = (ev: PointerEvent): void => {
      if (dead || !shown() || !(bw() > 0)) return;
      const dx = ev.clientX - x0, dy = ev.clientY - y0;
      if (Math.hypot(dx, dy) > 3) dragged = true;               // 알약을 끌고 놓은 것은 «누름» 이 아니다(펴지 않는다)
      if (!dragged) return;                                     // 손이 떨린 만큼은 옮김이 아니다(누른 자리를 «옮긴 자리» 로 굳히지 않는다)
      const c = kind === 'move' ? moveCard(base, dx, dy, vw(), vh(), fh) : resizeCard(base, kind, dx, dy, vw(), vh(), fh);
      //  옮기면 자리를, 크기를 바꾸면 크기와 (움직인 가장자리 쪽이 바뀌었으면) 자리를 쥔다. 자리는 가장 가까운 모서리로 다시 적는다.
      //  알약을 넓히면 알약 폭만 — 카드 크기는 그대로다(펴면 제 크기로 돌아온다).
      if (kind !== 'move') { if (fold) pillW = c.w; else size = { w: c.w, h: c.h }; anchor = placeAfterResize(c, fh, wasPlaced); }
      else anchor = anchorFromRect(c, vw(), vh(), fh);
      paintRect();
    };
    let done = false;
    const end = (persist: boolean): void => {
      if (done) return;
      done = true;
      stopDrag = null;
      document.body.classList.remove('cm-dragging');
      grab.removeEventListener('pointermove', move); grab.removeEventListener('pointerup', up); grab.removeEventListener('pointercancel', up);
      try { grab.releasePointerCapture(e.pointerId); } catch (_) { /* 이미 놓였다 */ }
      if (persist && dragged && !dead && bw() > 0) save();
    };
    const up = (): void => end(true);
    stopDrag = () => end(false);
    grab.addEventListener('pointermove', move); grab.addEventListener('pointerup', up); grab.addEventListener('pointercancel', up);
  }
  //  카드 머리줄의 «잡는 자리» — 단추·입력칸이 아닌 곳. 세션 이름 단추(.sc-title-btn, 한 번 누르면 이름 바꾸기)도 카드에서는
  //   머리줄로 친다: 머리줄 대부분을 그 단추가 차지해 잡을 곳이 없어지고, 두 번 누르기(크게 보기)도 그 위에서 일어난다.
  //   카드에서 이름은 [⋯ ▸ 세션 이름 바꾸기]로 바꾼다(원준 2026-10-01).
  const headOf = (t: HTMLElement | null): HTMLElement | null => {
    if (!t) return null;
    const head = t.closest('.sc-head') as HTMLElement | null;
    if (!head || !colMain.contains(head)) return null;
    if (t.closest('.sc-title-btn')) return head;
    return t.closest(INTERACTIVE) ? null : head;
  };
  const onHeadDown = (e: PointerEvent): void => {
    if (!shown()) return;
    const head = headOf(e.target as HTMLElement | null);
    if (head) dragStart(e, 'move', head);
  };
  colMain.addEventListener('pointerdown', onHeadDown);
  //  카드 머리줄을 누름 — 먼저 받는다(capture).
  //   · 세션 이름 단추를 눌러도 이름 바꾸기를 열지 않는다(위 headOf — 카드에서 이름은 ⋯ 메뉴로 바꾼다).
  //   · 알약(최소화)이면 편다. 두 번 누르기(크게)와 섞이지 않게 PILL_CLICK_MS 기다린다. 끌고 놓은 것은 누름이 아니다.
  const onTitleClick = (e: MouseEvent): void => {
    if (!shown()) return;
    const t = e.target as HTMLElement | null;
    if (!headOf(t)) return;
    if (t?.closest('.sc-head .sc-title-btn')) { e.stopPropagation(); e.preventDefault(); }
    const wasDrag = dragged;
    dragged = false;                         // 이번 누름에서 한 번만 쓴다(남은 값이 다음 누름을 막지 않게)
    if (!fold || wasDrag) return;
    window.clearTimeout(pillTimer);
    pillTimer = window.setTimeout(() => { if (!dead && shown() && fold) setFold(false); }, PILL_CLICK_MS);
  };
  colMain.addEventListener('click', onTitleClick, true);
  for (const g of grips) g.addEventListener('pointerdown', (e) => dragStart(e as PointerEvent, g.dataset.edge as CardEdge, g));
  // 글쇠로도 된다(split.ts 와 같은 기준: 마우스만 되는 손잡이는 두지 않는다). 왼쪽 위 손잡이 하나가 초점을 받는다.
  //  화살표 = 크기(왼쪽 위 모서리를 옮긴다) · Shift+화살표 = 자리 · Home = 기본 크기와 자리.
  const keyGrip = grips[EDGES.indexOf('nw')];
  keyGrip.removeAttribute('aria-hidden');
  keyGrip.tabIndex = 0;
  keyGrip.setAttribute('role', 'button');
  keyGrip.setAttribute('aria-label', '카드 크기와 위치. 화살표는 크기, Shift와 화살표는 위치, Home은 기본값');
  keyGrip.addEventListener('keydown', (e: KeyboardEvent) => {
    if (!shown() || busy) return;
    const d: Record<string, [number, number]> = { ArrowLeft: [-16, 0], ArrowRight: [16, 0], ArrowUp: [0, -16], ArrowDown: [0, 16] };
    const fh = foldH();
    const base = currentRect();
    if (e.key === 'Home') {                    // 기억을 지우고 기본값(세션 쪽 모서리 · 처음 크기)
      e.preventDefault();
      size = null; anchor = null; pillW = PILL_W;
      paintRect(); save();
      return;
    }
    if (!d[e.key]) return;
    e.preventDefault();
    const next = e.shiftKey ? moveCard(base, d[e.key][0], d[e.key][1], vw(), vh(), fh) : resizeCard(base, 'nw', d[e.key][0], d[e.key][1], vw(), vh(), fh);
    if (!e.shiftKey) { if (fold) pillW = next.w; else size = { w: next.w, h: next.h }; anchor = placeAfterResize(next, fh, anchor !== null); }
    else anchor = anchorFromRect(next, vw(), vh(), fh);
    paintRect();
    save();
  });
  // 머리줄을 두 번 누르면 크게 본다(세션을 가운데로) — 종전엔 접기였다(원준 2026-10-01: «두 번 누르면 커지는 게 더 직관적»).
  //  세션 이름 위를 두 번 누르는 것도 크게 보기다. 이름 글자의 «두 번 누르면 이름 바꾸기»(session-chat.ts)보다 먼저 받아(capture)
  //  거기까지 내려가지 않게 한다 — 카드에서 이름은 연필 단추로 바꾼다.
  const onHeadDbl = (e: MouseEvent): void => {
    if (!shown() || !headOf(e.target as HTMLElement | null)) return;
    e.stopPropagation();
    e.preventDefault();
    window.clearTimeout(pillTimer);            // 알약을 두 번 눌렀다 — 펴지 말고 곧장 크게
    void leave();
  };
  colMain.addEventListener('dblclick', onHeadDbl, true);

  // 격자 크기가 바뀌면(창 · 왼쪽 사이드바 폭) 카드를 창 안으로 다시 넣는다.
  let ro: ResizeObserver | null = null;
  if (typeof ResizeObserver === 'function') {
    ro = new ResizeObserver(() => {
      if (dead) return;
      if (!(bw() > 0)) { stopDrag?.(); return; }      // 이 칸 셸이 화면에서 내려갔다(다른 탭). 끌던 것을 끝낸다
      if (shown() && !busy) paintRect();
    });
    ro.observe(body);
  }
  //  카드는 창 기준이라 창 크기가 바뀌면 창 안으로 다시 넣는다(격자 폭이 그대로여도 창 높이는 바뀔 수 있다).
  const onWinResize = (): void => { if (!dead && shown() && !busy) paintRect(); };
  window.addEventListener('resize', onWinResize);

  paint();

  return {
    active: () => on,
    onOver, onRelease, restore,
    sync: () => paint(),
    leave: () => { void leave(); },
    destroy: () => {
      halt();
      dead = true;
      on = false;
      ro?.disconnect();
      colMain.removeEventListener('pointerdown', onHeadDown);
      colMain.removeEventListener('dblclick', onHeadDbl, true);
      colMain.removeEventListener('click', onTitleClick, true);
      document.removeEventListener('pointerdown', onDownCap, true);
      document.removeEventListener('pointerup', onUpCap, true);
      document.removeEventListener('pointercancel', onCancelCap, true);
      colMain.removeEventListener(SESSION_INPUT_EVENT, onSessInput);
      document.removeEventListener('focusin', onFocusIn);
      window.removeEventListener('blur', onWinBlur);
      window.removeEventListener('message', onFrameMsg);
      window.removeEventListener('resize', onWinResize);
      window.clearTimeout(pillTimer);
      cancelAnimationFrame(settleRaf);
      window.clearInterval(watchFocus);
      watchFocus = 0;
      document.body.classList.remove('cm-dragging');
      body.classList.remove('cm', 'cm-fold', 'cm-over', 'cm-live', 'cm-card-left');
      for (const k of ['--cm-w', '--cm-h', '--cm-r', '--cm-b', '--cm-over', '--cm-p']) body.style.removeProperty(k);
      ctl.remove(); hint.remove();
      for (const g of grips) g.remove();
    },
  };
}
