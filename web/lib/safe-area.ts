//  화면 아래 시스템 막대(내비 막대 · 홈 표시줄)가 덮는 높이 — env(safe-area-inset-bottom) 을 이 문서에서 잰 값(px).
//  #6197: 휴대폰 앱(안드로이드 웹뷰 140+)은 이 값을 **바깥 문서에만** 준다. 액자(세션 화면의 터미널)는 0 을 받아 입력 줄이 막대 밑에
//   깔렸다 — 바깥이 재서 넘긴다(session-chat.ts syncTermSafeArea → terminal.html --sa-b). 값이 없으면(데스크톱 · 노치 없는 폰) 0.
export function safeAreaBottomPx(doc: Document | null = typeof document !== 'undefined' ? document : null): number {
  if (!doc || !doc.body) return 0;
  const p = doc.createElement('div');
  p.style.cssText = 'position:fixed;left:0;bottom:0;width:0;height:env(safe-area-inset-bottom,0px);visibility:hidden;pointer-events:none';
  doc.body.appendChild(p);
  const h = p.getBoundingClientRect().height;
  p.remove();
  return Number.isFinite(h) && h > 0 ? Math.round(h) : 0;
}
