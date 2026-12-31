// 사이드바는 **지금 화면의 앱 것**이다(#4632, 원준 2026-10-17).
//
//  «사이드바 내용까지가 하나의 앱이야. 한 앱을 실행했는데 다른 앱의 사이드바가 계속 떠있거나, 홈의 사이드바가 떠있는 경우는 없어야한다.
//   앱은 사이드바가 있어도 되고, 없어도 되지만(앱빌더로 만들때는 디폴트가 없는거임) 없을 때에는 사이드바 영역만큼도 다 그 앱이 쓰는게 디폴트야.»
//  종전엔 자료 · 분류체계 · 세션 이력만 제 사이드바를 갖고, 나머지 앱(앱빌더 · 설정 · 리브 · 확인할 것 · 외부 앱 연결 · 대시보드 …)은
//   직전에 고른 구역(대개 홈)의 목록을 그대로 둔 채 가운데만 바뀌었다. 설정은 제 왼쪽 목록까지 있어 사이드바가 둘로 섰다.
//
//  그래서 화면마다 사이드바의 주인을 셋 중 하나로 정한다 — 누가 사이드바를 갖나는 이 표 한 자리가 정한다(main.ts 의 열 접기 · side.ts 의 갈래 · rail.ts 의 켜짐이 읽는다.
//   제 사이드바를 그리는 앱을 늘리면 OWN 과 side.ts render() 의 갈래 · wsHead 의 이름표를 함께 늘린다):
//   · 'section' — 구역(홈 · 세션 목록 · 프로젝트 · 위키)의 목록. 구역의 화면과 그 구역에서 여는 것(세션 · 프로젝트)이다.
//   · 앱 이름 — 그 앱이 제 사이드바를 그린다(자료 · 세션 이력 · 앱빌더).
//   · 'none' — 사이드바가 없는 앱. 사이드바 열을 접고 그 자리까지 앱이 쓴다(레일은 남는다 — 다른 앱 · 구역으로 가는 길).
//     표에 없는 앱은 여기로 온다: 앱의 기본은 «사이드바 없음» 이다. 앱 안에 제 왼쪽 목록이 있으면(설정) 그것이 그 앱의 사이드바다.
//  #6933 — 통합한 앱(컴퍼니 브레인 · 에이전트 · 프로젝트 — lib/product-routes)은 화면마다가 아니라 **앱 하나**로 센다. 제 목록이 있는 화면(지식 · 자료 · 세션 목록 …)은
//   그 목록이 서고, 없는 화면(수집 · 증류, 자동화, 계획, 앱별 휴지통 …)은 그 앱에서 보던 목록이 남는다(sideKeyOfRoute). 종전엔 메뉴를 옮길 때마다 사이드바가 접혔다 펴졌다.
//  ⚠ 입력은 활성 키다(아래 activeKeyOfRoute — 'home' · 's:<id>' · 'p:<id>' · 'builder' · 'app:<클래식 앱>' · 앱 인스턴스는 'app:').
//  ⚠ 좁은 폭(≤900)엔 접을 열이 없다 — 사이드바는 ☰ 로 여는 서랍이다. ☰ 도 그 앱의 사이드바만 연다: 사이드바가 없는 앱에선 ☰ 를 걷는다
//   (원준 2026-10-19 «아니 각자 앱 사이드바로» — 종전엔 구역 목록이 대신 열렸다. mobile.ts setSide). 다른 데로 가는 길은 태블릿은 레일, 폰은 아래 탭 바다.
//   폰 탭 바로 구역을 고르면 그 구역의 목록이 선다 — 사람이 그 구역(구역도 제 사이드바를 가진 화면이다)을 고른 것이다(main.ts owner 훅 · mobile.ts sheetSection).
//  ⚠ 발치도 그 앱의 것이다(side.ts appFoot). 구역 발치 도크(지난 세션 · 휴지통 · 외부 앱 연결)는 #5568 에서 걷었다 — 셋 다 앱이 됐고 문은 앱 찾기다.
import { CLASSIC_PAGES } from './classic-pages.js';
import { builderSeeing } from './builder-flow.js';
import { productLocation, type ProductSection } from './product-routes.js';

