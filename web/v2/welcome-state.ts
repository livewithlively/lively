// v2/welcome-state.ts — 처음 설정(#/welcome)의 표식. 화면은 [가져오기] 페이지의 처음 설정 모드(apps/builtin/connect/ui/app.ts)다(#6065·#6207).
//  «끝냈다»의 정본은 서버(whoami 의 welcome_done)다. 아래 localStorage 값은 방금 이 브라우저에서 끝낸 것을 서버보다 먼저 아는 빠른 표식이다.
import { api } from '../core.js';

export const OB_DONE_KEY = 'lively_ob_done';
export function onboardingDone(): boolean { try { return localStorage.getItem(OB_DONE_KEY) === '1'; } catch (_) { return false; } }
/**
 * 처음 설정으로 **자동으로 보냈다**를 서버에 남긴다(#2171). «끝냈다»(onboarded)와 다른 사실이다.
 *  ⚠ 실패해도 삼킨다 — 표식을 못 남겼다고 화면이 안 뜨면 안 된다.
 */
export function markWelcomeSeen(): void {
  void api('/api/ui/me/liv-profile', { method: 'POST', body: JSON.stringify({ welcome_seen: true }) })
    .catch(() => { /* 비치명 */ });
}
/** 미룸 해제 — **사람이 처음 설정을 다시 연 순간**(#2232). 자동 진입은 미룬 사람에게 오지 않으므로 이 화면이 떴다 = 스스로 왔다. */
export function clearWelcomeDeferred(): void {
  void api('/api/ui/me/liv-profile', { method: 'POST', body: JSON.stringify({ welcome_deferred: false }) })
    .catch(() => { /* 비치명 */ });
}
