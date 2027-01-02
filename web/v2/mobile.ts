// v2/mobile.ts — 새 셸의 **모바일 크롬**(#1777, 상민님 2026-08-19 "모바일 화면 대응 — 특히 세션뷰" · #4088 폰 전면 정비).
//
//  ≤900px 에선 세 칸 그리드(사이드바 | 가운데 | 우패널)를 그대로 둘 수 없다 — 390px 폰에서 사이드바 220px 를 빼면
//  대화창이 164px 로 남는다(실측). 그래서 폭이 좁으면:
//   · 가운데가 화면 전부를 쓴다(1열).
//   · 사이드바 = 왼쪽 **서랍**(오프캔버스). ☰ 로 열고, 배경 탭·Esc·**어디로든 이동**(hashchange)하면 닫힌다.
//   · 우패널(타임라인) = 오른쪽 서랍. 맨 윗줄 오른쪽 [타임라인] 으로 연다. no-aside 화면(앱 프레임)에선 버튼이 없다.
//   · 상단 바 하나(.v2-mbar): 이전 셸 호환용 — 새 셸은 ☰·[타임라인] 을 창 맨 윗줄로 옮겨 이 바는 비어 있다(숨김).
//  데스크톱(>900px)에선 바·배경막이 display:none 이고 서랍 클래스도 무시된다(40-v2.css) — 데스크톱 그림은 그대로다.
//  판정은 CSS 미디어쿼리 하나(MQ)와 같은 문턱을 JS 도 본다(matchMedia) — 두 곳이 어긋나면 서랍이 열렸는데 안 보인다.
//
//  ── 폰(≤640px, #4088 원준 2026-09-19 "슬랙 웹·모바일 뷰 참고 — 반응형이 아니라 레이아웃을 다시") ────────────
//   태블릿까지는 위 서랍 셸이 맞는데, 폰에선 왼쪽 끝 레일(56px)이 폭의 14% 를 늘 먹고 서랍은 그 옆에 쪽문처럼 열렸다.
//   슬랙 모바일 문법으로 바꾼다:
//   · ⚠ #5820(원준 2026-11-27 «하단바 공간 아까워 — 싹 없애고 모든 앱 안으로») — **아래 탭 바는 없다.** 구역(홈 · 세션 목록 · 프로젝트 · 위키)과
//     [나] 는 맨 윗줄의 [모든 앱](⊞)이 여는 앱 찾기 맨 위 「바로가기」 줄로 옮겼다(apps.ts setLaunchpadHub). 아래 옛 설명은 그 전의 것이다.
//   · 종전: **아래 탭 바**(.v2-mtabs) 가 구역을 맡는다 — [홈] [AI 세션] [프로젝트] [위키] [나](#5615 — 종전 [더보기]). 레일은 없다.
//     ([확인할 것] 탭은 #4180 에서 뺐다 — 레일과 같은 표(railSections)를 읽으므로 저절로 빠졌고, 알림은 홈의 종이 든다.
//      폰에선 종을 누르면 「확인할 것」 화면(#/inbox)이 열린다. 종은 #5615 부터 폰 맨 윗줄 오른쪽에 늘 선다 — 어느 화면에서든.)
//   · 구역 탭을 누르면 그 구역의 **목록이 화면 한 장**으로 선다(사이드바 서랍을 전폭으로) — 슬랙의 「홈」탭이 채널 목록인 것과
//     같다. 목록에서 하나를 고르면 본문이 전폭으로 열리고, 같은 탭을 다시 누르면 목록으로 돌아온다.
//   · [나] = 맨 윗줄 오른쪽 내 얼굴 — 누르면 그 자리에서 작은 메뉴가 펼쳐진다(#6761 — 종전엔 아래에서 올라오는 판). 프로필 · 내 설정 · 사용 가이드 셋뿐이다.
//   · 맨 윗줄은 [워크스페이스] [☰?] [검색] [종] [타임라인?] 한 줄(#5615) — 슬랙 모바일 홈 머리의 «워크스페이스 아이콘 + 찾기».
//     ☰ 는 그 화면(앱)에 제 사이드바가 있을 때만. 홈에서도 선다(#5820 — 탭 바를 걷었으니 홈의 세션 목록 사이드바로 가는 문이 ☰ 하나다). 뒤로·앞으로는 브라우저 몫.
//   · 맨 윗줄 오른쪽에 [모든 앱](⊞, #5820) — 어느 화면에서든 앱 찾기를 연다. 탭 바가 하던 «다른 데로 가는 길» 이 이 단추다.
//   JS 짝은 이 파일, CSS 짝은 public/styles/50-mobile.css(≤640 블록). 문턱은 PHONE_MQ 하나다.
import { onPeopleChanged, personAvatarFields } from '../lib/avatar.js';
import { el, focusMovedIntoFrame, personName, profileAvatar, state, sv } from '../core.js';
import { ICONS, icon } from './icons.js';
import { appByKey, appHref, closeLaunchpad, openLaunchpad, setLaunchpadHub } from './apps.js';
import { openMeModal } from './me-modal.js';
import { notifyBell } from './notify-bell.js';
import { omniOpen } from './omni.js';
import { docFullPane, exitDocFull } from './doc-full.js';   // #7089 문서만 크게 보기
import { applySideShut, foldWide, nativeBarsSide, onNativeBars } from './native-bars.js';
import { mountPhoneChrome, type PhoneMenu } from './phone-chrome.js';
import { phoneDock, type DockPage } from './phone-dock.js';
import { routeKey } from './tabs.js';
import { openWorkspaceMenu, workspaceFace, workspaceInfo } from './switcher.js';
import { closeWorkspacePopover, setRailSection, type RailSection } from './rail.js';
import { productLocation, productOn } from '../lib/product-routes.js';

