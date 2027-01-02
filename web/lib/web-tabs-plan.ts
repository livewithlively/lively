// lib/web-tabs-plan.ts — 웹 탭 줄을 어떤 꼴로 세울지 정하는 순수 계산(#7109). 화면 없이 시험한다(scripts/web-tabs-plan.test.mjs).
//  크롬 · 사파리와 같은 규칙: 차례를 바꾸지 않는다 · 이름이 안 들어가면 그림만 남긴다 · 켜진 탭은 늘 보이고 이름을 지킨다.

export const WTS = {
  name: 92,        // 이름을 단 탭이 읽히는 가장 좁은 폭
  on: 116,         // 켜진 탭(번호 · 그림 · 이름 · 닫기)의 가장 좁은 폭
  icon: 34,        // 그림과 번호만 남은 탭(한 줄 꼴)
  gap: 4,
} as const;

export type WebTabsMode = 'labels' | 'line';
export type WebTabsPlan = { mode: WebTabsMode; named: boolean[] };

/** n 개의 탭을 폭 width 에 세운다. on = 켜진 탭의 자리(없으면 -1). named[i] = 그 탭에 이름을 단다. */
export function planWebTabs(n: number, on: number, width: number): WebTabsPlan {
  const all = (b: boolean): boolean[] => Array.from({ length: n }, () => b);
  const gaps = Math.max(0, n - 1) * WTS.gap;
  const need = (on >= 0 ? WTS.on + (n - 1) * WTS.name : n * WTS.name) + gaps;
  if (!width || n <= 1 || need <= width) return { mode: 'labels', named: all(true) };
  //  한 줄 꼴 — 켜진 탭에 이름을 주고, 남는 폭은 가까운 이웃부터 이름을 준다(앞뒤에 무엇이 있는지가 먼저다).
  const named = all(false);
  let left = width - gaps - n * WTS.icon;
  if (on >= 0) { named[on] = true; left -= WTS.on - WTS.icon; }
  for (let d = 1; d < n && left >= WTS.name - WTS.icon; d++) {
    for (const i of on >= 0 ? [on - d, on + d] : [d - 1]) {
      if (i < 0 || i >= n || named[i] || left < WTS.name - WTS.icon) continue;
      named[i] = true; left -= WTS.name - WTS.icon;
    }
  }
  return { mode: 'line', named };
}
