// lib/esc-used.ts — 방금 누른 Esc 가 이 화면에 누른 것인가(#6844). 화면의 다른 것이 썼으면(escUsed) 아니고, 다른 것에 덮여 있으면(inSight) 아니다.
//
//  Esc 로 닫히는 창 · 메뉴가 수십 곳인데 대부분 «내가 썼다»(preventDefault)고 알리지 않는다. 그래서 확인 창을 닫은 Esc 가 대화창까지 와서
//  돌던 세션을 멈췄다. 자리마다 표시를 달면 새로 생긴 창이 또 빠진다. 닫히면 문서가 바뀌므로, 그 키가 전달되는 동안 문서가 바뀌었는지를 본다.
//  툴팁은 세지 않는다 — 마우스를 얹은 단추 곁에 떠 있을 뿐, 사람이 그것을 닫으려고 누른 것이 아니다. 숨은 탭의 화면도 세지 않는다 — 떠 있는 채로
//  같은 Esc 를 듣고 제 줄을 접는데, 사람 눈에는 아무 일도 없어 멈춤이 안 먹은 것으로 보인다.
const TIP = '[role="tooltip"]';
let watch: MutationObserver | null = null, used = false;

function changed(r: MutationRecord): boolean {
  const at = r.target as Element;
  if (at.closest?.(TIP)) return false;
  const box = r.attributeName === 'hidden' ? at.parentElement : at;   // 스스로 숨은 것은 닫힌 창이다
  if (box?.closest?.('[hidden]')) return false;
  if (r.type === 'attributes') return at.getAttribute(r.attributeName || '') !== r.oldValue;   // 같은 값을 다시 적은 것은 바뀐 것이 아니다
  return [...r.removedNodes, ...r.addedNodes].some((n) => n instanceof Element && !n.matches(TIP));
}

/** 한 번만 건다. window 의 캡처 단계에서 받아, 창을 닫는 자리들보다 먼저 보기 시작한다. */
export function watchEsc(): void {
  if (watch) return;
  const mo = watch = new MutationObserver((rs) => { if (rs.some(changed)) used = true; });
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    mo.disconnect();   // 앞 키 뒤에 쌓인 변화는 버린다
    used = false;
    mo.observe(document, { subtree: true, childList: true, attributes: true, attributeOldValue: true });
    setTimeout(() => mo.disconnect());
  }, true);
}

/** 지금 전달 중인 Esc 로 문서가 바뀌었나. document 에서 듣는 자리들이 다 돈 뒤, 곧 window 에서 묻는다. */
export function escUsed(): boolean {
  if (watch?.takeRecords().some(changed)) used = true;
  return used;
}

/** 사람 눈에 보이나 — 화면에 놓여 있어도, 가입 안내처럼 Esc 로 닫히지 않는 것이 다 덮고 있으면 보이지 않는다. 한 곳이라도 드러나 있으면 보인다. */
export function inSight(el: Element): boolean {
  const r = el.getBoundingClientRect();
  return [[.5, .5], [.1, .1], [.9, .1], [.1, .9], [.9, .9]].some(([x, y]) => el.contains(document.elementFromPoint(r.left + r.width * x, r.top + r.height * y)));
}