export const MOBILE_MQ = '(max-width: 900px)';   // = 40-v2.css 모바일 블록의 문턱(종전 우패널 숨김 문턱과 같다 — 태블릿 세로 포함)
import { PHONE_MQ } from '../lib/phone-layout.js';
import { deviceStore } from './shell-prefs.js';
export { PHONE_MQ };
/** #4443 폰을 세웠거나 눕혔다 = 폭 ≤640, 또는 좁은 폭(≤900)인데 높이가 ≤500. 곁칸 서랍에 독을 안 세우고 «크게 보기» 를 화면 전체로 띄우는 문턱.
 *  50-mobile.css 의 같은 이름 블록(«폰 · 눕힌 폰»)과 같은 값이다. 눕힌 폰은 폭이 태블릿 쪽(641~900)이라 PHONE_MQ 만으로는 안 잡힌다. */
export const HANDSET_MQ = '(max-width: 640px), (max-width: 900px) and (max-height: 500px)';

export interface MobileChrome {
  bar: HTMLElement;
  scrim: HTMLElement;
  /** 폰 아래 탭 바(#4088) — 호출자가 #v2-root 맨 뒤에 끼운다. >640px 에선 CSS 가 숨긴다. */
  tabs: HTMLElement;
  /** 이전 셸 호환용 — 전달된 탭 줄을 모바일 바로 옮기고 데스크톱에서 제자리로 돌린다. 새 셸은 호출하지 않는다. */
  adoptStrip(strip: HTMLElement, restore: () => void): void;
  /** 우측 서랍 버튼 — false 면 숨긴다(no-aside 화면). */
  setAside(on: boolean): void;
  /** 우측 서랍을 연다 — 곁칸에 무언가를 실었을 때(미리보기). 데스크톱에선 상주 열이라 할 일이 없다. */
  openAside(): void;
  /** 열려 있는 우측 서랍을 화면 폭 전체로 넓히거나 원래 폭으로 줄인다(#7089). 닫으면 원래 폭으로 돌아간다. 폰은 서랍이 이미 화면 폭이라 단추가 없다. */
  toggleAsideWide(): void;
  /** 우측 서랍이 넓혀졌나를 알린다 — 부르면 곧바로 한 번 알리고, 돌려주는 함수로 뗀다. */
  watchAsideWide(fn: (wide: boolean) => void): () => void;
  /** 사이드바 서랍을 연다 — 폰 세션 화면은 맨 윗줄(☰)을 걷으므로 세션 머리줄의 ≡ 가 이걸 부른다(#4229 후속). 사이드바가 없는 앱에선 열지 않는다(setSide).
   *  펼친 접는 아이폰(#6915)은 서랍이 아니라 늘 서 있는 칸이라, 같은 단추가 그 칸을 접고 편다. */
  openSide(): void;
  /** 늘 서 있는 사이드바의 상태를 알린다(#6915) — 펴짐 true · 접힘 false · 서랍을 쓰는 화면이면 null. 부르면 곧바로 한 번 알리고, 돌려주는 함수로 뗀다. */
  watchSide(fn: (open: boolean | null) => void): () => void;
  /** 지금 화면(앱)에 사이드바가 있나(#4632) — false 면 좁은 폭(≤900)에서 ☰ 를 걷고 서랍을 열지 않는다. 넓은 폭의 그 단추(레일 여닫이)는 그대로다.
   *  원준 2026-10-19 «아니 각자 앱 사이드바로» — ☰ 는 그 앱의 사이드바만 연다. 사이드바가 없는 앱에서 구역 목록을 대신 띄우지 않는다
   *  (다른 데로 가는 길은 태블릿은 레일, 폰은 아래 탭 바다). 부르지 않은 셸은 종전대로(있다). */
  setSide(on: boolean): void;
  /** 사이드바 서랍 여닫이(☰) — 데스크톱 앱에선 이 단추가 창 맨 윗줄 맨 왼쪽으로 간다(#1954 3차). */
  menuBtn: HTMLElement;
  /** 우측 서랍 여닫이([타임라인]) — 브라우저 셸은 이 단추도 창 맨 윗줄 오른쪽 끝으로 옮긴다(#4088). */
  asideBtn: HTMLElement;
  /** 폰 맨 윗줄 왼쪽 끝의 워크스페이스 타일(#5615) — 누르면 워크스페이스 메뉴(전환·설정·추가). 폰 밖에선 CSS 가 숨긴다. */
  wsBtn: HTMLElement;
  /** 폰 맨 윗줄 오른쪽의 종(#5615) — 「확인할 것」. 폰 밖에선 CSS 가 숨긴다(넓은 폭은 홈 머리줄의 종이 맡는다). */
  bellBtn: HTMLElement;
  profileBtn: HTMLElement;
  /** 폰 맨 윗줄의 [모든 앱](#5820) — 앱 찾기를 연다. 그 맨 위 「바로가기」 줄이 옛 아래 탭 바(홈 · 세션 목록 · 프로젝트 · 위키 · 나)다. 폰 밖에선 CSS 가 숨긴다. */
  appsBtn: HTMLElement;
  /** 활성 탭의 주소에 따라 워크스페이스 타일과 폰 독을 맞춘다. */
  setRoute(route: string): void;
  /** 우측 서랍이 무엇인가 — 우패널(타임라인)인가, 칸 셸의 곁칸(자료·지식·타임라인)인가. 단추의 아이콘·이름이 따라 바뀐다(#4088 후속). */
  setAsideKind(kind: 'timeline' | 'panes'): void;
  /** 우측 서랍으로 열릴 **실제 판**(칸 셸의 곁칸) — 열 때 초점을 여기로 보낸다. null 이면 우패널(.v2-aside). */
  setAsideTarget(target: HTMLElement | null): void;
  /** 문턱(≤900)을 넘나들 때 — 셸이 활성 탭의 크롬(서랍 단추)을 다시 맞춘다. 돌려주는 함수로 뗀다. */
  onChange(fn: () => void): () => void;
  /** 아래 탭 바의 켜짐을 지금 상태로 맞춘다 — 레일을 다시 그릴 때(main.ts drawSide) 함께 부른다. */
  syncTabs(): void;
  closeAll(): void;
  isMobile(): boolean;
  isPhone(): boolean;
  /** 폰 아래 탭 바로 연 구역 목록(서랍)의 구역 — 그 서랍이 열려 있는 동안만. 사람이 고른 목록이라 지금 화면의 앱 사이드바보다 앞선다(#4632). */
  sheetSection(): RailSection | null;
  /** 탭 바로 연 구역 목록 서랍이 닫혔다 — 셸이 사이드바를 다시 그려 지금 화면(앱)의 것으로 되돌린다. 안 그리면 다음 ☰ 에 그 구역 목록이 남는다. */
  onSheetClosed(fn: () => void): void;
}

