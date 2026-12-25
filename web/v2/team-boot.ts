// v2/team-boot.ts — 팀 온보딩으로 들어온 사람의 앱이 켜질 때, 온보딩 창이 서기까지의 약 1초를 덮는다(#6783).
//  종전에는 왼쪽 목록 → [가져오기] 뼈대 → [가져오기] 본문이 차례로 비친 뒤에야 창이 섰다(QA 실측 2026-12-25: 목록 0.35초 · 뼈대 0.5초 · 본문 0.08초).
//  덮개는 온보딩 창과 같은 바탕색 · 같은 자리의 빈 창이다(public/styles/41-onboarding.css body.team-boot). body 의 class 하나라 어느 묶음에서든 걷는다:
//   · 온보딩 창이 섰다 · 세울 차례가 없다 — 가져오기 앱(apps/builtin/connect/ui/app.ts)이 걷는다.
//   · 그 앱이 서지 못했다 — 여기 상한이 걷는다(덮개가 화면을 막은 채 남지 않게).
import { el, state } from '../core.js';
import { TEAM_BOOT_CLASS, TEAM_BOOT_MAX_MS, type TeamBootFacts, teamBootNow } from '../lib/team-boot-rules.js';
import { inDesktopApp } from './app-gate.js';
import { onboardingDone } from './welcome-state.js';

export function coverTeamBoot(switched: boolean): void {
  if (!teamBootNow({ desktop: inDesktopApp(), done: onboardingDone(), switched, hash: location.hash, me: state.me as TeamBootFacts['me'] })) return;
  const wait = el('div', { class: 'team-boot-wait', role: 'status', 'aria-label': '여는 중' }) as HTMLElement;   // 1초 넘게 걸릴 때만 보인다(CSS 지연)
  document.body.append(wait);
  document.body.classList.add(TEAM_BOOT_CLASS);
  setTimeout(() => { document.body.classList.remove(TEAM_BOOT_CLASS); wait.remove(); }, TEAM_BOOT_MAX_MS);
}
