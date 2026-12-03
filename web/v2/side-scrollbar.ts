// 사이드바 목록의 겹쳐 뜨는 스크롤 막대(#5858, 상민님 2026-12-01).
//  «좌측 사이드바 스크롤바 공간차지해서 없애놨는데, 이거 사이드바섹션 호버하면 별도 width 안차지하고 이 사이드바 우측에 오버레이되는방식으로
//   스크롤바보이게해줘»
//
//  #5568 이 목록(.v2-side .v2-app-list)의 네이티브 막대를 폭째 걷었다(47-v2-rail.css) — 막대가 자리를 차지하는 환경(윈도우 · 맥 «항상 보기» ·
//  마우스)에선 안 보일 때도 그 폭만큼 목록 오른쪽이 비었다. 그 뒤로는 목록이 얼마나 길고 지금 어디쯤인지 보여 주는 것이 없었다.
//  네이티브 막대는 내용 위에 겹쳐 그릴 수 없다(크롬은 overflow: overlay 를 auto 로 되돌렸다) — 그래서 막대를 따로 그린다:
//   · 자리 — 목록 바로 뒤에 높이 0 인 형제(.v2-oscroll)를 두고, 그 안의 트랙을 목록 안쪽 높이만큼 위로 세운다. 가로는 구역(.v2-app-space)의
//     오른쪽 끝(= 사이드바 테두리 안쪽)에서 1px 띄운다 — 구역의 오른쪽 안쪽 여백(8px)이라 카드 · 글자를 가리지 않고 레이아웃 폭은 0 이다.
//     여백이 막대보다 좁은 판에선 목록 오른쪽 끝 위에 겹친다(그래도 폭은 0).
//   · 보이는 때 — 사이드바에 손을 얹었을 때(호버가 있는 기기 · .v2-side:hover) · 손가락으로 굴리는 동안 잠깐(.act) · 막대를 끄는 동안(.drag).
//     넘칠 것이 없으면 언제도 안 보인다(.on 없음). 다시 그릴 때 보던 자리를 되앉히는 scrollTop(side.ts listAfter)은 «굴림» 이 아니라 막대를 깜빡이지 않는다.
//   · 끌 수 있다(막대 = 썸) · 막대 위에서 굴려도 목록이 굴러간다. 트랙은 누름을 통과시킨다(밑의 여백 · 카드가 받는다).
//  붙이는 자리는 side.ts listAfter — 구역 · 앱 사이드바가 목록을 새로 그릴 때마다 지나는 한 곳이다. 같은 목록에 두 번 불러도 하나만 단다.

const EDGE = 1;          // 막대 오른쪽 끝 ↔ 구역 오른쪽 끝(사이드바 테두리 안쪽)
const INSET = 2;         // 트랙 위아래 여백 — 막대 끝이 목록 위 · 아래 벽에 딱 붙지 않게
const MIN_THUMB = 24;    // 목록이 아주 길어도 잡을 수 있는 최소 길이
const ACT_MS = 900;      // 손가락으로 굴린 뒤 막대가 남아 있는 시간

type Drag = { id: number; y0: number; st0: number };
type Bar = {
  list: HTMLElement; bar: HTMLElement; track: HTMLElement; thumb: HTMLElement;
  mo: MutationObserver; raf: number; actT: number; drag: Drag | null;
};

const bars = new Map<HTMLElement, Bar>();
let ro: ResizeObserver | null = null;

/** 트랙 길이 · 썸 길이 · 썸이 움직일 수 있는 거리 — 그리기와 끌기가 같은 식을 쓴다. */
export function thumbGeom(ch: number, sh: number): { trackH: number; th: number; maxY: number } {
  const trackH = Math.max(0, ch - INSET * 2);
  const th = Math.min(trackH, Math.max(MIN_THUMB, Math.round(trackH * ch / Math.max(1, sh))));
  return { trackH, th, maxY: Math.max(0, trackH - th) };
}

function paint(b: Bar): void {
  b.raf = 0;
  const { list, bar, track, thumb } = b;
  if (!list.isConnected) { drop(b); return; }
  const ch = list.clientHeight, sh = list.scrollHeight;
  const on = ch > INSET * 2 + MIN_THUMB && sh > ch + 1;
  bar.classList.toggle('on', on);
  const sec = bar.parentElement;
  if (!on || !sec) return;
  const br = bar.getBoundingClientRect(), lr = list.getBoundingClientRect(), sr = sec.getBoundingClientRect();
  const { trackH, th, maxY } = thumbGeom(ch, sh);
  const top = lr.top + list.clientTop + INSET;   // 목록 안쪽 상자의 위 + 여백
  //  트랙은 높이 0 인 막대 칸(목록 바로 뒤) 안에서 위로 선다 — bottom = 막대 칸 아랫변에서 트랙 바닥까지 · right = 칸 오른쪽 끝에서 구역 오른쪽 끝 - EDGE 까지
  track.style.bottom = Math.round(br.bottom - (top + trackH)) + 'px';
  track.style.height = trackH + 'px';
  track.style.right = Math.round(br.right - (sr.right - EDGE)) + 'px';
  const y = sh > ch ? Math.round(list.scrollTop / (sh - ch) * maxY) : 0;
  thumb.style.height = th + 'px';
  thumb.style.transform = `translateY(${Math.max(0, Math.min(maxY, y))}px)`;
}

