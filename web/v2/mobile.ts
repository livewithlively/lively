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
//   · [나] = 슬랙의 [You] — 내 카드 · 워크스페이스(바꾸기 · 설정) · 확인할 것 · 모든 앱 · 사용 가이드가 아래 판(.v2-msheet)으로.
//   · 맨 윗줄은 [워크스페이스] [☰?] [검색] [종] [타임라인?] 한 줄(#5615) — 슬랙 모바일 홈 머리의 «워크스페이스 아이콘 + 찾기».
//     ☰ 는 그 화면(앱)에 제 사이드바가 있을 때만. 홈에서도 선다(#5820 — 탭 바를 걷었으니 홈의 세션 목록 사이드바로 가는 문이 ☰ 하나다). 뒤로·앞으로는 브라우저 몫.
//   · 맨 윗줄 오른쪽에 [모든 앱](⊞, #5820) — 어느 화면에서든 앱 찾기를 연다. 탭 바가 하던 «다른 데로 가는 길» 이 이 단추다.
//   JS 짝은 이 파일, CSS 짝은 public/styles/50-mobile.css(≤640 블록). 문턱은 PHONE_MQ 하나다.
import { onPeopleChanged } from '../lib/avatar.js';
import { installSelectionMotion } from '../lib/selection-motion.js';
import { LIV_ENTRY_VISIBLE } from '../lib/liv-entry.js';   // #4970 리브 진입점 숨김
import { el, personName, profileAvatar, state, sv } from '../core.js';
import { ICONS, icon } from './icons.js';
import { appByKey, appHref, openLaunchpad, setLaunchpadHub } from './apps.js';
import { openMeModal } from './me-modal.js';
import { notifyBell } from './notify-bell.js';
import { unreadCount } from './notifications.js';
import { omniOpen } from './omni.js';
import { mountPhoneChrome } from './phone-chrome.js';
import { phoneDock, type DockPage } from './phone-dock.js';
import { routeKey } from './tabs.js';
import { openWorkspaceMenu, workspaceFace, workspaceInfo } from './switcher.js';
import { openWorkspaceSettingsNow, setRailSection, type RailSection } from './rail.js';

export const MOBILE_MQ = '(max-width: 900px)';   // = 40-v2.css 모바일 블록의 문턱(종전 우패널 숨김 문턱과 같다 — 태블릿 세로 포함)
export const PHONE_MQ = '(max-width: 640px)';    // = 50-mobile.css 폰 블록의 문턱 — 아래 탭 바가 서는 폭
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
  /** 사이드바 서랍을 연다 — 폰 세션 화면은 맨 윗줄(☰)을 걷으므로 세션 머리줄의 ≡ 가 이걸 부른다(#4229 후속). 사이드바가 없는 앱에선 열지 않는다(setSide). */
  openSide(): void;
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

