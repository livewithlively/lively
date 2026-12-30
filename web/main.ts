// main.ts — SPA 진입점(public/app 번들의 유일한 <script type=module> 루트). 화면 코드는 여기 없다.
//  담는 것 넷: ① 401(세션 만료) 처리기 배선 ② 해시 라우터(parseHash·route·setActiveTab) ③ boot()
//  (/api/ui/me → 상단바·탭 노출 → 첫 route) ④ 셸 DOM 리스너(로그인 게이트 폼·로그아웃·내 프로필·스킵 링크).
//  소비자: 없다 — 이 파일은 트리의 뿌리다. parseHash 만 라우팅이 필요한 모듈에 내보낸다.
//  import 방향: main → 각 탭 모듈(단방향). **역으로 어떤 모듈도 main 을 import 하지 않는다** — 그러면
//   모듈 평가만으로 boot()·전역 리스너 등록이 재실행된다. 새 탭은 아래 route() 에 분기를 더해 붙인다.
//  ⚠ 실행 순서가 계약이다: 아래 setUnauthorizedHandler 가 이 파일의 첫 실행문이어야 하고, boot() 는 맨 끝이다.
import { legacyProjectsHash } from './lib/classic-pages.js';
import { classicHandoff, openRouteMsg } from './lib/open-route.js';
import { $view, TOKEN_KEY, api, apiUrl, el, errorNote, hideGate, loadPeopleAvatars, logout, markSecretInput, navOn, personName, profileAvatar, showGate, state } from './core.js';
import { claimLocalOwner } from './lib/local-owner.js';   // #2460 — 이 브라우저의 기억은 누구 것인가(사람 축)
import { watchStaleShell } from './gen-watch.js';   // #1841 — 앱 창이 낡은 판을 영영 들고 있던 것
import { renderContext } from './context.js';   // #1419 T6 맥락 관리 — 수집·증류·분류·관리 파이프라인
import { isDistillerDetailPath } from './lib/distiller-path.js';
import { renderCategories } from './categories.js';   // 클래식 단독 화면의 분류체계 전체 페이지(#4233. 새 셸에서는 앱)
import { openTaxonomyApp } from './taxonomy-link.js';
import { renderWiki, renderWikiTrash } from './wiki.js';   // #764 WIKI 탭 전면 재구축(사이드바 유지)
import { consumeWikiPeekGuard, dismissWikiPeek, renderWikiDocPage } from './wiki-doc.js';
import { wkRouteCleanup } from './wiki-data.js';   // #764 — 라우트 이탈 시 위키 에디터/팝오버 청소
import { pjvCloseProjectModalOnRoute, pjvConsumeSkipRouteRender, renderProjectV2Detail, renderProjectsV2 } from './projects.js';
import { pjvCloseTaskModalOnRoute, pjvRenderTaskRoute } from './taskmodal.js';   // #804 라우트 이탈 시 모달 정리 · #810 태스크 딥링크
import { renderLearnTour, renderOnboarding } from './learn.js';
import { leaveAppScreen, openAppScreen } from './app-ui.js';   // #6759 앱 폴더의 화면
import { aliasRoute } from './v2/apps.js';
import { renderStart, renderStartMigrate, renderStartProject } from './start.js'; // #/start — 구성원 온보딩(#846/850) + 프로젝트 체험(#853)
import { renderActivate } from './activate.js'; // #/activate — CLI 디바이스 로그인 승인(#880)
import { renderSessions } from './sessions-app.js'; // #/sessions — 세션 이력 앱(가로탭 셋, #4553) · #/sessions/<sid> 대화록(#905 C1)
import { renderFilePage } from './filepage.js'; // #/f — 파일 링크의 «자료 보기»(#1436 → #4672): 상단바를 둔 채 미리보기 · 정보 · 내려받기
import { resumeGuideTour } from './guide-tour.js'; // Lively 둘러보기(#761) — 라우팅 후 장면 재개
import { renderMyDashboard, startDashboardSessionTour } from './dashboard-home.js';
import { renderLiv } from './liv.js'; // #1631 리브 — 독립 전체화면(#/liv). 홈을 덮지 않는다. (#4970) 대화는 리브 세션 화면이 한다 — 이 화면엔 대화 칸이 없다.
import { renderTerminal, startTerminalTour } from './terminal.js';
import { changePasswordModal, openMyProfileModal, renderSystem } from './admin.js';
import { endTour } from './tour.js';
import { installGlobalUndo } from './undo.js';
import { setUnauthorizedHandler } from './lib/net.js';
import { relayReturnOf, renderPublicRelayLanding } from './lib/relay-return.js';   // #5965 [허용] 뒤 돌아온 탭 — 로그인 없이 결과 한 장
import { DESKTOP_LOGIN_RESUME, desktopLoginPending, oidcReturnTo } from './lib/desktop-login-return.js';   // #6238 앱 넘겨받기 도중의 로그인 — 마치면 넘김 입구로
import { installAppleSwitches } from './lib/apple-switch.js';
import { installSelectionMotion } from './lib/selection-motion.js';   // #6920 선택 탭의 움직이는 표시 — 셸 · 액자 · 클래식이 같은 것을 쓴다
import { installPhoneSave } from './lib/phone-save.js';   // #6565 아이폰 앱의 내려받기 → 공유 창
import { initScreenLang } from './lib/screen-lang.js';   // #5141 화면 영어 보기 — 켜져 있으면 셸·액자 모두 영어로
import { takeShellSwitch, uiMode } from './lib/state.js';
import { mountDesktopUpdate } from './desktop-update.js';   // 데스크톱 앱이 받아 둔 업데이트 — 클래식 셸 상단 띠(#1838)
import { mountClassicCtx } from './classic-ctx.js';   // #3784 클래식 화면 우클릭 메뉴
import { installOmniForwarder } from './v2/omni-frame.js';   // #4530 액자 안 ⌘K → 셸 통합검색
import { renderMessengerLinkAlone } from './v2/messenger-link.js';   // #6709 슬랙 계정 연결 — 셸 없이 그 화면만
import { bootV2 } from './v2/main.js'; // #1719 새 1탭 셸 — boot() 가 ui_mode 로 고른다. 정적 import(스탬프 경로 단일화), 부르기 전엔 아무 일도 안 함.
import './v2/native-bars.js'; // #6915 접는 아이폰 — 앱이 막대를 두는 자리(html 클래스). 액자 안 화면도 같은 팔레트를 쓴다
import { renderShareSignedOut, SHARE_SHEET } from './v2/share-sheet.js'; // #6565 휴대폰 공유 창(?share=1)
import { applyTheme, nextTheme, setThemePref, themeIconSvg, themePref, themeTitle, watchTheme } from './theme.js'; // #1683 다크모드 — 3단 테마