export type SideSec = 'home' | 'sess' | 'proj' | 'wiki';
export type OwnSide = 'sources' | 'sessions' | 'builder';
export type SideOwner = 'section' | 'none' | OwnSide;

/** 제 사이드바를 그리는 앱 — 활성 키 → side.ts 의 갈래. */
const OWN: Record<string, OwnSide> = { sources: 'sources', 'app:sessions': 'sessions', builder: 'builder' };
/** 구역과 같은 문(레일의 구역이 여는 그 화면) — 이 화면에선 그 구역의 목록이 선다. 다른 구역을 기억하고 있어도. */
//  분류 편집(#/taxonomy)은 위키의 한 화면이다(#6689) — 구역은 위키이고, 그 화면의 사이드바 줄은 앱 폴더가 준다(side.ts render).
const DOOR: Record<string, SideSec> = { 'app:terminal': 'sess', 'app:projects2': 'proj', 'app:knowledge': 'wiki', taxonomy: 'wiki' };
/** 세션이 사는 화면 — 홈 첫 화면 · 세션 · 프로젝트(그 맨 위 세션으로 가는 문). 위키 목록에는 세션이 없다. */
const isSessionScreen = (ak: string): boolean => ak === 'home' || ak.startsWith('s:') || ak.startsWith('p:');

/**
 * 이 화면의 사이드바 주인.
 * @param ak   활성 키(main.ts activeKeyOf)
 * @param page 주소의 첫 칸 — 활성 키가 'app:'(앱 인스턴스 · 크게 보기 · 처음 설정 · 모르는 주소)일 때만 본다
 */
export function sideOwnerOf(ak: string, page = ''): SideOwner {
  const own = OWN[ak];
  if (own) return own;
  //  #5568 — 지난 세션 · 휴지통은 앱이 됐다(상민님 2026-11-16 «모두 앱 안에 넣고 사이드바에선 지워»). 종전엔 구역 발치 도크가 여는 화면이라 구역 목록이 그대로 섰다.
  //   앱의 기본은 «사이드바 없음» 이라(위) 아래 'none' 으로 떨어진다 — 외부 앱 연결과 같다.
  if (isSessionScreen(ak) || DOOR[ak]) return 'section';
  //  'app:' — 앱 인스턴스(#/i/…)와 크게 보기(#/full/…)는 앱이 화면 가득. 처음 설정(#/welcome)은 가져오기 셸(ob-import)로 선다,
  //   모르는 주소는 셸이 홈을 그린다 — 둘 다 구역 그대로.
  if (ak === 'app:' || ak === '') return page === 'i' || page === 'full' ? 'none' : 'section';
  return 'none';
}

/**
 * 구역 목록이 서는 화면에서 **어느 구역의 목록**인가.
 *  구역은 사람이 고를 때만 바뀐다(rail.ts 머리말 — 홈 목록에서 세션을 열어도 목록이 남는다). 그 기억은 그대로 두고, 그 구역이 이 화면의 것이 아닐 때만 비킨다:
 *  ① 구역과 같은 문(위키 · 프로젝트 · 세션 목록 화면)은 그 구역 — 홈을 기억한 채 지식 링크를 열면 위키 목록이 선다.
 *  ② 세션이 사는 화면에 위키를 기억하고 있으면 홈 — 위키 목록은 세션 화면의 것이 아니다.
 */
export function sectionShown(ak: string, remembered: SideSec): SideSec {
  const door = DOOR[ak];
  if (door) return door;
  if (remembered === 'wiki' && isSessionScreen(ak)) return 'home';
  return remembered;
}

