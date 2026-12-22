// v2/side.ts — 새 셸 좌측 사이드바(#1883): **열린 앱 인스턴스**가 중심이다.
//  세션·프로젝트·위키 등 모든 화면을 동격의 한 행으로 보여 주고, 소속 프로젝트는 행 아래의 클릭 가능한
//  `스페이스 › 리스트 › 프로젝트` 경로로 보여 준다. 위에는 새 작업만, 나머지 고정 진입점은 아래 도크에 둔다.
//
//  아래 규칙과 구현은 #1883 이전 프로젝트 ▸ 세션 트리의 롤백 비교용이다:
//   · 프로젝트는 워크스페이스 전체가 보인다(내 것만이 아니다). '내 프로젝트만'은 필터 안의 토글.
//   · **고정**은 사람이 고른다(2026-08-19) — 행의 압정을 누르면 맨 위로. 자동으로 뭘 올려 두지 않는다
//     (열린 세션을 자동으로 띄우던 줄은 같은 날 걷었다: 내가 고르지 않은 것이 자리를 차지했다).
//   · 프로젝트 아래엔 도는 세션이 먼저. **멈춘 세션도 사라지지 않는다** — 그 아래 '지난 세션 n' 한 줄로 접혀 있고
//     펴면 그 자리에 그대로 있다(#1808, 원준님 신고: 자동회수로 멈추면 새 셸 어디에서도 못 찾겠다).
//     ⚠ 종전 규칙("끝난 것은 프로젝트 화면·세션 이력에서")의 의도는 **가독성**이었다 — 그건 접어 두는 것으로 지키고,
//     '사라진다'는 부작용만 없앤다. 기본 화면은 종전과 똑같다(도는 세션만 펴져 있다).
//   · 완료 프로젝트는 기본 숨김(살아 있는 세션이 있으면 예외로 보인다). 정렬 = 마지막 작업 시각 내림차순.
//   · **기본 화면은 목록 하나다** — 상태 칩·완료 숨김·내 프로젝트만 같은 필터는 전부 [필터] 버튼 속 팝오버로
//     들어간다(밖에 늘어놓으면 목록보다 조작부가 먼저 읽힌다 — 번잡함의 주범이었다).
//   · **위계가 시각으로 갈린다**: 프로젝트 행 = 폴더 아이콘 + 굵은 글씨 → 누르면 프로젝트 화면.
//     세션 행 = 들여쓴 레일 + 상태점 + 보통 글씨 → 누르면 그 세션의 대화. 서로 다른 곳으로 간다는 게 생김새에서 보인다.
//   · 흐린 회색 본문 금지 — 완료·조용한 프로젝트도 이름은 같은 잉크색이고, 상태는 작은 태그·시각으로만 구분한다
//     (연회색 글씨가 목록의 절반을 차지하면 전체가 바래 보인다).
//   · **위계는 네 층이다**(상민님 2026-08-19 "전반적으로 위계가 잘못된 듯"):
//       ⓪ 워크스페이스 — 여기가 어디인가(맨 위 한 줄, 스위처)
//       ① 늘 있는 곳 — 홈 · 리브
//       ② 내용 — 프로젝트 ▸ 세션
//       ③ 도구·나 — 앱 · 계정
//     ①~③ 은 **같은 모양의 행**이고 기둥도 같다. 층은 구분선과 작은 라벨로만 나눈다 —
//     리브만 알약(테두리·큰 글씨)이면 목록보다 먼저 읽혀 위계가 뒤집힌다.
//  main.ts 가 데이터·활성 키를 넘기고, 필터·펼침 같은 사이드바 자체 상태는 여기 산다.
//  ⚠ #2460 — 그중 **사람이 고른 것**(고정·접힘·묶는 축)은 서버가 정본이고 브라우저는 첫 페인트용
//   캐시다(shell-prefs.ts). 선언 한 줄이 어느 쪽인지 말한다 — shellPrefStore = 계정 · deviceStore = 이 기기.
import { LIV_ENTRY_VISIBLE } from '../lib/liv-entry.js';   // #4970 리브 진입점 숨김
import { api, el, hasScope, loadPeopleAvatars, navOn, personFace, personName, profileAvatar, reducedMotion, relTime, state, sv, toast } from '../core.js';
import { planWikiCards, allocWikiRows } from './wiki-cards.js';
import { newItemPlan, newRowSlot, planProjCards, type ProjCard } from './proj-cards.js';   // #4233 안 1 — [프로젝트] 사이드바 카드 계획(순수)
import { hiddenCardsLabel, planSideCards, projectLines, SESS_GROUP_BYS, settleScope, sideCards, withGroupBy, type SessScope, type SideCardProj } from '../lib/sess-all.js';   // #4158 · #4233 2안 — [AI 세션] 사이드바 카드 · 묶기 기준(순수)
import { sessGroupName, sessScope, setSessScope } from './sess-scope.js';   // #4233 2안 — 사이드바에서 고른 것의 한 자리(가운데 목록이 같은 값을 읽는다)
import { HIST_GROUP_BYS, hiddenHistCardsLabel, histByLabel, histCards, histGroupLabel, histLines, pickHistScope, settleHistScope, withHistGroupBy, type HistLine, type HistScope } from '../lib/hist-scope.js';   // #4553 안 A — 세션 이력 앱 사이드바의 규칙
import { askHistFind, bindHistSide, histSideFailed, histSideKinds, histSideKindsFailed, histSidePartial, histSideRows, histSideScope, setHistSideScope } from './hist-side.js';   // #4553 — 액자 안 앱이 보낸 줄 · 고른 것
import { splitFolderRows, foldCardRows, projectPastRows, projCardRows, cardOpenVerdict, type PastRowLike } from '../lib/sess-fold.js';   // #762 — 폴더에 그대로 설 것 / 「지난 세션」 뒤로 접힐 것 · #3778 — 홈 카드 안에서 같은 물음 · #3870 — 카드에 자기 화면 줄을 안 넣는다
import { deviceStore, shellPrefStore, shellPrefsPush, shellPrefsTouch } from './shell-prefs.js';   // #2460 — 사람이 고른 것의 정본은 서버다(선언 한 줄이 그걸 말한다)
import { confirmDialog } from '../ui-primitives.js';
import { SESS_STATES, isDotState, rowDotCls } from '../session-status.js';   // #3778 2판 — 목록 줄의 점은 «나를 기다리는 것» 셋만
import { lastAsk, watchLastAsk } from './last-ask.js';   // #2016 6차 — 세션 행 둘째 줄 '내 마지막 말'
import { appIcon, openLaunchpad, visibleApps } from './apps.js';
import { appLogo, selKey as srcSelKey, sourcesFindInput, sourcesFindShown, sourcesHref, sourcesSideData, sourcesSideCount, sourcesUploadPick, toggleSourcesFind, uploaderLabel } from './sources.js';   // #2423 자료 앱 사이드바 재료(#4233 3판: 조립은 여기)
import { isChatSys, sysLabel as srcSysLabel, type SrcSel } from './sources-plan.js';
import { loadTaxonomy, openForm as openTaxForm, openGroupManager, taxonomyData } from './taxonomy.js';   // #4233 분류체계 앱 사이드바 재료
import { sideOwnerOf, type SideOwner } from '../lib/side-owner.js';   // #4632 사이드바는 지금 화면의 앱 것 — 구역 · 앱 제 것 · 없음
import { builderModelFailed, builderModelNow, memberName, onBuilderModel, refreshBuilderModel } from './builder-model.js';   // #4632 앱빌더 사이드바 재료 — 가운데 목록과 같은 한 벌
import { installedAppFace } from './glass-icon.js';   // #4769 앱 줄의 그림 = 그 앱의 얼굴
import { catId as taxCatId, fixList as taxFixList, groupKeyOf as taxGroupKey, isArchived as taxArchived, isEmptyCat as taxEmpty, knowledgeOf as taxKnow } from '../lib/taxonomy-map.js';
import { sessNameFace, type SessFace } from '../lib/sess-name.js';   // #3870 — 세션 이름 규칙 한 벌(머리줄과 같은 것)
import { keepSessionLabel } from './sess-merge.js';
import { SIDE_BOOT_BARS, sideTruthReady } from '../lib/side-boot.js';   // #3870 — 목록 · 숫자 · «없어요» 안내는 정본을 받은 뒤에만 그린다
import { createFavSaver, listFavMsg } from '../lib/list-fav.js';   // #3870 — 리스트 즐겨찾기: 셸 ↔ 액자 알림 한 줄 · 연달아 누를 때의 저장 순서
import { editHold } from '../lib/edit-hold.js';   // #3870 — 이름 칸이 열린 동안 목록을 다시 그리지 않고, 건너뛴 그리기는 끝난 뒤 갚는다
import { dotCls, findSessIn, isArchivedProj, isLiveSess, isLooseTrashedSess, isMineSess, isPastSess, isTrashedProj, isTrashedSess, sessWork, type Proj, type Sess, type V2Data } from './views.js';
import { isPastDay, orderCards, PRIORITY_GROUP, pruneHolds, QUIET_RANK, stepCardHold, type CardHold } from './hold-rules.js';   // #3856 — 카드 자리 자물쇠(순수)
import { HOSTING_GROUP, INVITED_GROUP, splitInvited } from '../lib/invited-up.js';   // #3870 — 「초대받은 세션」·「초대한 세션」 층
import { NOW_CARD, PIN_CARD, pinnedFirst, planNowCards, planPinCards, planSessAxis, splitHomePins, type ProjCardPlan } from '../lib/home-pins.js';   // #4233 — 「고정」 나누기(고정한 단위가 그대로 움직인다 · 순수) · #4551 — 「지금 볼 것」 조각 카드 · #6650 — 「고정」 조각 카드
import { migratePinKeys } from './pin-migrate.js';   // #2402 — 복원으로 id 가 바뀔 때 핀을 옮기는 규칙(순수·값검증)
import { makeSplitter, readSplit, writeSplit } from './split.js';   // 경계 끌어 조정(#1719) — 나눔선 원형을 재사용한다
import { completeSessionTask, confirmProjectArchive, confirmProjectTrash, confirmSessionTrash, confirmSessionTrashLive, sessionNames, sessionTrashOp, eulReul } from '../session-actions.js';   // #1851 휴지통·아카이브
import { trashBadgeN } from '../lib/trash-tabs.js';
import { trashExtraCounts, watchTrashCounts } from './trash-counts.js';
import { ctxMenu } from './panes-kit.js';
import { type CtxRow } from './ctx-menu.js';   // #3784 우클릭 메뉴 행 타입(엔진은 셸 배선이 띄운다)
import { refreshStatusCount, switcherTop } from './switcher.js';   // #1875 — refreshStatusCount: 문패 배지는 인원 수에서 나온다
import { openSectionMenu, railIsHidden, sectionDef, setRailSection, stackTile, type RailSection } from './rail.js';   // #2016 — 무엇을 그릴지는 레일이 고른 구역이 정한다
import { ICONS, icon } from './icons.js';   // #2016 — 선 아이콘 한 벌
import { sideScrollbar } from './side-scrollbar.js';   // #5858 — 목록의 겹쳐 뜨는 스크롤 막대(손을 얹을 때만 · 폭 0)
import { iconPath, projGlyph } from '../lib/icon-paths.js';
import { builderRoute, builderSideKey, draftStageShort, draftStageText, isBuilderProjectName, isBuilderSession, parseBuilderHash } from '../lib/builder-flow.js';   // #4632 — 앱빌더 프로젝트 · 앱빌딩 세션 판정(순수) · 앱빌더 사이드바의 주소 · 켜진 줄 · 짧은 단계
import { openMeModal } from './me-modal.js';   // 발치 [나] 행이 여는 내 프로필·환경설정 창(#1843) — 테마·클래식 전환·로그아웃이 그 안에 있다
import { mountDesktopUpdate } from '../desktop-update.js';   // 데스크톱 앱이 받아 둔 업데이트 — 있을 때만 발치에 뜬다(#1838)
import { omniKeyHint } from '../lib/omni-chord.js';   // #4530 단축키 이름 한 벌(우클릭 메뉴와 같은 이름)
import { NO_PROJECT_NAME } from '../lib/proj-none.js';
import { sessionLivelyMode, unassignedSessionCopy, type SessionLivelyMode } from '../lib/session-project-copy.js';
import { DRAFT_HINT, DRAFT_LABEL, DRAFTS_SHOWN_KEY, draftsShown, isDraftProj } from '../lib/proj-draft.js';
import { projRelation } from '../lib/proj-relation.js';   // #5630 「초대받은」 · 「내가 만든」 줄 — 보드 스코프와 같은 잣대   // #5522 초안 — 「초안」 줄 · 「초안 보기」 토글이 보드와 같은 잣대로 센다
import { screenLangOn, setScreenLang } from '../lib/screen-lang.js';   // #5141 화면 영어 보기 — «EN» 알약은 #5319 에서 걷었다(켜 둔 채 남은 것만 끈다)
import { LIV_BUCKET_NAME, isLooseLivWork, isMachineOpened, livWorkName, livWorkNote, sideProjectId } from '../lib/liv-work.js';   // #4551 — 위탁 워커 줄 = 리브가 한 일   // #4551 — 프로젝트에 안 붙은 세션 묶음의 이름 한 자리

// 기본은 **전부 접힘**(상민님 2026-08-18: 선택된 프로젝트 외에는 다 접어둔다) — 사용자가 편 것만 기억한다.
//  지금 보는 프로젝트(선택)는 늘 펼침이 기본이고, 그걸 접은 건 잠깐의 상태라 기억하지 않는다(다음 방문엔 다시 펼쳐 보인다).
const OPEN_KEY = shellPrefStore('lively_v2_opened', 'list');
const DONE_KEY = 'lively_v2_side_done';   // '1' = 완료 프로젝트도 보인다(필터 풀림)
const MINE_KEY = 'lively_v2_side_mine';   // '1' = 내 프로젝트만
// ⚠ 「지난 세션」 펼침은 **기억하지 않는다**(원준 2026-08-24 — "난 연 적이 없는데 지멋대로 펼쳐져 있어").
//  종전엔 lively_v2_side_past 로 브라우저에 남겨서, 언젠가 한 번(실수로라도) 편 묶음이 **그 뒤로 영원히**
//  펼쳐진 채 열렸다. 편 사람은 그걸 기억하지 못하니 화면이 저 혼자 펼친 것으로 읽힌다.
//  지난 세션은 배경이지 본문이 아니다 — 기본은 늘 접힘이고, 편 것은 그 페이지 동안만 산다.
//  「전체 프로젝트」가 같은 이유로 같은 처방을 받았다(2026-08-23).
const PAST_KEY_LEGACY = 'lively_v2_side_past';
const SELCLOSED_KEY = shellPrefStore('lively_v2_side_selclosed', 'list');   // 선택된 프로젝트인데도 **일부러 접어 둔** 것
// ⚠ 「전체 프로젝트」 펼침은 **기억하지 않는다**(원준 2026-08-23 — "사용자가 변경하기 전에는 디폴트로 접힌 상태").
//  종전엔 lively_v2_side_all 로 브라우저에 남겨, 한 번 편 사람은 그 뒤로 늘 수백 행이 펼쳐진 채 열렸다. 이제 페이지 수명만.
const ALL_KEY_LEGACY = 'lively_v2_side_all';
const PIN_KEY = shellPrefStore('lively_v2_side_pin', 'list');     // 위에 고정한 프로젝트 키('p:123') — 사람이 고른 것만 들어간다
//  앱 인스턴스 핀(#1954)은 키 공간이 달라(sess:/inst:/route:) 따로 둔다 — 한 통에 섞으면 트리를 걷어낼 때 같이 사라진다.
const APP_PIN_STORE = shellPrefStore('lively_v2_app_pin', 'list');
const BINS_KEY = 'lively_v2_side_bins';   // '1' = 아카이브·휴지통 두 행을 **발치에 고정**(목록을 내려도 늘 보인다, #1851)
const MAX_SESS = 12;                      // 한 프로젝트 아래 펼쳐 보이는 세션 상한(넘치면 '외 n개' → 프로젝트 화면)
// ★ 방금 멈춘 세션은 접지 않는다 (#762, 원준 2026-09-05 신고: "폴더를 펼쳐도 그 안에서 안 보였다").
//  종전엔 tmux 가 죽는 순간 그 세션이 「지난 세션 n」 한 줄 뒤로 **소리 없이** 내려갔다 — 사람은 어제 하던 일을
//  오늘 폴더에서 찾다가 없어서 프로젝트 화면까지 들어가 골라야 했다(실측: SNUCOM BUILD 폴더의 지난 세션 20개).
//  멈춘 지 하루가 안 된 것은 '배경'이 아니라 **아직 오늘의 일감**이다. 도는 세션 바로 아래 그대로 세운다.
//  그보다 오래된 것만 묶음 뒤로 — 그래야 「지난 세션」이 원래 뜻(배경)대로 남는다.

// ══ #2033 — 홈 목록의 **묶는 축**(세션 ↔ 프로젝트) ═══════════════════════════════
//  집합은 그대로 두고 묶는 축만 바꾼다. 행 문법(×·압정·상태 점)도, 목록에 무엇이 있는지도 그대로다.
//  움직임의 원칙 한 줄: **위로 올라가고 펴지는 쪽은 즉시, 아래로 내려가고 접히는 쪽은 안 볼 때.**
//   올라오는 움직임은 정보고(나를 기다리는 게 생겼다), 내려가는 움직임은 소음이다(처리한 것의 뒷정리).
const GROUP_STORE = shellPrefStore('lively_v2_side_group', 'str');        // 'proj' = 프로젝트로 묶기 · 없으면 종전 시간·상태 축
//  #3870 — 홈 「초대받은 세션」 층(lib/invited-up). 'off' = 끔 · 없으면 켬(초대는 사람이 나를 지목한 일 — 안 보이는 게 기본이면 놓친다).
const INVITED_STORE = shellPrefStore('lively_v2_side_invited', 'str');
let invitedUp = true;
/** 홈 목록이 초대받은 세션을 자기 층에 세우나 — 재료(main.ts sideInstances ①″)와 그림(이 파일)이 같은 값을 본다. */
export function sideInvitedUp(): boolean { return invitedUp; }
const GRPCLOSED_STORE = shellPrefStore('lively_v2_side_grpclosed', 'list');   // 사람이 **접어 둔** 프로젝트 그룹
const GRPOPENED_STORE = shellPrefStore('lively_v2_side_grpopened', 'list');   // 사람이 **펴 둔** 프로젝트 그룹
let groupProj = false;
let grpClosed = new Set<string>();
let grpOpened = new Set<string>();
//  자동 판정이 이미 펴 둔 카드 — **페이지 수명만**(사람의 결정은 위 두 벌이 브라우저·서버에 남긴다).
const grpAuto = new Set<string>();
//  끝난 세션만 든 카드를 사람이 이 페이지에서 폈나(true)·접었나(false) — **페이지 수명만**(#3870, lib/sess-fold cardOpenVerdict).
//   그 카드는 기본이 접힘이라, 편 것을 브라우저에 남기면 «한 번 편 카드가 영영 펴져 흐린 줄을 늘어놓는» 신고가 되돌아온다.
const pastPeek = new Map<string, boolean>();
//  「지금 볼 것」 조각 카드(#4551)를 사람이 접었나 — **페이지 수명만**, 그 카드가 목록을 떠나면 버린다.
//   조각 카드는 볼 일이 생길 때마다 새로 서는 카드라, 접은 것을 남기면 다음 볼 일이 접힌 채 올라온다.
const nowClosed = new Set<string>();
//  카드 자리 자물쇠(#3856) — 카드 키('p:<id>' · 조각 카드는 'now:p:<id>') → 그 카드가 선 묶음·순위·들어온 시각. **페이지 수명만**
//   (main.ts 의 행 holds·orderPin 과 같다 — 새로 열면 사실대로 다시 잡는다).
const cardHolds = new Map<string, CardHold>();

//  ⚠ 순서는 여기서 따로 기억하지 않는다 — 묶음의 자리는 시간축이 준 정렬 그대로다(#2033).
//  ★ 그런데 **펼침은 «지금 사실의 함수» 를 그만뒀다**(#2534, 원준 2026-09-01 "열렸던 게 닫히고 갑자기
//   세션 단위로 쪼개진다"). 상태는 8초 폴링·실시간 스트림으로 계속 바뀌고, 세션을 하나 누르는 것만으로도
//   done 이 꺼진다 — 펼침이 그 함수면 카드가 사람 손 없이 저 혼자 열렸다 닫힌다. 그래서 자동 판정은
//   **그 카드가 처음 설 때 한 번만** 말하고, 그 뒤로는 캐럿을 누를 때까지 아무도 안 뒤집는다.

let openSet = new Set<string>();
const pastSet = new Set<string>();          // '지난 세션'을 펴 둔 프로젝트 — **페이지 수명만**(위 주석)
let olderOpen = false;                      // #5319 「이전 날짜」 펼침 — 페이지 수명만(새로 열면 늘 접힘)
let allOpen = false;                        // 「전체 프로젝트」 펼침 — 페이지 수명만(새로 열면 늘 접힘)
let binsPinned = false;                     // 아카이브·휴지통 행을 발치에 고정(#1851) — 브라우저에 기억
let pinnedSet = new Set<string>();          // ★고정 = 사람이 고른 프로젝트를 맨 위로(상민님 2026-08-19)
let appPinned = new Set<string>();          // ★고정 = 사람이 고른 앱 인스턴스를 맨 위로(#1954)
// 선택된 프로젝트인데도 사람이 **일부러 접어 둔** 것. ⚠ 종전엔 페이지 수명만 기억했다(new Set 만 두고 저장 안 함)
//  — '선택은 늘 보이는 게 기본'이라는 뜻이었지만, 실제로는 **접어도 새로고침하면 도로 열렸다**(원준 2026-08-24
//  "한 번 닫아둔 지난 세션이 계속 열려서 내가 보는 걸 가린다"). 접는 건 사람이 한 명시적 결정이라 기본값이
//  덮을 값이 아니다. 그래서 브라우저에 남긴다 — 다시 펴면 그 자리에서 지워진다(펴 두는 게 다시 기본이 된다).
let closedSelected = new Set<string>();
// 「정리」 모드(#1719 안 C, 원준 2026-08-24) — 프로젝트를 여러 개 골라 한 번에 아카이브로 보낸다.
//  ⚠ **기억하지 않는다**(페이지 수명만). 모드는 켜 둔 걸 잊으면 평소 클릭이 선택으로 먹히는 함정이라,
//   새로 열면 늘 꺼진 상태여야 한다. 사이드바를 떠나거나 끄면 고른 것도 함께 비운다.
let tidyOn = false;
const tidySel = new Set<string>();          // 고른 프로젝트 키('p:123')
let showDone = false;
let mineOnly = false;
let keyBound = false;
let stateFilter: string | null = null;    // 상태 칩 — 세션 상태 key(waiting·busy…) 하나. 새로고침하면 풀린다(잠깐 보는 렌즈)
let people: Record<string, any> = {};     // id → 멤버(표시명·아바타). 남의 세션 소유자 이름용
let inited = false;
let last: { host: HTMLElement; data: V2Data; activeKey: () => string } | null = null;

function loadSet(k: string): Set<string> { try { const a = JSON.parse(localStorage.getItem(k) || '[]'); return new Set<string>(Array.isArray(a) ? a : []); } catch (_) { return new Set<string>(); } }
//  캐시는 즉시, 서버는 디바운스 — 서버 정본인 저장소일 때만 올라간다(shellPrefsTouch, #2460).
//  호출부(핀·펼침·접힘 8군데)를 각각 고치지 않고 여기 한 자리가 덮는다.
function saveSet(k: string, s: Set<string>): void { try { if (s.size) localStorage.setItem(k, JSON.stringify([...s])); else localStorage.removeItem(k); } catch (_) { /* noop */ } shellPrefsTouch(k); }
function saveFlag(k: string, v: boolean): void { try { if (v) localStorage.setItem(k, '1'); else localStorage.removeItem(k); } catch (_) { /* noop */ } }
function init(): void {
  if (inited) return;
  inited = true;
  readStores();
  void loadPeopleAvatars().then((m) => { people = m || {}; if (last) redraw(); });
}

/**
 * 서버 정본이 캐시를 덮었다 — 그 값으로 갈아끼운다 (#2460).
 *
 * 이 모듈은 저장소를 **모듈 상태(Set·플래그)로 한 번 읽어** 들고 돈다. 부팅 뒤에 서버 정본이 도착해
 *  캐시가 바뀌어도, 다시 읽지 않으면 화면은 이 브라우저의 옛 값으로 계속 그려진다 — 그러면 서버를
 *  정본으로 올린 뜻이 없다. 사람 아바타는 다시 당기지 않는다(이미 들고 있다).
 */
export function reloadSidePrefs(): void {
  if (!inited) return;
  readStores();
  if (last) redraw();
}

/** 저장소 → 모듈 상태. init 과 reloadSidePrefs 가 **같은 자를 쓰도록** 한 곳에 둔다. */
function readStores(): void {
  openSet = loadSet(OPEN_KEY);
  try { localStorage.removeItem(PAST_KEY_LEGACY); } catch (_) { /* noop */ }   // 예전에 남긴 펼침 기록을 치운다
  closedSelected = loadSet(SELCLOSED_KEY);
  try { localStorage.removeItem(ALL_KEY_LEGACY); binsPinned = localStorage.getItem(BINS_KEY) === '1'; } catch (_) { /* noop */ }
  pinnedSet = loadSet(PIN_KEY);
  appPinned = loadSet(APP_PIN_STORE);
  grpClosed = loadSet(GRPCLOSED_STORE);
  grpOpened = loadSet(GRPOPENED_STORE);
  try { groupProj = localStorage.getItem(GROUP_STORE) === 'proj'; } catch (_) { /* 못 읽어도 종전 축으로 돈다 */ }
  try { invitedUp = localStorage.getItem(INVITED_STORE) !== 'off'; } catch (_) { /* 못 읽으면 기본(켬) */ }
  try { showDone = localStorage.getItem(DONE_KEY) === '1'; mineOnly = localStorage.getItem(MINE_KEY) === '1'; } catch (_) { /* noop */ }
  try { localStorage.removeItem(LENS_STORE_LEGACY); } catch (_) { /* noop */ }
  foldClosed = loadSet(FOLD_CLOSED_STORE);
}

/** 도는 세션 = tmux 에 살아 있는 박스. / 지난 세션 = 되살릴 수 있는 것 전부(중단됨·종료됨·메모리 부족·기록만). views.ts 가 정의한다. */
const isLive = isLiveSess;
const isPast = isPastSess;
// 상태 key → 표시어. SESS_STATES 에 없는 'log'(중앙 기록만 남은 대화)까지 덮는다.
const stLabel = (k: string): string => (SESS_STATES[k] ? SESS_STATES[k].label : k === 'log' ? '기록' : k);
/** 세션 행에 쓸 글 — 규칙은 lib/sess-name.ts 한 벌이다(세션 머리줄도 같은 것을 부른다, #3870). */
export function sessText(s: Sess, projName: string): SessFace {
  return sessNameFace({ id: s.id, label: s.label, labelSource: s.raw?.labelSource,
    work: sessWork(s, projName), harness: s.raw?.harness, human: s.raw?.labelSource === 'human' },
    keepSessionLabel(s) ? '' : projName);
}
// ★내 세션인가 — 얼굴(남의 세션 표시)과 보관(×)이 **같은 판정**을 써야 한다(상민님 2026-08-19:
//  "윤상민 아바타 같은 게 있는데 왜 있는지 모르겠고, 그것 때문인지 x 버튼이 보이질 않음").
//  종전엔 둘 다 s.owned 만 봤는데, 그 값이 한 번이라도 false 로 오면 **내 세션에 내 얼굴이 뜨고
//  보관 단추는 사라지는** 짝이 된다 — 사용자가 본 그림이 정확히 그것이다. 그래서 소유자 id 로도 확인한다.
const meId = (): string => String((state.me && state.me.userId) || '');
// '내 세션인가' 는 views.ts 의 isMineSess 한 벌뿐이다(#1875) — 여기 사본을 두면 「확인할 것」 배지와
//  목록이 서로 다른 규칙으로 세는 일이 다시 생긴다.
const isMine = (s: Sess): boolean => isMineSess(s);
const rankOf = (k: string) => (SESS_STATES[k] ? SESS_STATES[k].rank : 9);
/** 사이드바 세션 정렬 — 상태 순위(답 기다림이 위) 다음 최근 순. **'맨 위 세션'의 정의는 여기 하나뿐**이다
 *  (라우터가 프로젝트 → 세션으로 보낼 때도 이걸 쓴다 — 사이드바에서 보이는 순서와 어긋나면 안 된다). */
export const bySeen = (a: Sess, b: Sess) => rankOf(a.stateKey) - rankOf(b.stateKey) || b.lastSeen - a.lastSeen;
const when = (ms: number) => (ms ? relTime(new Date(ms).toISOString()) : '');
function ownerName(s: Sess): string {
  if (s.owned) return '나';
  const id = String((s.raw && s.raw.owner) || '');
  const m = people[id];
  return (m && m.display_name) || id || '?';
}

// ── 프로젝트 행 하나의 재료: 도는 세션 · 지난 세션 · 마지막 작업 시각 · 내 것인가 ──
interface Row { key: string; proj: Proj | null; live: Sess[]; past: Sess[]; lastWork: number; mine: boolean; done: boolean; fresh: boolean; archived: boolean; trashed: boolean; }

// ── 방금 만든 프로젝트는 잠깐 맨 위 (원준 2026-08-20 신고) ──────────────────────
//  사이드바 순서는 '마지막 작업 시각'인데 갓 만든 프로젝트는 그 값이 0이다 — 그래서 만들자마자
//  「전체 프로젝트」 접힌 묶음 뒤로 사라져 화면에서 찾을 수가 없었다(신고자는 검색으로 찾아야 했다).
//  생성 시각을 그 자리에 **잠깐** 세워 둔다: 정렬 앞 + 「진행 중」에 노출. 시간이 지나면 스스로 가라앉는다
//  (★고정은 사람이 거는 것이므로 자동으로 건드리지 않는다 — 자동 고정은 목록을 영구히 늘린다).
const FRESH_MS = 2 * 60 * 60 * 1000;
/** 생성 후 FRESH_MS 안이면 그 생성 시각(ms), 아니면 0. */
function freshMs(p: Proj | null): number {
  if (!p || !p.created_at) return 0;
  const t = Date.parse(String(p.created_at));
  if (!(t > 0)) return 0;
  return Date.now() - t < FRESH_MS ? t : 0;
}

function buildRows(data: V2Data): Row[] {
  const me = String((state.me && state.me.userId) || '');
  const byProj = new Map<number, Sess[]>();
  const noProj: Sess[] = [];
  // 휴지통에 있는 세션(#1851)은 트리의 재료가 아니다 — 휴지통 화면에만 있다.
  //  #5579 — AI · 예약 작업이 연 세션은 트리의 재료가 아니다(main.ts sideInstances ① 머리말).
  for (const s of data.sessions) { if (isTrashedSess(s) || isMachineOpened(s)) continue; if (s.projectId) { const arr = byProj.get(s.projectId) || []; arr.push(s); byProj.set(s.projectId, arr); } else noProj.push(s); }
  const lastOf = (arr: Sess[]) => arr.reduce((m, s) => Math.max(m, s.lastSeen || 0), 0);
  const rows: Row[] = data.projects.map((p) => {
    const all = byProj.get(p.id) || [];
    const fresh = freshMs(p);
    return { key: 'p:' + p.id, proj: p, live: all.filter(isLive).sort(bySeen), past: all.filter(isPast).sort((a, b) => b.lastSeen - a.lastSeen),
      // 갓 만든 프로젝트는 생성 시각을 '마지막 작업'으로 친다 — 세션이 아직 없어도 맨 위에 선다.
      lastWork: Math.max(lastOf(all), fresh), done: p.status_category === 'done', fresh: fresh > 0, archived: isArchivedProj(p), trashed: isTrashedProj(p),
      mine: !!me && (p.created_by === me || (p.member_ids || []).includes(me)) };
  });
  // 프로젝트 없는 세션 — 가짜 프로젝트 한 줄로 같은 정렬에 섞는다(맨 아래 고정이면 프로젝트 수백 개 밑에 묻힌다).
  //  ⚠ 도는 게 하나도 없어도 이 줄은 선다(#1808) — 종전엔 loose.length 로만 세워서, 프로젝트에 안 붙은 세션이
  //   전부 멈추는 순간 그 묶음이 통째로 사라졌다. dev 실측으로 그게 가장 큰 덩어리였다(멈춘 세션 202건 중 183건).
  const loose = noProj.filter(isLive).sort(bySeen);
  const loosePast = noProj.filter(isPast).sort((a, b) => b.lastSeen - a.lastSeen);
  if (loose.length || loosePast.length) rows.push({ key: 'p:0', proj: null, live: loose, past: loosePast, lastWork: lastOf(noProj), done: false, fresh: false, archived: false, trashed: false, mine: true });
  return rows;
}

// ── 사이드바 정렬을 밖에서도(#1749 상단바 프로젝트 연결 드롭다운) — 트리와 **같은 순서**(마지막 작업 시각 ↓ → updated_at ↓).
//  완료 프로젝트는 뒤로 보낸다(트리는 기본 숨김이라 "보이는 순서"가 곧 미완료 순서 — 드롭다운은 숨기는 대신 가라앉힌다).
export function projectOrder(data: V2Data): Array<{ proj: Proj; done: boolean; mine: boolean; lastWork: number }> {
  const byWork = (a: Row, b: Row) => b.lastWork - a.lastWork || String((b.proj && b.proj.updated_at) || '').localeCompare(String((a.proj && a.proj.updated_at) || ''));
  return buildRows(data).filter((r) => r.proj && !r.archived && !r.trashed)   // 보관·버린 프로젝트는 연결 후보가 아니다(#1851)
    .sort((a, b) => Number(a.done) - Number(b.done) || byWork(a, b))
    .map((r) => ({ proj: r.proj as Proj, done: r.done, mine: r.mine, lastWork: r.lastWork }));
}

// ── 그리기 ──
/** 셸이 주는 배선 — 트리 안에서 셸의 일(탭·화면)을 해야 할 때만 쓴다(지금은 [＋ 새 세션] 하나). */
export interface SideHooks {
  /** #3870 — 내가 초대받은 세션 수(휴지통 제외). 0 이면 「초대받은 세션」 토글을 안 세운다. */
  invitedCount?: () => number;
  /** #3870 — 그 토글을 눌렀다. 목록 재료(sideInstances)부터 다시 세워야 한다 — 셸이 그린다. */
  onInvitedToggle?: () => void;
  onNewSession?: (projectId: number) => void;
  /** 세션 이름 바꾸기(더블클릭 인라인 편집) — 서버 반영 + 탭·대화창·우패널까지 셸이 갱신한다. */
  onRenameSession?: (sessionId: string, label: string) => Promise<void>;
  /** 프로젝트 줄을 더블클릭해 고친 이름 — 세션과 같은 자리·같은 편집기(원준 2026-08-24). */
  onRenameProject?: (projectId: number, name: string) => Promise<void>;
  /** 세션을 '지난 세션'으로 보냄(보관) — tmux 만 내리고 복원 좌표는 남긴다. 목록 재적재는 셸이 한다.
   *  휴지통으로 보내기·프로젝트 아카이브(#1851)도 같은 훅을 쓴다 — 어느 쪽이든 '서버가 바뀌었으니 다시 읽어라'다. */
  onArchived?: (sessionId?: string) => void;   // id 가 오면 그 세션은 **즉시** 지난 세션 취급(보관 ×)
  /** [새 작업] — **늘 새 탭**에 홈(시키는 자리)을 연다. 이미 열린 홈 탭으로 되돌아가지 않는다(그러면 쓰던 걸 덮는다). */
  onNewTask?: () => void;
  /** 통합검색(⌘K) 열기 — 지식·프로젝트·자료·세션·세션이력을 한 칸에서(web/v2/omni.ts). */
  onSearch?: () => void;
  /** 뒤로/앞으로 — 브라우저 히스토리. can* 는 켜짐 판정(셸이 히스토리 위치를 센다). */
  onBack?: () => void;
  onForward?: () => void;
  navState?: () => { back: boolean; forward: boolean };
  /** 상단 탭의 정본 상태를 좌측 '열린 앱' 목록으로 투영한다. */
  instances?: () => SideInstance[];
  onActivateInstance?: (id: string, route?: string) => void;
  onCloseInstance?: (id: string) => void;
  onOpenProject?: (projectId: number) => void;
  /** 뒤로·앞으로·검색 줄을 사이드바 대신 여기(데스크톱 창 맨 윗줄)에 건다 — null 이면 종전대로 사이드바 맨 위(#1954). */
  navHost?: () => HTMLElement | null;
  /** 앱 인스턴스 고정이 바뀌었다 — 목록을 다시 계산해야 한다(정렬은 main 이 안다). */
  onPinChanged?: () => void;
  /** #2016 — 레일이 고른 구역(홈 · AI 세션 · 프로젝트 · 위키). 없으면 홈(종전 화면 그대로). [확인할 것] 구역은 #4180 에서 걷었다. */
  section?: () => RailSection;
  /** #4632 — 이 사이드바의 주인(lib/side-owner): 구역이면 위 section 의 목록, 앱이면 그 앱의 사이드바. 없으면 활성 키로 잰다(셸이 아닌 임베더 · 시험). */
  owner?: () => SideOwner;
  /** #4158 · #4233 2안 — [AI 세션] 사이드바에서 묶기 기준 · 카드 · 줄을 골랐다(sess-scope.ts). 셸이 가운데 전체 목록을 그 값으로 다시 그린다 — 없으면 그리로 간다. */
  onSessProject?: (opts?: { keepDrawer?: boolean }) => void;
  /** #4553 — 「세션 이력」 사이드바에서 골랐다(범위는 hist-side.ts 가 액자에 알린다). 셸은 폰 서랍만 닫는다 — keepDrawer 면 그대로 둔다. */
  onHistPick?: (opts?: { keepDrawer?: boolean }) => void;
  /** #2016 — 레일 여닫기. 슬랙처럼 **맨 윗줄 맨 왼쪽**(패널 아이콘)에 선다 — navHost 가 없는 브라우저에서만 여기 그린다
   *  (데스크톱은 창 맨 윗줄의 ☰ 자리가 이미 그 단추다). */
  onToggleRail?: () => void;
  railHidden?: () => boolean;
}

export interface SideInstance {
  id: string;
  title: string;
  active: boolean;
  icon: 'home' | 'chat' | 'inbox' | 'link' | 'import' | 'archive' | 'trash' | 'liv' | 'proj' | 'wiki' | 'ctx' | 'sys' | 'learn' | 'web' | 'sess' | 'term' | 'src' | 'tags' | 'app' | 'builder' | 'buildsess' | 'agent' | 'lock' | 'agile';
  state?: string;
  meta?: string;
  /** 소속 프로젝트 — 이름 하나만. 스페이스 › 리스트 계층은 좁은 줄에서 읽히지 않아 걷었다(#1954). self=이 화면이 그 프로젝트다. */
  project?: { id: number; name: string; self?: boolean } | null;
  /** 프로젝트가 없는 세션의 소속 줄에 표시할 실행 모드. */
  livelyMode?: SessionLivelyMode;
  /** 이 행이 속한 묶음의 이름 — '지금 볼 것' 또는 날짜(오늘·어제·M월 D일). 목록은 이 순서로 나뉜다(#1954). */
  group?: string;
  /** 상태 점(#1954) — busy·waiting·done 만. 없으면 조용한 행이다. */
  status?: { key: string; label: string } | null;
  /** 사람이 맨 위로 고정했는가(#1954). */
  pinned?: boolean;
  /** 세션 행의 둘째 줄 — 내가 마지막으로 시킨 말(#2016 6차, last-ask.ts). 아직 모르면 null. */
  ask?: string | null;
  /** 남의 세션이면 그 주인(#2026). 내 것이면 null — 전부 내 얼굴이면 아무것도 구분하지 못한다.
   *  왜 필요한가: 이 목록의 세션 줄기는 `!s.owned` 로 남의 세션을 거르지만, **열어 둔 창**은 소유자를 보지 않는다
   *   (보고 있는 화면이 목록에 없으면 그게 고장이므로 — sideInstances ③). 그래서 남의 세션이 여기 설 길이 있는데
   *   행에는 그걸 말해 주는 표식이 없어 "내가 만들지도 않은 게 왜 뜨지"가 됐다(상민님 2026-08-26).
   *   프로젝트 트리 행은 이미 같은 얼굴을 달고 있다(sessRow) — 두 목록이 같은 사실을 같은 방식으로 말한다. */
  owner?: { id: string; name: string } | null;
  /** 「리브가 한 일」 묶음에 설 줄인가 — 시킨 프로젝트를 모르는 위탁 워커(#4551, lib/liv-work isLooseLivWork). */
  liv?: boolean;
  /** 「초대받은 세션」 층에 설 줄인가(#3870, lib/invited-up) — main.ts ①″ 이 토글이 켜져 있을 때만 단다. */
  invited?: boolean;
  /** 「초대한 세션」 층에 설 줄인가(#3870, 원준 2026-10-17) — 내 세션인데 남을 초대한 것. main.ts ①‴ 이 같은 토글로 단다. */
  hosting?: boolean;
  /** 정렬 시각(ms) — main.ts 가 **얼려 둔** 값(#1954 orderPin). 프로젝트 축이 그룹 순서를 이걸로 잰다(#2033). */
  at?: number;
  /** 묶음 안 순위 — main.ts 가 자물쇠까지 반영한 값(#3856). 점이 꺼진 채 붙들린 행도 순위를 들고 있어, 카드 자리가 이걸로 잰다. */
  rank?: number;
  /** 지난 세션인가 — 오늘 쓰고 이미 끝난 것(#2208). 홈은 이런 행도 세우되(그러지 않으면 오늘 한 일이 목록에서
   *  통째로 빠진다 — 실측 2026-08-27: 오늘 활동한 세션 16건 중 5건만 섰다) **영역은 나누지 않는다**(원준 지시).
   *  대신 행이 스스로 '지난 것'이라 말한다 — 아이콘·제목을 한 단계 낮춘 톤으로(.v2-app-inst--past). */
  past?: boolean;
  /** 이 행을 여는 주소. **홈 목록은 안 준다** — 셸이 행 키로 제 표에서 찾는다(sideRowRoute).
   *  홈에 없는 행(=[AI 세션]·[확인할 것]의 세션)만 자기 주소를 들고 온다(#2033). 없으면 셸이 못 열어
   *  아무 데도 안 가는 행이 된다 — 실측으로 밟았다. */
  route?: string;
  /** 이 행의 ×(치우기)가 **무슨 뜻인가**(#3568). 목록이 × 를 켠 뒤(RowOpts.close), 뜻은 행이 정한다.
   *  · 안 주면(undefined) 홈의 뜻 — 열린 목록에서 치우기(hooks.onCloseInstance).
   *  · null 이면 **이 행엔 × 가 없다** — 남의 세션이 그렇다(서버도 소유자만 허용한다).
   *  · 객체면 그 뜻으로 그린다 — [AI 세션] 구역은 프로젝트 트리 행과 같은 것을 싣는다(보관 · 휴지통). */
  close?: { kind: 'x' | 'trash'; label: string; title: string; run: () => void } | null;
}
// ══ #2043 — [프로젝트] 구역 = 「폴더 · 리스트」 하나 ═══════════════════════════════════
//  레일 [프로젝트]를 누르면 사이드바가 둘 떴다 — 새 셸 트리(도는 세션이 있는 프로젝트 › 세션)와, 액자 안 클래식 앱이
//  들고 온 「폴더 · 리스트」 패널. 처음엔 둘을 스위치로 갈랐다(원준 2026-08-26, 5안 중 안 3 — 지식
//  project-sidebar-unify-5-proposals-2043). 2026-09-19 원준 지시로 스위치를 걷고 **폴더 · 리스트 하나로 고정**했다 —
//  도는 세션은 [홈]·[AI 세션] 구역이 보여 준다. 클래식 패널은 액자 안에서 더는 그리지 않는다(projects/board.ts renderProjectV2Board).
//  · **리스트까지만**(프로젝트 행 없음) — 리스트를 누르면 가운데 보드가 그 리스트로 간다(#/projects2/l/<id>).
//  · 끌어다 놓기·리스트 ⋯ 메뉴는 1차에서 뺐다 — 리스트 설정은 보드 머리줄의 ⌄ 가 한다(#1067).
//  · 즐겨찾기는 이 사이드바의 그 줄에서 바로 넣고 뺀다(#3870 — 줄에 올리면 수 자리의 ★ · 우클릭 메뉴, 아래 toggleFavList).
const LENS_STORE_LEGACY = 'lively_v2_proj_lens';   // 스위치가 남긴 고른 쪽 기록 — 이제 고를 것이 없어 치운다
const FOLD_CLOSED_STORE = shellPrefStore('lively_v2_proj_fold_closed', 'list'); // 접어 둔 폴더 id
let foldClosed = new Set<string>();
let favLists: Set<number> | null = null;   // 내 즐겨찾기 리스트(#670) — 이 구역에 처음 들어올 때 한 번 당긴다
let favLoading = false;
type NewKind = 'proj' | 'list' | 'folder';
let newKind: NewKind = 'proj';             // ＋ 줄이 무엇을 만드나 — [프로젝트] 구역의 ＋ 메뉴에서 셋 중 고른다
const NEW_COPY: Record<NewKind, { ph: string; label: string }> = {
  proj: { ph: '새 프로젝트 이름을 적고 Enter', label: '새 프로젝트 이름' },
  list: { ph: '새 리스트 이름을 적고 Enter', label: '새 리스트 이름' },
  folder: { ph: '새 폴더 이름을 적고 Enter', label: '새 폴더 이름' },
};
let hooks: SideHooks = {};
/** 지금 열려 있는 이름 입력칸(아래 inlineRename). 저절로 도는 붓(render · repaintList — 폴링·last-ask·휴지통 수 등)은 renaming.skip() 을 먼저 묻는다.
 *  renderTree 를 곧바로 부르는 자리(압정 등)는 전부 클릭이라 묻지 않는다 — 누름의 blur 가 편집을 먼저 끝낸다.
 *  ⚠ 불리언이 아니라 **그 노드**를 든다(#2579): 불리언은 한 번 어긋나면 스스로 못 푼다 — 입력칸이 어떤 이유로든
 *   화면에서 뜯겨 나가면(다른 코드의 replaceChildren·탭 교체) finish 가 못 돌고 플래그가 true 로 굳어
 *   **그 뒤 모든 rename 이 조용히 막힌다**. 노드를 들고 isConnected 로 물으면 그 상태가 원리적으로 없다. */
const renaming = editHold();
// #1875 — 인원 수는 문패 배지의 근거다. 사이드바가 처음 설 때 한 번만 받아 오고(그 뒤엔 구성원이
//  바뀔 때 switcher 가 갱신 신호를 쏜다), 실패해도 화면은 그대로 선다 — 배지만 컬럼 폴백으로 남는다.
let countPulled = false;

export function drawSide(host: HTMLElement, data: V2Data, activeKey: () => string, h?: SideHooks): void {
  if (!countPulled) { countPulled = true; void refreshStatusCount(); }
  init();
  hooks = h || hooks;
  last = { host, data, activeKey };
  saveFavTop();   // 즐겨찾기·리스트가 둘 다 도착한 순간 착지 후보를 남긴다(#2061 — 다음 진입이 안 기다리게)
  render();
}
function redraw(): void { if (last) render(); }
/** 이 사이드바의 주인 — 셸이 알려 주면 그것, 아니면 활성 키로(lib/side-owner). */
function ownerNow(): SideOwner { return hooks.owner ? hooks.owner() : sideOwnerOf(last ? last.activeKey() : ''); }
watchTrashCounts(redraw);   // 「휴지통 N」의 서버 몫이 도착·변경되면 다시 그린다(#3778)
//  '내 마지막 말'이 도착했다 — 홈이면 목록만(검색칸은 살아 있는 IME 조합), 다른 구역은 그 구역을 다시 그린다.
//  ⚠ 홈만 목록 갈아 끼우기로 끝내는 이유: 홈의 붓은 hooks.instances() 를 그때 다시 읽지만, 다른 구역의
//   재료(sessAsInst)는 그 판에서 lastAsk 를 이미 읽어 굳힌 값이라 목록만 다시 그리면 새 말이 안 실린다.
watchLastAsk(() => {
  if (!last) return;
  if ((hooks.section?.() || 'home') === 'home') repaintList();
  else redraw();
});

// ★고정 — 사람이 고른 프로젝트를 목록 맨 위로. 자동으로 뭘 올려 두지 않는다(열린 세션을 자동으로 띄우던
//  줄은 2026-08-19 에 걷었다: 내가 고르지 않은 것이 자리를 차지했다). 브라우저에 남는다.
const isPinned = (key: string): boolean => pinnedSet.has(key);
function togglePin(key: string): void {
  if (pinnedSet.has(key)) pinnedSet.delete(key); else pinnedSet.add(key);
  saveSet(PIN_KEY, pinnedSet);
  renderTree();
  //  ★ 같은 압정을 **목록의 프로젝트 카드**도 쓴다(#3778) — 트리에서 꽂든 카드에서 꽂든 한 프로젝트에 압정은 하나다.
  //   그러니 한쪽에서 누르면 다른 쪽도 같은 판에서 움직여야 한다(안 그리면 목록은 다음 폴링까지 옛 자리에 선다).
  //  #4233 — 세션별 축도 이 핀을 쓴다(고정한 프로젝트는 두 축 모두 「고정」 층에 카드로 선다). 그래서 두 축 모두 다시 그린다.
  repaintList();
}

let treeEl: HTMLElement | null = null;
// ── 스크롤을 픽셀이 아니라 **내용**에 붙든다 ──────────────────────────────────
//  픽셀(scrollTop 숫자)만 되돌리면 왜 모자라나: 세션을 누르면 **그 프로젝트가 펴지고 직전에 보던 것은
//  접힌다**(projRow 의 isOpen — '선택된 프로젝트만 펼침'). 접힌 쪽이 화면 위쪽에 있었다면 그 높이만큼
//  아래 내용이 통째로 위로 밀린다. 그때 옛 scrollTop 을 그대로 앉히면 **보던 줄이 저 위로 달아난다** —
//  사람 눈에는 "누를 때마다 맨 위로 팅"으로 보인다(원준 2026-08-21).
//  그래서 다시 그리기 전에 **화면 맨 위에 걸린 행이 무엇이었는지**를 기억했다가, 그린 뒤 그 행을 같은
//  자리에 도로 앉힌다(브라우저의 scroll anchoring 과 같은 발상). 행 하나가 사라져도 되도록 후보를 몇 개 든다.
//  ⚠ 그래서 팀 원시함수 keepSideScroll(#1635 ⓑ)을 여기 쓰지 않는다 — 그건 **픽셀 값**을 되돌리는 장치라,
//   내용이 위에서 늘고 주는 이 트리에서는 되돌릴수록 어긋난다. 대신 아래 lastScroll 이 같은 구멍(트리가
//   아예 없다가 새로 생기는 경우)을 막는다.
type Anchor = { keys: string[]; delta: number };
const qEsc = (k: string): string => ((window as any).CSS && CSS.escape ? CSS.escape(k) : k);
let lastScroll = 0;                       // 트리가 통째로 사라졌다 다시 생길 때의 마지막 자리

function anchorRead(): Anchor | null {
  if (!treeEl || !treeEl.isConnected) return null;
  const top = treeEl.getBoundingClientRect().top;
  const keys: string[] = [];
  let delta = 0;
  for (const n of Array.from(treeEl.querySelectorAll<HTMLElement>('[data-nav]'))) {
    const b = n.getBoundingClientRect();
    if (b.bottom <= top + 1) continue;                    // 화면 위로 지나간 행
    if (!keys.length) delta = b.top - top;                // 맨 위에 걸린 행의 어긋남을 그대로 보존
    keys.push(String(n.dataset.nav || ''));
    if (keys.length >= 6) break;                          // 그 행이 사라졌을 때를 대비한 후보들
  }
  return keys.length ? { keys, delta } : null;
}

function anchorApply(a: Anchor | null): boolean {
  if (!a || !treeEl) return false;
  for (const k of a.keys) {
    const n = treeEl.querySelector<HTMLElement>(`[data-nav="${qEsc(k)}"]`);
    if (!n) continue;
    treeEl.scrollTop += (n.getBoundingClientRect().top - treeEl.getBoundingClientRect().top) - a.delta;
    return true;
  }
  return false;
}
let countEl: HTMLElement | null = null;
let filterOpen = false;            // [필터] 팝오버 — 열림은 잠깐의 상태라 브라우저에 기억하지 않는다
let outsideBound = false;

// 위계 아이콘 — 프로젝트는 폴더(펼치면 열린 폴더), 세션은 말풍선. 같은 24 뷰박스·현재색 스트로크(붓은 하나).
// 핀 아이콘 경로 — Lucide 의 pin(ISC). **우리가 그리지 않는다.**
//  종전엔 손으로 그린 도형이었는데 가운데 축이 세 개로 갈라져 있었다(원준 2026-08-23 "좌우대칭도 안 맞고
//  그냥 너무 이상해"). 실측: 머리 x 9~15(중심 12) · 몸통 가로대 6.5~16.5(중심 11.5) · 바늘 10~12(중심 11).
//  아이콘은 1px 어긋남이 '뭔가 이상하다'로 읽히는 자리라, 눈대중 대신 검증된 세트의 경로를 그대로 쓴다
//  (서비스 로고를 공식 마크로 바꾼 것과 같은 규율 — svc-logos.ts).
//  ⚠ 바늘과 몸통을 **따로** 둔다: 고정됨(on)일 때 몸통만 채워지고 바늘은 선으로 남아야 핀으로 읽힌다.
//  압정(#3870, 원준 2026-10-05 «핀 지금 아이콘 너무 별로야») — 종전 그림(곧게 선 압정)은 13px 에서 머리의 굴곡이 뭉개져 뭔지 안 읽혔다.
//   비스듬히 꽂힌 압정으로 바꾼다: 몸통은 직선 여섯 개라 작은 크기에서도 꼴이 선다. 바늘 · 머리 선은 따로 둔다(선이라 채움으로는 안 그려진다).
//   메뉴의 압정(lib/icon-paths ICONS.pin)과 같은 그림이다 — 한쪽만 바꾸면 같은 동작이 두 그림을 갖는다.
const PIN_NEEDLE = 'M9 15l-4.5 4.5 M14.5 4l5.5 5.5';
const PIN_BODY = 'M15 4.5l-4 4l-4 1.5l-1.5 1.5l7 7l1.5-1.5l1.5-4l4-4';

type GlyphKind = 'liv' | 'folder' | 'folder-open' | 'chat' | 'ask' | 'home' | 'inbox' | 'link' | 'import' | 'archive' | 'trash' | 'sess'
  | 'proj' | 'projMini' | 'projNone' | 'projNew' | 'sessNew';
function glyph(kind: GlyphKind, cls: string): SVGElement {
  //  #4233: 그림은 lib/icon-paths.ts 한 벌에서만 온다. 여기 있던 예비 표는 걷었다(표에 없으면 다른 모양이 나오던 길).
  //   표에 없는 이름은 icon() 과 같이 「앱」 그림으로 떨어진다(d 가 빈 path 를 그리지 않는다).
  //   열린 폴더는 접힌 폴더와 같은 자리(x 3~21 · y 5~20)를 쓰고 왼쪽 세로선까지 그린다. 16px 에서 납작하게 잘려 보이지 않는다.
  return sv('svg', { viewBox: '0 0 24 24', class: cls, 'aria-hidden': 'true' }, sv('path', { d: iconPath(kind) }));
}

let appListEl: HTMLElement | null = null;


//  아이콘은 **무엇인가**(세션·프로젝트·위키)만 말한다 — 상태는 오른쪽 점이 전담한다(#1954 2차).
//  둘이 같은 사실을 두 번 칠하면 목록이 알록달록해지고 정작 점이 안 읽힌다.
function instanceIcon(inst: SideInstance): SVGElement {
  const cls = 'v2-app-inst-ic';
  if (inst.icon === 'home') return glyph('home', cls);
  if (inst.icon === 'chat') return glyph('chat', cls);
  if (inst.icon === 'inbox') return glyph('inbox', cls);
  if (inst.icon === 'link' || inst.icon === 'import') return glyph(inst.icon, cls);   // #6559 가져오기 = import
  if (inst.icon === 'archive' || inst.icon === 'trash') return glyph(inst.icon, cls);
  //  'app' = 무엇인지 모르는 앱 화면(라이블리 앱). 종전엔 프로젝트 그림(폴더)으로 접었는데, 프로젝트 그림이 과녁이 된 뒤로
  //   (#4233 원준 2026-10-04) 프로젝트가 아닌 줄이 프로젝트처럼 보였다. 「앱」 그림(사각 넷)으로 그린다.
  if (inst.icon === 'app') return icon('apps', cls);
  //  앱빌더 · 앱빌딩 세션(#4632) — 그림 표의 이름 그대로(망치 든 격자 · 망치 든 말풍선).
  if (inst.icon === 'builder' || inst.icon === 'buildsess') return icon(inst.icon, cls);
  if (String(inst.icon).startsWith('app-')) return icon(inst.icon, cls);   // #4769 구성원 앱이 선언한 그림(등록한 이름) — 표의 그림처럼 iconPath 로
  return appIcon(inst.icon as 'term' | 'proj' | 'wiki' | 'ctx' | 'sys' | 'learn' | 'liv' | 'sess' | 'web' | 'src' | 'tags', cls);
}


/**
 * 좌측의 정본은 프로젝트 트리가 아니라 **열린 앱 인스턴스**다(#1883).
 * 상단 탭의 상태 기계는 화면·터미널 DOM 보존을 위해 남겨 두되, 사람이 보는 목록은 이 한 곳으로 합친다.
 */
/** 세션 행의 둘째 줄 — **소속 프로젝트 이름**(원준 2026-10-17: «핀을 했을 때에는 밑에 프로젝트 이름이 뜨거든? 이렇게 할 이유가 없는 것
 *  같고 그냥 항상 프로젝트 이름이 뜨는 게 맞는 것 같아»). 종전(#2016 6차)엔 날짜 카드만 «내 마지막 말» 이었고 「고정」·「초대받은」 카드는
 *  프로젝트명이라 같은 목록 안에서 줄의 뜻이 자리마다 달랐다. 이제 두 줄 구조의 세션 줄은 어디서든 둘째 줄이 소속이다.
 *  마지막 말은 버리지 않고 툴팁으로 내린다. 단추가 아니다 — 행 전체가 세션을 연다. */
function projLineEl(inst: SideInstance): HTMLElement {
  const has = !!(inst.project && !inst.project.self);
  const name = has ? inst.project!.name : inst.livelyMode && inst.livelyMode !== 'normal' ? unassignedSessionCopy(inst.livelyMode).title : NO_PROJECT_NAME;
  return el('span', { class: 'v2-app-inst-meta v2-app-inst-pj', title: name + (inst.ask ? '\n내가 마지막으로 한 말 — ' + inst.ask : '') },
    glyph(has ? projGlyph(11) : 'projNone', 'v2-app-inst-ask-ic'), el('span', { class: 'v2-app-inst-askt', text: name })) as HTMLElement;
}

/** 열린 앱 한 줄. 목록을 그리는 두 자리(첫 렌더 · 검색 중 부분 갱신)가 같은 붓을 쓴다.
 *  ⚠ `one` = **한 줄 구조**(#2033 상민님). 프로젝트 축에서는 머리글이 이미 프로젝트를 말하므로 둘째 줄이 통째로 빈다 —
 *   정보가 줄었으니 줄도 줄인다. 그때 사라지는 것(소속·주인·시각·상태어)은 툴팁이 받는다. */
interface RowOpts {
  /** 한 줄 구조 — 프로젝트 축(머리글이 소속을 이미 말한다). */
  one?: boolean;
  /** 압정·× 를 그리나. **목록의 성질**이 정한다(아래 renderSessions 머리말) — 행의 성질이 아니다. */
  pin?: boolean;
  close?: boolean;
  /** 오른쪽 고정 칸 두 개(상태점 · 압정)를 쓴다 — 손을 얹으면 상태점 칸에 압정, 압정 칸에 더보기(완료 · 휴지통)가 선다.
   *  「고정」 세션 카드(#5577)와 프로젝트별 축의 카드 줄(#6692)이 켠다. 세션별 축의 날짜 카드 줄은 종전 그대로다. */
  pinnedMenu?: boolean;
}
let pinnedMenuOutsideBound = false;
function bindPinnedMenuOutside(): void {
  if (pinnedMenuOutsideBound) return;
  pinnedMenuOutsideBound = true;
  document.addEventListener('pointerdown', (e) => {
    if ((e.target as Element | null)?.closest?.('.v2-app-inst-more')) return;
    document.querySelectorAll<HTMLDetailsElement>('.v2-app-inst-more[open]').forEach((menu) => { menu.open = false; });
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    document.querySelectorAll<HTMLDetailsElement>('.v2-app-inst-more[open]').forEach((menu) => {
      menu.open = false;
      menu.querySelector<HTMLElement>('summary')?.focus();
    });
  });
}
function appRowEl(inst: SideInstance, o: RowOpts = {}): HTMLElement {
  const one = !!o.one, canPin = o.pin !== false;
  //  × 를 그리나 — **목록이 켜고(o.close), 행이 끈다**(inst.close === null). 뜻은 행이 들고 오고(act),
  //   안 들고 오면 홈의 뜻이다. 아래 `--plain`(행 조작이 없는 목록)도 이 판정을 그대로 쓴다 —
  //   × 가 안 서는 행에서 상태 점을 호버에 숨기면 그 자리가 빈다.
  const act = inst.close;
  const canClose = o.close !== false && act !== null;
  const pinRail = !!o.pinnedMenu;
  const pinnedMenu = pinRail && canClose;
  if (pinnedMenu) bindPinnedMenuOutside();
  //  ★ 내 세션 줄의 단추는 둘이다(#3870, 원준 2026-10-05): **✓ 완료**(목록에서 내리고 태스크를 끝낸다 — 종전 × 의 자리) ·
  //   **휴지통**(도는 세션이면 멈추고 버린다). 종전엔 × 하나였고 휴지통은 지난 세션 줄에만 있어, 잘못 만든 세션을 버리려면
  //   «치우기 → 지난 세션 화면에서 찾기 → 휴지통» 을 거쳐야 했다. 남의 세션 · 세션 아닌 줄은 종전 그대로(× 하나)다.
  //  ⚠ 줄이 제 뜻을 들고 온 목록(inst.close — 카드 안 «지난 세션» 전량 줄의 휴지통 등)은 그 뜻 그대로 둔다: 거기 맨 오른쪽은
  //   이미 휴지통이라, ✓ 로 갈아 끼우면 버리려던 손이 태스크를 끝낸다.
  const mySess = canClose && act === undefined && inst.icon === 'chat' && inst.id.startsWith('sess:') && !inst.owner && last
    ? (findSessIn(last.data.sessions, inst.id.slice(5)) || null) : null;
  const acts = mySess && isMine(mySess) && !isTrashedSess(mySess) ? mySess : null;
  //  남의 세션이면 주인 얼굴(#2026) — 이름은 이 목록이 이미 쓰는 people 맵이 가장 정확하다(main 은 폴백만 준다).
  const ownerNm = inst.owner ? ((people[inst.owner.id] && people[inst.owner.id].display_name) || inst.owner.name || inst.owner.id) : '';
  const tip = [
    inst.title,
    inst.owner ? `${ownerNm}의 세션 — 내가 열어 둬서 목록에 있습니다` : '',
    inst.past ? '지난 세션 — 이어서 할 수 있어요' : '',
    one ? [inst.status ? inst.status.label : '', inst.at ? when(inst.at) : ''].filter(Boolean).join(' · ') : '',
    one && inst.ask ? '내가 마지막으로 한 말 — ' + inst.ask : '',   // 한 줄 모드에선 둘째 줄이 없으니 툴팁이 받는다(#2016 6차)
  ].filter(Boolean).join('\n');
  return el('div',
    //  ⚠ `--plain` = **행 조작이 없는 목록**(압정·× 안 그림). 그 CSS 가 '상태 점은 호버에도 안 숨는다'를
    //   이미 갖고 있다 — 홈에서 점이 숨는 건 그 자리를 × 가 받기 때문이고, 받을 것이 없으면 숨을 이유도 없다.
    { class: 'v2-app-inst' + (one ? ' v2-app-inst--1' : '') + (acts && !pinnedMenu ? ' v2-app-inst--acts' : '') + (pinRail ? ' v2-app-inst--pinmenu' : '') + (pinnedMenu ? ' v2-app-inst--has-menu' : '') + (!canPin && !canClose ? ' v2-app-inst--plain' : '') + (inst.active ? ' on' : '') + (inst.status ? ' st-' + inst.status.key : '') + (inst.past ? ' v2-app-inst--past' : '') + (inst.owner ? ' other' : ''), role: 'listitem', 'data-instance': inst.id, 'data-anch': inst.id, 'data-ctx': 'inst' },
    el('button', { class: 'v2-app-inst-open', type: 'button', title: tip, 'aria-current': inst.active ? 'page' : null,
      onclick: () => hooks.onActivateInstance?.(inst.id, inst.route) },
      instanceIcon(inst), el('span', { class: 'v2-app-inst-title', text: inst.title })),
    //  얼굴은 **둘째 줄 왼쪽 여백**에 선다 — 첫 줄 아이콘 바로 아래 빈자리라 새로 폭을 먹지 않고,
    //   첫 줄 오른쪽에 겹쳐 뜨는 압정·닫기와도 부딪히지 않는다.
    //  ⚠ 한 줄 모드(#2033)에는 **다른 부품**을 쓴다 — 위 얼굴은 `grid-row: 2` 에 사는데 그 줄이 없어서,
    //   그대로 그리면 빈 둘째 줄이 되살아나 행 높이가 두 축에서 어긋난다. 그래서 한 줄 모드는 첫 줄 오른쪽
    //   **제 칸**(grid-column 3)에 세운다 — 상태 점 왼쪽, 압정·× 와 안 겹치는 자리다(#3778).
    inst.owner && !one ? personFace(inst.owner.id, 'v2-app-inst-face', ownerNm) : null,
    inst.owner && one ? personFace(inst.owner.id, 'v2-app-inst-face1', ownerNm) : null,
    //  상태 = **점 하나**. 글자는 줄을 먹어 제목이 잘렸다(#1954 2차) — 색으로 가르고 이름은 툴팁·읽어주기에 남긴다.
    //  작업 중(파랑·깜빡임) · 확인 필요(노랑) · 작업 완료(초록). 확인한 완료는 점이 없다.
    inst.status
      ? el('span', { class: 'v2-app-inst-st', 'data-st': inst.status.key, title: inst.status.label,
          role: 'img', 'aria-label': inst.status.label })
      : null,
    //  압정 — 고른 것만 맨 위로(#1954). 호버·고정 상태에서만 보인다(늘 보이면 행마다 단추 둘이 늘어선다).
    !canPin ? null : el('button', { class: 'v2-app-inst-pin' + (inst.pinned ? ' on' : ''), type: 'button', 'aria-pressed': String(!!inst.pinned),
      'aria-label': inst.pinned ? `「${inst.title}」 고정 해제` : `「${inst.title}」 위에 고정`,
      title: inst.pinned ? '고정 해제' : '위에 고정 — 맨 위로 올려 둡니다',
      onclick: (e: Event) => { e.preventDefault(); e.stopPropagation(); toggleAppPin(inst.id, e); } },   // 사건을 넘긴다 — 포인터인지 키보드인지 가르려고(Emil 안 04)
      sv('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }, sv('path', { d: PIN_NEEDLE }), sv('path', { d: PIN_BODY }))),
    //  × 는 **이 목록 안에서는** 어느 행에나 있고 뜻도 하나다 — 목록에서 치우기(#1954).
    //  ⚠ 그 '하나의 뜻'은 **목록마다** 다르다(#3568): 홈은 열린 목록에서 치우기지만, [AI 세션]은 전수 명부라
    //   치울 목록이 없다 — 거기서는 행이 프로젝트 트리와 같은 뜻(보관 · 휴지통)을 들고 온다(inst.close).
    //  휴지통(#3870) — 손을 얹었을 때만, **맨 오른쪽**. 순서는 [압정] [✓] [휴지통] 이다(원준 2026-10-05 — 첫 판은 ✓ 가 맨 오른쪽이었다).
    //   자리는 CSS 가 정한다(40-v2 .v2-app-inst--acts …) — 여기 적힌 차례(휴지통 · ✓)는 그리는 차례일 뿐이다.
    !acts || pinnedMenu ? null : el('button', { class: 'v2-app-inst-trash', type: 'button',
      'aria-label': `「${inst.title}」 휴지통으로`,
      title: isLive(acts) ? '휴지통으로 보내기 — 켜져 있는 세션이라 멈추고 보냅니다(묻고 나서). 휴지통에서 되돌릴 수 있어요'
        : '휴지통으로 보내기 — 목록에서 빠지고, 휴지통에서 되돌리거나 완전히 지울 수 있어요',
      onclick: (e: Event) => { e.preventDefault(); e.stopPropagation(); void doTrash(acts); } },
      sv('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }, sv('path', { d: ICONS.trash }))),
    pinnedMenu ? null : acts ? el('button', { class: 'v2-app-inst-close v2-app-inst-close--done', type: 'button',
      'aria-label': `「${inst.title}」 완료`,
      title: '완료 — 목록에서 내리고 태스크를 끝냅니다. 세션은 그대로 두고, 「지난 세션」 에서 다시 열 수 있어요',
      onclick: (e: Event) => { e.preventDefault(); e.stopPropagation(); doDone(acts); } },
      sv('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }, sv('path', { d: ICONS.check })))
    : !canClose ? null : el('button', { class: 'v2-app-inst-close' + (act && act.kind === 'trash' ? ' v2-app-inst-close--trash' : ''), type: 'button',
      'aria-label': act ? act.label : `「${inst.title}」 목록에서 치우기`,
      title: act ? act.title : inst.status ? '목록에서 치우기 — 하던 일은 계속되고, 상태가 바뀌면 다시 올라와요.' : '목록에서 치우기',
      onclick: (e: Event) => { e.preventDefault(); e.stopPropagation(); if (act) act.run(); else hooks.onCloseInstance?.(inst.id); } },
      act && act.kind === 'trash'
        ? sv('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' },
            sv('path', { d: ICONS.trash }))
        : sv('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }, sv('path', { d: 'M6 6l12 12M18 6L6 18' }))),
    pinnedMenu ? el('details', { class: 'v2-app-inst-more',
      ontoggle: (e: Event) => {
        const details = e.currentTarget as HTMLDetailsElement;
        if (details.open) document.querySelectorAll<HTMLDetailsElement>('.v2-app-inst-more[open]').forEach((other) => { if (other !== details) other.open = false; });
      } },
      el('summary', { 'aria-label': `「${inst.title}」 더 보기`, title: '더 보기', text: '⋯' }),
      el('div', { class: 'v2-app-inst-menu' },
        acts ? el('button', { type: 'button',
          onclick: (e: Event) => { e.preventDefault(); e.stopPropagation(); (e.currentTarget as HTMLElement).closest('details')!.removeAttribute('open'); doDone(acts); } },
          sv('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }, sv('path', { d: ICONS.check })), el('span', { text: '완료' })) : null,
        acts ? el('button', { class: 'danger', type: 'button',
          onclick: (e: Event) => { e.preventDefault(); e.stopPropagation(); (e.currentTarget as HTMLElement).closest('details')!.removeAttribute('open'); void doTrash(acts); } },
          sv('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }, sv('path', { d: ICONS.trash })), el('span', { text: '휴지통으로' }))
          : el('button', { class: act?.kind === 'trash' ? 'danger' : '', type: 'button',
              text: act ? act.label : '목록에서 치우기',
              onclick: (e: Event) => { e.preventDefault(); e.stopPropagation(); (e.currentTarget as HTMLElement).closest('details')!.removeAttribute('open'); if (act) act.run(); else hooks.onCloseInstance?.(inst.id); } }))) : null,
    //  ⚠ 한 줄 모드(#2033)에서는 둘째 줄을 **만들지 않는다** — 숨기기(display:none)로 두면 빈 그리드 행이 남아
    //   행 높이가 두 축에서 어긋난다. 소속은 머리글이, 시각·상태어는 툴팁이 말한다.
    //  둘째 줄 — 세션이면 **소속 프로젝트**(projLineEl — 마지막 말은 툴팁), 그 밖의 앱은 종전대로 프로젝트 단추.
    one ? null
      : inst.icon === 'chat'
        ? projLineEl(inst)
        : inst.project && !inst.project.self
          ? el('button', { class: 'v2-app-inst-project', type: 'button',
              title: `${inst.project.name}\n프로젝트 페이지를 엽니다`,
              onclick: () => hooks.onOpenProject?.(inst.project!.id) },
              glyph(projGlyph(12), 'v2-app-inst-project-ic'),   // #4233 — 12px 자리라 작은 과녁
              el('span', { class: 'v2-app-inst-pname', text: inst.project.name }))
          : el('span', { class: 'v2-app-inst-meta', text: inst.meta || '라이블리 앱' })) as HTMLElement;
}

// ══ 프로젝트 축 — 묶기·펼침 (#2033) ══════════════════════════════════════════
/** 한 프로젝트 묶음. rows 는 이미 정렬돼 들어온다(아래 projGroups 머리말). */
interface ProjGrp { key: string;
  /** 프로젝트 키('p:<id>') · 「지금 볼 것」 조각인가 · 「지난 세션」 접힘을 이 카드가 드나(#4551, lib/home-pins planNowCards). */
  pkey: string; now: boolean; fold: boolean;
  /** 「고정」 조각인가(#6650) — 고정한 세션만 든 카드(lib/home-pins planPinCards). 카드 키는 'pin:p:<id>'. */
  pin: boolean;
  /** 「리브가 한 일」 묶음인가(#4551) — 프로젝트가 아니라 id 는 0 이다(압정 · ＋ · [→] 가 없다). */
  liv: boolean;
  /** 프로젝트 없는 세션 카드는 실행 모드별로 갈라 표시한다. */
  looseMode?: SessionLivelyMode;
  id: number; name: string; bucket: string; rows: SideInstance[]; open: boolean; active: boolean; pinned: boolean; counts: Record<string, number>;
  /** 아직 안 끝난 줄 수 · 끝난 줄 수(#3778). 머리글이 «이 카드는 통째로 지난 것»을 말할 수 있어야 한다. */
  live: number; past: number;
  /** 카드 자리(#3856) — 묶음 안 순위 · 그 묶음에 들어온 순간의 시각(hold-rules stepCardHold). */
  rank: number; at: number }

/**
 * 접힌 카드 머리줄에 세울 얼굴 — 그 안 세션들의 주인을 **합집합**으로 (#3778, 원준 2026-09-09).
 *
 * ★ 이 합집합은 **카드가 접혀 있을 때만** 쓴다. 펴져 있으면 각 줄이 제 얼굴을 들고 있으므로
 *  머리줄의 요약은 중복이고, 그보다 나쁘게 **거짓말이 된다** — 한 프로젝트 안에서도 세션마다 공유
 *  범위가 다르기 때문이다(원준: "특정 세션만 공유할 수도 있잖아"). 펴 놓고 보면 머리줄에 있는 얼굴이
 *  어느 줄에도 없는 상태가 그대로 노출된다. **요약은 안을 못 볼 때만 값이 있다.**
 */
function grpFaces(rows: SideInstance[]): Array<{ id: string; name: string }> {
  const seen = new Map<string, { id: string; name: string }>();
  for (const r of rows) {
    if (!r.owner || seen.has(r.owner.id)) continue;
    seen.set(r.owner.id, { id: r.owner.id, name: (people[r.owner.id] && people[r.owner.id].display_name) || r.owner.name || r.owner.id });
  }
  return [...seen.values()];
}

//  펼칠 상태 = **확인 필요 · 작업 완료(미확인)** 둘뿐(상민님 2026-08-26).
//   작업 중은 「지금 볼 것」에 **서기는 하되 펴지 않는다** — 돌고 있는 건 나를 기다리는 게 아니라 알리기만 하면 되고,
//   그건 머리글의 파란 점이 이미 한다. 묶음에 들어가고 말고(=순서)는 시간축이 정하고, 펴고 접고만 여기서 가른다.
const OPENS: Record<string, true> = { waiting: true, done: true };
//  「고정」 머리글의 글자 — 행이 하나도 없이 **카드만** 고정됐을 때 쓰는 이름(#3778).
//   행이 있으면 그 행이 들고 온 묶음 이름을 그대로 쓴다(main.ts 의 PINNED_GROUP 이 곧 이 글자다).
const PINNED_BUCKET = '고정';

/** 카드 설계 한 장(lib/home-pins) → 그릴 묶음. 펼침(open)은 부르는 쪽이 정한다 — 여기서는 닫힌 채로 낸다. */
function grpOf(c: ProjCardPlan<SideInstance> & { looseMode?: SessionLivelyMode }): ProjGrp {
  //  묶음 이름 = **첫 행의 묶음**. 목록이 이미 정렬돼 있으므로 첫 행이 곧 그 카드의 가장 급한 행이다.
  const first = c.rows[0];
  const g: ProjGrp = { key: c.key, pkey: c.pkey, now: c.now, pin: c.pin, fold: c.fold, liv: c.liv, id: c.id, looseMode: c.looseMode,
    name: c.id ? (first.project as { name: string }).name : c.liv ? LIV_BUCKET_NAME
      : c.looseMode && c.looseMode !== 'normal' ? unassignedSessionCopy(c.looseMode).title : NO_PROJECT_NAME,
    //  압정은 트리와 **같은 통**(PIN_KEY · 'p:<id>')을 본다 — 한 프로젝트에 압정 하나(#3778).
    bucket: first.group || '', rows: c.rows, open: false, active: false, pinned: !!c.id && isPinned(c.pkey), counts: {}, live: 0, past: 0,
    rank: first.rank ?? QUIET_RANK, at: first.at || 0 };
  for (const r of c.rows) {
    if (r.active) g.active = true;
    if (r.past) g.past++; else g.live++;
    if (r.status) g.counts[r.status.key] = (g.counts[r.status.key] || 0) + 1;
  }
  return g;
}

/**
 * 「고정」 조각 카드(#6650, 원준 2026-12-21 «고정 란에 있는 애들 한해서 프로젝트 단위로 묶어서») — 고정한 세션을 프로젝트마다 한 장으로.
 *  나누기는 잎 모듈(lib/home-pins planPinCards)이 하고, 여기서는 그릴 묶음으로 옮기기만 한다.
 *  ★ 기본이 **펴짐**이다 — 사람이 꽂아 둔 줄이 곧 그 카드의 내용이라, 접혀 있으면 꽂은 것을 도로 가린다. 그래서 자동 판정
 *   (cardOpenVerdict — «끝난 세션만 든 카드는 접힌 채 이름만» 포함)을 타지 않는다. 사람이 접은 것만 접히고, 그 결정은 남는다
 *   (grpClosed — 이 카드는 「지금 볼 것」 조각과 달리 고정을 풀 때까지 그 자리에 서 있는 카드다).
 *  ⚠ 자리 자물쇠(cardHolds) · 줄 세우기(orderCards)도 타지 않는다 — 「고정」 층 안의 순서는 시간축이 준 그대로다(처음 나온 순서).
 */
function pinSliceGroups(cards: ProjCardPlan<SideInstance>[]): ProjGrp[] {
  return cards.map((c) => {
    const g = grpOf(c);
    g.open = !grpClosed.has(g.key);
    return g;
  });
}

/**
 * 행 목록을 프로젝트 묶음으로 접는다(#2033).
 *
 * ★ **순서와 묶음 이름은 시간축이 정한 그대로 쓴다.** main.ts 가 이미 행마다 묶음(고정 · 지금 볼 것 · 오늘 · 어제 …)을
 *  붙이고 그 순서(상태 순위 → 최신순)로 정렬해서 넘긴다. 여기서는 **먼저 나온 순서대로 프로젝트를 묶기만** 한다.
 *  그러면 프로젝트 축의 순서는 **정의상** 세션 축과 같아진다 — 한 프로젝트는 그 안에서 가장 급한 행이 서 있던 자리에 서고,
 *  묶음 이름도 그 행의 묶음이다(그 행이 목록에서 제일 먼저 나오므로).
 *  ⚠ 여기서 순서를 **지어내지** 마라. 종전 판은 '층 + 승급 순서'를 따로 지어냈다가 두 축의 순서가 갈렸다
 *   (상민님: "정렬순서도 시간순정렬일때랑 너무 다른데" · "지금 볼 것 로직은 똑같이 가져가면 되잖아").
 *  ★ 대신 **붙든다**(#3856). 카드 자리를 매 판 «첫 행» 에서 다시 뽑으면, 첫 행 하나가 해제되거나 빠지는 순간
 *   딸린 세션 전부를 데리고 카드가 이사한다(원준 2026-09-02 «중간중간 튄다»). 그래서 카드 키에도 행과 같은
 *   한 방향 자물쇠를 준다(hold-rules stepCardHold). 줄 세우기(orderCards)의 키가 세션 축과 같은 층 → 순위 → 시각이라,
 *   자물쇠가 아무것도 안 붙든 판에서는 **정의상** 세션 축의 첫 행 순서와 같다 — 위 규율은 그대로 지켜진다.
 *  ★ 「지금 볼 것」에는 **볼 일 있는 줄만** 올라간다(#4551, 원준 2026-10-04). 종전엔 카드가 첫 행의 묶음을 따라
 *   통째로 올라가, 세션이 많은 프로젝트는 하나만 돌아도 전부가 「지금 볼 것」에 섰다. 이제 그 줄만 조각 카드로 서고
 *   나머지는 제 날짜 카드에 남는다(나누기 · 사유는 lib/home-pins planNowCards 머리말). 고정한 프로젝트는 안 나눈다.
 *   ⇒ 카드는 이제 「지금 볼 것」과 날짜 묶음 사이를 **오가지 않는다**(오가는 것은 줄이고, 그 자리는 main.ts 의 행 자물쇠가 붙든다).
 *    stepCardHold 의 «보고 있으면 안 내려간다» 갈래는 고정을 푼 카드처럼 통째로 선 카드에만 남는다.
 *   ⇒ 하나만 도는 프로젝트의 나머지 카드는 흔히 끝난 세션뿐이라, #3870 규칙대로 접힌 채 이름만 선다(목록이 짧아지는 쪽).
 */
function projGroups(rest: SideInstance[], searching: boolean, hold = true): ProjGrp[] {
  const groups: ProjGrp[] = [];
  const byKey = new Map<string, ProjGrp>();
  const plans = planNowCards(rest, projPinnedId, PRIORITY_GROUP).flatMap((c) => {
    if (c.id || c.liv) return [{ ...c, looseMode: undefined as SessionLivelyMode | undefined }];
    const byMode = new Map<SessionLivelyMode, SideInstance[]>();
    for (const r of c.rows) {
      const mode = r.livelyMode || 'normal';
      if (!byMode.has(mode)) byMode.set(mode, []);
      byMode.get(mode)!.push(r);
    }
    return [...byMode].map(([mode, rows]) => ({ ...c, key: `${c.key}:${mode}`, pkey: `p:0:${mode}`, rows, looseMode: mode }));
  });
  const keys = new Set(plans.map((c) => c.key));
  for (const c of plans) {
    if (c.now) c.fold = !keys.has(c.pkey);
  }
  for (const c of plans) {
    const g = grpOf(c);
    byKey.set(g.key, g); groups.push(g);
  }

  //  ★ 카드 자리(#3856) — 위 머리말. **홈 구역에서만, 찾는 중이 아닐 때만** 기억을 건드린다:
  //   [AI 세션]·[확인할 것]의 행 묶음은 행 자물쇠를 안 거친 전수·대기 목록이고(sessAsInst), 찾는 중의 목록은
  //   걸러진 것이라 여기서 정리하면 **안 보이는 카드의 자리가 지워진다**. 그 판들은 종전대로 첫 행 순서다.
  let ordered = groups;
  //  #4233 — 세션별 축의 「고정」 층이 고정한 프로젝트 카드만 따로 묶을 때는(hold=false) 자리 기억을 안 건드린다 —
  //   일부 카드만 들고 pruneHolds 를 부르면 프로젝트별 축 카드들의 자리가 지워진다.
  if (hold && !searching && (hooks.section?.() || 'home') === 'home') {
    for (const g of groups) {
      const step = stepCardHold(cardHolds.get(g.key), { bucket: g.bucket, rank: g.rank, at: g.at, viewing: g.active, pinned: g.pinned });
      if (step.hold) cardHolds.set(g.key, step.hold); else cardHolds.delete(g.key);
      g.bucket = step.bucket; g.rank = step.rank; g.at = step.at;
    }
    pruneHolds(cardHolds, byKey);
    //  날짜 묶음끼리의 순서는 세션 축에 **처음 나온 순서** 그대로(묶음 이름을 새로 줄 세우지 않는다).
    const seq: string[] = [];
    for (const r of rest) if (r.group && !seq.includes(r.group)) seq.push(r.group);
    ordered = orderCards(groups, seq);
  }

  //  이 판에 없는 카드의 자동 걸쇠는 버린다 — 목록에서 빠진 프로젝트가 돌아오면 그때 다시 판정한다.
  for (const k of [...grpAuto]) if (!byKey.has(k)) grpAuto.delete(k);
  //  ⚠ 조각 카드의 접힘은 프로젝트별 축의 판(hold)에서만 정리한다 — 세션별 축은 고정한 카드만 들고 와서, 거기서 정리하면 전부 지워진다.
  if (hold) for (const k of [...nowClosed]) if (!byKey.has(k)) nowClosed.delete(k);
  for (const g of groups) {
    //  펼침 — 사람의 결정이 언제나 이긴다. 그 위의 자동 판정 둘은 **한 번만** 말한다(위 grpAuto 머리말).
    //  ★ 선택으로 펴진 카드는 **사람이 접을 때까지** 펴져 있다 — 트리와 같은 규율(원준 2026-08-24
    //   "프로젝트 누르면 자동으로 열렸다가 다른 프로젝트 누르면 다시 사라지는데 너무 불편함", renderTree 참조).
    //  확인 필요·완료가 있으면 펴 주되 **그 사실을 걸쇠에 남긴다** — 확인하고 나면 상태가 꺼지는데,
    //   그때 카드까지 도로 접히면 방금 읽던 자리가 눈앞에서 사라진다.
    //  ★ 끝난 세션만 든 카드는 **접힌 채 이름만**(#3870, 원준 2026-09-27) — 위 기억들을 안 본다. 잣대·사유는
    //   lib/sess-fold cardOpenVerdict 머리말. 도는 세션이 생기면 엿보기(pastPeek)를 비워, 다시 끝났을 때 또 접힌다.
    //  ★ 「지금 볼 것」 조각 카드(#4551)는 **기본이 펴짐**이다 — 그 카드는 올라온 줄 때문에 서 있으므로, 접혀 있으면
    //   올린 것을 도로 가린다. 사람이 접으면 그 카드가 서 있는 동안만 접힌다(nowClosed 머리말).
    if (g.now) { g.open = searching || !nowClosed.has(g.key); continue; }
    const allPast = !g.live && g.past > 0;
    if (!allPast) pastPeek.delete(g.key);
    const v = cardOpenVerdict({
      searching, allPast, peek: pastPeek.get(g.key),
      closed: grpClosed.has(g.key), opened: grpOpened.has(g.key), auto: grpAuto.has(g.key), active: g.active,
      asks: g.rows.some((r) => !!r.status && !!OPENS[r.status.key]),
    });
    if (v.remember === 'opened') { grpOpened.add(g.key); saveSet(GRPOPENED_STORE, grpOpened); }
    if (v.remember === 'auto') grpAuto.add(g.key);
    g.open = v.open;
  }
  return ordered;
}

/** 머리글 오른쪽의 상태 요약 — 볼 일 있는 상태마다 **점 하나**. 몇 개인지는 점의 툴팁이 말한다.
 *  #5522(상민 2026-11-16 «오른쪽에 세션 숫자 표시도 빼») — 종전엔 2개 이상이면 점 옆에 개수를 썼다(트리 v2-sums 와 같은 문법).
 *   카드 머리 끝의 줄 수 칩과 함께 숫자를 모두 걷었다. 상태(작업 중 · 확인 필요 · 완료 · 오류)는 점의 색이 말한다. */
function grpSums(g: ProjGrp): HTMLElement | null {
  const counts = g.counts;
  const part = (k: string, cls: string) => (counts[k] ? el('span', { class: 'v2-sum ' + cls, title: `${SESS_STATES[k] ? SESS_STATES[k].label : k} ${counts[k]}` },
    el('span', { class: 'v2-dot ' + cls, 'aria-hidden': 'true' })) : null);
  const w = part('waiting', 'wait'), d = part('done', 'done'), b = part('busy', 'busy');
  const x = part('error', 'err');   // #4783 — 비정상적으로 끝난 세션(꺼진 세션만 — views.ts stopDot)
  //  ★ 도는 게 하나도 없는 카드는 **속 빈 고리 하나**로 그 사실을 말한다(#3778) — 트리의 sumEl 이 같은 경우
  //   「지난 세션 n」을 그 자리에 세우는 그 규칙이다(#1808). 종전엔 이 머리글이 확인 필요·완료·작업 중만 세어서,
  //   **오늘 한 일이 전부 끝난 카드는 접혀 있는 동안 아무 말도 안 했다**(원준 2026-09-09: "구분이 안 된다").
  //  개수는 쓰지 않는다(위 part 와 같다) — 몇 개인지는 툴팁이 말한다.
  const p = (!g.live && g.past)
    ? el('span', { class: 'v2-sum past', title: `지난 세션 ${g.past}` }, el('span', { class: 'v2-dot past', 'aria-hidden': 'true' }))
    : null;
  if (!w && !x && !d && !b && !p) return null;
  return el('span', { class: 'v2-sums' }, w, x, d, b, p);
}

/** 점 하나로 말하는 차례(#6692) — 확인 필요 · 오류 · 작업 완료(아직 안 봄 · 초록) · 작업 중(파랑). 앞의 것이 있으면 뒤의 것은 안 그린다. */
const GRP_DOT_ORDER = ['waiting', 'error', 'done', 'busy'] as const;
/**
 * 프로젝트별 축 카드 머리의 상태 — **점 하나**(#6692, 원준 2026-12-22 «프로젝트 제목 도트 유지하되 두 상태 겹쳐도 하나만»).
 *  grpSums 는 상태마다 점을 하나씩 늘어놓아, 완료(초록 · 후광)와 작업 중(파랑)이 함께 있는 카드는 머리에 점 둘이 섰다.
 *  이제 가장 앞 차례의 상태 하나만 세션 줄의 점(.v2-app-inst-st)과 같은 색 · 같은 크기로 세우고, 나머지 상태와 개수는 툴팁이 말한다.
 *  자리는 CSS 가 세션 줄의 상태점 칸과 같은 세로선에 둔다(47-v2-rail .v2-pg--rail). 깜빡이지 않는다(#3870 — 깜빡임은 세션 줄의 몫).
 *  도는 세션이 하나도 없는 카드는 종전처럼 속 빈 고리(#3778)를 같은 자리에 세운다.
 */
function grpDot(g: ProjGrp): HTMLElement | null {
  const has = GRP_DOT_ORDER.filter((k) => g.counts[k]);
  const tip = has.map((k) => `${SESS_STATES[k] ? SESS_STATES[k].label : k} ${g.counts[k]}`).join(' · ');
  if (has.length) return el('span', { class: 'v2-pg-st', 'data-st': has[0], title: tip }) as HTMLElement;
  if (!g.live && g.past) return el('span', { class: 'v2-pg-st', 'data-st': 'past', title: `지난 세션 ${g.past}` }) as HTMLElement;
  return null;
}

/**
 * 프로젝트 묶음 머리글.
 *  ⚠ 접기 단추와 ＋ 는 **형제 button** 이다 — 단추 안에 단추를 넣으면 유효하지 않은 마크업이고 클릭이 겹친다.
 *  ⚠ ＋ 는 트리의 것을 그대로 재사용하되 **그리드/플렉스 밖(절대위치)** 에 띄운다 — 자리를 차지하면
 *   상태 점·개수가 오른쪽 끝에 못 붙는다(#1954 ⓑ 가 앱 행에서 이미 밟은 함정, 상민님 2026-08-26 재지적).
 */
function projGrpHead(g: ProjGrp, rail = false): HTMLElement {
  //  ⚠ `pinned` 는 **자리를 비워 두는 표식**이다 — 고정된 카드의 압정은 손을 떼도 서 있어야 하는데(그게 '고정됨'의
  //   유일한 표식이다) 압정도 ＋ 와 같은 절대위치라, 자리를 안 비우면 상태 점·개수 위에 겹쳐 앉는다(CSS .v2-pg-row.pinned).
  //  ★ 도는 세션이 하나도 없는 카드는 **카드 이름이 스스로** 그렇게 말한다(#3778 2판, 원준 2026-09-10).
  //   1판은 오른쪽 끝 속 빈 고리 하나에만 맡겼는데 그게 안 읽혔다 — 실측 셋: ⓐ 고리는 채움이 없어(6px, 테두리만
  //   #5D7197) 사이드바 바탕에 묻힌다(같은 6px 라도 «작업 중»은 채워져 있어 보인다) ⓑ **손을 얹는 순간 사라진다**
  //   (.v2-pg-row:hover .v2-sums { visibility: hidden } — 그 자리를 압정·＋·[→] 가 받는다). 목록을 훑는다는 건
  //   곧 손을 얹는다는 것이라, 정작 보려는 순간에 없다 ⓒ 카드 이름 색이 도는 카드와 **완전히 같았다**.
  //   ⇒ 신호를 **호버가 뺏어가지 않는 자리**로 옮긴다. 행이 이미 쓰는 언어(흐린 톤)를 카드에도 쓰는 것이라
  //    새 문법이 아니다. 고리는 그대로 두되(호버 전 두 번째 단서) 혼자 짊어지지는 않는다.
  const allPast = !g.live && g.past > 0;
  //  머리 툴팁의 세션 수 — 줄이 하나도 안 선 카드(#3778 5판)는 `rows` 가 비어 있으므로 접힘 안 것을 센다(안 그러면 «세션 0»).
  //   #5522 부터 이 수는 툴팁에만 있다(머리 끝의 수 칩 · 상태 점 옆 숫자를 걷었다).
  const headN = g.rows.length || g.past;
  const head = el('div', { class: 'v2-pg-row' + (g.active && !g.open ? ' act' : '') + (g.pinned ? ' pinned' : '') + (allPast ? ' past' : '') },
    el('button', { class: 'v2-pg-t', type: 'button', 'aria-expanded': String(g.open),
      title: g.name + (g.id ? `\n#${g.id} · 세션 ${headN}` : g.liv ? `\n리브가 대신 처리한 작업 ${headN} — 예약 작업이거나, 넘긴 세션에 프로젝트가 없는 것` : `\n프로젝트에 붙지 않은 세션과 화면 ${headN}`),
      //  ⚠ **두 번째 클릭은 삼킨다** — 더블클릭은 «이름 고치기»(아래 dblclick)라, 접기가 두 번 일어나면 사람이 고른
      //   접힘 상태가 편집 도중에 뒤집힌다. 첫 클릭의 접기는 그대로 둔다(단일 클릭 문법은 안 건드린다 — #2579 와 같은 처방).
      onclick: (e: MouseEvent) => { if (e.detail >= 2) return; toggleGrp(g.key, g.open, allPast); } },
      el('span', { class: 'v2-car', 'aria-hidden': 'true', text: '\u203a' }),
      //  #5522(상민 2026-11-16 «사이드바 프로젝트 그룹 왼쪽에 프로젝트 아이콘 빼. 너무 공간차지해») — 머리 그림을 걷었다.
      //   카드는 꺾쇠와 이름만으로 선다(#4233 의 과녁 · 「프로젝트 없음」 점선 원 · 리브 · 앱빌더 그림 모두). 초안 표시도 사이드바엔 없다.
      el('span', { class: 'n', text: g.name }),
      //  ★접힌 카드에만 얼굴 합집합(#3778) — 펴면 줄이 제 얼굴을 들고 있으므로 여기선 걷는다(grpFaces 머리말).
      //   최대 셋까지 겹쳐 쌓고 그 위는 +N — 넷째부터는 얼굴보다 숫자가 빠르다.
      g.open ? null : grpFacesEl(g),
      rail ? grpDot(g) : grpSums(g)),
      //  #5522(상민 2026-11-16 «오른쪽에 세션 숫자 표시도 빼») — 머리 끝의 세션 수 칩을 걷었다. 수는 머리 툴팁(«세션 N»)에만 남는다.
      //   (종전 #3778 5판 원준 2026-09-12 «개수로라도 보여야» — 줄이 하나도 안 선 카드의 접힘 안 개수 — 도 같이 걷혔다.)
    //  ★고정(#3778) — 카드째 맨 위로. 「프로젝트 없음」 묶음은 고정할 프로젝트가 없으므로 압정도 없다(트리와 같은 규율).
    g.id ? pinBtn(g.pkey, '위에 고정 — 이 프로젝트와 그 안의 세션을 통째로 맨 위로 올려 둡니다') : null,
    g.id ? newSessBtn(g.id) : null,
    //  ★프로젝트 상세로 가는 문(#3778, 원준 2026-09-09) — 종전엔 머리줄에 **이름이 눈앞에 있는데 거기로 가는 길이
    //   없었다**(눌러도 접기/펴기뿐). 그렇다고 이름 클릭을 항해로 바꾸지는 않는다: 이 줄은 습관적으로 누르는 자리라
    //   한 번 누를 때마다 가운데가 통째로 바뀌면 «접으려고 눌렀는데 화면이 바뀌었다» 가 되고, 접힘은 사람이 정해
    //   기억까지 하는 상태다(toggleGrp). 그래서 압정 ＋ 와 같은 규약으로 **손 얹었을 때만 나타나는 단추**를 하나 낸다.
    g.id ? openProjBtn(g.id, g.name) : null) as HTMLElement;
  //  더블클릭 = 이름 고치기. 트리(projRow)가 이미 쓰는 손짓 · 같은 편집기를 홈 목록에도 준다 — 종전엔 **트리에만**
  //   있어서 같은 프로젝트인데 어디서 보느냐에 따라 고칠 수 있기도 없기도 했다(원준 2026-09-09).
  if (g.id) head.addEventListener('dblclick', (e: MouseEvent) => {
    e.preventDefault(); e.stopPropagation();
    //  첫 클릭이 뒤집어 놓은 접힘을 **되돌린 뒤** 편집칸을 연다 — 이름을 고치려던 몸짓이 접힘까지 바꾸면 안 된다.
    //   toggleGrp 이 repaintList 로 이 줄을 다시 그리므로, 잡아 둔 노드가 아니라 앵커로 다시 찾는다
    //   (트리의 beginRenameProject 가 같은 사유로 같은 일을 한다).
    toggleGrp(g.key, !g.open, allPast);
    beginRenameProjGrp(g);
  });
  return head;
}

/** 접힌 카드 머리줄의 얼굴 묶음 — 셋까지 겹쳐 쌓고 그 위는 `+N`. 아무도 없으면 **아무것도 그리지 않는다**
 *  (혼자 하는 프로젝트에는 한 픽셀도 안 생긴다 — 그래야 얼굴이 보이는 것 자체가 정보가 된다). */
function grpFacesEl(g: ProjGrp): HTMLElement | null {
  const fs = grpFaces(g.rows);
  if (!fs.length) return null;
  const shown = fs.slice(0, 3);
  return el('span', { class: 'v2-pg-faces', title: `같이 보는 사람 — ${fs.map((f) => f.name).join(' · ')}` },
    ...shown.map((f) => personFace(f.id, 'v2-pg-face', f.name)),
    fs.length > shown.length ? el('span', { class: 'v2-pg-facen', text: '+' + (fs.length - shown.length) }) : null) as HTMLElement;
}

/** 홈 목록 프로젝트 카드의 [→] — 그 프로젝트 상세 화면을 연다. 자리는 압정 ＋ 와 같은 절대위치(위 projGrpHead 머리말). */
function openProjBtn(projectId: number, name: string): HTMLElement {
  return el('button', {
    class: 'v2-openb', type: 'button', 'aria-label': `[${name}] 프로젝트 페이지 열기`,
    title: '프로젝트 페이지 — 보드 · 자료 · 타임라인을 엽니다',
    onclick: (e: Event) => { e.preventDefault(); e.stopPropagation(); hooks.onOpenProject?.(projectId); } },
    sv('svg', { viewBox: '0 0 24 24', class: 'v2-newb-ic', 'aria-hidden': 'true' },
      sv('path', { d: 'M5 12h13' }), sv('path', { d: 'M13 6l6 6-6 6' })));
}

/** 홈 목록 프로젝트 카드 머리줄의 이름을 그 자리에서 고친다 — 트리의 beginRenameProject 와 같은 편집기. */
function beginRenameProjGrp(g: ProjGrp): void {
  const nameEl = document.querySelector<HTMLElement>('.v2-pg[data-anch="' + g.key + '"] .v2-pg-t .n');
  if (!nameEl) return;
  inlineRename(nameEl, { value: g.name, label: '프로젝트 이름', save: async (next) => { await hooks.onRenameProject?.(g.id, next); } });
}

/** 사람이 묶음을 접거나 폈다. 사람의 결정은 브라우저에 남고, 그 뒤로 자동 판정이 이 묶음을 안 뒤집는다. */
function toggleGrp(key: string, wasOpen: boolean, allPast = false): void {
  //  「고정」 조각 카드(#6650)는 접은 것만 적는다(기본이 펴짐 — pinSliceGroups 머리말). 끝난 세션만 든 카드여도 같은 길이다:
  //   그 카드는 «끝난 카드는 접힌 채» 규칙을 타지 않으므로 엿보기(pastPeek)가 볼 것이 없다.
  if (key.startsWith(PIN_CARD)) {
    if (wasOpen) grpClosed.add(key); else grpClosed.delete(key);
    saveSet(GRPCLOSED_STORE, grpClosed);
    repaintList();
    return;
  }
  //  「지금 볼 것」 조각 카드(#4551)도 이 페이지 동안만 — 볼 일이 생길 때마다 새로 서는 카드다(nowClosed 머리말).
  if (key.startsWith(NOW_CARD)) { if (wasOpen) nowClosed.add(key); else nowClosed.delete(key); repaintList(); return; }
  //  끝난 세션만 든 카드는 이 페이지 동안만 편다·접는다 — 기억(grpClosed·grpOpened)을 안 건드린다(pastPeek 머리말).
  if (allPast) { pastPeek.set(key, !wasOpen); repaintList(); return; }
  if (wasOpen) { grpClosed.add(key); grpOpened.delete(key); grpAuto.delete(key); }
  else { grpOpened.add(key); grpClosed.delete(key); }
  saveSet(GRPCLOSED_STORE, grpClosed);
  saveSet(GRPOPENED_STORE, grpOpened);
  repaintList();   // ⚠ **그 구역의** 붓으로 — paintAppList 는 늘 홈의 재료로 채웠다(위 listPaint 머리말)
}

/** 프로젝트 축의 목록 — 시간축과 **같은 묶음 머리글**(고정 · 지금 볼 것 · 오늘 …) 아래에 프로젝트 카드를 쌓는다.
 *  「지금 볼 것」 아래엔 볼 일 있는 줄만 든 조각 카드가 서고, 같은 프로젝트의 나머지는 제 날짜 아래 카드에 남는다(#4551 — projGroups 머리말). */
function projListKids(shown: SideInstance[], o: RowOpts = {}): HTMLElement[] {
  const kids: HTMLElement[] = [];
  //  #6692(원준 2026-12-22 «프로젝트로 묶기 전의 사이드바 수정한거랑 똑같이 수정해서 일관되어 보이게») — 이 축의 프로젝트 카드는
  //   줄마다 세션별 축 「고정」 줄(#5577)과 같은 고정 칸을 쓴다: 제목 | 상태점 | 압정. 카드 머리의 점 · 압정도 같은 두 세로선에 선다.
  //   초대 층 · 머리 없는 「고정」 카드는 두 축이 같이 쓰는 부품이라 o 그대로 넘긴다(세션별 축 화면은 안 바뀐다).
  const ro: RowOpts = { ...o, pinnedMenu: true };
  //  ★ «이미 줄로 섰나» 는 **목록 전체**(shown)로 묻는다 — 사유는 아래 standingSess 머리말. 초대 층(#3870)의 줄도 섰다.
  //   그래서 이 집합을 **초대 층을 덜어 내기 전에** 모은다.
  const standingSess = new Set<string>();
  for (const r of shown) if (r.id.startsWith('sess:')) standingSess.add(r.id.slice(5));
  //  #3870 — 초대받은 세션은 프로젝트 카드에 섞지 않고 「고정」 다음 자기 층에 선다(lib/invited-up). 고정한 줄은 「고정」 이 이긴다.
  //   여기서부터 shown 은 «카드 재료» 다(초대 층을 덜어 낸 나머지).
  const inv = splitInvited(shown, invitedUp);
  shown = inv.rest;
  //  「고정」은 두 축 공통으로 맨 위다(#1954) — 압정한 행이 프로젝트 묶음 안에 갇히면 그 약속이 깨진다.
  //   여기 선 행은 소속을 말해 줄 머리글이 없으므로 **두 줄 그대로**(프로젝트 칩을 남긴다).
  //  #4233 — 고정한 단위가 그대로 움직인다(lib/home-pins). 고정한 세션은 「고정」 세션 카드로, 고정한 프로젝트 안에서
  //   또 고정한 세션은 그 프로젝트 카드 안 맨 위로(한 세션은 한 자리에만 선다).
  const pins = splitHomePins(shown, projPinnedId);
  const pinnedRows = pins.pinnedRows;
  //  #6650(원준 2026-12-21 «고정 란에 있는 애들 한해서 프로젝트 단위로 묶어서») — 이 축에서는 고정한 세션도 프로젝트마다 묶는다.
  //   조각 카드에는 고정한 줄만 들고, 그 프로젝트의 나머지는 아래 제 카드에 남는다(lib/home-pins planPinCards 머리말).
  //   프로젝트가 없는 줄 · 자기 화면 줄은 묶을 머리가 없어 종전처럼 머리 없는 세션 카드에 선다 — 꽂은 줄은 하나도 걷지 않는다.
  const pinPlan = planPinCards(pinnedRows, (r) => projCardRows([r]).length === 0);
  const pinSlices = pinSliceGroups(pinPlan.cards);
  //  ★ 프로젝트 **자신의 화면**은 카드 안 줄로 세우지 않는다(#3870, 원준 2026-09-13 "프로젝트 폴더 안에는 세션만 있어야지").
  //   카드 머리줄의 [→] 가 이미 그 화면으로 가는 문이다 — 잣대와 사유는 lib/sess-fold projCardRows 머리말.
  //   ⚠ 「고정」 층은 거르지 않는다(사람이 꽂은 자리다). 날짜 축(appListKids)도 거르지 않는다(카드도 [→] 도 없다).
  const rest = projCardRows(pins.rest);
  //  ★ «이미 줄로 섰나» 를 **목록 전체**로 묻는다(#3778 6판, 원준 2026-09-12 "x 누르면 어디로 가는 거야?").
  //   ⚠ 이 집합은 «어느 카드가 서나» 와 무관하다 — 카드는 종전처럼 **줄이 선 프로젝트만** 선다(7판에서 되돌렸다).
  //   카드 접힘에서 세션을 빼는 이유는 이것 하나다. 그 카드의 줄(`g.rows`)만 보면 두 군데가 새는데,
  //   둘 다 이 줄이 막는다:
  //    ⓐ **치운 도는 세션** — 줄로 안 서는데(dismissed 가 live 보다 먼저 판정된다) 종전 규칙이
  //      «도는 세션은 앞면» 이라며 접힘에서도 빼서 **어디에도 없었다**. × 툴팁이 「세션은 그대로 돌고」
  //      라고 말하니 그게 × 의 정상 경로다.
  //    ⓑ **압정으로 맨 위에 선 세션** — 압정 행은 카드 전에 따로 그리므로 `g.rows` 밖이고,
  //      그래서 접힘에 한 번 더 설 수 있었다.
  //   세션 행 키는 출처(① 내 세션 · ③ 열린 창)와 무관하게 늘 `sess:<id>` 다(main.ts sideRowKey).
  const groups = projGroups(rest, false);
  //  ★ 프로젝트 축에서는 **카드째** 고정한다(#3778, 원준 2026-09-09). 이 축의 단위는 세션이 아니라 프로젝트라,
  //   압정도 그 단위여야 한다 — 카드가 올라오면 그 안의 세션은 **자동으로 따라 올라온다**(집합을 안 건드리고 자리만 옮긴다).
  //   ⚠ 카드를 여기서 다시 정렬하지 않는다 — 「고정」 층으로 통째로 옮길 뿐, 그 층 안의 순서도 아래 순서도
  //    시간축이 준 그대로다(projGroups 머리말의 그 규율).
  const pinnedGrps = groups.filter((g) => g.pinned);
  let lastBucket = '';
  if (pinnedRows.length || pinnedGrps.length) {
    const label = (pinnedRows[0] && pinnedRows[0].group) || PINNED_BUCKET;
    kids.push(el('div', { class: 'v2-app-group', role: 'presentation', text: label }) as HTMLElement);
    lastBucket = label;
    //  세션 카드가 먼저, 프로젝트 카드가 다음 — 낱개로 꽂은 것이 통째로 꽂은 것보다 좁고 급한 지목이다.
    //  #4233 — 고정한 세션도 **카드 안**에 선다(원준 «V1 의 1안»: 사이드바의 모든 세션 줄이 카드 안에 선다).
    //  #6650 — 그 세션들이 프로젝트마다 조각 카드로 선다. 머리 없는 카드에는 묶을 프로젝트가 없는 줄만 남는다.
    if (pinPlan.loose.length) kids.push(pinCard(pinPlan.loose, o));
    for (const g of pinSlices) kids.push(projGrpCard(g, ro, false, standingSess));
    for (const g of pinnedGrps) kids.push(projGrpCard(g, ro, false, standingSess));
  }
  if (inv.invited.length || inv.hosting.length) { kids.push(...invitedLayer(inv, o)); lastBucket = inv.hosting.length ? HOSTING_GROUP : INVITED_GROUP; }
  //  #5319 어제와 그 앞 날짜의 카드는 「이전 날짜 n」 한 줄 뒤로 접는다(olderFold). n = 접힌 프로젝트 카드 수.
  const older: HTMLElement[] = [];
  let olderN = 0;
  for (const g of groups) {
    if (g.pinned) continue;                         // 이미 위 「고정」 층에 섰다
    const past = isPastDay(g.bucket);
    const into = past ? older : kids;
    if (past) olderN += 1;
    if (g.bucket && g.bucket !== lastBucket) {
      into.push(el('div', { class: 'v2-app-group', role: 'presentation', text: g.bucket }) as HTMLElement);
      lastBucket = g.bucket;
    }
    into.push(projGrpCard(g, ro, false, standingSess));
  }
  olderFold(kids, older, olderN, `프로젝트 ${olderN}개`);
  return kids;
}

/** #5319 「이전 날짜 n」 — 어제와 그 앞 날짜 묶음을 한 줄로 접어 목록 끝에 단다(원준 2026-11-04 v2 확정안).
 *  펼침은 이 페이지 동안만(「지난 세션」 접힘과 같은 규율 — 저장하지 않는다). 위에 선 것이 하나도 없으면 펴 둔다 —
 *  접어 두면 목록이 이 한 줄뿐이라, 펴야 비로소 무엇이든 보인다(카드의 «앞면이 없으면 접힘을 편다» 와 같은 규율). */
function olderFold(kids: HTMLElement[], older: HTMLElement[], n: number, what: string): void {
  if (!older.length) return;
  const open = olderOpen || !kids.length;
  kids.push(el('button', {
    class: 'v2-pg-past v2-older' + (open ? ' open' : ''), type: 'button', 'aria-expanded': String(open),
    title: open ? '이전 날짜 접기' : `어제와 그 전에 쓴 ${what} — 눌러서 펴요`,
    onclick: (e: Event) => { e.preventDefault(); e.stopPropagation(); olderOpen = !open; repaintList(); },
  },
  el('span', { class: 'v2-car', 'aria-hidden': 'true', text: '›' }),
  el('span', { class: 'n', text: '이전 날짜' }), el('span', { class: 'v2-cnt', text: String(n) })) as HTMLElement);
  if (open) kids.push(...older);
}

/** 프로젝트 카드 한 장 — 머리글 + (펼쳤으면) 그 안의 세션들.
 *  ★펼친 묶음 = 흰 카드 그릇 — 세션이 프로젝트의 **안**에 산다는 걸 면(面)이 말한다.
 *   들여쓰기+세로선만으로는 "목록 둘이 이웃한 그림"으로 읽혔다(상민님 2026-08-18, 트리 .v2-pj.open 과 같은 처방). */
function projGrpCard(g: ProjGrp, o: RowOpts, searching = false, standingSess?: ReadonlySet<string>): HTMLElement {
  //  ⚠ 카드 자체엔 고정 표식을 안 칠한다 — 「고정」 머리글과 파랗게 채워진 압정이 이미 말한다(트리의 .v2-pinb.on 과 같은 규율).
  //  ★ 카드 안에서 끝난 세션은 「지난 세션 n」 뒤로 접는다(#3778 안 C, 원준 2026-09-09) — 트리가 이미 쓰는 그 접힘이다.
  //   무엇이 접히고 무엇이 그대로 서는지의 잣대는 lib/sess-fold 에 있다(**끝난 것밖에 없으면 접지 않는다** 포함).
  //  #4233 — 고정한 프로젝트 안에서 또 고정한 세션은 카드 안 **맨 위**에 서고, 「지난 세션」 뒤로 접히지 않는다
  //   (사람이 꽂은 자리를 자동 규칙이 걷지 않는다 — #3870 · #3778 의 그 원칙).
  const pinIn = pinnedFirst(g.rows).filter((r) => r.pinned);
  //  ★ 「지금 볼 것」 조각 카드(#4551)는 줄을 접지 않는다 — 거기 선 줄은 저마다 볼 일이 있어 올라온 것이라,
  //   끝난 줄이라고 「지난 세션」 뒤로 넣으면 올린 것을 도로 가린다.
  const fold = g.now ? { now: g.rows.filter((r) => !r.pinned), folded: [], open: false }
    : foldCardRows(g.rows.filter((r) => !r.pinned), { searching, opened: pastSet.has(g.pkey) });
  const row = (r: SideInstance) => appRowEl(r, { ...o, one: true });
  //  ★ 접힘 안쪽은 **그 프로젝트의 지난 세션 전량**이다(#3778 4판, 원준 2026-09-12).
  //   종전엔 카드가 받는 재료 자체가 «오늘 것 + 내가 안 닫은 것» 이라, 어제 이전 세션은 접힘 **숫자에도**
  //   안 잡혔다. 그래서 시간이 지나면 「지난 세션 n」이 줄어들다 사라졌다 — 사람 눈엔 «만든 게 없어졌다» 다.
  //   치운 세션도 여기 들어온다: × 의 뜻은 «위에서 치운다» 이지 «없앤다» 가 아니다.
  //  ⚠ **서 있는 줄의 규칙은 안 건드린다** — 홈이 «오늘 붙들고 있는 것» 이라는 취지(#2208·#3855 상민님 승인안)는
  //   그대로다. 접힘은 카드당 **한 줄**이라 목록을 길게 만들지 않는다. «홈이 명부가 되면 안 된다» 가 걱정한 것은
  //   줄이 늘어나는 것이었고, 접힌 숫자는 줄을 안 늘린다.
  //  ⇒ 그 결과 홈 카드와 [AI 세션] 카드가 **같은 내용**이 된다(원준: "둘이 달라질 이유가 있나").
  //  ★ «이미 섰나» 는 **목록 전체**로 묻는다(#3778 6판 — projListKids 의 standingSess 머리말).
  //   이 카드의 줄만 세면 치운 도는 세션이 사라지고(그게 × 의 정상 경로다) 압정한 세션이 두 번 선다.
  //   못 받은 판(직접 호출·시험)에서는 종전처럼 이 카드의 줄로 떨어진다 — 없는 것을 지어내지 않는다.
  const standing = standingSess || (() => {
    const own = new Set<string>();
    for (const r of g.rows) if (r.id.startsWith('sess:')) own.add(r.id.slice(5));
    return own;
  })();
  //  ★ 한 프로젝트에 「지난 세션」 접힘은 **한 번**(#4551) — 어느 카드가 드는지는 잎 모듈이 정한다(planNowCards 의 fold).
  const extra = !g.fold ? { rows: [], total: 0 }
    //  프로젝트에 안 붙은 세션은 둘로 갈린다 — 위탁 워커는 「리브가 한 일」 카드가, 나머지는 「기타 (미분류)」 카드가 든다.
    //  #5579 — 끝난 AI · 예약 작업 세션은 「지난 세션」 접힘에도 안 든다(홈 사이드바는 그 세션을 스스로 세우지 않는다 — main.ts ① 머리말).
    //   사람이 한 번 연 워커는 ① 줄(«목록에 둠»)로 이 카드에 그대로 선다(리브가 한 일 카드 · 시킨 프로젝트 카드).
    : projectPastRows(last?.data.sessions?.filter((s) => !isMachineOpened(s)) as Array<Sess & PastRowLike> | undefined, g.id, standing, MAX_SESS, g.id ? undefined : (s) => isLooseLivWork(s) === g.liv && (g.liv || sessionLivelyMode(s.raw) === g.looseMode));
  const extraRows = extra.rows.map((s) => sessAsInst(s as unknown as Sess, true, ''));
  const folded = [...fold.folded, ...extraRows];
  //  ★ **앞면이 하나도 없으면 접힘을 펴 둔다**(#3778 5판) — foldCardRows 의 "본문이 없으면 덮을 것이 없다" 와
  //   같은 규율을 카드 전체에 적용한 것이다. 줄이 안 선 프로젝트의 카드는 내용이 「지난 세션 n」 하나뿐이라,
  //   접어 두면 펴도 **뚜껑만 나오고** 세션을 보려면 한 번 더 눌러야 한다 — 「폴더를 펼쳐도 그 세션이 안
  //   보였다」(#762·#1808)로 이미 두 번 고친 그 증상이다.
  const foldOpen = fold.open || (!fold.now.length && !pinIn.length) || (!!extra.total && pastSet.has(g.pkey));
  //  「외 n개」 — 상한을 넘는 만큼은 프로젝트 화면이 받는다(트리의 v2-ss-more 와 같은 규약).
  const over = extra.total - extra.rows.length;
  //  #4233 — 카드 틀은 role=presentation(줄이 목록의 항목으로 남게).
  //  #6692 — 줄이 고정 칸을 쓰는 카드(o.pinnedMenu — 프로젝트별 축)는 머리의 점 · 압정도 그 칸의 세로선에 세운다(.v2-pg--rail).
  const rail = !!o.pinnedMenu;
  return el('div', { class: 'v2-pg' + (g.open ? ' open' : '') + (rail ? ' v2-pg--rail' : ''), role: 'presentation', 'data-anch': g.key },
    projGrpHead(g, rail),
    g.open ? el('div', { class: 'v2-pg-list', role: 'presentation' },
      ...pinIn.map(row),
      ...fold.now.map(row),
      folded.length ? cardPastHead(g.pkey, folded.length + Math.max(0, over), foldOpen) : null,
      ...(foldOpen ? folded.map(row) : []),
      foldOpen && over > 0
        ? el('a', { class: 'v2-ss-more', href: '#/p/' + g.id, text: `외 ${over}개` }) : null) : null) as HTMLElement;
}

/** 카드 안 「지난 세션 n」 — 오늘 끝낸 세션을 한 줄로 접어 둔다. 트리의 pastHead2 와 **같은 통**(pastSet)을 본다.
 *  ⚠ 그래서 펼침은 **이 페이지 동안만** 산다(원준 2026-08-24: "난 연 적이 없는데 지멋대로 펼쳐져 있어").
 *   지난 세션은 배경이지 본문이 아니라, 기본은 늘 접힘이어야 한다 — 브라우저에 남기면 한 번 편 사람은 그 뒤로 영원히 펴진 채 연다. */
function cardPastHead(pk: string, n: number, open: boolean): HTMLElement {
  return el('button', {
    class: 'v2-pg-past' + (open ? ' open' : ''), type: 'button', 'aria-expanded': String(open),
    title: open ? '지난 세션 접기' : `오늘 끝낸 세션 ${n}개 — 열면 그때 대화를 이어서 계속할 수 있어요`,
    onclick: (e: Event) => {
      e.preventDefault(); e.stopPropagation();
      if (pastSet.has(pk)) pastSet.delete(pk); else pastSet.add(pk);
      repaintList();   // 저장하지 않는다 — 위 머리말
    } },
    el('span', { class: 'v2-car', 'aria-hidden': 'true', text: '›' }),
    el('span', { class: 'n', text: '지난 세션' }), el('span', { class: 'v2-cnt', text: String(n) })) as HTMLElement;
}

/** #4233 — 압정 통(PIN_KEY)에 꽂힌 프로젝트인가. 「프로젝트 없음」(0)은 꽂을 수 없다. */
const projPinnedId = (id: number): boolean => !!id && isPinned('p:' + id);

/** #4233 — 「고정」 세션 카드. 머리 없이 줄만 든다(바로 위 「고정」 이름표가 말한다). 줄은 두 줄 — 둘째 줄이 소속 프로젝트(projLineEl). */
function pinCard(rows: SideInstance[], o: RowOpts): HTMLElement {
  return el('div', { class: 'v2-pg open v2-pg--rows v2-pg--pins', role: 'presentation', 'data-anch': 'pins:' },
    el('div', { class: 'v2-pg-list', role: 'presentation' }, ...rows.map((r) => appRowEl(r, { ...o, one: false, pinnedMenu: true })))) as HTMLElement;
}

/**
 * #3870 — 「초대받은 세션」 층 + 바로 아래 「초대한 세션」 층(원준 2026-10-17): 이름표 + 카드 한 장씩. 비어 있는 층은 세우지 않는다.
 *  줄은 두 줄(둘째 줄이 소속 프로젝트) · 초대받은 줄의 주인 얼굴은 줄이 이미 단다(owner).
 */
function invitedLayer(inv: { invited: SideInstance[]; hosting: SideInstance[] }, o: RowOpts): HTMLElement[] {
  const card = (rows: SideInstance[], cls: string, anch: string): HTMLElement =>
    el('div', { class: 'v2-pg open v2-pg--rows ' + cls, role: 'presentation', 'data-anch': anch },
      el('div', { class: 'v2-pg-list', role: 'presentation' }, ...rows.map((r) => appRowEl(r, { ...o, one: false })))) as HTMLElement;
  const kids: HTMLElement[] = [];
  if (inv.invited.length) {
    kids.push(el('div', { class: 'v2-app-group', role: 'presentation', text: INVITED_GROUP }) as HTMLElement, card(inv.invited, 'v2-pg--invited', 'invited:'));
  }
  if (inv.hosting.length) {
    kids.push(el('div', { class: 'v2-app-group', role: 'presentation', text: HOSTING_GROUP }) as HTMLElement, card(inv.hosting, 'v2-pg--hosting', 'hosting:'));
  }
  return kids;
}

/** #4233 — 세션별 축의 날짜 카드. 머리 없이 줄만 든다(바로 위 날짜 이름표가 말한다). 줄은 두 줄 — 둘째 줄이 소속 프로젝트(projLineEl). */
//  앵커는 구간 순번을 붙인다 — 같은 묶음 이름이 떨어져 두 번 나올 수 있어(planSessAxis) 이름만으로는 겹친다.
//  카드 틀은 role=presentation — 줄(listitem)이 목록(role=list)의 항목으로 남게 한다.
function dayCard(group: string, rows: SideInstance[], o: RowOpts, seq = 0): HTMLElement {
  return el('div', { class: 'v2-pg open v2-pg--rows', role: 'presentation', 'data-anch': `day:${seq}:${group}` },
    el('div', { class: 'v2-pg-list', role: 'presentation' }, ...rows.map((r) => appRowEl(r, o)))) as HTMLElement;
}

/**
 * #4233 — 세션별 축(묶지 않은 목록)의 줄 세우기. 프로젝트별 축과 **같은 「고정」 층**을 쓴다:
 *  「고정」 이름표 → 고정한 세션 카드 → 고정한 프로젝트 카드(카드째). 그 아래는 시간축이 준 날짜 이름표마다 카드 한 장.
 *  ⚠ 고정한 프로젝트 카드에는 그 프로젝트 **자신의 화면** 줄을 넣지 않는다(#3870 — 카드의 [→] 가 그 문이다).
 *   그 줄은 날짜 카드에 그대로 남는다 — 세션별 축에서 그 줄을 걷으면 돌아갈 길이 없어진다(#3870 E9).
 */
function sessAxisKids(shown: SideInstance[], o: RowOpts): HTMLElement[] {
  const kids: HTMLElement[] = [];
  //  나누기는 잎 모듈 한 자리(lib/home-pins planSessAxis) — 자기 화면 줄 판정은 sess-fold 의 잣대(projCardRows 의 여집합).
  //  «이미 섰나» 는 목록 전체로(초대 층 포함) — 그 뒤 #3870 「초대받은 세션」 층을 덜어 낸다(projListKids 와 같은 순서 · 같은 자리).
  const standingSess = new Set<string>();
  for (const r of shown) if (r.id.startsWith('sess:')) standingSess.add(r.id.slice(5));
  const inv = splitInvited(shown, invitedUp);
  shown = inv.rest;
  const plan = planSessAxis(shown, projPinnedId, (r) => projCardRows([r]).length === 0);
  const pinGrps = projGroups(plan.cardRows, false, false);
  if (plan.pinRows.length || pinGrps.length) {
    kids.push(el('div', { class: 'v2-app-group', role: 'presentation', text: PINNED_BUCKET }) as HTMLElement);
    if (plan.pinRows.length) kids.push(pinCard(plan.pinRows, o));
    for (const g of pinGrps) kids.push(projGrpCard(g, o, false, standingSess));
  }
  if (inv.invited.length || inv.hosting.length) kids.push(...invitedLayer(inv, o));
  //  #5319 어제와 그 앞 날짜는 「이전 날짜 n」 한 줄 뒤로(olderFold). n = 접힌 세션 줄 수.
  const older: HTMLElement[] = [];
  let olderN = 0;
  plan.dated.forEach((d, i) => {
    const past = isPastDay(d.group);
    const into = past ? older : kids;
    if (past) olderN += d.rows.length;
    if (d.group) into.push(el('div', { class: 'v2-app-group', role: 'presentation', text: d.group }) as HTMLElement);
    into.push(dayCard(d.group, d.rows, o, i));
  });
  olderFold(kids, older, olderN, `세션 ${olderN}개`);
  return kids;
}

/** 정본을 받기 전 목록 자리(#3870, lib/side-boot 머리말) — 이름처럼 안 보이는 막대 몇 줄. 줄도 숫자도 «없어요» 도 아니다. */
function bootKids(): HTMLElement[] {
  const bars = el('div', { class: 'v2-side-boot', role: 'status', 'aria-busy': 'true', 'aria-label': '불러오는 중' },
    ...SIDE_BOOT_BARS.map((w) => el('i', { style: `width:${w}%` }))) as HTMLElement;
  //  받으려다 실패한 판이 있었다(게이트웨이 배포 직후 등) — 막대만 두면 멈춘 화면으로 읽힌다. 8초마다 다시 받는다(main.ts 폴링).
  const failed = !!last && !!last.data.loadFailed;
  return failed ? [bars, el('p', { class: 'v2-side-boot-note', text: '목록을 아직 못 받았어요. 다시 받는 중이에요.' }) as HTMLElement] : [bars];
}

/** 목록 안에 들어갈 것 전부 — 묶음 머리글 + 행, 하나도 없으면 빈 화면 한 장. */
function appListKids(shown: SideInstance[], o: RowOpts = {}, empty?: { none: string }): HTMLElement[] {
  //  #4233 — 두 축 모두 **모든 줄이 카드 안**에 선다(원준 «V1 의 1안»). 세션별 축의 줄 세우기는 sessAxisKids.
  //   묶음 머리글은 **묶음이 바뀔 때만** 낀다 — 행마다 붙이면 목록이 아니라 표가 된다.
  const kids: HTMLElement[] = groupProj ? projListKids(shown, o) : sessAxisKids(shown, o);
  //  빈 화면은 **그린 것**으로 가른다(#3870) — 프로젝트 축은 프로젝트 화면 줄을 카드에 안 넣으므로(projCardRows),
  //   재료(shown)는 있는데 그릴 카드가 하나도 없을 수 있다. 재료로 가르면 그때 목록이 안내도 없이 텅 빈다.
  if (kids.length) return kids;
  return [el('div', { class: 'v2-app-empty' },
    el('p', { text: empty?.none || '열린 앱이 없어요.' }),
    el('button', { class: 'btn-text', type: 'button', text: '새 작업 열기', onclick: () => hooks.onNewTask?.() })) as HTMLElement];
}

// ── 목록도 스크롤을 픽셀이 아니라 **내용**에 붙든다 (#2534) ──────────────────
//  트리는 이미 이렇게 한다(위 anchorRead/anchorApply — 원준 2026-08-21 "누를 때마다 맨 위로 팅").
//  프로젝트 축(#2033)이 목록에도 **접히고 펴지는 카드**를 들여오면서 목록이 트리와 같은 성질이 됐다:
//  위쪽 카드가 펴지거나 접히면 그만큼 아래가 밀리므로, 옛 scrollTop 을 그대로 앉히면 보던 줄이 달아난다.
//  ⚠ 그래서 이 목록엔 keepSideScroll(#1635)을 쓰지 않는다 — 픽셀을 되돌리는 장치라 되돌릴수록 어긋나고,
//   게다가 다섯 구역이 **같은 key('v2-app-list')** 를 써서 서로의 자리를 물려받고 있었다. 앵커가 실패할
//   때의 픽셀 폴백은 여기서 **구역별로** 든다.
let listSec = '';                                  // 지금 appListEl 이 어느 구역의 것인가
const listScroll: Record<string, number> = {};     // 구역별 마지막 자리(목록이 사라졌다 돌아올 때의 폴백)
const listBound = new WeakSet<HTMLElement>();      // scroll 리스너를 이미 단 노드(paintList 는 같은 노드를 다시 채운다)
//  그 구역의 목록만 다시 그리는 붓 — 구역마다 재료가 다르므로 **구역이 자기 것을 걸어 둔다**.
//  ⚠ 종전엔 paintAppList 하나가 늘 hooks.instances()(=홈의 열린 앱)로 채웠다. 그래서 [AI 세션]·[확인할 것]
//   에서 프로젝트 카드를 접거나 펴면 목록이 통째로 **홈의 것으로 갈아끼워졌다**(원준 2026-09-01
//   "갑자기 세션 단위로 쪼개진다").
let listPaint: (() => void) | null = null;
type ListKeep = { a: Anchor | null; prev: number; tops: Map<string, number> | null };
let freshT = 0;                                    // listAfter 의 「방금 그림」(.is-fresh) 떼기 타이머

function listAnchorRead(): Anchor | null {
  if (!appListEl || !appListEl.isConnected) return null;
  const top = appListEl.getBoundingClientRect().top;
  const keys: string[] = [];
  let delta = 0;
  for (const n of Array.from(appListEl.querySelectorAll<HTMLElement>('[data-anch]'))) {
    const b = n.getBoundingClientRect();
    if (b.bottom <= top + 1) continue;                  // 화면 위로 지나간 것
    if (!keys.length) delta = b.top - top;              // 맨 위에 걸린 것의 어긋남을 그대로 보존
    keys.push(String(n.dataset.anch || ''));
    if (keys.length >= 6) break;                        // 그게 사라졌을 때를 대비한 후보들
  }
  return keys.length ? { keys, delta } : null;
}

function listAnchorApply(a: Anchor | null): boolean {
  if (!a || !appListEl) return false;
  for (const k of a.keys) {
    const n = appListEl.querySelector<HTMLElement>(`[data-anch="${qEsc(k)}"]`);
    if (!n) continue;
    appListEl.scrollTop += (n.getBoundingClientRect().top - appListEl.getBoundingClientRect().top) - a.delta;
    return true;
  }
  return false;
}

/** 다시 그리기 **전** — 지금 무엇을 보고 있었나. 구역이 바뀌는 판이면 앵커도 픽셀도 남의 것이라 안 든다. */
function listBefore(): ListKeep {
  const sec = hooks.section?.() || 'home';
  const same = !!appListEl && appListEl.isConnected && listSec === sec;
  if (same && appListEl) listScroll[sec] = appListEl.scrollTop;
  //  Emil 안 14 — 줄의 옛 자리(자리가 바뀐 줄을 옮겨 보이려고). 사람이 일으킨 판(userPaint) · 움직임 줄이기 · 구역이 바뀐 판은 안 잰다.
  const tops = same && appListEl && !userPaint() && !reducedMotion() ? rowTops(appListEl) : null;
  return { a: same ? listAnchorRead() : null, prev: listScroll[sec] || 0, tops };
}

/** 다시 그린 **뒤** — 보던 것을 같은 자리에 도로 앉힌다. 호출부가 appListEl 을 먼저 새 노드로 바꿔 둔다. */
function listAfter(keep: ListKeep): void {
  const node = appListEl;
  if (!node) return;
  //  막 다시 그린 목록은 커서 밑의 줄도 새 노드다 — 그 줄의 단추를 70ms 늦추면(40-v2 .is-fresh) 8초 틱마다 단추가 사라졌다 다시 선다(Emil 안 04).
  node.classList.add('is-fresh');
  window.clearTimeout(freshT);
  freshT = window.setTimeout(() => node.classList.remove('is-fresh'), 250);
  const sec = hooks.section?.() || 'home';
  listSec = sec;
  if (!listAnchorApply(keep.a)) node.scrollTop = keep.prev;
  listScroll[sec] = node.scrollTop;
  if (!listBound.has(node)) { listBound.add(node); node.addEventListener('scroll', () => { listScroll[sec] = node.scrollTop; }, { passive: true }); }
  sideScrollbar(node);   // #5858 — 네이티브 막대는 #5568 이 폭째 걷었다. 손을 얹으면 사이드바 오른쪽 여백에 겹쳐 뜬다(v2/side-scrollbar.ts)
  //  Emil 안 14 — 자리 재기는 스크롤을 도로 앉힌 **뒤**에(스크롤 보정과 겹치지 않게). 그다음 펄스 박자를 맞춘다.
  if (keep.tops) flipRows(node, keep.tops);
  syncPulse(node);
}

//  ── 상태가 바뀌는 순간(Emil 안 14) ──────────────────────────────────────────
//  목록은 다시 그릴 때마다 모든 줄이 새 노드다 — 그래서 상태가 바뀌어 줄이 자리를 옮기면 순간 이동하고, 「작업 중」 펄스는 매번 0 에서 다시 선다.
//  «사람이 일으킨 판»(userPaint) — 정렬 · 거르기 · 검색 · 접고 펴기 · 압정처럼 사람이 방금 누르거나 친 뒤의 다시 그리기. 그 변화는 자기가
//   일으킨 것이라 따라갈 필요가 없어 줄을 움직이지 않는다. 부르는 자리가 수십 곳이라 깃발을 일일이 넘기지 않고 «방금 입력이 있었나» 로 가른다.
let lastInputAt = -Infinity;
for (const t of ['pointerdown', 'keydown', 'input'] as const) document.addEventListener(t, () => { lastInputAt = performance.now(); }, { capture: true, passive: true });
const userPaint = (): boolean => performance.now() - lastInputAt < 400;
const rowTops = (host: HTMLElement): Map<string, number> =>
  new Map([...host.querySelectorAll<HTMLElement>('[data-anch]')].map((n) => [n.dataset.anch!, n.getBoundingClientRect().top] as const));
/** 자리가 바뀐 줄만 옛 자리에서 새 자리로(FLIP) 240ms ease-in-out. 새로 들어온 줄(옛 자리 없음)은 그냥 선다. 올라가는 줄은 다른 줄 위를 지나간다. */
function flipRows(host: HTMLElement, was: Map<string, number>): void {
  for (const n of host.querySelectorAll<HTMLElement>('.v2-app-inst[data-anch]')) {
    const old = was.get(n.dataset.anch!); if (old == null) continue;
    const dy = old - n.getBoundingClientRect().top; if (Math.abs(dy) < 1) continue;
    const an = n.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: 240, easing: 'cubic-bezier(.77, 0, .175, 1)' });   // --dur-3 · --ease-in-out
    if (dy > 0) { n.classList.add('v2-moving'); an.onfinish = an.oncancel = () => n.classList.remove('v2-moving'); }
  }
}
/** 「작업 중」 점의 펄스를 문서 시계의 0 에 맞춘다 — 노드를 새로 만들어도 박자가 이어지고 화면의 점이 모두 같은 박자다. */
function syncPulse(root: ParentNode): void {
  for (const n of root.querySelectorAll<HTMLElement>('.v2-app-inst-st[data-st="busy"], .v2-dot.busy'))
    for (const a of n.getAnimations()) if ((a as CSSAnimation).animationName) a.startTime = 0;
}

/**
 * 다시 그리되, 줄 · 이름표 · 카드가 옛 자리에서 새 자리로 옮겨 가는 것을 보여 준다(FLIP — transform 만 움직인다, Emil 안 04).
 *  고정 · 해제처럼 **사람이 포인터로 일으켰고 줄이 묶음 사이를 건너는** 다시 그리기에만 쓴다. 틱 · 선택 · 키보드에는 쓰지 않는다.
 *  노드는 통째로 새것이므로 자리는 data-anch(줄 · 카드)와 이름표 글자로 잇는다. 도중에 또 부르면 그때의 화면 자리가 「옛 자리」가 된다.
 */
function flipList(paint: () => void, movedId: string): void {
  const keyOf = (n: HTMLElement): string => n.dataset.anch || 'g:' + n.textContent;
  const before = new Map<string, DOMRect>();
  appListEl?.querySelectorAll<HTMLElement>('[data-anch], .v2-app-group').forEach((n) => before.set(keyOf(n), n.getBoundingClientRect()));
  paint();
  const host = appListEl;
  if (!host || !before.size) return;
  //  새 자리를 먼저 다 잰 뒤 움직인다 — 카드를 먼저 움직이면 그 안 줄의 자리에 카드의 이동이 섞여 든다.
  const nodes = Array.from(host.querySelectorAll<HTMLElement>('.v2-app-group, .v2-pg[data-anch], .v2-app-inst'));
  const after = new Map(nodes.map((n) => [n, n.getBoundingClientRect()] as const));
  const t = { duration: 240, easing: 'cubic-bezier(.77, 0, .175, 1)' };   // --dur-3 · --ease-in-out(화면 안에서 자리를 옮기는 것)
  const dyOf = (n: HTMLElement | null): number => { const a = n && before.get(keyOf(n)); return a && n ? a.top - after.get(n)!.top : 0; };
  for (const n of nodes) {
    const a = before.get(keyOf(n)), b = after.get(n)!, isRow = n.classList.contains('v2-app-inst');
    //  새로 생긴 이름표는 opacity 로, 새로 생긴 카드는 바탕 · 테두리 색으로 — 카드에 opacity 를 걸면 그 안으로 옮겨 오는 줄까지 흐려진다.
    if (!a) { n.animate(n.classList.contains('v2-pg') ? [{ backgroundColor: 'transparent', borderColor: 'transparent' }, {}] : [{ opacity: 0 }, { opacity: 1 }], t); continue; }
    const dy = dyOf(n) - (isRow ? dyOf(n.closest<HTMLElement>('.v2-pg')) : 0);   // 줄: 카드가 이미 옮겨 주는 몫은 뺀다
    const dh = isRow ? 0 : b.height - a.height;
    const kf: Keyframe[] = [{ transform: `translateY(${dy}px)` }, { transform: 'none' }];
    //  카드의 키가 달라졌으면 흰 판도 옛 키에서 새 키로 — 레이아웃은 건드리지 않는다(커질 때 = 바탕 그림 크기, 줄 때 = 아래로 내린 그림자).
    //   clip-path 는 못 쓴다 — 카드 밖에서 들어오는 줄까지 잘린다.
    if (dh > 0) kf.forEach((k, i) => Object.assign(k, { backgroundColor: 'transparent', backgroundImage: 'linear-gradient(var(--bg), var(--bg))', backgroundRepeat: 'no-repeat', backgroundSize: `100% ${i ? b.height : a.height}px` }));
    if (dh < 0) { kf[0].boxShadow = `0 ${-dh}px 0 0 var(--bg), 0 ${-dh}px 0 1px var(--line-net)`; kf[1].boxShadow = '0 0 0 0 var(--bg), 0 0 0 1px var(--line-net)'; kf[0].borderBottomColor = kf[1].borderBottomColor = 'transparent'; }
    if (!dy && !dh) continue;
    const an = n.animate(kf, t);
    if (n.dataset.instance === movedId) {
      const pg = n.closest('.v2-pg');
      n.classList.add('is-moving'); pg?.classList.add('has-moving');
      void an.finished.then(() => { n.classList.remove('is-moving'); pg?.classList.remove('has-moving'); }, () => { /* 다시 그려져 끊겼다 */ });
    }
  }
}

/** 목록만 갈아 끼운다 — 검색칸·머리글은 손대지 않는다(살아 있는 노드 = 살아 있는 IME 조합, #1958).
 *  머리글의 개수 배지는 거르기 전 전체 수라 검색어로 변하지 않으므로 여기서 손댈 것이 없다. */
function paintList(build: () => HTMLElement[]): void {
  if (!appListEl) return;
  const keep = listBefore();
  appListEl.replaceChildren(...build());
  listAfter(keep);
}

/** 지금 구역의 목록만 다시 — 걸어 둔 붓이 없으면(트리·서가) 전면 재렌더로 물러난다.
 *  ⚠ 이름을 고치는 중이면 건너뛴다(#3870) — 목록을 갈아 끼우면 그 안의 입력칸이 뜯겨 나간다. render() 의 가드(#2579)가
 *   이 붓에는 없어서, «마지막으로 시킨 말» 이 도착할 때마다(watchLastAsk) 편집칸이 몇 초 만에 사라졌다(매니지드 실측). */
function repaintList(): void {
  if (renaming.skip()) return;
  if (listPaint) listPaint(); else redraw();
}

function render(): void {
  if (!last) return;
  // SideHooks.instances 를 모르는 이전 임베더는 기존 프로젝트 트리를 그대로 받는다.
  if (!hooks.instances) { renderLegacy(); return; }
  // 이름을 고치는 중이면 이번 판은 건너뛴다 — 같은 규율, 같은 이유(사람이 치던 글자는 다시 오지 않는다).
  //  ⚠ #2579 — 이 가드는 종전에 **renderLegacy 에만** 있었다(#1883 에서 붓이 renderProjects/renderTree 로
  //   옮겨 갔는데 가드는 따라오지 않았다). 그래서 프로젝트 줄을 더블클릭하면: 첫 클릭이 항해 → 그 라우팅이 부른
  //   drawSide 가 **구역을 통째로 다시 세워**(renderProjects 의 host.replaceChildren) 방금 연 입력칸을 지웠다.
  //   그러면 finish 가 못 돌아 종전 불리언 플래그가 true 로 굳었고, 그 뒤로는 **세션 이름까지 포함해 이 페이지가
  //   끝날 때까지 rename 이 한 번도 안 열렸다**(사람 눈엔 「폴더만 열렸다 닫힘」).
  //   ⚠ 반드시 render() 자리여야 한다 — renderTree() 안에 두면 위 replaceChildren 이 이미 지운 뒤라 늦다.
  //  건너뛴 판은 빚으로 적고 편집이 끝나면 갚는다(lib/edit-hold) — 종전엔 버렸다(취소하면 다음 폴링까지 옛 목록).
  if (renaming.skip()) return;
  renaming.paid();
  const wsReg: any = (state.me as any)?.workspace_registry || {};
  const wsKind = (wsReg.active && wsReg.kind) || ((state.me as any)?.workspace?.kind);
  const sideRoot = last.host.closest('.v2-side');
  sideRoot?.classList.toggle('ws-personal', wsKind === 'personal');
  //  #2016 — **무엇을 그릴지는 레일이 고른 구역이 정한다.** 홈은 종전 화면(열린 앱 목록) 그대로이고,
  //   나머지 셋은 그 구역의 렌즈다: AI 세션 = 프로젝트 리스트(가운데 전체 세션 목록의 거르개, #4158), 프로젝트 = 폴더 · 리스트, 위키 = 분류.
  //   ⚠ 구역은 주소를 따라 저절로 바뀌지 않는다(rail.ts 머리말) — 목록에서 뭔가를 여는 순간
  //    사이드바가 갈아엎이면 방금 보던 목록이 사라진다.
  //  #2423 — 자료 앱이 활성인 동안 사이드바 칸은 자료의 것이다(앱 소유 사이드바). 구역이 아니라 주소로
  //   판정한다(자료는 레일의 '갈 곳'이 아니라 앱이다) — 구역 기억(section)은 건드리지 않아서, 자료를 떠나면
  //   보던 구역이 그대로 돌아온다. 조립은 아래 renderSourcesSection — 구역들과 같은 틀(topBits·secHead)이라
  //   레일을 숨겨도 문패·구역 이동이 똑같이 선다. 발치는 앱의 것(appFoot — #4632 구역 도크는 안 선다).
  //  #4632 — 누가 이 사이드바를 갖나는 lib/side-owner 한 자리가 정한다(원준 2026-10-17 «사이드바 내용까지가 하나의 앱이야»). 앱이 제 사이드바를 가지면
  //   그 앱의 것만 선다(발치까지 — appFoot). 사이드바가 없는 앱은 셸이 이 열을 접고(main.ts app-ctx) 좁은 폭에선 ☰ 를 걷는다(mobile.ts setSide) —
  //   그때 여기 그리는 구역 목록은 어디에도 안 보인다. 폰 아래 탭 바로 구역을 고르면 셸이 주인을 «구역» 으로 넘겨 그 구역의 목록으로 다시 그린다.
  const own = ownerNow();
  if (own === 'sources') { sideRoot?.setAttribute('data-sec', 'sources'); renderSourcesSection(); return; }
  //  #4233 분류체계 앱도 앱 소유 사이드바다(자료와 같은 판정 · 같은 틀).
  if (own === 'taxonomy') { sideRoot?.setAttribute('data-sec', 'taxonomy'); renderTaxonomySection(); return; }
  //  #4553 안 A — 세션 이력 앱도 앱 소유 사이드바다. 종전엔 제 것이 없어 직전 구역(홈 등)의 목록이 그대로 남았다.
  //   ⚠ 목록만 다시 그리는 붓(listPaint)을 여기서 비운다 — 직전 구역(홈)의 붓이 남아 있으면 늦게 온 답이 이 목록 자리에 홈의 줄을 그린다.
  if (own === 'sessions') { sideRoot?.setAttribute('data-sec', 'sessions'); listPaint = null; renderHistorySection(); return; }
  //  #4632 앱빌더 — 만들던 앱 · 내가 만든 앱 · 팀원이 만든 앱. 종전엔 직전 구역(홈)의 목록이 그대로 남았다. 같은 이유로 붓을 비운다.
  if (own === 'builder') { sideRoot?.setAttribute('data-sec', 'builder'); listPaint = null; renderBuilderSection(); return; }
  const sec: RailSection = hooks.section?.() || 'home';
  sideRoot?.setAttribute('data-sec', sec);
  //  목록만 다시 그리는 붓은 **그 구역이 자기 것을 건다** — 여기서 먼저 비워, 붓이 없는 구역(트리·서가)에서
  //   앞 구역의 재료로 그리는 일이 없게 한다(#2534).
  listPaint = null;
  if (sec === 'sess') { renderSessions(); return; }
  if (sec === 'proj') { renderProjects(); return; }
  if (sec === 'wiki') { renderWiki(); return; }
  renderHomeApps();
}

/** 구역 머리 — 레일이 접혀 있으면 워크스페이스 이름이 여기 선다(슬랙의 「HonestAI ▾」 자리). */
function secHead(title: string, count: number | null, ...acts: Array<HTMLElement | null>): HTMLElement {
  //  #1875 — 워크스페이스 이름은 여기 **안** 그린다. 레일이 보이면 레일 타일이, 레일을 숨기면 wsHead(topBits)가
  //   이미 워크스페이스를 보여준다 — 둘 다 아닌 경우가 없으므로 여기 이름을 두면 순수 중복이다(원준 2026-08-26:
  //   "1열 레일에 이미 있는데 왜 2열에 또"). 종전 코드는 조건까지 뒤집혀 레일이 **열렸을 때** 이름을 그렸다.
  return el('div', { class: 'v2-app-space-head' },
    el('span', { class: 'v2-k', text: title }),
    count != null ? el('span', { class: 'v2-app-count', text: String(count) }) : null,
    ...acts);
}

/** 레일을 숨겼을 때 사이드바 머리 한 줄(#2016 안 B) — [스택 타일 + 이름 ▾] … [지금 구역 ▾]. 레일이 보이면 그리지 않는다.
 *  왼쪽은 레일 맨 위의 그 문패(같은 팝오버), 오른쪽은 구역 드롭다운(여섯 행 + 레일 펼치기). 앱·나는 발치 한 줄로(appFoot 의 footRow). */
function wsHead(): HTMLElement {
  const sec = hooks.section?.() || 'home';
  const ak = last ? last.activeKey() : '';
  //  구역 아닌 화면의 특례 — 리브('갈 곳')와 자료(앱, #2423). 여기 있는데 머리가 «홈»이면 거짓말이다.
  const cur = ak === 'liv' ? { label: '리브', icon: 'liv' } : ak === 'sources' ? { label: '자료', icon: 'src' } : ak === 'taxonomy' ? { label: '분류체계', icon: 'tags' } : ak === 'app:sessions' ? { label: '세션 이력', icon: 'sess' } : ak === 'builder' ? { label: '앱빌더', icon: 'builder' } : sectionDef(sec);
  return el('div', { class: 'v2-side-wshd' },
    stackTile({ small: true, label: true }),
    el('button', { class: 'v2-secdd', type: 'button', 'aria-haspopup': 'menu', title: '구역 바꾸기 — 홈 · 세션 목록 · 프로젝트 · 위키 · 리브',
      onclick: (e: Event) => openSectionMenu(e.currentTarget as HTMLElement) },
      icon(cur.icon, 'v2-ic'), el('span', { class: 'v2-secdd-t', text: cur.label }),
      el('span', { class: 'v2-ws-car', 'aria-hidden': 'true', text: '▾' })));
}
/** 사이드바 맨 위 — 뒤로·앞으로·검색 줄(데스크톱은 창 맨 윗줄로 간다) + 레일을 숨겼을 때의 머리 한 줄. */
function topBits(navEl: HTMLElement, navHost: HTMLElement | null): HTMLElement[] {
  return [...(navHost ? [] : [navEl]), ...(railIsHidden() ? [wsHead()] : [])];
}
/** 레일을 숨겼을 때 발치 한 줄 — [⊞ 앱] [아바타 이름 톱니]. 레일이 있기 전 사이드바(#1843)의 그 자리. */
function footRow(): HTMLElement {
  const me: any = state.me || {};
  const name = personName(me);   // 이름 판정은 한 곳(#1813)
  return el('div', { class: 'v2-foot-row' },
    el('button', { class: 'v2-apps-btn', type: 'button', title: '모든 앱', onclick: () => openLaunchpad() }, icon('apps', 'v2-ic'), el('span', { text: '앱' })),
    el('button', { class: 'v2-me', type: 'button', title: '내 프로필 · 환경설정', 'aria-haspopup': 'dialog', onclick: () => openMeModal({ onSaved: () => redraw() }) },
      profileAvatar(me.avatar, name, me.userId, 'v2-ava', { char: me.avatar_char, color: me.avatar_color }),
      el('span', { class: 'v2-me-name', text: name }), icon('gear', 'v2-me-ic')));
}

/** 사이드바 발치 — 구역(홈 · 세션 목록 · 프로젝트 · 위키)과 제 사이드바를 그리는 앱(자료 · 분류체계 · 세션 이력 · 앱빌더)이 같은 틀을 쓴다.
 *  서는 것: 데스크톱 업데이트 알림(#1838 — 어느 화면에서든 같은 자리) · 그 화면의 문(rows — 세션 목록의 「세션 이력」 · 세션 이력의 「세션 목록」 · 앱빌더의 「앱 찾기」) ·
 *   레일을 숨겼을 때 내려오는 [앱] · [나](footRow — 레일 그 자체다). 다 비면 발치 줄도 안 선다(47-v2-rail.css .v2-app-foot).
 *  ★ 도크 셋(지난 세션 · 휴지통 · 외부 앱 연결)은 없다 — 셋 다 앱이 됐고(apps.ts APPS · apps/builtin/{archive,trash,connect}) 문은 앱 찾기 · 통합검색 · 최근 연 앱이다.
 *   걷은 차례: 2026-10-19 앱 사이드바에서(#4632, 원준 «사이드바 내용까지가 하나의 앱이야») → 2026-11-16 구역에서도(#5568, 상민님 «모두 앱 안에 넣고 사이드바에선 지워»).
 *   그 전(원준 2026-08-26 «아래에 있었던 아카이브랑 휴지통 … 거기에 외부 앱 연결도»)엔 어느 구역에서나 발치에 세 칸이 섰다(구역 발치 함수 secFoot 도 그때 것 — 이 함수 하나로 합쳤다). */
function appFoot(...rows: Array<HTMLElement | null>): HTMLElement {
  return el('footer', { class: 'v2-side-foot v2-app-foot' }, updateSlot(), ...rows, railIsHidden() ? footRow() : null);
}

/** 발치의 '갈 곳' 한 줄(세션 이력 등) — 목록의 항목이 아니라 같은 급의 문이다. */
function footLink(href: string, icon: Parameters<typeof glyph>[0], text: string, n?: number | null): HTMLElement {
  return el('a', { class: 'v2-nav v2-foot-link', href, title: text },
    glyph(icon, 'v2-nav-ic'), el('span', { class: 'n', text }),
    n != null ? el('span', { class: 'v2-cnt', text: String(n) }) : null);
}

// ══ [자료] 앱 사이드바 (#2423 → #4233 3판): 구역 사이드바와 같은 틀, 재료는 자료 앱(sources.ts)의 것 ══════════════
//  원준 2026-09-26: 들어온 길 셋으로 나눈다. 고정 줄 「모든 자료 N」 → 카드 셋(위키 사이드바 3판 부품 .v2-ksp · .v2-kcat · .v2-pg-past):
//   「올린 자료」 사람 줄 · 「수집한 자료」 앱 줄(그 아래 자리 줄) · 「라이블리에서 만든 자료」 두 줄(AI가 만든 파일 · 직접 적은 글).
//  줄 수는 위키와 같은 줄 나누기(fitWikiList): 사람 줄이 한 묶음, 앱마다 자리 줄이 한 묶음. 앱 줄과 만든 자료 두 줄은 늘 선다.
//  카드 머리를 누르면 그 갈래 전체가 가운데 목록에 선다(AI 세션 사이드바의 카드 머리와 같은 쓰임). 켜진 줄 옮기기는 sources.ts paintSideActive.
const srcMore = new Set<string>();
//  앱 줄의 그림 = 그 앱의 공식 로고(sources.ts appLogo). 로고 표에 없는 출처(도메인 위키 등)만 선 아이콘으로 떨어진다.
const SRC_APP_IC: Record<string, string> = { 'domain-wiki': 'doc' };
const srcAppMark = (system: string): Element => appLogo(system, 'v2-ptl-logo') || icon(SRC_APP_IC[system] || 'link', 'v2-ptl-ic');
function renderSourcesSection(): void {
  if (!last) return;
  const { host } = last;
  const navEl = navRow();
  const navHost = hooks.navHost?.() || null;
  if (navHost) { navHost.querySelector('.v2-side-nav')?.remove(); navHost.prepend(navEl); }
  const findOn = sourcesFindShown();
  const findBtnEl = el('span', { class: 'v2-findbtn-wrap' },
    el('button', {
      class: 'v2-findbtn' + (findOn ? ' on' : ''), type: 'button',
      'aria-label': findOn ? '자료에서 찾기 닫기' : '자료에서 찾기', 'aria-expanded': String(findOn),
      title: findOn ? '닫기 (Esc)' : '자료에서 찾기 — 제목·원문을 검색합니다',
      onclick: () => { toggleSourcesFind(); redraw(); } },
      sv('svg', { viewBox: '0 0 24 24', class: 'v2-findbtn-ic', 'aria-hidden': 'true' },
        sv('circle', { cx: '11', cy: '11', r: '6.5' }), sv('path', { d: 'M16 16l4.5 4.5' }))));

  const d = sourcesSideData(() => { if (last && last.activeKey() === 'sources') redraw(); });
  const p = d.plan;
  const fmtN = (n: number): string => Number(n).toLocaleString('en-US');
  const isOn = (sel: SrcSel): boolean => d.cur === srcSelKey(sel);
  const cnt = (n: number): HTMLElement => el('span', { class: 'v2-cnt', text: fmtN(n) });
  const line = (sel: SrcSel, lead: Element, label: string, n: number, extra: string, tip: string): HTMLElement => {
    const on = isOn(sel);
    return el('a', { class: 'v2-wcat v2-ptl v2-kcat' + extra + (n ? '' : ' zero') + (on ? ' on' : ''), href: sourcesHref(sel), 'data-sel': srcSelKey(sel),
      title: tip, ...(on ? { 'aria-current': 'page' } : {}) }, lead, el('span', { class: 'n', text: label }), cnt(n));
  };
  const moreRow = (key: string, hidden: number, full: boolean, what: string): HTMLElement | null => {
    if (!full && hidden <= 0) return null;
    return el('button', { class: 'v2-pg-past' + (full ? ' open' : ''), type: 'button', 'aria-expanded': String(full),
      title: full ? '처음 화면으로 접습니다' : `${what} 전부 보기`,
      onclick: (ev: Event) => { ev.preventDefault(); if (srcMore.has(key)) srcMore.delete(key); else srcMore.add(key); redraw(); } },
      el('span', { class: 'v2-car', 'aria-hidden': 'true', text: '\u203a' }),
      el('span', { class: 'n', text: full ? '접기' : `${hidden}개 더` })) as HTMLElement;
  };
  const card = (key: string, sel: SrcSel, ic: string, name: string, n: number, tip: string, kids: HTMLElement[]): HTMLElement => {
    const on = isOn(sel);
    return el('section', { class: 'v2-ksp v2-pcard v2-scard v2-srccard open', 'aria-label': name, 'data-grp': key },
      el('div', { class: 'v2-ksp-h' + (on ? ' on' : ''), 'data-sel': srcSelKey(sel) },
        el('a', { class: 'v2-ksp-t', href: sourcesHref(sel), title: tip, ...(on ? { 'aria-current': 'page' } : {}) },
          el('span', { class: 'v2-car', 'aria-hidden': 'true', text: '\u203a' }), icon(ic, 'v2-ksp-ic'), el('span', { class: 'n', text: name })),
        cnt(n)),
      el('div', { class: 'v2-ksp-b' }, ...kids));
  };

  //  줄 나누기 재료: 묶음 키: 'up'(사람 줄) · 'app:<출처>'(그 앱의 자리 줄). 고른 줄은 접힌 자리에 있어도 보인다(forced).
  const people = p ? p.uploaded.people : [];
  const apps = p ? p.collected.apps : [];
  const sizes: Record<string, number> = { up: people.length };
  const forced: Record<string, number> = {};
  for (const a of apps) sizes['app:' + a.system] = a.containers.length;
  if (d.sel.group === 'uploaded' && d.sel.author) { const i = people.findIndex((u) => u.name === d.sel.author); if (i >= 0) forced.up = i + 1; }
  if (d.sel.system && d.sel.container) {
    const a = apps.find((x) => x.system === d.sel.system);
    const i = a ? a.containers.findIndex((c) => c.name === d.sel.container) : -1;
    if (a && i >= 0) forced['app:' + a.system] = i + 1;
  }
  const order = Object.keys(sizes).filter((k) => !srcMore.has(k));

  const build = (alloc: Record<string, number>): HTMLElement[] => {
    if (!p) return [el('p', { class: 'v2-empty', text: d.error ? '자료를 불러오지 못했어요. 잠시 뒤 다시 열어 주세요.' : '불러오는 중…' })];
    //  ① 올린 자료: 사람 줄. 올린 사람이 기록되지 않은 파일은 누를 수 없는 끝 줄(「기록 없음」, 거르개가 빈 값을 못 받는다).
    const upFull = srcMore.has('up');
    const upShown = upFull ? people : people.slice(0, alloc.up ?? people.length);
    const upKids: HTMLElement[] = upShown.map((u) => line({ group: 'uploaded', author: String(u.name) },
      personFace(String(u.id || u.name), 'pava v2-ptl-ava', String(u.name)), uploaderLabel(String(u.name), u.id), u.n, ' v2-ss-who',
      `${String(u.name)} 님이 올린 자료`));
    const upHidden = people.length - upShown.length;
    const upMore = moreRow('up', upHidden, upFull, '올린 사람');
    if (upMore) upKids.push(upMore);
    else if (p.uploaded.unnamed) upKids.push(el('span', { class: 'v2-wcat v2-ptl v2-kcat v2-ss-none', title: '올린 사람이 기록되지 않은 파일: 「올린 자료」에서 함께 보입니다' },
      icon('person', 'v2-ptl-ic'), el('span', { class: 'n', text: '기록 없음' }), cnt(p.uploaded.unnamed)));
    if (!p.uploaded.n) upKids.push(el('p', { class: 'v2-ksp-empty', text: '아직 올린 파일이 없어요. 머리의 ＋ 로 올리면 여기 모입니다.' }));

    //  ② 수집한 자료: 앱 줄, 그 아래 자리 줄(채널 · 저장소).
    const colKids: HTMLElement[] = [];
    for (const a of apps) {
      colKids.push(line({ system: a.system }, srcAppMark(a.system), srcSysLabel(a.system), a.n, ' v2-ss-app', `${srcSysLabel(a.system)}에서 가져온 자료`));
      const key = 'app:' + a.system;
      const full = srcMore.has(key);
      const shown = full ? a.containers : a.containers.slice(0, alloc[key] ?? a.containers.length);
      for (const c of shown) {
        const label = (isChatSys(a.system) ? '#' : '') + c.name;
        colKids.push(line({ system: a.system, container: c.name }, el('span', { class: 'v2-ss-kidpad', 'aria-hidden': 'true' }), label, c.n, ' v2-ss-kid', `${srcSysLabel(a.system)} · ${label}`));
      }
      const more = moreRow(key, a.containers.length - shown.length, full, srcSysLabel(a.system) + '의 자리');
      if (more) { more.classList.add('v2-ss-kidmore'); colKids.push(more); }
    }
    if (!apps.length) colKids.push(el('p', { class: 'v2-ksp-empty', text: '연결한 앱에서 가져온 자료가 아직 없어요.' }));

    //  ③ 라이블리에서 만든 자료: 두 줄.
    const madeKids = [
      line({ group: 'made_ai' }, icon('spark', 'v2-ptl-ic'), 'AI가 만든 파일', p.made.ai, '', 'AI 세션이 프로젝트 폴더에 쓴 파일'),
      line({ group: 'made_note' }, icon('pen', 'v2-ptl-ic'), '직접 적은 글', p.made.note, '', '라이블리에 직접 적은 글(전사록 · 회의록 등)'),
    ];
    return [
      card('up', { group: 'uploaded' }, 'upload', '올린 자료', p.uploaded.n, '올린 자료: 사람이 바깥에서 가져온 파일(자료 앱 · 세션 입력칸 · 프로젝트 폴더 · 태스크 첨부)', upKids),
      card('col', { group: 'collected' }, 'inbox', '수집한 자료', p.collected.n, '수집한 자료: 연결한 앱(슬랙 · 디스코드 · 깃허브 …)에서 가져온 것', colKids),
      card('made', { group: 'made' }, 'bolt', '라이블리에서 만든 자료', p.made.n, '라이블리에서 만든 자료: AI가 만든 파일과 직접 적은 글', madeKids),
    ];
  };

  const allOn = isOn({});
  const allRow = el('a', { class: 'v2-wcat v2-ptl v2-kview' + (allOn ? ' on' : ''), href: sourcesHref({}), 'data-sel': '', title: '모든 자료: 들어온 길과 상관없이 최근 순',
    ...(allOn ? { 'aria-current': 'page' } : {}) },
    icon('src', 'v2-ptl-ic'), el('span', { class: 'n', text: '모든 자료' }), p ? cnt(p.total) : null);
  const keep = listBefore();
  const listEl = el('div', { class: 'v2-app-list v2-kshelf', 'aria-label': '자료 갈래' });
  appListEl = listEl;
  host.replaceChildren(
    ...topBits(navEl, navHost),
    el('section', { class: 'v2-app-space v2-srcside', 'aria-label': '자료' },
      secHead('자료', sourcesSideCount(),
        el('button', { class: 'v2-app-new', type: 'button', 'aria-label': '파일 올리기',
          title: '파일 올리기 — 올린 순간부터 AI 가 읽을 수 있어요', onclick: () => sourcesUploadPick() },
          sv('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }, sv('path', { d: 'M12 5v14M5 12h14' }))),
        findBtnEl),
      ...(findOn ? [el('div', { class: 'v2-find v2-find--apps' }, sourcesFindInput(() => redraw()))] : []),
      el('nav', { class: 'v2-kviews', 'aria-label': '모든 자료' }, allRow),
      listEl),
    appFoot());
  fitWikiList(listEl, order, sizes, forced, build);
  listAfter(keep);
  bindSideKeys();
}

// ══ [분류체계] 앱 사이드바 (#4233). 위키 사이드바 3판과 같은 부품(고정 두 줄 · 이름표 · 묶음 카드 · 높이에 맞춘 줄 나누기) ══
//  고정 두 줄 = 「전체 지도 N」(쓰는 중인 분류 수) · 「손볼 것 N」(정의 없음 · 빈 분류 · 제안 대기인 분류 수).
//  묶음 카드의 줄 = 빈 분류가 아닌 분류(지식 많은 순, 수는 지식 수). 빈 분류는 「N개 더 · 빈 분류 M」 줄 안으로 접힌다.
//  재료는 taxonomy.ts 가 쥔다(앱 화면과 같은 캐시). 팀 · 담당 개념은 없다(#4233 에서 걷었다).
const taxClosed = new Set<string>();
const taxMore = new Set<string>();
/** 지금 보는 것. 주소에서 읽는다(`#/taxonomy` · `?view=fix` · `/<id>`). */
function taxActive(): { view: 'map' | 'fix' | 'cat'; id: number } {
  const h = location.hash.replace(/^#\/?/, '');
  const [path, q] = h.split('?');
  const segs = path.split('/').filter(Boolean);
  if (segs[0] !== 'taxonomy') return { view: 'map', id: 0 };
  if (segs[1]) return { view: 'cat', id: Number(decodeURIComponent(segs[1])) || 0 };
  return { view: /(^|&)view=fix(&|$)/.test(q || '') ? 'fix' : 'map', id: 0 };
}
function renderTaxonomySection(): void {
  if (!last) return;
  const { host } = last;
  const navEl = navRow();
  const navHost = hooks.navHost?.() || null;
  if (navHost) { navHost.querySelector('.v2-side-nav')?.remove(); navHost.prepend(navEl); }
  loadTaxonomy(() => { if (last && last.activeKey() === 'taxonomy') redraw(); });
  bindWikiResize();
  const d = taxonomyData();
  const at = taxActive();
  const edit = hasScope('context');
  const fmtN = (n: number): string => Number(n).toLocaleString('en-US');
  const active = d ? d.cats.filter((c) => !taxArchived(c)) : [];
  const fixN = d ? taxFixList(d.cats, d.counts).length : null;
  const reload = (): void => { loadTaxonomy(() => { if (last && last.activeKey() === 'taxonomy') redraw(); }, true); };

  //  묶음(sort 순) + 모르는 묶음 · 묶음 없음은 맨 끝 한 카드(그런 분류가 있을 때만). 전체 지도(planTaxMap)와 같은 규칙.
  const groups = d ? [...d.groups].sort((a, b) => (Number(a.sort) || 0) - (Number(b.sort) || 0)) : [];
  const known = new Set(groups.map((g) => g.key));
  const cards = groups.map((g) => ({ key: g.key, name: g.name, hint: String(g.hint || '') }));
  if (active.some((c) => !known.has(taxGroupKey(c)))) cards.push({ key: '', name: '묶음 없음', hint: '' });
  const rank = (a: { name: string }, b: { name: string }, ka: number, kb: number): number => kb - ka || a.name.localeCompare(b.name, 'ko');
  const parts = cards.map((g) => {
    const inG = active.filter((c) => (g.key ? taxGroupKey(c) === g.key : !known.has(taxGroupKey(c))));
    const rows = inG.filter((c) => !taxEmpty(c, d!.counts)).sort((a, b) => rank(a, b, taxKnow(a), taxKnow(b)));
    const empties = inG.filter((c) => taxEmpty(c, d!.counts)).sort((a, b) => a.name.localeCompare(b.name, 'ko'));
    const full = taxMore.has(g.key) || empties.some((c) => taxCatId(c) === at.id);
    const idx = rows.findIndex((c) => taxCatId(c) === at.id);
    const open = !taxClosed.has(g.key) || rows.some((c) => taxCatId(c) === at.id) || empties.some((c) => taxCatId(c) === at.id);
    return { g, rows, empties, full, open, forced: idx >= 0 ? idx + 1 : 0, sum: inG.reduce((a, c) => a + taxKnow(c), 0) };
  });
  const order = parts.filter((x) => x.open && !x.full).map((x) => x.g.key);
  const sizes = Object.fromEntries(parts.map((x) => [x.g.key, x.rows.length]));
  const forced = Object.fromEntries(parts.filter((x) => x.forced).map((x) => [x.g.key, x.forced]));

  const catRow = (c: (typeof active)[number]): HTMLElement => {
    const on = at.view === 'cat' && at.id === taxCatId(c);
    const n = taxKnow(c);
    return el('a', { class: 'v2-wcat v2-ptl v2-kcat' + (on ? ' on' : '') + (n ? '' : ' zero'), href: '#/taxonomy/' + encodeURIComponent(String(taxCatId(c))),
      title: c.name, ...(on ? { 'aria-current': 'true' } : {}) },
      icon('list', 'v2-ptl-ic'), el('span', { class: 'n', text: c.name }), el('span', { class: 'v2-cnt', text: fmtN(n) }));
  };
  const moreRow = (x: (typeof parts)[number], hidden: number): HTMLElement | null => {
    const e = x.empties.length;
    if (!x.full && hidden <= 0 && !e) return null;
    const label = x.full ? '접기' : hidden > 0 ? `${hidden}개 더${e ? ` · 빈 분류 ${e}` : ''}` : `빈 분류 ${e}`;
    return el('button', { class: 'v2-pg-past' + (x.full ? ' open' : ''), type: 'button', 'aria-expanded': String(x.full),
      title: x.full ? '이 묶음 접기' : '이 묶음의 분류 전부 보기',
      onclick: (ev: Event) => { ev.preventDefault(); if (taxMore.has(x.g.key)) taxMore.delete(x.g.key); else taxMore.add(x.g.key); redraw(); } },
      el('span', { class: 'v2-car', 'aria-hidden': 'true', text: '\u203a' }), el('span', { class: 'n', text: label })) as HTMLElement;
  };
  const card = (x: (typeof parts)[number], n: number): HTMLElement => {
    const shown = x.full ? [...x.rows, ...x.empties] : x.rows.slice(0, n);
    const kids: HTMLElement[] = shown.map(catRow);
    const more = moreRow(x, x.full ? 0 : x.rows.length - shown.length);
    if (more) kids.push(more);
    if (!x.rows.length && !x.empties.length) kids.push(el('p', { class: 'v2-ksp-empty', text: '아직 이 묶음에 든 분류가 없어요.' }));
    return el('section', { class: 'v2-ksp' + (x.open ? ' open' : ''), 'aria-label': x.g.name, 'data-grp': x.g.key },
      el('div', { class: 'v2-ksp-h' },
        el('button', { class: 'v2-ksp-t', type: 'button', 'aria-expanded': String(x.open), title: x.g.hint || x.g.name,
          onclick: () => { if (taxClosed.has(x.g.key)) taxClosed.delete(x.g.key); else taxClosed.add(x.g.key); redraw(); } },
          el('span', { class: 'v2-car', 'aria-hidden': 'true', text: '\u203a' }), icon('layers', 'v2-ksp-ic'), el('span', { class: 'n', text: x.g.name })),
        el('span', { class: 'v2-cnt', text: fmtN(x.sum) })),
      x.open ? el('div', { class: 'v2-ksp-b' }, ...kids) : null);
  };
  const build = (alloc: Record<string, number>): HTMLElement[] => {
    if (!d) return [el('p', { class: 'v2-empty', text: '불러오는 중…' })];
    if (!d.cats.length) return [el('p', { class: 'v2-empty', text: '아직 분류가 없어요.' })];
    return [
      el('div', { class: 'v2-app-group v2-kgroup', role: 'presentation' },
        el('span', { class: 'n', text: '묶음' }),
        edit ? el('button', { class: 'v2-kedit', type: 'button', title: '묶음 이름 · 순서 · 새 묶음 · 지우기', onclick: () => openGroupManager(reload) },
          icon('pen', 'v2-kedit-ic'), el('span', { text: '정리' })) : null),
      ...parts.map((x) => card(x, alloc[x.g.key] ?? x.rows.length)),
    ];
  };
  const keep = listBefore();
  const listEl = el('div', { class: 'v2-app-list v2-kshelf', 'aria-label': '묶음' });
  appListEl = listEl;
  const fixRow = (href: string, ic: string, label: string, n: number | null, on: boolean, tip: string): HTMLElement =>
    el('a', { class: 'v2-wcat v2-ptl v2-kview' + (on ? ' on' : ''), href, title: tip, ...(on ? { 'aria-current': 'true' } : {}) },
      icon(ic, 'v2-ptl-ic'), el('span', { class: 'n', text: label }), n != null ? el('span', { class: 'v2-cnt', text: fmtN(n) }) : null);
  host.replaceChildren(
    ...topBits(navEl, navHost),
    el('section', { class: 'v2-app-space', 'aria-label': '분류체계' },
      secHead('분류체계', d ? active.length : null,
        edit ? el('button', { class: 'v2-app-new', type: 'button', 'aria-label': '새 분류', title: '새 분류를 만듭니다',
          onclick: () => void openTaxForm(null, reload) },
          sv('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }, sv('path', { d: 'M12 5v14M5 12h14' }))) : null),
      el('nav', { class: 'v2-kviews', 'aria-label': '분류 모아 보기' },
        fixRow('#/taxonomy', 'chart', '전체 지도', d ? active.length : null, at.view === 'map', '전체 지도: 묶음마다 분류와 지식 수 · 프로젝트 수'),
        fixRow('#/taxonomy?view=fix', 'alert', '손볼 것', fixN, at.view === 'fix', '손볼 것: 정의 없음 · 빈 분류 · 제안 대기')),
      listEl),
    appFoot());
  fitWikiList(listEl, order, sizes, forced, build);
  listAfter(keep);
  bindSideKeys();
}

function renderHomeApps(): void {
  if (!last) return;
  const { host } = last;
  //  #3870 — 세션 · 프로젝트 목록을 받기 전엔 줄을 세우지 않는다(lib/side-boot 머리말). 그 판의 재료는 이 브라우저에
  //   저장돼 있던 창뿐이라, 세우면 옛 이름 · 「AI 세션」 · 지운 세션이 「오늘」 아래 줄로 섰다가 정본이 오면 통째로 바뀐다.
  //   붓(listPaint)도 같은 판정을 탄다 — 받기 전 판에서 목록만 다시 그려도(묶기 단추 · «마지막으로 시킨 말» 도착) 줄이 안 선다.
  const ready = (): boolean => !!last && sideTruthReady(last.data);
  const count = ready() ? hooks.instances!().length : null;
  //  목록만 다시 그리는 붓은 **여기 재료로** 짓는다(#2534) — 묶음 토글이 홈의 목록을 홈의 것으로 채우게.
  const kids = (): HTMLElement[] => (ready() ? appListKids(hooks.instances!()) : bootKids());
  listPaint = () => paintList(kids);
  const keep = listBefore();
  const listEl = el('div', { class: 'v2-app-list v2-home-cards', role: 'list', 'aria-label': '열린 앱' }, ...kids());   // #4233 — 홈 목록의 카드 간격 한 벌(47-v2-rail.css)
  appListEl = listEl;

  //  데스크톱 앱이면 이 줄은 창 맨 윗줄로 간다(#1954 상민님: 상단 탭이 빠져 그 자리가 비었다).
  //  브라우저에선 navHost 가 null 이라 종전대로 사이드바 맨 위에 남는다.
  const navEl = navRow();
  const navHost = hooks.navHost?.() || null;
  if (navHost) { navHost.querySelector('.v2-side-nav')?.remove(); navHost.prepend(navEl); }

  //  #2016 — 문패 카드와 [나]는 **레일**로 갔다(펼치면 카드, 접히면 타일 / 발치의 나). 여기 사본을 남기지 않는다.
  //   대신 발치 도크에 있던 넷 중 **확인할 것 · 리브 · 외부 앱 연결**이 목록 위 고정 행으로 돌아온다 —
  //   셋 다 '홈에서 늘 가는 곳'이고, 아이콘만 여섯 늘어선 도크에서는 무엇인지 읽히지 않았다.
  //   아카이브 · 휴지통은 [프로젝트] 구역 발치로, 모든 앱은 레일의 [앱]으로 갔다.
  //  #2016 2차 — 확인할 것·리브는 **레일**로 갔다(슬랙의 내 활동 자리). 홈 사이드바는 열린 앱 목록뿐이다.
  //   지난 세션 · 휴지통 · 외부 앱 연결은 #5568 부터 앱 찾기의 앱이다(그 전엔 어느 구역에서나 발치 도크에 있었다).
  host.replaceChildren(
    ...topBits(navEl, navHost),
    el('section', { class: 'v2-app-space', 'aria-label': '앱' },
      secHead('앱', count,
        //  새 작업은 목록 위 큰 버튼이 아니라 머리글의 ＋ 하나다(#1954) — 목록이 세로를 더 쓴다.
        el('button', { class: 'v2-app-new', type: 'button', 'aria-label': '새 작업 열기', title: '새 작업 — 무엇이든 시키거나 앱을 고릅니다',
          onclick: () => hooks.onNewTask?.() },
          sv('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }, sv('path', { d: 'M12 5v14M5 12h14' }))),
        invitedBtn(),
        axisBtn()),
      listEl),
    appFoot());

  listAfter(keep);
  bindSideKeys();
}

// ══ [AI 세션] 구역 (#2016 → #4158) ═══════════════════════════════════════════
//  홈이 '열린 것'이라면 이 구역은 **세션 전체**다 — 이 브라우저에서 안 열었어도 박스에서 돌면 여기 있다.
//  ★ #4158(회의 #3977, 2026-09-14) — 그 전체 목록은 이제 **가운데 화면**(bins.ts renderSessAll)이 든다. 사이드바는
//   프로젝트 리스트다(아래 renderSessions 머리말). 아래 sessAsInst 는 [확인할 것] 사이드바가 계속 쓴다.
/**
 * 세션 하나를 목록의 공용 자료형(SideInstance)으로 옮긴다(#2033).
 *  ★ 이렇게 두면 [AI 세션]·[확인할 것]이 홈과 **같은 붓**(appRowEl · appListKids)을 쓴다 — 행 문법도,
 *   묶는 축 토글도, 뒤에 붙는 고침도 한 자리에서 온다. 종전엔 행 그리는 코드가 두 벌이라(sessInstRow)
 *   같은 목록인데 홈에만 있던 것이 조용히 생겼다: 남의 세션 주인 얼굴(#2026)이 여기 없었고, 행을 눌렀을 때
 *   홈은 탭을 재사용하는데 여기는 주소로 곧장 갈아탔다.
 */
function sessAsInst(s: Sess, pastRow: boolean, group: string): SideInstance {
  //  줄이 **설** 프로젝트(#4551) — 위탁 워커는 소속이 아니라 시킨 세션의 프로젝트 아래에 선다. 사람 세션은 소속 그대로다.
  const sid = sideProjectId(s);
  const p = sid ? last!.data.projects.find((x) => x.id === sid) : null;
  const t = sessText(s, p ? p.name : '');
  const ak = last!.activeKey();
  //  위탁 워커 줄(#4551) — 홈 행(main.ts sideRowFace)과 같은 얼굴. 잣대는 lib/liv-work.
  const mark = s.task || null;
  //  앱빌딩 세션(#4632) — 망치 든 말풍선 · 누르면 앱빌더 안 그 앱의 만들기 화면.
  const bld = !mark && isBuilderSession(s.label, p ? p.name : '');
  //  ★ 홈과 같은 자(#3778 2판) — 셋만 점이 된다. 종전엔 아홉 가지를 전부 넘겨, 색 규칙이 없는 상태가
  //   `currentColor` 로 떨어져 **대기 중과 오프라인이 같은 글자색 점**이 됐다(의도한 회색이 아니었다).
  //  #4783 — 꺼진 세션도 시스템이 껐거나 고장 났으면 그 점이 선다(views.ts stopDot — 홈 ① 과 같은 규칙).
  const st = !pastRow ? (isDotState(s.stateKey) ? s.stateKey : '') : (s.stopDot || '');
  const ownerId = String((s.raw && s.raw.owner) || '');
  return {
    id: 'sess:' + s.id,
    route: bld ? '#/builder/s/' + encodeURIComponent(s.id) : '#/s/' + encodeURIComponent(s.id),
    title: mark ? livWorkName(s.label, mark) : t.main,
    active: ak === 's:' + s.id || (!!s.logId && ak === 's:' + s.logId),
    icon: mark ? 'liv' : bld ? 'buildsess' : 'chat',
    meta: bld ? '앱빌딩 세션' + (t.sub ? ' · ' + t.sub : '') : (t.sub || when(s.lastSeen)),
    ask: mark ? livWorkNote(mark) : lastAsk(s),   // 둘째 줄 = 내 마지막 말(#2016 6차) — 홈 행과 같은 붓(appRowEl)이 그린다
    project: p ? { id: p.id, name: p.name } : null,
    livelyMode: sessionLivelyMode(s.raw),
    liv: isLooseLivWork(s),
    group,
    status: st ? { key: st, label: stLabel(st) } : null,
    //  ★ 끝난 세션이라는 사실을 **행에 실어 보낸다**(#3778). 이 함수는 그걸 이미 알고 있었는데(pastRow)
    //   × 의 뜻과 상태 점을 끄는 데만 쓰고 넘기지 않아서, 홈에는 있는 두 가지가 이 구역엔 없었다:
    //   흐린 톤(.v2-app-inst--past)과 카드 안 「지난 세션 n」 접힘. 같은 목록이 어디서 보느냐에 따라
    //   다른 말을 하면 사람은 그걸 «없어졌다» 로 겪는다(이름 수정이 트리에만 있던 것과 같은 종류).
    past: pastRow && s.stopPast !== false,   // #4783 — 시스템이 끈 것·고장은 «지난 세션» 이 아니다(홈 ① 과 같다)
    //  남의 세션이면 주인 얼굴 — 홈이 이미 하는 일이다(#2026). 이 구역은 남의 세션이 **더 많이** 서는 곳이라
    //   여기 없던 게 더 이상했다.
    owner: isMine(s) ? null : { id: ownerId, name: ownerName(s) },
    at: s.lastSeen || 0,
    //  × 의 뜻 — **어느 목록에서든 «치움»** 이다(#3857, 상민님 2026-09-10). 종전엔 이 구역의 × 가 «보관(지난 세션으로)»
    //   = 실제로 박스를 내리는 회수였고, 홈의 × 는 목록에서 치우기라 **같은 글리프가 파괴력이 다른 두 뜻**이었다.
    //   실행 축(회수)은 정책만 한다 — 사람이 누르는 단추는 보임 축(치움·휴지통)뿐이다(⏹ 불요).
    //   지난 세션의 그 자리는 여전히 휴지통이다.
    //  ⚠ 남의 세션엔 안 그린다(null) — 서버도 소유자만 허용하므로, 그리면 눌러 보고 실패하는 단추가 된다.
    close: !isMine(s) ? null
      : pastRow
        ? { kind: 'trash' as const, label: `「${t.main}」 휴지통으로`,
            title: '휴지통으로 보내기 — 목록에서 빠지고, 휴지통에서 되돌리거나 완전히 지울 수 있어요',
            run: () => { void doTrash(s); } }
        : { kind: 'x' as const, label: `「${t.main}」 목록에서 치우기`,
            title: DISMISS_TIP,
            run: () => { hooks.onCloseInstance?.('sess:' + s.id); } },
  };
}

/**
 * [AI 세션] 사이드바 (#4158 → #4233 2안).
 *
 *  회의 #3977(2026-09-14) 결정 원문: «AI 세션 탭 = 전체 세션 풀스크린 조회. 중복 세션 사이드바 제거, 사이드바엔 프로젝트
 *   리스트(클릭 → 그 안 세션 필터)». ⇒ 세션 줄은 가운데 전체 목록(bins.ts renderSessAll)이 **홈과 한 자**로 든다. 여기는 그 목록을
 *   거르는 자리다(세션 줄을 한 벌 더 그리지 않는다).
 *  #4233 2안(원준 2026-09-25 «AI 세션 사이드바는 시간순으로도 리스트 단위로도 사람 단위로도 묶을 수 있게» → «2안이 좋아»):
 *   · 머리의 [시간별 ⌄] 드롭다운 하나가 묶기 기준을 고른다(시간별 · 리스트별 · 사람별 · 상태별, 구분선 아래 묶지 않음). 본문 도구줄에는 없다.
 *   · 기준의 묶음마다 카드 한 장 — 위키 사이드바 3판과 같은 부품(고정 줄 → 이름표 → .v2-ksp 카드 → 「N개 더」). 카드 안 줄은 그 묶음의 프로젝트.
 *   · 카드 머리를 누르면 그 묶음, 줄을 누르면 그 묶음 × 그 프로젝트만 가운데 목록에 보인다. 「전체」 는 거르개를 푼다.
 *   · 줄 수는 위키 사이드바의 줄 나누기(allocWikiRows · fitWikiList)로 나눈다 — 첫 화면에 스크롤 없이.
 *   · 묶지 않음이면 카드 없이 「전체」 와 프로젝트 줄(종전 모양)만.
 *  ⚠ 고른 것(기준 · 카드 · 줄)은 sess-scope.ts 한 자리 — 가운데 목록이 같은 값을 읽는다. 판정은 lib/sess-all.ts(순수 · scripts/sess-all.test.mjs).
 *  ⚠ 기억하지 않는다(페이지 수명 — 새로 열면 늘 시간별 · 전체). 줄은 링크가 아니라 **단추**다(주소를 바꾸지 않는 거르개).
 *   폰 서랍은 셸이 닫는다(main.ts showSessAll).
 */
const sessMore = new Set<string>();
/** 접힌 카드를 펼친 기준(«리스트 N개 더» 를 누른 기준) — 페이지 수명. */
const sessCardsOpen = new Set<string>();
let sessResizeBound = false;
function bindSessResize(): void {
  if (sessResizeBound) return;
  sessResizeBound = true;
  let t = 0;
  window.addEventListener('resize', () => {
    window.clearTimeout(t);
    t = window.setTimeout(() => { if (last && ((hooks.section?.() || 'home') === 'sess' || last.activeKey() === 'app:sessions')) redraw(); }, 150);
  });
}
/** 사람 key('me' · 사람 id)를 이름으로 — 카드 머리 · 본문 빵부스러기가 같은 말을 쓴다. */
export function sessOwnerLabel(k: string): string {
  if (k === 'me') return '나';
  const m = people[k];
  return (m && m.display_name) || k || '알 수 없음';
}

function renderSessions(): void {
  if (!last) return;
  const { host, data } = last;
  const navEl = navRow();
  const navHost = hooks.navHost?.() || null;
  if (navHost) { navHost.querySelector('.v2-side-nav')?.remove(); navHost.prepend(navEl); }
  bindSessResize();

  const now = Date.now();
  const projOf = new Map(data.projects.map((p) => [p.id, p]));
  //  #5579 — 사이드바 카드의 수는 가운데 목록의 **기본 보기**와 같은 것을 센다 — AI · 예약 작업이 연 세션은 빠진다(「AI가 연 세션」 칩으로 본다).
  const items = data.sessions.filter((s) => !isTrashedSess(s) && !isMachineOpened(s)).map((s) => {
    const p = s.projectId != null ? projOf.get(s.projectId) : undefined;
    return { projectId: s.projectId, trashedAt: s.trashedAt || null, lastSeen: s.lastSeen, stateKey: s.stateKey,
      owner: isMineSess(s) ? 'me' : String((s.raw && s.raw.owner) || ''), listId: p ? (p.list_id ?? null) : null };
  });
  const total = items.length;
  const ready = sideTruthReady(data);   // #3870 — 받기 전엔 «전체 0 · 아직 세션이 없어요» 라고 말하지 않는다
  let sc = sessScope();
  const cards = sideCards(items, sc.by, now, rankOf);
  const lines = projectLines(items);
  //  고른 카드 · 줄이 사라졌으면(그 세션을 전부 버렸다 등) 푼다 — 안 그러면 가운데가 비었는데 그 까닭이 화면에 없다.
  //  ⚠ 셸이 다음 판(syncShell)에 가운데를 다시 그릴 때 이 값을 읽으므로 따로 알리지 않는다.
  const settled = settleScope(sc, cards, lines);
  if (settled !== sc) { setSessScope(settled); sc = settled; }
  //  keepDrawer — 묶기 기준을 바꿀 때는 폰 서랍을 닫지 않는다(새 카드를 봐야 한다). 카드 · 줄을 고를 때만 닫고 목록을 보인다.
  const pick = (next: SessScope, keepDrawer = false): void => { setSessScope(next); redraw(); hooks.onSessProject?.({ keepDrawer }); };
  const fmtN = (n: number): string => Number(n).toLocaleString('en-US');
  const byLabel = (SESS_GROUP_BYS.find((b) => b.key === sc.by) || SESS_GROUP_BYS[0]).label;
  const pname = (pid: number): string => (pid ? ((projOf.get(pid) || { name: '' }).name || `#${pid}`) : NO_PROJECT_NAME);

  //  머리 드롭다운 — 기준 넷, 구분선 아래 묶지 않음. 칸 오른쪽 흐린 글은 그 기준의 묶음 수.
  const byBtn = el('button', { class: 'v2-sgb', type: 'button', 'aria-haspopup': 'menu', 'data-grpby': sc.by, title: '묶는 기준을 고릅니다',
    onclick: (ev: MouseEvent) => {
      const r = (ev.currentTarget as HTMLElement).getBoundingClientRect();
      const row = (b: (typeof SESS_GROUP_BYS)[number]): CtxRow => ({ label: b.label, checked: b.key === sc.by,
        hint: b.key === 'none' ? '' : `${sideCards(items, b.key, now, rankOf).length}묶음`,
        run: () => pick(withGroupBy(sessScope(), b.key), true) });
      ctxMenu(r.left, r.bottom + 4, [
        ...SESS_GROUP_BYS.filter((b) => b.key !== 'none').map(row),
        { label: '', sep: true },
        ...SESS_GROUP_BYS.filter((b) => b.key === 'none').map(row),
      ], { title: '묶기', sub: '묶음 안은 최근 활동 순' });
    } },
    el('span', { class: 'n', text: byLabel }),
    sv('svg', { viewBox: '0 0 24 24', class: 'v2-sgb-car', 'aria-hidden': 'true' }, sv('path', { d: 'M6 9l6 6 6-6' })));

  //  고정 줄 「전체」 — 거르개를 푼다(기준은 그대로).
  const allOn = sc.group === null && sc.proj === null;
  const allRow = el('button', { class: 'v2-wcat v2-ptl v2-kview v2-sproj' + (allOn ? ' on' : ''), type: 'button', 'aria-pressed': String(allOn),
    title: '모든 세션 — 가운데 목록의 거르개를 풉니다', onclick: () => pick({ by: sc.by, group: null, proj: null }) },
    icon('chat', 'v2-ptl-ic'), el('span', { class: 'n', text: '전체' }), ready ? el('span', { class: 'v2-cnt', text: fmtN(total) }) : null);

  //  카드 안 줄 — 프로젝트. 누르면 그 묶음 × 그 프로젝트(묶지 않음이면 그 프로젝트).
  const lineRow = (group: string | null, l: SideCardProj): HTMLElement => {
    const on = sc.group === group && sc.proj === l.pid;
    return el('button', { class: 'v2-wcat v2-ptl v2-kcat v2-sproj' + (l.pid ? '' : ' v2-ptl--none') + (on ? ' on' : ''), type: 'button', 'aria-pressed': String(on),
      title: `${pname(l.pid)} — 이 ${group === null ? '' : '묶음의 '}프로젝트 세션만 가운데 목록에 보여요`,
      onclick: () => pick({ by: sc.by, group, proj: l.pid }) },
      l.pid ? glyph(projGlyph(16), 'v2-ptl-ic') : glyph('projNone', 'v2-ptl-ic'),   // #4233 — 16px 줄 · 「프로젝트 없음」은 점선 원
      el('span', { class: 'n', text: pname(l.pid) }),
      l.wait ? el('span', { class: 'v2-dot wait', title: '확인 필요 세션이 있어요', 'aria-label': '확인 필요' }) : null,
      el('span', { class: 'v2-cnt', text: fmtN(l.n) }));
  };
  const moreRow = (key: string, hidden: number, full: boolean): HTMLElement | null => {
    if (!full && hidden <= 0) return null;
    return el('button', { class: 'v2-pg-past' + (full ? ' open' : ''), type: 'button', 'aria-expanded': String(full),
      title: full ? '이 묶음 접기 — 처음 화면으로' : '이 묶음의 프로젝트 전부 보기',
      onclick: (ev: Event) => { ev.preventDefault(); if (sessMore.has(key)) sessMore.delete(key); else sessMore.add(key); redraw(); } },
      el('span', { class: 'v2-car', 'aria-hidden': 'true', text: '›' }),
      el('span', { class: 'n', text: full ? '접기' : `${hidden}개 더` })) as HTMLElement;
  };
  //  카드 계획 — 묶지 않음이면 머리 없는 카드 하나(프로젝트 줄), 그 밖엔 묶음마다 한 장.
  const plans = sc.by === 'none'
    ? [{ key: '', group: null as string | null, name: '', n: total, lines }]
    : cards.map((c) => ({ key: c.key, group: c.key as string | null, name: sessGroupName(sc.by, c.key, data, sessOwnerLabel), n: c.n, lines: c.projects }));
  const full = (k: string): boolean => sessMore.has(`${sc.by}:${k}`);
  const sizes = Object.fromEntries(plans.map((x) => [x.key, x.lines.length]));
  //  고른 줄은 늘 보인다(가려진 채로 «지금 여기» 가 안 보이면 안 된다).
  const forced: Record<string, number> = {};
  for (const x of plans) if (sc.proj !== null && x.group === sc.group) { const at = x.lines.findIndex((l) => l.pid === sc.proj); if (at >= 0) forced[x.key] = at + 1; }
  const card = (x: (typeof plans)[number], n: number): HTMLElement => {
    const isFull = full(x.key);
    const shown = isFull ? x.lines : x.lines.slice(0, n);
    const kids: HTMLElement[] = shown.map((l) => lineRow(x.group, l));
    const more = moreRow(`${sc.by}:${x.key}`, x.lines.length - shown.length, isFull);
    if (more) kids.push(more);
    if (sc.by === 'none') return el('section', { class: 'v2-ksp open', 'aria-label': '프로젝트', 'data-grp': 'none' }, el('div', { class: 'v2-ksp-b' }, ...kids));
    const headOn = sc.group === x.key && sc.proj === null;
    return el('section', { class: 'v2-ksp v2-pcard v2-scard open', 'aria-label': x.name, 'data-grp': x.key },
      el('div', { class: 'v2-ksp-h' + (headOn ? ' on' : '') },
        el('button', { class: 'v2-ksp-t', type: 'button', 'aria-pressed': String(headOn), title: `${x.name} — 이 묶음 세션만 가운데 목록에 보여요`,
          onclick: () => pick({ by: sc.by, group: x.key, proj: null }) },
          el('span', { class: 'v2-car', 'aria-hidden': 'true', text: '›' }),
          icon(sc.by === 'day' ? 'clock' : sc.by === 'owner' ? 'person' : 'layers', 'v2-ksp-ic'),
          el('span', { class: 'n', text: x.name })),
        el('span', { class: 'v2-cnt', text: fmtN(x.n) })),
      el('div', { class: 'v2-ksp-b' }, ...kids));
  };
  //  카드가 많으면(리스트별 13장 등) 들어가는 만큼만 세우고 나머지는 «리스트 N개 더» 한 줄로 접는다 — 첫 화면은 스크롤 없이
  //   (원준 2026-09-25, 위키 사이드바와 같은 규칙). 몇 장이 들어가는지는 fitSessCards 가 재고, 무엇을 세울지는 lib planSideCards.
  const cardsOpen = sessCardsOpen.has(sc.by);
  const foldRow = (hidden: number): HTMLElement | null => {
    if (sc.by === 'none' || (!cardsOpen && hidden <= 0)) return null;
    return el('button', { class: 'v2-pg-past v2-scards-more' + (cardsOpen ? ' open' : ''), type: 'button', 'aria-expanded': String(cardsOpen),
      title: cardsOpen ? '처음 화면으로 접습니다' : '접힌 카드를 모두 펼칩니다',
      onclick: (ev: Event) => { ev.preventDefault(); if (sessCardsOpen.has(sc.by)) sessCardsOpen.delete(sc.by); else sessCardsOpen.add(sc.by); redraw(); } },
      el('span', { class: 'v2-car', 'aria-hidden': 'true', text: '\u203a' }),
      el('span', { class: 'n', text: cardsOpen ? '접기' : hiddenCardsLabel(sc.by, hidden) })) as HTMLElement;
  };
  const planFor = (fit: number) => planSideCards(plans.map((x) => x.key), fit, sc.by === 'none' ? null : sc.group, cardsOpen || sc.by === 'none');
  const build = (shownKeys: string[], hidden: number) => (alloc: Record<string, number>): HTMLElement[] => {
    if (!ready) return bootKids();
    if (!total) return [el('p', { class: 'v2-empty', text: '아직 세션이 없어요. 홈에서 무엇이든 시켜 보세요.' })];
    const shownPlans = plans.filter((x) => shownKeys.includes(x.key));
    return [
      el('div', { class: 'v2-app-group v2-kgroup', role: 'presentation' },
        el('span', { class: 'n', text: sc.by === 'none' ? '프로젝트' : byLabel }),
        sc.by === 'list' ? el('a', { class: 'v2-kedit', href: projLandingRoute(), title: '리스트 정리 — 프로젝트 탭에서 리스트를 옮기고 고칩니다' },
          icon('pen', 'v2-kedit-ic'), el('span', { text: '정리' })) : null),
      ...shownPlans.map((x) => card(x, alloc[x.key] ?? x.lines.length)),
      foldRow(hidden),
    ].filter((n): n is HTMLElement => !!n);
  };

  const keep = listBefore();
  const listEl = el('div', { class: 'v2-app-list v2-kshelf v2-sshelf', 'aria-label': '세션 목록 ' + byLabel });
  appListEl = listEl;

  host.replaceChildren(
    ...topBits(navEl, navHost),
    el('section', { class: 'v2-app-space', 'aria-label': '세션 목록' },
      secHead('세션 목록', total || null, byBtn,
        el('button', { class: 'v2-app-new', type: 'button', 'aria-label': '새 세션', title: '새 세션 — 홈에서 무엇이든 시키면 열려요',
          onclick: () => hooks.onNewTask?.() },
          sv('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }, sv('path', { d: 'M12 5v14M5 12h14' })))),
      el('nav', { class: 'v2-kviews', 'aria-label': '전체 세션' }, allRow),
      listEl),
    appFoot(footLink('#/app/sessions', 'sess', '세션 이력')));   // #4233: 세션 이력 앱과 같은 그림(말풍선은 세션 하나의 그림이다)

  fitSessCards(listEl, plans.length, (fit) => {
    const p = planFor(fit);
    return { order: p.shown.filter((k) => !full(k)), sizes, forced, build: build(p.shown, p.hidden) };
  });
  listAfter(keep);
  bindSideKeys();
}

// ══ [앱빌더] 앱 사이드바 (#4632) ══════════════════════════════════════════════════════════════════════
//  원준 2026-10-17 «앱 빌더의 사이드바도 기획해줘 … 사이드바 내용까지가 하나의 앱이야». 앱 만드는 서비스들의 왼쪽 줄(v0 · Lovable · 클로드의 「새로 만들기」 +
//   묶음 + 최근 것)을 우리 부품으로 — 고정 줄 둘(새 앱 만들기 · 모든 앱) + 카드 셋(만들던 앱 · 내가 만든 앱 · 팀원이 만든 앱). 위키 · 분류체계 사이드바와 같은 부품이다.
//  · 만들던 앱 줄 → 그 앱을 이어서 만든다(#/builder/s/<세션>) · 짧은 단계(「③ 시안」)가 수 자리에 선다.
//  · 내가 만든 앱 · 팀원이 만든 앱 줄 → 가운데 목록에서 그 카드를 골라 배포 설정을 연다(#/builder?sel=<앱>). 고치기는 그 패널 · 카드의 단추로.
//  · 켜진 줄 = 지금 앱빌더가 보는 것(lib/builder-flow builderSideKey) — 이어 만드는 그 앱 · 고치는 그 앱 · 고른 카드.
//  · 발치는 앱빌더의 것만 — 다 만든 앱을 여는 곳(앱 찾기). 홈의 발치(지난 세션 · 휴지통 · 외부 앱 연결)는 두지 않는다.
//  재료(만들던 앱 판정)는 가운데 목록과 같은 한 벌(builder-model) — 한쪽에만 보이는 앱이 없게.
const bldFold = new Map<string, boolean>();   // 사람이 접고 편 카드. 없으면 만들던 앱 · 내가 만든 앱은 펼침, 팀원이 만든 앱은 접힘
let bldBound = false;
/** 「모든 앱」 의 수 — 가운데 목록에 서는 서로 다른 앱의 수(만들던 앱 · 내가 만든 앱 · 팀원이 만든 앱). 고치던 앱이 두 묶음에 함께 서도 한 번만 센다(감사 6-9). */
function allAppCount(M: { drafts: ReadonlyArray<{ sid: string; appId: string; serverApp?: string }>; mine: ReadonlyArray<{ id: string }>; team: ReadonlyArray<{ id: string }> }): number {
  const keys = new Set<string>();
  M.drafts.forEach((d) => keys.add(d.appId || d.serverApp ? 'a:' + (d.appId || d.serverApp) : 's:' + d.sid));
  M.mine.forEach((a) => keys.add('a:' + a.id)); M.team.forEach((a) => keys.add('a:' + a.id));
  return keys.size;
}
function renderBuilderSection(): void {
  if (!last) return;
  const { host, data } = last;
  const navEl = navRow();
  const navHost = hooks.navHost?.() || null;
  if (navHost) { navHost.querySelector('.v2-side-nav')?.remove(); navHost.prepend(navEl); }
  if (!bldBound) { bldBound = true; onBuilderModel(() => { if (last && ownerNow() === 'builder') redraw(); }); }
  void refreshBuilderModel().catch(() => { /* 다음 그리기에서 다시 받는다 */ });
  //  #3870 — 세션 목록을 받기 전엔 만들던 앱이 덜 서므로 숫자도 «없어요» 도 말하지 않는다(M = null).
  const M = sideTruthReady(data) ? builderModelNow({ projects: () => data.projects, sessions: () => data.sessions, sessionsReady: () => true }) : null;
  const at = builderSideKey(parseBuilderHash(location.hash) || { view: 'list', id: '', how: 'edit' });
  const fix = (href: string, ic: string, label: string, n: number | null, key: string, tip: string, cls = ''): HTMLElement =>
    el('a', { class: 'v2-wcat v2-ptl v2-kview' + cls + (at === key ? ' on' : ''), href, title: tip, ...(at === key ? { 'aria-current': 'true' } : {}) },
      icon(ic, 'v2-ptl-ic'), el('span', { class: 'n', text: label }), n != null ? el('span', { class: 'v2-cnt', text: String(n) }) : null);
  const row = (key: string, href: string, ic: string, label: string, right: string, tip: string): HTMLElement =>
    el('a', { class: 'v2-wcat v2-ptl v2-kcat v2-bld-srow' + (at === key ? ' on' : ''), href, title: tip, 'data-bkey': key, ...(at === key ? { 'aria-current': 'true' } : {}) },
      icon(ic, 'v2-ptl-ic'), el('span', { class: 'n', text: label }), right ? el('span', { class: 'v2-cnt v2-bld-st', text: right }) : null);
  const card = (k: 'draft' | 'mine' | 'team', title: string, ic: string, rows: HTMLElement[], empty: string): HTMLElement => {
    const hasOn = rows.some((r) => r.classList.contains('on'));
    const open = hasOn || (bldFold.has(k) ? !!bldFold.get(k) : k !== 'team');
    return el('section', { class: 'v2-ksp' + (open ? ' open' : ''), 'aria-label': title, 'data-grp': k },
      el('div', { class: 'v2-ksp-h' },
        el('button', { class: 'v2-ksp-t', type: 'button', 'aria-expanded': String(open), title: open ? title + ' 접기' : title + ' 펼치기',
          onclick: () => { bldFold.set(k, !open); redraw(); } },
          el('span', { class: 'v2-car', 'aria-hidden': 'true', text: '\u203a' }), icon(ic, 'v2-ksp-ic'), el('span', { class: 'n', text: title })),
        el('span', { class: 'v2-cnt', text: String(rows.length) })),
      open ? el('div', { class: 'v2-ksp-b' }, ...(rows.length ? rows : [el('p', { class: 'v2-ksp-empty', text: empty })])) : null);
  };
  const appRight = (a: { enabled: boolean; visibility: string }): string => (!a.enabled ? '꺼짐' : a.visibility === 'me' ? '나만' : '');
  const keep = listBefore();
  const listEl = el('div', { class: 'v2-app-list v2-kshelf v2-bld-shelf', 'aria-label': '앱' });
  appListEl = listEl;
  if (!M) listEl.append(el('p', { class: 'v2-empty', text: builderModelFailed() && sideTruthReady(data) ? '앱 목록을 불러오지 못했어요. 잠시 후 다시 시도해주세요.' : '불러오는 중…' }));
  else {
    //  툴팁 — 이름. 지금 단계. 누르면 할 일(문장은 마침표로 끊는다 · ui-copy 규칙).
    const drafts = M.drafts.map((d) => row('draft:' + d.sid, builderRoute('resume', d.sid), 'buildsess', d.title, draftStageShort(d.stage, !!d.appId, d.done, d.fixing),
      d.title + '. ' + draftStageText(d.stage, !!d.appId, d.done, d.fixing) + '. 누르면 이어서 만들어요.'));
    //  앱 줄의 그림은 그 앱의 얼굴(#4769 매니페스트 icon 선언 · 없으면 기본 그림) — 앱 찾기 · 독 · 가운데 카드와 같은 그림.
    const face = (a: { id: string; hasUi: boolean; icon: Parameters<typeof installedAppFace>[0]['icon'] }): string => installedAppFace({ id: a.id, hasUi: a.hasUi, icon: a.icon });
    const mine = M.mine.map((a) => row('app:' + a.id, builderRoute('list', a.id), face(a), a.title, appRight(a), a.title + '. 누르면 배포 설정이 열려요.'));
    const team = M.team.map((a) => row('app:' + a.id, builderRoute('list', a.id), face(a), a.title, appRight(a),
      a.title + '.' + (a.madeBy ? ' 만든 사람: ' + memberName(a.madeBy) + '.' : '') + ' 누르면 배포 설정이 열려요.'));
    listEl.append(
      card('draft', '만들던 앱', 'buildsess', drafts, '만들던 앱이 없어요.'),
      card('mine', '내가 만든 앱', 'apps', mine, '아직 만든 앱이 없어요.'),
      ...(team.length ? [card('team', '팀원이 만든 앱', 'person', team, '')] : []));
  }
  host.replaceChildren(
    ...topBits(navEl, navHost),
    el('section', { class: 'v2-app-space', 'aria-label': '앱빌더' },
      secHead('앱빌더', null),
      el('nav', { class: 'v2-kviews', 'aria-label': '앱빌더 화면' },
        fix(builderRoute('new'), 'plus', '새 앱 만들기', null, 'new', '새 앱을 처음부터 만들어요', ' v2-bld-new'),
        fix(builderRoute('list'), 'grid', '모든 앱', M ? allAppCount(M) : null, 'all', '만들던 앱과 내가 만든 앱, 팀원이 만든 앱을 한눈에 봐요')),
      listEl),
    //  레일을 숨겼으면 레일 발치의 [앱] · [나] 가 내려온다(appFoot → footRow) — 그 [앱] 이 같은 앱 찾기라 「앱 찾기」 줄은 그때 두지 않는다.
    appFoot(railIsHidden() ? null : el('button', { class: 'v2-nav v2-foot-link', type: 'button', title: '다 만든 앱은 앱 찾기에서 열어요', onclick: () => openLaunchpad() },
      icon('apps', 'v2-nav-ic'), el('span', { class: 'n', text: '앱 찾기' }))));
  listAfter(keep);
  bindSideKeys();
}

// ══ [세션 이력] 앱 사이드바 (#4553 안 A, 원준 2026-10-05 «A안으로 고고») ══════════════════════════════════════════
//  「세션 목록」 사이드바(위 renderSessions)와 **한 틀**이다 — 머리의 묶기 고르개 · 고정 줄 「전체」 · 이름표 · 묶음마다 카드(줄 = 프로젝트) ·
//  「N개 더」. 부품도 줄 나누기(fitSessCards)도 그대로 쓴다. 다른 것은 재료와 규칙뿐이다:
//   · 줄은 액자 안 앱이 보낸다(hist-side.ts) — 그 앱의 「세션 목록」 탭이 보이는 줄이라 사이드바의 수와 본문의 수가 같다.
//   · 묶는 기준은 시간별 · 남긴 것별 · 상태별 · 묶지 않음, 시간별은 이번 주 다음을 달마다, 카드 안 줄은 많은 순(lib/hist-scope.ts 머리말).
//   · 고른 것을 다시 누르면 풀린다(전체로). 고른 범위는 본문의 세 탭에 함께 걸리고 본문 머리의 빵부스러기가 말한다.
//  발치의 「세션 목록」은 세션 목록 발치의 「세션 이력」과 짝이다 — 두 화면을 오가는 문.
const histMore = new Set<string>();
/** 접힌 카드를 펼친 기준 — 페이지 수명. */
const histCardsOpen = new Set<string>();
function renderHistorySection(): void {
  if (!last) return;
  const { host } = last;
  const navEl = navRow();
  const navHost = hooks.navHost?.() || null;
  if (navHost) { navHost.querySelector('.v2-side-nav')?.remove(); navHost.prepend(navEl); }
  bindSessResize();
  bindHistSide(() => { if (last && last.activeKey() === 'app:sessions') redraw(); });

  const now = Date.now();
  const got = histSideRows();
  const ready = got !== null;   // 액자가 줄을 보내기 전엔 «전체 0» 이라 말하지 않는다
  const items = got || [];
  const total = items.length;
  let sc = histSideScope();
  //  «남긴 것별» 인데 일지가 아직 안 왔다 — 카드를 세지 않는다(전부 «확인 중» 한 장으로 세우면 틀린 말이다). 고른 것도 그동안은 건드리지 않는다.
  const waitKinds = sc.by === 'kind' && !histSideKinds();
  const cards = waitKinds ? [] : histCards(items, sc.by, now);
  const lines = histLines(items);
  //  한 축만 받은 판(도는 세션을 못 받아 전부 «기록만» 으로 선 판 등)에서는 고른 것을 풀지 않는다 — 수가 덜 찬 것이지 그 묶음이 사라진 것이 아니다.
  if (ready && !waitKinds && !histSidePartial()) {
    const settled = settleHistScope(sc, cards, lines);
    if (settled !== sc) { setHistSideScope(settled); sc = settled; }
  }
  const pick = (next: HistScope, keepDrawer = false): void => { setHistSideScope(next, true); redraw(); hooks.onHistPick?.({ keepDrawer }); };
  const fmtN = (n: number): string => Number(n).toLocaleString('en-US');
  const byLabel = histByLabel(sc.by);
  const pname = (l: HistLine): string => (l.pid ? l.name || `#${l.pid}` : NO_PROJECT_NAME);

  const byBtn = el('button', { class: 'v2-sgb', type: 'button', 'aria-haspopup': 'menu', 'data-grpby': sc.by, title: '묶는 기준을 고릅니다',
    onclick: (ev: MouseEvent) => {
      const r = (ev.currentTarget as HTMLElement).getBoundingClientRect();
      const row = (b: (typeof HIST_GROUP_BYS)[number]): CtxRow => ({ label: b.label, checked: b.key === sc.by,
        hint: b.key === 'none' || (b.key === 'kind' && !histSideKinds()) ? '' : `${histCards(items, b.key, now).length}묶음`,
        run: () => pick(withHistGroupBy(histSideScope(), b.key), true) });
      ctxMenu(r.left, r.bottom + 4, [
        ...HIST_GROUP_BYS.filter((b) => b.key !== 'none').map(row),
        { label: '', sep: true },
        ...HIST_GROUP_BYS.filter((b) => b.key === 'none').map(row),
      ], { title: '묶기', sub: '묶음 안은 기록 많은 순' });
    } },
    el('span', { class: 'n', text: byLabel }),
    sv('svg', { viewBox: '0 0 24 24', class: 'v2-sgb-car', 'aria-hidden': 'true' }, sv('path', { d: 'M6 9l6 6 6-6' })));
  //  찾기 단추 — 자료 사이드바의 그 단추. 여기서는 칸을 펴지 않고 본문 「대화 찾기」 탭의 찾기 칸으로 보낸다(찾기는 그 탭의 일이다).
  const findBtnEl = el('span', { class: 'v2-findbtn-wrap' },
    el('button', { class: 'v2-findbtn', type: 'button', 'aria-label': '대화에서 찾기', title: '대화에서 찾기 — 「대화 찾기」 탭의 찾기 칸으로',
      onclick: () => { askHistFind(); hooks.onHistPick?.({}); } },
      sv('svg', { viewBox: '0 0 24 24', class: 'v2-findbtn-ic', 'aria-hidden': 'true' },
        sv('circle', { cx: '11', cy: '11', r: '6.5' }), sv('path', { d: 'M16 16l4.5 4.5' }))));

  //  고정 줄 「전체」 — 고른 것을 푼다(기준은 그대로).
  const allOn = sc.group === null && sc.proj === null;
  const allRow = el('button', { class: 'v2-wcat v2-ptl v2-kview v2-sproj' + (allOn ? ' on' : ''), type: 'button', 'aria-pressed': String(allOn),
    title: '모든 기록 — 본문의 범위를 풉니다', onclick: () => pick({ by: sc.by, group: null, proj: null }) },
    icon('sess', 'v2-ptl-ic'), el('span', { class: 'n', text: '전체' }), ready ? el('span', { class: 'v2-cnt', text: fmtN(total) }) : null);

  //  카드 안 줄 — 프로젝트. 누르면 그 묶음 × 그 프로젝트(묶지 않음이면 그 프로젝트), 고른 줄을 다시 누르면 풀린다.
  const lineRow = (group: string | null, l: HistLine): HTMLElement => {
    const on = sc.group === group && sc.proj === l.pid;
    return el('button', { class: 'v2-wcat v2-ptl v2-kcat v2-sproj' + (l.pid ? '' : ' v2-ptl--none') + (on ? ' on' : ''), type: 'button', 'aria-pressed': String(on),
      title: `${pname(l)} — 이 ${group === null ? '' : '묶음의 '}프로젝트 기록만 본문에 보여요`,
      onclick: () => pick(pickHistScope(histSideScope(), group, l.pid)) },
      l.pid ? glyph(projGlyph(16), 'v2-ptl-ic') : glyph('projNone', 'v2-ptl-ic'),
      el('span', { class: 'n', text: pname(l) }),
      el('span', { class: 'v2-cnt', text: fmtN(l.n) }));
  };
  const moreRow = (key: string, hidden: number, full: boolean): HTMLElement | null => {
    if (!full && hidden <= 0) return null;
    return el('button', { class: 'v2-pg-past' + (full ? ' open' : ''), type: 'button', 'aria-expanded': String(full),
      title: full ? '이 묶음 접기 — 처음 화면으로' : '이 묶음의 프로젝트 전부 보기',
      onclick: (ev: Event) => { ev.preventDefault(); if (histMore.has(key)) histMore.delete(key); else histMore.add(key); redraw(); } },
      el('span', { class: 'v2-car', 'aria-hidden': 'true', text: '›' }),
      el('span', { class: 'n', text: full ? '접기' : `${hidden}개 더` })) as HTMLElement;
  };
  //  카드 계획 — 묶지 않음이면 머리 없는 카드 하나(프로젝트 줄), 그 밖엔 묶음마다 한 장.
  const plans = sc.by === 'none'
    ? [{ key: '', group: null as string | null, name: '', n: total, lines }]
    : cards.map((c) => ({ key: c.key, group: c.key as string | null, name: histGroupLabel(sc.by, c.key, now), n: c.n, lines: c.lines }));
  const full = (k: string): boolean => histMore.has(`${sc.by}:${k}`);
  const sizes = Object.fromEntries(plans.map((x) => [x.key, x.lines.length]));
  //  고른 줄은 늘 보인다(가려진 채로 «지금 여기» 가 안 보이면 안 된다).
  const forced: Record<string, number> = {};
  for (const x of plans) if (sc.proj !== null && x.group === sc.group) { const at = x.lines.findIndex((l) => l.pid === sc.proj); if (at >= 0) forced[x.key] = at + 1; }
  const card = (x: (typeof plans)[number], n: number): HTMLElement => {
    const isFull = full(x.key);
    const shown = isFull ? x.lines : x.lines.slice(0, n);
    const kids: HTMLElement[] = shown.map((l) => lineRow(x.group, l));
    const more = moreRow(`${sc.by}:${x.key}`, x.lines.length - shown.length, isFull);
    if (more) kids.push(more);
    if (sc.by === 'none') return el('section', { class: 'v2-ksp open', 'aria-label': '프로젝트', 'data-grp': 'none' }, el('div', { class: 'v2-ksp-b' }, ...kids));
    const headOn = sc.group === x.key && sc.proj === null;
    return el('section', { class: 'v2-ksp v2-pcard v2-scard open', 'aria-label': x.name, 'data-grp': x.key },
      el('div', { class: 'v2-ksp-h' + (headOn ? ' on' : '') },
        el('button', { class: 'v2-ksp-t', type: 'button', 'aria-pressed': String(headOn), title: `${x.name} — 이 묶음의 기록만 본문에 보여요`,
          onclick: () => pick(pickHistScope(histSideScope(), x.key, null)) },
          el('span', { class: 'v2-car', 'aria-hidden': 'true', text: '›' }),
          icon(sc.by === 'day' ? 'clock' : 'layers', 'v2-ksp-ic'),
          el('span', { class: 'n', text: x.name })),
        el('span', { class: 'v2-cnt', text: fmtN(x.n) })),
      el('div', { class: 'v2-ksp-b' }, ...kids));
  };
  //  카드가 많으면(달이 쌓인다) 들어가는 만큼만 세우고 나머지는 «기간 N개 더» 한 줄로 접는다 — 첫 화면은 스크롤 없이(세션 목록과 같은 규칙).
  const cardsOpen = histCardsOpen.has(sc.by);
  const foldRow = (hidden: number): HTMLElement | null => {
    if (sc.by === 'none' || (!cardsOpen && hidden <= 0)) return null;
    return el('button', { class: 'v2-pg-past v2-scards-more' + (cardsOpen ? ' open' : ''), type: 'button', 'aria-expanded': String(cardsOpen),
      title: cardsOpen ? '처음 화면으로 접습니다' : '접힌 카드를 모두 펼칩니다',
      onclick: (ev: Event) => { ev.preventDefault(); if (histCardsOpen.has(sc.by)) histCardsOpen.delete(sc.by); else histCardsOpen.add(sc.by); redraw(); } },
      el('span', { class: 'v2-car', 'aria-hidden': 'true', text: '›' }),
      el('span', { class: 'n', text: cardsOpen ? '접기' : hiddenHistCardsLabel(sc.by, hidden) })) as HTMLElement;
  };
  const planFor = (fit: number) => planSideCards(plans.map((x) => x.key), fit, sc.by === 'none' ? null : sc.group, cardsOpen || sc.by === 'none');
  const label = (): HTMLElement => el('div', { class: 'v2-app-group v2-kgroup', role: 'presentation' }, el('span', { class: 'n', text: sc.by === 'none' ? '프로젝트' : byLabel })) as HTMLElement;
  const build = (shownKeys: string[], hidden: number) => (alloc: Record<string, number>): HTMLElement[] => {
    //  액자가 줄을 못 받았다고 알려 왔고 받아 둔 줄도 없다 — «받는 중» 막대로 영영 서 있지 않는다.
    if (!ready) return histSideFailed() ? [el('p', { class: 'v2-empty', text: '세션 이력을 불러오지 못했어요. 본문의 「세션 목록」 탭에서 새로 고침을 눌러 주세요.' })] : bootKids();
    if (!total) return [el('p', { class: 'v2-empty', text: '아직 기록된 세션이 없어요.' })];
    if (waitKinds) return [label(), el('p', { class: 'v2-empty', text: histSideKindsFailed() ? '남긴 것을 불러오지 못했어요. 묶는 기준을 다시 골라 주세요.' : '남긴 것을 세는 중…' })];
    const shownPlans = plans.filter((x) => shownKeys.includes(x.key));
    return [label(), ...shownPlans.map((x) => card(x, alloc[x.key] ?? x.lines.length)), foldRow(hidden)].filter((n): n is HTMLElement => !!n);
  };

  //  발치의 문 — 구역까지 「세션 목록」으로 옮긴다(주소만 옮기면 가운데는 세션 목록인데 사이드바는 떠나기 전 구역의 것이 선다).
  const door = footLink('#/app/terminal', 'chat', '세션 목록');
  door.addEventListener('click', (ev: MouseEvent) => {
    if (ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.button !== 0) return;
    ev.preventDefault();
    setRailSection('sess', { navigate: true });
  });

  const keep = listBefore();
  const listEl = el('div', { class: 'v2-app-list v2-kshelf v2-sshelf', 'aria-label': '세션 이력 ' + byLabel });
  appListEl = listEl;
  host.replaceChildren(
    ...topBits(navEl, navHost),
    el('section', { class: 'v2-app-space', 'aria-label': '세션 이력' },
      secHead('세션 이력', total || null, byBtn, findBtnEl),
      el('nav', { class: 'v2-kviews', 'aria-label': '전체 기록' }, allRow),
      listEl),
    appFoot(door));
  fitSessCards(listEl, plans.length, (fit) => {
    const p = planFor(fit);
    return { order: p.shown.filter((k) => !full(k)), sizes, forced, build: build(p.shown, p.hidden) };
  });
  listAfter(keep);
  bindSideKeys();
}

/** [AI 세션] 사이드바 — 들어가는 카드 장수를 재고(최소 줄 수로 그려 넘치지 않는 가장 큰 장수), 그 장수로 위키와 같은 줄 나누기(fitWikiList)를 한다.
 *  칸 높이를 모르면(숨은 사이드바 · 폰 서랍이 닫힘) 전부 세운다 — 다음 그리기(창 크기 · 서랍 열기)가 다시 잰다. */
function fitSessCards(listEl: HTMLElement, n: number, planAt: (fit: number) => { order: string[]; sizes: Record<string, number>; forced: Record<string, number>; build: (alloc: Record<string, number>) => HTMLElement[] }): void {
  const H = listEl.clientHeight;
  let fit = n;
  if (H > 0 && n > 1) {
    for (fit = n; fit > 1; fit--) {
      const p = planAt(fit);
      listEl.replaceChildren(...p.build(allocWikiRows({ sizes: p.sizes, order: p.order, budget: 0, forced: p.forced })));
      if (listNaturalHeight(listEl) <= H) break;
    }
  }
  const p = planAt(fit);
  fitWikiList(listEl, p.order, p.sizes, p.forced, p.build);
}

/** 목록 칸 내용 자체의 높이 — scrollHeight 는 내용이 짧아도 칸 높이 밑으로 안 내려가서, 칸을 0 으로 눌러 잰다(fitWikiList 와 같은 방법). */
function listNaturalHeight(listEl: HTMLElement): number {
  const st = listEl.style; const f = st.flex; const h = st.height;
  st.flex = 'none'; st.height = '0px';
  const v = listEl.scrollHeight;
  st.flex = f; st.height = h;
  return v;
}

// ══ [확인할 것] 구역은 #4180 에서 걷었다 (회의 2026-09-21) ══════════════════════════════════════
//  «사이드바 아래에 있으면 안 되고, 사이드바와 겹친다. 홈으로 옮기고, 종 아이콘+숫자만 보이다가 누르면 목록이 뜬다.»
//  여기 있던 «답을 기다리는 세션 · 끝났는데 안 본 세션» 목록은 세션 알림을 「확인할 것」에서 빼기로 하면서 자리를 잃었다 —
//  그 상태는 홈·[AI 세션] 목록의 상태점이 이미 말한다. 알림 이력은 홈 머리줄의 종(notify-bell.ts)과 #/inbox 가 든다.

// ══ [프로젝트] 구역 (#2016) · 폴더 · 리스트 하나로 고정 (#2043, 위 FOLD_CLOSED_STORE 머리말) ══════════
//  프로젝트 › 세션 트리 기계(renderTree·projRow·sessRow·binRows)는 renderLegacy 가 아직 쓴다 — 이 구역만 안 부른다.
//  클래식 프로젝트 앱의 「폴더 · 리스트」 패널(projects/board.ts renderArea)을 새 셸 문법으로 다시 그린 것 — 리스트까지만.
//  재료는 이미 V2Data 에 있다(main.ts loadData 가 lists · folders 를 프로젝트와 함께 당긴다, #1883). 즐겨찾기만 한 번 더 당긴다.
interface TreeList { id: number; name: string; folder_id?: number | null; visibility?: string | null; settings?: { icon?: string | null } | null }
interface TreeFolder { id: number; name: string; parent_id?: number | null; settings?: { kind?: string | null } | null }

export function loadFavLists(): void {
  if (favLists || favLoading) return;
  favLoading = true;
  void api('/api/ui/v6/favorites').then((d: any) => {
    favLists = new Set<number>(((d && d.project_lists) || []).map((x: unknown) => Number(x)).filter((n: number) => Number.isFinite(n)));
    for (const id of favLists) favSaver.know(id, true);
    favLoading = false;
    saveFavTop();
    if (last && (hooks.section?.() || 'home') === 'proj') redraw();
  }).catch(() => { favLoading = false; });   // #3870 — 못 받았으면 «모른다» 로 둔다(빈 집합 = «즐겨찾기 없음» 이 아니다). 다음에 그릴 때 다시 받는다
}

// ── 리스트 즐겨찾기 넣고 빼기 (#3870, lib/list-fav 머리말) ───────────────────────────
//  종전엔 이 사이드바에 넣는 길이 없었다 — 리스트를 연 뒤 본문(액자) 브레드크럼 옆 ☆ 를 눌러야 했고, 눌러도 여기 즐겨찾기 줄은
//  새로고침 전까지 그대로였다(매니지드 실측). 이제 그 줄에서 바로 바꾸고, 어느 쪽에서 바꾸든 양쪽이 곧바로 맞는다.
//   · 누르면 화면부터 바꾸고(낙관) 저장은 리스트마다 한 줄로 세운다. 실패하면 서버가 아는 값으로 되돌리고 알린다.
//   · 저장이 되면 열려 있는 액자들에 알린다(보드의 ☆ 가 맞춰진다). 액자가 바꾼 것은 applyFavList 로 받는다 — 되알리지 않는다.
function paintFav(id: number, on: boolean): void {
  if (!favLists) return;
  if (on) favLists.add(id); else favLists.delete(id);
  saveFavTop();
  if (last && (hooks.section?.() || 'home') === 'proj') redraw();
}
/** 같은 오리진의 액자들에 «이 리스트의 즐겨찾기가 바뀌었다» 를 알린다. skip = 그 소식을 보낸 창(되돌려 보내지 않는다). */
function tellFavFrames(id: number, on: boolean, skip?: unknown): void {
  for (const f of Array.from(document.querySelectorAll('iframe'))) {
    const w = f.contentWindow;
    if (!w || w === skip) continue;
    try { w.postMessage(listFavMsg(id, on), location.origin); } catch (_) { /* 다른 오리진 · 닫힌 액자 */ }
  }
}
const favSaver = createFavSaver({
  save: (id, on) => api('/api/ui/v6/favorites', { method: 'POST', body: JSON.stringify({ kind: 'project_list', id, on }) }),
  saved: (id, on) => tellFavFrames(id, on),
  failed: (id, back, err: any) => { paintFav(id, back); toast('즐겨찾기 저장 실패 — ' + ((err && err.message) || err), true); },
});
/** 이 리스트가 즐겨찾기인가. 즐겨찾기를 아직 못 받았으면 null(모른다 — «추가» 라고 말하지 않는다). */
export function isFavList(id: number): boolean | null { return favLists ? favLists.has(id) : null; }
/** 사람이 눌렀다 — 넣거나 뺀다. 모를 때는 아무것도 하지 않는다. */
export function toggleFavList(id: number): void {
  if (!favLists || !(id > 0)) return;
  const on = !favLists.has(id);
  paintFav(id, on);
  favSaver.want(id, on);
}
/** 액자(보드의 ☆ · ⌄ 메뉴)가 이미 저장하고 알려 왔다 — 화면만 맞추고, 다른 액자에 전한다. */
export function applyFavList(id: number, on: boolean, from?: unknown): void {
  favSaver.know(id, on);
  if (!favSaver.busy(id)) paintFav(id, on);   // 여기서 누른 것이 저장 중이면 그 결과가 정한다
  tellFavFrames(id, on, from);
}
/** 우클릭 메뉴의 한 줄(ctx-shell 'plist'). 모르면 없다. */
export function listFavCtxRow(id: number): CtxRow | null {
  const on = isFavList(id);
  if (on == null || !(id > 0)) return null;
  return { label: on ? '즐겨찾기에서 빼기' : '즐겨찾기에 추가', icon: 'star', run: () => toggleFavList(id) };
}

// ── [프로젝트] 구역의 기본 착지 = 즐겨찾기 맨 위 리스트 (#2061) ───────────────────────
//  구역에 들어갔을 때 나오던 것은 **전체 프로젝트 보드**였다. 액자 안 클래식 보드에도 같은 규칙(#1114)이 있지만
//  그건 클래식 패널(renderArea)이 설 때만 도는데, 새 셸에서는 그 패널을 접으므로(#2043) 영영 안 돌았다.
//  그래서 규칙을 **셸의 착지 주소**로 올린다 — 주소가 리스트를 가리켜야 이 사이드바의 그 줄도 눌린 것으로 선다(projScopeKey).
const FAV_TOP_STORE = deviceStore('lively_v2_proj_fav_top');

/** 즐겨찾기 맨 위 리스트 id — 사이드바 즐겨찾기 구역과 **같은 식**(같은 순서)을 쓴다. 모르면 0. */
function favTopListId(): number {
  if (!favLists || !last) return 0;
  const lists = (last.data.lists || []) as unknown as TreeList[];
  const top = lists.find((l) => favLists!.has(l.id));
  return top ? top.id : 0;
}

//  다음 진입이 즐겨찾기 응답을 기다리지 않게 남긴다 — 착지는 화면이 서기 전에 정해져야 해서, 늦게 온 답으로
//  주소를 바꾸면 사용자가 보던 화면이 저절로 갈아엎힌다. 없으면 종전대로 전체 보드로 간다(무해한 폴백).
//  ⚠ **모를 때는 지우지 않는다** — 즐겨찾기와 리스트는 따로 도착하므로, 한쪽만 온 순간의 '0' 은 '없다'가 아니라
//   '아직 모른다'다. 그걸로 지우면 멀쩡한 캐시가 날아가 다음 진입이 또 전체 보드로 간다.
let favTopSaved = -1;
function saveFavTop(): void {
  if (!favLists || !last || !(last.data.lists || []).length) return;
  const id = favTopListId();
  if (id === favTopSaved) return;   // 값이 그대로면 매 렌더마다 쓰지 않는다
  favTopSaved = id;
  try { if (id) localStorage.setItem(FAV_TOP_STORE, String(id)); else localStorage.removeItem(FAV_TOP_STORE); } catch (_) { /* 이번 화면은 된다 */ }
}

/** [프로젝트] 구역에 들어갈 때의 주소. 즐겨찾기 맨 위 리스트가 있으면 그 보드로, 없다고 알면 「전체」(#/projects2/all), 아직 모르면 종전 주소. */
export function projLandingRoute(): string {
  loadFavLists();   // 아직 모르면 지금 당겨 둔다 — 이번엔 못 써도 다음 진입은 안다
  let id = favTopListId();
  if (!id) { try { id = Number(localStorage.getItem(FAV_TOP_STORE)) || 0; } catch (_) { id = 0; } }
  if (id) return '#/projects2/l/' + id;
  //  #3870 — 종전엔 없을 때도 #/app/projects2 였다. 액자는 전체 보드를 그리는데 사이드바는 아무 줄도 안 켜졌다(격리 리뷰 지적).
  //   «없다» 는 즐겨찾기가 비었거나, 리스트까지 왔는데 즐겨찾기한 리스트가 그 안에 없을 때만이다 — 한쪽만 온 순간은 «모른다».
  const noFav = !!favLists && (favLists.size === 0 || !!(last && (last.data.lists || []).length));
  return noFav ? '#/projects2/all' : '#/app/projects2';
}

/** 지금 보드가 선 스코프 — 주소에서 읽는다(#/projects2/l/<id> · /f/<id> · /none · /drafts · /all). 액자 안에서 일어난 이동은 여기 안 비친다(그건 그 화면의 일). */
function projScopeKey(): string {
  const m = /^#\/projects2\/(l|f)\/(\d+)/.exec(location.hash);
  if (m) return (m[1] === 'l' ? 'L' : 'F') + m[2];
  if (/^#\/projects2\/none/.test(location.hash)) return 'none';
  if (/^#\/projects2\/drafts(?:[/?]|$)/.test(location.hash)) return 'drafts';
  if (/^#\/projects2\/invited(?:[/?]|$)/.test(location.hash)) return 'invited';   // #5630
  if (/^#\/projects2\/mine(?:[/?]|$)/.test(location.hash)) return 'mine';         // #5630
  return /^#\/projects2\/all(?:[/?]|$)/.test(location.hash) ? 'all' : '';
}

/** 폴더 · 리스트의 ＋ — 무엇을 만들지 셋 중 고른다(프로젝트 · 리스트 · 폴더). 옛 패널의 「＋ 새로 만들기 ▾」(#1067) 자리. */
function newMenuBtn(): HTMLElement {
  return el('button', {
    class: 'v2-add' + (newOpen ? ' on' : ''), type: 'button', 'aria-label': '새로 만들기', 'aria-haspopup': 'menu', 'aria-expanded': String(newOpen),
    title: newOpen ? '만들기 줄 접기' : '새로 만들기 — 프로젝트 · 리스트 · 폴더',
    onclick: (e: MouseEvent) => {
      e.preventDefault();
      if (newOpen) { closeNew(); return; }
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      ctxMenu(r.left, r.bottom + 4, [
        { label: '새 프로젝트', run: () => openNew('proj') },
        { label: '새 리스트', run: () => openNew('list') },
        { label: '새 폴더', run: () => openNew('folder') },
      ]);
    },
  }, sv('svg', { viewBox: '0 0 24 24', class: 'v2-add-ic', 'aria-hidden': 'true' }, sv('path', { d: 'M12 5v14M5 12h14' })));
}

//  #4233 안 1(원준 2026-09-25 «4. 안 1. 좋아.», 검토판 project/4233/projects-sidebar-review.html) — 구조(즐겨찾기 · 폴더 › 하위 폴더
//   › 리스트)는 그대로 두고, 묶음을 보여 주는 방식만 위키 사이드바 배포본과 같게 했다:
//   · 고정 줄(흰 바탕) = 즐겨찾기 리스트 + 「기타 (미분류)」. 종전엔 즐겨찾기가 트리 위 소제목 구역이라, 고른 리스트가 즐겨찾기 줄과
//     트리 줄 **두 곳에서 함께 켜졌고**, 프로젝트 43% 가 든 「기타」는 트리 맨 끝이라 스크롤해야 보였다(검토판 진단).
//   · 최상위 폴더 = 이름표 한 줄(+ [정리]), 하위 폴더 = 카드 한 장(.v2-ksp), 리스트 = 카드 안 줄(.v2-wcat.v2-ptl) — 들여쓰기 트리를 걷었다.
//   · 열린 프로젝트가 0 인 리스트는 카드 끝 줄 «N개 더 · 빈 리스트 M» 으로 접고, 카드마다 보일 줄 수는 위키와 같은 줄 나누기(fitWikiList
//     → wiki-cards.allocWikiRows)로 정한다 — 처음 들어오면 폴더 전부가 스크롤 없이 한 화면.
//   · 카드 접힘은 종전 폴더 접힘과 같은 곳(FOLD_CLOSED_STORE — 계정에 저장, #1227)에 폴더 id 로 남는다.
//  판정은 web/v2/proj-cards.ts 한 벌(시험: src/v6/projects-sidebar-cards.test.ts). 여기는 그리기만 한다.
const projMore = new Set<string>();   // 「N개 더」로 끝까지 편 카드 — 페이지 수명(위키 wikiMore 와 같은 규칙)
let projResizeBound = false;
function bindProjResize(): void {
  if (projResizeBound) return;
  projResizeBound = true;
  let t = 0;
  window.addEventListener('resize', () => {
    window.clearTimeout(t);
    t = window.setTimeout(() => { if (last && (hooks.section?.() || 'home') === 'proj') redraw(); }, 150);
  });
}

//  #5522 「초안 보기」 토글은 보드 액자 안에서 바뀐다 — 같은 출처라 storage 이벤트로 알고 수를 다시 센다.
let draftToggleBound = false;
function bindDraftToggle(): void {
  if (draftToggleBound) return;
  draftToggleBound = true;
  window.addEventListener('storage', (e: StorageEvent) => {
    if (e.key === DRAFTS_SHOWN_KEY && last && (hooks.section?.() || 'home') === 'proj') redraw();
  });
}

function renderProjects(): void {
  if (!last) return;
  const { host, data } = last;
  const navEl = navRow();
  const navHost = hooks.navHost?.() || null;
  if (navHost) { navHost.querySelector('.v2-side-nav')?.remove(); navHost.prepend(navEl); }
  loadFavLists();
  bindProjResize();
  bindDraftToggle();

  const lists = (data.lists || []) as unknown as TreeList[];
  const folders = (data.folders || []) as unknown as TreeFolder[];
  const ready = sideTruthReady(data);   // #3870 — 받기 전엔 «전체 0 · 아직 리스트가 없어요» 라고 말하지 않는다
  // 열린 프로젝트 수 — 보관·버림·완료는 빼고 센다. 매일 보는 숫자는 '남은 일'이다(완료까지 센 숫자는 보드의 Closed 토글이 말한다).
  const openByList = new Map<number, number>();
  let noneN = 0;
  let draftN = 0;
  //  #5630 나와의 관계 — 초대받은(팀원이지만 만든 사람은 아님) · 내가 만든. 「전체」 와 같은 자(열린 것 · 초안 토글)로 센다.
  const me = meId();
  let invitedN = 0;
  let mineN = 0;
  //  #5522 — 「전체」 · 「기타」 · 리스트 수는 보드의 「초안 보기」 토글을 따른다(켜짐 = 초안도 센다 · 기본은 꺼짐 #5794). 「초안」 줄은 늘 초안 전부를 센다.
  const showDrafts = draftsShown();
  for (const p of data.projects) {
    if (isArchivedProj(p) || isTrashedProj(p) || p.status_category === 'done') continue;
    if (isDraftProj(p)) { draftN++; if (!showDrafts) continue; }
    const rel = projRelation({ created_by: p.created_by, members: p.member_ids }, me);
    if (rel === 'invited') invitedN++; else if (rel === 'mine') mineN++;
    if (p.list_id) openByList.set(p.list_id, (openByList.get(p.list_id) || 0) + 1); else noneN++;
  }
  //  아카이브 폴더(#1067 settings.kind='archive')와 그 아래는 이 사이드바에 없다 — 「지난 세션」 앱(#/archive)의 «보관한 프로젝트» 칩이 그 문이다(proj-cards 가 뺀다).
  const plan = planProjCards({ lists, folders, openByList, noneN, draftN, favIds: favLists, sel: projScopeKey(), closed: foldClosed, more: projMore });
  const lockIc = (): SVGElement => sv('svg', { viewBox: '0 0 24 24', class: 'v2-ptl-lock', 'aria-hidden': 'true' },
    sv('path', { d: 'M7 11V8a5 5 0 0 1 10 0v3' }), sv('rect', { x: '5', y: '11', width: '14', height: '10', rx: '2' }));
  const tip = (l: TreeList): string => l.name + (l.visibility === 'members' ? ' — 멤버만 보는 리스트' : '');
  const cnt = (n: number): HTMLElement => el('span', { class: 'v2-cnt', text: String(n) });

  // ── 고정 줄 — 전체 · 즐겨찾기(★) · 기타 (미분류). 한 리스트는 한 줄에서만 켜진다(plan.onKey).
  //  「전체」는 위키의 「전체 문서」 자리(#3870) — 보드의 전체 보기(#/projects2/all)를 연다. 스코프 없는 #/app/projects2 는
  //   즐겨찾기 맨 위 리스트로 착지하므로(#2061) 전체를 여는 주소가 따로 있어야 한다.
  const allOn = plan.onKey === 'all';
  const allRow = el('a', { class: 'v2-wcat v2-ptl v2-kview' + (allOn ? ' on' : ''), href: '#/projects2/all',
    title: '모든 프로젝트 — 폴더 · 리스트와 상관없이 한 화면에서 봅니다', ...(allOn ? { 'aria-current': 'true' } : {}) },
    icon('proj', 'v2-ptl-ic'), el('span', { class: 'n', text: '전체' }), ready ? cnt(plan.allN) : null);
  //  #3870 — 리스트 줄의 ★. 올리면 수 자리에 서고(위키 분류 줄의 ✎ 와 같은 문법), 누르면 그 자리에서 즐겨찾기에 넣고 뺀다.
  //   줄 자체가 링크라 안에 단추를 또 두지 않고 누름만 받는다. 즐겨찾기를 아직 못 받았으면 없다(모르는 것을 «추가» 라고 하지 않는다).
  const favBtn = (l: TreeList, row: 'fav' | 'card'): HTMLElement | null => {
    const fav = isFavList(l.id);
    if (fav == null) return null;
    const press = (ev: Event): void => {
      ev.preventDefault(); ev.stopPropagation();
      const byKey = ev.type === 'keydown';
      toggleFavList(l.id);
      //  다시 그려져 누른 단추가 사라졌다 — 키보드로 눌렀으면 같은 리스트의 ★ 로 초점을 돌려 준다(같은 줄 먼저).
      //   ★ 는 줄에 초점이 있을 때만 서므로(CSS) 줄부터 잡고 ★ 로 옮긴다 — 숨은 것에는 초점이 안 간다.
      if (!byKey) return;
      const again = host.querySelector<HTMLElement>('.v2-p' + (row === 'fav' ? 'fav' : 'tl.v2-kcat') + '[data-lid="' + l.id + '"]')
        || host.querySelector<HTMLElement>('.v2-ptl[data-lid="' + l.id + '"]');
      again?.focus();
      again?.querySelector<HTMLElement>('.v2-pstar')?.focus();
    };
    return el('span', { class: 'v2-pstar' + (fav ? ' on' : ''), role: 'button', tabindex: '0', 'aria-pressed': String(fav),
      'aria-label': l.name + (fav ? ' — 즐겨찾기에서 빼기' : ' — 즐겨찾기에 추가'), title: fav ? '즐겨찾기에서 빼기' : '즐겨찾기에 추가',
      onclick: press, onkeydown: (ev: KeyboardEvent) => { if (ev.key === 'Enter' || ev.key === ' ') press(ev); } },
      icon('star', 'v2-pstar-ic'));
  };
  const favRow = (l: TreeList): HTMLElement => {
    const on = plan.onKey === 'fav:' + l.id;
    return el('a', { class: 'v2-wcat v2-ptl v2-kview v2-pfav' + (on ? ' on' : ''), href: '#/projects2/l/' + l.id, 'data-ctx': 'plist', 'data-lid': String(l.id), 'data-name': l.name,
      title: tip(l) + ' — 즐겨찾기', ...(on ? { 'aria-current': 'true' } : {}) },
      icon('star', 'v2-ptl-ic'), el('span', { class: 'n', text: l.name }), l.visibility === 'members' ? lockIc() : null, cnt(openByList.get(l.id) || 0), favBtn(l, 'fav'));
  };
  //  #5630(원준 2026-11-22) — 프로젝트가 기본 초대제(#5598)라 «나와의 관계» 가 첫 갈래다. 「전체」 바로 밑 두 줄:
  //   「초대받은」 = 남이 나를 함께하는 사람으로 넣은 것 · 「내가 만든」 = 내가 리드인 것. 누르면 보드의 모든 뷰가 그 범위로 좁혀진다.
  //   초대받은 것이 0 이어도 선다 — «초대받으면 여기 온다» 를 알려 주는 자리다(받기 전엔 안 세운다).
  const relRow = (key: 'invited' | 'mine', label: string, ic: string, n: number, tip: string): HTMLElement => {
    const on = projScopeKey() === key;
    return el('a', { class: 'v2-wcat v2-ptl v2-kview v2-ptl--rel v2-ptl--' + key + (on ? ' on' : '') + (n ? '' : ' zero'), href: '#/projects2/' + key,
      title: tip, ...(on ? { 'aria-current': 'true' } : {}) },
      icon(ic, 'v2-ptl-ic'), el('span', { class: 'n', text: label }), cnt(n));
  };
  const relRows = ready && me ? [
    relRow('invited', '초대받은', 'people', invitedN, '초대받은 프로젝트 — 다른 사람이 나를 함께하는 사람으로 넣은 것'),
    relRow('mine', '내가 만든', 'person', mineN, '내가 만든 프로젝트 — 내가 리드인 것'),
  ] : [];
  //  #3870 — 즐겨찾기 · 기타 줄도 받은 뒤에만. 프로젝트만 오고 리스트가 아직이면 전부 «기타 (미분류) 311» 로 세어진다.
  const fixed: HTMLElement[] = [allRow, ...relRows, ...(ready ? plan.favs.map(favRow) : [])];
  if (ready && plan.noneN) {
    const on = plan.onKey === 'none';
    fixed.push(el('a', { class: 'v2-wcat v2-ptl v2-kview v2-ptl--none' + (on ? ' on' : ''), href: '#/projects2/none',
      title: '기타 — 아직 리스트에 넣지 않은 프로젝트', ...(on ? { 'aria-current': 'true' } : {}) },
      glyph('projNone', 'v2-ptl-ic'), el('span', { class: 'n', text: NO_PROJECT_NAME }), cnt(plan.noneN)));   // #4233 — 「프로젝트 없음」과 같은 점선 원
  }
  //  #5522 「초안」 — 세션 첫 지시로 생겨 아직 아무것도 남기지 않은 프로젝트. 나와 초대한 사람만 보므로 사람마다 수가 다르다.
  //   초안이 있을 때만 선다(보고 있는 동안은 0 이어도 — 켜진 줄이 사라지면 지금 어디인지 잃는다).
  if (ready && (plan.draftN || plan.onKey === 'drafts')) {
    const on = plan.onKey === 'drafts';
    fixed.push(el('a', { class: 'v2-wcat v2-ptl v2-kview v2-ptl--draft' + (on ? ' on' : ''), href: '#/projects2/drafts',
      title: DRAFT_LABEL + ' — ' + DRAFT_HINT, ...(on ? { 'aria-current': 'true' } : {}) },
      icon('pencil', 'v2-ptl-ic'), el('span', { class: 'n', text: DRAFT_LABEL }), cnt(plan.draftN)));
  }

  // ── 카드 — 하위 폴더 · 리스트 모음. 줄 나누기는 위키와 같은 fitWikiList.
  const listRow = (l: TreeList): HTMLElement => {
    const on = plan.onKey === 'card:' + l.id;
    const emoji = l.settings && l.settings.icon ? String(l.settings.icon) : '';
    const n = openByList.get(l.id) || 0;
    return el('a', { class: 'v2-wcat v2-ptl v2-kcat' + (on ? ' on' : '') + (n ? '' : ' zero'), href: '#/projects2/l/' + l.id, 'data-ctx': 'plist', 'data-lid': String(l.id), 'data-name': l.name,
      title: tip(l), ...(on ? { 'aria-current': 'true' } : {}) },
      emoji ? el('span', { class: 'v2-ptl-emoji', 'aria-hidden': 'true', text: emoji }) : icon('list', 'v2-ptl-ic'),
      el('span', { class: 'n', text: l.name }),
      l.visibility === 'members' ? lockIc() : null,
      cnt(n), favBtn(l, 'card'));
  };
  const cards = plan.groups.flatMap((g) => g.cards);
  const order = cards.filter((c) => c.open && !c.full).map((c) => c.key);
  const sizes = Object.fromEntries(cards.map((c) => [c.key, c.rows.length]));
  const forced = Object.fromEntries(cards.filter((c) => c.forced).map((c) => [c.key, c.forced]));
  const moreRow = (c: ProjCard<TreeList>, hidden: number): HTMLElement | null => {
    const e = c.empties.length;
    const opened = projMore.has(c.key);
    if (!opened && hidden <= 0 && !e) return null;
    if (c.full && !opened) return null;   // 고른 빈 리스트 때문에 편 카드 — 사람이 편 게 아니라 «접기» 를 두지 않는다
    const label = opened ? '접기' : hidden > 0 ? `${hidden}개 더${e ? ` · 빈 리스트 ${e}` : ''}` : `빈 리스트 ${e}`;
    return el('button', { class: 'v2-pg-past' + (opened ? ' open' : ''), type: 'button', 'aria-expanded': String(opened),
      title: opened ? '이 카드 접기 — 처음 화면으로' : '이 카드의 리스트 전부 보기',
      onclick: (ev: Event) => { ev.preventDefault(); if (projMore.has(c.key)) projMore.delete(c.key); else projMore.add(c.key); redraw(); } },
      el('span', { class: 'v2-car', 'aria-hidden': 'true', text: '\u203a' }),
      el('span', { class: 'n', text: label })) as HTMLElement;
  };
  const card = (c: ProjCard<TreeList>, n: number): HTMLElement => {
    const shown = c.full ? [...c.rows, ...c.empties] : c.rows.slice(0, n);
    const kids: HTMLElement[] = [...(newOpen && slot.at === 'card' && slot.key === c.key ? [newProjRow()] : []), ...shown.map(listRow)];
    const more = moreRow(c, c.full ? 0 : c.rows.length - shown.length);
    if (more) kids.push(more);
    if (!c.rows.length && !c.empties.length) kids.push(el('p', { class: 'v2-ksp-empty', text: '아직 이 폴더에 리스트가 없어요.' }));
    const headOn = c.folderId != null && plan.onKey === 'folder:' + c.folderId;
    return el('section', { class: 'v2-ksp v2-pcard' + (c.open ? ' open' : ''), 'aria-label': c.name, 'data-grp': c.key },
      el('div', { class: 'v2-ksp-h' + (headOn ? ' on' : ''), ...(c.folderId != null ? { 'data-ctx': 'pfolder', 'data-fid': String(c.folderId), 'data-name': c.name } : {}) },
        el('button', { class: 'v2-ksp-t', type: 'button', 'aria-expanded': String(c.open), title: c.open ? c.name + ' 접기' : c.name + ' 펼치기',
          onclick: () => { if (foldClosed.has(c.key)) foldClosed.delete(c.key); else foldClosed.add(c.key); saveSet(FOLD_CLOSED_STORE, foldClosed); redraw(); } },
          el('span', { class: 'v2-car', 'aria-hidden': 'true', text: '\u203a' }),
          c.folderId != null ? glyph(c.open ? 'folder-open' : 'folder', 'v2-ksp-ic') : icon('list', 'v2-ksp-ic'),
          el('span', { class: 'n', text: c.name })),
        cnt(c.count),
        c.folderId != null ? el('a', { class: 'v2-ksp-edit', href: '#/projects2/f/' + c.folderId, 'aria-label': c.name + ' 폴더 보기',
          title: '이 폴더의 리스트를 한 화면에 봅니다', ...(headOn ? { 'aria-current': 'true' } : {}) }, icon('open', 'v2-kedit-ic')) : null),
      c.open ? el('div', { class: 'v2-ksp-b' }, ...kids) : null);
  };
  //  이름표 = 최상위 폴더. 이름을 누르면 그 폴더 보드, [정리]는 폴더 보기 · 새 리스트 · 새 폴더.
  const label = (g: (typeof plan.groups)[number]): HTMLElement => {
    const on = g.folderId != null && plan.onKey === 'folder:' + g.folderId;
    return el('div', { class: 'v2-app-group v2-kgroup v2-pgroup' + (on ? ' on' : '') },
      g.folderId != null
        ? el('a', { class: 'n', href: '#/projects2/f/' + g.folderId, 'data-ctx': 'pfolder', 'data-fid': String(g.folderId), 'data-name': g.name,
            title: g.name + ' — 누르면 그 안의 리스트를 한 화면에 봅니다', ...(on ? { 'aria-current': 'true' } : {}), text: g.name })
        : el('span', { class: 'n', text: g.name }),
      g.folderId != null ? el('button', { class: 'v2-kedit', type: 'button', title: '이 폴더 정리 — 폴더 보기 · 새 리스트 · 새 폴더', 'aria-haspopup': 'menu',
        onclick: (ev: MouseEvent) => {
          ev.preventDefault();
          const r = (ev.currentTarget as HTMLElement).getBoundingClientRect();
          ctxMenu(r.left, r.bottom + 4, [
            { label: '폴더 보기', run: () => { location.hash = '#/projects2/f/' + g.folderId; } },
            { label: '이 폴더에 새 리스트', run: () => openNew('list', g.folderId) },
            { label: '이 폴더에 새 폴더', run: () => openNew('folder', g.folderId) },
          ]);
        } }, icon('pen', 'v2-kedit-ic'), el('span', { text: '정리' })) : null);
  };
  //  이름칸 자리 — [정리]에서 연 것은 그 폴더 이름표 바로 아래(하위 폴더면 그 카드 안 맨 위), 구역 ＋ 는 종전대로 맨 위.
  const slot = newOpen ? newRowSlot(plan.groups, newIn) : { at: 'top' as const };
  const build = (alloc: Record<string, number>): HTMLElement[] => {
    //  「전체」는 늘 서므로 빈 안내는 즐겨찾기 · 기타 줄로 가른다(전체 한 줄만 있으면 아직 정리할 것이 없다는 뜻이다).
    if (!ready) return bootKids();
    //  #5522 — 「초안」 줄이 섰으면(초안만 있는 사람) 그 줄이 내용이다 — «아직 리스트가 없어요» 를 덧붙이지 않는다(기타 줄과 같은 규칙).
    if (!plan.groups.length) return (plan.favs.length || plan.noneN || plan.draftN) ? [] : [el('p', { class: 'v2-empty', text: '아직 리스트가 없어요. 위 ＋ 에서 리스트를 만들면 여기 섭니다.' })];
    return plan.groups.flatMap((g) => [label(g),
      ...(newOpen && slot.at === 'label' && slot.folderId === g.folderId ? [newProjRow()] : []),
      ...g.cards.map((c) => card(c, alloc[c.key] ?? c.rows.length))]);
  };

  const keep = listBefore();
  //  이름칸의 포커스 · 커서 — 20초 폴링이 다시 그려도 치던 이름을 이어 쓸 수 있게(renderTree 와 같은 처리).
  const act = document.activeElement;
  const newHad = act instanceof HTMLInputElement && act.classList.contains('v2-npj-in') && host.contains(act);
  const newSel = newHad ? [(act as HTMLInputElement).selectionStart, (act as HTMLInputElement).selectionEnd] : null;
  const listEl = el('div', { class: 'v2-app-list v2-kshelf v2-pshelf', 'aria-label': '폴더 · 리스트' });
  appListEl = listEl;

  host.replaceChildren(
    ...topBits(navEl, navHost),
    el('section', { class: 'v2-app-space', 'aria-label': '프로젝트' },
      secHead('프로젝트', null, newMenuBtn()),
      ...(newOpen && slot.at === 'top' ? [newProjRow()] : []),
      el('nav', { class: 'v2-kviews', 'aria-label': '전체 · 즐겨찾기 · 기타 · 초안' }, ...fixed),
      listEl),
    appFoot());

  fitWikiList(listEl, order, sizes, forced, build);
  listAfter(keep);
  const npj = host.querySelector<HTMLInputElement>('.v2-npj-in');
  if (npj) {
    if (newHad) { npj.focus(); if (newSel && newSel[0] != null) npj.setSelectionRange(newSel[0], newSel[1]); }
    else if (newFocusWanted) { newFocusWanted = false; npj.focus(); }
  }
  bindSideKeys();
}

// ══ [위키] 구역 — 구조만, 한 화면에 (#4233) ═══════════════════════════════════════
//  원준 2026-09-25: "인덱스·최근·전체 가로 탭이 의미 있나 · 인덱스를 사이드바에서 보는 게 위계상 맞나 · 최신순이 사이드바에 맞나"
//   → 검토판(project/4233/wiki-sidebar-v3-review.html)과 다른 서비스 조사(Notion·Confluence·Outline·GitBook·Slab·Slite·
//   Nuclino·Coda — 사이드바는 구조 트리 + 짧은 고정 줄, 시간순·조직 핀은 본문, 필터 탭은 드묾, 묶음별 스크롤은 없음)로 정했다:
//   · 뷰 탭을 없앤다. 「최근」과 「전체」는 같은 모음의 정렬 차이였고, 뷰마다 트리 숫자의 뜻이 바뀌면 규칙이 하나 더 는다.
//   · 사이드바는 **어디에 있나(구조)** 만, **언제·무엇이 바뀌었나(시간)** 는 본문이 말한다 — 「전체 문서」 한 줄이 본문 최근순을 연다.
//   · 인덱스는 분류와 같은 층이 아니다(여러 분류에 걸친 골라 둔 묶음) — 맨 위 고정 줄 하나, 목록은 본문.
//   · 묶음 셋은 **늘 펼친 채로, 처음 들어오면 스크롤 없이 한 화면**. 높이에 맞춰 묶음마다 줄 수를 나누고(wiki-cards.allocWikiRows),
//     나머지는 묶음마다 「N개 더 · 빈 분류 M」 한 줄. 그 줄을 누른 묶음만 끝까지 펼쳐진다(이때만 스크롤).
//  모양은 전부 다른 구역의 부품이다 — 고정 줄 = AI 세션 「전체」(.v2-wcat.v2-ptl) · 소제목 = .v2-app-group ·
//   묶음 카드 = 홈 프로젝트 카드(.v2-pg)와 같은 모양(접히면 한 줄, 펴면 흰 카드) · 분류 행 = 프로젝트 트리 리스트 행 ·
//   「N개 더」 = 홈 카드의 「지난 세션」 줄(.v2-pg-past). 원준: "지금 디자인 시스템과 벗어나면 안 돼."
//  ⚠ 이모지는 쓰지 않는다 — 아이콘은 icons.ts 한 벌(#2043 원준 지시). 「담당」은 알약 대신 이름 뒤 사람 아이콘(person).
//  분류 편집(#4233): 「분류」 소제목의 [편집] · 묶음 머리 호버 ✎ 는 분류체계 앱(#/taxonomy)으로, 분류 줄에 올리면 뜨는 ✎ 는
//   그 분류(#/taxonomy/<id>)로 간다. 맥락 관리의 카테고리 탭(#/categories)은 걷었다.
interface WikiCat { id: number; name: string; key: string; description?: string | null; knowledge_count?: number; group?: string | null; state?: string | null }
let wikiCats: WikiCat[] | null = null;
let wikiLoading = false;
let wikiPins: number | null = null;      // WIKI 인덱스(핀) 건수 — 고정 줄 「인덱스」의 숫자
let wikiPinsLoading = false;
//  사람이 접은 묶음 · 「N개 더」로 끝까지 편 묶음(키 = wiki-cards.ts 의 카드 key) — 페이지 수명(#1631 이후 종전 규칙 그대로).
//   사람의 선택이 이긴다: 접은 만큼 다른 묶음이 더 보이고, 편 묶음은 줄 나누기에서 빠진다.
const wikiClosed = new Set<string>();
const wikiMore = new Set<string>();
/** 화면에 아직 안 붙어 잴 수 없을 때(좁은 화면 서랍이 닫혀 있는 등) 쓰는 줄 수 예산 — 1440×900 실측 한 화면치. */
const WIKI_FALLBACK_ROWS = 13;

/** 지금 보고 있는 분류 — 주소에서 읽는다(`#/knowledge?category=N`, wiki.ts 가 지키는 URL 계약). */
function wikiActiveCat(): number {
  const m = /[?&]category=(\d+)/.exec(location.hash);
  return m ? Number(m[1]) : 0;
}

function loadWikiCats(): void {
  if (wikiCats || wikiLoading) return;
  wikiLoading = true;
  void api('/api/ui/categories').then((d: any) => {
    wikiCats = ((d && d.categories) || []) as WikiCat[];
    wikiLoading = false;
    if (last && (hooks.section?.() || 'home') === 'wiki') redraw();
  }).catch(() => {
    wikiLoading = false;
    wikiCats = [];
    if (last && (hooks.section?.() || 'home') === 'wiki') redraw();
  });
}
//  묶음(#1631) — 카테고리 위의 **화면 층**. 카드가 곧 묶음이다.
//   실측(2026-09-14, lively-agent-2-6a84 DB): 묶음 세 칸이 있고 리브가 만든 분류 4개가 그 안에 들어 있었는데, 이 사이드바가
//   묶음을 한 번도 안 불러서 사람 눈엔 «상위 카테고리가 아예 없다» 로 보였다 — 묶음을 그리는 건 클래식 wiki-side.ts 뿐이었다.
interface WikiGroup { key: string; name: string; hint?: string | null; sort?: number }
let wikiGroups: WikiGroup[] | null = null;
let wikiGroupsLoading = false;
function loadWikiGroups(): void {
  if (wikiGroups || wikiGroupsLoading) return;
  wikiGroupsLoading = true;
  void api('/api/ui/category-groups').then((d: any) => {
    wikiGroups = ((d && d.groups) || []) as WikiGroup[];
    wikiGroupsLoading = false;
    if (last && (hooks.section?.() || 'home') === 'wiki') redraw();
  }).catch(() => {
    //  못 받으면 종전 한 카드로 선다(무회귀) — 묶음은 화면 층이라 분류·검색은 그대로다.
    wikiGroupsLoading = false;
    wikiGroups = [];
    if (last && (hooks.section?.() || 'home') === 'wiki') redraw();
  });
}
/** 핀 건수 한 번 — 목록은 안 받는다(limit=1, 서버가 total 을 준다). */
function loadWikiPins(): void {
  if (wikiPins != null || wikiPinsLoading) return;
  wikiPinsLoading = true;
  void api('/api/ui/knowledge?is_wiki=true&limit=1').then((d: any) => {
    wikiPins = Number(d && d.total) || 0;
    wikiPinsLoading = false;
    if (last && (hooks.section?.() || 'home') === 'wiki') redraw();
  }).catch(() => { wikiPinsLoading = false; wikiPins = 0; });
}

/** 창 높이가 바뀌면 줄 나누기를 다시 한다(한 번만 건다). */
let wikiResizeBound = false;
function bindWikiResize(): void {
  if (wikiResizeBound) return;
  wikiResizeBound = true;
  let t = 0;
  window.addEventListener('resize', () => {
    window.clearTimeout(t);
    t = window.setTimeout(() => { if (last && ((hooks.section?.() || 'home') === 'wiki' || last.activeKey() === 'taxonomy')) redraw(); }, 150);
  });
}

/**
 * 첫 화면 줄 나누기 — 목록 칸의 높이를 재서 「분류 줄 몇 개가 더 들어가나」 로 바꾸고 allocWikiRows 에 넘긴다.
 *  ① 묶음마다 0줄로 그려 뼈대(머리·「N개 더」 줄·소제목) 높이를 잰다 ② 최소치로 그려 한 줄 높이를 잰다
 *  ③ 남는 높이 ÷ 한 줄 = 예산 → 나누기 → 그려 보고 넘치면 예산을 한 줄씩 줄인다(「N개 더」 줄이 사라지는 등 어림 오차).
 *  목록 칸이 화면에 없으면(높이 0) 고정 예산으로 나눈다.
 */
function fitWikiList(listEl: HTMLElement, order: string[], sizes: Record<string, number>, forced: Record<string, number>,
  build: (alloc: Record<string, number>) => HTMLElement[]): void {
  const paint = (alloc: Record<string, number>): void => { listEl.replaceChildren(...build(alloc)); };
  if (!order.length) { paint({}); return; }
  const H = listEl.clientHeight;
  if (H <= 0) { paint(allocWikiRows({ sizes, order, budget: WIKI_FALLBACK_ROWS, forced })); return; }
  const natural = (): number => listNaturalHeight(listEl);   // 내용 자체의 높이(칸을 0 으로 눌러 잰다) — [AI 세션] 카드 맞춤과 한 벌
  const minimum = allocWikiRows({ sizes, order, budget: 0, forced });
  const nMin = order.reduce((a, k) => a + minimum[k], 0);
  paint(Object.fromEntries(order.map((k) => [k, 0])));
  const h0 = natural();
  paint(minimum);
  const rowH = nMin > 0 ? Math.max(1, (natural() - h0) / nMin) : 31;
  let budget = Math.max(0, Math.floor((H - h0) / rowH));
  let alloc = allocWikiRows({ sizes, order, budget, forced });
  paint(alloc);
  for (let i = 0; i < 12 && listEl.scrollHeight > listEl.clientHeight + 1 && budget > nMin; i++) {
    budget--;
    alloc = allocWikiRows({ sizes, order, budget, forced });
    paint(alloc);
  }
}

function renderWiki(): void {
  if (!last) return;
  const { host } = last;
  const navEl = navRow();
  const navHost = hooks.navHost?.() || null;
  if (navHost) { navHost.querySelector('.v2-side-nav')?.remove(); navHost.prepend(navEl); }
  loadWikiCats();
  loadWikiPins();
  loadWikiGroups();
  bindWikiResize();

  const activeCat = wikiActiveCat();
  //  치운 분류(deprecated)는 여기 서지 않는다 — 분류체계 앱 사이드바(taxSideBody)·문서의 분류 고르기와 같은 규칙.
  //   지금 보고 있는 분류만은 치운 것이어도 남긴다(주소로 들어온 «지금 여기» 가 사라지면 안 된다).
  const all = (wikiCats || []).filter((c) => !taxArchived(c) || c.id === activeCat);
  const total = all.reduce((n, c) => n + (Number(c.knowledge_count) || 0), 0);
  // 순서 = 문서 많은 것 먼저(#4233: «우리 팀이 맡은 것 먼저»는 분류 담당 개념과 함께 걷었다).
  const rank = (a: WikiCat, b: WikiCat): number => (Number(b.knowledge_count) || 0) - (Number(a.knowledge_count) || 0);
  const fmtN = (n: number): string => Number(n).toLocaleString('en-US');

  const catRow = (c: WikiCat): HTMLElement => {
    const on = activeCat === c.id;
    const n = Number(c.knowledge_count) || 0;
    return el('a', { class: 'v2-wcat v2-ptl v2-kcat' + (on ? ' on' : '') + (n ? '' : ' zero'), href: '#/knowledge?category=' + encodeURIComponent(String(c.id)),
      'data-ctx': 'wikicat', 'data-cat': String(c.id), 'data-name': c.name,
      title: c.name + (c.description ? ' — ' + c.description : ''), ...(on ? { 'aria-current': 'true' } : {}) },
      icon('list', 'v2-ptl-ic'),
      el('span', { class: 'n', text: c.name }),
      el('span', { class: 'v2-cnt', text: fmtN(n) }),
      //  #4233. 줄에 올리면 ✎: 분류체계 앱에서 이 분류를 연다. 줄 자체가 링크라 안에 링크를 또 두지 않고 누름만 받는다.
      el('span', { class: 'v2-kcat-edit', role: 'button', tabindex: '0', 'aria-label': c.name + ' 분류 고치기', title: '분류체계 앱에서 이 분류를 엽니다',
        onclick: (ev: MouseEvent) => { ev.preventDefault(); ev.stopPropagation(); location.hash = '#/taxonomy/' + encodeURIComponent(String(c.id)); },
        onkeydown: (ev: KeyboardEvent) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); ev.stopPropagation(); location.hash = '#/taxonomy/' + encodeURIComponent(String(c.id)); } } },
        icon('pen', 'v2-kedit-ic')));
  };

  //  카드 계획은 순수 함수 한 벌(web/v2/wiki-cards.ts) — 여기선 그대로 그리기만 한다(#1631).
  const plans = planWikiCards({ cats: all, groups: wikiGroups || [], searching: false, hit: () => true, rank, activeCat, closed: wikiClosed });
  //  카드마다 문서가 있는 분류(줄 나누기 대상)와 빈 분류(「N개 더」 줄 안으로 접힌다)를 가른다.
  const parts = plans.map((p) => {
    const rows = p.cats.filter((c) => (Number(c.knowledge_count) || 0) > 0) as WikiCat[];
    const empties = p.cats.filter((c) => !((Number(c.knowledge_count) || 0) > 0)) as WikiCat[];
    //  지금 보는 분류가 빈 분류면 그 묶음은 끝까지 편다(가려진 채로 «지금 여기» 가 안 보이면 안 된다).
    const full = wikiMore.has(p.key) || empties.some((c) => c.id === activeCat);
    const at = rows.findIndex((c) => c.id === activeCat);
    return { p, rows, empties, full, forced: at >= 0 ? at + 1 : 0 };
  });
  const order = parts.filter((x) => x.p.open && !x.full).map((x) => x.p.key);
  const sizes = Object.fromEntries(parts.map((x) => [x.p.key, x.rows.length]));
  const forced = Object.fromEntries(parts.filter((x) => x.forced).map((x) => [x.p.key, x.forced]));

  const moreRow = (x: typeof parts[number], hidden: number): HTMLElement | null => {
    const e = x.empties.length;
    if (!x.full && hidden <= 0 && !e) return null;
    const label = x.full ? '접기' : hidden > 0 ? `${hidden}개 더${e ? ` · 빈 분류 ${e}` : ''}` : `빈 분류 ${e}`;
    return el('button', { class: 'v2-pg-past' + (x.full ? ' open' : ''), type: 'button', 'aria-expanded': String(x.full),
      title: x.full ? '이 묶음 접기 — 처음 화면으로' : '이 묶음의 분류 전부 보기',
      onclick: (ev: Event) => { ev.preventDefault(); if (wikiMore.has(x.p.key)) wikiMore.delete(x.p.key); else wikiMore.add(x.p.key); redraw(); } },
      el('span', { class: 'v2-car', 'aria-hidden': 'true', text: '\u203a' }),
      el('span', { class: 'n', text: label })) as HTMLElement;
  };
  const card = (x: typeof parts[number], n: number): HTMLElement => {
    const { p } = x;
    const shown = x.full ? [...x.rows, ...x.empties] : x.rows.slice(0, n);
    const kids: HTMLElement[] = shown.map(catRow);
    const more = moreRow(x, x.full ? 0 : x.rows.length - shown.length);
    if (more) kids.push(more);
    if (!p.head) return el('section', { class: 'v2-ksp open', 'aria-label': '분류', 'data-grp': p.key }, el('div', { class: 'v2-ksp-b' }, ...kids));
    if (!p.cats.length) kids.push(el('p', { class: 'v2-ksp-empty', text: '아직 이 묶음에 든 분류가 없어요.' }));
    const head = p.head;
    const sum = p.cats.reduce((a, c) => a + (Number(c.knowledge_count) || 0), 0);
    return el('section', { class: 'v2-ksp' + (p.open ? ' open' : '') + (head.fix ? ' v2-ksp-fix' : ''), 'aria-label': head.name, 'data-grp': p.key },
      el('div', { class: 'v2-ksp-h' },
        el('button', { class: 'v2-ksp-t', type: 'button', 'aria-expanded': String(p.open), title: head.hint || head.name,
          onclick: () => { if (wikiClosed.has(p.key)) wikiClosed.delete(p.key); else wikiClosed.add(p.key); redraw(); } },
          el('span', { class: 'v2-car', 'aria-hidden': 'true', text: '\u203a' }),
          icon('layers', 'v2-ksp-ic'),
          el('span', { class: 'n', text: head.name })),
        el('span', { class: 'v2-cnt', text: fmtN(sum) }),
        el('a', { class: 'v2-ksp-edit', href: '#/taxonomy', 'aria-label': head.name + ' 묶음 편집', title: '분류체계 앱에서 이 묶음의 분류를 고칩니다' }, icon('pen', 'v2-kedit-ic'))),
      p.open ? el('div', { class: 'v2-ksp-b' }, ...kids) : null);
  };
  const build = (alloc: Record<string, number>): HTMLElement[] => {
    if (!plans.length) return [el('p', { class: 'v2-empty', text: wikiCats ? '아직 분류가 없어요.' : '불러오는 중…' })];
    return [
      el('div', { class: 'v2-app-group v2-kgroup', role: 'presentation' },
        el('span', { class: 'n', text: '분류' }),
        el('a', { class: 'v2-kedit', href: '#/taxonomy', title: '분류체계 앱에서 묶음과 분류를 고칩니다' }, icon('pen', 'v2-kedit-ic'), el('span', { text: '편집' }))),
      ...parts.map((x) => card(x, alloc[x.p.key] ?? x.rows.length)),
    ];
  };

  const keep = listBefore();
  const listEl = el('div', { class: 'v2-app-list v2-kshelf', 'aria-label': '분류' });
  appListEl = listEl;

  //  고정 두 줄 — 분류가 아니라 문서를 모아 보는 입구. 목록은 본문이 그린다(시간순은 본문의 일).
  const h = location.hash;
  const onIdx = /[?&]indexed=1/.test(h);
  const onAll = !onIdx && !activeCat && (/^#\/(app\/)?knowledge(\?|$)/.test(h));
  const fixRow = (href: string, ic: string, label: string, n: number | null, on: boolean, tip: string): HTMLElement =>
    el('a', { class: 'v2-wcat v2-ptl v2-kview' + (on ? ' on' : ''), href, title: tip, ...(on ? { 'aria-current': 'true' } : {}) },
      icon(ic, 'v2-ptl-ic'), el('span', { class: 'n', text: label }),
      n != null ? el('span', { class: 'v2-cnt', text: fmtN(n) }) : null);

  host.replaceChildren(
    ...topBits(navEl, navHost),
    el('section', { class: 'v2-app-space', 'aria-label': '위키' },
      secHead('위키', total || null,
        el('a', { class: 'v2-app-new', href: '#/knowledge/new', 'aria-label': '새 문서', title: '새 문서 — 지식을 하나 씁니다' },
          sv('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }, sv('path', { d: 'M12 5v14M5 12h14' })))),
      el('nav', { class: 'v2-kviews', 'aria-label': '문서 모아 보기' },
        fixRow('#/knowledge', 'wiki', '전체 문서', total || null, onAll, '전체 문서 — 본문이 최근순으로 열립니다'),
        fixRow('#/knowledge?indexed=1', 'pin', '인덱스', wikiPins, onIdx, '인덱스 — 모든 대화 첫머리에 깔리는 핀')),
      listEl),
    appFoot());

  fitWikiList(listEl, order, sizes, forced, build);
  listAfter(keep);
  bindSideKeys();
}

/** #1883 이전 프로젝트 ▸ 세션 트리. 롤백 비교를 위해 한동안 남기되 현재 셸에서는 호출하지 않는다. */
function renderLegacy(): void {
  if (!last) return;
  // 이름을 고치는 중이면 이번 판은 건너뛴다 — 20초 폴링이 입력 중인 칸을 지우면 치던 이름이 사라진다.
  //  (편집은 blur·Enter·Esc 로 반드시 끝나고, 끝나면 그 경로가 다시 그린다.)
  if (renaming.skip()) return;
  renaming.paid();
  const { host, data } = last;
  // 개인 워크스페이스 = 웜 캔버스(안3 문패의 온도축) — 클래스는 사이드바 뿌리(.v2-side)에 건다.
  const wsReg: any = (state.me as any)?.workspace_registry || {};
  const wsKind = (wsReg.active && wsReg.kind) || ((state.me as any)?.workspace?.kind);
  host.closest('.v2-side')?.classList.toggle('ws-personal', wsKind === 'personal');
  // 문패 얼굴 스택 = **세션을 가진 사람들**(나 먼저) — 멤버 명부 순서 그대로면 dev 처럼 더미 계정이 먼저 잡힌다(실측).
  const faceOwners = [...new Set(data.sessions.map((s) => String((s.raw && s.raw.owner) || '')).filter(Boolean))];
  const me = state.me || {};
  const name = personName(me);   // 이름 판정은 한 곳(#1813)
  const rows = buildRows(data);
  // [필터]의 '세션 상태' 항목은 **트리에 있는 세션 전부**를 센다 — 지난 세션까지(중단됨만 골라 보는 렌즈가 여기서 생긴다).
  const liveAll = rows.flatMap((r) => [...r.live, ...r.past]);
  const livOn = LIV_ENTRY_VISIBLE && navOn('liv') !== false;   // #4970 — 리브 진입점 숨김(lib/liv-entry.ts)
  // 20초 폴링마다 통째로 다시 그린다 — 스크롤 위치와 검색칸 포커스는 이어져야 한다(수백 행에서 매번 맨 위로 튀면 못 쓴다).
  const hadOld = !!treeEl && treeEl.isConnected;
  const anchor = hadOld ? anchorRead() : null;
  const prevScroll = hadOld ? treeEl!.scrollTop : lastScroll;
  const newHad = document.activeElement instanceof HTMLInputElement && document.activeElement.classList.contains('v2-npj-in') ? document.activeElement : null;
  const newSel = newHad ? [newHad.selectionStart, newHad.selectionEnd] : null;
  countEl = el('span', { class: 'v2-k' });
  treeEl = el('div', { class: 'v2-tree', role: 'tree', 'aria-label': '프로젝트와 세션' });
  const doneCount = rows.filter((r) => r.done).length;
  const fltN = (stateFilter ? 1 : 0) + (mineOnly ? 1 : 0) + (showDone ? 1 : 0);
  // ⚠ 바로 가기 칸은 **밖에서 잡아 두어야** 한다 — 아래 나눔선(navSplitter)이 이 칸의 높이를 조정한다.
  //  칸을 인라인으로 두면 손잡이가 가리킬 대상을 못 잡는다.
  const navEl = el('nav', { class: 'v2-fixed', 'aria-label': '바로 가기' },
    // [새 작업](원준 2026-08-20) — 홈은 이제 **고정 탭이 아니라 새 탭으로 여는 화면**이다. 그래서 이 줄은
    //  '홈으로 돌아가기'가 아니라 '새 일을 벌이는 자리'이고, 누를 때마다 빈 탭이 하나 열린다(브라우저 ⌘T 문법).
    //  Alt+클릭·가운데클릭과 결이 어긋나지 않도록 href 는 그대로 두고(주소는 여전히 #/), 기본 이동만 가로챈다.
    el('a', { class: 'v2-nav' + (last.activeKey() === 'home' ? ' on' : ''), href: '#/', 'data-nav': 'home',
      title: '새 작업 — 새 탭을 열어 무엇이든 시킵니다.',
      onclick: (e: MouseEvent) => {
        if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || !hooks.onNewTask) return;   // 새 브라우저 탭·셸 새 탭은 원래 동작 그대로
        e.preventDefault();
        hooks.onNewTask();
      } }, glyph('home', 'v2-nav-ic'), el('span', { class: 'n', text: '새 작업' })),
    //  [확인할 것] 행(#1719)은 #4180 에서 걷었다 — 그 자리는 홈 머리줄의 종(notify-bell.ts)이 맡는다.
    // 외부 앱 연결(#1719 원준) — "AI가 내 노션·슬랙을 쓸 수 있나"는 설정이 아니라 **능력**이다. 시키기 전에
    //  알아야 하고 안 되면 그 자리에서 켜야 해서, 관리탭 안쪽이 아니라 여기 상시 자리로 올렸다.
    el('a', { class: 'v2-nav' + (last.activeKey() === 'connect' ? ' on' : ''), href: '#/connect', 'data-nav': 'connect',
      title: '가져오기 — 쓰던 AI 계정 · 내 파일 · 쓰던 앱을 라이블리로' }, glyph('import', 'v2-nav-ic'), el('span', { class: 'n', text: '가져오기' })),
    ...(livOn ? [el('a', { class: 'v2-nav' + (last.activeKey() === 'liv' ? ' on' : ''), href: '#/liv', 'data-nav': 'liv',
      title: '리브 — 이 워크스페이스를 맡아 보는 담당자' }, el('span', { class: 'v2-nav-lm', text: 'L' }), el('span', { class: 'n', text: '리브' }))] : [])) as HTMLElement;

  host.replaceChildren(
    navRow(),                                     // 맨 위 — 뒤로/앞으로 + 통합검색(상민님 2026-08-20, 클로드 데스크톱 문법)
    switcherTop({ people, faces: faceOwners }),   // 좌상단 워크스페이스 **문패 카드**(#1750 메뉴 + 얼굴 스택) — 여기가 어느 집인지 말하는 자리
    // ⚠ replaceChildren 은 null 을 글자 "null" 로 그린다(el() 과 다르다) — 조건부 자식은 스프레드로.
    navEl,
    // 리브|진행 중 사이의 가로 구분선 = 끌 수 있는 경계. 위로 올리면 세션 목록이 그만큼 길어진다.
    navSplitter(navEl),
    el('div', { class: 'v2-side-sec' }, countEl,
      filterBtn(fltN, liveAll, doneCount),
      // [정리](#1719 안 C) — 프로젝트를 여러 개 골라 한 번에 치운다. 219개 중 「진행 중」은 열 몇 개뿐이라,
      //  하나씩 우클릭해서는 정리가 끝나지 않는다. 이 버튼이 그 일을 '한 번에'로 바꾼다.
      tidyBtn(),
      // ＋는 아이콘 하나다(#1067 의 문법).
      //  누르면 **바로 아래 목록 맨 위에 이름칸 한 줄**이 돋는다(원준 2026-08-21) — 딴 자리에 창을 띄우지 않는다.
      //  이름은 그 자리에서 받는다(빈 판을 먼저 만들고 이름을 나중에 묻는 건 '이름 없는 프로젝트'만 늘린다).
      newBtn()),
    ...(fltN ? [filterSummary(fltN)] : []),
    // 새 프로젝트 줄은 트리 **밖**·바로 위다 — 안에 두면 목록을 스크롤할 때 치던 칸이 위로 사라진다.
    ...(newOpen ? [newProjRow()] : []),
    treeEl!,
    ...(tidyOn ? [tidyBar()] : []),
    // 아카이브·휴지통 두 행(#1851) — 기본은 트리 맨 아래(renderTree 가 붙인다). 사람이 [아래 고정]을 켜면 여기(트리 밖,
    //  스크롤과 무관한 자리)에 선다 — 목록이 수백 행이어도 늘 닿는다.
    ...(binsPinned ? [el('div', { class: 'v2-bins v2-bins-fixed' }, ...binRows(data))] : []),
    el('div', { class: 'v2-side-foot' },
      // 앱 업데이트(#1838) — 데스크톱 앱이 받아 둔 새 버전이 있을 때만 뜬다(브라우저에선 늘 접혀 있다).
      //  발치에 두는 이유: 이 줄은 '보고 있는 것'이 아니라 **이 앱 자체**에 관한 일이라, 계정·클래식 전환과
      //  같은 층이다. 그리고 사이드바는 접히지 않으므로(v2 규약) 어떤 화면을 보고 있어도 늘 눈에 닿는다.
      updateSlot(),
      // 「도구」 — 앱(런치패드)은 콘텐츠가 아니라 도구다. 계정(신원)과 결을 갈라, 푸터가 잡동사니로 읽히지 않게 한다.
      el('div', { class: 'v2-foot-k', text: '도구' }),
      el('button', { class: 'v2-apps-btn', type: 'button', onclick: () => openLaunchpad(), title: '앱 — 아직 새 화면으로 옮기지 않은 것들' }, icon('apps', 'v2-ic v2-apps-ic'), el('span', { text: '앱' }), el('span', { class: 'v2-cnt', text: String(visibleApps().length) })),
      // [나] — 한 줄 전체가 **내 프로필 · 환경설정**을 여는 단추다(#1843, 원준 2026-08-21).
      //  종전엔 이름 옆에 [로그아웃]만 있었고 그 아래로 테마 3단·클래식 링크가 늘어서, 발치가 '내 것'을 모아 둔
      //  자리가 아니라 잡동사니 줄이 되어 있었다. 슬랙·노션·리니어가 다 그렇듯 개인 설정은 **얼굴을 눌러 여는 창**
      //  하나로 모은다 — 테마·클래식 전환·로그아웃은 전부 그 창 안에 있다(v2/me-modal.ts).
      el('div', { class: 'v2-foot-k', text: '나' }),
      el('button', { class: 'v2-me', type: 'button', title: '내 프로필 · 환경설정', 'aria-haspopup': 'dialog',
        onclick: () => openMeModal({ onSaved: () => redraw() }) },
        profileAvatar(me.avatar, name, me.userId, 'v2-ava', { char: me.avatar_char, color: me.avatar_color }),
        el('span', { class: 'v2-me-name', text: name }),
        sv('svg', { viewBox: '0 0 24 24', class: 'v2-me-ic', 'aria-hidden': 'true' },
          sv('path', { d: 'M12 8.6a3.4 3.4 0 1 0 0 6.8 3.4 3.4 0 0 0 0-6.8z' }),
          sv('path', { d: 'M19.4 13.6a7.6 7.6 0 0 0 0-3.2l1.9-1.4-1.9-3.3-2.2.9a7.7 7.7 0 0 0-2.8-1.6L14 2.5h-4l-.4 2.5a7.7 7.7 0 0 0-2.8 1.6l-2.2-.9L2.7 9l1.9 1.4a7.6 7.6 0 0 0 0 3.2L2.7 15l1.9 3.3 2.2-.9a7.7 7.7 0 0 0 2.8 1.6l.4 2.5h4l.4-2.5a7.7 7.7 0 0 0 2.8-1.6l2.2.9 1.9-3.3z' })))));
  navFit(navEl);            // 붙고 나서야 실제 높이를 알 수 있다 — 저장값을 지금 줄 수에 맞춰 앉힌다
  renderTree(rows);
  //  ① 보던 줄을 같은 자리에 → ② 그 줄이 사라졌으면 옛 픽셀값으로(그래도 아무것도 안 하는 것보단 낫다).
  if (!anchorApply(anchor)) treeEl!.scrollTop = prevScroll;
  lastScroll = treeEl!.scrollTop;
  treeEl!.addEventListener('scroll', () => { if (treeEl) lastScroll = treeEl.scrollTop; }, { passive: true });
  // 새 프로젝트 이름칸도 같은 처리 — 20초 폴링이 치던 이름과 커서를 삼키면 못 쓴다.
  const newIn = host.querySelector<HTMLInputElement>('.v2-npj-in');
  if (newIn) {
    if (newHad) { newIn.focus(); if (newSel && newSel[0] != null) newIn.setSelectionRange(newSel[0], newSel[1]); }
    else if (newFocusWanted) { newFocusWanted = false; newIn.focus(); }
  }
  bindSideKeys();
}

/** 사이드바 발치의 업데이트 칸 — 자리만 만들고 내용은 desktop-update 가 채운다(받아 둔 게 없으면 접혀 있다).
 *  drawSide 는 사이드바를 통째로 다시 그리므로 이 자리도 매번 새로 난다 — 모듈이 옛 자리를 스스로 정리한다. */
function updateSlot(): HTMLElement {
  const host = el('div', { hidden: true }) as HTMLElement;
  mountDesktopUpdate(host, 'row');
  return host;
}

// ── 사이드바 키 한 벌 — 지금은 Esc(정리 끝내기) 하나다 ──────────────────────────
//  ⚠ 여기 있던 `/` = 찾기 열기는 **걷었다**(#3977 회의, 2026-09-14: "사이드바 검색창 제거 — 안 씀 · `/` 키 충돌").
//   `/` 는 세션 화면에서 사람이 실제로 치는 글자였다(Claude 의 슬래시 명령). 사이드바가 그걸 가로채
//   엉뚱한 칸이 열렸다. 되살릴 생각이면 먼저 그 충돌부터 푼다 — 찾는 길은 통합검색(⌘K)이다.
function bindSideKeys(): void {
  if (keyBound) return;
  keyBound = true;
  document.addEventListener('keydown', (e) => {
    // Esc = 정리 끝내기. 모드는 나가는 길이 분명해야 한다 — 버튼 제목이 Esc 를 약속하므로 실제로 되게 한다.
    if (e.key === 'Escape' && tidyOn) { e.preventDefault(); setTidy(false); }
  });
}
// ── 「정리」 모드 ────────────────────────────────────────────────────────────
//  켜면 프로젝트 행이 **고르는 줄**이 된다(누르면 열리는 대신 체크). 발치에 고른 개수와 [아카이브로]가 뜬다.
//  아이콘은 Lucide 의 list-checks(ISC) — 손으로 그리지 않는다(핀·서비스 로고와 같은 규율).
function tidyBtn(): HTMLElement {
  const b = el('button', {
    class: 'v2-flt-btn v2-tidyb' + (tidyOn ? ' on' : ''), type: 'button', 'aria-pressed': String(tidyOn),
    'aria-label': tidyOn ? '정리 끝내기' : '정리 — 여러 개 골라 한 번에',
    title: tidyOn ? '정리 끝내기 (Esc)' : '정리 — 프로젝트를 여러 개 골라 한 번에 보관합니다',
  }, sv('svg', { viewBox: '0 0 24 24', class: 'v2-flt-ic', 'aria-hidden': 'true' },
    sv('path', { d: 'M13 5h8m-8 7h8m-8 7h8' }), sv('path', { d: 'M3 17l2 2l4-4' }), sv('path', { d: 'M3 7l2 2l4-4' })));
  b.onclick = (e: Event) => { e.preventDefault(); setTidy(!tidyOn); };
  return b;
}

function setTidy(on: boolean): void {
  tidyOn = on;
  if (!on) tidySel.clear();   // 끄면 고른 것도 비운다 — 안 보이는 선택이 남아 있으면 다음에 켤 때 놀란다
  redraw();
}

/** 고른 프로젝트를 한 번에 아카이브로. 확인은 **한 번만** 받는다 — N번 물으면 그건 '한 번에'가 아니다. */
async function tidyArchive(): Promise<void> {
  if (!last || !tidySel.size) return;
  const rows = buildRows(last.data).filter((r) => r.proj && tidySel.has(r.key));
  if (!rows.length) { setTidy(false); return; }
  const myLiveN = rows.reduce((n, r) => n + r.live.filter(isMine).length, 0);
  const names = rows.slice(0, 3).map((r) => r.proj!.name).join(' · ') + (rows.length > 3 ? ` 외 ${rows.length - 3}개` : '');
  if (!await confirmDialog({
    title: `프로젝트 ${rows.length}개를 보관할까요?`, danger: myLiveN > 0,
    confirmText: '보관하기', cancelText: '취소',
    message: myLiveN > 0
      ? `지금 돌고 있는 내 세션 ${myLiveN}개는 그 자리에서 멈추고 지난 세션이 됩니다.`
      : '고른 프로젝트와 그 아래 세션이 사이드바·보드에서 빠집니다.',
    lines: [names, '태스크·팀원·지식 연결·세션 기록은 전부 그대로예요.', '[아카이브] 화면에서 언제든 되돌릴 수 있어요.'],
    note: '지우는 것이 아닙니다 — 되돌릴 수 있어요.',
  })) return;
  let done = 0;
  const failed: string[] = [];
  for (const r of rows) {
    const p = r.proj!;
    try {
      // 내 도는 세션을 먼저 멈춘다(단건 보관과 같은 순서) — 남의 세션은 건드릴 수 없어 그대로 둔다.
      for (const sx of r.live.filter(isMine)) {
        const q = '?reclaim=1' + (sx.node ? '&node=' + encodeURIComponent(sx.node) : '');
        try { await api('/api/ui/terminal/sessions/' + encodeURIComponent(sx.id) + q, { method: 'DELETE' }); } catch (_) { /* 아래 보관은 계속 */ }
      }
      await api('/api/ui/v6/projects/' + p.id + '/archive', { method: 'POST', body: JSON.stringify({ archived: true }) });
      done++;
    } catch (e: any) { failed.push(p.name); }
  }
  // ⚠ 단건과 달리 **[아카이브] 화면으로 데려가지 않는다** — 정리는 이어서 하는 일이라, 여기 남아야 다음 것을 고른다.
  toast(failed.length
    ? `${done}개를 보냈고 ${failed.length}개는 못 보냈어요 — ${failed[0]}${failed.length > 1 ? ' 외' : ''}`
    : `${done}개를 보관했어요 — 발치 [지난 세션] ▸ 「보관한 프로젝트」에서 볼 수 있어요`, failed.length > 0);
  setTidy(false);
  hooks.onArchived?.();
}

/** 발치의 정리 막대 — 켜져 있을 때만. 고른 개수와 동작이 늘 눈에 보여야 '모드에 갇힌' 느낌이 안 든다.
 *  ⚠ 고를 때마다 트리 전체를 다시 그리지 않는다(수백 행이다) — 이 막대와 그 행 하나만 제자리에서 고친다. */
let tidyBarEl: HTMLElement | null = null;
function tidyBar(): HTMLElement {
  const bar = el('div', { class: 'v2-tidybar' }) as HTMLElement;
  tidyBarEl = bar;
  paintTidyBar();
  return bar;
}
function paintTidyBar(): void {
  if (!tidyBarEl) return;
  const n = tidySel.size;
  const go = el('button', { class: 'btn btn-primary btn-sm', type: 'button', text: n > 1 ? `${n}개를 보관` : '보관하기' }) as HTMLButtonElement;
  if (!n) go.disabled = true;
  go.onclick = () => void tidyArchive();
  tidyBarEl.replaceChildren(
    el('span', { class: 'v2-tidybar-k', text: n ? `${n}개 선택됨` : '정리할 프로젝트를 고르세요' }),
    go,
    el('button', { class: 'btn-text', type: 'button', text: '끝내기', onclick: () => setTidy(false) }));
}

// ── 바로 가기 칸의 아래 경계 = 끌 수 있는 나눔선(원준 2026-08-24) ────────────────
//  "세션을 보여줄 수 있는 길이를 더 길게 하고 싶다 — 리브와 진행 중 사이 가로 구분선을 잡아 위로 올려서,
//   확인할 것까지 숨겨질 만큼 올라갔다가 자석처럼 착 붙게. 대신 새 작업 버튼은 보일 수 있을 때까지."
//  그래서 범위는 [새 작업 한 줄, 네 줄 전부]다. 아래로 다 내리면 지금 화면 그대로, 위로 다 올리면
//  세션 목록이 그 높이(실측 149px ≈ 세션 네 줄)만큼 길어진다.
//  ⚠ **0(완전히 감추기)까지 가지 않는다** — 다 감추면 되돌릴 손잡이만 남고 여기가 무슨 자리였는지 사라진다.
//   「새 작업」 한 줄이 늘 남으면 그 줄이 곧 '여기가 바로 가기 칸'이라는 표식이자 되돌아오는 길이다.
const NAV_SPLIT_KEY = 'side-nav';
const NAV_MIN = 40;          // 「새 작업」 한 줄(34) + 아래 여백(6)
const NAV_SNAP = 14;         // 손끝이 이 안에 들어오면 착 붙는다(자석)

const navNatural = (nav: HTMLElement): number => (nav.scrollHeight > 0 ? nav.scrollHeight : 149);
const navSnap = (px: number, nat: number): number =>
  (px <= NAV_MIN + NAV_SNAP ? NAV_MIN : px >= nat - 12 ? nat : px);

/** 저장된 값(또는 기본=전부 펼침)을 지금 칸 높이에 맞춰 앉힌다 — 줄 수가 바뀌어도(리브 off) 어긋나지 않게. */
function navFit(nav: HTMLElement): void {
  const nat = navNatural(nav);
  nav.style.setProperty('--v2-navh', Math.min(readSplit(NAV_SPLIT_KEY, nat), nat) + 'px');
}

function navSplitter(nav: HTMLElement): HTMLElement {
  //  ⚠ 제 클래스를 하나 더 붙인다 — 이 손잡이가 앉는 자리(사이드바 패널 안)는 선택자로 집기 어렵고,
  //   자리로 고르면(.v2-side > …) 패널 구조가 바뀌는 순간 조용히 스타일이 빠진다.
  const h = makeSplitter({
    axis: 'y', key: NAV_SPLIT_KEY, cssVar: '--v2-navh', target: nav,
    def: 9999,                                   // 기본 = 전부 펼침(아래 max 가 자연 높이로 깎는다)
    min: NAV_MIN, max: () => navNatural(nav),
    grow: 1,                                     // 손잡이 위쪽 칸이 조정 대상 — 위로 끌면 줄어든다
    label: '바로 가기 칸 높이 — 위로 올리면 세션 목록이 길어집니다',
    // 자석: 끄는 동안에도 붙여 보여 준다(놓고 나서야 붙으면 그건 자석이 아니라 보정이다).
    onDrag: (px) => { const v = navSnap(px, navNatural(nav)); if (v !== px) nav.style.setProperty('--v2-navh', v + 'px'); },
    onEnd: (px) => { writeSplit(NAV_SPLIT_KEY, nav, '--v2-navh', navSnap(px, navNatural(nav))); },
  });
  h.classList.add('v2-navsplit');
  return h;
}
// ── ＋ 새 프로젝트 — **목록 맨 위에 한 줄이 돋는다**(원준 2026-08-21) ──────────────────────
//  종전엔 ＋를 누르면 화면 오른쪽에 팝오버가 떴다. 하는 일은 '이 목록에 줄 하나 더하기'인데 묻는 자리가
//  목록 밖이라, 어디에 무엇이 생기는지가 끊겼다(원준 2026-08-21 "뜬금없이 오른쪽에 팝업"). 그래서 창을 걷고,
//  **프로젝트 줄과 같은 폴더 아이콘·같은 자리**에 빈 이름칸을 세운다 — 치고 Enter 를 누르면 그 줄이 진짜가 된다.
//  안내문·[만들기] 버튼도 걷었다: 줄 하나 만드는 일에 설명 두 줄과 버튼은 과하다(placeholder 가 이미 말한다).
let newOpen = false;          // 잠깐의 상태라 브라우저에 기억하지 않는다(＋를 다시 누르거나 Esc 로 접힌다)
let newDraft = '';            // 20초 폴링 재렌더가 치던 이름을 지우지 않게 — 검색칸과 같은 이유
let newSending = false;
let newErr = '';
let newFocusWanted = false;
/** 이름칸이 만들 자리 — 이름표 [정리]의 «새 리스트 · 새 폴더» 가 준 폴더 id. null = 구역 ＋(폴더 밖, 종전 그대로). */
let newIn: number | null = null;

function openNew(kind: NewKind = 'proj', folderId: number | null = null): void { newKind = kind; newIn = folderId; newOpen = true; newFocusWanted = true; newErr = ''; redraw(); }
function closeNew(): void { if (!newOpen) return; newOpen = false; newIn = null; newDraft = ''; newErr = ''; redraw(); }

function newBtn(): HTMLElement {
  const b = el('button', {
    class: 'v2-add' + (newOpen ? ' on' : ''), type: 'button', 'aria-label': '새 프로젝트', 'aria-expanded': String(newOpen),
    title: newOpen ? '새 프로젝트 줄 접기' : '새 프로젝트 — 목록 맨 위에 이름칸이 생깁니다',
    onclick: (e: Event) => { e.preventDefault(); if (newOpen) closeNew(); else openNew(); },
  }, sv('svg', { viewBox: '0 0 24 24', class: 'v2-add-ic', 'aria-hidden': 'true' }, sv('path', { d: 'M12 5v14M5 12h14' })));
  return b;
}

/** 목록 맨 위의 '새 프로젝트' 줄 — 폴더 아이콘 + 이름칸. Enter 로 만들고 곧바로 그 작업대로 간다. */
function newProjRow(): HTMLElement {
  const errEl = el('p', { class: 'v2-npj-err', hidden: !newErr, text: newErr });
  const inp = el('input', {
    class: 'v2-npj-in', type: 'text', maxlength: '120', value: newDraft,
    placeholder: NEW_COPY[newKind].ph, 'aria-label': NEW_COPY[newKind].label,   // #2043 — 이 줄은 프로젝트 · 리스트 · 폴더를 다 만든다
    oninput: (e: any) => { newDraft = e.target.value; if (newErr) { newErr = ''; errEl.hidden = true; } },
    onkeydown: (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); closeNew(); return; }
      // 한글(IME) 조합 중의 Enter 는 **조합 확정**이지 제출이 아니다. 그 확정 Enter 와 뒤이은 진짜 Enter 가
      //  잇달아 들어와 create() 가 두 번 돌았고, 같은 이름의 프로젝트가 **같은 밀리초에 두 개** 만들어졌다
      //  (실측 2026-08-20: #1818/#1819 · #1806/#1807 · #1812/#1813 — 전부 한글로 끝나는 이름).
      //  아래 newSending 가드와 이중 방어(둘 다 실측 사고의 원인).
      if (e.key !== 'Enter' || e.isComposing || (e as unknown as { keyCode?: number }).keyCode === 229) return;
      e.preventDefault(); void create();
    },
    // 빈 칸으로 딴 데를 누르면 조용히 접힌다(검색칸과 같은 규칙) — 치던 이름이 있으면 줄을 남겨 둔다.
    onblur: () => window.setTimeout(() => { if (newOpen && !newSending && !newDraft.trim()) closeNew(); }, 120),
  }) as HTMLInputElement;
  const line = el('div', { class: 'v2-npj-l' + (newSending ? ' sending' : '') },
    el('span', { class: 'v2-car none', 'aria-hidden': 'true' }),
    //  #4233(원준 2026-10-04): 새 프로젝트 = 작은 과녁과 더하기 · 새 폴더 = 폴더 · 새 리스트 = 리스트. 열린 폴더는 «펼침»에만 쓴다.
    newKind === 'list' ? icon('list', 'v2-pj-ic') : glyph(newKind === 'folder' ? 'folder' : 'projNew', 'v2-pj-ic'),
    inp);
  const create = async (): Promise<void> => {
    const name = newDraft.trim();
    // 재진입 가드는 둔다 — 이 줄은 만들면 그 작업대로 **떠나므로** 연달아 적는 줄이 아니다(그래서 잠금이 아니라 가드).
    if (newSending) return;
    if (!name) { inp.focus(); return; }
    newSending = true; newErr = ''; errEl.hidden = true;
    // ⚠ 입력칸을 disabled 로 **잠그지 않는다**(인라인 추가행 규약 — 왕복 350ms 가 그대로 '멈춤'으로 온다).
    //  다시 그리지도 않는다: 여기서 redraw 하면 치던 칸이 새로 나면서 포커스가 끊긴다. 흐리게만 알린다.
    line.classList.add('sending');
    try {
      if (newKind === 'list' || newKind === 'folder') {
        // #2043 — [프로젝트] 구역(폴더 · 리스트)의 ＋. 만든 것을 목록에 **낙관적으로** 세운다(다음 폴링이 정본으로 덮는다 — 그때까지 이 줄이 선다).
        const isList = newKind === 'list';
        //  이름표 [정리]에서 열었으면 그 폴더 안에 만든다(newItemPlan — 폴더는 parent_id, 리스트는 만든 뒤 폴더로 옮긴다).
        const plan = newItemPlan(newKind, name, newIn);
        const made = await api(plan.path, { method: 'POST', body: JSON.stringify(plan.body) })
          .then((d: any) => (d && (isList ? d.list : d.folder)) || d);
        if (!made || !made.id) throw new Error(isList ? '생성 응답에 리스트가 없어요' : '생성 응답에 폴더가 없어요');
        if (!isList && plan.body.parent_id != null && made.parent_id == null) made.parent_id = plan.body.parent_id;
        if (isList && plan.moveTo != null) {
          try {
            await api('/api/ui/v6/project-lists/' + made.id + '/folder', { method: 'POST', body: JSON.stringify({ folder_id: plan.moveTo }) });
            made.folder_id = plan.moveTo;
          } catch (_) { toast('리스트는 만들었지만 폴더에 넣지 못했어요. 리스트 설정에서 폴더를 골라 주세요.', true); }
        }
        if (last) {
          if (isList) { const ls = last.data.lists || (last.data.lists = []); if (!ls.some((l) => l.id === made.id)) ls.push(made); }
          else { const fs = last.data.folders || (last.data.folders = []); if (!fs.some((f) => f.id === made.id)) fs.push(made); }
        }
        newSending = false; newOpen = false; newIn = null; newDraft = ''; newErr = '';
        if (isList) location.hash = '#/projects2/l/' + made.id;   // 새 리스트의 보드로 — 빈 보드가 '만들어졌다'를 말한다
        redraw();
        return;
      }
      const np = await api('/api/ui/v6/projects', { method: 'POST', body: JSON.stringify({ name }) }).then((d: any) => (d && d.project) || d);
      if (!np || !np.id) throw new Error('생성 응답에 프로젝트가 없어요');
      newSending = false; newOpen = false; newDraft = ''; newErr = '';
      location.hash = '#/p/' + np.id;       // 그 작업대로(목록 갱신은 라우터가 새 프로젝트를 보고 알아서 당긴다)
      redraw();
    } catch (err: any) {
      newSending = false;
      newErr = '만들지 못했어요 — ' + (err?.message || err);
      //  기다리는 사이 셸이 다시 그려 이 줄이 새 줄로 바뀌었으면, 떨어진 옛 노드를 고치지 않고 새로 그린다(오류 글은 newErr 로 새 줄에 선다).
      if (!inp.isConnected) { redraw(); return; }
      line.classList.remove('sending');
      errEl.textContent = newErr; errEl.hidden = false;
      inp.focus();                          // 고쳐 쓸 수 있게 이름칸으로 손을 돌려준다(친 이름은 그대로 남는다)
    }
  };
  return el('div', { class: 'v2-npj' }, line, errEl);
}
// ── 사이드바 맨 윗줄 — [←][→] + [통합검색] (상민님 2026-08-20 "클로드 데스크탑 앱처럼") ──────────────
//  왜 여기인가: 데스크톱 앱에서 맨 위 줄은 이제 **탭 줄**이 가져갔고(창 버튼과 같은 줄), 탐색 도구는
//  내용(프로젝트·세션)보다 위, 문패보다도 위 — '이 워크스페이스 안에서 움직이는 손잡이'라 목록의 일부가 아니다.
//  웹(브라우저)에서도 같은 자리다: 브라우저 뒤로가기와 겹쳐 보여도, 앱 안에서 손이 닿는 자리가 하나 있어야 한다.
//  검색은 **칸처럼 생긴 버튼**이다 — 진짜 입력칸을 두면 사이드바 20초 재렌더가 입력을 끊는다(트리 검색칸이
//  포커스·IME 를 지키느라 치르는 비용을 하나 더 만들지 않는다). 눌리면 화면 가운데 스포트라이트가 뜬다.
function navArrow(dir: 'back' | 'fwd', on: boolean, run?: () => void): HTMLElement {
  const d = dir === 'back' ? 'M14 6l-6 6 6 6' : 'M10 6l6 6-6 6';
  return el('button', {
    class: 'v2-navb', type: 'button', disabled: !on || !run,
    title: dir === 'back' ? '뒤로' : '앞으로', 'aria-label': dir === 'back' ? '뒤로 가기' : '앞으로 가기',
    onclick: () => run?.() },
    sv('svg', { viewBox: '0 0 24 24', class: 'v2-navb-ic', 'aria-hidden': 'true' }, sv('path', { d })));
}
/** #5141 화면 영어 보기 — 맨 윗줄 «EN» 알약은 #5319 에서 걷었다(원준 2026-11-05 «yc 제출 끝났으니 저 EN 저거 버튼도 필요없다»).
 *  기능(lib/screen-lang)은 그대로 두고 문만 닫는다. 켜 둔 채 남은 브라우저는 끌 길이 없어지므로 사이드바를 그릴 때 한 번 끈다. */
function retireScreenLang(): void { if (screenLangOn()) setScreenLang(false); }
function navRow(): HTMLElement {
  retireScreenLang();
  const st = hooks.navState ? hooks.navState() : { back: true, forward: true };
  // 표기는 플랫폼을 따른다 — 맥이 아닌데 ⌘K 라고 적어 두면 눌러도 안 열린다(같은 키를 두 이름으로 배우게 된다).
  //  맥이 아니면 **Alt+K** 를 적는다: Ctrl+K 도 먹지만 터미널이 포커스면 안 먹는다(그건 셸의 kill-line 이다).
  //  '거의 되는 키'를 적어 두면 안 될 때 고장으로 읽히므로, 화면에는 **어디서나 되는 쪽**을 적는다.
  const mac = /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent || '');
  //  #2016 — 레일 여닫기는 슬랙처럼 **맨 윗줄 맨 왼쪽**의 패널 아이콘이다. 데스크톱(navHost 있음)은 창 맨 윗줄의
  //   그 자리를 mobile.menuBtn 이 이미 차지하고 있어(같은 아이콘, 같은 동작) 여기선 브라우저에서만 그린다.
  const railHid = !!hooks.railHidden?.();
  const railBtn = hooks.onToggleRail && !hooks.navHost?.()
    ? el('button', {
        class: 'v2-navb v2-railtg' + (railHid ? ' hid' : ''), type: 'button', 'aria-expanded': String(!railHid),
        title: (railHid ? '레일 펼치기' : '레일 숨기기') + ' — ⌘⇧S', 'aria-label': railHid ? '레일 펼치기' : '레일 숨기기',
        onclick: () => hooks.onToggleRail?.() },
        icon('panel', 'v2-navb-ic'))
    : null;
  //  #2016 8차 — 뒤로·앞으로는 검색칸에 **붙어** 줄 가운데 선다(슬랙). 양쪽 빈 칸(.v2-nav-sp)이 가운데를 만든다.
  return el('div', { class: 'v2-side-nav' },
    railBtn,
    el('span', { class: 'v2-nav-sp', 'aria-hidden': 'true' }),
    el('div', { class: 'v2-nav-core' },
    navArrow('back', st.back, hooks.onBack),
    navArrow('fwd', st.forward, hooks.onForward),
    el('button', {
      class: 'v2-omnib', type: 'button',
      //  #4530 — 설명은 **기본으로 찾는 것**만 적는다. 자료는 칩을 눌러야 찾으므로 «한 번에» 에 넣으면 거짓말이 된다(점검 6번).
      title: '통합검색: 세션(대화 내용과 고친 파일까지) · 프로젝트 · 지식 · 화면을 한 번에 찾습니다. 자료는 칩을 눌러 찾습니다. '
        + (mac ? '(⌘K)' : '(Alt+K · 터미널 밖에서는 Ctrl+K 도 됩니다)'),
      'aria-label': '통합검색 열기', onclick: () => hooks.onSearch?.() },
      sv('svg', { viewBox: '0 0 24 24', class: 'v2-omnib-ic', 'aria-hidden': 'true' },
        sv('circle', { cx: '11', cy: '11', r: '6.5' }), sv('path', { d: 'M16 16l4.5 4.5' })),
      el('span', { class: 'v2-omnib-t', text: '검색' }),
      el('kbd', { class: 'v2-omnib-k', text: omniKeyHint(mac) }))),
    el('span', { class: 'v2-nav-sp v2-nav-sp--r', 'aria-hidden': 'true' }));
}
/** 화살표 둘의 켜짐만 갱신한다 — 이동할 때마다 사이드바를 통째로 다시 그리지 않게. */
export function markNav(st: { back: boolean; forward: boolean }): void {
  const row = document.querySelector('.v2-side-nav');
  if (!row) return;
  //  #2016 — 맨 왼쪽의 레일 여닫기(.v2-railtg)는 뒤로·앞으로가 아니다. 같은 붓(.v2-navb)을 쓰지만 여기서 빼지 않으면
  //   첫 단추로 잡혀 '뒤로 갈 곳 없음'에 함께 꺼진다(실측: disabled 가 붙어 눌러도 아무 일도 안 났다).
  const btns = Array.from(row.querySelectorAll<HTMLButtonElement>('.v2-navb:not(.v2-railtg)'));
  if (btns[0]) btns[0].disabled = !st.back || !hooks.onBack;
  if (btns[1]) btns[1].disabled = !st.forward || !hooks.onForward;
}

/**
 * 묶는 축 토글(#2033) — 머리글의 아이콘 하나(폴더 + 그 아래 들여쓴 줄 둘 = '프로젝트 밑으로 묶기').
 *  칩 두 개(「세션」「프로젝트」)로 밖에 내지 않은 이유: 세로 한 줄을 먹는다 — #1954 가 「새 작업」 큰 버튼을
 *  머리글의 ＋ 로 줄인 것과 같은 사유다(목록이 세로를 더 쓰는 게 이 화면의 이득이다).
 */
function axisBtn(): HTMLElement {
  return el('button', {
    class: 'v2-axisbtn' + (groupProj ? ' on' : ''), type: 'button', 'aria-pressed': String(groupProj),
    'aria-label': groupProj ? '세션으로 풀어 보기' : '프로젝트로 묶어 보기',
    title: groupProj ? '지금은 프로젝트로 묶는 중 — 눌러서 세션으로 풀기' : '프로젝트로 묶기 — 같은 목록을 프로젝트별로 접어 봅니다',
    onclick: () => {
      groupProj = !groupProj;
      try { if (groupProj) localStorage.setItem(GROUP_STORE, 'proj'); else localStorage.removeItem(GROUP_STORE); shellPrefsPush(); }
      catch (_) { /* 못 남겨도 이번 화면은 된다 */ }
      redraw();
    } },
    //  그림은 하나다 — 켜짐/꺼짐은 **채움**이 말한다(켜지면 파랑을 채운다). 두 얼굴로 바꾸면
    //   '지금 이 상태'인지 '누르면 이렇게 된다'인지가 애매해진다.
    //  #4233(원준 2026-10-04): 프로젝트가 과녁이 되어, 폴더와 줄 둘(9-25)을 작은 과녁과 아래로 이어진 줄 둘로 바꿨다.
    icon('projGroup', 'v2-axisbtn-ic')) as HTMLElement;
}

/**
 * 「초대받은 세션」·「초대한 세션」 층 토글(#3870, 원준 2026-10-14 «프로젝트 묶기 버튼처럼 온오프» · 2026-10-17 «초대한 세션도»).
 *  「프로젝트로 묶기」 옆, 같은 붓·같은 문법 — 켜짐은 채움이 말한다. 두 층에 설 세션이 하나도 없으면 세우지 않는다
 *  (눌러도 아무것도 안 바뀌는 단추가 된다 — #4135 와 같은 규율).
 *  그림은 «사람 둘»(people) — 종전 «사람+플러스»(adduser)는 «사람을 초대한다» 로 읽혔다(원준 2026-10-17 «너무 어색함»).
 */
function invitedBtn(): HTMLElement | null {
  if (!(hooks.invitedCount?.() ?? 0)) return null;
  return el('button', {
    class: 'v2-axisbtn v2-invbtn' + (invitedUp ? ' on' : ''), type: 'button', 'aria-pressed': String(invitedUp),
    'aria-label': invitedUp ? '초대받은·초대한 세션 층 끄기' : '초대받은·초대한 세션 위로 모아 보기',
    title: invitedUp ? '지금은 초대받은 세션과 초대한 세션을 맨 위(고정 다음)에 모아 보는 중 — 눌러서 끄기' : '초대받은 세션과 초대한 세션을 맨 위(고정 다음)에 모아 봅니다',
    onclick: () => {
      invitedUp = !invitedUp;
      try { if (invitedUp) localStorage.removeItem(INVITED_STORE); else localStorage.setItem(INVITED_STORE, 'off'); shellPrefsPush(); }
      catch (_) { /* 못 남겨도 이번 화면은 된다 */ }
      //  재료(main.ts ①″)가 이 값을 보므로 목록을 다시 세운다 — redraw 는 그림만 다시 그린다.
      if (hooks.onInvitedToggle) hooks.onInvitedToggle(); else redraw();
    } },
    icon('people', 'v2-axisbtn-ic')) as HTMLElement;
}

// [필터] 버튼 + 팝오버 — 조작부는 여기 다 모인다. 목록 표면에는 필터가 없다(켜져 있으면 요약 한 줄만).
/**
 * 필터 — 보기 조건. **구역마다 새 방식을 만들지 않는다**(#2033 상민님: "ui 가 너무 많으면 혼란해").
 *  종전엔 상태 거르기가 세 구역에서 세 가지였다: 홈 없음 · [AI 세션] 인라인 칩 · [프로젝트] 이 팝오버.
 *  칩을 걷고 이 하나로 모았다 — 칩의 근거였던 주석 두 줄이 이미 낡아 있었기 때문이다:
 *   ⓐ "홈에서는 반대로 [필터] 안에 둔다" → 홈엔 필터가 **없다**(비교 대상이 사라졌다).
 *   ⓑ "이 구역의 첫 질문은 '무엇이 나를 기다리나'" → #2016 2차가 레일에 **[확인할 것] 구역**을
 *      배지까지 달아 만들었다. 그 질문은 이제 레일이 상시로 답한다.
 *  ⚠ `scope` = 프로젝트 범위(내 것만·완료 포함)를 보여 주나. [AI 세션]엔 그 개념이 없어 끈다.
 */
function filterBtn(activeN: number, liveAll: Sess[], doneCount: number, scope = true): HTMLElement {
  const counts = new Map<string, number>();
  for (const s of liveAll) counts.set(s.stateKey, (counts.get(s.stateKey) || 0) + 1);
  if (stateFilter && !counts.has(stateFilter)) counts.set(stateFilter, 0);   // 켜 둔 상태가 0이 돼도 끌 수 있게 남긴다
  const keys = [...counts.keys()].sort((a, b) => rankOf(a) - rankOf(b));
  const wrap = el('div', { class: 'v2-flt' });
  const btn = el('button', {
    class: 'v2-flt-btn' + (activeN ? ' has' : '') + (filterOpen ? ' open' : ''), type: 'button',
    'aria-haspopup': 'true', 'aria-expanded': String(filterOpen), 'aria-label': '필터 — 보기 조건',
    title: '필터 — 보기 조건(상태·범위·완료)',
    onclick: (e: Event) => { e.stopPropagation(); filterOpen = !filterOpen; redraw(); } },
    sv('svg', { viewBox: '0 0 24 24', class: 'v2-flt-ic', 'aria-hidden': 'true' }, sv('path', { d: 'M4 6h16M7 12h10M10 18h4' })),
    // ⚠ 「필터」 **글자를 두지 않는다**(원준 2026-08-24). 실측: 글자가 있는 이 버튼 하나가 60px 인데 아이콘
    //  버튼은 27px 이다 — 글자 하나 값이 아이콘 둘보다 크다. [정리]를 넷째로 들이려면 이 60px 을 내놓아야
    //  하고, 그러면 넷이 되고도 머리줄이 지금보다 6px 좁아진다(114 → 108).
    //  대신 **켜진 개수는 배지로** 남긴다 — 글자를 빼면서 '지금 걸러져 있다'는 신호까지 잃으면 안 된다.
    activeN ? el('b', { class: 'v2-flt-n', text: String(activeN) }) : null);
  wrap.append(btn);
  if (filterOpen) {
    const opt = (on: boolean, label: string, cnt: string, dot: string | null, onclick: () => void) =>
      el('button', { class: 'v2-fo' + (on ? ' on' : ''), type: 'button', 'aria-pressed': String(on), onclick },
        dot ? el('span', { class: 'v2-dot ' + dot, 'aria-hidden': 'true' }) : el('span', { class: 'v2-fo-pad', 'aria-hidden': 'true' }),
        el('span', { class: 'n', text: label }), cnt ? el('span', { class: 'v2-cnt', text: cnt }) : null,
        on ? el('span', { class: 'v2-fo-ck', text: '✓', 'aria-hidden': 'true' }) : null);
    wrap.append(el('div', { class: 'v2-flt-pop', role: 'menu', onclick: (e: Event) => e.stopPropagation() },
      el('div', { class: 'v2-flt-k', text: '세션 상태' }),
      opt(!stateFilter, '전체', '', null, () => { stateFilter = null; redraw(); }),
      ...keys.map((k) => opt(stateFilter === k, stLabel(k), String(counts.get(k) || 0), dotCls(k),
        () => { stateFilter = stateFilter === k ? null : k; redraw(); })),
      ...(scope ? [
        el('div', { class: 'v2-flt-k', text: '범위' }),
        opt(mineOnly, '내 프로젝트만', '', null, () => { mineOnly = !mineOnly; saveFlag(MINE_KEY, mineOnly); redraw(); }),
        opt(showDone, '완료 프로젝트도 보기', doneCount ? String(doneCount) : '', null, () => { showDone = !showDone; saveFlag(DONE_KEY, showDone); redraw(); }),
      ] : []),
      el('div', { class: 'v2-flt-foot' },
        el('button', { class: 'btn-text', type: 'button', text: '전부 지우기', onclick: () => { stateFilter = null; mineOnly = false; showDone = false; saveFlag(MINE_KEY, false); saveFlag(DONE_KEY, false); redraw(); } }),
        el('button', { class: 'btn-text', type: 'button', text: '닫기', onclick: () => { filterOpen = false; redraw(); } }))));
    if (!outsideBound) {
      outsideBound = true;
      document.addEventListener('click', (e) => {
        if (filterOpen && !(e.target as HTMLElement | null)?.closest?.('.v2-flt')) { filterOpen = false; redraw(); }
      });
    }
  }
  return wrap;
}
// 필터가 켜져 있을 때만 나오는 한 줄 — 무엇으로 걸러 보고 있는지 + 한 번에 끄기.
function filterSummary(n: number, scope = true): HTMLElement {
  const bits: string[] = [];
  if (stateFilter) bits.push(stLabel(stateFilter) + ' 세션만');
  if (scope && mineOnly) bits.push('내 프로젝트만');
  if (scope && showDone) bits.push('완료 포함');
  return el('div', { class: 'v2-flt-sum' }, el('span', { text: bits.join(' · ') }),
    el('button', { class: 'btn-text', type: 'button', text: '지우기', title: `필터 ${n}개를 끕니다`,
      onclick: () => { stateFilter = null; if (scope) { mineOnly = false; showDone = false; saveFlag(MINE_KEY, false); saveFlag(DONE_KEY, false); } redraw(); } }));
}

// 트리(프로젝트 ▸ 세션) — 검색은 여기만 다시 그린다(입력칸 포커스를 잃지 않게).
function renderTree(rowsIn?: Row[]): void {
  if (!last || !treeEl) return;
  const rows = rowsIn || buildRows(last.data);
  const activeKey = last.activeKey();
  // 지금 보는 프로젝트 — 프로젝트 화면이면 그것, 세션 화면이면 그 세션이 붙은 프로젝트(없으면 '프로젝트 없는 세션' 묶음).
  let selectedPk = activeKey.startsWith('p:') ? activeKey : '';
  if (activeKey.startsWith('s:')) {
    const sid = activeKey.slice(2);
    const s = last.data.sessions.find((x) => x.id === sid) || last.data.sessions.find((x) => x.logId === sid);
    selectedPk = s ? 'p:' + (s.projectId || 0) : '';
  }
  // ★ 한 번 펴진 프로젝트는 **사람이 접을 때까지** 펴져 있다(원준 2026-08-24: "프로젝트 누르면 자동으로 열렸다가 다른 프로젝트 누르면
  //  다시 사라지는데 너무 불편함"). 종전엔 '선택된 것만 펼침'이라 선택이 옮겨 가는 순간 앞 프로젝트가 접혔다 — 폴더를 오가며
  //  세션을 비교하는 흐름이 매번 끊겼다. 선택으로 펴진 것도 사람이 편 것과 같이 openSet 에 남긴다(접는 건 캐럿뿐).
  //  일부러 접어 둔 선택(closedSelected)은 그대로 존중한다.
  if (selectedPk && !closedSelected.has(selectedPk) && !openSet.has(selectedPk)) {
    const r = rows.find((x) => x.key === selectedPk);
    if (r && (r.live.length || r.past.length)) { openSet.add(selectedPk); saveSet(OPEN_KEY, openSet); }
  }
  const stateOf = (r: Row) => (stateFilter ? r.live.filter((s) => s.stateKey === stateFilter) : r.live);
  const pastOf = (r: Row) => (stateFilter ? r.past.filter((s) => s.stateKey === stateFilter) : r.past);
  let hiddenDone = 0;
  const shown = rows.filter((r) => {
    // 보관한 프로젝트(#1851)는 트리에 없다 — 「아카이브」 화면이 그 자리다. 단 **도는 세션이 있으면** 보인다(완료 프로젝트와
    //  같은 예외): 답을 기다리는 세션을 아카이브가 감추면 그게 곧 사고다(보관 해제 없이 그 세션을 끝낼 길이 있어야 한다).
    if ((r.archived || r.trashed) && !r.live.length) return false;   // 휴지통(#1851)도 같은 예외 — 도는 세션이 남아 있으면(남의 것) 보인다
    if (mineOnly && !r.mine) return false;
    if (stateFilter && !stateOf(r).length && !pastOf(r).length) return false;
    if (r.done && !showDone && !r.live.length && !isPinned(r.key)) { hiddenDone++; return false; }
    return true;
  }).sort((a, b) => Number(isPinned(b.key)) - Number(isPinned(a.key)) || b.lastWork - a.lastWork || String((b.proj && b.proj.updated_at) || '').localeCompare(String((a.proj && a.proj.updated_at) || '')));
  // ── 진행 중 / 전체 프로젝트 (#1719 사이드바 개편 안2) ─────────────────────────
  //  매일 쓰는 화면은 「진행 중」(도는 세션이 있는 프로젝트 + 압정 고정)만이다 — dev 실측으로 4~6개.
  //  나머지 수백 개는 「전체 프로젝트 · N」 한 줄 뒤로 접는다(노션이 Favorites 를 먼저 놓고 전체 트리를 뒤로
  //  미는 문법). ⚠ **필터가 켜져 있으면 가르지 않는다** — 거르려고 건 렌즈를 묶음이 가리면 안 된다.
  //  그때는 종전처럼 한 목록이다('완료 포함'도 렌즈로 취급).
  const splitting = !stateFilter && !mineOnly && !showDone;
  //  갓 만든 프로젝트(fresh)도 여기 선다 — 아직 도는 세션이 없다고 접힌 묶음에 숨기면 만든 사람이 못 찾는다.
  const isActiveRow = (r: Row) => isPinned(r.key) || r.live.length > 0 || r.fresh;
  const activeRows = splitting ? shown.filter(isActiveRow) : shown;
  const restRows = splitting ? shown.filter((r) => !isActiveRow(r)) : [];
  if (countEl) countEl.textContent = splitting
    ? `진행 중 · ${activeRows.length}`
    : `프로젝트 · ${shown.filter((r) => r.proj).length}${mineOnly || stateFilter ? ` / ${rows.filter((r) => r.proj && !r.archived && (showDone || !r.done || r.live.length)).length}` : ''}`;
  const kids: HTMLElement[] = activeRows.map((r) => projRow(r, stateOf(r), pastOf(r), activeKey, selectedPk));
  const firstLoose = activeRows.findIndex((r) => !isPinned(r.key));
  if (firstLoose > 0 && kids[firstLoose]) kids[firstLoose].classList.add('after-pins');
  if (splitting && !activeRows.length && last.data.loadedAt) {
    kids.push(el('p', { class: 'v2-tree-note', text: '지금 도는 세션이 없어요. 아래 전체 프로젝트에서 이어서 하거나, 홈에서 새로 시키세요.' }));
  }
  if (splitting) {
    // 「전체 프로젝트」 머리 — 누르면 그 자리에서 펴진다(기억됨). 완료 프로젝트는 펴도 종전 규칙대로 숨김(맨 아래 more).
    // 카운트는 **펴면 보이는 것만** 센다 — 완료 프로젝트(수백)는 펴도 '숨긴 완료 N개 보기' 뒤에 있으므로
    //  여기 합치면 라벨(539)과 목록(205)이 어긋난다(실측). 완료는 그 버튼이 제 숫자를 말한다.
    const totalN = restRows.length;
    kids.push(el('button', {
      class: 'v2-all-h' + (allOpen ? ' open' : ''), type: 'button', 'aria-expanded': String(allOpen),
      title: allOpen ? '전체 프로젝트 접기' : '진행 중이 아닌 프로젝트까지 모두 폅니다',
      onclick: () => { allOpen = !allOpen; renderTree(); } },
      el('span', { class: 'v2-car', 'aria-hidden': 'true', text: '›' }),
      el('span', { class: 'n', text: '전체 프로젝트' }), el('span', { class: 'v2-cnt', text: String(totalN) })));
    if (allOpen) kids.push(...restRows.map((r) => projRow(r, stateOf(r), pastOf(r), activeKey, selectedPk)));
  }
  if (!kids.length) {
    kids.push(!last.data.loadedAt ? el('p', { class: 'v2-tree-note', text: '불러오는 중…' }) : !last.data.projects.length
      ? el('p', { class: 'v2-tree-note', text: '아직 프로젝트가 없어요. 가운데 입력창에 무엇이든 시키면 세션이 열리고, 프로젝트는 나중에 붙일 수 있어요.' })
      : el('div', { class: 'v2-tree-note' }, el('span', { text: '조건에 맞는 프로젝트가 없어요.' }),
        el('button', { class: 'btn-text', type: 'button', text: '필터 지우기', onclick: () => { stateFilter = null; mineOnly = false; saveFlag(MINE_KEY, false); redraw(); } })));
  }
  // 숨긴 완료 N개 — 전체 묶음이 접혀 있으면 그 안의 일이라 보이지 않는 게 맞다(펴면 맨 아래).
  if (hiddenDone && (!splitting || allOpen)) kids.push(el('button', { class: 'v2-tree-more', type: 'button', text: `숨긴 완료 프로젝트 ${hiddenDone}개 보기`, onclick: () => { showDone = true; saveFlag(DONE_KEY, true); redraw(); } }));
  // 아카이브·휴지통(#1851) — 트리 맨 아래 두 행(필터 중에도 남는다: 치워 둔 것을 찾는 길이 렌즈에 가려지면 안 된다).
  //  발치에 고정해 두었으면 여기엔 없다(render() 가 트리 밖에 세운다).
  //  #2016 — 새 셸(구역이 있는 쪽)에서는 트리 안에 세우지 않는다. 지난 세션 · 휴지통의 문은 앱 찾기다(#5568 — 그 전엔 발치 도크).
  if (!binsPinned && !hooks.section) kids.push(el('div', { class: 'v2-bins' }, ...binRows(last.data)));
  treeEl.replaceChildren(...kids);
}

// ── 지난 세션 · 휴지통 행(#1851 · 이름 교체 #3778) ───────────────────────────
//  두 행은 프로젝트 행과 같은 모양(아이콘 + 이름 + 개수)이되 **폴더가 아니다** — 누르면 오른쪽에 그 화면이 열린다
//  (#/archive: 멈춘 세션·치운 세션(＋보관한 프로젝트 칩) · #/trash: 버린 세션·삭제된 프로젝트, 되돌리기·완전 삭제).
//  오른쪽 끝 압정 = [아래 고정] — 켜면 두 행이 트리 밖 발치에 서서 스크롤과 무관하게 늘 보인다(브라우저에 기억).
function binRows(data: V2Data): HTMLElement[] {
  const me = meId();
  // 휴지통 개수 = 통째로 버린 프로젝트(각 1) + **따로** 버린 내 세션(묶음 세션은 프로젝트 안에 든 것이라 안 센다). 세션은 소유자 단위.
  //  ＋ 서버가 센 나머지(자료·지식·옛 길로 지운 프로젝트, #3778) — 배지 = 휴지통 화면 네 탭의 합.
  //  #3870 — 목록을 받기 전엔 숫자를 안 붙인다.
  const trashedN = !sideTruthReady(data) ? 0 : trashBadgeN(data.projects.filter((p) => isTrashedProj(p)).length
    + data.sessions.filter((s) => isLooseTrashedSess(s) && (s.owned || (!!me && String((s.raw && s.raw.owner) || '') === me))).length, trashExtraCounts());
  const ak = last ? last.activeKey() : '';
  const row = (key: 'archive' | 'trash', label: string, n: number, title: string): HTMLElement =>
    el('a', { class: 'v2-bin' + (ak === key ? ' on' : ''), href: '#/' + key, 'data-nav': key, title },
      glyph(key, 'v2-bin-ic'), el('span', { class: 'n', text: label }), n ? el('span', { class: 'v2-cnt', text: String(n) }) : null,
      binPinBtn());
  return [
    //  숫자는 안 붙인다 — 지난 세션은 늘 수백 건이라(실측 213) 숫자가 «해야 할 일»로 읽힌다(#3778).
    row('archive', '지난 세션', 0, '지난 세션 — 멈춘 세션과 목록에서 치운 세션. 프로젝트로 묶어 보고 그대로 이어서 열 수 있어요'),
    row('trash', '휴지통', trashedN, '휴지통 — 버린 세션·프로젝트·자료·지식을 되돌리거나 완전히 지웁니다'),
  ];
}
function binPinBtn(): HTMLElement {
  const on = binsPinned;
  return el('button', { class: 'v2-pinb v2-bin-pin' + (on ? ' on' : ''), type: 'button', 'aria-pressed': String(on),
    'aria-label': on ? '아래 고정 해제' : '아래에 고정', title: on ? '아래 고정 해제 — 목록 맨 아래로 돌아갑니다' : '아래에 고정 — 목록을 내려도 늘 보입니다',
    onclick: (e: Event) => { e.preventDefault(); e.stopPropagation(); binsPinned = !binsPinned; saveFlag(BINS_KEY, binsPinned); redraw(); } },
    sv('svg', { viewBox: '0 0 24 24', class: 'v2-pinb-ic', 'aria-hidden': 'true' },
      sv('path', { d: PIN_NEEDLE }), sv('path', { d: PIN_BODY })));
}

function projRow(r: Row, sess: Sess[], past: Sess[], activeKey: string, selectedPk: string): HTMLElement {
  const p = r.proj;
  const pk = r.key;
  // 프로젝트 없는 세션도 **작업대(캔버스)** 로 간다(#/p/0) — 옛 AI 세션 앱이 아니라(원준 2026-08-19).
  //  자투리 세션들이 그 판에 카드로 모여 거기서 바로 대화·열기가 된다.
  const href = p ? (isBuilderProjectName(p.name) ? '#/builder' : '#/p/' + p.id) : '#/p/0';   // #4632 앱빌더 프로젝트 줄은 앱빌더를 연다
  const isOn = activeKey === pk;
  // 펼침 기본값(#1719 재구성): **선택된 프로젝트만 펼침**, 나머지는 접힘 — 사용자가 편 것만 그대로.
  //  선택을 일부러 접은 건 이 페이지 수명만 기억한다(다음 방문엔 다시 펼쳐 보인다 — 선택은 늘 보이는 게 기본).
  //  ⚠ 상태 필터가 켜져 있으면 편다 — 걸러 놓고 접혀 있으면 "0개"로 보인다(찾으려고 건 필터가 감추는 꼴).
  const isSel = pk === selectedPk;
  const has = sess.length + past.length;
  const isOpen = has > 0 && (stateFilter ? true : (isSel ? !closedSelected.has(pk) : openSet.has(pk)));
  const caret = has
    ? el('button', { class: 'v2-car', type: 'button', 'aria-label': isOpen ? '접기' : '펼치기', 'aria-expanded': String(isOpen), text: '›', onclick: (e: Event) => {
      e.preventDefault(); e.stopPropagation();
      if (isSel) {
        if (isOpen) closedSelected.add(pk); else closedSelected.delete(pk);
        saveSet(SELCLOSED_KEY, closedSelected);   // 접은 결정을 새로고침 너머로 지킨다
      }
      if (isOpen) openSet.delete(pk); else openSet.add(pk);
      saveSet(OPEN_KEY, openSet); renderTree(); } })
    : el('span', { class: 'v2-car none', 'aria-hidden': 'true' });
  // '지난 세션' 묶음 — 도는 세션 아래에 접힌 한 줄. 상태 필터로 지난 상태를 골랐으면 이미 그걸 보러 온 것이니 편다.
  //  ⚠ 필터 때문에 저절로 펴지는 길은 **걸러 놓은 그 상태가 지난 세션 안에 실제로 있을 때**로 좁힌다.
  //   종전엔 '필터가 켜져 있고 도는 세션이 없으면' 이었다 — 그래서 '확인 필요'(도는 상태)로 걸러도
  //   멈춘 세션만 있는 프로젝트들의 묶음이 우수수 펼쳐졌다. 걸러 놓은 것이 그 안에 없으면 펼 이유가 없다.
  //  ★ 멈춘 것을 둘로 가른다 — 방금(24h) 멈춘 것은 도는 세션과 같은 자리에, 오래된 것만 묶음 뒤로(lib/sess-fold).
  const { now: nowRows, cold } = splitFolderRows(sess, past, Date.now());
  const pastHasFiltered = !!stateFilter && cold.some((s) => s.stateKey === stateFilter);
  const pastOpen = cold.length > 0 && (pastSet.has(pk) || (pastHasFiltered && !sess.length));
  const tipBits = p
    ? [`#${p.id} · ${p.status_category === 'done' ? '완료' : p.status_category === 'unstarted' ? '시작 전' : '진행 중'}`, r.lastWork ? '마지막 작업 ' + when(r.lastWork) : '세션 없음', r.mine ? '내 프로젝트' : (p.created_by ? `${(people[p.created_by] && people[p.created_by].display_name) || p.created_by} 만듦` : '')]
    : ['프로젝트에 붙지 않은 세션 — 이 세션들의 작업대를 엽니다'];
  // 이름은 언제나 같은 잉크색이다 — 완료·조용함은 태그·시각이 말한다(연회색 본문이 목록 절반이면 전체가 바래 보인다).
  const row = el('a', { class: 'v2-pj-row' + (isOn ? ' on' : ''), href, 'data-nav': pk, title: (p ? p.name + '\n' : '') + tipBits.filter(Boolean).join(' · ') + '\n프로젝트 화면을 엽니다' + (p ? '\n이름을 더블클릭하면 그 자리에서 고칠 수 있어요' : '') },
    caret, p && isBuilderProjectName(p.name) ? icon('builder', 'v2-pj-ic') : glyph(p ? 'proj' : 'projNone', 'v2-pj-ic'), el('span', { class: 'n', text: p ? p.name : '프로젝트 없는 세션' }),   // #4233 — 펼침은 꺾쇠가 말한다
    r.trashed ? el('span', { class: 'v2-tag', text: '휴지통', title: '휴지통에 있는 프로젝트 — 도는 세션이 있어 보입니다' }) : r.archived ? el('span', { class: 'v2-tag', text: '보관됨', title: '보관한 프로젝트 — 도는 세션이 있어 보입니다' }) : r.done ? el('span', { class: 'v2-tag', text: '완료' }) : null,
    sumEl(sess, past) || (r.lastWork ? el('span', { class: 'v2-pj-when', text: when(r.lastWork) }) : null),
    p ? newSessBtn(p.id) : null,
    p ? pinBtn(pk) : null);
  // 정리 모드에서는 이 줄이 **여는 줄이 아니라 고르는 줄**이 된다. 링크 자체는 그대로 두고(주소·새 탭 문법 보존)
  //  기본 이동만 가로챈다 — 모드를 끄면 아무 흔적 없이 원래대로 돌아온다.
  //  ⚠ 「프로젝트 없는 세션」(p 없음)은 보관할 대상이 아니라 고를 수 없다 — 체크칸도 만들지 않는다.
  if (p && tidyOn) {
    row.classList.add('v2-pick');
    if (tidySel.has(pk)) row.classList.add('sel');
    row.setAttribute('aria-selected', String(tidySel.has(pk)));
    row.insertBefore(el('span', { class: 'v2-ck', 'aria-hidden': 'true' },
      sv('svg', { viewBox: '0 0 24 24', class: 'v2-ck-ic' }, sv('path', { d: 'M5 12.5l4.5 4.5L19 7.5' }))), row.firstChild);
    row.addEventListener('click', (e: MouseEvent) => {
      if (e.metaKey || e.ctrlKey) return;          // ⌘클릭으로 새 탭에 여는 길은 남긴다
      e.preventDefault(); e.stopPropagation();
      if (tidySel.has(pk)) tidySel.delete(pk); else tidySel.add(pk);
      const on = tidySel.has(pk);
      row.classList.toggle('sel', on);
      row.setAttribute('aria-selected', String(on));
      paintTidyBar();                              // 트리는 그대로 두고 이 줄과 막대만 고친다
    });
  }
  // 우클릭 = 이 프로젝트의 조작 메뉴(#1851) — 행에 단추를 더 얹지 않는다(이미 둘이다).
  //  #3784 — 행 목록은 projectCtxRows() 한 벌(문패·홈·다른 화면의 프로젝트 자리도 같은 메뉴). 셸 배선이 표(data-ctx)로 찾는다.
  if (p) { row.dataset.ctx = 'project'; row.dataset.pid = String(p.id); }
  // 세션 줄과 같은 손짓 — 더블클릭하면 그 자리에서 이름을 고친다(문패 연필과 같은 편집).
  //  ⚠ #2579 — 이 줄은 `<a href>` 다. 더블클릭의 **두 번째 click 까지 그대로 두면 항해가 일어나고**,
  //   그 항해가 부른 loadData 응답이 사이드바를 다시 그려 방금 연 입력칸을 지운다. 그래서 두 번째 클릭
  //   (`detail >= 2`)의 기본 동작만 막는다 — 첫 클릭의 이동은 그대로다(단일 클릭 문법을 안 건드린다).
  //   ⌘/Ctrl 클릭(새 탭)은 손대지 않는다.
  if (p) row.addEventListener('click', (e: MouseEvent) => {
    if (e.detail >= 2 && !e.metaKey && !e.ctrlKey) { e.preventDefault(); e.stopPropagation(); }
  });
  if (p) row.addEventListener('dblclick', (e: MouseEvent) => { e.preventDefault(); e.stopPropagation(); beginRenameProject(pk, p); });
  const head = nowRows.slice(0, MAX_SESS);
  const coldHead = cold.slice(0, MAX_SESS);
  const list = has ? el('div', { class: 'v2-ss-list', role: 'group', hidden: !isOpen },
    ...head.map((s) => sessRow(s, activeKey, sessText(s, p ? p.name : ''), !isLive(s))),
    nowRows.length > MAX_SESS ? el('a', { class: 'v2-ss-more', href, text: `외 ${nowRows.length - MAX_SESS}개` }) : null,
    cold.length ? pastHead2(pk, cold.length, pastOpen) : null,
    ...(pastOpen ? coldHead.map((s) => sessRow(s, activeKey, sessText(s, p ? p.name : ''), true)) : []),
    pastOpen && cold.length > MAX_SESS ? el('a', { class: 'v2-ss-more', href, text: `외 ${cold.length - MAX_SESS}개` }) : null) : null;
  return el('div', { class: 'v2-pj' + (isOpen ? ' open' : ''), role: 'treeitem', 'aria-expanded': has ? String(isOpen) : null }, row, list);
}

// '지난 세션 n' — 멈춘 세션을 **한 줄로 접어** 둔다. 펴면 그 자리에 그대로 나온다(사라지지 않는다, #1808).
//  도는 세션과 같은 레일·같은 들여쓰기 — 위계가 아니라 묶음이라는 뜻이다.
function pastHead2(pk: string, n: number, open: boolean): HTMLElement {
  return el('button', {
    class: 'v2-ss-past' + (open ? ' open' : ''), type: 'button', 'aria-expanded': String(open),
    title: open ? '지난 세션 접기' : `멈춘 세션 ${n}개 — 열면 그때 대화를 이어서 계속할 수 있어요`,
    onclick: (e: Event) => {
      e.preventDefault(); e.stopPropagation();
      if (pastSet.has(pk)) pastSet.delete(pk); else pastSet.add(pk);
      renderTree();   // 저장하지 않는다 — 이 페이지 동안만 편 채로 둔다
    } },
    el('span', { class: 'v2-car', 'aria-hidden': 'true', text: '›' }),
    el('span', { class: 'n', text: '지난 세션' }), el('span', { class: 'v2-cnt', text: String(n) }));
}

// ＋ 새 세션 — 프로젝트 이름 줄에 손을 얹으면 나타난다(원준 2026-08-20).
//  종전엔 새 세션을 열려면 **먼저 그 프로젝트로 들어가** 문패의 [＋ 세션]을 눌러야 했다. 목록에서 곧장 시작하는 길을
//  하나 더 둔다 — 누르면 그 프로젝트 화면이 '새 세션 자리'로 열린다(들어가서 누르는 것과 같은 자리로 간다).
//  자리는 늘 차지하고 보이기만 토글한다(핀과 같은 규칙 — 나타나며 행을 밀면 목록 전체가 흔들린다).
function newSessBtn(projectId: number): HTMLElement {
  return el('button', {
    class: 'v2-newb', type: 'button', 'aria-label': '이 프로젝트에서 새 세션 열기',
    title: '새 세션 — 이 프로젝트에 붙은 AI 세션을 엽니다',
    onclick: (e: Event) => { e.preventDefault(); e.stopPropagation(); hooks.onNewSession?.(projectId); } },
    //  #4233(원준 2026-10-04): 새 세션 = 말풍선과 더하기. 다른 것을 만드는 ＋ 와 그림을 나눈다.
    sv('svg', { viewBox: '0 0 24 24', class: 'v2-newb-ic', 'aria-hidden': 'true' }, sv('path', { d: iconPath('sessNew') })));
}

// 고정 단추 — 자리는 늘 차지한다(눌러야 보이는 것이 나타나며 행을 밀면 목록 전체가 흔들린다).
//  고정된 것은 늘 보이고, 아닌 것은 그 행에 손을 얹었을 때만 보인다.
/** 앱 인스턴스 고정 — 사람이 고른 것만 맨 위로. 자동으로 뭘 올려 두지 않는다(#1954). */
export function isAppPinned(key: string): boolean { return appPinned.has(key); }
/** 고정된 키 전부 — 셸이 **끝난 세션도 고정돼 있으면 행을 세우는** 데 쓴다(원준 2026-08-27: 지난 세션이 되면 핀이 빠져 보였다). */
export function appPinnedKeys(): string[] { return [...appPinned]; }

/**
 * 복원으로 세션 id 가 바뀌었다 — 그 세션에 걸어 둔 핀을 **새 id 로 옮긴다**(#2402).
 *
 * 왜 필요한가(원준 신고 2026-08-28: "핀 해 둔 것도 다시 사라졌다. 반복된다"):
 *  핀은 서버에 없고 이 브라우저의 localStorage 에만 있는데, 키가 **박스 id**(`sess:<id>`)다. 그런데 박스 id 는
 *  복원 한 번에 바뀐다(옛 행은 superseded_by 이정표가 되고 목록에서 빠진다, #2231). 그래서 핀은 지워진 적이
 *  없는데도 **가리킬 행이 사라져** 사람 눈엔 핀이 풀린 것으로 보였다. 수명이 짧은 id 를 키로 쓰면
 *  그 id 가 바뀔 때 **따라가는 길**이 반드시 있어야 한다(session-tab-name-frozen-to-box-id 의 그 교훈).
 *
 * @returns 실제로 옮겼나(핀이 안 걸려 있던 세션이면 false — 호출부가 다시 그릴지 판단한다).
 */
export function movePinnedSession(oldId: string, newId: string): boolean {
  const { keys, moved } = migratePinKeys(appPinned, oldId, newId);
  if (!moved) return false;   // 못 옮기는 경우엔 저장도 안 한다(규칙은 pin-migrate.ts)
  appPinned = new Set(keys);
  saveSet(APP_PIN_STORE, appPinned);
  return true;
}

/** 문패 카드가 쓰는 사람 지도 — side.ts 가 이미 한 번 당겨 둔 것을 레일도 함께 쓴다(두 번 당기지 않는다). */
export function sidePeople(): Record<string, any> { return people; }
function toggleAppPin(key: string, ev?: Event): void {
  if (appPinned.has(key)) appPinned.delete(key); else appPinned.add(key);
  saveSet(APP_PIN_STORE, appPinned);
  //  #6650 — 방금 꽂은 줄은 보여야 한다. 프로젝트별 축에서 그 줄이 설 「고정」 조각 카드를 사람이 예전에 접어 두었으면,
  //   꽂는 순간 줄이 접힌 카드 안으로 사라진다(격리 리뷰 2026-12-21). 꽂을 때 그 카드의 접힘을 푼다 — 푸는 쪽은 건드리지 않는다.
  if (appPinned.has(key)) {
    const pid = Number((hooks.instances?.() || []).find((r) => r.id === key)?.project?.id) || 0;
    if (pid && grpClosed.delete(PIN_CARD + 'p:' + pid)) saveSet(GRPCLOSED_STORE, grpClosed);
  }
  hooks.onPinChanged?.();
  //  자리 이동은 **포인터로 압정을 눌렀을 때만** 보여 준다(Emil 안 04). 키보드(Enter · Space 의 click 은 detail 0) ·
  //   사건 없이 부른 자리 · 움직임 줄이기는 지금처럼 바로 다시 그린다.
  const byPointer = !!ev && (ev as MouseEvent).detail > 0;
  if (byPointer && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) flipList(redraw, key);
  else redraw();
}

function pinBtn(pk: string, offTip = '위에 고정 — 맨 위로 올려 둡니다'): HTMLElement {
  const on = isPinned(pk);
  return el('button', { class: 'v2-pinb' + (on ? ' on' : ''), type: 'button', 'aria-pressed': String(on),
    'aria-label': on ? '고정 해제' : '위에 고정', title: on ? '고정 해제' : offTip,
    onclick: (e: Event) => { e.preventDefault(); e.stopPropagation(); togglePin(pk); } },
    sv('svg', { viewBox: '0 0 24 24', class: 'v2-pinb-ic', 'aria-hidden': 'true' },
      sv('path', { d: PIN_NEEDLE }), sv('path', { d: PIN_BODY })));
}

// 프로젝트 행 오른쪽 — 숫자를 늘어놓지 않는다. **볼 일이 있는 것만**: 확인 필요(호박)·작업 중(파랑).
//  그 밖의 살아 있는 세션은 개수 하나(회색). 상태별 전체 분포는 [필터] 팝오버가 보여 준다.
function sumEl(sess: Sess[], past: Sess[] = []): HTMLElement | null {
  const part = (n: number, cls: string, label: string) => (n ? el('span', { class: 'v2-sum ' + cls, title: `${label} ${n}` }, el('span', { class: 'v2-dot ' + cls, 'aria-hidden': 'true' }), String(n)) : null);
  // 도는 게 하나도 없는 프로젝트 — 오른쪽 자리를 '지난 세션 n'이 받는다(#1808). 종전엔 시각만 떠서 **이어서 할 게
  //  있다는 사실 자체가 화면에 없었다**. 도는 세션이 있으면 종전 그대로(급한 것만) — 숫자를 늘어놓지 않는다.
  //  #4783 — 꺼진 세션도 시스템이 끄며 답할 질문을 남겼거나 고장으로 끝났으면(views.ts stopDot) 접힌 프로젝트 줄에서 그 사실을 말한다.
  const att = { wait: 0, err: 0 };
  for (const s of past) { if (s.stopDot === 'waiting') att.wait++; else if (s.stopDot === 'error') att.err++; }
  if (!sess.length) {
    if (att.wait || att.err) return el('span', { class: 'v2-sums', 'aria-label': `확인할 세션 ${att.wait + att.err}` }, part(att.wait, 'wait', '확인 필요'), part(att.err, 'err', '오류'));
    return past.length ? el('span', { class: 'v2-sums', 'aria-label': `지난 세션 ${past.length}` }, part(past.length, 'past', '지난 세션')) : null;
  }
  const c = { wait: att.wait, busy: 0, rest: 0 };
  for (const s of sess) { if (s.stateKey === 'waiting') c.wait++; else if (s.stateKey === 'busy') c.busy++; else c.rest++; }
  return el('span', { class: 'v2-sums', 'aria-label': `세션 ${sess.length}` }, part(c.wait, 'wait', '확인 필요'), part(att.err, 'err', '오류'), part(c.busy, 'busy', '작업 중'),
    (!c.wait && !att.err && !c.busy && c.rest) ? el('span', { class: 'v2-sum idle', title: `살아 있는 세션 ${c.rest}` }, String(c.rest)) : null);
}

// 세션 행 — 상태점 · 세션을 실제로 구분해 주는 글(sessText) · 남의 세션이면 소유자 얼굴 · 상태어.
function sessRow(s: Sess, activeKey: string, text: { main: string; sub: string }, pastRow = false): HTMLElement {
  const st = SESS_STATES[s.stateKey];
  //  ★ 점은 «나를 기다리는 것» 셋만 그린다(#3778 2판) — 종전엔 오프라인이 지난 세션과 **같은 빈 고리**였다.
  //   「몸이 있나」는 아래 .past 톤과 오른쪽 시각이 말한다. 어휘 전체는 [필터] 팝오버가 그대로 들고 있다.
  //  #4783 — 꺼진 세션은 **누가 끝냈나** 로 그린다(views.ts stopDot·stopPast): 시스템이 껐거나 고장이면 그 점이 서고 흐리지 않는다.
  const cls = rowDotCls(pastRow && s.stopDot ? s.stopDot : s.stateKey);
  const dimRow = pastRow && s.stopPast !== false;
  const raw = s.raw || {};
  const owner = ownerName(s);
  // 프로젝트명 반복을 걷어낸 뒤의 이름·'지금 하는 일'(하네스 pane 제목 = 클래식 카드의 💬 줄).
  //  끝난 세션은 트리에 없으니 '마지막으로 하던 일'로 읽어도 틀리지 않는다.
  const main = text.main;
  const sub = text.sub;
  const work = sessWork(s);
  const tip = [s.label, sub || (work !== s.label ? work : ''), `${st ? st.label : s.stateLabel}${s.lastSeen ? ' · ' + when(s.lastSeen) : ''}`, s.owned ? '내 세션' : `${owner}의 세션`, raw.harness ? String(raw.harness) : '', s.node ? '노드 ' + s.node : ''].filter(Boolean).join('\n');
  // 이름 자리 — 더블클릭하면 그 자리에서 고친다(원준 2026-08-20). 고친 이름은 서버로 가고 탭·대화창까지 따라온다.
  const nameEl = el('span', { class: 't', text: main });
  //  #3784 — 우클릭 메뉴는 표(data-ctx)로 붙는다(셸 배선 ctx-registry 가 위로 올라가며 찾는다). 행마다 리스너를 달지 않는다.
  const row = el('a', { class: 'v2-ss-row' + (activeKey === 's:' + s.id ? ' on' : '') + (s.owned ? '' : ' other') + (dimRow ? ' past' : ''), href: '#/s/' + encodeURIComponent(s.id), 'data-nav': 's:' + s.id, 'data-ctx': 'session', 'data-sid': s.id, title: tip + (pastRow ? '\n열면 그때 대화를 읽고 [이어서 대화하기]로 계속할 수 있어요' : '\n세션 대화를 엽니다\n이름을 더블클릭하면 그 자리에서 고칠 수 있어요'), role: 'treeitem' },
    el('span', { class: 'v2-dot ' + cls, 'aria-hidden': 'true' }),
    el('span', { class: 'v2-ss-main' }, nameEl),
    isMine(s) ? null : personFace(String(raw.owner || ''), 'v2-ss-face', owner),
    // 오른쪽 끝은 **한 자리**로 고정한다 — 상태어를 조건부로 넣으면 행마다 길이가 달라 목록이 들쭉날쭉해진다(상민님 2026-08-18).
    //  상태는 왼쪽 점이, 개수는 프로젝트 행이 말한다. 여기는 '누르면 대화로 간다'는 표식만(hover 때 보인다).
    //  ⚠ 지난 세션 묶음은 그 한 자리를 **'언제'**가 받는다 — 멈춘 것들을 고르는 축은 시간이고(어제 것인가 3주 전 것인가),
    //   묶음 안 모든 행이 똑같이 시각을 가지므로 '행마다 길이가 달라진다'는 그 규칙의 사유엔 걸리지 않는다.
    //  ⚠ 돌고 있는 세션의 그 자리엔 **보관(×) 하나만** 둔다 — 종전엔 장식용 말풍선(누르면 대화로 간다)이 ×
    //   바로 옆에 같이 떠서, 뜻 없는 아이콘이 조작 단추와 섞여 보였다(상민님 2026-08-19).
    pastRow ? el('span', { class: 'w', text: when(s.lastSeen) }) : null,
    // 보관(×) — **도는 세션에만**(지난 세션은 이미 거기 있다), **내 세션에만**(서버도 소유자만 허용).
    //  자리는 늘 차지한다(hover 때만 보인다) — 나타나며 행을 밀면 목록이 흔들린다(압정과 같은 규약).
    //  지난 세션의 그 자리엔 **휴지통**(#1851) — 도는 세션 → × → 지난 세션 → 휴지통 → (휴지통 안에서) 완전 삭제의 사슬.
    !pastRow && isMine(s) ? dismissBtn(s) : pastRow && isMine(s) ? trashBtn(s) : null);
  if (isMine(s)) row.addEventListener('dblclick', (e: MouseEvent) => { e.preventDefault(); e.stopPropagation(); beginRename(nameEl, s); });
  return row;
}

// ── 이름 인라인 편집 — 세션 줄과 프로젝트 줄이 **같은 편집기**를 쓴다(원준 2026-08-24) ──────
//  ⚠ 세션은 이름 자리에 그려진 글(main)이 **원래 이름이 아닐 수 있다** — sessText 가 프로젝트명 되풀이를 걷어내고
//   pane 제목·첫 지시를 그 자리에 올리기 때문이다(#1808). 그래서 편집칸의 초기값은 화면 글이 아니라
//   **진짜 이름**(세션 s.label · 프로젝트 p.name)이다. 그리지 않은 것을 고치게 하면 사용자는 자기가 안 쓴 글을 지우게 된다.
//  열려 있는 입력칸은 모듈 머리의 `renaming`(lib/edit-hold)이 쥔다 — 저절로 도는 붓은 renaming.skip() 을 먼저 묻는다.
function inlineRename(nameEl: HTMLElement, cfg: { value: string; label: string; save: (next: string) => Promise<void> }): void {
  if (renaming.alive()) return;
  const shown = nameEl.textContent || '';
  //  ⚠ **브라우저·확장의 자동완성을 끈다**(원준 2026-09-09: "수정할 때 오른쪽에 이런 사람 모양이 나오는데 이건 도대체 왜").
  //   `aria-label` 이 「프로젝트 이름」·「세션 이름」 이라 브라우저가 **연락처 칸**으로 넘겨짚고 인물 아이콘 + ⌄ 를
  //   칸 안에 그려 넣는다. 비밀번호 관리자 확장도 같은 자리에 제 아이콘을 얹는다. 여긴 이름을 **고치는** 자리이지
  //   사람을 **고르는** 자리가 아니므로 넷 다 끈다 — `data-*` 는 1Password·LastPass·Bitwarden 이 각자 읽는 표식이다.
  const input = el('input', { class: 'v2-ss-edit', type: 'text', value: cfg.value || shown, 'aria-label': cfg.label,
    autocomplete: 'off', autocorrect: 'off', autocapitalize: 'off', spellcheck: 'false',
    'data-1p-ignore': 'true', 'data-lpignore': 'true', 'data-bwignore': 'true' }) as HTMLInputElement;
  nameEl.replaceChildren(input);
  renaming.begin(input);
  input.focus(); input.select();
  let done = false;
  //  끝나면 건너뛴 그리기를 갚는다 — 저장 경로는 셸이 새 이름으로 다시 그려(render → paid) 대개 갚을 게 없다.
  const finish = async (save: boolean): Promise<void> => {
    if (done) return; done = true;
    const next = input.value.trim();
    if (!save || !next || next === cfg.value) { nameEl.replaceChildren(document.createTextNode(shown)); renaming.end(input, redraw); return; }
    nameEl.replaceChildren(document.createTextNode(next));
    try { await cfg.save(next); }
    catch (e: any) { toast((e && e.message) || '이름을 바꾸지 못했습니다', true); nameEl.replaceChildren(document.createTextNode(shown)); }
    renaming.end(input, redraw);
  };
  input.addEventListener('keydown', (e: KeyboardEvent) => {
    e.stopPropagation();                                   // '/' 검색 단축키·Esc 사이드바 핸들러가 가로채지 않게
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); void finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); void finish(false); }
  });
  input.addEventListener('blur', () => { void finish(true); });
  input.addEventListener('click', (e: MouseEvent) => { e.preventDefault(); e.stopPropagation(); });   // 편집 중 클릭이 행 이동으로 새지 않게
}
function beginRename(nameEl: HTMLElement, s: Sess): void {
  inlineRename(nameEl, { value: String(s.label || nameEl.textContent || ''), label: '세션 이름', save: async (next) => { await hooks.onRenameSession?.(s.id, next); } });
}
/** 프로젝트 줄 더블클릭 — 첫 클릭이 그 프로젝트로 **이동시키며 트리를 다시 그리므로**, 잡아 둔 노드가 아니라
 *  지금 화면에 서 있는 그 줄을 다시 찾아 연다(옛 노드에 열면 아무 일도 안 일어난 것처럼 보인다). */
function beginRenameProject(pk: string, p: Proj): void {
  const nameEl = document.querySelector<HTMLElement>('.v2-pj-row[data-nav="' + pk + '"] .n');
  if (!nameEl) return;
  inlineRename(nameEl, { value: String(p.name || ''), label: '프로젝트 이름', save: async (next) => { await hooks.onRenameProject?.(Number(p.id), next); } });
}

// ── 치움(×) — 세션을 **내 목록에서** 치운다(#3857) ──────────────────────────────
//  종전 이 자리는 «보관(지난 세션으로)» = DELETE …?reclaim=1 로 박스를 실제로 내렸다. 실행 축은 이제 정책만 다룬다
//  (회수 idle 정책 · /exit) — 사람이 누르는 × 는 보임 축이고, 세션은 그대로 돈다. 치운 세션은 [지난 세션] 화면에서
//  되돌리거나, 다시 열면 목록에 돌아온다. 실체는 셸(main.ts closeSideRow → dismissSessionRow)이 한다.
const DISMISS_TIP = '목록에서 치우기 — 세션은 그대로 돌고, [지난 세션] 화면에서 다시 열거나 되돌릴 수 있어요';
function dismissBtn(s: Sess): HTMLElement {
  const btn = el('button', {
    class: 'v2-ss-x', type: 'button', 'aria-label': s.label + ' 목록에서 치우기', title: DISMISS_TIP,
  }, sv('svg', { viewBox: '0 0 24 24', class: 'v2-ss-x-ic', 'aria-hidden': 'true' }, sv('path', { d: 'M6 6l12 12M18 6L6 18' })));
  btn.addEventListener('click', (e: MouseEvent) => {
    e.preventDefault(); e.stopPropagation();
    hooks.onCloseInstance?.('sess:' + s.id);
  });
  return btn;
}


// ── 휴지통으로(#1851) — 지난 세션 행의 오른쪽 끝. 잃는 것은 없다(표식만) — 창은 '휴지통으로 보낸다'고 말한다(완전 삭제 창과 다르다). ──
function trashBtn(s: Sess): HTMLElement {
  const btn = el('button', {
    class: 'v2-ss-x v2-ss-trash', type: 'button', 'aria-label': s.label + ' 휴지통으로',
    title: '휴지통으로 보내기 — 목록에서 빠지고, 휴지통에서 되돌리거나 완전히 지울 수 있어요',
  }, sv('svg', { viewBox: '0 0 24 24', class: 'v2-ss-x-ic', 'aria-hidden': 'true' },
    sv('path', { d: ICONS.trash })));
  btn.addEventListener('click', (e: MouseEvent) => { e.preventDefault(); e.stopPropagation(); void doTrash(s); });
  return btn;
}

/**
 * 완료(#3870, 원준 2026-10-05 «완료돼서 지난 세션으로 보내는 그런 느낌이 드는 버튼» · «태스크도 완료 처리») — 줄의 ✓ 와 우클릭 메뉴.
 *  · 목록에서 내린다 — 종전 × 와 같은 길(hooks.onCloseInstance → 치움). 세션 · 박스는 건드리지 않는다(#3857).
 *  · 그 세션의 태스크를 끝낸다(세션 = 태스크 #4084). 태스크가 없는 세션(프로젝트 밖 · 이름 전)은 내리기만 한다.
 *  내리기는 누르는 즉시 보이고(낙관 반영), 태스크는 뒤에서 간다 — 못 끝냈으면 그 사실만 말한다(줄을 되세우지 않는다: 내린 것은 됐다).
 */
function doDone(s: Sess): void {
  hooks.onCloseInstance?.('sess:' + s.id);
  void completeSessionTask(s.id).then(
    (had) => { toast(had ? '완료했어요 — 태스크를 끝내고 목록에서 내렸어요' : '목록에서 내렸어요 — 「지난 세션」 에서 다시 열 수 있어요'); },
    (e: any) => { toast('목록에서는 내렸지만 태스크를 완료 처리하지 못했어요 — ' + ((e && e.message) || '다시 시도해 주세요'), true); });
}

async function doTrash(s: Sess): Promise<void> {
  const name = sessText(s, '').main || s.label || s.id;
  //  도는 세션이면 **멈춘다는 것을 늘 묻는다**(#3870 — «다음부터 묻지 않기» 가 안 듣는 창). 끝난 세션은 종전 창 그대로.
  const live = isLive(s);
  if (!await (live ? confirmSessionTrashLive({ title: `「${name}」${eulReul(name)} 멈추고 휴지통으로 보낼까요?` })
    : confirmSessionTrash({ title: `「${name}」${eulReul(name)} 휴지통으로 보낼까요?` }))) return;
  try {
    let r = await sessionTrashOp('trash', sessionNames(s), live ? { stopLive: true } : {});
    //  화면은 끝난 줄로 알았는데 서버는 돈다고 한다(목록이 한 박자 늦다 · 방금 되살아났다) — «먼저 지난 세션으로» 라는 옛 안내로
    //   돌려보내지 않고, 그 자리에서 멈출지 묻고 다시 보낸다.
    if (!live && !r.done.length && r.skipped.some((x) => /돌고 있는/.test(x.why || ''))) {
      if (!await confirmSessionTrashLive({ title: `「${name}」${eulReul(name)} 멈추고 휴지통으로 보낼까요?` })) return;
      r = await sessionTrashOp('trash', sessionNames(s), { stopLive: true });
    }
    if (r.skipped.length && !r.done.length) { toast(r.skipped[0].why || '휴지통으로 보내지 못했습니다', true); return; }
    toast('휴지통으로 보냈어요 — 휴지통에서 되돌릴 수 있어요');
    hooks.onArchived?.();
  } catch (e: any) { toast((e && e.message) || '휴지통으로 보내지 못했습니다', true); }
}

// ── 우클릭 메뉴 행(#3784) — 사이드바 밖(홈·확인할 것·문패·곁칸 세션 목록)에서도 **같은 메뉴**가 뜨도록 한 벌로 export ──
//  여기 두는 이유: 치움·휴지통·고정·이름 편집의 실체(hooks.onCloseInstance·doTrash·togglePin·inlineRename)가 이 파일에 산다.
//  항해(열기·새 탭)는 셸(ctx-shell.ts)이 앞에 붙인다 — 이 함수는 **그 세션·프로젝트에 대한 조작**만 만든다.
/** 세션 하나의 조작 행. nameEl 이 있으면(사이드바 행) 그 자리에서 이름을 고치고, 없으면 작은 입력창으로 묻는다. */
export function sessionCtxRows(s: Sess, o: { nameEl?: HTMLElement | null; projectName?: string } = {}): CtxRow[] {
  const rows: CtxRow[] = [];
  const mine = isMine(s);
  const live = isLive(s);
  const pk = 's:' + s.id;
  const name = sessText(s, o.projectName || '').main || s.label || s.id;
  if (mine) rows.push({ label: '이름 바꾸기', icon: 'pen', hint: '더블클릭', run: () => {
    if (o.nameEl && o.nameEl.isConnected) { beginRename(o.nameEl, s); return; }
    const next = window.prompt('세션 이름', s.label || '');
    if (next != null && next.trim() && next.trim() !== s.label) void hooks.onRenameSession?.(s.id, next.trim());
  } });
  rows.push({ label: isPinned(pk) ? '고정 해제' : '위에 고정', icon: 'pin', checked: isPinned(pk) || undefined, run: () => togglePin(pk) });
  if (s.projectId && Number(s.projectId) > 0) rows.push({ label: '같은 프로젝트에 새 세션', icon: 'sessNew', run: () => hooks.onNewSession?.(Number(s.projectId)) });
  //  #3857 — 사람이 고르는 동사는 보임 축뿐이다: 치움(어느 세션이든) · 휴지통(지난 세션). «지난 세션으로 보내기»(회수)는 걷었다.
  //  #3870(원준 2026-10-05) — 그 치움이 «완료» 가 됐다(목록에서 내리고 태스크를 끝낸다 — doDone). 휴지통은 도는 세션에도 연다:
  //   잘못 만든 세션을 완료를 거치지 않고 버릴 길이 있어야 한다(멈춘다는 것은 doTrash 가 묻는다).
  if (mine && !isTrashedSess(s)) rows.push({ sep: true, label: '' }, { label: '완료 — 목록에서 내리기', icon: 'check', hint: '태스크도 완료', run: () => doDone(s) });
  if (mine && !isTrashedSess(s)) rows.push({ label: live ? '멈추고 휴지통으로 보내기' : '휴지통으로 보내기', icon: 'trash', danger: true, run: () => void doTrash(s) });
  void name;
  return rows;
}
/** 프로젝트 하나의 조작 행 — 사이드바 행의 우클릭 메뉴가 종전에 인라인으로 만들던 그 목록. */
export function projectCtxRows(p: Proj): CtxRow[] {
  const pk = 'p:' + p.id;
  const all = last ? last.data.sessions.filter((x) => Number(x.projectId) === p.id && !isTrashedSess(x)) : [];
  const liveMine = all.filter((x) => isLive(x) && isMine(x)).length;
  const archived = isArchivedProj(p);
  return [
    { label: '새 세션', icon: 'sessNew', run: () => hooks.onNewSession?.(p.id) },
    { label: '이름 바꾸기', icon: 'pen', hint: '더블클릭', run: () => {
      const nameEl = document.querySelector<HTMLElement>('.v2-pj-row[data-nav="' + pk + '"] .n');
      if (nameEl) { beginRenameProject(pk, p); return; }
      const next = window.prompt('프로젝트 이름', p.name || '');
      if (next != null && next.trim() && next.trim() !== p.name) void hooks.onRenameProject?.(p.id, next.trim());
    } },
    { label: isPinned(pk) ? '고정 해제' : '위에 고정', icon: 'pin', checked: isPinned(pk) || undefined, run: () => togglePin(pk) },
    { sep: true, label: '' },
    archived
      ? { label: '보관 해제 — 원래 자리로', icon: 'archive', run: () => void setArchived(p, false, 0) }
      : { label: '보관하기', icon: 'archive', run: () => void setArchived(p, true, liveMine) },
    // 삭제 = 휴지통으로(#1851 원준 2026-08-24). 메뉴의 맨 아래·위험색 — 파일 탐색기·노션과 같은 자리.
    { sep: true, label: '' },
    { label: '휴지통으로 보내기', icon: 'trash', danger: true, run: () => void trashProject(p) },
  ];
}
/** 사이드바 목록의 행 하나(앱 인스턴스)를 id 로 — 우클릭 메뉴가 그 행의 뜻(닫기·고정)을 그대로 쓰기 위해. */
export function sideInstanceById(id: string): SideInstance | null {
  const list = hooks.instances?.() || [];
  return list.find((i) => i.id === id) || null;
}
export function toggleInstancePin(id: string): void { toggleAppPin(id); }
export function isInstancePinned(id: string): boolean { return appPinned.has(id); }

// ── 프로젝트 휴지통(#1851, 원준 2026-08-24) — 폴더를 버리듯: 프로젝트 + 그 아래 내 세션(도는 것은 멈춰서)이 **한 묶음**으로 휴지통에.
//  서버(project_trash_v6)가 세션을 멈추고 묶음 표식을 달고 프로젝트를 표시한다. 남의 도는 세션이 있으면 서버가 409 로 막는다 —
//  확인창이 그 사실을 미리 말한다(눌러 보고 실패하지 않게). 끝나면 휴지통 화면으로(어디로 갔는지 보이게).
export async function trashProject(p: Proj, r?: { live: Sess[]; past: Sess[] }): Promise<void> {
  const all = last ? last.data.sessions.filter((s) => Number(s.projectId) === p.id && !isTrashedSess(s)) : [];
  const mine = all.filter(isMine);
  const liveMine = mine.filter(isLive).length;
  const othersLive = all.filter((s) => isLive(s) && !isMine(s)).length;
  void r;
  if (!await confirmProjectTrash({ name: p.name, sessN: mine.length, liveN: liveMine, othersLive })) return;
  if (othersLive > 0) return;   // 확인창이 이미 '지금은 안 된다'고 말했다 — 서버 409 를 굳이 맞지 않는다
  try {
    const res: any = await api('/api/ui/v6/projects/' + p.id + '/trash', { method: 'POST', body: JSON.stringify({ trashed: true }) });
    const sk = Array.isArray(res?.sessions?.skipped) ? res.sessions.skipped : [];
    toast('휴지통으로 보냈어요 — 휴지통에서 [복원]하면 세션까지 함께 돌아와요' + (sk.length ? ` (세션 ${sk.length}개는 건너뜀 — ${sk[0].why})` : ''));
    hooks.onArchived?.();
    location.hash = '#/trash';
  } catch (e: any) { toast((e && e.message) || '휴지통으로 보내지 못했습니다', true); }
}

// ── 프로젝트 아카이브(#1851) — 통째로 보관. 내 도는 세션은 먼저 멈춘다(지난 세션으로). 남의 세션은 건드릴 수 없어 그대로 두고,
//  그런 프로젝트는 트리에 '보관됨' 태그를 달고 남는다(renderTree 의 예외). 끝나면 아카이브 화면으로 데려간다(어디로 갔는지 보이게).
async function setArchived(p: Proj, archived: boolean, myLiveN: number): Promise<void> {
  if (archived && !await confirmProjectArchive({ name: p.name, liveN: myLiveN })) return;
  try {
    if (archived && last) {
      const mine = last.data.sessions.filter((s) => Number(s.projectId) === p.id && isLive(s) && isMine(s));
      for (const s of mine) {
        const q = '?reclaim=1' + (s.node ? '&node=' + encodeURIComponent(s.node) : '');
        try { await api('/api/ui/terminal/sessions/' + encodeURIComponent(s.id) + q, { method: 'DELETE' }); }
        catch (e: any) { toast(`「${sessText(s, p.name).main}」을(를) 멈추지 못했어요 — ${(e && e.message) || e}`, true); }
      }
    }
    await api('/api/ui/v6/projects/' + p.id + '/archive', { method: 'POST', body: JSON.stringify({ archived }) });
    toast(archived ? '아카이브로 보냈어요 — 사이드바 아래 [아카이브]에서 볼 수 있어요' : '보관을 해제했어요 — 원래 자리로 돌아왔어요');
    hooks.onArchived?.();
    if (archived) location.hash = '#/archive';
  } catch (e: any) { toast((e && e.message) || (archived ? '아카이브로 보내지 못했습니다' : '보관을 해제하지 못했습니다'), true); }
}