// ── 401(세션 만료) 처리 배선(R29a) — **이 파일에서 가장 먼저 실행되는 문장이어야 한다.** ──
//  lib/net.ts 의 api() 는 401 을 만나면 토큰만 지우고 여기 등록된 처리기를 부른다(미배선이면 아무것도 안 하고
//  401 을 throw — 즉 배선이 늦으면 '만료됐는데 로그인 화면이 안 뜬다'가 된다). 첫 api() 호출은 이 파일 맨 끝
//  boot() 의 /api/ui/me 이고, import 되는 모듈들은 어느 것도 모듈 평가 시점에 api() 를 부르지 않는다
//  (전부 함수 안 호출) — 그래서 import 블록 바로 다음인 여기가 '첫 호출보다 앞선' 가장 이른 지점이다.
//  종전 core.ts api() 안에 박혀 있던 부수효과(state.me 비우기 + 게이트)와 순서·문구까지 동일하다.
setUnauthorizedHandler(() => {
  state.me = null;
  gateOrRelayLanding('세션이 만료되었습니다. 다시 로그인하세요.');
});

// #5965 — 외부 앱 [허용] 뒤 CP 중계가 돌려보낸 탭(`?slack=ok` · `?notion_error=…` 등)에 라이블리 로그인이 없으면
//  게이트(→ CP 로그인)로 보내지 않고 결과 한 장만 보인다. 데스크톱 앱의 AI 브라우저가 그렇다 — 연결은 끝났는데
//  «로그인하라» 가 남았다. 표지가 없으면 종전 게이트 그대로다(예외는 그 표지 하나에만 걸린다 — lib/relay-return.ts).
function gateOrRelayLanding(message?: string): void {
  //  #6565 휴대폰 공유 창 — 창 안에서는 로그인을 할 수 없다(구글 로그인은 앱 안 웹뷰를 막는다). 앱에서 하라고 한 장으로 말한다.
  if (SHARE_SHEET) { renderShareSignedOut(); return; }
  const relay = relayReturnOf(location.search);
  if (relay) { renderPublicRelayLanding(document, relay); return; }
  showGate(message);
}

// ── 테마(#1683) — 로그인 게이트까지 포함해 문서 전체에 적용되므로 인증과 무관하게 여기서 배선한다. ──
//  pre-paint(index.html)가 이미 첫 페인트 전에 data-theme 을 찍었고, 여기는 런타임 전환·다른 탭 동기화 담당.
applyTheme();
watchTheme();
installSelectionMotion(document);
installAppleSwitches(document);
installPhoneSave();   // #6565 로그인 화면 · 액자(?embed=1)까지 모든 판에 — 아이폰 앱이 아니면 아무것도 하지 않는다
{
  // 클래식 상단바 순환 버튼(시스템→라이트→다크). v2 셸은 사이드바에 자체 토글(web/v2/side.ts).
  const tb = document.getElementById('theme-btn');
  const paintThemeBtn = () => {
    if (!tb) return;
    const p = themePref();
    tb.innerHTML = themeIconSvg(p);
    tb.title = themeTitle(p);
  };
  if (tb) tb.addEventListener('click', () => { setThemePref(nextTheme(themePref())); paintThemeBtn(); });
  paintThemeBtn();
}

