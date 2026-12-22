// 암호 관리(#5918) — 앱에 알릴 «누구 · 켜졌나» 를 정하는 순수 판정(화면 · DOM 없이 시험한다: scripts/vault-autosave-context.test.mjs).
//  ⚠ 내 정보(/api/ui/me · src/capabilities/whoami.ts)의 구성원 열쇠는 `userId` 다 — `member_id` 가 아니다.
//   처음엔 member_id 를 읽어 늘 «모름 → 꺼짐» 이었고, 앱은 어떤 로그인에도 «저장할까요?» 를 묻지 않았다(원준 2026-12-06 «ycombinator 로그인 마쳤는데 …»).
export interface MeLike { userId?: unknown }

/** 지금 알릴 것 — 스위치가 켜져 있고 누구인지 알 때만 on. */
export function autosaveContext(me: MeLike | null | undefined, vaultOn: boolean, ws: string): { on: boolean; member: string; ws: string } {
  const member = me && typeof me.userId === 'string' ? me.userId.trim() : '';
  return vaultOn && member ? { on: true, member, ws } : { on: false, member: '', ws: '' };
}
