//  문서만 크게 보기(#7089) — 곁칸 뷰어에 편 문서 하나가 화면을 다 쓴다. 탭 줄 · 독 · 단추 줄은 잠시 걷는다.
//
//  원준 2026-12-30 «곁칸중에 pdf html등은 그 문서만 뷰어 전체화면으로 … 듀오에서 그게 안돼서 오른쪽 반만하게 봐야돼».
//
//  문서를 다른 자리로 옮기지 않는다 — 액자(iframe)는 옮기는 순간 처음부터 다시 열려 보던 자리와 쓰던 글이 사라진다.
//   그래서 곁칸에 표지(.pn-docfull)만 달고, 크기와 숨기기는 CSS 가 한다(50-mobile.css «문서만 크게 보기»).
//  한 번에 하나만 켜진다. 켜고 끄는 일은 여기 한 자리를 지난다 — 뷰어(단추) · 셸(서랍 닫기 · 화면 이동) · 앱의 막대(phone-chrome)가 같은 상태를 본다.
const PANE = 'pn-docfull', PAGE = 'v2-docfull';
type Full = { pane: HTMLElement; onExit: () => void };
let cur: Full | null = null;

/** 지금 문서 하나가 화면을 다 쓰고 있는 곁칸. 없으면 null. */
export const docFullPane = (): HTMLElement | null => cur?.pane ?? null;

export function enterDocFull(pane: HTMLElement, onExit: () => void): void {
  if (cur?.pane === pane) return;
  exitDocFull();
  cur = { pane, onExit };
  pane.classList.add(PANE);
  document.documentElement.classList.add(PAGE);
}

/** 원래 크기로 돌린다. 켜져 있었으면 참. */
export function exitDocFull(): boolean {
  const was = cur;
  if (!was) return false;
  cur = null;
  was.pane.classList.remove(PANE);
  document.documentElement.classList.remove(PAGE);
  was.onExit();
  return true;
}
