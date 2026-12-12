// connect-helper.ts — 연결 도우미 세션을 알아보는 이름과 갈 곳(#5999 · 2026-12-12 상민 «연결 하나당 세션 하나씩 뜨기보다
//  연결 돕는 에이전트 하나»). 가져오기 문(capabilities/delivery/connect-run.ts)이 이 이름으로 세션을 열고, 세션 대기 알림
//  (awaiting-notifier.ts)이 이 이름으로 알아봐 세션 화면 대신 가져오기로 보낸다 — 사람에게는 가져오기 창이 도우미의 창이다.
//  잎 모듈이다(세션 층이 기능 층을 가져오지 않게).

/** 연결 도우미 세션의 이름. */
export const CONNECT_HELPER_LABEL = "연결 도우미";
/** 연결 도우미가 사람을 기다릴 때 갈 곳 — 세션 화면이 아니라 가져오기. */
export const CONNECT_HELPER_HREF = "#/connect";
