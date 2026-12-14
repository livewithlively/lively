// 데스크톱 앱의 사람 로그인 넘겨받기(#6238 · src/auth/desktop-login.ts) — 로그인 안 된 브라우저가 [계속] 을 누르면
//  서버가 넘김 값을 쿠키에 쥐고 이 화면의 로그인(/ui/?desktop_login=1#/login)으로 보낸다. 로그인을 마친 화면은 이 표지를 보고
//  넘김 입구로 **값 없이** 돌아간다(서버가 쿠키의 값으로 앱에 코드를 보낸다). 순수 판정만 둔다.
//  ⚠ 돌아가는 곳은 고정 경로 하나다 — 주소의 값으로 정하지 않는다(열린 리디렉트가 되지 않게).
export const DESKTOP_LOGIN_RESUME = '/api/ui/desktop-login';
const MARK = 'desktop_login';

/** 이 화면이 넘김 도중의 로그인인가 — 주소 쿼리에 desktop_login=1. */
export function desktopLoginPending(search: string): boolean {
  try { return new URLSearchParams(String(search || '')).get(MARK) === '1'; } catch { return false; }
}

/** 회사 계정(OIDC) 로그인 뒤 돌아올 곳 — 넘김 도중이면 표지를 함께 싣는다(로그인 화면의 해시는 싣지 않는다). */
export function oidcReturnTo(search: string, hash: string): string {
  const h = hash && hash.indexOf('#/login') !== 0 ? hash : '';
  return '/ui/' + (desktopLoginPending(search) ? `?${MARK}=1` : '') + h;
}
