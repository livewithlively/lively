// v2/recent-sess.ts — «최근 세션» 의 순서를 정하는 시각 한 자리(#6835) — 순수 함수.
//
//  원준 2026-12-24: «보통 사람들이 기대하는 순서는 가장 최근에 완료되어서 알림이 뜬거나, 최근에 이 세션에서 무언가 시켰거나 그런거 아닌가?»
//  종전엔 lastSeen(마지막 활동)으로 세웠다. 그 값은 도는 동안 계속 «지금» 으로 밀린다. 그래서 (실측 2026-12-24, 원준 계정)
//   · 켜 둔 프로그램이 있는 셸 세션이 95시간째 맨 위였다 — 17시간 넘게 아무도 안 연 세션이다.
//   · 도는 세션들이 늘 위를 다 차지해, 방금 끝나 알림이 온 세션이 홈의 세 줄 밖으로 밀렸다.
//  여기서는 **사람에게 일어난 일의 때**로 센다:
//   · 도는 세션 — 내가 마지막으로 시킨 때. 끝났다가 스스로 다시 도는 세션이면 직전에 끝난 때와 견줘 늦은 쪽(다시 돈다고 아래로 떨어지지 않게).
//   · 끝난 세션 · 답을 기다리는 세션 — 그렇게 된 때(= 알림이 온 때). 그때의 lastSeen 이 이 값이다.
//   · 셸 세션 — 시킨 말도 끝난 턴도 없다. 내가 마지막으로 연 때.
//  ⚠ 이 값은 «최근 세션» 의 것이다. [세션 목록] 표의 「마지막 활동」 열과 사이드바는 lastSeen 그대로 쓴다(열 이름이 그 뜻이다).
import { lastViewedAt } from '../session-status.js';

export interface RecentSessLike {
  lastSeen: number;
  createdAt?: number;
  /** 대화 기록이 말하는 마지막 활동(ms, sess-merge.ts). 기록은 턴 끝에만 올라와, 도는 동안엔 «직전에 끝난 때» 다. */
  logAt?: number;
  raw?: { harness?: string; working?: boolean; awaiting?: boolean; lastPromptAt?: number; lastAttached?: number; lastViewed?: number } | null;
}

/** 이 세션에서 나에게 마지막으로 일이 있었던 때(ms). 모르면 lastSeen. */
export function recentAt(s: RecentSessLike): number {
  const r = s.raw || {};
  const asked = (Number(r.lastPromptAt) || 0) * 1000;
  const opened = Math.max(Number(s.createdAt) || 0, lastViewedAt(r) * 1000);
  const seen = Number(s.lastSeen) || 0;
  if (r.harness === 'shell') return Math.max(asked, opened) || seen;
  if (r.working && !r.awaiting) return Math.max(asked, Number(s.logAt) || 0) || opened || seen;
  return Math.max(asked, seen);
}

/** 최근 것부터. 같은 때면 들어온 차례. */
export function sortRecentSess<T extends RecentSessLike>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => recentAt(b) - recentAt(a));
}
