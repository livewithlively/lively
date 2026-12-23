// 앱 표(v2/apps.ts APPS)의 한 줄이 지금 설 수 있나, 깔린 앱이 그 표의 줄과 같은 문인가 — 순수 판정(#5827).
//  앱 찾기 · 최근 칸 · 고정 칸 · 통합검색이 같은 자를 쓴다. 화면 없이 잰다(scripts/agents-app.test.mjs).

/** 앱 표의 한 줄에서 판정에 쓰는 것. */
export interface GateApp {
  hidden?: boolean;
  /** 클래식 탭 키 — 그 탭이 꺼진 워크스페이스에서는 서지 않는다(navOn — 값을 못 받으면 켜짐). */
  tab?: string | null;
  /** 워크스페이스 스위치 — 그 스위치가 켜진 워크스페이스에서만 선다(featureOn — 값을 못 받으면 꺼짐). */
  needs?: string;
  /** 권한 — 거짓이면 서지 않는다(#6702 미리보기 — 관리 화면의 숨김 규칙과 같은 판정을 앱 표의 줄이 갖고 온다). */
  allow?: () => boolean;
}

/**
 * 이 줄이 지금 설 수 있나.
 *  hidden 이 아니고, 탭이 있으면 그 탭이 켜져 있고, 스위치에 묶였으면 그 스위치가 켜져 있고, 권한을 보는 줄이면 그 권한이 있을 때.
 *  탭과 스위치는 기본이 반대다 — 탭은 예전부터 있던 화면이라 값을 못 받으면 서고, 스위치에 묶인 앱은 새로 들어오는 기능이라 «켰다» 는 답을 받았을 때만 선다.
 */
export function appShownBy(a: GateApp, navOn: (tab: string) => boolean, featureOn: (name: string) => boolean): boolean {
  return !a.hidden && (!a.tab || navOn(a.tab)) && (!a.needs || featureOn(a.needs)) && (!a.allow || a.allow());
}

/**
 * 깔린 앱이 앱 표의 셸 앱과 같은 문인가 — 같으면 앱 찾기는 표의 줄만 세운다(같은 앱이 두 번 서지 않게 · 그림 · 설명 · 최근 · 고정이 그 줄에 달려 있다).
 *  표의 줄이 셸의 화면이든 액자로 싣는 화면이든 같다(증류 앱의 정본 주소는 액자 줄 「수집 · 증류」 다, #6744).
 *  셸이 직접 그리는 앱의 패키지(매니페스트에 system 이 있는 앱)만 본다: id 가 그 줄의 키와 같거나, 정본 주소(system.route)가 그 줄의 주소(#/<route>)와 같을 때.
 *  system 이 없는 앱(세션이 만들었거나 설치한 보통 앱)은 id 가 셸 앱의 키와 같아도 다른 앱이다 — 가리지 않는다.
 *   종전엔 id 만 견줘서, 셸 앱의 키와 같은 id 로 만든 워크스페이스 앱이 앱 찾기에서 사라졌다.
 */
export function shadowedByNative(a: { id: string; system?: { route?: string | null } | null }, natives: ReadonlyArray<{ key: string; route: string }>): boolean {
  if (!a.system) return false;
  const route = a.system.route || '';
  return natives.some((n) => n.key === a.id || (!!route && route === '#/' + n.route));
}

/**
 * 깔린 앱이지만 앱 목록(앱 찾기 · 최근 줄 · 레일 최근 칸 · 곁칸 앱 칸)에는 세우지 않는 앱인가(#6690).
 *  - ai-session: 새 작업 · 세션 목록이 이미 그 문이다.
 *  - 웹 브라우저(셸이 system.renderer 'browser' 로 그리는 앱): 웹은 세션 곁칸의 [웹] 에서만 연다
 *    (원준 2026-12-22 «빼버려 걍 곁칸에만 둬도 될듯»).
 *  목록에서만 빠진다 — 열어 둔 탭(#/i/<인스턴스>)과 옛 주소(#/app/web · #/open/browser)는 그대로 열린다.
 *  system 은 제품에 실린 앱에서만 채워지므로(v2/app-session), 워크스페이스가 만든 앱은 id 가 browser 여도 빠지지 않는다.
 */
export function unlistedInstalled(a: { id: string; system?: { renderer?: string } | null }): boolean {
  return a.id === 'ai-session' || a.system?.renderer === 'browser';
}
