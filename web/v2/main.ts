// v2/main.ts — 앱 셸(#1719, #1883)의 뿌리. main.ts boot() 가 ui_mode 로 고른 뒤 bootV2() 를 부른다.
//  구조(마진 없는 풀스크린 · 전역 상단 탭 없음):
//    좌 사이드바 — 새 작업 · **열린 앱 인스턴스**(세션·위키·프로젝트 등 동격) · 앱 도크 · 계정
//    중앙        — 활성 앱 화면. web/v2/tabs.ts 의 DOM 유지 엔진이 화면별 상태를 보존하되 탭 줄은 그리지 않는다.
//    우측        — 이 선택의 맥락. 판(세션 발자취 · 파일 등)은 탭마다 한 벌(전환하면 그 탭의 판이 그대로 돌아온다).
//                  그 옆의 손님 화면은 둘: 미리보기는 연 탭의 것, [우측 사이드바에 고정]한 문서는 셸에 하나(lib/aside-guests.ts).
//  라우트: #/ #/dashboard → 홈 · #/liv · #/p/<id> · #/s/<sid> · #/app/<key>[/…] · 그 밖의 클래식 해시 → 같은 해시로 앱 프레임.
//  탭 규칙(#1719 상민님 2026-08-18): 주소는 활성 탭의 라우트다. 링크는 활성 탭 안에서 이동하되, 같은 화면이 이미 다른
//  탭에 있으면 그 탭으로 간다(한 세션 = 한 탭). Alt+클릭 = 새 탭에서 열기.
//  데스크톱(일렉트론)에서 그대로 쓰기 위한 규약: 정적 자산 + 해시 라우트 + api()(상대 경로·bearer/쿠키)만 쓴다.
import { appOpenLink, RELAY_TEAM_PARAM, relayMark, relayTeamOf } from '../lib/relay-return.js';   // #6748 허용 뒤 앱으로 돌아가는 단추 · 결과 그림
import { reviewResumeTarget } from './review-resume.js';   // #4632 ③ 앱 화면 새로고침 복귀
import { setupHolds } from '../lib/team-boot-rules.js';
import { coverTeamBoot } from './team-boot.js';
import { onboardingDone, markWelcomeSeen } from './welcome-state.js'; // #/welcome 처음 설정의 표식(#1813·#2171)
import { SHARE_GUIDE_ROUTE, maybeShowShareGuide, openShareGuide } from './share-guide.js'; // #5598 «누가 무엇을 보나요»
import { onOpenComputerSettings } from './me-computer.js';   // #5965 — 앱 메뉴의 «이 컴퓨터 설정…» 이 설정 창의 그 칸을 연다
import { unlockDest } from '../lib/app-gate-rules.js';
import { coverAppGate, planAppGate, startAppGate } from './app-gate.js';   // #5965 앱 문 — 브라우저에서는 앱을 받기 전까지 전체 화면으로 앱 받기 · 설치 · 앱 열기. 앱에서는 곧장 연결 화면
import { refreshImportBadge } from './import-badge.js';   // #6065
import { welcomeResumeRow } from './welcome-card.js';
import { maybeOpenSetupFilm } from './setup-film.js';
import { filmOfRoute, openWelcomeFilm } from './welcome-film.js';   // #5598 영상 창 주소(#/film/intro — CLI 설치 끝 상자의 «안내 영상 보기»)
import { resumeSetupWatch } from './setup-watch.js'; // #5167 처음 설정 뒤 정리 진행 띠
import { startAutoFolders } from './auto-folders.js';
import { outlookAdminConsentBox } from './outlook-admin.js';   // #4211 — 관리자 허용에 막힌 복귀 화면의 다음 한 걸음
import { $view, api, el, featureOn, state, takeShellSwitch, toast } from '../core.js';
import { EMBEDDED } from './embed.js';   // #1898 — 끼워 넣은 판은 셸 전환 도장을 소비하지 않는다
import { mountPreviewStrip } from './preview-strip.js';   // #5581 미리보기 안 표시 · 워크스페이스로 돌아가기
import { deviceStore, onShellPrefsAdopted, shellPrefStore, shellPrefsPush, shellPrefsSync } from './shell-prefs.js';   // #2460 — 사람이 고른 것의 정본은 서버
import { watchStaleShell } from '../gen-watch.js';   // #1841 — 앱 창이 낡은 판을 영영 들고 있던 것
import { workDayStart } from '../lib/sess-fold.js';   // #762 — 홈이 '오늘 일감'을 자르는 자(달력 자정이 아니다)
import { renderLiv } from '../liv.js';   // #4970 — 리브 화면(단독). 리브 세션이 있으면 그 세션 화면으로 간다(lib/liv-desk livRoute)
import { linkTokenOf, renderMessengerLink } from './messenger-link.js';   // #6668 메신저 본인 확인(#/messenger-link/<글>)
import { askHash, renderAskPage } from './ask-page.js';   // #5713 — 요청 주소(#/ask/<id>): 로컬 터미널의 AI 가 주는 링크가 오는 자리
import { focusAsk, mountFloatingAsks } from './session-ask-pane.js';
import { ALL_ASKS, getAsk, watchAsks } from '../asks/api.js';
import { SESSION_SUBMITTED } from '../session-submitted.js';
import { createParticipation } from './session-participation.js';
import { isLivBoard, isLivRoute, isLivSessionId, livRoute } from '../lib/liv-desk.js';
import { knownLivSessionId, livSessionId, livSessionIdWithin } from './liv-open.js';
import { CLASSIC_PAGES, aliasRoute, appByKey, appFrame, noteAppUse, noteInstalledAppOpened, openAppById, primeInstalledApps, sectionShown, setLaunchpadContext } from './apps.js';
import { setProductMarks, showProductNavigation } from './product-nav.js';
import { productLocation, productOn, productTabTitle, readProductMarks, rendererOwner, routeScreen, type ProductSection } from '../lib/product-routes.js';
import { openAppProperties } from './app-properties.js';
import { blockedScreen, blockedTitle } from './blocked-screen.js';
import { hasAppScreen } from '../lib/app-screen.js';   // #4485 후속 — 서버가 화면을 만드는 앱도 화면 앱
import { writeLeftAt } from '../lib/console-phase.js';   // #4876 — 세션을 떠난 때(곁칸 «콘솔» 의 «다녀온 사이» 기준)
import { instanceSideIcon, registerAppIcon } from './glass-icon.js';   // #4233 — 설치한 앱 줄의 그림을 런치패드와 맞춘다 · #4769 선언한 그림
import { browserSurface, hasBrowserSurface } from './browser-surface.js';
import { openProjPickModal, openProjPickPopover } from './proj-pick.js';   // 세션의 프로젝트 고르기 — 드롭다운·모달 두 그릇, 목록 한 벌
import { readListFavMsg } from '../lib/list-fav.js';   // #3870 — 액자가 알려 온 리스트 즐겨찾기 변경
import { HOSTING_GROUP, INVITED_GROUP, invitedRowStands } from '../lib/invited-up.js';   // #3870 — 홈 「초대받은 세션」·「초대한 세션」 층
import { appPinnedKeys, applyFavList, bySeen, drawSide as drawSideTree, isAppPinned, sideInvitedUp, loadFavLists, markNav, movePinnedSession, projLandingRoute, projectOrder, reloadSidePrefs, sessText, type SideInstance } from './side.js';
import { stateText } from './sess-table.js';   // Emil 안 14 — 상태 글자가 바뀐 판에만 이전 글자를 한 겹(곁칸 상태 줄도 같은 부품)
import { canMoveSess, dotCls, findSessIn, isHostingSess, isInvitedSess, isTrashedSess, mergeSessions, projName, refreshHomeRecents, renderHome, renderInbox, renderSession, type HomeDest, type Sess, type V2Data } from './views.js';
import { renderShareSheet, SHARE_SHEET } from './share-sheet.js';   // #6565 휴대폰 공유 창
import { sessRowKey } from '../lib/sess-find.js';   // #6123 — 좌측 목록 세션 줄 키를 세션의 정본 id 로 접는다
import { pickSessFace } from './sess-face.js';   // #2022 — 목록에 없는 세션의 이름·소속 폴백 규칙(순수)
import { mergeLogRows } from './log-rows.js';     // #2022 후속 — 기록 목록 두 겹(얕은 판 + 깊은 캐시) 합치기(순수)
import { keepObserved, type ObsMemory } from './obs-carry.js';
import { PINNED_GROUP, PRIORITY_GROUP, QUIET_RANK, dayGroup, pruneHolds, stepRowHold, type RowHold } from './hold-rules.js';   // #3856 — 「지금 볼 것」 해제·카드 자리 규칙(순수)   // #2544 후속 — 중계가 «못 본» 판을 직전 관측으로 잇는다(순수)
import { renderSessAll } from './sess-all-screen.js';   // #4158 [AI 세션] 전체 목록
import { renderFileView } from '../filepage.js';   // #4672 자료 보기 — 파일 링크(#/f?root=&path=) 하나를 자료 앱의 한 화면으로(클래식과 같은 코드)
import { shareRootLabel } from '../lib/sharelink.js';
import { isBuilderProjectName, isBuilderSession, isTrySessionRow } from '../lib/builder-flow.js';   // #4632 — 앱빌더 프로젝트 · 앱빌딩 세션 판정(순수)
import { appScreenSide, appScreenTitle, appScreenUp, leaveAppScreen, onAppScreenReady, openAppScreen, tellAppScreen, warmAppScreens, type ShellGives } from '../app-ui.js';   // #6759 앱 폴더의 화면
import { wikiScopeOf } from '../lib/wiki-list.js';
import { EMPTY_BOOK, closeSlot, closeTabGuests, openGuest, shownSlot, type GuestBook } from '../lib/aside-guests.js';   // #4233 손님 화면 장부(미리보기 = 연 탭 · 고정 문서 = 셸에 하나)
import { mountPanes } from './panes.js';   // 프로젝트 = 세션 화면(#1719 원준 2026-08-20) — 칸으로 나뉜 도킹 화면 하나뿐이다.
import { refreshDocks } from './pane-dock.js';   // #4443 — 곁칸 독의 설정·고정도 사람이 고른 것(서버 정본)이다
import { ASK_EVENT, settleAsk } from '../ask-answered.js';   // #6787 답을 고른 순간 «확인 필요» 를 끈다
import { sessStateKey, sessLabel } from '../session-status.js';
import { setViewers, activeNow, noteActivity, forgetHeard, SESSION_VIEW_EVENT } from './presence.js';   // #2116 — 열람 도장의 응답에 실려 오는 '지금 보고 있는 사람'
import { createTimeline, type TimelineHandle } from '../timeline.js';
import { loadSessionActivities } from '../timeline-sources.js';
import { loadThinTrail } from '../session-trail.js';   // #2233 — 팝아웃 창의 타임라인도 세션 전체(대화 사슬)를 본다
import { makeSplitter } from './split.js';
import { createSessionFiles, type FilesHandle } from './files.js';
import { createTabs, routeKey, routeSticky, type ShellTab, type TabsApi } from './tabs.js';
import { SESS_TITLE_CHANNEL, applySessTitleMsg, sessTitleMsg, syncDocTitle } from '../lib/doc-title.js';   // #5301 — 브라우저 탭 제목 = 지금 보는 화면의 이름
import { rememberFirstPrompt } from './quick-session.js';   // #4906 — 액자에서 만든 세션의 첫 지시를 이 문서의 기억으로 옮긴다
import { openRouteFirstPrompt } from '../lib/open-route.js';
import { WS_SWITCH_KEY, workspaceInfo } from './switcher.js';   // #2171 — 워크스페이스 전환 부팅에는 자동 진입하지 않는다 · #4054 배너 윗줄 이름
import { followAccounts, maybePromptGuest } from './me-guest.js';
import { maybePromptPcLink, waitForFree } from './pc-link-prompt.js';   // #6501 앱으로 들어왔는데 이 PC 가 여기에 연결돼 있지 않으면 한 번 묻는다
import { confirmSessionArchive, watchSessionTrash, SESSION_LEFT_EVENT } from '../session-actions.js';
import { mountMobileChrome, type MobileChrome, MOBILE_MQ } from './mobile.js';
import { drawRail, mountRail, railIsHidden, railShownSection, reloadRailPrefs, resetRailSection, setRailSection, toggleRail, type RailSection } from './rail.js';
import { histSideRows } from './hist-side.js';
import { activeKeyOfRoute, noteSideList, sideKeyOfRoute, sideOwnerOfRoute } from '../lib/side-owner.js';   // #4632 사이드바는 지금 화면의 앱 것 — 구역 · 앱 제 것 · 없음(그 자리까지 앱이 쓴다)
import { lastAsk } from './last-ask.js';   // #2016 6차 — 세션 행 둘째 줄 '내 마지막 말'   // #2016 — 좌측 끝 레일(구역 + 워크스페이스 + 최근 앱), 보임/숨김
import { ASIDE_MSG, setAsideGuestOpener, type AsideGuest } from './aside-slot.js';
import { takeCreated } from './created-cache.js';
import { canForkSess } from './ctx-shell.js';   // #4135 — 세션 복제 가능 판정(우클릭 메뉴와 한 벌)
import { forkOthers, openForkPopover } from './session-fork.js';
import { refreshNodes, runNodes, runPrefs } from './run-picker.js';
import { computerLabel } from '../lib/node-platform.js';   // 곁칸 머리의 «도는 컴퓨터» 도 id 가 아니라 컴퓨터 이름으로
import { closeSettings, openSettings } from './settings.js';   // #6702 [전체 설정] — 탭이 아니라 화면 전체를 덮는 창
import { SETTINGS_ROUTE, settingsKeyOf } from '../lib/settings-map.js';
import { openMeModal, type MeModalOpts } from './me-modal.js';   // #1898 — 클래식에서 올라온 부팅이 [화면] 자리를 되연다
import type { AiAccountTab } from './ai-account-pane.js';
import { bindOmniKey, omniOpen, setOmniHooks } from './omni.js';
import { omniKeyHint } from '../lib/omni-chord.js';   // #5807 맨 윗줄 맨 왼쪽 단추가 검색일 때의 단축키 이름 — 검색칸 · 레일 [검색] 칸과 같은 이름
import { isMacPlatform } from '../lib/finder-keys.js';
import { createSideTruth } from '../lib/side-boot.js';   // #3870 — 목록의 정본을 다 받았을 때만 loadedAt 을 찍는다
import { createWriteHolds } from '../lib/write-hold.js'; // #3870 — 방금 치운 · 버린 줄을 떠 있던 읽기가 되세우지 않게
import { markTrashed, stampTrashedRows, trashedTabKeys, unmarkTrashed } from './trash-hold.js';   // #3870 — 휴지통 표식을 목록 재료에 비추기(순수)
import { projectPageHref, projectPageId } from '../lib/proj-page.js';   // #3870 프로젝트 화면 주소 한 벌(사이드바 [→]·통합검색)
import { mountTips } from './tip.js';   // #5869 안 06 — 아이콘 단추의 이름표
import { mountCtxMenus } from './ctx-registry.js';   // #3784 우클릭 메뉴 배선(표 data-ctx 를 읽는다)
import { mountCtxShell } from './ctx-shell.js';     // #3784 셸이 아는 것(세션·프로젝트·앱·알림)의 메뉴   // 통합검색(⌘K) — 지식·프로젝트·자료·세션·세션이력 한 칸
import { homeRowExcluded, instBrowserHost, rowStands, type InstFacts } from '../lib/row-stands.js';
import { announceDeskTitlebar, mountTitlebar, type Titlebar } from './titlebar.js';      // 데스크톱 창 맨 윗줄(최소화·닫기와 같은 줄)을 탭 줄이 쓴다
import { dismissAppUi, mountAppUiFrame, openAppUi, pushAppState } from './app-ui.js';
import { ensureAppGrant, listSessionApps } from './app-session.js';
import { appGrantReturn } from '../lib/app-address.js';   // #4482 동의 경유에서 돌아갈 앱 주소(열린 리다이렉트 방지)
import { cachedAppInstance, closeAppInstance, createAppInstance, openInstalledApp, dismissedRefsOf, dismissSessions, ensureSessionAppInstance, ensureSingletonAppInstance, getAppInstance, listAppInstances, updateAppInstance, type AppInstanceRecord } from './app-instance.js';
import { keptSessionRefs, planDismissMigration, sessRowVerdict, verdictStands, withoutSessionKeys, type SessRowVerdict } from './sess-visibility.js';   // #3855·#3857 — 세션 행이 서는 규칙(순수)
import { mountAppRuntimeView } from './app-runtime.js';
import { activeNavKey } from './shell-surfaces.js';   // #1780 — 최상위 화면 대장(무엇이 앱이고 무엇이 OS 표면인가)
import { refreshUnread, startNotificationBanners, startUnreadWatch } from './notifications.js';   // #1891 — 배너는 화면과 무관하게 뜬다 · #4180 — 홈 종의 안 읽은 수 시계
import { startLiveSync } from './live-sync.js';   // #2041 — 배너가 뜨는 그 순간 목록도 그 순간을 본다
import { startPaneSync } from './pane-sync.js';   // #6256 — 곁칸 상태(열린 앱 · 탭 · 웹 주소)의 정본은 서버 — 다른 기기 · 창과 맞춘다
import { startBrowserHost } from './browser-host.js';   // #4993 AI 와 사람이 같이 쓰는 브라우저 — 게이트웨이 명령을 받는 자리
import { installFrameFocus } from './frame-focus.js';
import { NO_PROJECT_NAME, isSpentLoginSess, isLoginSeatRow, isCollectSessRow, isHelperSessRow } from '../lib/proj-none.js';
import { helperRoute, isHelperSession, setHelperSessions } from '../lib/helper-sessions.js';   // #5999 — 연결 도우미 세션은 목록에 세우지 않는다(가져오기 창이 그 창)
import { sessionLivelyMode, unassignedSessionCopy } from '../lib/session-project-copy.js';
import { hiddenFromHome, isLooseLivWork, needsReply, livWorkName, livWorkNote, placeLivWork, sideProjectId } from '../lib/liv-work.js';   // #4551 — 위탁 워커 줄 = 리브가 한 일   // #4551 — 프로젝트에 안 붙은 세션 묶음의 이름 한 자리
import { touchText } from '../lib/touch-only.js';

// 팝아웃 창(#1744) — 세션 화면 [⋯ ▸ 새 창]이 `?solo=1` 로 여는 같은 앱. **좌측(과 탭 줄)만 없다**:
//  가운데(터미널·대화)와 우패널은 본 화면과 한 코드다. 실험장으로 갈아타도 이 창은 그대로 서야 한다.
const SOLO = new URLSearchParams(location.search).get('solo') === '1';
let root: HTMLElement | null = null;
let railEl: HTMLElement | null = null;    // #2016 좌측 끝 레일 — 구역 넷·워크스페이스·최근 앱·[앱]·[나]
let sideEl: HTMLElement | null = null;
/** 처음 설정 막2·3의 «유령 셸»(#2232, 노션 p2~4) — 사이드바·레일·맨윗줄·손잡이가 **보이되 만질 수 없다**.
 *  종전엔 온보딩 중에 실제 사이드바가 그대로 살아 있어 세션 하나만 눌러도 처음 설정에서 빠져나갔다(원준님 실측 2026-08-28).
 *  흐림은 CSS(#v2-root.ob-ghost, 41-onboarding.css), 차단은 `inert` — 클릭뿐 아니라 Tab 포커스·보조기기까지 막아야
 *  «아무것도 안 눌린다» 가 참이다(pointer-events 만으론 키보드로 들어간다). 나가는 문은 화면 안의 [나중에 할게요] 뿐. */
function setObGhost(on: boolean): void {
  if (!root) return;
  on = on || !!obLockSid();   // #5058 — 처음 설정이 리브 대화에서 이어지는 동안은 누가 풀어 달라고 해도(처음 설정 화면이 걷히며) 잠근 채 둔다
  root.classList.toggle('ob-ghost', on);
  //  #5058 — 폰의 아래 탭 막대(.v2-mtabs)도 잠근다. 안 잠그면 누를 수는 있는데 잠금이 그 대화로 되돌려 «눌러도 안 된다» 가 된다.
  const parts: (Element | null)[] = [sideEl, railEl, root.querySelector(':scope > .v2-topbar'), root.querySelector(':scope > .v2-mtabs'), ...Array.from(root.querySelectorAll(':scope > .v2-split-x'))];
  for (const p of parts) if (p) p.toggleAttribute('inert', on || obImport);   // 가져오기 처음 설정의 잠금(아래)은 그 화면이 걷힐 때 함께 풀린다
}
/* ── 처음 설정 = 가져오기 페이지(#6065 · 2026-12-11 원준 실가입 신고) ─────────────────────────────────────────
 *  앱 문 대상의 처음 설정(#/welcome)은 가져오기 페이지 그 자체다. 그런데 주소가 #/welcome 이라 셸은 그 화면을 «모르는 앱» 으로 보고
 *  레일은 홈에 켜고 사이드바를 세웠다(원준 «[레일][사이드바][가져오기 창] · 레일은 홈이 선택돼 있고 · 쓸데없는 사이드바»).
 *  그 화면이 서 있는 동안 처음 설정 주소는 **가져오기와 같은 셸**이다 — 레일은 가져오기에 켜지고, 사이드바는 없다(activeKeyOf · sideOwnerOfShell).
 *  그리고 다른 곳으로 빠질 수 없다(«다른 곳 클릭해서 들어갈 수도 있을 것 같은 환경 · 블러 씌우든 해서 못 건드리게») —
 *  레일 · 맨윗줄 · 탭 줄 · 폰 아래 탭을 흐리고 inert 로 잠근다(41-onboarding.css ob-import). 나가는 문은 화면 안의 띠 단추([나중에 할게요] · [홈으로])뿐이다. */
let obImport = false;
const isWelcomeRoute = (route: string): boolean => routeKey(route) === 'raw:welcome';
function setObImport(on: boolean): void {
  obImport = on;
  if (!root) return;
  root.classList.toggle('ob-import', on);
  const parts: (Element | null)[] = [railEl, root.querySelector(':scope > .v2-topbar'), root.querySelector(':scope > .v2-mtabs'), root.querySelector('.v2-tabs'), ...Array.from(root.querySelectorAll(':scope > .v2-split-x'))];
  for (const p of parts) if (p) p.toggleAttribute('inert', on || root.classList.contains('ob-ghost'));
}
/** 통합한 앱마다 마지막으로 본 목록(앱 id → 활성 키) — 같은 앱의 목록 없는 화면으로 옮겨도 그 목록이 남는다(#6933 lib/side-owner). */
const listSeen = new Map<string, string>();
/** 둘 수 있는 목록인가 — 켜져 있는 메뉴이고, 세션 이력은 그 앱이 줄을 보낸 뒤에만(hist-side.ts — 줄은 그 화면의 액자가 준다). */
const listUsable = (s: ProductSection): boolean => sectionShown(s) && (s.screen !== 'sessions' || histSideRows() !== null);
/** 이 주소에서 서는 목록의 활성 키. */
function sideKeyOf(route: string): string { return obImport && isWelcomeRoute(route) ? 'connect' : sideKeyOfRoute(route, listSeen, listUsable); }
/** 이 주소의 사이드바 주인 — 셸이 묻는 자리는 모두 이 함수다(가져오기 처음 설정이 서 있으면 처음 설정 주소도 가져오기처럼 «없음»). */
function sideOwnerOfShell(route: string): ReturnType<typeof sideOwnerOfRoute> {
  if (blockedTitle(routeScreen(route)) && sideKeyOf(route) === activeKeyOfRoute(route)) return 'none';   // 꺼 둔 화면의 목록은 받을 수 없다(blocked-screen.ts)
  return obImport && isWelcomeRoute(route) ? 'none' : sideOwnerOfRoute(route, sideKeyOf(route));
}
/* ── #5058 처음 설정 잠금 — [연결할게요] 뒤 리브와 앱을 잇는 대화까지가 한 처음 설정이다(원준님 2026-10-27) ─────────────
 *  종전엔 화면의 처음 설정(#/welcome)이 [연결할게요]에서 끝나, 그 뒤 리브 대화 도중 새로고침·창 닫기·오른쪽 칸의 앱 한 줄만으로
 *  흐린 사이드바가 풀리고 사람은 «이전으로 돌아갈 길» 을 잃었다. 서버가 «아직 그 대화 중» 이라고 하면(me.onboarding_session —
 *  src/org/delivery/first-run.ts onboardingLockSession) 셸은:
 *   · 부팅마다 그 세션으로 데려간다(새로고침 · 창을 강제로 닫거나 앱을 껐다 켜도 하던 자리)
 *   · 사이드바·레일·맨윗줄을 유령으로 잠근다(setObGhost 가 이 값을 본다)
 *   · 그 세션과 외부 앱 연결 화면만 오가게 한다 — 연결 스킬이 비밀 값을 넣으라고 #/connect/<앱> 으로 보낸다(connect-skills «화면에서 받는다»)
 *   · 위에 띠 하나 — 세션에선 [앱 연결은 나중에 할게요](유일한 나가는 문), 연결 화면에선 [← 리브 대화로 돌아가기]
 *  풀리는 때: 리브가 처음 수집 끝을 찍거나 · 사람이 나중에 하기로 하거나 · 서버 상한(24시간). 셸은 잠긴 동안 서버에 다시 묻는다. */
const OB_LOCK_POLL_MS = 15_000;
let obLockBar: HTMLElement | null = null;
let obLockTimer: ReturnType<typeof setInterval> | null = null;
function obLockSid(): string | null {
  const v = (state.me as { onboarding_session?: unknown } | null | undefined)?.onboarding_session;
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}
/** 이 주소가 잠긴 동안 갈 수 있는 자리인가 — 그 리브 세션(두 철자 모두) · 외부 앱 연결 화면. */
function obLockAllows(route: string, sid: string): boolean {
  const k = routeKey(route);
  if (k === 'raw:connect' || k.startsWith('raw:connect/') || k.startsWith('raw:connect?')) return true;
  if (!k.startsWith('s:')) return false;
  const id = k.slice(2);
  if (id === sid) return true;
  const a = findSess(id), b = findSess(sid);
  return !!(a && b && a.id === b.id);
}
function obLockHash(sid: string): string { return '#/s/' + encodeURIComponent(findSess(sid)?.id || sid); }
/** 띠를 지금 화면에 맞춘다 — applyTabChrome 이 화면이 바뀔 때마다 부른다. */
function paintObLock(tab: ShellTab | null): void {
  const sid = obLockSid();
  if (!sid || !root) { obLockBar?.remove(); obLockBar = null; return; }
  setObGhost(true);
  if (!obLockTimer) obLockTimer = setInterval(() => { void recheckObLock(); }, OB_LOCK_POLL_MS);
  const onConnect = !!tab && routeKey(tab.route).startsWith('raw:connect');
  const bar = el('div', { class: 'ob-lockbar', role: 'status' },
    onConnect
      ? el('a', { class: 'ob-lockbar-back', href: obLockHash(sid), glyph: '← 리브 대화로 돌아가기' })
      : null,
    el('span', { class: 'ob-lockbar-t', text: onConnect
      ? '처음 설정 중이에요. 여기서 할 일을 마치면 리브 대화로 돌아가 주세요.'
      : '처음 설정 중이에요. 리브와 앱 연결을 마치면 전체 화면이 열려요.' }),
    onConnect ? null : el('button', { type: 'button', class: 'ob-lockbar-later', text: '앱 연결은 나중에 할게요',
      title: '처음 설정을 여기서 마칩니다. 앱 연결은 나중에 ‘가져오기’나 리브 대화에서 이어 하실 수 있어요.',
      onclick: (ev: Event) => { void deferObLock(ev.currentTarget as HTMLButtonElement); } }));
  if (obLockBar) obLockBar.replaceWith(bar); else root.append(bar);
  obLockBar = bar;
}
function releaseObLock(msg?: string): void {
  if (state.me) (state.me as { onboarding_session?: string | null }).onboarding_session = null;
  if (obLockTimer) { clearInterval(obLockTimer); obLockTimer = null; }
  obLockBar?.remove(); obLockBar = null;
  //  처음 설정 화면이 떠 있으면 그 화면이 제 유령을 다룬다 — 그 밖에서만 푼다.
  const cur = tabsApi?.current();
  if (!(cur && isWelcomeRoute(cur.route))) setObGhost(false);
  if (msg) toast(msg);
}
/** 잠긴 동안 서버에 다시 묻는다 — 리브가 끝 표식을 찍었으면 그 자리에서 푼다. 못 물었으면 그대로(다음 판에 다시). */
async function recheckObLock(): Promise<void> {
  if (!obLockSid() || document.visibilityState === 'hidden') return;
  try {
    const me: any = await api('/api/ui/me');
    const v = me && typeof me.onboarding_session === 'string' && me.onboarding_session.trim() ? me.onboarding_session.trim() : null;
    if (!v) releaseObLock('처음 설정을 마쳤습니다. 이제 라이블리의 모든 화면을 쓸 수 있습니다.');
  } catch (_) { /* 비치명 */ }
}
async function deferObLock(b: HTMLButtonElement): Promise<void> {
  b.disabled = true; b.textContent = '마치는 중…';
  try {
    await api('/api/ui/me/liv-profile', { method: 'POST', body: JSON.stringify({ welcome_deferred: true }) });
    releaseObLock('처음 설정을 마쳤습니다. 앱 연결은 리브 대화나 [가져오기]에서 이어서 할 수 있습니다.');
  } catch (e) {
    b.disabled = false; b.textContent = '앱 연결은 나중에 할게요';
    toast('지금은 마치지 못했습니다. ' + ((e as Error)?.message ?? e), true);
  }
}

let centerEl: HTMLElement | null = null;
let asideEl: HTMLElement | null = null;
let tabsApi: TabsApi | null = null;
let mobile: MobileChrome | null = null;   // ≤900px 모바일 크롬(#1777) — 상단 바·서랍. 데스크톱에선 보이지 않는 채로 달려 있다.
let titlebar: Titlebar | null = null;     // 데스크톱 앱 창 버튼·드래그를 위한 OS 크롬. 브라우저에선 null.
let webTopbar: HTMLElement | null = null; // 브라우저의 맨 윗줄(#2016 8차) — 데스크톱 창 줄과 같은 골격, 창 버튼만 없다.
let data: V2Data = { projects: [], sessions: [], loadedAt: 0 };
//  #4632 앱 찾기가 «앱빌더가 새로 만드는 중인 앱» 을 가를 때 셸이 아는 세션 · 프로젝트를 본다(apps.ts buildingNow).
setLaunchpadContext(() => ({ sessions: data.sessions, projects: data.projects }));
let projLoadedAt = 0;
const projRetried = new Set<number>();   // 목록에 없어 한 번 더 당겨 본 프로젝트 id(같은 id 로 반복 재조회 방지)
let suppressHash = 0;                    // 탭 전환이 만든 hashchange 를 라우터가 다시 그리지 않게
let prevActiveTab: ShellTab | null = null;   // #4480 바로 전에 켜져 있던 탭 — 크게 보기 탭을 떠나면 닫는다(onActivate)
/** 크게 보기(#/full/<앱>) 주소인가 — 셸을 덮는 지나가는 탭(#4480). */
const isFullRoute = (route: string): boolean => parseRoute(route).segs[0] === 'full';
// 프로젝트 화면(#1757) 핸들 — **탭마다 하나**. 탭이 다른 화면으로 가거나 닫힐 때 destroy(리브 턴 폴링 정지).
//  탭 전환(숨김)에는 살려 둔다 — 탭의 존재 이유(상태 보존)와 같은 원칙.
//  뷰가 둘(기본·캔버스)이라 핸들은 공통 계약 하나로만 본다 — 셸이 아는 것은 '언젠가 정리해야 한다'뿐이다.
const projViews = new Map<ShellTab, { destroy(): void; newSession?(): void; repaintDoor?(): void; toggleSide?(): void; rekeySession?(oldId: string, newId: string): boolean }>();
// 그 탭의 셸이 **어느 프로젝트로** 마운트됐나(#1834 후속). 세션을 목록에서 못 찾은 판에는 loose(0)로 마운트되는데,
//  종전엔 그 상태가 그대로 굳어 문패가 '프로젝트 없는 세션'이 되고 그 셸의 세션 목록도 남의 것이 됐다.
//  8초 갱신이 이 값과 세션의 실제 프로젝트를 대조해 어긋나면 다시 그린다.
const shellProject = new Map<ShellTab, number>();
function dropProjView(tab: ShellTab): void { const pv = projViews.get(tab); if (pv) { pv.destroy(); projViews.delete(tab); } }
function setTabAppInstance(tab: ShellTab, id: string, appId: string): void {
  tab.appInstanceId = id;
  tab.appId = appId;
}
function clearTabAppInstance(tab: ShellTab): void {
  tab.appInstanceId = null;
  tab.appId = null;
}

// ── 프로젝트 = 세션이 놓인 방(원준 2026-08-20) ────────────────────────────────
function canShowHelperBrowser(): boolean { return !SOLO && !EMBEDDED && hasBrowserSurface(); }
function noticeTarget(params: URLSearchParams): string {
  const id = params.get('helper');
  return id ? (findSess(id)?.id ?? id) : '';
}
/** 세션 주소의 대화 기록 번호와 이전 세션 번호를 현재 세션 번호로 맞춘다. */
function canonSessionHash(hash: string): string {
  const k = routeKey(hash);
  if (!k.startsWith('s:')) return hash;
  const id = k.slice(2);
  const s = findSess(id);
  if ((isHelperSession(id) || isHelperSessRow(s?.raw)) && canShowHelperBrowser()) return helperRoute(s?.id || id);
  return s && s.id && s.id !== id ? '#/s/' + encodeURIComponent(s.id) : hash;
}
function topSessionOf(projectId: number): Sess | null {
  if (!(projectId > 0)) return null;
  // 휴지통에 있는 세션은 후보가 아니다(#1851) — 프로젝트를 눌렀는데 버린 세션이 열리면 안 된다.
  const list = data.sessions.filter((s) => Number(s.projectId) === projectId && !isTrashedSess(s)).sort(bySeen);
  return list[0] || null;
}
/** 주소를 그 세션 것으로 바꾼다 — 라우터가 다시 돌아 셸을 그린다(프로젝트 주소는 거쳐 가는 문일 뿐이다).
 *  ⚠ replace 로 바꾼다 — push 로 남기면 '뒤로'가 프로젝트 주소로 돌아왔다가 다시 세션으로 튕겨 뒤로가기가 먹지 않는다. */
function goSession(sid: string, tab: ShellTab): void {
  const href = '#/s/' + encodeURIComponent(sid);
  // ⚠ tab.route 를 **미리 바꾸지 않는다** — 라우터는 '탭 라우트와 새 해시가 같으면 다시 그리지 않는다'로 동작하므로,
  //  먼저 바꿔 두면 이 이동이 통째로 삼켜져 화면이 비어 버린다(실측 2026-08-20).
  // ⚠ 이 이동은 **이 탭 안에서 이어지는 이동**이다(프로젝트 주소 → 그 프로젝트의 맨 위 세션). 세션 주소라고 해서
  //  새 탭을 만들면, 프로젝트 탭을 누를 때마다 탭이 하나씩 늘고 활성이 끝으로 튄다(원준 2026-08-20 신고 실측:
  //  '고객사 사용 분석' 탭을 눌렀더니 12번째 탭이 새로 생기고 그리로 옮겨 갔다). 그래서 hop 으로 표시해 둔다.
  if (location.hash !== href) inTabHops++;
  location.replace(location.pathname + location.search + href);
}
/** 같은 탭 안에서 이어지는 이동(리다이렉트)의 수 — onHash 의 '새 탭' 규칙만 건너뛴다(다시 그리기는 그대로 한다). */
let inTabHops = 0;

/** 이 탭이 지금 가리키는 세션의 박스 id(세션 탭이 아니면 ''). 복원 직전에 '옛 id' 를 집는 자리다. */
function prevSessionIdOf(tab: ShellTab): string {
  const k = routeKey(tab.route);
  return k.startsWith('s:') ? k.slice(2) : '';
}

/**
 * 박스 id 를 키로 쓰는 **이 브라우저의 세션별 상태**를 옛 id → 새 id 로 넘긴다(#2402).
 *
 *  옮기는 것은 사람이 그 세션에 **직접 건 것**뿐이다:
 *   · 핀(고정) — 사람이 "이건 계속 여기 두라"고 고른 자리다. 복원했다고 풀릴 이유가 없다.
 *   · 이름 기억 — 목록이 오기 전 첫 그림에서 쓰는 값(#2028). 새 박스도 같은 세션이니 같은 이름이다.
 *  ⚠ 치움(dismissed)은 **안 옮긴다** — 그건 '지금 이 상태를 봤다'는 표시라, 복원은 새 상태다(다시 보여야 맞다).
 */
/**
 * 생성·복원 응답(created-cache)으로 그 세션의 목록 행을 채운다 — 노드 세션은 목록 반영이 한 박자 늦다(#1541).
 *  #4694 — **같은 id 로 되살린** 세션은 목록에 이미 그 id 의 «중단됨»(restorable) 행이 있다. 그 행은 복원 전 사실이고
 *   복원 응답이 더 새 사실이라 바꿔 끼운다 — 안 바꾸면 다음 목록 갱신(최대 8초)까지 죽은 세션으로 그린다(대화 모드·터미널 없음).
 *   살아 있는 행이면 손대지 않는다(목록 폴링이 진실이다 — 일회용 항목은 다음에 비워진다). 바꿨으면 true.
 */
function seedCreated(id: string): boolean {
  const cur = findSess(id);
  if (cur && !cur.raw?.restorable) return false;
  const seeded = takeCreated(id);
  if (!seeded) return false;
  data.sessions = mergeSessions([seeded as any], []).concat(data.sessions.filter((x) => x.id !== id));
  return true;
}

/**
 * 세션 주소로 켠 부팅(#4989) — 목록 전량을 기다리지 않고 **그 세션 행 하나**로 화면부터 세운다.
 *  행은 목록과 같은 모양이다(서버가 같은 길로 만들고 거르는 자리만 앞당긴다 — src/terminal/routes.ts `only`). seedCreated 와 같은 자리
 *   (data.sessions)에 끼우고, 사이드바는 정본이 올 때까지 종전대로 막대로 둔다(loadedAt 은 0 그대로 — lib/side-boot).
 *  못 받으면 false(옛 서버 · 기록 uuid 주소 · 목록에 세우지 않는 세션 · 실패) — 부르는 쪽이 종전대로 전량을 기다린다.
 */
async function primeBootSession(id: string): Promise<boolean> {
  if (!id) return false;
  if (findSess(id)) return true;
  try {
    const d: any = await api('/api/ui/terminal/sessions?includeProjects=1&only=' + encodeURIComponent(id));
    //  옛 서버는 `only` 를 몰라 전량을 준다 — 그래도 그 행만 고른다.
    const row = (Array.isArray(d?.sessions) ? d.sessions : []).find((r: any) => r && String(r.id) === id);
    const s = row ? mergeSessions([row], [])[0] : undefined;
    if (!s || !listsSess(s)) return false;
    if (isHelperSessRow(s.raw)) return false;
    if (findSess(id)) return true;   // 그 사이 전량이 먼저 왔다 — 그 값이 정본이다
    data.sessions = [s].concat(data.sessions.filter((x) => x.id !== s.id));
    return true;
  } catch { return false; }
}

function adoptSessionLocalState(oldId: string, newId: string): void {
  if (!oldId || !newId || oldId === newId) return;
  if (findSess(oldId)?.participated) participation.submit(newId);
  movePinnedSession(oldId, newId);
  const kept = recallSessName(oldId);
  if (kept) rememberSessName(newId, kept);
}

/**
 * 복원(이어받기)으로 새 세션이 생겼다 — **그 탭만** 새 세션으로 옮긴다(#1834 후속).
 *
 * 종전엔 세션 화면이 location.hash 를 직접 바꿨다. 셸 안에서 그건 **활성 탭의 주소**라, 숨은 탭에서
 *  일어난 복원이 지금 보고 있는 탭을 남의 새 세션으로 끌고 갔다(상민님 지적 2026-08-20).
 *  활성 탭이면 주소까지 맞추고, 숨은 탭이면 그 탭의 라우트·제목·화면만 바꾼다(그 탭을 열면 맞는 화면이다).
 */
function resumedInTab(tab: ShellTab, sid: string): void {
  //  ★ 이 탭이 새 세션으로 옮겨 가기 **전에** 옛 id 를 집어, 그 세션에 걸린 로컬 상태를 함께 옮긴다(#2402).
  //   복원이 **새 박스 id** 를 만들면(강제 복원 등 — #4694 이후 대개는 같은 id 라 옮길 것이 없다) 핀·이름 기억처럼 박스 id 를 키로 쓰는 것들은 여기서 안 옮기면
  //   가리킬 행이 사라져 사람 눈엔 "핀이 풀렸다 · 이름이 되돌아갔다"가 된다(원준 신고 2026-08-28).
  adoptSessionLocalState(prevSessionIdOf(tab), sid);
  //  #4970 — 되살리기가 새 id 를 만들었으면 리브 좌표도 옮겨 갔다(서버가 이정표를 따라 읽는다) — 기억한 리브 id 를 새로 묻는다.
  //   안 그러면 30초 동안 되살린 리브 세션을 리브 세션으로 못 알아본다(터미널로 열리고 물음 자리 · 곁칸 «리브» 가 없다 — 격리 리뷰).
  void livSessionId({ fresh: true });
  const href = '#/s/' + encodeURIComponent(sid);
  tab.route = href;
  if (tabsApi?.current() === tab && location.hash !== href) { suppressHash++; location.hash = href; }
  tabsApi?.routed(tab);
  void renderRoute(tab);
  drawSide();
}

/**
 * #6165 — 되살리기가 **새 세션 id** 를 만들었고, 세션 화면이 그 자리에서 그 세션을 이어 간다(session-chat.ts adoptRevivedId).
 *  이 탭은 **다시 그리지 않는다**(resumedInTab 과 다른 점 — 그쪽은 탭을 통째로 다시 그려 대화창이 한 번 새로 섰다. 상민님 2026-12-12:
 *  «프롬프트 보내면 새로고침 한 번 되고 그다음에 터미널로 전환된다 — 한 번만 넘어가는 게 좋다»). 겉만 새 id 로 맞춘다:
 *   · 이 브라우저의 세션별 상태(핀 · 이름 기억) · 리브 좌표 — resumedInTab 과 같다.
 *   · 목록 — 옛 «중단됨» 행 자리에 새 행을 세운다(복원 응답의 전문 + 옛 행이 알던 소유 · 프로젝트 · 중앙 기록 좌표). 곧 정본 목록이 대체한다.
 *   · 주소 · 탭 제목 · 곁칸 — 세션 칸의 이름표를 바꾸면 셸이 맞춘다(panes rekeySession → onSessionPicked — 서랍에서 세션을 고를 때와 같은 길).
 *  이름표를 못 바꾸는 판(이 탭이 그 세션을 보고 있지 않다 · 칸 셸이 없다)은 **false** 를 돌려준다 — 세션 화면이 아무것도 바꾸지 않고
 *   종전대로 옮겨 간다(onResumed → resumedInTab — 옮겨 간 화면이 첫 지시를 받는다). 그 판단은 아무것도 바꾸기 전에 한다.
 */
function rekeyedInTab(tab: ShellTab, oldId: string, sid: string, row: unknown): boolean {
  if (!sid || sid === oldId) return false;
  const view = projViews.get(tab);
  if (!view?.rekeySession) return false;
  //  주소가 가리키던 이름(박스 id 일 수도, 그 대화의 uuid · 접힌 옛 id 일 수도 있다) — 목록을 바꾸기 **전에** 읽는다.
  const shown = prevSessionIdOf(tab);
  const shownIsOld = !!shown && (shown === oldId || findSess(shown)?.id === oldId);
  adoptSessionLocalState(oldId, sid);
  const old = findSess(oldId);
  const made = row && typeof row === 'object' && (row as any).id ? mergeSessions([row as any], [])[0] : null;
  const alts = [...new Set([...(old?.altIds || []), oldId])];
  const next: Sess | null = made
    ? { ...made, owned: made.owned || !!old?.owned, projectId: made.projectId ?? old?.projectId ?? null,
        logId: made.logId ?? old?.logId ?? null, logNode: made.logNode ?? old?.logNode ?? null, logTitle: made.logTitle ?? old?.logTitle,
        continuedFrom: made.continuedFrom ?? old?.continuedFrom,   // #6254 — 제목이 옛 대화의 것이라는 표식도 제목과 함께 넘긴다(콘솔 «처음 시킨 것»)
        createdAt: old?.createdAt || made.createdAt, altIds: alts }
    : old ? { ...old, id: sid, alive: true, raw: { ...(old.raw || {}), id: sid, restorable: false, endNote: null }, altIds: alts } : null;
  const before = data.sessions;
  if (next) data.sessions = [next].concat(data.sessions.filter((x) => x.id !== sid && x.id !== oldId));
  //  이름표 바꾸기 — 그 탭이 이 세션을 보고 있지 않으면 false 다. 그땐 목록을 되돌리고 물러난다(세션 화면이 종전 길로 간다).
  if (!view.rekeySession(shownIsOld ? shown : oldId, sid)) { data.sessions = before; return false; }
  takeCreated(sid);   // 복원 응답은 방금 목록에 세웠다 — 일회용 사본을 비운다(나중 라우트가 낡은 응답으로 행을 덮지 않게)
  adoptSessionLocalState(oldId, sid);
  if (shown && shown !== oldId && shownIsOld) adoptSessionLocalState(shown, sid);
  void livSessionId({ fresh: true });
  drawSide(); tabsApi?.paint();
  void loadData().then(() => { drawSide(); tabsApi?.paint(); });   // 곧바로 정본 목록으로(위 행은 임시다)
  return true;
}

/** 프로젝트 셸(문패 + 칸 + 세션 서랍)을 이 탭에 마운트한다. 세션 화면은 그 안 '세션' 칸에 통째로 들어간다. */
async function mountProjectShell(tab: ShellTab, projectId: number, sessionId: string | null, seq: number): Promise<void> {
  let detail: any = null;
  if (projectId > 0) { try { detail = await api('/api/ui/v6/projects/' + projectId); } catch (_) { detail = null; } }
  if (seq !== tab.seq) return;
  //  ⚠ 프로젝트 목록을 한 번이라도 받은 뒤에만 «목록에 없다» 로 읽는다(#4989). 세션 행 하나로 먼저 그린 부팅(primeBootSession)은
  //   목록이 아직 오는 중이라 비어 있다 — 그걸 «없다» 로 읽으면 같은 목록 전량을 한 벌 더 받는다(저속망에서 가장 비싼 요청이다).
  if (detail && projLoadedAt > 0 && !data.projects.some((p) => p.id === projectId)) void loadData({ projects: true }).then(() => { drawSide(); tabsApi?.paint(); });
  //  #4970 «리브 = 세션 하나» — 이 세션이 리브 세션인가(리브 좌표로 알아본다 — 이름 글자로 가르지 않는다). 리브 세션은 개인 폴더의 liv 에서
  //   프로젝트 없이 열리므로 프로젝트 없는 세션 화면에서만 서버에 묻는다(30초 기억). 리브 세션이면 물음 자리(입력칸 위 · 터미널이면 머리줄 아래) ·
  //   곁칸 맨 앞 «리브» 칸. 보기는 일반 세션과 같다(#4940 — 아래 mountSession 주석).
  const livId = projectId > 0 ? knownLivSessionId() : await livSessionIdWithin(1500);
  if (seq !== tab.seq) return;
  const isLiv = (sid: string | null | undefined): boolean => {
    if (!sid) return false;
    const s = findSess(sid);
    return isLivSessionId([sid, s?.id, s?.logId, s?.raw?.claudeSessionId], knownLivSessionId() || livId);
  };
  dropProjView(tab);
  shellProject.set(tab, projectId);
  if (tab.chat) { tab.chat.destroy(); tab.chat = null; }
  projViews.set(tab, mountPanes(tab.center, {
    data: () => data,
    id: projectId,
    detail,
    sessionId,
    livSession: projectId === 0 && isLiv(sessionId),
    onProjectChanged: () => { void loadData({ projects: true }).then(() => { drawSide(); tabsApi?.paint(); }); },
    onRenameProject: (pid, name) => renameProject(pid, name),   // 문패 연필 — 사이드바 줄 더블클릭과 같은 경로(#2579)
    // 문패 [세션 옮기기](#3778) — [⋯ ▸ 이 세션 ▸ 프로젝트] 와 같은 실행, 그릇만 모달. 조건도 같다(주인·초대받은 사람 — #3870 canMoveSess).
    canMoveSession: (sid) => { const s = data.sessions.find((x) => x.id === sid); return !!s && canMoveSess(s); },   // 창이 찾는 방식과 같게(정확히 그 id) · #3870 초대받은 사람도
    onMoveSession: (sid) => openProjectMoveModal(sid, tab),
    // 문패 [세션 복제](#4135) — 주인·초대받은 사람(#3870) · 살아 있음 · 복제 수단이 있는 AI 에만. 같은 판정을 세션 우클릭 메뉴(ctx-shell)가 쓴다.
    canForkSession: (sid) => { const s = data.sessions.find((x) => x.id === sid); return !!s && canForkSess(s); },
    onForkSession: (sid, anchor) => forkSession(anchor, sid),
    //  좁은 폭(≤900)의 곁칸 = 오른쪽 서랍(#4088). 셸이 곁칸에 무언가를 켜면 서랍을 열어 준다 — **보이는 탭일 때만**
    //   (숨은 탭의 터미널이 보낸 미리보기 링크가 지금 보는 탭의 서랍을 열면 안 된다).
    onOpenDrawer: () => { if (mobile && tabsApi?.current() === tab) { applyTabChrome(tab); mobile.openAside(); } },
    onCloseDrawer: () => mobile?.closeAll(),
    // 서랍에서 세션을 갈아 끼웠다 — 셸은 살려 두고 **주소·탭 제목만** 그 세션 것으로(라우터를 다시 돌리지 않는다).
    onSessionPicked: (sid) => {
      // 세션을 고르면 그 세션 주소, 새 세션 자리로 돌아가면 **?new=1** 을 붙인 프로젝트 주소.
      //  쿼리를 붙이는 이유: 프로젝트 주소만 두면 새로고침·탭 복원 때 라우터가 '맨 위 세션'으로 보내 버려
      //  열어 둔 새 세션 자리가 사라진다. routeKey 는 '?' 앞만 보므로 탭 동일성에는 영향이 없다.
      const href = sid ? '#/s/' + encodeURIComponent(sid) : '#/p/' + projectId + '?new=1';
      tab.route = href;
      // 셸은 그대로 두고 주소·탭 제목만 바꾼다 — hashchange 를 한 번 삼켜 라우터가 다시 그리지 않게.
      //  ⚠ 값이 같으면 hashchange 가 아예 안 나므로 그때는 세지 않는다(안 그러면 다음 진짜 이동을 삼킨다).
      //  ⚠ 주소는 **활성 탭의 것**이다 — 숨어 있는 탭이 스스로 세션을 갈아탈 때도(목록에서 사라진 세션의
      //   유예 뒤 폴백, panes-parts sessionsPart.paint) 이 훅이 불린다. 그때 location 을 만지면 지금 보고 있는
      //   **다른 탭의 주소**를 덮어쓴다. 그 탭이 활성일 때만 맞추고, 아니면 탭 제목만 바꾼다(activate 가 나중에 맞춘다).
      if (tabsApi?.current() === tab && location.hash !== href) { suppressHash++; location.hash = href; }
      tabsApi?.routed(tab);
      drawSide();
    },
    // 새 세션 자리에서 방금 만든 세션 — 그 전문을 **지금** 목록에 끼워 넣는다(#1719 원준 2026-08-20 신고:
    //  "엔터 친 다음에 클로드 미러링이 새로고침 안 하면 안 나온다"). 20초 폴링을 기다리면 그 사이 세션 화면이
    //  붙을 세션을 못 찾아 빈 채로 굳었다. 홈 입력창은 라우트가 created-cache 로 같은 일을 한다 — 여기는 셸이 산 채로
    //  칸만 갈아 끼우는 경로라 라우트를 거치지 않으므로 그 자리를 이 훅이 맡는다.
    onSessionCreated: (row) => {
      if (!row || !row.id) return;
      data.sessions = mergeSessions([row], []).concat(data.sessions.filter((x) => x.id !== String(row.id)));
      drawSide(); tabsApi?.paint();
      void loadData().then(() => { drawSide(); tabsApi?.paint(); });   // 곧바로 진짜 목록으로 대체(이 낙관 행은 임시다)
    },
    // 세션 화면 자체 — 우패널이 없는 셸이라 발자취·파일은 넘기지 않는다(맥락은 곁칸이 쥔다).
    //  발자취(trail)는 넘긴다: 곁칸 [타임라인]이 **그 세션의** 발자취를 그리는데 그 재료가 여기서 읽히는 대화다.
    //  그릇은 셸(panes.ts)이 세션마다 쥐고 여기로 건네준다.
    mountSession: (host, sid, o) => {
      //  #6165 — 이 세션 화면이 그 자리에서 새 id 를 이어받을 수 있다(onRekeyed). 아래 단추들은 **누를 때의** id 로 일한다 —
      //   붙일 때의 id 로 굳히면 이어받은 뒤의 [이름 바꾸기] · [옮기기] · [복제] · [보관]이 꺼진 옛 세션을 가리킨다.
      // renderSession이 반환되기 전에도 머리줄에서 복제 가능 여부를 묻는다.
      let h: ReturnType<typeof renderSession> = null;
      const now = (): string => h?.id || sid;
      h = renderSession(host, data, sid, {
        //  ★ 리브 세션도 보기는 일반 세션과 같다(#4940 상민님 2026-10-23 «그냥 터미널로 열면 되잖아… 하네스 뜨기 전까진 터미널 모사한
        //    대화화면 보여주다가 하네스 뜨면 넘어가면 된다») — 종전 «대화 보기가 본자리»(chatHome, 원준 2026-09-14)를 걷었다.
        //    대화가 본자리면 하네스가 첫 실행 화면에서 기다릴 때 사람은 그 화면을 못 보고 «전달하는 중…» 에 갇힌다(셀프호스트 실측).
        //   #5713 — AI 가 건 요청(옛 리브 물음 카드)은 대화창이 아니라 곁칸 «요청» 칸에 뜬다(어느 세션이든 — session-ask-pane.ts).
        trail: (o && o.trail) || null,
        //  머리줄 [자료](#4088 후속) — 곁칸의 자료 칸을 켠다(폰: 서랍). 셸(panes.ts)이 준 배선을 그대로 넘긴다.
        onOpenFiles: o && o.openFiles ? o.openFiles : undefined,
        filesLabel: o && o.filesLabel ? o.filesLabel : undefined,
        //  #4443 머리줄 [붙은 앱]. 셸(panes.ts)이 준 배선을 그대로 넘긴다(좁은 폭에서만 보인다).
        appDoor: o && o.appDoor ? o.appDoor : undefined,
        //  폰은 세션 화면에서 맨 윗줄(☰)을 걷는다 — 머리줄의 ≡ 가 사이드바 서랍을 연다(#4229 후속).
        onOpenSidebar: () => mobile?.openSide(),
        watchSidebar: (fn) => (mobile ? mobile.watchSide(fn) : () => { /* 셸이 없다 */ }),
        onPickProject: (anchor) => openProjectPicker(anchor, now(), tab),
        onRename: (label) => renameSession(now(), label, tab),
        onArchive: () => void archiveSession(now()),
        // 자동 복원은 **보이는 탭에서만**, 복원 뒤 이동은 **그 탭만**(#1834 후속 — session-chat.ts isVisible/onResumed 주석).
        isVisible: () => tabsApi?.current() === tab,
        onResumed: (nid) => resumedInTab(tab, nid),
        onRekeyed: (oldId, nid, row) => rekeyedInTab(tab, oldId, nid, row),   // #6165 — 새 id 로 되살아나도 이 화면이 그대로 이어 간다
        //  #5319 — 문패에 있던 [세션 복제] · [세션 옮기기] 가 세션 머리줄로 내려왔다(원준 2026-11-04 v2 확정안). 실행 · 술어는 문패 때와 같다.
        bigHead: true,
        onFork: (anchor) => forkSession(anchor, now()),
        canFork: (t) => { const s = findSess(t.id) ?? findSess(now()); return !!s && canForkSess(s); },   // 문패 canForkSession 과 같은 찾기
        onMove: () => openProjectMoveModal(now(), tab),
        moveLabel: projectId === 0 ? '프로젝트에 붙이기' : '옮기기',
      });
      tab.chat = h;      // 20초 목록 갱신이 이 핸들로 상태를 흘려보낸다
      return h;
    },
  }));
  tab.aside.replaceChildren();   // 우패널 없음 — 맥락은 화면 안(칸)에서 산다
  if (tabsApi && tabsApi.active() === tab) applyTabChrome(tab);   // 좁은 폭의 [타임라인] 단추가 곁칸을 알게(#4088)
  //  #4970 — 리브 id 를 1.5초 안에 못 받았으면 기억한 값으로 그렸다. 늦게 온 답이 «이 세션이 리브 세션인가» 를 바꾸면 **한 번** 다시 그린다
  //   (안 그러면 첫 응답이 느린 날 리브 세션이 끝까지 터미널로 · 물음 자리 없이 남는다 — 격리 리뷰). 답이 같으면 아무것도 안 한다 —
  //   다시 그릴 때는 기억이 새것이라 같은 답이 나와 되풀이되지 않는다. 쓰던 글은 세션별로 기억된다(saveComposeDraft).
  if (projectId === 0 && sessionId) {
    const drawnLiv = isLiv(sessionId);
    void livSessionId().then(() => {
      if (seq !== tab.seq || isLiv(sessionId) === drawnLiv) return;
      //  그사이 이 탭에서 다른 세션을 골랐으면(좁은 폭 서랍 — seq 를 안 올린다) 그 세션이 지금 화면이다 — 건드리지 않는다.
      if (routeKey(tab.route) !== 's:' + sessionId) return;
      //  숨은 탭이면 돌아올 때 다시 그린다(replaceRoute 와 같은 길) — 지금 그리면 renderRoute 의 전역 일(앱 겹창 닫기 · 사이드바 표시)이
      //   보고 있는 다른 탭을 건드린다(격리 리뷰).
      if (tabsApi?.current() !== tab) { tab.rendered = false; return; }
      void renderRoute(tab);
    });
  }
}
// 프로젝트 목록은 워크스페이스 전체(수백 건·설명 포함이라 1MB 를 넘는다) — 세션처럼 20초마다 당기지 않는다.
const PROJ_TTL_MS = 5 * 60 * 1000;

/** OAuth 릴레이에서 돌아온 탭 한 장(#2232) — 셸 없이 결과 카드 하나.
 *  원래 탭은 신호(BroadcastChannel)로 이미 «연결됨» 으로 바뀌고 있다 — 이 탭에서 할 일은 «닫고 돌아가기» 라, 그걸 **버튼**으로 준다.
 *  팀 온보딩(team — 주소의 relay_team=1)은 평소 브라우저에서 허용하고 오므로 [앱으로 돌아가기] 가 첫 단추다(원준 2026-12-23).
 *  (#5058) 종전엔 글 두 줄뿐이라 «그래서 뭘 하지?» 였다(원준님 2026-10-27 «디자인 너무 개구림 · 버튼 눌러 창 닫는 흐름도»).
 *  ⚠ window.close() 는 스크립트가 연 탭에서만 먹는다 — [허용]을 누르러 연 새 탭이면 닫히고, 사람이 주소를 직접 열었으면
 *   브라우저가 조용히 무시한다(오류도 안 난다). 그래서 잠시 뒤 아직 열려 있으면 직접 닫는 법을 말하고, 이 탭에서 이어 갈 길을 준다. */
function renderRelayLanding(root: HTMLElement, l: { app: string; label: string; ok: boolean; err: string; admin?: boolean }, team: boolean): void {
  root.className = 'v2-relay-landing';
  //  #6668 리브 슬랙 앱 설치 — 자료 연결이 아니라 «가져오기» 화면에 이어질 것이 없다. 결과는 슬랙의 첫 인사로 확인한다.
  const liv = l.app === 'slack_agent';
  const back = location.pathname + (liv ? '#/' : '#/connect/' + encodeURIComponent(l.app));
  const blocked = el('p', { class: 'v2-relay-blocked', hidden: true,
    text: touchText('이 창을 자동으로 닫지 못했어요. 직접 닫아 주세요.', '이 창을 자동으로 닫지 못했어요. 탭의 닫기 단추나 ⌘W(윈도우는 Ctrl+W)를 눌러 닫아 주세요.') });
  //  팀 온보딩이어도 리브 설치(#6668)는 슬랙에서 첫 인사를 확인하면 끝이라 돌아갈 앱 화면이 없다 — 그때는 [이 창 닫기] 가 첫 단추다.
  const goApp = team && !liv ? appOpenLink(document) : null;
  const closeBtn = el('button', { type: 'button', class: `btn ${goApp ? '' : 'btn-primary '}v2-relay-close`, text: '이 창 닫기' }) as HTMLButtonElement;
  closeBtn.onclick = () => {
    window.close();
    setTimeout(() => { if (!window.closed) blocked.hidden = false; }, 300);
  };
  root.replaceChildren(el('div', { class: 'v2-relay-page' },
    el('div', { class: team ? 'v2-relay-card v2-relay-liv' : 'v2-relay-card', role: 'status' },
      relayMark(document, l.ok, team),
      el('h1', { class: 'v2-relay-title', text: l.ok ? `${l.label} 연결을 마쳤어요` : `${l.label} 연결을 마치지 못했어요` }),
      el('p', { class: 'v2-relay-sub', say: liv ? (l.ok ? `슬랙에서 리브가 보낸 첫 인사를 확인해 주세요.${team ? '' : ' 이 창은 닫으셔도 됩니다.'}` : '라이블리로 돌아가 설치를 다시 시작해 주세요.') : l.ok
        ? (team ? '앱으로 돌아가면 다음 단계로 이어져요.' : '라이블리를 보던 원래 탭이 자동으로 \'연결됨\'으로 바뀌었어요. 이 창은 닫아도 돼요.')
        : l.admin ? `회사 계정이라 관리자가 먼저 허용해야 해요. 관리자가 허용한 뒤 ${team ? '' : '원래 탭의 '}가져오기에서 [Outlook 연결]을 다시 누르세요.`
        : team ? '앱으로 돌아가 다시 시도해 주세요.' : '원래 탭으로 돌아가 가져오기에서 다시 시도해 주세요.' }),
      ...(l.ok ? [] : [el('p', { class: 'v2-relay-err', text: l.err })]),
      //  #4211 — 회사 계정이 관리자 허용에 막혔다. «다시 시도»로는 영영 안 풀린다 — 관리자에게 보낼 링크가 곧 다음 한 걸음이다.
      ...(l.admin && l.app === 'outlook' ? [outlookAdminConsentBox(null, { strong: true })] : []),
      goApp, closeBtn,   // #6748 팀 온보딩은 앱에서 시작하니 앱으로 돌아간다. 웹만 쓰는 사람도 보는 화면이라 [이 창 닫기] 를 함께 둔다
      blocked,
      el('a', { class: 'v2-relay-alt', href: back, text: l.ok ? (team ? '이 창에서 계속하기' : '원래 탭이 없나요? 이 창에서 라이블리 계속하기') : '이 창에서 다시 시도하기' }))));
  setTimeout(() => (goApp ?? closeBtn).focus(), 50);
}

export async function bootV2(): Promise<void> {
  root = document.getElementById('v2-root');
  if (!root) return;
  //  #6721 셸의 액자(터미널 · 파일 보기)가 사라진 뒤 웹 칸에 글이 안 들어가던 것 — 창 초점 사건을 앱의 다른 코드보다 먼저 받아야 해서 맨 앞에서 건다(팝아웃도).
  if (hasBrowserSurface()) installFrameFocus();
  //  #6565 휴대폰 공유 창(`?share=1`) — 셸(사이드바 · 탭 · 알림 배너 · 설치 영상)을 세우지 않고 시키는 칸 한 장만 그린다(v2/share-sheet.ts).
  if (SHARE_SHEET) { renderShareSheet(root); return; }
  // 전환 표식은 설치 영상과 나머지 부팅 경로가 함께 사용한다.
  const wsSwitched = (() => {
    try { const v = sessionStorage.getItem(WS_SWITCH_KEY) === '1'; if (v) sessionStorage.removeItem(WS_SWITCH_KEY); return v; }
    catch (_) { return false; }
  })();
  coverTeamBoot(wsSwitched);   // #6783 — 팀 온보딩 창이 서기까지 셸과 가져오기 화면이 비치지 않게 덮는다
  await maybeOpenSetupFilm(wsSwitched);
  //  #4632 앱빌더 ③ 의 앱 화면(#/i/…)을 보던 중 새로고침 — 앱빌더로 돌려보내 같은 화면과 코멘트 막대를 다시 연다(v2/review-resume.ts).
  { const to = reviewResumeTarget(location.hash); if (to) location.replace(location.pathname + location.search + to); }
  root.hidden = false;
  watchStaleShell();   // #1841 낡은 화면 자가복구 — 데스크톱 앱 창은 다시 열려도 loadURL 을 건너뛴다.
  // 릴레이 복귀 알림(#1881) — CP OAuth 릴레이(슬랙·노션)가 테넌트로 돌려보낼 때 ?slack=ok|slack_error= /
  //  ?notion=ok|notion_error= 를 붙인다(해시 라우트 #/connect/<앱> 은 그대로 열린다). 여기서 한 번 알리고
  //  주소에서 지운다 — 안 지우면 새로고침·탭 복제 때마다 같은 토스트가 또 뜬다.
  {
    const q = new URLSearchParams(location.search);
    const team = relayTeamOf(q);
    let seen = false;
    let landing: { app: string; label: string; ok: boolean; err: string; admin?: boolean } | null = null;
    for (const [app, label] of [['slack', team ? '슬랙' : 'Slack'], ['notion', '노션'], ['outlook', 'Outlook'], ['slack_agent', '슬랙 리브']] as const) {
      if (q.get(app) === 'ok') {
        seen = true; landing = { app, label, ok: true, err: '' };
        //  #2232 — 이 탭은 [허용]을 누르느라 열린 **새 탭**이다. 원래 탭(처음 설정·외부 앱 연결)이 곧바로 알게 신호를
        //   보내고, 이 탭의 연결 화면에는 «원래 탭으로 돌아가세요» 를 띄울 표식을 남긴다(connect.ts 가 읽고 지운다).
        try { sessionStorage.setItem('lively.connect.return', app); } catch (_) { /* 프라이빗 모드 */ }
        try { const bc = new BroadcastChannel('lively-connect'); bc.postMessage({ app, ok: true }); bc.close(); } catch (_) { /* 미지원 */ }
      }
      const err = q.get(`${app}_error`);
      //  #4211 — CP 가 «회사 관리자 허용이 먼저»라고 가려 준 실패(outlook_admin=1). 복귀 화면이 다음 한 걸음(관리자 링크)을 보여 준다.
      if (err) { seen = true; landing = { app, label, ok: false, err, admin: q.get(`${app}_admin`) === '1' }; }
      q.delete(app); q.delete(`${app}_error`); q.delete(`${app}_admin`);
    }
    if (seen) { q.delete(RELAY_TEAM_PARAM); const rest = q.toString(); history.replaceState(null, '', location.pathname + (rest ? `?${rest}` : '') + location.hash); }
    //  #2232 — 돌아온 탭은 **셸을 통째로 띄우지 않는다.** «연결이 끝났어요 · 이 탭은 닫고 원래 탭으로» 한 장만 보인다
    //   (원준님 2026-08-28: "이것만 써있는 창 새로 만들어서 거기로 보내"). 종전엔 #/connect/<앱> 전체 화면 위에 배너였는데,
    //   설정·팀 수집·대화별 허용까지 다 펼쳐진 화면에서 사람은 «그래서 뭘 하지?» 가 된다. 이어서 할 사람에겐 링크 하나.
    if (landing) { renderRelayLanding(root, landing, team); return; }
  }
  document.documentElement.dataset.shell = 'booting';   // #6916 — 아래 'ready' 까지 휴대폰 앱은 켤 때의 로고 화면을 걷지 않는다. 여기까지 온 부팅만 'ready' 에 닿는다(mobile/src/shell/launch.mjs)
  //  #6173 — 앱 문이 설 수 있는 부팅이면 셸을 그리기 **전에** 덮는다(문 상태는 아래 planAppGate 가 계정 서버에 묻는다 — 그동안 워크스페이스가 반짝 보였다).
  coverAppGate();
  // #1891 — 받은 알림 배너. 화면과 무관하게 돈다(「확인할 것」 안에서만 띄우면 보고 있어야 알림이 뜬다).
  //  데스크톱 앱 안에서는 스스로 물러난다 — 그 앱이 트레이에서 같은 사건을 이미 띄운다(#1842).
  //  #4054 — 배너 윗줄은 이 탭의 워크스페이스 이름(문패와 같은 값 — switcher.ws()).
  startNotificationBanners(undefined, () => workspaceInfo().name);
  //  #4180 — 홈 종의 안 읽은 수. 종이 그려지든 말든 셸이 켜져 있는 동안 센다(홈으로 돌아온 순간 종이 «지금 값» 을 바로 받게).
  startUnreadWatch();
  // 실험장(#1719 원준): 작업대 골격(rail-mode)은 그대로 두되 **좌측 사이드바는 늘 보인다**(원준 2026-08-20:
  //  "새로고침하다 보면 사라질 때가 있다 — 항상 표시하고, 없앨 수는 없게. 폭만 끌어 조절"). 그래서
  //  여닫는 길(알약·×·핀)을 전부 걷고 **폭 손잡이 하나**만 남긴다 — 사라지지 않으니 되찾는 길도 필요 없다.
  //  #4533(상민님 2026-10-01) — 단, 그 손잡이를 **하한 밑으로 더 끌면** 사이드바가 닫힌다. 닫는 길은 그 몸짓 하나뿐이고
  //   (단추·× 없음 — 실수로 사라질 자리를 만들지 않는다), 되찾는 길은 창 맨 윗줄 ☰ 다(toggleDock — 독·사이드바가 둘 다
  //   닫혀 있으면 둘을 함께 연다). 닫힘은 이 기기의 기억이다(레일 접힘 HIDE_STORE 와 같은 급).
  root.classList.add('rail-mode');
  if (!SOLO) root.classList.toggle('side-closed', readSideClosed());
  root.classList.toggle('solo', SOLO);
  root.replaceChildren(
    ...(SOLO ? [] : [
      //  #2016 — 레일이 사이드바 **왼쪽**에 한 칸 더 선다. 폭은 접힘/펼침 두 값뿐이라 손잡이가 없다.
      railEl = el('nav', { class: 'v2-rail', 'aria-label': '구역' }),
      sideEl = el('nav', { class: 'v2-side stu-side', 'aria-label': '탐색' }),
      makeSplitter({ axis: 'x', key: 'side-w', cssVar: '--v2-side-w', target: root, def: 316, min: SIDE_MIN_W, max: 560, grow: 1, label: '사이드바 너비',
        collapse: { below: SIDE_MIN_W - SIDE_CLOSE_SLACK, onChange: setSideClosed } }),
    ]),
    centerEl = el('div', { class: 'v2-main', id: 'v2-main' }),
    makeSplitter({ axis: 'x', key: 'aside-w', cssVar: '--v2-aside-w', target: root, def: 316, min: 240, max: 720, grow: -1, label: '우패널 너비' }),
    asideEl = el('aside', { class: 'v2-aside', 'aria-label': '이 선택의 맥락' }));
  //  #4480 데스크톱 창 맨 윗줄 높이를 알린다 — body 에 붙는 창 전체 층이 그만큼 안쪽 위를 비운다(titlebar.ts announceDeskTitlebar).
  //   팝아웃(SOLO)이나 줄을 못 가져간 창은 그 자리에 preload 띠가 남지만 높이는 같다. 가져가면 mountTitlebar 가 한 번 더 부른다(같은 값).
  announceDeskTitlebar();
  // 모바일 크롬(#1777) — 바는 그리드 맨 앞, 배경막은 맨 뒤. 데스크톱에선 둘 다 display:none 이라 그리드 열 순서에 안 낀다.
  if (!SOLO) {
    mobile = mountMobileChrome(root, sideEl!, asideEl!);
    //  문턱(≤900)을 넘나들면 활성 탭의 서랍 단추를 다시 맞춘다 — 종전엔 활성화·마운트 때만 계산돼 창을 줄이면 단추가 없었다.
    mobile.onChange(() => { const t = tabsApi?.current(); if (t) applyTabChrome(t); });
    mobile.onSheetClosed(() => drawSide());   // #4632 탭 바로 연 구역 목록을 닫으면 사이드바를 지금 화면(앱)의 것으로 되돌린다
    root.prepend(mobile.bar);
    root.append(mobile.scrim);
    //  폰 아래 탭 바(#4088) — 맨 뒤(flex 열의 발치). 넓은 폭에선 CSS 가 숨긴다(50-mobile.css).
    root.append(mobile.tabs);
    // 데스크톱 앱(frameless 창)이면 **창 맨 윗줄**을 셸이 가져간다. #1883 뒤에는 탭이 아니라
    // 창 버튼·드래그 영역만 남는다. 브라우저에서 연 웹 UI 에선 null 이다.
    titlebar = mountTitlebar(root);
    //  창 맨 윗줄은 **폭이 넓든 좁든 같은 것**이어야 한다(#1954 3차 상민님).
    //   좁아지면 창 줄이 사라지고 모바일 바(☰·제목·타임라인)가 대신 서던 구조였는데, 그러면 이번에 올린
    //   뒤로·앞으로·검색이 통째로 사라지고 대신 세션명이 떴다 — 같은 자리가 두 얼굴을 갖는다.
    //   ☰ 를 창 줄 맨 왼쪽으로 데려와 한 줄로 합친다(모바일 바는 그 단추를 잃고 서랍 기계만 남는다).
    //  #2016 8차(원준: "사이드바 버튼은 더 좌측에 · 뒤로/앞으로는 검색에 붙여 · 맨 윗줄은 더 두껍게 — 슬랙 참고") —
    //   브라우저에도 **창 전체를 가로지르는 맨 윗줄**을 세운다(데스크톱과 같은 골격). 토글은 줄 맨 왼쪽 끝,
    //   [‹][›][검색] 은 줄 가운데 한 묶음(side.ts navRow), 사이드바는 그 아래에서 머리글부터 시작한다.
    //   종전엔 이 줄이 사이드바 안에 갇혀 토글이 레일 오른쪽에 서고 검색칸이 열 폭에 매였다.
    //  #2142(상민님 2026-08-27) — 그 줄은 브라우저에서 **왼쪽 두 열(레일 + 사이드바)까지만** 선다.
    //   창을 가로지르는 건 데스크톱 앱에서 그것이 OS 타이틀바이기 때문이다(창 버튼이 얹히고 빈 자리로 창을 끈다).
    //   브라우저엔 얹힐 창 버튼도 끌 창도 없어서, 가로지르면 본문·우패널이 이유 없이 42px 을 잃는다.
    //   자리 나누기는 CSS 가 한다(`.topbar-web` → 43-v2-topbar-search.css 의 열 못 박기).
    if (!titlebar) {
      webTopbar = el('div', { class: 'v2-topbar v2-topbar--web' }, el('div', { class: 'v2-tb-grip' })) as HTMLElement;
      root.prepend(webTopbar);
      root.classList.add('has-topbar', 'topbar-web');
      //  #4088 — 좁은 폭의 [타임라인] 단추도 이 줄 오른쪽 끝으로. 종전엔 그 단추 하나를 위해 46px 짜리 바(.v2-mbar)가
      //   한 줄 더 섰다(폰에서 크롬 한 줄은 대화 세 줄이다). 넓은 폭에선 CSS 가 숨긴다(데스크톱은 .v2-tl-btn 이 맡는다).
      webTopbar.append(mobile.asideBtn);
      //  #5615 폰 맨 윗줄 — 왼쪽 끝 워크스페이스 타일, 오른쪽 종. 자리는 CSS order 가 정한다(50-mobile.css). 폰 밖에선 둘 다 숨는다.
      //  #5820 [모든 앱] — 아래 탭 바를 걷었다. 홈 · 세션 목록 · 프로젝트 · 위키 · 나 는 이 단추가 여는 앱 찾기 맨 위 「바로가기」 줄에 있다.
      webTopbar.append(mobile.wsBtn, mobile.appsBtn, mobile.profileBtn);
    }
    if (titlebar) titlebar.host.prepend(mobile.menuBtn); else webTopbar?.prepend(mobile.menuBtn);
    //  #5581 — 미리보기 안이면 «미리보기» 표시와 [워크스페이스로 돌아가기]. 브라우저는 창 맨 위 띠, 데스크톱 앱은 타이틀바 줄 안의 알약(preview-strip.ts).
    mountPreviewStrip({ root, titlebarHost: titlebar ? titlebar.host : null, embedded: EMBEDDED, solo: SOLO });
    //  넓은 폭에서 그 ☰ 는 이제 **레일을 여닫는다**(#2016 원준 2026-08-25: "지금 사이드바는 닫을 수는 없는
    //   상태로 길이 조절 정도로 고정"). 종전엔 사이드바를 통째로 접었는데(`side-off`), 그러면 목록이 사라져
    //   되찾는 길을 또 만들어야 했다 — 접히는 것은 레일 하나뿐이고 사이드바는 폭 손잡이로만 조절한다.
    //   좁은 폭에선 mobile.ts 가 서랍을 여닫는다(그쪽 핸들러는 isMobile() 가드가 있어 여기서 겹치지 않는다).
    //  #4533 — 사이드바를 손잡이로 닫아 둔 채 레일까지 걷혀 있으면 ☰ 는 **둘을 함께** 연다(toggleDock).
    //  ★ #5319(원준 2026-11-04 «사이드바 다 접거나 펴는거 언제든 쉽게 가능하게») — 넓은 폭의 ☰ 는 이제 **왼쪽 사이드바**를 접고 편다(⌘B).
    //   레일 여닫기는 ⌘⇧S 와 구역 드롭다운의 「레일 펼치기」가 맡는다. 우측 사이드바는 문패 맨 오른쪽 단추(⌘⌥B), 둘 다는 ⌘\.
    mobile.menuBtn.addEventListener('click', () => {
      if (window.matchMedia(MOBILE_MQ).matches) return;   // 좁은 폭 = 서랍(mobile.ts 담당)
      if (menuIsSearch()) { omniOpen(); return; }   // #5807 사이드바 없는 앱 화면 — 이 자리의 단추는 검색이다
      toggleSideBar();
    });
    //  ⌘⇧S — 슬랙의 '워크스페이스 스위처 표시'와 같은 자리(레일 펼치기). ⌘B · ⌘⌥B · ⌘\ — 사이드바 접기 · 펴기(#5319).
    //   입력 중(글 칸 · 편집기 — 편집기의 ⌘B 는 굵게다)에는 가로채지 않는다. 좁은 폭(서랍)에선 사이드바 단축키를 쓰지 않는다.
    document.addEventListener('keydown', (e) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      const k = (e.key || '').toLowerCase();
      const code = e.code || '';
      if (e.shiftKey && !e.altKey && k === 's') { e.preventDefault(); toggleDock(); return; }
      if (e.shiftKey || window.matchMedia(MOBILE_MQ).matches) return;
      //  ⌥ 를 누르면 맥은 key 를 다른 글자(∫)로 바꾼다 — 글쇠 자리(code)로 본다.
      if (code === 'KeyB' || k === 'b') { e.preventDefault(); if (e.altKey) toggleRightSide(); else toggleSideBar(true); return; }
      if (!e.altKey && (code === 'Backslash' || k === '\\')) { e.preventDefault(); toggleBothSides(); }
    });
    //  즐겨찾기는 [프로젝트] 착지를 정하는 재료다(#2061) — 구역에 들어간 뒤 당기면 첫 진입이 답을 못 기다린다. 미리 당겨 둔다.
    loadFavLists();
    //  ★ #2230 — 전환으로 온 부팅이면 **구역도 홈에서 선다.** 구역은 워크스페이스가 아니라 이 기기의
    //   기억이라(SEC_STORE), 옮겨 가도 [위키]·[프로젝트]에 그대로 머물러 본문(홈)과 레일이 서로 다른
    //   곳을 가리켰다. 훅이 붙기 전에 조용히 되돌린다 — setRailSection 은 주소까지 옮긴다(rail.ts 머리말).
    if (wsSwitched) resetRailSection('home');
    mountRail(railEl!, {
      counts: railCounts,
      activeKey: () => activeKey(),
      sideOwner: () => sideOwnerOfShell(tabsApi?.current()?.route || location.hash),   // #4632 앱 화면에선 구역 칸을 켜지 않는다
      sideKey: () => sideKeyOf(tabsApi?.current()?.route || location.hash),
      //  #5011 설치한 앱 화면(#/i/…)이면 그 앱 — 레일의 그 앱 칸(팀 채널 …)이 켜진다. 세션 화면도 appId 를 들고 있어 주소로 가른다.
      installedAppId: () => { const t = tabsApi?.current(); return t && /^#\/i\//.test(t.route) ? t.appId : null; },
      onSection: (sec, o) => {
        drawSide();
        if (o.navigate) location.hash = sectionRoute(sec);
      },
      onLayout: () => { drawSide(); syncRailBtn(); },
      onSearch: () => omniOpen(),   // #5319 사이드바를 접었을 때 레일 맨 위 [검색] 칸
    });
    syncRailBtn();
    void refreshImportBadge();   // #6065 레일 가져오기 칸의 숫자 배지(손볼 앱 수)
  }

  // 실험장(#1719 원준): 크롬식 탭 줄은 걷는다 — 사이드바(프로젝트·열린 세션)가 이미 그 역할을 한다.
  //  탭 '기계'는 남긴다(화면마다 상태 보존·복귀가 이 구조에 실려 있다) — 줄만 안 그린다.
  // #1883: 열린 화면의 표현은 좌측 '앱' 목록 하나가 맡는다. 탭 DOM/상태 기계는 터미널·스크롤 보존을 위해
  // 그대로 두되, 전역 상단 줄은 그리지 않는다(같은 열린 화면을 위·왼쪽에서 두 번 보여 주지 않는다).
  const TABS_OFF = true;
  tabsApi = createTabs(centerEl!, asideEl!, {
    titleFor,
    onActivate: (tab, fresh) => {
      // 활성 탭의 라우트가 곧 주소다 — 다르면 맞춘다(이 hashchange 는 라우터가 무시).
      if (location.hash !== tab.route && '#' + location.hash !== tab.route) { suppressHash++; location.hash = tab.route; }
      applyTabChrome(tab);
      //  #4480 크게 보기(#/full) 탭은 지나가는 자리다 — 다른 탭을 켜면 덮개(body 의 층)를 걷고 그 탭은 닫는다. 앞으로 가기로 그 주소에 오면 새로 선다.
      //   · 알림이 이미 열린 세션 탭을 켤 때 덮개가 남아 화면이 안 바뀌던 것(renderRoute 의 걷기는 처음 그리는 탭에서만 돈다).
      //   · 남겨 두면 «가장 최근에 보던 창» 으로 다시 뽑혀 닫은 앱 화면이 되살아났다(격리 리뷰 재현 — tabTargetAlive 도 착지 후보에서 뺀다).
      //   닫기는 다음 틱에 — 활성화(tabs.ts activate) 도중에 탭 배열을 바꾸지 않는다.
      const left = prevActiveTab; prevActiveTab = tab;
      if (!isFullRoute(tab.route)) dismissAppUi();
      if (left && left !== tab && isFullRoute(left.route)) {
        window.setTimeout(() => { if (tabsApi && tabsApi.tabs.includes(left) && tabsApi.current() !== left && isFullRoute(left.route)) tabsApi.close(left); }, 0);
      }
      if (fresh) void renderRoute(tab);
      else { markActive(routeKey(tab.route)); tab.chat?.reshown?.(); }   // #4996 — 다시 켠 세션 탭은 아래 도장 전에 «남이 터미널을 쥐었나» 를 다시 잰다
      drawSide();
      markViewedSessionSeen();   // #3870 — 창을 갈아 끼우면 보던 세션의 얼굴 줄에서 곧바로 빠지고, 새 세션엔 곧바로 선다
    },
    onClose: (tab) => {
      if (tab.chat) { tab.chat.destroy(); tab.chat = null; }
      dropTabGuest(tab);   // 그 탭이 연 미리보기는 탭과 함께 걷는다(고정 문서는 어느 탭의 것도 아니라 남는다)
      if (tab.appView) { tab.appView.destroy(); tab.appView = null; }
      leaveAppScreen(tab.center);   // 가져오기의 처음 설정이면 셸 잠금도 여기서 풀린다(앱이 desk.lock 으로 푼다)
      tab.seq++;   // 받는 중이던 앱 화면이 닫힌 칸에 서지 않게
      // 탭 닫기 = AppWindow 연결 해제. AppInstance·세션·worker 생애주기는 별도라 여기서 종료 API를 부르지 않는다.
      dropProjView(tab); shellProject.delete(tab); drawSide();
    },
    //  #3890 — 보던 창을 닫은 뒤 갈 곳은 «가장 최근에 보던 창» 인데, 서버가 모르는 대상을 가리키는 낡은 창은 뺀다.
    //   그런 창은 좌측 목록에도 안 선다(sideInstances ③ 의 같은 판정) — 안 보이는 화면이 닫기 뒤에 불쑥 뜨면 안 된다.
    canLand: (tab) => tabTargetAlive(tab.route),
    // 탭 두 번 눌러 이름 바꾸기(원준 2026-08-20) — 세션 탭만. 판정은 세션 화면의 규칙과 같다:
    //  이름은 중단된 세션의 기록에서도 바꿀 수 있다(session-chat canRename).
    canRename: (tab) => {
      const k = routeKey(tab.route);
      if (!k.startsWith('s:')) return false;
      const s2 = findSess(k.slice(2));
      return !!s2 && canMoveSess(s2) && (s2.live || !!s2.raw?.restorable);
    },
    onRename: async (tab, name) => {
      const id = routeKey(tab.route).slice(2);
      try { await renameSession(id, name, tab); toast('세션 이름을 바꿨습니다.'); }
      catch (e: any) { toast('이름을 바꾸지 못했습니다. ' + (e && e.message ? e.message : e), true); }
    },
    //  #5301 브라우저 탭 제목 — 세션 창을 여럿 띄워 두면 탭이 전부 «Lively Context»(index.html 의 고정 제목)라 구분이 안 됐다.
    //   탭 기계가 이름을 다시 매길 때마다(목록 도착 · 이름 고치기 · 탭 전환 · 주소 이동 · 8초 틱) 지금 보는 화면의 이름을 제목 앞에 둔다.
    //   세션이면 사이드바에 보이는 그 이름이다. 팝아웃 창(?solo=1)도 같은 셸이라 같이 맞는다(규칙은 lib/doc-title.ts 머리말).
    onRetitled: (tab) => syncDocTitle(document, tab),
  });
  //  저장돼 있던 탭 이름을 **첫 그림 전에** 기억으로 옮긴다(sessNames) — 켠 직후엔 세션 목록이 아직 안 왔으므로,
  //  이 한 줄이 없으면 탭 줄도 좌측 목록도 첫 판을 전부 `세션 1d14b3` 으로 그린다(그리고 그 값이 저장된다).
  seedSessNamesFromTabs();
  listenSessTitles();   // #5301 — 숨은 창의 브라우저 탭 제목을 다른 창이 알게 된 새 이름으로 맞춘다(아래 함수 머리말)
  if (!TABS_OFF) {
    // 탭 줄의 제자리 — 데스크톱 앱이면 창 맨 윗줄(타이틀바), 아니면 가운데 열 맨 위.
    //  (탭 패널들은 tabs.ts 가 이미 가운데·우패널에 붙였다 — 옮기는 건 '줄' 하나뿐이다.)
    const homeStrip = (): void => {
      if (titlebar) titlebar.host.prepend(tabsApi!.strip); else centerEl!.prepend(tabsApi!.strip);
    };
    homeStrip();
    // 모바일이면 탭 줄이 상단 바 가운데로 옮겨 간다(#1777) — 데스크톱으로 돌아오면 제자리로.
    mobile?.adoptStrip(tabsApi.strip, homeStrip);
  }

  setAsideGuestOpener(openAsideGuest);   // 잎(미리보기)이 곁칸을 쓸 수 있게 창구를 연다(v2/aside-slot.ts)
  //  앱 프레임(iframe) 안의 잎은 다른 창이라 위 창구가 안 닿는다 — postMessage 로 받는다.
  //  ⚠ 보낸 창이 **우리 탭의 프레임인지** 확인하고 그 탭에 연다(오리진만 보면 남의 프레임도 남의 탭을 조종할 수 있다).
  window.addEventListener('message', (ev: MessageEvent) => {
    if (ev.origin !== location.origin || !ev.source || !tabsApi) return;
    const m: any = ev.data;
    //  프로젝트 탭(앱 프레임) 안에서 이름을 고쳤다 — 셸은 그 사실을 알 길이 없어 **8초 폴링까지** 옛 이름을
    //   들고 있었다(원준 2026-09-03: "8초 걸리는거 이상해"). 프레임이 한 줄 알려 주면 그 순간 맞춘다(#2579).
    //   ⚠ 아래 탭 확인(우리 탭의 프레임인가)을 거치지 않는다 — 이건 **이 창 안의 표시만** 고치는 알림이라
    //    어느 탭이 보냈든 결과가 같다(같은 오리진 검사는 이미 위에서 했다). 서버는 프레임이 이미 고쳤다.
    if (m && m.type === 'lively:project-renamed' && Number(m.id) > 0 && typeof m.name === 'string') {
      applyProjectName(Number(m.id), m.name);
      return;
    }
    //  #3870 — 액자 안 보드의 ☆ · ⌄ 메뉴로 리스트 즐겨찾기를 바꿨다. 사이드바의 즐겨찾기 줄을 그 순간 맞춘다(종전엔 새로고침해야 섰다).
    //   프로젝트 이름과 같이 이 창의 표시만 고치는 알림이다 — 서버는 액자가 이미 고쳤다.
    const fav = readListFavMsg(m);
    if (fav) { applyFavList(fav.id, fav.on, ev.source); return; }
    // #3784 — 액자(클래식 화면) 안 우클릭 메뉴의 「새 탭에서 열기」. 프레임은 셸 탭을 못 만드니 한 줄 올려 보낸다.
    //  같은 오리진 + 문자열 해시만. 어느 탭이 보냈든 결과는 같다(새 탭 하나).
    if (m && m.type === 'lively:open-route' && typeof m.href === 'string' && m.href.startsWith('#/')) {
      //  #4906 — 액자에서 만든 세션이면 그 첫 지시가 함께 온다(액자 문서의 기억은 이 문서가 못 읽는다 — lib/open-route.ts 머리말).
      //   탭을 열기 **전에** 이 문서의 기억으로 옮긴다 — 그 세션 화면이 마운트될 때 꺼내 쓴다(views.ts takeFirstPrompt).
      const first = openRouteFirstPrompt(m);
      if (first) rememberFirstPrompt(first.sid, first.text);
      //  세션은 홈에서 연다 — 세션 목록의 [세션 열기](paintSessAll onOpen)와 같이 구역을 홈으로 옮긴다.
      //   안 옮기면 프로젝트 탭(구역 «프로젝트»)에서 연 세션 옆에 프로젝트 사이드바가 남는다(#3870).
      if (routeKey(m.href).startsWith('s:')) setRailSection('home', { navigate: false });
      //  #6702 — 설정 주소는 창이다. 액자 안에서 누른 설정 링크도 셸의 [전체 설정]으로 연다(탭을 만들지 않는다).
      if (SETTINGS_ROUTE.test(m.href)) { openSettings(settingsKeyOf(m.href)); return; }
      if (m.rememberSource === true && ev.source === window) { tabsApi.openFromCurrent(m.href); return; }
      const hit = tabsApi.find(m.href);
      if (hit) tabsApi.activate(hit); else tabsApi.add(m.href);
      return;
    }
    // #3830 — 액자(맥락 관리 표지) 안 장소 카드의 「지식」「AI 세션」은 **레일 구역**이다. 구역은 주소가 아니라 사람이
    //  고르는 것(#2061)이라 setRailSection 으로 고른 뒤 그 구역이 두고 간 자리로 간다 — 레일을 직접 누른 것과 같다.
    if (m && m.type === 'lively:open-section' && (m.section === 'wiki' || m.section === 'sess')) {
      setRailSection(m.section as RailSection, { navigate: true });
      return;
    }
    //  #6933 — 액자 안의 수집 · 증류가 잰 표시(멈춘 수집 · 확인할 것의 수)를 제품 메뉴의 보기에 붙인다.
    const marks = readProductMarks(m);
    if (marks) { setProductMarks(marks); const at = tabsApi.current(); if (at) applyTabChrome(at); return; }
    if (!m || (m.type !== ASIDE_MSG.ping && m.type !== ASIDE_MSG.open)) return;
    const tab = tabsApi.tabs.find((t) => {
      const f = t.center.querySelector('iframe') as HTMLIFrameElement | null;
      return !!f && f.contentWindow === ev.source;
    });
    if (!tab) return;
    if (m.type === ASIDE_MSG.ping) { try { (ev.source as Window).postMessage({ type: ASIDE_MSG.pong }, location.origin); } catch { /* 프레임이 닫혔다 */ } return; }
    if (m.guest && typeof m.guest.url === 'string') openAsideGuest(m.guest as AsideGuest, tab);
  });
  drawSide(); // 데이터 전 골격(로고·리브·앱)부터 — 빈 화면을 오래 두지 않는다
  //  ★ #2460 — 사람이 고른 것(고정·치움·묶는 축·접힘·레일 순서·최근 앱)의 정본은 서버다.
  //   캐시로 먼저 그리고(위 drawSide), 정본이 오면 그 값으로 갈아끼운다. 막지 않는다 — 서버가 느리거나
  //   실패해도 화면은 이 브라우저가 기억하던 대로 이미 서 있다(대시보드 #1129 와 같은 방식).
  const reloadShellPrefs = (): void => {
    readDismissed();
    reloadSidePrefs();
    reloadRailPrefs();
    drawSide();
    tabsApi?.paint();
    refreshDocks();   // #4443 — 같은 창의 캐시 쓰기는 storage 사건이 없어 독이 스스로는 모른다(pane-dock refreshDocks 머리말)
  };
  //  #3887 — 저장 응답으로 캐시가 서버 값이 됐을 때(서버가 상한·형식으로 버렸거나 다른 기기가 바꾼 저장소)도 같은 일을 한다.
  onShellPrefsAdopted(reloadShellPrefs);
  const prefsSynced = shellPrefsSync().then((changed) => { if (changed) reloadShellPrefs(); });
  //  #6256 곁칸 상태도 같은 순간에 받아 둔다 — 곁칸은 이 기기 사본으로 먼저 그리고, 서버 값이 오면 그 자리에서 갈아 끼운다(pane-sync onPaneSync).
  startPaneSync();
  void livSessionId();   // #4970 — 리브 세션 id 를 미리 물어 둔다(세션 화면이 그릴 때 기다리지 않게 — livSessionIdWithin)

  // 시작 탭 — 주소에 화면이 있으면(딥링크) 그 화면: 있던 탭이면 그 탭, 아니면 저장된 활성 탭이 그리로 간다.
  //  ⚠ #4989 — 이 판정은 **목록을 받기 전에** 한다. 재료가 주소 · 서버의 처음 설정 판정(state.me) · 되살린 탭뿐이라 데이터와 무관하다 —
  //   그래서 «어디에 설지» 를 먼저 알고, 세션에 설 거면 목록 전량을 기다리지 않는다(아래 primeBootSession).
  let boot = location.hash && location.hash !== '#/' && location.hash !== '#' ? location.hash : null;
  // ★ #2171 — 주소에 남은 `#/welcome` 은 **딥링크로 인정하지 않는다.**
  //  처음 설정이 한 번 뜨면 주소창이 #/welcome 으로 바뀌는데(applyTabChrome), 그 뒤 새로고침하면 그게
  //  딥링크로 읽혀 **서버 판정도 로컬 표식도 안 보고** 그대로 다시 떴다. 게이트를 아무리 정확히 해도
  //  그 뒤로는 자기가 자기를 되살리는 고리가 된다(원준님 신고 2026-08-27 "시도때도없이 떠서 돌아버리겠어").
  //  ⚠ 사람이 **스스로** 처음 설정을 다시 열 길은 남긴다 — 홈의 «이어서 하기» 가 붙이는 `?resume=1` 은 통과.
  if (boot && routeKey(boot) === 'raw:welcome' && !boot.includes('resume=1')) boot = null;
  // #4051 — «내 AI 계정» 창 주소로 켰으면 탭은 평소대로 되살리고 창만 연다(ME_AI_ROUTE 머리말).
  const openAiAcct = !!boot && ME_AI_ROUTE.test(boot);
  const bootHash = boot || '';
  if (openAiAcct) boot = null;
  // #5598 — «누가 무엇을 보나요» 다시 보기 주소(CLI 설치 끝 상자의 링크)로 켰으면 탭은 평소대로 되살리고 창만 연다.
  const openShare = !!boot && SHARE_GUIDE_ROUTE.test(boot);
  if (openShare) boot = null;
  // #5598 — 영상 창 주소(#/film/intro …)로 켰으면 마찬가지로 탭은 평소대로 되살리고 영상 창만 연다.
  const openFilm = boot ? filmOfRoute(boot) : null;
  if (openFilm) boot = null;
  // #6702 — 설정 주소(#/system · #/system/<키>)로 켰으면 탭은 평소대로 되살리고 [전체 설정] 창만 연다.
  const openSet = !!boot && SETTINGS_ROUTE.test(boot);
  if (openSet) boot = null;
  // 처음 설정을 아직 안 끝낸 **처음 오는 사람**만 홈 대신 #/welcome 으로(#1813). 딥링크가 있으면 그쪽이 우선.
  //  ⚠ 판정은 **서버**(me.first_run — src/org/delivery/first-run.ts)다. 종전엔 localStorage 하나로 정해서
  //   몇 달째 쓰던 사람도 새 브라우저·다른 기기·시크릿창이면 홈 대신 처음 설정이 떴다(원준님 신고 2026-08-26,
  //   #2039). localStorage 는 **끄는 쪽으로만** 쓴다 — 방금 이 브라우저에서 끝냈으면 표식이 서버에 닿기 전에도
  //   다시 안 뜨게. 값을 못 받았으면(옛 서버·조회 실패) 홈이다.
  //  ★ #2171 — 보내는 순간 **서버에 '보냈다'를 찍는다**(welcome_seen). 자동 진입은 평생 한 번이다.
  //   종전엔 맨 끝 [준비 끝, 정리해 주세요] 를 눌러야만 표식이 남아서, 중간에 나간 사람·웹만 쓰는 사람은
  //   앱을 열 때마다 다시 끌려갔다. 못 끝낸 사람은 홈의 «이어서 하기»(me.welcome_pending)로 안내한다.
  //  ★ #2171 — **워크스페이스를 전환해 온 부팅에서는 자동 진입하지 않는다.** 전환은 `location.reload()` 를
  //   거치므로 이 판정을 처음부터 다시 타는데, 옮겨 간 워크스페이스엔 그 사람의 흔적이 0이라(거기서 MCP 를
  //   부른 적도 세션을 연 적도 없다) «처음 오는 사람»이 참이 되어 **전환할 때마다 처음 설정이 떴다**
  //   (원준님 신고 2026-08-27 — 데스크톱 앱에서 워크스페이스 전환 중). 전환은 처음 오는 것이 아니라
  //   있던 곳으로 가는 것이다 — 그 자리는 홈이어야 한다. 필요한 사람에겐 홈의 «이어서 하기»가 남는다.
  //  (전환 표식 wsSwitched 는 부팅 맨 앞에서 한 번 읽어 둔다 — 이 함수 머리 참조.)
  //  ★ #5965 — 앱 문. 가입과 워크스페이스 만들기는 웹에서, 그 뒤는 데스크톱 앱에서 잇는다(v2/app-gate.ts).
  //   · 브라우저 + 아직 앱을 거치지 않은 사람 → 처음 설정으로 보내지 않고 **홈에 세운 뒤** 그 위에 모달을 띄워 잠근다.
  //   · 앱 → 모달이 없다(2026-12-08 원준). 처음 오는 사람은 아래 종전 판정대로 곧장 처음 설정(#/welcome)으로 가고, 그 화면이
  //     앱 문 대상에게는 연결 화면(처음 설정 모드)을 세운다 — 환영 모달 · 이름 · 파일 장면은 없다.
  //   문 상태는 계정 서버가 준다 — 한도(3.5초) 안에 못 읽으면 종전대로 간다(잠그지 않는다). 계정 체계가 없는 워크스페이스는 묻지 않는다.
  const gateBoot = await planAppGate();
  const gateMode = gateBoot.plan.mode;
  if (gateMode !== 'none') { if (boot && routeKey(boot) === 'raw:welcome') boot = null; }
  else if (!boot && !wsSwitched && state.me && state.me.first_run === true && !onboardingDone()) {
    boot = '#/welcome';
    markWelcomeSeen();
  }
  //  #5058 — 처음 설정이 리브 대화에서 이어지는 중이면 그 대화가 시작 자리다(주소에 다른 화면이 있어도 — 외부 앱 연결 화면만 예외).
  { const lockSid = obLockSid(); if (lockSid && !(boot && obLockAllows(boot, lockSid))) boot = '#/s/' + encodeURIComponent(lockSid); }
  //  #5965 — 주소에 갈 화면이 있었나(딥링크 · 이어 가던 대화). 모달이 풀릴 때 쓴다 — 부팅이 끝난 뒤에는 알 길이 없어 여기서 적어 둔다.
  const gateHadBoot = !!boot;
  //  #5965 — 앱 문 모달. 셸 위로 띄운다(뒤 화면은 잠근다). 모달이 떠 있는 동안에는 아래의 자동 안내를 건너뛴다.
  //   ★ #6173 — 판정이 나오는 대로 곧바로 띄운다(목록 · 첫 화면을 기다리지 않는다). 종전엔 셸이 다 선 뒤에 띄워 그동안 워크스페이스가 보였다.
  //   모달은 셸보다 먼저 서므로, 셸이 다 서기 전에 풀릴 수 있다 — 갈 곳(주소 바꾸기 · 안내 카드)은 셸이 선 뒤(shellUp)에 정한다.
  let shellUp = (): void => {};
  const shellReady = new Promise<void>((r) => { shellUp = r; });
  if (gateMode !== 'none') {
    startAppGate({
      gate: gateBoot.gate, plan: gateBoot.plan,
      shell: { lock: (on) => { root?.toggleAttribute('inert', on); root?.classList.toggle('apg-locked', on); } },
      //  풀렸다. 갈 곳은 unlockDest(lib/app-gate-rules.ts)가 정한다 — «브라우저에서 사용» 을 고른 처음 오는 사람만 문이 없었다면 갔을 자리
      //   (처음 설정 = 연결 화면)로 보낸다. 주소에 갈 화면이 있었거나 워크스페이스를 막 바꿔 온 사람, 앱을 거친 뒤 푼 사람은 그 자리에 둔다.
      //  셸이 끝내 서지 못해도(부팅 도중 오류) 풀린 사람을 갈 곳 없이 두지 않는다 — 8초 뒤엔 그대로 정한다(리뷰 #6173).
      onUnlock: (why) => { void Promise.race([shellReady, new Promise<void>((r) => setTimeout(r, 8000))]).then(() => {
        const dest = unlockDest({ why, firstRun: state.me?.first_run === true, onboardingDone: onboardingDone(), hadBoot: gateHadBoot, wsSwitched });
        if (dest === 'welcome') { markWelcomeSeen(); location.hash = '#/welcome'; }
        else void maybeShowShareGuide();
      }); },
    });
  }

  //  ★ #4989 — 세션에 서는 부팅은 목록 전량을 기다리지 않는다. 1Mbps 폰 실측(상민님 2026-10-25): 세션 주소로 켜도 세션 화면은 61초 뒤였다 —
  //   여기서 목록(프로젝트 5.5MB 가 57초)을 다 받은 뒤에야 탭을 켰다. 세션 화면에 필요한 건 그 세션 행 하나다.
  //   착지는 아래 활성화와 같은 규칙이다 — 주소가 있으면 그 주소, 없으면 전환 부팅은 홈 · 그 밖은 되살린 활성 탭.
  const landing = routeKey(boot || (wsSwitched ? '#/' : (tabsApi.initial()?.route || '#/')));
  const loaded = loadData();
  const early = landing.startsWith('s:') && await primeBootSession(landing.slice(2));
  //  목록 전량이 있어야 하는 뒷정리. 종전 자리(탭을 켜기 전)를 지키고, 세션을 먼저 켠 판만 목록이 도착한 뒤로 미룬다(아래 bootList).
  const afterList = async (): Promise<void> => {
    void prefsSynced.then(() => migrateSessionDismissals());   // #3857 — 옛 치움 맵(세션 행)을 서버 정본으로 한 번 옮긴다
    await repairUnknownSessNames();   // 이미 이름을 잃은 탭이 있을 때만 — 서버 기록에서 되찾아 온다(위 주석)
    await repairPinnedSuccessors();   // 이미 끊긴 핀이 있을 때만 — 서버가 아는 이어진 세션으로 따라간다(#2402)
  };
  if (early) {
    //  목록이 도착하면 그 값으로 사이드바 · 탭 · 열린 세션 화면을 맞춘다(다시 받지 않는다). 그때까지 syncShell 은 이 판을 기다린다 —
    //   8초 틱 · 스트림이 같은 목록을 한 벌 더 띄우면 저속망에서 회선만 나눠 먹는다.
    bootList = loaded.then(() => { applyShell(); return afterList(); })
      .then(() => { drawSide(); tabsApi?.paint(); })
      .catch((e) => { console.warn('[boot] 목록 반영 실패 — 다음 틱이 다시 받는다', e); })
      .finally(() => { bootList = null; });
  } else {
    await loaded;
    await afterList();
  }
  if (boot && tabsApi.find(boot)) { const hit = tabsApi.find(boot)!; hit.route = boot; tabsApi.activate(hit); }
  else if (!boot && wsSwitched) {
    // ★ #2230 — **전환으로 온 부팅은 되살린 탭이 아니라 빈 홈에서 선다**(원준님 신고 2026-08-27:
    //  "워크스페이스를 전환하면 홈에 들어가서 맨 위 세션을 띄운다 — 레일에서 홈을 눌렀을 때 모두에게
    //  나오는 그 첫 화면으로 해 줘"). #2171 이 «전환의 도착지는 언제나 홈»으로 주소를 `#/` 로 맞춰 두었지만,
    //  `#/` 는 위에서 딥링크로 치지 않으므로(boot=null) 아래 복원(tabsApi.initial)이 그 뜻을 덮고
    //  **그 워크스페이스에서 마지막에 보던 세션**을 다시 켰다 — 열린 탭은 워크스페이스별로 살아 있어서다(#1875 wsKey).
    //  ⚠ 열린 화면 자체는 그대로 둔다 — 닫는 것이 아니라 **활성만** 홈으로 옮긴다(사이드바의 '열린 창'은 그대로 있고,
    //   눌러서 두고 간 자리로 바로 돌아갈 수 있다). 전환은 잃는 일이 아니라 장소를 옮기는 일이다.
    const home = tabsApi.find('#/') || tabsApi.add('#/', { activate: false });
    home.route = '#/';
    tabsApi.activate(home);
  }
  else {
    //  #4480 — 지나가는 자리(#/app-open · #/full · #/welcome — tabs.ts routeSticky)로 들어온 부팅은 되살린 활성 탭을 데려가지 않고
    //   새 탭에 선다. 데려가면 그 탭(보던 세션 등)이 지나가는 주소로 바뀐 채 저장본에서 빠져 다음에 열 때 사라지고,
    //   경유 탭을 닫았을 때 돌아갈 자리도 없다.
    const saved = boot && !routeSticky(boot) ? null : tabsApi.initial();
    const t = saved || tabsApi.add(boot || '#/', { activate: false });
    if (boot) t.route = boot;
    tabsApi.activate(t);
  }
  drawSide();
  if (openAiAcct) {
    //  주소는 지금 탭의 자리로 — 창을 닫고 새로고침해도 다시 안 열린다. replaceState 는 hashchange 를 안 낸다.
    const back = tabsApi.active().route || '#/';
    history.replaceState(null, '', location.pathname + location.search + (back.startsWith('#') ? back : '#' + back));
    openMeModal({ tab: 'aiacct', aiTab: meAiTab(bootHash) });
  }
  if (openSet) {
    const back = tabsApi.active().route || '#/';
    history.replaceState(null, '', location.pathname + location.search + (back.startsWith('#') ? back : '#' + back));
    openSettings(settingsKeyOf(bootHash));
  }
  if (openShare) {
    const back = tabsApi.active().route || '#/';
    history.replaceState(null, '', location.pathname + location.search + (back.startsWith('#') ? back : '#' + back));
    openShareGuide({ again: true });
  } else if (openFilm) {
    const back = tabsApi.active().route || '#/';
    history.replaceState(null, '', location.pathname + location.search + (back.startsWith('#') ? back : '#' + back));
    openWelcomeFilm(openFilm);
  } else if (gateMode === 'none') {
    // #5598 — 아직 확인하지 않은 사람에게 한 번. 처음 설정 · 앱 전체 화면 같은 지나가는 자리에선 셸로 돌아올 때까지 미룬다(share-guide.ts).
    void maybeShowShareGuide();
  }
  //  #5965 «창은 하나» — 앱의 «이 컴퓨터 설정…»(트레이 · 메뉴)은 설정 창의 «이 컴퓨터» 를 연다. 다리가 없으면(브라우저 · 구 앱) 아무 일도 없다.
  onOpenComputerSettings(() => openMeModal({ tab: 'computer' }));
  window.addEventListener('hashchange', () => { histStamp(); void onHash(); });
  //  #3870 — 다른 화면으로 옮기면 그 자리에서 열람 도장·떠남을 맞춘다(8초 틱을 기다리면 그만큼 얼굴 줄이 늦다).
  //   라우터가 탭 주소를 먼저 바꾸도록 한 박자 뒤에 본다.
  window.addEventListener('hashchange', () => { setTimeout(markViewedSessionSeen, 0); });
  shellUp();   // #6173 — 셸이 섰다(탭 · 라우터) — 문이 그 전에 풀렸으면 이제 갈 곳을 정한다
  document.documentElement.dataset.shell = 'ready';   // #6916 — 첫 화면까지 그렸다
  //  창을 닫는다 — 떠남을 끝까지 보낸다(keepalive). 새로고침도 여기로 오지만, 다시 뜬 화면이 곧바로 도장을 찍는다.
  window.addEventListener('pagehide', () => { if (viewingSid) { leaveViewed(viewingSid, true); viewingSid = ''; } });
  //  #4996 — 세션 화면이 터미널 ↔ 대화로 보기를 바꿨다 → 곧바로 도장(그 값을 싣는다). 손길은 창 전체에서 센다(v2/presence.ts activeNow).
  window.addEventListener(SESSION_SUBMITTED, (e) => {
    const id = (e as CustomEvent).detail?.id;
    if (!id) return;
    participation.submit(id);
    participation.apply(data.sessions, appInstances, instTruthSeen ? dismissedSess : undefined);
    refreshSideSoon();
  });
  watchAsks(ALL_ASKS, (asks) => {
    participation.setRequests(asks.flatMap(a => a.status === 'open' && a.session_id ? [a.session_id] : []));
    participation.apply(data.sessions, appInstances);
    applyShell();
  });
  window.addEventListener(ASK_EVENT, (e) => { const d = (e as CustomEvent).detail || {}; onAskSaid(String(d.id || ''), d.state === 'open'); });
  window.addEventListener(SESSION_VIEW_EVENT, () => { setTimeout(() => markViewedSessionSeen(true), 0); });
  for (const t of ['keydown', 'pointerdown', 'wheel', 'touchstart']) window.addEventListener(t, noteActivity, { capture: true, passive: true });
  histStamp();     // 첫 화면도 히스토리의 한 칸이다 — 안 찍어 두면 되돌아왔을 때 '새로 감'으로 오인한다
  bindAltOpen();
  // #3784 — 우클릭 메뉴. 뿌리 하나가 듣고 표(data-ctx / data-ctx-surface)를 위로 찾는다. 셸 자체가 맨 바깥 표면.
  //  ⚠ 뿌리는 **body** 다(#v2-root 가 아니다). 런치패드·[나] 창·통합검색·워크스페이스 팝오버·지식 요약 모달·
  //   anchoredPopover 는 전부 `document.body` 에 붙는다 — #v2-root 에 걸면 **그 위에서 우클릭이 네이티브로
  //   떨어진다**(원준님 실측 2026-09-12, 스크린샷의 macOS 메뉴). 표면 표도 같은 이유로 body 에 단다.
  document.body.dataset.ctxSurface = 'shell';
  mountCtxMenus(document.body, { longPress: true, menuKey: true });
  mountTips();   // 레일 · 맨 윗줄 · 사이드바 머리줄 아이콘 단추의 이름표(v2/tip.ts, #5869 안 06)
  mountCtxShell({
    data: () => data,
    openRoute: (href, newTab) => {
      if (!tabsApi) { location.hash = href; return; }
      if (newTab) { const hit = tabsApi.find(href); if (hit) tabsApi.activate(hit); else tabsApi.add(href); return; }
      location.hash = href;
    },
    newTask: (seed) => { const t = tabsApi?.add('#/'); if (t && seed) { t.draft = seed; tabsApi?.save(); void renderRoute(t); } },
    refresh: () => v2Refresh(),
    pickProject: (anchor, sid) => { const t = tabsApi?.current(); if (t) openProjectPicker(anchor, sid, t); },
    forkSession: (anchor, sid) => forkSession(anchor, sid),
    closeInstance: (id) => { void closeSideRow(id); },
    activateInstance: (id, route) => openSideRow(id, route),
    currentRoute: () => tabsApi?.current()?.route || location.hash,
  });
  onAppScreenReady(() => { tabsApi?.paint(); drawSide(); });   // 앱을 받기 전에 그 앱의 일반 이름으로 세운 창 이름을 맞춘다
  // 통합검색(⌘K) — 셸이 쥔 목록(세션·프로젝트)은 즉시, 나머지 자원은 REST 팬아웃. 이동은 탭 규칙을 아는 셸이 한다.
  setOmniHooks({
    data: () => data,
    open: (href, newTab, title) => {
      if (title) { const k = routeKey(href); if (k.startsWith('raw:')) routeTitleHint.set(k, title); }
      //  프로젝트 줄은 사이드바 [→] 와 **같은 문**으로 연다(#3870 원준 2026-09-30). 프로젝트 화면 창은 하나를 돌려 쓰므로
      //   (routeKey 'app:projects2') 아래 일반 경로로 가면 다른 프로젝트를 띄워 둔 그 창이 켜지기만 하고 새 프로젝트로 안 바뀐다.
      //   ⌘ 클릭도 같다 — 새로 세울 창이 따로 없다.
      const pid = projectPageId(href);
      if (pid) { openProjectPage(pid); return; }
      if (!tabsApi) { location.hash = href; return; }
      //  세션은 홈 구역에서 연다(#4530) — 액자에서 여는 문(lively:open-route)·세션 목록과 같은 규칙. 안 옮기면 프로젝트·위키 구역에서
      //   연 세션이 사이드바 어디에도 안 보였다(점검).
      if (routeKey(href).startsWith('s:')) setRailSection('home', { navigate: false });
      const hit = tabsApi.find(href);
      if (newTab) { if (hit) tabsApi.activate(hit); else tabsApi.add(href); return; }
      if (hit && hit !== tabsApi.current()) { hit.route = href; tabsApi.activate(hit); return; }
      //  나머지는 주소만 바꾸고 탭 규칙은 라우터(onHash)가 정한다 — 빈 홈 탭이면 그 자리, 세션 탭에서 출발하면 새 탭,
      //   쓰다 만 지시가 있는 홈 탭은 덮지 않는다(⓪·①·②·#2037). 여기서 탭을 따로 세우면 그 규칙을 우회한다(#4530 격리 리뷰).
      location.hash = href;
    },
    //  명령 «…로 새 세션 시작»(#4530) — 사이드바 [새 작업]과 같은 문(그 글을 입력칸에 넣어 둔 새 창).
    newSession: (seed) => { const t = tabsApi?.add('#/'); if (t && seed) { t.draft = seed; tabsApi?.save(); void renderRoute(t); } },
    //  «설정» 줄(#4530) — 설정 앱은 숨었고 문은 [나] 창 한 곳이다(#2199).
    openMe: (tab) => { if (tab === 'all') openSettings(); else openMeModal({ tab: tab as MeModalOpts['tab'] }); },
  });
  bindOmniKey();
  //  화면으로 돌아오면 즉시 최신으로 — 다음 틱을 기다리면 그 몇 초가 '멈춘 화면'으로 보인다.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden || !tabsApi) return;
    markViewedSessionSeen();   // #1954 3차 — 숨은 동안엔 안 찍었다(보고 있는 게 아니므로). 돌아온 지금부터 다시.
    void syncShell();
  });
  // 사이드바 상태 — 라이브 세션은 자주 바뀐다. 8초 폴링(#1954: 20초는 '방금 끝난 것'이 한참 뒤에야 떠서
  //  화면이 묵은 것으로 읽혔다). 탭이 숨어 있으면 건너뛰고, **돌아온 순간 바로 한 판 당긴다**(위 visibilitychange)
  //  — 건너뛴 동안 쌓인 지연이 사람 눈에 그대로 보이던 자리가 거기다.
  //  ⚠ #2041 로 **폴링이 유일한 시계가 아니게 됐다**(아래 startLiveSync) — 그래도 이 틱은 그대로 둔다:
  //   스트림이 끊긴 동안 이어받아야 하고, 스트림이 안 미는 변화(세션 생성·이름·프로젝트·앱 인스턴스)는
  //   여전히 여기서만 보인다.
  //  #4989 — 앞 틱이 아직 도는 중이면 이번 틱은 건너뛴다. 저속망에선 한 판이 8초를 넘기는데(1Mbps 실측: 한 판 ~1MB · 8초 남짓),
  //   그 위에 다음 판을 또 띄우면 같은 목록이 겹쳐 받혀 회선이 갱신만으로 찬다. 스트림 · 화면 복귀가 부르는 판은 그대로 둔다.
  let tickBusy = false;
  setInterval(() => {
    if (document.hidden || !tabsApi || tickBusy) return;
    markViewedSessionSeen();   // #1954 3차 — 보고 있는 동안 열람 도장을 갱신(안 찍으면 초록점이 안 꺼진다)
    tickBusy = true;
    void syncShell().finally(() => { tickBusy = false; });
  }, 8000);
  // ★ 배너가 뜨는 그 순간 목록도 그 순간을 본다 (#2041 상민님: "알림 오는 순간 사이드바를 보면 아직
  //  바뀌기 전으로 보인다"). 게이트웨이는 전이가 일어난 자리에서 이미 그 사실을 밀고 있고(#1842),
  //  데스크톱 앱의 배너는 그걸 5ms 만에 받는다 — 사이드바만 8초 폴링으로 뒤늦게 따라잡고 있었다.
  //  그래서 **같은 스트림에 셸도 붙는다**: 시점을 새로 정의하지 않고 이미 있는 시점에 얹는다.
  //  ⚠ 여기서 배너를 만들지는 않는다 — 그건 앱 한 곳의 일이다(v2/live-sync.ts 머리말 §①).
  startLiveSync(() => { refreshSideSoon(); refreshUnread(); });   // #4180 — 세션 전이 직후엔 리브의 답 알림이 남을 수 있다 → 종도 같은 순간을 본다
  // #4993 AI 와 사람이 같이 쓰는 브라우저 — 데스크톱 앱의 본 창만 명령을 받는다(팝아웃·끼워 넣은 판·브라우저에서 연 웹 UI 는 아니다).
  if (!SOLO && !EMBEDDED && hasBrowserSurface()) startBrowserHost();
  // #6501 데스크톱 앱으로 들어왔는데 이 PC 가 이 워크스페이스에 연결돼 있지 않으면 한 번 묻는다(본 창만 — 팝아웃 · 끼워 넣은 판은 아니다).
  //  처음 설정 · 가져오기 화면에서도 묻는다 — 거기서 여는 연결 도우미가 어느 컴퓨터에서 돌지가 이 연결에 달려 있다(v2/pc-link-prompt.ts).
  //  그 물음이 끝나면, AI 도구가 없는 새 컴퓨터에는 격리 실행을 한 번 권한다(#6707 v2/me-guest.ts).
  if (!SOLO && !EMBEDDED) {
    const openComputer = (): void => openMeModal({ tab: 'computer' });
    void maybePromptPcLink({ name: () => workspaceInfo().name, openComputer }).then(() => maybePromptGuest({ waitFree: () => waitForFree(), openComputer }));
    followAccounts();
  }

  // 방금 클래식에서 올라왔다면(#1898) 같은 성격의 창을 [화면] 자리에 다시 연다 — 왕복이 대칭이어야
  //  사람이 '내가 방금 누른 그 자리로 돌아왔다'고 읽는다. 도장은 1회용(lib/state takeShellSwitch).
  //  ⚠ 끼워 넣은 판에서는 **읽지도 않는다**. sessionStorage 는 같은 탭의 프레임끼리 공유되므로, 곁칸에
  //   실린 우리 주소(web-url.ts 가 embed=1 을 붙인다)가 먼저 부팅하면 그 도장을 대신 소비해 창이
  //   **프레임 안에** 뜬다 — 바깥 사람은 아무것도 못 보고 도장만 사라진다.
  if (!EMBEDDED && takeShellSwitch()) openMeModal({ tab: 'look' });
  //  (#5167) 처음 설정에서 올린 파일이 지식이 되기까지 — 이 브라우저가 그 처음 설정을 끝냈으면(표지) 새로고침 뒤에도 구석 띠로 잇는다.
  if (!EMBEDDED) resumeSetupWatch();
  if (!SOLO && !EMBEDDED) void warmAppScreens();   // 앱의 뒷일도 여기서 시작한다 — 사람이 웹 칸에서 직접 로그인하면 앱이 «저장할까요?»(#5918)
  if (!EMBEDDED) startAutoFolders();   // #6065 자동으로 가져올 폴더 — 데스크톱 앱에서만(웹이면 아무것도 안 한다)
}

/**
 * 한 판 맞추기 — 서버를 다시 읽고 사이드바·탭·열려 있는 화면을 그 값으로 맞춘다.
 *  8초 폴링 · 실시간 스트림 · 화면 복귀 셋이 **같은 이 함수**를 부른다. 경로마다 다른 것을 맞추면
 *  곧 "어떤 때는 따라오고 어떤 때는 안 따라오는" 화면이 된다(#2041 이 고친 어긋남이 정확히 그 종류다).
 *  ⚠ 열람 도장(markViewedSessionSeen, #1954 3차)은 **여기 두지 않는다** — 그건 '사람이 보고 있다'는
 *   뜻이라 호출부(8초 틱·화면 복귀)의 사실이다. 스트림이 민 갱신에까지 찍으면 초록점이 저절로 꺼진다.
 */
async function syncShell(): Promise<void> {
  if (!tabsApi) return;
  //  세션을 먼저 켠 부팅의 목록이 아직 오는 중이면 그 판을 기다린다 — 도착하면 그 판이 맞춘다(#4989, bootV2 의 bootList).
  if (bootList) { await bootList; return; }
  await loadData();
  applyShell();
}
/** 세션을 먼저 켠 부팅(#4989)이 받는 중인 첫 목록 — 도착해 반영하면 null 로 돌아간다. */
let bootList: Promise<void> | null = null;
/** 받아 둔 data 로 사이드바 · 탭 · 열려 있는 화면을 맞춘다 — syncShell 의 뒷절반. 세션 행 하나로 먼저 그린 부팅(#4989)은
 *  목록 전량이 도착한 그 순간 이것만 부른다(다시 받지 않는다). */
function applyShell(): void {
  if (!tabsApi) return;
  drawSide(); tabsApi.paint();
  const at = tabsApi.active();
  //  「확인할 것」은 이 틱에 안 그린다(#4180) — 세션 목록과 무관한 알림 이력이고, 그 화면은 종의 시계(onUnread)로 따라온다.
  tellAppScreen(at.center);   // 지난 세션 · 휴지통도 같은 결로 따라온다(#1851)
  if (isSessAllRoute(at.route)) paintSessAll(at);   // #4158 [AI 세션] 전체 목록 — 상태 점·치움이 같은 결로 따라온다
  refreshHomeRecents(at.center, data);   // #6565 홈의 «최근 세션» — 공유 창에서 보내고 돌아온 세션이 바로 보인다(홈이 아니면 아무것도 안 한다)
  for (const t of tabsApi.tabs) {
    if (!t.chat) continue;
    const sid = routeKey(t.route).startsWith('s:') ? routeKey(t.route).slice(2) : '';
    const s = sid ? findSess(sid) : null;
    // ★ 셸이 **틀린 프로젝트로** 마운트돼 있으면 그 탭을 다시 그린다(#1834 재발 처방).
    //  세션을 목록에서 못 찾은 판에는 loose(0)로 마운트되는데, 그대로 두면 문패가 '프로젝트 없는 세션'이고
    //  그 셸의 세션 목록도 남의 것(프로젝트 없는 세션들)이 된다 — 세션 화면이 남의 세션으로 바뀌던 사고의
    //  뿌리가 여기였다. 목록에서 그 세션을 **찾았을 때만** 판단하므로 빈 판에 흔들리지 않는다.
    if (s) {
      const want = s.projectId ? Number(s.projectId) : 0;
      const have = shellProject.get(t);
      if (have !== undefined && have !== want) { void renderRoute(t); continue; }
    }
    // ★ 탭이 보는 세션(라우트)과 **실제로 붙어 있는 화면**(chat.id)이 다르면 덧칠하지 않는다.
    //  어긋남 자체는 panes-parts.ts sessionsPart.paint 에서 막았지만, 어떤 경로로든 어긋나면 이 갱신이
    //  '상단바만 남의 세션'인 화면을 다시 만든다(상민님 신고 2026-08-20).
    if (s && t.chat.id === s.id) { t.chat.update({ ...s, projectName: projName(data, s.projectId) });
      // 우측 '이 세션'도 — 프로젝트 드롭다운(#1749)은 body 팝오버라 우측을 되그려도 안 닫힌다.
      //  (칸 셸 탭이면 drawAsideSession 이 스스로 물러난다 — 판정은 그 함수 한 자리.)
      drawAsideSession(t, s); }
  }
}

/**
 * 스트림이 민 사건 → 그 자리에서 한 판. 다만 **몰아서** 읽는다 (#2041).
 *  세션 20개를 병렬로 돌리다 한꺼번에 끝나면 사건도 20개다 — #1842 가 겨냥한 바로 그 상황이고,
 *  건당 loadData 를 부르면 그 순간 요청이 20벌 나간다. 짧은 창으로 합치면 한 번이면 된다.
 *  ⚠ 창을 0 으로 줄이지 마라 — '즉시'가 목적이 아니라 '배너와 같은 순간'이 목적이고, 사람 눈에
 *   250ms 는 같은 순간이다.
 */
let sideSoon = 0;
function refreshSideSoon(delayMs = 250): void {
  if (sideSoon || document.hidden) return;
  sideSoon = window.setTimeout(() => { sideSoon = 0; void syncShell(); }, delayMs);
}

/**
 * #6787 — 터미널 액자가 «묻는 창이 떴다 · 닫혔다» 를 알려 왔다(ask-answered.ts). 닫혔으면 받아 둔 행에서 «확인 필요» 를 바로 내리고
 *  사이드바 점과 열린 화면을 다시 칠한다 — 다음 읽기(8초)를 기다리지 않는다. 어느 쪽이든 서버가 따라올 즈음 한 번 다시 읽는다.
 *  ⚠ 바뀐 것이 없으면 읽지 않는다 — 액자는 세션을 열 때와 턴이 시작 · 끝날 때마다도 알려 온다.
 */
function onAskSaid(id: string, opened: boolean): void {
  const s = id ? findSess(id) : undefined;
  if (!s || !s.live) return;
  const raw = settleAsk(s.raw);
  const closed = raw !== s.raw;
  if (closed) { s.raw = raw; s.stateKey = sessStateKey(raw); s.stateLabel = sessLabel(raw); applyShell(); }
  //  노드가 다음 관측을 보내는 간격(3초) 뒤에 읽는다 — 더 일찍 물으면 같은 옛 값을 받는다. refreshSideSoon 의 창을 3초로 늘리지 않는다(다른 부름이 밀린다).
  if (closed || opened) window.setTimeout(() => refreshSideSoon(), 3_000);
}

/** 세션 · 프로젝트를 바꾼 뒤(#1851) — 서버가 정답이므로 다시 읽고 사이드바 · 탭 · 열려 있는 앱 화면을 되그린다.
 *  되돌리기 · 완전 삭제 뒤 행이 그 자리에 남아 있으면 '안 됐나?'로 읽힌다(다음 읽기를 기다리지 않는다). */
const relist = async (only?: 'sessions'): Promise<void> => {
  await loadData(only ? undefined : { projects: true });
  drawSide(); tabsApi?.paint();
  const at = tabsApi?.active();
  if (at) tellAppScreen(at.center);
};
/** 앱 화면에 건네는 것(app-ui.ts ShellHost). */
/** 주소가 가리키는 화면 — routeKey 가 접지 않는 앱(가져오기 등)도 첫 마디로 접는다. */
const screenOf = (route: string): string => routeKey(route).replace(/^raw:([^/?]*).*/, '$1');
const shellFor = (tab: ShellTab): ShellGives => ({ route: () => tab.route, classic: false, desk: { data: () => data, refresh: relist, aside: tab.aside, helperBrowser: canShowHelperBrowser(),
  back: () => tabsApi?.returnToSource(tab) ?? false,
  lock: (on) => { if (!!tab.setupLock === on) return; tab.setupLock = on; if (tabsApi?.current() === tab) { applyTabChrome(tab); drawRail(); } },
  //  주소만 바꾼 것(replaceState)도 크롬을 다시 맞춘다 — 앱빌더 ③ 실제 화면을 보는 동안 사이드바 열을 접는 것(app-ctx)이 이 주소를 따른다(#4632).
  //  같은 앱 안의 주소일 때만 — 그 탭이 이미 다른 화면으로 옮겨 갔으면 탭 주소를 되돌려 쓰지 않는다.
  setRoute: (h) => { if (tab.route !== h && screenOf(tab.route) === screenOf(h)) { tab.route = h; tabsApi?.routed(tab); if (tabsApi?.current() === tab) { applyTabChrome(tab); drawSide(); } } } } });
/** 가져오기 화면을 연다(#/connect · #/welcome). 화면을 받지 못했으면 이 탭의 잠금을 푼다 — 잠금을 풀 앱이 서지 않아 나갈 길이 없어진다. */
const openImport = (tab: ShellTab, seq: number): void => {
  const shell = shellFor(tab);
  void openAppScreen(tab.center, 'connect', shell, () => seq === tab.seq)
    .then(() => { if (seq === tab.seq && !appScreenUp(tab.center, 'connect')) shell.desk?.lock(false); });
};

// ── 데이터 ──
// 마지막으로 **성공한** 세션 응답(라이브·기록) — 실패한 판이 화면을 비우지 않게 이 값을 다시 쓴다(loadData 주석).
const participation = createParticipation(
  id => updateAppInstance(id, { state: { sessionParticipated: true } }),
  // 요청 화면에서 곧바로 답하면 아직 이 세션을 한 번도 열지 않았을 수 있다.
  s => ensureSessionAppInstance(s.raw?.appId || 'ai-session', s.id, { projectId: s.projectId }),
);
let appInstances: AppInstanceRecord[] = [];   // #1883 — 서버가 아는 내 활성 인스턴스(창 유무와 무관)
//  #3855·#3857 — **내가 목록에서 치운 세션 id**(서버 정본: org_app_instance closed·사유 user). 인스턴스 목록과 한 왕복에 온다.
//   실패한 판은 직전 값을 그대로 쓴다 — 빈 집합으로 덮으면 치운 세션이 한 틱에 전부 되살아난다(#869 와 같은 모양).
let dismissedSess = new Set<string>();
//  ★ 방금 내가 치운 · 휴지통으로 보낸 세션(#3870, lib/write-hold 머리말). 목록 읽기는 겹쳐 뜨고(8초 폴링 · 클릭 · 스트림)
//   종전엔 답이 도착한 순서대로 화면에 적혔다 — 누르는 순간 떠 있던 읽기의 답이 방금 치운 줄을 되세웠다(매니지드 실측:
//   줄 넷을 연달아 치우면 사라진 줄이 2번 다시 섰다). 누른 것은 여기 붙들어 서버 답 위에 덧씌우고, 그 쓰기가 끝난 뒤에
//   출발한 읽기가 올 때 놓는다. 읽기도 출발 순서를 지킨다 — 먼저 출발한 판이 늦게 와서 새 답을 덮지 않는다.
//   · dismiss — ids = 치운 세션 id(인스턴스 축에 덧씌운다)
//   · trash   — ids = 그 세션의 이름들(박스 id · 대화 uuid), at = 붙인 표식(라이브 · 기록 두 축에 덧씌운다)
interface SideWrite { kind: 'dismiss' | 'trash'; ids: string[]; at: string }
const sideWrites = createWriteHolds<SideWrite>();
const heldIds = (kind: SideWrite['kind']): Set<string> => new Set(sideWrites.values().filter((w) => w.kind === kind).flatMap((w) => w.ids));
/** 인스턴스 축 한 판을 적는다 — 더 늦게 출발한 판이 이미 적었으면 버린다(false). 붙든 치움은 그 위에 다시 덧씌운다. */
function takeInstances(rows: AppInstanceRecord[], seq: number): boolean {
  if (!sideWrites.take('instances', seq)) return false;
  appInstances = rows;
  //  치운 세션 id 는 **그 판과 한 왕복에 온 것**만 쓴다. 안 실려 온 판이면 직전 값을 그대로 쓴다(위 «실패한 판» 과 같은 뜻).
  const gone = dismissedRefsOf(rows);
  if (gone) dismissedSess = new Set(gone);
  overlayDismissHolds();
  return true;
}
function overlayDismissHolds(): void {
  const ids = heldIds('dismiss');
  if (!ids.size) return;
  for (const x of ids) dismissedSess.add(x);
  appInstances = appInstances.filter((x) => !(x.subject_kind === 'session' && !!x.subject_ref && ids.has(x.subject_ref)));
}
/** 붙든 휴지통 표식을 세션 목록에 덧씌운다 — 세션의 어느 이름(박스 id · 대화 uuid · 접힌 옛 박스 id)으로든 맞으면 그 세션이다. */
function overlayTrashHolds(sessions: Sess[]): void {
  for (const w of sideWrites.values()) if (w.kind === 'trash') markTrashed(sessions, new Set(w.ids), w.at);
}
//  ★ 그 축의 정본을 **한 번이라도 성공해 받았나**(#2460). 아래 ③(열린 창)이 «서버가 모르는 창»을 거를 때
//   이 값을 먼저 본다 — 아직 못 받은 판에서 거르면 콜드 스타트에 멀쩡한 행이 잠깐 사라진다.
//   실패한 판은 세지 않는다(loadData 는 실패를 직전 목록으로 덮으므로 '받았다'가 아니다).
let sessTruthSeen = false;
let instTruthSeen = false;
//  ★ 사이드바가 목록을 그려도 되는가(#3870, lib/side-boot 머리말). 종전엔 loadData 가 요청이 전부 실패해도 끝나며
//   loadedAt 을 찍어, «받았다» 와 «시도가 끝났다» 가 같은 값이었다. 이제 다섯 축(프로젝트 · 리스트 · 세션 · 기록 · 인스턴스)을
//   한 번씩 다 받았을 때(또는 기다릴 만큼 기다렸을 때)만 찍는다 — 그 전의 data.loadedAt 은 0 이고 사이드바는 줄 대신 막대를 둔다.
//   판정과 장부(판 수 · 시간 · 한 번 되면 안 돌아감)는 lib/side-boot createSideTruth 가 쥔다.
let logsTruthSeen = false;
let listsTruthSeen = false;
const sideTruth = createSideTruth();
// ── 기록 목록은 **두 겹**이다(#2022 후속) ───────────────────────────────────────
//  종전엔 매 틱 `/api/ui/v6/sessions` 를 부르고 서버가 **말없이 200행에서 잘랐다**. 실측 2026-08-26:
//  한 사람의 200행이 **7.7일**치밖에 안 돼(하루 ~26세션) 그보다 오래된 지난 세션이 트리에서 통째로 사라졌다.
//  그렇다고 매 틱 전량(2000행 ≈ 500KB)을 받을 수는 없다 — 20초마다 그걸 받으면 시간당 수십 MB 다.
//  그래서 깊이를 갈랐다:
//   · 매 틱 **얕게**(200) — 값은 종전과 같다. 새로 생긴 기록·바뀐 제목이 곧바로 따라온다.
//   · 이따금 **깊게**(전량, TTL) — 오래된 지난 세션이 목록에서 사라지지 않게.
//  얕은 판은 깊은 캐시에 **덮어 얹는다**(mergeLogRows): 얕은 창(가장 오래된 last_seen) **안**은 얕은 판이
//  정본이라 삭제·완전삭제가 즉시 반영되고, 그 **밖**은 깊은 캐시가 지킨다.
const LOGS_SHALLOW = 200;
const LOGS_DEEP = 2000;              // 서버 상한(SESSION_LIST_MAX)과 같은 값 — 더 달라고 해도 서버가 잘라 준다
const LOGS_DEEP_TTL_MS = 5 * 60_000;
let logsDeepAt = 0;
let logsWarned = false;              // 서버가 '더 있다'고 말한 것을 한 번은 남긴다(아래 noteTruncated)
/** 서버가 상한에서 잘랐다고 알려 왔다 — **조용히 넘기지 않는다**. 사람에게 보일 자리는 아직 없다:
 *  깊은 판이 이미 서버 상한(SESSION_LIST_MAX)이라 '더 보기'로 더 받을 것이 없기 때문이다. 그래도 이 사실이
 *  어딘가엔 남아야 한다 — 이 목록이 8일치만 보여 주면서 아무 말도 안 하던 것이 이 버그의 정체였다.
 *  이 줄이 보이기 시작하면 그때가 상한을 올리거나 페이지네이션을 붙일 때다. */
function noteTruncated(truncated: boolean): void {
  if (!truncated || logsWarned) return;
  logsWarned = true;
  console.warn('[sessions] 지난 세션 목록이 서버 상한에서 잘렸습니다 — 이보다 오래된 세션은 트리에 안 보입니다.');
}

// 마지막으로 **성공한** 세션 응답(라이브·기록) — 실패한 판이 화면을 비우지 않게 이 값을 다시 쓴다(loadData 주석).
let lastLive: any[] = [];
let lastLogs: any[] = [];
//  세션 id → 마지막으로 **관측된** 그 행(#2544 후속). 중계가 못 본 판(observed:false)이 오면 이 값으로 잇는다 —
//  «못 봤다» 가 화면에서 «작업 완료» 로 둔갑하던 자리다(obs-carry.ts 머리말). 오래 못 보면 그 기억은 스스로 버려진다.
const obsMemory = new Map<string, ObsMemory>();

// ── 휴지통으로 보내기의 낙관 반영(#3870) ─────────────────────────────────────────
//  보내는 순간 그 세션에 표식을 붙여 붙든다 — 사이드바 · 전체 목록이 곧바로 뺀다. 서버가 받은 이름으로 굳히고(ack),
//   못 받았으면 표식을 떼고 되세운다(fail — 이유는 보낸 자리가 말한다). 놓는 것은 그 뒤에 출발한 읽기다(sideWrites 머리말).
//  ⚠ ack 때 **받아 둔 답(lastLive · lastLogs)에도 표식을 적는다**(trash-hold.ts stampTrashedRows 머리말 — 오래된 기록만 남은
//   세션은 깊은 판이 올 때까지 최대 5분 표식 없이 캐시에 남는다).
//  ⚠ 되돌리기 · 완전 삭제 · 비우기는 붙들지 않는다(그 화면이 제 줄을 스스로 뺀다). 다만 **다음 기록 읽기를 깊게** 받는다 —
//   같은 까닭으로, 얕은 판 밖의 줄은 캐시에 옛 표식(내가 적은 것이든 서버가 준 것이든)을 그대로 들고 있다.
watchSessionTrash((op, ids) => {
  if (op !== 'trash') return { ack: () => { logsDeepAt = 0; }, fail: () => { /* 바뀐 것이 없다 */ } };
  const w: SideWrite = { kind: 'trash', ids: [...ids], at: new Date().toISOString() };
  const hold = sideWrites.hold(w, ['live', 'logs']);
  const repaint = (): void => { drawSide(); tabsApi?.paint(); };
  overlayTrashHolds(data.sessions);
  repaint();
  return {
    ack: (done) => {
      const got = new Set(done);
      //  서버가 건너뛴 이름으로만 붙어 있던 표식은 뗀다 — 받은 이름으로 다시 덧씌운다.
      unmarkTrashed(data.sessions, w.at); w.ids = [...got]; overlayTrashHolds(data.sessions);
      stampTrashedRows(lastLive, lastLogs, got, w.at);
      hold.ack();
      //  버린 세션의 창을 닫는다 — × (치우기)와 같은 길이다(closeRowTabs). 보던 화면이면 최근에 보던 곳으로 간다.
      //   안 닫으면 보고 있는 줄은 ③(열린 창)이 계속 세워 «버렸는데 그대로» 가 된다. 팝아웃 창은 그 세션 하나가 창의 전부라 둔다.
      if (!SOLO) closeRowTabs(trashedTabKeys(data.sessions, got));
      repaint();
    },
    fail: () => { hold.fail(); unmarkTrashed(data.sessions, w.at); repaint(); },
  };
});

async function loadData(opts?: { projects?: boolean }): Promise<void> {
  //  #3870 — 리스트 축을 아직 못 받았으면 TTL 을 안 기다린다. 프로젝트만 성공하고 리스트가 실패한 첫 판 뒤엔 5분 동안
  //   리스트를 다시 안 물어, 막대 아래 «다시 받는 중» 이 거짓이 된다. 목록이 선 뒤(포기 포함)엔 종전 TTL 로 돌아간다.
  const wantProj = opts && opts.projects != null ? opts.projects : (Date.now() - projLoadedAt > PROJ_TTL_MS || (!sideTruth.ready() && !listsTruthSeen));
  const wantDeepLogs = Date.now() - logsDeepAt > LOGS_DEEP_TTL_MS;   // #2022 후속 — 오래된 지난 세션이 사라지지 않게 이따금 전량
  // ── 앱 인스턴스는 **먼저 도착하는 대로** 반영한다(#2022) ──────────────────────────
  //  종전엔 아래 Promise.all 이 여섯 축을 한 덩어리로 묶어, 세션 목록이 느린 판에서 **이미 도착한**
  //  인스턴스 정본까지 함께 기다렸다. 그런데 그 정본이 바로 세션 이름·소속 폴백의 재료다(sessFallback) —
  //  즉 폴백이 가장 필요한 판(콜드 스타트 = "껐다 오랜만에 들어감")에 재료가 없었다.
  //  E2E 실측(2026-08-26, dev): 세션 목록 두 축을 막고 첫 그림을 그리자, 서버가 이름을 아는 세션인데도
  //  좌측 행이 `세션 c368bd` 로 떨어졌다. 값·배선 테스트는 전부 통과하는데 화면만 틀린 자리였다.
  //  ⇒ 도착 즉시 얹고, **아직 아무 세션도 못 그린 판에서만** 다시 그린다(매 폴링마다 덧그리지 않게).
  //  #3870 — 이 판의 출발 번호. 아래에서 답을 적을 때마다 «더 늦게 출발한 판이 이미 적었나» 를 축마다 묻는다(lib/write-hold).
  const seq = sideWrites.readStart();
  const instsP = listAppInstances().catch(() => null);
  void instsP.then((rows) => {
    if (!Array.isArray(rows)) return;
    if (!takeInstances(rows, seq)) return;
    if (data.sessions.length) return;   // 이미 목록이 있는 판이면 아래 정상 경로가 그린다
    drawSide();
    tabsApi?.paint();
  });
  const [pj, lists0, folders0, insts0, live, logs] = await Promise.all([
    // 워크스페이스 **전체** 프로젝트(mine=1 아님) — 가시성은 서버가 시행한다(#1291).
    //  archived=include(#1851) — 보관한 프로젝트도 받는다: 그 아래 세션이 '프로젝트 없는 세션'으로 떨어지지 않게, 그리고
    //  「아카이브」 화면이 같은 데이터로 그려지게. 사이드바는 archived_at 을 보고 스스로 가른다(side.ts).
    //  slim=1(#4989) — 본문(description)은 빼고 받는다. 셸은 본문을 그리지 않는데(사이드바 · 홈 · 통합검색의 이름 줄), 본문이 응답의 80% 였다
    //   (1Mbps 폰 실측 2026-10-25: 1,502건 5.5MB 가 57초 — 사이드바도, 세션 주소로 켠 세션 화면도 이것을 기다렸다). 본문이 필요한 화면은
    //   프로젝트 하나(/:id)를 따로 받는다(보드 #4865 와 같은 선택). 통합검색의 이름 줄 부제는 서버 검색 줄이 채운다(omni rebuild «빈 칸만 채운다»).
    //  revalidate(#4989) — 같은 답이면 서버가 본문 없이 304 로 답한다(lib/net.ts 머리말).
    wantProj ? api('/api/ui/v6/projects?archived=include&trashed=include&slim=1', { revalidate: true }).then((d) => (d && d.projects) || null).catch(() => null) : Promise.resolve(null),
    // #1883 열린 앱의 둘째·셋째 줄 — 프로젝트가 있으면 스페이스 › 리스트 › 프로젝트 계층을 보여 준다.
    wantProj ? api('/api/ui/v6/project-lists', { revalidate: true }).then((d) => (d && d.lists) || null).catch(() => null) : Promise.resolve(null),
    wantProj ? api('/api/ui/v6/project-folders', { revalidate: true }).then((d) => (d && d.folders) || null).catch(() => null) : Promise.resolve(null),
    // #1883 좌측 목록의 정본 — 창(탭)이 아니라 **살아 있는 앱 인스턴스**(#1780 v2.2 §2.2·§2.3).
    //  #2022 — **먼저 도착하는 대로 반영한다**(아래 instsP): 이 축이 세션 이름·소속 폴백의 재료라
    //  느린 축과 함께 기다리면 정작 필요한 판(첫 그림)에 없다.
    instsP,
    // ⚠ 실패를 '0건'으로 접지 않는다(null 로 구분) — 아래 '직전 목록 유지' 주석.
    api('/api/ui/terminal/sessions?includeProjects=1', { revalidate: true }).then((d) => (d && d.sessions) || []).catch(() => null),
    api('/api/ui/v6/sessions?limit=' + (wantDeepLogs ? LOGS_DEEP : LOGS_SHALLOW), { revalidate: true }).then((d) => { noteTruncated(!!(d && d.truncated)); return (d && d.sessions) || []; }).catch(() => null),
    // #6314 — 실행 노드 platform 표를 세션 목록과 같이 채운다(Windows pane 제외이 첫 렌더에서 맞게).
    //  결과는 안 쓴다 — runNodes → rememberNodePlatforms 부작용만 필요하다. 실패해도 세션 목록은 그린다.
    runNodes().catch(() => []),
  ]);
  let projects = data.projects;
  if (Array.isArray(pj)) {
    projects = (pj as any[]).map((p) => ({ id: Number(p.id), name: String(p.name || ''), status: p.status ?? null, status_category: p.status_category ?? null, description: p.description ?? null, list_id: p.list_id ?? null, updated_at: p.updated_at ?? null,
      // created_at — 사이드바가 '방금 만든 프로젝트'를 잠깐 맨 위에 세울 때 쓴다(side.ts freshMs).
      //  ⚠ 이 map 은 화이트리스트다. 서버가 주더라도 여기 없으면 화면엔 없는 값이다(#1819 실측: 정렬이 안 먹었다).
      created_at: p.created_at ?? null,
      archived_at: p.archived_at ?? null,   // #1851 아카이브 표식
      trashed_at: p.trashed_at ?? null,     // #1851 휴지통 표식(통째로 버림)
      draft: p.draft === true,              // #5522 초안 — [프로젝트] 사이드바 「초안」 줄 · 홈 카드 «초안» 표시(lib/proj-draft)
      created_by: p.created_by != null ? String(p.created_by) : null, member_ids: Array.isArray(p.members) ? p.members.map((m: any) => String(m && m.member_id != null ? m.member_id : m)) : [] }));
    projLoadedAt = Date.now();
  }
  if (Array.isArray(insts0)) { takeInstances(insts0, seq); instTruthSeen = true; }
  let lists = data.lists || [];
  let folders = data.folders || [];
  if (Array.isArray(lists0)) { lists = lists0 as any[]; listsTruthSeen = true; }
  if (Array.isArray(folders0)) folders = folders0 as any[];
  // 실패한 축은 **직전 응답을 그대로 쓴다**(상민님 신고 2026-08-20). 게이트웨이를 재배포하면 이 두 요청이
  //  몇 초간 실패하는데, 그때 빈 목록으로 덮으면 살아 있는 세션이 화면에서 통째로 사라졌다가 돌아온다 —
  //  그 한 판에 세션 화면이 다른 세션으로 갈아타는 사고가 났다(v2/panes-parts.ts sessionsPart.paint 주석).
  //  빈 배열(요청 성공)은 그대로 반영한다 — 실패와 '진짜 0건'은 다르다.
  //  ⚠ **«못 본 판» 은 성공한 판이 아니다**(#2544 후속). 서버는 중계가 끊긴 틱에도 200 으로 DB 행을 채워 주는데,
  //   그 행의 관측값은 지어낸 것이라 그대로 쓰면 목록이 한 틱에 통째로 뒤집힌다. 지어낸 필드만 직전 관측으로
  //   되돌린다 — 위 '실패한 축은 직전 응답을 그대로 쓴다'와 같은 뜻이고, 축이 아니라 **행마다**라는 것만 다르다.
  //  ⚠ 먼저 출발한 판이 늦게 도착하면 그 답은 버린다(#3870) — 받았다는 사실(…TruthSeen)만 남긴다. 버려진 깊은 판은
  //   logsDeepAt 을 안 찍으므로 다음 판이 다시 깊게 받는다.
  if (Array.isArray(live)) { if (sideWrites.take('live', seq)) lastLive = keepObserved(live as any[], obsMemory); sessTruthSeen = true; }
  if (Array.isArray(logs)) {
    if (sideWrites.take('logs', seq)) {
      //  깊은 판은 캐시를 통째로 갈고, 얕은 판은 그 위에 얹는다(위 mergeLogRows 주석).
      if (wantDeepLogs) { lastLogs = logs as any[]; logsDeepAt = Date.now(); }
      else lastLogs = mergeLogRows(lastLogs, logs as any[]);
    }
    logsTruthSeen = true;
  }
  lastLive = lastLive.map((r) => settleAsk(r));   // #6787 — 터미널 액자가 «묻는 창이 없다» 고 말한 세션의 낡은 «확인 필요» 를 내린다
  const merged = mergeSessions(lastLive, lastLogs);
  //  끝난 로그인 세션은 목록에 세우지 않는다(#4551 — lib/proj-none 머리말). 사람이 로그인 중인 창은 둔다 · 서버가 연 빈 자리는 돌아도 뺀다(isLoginSeatRow).
  //  앱빌더의 시험 세션(«"이름" 앱 시험» — ③ 세션 위젯으로 보기)도 세우지 않는다 — 앱빌더 안에서만 산다(원준 2026-10-15 «다른 사이드바나 이런 곳에 노출하지는 말고»).
  //  수집 실행 세션(#4213 T11)도 세우지 않는다 — 서버가 러너 한 판을 돌리는 자리라 들어가 볼 것이 없다(lib/proj-none isCollectSessRow).
  const listed = merged.filter(listsSess);
  //  (#5999) 연결 도우미 세션은 사이드바 · 목록에 세우지 않는다 — 숨은 목록(data.hidden)에 둬 세션 화면 · 가져오기 창은 찾게 한다.
  // 생성 직후 뒤늦게 온 목록이나 도우미 기록 조회가 실패한 판에도 이미 아는 도우미는 숨긴다.
  for (const s of listed) {
    if (isHelperSession(s.id) && !isHelperSessRow(s.raw)) s.raw = { ...s.raw, helper: 'connect' };
  }
  const sessions = listed.filter((s) => !isHelperSessRow(s.raw));
  const hidden = listed.filter((s) => isHelperSessRow(s.raw));
  setHelperSessions(hidden.flatMap((s) => [s.id, s.logId || '', ...(s.altIds || [])]));
  //  위탁 워커가 사이드바에서 설 프로젝트를 적는다(#4551) — 소속은 안 건드린다(lib/liv-work sideProjectId 머리말).
  participation.apply(sessions, appInstances, instTruthSeen ? dismissedSess : undefined);
  placeLivWork(sessions, new Set(projects.map((p) => Number(p.id))));
  applyRenamePins(sessions);   // 방금 고친 이름을 **떠 있던 응답이 되덮지 않게**(아래 renamePins)
  applyArchivePins(sessions);  // 방금 보관한 세션을 **되살리지 않게**(아래 archivePins)
  overlayTrashHolds(sessions); // 방금 휴지통으로 보낸 세션을 **떠 있던 응답이 되세우지 않게**(위 sideWrites, #3870)
  const truth = sideTruth.note({ projects: projLoadedAt > 0, lists: listsTruthSeen, sessions: sessTruthSeen, logs: logsTruthSeen, instances: instTruthSeen }, Date.now());
  data = { projects, sessions, hidden, lists, folders, loadedAt: truth.ready ? Date.now() : 0, loadFailed: truth.failed };
  if (!wantProj) {
    const known = new Set(projects.map((p) => p.id));
    const fresh = sessions.filter((s) => s.projectId && !known.has(s.projectId) && !projRetried.has(s.projectId)).map((s) => s.projectId as number);
    if (fresh.length) { for (const id of fresh) projRetried.add(id); await loadData({ projects: true }); }
  }
}
const findSess = (id: string): Sess | undefined => findSessIn(data.sessions, id) ?? findSessIn(data.hidden ?? [], id);

/** 목록에 세우는 세션인가 — 끝난 로그인 세션 · 수집 실행 · 앱빌더 시험 세션은 뺀다(loadData 의 그 자리 주석).
 *  세션 행 하나로 먼저 그리는 부팅(primeBootSession, #4989)도 같은 판정을 쓴다 — 목록에 안 서는 세션을 그 판에만 세우지 않게. */
function listsSess(s: Sess): boolean {
  return !isSpentLoginSess(s.raw, s.live && s.alive) && !isLoginSeatRow(s.raw) && !isCollectSessRow(s.raw) && !isTrySessionRow(s);
}

// ── 세션 이름 기억(원준 2026-08-26 신고: "켤 때마다 `세션 1564e3` 처럼 이름이 안 뜬다") ────────────────
//  세션의 주소는 **박스(tmux) id** 다(`#/s/box-…`). 그런데 그 id 로 찾는 목록은 오래 안 산다:
//   ① 켠 직후 — loadData 전이라 목록이 비어 있다(첫 그림에서 탭 줄·좌측 목록이 전부 이름을 잃는다).
//   ② 되살리기(POST …/restore) — 되살린 세션은 **새 박스 id** 를 받고 옛 desired-state 는 지워진다
//      (src/terminal/routes.ts). 그 옛 주소를 든 탭은 그 순간부터 영영 못 찾는다.
//      (#4694 이후 박스 갈래는 대개 **같은 id** 로 되살린다 — 이 갈래는 강제 복원·노드 세션에만 남는다.)
//   ③ 완전 삭제·회수 — 목록에서 빠진다.
//  못 찾으면 titleFor 는 id 꼬리(`세션 1d14b3`)로 물러나는데, tabs.ts paint() 가 그 값을 **탭 저장본에
//  덮어써** 저장했다(save). 그래서 한 번 못 찾은 세션은 알던 이름까지 잃고 영영 id 로 남았다 — 실측 재현:
//  이름을 넣어 둔 탭 3개 중 죽은 2개가 다음 판에 `세션 1d14b3`·`세션 10242a` 로 저장됐다.
//  ⇒ 이름을 **알아낼 때마다 기억**해 두고, 못 찾는 순간엔 그 기억을 쓴다. 이름은 화면에 쓰는 값이라
//    기기별(localStorage)로 충분하다. 서버를 더 부르지 않는다.
const NAME_STORE = deviceStore('lively_v2_sess_names');   // `*_KEY` 로 두지 않는다(gitleaks 오탐 — DISMISS_STORE 주석과 같은 이유)
const NAME_MAX = 300;                        // 넘으면 오래된 것부터 버린다(Map 은 삽입 순서를 지킨다)
/** 이름을 못 찾았을 때 쓰는 폴백(`세션 1d14b3`) — 이 모양은 **이름이 아니므로** 기억하지 않는다. */
const isSessIdFallback = (s: string): boolean => /^세션 [0-9a-f]{4,}$/i.test(String(s || '').trim());
const sessNames: Map<string, string> = (() => {
  try {
    const v = JSON.parse(localStorage.getItem(NAME_STORE) || '{}');
    return new Map<string, string>(v && typeof v === 'object' ? Object.entries(v).map(([k, n]) => [k, String(n)]) : []);
  } catch { return new Map(); }
})();
let nameSaveTimer = 0;
/** 이 세션을 뭐라고 불렀는지 기억한다. titleFor 는 매 paint 마다 불리므로 **값이 바뀔 때만** 저장한다.
 *  @returns 기억이 바뀌었나(새 이름이었나) — titleFor 가 그때만 다른 창에 알린다(#5301 announceSessName). */
function rememberSessName(id: string, name: string): boolean {
  const n = String(name || '').trim();
  if (!id || !n || isSessIdFallback(n) || sessNames.get(id) === n) return false;
  sessNames.delete(id);   // 다시 넣어 '최근'으로 — 넘칠 때 오래된 것부터 버린다
  sessNames.set(id, n);
  while (sessNames.size > NAME_MAX) sessNames.delete(sessNames.keys().next().value as string);
  window.clearTimeout(nameSaveTimer);
  nameSaveTimer = window.setTimeout(() => {
    try { localStorage.setItem(NAME_STORE, JSON.stringify(Object.fromEntries(sessNames))); } catch { /* 못 남겨도 이번 화면은 된다 */ }
  }, 400);
  return true;
}
// ── 숨은 창의 브라우저 탭 제목 (#5301) — 왜 · 무엇을 받고 버리나는 lib/doc-title.ts «숨은 창에 새 이름 알리기» ──────────
//  보이는 창이 목록에서 새 이름을 알게 된 순간(titleFor 의 세션 갈래) 그 세션 하나의 이름을 알리고, 숨은 창은 제목만 맞춘다.
let sessTitleChan: BroadcastChannel | null = null;
function announceSessName(id: string, name: string): void {
  //  숨은 창은 알리지 않는다 — 목록을 새로 받지 않으니 그 창이 아는 이름은 낡았을 수 있다. 알리는 창은 늘 목록이 새것인 창이다.
  if (document.hidden) return;
  try { sessTitleChan?.postMessage(sessTitleMsg(id, name)); } catch { /* 못 알려도 그 창은 돌아올 때 맞춘다 */ }
}
function listenSessTitles(): void {
  if (sessTitleChan || typeof BroadcastChannel !== 'function') return;   // 통로가 없는 브라우저 — 숨은 창 맞추기만 빠진다
  try { sessTitleChan = new BroadcastChannel(SESS_TITLE_CHANNEL); } catch { return; }
  sessTitleChan.onmessage = (ev: MessageEvent) => {
    const tab = tabsApi?.current() || null;
    const k = tab ? routeKey(tab.route) : '';
    applySessTitleMsg(ev.data, { hidden: document.hidden, tab, sessionId: k.startsWith('s:') ? k.slice(2) : '', doc: document });
  };
}
const recallSessName = (id: string): string => sessNames.get(id) || '';
// ── 목록에 없는 세션의 **소속까지** (#2022) ────────────────────────────────────────
//  위 sessNames(#2028)가 지키는 건 **이름**이다. 그런데 같은 findSess 미스가 소속도 함께 지운다 —
//  `sideRowFace` 가 그 판정으로 소속 줄을 만들어 '프로젝트 없음' 을 붙이고, 세션 화면은 프로젝트 셸을
//  0(프로젝트 없음)으로 두른다. 이름만 살리면 "이름은 맞는데 어느 프로젝트인지 모르는 행"이 남는다.
//  ⇒ 서버가 세션 창(app_instance)에 실어 주는 **정본**을 쓴다: desired-state 의 지금 이름·소속
//   (`subject_label`·`subject_project_id`, capabilities/app-instances.ts). 저장된 `title` 은 창을 연
//   그 순간의 스냅샷이라 늙으므로(실측 'claude · resume'·'/status'·box id 그대로) 맨 뒤 폴백이다.
//  ⚠ 새 왕복을 만들지 않는다 — 이 목록은 loadData 의 같은 Promise.all 에서 이미 받아 둔다.
function sessFallback(id: string): { title: string; projectId: number } {
  return pickSessFace(id, appInstances.find((i) => i.subject_kind === 'session' && i.subject_ref === id), { n: recallSessName(id) });
}
/** 저장돼 있던 탭 이름을 기억으로 옮긴다 — **첫 그림 전에** 부른다(그래야 켠 직후부터 이름이 제자리에 있다). */
function seedSessNamesFromTabs(): void {
  for (const t of tabsApi ? tabsApi.tabs : []) {
    const k = routeKey(t.route);
    if (k.startsWith('s:')) rememberSessName(k.slice(2), t.title);
  }
}
/** 열린 세션 탭 중 **아직 이름을 모르는** 것들의 박스 id(목록에도 없고 기억에도 없다). */
function unknownSessTabs(): string[] {
  const seen = new Set<string>();
  for (const t of tabsApi ? tabsApi.tabs : []) {
    const k = routeKey(t.route);
    if (!k.startsWith('s:')) continue;
    const id = k.slice(2);
    if (id && !recallSessName(id) && !findSess(id)) seen.add(id);
  }
  return [...seen];
}
/**
 * 이름을 잃은 채로 남은 탭을 서버 기록으로 되살린다 — 이 고침 **이전에** 이미 id 로 굳어 버린 탭의 복구원.
 *  세션 창(app_instance)은 박스가 죽어도 `subject_ref`(박스 id)와 `title` 을 그대로 들고 있다(status=closed).
 *  ⚠ 닫힌 것까지 받는 무거운 조회라 **필요할 때만·한 번만** 부른다 — 모르는 탭이 하나도 없으면 아예 안 나간다.
 */
async function repairUnknownSessNames(): Promise<void> {
  const want = new Set(unknownSessTabs());
  if (!want.size) return;
  try {
    const out: any = await api('/api/ui/app-instances?include_closed=true');
    for (const inst of (Array.isArray(out?.instances) ? out.instances : [])) {
      const ref = String((inst && inst.subject_ref) || '');
      //  #2022 — 서버가 실어 준 정본(subject_label)을 먼저 본다. 저장된 title 은 창을 연 순간의 스냅샷이라
      //   늙고(실측 'claude · resume'·'/status'), 아예 **박스 id 그대로**인 행도 있다(실측 3건) — 그걸
      //   이름으로 삼으면 고치려던 그림(`세션 <id꼬리>`)과 똑같아진다. pickSessFace 가 그 배제를 쥔다.
      //  'AI 세션' 은 이름이 아니라 기본값이다 — 그걸 기억하면 탭 여럿이 도로 같은 글자가 된다.
      const title = pickSessFace(ref, inst).title;
      if (want.has(ref) && title && title !== 'AI 세션' && !recallSessName(ref)) rememberSessName(ref, title);
    }
  } catch { /* 못 찾으면 종전대로 id 꼬리로 — 이름 하나 때문에 화면을 막지 않는다 */ }
}

/**
 * **이미 끊긴 핀**을 되살린다 — 이 고침 이전에 복원돼 옛 박스 id 로 남은 것들(#2402).
 *
 *  핀은 이 브라우저에만 있고 키가 박스 id 라(`sess:<id>`), 복원으로 id 가 바뀌면 가리킬 행이 사라진다.
 *  위 adoptSessionLocalState 가 **앞으로의** 복원을 막아 주지만, 이미 굳은 것은 따로 되찾아야 한다
 *  (그리고 복원이 다른 탭·다른 기기에서 일어났을 수도 있다).
 *
 *  서버는 그 답을 이미 알고 있다 — 옛 id 로 세션 메타를 물으면 `movedTo`(이어진 새 세션)를 준다(#2231,
 *  src/terminal/routes.ts). 이정표가 없는 옛 id 도 **대화로 되찾아** 준다(successorByConversation).
 *  ⚠ 그러니 새 API 를 만들지 않는다 — 있는 답을 안 물어봤을 뿐이다.
 *  ⚠ **필요할 때만·한 번만** 나간다(repairUnknownSessNames 와 같은 규약): 해소 못 한 핀이 하나도 없으면
 *   아예 안 나가고, 한 번 물어본 id 는 다시 안 묻는다(못 찾는 id 로 매 폴링마다 왕복하지 않게).
 */
const pinRepairAsked = new Set<string>();
const PIN_REPAIR_MAX = 8;   // 핀은 사람이 고른 것이라 한 줌이다 — 그래도 상한을 둔다(한 판에 몰아 나가지 않게)
async function repairPinnedSuccessors(): Promise<void> {
  const want = appPinnedKeys()
    .filter((k) => k.startsWith('sess:'))
    .map((k) => k.slice(5))
    .filter((id) => id && !pinRepairAsked.has(id) && !findSess(id))
    .slice(0, PIN_REPAIR_MAX);
  if (!want.length) return;
  let moved = false;
  for (const id of want) {
    pinRepairAsked.add(id);
    try {
      const out: any = await api('/api/ui/terminal/sessions/' + encodeURIComponent(id));
      const to = String((out && out.movedTo) || '').trim();
      if (to && movePinnedSession(id, to)) { adoptSessionLocalState(id, to); moved = true; }
    } catch { /* 못 찾으면 종전대로 — 핀 하나 때문에 화면을 막지 않는다 */ }
  }
  if (moved) { drawSide(); tabsApi?.paint(); }
}

// ── 라우터 ──
function parseRoute(route: string): { segs: string[]; params: URLSearchParams; raw: string } {
  const h = String(route || '').replace(/^#\/?/, '');
  const q = h.indexOf('?');
  const path = q >= 0 ? h.slice(0, q) : h;
  return { segs: path.split('/').filter(Boolean), params: new URLSearchParams(q >= 0 ? h.slice(q + 1) : ''), raw: h };
}
// ── 클래식 딥링크의 이름 힌트 ──────────────────────────────────────────────
//  `#/k/<name>`·`#/knowledge/sources?src=…` 같은 주소는 앱 프레임으로 열리므로 탭 이름이 전부 **'WIKI'** 가 된다
//  (앱 표의 제목이 그거다). 지식 문서를 두 개만 열어도 탭 줄이 'WIKI · WIKI' 가 되어 서로 구분이 안 된다.
//  통합검색은 무엇을 여는지 **이미 알고 있으므로**(결과 줄의 제목) 그 이름을 여기 남긴다 — 탭이 제 이름을 갖는다.
//  ⚠ 힌트는 클래식 딥링크(routeKey 'raw:…')에만 쓴다. 세션·프로젝트 이름은 살아 있는 데이터가 정본이다.
const routeTitleHint = new Map<string, string>();
/** 라우트 → 탭 제목·우패널 유무(탭 줄이 매 paint 마다 묻는다 — 데이터가 늦게 와도 이름이 따라잡는다). */
function titleFor(route: string): { title: string; noAside: boolean; state?: string; kind?: string; provisional?: boolean; unresolved?: boolean } {
  const { segs, raw } = parseRoute(route);
  const p = segs[0] || '';
  const key = routeKey(route);
  if (key.startsWith('raw:')) { const hint = routeTitleHint.get(key); if (hint) return { title: hint, noAside: true }; }
  const blocked = blockedTitle(routeScreen(route));
  if (blocked) return { title: blocked, noAside: true };   // 화면이 뜨지 않아 제 이름을 나중에 알려 줄 수 없다
  const productTitle = productTabTitle(route);
  if (productTitle) return { title: productTitle, noAside: p !== 'archive' };   // 지난 세션은 곁칸이 '안에 든 것'을 보여 준다(#1851 → #1850 안 A)
  // 실험장: **어느 화면에도 상시 타임라인 열은 없다**(원준 2026-08-19 "메인 홈에도 리브에도 떠 있는데 둘 다 없애줘").
  //  돌아보기는 불러오는 것 — 프로젝트 화면은 문패 [타임라인](알림 센터)이 그 자리를 맡는다.
  if (!p || p === 'dashboard') return { title: '홈', noAside: true };
  if (p === 'inbox') return { title: '확인할 것', noAside: true };
  //  #2423 자료 앱 — 목록은 «자료», 자료 하나는 그 제목이 정본이라 데이터가 오면 힌트로 따라잡는다.
  if (p === 'sources') return { title: segs[1] ? (routeTitleHint.get(key) || '자료') : '자료', noAside: true };
  //  #4672 자료 보기 — 파일 링크 하나. 탭 이름은 그 파일(폴더) 이름이다(링크마다 탭이 하나라 이름이 곧 구분이다).
  if (p === 'f') {
    const q = parseRoute(route).params;
    const fp = String(q.get('path') || '').replace(/\/+$/, '');
    //  프로젝트 폴더 자신(project/<id>)이면 그 프로젝트 이름 — 폴더 이름(숫자)은 탭에서 아무 말도 안 한다(화면 머리도 같은 규칙, web/filepage).
    const pm = q.get('root') === 'shared' ? /^(?:project|legacy-project)\/(\d+)$/.exec(fp) : null;
    const pn = pm ? projectPath(Number(pm[1]))?.name : '';
    return { title: pn || (fp ? fp.split('/').pop()! : shareRootLabel(q.get('root') || 'shared')), noAside: true };
  }
  if (p === 'agents') { const name = appScreenTitle('agent-record', route); return { title: name ?? '에이전트', noAside: true, provisional: !name }; }   // #5827
  if (p === 'builder') { const name = appScreenTitle('builder', route); return { title: name ?? '앱빌더', noAside: true, provisional: !name }; }   // #4632
  //  #4179 사용 가이드. 문서를 보고 있으면 그 문서의 제목이 이름이다(홈 목록에서 무엇을 읽던 창인지 보인다).
  if (p === 'learn') { const name = appScreenTitle('learn', route); return { title: name ?? '사용 가이드', noAside: true, provisional: !name }; }
  if (p === 'trash') return { title: '전체 휴지통', noAside: true };   // 앱별 휴지통의 이름은 productTabTitle
  if (p === 'previews') return { title: '미리보기', noAside: true };   // #6702
  if (p === 'passwords') return { title: '암호 관리', noAside: true };   // #5918   // #3778 안 D — 네 탭이 「안에 든 것」을 탭 안에서 말한다(곁칸 없음)
  if (p === 'connect') { const name = appScreenTitle('connect', route); return { title: name ?? '가져오기', noAside: true, provisional: !name }; }
  if (p === 'full') return { title: parseRoute(route).params.get('t') || '앱', noAside: true };   // 새 탭으로 연 앱(크게 보기)
  if (p === 'app-open') return { title: '앱 여는 중', noAside: true };   // #4480 앱 주소로 직접 들어온 사람을 앱 주소로 돌려보내는 자리
  if (p === 'open') return { title: '앱 여는 중', noAside: true };   // #4769 설치한 앱의 문(#/open/<앱 id>) — 인스턴스를 확보해 #/i/ 로 넘긴다
  if (p === 'app-grant') return { title: '앱 사용 동의', noAside: true };   // #4482 앱 주소(새 탭 · 폰)에서 동의를 받으러 왔다 돌아가는 자리
  if (p === 'liv') return { title: '리브', noAside: true };
  if (p === 'messenger-link') return { title: '슬랙 계정 연결', noAside: true };   // #6668
  if (p === 'ask') return { title: '요청', noAside: true };   // #5713 AI 가 나에게 건 요청(값 입력 · 고르기 · 파일 올리기)
  if (p === 'welcome') return { title: '처음 설정', noAside: true };   // 온보딩(#1813) — 우패널 없이, 리브와 둘이서
  // 실험장 v4(2026-08-19 바탕화면): 프로젝트 화면은 우패널 없이 — 판이 폭 전체를 쓴다. 타임라인은 문패 [타임라인](알림 센터),
  //  위젯·앱은 도크 ⊞(런치패드)로 옮겨 갔다(web/v2/studio.ts 머리 주석).
  //  #/p/0 = 프로젝트 없는 세션들의 작업대(사이드바의 그 폴더) — 프로젝트가 아니라 '자투리 묶음'이다.
  // 프로젝트 주소로 남아 있는 탭 = **새 세션 자리**다(세션이 하나라도 있으면 라우터가 맨 위 세션으로 보낸다 —
  //  이 주소가 그대로 살아 있는 경우는 '＋ 세션'을 눌러 새 세션을 여는 중일 때뿐이다). 그래서 탭에는
  //  폴더+프로젝트명이 아니라 **새 세션**이라고 쓴다(원준 2026-08-20) — 프로젝트 이름은 바로 아래 문패가 말하고 있고,
  //  탭이 프로젝트명을 달고 있으면 '무엇을 하는 탭인지'가 아니라 '어디 있는지'만 되풀이된다.
  //  이름은 첫 지시를 넣은 뒤 그 세션의 이름으로 바뀐다 — #1979 부터는 **그 세션 자신**이 첫 지시 턴에 짓는다
  //  (훅 session-name-ask → MCP session_rename). 서버가 하네스를 따로 스폰하던 종전 경로는 사라졌다.
  if (p === 'p') return { title: '새 세션', noAside: true, kind: 'new' };
  if (p === 's') {
    // 탭 제목도 사이드바와 **같은 규칙**(side.ts sessText)을 쓴다(#1744) — 종전엔 s.label 을 날것으로 써서
    //  탭에 `box-yoon-…`·`위탁 #41`·프로젝트명 반복이 그대로 떴다(dev 실측: 자동 생성 이름이 죽은 세션의 83%).
    //  sessText 는 그런 이름을 걷어내고 pane 제목('지금 하는 일')을 그 자리에 올린다.
    //  ★ 우패널 없음 — 세션 화면은 프로젝트 셸(v2/panes.ts) 안에서 열리고, 맥락(자료·지식·타임라인)은 그 셸의
    //   곁칸이 쥔다(2026-08-20 통합). 팝아웃 창(?solo=1)만 종전대로 세션 하나 + 발자취 우패널이다.
    const sid = decodeURIComponent(segs[1] || '');
    const s = findSess(sid);
    // 못 찾은 세션(되살려서 새 id 를 받았거나·지웠거나·아직 목록에 안 온 것)이라도 **부르던 이름은 안 버린다**
    //  (위 sessNames 주석). 이름을 한 번도 못 들어 본 세션만 id 꼬리로 물러난다 — 그때도 서로 구분은 되게.
    if (!s) {
      //  #2022 — 기억(위 sessNames)에 더해 **서버 정본**(subject_label)도 본다. 기억은 이 브라우저가 한 번
      //   봤어야 생기는데, 회수·정리된 박스는 이 기기에서 한 번도 못 본 것이 흔하다.
      const kept = sessFallback(sid).title;
      //  unresolved = '목록에 없다'. 이름을 되찾았는지와 **별개**다 — 소속을 아직 모른다는 뜻이므로
      //   좌측 행이 '프로젝트 없음' 이라고 단정하지 않게 한다(모르는 것과 없는 것은 다르다).
      if (kept) return { title: kept, noAside: !SOLO, unresolved: true };
      const tail = sid.split('-').pop() || sid;
      //  provisional = 이 이름은 id 꼬리다(이름이 아니다) — 탭이 저장본 위에 덮지 않게 한다.
      return { title: '세션 ' + tail.slice(0, 6), noAside: !SOLO, unresolved: true, provisional: true };
    }
    const t = sessText(s, projName(data, s.projectId));
    const title = t.main || t.sub || String(s.raw?.harness || '세션');
    //  ★ **그 세션의 이름일 때만** 기억한다(#2234 — #2028 규칙의 나머지 반쪽).
    //   sessText 는 이름이 없으면(라벨이 프로젝트명 되풀이거나 기계 이름이면) 하네스의 pane 제목을 그 자리에
    //   빌려 온다. 그 값을 기억에 넣으면 다음 콜드 스타트마다 그게 이름으로 되살아난다 — 실측 2026-08-27:
    //   좌측 목록에 「작성」·「구현 전 논의 사항」·「Session names loading incorrectly」(하네스가 지은 영어 제목)
    //   가 세션 이름 자리에 떠 있었다. 화면에 쓰는 건 그대로 두되, **굳히지는 않는다**.
    //  목록에서 사라진 뒤에도 이 이름을 쓴다. 새 이름이면 다른 창에도 알린다 — 그 세션을 보던 숨은 창이 브라우저 탭 제목을 맞춘다(#5301).
    if (t.named && rememberSessName(sid, title)) announceSessName(sid, title);
    // 아이콘 색이 될 상태 — 사이드바 점과 같은 판정(dotCls): 도는 중·확인 필요·끝남만 색을 갖는다.
    return { title, noAside: !SOLO, state: dotCls(s.stateKey) };
  }
  if (p === 'i') {
    const instance = cachedAppInstance(decodeURIComponent(segs[1] || ''));
    //  ★ 인스턴스 이름은 **앱 이름이 아니라 그 인스턴스가 든 것**이다(#3778 3차, 원준 2026-09-10).
    //   종전엔 `instance.title`(= 앱 제목)을 그대로 써서, 브라우저를 셋 열면 목록에 「웹 브라우저」가
    //   **셋 다 같은 글자로** 섰다 — 서로 구분이 안 되니 셋 다 잡동사니로 읽힌다.
    //   주소는 실제로 갱신되므로(300ms 디바운스 updateAppInstance) 호스트 이름이 그 줄의 정체다.
    const host = instBrowserHost(instFacts(decodeURIComponent(segs[1] || "")));
    return { title: host || instance?.title || instance?.app?.title || '앱', noAside: true };
  }
  //  프로젝트 화면은 **어느 프로젝트인가**가 곧 이름이다(#1883) — 여러 개 열면 전부 '프로젝트'라 서로 구분되지 않는다.
  const openedProject = projectPath(projectIdForRoute(route));
  if (p === 'app') { if (openedProject) return { title: openedProject.name, noAside: true }; const a = appByKey(segs[1]); return { title: a ? a.title : segs[1], noAside: true }; }
  if (CLASSIC_PAGES[p]) { if (openedProject) return { title: openedProject.name, noAside: true }; const a = appByKey(CLASSIC_PAGES[p]); return { title: a ? a.title : raw, noAside: true }; }
  return { title: '홈', noAside: true };
}
function applyTabChrome(tab: ShellTab): void {
  //  이 탭에 보일 손님(제 미리보기, 없으면 고정 문서 — 클래식 앱 액자 화면에서는 고정 문서가 물러난다)이 있으면
  //   우패널이 없던 화면에도 우패널을 연다. 남의 탭 미리보기는 이 탭의 우패널을 열지 않는다(lib/aside-guests.ts shownSlot).
  const shown = shownGuestSlot(tab);
  for (const [s, r] of guestRoots) r.hidden = s !== shown;
  paintAsidePanes(tab.aside as AsideHost);
  root!.classList.toggle('no-aside', tab.noAside && !shown);
  //  ★ 사이드바가 없는 앱(#4632, 원준 2026-10-17 «사이드바 내용까지가 하나의 앱이야 … 없을 때에는 사이드바 영역만큼도 다 그 앱이 쓰는게 디폴트») —
  //   그 앱에 있는 동안 사이드바 열을 0 으로 접는다. 레일은 남는다(구역 · 다른 앱으로 가는 길).
  //   맨 윗줄은 서지 않는다(#5568 상민님 2026-11-16 «상단 한줄 아예 안보이게» — 종전엔 [‹][›][검색] 줄이 창 전폭으로 섰다). 검색은 ☰ 가 서던 자리의 단추가 맡는다(#5807 — 47-v2-rail.css · menuIsSearch).
  //   누가 사이드바를 갖나는 lib/side-owner 의 표 한 자리가 정한다 — 사용 가이드 · 앱 화면(#/i · #732) · 설정(제 왼쪽 목록이 그 앱의 사이드바) ·
  //   리브 · 확인할 것 · 외부 앱 연결 · 대시보드처럼 표에 없는 앱은 다 «없음» 이다. 통합한 앱의 목록 없는 화면은 그 앱에서 보던 목록을 그대로 둔다(#6933).
  //   ⚠ 접기는 **열 폭 0** 이다(47-v2-rail.css rail-hidden 과 같은 규율) — display:none 으로 빼면 그리드 열이 한 칸씩 밀려 본문이 0px 열에 앉는다.
  //  가져오기 처음 설정의 잠금은 **지금 탭**의 것이다 — 그 화면을 그린 탭이 앞에 있을 때만 켠다. 알림 · 딥링크로 다른 탭이 켜지면 풀리고,
  //   돌아오면 다시 걸린다(격리 리뷰 2026-12-11: 전역 표식을 그린 쪽만 끄면 다른 탭을 켜도 레일 · 탭 줄이 잠긴 채 남아 돌아갈 길이 없었다).
  //   켜진 채 다시 칠할 때도 부른다 — 그 사이 새로 선 탭 줄 · 손잡이에도 inert 를 건다. 사이드바 주인(아래)이 이 값을 읽으니 그보다 먼저.
  //  평소 주소(#/connect)로 왔어도 처음 설정 띠가 서 있으면 같은 잠금이다(원준 2026-12-11 «[나중에 할게요]를 누르기 전까지는 레일에서 홈으로 가는 거 막아») —
  //   처음 설정 주소로의 자동 진입은 평생 한 번(#2171)이라, 새로 고침 · 앱을 다시 켠 뒤에는 가져오기 탭으로 돌아와 이어 간다.
  const wantImport = !!tab.setupLock && (isWelcomeRoute(tab.route) || /^#\/connect(?:[/?]|$)/.test(tab.route));
  if (wantImport || obImport) setObImport(wantImport);
  showProductNavigation(tab.center, wantImport || SOLO ? '' : tab.route);
  noteSideList(listSeen, tab.route);
  const hasSide = sideOwnerOfShell(tab.route) !== 'none';
  root!.classList.toggle('app-ctx', !hasSide);
  syncRailBtn();   // #5807 맨 윗줄 맨 왼쪽 단추의 이름 — 사이드바 없는 앱에선 검색, 그 밖엔 사이드바 접기 · 펴기
  //  좁은 폭(≤900)엔 접을 열이 없다 — 사이드바는 ☰ 서랍이다. 사이드바가 없는 앱이면 그 ☰ 를 걷는다(원준 2026-10-19 «아니 각자 앱 사이드바로»):
  //   ☰ 는 그 앱의 사이드바만 연다. 종전엔 구역 목록(대개 홈)이 대신 열렸다.
  mobile?.setSide(hasSide);
  mobile?.setRoute(tab.route);
  //  모바일 맨 윗줄의 [타임라인] — 우패널이 없는 화면(앱 프레임)에선 버튼도 없다.
  //  #4088 — 칸 셸(세션·프로젝트)은 우패널 대신 **곁칸**을 가진다. 좁은 폭에선 그 곁칸이 접혀 있으니(42-v2-panes.css)
  //   이 단추가 그 곁칸을 서랍으로 연다(50-mobile.css `#v2-root.m-aside .pn-pane[data-zone="side"]`). 셸이 아직 안 섰으면
  //   mountProjectShell 끝에서 이 함수를 한 번 더 부른다.
  //  앱빌더 안의 시험 세션 화면(#4632 · .v2-try)은 제 우측 사이드바를 세션 아래에 쌓아 늘 보인다 — 셸의 서랍 대상이 아니다.
  const paneSide = [...tab.center.querySelectorAll('.pn-pane[data-zone="side"]')].find((n) => !n.closest('.v2-try')) as HTMLElement | undefined || null;
  //  좁은 폭의 「지난 세션」에는 이 단추를 두지 않는다(#6920) — 곁칸은 줄을 고르기 전엔 안내 한 줄뿐이고, 할 일은 줄의 ⋯ 가 이미 다 갖고 있다.
  const emptyAside = mobile?.isMobile() && !shown && parseRoute(tab.route).segs[0] === 'archive';
  if (mobile) mobile.setAside((!tab.noAside && !emptyAside) || !!shown || (mobile.isMobile() && !!paneSide));
  //  단추의 얼굴도 서랍의 정체를 따른다(#4088 후속): 칸 셸이면 폴더 아이콘·«자료·곁칸 열기», 그 밖은 타임라인. 초점도 그 곁칸으로.
  if (mobile) { mobile.setAsideKind(paneSide ? 'panes' : 'timeline'); mobile.setAsideTarget(paneSide); }
  // 리브 페이지를 떠나면 그 폴링이 멈추게(liv.ts 는 body.dataset.route==='liv' 동안만 폴링).
  document.body.dataset.route = routeKey(tab.route) === 'raw:liv' || parseRoute(tab.route).segs[0] === 'liv' ? 'liv' : 'v2';
  paintObLock(tab);   // #5058 처음 설정 잠금 띠 — 화면마다 문구가 다르다
}

/** 주소가 바뀌었다(링크 클릭·뒤로가기) — 활성 탭이 그 화면으로 이동한다. 이미 다른 탭에 있으면 그 탭으로 간다. */
/**
 * #4051 — «내 AI 계정» 창 주소(알림이 가리킨다). **탭이 아니라 창**이다 — onHash 와 부팅 둘 다 이 주소를 탭으로 만들지
 *  않고 창만 연다. 한 곳에서 판정해야 두 자리가 어긋나지 않는다(어긋나면 부팅에서만 «모르는 화면» 탭이 선다).
 */
const ME_AI_ROUTE = /^#\/me\/ai(?:[/?]|$)/;
/** 그 창을 어느 탭으로 펼지 — for=work 면 «워크스페이스 계정» 이다(에이전트가 쓸 계정이 없어 멈췄다는 알림이 싣는다 — 서버 ai-accounts/stopped.ts). */
const meAiTab = (h: string): AiAccountTab => (/[?&]for=work(?:&|$)/.test(h) ? 'workspace' : 'mine');

async function onHash(): Promise<void> {
  if (!tabsApi) return;
  if (suppressHash > 0) { suppressHash--; return; }
  let hash = location.hash || '#/';
  //  #6783 — 처음 설정 도중의 뒤로 가기는 홈으로 나가지 않는다. 화면은 다시 그리지 않고 주소만 되돌린다(하던 자리가 그대로 남는다).
  { const at = tabsApi.active(); if (setupHolds({ locked: !!at.setupLock, from: at.route, to: hash })) { suppressHash++; location.hash = at.route; return; } }
  // #5598 — «누가 무엇을 보나요» 다시 보기 주소(CLI 설치 끝 상자의 링크). 화면이 아니라 창이라 탭을 만들지 않는다(아래 #4051 과 같은 방식).
  if (SHARE_GUIDE_ROUTE.test(hash)) {
    openShareGuide({ again: true });
    const back = tabsApi.active().route || '#/';
    suppressHash++;
    location.replace(location.pathname + location.search + (back.startsWith('#') ? back : '#' + back));
    return;
  }
  // #5598 — 영상 창 주소(#/film/intro · tour · guide). 창이라 탭을 만들지 않는다.
  const film = filmOfRoute(hash);
  if (film) {
    openWelcomeFilm(film);
    const back = tabsApi.active().route || '#/';
    suppressHash++;
    location.replace(location.pathname + location.search + (back.startsWith('#') ? back : '#' + back));
    return;
  }
  // #4051 — «내 AI 계정» 창으로 가는 주소(알림 «사람 없이 도는 작업이 멈췄어요» 가 가리킨다). 화면(탭)이 아니라 **창**이라
  //  탭을 만들지 않는다 — 창을 열고 주소만 지금 탭의 자리로 되돌린다(안 되돌리면 창을 닫은 뒤 새로고침에서 다시 열린다).
  if (ME_AI_ROUTE.test(hash)) {
    openMeModal({ tab: 'aiacct', aiTab: meAiTab(hash) });
    const back = tabsApi.active().route || '#/';
    suppressHash++;
    location.replace(location.pathname + location.search + (back.startsWith('#') ? back : '#' + back));
    return;
  }
  // ★ 프로젝트 주소는 '거쳐 가는 문'이다(원준 2026-08-20 "그거 눌렀을 때 열리는 탭도 그냥 세션이 열리는걸로").
  //  사이드바에서 프로젝트 제목을 누르면 #/p/<id> 로 오는데, 그대로 탭을 만들면 **프로젝트 탭**이 하나 생겼다가
  //  그 안에서 다시 세션으로 바뀐다(제목이 두 번 바뀌고, 이미 프로젝트 탭이 있으면 그 낡은 탭이 켜졌다).
  //  그래서 탭을 고르기 **전에** 여기서 그 프로젝트의 맨 위 세션(사이드바 첫 줄과 같은 정의)으로 갈아 끼운다.
  // ★ 같은 세션이 **두 철자**로 열려 탭이 둘이 되던 것(원준 2026-08-20 신고) — 세션은 박스 id(box-…)와
  //  중앙 기록 id(uuid) 두 이름을 갖는다(findSess 가 둘 다 받는다). 타임라인·기록에서 열면 uuid, 사이드바에서
  //  열면 박스 id 라 routeKey 가 갈려 '한 세션 = 한 탭'이 깨졌다. 탭을 고르기 전에 **박스 id 로 통일**한다.
  const canon = canonSessionHash(hash);
  if (canon !== hash) { hash = canon; suppressHash++; location.replace(location.pathname + location.search + hash); }
  //  #5058 — 처음 설정이 리브 대화에서 이어지는 동안은 그 대화와 외부 앱 연결 화면만 오간다. 그 밖으로 가는 주소는 그 대화로 돌린다.
  { const lockSid = obLockSid();
    if (lockSid && !obLockAllows(hash, lockSid)) { hash = obLockHash(lockSid); suppressHash++; location.replace(location.pathname + location.search + hash); } }
  // #6702 — 설정 주소(#/system · #/system/<옛 키>)는 화면(탭)이 아니라 창이다. 창을 열고 주소는 지금 탭의 자리로 되돌린다(#4051 과 같은 방식).
  //  그 밖의 주소로 가면 떠 있던 설정 창을 닫는다: 창 안의 링크를 눌렀는데 창이 새 화면을 가리지 않게.
  if (SETTINGS_ROUTE.test(hash)) {
    const back = tabsApi.active().route || '#/';
    suppressHash++;
    location.replace(location.pathname + location.search + (back.startsWith('#') ? back : '#' + back));
    openSettings(settingsKeyOf(hash));
    return;
  }
  closeSettings();
  const pk0 = routeKey(hash);
  // ⚠ ?new=1 은 **새 세션 자리를 달라**는 뜻이라 이 갈아끼우기를 건너뛴다(사이드바 프로젝트 줄의 [＋]·문패 [＋ 세션]).
  //  routeKey 는 쿼리를 버리므로 여기서 원래 주소의 쿼리를 따로 본다 — 안 그러면 [＋]를 눌러도 맨 위 세션이 열린다(실측 2026-08-20).
  if (pk0.startsWith('p:') && parseRoute(hash).params.get('new') !== '1') {
    const top = topSessionOf(Number(pk0.slice(2)));
    if (top) {
      hash = '#/s/' + encodeURIComponent(top.id);
      suppressHash++;                                   // 이 replace 가 만든 hashchange 는 라우터가 무시한다
      location.replace(location.pathname + location.search + hash);
    }
  }
  //  #4970 «리브 = 세션 하나» — 리브 주소(#/liv)도 거쳐 가는 문이다(위 프로젝트 주소와 같은 결). 리브 세션이 있으면 **그 세션 주소로
  //   갈아 끼운 뒤** 탭을 고른다 — 그 세션 탭이 이미 있으면 그 탭이 켜진다(레일 [리브]를 다시 눌러도 같은 세션이 탭 둘로 서지 않게).
  //   ?board=1 은 건너뛴다(로컬 AI 가 주는 링크 — 늘 리브 화면). 탭 복원처럼 라우터가 곧바로 그리는 길은 renderRoute 의 'liv' 갈래가 같은 일을 한다.
  if (isLivRoute(hash) && !isLivBoard(hash)) {
    const was = location.hash;
    const lid = await livSessionIdWithin(1500);
    //  기다리는 사이 사람이 다른 곳으로 갔으면(다른 줄을 눌렀다 · 열린 창 목록에서 탭을 켰다) 그 이동이 이긴다 — 늦은 답으로 덮지 않는다(격리 리뷰).
    if (location.hash !== was) return;
    if (lid) {
      hash = '#/s/' + encodeURIComponent(lid);
      //  ⚠ 값이 같으면 hashchange 가 안 나므로 그때는 세지 않는다(onSessionPicked 와 같은 규칙 — 안 그러면 다음 진짜 이동을 삼킨다).
      if (location.hash !== hash) { suppressHash++; location.replace(location.pathname + location.search + hash); }
    }
  }
  const cur = tabsApi.active();
  //  같은 화면 안의 이동(같은 routeKey — 앱빌더 목록 ↔ 이어 만들기 · 쿼리만 바뀜)도 크롬은 다시 맞춘다: 사이드바 주인이 주소 전체를 본다
  //   (#4632 ③ 실제 화면 ?see= — 뒤로 가기로 그 표시가 걷히면 사이드바 열도 돌아와야 한다).
  // 알림은 이미 띄운 가져오기 창을 우선한다. 요청은 한 번만 쓰고, 다시 눌러도 동작하게 주소에서 걷는다.
  if (hash.startsWith('#/connect?helper=') && canShowHelperBrowser()) {
    const sid = noticeTarget(parseRoute(hash).params);
    const existing = tabsApi.find('#/connect');
    if (sid && existing && appScreenUp(existing.center, 'connect')) {
      history.replaceState(history.state, '', location.pathname + location.search + '#/connect');
      if (cur !== existing) tabsApi.activate(existing);
      existing.route = '#/connect?helper=' + encodeURIComponent(sid);   // 앱이 읽고 걷는다
      tellAppScreen(existing.center, true);
      return;
    }
  }
  if (routeKey(cur.route) === routeKey(hash)) { cur.route = hash; tabsApi.routed(cur); applyTabChrome(cur); return; }
  // 이 탭 안에서 이어지는 이동인가(프로젝트 → 그 프로젝트의 세션) — 새 탭 규칙만 건너뛴다.
  const hop = inTabHops > 0;
  if (hop) inTabHops--;
  const other = tabsApi.find(hash);
  if (other && other !== cur) { tabsApi.activate(other); return; }   // 같은 화면(같은 세션·프로젝트)은 그 탭으로 — 두 번 그리지 않는다
  // ⓪ **홈에서 출발하면 그 자리에서 간다**(상민님 2026-08-20) — 홈은 [새 작업]이 새 탭으로 여는 **빈 탭**이라,
  //  거기서 연 화면이 그 탭이 된다(브라우저 새 탭 페이지 문법). 아래 ①·②보다 먼저 본다: 안 그러면 [새 작업]을
  //  누를 때마다 쓰지 않은 홈 탭이 하나씩 남는다.
  //  새 탭에서 여는 두 경우(원준 2026-08-20 + #1780 AppInstance):
  //  ① **실행 인스턴스로 간다** — 세션(s:)·일반 앱 인스턴스(i:)가 탭으로 나란히 살아야 한다.
  //  ② **실행 인스턴스에서 출발** — 그 탭은 해당 AppInstance 창으로 남는다. 안 그러면 다른 앱을 열었다고
  //     열어 둔 대화가 통째로 사라진다(실측: dev 에서 '안뇽' 세션 탭이 프로젝트로 바뀌어 없어졌다).
  //  나머지(프로젝트 → 프로젝트·앱 등)는 종전대로 그 탭 안에서 이동한다 — 클릭마다 탭이 불어나면 그것도 못 쓴다.
  const fromHome = routeKey(cur.route) === 'home';
  const targetInstance = /^(s|i):/.test(routeKey(hash));
  const currentInstance = /^(s|i):/.test(routeKey(cur.route));
  // ★ 쓰다 만 지시가 있는 홈 탭은 **덮지 않는다**(#2037 · 원준 신고 "다른 창 갔다 오면 타이핑해놓은 글자가 전부
  //  사라진다"). 위 ⓪ 은 홈을 '빈 새 탭'으로 보고 거기서 연 화면이 그 탭이 되게 하는데, 빈 탭이라는 전제가
  //  깨지는 경우가 하나 있다 — 사람이 이미 무언가를 쳐 둔 홈이다. 그때는 새 탭에서 열어 그 홈을 살려 둔다
  //  (사이드바 [새 작업] 행으로 돌아오면 쓰던 글이 그대로 있다).
  if (!hop && fromHome && (cur.draft || '').trim()) { tabsApi.add(hash); return; }
  if (!hop && !fromHome && (targetInstance || currentInstance)) { tabsApi.add(hash); return; }
  if (cur.chat) { cur.chat.destroy(); cur.chat = null; }   // 세션 화면을 떠나면 그 폴링·리스너를 끈다
  dropProjView(cur);                                       // 프로젝트 화면(#1757)의 리브 턴 폴링도
  cur.route = hash;
  tabsApi.routed(cur);     // 제목·noAside 를 새 라우트로 먼저 — 그 뒤에 크롬을 맞춘다(거꾸로 하면 no-aside 가 한 화면 늦게 따라온다, 실측 #1777)
  applyTabChrome(cur);
  await renderRoute(cur);
  drawSide();
}

// Alt+클릭 = 새 탭에서 열기 — 셸 안 링크(#/…)에만. (Cmd/Ctrl+클릭은 브라우저 새 탭 그대로 둔다.)
function bindAltOpen(): void {
  document.addEventListener('click', (e) => {
    if (!e.altKey || !tabsApi) return;
    const a = (e.target as HTMLElement | null)?.closest?.('a[href^="#/"]') as HTMLAnchorElement | null;
    if (!a) return;
    e.preventDefault(); e.stopPropagation();
    const href = a.getAttribute('href') || '#/';
    const hit = tabsApi.find(href);
    if (hit) tabsApi.activate(hit); else tabsApi.add(href);
  }, true);
}

// ── 아직 안 보낸 지시(#2037) ────────────────────────────────────────────────────
//  홈의 입력칸에 쳐 두고 [시키기]를 아직 안 누른 글은 **탭이 쥔다** — 화면(DOM)만 쥐고 있으면 그 탭이 다른
//  화면으로 바뀌는 순간 함께 사라진다. 저장은 잦으므로(글자마다) 한 박자 모아서 한 번 쓴다.
let draftSaveT = 0;
function homeDraft(tab: ShellTab): { text: string; onChange(v: string): void } {
  return {
    text: tab.draft || '',
    onChange: (v) => {
      tab.draft = v;
      window.clearTimeout(draftSaveT);
      //  ⚠ 여기서 사이드바를 다시 그리지 않는다 — 글자마다 목록을 새로 세우면 사람이 지금 쓰고 있는 칸을
      //   건드릴 위험만 지고(#1883·#1907), 부제는 8초 틱이나 화면을 떠날 때 따라오면 충분하다.
      draftSaveT = window.setTimeout(() => { tabsApi?.save(); }, 400);
    },
  };
}

/** 홈의 «여는 곳» 후보(#3778) — 사이드바 트리와 **같은 순서**(projectOrder)를 그대로 쓴다.
 *  ⚠ views.ts 가 side.ts 를 직접 부르면 순환 import 가 된다(side.ts 는 views.ts 의 값을 쓴다) — 그래서 셸이
 *   이어 준다. 목록은 이미 메모리에 있다(loadData 가 실은 data.projects) — 이 칸 때문에 서버를 더 부르지 않는다.
 *   ⚠⚠ **여기서 자르지 않는다.** 상한을 두면 «최근 몇 개를 보여줄까»(표시)와 «무엇을 찾을 수 있나»(검색)가
 *   한 숫자에 묶여, 상한 밖의 프로젝트는 **이름을 정확히 쳐도 없는 것이 된다.**
 *
 *   그리고 그 잘림은 무작위가 아니다 — `projectOrder` 는 **done 을 맨 뒤로** 정렬하므로(side.ts), 잘리는 것은
 *   언제나 **끝난 프로젝트부터**다. 그런데 이름으로 찾는 상황이 바로 그때다(«전에 하던 그거»).
 *   실측(원준님 계정 2026-09-09): 프로젝트 286 = 진행중 175 + done 111. 상한 40 이면 done 이 **전부** 잘리고
 *   (그래서 「자잘한 UI 수정」이 done 이 되는 순간 이 칸에서 사라졌다), 200 이어도 86개가 잘린다.
 *   상한을 올리는 건 처방이 아니다 — 잘림과 검색을 **떼어 놓는 것**이 처방이다.
 *
 *   비용은 없다: `data.projects` 는 이미 전량이 메모리에 있고(loadData 가 limit 없이 받는다) 여기서 만드는 건
 *   {proj, done} 두 필드짜리 얇은 사영이다. 화면에 실제로 그려지는 줄은 언제나 6개 이하다(views.ts destBox). */
function homeDests(): HomeDest[] {
  return projectOrder(data).map((r) => ({ proj: r.proj, done: r.done }));
}

async function renderRoute(tab: ShellTab, restored?: AppInstanceRecord): Promise<void> {
  const seq = ++tab.seq;
  frameTabs.delete(tab);   // 클래식 앱 액자를 그리는 갈래가 다시 적는다(고정 문서가 물러나는 화면)
  if ((tab as any).askPage) { (tab as any).askPage.destroy(); (tab as any).askPage = null; }   // #5713 요청 화면의 목록 구독
  if ((tab as any).soloAsks) { (tab as any).soloAsks.destroy(); (tab as any).soloAsks = null; }   // #5713 팝아웃 창의 요청 카드
  const { segs, raw, params } = parseRoute(tab.route);
  const page = segs[0] || '';
  //  #4480 — 크게 보기 덮개(openAppUi)는 셸 위의 따로 붙은 층이라 화면을 옮겨도 남는다. 다른 화면으로 가면 걷는다(닫기 뒷일 없이) —
  //   데스크톱 앱 본 창에서 #/full 을 연 뒤 알림을 눌러도 화면이 안 바뀌던 것(2026-10-14 상민님 실측).
  if (page !== 'full') dismissAppUi();

  // 한 탭에는 한 AppInstance 화면만 산다. 같은 탭이 다른 route로 이동하면 이전 iframe/브리지를 먼저 정리한다.
  if (tab.appView) { tab.appView.destroy(); tab.appView = null; }
  leaveAppScreen(tab.center, page === 'agents' ? 'agent-record' : page === 'welcome' ? 'connect'
    : isWikiListRoute(tab.route) ? 'company-brain' : page);
  if (restored) setTabAppInstance(tab, restored.id, restored.app_id);
  else if (page !== 's' && page !== 'i') clearTabAppInstance(tab);

  // 활성 표시 키는 화면 대장(shell-surfaces)이 정한다 — 새 화면을 만들면 대장을 거치게 되고,
  //  그때 '이건 앱인가 OS 표면인가'를 반드시 고르게 된다(가드: scripts/shell-surface-registry.test.mjs).
  //  #4233. 옛 주소(맥락 관리의 카테고리 탭 시절)는 새 앱의 정본 주소로 바로 넘긴다. native 앱 넘기기(아래 #/app/<key>)와 같은 규율:
  //   replace 라 뒤로가기에 빈 칸을 남기지 않는다.
  // 프로젝트의 첫 화면은 즐겨찾기 또는 전체 목록이다. 실제로 열 주소를 고른 뒤 한 번만 앱을 등록한다.
  // 목록을 아직 모르면 projLandingRoute()가 원래 주소를 반환한다.
  const landing = page === 'app' && segs[1] === 'projects2' && !segs[2] && !params.size ? projLandingRoute() : null;
  const aliasTo = landing && landing !== '#/app/projects2' ? landing : aliasRoute(page, segs, params);
  if (aliasTo) {
    const to = aliasTo;
    tab.route = to;
    if (tabsApi?.current() === tab && location.hash !== to) { suppressHash++; location.replace(location.pathname + location.search + to); }
    tabsApi?.routed(tab); void renderRoute(tab, restored); return;
  }
  markActive(activeNavKey(page, page === 's' ? decodeURIComponent(segs[1] || '') : segs[1]));
  if (!productOn(state.me, routeScreen(tab.route))) {
    leaveAppScreen(tab.center);
    tab.center.replaceChildren(blockedScreen(routeScreen(tab.route)));
    tab.aside.replaceChildren();
    return;
  }
  try {
    // 클래식 화면과 홈의 세션 목록도 같은 설치 앱의 화면이다. 열린 세션의 개별 등록은 기존 방식을 유지한다.
    const screen = routeScreen(tab.route);
    if (Array.isArray(state.me?.product_apps) && ['knowledge', 'context', 'projects2', 'sessions', 'terminal', 'dashboard'].includes(screen)) {
      const source = productLocation(tab.route)?.view;
      void ensureSingletonAppInstance(source?.id || screen, source?.title || '대시보드', restored)
        .then(inst => { if (inst && seq === tab.seq) setTabAppInstance(tab, inst.id, inst.app_id); });
    }
    if (page === '' || page === 'dashboard') {
      renderHome(tab.center, data, homeDraft(tab), homeDests(), welcomeResumeRow());
      tab.aside.replaceChildren();
    } else if (page === 'inbox') {
      markActive('inbox');
      renderInbox(tab.center, data);
      tab.aside.replaceChildren();
      //  #6578 — 「확인할 것」은 앱이 아니다(종이 여는 페이지 · shell-surfaces.ts). 앱 인스턴스를 확보하지 않는다 — 기본 앱 패키지가 빠졌고 시더가 회수한다.
    } else if (page === 'sources') {
      // #2423 자료 앱 — builtin(project=global·single). 주소가 정본이고 인스턴스는 뒤에서 멱등 확보(세션의 #/s/ 와 같은 규칙, v2.2 §7).
      //  `#/sources` = 목록(선택은 query 로 담아 채널 하나를 링크로 줄 수 있다), `#/sources/<id>` = 자료 하나.
      markActive('sources');
      noteAppUse('sources');   // ② 최근 연 앱에 선다 — 자료의 문은 런치패드 하나이고, 독 고정은 거기서 사람이 한다(#2423)
      drawSide();              // 앱 소유 사이드바 — 들어온 즉시 사이드바 칸이 자료의 나무로 바뀐다
      tab.aside.replaceChildren();
      void openAppScreen(tab.center, 'sources', shellFor(tab), () => seq === tab.seq);
      void ensureSingletonAppInstance('sources', '자료', restored)
        .then((inst) => { if (inst && seq === tab.seq) setTabAppInstance(tab, inst.id, inst.app_id); })
        .catch(() => { /* 앱이 아직 안 깔린 게이트웨이 — 무회귀 */ });
    } else if (page === 'f') {
      // #4672 자료 보기 — 파일 링크(#/f?root=&path=)를 **자료 앱의 한 화면**으로 셸 안에 그린다(상민님 2026-10-14 «구글 드라이브처럼
      //  워크스페이스 화면에서 자료로 조회되고 거기서 내려받기»). 사이드바는 자료의 나무, 레일은 자료가 켜진다. 종전엔 클래식 위키 액자에
      //  내비 없는 전체 페이지를 실었다. 화면 코드는 클래식과 같은 한 벌(web/filepage.ts)이고, 셸에만 있는 문 셋을 여기서 꽂는다.
      //  ⚠ 탭은 링크마다 하나다(routeKey 'raw:f?…') — 파일 두 개를 열면 둘이 나란히 산다. 앱 인스턴스는 자료 앱 탭(#/sources)의 몫이라 여기서 잡지 않는다.
      markActive('sources');
      noteAppUse('sources');
      drawSide();
      tab.aside.replaceChildren();
      renderFileView(tab.center, params, {
        //  탭마다 본창이 따로다 — «아직 이 탭이 이 링크를 보는가» 로 잰다(주소로 재면 다른 탭을 보는 사이 이 탭이 «불러오는 중» 에 굳는다).
        isCurrent: () => tab.seq === seq,
        //  옛 링크 넘기기(#4688) — 이 탭의 주소만 바꾼다. 지금 보는 탭이면 주소창도 바꾸고 다시 그리고, 아니면 돌아올 때 새 자리로 그린다.
        replaceRoute: (hash) => {
          if (tab.seq !== seq) return;
          tab.route = hash;
          if (tabsApi?.current() === tab) {
            if (location.hash !== hash) { suppressHash++; location.replace(location.pathname + location.search + hash); }
            tabsApi?.routed(tab);
            void renderRoute(tab);
          } else { tab.rendered = false; tabsApi?.routed(tab); }
        },
        sourceHref: (id) => '#/sources/' + id,
        openApp: (appId) => { void openAppById(appId).then((ok) => { if (!ok) toast('이 앱을 열 수 없습니다. 앱이 꺼졌거나 지금 쓸 수 있는 앱 목록에 없습니다', true); }); },
        //  동의 창 — 취소는 조용히(false), 동의 저장이 실패하면 알린다(삼키면 «눌렀는데 아무 일도 없다» 가 된다).
        consent: (appId, title) => ensureAppGrant(appId, title).catch((e: any) => { toast('동의를 저장하지 못했습니다. ' + ((e && e.message) || e), true); return false; }),
      });
    } else if (page === 'taxonomy') {
      // #4233 분류체계 앱. builtin(project=global·single). 자료와 같은 규칙: 주소가 정본, 인스턴스는 뒤에서 멱등 확보.
      //  `#/taxonomy` = 전체 지도 · `#/taxonomy?view=fix` = 손볼 것 · `#/taxonomy/<id>` = 분류 하나.
      markActive('taxonomy');
      noteAppUse('knowledge');   // #6689 분류 편집은 위키의 한 화면 — 연 앱은 위키다
      drawSide();              // 들어온 즉시 위키 사이드바가 분류 편집의 줄로 바뀐다
      tab.aside.replaceChildren();
      void openAppScreen(tab.center, 'taxonomy', shellFor(tab), () => seq === tab.seq);
      void ensureSingletonAppInstance('taxonomy', '분류', restored)
        .then((inst) => { if (inst && seq === tab.seq) setTabAppInstance(tab, inst.id, inst.app_id); })
        .catch(() => { /* 앱이 아직 안 깔린 게이트웨이. 무회귀 */ });
    } else if (page === 'agents') {
      // #5827 에이전트 앱. builtin(project=global·single). 주소가 정본: `#/agents` 목록 · `#/agents/<key>` 한 에이전트 · `#/agents/inbox` 판정함.
      //  에이전트를 끈 워크스페이스에 주소로 들어왔으면 화면이 «켜져 있지 않다» 고만 말한다 — 최근 기록에 적지 않고 앱 인스턴스도 만들지 않는다.
      markActive('agents');
      tab.aside.replaceChildren();
      if (featureOn('agent_record')) {
        noteAppUse('agents');
        void ensureSingletonAppInstance('agent-record', '에이전트', restored)
          .then((inst) => { if (inst && seq === tab.seq) setTabAppInstance(tab, inst.id, inst.app_id); })
          .catch(() => { /* 앱이 아직 안 깔린 게이트웨이. 화면은 그대로 선다 */ });
      }
      void openAppScreen(tab.center, 'agent-record', shellFor(tab), () => seq === tab.seq);
    } else if (page === 'agile') {
      // #5975 애자일 앱. builtin(project=global·single). 주소가 정본: `#/agile` 계획 · `#/agile/scrum` 스크럼 · `#/agile/retro` 회고.
      //  이 앱을 쓰지 않는 워크스페이스(기본)에 주소로 들어왔으면 화면이 «켜져 있지 않다» 고만 말한다.
      markActive('agile');
      tab.aside.replaceChildren();
      if (featureOn('agile')) {
        noteAppUse('agile');
        void ensureSingletonAppInstance('agile', '계획', restored)
          .then((inst) => { if (inst && seq === tab.seq) setTabAppInstance(tab, inst.id, inst.app_id); })
          .catch(() => { /* 앱이 아직 안 깔린 게이트웨이. 화면은 그대로 선다 */ });
      }
      void openAppScreen(tab.center, 'agile', shellFor(tab), () => seq === tab.seq);
    } else if (page === 'builder') {
      // #4632 앱빌더. 주소가 정본: `#/builder` = 목록 · `#/builder/new` = 새 앱 · `#/builder/s/<세션>` = 이어서 · `#/builder/app/<앱>` = 고치기.
      markActive('builder');
      noteAppUse('builder');
      tab.aside.replaceChildren();
      void openAppScreen(tab.center, 'builder', shellFor(tab), () => seq === tab.seq);
      void ensureSingletonAppInstance('builder', '앱빌더', restored)
        .then((inst) => { if (inst && seq === tab.seq) setTabAppInstance(tab, inst.id, inst.app_id); })
        .catch(() => { /* 앱이 아직 안 깔린 게이트웨이. 화면은 그대로 선다 */ });
    } else if (page === 'learn') {
      // #4179 사용 가이드 앱. 셸이 직접 그린다(종전엔 클래식 화면을 액자에 실었다). 주소가 정본이다:
      //  `#/learn` = 첫 화면 · `#/learn/docs/<문서>` = 문서 한 장 · `?h=<절>` = 그 문서의 절.
      //  옛 주소(#/learn/tour · #/learn/install)는 위 aliasRoute 가 클래식 화면으로 넘긴다.
      markActive('learn');
      noteAppUse('learn');
      tab.aside.replaceChildren();
      void openAppScreen(tab.center, 'learn', shellFor(tab), () => seq === tab.seq);
      void ensureSingletonAppInstance('learn', '사용 가이드', restored)
        .then((inst) => { if (inst && seq === tab.seq) setTabAppInstance(tab, inst.id, inst.app_id); })
        .catch(() => { /* 앱이 아직 안 깔린 게이트웨이. 화면은 그대로 선다 */ });
    } else if (page === 'archive' || page === 'trash') {
      // 이전 주소와 제품별 휴지통은 같은 화면을 쓴다. 이 창의 세션·프로젝트 목록은 셸에서 전달한다.
      markActive(page);
      noteAppUse(page);
      tab.aside.replaceChildren();
      void openAppScreen(tab.center, page, shellFor(tab), () => seq === tab.seq);
      const source = page === 'trash' && Array.isArray(state.me?.product_apps) ? productLocation(tab.route)?.view : null;
      void ensureSingletonAppInstance(source?.id || page, source?.title || (page === 'archive' ? '지난 세션' : '휴지통'), restored)
        .then((inst) => { if (inst && seq === tab.seq) setTabAppInstance(tab, inst.id, inst.app_id); })
        .catch(() => { /* 앱이 아직 안 깔린 게이트웨이. 화면은 그대로 선다 */ });
    } else if (page === 'passwords') {
      // 옛 알림과 사이트 로그인 주소도 빈 브라우저 안에서 같은 설정 화면을 연다.
      markActive('passwords');
      tab.aside.replaceChildren();
      if (featureOn('vault')) void noteInstalledAppOpened('browser');
      const browser = browserSurface({ url: '', passwordRoute: tab.route });
      tab.center.replaceChildren(browser.root);
      tab.appView = { destroy: browser.destroy };
    } else if (page === 'automation' || page === 'previews') {
      //  자동화 · 미리보기(#6702) — [전체 설정]에서 꺼낸 두 앱. 화면은 관리 패널 그대로다(admin-app.ts).
      markActive(page);
      noteAppUse(page);
      tab.aside.replaceChildren();
      void openAppScreen(tab.center, page, shellFor(tab), () => seq === tab.seq);
      void ensureSingletonAppInstance(page, page === 'automation' ? '자동화' : '미리보기', restored)
        .then((inst) => { if (inst && seq === tab.seq) setTabAppInstance(tab, inst.id, inst.app_id); })
        .catch(() => { /* 앱이 아직 안 깔린 게이트웨이. 화면은 그대로 선다 */ });
    } else if (page === 'connect') {
      const notice = noticeTarget(params);
      // 웹에서는 도우미의 대화와 요청이 유일한 조작 화면이다. 확인한 도우미만 연다.
      if (notice && isHelperSession(notice) && findSess(notice)?.alive && !canShowHelperBrowser()) {
        tab.route = '#/s/' + encodeURIComponent(notice);
        if (tabsApi?.current() === tab) history.replaceState(history.state, '', location.pathname + location.search + tab.route);
        tabsApi?.routed(tab);
        if (tabsApi?.current() === tab) applyTabChrome(tab);
        return renderRoute(tab);
      }
      markActive('connect');
      noteAppUse('connect');   // #5568 — 가져오기도 앱이다(위 지난 세션 · 휴지통과 같은 이유)
      tab.aside.replaceChildren();
      void ensureSingletonAppInstance('connect', '가져오기', restored)
        .then((inst) => { if (inst && seq === tab.seq) setTabAppInstance(tab, inst.id, inst.app_id); })
        .catch(() => { /* 앱이 아직 안 깔린 게이트웨이. 화면은 그대로 선다 */ });
      openImport(tab, seq);
    } else if (page === 'liv') {
      //  #4970 «리브 = 세션 하나» — 레일 [리브]·리브 알림이 여기로 온다. 리브 세션이 있으면 **그 세션 화면**으로 간다(보통 세션 화면 + 오른쪽 «리브» 칸).
      //   없으면 리브 화면(단독) — 지금 손볼 것 · 물음 · 외부 앱 연결 상태와 [리브와 대화 시작]. `?board=1` 이면 세션이 있어도 이 화면
      //   (커서 같은 로컬 AI 가 «이 링크에서 넣어 주세요» 로 주는 주소 — lib/liv-desk LIV_BOARD_HASH).
      if (tab.chat) { tab.chat.destroy(); tab.chat = null; }
      tab.center.replaceChildren();
      tab.aside.replaceChildren();
      const board = params.get('board') === '1';
      //  #5713 — `?board=1` 은 로컬 AI 가 «이 링크에서 넣어 주세요» 로 주던 옛 주소다. 물음 카드는 요청 화면(#/ask)으로 옮겼다 — 옛 링크를 그리로 넘긴다.
      if (board) {
        const to = askHash();
        tab.route = to;
        if (tabsApi?.current() === tab && location.hash !== to) { suppressHash++; location.replace(location.pathname + location.search + to); }
        tabsApi?.routed(tab); void renderRoute(tab); return;
      }
      const livId = await livSessionId({ fresh: true });
      if (seq !== tab.seq) return;
      if (livRoute({ board, sessionId: livId }) === 'session' && livId) {
        //  지나가는 주소다 — 그 세션 주소로 갈아 끼운다(replace — 뒤로 가기에 이 자리를 남기지 않는다. #/open 과 같은 길).
        const to = '#/s/' + encodeURIComponent(livId);
        //  그 세션 탭이 이미 있으면 **그 탭을 켜고 이 탭은 닫는다** — 저장된 옛 #/liv 탭이 되살아나거나 새 탭으로 열었을 때
        //   같은 리브 세션이 탭 둘(대화창 둘 · 되묻기 둘)로 서지 않게(격리 리뷰).
        const other = tabsApi?.find(to);
        if (other && other !== tab) { tabsApi?.activate(other); tabsApi?.close(tab); return; }
        tab.route = to;
        if (tabsApi?.current() === tab && location.hash !== to) { suppressHash++; location.replace(location.pathname + location.search + to); }
        tabsApi?.routed(tab);
        void renderRoute(tab);
        return;
      }
      const host = el('div', { class: 'v2-livpage' });
      tab.center.append(host);
      await renderLiv(host, { embedded: true, sessionId: livId });
    } else if (page === 'messenger-link') {
      //  #6668 메신저(슬랙)에서 리브가 준 한 번짜리 주소 — 그 메신저 계정이 본인 것임을 확인하고 잇는다.
      if (tab.chat) { tab.chat.destroy(); tab.chat = null; }
      tab.aside.replaceChildren();
      const host = el('div', { class: 'v2-askpage' });
      tab.center.replaceChildren(host);
      renderMessengerLink(host, linkTokenOf('#/messenger-link/' + (segs[1] || '')) || '');
    } else if (page === 'ask') {
      //  #5713 요청 주소 — `#/ask/<id>`(로컬 터미널의 AI 가 사람에게 준 링크) · `#/ask`(내 열린 요청 전부).
      //   그 요청을 건 세션이 이 화면의 세션 목록에 있으면 **그 세션 화면**으로 넘긴다 — 곁칸 «요청» 칸이 그 카드를 짚는다(focusAsk).
      //   못 찾으면(세션 없이 건 요청 · 목록에 없는 세션 · 이미 끝난 요청) 요청 화면이 카드를 직접 보인다.
      if (tab.chat) { tab.chat.destroy(); tab.chat = null; }
      tab.center.replaceChildren();
      tab.aside.replaceChildren();
      //  사람이 붙여 넣은 링크다 — 깨진 % 가 섞여도 던지지 않는다(그때는 요청 화면이 «찾을 수 없어요» 를 보인다).
      let askId = '';
      try { askId = segs[1] ? decodeURIComponent(segs[1]) : ''; } catch (_) { askId = segs[1] || ''; }
      if (askId) {
        const ask = await getAsk(askId);
        if (seq !== tab.seq) return;
        if (ask && ask.status === 'open' && ask.session_id) {
          let s = findSess(ask.session_id);
          if (!s) { await loadData(); if (seq !== tab.seq) return; drawSide(); s = findSess(ask.session_id); }
          if (s) {
            focusAsk(ask.id);
            //  지나가는 주소다 — 그 세션 주소로 갈아 끼운다(replace — 뒤로 가기에 이 자리를 남기지 않는다. #/liv 와 같은 길).
            const to = '#/s/' + encodeURIComponent(s.id);
            const other = tabsApi?.find(to);
            if (other && other !== tab) { tabsApi?.activate(other); tabsApi?.close(tab); return; }
            tab.route = to;
            if (tabsApi?.current() === tab && location.hash !== to) { suppressHash++; location.replace(location.pathname + location.search + to); }
            tabsApi?.routed(tab);
            void renderRoute(tab);
            return;
          }
        }
      }
      const host = el('div', { class: 'v2-askpage' });
      tab.center.append(host);
      (tab as any).askPage = renderAskPage(host, askId || null, {
        sessionHref: (sid) => { const s = findSess(sid); return s ? '#/s/' + encodeURIComponent(s.id) : null; },
      });
    } else if (page === 'welcome') {
      //  #6207 — 끝낸 사람에게는 처음 설정을 다시 세우지 않는다. 뒤로 가기 · 열려 있던 창 · 주소 직접 입력 어느 길로 와도 홈이다.
      if ((state.me as { welcome_done?: boolean } | null)?.welcome_done === true) {
        tab.route = '#/';
        if (tabsApi?.current() === tab && location.hash !== '#/') { suppressHash++; location.replace(location.pathname + location.search + '#/'); }
        tabsApi?.routed(tab); void renderRoute(tab); return;
      }
      //  #6065(2026-12-10 원준 «온보딩 퍼널은 외부 앱 연결과 같게 — 온보딩에서 그냥 가져오기로 보낸다고 생각하면 됨») —
      //   처음 설정은 **가져오기 페이지 그 자체**다. 셸(왼쪽 줄)도 그대로 서고, 페이지 맨 위에 처음 설정 띠 하나가 더 선다.
      //  #6207 — 앱 문 대상이 아닌 사람(셀프호스트 · 문 정책 이전 가입)에게 서던 옛 처음 설정 화면을 걷고 모두 여기로 온다.
      //  레일은 가져오기에 켜고 사이드바는 걷고, 다른 곳은 잠근다. 잠금은 이 탭이 앞에 있는 동안만이다(applyTabChrome). 푸는 것은 앱이다.
      tab.setupLock = true;
      markActive('connect');
      if (tabsApi?.current() === tab) { applyTabChrome(tab); drawRail(); }
      openImport(tab, seq);
    } else if (page === 'p' && segs[1]) {
      //  #4632 앱빌더 프로젝트는 프로젝트 화면이 없다 — 어느 길로 오든 앱빌더가 열린다(새 세션 자리 = 새 앱).
      { const bp = data.projects.find((x) => Number(x.id) === Number(segs[1]));
        if (bp && isBuilderProjectName(bp.name)) {
          const to = params.get('new') === '1' ? '#/builder/new' : '#/builder';
          tab.route = to;
          if (tabsApi?.current() === tab && location.hash !== to) { suppressHash++; location.replace(location.pathname + location.search + to); }
          tabsApi?.routed(tab); void renderRoute(tab); return;
        } }
      // ★ 프로젝트 전용 화면은 없앴다(원준 2026-08-20) — 프로젝트는 세션이 놓인 방이고, 주소는 늘 세션이다.
      //  그 프로젝트의 **맨 위 세션**(사이드바와 같은 정렬)으로 보낸다. 세션이 하나도 없으면 그때만 이 주소가
      //  '새 세션 자리'로 열린다(갈 세션이 없으니 폴백이 필요하다).
      const id = Number(segs[1]);
      // ?new=1 = **새 세션 자리를 달라**는 뜻(사이드바 [＋]·문패 [＋ 세션]). 그때는 맨 위 세션으로 보내지 않는다.
      const first = params.get('new') === '1' ? null : topSessionOf(id);
      if (first) { goSession(first.id, tab); return; }
      await mountProjectShell(tab, id, null, seq);
    } else if (page === 's' && segs[1]) {
      const id = decodeURIComponent(segs[1]);
      // 방금 만든(되살린) 세션이면 생성 응답 전문으로 먼저 그린다(created-cache — seedCreated 머리말).
      seedCreated(id);
      let s = findSess(id);
      if (!s) { await loadData(); drawSide(); s = findSess(id); }
      // 그래도 없으면(다른 탭에서 만든 노드 세션 등) 에러로 끝내지 않는다 — "새로고침해 주세요"는 사람에게 폴링을 시키는 것.
      if (!s) {
        tab.center.replaceChildren(el('div', { class: 'v2-center' }, el('p', { class: 'v2-muted', text: '세션을 여는 중…' })));
        for (let i = 0; i < 4 && !s; i++) {
          await new Promise((r) => setTimeout(r, 800));
          if (seq !== tab.seq) return;
          await loadData();
          s = findSess(id);
        }
        drawSide();
      }
      if (seq !== tab.seq) return;
      // 기존 공개 route(#/s/:id)는 유지하되 실행 정체성은 세션을 실제로 띄운 AppPackage의 AppInstance로 확보한다.
      // 일반 세션만 ai-session builtin으로 접힌다 — 종전의 '세션 앱'과 일반 앱이 같은 package/instance 모델을 쓴다.
      // 인스턴스 메타 실패가 살아 있는 세션 자체를 가리지 않도록 화면 렌더와는 분리한다.
      //  ★ #3537 — **기다리지 않는다.** 이 왕복은 탭에 붙일 인스턴스 메타를 구하는 것뿐인데, `await` 로 두면
      //   그동안 터미널 화면이 아예 안 그려진다(세션을 열 때마다 이 왕복만큼 흰 화면이 길어진다). 바로 위
      //   주석이 이미 «화면 렌더와는 분리한다» 라고 말하고 있었는데 실제로는 렌더 앞을 막고 있었다.
      //   늦게 도착하면 그때 탭에 얹는다 — `seq` 가 그 사이 다른 화면으로 옮겨 간 판을 버린다(종전과 같은 걸쇠).
      // 데스크톱의 예전 알림과 복원한 탭도 도우미 세션 화면이나 세션 인스턴스를 만들지 않는다.
      if ((isHelperSession(id) || isHelperSessRow(s?.raw)) && canShowHelperBrowser()) {
        tab.route = helperRoute(s?.id || id);
        tabsApi?.routed(tab);
        if (tabsApi?.current() === tab) applyTabChrome(tab);
        return renderRoute(tab);
      }
      void (async () => {
        try {
          //  ⚠ 모를 때 'AI 세션' 같은 자리표시자를 보내지 않는다(#2022) — 서버는 conflict 시 title 을 COALESCE 로
          //   덮으므로, 목록이 늦은 한 판이 저장된 멀쩡한 이름을 자리표시자로 굳혀 버린다(실측: '/status'·'claude · resume').
          //   안 보내면 이전 값이 그대로 살고, 되찾기(repairUnknownSessNames)도 그 값을 다시 쓸 수 있다.
          const title = s ? (sessText(s, projName(data, s.projectId)).main || s.label || undefined) : undefined;
          const appId = String(s?.raw?.appId || s?.raw?.app_id || 'ai-session');
          const instance = await ensureSessionAppInstance(appId, s?.id || id, { projectId: s?.projectId ? Number(s.projectId) : null, title });
          if (seq !== tab.seq) return;
          setTabAppInstance(tab, instance.id, instance.app_id);
        } catch (error) { console.warn('[app-instance] AI 세션 인스턴스 확보 실패', error); }
      })();
      // 팝아웃 창(?solo=1)은 **세션 하나만 담은 창**이다 — 프로젝트 셸을 두르지 않는다(그게 이 창의 정의).
      if (SOLO) {
        const trail = drawAsideSession(tab, s || null);
        tab.chat = renderSession(tab.center, data, id, {
          trail,
          onPickProject: (anchor) => openProjectPicker(anchor, id, tab),
          onRename: (label) => renameSession(s ? s.id : id, label, tab),
          onToggleFiles: () => toggleAsideFiles(tab, id),
          solo: true,
          //  #4694 — 되살린 세션으로 **이 창을 다시 그린다.** 같은 id 로 되살리면 주소가 그대로라 hashchange 가 안 나고,
          //   종전(주소 바꾸기)으로는 아무 일도 안 일어난다 — 버튼은 «여는 중…» 에, 대화창은 죽은 세션 화면에 남는다.
          //   이 갈래는 다시 그리기 전에 옛 대화창을 안 부수므로(아래 mountProjectShell 과 다르다) 여기서 부순다.
          onResumed: (nid) => { tab.chat?.destroy(); tab.chat = null; resumedInTab(tab, nid); },
        });
        //  #5713 — 팝아웃 창엔 곁칸(«요청» 탭)이 없다. 이 세션의 AI 가 건 요청은 창 위에 뜬 카드 묶음으로 보인다(없으면 아무것도 안 뜬다).
        (tab as any).soloAsks = mountFloatingAsks(s ? s.id : id);
        return;
      }
      //  #2022 — 목록에 아직·영영 없는 세션이어도 서버가 아는 소속으로 셸을 두른다(종전엔 무조건 0 = 프로젝트 없음).
      //  #6123 — 곁칸(콘솔·타임라인·세션 파일)에는 그 세션의 **정본 id** 를 넘긴다. 주소는 세션의 어느 이름(대화 uuid · 옛 박스 id)이어도
      //   열리는데, 그 이름을 그대로 넘기면 곁칸이 세션을 못 찾아 «이름 없는 세션» 이 되고 발자취를 엉뚱한 길로 읽었다(상민님 2026-12-12 신고).
      await mountProjectShell(tab, s ? (s.projectId ? Number(s.projectId) : 0) : sessFallback(id).projectId, s ? s.id : id, seq);
    } else if (page === 'open' && segs[1]) {
      //  #/open/<앱 id>?<앱에 줄 값> — #4769 설치한 앱의 **문**. 레일 · 홈의 최근 줄 · 앱 알림의 href 가 이 주소로 온다(인스턴스 id 는 사람마다 달라
      //   주소가 될 수 없다). 인스턴스를 확보해 #/i/<인스턴스> 로 넘기고(replace — 뒤로 가기에 이 자리를 남기지 않는다), 물음표 뒤 값은 인스턴스
      //   state 로 실어 앱이 lively.state 로 읽는다(알림을 누르면 그 채널 · 그 글로). 지나가는 주소라 저장본에서 빠진다(tabs.ts routeSticky).
      const appId = decodeURIComponent(segs[1]);
      tab.center.replaceChildren(el('div', { class: 'pn-empty' }, el('p', { class: 'pn-fine', text: '앱을 여는 중이에요…' })));
      tab.aside.replaceChildren();
      const a = (await listSessionApps({ modules: true }).catch(() => [])).find((x) => x.id === appId);
      if (seq !== tab.seq) return;
      const go = (to: string): void => {
        if (seq !== tab.seq) return;
        tab.route = to;
        if (tabsApi?.current() === tab && location.hash !== to) { suppressHash++; location.replace(location.pathname + location.search + to); }
        tabsApi?.routed(tab);
        void renderRoute(tab);
      };
      if (!a) {
        tab.center.replaceChildren(blockedTitle(appId) ? blockedScreen(appId) : el('div', { class: 'pn-empty' }, el('p', { text: '이 앱을 열 수 없습니다. 앱이 꺼졌거나 지금 쓸 수 있는 앱 목록에 없습니다.' })));
        return;
      }
      if (a.system?.route) { go(a.system.route); return; }   // 정본 주소를 가진 빌트인(자료 · 확인할 것)은 그 주소로
      const state: Record<string, string> = {};
      params.forEach((v, k) => { state[k] = v; });
      await openInstalledApp(a, null, { state: Object.keys(state).length ? state : undefined, go });
      //  이미 떠 있던 앱 화면에도 새 값을 민다(다시 띄우지 않은 프레임은 인사 때 받은 옛 state 만 안다 — 알림을 눌렀는데 그 글로 안 가던 것).
      if (Object.keys(state).length) pushAppState(a.id, state);
    } else if (page === 'i' && segs[1]) {
      let instance: AppInstanceRecord;
      try { instance = await getAppInstance(decodeURIComponent(segs[1])); }
      catch (e: any) {
        if (seq !== tab.seq) return;
        //  #6578 — 서버에 없는 인스턴스(지운 앱 · 회수한 기본 앱의 것 — 「확인할 것」(inbox)은 앱에서 빠져 그 인스턴스도 지워졌다)를 가리키는
        //   옛 주소 · 저장된 탭은 오류 화면 대신 홈으로 조용히 넘긴다(replace — 뒤로 가기에 빈 칸을 남기지 않는다). 그 밖의 실패는 종전대로 보인다.
        if (!e || e.status !== 404) throw e;
        const to = '#/';
        tab.route = to;
        if (tabsApi?.current() === tab && location.hash !== to) { suppressHash++; location.replace(location.pathname + location.search + to); }
        tabsApi?.routed(tab);
        void renderRoute(tab);
        return;
      }
      if (seq !== tab.seq) return;
      setTabAppInstance(tab, instance.id, instance.app_id);
      //  #4769 설치한 앱도 최근 줄에 선다(원준 2026-10-17 «팀 채널 여러 번 눌렀는데 안 뜸») — 기록은 `i:<앱 id>`, 목록에 올려 레일이 그린다.
      //  #4878 — 단 **아직 만드는 중인 앱은 안 선다**(원준 2026-10-19 «회의록 앱 아직 만들기 끝나지 않았는데 최근에 연 앱이나 사이드바에 바로 뜨는게 이해가 안가네»):
      //   앱빌더 ③ 「앱 화면으로 보기」 도 이 주소로 오므로, 인스턴스의 이름 · 그림만 보고 바로 올리지 않고 앱 찾기와 같은 자(apps.ts noteInstalledAppOpened)를 거친다.
      if (!instance.app.system?.route) void noteInstalledAppOpened(instance.app_id).then((stood) => { if (stood) drawRail(); });
      const renderer = instance.app.system?.renderer;
      if (renderer === 'browser') {
        let lastSaved = String(instance.state?.url || '');
        let timer = 0;
        const saveUrl = (url: string): void => {
          if (url === lastSaved) return;
          lastSaved = url;
          window.clearTimeout(timer);
          timer = window.setTimeout(() => { void updateAppInstance(instance.id, { state: { url } }).catch(() => {}); }, 300);
        };
        const browser = browserSurface({
          url: String(instance.state?.url || instance.app.system?.home || 'https://www.google.com/'),
          title: instance.title || instance.app.title,
          onUrl: saveUrl,
        });
        tab.center.replaceChildren(browser.root);
        tab.appView = { destroy: () => { window.clearTimeout(timer); browser.destroy(); } };
      } else if (instance.subject_kind === 'session' && instance.subject_ref) {
        // 현재 세션의 공개·공유 링크는 #/s/:id가 정본이다. 복원된 #/i route만 같은 탭 안에서 그 정본으로 넘긴다.
        goSession(instance.subject_ref, tab);
        return;
      } else if (instance.app.system?.route) {
        //  ★ 정본 주소를 갖는 빌트인(확인할 것·자료)은 **UI 페이지(iframe)가 없다** — 화면은 셸이 그 주소에서 그린다.
        //   그런데 런치패드·복원된 탭은 #/i/<id> 로 들어오고, 그러면 아래 mountAppUiFrame 이 UI 를 찾다가
        //   «앱 'sources' 에 UI 페이지가 없습니다» 로 죽는다(#2423 실측, 원준 신고). 정본 주소로 넘긴다.
        //   replace 라 뒤로가기에 빈 칸을 남기지 않는다(세션 인스턴스를 #/s/ 로 넘기는 바로 위 분기와 같은 규율).
        const to = instance.app.system.route;
        tab.route = to;
        if (tabsApi?.current() === tab && location.hash !== to) { suppressHash++; location.replace(location.pathname + location.search + to); }
        tabsApi?.routed(tab);
        void renderRoute(tab, instance);
        return;
      } else {
        const frame = await mountAppUiFrame(instance.app_id, {
          page: instance.page_key || undefined,
          title: instance.title || instance.app.title,
          instanceId: instance.id,
          state: (instance.state && typeof instance.state === 'object') ? instance.state as Record<string, unknown> : null,   // #4769 앱이 lively.state 로 읽는다
        });
        if (seq !== tab.seq) { frame.destroy(); return; }
        const view = instance.app.runtime ? mountAppRuntimeView(instance, frame) : frame;
        tab.center.replaceChildren(view.root);
        tab.appView = view;
      }
      tab.aside.replaceChildren();
      markActive('app-instance:' + instance.app_id);
    } else if (page === 'full' && segs[1]) {
      //  #/full/<앱>?s=<세션>&page=<화면>&t=<제목> — 「크게 보기」 가 **새 탭**으로 연 앱(원준 2026-10-12 «크게보기를 누르면 바로 거기로 · 모달 띄우지 말고»).
      //   사이드바도 여백도 없이 그 앱만(openAppUi 의 가득 덮개가 셸 전체를 덮는다). 닫으면 그 탭을 닫고, 스스로 연 탭이 아니면 그 세션으로 간다.
      const appId = decodeURIComponent(segs[1]);
      const sid = params.get('s') || undefined;
      tab.center.replaceChildren(); tab.aside.replaceChildren();
      //  #4480 — 닫기: 스크립트가 연 창(크게 보기 새 탭 · 데스크톱 앱의 새 창 — window.opener 가 있다)만 닫는다. 그 밖(데스크톱 앱 **본 창**,
      //   주소를 직접 연 탭)에서 window.close() 를 부르면 데스크톱 앱 본 창은 «트레이로 숨기기» 가 되어 창이 통째로 사라졌다
      //   (2026-10-14 상민님 실측 — 채팅의 #/full 링크를 본 창에서 눌렀다). 그런 자리에서는 닫지 않고 **들어오기 전 화면**으로 돌아간다 —
      //   셸 안에서 왔으면(histPos > 0) 뒤로 가기, 이 화면으로 처음 열었으면 그 세션(없으면 첫 화면). 종전엔 늘 그 세션(없으면 첫 화면)으로
      //   바꿔서, 채팅 링크로 연 크게 보기를 닫으면 보던 세션이 아니라 첫 화면(새 세션 자리)이 떴다(2026-10-16 상민님 실측).
      const back = (): void => {
        //  세션 탭에서 열면 크게 보기는 새 탭에 선다(onHash) — 뒤로 가서 그 세션 탭이 켜지면 이 탭은 onActivate 가 닫는다.
        if (histPos > 0) { history.back(); return; }
        location.replace(location.pathname + location.search + (sid ? '#/s/' + encodeURIComponent(sid) : '#/'));
      };
      void openAppUi(appId, { title: params.get('t') || appId, sessionId: sid, page: params.get('page') || undefined,
        onClose: () => {
          if (!window.opener) { back(); return; }
          try { window.close(); } catch (_) { /* noop */ }
          window.setTimeout(() => { if (!window.closed) back(); }, 150);
        } });
    } else if (page === 'app-open' && segs[1]) {
      //  #/app-open/<앱>?v=<판>&next=<앱 안 경로>&state=<앞단 상태> — #4480 앱 주소에 **직접** 들어온 사람(링크 · 새 탭 · 홈 화면 바로가기)을
      //   앱 주소 앞단이 이리로 보낸다. 여기까지 왔다면 라이블리 로그인은 끝났다(아니면 게이트가 먼저 로그인시키고 같은 주소로 돌려보낸다).
      //   그 로그인으로 일회용 코드(top · 앞단 state 에 묶임)를 받아 앱 주소로 돌아간다 — 앞단이 그것을 앱 주소 쿠키로 바꾼다.
      //  ★ 경유 주소는 한 번 쓰고 끝이다(2026-10-14 상민님 실측, 사파리 — 라이블리를 열었는데 앱 주소의 «로그인을 마치지 못했습니다» 로
      //   넘어갔다. 되살린 탭이 이미 쓴 state 로 다시 열었다). 저장본에서는 빠지고(tabs.ts routeSticky), 방문 기록 · 자동 완성으로 다시 와도
      //   앞단이 붙인 exp 로 거른다 — 없으면(옛 주소) 곧바로, 지났으면 서버가 410 app_open_expired 로 알려 준다(서버 시계로 본다).
      //   그때는 앱으로 보내지 않고 이 탭을 닫아 되살린 화면에 선다 — 이 사람은 라이블리를 열려던 것이다.
      const appId = decodeURIComponent(segs[1]);
      const exp = Number(params.get('exp') || NaN);
      const leave = (): void => {
        //  다음 틱에 — 활성화 도중(부팅 activate → renderRoute)에 그 탭을 닫지 않는다.
        window.setTimeout(() => {
          if (seq !== tab.seq || !tabsApi || !tabsApi.tabs.includes(tab)) return;
          //  뒤로 가기로 경유 주소에 다시 오지 않게 주소에서 지운다(replaceState 는 hashchange 를 안 낸다).
          if (tabsApi.current() === tab) history.replaceState(null, '', location.pathname + location.search + '#/');
          tabsApi.close(tab);
        }, 0);
      };
      if (!(exp > 0)) { leave(); return; }
      tab.center.replaceChildren(el('div', { class: 'pn-empty' }, el('p', { class: 'pn-fine', text: '앱을 여는 중이에요…' })));
      tab.aside.replaceChildren();
      try {
        const r = await api('/api/ui/apps/' + encodeURIComponent(appId) + '/launch', { method: 'POST', body: JSON.stringify({
          mode: 'top', variant: params.get('v') === 'draft' ? 'draft' : 'pub', next: params.get('next') || '/', state: params.get('state') || '', exp }) }) as { url?: string };
        if (seq !== tab.seq) return;
        if (!r || typeof r.url !== 'string' || !/^https:\/\//.test(r.url)) throw new Error('앱 주소를 받지 못했습니다');
        location.replace(r.url);
      } catch (e: any) {
        if (seq !== tab.seq) return;
        if (e && e.body && e.body.code === 'app_open_expired') { leave(); return; }
        tab.center.replaceChildren(el('div', { class: 'pn-empty' }, el('b', { text: '앱을 열지 못했어요.' }),
          el('p', { class: 'pn-fine', say: String(e && e.message ? e.message : e) })));
      }
    } else if (page === 'app-grant' && segs[1]) {
      //  #/app-grant/<앱>?v=<판>&next=<앱 안 경로> — #4482 앱 주소를 맨몸(새 탭 · 폰 홈 화면)으로 연 사람이 그 앱의 도구를
      //   처음 쓸 때 «동의 필요»(/_lively/* 403 consent_required)를 받으면 SDK 가 이리 보낸다(라이블리 화면 안이면 그 자리 동의 창을 쓴다).
      //   동의 창을 띄우고, 끝나면 그 앱 주소의 그 자리로 돌려보낸다. 돌아갈 곳은 지금 워크스페이스의 그 앱 주소를 여기서 만든다(appGrantReturn —
      //   링크가 주는 주소는 받지 않는다 · 열린 리다이렉트 방지).
      //   이 탭은 저장하지 않는다(tabs.ts routeSticky) — 되살아나면 라이블리를 열었는데 동의 창이 뜨고 앱 주소로 넘어간다.
      //   #5050 &from=mcp — AI 대화창(라이블리 MCP 의 앱 선언 도구)이 준 동의 주소다. 돌아갈 앱 주소가 없다 — 동의만 받고 «대화창으로 돌아가» 를 말한다.
      const appId = decodeURIComponent(segs[1]);
      const fromMcp = params.get('from') === 'mcp';
      const me0 = (state.me || {}) as { app_domain?: string | null; workspace_registry?: { current?: string | null } };
      const back = fromMcp ? null : appGrantReturn(appId, params.get('v') === 'draft' ? 'draft' : 'pub', params.get('next'), me0.workspace_registry?.current, me0.app_domain);
      tab.center.replaceChildren(el('div', { class: 'pn-empty' }, el('p', { class: 'pn-fine', text: '앱 사용 동의를 확인하는 중이에요…' })));
      tab.aside.replaceChildren();
      const granted = await ensureAppGrant(appId).catch(() => false);
      if (seq !== tab.seq) return;
      if (granted && back) { location.replace(back); return; }
      const after = fromMcp
        ? (granted ? 'AI 대화창으로 돌아가 같은 도구를 다시 불러 달라고 하세요. 도구 목록을 새로 받으면 도구 설명도 보여요.' : '동의하지 않으면 AI 대화창에서 이 앱의 도구를 쓸 수 없어요. 이 주소를 다시 열면 다시 물어요.')
        : (granted ? '앱으로 돌아가 다시 해 보세요.' : '동의하지 않으면 이 앱이 표 · 앱 폴더를 읽고 쓸 수 없어요. 앱으로 돌아가면 다시 물어요.');
      tab.center.replaceChildren(el('div', { class: 'pn-empty' },
        el('b', { text: granted ? '동의했어요.' : '동의하지 않았어요.' }),
        el('p', { class: 'pn-fine', text: after }),
        ...(back ? [el('p', {}, el('a', { class: 'btn btn-sm', href: back, text: '앱으로 돌아가기' }))] : [])));
    } else if (isWikiListRoute(tab.route)) {
      //  #4233 컴퍼니 브레인이 지식 목록과 문서 덧창을 그린다.
      //   사이드바의 전체 문서 · 인덱스 · 분류 행은 주소만 바꾸고(#/knowledge?…) 여기로 온다. 레일 착지 #/app/knowledge 도 같은 화면.
      //   ⚠ #/app/<key> · CLASSIC_PAGES 갈래보다 **앞**이어야 한다 — 뒤에 두면 그 갈래가 먼저 클래식 액자를 세운다.
      //   문서 화면(#/k/<name>)·새 문서(#/knowledge/new)·검토 대기 같은 하위 화면은 종전대로 아래 클래식 갈래가 연다.
      const a = appByKey('knowledge');
      if (a) noteAppUse(a.key);
      void openAppScreen(tab.center, 'company-brain', shellFor(tab), () => seq === tab.seq);
      markActive('app:knowledge');
    } else if (page === 'app' && segs[1]) {
      // 구 브라우저 route를 저장한 탭/북마크는 새 browser AppPackage 인스턴스로 한 번 이관한다.
      if (segs[1] === 'web') {
        let url = 'https://www.google.com/';
        if (segs[2]) { try { url = decodeURIComponent(segs[2]); } catch { url = segs[2]; } }
        const instance = await createAppInstance('browser', { title: '웹 브라우저', state: { url } });
        const href = '#/i/' + encodeURIComponent(instance.id);
        tab.route = href;
        if (tabsApi?.current() === tab && location.hash !== href) { suppressHash++; location.replace(location.pathname + location.search + href); }
        tabsApi?.routed(tab);
        void renderRoute(tab);
        return;
      }
      const a = appByKey(segs[1]);
      //  native 앱은 액자에 실을 것이 없다 — 제 주소가 정본이다. 옛 링크·북마크가 `#/app/sources` 로 와도
      //   빈 액자를 세우지 않고 그리로 넘긴다(#2423).
      if (a && a.kind === 'native') {
        const to = '#/' + a.route + (segs.length > 2 ? '/' + segs.slice(2).join('/') : '') + (params.size ? '?' + params : '');
        tab.route = to;
        if (tabsApi?.current() === tab && location.hash !== to) { suppressHash++; location.replace(location.pathname + location.search + to); }
        tabsApi?.routed(tab); void renderRoute(tab, restored); return;
      }
      if (a) noteAppUse(a.key);   // 홈 한 줄이 읽는 '최근에 연 앱'(#1954)
      const rest = segs.slice(2).join('/');
      //  #4158 — [AI 세션] = **전체 세션 목록**을 셸이 직접 그린다(회의 #3977 «AI 세션 탭 = 전체 세션 풀스크린 조회»).
      //   종전엔 여기서 클래식 세션 관리를 액자에 실었다 — 홈과 다른 잣대로 목록을 세우고, 누르면 새 터미널 창을 열었다.
      //   레일 착지(sectionRoute)와 런치패드 「AI 세션」이 같은 이 주소로 온다. 클래식 화면(만들기 폼·노드·일괄 종료)은
      //   `#/terminal`(아래 CLASSIC_PAGES 갈래)로 그대로 열린다 — 목록 화면 발치의 링크가 그 문이다.
      //  ⚠ 판정은 주소 키 하나(isSessAllRoute) — 8초 결(syncShell)이 같은 자로 이 화면을 다시 그린다.
      // 브라우저 앱(#1829)은 우리 화면이 아니라 남의 웹이다 — iframe(appFrame)이 아니라 서피스로 띄운다.
      //  ⚠ 주소는 **한 세그먼트에 encodeURIComponent 로** 싣는다(`#/app/web/https%3A%2F%2Fexample.com`).
      //   raw 로 넣으면 안 된다 — parseRoute 가 '/' 로 쪼갠 뒤 filter(Boolean) 로 빈 조각을 버려서
      //   `https://x` 의 `//` 가 `/` 하나로 뭉개진다(`https:/x` = 못 여는 주소).
      if (isSessAllRoute(tab.route)) {
        paintSessAll(tab);
        markActive('app:terminal');
      } else if (a && a.kind === 'browser') {
        let url = a.home || '';
        if (segs[2]) { try { url = decodeURIComponent(segs[2]); } catch { url = segs[2]; } }
        const browser = browserSurface({ url, title: a.title });
        tab.center.replaceChildren(browser.root);
        tab.appView = browser;
        markActive('app:' + a.key);
      } else {
      const hash = (a ? a.route + (rest ? '/' + rest : '') : segs.slice(1).join('/')) + (params.size ? '?' + params : '');
      tab.center.replaceChildren(appFrame(hash, a ? a.title : segs[1], { onMove: (h) => frameMoved(tab, h) }));
      frameTabs.add(tab);
      markActive('app:' + (a ? a.key : ''));
      }
    } else if (CLASSIC_PAGES[page]) {
      const a = appByKey(CLASSIC_PAGES[page]);
      if (a) noteAppUse(a.key);
      // #2043 — 같은 앱의 액자가 이미 서 있으면 새로 싣지 않고 **안의 주소만** 바꾼다. 셸 사이드바의 폴더 · 리스트 렌즈가
      //  리스트마다 #/projects2/l/<id> 로 보내는데, 누를 때마다 클래식 앱을 처음부터 다시 띄우면 한 박자씩 멈춘다.
      //  액자 안 클래식 라우터는 hashchange 로 스코프를 다시 잡는다(projects/state.ts pjvSyncUrl 주석). 못 닿으면 종전대로 새로 싣는다.
      const cur = tab.center.querySelector<HTMLIFrameElement>('iframe.v2-frame');
      let reused = false;
      if (cur && a && cur.dataset.appKey === a.key && cur.contentWindow) {
        //  바꿔 쓴다(replace) — 셸의 주소가 이미 뒤로 갈 자리를 남겼다. 액자도 남기면 뒤로 가기를 두 번 눌러야 한다(#6933).
        try { const to = new URL(cur.contentWindow.location.href); to.hash = '#/' + raw; cur.contentWindow.location.replace(to.href); reused = true; } catch { reused = false; }
      }
      if (!reused) tab.center.replaceChildren(appFrame(raw, a ? a.title : page, { onMove: (h) => frameMoved(tab, h) }));
      frameTabs.add(tab);
      markActive('app:' + (a ? a.key : ''));
    } else {
      renderHome(tab.center, data, homeDraft(tab), homeDests(), welcomeResumeRow());
      tab.aside.replaceChildren();
    }
  } catch (e: any) {
    tab.center.replaceChildren(el('div', { class: 'v2-center' }, el('p', { class: 'v2-muted', say: '화면을 불러오지 못했습니다. ' + (e && e.message ? e.message : e) })));
  }
  if (tabsApi && tabsApi.active() === tab) applyTabChrome(tab);   // 액자 화면인지가 이제 정해졌다 — 고정 문서를 보일지 다시 맞춘다
  tabsApi?.routed(tab);
}

/** 액자 안에서 화면을 옮겼다(#6933). 수집 · 증류는 화면을 고르는 메뉴가 셸에 있으니 셸의 주소와 메뉴를 액자에 맞춘다.
 *  뒤로 갈 자리는 액자의 이동이 이미 남겼다 — 셸의 주소는 바꿔 쓰기만 한다. */
function frameMoved(tab: ShellTab, hash: string): void {
  if (tab.route === hash || !productLocation(hash) || ![tab.route, hash].some((r) => routeScreen(r) === 'context')) return;
  tab.route = hash;
  tabsApi?.routed(tab);
  if (tabsApi?.current() !== tab) return;
  history.replaceState(history.state, '', location.pathname + location.search + hash);
  applyTabChrome(tab);
  drawSide();
}

// ── 사이드바 ── (트리·필터·펼침은 web/v2/side.ts — 여기선 활성 표시·활성 키·열린 탭 목록만)
function markActive(key: string): void {
  if (!sideEl) return;
  let hit: HTMLElement | null = null;
  for (const a of Array.from(sideEl.querySelectorAll<HTMLElement>('[data-nav]'))) { const on = a.dataset.nav === key; a.classList.toggle('on', on); if (on && !hit) hit = a; }
  //  모바일 서랍이 닫혀 있을 땐 굴리지 않는다(#1777) — 화면 밖에 고정된 서랍을 향해 굴리면 문서 자체가 밀린다. 서랍을 열 때 mobile.ts 가 굴린다.
  if (hit && key !== 'home' && key !== 'liv' && !(mobile && mobile.isMobile() && !root!.classList.contains('m-side'))) hit.scrollIntoView({ block: 'nearest' });
}
function activeKey(): string {
  // 부작용 없는 조회 — 부팅 중(활성 탭 확정 전)의 drawSide 가 탭을 만들어 버리면 딥링크가 죽는다(실측).
  const t = tabsApi ? tabsApi.current() : null;
  return activeKeyOf(t ? t.route : location.hash);
}
/** 주소 하나가 갖는 활성 키 — activeKey() 는 '지금 탭'의 것을 묻고, 이 함수는 **아무 주소나** 묻는다.
 *  탭 크롬(applyTabChrome)은 그 탭의 주소로 물어야 한다: 부팅 중엔 tabsApi.current() 가 아직 그 탭이 아니다. */
//  #4632 — 판정은 lib/side-owner activeKeyOfRoute 한 벌(사이드바 주인 표와 같은 자리 · 실제 주소로 시험한다).
function activeKeyOf(route: string): string { return obImport && isWelcomeRoute(route) ? 'connect' : activeKeyOfRoute(route); }
// ── 좌측 사이드바는 **늘 있다**(원준 2026-08-20) ──────────────────────────────────
//  이력: 3차(2026-08-19)에 좌측 열을 걷고 떠다니는 알약으로 여닫게 했는데, 그 알약이 ⓐ 자리를 가리고
//  ⓑ 새로고침·상태에 따라 목록이 사라져 "왜 없어졌나"를 매번 되찾아야 했다(원준 신고). 목록은 셸의 뼈대다 —
//  숨길 수 있는 것으로 두면 숨겨진 상태가 기본이 된다. 그래서 **없앨 수 없고, 폭만 조절**한다.
//  · 닫기(×)·핀 고정·알약(stu-panel-fab)·그 자리 기억(stu_fab_pos)은 전부 제거했다.
//  · 패널 머리글도 뺐다 — 트리 자신이 이미 '프로젝트 · N'과 검색·필터를 머리에 두고 있어 두 겹이었다.
// ⚠ **패널 DOM 을 매번 새로 만들지 않는다**(원준 2026-08-21 "세션을 클릭할 때마다 팅팅 맨 위로 올라간다").
//  종전엔 drawSide 마다 `sideEl.replaceChildren(새 div)` 로 통째 교체했는데, 그러면 **옛 트리가 문서에서
//  떨어져 나가는 순간 그 scrollTop 이 0 이 된다.** side.ts 의 render() 는 `prevScroll = treeEl.scrollTop` 으로
//  스크롤을 이어받으려 하지만, 그 값을 읽을 때 옛 트리는 **이미 detach 된 뒤**라 늘 0 을 읽었다.
//  실측(라이브, 트리 높이 8405 · 창 266): 600 으로 내려 둔 스크롤이 20초 폴링 한 번에 **0** 으로 튀었다.
//  세션 클릭·이름 변경·보관(×)·폴링 — drawSide 를 부르는 모든 길에서 같은 일이 났다.
//  숙주(treeHost)를 **재사용**하면 옛 트리가 render() 안에서 교체될 때까지 붙어 있어 prevScroll 이 살아난다.
//  (불변식: 제자리 갱신은 스크롤을 옮기지 않는다 — [[inplace-update-must-not-move-scroll-1635]] ⓑ 와 같은 뿌리.)
let sideTreeHost: HTMLElement | null = null;

function projectIdForRoute(route: string): number {
  const { segs } = parseRoute(route);
  if (segs[0] === 'p') return Number(segs[1]) || 0;
  if (segs[0] === 's') {
    const id = decodeURIComponent(segs[1] || '');
    const s = findSess(id);
    //  목록에 있는 세션이면 그 값이 정본이다 — 0(프로젝트 없음)도 사실이므로 폴백으로 덮지 않는다.
    if (s) return s.projectId ? Number(s.projectId) : 0;
    return sessFallback(id).projectId;   // #2022 — 아직·영영 목록에 없는 세션은 서버가 아는 소속으로
  }
  if (segs[0] === 'app' && segs[1] === 'projects2' && segs[2] === 'p') return Number(segs[3]) || 0;
  if (segs[0] === 'projects2' && segs[1] === 'p') return Number(segs[2]) || 0;
  return 0;
}

/** 소속 프로젝트 — **이름 하나**. 스페이스 › 리스트 계층은 좁은 줄에서 뒤가 잘려 읽히지 않아 걷었다(#1954). */
function projectPath(id: number): { id: number; name: string } | null {
  if (!(id > 0)) return null;
  const p = data.projects.find((x) => Number(x.id) === id);
  return { id, name: (p && p.name) || `프로젝트 #${id}` };
}

/** 좌측 목록의 행 키 — 창·인스턴스·세션 중 무엇에서 왔든 **같은 대상이면 같은 한 행**으로 접힌다(#1883).
 *  #6123 — 세션 주소는 그 세션의 어느 이름(박스 id · 대화 uuid · 접힌 옛 박스 id)으로든 열린다. 주소의 id 를 그대로 키로 쓰면
 *   대화 uuid 로 연 창이 같은 세션의 실행 줄 옆에 **한 줄 더** 선다(2026-12-12 상민님 신고) — 그 세션 줄의 정본 id 로 접는다(lib/sess-find.ts). */
function sideRowKey(route: string): string {
  const { segs } = parseRoute(route);
  if (segs[0] === 's') return sessRowKey(decodeURIComponent(segs[1] || ''), findSess);
  if (segs[0] === 'i') return 'inst:' + decodeURIComponent(segs[1] || '');
  return 'route:' + routeKey(route);
}

/** 쓰다 만 지시의 한 줄 요약 — 줄바꿈은 접고 너무 길면 자른다(부제 한 줄에 들어가야 한다). */
function draftLine(draft?: string): string {
  const one = String(draft || '').replace(/\s+/g, ' ').trim();
  if (!one) return '';
  return '쓰다 만 지시 · ' + (one.length > 40 ? one.slice(0, 40) + '…' : one);
}

/** 좌측 목록에 **설 자격**을 정하는 규칙은 `web/lib/row-stands.ts` 한 자리에 있다 — 이 판정이 main.ts 안의
 *  조건문으로 살면서 같은 자리를 세 번 새게 했기 때문이다(그 머리말 참조). 여기서는 셸이 아는 것만 이어 준다:
 *  쓰다 만 지시가 있나 · 클래식 딥링크인가 · 그 인스턴스의 사실(렌더러·첫 주소·state). */
function standsHere(route: string, draft?: string): boolean {
  return rowStands(route, {
    hasDraft: !!draftLine(draft),
    isClassicPage: (p) => !!CLASSIC_PAGES[p],
    inst: (id) => instFacts(id),
  });
}

/** 인스턴스 레코드 → 판정에 필요한 사실 셋. 아직 못 읽었으면 null(= 안 세운다). */
function instFacts(id: string): InstFacts | null {
  const inst = id ? cachedAppInstance(id) : null;
  if (!inst) return null;
  return {
    renderer: inst.app?.system?.renderer ?? null,
    home: inst.app?.system?.home ?? null,
    state: (inst.state || null) as Record<string, unknown> | null,
  };
}

/** route 하나가 좌측에서 갖는 얼굴 — 이름·아이콘·부제·소속 프로젝트. `draft` 는 그 창에 쓰다 만 지시(#2037). */
function sideRowFace(route: string, draft?: string): Omit<SideInstance, 'id' | 'active'> {
  const { segs } = parseRoute(route);
  const page = segs[0] || '';
  const info = titleFor(route);
  //  ★ 줄이 **설** 프로젝트 — 위탁 워커는 소속이 아니라 시킨 세션의 프로젝트 아래에 선다(#4551). 화면을 여는 쪽
  //   (projectIdForRoute 를 쓰는 세션 화면 · 자료 폴더)은 소속 그대로다.
  const worker = page === 's' ? findSess(decodeURIComponent(segs[1] || '')) : undefined;
  const base = projectPath(worker && worker.task ? sideProjectId(worker) : projectIdForRoute(route));
  //  프로젝트 화면 자신은 제목이 곧 프로젝트명이다 — 둘째 줄에 이름을 되풀이하지 않고 조상 경로만 둔다.
  const selfProject = !!base && (page === 'app' ? segs[1] === 'projects2' : (page === 'projects2' || CLASSIC_PAGES[page] === 'projects2'));
  const project = base ? { ...base, self: selfProject } : null;
  const session = page === 's' ? findSess(decodeURIComponent(segs[1] || '')) : undefined;
  const livelyMode = session ? sessionLivelyMode(session.raw) : undefined;
  let icon: SideInstance['icon'] = 'app';
  let meta = '라이블리 앱';
  let ask: string | null = null;
  //  위탁 워커 줄(#4551) — 리브 그림 · «리브 작업 #N» · 둘째 줄이 누가 넘긴 일인지. 잣대는 lib/liv-work.
  let livTitle = '';
  let liv = false;
  //  쓰다 만 지시가 있으면 그 첫 줄이 부제다(#2037) — [새 작업] 창이 여럿이어도 '내가 뭘 쓰다 만 창'을 찾아간다.
  if (!page || page === 'dashboard') { icon = 'home'; meta = draftLine(draft) || '아직 시작하지 않은 작업'; }
  //  ⚠ 소속을 **모르는 것**과 **없는 것**은 다르다(#2022) — 목록에도 서버 정본에도 아직 못 닿은 세션
  //   (unresolved)에 '프로젝트 없음' 을 붙이면 화면이 거짓말을 한다. 그때는 소속 줄을 비운다.
  else if (page === 's' || page === 'p') {
    icon = 'chat'; meta = project ? '' : (info.unresolved ? 'AI 세션' : 'AI 세션 · ' + (livelyMode && livelyMode !== 'normal' ? unassignedSessionCopy(livelyMode).title : NO_PROJECT_NAME));
    //  둘째 줄 = 내가 마지막으로 시킨 말(#2016 6차, last-ask.ts) — 아직 모르면 null(행은 프로젝트명을 글자로 둔다).
    if (page === 's') {
      const s = findSess(decodeURIComponent(segs[1] || ''));
      if (s && s.task) { icon = 'liv'; ask = livWorkNote(s.task); livTitle = livWorkName(s.label, s.task); liv = isLooseLivWork(s); if (liv) meta = ''; }
      else if (s) {
        ask = lastAsk(s);
        //  앱빌딩 세션(#4632) — 말풍선 대신 망치 든 말풍선. 누르면 세션 화면이 아니라 앱빌더로 간다(openSideRow).
        if (isBuilderSession(s.label, project ? project.name : '')) { icon = 'buildsess'; meta = '앱빌딩 세션'; }
      }
    }
  }
  else if (page === 'inbox') { icon = 'inbox'; meta = '댓글·언급 · 리브의 답 · 앱 알림'; }
  else if (page === 'sources') { icon = 'src'; meta = '모아 둔 원본 자료'; }
  else if (page === 'taxonomy') { icon = 'tags'; meta = '분류와 묶음'; }
  else if (page === 'agents') { icon = 'agent'; meta = '목표를 맡은 에이전트'; }
  else if (page === 'agile') { icon = 'agile'; meta = '계획 · 스크럼 · 회고'; }
  else if (page === 'learn') { icon = 'learn'; meta = '시작하기 · 원리 · 설명서'; }
  else if (page === 'builder') { icon = 'builder'; meta = '내가 만든 앱 · 만들던 앱 · 새 앱'; }
  else if (page === 'connect') { icon = 'import'; meta = '가져오기'; }   // #6559 가져오기 그림 = import(앱 표 · 사이드바와 같은 그림)
  else if (page === 'automation') { icon = 'clock'; meta = '예약 · 항상 켜 두는 AI'; }
  else if (page === 'previews') { icon = 'preview'; meta = '반영하기 전 화면 띄워 보기'; }
  else if (page === 'passwords') { icon = 'lock'; meta = '사이트 로그인 · AI 가 값을 보지 않고 넣기'; }
  //  치워 둔 곳(#1851)은 클래식 지식 앱으로 접히므로(CLASSIC_PAGES) 여기서 먼저 가른다 — 아니면 '지식 트리…'가 붙는다.
  else if (page === 'archive') { icon = 'archive'; meta = '멈춘 세션 · 치운 세션'; }
  else if (page === 'trash') { icon = 'trash'; meta = '버린 세션과 프로젝트'; }
  else if (page === 'liv') { icon = 'liv'; meta = '워크스페이스 담당자'; }
  //  설치한 앱(#/i/<id>) — 런치패드와 같은 그림(glass-icon instanceSideIcon: 웹 브라우저 = 지구본, 화면이 있으면 liv, 없으면 term).
  //   인스턴스를 아직 못 받았으면 'app'(「앱」 그림)으로 둔다. 확인할 것(bell)은 정본 주소로 서서 여기 오지 않지만 오면 받은 편지함 그림이다.
  else if (page === 'i' && segs[1]) {
    const id = decodeURIComponent(segs[1]);
    const inst = cachedAppInstance(id) || appInstances.find((x) => x.id === id) || null;
    if (inst) icon = (registerAppIcon(inst.app.id, inst.app.icon) || instanceSideIcon(inst.app.id, hasAppScreen({ pages: inst.app.ui?.pages ?? [], server: inst.app.server }))) as SideInstance['icon'];   // #4769 선언한 그림이 있으면 그것
  }
  else {
    const appKey = page === 'app' ? segs[1] : CLASSIC_PAGES[page];
    const app = appByKey(appKey);
    if (app) { icon = app.icon; meta = app.desc; }
  }
  //  남의 세션이면 그 주인(#2026) — 이 목록의 세션 줄기(sideInstances ①)는 `!s.owned` 로 남의 것을 거르지만,
  //   **열어 둔 창**(③)은 소유자를 보지 않는다(보고 있는 화면이 목록에 없으면 그게 고장이므로). 그래서 한 번 열어 본
  //   남의 세션이 목록에 남는데 행에는 표식이 없어 "내가 만들지도 않은 게 왜 뜨지"가 됐다(상민님 2026-08-26).
  //   판정은 서버가 준 owned 를 그대로 쓴다 — 이름은 side 의 people 맵이 다듬으므로 여기선 폴백만 싣는다.
  const owner = ((): SideInstance['owner'] => {
    if (page !== 's' || !segs[1]) return null;
    const s = findSess(decodeURIComponent(segs[1]));
    if (!s || s.owned) return null;
    const id = String((s.raw && (s.raw.owner ?? s.raw.owner_id)) || '');
    return id ? { id, name: String((s.raw && s.raw.owner_name) || id) } : null;
  })();
  return { title: (!page || page === 'dashboard') ? '새 작업' : (livTitle || info.title), icon, state: info.state, meta, project, livelyMode, owner, ask, liv };
}

//  행 키 → 그 행을 여는 route · 그 행이 쥔 AppInstance. 활성화·닫기가 이 두 표로 되돌아간다.
const sideRowRoute = new Map<string, string>();
const sideRowInstance = new Map<string, string>();
const dismissBasis = new Map<string, string>();         // 행 키 → 치움 판정의 기준값(dismissKey) — × 와 put 이 같은 자를 쓴다

/** 지금 사람이 볼 일이 있는 상태 — 이 셋만 위 묶음으로 올라간다(#1954). */
const PRIORITY_ST: Record<string, { label: string; rank: number }> = {
  waiting: { label: '확인 필요', rank: 0 },   // 내 승인·선택을 기다린다
  error:   { label: '오류',      rank: 0 },   // #4783 — 비정상적으로 끝났다(꺼진 세션만) — 들여다봐야 한다
  done:    { label: '작업 완료', rank: 1 },   // 끝났는데 아직 안 봤다 — 들어가 보면 사라진다
  busy:    { label: '작업 중',   rank: 2 },   // 지금 돌고 있다
};
//  묶음 이름(지금 볼 것 · 고정)과 층은 hold-rules.ts 한 자리에 있다(#3856) — 카드 자리 규칙(side.ts)이 같은 값을 읽는다.

/**
 * 목록 안에서 **행이 스스로 움직이지 않게** 하는 자물쇠(#1954).
 *  돌고 있는 세션은 20초마다 lastSeen 이 갱신되므로, 그 값을 정렬에 그대로 쓰면 볼 때마다 순서가 뒤바뀐다
 *  (상민님 지적: "코덱스는 안 바뀌던데"). 그래서 정렬 키는 **그 행이 지금 묶음에 들어온 순간의 값**으로 얼린다.
 *  묶음이 바뀔 때만(상태가 변해 위로 올라가거나 날짜가 넘어갈 때) 다시 잰다 — 그때는 움직이는 게 맞다.
 */
/**
 * 목록에서 **치운 행**(#1954 상민님: "왜 어떤 건 닫을 수 있고 어떤 건 안 되냐").
 *  세션은 닫아도 박스에서 계속 돈다 — 그래서 × 의 뜻은 '끝내기'가 아니라 **'지금은 안 볼래'**다.
 *  치울 때의 상태를 함께 적어 두고, 그 상태가 바뀌면(작업 중 → 확인 필요·작업 완료) **다시 올라온다** —
 *  그게 이 목록이 하는 일이기 때문이다. 같은 상태로 계속 도는 동안엔 조용하다.
 *  ⚠ 종전엔 «기기별 습관» 이라 브라우저에만 뒀는데, 치움은 습관이 아니라 **결정**이다(#2460) —
 *   한 기기에서 치운 행이 다른 기기에선 그대로 서 있으면 같은 판단을 기기 수만큼 되풀이해야 한다.
 *   이제 서버가 정본이고 브라우저는 첫 페인트용 캐시다(shell-prefs.ts).
 */
const DISMISS_STORE = shellPrefStore('lively_v2_side_dismissed', 'map');   // 이름을 `*_KEY` 로 두지 않는다 — 위 apps.ts 주석과 같은 이유(gitleaks 오탐)
let dismissed: Record<string, string> = (() => {
  try { const v = JSON.parse(localStorage.getItem(DISMISS_STORE) || '{}'); return v && typeof v === 'object' ? v : {}; }
  catch { return {}; }
})();
/** 저장소 → 모듈 상태. 서버 정본이 캐시를 덮은 뒤 다시 읽는다(#2460 — side.ts readStores 와 같은 사정). */
function readDismissed(): void {
  try { const v = JSON.parse(localStorage.getItem(DISMISS_STORE) || '{}'); dismissed = v && typeof v === 'object' ? v : {}; }
  catch { dismissed = {}; }
}
//  #3857 — 옛 맵의 세션 키를 서버 정본으로 **한 번** 옮겼나(이 페이지에서). 옮긴 뒤의 저장은 세션 키를 싣지 않는다 —
//   옮기기 전에 떠 있던 다른 탭·기기가 옛 키를 되올려도 여기서 걸러진다. 옮기기 **전**엔 걸러내지 않는다(그러면 옮길 것을 잃는다).
let sessDismissMigrated = false;
function saveDismissed(): void {
  if (sessDismissMigrated) dismissed = withoutSessionKeys(dismissed);
  try { localStorage.setItem(DISMISS_STORE, JSON.stringify(dismissed)); } catch { /* 못 남겨도 이번 화면은 된다 */ }
  shellPrefsPush();   // #2460 — 치운 결정은 계정의 것이다(다른 기기에서도 치워져 있다)
}
/**
 * 옛 치움 맵의 세션 행을 서버 정본으로 옮긴다(#3857) — 멱등(sess-visibility.ts planDismissMigration).
 *  ⚠ 세션 목록을 **한 번이라도 받은 뒤**에만 돈다 — 목록 없이 돌면 모든 id 가 «지금 없는 세션» 으로 풀려 통째로 버려진다.
 *  실패하면 맵을 그대로 두고 다음 부팅에 다시 한다.
 */
async function migrateSessionDismissals(): Promise<void> {
  if (sessDismissMigrated || !sessTruthSeen) return;
  readDismissed();   // 부팅 동기가 캐시를 서버 정본으로 덮은 뒤의 값
  const plan = planDismissMigration(dismissed, (id) => { const s = findSess(id); return s ? s.id : null; });
  if (!plan.sessionIds.length && !plan.dropped.length) { sessDismissMigrated = true; return; }
  try {
    for (let i = 0; i < plan.sessionIds.length; i += 500) await dismissSessions(plan.sessionIds.slice(i, i + 500));
  } catch (e) { console.warn('[side] 치움 기록 옮기기 실패 — 다음 부팅에 다시 시도합니다', e); return; }
  //  #3887 — 옮기는 동안(await) 사람이 치운 행이 있을 수 있다 — 옮기기 전에 뜬 계획(plan.nextMap)으로 덮지 말고 **지금 맵**에서 세션 키만 뺀다.
  dismissed = withoutSessionKeys(dismissed);
  sessDismissMigrated = true;
  saveDismissed();
  //  #3870 — 옮기는 동안 떠 있던 읽기의 답(옮기기 전 사실)이 늦게 와서 이 줄들을 되세우지 않게 붙든다. 서버는 이미 받았다.
  if (plan.sessionIds.length) sideWrites.hold({ kind: 'dismiss', ids: plan.sessionIds, at: '' }, ['instances']).ack();
  overlayDismissHolds();
  drawSide();
}

/**
 * 치움 판정의 기준값 — **적을 때와 잴 때가 반드시 같은 자여야 한다**(#2110).
 *  세션의 stateKey 는 아홉 가지(session-status.ts SESS_STATES)인데 이 목록이 상태로 치는 건 점이 켜지는 셋뿐이다
 *  (PRIORITY_ST). 종전엔 × 가 **점으로 걸러진 값**(status.key ?? '')을 적어 두고, 판정은 **원본 stateKey** 와 견줬다 —
 *  그래서 점이 없는 상태(대기 중·오프라인·셸…)의 행은 `'' !== 'offline'` 이 되어 **× 를 눌러도 그 자리에 그대로 남았다**.
 *  실측(2026-08-26, 상민님 계정): 내 세션 284건 중 271건(95%)이 offline — 사실상 × 가 안 먹는 목록이었다.
 *  점이 없는 상태끼리 오가는 것은 '다시 볼 일이 생겼다'가 아니므로, 기준은 **점(우선상태)** 으로 통일한다.
 */
function dismissKey(stateKey?: string): string {
  return stateKey && PRIORITY_ST[stateKey] ? stateKey : '';
}

// ── '지금 보고 있다'를 서버에 찍는다 (#1954 3차) ──────────────────────────────────────────────
//  왜 화면이 찍나: '작업 완료(초록점)'의 열람 신호는 여태 tmux attach 하나뿐이었는데, 이 셸은 **탭 DOM 을 유지**해
//   세션 하나당 attach 가 탭 수명당 한 번이다(tabs.ts) — 그래서 이미 열어 둔 세션은 사이드바에서 다시 눌러도
//   attach 가 없어 초록점이 영영 안 꺼졌다(실측 2026-08-26: 붙어 있는 세션 5개의 last_attached 가 last_busy 보다
//   300~440초 뒤처진 채 고정). attach 는 '붙는 순간'의 도장이고 '보고 있다'는 지속 상태라, 보는 쪽이 직접 찍는다.
//  서버가 @box_last_seen 에 새기고, isUnreadDone(web/session-status.ts)이 attach 시각과 **둘 중 나중 것**을 본다.
//  실패는 삼킨다 — 못 찍은 최악의 결과는 '초록점이 좀 더 오래 켜져 있다'라, 보고 있는 화면을 방해할 이유가 없다.
const SEEN_EVERY_MS = 15_000;              // 보고 있는 동안의 갱신 주기 — 8초 틱에 편승하되 매 틱 POST 는 낭비다
const seenSentAt = new Map<string, number>();   // 세션 id → 마지막으로 도장을 보낸 시각(ms)
/** 지금 보고 있는 세션 — 활성 탭이 세션 화면이고 **창이 실제로 보일 때만**. 숨은 창은 보고 있는 게 아니다. */
function viewedSessionId(): string {
  const cur = tabsApi ? tabsApi.current() : null;
  if (!cur || document.hidden) return '';
  const k = routeKey(cur.route);
  if (!k.startsWith('s:')) return '';
  //  주소의 id 는 박스 id 일 수도, 중앙 기록 uuid 일 수도 있다(findSess 가 둘 다 받는다). 도장은 **살아 있는
  //  박스**에만 찍힌다 — 기록 화면을 읽는 건 tmux 옵션을 건드릴 일이 아니고, 애초에 초록점도 안 뜬다.
  const s = findSess(k.slice(2));
  //  #4783 — 꺼진 세션이라도 **안 본 결과가 남은 채 꺼졌으면**(작업 완료 점) 보고 있다는 도장을 찍는다 — 서버가 그 표시를 걷는다(/seen).
  //   안 찍으면 그 세션을 열어 봐도 초록점이 영영 안 꺼진다. 그 밖의 꺼진 세션은 종전대로 안 찍는다(tmux 옵션을 건드릴 일이 없다).
  if (s && s.live && !s.alive && s.stopDot === 'done') return s.id;
  //  #4996 — 이 탭이 방금 같은 id 로 되살렸으면 목록이 아직 «중단됨» 이어도 산 세션이다(session-chat revivedHere). 목록을 기다리면
  //   8~16초 도장이 안 나가, 그새 들어온 사람이 «아무도 안 본다» 로 판정해 같은 터미널에 붙는다(매니지드 실측).
  if (s && s.live && !s.alive && cur.chat && cur.chat.id === s.id && cur.chat.revivedHere?.()) return s.id;
  return s && s.live && s.alive ? s.id : '';
}
//  #3870 — 얼굴 줄에 **내 자리를 둔 세션**. 다른 화면으로 옮기면 그 자리를 곧바로 걷는다(아래 leaveViewed).
//   종전엔 떠나도 서버의 TTL(45초)이 지나야 남의 화면에서 내 얼굴이 사라졌다.
let viewingSid = '';
/** 이 세션 화면을 떠났다 — 서버가 남은 사람들에게 새 얼굴 줄을 민다. 실패는 삼킨다(TTL 이 늦게라도 걷는다). */
function leaveViewed(sid: string, keepalive = false): void {
  forgetHeard(sid);   // #4996 — 떠난 뒤엔 밀어 주는 얼굴 줄을 못 받는다 — 다시 올 땐 첫 도장 응답으로 판정한다
  seenSentAt.delete(sid);   // 곧 돌아오면 15초를 기다리지 않고 바로 다시 도장을 찍는다(돌아온 것도 곧바로 보이게)
  //  #4876 — 떠난 때를 이 브라우저에 적어 둔다. 곁칸 «콘솔» 이 «다녀온 사이» 의 기준으로 읽는다(서버엔 사람별 열람 시각이 없다 — #4783).
  try { writeLeftAt(localStorage, sid, Date.now()); } catch { /* 저장이 막힌 브라우저 */ }
  void api(`/api/ui/terminal/sessions/${encodeURIComponent(sid)}/leave`, Object.assign({ method: 'POST', body: '{}' }, keepalive ? { keepalive: true } : {}))
    .catch(() => { /* 비치명 */ });
}
function markViewedSessionSeen(force = false): void {
  //  ⚠ 창이 숨은 것은 떠난 것이 아니다(다른 앱을 잠깐 본다) — 도장만 멎고 자리는 서버 TTL 이 늦게 걷는다.
  if (document.hidden) return;
  const sid = viewedSessionId();
  if (viewingSid && viewingSid !== sid) leaveViewed(viewingSid);
  viewingSid = sid;
  if (!sid) return;
  const now = Date.now();
  //  force(#4996) — 터미널 ↔ 대화로 보기가 바뀌었다. 다음 도장(≤15초)까지 남이 옛 값으로 판정하지 않게 곧바로 찍는다.
  if (!force && now - (seenSentAt.get(sid) || 0) < SEEN_EVERY_MS) return;
  seenSentAt.set(sid, now);
  // #2116 — 도장의 응답이 곧 '지금 이 세션을 보고 있는 사람'이다. presence 를 위한 폴링을 따로 두지 않는다.
  //  #4996 — 이 화면으로 터미널을 보고 있나 · 손길이 있나를 싣는다(다음에 들어오는 사람이 대화창으로 비켜 설지의 재료 — session-chat.ts yieldTerm).
  //   붙은 화면이 아직 다른 세션 것이면(주소가 막 바뀌었다) 싣지 않는다 — 서버는 그 사람의 값을 그대로 둔다.
  const tab = tabsApi?.current();
  const chat = tab && tab.chat && tab.chat.id === sid ? tab.chat : null;
  const body = chat && chat.viewMode ? { view: chat.viewMode(), active: activeNow() } : {};
  void api(`/api/ui/terminal/sessions/${encodeURIComponent(sid)}/seen`, { method: 'POST', body: JSON.stringify(body) })
    .then((r: any) => setViewers(sid, r && r.viewers))
    .catch(() => { seenSentAt.delete(sid); });   // 못 찍었으면 다음 틱에 다시 시도한다
}

/**
 * 한 번 「지금 볼 것」에 선 행의 **자리**를 붙든다 (#1954 2차 · #2534).
 *
 * ★ **올라가는 움직임은 즉시, 내려가는 움직임은 «확인하고 나왔을 때»** (#3856 — 규칙 본문은 hold-rules.ts).
 *  side.ts 축 머리말이 *"위로 올라가고 펴지는 쪽은 즉시, 아래로 내려가고 접히는 쪽은 안 볼 때"* 라고 적어 둔
 *  그 원칙인데, 종전엔 **자물쇠가 하나뿐**이라(활성 행 하나) 실현된 적이 없었다: 활성이 옮겨 가는 순간 직전
 *  행이 자리를 놓았다. 시간축에서는 그 행 하나가 내려갈 뿐이라 눈에 덜 띄었는데, 프로젝트 축(#2033)에서는
 *  그 행이 **카드의 자리를 정하는 첫 행**이라 딸린 세션 전부를 데리고 카드가 통째로 이사했다
 *  (원준 2026-09-02 *"세션에 물어본 질문이 끝나서 그런지 중간중간 튄다"* — 그 직감이 맞았다).
 *
 *  그래서 자물쇠를 **행마다** 준다(#2534). 놓는 때는 둘이다:
 *   ① 가라앉았고 · 올라간 뒤 열어 봤고 · 지금 안 보고 있고 · 그걸 관측으로 알 때(#3856 — 상민님 원안의 복원).
 *     `301d8234` 는 ①을 통째로 지워 «확인하고 나와도 아무것도 안 내려가는» 목록을 만들었다. 그때 막으려던 튐의
 *     진짜 원인은 «카드에 자물쇠가 없다» 였으므로, 이제 카드에도 같은 자물쇠를 준다(side.ts projGroups).
 *   ② 그 행이 목록에서 빠질 때(× 로 치웠거나, 끝나서 오늘 목록을 떠났거나, 새로 고쳤을 때).
 *  점은 지금 사실대로 꺼지고 자리만 남으므로, 「무엇이 나를 기다리나」는 점이 계속 정확히 답한다.
 *
 *  ⚠ 점(상태)까지 얼리면 안 된다 — 초록점은 누르는 즉시 꺼져야 한다. 그게 '봤다'의 뜻이고, 사람이 클릭으로
 *   기대하는 유일한 반응이다. 얼리는 것은 **묶음·순위**뿐이다.
 */
const holds = new Map<string, RowHold>();

const orderPin = new Map<string, { group: string; at: number }>();
function pinnedAt(key: string, group: string, at: number): number {
  const had = orderPin.get(key);
  if (had && had.group === group) return had.at;
  orderPin.set(key, { group, at });
  return at;
}

/**
 * 좌측 목록의 정본(#1883 · #1780 v2.2 §2.2·§2.3) + 묶음·순서 규칙(#1954).
 *  **창(탭)이 아니라 살아 있는 것**을 센다 — 탭은 AppWindow 일 뿐이고 인스턴스는 창 없이도 산다(1:0..1).
 *  세 줄기를 한 목록으로 접는다:
 *   ① 돌고 있는 내 세션 — 이 브라우저에서 안 열었어도 박스에서 돌고 있으면 내 앱이다.
 *   ② 세션이 아닌 활성 인스턴스 — 창을 닫아도 서버에 살아 있다.
 *   ③ 지금 열려 있는 창 — 홈·확인할 것처럼 인스턴스가 없는 화면도 보고 있는 동안은 목록에 있어야 한다.
 *  끝난 세션의 인스턴스는 세우지 않는다(창이 붙어 있으면 ③이 세운다) — 아니면 지난 세션이 목록을 덮는다.
 *  묶음: 사람이 볼 일 있는 것(작업 중·확인 필요·완료 미확인)이 맨 위, 나머지는 마지막 작업 날짜별로.
 */
/** 정본 주소를 갖는 단일 인스턴스 빌트인 — 좌측 목록에서 인스턴스 행과 창 행이 한 줄로 접힌다(#2423). */
const CANON_ROUTE_APP: Record<string, string> = { sources: '#/sources', taxonomy: '#/taxonomy', learn: '#/learn', builder: '#/builder', 'agent-record': '#/agents', agile: '#/agile', automation: '#/automation', previews: '#/previews' };

/**
 * ③(열린 창)이 세우려는 화면을 **서버가 아직 아는가** (#2460).
 *
 * ③ 의 `force` 는 «보고 있는 화면이 목록에 없으면 그게 고장이다» 라는 옳은 규칙인데, 서버 데이터를
 *  아예 안 보기 때문에 **낡은 탭이 영원히 행을 세우는** 부작용이 있었다 — 지운 세션, 남이 회수해 간 세션,
 *  다른 계정에서 열어 둔 것(브라우저 기억은 사람을 안 가렸다, lib/local-owner.ts). 목록의 정본은
 *  살아 있는 것인데(#1883) 창 하나가 그 판정을 통째로 우회했다.
 *
 * 그래서 **세션·인스턴스를 가리키는 창만** 대조한다:
 *  · 지금 보고 있는 탭은 대조하지 않는다(호출부 가드) — 그 규칙이 원래 지키려던 것이 그 한 줄이다.
 *  · 그 축의 정본을 아직 못 받았으면 통과시킨다(콜드 스타트에 멀쩡한 행이 깜빡이지 않게).
 *  · 홈·확인할 것처럼 **가리킬 서버 객체가 없는 화면**은 그대로 선다 — 대조할 대상 자체가 없다.
 */
function tabTargetAlive(route: string): boolean {
  const k = routeKey(route);
  //  #3870 — **휴지통에 있는 세션은 «없는 대상» 이다.** ①(내 세션)은 버린 세션을 안 세우는데 여기는 «찾아지나» 만 봐서,
  //   한 번이라도 열어 본 세션(탭 줄을 안 그리므로 안 보이는 창이 남는다)은 휴지통으로 보내도 줄이 그대로 섰다(매니지드 실측:
  //   기록만 남은 세션을 열었다 홈으로 돌아와 휴지통으로 보냄 → 30초 뒤에도 줄이 있음). 착지 후보(canLand)에서도 빠진다.
  if (k.startsWith('s:')) { const s = findSess(k.slice(2)); return !sessTruthSeen || (!!s && !isTrashedSess(s)); }
  if (k.startsWith('i:')) { const id = k.slice(2); return !instTruthSeen || appInstances.some((x) => x.id === id); }
  //  #4480 크게 보기 탭은 지나가는 자리 — 착지 후보가 아니다(남은 탭이 «가장 최근에 보던 창» 으로 뽑혀 닫은 앱 화면이 되살아나지 않게).
  if (isFullRoute(route)) return false;
  return true;
}

/**
 * 홈 목록의 **보임 축 재료**(#3855) — 내 active 세션 인스턴스(«목록에 둠») · 내가 치운 세션 · '오늘 일감' 의 시작.
 *  인스턴스 정본을 아직 한 번도 못 받았으면 «목록에 둠» 도 «치움» 도 모른다 — 그 판엔 둘 다 비워 종전 규칙만 쓴다.
 *  #4158 — 홈(sideInstances ①)과 [AI 세션] 전체 목록(paintSessAll)이 **이 한 자리**에서 재료를 받는다. 따로 모으면
 *   한쪽만 고쳐질 때 두 화면이 같은 세션을 다르게 말한다(«홈엔 없는데 목록엔 홈에 있다고 나온다»).
 */
function homeVisFacts(now: number): { kept: Set<string>; gone: Set<string>; dayStart: number } {
  const kept = instTruthSeen ? keptSessionRefs(appInstances) : new Set<string>();
  const gone = instTruthSeen ? dismissedSess : new Set<string>();
  //  ⚠ 달력 자정이 아니라 '오늘 일감의 시작'(lib/sess-fold workDayStart) — sideInstances ① 머리말.
  const dayStart = workDayStart(now);
  return { kept, gone, dayStart };
}
/** 내 세션 하나가 홈 목록에서 어디 있나 — **세션의 모든 이름으로**(박스 id · 대화 uuid · 되살리기 전 옛 박스 id) 잰다. */
function homeRowVerdict(s: Sess, f: { kept: Set<string>; gone: Set<string>; dayStart: number }): SessRowVerdict {
  const { kept, gone, dayStart } = f;
  return sessRowVerdict({ ids: [s.id, s.logId || '', ...(s.altIds || [])], live: (s.live && s.alive) || needsReply(s), lastSeen: s.lastSeen || 0, dayStart, kept, dismissed: gone });
}

function sideInstances(): SideInstance[] {
  const activeTab = tabsApi ? tabsApi.current() : null;
  const activeKey = activeTab ? sideRowKey(activeTab.route) : '';
  const now = Date.now();
  //  ⚠ 자물쇠 씨앗을 여기서 뜨지 않는다 — 자물쇠가 **행마다**라 이미 지난 판에 걸려 있다(holds 머리말).
  //   종전엔 자리가 하나뿐이라 '누르기 직전 어디였나'를 lastSideRows 에서 되찾아야 했다.
  sideRowRoute.clear(); sideRowInstance.clear(); dismissBasis.clear();
  //  중계가 못 본 판의 세션(#869 observed:false) — «모름» 으로 자리를 옮기지 않게 자리 규칙에 알린다(#3856).
  const unobserved = new Set<string>();
  // #7082 — 보기만 한 자동 작업과 기록은 열린 탭·초대 경로로도 다시 세우지 않는다.
  const hiddenRows = new Set<string>();
  const pendingRows = new Set<string>();
  for (const s of data.sessions) {
    if (s.raw && s.raw.observed === false) unobserved.add('sess:' + s.id);
    if (hiddenFromHome(s)) hiddenRows.add('sess:' + s.id);
    if (s.pendingAsk) pendingRows.add('sess:' + s.id);
  }
  interface Row extends SideInstance { at: number; rank: number }
  const rows = new Map<string, Row>();
  const put = (key: string, route: string, at: number, stateKey?: string, force?: boolean, draft?: string, past?: boolean, invited?: boolean, hosting?: boolean): void => {
    //  #4135(원준 2026-10-04) — 앱 인스턴스 행은 홈 사이드바의 대상이 아니다. 고정·열린 창·치움 판정보다 먼저 뺀다.
    if (homeRowExcluded(route)) return;
    // 열린 탭과 고정 항목도 도우미를 다시 세우지 않는다.
    if (key.startsWith('sess:') && isHelperSession(key.slice(5))) return;
    if (hiddenRows.has(key) && !isAppPinned(key)) return;   // #6832 — 줄기마다 거르지 않고 여기 한 곳에서 막는다(보고 있는 창도 같다)
    // 요청이 남아 있으면 초대·고정·열린 탭에서도 응답 대기로 표시한다.
    if (pendingRows.has(key)) { stateKey = 'waiting'; past = false; }
    const prev = rows.get(key);
    //  기준값은 **그 행을 처음 세우는 줄기**(세션이면 ①)가 든 원본 stateKey 에서 뜬다. ③은 prev 의 것을 잇는다 —
    //   ③이 넘기는 stateKey 는 이미 그려진 status.key(표시용 가공을 거친 값)라, 여기서 다시 뜨면 자가 어긋난다.
    const basis = prev ? (dismissBasis.get(key) || '') : dismissKey(stateKey);
    if (!prev) dismissBasis.set(key, basis);   // 아래 return 보다 먼저 — 치워진 행도 × 가 다시 읽을 수 있어야 한다
    //  치운 행은 **그 상태 그대로인 동안** 숨는다. 창이 열려 있으면(force) 늘 보인다 — 보고 있는 화면이 목록에 없으면 그게 고장이다.
    //  #3857 — **세션 행은 이 맵을 안 본다.** 세션의 치움은 서버 정본(org_app_instance 사유 user)이 ① 에서 이미 가렸고,
    //   «치울 때 상태 그대로인 동안만 숨긴다» 는 이 맵의 뜻이 바로 «상태가 바뀌면 치운 세션이 저절로 되살아난다» 였다.
    if (!force && !prev && !key.startsWith('sess:') && dismissed[key] !== undefined && dismissed[key] === basis) return;
    //  ★ 목록에 서는 기준은 «열려 있나» 가 아니라 **«두고 온 게 있나»** 다(rowStands 머리말).
    //   ⚠ `force`(창이 열려 있다)를 보지 않는다 — 그게 바로 갈아 끼우는 그 기준이다.
    //   ⚠⚠ **보고 있는 화면(activeKey)도 예외가 아니다**(원준 2026-09-10 3차). 종전엔 예외로 뒀는데,
    //    그래서 레일 [홈]을 누를 때마다 빈 「새 작업」이 목록에 되살아났다 — 지금 눈앞에 있는 빈 화면을
    //    «돌아갈 곳»으로 적어 두는 건 뜻이 없다. 그 예외의 원래 사유(#2460 «보고 있는 화면이 목록에 없으면
    //    고장이다»)는 **세션** 얘기였고, 세션은 rowStands 가 무조건 세우므로 그 보장은 그대로다.
    //   남는 예외는 하나 — **사람이 고정한 것**(사람의 결정은 자동 규칙을 언제나 이긴다, appPinnedKeys).
    if (!prev && !isAppPinned(key) && !standsHere(route, draft)) return;
    sideRowRoute.set(key, route);
    let sk = stateKey;
    //  ★ **보고 있는 세션은 '안 본 완료'가 아니다** — 초록점은 누르는 즉시 꺼진다(#1954 3차).
    //   서버 판정(isUnreadDone)은 열람 도장이 왕복해야 따라오므로 8초 틱만큼 늦다. 사람이 클릭에 기대하는 건
    //   즉답이라, 보고 있는 동안엔 화면이 먼저 끈다(도장은 markViewedSessionSeen 이 서버에 찍어 나간 뒤에도 유지한다).
    //   ⚠ 작업 중·확인 필요는 끄지 않는다 — 그건 '아직 안 봤다'가 아니라 **지금 벌어지고 있는 일**이다.
    if (key === activeKey && sk === 'done') sk = '';
    const st = sk ? PRIORITY_ST[sk] : undefined;
    const rawAt = Math.max(at, prev ? prev.at : 0);
    //  고정한 것은 상태·날짜와 무관하게 맨 위 제 묶음에 선다 — 사람이 고른 자리를 자동 규칙이 흔들지 않는다.
    const pin = isAppPinned(key);
    //  #3870 — 초대받은 세션(①″)은 「고정」 다음 자기 층에 선다(lib/invited-up). 상태 점은 그대로 단다 — 자리만 그 층이다.
    //  #3870(2026-10-17) — 초대한 세션(①‴)도 「초대받은 세션」 바로 아래 자기 층. ① 보다 먼저 세워야 자리가 이 층이 된다(prev 가 자리를 잇는다).
    let group = pin ? PINNED_GROUP : invited ? INVITED_GROUP : hosting ? HOSTING_GROUP : st ? PRIORITY_GROUP : dayGroup(rawAt, now);
    let rank = st ? st.rank : QUIET_RANK;
    //  ★ 자리 — 위로는 즉시, 「지금 볼 것」에서 내려가는 것은 가라앉았고 · 올라간 뒤 열어 봤고 · 지금 안 보고 있고 ·
    //   그걸 관측으로 알 때만(holds 머리말 · hold-rules.ts stepRowHold). 점이 꺼지는 것과는 별개다.
    //  ⚠ 같은 판의 두 번째 줄기(③ 열린 창)는 첫 줄기가 정한 자리를 **잇기만** 한다 — 한 판에 자물쇠를 두 번 돌리면
    //   «봤다»·해제가 겹쳐 적히고, ③ 이 넘기는 stateKey 는 점을 끈 표시값이라 원본 판정(hot)의 재료가 못 된다.
    if (prev) { group = prev.group || group; rank = prev.rank; }
    //  초대 층의 줄은 「지금 볼 것」 자물쇠를 안 돈다 — 그 층이 이미 위다(돌리면 자물쇠가 그 줄을 「지금 볼 것」 으로 끌어간다).
    else if ((invited || hosting) && !pin) holds.delete(key);
    else {
      const step = stepRowHold(holds.get(key), {
        group, rank, pinned: pin, viewing: key === activeKey, known: !unobserved.has(key),
        //  원본 상태 — 보고 있어서 점을 끈 '작업 완료' 도 아직 가라앉은 게 아니다(해제 조건 a).
        hot: !!(stateKey && PRIORITY_ST[stateKey]),
      });
      if (step.hold) holds.set(key, step.hold); else holds.delete(key);
      group = step.group; rank = step.rank;
    }
    rows.set(key, { ...sideRowFace(route, draft), id: key, active: key === activeKey, pinned: pin, invited: !!(invited || prev?.invited), hosting: !!(hosting || prev?.hosting),
      status: st ? { key: sk!, label: st.label } : null,
      //  지난 세션 표식은 **①이 세운 것만 믿는다** — ③(열린 창)은 그 행이 세션인지도 모르고 넘기지 않으므로,
      //   여기서 prev 의 것을 잇지 않으면 창을 연 순간 표식이 지워진다(#2208).
      past: past ?? prev?.past,
      group, rank, at: pinnedAt(key, group, rawAt) });
  };

  //  #3855 — 세션 행의 보임 축 재료를 한 번 모은다(행마다 훑지 않게). 인스턴스 정본을 아직 한 번도 못 받았으면
  //   «목록에 둠» 도 «치움» 도 모른다 — 그 판엔 둘 다 비워 종전 규칙만 쓴다(모르는 것을 지어내지 않는다).
  //  #4158 — 모으기와 판정은 homeVisFacts · homeRowVerdict 한 자리다. [AI 세션] 전체 목록(sess-all-screen.ts)이
  //   «이 세션이 홈에 서 있나 · 치웠나» 를 **같은 함수**로 잰다(회의 #3977 «AI 세션 탭과 홈 사이드바는 한 로직으로»).
  const facts = homeVisFacts(now);
  const { kept, gone } = facts;
  //  ①‴ **초대한 세션**(#3870, 원준 2026-10-17 «초대받은 세션 그 바로 아래에 초대한 세션도») — 내 세션인데 남을 초대한 것은
  //   같은 토글이 켜져 있으면 「초대한 세션」 층에 선다. 서는 잣대는 초대받은 층과 같다(invitedRowStands — 도는 것 + 최근 7일 · 치운 것 제외).
  //   ⚠ ① 보다 **먼저** 세운다 — put 은 같은 줄을 두 번째 세울 때 첫 자리(group)를 잇는다. ① 이 먼저 날짜 묶음에 세우면 이 층에 못 온다.
  if (sideInvitedUp()) {
    for (const s of data.sessions) {
      if (!s.owned || isTrashedSess(s) || !isHostingSess(s)) continue;
      const liveNow = s.live && s.alive;
      const hostVerdict = sessRowVerdict({ ids: [s.id, s.logId || '', ...(s.altIds || [])], live: false, lastSeen: 0, dayStart: 0, kept, dismissed: gone });
      const dismissedNow = hostVerdict === 'dismissed';
      if (!invitedRowStands({ live: liveNow || needsReply(s), lastSeen: s.lastSeen || 0, now, dismissed: dismissedNow })) continue;
      put('sess:' + s.id, '#/s/' + encodeURIComponent(s.id), s.lastSeen || 0, liveNow ? s.stateKey : (s.stopDot || ''), false, undefined, !liveNow && s.stopPast !== false, false, true);
    }
  }
  for (const s of data.sessions) {                                   // ① 내 세션 — 목록에 둔 것 + 도는 것 + 오늘 쓴 것
    if (!s.owned || isTrashedSess(s)) continue;
    const verdict = homeRowVerdict(s, facts);
    const liveNow = s.live && s.alive;
    //  ★ 종전엔 도는 것만 세웠다. 그래서 오늘 쓰고 끝낸 세션이 목록에서 통째로 빠졌다 —
    //   실측(2026-08-27, 상민님 계정): 오늘 활동한 내 세션 16건 중 **5건만** 섰고 나머지 11건(offline·종료)은
    //   어디에도 없었다. 사람 눈엔 "오늘 쓴 게 왜 안 보이지"다.
    //  ⚠ 그렇다고 지난 세션을 **전부** 세우지는 않는다(내 세션 320건 중 314건이 그 부류다) — 그건 목록이 아니라
    //   명부고, [AI 세션] 구역이 이미 하는 일이다. 홈은 '오늘 붙들고 있는 것'이라 **오늘 것까지만** 받는다.
    //  ⚠ 자르는 자는 **달력 자정이 아니라** '오늘 일감의 시작'이다(lib/sess-fold workDayStart). 자정으로 자르면
    //   새벽에 일하는 사람의 목록이 통째로 빈다 — 원준 2026-09-05 01:20 실측: 그 시각 그 사람의 멈춘 세션이 홈
    //   목록에 **0줄**이었고, 찾던 세션은 최신에서 2번째였다("폴더를 펼쳐도 그 안에서 안 보였다"). 낮에는 자정과 같다.
    //  ★ #3855 — 위 규칙(도는 것 + 오늘 것)은 이제 **화면에서 한 번도 안 연 세션에만** 쓴다. 먼저 «내가 치웠나» 를 본다
    //   (sess-visibility.ts 머리말): 목록에 둔 세션은 회수로 멈췄어도·어제 것이어도 서고, 치운 세션은 상태가 바뀌어도
    //   안 선다. 종전엔 사람이 안 닫은 사실(org_app_instance active)이 서버에 있는데도 여기서 날짜로 잘려 아침마다 사라졌다.
    if (!verdictStands(verdict)) continue;
    //  지난 세션엔 상태 점을 주지 않는다 — 점은 '지금 벌어지는 일'을 말하는 자리다(#1954 §4).
    //   구분은 영역이 아니라 행이 진다(past → .v2-app-inst--past, 원준 지시 2026-08-27).
    //  ★ #4783 — 다만 «지난 세션» 은 **사람이 끝낸 것**이다(상민님 2026-10-16). 시스템이 끈 세션(하네스 종료 규칙 — 일이 끝나고 안 보면
    //   3분 뒤 끈다)은 끄기 직전 모습 그대로 서고(답을 기다리던 것은 확인 필요, 안 본 결과는 작업 완료), 고장으로 끝난 것은 «오류» 점이 선다.
    //   그 둘은 흐리지도 접지도 않는다. 사유를 모르는 판(이 기록 전에 끝난 옛 판 · 끝을 보고하지 않는 판)도 접지 않는다 — 점 없는 보통 줄
    //   (상민님 2026-10-16 «점없는 보통줄로» · views.ts stopDot·stopPast).
    put('sess:' + s.id, '#/s/' + encodeURIComponent(s.id), s.lastSeen || 0,   // lastSeen 은 ms(views.ts)
      liveNow ? s.stateKey : (s.stopDot || ''), false, undefined, !liveNow && s.stopPast !== false);
  }
  //  ①′ **고정한 세션은 끝나도 남는다**(원준 2026-08-27 "지난 세션 되면 핀까지 날려버리는 거야?"). 머리말의 "끝난 세션은
  //   세우지 않는다"는 지난 세션이 목록을 덮지 않게 하려는 규칙이고, 압정은 사람이 "이건 계속 여기 두라"고 고른 자리다 —
  //   끝났다고 자동 규칙이 걷어 가면 고정의 뜻이 없다. 종전엔 압정 표식(localStorage)은 남는데 **행이 사라져** 사람 눈엔
  //   핀이 빠진 것으로 보였다. 목록에 아직 있는 세션(복원 가능·기록 행 — findSess 가 logId 도 본다)만 세운다.
  //  ①″ **초대받은 세션**(#3870, 원준 2026-10-14) — 머리글 토글이 켜져 있으면 「초대받은 세션」 층에 선다(lib/invited-up 머리말).
  //   도는 것 + 최근 7일 안에 움직인 것. 내가 치운 것은 안 선다(내 세션과 같은 치움 정본). 끄면 종전대로 열린 창(③)만 선다.
  if (sideInvitedUp()) {
    for (const s of data.sessions) {
      if (s.owned || isTrashedSess(s) || !isInvitedSess(s)) continue;
      const liveNow = s.live && s.alive;
      const dismissedNow = sessRowVerdict({ ids: [s.id, s.logId || '', ...(s.altIds || [])], live: false, lastSeen: 0, dayStart: 0, kept, dismissed: gone }) === 'dismissed';
      if (!invitedRowStands({ live: liveNow || needsReply(s), lastSeen: s.lastSeen || 0, now, dismissed: dismissedNow })) continue;
      put('sess:' + s.id, '#/s/' + encodeURIComponent(s.id), s.lastSeen || 0, liveNow ? s.stateKey : (s.stopDot || ''), false, undefined, !liveNow && s.stopPast !== false, true);   // #4783 — ① 과 같은 규칙
    }
  }
  for (const key of appPinnedKeys()) {
    if (!key.startsWith('sess:') || rows.has(key)) continue;
    const s = findSess(key.slice(5));
    if (!s || isTrashedSess(s)) continue;
    //  #3857 — 압정이 남아 있어도 **치운 세션은 안 세운다**(다른 기기에서 치웠을 수 있다). 치움이 더 나중의 결정이다.
    if (sessRowVerdict({ ids: [s.id, s.logId || '', ...(s.altIds || [])], live: false, lastSeen: 0, dayStart: 0, kept, dismissed: gone }) === 'dismissed') continue;
    put(key, '#/s/' + encodeURIComponent(s.id), s.lastSeen || 0, s.stateKey);
  }
  for (const inst of appInstances) {                                 // ② 세션 아닌 활성 인스턴스
    if (inst.status !== 'active') continue;
    if (inst.subject_kind === 'session') continue;                   // 세션 인스턴스는 아래 ④ 에서 그 세션 행에 붙인다
    const at = Date.parse(String(inst.updated_at || inst.created_at || '')) || 0;
    //  ★ 정본 주소를 가진 단일 인스턴스 빌트인(확인할 것·자료)은 **인스턴스 줄기와 창 줄기가 같은 행**이어야 한다.
    //   둘을 다른 키로 세우면 같은 앱이 목록에 두 줄로 뜬다 — 하나는 '모아 둔 원본 자료', 하나는 '라이블리 앱'
    //   (#2423 실측). 정본 주소가 있는 앱은 그 주소를 키로 접는다(#/i/<id> 는 주소 없는 앱만 쓴다).
    const canon = CANON_ROUTE_APP[inst.app_id];
    const route = canon || '#/i/' + encodeURIComponent(inst.id);
    const key = canon ? sideRowKey(route) : 'inst:' + inst.id;
    sideRowInstance.set(key, inst.id);
    put(key, route, at);
  }
  (tabsApi ? tabsApi.tabs : []).forEach((tab, i) => {                // ③ 지금 열린 창
    const key = sideRowKey(tab.route);
    //  서버가 모르는 세션·인스턴스를 가리키는 낡은 창은 행을 세우지 않는다(#2460 tabTargetAlive).
    //  보고 있는 탭은 예외 — ③ 의 force 가 원래 지키려던 것이 그 한 줄이다.
    if (!rows.has(key) && key !== activeKey && !tabTargetAlive(tab.route)) return;
    put(key, tab.route, rows.has(key) ? rows.get(key)!.at : now - i, rows.get(key)?.status?.key, true, tab.draft);
  });
  //  ④ 세션 인스턴스를 그 세션 행에 붙인다 — **반드시 ③ 뒤**여야 한다(#2026).
  //   종전엔 ② 안에서 `rows.has('sess:…')` 로 붙였는데, 그 시점에 rows 에 있는 세션은 ① 이 세운 **내 세션뿐**이었다.
  //   남의 세션(③ 열어 둔 창으로만 서는 행)은 매핑을 못 받아 × 가 closeAppInstance 를 통째로 건너뛰었고,
  //   그래서 창은 닫혀도 서버의 AppInstance 는 active 로 남았다(실측 2026-08-26: 상민님 계정에 원준님 세션을
  //   가리키는 active 인스턴스 2건이 그렇게 쌓여 있었다). 행이 다 선 뒤에 붙이면 두 경우가 같은 규칙을 탄다.
  for (const inst of appInstances) {
    if (inst.status !== 'active' || inst.subject_kind !== 'session' || !inst.subject_ref) continue;
    const key = sessRowKey(inst.subject_ref, findSess);   // #6123 — 대화 uuid 로 연 인스턴스도 그 세션 줄에 붙는다(sideRowKey 와 같은 자)
    if (rows.has(key)) sideRowInstance.set(key, inst.id);
  }

  // 살아 있는 행만 자물쇠에 남긴다 — 안 그러면 닫힌 세션의 옛 자리가 영영 쌓인다.
  //  목록을 떠나면 놓고, 다시 오면 새로 잡는다(holds 머리말의 해제 ②). 해제 ①은 put 이 판마다 한다.
  pruneHolds(orderPin, rows);
  pruneHolds(holds, rows);

  const all = [...rows.values()];
  const dayOf = new Map<string, number>();   // 묶음 이름 → 그 묶음의 최신 시각(묶음끼리의 순서)
  for (const r of all) if (r.group !== PRIORITY_GROUP && r.group !== PINNED_GROUP && r.group !== INVITED_GROUP && r.group !== HOSTING_GROUP) dayOf.set(r.group!, Math.max(dayOf.get(r.group!) || 0, r.at));
  const out = all.sort((a, b) => {
    const af = a.group === PINNED_GROUP, bf = b.group === PINNED_GROUP;
    if (af !== bf) return af ? -1 : 1;                       // 고정한 것이 맨 위 — 사람이 고른 자리다
    if (af) return b.at - a.at;
    const ai = a.group === INVITED_GROUP, bi = b.group === INVITED_GROUP;
    if (ai !== bi) return ai ? -1 : 1;                       // #3870 — 초대받은 세션 층이 그다음(켜 둔 사람만 이 묶음이 있다)
    if (ai) return a.rank - b.rank || b.at - a.at;           // 층 안: 볼 일 있는 것(확인 필요 → 완료 → 작업 중) 먼저, 그다음 최근
    const ah = a.group === HOSTING_GROUP, bh = b.group === HOSTING_GROUP;
    if (ah !== bh) return ah ? -1 : 1;                       // #3870(2026-10-17) — 초대한 세션 층이 그 바로 아래
    if (ah) return a.rank - b.rank || b.at - a.at;
    const ap = a.group === PRIORITY_GROUP, bp = b.group === PRIORITY_GROUP;
    if (ap !== bp) return ap ? -1 : 1;                       // 볼 일 있는 것이 그다음
    if (ap) return a.rank - b.rank || b.at - a.at;           // 확인 필요 → 작업 완료 → 작업 중
    if (a.group !== b.group) return (dayOf.get(b.group!) || 0) - (dayOf.get(a.group!) || 0);   // 날짜 내림차순
    return b.at - a.at;
  //  ⚠ at·rank 는 벗기지 않는다 — 프로젝트 축이 카드 자리를 이 두 값으로 잰다(#2033 · #3856).
  //   종전엔 «rank 는 status.key 로 되살릴 수 있다» 며 뺐는데, 점이 꺼진 채 붙들린 행은 되살릴 점이 없다.
  });
  return out;
}

/**
 * 좌측 행의 × = **목록에서 치우기**(#1954). 어느 행이든 같은 뜻이라 전부 닫을 수 있다.
 *  하는 일: ① 창이 있으면 뗀다(UI detach) ② 인스턴스가 있으면 닫는다 ③ 그 행을 지금 상태로 치워 둔다.
 *  ⚠ 세션·worker 는 죽이지 않는다(#1780 v2.2 §2.3) — 돌던 일은 그대로 돌고, 상태가 바뀌면 목록에 다시 올라온다.
 */
async function closeSideRow(key: string): Promise<void> {
  //  #3857 — 세션 행의 × 는 **치움**이다: 서버 정본(org_app_instance 사유 user)에 적고, 세션·박스는 건드리지 않는다.
  //   아래 맵(dismissed)에 적지 않는다 — 그 맵의 «상태가 바뀌면 되살아난다» 가 치운 세션이 저절로 돌아오던 뿌리였다.
  if (key.startsWith('sess:')) { await dismissSessionRow(key); return; }
  const instanceId = sideRowInstance.get(key);
  //  적는 값은 **판정과 같은 자**여야 한다(dismissKey 주석 · #2110). 종전엔 표시용으로 걸러진 status.key 를 적어
  //   점 없는 상태의 행이 영영 안 치워졌고, 보고 있던 '작업 완료' 행도 그랬다(활성 행은 점을 미리 끄므로 '' 로 적혔다).
  //  #3887 — 이미 있던 키를 다시 치우면 **맨 뒤로** 옮긴다(지우고 적는다). 서버는 넘치면 앞(오래된 것)부터 버리는데,
  //   제자리에 덮어쓰면 방금 치운 행이 옛 자리에 남아 먼저 버려진다.
  delete dismissed[key];
  dismissed[key] = dismissBasis.get(key) || '';
  saveDismissed();
  closeRowTabs(key);
  if (instanceId) {
    try { await closeAppInstance(instanceId); appInstances = appInstances.filter((x) => x.id !== instanceId); }
    catch (_) { toast('앱을 닫지 못했습니다'); }
  }
  drawSide();
  refreshSideNow();
}

/**
 * 세션 행 치우기(#3857) — 낙관 반영 → 서버 정본 → 되읽기.
 *  치우는 대상은 **그 세션의 지금 id** 와, 그 세션을 active 로 쥔 내 인스턴스들의 id 다(되살리기 전 옛 박스 id 로
 *  남은 active 인스턴스가 있으면 그것도 닫아야 «목록에 둠» 이 남지 않는다). 지금 id 에 행이 없으면 서버가 closed·user 로 만든다.
 *  실패하면 되돌리고 말한다 — 치운 줄 알았는데 다음 틱에 되돌아오는 × 가 되지 않게.
 */
async function dismissSessionRow(key: string): Promise<void> {
  const id = key.slice(5);
  const s = findSess(id);
  const sid = s ? s.id : id;
  const names = new Set([sid, ...(s ? [s.logId || '', ...(s.altIds || [])] : [])].filter(Boolean));
  const held = appInstances.filter((x) => x.subject_kind === 'session' && !!x.subject_ref && names.has(x.subject_ref));
  const ids = [...new Set([sid, ...held.map((x) => String(x.subject_ref))])];
  //  #3870 — 낙관 반영을 **붙든다**(sideWrites 머리말). 종전엔 그 자리에서 한 번 고쳐 적기만 해서, 누르는 순간 떠 있던
  //   읽기의 답(치우기 전 사실)이 도착하면 줄이 다시 섰다가 다음 판에 사라졌다. 놓는 것은 이 요청이 끝난 뒤에 출발한 읽기다.
  const hold = sideWrites.hold({ kind: 'dismiss', ids, at: '' }, ['instances']);
  overlayDismissHolds();
  closeRowTabs(key);
  drawSide();
  try { await dismissSessions(ids); hold.ack(); }
  catch (e: any) {
    hold.fail();
    for (const x of ids) dismissedSess.delete(x);
    const have = new Set(appInstances.map((x) => x.id));
    appInstances = [...appInstances, ...held.filter((x) => !have.has(x.id))];
    overlayDismissHolds();   // 같은 세션을 붙든 다른 치움이 남아 있으면 그건 그대로 둔다
    toast('목록에서 치우지 못했습니다. ' + ((e && e.message) || '다시 시도해 주세요'), true);
    drawSide();
  }
  refreshSideNow();
}

/**
 * 한 행의 창을 전부 닫는다 — **보고 있는 창은 맨 나중에**.
 *  창은 **그 행의 것을 전부** 닫는다(#2026). find() 는 첫 하나만 잡는데, 같은 화면이 두 탭에 열려 있으면
 *   (복원 잔재·옛 버그가 만든 짝 — tabs.ts 복원 dedupe 주석) 하나만 닫혀 행이 그대로 남는다 —
 *   누른 사람 눈엔 "× 를 눌렀는데 안 없어진다"다. 판정은 행 키(sideRowKey)로 한다 — 쿼리만 다른 같은 화면도 함께 닫힌다.
 *  #3890 — 닫은 뒤 갈 곳(tabs.ts close → lib/tab-landing)은 **보던 창이 닫히는 순간 한 번** 정해진다. 그때 같은 행의
 *   다른 창이 남아 있으면 그게 «가장 최근에 보던 창» 으로 뽑혀 한 번 그려졌다가(대화 폴링까지 붙었다가) 곧바로 닫힌다.
 */
function closeRowTabs(key: string | string[]): void {
  if (!tabsApi) return;
  const cur = tabsApi.current();
  //  키가 여럿일 수 있다(#3870) — 한 세션의 창은 그 세션의 어느 이름(박스 id · 대화 uuid · 접힌 옛 박스 id)으로든 열려 있다.
  const keys = new Set(typeof key === 'string' ? [key] : key);
  const row = tabsApi.tabs.filter((t) => keys.has(sideRowKey(t.route)));
  for (const t of row.sort((a, b) => Number(a === cur) - Number(b === cur))) tabsApi.close(t);
}

/**
 * 사이드바에서 무언가를 한 **직후**에는 다음 틱을 기다리지 않고 그 자리에서 다시 읽는다(#1954 2차).
 *  8초 틱만 믿으면 방금 누른 결과가 몇 초 뒤에야 반영돼 화면이 굼떠 보인다 — 사람이 만든 변화는 즉시 비춘다.
 */
function refreshSideNow(): void {
  markViewedSessionSeen();   // #1954 3차 — 세션 행을 눌러 들어온 경우가 여기다. 열람은 클릭 즉시 사실이 된다.
  void loadData().then(() => { drawSide(); tabsApi?.paint(); });
}

/** 좌측 행을 누르면 그 대상에 창을 붙인다 — 이미 열려 있으면 그 창으로, 아니면 새 창. */
function openSideRow(key: string, fallback?: string): void {
  //  홈 목록의 행은 제 표(sideRowRoute)에 주소가 있다. [AI 세션]·[확인할 것]처럼 **홈에 없는 행**은
  //   자기 주소를 들고 오므로 그걸 쓴다(#2033) — 없으면 눌러도 아무 데도 안 가는 행이 된다.
  const route0 = sideRowRoute.get(key) || fallback;
  if (!route0 || !tabsApi) return;
  const route = builderRouteFor(route0);   // #4632 앱빌딩 세션은 앱빌더 안에서 연다
  const hit = tabsApi.find(route);
  if (hit) tabsApi.activate(hit); else tabsApi.add(route);
  refreshSideNow();
}

/** 세션 주소가 앱빌딩 세션(#4632)의 것이면 앱빌더 안 그 앱의 만들기 화면 주소로 — 위탁 워커(task)는 세션 그대로. */
function builderRouteFor(route: string): string {
  const m = /^#\/s\/([^?/]+)/.exec(route); if (!m) return route;
  const id = decodeURIComponent(m[1]); const s = findSess(id); if (!s || s.task) return route;
  const pj = s.projectId ? data.projects.find((x) => x.id === s.projectId) : null;
  return isBuilderSession(s.label, pj ? pj.name : '') ? '#/builder/s/' + encodeURIComponent(id) : route;
}
function openBuilder(route = '#/builder'): void {
  if (!tabsApi) { location.hash = route; return; }
  const hit = tabsApi.find('#/builder') || tabsApi.tabs.find((t) => /^#\/builder(\/|\?|$)/.test(t.route));
  if (hit) { hit.route = route; tabsApi.activate(hit); if (location.hash !== route) { suppressHash++; location.hash = route; applyTabChrome(hit); } tabsApi.routed(hit); void renderRoute(hit); }
  else tabsApi.add(route);
}
/** 프로젝트 경로를 누르면 현재 세션을 덮지 않고 '프로젝트' 앱 인스턴스를 열거나 재사용한다. */
function openProjectPage(projectId: number): void {
  if (!tabsApi || !(projectId > 0)) return;
  { const bp = data.projects.find((x) => x.id === projectId); if (bp && isBuilderProjectName(bp.name)) { openBuilder(); return; } }   // #4632 앱빌더 프로젝트 = 앱빌더
  const href = projectPageHref(projectId);
  const hit = tabsApi.find(href);
  if (!hit) { tabsApi.add(href); return; }
  const wasRendered = hit.rendered;
  hit.route = href;
  if (tabsApi.current() !== hit) tabsApi.activate(hit);
  else if (location.hash !== href) { suppressHash++; location.hash = href; applyTabChrome(hit); }
  tabsApi.routed(hit);
  if (wasRendered) void renderRoute(hit);
  drawSide();
  refreshSideNow();
}

// ── 레일(#2016)이 쓰는 값들 ──────────────────────────────────────────────────
//  #4180 — 「확인할 것」 배지는 여기서 세지 않는다. 종전엔 내 세션의 waiting·done 을 세었는데, 세션 알림이 「확인할 것」에서
//   빠지면서 그 숫자의 자리(레일 [확인할 것])도 사라졌다. 안 읽은 알림 수는 서버가 세고 홈의 종이 든다(notifications.ts).
function railCounts(): { busy: number; projects: number } {
  const live = data.sessions.filter((s) => s.live && s.alive && !isTrashedSess(s));
  const busy = live.filter((s) => s.stateKey === 'busy').length;
  const projects = new Set(live.map((s) => s.projectId).filter((x): x is number => !!x)).size;
  return { busy, projects };
}
// ── [홈] 구역은 **두고 간 자리**를 기억한다 (#2061) ────────────────────────────
//  홈에서 세션을 열어 여러 번 시키다가 [위키] 로 갔다 돌아오면 **빈 '새 작업'** 이 떴다. 그 세션은 죽지 않았다 —
//  탭이 살아 있는데 탭 줄을 안 그리므로(TABS_OFF) 보이지 않을 뿐이라, 사람은 사이드바 열몇 줄에서 그걸 다시 찾아야 했다.
//  구역은 주소가 아니라 **사람이 고르는 장소**다(#2016 rail.ts). 장소로 돌아왔으면 두고 간 것이 거기 있어야 한다.
//  세션 주소로 착지하면 라우터가 그 세션 탭을 **되살리는 게 아니라 다시 켠다**(onHash 의 tabsApi.activate) —
//  대화·스크롤·폴링이 그대로 이어진다. 그래서 '이어서 보인다'가 말 그대로 성립한다.
//  ⚠ 새로 시작하는 길은 그대로다 — 사이드바 머리줄 [새 작업](.v2-app-new)이 늘 빈 홈을 연다.
/** [홈] 착지 — **늘 빈 대화**다 (원준 2026-09-04).
 *  이력: #2061 은 «두고 간 세션이 살아 있으면 그리로» 였다. 그런데 그러면 [홈]이 «어디로 갈지 눌러 봐야 아는
 *  단추»가 된다 — 새로 말을 걸려고 누른 사람이 하던 대화 한가운데로 떨어진다. 두고 간 세션으로 돌아가는 길은
 *  사이드바 목록이 이미(그것도 이름·상태와 함께) 갖고 있으므로, 이 단추는 **한 가지 뜻**만 갖는다.
 *  ⚠ 그래서 '두고 간 자리' 기억(lively_v2_home_route)도 함께 걷었다 — 아무도 안 읽는 값을 계속 적어 두면
 *   다음 사람이 그게 살아 있는 규칙인 줄 안다. */
const homeLandingRoute = (): string => '#/';
function sectionRoute(sec: RailSection): string {
  //  [프로젝트]는 구역 첫 화면이 **즐겨찾기 맨 위 리스트**다(#2061) — 전체 프로젝트 보드는 매일 여는 자리가 아니다.
  //   주소로 착지시키는 이유: 이 사이드바의 그 줄도 눌린 것으로 서고(projScopeKey), 새로고침·북마크도 같은 자리로 돌아온다.
  return sec === 'sess' ? '#/app/terminal' : sec === 'proj' ? projLandingRoute() : sec === 'wiki' ? '#/app/knowledge' : homeLandingRoute();
}
// ── [AI 세션] 구역의 가운데 = 전체 세션 목록 (#4158) ─────────────────────────────
//  회의 #3977(2026-09-14) «AI 세션 탭 = 전체 세션 풀스크린 조회 · 사이드바엔 프로젝트 리스트(클릭 → 그 안 세션 필터)»
//   · P1-4 «세션 클릭 시 홈으로 이동». 화면은 sess-all-screen.ts, 거르개(프로젝트)는 side.ts renderSessions 가 쥔다.
//  셸이 하는 일은 셋 — 홈과 **같은 재료·같은 판정**을 넘기고(homeVisFacts · homeRowVerdict), 여는 길·치우는 길을 홈 사이드바의
//   그 함수(openSideRow · closeSideRow)로 잇고, 사이드바가 프로젝트를 고르면 그 화면을 다시 그린다(showSessAll).
/** 이 탭이 [AI 세션] 전체 목록인가 — 주소 키 하나로(쿼리·뒤 세그먼트는 같은 화면이다). */
const isSessAllRoute = (route: string): boolean => routeKey(route) === 'app:terminal';
/** #4233 — [위키] 목록 주소(전체 문서 · 인덱스 · 분류 하나)인가. 판정은 잣대 한 자리(lib/wiki-list.ts wikiScopeOf). */
const isWikiListRoute = (route: string): boolean => wikiScopeOf(route) !== null;
function paintSessAll(tab: ShellTab): void {
  const facts = homeVisFacts(Date.now());
  renderSessAll(tab.center, data, {
    //  홈 ① 이 세우는 것은 **내 세션**(s.owned)뿐이다 — 남의 세션엔 홈에서의 자리가 없으니 재지 않는다.
    verdict: (s) => (s.owned && !isTrashedSess(s) ? homeRowVerdict(s, facts) : null),
    //  ★ «세션 클릭 시 홈으로 이동» — 구역을 홈으로 옮기고(주소는 아래가 옮긴다), 여는 길은 홈 사이드바 행과 **같은 함수**다
    //   (이미 열린 창이면 그 창으로 · 열람 도장 · 되읽기). 연 세션은 «목록에 둠» 이 되어 치웠던 것이어도 홈에 되돌아온다.
    //   ⚠ 구역은 사람이 고를 때만 바뀐다(rail.ts 머리말) — 여기는 사람이 목록의 한 줄을 눌러 «홈에서 이어 하기» 를 고른 자리다.
    onOpen: (s) => { setRailSection('home', { navigate: false }); openSideRow('sess:' + s.id, '#/s/' + encodeURIComponent(s.id)); },
    //  치우기 = 홈의 × 와 같은 함수. 낙관 반영(dismissedSess)은 부르는 즉시 끝나 있으므로 바로 한 번, 서버 왕복 뒤 한 번 더 그린다.
    onDismiss: (s) => { const done = closeSideRow('sess:' + s.id); repaintSessAll(); void done.then(repaintSessAll); },
    //  #4233 — 도구줄 [＋ 새 세션] = 사이드바 머리 ＋ 와 같은 동작(onNewTask: 홈 새 탭).
    onNew: () => { tabsApi?.add('#/'); },
  });
}
function repaintSessAll(): void {
  const at = tabsApi?.current();
  if (at && isSessAllRoute(at.route)) paintSessAll(at);
}
/** 사이드바가 프로젝트를 골랐다 — 목록 창이 있으면 그 창을 그 값으로 다시, 없으면 그리로 간다(폰이면 서랍을 닫는다).
 *  #4233 — 묶기 기준만 바꿨으면(keepDrawer) 서랍은 그대로 둔다. */
function showSessAll(opts?: { keepDrawer?: boolean }): void {
  if (!opts?.keepDrawer) mobile?.closeAll();
  if (!tabsApi) return;
  //  #6933 — 같은 앱의 다른 화면에 남은 목록에서 묶는 기준만 바꿨다: 보던 화면에 머문다.
  if (opts?.keepDrawer && activeKey() !== 'app:terminal') return;
  const hit = tabsApi.find(sectionRoute('sess'));
  if (!hit) { location.hash = sectionRoute('sess'); return; }
  if (tabsApi.current() !== hit) tabsApi.activate(hit);
  paintSessAll(hit);
}
/** ☰ 의 뜻 — #5319 부터 넓은 폭에선 **왼쪽 사이드바 접기 · 펴기**(⌘B). 툴팁·aria 도 그 뜻으로 맞춘다. */
function syncRailBtn(): void {
  if (!mobile) return;
  const b = mobile.menuBtn;
  //  #5807 — 사이드바가 없는 앱 화면에선 같은 단추가 검색이다. 이름 · 말풍선도 그 일을 말한다(그림은 CSS 가 같은 조건으로 바꾼다).
  if (menuIsSearch()) {
    b.setAttribute('aria-label', '통합검색 열기');
    b.setAttribute('aria-expanded', 'false'); b.setAttribute('aria-haspopup', 'dialog'); b.removeAttribute('aria-controls');
    b.title = '통합검색: ' + omniKeyHint(isMacPlatform());
    return;
  }
  const closed = sideIsClosed();
  b.setAttribute('aria-label', '탐색 열기'); b.setAttribute('aria-controls', 'v2-side'); b.removeAttribute('aria-haspopup');
  b.setAttribute('aria-expanded', String(!closed));
  b.title = (closed ? '사이드바 펴기' : '사이드바 접기') + ' — ⌘B';
}
/** #5807 창 맨 윗줄 맨 왼쪽 단추(☰)가 지금 검색인가 — 브라우저의 넓은 폭에서 사이드바가 없는 앱 화면이고, 레일이 보이고, 사이드바를 접어 둔 기기가 아닐 때.
 *  ⚠ 그림을 바꾸는 CSS(47-v2-rail.css `.topbar-web.app-ctx:not(.rail-hidden):not(.side-closed)` · min-width 901)와 **같은 조건**이어야 한다(side-clean-5568 D3 가 지킨다).
 *  데스크톱 앱은 창 맨 윗줄(타이틀바)에 검색칸이 그대로 서 있어 해당 없다. 사이드바를 접어 둔 기기는 레일 [검색] 칸이 서 있어 이 단추를 비운다. */
function menuIsSearch(): boolean {
  if (!root || window.matchMedia(MOBILE_MQ).matches) return false;
  const c = root.classList;
  return c.contains('topbar-web') && c.contains('app-ctx') && !c.contains('rail-hidden') && !c.contains('side-closed');
}

// ── 사이드바 닫힘(#4533) — 폭 손잡이를 하한 밑으로 끌면 닫히고, ☰ 가 되찾는다 ──────────────────────
//  ⚠ 닫힘은 **열 폭 0** 이다(47-v2-rail.css `.side-closed` — rail-hidden·app-ctx 와 같은 규율). 좁은 폭(≤900)은 서랍이라
//   이 클래스를 CSS 가 무시한다(min-width:901 잠금) — 그래서 판정도 넓은 폭에서만 '닫혔다'고 말한다.
const SIDE_MIN_W = 220;
const SIDE_CLOSE_SLACK = 56;   // 하한을 이만큼 더 밀어야 닫힌다 — 하한에 살짝 걸친 손떨림으로 닫히지 않게
const SIDE_CLOSED_STORE = deviceStore('lively_v2_side_closed');   // `*_KEY` 로 두지 않는다(gitleaks 오탐 — HIDE_STORE 와 같은 이유)
function readSideClosed(): boolean {
  try { return localStorage.getItem(SIDE_CLOSED_STORE) === '1'; } catch (_) { return false; }
}
function sideIsClosed(): boolean {
  return !!root?.classList.contains('side-closed') && !window.matchMedia(MOBILE_MQ).matches;
}
function setSideClosed(on: boolean): void {
  if (!root) return;
  root.classList.toggle('side-closed', on);
  try { localStorage.setItem(SIDE_CLOSED_STORE, on ? '1' : '0'); } catch (_) { /* 이번 화면은 된다 */ }
  syncRailBtn();
}
/** 창 맨 윗줄 ☰ · ⌘⇧S — 사이드바가 열려 있으면 종전대로 레일(독)만 여닫는다.
 *  독·사이드바가 **둘 다** 닫혀 있으면 독을 열면서 사이드바도 연다(닫힌 사이드바를 되찾는 유일한 길).
 *  독만 열려 있고 사이드바가 닫혀 있으면 독만 닫는다 — 다음 누름이 둘을 함께 연다. */
function toggleDock(): void {
  if (railIsHidden() && sideIsClosed()) setSideClosed(false);
  toggleRail();
  syncRailBtn();
}
/** #5319 ☰ · ⌘B — 왼쪽 사이드바를 접고 편다. 레일까지 숨어 있으면 펼 때 레일은 그대로 둔다(사이드바 머리의 구역 드롭다운이 레일을 되살린다). */
/** 지금 화면에 접고 펼 왼쪽 사이드바가 있나 — 사이드바가 없는 앱(app-ctx)의 넓은 폭엔 없다(#5568). 좁은 폭은 서랍이라 이 물음 밖이다. */
function hasSideToFold(): boolean { return !(root?.classList.contains('app-ctx') && !window.matchMedia(MOBILE_MQ).matches); }
function toggleSideBar(viaKey = false): void {
  //  #5568 — 사이드바가 없는 앱(app-ctx)에는 접고 펼 사이드바가 없다. 종전엔 여기서도 «닫힘» 기억을 뒤집어, 화면은 맨 윗줄만 바뀌고
  //   홈으로 돌아가면 사이드바가 닫혀 있었다. 이제 그 화면에선 ☰ 가 사이드바 단추로 서지 않고(47-v2-rail.css — 브라우저에선 그 자리가 검색 단추다 #5807 · 데스크톱 앱에선 감춘다) 단축키(⌘B)도 같은 답을 한다.
  //   레일까지 숨겨 둔 사람에겐 ☰ 가 남는다(다른 데로 가는 길이 그것뿐이다) — 그 ☰ 는 레일을 되살린다.
  if (!hasSideToFold()) { if (railIsHidden()) { toggleRail(); syncRailBtn(); } return; }
  //  키보드로 일으킨 동작은 애니메이션하지 않는다 — 그 한 번만 전환을 끈다(마우스로 누르면 다시 켜진다). (Emil 레퍼런스 안 02)
  root?.classList.toggle('kbd-instant', viaKey);
  setSideClosed(!sideIsClosed());
}
/** #5319 ⌘⌥B — 지금 탭의 우측 사이드바(칸 셸 곁칸)를 접고 편다. 칸 셸이 아닌 화면(홈 · 앱)엔 곁칸이 없어 아무 일도 안 한다. */
function toggleRightSide(): void { const t = tabsApi?.current(); const v = t ? projViews.get(t) : null; v?.toggleSide?.(); }
/** #5319 ⌘\ — 양쪽 다. 하나라도 열려 있으면 둘 다 접고, 둘 다 접혀 있으면 둘 다 편다(맥 앱들의 «사이드바 모두 가리기»). */
function toggleBothSides(): void {
  const t = tabsApi?.current(); const v = t ? projViews.get(t) : null;
  const right = !!t && !!v && !!t.center.querySelector('.pn-body:not(.no-side)');
  //  #5568 — 사이드바가 없는 앱 화면에선 왼쪽은 세지도 뒤집지도 않는다(위 toggleSideBar 와 같은 이유 — 홈으로 돌아가면 사이드바가 닫혀 있었다). 우측만 접고 편다.
  const left = hasSideToFold();
  const anyOpen = (left && !sideIsClosed()) || right;
  if (anyOpen) { if (left && !sideIsClosed()) setSideClosed(true); if (right) v?.toggleSide?.(); return; }
  if (left) setSideClosed(false);
  if (v && t?.center.querySelector('.pn-body.no-side')) v.toggleSide?.();
}

function drawSide(): void {
  drawRail();
  mobile?.syncTabs();   // 폰 아래 탭 바의 켜짐도 레일과 같은 박자로(#4088)
  if (!sideEl) return;
  //  #2423 앱 소유 사이드바 — 자료 갈래는 side.ts render() 가 activeKey 로 직접 판정한다(구역들과 같은 틀).
  if (!sideTreeHost || !sideEl.contains(sideTreeHost)) {
    sideTreeHost = el('div', { class: 'stu-panel-tree' }) as HTMLElement;
    sideEl.replaceChildren(el('div', { class: 'stu-panel' }, sideTreeHost));
  }
  const treeHost = sideTreeHost;
  drawSideTree(treeHost!, data, activeKey, {
    onNewSession: newSessionFor,
    // 사이드바에서 고친 이름은 **화면 전체**에 반영한다 — 목록만 바뀌고 탭·대화창 제목이 옛 이름이면 그게 더 혼란스럽다.
    onRenameSession: (id, label) => renameSessionEverywhere(id, label),
    onRenameProject: (pid, name) => renameProject(pid, name),
    // 보관(×) 뒤 — 그 세션은 이제 '지난 세션'이라 목록의 자리가 바뀐다. 서버가 정답이므로 다시 읽는다.
    //  휴지통·아카이브(#1851)도 같은 훅으로 온다 — 그 화면이 열려 있으면 그 화면까지 다시 그린다(relist).
    //  ⚠ 서버 응답을 기다린 뒤에 옮기면 **몇 초 동안 그대로 살아 있는 것처럼 보인다**(원준 2026-08-21:
    //   "바로 없어지는 게 아니라 시간이 좀 지나거나 새로고침해야 이동한다"). 목록에서 tmux 가 실제로 죽고
    //   그게 목록 API 에 반영되기까지 시차가 있어서다. 그래서 **먼저 화면에서 옮기고**(pinArchived) 나서
    //   서버를 다시 읽는다. 되읽기가 아직 '살아 있다'고 해도 30초 동안은 이 결정이 이긴다(applyArchivePins).
    onArchived: (id?: string) => { if (id) { pinArchived(id); drawSide(); } relist(); },
    // [새 작업] — **늘 새 탭**에 홈을 연다. 이미 열린 홈 탭으로 되돌아가면(find→activate) 거기 쓰던 지시가 덮이고,
    //  '새로 시작한다'는 이름과 동작이 어긋난다. 빈 홈 탭이 남으면 세션을 열 때 그 자리가 세션이 되어 정리된다.
    onNewTask: () => { tabsApi?.add('#/'); },
    //  #3870 — 「초대받은 세션」 층 토글: 초대받은 세션이 있어야 단추가 선다 · 누르면 재료(sideInstances ①″)부터 다시 세운다.
    invitedCount: () => data.sessions.filter((s) => !isTrashedSess(s) && ((!s.owned && isInvitedSess(s)) || (s.owned && isHostingSess(s)))).length,
    onInvitedToggle: () => { drawSide(); },
    onSearch: () => omniOpen(),
    onBack: () => history.back(),
    onForward: () => history.forward(),
    navState: () => ({ back: histPos > 0, forward: histPos < histSeq }),
    instances: sideInstances,
    onActivateInstance: openSideRow,
    onCloseInstance: (key) => { void closeSideRow(key); },
    onOpenProject: openProjectPage,
    //  창 맨 윗줄이 우리 것이면 뒤로·앞으로·검색을 거기 건다 — 상단 탭이 빠져 비어 있던 자리다(#1954).
    navHost: () => (titlebar ? titlebar.host : webTopbar),
    appSide: appScreenSide,
    onPinChanged: () => { orderPin.clear(); },   // 고정이 바뀌면 자물쇠를 푼다 — 새 묶음에서 자리를 다시 잡아야 한다
    //  #2016 — 사이드바가 무엇을 그릴지는 레일이 고른 구역이 정한다(홈 · AI 세션 · 프로젝트 · 위키).
    //   #4632 — 기억한 구역 가운데 이 화면의 것이 아닌 것은 비킨다(railShownSection — 구역과 같은 문 · 세션 화면의 위키). 폰 탭 바로 연 목록은 그 구역 그대로.
    section: () => mobile?.sheetSection() || railShownSection(),
    //  #4632 사이드바의 주인 — 앱이면 그 앱의 사이드바(앱빌더 · 자료 · 분류체계 · 세션 이력). 폰 탭 바로 연 목록은 사람이 고른 구역이 앞선다.
    owner: () => (mobile?.sheetSection() ? 'section' : sideOwnerOfShell(tabsApi?.current()?.route || location.hash)),
    sideKey: () => sideKeyOf(tabsApi?.current()?.route || location.hash),
    onSessProject: showSessAll,   // #4158 — [AI 세션] 사이드바의 프로젝트 줄 → 가운데 전체 목록을 그 프로젝트로
    //  #4553 — 「세션 이력」 사이드바에서 골랐다: 범위는 액자가 받는다, 셸은 폰 서랍만 닫는다. 같은 앱의 다른 화면에서 골랐으면(#6933) 이력 화면을 연다 — 새로 선 액자가 고른 범위를 묻는다(hist-side.ts).
    onHistPick: (o) => { if (o?.keepDrawer) return; mobile?.closeAll(); if (activeKey() !== 'app:sessions') location.hash = '#/app/sessions'; },
    onToggleRail: () => { toggleRail(); syncRailBtn(); },
    railHidden: railIsHidden,
  });
}

// ── 뒤로/앞으로가 켜져 있어야 하는가 ─────────────────────────────────────────────
//  브라우저는 "뒤에 뭐가 있나"를 알려 주지 않는다(history.length 는 앞뒤를 안 가른다). 그래서 **우리가 센다**:
//  엔트리마다 replaceState 로 순번을 찍어 두고, hashchange 때 그 순번이 있으면 '되돌아온 것', 없으면 '새로 간 것'이다.
//  · 새로 감  → 순번 = ++histSeq (앞 기록은 잘렸으므로 forward 꺼짐)
//  · 되돌아옴 → 찍힌 순번을 그대로 → back/forward 판정이 정확해진다
//  location.replace(라우터의 리다이렉트)는 상태를 지운다 → 그 엔트리는 '새로 감'으로 잡힌다(pos=seq → forward 꺼짐).
//  뒤로는 켜진 채로 남는데, 그게 맞다(앞 화면은 실제로 있다).
let histSeq = -1;   // 아직 아무 엔트리도 안 찍었다 — 첫 찍기가 0 이 되어 '뒤로'가 꺼진 채 시작한다
let histPos = 0;
function histStamp(): void {
  const st: any = history.state || {};
  if (typeof st.v2i === 'number') { histPos = st.v2i; histSeq = Math.max(histSeq, st.v2i); paintNav(); return; }
  histPos = ++histSeq;
  try { history.replaceState({ ...st, v2i: histPos }, ''); } catch (_) { /* 사파리 rate limit — 판정만 흐려진다 */ }
  paintNav();
}
// 화살표 두 개만 켜고 끈다 — 이동할 때마다 사이드바를 통째로 다시 그리면 트리 스크롤·검색칸 조합이 흔들린다(markFind 와 같은 원칙).
function paintNav(): void { markNav({ back: histPos > 0, forward: histPos < histSeq }); }

/** 이 탭이 보고 있는 프로젝트 — 프로젝트 주소면 그 id, 세션 주소면 그 세션이 붙은 프로젝트. 아니면 -1. */
function tabProject(t: ShellTab): number {
  const k = routeKey(t.route);
  if (k.startsWith('p:')) return Number(k.slice(2)) || 0;
  if (k.startsWith('s:')) { const s = findSess(k.slice(2)); return s && s.projectId ? Number(s.projectId) : -1; }
  return -1;
}

/** 사이드바 프로젝트 줄의 [＋] — 그 프로젝트를 '새 세션 자리'로 연다(#1719 원준 2026-08-20).
 *  그 프로젝트를 이미 보고 있는 탭이 있으면 **그 탭 안에서** 자리만 바꾼다(탭을 늘리지 않는다 — 프로젝트 하나 = 탭 하나).
 *  없으면 ?new=1 주소로 새 탭을 연다(그 쿼리가 '맨 위 세션으로 보내기'를 건너뛰게 한다). */
function newSessionFor(projectId: number): void {
  if (!(projectId > 0)) return;
  { const bp = data.projects.find((x) => x.id === projectId); if (bp && isBuilderProjectName(bp.name)) { openBuilder('#/builder/new'); return; } }   // #4632 앱빌더의 새 세션 = 새 앱
  const href = '#/p/' + projectId + '?new=1';
  const hit = tabsApi?.tabs.find((t) => tabProject(t) === projectId);
  if (!tabsApi || !hit) { location.hash = href; return; }      // 그 프로젝트를 보는 탭이 없다 — 새 탭에서 연다
  const pv = projViews.get(hit);
  // 셸이 이미 살아 있으면 **그 셸 안에서** 자리만 바꾼다(대화·터미널·배치가 그대로 산다).
  if (pv?.newSession) { tabsApi.activate(hit); pv.newSession(); return; }
  // ⚠ 아직 안 그려진(또는 그리는 중인) 탭이면 셸 핸들이 없다 — 여기서 activate 만 하면 그 탭이 **옛 주소로**
  //  그려져(세션 화면) 방금 연 새 세션 자리를 덮는다(실측 2026-08-20). 그래서 주소를 먼저 새 세션 자리로 바꾼다.
  hit.route = href;
  if (tabsApi.current() === hit) {   // 이미 활성 탭이면 activate 는 아무 일도 하지 않으므로 직접 그린다
    suppressHash++; location.hash = href;
    void renderRoute(hit);
    tabsApi.paint();
  } else tabsApi.activate(hit);
}

// ── 우측(탭마다 한 벌 — tab.aside 에 그린다) ──
//  실험장에선 홈·리브·프로젝트가 우패널을 쓰지 않는다(위 titleFor 주석) — 남은 소비자는 세션 화면뿐이다.
// 세션 우패널 = 짧은 사실 줄 + **타임라인**. 같은 세션이면 위젯을 다시 만들지 않는다(폴링이 상태만 갱신) —
//  탭마다 한 벌이므로 캐시도 탭의 aside 에 붙어 산다(전환해도 쌓인 것이 그대로).
//  #1744 로 같은 자리에 **파일 탐색기**가 한 칸 더 산다(상단바 [파일]). 두 칸은 지워서 갈아 끼우지 않고 hidden 으로
//  바꿔 낀다 — 발자취는 세션 화면이 대화를 읽으며 계속 밀어 넣는 곳이라, 지웠다 새로 만들면 쌓인 것이 사라진다.
//  손님 화면(#1719 미리보기 · #4233 우측 사이드바에 고정)은 이 판 **옆**, 우패널 기둥(asideEl)에 산다 — 아래 guestBook.
type AsideHost = HTMLElement & {
  __trail?: { id: string; w: TimelineHandle }; __files?: { id: string; h: FilesHandle }; __filesOn?: boolean;
  /** 곁칸 상태 줄에 직전에 그린 상태(Emil 안 14 — 바뀐 판에만 이전 글자를 한 겹 남기려고). */
  __stWas?: { id: string; k: string; label: string };
};
/** 곁칸 상태 줄의 직전 상태 — 같은 세션이고 상태가 바뀌었을 때만 돌려준다. 이번 상태를 적어 둔다. */
function factsWas(host: AsideHost, s: Sess): { k: string; label: string } | null {
  const prev = host.__stWas;
  host.__stWas = { id: s.id, k: s.stateKey, label: s.stateLabel };
  return prev && prev.id === s.id && prev.k !== s.stateKey ? prev : null;
}
/** 손님 화면(같은 오리진 iframe, v2/aside-slot.ts). 무엇을 걷고 · 다시 쓰고 · 보일지는 장부(lib/aside-guests.ts)가 정한다:
 *   · 미리보기(프로젝트 상세 · 관리탭 · 타임라인 산출물 링크) — 연 탭의 것. 그 탭이 보일 때만 보이고 탭을 닫으면 걷힌다.
 *   · 고정 문서(위키 덧창의 [우측 사이드바에 고정]) — 셸에 하나. 화면을 옮겨도 · 탭을 닫아도 남고, 클래식 앱 액자 화면에서는 물러난다.
 *  iframe 은 자리마다 하나, 판 옆에 둔다 — 판은 화면을 옮길 때마다 비워지는데(renderRoute 의 aside.replaceChildren · 8초 결의
 *  지난 세션 · 휴지통), 판 안에 두면 함께 떨어져 나가고 iframe 은 떼는 순간 처음부터 다시 읽힌다.
 *  #1109 는 손님을 셸에 **하나**로 두어 미리보기까지 탭을 닫아도 남고 남의 탭 우패널을 열었다(격리 리뷰 지적) — 그래서 둘로 가른다. */
let guestBook: GuestBook = EMPTY_BOOK;
const guestRoots = new Map<string, HTMLElement>();   // 자리(고정 문서 '*' · 미리보기는 주인 탭 id) → 그 손님 화면
let guestPrevW: string | undefined;                 // 손님을 위해 넓히기 전의 우패널 너비 — 손님이 모두 걷히면 돌려준다
/** 클래식 앱 액자(appFrame)를 그린 탭 — 고정 문서가 물러나는 화면. renderRoute 가 적는다. */
const frameTabs = new WeakSet<ShellTab>();
const shownGuestSlot = (tab: ShellTab | null): string | null => shownSlot(guestBook, tab ? { id: tab.id, frame: frameTabs.has(tab) } : null);
function paintAsidePanes(host: AsideHost): void {
  const owner = tabsApi ? tabsApi.tabs.find((t) => t.aside === host) || null : null;
  const g = shownGuestSlot(owner) !== null;
  host.classList.toggle('has-guest', g);   // 손님이 보이는 동안 판 전체(발자취 · 파일 · 지난 세션의 «안에 든 것» 등)가 물러난다 — 지우지 않는다
  if (host.__trail) host.__trail.w.root.hidden = g || !!host.__filesOn;
  if (host.__files) host.__files.h.root.hidden = g || !host.__filesOn;
}
/** 곁칸에 화면을 실으면 기본 폭으로는 못 본다 — 넓힌다. 사람이 끌어 둔 값이 더 넓으면 그대로 두고,
 *  저장값(localStorage)은 건드리지 않는다 — 남의 설정을 말없이 바꾸지 않기 위해서다(닫으면 원래대로). */
function widenAsideForGuest(): string | undefined {
  if (!root) return undefined;
  const cur = parseFloat(getComputedStyle(root).getPropertyValue('--v2-aside-w')) || 316;
  const want = Math.min(720, Math.max(360, window.innerWidth - 560));   // 720 = 우패널 스플리터의 최대폭
  if (want <= cur) return undefined;
  const prev = root.style.getPropertyValue('--v2-aside-w');
  root.style.setProperty('--v2-aside-w', Math.round(want) + 'px');
  return prev;
}
/** 한 자리의 손님 화면을 걷는다(장부는 부르는 쪽이 이미 고쳤다). 손님이 하나도 안 남으면 우패널 너비를 돌려준다. */
function dropGuestRoot(slot: string): void {
  const r = guestRoots.get(slot);
  if (r) { r.remove(); guestRoots.delete(slot); }
  if (guestRoots.size || !root || guestPrevW === undefined) return;
  if (guestPrevW) root.style.setProperty('--v2-aside-w', guestPrevW);
  else root.style.removeProperty('--v2-aside-w');
  guestPrevW = undefined;
}
/** 손님 머리의 × — 그 자리를 비우고 지금 탭의 크롬을 맞춘다(고정 문서 뒤에 있던 것이 있으면 그게 보인다). */
function closeGuest(slot: string): void {
  const r = closeSlot(guestBook, slot);
  guestBook = r.book;
  if (r.drop) dropGuestRoot(slot);
  const t = tabsApi ? tabsApi.current() : null;
  if (t) applyTabChrome(t);
}
/** 그 탭이 연 미리보기를 걷는다(탭을 닫을 때 · 팝아웃 세션 창이 우패널을 통째로 다시 세울 때). 고정 문서는 남는다. */
function dropTabGuest(tab: ShellTab): void {
  const r = closeTabGuests(guestBook, tab.id);
  guestBook = r.book;
  if (r.drop) dropGuestRoot(tab.id);
}
/** aside-slot 의 창구 구현 — 부탁한 탭(forTab = 부탁한 프레임의 탭)의 이름으로 손님을 장부에 적고 그 자리에 싣는다.
 *  ⚠ 앱 프레임 탭(noAside)이라고 돌려보내지 않는다 — 미리보기 버튼이 사는 관리탭·클래식 프로젝트 상세가 바로 그
 *   화면이라, 거기서 못 열면 이 기능은 아무 데서도 안 열린다. 제 손님이 있는 동안만 그 탭의 우패널을 열어 준다(applyTabChrome). */
function openAsideGuest(g: AsideGuest, forTab?: ShellTab): boolean {
  const tab = forTab || (tabsApi ? tabsApi.active() : null);
  if (!tab || !asideEl) return false;
  const r = openGuest(guestBook, { key: g.key, sticky: !!g.sticky, owner: tab.id });
  guestBook = r.book;
  if (!r.reuse) {   // 같은 자리에 같은 손님이면 다시 읽지 않는다
    if (r.drop) dropGuestRoot(r.slot);
    const frame = el('iframe', { class: 'v2-guest-frame', src: g.url, title: g.title,
      allow: 'clipboard-read; clipboard-write' }) as HTMLIFrameElement;
    const hbtn = (label: string, title: string, onclick: () => void): HTMLElement =>
      el('button', { class: 'fx-hbtn', type: 'button', title, 'aria-label': title, text: label, onclick });
    const guest = el('section', { class: 'v2-guest', 'data-slot': r.slot },
      el('div', { class: 'v2-aside-h v2-guest-h' },
        el('b', { text: g.label || '미리보기' }),
        el('span', { class: 'v2-guest-t', text: g.title, title: g.title }),
        el('span', { class: 'v2-guest-acts' },
          hbtn('⟳', '새로고침', () => { try { frame.contentWindow!.location.reload(); } catch { frame.src = g.url; } }),
          el('a', { class: 'fx-hbtn', href: g.url, target: '_blank', rel: 'noopener', glyph: '↗', title: '새 창에서 열기', 'aria-label': '새 창에서 열기' }),
          hbtn('×', '닫기', () => closeGuest(r.slot)))),
      frame);
    guestRoots.set(r.slot, guest);
    asideEl.append(guest);
    const prev = widenAsideForGuest();
    if (guestPrevW === undefined) guestPrevW = prev;
  }
  if (tabsApi && tabsApi.active() === tab) {
    applyTabChrome(tab);   // 곁칸이 없던 화면이면 이 순간 열린다
    if (mobile && shownGuestSlot(tab) === r.slot) mobile.openAside();   // 모바일에선 곁칸이 서랍이다 — 열어 주지 않으면 아무 일도 안 일어난 것처럼 보인다
  }
  return true;
}
function dropAsideFiles(host: AsideHost): void {
  if (host.__files) { host.__files.h.destroy(); host.__files = undefined; }
  host.__filesOn = false;
}
/** 상단바 [파일] — 이 탭의 우패널을 '발자취 ↔ 파일 탐색기'로 갈아 낀다. 켠 상태를 돌려준다(버튼 불). */
function toggleAsideFiles(tab: ShellTab, id: string): boolean {
  const host = tab.aside as AsideHost;
  const s = findSess(id);
  if (!s) { toast('세션 정보를 찾지 못해 파일을 열 수 없습니다.', true); return false; }
  if (host.__files && host.__files.id !== s.id) dropAsideFiles(host);
  host.__filesOn = !host.__filesOn;
  if (host.__filesOn && !host.__files) {
    host.__files = { id: s.id, h: createSessionFiles(host, { sessionId: s.id, node: s.node,
      onClose: () => { host.__filesOn = false; paintAsidePanes(host); if (tab.chat) tab.chat.setFilesOn(false); } }) };
  }
  paintAsidePanes(host);
  return !!host.__filesOn;
}
function drawAsideSession(tab: ShellTab, s: Sess | null): TimelineHandle | null {
  //  ⚠ 칸 셸(프로젝트·세션 화면) 탭은 우패널이 **없다**(mountProjectShell 이 비운다 — 맥락은 곁칸에 산다). 여기서 되그리면
  //   빈 우패널에 발자취가 다시 서고, 폰에선 그 판이 곁칸 서랍을 덮는다(2026-09-23 실측: 목록 갱신 4초 뒤 · 이름 바꾸기 ·
  //   프로젝트 옮기기 세 길 모두). 판정은 부르는 쪽마다가 아니라 **여기 한 자리**에서 — 세 길이 같은 함수를 부른다(격리 리뷰 지적).
  if (projViews.has(tab)) return null;
  const host = tab.aside as AsideHost;
  if (!s) { host.__trail = undefined; dropAsideFiles(host); dropTabGuest(tab); host.replaceChildren(el('p', { class: 'v2-empty', text: '세션 정보를 찾을 수 없어요.' })); return null; }
  const raw = s.raw || {};
  const looseMode = sessionLivelyMode(raw);
  const looseName = looseMode === 'normal' ? NO_PROJECT_NAME : unassignedSessionCopy(looseMode).title;
  const factsEl = el('div', { class: 'v2-sfacts' },
    el('span', { class: 'v2-dot ' + dotCls(s.stateKey), 'aria-hidden': 'true' }), stateText(s.stateLabel, factsWas(host, s)),
    el('span', { class: 'sep', text: '·' }), s.projectId ? el('a', { href: '#/p/' + s.projectId, text: projName(data, s.projectId) }) : el('span', { text: looseName }),
    raw.harness ? [el('span', { class: 'sep', text: '·' }), el('span', { class: 'mono', text: String(raw.harness) })] : null,
    s.node ? [el('span', { class: 'sep', text: '·' }), el('span', { text: computerLabel(String(s.node), raw.node && typeof raw.node === 'object' ? raw.node.name : null) })] : null,
    !s.owned && (raw.owner_name || raw.owner) ? [el('span', { class: 'sep', text: '·' }), el('span', { text: String(raw.owner_name || raw.owner) })] : null);
  if (host.__trail && host.__trail.id === s.id && host.__trail.w.root.isConnected) { host.__trail.w.setMeta(factsEl); paintAsidePanes(host); return host.__trail.w; }
  dropTabGuest(tab);             // 우패널을 통째로 다시 세운다 — 이 탭의 미리보기도 함께 물러난다(팝아웃 세션 창 · 셸 탭은 위에서 돌아갔다). 고정 문서는 남는다
  host.replaceChildren();
  dropAsideFiles(host);          // 다른 세션으로 옮겼다 — 파일 패널도 그 세션 것으로 새로 연다
  //  ⚠ #2233 — 여기(팝아웃 창의 우패널)는 종전에 '결과물 보기'라 **질문이 한 줄도 안 섰다**. 같은 세션을 셸에서 열면
  //   질문·답이 장으로 서는데(panes.ts trailFor) 창으로 떼면 사라지니, 같은 화면이 두 얼굴을 가진 셈이었다.
  //   타임라인은 한 벌이다(timeline.ts 머리말) — 세션을 보는 자리면 어디서나 '내가 뭘 시켰나'가 줄기다.
  const w = createTimeline(host, {
    scope: '이 세션', chapters: true, allSays: true,
    empty: '아직 기록이 없어요. 이 세션에 일을 시키면 여기에 보여요.',
  });
  w.setMeta(factsEl);
  host.__trail = { id: s.id, w };
  paintAsidePanes(host);
  void loadThinTrail(w, { id: s.id, node: s.node || null, logId: (raw && (raw.claudeSessionId as string)) || null })
    .then((r) => { if (r.ok && r.from > 0) w.setNote('이 세션이 아주 커서 뒤쪽만 불러왔어요. 앞부분은 가운데 대화에서 보실 수 있습니다.'); });
  void loadSessionActivities(s.id).then((items) => w.addAll(items));
  return w;
}
// 세션 이름 바꾸기(#1719) — 가운데 화면의 제목이 곧 편집 자리다. 서버(POST terminal/sessions/:id {label})가
//  tmux @box_label 과 복원용 desired-state 를 함께 바꾼다. 소유자만(서버가 403 으로 강제 — 화면도 내 세션에서만 연다).
//  ⚠ 바꾼 뒤 **좌측 사이드바·우패널·탭 제목이 곧바로 그 이름**이어야 한다 — 20초 폴링을 기다리게 하면 "안 바뀌었다"로 읽힌다.
//   그래서 손에 든 목록을 먼저 고쳐 다시 그리고(낙관), 서버 목록은 뒤따라 당겨 사실로 덮는다.
/** 세션 보관(#1719) — 터미널만 내리고 좌표·대화는 DB 에 남긴다(DELETE ?reclaim=1 = restorable).
 *  세션 탭 줄을 없애면서 입구가 [⋯ ▸ 보관] 하나로 모였다. 확인창 정의는 session-actions.ts(#1582 규약). */
async function archiveSession(sessionId: string): Promise<void> {
  const s = findSess(sessionId);
  const name = s ? (sessText(s, projName(data, s.projectId)).main || sessionId) : sessionId;
  const working = !!s && (s.stateKey === 'busy' || s.stateKey === 'waiting');
  if (!await confirmSessionArchive({ title: `「${name}」 세션을 보관할까요?`, working })) return;
  try {
    await api('/api/ui/terminal/sessions/' + encodeURIComponent(sessionId) + '?reclaim=1' + (s && s.node ? '&node=' + encodeURIComponent(s.node) : ''), { method: 'DELETE' });
    toast('세션을 보관했습니다. [에이전트]의 [지난 세션]에서 이어서 열 수 있습니다.');
    await loadData();
    drawSide(); tabsApi?.paint();
  } catch (e: any) {
    toast('보관하지 못했습니다. ' + (e && e.message ? e.message : e), true);
  }
}

// ── 방금 고친 이름 고정(#1719 원준) ────────────────────────────────────────────
//  이름을 바꾸는 순간에도 20초 폴링이 **이미 떠 있을 수 있다.** 그 응답에는 옛 이름이 담겨 있어서, 늦게
//  도착하면 방금 고친 이름을 도로 옛것으로 되돌린다(실측: 4초 뒤 옛 이름, 13초 뒤 새 이름으로 복귀).
//  자가 치유되긴 하지만 "내가 바꿨는데 안 바뀌네" 로 읽히는 몇 초다 — 그래서 짧게 고정해 둔다.
//  서버가 정답이라는 원칙은 지킨다: 고정은 **내가 방금 쓴 값**에 대해서만, 30초만.
// 보관(×) 고정 — 방금 지난 세션으로 보낸 것을 **떠 있던 응답이 되살리지 않게**(renamePins 와 같은 규율).
//  30초면 tmux 종료가 목록 API 에 반영되기 충분하고(실측 수 초), 그 안에 서버가 따라잡으면 즉시 해제한다.
const archivePins = new Map<string, number>();
function markArchived(s: Sess): void { s.alive = false; if (s.raw) s.raw.alive = false; }
function pinArchived(id: string): void {
  archivePins.set(id, Date.now() + 30_000);
  const s = data.sessions.find((x) => x.id === id);
  if (s) markArchived(s);                      // 지금 그리는 목록에 곧바로 반영 — 되읽기를 기다리지 않는다
}
function applyArchivePins(sessions: Sess[]): void {
  if (!archivePins.size) return;
  const now = Date.now();
  for (const [id, until] of [...archivePins]) {
    const s = sessions.find((x) => x.id === id);
    if (until < now || !s) { archivePins.delete(id); continue; }
    if (!s.alive) { archivePins.delete(id); continue; }   // 서버가 따라잡았다 — 고정 해제
    markArchived(s);
  }
}

const renamePins = new Map<string, { label: string; until: number }>();
function pinRename(id: string, label: string): void { renamePins.set(id, { label, until: Date.now() + 30_000 }); }
function applyRenamePins(sessions: Sess[]): void {
  if (!renamePins.size) return;
  const now = Date.now();
  for (const [id, p] of [...renamePins]) {
    if (p.until < now) { renamePins.delete(id); continue; }
    const s = sessions.find((x) => x.id === id);
    if (!s) continue;
    if (s.label === p.label) { renamePins.delete(id); continue; }   // 서버가 따라잡았다 — 고정 해제
    s.label = p.label;
    if (s.raw) s.raw.label = p.label;
  }
}

/** 사이드바 인라인 편집(#1719 원준) — 탭이 어디에 있든 이름을 전체에 반영한다.
 *  그 세션을 연 탭이 있으면 그 탭의 대화창·우패널·탭 제목까지, 없으면 목록만. 서버 반영은 renameSession 과 같은 경로. */
async function renameSessionEverywhere(sessionId: string, label: string): Promise<void> {
  // ⚠ 그 세션을 연 탭이 없으면 **활성 탭으로 폴백하지 않는다** — 폴백하면 지금 보고 있는 다른 세션의 상단바·
  //  우패널이 남의 세션 것으로 갈아 끼워진다(겉과 속이 어긋난 화면의 또 다른 입구). 목록만 고치면 된다.
  const tab = tabsApi?.tabs.find((t) => routeKey(t.route) === 's:' + sessionId) || null;
  await renameSession(sessionId, label, tab);
}

/** 프로젝트 이름(#1719 원준 2026-08-24) — 사이드바 줄 더블클릭·문패 제목 클릭이 같은 이 경로로 온다.
 *  이름은 사이드바·탭 제목·문패·세션 상단바(프로젝트 링크)에 흩어져 있으므로 **한곳만 고치고 나머지가 옛 이름**이면
 *  안 고친 것보다 나쁘다 — 그래서 로컬 목록을 먼저 손보고(즉시 반응) 서버에서 다시 읽어 맞춘다. */
async function renameProject(projectId: number, name: string): Promise<void> {
  await api('/api/ui/v6/projects/' + projectId, { method: 'POST', body: JSON.stringify({ name }) });
  applyProjectName(projectId, name);
  void loadData({ projects: true }).then(() => { drawSide(); tabsApi?.paint(); });
}

/** 새 이름을 **이 창의 모든 자리**에 즉시 앉힌다 — 서버 왕복을 기다리지 않는다(#2579).
 *  이름은 사이드바·탭 제목·판 문패에 흩어져 있어 한곳만 고치면 나머지가 옛 이름으로 남는다.
 *  ⚠ 문패를 빠뜨렸던 것이 이 프로젝트의 신고 중 하나다 — 판은 자기 `detail` 사본을 들고 있어서
 *   목록만 고치면 **탭을 닫았다 열기 전까지** 옛 이름이었다(panes.ts pj() 머리말). */
function applyProjectName(projectId: number, name: string): void {
  const pj0 = data.projects.find((x: any) => Number(x.id) === Number(projectId));
  if (pj0) pj0.name = name;
  drawSide(); tabsApi?.paint();
  for (const view of projViews.values()) view.repaintDoor?.();
}

async function renameSession(sessionId: string, label: string, tab: ShellTab | null): Promise<void> {
  const s = findSess(sessionId);            // 기록(uuid) 링크로 열린 세션도 같은 박스를 가리키게
  const body: Record<string, unknown> = { label };
  if (s && s.node) body.node = s.node;         // 노드 세션은 게이트웨이가 그 노드로 중계한다(라우트가 body.node 를 본다)
  await api('/api/ui/terminal/sessions/' + encodeURIComponent(sessionId), { method: 'POST', body: JSON.stringify(body) });
  pinRename(sessionId, label);                 // 떠 있던 폴링 응답이 옛 이름으로 되덮지 않게(위 renamePins)
  if (s) { s.label = label; if (s.raw) { s.raw.label = label; s.raw.labelSource = 'human'; } }   // 웹에서 고친 이름은 사람 이름이다(서버 걸쇠와 같은 값)
  drawSide();
  const cur = findSess(sessionId);
  if (tab && tab.chat && cur && tab.chat.id === cur.id) tab.chat.update({ ...cur, projectName: projName(data, cur.projectId) });
  if (tab) { drawAsideSession(tab, cur || null); tabsApi?.routed(tab); }   // 탭 줄의 제목도 새 이름으로
  tabsApi?.paint();
  void loadData().then(() => { drawSide(); tabsApi?.paint(); });
}

// 세션의 프로젝트 소속(#1749) — 고르는 목록은 v2/proj-pick.ts 한 벌이고, 입구가 둘이다:
//  드롭다운 = [⋯ ▸ 이 세션 ▸ 프로젝트]·사이드바 우클릭(누른 자리에 붙는다) · 모달 = 문패 [세션 옮기기](#3778).
//  둘 다 **같은 실행**(setSessionProject)을 부른다 — 입구가 늘어도 붙이기·떼기 뒤 화면 맞추기는 한 곳이다.
function openProjectPicker(anchor: HTMLElement, sessionId: string, tab: ShellTab): void {
  const s = data.sessions.find((x) => x.id === sessionId);
  if (!s) return;
  openProjPickPopover(anchor, { rows: projectOrder(data), currentId: s.projectId ? Number(s.projectId) : null, onPick: (pid) => setSessionProject(sessionId, pid, tab) });
}
/** 세션 복제(#4135) — 확인 창을 열고, 끝나면 복제본을 **새 탭**에 연다(원래 세션의 탭은 그대로 둔다). */
async function forkSession(anchor: HTMLElement, sessionId: string): Promise<void> {
  const s = data.sessions.find((x) => x.id === sessionId);
  if (!s || !canForkSess(s)) return;
  //  #5925 후속 — 띄울 컴퓨터 칸의 재료. 켜짐/꺼짐은 초 단위로 변하므로 열 때 다시 읽는다(못 받으면 아는 대로 — 비면 중앙만).
  const nodes = await refreshNodes(5000).catch(() => []);
  const name = sessText(s, projName(data, s.projectId)).main || s.label || s.id;
  const me = String((state.me && (state.me as { userId?: string }).userId) || '');
  const others = forkOthers(s.raw && s.raw.owner, s.raw && s.raw.invites, me);   // #5925 — 함께 보던 사람(나 빼고)
  const owner = String((s.raw && s.raw.owner) || '');
  openForkPopover(anchor, {
    id: s.id, name, invited: isInvitedSess(s), others,
    source: s.node ? String(s.node) : '', mine: !!owner && owner === me, harness: String((s.raw && s.raw.harness) || 'claude'),
    nodes, pref: String(runPrefs().nodeDefault || ''),
  }, (newId) => {
    const href = '#/s/' + encodeURIComponent(newId);
    if (tabsApi) tabsApi.add(href); else location.hash = href;
    void loadData().then(() => { drawSide(); tabsApi?.paint(); });
  });
}
function openProjectMoveModal(sessionId: string, tab: ShellTab): void {
  const s = data.sessions.find((x) => x.id === sessionId);
  if (!s) return;
  const pn = projName(data, s.projectId);
  openProjPickModal({
    rows: projectOrder(data), currentId: s.projectId ? Number(s.projectId) : null,
    sessionName: sessText(s, pn).main || s.label || s.id, currentName: pn || null,
    onPick: (pid) => setSessionProject(sessionId, pid, tab),
  });
}
/** 붙이기(pid)·떼기(null)의 실행 — 서버에 반영하고 이 창을 그 값으로 맞춘다. 성공하면 true(고르는 창이 닫힌다). */
async function setSessionProject(sessionId: string, pid: number | null, tab: ShellTab): Promise<boolean> {
  try {
    await api('/api/ui/terminal/sessions/' + encodeURIComponent(sessionId) + '/project', { method: 'POST', body: JSON.stringify({ projectId: pid }) });
  } catch (e: any) {
    toast('프로젝트를 바꾸지 못했습니다. ' + (e && e.message ? e.message : e), true);
    return false;
  }
  toast(pid ? '프로젝트에 붙였습니다. 다음 질문부터 프로젝트 맥락이 반영됩니다.' : '프로젝트에서 뗐습니다.');
  //  화면 맞추기는 **기다리지 않는다** — 고르는 창은 서버가 받은 순간 닫힌다(종전 드롭다운과 같은 박자).
  void (async () => {
    await loadData(); drawSide(); tabsApi?.paint();
    const cur = data.sessions.find((x) => x.id === sessionId) || null;
    //  ★ 셸(문패·세션 서랍·자료 칸)이 **옛 프로젝트로** 서 있으면 그 탭을 새 프로젝트로 다시 두른다.
    //   종전엔 대화창·우패널만 고치고 셸은 8초 틱(syncShell 의 같은 대조)이 올 때까지 옛 프로젝트였다 —
    //   문패에서 옮기면 누른 그 줄이 그대로 옛 이름을 말하고 있어 «안 됐나?» 로 읽힌다.
    const have = shellProject.get(tab);
    if (cur && have !== undefined && have !== (cur.projectId ? Number(cur.projectId) : 0)) { void renderRoute(tab); return; }
    if (tab.chat && cur && tab.chat.id === cur.id) tab.chat.update({ ...cur, projectName: projName(data, cur.projectId) });
    drawAsideSession(tab, cur);
  })();
  return true;
}

// 미사용 경고 방지 — 라우터 밖에서도 뷰를 갱신하고 싶을 때 쓰는 진입점(툴바 등 후속용).
export function v2Refresh(): void { void loadData().then(() => { drawSide(); if (tabsApi) void renderRoute(tabsApi.active()); }); }

// 사이드바에서 세션 기록을 완전 삭제하면(#1850) 목록·카운트를 서버 기준으로 다시 맞춘다.
//  side.ts 가 여기를 직접 import 하면 순환(main→side→main)이라 이벤트로 받는다.
window.addEventListener('lively:session-purged', () => { v2Refresh(); });
//  #3870 — 초대받은 세션에서 나왔다(session-actions leaveInvitedSession). 그 세션은 이제 나에게 안 보인다 — 창을 닫고(보던 화면이면
//   최근에 보던 곳으로) 받아 둔 목록에서 뺀 뒤 다시 받는다. 안 빼면 다음 판이 올 때까지 사이드바에 그 줄이 남는다.
window.addEventListener(SESSION_LEFT_EVENT, (e: Event) => {
  const id = String((e as CustomEvent).detail?.id || '');
  if (!id) return;
  const gone = data.sessions.filter((s) => s.id === id || s.logId === id || (s.altIds || []).includes(id));
  const keys = new Set<string>();
  for (const s of gone) for (const x of [s.id, s.logId || '', ...(s.altIds || [])]) if (x) keys.add('sess:' + x);
  data.sessions = data.sessions.filter((s) => !gone.includes(s));
  if (!SOLO && keys.size) closeRowTabs([...keys]);
  drawSide(); tabsApi?.paint();
  v2Refresh();
});
// #1875 — 구성원이 바뀌면(초대 수락·구성원 제거) 문패 배지가 즉시 따라와야 한다. 개인/팀은 인원 수에서
//  나오므로, 인원이 변한 순간 사이드바를 다시 그리지 않으면 '개인'이라 적힌 채로 둘이 쓰는 화면이 된다.
//  switcher 가 main 을 직접 import 하면 순환이라 위와 같은 이유로 이벤트로 받는다.
document.addEventListener('lively:ws-people-changed', () => { drawSide(); });
// 앱 사용 설정을 바꿔도 다른 탭의 대화와 작성하던 입력은 그대로 둔다.
window.addEventListener('lively:app-enabled', (event: Event) => {
  const change = (event as CustomEvent).detail;
  if (!change?.id || !tabsApi) return;
  drawSide();
  void primeInstalledApps().then(() => drawRail());
  for (const tab of tabsApi.tabs) {
    if (tab.route.startsWith('#/s/')) continue;
    const open = productOn(state.me, routeScreen(tab.route));
    // 켰으면 꺼져 있다고 안내하던 화면만 다시 그린다.
    if (change.enabled ? open && tab.center.querySelector(':scope > [data-blocked]') : !open || tab.appId === change.id) void renderRoute(tab);
  }
});

/** 꺼 둔 기능이면 그 앱의 속성에서 상태를 보고 켤 수 있게 잇는다. */
function blockedScreen(screen: string): HTMLElement {
  const app = rendererOwner(screen, '');
  const known = !!state.me?.product_apps?.some((item: { id: string }) => item.id === app);
  return el('div', { class: 'pn-empty', 'data-blocked': screen },
    el('p', { text: known ? '이 워크스페이스에서 꺼 둔 기능입니다. 저장한 내용은 그대로 있습니다.' : '이 워크스페이스에서 사용할 수 없는 화면입니다.' }),
    known ? el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: '앱 속성', onclick: () => openAppProperties({ kind: 'installed', id: app }) }) : null);
}
export function v2Toast(msg: string): void { toast(msg); }
// 지금 열려 있는 **세션 탭**의 세션 id 들(#1683 후속2) — '현재 열린 탭 모두 적용' 이 이걸 대상으로 삼는다.
//  세션 탭만 골라낸다(홈·프로젝트·앱 탭은 하네스가 없다). chat 핸들이 곧 그 탭이 붙어 있는 세션이다.
export function v2OpenSessionIds(): string[] {
  if (!tabsApi) return [];
  const out: string[] = [];
  for (const t of tabsApi.tabs) { const id = t.chat?.id; if (id && !out.includes(id)) out.push(id); }
  return out;
}
export function v2View(): HTMLElement | null { return $view(); }
