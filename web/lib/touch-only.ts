// 손가락만 있는 기기인가 — 마우스 · 트랙패드 없이 손가락으로만 누르는 화면(hover 없음 · 굵은 포인터).
//  판정은 포인터로 한다(폭이 아니라 — iPad+트랙패드 · 미리보기 프레임은 마우스다). panes-files.ts 의 «한 번 눌러 열기» 와 같은 판정.
//
//  ★ 쓰는 자리: 화면이 뜨자마자 입력 칸에 커서를 두는 곳(#6197, 2026-12-14). 휴대폰 앱의 웹뷰(iOS)는 그 커서에 키보드를 곧바로
//   올려 화면을 밀어 올렸다 — 로그인 직후 홈에서 머리줄(탐색 · 알림)이 가려져 아무 데도 못 갔다(시뮬레이터 실측). 모바일 사파리는
//   사람 손 없이 키보드를 올리지 않아 그동안 드러나지 않았다. 손가락 기기에서는 사람이 칸을 누를 때 커서가 간다.

type MatchMedia = (query: string) => { matches: boolean };

/** **순수**(matchMedia 를 받는다) — 손가락만 있는 기기면 참. matchMedia 가 없거나 던지면 거짓(데스크톱 동작 그대로). */
export function touchOnly(mm: MatchMedia | null = typeof matchMedia === 'function' ? matchMedia : null): boolean {
  try { return !!mm && mm('(hover: none) and (pointer: coarse)').matches; } catch { return false; }
}

/** 휴대폰에서 할 수 있는 동작과 컴퓨터에서 할 수 있는 동작이 다른 안내 글(#6915). 손가락 기기면 앞의 글, 그 밖이면 뒤의 글.
 *  휴대폰 글에는 ⌘V · Enter · 끌어다 놓기 · 우클릭처럼 휴대폰에서 할 수 없는 동작을 적지 않는다. */
export const touchText = (phone: string, pc: string): string => (touchOnly() ? phone : pc);