const FOLD_SESSION_STORE = deviceStore('lively_v2_fold_session_side');   // 펼친 접는 아이폰의 세션 화면에서 사이드바를 접어 두었나(#6915)
const FOLD_STORE = deviceStore('lively_v2_fold_side');                   // 같은 기기의 그 밖의 화면(홈 · 세션 목록 · 프로젝트 · 위키 …)에서(#7088)

/** #v2-root 에 모바일 크롬을 단다. bar 는 root 맨 앞, scrim·tabs 는 맨 뒤에 호출자가 끼운다(그리드 열 순서를 안 건드리게). */
export function mountMobileChrome(root: HTMLElement, side: HTMLElement, aside: HTMLElement): MobileChrome {
  const mq = window.matchMedia(MOBILE_MQ);
  const pmq = window.matchMedia(PHONE_MQ);
  const isMobile = (): boolean => mq.matches;
  const isPhone = (): boolean => pmq.matches;

  // 아이콘 — 라인, 채움 없음(DS 규약). 24 뷰박스, 사이드바·탭과 같은 붓.
  const mkIcon = (paths: string[]): SVGElement => sv('svg', { viewBox: '0 0 24 24', class: 'v2-mbar-ic', 'aria-hidden': 'true' }, ...paths.map((d) => sv('path', { d })));
  const menuBtn = el('button', { class: 'v2-mbar-btn v2-mbar-menu', type: 'button', 'aria-label': '탐색 열기', 'aria-expanded': 'false', 'aria-controls': 'v2-side' },
    //  좁은 폭 = ☰(서랍) · 넓은 폭 = 패널 아이콘(레일 여닫기 — 슬랙 창 맨 윗줄 맨 왼쪽의 그것, #2016). 둘 중 하나만 보인다(CSS).
    sv('svg', { viewBox: '0 0 24 24', class: 'v2-mbar-ic v2-mbar-ic--m', 'aria-hidden': 'true' }, sv('path', { d: 'M4 7h16M4 12h16M4 17h16' })),
    sv('svg', { viewBox: '0 0 24 24', class: 'v2-mbar-ic v2-mbar-ic--w', 'aria-hidden': 'true' }, sv('path', { d: ICONS.panel })),
    //  #5807 — 사이드바가 없는 앱 화면(넓은 폭 · 브라우저)에선 이 단추가 검색이 된다(접고 펼 사이드바가 없으니 그 자리를 검색이 쓴다). 그림은 CSS 가 고른다(47-v2-rail.css).
    sv('svg', { viewBox: '0 0 24 24', class: 'v2-mbar-ic v2-mbar-ic--s', 'aria-hidden': 'true' }, sv('path', { d: ICONS.search }))) as HTMLButtonElement;
  //  제목은 두지 않는다(#1954 3차 상민님) — 창 맨 윗줄은 폭이 넓든 좁든 **같은 것**이어야 한다.
  //  지금 무엇을 보고 있는지는 좌측 목록의 활성 행이 이미 말하고, 화면 제목은 본문 문패가 든다.
  const slot = el('div', { class: 'v2-mbar-slot' });
  //  아이콘 둘 중 하나만 보인다(47-v2-rail.css): 우패널(타임라인) ↔ 칸 셸의 곁칸(폴더 — 자료가 그 서랍의 첫 탭이다, #4088 후속).
  const tlIcon = mkIcon(['M12 4v16', 'M12 8h6', 'M12 14h6', 'M6 6h2', 'M6 12h2', 'M6 18h2']); tlIcon.classList.add('v2-mbar-ic--tl');
  const pnIcon = mkIcon([ICONS.folder]); pnIcon.classList.add('v2-mbar-ic--pn');
  const asideBtn = el('button', { class: 'v2-mbar-btn v2-mbar-aside', type: 'button', 'aria-label': '타임라인 열기', 'aria-expanded': 'false', 'aria-controls': 'v2-aside', title: '이 화면의 타임라인' },
    tlIcon, pnIcon) as HTMLButtonElement;
  //  #5615 폰 맨 윗줄 왼쪽 끝 = 워크스페이스 타일(슬랙 모바일 홈 머리의 그것). 누르면 레일과 같은 워크스페이스 메뉴.
  //   ⚠ 종전엔 폰에서 이 메뉴에 닿을 길이 하나도 없었다 — 워크스페이스 설정 · 전환 · 추가 · 받은 초대가 전부 레일에만 있었다.
  const wsBtn = el('button', { class: 'v2-mbar-btn v2-mws', type: 'button', 'aria-haspopup': 'menu' }) as HTMLButtonElement;
  const paintWs = (): void => {
    const w = workspaceInfo();
    wsBtn.replaceChildren(workspaceFace(w as never, 'v2-mws-face'), el('span', { class: 'v2-mws-name', text: w.name }), mkIcon(['M8 10l4 4 4-4']));
    const label = `${w.name} 워크스페이스: 바꾸기 · 설정`;
    wsBtn.setAttribute('aria-label', label); wsBtn.title = label;
  };
  paintWs();
  wsBtn.addEventListener('click', (e: Event) => { e.stopPropagation(); closeAll(); openWorkspaceMenu(wsBtn); });
  //  종 — 홈 머리줄의 그것과 같은 부품(notify-bell.ts). 폰에선 누르면 「확인할 것」 화면으로 간다.
  const bellBtn = notifyBell();
  bellBtn.classList.add('v2-mbar-bell');
  //  #5820 [모든 앱] — 옛 아래 탭 바의 다섯 칸은 앱 찾기 맨 위 「바로가기」 줄로 갔다. 그 문을 어느 화면에서든 닿게 맨 윗줄에 둔다.
  const appsBtn = el('button', { class: 'v2-mbar-btn v2-mbar-apps', type: 'button', 'aria-label': '모든 앱', title: '모든 앱 · 홈 · 세션 목록 · 프로젝트 · 지식 · 나', 'aria-haspopup': 'dialog' },
    icon('apps', 'v2-mbar-ic')) as HTMLButtonElement;
  appsBtn.addEventListener('click', (e: Event) => { e.stopPropagation(); closeAll(); openLaunchpad(); });
  const profileBtn = el('button', { class: 'v2-mbar-btn v2-mbar-profile', type: 'button', 'aria-label': '내 프로필과 설정', 'aria-haspopup': 'menu' }) as HTMLButtonElement;
  const paintProfile = (): void => {
    const me: any = state.me || {};
    profileBtn.replaceChildren(profileAvatar(me.avatar, personName(me) || '나', me.userId, 'v2-mbar-avatar', { char: me.avatar_char, color: me.avatar_color }));
  };
  paintProfile();
  //  내 얼굴을 다른 기기(컴퓨터)에서 바꾸면 명부만 새로 온다 — 상단 바가 읽는 state.me 도 같은 값으로 맞춘다(#6761).
  onPeopleChanged(() => {
    const mine = state.me && personAvatarFields((state.me as any).userId);
    if (mine) Object.assign(state.me as any, mine);
    paintProfile(); paintWs();
  });
  profileBtn.addEventListener('click', (e: Event) => { e.stopPropagation(); toggleMe(); });

  let asideTarget: HTMLElement | null = null;
  const bar = el('div', { class: 'v2-mbar' }, menuBtn, slot, asideBtn) as HTMLElement;
  const scrim = el('div', { class: 'v2-scrim', hidden: true, 'aria-hidden': 'true' }) as HTMLElement;
  side.id = side.id || 'v2-side';
  aside.id = aside.id || 'v2-aside';
  // 서랍 자체가 포커스를 받을 수 있어야 열었을 때 초점이 안으로 들어간다(검색칸에 바로 주면 iOS 키보드가 튀어 오른다).
  side.tabIndex = -1; aside.tabIndex = -1;

  type Which = 'side' | 'aside';
  let open: Which | null = null;
  let meOpen = false;   // 내 얼굴 메뉴(#6761)
  let sheetSec: RailSection | null = null;   // 탭 바로 연 구역 목록 — 서랍을 닫거나 ☰ 로 열면 지운다
  let sideOn = true;   // 지금 화면(앱)에 사이드바가 있나(setSide) — 없으면 좁은 폭의 ☰ 를 걷는다
  const sheetEndFns = new Set<() => void>();
  let asideWide = false;   // 우측 서랍을 화면 폭 전체로 넓혔나(#7089) — 펼친 접는 아이폰은 서랍이 400px 이라 자료 · 웹이 화면의 반에만 섰다
  const wideFns = new Set<(wide: boolean) => void>();
  const setAsideWide = (on: boolean): void => {
    if (asideWide === on) return;
    asideWide = on;
    root.classList.toggle('m-aside-wide', on);
    for (const fn of wideFns) fn(on);
  };
  const paint = (byKey = false): void => {
    if (open !== 'aside') { exitDocFull(); setAsideWide(false); }   // 서랍이 닫히면 그 안에서 크게 보던 것도 원래 크기로(#7089)
    root.classList.toggle('m-key', byKey);   // Esc 로 닫았을 때만 — 그때는 전환 없이 닫는다(안 12)
    root.classList.toggle('m-side', open === 'side');
    root.classList.toggle('m-aside', open === 'aside');
    root.classList.toggle('m-me', meOpen);
    profileBtn.setAttribute('aria-expanded', String(meOpen));
    mePop.hidden = !meOpen;
    scrim.hidden = !open;
    asideBtn.setAttribute('aria-expanded', String(open === 'aside'));
    paintFoldSide();
    paintTabs();
  };
  // returnFocus — 키보드(Esc)로 닫았을 때만 연 버튼으로 초점을 돌려준다(서랍이 닫혔는데 초점이 보이지 않는 곳에 남으면 키보드·
  //  스크린리더 사용자가 길을 잃는다). 손가락으로 닫았을 땐 초점을 흘려보낸다 — 버튼에 초점을 주면 브라우저가 포커스 링을 그린다.
  const closeAll = (returnFocus = false): void => {
    if (!open && !meOpen) return;
    const was = open;
    const wasMe = meOpen;
    const hadSheet = !!sheetSec;
    open = null; meOpen = false; sheetSec = null; paint(returnFocus);
    if (hadSheet) for (const f of sheetEndFns) { try { f(); } catch (_) { /* 다시 그리기가 깨져도 닫기는 끝난다 */ } }
    //  내 얼굴 메뉴도 같은 규칙 — Esc 로 닫았으면 초점을 연 단추로 돌려준다(메뉴가 hidden 이 되면 초점이 body 로 떨어진다).
    if (!was) {
      if (wasMe && returnFocus) profileBtn.focus({ preventScroll: true });
      else if (mePop.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
      return;
    }
    const panel = was === 'side' ? side : (asideTarget || aside);
    if (returnFocus) { (was === 'side' ? menuBtn : asideBtn).focus({ preventScroll: true }); }
    else if (panel.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
  };
  //  펼친 접는 아이폰(#6915)은 사이드바가 본문 왼쪽에 늘 서 있다 — 서랍으로 열지 않고 그 자리에서 접고 편다.
  //  자료는 화면 안에 제 목록이 있어 사이드바(출처 나무)를 접어 두고 시작한다 — 그 화면에서만 ☰ 가 펴는 쪽이다(52-fold.css ④).
  //  세션(터미널) 화면과 그 밖의 화면은 따로 기억한다 — 터미널을 넓게 쓰려고 접었어도 홈에는 다음 세션을 고를 목록이 서 있다.
  //  단추는 목록이 있는 화면마다 왼쪽 위 끝 **같은 자리**에 있다(#7088, 원준 2026-12-30 «지금 못접는고아님?» — 종전엔 세션 머리줄에만 있어 홈에서는 접을 길이 안 보였다).
  //   접은 세션 화면에서만 세션 이름 앞의 단추(session-chat.ts .sc-side)가 이 일을 맡는다(52-fold.css 5-1절).
  let onSession = false, foldOff = false, foldSessionOff = false;
  const foldMemory = (key: string): boolean => { try { return localStorage.getItem(key) === '1'; } catch (_) { return false; } };   // 못 읽으면 편 채로 시작한다
  const rememberFold = (key: string, off: boolean): void => { try { localStorage.setItem(key, off ? '1' : '0'); } catch (_) { /* 이번 화면은 된다 */ } };
  foldSessionOff = foldMemory(FOLD_SESSION_STORE); foldOff = foldMemory(FOLD_STORE);
  const foldBtn = el('button', { class: 'v2-foldbtn', type: 'button', 'aria-controls': side.id, onclick: () => toggleFoldSide() }, mkIcon([ICONS.panel])) as HTMLButtonElement;
  root.append(foldBtn);
  const sideFns = new Set<(open: boolean | null) => void>();
  const onSources = (): boolean => !!root.querySelector('.v2-main > .v2-tabpane:not([hidden]) .v2-src');
  const foldSideOpen = (): boolean => sideOn && open !== 'aside' && (onSources() ? root.classList.contains('fold-side-own') : !(onSession ? foldSessionOff : foldOff));
  const sideState = (): boolean | null => (foldWide() ? foldSideOpen() : null);
  const paintFoldSide = (): void => {
    root.classList.toggle('fold-side-off', onSession ? foldSessionOff : foldOff);
    const s = sideState();
    menuBtn.setAttribute('aria-expanded', String(s ?? open === 'side'));
    root.classList.toggle('fold-sess', onSession);
    foldBtn.hidden = s === null || !sideOn || open === 'aside';   // 목록이 없는 화면 · 자료 칸이 목록 자리를 쓰는 동안에는 접을 것이 없다
    const label = s ? '사이드바 접기' : '사이드바 펴기';
    foldBtn.setAttribute('aria-expanded', String(!!s)); foldBtn.setAttribute('aria-label', label); foldBtn.title = label;
    applySideShut(!foldBtn.hidden && !s);
    for (const fn of sideFns) fn(s);
  };
  //  제 목록을 가진 화면(자료)은 모듈을 나중에 받아 늦게 붙는다 — 붙었다고 알리면 다시 센다. 안 그러면 탭 글자가 접기 단추 밑에 깔린다(#6920).
  root.addEventListener('lively:own-list', () => paintFoldSide());
  const toggleFoldSide = (): void => {
    const on = !foldSideOpen();
    if (open === 'aside') closeAll();   // 자료 칸이 열려 있으면 목록 자리를 그 칸이 쓰고 있다 — 칸을 닫고 목록을 편다
    if (onSources()) root.classList.toggle('fold-side-own', on);
    else if (onSession) { foldSessionOff = !on; rememberFold(FOLD_SESSION_STORE, !on); }
    else { foldOff = !on; rememberFold(FOLD_STORE, !on); }
    paintFoldSide();
  };
  const openOne = (w: Which): void => {
    if (!isMobile()) return;
    if (w === 'side' && foldWide()) { if (!foldSideOpen()) toggleFoldSide(); return; }
    open = w; meOpen = false; paint();
    const panel = w === 'side' ? side : (asideTarget || aside);
    panel.focus({ preventScroll: true });
    // 사이드바 트리는 수백 행 — 지금 보는 행이 보이게 살짝 굴린다(열린 뒤라야 굴릴 스크롤 상자가 화면 안에 있다).
    if (w === 'side') { const on = side.querySelector<HTMLElement>('.v2-tree .on'); if (on) on.scrollIntoView({ block: 'center' }); }
  };
  //  사이드바가 없는 앱이면 좁은 폭의 ☰ 를 걷는다 — 걷는 것은 CSS 다(47-v2-rail.css .v2-mbar-menu.no-side, ≤900 만). 넓은 폭의 같은 단추(레일 여닫이, main.ts)는
  //   그대로 서야 해서 hidden 이 아니라 문턱 안에서만 듣는 표지로 둔다 — 회전 · 창 크기 바꾸기로 문턱을 넘나들어도 JS 없이 맞는다.
  const paintMenu = (): void => { menuBtn.classList.toggle('no-side', !sideOn); };
  menuBtn.addEventListener('click', () => {   // ☰ = 지금 화면(앱)의 사이드바 — 없는 앱이면 아무것도 안 연다
    if (open === 'side') { closeAll(); return; }
    if (!sideOn) return;
    if (foldWide()) { toggleFoldSide(); return; }
    sheetSec = null; openOne('side');
  });
  asideBtn.addEventListener('click', () => (open === 'aside' ? closeAll() : openOne('aside')));
  scrim.addEventListener('click', () => closeAll());
  document.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key === 'Escape' && exitDocFull()) { e.stopPropagation(); return; }   // 크게 보던 문서부터 — 서랍은 그대로 남는다
    if (e.key === 'Escape' && (open || meOpen)) { e.stopPropagation(); closeAll(true); }
  }, true);

  // ── 끌어서 닫기(Emil 레퍼런스 안 12) — 판정은 Vaul(emilkowalski/vaul src/constants.ts · index.tsx) 그대로 ──
  //  속도 > 0.4px/ms 또는 끈 거리 ≥ 크기의 25% 면 닫는다 · 여는 쪽으로는 로그 감쇠 · 스크롤 뒤 100ms 잠금.
  //  끄는 동안에는 CSS 변수가 아니라 transform 을 직접 쓴다(변수는 자식 전부의 스타일을 다시 계산시킨다).
  //  여닫는 상태(open)는 건드리지 않는다 — 닫힘 판정이 서면 closeAll() 을 부를 뿐이다.
  const VELOCITY_THRESHOLD = 0.4, CLOSE_THRESHOLD = 0.25, SCROLL_LOCK_TIMEOUT = 100, DRAG_SLOP = 6;
  const dampen = (v: number): number => 8 * (Math.log(v + 1) - 2);
  const dragBound = new WeakSet<HTMLElement>();
  /** panel 을 axis('y' = 아래로 · 'x' = sign 쪽으로) 끌어 닫는다. scroller = 그 안에서 세로로 스크롤되는 상자(없으면 null). */
  function bindDrag(panel: HTMLElement, axis: 'x' | 'y', sign: 1 | -1, scroller: () => HTMLElement | null, isOpen: () => boolean): void {
    if (dragBound.has(panel)) return; dragBound.add(panel);
    let start: { x: number; y: number; id: number } | null = null, t0 = 0, dragging = false, d = 0, size = 0, lastScroll = 0;
    panel.addEventListener('scroll', () => { lastScroll = performance.now(); }, { capture: true, passive: true });
    const set = (px: number): void => { panel.style.transform = axis === 'y' ? `translate3d(0,${px}px,0)` : `translate3d(${px * sign}px,0,0)`; };
    panel.addEventListener('pointerdown', (e: PointerEvent) => {
      if (!isOpen() || e.button > 0) return;
      if ((e.target as Element).closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return;
      if (String(window.getSelection() || '').length > 0) return;   // 글자를 고르는 중이면 끌지 않는다
      start = { x: e.clientX, y: e.clientY, id: e.pointerId }; t0 = performance.now(); dragging = false; d = 0;
    });
    panel.addEventListener('pointermove', (e: PointerEvent) => {
      if (!start) return;
      const dx = (e.clientX - start.x) * (axis === 'x' ? sign : 1), dy = e.clientY - start.y;
      const main = axis === 'y' ? dy : dx, cross = axis === 'y' ? dx : dy;
      if (!dragging) {
        if (Math.abs(cross) > DRAG_SLOP && Math.abs(cross) >= Math.abs(main)) { start = null; return; }   // 다른 방향 — 스크롤에 넘긴다
        if (Math.abs(main) < DRAG_SLOP) return;
        const sc = axis === 'y' ? scroller() : null;
        if (sc && sc.contains(e.target as Node) && (sc.scrollTop !== 0 || performance.now() - lastScroll < SCROLL_LOCK_TIMEOUT || main < 0)) { start = null; return; }
        dragging = true; size = axis === 'y' ? panel.offsetHeight : panel.offsetWidth;
        try { panel.setPointerCapture(start.id); } catch (_) { /* 이미 놓인 포인터 */ }
        panel.setAttribute('data-dragging', ''); root.classList.add('m-dragging');
      }
      d = main;
      set(d >= 0 ? d : Math.min(dampen(-d) * -1, 0));
      scrim.style.opacity = String(1 - Math.max(0, d) / size);
    });
    const end = (): void => {
      if (!start) return;
      const was = dragging, v = Math.abs(d) / Math.max(1, performance.now() - t0);
      start = null; dragging = false;
      if (!was) return;
      const swallow = (ev: Event): void => { ev.stopPropagation(); ev.preventDefault(); };   // 끈 손을 뗀 것이 누름이 되지 않게
      panel.addEventListener('click', swallow, true); setTimeout(() => panel.removeEventListener('click', swallow, true), 50);
      panel.removeAttribute('data-dragging'); root.classList.remove('m-dragging');
      panel.style.transform = ''; scrim.style.opacity = '';   // 손을 뗀 자리에서 CSS 전환(0.5s)이 이어받는다
      if (d > 0 && (v > VELOCITY_THRESHOLD || d >= size * CLOSE_THRESHOLD)) closeAll();
    };
    panel.addEventListener('pointerup', end); panel.addEventListener('pointercancel', end);
  }
  bindDrag(side, 'x', -1, () => null, () => open === 'side');
  bindDrag(aside, 'x', 1, () => null, () => open === 'aside' && !asideTarget);
  // 서랍 안에서 어디로든 가면 닫는다 — 링크(프로젝트·세션·리브·앱)와 런치패드 버튼. 펼침 화살표·필터·돋보기는 stopPropagation 이라 안 닫힌다.
  //  같은 곳을 다시 누르면 hashchange 가 없으므로 클릭에서도 닫아야 한다.
  side.addEventListener('click', (e: Event) => {
    const t = e.target as HTMLElement | null;
    if (t && t.closest && t.closest('a[href], .v2-apps-btn, .v2-ws-item, .v2-ws-team-open')) closeAll();
  });
  aside.addEventListener('click', (e: Event) => {
    const t = e.target as HTMLElement | null;
    if (t && t.closest && t.closest('a[href]')) closeAll();
  });
  window.addEventListener('hashchange', () => closeAll());

  // ── 구역 · [나] — 앱 찾기의 「바로가기」 줄(#5820, 종전 폰 아래 탭 바 #4088) ─────────────────────────
  //  원준 2026-11-27 «하단바 홈 세션목록 프로젝트 위키 — 싹 없애고 모든 앱 보는 버튼 안으로. 하단바 공간 아까워 항상».
  //   그래서 아래 탭 바는 서지 않는다. 같은 다섯 칸(레일과 같은 표 railSections + [나])이 앱 찾기 맨 위에 선다 — 폰에서만.
  //   구역 칸을 누르면 종전 탭과 똑같이 움직인다: 홈은 화면으로 가고, 세션 목록 · 프로젝트 · 위키는 그 구역의 목록(사이드바)을 화면 한 장으로 연다.
  //  ⚠ .v2-mtabs 는 남는다 — 하단 독을 얹는 높이 0 의 받침이다(50-mobile.css). main.ts 잠금(#5058)도 이 이름을 읽는다.
  const tabs = el('div', { class: 'v2-mtabs' }) as HTMLElement;
  const mePop = el('div', { class: 'v2-mepop', tabindex: '-1', hidden: true, role: 'menu', 'aria-label': '내 메뉴' }) as HTMLElement;
  let dockPage: DockPage | null = null;
  let dockReady = false;
  const selectDock = (page: DockPage): void => {
    closeAll();
    switch (page) {
      case 'home': onSectionTap('home'); break;
      case 'sessions': location.hash = '#/app/sessions'; break;
      case 'projects': setRailSection('proj', { navigate: true }); break;
      case 'sources': location.hash = '#/sources'; break;
      case 'search': omniOpen(); break;
    }
  };
  const dock = phoneDock(selectDock);
  mountPhoneChrome(root, dock.el, { workspace: wsBtn, profile: profileBtn, menu: menuBtn, apps: appsBtn, aside: asideBtn }, selectDock,
    { profileMenu: () => meMenu(), closeSheets: () => { closeWorkspacePopover(); closeAll(); }, closePad: () => closeLaunchpad() });
  tabs.append(dock.el);
  root.append(mePop);   // 받침(.v2-mtabs)이 아니라 셸에 — 맨 윗줄에 붙어 서는 메뉴다
  function onSectionTap(sec: RailSection): void {
    if (!isPhone() && !foldWide()) return;
    //  홈은 **화면**이다(목록이 아니라) — 그 화면으로 간다. 이미 그 구역이면 setRailSection 이 changed=false 라
    //   navigate 를 명시해야 주소가 옮겨진다.
    if (sec === 'home') { closeAll(); setRailSection(sec, { navigate: true }); return; }
    //  세션 목록 · 프로젝트 · 위키는 **목록**이다 — 사이드바(그 구역의 목록)를 화면 한 장으로 연다.
    meOpen = false;
    sheetSec = sec;   // 먼저 적는다 — setRailSection 이 사이드바를 다시 그리는데, 그때 이 구역의 목록이 서야 한다(앱 화면 · 구역과 같은 문 위에서도)
    setRailSection(sec, { navigate: false });
    openOne('side');
  }
  //  ── 내 얼굴 메뉴(#6761, 원준 2026-12-23 «아래에서 목록 튀어나오는 거 하지 말고 슬랙처럼») ─────────────────
  //   종전 [나] 판은 화면 아래에서 올라왔고 워크스페이스 · 모든 앱 · 확인할 것 · 리브까지 늘어놓았다 — 전부 다른 자리에 문이 있다
  //   (워크스페이스는 왼쪽 위 단추 · 모든 앱과 알림은 홈). 그래서 **나에 관한 것만** 남긴다: 내 얼굴(프로필) · 내 설정 · 사용 가이드.
  //   아이폰 앱(iOS 26)에서는 이 항목을 상단 바의 시스템 메뉴가 그대로 받아 그린다(phone-chrome.ts profile.menu) — 여기 그림은 브라우저 · 안드로이드 · 구형 앱 몫이다.
  function meMenu(): PhoneMenu {
    const me: any = state.me || {};
    const guide = productOn(state.me, 'learn') && appByKey('learn');
    return {
      title: personName(me) || '나', subtitle: String(me.email || ''),
      items: [
        { action: 'settings', title: '내 설정', symbol: 'gearshape', icon: 'gear', run: () => openMeModal() },
        ...(guide ? [{ action: 'guide', title: guide.title, symbol: 'info.circle', icon: 'info', run: () => { location.hash = appHref(guide); } }] : []),
      ],
      run: () => openMeModal({ tab: 'profile' }),
    };
  }
  function toggleMe(): void {
    if (!isPhone() && !foldWide()) return;
    if (meOpen) { closeAll(); return; }
    const m = meMenu(), me: any = state.me || {};
    const pick = (run: () => void) => (): void => { closeAll(); run(); };
    mePop.replaceChildren(
      el('button', { class: 'v2-mepop-me', type: 'button', role: 'menuitem', onclick: pick(m.run) },
        profileAvatar(me.avatar, m.title, me.userId, 'v2-mepop-ava', { char: me.avatar_char, color: me.avatar_color }),
        el('span', { class: 'v2-mepop-tt' }, el('b', { text: m.title }), m.subtitle ? el('span', { text: m.subtitle }) : null)),
      ...m.items.map((it) => el('button', { class: 'v2-mepop-row', type: 'button', role: 'menuitem', onclick: pick(it.run) }, icon(it.icon, 'v2-ic v2-mepop-ic'), el('span', { text: it.title }))));
    open = null; meOpen = true; paint();
    mePop.focus({ preventScroll: true });   // 키보드 · 화면 읽기는 메뉴로 바로 들어간다. 항목이 아니라 메뉴에 둔다 — 앱 상단 바에서 열면 첫 항목에 초점 테두리가 생겼다
  }
  //  바깥을 누르면 닫는다. 연 단추 자신은 그 click 이 닫으므로 비켜 준다(안 그러면 닫혔다 다시 열린다).
  //   닫는 그 누름은 뒤의 것을 누르지 않는다(iOS 메뉴와 같다) — 메뉴를 물리려다 세션이나 링크가 열리면 안 된다.
  let eatClick = false;
  document.addEventListener('pointerdown', (e: PointerEvent) => {
    const t = e.target as Node | null;
    eatClick = meOpen && !!t && !mePop.contains(t) && !profileBtn.contains(t);
    if (eatClick) closeAll();
  }, true);
  document.addEventListener('click', (e: MouseEvent) => { if (eatClick) { eatClick = false; e.stopPropagation(); e.preventDefault(); } }, true);
  window.addEventListener('blur', () => { if (meOpen && focusMovedIntoFrame()) closeAll(); });   // 액자(앱 화면) 안을 눌렀다 — 그 누름은 이 문서에 오지 않는다
  function paintTabs(): void {
    const on = isPhone() && dockReady && open !== 'aside' && !nativeBarsSide();   // 막대가 옆 열에 있으면 아래 독은 자리를 내준다
    dock.el.hidden = !on;
    root.classList.toggle('phone-has-dock', on);
    if (on || nativeBarsSide()) dock.sync(dockPage);
  }
  //  앱 찾기 「바로가기」 줄(#5820) — 폰에서만 선다. 칸을 누르면 앱 찾기를 닫고 종전 탭과 같은 일을 한다.
  // Main destinations live in the dock; profile lives in the header.
  setLaunchpadHub(() => null);

  // 탭 줄 입양 — 모바일이면 바 가운데, 아니면 제자리. 회전·리사이즈로 문턱을 넘나들 때마다 옮긴다(DOM 이동이라 탭 상태는 그대로).
  let strip: { el: HTMLElement; restore: () => void } | null = null;
  const placeStrip = (): void => {
    if (!strip) return;
    if (isMobile()) { if (strip.el.parentElement !== slot) slot.replaceChildren(strip.el); }
    else if (strip.el.parentElement === slot) strip.restore();
  };
  // 창이 넓어지면(회전·리사이즈) 서랍 상태를 버린다 — 데스크톱 그리드에 m-side 가 남아 있으면 안 된다.
  const changeFns = new Set<() => void>();
  const onMq = (): void => { if (!mq.matches) closeAll(); placeStrip(); for (const fn of [...changeFns]) { try { fn(); } catch (_) { /* 한 구독이 넘어져도 나머지는 간다 */ } } };
  if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onMq); else (mq as any).addListener(onMq);
  //  폰 문턱을 벗어나면 내 얼굴 메뉴도 접는다 — 단추가 사라지는데 메뉴만 떠 있으면 안 된다.
  //  문서를 크게 보는 중이면 닫지 않는다(#7089) — 기기를 펴고 접어도 보던 문서가 그 화면에 맞춰 남는다.
  onNativeBars(() => { if (!docFullPane()) closeAll(); onPmq(); });
  const onPmq = (): void => { if (!pmq.matches && meOpen) closeAll(); else paintTabs(); paintFoldSide(); };
  if (typeof pmq.addEventListener === 'function') pmq.addEventListener('change', onPmq); else (pmq as any).addListener(onPmq);

  return {
    bar, scrim, tabs, isMobile, isPhone, closeAll: () => closeAll(),
    //  ⚠ 서랍이 열렸는지(open)로 거르지 않는다 — 탭을 누르면 사이드바를 먼저 그리고(setRailSection → drawSide) 서랍은 그다음에 연다.
    //   그 그리기에서 null 이면 서랍에 앱 사이드바가 선다(폰 실측). 닫으면(closeAll) · ☰ 로 열면 지워지므로 이 값이 남아 있는 동안은 탭으로 연 서랍이다.
    sheetSection: () => sheetSec,
    onSheetClosed(fn: () => void): void { sheetEndFns.add(fn); },
    adoptStrip(el0: HTMLElement, restore: () => void): void { strip = { el: el0, restore }; placeStrip(); },
    setAside(on: boolean): void {
      asideBtn.hidden = !on;
      if (!on && open === 'aside') closeAll();
    },
    openAside(): void { if (isMobile() && !asideBtn.hidden && open !== 'aside') openOne('aside'); },
    toggleAsideWide(): void { if (open === 'aside') setAsideWide(!asideWide); },
    watchAsideWide(fn): () => void { wideFns.add(fn); fn(asideWide); return () => { wideFns.delete(fn); }; },
    openSide(): void { if (!sideOn) return; if (foldWide()) toggleFoldSide(); else if (open !== 'side') openOne('side'); },
    watchSide(fn): () => void { sideFns.add(fn); fn(sideState()); return () => { sideFns.delete(fn); }; },
    setSide(on: boolean): void {
      sideOn = on;
      paintMenu(); paintFoldSide();
      //  ☰ 로 연 서랍(그 앱의 사이드바)이 남아 있으면 닫는다. 탭 바로 연 구역 목록(sheetSec)은 사람이 고른 것이라 둔다.
      if (!on && open === 'side' && !sheetSec) closeAll();
    },
    setAsideKind(kind: 'timeline' | 'panes'): void {
      const panes = kind === 'panes';
      asideBtn.classList.toggle('is-panes', panes);
      asideBtn.setAttribute('aria-label', panes ? '자료·우측 사이드바 열기' : '타임라인 열기');
      asideBtn.title = panes ? '이 세션의 자료·지식·타임라인' : '이 화면의 타임라인';
    },
    setAsideTarget(target: HTMLElement | null): void { if (docFullPane() !== target) exitDocFull(); asideTarget = target; if (target) bindDrag(target, 'x', 1, () => null, () => open === 'aside' && asideTarget === target && !docFullPane()); },
    onChange(fn: () => void): () => void { changeFns.add(fn); return () => { changeFns.delete(fn); }; },
    syncTabs(): void { paintTabs(); paintFoldSide(); },
    menuBtn, asideBtn, wsBtn, bellBtn, appsBtn, profileBtn,
    setRoute(route: string): void {
      const key = routeKey(route);
      dockReady = true;
      onSession = key.startsWith('s:');
      paintFoldSide();
      //  통합한 앱의 화면은 그 앱의 칸에 둔다(#6933) — 계획 · 스크럼은 프로젝트, 지난 세션은 세션. 그 밖에 홈에서 연 앱은 홈에 남는다.
      const at = productLocation(route);
      const screen = at?.section.screen || '';
      if (key.startsWith('p:') || at?.view.id === 'projects') dockPage = 'projects';
      else if (['terminal', 'sessions', 'archive'].includes(screen)) dockPage = 'sessions';
      else dockPage = screen === 'sources' ? 'sources' : 'home';
      paintTabs();
      paintProfile();
      paintWs();   // 워크스페이스 이름 · 얼굴은 설정 모달에서 바뀔 수 있다 — 화면을 옮길 때마다 다시 칠한다(싸다)
    },
  };
}