/** #v2-root 에 모바일 크롬을 단다. bar 는 root 맨 앞, scrim·tabs 는 맨 뒤에 호출자가 끼운다(그리드 열 순서를 안 건드리게). */
export function mountMobileChrome(root: HTMLElement, side: HTMLElement, aside: HTMLElement): MobileChrome {
  installSelectionMotion(document);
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
  const appsBtn = el('button', { class: 'v2-mbar-btn v2-mbar-apps', type: 'button', 'aria-label': '모든 앱', title: '모든 앱 · 홈 · 세션 목록 · 프로젝트 · 위키 · 나', 'aria-haspopup': 'dialog' },
    icon('apps', 'v2-mbar-ic')) as HTMLButtonElement;
  appsBtn.addEventListener('click', (e: Event) => { e.stopPropagation(); closeAll(); openLaunchpad(); });
  const profileBtn = el('button', { class: 'v2-mbar-btn v2-mbar-profile', type: 'button', 'aria-label': '내 프로필과 설정', 'aria-haspopup': 'dialog' }) as HTMLButtonElement;
  const paintProfile = (): void => {
    const me: any = state.me || {};
    profileBtn.replaceChildren(profileAvatar(me.avatar, personName(me) || '나', me.userId, 'v2-mbar-avatar', { char: me.avatar_char, color: me.avatar_color }));
  };
  paintProfile();
  onPeopleChanged(() => { paintProfile(); paintWs(); });
  profileBtn.addEventListener('click', (e: Event) => { e.stopPropagation(); toggleSheet(); });

  let asideTarget: HTMLElement | null = null;
  const bar = el('div', { class: 'v2-mbar' }, menuBtn, slot, asideBtn) as HTMLElement;
  const scrim = el('div', { class: 'v2-scrim', hidden: true, 'aria-hidden': 'true' }) as HTMLElement;
  side.id = side.id || 'v2-side';
  aside.id = aside.id || 'v2-aside';
  // 서랍 자체가 포커스를 받을 수 있어야 열었을 때 초점이 안으로 들어간다(검색칸에 바로 주면 iOS 키보드가 튀어 오른다).
  side.tabIndex = -1; aside.tabIndex = -1;

  type Which = 'side' | 'aside';
  let open: Which | null = null;
  let sheetOpen = false;
  let sheetSec: RailSection | null = null;   // 탭 바로 연 구역 목록 — 서랍을 닫거나 ☰ 로 열면 지운다
  let sideOn = true;   // 지금 화면(앱)에 사이드바가 있나(setSide) — 없으면 좁은 폭의 ☰ 를 걷는다
  const sheetEndFns = new Set<() => void>();
  const paint = (byKey = false): void => {
    root.classList.toggle('m-key', byKey);   // Esc 로 닫았을 때만 — 그때는 전환 없이 닫는다(안 12)
    root.classList.toggle('m-side', open === 'side');
    root.classList.toggle('m-aside', open === 'aside');
    root.classList.toggle('m-sheet', sheetOpen);
    scrim.hidden = !open && !sheetOpen;
    menuBtn.setAttribute('aria-expanded', String(open === 'side'));
    asideBtn.setAttribute('aria-expanded', String(open === 'aside'));
    paintTabs();
  };
  // returnFocus — 키보드(Esc)로 닫았을 때만 연 버튼으로 초점을 돌려준다(서랍이 닫혔는데 초점이 보이지 않는 곳에 남으면 키보드·
  //  스크린리더 사용자가 길을 잃는다). 손가락으로 닫았을 땐 초점을 흘려보낸다 — 버튼에 초점을 주면 브라우저가 포커스 링을 그린다.
  const closeAll = (returnFocus = false): void => {
    if (!open && !sheetOpen) return;
    const was = open;
    const wasSheet = sheetOpen;
    const hadSheet = !!sheetSec;
    open = null; sheetOpen = false; sheetSec = null; paint(returnFocus);
    if (hadSheet) for (const f of sheetEndFns) { try { f(); } catch (_) { /* 다시 그리기가 깨져도 닫기는 끝난다 */ } }
    //  [나] 판도 같은 규칙 — Esc 로 닫았으면 초점을 연 단추([나])로 돌려준다(판이 hidden 이 되면 초점이 body 로 떨어진다).
    if (!was) { if (wasSheet && returnFocus) appsBtn.focus({ preventScroll: true }); return; }
    const panel = was === 'side' ? side : (asideTarget || aside);
    if (returnFocus) { (was === 'side' ? menuBtn : asideBtn).focus({ preventScroll: true }); }
    else if (panel.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
  };
  const openOne = (w: Which): void => {
    if (!isMobile()) return;
    open = w; sheetOpen = false; paint();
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
    sheetSec = null; openOne('side');
  });
  asideBtn.addEventListener('click', () => (open === 'aside' ? closeAll() : openOne('aside')));
  scrim.addEventListener('click', () => closeAll());
  document.addEventListener('keydown', (e: KeyboardEvent) => { if (e.key === 'Escape' && (open || sheetOpen)) { e.stopPropagation(); closeAll(true); } }, true);

  // ── 끌어서 닫기(Emil 레퍼런스 안 12) — 판정은 Vaul(emilkowalski/vaul src/constants.ts · index.tsx) 그대로 ──
  //  속도 > 0.4px/ms 또는 끈 거리 ≥ 크기의 25% 면 닫는다 · 여는 쪽으로는 로그 감쇠 · 스크롤 뒤 100ms 잠금.
  //  끄는 동안에는 CSS 변수가 아니라 transform 을 직접 쓴다(변수는 자식 전부의 스타일을 다시 계산시킨다).
  //  여닫는 상태(open · sheetOpen)는 건드리지 않는다 — 닫힘 판정이 서면 closeAll() 을 부를 뿐이다.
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
  //  ⚠ .v2-mtabs 는 남는다 — [나] 판을 얹는 높이 0 의 받침이다(50-mobile.css). main.ts 잠금(#5058)도 이 이름을 읽는다.
  const tabs = el('div', { class: 'v2-mtabs' }) as HTMLElement;
  const sheet = el('div', { class: 'v2-msheet', hidden: true, role: 'dialog', 'aria-label': '나' }) as HTMLElement;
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
  mountPhoneChrome(root, dock.el, { workspace: wsBtn, profile: profileBtn, menu: menuBtn, apps: appsBtn, aside: asideBtn }, selectDock);
  bindDrag(sheet, 'y', 1, () => sheet.querySelector('.v2-msheet-list'), () => sheetOpen);
  tabs.append(dock.el, sheet);
  function onSectionTap(sec: RailSection): void {
    if (!isPhone()) return;
    //  홈은 **화면**이다(목록이 아니라) — 그 화면으로 간다. 이미 그 구역이면 setRailSection 이 changed=false 라
    //   navigate 를 명시해야 주소가 옮겨진다.
    if (sec === 'home') { closeAll(); setRailSection(sec, { navigate: true }); return; }
    //  세션 목록 · 프로젝트 · 위키는 **목록**이다 — 사이드바(그 구역의 목록)를 화면 한 장으로 연다.
    sheetOpen = false;
    sheetSec = sec;   // 먼저 적는다 — setRailSection 이 사이드바를 다시 그리는데, 그때 이 구역의 목록이 서야 한다(앱 화면 · 구역과 같은 문 위에서도)
    setRailSection(sec, { navigate: false });
    openOne('side');
  }
  //  ── [나] 판(#5615, 원준 2026-11-19 «폰 화면을 처음부터 다시 — 슬랙 참고») ─────────────────────────────
  //   종전 [더보기] 판은 앱 아홉 줄 + 프로필 한 줄을 늘어놓은 잡동사니였고, **워크스페이스로 가는 줄이 없었다** — 레일에만 있던
  //   워크스페이스 메뉴(설정 · 전환 · 추가 · 받은 초대)가 폰에서 통째로 사라졌다(레일을 걷으며 옮겨 두지 않았다).
  //   슬랙 모바일의 [You] 탭과 같은 자리로 다시 짠다: 맨 위 내 카드 → 워크스페이스 묶음 → 나머지 문 몇 개.
  //   앱은 여기 늘어놓지 않는다 — 홈의 「최근에 연 앱」과 [모든 앱](런치패드)이 맡는다(같은 목록을 두 자리에 두지 않는다).
  //   #5820 — 이 판은 이제 앱 찾기의 「바로가기」 [나] 칸이 연다(아래 탭 바가 없다). 화면 맨 아래에서 올라온다.
  function buildSheet(): void {
    const chev = (): SVGElement => sv('svg', { viewBox: '0 0 24 24', class: 'v2-msheet-go', 'aria-hidden': 'true' }, sv('path', { d: 'M9 6l6 6-6 6' }));
    const row = (ic: Element, label: string, attrs: Record<string, unknown>, tag: 'a' | 'button' = 'button', sub?: string, tail?: Element | null): HTMLElement =>
      el(tag, { class: 'v2-msheet-row', ...(tag === 'button' ? { type: 'button' } : {}), ...attrs }, ic,
        el('span', { class: 'v2-msheet-tt' }, el('span', { class: 'v2-msheet-t', text: label }), sub ? el('span', { class: 'v2-msheet-sub', text: sub }) : null),
        tail || null, chev()) as HTMLElement;
    const group = (title: string | null, ...rows: Array<HTMLElement | null>): HTMLElement =>
      el('div', { class: 'v2-msheet-grp' }, title ? el('div', { class: 'v2-msheet-gt', text: title }) : null, ...rows);
    const me: any = state.me || {};
    const myName = personName(me) || '나';
    const w = workspaceInfo();
    const n = unreadCount();
    const guide = appByKey('learn');
    const wsRow = row(workspaceFace(w as never, 'v2-msheet-wsface'), w.name, {
      'aria-haspopup': 'menu',
      //  메뉴는 레일과 같은 하나(rail.openWorkspacePopover) — 폰에선 화면 아래에서 올라오는 판으로 선다(50-mobile.css .v2-wspop).
      onclick: (e: Event) => { e.stopPropagation(); closeAll(); openWorkspaceMenu(wsRow); },
    }, 'button', '워크스페이스 바꾸기 · 추가 · 받은 초대');
    sheet.replaceChildren(
      el('div', { class: 'v2-msheet-h' }, el('span', { class: 'v2-msheet-ht', text: '나' }),
        el('button', { class: 'v2-msheet-x', type: 'button', 'aria-label': '닫기', onclick: () => closeAll() }, icon('x', 'v2-mtab-ic'))),
      el('div', { class: 'v2-msheet-list' },
        //  내 카드 — 누르면 [나] 창(프로필 · 계정 · 화면 · 알림 · AI 계정 · 고급 설정 · 로그아웃).
        el('button', { class: 'v2-msheet-me', type: 'button', onclick: () => { closeAll(); openMeModal({}); } },
          profileAvatar(me.avatar, myName, me.userId, 'v2-msheet-ava', { char: me.avatar_char, color: me.avatar_color }),
          el('span', { class: 'v2-msheet-tt' }, el('b', { text: myName }), el('span', { class: 'v2-msheet-sub', text: me.email || '내 프로필 · 환경설정' })),
          chev()),
        group('워크스페이스', wsRow,
          row(icon('gear', 'v2-mtab-ic'), '워크스페이스 설정', { onclick: () => { closeAll(); openWorkspaceSettingsNow(); } }, 'button', '이름 · 구성원 · 기능')),
        group(null,
          //  #6578 — 「확인할 것」은 앱이 아니라 종이 여는 페이지다. 문을 종 하나로 두려 했으나 폰 세션 화면은 맨 윗줄(종)을 걷는다
          //   (50-mobile.css .sc-wrap) — 그 화면에서도 닿는 이 줄(곁칸 독 → 앱 찾기 → [나])은 남긴다. 세션 화면에 종이 서면 뺀다.
          row(icon('apps', 'v2-mtab-ic'), '모든 앱', { onclick: () => { closeAll(); openLaunchpad(); } }),
          row(icon('bell', 'v2-mtab-ic'), '확인할 것', { href: '#/inbox' }, 'a', undefined,
            n > 0 ? el('span', { class: 'v2-msheet-bd', text: n > 99 ? '99+' : String(n) }) : null),
          LIV_ENTRY_VISIBLE ? row(icon('liv', 'v2-mtab-ic'), '리브', { href: '#/liv' }, 'a') : null,   // #4970 — 리브 진입점 숨김(lib/liv-entry.ts)
          guide ? row(icon('learn', 'v2-mtab-ic'), guide.title, { href: appHref(guide) }, 'a') : null)));
  }
  function toggleSheet(): void {
    if (!isPhone()) return;
    if (sheetOpen) { closeAll(); return; }
    open = null; sheetOpen = true; buildSheet(); paint();
  }
  sheet.addEventListener('click', (e: Event) => {
    const t = e.target as HTMLElement | null;
    if (t && t.closest && t.closest('a[href]')) closeAll();
  });
  function paintTabs(): void {
    sheet.hidden = !sheetOpen;
    const on = isPhone() && dockReady && open !== 'aside' && !sheetOpen;
    dock.el.hidden = !on;
    root.classList.toggle('phone-has-dock', on);
    if (on) dock.sync(dockPage);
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
  //  폰 문턱을 벗어나면 [나] 판도 접는다 — 탭 바가 사라지는데 판만 떠 있으면 닫을 길이 없다.
  const onPmq = (): void => { if (!pmq.matches && sheetOpen) closeAll(); else paintTabs(); };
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
    openSide(): void { if (open !== 'side' && sideOn) openOne('side'); },
    setSide(on: boolean): void {
      sideOn = on;
      paintMenu();
      //  ☰ 로 연 서랍(그 앱의 사이드바)이 남아 있으면 닫는다. 탭 바로 연 구역 목록(sheetSec)은 사람이 고른 것이라 둔다.
      if (!on && open === 'side' && !sheetSec) closeAll();
    },
    setAsideKind(kind: 'timeline' | 'panes'): void {
      const panes = kind === 'panes';
      asideBtn.classList.toggle('is-panes', panes);
      asideBtn.setAttribute('aria-label', panes ? '자료·우측 사이드바 열기' : '타임라인 열기');
      asideBtn.title = panes ? '이 세션의 자료·지식·타임라인' : '이 화면의 타임라인';
    },
    setAsideTarget(target: HTMLElement | null): void { asideTarget = target; if (target) bindDrag(target, 'x', 1, () => null, () => open === 'aside' && asideTarget === target); },
    onChange(fn: () => void): () => void { changeFns.add(fn); return () => { changeFns.delete(fn); }; },
    syncTabs(): void { paintTabs(); },
    menuBtn, asideBtn, wsBtn, bellBtn, appsBtn, profileBtn,
    setRoute(route: string): void {
      const key = routeKey(route);
      dockReady = true;
      if (key === 'home') dockPage = 'home';
      else if (key === 'app:sessions' || key === 'raw:sessions') dockPage = 'sessions';
      else if (key === 'app:projects2' || key.startsWith('raw:projects2') || key.startsWith('p:')) dockPage = 'projects';
      else if (key === 'sources' || key === 'app:sources' || /^#?\/sources(?:\/|$)/.test(route)) dockPage = 'sources';
      else dockPage = 'home'; // Apps opened from home remain in the home section.
      paintTabs();
      paintProfile();
      paintWs();   // 워크스페이스 이름 · 얼굴은 설정 모달에서 바뀔 수 있다 — 화면을 옮길 때마다 다시 칠한다(싸다)
    },
  };
}
