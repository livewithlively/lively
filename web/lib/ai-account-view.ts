// lib/ai-account-view.ts — AI 계정 칸(내 설정 · 가져오기의 AI 계정 화면)의 [로그아웃] 잣대 (#5999 · 윤상민 2026-12-14).
//
//  순수다(DOM 을 모른다) — 단추를 세울지와 확인 창의 글만 정한다. 그리기는 me-ai.ts(aiAccountParts — 두 화면이 그 부품 한 벌을 쓴다).
//  서버 문은 POST /api/ui/me/ai-accounts/logout {harness}(terminal/profiles aiAccountLogout — 내 로그인 정보 파일을 지운다).

/** 서버가 준 AI 계정 한 줄에서 이 잣대가 읽는 칸. */
export interface AiAccountIn { key: string; label: string; loggedIn?: boolean | null; canLogout?: boolean; scope?: string }

/**
 * 이 칸에 [로그아웃] 을 세우나 — **서버가 로그인을 확인했고**(loggedIn === true) 내 것만 지울 수 있을 때(canLogout).
 *  로그인 전(false) · 모름(null — 서버가 확인하지 못함) · 서버 공용 계정(지우면 남의 세션까지 끊긴다 — 서버가 canLogout=false 로 준다)에는
 *  세우지 않는다. 눌러도 서버가 409 로 거절할 단추를 내밀지 않는다.
 */
export function showAiLogout(a: AiAccountIn | null | undefined): boolean {
  return !!a && a.loggedIn === true && a.canLogout === true;
}

/**
 * 로그아웃 확인 창의 글 — **멈추는 것과 남는 것**을 말한다.
 *  멈추는 것: 이 계정으로 새 AI 세션을 열 수 없다 · 이 로그인으로 돌던 자료 가져오기(내 AI 계정에 연결한 앱) · 자료 정리가 멈춘다.
 *  남는 것: 지우는 것은 내 로그인 정보뿐이다(다시 로그인하면 이어진다) · 이미 열려 있는 세션은 그 자리에서 끊기지 않을 수 있다
 *   (하네스가 인증을 메모리에 들고 있다 — 서버 aiAccountLogout 머리말).
 *  live = 지금 이 AI 로 도는 내 세션 수(0 이면 그 줄을 줄인다).
 */
export function aiLogoutConfirm(a: Pick<AiAccountIn, 'label'>, live = 0): { title: string; message: string; note: string; confirmText: string } {
  return {
    title: `${a.label} 에서 로그아웃할까요?`,
    message: '이 계정으로 새 AI 세션을 열 수 없고, 이 로그인으로 하던 자료 가져오기 · 자료 정리가 멈춥니다.',
    note: (live > 0 ? `지금 이 AI로 실행 중인 내 세션 ${live}개는 바로 끊기지 않을 수 있습니다. ` : '') + '내 로그인 정보만 지웁니다. 다시 로그인하면 계속 쓸 수 있습니다.',
    confirmText: '로그아웃',
  };
}