/** 주소 한 줄의 칸들 — 앞의 «#/» 와 «?…» 는 뗀다. */
function routeSegs(route: string): string[] {
  const h = String(route || '').replace(/^#\/?/, '');
  const q = h.indexOf('?');
  return (q >= 0 ? h.slice(0, q) : h).split('/').filter(Boolean);
}
/** 틀린 %-꼴은 그대로 둔다 — 활성 키는 그리기마다 묻는 값이라 여기서 던지면 사이드바 · 탭 크롬이 통째로 멈춘다. */
function safeDecode(s: string): string { try { return decodeURIComponent(s); } catch (_) { return s; } }

/**
 * 주소 하나의 활성 키 — 셸(main.ts activeKeyOf)이 이 함수를 쓴다. 사이드바 주인 · 레일 켜짐 · 탭 크롬이 같은 키를 본다.
 *  구역 키(home) · 세션 's:<id>' · 프로젝트 'p:<id>' · 셸이 직접 그리는 앱(리브 · 확인할 것 · 자료 · 분류체계 · 사용 가이드 · 앱빌더 · 외부 앱 연결 · 지난 세션 · 휴지통)은
 *  제 이름, 클래식 액자는 'app:<앱 키>'(#/app/<키> 또는 옛 첫 칸 → lib/classic-pages), 그 밖(앱 인스턴스 · 크게 보기 · 처음 설정 · 모르는 주소)은 'app:'.
 */
export function activeKeyOfRoute(route: string): string {
  const segs = routeSegs(route);
  const s0 = segs[0];
  if (s0 === 'p') return 'p:' + segs[1];
  if (s0 === 's') return 's:' + safeDecode(segs[1] || '');
  if (s0 === 'liv' || s0 === 'inbox' || s0 === 'taxonomy' || s0 === 'agents' || s0 === 'learn' || s0 === 'builder' || s0 === 'connect' || s0 === 'archive' || s0 === 'trash' || s0 === 'passwords' || s0 === 'agile' || s0 === 'automation' || s0 === 'previews') return s0;
  if (s0 === 'sources' || s0 === 'f') return 'sources';
  if (!s0 || s0 === 'dashboard') return 'home';
  if (s0 === 'app') return 'app:' + segs[1];
  return 'app:' + (CLASSIC_PAGES[s0] || '');
}
/**
 * 이 주소에서 서는 목록의 활성 키. 제 목록이 없는 화면이 통합한 앱의 것이면 그 앱에서 마지막으로 본 목록, 처음이면 메뉴 차례의 첫 목록이다. 그 밖은 제 활성 키 그대로.
 * @param seen   앱 id → 마지막으로 본 목록의 활성 키(noteSideList 가 적는다)
 * @param usable 지금 쓸 수 있는 메뉴인가 — 꺼진 메뉴의 목록은 두지 않는다
 */
export function sideKeyOfRoute(route: string, seen?: ReadonlyMap<string, string>, usable: (s: ProductSection) => boolean = () => true): string {
  const ak = activeKeyOfRoute(route);
  const view = productLocation(route)?.view;
  if (!view || sideOwnerOf(ak) !== 'none') return ak;
  const lists = view.sections.filter(usable).map((s) => activeKeyOfRoute(s.href)).filter((k) => sideOwnerOf(k) !== 'none');
  const last = seen?.get(view.id) || '';
  return lists.includes(last) ? last : lists[0] || ak;
}
/** 제 목록이 있는 화면을 열었으면 그 앱에서 마지막으로 본 목록으로 적는다. */
export function noteSideList(seen: Map<string, string>, route: string): void {
  const ak = activeKeyOfRoute(route);
  const view = productLocation(route)?.view;
  if (view && sideOwnerOf(ak) !== 'none') seen.set(view.id, ak);
}
/** 이 주소의 사이드바 주인 — 'none' 이면 셸이 사이드바 열을 접는다(main.ts applyTabChrome), 앱 이름이면 그 앱이 사이드바를 그린다(side.ts).
 *  key = 서는 목록의 활성 키(sideKeyOfRoute). */
export function sideOwnerOfRoute(route: string, key = sideKeyOfRoute(route)): SideOwner {
  const own = sideOwnerOf(key, routeSegs(route)[0] || '');
  //  앱빌더 ③ 에서 만들고 있는 앱을 실제 화면으로 써 보는 중 — 그 화면은 만들고 있는 앱의 것이라 앱빌더 사이드바를 접는다(lib/builder-flow builderSeeing).
  if (own === 'builder' && builderSeeing(route)) return 'none';
  return own;
}
