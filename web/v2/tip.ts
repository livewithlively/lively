// v2/tip.ts — 레일 · 맨 윗줄 · 사이드바 머리줄 아이콘 단추의 이름표. 브라우저 기본 title 툴팁을 대신한다(#5869 Emil 레퍼런스 안 06).
//  · 첫 툴팁은 500ms 머문 뒤 opacity 0 + scale(.97) 에서 125ms ease-out 으로 선다.
//  · 하나가 떠 있는 동안(또는 사라진 지 300ms 안에) 옆 단추로 옮기면 지연도 전환도 없이 바로 바뀐다.
//  · 키보드 포커스(:focus-visible) = 바로. 누르면 바로 사라진다. 터치에서는 뜨지 않는다.
//  · 단추는 지금처럼 `title` 만 달면 된다 — 손이 닿는 순간 title 을 data-tip 으로 옮겨 기본 툴팁이 겹쳐 뜨지 않게 한다.
//    문구는 그대로 쓰되 「이름 · 단축키」 한 줄과 「설명」 한 줄로 가른다(제품 title 의 꼴: 「이름 — 설명」 「이름: 설명」 「이름. 설명」 「… (⌘K)」 「… — ⌘B」).
const SCOPE = '.v2-rail, .v2-topbar, .v2-app-space-head, .v2-home-eyebrow';
const HOST = 'button[title], a[title], button[data-tip], a[data-tip]';
const DELAY = 500;
const GRACE = 300;
const KEY = /\s*(?:—\s*|\()((?:[⌘⌥⇧⌃]|Ctrl|Alt|Shift|Esc|Enter)[^)]*)\)?\s*$/;

export function parseTip(title: string): { name: string; kbd: string; desc: string } {
  let kbd = '', t = String(title).split('\n')[0].trim();
  const m = KEY.exec(t);
  if (m) { kbd = m[1].trim(); t = t.slice(0, m.index).trim(); }
  let cut = -1, len = 0;
  for (const s of [' — ', ': ', '. ']) { const i = t.indexOf(s); if (i > 0 && (cut < 0 || i < cut)) { cut = i; len = s.length; } }
  return cut < 0 ? { name: t, kbd, desc: '' } : { name: t.slice(0, cut), kbd, desc: t.slice(cut + len).trim() };
}

function take(el: HTMLElement): void {
  const t = el.getAttribute('title'); if (!t) return;
  el.dataset.tip = t; if (!el.getAttribute('aria-label')) el.setAttribute('aria-label', t); el.removeAttribute('title');
}

export function mountTips(): void {
  const tip = document.createElement('div'); tip.className = 'v2-tip'; tip.setAttribute('role', 'tooltip');
  let cur: HTMLElement | null = null, quiet: HTMLElement | null = null, timer = 0, hiddenAt = -1e9;
  const span = (cls: string, text: string): HTMLElement => { const s = document.createElement('span'); s.className = cls; s.textContent = text; return s; };
  const show = (el: HTMLElement, instant: boolean): void => {
    const p = parseTip(el.dataset.tip || '');
    if (!p.kbd && !p.desc && p.name === (el.textContent || '').trim()) return;   // 단추에 이미 보이는 글자뿐이면 띄우지 않는다(레일의 「홈」 「앱」)
    const head = span('v2-tip-n', p.name);
    if (p.kbd) { const k = document.createElement('kbd'); k.className = 'v2-tip-k'; k.textContent = p.kbd; head.append(k); }
    tip.replaceChildren(head);
    if (p.desc) tip.append(span('v2-tip-d', p.desc));
    if (!tip.isConnected) document.body.append(tip);
    tip.toggleAttribute('data-instant', instant);
    //  자리 — 레일(세로 줄)의 단추는 오른쪽, 나머지는 아래(모자라면 위). 자라나는 자리는 단추 쪽.
    const r = el.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
    let x: number, y: number, ox = '', oy = '0px';
    if (el.closest('.v2-rail')) { x = r.right + 8; y = r.top + r.height / 2 - h / 2; ox = '0px'; oy = '50%'; }
    else { x = r.left + r.width / 2 - w / 2; y = r.bottom + 6; if (y + h > window.innerHeight - 8) { y = r.top - 6 - h; oy = '100%'; } }
    x = Math.max(8, Math.min(x, window.innerWidth - w - 8)); y = Math.max(8, Math.min(y, window.innerHeight - h - 8));
    if (!ox) ox = Math.max(0, Math.min(w, r.left + r.width / 2 - x)) + 'px';
    tip.style.left = Math.round(x) + 'px'; tip.style.top = Math.round(y) + 'px'; tip.style.transformOrigin = ox + ' ' + oy;
    void tip.offsetWidth;   // 처음 붙었을 때의 시작 값을 굳힌다
    tip.setAttribute('data-open', '');
    cur = el;
  };
  const hide = (instant: boolean): void => {
    window.clearTimeout(timer); timer = 0;
    if (!tip.hasAttribute('data-open')) { cur = null; return; }
    tip.toggleAttribute('data-instant', instant);
    tip.removeAttribute('data-open');
    cur = null; hiddenAt = performance.now();
  };
  const hostOf = (t: EventTarget | null): HTMLElement | null => {
    const el = t instanceof Element ? t.closest<HTMLElement>(HOST) : null;
    return el && el.closest(SCOPE) ? el : null;
  };
  document.addEventListener('pointerover', (e) => {
    const el = hostOf(e.target); if (!el) return;
    take(el);
    if (e.pointerType === 'touch' || el === cur || el === quiet) return;
    window.clearTimeout(timer);
    if (tip.hasAttribute('data-open') || performance.now() - hiddenAt < GRACE) show(el, true);
    else timer = window.setTimeout(() => { timer = 0; show(el, false); }, DELAY);
  }, true);
  document.addEventListener('pointerout', (e) => {
    const el = hostOf(e.target); if (!el || (e.relatedTarget instanceof Node && el.contains(e.relatedTarget))) return;
    if (el === quiet) quiet = null;
    if (el === cur || timer) hide(false);
  }, true);
  document.addEventListener('pointerdown', (e) => { quiet = hostOf(e.target); hide(true); hiddenAt = -1e9; }, true);
  document.addEventListener('focusin', (e) => { const el = hostOf(e.target); if (!el) return; take(el); if (el.matches(':focus-visible')) show(el, true); }, true);
  document.addEventListener('focusout', (e) => { if (hostOf(e.target) === cur) hide(true); }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && cur) hide(true); }, true);
  window.addEventListener('scroll', () => hide(true), true);
  window.addEventListener('blur', () => hide(true));
}