function schedule(b: Bar): void {
  if (!b.raf) b.raf = requestAnimationFrame(() => paint(b));
}

function act(b: Bar): void {
  b.bar.classList.add('act');
  clearTimeout(b.actT);
  b.actT = window.setTimeout(() => b.bar.classList.remove('act'), ACT_MS);
  schedule(b);
}

function drop(b: Bar): void {
  bars.delete(b.list);
  b.mo.disconnect();
  ro?.unobserve(b.list);
  if (b.raf) cancelAnimationFrame(b.raf);
  clearTimeout(b.actT);
}

/** 떨어져 나간 목록의 관찰을 거둔다 — 구역을 다시 그리면 목록 노드가 통째로 바뀐다(ResizeObserver 는 문서가 쥐고 있어 그냥 두면 옛 노드가 남는다). */
function sweep(): void {
  for (const b of [...bars.values()]) if (!b.list.isConnected) drop(b);
}

/** 지금 막대를 단 목록 수 — 떨어져 나간 목록을 거두는지 시험이 잰다. */
export function sideScrollbarCount(): number { return bars.size; }

/** 목록(스크롤 칸)에 겹쳐 뜨는 막대를 단다 — 이미 달려 있으면 자리만 다시 잰다. */
export function sideScrollbar(list: HTMLElement): void {
  sweep();
  const had = bars.get(list);
  if (had) { schedule(had); return; }
  const sec = list.parentElement;
  if (!sec) return;
  const mk = (cls: string): HTMLElement => { const d = document.createElement('div'); d.className = cls; return d; };
  const thumb = mk('v2-oscroll-thumb'), track = mk('v2-oscroll-track'), bar = mk('v2-oscroll');
  bar.setAttribute('aria-hidden', 'true');
  track.append(thumb);
  bar.append(track);
  list.after(bar);
  const b: Bar = { list, bar, track, thumb, mo: new MutationObserver(() => schedule(b)), raf: 0, actT: 0, drag: null };
  bars.set(list, b);
  //  내용이 바뀌면(카드를 펴고 접기 · 줄이 붙고 빠짐 · 글자 갱신) 길이가 달라진다 — 칸 크기는 ResizeObserver 가 본다.
  b.mo.observe(list, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class', 'hidden', 'open', 'style'] });
  ro = ro || new ResizeObserver((ents) => { for (const e of ents) { const x = bars.get(e.target as HTMLElement); if (x) schedule(x); } });
  ro.observe(list);
  list.addEventListener('scroll', () => schedule(b), { passive: true });
  list.addEventListener('touchmove', () => act(b), { passive: true });   // 호버가 없는 기기 — 손가락으로 굴리는 동안만 보인다
  list.addEventListener('transitionend', () => schedule(b));               // 펴지는 동안 길이가 바뀐다(속성 변화는 시작에만 잡힌다)
  sec.addEventListener('pointerenter', () => schedule(b));                // 보이기 직전에 한 번 더 — 글꼴이 늦게 와 줄 높이가 바뀌어도 맞춘다

  //  끌기 — 네이티브 막대처럼 썸을 끌면 목록이 그 비율로 따라간다.
  thumb.addEventListener('pointerdown', (e: PointerEvent) => {
    if (e.button !== 0) return;
    b.drag = { id: e.pointerId, y0: e.clientY, st0: list.scrollTop };
    try { thumb.setPointerCapture(e.pointerId); } catch (_) { /* 합성 이벤트 · 이미 놓친 포인터 — 썸 위에서의 움직임은 그대로 받는다 */ }
    bar.classList.add('drag');
    e.preventDefault();
    e.stopPropagation();
  });
  thumb.addEventListener('pointermove', (e: PointerEvent) => {
    const d = b.drag;
    if (!d || e.pointerId !== d.id) return;
    const ch = list.clientHeight, sh = list.scrollHeight;
    const { maxY } = thumbGeom(ch, sh);
    if (maxY > 0) list.scrollTop = d.st0 + (e.clientY - d.y0) / maxY * (sh - ch);
  });
  const end = (e: PointerEvent): void => {
    if (!b.drag || e.pointerId !== b.drag.id) return;
    b.drag = null;
    try { thumb.releasePointerCapture(e.pointerId); } catch (_) { /* 이미 놓였다 */ }
    bar.classList.remove('drag');
  };
  thumb.addEventListener('pointerup', end);
  thumb.addEventListener('pointercancel', end);
  thumb.addEventListener('lostpointercapture', end);
  thumb.addEventListener('click', (e: MouseEvent) => e.stopPropagation());   // 막대를 누른 것이 사이드바의 누름 처리로 번지지 않게
  //  막대는 목록 밖(구역 여백)에 있어 그 위의 휠은 목록에 안 닿는다 — 손이 막대 위에 있어도 목록이 굴러가게 넘겨 준다.
  thumb.addEventListener('wheel', (e: WheelEvent) => {
    const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? list.clientHeight : 1;
    list.scrollTop += e.deltaY * k;
    e.preventDefault();
  }, { passive: false });
  schedule(b);
}