// ── 라우터 ──
function parseHash() {
  const h = location.hash.replace(/^#\/?/, '');
  const qIdx = h.indexOf('?');
  const pathPart = qIdx >= 0 ? h.slice(0, qIdx) : h;
  const params = new URLSearchParams(qIdx >= 0 ? h.slice(qIdx + 1) : '');
  return { segs: pathPart.split('/').filter(Boolean), params };
}

function setActiveTab(name) {
  for (const a of document.querySelectorAll<any>('.tabs a, .help-link')) {
    const on = a.dataset.tab === name;
    a.classList.toggle('active', on);
    if (on) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
}

// UI 내비 게이팅(#1454 S2) — 라우트(page 첫 세그먼트) → 상단 탭 매핑. 탭을 숨겨도(boot) 주소창 직접 입력·
//  북마크·리다이렉트 잔재로는 들어와지므로, route() 가 이 표로 '꺼진 탭의 라우트'를 홈으로 돌린다.
//  탭의 하위 뷰(k·k-edit·trash = knowledge 계열)도 같은 탭으로 접는다. dashboard 는 폴백 자체라 게이트
//  대상이 아니다(홈까지 끄면 갈 곳이 없어 무한 리다이렉트 — ui_nav 로 홈은 끌 수 없다는 것이 계약).
const NAV_PAGE_TAB = {
  terminal: 'terminal', projects2: 'projects2',
  knowledge: 'knowledge', trash: 'knowledge', k: 'knowledge', 'k-edit': 'knowledge',
  context: 'context', system: 'system',
};

// #1719 — 새 셸이 떠 있으면 클래식 라우터는 손을 뗀다(hashchange 는 새 셸의 라우터가 받는다).
//  ⚠ 클래식 페이지는 그래도 살아 있다 — 새 셸이 ?embed=1 로 같은 index.html 을 iframe 에 실어 '앱'으로 띄운다.
let uiV2Active = false;

//  클래식 라우터가 그리는 첫 칸 — 아래 route() 의 `page === '…'` 갈래와 같아야 한다(scripts/open-route.test.mjs 가 대조한다).
//   액자 안에서 이 밖의 주소로 가면 셸의 주소다 — 셸 탭으로 넘기고 액자는 보던 화면에 둔다(#5159, classicHandoff).
const CLASSIC_PAGES: ReadonlySet<string> = new Set(['activate', 'categories', 'context', 'dashboard', 'domainmap', 'f', 'install', 'k', 'k-edit',
  'knowledge', 'learn', 'liv', 'onboarding', 'projects', 'projects2', 'sessions', 'start', 'system', 'terminal', 'trash']);
let lastClassicHash = '';
const inShellFrame = (): boolean => { try { return document.body.classList.contains('embed') && window.parent !== window; } catch { return false; } };

async function route() {
  if (uiV2Active) return;
  //  #5159 — 액자 안에서 셸에만 있는 주소(#/sources/<id> 등)로 왔으면 셸이 그 탭을 열게 넘기고, 액자 주소는 보던 자리로 되돌린다.
  //   이 갈림은 정리(투어 · 피크 · 모달 닫기 · body 레이아웃 표지)보다 **앞**이어야 한다 — 보던 화면을 건드리지 않고 그대로 둔다.
  //   처음 실린 주소부터 모르는 주소면(되돌아갈 자리가 없다) 종전대로 아래 폴백이 그린다.
  if (lastClassicHash && inShellFrame()) {
    //  #6702 — 새 셸에서 설정은 창이다. 액자 안에서 설정 링크를 누르면 액자를 옮기지 않고 셸이 그 창을 연다(액자가 처음부터 설정이면 종전대로 그 안에서 오간다).
    const isSystem = (h: string): boolean => /^#\/system(?:[/?]|$)/.test(h);
    const fwd = isSystem(location.hash) && !isSystem(lastClassicHash) ? location.hash : classicHandoff(location.hash, CLASSIC_PAGES);
    if (fwd) {
      try { window.parent.postMessage(openRouteMsg(fwd), location.origin); } catch { /* 셸이 없으면 아래 replace 만 */ }
      history.replaceState(null, '', lastClassicHash);
      return;
    }
  }
  lastClassicHash = location.hash || '#/dashboard';
  // #592 피크 패널 — 뒤/앞으로가기가 peek 파라미터만 바꾼 이동이면 패널이 스스로 개폐를 끝냈다(가드) —
  //  본문 전체 재렌더를 생략해 목록 스크롤·상태를 보존. 그 외 라우팅은 남은 피크를 정리(전체화면 이동·탭 전환 등).
  //  (#761) 투어 정리는 이 가드 '뒤'에서 — 피크 개폐만으로는 진행 중 둘러보기를 죽이지 않는다(본문도 그대로니까).
  if (consumeWikiPeekGuard()) return;
  endTour();          // 진행 중이던 온보딩 투어(#517/#761) 오버레이 정리 — 둘러보기는 라우팅 끝에 resumeGuideTour 로 재개
  dismissWikiPeek();
  wkRouteCleanup();   // 분리된 위키 블록 에디터 destroy + 잔존 body 팝오버 제거(#764)
  // #804 열려 있던 상세 모달(프로젝트·태스크) 정리 — 모달은 document.body 에 얹혀 라우터가 존재를 모른다.
  //  안 닫으면 새 페이지가 모달 뒤에 렌더되고 모달이 계속 덮어 '클릭해도 아무 일 없는' 죽은 클릭이 된다(뒤로가기도 동일).
  //  중첩(프로젝트 모달 위 태스크 모달)이라 위(태스크)부터. 편집 중 본문은 닫히며 flush(저장)된다.
  //  (지식·가이드 같은 '참조' 링크는 애초에 새 탭으로 열려 여기까지 오지 않는다 — 그게 목적이므로.)
  // #808·#810 모달은 '자기 주소'를 소유한다 → 새 주소가 그 모달의 주소면 **살려두고, 뒤 화면도 다시 그리지 않는다**:
  //  중첩 태스크 모달을 닫아 프로젝트 모달의 주소로 돌아온 경우가 그것이다(모달 뒤 보드는 열었을 때 그대로여야 한다).
  //  살아남은 모달이 곧 이 주소의 '페이지'이므로 라우터는 여기서 손을 뗀다.
  const keptTask = pjvCloseTaskModalOnRoute();
  const keptProject = pjvCloseProjectModalOnRoute();
  if (keptTask || keptProject) return;
  // #1233 방금 닫힌 태스크 모달이 '뒤 화면은 이미 이 주소의 페이지다'라고 알렸으면 그 렌더 한 번을 건너뛴다.
  //  같은 화면을 처음부터 다시 그리면 스켈레톤·섹션 순차 로드로 문서가 출렁여 스크롤이 튀기 때문이다(위 #810 의
  //  '모달이 주소의 주인이면 라우터는 손을 뗀다'와 같은 논리 — 여기선 주인이 모달이 아니라 이미 그려진 페이지다).
  // 프로젝트·태스크 창은 해시 없이 연 홈의 복귀 주소를 '#/'로 기억한다. 닫을 때도 같은 값으로 비교한다.
  if (pjvConsumeSkipRouteRender(location.hash || '#/')) return;
  if (!state.me) { showGate(); return; } // 인증 상태는 boot()/로그인이 state.me 로 표시(세션 쿠키 또는 토큰)
  const { segs, params } = parseHash();
  const view = $view();
  const page = segs[0] || 'dashboard'; // 홈(빈 해시·로고) = 대시보드(#617 — 옛 기본값 install 에서 개편)
  if (view) leaveAppScreen(view, page);
  // 꺼진 탭 라우트 직접 진입 가드(#1454 S2) — ui_nav 로 숨긴 탭은 딥링크·북마크로도 못 들어간다.
  //  리다이렉트 라우트(#/domainmap→#/context 등)는 replace 가 route() 를 재발화하므로 최종 목적지에서 걸린다.
  const navTab = NAV_PAGE_TAB[page];
  if (navTab && !navOn(navTab)) { location.replace('#/dashboard'); return; }
  document.body.dataset.route = page; // 라우트별 레이아웃 훅(#541 — 프로젝트 보드 풀스크린 등). projects2 는 아래서 세분화.
  // #592 doc-mode — 지식 계열 라우트(목록·문서·편집·휴지통)는 main 을 전폭 캔버스로(패딩 0).
  //  셸(.kn-shell)/래퍼(.kn-plain)가 자체 패딩·사이드바 폭을 가진다. 그 외 탭은 기존 중앙 정렬 유지.
  const mainEl = document.querySelector('main');
  if (mainEl) mainEl.classList.toggle('doc-mode',
    page === 'knowledge' || page === 'k' || page === 'k-edit' || page === 'trash');
  try {
    if (page === 'liv') {
      // 리브(#1631) — **독립 전체화면**이다. 상단 내비·푸터를 걷고 화면 전부를 쓴다(웹 세션 페이지와 같은 결).
      //  대화가 주인공인 화면이라 크롬이 높이를 먹으면 정작 말하기가 불편해진다. 나가는 길은 화면 안의
      //  [← 라이블리] 하나로 충분하다 — 탭을 그려 두면 "여기가 어느 탭인가"를 되묻게 만든다.
      setActiveTab('liv');
      await renderLiv(view);
    } else if (page === 'dashboard') {
      setActiveTab('dashboard'); // 대시보드 — 옛 '시작하기' 탭 자리를 개편(#617). 현재는 자리표시.
      // ⚠ #1631 — 여기 있던 '리브 홈 진입 게이트'를 걷어냈다(대표 결정). 상태를 보고 홈을 리브로 갈아치웠는데,
      //  **홈을 덮는 것은 과했다** — 사람이 기대한 화면이 아닌 게 뜨는 건 그 자체로 고장으로 읽힌다.
      //  리브는 이제 상단 내비의 [리브] 버튼으로 들어가는 **독립 전체화면**(#/liv)이다.
      await renderMyDashboard(view);
      // 사용 가이드 [내 AI 세션 생성]의 '따라하며 만들기 →'(#/dashboard?tour=1) — 홈에서 세션 만들기 투어를 켠다(#780).
      //  쿼리는 새로고침 재실행 방지를 위해 조용히 제거(해시만 갱신 — hashchange/재라우팅 없음).
      if (params.get('tour') === '1') {
        const fromOnboarding = params.get('from') === 'onboarding'; // #/start '웹에서 만들기' → 완주 후 #/start 복귀
        history.replaceState(null, '', '#/dashboard');
        startDashboardSessionTour(fromOnboarding ? '#/start' : undefined);
      }
    } else if (page === 'learn') {
      setActiveTab('learn'); // '사용 가이드' — 우측 상단 보조 링크(.help-link).
      //  #4179 — 가이드는 앱이다(apps/builtin/learn). 클래식 화면은 같은 앱을 문서 흐름으로 그린다.
      //  액자 안(새 셸이 실은 클래식 화면)에서 가이드 링크를 누르면 액자 안에 그리지 않고 **셸 창의 주소**를 옮긴다(taxonomy-link.ts 와 같은 방식).
      if (document.body.classList.contains('embed')) {
        try { const top = window.top || window; if (top !== window) { top.location.hash = location.hash; return; } } catch (_) { /* 다른 오리진이면 아래로 */ }
      }
      const to = aliasRoute(page, segs);
      if (to) { location.replace(to); return; }   // 옛 #/learn/tour · #/learn/install
      if (view) await openAppScreen(view, 'learn', { route: () => location.hash, classic: true }, () => /^#\/learn(\/|\?|$)/.test(location.hash));
    } else if (page === 'start') {
      // #/start — 구성원 온보딩 '시작하기'. **온보딩의 유일한 진입·완주 표면.** 상태 SoT 는 서버
      //  computeMemberOnboarding 이고 이 화면과 AI 스킬이 같은 REST 를 읽는다(드리프트 0).
      //  #1000 URI 통일: 직접 해보기 그룹(examples·tour)이 #/start/* 로 모인다. 설치는 전체페이지 대신
      //  모달(openInstallModal)로 — #/start/setup 전체페이지는 폐지하고 #/start 로 리다이렉트(딥링크 방어).
      setActiveTab('learn');
      if (segs[1] === 'setup') { location.replace('#/start'); return; } // 설치 = 모달. 전체페이지 폐지(#1000)
      else if (segs[1] === 'migrate') await renderStartMigrate(view);
      else if (segs[1] === 'project') await renderStartProject(view);   // #853 — 프로젝트 체험(손수 투어 랜딩)
      else if (segs[1] === 'examples') { location.replace('#/learn/docs/first-run'); return; } // 옛 '이런 걸 시켜보세요' — 예시 지시는 「처음 10분」에 있다(#4179)
      else if (segs[1] === 'tour') await renderLearnTour(view);         // #1000 — Lively 둘러보기(#/learn/tour 에서 이동)
      else if (segs[1] === 'harness') { location.replace('#/system/me-assets'); return; } // #893 — 하네스 관리는 관리탭이 정주소(기존 딥링크 보존)
      else await renderStart(view);
    } else if (page === 'activate') {
      // #/activate?code=XXXX — CLI 디바이스 로그인 승인(#880). 게이트(로그인) 뒤에 렌더되며, 딥링크의 ?code= 는
      //  로그인 후에도 살아남는다(route 가 state.me 없으면 showGate 후 return — 해시는 보존, boot 이 재실행).
      setActiveTab('');
      await renderActivate(view);
    } else if (page === 'f') {
      // #/f?root=<shared|personal|apps>&path=<rel> — 파일 링크의 «자료 보기»(#1436 → #4672). 파일 하나(또는 폴더 하나)를
      //  미리보기 · 정보 칸 · 내려받기로 보여 준다. 상단바는 둔다(워크스페이스 안 화면 — 다른 데로 갈 수 있게). 푸터만
      //  body[data-route="f"] CSS 가 숨긴다(위에서 dataset.route 를 이미 세웠다). 새 셸은 이 주소를 셸이 직접 그린다(web/v2/main.ts).
      //  ⚠ 탭 활성 표시는 비운다 — 어느 탭에도 속하지 않는 화면이라 아무 탭이 켜져 있으면 거짓말이 된다.
      setActiveTab('');
      await renderFilePage(view, params);
    } else if (page === 'sessions') {
      // #/sessions — 세션 이력 앱(#4553): 가로탭 셋(대화 찾기 · 작업 일지 · 세션 목록). #/sessions/<sid> 는 대화록(#905 C1).
      setActiveTab('sessions');
      await renderSessions(view);
    } else if (page === 'install') {
      // 옛 상단 탭(#/install) — 사용 가이드 › 시작하기로 이동(#617). 기존 딥링크·북마크 보존(projects v1→v2 와 동일 패턴).
      location.replace('#/learn/install');
      return;
    } else if (page === 'domainmap' || page === 'categories') {
      // #4233(원준 2026-09-26). 분류체계는 맥락 관리의 탭에서 새 셸의 「분류체계」 앱이 됐다. 새 셸 사용자는 셸 창을 그 앱으로
      //  옮기고(taxonomy-link.ts), 클래식 단독 화면에는 앱이 없으므로 종전 전체 페이지(renderCategories)를 그린다.
      //  (옛 '도메인 맵' 주소 domainmap 도 같은 자리다. #1153 에서 분류체계가 된 탭이다.)
      if (uiMode() === 'v2') { openTaxonomyApp(page === 'categories' ? (segs[1] || null) : null); return; }
      if (page === 'domainmap') { location.replace('#/categories'); return; }
      setActiveTab('context');
      await renderCategories(view!);
    } else if (page === 'context') {
      setActiveTab('context'); // 맥락 관리 — 수집→증류→분류→관리 파이프라인(index.html data-tab="context")
      // 증류기 설정(#/context/knowledge/<key>, #1564)은 3단 전폭 도구 화면이라 main 의 1200px 상한을 풀어야 한다.
      //  라우트를 세분화해 CSS 가 그 페이지에서만 캡을 풀게 한다 — 목록은 종전 본문 컬럼 그대로여야
      //  탭을 오갈 때 폭이 출렁이지 않는다(projects2 가 상세/보드를 가르는 것과 같은 수법).
      //  ⚠ 세그먼트 3개짜리 URL 이 전부 증류기 상세는 아니다(#1584 — #/context/knowledge/ingest-policy 는
      //   증류 단계의 한 화면이다). 판정은 lib/distiller-path.ts 한 곳에서만 한다.
      if (isDistillerDetailPath(segs[1], segs[2])) document.body.dataset.route = 'context-distiller';
      await renderContext(view!, segs[1] || null, segs[2] || null);
    } else if (page === 'knowledge') {
      setActiveTab('knowledge'); // WIKI(맥락의 기록) — #764 재구축: 홈/카테고리 페이지/필터 목록/드래프트/자료
      await renderWiki(view, segs[1] || '', params);
    } else if (page === 'trash') {
      setActiveTab('knowledge'); // 휴지통(삭제됨)은 지식 탭 계열의 하위 회수 뷰 — 상위 탭 활성 유지
      await renderWikiTrash(view);
    } else if (page === 'k') {
      setActiveTab('knowledge'); // 지식 상세는 지식 탭의 하위 뷰 — 상위 탭 활성 유지
      await renderWikiDocPage(view, decodeURIComponent(segs.slice(1).join('/')));
    } else if (page === 'k-edit') {
      // #764 — 별도 편집 페이지 폐지(문서 페이지가 곧 에디터). 구 링크·북마크는 문서로 리다이렉트(MD 원문은 ⋯ 메뉴).
      location.replace('#/k/' + segs.slice(1).join('/'));
      return;
    } else if (page === 'projects') {
      // v1 프로젝트 탭 폐기(2026-06-23) — projects2 로 통합. 옛 링크/북마크는 리다이렉트.
      location.replace(legacyProjectsHash(segs));
      return;
    } else if (page === 'projects2') {
      setActiveTab('projects2'); // 프로젝트(v2) — 맥락의 변화. 하위 탭(대시보드·탐색) 폐지: 상세(p·t) 외엔 보드 하나.
      // 상세(p=프로젝트, t=태스크)만 읽기 페이지 폭, 그 외(보드·스코프 딥링크 /l·/f·/none, 옛 worklog·browse URL)는 전부 풀스크린 보드.
      //  스코프 딥링크(#541): /l/<id>·/f/<id>·/none 은 보드의 리스트/폴더/미분류 선택, /all 은 전체(#3870), /drafts 는 초안(#5522) — 새로고침·뒤로가기 복원.
      //  태스크 딥링크(#810): /t/<id> — 태스크·서브태스크 공통(부모를 경로에 안 넣는 평면 id). 전용 페이지가 없으므로
      //  소속 프로젝트 페이지 위에 태스크 모달로 뜬다(pjvRenderTaskRoute).
      const sub2 = segs[1] || 'dashboard';
      document.body.dataset.route = (sub2 === 'p' || sub2 === 't') ? 'projects2-detail' : 'projects2-board';
      if (segs[1] === 'p' && segs[2]) await renderProjectV2Detail(view, segs[2]);
      else if (segs[1] === 't' && segs[2]) await pjvRenderTaskRoute(view, segs[2]);
      else {
        let scopeKey: string | null = null;
        if (sub2 === 'l' && segs[2]) scopeKey = 'L' + segs[2];
        else if (sub2 === 'f' && segs[2]) scopeKey = 'F' + segs[2];
        else if (sub2 === 'none') scopeKey = '__none__';
        else if (sub2 === 'all') scopeKey = '__all__';   // #3870 — 셸 사이드바 「전체」. 스코프 없는 주소(#/projects2)는 보던 스코프를 이어 간다.
        else if (sub2 === 'drafts') scopeKey = '__drafts__';
        else if (sub2 === 'invited') scopeKey = '__invited__';   // #5630 — 셸 사이드바 「초대받은」
        else if (sub2 === 'mine') scopeKey = '__mine__';         // #5630 — 셸 사이드바 「내가 만든」   // #5522 — 셸 사이드바 「초안」. 나와 초대한 사람만 보는 초안 프로젝트만.
        await renderProjectsV2(view, 'dashboard', params, scopeKey);
      }
    } else if (page === 'system') {
      setActiveTab('system');
      await renderSystem(view, segs[1] || null);
    } else if (page === 'terminal') {
      setActiveTab('terminal');
      await renderTerminal(view);
      // 시작하기(#/install)의 '따라하기 시작 →'(#/terminal?tour=1) 로 들어오면 스포트라이트 온보딩을 켠다.
      //  쿼리는 새로고침 재실행 방지를 위해 조용히 제거(해시만 갱신 — hashchange/재라우팅 없음).
      if (params.get('tour') === '1') {
        history.replaceState(null, '', '#/terminal');
        startTerminalTour();
      }
    } else if (page === 'onboarding') {
      setActiveTab('learn'); // 온보딩 진행상황 — 설치(시작하기) 계열이 사용 가이드로 이동(#617)했으므로 그 탭 활성
      await renderOnboarding(view);
    } else {
      setActiveTab('dashboard'); // 알 수 없는 경로 → 홈(대시보드)
      await renderMyDashboard(view);
    }
    resumeGuideTour(); // (#761) Lively 둘러보기 — 렌더 끝난 화면이 진행 중 플랜의 장면이면 스포트라이트 재개(플랜 없으면 no-op)
  } catch (e) {
    if (e && e.status === 401) return;
    view!.replaceChildren(errorNote(e, '페이지를 불러오지 못했습니다'));
  }
}
window.addEventListener('hashchange', route);

// ── 부팅 ──
async function boot() {
  // 세션 쿠키 또는 bearer 토큰 중 하나로 인증(/api/ui/me). 둘 다 없으면 401 → 게이트.
  try {
    state.me = await api('/api/ui/me');
  } catch (e) {
    if (e.status === 401) return; // 위에 배선한 401 처리기가 이미 게이트를 띄웠다
    gateOrRelayLanding('서버에 연결하지 못했습니다. ' + e.message);   // [허용] 을 누르고 온 탭이면 결과를 보인다 — 허용은 이미 끝났다
    return;
  }
  if (!state.me || !state.me.userId) { gateOrRelayLanding(); return; }
  //  #6238 데스크톱 앱 넘겨받기 도중의 로그인이었다 — 로그인을 마쳤으니 넘김 입구로 돌아간다(서버가 쿠키의 값으로 앱에 코드를 보낸다).
  if (desktopLoginPending(location.search)) { location.replace(apiUrl(DESKTOP_LOGIN_RESUME)); return; }
  //  ★ #2460 — 이 브라우저에 남은 기억이 **누구 것인가**. 로그아웃은 토큰만 지우므로(core.ts logout),
  //   같은 브라우저에서 계정이 바뀌면 앞사람의 열린 창·세션 이름 캐시가 그대로 사이드바에 섰다.
  //   주인이 바뀌었으면 겉모습(테마·글꼴·폭)만 남기고 비운 뒤 **새로고침**한다 — 워크스페이스별 키는
  //   모듈이 실릴 때 한 번 계산되므로(net.ts wsKey), 지우기만 하고 그대로 가면 옛 키로 이번 판을 마저 돈다.
  if (claimLocalOwner(String(state.me.userId))) { location.reload(); return; }
  hideGate();
  //  #5141 — 화면 영어 보기. 셸을 고르기 전에 건다: 새 셸 · 클래식 · 액자(embed) 어느 판이든 같은 스위치(lv:screen-lang)를 따른다.
  initScreenLang();
  // ── 화면 셸 선택(#1719) ──
  //  ?embed=1 : 새 셸이 클래식 페이지를 iframe 에 '앱'으로 실을 때. 클래식 셸을 그대로 쓰되 크롬(상단바·탭·배너·푸터)만
  //             body.embed 로 걷는다(40-v2.css). 임베드는 항상 클래식이다(안 그러면 셸 안에 셸이 뜬다).
  //  그 외      : uiMode()(URL ?ui > 로컬 오버라이드 > 조직 ui_mode > 'v2') 가 v2 면 새 셸로 넘기고 여기서 끝낸다.
  //             기본이 v2 이므로 이 아래 클래식 경로는 **누군가 클래식을 고른** 경우에만 돈다.
  //             클래식 라우터·상단바 코드는 건드리지 않은 채로 남는다 — 두 셸의 병행 기간 동안 옛 화면은 옛 코드 그대로다.
  //  ?solo=1 : 세션 하나만 담은 **팝아웃 창**(#1744 — 세션 화면 [새 탭]). 새 셸을 쓰되 왼쪽 사이드바만 없다.
  //             조직이 ui_mode 를 classic 으로 두었더라도 이 주소는 새 셸이어야 한다(그 화면을 가리키는 링크이므로).
  const embedded = new URLSearchParams(location.search).get('embed') === '1';
  const solo = new URLSearchParams(location.search).get('solo') === '1';
  //  ★ 셸을 정하는 것은 **shell** 이다(#2208). embed 는 '끼워 넣은 판'이라는 표지일 뿐 — 저장소 격리와
  //   크롬 걷기가 그 뜻이고(embed.ts), 셸 선택과는 상관이 없다. 종전엔 둘이 한 플래그에 얹혀 있어서,
  //   embed 를 붙이는 **다른 자리**까지 클래식으로 끌려갔다: 곁칸 웹 칸은 우리 오리진 주소에 embed=1 을
  //   자동으로 붙이는데(web-url.ts — 안 붙이면 안쪽 라이블리가 바깥 저장값을 복제한다), 그 탓에 칸에
  //   라이블리 주소를 넣으면 **언제나 클래식 홈**이 떴다(상민님 2026-08-27: "다른 브라우저에서는 안 그런데
  //   앱의 우측 웹 위젯에서만 그럼" — 해시가 없으니 클래식 기본 라우트 #/dashboard 로 떨어진다).
  //  런치패드가 클래식 페이지를 실을 때만 shell=classic 을 명시한다(apps.ts embedUrl) — 그쪽은 종전 그대로다.
  const classicShell = new URLSearchParams(location.search).get('shell') === 'classic';
  if (embedded) document.body.classList.add('embed');
  //  #6709 — 슬랙에서 리브가 준 계정 연결 주소면 셸을 띄우지 않고 그 화면만 보인다(앱 받기 창 · 처음 설정에 가리지 않게). 클래식 셸을 쓰는 조직에서도 같다.
  if (!embedded && !solo && !SHARE_SHEET && renderMessengerLinkAlone()) { uiV2Active = true; return; }
  //  #6565 공유 창(?share=1)은 새 셸의 시키는 칸을 쓴다 — 조직이 클래식을 골랐어도(팝아웃과 같은 이유).
  if (SHARE_SHEET || (!classicShell && (solo || uiMode() === 'v2'))) {
    uiV2Active = true;
    document.body.dataset.ui = 'v2';
    await bootV2();
    return;
  }
  // #3784 — 클래식 판(액자 안 위키·프로젝트 보드 포함)에도 같은 우클릭 메뉴. 셸 배선은 이 문서에 안 닿는다.
  mountClassicCtx();
  // #4530 — 액자(셸 안 iframe)로 실린 클래식 화면에서 ⌘K · Ctrl+K · Alt+K 를 셸의 통합검색으로 넘긴다.
  //  종전엔 프로젝트 보드·지식 문서 안을 누른 뒤 ⌘K 를 누르면 아무것도 안 뜨거나(키가 셸 문서에 안 옴) 위키 전용 검색이 떴다.
  //  끼워 넣은 판이 아니면(단독 탭) 아무것도 하지 않는다.
  installOmniForwarder();
  // 우측 상단 = '내 프로필' 버튼(아바타 + 표시이름). 표시이름 우선(없으면 이메일/아이디). 클릭→'내 정보' 팝업(#762).
  const userBtn = document.getElementById('user-email');
  if (userBtn) {
    const nm = personName(state.me as never);   // 이름 판정은 한 곳(#1813)
    userBtn.replaceChildren(profileAvatar(state.me.avatar, nm, state.me.userId, 'topbar-ava', { char: state.me.avatar_char, color: state.me.avatar_color }), el('span', { text: nm }));
    userBtn.hidden = false;
  }
  loadPeopleAvatars(); // 사람 아바타 맵 선로드(칩·얼굴·작성자 아바타가 커스텀 글자·색·이미지로 뜨게 — #473 후속)
  // '관리' 탭은 모든 인증 사용자에게 — admin 은 편집, 그 외는 읽기 전용(서버가 쓰기를 강제 차단).
  const sysTab = document.getElementById('system-tab');
  if (sysTab) sysTab.hidden = false;
  // UI 내비 게이팅(#1454 S2) — ui_nav 에서 명시적으로 끈 탭만 숨긴다({} = 전부 노출·종전 그대로).
  //  system-tab 해제(위) '뒤'에 돌아야 ui_nav 가 system 도 끌 수 있다. 숨긴 탭의 딥링크는 route() 가드가 막는다.
  for (const a of document.querySelectorAll<any>('.tabs a[data-tab]')) {
    a.hidden = !navOn(a.dataset.tab || '');
  }
  // 상단 워드마크 태그라인 — 관리탭 [조직 정보] 의 표시명이 있으면 'for <조직명>'. 미설정이면 아예 렌더하지 않는다
  //  (기본 배포에 특정 조직명이 박혀 나가지 않게 — 값은 /api/ui/me 의 org_name 한 곳에서만 온다).
  const tagline = document.getElementById('org-tagline');
  const orgName = String(state.me.org_name || '').trim();
  if (tagline && orgName) { tagline.textContent = `for ${orgName}`; tagline.hidden = false; }
  // 공지 배너(#1454 S3) — 관리자가 runtime config(announcement)로 거는 조직 공지 한 줄(베타 고지 등).
  //  기본 null = 미표시(종전 그대로). **textContent 만 쓴다**(el 의 text/기성 앵커 — innerHTML 금지, XSS 차단).
  //  링크는 상대(#·/)면 같은 탭, 외부(http)면 새 탭+noopener. 톤은 info(기본)/warn 두 단계.
  //  ⚠ 셸 밖 3페이지(public/terminal.html·terminal-grid.html·graph.html)는 이번엔 생략 — me 를 이 경로로
  //   읽지 않는 독립 페이지라 배선이 달라 별도 후속으로 다룬다(#1454 S3 스코프 결정).
  const banner = document.getElementById('org-banner');
  if (banner) {
    const ann = state.me.announcement;
    const annText = (ann && typeof ann === 'object') ? String(ann.text || '').trim() : '';
    if (annText) {
      banner.classList.toggle('warn', ann.tone === 'warn');
      const kids = [el('span', { class: 'org-banner-txt', text: annText })];
      const href = String(ann.href || '').trim();
      // 스킴 화이트리스트는 서버(org_runtime_update)가 1차 방어 — 여기는 표시 직전 이중 방어(javascript: 류 차단).
      if (/^(https?:\/\/|\/|#)/.test(href)) {
        const external = /^https?:\/\//.test(href);
        kids.push(el('a', {
          class: 'org-banner-link', href, text: '자세히',
          target: external ? '_blank' : null, rel: external ? 'noopener' : null,
        }));
      }
      banner.replaceChildren(...kids);
      banner.hidden = false;
    } else {
      banner.hidden = true; // 재부팅(재로그인) 시 내려간 공지가 남지 않게 — 대칭 처리
    }
  }
  // 데스크톱 앱 업데이트(#1838) — 앱이 뒤에서 받아 둔 새 버전이 있으면 여기서 알리고 **그 자리에서** 반영한다.
  //  종전엔 트레이·설치 마법사에만 입구가 있어, 이 화면을 띄워 두고 일하는 사람에게는 아무 신호도 가지 않았다.
  //  브라우저에서 연 웹 UI 에는 다리가 없어 접힌 채로 남는다. 임베드(런치패드가 클래식 페이지를 iframe 으로 실은 것)는
  //  크롬을 걷은 화면이라 띄우지 않는다 — 새 셸의 사이드바가 이미 같은 것을 들고 있다(v2/side.ts).
  const deskUp = document.getElementById('desktop-update');
  if (deskUp && !embedded) mountDesktopUpdate(deskUp, 'bar');
  // 사용량 칩(#1454 S5) — usage_url 설정 시에만 상단바에 노출(기본 null = 종전 그대로 칩 없음).
  const usageChip = document.getElementById('usage-chip') as any;
  if (usageChip) {
    const usageUrl = String(state.me.usage_url || '').trim();
    const okUrl = /^(https?:\/\/|\/|#)/.test(usageUrl); // 서버 검증의 이중 방어(스킴 화이트리스트)
    if (okUrl) usageChip.href = usageUrl;
    usageChip.hidden = !okUrl;
  }
  const logoutBtn = document.getElementById('logout-btn');
  if (logoutBtn) logoutBtn.hidden = false;
  route();
  // 방금 새 화면에서 내려왔다면(#1898) 「내 정보」를 다시 연다 — 사람이 누른 자리가 그 창이었고,
  //  그 안에 **새 화면으로 되돌아가는 버튼**이 있다. 도장은 1회용이라 다음 새로고침엔 안 뜬다.
  //  ⚠ 끼워 넣은 판(새 셸이 클래식 페이지를 앱으로 실은 프레임)에서는 **읽지도 않는다** — sessionStorage 는
  //   같은 탭의 프레임끼리 공유되므로, 그 프레임이 도장을 대신 소비하면 창이 프레임 안에 뜨고 바깥 사람은
  //   아무것도 못 본다. shellBackRow 를 그 프레임에 안 그리는 것과 같은 이유다(me-profile.ts).
  if (!embedded && takeShellSwitch()) openMyProfileModal();
}

// 로그아웃 — core.logout 한 문으로(#2536). 종전엔 여기 별도 경로(세션 회수 → 게이트)가 있어, 매니지드에서 CP 세션을 남기는
//  그 경로가 클래식 셸에만 남아 있었다. 문이 둘이면 하나만 고쳐진다.
(() => {
  const btn = document.getElementById('logout-btn');
  if (!btn) return;
  btn.addEventListener('click', () => { void logout(); });
})();
// 내 프로필 — 우측 상단 본인 표시(버튼) 클릭 시 '내 정보' 팝업 열기(#762). 관리 페이지로 이동하지 않는다.
//  (내 정보 편집을 관리에서 분리 — 관리엔 me-profile 섹션이 더는 없다. 팝업이 유일한 진입점.)
(() => {
  const btn = document.getElementById('user-email');
  if (!btn) return;
  btn.addEventListener('click', () => { if (state.me) openMyProfileModal(); });
})();
// ── 부팅 이전에 등록되던 DOM 리스너(원래 파일 상단 로드 시 등록 — 모듈 진입점으로 이동, 동작 동일) ──
// ── 스킵 링크 — href 를 따라가면 해시 라우터가 오작동하므로 JS 로 포커스만 이동(§8) ──
document.getElementById('skip-link')!.addEventListener('click', (ev) => {
  ev.preventDefault();
  const v = $view();
  if (v) { v.setAttribute('tabindex', '-1'); v.focus(); }
});
// 토큰 로그인(고급) 토글 — **입력 방식 전환**이다(#1085). 예전엔 토큰칸만 덧붙이고 이메일·비밀번호 칸을
//  그대로 뒀는데, 토큰 모드에서 그 칸들은 제출 시 무시된다(아래 submit: 토큰이 보이고 값이 있으면 토큰이 이긴다)
//  — 안 쓰는 칸이 남아 '토큰도 넣고 비밀번호도 넣으라는 건가?'로 읽혔다(사용자 지적). 한 번에 한 방식만 보인다.
const gateToggle = document.getElementById('gate-token-toggle')!;
// 액세스 토큰은 **계정 비밀번호가 아니다** — type=password 로 두면 붙여넣고 제출할 때 브라우저가 이걸
//  로그인 비번으로 알아듣고 "이 정보를 기억할까요?"를 묻는다(#1250). 가림은 CSS 로만 한다.
markSecretInput(document.getElementById('gate-input') as HTMLInputElement);
gateToggle.addEventListener('click', () => {
  const t = document.getElementById('gate-input') as any;
  const email = document.getElementById('gate-email') as any;
  const pw = document.getElementById('gate-password') as any;
  const copy = document.querySelector('.gate-copy') as any;
  const toToken = t.hidden;                 // 지금 숨어 있으면 → 토큰 모드로 전환
  t.hidden = !toToken;
  email.hidden = toToken; pw.hidden = toToken;
  if (toToken) { email.value = ''; pw.value = ''; } else { t.value = ''; }
  if (copy) copy.textContent = toToken ? '발급받은 접속 토큰을 붙여넣으세요.' : '회사 계정으로 로그인하세요.';
  gateToggle.textContent = toToken ? '← 이메일·비밀번호로 로그인' : '토큰으로 로그인 (고급)';
  (toToken ? t : email).focus();
});
document.getElementById('gate-form')!.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const err = document.getElementById('gate-error')!;
  const tokenIn = document.getElementById('gate-input') as any;
  const tokenVal = (tokenIn && !tokenIn.hidden) ? tokenIn.value.trim() : '';
  let forcePw: string | null = null; // 임시 비번(must_change) 로그인 시 강제 변경할 현재(임시) 비번
  try {
    if (tokenVal) {
      // 고급: 토큰 로그인 — /api/ui/me 로 검증 후 localStorage 저장(bearer, 에이전트/서비스용).
      const res = await fetch(apiUrl('/api/ui/me'), { headers: { Authorization: 'Bearer ' + tokenVal } });
      if (!res.ok) { err.textContent = '토큰이 유효하지 않습니다.'; err.hidden = false; return; }
      localStorage.setItem(TOKEN_KEY, tokenVal);
    } else {
      // 기본: 이메일+비밀번호 로그인 → 세션 쿠키.
      const email = (document.getElementById('gate-email') as any).value.trim();
      const password = (document.getElementById('gate-password') as any).value;
      if (!email || !password) { err.textContent = '이메일과 비밀번호를 입력하세요.'; err.hidden = false; return; }
      const res = await fetch(apiUrl('/api/ui/login'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) });
      const data = await res.json().catch(() => null);
      if (!res.ok) { err.textContent = (data && data.error) || '로그인에 실패했습니다.'; err.hidden = false; return; }
      localStorage.removeItem(TOKEN_KEY); // 세션 쿠키 사용 — 토큰 불필요
      // 임시 비번(관리자 발급) 로그인 → 첫 진입 시 새 비번 강제 설정. 방금 입력한 임시 비번을 '현재 비번'으로 넘긴다.
      if (data && data.mustChange) forcePw = password;
    }
    (document.getElementById('gate-password') as any).value = '';
    if (tokenIn) tokenIn.value = '';
    err.hidden = true;
    hideGate();
    boot();
    if (forcePw) changePasswordModal({ forced: true, currentPrefill: forcePw }); // 임시 비번이면 강제 변경 모달
  } catch (_) {
    err.textContent = '서버에 연결하지 못했습니다.';
    err.hidden = false;
  }
});

// ── 외부 IdP 로그인(OIDC, #1520) ────────────────────────────────────────────
//  버튼은 배포에 IdP 가 설정된 경우에만 뜬다(/api/ui/auth/providers). 로컬 폼은 지우지 않는다 —
//  IdP 장애·에어갭 배포의 영구 폴백이라는 auth/providers.ts 의 계약을 UI 도 그대로 지킨다.
async function renderAuthProviders() {
  const box = document.getElementById('gate-providers');
  if (!box) return;
  try {
    const res = await fetch(apiUrl('/api/ui/auth/providers'));
    if (!res.ok) return;
    const data = await res.json();
    const list = (data && data.providers) || [];
    const oidc = list.find((p: any) => p && p.kind === 'oidc' && p.enabled);
    if (!oidc) return;
    box.textContent = '';
    box.appendChild(el('button', {
      type: 'button', class: 'btn gate-btn', onclick: () => {
        // 보고 있던 화면(해시)을 로그인 후 그대로 복귀시킨다. 서버는 same-origin 경로만 받는다(safeReturnTo).
        //  #6238 데스크톱 앱 넘겨받기 도중이면 그 표지도 함께 돌아온다(oidcReturnTo).
        location.href = apiUrl('/api/ui/auth/oidc/start') + '?to=' + encodeURIComponent(oidcReturnTo(location.search, location.hash));
      },
    }, String(oidc.label || '회사 SSO 로 로그인')));
    box.appendChild(el('p', { class: 'gate-idp-hint' }, '회사 계정이 없으면 위 이메일·비밀번호로 로그인하세요.'));
    box.hidden = false;
  } catch (_) { /* 조회 실패 = 로컬 로그인만 보인다(폴백이 안전한 기본값) */ }
}

// OIDC 콜백은 실패를 #/login?error=… 로 알려온다(무인증 표면이라 서버는 사유를 문장으로 주지 않는다).
//  여기서 사람이 읽을 문구로 바꾼다 — '왜 못 들어가는지'를 모르면 관리자에게 물을 수도 없다.
const AUTH_ERROR_TEXT: Record<string, string> = {
  oidc_denied: '로그인을 취소했습니다.',
  oidc_not_member: '등록된 구성원이 아닙니다. 관리자에게 계정 등록을 요청하세요.',
  oidc_domain_not_allowed: '이 도메인의 계정은 자동 가입 대상이 아닙니다. 관리자에게 문의하세요.',
  oidc_inactive: '비활성 상태의 계정입니다. 관리자에게 문의하세요.',
  oidc_no_email: '로그인한 계정에서 검증된 이메일을 받지 못했습니다. 관리자에게 문의하세요.',
  oidc_off: '이 배포에는 회사 계정 로그인이 설정되어 있지 않습니다.',
  // 계정 연결(내 정보 ▸ 회사 계정 로그인)에서 돌아온 실패들(#1520 A).
  oidc_link_session: '연결하는 동안 로그아웃되었습니다. 다시 로그인한 뒤 연결해 주세요.',
  oidc_link_taken: '이 회사 계정은 이미 다른 구성원에게 연결되어 있습니다. 관리자에게 문의하세요.',
  oidc_link_no_member: '연결할 구성원을 찾지 못했습니다.',
  exchange: '자동 로그인 링크가 만료되었습니다. 다시 로그인하세요.',
};
function showAuthErrorFromHash() {
  const { params } = parseHash();
  const code = params.get('error');
  if (!code) return;
  // 세부 검증 실패(state·nonce·서명 등)는 한 문구로 뭉뚱그린다 — 어디까지 통과했는지 알려줄 이유가 없다.
  const msg = AUTH_ERROR_TEXT[code] || (code.indexOf('oidc_') === 0 ? '로그인에 실패했습니다. 다시 시도해 주세요.' : '');
  if (!msg) return;
  const err = document.getElementById('gate-error');
  if (err) { err.textContent = msg; (err as any).hidden = false; }
  // 사유를 한 번 보여준 뒤 주소에서 지운다(새로고침마다 같은 오류가 되살아나지 않게).
  history.replaceState(null, '', location.pathname + location.search + '#/login');
}
renderAuthProviders();
showAuthErrorFromHash();

watchStaleShell();   // #1841 낡은 화면 자가복구 — 다시 보이는 순간에 세대를 묻고 낡았으면 다시 싣는다.
installGlobalUndo(); // #702 전역 실행취소(Cmd/Ctrl+Z) — 텍스트 편집 밖에서 '내 마지막 웹 변경'을 되돌린다.
boot();

export {
  parseHash,
};
