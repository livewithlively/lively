// app.ts — 가져오기(#6065 · 2026-12-10 원준 «외부 앱 연결을 격상 · 이름도 바꾸고 · 온보딩 퍼널은 그 페이지와 같게»).
//
//  한 페이지다. 처음 온 사람도 평소의 사람도 **같은 화면**을 본다 — 처음 온 사람에게는 맨 위에 띠 하나(처음 설정)가 더 설 뿐이다.
//   · AI 칸 — 쓰는 AI 계정으로 로그인(앱 가져오기와 지식 정리를 이 AI 가 한다). 연결된 AI 가 없으면 «먼저» 표시.
//   · 파일 칸 — 끌어 놓기 · 파일 고르기 · 폴더째 올리기(한 번). 데스크톱 앱이면 따로 선 «자동으로 가져올 폴더» 줄(정해 둔 폴더의 새 파일 · 고친 파일을 앱이 켜져 있는 동안 저절로).
//   · 쓰던 앱 — 칸마다 체크. 여러 개를 골라 아래 띠의 [N개 한 번에 가져오기]. 코드 저장소 · 데이터베이스도 같은 칸 모양.
//  ★ 목록은 접히지 않는다(2026-12-10 원준 «뭐 하나 누르면 외부앱 목록이 싹 다 사이드바로 넘어가는데 … 완전 맘에 안 든다»):
//   · 가져오는 중 — 페이지 **위에 덮는 창**(왼쪽 지금 할 일 · 차례, 오른쪽 AI 가 조작하는 브라우저). [작게 보기] 면 페이지 맨 위 한 줄로 접힌다.
//     세션 화면(대화)은 숨겨 두고 [문제가 있어요] 를 누를 때만 왼쪽에 연다(회의 «터미널은 숨기고 진행만 · 문제가 있으면 AI 와 대화»).
//   · 상세(연결된 앱 · 코드 저장소 · 데이터베이스 등록) — 오른쪽에서 **열리는 칸**. 목록은 그대로 뒤에 있다.
//  상태는 칸마다 산다 — 연결 전(체크칸) · AI 가 하는 중 · 내 차례 · 연결됨 · 손볼 것. 처음 설정 띠의 체크 셋도 이 상태에서 센다(따로 진행 값을 들지 않는다).
//
//  연결은 세션이 한다(2026-12-08): 고른 칸을 **하나씩** 같은 연결 세션에 맡긴다(차례 · 자료 정리 승인이 앞선다 — 판정은 hub-model.ts).
//   세션 · 브라우저를 세우는 일은 셸이 준다(opts.drive). 없으면(브라우저로 연 웹) 고른 칸은 [앱에서 가져오기] 로 데스크톱 앱에 넘긴다 —
//   lively://open?ws=<워크스페이스>&take=<앱,앱> 이 앱을 열고 #/connect?take=… 로 와서 곧바로 시작한다(opts.take).
//  여는 것은 새로 만들지 않았다 — 세션 화면 · 웹 칸(drive) · 앱 상세(renderConnectApp) · 코드와 데이터(renderConnectData) · AI 줄(mountAiList)을 그대로 부른다.
//
//  ── 지식 만들기(상민) 자리 ──
//   registerHubAction(fn) — 앱 · 데이터 · 코드 칸마다 불려서 단추(또는 null)를 돌려준다. 돌려준 노드는 그 칸 아래에 붙는다.
import {
  AI_BRAND, AI_LOGIN_PHASE, AI_LOGO, type AiAccountRow, type AiLoginNext, type AiLoginPhaseDetail, aiLoginShape, aiObj, aiRowOn, api, apiUrl, type Ask, type AutoFolder,
  autoFolders, backPlace, bgUploadFiles, bgUploadLeaveOnce, bgUploadOnChange, bgUploadState, type CentralLogin, clearWelcomeDeferred, desktopDownloader, deviceStore,
  appPropertiesButton, type HandoffReason, handoffReasonOf, handoffWhyText, hasScope, HEADLESS_INLINE, headlessLoginPanel, hubUploadAdd, hubUploadLine, hubUploadLoad, hubUploadNow, hubUploadOnChange,
  type ImportLoginTarget, isAuthPage, isLoginFlowAi, laterUpload, listAsks, LOGIN_AUTO, loginDoneCopy, markWelcomeSeen, myAiAccountsGrid, NODE_CENTRAL, OB_DONE_KEY, onboardingDone,
  openMeModal, openRepoChoices, ownAiStepsHtml, prefNode, readGateUpload, readPrior, refreshAsks, relayReturnOf, requestOpenRoute, sessionDefaults,
  setRailImportBadge, SETUP_OPTIONAL, SETUP_STEPS, showLoginDone, type ShownWatch, skipShareGuideAuto, startSetupWatch, state, syncAskCards, takeLoginPress, TOKEN_KEY, upDirSupported, upDropZone, upFromInput,
  type UpItem, visibleAiRows, watchAsks, watchShown, wireOwnAiSteps,
} from '@lively/shell';
import { closeOverlay, confirmDialog, el, icon, openOverlay, relTime, sayInto, svcTile, toast, touchText } from '@lively/ui';
import { KIND_LABEL, unitDisplayName, type UnitIn } from './board-model.js';
import { collectorSettingsHref } from '@lively/shell';
import { appDisconnector, loadMyApps, renderConnectApp, renderConnectData } from './detail.js';
import { type DeviceAiList, mountDeviceAiList } from './device-ai.js';
import {
  type AppAiProvider, appOpenUrl, appViaItem, askViaButton, askViaWords, browserAuthorization, codePaneHost, connectionOnlyApp,
  connectorItem, connectorPick, connectorProviders, connectSayFrom, connectSayResume, connectSaySkipped, connectSayVia, connectWay, DATA_GROUP_LABEL, dataKindOf, detailHandsOff,
  detailTile, directAnswer, directBackLate, directReturned, directSignedIn, directStale, directStartOf, directUseSkips, directUseTileKey, fixWord, halfGraceOver, helperFirstPage, type HelperNote, helperNoteOf, hubAppIn, hubApps,
  hubCounts, hubFinishBody, type HubGroups, hubPane, type HubTile, hubTiles, LOGIN_SUB, loginItem, loginNeed, loginNext, loginReason, loginSeat, loginSkips, needsFix,
  NOTE_SINCE_SLACK_MS, type NoteFeed, noteFeedEmpty, noteFeedNext, noteFeedQuery, PANE_AI, PANE_DB, PANE_GIT, pickable, planFaces, type PlanItem, planItemDone, planNeedsAi,
  planSay as basePlanSay, planStepInfo, planStepName, planWantsSeat, primedWords, PROVIDER_AI, RELOGIN_WHY, runBoard, type RunFace, runNotice, runPlan, SEAT_SUB, seatAtFinish, seatFor,
  seatReason, skippedDone, SLACK_LOGIN_SWAPS, slackLoginSwap, slackSignInFirst, splitAppRows, stepEndMove, type StepState, takeKeys, takeToken, TEAM_AGENT_ITEM_KEY, teamEndPlan, teamLandingPlan,
  teamLandingSkips, teamSlackFirst, teamToolItem, tileFace, welcomeFace,
} from './hub-model.js';
import { PERSONAL_COPY, personalCard, personalLivBox, personalPanel, personalRow, type PersonalView, type Provider } from './personal.js';
import { loadConnectStatus } from './routes.js';
import { HUB_RUN_TOUCH_MS, type HubRunView, packHubRun, unpackHubRun } from './run-store.js';
import { openConnectSession } from './run.js';
import { teamAgentProgress, teamPercentCreep, teamPercentShown, teamPercentSpan, teamPercentStart, teamToolSpan } from './team-progress.js';
import { teamBackdrop } from './team-backdrop.js';
import { chatgptDemo, claudeDemo, type DemoPhase, type DemoStage, demoStage } from './demo.js';
import { livFace, livWave, TEAM_UI_COPY, packTeamEnd, type TeamChannelsSeen, teamEndFlow, type TeamEndSpot, unpackTeamEnd, teamNeedCard, teamNoticeCard, teamSlackGuide, type TeamToolGroup, teamWaitPanel } from './team.js';
import { openUploadFiles } from './upload-files.js';

/** 연결을 세션에 맡기는 데 필요한 것 — 셸이 준다(세션 화면 · 웹 칸은 셸의 부품이다). */
export interface HubDrive {
  personalWeb?: boolean;
  /**
   * 연결 세션에 말을 맡긴다(text 가 null 이면 «가져오기» 일감). 로그인한 AI 가 없으면 ai:false. 실패는 던진다 — 넣지 못한 말을 넣은 척하지 않는다.
   *  o.sessionId — 이번 차례의 세션. 떠 있으면 거기 넣고, 멈췄거나 없으면 서버가 새로 연다(돌려주는 sessionId 가 바뀐다 — #5999 2026-12-12).
   */
  start(text: string | null, o: { fromWelcome: boolean; sessionId?: string | null; retryWith?: 'codex'; clearAsks?: boolean; step?: { label: string; left: string[] } }): Promise<{ ai: true; sessionId: string; created?: boolean; canceledAsks?: readonly string[] } | { ai: false }>;
  /**
   * (2026-12-17 상민 «앱이 바뀌면 상태가 그대로 유지되면 안 되는 거 아닌가») 그 도우미 세션의 브라우저에 남은 앞 일의 화면을 걷는다 — 다른 앱을 맡길 때.
   *  since 뒤에 AI 가 쓴 탭은 그대로 둔다(새 일의 화면이다). 없으면(옛 셸) 앞 화면이 남을 뿐 연결은 된다.
   */
  reset?(sessionId: string, since: number): void;
  /** (#6584) 도우미가 오기 전에 그 세션의 브라우저에 앱의 첫 화면을 미리 연다 — 열었으면 true. since 뒤에 AI 가 쓴 탭은 그대로 둔다. */
  prime?(sessionId: string, url: string, since: number): boolean;
  execution?(sessionId: string): { computer: string; ai: string } | null;
  /** 그 세션의 화면을 세운다. moved — 세션이 되살아나 id 가 바뀌었다(이 화면이 새 id 로 다시 세운다). */
  session(host: HTMLElement, sessionId: string, moved: (sessionId: string) => void): { destroy(): void } | null;
  /** 그 세션의 AI 가 조작하는 브라우저를 세운다. handoff — 브라우저가 사람에게 넘긴 동안 true. nav — 탭의 주소가 바뀌었다(빈 탭이면 ''). */
  //  (#6509) handoff 의 둘째 값 — 사람이 방금 넘김에 답했다([완료] · [못 해요] 와 그 까닭). 그 도우미 세션의 탭에서 온 답만 싣는다.
  browser(host: HTMLElement, sessionId: string, handoff: (on: boolean, answer?: HandAnswer) => void, nav: (url: string) => void, bar: HTMLElement): { destroy(): void } | null;
  /** 그 세션이 아직 있나 — 모르면 null. 화면을 새로 세울 때 사라진 세션의 차례를 걷는 데 쓴다. */
  exists?(sessionId: string): boolean | null;
  /** (#5999) 그 세션의 AI 가 지금 일하는 중인가(턴이 돈다 · 질문을 띄웠다 · 띄운 작업이 남았다) — 모르면 null. 차례가 끝난 뒤 도우미를 닫을지에 쓴다. */
  busy?(sessionId: string): boolean | null;
  /**
   * (#5999) 세션 없이 주소 하나를 브라우저 칸에 연다 — «바로 연결» 칸의 허용 화면. key 는 그 탭의 열쇠(세션 id 가 아니라 AI 의 브라우저 도구가
   *  닿지 않는다 — 사람이 로그인하는 탭이다). nav — 탭의 주소가 바뀌었다. 치우면 그 탭도 없앤다.
   */
  page?(host: HTMLElement, key: string, url: string, nav: (url: string) => void, bar: HTMLElement): { destroy(): void } | null;
  /**
   * (#5999 · 2026-12-15) 그 세션이 지금 떠 있나 — 멈췄으면(닫혔다 · 보관됐다) false · 모르면(목록을 못 읽었다 · 아직 목록에 없다) null.
   *  끝나지 않은 연결의 도우미가 멈췄으면 창이 «도우미가 쉬고 있어요» 로 바뀐다([이어서 하기]).
   */
  alive?(sessionId: string): boolean | null;
  /**
   * (#5999 · 2026-12-15) 내 연결 도우미 가운데 지금 떠 있는 것 — 없거나 모르면(목록을 못 읽었다) null. 이 화면이 시작하지 않은 도우미도 준다.
   *  busy — 일하는 중이거나 화면에 질문을 띄웠다(모르면 null) · handoff — 이 컴퓨터의 그 세션 브라우저 탭이 사람에게 넘어와 있다.
   *  가져오기를 여는 것만으로 도우미를 새로 띄우지 않는다 — 이미 떠서 일하거나 사람을 기다리는 것만 그 창을 세운다.
   */
  helper?(sessionId?: string): { sessionId: string; busy: boolean | null; handoff: boolean; closed?: boolean; prompt?: string } | null;
  /** (#5999) 도우미의 사정이 바뀌었을 수 있다(브라우저 넘김이 뜨거나 걷혔다) — 화면이 곧 다시 본다. 돌려준 함수로 끊는다. */
  watch?(fn: () => void): () => void;
  /**
   * (#5999 · 2026-12-15) 사람이 넘김의 [완료] · [못 해요] 를 눌렀는데 그 세션의 AI 에게 전하지 못했다(도우미가 멈춰 있었다).
   *  take 가 true 를 돌려주면 이 화면이 받아 이어 간다(셸은 «전하지 못했어요» 알림을 띄우지 않는다). 돌려준 함수로 끊는다.
   */
  unheard?(take: (sessionId: string, r: { done: boolean }) => boolean): () => void;
}
export interface HubOpts {
  /** onboarding — 처음 설정 주소(#/welcome)로 왔다. 화면은 같다(띠가 반드시 선다 · 처음 설정을 «보여줬다» 표식을 남긴다). */
  mode: 'onboarding' | 'normal';
  /** 처음에 열 상세(주소의 #/connect/<pane>). */
  pane?: string | null;
  /** 웹에서 고르고 [앱에서 가져오기] 로 넘어온 칸(#/connect?take=slack,notion) — 첫 읽기 뒤 곧바로 가져오기를 시작한다. */
  take?: readonly string[] | null;
  /** 캐시로 즉시 다시 그려도 첫 도우미 선택부터 알림 대상을 우선한다. */
  noticeSid?: string;
  /** 처음 설정을 끝냈다(셸이 목록을 다시 읽는다). */
  onDone?: () => void;
  /** 연결을 세션에 맡기는 길 — 없으면(브라우저로 연 웹) 고른 칸은 데스크톱 앱으로 넘긴다. */
  drive?: HubDrive | null;
  /** 일반 웹에서는 계정 서버가 개인용임을 확인하고 본인이 버튼을 눌렀을 때만 연결 도우미를 쓴다. */
  onWebPersonal?: (open: boolean) => void;
  personalManage?: boolean;
  /** 처음 설정 띠가 서거나 걷혔다 — 셸이 잠금을 다시 정한다(Hub.firstRun). */
  onFirstRun?: () => void;
  /** (#6237) 중앙 컴퓨터 로그인 자리로 왔다(#/connect/_ai?login=<AI>&back=<주소> — central-login.ts). 처음 그릴 때 그 AI 의 중앙 로그인을 편다. */
  central?: CentralLogin | null;
  /** AI 세션을 보내기 전에 가져오기로 안내한 로그인 대상. */
  login?: ImportLoginTarget | null;
  returnToSource?: () => boolean;
}

/**
 * 맡긴 차례 — 화면을 다시 세워도(탭을 오가도) 남는다. (#6518) 페이지가 새로 실려도(앱 업데이트 재시작 · 새로고침) 남는다 —
 *  이 기기 · 이 워크스페이스의 저장소에 적어 두고(saveRun) 새 페이지에서 가져오기가 처음 설 때 한 번 되살린다(restoreRun · run-store.ts).
 *  ★ 칸을 더하면 run-store.ts 의 HUB_RUN_KEPT(적어 둔다) 나 HUB_RUN_NOT_KEPT(적지 않는다 · 까닭)에 넣는다 — 시험(hub-run-store S12)이 지킨다.
 *  plan — 차례 칸  done — 끝난 칸  skipped — 건너뛴 칸  sent — 마지막으로 말을 넣은 칸  note — 칸이 넘어갈 때의 한 줄.
 *  turned — 브라우저가 사람에게 넘어온 적이 있는 칸(로그인을 지났다 — 창 머리의 단계가 «범위 정하기» 로 넘어간다).
 *  ★ 다 끝난 차례 · 사라진 세션의 차례는 새 화면에 가져가지 않는다.
 */
/** 상세 페이지 열쇠 — AI 계정(앱 키와 겹치지 않게 밑줄로 시작). */
const PAGE_AI = '_ai_accounts';
/** (#5999) «바로 연결» 칸이 지금 연 허용 화면 — key 칸 · url 주소 · back 허용을 마치고 돌아왔다(확인 중) · err 못 열었거나 허용이 실패했다. */
/** at — 주소를 받은 때(돌아왔을 때 오래된 주소를 다시 쓰지 않는 근거 — hub-model.ts directStale). */
/** swaps — (#6494) 슬랙 주소 입력 화면을 로그인 화면으로 바꿔 실은 횟수(없으면 0 · SLACK_LOGIN_SWAPS 까지). */
interface DirectNow { external?: boolean; awaitingAdd?: boolean; key: string; url: string; back: boolean; err: string; backAt: number; at: number; swaps?: number }
type LoginFlowRequest = CentralLogin & { addr?: boolean };
interface ApprovalCheck { item: PlanItem; failed: boolean }
/** (#6509) 사람이 넘김에 낸 답 — 셸의 브라우저가 준다(browser.ts). [못 해요] 면 고른 까닭과 적은 말이 함께 온다. */
export interface HandAnswer { done: boolean; reason?: HandoffReason; note?: string }
/**
 * (#6509 · 상민 2026-12-17 «못해요 눌렀더니 멈춰버림 · 모든 차례 다 끝날 때까지 멈추지 않게») 지금 칸의 넘김에 사람이 [못 해요] 를 눌렀다.
 *  key — 그 칸 · at — 누른 때 · noteAt — 그때 보이던 도우미 말의 시각(그 뒤에 새로 한 말이어야 «까닭을 받고 한 말» 이다 · '' = 그때 말이 없었다 ·
 *  null = 이 화면이 아직 기록을 못 읽었다 — 첫 읽기가 기준을 정한다) · why — 사람이 고른 까닭(사람 말).
 *  AI 는 그 까닭으로 다른 길을 찾는다(다시 넘기기 · 묻기). 그러지 않고 새 말로 턴을 끝내면 그 칸은 끝난 것이다 — 화면이 건너뛰고 다음 칸을 맡긴다.
 */
/** resumed — 도우미가 닫혀 이 [못 해요] 를 실어 다시 불렀다(한 번만 — 다시 부르기가 실패해도 거듭 부르지 않는다. 그다음은 [이어서 하기]). */
interface Declined { key: string; at: number; noteAt: string | null; reason: HandoffReason | null; why: string; resumed?: boolean }
/** talk — (#5999 · 2026-12-15) 차례 칸 없이 도우미에게 말만 맡긴 창이 열려 있다([AI에게 부탁하기] · 상세의 [ChatGPT 로 연결]). 차례(plan)가 없어
 *   «가져오는 중이던 차례가 남았나» 로는 잡히지 않는다 — 이 표시가 없으면 화면을 새로 세울 때(다른 화면에 갔다 옴 · 화면이 덮였다 돌아옴) 그 창과
 *   AI 브라우저가 사라지고, 사람은 로그인 넘김의 [완료] 를 누를 자리를 잃는다(윤상민 2026-12-15 «연결 화면 + 브라우저는 사라져 있음»). 사람이 창을 닫으면 내린다. */
/** closed — (#5999) 닫혔거나 멈춘 도우미 세션(그 세션의 대화 · 말 읽기를 다시 세우지 않는다 — 다음에 맡기면 서버가 새 세션을 연다).
 *   차례가 다 끝나 닫은 것이면 브라우저까지 걷고, 연결이 끝나지 않았는데 닫힌 것이면 창이 «도우미가 쉬고 있어요» 로 바뀐다(restNow). */
/** (#5999 · 2026-12-15) AI 로그인 차례의 기억: later — 로그인을 건너뛰어 남겨 둔 앱 칸(«로그인하면 이어서 할 수 있어요») ·
 *   flow — 로그인만 하러 온 흐름(주소 · 다시 로그인 — openFlow): 까닭 · 이어서 할 일 · done 다 됐다 · addr 사람이 이 화면에서 누른 것이 아니라 주소로 왔다(링크 · 알림 · 뒤로 가기)  relogged — 이번 흐름에서 새로 로그인한 AI ·
 *   loginRun — 로그인 · 승인 칸을 이미 연 차례(화면을 새로 세웠을 때 하던 로그인을 잇는다 — 새로 띄우면 사람이 들고 온 코드가 죽는다). */
/** (#5999 · 2026-12-15 «닫힌 뒤에도 도우미가 알아서 잘 떠서 계속 이어 가게») 이어 가기 · 살아 있는 도우미 보여 주기의 기억:
 *   say — 차례 없이 맡긴 **처음 말**(이어서 하기가 이 말을 다시 보낸다 · null = 이 화면이 맡긴 말이 없다)  what — 그 일을 사람에게 부르는 이름.
 *   own — 그 차례 없는 연결을 **이 화면이 맡겼다**. 이어받은 도우미(다른 컴퓨터의 가져오기 · 다른 길이 시작했다)는 무슨 일을 하는 중인지 이 화면이 모른다 —
 *    그 도우미는 화면이 닫아 달라고 부르지 않는다(쉬는 틈이 남의 차례의 칸 사이일 수 있다 — 서버 정비의 조용함 시계가 맡는다).
 *   said — 쉬기 직전 도우미가 한 마지막 말(화면을 새로 세워도 보인다)  seen — 떠 있는 것을 본 세션(그 뒤 «멈춤» 은 정말 멈춘 것이다).
 *   from — 이어 하기로 갈음한 옛 세션(그 세션의 늦은 [완료] 를 두 번 받지 않는다).
 *   shut — 사람이 닫은 창의 세션 · hand: 닫을 때(또는 그 뒤로) 넘김이 떠 있었나 — 같은 넘김으로는 창을 다시 세우지 않는다. */
/** (#6505) 건너뛰기를 도우미에게 알리는 기억: handed — 도우미에게 말을 맡긴 칸 · told — 건너뛰었다고 이미 알린 칸(다음 말의 머리로 한 번만 —
 *   connectSaySkipped) · noteOf — 칸이 넘어갈 때의 한 줄(note)이 말하는 칸과 그때의 다음 칸(건너뛴 칸이 나중에 연결되면 그 줄을 «연결 끝» 으로 고친다). */
// 재시도 중에 화면을 나갔다 돌아와도 같은 차례의 응답은 한 번만 반영한다.
const RUN: { restErr?: string; resuming?: Set<() => void>; previousError?: string; sessionId: string | null; plan: PlanItem[]; done: Set<string>; skipped: Set<string>; sent: string | null; sentAt: number; note: string; turned: Set<string>; halfAt: Map<string, number>; direct: DirectNow | null; closed: string | null; talk: boolean;
  say: string | null; what: string; own: boolean; said: HelperNote | null; seen: string | null; from: string | null; shut: { sid: string; hand: boolean } | null;
  later: Set<string>; loginRun: string; manualSeat: string | null; flow: (LoginFlowRequest & { done?: boolean }) | null; relogged: Set<string>;
  approvalCheck: ApprovalCheck | null; loginQueue: LoginFlowRequest[]; handed: Set<string>; told: Set<string>; noteOf: { key: string; next: PlanItem | null } | null; declined: Declined | null; why: Map<string, string>;
  /** (#6498) 코드 저장소 칸 — 계정은 연결됐고 저장소를 고르기를 기다린다(codeWait) · 고르고 저장했다(codePicked) · [나중에 고르기](codeLater) · 고르는 창을 한 번 열었다(codeOpened). */
  codeWait: Set<string>; codePicked: Set<string>; codeLater: Set<string>; codeOpened: Set<string>;
  /** (#6531) 차례에서 계정을 골라(askVia → chooseVia) 바뀐 칸의 열쇠 — 고른 뒤 도우미가 뜨는 동안에도 창이 서 있게 한다(runOn). */
  asked: Set<string> } =
  { sessionId: null, plan: [], done: new Set(), skipped: new Set(), sent: null, sentAt: 0, note: '', turned: new Set(), halfAt: new Map(), direct: null, closed: null, talk: false,
    say: null, what: '', own: false, said: null, seen: null, from: null, shut: null, later: new Set(), loginRun: '', manualSeat: null, flow: null, relogged: new Set(),
    approvalCheck: null, loginQueue: [], handed: new Set(), told: new Set(), noteOf: null, declined: null, why: new Map(), codeWait: new Set(), codePicked: new Set(), codeLater: new Set(), codeOpened: new Set(), asked: new Set() };
const resetPlan = (): void => { RUN.restErr = ''; RUN.resuming = undefined; RUN.previousError = undefined; RUN.plan = []; RUN.done.clear(); RUN.skipped.clear(); RUN.sent = null; RUN.sentAt = 0; RUN.note = ''; RUN.turned.clear(); RUN.halfAt.clear(); RUN.direct = null; RUN.manualSeat = null; RUN.approvalCheck = null; RUN.handed.clear(); RUN.told.clear(); RUN.noteOf = null; RUN.declined = null; RUN.why.clear(); RUN.codeWait.clear(); RUN.codePicked.clear(); RUN.codeLater.clear(); RUN.codeOpened.clear(); RUN.asked.clear(); };
/** (#6498) 코드 저장소 칸(깃허브 · 깃랩) — 계정 연결 뒤 이 자리에서 저장소를 고르게 멈추는 칸. */
const isCodeKey = (k: string): boolean => k === 'code:github' || k === 'code:gitlab';
/** «바로 연결» 칸의 브라우저 탭 열쇠 — 세션 id 꼴이 아니다(AI 의 브라우저 도구가 이 탭을 찾지 못한다). */
export const DIRECT_TAB = 'connect-direct';
/** 오래 걸린다고 말하기 시작하는 때 · 지난 시간을 다시 쓰는 간격. */
const NOW_LONG_MS = 60_000;
const NOW_TICK_MS = 15_000;
/**
 * (#6505) [건너뛰기] 를 누른 뒤 이만큼은 다음 누름을 받지 않는다 — 두 번 누름이나, 줄이 밀려 다음 줄의 [건너뛰기] 가 손 밑에 온 누름이
 *  다음 앱까지 건너뛰지 않게(2026-12-17 상민 «건너뛰기 누른 적 없어» — 피그마가 «건너뜀» 으로 찍혔다). 사람이 일부러 잇달아 건너뛰는 간격보다 짧다.
 */
export const SKIP_AGAIN_MS = 600;
/** (#5999) 이 페이지에서 방금 마친 «다시 로그인»(사람 · AI · 까닭 · 끝나는 날 → 때) — 뒤로 가기로 같은 주소가 다시 들어와도 또 시키지 않는다. 차례를 비워도 남는다. */
const REDONE = new Map<string, number>();
const REDONE_MS = 60 * 60_000;
/**
 * (상민 2026-12-17) 도우미가 알린 지금 칸의 끝을 이 화면이 처음 본 때 — at 서버가 적은 때(같은 끝인지 가르는 열쇠) · first 이 화면이 처음 본 때 ·
 *  done 처리했다. 화면을 새로 세워도 같은 끝을 두 번 처리하지 않게 모듈에 둔다(RUN 처럼). 새 칸을 맡기면 지운다.
 */
let stepEndSeen: { at: number; first: number; done: boolean } | null = null;
/** 차례를 비운다(시험 · 로그아웃 · 처음 설정을 끝냄). 적어 둔 차례도 지운다 — 다음 페이지가 끝난 차례를 되살리지 않게. */
export function resetHubRun(): void { RUN.sessionId = null; RUN.closed = null; RUN.talk = false; RUN.say = null; RUN.what = ''; RUN.own = false; RUN.said = null; RUN.seen = null; RUN.from = null; RUN.shut = null; RUN.later.clear(); RUN.loginRun = ''; RUN.flow = null; RUN.relogged.clear(); RUN.loginQueue = []; resetPlan(); dropSavedRun(); }

/* ── (#6518) 차례를 이 기기에 적어 둔다 — 페이지가 새로 실려도 하던 가져오기가 이어진다 ──
 *  신고(2026-12-17 윤상민): 가져오기에서 연결하다 아직 시작하지 않은 앱이 남았는데, 업데이트 재시작으로 앱이 다시 뜨자 연결 창도 · 창으로 가는 단추
 *   (접힌 띠)도 사라졌다 — 차례가 페이지 메모리에만 있었다. 꼴 · 검사 · 버리는 때는 run-store.ts 머리말.
 *  · 적는 때: 가져오기가 띠를 다시 그릴 때마다(paintQbar — 차례가 바뀌는 길은 모두 여기를 지난다) · 화면을 내릴 때 · 페이지가 내려가거나 가려질 때.
 *    같은 값이면 다시 쓰지 않는다(HUB_RUN_TOUCH_MS 마다 적은 때만 새로 한다).
 *  · 되살리는 때: 이 페이지에서 가져오기가 **처음** 설 때 한 번(restoreRun). 그 뒤로는 이 페이지의 메모리가 정본이다 — 메모리에서 비운 차례를
 *    저장소의 옛 값이 되살리지 않는다.
 *  · 도우미를 세울 수 있는 화면(데스크톱 앱 — drive 가 있다)만 적고 되살린다. 웹은 앱을 맡길 도우미가 없다(로그인 흐름은 주소가 다시 세운다).
 *  · 전제: 한 기기에서 drive 를 가진 페이지는 하나다 — 데스크톱 앱의 워크스페이스 창은 하나(desktop/main createAppWindow)이고, 팝아웃(?solo=1)과
 *    끼워 넣은 판(?embed=1)은 drive 가 없다(main.ts canShowHelperBrowser). drive 를 가진 창이 둘 서게 되면 두 창이 같은 값을 쓰고 지우며,
 *    뒤에 연 창이 앞 창의 차례를 되살려 같은 도우미에게 겹쳐 맡길 수 있다 — 그때는 적은 페이지(주인)를 가리는 표시가 필요하다.
 */
const RUN_STORE = deviceStore('lively_v2_import_run');   // 워크스페이스별 · 이 기기의 기억(`*_KEY` 로 두지 않는다 — gitleaks 오탐)
/** 마지막으로 적은 값(적은 때를 뺀 글) · 그때 — 같은 값을 거듭 쓰지 않는다. '-' 는 «비워 뒀다». */
let runSaved = '';
let runSavedAt = 0;
/** 페이지가 내려갈 때의 창 모양 — 되살린 뒤 같은 모양으로 선다(크게 펴 둔 창은 크게 · 접어 둔 띠는 띠로). */
let runView: HubRunView = null;
/** 이 페이지에서 도우미를 세울 수 있는 가져오기가 선 적이 있다 — 그때부터만 적는다(가져오기를 열지 않은 페이지가 적어 둔 차례를 지우지 않게). */
let runKeep = false;
/** 이 페이지에서 되살리기를 해 봤다(한 번만). */
let runTried = false;
function saveRun(): void {
  const snap = packHubRun(RUN, { who: hubWho(), view: runView, now: Date.now() });
  try {
    if (!snap) { if (runSaved !== '-') { localStorage.removeItem(RUN_STORE); runSaved = '-'; } return; }
    const body = JSON.stringify({ ...snap, at: 0 });
    if (body === runSaved && Date.now() - runSavedAt < HUB_RUN_TOUCH_MS) return;
    localStorage.setItem(RUN_STORE, JSON.stringify(snap));
    runSaved = body; runSavedAt = Date.now();
  } catch (_) { /* 저장 차단 · 가득 참 — 이번 페이지는 메모리로 돈다 */ }
}
function dropSavedRun(): void {
  runSaved = '-'; runSavedAt = 0;
  try { localStorage.removeItem(RUN_STORE); } catch (_) { /* 저장 차단 */ }
}
/**
 * 새로 실린 페이지에서 가져오기가 처음 설 때 — 적어 둔 차례를 메모리에 얹는다. 되살렸으면 그때의 창 모양, 아니면 undefined.
 *  이 페이지에서 이미 돈 차례가 있으면(메모리) 그것이 정본이라 건드리지 않는다(데스크톱 앱에선 첫 가져오기가 늘 drive 를 가져 일어나지 않는 방어다).
 *  되살릴 수 없는 값(남의 것 · 오래됨 · 꼴이 틀림)은 따로 지우지 않는다 — 곧이어 띠를 그릴 때 빈 차례를 적으며(saveRun) 지운다.
 */
function restoreRun(): HubRunView | undefined {
  if (runTried) return undefined;
  runTried = true;
  if (RUN.plan.length || RUN.sessionId || RUN.talk || RUN.flow) return undefined;
  let raw: string | null = null;
  try { raw = localStorage.getItem(RUN_STORE); } catch (_) { raw = null; }
  const got = unpackHubRun(raw, { who: hubWho(), now: Date.now() });
  if (!got) return undefined;
  Object.assign(RUN, got.run);
  return got.view;
}
//  페이지가 내려간다(앱 재시작 · 새로고침 · 창 닫기) · 가려진다 — 마지막 값을 적는다. 띠를 그린 뒤에 바뀐 것(뒤에서 끝난 이어 하기 등)까지 남긴다.
if (typeof window !== 'undefined') {
  const flushRun = (): void => { if (runKeep) saveRun(); };
  window.addEventListener('pagehide', flushRun);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushRun(); });
}
const planOver = (): boolean => !RUN.approvalCheck && RUN.plan.length > 0 && RUN.plan.every((i) => RUN.done.has(i.key) || RUN.skipped.has(i.key));
const planLive = (): boolean => RUN.plan.length > 0 && !planOver();
/** (#6584) 개인용 리브의 가져오기 차례가 도는 중인가 — 새로고침해도 이어지게 이 기기 · 이 사람으로 적는다. */
const PERSONAL_STORE = 'lively_personal_run';
const personalMark = (): boolean => { try { return localStorage.getItem(PERSONAL_STORE) === hubWho(); } catch (_) { return false; } };
/** (#6894 1번) 팀 차례가 AI 로그인을 모두 건너뛴 채 끝났나 — 슬랙 앱만 추가했고 리브는 들어오지 않았다. 이 끝에는 «AI 계정을 연결해 달라» 는 화면이 선다. */
const teamNeedsAi = (): boolean => {
  const logins = RUN.plan.filter((x) => x.kind === 'login' && !teamToolItem(RUN.plan, x.key));
  return planOver() && RUN.skipped.has(TEAM_AGENT_ITEM_KEY) && logins.length > 0 && logins.every((l) => RUN.skipped.has(l.key));
};
/** 팀 온보딩의 상태를 못 읽었을 때 다시 묻기까지의 틈 — 모두 합쳐 30초쯤이다. 그동안 앱이 켜질 때의 덮개(web/v2/team-boot.ts)가 화면을 가린다. */
const TEAM_ASK_WAITS = [600, 1200, 2500, 4000, 5000, 5000, 6000, 6000];
/** 가져오는 동안 칸 상태를 다시 읽는 간격. */
export const HUB_POLL_MS = 8000;
/** (#5999) 가져오기 창이 떠 있는 동안 도우미의 말을 읽는 간격. */
export const NOTE_POLL_MS = 6000;
/**
 * (#5999 · 2026-12-14 상민 «연결 완료되면 바로 닫으면 안 됨?») 차례가 다 끝난 뒤 도우미를 닫아 달라고 다시 부르는 간격 · 횟수.
 *  도우미가 마무리하는 중이면 서버가 물러난다(closed:false · retry) — 그동안만 다시 부른다. 횟수를 다 쓰면 서버 정비(조용한 지 10분)가 맡는다.
 */
export const HELPER_CLOSE_RETRY_MS = 20_000;
export const HELPER_CLOSE_TRIES = 15;
/**
 * (#5999 · 2026-12-15 상민 «차례 없는 연결도 일이 끝나면 바로 닫아 달라고») 차례 없이 맡긴 연결은 «끝» 을 알려 줄 칸이 없다 — 도우미가 쉬고 ·
 *  넘김도 물음도 없는 채로 이만큼 이어지면 끝난 것으로 보고 닫아 달라고 부른다. 사람이 [완료] 를 누른 직후 화면이 도우미를 깨우는 틈
 *  (browser-host-kit HANDOFF_WAKE_MS 8초)과 턴 사이의 짧은 쉼보다 넉넉히 길어야 한다.
 */
export const TALK_QUIET_MS = 30_000;
/** (#5999) 도우미의 사정(일하는 중 · 넘김 · 멈춤)을 다시 보는 간격 — 세션 목록과 브라우저 탭은 셸이 쥐고 있어, 화면은 물어서 안다. */
export const HELPER_LOOK_MS = 3_000;
/**
 * (#6509) [못 해요] 를 받은 AI 가 **말 없이** 턴을 끝냈을 때 — 세션 목록이 «쉬는 중» 이라고 하고, 누른 지 이만큼 지났으면 그 칸을 마친 것으로 본다.
 *  보통은 AI 가 한 줄로 알리고 끝내서(새 말 · 턴 끝) 곧바로 넘어간다 — 이 시간은 그 말이 없을 때만의 받침이다. 깨우는 말이 들어가기까지(8초)와
 *  세션 목록이 «일하는 중» 으로 바뀌기까지의 틈보다 넉넉히 길어야 한다(일찍 넘기면 AI 가 찾던 다른 길을 버린다).
 */
export const DECLINE_IDLE_MS = 45_000;
/**
 * (#6509) 도우미의 말이 사람에게 묻는 말로 끝나나 — 끝이 물음표(? · ？, 닫는 따옴표 · 괄호는 건너뛴다). 잘린 말(…)은 모른다(묻지 않은 것으로 본다).
 *  [못 해요] 뒤 AI 가 물음 카드(session_ask_choice) 대신 말로 물었으면 사람이 답할 차례다 — 건너뛰지 않는다.
 */
export function askedInWords(text: string | null | undefined): boolean {
  return /[?？][\s"'»」』)\]]*$/.test(String(text ?? ''));
}
/** (#5999) 방금 맡긴 세션의 «멈춤» 은 이만큼 믿지 않는다 — 새로 연 세션이 목록에 «떠 있다» 로 오르기까지의 틈. 떠 있는 것을 한 번 봤으면 곧바로 믿는다. */
export const REST_GRACE_MS = 60_000;
export interface Hub {
  /** 알림에서 요청한 연결을 다시 보여 준다. 새 지시를 보내지 않는다. */
  revealHelper(sessionId: string): void;
  /** 다른 것을 연다(주소가 바뀌었다) — 화면을 새로 짜지 않는다. null 이면 상세를 닫는다. */
  select(pane: string | null): void;
  alive(): boolean;
  /** 처음 설정 띠가 서 있나 — 서 있는 동안 셸은 다른 곳으로 못 가게 잠근다([나중에 할게요] · [홈으로]가 유일한 나가는 문 · 원준 2026-12-11). */
  firstRun(): boolean;
  /** (#6237 · #5999) 로그인 자리를 세운다 — 주소(central-login.ts)의 AI · 까닭 · 이어서 연결할 앱 · 돌아갈 화면으로. */
  centralLogin(o: CentralLogin): void;
  showLogin(target: ImportLoginTarget | null): void;
  destroy(): void;
}

/** 칸마다 붙는 단추 — 다른 기능(지식 만들기 등)이 이 화면에 자기 단추를 올리는 자리. */
export type HubAction = (tile: HubTile) => HTMLElement | null;
const hubActions: HubAction[] = [];
export function registerHubAction(fn: HubAction): () => void {
  hubActions.push(fn);
  return () => { const i = hubActions.indexOf(fn); if (i >= 0) hubActions.splice(i, 1); };
}

/** 문구 — 바꿀 말은 여기 한 곳에 모은다. 화면 글은 할 일만 짧게. 겹화살괄호를 쓰지 않는다. */
export const HUB_COPY = {
  //  메뉴 이름과 같은 말(왼쪽 메뉴 · 탭 제목이 가져오기다).
  title: '가져오기',
  lede: '쓰던 AI 계정, 내 파일, 쓰던 앱을 라이블리로 가져옵니다.',
  advanced: '수집 · 지식 설정',
  webOpen: 'Lively 앱 열기',
  //  AI 칸
  sAi: 'AI',
  aiPd: '기기를 고르면 그 기기의 AI 연결 상태를 볼 수 있어요.',
  //  (#6324) 팝업이 로그인을 아직 받는 동안 [홈으로] — 따로 창을 띄우지 않고 그 팝업을 다시 편다.
  loginLeft: '로그인 단계가 하나 남았어요. 열린 창에서 로그인을 마치면 끝나요. 지금 그만하려면 한 번 더 눌러 주세요.',
  loginThenGo: '열린 칸에서 로그인을 마치면 이어서 시작해요.',
  loginNotYet: '로그인이 끝나지 않아 시작하지 않았어요. 다시 눌러 주세요.',
  //  처음 설정 — AI 칸만 밝히는 안내(2026-12-11 원준 «첫 온보딩 때는 AI 부분에만 스포트라이트 · 튜토리얼처럼 · AI 먼저 연결»)
  spotT: 'AI 계정부터 연결하세요', spotLater: '나중에',
  //  (#6173 윈도우 피드백) [연결]을 누른 뒤에도 AI 걸음에 머물며 설치 · 로그인을 보인다(종전엔 설치가 시작되면 곧바로 파일로 넘어갔다).
  //   연결이 끝나면 저절로 다음으로 · 기다리기 싫으면 [다음으로](설치 · 로그인은 뒤에서 계속된다).
  spotBusy: (b: string): string => `${b} 연결하는 중이에요`, spotNext: '다음으로',
  spotPrep: '준비하는 중이에요', spotInst: (p: number | null): string => (p === null ? '이 컴퓨터에 설치하는 중' : `이 컴퓨터에 설치하는 중 · ${p}%`),
  spotLogin: (i: number, n: number): string => (n > 1 && i > 1 ? `브라우저로 돌아가 한 번 더 로그인해 주세요 (${i}/${n})` : n > 1 ? `열린 브라우저에서 로그인해 주세요 (${i}/${n})` : '열린 브라우저에서 로그인해 주세요'),
  spotFail: '연결하지 못했어요. 아래에서 다시 해 보세요',
  //  (#6173) 앱 가져오기를 눌렀는데 AI 로그인이 사람을 기다린다 — 그 로그인 칸만 밝히고 이 말을 띄운다.
  needLogin: 'AI 로그인을 마치면 고른 앱을 바로 이어서 가져와요.',
  //  처음 설정 따라하기(#6065) — 위 띠의 1 · 2 · 3 을 차례로 밝힌다
  tourFiles: '내 파일을 올려 두세요', tourApps: '쓰던 앱을 골라 두세요', tourAppsS: '여러 개를 골라 한 번에 가져와요', tourSkip: '건너뛰기',
  tourFolder: '아래에서 폴더 동기화도 설정할 수 있어요', tourBg: ' 연결은 뒤에서 계속돼요',
  //  파일 걸음 — 올려도 저절로 넘어가지 않는다(원준 2026-12-14 «원하는 만큼 올리고 [다음]»).
  tourFilesMore: '더 올리거나 다음을 누르세요', tourNext: '다음',
  //  파일 칸
  sFiles: '파일', filesPd: '내 파일과 폴더를 AI가 읽게 합니다.',
  filesDrop: touchText('올릴 파일을 고르세요', '파일을 여기로 끌어다 놓으세요'),
  filesPick: '파일 고르기', dirPick: '폴더째 올리기', filesNone: '올릴 파일을 찾지 못했어요.',
  filesMore: touchText('파일을 더 올리려면', '파일을 더 끌어다 놓거나'), filesUp: '올리는 중', filesN: '개', filesSee: '올린 파일 보기',
  fWait: '대기', fOk: '올렸어요', fFail: '못 올렸어요',
  //  자동으로 가져올 폴더(데스크톱 앱만) — 2026-12-10 원준 «내 컴퓨터의 특정 경로를 정해놓고 지속적으로 가져온다는 느낌 · 사용자는 일반인».
  autoName: '폴더 동기화',
  //  자동으로 가져올 폴더 정하기 — 한 번 올리기([폴더째 올리기])와 떨어진 줄. 내 컴퓨터의 경로를 정해 두고 계속 가져온다(원준 2026-12-11).
  syncT: '폴더 동기화', syncD: '폴더에서 자동으로 파일을 계속 가져와요', syncGo: '폴더 정하기', syncMore: '폴더 더하기',
  autoOn: '파일을 넣거나 고치면 자동으로 가져와요',
  autoStop: '그만 가져오기',
  autoWebHint: '폴더 동기화는 Lively 앱에서 설정할 수 있어요.',
  cancel: '취소',
  //  쓰던 앱
  //  (#6539 · 원준 2026-12-17) 코드 저장소와 데이터베이스는 묶음을 나눈다 — 묶음마다 끝의 «다른 …» 줄이 그 묶음의 나머지를 받는다.
  //   데이터베이스 묶음은 관리자에게만 보이므로 이름표에서 그 범위를 한 번 말한다.
  sApps: '쓰던 앱', appsHint: '여러 개를 골라 한 번에 가져올 수 있어요', sCode: '코드 저장소', sDb: '데이터베이스 · 관리자만',
  fAll: '전체', fWork: '협업 · 문서', fCode: '코드', fDb: '데이터베이스',
  find: '앱 찾기. 없으면 AI에게 부탁할 수 있어요', findNone: '목록에 없어요. AI에게 이름을 말하면 찾아서 가져와요.',
  teamTag: '팀',
  noApps: '가져올 앱이 없습니다.',
  otherApps: '목록에 없는 앱은 AI에게 이름을 말하면 됩니다.', askAi: 'AI에게 부탁하기',
  //  칸의 얼굴
  doing: 'AI가 가져오는 중', queued: '차례 기다리는 중', turn: '로그인해 주세요',
  //  아래 띠
  //  (#5999 · 상민 2026-12-12) 자동 연결이 막히면 사람이 돌아갈 길 — 한 앱만 골랐을 때 그 앱의 연결 화면을 AI 없이 연다.
  selManual: '직접 연결', selManualT: 'AI 없이 연결 화면을 열어 직접 연결해요',
  selOff: '선택 해제', selGo: '개 한 번에 가져오기', selReserve: '개 가져오기 예약', selReserved: '개 예약됨', selApp: '앱에서 가져오기',
  selSub: '로그인만 차례로 해 주시면 나머지는 AI가 합니다',
  selSubReserve: 'AI 연결이 끝나면 바로 이어서 가져옵니다',
  selSubWeb: 'Lively 앱이 열리면서 바로 시작해요',
  webNote: '앱 가져오기는 Lively 앱에서 AI가 대신합니다.', webNoteS: '여기서 고르면 앱이 열리면서 바로 시작해요.',
  noApp: 'Lively 앱이 열리지 않았나요?', getApp: '앱 받기',
  //  [다음] 창 — 짧게, 할 일만.
  mTitle: '차례로 가져와요', mGo: '시작하기', mSeatOnly: '자료 정리 승인이 남았어요',
  mSeat: '에 한 번 더 로그인해 주세요', mSeatD: '워크스페이스 관리에 필요해요.',
  mDrive: 'AI가 페이지를 열고 직접 화면을 조작해요', mDriveD: '시작하면 브라우저 창이 열려요.',
  //  (#5999) 바로 연결만 있는 차례 — AI 가 하지 않는다. 사람이 허용 화면에서 로그인 · 허용만 한다.
  mDirect: '앱의 허용 화면이 바로 열려요', mDirectD: 'AI 없이 연결돼요. 앱마다 차례로 열려요.',
  mSignDirect: '로그인하고 [허용]을 눌러 주세요', mSignDirectD: '오른쪽 브라우저에서 직접 해 주세요. 끝나면 다음 앱으로 넘어가요.',
  mSign: '로그인은 직접 해 주셔야 해요', mSignD: '브라우저 위쪽에 요청이 뜨면 거기서 로그인해 주세요.',
  //  (#5999) AI 로그인 차례 — 내 AI 계정에 연결한 앱은 라이블리가 그 AI 의 로그인으로 읽는다. 컴퓨터에 이미 로그인한 사람에게는 왜 또인지부터 말한다.
  //   까닭 한 줄은 hub-model.ts loginReason · seatReason.
  mLogin: (l: string): string => `먼저 ${l}에 로그인해 주세요`,
  seatT: (l: string): string => `${l} 자료 정리를 허용해 주세요`,
  seatLater: (l: string): string => `${l} 자료 정리는 나중에 허용해도 돼요`,
  flowName: ' 로그인', flowList: '이번에 할 일', flowDone: '다 됐어요', flowDoneS: (l: string): string => `${l} 로그인이 준비돼 있어요. 더 할 일이 없어요.`, flowBack: '원래 화면으로',
  //  (#6584) 팀 랜딩 온보딩 — «슬랙 AI 팀원» 칸이 끝났을 때.
  teamAgentDone: '슬랙에 리브가 들어왔어요',
  teamAgentNow: '리브가 슬랙에 들어오는 중', teamAgentNowS: '리브가 슬랙에 들어올 준비를 하고 있어요. 로그인과 [허용]처럼 직접 할 일이 생기면 알려 드릴게요.', teamAgentWait: '조금만 기다려 주세요.',
  teamToolNow: ' 연결하는 중', teamToolNowS: '로그인이 필요하면 알려 드릴게요.', teamToolDirectS: '오른쪽 화면에서 로그인하고 허용을 눌러 주세요.',
  teamAgentMe: '슬랙에서 직접 확인해 주세요',
  //  (원준 2026-12-21 «AI 팀원이 아니라 그냥 사람 팀원인 것처럼 · 슬랙에 리브가 들어왔어요») 화면 말은 사람 팀원 «리브» 로 쓴다. 칸 이름(TEAM_AGENT_ITEM_LABEL)은 도우미와의 약속이라 그대로다.
  //  (#6584 5판 · 원준 2026-12-21 «할 일이 너무 많아 보인다 · AI가 해 주는 티 · 퍼널 길지 않은 것처럼») 팀 랜딩 창 — 내가 할 일 둘 + 나머지는 AI.
  teamSheet: '슬랙에 리브 초대하기', teamMine: '내가 할 일', teamBar: ['AI 계정', '슬랙 앱 추가', '리브 초대'], teamBarTools: '도구 연결', teamToolSheet: '리브가 쓸 도구 연결하기', teamTools: '연결할 도구',
  teamRowAi: 'AI 계정 연결', teamRowSlack: '슬랙에 Lively 앱 추가',
  teamAiIdle: '나머지는 리브가 합니다', teamAiNow: '리브가 슬랙에 들어오는 중', teamAiDone: '슬랙에 리브가 들어왔어요', teamAiSkip: '리브 초대는 건너뛰었어요',
  //  (#6894 · 원준 2026-12-28) AI 로그인을 모두 건너뛴 사람 — 슬랙 앱 추가는 그대로 할 수 있고, 리브 초대에만 AI 계정이 있어야 한다. 추가할 수 없다는 알림은 띄우지 않는다.
  teamAiNeed: 'AI 계정을 연결하면 리브를 초대할 수 있어요',
  //  (#6894 1번) 그 사람의 끝 화면 — 가져온 자료가 없으니 «가져오기를 마쳤어요» 라고 하지 않는다. 한 일과, 리브를 쓰려면 할 일을 말한다.
  teamNeedT: '슬랙에 Lively를 추가했어요', teamNeedS: '리브를 쓰려면 Claude나 ChatGPT에 로그인해 주세요.', teamNeedGo: 'AI 계정 연결하기',
  teamChips: ['리브 설치', '대화 켜기', '첫 인사'],
  teamFinS: '리브가 슬랙 DM으로 첫 인사를 보냈어요.',
  teamLoginS: '로그인하면 다음 단계로 넘어갑니다.',
  //  (#6584 5판) AI 계정 고르기 · 평소 브라우저 로그인 — 팀 랜딩 차례의 첫 칸.
  teamPickT: '리브가 쓸 AI 계정을 골라 주세요', teamPickS: '리브가 생각하고 답할 때 쓰는 계정이에요. 지금 쓰는 구독 계정이면 됩니다.',
  teamPickH: '어느 AI 계정으로 일할까요?', teamPickP: '고르면 평소 쓰는 브라우저에 로그인 창이 열려요. 이미 로그인돼 있으면 허용만 누르면 돼요.',
  teamPickBtn: '연결', teamPickOn: '연결됨', teamPickPlan: { claude: 'Pro, Max, Team 구독', codex: 'Plus, Pro, Team 구독' } as Record<string, string>,
  //  (원준 2026-12-23 «읽을 걸 이렇게 많게 하지 마 · 귀여운 리브 하나 가운데에 띄우고 손 흔들면서 인사 · 버튼 하나만») 첫 카드 — 손 흔드는 리브 · 한 문장 · 단추 하나.
  teamIntroT: '우리 팀 슬랙에 리브가 들어와요', teamIntroGo: '초대하기',
  teamBrowserHost: { claude: 'claude.ai', codex: 'auth.openai.com' } as Record<string, string>,
  teamBrowserT: (l: string, code: boolean): string => code ? `${l} 계정으로 로그인하고 코드를 입력해요` : `${l} 계정으로 로그인하고 허용을 눌러요`,
  teamBrowserNo: '취소', teamBrowserOk: '허용',
  //  (#6911) Claude 는 움직이는 안내(demo.ts)를 먼저 보여 준다 — 보는 중 · 이제 하기 · 다녀온 뒤의 큰 한 줄.
  teamDemoDoCode: '브라우저를 열어 ChatGPT에 로그인하세요', teamDemoOutCode: '아래 코드를 브라우저에 입력하세요', teamDemoDo: '브라우저를 열어 Claude에 로그인하세요', teamDemoOut: '복사한 코드를 아래에 붙여넣으세요', teamPrep: '로그인 주소를 받는 중…',
  teamBrowserS: { paste: (l: string): string => `${l}에서 [승인]을 누르고, 나온 코드를 복사해 아래에 붙여넣으세요.`,
    code: (): string => '브라우저에 아래 코드를 입력하고 [허용]을 누르세요',
    browser: (): string => '브라우저에서 [허용]을 누르세요' } as Record<string, (l: string) => string>,
  teamAskNowT: '리브가 물어보는 것을 골라 주세요', teamAskNowS: '오른쪽 창에서 골라 주세요. 고르면 리브가 이어서 해요.',
  teamAskFind: '채널 검색', teamAskAll: '모두', teamAskNone: '찾는 채널이 없어요.', teamAskCount: (n: number): string => `${n}개 선택`,
  teamAskT: '리브가 물어봐요', teamAskSafe: ['고른 것은 언제든 바꿀 수 있어요.', '비공개 채널은 리브를 초대하기 전까지 그대로 비공개예요.'],
  loginNext: '로그인하면 바로 이어서 연결해요.', loginDone: (l: string): string => `${l}에 로그인했어요`,
  loginLater: '로그인하면 이어서 할 수 있어요', loginSkipped: (l: string): string => `${l}에 로그인하면 이어서 할 수 있어요`,
  //  가져오는 중(덮는 창)
  planLabel: '이번에 가져오는 것', allDone: '모두 가져왔어요', allOver: '모두 끝났어요', seatChip: '자료 정리',
  nowAi: ' 가져오는 중', nowAiS: 'AI가 하고 있어요. 로그인이 필요하면 알려 드릴게요.',
  //  (#5999) 지금 상태 — AI 가 사람에게 한 마지막 말 하나. AI 가 말로 턴을 끝냈으면 사람 차례다.
  //  (#6173 윈도우 피드백 2026-12-13) 말 걸기 칸은 걷었다(«없어도 될 듯») · 이름은 «도우미» 대신 지금 상태를 알려 주는 알리미.
  //   답이 필요하면 맨 아래 [AI에게 물어보기](대화)로 한다.
  noteHead: '알리미 · 지금 상태',
  nowWait: ': 확인이 필요해요', nowWaitS: '아래 알리미를 확인해 주세요. 답할 게 있으면 맨 아래 AI에게 물어보기에서 말해 주세요.',
  //  (#6509) [못 해요] 를 누른 뒤 — AI 가 고른 까닭으로 다른 길을 찾는 동안 · «다음에 할게요» 로 건너뛰는 동안. 길이 없으면 화면이 다음 앱으로 넘어간다.
  declHelp: ': 다른 방법을 찾고 있어요',
  declHelpS: (why: string) => why ? `고르신 이유(${why})를 AI에게 전했어요. 해결할 수 없으면 이 앱을 건너뛰고 다음 앱을 연결해요.` : 'AI가 무엇이 막혔는지 확인하고 있어요. 방법이 없으면 이 앱은 건너뛰고 다음으로 넘어가요.',
  declSkip: ': 건너뛰는 중이에요', declSkipS: '이 앱은 다음에 하기로 했어요. AI가 정리하면 바로 다음으로 넘어가요.',
  coverDecl: (label: string) => `${label}: 다른 방법을 찾고 있어요`, coverSkip: '다음으로 넘어가는 중이에요',
  declRow: '못 해요', skipNext: '건너뛰고 다음으로',
  nowMe: '에 로그인해 주세요', nowMeS: '오른쪽 브라우저에서 직접 로그인해 주세요. 나머지는 AI가 합니다.',
  //  윈도우 암호 키(패스키) 창 안내는 두지 않는다(#6496 상민 2026-12-17 «패스키 뜨지도 않았는데 경고문구») — 저절로 뜨던 창은
  //   데스크톱 앱이 막고(desktop/preload/windows-passkey.cjs), 남는 창은 사람이 직접 패스키를 눌렀을 때뿐이다.
  //  처음 연결은 몇 분 걸린다 — 멈춘 게 아니라는 것을 지난 시간으로 보인다(원준 2026-12-11 «슬랙 첫 연결이 생각보다 오래 걸려 답답»).
  nowFor: (m: number): string => `${m}분째 하고 있어요`,
  nowLong: '처음 연결은 몇 분 걸려요. 조금만 기다려 주세요. 이 창을 닫아도 계속돼요.',
  nowHelp: 'AI와 대화', nowHelpS: '막힌 곳을 말해 주세요. AI가 이어서 합니다.',
  //  (2026-12-17 상민 «닫고 진행상황확인 화면으로 바꿀 수 있어야») 차례 없는 연결의 진행 화면 — 대화를 ✕ 로 접었을 때의 «지금 할 일».
  talkMeS: '오른쪽 브라우저 위 띠의 부탁을 마치고 [완료]를 눌러 주세요. 나머지는 AI가 합니다.',
  talkAiS: 'AI가 하고 있어요. 도움이 필요하면 여기서 알려 드릴게요.',
  //  (#5999 · 2026-12-15 상민 «이도저도 못하는 상황 만들지 말고») 연결이 끝나지 않았는데 도우미가 닫혔다 — 오류 · 빈 화면 대신 쉬고 있다는 말과 [이어서 하기].
  //  차례 없는 연결은 다 하고 쉬는 것일 수도 있다(화면은 끝을 모른다) — «멈췄다» 고 하지 않는다.
  restK: '잠시 멈춤', restKTalk: '여기까지 했어요', restT: '도우미가 쉬고 있어요',
  restWhat: (w: string): string => `하던 일 · ${w}`,
  restSPlan: (l: string): string => `${l} 연결이 아직 끝나지 않았어요. [이어서 하기]를 누르면 멈춘 단계부터 다시 해요.`,
  restSTalk: '더 할 일이 남았으면 이어서 하기를 눌러 주세요. 다 됐으면 닫아도 돼요.',
  restGo: '이어서 하기', restGoing: '도우미를 다시 부르는 중이에요',
  restFail: (m: string): string => `다시 시작하지 못했어요. ${m}`,
  restNote: '도우미가 마지막으로 한 말', restShort: '도우미가 쉬고 있어요',
  //  하던 일을 사람에게 부르는 이름(차례 없이 맡긴 일).
  whatVia: (l: string): string => `${l} · ChatGPT로 연결`, whatScope: (l: string): string => `${l} 범위 바꾸기`, whatFind: (q: string): string => `${q} 연결`, whatHelp: 'AI에게 부탁한 일',
  //  AI 가 묻는 것(고르기 등) — 대화창이 아니라 이 창의 브라우저 아래에 뜬다(원준 2026-12-11 «AI 창을 볼 일이 없게»).
  nowAsk: ': 골라 주세요', nowAskS: '브라우저 아래에서 골라 주세요. 고르면 AI가 이어서 합니다.', askHead: 'AI가 묻고 있어요',
  //  브라우저를 덮는 판 — 다음 앱으로 넘어갔는데 앞 앱의 끝 화면이 남아 있거나 빈 탭일 때(원준 2026-12-11 «노션 시작했는데 슬랙 끝 화면»).
  coverOpen: (l: string): string => `${l} 여는 중이에요`, coverCheck: (l: string): string => `${l} 연결을 확인하고 있어요`, coverS: 'AI가 다음 화면을 준비하고 있어요',
  //  (#6173) 창은 누르자마자 뜬다 — 세션이 서기 전(보통 몇 초)에는 브라우저 자리에 이 말.
  coverBoot: 'AI가 준비하고 있어요', coverWait: '잠시만 기다려 주세요',
  //  다 끝났을 때 — 한 번만 말한다(머리 · 지금 할 일 · 끝 칸에 같은 말이 세 번 있었다 · 원준 2026-12-11).
  finT: '다 가져왔어요', finTPart: '가져오기를 마쳤어요', finS: '가져온 자료는 AI가 정리해 둘게요.', finHead: '가져오기 완료',
  //  처음 설정의 끝 — 축하 창 → [닫기] → 홈(영상은 처음 설정 중 설치를 기다리며 본다 · 원준 2026-12-14).
  celebT: '환영해요! 준비를 모두 마쳤어요', celebS: '수고하셨어요. 가져온 자료는 AI가 정리하고 있어요.', celebS2: '이제 홈에서 AI에게 일을 시켜 보세요.', celebGo: '닫기',
  trouble: 'AI에게 물어보기', showPlan: '차례 보기', mini: '작게 보기', open: '열기', close: '닫기', skip: '건너뛰기',
  nowK: '내 차례', nowKAi: 'AI가 하는 중', helpCap: '막혔거나 이상해 보이면', helpCapAi: '이 창은 닫아도 계속됩니다', talkHead: '문제 해결 · AI와 대화',
  tagMe: '지금 내 차례', tagAi: 'AI가 조작 중', stepsApp: ['열기', '로그인', '범위 정하기', '첫 수집'], stepsSeat: ['로그인', '확인'],
  //  (#5999) 바로 연결 — AI 없이 사람이 로그인 · 허용만 한다. 허용하면 수집은 서버가 켠다.
  stepsDirect: ['로그인 · 허용', '연결 확인'],
  nowDirect: '에 로그인하고 허용해 주세요', nowDirectS: '오른쪽 브라우저에서 로그인하고 [허용]을 누르면 연결돼요. 수집은 기본 범위로 켜져요(메일이거나 권한이 없으면 따로 켜야 할 수 있어요).',
  //  (#6494) 슬랙은 워크스페이스 주소를 묻지 않는다 — 계정으로 로그인하고 워크스페이스를 고른다(slackLoginSwap).
  nowDirectSlackS: '오른쪽 브라우저에서 슬랙 계정으로 로그인하고, 연결할 워크스페이스를 고른 뒤 [허용]을 누르면 연결돼요. 수집은 기본 범위로 켜져요.',
  //  팀 온보딩의 슬랙은 이 창의 브라우저 칸에 싣지 않는다 — 평소 쓰는 브라우저에서 로그인하고 허용한다(원준 2026-12-23). 안내는 teamSlackGuide 가 세운다.
  slackLate: '슬랙 연결이 확인되지 않았어요. 다시 시도해 주세요.', slackOpenFail: '슬랙 화면을 열지 못했어요. 다시 시도해 주세요.',
  slackOutWaitS: '허용하면 다음 단계로 넘어갑니다.', slackOutS: '브라우저가 열리면 슬랙에 로그인하고 [허용]을 누르세요.',
  directLate: '허용 뒤 1분이 지나도 연결이 확인되지 않았어요. 오른쪽 브라우저에 오류가 보이면 [다시 열기]로 다시 시도해 주세요.',
  //  (#6498) 허용 뒤 이 워크스페이스가 아닌 주소의 콜백에 섰다 — 결과가 이 워크스페이스에 오지 않는다. 1분을 기다리지 않고 바로 알린다.
  directElsewhere: '허용은 마쳤는데 이 워크스페이스가 아닌 주소로 돌아와서 연결이 저장되지 않았어요.',
  //  (#6498 · 2026-12-17 상민 «저장소 연결하기 버튼 떴는데 누를 수 있기 전에 다음 앱으로 넘어가») 코드 저장소 칸은 계정 연결 뒤 이 자리에서 저장소를 고른다.
  codePickT: ' 계정을 연결했어요', codePickS: '저장소별로 자료 수집과 코드 작업을 고르면 다음으로 넘어가요.', codePickGo: '저장소 선택하기', codePickLater: '나중에 고르기',
  coverCode: (l: string): string => `${l} 계정을 연결했어요`, coverCodeS: '왼쪽의 [저장소 선택하기]로 가져올 저장소를 골라 주세요.',
  //  (#6531 · 2026-12-17 상민 «선택할 수 있는 상황이더라도 자동 연결 창 안에서 아웃룩 진행할 때 선택하게») 연결 전용 앱의 계정을 그 앱의 차례에 고른다.
  //   물음 · 까닭 한 줄 · 단추 말은 hub-model.ts askViaWords · askViaButton.
  askViaTurn: '연결할 계정을 골라 주세요', stepsAskVia: ['계정 고르기', '로그인 · 허용', '연결 확인'],
  askViaNone: (l: string): string => `${l}은 지금 연결할 수 있는 계정이 없어서 건너뛰었어요.`,
  coverAskVia: (l: string): string => `${l} 연결 계정을 고르고 있어요`, coverAskViaS: '왼쪽에서 계정을 고르면 이어서 연결해요.',
  //  (#6921) 수집을 허용한 바로 뒤 — AI 가 내 계정으로 직접 읽고 쓰는 허용을 한 번 더 받는다(노션 · 리니어는 두 허용이 따로다).
  nowUse: (l: string): string => `${l}을 한 번 더 허용해 주세요`, nowUseS: '자료 가져오기와 별도로, AI가 대화 중에 내 계정으로 바로 읽고 쓰는 데 필요한 허용이에요. 오른쪽 브라우저에서 워크스페이스를 확인하고 허용해 주세요.',
  nowDirectOpen: ' 여는 중', nowDirectOpenS: '허용 화면을 열고 있어요.',
  nowDirectBack: ' 연결 확인 중', nowDirectBackS: '허용했는지 확인하고 있어요.',
  nowDirectErr: ' 연결을 열지 못했어요', directSkipHint: '[건너뛰기]로 다음 앱으로 넘어갈 수 있어요.',
  directRetry: '다시 열기', needAiRest: 'AI 없이 되는 앱부터 연결할게요. 나머지는 AI 계정을 연결하면 이어서 해요.',
  qNextUp: '다음', connected: ' 연결을 마쳤어요.',
  //  연결된 앱의 서랍
  dOk: '연결됨', dGot: '가져옴', dWhere: '모으는 곳', dWay: '가져오는 길', dLast: '마지막으로 가져온 때', dNone: '아직 가져온 것이 없어요',
  dScope: '범위를 바꾸려면 말로 하세요.', dScopeGo: 'AI에게 바꿔 달라고 하기', dScopeEx: '예: 비공개 채널도 모아 줘',
  pageBack: '가져오기', aiPageT: 'AI 계정', aiPageD: '로그인은 자리마다 따로예요. 내 컴퓨터에서 연 세션은 그 컴퓨터의 로그인을, 중앙 컴퓨터에서 연 세션은 중앙 컴퓨터의 로그인을 씁니다.',
  dAdv: '수집 · 지식 설정 (고급)', dRe: '다시 로그인', dOff: '연결 끊기', dMore: '연결 방법 자세히', dBack: '‹ 요약으로',
  qbar: '가져오는 중', qNext: '다음',
  needAi: 'AI 계정을 먼저 연결해 주세요. 앱 가져오기는 AI가 해요.',
  openFail: '가져오기를 시작하지 못했어요',
  aiNone: '이 서버에는 아직 연결할 수 있는 AI가 없어요. 컴퓨터에 설치해 쓰시는 AI 프로그램(Cursor·Claude Code 등)으로 하시면 됩니다.',
  //  처음 설정 띠
  wNew: '처음 오셨군요', wNewS: '위에서부터 차례로 하면 됩니다. 나중에 다시 와도 이 화면 그대로예요.',
  wBusy: '처음 오셨군요', wBusyS: '설치 · 올리기 · 고르기를 한꺼번에 해 두세요. 전부 뒤에서 이어집니다.',
  wTeam: '팀에 오신 걸 환영해요', wTeamS: '팀이 이어 둔 앱은 바로 씁니다. 쓰는 AI만 연결하면 됩니다.',
  wBack: '이어서 해 주세요', wBackS: '지난번에 AI 연결까지 했어요. 남은 건 둘 다 선택입니다.',
  wAi: 'AI가 준비됐어요', wAiS: '파일과 쓰던 앱을 가져오면 그 자료까지 AI가 압니다. 지금 안 해도 돼요.',
  wAll: '준비가 끝났어요', wAllS: '언제든 왼쪽 가져오기로 다시 오면 이 화면 그대로예요.',
  wChecks: SETUP_STEPS, wOpt: SETUP_OPTIONAL,
  later: '나중에 할게요', home: '홈으로', starting: '준비하고 있어요…',
  //  [나중에 할게요] 확인 — 아직 다 안 끝났고, 끝내면 이 안내로 돌아올 수 없다(원준 2026-12-11). 가져오기 자체는 언제든 된다.
  laterT: '처음 설정을 여기서 끝낼까요?', laterL1: '아직 다 끝나지 않았어요. 지금 끝내면 이 화면에서 가이드의 도움을 받을 수 없어요.',
  laterL2: '다만 이 페이지의 설정은 나중에도 좌측 홈 버튼 하단에 가져오기 버튼에서 똑같이 할 수 있어요.', laterGo: '끝내기', laterBack: '계속하기',
  noAiTitle: 'AI 계정 없이 시작할까요?',
  noAiLines: ['AI 계정을 연결하지 않으면 올린 파일 정리와 자료 수집 뒤의 정리가 시작되지 않습니다.', '나중에 왼쪽 가져오기에서 언제든 연결할 수 있어요.'],
} as const;

const esc = (s: unknown): string => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const M_ICON = {
  key: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="15" r="4"/><path d="M10.9 12.1 19 4"/><path d="m16 7 2.5 2.5"/><path d="m13.5 9.5 2 2"/></svg>',
  drive: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 3.5 18.5 10l-5.8 1.9L10.6 18z"/><path d="m13 12.5 5 5"/></svg>',
  sign: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M3 9h18"/><path d="M9.5 13.5h5"/><path d="M12 16v-5"/></svg>',
  up: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 16V4"/><path d="m7 9 5-5 5 5"/><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/></svg>',
  folder: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="6"/><path d="m20 20-4-4"/></svg>',
  //  폴더 + 도는 화살표 — 계속 가져오는 폴더
  //  폴더 동기화 — 폴더 외곽 + 오른쪽 아래 꽉 찬 원 배지(흰 순환 화살표). 폴더 안에 화살표를 넣으면 21px 에서 뭉개졌다(원준 2026-12-11).
  sync: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 19H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v2"/><circle cx="17.5" cy="17" r="5.5" fill="currentColor" stroke="none"/><g stroke="#fff" stroke-width="1.6"><path d="M15 16.2a2.7 2.7 0 0 1 4.8-.9"/><path d="M20 13.9v1.6h-1.6"/><path d="M20 17.8a2.7 2.7 0 0 1-4.8.9"/><path d="M15 20.1v-1.6h1.6"/></g></svg>',
} as const;
//  (#6584 5판) 라이블리 표시 — 팀 랜딩 창의 머리와 «나머지는 AI가 해요» 칸.
/** 리브 칸의 서버 걸음을 다시 읽는 간격. */
const TEAM_SRV_MS = 6_000;
const CHECK_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3.5 8.5 3 3 6-7"/></svg>';
/** 팀 온보딩의 도구 고르기에서 먼저 보일 앱(로고 열쇠) — 회사에서 흔히 쓰는 차례. */
const TEAM_TOOL_ORDER = ['notion', 'google-drive', 'google-gmail', 'google-calendar', 'google', 'github', 'linear', 'clickup', 'figma', 'outlook', 'onedrive', 'dropbox', 'gitlab'];
const svgNode = (cls: string, svg: string): HTMLElement => { const n = el('span', { class: cls, 'aria-hidden': 'true' }) as HTMLElement; n.innerHTML = svg; return n; };

function aiTile(harness: string): HTMLElement {
  const n = el('span', { class: 'svc-tile cnh-ai-tile', 'data-ai': harness }) as HTMLElement;
  n.innerHTML = AI_LOGO[harness] || '';
  return n;
}
function planIcon(it: PlanItem, on: boolean): HTMLElement {
  return it.kind === 'seat' || it.kind === 'login' ? aiTile(it.icon) : svcTile(it.icon, it.label, on) as HTMLElement;
}
function tileIcon(t: HubTile): HTMLElement {
  return svcTile(t.icon || t.label, t.label, t.tone !== 'soon' && t.tone !== 'err') as HTMLElement;
}

/** ok — 더 받을 승인이 없는 AI(이미 있다 · 서버가 이 사람에게 필요 없다고 했다). have — 실제로 승인돼 있는 AI. */
type HlState = { needed: boolean; ok: string[]; have: string[]; lease?: boolean };
interface Loaded { groups: HubGroups }
/** 자료 정리 자리(헤드리스) — 칸을 그리는 데는 필요 없다. 따로 읽어 늦게 채운다(실측 1초 남짓 · #6065 원준 2026-12-11 «가져오기 로딩이 미친듯이 오래»). */
function loadHl(): Promise<HlState | null> {
  return api('/api/ui/me/headless').then((r: any): HlState | null => {
    if (typeof r?.needed !== 'boolean' || (r.needed && !Array.isArray(r.harnesses))) return null;
    const harnesses = Array.isArray(r.harnesses) ? r.harnesses as any[] : [];
    return {
      needed: r.needed,
      ok: harnesses.filter((h) => h && ((h.connected && !h.failure) || h.needed === false)).map((h) => String(h.key)),
      have: harnesses.filter((h) => h && h.connected && !h.failure).map((h) => String(h.key)),
      //  (#6324) 워크스페이스가 Claude 세션 로그인으로 자료 정리를 돌리게 했나 — 그러면 서버의 Claude 로그인 하나가 승인도 맡는다(서버 기본은 켬).
      lease: r.session_login_allowed !== false,
    };
  }).catch(() => null);
}
/** (#6559) 불러오는 동안의 뼈대 — 다 불러온 화면과 같은 틀 · 같은 폭(AI 칸 | 파일 칸 · 쓰던 앱 칸 넷 줄)으로 선다.
 *  종전에는 공용 뼈대(폭 820 가운데 상자 셋)를 썼는데, 이 화면 폭(1120)과 달라 불러오기가 끝나는 순간 화면이 좌우로 튀었다(원준 2026-12-18 «폭이 안 맞아서 눈에서 티틱거려»).
 *  칸 이름(.cnh-panel · .cnh-gal · data-sec)은 쓰지 않는다 — 그 이름은 다 불러온 칸만 갖는다(찾는 쪽이 뼈대를 잡지 않게). 글은 화면 읽기 프로그램에만 읽힌다. */
function hubSkeleton(): HTMLElement {
  const sk = (cls: string): HTMLElement => el('i', { class: 'cnh-sk ' + cls }) as HTMLElement;
  const head = (): HTMLElement[] => [el('div', { class: 'cnh-sk-ph' }, sk('cnh-sk-h')) as HTMLElement, el('div', { class: 'cnh-sk-pd' }, sk('cnh-sk-l')) as HTMLElement];
  const ai = el('div', { class: 'cnh-sk-panel', 'data-sk': 'ai' }, ...head(), sk('cnh-sk-dev'),
    el('div', { class: 'cnh-sk-cards' }, ...Array.from({ length: 5 }, () => sk('cnh-sk-card'))));
  const files = el('div', { class: 'cnh-sk-panel', 'data-sk': 'files' }, ...head(), sk('cnh-sk-drop'), sk('cnh-sk-sync'));
  const apps = el('div', { class: 'cnh-sk-gal' },
    el('div', { class: 'cnh-gh' }, sk('cnh-sk-gt'), sk('cnh-sk-find')),
    el('div', { class: 'cnh-tiles' }, ...Array.from({ length: 8 }, () => sk('cnh-sk-tile'))));
  return el('div', { class: 'cnh-loading', role: 'status' },
    el('span', { class: 'cnh-sk-cap', text: '가져오기 상태를 불러오는 중…' }),
    el('div', { class: 'cnh-duo', 'aria-hidden': 'true' }, ai, files),
    el('div', { 'aria-hidden': 'true' }, apps)) as HTMLElement;
}
/** 지난번에 읽은 칸 — 가져오기를 다시 열면 이걸 먼저 그리고 새로 읽어 바꾼다(같은 워크스페이스 · 같은 사람만). */
let HUB_LAST: { who: string; groups: HubGroups; hl: HlState | null } | null = null;
/** (#6498) 이 워크스페이스의 콜백 주소(연결 상태 prereq.callback_url) — [허용] 뒤 남의 콜백에 선 것을 바로 가린다. 같은 워크스페이스 · 같은 사람일 때만 쓴다. */
let HUB_CALLBACK: { who: string; url: string | null } | null = null;
const hubCallback = (): string | null => (HUB_CALLBACK && HUB_CALLBACK.who === hubWho() ? HUB_CALLBACK.url : null);
const hubWho = (): string => String(location.host) + ':' + String((state.me && (state.me as { userId?: unknown }).userId) || '');
/** 잠깐 끊긴 답(5xx · 연결 끊김)만 한 번 더 묻는다. 한 번에 포기하면 새로고침한 화면이 예비 목록(다른 이름 · 연결 표시 없음)으로 바뀐다(QA 실측 2026-12-25 #6783). 거절(4xx)은 그대로 둔다. */
const LOAD_AGAIN_MS = 400;
async function twice<T>(ask: () => Promise<T>): Promise<T> {
  try { return await ask(); } catch (e) {
    const st = Number((e as { status?: unknown } | null)?.status) || 0;
    if (st >= 400 && st < 500) throw e;
    await new Promise((r) => setTimeout(r, LOAD_AGAIN_MS));
    return ask();
  }
}
async function loadImportRepos(): Promise<string[] | null> {
  const r = await api('/api/ui/repos').catch(() => null);
  const rows = r?.domainmapRepos ?? r?.repos;
  return Array.isArray(rows) ? rows.map(x => String(x?.clone_url ?? '')) : null;
}
async function loadAll(browser = false): Promise<Loaded> {
  const [ai, status, mine, repos, dbs] = await Promise.all([
    twice(() => api('/api/ui/me/ai-accounts')).then((r: any) => visibleAiRows((Array.isArray(r?.accounts) ? r.accounts : []) as AiAccountRow[])).catch(() => null),
    twice(loadConnectStatus).catch(() => null),
    loadMyApps(),
    loadImportRepos(),
    hasScope('admin')
      ? api('/api/ui/org/db-sources').then((r: any) => (Array.isArray(r?.sources) ? (r.sources as any[]).map((x) => ({ driver: String(x?.driver ?? ''), host: typeof x?.host === 'string' ? x.host : null })) : null)).catch(() => null)
      : Promise.resolve(null),
  ]);
  if (status) HUB_CALLBACK = { who: hubWho(), url: status.prereq.callback_url ?? null };
  return {
    groups: hubTiles({
      //  (#6237) 내 컴퓨터에만 로그인한 AI 도 «연결됨» 이다(aiRowOn) — 세는 수 · 도우미에게 맡길 수 있나(connectWay 의 aiOn)가 이 값을 본다.
      ai: ai ? ai.map((a) => ({ key: a.key, label: AI_BRAND[a.key] || a.label, loggedIn: aiRowOn(a) ? true : a.loggedIn,
        //  (#5999) 중앙(라이블리)의 로그인은 따로 든다 — AI 계정 길의 앱은 그 로그인으로만 읽는다(loginNeed).
        central: a.loggedIn, pc: a.pc?.loggedIn === true })) : null,
      //  (#6539) 구글 한 줄은 지메일 · 구글 드라이브 · 구글 캘린더 세 줄로 나눠 선다(splitAppRows).
      apps: hubApps(status ? status.apps.flatMap((a) => splitAppRows(a)).map((a) => hubAppIn(a, browser)) : null, mine),
      repos, dbs, canDb: hasScope('admin'),
    }),
  };
}

/** 홈의 «이어서 하기» 카드가 보이는 세 걸음 — 처음 설정 띠와 같은 셈(welcomeFace). 못 읽었으면 null. */
export async function welcomeSteps(): Promise<Array<'done' | 'cur' | ''> | null> {
  try {
    const [l, w] = await Promise.all([loadAll(), api('/api/ui/me/welcome') as Promise<{ progress?: unknown } | null>]);
    const n = hubCounts(l.groups);
    const files = Math.max(readGateUpload(readPrior(w?.progress)?.state).uploaded, hubUploadNow().uploaded);
    return welcomeFace({ ai: n.ai, files, apps: n.apps + n.data, team: false }).checks;
  } catch (_) { return null; }
}

/** 처음 설정을 아직 안 끝낸 사람인가 — 처음 설정 주소로 왔거나, 서버가 «처음 설정이 남았다» 고 하고 이 기기에서 끝낸 적이 없다. */
function firstRunOf(onb: boolean): boolean {
  if (onb) return true;
  if (onboardingDone()) return false;
  const me = state.me as { welcome_pending?: boolean } | null | undefined;
  return !!me && me.welcome_pending === true;
}

/**
 * 처음 설정을 «마쳤다» 로 남긴다 — 띠의 [나중에 할게요] · [홈으로] 와 홈 카드의 [닫기] 가 같이 쓴다(#6207).
 *  저장에 실패하면 던진다(부른 쪽이 화면을 그대로 둔다). 화면 이동은 부른 쪽이 정한다.
 */
export async function markSetupDone(): Promise<void> {
  const w: any = await api('/api/ui/me/welcome').catch(() => null);
  const up = laterUpload(hubUploadNow(), readGateUpload(readPrior(w?.progress)?.state));
  await api('/api/ui/me/welcome', { method: 'POST', body: JSON.stringify(hubFinishBody(up)) });
  try { localStorage.setItem(OB_DONE_KEY, '1'); } catch (_) { /* 사파리 프라이빗 */ }
  try { if (state.me) { (state.me as { welcome_pending?: boolean }).welcome_pending = false; (state.me as { first_run?: boolean }).first_run = false; (state.me as { welcome_done?: boolean }).welcome_done = true; } } catch (_) { /* 비치명 */ }
  if (up.uploaded) startSetupWatch();
  skipShareGuideAuto();
  //  옛 안내 카드와 자동 영상이 다음 접속에 뜨지 않게 두 표식을 함께 남긴다.
  await api('/api/ui/me/liv-profile', { method: 'POST', body: JSON.stringify({ share_guide_seen: true, welcome_film_seen: true }) }).catch(() => null);
}

export function renderConnectHub(host: HTMLElement, opts: HubOpts): Hub {
  const onb = opts.mode === 'onboarding';
  const drive = opts.drive || null;
  // 예전 서버의 연결 도우미로 이어갈 때도 새 요청과 재시도에 같은 범위를 전달한다.
  function planSay(it: Parameters<typeof basePlanSay>[0]): string {
    const webGuide = drive?.personalWeb && it.via
      ? ' 사용자는 웹에서 직접 AI 설정을 열 수 있어. 브라우저를 조작하지 말고 연결 상태를 확인해 줘. 연결 전이면 사용자가 설정에서 연결한 뒤 확인을 누르게 하고, 연결 후에는 실제 슬랙 이름을 보여 주고 가져올 채널과 기간을 물어봐. 리브 전용 채널은 제외해 줘.'
      : '';
    return basePlanSay(it) + webGuide;
  }
  const folders = autoFolders();
  let gone = false;
  let groups: HubGroups | null = null;
  let hl: HlState | null = null;
  let firstRun = firstRunOf(onb);
  /** 열린 상세(앱 키 · _git · _db) — 오른쪽 칸. */
  let detail: string | null = null;
  let detailRow: string | null = null;
  /** [직접 연결]로 연 칸 — 그 상세는 AI 에게 맡기지 않는다(연결 화면의 [연결]이 사람이 직접 하는 길). */
  let manualRow: string | null = null;
  let wantPane: string | null = opts.pane || null;
  let painted: string | null | undefined;
  /** AI 계정 페이지가 열렸다(연결한 AI 칸을 눌렀다). */
  let aiPage = false;
  /** 가져오는 중 창 — open(크게) · mini(맨 위 한 줄) · 없음. help — 왼쪽에 세션 대화를 연다. */
  let sheet: 'open' | 'mini' | null = null;
  let noticeSid = opts.noticeSid || '';
  let help = false;
  /** (#6173) 첫 말을 맡기는 중 — 세션이 아직 없어도 창은 먼저 선다(윈도우 피드백 «창 뜨는 게 너무 오래 걸려 · 무조건 먼저 띄우고 로딩»). */
  let booting = false;
  let aiList: DeviceAiList | null = null;
  let busy = false;
  const starting = new Set<string>();
  let handoff = false;
  /** (#6509) 지금 떠 있는 넘김을 받았을 때 맡겨 둔 칸 — 그 넘김의 답은 그 칸의 것이다(사이에 사람이 [건너뛰기] 로 다음 칸으로 넘어갔으면 버린다). */
  let handFor: string | null = null;
  /** 브라우저 탭의 지금 주소('' = 빈 탭) · 열린 AI 물음(이 연결 세션의 요청). */
  let webUrl = '';
  /** (#6584) 도우미가 오기 전에 첫 화면을 미리 연 칸의 열쇠('' = 없다). */
  let primedFor = '', primedPage = '';
  let asks: Ask[] = [];
  /**
   * (2026-12-17 상민 «앱이 바뀌면 상태가 그대로 유지되면 안 되는 거 아닌가») 도우미는 사람마다 하나라, 다른 앱을 맡겨도 그 세션에는 앞 일의 물음이 열린 채 남아 있다.
   *  askRows — 서 있는 세션에서 받은 열린 물음 그대로 · askHold — 새 칸을 맡기는 중(그동안 물음을 보이지 않는다 — 새 일의 물음은 아직 있을 수 없다) ·
   *  askGone — 맡기면서 서버가 내린 앞 일의 물음(clearAsks) — 늦게 온 목록에 섞여 와도 다시 그리지 않는다.
   */
  let askRows: Ask[] = [];
  let askHold = false;
  const askGone = new Set<string>();
  /** (2026-12-17 상민 «닫고 진행상황확인 화면으로 바꿀 수 있어야») 차례 없는 연결에서 사람이 대화를 ✕ 로 접었다 — 진행 화면을 보인다. [AI에게 물어보기] · 새 연결이 다시 편다. */
  let chatOff = false;
  let stood: { sid: string; term: { destroy(): void } | null; web: { destroy(): void } | null; offAsk: () => void } | null = null;
  /** (#5999 · 2026-12-15) 이어서 하기 — 다시 맡기는 중(겹쳐 눌러도 · [완료] 와 겹쳐도 한 번) · 다시 시작하지 못한 까닭(쉬는 중 칸에 한 줄). */
  /** (#5999) 차례 없는 연결이 조용해진 때(0 = 조용하지 않다) — TALK_QUIET_MS 가 차면 닫아 달라고 부른다. 넘김이 걷힌 때(방금 [완료] 를 눌렀다). */
  let quietAt = 0;
  let quietTimer = 0;
  let handEndAt = 0;
  //  (#5999) «바로 연결» 칸의 허용 화면 — 세션 없이 브라우저 칸 하나.
  let stoodPage: { url: string; h: { destroy(): void } } | null = null;
  let poll = 0;
  /** 고른 칸(누른 차례). */
  const picked = new Set<string>();
  /** AI 가 없을 때 [예약] 한 것 — AI 가 연결되면 이어서 시작한다. */
  let reserved = false;
  /** (#6324) 예약해 둔 차례를 AI 카드 팝업의 둘째 걸음이 끝날 때까지 미뤄 두었다. */
  let reservedHeld = false;
  let sending = false;
  /** (#6505) 마지막으로 [건너뛰기] 를 받은 때 · 도우미에게 말을 넣는 사이 건너뛰었나(넣기가 끝나면 곧바로 다음 칸을 맡긴다 — skipCur). */
  let skippedAt = 0;
  let skipWhileSending = false;
  let modalOpen = false;
  let seatTried = false;
  let pendingTold = false;   // (#6324) [홈으로] 가 팝업의 남은 걸음을 한 번 알렸다(seatTried 와 따로 — 승인 창 판정에 섞지 않는다)
  /**
   * (#6324) 팝업이 로그인을 받는 동안 미뤄 둔 차례 — 무엇을 미뤘나(sig: 골라 둔 칸들 · 그 칸 하나)와 그 칸([연결] 로 미뤘으면).
   *  같은 것을 다시 누르면 그대로 세운다(한 번만 알린다). 고른 것이 바뀌면 새로 미룬다. 팝업이 끝나면 reloadTiles 가 이어서 세운다(releaseHeld).
   */
  let held: { sig: string; tile: HubTile | null } | null = null;
  let pendingTake: string[] = takeKeys((opts.take ?? []).join(','));
  let auto: AutoFolder[] = [];
  /** 처음 읽을 때 이미 AI 가 있었나 — 처음 설정 띠의 «이어서 해 주세요». null 이면 아직 안 읽었다. */
  let aiAtLoad: boolean | null = null;
  /** 처음 온 사람이 이 화면을 처음 열 때 이미 연결돼 있던 앱 — 팀이 이어 둔 것(초대받은 사람 · 시안 «팀이 연결함»). */
  let teamKeys = new Set<string>();

  //  (#6518) 페이지가 새로 실렸다(앱 업데이트 재시작 · 새로고침) — 이 페이지에서 처음 서는 가져오기가 적어 둔 차례를 되살린다. 그 뒤는 종전 길 그대로다
  //   (아래: 사라진 세션 · 다 끝난 차례는 걷고, 남은 차례는 접힌 띠로 선다 — 페이지가 내려갈 때 창을 크게 펴 두었으면 크게).
  let restoredView: HubRunView | undefined;
  if (drive) { runKeep = true; restoredView = restoreRun(); }
  // 새 탭에서 다른 창의 승인을 덮지 않는다. 서버에서 로그인 완료를 먼저 확인하고
  // 아직 끝나지 않았다면 본인이 다시 AI를 고를 때만 기기 인증을 요청한다.
  if (drive?.personalWeb && restoredView && personalMark() && RUN.plan.length &&
      !RUN.sessionId && RUN.plan.every(it => it.kind === 'login')) {
    resetHubRun();
    restoredView = undefined;
  }
  //  (#5999 · 2026-12-15) 사라진 세션의 차례는 걷는다 — 다만 연결이 끝나지 않았고 셸이 «떠 있나» 를 알려 줄 수 있으면(drive.alive) 걷지 않고
  //   «도우미가 쉬고 있어요» 로 남긴다(다시 열었을 때 막다른 화면 대신 [이어서 하기]). 방금 맡긴 세션은 아직 목록에 없을 수 있어 그대로 둔다(잠깐 뒤 다시 본다).
  {
    const lost = !!RUN.sessionId && drive?.exists?.(RUN.sessionId) === false;
    const open = planLive() || (RUN.talk && RUN.plan.length === 0);
    //  (#6783 · 원준 2026-12-25) 처음 설정 중인 팀 차례는 리브 칸이 끝나도 걷지 않는다 — 끝 흐름(사원증 ~ 슬랙에서 부르기)이 남았다. 걷으면 새로고침 한 번에 일반 가져오기 화면으로 나간다.
    const ending = firstRun && planOver() && (RUN.done.has(TEAM_AGENT_ITEM_KEY) || teamNeedsAi());   // (#6894 1번) AI 계정 없이 끝난 화면도 그대로 선다
    if (ending) { if (lost) RUN.closed = RUN.sessionId; sheet = 'open'; }
    else if (planOver() || (lost && !(drive?.alive && open))) resetHubRun();
    else if (lost && RUN.closed !== RUN.sessionId && (RUN.seen === RUN.sessionId || Date.now() - RUN.sentAt >= REST_GRACE_MS)) RUN.closed = RUN.sessionId;
  }
  //  가져오는 중이던 차례가 남아 있으면 창은 작게 접힌 채로 선다(탭을 오가도 맨 위 한 줄이 남는다).
  //  (#5999) 떠나기 전에 주소를 못 받았거나 받은 주소가 오래됐으면 그 칸을 다시 시작한다(첫 읽기 뒤 advance 가 주소를 새로 받는다).
  if (planLive() && directStale(RUN.direct, Date.now())) { RUN.direct = null; RUN.sent = null; }
  //  (#5999) «바로 연결» 만 도는 차례는 세션이 없다 — 그 차례도 접힌 띠로 선다(안 그러면 돌아왔을 때 창도 띠도 없다).
  if (planLive() && (RUN.sessionId || RUN.plan.some((i) => i.way === 'direct' || i.kind === 'login' || i.kind === 'seat'))) sheet = 'mini';
  //  (#5999 · 2026-12-15) 차례 칸 없이 말만 맡긴 창(RUN.talk)은 접힌 띠가 없다(띠는 차례의 진행을 보이는 자리다) — 그래서 크게 다시 세운다.
  //   그 창에는 로그인 넘김의 [완료] 가 있을 수 있다: 다시 세우지 않으면 사람이 누를 자리가 없고 도우미는 기다리다 멈춘다.
  //   사라진 세션(위에서 걷었다)은 다시 세우지 않는다. 차례가 살아 있으면 띠가 먼저다(위).
  //   닫힌 세션(RUN.closed)이어도 다시 세운다 — 사람이 그만두지 않은 연결이다: 대화 대신 «도우미가 쉬고 있어요» 와 [이어서 하기] 가 선다(restNow).
  else if (RUN.talk && RUN.sessionId && sheet !== 'open') { sheet = 'open'; help = true; }
  else RUN.talk = false;
  //  (#6518) 되살린 차례 — 페이지가 내려갈 때 창을 크게 펴 두었으면 크게 다시 세운다(신고 «연결 화면도 닫히고»). 접어 두었으면 띠 그대로다.
  //  (#6783 · 원준 2026-12-24 «작게보기 싹 다 빼버려») 처음 설정 중인 팀 차례는 접힌 모양이 없다 — 돌아와도 창이 그대로 선다.
  let personalMode = RUN.plan.length > 0 && personalMark();
  if (sheet === 'mini' && (restoredView === 'open' || (firstRun && teamRun()) || personalMode)) sheet = 'open';

  /* ── 뼈대 ── */
  const ph = (title: string, chip: HTMLElement | null, right: HTMLElement | null): HTMLElement =>
    el('div', { class: 'cnh-ph' }, el('h2', { text: title }), chip, right) as HTMLElement;

  //  처음 설정 띠
  const wT = el('div', { class: 'cnh-w-t' }) as HTMLElement;
  const wS = el('div', { class: 'cnh-w-s' }) as HTMLElement;
  const wChecks = el('div', { class: 'cnh-w-checks' }) as HTMLElement;
  const wBtn = el('button', { class: 'btn cnh-w-btn', type: 'button' }) as HTMLButtonElement;
  const welcome = el('section', { class: 'cnh-welcome', 'aria-label': '처음 설정' }, el('div', { class: 'cnh-w-txt' }, wT, wS), wChecks, wBtn) as HTMLElement;
  welcome.hidden = true;

  //  머리 — 웹에서는 고급 설정을 걷는다(시안 «브라우저에서 연 가져오기» — 보기와 파일 올리기만).
  const advLink = el('a', { class: 'btn btn-ghost btn-sm cnh-adv', href: collectorSettingsHref(), text: HUB_COPY.advanced }) as HTMLElement;
  advLink.hidden = !drive;
  const head = el('header', { class: 'cnh-hd' }, el('h1', { class: 'cnh-title', tabindex: '-1', text: HUB_COPY.title }), el('div', { class: 'cnh-hd-r' }, advLink, appPropertiesButton('connect', HUB_COPY.title))) as HTMLElement;
  const lede = el('p', { class: 'cnh-lede', text: HUB_COPY.lede }) as HTMLElement;
  //  손볼 것 — 맨 위 한 줄(다시 로그인 · 범위 정하기 · 멈춘 수집). 같은 수가 레일의 가져오기 배지다.
  const attn = el('div', { class: 'cnh-attn-list' }) as HTMLElement;
  //  (#6559) 손볼 것을 읽기 전에는 숨겨 둔다 — 빈 줄의 아래 여백(18)이 불러오는 동안의 뼈대를 밀어 내렸다가, 다 불러오면 칸이 그만큼 올라가 튀었다.
  attn.hidden = true;
  //  가져오는 중을 접었을 때의 한 줄
  const qbar = el('button', { class: 'cnh-qbar', type: 'button', onclick: () => openSheet() }) as HTMLButtonElement;
  qbar.hidden = true;
  //  웹 — 앱 가져오기는 앱에서. [Lively 앱 열기] 로 곧바로 넘어간다.
  const webNoteSub = el('span', { class: 'cnh-note-s', text: HUB_COPY.webNoteS }) as HTMLElement;
  const webNote = !drive ? el('div', { class: 'cnh-note' },
    el('span', { class: 'cnh-note-txt' }, el('b', { text: HUB_COPY.webNote }), ' ', webNoteSub),
    el('button', { class: 'btn btn-primary btn-sm cnh-note-go', type: 'button', text: HUB_COPY.webOpen, onclick: () => openInApp([], webNoteSub) })) as HTMLElement : null;

  //  AI 칸
  const aiHost = el('div', { class: 'ob-opt-cards ob-ai', id: 'cnhAiList' }, el('p', { class: 'ob-q-help', text: '이 서버에서 쓸 수 있는 AI를 보고 있어요.' })) as HTMLElement;
  //  웹의 AI [연결] 은 그대로 둔다 — 서버의 AI 를 코드로 로그인하는 길이라 앱 없이도 된다(앱으로 넘기는 것은 쓰던 앱 가져오기뿐).
  //  (#6237) 중앙 컴퓨터 로그인 자리의 띠 — 왜 여기 왔나 · 무엇을 하나 · 어디로 돌아가나(paintCentral).
  const aiCentral = el('div', { class: 'cnh-central', role: 'status', 'aria-live': 'polite', hidden: true }) as HTMLElement;
  const deviceSelector = el('div', { class: 'cnh-device-selector' }) as HTMLElement;
  const deviceManage = el('button', { type: 'button', class: 'cnh-device-manage', onclick: () => openMeModal({ tab: 'computer' }) }, icon('gear', 'cnh-device-manage-ic'), '기기 관리');
  const secAi = el('section', { class: 'cnh-panel', 'data-sec': 'ai' },
    ph(HUB_COPY.sAi, null, deviceManage), el('p', { class: 'cnh-pd', text: HUB_COPY.aiPd }),
    aiCentral,
    deviceSelector, el('div', { class: 'ob-root cnh-ai' }, aiHost)) as HTMLElement;

  //  파일 칸
  const upStat = el('p', { class: 'cnh-up-stat', role: 'status', 'aria-live': 'polite' }) as HTMLElement;
  const fileList = el('div', { class: 'cnh-files' }) as HTMLElement;
  const autoList = el('div', { class: 'cnh-auto' }) as HTMLElement;
  let folderDialog: HTMLDialogElement | null = null;
  const takeFiles = (items: UpItem[]): void => {
    if (gone) return;
    const n = hubUploadAdd(items.map((u) => ({ file: u.file as File, rel: u.rel })));
    if (!n) toast(HUB_COPY.filesNone);
  };
  const pickFiles = (dir: boolean): void => {
    //  [폴더째 올리기] 는 앱에서도 한 번 올리기다 — 계속 가져오는 것은 아래 «자동으로 가져올 폴더» 줄에서 따로 정한다.
    const inp = document.createElement('input');
    inp.type = 'file'; inp.multiple = true; inp.hidden = true;
    if (dir) inp.setAttribute('webkitdirectory', '');
    inp.addEventListener('change', () => { takeFiles(upFromInput(inp)); inp.remove(); });
    inp.addEventListener('cancel', () => inp.remove());
    document.body.append(inp); inp.click();
  };
  const canDir = !!folders || upDirSupported();
  const upDrop = el('div', { class: 'cnh-drop' },
    svgNode('cnh-drop-ic', M_ICON.up),
    el('b', { text: HUB_COPY.filesDrop }),
    el('div', { class: 'cnh-drop-btns' },
      el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: HUB_COPY.filesPick, 'data-up': 'files', onclick: () => pickFiles(false) }),
      canDir ? el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: HUB_COPY.dirPick, 'data-up': 'dir', onclick: () => pickFiles(true) }) : null)) as HTMLElement;
  upDropZone(upDrop, upDrop, (items) => takeFiles(items));
  //  파일이 있으면 끌어 놓는 자리는 한 줄로 접힌다(시안 «파일을 더 끌어 놓거나 폴더째 올리기»).
  //  올린 파일 창 — 잘못 올린 것을 보고 지운다(원준 2026-12-11 «잘못 누르면 되돌릴 수가 없고 여기서 삭제할 수도 없고»).
  const upMoreN = el('button', { class: 'btn btn-ghost btn-sm cnh-more-n', type: 'button', 'data-up': 'see', text: HUB_COPY.filesSee, onclick: () => { void openUploadFiles(); } }) as HTMLButtonElement;
  const upMore = el('div', { class: 'cnh-more' },
    svgNode('cnh-more-ic', M_ICON.folder),
    el('span', {}, HUB_COPY.filesMore + ' ',
      el('button', { class: 'cnh-link', type: 'button', text: HUB_COPY.filesPick, 'data-up': 'files', onclick: () => pickFiles(false) }),
      canDir ? el('span', { text: ' · ' }) : null,
      canDir ? el('button', { class: 'cnh-link', type: 'button', text: HUB_COPY.dirPick, 'data-up': 'dir', onclick: () => pickFiles(true) }) : null),
    upMoreN) as HTMLElement;
  upDropZone(upMore, upMore, (items) => takeFiles(items));
  upMore.hidden = true;
  //  처음 설정의 파일 걸음을 마치는 단추 — 파일을 올렸거나 폴더를 정한 뒤에만 선다(그 전에는 말풍선의 [건너뛰기]).
  const filesNext = el('button', { class: 'btn btn-primary cnh-next-go', type: 'button', 'data-up': 'next' },
    el('span', { text: HUB_COPY.tourNext }), el('span', { 'aria-hidden': 'true', glyph: '→' })) as HTMLButtonElement;
  const filesNextRow = el('div', { class: 'cnh-next' }, filesNext) as HTMLElement;
  filesNextRow.hidden = true;
  const filesR = el('span', { class: 'cnh-ph-r', text: HUB_COPY.wOpt }) as HTMLElement;
  //  자동으로 가져올 폴더 — 앱에서만(이 컴퓨터의 폴더를 앱이 지켜본다). 한 번 올리기와 모양부터 다르게: 아이콘 · 설명 · [폴더 정하기].
  const syncGo = el('button', { class: 'btn btn-sm cnh-sync-go', type: 'button', 'data-up': 'auto', text: HUB_COPY.syncGo, onclick: () => { if (!folders) { openInApp([], webNoteSub); } else if (auto.length) { showFolders(); } else { void pickAuto(); } } }) as HTMLButtonElement;
  const syncRow = el('div', { class: 'cnh-sync' },
    svgNode('cnh-sync-ic', M_ICON.sync),
    el('div', { class: 'cnh-sync-m' }, el('b', { text: '폴더 동기화' }), el('span', { text: HUB_COPY.syncD })),
    syncGo) as HTMLElement;
  const secFiles = el('section', { class: 'cnh-panel', 'data-sec': 'files' },
    ph(HUB_COPY.sFiles, null, filesR), el('p', { class: 'cnh-pd', text: HUB_COPY.filesPd }),
    //  한 번 올리기(왼쪽)와 자동으로 가져올 폴더(오른쪽 · 앱에서만)를 한 칸 안에 나란히 둔다 — 같은 «파일» 이지만 하는 일이 달라 자리부터 나눈다(원준 2026-12-11).
    el('div', { class: 'cnh-fcols' },
      el('div', { class: 'cnh-fcol' }, upDrop, fileList, upMore, upStat),
      syncRow),
    filesNextRow) as HTMLElement;

  //  쓰던 앱 · 코드 저장소 · 데이터베이스 — 같은 칸 모양. 머리에 거르기(전체 · 협업 · 문서 · 코드 · 데이터베이스)와 앱 찾기.
  type Filter = 'all' | 'work' | 'code' | 'db';
  let filter: Filter = 'all';
  let query = '';
  const chip = (k: Filter, t: string): HTMLButtonElement => el('button', { class: 'cnh-fchip', type: 'button', 'data-f': k, 'aria-pressed': k === filter ? 'true' : 'false', text: t,
    onclick: () => { filter = k; paintTiles(); } }) as HTMLButtonElement;
  const chips = { all: chip('all', HUB_COPY.fAll), work: chip('work', HUB_COPY.fWork), code: chip('code', HUB_COPY.fCode), db: chip('db', HUB_COPY.fDb) };
  const findIn = el('input', { class: 'cnh-find-in', type: 'search', placeholder: HUB_COPY.find, 'aria-label': HUB_COPY.find, autocomplete: 'off' }) as HTMLInputElement;
  findIn.addEventListener('input', () => { query = findIn.value.trim(); paintTiles(); });
  findIn.addEventListener('keydown', (e) => { if (e.key === 'Enter' && query && !matchAny()) { e.preventDefault(); askFind(); } });
  const find = el('label', { class: 'cnh-find' }, svgNode('cnh-find-ic', M_ICON.search), findIn) as HTMLElement;
  const appGrid = el('div', { class: 'cnh-tiles' }) as HTMLElement;
  const codeGrid = el('div', { class: 'cnh-tiles' }) as HTMLElement;
  const dbGrid = el('div', { class: 'cnh-tiles' }) as HTMLElement;
  const helpBtn = el('button', { class: 'btn btn-ghost btn-sm cnh-help', type: 'button', text: HUB_COPY.askAi }) as HTMLButtonElement;
  const findNone = el('p', { class: 'cnh-find-none' }, el('span', { class: 'cnh-find-q' }), el('span', { text: ' ' + HUB_COPY.findNone + ' ' }), helpBtn) as HTMLElement;
  findNone.hidden = true;
  const ownAi = el('div', { class: 'cnh-ownai' }) as HTMLElement;
  ownAi.hidden = true;
  //  (#6539) 코드 저장소 · 데이터베이스는 묶음이 따로다 — 이름표 하나에 두 묶음을 섞지 않는다.
  const secCode = el('div', { class: 'cnh-data', 'data-sec': 'code' }, el('div', { class: 'cnh-grp', text: HUB_COPY.sCode }), codeGrid) as HTMLElement;
  const secDb = el('div', { class: 'cnh-data', 'data-sec': 'db' }, el('div', { class: 'cnh-grp', text: HUB_COPY.sDb }), dbGrid) as HTMLElement;
  const secApps = el('section', { class: 'cnh-gal', 'data-sec': 'apps' },
    el('div', { class: 'cnh-gh' }, el('h2', { text: HUB_COPY.sApps }), el('span', { class: 'cnh-gh-s', text: HUB_COPY.appsHint }),
      el('div', { class: 'cnh-fchips', role: 'group', 'aria-label': '거르기' }, chips.all, chips.work, chips.code, chips.db), find),
    appGrid, findNone, ownAi, secCode, secDb) as HTMLElement;

  //  처음 설정 — AI 칸만 밝히고 나머지는 흐린다(AI 가 없는 동안). 안내는 AI 칸 바로 위 말풍선 하나 · [나중에] 는 밝힘만 걷는다(이 화면에 남는다).
  const spotLater = el('button', { class: 'cnh-coach-later', type: 'button', text: HUB_COPY.spotLater }) as HTMLButtonElement;
  const coachN = el('span', { class: 'cnh-coach-n', 'aria-hidden': 'true' }) as HTMLElement;
  const coachT = el('b', { class: 'cnh-coach-t', text: HUB_COPY.spotT }) as HTMLElement;
  const coachS = el('span', { class: 'cnh-coach-s' }) as HTMLElement;
  const coach = el('div', { class: 'cnh-coach', role: 'note' }, coachN, el('span', { class: 'cnh-coach-m' }, coachT, coachS), spotLater) as HTMLElement;
  coach.hidden = true;
  const loading = hubSkeleton();
  const body = el('div', { class: 'cnh-body' }, coach, el('div', { class: 'cnh-duo' }, secAi, secFiles), secApps) as HTMLElement;
  body.hidden = true;
  //  상세 — 한 페이지(원준 2026-12-11 «오른쪽에서 튀어나오는 칸 말고, 가져오기 전 외부 앱 연결 화면처럼»).
  //   앱을 누르면 이 화면 자리에 그 앱의 상세(옛 외부 앱 연결의 앱 상세 그대로)가 서고, 맨 위 [← 가져오기] 로 돌아온다.
  //   연결한 AI 를 누르면 AI 계정 표(내 컴퓨터 · 중앙 컴퓨터의 로그인)가 선다.
  const pageBack = el('button', { class: 'cnh-page-back', type: 'button' }, el('span', { 'aria-hidden': 'true', glyph: '←' }), el('span', { text: HUB_COPY.pageBack })) as HTMLButtonElement;
  const detailBox = el('div', { class: 'cnh-page-body' }) as HTMLElement;
  const page = el('div', { class: 'cnh-page' }, pageBack, detailBox) as HTMLElement;
  page.hidden = true;
  const wrap = el('div', { class: 'cnh-wrap' }, welcome, head, lede, attn, qbar, webNote, loading, body, page) as HTMLElement;
  const scroll = el('div', { class: 'cnh-scroll' }, wrap) as HTMLElement;

  //  아래 띠 — 고른 칸
  const selLogos = el('div', { class: 'cnh-sel-logos', 'aria-hidden': 'true' }) as HTMLElement;
  const selNames = el('b', { class: 'cnh-sel-n' }) as HTMLElement;
  const selSub = el('div', { class: 'cnh-sel-s' }) as HTMLElement;
  const selOff = el('button', { class: 'btn btn-ghost cnh-sel-off', type: 'button', text: HUB_COPY.selOff }) as HTMLButtonElement;
  const selManual = el('button', { class: 'btn btn-ghost cnh-sel-manual', type: 'button', text: HUB_COPY.selManual, title: HUB_COPY.selManualT }) as HTMLButtonElement;
  selManual.hidden = true;
  const selGo = el('button', { class: 'btn btn-primary cnh-sel-go', type: 'button' }) as HTMLButtonElement;
  const selbar = el('div', { class: 'cnh-selbar', role: 'region', 'aria-label': '고른 앱' }, selLogos, el('div', { class: 'cnh-sel-txt' }, selNames, selSub), selOff, selManual, selGo) as HTMLElement;
  selbar.hidden = true;

  //  오른쪽에서 열리는 상세

  //  가져오는 중 — 덮는 창. 머리: 지금 앱 · 단계(열기 · 로그인 · 범위 정하기 · 첫 수집) · [작게 보기].
  //   왼쪽: 지금 할 일 · 이번에 가져오는 것 · 맨 아래 [문제가 있어요](누르면 왼쪽이 AI 와의 대화로 바뀐다). 오른쪽: AI 가 조작하는 브라우저.
  const sheetLogo = el('span', { class: 'cnh-sh-logo' }) as HTMLElement;
  const sheetName = el('b', { class: 'cnh-sh-name' }) as HTMLElement;
  const sheetSteps = el('ol', { class: 'cnh-steps', 'aria-label': '단계' }) as HTMLElement;
  const troubleBtn = el('button', { class: 'btn cnh-trouble', type: 'button', text: HUB_COPY.trouble }) as HTMLButtonElement;
  const troubleCap = el('span', { class: 'cnh-help-cap' }) as HTMLElement;
  const helpFoot = el('div', { class: 'cnh-help-foot' }, troubleCap, troubleBtn) as HTMLElement;
  const miniBtn = el('button', { class: 'btn btn-sm cnh-mini', type: 'button', text: HUB_COPY.mini }) as HTMLButtonElement;
  const nowHost = el('div', { class: 'cnh-now' }) as HTMLElement;
  const nowTime = el('p', { class: 'cnh-now-time', role: 'status' }) as HTMLElement;
  let nowTick: number | undefined;
  const planHost = el('section', { class: 'cnh-plan', 'aria-label': HUB_COPY.planLabel }) as HTMLElement;
  //  (#5999) 지금 상태(알리미) — 대화 전체 대신 AI 가 사람에게 한 마지막 말 하나. (#6173) 말 걸기 칸은 걷었다 — 답은 [AI에게 물어보기] 로.
  const noteText = el('p', { class: 'cnh-note-t' }) as HTMLElement;
  const noteHead = el('p', { class: 'cnh-note-h', text: HUB_COPY.noteHead }) as HTMLElement;
  const noteHost = el('section', { class: 'cnh-note', 'aria-label': HUB_COPY.noteHead, role: 'status', hidden: true }, noteHead, noteText) as HTMLElement;
  let note: HelperNote | null = null;
  let noteTimer: number | undefined;
  //  이어 읽기 자리(그 세션 것) · 읽는 중이면 다음 판을 건너뛴다(같은 구간을 두 번 덧붙이지 않게).
  let noteFeed: NoteFeed = noteFeedEmpty();
  let noteFeedSid = '';
  let noteReading = false;
  //  (#6509) 이 화면이 그 세션의 기록을 한 번이라도 다 읽었나 — 안 읽은 채 누른 [못 해요] 는 «그때의 말» 을 모른다(첫 읽기가 기준을 정한다).
  let noteSeen = false;
  //  기록이 마지막으로 자란 때(화면 시계) — «말 뒤 조용함» 은 이 값으로 잰다(줄의 시각과 화면 시계를 빼지 않는다).
  let noteGrewAt = 0;
  const talkX = el('button', { class: 'cnh-talk-x', type: 'button', 'aria-label': HUB_COPY.showPlan, glyph: '✕' }) as HTMLButtonElement;
  const talkHead = el('div', { class: 'cnh-talk-h' }, el('b', { text: HUB_COPY.talkHead }), talkX) as HTMLElement;
  const termHost = el('div', { class: 'cnh-term' }) as HTMLElement;
  const webTabs = el('div', { class: 'cnh-tabs', role: 'group', 'aria-label': '가져오기 브라우저 탭' }) as HTMLElement;
  const webTag = el('span', { class: 'cnh-web-tag' }) as HTMLElement;
  const webHost = el('div', { class: 'cnh-web' }) as HTMLElement;
  //  덮는 판 — 앞 앱의 끝 화면 · 빈 탭 대신 «○○ 여는 중이에요». 덮는 동안 페이지 자리는 visibility:hidden(층이 페이지를 뒤로 숨긴다).
  const coverT = el('b', { class: 'cnh-cover-t' }) as HTMLElement;
  const coverS = el('span', { class: 'cnh-cover-s', text: HUB_COPY.coverS }) as HTMLElement;
  const webCover = el('div', { class: 'cnh-web-cover', role: 'status', hidden: true },
    el('span', { class: 'cnh-cover-ic', 'aria-hidden': 'true' }), coverT, coverS) as HTMLElement;
  //  AI 가 묻는 것 — 브라우저 바로 아래. 대화창을 열지 않고 여기서 답한다.
  const askList = el('div', { class: 'cnh-ask-list liv-askdock' }) as HTMLElement;
  const askSafe = el('ul', {}) as HTMLElement;
  const askDock = el('section', { class: 'cnh-ask', hidden: true, 'aria-label': HUB_COPY.askHead },
    el('p', { class: 'cnh-ask-h' }, el('span', { class: 'cnh-q-dot', 'aria-hidden': 'true' }), HUB_COPY.askHead),
    //  (#6584) 팀 랜딩 차례에서는 물음이 브라우저 창 한가운데의 창으로 선다 — 그 창의 머리(리브 얼굴 · 안심 두 줄). 그 밖의 가져오기에서는 보이지 않는다(CSS).
    el('div', { class: 'cnh-ask-team' }, livFace('cnh-liv-lg'), el('b', { text: HUB_COPY.teamAskT }),
      askSafe),
    askList) as HTMLElement;
  const webFrame = el('div', { class: 'cnh-web-frame' }, el('div', { class: 'cnh-web-bar' }, webTabs, webTag), webHost, webCover, askDock, el('div', { class: 'cnh-web-glow', 'aria-hidden': 'true' })) as HTMLElement;
  const sheetEl = el('div', { class: 'cnh-sheet', role: 'dialog', 'aria-modal': 'false', 'aria-label': HUB_COPY.qbar },
    el('div', { class: 'cnh-sh-h' }, el('span', { class: 'cnh-sh-ttl' }, sheetLogo, sheetName), sheetSteps, el('div', { class: 'cnh-sh-r' }, miniBtn)),
    el('div', { class: 'cnh-sh-b' }, el('aside', { class: 'cnh-sh-left' }, talkHead, nowHost, noteHost, planHost, termHost, helpFoot), webFrame)) as HTMLElement;
  /** (#5999) AI 로그인 차례의 자리 — 브라우저 대신 선다. 로그인 칸은 새로 만들지 않는다: 이 페이지의 AI 목록(aiHost)을 그동안 여기로 옮겨 그 AI 의 줄만 보인다. */
  const loginBox = el('div', { class: 'cnh-login ob-root cnh-ai', hidden: true }) as HTMLElement;
  /** 자료 정리 승인 칸의 자리 — 같은 창의 둘째 걸음. 부품은 [AI 계정 연결] 의 것 그대로다(me-ai headlessLoginPanel). */
  const seatBox = el('div', { class: 'cnh-seat ob-ai' }) as HTMLElement;
  loginBox.append(seatBox);
  let seatP: { key: string; stop(): void } | null = null;
  webFrame.after(loginBox);
  /** (#6584 5판) 팀 랜딩 차례의 로그인 머리 — «평소 쓰는 브라우저에서» 창 그림. 로그인 칸(aiHost) 위에 선다. 그림일 뿐이다(누를 것은 [다른 AI 계정 고르기] 하나). */
  const teamLoginHead = el('div', { class: 'cnh-tlh', hidden: true }) as HTMLElement;
  loginBox.prepend(teamLoginHead);
  const teamHeadFollow = (e: Event): void => {
    const li = (e.target as HTMLElement | null)?.closest?.('.ob-gs') as HTMLElement | null;
    if (!li || teamLoginHead.contains(li)) return;
    //  [브라우저 열기] 를 눌렀거나 코드 칸을 쓰기 시작했다 — 이제 코드 붙여넣는 칸이 할 일이다. 브라우저에서 돌아왔을 때 그 칸이 이미 서 있다.
    if (li.dataset.step === '3' || (li.dataset.step === '1' && (e.target as HTMLElement).closest('button, a'))) teamDemoPhase('out');
  };
  //  focusin 은 듣지 않는다 — 칸이 설 때 코드 칸이 저절로 초점을 받아, 누르기도 전에 둘째 걸음으로 넘어간다.
  loginBox.addEventListener('click', teamHeadFollow); loginBox.addEventListener('input', teamHeadFollow);
  /** (#6584 5판) 팀 랜딩 차례의 AI 계정 고르기 — 로그인 칸이 서기 전의 자리(Claude · ChatGPT 중 하나). */
  const teamPickBox = el('div', { class: 'cnh-tpick', hidden: true }) as HTMLElement;
  loginBox.after(teamPickBox);
  /** (#6584 5판 03) 팀 랜딩 차례의 첫 카드 — 고르기보다 먼저 한 번 선다. [초대하기] 를 누르면 걷히고 이 기기에서는 다시 서지 않는다. */
  const teamIntroBox = el('div', { class: 'cnh-tintro', hidden: true }) as HTMLElement;
  teamPickBox.after(teamIntroBox);
  const TEAM_INTRO_STORE = 'lively_team_intro';
  let teamIntroSeen = ((): boolean => { try { return localStorage.getItem(TEAM_INTRO_STORE) === hubWho(); } catch (_) { return false; } })();
  /**
   * 사람이 이 창에서 AI 계정을 골랐다 — 고르기 전에는 로그인 칸을 열지 않는다. 로그인 칸의 [이전] 이 고르기로 되돌린다(teamRepick).
   *  이 값은 «고른 뒤 로그인 칸이 서기까지» 만 잇는다. 그 밖은 저장되는 차례(RUN)에서 읽는다(teamPickNow) — 화면을 새로 세워도 · 새로고침해도 같다:
   *  로그인 칸을 이미 열었으면(RUN.loginRun) 고른 것이고, 건너뛴 로그인 칸이 있으면 남은 것이 하나라 묻지 않는다.
   */
  let teamPicked = false;
  /** (#6894 1번) AI 계정 없이 끝난 화면의 [AI 계정 연결하기] 로 고르기를 열었다 — 고르기의 [이전] 은 첫 카드가 아니라 그 끝 화면으로 돌아간다. */
  let teamFromNeed = false;
  const teamBackBtn = el('button', { class: 'cnh-tlh-back cnh-prev', type: 'button', hidden: true, text: TEAM_UI_COPY.prev, onclick: () => { if (personalRun()) personalBack(); else teamRepick(); } }) as HTMLElement;
  //  로그인 칸이 아직 안 왔다 — 창이 열린 그때부터 상자와 도는 표시가 선다(#6911 «늦게 뜨고 로딩되는 느낌이 없음»). 칸이 오면 걷힌다(connect.css :has).
  loginBox.append(teamBackBtn, el('div', { class: 'cnh-tlh-sk', role: 'status', 'aria-label': HUB_COPY.teamPrep }, ...[0, 1, 2].map((i) => el('span', {}, el('i'), i ? el('u') : el('b', { text: HUB_COPY.teamPrep })))));
  /** (#6584) 리브가 화면을 움직이기 시작할 때 한 번 서는 안내 — 오른쪽 브라우저 창 한가운데. [알겠어요] 를 누르면 이 기기에서는 다시 서지 않는다. 일은 멈추지 않는다. */
  const TEAM_NOTICE_STORE = 'lively_team_ainotice';
  let teamNoticeSeen = ((): boolean => { try { return localStorage.getItem(TEAM_NOTICE_STORE) === hubWho(); } catch (_) { return false; } })();
  const teamNotice: HTMLElement = teamNoticeCard(() => {
    teamNoticeSeen = true;
    try { localStorage.setItem(TEAM_NOTICE_STORE, hubWho()); } catch (_) { /* 비치명 */ }
    teamNotice.hidden = true;
    paintCover();   // 가려 둔 페이지를 보인다
  });
  teamNotice.hidden = true;
  webFrame.append(teamNotice);
  /** 서버가 리브 설치를 마치는 동안(teamFinishDirect) — 화면을 조작하는 이가 없으니 브라우저 칸 대신 손 흔드는 리브가 선다. 0 이면 그런 때가 아니다. */
  let teamFinishing = 0;
  /** 서버의 답이 이만큼 늦으면 [건너뛰기] 를 낸다 — 그 전에는 저절로 끝나는 일이라 단추를 두지 않는다. */
  const TEAM_FINISH_LATE_MS = 60_000;
  const teamWait = teamWaitPanel();
  webFrame.append(teamWait);
  /**
   * (#6584 · 원준 2026-12-22 «슬랙 앱 추가만 하는 걸로») [슬랙에 추가하기] 를 눌렀나 — 이 기기 · 이 사람.
   *  바깥 사람(가입하지 않은 팀원 · 게스트)도 리브를 부를 수 있다는 안내 문장은 이 화면에서 뺐다(원준 2026-12-25 «그냥 삭제해 이거»).
   *  눌렀으면 앱을 추가한 뒤 리브 칸을 AI 에 맡기지 않고 서버가 마무리한다(teamFinishDirect). 누른 적이 없으면(이미 연결돼 있던 워크스페이스 ·
   *  다른 기기) 종전대로 AI 가 안내하고 동의를 묻는다.
   */
  const TEAM_ACK_STORE = 'lively_team_slack_ack';
  const teamAcked = (): boolean => { try { return localStorage.getItem(TEAM_ACK_STORE) === hubWho(); } catch (_) { return false; } };
  /** (#6748) 팀 온보딩의 슬랙 연결을 시작한다 — 평소 브라우저로 연다. 다시 열 때마다 승인 주소를 새로 받는다(주소가 10분 뒤 죽는다). 일반 가져오기의 슬랙은 이 길이 아니다(ensurePage). */
  const slackStart = (): void => {
    const d = RUN.direct;
    if (gone || sending || !d || d.back || !teamSlack(d.key) || curDirect()?.key !== d.key) return;
    if (curDirect()?.unifiedSlack) { try { localStorage.setItem(TEAM_ACK_STORE, hubWho()); } catch (_) { /* 비치명 — 그러면 리브 칸에서 AI 가 묻는다 */ } }
    RUN.direct = null;
    RUN.sent = null;
    void advance('app:slack', true);
  };
  /** 슬랙 안내의 [이전] — 브라우저를 연 뒤면 [슬랙에 추가하기] 로, 아직이면 AI 계정 고르기로. */
  const slackPrev = (): void => {
    const d = RUN.direct;
    if (gone || sending || !d || d.back || !teamSlack(d.key)) return;
    if (!d.external) { teamReview = true; paint(); return; }
    RUN.direct = null; RUN.sent = null;
    void advance('app:slack');
  };
  const slackGuide = teamSlackGuide({ open: slackStart, prev: slackPrev });
  teamIntroBox.after(slackGuide.node);
  /** (#6584) 어디까지 왔나 — 머리의 «전체 n%» 와 지금 할 일 칸의 막대. 값은 team-progress.ts(바닥 + 지난 시간만큼의 흐름 · 내려가지 않는다). */
  const teamPctEl = el('span', { class: 'cnh-tpct', hidden: true, role: 'status' }) as HTMLElement;
  miniBtn.before(teamPctEl);
  const teamProgBar = el('i', { 'aria-hidden': 'true' }) as HTMLElement;
  const teamProgNum = el('b') as HTMLElement;
  const teamProg = el('div', { class: 'cnh-tprog', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-label': TEAM_UI_COPY.pct }, el('span', {}, teamProgBar), teamProgNum) as HTMLElement;
  let teamPct = 0;
  let teamPctTools = false;
  let teamPctKey = '';
  let teamPctAt = 0;
  let teamPctLast = 0;
  let teamPctCreeps = false;
  let teamPctTick: number | undefined;
  //  리브 칸의 박자 — 사람에게 넘겼다가 돌려받은 횟수 + 답을 받은 물음 수(team-progress.ts teamAgentProgress).
  let teamBeats = 0;
  let teamBeatHand = false;
  let teamBeatAsks = 0;
  let teamSrv: { steps: string[]; greet: boolean } = { steps: [], greet: false };
  let teamSrvAt = 0;
  let teamEnd: ReturnType<typeof teamEndFlow> | null = null;
  const aiHome = aiHost.parentElement as HTMLElement;
  const sheetScrim = el('div', { class: 'cnh-scrim cnh-sheet-scrim' }) as HTMLElement;
  const backdrop = teamBackdrop();   // 팀 창 뒤의 흐린 슬랙(paintSheet 의 data-cover)
  sheetEl.hidden = true; sheetScrim.hidden = true;

  const root = el('div', { class: 'cnh', 'data-mode': opts.mode, 'data-web': drive ? 'false' : 'true' },
    scroll, selbar, backdrop.node, sheetScrim, sheetEl) as HTMLElement;
  host.replaceChildren(root);
  if (onb) {
    markWelcomeSeen();
    clearWelcomeDeferred();
    if ((window as unknown as { livelyDesktop?: unknown }).livelyDesktop) void api('/api/ui/me/liv-profile', { method: 'POST', body: JSON.stringify({ desktop_seen: true }) }).catch(() => { /* 비치명 */ });
    try { if (state.me && !onboardingDone()) (state.me as { welcome_pending?: boolean }).welcome_pending = true; } catch (_) { /* 비치명 */ }
  }

  const counts = (): { ai: number; apps: number; data: number; files: number } =>
    ({ ...(groups ? hubCounts(groups) : { ai: 0, apps: 0, data: 0 }), files: hubUploadNow().uploaded + auto.length });
  const runTiles = (): HubTile[] => (groups ? [...groups.apps, ...groups.code, ...groups.db] : []);   // 데이터베이스 줄도 골라 맡긴다(2026-12-11)
  const allTiles = (): HubTile[] => (groups ? [...groups.apps, ...groups.code, ...groups.db] : []);
  const pickedTiles = (): HubTile[] => {
    const all = runTiles();
    return [...picked].map((k) => all.find((t) => t.key === k)).filter((t): t is HubTile => !!t && pickable(t));
  };
  /**
   * (#6505) 건너뛴 칸이 그 뒤에 연결됐으면 «완료» 로 올린다 — 도우미가 건너뛴 앱을 마저 끝낼 수 있다(skippedDone). 칸이 넘어갈 때의 한 줄이 그 칸의
   *  «건너뜀» 을 말하고 있으면 «연결 끝» 으로 고친다. 올린 칸이 있으면 참.
   */
  const promoteSkipped = (tiles: HubTile[]): boolean => {
    let moved = false;
    for (const it of RUN.plan) {
      if (RUN.done.has(it.key) || !RUN.skipped.has(it.key) || !skippedDone(it, tiles, hl)) continue;
      RUN.skipped.delete(it.key); RUN.later.delete(it.key); RUN.done.add(it.key);
      //  (#6498) 코드 저장소 칸은 저장소를 고르기 전에는 끝이 아니다 — 건너뛴 채 계정만 이어졌으면 [나중에 고르기] 로 친다(끝 칸에 [저장소 선택] 이 남는다).
      if (isCodeKey(it.key) && !RUN.codePicked.has(it.key)) { RUN.codeLater.add(it.key); RUN.codeWait.delete(it.key); }
      if (RUN.noteOf?.key === it.key) RUN.note = runNotice(it, false, RUN.noteOf.next);
      okToast(it.label + HUB_COPY.connected);
      moved = true;
    }
    return moved;
  };
  //  끝났나를 재는 칸 — AI 줄은 목록이 따로 잰 답(물어봐야 아는 AI)까지 얹어 본다 — 이 화면의 칸 목록은 그 AI 를 «모름» 으로 준다.
  const doneTiles = (): HubTile[] => [...runTiles(), ...(groups ? groups.ai.map((t) => (aiList?.row(t.icon)?.loggedIn === true ? { ...t, central: true } : t)) : [])];
  /** (#6894 1번) AI 로그인을 모두 건너뛴 사람이 다른 화면에서 AI 계정을 연결하고 돌아왔다 — 그 로그인 칸을 끝내고 함께 건너뛴 리브 칸을 되살린다(끝 화면에 «로그인해 주세요» 가 남지 않게). 되살렸으면 참. */
  const teamAiCame = (tiles: HubTile[]): boolean => {
    const logins = teamLogins();
    if (!RUN.skipped.has(TEAM_AGENT_ITEM_KEY) || !logins.length || !logins.every((l) => RUN.skipped.has(l.key))) return false;
    const came = logins.find((l) => planItemDone(l, tiles, hl, false));
    if (!came) return false;
    RUN.skipped.delete(came.key); RUN.done.add(came.key); RUN.skipped.delete(TEAM_AGENT_ITEM_KEY); RUN.told.delete(TEAM_AGENT_ITEM_KEY);
    return true;
  };
  const syncDone = (): void => {
    const tiles = doneTiles();
    teamAiCame(tiles);
    promoteSkipped(tiles);
    for (const it of RUN.plan) {
      if (RUN.done.has(it.key) || RUN.skipped.has(it.key) || (it.kind === 'login' && it !== curItem())) continue;
      //  (#5999) 연결됐지만 «반쯤 됨»(범위 정하기 등) — 처음 본 때를 적고, AI 가 범위를 정할 시간(HALF_GRACE_MS)을 준다.
      const t = tiles.find((x) => x.key === (it.via?.tileKey ?? it.key));
      const half = !it.via && t?.linked && t.tone === 'half';
      if (half) { if (!RUN.halfAt.has(it.key)) RUN.halfAt.set(it.key, Date.now()); }
      else RUN.halfAt.delete(it.key);
      //  «바로 연결» 칸은 연결만 되면 끝이다 — 범위를 정해 줄 AI 가 없다(수집은 서버가 켜고, 안 켜졌으면 줄에 «범위 정하기» 가 남는다).
      //  (#5999) 이미 로그인돼 있던 사람의 다시 로그인 — «로그인됨» 은 처음부터 참이라 끝이 아니다. 이 흐름에서 새로 로그인했을 때만 끝이다.
      if (it.kind === 'login' && it.again ? !RUN.relogged.has(it.icon) : !planItemDone(it, tiles, hl, it.way === 'direct' || halfGraceOver(RUN.halfAt.get(it.key), Date.now()))) continue;
      //  (#6498) 코드 저장소 칸은 계정 연결만으로 끝내지 않는다 — 종전엔 곧바로 다음 앱으로 넘어가 [저장소 선택하기]를 누를 틈이 없었다(2026-12-17 상민).
      //   이 자리에서 저장소를 고르게 멈춘다. 고르고 저장했거나 [나중에 고르기]를 눌렀을 때만 끝이다(나중이면 끝 칸에 [저장소 선택]이 남는다).
      if (isCodeKey(it.key) && !RUN.codePicked.has(it.key) && !RUN.codeLater.has(it.key)) {
        if (RUN.direct && RUN.direct.key === it.key) RUN.direct = null;   // 중계의 결과 화면(그 안의 링크)을 걷고 이 창의 단추로 고르게 한다
        RUN.codeWait.add(it.key);
        codeArrived(it);
        continue;
      }
      RUN.codeWait.delete(it.key);
      RUN.done.add(it.key);
      closeStep(it, 'done');
      if (RUN.direct && RUN.direct.key === it.key) RUN.direct = null;
      if (it.kind === 'login') { loggedIn(it); break; }
      else if (it.kind !== 'seat') okToast(it.label + HUB_COPY.connected);
    }
    //  (#5999) 허용을 마치고 돌아왔는데 서버가 한참 «연결됨» 이라 하지 않는다 — «확인 중» 에 가두지 않고 까닭과 [다시 열기] 를 낸다.
    const d = RUN.direct;
    if (d && d.back && !d.err && directBackLate(d.backAt, Date.now())) { d.back = false; d.err = teamSlack(d.key) ? HUB_COPY.slackLate : HUB_COPY.directLate; }
  };
  let checkingCollection: PlanItem | null = null;
  async function checkClaudeCollection(): Promise<void> {
    const it = curItem(), sid = RUN.sessionId;
    const via = it?.via;
    if (!it || via?.provider !== 'claude' || !sid || RUN.sent !== it.key || sending || handoff || asks.length || checkingCollection === it) return;
    const route = allTiles().find((t) => t.key === via.tileKey)?.aiRoutes?.claude;
    if (route?.connectionOnly || route?.state !== 'connected' || !route.app) return;
    // Claude의 연결 상태는 커넥터 확인 결과다. 같은 앱에서 내 Claude가 맡아 읽은 활성 단위까지 확인한다.
    checkingCollection = it;
    try {
      const result = await api('/api/ui/collect/units?state=active&mine=1&app=' + encodeURIComponent(route.app));
      if (gone || curItem() !== it || RUN.sessionId !== sid || handoff || asks.length || busyOf(sid) === true) return;
      const units: UnitIn[] = Array.isArray(result?.units) ? result.units : [];
      if (!units.some((u) => u?.app === route.app && u.state === 'active' && u.route === 'member_ai'
        && u.assignee?.kind === 'member' && (u.assignee.provider ?? 'claude') === 'claude'
        && !!u.read_by && u.read_by === u.assignee.member_id && typeof u.read_at === 'string' && !!u.read_at)) return;
      RUN.done.add(it.key);
      okToast(it.label + HUB_COPY.connected);
      void advance();
    } catch { /* 다음 상태 확인에서 다시 읽는다. */ }
    finally { if (checkingCollection === it) checkingCollection = null; }
  }
  /**
   * (#5999) 로그인 차례가 끝났다 — 그 로그인으로 AI 계정에 연결된 앱을 다시 확인하게 한다(기다리지 않는다). 확인하지 않으면 서버의 «로그인부터» 는
   *  지난 확인의 사유로 남아, 상세의 카드가 방금 한 로그인을 또 청한다.
   */
  let checkingApproval: ApprovalCheck | null = null;
  function loggedIn(it: PlanItem): void {
    if (!it.connectionOnly) RUN.approvalCheck = { item: it, failed: false };
    if (it.checkOnly) return;
    okToast(HUB_COPY.loginDone(it.label));
    void api('/api/ui/me/ai-connectors/refresh', { method: 'POST', body: it.icon === 'codex' ? JSON.stringify({ provider: 'chatgpt' }) : '{}' })
      .then(() => reloadTiles()).catch(() => { /* 비치명 — 도우미의 첫 걸음 · 다음 확인이 다시 잰다 */ });
    if (aiList) void aiList.reload();
  }
  async function checkApproval(): Promise<void> {
    const pending = RUN.approvalCheck;
    if (!pending || checkingApproval === pending || pending.failed) return;
    checkingApproval = pending;
    const h = await loadHl();
    if (checkingApproval === pending) checkingApproval = null;
    if (gone || RUN.approvalCheck !== pending) {
      if (!gone) void advance();
      return;
    }
    if (!h) { pending.failed = true; paint(); return; }
    hl = h;
    const it = pending.item;
    const seat = loginSeat({ ai: it.icon, label: it.label }, h, HEADLESS_INLINE, !!RUN.flow);
    const index = RUN.plan.indexOf(it);
    if (seat && index >= 0 && !RUN.plan.some((x) => x.key === seat.key)) {
      RUN.plan.splice(index + 1, 0, seat);
      seatTried = true;
    }
    RUN.approvalCheck = null;
    paint();
    void advance();
  }
  /** (#5999) 도우미가 말로 턴을 끝내고 사람을 기다린다 — 로그인 넘김 · 물음이 없을 때만(그쪽이 먼저 말한다). */
  const waitingNow = (): boolean => {
    if (!note || !note.waiting || handoff || asks.length > 0) return false;
    const d = declinedNow();
    return !d || declineHandsBack(d);
  };
  /**
   * (#6509) [못 해요] 뒤 AI 가 새로 한 말이 차례를 사람에게 넘겼나 — 구독 오류로 멈췄다(«연결이 멈췄어요» 창 · [코덱스로 다시 시도] 가 말한다) ·
   *  말로 물었다(사람이 답할 차례다 — 묻지도 않고 넘기면 «확인도 안 하고 끝낸다» 가 된다). 그때는 건너뛰지 않고 종전의 «확인이 필요해요» 로 선다.
   */
  const declineHandsBack = (d: Declined): boolean => !!note && note.waiting && d.noteAt !== null && note.at !== d.noteAt
    && (note.subscriptionError === true || askedInWords(note.text));
  /**
   * (#6509) 지금 칸에 걸린 [못 해요] — 그 칸을 도우미에게 맡겨 둔 동안만(다른 칸으로 넘어갔으면 없다). 걸려 있는 동안은 «사람 차례» 가 아니다:
   *  AI 가 고른 까닭으로 다른 길을 찾는 중이고(창은 그렇게 말한다), 누르기 전에 보이던 도우미 말은 옛 말이다.
   */
  const declinedNow = (): Declined | null => {
    const d = RUN.declined; const c = curItem();
    return d && c && c.key === d.key && RUN.sent === c.key ? d : null;
  };
  function codexRetryLabel(it: PlanItem | null): string | null {
    if (!it || it.kind !== 'app' || it.way === 'direct' || it.key !== RUN.sent || !RUN.sessionId ||
        RUN.turned.has(it.key) || !waitingNow() || note?.retryWith !== 'codex') return null;
    const pref = prefNode(sessionDefaults().nodeDefault);
    const codex = groups?.ai.find((a) => a.icon === 'codex');
    if (pref && pref !== NODE_CENTRAL) {
      const pc = aiList?.pcStatus(pref, 'codex');
      return pc?.online && pc.loggedIn ? '코덱스로 다시 시도' : null;
    }
    if (!pref && codex?.pc) return '코덱스로 다시 시도';
    return codex?.central ? '중앙 컴퓨터에서 코덱스로 다시 시도' : null;
  }
  /** (#5999) 지금 칸이 «바로 연결» 인가 — 그 칸은 늘 사람 차례다(로그인 · 허용). */
  const curItem = (): PlanItem | null => RUN.approvalCheck?.item ?? RUN.plan.find((i) => !RUN.done.has(i.key) && !RUN.skipped.has(i.key)) ?? null;
  /** (상민 2026-12-17) 칸을 맡길 때 알릴 «지금 칸 · 남은 칸» — 서버가 그 세션에 적는다(턴 끝 훅이 붙들 칸 · 도우미가 알린 칸의 끝을 읽는 열쇠). */
  const stepOf = (it: PlanItem): { label: string; left: string[] } => planStepInfo(RUN.plan, it, (k) => RUN.done.has(k) || RUN.skipped.has(k));
  /**
   * (상민 2026-12-17) 창이 칸을 끝냈다(연결됨을 봤다 · 사람이 [건너뛰기] 를 눌렀다) — 서버의 «지금 칸» 에도 끝을 적는다. 안 적으면 도우미가 끝을 알리지
   *  않은 칸이 열린 채 남아, 도우미가 그 뒤 다른 일(처음 설정의 정리 지시)을 하는 턴의 끝을 턴 끝 훅이 지난 칸으로 붙든다.
   *  도우미에게 맡긴 칸만(이 세션에 보낸 칸). 지금 칸이 이미 바뀌었으면 서버가 409 로 물리친다 — 그대로 둔다(비치명).
   */
  const closeStep = (it: PlanItem, outcome: 'done' | 'skipped'): void => {
    const sid = RUN.sessionId;
    if (!sid || !drive || RUN.sent !== it.key || it.way === 'direct' || inlineLoginStep(it)) return;
    void api('/api/ui/me/connect/step', { method: 'POST', body: JSON.stringify({ session_id: sid, app: planStepName(it), outcome }) })
      .catch(() => { /* 비치명 — 옛 서버 · 지금 칸이 바뀜(409) */ });
  };
  const curDirect = (): PlanItem | null => { const c = curItem(); return c && c.way === 'direct' ? c : null; };
  /** (#6498) 지금 칸이 계정 연결을 마치고 저장소 고르기를 기다리나 — 사람 차례다. */
  const codeWaiting = (): boolean => { const c = curItem(); return !!c && RUN.codeWait.has(c.key); };
  /** (#6531) 지금 칸이 연결 전용 앱(아웃룩 · 원드라이브)의 계정을 고르는 칸인가 — 사람 차례다(도우미에게 맡기지 않는다). */
  const curAskVia = (): PlanItem | null => { const c = curItem(); return c && c.askVia ? c : null; };
  /** (#6531) 계정을 고르는 칸에서 내밀 계정들 — 그 앱 줄의 지금 길에서 이을 수 있는 것만(Claude → ChatGPT). */
  const askProviders = (it: PlanItem): AppAiProvider[] => { const t = allTiles().find((x) => x.key === it.key); return t ? connectorProviders(t) : []; };
  /** 그중 연결된(로그인된) AI 계정의 수 — 묻는 말이 달라진다(askViaWords). */
  const askOn = (it: PlanItem): number => askProviders(it).filter((p) => !!groups && groups.ai.some((a) => a.icon === PROVIDER_AI[p] && a.tone === 'on')).length;
  /** (#6498) 저장소 고르는 창 — 저장하면 그 칸은 끝이고 다음 앱으로 간다. 그냥 닫으면 멈춘 채로 남는다(단추로 다시 연다). */
  const pickCode = (it: PlanItem): void => {
    if (gone) return;
    RUN.codeOpened.add(it.key);
    openRepoChoices(it.key === 'code:github' ? 'github' : 'gitlab', () => {
      if (gone || !RUN.codeWait.has(it.key)) return;
      RUN.codePicked.add(it.key);
      void reloadTiles();
    });
  };
  /** (#6498) [나중에 고르기] — 이 칸은 끝으로 치고 다음 앱으로 간다. 끝 칸에 [저장소 선택]을 남긴다. */
  const laterCode = (it: PlanItem): void => {
    if (gone || !RUN.codeWait.has(it.key)) return;
    RUN.codeLater.add(it.key);
    void advance();
  };
  /** (#6498) 계정 연결을 막 알아챘다 — 지금 칸이고 창이 펴져 있으면 고르는 창을 한 번 바로 연다(사람이 [저장소 선택하기]를 찾지 않게). */
  const codeArrived = (it: PlanItem): void => {
    queueMicrotask(() => {
      if (gone || RUN.codeOpened.has(it.key) || curItem() !== it || sheet !== 'open' || !RUN.codeWait.has(it.key)) return;
      pickCode(it);
      paint();
    });
  };
  /** (#5999) 지금 칸이 AI 로그인인가 — 이 칸도 늘 사람 차례다. 세션도 브라우저도 없고 로그인 칸만 있다. */
  const curLogin = (): PlanItem | null => { const c = curItem(); return !RUN.approvalCheck && c?.kind === 'login' ? c : null; };
  // 데스크톱의 자료 정리 승인은 도우미가 브라우저를 준비한다. 웹과 직접 승인에서는 사람용 카드를 쓴다.
  const helperSeat = (it: PlanItem): boolean => !!drive && !drive.personalWeb && it.kind === 'seat' && RUN.manualSeat !== it.key;
  const inlineLoginStep = (it: PlanItem): boolean => it.kind === 'login' || (it.kind === 'seat' && !helperSeat(it));
  const curHand = (): PlanItem | null => { const c = curItem(); return c && inlineLoginStep(c) ? c : null; };
  /**
   * 창을 세울 것이 있나 — 연결 세션이 있거나, 차례에 «바로 연결» 칸이 있다(세션 없이 도는 차례).
   *  ⚠ «지금 칸이 바로 연결인가» 로 재지 않는다 — 바로 연결 칸만으로 차례가 끝나면 끝 칸(«다 가져왔어요» · [닫기])을 보일 창이 사라진다.
   */
  //  (#6173) 첫 말을 맡기는 중(booting)이면 세션이 아직 없어도 창을 세운다.
  //  (#6531) 계정을 차례에서 고르는 칸(askVia)도 세션 없이 창을 세운다 — 아웃룩만 고른 사람도 그 물음을 볼 수 있어야 한다. 고른 뒤(asked)에도
  //   도우미가 뜨기까지 몇 초 동안 창이 사라졌다 다시 서지 않게 그 칸을 센다(로그인 · 바로 연결 칸이 차례에 남아 창을 지키는 것과 같다).
  const runOn = (): boolean => !!RUN.sessionId || booting || RUN.flow?.done === true || RUN.plan.some((i) => i.way === 'direct' || i.kind === 'login' || i.kind === 'seat' || i.askVia === true || RUN.asked.has(i.key)
    || i.key === TEAM_AGENT_ITEM_KEY);   // (#6584) 리브 칸은 세션 없이 서버가 마친다 — 마치는 동안 · 마친 뒤 끝 화면이 설 창이 있어야 한다
  /** (#5999) 차례 칸 없이 말만 맡긴 연결이 열려 있나([ChatGPT 로 연결] · [AI에게 부탁하기] · 이 화면이 이어받은 도우미). */
  const talkRun = (): boolean => RUN.talk && RUN.plan.length === 0;
  /**
   * (#5999 · 2026-12-15) 도우미가 쉬고 있나 — **연결이 끝나지 않았는데** 그 도우미가 닫혔다(화면이 닫았든 · 서버 정비가 닫았든).
   *  차례 없는 연결은 창이 열려 있는 동안(사람이 그만두지 않았다), 차례 있는 연결은 지금 칸을 그 도우미에게 맡겨 둔 동안이다.
   *  차례가 다 끝나 닫은 도우미 · 아직 맡기지 않은 칸(다음에 맡기면 서버가 새로 연다) · 맡기는 중 · «바로 연결» 칸은 쉬는 중이 아니다.
   */
  const restNow = (): boolean => {
    const sid = RUN.sessionId;
    if (!sid || !drive || RUN.closed !== sid || sending || booting) return false;
    if (talkRun()) return true;
    if (!planLive()) return false;
    const c = RUN.plan.find((i) => !RUN.done.has(i.key) && !RUN.skipped.has(i.key));
    //  (#6531) 계정을 고르는 칸은 도우미의 일이 아니다 — 도우미가 닫혀 있어도 «쉬고 있어요» 가 아니라 물음이 선다.
    return !!c && c.way !== 'direct' && !inlineLoginStep(c) && !c.askVia && RUN.sent === c.key;
  };
  /** 그 세션의 AI 가 일하는 중인가(세션 목록) — 모르면 null. */
  const busyOf = (sid: string): boolean | null => { try { return drive && drive.busy ? drive.busy(sid) : null; } catch (_) { return null; } };
  const board = () => runBoard(RUN.plan, { done: (k) => RUN.approvalCheck?.item.key !== k && RUN.done.has(k), skipped: (k) => RUN.skipped.has(k), sent: RUN.sent, handoff: handoff || asks.length > 0 || waitingNow() || !!curDirect() || !!curHand() || codeWaiting() || !!curAskVia() });

  /* ── 처음 설정 띠 ── */
  const wsName = (): string => {
    const m = (state.me || {}) as { org_name?: unknown; workspace_registry?: { active?: boolean; name?: unknown } };
    const reg = m.workspace_registry || {};
    return String((reg.active && reg.name) || m.org_name || '').trim();
  };
  const eul = (w: string): string => { const c = w.charCodeAt(w.length - 1); return c >= 0xac00 && c <= 0xd7a3 && (c - 0xac00) % 28 ? '을' : '를'; };
  function paintWelcome(): void {
    welcome.hidden = !firstRun || !groups;
    if (welcome.hidden) return;
    const n = counts();
    const teamNames = groups!.apps.filter((t) => teamKeys.has(t.key)).map((t) => t.label);
    const f = welcomeFace({ ai: n.ai, files: n.files, apps: n.apps + n.data, team: teamNames.length > 0,
      busy: { files: bgUploadState().running, apps: picked.size > 0 || planLive() }, back: aiAtLoad === true });
    let title = (HUB_COPY as Record<string, unknown>)[f.title] as string;
    let sub = (HUB_COPY as Record<string, unknown>)[f.title + 'S'] as string;
    if (f.title === 'wTeam') {
      const ws = wsName();
      if (ws) title = `${ws} ${title}`;
      const names = teamNames.slice(0, 3).join(' · ');
      if (names) sub = `팀이 이미 ${names}${eul(names)} 이어 두었어요. 쓰는 AI만 연결하면 됩니다.`;
    }
    wT.textContent = title;
    wS.textContent = sub;
    wChecks.replaceChildren(...f.checks.map((c, i) => {
      const i2 = el('i', { 'aria-hidden': 'true' }) as HTMLElement;
      if (c === 'done') i2.innerHTML = CHECK_SVG; else i2.textContent = String(i + 1);
      return el('span', { class: 'cnh-ck', 'data-state': c, 'data-tour': tour && TOUR.indexOf(tour) === i && root.classList.contains('cnh-spot') ? 'true' : null }, i2, HUB_COPY.wChecks[i]!, i > 0 ? el('span', { class: 'cnh-ck-opt', text: HUB_COPY.wOpt }) : null);
    }));
    if (busy) return;
    wBtn.className = 'btn cnh-w-btn ' + (f.home ? 'btn-primary' : 'btn-ghost');
    wBtn.dataset.kind = f.home ? 'home' : 'later';
    wBtn.textContent = f.home ? HUB_COPY.home : HUB_COPY.later;
  }

  /* ── AI 칸 ── */
  function paintAiHead(): void {
    const any = !!groups && hubCounts(groups).ai > 0;
    secAi.classList.toggle('cnh-need', !any);
    paintSpot();
  }
  /* ── 처음 설정 따라하기(#6065) — 위 띠의 1 AI · 2 파일 · 3 쓰던 앱을 차례로 밝힌다. 밝힌 칸 말고는 흐리고 inert(눌리지 않는다 · Tab 도 안 간다).
   *  · 이미 끝난 걸음은 건너뛴다(팀이 앱을 이어 둔 사람 · 지난번에 AI 까지 한 사람).
   *  · AI 는 연결될 때까지 머문다(#6173 윈도우 피드백 2026-12-13 «지피티 누르면 바로 파일 올리기로 넘어간다 · 다운받아지는 거 보고 넘기자»).
   *    [연결] 을 누르면 말풍선이 그 AI 의 진행(설치 몇 % · 브라우저에서 로그인 n/2)을 말하고, 연결되면 저절로 파일로 넘어간다.
   *    기다리기 싫으면 말풍선의 [다음으로] — 설치 · 로그인은 뒤에서 계속된다(종전 #6065 는 설치가 시작되면 곧바로 넘겼다).
   *  · 파일은 저절로 넘어가지 않는다(원준 2026-12-14) — 올리거나 폴더를 정하면 [다음] 이 서고, 누를 때 넘어간다.
   *    지난번에 올린 것이 있어도 이 걸음은 보인다(더 올릴 수 있게). 쓰던 앱은 [가져오기] 를 누르면 다음으로.
   *    [나중에] · [건너뛰기] 는 그 걸음만 넘긴다. */
  type Tour = 'ai' | 'files' | 'apps';
  const TOUR: Tour[] = ['ai'];
  const tourHost: Record<Tour, HTMLElement> = { ai: secAi, files: secFiles, apps: secApps };
  let tour: Tour | null | undefined;           // undefined = 아직 정하지 않았다(칸을 읽기 전)
  let aiBg = '';                               // 뒤에서 설치 중인 AI 이름
  /** (#6173) [연결]을 누른 AI 의 지금 단계 — 로그인 칸(ai-login-panel)이 AI_LOGIN_PHASE 로 알린다. 코드로 로그인하는 AI 는 알리지 않는다(null). */
  let aiRun: AiLoginPhaseDetail | null = null;
  let aiRunLoginIdx: number | undefined;   // 밝힘을 걷은 뒤 새 로그인 차례(1/2 → 2/2)가 오면 다시 밝힐 수 있게
  const aiBusy = (): AiLoginPhaseDetail | null => (aiRun && (aiRun.phase === 'prep' || aiRun.phase === 'install' || aiRun.phase === 'login' || aiRun.phase === 'failed') ? aiRun : null);
  const filesDone = (): boolean => counts().files > 0 || bgUploadFiles().length > 0 || auto.length > 0;
  const tourOver = (t: Tour): boolean => t === 'ai' ? counts().ai > 0 : t === 'files' ? false : counts().apps + counts().data > 0;
  function tourNext(): void {
    if (!tour) return;
    const at = TOUR.indexOf(tour);
    tour = TOUR.slice(at + 1).find((t) => !tourOver(t)) ?? null;
    paintWelcome(); paintSpot();
    if (tour) requestAnimationFrame(() => tourHost[tour!]?.scrollIntoView({ block: tour === 'apps' ? 'center' : 'nearest', behavior: 'smooth' }));
  }
  function placeCoach(): void {
    if (coach.hidden || !tour) return;
    const b = body.getBoundingClientRect(), r = tourHost[tour].getBoundingClientRect();
    //  오른쪽 칸이면 말풍선이 화면 밖으로 나가지 않게 안으로 당기고, 꼬리는 칸의 왼쪽 위를 그대로 가리킨다.
    const want = r.left - b.left, left = Math.max(0, Math.min(want, b.width - coach.offsetWidth));
    coach.style.left = `${Math.round(left)}px`;
    coach.style.setProperty('--tail', `${Math.round(want - left + 24)}px`);
    coach.style.top = `${Math.round(r.top - b.top - coach.offsetHeight - 12)}px`;
  }
  function paintSpot(): void {
    if (tour === undefined && groups && onb && firstRun) tour = TOUR.find((t) => !tourOver(t)) ?? null;
    if (tour === 'ai' && counts().ai > 0) { tourNext(); return; }
    const on = !!tour && !!groups && onb && firstRun;
    const more = on && tour === 'files' && filesDone();
    const appeared = more && filesNextRow.hidden;
    filesNextRow.hidden = !more;
    spotLater.hidden = more;
    //  파일 줄이 늘어 단추가 화면 밖일 수 있다 — 처음 설 때 한 번만 데려온다.
    if (appeared) requestAnimationFrame(() => { try { filesNext.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (_) { /* 비치명 */ } });
    root.classList.toggle('cnh-spot', on);
    coach.hidden = !on;
    for (const n of [head, lede, attn, qbar, webNote]) n?.toggleAttribute('inert', on);
    for (const t of ['ai', 'files', 'apps'] as const) { tourHost[t].toggleAttribute('inert', on && t !== tour); tourHost[t].classList.toggle('cnh-lit', on && t === tour); }
    if (!on) return;
    const n = TOUR.indexOf(tour!) + 1;
    coachN.textContent = String(n);
    const run = tour === 'ai' ? aiBusy() : null;
    coachT.textContent = tour === 'ai' ? (run && run.phase !== 'failed' ? HUB_COPY.spotBusy(run.brand) : HUB_COPY.spotT) : tour === 'files' ? (more ? HUB_COPY.tourFilesMore : HUB_COPY.tourFiles) : HUB_COPY.tourApps;
    const sub = tour === 'files' ? [aiBg ? aiBg + HUB_COPY.tourBg : '', folders ? HUB_COPY.tourFolder : ''].filter(Boolean).join(' · ')
      : tour === 'apps' ? [aiBg && counts().ai === 0 ? aiBg + HUB_COPY.tourBg : '', HUB_COPY.tourAppsS].filter(Boolean).join(' · ')
        : run ? (run.phase === 'install' ? HUB_COPY.spotInst(run.pct) : run.phase === 'login' ? HUB_COPY.spotLogin(run.index, run.total) : run.phase === 'failed' ? HUB_COPY.spotFail : HUB_COPY.spotPrep) : '';
    coachS.textContent = sub; coachS.hidden = !sub;
    coach.dataset.phase = run ? run.phase : '';
    spotLater.textContent = tour === 'ai' ? (run && run.phase !== 'failed' ? HUB_COPY.spotNext : HUB_COPY.spotLater) : HUB_COPY.tourSkip;
    requestAnimationFrame(placeCoach);
  }
  //  [나중에] · [다음으로] — 그 걸음만 넘긴다. AI 가 설치 · 로그인 중이면 그 일은 뒤에서 이어진다(다음 말풍선이 그렇게 말한다).
  spotLater.onclick = () => { const run = tour === 'ai' ? aiBusy() : null; if (run && run.phase !== 'failed') aiBg = run.brand; tourNext(); };
  filesNext.onclick = () => { if (tour === 'files') tourNext(); };
  //  (#6173) AI 로그인 칸의 단계 — 처음 설정 말풍선이 진행을 말하고, 사람 차례(login)가 끝나면 밝힌 로그인 칸을 걷는다.
  //   종전(#6065)엔 [연결]을 누르고 설치 막대가 보이면 곧바로 파일로 넘겼다 — 이제 연결될 때까지 머문다(연결되면 paintSpot 이 넘긴다).
  aiHost.addEventListener(AI_LOGIN_PHASE, (e) => {
    const d = (e as CustomEvent<AiLoginPhaseDetail>).detail;
    if (!d || gone) return;
    aiRun = d;
    if (d.phase === 'done' && aiBg === d.brand) aiBg = '';
    if (d.phase !== 'login') unspotLogin();
    if (d.phase === 'login' && (aiRunLoginIdx !== d.index)) { aiRunLoginIdx = d.index; lspotDismissed = false; }
    if (tour) paintSpot();
  });
  window.addEventListener('resize', placeCoach);

  /* ── (#6173) AI 로그인이 사람을 기다릴 때 그 로그인 칸만 밝힌다(윈도우 피드백 «슬랙 · 노션 누르면 다시 지피티 로그인으로 올라가는데 거기만 강조») ──
   *  · 언제: 앱 가져오기를 눌렀는데 AI 가 아직 없다(needAi) · 사람이 브라우저에서 앱으로 돌아왔다(창 focus) — 그때 로그인 칸이 사람을 기다리면.
   *  · 무엇을: 그 AI 줄만 밝고 나머지는 어둡다(줄의 그림자) · 지금 할 걸음(브라우저에서 로그인)에 고리 · 그 걸음을 화면 가운데로.
   *  · 언제 걷나: 줄 밖을 누름 · Esc · 로그인 칸이 사람 차례를 벗어남(끝 · 실패 · 다음 로그인 준비). */
  let lspot: HTMLElement | null = null;
  //  사람이 걷은 밝힘은 같은 로그인 차례 동안 창 focus 로 다시 켜지 않는다(새 로그인 차례 · [가져오기] 에서만 다시).
  let lspotDismissed = false;
  const lspotOut = (e: Event): void => { if (lspot && !lspot.contains(e.target as Node | null)) { lspotDismissed = true; unspotLogin(); } };
  const lspotKey = (e: KeyboardEvent): void => { if (e.key === 'Escape' && lspot) { lspotDismissed = true; unspotLogin(); } };
  function unspotLogin(): void {
    if (!lspot) return;
    lspot.classList.remove('cnh-lspot');
    lspot.querySelector('.cnh-lspot-step')?.classList.remove('cnh-lspot-step');
    root.classList.remove('cnh-lspotting');
    lspot = null;
    document.removeEventListener('pointerdown', lspotOut, true);
    document.removeEventListener('keydown', lspotKey, true);
  }
  function spotLogin(): boolean { return false; }
  const decorateAi = (): void => {
    if (!groups) return;
    for (const w of Array.from(aiHost.querySelectorAll<HTMLElement>('.ob-ai-item'))) {
      const name = w.querySelector('.ob-oc-t')?.textContent?.trim() || '';
      const t = groups.ai.find((x) => x.label === name);
      if (t) w.dataset.key = t.key;
      const ok = w.querySelector<HTMLElement>('.ob-ai-ok');
      if (ok && !ok.matches('button') && !ok.querySelector('.cnh-ai-tick')) ok.replaceChildren(svgNode('cnh-ai-tick', CHECK_SVG), HUB_COPY.dOk);
    }
  };
  const ensureAi = (): void => {
    if (aiList || gone) return;
    aiList = mountDeviceAiList(aiHost, deviceSelector, {
      esc, noneText: HUB_COPY.aiNone,
      alive: () => !gone && aiHost.isConnected,
      onRows: () => { decorateAi(); paintCentral(); void reloadTiles(); },
      onEmpty: () => { paintCentral(); },
      onDeviceChange: paintCentral,
      onOpen: () => openAiPage(),
      changeCentral: (key) => { if (isLoginFlowAi(key)) void openFlow({ ai: key, why: 'again', back: null }); },
      usage: (key) => {
        const provider = key === 'codex' ? 'chatgpt' : 'claude';
        return {
          apps: groups ? groups.apps.filter(t => t.aiRoutes?.[provider]?.state === 'connected').map(t => t.label) : null,
          distill: !hl ? '확인 중' : hl.have.includes(key) ? '별도 승인 완료' : !hl.needed || hl.ok.includes(key) ? '별도 승인 불필요' : '승인 필요',
        };
      },
      //  (#6324 2026-12-20 원준 «코덱스랑 클코 로그인 눌렀는데 모달과 팝업이 겹쳐뜨는 경우 지난번에 없애라고 했는데 아직 남아있는 경로가 있잖아»)
      //   AI 카드의 [로그인] · [중앙 컴퓨터에 로그인] 은 어느 AI · 처음 설정이든 그 카드의 팝업 하나만 연다(큰 창을 띄우지 않는다 — onLogin 을 두지 않는다).
      //   로그인 뒤 서버가 더 필요하다고 하는 것은 같은 팝업이 잇는다(afterLogin). 주소 · 알림 · 앱 연결에서 청한 흐름은 openFlow 로 따로 들어온다.
      afterLogin: (key, o) => afterLogin(key, o),
    });
  };

  /** 주소로 온 로그인 — 상태를 새로 읽은 뒤에 연다(지난번에 읽은 칸으로 «이미 됐다» 고 말하지 않게). */
  const fromAddr = (o: CentralLogin): LoginFlowRequest => (takeLoginPress(o) ? { ...o } : { ...o, addr: true });
  const initialLogin = opts.login ?? opts.central;
  const flowPending: LoginFlowRequest[] = initialLogin && !initialLogin.pc ? [fromAddr(initialLogin)] : [];
  const sameLoginFlow = (a: LoginFlowRequest | null, b: LoginFlowRequest): boolean =>
    !!a && a.ai === b.ai && a.app === b.app && a.back === b.back && a.why === b.why && a.ends === b.ends && a.addr === b.addr;
  // 새 세션을 열기 전에 넘어온 사람에게 로그인할 AI와 컴퓨터를 보여 주고, 마치면 쓰던 글로 돌려보낸다.
  //  돌아갈 곳의 이름은 주소로 정한다(backPlace — 홈이면 «홈 화면», 그 밖은 «원래 화면»).
  let login: (ImportLoginTarget & { opened: boolean }) | null = initialLogin?.pc ? { ...initialLogin, opened: false } : null;
  /** (#6324) 돌아간다 — 이 가져오기 탭을 연 탭(쓰던 글)이 살아 있으면 그 탭으로. 그 탭이 닫혔을 때만 주소로 찾는다. */
  const returnBack = (back: string): void => { if (!opts.returnToSource?.()) requestOpenRoute(back, true); };
  const goBack = (): void => { if (login?.back) returnBack(login.back); };
  /**
   * (#6324 · 원준 2026-12-18 «로그인 마쳤으면 로그인 마쳤다는 팝업 띄우고 그거 확인 누르면 홈으로 자동으로 보내면 되지 저걸 왜 버튼을 누르게 만들어»)
   *  다 마쳤다는 창 — 한 로그인에 한 번, 가져오기가 사람 눈앞에 있을 때만 띄운다. [확인](닫는 모든 길)이 쓰던 글로 돌려보낸다.
   *  가져오기 탭은 숨은 채로도 기기 상태를 다시 읽는다(PC 로그인은 그 PC 에서 끝난다 — 사람은 그 사이 다른 탭에 있을 수 있다).
   *  숨은 탭이 띄우면 창이 문서 전체를 덮어 지금 보는 화면을 가리고 그 입력칸의 초점을 뺏는다(#1907) — 보일 때까지 미룬다.
   */
  let shownWatch: ShownWatch | null = null;
  let doneWait: { key: string; copy: ReturnType<typeof loginDoneCopy>; go: () => void } | null = null;
  let doneSeen = '';
  function flushDone(): void {
    const d = doneWait;
    if (!d || gone || !shownWatch?.shown()) return;
    doneWait = null; doneSeen = d.key;
    //  창이 떠 있는 사이 이 화면이 내려가도(뒤로 가기 · 탭 닫기) [확인] 은 돌려보낸다 — «돌아갈게요» 라고 말한 창이 아무 일도 안 하면 안 된다.
    void showLoginDone(d.copy).then(() => d.go());
  }
  function askDone(key: string, copy: ReturnType<typeof loginDoneCopy>, go: () => void): void {
    if (gone || doneSeen === key) return;
    //  기다리던 창이면 다시 읽을 때마다 띄워 본다 — 보임 신호(IO · RO)를 놓친 브라우저에서도 다음 읽기에 선다.
    if (doneWait?.key !== key) doneWait = { key, copy, go };
    flushDone();
  }
  //  숨어 있는 동안 마친 로그인은 다시 보일 때 알린다(root 는 이미 섰다 — 위 host.replaceChildren).
  shownWatch = watchShown(root, (on) => { if (on) flushDone(); });
  function paintCentral(): void {
    if (gone) return;
    if (!login) { aiCentral.hidden = true; aiCentral.replaceChildren(); return; }
    const { ai: key, pc } = login;
    const label = AI_BRAND[key] || key;
    const row = pc ? null : aiList?.row(key);
    if (!login.opened && aiList) {
      if (pc && aiList.pcStatus(pc, key)) { login.opened = true; void aiList.focusPcLogin(pc, key); }
      else if (!pc && row && row.loggedIn !== true) {
        // 기기가 바뀌면 openCentral 안에서 paintCentral이 다시 불릴 수 있다.
        login.opened = true;
        login.opened = aiList.openCentral(key);
      }
    }
    const device = pc ? aiList?.pcStatus(pc, key) : null;
    const done = (pc ? device?.loggedIn : row?.loggedIn) === true;
    const ai = aiObj(label);
    //  (#6324) 돌아가는 곳의 이름 — [시키기] 에서 왔으면 쓰던 글, 아니면 원래 화면.
    const back = login.back;
    const backTo = backPlace(back) + '으로';   // 홈 화면으로 · 원래 화면으로 — 마침 창과 같은 이름
    const after = back ? ` 마치면 ${backTo} 돌아가요.` : '';
    let head: string, sub: string;
    if (!pc) {
      head = done ? `중앙 컴퓨터에 ${label} 연결을 마쳤어요` : !row && aiList ? `이 서버에서는 ${ai} 쓸 수 없어요` : `중앙 컴퓨터에서 ${ai} 쓰려고 로그인해요`;
      sub = done ? '이제 중앙 컴퓨터에서도 이 AI로 세션을 열 수 있어요.'
        : !row && aiList ? `중앙 컴퓨터에 이 AI가 없어요. ${back ? backTo + ' 돌아가 ' : ''}내 컴퓨터를 고르거나 다른 AI를 골라 주세요.`
        : '내 컴퓨터의 로그인은 그대로 두고, 중앙 컴퓨터에만 한 번 연결해요. 아래 안내를 따라 주세요.' + after;
    } else if (device) {
      head = `${device.name}에서 ${label} ${done ? '로그인을 마쳤어요' : '로그인이 필요해요'}`;
      sub = done ? '' : !device.online ? '이 컴퓨터를 켜고 다시 확인해 주세요.'
        : (device.selected ? `${label} 카드의 버튼을 눌러 주세요.` : `${device.name}의 ${label} 카드를 열어 주세요.`) + after;
    } else {
      head = device === undefined ? '선택한 컴퓨터를 확인하고 있어요' : '선택한 컴퓨터를 찾을 수 없어요';
      sub = device === null ? '기기 관리에서 컴퓨터가 연결되어 있는지 확인해 주세요.' : '';
    }
    //  (#6324) 돌아가는 단추는 **여기서 할 수 있는 일이 없을 때만** 둔다(이 서버에 그 AI 가 없다 · 그 컴퓨터를 못 찾는다).
    //   로그인할 수 있는 동안 두면 — 돌아가 [시키기] 를 누르면 같은 안내로 다시 온다(원준 2026-12-18). 마치면 단추가 아니라 창이 돌려보낸다.
    //   꺼진 컴퓨터도 여기서는 할 수 있는 일이 없다 — 켜거나, 돌아가 다른 컴퓨터를 고른다.
    const stuck = !done && (pc ? device === null || device?.online === false : !row && !!aiList);
    aiCentral.hidden = false;
    aiCentral.dataset.state = done ? 'done' : stuck ? 'stuck' : 'wait';
    aiCentral.replaceChildren(
      el('div', { class: 'cnh-central-m' }, el('b', { text: (done ? '✓ ' : '') + head }), ...(sub ? [el('span', { text: sub })] : [])),
      ...(pc && device?.online && !device.selected && !done ? [el('button', { class: 'btn btn-sm', type: 'button', 'data-act': 'pc', text: '해당 컴퓨터 보기', onclick: () => { void aiList?.focusPcLogin(pc, key); } })] : []),
      ...(back && stuck ? [el('button', { class: 'btn btn-sm', type: 'button', 'data-act': 'back', text: backTo + ' 돌아가기', onclick: goBack })] : []));
    if (done && back) askDone(['banner', key, pc ?? '', back].join('|'), loginDoneCopy(label, { pc: device?.name ?? null, back }), () => returnBack(back));
    else if (!done && device !== undefined) {
      //  (#6324 격리 리뷰) 다시 «로그인 전» 이다(그 PC 가 로그아웃 · 꺼짐 · 만료) — 띠의 창은 다시 마칠 때 또 선다. 같은 로그인 탭을 다시 쓰면
      //   (openFromCurrent 가 같은 탭을 고른다) 지난번 표시가 남아 창도 단추도 없이 갇혔다. 기다리던 창도 걷는다(마쳤다는 말이 이제 틀리다).
      if (doneSeen.startsWith('banner|')) doneSeen = '';
      if (doneWait?.key.startsWith('banner|')) doneWait = null;
    }
  }
  function showLogin(target: ImportLoginTarget | null): void {
    if (gone) return;
    if (target && !target.pc) { centralLogin(target); return; }
    if (!target || login?.ai !== target.ai || login.pc !== target.pc || login.back !== target.back) {
      login = target ? { ...target, opened: false } : null;
    }
    if (target && groups) { select(PANE_AI); ensureAi(); }
    paintCentral();
  }
  /** 주소로 들어왔다 — 같은 흐름이 이미 돌고 있으면 그 창을 다시 보이고, 아니면 새로 읽은 뒤 연다. */
  function centralLogin(o: CentralLogin): void {
    if (gone) return;
    flowPending.push(fromAddr(o));
    void reloadTiles();
  }
  /** 다시 로그인을 마친 것(AI · 끝나는 날)을 이 기기에 적는다 — 서버가 로그인이 언제 새로 됐는지 알려 주지 않아, 같은 알림을 다시 누른 사람에게 또 로그인을 시키지 않으려고. */
  const RELOGIN_KEY = 'lively_ai_relogin';
  const reloginSeen = (o: CentralLogin): boolean => { try { return !!o.ends && JSON.parse(localStorage.getItem(RELOGIN_KEY) || '{}')[hubWho() + '|' + o.ai] === o.ends; } catch (_) { return false; } };
  const redoneKey = (o: CentralLogin): string => [hubWho(), o.ai, o.why ?? '', o.ends ?? ''].join('|');
  const redone = (o: CentralLogin): boolean => { const at = REDONE.get(redoneKey(o)); return at !== undefined && Date.now() - at < REDONE_MS; };
  const reloginMark = (o: CentralLogin | null): void => {
    if (!o) return;
    REDONE.set(redoneKey(o), Date.now());
    if (!o.ends) return;
    try { const m = JSON.parse(localStorage.getItem(RELOGIN_KEY) || '{}'); m[hubWho() + '|' + o.ai] = o.ends; localStorage.setItem(RELOGIN_KEY, JSON.stringify(m)); } catch (_) { /* 사파리 프라이빗 — 다시 물을 뿐이다 */ }
  };
  /**
   * (#5999 · 2026-12-15 윤상민 «필요할때마다 그 플로우를 유저가 타게») **AI 로그인 흐름** — ① 그 AI 에 로그인 ② 서버가 필요하다고 하면 자료 정리 승인.
   *  알림 · 앱 상세 · AI 줄 · 다른 화면이 모두 이리로 온다. 이미 된 걸음은 건너뛰되, 곧 끝나서 · 끝나서 · 다시 로그인하러 왔으면 로그인돼 있어도 ①을 다시 한다.
   * 주소에서 앱을 지정하면 로그인과 승인 뒤에 그 앱의 상세로 간다. 화면에서 누른 앱 연결은 같은 차례에서 이어 간다.
   * 기존 차례가 진행 중이면 별개의 로그인 요청을 보관했다가 다음에 연다.
   */
  async function openFlow(o: LoginFlowRequest, queued?: LoginFlowRequest): Promise<void> {
    if (gone || !groups) return;
    if (o.ai === LOGIN_AUTO) {
      if (!hl) await hlWait;
      if (gone || !groups) return;
      const mine = groups.ai.filter((x) => isLoginFlowAi(x.icon));
      o = { ...o, ai: seatFor(groups.ai, hl, HEADLESS_INLINE)?.harness ?? (mine.find((x) => x.tone === 'on') ?? mine[0])?.icon ?? 'claude' };
    }
    await hlWait;
    if (gone || !groups) return;
    if (planLive() || sending || booting || talkRun()) {
      if (queued) return;
      if (!sameLoginFlow(RUN.flow, o) && !RUN.loginQueue.some((x) => sameLoginFlow(x, o))) {
        RUN.loginQueue.push(o);
        toast('지금 연결을 마치면 요청하신 로그인을 열어요.');
      }
      if (sheet) { sheet = 'open'; paint(); }
      return;
    }
    if (queued) {
      if (RUN.loginQueue[0] !== queued) return;
      RUN.loginQueue.shift();
    }
    const t = groups.ai.find((x) => x.icon === o.ai) ?? null;
    // 시키기에서 온 Claude 로그인은 기기 카드의 팝업과 돌아가기 안내만 연다.
    // 처음 설정, 앱 연결, 재로그인, 자료 정리 승인은 기존 단계별 창을 쓴다.
    const sessionLogin = !firstRun && o.ai === 'claude' && !!o.back && !o.why && !o.app && !o.ends && !t?.central;
    if (!t || !isLoginFlowAi(o.ai) || sessionLogin) {
      login = { ai: o.ai, back: o.back, opened: false };
      select(PANE_AI);
      ensureAi();
      paintCentral();
      return;
    }
    if (o.addr && RUN.flow?.done && sameLoginFlow(RUN.flow, o)) { sheet = 'open'; paint(); return; }
    login = null; detail = null; detailRow = null; aiPage = false;
    const again = RELOGIN_WHY.has(o.why ?? '') && t.central === true && !(o.addr && (reloginSeen(o) || redone(o)));
    const app = flowApp(o);
    const connectionOnly = !!app && connectionOnlyApp(app) && o.why !== 'distill';
    const checkOnly = !connectionOnly && !again && t.central === true && !hl;
    const first: PlanItem | null = again || t.central !== true || checkOnly
      ? { ...loginItem({ ai: t.icon, label: t.label, pc: t.pc === true }), again, checkOnly, connectionOnly }
      : null;
    const seat = first || connectionOnly ? null : loginSeat({ ai: t.icon, label: t.label }, hl, HEADLESS_INLINE, true);   // 로그인이 먼저면 그 뒤에 다시 본다(loggedIn)
    const next = !connectionOnly && !o.addr && app && drive && pickable(app) ? runPlan(null, [drive.page ? app : { ...app, direct: false }]).filter((x) => x.kind !== 'login') : [];
    const plan = [...(first ? [first] : []), ...(seat ? [seat] : []), ...next];
    RUN.relogged.delete(o.ai);
    if (plan.length) { enqueue(plan, o); return; }
    //  할 걸음이 없다 — 다 된 사람이다.
    if (o.addr && app) { flowToApp(app); return; }
    RUN.flow = { ...o }; flowEnd();
  }
  let openingNextLogin = false;
  function openNextLogin(): void {
    if (gone || !groups || sheet || planLive() || sending || booting || talkRun() || openingNextLogin) return;
    const next = RUN.loginQueue[0];
    if (!next) return;
    openingNextLogin = true;
    void openFlow(next, next).finally(() => {
      openingNextLogin = false;
      if (RUN.loginQueue[0] !== next) openNextLogin();
    });
  }
  const flowApp = (o: CentralLogin): HubTile | null => (o.app ? allTiles().find((x) => x.kind === 'app' && x.pane === o.app) ?? null : null);
  /** 로그인 흐름이 끝났다 — 온 앱이 있으면 그 앱의 상세로(여기서 이어서 맡길 수 없는 앱 · 웹), 아니면 «다 됐어요». */
  function flowEnd(keepPlan = false): void {
    const o = RUN.flow;
    if (!o) return;
    if (!keepPlan) resetPlan();
    help = false;
    const app = o.back ? null : flowApp(o);
    if (app) { void syncClose(); flowToApp(app); return; }
    RUN.flow = { ...o, done: true }; sheet = 'open';
    flowAddrOff();   // 주소의 할 일은 끝났다 — 남기면 새로 고칠 때 다시 로그인을 시킨다
    paint();
    //  (#6324) 돌아갈 곳이 있으면 «다 됐어요» 칸의 단추를 찾게 하지 않는다 — 창이 알리고 [확인] 이 돌려보낸다(띠와 같은 규칙).
    if (o.back) {
      const back = o.back;
      const label = groups?.ai.find((x) => x.icon === o.ai)?.label ?? AI_BRAND[o.ai] ?? o.ai;
      askDone(['flow', o.ai, o.why ?? '', o.app ?? '', back].join('|'), loginDoneCopy(label, { back }), () => { if (!gone && RUN.flow?.done) flowClose(false); returnBack(back); });
    }
  }
  /** 그 앱의 상세로 — 흐름의 주소를 상세의 주소로 바꿔치기한다(뒤로 가기가 로그인으로 돌아오지 않게). */
  function flowToApp(app: HubTile): void {
    resetPlan(); help = false; RUN.flow = null; sheet = null;
    flowAddrOff(app.pane);
    openDetail(app);
    openNextLogin();
  }
  /** 로그인 흐름의 창을 닫는다 — 주소도 걷는다(남겨 두면 새로 고칠 때마다 같은 창이 다시 선다). */
  function flowClose(next = true): void {
    RUN.flow = null; sheet = null;
    flowAddrOff();
    paint();
    if (next) openNextLogin();
  }
  /** 로그인 주소를 걷는다 — 기록을 쌓지 않고 바꿔치기한다. 쌓으면 [뒤로] 가 같은 주소로 돌아와 방금 한 로그인을 또 시킨다. */
  function flowAddrOff(pane?: string): void {
    if (/^#\/connect\/_ai\?/.test(location.hash)) location.replace(location.pathname + location.search + '#/connect' + (pane ? '/' + encodeURIComponent(pane) : ''));
  }

  /* ── 파일 칸 ── */
  const EXT: Record<string, string> = { pdf: 'PDF', xls: 'XLS', xlsx: 'XLS', csv: 'CSV', doc: 'DOC', docx: 'DOC', hwp: 'HWP', ppt: 'PPT', pptx: 'PPT', key: 'KEY', md: 'MD', txt: 'TXT' };
  const extOf = (rel: string): string => { const m = /\.([a-z0-9]{1,5})$/i.exec(rel); const e = (m?.[1] || '').toLowerCase(); return EXT[e] || (e ? e.slice(0, 3).toUpperCase() : 'FILE'); };
  const baseOf = (rel: string): string => rel.split('/').filter(Boolean).pop() || rel;
  function fileRow(f: ReturnType<typeof bgUploadFiles>[number]): HTMLElement {
    const st = f.st === 'up' ? `${f.pct}%` : f.st === 'wait' ? HUB_COPY.fWait : f.st === 'ok' ? HUB_COPY.fOk : HUB_COPY.fFail;
    return el('div', { class: 'cnh-fi', 'data-st': f.st },
      el('span', { class: 'cnh-fx', text: extOf(f.rel) }),
      el('div', { class: 'cnh-fi-m' }, el('div', { class: 'cnh-fi-nm', text: baseOf(f.rel), title: f.rel }),
        f.st === 'up' ? el('div', { class: 'cnh-bar', 'aria-hidden': 'true' }, el('i', { style: `width:${Math.max(4, f.pct)}%` })) : null),
      el('span', { class: 'cnh-fi-s', text: st })) as HTMLElement;
  }
  function paintFiles(): void {
    const list = bgUploadFiles();
    const st = bgUploadState();
    const uploaded = hubUploadNow().uploaded;
    const has = list.length > 0 || uploaded > 0;
    //  올린 것이 있으면 줄로 보이고, 끌어 놓는 자리는 한 줄로 접힌다(시안의 파일 칸).
    upDrop.hidden = has; upMore.hidden = !has;
    const show = list;
    fileList.replaceChildren(...show.map(fileRow),
      ...(list.length > show.length ? [el('p', { class: 'cnh-files-more', text: `외 ${(list.length - show.length).toLocaleString('ko-KR')}개` })] : []));
    const n = Math.max(list.length, uploaded);
    filesR.textContent = st.running ? `${HUB_COPY.filesUp} ${(st.done + st.skipped).toLocaleString('ko-KR')}/${(st.total + st.skipped).toLocaleString('ko-KR')}`
      : n ? `${n.toLocaleString('ko-KR')}${HUB_COPY.filesN}` : auto.length ? '' : HUB_COPY.wOpt;
    //  아래 한 줄은 못 올린 것이 있을 때만(다시 시도할 곳을 말한다) — 진행은 줄과 머리가 말한다.
    upStat.textContent = st.failed > 0 ? hubUploadLine() : '';
    autoList.replaceChildren(...auto.map((f) => el('div', { class: 'cnh-auto-row', 'data-path': f.path },
      svgNode('cnh-auto-ic', M_ICON.folder),
      el('div', { class: 'cnh-auto-m' },
        el('span', { class: 'cnh-auto-txt', title: f.path }, el('b', { text: f.name }), ` · ${f.path.replace(/^\/Users\/[^/]+/, '~').replace(/^[A-Za-z]:\\Users\\[^\\]+/, '~')}`),
        el('span', { class: 'cnh-auto-on', text: f.line || HUB_COPY.autoOn })),
      el('button', { class: 'cnh-auto-stop', type: 'button', title: HUB_COPY.autoStop, 'aria-label': `${f.name} ${HUB_COPY.autoStop}`, glyph: '✕', onclick: () => { void stopFolder(f); } }))));
    syncGo.textContent = auto.length ? '관리' : folders ? HUB_COPY.syncGo : '앱에서 정하기';
    syncRow.dataset.enabled = String(auto.length > 0);
    syncRow.querySelector('b')!.textContent = auto.length ? '폴더 동기화 · 켜짐' : '폴더 동기화';
    syncRow.querySelector('.cnh-sync-m span')!.textContent = auto.length ? `${auto[0]!.name}${auto.length > 1 ? ` 외 ${auto.length - 1}개` : ''} 폴더를 계속 가져와요` : HUB_COPY.syncD;
    syncGo.classList.toggle('btn-primary', !auto.length);
    if (tour === 'files') paintSpot();
  }
  async function reloadFolders(): Promise<void> {
    if (!folders) return;
    auto = await folders.list().catch(() => auto);
    if (!gone) { paintFiles(); paintWelcome(); }
  }
  async function stopFolder(f: AutoFolder): Promise<void> {
    if (!folders) return;
    await folders.remove(f.path).catch(() => false);
    await reloadFolders();
  }
  /** 자동으로 가져올 폴더 정하기 — 이 컴퓨터의 창으로 폴더를 고르면 곧바로 지금 것을 가져오고, 앞으로 넣거나 고친 파일도 계속 가져온다.
   *  무엇을 하는지는 줄의 이름과 설명이 이미 말했다 — 고른 뒤 다시 묻지 않는다. 멈추기는 그 폴더 줄의 ✕. */
  function showFolders(): void {
    folderDialog?.remove();
    const close = (): void => { autoList.remove(); dialog.remove(); folderDialog = null; };
    const dialog = el('dialog', { class: 'cnh-folder-dialog' }, el('h2', { text: '폴더 동기화 관리' }), autoList,
      el('button', { type: 'button', class: 'btn btn-sm', text: '폴더 추가', onclick: () => { void pickAuto(); } }),
      el('button', { type: 'button', class: 'btn btn-sm', text: '닫기', onclick: close })) as HTMLDialogElement;
    dialog.addEventListener('cancel', close);
    folderDialog = dialog; document.body.append(dialog); dialog.showModal();
  }
  async function pickAuto(): Promise<void> {
    if (!folders || modalOpen) return;
    const f = await folders.pick().catch(() => null);
    if (!f || gone) return;
    void folders.sync(f.path);
    await reloadFolders();
  }

  /* ── 칸 ── */
  function tileNode(t: HubTile, run: RunFace | undefined, cur: boolean): HTMLElement {
    const f = tileFace(t, { run: run ?? null, picked: picked.has(t.key), team: teamKeys.has(t.key) });
    const right = f.mark === 'check'
      ? (() => { const c = el('span', { class: 'cnh-cbx', 'aria-hidden': 'true' }) as HTMLElement; if (f.state === 'sel') c.innerHTML = CHECK_SVG; return c; })()
      : f.mark === 'ok' ? el('span', { class: 'cnh-pill cnh-pill-ok', text: '연결됨' })
        : f.mark === 'team' ? el('span', { class: 'cnh-pill cnh-pill-team', text: HUB_COPY.teamTag })
          : f.mark === 'fix' ? el('span', { class: 'cnh-pill cnh-pill-fix', text: f.act }) : null;
    //  (#5999) 지금 칸을 맡은 도우미가 쉬고 있으면 «가져오는 중» 이라 말하지 않는다(누르면 창이 열리고 [이어서 하기] 가 있다).
    const sub = (f.sub === 'doing' || f.sub === 'turn') && restNow() ? HUB_COPY.restShort
      : f.sub === 'doing' ? HUB_COPY.doing : f.sub === 'turn' ? (curAskVia()?.key === t.key ? HUB_COPY.askViaTurn : HUB_COPY.turn) : f.sub === 'next' ? HUB_COPY.queued : f.sub;
    const attrs: Record<string, string | null> = { class: 'cnh-tile', type: 'button', 'data-key': t.key, 'data-state': f.state, 'data-team': f.mark === 'team' ? 'true' : null, 'aria-current': cur ? 'true' : null, title: t.label };
    if (f.mark === 'check') { attrs.role = 'checkbox'; attrs['aria-checked'] = f.state === 'sel' ? 'true' : 'false'; }
    const btn = el('button', { ...attrs, onclick: () => onTile(t, f.state) }, tileIcon(t), el('b', { class: 'cnh-tile-nm', text: t.label }), el('span', { class: 'cnh-tile-s', text: sub }), right) as HTMLElement;
    //  (#5999) 로그인을 건너뛰어 남겨 둔 앱 — 오류가 아니라 «로그인하면 이어서» 다. 다시 고르면 로그인 차례가 다시 선다.
    if (f.state === 'pick' && t.login && RUN.later.has(t.key)) btn.querySelector('.cnh-tile-s')!.textContent = HUB_COPY.loginLater;
    const extra = hubActions.map((fn) => { try { return fn(t); } catch (_) { return null; } }).filter(Boolean) as HTMLElement[];
    return extra.length ? el('div', { class: 'cnh-tile-w' }, btn, el('div', { class: 'cnh-tile-acts' }, ...extra)) as HTMLElement : btn;
  }
  function onTile(t: HubTile, st: string): void {
    if (st === 'pick' || st === 'sel') {
      if (picked.has(t.key)) picked.delete(t.key); else picked.add(t.key);
      if (!picked.size) reserved = false;
      paintTiles(); paintSel();
      return;
    }
    if (st === 'doing' || st === 'turn' || st === 'next') { openSheet(); return; }
    if (t.kind === 'app' && t.linked && (t.key === 'code:github' || t.key === 'code:gitlab')) {
      openDetail(t, true);
      return;
    }
    // 수집만 꺼진 앱은 상세에서 범위를 보고 켠다. 다시 로그인이 필요한 앱은 도우미에게 맡길 수 있다.
    //  (#6531) 연결 전용 앱(아웃룩 · 원드라이브)도 같다 — 다시 로그인이 필요한 계정의 길로 맡긴다(어느 계정인지 모르면 차례에서 묻는다).
    //  (#6921) 토큰을 다시 넣거나 다시 확인하는 일은 상세에서 한다 — 넣는 창과 [다시 확인] 이 거기 있다.
    if (st === 'fix' && t.kind === 'app' && !t.collectionOff && !t.tokenCheck && drive) { void begin(t); return; }
    openDetail(t);
  }
  const hit = (t: HubTile): boolean => { const q = query.toLowerCase(); return !q || `${t.label} ${t.icon} ${t.pane}`.toLowerCase().includes(q); };
  function matchAny(): boolean { return !!groups && [...groups.apps, ...groups.code, ...groups.db].some(hit); }
  /** [AI에게 부탁하기] — 찾는 앱이 목록에 없다. 앱 안이면 이 화면의 창에서(그 이름을 실어), 웹이면 종전대로 리브 세션으로. */
  function askFind(): void {
    const q = query.trim();
    if (drive) void begin(null, q ? planSay({ kind: 'app', label: q }) : null, q ? HUB_COPY.whatFind(q) : HUB_COPY.whatHelp);
    else void helpElsewhere();
  }
  function paintTiles(): void {
    if (!groups) return;
    const b = board();
    const faces = planFaces(b.steps, runTiles());
    const curKey = sheet === 'open' ? (b.cur?.key ?? null) : detail ? ((allTiles().find((t) => t.key === detailRow && t.pane === detail) ?? allTiles().find((t) => !!t.pane && t.pane === detail))?.key ?? null) : null;
    for (const [k, c] of Object.entries(chips)) c.setAttribute('aria-pressed', k === filter ? 'true' : 'false');
    chips.db.hidden = !groups.db.length;
    if (filter === 'db' && !groups.db.length) filter = 'all';
    const showApps = filter === 'all' || filter === 'work';
    const apps = showApps ? groups.apps.filter(hit) : [];
    const code = filter === 'all' || filter === 'code' ? groups.code.filter(hit) : [];
    const db = filter === 'all' || filter === 'db' ? groups.db.filter(hit) : [];
    appGrid.replaceChildren(...(apps.length ? apps.map((t) => tileNode(t, faces[t.key], t.key === curKey))
      : showApps && !query && !groups.apps.length ? [el('p', { class: 'cnh-empty', text: HUB_COPY.noApps })] : []));
    appGrid.hidden = !appGrid.childElementCount;
    codeGrid.replaceChildren(...code.map((t) => tileNode(t, faces[t.key], t.key === curKey)));
    dbGrid.replaceChildren(...db.map((t) => tileNode(t, faces[t.key], t.key === curKey)));   // 데이터베이스도 체크칸(2026-12-11)
    secCode.hidden = !code.length;
    secDb.hidden = !db.length;
    //  앱 칸이 비면 처음 보이는 묶음의 이름표를 위로 붙인다.
    secCode.classList.toggle('cnh-data-top', appGrid.hidden && !secCode.hidden);
    secDb.classList.toggle('cnh-data-top', appGrid.hidden && secCode.hidden && !secDb.hidden);
    const none = !!query && !apps.length && !code.length && !db.length;
    findNone.hidden = !none;
    if (none) findNone.querySelector<HTMLElement>('.cnh-find-q')!.textContent = query;
  }

  /* ── 손볼 것 — 맨 위 한 줄 · 레일 배지 ── */
  function paintAttn(): void {
    const list = groups ? [...groups.apps, ...groups.code].filter(needsFix) : [];
    setRailImportBadge(list.length);
    attn.hidden = !list.length;
    attn.replaceChildren(...list.slice(0, 3).map((t) => el('div', { class: 'cnh-attn', 'data-key': t.key },
      tileIcon(t),
      el('span', { class: 'cnh-attn-t' }, el('b', { text: t.label }), ' ' + fixWord(t.word)),
      el('button', { class: 'btn btn-sm cnh-attn-go', type: 'button', text: t.act || '다시 연결', onclick: () => onTile(t, 'fix') }))));
  }

  /* ── 아래 띠 ── */
  const webCodeChoice = (list: HubTile[]): HubTile | null =>
    !drive && list.length === 1 && (list[0].key === 'code:github' || list[0].key === 'code:gitlab') ? list[0] : null;
  function openManual(t: HubTile): void {
    picked.clear(); reserved = false; paintTiles(); paintSel(); openDetail(t, true);
  }
  function paintSel(): void {
    const list = pickedTiles();
    //  (#6173) 창을 먼저 띄운 동안(booting)은 띠를 숨긴다 — 창 아래로 비쳐 보였다. 실패하면 고른 칸과 함께 돌아온다.
    const on = !!groups && list.length > 0 && !booting;
    selbar.hidden = !on;
    root.classList.toggle('cnh-selecting', on);
    if (!on) return;
    selLogos.replaceChildren(...list.slice(0, 5).map((t) => tileIcon(t)));
    selNames.textContent = list.map((t) => t.label).join(' · ');
    const noAi = counts().ai < 1;
    const code = webCodeChoice(list);
    if (code) { selSub.textContent = '계정을 연결한 뒤 저장소를 고를 수 있어요.'; selGo.textContent = HUB_COPY.selManual; }
    else if (!drive) { selSub.textContent = HUB_COPY.selSubWeb; selGo.textContent = HUB_COPY.selApp; }
    else if (noAi) { selSub.textContent = HUB_COPY.selSubReserve; selGo.textContent = `${list.length}${reserved ? HUB_COPY.selReserved : HUB_COPY.selReserve}`; }
    else { selSub.textContent = HUB_COPY.selSub; selGo.textContent = `${list.length}${HUB_COPY.selGo}`; }
    selGo.disabled = modalOpen || (!!drive && noAi && reserved);
    //  한 앱만 골랐을 때만 — 직접 연결은 한 번에 한 앱이다(코드 · 데이터 줄은 상세가 따로 있다).
    const one = list.length === 1 && list[0]!.kind === 'app' && !!list[0]!.pane ? list[0]! : null;
    selManual.hidden = !one || !!code;
    selManual.onclick = one && !code ? () => openManual(one) : null;
  }
  selOff.onclick = () => { picked.clear(); reserved = false; paintTiles(); paintSel(); };
  selGo.onclick = () => { if (tour === 'apps') tourNext(); void selGoNow(); };

  /* ── 상세(오른쪽 칸) ── */
  function openDetail(t: HubTile, manual = false): void {
    if (!t.pane) return;
    detailRow = t.key;
    manualRow = manual ? t.key : null;
    if (manual) painted = null;   // 같은 앱의 상세가 AI 길로 그려져 있어도 사람 길로 다시 그린다
    const h = '#/connect/' + encodeURIComponent(t.pane);
    if (location.hash !== h && /^#\/(connect|welcome)/.test(location.hash) && !onb) location.hash = h;
    select(t.pane);
  }
  function closeDetail(): void {
    if (!detail && !aiPage) return;
    detail = null; detailRow = null; manualRow = null; wantPane = null; aiPage = false;
    paint();
    if (/^#\/connect\/.+/.test(location.hash)) location.hash = '#/connect';
  }
  pageBack.onclick = () => closeDetail();
  /** AI 계정 페이지를 연다(연결한 AI 칸을 눌렀다). 주소는 바꾸지 않는다 — #/connect/_ai 는 AI 칸으로 데려가는 주소다. */
  function openAiPage(): void {
    if (gone) return;
    aiPage = true; detail = null; detailRow = null;
    paint();
  }
  function paintDetail(): void {
    const want = aiPage ? PAGE_AI : detail;
    const on = !!want;
    page.hidden = !on;
    root.dataset.page = on ? 'true' : 'false';
    if (painted === want) return;
    painted = want;
    detailBox.replaceChildren();
    if (!want) return;
    try { scroll.scrollTop = 0; } catch (_) { /* 비치명 */ }
    const box = el('div', { class: 'cnh-detail' }) as HTMLElement;
    detailBox.append(box);
    if (want === PAGE_AI) {
      //  (#5999) 계정마다 [로그아웃] 이 선다(me-ai aiAccountParts — 로그인된 내 계정에만). 로그아웃하면 이 화면의 AI 칸도 다시 읽는다.
      box.append(el('div', { class: 'cnh-pg-h' }, el('h1', { class: 'v2-title', text: HUB_COPY.aiPageT }), el('p', { class: 'v2-desc', text: HUB_COPY.aiPageD })),
        myAiAccountsGrid({ onLogout: () => { if (aiList) void aiList.reload(); else void reloadTiles(); },
          onFlow: ({ ai, why }) => { void openFlow({ ai, back: null, ...(why ? { why } : {}) }); } }));
      return;
    }
    //  (#6539) 앱 상세는 주인 줄(app:<상세>)을 말한다 — 구글 드라이브 · 캘린더 줄로 열어도 AI 계정 길은 지메일 줄로 잇는다(detailTile).
    const first = detailTile(allTiles(), want, detailRow);
    const named = allTiles().some((t) => t.pane === want && t.key === detailRow);   // 줄을 눌러 열었나(주소로 열었으면 아니다)
    const collectionOff = first?.collectionOff === true;
    const linked = !!first && !collectionOff && !connectionOnlyApp(first) && first.kind === 'app' && want !== PANE_GIT && want !== PANE_DB && (first.linked || first.tone === 'on' || needsFix(first));
    //  연결 전용 앱은 선택한 제공자의 연결만 확인한다. 그 외 앱의 [ChatGPT 로 연결] — 앱을 정하지 않은 일감처럼 도우미에게 말로 맡긴다(차례 칸으로 올리지 않는다). 차례 칸은 «그 앱이 연결됐나»
    //   로 끝을 재는데, ChatGPT 길은 이미 다른 길로 이어진 앱에도 있고(그 칸은 올리자마자 끝난 것이 된다) 이어도 앱 칸의 연결 여부를 바꾸지 않는다.
    //   앱 안에서만(맡길 세션이 있을 때) 준다 — 웹에서는 상세의 직접 여는 링크가 남는다. AI 가 없으면 begin 이 AI 계정부터 연결하게 한다.
    const aiVia = first && first.kind === 'app' && want !== PANE_GIT && want !== PANE_DB && drive
      ? (provider: 'claude' | 'chatgpt'): void => {
        closeDetail();
        const item = appViaItem(first, provider);
        if (item.connectionOnly) {
          const login = loginNeed(item.ai, groups!.ai);
          enqueue(login ? [{ ...loginItem(login), connectionOnly: true }, item] : [item]);
          return;
        }
        const job = { say: connectSayVia(first.label, provider), what: HUB_COPY.whatVia(first.label) };
        //  그 AI 의 로그인이 라이블리에 없으면 로그인 차례가 먼저 서고, 끝나면 이 말을 맡긴다(runThen).
        const need = loginNeed('codex', groups!.ai);
        if (need && (planLive() || counts().ai > 0 || canLoginNow())) enqueue([loginItem(need), appViaItem(first, provider)]);
        else if (!need && planLive()) enqueue([appViaItem(first, provider)]);
        else void begin(null, job.say, job.what);
      } : null;
    //  상세의 «로그인부터» 카드도 같은 차례로 — 로그인한 뒤 그 연결로 이어진다. 이미 다른 길로 이어진 앱이면 로그인까지만(이을 것이 없다).
    //   웹에는 맡길 도우미가 없다 — 로그인까지 하고 이 앱의 상세로 돌아온다(거기서 그 AI 의 화면을 직접 연다).
    const loginFirst = first && first.kind === 'app' ? (provider: 'claude' | 'chatgpt'): (() => void) | null => {
      const need = groups ? loginNeed(provider === 'chatgpt' ? 'codex' : 'claude', groups.ai) : null;
      if (!need) return null;
      if (aiVia && (provider === 'chatgpt' || connectionOnlyApp(first))) return () => aiVia(provider);
      return () => {
        closeDetail();
        if (drive && provider === 'claude') enqueue([loginItem(need), appViaItem(first, provider)]);
        else void openFlow({ ai: need.ai, back: null, why: 'app', app: first.pane });
      };
    } : null;
    const onChange = (): void => { void reloadTiles(); };
    //  연결된 앱 — 옛 상세 위에 «지금» 한 칸(모으는 곳 · 마지막으로 가져온 때 · 말로 범위 바꾸기 · 다시 로그인)을 얹는다.
    if (linked) {
      const now = el('div', { class: 'cnh-pg-now' }) as HTMLElement;
      const rest = el('div') as HTMLElement;
      box.append(now, rest);
      appDrawer(now, first!);
      void renderConnectApp(rest, want, { ai: null, aiVia, loginFirst, onChange }).then(() => {
        //  옛 상세의 머리(로고 · 이름)를 «지금» 칸 위로 올린다 — 이름이 두 번 서지 않게 «지금» 칸의 머리는 걷는다.
        const h = rest.querySelector('.cn-head');
        if (h && box.isConnected) { now.querySelector('.cnh-d-h')?.remove(); box.insertBefore(h, now); }
      });
      return;
    }
    const ai = first && !collectionOff && manualRow !== first.key && detailHandsOff(first, { aiOn: counts().ai, canDrive: !!drive })
      ? { label: first.label, connect: () => {
        const now = allTiles().find((t) => t.key === first.key) || first;
        const dk = dataKindOf(now);
        closeDetail();
        void begin(!named && dk ? { ...now, label: DATA_GROUP_LABEL[dk] } : now);
      } } : null;
    box.dataset.way = ai ? 'ai' : 'manual';   // 어느 길로 연 상세인가 — AI 에게 맡김 · 사람이 직접(시험 · 진단이 읽는다)
    //  (#6539) 코드 저장소 상세는 누른 줄의 곳만 보인다 — 깃허브 · 깃랩 줄이 앱 상태를 못 읽어 이 상세를 열면 그 곳의 저장소다.
    //   주소(#/connect/_git)로 열었으면 «다른 Git 저장소» 다(그 주소의 이름이 그 줄이다).
    const codeHost = codePaneHost(named ? detailRow : null);
    void (want === PANE_GIT || want === PANE_DB ? renderConnectData(box, want, { ai, codeHost }) : renderConnectApp(box, want, {
      ai, aiVia, loginFirst, focusCollection: collectionOff, onChange,
    }));
  }
  /** 연결된 앱의 서랍. 모으는 곳은 수집 단위(/api/ui/collect/units)에서 센다 — 못 읽으면 그 줄만 비운다. */
  function appDrawer(box: HTMLElement, t: HubTile): void {
    const face = tileFace(t, { run: null, picked: false, team: teamKeys.has(t.key) });
    const fixing = face.state === 'fix';
    const stLine = el('div', { class: 'cnh-d-st', 'data-fix': fixing ? 'true' : 'false', text: fixing ? fixWord(t.word) : HUB_COPY.dOk }) as HTMLElement;
    const nums = el('div', { class: 'cnh-d-nums' }) as HTMLElement;
    const kv = el('dl', { class: 'cnh-d-kv' }, el('dt', { text: HUB_COPY.dWay }), el('dd', { text: t.word })) as HTMLElement;
    const extra = hubActions.map((fn) => { try { return fn(t); } catch (_) { return null; } }).filter(Boolean) as HTMLElement[];
    const arrow = (): HTMLElement => el('span', { class: 'cnh-d-arr', 'aria-hidden': 'true', glyph: '›' }) as HTMLElement;
    const offLink = el('button', { class: 'cnh-d-link cnh-d-red', type: 'button', text: HUB_COPY.dOff }) as HTMLButtonElement;
    offLink.hidden = true;
    const summary = (): HTMLElement[] => [
      el('div', { class: 'cnh-d-h' }, tileIcon(t), el('div', { class: 'cnh-d-ht' }, el('b', { class: 'cnh-d-name', text: t.label }), stLine)) as HTMLElement,
      el('div', { class: 'cnh-d-box' }, ...extra, nums) as HTMLElement,
      kv,
      drive ? el('div', { class: 'cnh-d-scope' }, el('span', { text: HUB_COPY.dScope + ' ' }),
        el('button', { class: 'cnh-link', type: 'button', text: HUB_COPY.dScopeGo,
          onclick: () => { closeDetail(); void begin(null, `${t.label}에서 모으는 범위를 바꾸고 싶어요. 지금 모으는 곳을 보여 주고, 무엇을 더하거나 뺄지 물어봐 주세요.`, HUB_COPY.whatScope(t.label)); } }),
        el('div', { class: 'cnh-d-ex', text: HUB_COPY.dScopeEx })) as HTMLElement : null,
      el('div', { class: 'cnh-d-links' },
        el('a', { class: 'cnh-d-link cnh-d-adv', href: collectorSettingsHref(t.pane) }, HUB_COPY.dAdv, arrow()),
        el('button', { class: 'cnh-d-link', type: 'button', onclick: () => { closeDetail(); if (drive) void begin(t); else openInApp([t], webNoteSub); } }, HUB_COPY.dRe, arrow()),
        offLink) as HTMLElement,
    ].filter((x): x is HTMLElement => !!x);
    box.classList.add('cnh-d');
    box.replaceChildren(...summary());
    const cell = (b: string, sub: string): HTMLElement => el('div', {}, el('b', { text: b }), el('span', { text: sub })) as HTMLElement;
    void api('/api/ui/collect/units?app=' + encodeURIComponent(t.pane)).then((r: any) => {
      if (gone || !box.isConnected) return;
      const units = ((Array.isArray(r?.units) ? r.units : []) as UnitIn[]).filter((u) => u && u.state === 'active');
      const last = units.map((u) => u.read_at || u.last_item_at || '').filter(Boolean).sort().pop() || '';
      const kinds = new Map<string, number>();
      for (const u of units) kinds.set(u.kind, (kinds.get(u.kind) || 0) + 1);
      const top = [...kinds.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '';
      if (last && !fixing) stLine.textContent = `${HUB_COPY.dOk} · ${relTime(last)} ${HUB_COPY.dGot}`;
      nums.replaceChildren(cell(units.length.toLocaleString('ko-KR'), (kinds.size === 1 && KIND_LABEL[top]) || HUB_COPY.dWhere), cell(last ? relTime(last) : '—', HUB_COPY.dLast));
      const first = units[0];
      kv.prepend(el('dt', { text: HUB_COPY.dWhere }), el('dd', { text: first ? `${unitDisplayName(first)}${units.length > 1 ? ` 외 ${(units.length - 1).toLocaleString('ko-KR')}개` : ''}` : HUB_COPY.dNone }));
    }).catch(() => { nums.hidden = !extra.length; });
    void appDisconnector(t.pane).then((off) => {
      if (!off || gone || !box.isConnected) return;
      const run = off.run;
      if (!run) { if (off.note) offLink.replaceWith(el('span', { class: 'cnh-d-offnote', text: off.note })); return; }
      offLink.hidden = false;
      offLink.onclick = async () => { if (await run()) { closeDetail(); void reloadTiles(); } };
    }).catch(() => { /* 끊을 길을 못 읽었다 — 링크를 두지 않는다 */ });
  }

  /* ── 가져오는 중(덮는 창) ── */
  /**
   * 서 있는 세션의 물음을 그린다 — 열린 것만 · 새 칸을 맡기는 동안(askHold)은 하나도 · 맡기며 내린 앞 일의 것(askGone)은 빼고.
   *  (2026-12-17 상민) 다른 앱을 맡긴 창 아래에 앞 일의 물음(«이번에 연결할 RDS 는 어느 것인가요?»)이 남지 않게.
   */
  /**
   * (#6584 원준 2026-12-22 «채널이 엄청 많은 회사도 있다 — 카드 말고 목록에서 찾게 · 검색도») 팀 차례의 여러 개 고르기 물음을 목록으로 세운다.
   *  물음 카드(asks/kind-choice)는 그대로 두고 그 위에 검색 칸과 «n개 선택 · 모두» 줄만 얹는다. 모양은 CSS 가 바꾼다(.cnh-ask-rows).
   *  고르기 · 보내기는 카드의 단추를 그대로 누른다 — 판정이 한 곳에 남는다.
   */
  function teamAskList(): void {
    if (!teamRun()) return;
    askList.querySelectorAll<HTMLElement>('.liv-pick-card').forEach((card) => {
      const grid = card.querySelector<HTMLElement>('.liv-pick-grid');
      if (!grid || card.dataset.rows === '1' || !grid.querySelector('.liv-pick[aria-pressed]')) return;
      card.dataset.rows = '1';
      const rows = (): HTMLButtonElement[] => Array.from(grid.querySelectorAll<HTMLButtonElement>('.liv-pick[aria-pressed]:not(.liv-pick-add)'));
      const shown = (): HTMLButtonElement[] => rows().filter((b) => !b.hidden);
      const find = el('input', { class: 'cnh-ask-find', type: 'search', placeholder: HUB_COPY.teamAskFind, 'aria-label': HUB_COPY.teamAskFind, autocomplete: 'off' }) as HTMLInputElement;
      const count = el('b', { class: 'cnh-ask-n', 'aria-live': 'polite' }) as HTMLElement;
      const all = el('button', { class: 'cnh-ask-all', type: 'button', 'aria-pressed': 'false' }, el('span', { text: HUB_COPY.teamAskAll }), el('i', { 'aria-hidden': 'true' })) as HTMLButtonElement;
      const none = el('p', { class: 'cnh-ask-none', text: HUB_COPY.teamAskNone, hidden: true }) as HTMLElement;
      const sync = (): void => {
        const on = rows().filter((b) => b.classList.contains('on')).length;
        const vis = shown();
        count.textContent = HUB_COPY.teamAskCount(on);
        all.setAttribute('aria-pressed', String(vis.length > 0 && vis.every((b) => b.classList.contains('on'))));
        all.hidden = !vis.length; none.hidden = vis.length > 0;
      };
      find.oninput = () => {
        const q = find.value.trim().toLowerCase().replace(/^#/, '');
        for (const b of rows()) b.hidden = !!q && !(b.textContent ?? '').toLowerCase().includes(q);
        sync();
      };
      all.onclick = () => { const vis = shown(); const want = !vis.every((b) => b.classList.contains('on')); for (const b of vis) if (b.classList.contains('on') !== want) b.click(); sync(); };
      grid.addEventListener('click', () => { setTimeout(sync, 0); });
      grid.classList.add('cnh-ask-rows');
      grid.before(el('div', { class: 'cnh-ask-tools' }, find), el('div', { class: 'cnh-ask-sel' }, count, all));
      grid.after(none);
      sync();
    });
  }
  function applyAsks(sid: string): void {
    asks = askHold ? [] : askRows.filter((a) => a.status === 'open' && !askGone.has(a.id));
    syncAskCards(askList, asks, { refresh: () => refreshAsks(sid) });
    teamAskList();
    paintSheet(); paintQbar();
    trackQuiet(); void syncClose();
  }
  const dropRun = (): void => {
    if (!stood) return;
    try { stood.term?.destroy(); } catch (_) { /* 비치명 */ }
    try { stood.web?.destroy(); } catch (_) { /* 비치명 */ }
    try { stood.offAsk(); } catch (_) { /* 비치명 */ }
    stood = null; handoff = false; webUrl = ''; asks = []; askRows = []; handEndAt = 0;
    termHost.replaceChildren(); webHost.replaceChildren(); askList.replaceChildren();
    if (noteTimer) { clearInterval(noteTimer); noteTimer = undefined; }
    note = null; noteFeed = noteFeedEmpty(); noteFeedSid = ''; noteGrewAt = 0; noteSeen = false; handFor = null;
  };
  /**
   * (#5999 · 2026-12-15) 쉬는 도우미의 창 — 대화 · 물음 · 말 읽기만 걷는다(끊긴 대화창을 보이지 않는다). **브라우저는 그대로 둔다**:
   *  사람이 로그인하던 탭이다(비밀번호를 치는 중일 수 있다). 마지막으로 읽은 도우미의 말도 그대로 둔다.
   */
  const restStood = (): void => {
    if (!stood) return;
    try { stood.term?.destroy(); } catch (_) { /* 비치명 */ }
    try { stood.offAsk(); } catch (_) { /* 비치명 */ }
    stood.term = null; stood.offAsk = () => { /* 걷었다 */ };
    asks = []; askRows = []; termHost.replaceChildren(); askList.replaceChildren();
    if (noteTimer) { clearInterval(noteTimer); noteTimer = undefined; }
  };
  /** 그 도우미가 닫혔다(화면이 닫았다 · 멈춘 것을 봤다 · 말을 전하지 못했다) — 끝나지 않은 연결이면 쉬는 창으로, 끝난 차례면 종전대로 다 걷는다. */
  const enterRest = (sid: string): void => {
    if (RUN.sessionId !== sid) return;
    RUN.closed = sid;
    if (note) RUN.said = note;
    if (restNow()) restStood();
    else { const kept = note; dropRun(); note = kept; }   // 마지막으로 읽은 말은 그대로 둔다(빈 칸 · 오류로 바꾸지 않는다)
    paintTiles(); paintSheet(); paintQbar();
  };
  /** (#5999) «바로 연결» 칸의 허용 화면을 치운다(그 탭도 없앤다 — 다음 앱은 새 탭으로 연다). */
  const dropPage = (): void => {
    if (!stoodPage) return;
    try { stoodPage.h.destroy(); } catch (_) { /* 비치명 */ }
    stoodPage = null;
    if (!stood) { webHost.replaceChildren(); webUrl = ''; }
  };
  /** 지금 칸의 허용 화면을 브라우저 칸에 세운다 — 같은 주소면 그대로 둔다. 허용을 마치고 돌아오면 상태를 곧바로 다시 읽는다. */
  const ensurePage = (): void => {
    const d = RUN.direct;
    if (!d || d.external || !d.url || teamSlack(d.key) || !drive || !drive.page) { dropPage(); return; }
    if (stoodPage && stoodPage.url === d.url) return;
    dropPage();
    openDirect(d, d.url);
  };
  /** 허용 화면 칸을 세운다 — open 은 실을 주소(처음엔 허용 주소 · 슬랙이 주소 입력 화면으로 돌리면 로그인 화면 — slackLoginSwap). stoodPage 의 열쇠는 늘 허용 주소(d.url)다. */
  const openDirect = (d: DirectNow, open: string): void => {
    if (!drive || !drive.page) return;
    const app = d.key.split(':')[1];
    let h: { destroy(): void } | null = null;
    try {
      h = drive.page(webHost, DIRECT_TAB, open, (url) => {
        if (gone || webUrl === url) return;
        webUrl = url;
        const cur = RUN.direct;
        if (cur !== d || cur.external) return;
        //  (#6494) 슬랙이 «워크스페이스의 Slack URL» 화면으로 돌렸다(로그인 안 된 브라우저) — 같은 redir 을 단 이메일 로그인 화면으로 바꿔 싣는다.
        //   로그인하면 슬랙이 그 계정의 워크스페이스를 고르게 하고 허용 화면으로 간다. 한 시도에 SLACK_LOGIN_SWAPS 번까지(돌고 돌지 않게).
        const login = slackLoginSwap(app, url);
        if (login && (d.swaps ?? 0) < SLACK_LOGIN_SWAPS) {
          d.swaps = (d.swaps ?? 0) + 1;
          //  알림 안에서 그 칸을 부수지 않는다 — 한 박자 뒤에 같은 차례일 때만 바꿔 싣는다(아래 슬랙 앱 갈래와 같다).
          setTimeout(() => { if (!gone && RUN.direct === d && stoodPage?.url === d.url) { dropPage(); openDirect(d, login); } }, 0);
          return;
        }
        //  (#6205) 로그인부터 연 칸 — 로그인 뒤 허용 화면이 아니라 슬랙 앱으로 갔으면 허용 주소로 다시 싣는다(한 번만).
        if (open !== d.url && directSignedIn(app, url)) {
          //  알림 안에서 그 칸을 부수지 않는다 — 한 박자 뒤에 같은 차례일 때만 바꿔 싣는다.
          setTimeout(() => { if (!gone && RUN.direct === d && stoodPage?.url === d.url) { dropPage(); openDirect(d, d.url); } }, 0);
          return;
        }
        const back = directReturned(url, relayReturnOf, hubCallback());
        if (!back) return;
        if (back.ok) { cur.back = true; cur.backAt = Date.now(); cur.err = ''; } else { cur.err = back.elsewhere ? HUB_COPY.directElsewhere : (back.err || HUB_COPY.openFail); }
        paintSheet(); paintQbar();
        if (back.ok) void reloadTiles();
      }, webTabs);
    } catch (e) { console.warn('[connect-hub] 허용 화면을 세우지 못했다', e); }
    if (!h) { d.err = HUB_COPY.openFail; return; }
    stoodPage = { url: d.url, h };
    webHost.hidden = false;
  };
  /**
   * (#5999) 도우미의 말을 읽는다 — 대화 기록 문(공통 대화 줄)을 이어 읽어서(처음만 꼬리, 다음부터 새 줄만 — noteFeedNext).
   *  못 읽으면 그대로 둔다(창은 다른 표시로 돈다). 새 줄이 없어도 말을 다시 잰다 — «말 뒤 조용함» 은 시간이 만든다.
   */
  const readNote = async (sid: string): Promise<void> => {
    if (noteReading) return;
    noteReading = true;
    try {
      if (noteFeedSid !== sid) { noteFeedSid = sid; noteFeed = noteFeedEmpty(); noteSeen = false; }
      const headers: Record<string, string> = {};
      const tok = localStorage.getItem(TOKEN_KEY); if (tok) headers.Authorization = 'Bearer ' + tok;
      const res = await fetch(apiUrl('/api/ui/terminal/sessions/' + encodeURIComponent(sid) + '/transcript?' + noteFeedQuery(noteFeed)), { headers, credentials: 'same-origin' });
      if (!res.ok || gone || RUN.sessionId !== sid || noteFeedSid !== sid) return;
      const num = (h: string): number => { const v = res.headers.get(h); return v === null || v === '' ? NaN : Number(v); };
      const r = noteFeedNext(noteFeed, { text: await res.text(), to: num('X-Log-To'), bytes: num('X-Log-Bytes'), uuid: res.headers.get('X-Session-Uuid') || '' });
      if (gone || noteFeedSid !== sid) return;
      const grew = r.feed.to !== noteFeed.to || r.feed.lines.length !== noteFeed.lines.length;
      noteFeed = r.feed;
      if (r.reset) return;   // 대화 파일이 갈렸다 — 다음 판이 꼬리부터 다시 읽는다
      if (grew || !noteGrewAt) noteGrewAt = Date.now();
      const next = helperNoteOf(noteFeed.lines as Parameters<typeof helperNoteOf>[0],
        { sinceMs: RUN.sentAt ? RUN.sentAt - NOTE_SINCE_SLACK_MS : 0, quietMs: Date.now() - noteGrewAt });
      // 이전 앱을 건너뛴 직후, 같은 세션의 다음 지시가 기록되기 전까지는 지난 오류를 다시 띄우지 않는다.
      if (next?.subscriptionError && next.at && next.at === RUN.previousError) { noteSeen = true; return; }
      if (JSON.stringify(next) === JSON.stringify(note)) { noteSeen = true; return; }
      note = next;
      noteSeen = true;
      paintTiles(); paintSheet(); paintQbar();
      void settleDeclined();
    } catch (_) { /* 비치명 — 다음 판에 다시 읽는다 */ }
    finally { noteReading = false; }
  };
  /**
   * (상민 2026-12-17 «여기서 멈출게요 눌렀는데 도우미가 끝나 버림 · 뒤에 앱 많이 남았는데») 도우미가 알린 지금 칸의 끝을 읽는다 —
   *  건너뜀이면 그 칸을 «건너뜀» 으로 두고 다음 칸을 곧바로 맡긴다(사람이 [건너뛰기] 를 누르지 않아도). 끝냄이면 상태를 다시 읽는다.
   *  종전엔 도우미가 말로만 «멈췄어요» 하고 턴을 끝내 창이 그 칸을 «확인이 필요해요» 로 둔 채 멈췄다. 판정은 hub-model.ts stepEndMove,
   *  끝을 적는 쪽은 서버(session_connect_step · src/sessions/connect-step.ts). 못 읽으면 그대로 둔다(옛 서버 · 잠깐 끊김 — 사람은 [건너뛰기] 로 넘긴다).
   */
  let stepReading = false;
  const readStep = async (sid: string): Promise<void> => {
    const it = curItem();
    if (stepReading || gone || !it || !planLive() || RUN.sent !== it.key || RUN.sessionId !== sid || sending || booting || RUN.resuming || RUN.approvalCheck) return;
    if (it.way === 'direct' || inlineLoginStep(it)) return;   // 도우미에게 맡기지 않은 칸(바로 연결 · 로그인 · 직접 승인)
    stepReading = true;
    try {
      const r: any = await api('/api/ui/me/connect/turn?session_id=' + encodeURIComponent(sid));
      if (gone || RUN.sessionId !== sid || curItem() !== it || RUN.sent !== it.key || sending) return;
      const raw = r && r.ended;
      const e = raw && (raw.outcome === 'done' || raw.outcome === 'skipped')
        ? { outcome: raw.outcome as 'done' | 'skipped', label: typeof raw.label === 'string' ? raw.label : null, at: Number(raw.at) || 0 } : null;
      if (e && (!stepEndSeen || stepEndSeen.at !== e.at)) stepEndSeen = { at: e.at, first: Date.now(), done: false };
      const seen = e && stepEndSeen && stepEndSeen.at === e.at ? stepEndSeen : null;
      const move = stepEndMove({ ended: e, cur: planStepName(it), turnOver: note?.waiting === true || busyOf(sid) === false,
        seenMs: seen ? Date.now() - seen.first : 0, handled: !!seen?.done });
      if (!move || move === 'wait' || !seen) return;
      seen.done = true;
      //  (#6584) 팀 랜딩 온보딩의 AI 팀원 칸은 줄(칸 목록)로 끝을 잴 수 없다 — 서버의 온보딩 상태를 읽어 끝낸다(teamAgentCheck).
      if (move === 'recheck' && it.key === TEAM_AGENT_ITEM_KEY) { void teamAgentCheck(it); return; }
      if (move === 'recheck') { void reloadTiles(); return; }
      RUN.skipped.add(it.key);
      RUN.told.add(it.key);   // 도우미가 스스로 건너뛰었다 — 다음 말에 «사용자가 [건너뛰기]를 눌렀어» 머리를 붙이지 않는다(#6505 connectSaySkipped)
      if (RUN.direct && RUN.direct.key === it.key) RUN.direct = null;
      void advance();   // 다음 칸을 같은 도우미에 맡긴다 — 남은 칸이 없으면 차례가 끝난다(끝 칸 · 도우미 닫기)
    } catch (_) { /* 비치명 — 다음 판에 다시 읽는다 */ }
    finally { stepReading = false; }
  };
  /* ── (#5999) 연결이 끝나면 도우미를 닫는다 ── */
  let closeBusy = false; let closeTimer = 0; let closeTries = 0; let closeFor = '';
  /**
   * 지금 도우미를 닫아 달라고 부를 때인가 — 말을 맡기는 중이 아니고 · 로그인 넘김 · 물음이 걸려 있지 않고, 그리고
   *  · 차례 있는 연결: 차례가 다 끝났고(건너뜀 포함) 사람이 도우미와의 대화를 펴 두지 않았다.
   *  · 차례 없는 연결(2026-12-15): 도우미가 쉬는 채로 TALK_QUIET_MS 가 이어졌다(trackQuiet — 끝을 알려 줄 칸이 없어 조용함으로 잰다).
   *    이 화면이 맡긴 연결만이다 — 이어받은 도우미는 부르지 않는다(RUN.own 머리말).
   *  도우미가 아직 일하는 중인지는 부르기 직전에 세션 목록으로 보고(syncClose), 서버가 한 번 더 본다
   *  (일하는 중 · 물음 · 방금 맡김이면 닫지 않고 다시 부르라고 답한다 — 서버 판정이 정본이다).
   */
  const closeReady = (): boolean => !gone && !!drive && !!RUN.sessionId && RUN.closed !== RUN.sessionId
    && !sending && !booting && !RUN.resuming && !handoff && asks.length === 0
    && (planOver() ? !help : talkRun() && quietAt > 0 && Date.now() - quietAt >= TALK_QUIET_MS);
  /**
   * (#5999 · 2026-12-15) 차례 없는 연결의 조용함을 잰다 — 도우미가 쉬는 중이고(세션 목록이 그렇게 말할 때만 — 모르면 재지 않는다) ·
   *  넘김 · 물음이 없고 · 말을 맡기는 중이 아닌 상태가 **이어진** 시간. 하나라도 깨지면 처음부터 다시 잰다: 넘김이 방금 걷혔거나([완료] 뒤
   *  화면이 도우미를 깨우는 틈) 방금 쉬기 시작했으면(턴 사이의 짧은 쉼) 그때부터 TALK_QUIET_MS 를 기다린다.
   */
  function trackQuiet(): void {
    const sid = RUN.sessionId;
    const calm = !gone && !!drive && !!sid && talkRun() && RUN.own && RUN.closed !== sid
      && !sending && !booting && !RUN.resuming && starting.size === 0 && !handoff && asks.length === 0 && busyOf(sid) === false;
    if (!calm) { quietAt = 0; if (quietTimer) { window.clearTimeout(quietTimer); quietTimer = 0; } return; }
    if (!quietAt) quietAt = Date.now();
    const left = TALK_QUIET_MS - (Date.now() - quietAt);
    if (left <= 0) { void syncClose(); return; }
    if (!quietTimer) quietTimer = window.setTimeout(() => { quietTimer = 0; trackQuiet(); }, left);
  }
  async function syncClose(): Promise<void> {
    if (closeBusy || closeTimer || !closeReady()) return;
    const sid = RUN.sessionId as string;
    if (closeFor !== sid) { closeFor = sid; closeTries = 0; }
    if (closeTries >= HELPER_CLOSE_TRIES) return;
    const later = (): void => { closeTimer = window.setTimeout(() => { closeTimer = 0; void syncClose(); }, HELPER_CLOSE_RETRY_MS); };
    //  도우미가 아직 일하는 중이면(세션 목록이 그렇게 말하면) 서버를 부르지 않고 잠깐 뒤 다시 본다. 모르면 서버에 묻는다(서버가 다시 가른다).
    let busyNow: boolean | null = null;
    try { busyNow = drive!.busy ? drive!.busy(sid) : null; } catch (_) { busyNow = null; }
    if (busyNow === true) { later(); return; }
    closeTries++; closeBusy = true;
    let again = false;
    try {
      const r: any = await api('/api/ui/me/connect/close', { method: 'POST', body: JSON.stringify({ session_id: sid }) });
      if (r && r.closed === true) {
        //  닫혔다 — 차례가 끝난 도우미면 그 세션의 대화 · 브라우저 · 물음 · 말 읽기를 걷는다(마지막으로 읽은 말은 그대로 둔다).
        //   차례 없는 연결이면 창이 «도우미가 쉬고 있어요» 로 바뀐다(대화만 걷고 브라우저는 둔다 — enterRest).
        enterRest(sid);
      } else again = !!(r && r.retry);
    } catch (e: any) {
      //  서버가 거절했으면(내 도우미가 아니다 · 이 문이 없는 옛 서버) 다시 부르지 않는다. 그 밖(연결 끊김 · 서버 고장)은 잠깐 뒤 다시.
      const st = Number(e && e.status) || 0;
      again = !(st >= 400 && st < 500);
    } finally { closeBusy = false; }
    if (gone) return;
    if (RUN.closed === sid) { paintSheet(); paintQbar(); return; }
    //  다시 불러도 같은 답이면 이 세션은 여기서 그만 부른다(화면을 그릴 때마다 다시 부르지 않게) — 서버 정비가 맡는다.
    if (!again) { closeTries = HELPER_CLOSE_TRIES; return; }
    if (closeTries < HELPER_CLOSE_TRIES) later();
  }
  const ensureRun = (): void => {
    const sid = RUN.sessionId;
    if (!sid || !drive) return;
    //  (#5999) 닫은 도우미는 다시 세우지 않는다 — 다음 차례가 새 세션을 받으면 그때 세운다.
    //   (2026-12-15) 다만 연결이 끝나지 않았으면(쉬는 중) 대화 없이 **브라우저만** 세운다 — 사람이 로그인하던 탭이 그대로 보인다.
    const rest = restNow();
    if (RUN.closed === sid && !rest) return;
    if (stood && stood.sid === sid) { if (rest) restStood(); return; }
    dropRun();
    let term: { destroy(): void } | null = null; let web: { destroy(): void } | null = null;
    if (rest) { if (!note) note = RUN.said; }
    else {
      try { term = drive.session(termHost, sid, (nid) => { if (gone || !nid || RUN.sessionId !== sid) return; RUN.sessionId = nid; if (sheet) { dropRun(); ensureRun(); } }); }
      catch (e) { console.warn('[connect-hub] 세션 화면을 세우지 못했다', e); }
    }
    if (!term && !rest) {
      //  세션 화면을 못 세웠다 — 세션은 이미 일하고 있다. 창을 닫고 이유를 한 줄로(그 세션은 왼쪽 목록에서 열 수 있다).
      sheet = null;
      toast(HUB_COPY.openFail, true);
      queueMicrotask(() => { if (!gone) paint(); });
      return;
    }
    try {
      web = drive.browser(webHost, sid,
        (on, ans) => {
          if (gone) return;
          //  (#6509) 사람이 방금 넘김에 답했다 — [못 해요] 면 지금 칸에 적는다(AI 가 다른 길 없이 턴을 끝내면 건너뛰고 다음 칸으로).
          if (ans) { heardAnswer(ans); if (handoff === !!on) { paintTiles(); paintSheet(); paintQbar(); return; } }
          if (handoff === !!on) return;
          handoff = !!on;
          if (on) handFor = RUN.sent;   // (#6509) 이 넘김의 답은 지금 맡긴 칸의 것이다
          if (!on) handEndAt = Date.now();   // 넘김이 방금 걷혔다 — [완료] 를 눌렀으면 화면이 곧 도우미를 깨운다(그 틈에는 닫지 않는다)
          paintTiles(); paintSheet(); paintQbar(); trackQuiet(); void syncClose();
        },
        (url) => { if (gone || webUrl === url) return; webUrl = url; if (primedFor) paintSheet(); else paintCover(); }, webTabs);
    } catch (e) { console.warn('[connect-hub] 브라우저를 세우지 못했다', e); }
    webHost.hidden = !web;
    //  쉬는 도우미 — 대화 · 물음 · 말 읽기는 세우지 않는다(그 세션은 닫혔다).
    if (rest) { stood = { sid, term: null, web, offAsk: () => { /* 없다 */ } }; return; }
    //  이 세션의 AI 가 건 물음(고르기 등) — 대화창 대신 브라우저 아래에 그린다.
    const offAsk = watchAsks(sid, (rows) => {
      if (gone) return;
      askRows = rows;
      applyAsks(sid);
    });
    stood = { sid, term, web, offAsk };
    //  (#5999) 도우미의 말 — 창이 떠 있는 동안 몇 초마다 읽는다.
    void readNote(sid);
    //  접어 둔 동안(mini)에도 읽는다 — 띠가 «확인이 필요해요» 를 말하는 유일한 자리다(이어 읽기라 빈 판은 가볍다).
    noteTimer = window.setInterval(() => { if (sheet) { void readNote(sid); void readStep(sid); } }, NOTE_POLL_MS);
  };
  function openSheet(): void {
    if (gone || !runOn()) return;
    sheet = 'open';
    paint();
  }
  miniBtn.onclick = () => {
    if (RUN.flow?.done) { flowClose(); return; }
    if (planOver()) { closeFinished(); return; }
    if (planLive()) { if (!guided()) foldSheet(); return; }   // 팀 창은 접거나 미루지 않는다(이 단추도 숨어 있다)
    shutTalk();
  };
  function foldSheet(): void { sheet = 'mini'; help = false; RUN.talk = false; paint(); }
  /**
   * (#5999 · 2026-12-15) 차례 없는 연결의 창을 사람이 닫았다(닫기 단추 · 바깥 누르기) — 그만두기다. 그 연결의 기억을 지우고,
   *  도우미가 쉬는 중이고 넘김 · 물음이 없으면 **바로** 닫아 달라고 부른다(종전엔 서버 정비의 10분을 기다렸다). 일하는 중이면 닫지 않는다 —
   *  도우미는 계속 일하고, 사람이 필요해지면(새 넘김) 창이 다시 선다(lookHelper). 방금 [완료] 를 눌렀으면(깨우는 틈) 부르지 않는다.
   *  도우미가 일하는 중인지 모르면 서버에 묻는다(서버가 일하는 중 · 방금 맡김 · 넘김 대기를 다시 가른다).
   *  이 화면이 맡긴 연결만 닫아 달라고 부른다(이어받은 도우미는 창만 닫는다 — RUN.own 머리말). 도우미를 닫지 않고 창만 닫았으면(아직 일하거나
   *  사람을 기다린다) 맡긴 말은 기억해 둔다 — 그 도우미의 창이 다시 서면 같은 연결이다(이어 하기가 처음 말을 안다).
   */
  function shutTalk(): void {
    const sid = RUN.sessionId;
    const call = !!sid && !!drive && RUN.talk && RUN.own && RUN.closed !== sid && !sending && !booting && !RUN.resuming && starting.size === 0
      && !handoff && asks.length === 0 && busyOf(sid) !== true && !(handEndAt > 0 && Date.now() - handEndAt < TALK_QUIET_MS);
    if (sid && RUN.talk) RUN.shut = { sid, hand: handoff };
    const working = !!sid && RUN.closed !== sid && !call;
    if (!working) { RUN.say = null; RUN.what = ''; RUN.own = false; }
    sheet = null; help = false; RUN.talk = false; RUN.said = null; RUN.restErr = '';
    paint();
    if (call) void closeNow(sid as string);
    if (!working) openNextLogin();
  }
  /** 닫아 달라고 한 번 부른다(다시 부르지 않는다 — 서버가 물러나면 서버 정비가 맡는다). 닫혔으면 그 세션을 닫힌 것으로 적는다. */
  async function closeNow(sid: string): Promise<void> {
    try {
      const r: any = await api('/api/ui/me/connect/close', { method: 'POST', body: JSON.stringify({ session_id: sid }) });
      if (r && r.closed === true && RUN.sessionId === sid) RUN.closed = sid;
    } catch (_) { /* 비치명 — 서버 정비가 조용한 도우미를 닫는다 */ }
  }
  /** 다 끝난 창을 닫는다 — 처음 설정 중이면 축하 창 → 처음 설정을 끝내고 홈 + 소개 영상(원준 2026-12-11 «가져오기로 돌려보내지 말고 홈으로»). */
  const setPersonal = (on: boolean): void => { personalMode = on; try { if (on) localStorage.setItem(PERSONAL_STORE, hubWho()); else localStorage.removeItem(PERSONAL_STORE); } catch (_) { /* 저장 차단 — 이번 화면에서만 기억한다 */ } };
  /** 고르기로 되돌린다 — 하던 로그인은 잇지 않는다. */
  function personalBack(): void { if (gone || !personalRun()) return; sheet = null; help = false; resetPlan(); paint(); void checkPersonal(true,false,true); }
  const personalRequest = async (action: string, provider: Provider = 'claude', receiver?: string, selection?: { ids: number[]; review?: string }) =>
    await api('/api/ui/me/personal-liv', { method: 'POST', body: JSON.stringify({ action, provider, receiver, ...selection, consent: action === 'prepare' || action === 'invite' || action === 'selectRooms' }) }) as PersonalView;
  const PERSONAL_INTRO = 'lively_personal_intro';
  const personal = personalPanel({ host: root, request: personalRequest, aiMark: (p) => aiTile(p === 'chatgpt' ? 'codex' : 'claude'), ws: () => wsName(),
    seen: { get: () => { try { return localStorage.getItem(PERSONAL_INTRO) === hubWho(); } catch (_) { return false; } }, set: () => { try { localStorage.setItem(PERSONAL_INTRO, hubWho()); } catch (_) { /* 비치명 */ } } },
    connect: async (provider, channelStep, loginAgain) => {
      await reloadTiles();
      const slack = groups?.apps.find(t => t.key === 'app:slack');
      if (gone || !groups || !slack || !drive) throw Error();
      const key = provider === 'chatgpt' ? 'codex' : 'claude';
      if (drive.personalWeb && channelStep && !loginAgain && groups.ai.find(t => t.icon === key)?.central == null) throw Error();
      const need = loginNeed(key, groups.ai) || (loginAgain ? { ai:key, label:provider === 'chatgpt' ? 'ChatGPT' : 'Claude', pc:false } : null);
      if (!need && !hl) await hlWait;
      if (gone || !groups) throw Error();
      //  자료 정리 승인도 이 창 안에서 받는다(가져오기의 selGoNow 와 같은 판정) — 남겨 두면 마지막 장 뒤에 다른 창이 뜬다. 로그인하는 사람은 그 로그인이 맡는다.
      const seat = need ? null : seatFor(groups.ai, hl, HEADLESS_INLINE);
      setPersonal(true);
      const auth = need ? [loginItem(need)] : runPlan(seat, []);
      // 개인용에서는 계정 확인까지만 기존 차례를 쓴다. 채널은 본인이 목록에서 고른다.
      if (channelStep && !auth.length) return false;
      enqueue(channelStep ? auth : [...auth, appViaItem(slack, provider)]);
      sheet = 'open'; paint();
      return true;
    },
    //  마지막 장을 세워 둔 채 처음 설정을 마치고 곧바로 홈으로 간다(teamHome 과 같다 — 축하 창을 또 띄우지 않고, 뒤의 가져오기 화면이 드러나지 않는다).
    finish: async (shut) => {
      const off = (): void => {
        setPersonal(false); shut();
        if (opts.personalManage && opts.onWebPersonal) opts.onWebPersonal(false);
        else paint();
      };
      if (!firstRun) { off(); return; }
      await finish(false, off);
      if (!firstRun) { setPersonal(false); shut(); }
    } });
  async function checkPersonal(auto: boolean, managed = false, chooseAi = false): Promise<void> {
    //  개인용으로 가입한 사람이면 서버가 잠깐 늦어도 다시 묻는다 — 한 번에 포기하면 가져오기 화면이 드러난다(팀 온보딩 teamLandingStart 와 같다).
    const mine = auto && (state.me as { personal_first_run?: unknown } | null | undefined)?.personal_first_run === true;
    let v: PersonalView | null = null;
    for (let n = 0; ; n++) {
      v = await personalRequest('status').catch(() => null);
      if (v?.on || gone || !mine || n >= TEAM_ASK_WAITS.length) break;
      await new Promise((r) => setTimeout(r, TEAM_ASK_WAITS[n]));
    }
    if (!v?.on || gone || (!drive && !opts.onWebPersonal)) { if (auto) setPersonal(false); return; }
    if (!wrap.querySelector('[data-personal]')) {
      wrap.prepend(el('button', { class: 'btn btn-ghost cnh-psn-open', type: 'button', 'data-personal': 'liv', onclick: () => drive ? void checkPersonal(true, true) : opts.onWebPersonal?.(true) }, livFace(), PERSONAL_COPY.manage) as HTMLElement);
    }
    if (auto && !planLive()) {
      personalMode = true;
      // 제공자 선택은 로그인 완료가 아니다. 인증이 끝나기 전에 창을 닫은 사람은 다시 고른다.
      const ai = v.provider === 'chatgpt' ? 'codex' : 'claude';
      const central = groups?.ai.find(t => t.icon === ai)?.central;
      const pending = v.channelStep && v.provider && !v.sourceCount && ['idle','failed','unavailable'].includes(v.phase ?? 'idle') &&
        (central === false || (drive?.personalWeb && central !== true));
      const pendingLogin = pending && drive?.personalWeb && !chooseAi ? v.provider : undefined;
      if (pending) {
        const name = ai === 'codex' ? 'ChatGPT' : 'Claude';
        const message = central == null ? name + ' 로그인 상태를 확인하지 못했어요. 잠시 뒤 다시 선택해 주세요.'
          : name + ' 로그인이 끝나지 않았어요. 열어 둔 창에서 승인을 마치거나 아래에서 다시 선택해 주세요.';
        v = { ...v, provider: undefined, error: chooseAi ? undefined : message };
      }
      personal.open(v, { managed, chooseAi: chooseAi || !!pending, pendingLogin });
    }
  }
  function closeFinished(): void {
    if (firstRun && !busy && teamRun()) { void teamHome(); return; }
    if (teamRun()) teamEndDrop();
    sheet = null; help = false; RUN.talk = false; RUN.say = null; RUN.what = ''; RUN.said = null; RUN.flow = null; paint();
    if (personalMode && !busy) { const skipped = RUN.skipped.size > 0; resetPlan(); void checkPersonal(true,false,skipped); return; }
    if (firstRun && !busy) void finish(false);
    else openNextLogin();
  }
  /**
   * (#6783 · 원준 2026-12-25 «뒤에 왜 가져오기 창이..? 애초에 일로 갈 게 아닌 거 같아») 팀 흐름의 끝 — 축하 창을 띄우지 않는다. 마지막 장을 세워 둔 채
   *  처음 설정을 마치고 곧바로 홈으로 가서, 그 사이 뒤의 가져오기 화면이 드러나지 않는다. 물어야 할 것(AI 계정 · 자료 정리 승인)이 남았으면 그때만 창을 닫고 묻는다.
   */
  async function teamHome(): Promise<void> {
    const shut = (): void => { sheet = null; help = false; RUN.talk = false; RUN.say = null; RUN.what = ''; RUN.said = null; RUN.flow = null; };
    await finish(false, () => { shut(); paint(); });
    if (!firstRun) { shut(); teamEndDrop(); }   // 홈으로 떠났다 — 다시 와도 끝난 창이 서지 않는다
  }
  /* ── (#6584 원준 2026-12-23) 팀 랜딩 끝 흐름의 채널 · 도구 고르기 — 화면은 team.ts, 읽고 쓰는 것은 가져오기의 것 그대로다. ── */
  /** 모을 채널 목록. 이미 채널을 정해 두었으면(AI 가 대화로 물었다 · 다시 열었다) 또 묻지 않는다. */
  async function teamChannelsLoad(): Promise<TeamChannelsSeen> {
    const st: any = await api('/api/ui/org/slack/collect');
    if (!st || st.me_connected !== true || String(st.channels ?? '').trim()) return 'skip';
    const r: any = await api('/api/ui/org/slack/collect/options');
    if (!r || r.freeform === true || !Array.isArray(r.options)) return 'fail';
    return { list: r.options.filter((x: any) => typeof x?.id === 'string' && x.id).map((x: any) => ({ id: x.id, label: String(x.label ?? x.id), hint: typeof x.hint === 'string' ? x.hint : undefined })) };
  }
  async function teamChannelsSave(ids: string[] | null): Promise<void> {
    const r: any = await api('/api/ui/org/slack/collect', { method: 'POST', body: JSON.stringify({ enabled: true, channels: ids ? ids.join(' ') : '' }) });
    if (!r || r.ok !== true) throw new Error('save');
    void reloadTiles();
  }
  /** 쓸 도구 — 가져오기 화면의 줄과 묶음 그대로(고를 수 있나 · 이미 연결됐나도 그 판정). 첫 화면에 보일 차례는 TEAM_TOOL_ORDER. */
  function teamToolGroups(): TeamToolGroup[] {
    if (!groups) return [];
    const item = (t: HubTile): TeamToolGroup['items'][number] => {
      const face = tileFace(t, { run: null, picked: false });
      //  (#6894 9번) 여기서는 고르지 못하고 가져오기 화면의 상세에서 등록하는 줄(다른 Git 저장소) — 흐린 칸에 «저장소» 만 적혀 못 고르는 까닭을 알 수 없었다.
      const f = face.state === 'add' ? { ...face, sub: TEAM_UI_COPY.tlLater } : face;
      const on = f.state === 'ok';
      //  (#6911 · 원준 2026-12-27 «원드라이브랑 뭐더라 지금 안된다고 적힌거야?») 다시 로그인이 필요한 앱도 고른다 — 이어 연결하는 길이 그대로 있다(begin · planNeedsAi). 종전에는 흐리게 막혀 있었다.
      const fix = f.state === 'fix' && pickable(t);
      const at = TEAM_TOOL_ORDER.indexOf(t.icon);
      return { key: t.key, label: t.label, sub: on ? '연결됨' : f.sub, state: on ? 'on' : fix || f.mark === 'check' ? 'pick' : 'off', icon: tileIcon(t),
        say: on ? '연결됨' : fix ? (t.tokenCheck ? f.act : '다시 로그인') : t.tone === 'soon' ? TEAM_UI_COPY.tlSoon : f.mark === 'check' ? undefined : f.sub, rank: at < 0 ? undefined : at };
    };
    return [{ title: HUB_COPY.sApps, items: groups.apps.map(item) }, { title: HUB_COPY.sCode, items: groups.code.map(item) }, { title: HUB_COPY.sDb, items: groups.db.map(item) }];
  }
  /**
   * [슬랙 열기] 의 주소 — 리브와의 대화. 브라우저로 열고, 슬랙 앱으로 갈지 브라우저로 볼지는 슬랙의 화면에 맡긴다(원준 2026-12-28).
   *  종전 `slack://open` 은 슬랙 앱이 없는 컴퓨터에서 아무 일도 하지 않았다. 대화 주소를 모르면 웹 슬랙의 첫 화면이다.
   */
  let teamChat = 'https://app.slack.com/client';
  function teamChatLoad(): void {
    void api('/api/ui/me/team-onboarding').then((v: any) => {
      if (gone || !v || typeof v.chat_url !== 'string' || !v.chat_url.startsWith('https://slack.com/')) return;
      teamChat = v.chat_url;
      planHost.querySelector('.cnh-slack-open')?.setAttribute('href', teamChat);
    }).catch(() => { /* 비치명 — 웹 슬랙을 연다 */ });
  }
  /** 끝 흐름에서 선 자리 — 이 기기 · 이 사람. 새로고침 · 앱을 껐다 켜기 뒤에도 같은 장이 같은 선택으로 선다. 도구를 연결하는 동안은 고른 도구가 켜진 도구 장으로 적는다(teamLinking) — 연결하다 새로고침해도 고른 것이 사라지지 않는다. */
  const TEAM_END_STORE = 'lively_team_end';
  const teamEndSpot = (): TeamEndSpot | null => { try { return unpackTeamEnd(localStorage.getItem(TEAM_END_STORE), hubWho()); } catch (_) { return null; } };
  /** 지금 이어 연결하는 도구들 — 다 끝나 끝 흐름으로 돌아오면 비운다. */
  let teamLinking: string[] | null = null;
  const teamEndKeep = (s: TeamEndSpot): void => { try { localStorage.setItem(TEAM_END_STORE, packTeamEnd(hubWho(), teamLinking ? { stage: 'tools', channels: null, tools: teamLinking } : s)); } catch (_) { /* 비치명 */ } };
  const teamEndDrop = (): void => { try { localStorage.removeItem(TEAM_END_STORE); } catch (_) { /* 비치명 */ } };
  /**
   * 끝 흐름에서 고른 도구를 같은 창에서 이어 연결한다(원준 2026-12-23 «109번 창 저런 데로 보내지 말고 그 연결을 저 창 위에서 하면서 보여주는 게 맞다»).
   *  차례를 새로 세우지 않고 리브 칸 뒤에 덧붙인다 — 팀 차례(teamRun)와 끝 흐름(teamEnd)이 살아 있어, 다 끝나면 설문부터 이어진다.
   */
  async function teamConnect(keys: string[]): Promise<boolean> {
    picked.clear();
    for (const k of keys) picked.add(k);
    if (!pickedTiles().length) { picked.clear(); return false; }
    await selGoNow({ ask: false, team: true });
    if (!teamToolNow()) return false;   // 시작하지 못했다 — 도구 고르기에 머문다
    teamLinking = [...keys];
    return true;
  }
  let teamToolErr = '';
  let teamHeld = '';
  /**
   * (#6783 QA 실측 2026-12-25) 팀 온보딩의 칸을 도우미에게 맡기지 못했다 — 차례를 지우고 창을 닫으면 온보딩 밖(가져오기)이 드러난다. 여기 머문다: 참이면 처리했다.
   *  · 도구 칸 — 남은 도구를 켠 채 도구 고르기로 돌아가 까닭을 말한다. · 리브 칸 — 창을 둔 채 다음 읽기에서 다시 맡긴다(알림은 한 번).
   */
  function teamHold(it: PlanItem, was: string | null, why: string, toolWhy: string): boolean {
    if (!teamRun()) return false;
    help = false; sheet = 'open';
    if (teamTool(it)) {
      const at = RUN.plan.findIndex((x) => x.key === TEAM_AGENT_ITEM_KEY);
      const left = (teamLinking ?? RUN.plan.slice(at + 1).filter((x) => x.kind !== 'login' && x.kind !== 'seat').map((x) => x.key))
        .filter((k) => !RUN.done.has(k) && !RUN.skipped.has(k));
      RUN.plan = RUN.plan.slice(0, at + 1); RUN.sent = TEAM_AGENT_ITEM_KEY; RUN.direct = null; RUN.note = ''; RUN.noteOf = null;
      teamLinking = null; picked.clear();
      teamEndKeep({ stage: 'tools', channels: null, tools: left });
      if (teamEnd) teamEnd.retools(left, toolWhy); else teamToolErr = toolWhy;
    } else {
      RUN.sent = was;
      if (teamHeld !== it.key) { teamHeld = it.key; toast(why, true); }
    }
    paint();
    return true;
  }
  sheetScrim.onclick = () => { if (root.dataset.cover !== 'true') miniBtn.click(); };   // 팀 창 뒤의 그림은 장식이다 — 눌러도 접히지 않는다
  troubleBtn.onclick = () => { help = true; chatOff = false; paintSheet(); };
  //  ✕ — 차례 있는 연결은 차례 화면으로, 차례 없는 연결은 진행 화면으로(chatOff 머리말). 도우미는 그대로 일한다(창을 닫는 것은 [작게 보기]).
  talkX.onclick = () => { help = false; if (!RUN.plan.length) chatOff = true; paintSheet(); void syncClose(); };
  const STEP_WORD: Record<StepState, string> = { done: '완료', skip: '건너뜀', doing: 'AI가 하는 중', turn: '내 차례', wait: '대기' };
  /** 창 머리의 단계 — 앱: 열기 · 로그인 · 범위 정하기 · 첫 수집 / 자료 정리 승인: 로그인 · 확인. 사람 몫은 로그인뿐이다.
   *  어디까지 왔나는 브라우저가 사람에게 넘어왔나로 가늠한다 — 넘어온 동안 로그인, 넘어왔다 돌아갔으면 그다음(AI 가 범위를 정한다). */
  function stepsOf(it: PlanItem | null): HTMLElement[] {
    if (it && (it.kind === 'login' || it.kind === 'seat')) {
      const mine = RUN.plan.filter((x) => (x.kind === 'login' || x.kind === 'seat') && x.icon === it.icon);
      if (mine.length > 1) {
        return mine.map((x, i) => {
          const who = helperSeat(x) && !handoff ? 'ai' : 'me';
          const st = RUN.done.has(x.key) || RUN.skipped.has(x.key) ? 'done' : x === it ? who : 'todo';
          const dot = el('i', { 'aria-hidden': 'true' }) as HTMLElement;
          if (st === 'done') dot.innerHTML = CHECK_SVG; else dot.textContent = String(i + 1);
          return el('li', { class: 'cnh-step', 'data-state': st, 'data-who': who, 'aria-current': x === it ? 'step' : null }, dot, x.kind === 'login' ? LOGIN_SUB : HUB_COPY.seatChip) as HTMLElement;
        });
      }
      if (inlineLoginStep(it)) return [];
    }
    if (!it || (it.kind !== 'app' && it.kind !== 'seat')) return [];
    if (it.way === 'direct') {
      //  바로 연결 — 두 걸음: 사람이 로그인 · 허용, 그다음 서버가 확인.
      const cur = RUN.direct && RUN.direct.key === it.key && RUN.direct.back ? 1 : 0;
      return HUB_COPY.stepsDirect.map((n, i) => {
        const st = i < cur ? 'done' : i === cur ? (i === 0 ? 'me' : 'ai') : 'todo';
        const dot = el('i', { 'aria-hidden': 'true' }) as HTMLElement;
        if (st === 'done') dot.innerHTML = CHECK_SVG; else dot.textContent = String(i + 1);
        return el('li', { class: 'cnh-step', 'data-state': st, 'data-who': i === 0 ? 'me' : 'ai', 'aria-current': i === cur ? 'step' : null }, dot, n) as HTMLElement;
      });
    }
    if (it.askVia) {
      //  (#6531) 계정 고르기 — 첫 걸음이 사람 차례다. 고르면 이 칸은 그 계정의 길(열기 · 로그인 · 허용 · 연결 확인)로 바뀐다.
      return HUB_COPY.stepsAskVia.map((n, i) => {
        const dot = el('i', { 'aria-hidden': 'true' }) as HTMLElement;
        dot.textContent = String(i + 1);
        return el('li', { class: 'cnh-step', 'data-state': i === 0 ? 'me' : 'todo', 'data-who': i < 2 ? 'me' : 'ai', 'aria-current': i === 0 ? 'step' : null }, dot, n) as HTMLElement;
      });
    }
    const names = it.kind === 'seat' ? HUB_COPY.stepsSeat
      : it.connectionOnly ? ['열기', '로그인 · 허용', '연결 확인'] : HUB_COPY.stepsApp;
    const signIdx = it.kind === 'seat' ? 0 : 1;
    const past = RUN.turned.has(it.key) && !handoff;
    const cur = handoff ? signIdx : past ? signIdx + 1 : it.kind === 'seat' ? 0 : 0;
    return names.map((n, i) => {
      const st = i < cur ? 'done' : i === cur ? (handoff ? 'me' : 'ai') : 'todo';
      const dot = el('i', { 'aria-hidden': 'true' }) as HTMLElement;
      if (st === 'done') dot.innerHTML = CHECK_SVG; else dot.textContent = String(i + 1);
      return el('li', { class: 'cnh-step', 'data-state': st, 'data-who': i === signIdx ? 'me' : 'ai', 'aria-current': i === cur ? 'step' : null }, dot, n) as HTMLElement;
    });
  }
  /* ── (#6584 5판) 팀 랜딩 차례의 창 — 원준 2026-12-21 «오늘 할 일이라는 표현이 웃기고 · 할 일이 너무 많아 보인다 · AI가 해 주는 티를 내고 앞의 동그라미를 빼서 퍼널이 길지 않은 것처럼».
   *  사람이 할 일(AI 계정 연결 · 슬랙 로그인)만 동그라미 줄로 센다. 슬랙 AI 팀원 칸은 «나머지는 AI가 해요» 칸의 칩으로만 선다. 머리는 세 칸 막대다. */
  /** «연결됨» · «로그인했어요» 알림 — 팀 온보딩 창이 펴져 있으면 띄우지 않는다. 창이 스스로 다음 장으로 넘어가며 말하고, 알림은 그 장의 단추를 덮었다(#6783 QA 실측). */
  function okToast(msg: string): void { if (!(guided() && sheet === 'open')) toast(msg); }
  function teamRun(): boolean { return RUN.plan.some((x) => x.kind === 'agent' && x.key === TEAM_AGENT_ITEM_KEY); }
  /** 개인용 리브의 가져오기 차례인가 — 팀 온보딩과 같은 창 모양으로 그린다. 뜻(건너뛰기 · 끝 흐름)은 일반 가져오기 그대로다. */
  function personalRun(): boolean { return personalMode && RUN.plan.length > 0 && !teamRun(); }
  /** 온보딩 창 모양으로 그리는 차례인가(팀 · 개인용). */
  function guided(): boolean { return teamRun() || personalRun(); }
  /** 팀 차례의 슬랙 칸인가 — 이 칸만 평소 브라우저로 연다. 일반 가져오기의 슬랙은 다른 앱처럼 이 창의 브라우저 칸에서 허용한다. */
  const teamSlack = (key: string): boolean => key === 'app:slack' && teamRun();
  /** 끝 흐름에서 고른 도구의 칸인가(리브 칸 뒤 — hub-model.ts teamToolItem). */
  const teamTool = (it: PlanItem): boolean => teamToolItem(RUN.plan, it.key);
  /** 지금 도구를 연결하는 중인가 — 왼쪽 목록 · 퍼센트 · 창 이름이 도구 것으로 바뀐다. */
  const teamToolNow = (): boolean => { const c = curItem(); return !!c && teamTool(c); };
  /** 아직 열려 있는(끝나지도 건너뛰지도 않은) 로그인 칸 — 리브가 쓸 AI 계정의 것만. */
  const teamOpenLogins = (): PlanItem[] => RUN.plan.filter((x) => x.kind === 'login' && !teamTool(x) && !RUN.done.has(x.key) && !RUN.skipped.has(x.key));
  /**
   * (#6584 5판) 팀 랜딩 차례에서 AI 계정을 고를 때인가 — 지금 칸이 로그인이고, 고를 것이 둘 이상 남았고, 아직 고르지 않았다.
   *  하나만 남았으면(다른 하나를 건너뛰었다 · 목록에 하나뿐이다) 묻지 않고 그 로그인으로 간다.
   */
  const teamPickNow = (): boolean => {
    if (!teamRun()) { teamPicked = false; teamFromNeed = false; return false; }   // 차례가 끝났다 · 걷혔다 — 다음 팀 차례는 다시 묻는다
    if (teamPicked || RUN.approvalCheck) return false;
    const c = curItem();
    return !!c && c.kind === 'login' && !teamTool(c) && RUN.loginRun !== c.key && teamOpenLogins().length > 1;
  };
  /** 슬랙 차례에서 [이전] 을 눌러 AI 계정 고르기를 다시 본다(#6911). 연결한 계정을 누르면 슬랙으로 돌아가고, 다른 계정을 누르면 그 로그인부터 한다. */
  let teamReview = false;
  /** 이미 연결한 AI 가 있는데 고르기를 다시 열어 다른 AI 를 눌렀다 — 그 로그인 칸. 하나가 끝났다고 남은 칸을 건너뛰는 규칙(teamLandingSkips)에서 이 칸만 뺀다. */
  let teamRedo = '';
  /** 리브가 쓸 AI 계정의 로그인 칸 전부 — 끝난 것 · 건너뛴 것도. */
  const teamLogins = (): PlanItem[] => RUN.plan.filter((x) => x.kind === 'login' && !teamTool(x));
  function teamReviewPick(l: PlanItem): void {
    if (gone || !teamReview) return;
    teamReview = false;
    if (RUN.done.has(l.key)) { paint(); return; }
    RUN.direct = null; RUN.sent = null; RUN.loginRun = ''; teamPicked = true;
    for (const x of teamLogins()) if (x !== l && !RUN.done.has(x.key)) { RUN.skipped.add(x.key); RUN.told.add(x.key); }
    RUN.skipped.delete(l.key); RUN.told.delete(l.key); RUN.later.delete(l.key); RUN.why.delete(l.key);
    teamRedo = l.key;
    paint();
  }
  /** 그 AI 계정을 골랐다 — 차례에서 그 앞에 선 로그인 칸은 건너뛴다(하나면 된다). 뒤에 선 칸은 그대로 둔다(이 로그인을 건너뛰면 그 칸이 선다). */
  function teamPick(key: string): void {
    if (gone || !teamPickNow()) return;
    const open = teamOpenLogins();
    const at = open.findIndex((l) => l.key === key);
    if (at < 0) return;
    teamPicked = true;
    for (const l of open.slice(0, at)) { RUN.skipped.add(l.key); RUN.told.add(l.key); }   // told — 도우미에게 «사용자가 [건너뛰기]를 눌렀어» 라고 알리지 않는다
    paint();
  }
  /** 지금 로그인 칸 말고 고를 수 있는 다른 AI — 없으면 null(로그인 칸이 하나뿐이다 · 도구의 로그인이다). */
  const teamOther = (it: PlanItem | null): PlanItem | null => (!it || it.kind !== 'login' || teamTool(it) ? null
    : RUN.plan.find((x) => x.kind === 'login' && !teamTool(x) && x.key !== it.key && !RUN.done.has(x.key)) ?? null);
  /**
   * 고르기로 되돌린다 — 로그인 칸의 [이전](#6911. 종전의 [ChatGPT 고르기] 는 앞 단계로 가는 단추인지 알기 어려웠다). 건너뛴 로그인 칸을 전부 되살린다(고르느라 건너뛴 칸 · 사람이 [건너뛰기] 로 넘긴 칸 모두 —
   *  되살리지 않으면 고를 것이 하나라 이 단추가 아무 일도 하지 않는다). 하던 로그인은 잇지 않는다(다시 고르면 새로 시작한다).
   */
  function teamRepick(): void {
    if (gone || !teamRun()) return;
    if (teamRedo) {
      //  다른 계정은 이미 연결돼 있다 — 이 로그인을 거두고 슬랙 차례에서 연 고르기로 돌아간다(그 고르기의 [이전] · 연결한 계정이 슬랙으로 잇는다).
      RUN.skipped.add(teamRedo); RUN.told.add(teamRedo); teamRedo = '';
      RUN.loginRun = ''; RUN.sent = null;
      void advance('app:slack');
      teamReview = true; paint();
      return;
    }
    teamPicked = false;
    RUN.loginRun = '';
    for (const l of RUN.plan) if (l.kind === 'login' && !teamTool(l) && RUN.skipped.has(l.key)) { RUN.skipped.delete(l.key); RUN.told.delete(l.key); RUN.later.delete(l.key); RUN.why.delete(l.key); }
    paint();
  }
  /** [AI 계정 연결하기] — 건너뛴 로그인 칸과 리브 칸을 되살려 고르기부터 다시 한다. 로그인하면 리브 초대까지 이어진다(슬랙은 이미 끝났다). */
  function teamNeedGo(): void {
    if (gone || !teamNeedsAi()) return;
    for (const k of [...teamLogins().map((l) => l.key), TEAM_AGENT_ITEM_KEY]) { RUN.skipped.delete(k); RUN.told.delete(k); RUN.later.delete(k); RUN.why.delete(k); }
    teamPicked = false; teamFromNeed = true; RUN.loginRun = ''; RUN.sent = ''; RUN.note = '';
    void advance();
  }
  function teamNeedBack(): void {
    teamFromNeed = false;
    for (const l of teamLogins()) if (!RUN.done.has(l.key)) { RUN.skipped.add(l.key); RUN.told.add(l.key); }
    void advance();   // 리브 칸은 syncTeamLanding 이 함께 건너뛴다
  }
  /** 고르기 칸 — 로그인 칸마다 카드 하나. */
  /** 지금 첫 카드를 보일 차례인가 — 고르기가 설 자리(아무것도 시작하지 않았다)이고 아직 [초대하기] 를 누르지 않았다. */
  const teamIntroNow = (): boolean => !teamIntroSeen && teamPickNow();
  function teamIntroGo(): void {
    teamIntroSeen = true;
    try { localStorage.setItem(TEAM_INTRO_STORE, hubWho()); } catch (_) { /* 저장 차단 — 이번 화면에서만 기억한다 */ }
    if (!gone) paint();
  }
  function paintTeamIntro(on: boolean): void {
    teamIntroBox.hidden = !on;
    if (!on) { teamIntroBox.replaceChildren(); return; }
    if (teamIntroBox.childElementCount) return;   // 같은 그림 — 다시 그리지 않는다(누르려던 단추가 바뀌지 않게)
    teamIntroBox.replaceChildren(livWave('cnh-tintro-liv'),
      el('h3', { class: 'cnh-tintro-h', text: HUB_COPY.teamIntroT }),
      el('button', { class: 'cnh-tintro-go', type: 'button', onclick: teamIntroGo, text: HUB_COPY.teamIntroGo }));
  }
  function paintTeamPick(on: boolean): void {
    teamPickBox.hidden = !on;
    if (!on) { teamPickBox.replaceChildren(); return; }
    const cards = (teamReview ? teamLogins() : teamOpenLogins()).map((l, i) => el('button', { class: 'cnh-tpick-c', type: 'button', 'data-ai': l.icon, 'data-lead': i === 0 ? 'true' : null, 'data-done': teamReview && RUN.done.has(l.key) ? 'true' : null, onclick: () => (teamReview ? teamReviewPick(l) : teamPick(l.key)) },
      el('span', { class: 'cnh-tpick-top' }, aiTile(l.icon), el('span', { class: 'cnh-tpick-go', text: teamReview && RUN.done.has(l.key) ? HUB_COPY.teamPickOn : HUB_COPY.teamPickBtn })),
      el('b', { class: 'cnh-tpick-nm', text: l.label }),
      el('span', { class: 'cnh-tpick-pl', text: HUB_COPY.teamPickPlan[l.icon] ?? '' })) as HTMLElement);
    teamPickBox.replaceChildren(
      el('h3', { class: 'cnh-tpick-h', text: HUB_COPY.teamPickH }),
      el('p', { class: 'cnh-tpick-p', text: HUB_COPY.teamPickP }),
      el('div', { class: 'cnh-tpick-cs' }, ...cards),
      el('button', { class: 'cnh-prev', type: 'button', text: TEAM_UI_COPY.prev, onclick: () => { if (gone) return; if (teamReview) teamReview = false; else if (teamFromNeed) { teamNeedBack(); return; } else teamIntroSeen = false; paint(); } }));
  }
  /** 로그인 칸의 머리 — 평소 쓰는 브라우저의 창 그림(그 AI 의 이름 · 주소 · 허용 단추 모양)과 한 줄 안내. */
  let teamHeadFor = '';
  /** 움직이는 안내의 차례를 바꾼다(do 이제 하기 → out 브라우저를 열었다) — 안내가 없는 AI(ChatGPT)면 아무 일도 없다. */
  let teamDemoPhase: (p: DemoPhase) => void = () => {};
  let teamDemo: DemoStage | null = null;
  function paintTeamLoginHead(it: PlanItem | null): void {
    teamLoginHead.hidden = !it;
    const other = teamOther(it);
    teamBackBtn.hidden = !other && it?.key !== teamRedo && !personalRun();
    if (!it) { teamDemo?.stop(); teamDemo = null; teamLoginHead.replaceChildren(); teamHeadFor = ''; teamDemoPhase = () => {}; delete loginBox.dataset.demo; delete loginBox.dataset.shape; return; }
    if (teamHeadFor === it.key) return;   // 그릴 때마다 갈아 끼우지 않는다(그림이 깜빡인다)
    teamHeadFor = it.key;
    teamDemo?.stop(); teamDemo = null; teamDemoPhase = () => {}; delete loginBox.dataset.demo; delete loginBox.dataset.shape;
    const shape = aiLoginShape(it.icon);
    const codeRow = shape === 'code' ? el('span', { class: 'cnh-tbw-code' }, ...[0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => el(i === 4 ? 'b' : 'i'))) : null;
    const lock = svgNode('cnh-tbw-lock', '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="7" width="9" height="6.5" rx="1.6"/><path d="M5.5 7V5.2a2.5 2.5 0 0 1 5 0V7"/></svg>');
    //  (#6911 · 원준 2026-12-27) Claude 는 코드를 복사해 와야 해서 할 일이 밖에 있다 — 브라우저를 열기 **전에** 로그인 → 승인 → 코드 복사 → 붙여넣기를 움직이는 그림으로 보여 준다.
    //   종전에는 [브라우저 열기] 를 누르고 돌아온 뒤에야 그림이 «코드 복사» 로 바뀌어, 안내가 보이는 때에는 이미 복사를 끝낸 뒤였다.
    //   (원준 2026-12-27 «챗지피티도 보여줘») ChatGPT 도 같은 꼴이다. 코드는 라이블리에 보이는 것을 브라우저에 넣는다.
    const gpt = it.icon === 'codex' && shape === 'code';
    if (gpt || (it.icon === 'claude' && shape === 'paste')) {
      const line = el('p', { class: 'cnh-tlh-do', role: 'status' }) as HTMLElement;
      //  (원준 2026-12-27 «위에 모션, 아래에는 계속 있던 창에 붙여넣게») 그림은 위에서 되풀이되고 [브라우저 열기]와 코드 칸은 처음부터 끝까지 그 아래에 있다. 화면을 갈아 끼우지 않는다.
      const personalDevice = !!drive?.personalWeb && personalRun() && gpt;
      const demo = demoStage(gpt ? chatgptDemo(() => aiTile('codex'), personalDevice) : claudeDemo(() => aiTile('claude'), personalRun() ? PERSONAL_COPY.sheet : undefined));
      loginBox.dataset.shape = shape;
      teamDemo = demo;
      teamDemoPhase = (p: DemoPhase): void => {
        if (loginBox.dataset.demo === p) return;
        loginBox.dataset.demo = p;
        line.textContent = gpt ? (p === 'out' ? HUB_COPY.teamDemoOutCode : HUB_COPY.teamDemoDoCode) : p === 'out' ? HUB_COPY.teamDemoOut : HUB_COPY.teamDemoDo;
        const opener = loginBox.querySelector('.ob-gs-open');
        if (personalDevice) {
          line.textContent = 'ChatGPT에 코드를 붙여넣고 승인한 뒤 여기로 돌아오세요';
        } else if (opener) opener.textContent = p === 'out' ? '브라우저 다시 열기' : '브라우저 열기';
      };
      teamLoginHead.replaceChildren(line, demo.node);
      teamDemoPhase('do'); demo.play();
      return;
    }
    const here = (): HTMLElement => el('span', { class: 'cnh-tbw-here' }, svgNode('', '<svg viewBox="0 0 24 24"><path d="M5 3l14 8-6.2 1.6L10 19z"/></svg>'), el('em', { text: TEAM_UI_COPY.slackHere })) as HTMLElement;
    //  (원준 2026-12-23 «상단에 브라우저 목업 · 아래에 1·2·3») 어느 AI 든 큰 한 줄 · 브라우저 그림 · 걸음 카드 셋이다. 그림 아래의 덧붙임 글은 두지 않는다.
    const doLine = el('p', { class: 'cnh-tlh-do', say: (HUB_COPY.teamBrowserS[shape] ?? HUB_COPY.teamBrowserS.browser)(it.label) }) as HTMLElement;
    const host = el('b', { text: HUB_COPY.teamBrowserHost[it.icon] ?? it.label }) as HTMLElement;
    const win = el('div', { class: 'cnh-tbw', 'aria-hidden': 'true' },
      el('div', { class: 'cnh-tbw-bar' }, el('i'), el('i'), el('i'), el('span', { class: 'cnh-tbw-tab' }, aiTile(it.icon), el('span', { text: it.label }))),
      el('div', { class: 'cnh-tbw-addr' }, lock, host),
      el('div', { class: 'cnh-tbw-body' }, aiTile(it.icon),
        el('b', { class: 'cnh-tbw-t', text: HUB_COPY.teamBrowserT(it.label, shape === 'code') }),
        codeRow,
        el('span', { class: 'cnh-tbw-btns' }, el('i', { text: HUB_COPY.teamBrowserNo }), el('i', { class: 'cnh-tbw-ok' }, HUB_COPY.teamBrowserOk, here())))) as HTMLElement;
    teamLoginHead.replaceChildren(...([
      //  (원준 2026-12-23 «평소쓰는 뭐시기 알약 버렸으면 · 상단 알약 다 빼») «평소 쓰는 브라우저에서» 알약은 Claude · ChatGPT 어느 로그인에도 두지 않는다.
      doLine,
      win] as Array<Node | null>).filter((n): n is Node => !!n));
  }
  const TEAM_KINDS: ReadonlyArray<(x: PlanItem) => boolean> = [(x) => x.kind === 'login' || x.kind === 'seat', (x) => x.kind === 'app', (x) => x.kind === 'agent'];
  const overState = (s: StepState): boolean => s === 'done' || s === 'skip';
  /** 세 칸 막대 — AI 계정 · 슬랙 · AI 팀원. 칸에 든 차례가 없으면(이미 로그인 · 이미 연결) 끝난 칸이다. 지금 칸은 그 칸의 걸음 중 지난 만큼 채운다. */
  function teamCols(b: ReturnType<typeof board>): Array<{ name: string; st: 'now' | 'done' | 'skip' | 'todo'; ratio: number; stepOf: number }> {
    const core = b.steps.filter((s) => !teamTool(s.item));
    const tools = b.steps.filter((s) => teamTool(s.item));
    const cols: ReturnType<typeof teamCols> = (personalRun() ? PERSONAL_COPY.bar : HUB_COPY.teamBar).map((name, i) => {
      if (i === 2 && personalRun()) return { name, st: 'todo' as const, ratio: 0, stepOf: 0 };   // 리브 채널은 이 차례가 끝난 뒤의 장이다(personal.ts)
      const steps = core.filter((s) => TEAM_KINDS[i](s.item));
      const now = steps.find((s) => s.item === b.cur) ?? null;
      const st = now ? 'now' as const : steps.every((s) => overState(s.state)) ? (steps.length && steps.every((s) => s.state === 'skip') ? 'skip' as const : 'done' as const) : 'todo' as const;
      let ratio = st === 'done' || st === 'skip' ? 1 : 0;
      let stepOf = 1;
      if (now && i === 2) { ratio = teamAgentProgress(teamSrv.steps, teamSrv.greet, teamBeats).ratio; stepOf = 0.18; }
      else if (now) {
        const sub = stepsOf(now.item);
        const past = sub.filter((x) => x.dataset.state === 'done').length;
        ratio = sub.length ? past / sub.length : 0;
        stepOf = sub.length ? 1 / sub.length : 1;
      }
      return { name, st, ratio, stepOf };
    });
    if (tools.length) {   // 고른 도구가 있을 때만 넷째 칸이 선다
      const over = tools.filter((s) => overState(s.state)).length;
      cols.push({ name: HUB_COPY.teamBarTools, st: tools.some((s) => s.item === b.cur) ? 'now' : over === tools.length ? 'done' : 'todo', ratio: over / tools.length, stepOf: 1 / tools.length });
    }
    return cols;
  }
  function teamBar(b: ReturnType<typeof board>): HTMLElement[] {
    const cols = teamCols(b);
    if (teamSlackFirst(RUN.plan)) cols.splice(0, 2, cols[1], cols[0]);   // (#6783) 가입하며 슬랙에 앱을 먼저 추가했다 — 한 순서대로 보인다(셈은 teamCols 의 순서 그대로다)
    return cols.map((c) => {
      const w = c.st === 'done' ? 100 : c.st === 'now' ? Math.min(96, Math.round((c.ratio + c.stepOf * 0.5) * 100)) : 0;
      const bar = el('i', { 'aria-hidden': 'true' }) as HTMLElement;
      bar.style.setProperty('--w', `${w}%`);
      return el('li', { class: 'cnh-tb', 'data-state': c.st, 'aria-current': c.st === 'now' ? 'step' : null }, el('span', { text: c.name }), bar) as HTMLElement;
    });
  }
  /**
   * (#6584) 전체 퍼센트를 그린다 — 머리의 «전체 n%» 와 지금 할 일 칸의 막대. AI 차례에는 1초마다 다시 불려 지난 시간만큼 오른다(멈춰 보이지 않게).
   *  사람 차례에는 흐르지 않는다(기다리는 동안 저절로 오르면 거짓이다) — 그동안의 시간은 흐름에서 뺀다.
   */
  function paintTeamPct(b: ReturnType<typeof board>, on: boolean): void {
    teamPctEl.hidden = !on;
    if (!on) {
      if (teamPctTick) { clearInterval(teamPctTick); teamPctTick = undefined; }
      if (!guided()) { teamPct = 0; teamPctKey = ''; teamPctAt = 0; teamPctLast = 0; }
      return;
    }
    const cols = teamCols(b);
    const nowI = cols.findIndex((c) => c.st === 'now');
    //  도구를 연결하는 동안은 도구만으로 0% 부터 다시 센다 — 리브 초대는 이미 100% 로 끝났다.
    const tooling = nowI === HUB_COPY.teamBar.length;
    if (tooling !== teamPctTools) { teamPctTools = tooling; teamPct = 0; teamPctKey = ''; teamPctAt = 0; teamPctLast = 0; }
    const tools = b.steps.filter((s) => teamTool(s.item));
    const span = tooling ? teamToolSpan(tools.filter((s) => overState(s.state)).length, tools.length)
      : teamPercentSpan(cols.map((c) => c.ratio), nowI < 0 ? null : nowI, nowI < 0 ? 0 : cols[nowI].stepOf);
    const t = Date.now();
    const key = `${nowI}:${Math.round(span.floor * 10)}`;
    if (key !== teamPctKey) { teamPctKey = key; teamPctAt = t; }
    else if (!teamPctCreeps && teamPctLast) teamPctAt += t - teamPctLast;
    teamPctLast = t;
    //  처음부터 3% — 0% 는 «아무것도 안 됐다» 로 읽힌다(첫 카드와 계정 고르기를 지나왔다). 슬랙이 먼저 끝난 차례는 그 몫을 얹어 시작한다.
    teamPct = Math.max(tooling ? 3 : teamPercentStart(teamSlackFirst(RUN.plan)), teamPercentShown(teamPct, teamPctCreeps ? teamPercentCreep(span, t - teamPctAt) : span.floor, false));
    teamPctEl.replaceChildren((tooling ? TEAM_UI_COPY.pctTools : TEAM_UI_COPY.pct) + ' ', el('b', { text: `${teamPct}%` }));
    teamProgBar.style.setProperty('--p', `${teamPct}%`);
    teamProgNum.textContent = `${teamPct}%`;
    teamProg.setAttribute('aria-valuenow', String(teamPct));
    teamProg.dataset.live = teamPctCreeps ? 'true' : 'false';
    if (!teamPctTick) teamPctTick = window.setInterval(teamPctBeat, 1000);
  }
  function teamPctBeat(): void {
    if (gone || sheet !== 'open' || !guided()) { if (teamPctTick) { clearInterval(teamPctTick); teamPctTick = undefined; } return; }
    const b = board();
    if (b.finished) { clearInterval(teamPctTick); teamPctTick = undefined; return; }
    paintTeamPct(b, true);
    //  리브 칸 — 서버의 온보딩 걸음을 가끔 읽어 칩과 막대에 싣는다(도구가 도는 끝 무렵에 선다). 못 읽으면 그대로 둔다.
    const it = b.cur;
    if (it && it.key === TEAM_AGENT_ITEM_KEY && Date.now() - teamSrvAt >= TEAM_SRV_MS) {
      teamSrvAt = Date.now();
      void api('/api/ui/me/team-onboarding').then((v: any) => {
        if (gone || !v || v.on !== true) return;
        const steps = Array.isArray(v.steps_done) ? v.steps_done.map(String) : [];
        const greet = !!(v.greeting && v.greeting.posted);
        if (steps.join() === teamSrv.steps.join() && greet === teamSrv.greet) return;
        teamSrv = { steps, greet };
        if (sheet === 'open') paintSheet();
      }).catch(() => { /* 비치명 */ });
    }
  }
  /** 팀 랜딩 차례의 왼쪽 목록. 차례 칸(.cnh-plan-i)은 하나도 빠뜨리지 않는다 — 한 줄로 묶이는 둘째 로그인 칸은 같은 상태로 숨겨 둔다. */
  function paintTeamPlan(b: ReturnType<typeof board>, end: HTMLElement | null): void {
    const mark = (s: StepState): HTMLElement => {
      const m = el('span', { class: 'cnh-tp-mk', 'aria-hidden': 'true' }) as HTMLElement;
      if (s === 'done') m.innerHTML = CHECK_SVG;
      return m;
    };
    const skipBtn = (it: PlanItem): HTMLElement => el('button', { class: 'cnh-plan-skip', type: 'button', text: HUB_COPY.skip, onclick: () => skipCur(it.key) }) as HTMLElement;
    //  (원준 2026-12-23 «뭐 하면 되는지 한 줄로 · 작은 글자로 부제 같은 거 적지 말고») 줄에는 이름만 둔다. 슬랙 앱 추가는 건너뛸 수 없다 — 리브가 들어올 곳이 없어진다.
    const canSkip = (it: PlanItem): boolean => teamTool(it) || !(it.kind === 'login' && teamPickNow()) && !(it.key === 'app:slack' && it.way === 'direct');
    const row = (s: { item: PlanItem; state: StepState }, name: string, hide = false): HTMLElement => {
      const now = s.state === 'doing' || s.state === 'turn';
      //  건너뛴 칸은 종전 차례처럼 까닭을 남긴다(나중에 로그인 · [못 해요] 의 고른 까닭).
      const sub = s.state === 'skip' && RUN.later.has(s.item.key) ? HUB_COPY.loginLater
        : s.state === 'skip' && RUN.why.has(s.item.key) ? [HUB_COPY.declRow, RUN.why.get(s.item.key)].filter(Boolean).join(' · ') : '';
      const steps = now && teamTool(s.item) ? stepsOf(s.item) : [];   // 도구의 걸음만 편다 — 앞의 세 줄은 오른쪽 안내가 걸음을 보인다
      return el('li', { class: 'cnh-plan-i cnh-tp', 'data-key': s.item.key, 'data-state': s.state, 'aria-current': now ? 'step' : null, hidden: hide ? true : null },
        mark(s.state),
        el('span', { class: 'cnh-plan-txt' }, el('span', { class: 'cnh-plan-nm', text: name }), sub ? el('span', { class: 'cnh-plan-sub', text: sub }) : null),
        el('span', { class: 'cnh-plan-st', text: STEP_WORD[s.state] }),
        now && canSkip(s.item) ? skipBtn(s.item) : null,
        steps.length ? el('ol', { class: 'cnh-tp-steps' }, ...steps) : null) as HTMLElement;
    };
    //  이미 한 일(로그인돼 있다 · 슬랙이 이어져 있다) — 차례 칸이 없다. 끝난 줄로만 보인다.
    const pre = (name: string, first = false): HTMLElement => el('li', { class: 'cnh-tp cnh-tp-pre' + (first ? ' cnh-tp-first' : ''), 'data-state': 'done' }, mark('done'),
      el('span', { class: 'cnh-plan-txt' }, el('span', { class: 'cnh-plan-nm', text: name })),
      el('span', { class: 'cnh-plan-st', text: STEP_WORD.done })) as HTMLElement;
    if (teamToolNow()) {
      //  도구를 이어서 연결하는 중 — 목록은 고른 도구만이다. 앞의 일(AI 계정 · 슬랙 · 리브)은 머리 막대에 끝난 칸으로 남는다.
      const tools = b.steps.filter((s) => teamTool(s.item));
      const nameOf = (it: PlanItem): string => it.kind === 'seat' ? `${it.label} ${SEAT_SUB}` : it.kind === 'login' ? `${it.label} ${LOGIN_SUB}` : it.label;
      planHost.replaceChildren(
        el('div', { class: 'cnh-plan-h cnh-tp-h' }, el('p', { class: 'cnh-plan-t', text: HUB_COPY.teamTools }), el('span', { class: 'cnh-tp-n', text: `${tools.filter((s) => overState(s.state)).length} / ${tools.length}` })),
        el('ol', { class: 'cnh-plan-list cnh-tp-list' }, ...tools.map((s) => row(s, nameOf(s.item)))));
      return;
    }
    const core = b.steps.filter((s) => !teamTool(s.item));
    const logins = core.filter((s) => TEAM_KINDS[0](s.item));
    const apps = core.filter((s) => TEAM_KINDS[1](s.item));
    const agent = core.find((s) => TEAM_KINDS[2](s.item)) ?? null;
    const lead = logins.find((s) => s.state === 'doing' || s.state === 'turn') ?? logins.find((s) => s.state === 'done') ?? logins.find((s) => s.state === 'wait') ?? logins[0] ?? null;
    const mine = [
      ...(logins.length ? logins.map((s) => row(s, HUB_COPY.teamRowAi, s !== lead)) : [pre(HUB_COPY.teamRowAi)]),
    ];
    const slackFirst = teamSlackFirst(RUN.plan);
    const slackRows = apps.length ? apps.map((s) => row(s, HUB_COPY.teamRowSlack)) : [pre(HUB_COPY.teamRowSlack, slackFirst)];
    if (slackFirst) mine.unshift(...slackRows); else mine.push(...slackRows);
    const groupDone = (ss: typeof logins): boolean => !ss.length || (ss.every((s) => overState(s.state)) && ss.some((s) => s.state === 'done'));
    const must = [logins, apps];
    const doneN = must.filter(groupDone).length;
    let box: HTMLElement | null = null;
    if (agent) {
      const ast = agent.state;
      const aNow = ast === 'doing' || ast === 'turn';
      const aiMark = livFace('cnh-tai-mk');
      const skipT = logins.length && logins.every((s) => s.state === 'skip') ? HUB_COPY.teamAiNeed : HUB_COPY.teamAiSkip;
      const ap = teamAgentProgress(teamSrv.steps, teamSrv.greet, teamBeats);
      const chips = HUB_COPY.teamChips.map((t, i) => {
        const c = ast === 'done' || (aNow && i < ap.chip) ? 'done' : aNow && i === ap.chip ? 'now' : 'wait';
        const chip = el('span', { class: 'cnh-tai-c', 'data-state': c }) as HTMLElement;
        if (c === 'done') chip.innerHTML = CHECK_SVG;
        chip.append(t);
        return chip;
      });
      box = el('ol', { class: 'cnh-tai-list', 'aria-label': HUB_COPY.teamAiIdle },
        el('li', { class: 'cnh-plan-i cnh-tai', 'data-key': agent.item.key, 'data-state': ast, 'aria-current': aNow ? 'step' : null },
          el('div', { class: 'cnh-tai-h' }, aiMark,
            el('b', { text: ast === 'done' ? HUB_COPY.teamAiDone : ast === 'skip' ? skipT : aNow ? HUB_COPY.teamAiNow : HUB_COPY.teamAiIdle }),
            aNow && (!teamFinishing || Date.now() - teamFinishing >= TEAM_FINISH_LATE_MS) ? skipBtn(agent.item) : null),
          el('div', { class: 'cnh-tai-cs' }, ...chips))) as HTMLElement;
    }
    planHost.replaceChildren(...[
      end,
      el('div', { class: 'cnh-plan-h cnh-tp-h' }, el('p', { class: 'cnh-plan-t', text: HUB_COPY.teamMine }), el('span', { class: 'cnh-tp-n', text: `${doneN} / ${must.length}` })),
      el('ol', { class: 'cnh-plan-list cnh-tp-list' }, ...mine),
      box,
    ].filter((x): x is HTMLElement => !!x));
  }
  /** 개인용 리브의 왼쪽 목록 — 로그인 · 슬랙 대화 · (다음 장의) 채널. 끝나면 다음 장으로 가는 카드 하나. */
  function paintPersonalPlan(b: ReturnType<typeof board>): void {
    if (b.finished) {
      if (planHost.querySelector('.cnh-tneed')) return;   // 누르려던 단추가 바뀌지 않게
      const ok = b.steps.every((x) => x.state === 'done'), P = PERSONAL_COPY;
      const signedIn = ok && b.steps.every(x => x.item.kind === 'login' || x.item.kind === 'seat');
      planHost.replaceChildren(personalCard({ sad: !ok, t: signedIn ? 'AI 로그인을 마쳤어요' : ok ? P.doneT : P.skipT,
        s: signedIn ? '이제 회사 슬랙에서 가져올 대화를 직접 골라 주세요.' : ok ? P.doneS : P.skipS,
        go: signedIn ? '슬랙 채널 고르기' : ok ? P.doneGo : P.skipGo, onGo: closeFinished }));
      return;
    }
    const rows = b.steps.map((x) => {
      const now = x.state === 'doing' || x.state === 'turn', it = x.item;
      const n = personalRow(it.kind === 'login' ? PERSONAL_COPY.rowAi : it.kind === 'seat' ? `${it.label} ${SEAT_SUB}` : PERSONAL_COPY.rowSlack, x.state === 'skip' ? 'wait' : x.state);
      n.dataset.key = it.key; n.dataset.state = x.state; if (x.state === 'skip') n.querySelector('.cnh-plan-st')!.textContent = STEP_WORD.skip;
      if (now) n.append(el('button', { class: 'cnh-plan-skip', type: 'button', text: HUB_COPY.skip, onclick: () => skipCur(it.key) }) as HTMLElement);
      return n;
    });
    if (!b.steps.some((x) => x.item.kind === 'login')) rows.unshift(personalRow(PERSONAL_COPY.rowAi, 'done'));
    const progressRows = rows.length;
    if (drive?.personalWeb && b.cur?.via) {
      const gpt = b.cur.via.provider === 'chatgpt';
      const provider = gpt ? 'ChatGPT' : 'Claude';
      const href = gpt ? 'https://chatgpt.com/#settings/Connectors' : 'https://claude.ai/settings/connectors';
      rows.push(el('li', { class: 'cnh-psn-web' },
        el('p', { text: `${provider}에서 Slack을 찾아 연결하고 이 창으로 돌아오세요. 이미 연결했다면 아래에서 가져올 채널을 골라 주세요.` }),
        el('a', { class: 'btn btn-ghost', target: '_blank', rel: 'noopener noreferrer', href, text: provider + ' 설정 열기' })) as HTMLElement);
    }
    const over = b.steps.filter((x) => overState(x.state)).length + (b.steps.some((x) => x.item.kind === 'login') ? 0 : 1);
    planHost.replaceChildren(el('div', { class: 'cnh-plan-h cnh-tp-h' }, el('p', { class: 'cnh-plan-t', text: PERSONAL_COPY.mine }), el('span', { class: 'cnh-tp-n', text: `${over} / ${progressRows + 1}` })) as HTMLElement,
      el('ol', { class: 'cnh-plan-list cnh-tp-list' }, ...rows, personalRow(PERSONAL_COPY.rowRoom, 'wait')) as HTMLElement, personalLivBox());
  }
  /** 이 화면에서 로그인 칸을 연 차례 — 사람이 닫거나 거절한 칸을 그릴 때마다 다시 열지 않는다(그때는 [다시 열기]). */
  let loginTried = '';
  /** 그 AI 의 로그인 칸이 펴져 있나(계정을 만드는 중 · 안내 줄이 떠 있는 것도 센다). */
  const loginShown = (): boolean => !!aiHost.querySelector('.aiacct-login') || !!aiHost.querySelector('.ob-ai-note:not([hidden])');
  /**
   * (#5999) AI 목록의 자리를 정한다 — 로그인 차례이고 창이 펴져 있으면 창 안(그 AI 의 줄만), 아니면 페이지의 AI 칸. 같은 목록을 옮길 뿐이라 하던 로그인은
   *  끊기지 않는다(작게 접으면 페이지의 AI 칸에 그대로 펴져 있다). 창 안에 처음 서면 그 AI 의 로그인 칸을 편다.
   */
  function placeLogin(): void {
    const s = curHand();
    const seat = s && s.kind === 'seat' ? s : null;
    const c = teamPickNow() ? null : curLogin();
    const here = c && sheet === 'open' ? c : null;
    //  자료 정리 승인 칸 — 창이 펴져 있을 때 한 번 세운다. 접어도 그대로 둔다(하던 승인이 끊기지 않게). 칸이 넘어가면 걷는다.
    if (!seat || (seatP && seatP.key !== seat.key)) { if (seatP) { seatP.stop(); seatP = null; seatBox.replaceChildren(); } }
    seatBox.hidden = !seat;
    if (seat && sheet === 'open' && !seatP) {
      loginBox.hidden = false;
      const p = headlessLoginPanel({ key: seat.icon, label: seat.label }, () => { reloadHl(); }, { plain: true });
      seatBox.replaceChildren(p.panel);
      seatP = { key: seat.key, stop: () => p.stop() };
      p.run(RUN.loginRun !== seat.key);
      RUN.loginRun = seat.key;
    }
    const to = here ? loginBox : aiHome;
    if (aiHost.parentElement !== to) to.append(aiHost);
    loginBox.hidden = !here && !(seat && sheet === 'open');
    for (const w of Array.from(aiHost.querySelectorAll<HTMLElement>('.ob-ai-item'))) w.classList.toggle('cnh-login-on', !!here && w.dataset.key === 'ai:' + here.icon);
    if (!c) { loginTried = ''; if (!seat) RUN.loginRun = ''; return; }
    if (!here || !aiList || loginTried === c.key) return;
    const row = aiList.row(c.icon);
    if (!row || (row.loggedIn === true && !c.again)) return;   // 목록을 아직 못 그렸다 · 방금 로그인했다(다음 읽기가 칸을 넘긴다)
    loginTried = c.key;
    aiList.openCentral(c.icon, {
      copyDeviceCode: !!drive?.personalWeb && personalRun() && c.icon === 'codex',
      resume: RUN.loginRun === c.key, again: c.again === true, chain: false,   // 승인은 이 창의 차례가 잇는다(checkApproval)
      onDone: () => {
        if (gone || !RUN.plan.includes(c) || RUN.skipped.has(c.key)) return;
        if (RUN.flow?.ai === c.icon && RELOGIN_WHY.has(RUN.flow.why ?? '')) reloginMark(RUN.flow);
        RUN.relogged.add(c.icon);
        void reloadTiles();
      } });
    RUN.loginRun = c.key;
  }
  function approveDirectly(it: PlanItem): void {
    RUN.manualSeat = it.key;
    // 도우미가 이미 발급한 승인 주소가 있으면 현재 시도를 이어 쓴다.
    RUN.loginRun = it.key;
    paint();
  }
  function paintSheet(): void {
    placeLogin();
    const on = sheet === 'open' && runOn();
    sheetEl.hidden = !on; sheetScrim.hidden = !on;
    //  (원준 2026-12-24 «뒤 화면에 라이블리 가져오기 배경이 뜨는데 안 보이게») 팀 창이 펴진 동안에만 뒤에 흐린 슬랙이 선다(team-backdrop.ts · connect.css · 셸은 41-onboarding.css). 접거나 끝나면 원래 화면이다.
    root.dataset.cover = on && guided() && RUN.flow?.done !== true ? 'true' : 'false';
    if (root.dataset.cover === 'true') { backdrop.fill(); teamBootOff(); }
    //  윈도우 앱의 창 단추 색은 맨윗줄 바탕과 body 글자색을 따르고 body 의 class 가 바뀔 때 다시 읽는다(desktop/preload/web.cjs pageColors). 색은 41-onboarding.css.
    document.body.classList.toggle('cnh-cover', root.dataset.cover === 'true' || !!root.querySelector(':scope > .cnh-psn'));   // 개인용 리브의 창도 같은 덮개다
    if (!on) return;
    const b = board();
    const it = b.cur;
    if (it && handoff) RUN.turned.add(it.key);
    const noPlan = RUN.plan.length === 0;
    //  (#5999) 바로 연결 칸 — 세션이 없다. 대화 · 도우미의 말 · [AI에게 물어보기] 는 없고, 사람이 브라우저에서 로그인 · 허용만 한다.
    const dir = !!it && it.way === 'direct';
    const dnow = dir && RUN.direct && RUN.direct.key === it!.key ? RUN.direct : null;
    //  (#6748 · 원준 2026-12-23) 팀 차례의 슬랙 — 이 창의 브라우저 칸 대신 평소 브라우저 안내가 선다. 일반 가져오기는 종전대로 브라우저 칸이다.
    const slackOut = !!dnow && teamSlack(dnow.key) && !dnow.back;
    if (dnow?.external) teamReview = false;
    sheetEl.dataset.slackout = slackOut && !teamReview ? 'true' : 'false';
    if (teamReview && !slackOut) teamReview = false;
    slackGuide.paint(slackOut && !teamReview ? { phase: dnow!.err ? 'ask' : dnow!.external ? 'wait' : dnow!.awaitingAdd || dnow!.url ? 'ask' : 'opening', err: dnow!.err, unified: !!it?.unifiedSlack, prev: !!dnow!.external || teamLogins().length > 0 } : null);
    //  (#5999 · 2026-12-15) 도우미가 쉬고 있다 — 대화(끊긴 터미널) 대신 «쉬고 있어요» 칸이 선다. 사람 차례다([이어서 하기]).
    const rest = !dir && restNow();
    //  (#5999) AI 로그인 칸 — 세션도 브라우저도 없다. 오른쪽에는 그 AI 의 로그인 칸만 선다.
    const lg = !!it && inlineLoginStep(it);
    const flowDone = RUN.flow?.done === true;
    //  차례 없는 연결은 대화가 먼저 선다(종전). (2026-12-17 상민 «닫고 진행상황확인 화면으로 바꿀 수 있어야») 다만 사람이 ✕ 로 접었으면(chatOff)
    //   진행 화면(지금 할 일 · 알리미 · [AI에게 물어보기])을 보인다 — 종전엔 ✕ 가 숨어 대화에서 나갈 길이 [작게 보기](창 닫기)뿐이었다.
    const talk = !dir && !lg && !rest && !flowDone && (help || (noPlan && !chatOff));
    //  사람 차례 — 로그인을 넘겨받았거나(handoff) AI 가 물음을 걸어 두었다(asks).
    const asking = asks.length > 0;
    const waiting = waitingNow();
    //  (#6509) [못 해요] 를 받은 AI 가 다른 길을 찾는 중 — 사람 차례가 아니다(넘김 · 물음이 다시 서면 그쪽이 먼저 말한다).
    const dec = !dir && !lg && !rest && !handoff && !asking && !waiting ? declinedNow() : null;
    const rejected = waiting && note?.subscriptionError;
    const retry = codexRetryLabel(it);
    //  (#6531) 계정을 고르는 칸 — 사람 차례다. 도우미 · 브라우저가 하는 일이 없다.
    const askNow = !!it && it.askVia === true && !RUN.approvalCheck;
    const execution = RUN.sessionId && !dir && !lg && !askNow && !RUN.approvalCheck && !booting ? drive?.execution?.(RUN.sessionId) : null;
    const aiLabel = execution?.ai === 'claude' ? '클로드' : execution?.ai === 'codex' ? '코덱스' : execution?.ai;
    const check = RUN.approvalCheck;
    const canApproveDirectly = (step: PlanItem): boolean => helperSeat(step) && curItem() === step && !sending && !booting && !handoff && !asks.length
      && RUN.sent === step.key && (restNow() || (!!RUN.sessionId && busyOf(RUN.sessionId) === false && Date.now() - Math.max(RUN.sentAt, handEndAt) >= TALK_QUIET_MS));
    const manualSeatButton = () => it && canApproveDirectly(it) ? el('button', { class: 'btn btn-sm cnh-seat-manual', type: 'button', text: '직접 승인하기',
      onclick: () => { if (canApproveDirectly(it)) approveDirectly(it); } }) : null;
    const codeNow = !!it && RUN.codeWait.has(it.key);
    const me = handoff || asking || waiting || dir || rest || codeNow || askNow || (check ? check.failed : lg);
    const fin = (b.finished && !talk) || flowDone;
    const flowAi = flowDone ? groups?.ai.find((x) => x.icon === RUN.flow!.ai) ?? null : null;
    //  (#6584 5판) 팀 랜딩 차례 — 3판 디자인 토큰(.ds3) 위에 «슬랙에 리브 초대하기» 로 그린다. 그 밖의 가져오기는 종전 그대로다.
    const team = guided() && !flowDone;
    askSafe.replaceChildren(...(personalRun() ? PERSONAL_COPY.askSafe : HUB_COPY.teamAskSafe).map((t) => el('li', { text: t }) as HTMLElement));
    sheetEl.dataset.team = team ? 'true' : 'false';
    sheetEl.dataset.psnLogin = drive?.personalWeb && personalRun() && team && lg && it?.kind === 'login' ? 'true' : 'false';
    miniBtn.hidden = team;
    sheetEl.classList.toggle('ds3', team);
    const intro = team && teamIntroNow();
    sheetEl.dataset.intro = intro ? 'true' : 'false';
    paintTeamIntro(intro);
    const pick = team && !intro && (teamReview || teamPickNow());
    sheetEl.dataset.pick = pick ? 'true' : 'false';
    paintTeamPick(pick);
    paintTeamLoginHead(team && !pick && lg && it?.kind === 'login' ? it : null);
    if (team) { if (!sheetLogo.querySelector('.cnh-tmark')) sheetLogo.replaceChildren(livFace('cnh-tmark')); }
    else sheetLogo.replaceChildren(...(it ? [planIcon(it, true)] : []));
    //  (#6584) 리브 칸의 박자 — 넘김이 끝났다 · 물음에 답했다. 그 칸이 지금 칸일 때만 센다.
    if (team && it?.key === TEAM_AGENT_ITEM_KEY) {
      if (teamBeatHand && !handoff) teamBeats += 1;
      if (asks.length < teamBeatAsks) teamBeats += teamBeatAsks - asks.length;
      teamBeatHand = handoff; teamBeatAsks = asks.length;
    } else { teamBeatHand = false; teamBeatAsks = 0; if (!team) { teamBeats = 0; teamSrv = { steps: [], greet: false }; teamSrvAt = 0; } }
    //  리브가 화면을 움직이기 시작한다 — 처음 한 번 알린다(고른 도구 · AI 에게 넘어간 리브 칸). 사람 차례 · 덮는 판(여는 중) · 서버가 마무리하는 동안에는 세우지 않는다.
    const finishing = team && !fin && teamFinishing > 0 && it?.key === TEAM_AGENT_ITEM_KEY;
    sheetEl.dataset.finishing = finishing ? 'true' : 'false';
    teamWait.hidden = !finishing;
    teamNotice.hidden = !(team && !fin && !talk && !me && !teamNoticeSeen && !finishing && !!it && (it.kind === 'app' || it.kind === 'agent') && !booting);
    teamPctCreeps = team && !fin && !me && !!it;
    paintTeamPct(b, team && !fin);
    const loginFlowStep = RUN.flow && (it?.kind === 'login' || it?.kind === 'seat');
    sheetName.textContent = team ? (personalRun() ? PERSONAL_COPY.sheet : teamToolNow() ? HUB_COPY.teamToolSheet : HUB_COPY.teamSheet) : flowDone ? (flowAi?.label ?? '') + HUB_COPY.flowName : it ? (loginFlowStep ? it.label + HUB_COPY.flowName : it.label) : noPlan ? HUB_COPY.nowHelp : HUB_COPY.finHead;
    sheetSteps.replaceChildren(...(team ? teamBar(b) : stepsOf(it)));
    sheetSteps.hidden = !sheetSteps.childElementCount;
    sheetEl.dataset.talk = talk ? 'true' : 'false';
    sheetEl.dataset.who = me ? 'me' : 'ai';
    sheetEl.dataset.fin = fin ? 'true' : 'false';
    sheetEl.dataset.rest = rest ? 'true' : 'false';
    sheetEl.dataset.login = lg ? 'true' : 'false';
    talkHead.hidden = !talk;   // ✕ 는 늘 선다 — 차례 있는 연결은 차례 화면으로, 차례 없는 연결은 진행 화면으로(chatOff)
    termHost.hidden = !talk;
    planHost.hidden = talk;
    //  다 끝나면 지금 할 일 · [AI에게 물어보기] 를 걷는다 — 끝 칸 하나만 남긴다(원준 2026-12-11 «다 가져왔다는데 문제가 있어요가 어색»).
    //  세션이 서기 전(booting)에는 [AI에게 물어보기] 도 걷는다 — 열 대화가 아직 없다. (#5999) 바로 연결 칸에도 없다.
    //  쉬는 중에도 [AI에게 물어보기] 는 없다 — 그 도우미는 닫혔다(말은 [이어서 하기] 로 다시 부른 도우미에게 한다).
    nowHost.hidden = talk || fin; helpFoot.hidden = talk || fin || dir || lg || rest || askNow || finishing || (booting && !RUN.sessionId);
    //  (#5999) 지금 상태(알리미) — 대화 전체를 펴지 않았을 때 · AI 가 사람에게 한 말이 있을 때만(#6173 말 걸기 칸을 걷어 빈 칸이 남지 않게).
    //  (#6509) [못 해요] 뒤 — 누르기 전에 보이던 도우미 말(«로그인하고 [완료]를 눌러 주세요» 등)은 걷는다. AI 가 새로 말하면 그 말이 선다.
    noteHost.hidden = talk || fin || dir || lg || !RUN.sessionId || !drive || !note || (!!rejected && !rest) || (!!dec && note.at === dec.noteAt);
    noteText.textContent = note ? note.text : '';
    noteText.hidden = !note;
    noteHost.dataset.who = waiting && !rest ? 'me' : 'ai';
    noteHead.textContent = rest ? HUB_COPY.restNote : HUB_COPY.noteHead;
    troubleCap.textContent = me ? HUB_COPY.helpCap : HUB_COPY.helpCapAi;
    webTag.textContent = me ? HUB_COPY.tagMe : HUB_COPY.tagAi;
    webTag.dataset.who = me ? 'me' : 'ai';
    //  로그인을 넘겨받은 동안은 브라우저의 파란 띠(내 차례 · [완료])가 같은 말을 한다 — 꼬리표는 걷는다.
    //  (#6584) 미리 연 로그인 화면에서는 사람이 먼저 로그인해도 된다 — «AI가 조작 중» 이라고 말리지 않는다.
    webTag.hidden = handoff || (!!it && primedFor === it.key && isAuthPage(webUrl));
    askDock.hidden = !asking;
    //  지금 할 일 — 맨 위 한 칸. 내 차례면 사람이 할 것을(채운 파랑), 아니면 AI 가 하는 것을(옅은 파랑).
    //  차례 없는 연결의 진행 화면(chatOff) — 맡긴 일의 이름 · 지금 누구 차례인가. 이어받은 도우미는 맡긴 일을 모른다(«AI에게 부탁한 일»).
    const talkWhat = RUN.what || HUB_COPY.whatHelp;
    const [t, sub] = check ? (check.failed ? ['자료 정리 승인 상태를 확인하지 못했어요', '연결을 계속하려면 상태를 다시 확인해 주세요.']
      : ['자료 정리 승인 상태 확인 중', '이 계정에 자료 정리 승인이 필요한지 확인하고 있어요.'])
      : !it ? (!noPlan ? ['', '']
        : asking ? [talkWhat + HUB_COPY.nowAsk, HUB_COPY.nowAskS]
          : handoff ? [talkWhat, HUB_COPY.talkMeS]
            : waiting ? [talkWhat + HUB_COPY.nowWait, HUB_COPY.nowWaitS]
              : [talkWhat, HUB_COPY.talkAiS])
      : askNow ? (() => { const w = askViaWords(it.label, askOn(it)); return [w.t, w.s]; })()
      : lg && it.kind === 'seat' ? [HUB_COPY.seatT(it.label), seatReason(it.label)]
      : lg && it.kind === 'login' && teamRun() && teamPickNow() ? [HUB_COPY.teamPickT, HUB_COPY.teamPickS]
      : lg && it.kind === 'login' && team && !teamTool(it) ? [it.label + HUB_COPY.nowMe, HUB_COPY.teamLoginS]
      : lg ? [it.label + HUB_COPY.nowMe, RUN.flow ? loginReason(it.label, { why: RUN.flow.why ?? null, ends: RUN.flow.ends ?? null, pc: it.pc === true, ai: it.icon, connectionOnly: it.connectionOnly })
        : `${loginReason(it.label, { why: 'app', pc: it.pc === true, ai: it.icon, connectionOnly: it.connectionOnly })} ${HUB_COPY.loginNext}`]
      : codeNow ? [it.label + HUB_COPY.codePickT, HUB_COPY.codePickS]
      : pick && teamReview ? [HUB_COPY.teamPickT, HUB_COPY.teamPickS]   // 슬랙 차례에서 연 고르기 — 왼쪽도 같은 일을 말한다
      : slackOut && !dnow!.err ? (dnow!.external ? [TEAM_UI_COPY.slackWaitT, HUB_COPY.slackOutWaitS] : [TEAM_UI_COPY.slackAskT, HUB_COPY.slackOutS])
      : dir ? (dnow && dnow.err ? [it.label + HUB_COPY.nowDirectErr, team && !teamTool(it) ? dnow.err : `${dnow.err} ${HUB_COPY.directSkipHint}`]
        : dnow?.external ? [it.label + ' 연결을 기다리고 있어요', '브라우저에서 로그인하고 [허용]을 누르면 다음 단계로 넘어갑니다.']
        : dnow && dnow.back ? [it.label + HUB_COPY.nowDirectBack, HUB_COPY.nowDirectBackS]
          : dnow && dnow.url && directUseTileKey(it.key) ? [HUB_COPY.nowUse(it.label), HUB_COPY.nowUseS]
          : dnow && dnow.url ? [it.label + HUB_COPY.nowDirect, team ? HUB_COPY.teamToolDirectS : it.key === 'app:slack' ? HUB_COPY.nowDirectSlackS : HUB_COPY.nowDirectS] : [it.label + HUB_COPY.nowDirectOpen, HUB_COPY.nowDirectOpenS])
      : asking ? (team ? [HUB_COPY.teamAskNowT, HUB_COPY.teamAskNowS] : [it.label + HUB_COPY.nowAsk, HUB_COPY.nowAskS])
        : handoff ? [it.kind === 'agent' ? HUB_COPY.teamAgentMe : it.label + HUB_COPY.nowMe, HUB_COPY.nowMeS]
          : rejected ? [it.label + ' 연결이 멈췄어요', retry ? '클로드 구독을 사용할 수 없어요. 코덱스로 다시 시도할 수 있어요.' : '클로드 계정과 구독 상태를 확인해 주세요.']
          : dec ? (dec.reason === 'later' ? [it.label + HUB_COPY.declSkip, HUB_COPY.declSkipS] : [it.label + HUB_COPY.declHelp, HUB_COPY.declHelpS(dec.why)])
          : waiting ? [it.label + HUB_COPY.nowWait, HUB_COPY.nowWaitS]
            : it.kind === 'seat' ? [it.label + ' 자료 정리 승인 준비 중', '도우미가 승인 화면을 열고 있어요. 직접 확인할 차례가 되면 알려 드릴게요.']
            : it.kind === 'agent' ? [HUB_COPY.teamAgentNow, finishing ? HUB_COPY.teamAgentWait : HUB_COPY.teamAgentNowS]
            : primedFor === it.key && isAuthPage(webUrl) ? [it.label + (team && teamTool(it) ? HUB_COPY.teamToolNow : HUB_COPY.nowAi), primedWords(primedPage)]
            : team && teamTool(it) ? [it.label + HUB_COPY.teamToolNow, HUB_COPY.teamToolNowS]
            : it.connectionOnly ? [it.label + ' 연결 중', '도우미가 선택한 계정의 연결을 확인하고 있어요.']
              : [it.label + HUB_COPY.nowAi, HUB_COPY.nowAiS];
    if (rest) {
      //  쉬고 있어요 — 하던 일 · 까닭 한 줄 · [이어서 하기] · [닫기]. 오류나 빈 화면을 보이지 않는다(상민 2026-12-15).
      //   차례 없는 연결은 끝났는지 화면이 모른다(끝을 알릴 칸이 없다) — «남았으면 이어서, 다 됐으면 닫기» 로 말한다.
      const cur = planLive() ? it : null;
      const go = el('button', { class: 'btn btn-primary cnh-rest-go', type: 'button', text: RUN.resuming ? HUB_COPY.restGoing : HUB_COPY.restGo, onclick: () => { void resume(); } }) as HTMLButtonElement;
      go.disabled = !!RUN.resuming;
      nowHost.dataset.who = 'rest';
      nowHost.replaceChildren(el('div', { class: 'cnh-now-h' }, cur ? HUB_COPY.restK : HUB_COPY.restKTalk),
        el('b', { class: 'cnh-now-t', text: HUB_COPY.restT }),
        !cur && RUN.what ? el('p', { class: 'cnh-rest-what', text: HUB_COPY.restWhat(RUN.what) }) : el('span'),
        el('p', { class: 'cnh-now-s', say: cur ? HUB_COPY.restSPlan(cur.label) : HUB_COPY.restSTalk }),
        RUN.restErr ? el('p', { class: 'cnh-rest-err', role: 'alert', say: RUN.restErr }) : el('span'),
        el('div', { class: 'cnh-rest-acts' }, go, manualSeatButton(),
          el('button', { class: 'btn btn-ghost cnh-rest-x', type: 'button', text: HUB_COPY.close, onclick: () => miniBtn.click() })));
      if (nowTick) { clearInterval(nowTick); nowTick = undefined; }
      paintCover();
      if (!talk) paintPlan(b);
      return;
    }
    nowHost.dataset.who = me ? 'me' : 'ai';
    //  AI 차례에는 움직이는 막대를 둔다 — 멈춘 건지 하는 중인지 사람이 알 수 있게(원준 2026-12-11). 얼마나 남았는지는 모르니 흐르는 막대다.
    //   차례 없는 연결의 진행 화면에도 둔다(지난 시간 줄은 차례 칸의 것이라 두지 않는다 — 이어받은 도우미는 맡긴 때를 모른다).
    const aiNow = (!!it || noPlan) && !me;
    const manual = manualSeatButton();
    const canSwitch = dnow && !slackOut && !dnow.back && !dnow.err && browserAuthorization(dnow.key.slice(4), dnow.url);
    const switchBrowser = (): void => {
      if (!dnow || gone || sending || RUN.direct !== dnow || dnow.back || dnow.err || curItem() !== it) return;
      RUN.sent = null;
      RUN.direct = null;
      dropPage();
      void advance(dnow.external ? undefined : dnow.key);
    };
    nowHost.replaceChildren(el('div', { class: 'cnh-now-h' }, aiNow ? el('span', { class: 'cnh-live', 'aria-hidden': 'true' }) : null, me ? HUB_COPY.nowK : HUB_COPY.nowKAi),
      el('b', { class: 'cnh-now-t', say: t }),
      //  (원준 2026-12-23 «문장 단위로 줄바꿈») 팀 창의 카드 글은 문장마다 줄을 바꾼다(connect.css white-space: pre-line).
      sub ? el('p', { class: 'cnh-now-s', say: team ? sub.replace(/([.!?])\s+/g, '$1\n') : sub }) : el('span'),
      codeNow ? el('div', { class: 'cnh-code-acts' },
        el('button', { class: 'btn btn-primary btn-sm cnh-code-pick', type: 'button', text: HUB_COPY.codePickGo, onclick: () => pickCode(it!) }),
        el('button', { class: 'btn btn-ghost btn-sm cnh-code-later', type: 'button', text: HUB_COPY.codePickLater, onclick: () => laterCode(it!) })) : el('span'),
      //  (#6531) 계정 고르기 — 이을 수 있는 계정마다 단추 하나(Claude → ChatGPT). 고르면 로그인이 필요할 때 로그인 차례가 이어서 선다.
      askNow ? el('div', { class: 'cnh-code-acts cnh-via-acts' }, ...askProviders(it!).map((p) =>
        el('button', { class: 'btn btn-primary btn-sm cnh-via-pick', type: 'button', 'data-provider': p, text: askViaButton(p), onclick: () => chooseVia(it!, p) }))) : el('span'),
      canSwitch ? el('button', { class: 'btn btn-sm cnh-now-retry cnh-switch-browser', type: 'button',
        text: dnow.external ? '앱에서 다시 열기' : '기본 브라우저에서 로그인', onclick: switchBrowser }) : el('span'),
      //  (#5999) 바로 연결 칸이 막혔으면(주소를 못 받았다 · 허용이 실패했다) 다시 열어 볼 수 있다 — 같은 칸을 한 번 더 시작한다.
      dnow && dnow.err && !slackOut ? el('button', { class: 'btn btn-sm cnh-now-retry', type: 'button', text: HUB_COPY.directRetry,
        onclick: () => { if (gone || sending || RUN.direct !== dnow) return; RUN.sent = null; RUN.direct = null; dropPage(); void advance(undefined, true); } }) : el('span'),
      //  로그인 칸이 서지 않았다(공용 계정 물음에 아니오 · 다른 로그인이 막 끝남) — 막다른 화면이 되지 않게 다시 열 단추를 둔다.
      lg && it!.kind === 'login' && loginTried === it!.key && !loginShown() && (it!.again ? !RUN.relogged.has(it!.icon) : aiList?.row(it!.icon)?.loggedIn !== true) ? el('button', { class: 'btn btn-sm cnh-now-retry', type: 'button', text: HUB_COPY.directRetry,
        onclick: () => { loginTried = ''; RUN.loginRun = ''; paintSheet(); } }) : el('span'),
      ...(check?.failed ? [el('button', { class: 'btn btn-sm cnh-check-retry', type: 'button', text: '다시 확인',
        onclick: () => { if (RUN.approvalCheck === check) { check.failed = false; paint(); void advance(); } } })] : []),
      ...(manual ? [manual] : []),
      //  (#6509) AI 가 말로 턴을 끝내고 사람을 기다린다 — 그 앱이 막혔으면 사람이 여기서 한 번에 넘긴다(목록 아래 작은 [건너뛰기] 를 찾지 않아도).
      ...(waiting && !rejected && !retry && !codeNow && it && helperApp(it) ? [el('button', { class: 'btn btn-sm cnh-now-retry cnh-now-skip', type: 'button',
        text: b.steps.some((x) => x.state === 'wait') ? HUB_COPY.skipNext : HUB_COPY.skip, onclick: () => skipCur(it.key) })] : []),
      ...(execution ? [el('p', { class: 'cnh-now-s', text: [execution.computer, aiLabel].join(' · ') })] : []),
      ...(retry ? [el('button', { class: 'btn btn-sm cnh-now-retry', type: 'button', text: RUN.resuming ? '코덱스를 열고 있어요' : retry,
        onclick: () => { void resume('codex'); } })] : []),
      ...(retry && RUN.restErr ? [el('p', { class: 'cnh-now-s', role: 'alert', say: RUN.restErr })] : []),
      aiNow ? el('div', { class: 'cnh-flow', role: 'progressbar', 'aria-label': HUB_COPY.nowKAi }) : el('span'),
      aiNow && it ? nowTime : el('span'));
    if (team && it) nowHost.append(teamProg);
    paintNowTime();
    if (aiNow && it && !nowTick) nowTick = window.setInterval(paintNowTime, NOW_TICK_MS);
    if (!(aiNow && it) && nowTick) { clearInterval(nowTick); nowTick = undefined; }
    paintCover();
    if (!talk) paintPlan(b);
  }
  /** 브라우저를 덮을까 — AI 차례인데 탭이 비었거나 앞 앱의 끝 화면(«○○ 연결이 끝났어요»)이 남아 있을 때. */
  function paintCover(): void {
    const b = sheet === 'open' ? board() : null;
    const it = b?.cur ?? null;
    let say = '';
    //  (#5999) 쉬는 중에는 덮지 않는다 — 사람이 로그인하던 화면이 그대로 보여야 한다.
    if (restNow() || (waitingNow() && note?.subscriptionError)) { /* 열기가 멈췄으면 로딩 표시도 걷는다 */ }
    else if (it && RUN.codeWait.has(it.key)) say = HUB_COPY.coverCode(it.label);
    else if (it && it.askVia) say = HUB_COPY.coverAskVia(it.label);
    else if (it && it.way === 'direct') {
      //  바로 연결 — 허용 화면을 여는 동안과, 허용을 마치고 돌아와 확인하는 동안만 덮는다(끝 화면 «앱으로 돌아가기» 를 보이지 않는다).
      const d = RUN.direct && RUN.direct.key === it.key ? RUN.direct : null;
      if (!d || (!d.url && !d.err && !d.awaitingAdd)) say = HUB_COPY.coverOpen(it.label);
      else if (d.external) say = '기본 브라우저에서 로그인을 마쳐 주세요.';
      else if (d.back) say = HUB_COPY.coverCheck(it.label);
    } else if (it && !handoff && !asks.length && declinedNow() && !waitingNow()) {
      //  (#6509) [못 해요] 뒤 — AI 가 화면을 비웠으면(로그인 화면을 닫았다) «여는 중» 이 아니라 지금 하는 일을 말한다.
      if (!webUrl || webUrl === 'about:blank') say = declinedNow()!.reason === 'later' ? HUB_COPY.coverSkip : HUB_COPY.coverDecl(it.label);
    } else if (it && !handoff && !asks.length && it.kind === 'app') {
      const u = webUrl;
      let rr: ReturnType<typeof relayReturnOf> = null;
      try { rr = u ? relayReturnOf(new URL(u).search) : null; } catch (_) { rr = null; }
      if (!u || u === 'about:blank') say = HUB_COPY.coverOpen(it.label);
      else if (rr) say = rr.app === it.icon || rr.app === it.key || rr.label === it.label ? HUB_COPY.coverCheck(it.label) : HUB_COPY.coverOpen(it.label);
    } else if (booting && !stood) say = HUB_COPY.coverWait;   // 자료 정리 승인 · 로그인 뒤 이어서 맡기는 중(차례 칸 없음) — 세션이 서기 전 빈 브라우저 대신
    webCover.hidden = !say;
    //  (#6584) 처음 안내 카드가 서 있는 동안에도 페이지를 뒤로 숨긴다 — 웹 페이지는 늘 맨 위에 그려져, 먼저 열린 로그인 화면이 카드를 가렸다.
    webFrame.dataset.cover = say || !teamNotice.hidden ? 'true' : 'false';
    if (say) coverT.textContent = say;
    //  세션이 서기 전 — 브라우저가 아직 없다. «AI가 준비하고 있어요».
    sayInto(coverS, booting && !stood ? HUB_COPY.coverBoot : it && RUN.codeWait.has(it.key) ? HUB_COPY.coverCodeS : it && it.askVia ? HUB_COPY.coverAskViaS : HUB_COPY.coverS);
  }
  /** AI 차례가 얼마나 됐나 — 1분이 지나면 «N분째» 와 기다려 달라는 말. */
  function paintNowTime(): void {
    if (gone) { if (nowTick) clearInterval(nowTick); nowTick = undefined; return; }
    const ms = RUN.sentAt ? Date.now() - RUN.sentAt : 0;
    const m = Math.floor(ms / 60_000);
    nowTime.replaceChildren(...(ms >= NOW_LONG_MS ? [el('b', { text: HUB_COPY.nowFor(m) }), el('span', { text: ' · ' + HUB_COPY.nowLong })] : []));
    nowTime.hidden = ms < NOW_LONG_MS;
  }
  function paintPlan(b = board()): void {
    if (RUN.flow?.done) {
      //  (#5999) 로그인 흐름의 끝 — 한 줄과 닫기. (#6324) 돌아갈 곳이 있으면 단추가 아니라 «로그인을 마쳤어요» 창이 돌려보낸다(flowEnd).
      const label = groups?.ai.find((x) => x.icon === RUN.flow!.ai)?.label ?? '';
      const ic = el('span', { class: 'cnh-fin-ic', 'aria-hidden': 'true' }) as HTMLElement;
      ic.innerHTML = CHECK_SVG;
      planHost.replaceChildren(el('div', { class: 'cnh-plan-end' }, ic,
        el('p', { class: 'cnh-plan-end-t', text: HUB_COPY.flowDone }), el('p', { class: 'cnh-plan-end-s', text: HUB_COPY.flowDoneS(label) }),
        el('button', { class: 'btn btn-primary cnh-plan-fin', type: 'button', 'data-act': 'close', text: HUB_COPY.close, onclick: () => flowClose() })));
      return;
    }
    if (!RUN.plan.length) { planHost.replaceChildren(); return; }
    const allOk = b.steps.every((s) => s.state === 'done');
    let nextSaid = false;
    const items = b.steps.map((s) => {
      const it = s.item;
      const now = s.state === 'doing' || s.state === 'turn';
      //  기다리는 칸 — 바로 다음 것만 «다음», 나머지는 «대기»(시안의 차례).
      let word = STEP_WORD[s.state];
      if (s.state === 'wait') { word = nextSaid ? STEP_WORD.wait : HUB_COPY.qNextUp; nextSaid = true; }
      return el('li', { class: 'cnh-plan-i', 'data-key': it.key, 'data-state': s.state, 'aria-current': now ? 'step' : null },
        planIcon(it, s.state !== 'wait' && s.state !== 'skip'),
        el('span', { class: 'cnh-plan-txt' }, el('span', { class: 'cnh-plan-nm', text: it.label }), it.kind === 'seat' ? el('span', { class: 'cnh-plan-sub', text: SEAT_SUB }) : it.kind === 'login' ? el('span', { class: 'cnh-plan-sub', text: LOGIN_SUB })
          : s.state === 'skip' && RUN.later.has(it.key) ? el('span', { class: 'cnh-plan-sub', text: HUB_COPY.loginLater })
          //  (#6509) [못 해요] 뒤 건너뛴 칸 — 사람이 고른 까닭을 남긴다(다시 고르면 그 앱만 다시 맡긴다).
          : s.state === 'skip' && RUN.why.has(it.key) ? el('span', { class: 'cnh-plan-sub', text: [HUB_COPY.declRow, RUN.why.get(it.key)].filter(Boolean).join(' · ') }) : null),
        el('span', { class: 'cnh-plan-st', text: word }),
        now ? el('button', { class: 'cnh-plan-skip', type: 'button', text: HUB_COPY.skip, onclick: () => skipCur(it.key) }) : null);
    });
    //  끝 칸 — 위에 한 번만. 체크 · 한 줄 · [닫기]. 닫으면 처음 설정이면 축하 창 → 홈(closeFinished).
    const endIc = el('span', { class: 'cnh-fin-ic', 'aria-hidden': 'true' }) as HTMLElement;
    endIc.innerHTML = CHECK_SVG;
    const codeDone = RUN.plan.filter(i => isCodeKey(i.key) && RUN.done.has(i.key) && RUN.codeLater.has(i.key));
    //  (#6584) 팀 랜딩 차례가 슬랙 AI 팀원까지 끝났다 — 끝 칸은 그 말로 선다(첫 인사가 올라가야 서버가 끝남으로 답한다 · team-onboarding ④).
    const teamOk = teamRun() && b.steps.some((s) => s.item.key === TEAM_AGENT_ITEM_KEY && s.state === 'done');
    const end = b.finished
      ? el('div', { class: 'cnh-plan-end' }, endIc,
        el('p', { class: 'cnh-plan-end-t', text: codeDone.length ? '계정 연결을 마쳤어요' : teamOk ? HUB_COPY.teamAiDone : allOk ? HUB_COPY.finT : HUB_COPY.finTPart }),
        el('p', { class: 'cnh-plan-end-s', text: codeDone.length ? '저장소별로 자료 수집과 코드 작업을 선택하세요.' : teamOk ? HUB_COPY.teamFinS : HUB_COPY.finS }),
        ...codeDone.map(i => el('button', { class: 'btn btn-primary cnh-plan-fin', type: 'button', text: i.label + ' 저장소 선택',
          onclick: () => openRepoChoices(i.key === 'code:github' ? 'github' : 'gitlab', () => { void reloadTiles(); }) })),
        //  (#6498) 저장소를 아직 안 골랐으면 [저장소 선택] 이 다음 할 일이다 — [닫기] 는 보조로 내린다(초록 단추 셋이 같은 무게로 서지 않게).
        el('button', { class: (codeDone.length ? 'btn btn-ghost' : 'btn btn-primary') + ' cnh-plan-fin', type: 'button', text: HUB_COPY.close, onclick: () => closeFinished() }),
        //  (#5999) 로그인하러 온 사람에게 하던 화면이 있으면 그리로 갈 길도 준다.
        RUN.flow?.back ? el('button', { class: 'btn btn-ghost cnh-plan-fin', type: 'button', 'data-act': 'back', text: HUB_COPY.flowBack, onclick: () => { const to = RUN.flow!.back!; closeFinished(); returnBack(to); } }) : null)
      : null;
    if (!teamRun()) { teamEnd = null; teamLinking = null; }
    //  (#6584) 팀 랜딩 차례가 리브의 첫 인사까지 끝났다 — 한 일의 목록 대신 사원증 → 유입 설문 → 무료 제공량 세 장을 차례로 보인다(team.ts).
    if (teamOk && b.finished) {
      const at = teamEndSpot();
      //  도구를 연결하다 새로고침한 차례가 이제 끝났다 — 적어 둔 도구 장이 아니라 그다음(설문)이다.
      const spot: TeamEndSpot | null = !teamEnd && at?.stage === 'tools' && RUN.plan.some((x) => teamTool(x)) ? { stage: 'survey', channels: null, tools: [] } : at;
      if (!teamEnd && spot && spot !== at) { teamLinking = null; teamEndKeep(spot); }
      if (!teamEnd) teamChatLoad();
      if (!teamEnd) teamEnd = teamEndFlow({ ws: wsName(), spot, moved: teamEndKeep, close: closeFinished, connect: (keys) => teamConnect(keys), toolErr: teamToolErr,
        channels: { load: teamChannelsLoad, save: teamChannelsSave }, tools: teamToolGroups, slackUrl: () => teamChat,
        survey: (id) => { void api('/api/ui/me/team-onboarding/survey', { method: 'POST', body: JSON.stringify({ choice: id }) }).catch(() => null); } });
      if (teamLinking) { teamLinking = null; teamEndKeep({ stage: teamEnd.stage(), channels: null, tools: [] }); }   // 도구 연결이 끝났다 — 이제부터는 선 장 그대로 적는다
      teamToolErr = '';
      if (planHost.firstElementChild !== teamEnd.node || planHost.childElementCount !== 1) planHost.replaceChildren(teamEnd.node);
      teamEnd.refresh();   // 붙인 뒤에 — 창에 맞추려면 자리의 높이를 재야 한다
      return;
    }
    //  (#6894 1번) AI 계정 없이 끝났다 — 창을 다시 그려도 같은 화면이면 그대로 둔다(누르려던 단추가 바뀌지 않게).
    if (b.finished && teamNeedsAi()) {
      if (!planHost.querySelector('.cnh-tneed')) planHost.replaceChildren(teamNeedCard({ t: HUB_COPY.teamNeedT, s: HUB_COPY.teamNeedS, go: HUB_COPY.teamNeedGo, close: HUB_COPY.close }, teamNeedGo, closeFinished));
      return;
    }
    if (personalRun()) { paintPersonalPlan(b); return; }
    if (teamRun()) { paintTeamPlan(b, end); return; }
    planHost.replaceChildren(...[
      end,
      el('div', { class: 'cnh-plan-h' }, el('p', { class: 'cnh-plan-t', text: RUN.plan.every((x) => x.kind === 'login' || x.kind === 'seat') ? HUB_COPY.flowList : HUB_COPY.planLabel })),
      RUN.note && !b.finished ? el('p', { class: 'cnh-plan-note', role: 'status', say: RUN.note }) : null,
      el('ol', { class: 'cnh-plan-list' }, ...items),
    ].filter((x): x is HTMLElement => !!x));
  }
  function paintQbar(): void {
    //  (#6518) 차례가 바뀌는 길은 모두 띠를 다시 그린다 — 여기서 차례와 창 모양을 이 기기에 적는다(같은 값이면 쓰지 않는다).
    if (drive && !gone) { runView = sheet; saveRun(); }
    const on = sheet === 'mini' && runOn() && planLive();
    qbar.hidden = !on;
    if (!on) return;
    const b = board();
    const it = b.cur;
    const next = b.steps.find((s) => s.state === 'wait')?.item ?? null;
    const rest = restNow();
    const lg = !!curHand();
    const ask = !!curAskVia();
    const me = handoff || asks.length > 0 || waitingNow() || !!curDirect() || lg || rest || codeWaiting() || ask;
    qbar.dataset.who = me ? 'me' : 'ai';
    qbar.dataset.rest = rest ? 'true' : 'false';
    qbar.replaceChildren(
      me ? el('span', { class: 'cnh-q-dot', 'aria-hidden': 'true' }) : el('span', { class: 'cnh-spin', 'aria-hidden': 'true' }),
      el('b', { text: HUB_COPY.qbar }),
      el('span', { class: 'cnh-q-t', text: it ? `${it.label} · ${rest ? HUB_COPY.restShort : ask ? HUB_COPY.askViaTurn : lg ? HUB_COPY.turn : asks.length ? HUB_COPY.nowAsk.replace(/^: /, '') : handoff || curDirect() ? HUB_COPY.turn : waitingNow() ? HUB_COPY.nowWait.replace(/^: /, '') : HUB_COPY.doing}` : '' }),
      next ? el('span', { class: 'cnh-q-n', text: `· ${HUB_COPY.qNext} ${next.label}` }) : el('span'),
      el('span', { class: 'cnh-q-open', text: HUB_COPY.open }));
  }
  function syncPoll(): void {
    const want = !gone && planLive();
    if (want && !poll) poll = window.setInterval(() => { void reloadTiles(); }, HUB_POLL_MS);
    else if (!want && poll) { window.clearInterval(poll); poll = 0; }
    //  (#5999) 차례가 방금 끝났으면 도우미를 닫아 달라고 부른다(조건은 closeReady).
    void syncClose();
  }

  function paint(): void {
    if (!groups) return;
    loading.hidden = true; body.hidden = false;
    root.dataset.sheet = sheet ?? ''; root.dataset.detail = detail ? 'true' : 'false';
    ensureAi();
    //  (#5999) 지금 칸이 «바로 연결» 이면 세션 화면 대신 허용 화면을 세운다. 접힌 동안에도 그대로 둔다(접었다 펴도 같은 화면).
    if (curDirect()) { if (sheet) { dropRun(); ensurePage(); } else dropPage(); }
    //  AI 로그인 칸에는 세션 화면을 새로 세우지 않는다(앞 칸의 것이 서 있으면 그대로 둔다 — 다음 칸이 이어 쓴다).
    else if (curHand()) { dropPage(); if (!sheet || curHand()?.key === RUN.manualSeat) dropRun(); }
    else if (RUN.flow?.done) { dropPage(); dropRun(); }
    else { dropPage(); if (sheet === 'open') ensureRun(); else if (!sheet) dropRun(); }
    //  접힌 동안에도 세션 · 브라우저는 그대로 둔다(접었다 펴도 같은 브라우저) — 창만 숨긴다.
    paintWelcome(); paintAttn(); paintAiHead(); paintFiles(); paintTiles(); paintSel(); paintDetail(); paintSheet(); paintQbar(); decorateAi(); paintCentral(); syncPoll();
  }

  function select(next: string | null): void {
    if (gone) return;
    wantPane = next || null;
    aiPage = false;
    if (!groups) return;
    const p = hubPane(next, groups);
    //  AI 주소(#/connect/_ai)는 상세가 아니다 — 페이지의 AI 칸으로 데려간다.
    detail = p && p !== PANE_AI ? p : null;
    if (!detail) detailRow = null;
    paint();
    if (p === PANE_AI) { try { secAi.scrollIntoView({ block: 'start' }); } catch (_) { /* 비치명 */ } }
  }

  const needAi = (): void => {
    //  (#6173) AI 로그인이 사람을 기다리는 중이면 «AI 를 연결하라» 대신 그 로그인 칸만 밝힌다.
    if (spotLogin()) { toast(HUB_COPY.needLogin); return; }
    toast(HUB_COPY.needAi);
    secAi.classList.add('cnh-flash');
    setTimeout(() => secAi.classList.remove('cnh-flash'), 1600);
    try { secAi.scrollIntoView({ block: 'start', behavior: 'smooth' }); } catch (_) { /* 비치명 */ }
  };

  /** 차례를 한 걸음 민다 — 한 번에 하나만 맡긴다. 첫 말이 들어가면 덮는 창이 열린다. */
  async function advance(externalKey?: string, addSlack = false): Promise<void> {
    if (gone || !groups || sending || RUN.resuming) return;
    if (RUN.approvalCheck) { void checkApproval(); return; }
    syncDone();
    syncTeamLanding();
    syncAskVia();
    if (RUN.approvalCheck) { paint(); void checkApproval(); return; }
    const b = board();
    if (!b.send) {
      if (b.finished && !RUN.flow && RUN.plan.length > 0 && RUN.plan.every(i => i.connectionOnly)) {
        // 완료 표시를 유지해야 도우미가 아직 응답 중이어도 닫기를 재시도할 수 있다.
        if (RUN.sessionId) RUN.shut = { sid: RUN.sessionId, hand: handoff };
        help = false; RUN.talk = false;
        void syncClose();
        flowClose();
        return;
      }
      if (b.finished && loginOnly() && !personalRun()) {   // 개인용은 건너뛰어도 그 창에서 다시 고른다(paintPersonalPlan)
        //  로그인만 있던 차례 · 로그인을 건너뛰어 남은 앱만 있는 차례 — 가져온 것이 없으니 «다 가져왔어요» 를 보이지 않고 창을 닫는다.
        const skipped = RUN.plan.find((i) => i.kind === 'login' && RUN.skipped.has(i.key));
        const seatOff = skipped ? null : RUN.plan.find((i) => i.kind === 'seat' && RUN.skipped.has(i.key)) ?? null;
        if (RUN.flow && !skipped && (!seatOff || (!RUN.flow.back && flowApp(RUN.flow)))) { flowEnd(true); return; }
        const asked = skipped && RUN.flow?.addr ? flowApp(RUN.flow) : null;   // 주소로 와서 로그인을 건너뛰었다 — 청한 앱의 상세에서 사람이 누르게 한다
        if (asked) flowToApp(asked); else { resetPlan(); help = false; flowClose(); }
        if (skipped) toast(HUB_COPY.loginSkipped(skipped.label)); else if (seatOff) toast(HUB_COPY.seatLater(seatOff.label));
        return;
      }
      if (b.finished) {
        RUN.note = '';
        //  작게 접어 둔 채 끝났다 — 처음 설정이면 곧바로 축하 창으로 간다(가져오기 화면에 띠만 남겨 두지 않는다).
        //  팀 차례는 닫지 않고 편다 — 여기서 닫으면 끝 흐름(사원증 · 설문 · [슬랙 열기])을 보지 못한 채 끝난다.
        if (sheet === 'mini' && teamRun() && RUN.done.has(TEAM_AGENT_ITEM_KEY)) sheet = 'open';
        else if (sheet === 'mini') { sheet = null; if (firstRun && !busy) queueMicrotask(() => { if (!gone) void finish(false); }); }
      }
      paintTiles(); paintSheet(); paintQbar(); paintWelcome(); syncPoll();
      if (b.finished) openNextLogin();
      return;
    }
    const it = b.send;
    if (!drive && it.kind !== 'login' && it.kind !== 'seat') return;   // 웹에는 맡길 도우미가 없다(로그인 흐름만 선다)
    const was = RUN.sent;
    const first = was === null;
    if (b.prev) { RUN.note = runNotice(b.prev, !RUN.done.has(b.prev.key), it); RUN.noteOf = { key: b.prev.key, next: it }; }
    RUN.restErr = '';
    if (note?.subscriptionError && note.at) RUN.previousError = note.at;
    stepEndSeen = null;   // (상민 2026-12-17) 새 칸을 맡긴다 — 앞 칸의 끝 기억은 이 칸의 것이 아니다
    RUN.sent = it.key; RUN.sentAt = Date.now(); sending = true;
    note = null;   // 앞 앱의 말 · «기다려요» 를 새 앱 줄에 남기지 않는다(다음 읽기가 새 차례의 말을 채운다)
    RUN.declined = null;   // (#6509) 새로 맡기는 말이다 — 앞 [못 해요] 는 그 말 전의 일이다
    if (inlineLoginStep(it)) {
      sending = false;
      for (const x of RUN.plan) picked.delete(x.key);
      if (first) { reserved = picked.size > 0 && reserved; help = false; if (!sheet) sheet = 'open'; }
      paint();
      return;
    }
    //  (#6584) 리브 칸 — 라이블리 슬랙 앱을 이미 추가했으면 AI 에 맡기지 않는다. 서버가 에이전트 · 대화 설정 · DM 인사를 마친다(사람 몫 없음).
    //   마치지 못했으면(앱이 아직 없다 · 안내를 본 적 없다 · 서버가 거절) 아래로 내려가 종전대로 AI 에 맡긴다.
    if (it.key === TEAM_AGENT_ITEM_KEY) {
      teamFinishing = Date.now();
      const late = window.setTimeout(() => { if (!gone && teamFinishing) paintSheet(); }, TEAM_FINISH_LATE_MS + 100);
      //  (#6783) 첫 칸이면 서버가 답하기 전에 창부터 세운다 — 앱 추가까지 하고 화면을 새로 연 사람에게 가져오기 화면이 드러나지 않게.
      if (first && !sheet) { help = false; sheet = 'open'; }
      paint();
      const ok = await teamFinishDirect();
      window.clearTimeout(late);
      teamFinishing = 0;
      if (gone) return;
      if (curItem() !== it || RUN.done.has(it.key) || RUN.skipped.has(it.key)) { sending = false; void advance(); return; }
      if (ok) {
        sending = false;
        //  이 칸이 차례의 첫 칸이었으면(앱 추가까지 하고 화면을 새로 연 사람) 창이 아직 안 섰다 — 세워야 끝 화면이 보인다.
        for (const x of RUN.plan) picked.delete(x.key);
        if (first) { reserved = picked.size > 0 && reserved; help = false; if (!sheet) sheet = 'open'; }
        RUN.done.add(it.key);
        if (sheet !== 'open') toast(HUB_COPY.teamAgentDone);   // 창이 펴져 있으면 사원증이 말한다
        void advance();
        return;
      }
    }
    //  (#6531) 연결 전용 앱의 계정을 아직 정하지 않았다 — 도우미에게 맡기지 않는다. 차례가 온 이때 하나로 정해져 있으면(그사이 로그인 · 로그아웃 ·
    //   길을 끔) 묻지 않고 그 계정으로 간다 — 이 칸이 첫 말이었으면 그 표시를 되돌려, 다음 칸이 첫 말로 창을 띄우고 «준비 중» 을 보이게 한다.
    //   아니면 창이 «어느 계정으로 연결할까요?» 를 묻는다(사람 차례 — chooseVia 가 잇는다). 물음이 선 뒤에는 저절로 바꾸지 않는다(syncAskVia).
    if (it.askVia) {
      sending = false;
      for (const x of RUN.plan) picked.delete(x.key);
      if (first) { reserved = picked.size > 0 && reserved; help = false; }
      const now = allTiles().find((x) => x.key === it.key);
      if (!now || !connectorProviders(now).length) {
        //  고를 계정이 남지 않았다(앱이 목록에서 사라짐 · 두 길이 모두 꺼짐) — 빈 물음을 세우지 않고 건너뛴다.
        RUN.sent = was;
        RUN.skipped.add(it.key);
        toast(HUB_COPY.askViaNone(it.label));
        void advance();
        return;
      }
      const via = connectorPick(now, groups.ai);
      if (via) { RUN.sent = was; chooseVia(it, via); return; }
      if (!sheet) sheet = 'open';   // 물음은 창에서만 답할 수 있다
      paint();
      return;
    }
    if (RUN.flow && it.kind !== 'seat') flowAddrOff();   // 로그인은 끝났고 온 앱을 잇는다
    //  (#5999) «바로 연결» 칸 — AI 에 맡기지 않는다. 허용 화면 주소를 받아 브라우저 칸에 연다.
    const start = directStartOf(it);
    if (start) {
      const attempt: DirectNow = { key: it.key, url: '', back: false, err: '', backAt: 0, at: 0 };
      RUN.direct = attempt;
      for (const x of RUN.plan) picked.delete(x.key);
      //  새로 시작한 차례면 창을 편다. 돌아와서 같은 칸을 다시 여는 것이면(아래 복원) 접어 둔 채로 둔다.
      if (first) { reserved = picked.size > 0 && reserved; if (!sheet) sheet = 'open'; }
      //  팀 차례의 슬랙은 안내부터 보인다 — 사람이 [슬랙에 추가하기] 를 눌러야 평소 브라우저가 열린다. 일반 가져오기는 곧바로 허용 화면을 연다.
      if (teamSlack(it.key) && !addSlack) {
        attempt.awaitingAdd = true;
        sending = false;
        paint();
        return;
      }
      paint();
      let again = false;
      //  기다리는 사이 사람이 이 칸을 건너뛰었다(다른 칸으로 넘어갔다) — 받은 답은 버리고 곧바로 다음 칸을 시작한다(8초 틱을 기다리지 않는다).
      const stale = (): boolean => RUN.direct !== attempt || curItem() !== it;
      try {
        const ans = directAnswer(await api(start.path, { method: 'POST', body: JSON.stringify(start.body ?? {}) }));
        if (gone || stale()) return;
        if (!ans) RUN.direct!.err = HUB_COPY.openFail;
        else if ('authorized' in ans) { RUN.direct!.back = true; RUN.direct!.backAt = Date.now(); again = true; }   // 이미 연결돼 있다 — 상태를 다시 읽으면 끝난 칸이 된다
        else {
          attempt.url = ans.url;
          attempt.at = Date.now();
          // 직접 누른 앱만 새 승인 주소로 시작한다. 외부 창에서는 콜백을 볼 수 없어
          // 기존 주기 조회에서 서버가 연결을 확인한 뒤에만 다음 앱으로 넘어간다.
          const ours = browserAuthorization(start.app, ans.url);
          if (externalKey === it.key && sheet === 'open' && ours) {
            window.open(it.key === 'app:slack' ? slackSignInFirst(ans.url) : ans.url, '_blank', 'noopener,noreferrer');
            attempt.external = true;
          } else if (teamSlack(it.key)) {
            //  팀 차례의 슬랙은 이 창에 싣지 않는다 — 그사이 창을 접었으면 안내로 돌아가고, 아는 승인 주소가 아니면 막힌 것으로 알린다.
            attempt.url = '';
            if (ours) attempt.awaitingAdd = true; else attempt.err = HUB_COPY.slackOpenFail;
          }
        }
      } catch (e: any) {
        if (gone) return;
        if (!stale()) RUN.direct!.err = String((e && e.message) || HUB_COPY.openFail).slice(0, 160);
      } finally {
        sending = false; skipWhileSending = false;   // (#6505) 넣는 사이 건너뛴 것은 아래 stale() 가 이어 간다
        if (!gone) { paint(); if (again) void reloadTiles(); else if (stale()) void advance(); }
      }
      return;
    }
    //  (2026-12-17 상민 «앱이 바뀌면 상태가 그대로 유지되면 안 되는 거 아닌가») 도우미는 사람마다 하나라, 맡길 세션에는 앞 일(다른 앱)의 브라우저 화면과
    //   물음이 그대로 남아 있다 — 조테로를 맡겼는데 RDS 를 하던 구글 로그인 화면과 «어느 RDS 인가요?» 가 떴고, 조테로로 넘어간 뒤에도 그 물음은 남았다.
    //   새 칸을 맡기는 지금 걷는다: 브라우저는 비우고(빈 탭이면 덮개가 «○○ 여는 중이에요» 를 띄운다) · 물음은 맡기는 동안 숨기고, 서버가 말을 넣기 전에
    //   내린다(clearAsks). 세션을 모른 채 맡겼는데(새 창 · 다시 연 앱) 서버가 떠 있던 도우미에 넣었으면 그 세션도 맡긴 뒤 걷는다(그 사이 AI 가 쓴 탭은 남긴다).
    const handAt = Date.now();
    const handSid = RUN.sessionId && RUN.closed !== RUN.sessionId ? RUN.sessionId : null;
    askHold = true;
    if (handSid) resetHelper(handSid, handAt);
    //  (#6173) 첫 말이면 창부터 띄운다 — 세션을 세우는 일(서버 · AI 부팅, 몇 초~십수 초)은 창 안의 «○○ 여는 중이에요 · AI가 준비하고 있어요» 뒤에서.
    //   종전엔 서버 답을 기다린 뒤에야 창이 떠서, 누른 뒤 한참 아무 일도 없는 것처럼 보였다(윈도우 피드백 2026-12-13).
    if (first) { booting = true; help = false; sheet = 'open'; paint(); }
    else { if (stood) applyAsks(stood.sid); paintTiles(); paintSheet(); paintQbar(); }
    //  (#6505) 사람이 [건너뛰기] 로 넘긴 앱을 도우미가 아직 하던 중일 수 있다 — 아직 알리지 않았으면 이 말의 머리로 알린다(connectSaySkipped).
    //   이 칸은 맡긴 칸으로 적는다(말을 넣는 사이 건너뛰어도 다음 말이 알린다).
    const skipNow = RUN.plan.filter((x) => RUN.skipped.has(x.key) && RUN.handed.has(x.key) && !RUN.told.has(x.key) && !RUN.done.has(x.key));
    //  넣기가 실패하면 맡긴 칸에서 다시 뺀다(도우미가 받지 못한 일을 «하던 중이면 멈춰» 라 하지 않게) — 앞서 이미 맡겼던 칸이면 그대로 둔다.
    const handedBefore = RUN.handed.has(it.key);
    RUN.handed.add(it.key);
    try {
      const r = await drive!.start(connectSaySkipped(skipNow.map((x) => (x.kind === 'seat' ? `${x.label} ${SEAT_SUB}` : `${x.label} 연결`)), planSay(it)), { fromWelcome: firstRun, sessionId: RUN.sessionId, clearAsks: true, step: stepOf(it) });
      //  말이 도우미에게 들어갔으면 알린 것이다(화면이 그사이 닫혔어도 다시 알리지 않는다). AI 가 없다는 답이면 아무도 받지 않았다.
      if (r.ai) { for (const x of skipNow) RUN.told.add(x.key); } else if (!handedBefore) RUN.handed.delete(it.key);
      if (gone) return;
      if (!r.ai) {
        booting = false;
        if (helperSeat(it) && curItem() === it) { approveDirectly(it); return; }
        if (teamHold(it, was, HUB_COPY.needAi, TEAM_UI_COPY.tlNoAi)) return;
        if (first) sheet = null;
        resetPlan(); paint(); needAi(); return;
      }
      for (const id of r.canceledAsks ?? []) askGone.add(id);
      if (r.sessionId !== handSid && r.created !== true) resetHelper(r.sessionId, handAt);
      //  (#6584) 도우미가 뜨고 절차를 읽는 동안 앱의 첫 화면을 먼저 연다 — 사람은 기다리지 않고 로그인할 수 있다.
      const page = curItem() === it ? helperFirstPage(it, allTiles().find((x) => x.key === (it.via?.tileKey ?? it.key))) : null;
      if (page) { try { if (drive!.prime?.(r.sessionId, page, handAt)) { primedFor = it.key; primedPage = page; } } catch (e) { console.warn('[connect-hub] 첫 화면을 미리 열지 못했다', e); } }
      //  세션이 바뀌었으면(멈춘 세션 대신 새로 열었다) 창의 대화 · 브라우저를 새 세션으로 다시 세운다.
      const moved = !!RUN.sessionId && RUN.sessionId !== r.sessionId;
      const fresh = !RUN.sessionId;   // (#5999) «바로 연결» 칸 뒤의 첫 AI 칸 — 세션이 이제 처음 생겼다(허용 화면을 걷고 세션 화면을 세운다)
      RUN.sessionId = r.sessionId;
      if (RUN.closed === r.sessionId) RUN.closed = null;   // 닫힌 줄 알았던 세션이 말을 받았다 — 떠 있다
      RUN.restErr = '';
      booting = false;
      //  기다리는 동안 사람이 [작게 보기] 로 접었으면 접힌 채로 둔다.
      if (first) { for (const x of RUN.plan) picked.delete(x.key); reserved = false; if (moved) dropRun(); paint(); }   // 창은 이미 떠 있다 — 기다리는 동안 접었거나(mini) 닫았으면(null) 그대로 둔다
      else if (fresh) { for (const x of RUN.plan) picked.delete(x.key); paint(); }
      else if ((moved || !stood) && sheet === 'open') ensureRun();   // 로그인 칸에서 화면을 새로 세웠으면 세션 화면이 아직 없다
    } catch (e: any) {
      if (!handedBefore) RUN.handed.delete(it.key);   // (#6505) 도우미가 받지 못했다
      if (gone) return;
      booting = false;
      if (helperSeat(it) && curItem() === it) { approveDirectly(it); return; }
      if (teamHold(it, was, `${HUB_COPY.openFail}. ${(e && e.message) || '알 수 없는 오류'}`, TEAM_UI_COPY.tlFail)) return;
      toast(`${HUB_COPY.openFail}. ${(e && e.message) || ''}`, true);
      if (first) { resetPlan(); sheet = null; paint(); } else RUN.sent = was;
    } finally {
      sending = false; booting = false;
      //  맡기기가 끝났다 — 물음을 다시 보인다(서버가 내린 앞 일의 것은 빼고). 목록도 다시 읽는다(내린 뒤의 판 — 새 일의 물음만 남는다).
      askHold = false;
      if (!gone && stood) { applyAsks(stood.sid); refreshAsks(stood.sid); }
      if (!gone) { paintTiles(); paintSel(); paintSheet(); paintQbar(); syncPoll(); }
      //  (#6505) 말을 넣는 사이 건너뛴 칸이 있다 — 다음 칸을 곧바로 맡긴다(8초 틱을 기다리지 않는다 · 그 말의 머리가 건너뛰었다고 알린다).
      if (!gone && skipWhileSending) { skipWhileSending = false; void advance(); }
    }
  }
  /** 도우미 세션의 브라우저에서 앞 일의 화면을 걷는다(셸이 탭을 쥔다 — drive.reset). 서 있는 창이 그 세션이면 빈 탭 위로 덮개가 선다. */
  function resetHelper(sid: string, since: number): void {
    try { drive?.reset?.(sid, since); } catch (e) { console.warn('[connect-hub] 앞 일의 화면을 걷지 못했다', e); }
  }
  /**
   * (#6531) 차례에서 연결 전용 앱의 계정을 골랐다(또는 하나로 정해졌다) — 그 자리를 [그 계정의 로그인(필요하면), 그 계정의 길] 로 바꾸고 이어 간다.
   *  같은 AI 의 로그인 칸이 차례에 이미 있으면(끝남 · 건너뜀 · 뒤에서 대기) 걷고 이 자리 앞에 새로 세운다 — 앞서 건너뛴 로그인의 자국이 새 칸까지
   *  건너뛰게 하지 않으려고. 그 로그인을 모으는 앱도 기다리고 있으면 종전 로그인 칸(자료 정리 승인을 확인한다)으로 둔다.
   */
  function chooseVia(it: PlanItem, provider: AppAiProvider): void {
    if (gone || !groups || !it.askVia || curItem() !== it) return;
    const t = allTiles().find((x) => x.key === it.key);
    if (!t) return;
    const via = connectorItem(t, provider);
    const need = loginNeed(via.ai, groups.ai);
    const add: PlanItem[] = [];
    if (need) {
      const lk = 'login:' + need.ai;
      RUN.plan = RUN.plan.filter((x) => x.key !== lk);
      RUN.done.delete(lk); RUN.skipped.delete(lk);
      if (RUN.sent === lk) RUN.sent = '';
      const collects = RUN.plan.some((x) => x !== it && x.kind === 'app' && x.ai === need.ai && !x.connectionOnly && !RUN.done.has(x.key) && !RUN.skipped.has(x.key));
      add.push({ ...loginItem(need), ...(collects ? {} : { connectionOnly: true }) });
    }
    add.push(via);
    const at = RUN.plan.indexOf(it);
    if (at < 0) return;
    RUN.plan.splice(at, 1, ...add);
    RUN.asked.add(via.key);
    RUN.later.delete(it.key);
    if (RUN.sent === it.key) RUN.sent = '';   // 같은 열쇠의 새 칸이다 — «다시 맡겨야 한다» 이지 «첫 말» 이 아니다
    paint();
    void advance();
  }
  /**
   * (#6531) 묻고 있는 계정 고르기 칸 — 그사이 이을 계정이 하나도 남지 않았으면(두 길이 모두 꺼짐 · 앱이 목록에서 사라짐) 빈 물음에 가두지 않고
   *  건너뛴다. 하나로 줄었을 때는 그대로 둔다 — 사람이 보고 있는 물음을 저절로 넘기지 않는다(남은 단추 하나를 누르면 된다).
   */
  function syncAskVia(): void {
    const c = curAskVia();
    if (!c || RUN.sent !== c.key) return;
    const now = allTiles().find((x) => x.key === c.key);
    if (now && connectorProviders(now).length) return;
    RUN.skipped.add(c.key);
    toast(HUB_COPY.askViaNone(c.label));
  }
  /**
   * (#6509) 사람이 넘김에 답했다(셸의 브라우저가 알린다). 지금 칸을 도우미에게 맡겨 둔 동안의 답만 본다 — [못 해요] 면 그 칸에 적고(까닭 · 누른 때 ·
   *  그때 보이던 도우미 말의 시각), [완료] 면 지운다(사람이 제 몫을 했다 — 그 뒤 AI 가 멈추면 종전대로 «확인이 필요해요» 다).
   *  자료 정리 승인 칸은 따로 길이 있다([직접 승인하기]) — 여기서 다루지 않는다.
   */
  function heardAnswer(ans: HandAnswer): void {
    const c = curItem();
    //  그 넘김을 받았을 때 맡겨 둔 칸의 답만 — 사람이 그사이 [건너뛰기] 로 다음 칸으로 넘어갔으면 옛 칸의 띠에서 누른 답이다(새 칸에 붙이지 않는다).
    if (!c || RUN.sent !== c.key || !helperApp(c) || handFor !== c.key) return;
    if (ans.done) { if (RUN.declined?.key === c.key) RUN.declined = null; return; }
    const reason = handoffReasonOf(ans.reason);
    RUN.declined = { key: c.key, at: Date.now(), noteAt: noteSeen ? (note?.at ?? '') : null, reason, why: handoffWhyText(reason, ans.note) };
  }
  /** (#6509) 도우미가 맡아 브라우저를 조작하는 칸인가 — 바로 연결 · AI 로그인 · 자료 정리 승인 칸이 아니다. */
  const helperApp = (c: PlanItem): boolean => c.way !== 'direct' && c.kind !== 'login' && c.kind !== 'seat';
  /**
   * (#6509 · 상민 2026-12-17 «모든 차례 다 끝날 때까지 멈추지 않게») [못 해요] 를 받은 AI 가 그 칸을 마쳤으면 건너뛰고 다음 칸을 맡긴다.
   *  «마쳤다» — 까닭을 받은 뒤 **새로 한 말**로 턴을 끝냈고(누를 때 보이던 말이 아니다), 다시 넘기지도(로그인 부탁) 묻지도(고르기) 않았고,
   *  그 칸이 끝나지(연결되지) 않았다. 말 없이 끝냈으면 세션 목록이 쉬는 중이라 하고 DECLINE_IDLE_MS 가 지났을 때다.
   *  사람이 [AI에게 물어보기] 로 도우미와 말하는 중이면 넘기지 않는다(사람이 정한다). 도우미가 닫혔으면(쉬는 중) restDeclined 가 맡는다.
   *  종전엔 AI 가 «건너뛸게요» 라고 하고 멈춘 채 창이 «확인이 필요해요» 로 서 있었다 — 남은 차례가 하나도 돌지 않았다(클릭업 실측).
   */
  let settling = false;
  async function settleDeclined(): Promise<void> {
    const d = declinedNow();
    const sid = RUN.sessionId;
    //  (#6498) 저장소를 고르는 칸(계정은 이미 연결됐다)이면 사람이 고르는 중이다 — 건너뛰지 않는다.
    const ready = (): boolean => !!d && !!sid && declinedNow() === d && RUN.sessionId === sid && !gone && !sending && !booting && !RUN.resuming && !handoff && asks.length === 0 && !help && !codeWaiting();
    if (!d || !sid || !ready() || settling) return;
    if (restNow()) { restDeclined(); return; }
    //  누를 때 이 화면이 기록을 아직 못 읽었다 — 첫 읽기의 말이 «누르기 전의 말» 이다(그것으로 건너뛰지 않는다).
    if (d.noteAt === null) { if (noteSeen) d.noteAt = note?.at ?? ''; return; }
    //  AI 가 아직 일하는 중이면(세션 목록) 넘기지 않는다 — «말 뒤 조용함 15초» 는 턴 끝이 아니라 짐작이다(생각 · 긴 도구 입력 중일 수 있다).
    const idle = (): boolean => busyOf(sid) !== true;
    const fresh = !!note && note.at !== d.noteAt;   // 누른 뒤에 AI 가 새로 한 말이 있다
    //  ① 새 말로 턴을 끝냈다 — 구독 오류 · 말로 물음이면 사람 차례다(declineHandsBack · 종전 창이 선다).
    const said = fresh && note!.waiting && !declineHandsBack(d) && idle();
    //  ② 말 없이 끝냈다 — 세션 목록이 쉬는 중이라 하고 누른 지 DECLINE_IDLE_MS 가 지났다.
    const quiet = !fresh && busyOf(sid) === false && Date.now() - d.at >= DECLINE_IDLE_MS;
    if (!said && !quiet) return;
    //  물음을 걸고 턴을 끝냈을 수 있다 — 물음은 서버가 밀어 주지만 밀기가 끊기면 15초 주기로만 읽혀, 6초마다 읽는 «턴 끝» 보다 늦을 수 있다
    //   (시험 DH4 가 잡은 경합). 넘기기 직전에 그 세션의 열린 물음을 한 번 더 읽는다 — 있거나 못 읽었으면 넘기지 않는다(다음 판에 다시 본다).
    settling = true;
    let open: boolean | null = null;
    try { open = (await listAsks(sid)).some((a) => a.status === 'open'); } catch (_) { open = null; }
    finally { settling = false; }
    if (open === true) { refreshAsks(sid); return; }
    if (open !== false || !ready() || !idle()) return;
    RUN.why.set(d.key, d.why);
    RUN.declined = null;
    skipDeclined(d.key);
  }
  /**
   * (#6509) 도우미가 닫혔는데(쉬는 중) 지금 칸에 [못 해요] 가 남았다 — 멈추지 않는다. «다음에 할게요» · «계정이 없어요» 면 다른 길이 없다:
   *  그 칸을 건너뛰고 다음 칸을 맡긴다(서버가 새 도우미를 연다). 그 밖의 까닭이면 그 까닭을 실어 도우미를 다시 불러 다른 길을 찾게 한다.
   */
  function restDeclined(): void {
    const d = declinedNow();
    if (!d || !planLive() || !restNow() || RUN.resuming || sending) return;
    if (d.reason === 'later' || d.reason === 'no_account') {
      RUN.why.set(d.key, d.why);
      RUN.declined = null;
      skipDeclined(d.key);
      return;
    }
    if (d.resumed) return;   // 한 번 실어 불렀다 — 실패했으면 쉬는 창의 [이어서 하기] 와 까닭 한 줄이 사람에게 남는다(3초마다 거듭 부르지 않는다)
    d.resumed = true;
    d.at = Date.now();   // 다시 부른 도우미가 이 까닭으로 한 말부터 센다
    void resume(undefined, declineSay(d));
  }
  /** (#6509) 다시 부른 도우미에게 넣는 [못 해요] 한 줄 — 앞 도우미가 받지 못한 사람의 답이다. */
  const declineSay = (d: Declined): string => d.why
    ? `사람이 방금 로그인 부탁에 [못 해요]를 눌렀어 — 까닭: ${d.why}. 그 까닭에 맞는 다른 방법이 있으면 그 길로 돕고, 정말 방법이 없으면 이 앱은 건너뛴다고 한 줄로 말하고 마쳐 줘.`
    : '사람이 방금 로그인 부탁에 [못 해요]를 눌렀어 — 무엇이 막혔는지 먼저 물어보고(session_ask_choice), 그에 맞게 도와줘. 방법이 없으면 이 앱은 건너뛴다고 한 줄로 말하고 마쳐 줘.';
  /**
   * [건너뛰기] — 그 단추가 붙은 줄(key)만 건너뛴다. (#6505) 단추를 그린 뒤 차례가 바뀌었으면(그사이 끝났다 · 앞 누름으로 넘어갔다) 그 누름은
   *  다른 칸을 건너뛰지 않는다 — 종전엔 «누른 순간의 지금 칸» 을 건너뛰어, 화면이 늦게 바뀐 줄의 단추를 한 번 더 누르면 다음 앱이 건너뛰어졌다.
   *  막 건너뛴 뒤 SKIP_AGAIN_MS 안의 누름도 받지 않는다(두 번 누름).
   */
  function skipCur(key: string): void {
    const c = board().cur;
    if (!c || c.key !== key || gone || RUN.resuming) return;
    if (Date.now() - skippedAt < SKIP_AGAIN_MS) return;
    skippedAt = Date.now();
    skipItem(c);
  }
  /**
   * (#6509) AI 가 [못 해요] 를 받고 그 칸을 마쳤다(또는 닫힌 도우미의 «다음에 할게요» · «계정이 없어요») — 그 칸을 건너뛴다.
   *  사람의 누름이 아니라 SKIP_AGAIN_MS 가드를 타지 않는다(가드에 막히면 [못 해요] 가 사라진 채 멈춘다). 도우미는 그 칸을 건너뛴다고
   *  이미 알거나(제 말로 끝냈다) 새 도우미다 — 다음 말에 «사용자가 [건너뛰기]를 눌렀어»(#6505 connectSaySkipped)를 붙이지 않는다(told).
   */
  function skipDeclined(key: string): void {
    const c = board().cur;
    if (!c || c.key !== key || gone || RUN.resuming) return;
    RUN.told.add(c.key);
    skipItem(c);
  }
  /** 칸 하나를 건너뛴 자국을 남기고 다음 칸으로 — 사람의 [건너뛰기](skipCur) · AI 가 마친 [못 해요](skipDeclined) 공통. */
  function skipItem(c: PlanItem): void {
    if (RUN.declined?.key === c.key) RUN.declined = null;
    RUN.skipped.add(c.key);
    closeStep(c, 'skipped');
    if (RUN.approvalCheck?.item === c) { RUN.approvalCheck = null; RUN.done.delete(c.key); }
    if (RUN.direct && RUN.direct.key === c.key) RUN.direct = null;
    //  (#6921) 앱을 건너뛰면 그 앱의 «직접 사용» 허용도 묻지 않는다.
    for (const k of directUseSkips(RUN.plan, c)) if (!RUN.done.has(k)) RUN.skipped.add(k);
    //  (#5999) 로그인을 건너뛰면 그 AI 로 이을 앱만 함께 남긴다 — 나머지는 계속 간다.
    if (c.kind === 'login') {
      for (const k of loginSkips(RUN.plan, c)) if (!RUN.done.has(k)) { RUN.skipped.add(k); RUN.later.add(k); }
      for (const x of RUN.plan) if (x.kind === 'seat' && x.icon === c.icon && !RUN.done.has(x.key)) RUN.skipped.add(x.key);   // 로그인을 미룬 사람에게 곧바로 또 묻지 않는다
    }
    //  (#6505) 도우미에게 말을 넣는 중이면 advance 가 곧바로 물러난다 — 화면은 지금 바꾸고(눌렀는데 그대로면 또 누르게 된다), 다 넣은 뒤 이어 간다.
    if (sending) { skipWhileSending = true; paintTiles(); paintSheet(); paintQbar(); }
    void advance();
  }
  /** (#5999) 이 차례에 «가져온 것» 이 있을 수 없나 — 로그인 칸과, 로그인을 건너뛰어 남긴 앱뿐이다. */
  const loginOnly = (): boolean => RUN.plan.length > 0 && (!!RUN.flow || RUN.plan.some((i) => i.kind === 'login')) && RUN.plan.every((i) => i.kind === 'login' || i.kind === 'seat' || (RUN.skipped.has(i.key) && RUN.later.has(i.key)));
  /** (#5999) 로그인 차례를 여기서 세워도 되나(연결된 AI 가 하나도 없을 때) — 처음 설정이 남은 사람 · 다른 로그인이 이미 펴져 있으면 종전대로 AI 칸이 먼저다. */
  const canLoginNow = (): boolean => !firstRun && !aiHost.querySelector('.aiacct-login');
  /** 차례에 칸을 올린다 — 도는 차례가 있으면 뒤에 붙이고, 없으면 새 차례. more — 끝난 팀 차례에도 이어 붙인다(끝 흐름에서 고른 도구 · teamConnect). */
  function enqueue(plan: PlanItem[], flow: LoginFlowRequest | null = null, more = false): void {
    if (!plan.length) return;
    if (flow) RUN.flow = { ...flow }; else if (RUN.flow?.done || !planLive()) RUN.flow = null;
    if (planLive() || (more && teamRun())) {
      for (const it of plan) {
        //  (#5999) 건너뛴 칸을 다시 골랐다 · 끝난 로그인이 또 필요해졌다 — 자국을 걷고 맨 뒤에 새로 세운다.
        if (RUN.skipped.has(it.key) || (it.kind === 'login' && RUN.done.has(it.key) && RUN.approvalCheck?.item.key !== it.key)) {
          RUN.plan = RUN.plan.filter((x) => x.key !== it.key);
          RUN.skipped.delete(it.key); RUN.done.delete(it.key); RUN.handed.delete(it.key); RUN.told.delete(it.key); RUN.why.delete(it.key);   // (#6505) 다시 건너뛰면 다시 알린다
          if (RUN.sent === it.key) RUN.sent = '';   // 빈 글 — «다시 맡겨야 한다» 이지 «첫 말» 이 아니다
        }
        const same = RUN.plan.find((x) => x.key === it.key);
        if (!same) RUN.plan.push(it);
      }
      for (const x of plan) { picked.delete(x.key); RUN.later.delete(x.key); }
      if (RUN.sessionId || plan.some((x) => x.kind === 'login' || x.kind === 'seat')) sheet = 'open';
      paint();
    } else {
      resetPlan(); RUN.plan = plan.slice();
      for (const x of plan) RUN.later.delete(x.key);
      if (flow) sheet = 'open';
      //  새 차례다 — 앞서 차례 없이 맡겨 둔 연결의 기억(처음 말 · 하던 일)은 이 차례의 것이 아니다.
      RUN.say = null; RUN.what = ''; RUN.own = false; RUN.said = null;
    }
    void advance();
  }

  /** 시작하기 전에 세 가지만 알린다. [시작하기] 면 true. */
  function planModal(plan: PlanItem[], seat: { label: string } | null): Promise<boolean> {
    return new Promise((resolve) => {
      const opener = document.activeElement as HTMLElement | null;
      let done = false;
      type Pt = { ic: string; t: string; d: string };
      //  (#5999) 바로 연결만 있는 차례 — AI 가 하지 않는다(AI 계정이 없는 사람도 이 창을 본다). AI 얘기 대신 사람이 할 일을 말한다.
      const noAiPlan = plan.length > 0 && !planNeedsAi(plan);
      const login = plan.filter((it) => it.kind === 'login').map((it): Pt => ({ ic: M_ICON.key, t: HUB_COPY.mLogin(it.label), d: loginReason(it.label, { why: 'app', pc: it.pc === true, ai: it.icon, connectionOnly: it.connectionOnly }) }));
      const raw: Array<Pt | null> = plan.every((it) => it.kind === 'seat') ? [
        //  승인만 남았다(처음 설정을 끝내기 전) — AI 가 하는 일이 없다.
        seat ? { ic: M_ICON.key, t: seat.label + HUB_COPY.mSeat, d: HUB_COPY.mSeatD } : null,
      ] : noAiPlan ? [
        { ic: M_ICON.drive, t: HUB_COPY.mDirect, d: HUB_COPY.mDirectD },
        { ic: M_ICON.sign, t: HUB_COPY.mSignDirect, d: HUB_COPY.mSignDirectD },
      ] : [
        ...login,
        seat ? { ic: M_ICON.key, t: seat.label + HUB_COPY.mSeat, d: HUB_COPY.mSeatD } : null,
        { ic: M_ICON.drive, t: HUB_COPY.mDrive, d: HUB_COPY.mDriveD },
        { ic: M_ICON.sign, t: HUB_COPY.mSign, d: HUB_COPY.mSignD },
      ];
      const pts = raw.filter((x): x is Pt => !!x).map((p, i) => {
        const ic = el('span', { class: 'cnh-pt-ic', 'aria-hidden': 'true' }) as HTMLElement;
        ic.innerHTML = p.ic;
        ic.append(el('span', { class: 'cnh-pt-n', text: String(i + 1) }));
        return el('li', { class: 'cnh-pt' }, ic, el('div', { class: 'cnh-pt-txt' }, el('b', { class: 'cnh-pt-t', say: p.t }), el('p', { class: 'cnh-pt-d', say: p.d })));
      });
      const cancel = el('button', { class: 'btn btn-ghost cnh-m-cancel', type: 'button', text: HUB_COPY.cancel }) as HTMLButtonElement;
      const ok = el('button', { class: 'btn btn-primary cnh-m-go', type: 'button', text: HUB_COPY.mGo }) as HTMLButtonElement;
      const logos = el('div', { class: 'cnh-modal-logos', 'aria-hidden': 'true' }, ...plan.slice(0, 7).map((it) => planIcon(it, true)));
      const box = el('div', { class: 'ov-box cnh-modal', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'cnhModalT' },
        logos,
        el('h2', { class: 'cnh-modal-t', id: 'cnhModalT', text: plan.every((it) => it.kind === 'seat') ? HUB_COPY.mSeatOnly : `${plan.filter((it) => it.kind !== 'login').length}개를 ${HUB_COPY.mTitle}` }),
        el('ol', { class: 'cnh-modal-pts' }, ...pts),
        el('div', { class: 'cnh-modal-a' }, cancel, ok)) as HTMLElement;
      const back = el('div', { class: 'ov-back ov-confirm-back cnh-modal-back' }, box) as HTMLElement;
      const close = (v: boolean): void => {
        if (done) return; done = true; modalOpen = false;
        closeOverlay(back); document.removeEventListener('keydown', onKey, true);
        if (!v && opener && document.contains(opener)) { try { opener.focus(); } catch (_) { /* 비치명 */ } }
        paintSel();
        resolve(v);
      };
      const onKey = (e: KeyboardEvent): void => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(false); return; }
        if (e.key === 'Tab') {
          const at = document.activeElement;
          if (e.shiftKey && at === cancel) { e.preventDefault(); ok.focus(); } else if (!e.shiftKey && at === ok) { e.preventDefault(); cancel.focus(); }
          else if (at !== ok && at !== cancel) { e.preventDefault(); ok.focus(); }
        }
      };
      back.addEventListener('click', (e) => { if (e.target === back) close(false); });
      cancel.onclick = () => close(false);
      ok.onclick = () => close(true);
      document.addEventListener('keydown', onKey, true);
      modalOpen = true; paintSel();
      document.body.append(back);
      openOverlay(back);
      try { ok.focus(); } catch (_) { /* 비치명 */ }
    });
  }

  /** 아래 띠의 단추 — 앱이면 차례를 시작(AI 가 없으면 예약), 웹이면 데스크톱 앱으로 넘긴다. */
  async function selGoNow(o: { ask?: boolean; resume?: boolean; team?: boolean } = {}): Promise<void> {
    if (gone || !groups || modalOpen) return;
    const list = pickedTiles();
    if (!list.length) return;
    const code = webCodeChoice(list);
    if (code) { openManual(code); return; }
    if (!drive) { openInApp(list); return; }
    if (o.ask !== false) { await settlePopup(); if (gone || !groups || modalOpen) return; }
    //  (#5999) AI 계정이 없어도 «바로 연결» 칸은 간다 — 허용 화면을 사람이 직접 누르는 칸이라 AI 가 필요 없다.
    //   AI 가 맡을 칸이 섞여 있으면 그 칸은 골라 둔 채로 남기고(예약) AI 계정을 연결하면 이어서 한다.
    const noAi = counts().ai < 1;
    //  (#5999) AI 계정 길의 앱도 간다 — 그 앱 앞에 AI 로그인 차례가 서고, 로그인하면 그 AI 가 나머지를 맡는다.
    const loginOk = canLoginNow();
    //  (#6531) 계정을 차례에서 고를 연결 전용 앱도 간다 — 고르면 그 계정의 로그인 차례가 이어서 선다.
    const use = noAi ? list.filter((t) => (t.direct && !!drive.page) || ((!!t.login || !!t.askVia) && loginOk)) : list;
    if (noAi && use.length < list.length) {
      reserved = true; paintSel();
      if (!use.length) { needAi(); return; }
      if (!use.some((t) => t.login)) toast(HUB_COPY.needAiRest);   // 로그인 차례가 있으면 그 로그인 뒤에 나머지도 이어진다
    }
    if (!hl) await hlWait;
    if (gone || !groups) return;
    //  구동이 세션 없는 브라우저 칸을 못 주면(옛 셸) «바로 연결» 을 쓰지 않는다 — 종전처럼 AI 가 맡는다.
    const tiles = drive.page ? use : use.map((t) => ({ ...t, direct: false }));
    //  승인 칸은 AI 가 맡을 칸이 있을 때만 얹는다 — 승인은 AI 세션이 하는 일이라, 바로 연결만 고른 사람에게 AI 일을 얹지 않는다
    //   (그 사람의 승인은 끝내기 전의 승인 창 · 다음 AI 차례가 챙긴다 — seatFirst).
    //   로그인 차례가 먼저 서면 여기서 정하지 않는다 — 로그인 하나로 자료 정리까지 되는 워크스페이스가 있어, 로그인한 뒤 서버에 다시 묻는다(loggedIn).
    //   (#6531) 연결 전용 앱(아웃룩 · 원드라이브)만 고른 차례도 얹지 않는다 — 그 앱들은 연결 확인으로 끝나고 모으지 않는다(planWantsSeat).
    const seat = planLive() || noAi || tiles.some((t) => t.login) || !planWantsSeat(runPlan(null, tiles)) ? null : seatFor(groups.ai, hl, HEADLESS_INLINE);
    const plan = runPlan(seat, tiles);
    //  (#6324) 팝업이 받는 로그인을 큰 창이 또 묻지 않게 — 미루거나(사람이 누름) · 이어 세울 때 로그인이 안 됐으면 세우지 않는다.
    if (o.resume && plan.some((i) => i.kind === 'login' || i.kind === 'seat')) { toast(HUB_COPY.loginNotYet); return; }
    if (o.ask !== false && holdForLogin(plan, selSig(), null)) return;
    if (seat) seatTried = true;
    if (o.ask !== false) {
      const ok = await planModal(plan, seat);
      if (!ok || gone) return;
    }
    enqueue(plan, null, o.team === true);
  }

  /** 웹 — 고른 칸을 데스크톱 앱으로 넘긴다(lively://open?ws=&take=). 앱이 안 열린 것 같으면 [앱 받기] 를 한 줄로. */
  function openInApp(list: HubTile[], note: HTMLElement = selSub): void {
    const keys = takeKeys(list.map((t) => takeToken(t)).join(','));
    void api('/api/ui/me/app-gate').catch(() => null).then((g: any) => {
      const ws = typeof g?.workspace?.id === 'string' ? g.workspace.id : null;
      //  스킴은 계정 서버가 정한다(#6074) — QA 서버는 시험용 번들(lively-qa)을 연다. 못 읽으면 lively.
      const url = appOpenUrl(g?.scheme, ws, keys);
      let left = false;
      const onBlur = (): void => { left = true; };
      window.addEventListener('blur', onBlur, { once: true });
      bgUploadLeaveOnce();
      const a = document.createElement('a'); a.href = url; a.rel = 'noopener'; document.body.append(a); a.click(); a.remove();
      setTimeout(() => {
        window.removeEventListener('blur', onBlur);
        if (left || gone) return;
        const get = desktopDownloader();
        note.replaceChildren(el('span', { text: HUB_COPY.noApp + ' ' }), el('button', { class: 'cnh-link', type: 'button', text: HUB_COPY.getApp, onclick: () => get() }));
      }, 1800);
    });
  }

  /**
   * (#6324 2026-12-20 원준 «가져오기에서 로그인 한 번에 그 팝업에서 다 되게 했는데 일부 경우 그 다음 아예 모달 띄워서 첫번째가 클로드 연결을 한 번 더»)
   *  AI 카드의 팝업에서 로그인을 마쳤다 — 서버가 이 사람에게 더 필요하다고 하는 것을 같은 팝업이 잇게 정한다(hub-model.ts loginNext).
   *  상태는 지금 새로 읽는다(방금 한 로그인이 바꿨다). 못 읽으면 잇지 않는다(처음 설정 끝의 승인 창이 다시 잰다).
   */
  async function afterLogin(key: string, o: { pc: boolean; peek?: boolean }): Promise<AiLoginNext> {
    if (gone || !isLoginFlowAi(key)) return null;
    const h = await loadHl();
    if (gone || !groups) return null;
    if (h && !o.peek) hl = h;
    const row = aiList?.row(key) ?? null;
    const wantsServer = firstRun || pickedTiles().some((t) => t.login?.ai === key);
    const next = loginNext({ ai: key, pc: o.pc, central: row?.loggedIn === true, shared: row?.scope === 'shared', hl: h, inline: HEADLESS_INLINE, wantsServer });
    //  세션 로그인을 빌려 쓰지 않는 워크스페이스 — 서버 로그인 뒤에도 승인이 남는다(세 걸음). 시작할 때부터 «세 번» 이라고 말한다.
    if (next === 'central') return { kind: 'central', more: loginNext({ ai: key, pc: false, central: true, hl: h, inline: HEADLESS_INLINE, wantsServer }) === 'seat' };
    if (next !== 'seat') return null;
    const label = groups.ai.find((x) => x.icon === key)?.label || AI_BRAND[key] || key;
    return { kind: 'seat', make: (done) => headlessLoginPanel({ key, label }, () => { reloadHl(); done(); }, { plain: true }) };
  }
  /** (#6324) AI 카드의 팝업이 로그인(과 그 뒤 둘째 걸음 — 서버 로그인 · 자료 정리 승인)을 아직 받고 있나 — 숨겨 둔 팝업도 센다. */
  const loginPending = (): HTMLElement | null => aiHost.querySelector<HTMLElement>('.aiacct-login[data-chain]');   // 첫 로그인을 마친 뒤부터(ask · central · seat)
  const loginChaining = (): boolean => !!loginPending();

  /** (#6324) 팝업이 «기다리는 중» 이 아니게 될 때까지(그 칸이 둘째 걸음을 정할 때까지) 잠깐(3초까지) 기다린다. */
  async function settleAsk(): Promise<void> {
    for (let i = 0; i < 30 && aiHost.querySelector('.aiacct-login[data-chain="ask"]'); i++) { await new Promise((r) => setTimeout(r, 100)); if (gone) return; }
  }
  /** (#6324) 팝업이 로그인을 받는 중인가(첫 로그인 · 둘째 걸음). */
  const popupLogin = (): boolean => loginChaining() || !!aiList?.busy?.();
  /** (#6324) 차례를 세우기 전에 — 받는 칸이 있으면 목록을 한 번 다시 읽어(그 칸이 끝을 먼저 보게) · 둘째 걸음을 정할 때까지 잠깐 기다린다. 받는 칸이 없으면 곧바로 끝난다. */
  async function settlePopup(): Promise<void> {
    if (!loginChaining() && aiList?.busy?.()) { await aiList.reload(); if (gone) return; }
    await settleAsk();
  }
  /**
   * (#6324) 사람이 차례를 세우려는데([시키기] · 칸의 [연결]) 그 차례가 로그인 · 승인을 묻고(큰 창의 로그인 · 승인 칸), AI 카드의 팝업이 지금
   *  로그인을 받는 중이다 — 세우면 큰 창이 같은 로그인(· 승인)을 또 묻는다. 미뤄 두고(held) 그 팝업을 편 채 알린다. 팝업이 끝나면 이어서 세운다.
   *  같은 것을 다시 누르면 그대로 세운다 — 사람이 팝업을 버렸을 수 있다. true — 지금은 세우지 않았다.
   *  로그인 · 승인이 없는 차례(바로 연결 · 이미 로그인한 AI 가 맡는 앱)는 미루지 않는다.
   */
  function holdForLogin(plan: readonly PlanItem[], sig: string, tile: HubTile | null): boolean {
    //  세우는 길이면 미뤄 둔 같은 것을 걷는다 — 남겨 두면 다음 팝업 로그인 때 «다시 누름» 으로 잘못 읽는다.
    if (!plan.some((i) => i.kind === 'login' || i.kind === 'seat') || !popupLogin() || held?.sig === sig) { if (held?.sig === sig) held = null; return false; }
    const pending = loginPending();
    const key = pending?.closest<HTMLElement>('.ob-ai-item')?.dataset.ai ?? aiList?.busy?.() ?? null;
    if (!key) return false;
    held = { sig, tile };
    aiList?.show?.(key);
    (pending ?? aiHost.querySelector<HTMLElement>(`.ob-ai-item[data-ai="${key}"] .aiacct-login`))?.scrollIntoView?.({ block: 'nearest' });
    toast(HUB_COPY.loginThenGo);
    return true;
  }
  const selSig = (): string => 'sel:' + [...picked].sort().join(',');
  /** (#6324) 팝업이 끝났다 — 미뤄 둔 차례를 이어서 세운다. 그 사이 고른 것이 바뀌었으면 버린다. 로그인이 안 됐으면(팝업을 버렸다 · 실패) 세우지 않는다(resume). */
  function releaseHeld(): void {
    if (!held || popupLogin()) return;
    const h = held; held = null;
    if (h.tile) { void begin(h.tile, null, HUB_COPY.whatHelp, true); return; }
    if (h.sig === selSig() && picked.size) void selGoNow({ ask: false, resume: true });
  }

  /** 끝내기 전에 남은 자료 정리 승인(#6015). true — 지금은 끝내지 않는다. */
  async function seatFirst(before?: () => void): Promise<boolean> {
    if (!groups) return false;
    if (!hl) await hlWait;
    if (gone || !groups) return false;
    //  (#6324) 끝내려는 지금 새로 읽는다 — 이 화면에서 방금 한 로그인(서버 Claude 로그인이면 승인도 맡는다)을 옛 상태로 다시 묻지 않게.
    const fresh = await loadHl();
    if (gone || !groups) return false;
    if (fresh) hl = fresh;
    //  AI 카드의 팝업이 그 로그인 · 둘째 걸음을 아직 받고 있다 — 따로 창을 띄워 같은 것을 다시 묻지 않는다. 한 번은 그 팝업을 다시 펴
    //   남았다고 알리고(닫아 둔 채 끝내려 했을 수 있다), 그래도 끝내면 그대로 끝낸다.
    //   목록이 아직 못 본 로그인이 있을 수 있다 — 받는 칸이 있으면 한 번 다시 읽어 그 칸이 끝을 먼저 보게 한다(settle).
    if (!loginPending() && aiList?.busy?.()) { await aiList.reload(); if (gone || !groups) return false; }
    //   칸이 둘째 걸음을 묻는 중(ask)이면 그 답을 잠깐(3초까지) 기다린다 — 남은 것이 없을 수도 있다(그러면 «남았어요» 는 거짓이다).
    await settleAsk(); if (gone || !groups) return false;
    const pending = loginPending();
    if (pending) {
      if (pendingTold) return false;
      pendingTold = true;
      before?.();
      const key = pending.closest<HTMLElement>('.ob-ai-item')?.dataset.ai;
      if (key) aiList?.show?.(key);
      pending.scrollIntoView?.({ block: 'nearest' });
      toast(HUB_COPY.loginLeft);
      return true;
    }
    const seat = seatAtFinish(seatFor(groups.ai, hl, HEADLESS_INLINE), { plan: RUN.plan, canDrive: !!drive, tried: seatTried });
    if (!seat) return false;
    if (modalOpen) return true;
    before?.();
    const plan = runPlan(seat, []);
    const ok = await planModal(plan, seat);
    if (!ok || gone) return true;
    seatTried = true;
    enqueue(plan);
    return true;
  }

  /** 칸 하나를 맡긴다(손볼 것 · 상세의 [연결]) · t 가 없으면 [AI에게 부탁하기](앱을 정하지 않은 일감). */
  async function begin(t: HubTile | null, say: string | null = null, what: string = HUB_COPY.whatHelp, resume = false): Promise<void> {
    if (gone || !groups) return;
    if (t) { const asked = t; const now = allTiles().find((x) => x.key === asked.key); if (now) t = { ...now, label: asked.label }; }
    const way = connectWay(t || { kind: 'app' }, { aiOn: counts().ai, canDrive: !!drive });
    if (way === 'detail') { if (t) openDetail(t); return; }
    if (way === 'need-ai' && !(t && (t.login || t.askVia) && canLoginNow())) { needAi(); return; }
    if (t) {
      if (!resume) {
        const asked = t; await settlePopup(); if (gone || !groups) return;
        const now = allTiles().find((x) => x.key === asked.key); if (now) t = { ...now, label: asked.label };
      }
      const plan = runPlan(null, [t]);   // 로그인이 먼저인 앱이면 [로그인, 앱]
      //  (#6324) 팝업이 받는 로그인을 큰 창이 또 묻지 않게(selGoNow 와 같다).
      if (resume && plan.some((i) => i.kind === 'login' || i.kind === 'seat')) { toast(HUB_COPY.loginNotYet); return; }
      if (!resume && holdForLogin(plan, 'tile:' + t.key, t)) return;
      const item = plan[plan.length - 1]!;
      if ((item.kind === 'db' || item.kind === 'git') && (RUN.done.has(item.key) || RUN.skipped.has(item.key))) {
        RUN.plan = RUN.plan.filter((x) => x.key !== item.key);
        RUN.done.delete(item.key); RUN.skipped.delete(item.key); RUN.handed.delete(item.key); RUN.told.delete(item.key); RUN.why.delete(item.key);
        if (RUN.sent === item.key) RUN.sent = null;
      }
      enqueue(plan);
      return;
    }
    const key = '_help';
    if (starting.has(key)) return;
    starting.add(key); helpBtn.disabled = true;
    try {
      const r = await drive!.start(say, { fromWelcome: firstRun, sessionId: RUN.sessionId });
      if (gone) return;
      if (!r.ai) { needAi(); return; }
      //  다 끝난 차례의 자국은 걷는다 — 이 창은 차례 없는 연결이다(끝난 차례가 남아 있으면 끝 칸 · 닫기 판정이 그 차례를 본다).
      if (planOver()) resetPlan();
      RUN.sessionId = r.sessionId;
      if (RUN.closed === r.sessionId) RUN.closed = null;   // 닫힌 줄 알았던 세션이 말을 받았다 — 떠 있다
      help = true; chatOff = false;
      RUN.talk = true;   // 화면을 새로 세워도 이 창이 다시 선다(RUN.talk 머리말)
      //  (#5999 · 2026-12-15) 처음 맡긴 말을 기억한다 — 도우미가 닫힌 뒤 [이어서 하기] 가 이 말을 다시 보낸다. 맡긴 때는 조용함 · 멈춤 판정의 기준이다.
      RUN.say = say; RUN.what = what; RUN.own = true; RUN.said = null; RUN.seen = null; RUN.from = null; RUN.shut = null;
      if (!planLive()) RUN.sentAt = Date.now();
      RUN.restErr = ''; quietAt = 0;
      openSheet();
    } catch (e: any) {
      if (!gone) toast(`${HUB_COPY.openFail}. ${(e && e.message) || ''}`, true);
    } finally {
      starting.delete(key); helpBtn.disabled = false;
      trackQuiet();   // 맡긴 때부터 조용함을 잰다(다음 살핌을 기다리지 않는다)
    }
  }
  /* ── (#5999 · 2026-12-15) 닫힌 뒤 이어 가기 — 막다른 화면을 만들지 않는다 ── */
  /**
   * [이어서 하기] — 쉬는 도우미를 다시 불러 같은 연결을 이어 간다. 가져오기 문에 그 연결의 말을 다시 맡긴다: 차례 없는 연결은 처음 맡긴 말(RUN.say),
   *  차례 있는 연결은 지금 칸의 말 — 뒤에 이어 하기 한 줄(connectSayResume). 멈춘 세션 id 를 주면 서버가 새 세션을 연다(그 세션이 떠 있었다면 거기 넣는다).
   *  겹쳐 눌러도 · 사람이 누른 [완료] 와 겹쳐도 한 번만 맡긴다(resuming). 로그인한 AI 가 없으면 종전의 AI 연결 안내로, 맡기지 못했으면 까닭을
   *  칸에 한 줄로 남기고 쉬는 중으로 남는다(다시 누를 수 있다).
   */
  /** extra — (#6509) 이어 하기 말 끝에 붙이는 한 줄(앞 도우미가 받지 못한 [못 해요] 의 까닭 등). */
  async function resume(retryWith?: 'codex', extra?: string): Promise<void> {
    if (gone || !drive || RUN.resuming || sending || (retryWith ? !codexRetryLabel(board().cur) : !restNow())) return;
    const old = RUN.sessionId as string;
    const cur = planLive() ? RUN.plan.find((i) => !RUN.done.has(i.key) && !RUN.skipped.has(i.key)) ?? null : null;
    // 거절된 지시를 다른 AI 에 맡길 때는 오류 문구를 지시에 섞지 않는다.
    const text = retryWith && cur ? planSay(cur) : connectSayResume(cur ? planSay(cur) : RUN.say, (RUN.said ?? note)?.text) + (extra ? ' ' + extra : '');
    //  (#6509) 사람이 [이어서 하기] · [코덱스로 다시 시도] 를 눌렀다 — 앞 [못 해요] 로 새 도우미의 일을 건너뛰지 않는다(그 까닭을 실어 부를 때만 남긴다).
    if (!extra) RUN.declined = null;
    const sent = RUN.sent;
    const attempt = RUN.resuming = new Set([afterResume]);
    const current = () => RUN.resuming === attempt && RUN.sessionId === old && RUN.sent === sent;
    RUN.restErr = '';
    paintSheet(); paintQbar();
    try {
      const r = await drive.start(text, { fromWelcome: firstRun, sessionId: old, retryWith, ...(cur ? { step: stepOf(cur) } : {}) });
      if (!current()) return;
      if (!r.ai) { RUN.restErr = HUB_COPY.needAi; if (!gone) needAi(); return; }
      //  다시 부른 도우미는 새 세션이다 — 옛 세션의 늦은 [완료] 는 받은 것으로 친다(RUN.from). 같은 id 가 돌아왔으면 그 세션은 떠 있었다.
      RUN.from = old;
      RUN.sessionId = r.sessionId;
      if (RUN.closed === r.sessionId) RUN.closed = null;
      RUN.sentAt = Date.now(); RUN.seen = null; RUN.said = null; RUN.shut = null; quietAt = 0;
    } catch (e: any) {
      if (current()) RUN.restErr = HUB_COPY.restFail(String((e && e.message) || '알 수 없는 오류').slice(0, 160));
    } finally {
      if (RUN.resuming === attempt) {
        RUN.resuming = undefined;
        for (const refresh of attempt) refresh();
      }
    }
  }
  function afterResume(): void {
    if (gone) return;
    if (stood && (stood.sid !== RUN.sessionId || (!stood.term && !restNow()))) { help = false; dropRun(); }
    paint();
  }
  /**
   * 사람이 넘김의 [완료] · [못 해요] 를 눌렀는데 그 세션에 전하지 못했다(셸이 알린다 — drive.unheard). 이 화면의 연결이면 받는다:
   *  [완료] 면 사람이 단추를 한 번 더 누르지 않게 곧바로 이어 가고, [못 해요] 면 차례 없는 연결은 쉬는 중으로만 바꾸고 차례 도중이면 멈추지 않는다
   *  (#6509 restDeclined — 건너뛰고 다음 칸 · 또는 까닭을 실어 다시 부른다). 이미 새 도우미로 이어 간 연결의 늦은 알림도
   *  받은 것으로 친다(두 번 맡기지 않는다). 받지 않으면(이 화면의 연결이 아니다 · 사람이 그만뒀다) 셸이 종전 알림을 띄운다.
   */
  const takeUnheard = (sid: string, r: { done: boolean; reason?: string }): boolean => {
    if (gone || !drive || !sid) return false;
    if (RUN.from === sid) return true;
    if (RUN.sessionId !== sid || (!talkRun() && !planLive())) return false;
    if (RUN.closed !== sid) enterRest(sid);   // 말을 전하지 못했다 = 그 도우미는 멈췄다
    if (!restNow()) return false;
    if (r && r.done) void resume();
    //  (#6509) 차례 도중의 [못 해요] — 쉬는 채로 멈추지 않는다(건너뛰고 다음 칸 · 또는 까닭을 실어 다시 부른다). 차례 없는 연결은 종전대로 쉰다.
    else restDeclined();
    return true;
  };
  /** 맡겨 둔 도우미가 멈췄나 본다(서버 정비가 닫았다 · 게이트웨이가 다시 떴다) — 끝나지 않은 연결이면 창이 쉬는 중으로 바뀐다. */
  let missAt = 0; let missFor = '';
  function lookStopped(): void {
    const sid = RUN.sessionId;
    if (gone || !sid || !drive || !drive.alive || RUN.closed === sid || sending || booting || RUN.resuming) return;
    if (!talkRun() && !planLive()) return;
    let a: boolean | null = null;
    try { a = drive.alive(sid); } catch (_) { a = null; }
    if (a === true) { RUN.seen = sid; missAt = 0; return; }
    if (a !== false) {
      //  행이 아예 사라졌다(그 컴퓨터가 끊겼다 · 세션이 지워졌다) — 목록이 잠깐 빈 것과 가르려고 한참 이어질 때만 쉬는 중으로 본다.
      //   그냥 두면 끊긴 대화가 선 채 누를 것이 없다. 그 도우미가 실은 떠 있었다면 [이어서 하기] 의 말이 그 세션에 들어간다.
      let missing = false;
      try { missing = !!drive.exists && drive.exists(sid) === false; } catch (_) { missing = false; }
      if (!missing) { missAt = 0; return; }
      if (!missAt || missFor !== sid) { missAt = Date.now(); missFor = sid; return; }
      if (Date.now() - missAt < REST_GRACE_MS) return;
      enterRest(sid);
      return;
    }
    missAt = 0;
    //  방금 맡긴 세션은 아직 «떠 있다» 로 안 보일 수 있다 — 떠 있는 것을 본 적이 있거나 맡긴 지 한참일 때만 믿는다.
    if (RUN.seen !== sid && Date.now() - RUN.sentAt < REST_GRACE_MS) return;
    enterRest(sid);
  }
  /**
   * 살아 있는 내 연결 도우미를 보여 준다(2026-12-15 상민 «유저한테 도우미 세션은 없는 거임 · 가져오기 화면에서 보여야지» ·
   *  «가져오기 열 때 도우미 띄운다고? 낭비») — **새로 띄우지 않는다**. 이미 떠서 일하는 중(화면에 질문을 띄운 것 포함)이거나 이 컴퓨터의 그 세션
   *  브라우저가 사람에게 넘어와 있을 때만, 그 세션의 연결 창을 세운다(같은 세션 — 말을 다시 보내지 않는다). 이 화면이 시작하지 않은 도우미여도 같다.
   *  세우지 않는 때: 처음 설정 화면 · 차례가 살아 있다(접힌 띠가 먼저) · 이미 창이 열려 있다 · 도우미가 없다 · 쉬는 중이고 넘김도 없다 · 모른다 ·
   *  화면이 닫은 세션. 사람이 닫은 창(RUN.shut)은 같은 사정으로는 다시 세우지 않는다 — 닫은 뒤 **새로 뜬 넘김**이 있을 때,
   *  또는 화면을 새로 세웠는데(fresh) 넘김이 떠 있을 때만 다시 세운다(사람이 눌러야 할 것이 있다).
   */
  function revealHelper(sessionId: string): void {
    if (gone || !drive || !sessionId) return;
    noticeSid = sessionId;
    if (groups) lookHelper(false);
  }
  function lookHelper(fresh: boolean): void {
    if (noticeSid && groups && !gone && drive) {
      if (RUN.sessionId === noticeSid && (planLive() || RUN.talk)) {
        noticeSid = '';
        if (!curDirect() && !curHand()) openSheet();
        return;
      }
      // 옛 알림이 진행 중인 다른 연결을 바꾸면 안 된다.
      if (sheet || planLive() || RUN.talk) noticeSid = '';
    }
    if (gone || !drive || !drive.helper || onb || !groups) return;
    if (sheet || booting || sending || RUN.resuming || modalOpen || starting.size > 0 || planLive()) return;
    let h: ReturnType<NonNullable<HubDrive['helper']>> = null;
    try { h = drive.helper(noticeSid || undefined); } catch (_) { h = null; }
    const shut = RUN.shut;
    if (!h || !h.sessionId) return;
    const sid = h.sessionId;
    const hand = h.handoff === true;
    const requested = noticeSid === sid;
    if (noticeSid && !requested) { noticeSid = ''; return; }
    noticeSid = '';
    if (shut && shut.sid === sid && !hand) shut.hand = false;   // 닫은 뒤 넘김이 걷혔다 — 다음 넘김은 새 넘김이다
    if (RUN.closed === sid) return;
    if (!requested && !hand && h.busy !== true) return;
    if (!requested && shut && shut.sid === sid && (!hand || (shut.hand && !fresh))) return;
    //  세운다 — 차례 없는 연결의 창으로(끝난 차례의 자국은 걷는다). 이 화면이 맡겨 두고 창만 닫았던 세션이면 그 연결 그대로다(맡긴 말을 안다).
    //   그 밖은 이 화면이 맡긴 말이 없다(이어 하기는 앱을 정하지 않은 말로 하고, 화면이 닫아 달라고 부르지 않는다).
    if (RUN.plan.length) resetPlan();
    //   맡긴 말은 그 도우미의 마지막 지시에서 되찾는다(가져오기가 맡긴 꼴일 때만) — [이어서 하기] 가 같은 연결을 이어 간다.
    if (RUN.sessionId !== sid) { RUN.say = connectSayFrom(h.prompt); RUN.what = ''; RUN.own = false; }
    RUN.said = null;
    RUN.sessionId = sid; RUN.talk = true; RUN.seen = sid; RUN.shut = null; RUN.from = null;
    //  넘김을 남긴 채 이미 닫힌 도우미 — 쉬는 중으로 세운다(대화 없이 로그인하던 브라우저 · [이어서 하기]). [완료] 를 누르면 저절로 이어 간다.
    if (h.closed === true) RUN.closed = sid;
    RUN.restErr = ''; quietAt = 0;
    help = true; chatOff = false; sheet = 'open';
    paint();
  }
  /** 도우미의 사정을 한 번 본다 — 멈췄나 · 조용한가(닫을 때인가) · 세울 창이 있나. */
  function look(fresh = false): void {
    if (gone || !drive || !groups) return;
    void settleDeclined();   // (#6509) [못 해요] 를 받은 AI 가 말 없이 끝냈을 때의 받침(세션 목록의 쉬는 중)도 여기서 잰다
    lookStopped();
    trackQuiet();
    lookHelper(fresh);
  }
  //  셸의 알림(넘김이 뜨거나 걷혔다)은 탭 사건 안에서 온다 — 그 안에서 화면을 다시 짜지 않게 한 박자 뒤에 본다.
  let lookSoon = 0;
  const lookLater = (): void => { if (gone || lookSoon) return; lookSoon = window.setTimeout(() => { lookSoon = 0; look(); }, 0); };
  const lookTimer = drive ? window.setInterval(() => look(), HELPER_LOOK_MS) : 0;
  let offWatch: (() => void) | null = null;
  let offUnheard: (() => void) | null = null;
  try { offWatch = drive && drive.watch ? drive.watch(lookLater) : null; } catch (_) { offWatch = null; }
  try { offUnheard = drive && drive.unheard ? drive.unheard(takeUnheard) : null; } catch (_) { offUnheard = null; }

  //  [AI에게 부탁하기] — 앱 안이면 이 화면의 창에서, 웹이면 종전대로 리브 세션으로(로그인한 AI 가 없으면 쓰는 AI 에서 하기).
  const helpElsewhere = async (): Promise<void> => {
    if (helpBtn.disabled) return;
    helpBtn.disabled = true;
    try {
      const r = await openConnectSession();
      if (gone) return;
      if (r.ai) { location.hash = r.href; return; }
      ownAi.innerHTML = ownAiStepsHtml();
      wireOwnAiSteps(ownAi);
      ownAi.hidden = false;
      try { ownAi.scrollIntoView({ block: 'nearest' }); } catch (_) { /* 비치명 */ }
    } catch (e: any) {
      if (!gone) toast(`${HUB_COPY.openFail}. ${(e && e.message) || ''}`, true);
    } finally { helpBtn.disabled = false; }
  };
  helpBtn.onclick = () => { askFind(); };

  /* ── (#6584) 팀 랜딩 온보딩 — lvly.io/team 으로 가입한 워크스페이스의 처음 설정 ── */
  /**
   * 그 차례에서 AI 로그인은 하나면 된다 — 하나가 끝나면 남은 로그인 칸을 건너뛰고, 전부 건너뛰었으면(구독이 없다) AI 팀원 칸을 건너뛴다(까닭은 왼쪽 리브 칸에 선다).
   *  팀 랜딩 차례가 아니면(AI 팀원 칸이 없으면) 아무것도 하지 않는다 — 판정은 hub-model.ts teamLandingSkips.
   */
  function syncTeamLanding(): void {
    if (RUN.done.has(teamRedo) || RUN.skipped.has(teamRedo)) teamRedo = '';
    const r = teamLandingSkips(RUN.plan, RUN.done, RUN.skipped, teamRedo);
    if (!r.skip.length) return;
    for (const k of r.skip) RUN.skipped.add(k);
  }
  /**
   * 처음 설정으로 열린 가져오기 창에서 한 번 — 서버가 «이 워크스페이스는 팀 랜딩 온보딩 대상이고 이 사람이 돌 수 있다» 고 답하면
   *  «AI 로그인 → 슬랙 연결 → 슬랙 AI 팀원» 차례를 세운다. 그 밖(대상 아님 · 관리자 아님 · 끝남 · 못 읽음 · 옛 서버)에는 아무 일도 없다 — 화면은 종전 그대로다.
   *  도우미에게 맡길 길이 있는 데스크톱 앱에서만이다(웹에는 맡길 도우미가 없다). 이미 도는 차례가 있으면(되살린 차례 · 웹에서 넘어온 칸) 끼어들지 않는다.
   */
  let teamLandingAsked = false;
  /** 앱이 켜질 때 셸이 씌운 덮개를 걷는다(web/v2/team-boot.ts) — 온보딩 창이 섰거나 세울 차례가 없을 때. */
  function teamBootOff(): void { document.body.classList.remove('team-boot'); }
  async function teamLandingStart(): Promise<void> {
    if (teamLandingAsked || gone || !drive || !onb || !firstRun || planLive() || teamNeedsAi()) return;   // AI 계정 없이 끝난 화면에 있으면 차례를 다시 세우지 않는다(#6894 1번)
    teamLandingAsked = true;
    if (drive.personalWeb) { await checkPersonal(true); return; }
    let view: unknown = null;
    //  (#6783 · 원준 2026-12-25 «온보딩 도중에 새로고침하니까 여전히 가져오기로 빠지는데») 서버가 잠깐 늦거나 실패한 것과 «대상이 아님» 은 다르다 — 팀 온보딩으로 온 사람이면 읽힐 때까지
    //   다시 묻는다. AI 계정이나 앱을 못 읽은 채 차례를 세우면 그 칸이 빠지므로 그것도 다시 읽는다. 옛 서버(404)와 그 밖의 사람은 종전 화면 그대로다.
    //  (원준 QA 2026-12-28 «갑자기 뜬금없이 이 화면 나와») 서버도 계정 서버에 물어서 안다. 그 답을 못 받았으면 null · unknown 으로 오고, 그때도 읽힐 때까지 다시 묻는다.
    const mark = (state.me as { team_first_run?: unknown } | null | undefined)?.team_first_run; const mine = mark === true || mark === null;
    for (let n = 0; ; n++) {
      let read = false; let unsure = false;
      try { view = await api('/api/ui/me/team-onboarding'); unsure = (view as { unknown?: unknown } | null)?.unknown === true; read = !unsure; } catch (e) { if ((e as { status?: unknown } | null)?.status === 404) return; }
      if (gone || !groups || planLive() || modalOpen) return;
      if (read && (!mine || [...groups.ai, ...groups.apps].every((t) => t.key !== 'ai:_' && t.key !== 'app:_'))) break;
      if (!(mine || unsure) || n >= TEAM_ASK_WAITS.length) return;
      await new Promise((r) => setTimeout(r, TEAM_ASK_WAITS[n]));
      if (gone) return;
      if (read) await reloadTiles();
    }
    const slack = groups.apps.find((t) => t.key === 'app:slack') ?? null;
    const ai = groups.ai.map((t) => (aiList?.row(t.icon)?.loggedIn === true ? { ...t, central: true } : t));
    if ((view as { on?: boolean } | null)?.on !== true) {
      await checkPersonal(true);
      if (personalMode || gone) return;
    }
    const plan = teamLandingPlan(view, ai, slack, { directOk: !!drive.page });
    if (plan.length) { enqueue(plan); return; }
    //  (#6783) 리브는 들어왔는데 끝 흐름을 마치지 않은 채 차례가 없어졌다(다른 컴퓨터 · 하루 넘게 지남) — 남은 장부터 이어 보인다.
    const end = teamEndPlan(view, !!teamEndSpot());
    if (!end.length) return;
    resetPlan(); RUN.plan = end; RUN.done.add(TEAM_AGENT_ITEM_KEY);   // 끝난 칸으로 세운다 — 맡기지 않는다(서버는 이미 끝났다)
    help = false; sheet = 'open'; paint();
  }
  /** AI 팀원 칸 — 도우미가 끝을 알렸다. 서버의 온보딩 상태가 끝남이면 그 칸을 끝내고, 아니면 그대로 둔다(사람이 [건너뛰기] 로 넘길 수 있다). */
  /** 리브 칸을 서버가 마무리한다 — 끝났으면 true. 이 기기에서 앱 추가를 누른 사람(teamAcked)과 가입하면서 추가한 사람(slack_app.signup)만이다. 못 마친 까닭은 가리지 않는다(AI 가 이어 받는다). */
  async function teamFinishDirect(): Promise<boolean> {
    try {
      const view: any = await api('/api/ui/me/team-onboarding');
      if (!view || view.on !== true) return false;
      if (view.done === true) return true;
      if (!(teamAcked() || view.slack_app?.signup === true) || view.can_run !== true || view.slack_app?.installed !== true) return false;
      const r: any = await api('/api/ui/org/team-onboarding/run', { method: 'POST', body: JSON.stringify({ external_ack: true }) });
      return !!r && r.done === true;
    } catch (_) { return false; }
  }
  async function teamAgentCheck(it: PlanItem): Promise<void> {
    let view: any = null;
    try { view = await api('/api/ui/me/team-onboarding'); } catch (_) { return; }
    if (gone || curItem() !== it || RUN.done.has(it.key) || RUN.skipped.has(it.key)) return;
    if (!view || view.on !== true || view.done !== true) return;
    RUN.done.add(it.key);
    okToast(HUB_COPY.teamAgentDone);
    void advance();
  }

  /** 처음 그릴 때 한 번 — 연 주소의 칸 · 팀이 이어 둔 앱 · 웹에서 넘어온 칸. */
  let shown = false;
  function firstShow(): void {
    if (!groups) return;
    shown = true;
    if (firstRun) opts.onFirstRun?.();
    aiAtLoad = hubCounts(groups).ai > 0;
    //  처음 온 사람이 AI 도 없이 왔는데 이미 이어진 앱 — 팀이 이어 둔 것이다(초대받은 사람). 이 화면에서 새로 이은 것은 내 것이다.
    if (firstRun && !aiAtLoad) teamKeys = new Set(groups.apps.filter((t) => t.linked || t.tone === 'on').map((t) => t.key));
    const p = hubPane(wantPane, groups);
    detail = p && p !== PANE_AI ? p : null;
    //  (#5999) 그리기 전에 한 번 — 맡겨 둔 도우미가 그새 멈췄으면 끊긴 대화창 대신 곧바로 쉬는 창으로 세운다.
    lookStopped();
    paint();
    //  (#5999) 살아 있는 도우미가 일하거나 사람을 기다리면 그 창을 세운다(화면을 새로 세웠다 — 닫아 둔 창도 넘김이 떠 있으면 다시 선다).
    look(true);
    if (p === PANE_AI) { try { secAi.scrollIntoView({ block: 'start' }); } catch (_) { /* 비치명 */ } }
    //  웹에서 넘어온 칸 — 고른 채로 세우고 곧바로 시작한다(웹에서 이미 [앱에서 가져오기] 로 정했다 — 창을 다시 묻지 않는다).
    if (pendingTake.length) {
      const want = new Set(pendingTake); pendingTake = [];
      //  (#6531) 연결 전용 앱(아웃룩 · 원드라이브)도 다른 칸처럼 곧바로 차례에 오른다 — 계정을 골라야 하면 그 앱의 차례에서 묻는다.
      for (const t of runTiles()) if (want.has(takeToken(t)) && pickable(t)) picked.add(t.key);
      paintTiles(); paintSel();
      if (picked.size) void selGoNow({ ask: false });
    }
    //  (#6584) 팀 랜딩 온보딩 대상이면 처음 설정의 차례를 스스로 세운다 — 대상이 아니면 아무 일도 없다(teamLandingStart 머리말).
    if ((drive || opts.onWebPersonal) && !(onb && firstRun)) void checkPersonal(!!opts.personalManage, !!opts.personalManage);
    if (onb && firstRun && drive && !picked.size) void teamLandingStart().finally(() => { if (!planLive() || !guided()) teamBootOff(); });
    else teamBootOff();
  }
  /** 자료 정리 자리 — 늦게 와도 된다. 차례를 정할 때(selGoNow · seatFirst)만 기다린다. */
  let hlWait: Promise<HlState | null> = Promise.resolve(null);
  function reloadHl(): void {
    const reading = loadHl().then((h) => {
      if (gone || hlWait !== reading) return hl;
      hl = h;
      aiList?.updateUsage();
      if (HUB_LAST && HUB_LAST.who === hubWho()) HUB_LAST.hl = h;
      if (groups) { decorateAi(); if (planLive()) void advance(); }
      return h;
    });
    hlWait = reading;
  }

  /** 칸 상태만 다시 읽는다(AI 목록 · 열린 상세 · 세션은 건드리지 않는다). 처음 그리기는 칸 목록만 기다린다 —
   *  처음 설정 진행(올린 수)과 자동 폴더 · 자료 정리 자리는 따로 읽어 오는 대로 채운다(#6065 로딩). */
  let reloading = false; let again = false;
  async function reloadTiles(): Promise<void> {
    if (gone) return;
    if (reloading) { again = true; return; }
    reloading = true;
    try {
      // 이전 판 가입을 새로 열었을 때도 로그인은 이어 가되, 채널을 대신 고르던 도우미는 재개하지 않는다.
      if (!shown && personalRun() && RUN.plan.some(it => it.via)) {
        const status = await personalRequest('status').catch(() => null);
        if (gone) return;
        if (!status?.on || status.channelStep) {
          RUN.plan = RUN.plan.filter(it => it.kind === 'login' || it.kind === 'seat');
          if (!RUN.plan.length || planOver()) { resetHubRun(); sheet=null; }
        }
      }
      reloadHl();
      const r = await loadAll(!!drive?.page);
      if (gone) return;
      const hadAi = groups ? hubCounts(groups).ai : 0;
      groups = r.groups;
      aiList?.updateUsage();
      HUB_LAST = { who: hubWho(), groups: r.groups, hl };
      if (!shown) firstShow();
      else { paintWelcome(); paintAttn(); paintAiHead(); paintFiles(); paintTiles(); paintSel(); paintSheet(); paintQbar(); decorateAi(); syncPoll(); }
      if (drive?.personalWeb && !planLive()) {
        void personal.resumeLogin(provider => !gone && !planLive() && !!groups?.ai.some(t =>
          t.icon === (provider === 'chatgpt' ? 'codex' : 'claude') && t.central === true));
      }
      //  예약해 둔 칸 — AI 가 막 연결됐으면 이어서 시작한다.
      //   (#6324) AI 카드의 팝업이 로그인 뒤 둘째 걸음(서버 로그인 · 승인)을 받는 중이면 그 걸음이 끝날 때까지 기다린다 — 끝나기 전에 시작하면
      //   그 차례가 같은 로그인을 큰 창에서 또 묻는다. 끝나면 팝업이 목록을 다시 읽게 해 여기로 다시 온다.
      if (reserved && picked.size && hubCounts(groups).ai >= 1 && (hadAi < 1 || reservedHeld)) {
        //  목록보다 이 화면이 먼저 «연결됨» 을 봤을 수 있다 — 받는 칸이 있으면 목록을 한 번 다시 읽어 그 칸이 끝을 먼저 보게 한다(settle).
        if (!loginChaining() && aiList?.busy?.()) { await aiList.reload(); if (gone) return; }
        reservedHeld = loginChaining();
        if (!reservedHeld) { held = null; void selGoNow({ ask: false }); }
      }
      releaseHeld();   // (#6324) 팝업이 끝났으면 미뤄 둔 차례를 이어서 세운다
      if (planLive()) void advance();
      //  (#6505) 차례가 끝난 뒤에도 건너뛴 칸이 연결되면(도우미가 마저 끝냈다) «완료» 로 고친다 — 다시 읽을 때마다(창으로 돌아옴 등).
      else if (teamAiCame(doneTiles())) void advance();
      else if (RUN.plan.length && promoteSkipped(doneTiles())) { paintSheet(); paintQbar(); }
      void checkClaudeCollection();
      //  (#5999) 주소로 온 로그인 — 방금 새로 읽은 상태로 연다.
      for (const f of flowPending.splice(0)) void openFlow(f);
      openNextLogin();
    } finally {
      reloading = false;
      if (again) { again = false; void reloadTiles(); }
    }
  }

  //  (#6173) 브라우저에서 로그인하다 앱으로 돌아오면 — 로그인 칸이 아직 사람을 기다리면(대개 둘째 로그인) 그 칸을 밝힌다.
  //  (#6237) 중앙 로그인 자리면 AI 줄도 다시 읽는다 — 브라우저에서 로그인을 마치고 돌아온 사람의 띠가 곧바로 «마쳤어요» 로 바뀌게.
  const onFocus = (): void => { void reloadTiles(); if ((login || curLogin()) && aiList) void aiList.reload(); if (!lspotDismissed) spotLogin(); };
  const onPageShow = (ev: PageTransitionEvent): void => { if (ev.persisted) onFocus(); };
  window.addEventListener('focus', onFocus);
  if (drive?.personalWeb) window.addEventListener('pageshow', onPageShow);

  /* ── 처음 설정 끝내기 — [나중에 할게요] · [홈으로] 둘 다 곧바로 홈으로 간다(영상은 띄우지 않는다 · 원준 2026-12-14) ── */
  let finishing = false;
  /** team — 팀 흐름의 끝에서 왔다(teamHome): 축하 창을 건너뛰고, 물을 것이 있으면 그 전에 이것을 불러 끝 화면을 걷는다. */
  async function finish(later: boolean, team?: () => void): Promise<void> {
    if (finishing) return;
    finishing = true;
    try { await finishOnce(later, team); } finally { finishing = false; }
  }
  async function finishOnce(later: boolean, team?: () => void): Promise<void> {
    if (busy) return;
    if (later) {
      const ok = await confirmDialog({ title: HUB_COPY.laterT, lines: [HUB_COPY.laterL1, HUB_COPY.laterL2], confirmText: HUB_COPY.laterGo, cancelText: HUB_COPY.laterBack, primary: 'cancel' });
      if (!ok || gone) return;
    }
    //  팀 차례의 끝 화면이 이미 AI 계정을 연결해 달라고 했고 사람이 [닫기] 를 골랐다 — 같은 것을 창으로 또 묻지 않는다(#6894 1번).
    if (!later && groups && hubCounts(groups).ai === 0 && !(team && teamNeedsAi())) {
      team?.();
      const ok = await confirmDialog({ title: HUB_COPY.noAiTitle, lines: [...HUB_COPY.noAiLines], confirmText: HUB_COPY.home, cancelText: 'AI 계정 연결하기' });
      if (!ok) { needAi(); return; }
    }
    if (!later && await seatFirst(team)) return;
    if (!later && !team) { await celebrate(); if (gone) return; }
    busy = true; wBtn.disabled = true; wBtn.textContent = HUB_COPY.starting;
    try {
      await markSetupDone();
      firstRun = false;
      opts.onFirstRun?.();
      //  가져오는 중인 차례는 그대로 둔다 — 처음 설정이 끝나도 가져오기는 이어진다(맨 위 한 줄이 남는다).
      opts.onDone?.();
      location.hash = '#/';
    } catch (e: any) {
      toast(`연결을 마무리하지 못했어요. ${(e && e.message) || ''} 잠시 뒤 다시 눌러 주세요.`, true);
    } finally {
      busy = false; wBtn.disabled = false;
      if (!gone) paintWelcome();
    }
  }
  wBtn.onclick = () => { void finish(wBtn.dataset.kind !== 'home'); };

  /** 처음 설정을 마친 사람에게 한 번 — 축하 창. [닫기](또는 Esc · 바깥 누르기)를 누르면 돌아간다. */
  function celebrate(): Promise<void> {
    return new Promise((done) => {
      const ic = el('span', { class: 'cnh-celeb-ic', 'aria-hidden': 'true' }) as HTMLElement;
      ic.innerHTML = CHECK_SVG;
      const go = el('button', { class: 'btn btn-primary cnh-celeb-go', type: 'button', text: HUB_COPY.celebGo }) as HTMLButtonElement;
      const confetti = el('div', { class: 'cnh-celeb-bits', 'aria-hidden': 'true' },
        ...Array.from({ length: 14 }, (_, i) => el('i', { style: `--i:${i}` }))) as HTMLElement;
      const card = el('div', { class: 'cnh-celeb-card', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'cnh-celeb-t' },
        confetti, ic,
        el('h2', { class: 'cnh-celeb-t', id: 'cnh-celeb-t', text: HUB_COPY.celebT }),
        el('p', { class: 'cnh-celeb-s', text: HUB_COPY.celebS }),
        el('p', { class: 'cnh-celeb-s', text: HUB_COPY.celebS2 }),
        go) as HTMLElement;
      const wrap = el('div', { class: 'cnh-celeb' }, card) as HTMLElement;
      let shut = false;
      const close = (): void => {
        if (shut) return; shut = true;
        document.removeEventListener('keydown', onKey, true);
        wrap.remove();
        done();
      };
      const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape' || (e.key === 'Enter' && document.activeElement === go)) { e.preventDefault(); e.stopPropagation(); close(); } };
      wrap.addEventListener('click', (e) => { if (e.target === wrap) close(); });
      go.onclick = close;
      document.addEventListener('keydown', onKey, true);
      document.body.append(wrap);
      go.focus();
    });
  }

  const offUpload = hubUploadOnChange(() => { if (!gone && groups) { paintFiles(); paintWelcome(); } });
  const offFiles = bgUploadOnChange(() => { if (!gone && groups) { paintFiles(); paintWelcome(); } });
  const offFolders = folders ? folders.onChange(() => { void reloadFolders(); }) : null;

  //  다시 열면 지난번 칸을 곧바로 그린다(같은 사람 · 평소 주소 · 처음 설정을 끝낸 사람 · 웹에서 넘어온 칸이 없을 때). 새로 읽으면 바뀐다.
  //  처음 설정이 남은 사람은 «처음 왔을 때 AI 가 있었나 · 팀이 이어 둔 앱» 을 지난 값으로 정하면 안 된다 — 늘 새로 읽고 그린다.
  RUN.resuming?.add(afterResume);
  if (!onb && !firstRun && !pendingTake.length && HUB_LAST && HUB_LAST.who === hubWho()) { groups = HUB_LAST.groups; hl = HUB_LAST.hl; firstShow(); }
  void hubUploadLoad().catch(() => null).then(() => { if (!gone && groups) { paintFiles(); paintWelcome(); } });
  void reloadFolders();
  void reloadTiles();
  return {
    select,
    showLogin, centralLogin, revealHelper,
    alive: () => !gone && root.isConnected,
    firstRun: () => !gone && firstRun && !!groups,
    destroy(): void {
      if (gone) return; gone = true;
      document.body.classList.remove('cnh-cover');
      shownWatch?.stop(); doneWait = null;   // (#6324)
      //  (#6518) 화면을 내린다(다른 화면으로 감) — 돌아오면 차례는 접힌 띠로 선다(마운트 머리). 그 사이 페이지가 새로 실려도 같은 모양이게 적는다.
      if (drive) { runView = sheet ? 'mini' : null; saveRun(); }
      RUN.resuming?.delete(afterResume);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('pageshow', onPageShow);
      offUpload(); offFiles(); offFolders?.(); window.removeEventListener('resize', placeCoach); unspotLogin();
      if (poll) { window.clearInterval(poll); poll = 0; }
      if (nowTick) { window.clearInterval(nowTick); nowTick = undefined; }
      if (teamPctTick) { window.clearInterval(teamPctTick); teamPctTick = undefined; }
      if (closeTimer) { window.clearTimeout(closeTimer); closeTimer = 0; }
      if (quietTimer) { window.clearTimeout(quietTimer); quietTimer = 0; }
      if (lookTimer) window.clearInterval(lookTimer);
      if (lookSoon) { window.clearTimeout(lookSoon); lookSoon = 0; }
      try { offWatch?.(); } catch (_) { /* 비치명 */ }
      try { offUnheard?.(); } catch (_) { /* 비치명 */ }
      dropRun();
      try { seatP?.stop(); } catch (_) { /* 비치명 */ }
      //  (#5999) 허용 화면 탭도 닫는다 — 남기면 주소(일회용 state 포함)가 탭 기억에 남는다. 돌아오면 새 화면이 같은 주소로 다시 세운다.
      dropPage();
      aiList?.destroy(); folderDialog?.remove();
    },
  };
}
