// lib/connect-shared.ts — 가져오기 앱(apps/builtin/connect)과 셸의 다른 화면이 함께 쓰는 조각(#6760). 순수 함수와 글만 둔다.
//  셸에서 쓰는 곳: 관리의 저장소 목록(admin-repos) · 로그인 카드(me-logins) · 로그인하러 보내는 주소(v2/central-login) · 처음 설정 영상(v2/setup-film) · 홈의 이어서 하기(v2/welcome-card).
'use strict';

/** 처음 설정의 세 걸음과, 안 해도 되는 걸음에 붙는 말 — 가져오기의 처음 설정 띠와 홈의 «이어서 하기» 카드가 같이 쓴다. */
export const SETUP_STEPS = ['AI 연결', '파일 올리기', '쓰던 앱 연결'] as const;
export const SETUP_OPTIONAL = '선택';

/**
 * 코드 저장소가 사는 곳 — 줄 하나가 한 곳이다(2026-12-08 원준 «코드 저장소도 지원하는 연결처를 로고로 쫙»).
 *  저장소 등록은 git 주소 하나면 되므로 어느 git 서버든 된다. 목록에서 골라 넣는 길(repo_discover)이 있는 곳이 깃허브 · 깃랩이고,
 *  그 밖은 «다른 Git 저장소» 한 줄이다(주소를 직접 넣는다).
 *  (#6539 · 원준 2026-12-17) 이름을 «다른 Git 서버» 에서 «다른 Git 저장소» 로 — 데이터베이스 묶음의 «다른 데이터베이스» 와 같은 꼴로,
 *   그 묶음의 끝에서 목록에 없는 곳을 받는다. 깃허브 주소의 저장소는 주소로 세므로(codeHostOf) 이 줄이 아니라 깃허브 줄에 선다.
 */
export const CODE_HOSTS: ReadonlyArray<{ id: string; icon: string; label: string }> = [
  { id: 'github', icon: 'github', label: '깃허브' },
  { id: 'gitlab', icon: 'gitlab', label: '깃랩' },
  { id: 'other', icon: 'git', label: '다른 Git 저장소' },
];
/** 저장소 주소 → 어느 줄인가. https · ssh(git@host:…) 둘 다 읽는다. 못 읽으면 other. */
export function codeHostOf(url: string | null | undefined): string {
  const s = String(url ?? '').trim().toLowerCase();
  const m = /^(?:[a-z][a-z0-9+.-]*:\/\/)?(?:[^@/]*@)?([^/:?#]+)/.exec(s);
  const host = m ? m[1]! : '';
  if (host === 'github.com' || host.endsWith('.github.com') || /(^|\.)github\./.test(host)) return 'github';
  if (/(^|[.-])gitlab([.-]|$)/.test(host)) return 'gitlab';
  return 'other';
}
/**
 * (#6539 · 원준 2026-12-17 «우리 저장소도 다른 Git 저장소가 아니라 깃허브 아래로») 등록된 저장소 중 그 줄(host)에 서는 것만 —
 *  첫 화면의 줄별 숫자(hubTiles)와 상세의 목록이 **같은 잣대(codeHostOf)** 로 나뉜다. 깃허브 주소의 저장소는 깃허브 상세에서,
 *  깃랩은 깃랩 상세에서 보고, «다른 Git 저장소» 상세에는 그 밖의 서버와 주소가 아직 없는 저장소만 남는다.
 *  host 가 없으면 나누지 않는다(관리탭의 옛 패널 — 전부). 목록을 못 받았으면(null) 빈 목록이다. 받은 차례는 그대로.
 */
export function reposAt<T extends { clone_url?: string | null }>(repos: readonly T[] | null | undefined, host?: string | null): T[] {
  const all = Array.isArray(repos) ? repos.filter((r): r is T => !!r) : [];
  return host ? all.filter((r) => codeHostOf(r.clone_url) === host) : all;
}
/** (순수) 서버의 온보딩 상태가 «이 사람이 지금 그 차례를 돌 수 있다» 인가 — on · can_run 이 정확히 true 이고 끝나지 않았을 때만. 모르는 꼴은 거짓. */
export function teamLandingOn(v: unknown): boolean {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  return o.on === true && o.can_run === true && o.done !== true;
}
/**
 * 웹에서 고른 칸을 앱으로 넘기는 열쇠(lively://open?take=… · #/connect?take=…) — 앱 키 꼴만 · 겹치지 않게 · 12개까지.
 *  desktop/main/deep-link.mjs 의 take 와 같은 꼴이다(두 곳이 갈리면 넘긴 칸이 조용히 사라진다).
 */
export const TAKE_KEY = /^[a-z0-9][a-z0-9_-]{0,39}$/;
/**
 * 카탈로그의 «준비 중» 이 **지금도** 유효한가 (#4211).
 *  · soon 이 없으면 준비 중이 아니다.
 *  · soonUntilReady 인 앱은 서버가 그 커넥터 줄에 `ready: true` 를 실어 보낼 때만 준비 중을 걷는다.
 *    ready 를 **모르면**(옛 게이트웨이·필드 없음) 표 그대로 둔다 — 모르는 것을 «열렸다» 로 읽으면 눌러도 안 되는 카드를 내민다.
 *  종전엔 구글의 준비 중이 화면에 박혀 있어, 매니지드에 릴레이·클라이언트가 갖춰져도 **코드를 다시 배포해야** 열렸다.
 */
export function catalogSoon(svc: { soon?: string; soonUntilReady?: boolean }, connector: { ready?: unknown } | null | undefined): boolean {
  if (!svc.soon) return false;
  if (!svc.soonUntilReady) return true;
  return !(connector && connector.ready === true);
}
