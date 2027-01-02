// 라이블리 데스크톱 — Electron 메인 프로세스 (#1541 T2).
//
// ⚠ **이 파일에만 Electron API 를 쓴다.** 판단이 있는 코드(CLI 탐색·구동·진행 리듀스·메뉴 모델·argv 조립)는
//  전부 옆 순수 모듈에 있고 desktop-core.test.mjs 가 덮는다. Electron 을 띄우는 검증은 CI 에서 못 하니,
//  여기 로직이 늘어나면 그만큼 검증 사각지대가 늘어난다 — 여긴 **배선만** 한다.
//
// 설계 축 셋:
//  ① 앱은 CLI 의 리모컨이다 — 설치·로그인·노드 로직을 재구현하지 않는다(#864 설치 로직 단일화).
//  ② **상시성의 주체는 앱이 아니라 OS 데몬**이다(launchd·systemd·작업 스케줄러). 앱을 꺼도 노드는 산다.
//     그래서 창을 닫아도 앱이 안 죽고(트레이 상주), 앱을 종료해도 노드는 그대로다.
//  ③ 렌더러는 신뢰하지 않는다 — contextIsolation·sandbox 켜고, argv 는 메인이 만든다(ipc-contract).
//  ④ **화면은 웹 UI 그대로다**(web-shell.mjs) — 로그인돼 있으면 창에 게이트웨이의 /ui/ 를 싣는다.
//     앱에 화면 코드를 한 벌 더 두지 않는다(웹이 곧 앱).
//  ⑤ **창은 하나다**(#5965 2026-12-07 결정) — 로그인된 사람은 워크스페이스 창만 본다. 종전의 설치 창(마법사)은 없앴다:
//     · 로그인 안 된 사람만 로그인 창(renderer/)을 본다 — 온보딩 창과 같은 모양이고, 단추 하나([로그인하기])와 맨 아래 작은 링크([회사 서버 주소로 연결])가 있다.
//     · 이 컴퓨터 설정(설치·노드·점검)은 워크스페이스 화면의 설정 칸이 `livelyDesktop.computer` 다리로 한다(computer-bridge.mjs).
//     · 가입 · 초대 · 비밀번호는 브라우저의 웹이 한다. 앱은 그 로그인을 넘겨받는다(lively://open?…&code=… → app-first.exchangeCode).
import { app, BrowserWindow, Tray, powerMonitor, powerSaveBlocker, Menu, nativeImage, nativeTheme, shell, ipcMain, dialog, screen, session, clipboard, Notification, webContents, safeStorage, autoUpdater as nativeAutoUpdater } from "electron";
import { existsSync, readFileSync, writeFileSync, appendFileSync, mkdirSync, readdirSync, rmSync, renameSync, realpathSync, statSync, watch as fsWatch } from "node:fs";
import { spawnSync, spawn, execFile } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir, hostname } from "node:os";
import { randomBytes, createHash } from "node:crypto";
import { locateCli, cliMissingHelp, cliLaunchSpec } from "./cli-locate.mjs";
import { runBootstrap, bootstrapPreview, bootstrapManualHint } from "./bootstrap.mjs";
import { runCli, cliContractVerdict } from "./cli-runner.mjs";
import { preparedBanner, stayBanner } from "./guest-bridge.mjs";
import { createQuitter } from "./guest-quit.mjs";   // #6922 작업이 도는 동안 앱을 끝내면(판단 · 순서는 거기)
import { createGuestApp } from "./guest-app.mjs";   // #6707 이 컴퓨터의 격리 실행(판단 · 순서는 거기, 여기는 창과 쿠키만 넘긴다)
import { trayMenuModel } from "./tray-menu.mjs";
import { createPasskeyChooser, siteHome } from "./browser-auth.mjs";
import { contextMenuModel, runContextMenuAction } from "./context-menu.mjs";
import { IPC, IPC_WEB, RUN_KINDS, INTERNAL_KINDS, argvFor, cloudUrl, DEFAULT_CLOUD_URL } from "./ipc-contract.mjs";
import { deviceStart, devicePoll, deviceLabel, fetchProfile, normGateway, DESKTOP_ACCOUNT_PURPOSE } from "./device-login.mjs";
import { createServer as createHttpServer } from "node:http";
import { browserLogin } from "./browser-login.mjs";   // #6004 [브라우저에서 로그인] — 브라우저에 된 로그인을 넘겨받는다(코드 · 승인 단추 없음)
import { exchangeCode, grantToken, sessionCookieExpiry, ACCOUNT_COOKIE } from "./app-first.mjs";   // #5965 계정 서버의 앱 창구 — 로그인 넘겨받기 · 워크스페이스 토큰 받기
import { upgradeRoute, exchangeGatewayCode, probeGatewayLogin, sameMember, sessionBind, bindMatches, upgradeErrorText, GATEWAY_LOGIN_PATH, GATEWAY_SESSION_COOKIE } from "./gateway-login.mjs";   // #6238 토큰으로 열린 창을 사람 로그인으로
import { parseDeepLink, deepLinkFromArgv, DEEP_LINK_SCHEME, externalLinkUrl, openLinkPlan, accountSwitchPlan, sameAccount, takeHash, TAKE_TTL_MS } from "./deep-link.mjs";    // #5965 lively:// — 웹의 «앱에서 열기»
import { detectHarnesses, HARNESS_ORDER } from "./harness-detect.mjs";
import { AI_LOGIN_LOCAL, parseAiLoginArg, findHarnessBin, runLocalAiLogin, uploadAiLogin, toolsWith, LOGIN_URL_ORIGIN, aiLoginFlow, createAiLoginSlot, sameLoginTarget } from "./ai-login-local.mjs";   // #6015 이 컴퓨터에서 받는 AI 로그인(ChatGPT 를 기기 코드 없이)
import { AI_TOOL_ON_CONNECT, parseAiToolArg, ensureAiTool } from "./ai-login-local.mjs";   // #6220 가져오기의 [연결] 이 그 AI 도구를 깐다(Claude Code)
import { AI_LOGIN_PC, PC_LOGIN_POKE, parseAiPcLoginArg, aiPcLoginFlow, runPcAiLogin, pcLoginStatus, signOutPcAi } from "./ai-login-local.mjs";
import { gatewayAdvice } from "./gateway-input.mjs";
import { appReady, signedInOf, windowSyncPlan, SIGNIN_TOP, SIGNIN_OPENING_MS, startupLogin, nodeStateOf, webUiUrl, webOrigin, shownUrl, openTargetFor, loginBouncePlan, workspaceDriftFrom, startupWindow, startedHiddenFrom, AUTOLAUNCH_ARGS, isTokenRejection, tokenWatchFilter, webBootPayload, APP_WINDOW_DEFAULT, APP_WINDOW_MIN, frameOptions, framelessOn, titlebarOverlayPatch, nextAfterSetup, createHashNav } from "./web-shell.mjs";
import {
  computerStateOf, computerLinkView, nodeRegistrationParts, harnessWiredFrom, aiToolWireConfirmSpec, parseSetupTools, parseAutolaunch, setupTargetOf, setupRows, setupConfirmSpec, autoToolConfirmSpec, autoToolFailSpec, setupFailLogLine, kitUpdateConfirmSpec, nodeStartConfirmSpec,
  cliPromptSpec, promptFallback, progressOfCliEvent, progressOfRow, progressOfLog, progressOfError, logTailOf, setupResultOf, repairSetupKit, doctorReport, kitUpdateReport, updateCheckStatus,
  computerHandler, computerSenderOk, accountSwitchConfirmSpec, openSettingsPlan, SETTINGS_COMPUTER, COMPUTER_BUSY, aiToolInstallConfirmSpec,
} from "./computer-bridge.mjs";   // #5965 «창은 하나» — 워크스페이스 화면의 «이 컴퓨터 설정» 다리(판단은 거기, 여기는 배선)
import { reportInstalled } from "./install-report.mjs";
import { asklessFor, createAutoTool, firstRunRows, quietGuestOk } from "./auto-tool.mjs";   // #6015 새 PC 에서 라이블리 도구 설치를 먼저 권한다(판단 · 순서는 거기)
import { pcLinkLive, cliLoginPlan, runCliLoginSync, cliLoginNote, cliLoginTo } from "./cli-login.mjs";   // #6535 이 PC 의 라이블리 도구 로그인은 앱의 로그인을 따른다(판단 · 순서는 거기)
import { AI_SURFACE_HEADER, surfaceMarkTarget, learnedHostOf, BROWSER_SURFACE_VERSION, BROWSER_SURFACE_PARTITION, WEBVIEW_FORCED_PREFS, WEBVIEW_DROPPED_PREFS, OCCLUDED_WINDOW_SWITCH, surfaceNavTarget, surfaceWindowOpenTarget, surfaceTabRequest, surfacePopupWindowSpec, surfacePopupWebPreferences, createOpenLedger, surfacePopupTitle, restoreSurfacePopupOwner, webviewAttachDecision, surfacePermissionAllowed, focusKeepRequest, createFocusKeeper, SURFACE_DIALOG_CANCEL_EVENT, installDialogInterceptor, createDialogBroker } from "./browser-surface.mjs";
import { EXTENSIONS_DIRNAME, INSTALLED_FILE, RULESET_SHIM_PAGE, RULESET_SHIM_HTML, enableRulesetsScript, manifestRulesets, parseInstalled, serializeInstalled, crxZipOffset, readZipEntries, readZipEntryData, safeExtensionId } from "./browser-extensions.mjs";
import { TRAY_ICON_1X, TRAY_ICON_2X } from "./tray-icon.mjs";
import { VAULT_KEY_FILE, createVaultKeys, fillUrlDecision, askDialogSpec, elementCheckSource, keychainSwitchFor } from "./vault-device.mjs";   // #5918 암호 관리 — 이 컴퓨터의 열쇠
import {
  VAULT_LOCAL_FILE, normalizeHosts, createLocalVault, localFillFor, normalizeSaveInput, siteOfTabUrl, metaOf, localMetaMessage, whereText, loosens, POLICY_LABEL, AI_POLICIES, LocalInputError,
} from "./vault-local.mjs";   // #5918 암호 관리 — 이 컴퓨터에만 두는 개인 로그인
import { normalizeSeen, decide as autosaveDecide, createLoginWatch, existingFor, hostsToSave, mergeInto } from "./vault-autosave.mjs";
import { saveWindowHeight } from "./vault-save-fit.mjs";
import { createIconBook, defaultTitle, loadIcon, safeIcon, siteView } from "./vault-site.mjs";   // #6567 저장 창의 사이트 이름 · 로고
import { createPairDesk } from "./vault-pair-desk.mjs";   // #5918 다른 컴퓨터 승인 · 믿는 컴퓨터끼리의 동기화
import { PAIR_TTL_MS, PairError } from "./vault-pair.mjs";   // #5918 사람이 직접 로그인하면 «저장할까요?»
import { shouldCheckForUpdates, updateFailureNote, updateStatusNote, updateReadyNote, updateCheckDelayMs, shouldAutoApplyUpdate, downloadProgressNote, webUpdateState, updateApplyReady, updateStagingNote, updateNotStagedNote, macUpdateHandoffAction, AUTO_APPLY_DELAY_MS, PROGRESS_NOTE_MIN_MS, UPDATE_OPT_OUT_ENV } from "./update-policy.mjs";
import { normalizeBounds, pickBounds } from "./window-bounds.mjs";
import { createServerLate } from "./server-late.mjs";   // #6707 — 서버가 글자만으로 돌려준 오류 화면을 스스로 다시 연다
import { hideWindow } from "./window-hide.mjs";   // #5791 — 전체화면이면 풀고 숨긴다(안 풀고 숨기면 까만 Space 가 남는다)
import { resolveLogPath, tailText } from "./log-view.mjs";
import { STALE_QUERY_PS, parseStaleQuery, pickStaleInstalls, staleCleanupPs, staleInstallNote } from "./win-stale-install.mjs";
import { CHANNEL, isProdChannel, channelHomeEnv, homeBoundElsewhere, channelTitle, channelTrayItems, channelNodeBlock } from "./channel.mjs";   // #6074 빌드 채널 — 운영 앱 옆에 깔리는 시험용 번들
import { NOTIFY_DEFAULTS, snapshotSessions, diffSessions, planBanners, bannerFor, pickPersonEvents, planPersonBanners, rememberSeen, streamEvent, parseSse, reconnectDelay, stableStream, SEEN_MAX, keepBanner, wsLabelOf, clickTarget, bannerHome, shouldFollowGateway, sessionHash, personLink, streamUrl, READ_WEB_WORKSPACE_JS } from "./notify.mjs";
import { enrichPathFromLoginShell } from "./login-path.mjs";
import { workspaceEnterRequest, workspaceExchange, accountHomeNavigation, accountLoginNavigation, pickWorkspace, parseLastWorkspace } from "./account-workspace.mjs";
import { AUTO_FOLDERS_FILENAME, wsKeyOf, foldersOf, registeredFolder, addFolder, removeFolder, watchPlan, loadFoldersFile, saveFoldersFile, scanFolder, readFolderFile, changeMatters } from "./auto-folders.mjs";   // #6065 자동으로 가져올 폴더
import { execFileSync } from "node:child_process";

const HERE = dirname(fileURLToPath(import.meta.url));
/** 이 앱의 식별자(Windows AppUserModelID) — 채널이 정한다(#6074). 운영 번들은 종전 값(package.json build.appId), 시험용 번들은 그 빌드의 appId 다. */
const APP_ID = CHANNEL.appId;
// 운영 아닌 채널(시험용 번들 #6074)은 이 계정의 진짜 ~/.lively 가 **다른 서버(운영)에 묶여 있으면** CLI 의 홈을 따로 쓴다 —
//  **여기서 한 번** process.env 에 넣는다. 아래의 LIVELY_DIR(앱이 읽는 토큰 · 주소 · 노드 접속정보)과 앱이 띄우는 모든 자식
//  (CLI · 부트스트랩 — 전부 process.env 를 물려받는다)이 같은 홈을 본다. 깨끗한 계정이면 운영 앱과 똑같이 진짜 홈을 쓴다
//  (노드 세션이 진짜 홈을 보기 때문 — channel.mjs channelHomeEnv). 운영 번들 · 개발 실행은 진짜 홈을 읽지도 않는다.
if (!isProdChannel()) {
  const real = join(homedir(), ".lively");
  let gatewayUrl = "";
  try { gatewayUrl = readFileSync(join(real, "gateway-url"), "utf8").trim(); } catch { /* 없으면 묶인 주소가 없다 */ }
  Object.assign(process.env, channelHomeEnv(process.env, homedir(), CHANNEL, homeBoundElsewhere({
    gatewayUrl, hasToken: existsSync(join(real, "token")), hasNodeEnv: existsSync(join(real, "node-agent.env")),
  })));
}
const LIVELY_DIR = join(process.env.LIVELY_HOME || homedir(), ".lively");

const APP_BOUNDS_FILE = join(LIVELY_DIR, "desktop-app-window.json");   // 창의 크기·자리 — 워크스페이스 창과 로그인 창이 함께 쓴다(#6914 같은 자리에서 이어진다)
const MAC_UPDATE_HANDOFF_FILE = join(LIVELY_DIR, "desktop-update-handoff.json");
const REOPEN_FILE = join(LIVELY_DIR, "desktop-reopen"), REOPEN_HIDDEN_MS = 10 * 60_000;   // 업데이트하며 다시 뜬 앱이 창을 어떻게 할지(applyUpdate 가 적는다)
const WEB_PRELOAD = join(HERE, "..", "preload", "web.cjs");
//  웹 칸 탭(남의 사이트)에 붙이는 **유일한** preload — 로그인 순간만 메인에 알린다(페이지에 아무것도 내놓지 않는다 · #5918).
const SURFACE_LOGIN_PRELOAD = join(HERE, "..", "preload", "surface-login.cjs");

let tray = null, win = null, quitting = false;   // win = 로그인 창(renderer/) — 로그인 안 된 사람만 본다
let appWin = null;                  // 워크스페이스 창(게이트웨이 /ui/) — web-shell.mjs. 로그인 창(win)과 preload·채널이 다르다
let appLoaded = { url: null, token: null };   // 웹 창에 마지막으로 실은 주소·토큰 — 달라졌으면 다시 싣는다(재로그인 뒤 옛 토큰으로 401 나는 걸 막는다)
let selectedGatewayUrl = null;      // 계정으로 들어온 판에서 앱 화면이 보는 곳(계정 홈 또는 워크스페이스). CLI·노드의 바인딩과 별개다. null = 회사 서버에 직접 로그인한 판(토큰)
let pendingWorkspace = null;        // 로그인 뒤 이어서 열 워크스페이스 { id, hash } — 로그인 전에 «그 워크스페이스 열기» 가 왔을 때
let rejectedToken = null;           // 게이트웨이가 401 로 거부한 토큰(문자열) — 파일의 토큰이 바뀌면(재로그인) 저절로 풀린다
let startedHidden = false;          // 로그인 때 자동으로(숨겨) 떴나 — 그러면 로그인돼 있어도 창을 안 띄운다
let running = null;                 // { kind, handle } — 지금 도는 CLI(동시 1개)
let computerBusy = null;            // 워크스페이스 화면의 «이 컴퓨터 설정» 이 돌리는 동작 이름(ComputerState.busy) — 한 번에 하나
let promptsOpen = 0;                // CLI 가 사람에게 물은 확인 창이 떠 있는 수 — 그 사이엔 업데이트를 자동 적용하지 않는다
let updateNote = null;              // 업데이트 확인 결과 한 줄(사람용)
let updateReady = null;             // **지금 누르면 재시작되는** 새 버전 — 있을 때만 배너·트레이 항목이 뜬다
let updateDownloaded = null;        // 우리가 zip 을 받아 둔 버전. mac 은 여기서 updateReady 까지 한 단계 더 간다(#2203)
let squirrelReady = process.platform !== "darwin";  // mac 설치기가 그 파일을 넘겨받았나(win·linux 엔 그 단계가 없다)
let updater = null;                 // electron-updater 인스턴스 — **한 번만** 만들고 리스너도 한 번만 건다(재확인마다 걸면 누적된다)
let autoApplyTimer = null;          // 창이 안 보일 때 자동 적용 예약
let progressNoteAt = 0;             // 진행률 문구를 마지막으로 그린 시각(스로틀)
let updateVersion = "";             // 지금 받는 중인 새 버전(진행률 문구용)
let updateCheckFailures = 0;         // 연속 확인 실패 — 5→15→60분 백오프. 성공하면 0으로 돌아간다.
let updateCheckTimer = null;         // 결과 기반 다음 확인 예약(setInterval 이면 백오프를 표현하지 못한다)
let updateAttemptHadError = false;   // error 이벤트 + checkForUpdates reject 가 같은 실패를 두 번 세지 않게 한다
let staleInstalls = [];             // Windows: 다른 자리에 남은 옛 설치본(win-stale-install.mjs) — 있으면 트레이에 정리 항목이 뜬다
let staleCheckedAt = 0;
let state = {                       // 트레이·창 선택·«이 컴퓨터 설정» 이 함께 보는 스냅샷
  cliPath: null, cliFound: false, gatewayUrl: null, loggedIn: false, kitInstalled: false,
  nodeRegistered: false, nodeDaemon: false, nodeRunning: false, busy: false,
};
// ── 로그인 창(#5965 2026-12-07 «창은 하나») ── 로그인만 한다. 이 컴퓨터에 아무것도 깔지 않는다(그건 워크스페이스 화면의 설정 칸이 한다).
//  ⚠ 계정 세션 · 토큰 · 승인 주소는 화면으로 보내지 않는다 — signinView 에는 화면 이름 · 사유 · 연결 코드(사람이 견줘 보는 값) · 브라우저가 넘긴 회사 서버 주소(gw)뿐이다.
//   checking 브라우저에 된 로그인을 확인하는 중(screen "opening") · failedAt 어디서 실패했나("login" | "open" — 로그인은 됐는데 화면을 못 열었다)
//   out 로그인이 풀려 이 창으로 왔다 · own 회사 서버를 쓰던 컴퓨터다.
let signinView = { screen: "start", checking: false, error: null, failedAt: "login", out: false, code: "", cloud: true, gw: "", own: false };
let signingIn = false;              // 로그인 흐름이 도는 중(시작 → 승인 대기 → 세션 심기 → 워크스페이스 열기) — 두 번 돌지 않게, 그 사이 창 맞춤이 따로 창을 열지 않게
let loginAbort = null;              // 기다리는 승인 폴 루프의 AbortController
let loginUrl = null;                // 승인 주소 — [브라우저 다시 열기] 가 이걸 연다(화면이 URL 을 넘기지 않는다)
let linkBusy = false;               // 앱 주소(lively://open)를 처리하는 중 — 넘겨받기 코드는 한 번만 쓰이고, 그 사이 창 맞춤이 따로 창을 열지 않는다
let accountEmail = null;            // 계정 세션의 이메일 — «이 컴퓨터 설정» 이 누구로 로그인했는지 보여 준다(계정 서버 /api/me · 넘겨받기 응답)
let accountEmailFor = null;         // 그 이메일을 받아 온 세션 값 — 세션이 바뀌면 다시 묻는다
//  지금 계정이 이 앱의 [로그인하기](loginStart)로 로그인한 것인가 — 그때만 이 PC 설정 확인 창에 [취소] 가 없다(auto-tool.mjs ⚠).
//   앱 주소(lively://open)가 계정을 들여왔거나 바꿨으면 false, 앱을 다시 켜서 모르면 false(기본).
let accountByApp = false;
//  그 로그인이 연 워크스페이스(#6066) — 이 PC 준비를 묻지 않는 곳은 여기 하나뿐이다(auto-tool asklessFor).
//   appLoginArmed: 앱의 로그인이 끝나 첫 입장을 기다리는 동안만 참. 그 입장이 주소를 appLoginGateway 에 적고 끈다 —
//   그 뒤의 입장(링크 · 다른 곳 고르기)은 주소를 지운다. 로그인 판이 끝나면(열었든 못 열었든) 끈다.
let appLoginArmed = false;
let appLoginGateway = null;
let nodeKnown = false;               // 노드 상태(`lively status` 의 node)를 이번 실행에서 한 번이라도 읽었나 — 못 읽은 동안은 «등록 안 됨» 으로 치지 않는다
let opening = null;                 // 로그인된 사람의 첫 화면을 여는 중(openSignedIn) — 겹쳐 불려도 입장은 한 번
const WORK_ROOT = join(homedir(), "workspace");   // 작업 폴더 — 고정이다. 웹 화면이 경로를 정하지 못한다(다리에 경로 인자가 없다)
const enteredWorkspaces = new Map();   // 게이트웨이 주소 → 워크스페이스 id — 계정으로 들어간 곳. «이 컴퓨터 설정» 이 그 워크스페이스의 토큰을 받을 때 쓴다
let pendingSettings = null;         // 트레이의 «이 컴퓨터 설정…» — 워크스페이스 화면이 다 실리면 보낸다 { at }
let pendingLink = null;             // 앱이 다 뜨기 전에 온 lively:// (macOS open-url 은 ready 보다 먼저 올 수 있다)
let started = false;                // 첫 창을 정했나 — 그 전에 온 앱 주소는 pendingLink 에 둔다
let pendingTake = null;             // 앱 주소의 take(#6065) — 워크스페이스에 들어가면 연결 화면으로 { hash, at }. 계정 홈 · 로그인 창을 거치는 동안 들고 간다
//  «이 컴퓨터 설정» 을 나중으로 미룬 표시 — 파일 이름은 종전 [건너뛰기](웹 화면만 쓰기)의 것 그대로라, 그때 건너뛴 사람도 이어진다.
const SETUP_SKIPPED_FILE = join(LIVELY_DIR, "desktop-web-only");
const LAST_WORKSPACE_FILE = join(LIVELY_DIR, "desktop-last-workspace.json");   // 지난번에 쓰던 워크스페이스 { id, gateway } — 비밀 없음

// ── 상태 ────────────────────────────────────────────────────────────────────
// 파일 존재는 **싸고 즉시** 알 수 있는 축이라 먼저 채운다(창을 여는 판단이 여기 달렸다).
//  노드의 실행 여부는 프로세스를 재야 알 수 있어 `lively status --json` 으로 따로 가져온다(#1541 T4).
//  ⚠ 못 잰 축은 null 로 남긴다 — 모르는 걸 false 로 눕히면 화면이 "정지됨" 이라고 거짓말한다.
// 워크스페이스 어긋남을 이미 물어본 곳(#2215) — 선언이 refreshState 보다 앞이어야 한다(그 함수가 clear 한다).
const driftAsked = new Set();
async function refreshState({ deep = false } = {}) {
  const wasSignedIn = signedInOf(state);
  const cliPath = locateCli(existsSync);
  const next = { ...state, cliPath, cliFound: !!cliPath };
  next.gatewayUrl = readTrim(join(LIVELY_DIR, "gateway-url"));
  // 매인 곳이 바뀌었으면(워크스페이스 이동) '이미 물어봤다' 기록을 버린다(#2215) — 안 그러면 되돌아왔을 때
  //  다시 어긋나 있는데도 영영 안 묻는다. 기록의 뜻이 "그 주소를 그때 물었다"가 아니라 "지금 기준에서 물었다"이므로.
  if (next.gatewayUrl !== state.gatewayUrl) {
    driftAsked.clear();
    // #4054 — 알림도 옛 곳을 놓는다: 열린 스트림은 끊길 때까지 **옛 주소**에 붙어 있어, 옛 워크스페이스 사건이
    //  새 창에서 열리려다 실패한다. 기준선·커서도 옛 곳의 것이라 새 목록과 견주면 가짜 배너가 뜬다.
    if (state.gatewayUrl) resetNotifyBinding();
  }
  next.loggedIn = existsSync(join(LIVELY_DIR, "token"));
  next.accountLoggedIn = (await session.defaultSession.cookies.get({ url: cloudUrl(), name: ACCOUNT_COOKIE })).some((c) => c.name === ACCOUNT_COOKIE);
  if (next.accountLoggedIn && !selectedGatewayUrl) selectedGatewayUrl = cloudUrl();
  // 계정 세션이 사라졌다(만료 · 로그아웃) — 계정으로 보던 판을 끝낸다. 회사 서버 로그인(토큰)이 남아 있으면 그 판으로 돌아가고, 없으면 로그인 창이다.
  if (!next.accountLoggedIn && selectedGatewayUrl) { selectedGatewayUrl = null; accountEmail = null; accountEmailFor = null; accountByApp = false; appLoginArmed = false; appLoginGateway = null; enteredWorkspaces.clear(); }
  // 토큰이 **있다**와 **먹힌다**는 다르다 — 게이트웨이가 401 로 거부한 그 토큰이 그대로면 로그인이 필요한 상태다.
  //  파일의 토큰이 바뀌면(다시 로그인) 저절로 풀린다 — 따로 초기화할 자리가 없어 빠뜨릴 일이 없다.
  next.tokenRejected = !!(rejectedToken && readTrim(join(LIVELY_DIR, "token")) === rejectedToken);
  // #6238 회사 서버(셀프호스팅)의 사람 로그인 — 토큰 판 위에 얹는다. 그 서버 주소에 웹 세션 쿠키가 있으면 창은 토큰 없이 그 세션으로 연다
  //  (토큰은 AI 도구용으로 그대로 남는다). 매니지드는 이 판이 없다 — 사람 로그인은 계정 판(selectedGatewayUrl)이 맡는다.
  next.gatewaySession = await gatewaySessionPresent(next.gatewayUrl);
  next.kitInstalled = existsSync(join(LIVELY_DIR, "kit-version"));
  // «이 컴퓨터 설정» 을 나중으로 미뤘나 — 창을 고르지 않는다(로그인된 사람은 어차피 워크스페이스 화면이다). 설정 칸이 다시 권할지에만 쓴다.
  next.setupSkipped = existsSync(SETUP_SKIPPED_FILE);
  const registration = nodeRegistrationParts(pcLinks(), presentGateway());
  next.nodeRegistered = !!registration && existsSync(join(LIVELY_DIR, ...registration));
  next.appAutoLaunch = appAutoLaunchEnabled();
  // 버전 — 제보·지원에서 가장 먼저 묻는 값인데 화면 어디에도 없었다. 두 축을 따로 보여준다:
  //  앱(=이 바이너리)과 키트(=CLI 가 설치한 것). 서로 다른 주기로 갱신되므로 하나로 합치면 오해가 된다.
  next.appVersion = safeAppVersion();
  next.kitVersion = readTrim(join(LIVELY_DIR, "kit-version"));
  next.updateNote = updateNote;
  next.updateReady = updateReady;
  next.staleVersions = staleInstalls.length ? staleInstalls.map((e) => e.version).filter(Boolean).join(", ") || "이전 버전" : null;
  // «이 컴퓨터 설정» 이 '다 갖춰졌다' 는 **한 자리**(web-shell.appReady)에서만 판정한다 — 트레이·설정 칸이 전부 이 값을 본다.
  //  ⚠ 창을 고르는 값이 아니다(그건 signedInOf) — 로그인된 사람은 설정 전에도 워크스페이스 화면을 본다.
  next.ready = appReady(next);
  next.nodeState = nodeStateOf(next);   // #2215 — patchState 를 안 거치는 경로라 여기서도 채운다(빠뜨리면 옛 판정이 남는다)
  state = next;
  publishState();
  if (deep && cliPath && !running) await refreshNodeStatus(cliPath);
  syncWindows(wasSignedIn);
  if (next.accountLoggedIn) void refreshAccountEmail();
  return state;
}
/** 상태가 바뀌었다 — 트레이를 다시 그리고, 워크스페이스 화면에 업데이트 · «이 컴퓨터 설정» 의 새 값을 민다(바뀐 것만). */
function publishState() { renderTray(); pushWebUpdate(); pushComputerChange(); }

/**
 * 로그인 상태가 **바뀌었을 때** 창을 맞춘다 — 판정은 web-shell.windowSyncPlan(순수 · 표로 못박음).
 *  로그인이 풀리면(로그아웃·토큰 거부·세션 만료) 워크스페이스 창을 내리고 로그인 창을, 로그인 창을 보는 사이 밖에서 로그인되면 워크스페이스 창을 연다.
 *  바뀐 게 없으면 아무 창도 건드리지 않는다(사람이 닫아 둔 창을 되살리지 않는다).
 */
function syncWindows(wasSignedIn) {
  const now = signedInOf(state);
  const plan = windowSyncPlan({ was: wasSignedIn, now, appVisible: appWinVisible(), signinVisible: signinVisible(), flowBusy: signingIn || linkBusy });
  // 로그인이 풀렸으면 실려 있던 화면은 **보이든 말든** 내린다 — 로그인 없는 화면을 숨긴 창에 살려 두지 않는다(그 화면도 다리를 부를 수 있다).
  if (wasSignedIn && !now) dropAppPage();
  if (wasSignedIn && !now && !signingIn) setSignin({ screen: "start", error: null, code: "", gw: "", out: true, own: usesOwnServer() });   // 로그인 창이 «로그아웃되었습니다» 라고 말한다(#6914)
  if (wasSignedIn !== now) void guest?.sync();   // #6707 로그인이 풀리면 격리 실행도 바로 끈다
  if (plan === "to-signin") { showSignIn(); return; }
  if (plan === "to-app") { showMain(); hideSignIn(); }
}
/** 워크스페이스 창에 실린 화면을 내린다(창은 남긴다 — 다음에 열 때 새로 싣는다). 전체화면이면 풀고 숨긴다(#5791). */
function dropAppPage() {
  appLoaded = { url: null, token: null };
  pendingSettings = null;
  hashNav.failed();
  if (!appWin || appWin.isDestroyed()) return;
  if (appWin.isVisible()) hideWindow(appWin);
  appWin.loadURL("about:blank").catch(() => { /* 창이 사라졌으면 그만 */ });
}

/** `lively status --json` 의 node 축을 읽어 실제 상태로 덮는다(폴링·작업 직후). */
function pcLinks() {
  const file = join(LIVELY_DIR, "workspace-links", "index.json");
  if (!existsSync(file)) return null;
  try {
    const registry = JSON.parse(readTrim(file));
    if (!accountEmail || createHash("sha256").update(accountEmail.trim().toLowerCase()).digest("hex").slice(0, 24) !== registry.account) return [];
    return registry.links.filter(l => l.active === true && typeof l.gateway === "string");
  } catch { return []; }
}
function presentGateway() {
  const selected = normGateway(selectedGatewayUrl || state.gatewayUrl || "");
  const links = pcLinks();
  return links ? links.find(l => l.gateway === selected)?.gateway || "" : normGateway(state.gatewayUrl || "");
}
/**
 * (#6535) 이 PC 의 연결을 이루는 파일들 — 그 자리에서 다시 잰다(파일 유무 — 싸다). 판정은 cli-login.mjs.
 *  ★ 로그아웃이 남긴 `gateway-url` 한 줄은 여기 없다 — 그 줄만으로는 연결이 아니다(cli-login.mjs 머리말).
 */
function linkFacts() {
  const tok = readTrim(join(LIVELY_DIR, "token"));
  return {
    token: !!tok, tokenRejected: !!(tok && rejectedToken === tok),
    nodeAgent: existsSync(join(LIVELY_DIR, "node-agent.env")),
    linksIndex: existsSync(join(LIVELY_DIR, "workspace-links", "index.json")),
  };
}
/** 이 PC 가 워크스페이스에 살아 있는 연결을 갖고 있나(CLI 로그인 · 노드 · 여러 곳 연결 목록 가운데 하나). */
const pcLive = () => pcLinkLive(linkFacts());
const targetEnv = gateway => gateway ? { LIVELY_TARGET_GATEWAY: gateway } : {};
async function refreshNodeStatus(cli) {
  const forGateway = presentGateway();
  const r = await runCli({ cli, launch: launchSpecFor(cli, argvFor("status")), env: { ...process.env, ...targetEnv(forGateway) }, timeoutMs: 30_000 });
  if (forGateway !== presentGateway()) return;
  // ★ 같은 호출로 '이 CLI 가 우리 말을 아는가' 도 같이 안다 — 앱보다 먼저 CLI 를 깔아 둔 PC 는 구 CLI 가
  //  `--json-events` 를 조용히 무시하고 exit 0 으로 끝낸다(이벤트 0개). 그걸 모르면 앱은 아무 설명 없이 멈춘다.
  const verdict = cliContractVerdict(r);
  // ⚠ 'unusable'(= 아예 못 띄웠다)을 '멀쩡함' 으로 접으면 안 된다 — 실기기에서 그래서 창조차 안 떴다:
  //  `spawn EINVAL` 로 매번 죽는데 cliOutdated=false 라 '설치 완료' 로 판정돼 앱이 조용히 트레이에 앉았다.
  //  못 띄우는 CLI 는 없는 것보다 나쁘다(있는 줄 알고 화면이 아무 말도 안 한다). 별도 축으로 드러낸다.
  if (verdict !== "failed") {
    patchState({ cliOutdated: verdict === "too-old", cliBroken: verdict === "unusable" ? (r.error || "CLI 를 실행하지 못했습니다.") : null });
  }
  // 이 CLI 가 새 시작 흐름의 작업을 아나(#5650) — 모르는 구 CLI 면 applySetup 이 종전 명령으로 내려간다.
  //  같은 답에 AI 도구마다의 연결 여부(harness.<id>.wired)와 CLI 가 로그인한 사람도 있다 — «이 컴퓨터 설정» 이 그대로 보여 준다(추측하지 않는다).
  if (r.ok && r.result) {
    const acc = r.result.account && r.result.account.authenticated ? String(r.result.account.name || r.result.account.id || "") : "";
    //  harnessKnown(#6250) — 이 답에 AI 도구 축(harness)이 있었나. 없으면(구 CLI) harnessWired 의 false 는 «모름» 이다.
    patchState({ cliCaps: Array.isArray(r.result.caps) ? r.result.caps.map(String) : [], harnessWired: harnessWiredFrom(r.result), harnessKnown: !!(r.result.harness && typeof r.result.harness === "object"), harnessReadAt: Date.now(), cliAccount: acc || null });
  }
  const n = r.result?.node;
  if (!r.ok || !n) { publishState(); return; }   // 못 읽었으면 **건드리지 않는다**(옛 값이 추측보다 낫다)
  // nodeConnected: 게이트웨이가 보는 연결 여부(true/false/null=모름). running 과 다른 축 — 프로세스가 돌아도 안 붙어 있을 수 있다.
  // nodeSleepNote(#1849): 게이트웨이가 연결 이력으로 판정한 "왜 안 붙어 있나"(잠자기 추정). 없으면 null(모름).
  //  ⚠ 문구는 서버가 만든다 — 앱이 지으면 웹·CLI 와 다른 말을 하게 된다.
  patchState({ nodeRegistered: !!n.registered, nodeGateway: r.result.gateway?.url || null, nodeDaemon: !!n.daemon, nodeRunning: n.running, nodeId: n.id || null,
    nodeConnected: typeof n.connected === "boolean" ? n.connected : null,
    // #2592 — 이 컴퓨터가 게이트웨이 박스인가(확답일 때만 true). nextAfterSetup 이 이 값으로 노드 자동 시작을 건너뛴다.
    nodeSelfBox: typeof n.selfBox === "boolean" ? n.selfBox : null,
    nodeSleepNote: (n.sleep && typeof n.sleep.note === "string" && n.sleep.note) ? n.sleep.note : null });
  //  처음 읽힌 순간 — 명령어는 있는데 노드가 등록된 적 없는 PC 면 지금 묻는다(입장 때는 상태를 몰라 미뤘을 수 있다 · auto-tool node-unknown).
  if (!nodeKnown) { nodeKnown = true; try { kickAutoTool(); } catch { /* 앱이 다 뜨기 전 — 다음 입장에서 본다 */ } }
  publishState();
}
/** 상태 일부를 바꾸면 `ready`·`nodeState` 도 같이 다시 잰다 — 이걸 빼먹은 자리가 하나라도 있으면 트레이·창이 옛 판정으로 움직인다. */
function patchState(patch) {
  state = { ...state, ...patch };
  state.ready = appReady(state);
  state.nodeState = nodeStateOf(state);   // #2215 — 배지·상세·트레이가 각자 식을 적지 않게 여기서 한 번
}
function readTrim(p) { try { return readFileSync(p, "utf8").trim() || null; } catch { return null; } }
/** CLI 를 '어떻게' 띄울지 — Windows 의 `.cmd` EINVAL 을 피하는 유일한 자리(cli-locate 주석 참조). */
function launchSpecFor(cli, args) {
  return cliLaunchSpec({
    cliPath: cli, livelyDir: LIVELY_DIR, args,
    exists: existsSync,
    readdir: (d) => { try { return readdirSync(d); } catch { return []; } },
  });
}
/** 개발 실행(electron .)에서는 Electron 자신의 버전이 나온다 — 그래도 없는 척하지 않고 그대로 보여준다. */
function safeAppVersion() { try { return app.getVersion(); } catch { return null; } }
/** OS 다크모드 — frameless 창의 초기 타이틀바 색(로그인 창은 이 값이 전부, 웹 창은 페이지 보고가 곧 덮는다). */
function osTheme() { try { return nativeTheme.shouldUseDarkColors ? "dark" : "light"; } catch { return "light"; } }
// ── 창 배경색(#1683 다크모드) ────────────────────────────────────────────────
// 왜 필요한가: 창은 첫 그림보다 **먼저** 뜬다. 배경색을 안 주면 Electron 기본이 흰색이라, 다크로 보는 사람은
//  창을 열 때마다 흰 판이 번쩍인다(웹이 다 그려질 때까지). 그래서 '그릴 내용' 과 같은 색을 창에 미리 깔아 둔다.
// 무엇을 깔 것인가: 웹 창의 진짜 배경은 **웹의 테마 선택**(localStorage lv:theme)이지 OS 설정이 아니다 —
//  그 값은 게이트웨이 출처의 스토리지에 있어 창을 만들 때는 읽을 수 없다. 대신 preload ③ 이 페이지의 실제
//  배경색을 이미 보고하고 있으므로(IPC_WEB.TITLEBAR), 그 마지막 관측값을 적어 두었다가 다음에 깐다.
//  한 번도 연 적 없으면 OS 설정으로 시작한다(그게 '시스템 따름' 기본값과 같은 판단이다).
const THEME_BG = { dark: "#111726", light: "#FFFFFF" };   // public/styles/90-dark.css --bg / 01-base.css --bg
const WEBBG_FILE = join(LIVELY_DIR, "desktop-web-bg.json");
function osThemeBg() { return THEME_BG[osTheme()] || THEME_BG.light; }
function loadWebBg() {
  try {
    const v = JSON.parse(readFileSync(WEBBG_FILE, "utf8"));
    return /^#[0-9a-fA-F]{6}$/.test(v && v.bg) ? v.bg : osThemeBg();
  } catch { return osThemeBg(); }
}
function saveWebBg(bg) {
  if (!/^#[0-9a-fA-F]{6}$/.test(String(bg || ""))) return;
  try { mkdirSync(LIVELY_DIR, { recursive: true }); writeFileSync(WEBBG_FILE, JSON.stringify({ bg })); }
  catch { /* 저장 실패는 치명이 아니다 — 다음 실행이 OS 설정으로 시작할 뿐 */ }
}
// ── 창 배치 기억 ────────────────────────────────────────────────────────────
// 판단(화면 밖 좌표 버리기·최소 크기)은 window-bounds.mjs 가 하고 여기선 읽고 쓰기만 한다(워크스페이스 창 — loadAppBounds).
function workAreas() {
  try { return screen.getAllDisplays().map((d) => d.workArea); } catch { return []; }
}

// ── 트레이 ──────────────────────────────────────────────────────────────────
function trayImage() {
  const img = nativeImage.createFromDataURL(TRAY_ICON_1X);
  img.addRepresentation({ scaleFactor: 2, dataURL: TRAY_ICON_2X });
  img.setTemplateImage(true);   // macOS 메뉴바 다크/라이트 자동 반전
  return img;
}
// ── 이 컴퓨터의 격리 실행(#6707) ─────────────────────────────────────────────
//  맥과 윈도우 안에 작은 리눅스를 띄워 AI 가 그 안에서만 일하게 한다. 준비는 사람이 «이 컴퓨터 설정» 에서 허락한 뒤에만 한다.
const GUEST_ON = process.platform === "darwin" || process.platform === "win32";
async function gatewayAuth(gateway) {
  const cookies = await session.defaultSession.cookies.get({ url: gateway, name: GATEWAY_SESSION_COOKIE }).catch(() => []);
  const sid = cookies.find((c) => c.name === GATEWAY_SESSION_COOKIE)?.value;
  if (sid) return { Cookie: `${GATEWAY_SESSION_COOKIE}=${sid}` };
  const token = signedInOf(state) && normGateway(state.gatewayUrl || "") === normGateway(gateway) ? readTrim(join(LIVELY_DIR, "token")) : "";
  return token ? { Authorization: `Bearer ${token}` } : null;
}
const guestLog = (m) => { try { mkdirSync(join(LIVELY_DIR, "logs"), { recursive: true }); appendFileSync(join(LIVELY_DIR, "logs", "guest.log"), `${new Date().toISOString()} ${m}\n`); } catch { /* 기록 실패는 치명이 아니다 */ } };
const guest = GUEST_ON ? createGuestApp({
  dir: join(LIVELY_DIR, "guest"), platform: process.platform, arch: process.arch,
  //  실행기는 앱에 들어 있고 앱과 함께 서명된다. 개발 실행에서만 환경 변수로 바꾼다.
  source: (!app.isPackaged && process.env.LIVELY_GUEST_RUNNER) || join(process.resourcesPath || "", "guest", process.platform === "win32" ? "lively-guest-win.exe" : "lively-guest-mac"),
  releaseFile: (!app.isPackaged && process.env.LIVELY_GUEST_RELEASE) || join(dirname(fileURLToPath(import.meta.url)), "guest-release.json"),
  version: app.getVersion(), hostname, hostNode: () => state.nodeId || null,
  currentAuth: () => notifyConnection(), authFor: gatewayAuth, viewing: () => { const gw = selectedGatewayUrl || state.gatewayUrl || null; return gw === cloudOrNull() ? null : gw; },
  confirm: (spec) => confirmOnApp(spec),
  ask: async (spec) => (await (appWinVisible() ? dialog.showMessageBox(appWin, spec) : dialog.showMessageBox(spec)).catch(() => ({ response: -1 }))).response,
  pickFolder: async () => { const r = await dialog.showOpenDialog(appWin, { title: "AI에게 열어 줄 폴더 선택", properties: ["openDirectory"] }); return r.canceled ? null : r.filePaths[0] || null; },
  autolaunch: () => state.appAutoLaunch, setAutolaunch: async (on) => setAppAutoLaunch(on),
  changed: (s) => { sendWeb(IPC_WEB.GUEST_CHANGE, s); renderTray(); keepAwakeForGuest(); if (updateReady && !autoApplyTimer) scheduleAutoApply(); quitter.changed(); }, log: guestLog,
  prepared: (tools) => showBanner(preparedBanner({ tools, autolaunch: state.appAutoLaunch === true })),
  restart: () => showBanner({ title: "컴퓨터를 다시 시작해 주세요", body: "다시 시작하고 로그인하면 이 컴퓨터의 준비를 이어갑니다. 그동안 중앙 컴퓨터에서 일할 수 있습니다." }),
}) : null;
/**
 * 앱을 끝내는 순서(#6922). 작업이 도는 동안에는 창과 독 아이콘만 치우고 메뉴 막대(트레이)에 남는다.
 *  화면도 내린다(dropAppPage). 앱을 껐는데 숨은 화면이 메모리를 쥐고 있지 않게 한다. 다시 열면 앱을 켠 때처럼 지난번 워크스페이스로 들어간다.
 *  ⚠ 다시 여는 것은 창을 여는 함수가 직접 말한다(back). 창의 show 알림에 맡기지 않는다. 맥에서는 창이 정말 눈에 보일 때만 와서, 화면이 잠겼거나 창이 가려져 있으면 오지 않는다.
 *    그러면 앱을 다시 쓰는데도 종료한 것으로 남아, 다음에 종료를 누를 때 도는 작업까지 멈춘다.
 */
const quitter = createQuitter({
  guest: () => guest, quit: () => app.quit(),
  clear: () => {
    quitting = false; aiLoginSlot.abort();   // 도는 AI 로그인은 앱을 끝낼 때처럼 멈춘다. 브라우저에서 마치면 빈 창이 뜬다
    for (const w of BrowserWindow.getAllWindows()) if (w !== appWin && w !== win) w.close();
    dropAppPage(); hideSignIn(); app.dock?.hide(); renderTray();
    if (!streamAlive) scheduleStreamRetry();   // 끝내려던 사이에 끊겼으면 다시 붙지 않는다(quitting)
  },
  tell: (n) => showBanner(stayBanner(n, process.platform)),
  restore: () => { void app.dock?.show().then(() => app.focus({ steal: true })).catch(() => { /* 앞으로 못 와도 창은 떴다 */ }); renderTray(); },
});
//  도는 작업이 있으면 이 컴퓨터가 저절로 잠들지 않게 한다. 배터리로 쓰는 중이면 컴퓨터의 절전 설정을 따른다(직접 도는 노드의 기본값과 같다).
let guestAwake = null;
function keepAwakeForGuest() {
  const want = !!guest && guest.sessions() > 0 && !powerMonitor.isOnBatteryPower();
  if (want && guestAwake === null) guestAwake = powerSaveBlocker.start("prevent-app-suspension");
  else if (!want && guestAwake !== null) { powerSaveBlocker.stop(guestAwake); guestAwake = null; }
}
function watchGuestLogin() {
  if (!guest) return;
  session.defaultSession.cookies.on("changed", (_e, c) => { if (c.name === ACCOUNT_COOKIE || c.name === GATEWAY_SESSION_COOKIE) void guest.sync(); });
  for (const e of ["on-ac", "on-battery"]) powerMonitor.on(e, keepAwakeForGuest);
  powerMonitor.on("suspend", () => void guest.suspend());
  powerMonitor.on("resume", () => void guest.resume());
  void guest.sync();
}
function renderTray() {
  if (!tray) return;
  const model = trayMenuModel({ ...state, guestLine: guest?.trayLine() ?? null, guestSessions: guest?.sessions() ?? 0, staying: quitter.staying() });
  tray.setToolTip(`${channelTitle("라이블리")} — ${model[0]?.label ?? ""}`);
  // 서브메뉴(알림 #1842)를 위해 재귀로 그린다 — 항목이 submenu 를 가지면 클릭이 아니라 펼침이다.
  const toTemplate = (m) => (m.type === "separator"
    ? { type: "separator" }
    : m.submenu
      ? { label: m.label, enabled: m.enabled !== false, submenu: m.submenu.map(toTemplate) }
      : { label: m.label, type: m.type, checked: m.checked, enabled: m.enabled !== false, click: () => onMenu(m.id) });
  //  시험용 번들이면 맨 위에 «어느 서버를 보는 앱인지» 한 줄을 둔다(#6074 — 운영은 빈 목록이다).
  tray.setContextMenu(Menu.buildFromTemplate([...channelTrayItems(), ...model].map(toTemplate)));
}
function onMenu(id) {
  if (id === "open") return showMain();          // 로그인됐으면 워크스페이스 화면, 아니면 로그인 창
  //  로그인 안 된 사람의 유일한 할 일. showMain 이 로그인 여부를 다시 보고 고른다 — 메뉴는 그려 둔 뒤에 눌리므로(그 사이 앱 주소로 로그인됐을 수 있다)
  //   이 항목이 곧장 로그인 창을 열면 로그인된 사람 앞에 로그인 창이 뜬다.
  if (id === "signin") return showMain();
  // «설치·노드 설정…» · «이 컴퓨터 설정…» — 따로 뜨는 설정 창은 없다. 워크스페이스 화면을 열고 그 안의 «이 컴퓨터 설정» 칸을 펴게 한다.
  //  트레이가 곧장 설치를 돌리지 않는다 — 무엇을 깔지는 그 칸에서 사람이 고르고, 깔기 전에 네이티브 확인을 받는다.
  if (id === "settings" || id === "setup") return openComputerSettings();
  if (id === "guest") return openComputerSettings();   // #6707 격리 실행 한 줄도 같은 칸을 연다
  if (id === "quit") { quitting = true; return app.quit(); }
  if (id === "quit-all") { quitting = true; return quitter.stopAll(); }
  if (id === "apply-update") return applyUpdate();
  if (id === "cleanup-stale") return cleanupStaleInstall();
  if (id === "logs") return shell.openPath(join(LIVELY_DIR, "logs"));
  if (id === "open-web") return state.gatewayUrl && shell.openExternal(state.gatewayUrl);
  if (id === "node-start") return start("node-start", {});
  if (id === "node-stop") return start("node-stop", {});
  // 노드의 자동 시작 = OS 데몬 등록. `node --daemon` 이 켜고 `node stop` 이 끈다(등록·번들은 남는다).
  if (id === "node-autostart") return start(state.nodeDaemon ? "node-stop" : "node-start", {});
  if (id === "app-autolaunch") return setAppAutoLaunch(!state.appAutoLaunch);
}
/**
 * 워크스페이스 화면의 «이 컴퓨터 설정» 칸을 연다 — 그 화면에 `lively-web:open-settings { section: "computer" }` 를 보낸다.
 *  화면이 아직 실리는 중이면 다 실린 뒤에 보낸다(flushSettings — 판정은 computer-bridge.openSettingsPlan).
 *  로그인 안 된 사람에게는 그 화면이 없다 — 로그인 창을 보인다.
 */
function openComputerSettings() {
  if (!signedInOf(state)) return showSignIn();
  pendingSettings = { at: Date.now() };
  showMain();
  flushSettings();
}
function flushSettings() {
  if (!pendingSettings) return;
  const wc = appWin && !appWin.isDestroyed() ? appWin.webContents : null;
  let cloud = null;
  try { cloud = cloudUrl(); } catch { /* 개발용 덮어쓰기가 형식 오류 */ }
  const plan = openSettingsPlan({
    pendingAt: pendingSettings.at, now: Date.now(), loading: !wc || wc.isLoadingMainFrame(),
    pageUrl: wc ? wc.getURL() : null, gatewayOrigin: webOrigin(selectedGatewayUrl || state.gatewayUrl),
    onAccountHome: !!selectedGatewayUrl && selectedGatewayUrl === cloud,
  });
  if (plan === "wait") return;
  pendingSettings = null;
  if (plan === "send") { try { wc.send(IPC_WEB.OPEN_SETTINGS, SETTINGS_COMPUTER); } catch { /* 그 사이 사라진 창 */ } }
}

// ── 앱 자동 시작 (#1541 T4) ─────────────────────────────────────────────────
// ⚠ **노드의 자동 시작과 다른 축이다.** 노드는 OS 데몬이 살리므로 앱이 없어도 돈다 — 이건 순전히
//  '리모컨을 로그인할 때 띄울까' 다. 그래서 기본은 꺼짐이고, 사람이 켤 때만 켠다.
//  Electron 의 loginItem 은 macOS(로그인 항목)·Windows(Run 키)를 한 API 로 덮는다. Linux 는 미지원이라
//  false 를 그대로 돌려준다(있는 척하지 않는다).
//  ⚠ Windows 는 등록할 때 넣은 인자(`--hidden`)를 **조회할 때도 같이 줘야** openAtLogin 을 제대로 읽는다(Electron 규약).
function appAutoLaunchEnabled() {
  try { return process.platform === "linux" ? null : !!app.getLoginItemSettings({ args: AUTOLAUNCH_ARGS }).openAtLogin; } catch { return null; }
}
function setAppAutoLaunch(on) {
  try {
    // openAsHidden(macOS)·--hidden(Windows): 로그인 때 창을 띄우지 않는다 — 앱이 매 부팅마다 창을 열면 그건 방해다.
    //  이제 앱 창 = 라이블리 화면이라 더 그렇다(startupWindow 가 이 신호를 보고 트레이만 남긴다).
    app.setLoginItemSettings({ openAtLogin: !!on, openAsHidden: true, args: AUTOLAUNCH_ARGS });
  } catch { /* 미지원 플랫폼 */ }
  return refreshState();   // 실제로 켜졌는지를 다시 읽는다(트레이 · «이 컴퓨터 설정» 이 그 값을 본다)
}

// ── 자동 업데이트 (#1541 T6) ─────────────────────────────────────────────────
// ⚠ **앱 자신의 갱신**이다 — 키트 자동 업데이트(#858)와 다른 축이다(그건 CLI 가 자기 키트를 갱신한다).
// 실패는 치명이 아니다(앱은 그대로 쓴다) → 오류 팝업을 띄우지 않고 로그·상태로만 남긴다. 순간 장애 한 번이
//  앱 재시작까지 업데이트를 영구 정지시키면 보안 픽스도 막히므로 5→15→60분으로 백오프해 다시 확인한다.
/** @returns {Promise<{enabled:boolean, failed:boolean}>} 이 빌드가 업데이트를 받는가 · 이번 확인이 실패했나(«이 컴퓨터 설정» 의 [업데이트 확인] 이 쓴다) */
async function checkUpdates() {
  // 받아 둔 버전이 있으면 적용만 남았다. 5분마다 같은 릴리스 메타데이터를 다시 읽을 이유가 없다.
  //  ⚠ 기준은 updateReady 가 아니라 **updateDownloaded** 다 — mac 은 받은 뒤에도 설치기 인계가 남아
  //   updateReady 가 몇 분 늦게 선다. updateReady 로 재면 그 사이 확인이 또 돌아 프록시 서버를 겹쳐 만든다(#2203).
  if (updateDownloaded) return { enabled: true, failed: false };
  const verdict = shouldCheckForUpdates({
    packaged: app.isPackaged, platform: process.platform,
    // 빌드에 배포처가 **실제로** 박혔나. ⚠ 상수 true 로 두면 안 된다 — 설치기 없이 만든 빌드(`--dir`,
    //  포터블, 개발자가 손으로 푼 것)엔 `app-update.yml` 이 없어 electron-updater 가 ENOENT 로 죽는다.
    //  Windows 실기기에서 실제로 그랬다: "Checking for update" → ENOENT app-update.yml.
    //  그 파일이 곧 "이 빌드는 어디서 갱신을 받는다"의 증거이므로, 있는지를 직접 본다.
    hasPublishConfig: existsSync(join(process.resourcesPath || "", "app-update.yml")),
    // mac 서명 여부는 런타임에 확실히 알기 어렵다 — 서명된 앱만 통과하는 게이트키퍼 판정을 대신 쓴다.
    macSigned: process.platform !== "darwin" || app.isPackaged && !!process.mas === false && isMacSigned(),
    optOut: process.env[UPDATE_OPT_OUT_ENV],
    channel: CHANNEL.channel,   // #6074 — 시험용 번들은 자동 업데이트를 하지 않는다(새 번들을 다시 받는다)
  });
  // 왜 안 하는지도 **화면에** 남긴다 — 로그에만 적으면 사용자는 '업데이트가 되는 앱인지'조차 모른다.
  updateNote = updateStatusNote(verdict.reason);
  if (!verdict.ok) { logLine({ stream: "raw", line: updateNote }); void refreshState(); return { enabled: false, failed: false }; }
  updateAttemptHadError = false;
  try {
    const u = await getUpdater();
    // ⚠ checkForUpdatesAndNotify 가 아니다 — 그건 OS 알림으로 "종료하면 설치됩니다" 를 띄우는데, 이제 적용은
    //  앱이 스스로 한다(applyUpdate). 그 문구가 사람을 종전의 함정(손으로 껐다 켜기)으로 다시 부른다.
    const result = await u.checkForUpdates();
    // autoDownload 의 설치기 받기는 별도 promise 다. 완료 전에 다음 5분 타이머를 열면 느린 회선에서 확인이 겹친다.
    if (result?.downloadPromise) await result.downloadPromise;
    if (!updateAttemptHadError) updateCheckFailures = 0;
  } catch (e) { recordUpdateError(e); }
  void refreshState();
  return { enabled: true, failed: updateAttemptHadError };
}
function recordUpdateError(e) {
  // electron-updater 는 같은 실패를 error 이벤트로 내고 promise 도 reject 할 수 있다. 한 시도에 한 번만 센다.
  if (!updateAttemptHadError) { updateAttemptHadError = true; updateCheckFailures += 1; }
  updateNote = updateFailureNote(e);
  logLine({ stream: "raw", line: updateNote });
  void refreshState();
}
function scheduleNextUpdateCheck() {
  const delay = updateCheckDelayMs(updateCheckFailures, Math.random());
  updateCheckTimer = setTimeout(async () => {
    updateCheckTimer = null;
    await checkUpdates();
    scheduleNextUpdateCheck();
  }, delay);
  if (updateCheckTimer.unref) updateCheckTimer.unref();
}
async function startUpdateCheckLoop() {
  await checkUpdates();
  scheduleNextUpdateCheck();
}
/** electron-updater — 한 번만 만들고 리스너도 한 번만. (종전엔 확인할 때마다 on() 을 다시 걸어 누적됐다.) */
async function getUpdater() {
  if (updater) return updater;
  const { autoUpdater } = (await import("electron-updater")).default;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;   // 사람이 먼저 끄면 그때라도 설치한다(폴백) — 주 경로는 applyUpdate
  autoUpdater.on("error", (e) => recordUpdateError(e));
  autoUpdater.on("update-not-available", () => { updateNote = "최신 버전입니다."; void refreshState(); });
  autoUpdater.on("checking-for-update", () => { updateNote = "업데이트 확인 중…"; void refreshState(); });
  autoUpdater.on("update-available", (i) => {
    // 확인은 여기서 끝난다 — 이 뒤는 **받는 중**이다. 그 사실과 크기를 화면·로그에 남긴다(종전엔 이 구간이 침묵이라
    //  사람이 "확인이 3분째"라고 읽었다). 크기는 files[0].size(바이트) — 없으면 생략.
    const size = i?.files?.[0]?.size;
    updateVersion = String(i?.version || "");
    updateNote = downloadProgressNote(i?.version, { percent: 0, transferred: 0, total: size });
    logLine({ stream: "raw", line: `새 버전 ${i?.version || ""} 발견 — 받는 중${size ? ` (${(size / 1048576).toFixed(0)}MB)` : ""}` });
    progressNoteAt = 0; void refreshState();
  });
  autoUpdater.on("download-progress", (p) => {
    const now = Date.now();
    if (now - progressNoteAt < PROGRESS_NOTE_MIN_MS) return;   // 초당 수십 번 온다 — 트레이·화면을 그 속도로 그리지 않는다
    progressNoteAt = now;
    updateNote = downloadProgressNote(updateVersion, p);
    void refreshState();
  });
  autoUpdater.on("update-downloaded", (i) => {
    // ⚠ 이건 '우리가 zip 을 받았다' 까지다 — mac 은 아직 누를 수 있는 상태가 아니다(update-policy 의 #2203 절).
    updateDownloaded = String(i?.version || "") || "새 버전";
    settleUpdateReady();
  });
  // mac 2단계: 애플 설치기가 그 zip 을 넘겨받으면 native autoUpdater 가 자기 update-downloaded 를 낸다.
  //  **그 순간이 곧 '누르면 재시작되는' 순간**이다(MacUpdater 는 이걸로 squirrelDownloadedUpdate 를 세운다).
  //  electron-updater 는 이 사실을 밖으로 안 알려 주므로 같은 이벤트를 우리도 듣는다.
  if (process.platform === "darwin") {
    try {
      nativeAutoUpdater.on("update-downloaded", () => { squirrelReady = true; settleUpdateReady(); });
    } catch (e) { logLine({ stream: "raw", line: `설치기 준비 신호를 못 듣습니다: ${String(e?.message || e).slice(0, 120)}` }); }
  }
  updater = autoUpdater;
  return updater;
}
/**
 * '받았다' 를 '누르면 된다' 로 승격할 수 있으면 승격한다 — 판정은 순수함수(updateApplyReady).
 *  아직이면 배너를 띄우지 않고(사람이 할 일이 없다) 트레이·로그에만 '설치 준비 중' 을 적는다.
 */
function settleUpdateReady() {
  const ready = updateApplyReady({ downloadedVersion: updateDownloaded, squirrelReady, platform: process.platform });
  if (!ready) {
    updateNote = updateStagingNote(updateDownloaded);
    logLine({ stream: "raw", line: updateNote });
    void refreshState();
    return;
  }
  if (updateReady === updateDownloaded) return;   // 같은 사실을 두 번 알리지 않는다(두 이벤트가 겹쳐 올 수 있다)
  updateReady = updateDownloaded;
  updateNote = updateReadyNote(updateReady);
  logLine({ stream: "raw", line: updateNote });
  void refreshState();
  scheduleAutoApply();
}
/**
 * 받아 둔 업데이트를 지금 적용 — 설치기가 앱을 닫고·설치하고·**다시 띄운다**(isSilent + isForceRunAfter).
 *  종전 "앱을 다시 켜면 적용" 안내는 사람과 설치기를 경쟁시켰다(update-policy 머리말). 이제 사람은 아무것도 안 켠다.
 */
async function applyUpdate() {
  // ⚠ mac: 받아 두기만 하고 설치기 인계가 안 끝났으면 quitAndInstall 은 **조용히 아무것도 안 한다**(#2203).
  //  그 상태를 성공으로 답하면 화면이 '다시 시작하는 중' 으로 굳고 사람은 계속 누른다 — '아직' 이라고 말한다.
  if (!updateReady) {
    if (updateDownloaded) return { ok: false, error: updateNotStagedNote(updateDownloaded) };
    return { ok: false, error: "받아 둔 업데이트가 없습니다." };
  }
  if (running || computerBusy) return { ok: false, error: "작업이 끝난 뒤에 적용합니다." };
  if (guest && !await guest.handOver().catch(() => true)) return { ok: false, error: "작업을 계속합니다. 끝난 뒤에 다시 적용해 주세요." };   // #6922 격리 실행의 작업은 켜 둔 채 떠나고, 새로 뜬 앱이 다시 맡는다
  try {
    const u = await getUpdater();
    // 창을 보고 있던 사람이 적용을 눌렀으면 재시작 뒤 **창을 다시 연다**(#1541 실측: 트레이에만 떠서 손으로 열었다).
    //  마커 내용 = 어느 창이었나("app" 워크스페이스 화면 / "signin" 로그인 창) — 다시 뜰 때는 그때의 로그인 여부로 창을 고른다(창은 하나다).
    //  자동 적용(창 숨김)은 "hidden" 이다 — 안 보는데 창이 튀면 안 된다. 작업이 도는 동안에도 스스로 적용하므로(#6922) 드문 일이 아니다.
    try { writeFileSync(REOPEN_FILE, appWinVisible() ? "app" : signinVisible() ? "signin" : "hidden"); } catch { /* 마커 실패는 비치명 */ }
    if (process.platform === "darwin") {
      try {
        mkdirSync(LIVELY_DIR, { recursive: true });
        writeFileSync(MAC_UPDATE_HANDOFF_FILE, JSON.stringify({ version: updateReady, startedAt: Date.now() }));
      } catch { /* 쓰지 못해도 설치기는 시도한다 */ }
    }
    quitting = true;                                   // 창 close 핸들러가 숨기기 대신 닫게
    logLine({ stream: "raw", line: `업데이트 적용 — 앱을 다시 시작합니다 (${updateReady})…` });
    u.quitAndInstall(true, true);                      // Windows: 설치기 /S --force-run · Linux AppImage: 교체 후 재실행
    // macOS 에서 앱이 5초 뒤에도 살아 있으면 강제 종료해 ShipIt 이 기존 앱을 교체할 수 있게 한다.
    // 다른 OS 는 종전처럼 quit 플래그를 되돌려 창 닫기 규약을 지킨다.
    const guard = setTimeout(() => {
      if (process.platform === "darwin") app.exit(0);
      else { quitting = false; rmSync(REOPEN_FILE, { force: true }); void guest?.comeBack(); }
    }, process.platform === "darwin" ? 5_000 : 20_000);
    if (guard.unref) guard.unref();
    return { ok: true };
  } catch (e) {
    if (process.platform === "darwin") rmSync(MAC_UPDATE_HANDOFF_FILE, { force: true });
    quitting = false; rmSync(REOPEN_FILE, { force: true }); void guest?.comeBack();
    const line = `업데이트 적용 실패: ${String(e?.message || e).slice(0, 200)}`;
    logLine({ stream: "raw", line }); updateNote = line; void refreshState();
    return { ok: false, error: line };
  }
}
/** 창이 안 보이면(트레이 상주) 잠시 뒤 자동 적용 — 판단은 shouldAutoApplyUpdate(순수·표로 못박음). 창을 열면 취소. */
function scheduleAutoApply() {
  if (autoApplyTimer) { clearTimeout(autoApplyTimer); autoApplyTimer = null; }
  // '보고 있나' 는 두 창 다 본다 — 라이블리 화면을 보는 중에 앱이 스스로 재시작하면 안 된다.
  //  격리 실행의 작업은 앱이 다시 시작하는 동안 켜 둔다(#6922). 켜 둘 수 없는 때만 guest.busy() 가 막는다. 종료를 누르고 남아 있는 앱은 끝날 때 설치한다(autoInstallOnAppQuit).
  const now = () => shouldAutoApplyUpdate({ ready: !!updateReady, busy: !!running || !!computerBusy || !!guest?.busy() || quitter.staying(), windowVisible: anyWindowVisible(), promptsPending: promptsOpen });
  const ok = now();
  if (!ok) return;
  autoApplyTimer = setTimeout(() => {
    autoApplyTimer = null;
    // 예약 뒤 상황이 바뀌었을 수 있다(창을 열었다·작업을 시작했다) — 다시 판정한다.
    if (now()) void applyUpdate();
  }, AUTO_APPLY_DELAY_MS);
}
const appWinVisible = () => !!(appWin && !appWin.isDestroyed() && appWin.isVisible());
const signinVisible = () => !!(win && !win.isDestroyed() && win.isVisible());
const anyWindowVisible = () => signinVisible() || appWinVisible();
// ── Windows: 다른 자리에 남은 옛 설치본 (#1541 · win-stale-install.mjs 머리말) ────────────────
/** 감지 — 패키지된 Windows 앱에서만. 실패는 '없음' 으로(감지 못 한다고 앱을 막지 않는다). 5분에 한 번이면 충분하다. */
async function detectStaleInstall({ force = false } = {}) {
  if (process.platform !== "win32" || !app.isPackaged) return;
  // 운영 앱만 한다(#6074) — 이 감지는 운영 설치본의 등록(앱 식별자 · 삭제기 이름)을 찾는다. 시험용 번들이 돌리면 옆에 깔린
  //  **운영 앱**을 «옛 버전» 으로 집어 지우자고 한다. 시험용 번들은 처음부터 현재 사용자 자리에만 깔려 옛 자리가 없다.
  if (!isProdChannel()) return;
  if (!force && Date.now() - staleCheckedAt < 5 * 60_000) return;
  staleCheckedAt = Date.now();
  const out = await new Promise((resolve) => {
    try {
      execFile("powershell", ["-NoProfile", "-NonInteractive", "-Command", STALE_QUERY_PS],
        { windowsHide: true, timeout: 20_000, maxBuffer: 1 << 20 }, (err, stdout) => resolve(err ? "" : String(stdout || "")));
    } catch { resolve(""); }
  });
  staleInstalls = pickStaleInstalls(parseStaleQuery(out), process.execPath);
  if (staleInstalls.length) logLine({ stream: "raw", line: staleInstallNote(staleInstalls) });
  void refreshState();
}
/** 우리 exe 로 바탕화면 바로가기·로그인 자동시작을 잇는다 — 옛 설치본을 지우면 그쪽 바로가기는 사라진다. */
function repointToSelf() {
  const notes = [];
  try {
    const lnk = join(app.getPath("desktop"), "Lively.lnk");
    if (shell.writeShortcutLink(lnk, "create", { target: process.execPath, description: "라이블리" })) notes.push("바탕화면 바로가기를 이 버전으로 만들었습니다.");
  } catch (e) { notes.push(`바탕화면 바로가기 생성 실패: ${String(e?.message || e).slice(0, 120)}`); }
  try {
    // 로그인 자동시작(Run 키)이 **다른 exe** 를 가리키면 우리 exe 로 덮는다(같은 값 이름이라 setLoginItemSettings 가 덮어쓴다).
    const st = app.getLoginItemSettings({ args: AUTOLAUNCH_ARGS });
    const items = Array.isArray(st.launchItems) ? st.launchItems : [];
    const other = items.find((i) => /lively/i.test(String(i.name || "") + String(i.path || "")) && String(i.path || "").toLowerCase() !== process.execPath.toLowerCase());
    if (other || st.openAtLogin) { app.setLoginItemSettings({ openAtLogin: true, openAsHidden: true, args: AUTOLAUNCH_ARGS }); if (other) notes.push("로그인 자동 시작을 이 버전으로 바꿨습니다."); }
  } catch (e) { notes.push(`자동 시작 갱신 실패: ${String(e?.message || e).slice(0, 120)}`); }
  return notes;
}
/**
 * 정리 — 사람이 눌렀을 때만(UAC 가 뜬다). 옛 언인스톨러를 권한상승·조용히 돌리고 우리를 다시 띄우는 스크립트를
 *  **앱 밖(PowerShell)** 에서 돌린다: 옛 언인스톨러의 CHECK_APP_RUNNING 이 같은 이름의 우리 프로세스도 죽이기 때문이다.
 *  -EncodedCommand(UTF-16LE base64) — 인용부호를 argv 에 싣지 않는다(값은 psQuote 로 스크립트 안에서만 리터럴이 된다).
 */
async function cleanupStaleInstall() {
  if (process.platform !== "win32") return { ok: false, error: "Windows 에서만 필요한 작업입니다." };
  if (!isProdChannel()) return { ok: false, error: "시험용 앱은 옛 설치본을 정리하지 않습니다." };   // detectStaleInstall 과 같은 이유 — 바로가기 · 자동 시작도 운영 앱 것을 건드리지 않는다
  if (!staleInstalls.length) return { ok: false, error: "정리할 옛 설치본이 없습니다." };
  if (running) return { ok: false, error: "작업이 끝난 뒤에 정리합니다." };
  const notes = repointToSelf();
  for (const n of notes) logLine({ stream: "raw", line: n });
  const script = staleCleanupPs({ stale: staleInstalls, ownExe: process.execPath });
  const b64 = Buffer.from(script, "utf16le").toString("base64");
  try {
    logLine({ stream: "raw", line: `이전 버전(${staleInstalls.map((e) => e.version).join(", ")}) 제거 — 화면이 어두워지며 관리자 확인 창이 뜹니다(안 보이면 작업 표시줄의 방패 아이콘). 끝나면 앱이 다시 열립니다.` });
    quitting = true;   // 언인스톨러가 우리를 닫는다 — 창 close 가 숨기기로 가로채지 않게
    // ⚠ 숨김(-WindowStyle Hidden·windowsHide·detached)으로 띄우지 않는다 — 백그라운드 프로세스의 승격 요청은
    //  작업 표시줄에 최소화돼 사람이 못 본다(실기기: UAC 를 5분 뒤에야 발견). 보이는 콘솔이 포그라운드를 가져야
    //  관리자 확인 창이 즉시 화면을 덮는다. 콘솔엔 스크립트가 안내 문구를 찍는다(win-stale-install.mjs).
    const child = spawn("powershell", ["-NoProfile", "-NonInteractive", "-EncodedCommand", b64], { stdio: "ignore" });
    child.unref();
    return { ok: true };
  } catch (e) {
    quitting = false;
    const line = `정리 실패: ${String(e?.message || e).slice(0, 200)}`;
    logLine({ stream: "raw", line });
    return { ok: false, error: line };
  }
}
/** mac 서명 여부 — 서명되지 않은 번들은 codesign 검증에 실패한다. 못 재면 '서명 안 됨' 으로 본다(안전측). */
function isMacSigned() {
  try {
    return spawnSync("codesign", ["-dv", app.getAppPath().replace(/\/Contents\/Resources\/app(\.asar)?$/, "")], { stdio: "ignore" }).status === 0;
  } catch { return false; }
}

// ── 창 ──────────────────────────────────────────────────────────────────────
// 로그인 창 — 로그인 안 된 사람이 보는 **유일한** 창이다(#5965 2026-12-07 «창은 하나»). 로그인된 사람에게는 띄우지 않는다 — 그 사람의 창은 워크스페이스 화면이다(showMain 이 고른다).
//  크기와 자리는 워크스페이스 창과 같다(#6914 원준 2026-12-27 «온보딩이랑 같이 떠야 하는 창인데 너무 이질적») — 두 창이 같은 기록(APP_BOUNDS_FILE)을 쓰므로
//   로그인이 끝나면 같은 자리에 온보딩이 서고, 로그아웃하면 보던 자리에 이 창이 선다. 맨 윗줄은 테마와 상관없이 뒤 그림의 색이다.
function showSignIn() {
  quitter.back();
  if (win && !win.isDestroyed()) {
    if (!win.isVisible()) { try { const b = loadAppBounds(); if (Number.isFinite(b.x)) win.setBounds(b); } catch { /* 자리를 못 맞춰도 창은 연다 */ } }
    win.show(); win.focus(); return win;
  }
  const frame = frameOptions(process.platform, osTheme());
  win = new BrowserWindow({
    ...loadAppBounds(), ...frame, ...(frame.titleBarOverlay ? { titleBarOverlay: { ...frame.titleBarOverlay, ...SIGNIN_TOP } } : {}),
    minWidth: APP_WINDOW_MIN.width, minHeight: APP_WINDOW_MIN.height, fullscreenable: false, title: channelTitle("라이블리"), show: false,
    backgroundColor: SIGNIN_TOP.color,   // #1683 — 첫 그림 전 흰 번쩍임 방지(뒤 그림의 색)
    autoHideMenuBar: true,   // frameless 에서 메뉴 막대가 남으면 그게 곧 '이상한 바' 다 — Alt 로는 나온다
    webPreferences: {
      preload: join(HERE, "..", "preload", "preload.cjs"),
      contextIsolation: true, nodeIntegration: false, sandbox: true,   // 화면은 신뢰하지 않는다
    },
  });
  win.once("ready-to-show", () => win.show());
  // 창을 닫아도 앱은 트레이에 남는다 — 기다리던 브라우저 로그인이 끝나면 워크스페이스 화면이 열린다.
  win.on("close", (e) => { if (!quitting) { e.preventDefault(); hideWindow(win); } });
  // 업데이트 자동 적용은 '사람이 안 보고 있을 때'만 — 창을 숨기면 예약하고, 다시 보이면 취소한다.
  win.on("hide", () => scheduleAutoApply());
  win.on("show", () => { if (autoApplyTimer) { clearTimeout(autoApplyTimer); autoApplyTimer = null; } });
  win.on("closed", () => { win = null; });
  win.on("moved", () => saveBoundsOf(win));
  win.on("resized", () => saveBoundsOf(win));
  win.loadFile(join(HERE, "..", "renderer", "index.html"));
  return win;
}
function hideSignIn() { if (win && !win.isDestroyed() && win.isVisible()) hideWindow(win); }
const send = (ch, payload) => { try { win?.webContents.send(ch, payload); } catch { /* 창 없음 */ } };
/** 이 컴퓨터가 회사 서버에 이어져 있었나(~/.lively/gateway-url) — 로그인이 풀려도 남는 기록이다. 그 사람은 회사 서버 주소로만 다시 들어온다. */
const usesOwnServer = () => upgradeRoute({ gatewayUrl: state.gatewayUrl, cloudUrl: cloudOrNull() }) === "gateway";
/** 로그인 창이 그릴 것 — 화면 이름 · 사유 · 연결 코드 · 버전뿐이다(세션 · 토큰 · 승인 주소는 싣지 않는다). */
const signinPayload = () => ({ ...signinView, appVersion: safeAppVersion(), platform: process.platform, channel: CHANNEL.label || null });   // channel = 시험용 번들의 표시(#6074) — 운영은 null
//  실패한 자리 · 로그아웃 표시 · 확인 중 표시는 그 화면 하나의 것이다 — 새 화면을 보낼 때 다시 주지 않으면 걷힌다.
function setSignin(patch) { signinView = { ...signinView, checking: false, failedAt: "login", out: false, ...patch }; send(IPC.SIGNIN, signinPayload()); }

// ── 웹 UI 창들에 밀기 (#1838) ───────────────────────────────────────────────
// 로그인 창(send)과 달리 창이 여럿이다 — 라이블리 화면 + 거기서 연 자식 창(터미널 새 창 등). **게이트웨이 출처를
//  실은 창에만** 보낸다: 창이 잠깐 다른 사이트(IdP·외부 문서)를 싣고 있을 수 있고, 그 페이지에 우리 신호를 줄
//  이유가 없다. 창 목록을 따로 들고 다니지 않는 이유 — 자식 창은 setWindowOpenHandler 가 만들어 우리가 참조를
//  못 받고, 들고 다니면 닫힌 창을 지우는 자리가 또 생긴다(그게 실제 누수의 흔한 자리다).
/** 계정 서버 주소 — 개발용 덮어쓰기가 형식 오류면 null(그 조건만 빼고 본다). */
const cloudOrNull = () => { try { return cloudUrl(); } catch { return null; } };
const COMPUTER_PUSH = new Set([IPC_WEB.COMPUTER_CHANGE, IPC_WEB.COMPUTER_PROGRESS, IPC_WEB.GUEST_CHANGE]);
function sendWeb(ch, payload) {
  // «지금 화면이 보는 곳» 의 출처다 — 계정으로 들어온 판은 그 워크스페이스(selectedGatewayUrl), 아니면 이 컴퓨터가 매인 곳(fromGateway 와 같은 식).
  //  종전엔 매인 곳만 봐서, 계정으로 들어온 화면에는 업데이트 알림도 가지 않았다.
  const origin = webOrigin(selectedGatewayUrl || state.gatewayUrl);
  if (!origin) return;
  for (const w of BrowserWindow.getAllWindows()) {
    try {
      if (w.isDestroyed()) continue;
      const u = w.webContents.getURL();
      if (!u || new URL(u).origin !== origin) continue;
      //  «이 컴퓨터» 의 상태 · 진행은 워크스페이스 화면에만 — 계정 홈을 보이는 동안엔 «지금 보는 곳» 이 계정 서버다(받는 쪽도 computerSenderOk 와 같은 규칙).
      if (COMPUTER_PUSH.has(ch) && !computerSenderOk({ sender: u, gateway: selectedGatewayUrl || state.gatewayUrl, cloud: cloudOrNull() })) continue;
      //  자동으로 가져올 폴더의 변화도 같다(#6065) — 이 컴퓨터의 경로가 실려 있다.
      if (ch === IPC_WEB.FOLDERS_CHANGE && !computerSenderOk({ sender: u, gateway: selectedGatewayUrl || state.gatewayUrl, cloud: cloudOrNull() })) continue;
      w.webContents.send(ch, payload);
    } catch { /* 그 사이 사라진 창 — 다음 창으로 */ }
  }
}
/** 지금의 업데이트 상태(웹용). 트레이가 보는 것과 **같은 사실**을 세 값으로 줄인 것이다. */
const webUpdate = () => webUpdateState({ ready: !!updateReady, version: updateReady, busy: !!running || !!computerBusy });
/** 바뀌었을 때만 민다 — refreshState 는 30초 폴링·CLI 이벤트마다 돌지만 이 값은 거의 안 바뀐다. */
let webUpdateSent = "";
function pushWebUpdate() {
  const payload = webUpdate();
  const key = JSON.stringify(payload);
  if (key === webUpdateSent) return;
  webUpdateSent = key;
  sendWeb(IPC_WEB.UPDATE, payload);
}
// ── «이 컴퓨터 설정» 을 웹에 밀기 (#5965 2026-12-07) ─────────────────────────
/** 웹이 받는 이 컴퓨터의 상태 — 모양은 computer-bridge.computerStateOf 가 정한다(토큰 · 경로 없음). */
const computerState = () => {
  const gateway = presentGateway();
  const here = normGateway(selectedGatewayUrl || state.gatewayUrl || "");
  const linked = !!gateway && here === gateway;
  const fresh = linked && (!state.nodeGateway || normGateway(state.nodeGateway) === gateway);
  //  #6535 «이 PC 가 매인 곳» 은 살아 있는 연결(CLI 로그인 · 노드 · 여러 곳 목록)이 있을 때만 싣는다 — 로그아웃이 남긴 gateway-url 한 줄은 아니다
  //   (computer-bridge computerLinkView 머리말). 연결이 없는 PC 는 처음 설정(auto-tool · [설정 시작])이 지금 워크스페이스에 잇는다.
  const { gatewayUrl, ...link } = computerLinkView({ live: pcLive(), linked, present: gateway, gatewayUrl: state.gatewayUrl, links: pcLinks(),
    account: !!(selectedGatewayUrl && state.accountLoggedIn), caps: state.cliCaps || [] });
  const view = computerStateOf({
  state: { ...state, gatewayUrl }, detected: detectNow(), busy: computerBusy || (running ? running.kind : null),
  // 누구로 로그인했나 — 계정으로 들어온 판은 계정 이메일, 회사 서버에 직접 로그인한 판은 CLI 가 아는 사람.
  account: selectedGatewayUrl ? accountEmail : (state.cliAccount || null),
  });
  if (!fresh) view.node = { id: null, running: false, connected: null };
  return { ...view, ...link };
};
let computerSent = "";
function pushComputerChange() {
  const payload = computerState();
  const key = JSON.stringify(payload);
  if (key === computerSent) return;   // 바뀌었을 때만 — 30초 폴링마다 같은 값을 보내지 않는다
  computerSent = key;
  sendWeb(IPC_WEB.COMPUTER_CHANGE, payload);
}
/** 도는 작업의 단계 · 로그 한 줄을 웹에 — `{ step, text }`. 종전엔 설치 창의 진행 목록 · 로그 칸으로 갔다. */
const webProgress = (p) => { if (p) sendWeb(IPC_WEB.COMPUTER_PROGRESS, p); };
const logLine = (l) => webProgress(progressOfLog(l));

// ── 앱 알림 (#1842) ─────────────────────────────────────────────────────────
// 트레이 상주 앱만이 **창 없이도** 살아 있다(window-all-closed = noop). 그래서 "화면을 안 보고 있을 때 부르는"
//  알림은 여기서만 만들 수 있다 — 웹 화면이 하면 창을 닫는 순간 눈이 먼다. 판정은 전부 notify.mjs(순수·표로 검증).
const NOTIFY_POLL_MS = 30_000;      // 세션 상태 조회는 tmux 를 훑는다 — 상태 폴링(refreshState)과 같은 리듬으로 둔다
// 설정은 **서버가 정본**이다(#1842) — 사람 단위. 기기별 파일에 두면 사무실 맥에서 끈 것이 노트북에선
//  그대로 떠 "껐는데 뜬다"가 된다. 끄고 켜는 자리는 웹 [내 정보 ▸ 알림] 한 곳이고, 앱은 읽기만 한다.
//  이 캐시는 폴링이 갱신한다 — 서버를 못 읽는 동안에도 마지막으로 받은 값으로 계속 동작한다.
let notifySnapshot = null;          // 직전 세션 스냅샷. null = 콜드스타트(첫 폴은 기준선만 잡고 아무것도 안 띄운다)
let notifyPolling = false;
let personSince = null;             // 사람 알림 커서 — 서버가 준 `now`. null 이면 아직 한 번도 안 받았다
let personSeen = null;              // 이미 띄운 사람 알림 key. null = 콜드스타트(첫 폴은 기준선만)
// 실시간 스트림(#1842 3차) — 이게 붙어 있으면 세션 배너는 **스트림만** 만든다(폴링은 기준선만 갱신).
let streamCtl = null;               // 현재 연결의 AbortController
let streamAlive = false;            // 붙어 있나 — 폴링 배너 게이팅의 유일한 근거
let streamTries = 0;                // 연속 실패 횟수(백오프)
let streamTimer = null;             // 재연결 예약
const STREAM_OPEN_MS = 20_000;      // 답이 이만큼 시작되지 않으면 막힌 연결로 본다. 서버는 붙자마자 첫 줄을 보낸다
const streamSeen = new Set();       // 이미 띄운 스트림 사건 key(재연결 직후 중복 방지)

let notifyPrefsCache = { ...NOTIFY_DEFAULTS };   // 서버에서 마지막으로 받은 값. 받기 전엔 전부 켜짐.
// 앱이 매인 워크스페이스의 표시(#4054) — 알림 피드가 싣는다. 폴링·사람 알림 배너의 윗줄이 된다(실시간 사건은 사건마다 싣는다).
let boundWs = null;
// 매인 곳의 세대(#4054) — 바뀔 때마다 올린다. 옛 곳으로 떠난 폴·스트림이 **초기화 뒤에** 돌아와 옛 기준선·커서·표시를
//  되써 넣지 못하게, 자기가 떠난 세대와 지금 세대가 다르면 결과를 버린다(안 버리면 새 목록을 옛 기준선과 견줘 가짜 배너가 뜬다).
let notifyGen = 0;

/** 유형별 켜짐 — 서버 값. 아직 못 받았으면 기본값(전부 켜짐): 설정을 못 읽었다고 알림이 멎으면 안 된다. */
function notifyPrefs() { return notifyPrefsCache; }

// ★ 띄운 배너는 **여기서 쥔다**(#3896). 지역 변수로만 두면 GC 가 JS 객체를 가져가고, 그러면 네이티브 알림의 delegate 가
//  끊겨(Electron v43.3.0 electron_api_notification.cc 소멸자 set_delegate(nullptr) → notification.cc NotificationClicked 는
//  delegate 가 없으면 아무것도 안 한다) **그 뒤의 클릭이 조용히 버려진다.** 배너가 뜨고 바로 누르면 가고, 조금 있다 누르면
//  안 가던 것("어떤 때는 넘어가고 어떤 때는 안 넘어간다")의 정체다 — 실측: 안 쥔 객체는 gc() 한 번에 사라졌다.
//  놓는 때는 눌렀을 때와 상한 초과뿐이다. Windows 는 배너가 시간이 지나 알림 센터로 들어갈 때도 'close'(timedOut)를 내는데,
//  거기서도 누를 수 있으므로 close 로 놓으면 같은 증상이 남는다.
const liveBanners = new Set();
// 알림 클릭이 웹 창을 어느 화면으로 보낼지 — 싣는 중이면 한 곳만 기억했다가 다 실린 뒤 보낸다(web-shell.mjs createHashNav).
const hashNav = createHashNav();

/** 배너 한 장. 클릭하면 그 사건의 화면으로 간다(묶음 배너는 갈 곳이 하나가 아니므로 앱만 띄운다). */
function showBanner({ title, subtitle, body, event }) {
  try {
    if (!Notification.isSupported()) return;          // 리눅스 등 알림 데몬이 없는 환경 — 조용히 넘긴다
    //  #4054 — 윗줄은 워크스페이스 이름이다(notify.bannerFor). subtitle 은 macOS 에서만 오고, 다른 OS 는 본문에 합쳐 온다.
    const n = new Notification({ title, body, ...(subtitle ? { subtitle } : {}) });
    n.on("click", () => {
      liveBanners.delete(n);                                           // 누른 배너는 OS 가 치운다 — 더 쥘 까닭이 없다
      void openFromBanner(event);
    });
    n.show();
    //  상한을 넘어 놓이는 배너에 close() 를 부르지 않는다 — 실측(Electron 43.3.0): close() 한 배너는 놓아도 GC 되지 않아 그대로 쌓인다.
    keepBanner(liveBanners, n);
  } catch { /* OS 가 알림을 막았어도 앱은 계속 돈다 */ }
}

/**
 * 배너 클릭 → 그 사건의 워크스페이스·화면으로 (#4054). 어디로 갈지는 notify.clickTarget 한 자리가 정한다(표로 검증):
 *  지금 창의 해시 · 매인 곳을 다시 싣기(창이 다른 곳을 싣고 있거나, 셀프호스트에서 다른 워크스페이스를 골라 둔 경우) ·
 *  계정 서버 입장 주소를 브라우저로(매니지드의 다른 워크스페이스) · 앱 창만(묶음).
 *  종전엔 무엇이든 지금 창의 해시만 바꿔서, 다른 워크스페이스의 세션을 보고 있던 워크스페이스에서 열려다 실패했다.
 */
async function openFromBanner(event) {
  try {
    const ws = event ? wsLabelOf(event.ws) : null;
    const wc = appWin && !appWin.isDestroyed() ? appWin.webContents : null;
    const windowUrl = wc ? (wc.getURL() || null) : null;
    let windowWs = null;
    //  셀프호스트 다중만 — 창의 웹이 지금 고른 워크스페이스를 묻는다. 싣는 중이거나 못 읽으면 null(→ 주소로 다시 싣는다).
    if (ws && ws.via === "header" && wc && !wc.isLoadingMainFrame()) {
      const v = await wc.executeJavaScript(READ_WEB_WORKSPACE_JS).catch(() => null);
      windowWs = typeof v === "string" ? v : null;
    }
    //  #5701 «그곳» = 이 배너를 받아 온 게이트웨이(bannerHome). 종전엔 처음 로그인한 곳(state.gatewayUrl)이라, 앱 안에서 다른
    //   워크스페이스로 옮겨 둔 뒤 그 워크스페이스의 «작업을 마쳤어요» 를 누르면 처음 곳에서 그 세션을 찾았다(원준 2026-11-22 «눌러도 그 워크스페이스로 안가»).
    const home = bannerHome(event, { selected: selectedGatewayUrl, bound: state.gatewayUrl, cloud: cloudUrl() });
    const t = clickTarget(event, { gatewayUrl: home, windowUrl, windowWs, cpOrigins: cpOrigins() });
    if (ws?.via === "enter") {
      const enter = workspaceEnterRequest(ws.enter, webOrigin(cloudUrl()));
      const hash = event?.id ? sessionHash(event.id) : event?.link ? personLink(event.link) : null;
      if (enter && hash) {
        //  #5701 앱 안 입장이 실패하면(계정 연결 안 됨 · 깨우는 중 시간 초과 · 권한) **조용히 끝내지 않는다** — 종전엔 아래 catch 가
        //   삼켜 «눌러도 아무 일 없음» 이었다. 사유를 보여 주고, 브라우저로 갈 길이 있으면 그 단추를 준다(#4054 의 종전 길).
        try { await enterWorkspaceInApp(enter.id, hash); }
        catch (err) { await enterFailed(err, t.how === "external" ? t.url : null); }
        return;
      }
    }
    if (t.how === "external") { await shell.openExternal(t.url); return; }
    if (t.how === "hash") { openHashInApp(t.hash); return; }
    if (t.how === "load") { await loadGatewayInApp(home, t.url); return; }
    showMain();                                                        // 묶음·갈 곳 없음
  } catch { /* 클릭 처리 실패가 앱을 흔들지 않는다 */ }
}
/** 아는 계정 서버 출처 — 입장 주소를 브라우저로 열기 전에 대 본다(서버가 준 주소라도 그대로 믿지 않는다). */
function cpOrigins() {
  const out = new Set([webOrigin(DEFAULT_CLOUD_URL)]);
  try { out.add(webOrigin(cloudUrl())); } catch { /* 개발용 덮어쓰기가 형식 오류 — 기본만 */ }
  return [...out].filter(Boolean);
}

/** #5701 다른 워크스페이스 입장 실패를 사람에게 — 사유를 보이고, 브라우저로 갈 길이 있으면 단추로 준다. */
/** 싣던 것이 새 싣기에 밀렸나(ERR_ABORTED, -3) — 실패가 아니다. */
const loadReplaced = (e) => !!e && (e.code === "ERR_ABORTED" || e.errno === -3);
async function enterFailed(err, browserUrl) {
  const msg = String((err && err.message) || err || "");
  //  싣기가 다른 싣기에 밀린 것(ERR_ABORTED, -3)은 실패가 아니다 — 뒤의 싣기가 이어 간다(did-fail-load 와 같은 규약). 입장이 뒤의 입장에 밀린 것도 같다.
  if ((err && err.code === "superseded") || /ERR_ABORTED|\(-3\)/.test(msg)) return;
  //  숨었거나 내려간 창에는 붙이지 않는다 — macOS 는 숨은 창의 시트를 안 보여 줘서 다시 «눌러도 아무 일 없음» 이 된다(리뷰 #2).
  const parent = appWin && !appWin.isDestroyed() && appWin.isVisible() && !appWin.isMinimized() ? appWin : null;
  const opts = {
    type: "error", message: "그 워크스페이스를 앱에서 열지 못했습니다.",
    detail: (msg || "알 수 없는 이유입니다.") + (browserUrl ? "\n\n브라우저에서 열 수 있습니다." : ""),
    buttons: browserUrl ? ["브라우저에서 열기", "닫기"] : ["확인"], defaultId: 0, cancelId: browserUrl ? 1 : 0,
  };
  const r = await (parent ? dialog.showMessageBox(parent, opts) : dialog.showMessageBox(opts)).catch(() => ({ response: -1 }));
  if (browserUrl && r.response === 0) await shell.openExternal(browserUrl).catch(() => { /* 브라우저가 없다 */ });
}
/** 그 게이트웨이의 웹 세션 쿠키가 이 앱에 있나 — 계정으로 들어가 본 워크스페이스면 있다(enterWorkspaceInApp 의 교환이 심는다). */
async function hasGatewaySession(gw) {
  try { return (await session.defaultSession.cookies.get({ url: gw, name: "lively_sess" })).some((c) => c.name === "lively_sess"); }
  catch { return false; }
}
/**
 * #5701 배너의 그곳(gw)을 앱 창에 싣는다(url = 그곳 `/ui/#해시`). 그곳이 앱 화면의 워크스페이스와 다르고 그곳 세션이 있으면
 *  «보는 워크스페이스» 도 그리로 옮겨 적는다(shouldFollowGateway). ⚠ 적는 것은 창이 **실제로 싣기 시작한 뒤에** — 창을 못 띄웠는데
 *  먼저 적으면 창과 알림 바인딩이 어긋나고, showApp 은 appLoaded 가 이미 맞다고 보고 다시 싣지도 않는다(리뷰 #4).
 */
async function loadGatewayInApp(gw, url) {
  const follow = shouldFollowGateway(gw, { selected: selectedGatewayUrl, hasSession: gw ? await hasGatewaySession(gw) : false });
  if (!loadInApp(url) || !follow) return;
  selectedGatewayUrl = gw;
  lastGen = null;                                   // 옛 곳의 화면 세대로 새 곳을 «낡았다» 고 다시 싣지 않게(enterWorkspaceInApp 과 같은 규약, 리뷰 #5)
  appLoaded = { url: webUiUrl(gw), token: null };   // 다음 showApp 이 옛 곳을 다시 싣지 않게
  resetNotifyBinding();
}

/** 계정 세션 값 — 계정 서버가 아직 받아 주는 것만(죽었으면 null). 서버에 못 닿으면 던진다(code "network"). */
async function accountCookie(cloud) {
  const cookies = await session.defaultSession.cookies.get({ url: cloud, name: ACCOUNT_COOKIE });
  const value = cookies.find((c) => c.name === ACCOUNT_COOKIE)?.value;
  if (!value) return null;
  try {
    const res = await fetch(`${cloud}/api/me`, { headers: { Cookie: `${ACCOUNT_COOKIE}=${value}` }, signal: AbortSignal.timeout(10_000) });
    if (res.ok) return value;
    if (res.status !== 401) throw new Error("계정 서버에 연결하지 못했습니다.");
  } catch { throw enterError("network", "계정 서버에 연결하지 못했습니다."); }
  return null;
}
/** 입장 실패 — 부른 쪽이 사유의 갈래로 다음 일을 정한다: network(다시 하면 된다) · refused(그 워크스페이스에 못 들어간다) · session(다시 로그인) · superseded(뒤의 입장이 이어 간다 — 실패가 아니다). */
function enterError(code, message) { const e = new Error(message); e.code = code; return e; }

// ── 지난번에 쓰던 워크스페이스 — 다시 켰을 때 계정 홈이 아니라 그리로 곧장 들어간다(account-workspace.pickWorkspace) ──
function readLastWorkspace() { return parseLastWorkspace(readTrim(LAST_WORKSPACE_FILE)); }
function rememberWorkspace(id, gateway) {
  enteredWorkspaces.set(gateway, id);
  try { mkdirSync(LIVELY_DIR, { recursive: true }); writeFileSync(LAST_WORKSPACE_FILE, JSON.stringify({ id, gateway }) + "\n"); }
  catch { /* 못 적으면 다음에 계정 홈에서 고를 뿐이다 */ }
}
function forgetLastWorkspace() { try { rmSync(LAST_WORKSPACE_FILE, { force: true }); } catch { /* 없음 */ } }
/** 그 게이트웨이가 어느 워크스페이스인가 — 이번 실행에서 들어간 곳, 없으면 지난번 기록. 모르면 null(«이 컴퓨터 설정» 은 그때 걸지 않는다). */
function workspaceIdFor(gateway) {
  if (!gateway) return null;
  const known = enteredWorkspaces.get(gateway);
  if (known) return known;
  const last = readLastWorkspace();
  return last && last.gateway === gateway ? last.id : null;
}

/**
 * 계정으로 그 워크스페이스에 들어간다 — 계정 서버에 입장을 청하고(깨우는 중이면 기다린다) 받은 교환 주소를 워크스페이스 창에 싣는다.
 *  ★ 겹쳐 불리면 **마지막 것이 이긴다**(enterSeq): 지난번 곳을 여는 사이 앱 주소(lively://open)가 다른 곳을 청하면, 먼저 것은
 *   창을 건드리지 않고 물러난다(code "superseded" — 실패가 아니다). 안 그러면 늦게 끝난 쪽이 창을 차지해 누른 곳과 다른 곳이 열린다.
 */
let enterSeq = 0;
async function enterWorkspaceInApp(workspaceId, hash = null) {
  quitter.back();
  if (!hash) hash = takeArmed();   // 앱 주소의 take(#6065) — 계정 홈에서 고른 곳 · 로그인 뒤 여는 곳도 연결 화면으로
  const seq = ++enterSeq;
  const superseded = () => seq !== enterSeq;
  const cloud = cloudUrl();
  const sid = await accountCookie(cloud);
  if (superseded()) throw enterError("superseded", "다른 워크스페이스를 여는 중입니다.");
  if (!sid) {
    // 계정 세션이 죽었다(만료 · 웹에서 로그아웃) — 앱 안에는 로그인 화면이 없다. 세션을 지우고 로그인 창으로 간다.
    //  로그인하면 이 워크스페이스를 이어 연다(pendingWorkspace → openSignedIn). 회사 서버 로그인이 남아 있는 사람은 그 화면에 그대로 둔다.
    pendingWorkspace = { id: workspaceId, hash };
    await dropAccountSession();
    await refreshState();
    if (!signedInOf(state)) showSignIn();
    throw enterError("session", "계정 로그인이 만료됐습니다. 다시 로그인해 주세요.");
  }
  pendingWorkspace = null;
  for (let attempt = 0; attempt < 31; attempt++) {
    const path = `${cloud}/api/workspaces/${encodeURIComponent(workspaceId)}/enter${hash ? `?to=${encodeURIComponent(hash)}` : ""}`;
    let res, result;
    try {
      res = await fetch(path, { headers: { Cookie: `${ACCOUNT_COOKIE}=${sid}` }, signal: AbortSignal.timeout(15_000) });
      result = await res.json().catch(() => ({}));
    } catch { throw enterError("network", "계정 서버에 연결하지 못했습니다."); }
    if (superseded()) throw enterError("superseded", "다른 워크스페이스를 여는 중입니다.");
    if (res.status === 503 && (result.status === "waking" || result.status === "provisioning")) {
      await new Promise((resolve) => setTimeout(resolve, 4000));
      if (superseded()) throw enterError("superseded", "다른 워크스페이스를 여는 중입니다.");
      continue;
    }
    if (!res.ok || result.status !== "redirect") throw enterError(res.status >= 500 ? "network" : "refused", result.message || "접근 권한 또는 워크스페이스 상태를 확인해 주세요.");
    const target = workspaceExchange(result.url, webOrigin(cloud));
    if (!target) throw enterError("refused", "워크스페이스 입장 주소가 올바르지 않습니다.");
    const exchange = new URL(target.exchangeUrl);
    if (hash) { exchange.searchParams.set("to", hash); exchange.hash = hash; }
    // 보는 곳을 **먼저** 옮겨 적는다 — 창을 만드는 showApp 이 계정 홈이 아니라 이 워크스페이스를 기준으로 삼게.
    selectedGatewayUrl = target.gatewayUrl;
    lastGen = null;
    appLoaded = { url: target.uiUrl, token: null };
    if (!appWin || appWin.isDestroyed()) {
      const r = createAppWindow();
      if (!r.ok) throw enterError("network", r.error || "앱 창을 열지 못했습니다.");
    }
    rememberWorkspace(String(workspaceId).toLowerCase(), target.gatewayUrl);
    try {
      await appWin.loadURL(exchange.href);
    } catch (e) {
      //  워크스페이스 화면은 받다 끊긴 파일이 있으면 스스로 새로고침한다(public/index.html 자가복구). 첫 싣기가 끝나기 전이면 Electron 은 그것을
      //   ERR_ABORTED 로 알린다. 들어간 것은 맞고 새 싣기가 이어 가므로 실패로 보지 않는다 — 종전에는 계정 홈으로 되돌아가며
      //   「라이블리 화면을 열지 못했습니다」 창이 떴다(#6894 재현 · 원준 QA 2026-12-28).
      if (!loadReplaced(e)) throw e;
      if (superseded() || !appWin || appWin.isDestroyed()) throw enterError("superseded", "다른 화면을 여는 중입니다.");
    }
    resetNotifyBinding();
    appWin.show(); appWin.focus();
    //  앱에서 시작한 로그인의 첫 입장이면 그곳을 적는다(묻지 않는 곳) — 아니면 지운다(그 뒤의 입장은 묻는다 · #6066).
    appLoginGateway = appLoginArmed ? target.gatewayUrl : null;
    appLoginArmed = false;
    kickAutoTool();   // 새 PC 면 라이블리 도구 설치를 권한다 — 입장은 그것을 기다리지 않는다
    return;
  }
  throw enterError("network", "워크스페이스가 아직 준비되지 않았습니다. 잠시 뒤 다시 시도해 주세요.");
}
/**
 * 그 워크스페이스를 연다 — 이미 그곳을 보고 있으면 창만 앞으로(다시 싣지 않는다 — 보던 화면이 날아간다).
 *  갈 화면(해시)이 있으면 그 자리에서 해시만 바꾼다(알림 클릭과 같은 hashNav — 싣는 중이면 다 실린 뒤에).
 */
async function openWorkspace(workspaceId, hash = null) {
  quitter.back();
  const to = hash || takeArmed();
  const here = selectedGatewayUrl && enteredWorkspaces.get(selectedGatewayUrl) === String(workspaceId).toLowerCase();
  if (here && appWin && !appWin.isDestroyed() && appLoaded.url === webUiUrl(selectedGatewayUrl)) {
    if (to) hashNav.open(appWin.webContents, to);
    appWin.show(); appWin.focus(); return;
  }
  await enterWorkspaceInApp(workspaceId, to);
}
/** 앱 주소의 take(#6065)를 들고 있는다 — 다음에 워크스페이스 화면이 뜨는 자리(입장 · 지금 화면)가 연결 화면으로 간다. */
function armTake(hash) { pendingTake = hash ? { hash, at: Date.now() } : null; }
/** 들고 있던 take 를 꺼낸다(한 번만). 오래됐으면 버린다 — 한참 뒤 엉뚱한 입장에서 연결 화면이 뜨지 않게. */
function takeArmed() {
  const t = pendingTake;
  pendingTake = null;
  return t && Date.now() - t.at < TAKE_TTL_MS ? t.hash : null;
}
/** 지금 실린 워크스페이스 화면에 들고 있던 take 를 건다. 계정 홈이거나 아직 아무것도 안 실렸으면 그대로 둔다(다음 입장이 건다). */
function takeHere() {
  if (!pendingTake || !appWin || appWin.isDestroyed() || !appLoaded.url) return;
  if (selectedGatewayUrl && selectedGatewayUrl === cloudOrNull()) return;
  const h = takeArmed();
  if (h) hashNav.open(appWin.webContents, h);
}
/**
 * 계정 서버의 문(`/home`)을 워크스페이스 창에 싣는다 — 열 곳을 앱이 정하지 못했을 때의 마지막 길이다.
 *  ⚠ 2026-12-10 부터 그 주소는 **화면이 아니다**: 계정 서버가 마지막에 쓴 워크스페이스 입장(아래 will-redirect 가 받아 앱 안에서 연다) ·
 *   워크스페이스 만들기 · 로그인(세션이 끊겼다 — accountLoginNavigation) 중 하나로 넘긴다. 워크스페이스 목록을 고르는 화면은 없어졌다.
 */
function showAccountHome() {
  const cloud = cloudUrl();
  if (selectedGatewayUrl !== cloud) { selectedGatewayUrl = cloud; lastGen = null; resetNotifyBinding(); }
  return showApp();
}
/** 내 워크스페이스 목록(계정 서버) — 못 물으면 null(«모른다» — 목록이 비었다는 뜻이 아니다). */
async function fetchWorkspaces() {
  try {
    const cloud = cloudUrl();
    const sid = (await session.defaultSession.cookies.get({ url: cloud, name: ACCOUNT_COOKIE })).find((c) => c.name === ACCOUNT_COOKIE)?.value;
    if (!sid) return null;
    const res = await fetch(`${cloud}/api/workspaces`, { headers: { Cookie: `${ACCOUNT_COOKIE}=${sid}` }, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return null;
    const j = await res.json();
    return Array.isArray(j && j.workspaces) ? j.workspaces : null;
  } catch { return null; }
}
/** 계정 세션의 이메일 — 세션이 바뀌었을 때만 묻는다. 못 물어도 로그인은 유효하다(칸이 빌 뿐이다). */
async function refreshAccountEmail() {
  try {
    const cloud = cloudUrl();
    const sid = (await session.defaultSession.cookies.get({ url: cloud, name: ACCOUNT_COOKIE })).find((c) => c.name === ACCOUNT_COOKIE)?.value || null;
    if (!sid || sid === accountEmailFor) return;
    accountEmailFor = sid;
    const res = await fetch(`${cloud}/api/me`, { headers: { Cookie: `${ACCOUNT_COOKIE}=${sid}` }, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) { accountEmailFor = null; return; }
    const j = await res.json();
    const email = j && j.account && typeof j.account.email === "string" ? j.account.email.slice(0, 320) : null;
    if (accountEmailFor === sid) { accountEmail = email; pushComputerChange(); }
  } catch { accountEmailFor = null; /* 다음 갱신에서 다시 묻는다 */ }
}
/**
 * 로그인된 사람의 첫 화면을 연다 — 곧장 워크스페이스로(#5965 2026-12-07 «창은 하나»). 차례는 account-workspace.pickWorkspace:
 *  지정한 곳(로그인 전에 온 «그 워크스페이스 열기») → 지난번에 쓰던 곳 → 하나뿐인 곳 → 여럿이면 계정 서버가 마지막 입장으로 적어 둔 곳.
 *  고를 곳이 없으면(워크스페이스가 없다 · 목록을 못 물었다) 계정 서버의 문(showAccountHome)을 싣는다 — 계정 서버는 그 주소에서 화면을 그리지 않고
 *  워크스페이스 입장 · 만들기 · 로그인 중 하나로 넘긴다(2026-12-10 — 계정 홈 화면은 없어졌다. lvly-cloud ui.ts `/home`).
 *  회사 서버에 직접 로그인한 판(토큰)은 그 서버 하나뿐이다.
 * @param {{ wanted?:string|null, hash?:string|null, list?:Array<{id:string}>|null }} [o]  list = 이미 아는 내 워크스페이스 목록(넘겨받기 응답)
 */
function openSignedIn(o = {}) {
  if (opening) return opening;
  opening = openSignedInNow(o).finally(() => { opening = null; });
  return opening;
}
async function openSignedInNow({ wanted = null, hash = null, list = null } = {}) {
  if (!signedInOf(state)) { showSignIn(); return { ok: false, error: "로그인이 필요합니다." }; }
  if (!selectedGatewayUrl) { const r = showApp(); takeHere(); return r; }   // 회사 서버에 직접 로그인한 판 — 그 서버 하나뿐이다
  const pending = pendingWorkspace;
  pendingWorkspace = null;
  const want = wanted || (pending && pending.id) || null;
  const last = readLastWorkspace();
  //  지난번 곳이 있으면 목록을 묻지 않는다(켤 때마다 한 번 더 기다리지 않는다) — 틀렸으면 입장이 거절하고 계정 홈으로 간다.
  const known = list || (!want && !last ? await fetchWorkspaces() : null);
  const pick = pickWorkspace({ wanted: want, last: last && last.id, list: known });
  if (!pick) return showAccountHome();
  try {
    await openWorkspace(pick.id, hash || (pending && pending.hash) || null);
    return { ok: true };
  } catch (e) {
    if (e && e.code === "superseded") return { ok: true };                    // 뒤에 온 입장(앱 주소 등)이 창을 이어 간다
    if (e && e.code === "session") return { ok: false, error: e.message };   // 로그인 창으로 갔다 — 계정 홈을 싣지 않는다
    // 그 워크스페이스에 못 들어간다(그 팀에서 빠졌다 · 계정이 바뀌었다) — 기록을 버리고 계정 홈에서 고르게 한다.
    if (pick.from === "last" && e && e.code === "refused") forgetLastWorkspace();
    const r = showAccountHome();
    if (pick.from === "wanted") void enterFailed(e, null);   // 사람이 지정한 곳이면 왜 못 열었는지 말한다
    return r;
  }
}
/** 알림 클릭 → 앱 창을 띄우고 그 화면으로. 이미 실려 있으면 해시만 바꾼다(전체 리로드는 보던 화면을 날린다). */
function openHashInApp(hash) {
  const r = showApp();
  if (!r || !r.ok || !hash || !appWin || appWin.isDestroyed()) return;
  hashNav.open(appWin.webContents, hash);
}
/** 알림 클릭 → 앱 창에 그 주소를 새로 싣는다(매인 게이트웨이의 `/ui/…` 만 온다 — clickTarget). 기다리던 해시 이동은 버린다. */
function loadInApp(url) {
  const r = showApp();
  if (!r || !r.ok || !url || !appWin || appWin.isDestroyed()) return false;
  hashNav.failed();   // 싣던 중에 눌러 둔 해시가 이 로드 뒤에 옛 화면으로 끌고 가지 않게(#3896 규약)
  appWin.loadURL(url).catch(() => { /* did-fail-load 가 처리 */ });
  return true;        // #5701 싣기를 시작했다 — loadGatewayInApp 이 그 뒤에만 «보는 워크스페이스» 를 옮겨 적는다
}
/**
 * 매인 워크스페이스가 바뀌었다(#4054) — 옛 곳의 기준선·커서·표시·설정을 버리고 스트림을 끊는다(finally 가 새 주소로 다시 붙는다).
 *  설정도 버린다: 알림 켬·끔은 워크스페이스의 구성원 행에 산다 — 옛 곳의 값을 새 곳 사건에 쓰지 않는다.
 *  새 곳의 기준선은 바로 한 번 잡는다(다음 30초 폴을 기다리지 않는다). ⚠ 호출자(refreshState)가 state 를 새 값으로 바꾼 **뒤에**
 *  돌도록 한 틱 미룬다 — 지금 부르면 옛 주소를 읽는다.
 */
function resetNotifyBinding() {
  notifyGen++;
  notifySnapshot = null; personSeen = null; personSince = null; boundWs = null;
  notifyPrefsCache = { ...NOTIFY_DEFAULTS };
  streamSeen.clear();
  if (streamCtl) { try { streamCtl.abort(); } catch { /* 이미 끝났다 */ } }
  setTimeout(() => void pollNotifications(), 0);
  //  기다리던 재시도도 앞당긴다(#6707). 앱을 켠 뒤 워크스페이스가 정해질 때까지 몇 번 헛돌아 다음 시도가 한참 뒤로 밀려 있고, 그동안은 서버가 이 컴퓨터를 깨우지 못한다.
  setTimeout(() => { if (streamTimer) { clearTimeout(streamTimer); streamTimer = null; streamTries = 0; void connectNotifyStream(); } }, 0);
}

/**
 * 창이 워크스페이스를 보고 있지 않을 때(컴퓨터를 켜며 숨어서 떴거나 계정 홈을 볼 때) 쓸 연결 (#6707). 지난 워크스페이스에 격리 실행을 준비해 둔 컴퓨터만이다.
 *  이 연결이 있어야 재시작 뒤 준비를 이어 가고, 서버가 쉬는 게스트를 깨우는 신호를 받는다.
 */
async function guestConnection() {
  const gw = normGateway(readLastWorkspace()?.gateway || "");
  const headers = gw && guest?.preparedOn(gw) ? await gatewayAuth(gw) : null;
  return headers ? { gw, headers } : null;
}
async function notifyConnection() {
  if (selectedGatewayUrl) {
    if (selectedGatewayUrl === cloudUrl()) return guestConnection();
    const cookies = await session.defaultSession.cookies.get({ url: selectedGatewayUrl, name: "lively_sess" });
    const sid = cookies.find((c) => c.name === "lively_sess")?.value;
    return sid ? { gw: selectedGatewayUrl, headers: { Cookie: `lively_sess=${sid}` } } : null;
  }
  // 회사 서버에 직접 로그인한 판 — 로그인돼 있으면 알림을 받는다(이 컴퓨터 설정을 마쳤는지와 무관하다 — 워크스페이스 화면을 쓰는 사람이다).
  //  #6238 그 서버의 사람 로그인(웹 세션)이 있으면 그것으로 — 창과 같은 신원이다.
  if (state.gatewaySession && state.gatewayUrl && signedInOf(state)) {
    const sid = (await session.defaultSession.cookies.get({ url: state.gatewayUrl, name: GATEWAY_SESSION_COOKIE }).catch(() => [])).find((c) => c.name === GATEWAY_SESSION_COOKIE)?.value;
    if (sid) return { gw: state.gatewayUrl, headers: { Cookie: `${GATEWAY_SESSION_COOKIE}=${sid}` } };
  }
  const token = signedInOf(state) ? readTrim(join(LIVELY_DIR, "token")) : "";
  return token && state.gatewayUrl ? { gw: state.gatewayUrl, headers: { Authorization: `Bearer ${token}` } } : null;
}

/**
 * 실시간 스트림에 붙는다 (#1842). 게이트웨이가 하네스 훅 보고를 받는 **그 순간** 사건을 밀어 주므로,
 *  "AI 를 여러 개 병렬로 돌리다 끝나는 것마다 바로 받는다"가 여기서 성립한다(폴링은 폴백으로 남는다).
 *
 * ⚠ 이 함수는 연결이 끊길 때까지 돌아온다 — 호출자는 await 하지 않고 재연결만 예약한다.
 */
async function connectNotifyStream() {
  const auth = await notifyConnection();
  if (!auth) { scheduleStreamRetry(); return; }
  const gw = auth.gw.replace(/\/+$/, "");
  const ctl = new AbortController();
  streamCtl = ctl;
  const gen = notifyGen;                                 // #4054 — 이 연결이 붙은 매인 곳의 세대
  let openedAt = 0;
  try {
    //  #4054 — 다른 워크스페이스 사건까지 청한다(서버가 계정으로 확인한 것만 준다). 사건마다 워크스페이스 표시가 붙는다.
    //  답이 시작되지 않으면 끊고 다시 붙는다(#6707). 이 통로가 막혀 있는 동안에는 서버가 이 컴퓨터를 깨우지 못한다.
    const slow = setTimeout(() => ctl.abort(), STREAM_OPEN_MS);
    const res = await fetch(streamUrl(gw), {
      headers: { ...auth.headers, Accept: "text/event-stream" },
      signal: ctl.signal,
    }).finally(() => clearTimeout(slow));
    // 구 게이트웨이엔 이 표면이 없다(404) — 조용히 폴링만 쓴다(그래서 폴링을 없애지 않았다).
    if (!res.ok || !res.body) { scheduleStreamRetry(); return; }
    streamAlive = true;
    openedAt = Date.now();   // #2041 — 되돌리기는 '붙었나'가 아니라 '붙어서 살았나'로(아래 finally)
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const { events, rest } = parseSse(buf);
      buf = rest;
      if (gen !== notifyGen) break;                      // 매인 곳이 바뀌었다 — 끊기 직전에 들어온 옛 곳의 사건은 띄우지 않는다
      const prefs = notifyPrefs();
      for (const ev of events) {
        if (guest?.onEvent(ev)) continue;   // #6707 서버가 이 기기를 부른다(배너가 아니다)
        const hit = streamEvent(ev, streamSeen, prefs);
        if (!hit) continue;
        streamSeen.add(hit.key);
        while (streamSeen.size > SEEN_MAX) streamSeen.delete(streamSeen.values().next().value);
        showBanner({ ...bannerFor(hit, process.platform), event: { ...hit, gw } });   // #5701 받아 온 곳 — 누르면 그곳 기준으로 간다(bannerHome)
      }
    }
  } catch { /* 끊김·타임아웃·게이트웨이 재시작 — 아래에서 다시 붙는다 */ }
  finally {
    streamAlive = false;
    if (streamCtl === ctl) streamCtl = null;
    // ⚠ #2041 — 붙었다는 사실이 아니라 **버틴 시간**으로 백오프를 되돌린다. 붙자마자 끊는 서버에
    //  성공으로 되돌리면 초당 한 번씩 재접속한다(웹 셸에서 20초에 19번 실측).
    if (stableStream(openedAt ? Date.now() - openedAt : 0)) streamTries = 0;
    scheduleStreamRetry();
  }
}

/** 재연결 예약 — 지수 백오프. 게이트웨이가 재시작 중일 때 초당 재접속으로 때리지 않는다. */
function scheduleStreamRetry() {
  if (quitting || streamTimer) return;
  const wait = reconnectDelay(streamTries++);
  streamTimer = setTimeout(() => { streamTimer = null; void connectNotifyStream(); }, wait);
  if (streamTimer.unref) streamTimer.unref();
}

/**
 * 한 번의 폴 — 세션 목록을 받아 직전 스냅샷과 견주고, 생긴 사건만 배너로 띄운다.
 *  ⚠ 준비 안 됐거나(설치·로그인 전) 토큰이 없으면 **기준선을 버린다** — 다시 로그인했을 때 그 사이 사건이
 *   한꺼번에 되살아나지 않게(콜드스타트로 되돌린다). 반대로 네트워크 실패는 기준선을 **유지**한다(다음 폴에서 이어 본다).
 */
async function pollNotifications() {
  if (notifyPolling) return;
  const auth = await notifyConnection();
  if (!auth) { notifySnapshot = null; personSeen = null; personSince = null; boundWs = null; streamSeen.clear(); notifyPrefsCache = { ...NOTIFY_DEFAULTS }; return; }
  const gw = auth.gw.replace(/\/+$/, "");
  notifyPolling = true;
  const gen = notifyGen;                                 // #4054 — 이 폴이 떠난 매인 곳의 세대
  try {
    const res = await fetch(`${gw}/api/ui/terminal/sessions`, {
      headers: auth.headers,
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return;                               // 401 은 watchTokenRejection 이 따로 처리한다
    const data = await res.json();
    const next = snapshotSessions(data && data.sessions);
    if (gen !== notifyGen) return;                       // 그 사이 매인 곳이 바뀌었다 — 옛 곳의 목록을 새 기준선으로 쓰지 않는다
    await pollPersonFeed(gw, auth.headers, gen);                // 설정·사람 알림을 함께 받아 온다(설정이 아래 판정에 바로 쓰인다)
    if (gen !== notifyGen) return;
    const prefs = notifyPrefs();
    const events = diffSessions(notifySnapshot, next, prefs, boundWs);   // #4054 — 이 목록은 매인 워크스페이스의 것
    notifySnapshot = next;                               // ★ 기준선은 스트림 유무와 무관하게 늘 갱신한다 —
    //  연결이 끊기는 순간 폴링이 그 자리에서 이어받아야 하는데, 기준선이 낡아 있으면 그 사이 전이를 통째로
    //  놓치거나(오래된 스냅샷과 비교) 과거를 한꺼번에 다시 띄운다.
    //  스트림이 살아 있으면 배너는 그쪽이 만든다 · #5701 받아 온 곳(gw)을 붙여서 — 누르면 그곳 기준으로 간다(bannerHome)
    if (!streamAlive) for (const b of planBanners(events.map((e) => ({ ...e, gw })), undefined, process.platform)) showBanner(b);
  } catch { /* 게이트웨이가 꺼졌거나 네트워크가 끊겼다 — 기준선을 남기고 다음 폴에서 이어 본다 */ }
  finally {
    notifyPolling = false;
    //  옛 곳으로 떠난 폴이 막 끝났다 — 초기화가 부른 새 곳의 폴은 이 폴에 막혀 건너뛰었을 수 있으니 한 번 더 부른다.
    if (gen !== notifyGen) setTimeout(() => void pollNotifications(), 0);
  }
}

/**
 * 사람이 나를 부른 것(멘션·댓글·담당) — 판정은 서버가 한다(/api/ui/notify/feed). 앱은 커서를 들고 다니며
 *  새로 온 것만 띄운다. **커서 전진은 성공했을 때만** 한다 — 실패했는데 전진시키면 그 사이 알림이 영영 사라진다.
 */
async function pollPersonFeed(gw, headers, gen) {
  const url = `${gw}/api/ui/notify/feed` + (personSince ? `?since=${encodeURIComponent(personSince)}` : "");
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) return;                                 // 구 게이트웨이엔 이 엔드포인트가 없다(404) — 조용히 넘긴다
  const data = await res.json();
  if (gen !== notifyGen) return;                       // #4054 — 옛 곳의 설정·커서·표시를 초기화 뒤에 되써 넣지 않는다
  // 서버가 실어 보낸 알림 설정을 캐시에 반영한다(왕복을 하나 더 만들지 않는다).
  if (data && data.prefs && typeof data.prefs === "object") notifyPrefsCache = { ...NOTIFY_DEFAULTS, ...data.prefs };
  //  #4054 — 매인 워크스페이스의 표시(이름). 구 게이트웨이는 안 싣는다 → 받던 값을 유지한다(없으면 종전 배너).
  if (data && data.workspace) boundWs = wsLabelOf(data.workspace) || boundWs;
  const events = pickPersonEvents(data && data.items, personSeen, notifyPrefs(), boundWs);
  if (!personSeen) personSeen = new Set();             // 첫 폴 = 기준선(위 pickPersonEvents 가 이미 빈 배열을 줬다)
  rememberSeen(personSeen, events);
  personSince = (data && data.now) || personSince;     // 서버 시계를 쓴다 — 앱 시계와 어긋나도 사건을 건너뛰지 않게
  for (const b of planPersonBanners(events.map((e) => ({ ...e, gw })), undefined, process.platform)) showBanner(b);   // #5701 받아 온 곳을 붙여서
}

// ── 라이블리 화면 = 웹 UI 창 (web-shell.mjs) ────────────────────────────────
// 게이트웨이가 서빙하는 /ui/ 를 **그대로** 싣는다 — 화면 코드를 앱에 두지 않는다. 앱이 보태는 건 토큰 주입(preload/web.cjs)·
//  창 열기 규칙(같은 출처=앱 안 새 창, 바깥=브라우저)·401 감지(토큰 거부→로그인 창)·«이 컴퓨터 설정» 다리(livelyDesktop.computer)다.
/**
 * 사람이 '창 열기' 를 눌렀을 때(트레이 · dock · 두 번째 실행) — **창은 하나다**(#5965 2026-12-07):
 *  로그인됐으면 워크스페이스 화면, 아니면 로그인 창. 이 컴퓨터 설정이 끝났는지는 보지 않는다(그건 그 화면 안의 설정 칸이다).
 *  ★ 로그인된 사람에게 로그인 창을 띄우는 길은 없다 — 워크스페이스 화면을 못 열면 그 사유를 그 창이 말한다(did-fail-load).
 */
function showMain() {
  if (!signedInOf(state)) return showSignIn();
  // 계정으로 로그인했고 아직 아무것도 싣지 않았다 — 계정 홈이 아니라 워크스페이스로 곧장 들어간다(지난번 곳 → 하나뿐인 곳 → 홈).
  //  앱 주소(lively://open)를 처리하는 중이면 그 길이 창을 연다 — 여기서 또 열면 지난번 곳과 누른 곳이 겹친다.
  if (selectedGatewayUrl && !appLoaded.url) { if (!linkBusy) void openSignedIn().catch(() => { /* 사유는 그 창이 말한다 */ }); return appWin; }
  showApp();
  return appWin;
}
/** 워크스페이스 창을 만든다(싣지는 않는다 — 무엇을 실을지는 부른 쪽이 정한다). */
function createAppWindow() {
  if (appWin && !appWin.isDestroyed()) return { ok: true };
  {
    const b = loadAppBounds();
    appWin = new BrowserWindow({
      ...b, ...frameOptions(process.platform, osTheme()), minWidth: APP_WINDOW_MIN.width, minHeight: APP_WINDOW_MIN.height, title: channelTitle("라이블리"), show: false,
      backgroundColor: loadWebBg(),   // #1683 — 지난번 웹 화면의 실제 배경색(테마 선택 반영)으로 시작한다
      autoHideMenuBar: true,   // Windows·Linux: 메뉴 막대를 숨긴다(Alt 로 나온다) — 웹 화면 위에 File/Edit 줄이 얹히면 웹이 아니다
      webPreferences: {
        preload: WEB_PRELOAD,
        contextIsolation: true, nodeIntegration: false, sandbox: true,   // 원격 페이지다 — 로그인 창보다 더 믿지 않는다
        // 브라우저 서피스(#1829) — 웹 UI 가 `<webview>` 로 남의 사이트를 앱 안에 띄울 수 있게 한다(iframe 은 XFO 에 막힌다).
        //  ⚠ 켠다고 페이지가 마음대로 하는 게 아니다 — 붙는 순간 will-attach-webview 가 preload 를 떼고 node·격리·파티션을
        //   강제한다(browser-surface.mjs). 그 훅이 없으면 이 한 줄은 XSS→RCE 승격 통로가 된다.
        webviewTag: true,
      },
    });
    // 첫 그림이 준비되면 보인다. 게이트웨이가 느리면 1.5초 뒤엔 빈 창이라도 띄운다(아무것도 안 뜨면 "안 열린다" 로 보인다).
    //  그 사이에 앱을 종료했으면 띄우지 않는다(#6922 — 창 없이 남아 작업만 돌본다).
    const fallback = setTimeout(() => { if (appWin && !appWin.isDestroyed() && !appWin.isVisible() && !quitter.staying()) appWin.show(); }, 1500);
    appWin.once("ready-to-show", () => { clearTimeout(fallback); if (appWin && !appWin.isDestroyed() && !quitter.staying()) appWin.show(); });
    // 로그인 창과 같은 수명 규약 — 닫아도 앱은 트레이에 남는다(노드 리모컨이 사라지면 안 된다).
    //  ⌘W(기본 메뉴 Window ▸ Close)도 여기로 온다. 전체화면이면 풀고 숨긴다(#5791 — 안 풀면 까만 화면만 남았다).
    appWin.on("close", (e) => { saveAppBounds(); if (!quitting) { e.preventDefault(); hideWindow(appWin); } });
    appWin.on("hide", () => scheduleAutoApply());
    appWin.on("show", () => {
      if (autoApplyTimer) { clearTimeout(autoApplyTimer); autoApplyTimer = null; }
      void reloadIfStale();   // #1841 — 창은 닫아도 안 죽는다. 다시 보일 때 낡았으면 스스로 다시 싣는다.
    });
    appWin.on("closed", () => { appWin = null; appLoaded = { url: null, token: null }; hashNav.failed(); serverLate.stop(); aiLoginSlot.abort(); });   // 결과를 받을 화면이 없다 — 도는 AI 로그인(#6015)을 멈춘다
    appWin.on("moved", saveAppBounds);
    appWin.on("resized", saveAppBounds);
    // 못 실었으면(게이트웨이 다운·주소 오류·오프라인) 그 사유를 **이 창에서** 말한다 — 종전엔 설치 창의 카드로 돌아갔는데 그 창은 이제 없다.
    //  -3(ERR_ABORTED)은 리다이렉트·중복 로드의 부수 신호라 오류가 아니다.
    appWin.webContents.on("did-fail-load", (_e, code, desc, failedUrl, isMainFrame) => {
      if (!isMainFrame || code === -3) return;
      serverLate.stop();
      hashNav.failed();   // 못 실은 창으로 가려던 알림 클릭은 버린다 — 나중에 성공한 로드가 그 옛 클릭으로 끌고 가지 않게(#3896)
      //  주소는 출처 + 경로만 싣는다(web-shell.shownUrl) — 세션 교환 주소의 일회용 코드가 대화상자 · 기록 · 화면으로 새지 않게.
      const line = `라이블리 화면을 열지 못했습니다 — ${desc || code} (${shownUrl(failedUrl || appLoaded.url)})`;
      appLoaded = { url: null, token: null };
      logLine({ stream: "raw", line });
      void loadFailed(line);
    });
    appWin.webContents.on("did-finish-load", () => {
      if (appWin && !appWin.isDestroyed()) hashNav.loaded(appWin.webContents);   // 싣는 도중 누른 알림 — 다 실린 지금 그 화면으로(#3896)
      if (appWin && !appWin.isDestroyed()) void serverLate.finished(appWin.webContents);
    });
    // #4054 — did-finish-load 시점엔 isLoadingMainFrame() 이 **아직 참**이다(실측 43.3.0: finish 에서 참 → 곧이은 did-stop-loading 에서 거짓).
    //  그 틈에 누른 클릭은 대기로 가는데 그 대기를 풀 did-finish-load 는 다시 오지 않는다 — 멈춘 순간에도 한 번 더 푼다(loaded 는 기다리는 것이 있을 때만 움직인다).
    //  실패한 로드는 did-fail-load 가 먼저 대기를 버리므로 여기서 엉뚱한 화면으로 가지 않는다.
    appWin.webContents.on("did-stop-loading", () => {
      if (appWin && !appWin.isDestroyed()) hashNav.loaded(appWin.webContents);
      flushSettings();   // 트레이의 «이 컴퓨터 설정…» — 화면이 다 실린 지금 그 칸을 펴게 한다
    });
    // 사람이 웹에서 **다른 워크스페이스로 옮겨 갔나**(#2215) — 웹뷰만 옮겨가고 이 PC 의 로컬(토큰·노드·MCP)은
    //  그대로라 조용히 어긋난다. 해시 라우팅이라 in-page 도 함께 듣는다(둘 다 같은 자리로 보낸다).
    appWin.webContents.on("did-navigate", (_e, navUrl, status) => {
      serverLate.navigated(status);
      void offerWorkspaceRebind(navUrl);
      // 이 창이 계정 서버의 **로그인 화면**에 다다랐다 — 계정 세션이 죽었다는 신호다. 앱은 그 화면을 쓰지 않는다(로그인은 브라우저에서 한다).
      if (accountLoginNavigation(navUrl, webOrigin(cloudUrl()))) { void accountSessionLost(); return; }
      if (!pendingWorkspace || !accountHomeNavigation(navUrl, webOrigin(cloudUrl()))) return;
      const next = pendingWorkspace;
      pendingWorkspace = null;
      void enterWorkspaceInApp(next.id, next.hash).catch((err) => enterFailed(err, null));
    });
    appWin.webContents.on("did-navigate-in-page", (_e, navUrl, isMainFrame) => {
      if (isMainFrame) void offerWorkspaceRebind(navUrl);
    });
  }
  return { ok: true };
}
/**
 * 워크스페이스 창을 보인다 — **로그인된 사람만**(web-shell.signedInOf). 이 컴퓨터 설정(CLI · 키트 · 노드)이 끝났는지는 보지 않는다.
 *  계정으로 들어온 판은 보던 곳(계정 홈 또는 워크스페이스)을, 회사 서버에 직접 로그인한 판은 그 서버를 그 토큰으로 싣는다.
 */
function showApp() {
  if (!signedInOf(state)) return { ok: false, error: "로그인이 필요합니다." };
  quitter.back();
  const displayGateway = selectedGatewayUrl || state.gatewayUrl;
  const url = selectedGatewayUrl === cloudUrl() ? `${cloudUrl()}/home` : webUiUrl(displayGateway);
  if (!url) return { ok: false, error: "게이트웨이 주소가 없습니다." };
  //  #6238 — 회사 서버의 사람 로그인이 있으면 토큰을 넣지 않는다(서버가 이 창을 사람으로 본다 · preload 가 옛 토큰도 지운다).
  const token = selectedGatewayUrl || state.gatewaySession ? null : readTrim(join(LIVELY_DIR, "token"));
  if (token) watchTokenRejection(state.gatewayUrl);
  else if (!selectedGatewayUrl && state.gatewaySession) watchTokenRejection(state.gatewayUrl);   // #6238 사람 로그인 판도 거부를 본다
  const made = createAppWindow();
  if (!made.ok) return made;
  // 주소나 토큰이 바뀌었으면(다른 게이트웨이·다시 로그인) 다시 싣는다 — preload 가 문서 시작 때 새 토큰을 넣는다.
  //  ⚠ loadURL 의 거절을 받아 둔다 — 안 받으면 게이트웨이가 꺼져 있을 때 unhandled rejection 이 uncaughtException 으로 올라가
  //   오류 대화상자가 뜬다. 실패의 처리는 did-fail-load 한 곳이 한다(사유 + 다시 시도).
  if (appLoaded.url !== url || appLoaded.token !== token) { appLoaded = { url, token }; appWin.loadURL(url).catch(() => { /* did-fail-load 가 처리 */ }); }
  appWin.show(); appWin.focus();
  return { ok: true };
}
/**
 * 서버가 글자만으로 돌려준 오류 화면(#6707 server-late.mjs)을 다시 연다. 한 번만 쓰는 교환 주소에서 멈췄으면 그 주소를 다시 부르지 않고 새 주소를 받아 들어간다
 *  (앞의 요청이 서버에는 닿아 그 주소를 이미 써 버렸을 수 있다). 앱에서 시작한 로그인의 첫 입장이었으면 그 표시도 이어 준다(#6066).
 */
const serverLate = createServerLate({
  again() {
    if (!appWin || appWin.isDestroyed()) return;
    const at = workspaceExchange(appWin.webContents.getURL(), webOrigin(cloudUrl())), id = at && workspaceIdFor(at.gatewayUrl);
    if (!id) { appWin.webContents.reload(); return; }
    appLoginArmed = appLoginGateway === at.gatewayUrl;
    void enterWorkspaceInApp(id, new URL(at.exchangeUrl).hash || null).catch((err) => enterFailed(err, null));
  },
  giveUp(status) {
    const line = `라이블리 화면을 열지 못했습니다 — 서버 오류 ${status} (${shownUrl(appWin?.webContents.getURL())})`;
    appLoaded = { url: null, token: null };
    logLine({ stream: "raw", line });
    void loadFailed(line);
  },
});
/** 워크스페이스 화면을 못 실었다 — 그 창 위에 사유를 보이고 [다시 시도] 를 준다. 겹쳐 뜨지 않는다(싣기가 여러 번 실패해도 창은 하나). */
let loadFailAsking = false;
async function loadFailed(line) {
  if (loadFailAsking) return;
  loadFailAsking = true;
  try {
    const parent = appWinVisible() && !appWin.isMinimized() ? appWin : null;
    const opts = { type: "error", message: "라이블리 화면을 열지 못했습니다.", detail: `${line}\n\n네트워크와 서버 상태를 확인한 뒤 다시 시도하세요.`, buttons: ["다시 시도", "닫기"], defaultId: 0, cancelId: 1, noLink: true };
    const r = await (parent ? dialog.showMessageBox(parent, opts) : dialog.showMessageBox(opts)).catch(() => ({ response: 1 }));
    if (r.response === 0) showMain();
    else if (appWin && !appWin.isDestroyed() && !appLoaded.url) hideWindow(appWin);   // 빈 창을 세워 두지 않는다 — 트레이의 «라이블리 열기» 가 다시 싣는다
  } finally { loadFailAsking = false; }
}
/** 워크스페이스 창이 계정 서버의 로그인 화면에 다다랐다 — 세션이 정말 죽었는지 확인하고, 죽었으면 지우고 로그인 창으로 간다. */
async function accountSessionLost() {
  let alive = null;
  try { alive = await accountCookie(cloudUrl()); } catch { return; }   // 못 물었다(네트워크) — 판정하지 않는다
  if (alive) return;                                                    // 세션은 멀쩡하다 — 그 화면은 다른 사정이다
  await dropAccountSession();
  await refreshState();                                                 // → 로그인이 풀렸으면 syncWindows 가 화면을 내리고 로그인 창을 띄운다
  if (!signedInOf(state)) showSignIn();
}
/** 화면이 로그인 화면으로 가려 할 때(web-shell.loginBouncePlan) — 앱이 맡았으면 true, 종전대로 브라우저에 맡기면 false. */
let reentering = null, reenteredAt = 0;
function loginBounced(wc) {
  const plan = reentering ? "join" : loginBouncePlan({ account: !!state.accountLoggedIn, gateway: selectedGatewayUrl, loaded: !!appLoaded.url, last: reenteredAt, now: Date.now() });
  if (plan === "external") return false;
  if (plan === "ignore") return true;
  if (plan === "stop") {
    const line = `로그인을 확인하지 못했습니다 (${shownUrl(selectedGatewayUrl)})`;
    appLoaded = { url: null, token: null };
    logLine({ stream: "raw", line });
    void loadFailed(line);
    return true;
  }
  const main = !!appWin && !appWin.isDestroyed() && wc === appWin.webContents;
  if (!reentering) reentering = reenterWorkspace(main ? wc.getURL() : appWin && !appWin.isDestroyed() ? appWin.webContents.getURL() : "").finally(() => { reentering = null; });
  //  따로 연 창(터미널 등)은 앱이 다시 들어간 뒤 그 자리에서 새로 싣는다.
  if (!main) void reentering.then((ok) => { if (ok && !wc.isDestroyed()) wc.reload(); });
  return true;
}
/** 보던 워크스페이스에 계정 세션으로 다시 들어간다 — 보던 자리(해시)를 지킨다. 들어갔으면 true. */
async function reenterWorkspace(from) {
  const gw = selectedGatewayUrl, id = workspaceIdFor(gw);
  if (!id) { showAccountHome(); return false; }
  let hash = null;
  try { const u = new URL(from); if (u.origin === webOrigin(gw) && u.hash.length <= 500 && /^#\/[A-Za-z0-9_./?:=&%+-]+$/.test(u.hash)) hash = u.hash; } catch { /* 보던 자리를 모른다 */ }
  appLoginArmed = appLoginGateway === gw;
  try { await enterWorkspaceInApp(id, hash); reenteredAt = Date.now(); return true; }
  catch (err) {
    if (err && (err.code === "session" || err.code === "superseded")) return false;   // 로그인 창으로 갔거나 뒤의 입장이 이어 간다
    if (err && err.code === "refused") { showAccountHome(); void enterFailed(err, null); return false; }
    appLoaded = { url: null, token: null };
    void loadFailed(String((err && err.message) || err));
    return false;
  }
}
/**
 * 낡은 화면 자가복구 (#1841) — 창이 다시 보일 때 게이트웨이 자산 세대가 바뀌었으면 다시 싣는다.
 *
 *  ⚠ 이게 없으면 앱은 **처음 뜬 판을 영영 들고 있다**. 창을 닫아도 죽지 않고(위 close 훅이 hide 만 한다),
 *   다시 열 때 showApp() 이 주소·토큰이 같으면 loadURL 을 건너뛰기 때문이다. 실측(2026-08-21):
 *   앱이 든 세대 7964959ed50d, 서버 882a0a3d262e — 그 사이 dev 에 올라간 변경이 앱에는 하나도 안 보였다.
 *
 *  웹에도 같은 자가복구가 있다(web/gen-watch.ts, visibilitychange). 둘 다 두는 이유:
 *   웹 쪽은 **이미 낡은 판에는 그 코드가 없어서** 한 번은 사람이 새로고침해야 한다. 여기(메인 프로세스)는
 *   페이지 내용과 무관하게 돌아서 그 첫 한 번까지 메꾼다.
 *
 *  실패는 조용히 넘긴다 — 게이트웨이가 꺼져 있거나 오프라인이면 그냥 지금 화면을 그대로 둔다.
 */
let lastGen = null;
async function reloadIfStale() {
  const gateway = selectedGatewayUrl || state.gatewayUrl;
  if (!appWin || appWin.isDestroyed() || !gateway || gateway === cloudUrl()) return;
  const base = String(gateway).replace(/\/+$/, "");
  let v = null, policy = "auto";
  try {
    const r = await fetch(`${base}/ui/__gen`, { cache: "no-store" });
    if (!r.ok) return;
    const j = await r.json();
    v = typeof j?.v === "string" ? j.v : null;
    // 정책은 게이트웨이가 정한다(#2126, src/web.ts assetReloadPolicy) — 고객사 박스는 notify 가 기본이라
    //  여기서 말없이 다시 싣지 않는다. 그 박스의 화면(web/gen-watch.ts)이 배너를 띄우고 사람이 누른다.
    //  ⚠ 필드가 **아예 없으면 구 게이트웨이**다. 그 박스의 웹 자산에는 배너를 띄울 코드가 없으므로,
    //   여기서 안 실으면 앱은 처음 뜬 판을 영영 들고 있게 된다(#1841 이 고친 바로 그 증상) → 종전 동작을 지킨다.
    policy = j?.reload === undefined ? "auto" : (j.reload === "auto" ? "auto" : "notify");
  } catch { return; }
  if (!v) return;
  if (policy === "auto" && lastGen && lastGen !== v) { try { appWin.webContents.reload(); } catch { /* 창이 사라졌으면 그만 */ } }
  lastGen = v;
}

function loadAppBounds() {
  const opts = { defaultSize: APP_WINDOW_DEFAULT, minSize: APP_WINDOW_MIN };
  try { return normalizeBounds(JSON.parse(readFileSync(APP_BOUNDS_FILE, "utf8")), workAreas(), opts); }
  catch { return normalizeBounds(null, workAreas(), opts); }
}
function saveAppBounds() { saveBoundsOf(appWin); }
/** 이 창의 크기·자리를 적는다 — 워크스페이스 창과 로그인 창이 같은 기록을 쓴다. */
function saveBoundsOf(w) {
  try {
    if (!w || w.isDestroyed() || w.isMinimized() || w.isFullScreen()) return;
    const b = pickBounds(w.getNormalBounds ? w.getNormalBounds() : w.getBounds());
    if (!b) return;
    mkdirSync(LIVELY_DIR, { recursive: true });
    writeFileSync(APP_BOUNDS_FILE, JSON.stringify(b));
  } catch { /* 저장 실패는 치명이 아니다 */ }
}
/**
 * 게이트웨이가 우리 토큰을 거부하면(회수·만료 — `/api/ui/*` 401) 로그인 창으로 돌아가 다시 로그인하게 한다.
 *  응답을 바꾸지 않고 **보기만** 한다. 게이트웨이 주소마다 한 번 건다(같은 세션에 다시 걸면 교체된다).
 */
let watchingGateway = null;
function watchTokenRejection(gatewayUrl) {
  if (watchingGateway === gatewayUrl) return;
  const filter = tokenWatchFilter(gatewayUrl);
  if (!filter) return;
  watchingGateway = gatewayUrl;
  session.defaultSession.webRequest.onHeadersReceived(filter, (details, cb) => {
    cb({});
    if (!isTokenRejection(details, gatewayUrl)) return;
    //  #6238 회사 서버의 사람 로그인으로 연 창이면 그 세션을 확인한다(거부면 토큰 판으로 되돌린다).
    if (!selectedGatewayUrl && state.gatewaySession) { void verifySessionAfter401(gatewayUrl); return; }
    // ⚠ 401 을 그대로 믿지 않는다(#1541 실측: 원준님 맥 — 유효한 토큰인데 어떤 웹 요청 하나의 401 로 '만료' 오판
    //  → 재로그인은 CLI 가 "이미 로그인됨"으로 즉시 끝나 파일이 안 바뀌고 → 오판 플래그가 영영 안 풀리는 루프).
    //  onHeadersReceived 는 그 요청이 bearer 를 실었는지도 모른다(무인증 요청의 401 일 수 있다). 그래서 감지는
    //  후보일 뿐이고, **메인이 파일 토큰으로 /api/ui/me 를 직접 쳐서** 진짜 거부일 때만 로그인 창으로 보낸다.
    void verifyTokenAfter401(gatewayUrl);
  });
}
let verifyingToken = false;
async function verifyTokenAfter401(gatewayUrl) {
  const tok = readTrim(join(LIVELY_DIR, "token"));
  if (!tok || rejectedToken === tok || verifyingToken) return;   // 부재(로그아웃 직후)·이미 판정·검증 중이면 무시
  verifyingToken = true;
  try {
    const res = await fetch(`${String(gatewayUrl).replace(/\/+$/, "")}/api/ui/me`, {
      headers: { Authorization: `Bearer ${tok}` }, signal: AbortSignal.timeout(8000),
    });
    if (res.status !== 401) return;   // 우리 토큰은 멀쩡하다 — 그 401 은 다른 요청의 사정(무인증·전용 게이트 등)
    rejectedToken = tok;
    logLine({ stream: "raw", line: "게이트웨이가 로그인 토큰을 거부했습니다(만료 또는 회수) — 다시 로그인이 필요합니다." });
    void refreshState();   // → 로그인이 풀린다(계정 세션이 없으면) → syncWindows 가 웹 창을 내리고 로그인 창을 띄운다
  } catch { /* 네트워크 실패 = 판정 불가 — 거짓 '만료'가 판정 불가보다 나쁘다. 다음 401 에서 다시 검증한다. */ }
  finally { verifyingToken = false; }
}
// 브라우저 서피스(#1829)의 세션 — 남의 사이트 전용 저장소. 한 번만 채비한다(파티션이 하나라 세션도 하나).
//  ① UA 에서 임베디드 표식을 뗀다(보험 — 실측상 지금 막히는 건 없다) ② 권한은 전부 거부(카메라·마이크·위치…).
//  ⚠ app ready 전에 부르면 안 된다(session.fromPartition 이 죽는다) — 그래서 부착 훅에서 지연 생성한다.
let surfaceSessionReady = false;
//  #6238 이 칸에 라이블리 로그인 쿠키를 가진 주소들 — 켤 때 쿠키를 훑고, 새로 생기면 더한다(surfaceMarkTarget learnedHosts).
const surfaceLivelyHosts = new Set();
function browserSurfaceSession() {
  const s = session.fromPartition(BROWSER_SURFACE_PARTITION);
  if (!surfaceSessionReady) {
    surfaceSessionReady = true;
    // 웹 칸의 문서와 그 팝업에만 적용한다. 라이블리 본창은 별도 세션이다.
    s.registerPreloadScript({ type: "frame", filePath: join(HERE, "..", "preload", "proton-web.cjs") });
    if (process.platform === "win32") {
      s.registerPreloadScript({ type: "frame", filePath: join(HERE, "..", "preload", "windows-passkey.cjs") });
    }
    s.on("select-webauthn-account", createPasskeyChooser((frame, starting) => {
      const wc = webContents.fromFrame(frame);
      return wc && wc.session === s && (!starting || wc.isFocused()) ? surfaceOwnerWindow(wc) : null;
    }, (owner, options) => dialog.showMessageBox(owner, options)));
    // UA 는 스톡 Electron UA 그대로 둔다(고쳐 쓰지 않는다) — #5023. UA 문자열을 재작성하면 Cloudflare Turnstile 이
    //  600010 으로 막는다(UA 와 클라이언트 힌트가 어긋나 위장으로 읽힘). 상세·근거는 browser-surface.mjs 「UA」 머리말.
    // 요구를 조용히 삼키지 않고 거부한다. 사람이 허용하는 흐름이 생기면 surfacePermissionAllowed 를 그때 넓힌다.
    try { s.setPermissionRequestHandler((_wc, permission, cb) => cb(surfacePermissionAllowed(permission))); } catch { /* 비치명 */ }
    try { s.setPermissionCheckHandler((_wc, permission) => surfacePermissionAllowed(permission)); } catch { /* 비치명 */ }
    // ④ #6238 — 이 칸에서 라이블리 주소로 가는 요청엔 «AI 웹 칸» 표시를 붙인다(서버가 이 칸의 세션을 «사람만» 하는 일에서 사람으로 보지 않게 ·
    //  src/auth/ai-surface.ts). 페이지 스크립트는 이 단계의 머리줄을 바꾸지 못한다. 남의 사이트엔 붙이지 않는다(surfaceMarkTarget).
    try {
      s.webRequest.onBeforeSendHeaders((details, cb) => {
        let mark = false;
        try { mark = surfaceMarkTarget(details.url, { gateways: [state.gatewayUrl, selectedGatewayUrl], cloudUrl: safeCloudUrl(), learnedHosts: surfaceLivelyHosts }); } catch { mark = false; }
        if (mark) cb({ requestHeaders: { ...details.requestHeaders, [AI_SURFACE_HEADER]: "browser" } });
        else cb({});
      });
      //  앱이 아는 이름과 다른 이름으로 연 라이블리(사내 IP · localhost · 별칭)도 잡는다 — 그 칸이 라이블리 로그인 쿠키를 가진 주소를 익힌다.
      s.cookies.on("changed", (_e, cookie, _cause, removed) => { const h = !removed && learnedHostOf(cookie); if (h) surfaceLivelyHosts.add(h); });
      void s.cookies.get({}).then((list) => { for (const c of list) { const h = learnedHostOf(c); if (h) surfaceLivelyHosts.add(h); } }).catch(() => {});
    } catch (e) {
      //  이 표시가 없으면 이 칸의 라이블리 로그인이 «사람» 으로 통과한다 — 삼키지 않고 남긴다.
      logLine({ stream: "raw", line: `AI 웹 칸 표시를 걸지 못했습니다(${String((e && e.message) || e).slice(0, 120)}) — 이 칸의 라이블리 로그인은 사람으로 보일 수 있습니다.` });
    }
    void reloadInstalledExtensions(s);   // ③ 저장해 둔 확장을 다시 건다 — Electron 은 확장을 기억하지 않는다
  }
  return s;
}

// 서피스 안의 webContents 인가 — `<webview>` 게스트, 그리고 **그 게스트가 연 팝업 창**(#5025).
//  ⚠ 팝업 창은 getType() 이 "window" 라 webview 판정만 하면 웹 UI 규칙(openTargetFor)에 걸린다 — 게이트웨이 밖 이동을
//   전부 시스템 브라우저로 던져서 구글 로그인 창이 첫 이동에서 죽는다. 그래서 **세션**으로 가른다: window.open 으로 연 창은
//   opener 의 저장소에서 태어나고(opener 가 살려면 같은 브라우징 인스턴스여야 한다), opener 없이 새로 짓는 창엔
//   surfacePopupWebPreferences 가 파티션을 준다. 세션이 아직 없으면 게스트도 팝업도 있을 수 없다 — 웹 UI 창마다 서피스 세션을 깨우지 않는다.
function isSurfaceContents(wc) {
  if (wc.getType() === "webview") return true;
  return surfaceSessionReady && wc.session === browserSurfaceSession();
}

// 서피스 팝업 창 — **우리가 지은 것만** 센다(상한 판정). 페이지가 정할 수 있는 값(show 등)으로 세면 숨은 창으로 상한을 피한다.
const surfacePopups = new Set();
// 새 창 문의 기록 장부 — 탭 가족(웹 칸 탭 + 거기서 이어 열린 팝업) 단위. 팝업마다 따로 세면 팝업이 또 여는 사슬이 상한을 피한다.
const surfaceLedger = createOpenLedger();

// 서피스 webContents 의 주인 창 — 게스트면 그 게스트를 품은 앱 창, 팝업이면 그 팝업 창 자신.
function surfaceOwnerWindow(wc) {
  try {
    const w = BrowserWindow.fromWebContents(wc.hostWebContents || wc);
    return w && !w.isDestroyed() ? w : null;
  } catch { return null; }
}

// 사람이 그 앱 창을 쓰고 있나 — 새 창 문의 첫 조건(뒤에 깔린 창·AI 혼자 도는 탭이 사람 화면에 창을 띄우지 않게).
function surfaceHostFocused(wc) {
  const owner = surfaceOwnerWindow(wc);
  return !!owner && owner.isFocused();
}

// 서피스가 연 팝업 창을 **우리가** 짓는다(setWindowOpenHandler 의 createWindow). 페이지의 기능 문자열은 크기 말고는 버린다 —
//  frame·modal·show·alwaysOnTop 같은 값을 그대로 받으면 남의 페이지가 «닫기 없는 모달 창» · «숨은 창» 을 만든다(surfacePopupWindowSpec).
//  주인 창 위에 떠서 사람이 로그인 창을 뒤로 잃지 않는다. 제목 앞엔 실제 호스트 — 주소줄이 없는 창이라 어디인지 보이게.
function createSurfacePopup(opener, url, options) {
  const owner = surfaceOwnerWindow(opener);
  const area = (owner ? screen.getDisplayMatching(owner.getBounds()) : screen.getPrimaryDisplay()).workArea;
  const guest = options && options.webContents;
  //  webPreferences 는 guest 가 있어도 다시 준다 — 기존 webContents 로 창을 지으면 Electron 이 이 값으로 설정을 **새로 덮는다**
  //  (v43.3.0 CreateFromWebPreferences → SetFromDictionary: 비우고 다시 채움). 빼면 격리가 Electron 기본값으로 돌아간다.
  const win = new BrowserWindow({
    ...surfacePopupWindowSpec(options, area),
    ...(owner ? { parent: owner } : {}),
    webPreferences: surfacePopupWebPreferences(),
    ...(guest ? { webContents: guest } : {}),
  });
  surfacePopups.add(win);
  surfaceLedger.adopt(win.webContents, opener);   // 이 팝업이 또 여는 창도 같은 가족의 빈도로 센다
  let wasFocusedOnClose = false;
  win.on("close", () => { wasFocusedOnClose = win.isFocused(); });
  win.once("closed", () => {
    surfacePopups.delete(win);
    if (!wasFocusedOnClose) return;
    // macOS 창 닫기가 끝난 뒤에 주인 창을 보인다. 이미 다른 창으로 이동했으면 그대로 둔다.
    setImmediate(() => {
      if (!quitting) restoreSurfacePopupOwner(owner, BrowserWindow.getFocusedWindow());
    });
  });
  // 지은 뒤에도 페이지는 창을 못 옮기고·못 키우고(moveTo·resizeTo → content-bounds-updated) 닫기를 못 막는다(beforeunload).
  win.webContents.on("content-bounds-updated", (e) => e.preventDefault());
  win.webContents.on("will-prevent-unload", (e) => e.preventDefault());
  const retitle = (u, t) => { if (!win.isDestroyed()) win.setTitle(surfacePopupTitle(u, t)); };
  retitle(url, "");   // 첫 제목 전부터 출처를 보인다(빈 창에 쓴 거짓 제목 대비)
  win.on("page-title-updated", (e, title) => { e.preventDefault(); retitle(win.webContents.getURL(), title); });
  win.webContents.on("did-navigate", (_e, navUrl) => retitle(navUrl, win.webContents.getTitle()));
  if (!guest) void win.loadURL(url).catch(() => { /* 못 연 주소 — 빈 창이 남고 사람이 닫는다 */ });
  return win.webContents;
}

// ── 브라우저 확장(애드온) (#1829) ────────────────────────────────────────────
// 확장은 **서피스 세션에만** 건다. 게이트웨이 UI 세션(우리 토큰이 있는 곳)에 걸면 남의 확장 코드가 그 문맥에서 돈다.
//  실측: 순정 loadExtension 으로 MV3 content script·service worker·declarativeNetRequest 차단이 다 된다.
//  우리가 메우는 건 셋뿐 — 정적 룰셋 활성화 · .crx 해제 · 재시작 후 재로드(browser-extensions.mjs 머리말).
const EXT_DIR = join(LIVELY_DIR, EXTENSIONS_DIRNAME);
const EXT_LIST_FILE = join(EXT_DIR, INSTALLED_FILE);

function readInstalledExtensions() {
  try { return parseInstalled(readFileSync(EXT_LIST_FILE, "utf8")); } catch { return []; }
}
function writeInstalledExtensions(list) {
  try { mkdirSync(EXT_DIR, { recursive: true }); writeFileSync(EXT_LIST_FILE, serializeInstalled(list)); return true; }
  catch { return false; }
}

/**
 * 확장 하나를 세션에 건다 — 그리고 **정적 룰셋을 켠다**.
 *  ⚠ 이 두 번째 줄이 이 함수의 존재 이유다. Electron 은 매니페스트의 `"enabled": true` 를 반영하지 않아
 *   `getEnabledRulesets()` 가 빈 채로 남는다 → 광고차단 확장이 "설치는 됐는데 아무것도 안 막는" 상태가 된다.
 *   실측으로 확인: updateEnabledRulesets 를 부른 뒤에야 실제 차단이 시작된다.
 */
async function loadExtensionInto(sess, dir) {
  // 룰셋 shim 페이지를 먼저 심는다(멱등) — 로드 뒤에 쓰면 확장 오리진에서 못 읽는다.
  try { writeFileSync(join(dir, RULESET_SHIM_PAGE), RULESET_SHIM_HTML); } catch { /* 못 심으면 아래에서 로그만 남는다 */ }
  const ext = await sess.loadExtension(dir, { allowFileAccess: false });
  const ids = manifestRulesets(ext && ext.manifest);
  if (ids.length) {
    try {
      const on = await enableRulesetsFor(sess, ext, ids);
      if (!on.length) throw new Error("활성화 후에도 켜진 룰셋이 없습니다");
    } catch (e) {
      // ⚠ 조용히 넘기면 안 된다 — 사용자 눈엔 "설치됨" 인데 아무것도 안 막히는 상태가 된다.
      logLine({ stream: "raw", line: `확장 '${ext.name}' 의 차단 규칙을 켜지 못했습니다 — ${e && e.message ? e.message : e}` });
    }
  }
  return ext;
}

/**
 * 정적 룰셋을 켠다 — **확장 오리진의 숨은 창**에서 `chrome.declarativeNetRequest` 를 부른다.
 *  ⚠ 다른 길은 없다(실측 43.4.1): `session.serviceWorkers` 엔 실행 API 가 없고 `ServiceWorkerMain` 도
 *   `send`/`ipc`/`startTask` 뿐이라 남의 확장 워커에 코드를 넣을 수 없다. 그래서 우리가 심은 페이지를 띄운다.
 *  창은 서피스 파티션으로 띄운다 — 확장이 걸린 세션이 거기이기 때문이다.
 * @returns {Promise<string[]>} 실제로 켜진 룰셋 id 목록(빈 배열이면 안 켜진 것이다)
 */
async function enableRulesetsFor(sess, ext, ids) {
  const w = new BrowserWindow({
    show: false,
    webPreferences: { partition: BROWSER_SURFACE_PARTITION, contextIsolation: true, nodeIntegration: false },
  });
  try {
    await w.loadURL(`chrome-extension://${ext.id}/${RULESET_SHIM_PAGE}`);
    const out = await w.webContents.executeJavaScript(enableRulesetsScript(ids));
    return Array.isArray(out) ? out : [];
  } finally {
    if (!w.isDestroyed()) w.destroy();
  }
}

/**
 * `.crx`·`.zip` 을 설치 폴더에 푼다. **경로는 전부 safeEntryPath 를 통과한 것만** 쓴다 —
 *  남의 압축이라 `../` 로 설치 폴더 밖을 노릴 수 있다(zip slip). 통과 못 한 엔트리는 세고 버린다.
 * @returns {{written: number, dropped: number, skipped: number}}
 */
function unpackExtension(buf, destDir) {
  const zip = buf.subarray(crxZipOffset(buf));
  const { entries, dropped } = readZipEntries(zip);
  let written = 0, skipped = 0;
  for (const e of entries) {
    const target = join(destDir, e.path);
    if (e.dir) { mkdirSync(target, { recursive: true }); continue; }
    const data = readZipEntryData(zip, e);
    if (data == null) { skipped++; continue; }        // 모르는 압축 방식 — 억지로 풀지 않는다
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, data);
    written++;
  }
  return { written, dropped, skipped };
}

/**
 * 사람이 고른 확장 파일을 설치한다. **경로를 페이지가 정하지 못한다** — 여기서 네이티브 선택창을 띄운다.
 *  풀고 → 세션에 걸고 → 룰셋을 켜고 → 목록에 남긴다. 어디서 실패하든 푼 폴더를 지워 반쯤 설치된 상태를 남기지 않는다.
 */
async function installExtensionInteractive() {
  const sess = browserSurfaceSession();
  const r = await dialog.showOpenDialog({
    title: "확장 파일 고르기",
    properties: ["openFile"],
    filters: [{ name: "브라우저 확장", extensions: ["crx", "zip"] }],
  });
  if (r.canceled || !r.filePaths.length) return { ok: false, canceled: true };
  const file = r.filePaths[0];

  // 폴더 이름은 파일 이름에서 만든다(확장 id 는 로드해 봐야 안다) — 형태를 좁게 강제한다.
  const base = safeExtensionId(String(file.split(/[\\/]/).pop() || "").replace(/\.(crx|zip)$/i, "")) || "ext";
  const dir = join(EXT_DIR, `${base}-${Date.now().toString(36)}`);
  try {
    mkdirSync(dir, { recursive: true });
    const stats = unpackExtension(readFileSync(file), dir);
    if (!stats.written) throw new Error("압축 안에 파일이 없습니다");
    if (stats.dropped) logLine({ stream: "raw", line: `확장 압축에서 안전하지 않은 경로 ${stats.dropped}건을 버렸습니다.` });
    const ext = await loadExtensionInto(sess, dir);
    const list = readInstalledExtensions().filter((it) => it.id !== ext.id);
    list.push({ id: ext.id, dir, name: ext.name, version: ext.version || "" });
    writeInstalledExtensions(list);
    return { ok: true, id: ext.id, name: ext.name, version: ext.version || "" };
  } catch (e) {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* 지우기 실패는 비치명 */ }
    return { ok: false, error: e && e.message ? e.message : String(e) };
  }
}

/** 확장 제거 — **우리 목록에 있는 id 만.** 페이지가 임의 경로를 지우게 하지 않는다. */
function removeExtension(id) {
  const wanted = safeExtensionId(id);
  if (!wanted) return { ok: false, error: "확장 id 형식이 올바르지 않습니다." };
  const list = readInstalledExtensions();
  const hit = list.find((it) => it.id === wanted);
  if (!hit) return { ok: false, error: "설치 목록에 없습니다." };
  try { browserSurfaceSession().removeExtension(wanted); } catch { /* 안 걸려 있었을 수 있다 — 목록에서 빼는 게 본질 */ }
  try { rmSync(hit.dir, { recursive: true, force: true }); } catch { /* 폴더가 이미 없을 수 있다 */ }
  writeInstalledExtensions(list.filter((it) => it.id !== wanted));
  return { ok: true };
}

async function reloadInstalledExtensions(sess) {
  const list = readInstalledExtensions();
  const alive = [];
  for (const it of list) {
    if (!existsSync(it.dir)) continue;                     // 지워진 건 조용히 뺀다 — 죽은 항목이 부팅을 막으면 안 된다
    try { await loadExtensionInto(sess, it.dir); alive.push(it); }
    catch (e) { logLine({ stream: "raw", line: `확장 '${it.name || it.id}' 을 불러오지 못했습니다 — ${e && e.message ? e.message : e}` }); }
  }
  if (alive.length !== list.length) writeInstalledExtensions(alive);
  return alive;
}

// 웹 칸 페이지 대화상자(#5883 · browser-surface createDialogBroker) — 게스트의 alert·confirm·prompt 를 앱 창 전체를 막는 시스템 창 대신
//  그 게스트를 품은 웹 UI 화면으로 넘긴다. 화면이 «받는다» 고 알린 적이 없으면(구 웹 UI · 아직 안 뜬 화면) 원래 시스템 창 그대로다.
//  화면이 다시 실리면(새로고침 · 새 판) 그 화면이 다시 알릴 때까지 받지 않은 것으로 친다 — 구 웹 UI 가 실렸으면 받을 사람이 없다.
const dialogHosts = new WeakSet();
const dialogHostsWatched = new WeakSet();
const dialogBroker = createDialogBroker({
  routeOf: (guest) => {
    const host = guest.hostWebContents;
    return host && !host.isDestroyed() && dialogHosts.has(host) ? host : null;
  },
  deliver: (host, payload) => {
    if (!host || host.isDestroyed()) return false;
    host.send(IPC_WEB.BROWSER_DIALOG, payload);
    return true;
  },
});

// 웹 칸 새 탭(#6305 · browser-surface surfaceWindowOpenTarget "tab") — 게스트가 새 탭으로 여는 링크를 그 게스트를 품은 웹 UI 화면으로
//  넘긴다. 화면이 «받는다» 고 알린 적이 없으면(구 웹 UI · 아직 안 뜬 화면) 종전대로 시스템 브라우저다. 화면이 다시 실리면(새로고침 ·
//  새 판) 그 화면이 다시 알릴 때까지 받지 않은 것으로 친다(대화상자와 같은 규칙). 팝업 창(getType "window")은 품은 화면이 없어 종전대로 밖으로.
const tabHosts = new WeakSet();
const tabHostsWatched = new WeakSet();
function surfaceTabHost(wc) {
  let host = null;
  try { host = wc.getType() === "webview" ? wc.hostWebContents : null; } catch { host = null; }
  return host && !host.isDestroyed() && tabHosts.has(host) ? host : null;
}
/** 새 탭 요청을 화면에 보낸다 — 보냈으면 true(화면이 그 사이 닫혔으면 false: 부르는 쪽이 종전대로 밖으로 연다). */
function sendSurfaceTab(host, payload) {
  if (!host || host.isDestroyed()) return false;
  try { host.send(IPC_WEB.BROWSER_NEW_TAB, payload); return true; } catch { return false; }
}
/** 우클릭 메뉴의 링크 열기 항목(#6305) — 웹 칸(게스트 · 그 팝업 창)의 http(s) 링크만. 새 탭은 받는 화면이 있는 게스트만. 아니면 null. */
function surfaceLinkOpen(wc, params) {
  let surface = false;
  try { surface = isSurfaceContents(wc); } catch { surface = false; }
  if (!surface || surfaceNavTarget(params?.linkURL) !== "allow") return null;
  return { tab: !!surfaceTabHost(wc), external: true };
}

// 웹이 새 창을 열려 할 때(`window.open`·`target=_blank`)와 최상위 이동 — **두 규칙이 산다**:
//  · 웹 UI(우리 페이지·자식 창): web-shell.openTargetFor — 같은 출처는 앱 안의 새 창으로(토큰이 같은 localStorage 라
//    그대로 로그인 상태), 바깥은 시스템 브라우저로, 그 외(javascript: 등)는 열지 않는다. 자식 창에도 같은 preload·격리를 준다.
//  · 브라우저 서피스 게스트(#1829)와 그 팝업 창(#5025): browser-surface.surfaceNavTarget — **정반대다**(남의 사이트를 보는 게 목적).
//  그래서 서피스를 **먼저** 가르고 빠져나간다. 순서가 뒤집히면 서피스가 죽는다(browser-surface.test.mjs F1).
app.on("web-contents-created", (_e, wc) => {
  // ── 우클릭 메뉴(#1870) — 모든 webContents 공통(웹 UI·자식 창·서피스 게스트). 앱은 브라우저와 달리
  //  기본 우클릭 메뉴가 없어 링크 주소를 복사할 길이 없었다. 항목 판정은 context-menu.mjs(순수 모델)가 한다.
  wc.on("context-menu", (_ev, params) => {
    //  웹 칸(남의 사이트)의 링크만 «새 탭에서 열기» · «기본 브라우저에서 열기»(#6305) — 우리 화면 · 자식 창은 종전대로 주소 복사만.
    const linkOpen = surfaceLinkOpen(wc, params);
    const model = contextMenuModel(params, linkOpen);
    // 기본 브라우저에 저장된 패스키가 필요할 때 사용자가 사이트 첫 화면부터 다시 열 수 있다.
    const home = !params.linkURL && !params.isEditable && isSurfaceContents(wc) && siteHome(wc.getURL());
    if (home) model.push({ id: "site-home", label: "기본 브라우저에서 이 사이트 열기 (패스키 로그인)" });
    if (!model.length) return;
    const open = linkOpen ? {
      //  메뉴를 그린 뒤 누르기 전에 화면이 다시 실렸으면(받는 화면 없음) 아무 일도 없이 끝나지 않게 — 종전대로 시스템 브라우저로.
      tab: (url) => { if (surfaceNavTarget(url) === "allow" && !sendSurfaceTab(surfaceTabHost(wc), surfaceTabRequest({ guest: wc.id, url, disposition: "foreground-tab" }))) shell.openExternal(url); },
      external: (url) => { if (surfaceNavTarget(url) === "allow") shell.openExternal(url); },
    } : undefined;
    Menu.buildFromTemplate(model.map((m) => (m.type === "separator"
      ? { type: "separator" }
      : { label: m.label, click: () => {
          if (m.id !== "site-home") return runContextMenuAction(m.id, params, wc, clipboard, open);
          if (home && !wc.isDestroyed() && home === siteHome(wc.getURL())) void shell.openExternal(home).catch(() => {});
        } }))).popup();
  });

  // ── 브라우저 서피스 안(=`<webview>` 게스트와 그 팝업 창)은 규칙이 정반대다 ───────────────────────────
  //  아래 웹 UI 규칙(openTargetFor)은 "남의 사이트를 앱에 들이지 않는다" 라 **게이트웨이 밖 이동을 전부 밖으로 던진다**.
  //  그걸 서피스에도 걸면 남의 사이트를 보려고 만든 화면이 첫 이동에서 통째로 시스템 브라우저로 튄다 — 기능이 죽는다.
  //  판정은 isSurfaceContents — 게스트는 `getType() === "webview"`, 팝업 창은 서피스 세션으로 갈린다.
  if (isSurfaceContents(wc)) {
    // 사람이 직접 로그인했나(#5918) — 비밀번호를 본 탭이 다른 주소로 가면 «저장할까요?» 를 판정한다(vault-autosave.mjs).
    if (wc.getType() === "webview") {
      //  다른 페이지로 갔다는 것만 적는다 — 묻는 것은 새 페이지가 «비밀번호 칸 없음» 을 알려 온 뒤(page). 같은 페이지 안 주소 바꾸기는 보지 않는다(한 화면 앱은 gone).
      wc.on("did-navigate", () => { loginWatch.navigated(wc.id); });
      wc.on("page-favicon-updated", (_ev, urls) => { siteIcons.note(wc.getURL(), urls); });   // 저장 창에 보일 그림(#6567) — 주소만 적어 두고, 받는 것은 창을 열 때
      wc.once("destroyed", () => { loginWatch.forget(wc.id); });
    }
    // 페이지 대화상자(#5883) — 웹 칸 게스트만(팝업 창은 제 창에 시스템 창이 붙어 앱 창을 막지 않는다). 받을 화면이 없으면 원래 듣개로 넘긴다.
    //  거두기(이동·닫기) · 페이지 프로세스 죽음 · 게스트 닫힘이면 기다리던 것을 거두고 화면에 알린다(콜백은 안 부른다).
    if (wc.getType() === "webview" && installDialogInterceptor(wc, (info, cb) => dialogBroker.open(wc, info, cb).routed === "host")) {
      wc.on(SURFACE_DIALOG_CANCEL_EVENT, () => { dialogBroker.cancel(wc, "cancelled"); });
      wc.on("render-process-gone", () => { dialogBroker.cancel(wc, "gone"); });
      wc.once("destroyed", () => { dialogBroker.cancel(wc, "gone"); });
    }
    wc.setWindowOpenHandler(({ url, disposition, features }) => {
      // 스크립트가 창 기능을 주고 연 팝업은 앱 안의 작은 창으로 — opener 가 살아 팝업 로그인(구글·애플·MS)이 결과를 돌려받는다.
      //  탭 성격(target=_blank 링크 · 기능 없는 window.open · ⌘/Shift/가운데 클릭)은 그 세션 곁칸의 새 웹 탭으로(#6305) —
      //  같은 저장소라 웹 칸에서 시작한 로그인이 이어진다. 화면이 새 탭을 받는다고 안 알렸으면(구 웹 UI · 팝업 창) 종전대로
      //  시스템 브라우저로. 판정 표는 surfaceWindowOpenTarget.
      const tabHost = surfaceTabHost(wc);
      const t = surfaceWindowOpenTarget({ url, disposition, features, openPopups: surfacePopups.size, tabs: !!tabHost });
      if (t === "deny") return { action: "deny" };
      // 크롬의 팝업 차단기 대신 — 사람이 그 앱 창을 쓰고 있을 때만, 그 탭 가족에서 10초에 3번·1분에 12번까지(surfaceOpenGate).
      if (!surfaceLedger.check(wc, { hostFocused: surfaceHostFocused(wc), now: Date.now() })) return { action: "deny" };
      if (t === "popup") {
        return {
          action: "allow",
          // 팝업 webContents 의 격리(페이지 기능 문자열보다 이긴다) + 창은 우리가 짓는다(createSurfacePopup).
          overrideBrowserWindowOptions: { webPreferences: surfacePopupWebPreferences() },
          createWindow: (options) => createSurfacePopup(wc, url, options),
        };
      }
      //  새 웹 탭은 화면이 세운다 — 여기선 어느 탭에서 왔는지(게스트 id)와 주소만 건넨다. 보내지 못하면(그 사이 화면이 닫혔다) 종전대로 밖으로.
      if (t === "tab" && sendSurfaceTab(tabHost, surfaceTabRequest({ guest: wc.id, url, disposition }))) return { action: "deny" };
      shell.openExternal(url);
      return { action: "deny" };
    });
    wc.on("will-navigate", (e, url) => {
      const t = surfaceNavTarget(url);
      if (t === "allow") return;
      e.preventDefault();
      // 밖으로 넘기는 것(mailto·DRM)도 같은 문 — location 을 돌려 대며 시스템 앱·브라우저를 쏟지 못하게.
      if (t === "external" && surfaceLedger.check(wc, { hostFocused: surfaceHostFocused(wc), now: Date.now() })) shell.openExternal(url);
    });
    return;
  }

  // ── 웹 UI(우리 페이지)가 `<webview>` 를 붙이려 할 때 — 설정은 **페이지가 아니라 여기가** 정한다 ────────
  wc.on("will-attach-webview", (e, webPreferences, params) => {
    const d = webviewAttachDecision(params);
    if (!d.allow) {
      e.preventDefault();
      if (d.external && params && params.src) shell.openExternal(params.src);
      return;
    }
    for (const k of WEBVIEW_DROPPED_PREFS) delete webPreferences[k];   // 토큰 주입 preload 를 남의 사이트에서 돌리지 않는다
    Object.assign(webPreferences, WEBVIEW_FORCED_PREFS);
    //  그 대신 앱에 든 로그인 감지 preload 하나만(#5918 — 사람이 로그인하면 «저장할까요?»). 페이지가 준 preload 는 위에서 지웠다.
    webPreferences.preload = SURFACE_LOGIN_PRELOAD;
    browserSurfaceSession();                                           // UA·권한 정책이 붙은 세션을 준비해 두고
    // ⚠ **`webPreferences.partition` 이어야 한다. `params.partition` 은 Electron 이 무시한다.**
    //  실측(43.4.1): `params.partition` 에 넣으면 값은 바뀌는데 게스트는 페이지가 적은 파티션에 그대로 붙는다
    //  (게스트 session !== 우리 세션, UA·권한 핸들러 전부 미적용 = **격리가 통째로 무력**). `webPreferences` 로
    //  넣어야 붙는다. 값이 반영된 것처럼 보여서 코드만 읽으면 절대 안 보이는 함정이다 — 바꾸기 전에 실기기로 재라.
    webPreferences.partition = BROWSER_SURFACE_PARTITION;
    //  새 창도 같은 함정이다 — `params.allowpopups` 는 Electron 이 이 훅 **전에** webPreferences.disablePopups 로 바꿔 둔다
    //  (v43.3.0 guest-view-manager.ts makeWebPreferences). 그래서 params 에 적어도 아무 일이 없다. 팝업은
    //  WEBVIEW_FORCED_PREFS.disablePopups(=false)로 게스트의 setWindowOpenHandler 까지 오게 하고, 거기서 정한다(#5025).
  });

  wc.setWindowOpenHandler(({ url }) => {
    const t = openTargetFor(url, selectedGatewayUrl || state.gatewayUrl);
    if (t === "external") { shell.openExternal(url); return { action: "deny" }; }
    if (t !== "child") return { action: "deny" };
    return {
      action: "allow",
      overrideBrowserWindowOptions: {
        width: 1100, height: 760, autoHideMenuBar: true, title: channelTitle("라이블리"),
        ...frameOptions(process.platform, osTheme()),   // 자식 창(터미널 새 창)도 같은 타이틀바 규약 — 섞이면 그게 버그로 보인다
        webPreferences: { preload: WEB_PRELOAD, contextIsolation: true, nodeIntegration: false, sandbox: true, webviewTag: true },
      },
    };
  });
  const accountWorkspaceNavigation = (e, url) => {
    // 마법사(file://)는 어디로도 안 간다. 웹 창은 같은 출처 안에서만 움직인다 — 바깥 링크는 브라우저로.
    const enter = workspaceEnterRequest(url, webOrigin(cloudUrl()));
    if (enter && !wc.getURL().startsWith("file:")) {
      e.preventDefault();
      const target = pendingWorkspace || enter;
      pendingWorkspace = null;
      void enterWorkspaceInApp(target.id, target.hash).catch((err) => {
        void dialog.showMessageBox({ type: "error", message: "워크스페이스를 열지 못했습니다.", detail: String(err?.message || err) });
      });
      return;
    }
    //  화면이 로그인이 풀렸다며 계정 서버의 로그인 화면으로 간다 — 브라우저를 열지 않고 앱이 다시 들어간다(#6924).
    if (selectedGatewayUrl !== cloudUrl() && accountLoginNavigation(url, webOrigin(cloudUrl())) && !wc.getURL().startsWith("file:") && loginBounced(wc)) { e.preventDefault(); return; }
    const t = openTargetFor(url, selectedGatewayUrl || state.gatewayUrl);
    if (t === "child" && !wc.getURL().startsWith("file:")) return;
    e.preventDefault();
    if (t === "external") shell.openExternal(url);
  };
  wc.on("will-navigate", accountWorkspaceNavigation);
  // 계정 로그인 POST 뒤 /ws/:id/enter 로 오는 서버 redirect 도 같은 판정이 필요하다.
  wc.on("will-redirect", accountWorkspaceNavigation);
});

// ── CLI 구동 ────────────────────────────────────────────────────────────────
// ── 워크스페이스 어긋남 제안(#2215) ─────────────────────────────────────────────
//  계정 1 : 워크스페이스 N 인데 이 PC 의 로컬 상태는 **한 벌**이다(`~/.lively/{gateway-url,token}` +
//  `node-agent.env` + 하네스 MCP). 사람이 웹에서 워크스페이스를 옮기면 웹뷰만 따라가고 로컬은 그대로라,
//  새 워크스페이스에선 이 PC 로 세션을 못 열고 **옛 워크스페이스에는 노드가 계속 붙어 있다.**
//  그 어긋남이 조용하면 아무도 모르므로 여기서 알아채고 묻는다.
//
//  ⚠ 판정은 web-shell.workspaceDriftFrom 한 벌이다(테스트가 표로 못박는다) — 여기선 **묻는 정책**만 정한다:
//   · 같은 곳을 두 번 묻지 않는다(세션 동안 기억) — 해시 라우팅이라 did-navigate-in-page 가 자주 온다.
//   · 작업 중이면 묻지 않는다(설치·로그인 도중에 또 로그인을 걸면 서로 밟는다).
//   · 수락 = `setup --cloud` 재실행. 승인 화면에서 그 워크스페이스를 고르면 CLI 의 afterLogin 이
//     노드·MCP 를 그리로 따라오게 한다(kit/cli/lively.mjs). 앱이 따로 노드를 만지지 않는다 — 정본은 CLI 다.
async function offerWorkspaceRebind(navUrl) {
  if (selectedGatewayUrl) return; // 계정 앱의 화면 선택은 CLI·노드 바인딩을 바꾸지 않는다.
  if (running || computerBusy) return;
  // 이 컴퓨터를 설정한 사람에게만 묻는다 — 로그인만 한 사람(CLI·노드 없음)에겐 옮길 «연결» 이 없다(물어 봐야 CLI 없음으로 조용히 끝난다).
  if (!appReady(state)) return;
  const drift = workspaceDriftFrom(navUrl, state.gatewayUrl);
  if (!drift || driftAsked.has(drift.to)) return;
  driftAsked.add(drift.to);
  const { response } = await dialog.showMessageBox(appWin && !appWin.isDestroyed() ? appWin : undefined, {
    type: "question",
    buttons: ["이 워크스페이스로 옮기기", "나중에"],
    defaultId: 0,
    cancelId: 1,
    message: "다른 워크스페이스를 보고 계십니다.",
    detail: `이 PC 의 연결(노드·MCP)은 아직 ${drift.from} 에 매여 있습니다.\n`
      + `${drift.to} 로 옮기면 이 PC 에서 그 워크스페이스의 세션을 열 수 있고, 옛 워크스페이스와의 연결은 끊깁니다.\n\n`
      + "옮기려면 승인 화면에서 이 워크스페이스를 고르세요.",
  });
  if (response === 0) await start("setup-cloud", {});
}

async function start(kind, opts, { internal = false, env = {}, onStep = null } = {}) {
  if (kind === "node-start" || kind === "node-stop") {
    const target = env.LIVELY_TARGET_GATEWAY || presentGateway();
    if (!target || (selectedGatewayUrl && normGateway(selectedGatewayUrl) !== target))
      return { ok: false, error: "먼저 내 컴퓨터에서 이 워크스페이스에 PC를 연결해 주세요." };
    env = { ...env, ...targetEnv(target) };
  }
  if (running) return { ok: false, error: "이미 실행 중인 작업이 있습니다." };
  // 내부 작업(#5650 applySetup)은 그 함수만 부른다 — 트레이 · 다리의 고정 동작은 internal 을 넘기지 않는다.
  if (!RUN_KINDS.includes(kind) && !(internal && INTERNAL_KINDS.includes(kind))) return { ok: false, error: `알 수 없는 작업: ${kind}` };
  const cli = state.cliPath || locateCli(existsSync);
  if (!cli) return { ok: false, error: cliMissingHelp(state.gatewayUrl) };
  let args;
  try { args = argvFor(kind, opts); } catch (e) { return { ok: false, error: e.message }; }
  // 시험용 번들(#6074)은 운영 노드가 등록된 컴퓨터에서 노드를 켜고 끄지 않는다 — 노드의 백그라운드 서비스 이름이 운영과 같아
  //  운영 연결을 끊는다(channel.mjs channelNodeBlock). 운영 번들에서는 늘 null 이다.
  const prodDir = join(homedir(), ".lively");
  const blocked = channelNodeBlock(kind, prodDir !== LIVELY_DIR && existsSync(join(prodDir, "node-agent.env")));
  if (blocked) return { ok: false, error: blocked };

  state = { ...state, busy: true };
  running = { kind, handle: null };
  publishState();   // '작업 중' 은 웹의 [다시 시작하여 반영하기] 도 잠근다 — 눌러 놓고 거절당하지 않게(#1838). «이 컴퓨터 설정» 의 busy 도 여기서 선다
  const r = await runCli({
    cli, launch: launchSpecFor(cli, args),
    env: { ...process.env, ...env },
    onHandle: (h) => { if (running) running.handle = h; },
    // 단계 · 알림은 워크스페이스 화면의 «이 컴퓨터 설정» 으로 흘린다(`lively-web:computer:progress`) — 종전엔 설치 창의 진행 목록이었다.
    onEvent: (e) => { webProgress(progressOfCliEvent(e)); if (onStep && e?.t === "step") onStep(e); },
    onStderr: (line) => logLine({ stream: "stderr", line }),
    // 프롬프트는 **사람에게** 넘긴다 — 답할 사람이 없으면 CLI 가 매달린다.
    onPrompt: (p) => askUser(p),
  });
  running = null;
  scheduleAutoApply();   // 작업 중엔 미뤄 둔 업데이트 적용을 다시 판정한다
  // 재로그인(setup·login)이 성공했으면 '거부된 토큰' 판정을 푼다 — CLI 는 기존 토큰이 **먹히면** 재발급 없이
  //  "이미 로그인됨"으로 끝내므로(파일 불변), 파일 비교만으로는 오판이 영영 안 풀린다(#1541 원준님 맥 루프).
  if (r.ok && (kind === "setup" || kind === "login" || kind === "login-token")) rejectedToken = null;
  state = { ...state, busy: false };
  await refreshState({ deep: true });          // 방금 바꾼 상태를 **실측으로** 되읽는다(추측으로 그리지 않는다)
  return { ok: r.ok, error: r.error, result: r.result };
}

/**
 * 쓸 수 있는 CLI 를 손에 쥔다 (#1541 T3 · #3968) — **두 시작 경로가 같은 단계를 쓴다.**
 *
 * ★ 조건은 '**CLI 가 없다**' 가 아니라 '**쓸 수 있는 CLI 가 없다**' 다.
 *  앱보다 먼저 CLI 를 깔아 둔 PC 가 흔한데(=지금까지 CLI 로 쓰던 모든 사람), 그 구 CLI 는 `--json-events` 를
 *  조용히 무시하고 exit 0 으로 끝낸다 → 앱은 이벤트를 하나도 못 받고 아무 설명 없이 멈춘다.
 *  종전엔 '있으면 그대로 몬다' 라서 이 상태가 **영원히 안 풀렸다**(사람이 손으로 부트스트랩 한 줄을 쳐야 했다).
 *
 * ★ **어디서 받아오는지는 시작 경로가 정한다**(#3968): 주소 경로는 사람이 넣은 게이트웨이, 클라우드 경로는
 *  라이블리 클라우드(app.lvly.io). 클라우드가 서빙하는 부트스트랩은 `MODE=cloud` 로 구워져 와서
 *  `gateway-url` 을 **쓰지 않는다** — 그 값은 뒤이은 `setup --cloud` 의 로그인이 받아 온다(kit/cli/bootstrap.sh).
 *  그래서 이 단계에 워크스페이스 주소가 필요 없다.
 *
 * @param {{url:string, cloud?:boolean}} src  부트스트랩을 받아올 주소와 그 성격
 * @returns {Promise<{ok:true,cli:string}|{ok:false,error:string}>}
 */
async function ensureCli(src) {
  const existing = locateCli(existsSync);
  if (existing && state.cliOutdated === undefined) await refreshNodeStatus(existing);   // 아직 안 재봤으면 지금 잰다
  if (existing && !state.cliOutdated && !state.cliBroken) return { ok: true, cli: existing };

  // 새 PC(또는 계약을 모르는 구 CLI) — 그 주소가 서빙하는 부트스트랩으로 Node·CLI·PATH 를 확보한다.
  // 문구가 사실과 맞아야 한다 — 이미 있는 걸 갈아끼우는 중에 "설치 중" 이라고 하면 사람은 뭘 하는지 모른다.
  const label = !existing ? "라이블리 CLI 설치 중"
    : state.cliBroken ? "라이블리 CLI 다시 설치 중(설치된 CLI 를 실행할 수 없습니다)"
      : "라이블리 CLI 업데이트 중(설치된 버전이 오래됐습니다)";
  state = { ...state, busy: true }; publishState();
  webProgress({ step: "bootstrap", text: `${label}…` });
  logLine({ stream: "raw", line: `$ ${bootstrapPreview(src.url) || ""}` });   // 무엇을 실행하는지 숨기지 않는다
  const b = await runBootstrap({ gatewayUrl: src.url, onLine: (line) => logLine({ stream: "stderr", line }), timeoutMs: 15 * 60_000 });
  // ★ 종료코드가 아니라 **CLI 가 실제로 생겼는지**로 판정한다 — `curl | sh` 는 curl 이 404 를 받아도 0 으로 끝난다.
  const cli = locateCli(existsSync);
  // ★ 업그레이드였다면 **실제로 말이 통하게 됐는지 다시 잰다.** 파일이 있다는 것만으로 넘어가면,
  //  부트스트랩이 옛 키트를 그대로 남긴 경우(주소 오타로 404 등) 똑같은 침묵이 한 번 더 반복된다.
  if (cli && existing) { state = { ...state, cliOutdated: undefined, cliBroken: null }; await refreshNodeStatus(cli); }
  const stillBad = !cli || (existing && (state.cliOutdated || state.cliBroken));
  if (stillBad) {
    state = { ...state, busy: false }; publishState();
    // CLI 가 아예 안 생겼으면(윈도우) 손으로 하는 한 줄을 붙인다 — 회사 정책·사내 프록시에 막힌 PC 의 출구다(bootstrap.mjs 머리 주석).
    const note = b.error || bootstrapFailNote(src, cli);
    const manual = cli ? null : bootstrapManualHint(src.url);
    return { ok: false, error: manual ? `${note}\n${manual}` : note };
  }
  state = { ...state, busy: false, cliPath: cli, cliFound: true };
  await refreshState();
  return { ok: true, cli };
}

/** 부트스트랩이 끝났는데도 쓸 수 있는 CLI 가 없다 — **다음 행동**을 준다(경로마다 사람이 쥔 패가 다르다). */
function bootstrapFailNote(src, cli) {
  if (cli) {
    return state.cliBroken
      ? `CLI 를 다시 설치했는데도 실행할 수 없습니다(${state.cliBroken}).`
      : `CLI 를 업데이트했는데도 여전히 옛 버전입니다. 그 주소가 최신 키트를 서빙하는지 확인해 주세요: ${src.url}`;
  }
  // 클라우드 경로엔 사람이 고칠 '주소' 가 없다(그게 이 경로의 요지다) — 물을 게 없으니 **무엇이 막혔는지**를 말한다.
  if (src.cloud) {
    return `라이블리 클라우드에서 라이블리 CLI 를 받지 못했습니다: ${src.url}\n`
      + "네트워크(사내 프록시·방화벽)가 이 주소를 막고 있지 않은지 확인한 뒤 다시 시도하세요. "
      + "회사가 자체 서버에 설치한 라이블리라면 로그아웃한 뒤 로그인 창 아래의 [회사 서버 주소로 연결] 로 로그인하세요.";
  }
  // ★ 여기서 "주소가 맞는지 확인하세요" 로 끝내면 사람은 **맞는 주소를 어디서 보는지**를 모른다(#2044).
  //  매니지드에서 가장 흔한 원인이 그것이라(로그인 주소를 넣음) 다음 행동을 같이 준다.
  return `이 주소에서 라이블리 CLI 를 받지 못했습니다: ${src.url}\n`
    + "라이블리 클라우드라면 app.lvly.io 홈의 «데스크톱 앱·CLI 로 연결» 에 있는 워크스페이스 주소를, "
    + "회사에 직접 설치했다면 관리자에게 받은 주소를 넣으세요.";
}

/**
 * CLI 가 사람에게 묻는다 — 종전엔 설치 창의 카드였다. 그 창이 없으므로 네이티브 창으로 묻는다(답의 꼴은 computer-bridge 가 정한다).
 *  · device-code(통지형): 브라우저를 열 뿐 답하지 않는다(undefined).
 *  · confirm: 예/아니오 — 워크스페이스 창 위에(안 보이면 홀로) 띄운다.
 *  · 그 밖(secret — 토큰 받아 적기 등): 앱에는 글을 받아 적을 자리가 없다. 빈 답을 돌려줘 CLI 가 매달리지 않고 사유를 말하며 끝나게 한다.
 */
async function askUser(p) {
  if (p.kind === "device-code") {
    if (p.verification_uri_complete || p.verification_uri) shell.openExternal(p.verification_uri_complete || p.verification_uri);
    return undefined;
  }
  if (p.kind !== "confirm") return promptFallback(p);
  promptsOpen++;
  try { return await askNative(cliPromptSpec(p)); } finally { promptsOpen--; scheduleAutoApply(); }
}
/** 네이티브 예/아니오 — 워크스페이스 창이 보이면 그 위에, 아니면 홀로. 첫 단추(0)를 눌렀을 때만 참이다. */
async function askNative(spec) {
  const parent = appWinVisible() && !appWin.isMinimized() ? appWin : null;
  const r = await (parent ? dialog.showMessageBox(parent, spec) : dialog.showMessageBox(spec)).catch(() => ({ response: -1 }));
  return r.response === 0;
}
/**
 * ★ 워크스페이스 화면(원격 페이지)이 청한 일을 **사람에게 확인**한다 — `dialog.showMessageBox` 를 워크스페이스 창에 붙여 띄운다.
 *  네이티브 창이라 페이지의 스크립트가 대신 누를 수 없다. 그 창이 안 보이면(숨김 · 최소화) 묻지도 않고 거절한다 —
 *  사람이 보고 있지 않은 화면이 설치를 청한 것이고, 어느 화면의 요청인지 알 수 없는 확인 창을 띄우지 않는다.
 */
async function confirmOnApp(spec) {
  if (!appWinVisible() || appWin.isMinimized()) return false;
  const r = await dialog.showMessageBox(appWin, spec).catch(() => ({ response: -1 }));
  return r.response === 0;
}

// ── 로그인(#5650 → #5965 2026-12-07 «창은 하나») ─────────────────────────────
//  로그인 창의 단추 둘이 여기로 온다. 로그인은 로그인만 한다 — 이 컴퓨터에 아무것도 깔지 않는다.
//  설치(명령어 · AI 도구 연결 · 노드)는 로그인 뒤 워크스페이스 화면의 «이 컴퓨터 설정» 이 한다(applySetup).
const tildePath = (p) => { const h = homedir(); return p && p.startsWith(h) ? "~" + p.slice(h.length) : p; };
const hostOf = (u) => { try { return new URL(u).host; } catch { return u || ""; } };
function detectNow() { return detectHarnesses({ exists: existsSync, env: process.env, home: homedir() }); }

/**
 * 로그인 — 로그인 창의 두 단추.
 *  · cloud   [로그인하기] · 앱을 처음 열었을 때 저절로(startupLogin) — 브라우저에 이미 된 로그인을 넘겨받는다(#6004 browser-login.mjs). 탭이 하나 열렸다 닫히고
 *            계정 세션이 이 앱의 쿠키로 심긴다. 코드도 승인 단추도 없다. 이 컴퓨터에서 기다릴 수 없으면(포트를 못 연다) 종전 기기 코드 로그인으로 간다.
 *            창은 «여는 중» 이다가 SIGNIN_OPENING_MS 안에 로그인이 안 넘어오면 «브라우저에서 로그인하세요» 로 바뀐다(#6914).
 *  · gateway [회사 서버 주소로 연결] — 그 서버의 기기 코드 로그인(device-login.mjs)으로 토큰을 받아 이 컴퓨터에 저장한다.
 *  끝은 언제나 워크스페이스 화면이다(openSignedIn) — 로그인 창은 내리고, 브라우저 뒤에 있던 앱 창을 앞으로 올린다.
 */
async function loginStart({ mode, url } = {}) {
  if (running || signingIn || linkBusy) return { ok: false, error: "이미 진행 중인 작업이 있습니다." };
  //  이미 로그인돼 있다(로그인 창이 늦게 눌렸다 — 그 사이 앱 주소 · 터미널로 로그인됐다) — 로그인 창을 다시 띄우지 않고 워크스페이스 화면으로 간다.
  if (signedInOf(state)) { hideSignIn(); showMain(); return { ok: true }; }
  const cloud = mode !== "gateway";
  const back = cloud ? "start" : "server";
  //  실패는 그 단추가 있던 화면으로 되돌리고 사유를 적는다(취소는 사유 없이).
  //  사유 없이 끝났는데 앱 주소를 처리하는 중이면 그 길이 로그인을 이어받은 것이다 — 시작 화면으로 되돌리지 않고 여는 중으로 둔다.
  //  at "open" = 로그인은 됐는데 화면을 못 열었다(제목이 다르다).
  const fail = (error, at = "login") => {
    setSignin(!error && linkBusy ? { screen: "opening", error: null, code: "" } : { screen: back, error: error || null, failedAt: at, code: "", own: usesOwnServer() });
    return { ok: false, error: error || null };
  };
  signingIn = true;
  try {
    let base;
    if (cloud) {
      try { base = cloudUrl(); } catch (e) { return fail(e.message); }
    } else {
      const advice = gatewayAdvice(url);
      if (advice.error) return fail(advice.error);
      try { argvFor("login", { gateway: advice.url }); } catch (e) { return fail(e.message); }   // 형식 검사(한 자)
      base = advice.url;
    }
    //  ★ 브라우저의 로그인을 넘겨받는다(#6004). 브라우저가 이미 로그인돼 있으면 탭이 곧바로 닫히고 아래에서 워크스페이스가 열린다.
    //   그래서 먼저 «여는 중» 을 보이고, 몇 초 안에 안 넘어올 때만 사람에게 로그인하라고 한다(#6914 — 가입을 마친 사람에게 로그인하라고 하지 않는다).
    let handed = null;
    if (cloud) {
      setSignin({ screen: "opening", checking: true, code: "", cloud, error: null, gw: "" });
      showSignIn();
      const ctl = new AbortController();
      loginAbort = ctl;
      const slow = setTimeout(() => setSignin({ screen: "wait" }), SIGNIN_OPENING_MS);
      try {
        handed = await browserLogin({
          base, createServer: createHttpServer, randomBytes, createHash, signal: ctl.signal,
          openUrl: (u) => shell.openExternal(u), onUrl: (u) => { loginUrl = u; },
          //  로그인이 넘어왔다 — 기다리던 화면이었으면 여는 중으로 되돌린다.
          exchange: ({ code, verifier }) => { clearTimeout(slow); setSignin({ screen: "opening" }); return exchangeCode({ base, code, verifier, fetchImpl: fetch }); },
          acceptServer: true,
        });
      } finally { clearTimeout(slow); loginAbort = null; loginUrl = null; }
      //  회사 라이블리를 쓰는 사람이었다(#6719) — 계정 서버가 그 주소를 넘겼다. 주소 칸을 채운 화면까지만 간다. 연결은 사람이 주소를 보고 [다음] 을 누를 때 한다.
      if (handed.server) {
        setSignin({ screen: "server", error: null, code: "", gw: handed.server });
        showSignIn();
        bringFront(win);
        return { ok: false, error: null };
      }
      //  이 컴퓨터에서 기다릴 수 없다(포트) — 종전 기기 코드 로그인으로 간다(아래). 그 밖의 실패는 사유를 말한다.
      if (handed.fallback) handed = null;
      else if (!handed.ok) return fail(handed.cancelled ? null : handed.error);
    }
    let r;
    if (handed) r = { ok: true, accountSession: handed.session.value, handoff: handed };
    else {
      const s0 = await deviceStart({ base, label: deviceLabel(hostname()), purpose: cloud ? DESKTOP_ACCOUNT_PURPOSE : undefined, fetchImpl: fetch, randomBytes, createHash });
      //  브라우저 로그인을 모르는 구 서버 — 종전엔 CLI 가 토큰을 받아 적는 설치 흐름으로 넘겼다. 이 창에는 그 화면이 없다: 무엇을 해야 하는지 말한다(s0.error).
      if (!s0.ok) {
        logLine({ stream: "raw", line: `로그인 시작 실패 — ${s0.detail}` });
        return fail(cloud && !s0.unsupported ? "서버에 연결하지 못했습니다. 네트워크를 확인하고 다시 시도하세요." : s0.error);   // 라이블리 클라우드에는 확인할 주소가 없다
      }
      loginUrl = s0.start.verification_uri_complete || s0.start.verification_uri || null;
      setSignin({ screen: "wait", code: String(s0.start.user_code || ""), cloud, error: null });
      showSignIn();
      if (loginUrl) shell.openExternal(loginUrl);
      const ctl = new AbortController();
      loginAbort = ctl;
      try {
        r = await devicePoll({ base, start: s0.start, verifier: s0.verifier, fetchImpl: fetch,
          // 취소하면 기다리던 간격을 끊고 바로 돌아온다(안 끊으면 [취소] 뒤 몇 초 동안 화면이 그대로다).
          sleep: (ms) => new Promise((res) => { const tm = setTimeout(res, ms); ctl.signal.addEventListener("abort", () => { clearTimeout(tm); res(); }, { once: true }); }),
          signal: ctl.signal });
      } finally { loginAbort = null; loginUrl = null; }
      if (!r.ok) return fail(r.cancelled ? null : r.error);
      setSignin({ screen: "opening", code: "" });
    }
    if (r.accountSession) {
      //  계정 세션은 **계정 서버에 청했을 때만** 받는다 — 회사 서버가 이 칸을 실어 보내면 그 값이 계정 서버 쿠키로 심겨
      //   남의 계정으로 로그인된 앱이 된다(세션 고정). 회사 서버의 답은 토큰뿐이어야 한다.
      if (!cloud) return fail("이 서버의 응답이 올바르지 않습니다. 관리자에게 문의하세요.");
      // 계정 세션 — 이 앱의 쿠키로 심는다. 화면(로그인 창 · 웹 페이지의 스크립트)은 이 값을 못 본다(httpOnly).
      //  바꿔 심는다(switchAccountSession) — 만료된 앞 계정으로 들어가 둔 워크스페이스의 웹 세션이 남아 있으면 새 계정의 화면에 앞사람의 것이 열린다.
      //  실패 사유는 로그인 창에 적히므로 예외 문장을 싣지 않는다(쿠키 값이 섞일 수 있는 자리다).
      try { await switchAccountSession(r.handoff ? r.handoff.session : { value: r.accountSession, expiresIn: null }); }
      catch { return fail("로그인 정보를 이 앱에 저장하지 못했습니다. 다시 시도하세요."); }
      await refreshState();
      if (!state.accountLoggedIn) return fail("로그인 정보를 이 앱에 저장하지 못했습니다. 다시 시도하세요.");
      //  넘겨받기는 계정과 워크스페이스 목록을 함께 준다 — 목록을 다시 묻지 않고 그것으로 고른다(하나면 곧장 그곳).
      if (r.handoff) { accountEmail = r.handoff.account.email; accountEmailFor = r.handoff.session.value; }
      accountByApp = true;   // 사람이 이 앱에서 시작한 로그인이다 — 그 로그인이 여는 곳에서는 이 PC 준비를 묻지 않는다(#6066 auto-tool asklessFor)
      appLoginArmed = true;
    } else {
      // 워크스페이스 토큰 — 회사 서버, 또는 계정 로그인을 모르는 옛 계정 서버가 준 답. 이 컴퓨터에 저장하면 그 토큰으로 화면이 열린다.
      const gw = normGateway(cloud ? r.gateway : base);
      if (!r.token || !gw) return fail("로그인은 됐지만 워크스페이스 주소를 받지 못했습니다. 다시 시도하세요.", "open");
      const prof = await fetchProfile({ gateway: gw, token: r.token, fetchImpl: fetch });
      if (!prof.ok && prof.rejected) return fail(prof.error);
      const saved = saveGatewayLogin(gw, r.token);
      if (!saved.ok) return fail(saved.error);
      await refreshState();
    }
    const opened = await openSignedIn(r.handoff ? { list: r.handoff.workspaces } : {});
    if (!opened || opened.ok === false) return fail((opened && opened.error) || "로그인은 됐지만 화면을 불러오지 못했습니다. 네트워크를 확인하고 다시 시도하세요.", "open");
    hideSignIn();   // 창을 먼저 내린다 — 아래 줄이 앞서면 로그인을 마친 사람에게 «로그인하세요» 가 한순간 비친다(#6914)
    setSignin({ screen: "start", error: null, code: "" });
    //  로그인은 브라우저에서 끝났다 — 앞에 있는 것은 브라우저다. 앱 창을 앞으로 올려 온보딩을 이어 가게 한다.
    bringAppFront();
    return { ok: true };
  } finally { signingIn = false; appLoginArmed = false; }
}
/**
 * 브라우저 뒤에 있는 창을 앞으로 — 브라우저에서 할 일이 끝난 뒤에 부른다.
 *  Windows 는 다른 앱이 앞에 있을 때 창을 앞으로 가져오지 못하게 막는다(작업 표시줄만 깜박인다) — 잠깐 맨 위로 올렸다 내린다.
 */
function bringFront(w) {
  try {
    if (process.platform === "darwin") app.focus({ steal: true });
    if (!w || w.isDestroyed()) return;
    if (w.isMinimized()) w.restore();
    if (process.platform === "win32") { w.setAlwaysOnTop(true); w.show(); w.focus(); w.setAlwaysOnTop(false); }
    else { w.show(); w.focus(); }
  } catch { /* 앞으로 못 와도 할 일은 됐다 */ }
}
const bringAppFront = () => bringFront(appWin);
/** 회사 서버 로그인을 이 컴퓨터에 저장한다 — CLI 가 쓰는 자리와 같다(`~/.lively/token` 0600 · `gateway-url`). 나중에 CLI 를 깔면 그대로 이어 쓴다. */
function saveGatewayLogin(gateway, token) {
  try {
    mkdirSync(LIVELY_DIR, { recursive: true });
    writeFileSync(join(LIVELY_DIR, "token"), token + "\n", { mode: 0o600 });
    writeFileSync(join(LIVELY_DIR, "gateway-url"), gateway + "\n");
  } catch (e) { return { ok: false, error: `로그인 정보를 저장하지 못했습니다. (${e.message})` }; }
  rejectedToken = null;
  return { ok: true };
}

// ── 계정 세션(이 앱의 쿠키) ──────────────────────────────────────────────────
/**
 * 계정 세션을 이 앱의 쿠키로 심는다 — 계정 서버 주소에만, httpOnly 로, 언제나 유한한 수명으로. 화면(로그인 창 · 웹 페이지의 스크립트)은 이 값을 못 본다.
 *  값의 꼴을 한 번 더 본다 — 쿠키 구분자가 섞인 값을 심지 않는다(서버 응답이 깨졌거나 누가 끼어들었을 때).
 */
async function plantAccountSession(ses) {
  const cloud = cloudUrl();
  if (!ses || typeof ses.value !== "string" || !/^[^\s;,]{8,4000}$/.test(ses.value)) throw new Error("세션 값이 올바르지 않습니다.");
  await session.defaultSession.cookies.set({
    url: cloud, name: ACCOUNT_COOKIE, value: ses.value, path: "/", httpOnly: true, secure: cloud.startsWith("https:"), sameSite: "lax",
    expirationDate: sessionCookieExpiry(ses.expiresIn, Date.now()),
  });
}
/** 계정 서버와 그 아래 워크스페이스들의 쿠키 중 이름이 맞는 것을 지운다(다른 사이트의 쿠키는 건드리지 않는다). */
async function dropCloudCookies(names) {
  try {
    const cloud = new URL(cloudUrl());
    for (const c of await session.defaultSession.cookies.get({})) {
      if (!names.includes(c.name)) continue;
      const host = c.domain.replace(/^\./, "");
      if (host !== cloud.hostname && !host.endsWith(`.${cloud.hostname}`)) continue;
      await session.defaultSession.cookies.remove(`${c.secure ? "https" : "http"}://${host}${c.path || "/"}`, c.name);
    }
  } catch { /* 지울 것이 없다 */ }
}
/** 이 앱의 계정 세션 쿠키를 지운다 — 세션이 만료됐거나 다른 계정으로 바꿀 때. */
async function dropAccountSession() {
  await dropCloudCookies([ACCOUNT_COOKIE]);
  if (selectedGatewayUrl === cloudUrl()) selectedGatewayUrl = null;
}
/**
 * 계정을 **바꿔 심는다**(넘겨받기) — 앞 계정으로 들어가 둔 워크스페이스들의 웹 세션(lively_sess)을 먼저 지운다.
 *  안 지우면 새 계정으로 로그인한 뒤에도 앞사람의 워크스페이스 화면이 그 세션으로 열린다(같이 쓰는 컴퓨터).
 *  들어가 있던 곳의 기록도 버린다 — 다음 입장이 새 계정으로 다시 세션을 만든다.
 */
async function switchAccountSession(ses, { same = false } = {}) {
  //  같은 계정이면 계정 세션만 새것으로 바꾼다(#6924). 워크스페이스 세션을 지우면 떠 있는 화면이 로그인이 풀린 줄 알고 로그인 화면으로 간다.
  if (!same) {
    appLoaded = { url: null, token: null };   // 쿠키보다 먼저 — 지우는 사이 옛 화면이 청하는 로그인을 무시하게(loginBouncePlan)
    await dropCloudCookies(["lively_sess"]);
    enteredWorkspaces.clear();
  }
  accountEmail = null; accountEmailFor = null;
  await plantAccountSession(ses);
}

// ── 토큰으로 열린 창을 사람 로그인으로(#6238 · 상민 2026-12-14 «1번 ㄱㄱ») ─────────────────────────────
//  앱 창이 `~/.lively/token` 으로 열리면 서버는 그 요청을 AI 와 가르지 못한다(같은 파일을 CLI · MCP 가 쓴다) — «사람만» 하는 일
//   (이 컴퓨터를 암호 관리에 등록)이 막힌다. 웹의 [계정으로 로그인] 이 여기로 온다(livelyDesktop.login.upgrade):
//   · 매니지드 — 계정 서버의 넘겨받기(#6004) → 계정 판. 앱이 계정의 워크스페이스를 연다(#5430). 토큰은 그대로 남는다.
//   · 셀프호스팅 — 그 회사 서버의 넘겨받기(src/auth/desktop-login.ts — 브라우저에서 [계속] 한 번) → 그 서버 주소에 웹 세션을 심고
//     창을 토큰 없이 다시 싣는다(gatewaySession). 토큰은 AI 도구용으로 그대로 남는다.
//  ⚠ 답에는 세션 · 코드가 없다 — { ok, mode?, already?, cancelled?, error? } 뿐.
let upgrading = null;   // 진행 중인 사람 로그인 받기의 AbortController — 두 번 돌지 않게 · 웹의 [취소] 가 끊는다

function safeCloudUrl() { try { return cloudUrl(); } catch { return null; } }
//  사람 로그인을 이 앱의 토큰에 묶는 표(토큰 지문만 — 토큰 자체는 없다). 토큰이 바뀌면(다른 사람이 다시 로그인) 앞사람의 사람 로그인을 쓰지 않는다
//   (격리 리뷰 2026-12-14 — 창은 앞사람, AI 도구는 뒷사람이 되는 섞임을 막는다).
const GATEWAY_SESSION_BIND_FILE = join(LIVELY_DIR, "desktop-gateway-session.json");
function readGatewayBind() { try { return JSON.parse(readFileSync(GATEWAY_SESSION_BIND_FILE, "utf8")); } catch { return null; } }
function currentGatewayBind(gatewayUrl) { return sessionBind({ gateway: gatewayUrl, token: readTrim(join(LIVELY_DIR, "token")), createHash }); }
const cookieHost = (u) => { try { return new URL(u).hostname.replace(/^\[|\]$/g, "").toLowerCase(); } catch { return ""; } };

/**
 * 그 서버(셀프호스팅) 주소에 이 앱의 사람 로그인이 있고, 그것이 **지금의 토큰과 같은 묶음**인가. 매니지드 주소 · 계정 판이면 false.
 *  묶음이 어긋났으면(토큰이 바뀌었다 · 묶음이 없다) 그 사람 로그인을 끝내고 false — 창은 토큰 판으로 돌아간다.
 */
async function gatewaySessionPresent(gatewayUrl) {
  if (!gatewayUrl || selectedGatewayUrl) return false;
  if (upgradeRoute({ gatewayUrl, cloudUrl: safeCloudUrl() }) !== "gateway") return false;
  let has = false;
  try { has = (await session.defaultSession.cookies.get({ url: gatewayUrl, name: GATEWAY_SESSION_COOKIE })).some((c) => c.name === GATEWAY_SESSION_COOKIE); }
  catch { return false; }
  if (!has) return false;
  if (bindMatches(readGatewayBind(), currentGatewayBind(gatewayUrl))) return true;
  //  상태 갱신(refreshState)은 자주 돈다 — 서버 회수는 기다리지 않는다(쿠키 · 묶음은 지금 지운다 · 재검토 2026-12-14).
  await dropGatewaySession(gatewayUrl, { waitRevoke: false });
  return false;
}
/** 회사 서버의 웹 세션을 그 주소의 쿠키로 심고 지금의 토큰에 묶는다 — httpOnly · 유한한 수명. 화면의 스크립트는 이 값을 못 본다. */
async function plantGatewaySession(gatewayUrl, ses) {
  if (!ses || typeof ses.value !== "string" || !/^[^\s;,]{8,4000}$/.test(ses.value)) throw new Error("세션 값이 올바르지 않습니다.");
  //  묶음을 **먼저** 쓴다 — 쿠키를 먼저 심으면 그 사이 도는 refreshState 가 «묶음 없음» 으로 방금 심은 세션을 지운다.
  //   묶음을 못 쓰면(디스크) 쿠키도 심지 않는다(묶이지 않은 사람 로그인을 남기지 않는다).
  writeFileSync(GATEWAY_SESSION_BIND_FILE, JSON.stringify(currentGatewayBind(gatewayUrl)) + "\n", { mode: 0o600 });
  await session.defaultSession.cookies.set({
    url: gatewayUrl, name: GATEWAY_SESSION_COOKIE, value: ses.value, path: "/", httpOnly: true, secure: gatewayUrl.startsWith("https:"), sameSite: "lax",
    expirationDate: sessionCookieExpiry(ses.expiresIn, Date.now()),
  });
}
/** 서버 쪽 세션도 끝낸다(쿠키만 지우면 새어 나간 값이 수명 끝까지 산다) — 가장 짧게 기다리고, 못 닿아도 로컬 정리는 한다. */
async function revokeGatewaySession(gatewayUrl, value) {
  if (!value) return;
  try {
    await fetch(`${String(gatewayUrl).replace(/\/+$/, "")}/api/ui/logout`, {
      method: "POST", headers: { cookie: `${GATEWAY_SESSION_COOKIE}=${value}`, "content-type": "application/json" }, body: "{}", signal: AbortSignal.timeout(5000),
    });
  } catch { /* 서버에 못 닿았다 — 쿠키는 아래에서 지운다 */ }
}
/** 회사 서버의 사람 로그인을 끝낸다(로그아웃 · 묶음 어긋남 · 서버가 거부) — 서버 세션 회수 → 쿠키 · 묶음 지우기. 매니지드 주소는 dropCloudCookies 가 맡는다. */
async function dropGatewaySession(gatewayUrl = state.gatewayUrl, { waitRevoke = true } = {}) {
  const gw = gatewayUrl;
  if (!gw || upgradeRoute({ gatewayUrl: gw, cloudUrl: safeCloudUrl() }) !== "gateway") return;
  try {
    const host = cookieHost(gw);
    for (const c of await session.defaultSession.cookies.get({ name: GATEWAY_SESSION_COOKIE })) {
      if (c.domain.replace(/^\./, "").replace(/^\[|\]$/g, "").toLowerCase() !== host) continue;
      const revoking = revokeGatewaySession(gw, c.value);
      if (waitRevoke) await revoking;
      await session.defaultSession.cookies.remove(`${c.secure ? "https" : "http"}://${new URL(gw).host}${c.path || "/"}`, c.name);
    }
  } catch { /* 지울 것이 없다 */ }
  try { rmSync(GATEWAY_SESSION_BIND_FILE, { force: true }); } catch { /* 없음 */ }
}
//  서버가 그 사람 로그인을 거부했다(만료 · 회수 · 비밀번호 바꿈) — 확인한 뒤에만 끝내고 토큰 판으로 되돌린다(창이 로그인 화면에 갇히지 않게).
let verifyingSession = false;
async function verifySessionAfter401(gatewayUrl) {
  if (verifyingSession || !state.gatewaySession) return;
  verifyingSession = true;
  try {
    const sid = (await session.defaultSession.cookies.get({ url: gatewayUrl, name: GATEWAY_SESSION_COOKIE }).catch(() => [])).find((c) => c.name === GATEWAY_SESSION_COOKIE)?.value;
    if (!sid) return;
    const res = await fetch(`${String(gatewayUrl).replace(/\/+$/, "")}/api/ui/me`, { headers: { cookie: `${GATEWAY_SESSION_COOKIE}=${sid}` }, signal: AbortSignal.timeout(8000) });
    if (res.status !== 401) return;   // 사람 로그인은 멀쩡하다 — 그 401 은 다른 요청의 사정
    logLine({ stream: "raw", line: "회사 서버가 사람 로그인을 거부했습니다(만료 또는 회수) — 창을 토큰 로그인으로 되돌립니다." });
    await dropGatewaySession(gatewayUrl);
    await refreshState();
    if (signedInOf(state)) showApp();
  } catch { /* 판정 불가 — 다음 401 에서 다시 본다 */ }
  finally { verifyingSession = false; }
}
/** 웹이 묻는 지금의 로그인 판 — 단추를 보일지 정한다. 값(토큰 · 세션)은 없다. */
function loginModeView() {
  if (!signedInOf(state)) return { mode: "none", upgrade: null };
  if (selectedGatewayUrl) return { mode: "account", upgrade: null };
  if (state.gatewaySession) return { mode: "session", upgrade: null };
  return { mode: "token", upgrade: upgradeRoute({ gatewayUrl: state.gatewayUrl, cloudUrl: safeCloudUrl() }) };
}
async function upgradeLogin() {
  const now = loginModeView();
  if (now.mode === "account" || now.mode === "session") return { ok: true, mode: now.mode, already: true };
  if (now.mode !== "token" || !now.upgrade) return { ok: false, error: "로그인이 필요합니다." };
  if (running || signingIn || linkBusy || upgrading) return { ok: false, error: "이미 진행 중인 작업이 있습니다." };
  const gw = state.gatewayUrl;
  const cloud = safeCloudUrl();
  const ctl = new AbortController();
  upgrading = ctl;
  signingIn = true;
  try {
    if (now.upgrade === "account") {
      const handed = await browserLogin({
        base: cloud, createServer: createHttpServer, randomBytes, createHash, signal: ctl.signal,
        openUrl: (u) => shell.openExternal(u),
        exchange: ({ code, verifier }) => exchangeCode({ base: cloud, code, verifier, fetchImpl: fetch }),
      });
      if (handed.fallback) return { ok: false, error: upgradeErrorText("port") };
      if (!handed.ok) return handed.cancelled ? { ok: false, cancelled: true } : { ok: false, error: handed.error || upgradeErrorText(null) };
      //  같은 사람인가 — 브라우저의 계정과 이 앱의 토큰(AI 도구)이 다른 사람이면 바꾸지 않는다(창과 AI 도구의 신원이 섞이지 않게).
      const tokenMe = await fetchProfile({ gateway: gw, token: readTrim(join(LIVELY_DIR, "token")), fetchImpl: fetch }).catch(() => null);
      const tokenEmail = tokenMe && tokenMe.ok && typeof tokenMe.email === "string" ? tokenMe.email.trim().toLowerCase() : "";
      if (!tokenEmail) return { ok: false, error: upgradeErrorText("network") };
      if (tokenEmail !== String(handed.account.email || "").trim().toLowerCase()) return { ok: false, error: upgradeErrorText("mismatch") };
      try { await switchAccountSession(handed.session); } catch { return { ok: false, error: "로그인 정보를 이 앱에 저장하지 못했습니다. 다시 시도하세요." }; }
      await refreshState();
      if (!state.accountLoggedIn) return { ok: false, error: "로그인 정보를 이 앱에 저장하지 못했습니다. 다시 시도하세요." };
      accountEmail = handed.account.email; accountEmailFor = handed.session.value;
      //  accountByApp(이 PC 준비를 묻지 않음)은 세우지 않는다 — 그 표시는 로그인 창의 로그인(loginStart) 한 곳만 세운다(auto-tool D7).
      //   토큰 판 앱은 이미 이 PC 를 설정한 판이라 물을 일도 거의 없다.
      const opened = await openSignedIn({ list: handed.workspaces });
      if (!opened || opened.ok === false) return { ok: false, error: (opened && opened.error) || "라이블리 화면을 열지 못했습니다." };
      bringAppFront();
      return { ok: true, mode: "account" };
    }
    //  셀프호스팅 — 그 서버가 이 입구를 아는지 **먼저** 본다(옛 서버면 탭에 404 만 남고 10분을 기다리게 된다).
    const probe = await probeGatewayLogin({ gateway: gw, fetchImpl: fetch });
    if (probe !== true) return { ok: false, error: upgradeErrorText(probe) };
    const handed = await browserLogin({
      base: gw, path: GATEWAY_LOGIN_PATH, createServer: createHttpServer, randomBytes, createHash, signal: ctl.signal,
      openUrl: (u) => shell.openExternal(u),
      exchange: ({ code, verifier }) => exchangeGatewayCode({ gateway: gw, code, verifier, fetchImpl: fetch }),
    });
    if (handed.fallback) return { ok: false, error: upgradeErrorText("port") };
    if (!handed.ok) return handed.cancelled ? { ok: false, cancelled: true } : { ok: false, error: handed.reason ? upgradeErrorText(handed.reason) : (handed.error || upgradeErrorText(null)) };
    //  그 사이 다른 워크스페이스로 다시 로그인했으면 받은 세션을 심지 않는다(다른 서버의 세션이다).
    if (state.gatewayUrl !== gw || selectedGatewayUrl) { await revokeGatewaySession(gw, handed.session.value); return { ok: false, error: "그 사이 워크스페이스가 바뀌었습니다. 다시 시도하세요." }; }
    //  같은 사람인가 — 받은 사람 로그인과 이 앱의 토큰(AI 도구)이 다른 사람이면 심지 않고 그 세션을 끝낸다.
    const same = await sameMember({ gateway: gw, session: handed.session.value, token: readTrim(join(LIVELY_DIR, "token")), fetchImpl: fetch });
    if (same !== true) { await revokeGatewaySession(gw, handed.session.value); return { ok: false, error: upgradeErrorText(same) }; }
    try { await plantGatewaySession(gw, handed.session); } catch { return { ok: false, error: "로그인 정보를 이 앱에 저장하지 못했습니다. 다시 시도하세요." }; }
    await refreshState();
    if (!state.gatewaySession) return { ok: false, error: "로그인 정보를 이 앱에 저장하지 못했습니다. 다시 시도하세요." };
    showApp();   // 토큰이 빠졌다(appLoaded.token 이 달라졌다) — 창을 사람 로그인으로 다시 싣는다
    bringAppFront();
    return { ok: true, mode: "session" };
  } finally { upgrading = null; signingIn = false; }
}

// ── 앱 주소(lively://) ───────────────────────────────────────────────────────
/**
 * `lively://…` 을 받았다(#5965). 할 일은 순수 함수가 정한다 — deep-link.externalLinkUrl · openLinkPlan(표로 못박음).
 *  · 초대 · 재설정: 앱에는 그 화면이 없다 — 브라우저의 웹으로 넘긴다.
 *  · 열기 + 넘겨받기 코드: 브라우저의 로그인을 이 앱이 넘겨받는다(계정 서버 /app/v1/exchange) → 세션을 심고 그 워크스페이스로.
 *    코드가 죽었으면(이미 씀 · 기한 지남): 로그인돼 있으면 그냥 열고, 아니면 로그인 창을 띄우고 브라우저 로그인을 바로 시작한다.
 *  · 열기(코드 없음): 종전 그대로.
 *  · take(#6065): 어느 길이든 워크스페이스 화면이 뜨면 연결 화면(`#/connect?take=…`)으로 — 지금 그곳을 보고 있으면 해시만 바꾸고,
 *    계정 홈 · 로그인 창을 거치면 고른 곳에 들어갈 때 건다(armTake → takeArmed · takeHere). 해시는 꼴을 본 열쇠로만 짓는다(takeHash).
 *  ⚠ 코드는 기록하지도 화면에 보이지도 않는다 — 여기서 계정 서버로 한 번 보내고 버린다(오류 문장 · 대화상자에도 싣지 않는다).
 */
async function routeDeepLink(link) {
  if (!link) return;
  if (!started) { pendingLink = link; return; }
  if (link.kind !== "open") {
    let url = null;
    try { url = externalLinkUrl(link, cloudUrl()); } catch { /* 개발용 덮어쓰기가 형식 오류 */ }
    if (url) await shell.openExternal(url).catch(() => { /* 브라우저가 없다 */ });
    return;
  }
  //  링크가 무엇이든 «앱에서 시작한 로그인이 연 곳» 표식을 걷는다 — 로그인 도중에 온 링크의 입장이 그 표식을 이어받지 않게(#6066).
  appLoginArmed = false; appLoginGateway = null;
  if (linkBusy) return;   // 같은 주소가 겹쳐 왔다(두 번 누름) — 코드는 한 번만 쓰인다. 앞의 것이 끝까지 간다
  let plan;
  linkBusy = true;
  try {
    let exchanged = false, list = null, declined = false;
    if (link.code) {
      let x = { ok: false };
      try { x = await exchangeCode({ base: cloudUrl(), code: link.code, fetchImpl: fetch }); } catch { /* 주소 형식 오류 등 — 넘겨받지 못한 것으로 친다 */ }
      //  ★ 다른 계정으로 바뀌는 링크는 사람에게 묻는다(로그인 고정 — deep-link.accountSwitchPlan). 지금 계정을 모르면 먼저 물어 본다.
      if (x.ok && state.accountLoggedIn && !accountEmail) await refreshAccountEmail();
      if (x.ok && accountSwitchPlan({ signedIn: !!state.accountLoggedIn, current: accountEmail, next: x.account.email }) === "ask"
        && !(await confirmLink(accountSwitchConfirmSpec({ current: accountEmail, next: x.account.email })))) { x = { ok: false }; declined = true; }
      const before = state.accountLoggedIn ? accountEmail : null;
      if (x.ok) {
        try {
          await switchAccountSession(x.session, { same: sameAccount(before, x.account.email) });
          await refreshState();
          exchanged = !!state.accountLoggedIn;
        } catch { exchanged = false; }
        if (exchanged) {
          list = x.workspaces;
          //  링크가 계정을 들여왔거나 바꿨다 — 이 PC 설정 확인 창에 [취소] 를 준다. 같은 계정이면 그대로 둔다.
          if (!before || before.toLowerCase() !== String(x.account.email || "").toLowerCase()) { accountByApp = false; appLoginArmed = false; appLoginGateway = null; }
          accountEmail = x.account.email; accountEmailFor = x.session.value;
          loginAbort?.abort();   // 기다리던 브라우저 로그인이 있었으면 끝낸다 — 방금 이 길로 로그인됐다
        }
      }
    }
    //  take(#6065) — 워크스페이스 화면이 뜨면 연결 화면으로. 계정 바꾸기를 [취소] 했으면 버린다(다른 계정의 브라우저에서 고른 것이다).
    armTake(declined ? null : takeHash(link.take));
    const pick = exchanged && !link.ws ? pickWorkspace({ last: (readLastWorkspace() || {}).id, list }) : null;
    //  계정 바꾸기를 [취소] 했으면 링크의 워크스페이스는 버린다 — 지금 계정으로 남의 워크스페이스를 두드리지 않는다.
    plan = openLinkPlan({ hasCode: !!link.code, exchanged, ws: declined ? null : link.ws, account: !!state.accountLoggedIn, signedIn: signedInOf(state), pick });
    if (plan.do === "enter") {
      try { await openWorkspace(plan.id); hideSignIn(); }
      catch (e) {
        // 못 들어갔다 — 사유를 말한다. 방금 넘겨받은 계정이면 계정 홈을 보인다(거기서 고른다). 뒤의 입장에 밀렸으면 그쪽이 이어 간다.
        if (exchanged && !(e && (e.code === "session" || e.code === "superseded"))) { showAccountHome(); hideSignIn(); }
        void enterFailed(e, null);
      }
    } else if (plan.do === "home") { showAccountHome(); hideSignIn(); }
  } finally { linkBusy = false; }
  //  코드 없는 열기(종전 그대로) — 창만 연다. linkBusy 를 내린 뒤에 부른다(showMain 은 그 사이엔 첫 화면을 열지 않는다).
  if (plan && plan.do === "main") { showMain(); takeHere(); }
  if (plan && plan.do === "signin") {
    // 로그인 안 된 사람 — 로그인 창을 띄우고 브라우저 로그인을 바로 시작한다. 그 워크스페이스는 로그인 뒤에 연다.
    if (plan.ws) pendingWorkspace = { id: plan.ws, hash: null };
    showSignIn();
    if (plan.auto) void loginStart({ mode: "cloud" }).catch(() => { /* 사유는 로그인 창이 말한다 */ });
  }
}

/** 앱 주소를 받는 자리(시작 · 두 번째 실행 · macOS open-url)가 부른다 — 처리 중의 예외가 앱 전체의 오류 창으로 올라가지 않게 여기서 받는다. */
//  처리 중에 던졌으면 첫 화면을 연다 — 링크로 시작한 실행은 기본 창을 띄우지 않으므로(linkDecides), 그대로 두면 트레이만 남는다.
function openLink(link) { void routeDeepLink(link).catch(() => { try { showMain(); } catch { /* 창을 못 연다 — 트레이가 남는다 */ } }); }
/**
 * 앱 주소가 청한 일을 사람에게 묻는다 — 네이티브 창이라 링크를 만든 쪽이 대신 누를 수 없다. 기본은 [취소].
 *  confirmOnApp 과 달리 워크스페이스 창이 안 보여도 묻는다(링크로 막 켠 앱은 아직 창이 없다) — 그땐 앱을 앞으로 올리고 부모 없이 띄운다.
 */
async function confirmLink(spec) {
  const parent = appWinVisible() && !appWin.isMinimized() ? appWin : null;
  try { if (!parent) app.focus({ steal: true }); } catch { /* 앞으로 못 올려도 묻는다 */ }
  const r = await (parent ? dialog.showMessageBox(parent, spec) : dialog.showMessageBox(spec)).catch(() => ({ response: -1 }));
  return r.response === 0;
}

// ── 이 컴퓨터 설정(#5650 → #5965 2026-12-07 «창은 하나») ─────────────────────
/**
 * 그 워크스페이스의 주소와 멤버 토큰 — 계정으로 들어온 판은 계정 세션으로 받고(새 워크스페이스가 준비 중이면 기다린다),
 *  회사 서버에 직접 로그인한 판은 이 컴퓨터에 있는 그 로그인을 쓴다. applySetup · computerAiLogin 이 같이 쓴다.
 *  ⚠ 토큰은 메인 밖으로 나가지 않는다 — 화면에도, 진행 알림에도, 로그에도 싣지 않는다.
 * @param {{mode:"account", gateway:string, workspaceId:string}|{mode:"token", gateway:string}} target
 * @returns {Promise<{ok:true, cloud:boolean, gateway:string, token:string} | {ok:false, error:string}>}
 */
async function workspaceLogin(target) {
  if (target.mode === "account") {
    let cloud, sid = null;
    try { cloud = cloudUrl(); sid = (await session.defaultSession.cookies.get({ url: cloud, name: ACCOUNT_COOKIE })).find((c) => c.name === ACCOUNT_COOKIE)?.value || null; }
    catch { sid = null; }
    const g = await grantToken({
      base: cloud, session: { name: ACCOUNT_COOKIE, value: sid }, workspaceId: target.workspaceId, fetchImpl: fetch,
      sleep: (ms) => new Promise((res) => setTimeout(res, ms)),
      cancelled: () => !state.accountLoggedIn,   // 기다리는 사이 로그아웃했다 — 받은 토큰을 쓰지 않는다
      onWait: (why) => webProgress({ step: "cli", text: why === "provisioning" ? "워크스페이스를 준비하는 중입니다…" : "서버 응답을 다시 기다리는 중입니다…" }),
    });
    if (!g.ok) return { ok: false, error: g.error || "로그인 정보를 받지 못했습니다." };
    //  화면이 보는 워크스페이스와 서버가 답한 곳이 다르면 걸지 않는다 — 사람이 승인한 것만 한다.
    if (normGateway(g.gateway) !== normGateway(target.gateway)) return { ok: false, error: "워크스페이스 주소가 화면과 다릅니다. 워크스페이스를 다시 연 뒤 시도하세요." };
    return { ok: true, cloud: true, gateway: g.gateway, token: g.token, workspace: g.workspace };
  }
  const token = readTrim(join(LIVELY_DIR, "token"));
  if (!token) return { ok: false, error: "로그인 정보가 없습니다. 다시 로그인하세요." };
  return { ok: true, cloud: false, gateway: target.gateway, token };
}

// ── 이 PC 의 라이블리 도구 로그인 = 앱의 로그인 (#6535) ────────────────────────
//  앱이 CLI 를 부르는 동작([업데이트] · [점검] · [켜기]) 앞에서, CLI 가 로그인돼 있지 않으면 앱의 로그인으로 맞춘다.
//  판단(무엇을 · 언제 · 확인이 필요한가)은 cli-login.mjs, 여기는 배선이다. 입장 직후의 새 연결은 처음 설정(auto-tool)이 맡는다.
/**
 * CLI 의 토큰이 아직 먹히나 — 서버가 401 로 거부하면 거부된 토큰으로 적는다(rejectedToken). 못 닿으면 판정하지 않는다(모르는 것을 «거부» 로 치지 않는다).
 *  계정 판에서는 앱 창이 그 토큰을 쓰지 않아 거부를 알아챌 길이 없었다(watchTokenRejection 은 토큰 판 창의 요청만 본다).
 *  여러 곳 연결 목록이 있는 PC(#6299)는 보지 않는다 — 그 연결들의 로그인은 [이 PC를 여기에도 연결] 이 관리한다.
 */
async function checkCliToken() {
  const tok = readTrim(join(LIVELY_DIR, "token")), gw = readTrim(join(LIVELY_DIR, "gateway-url"));
  if (!tok || !gw || rejectedToken === tok || existsSync(join(LIVELY_DIR, "workspace-links", "index.json"))) return;
  try {
    const res = await fetch(`${normGateway(gw)}/api/ui/me`, { headers: { Authorization: `Bearer ${tok}` }, signal: AbortSignal.timeout(8000) });
    if (res.status === 401) rejectedToken = tok;
  } catch { /* 못 닿았다 — 판정하지 않는다 */ }
}
/** 지금의 사실로 CLI 로그인 계획을 세운다(cli-login.mjs cliLoginPlan). 토큰이 있으면 먹히는지 먼저 본다 — 거부된 토큰은 없는 것과 같다. */
async function cliLoginPlanNow() {
  await checkCliToken();
  let target;
  try { target = aiLoginTargetNow(); } catch (e) { target = { error: String((e && e.message) || e) }; }
  const f = linkFacts();
  return cliLoginPlan({ target, cliFound: !!locateCli(existsSync), token: f.token, tokenRejected: f.tokenRejected,
    boundGateway: readTrim(join(LIVELY_DIR, "gateway-url")), nodeAgent: f.nodeAgent, linksIndex: f.linksIndex });
}
/**
 * CLI 로그인을 앱의 로그인으로 맞춘다 — 계획(cliLoginPlanNow)대로. 계정 세션으로 그 워크스페이스의 토큰을 받아 `lively login --use-env-token` 으로 저장한다.
 *  순서(무엇을 · 확인이 있을 때만 · 대상이 그대로일 때만)는 cli-login.mjs runCliLoginSync 에 있고, 여기는 실제 일(받기 · 저장)을 넣는다.
 *  ⚠ 토큰은 메인 밖으로 나가지 않는다 — env 로만 CLI 에 넘기고, 화면 · 진행 알림 · 기록에 싣지 않는다(workspaceLogin 과 같다).
 *  consent — 사람이 방금 그 주소(cliLoginTo)가 적힌 네이티브 확인 창을 승인했나. 로그인은 확인을 받았을 때만 한다(cli-login.mjs 머리말 ★).
 *  맞출 것이 없거나 어디에 맞출지 모르면 아무것도 하지 않고 ok 다 — 부른 동작이 그대로 돈다(그 동작의 실패 사유는 앱의 말로 바뀐다 — computer-bridge appWords).
 *  부르는 쪽이 «작업 중»(computerBusy)을 잡고 부른다.
 * @returns {Promise<{ok:true, did:boolean} | {ok:false, error:string}>}
 */
function syncCliLogin(plan, { consent }) {
  return runCliLoginSync(plan, { consent }, {
    //  묻는 사이 다른 워크스페이스로 옮겼거나 로그아웃했으면 걸지 않는다 — 확인 창에 적은 곳에만 건다.
    still: (target) => sameLoginTarget(target, aiLoginTargetNow()),
    grant: (target) => workspaceLogin(target),
    save: (login) => start("login-token", { gateway: login.gateway }, { internal: true, env: {
      LIVELY_TOKEN: login.token, LIVELY_LINK_NAME: login.workspace || "" } }),
    progress: (label) => webProgress(progressOfRow({ id: "cli", label, status: "run" })),
  });
}

/**
 * 고른 AI 도구를 이 컴퓨터에 설치 · 연결한다 — 워크스페이스 화면의 설정 칸이 부른다(livelyDesktop.computer.setupApply → computerSetupApply).
 *  걸음: 명령어 확보 · 로그인 저장 → 도구 설치 · 연결 → 작업 폴더 → 노드. 각 줄의 결과를 진행 알림으로 보내고,
 *  한 줄이 실패해도 나머지는 계속한다(명령어 · 로그인 실패만 멈춘다).
 *  ⚠ 이 함수는 **묻지 않는다** — 부르기 전에 네이티브 확인을 받았어야 한다(computerSetupApply). 줄 목록은 확인 창에 적은 그것이다.
 * @param {{ tools:string[], target:{mode:"account", gateway:string, workspaceId:string}|{mode:"token", gateway:string}, rows:object[] }} o
 * @returns {Promise<{ok:boolean, error?:string}>}
 */
async function applySetup({ tools, target, rows: rows0, still }) {
  let rows = rows0;
  const markRow = (id, status, extra) => {
    rows = rows.map((r) => (r.id === id ? { ...r, status, ...(extra || {}) } : r));
    webProgress(progressOfRow(rows.find((r) => r.id === id)));
  };
  const finish = () => {
    const res = setupResultOf(rows);
    //  «나중에» 표시는 이 컴퓨터 설정을 **다 밟았을 때만** 지운다 — 도구만 깐 판(#6015)은 작업 폴더 · 노드를 하지 않았다.
    if (res.ok && rows.some((r) => r.id === "workroot")) { try { rmSync(SETUP_SKIPPED_FILE, { force: true }); } catch { /* 없음 */ } }
    return res;
  };

  // ① 로그인 — 이 워크스페이스의 주소와 토큰. 계정으로 들어온 판은 계정 세션으로 받는다(새 워크스페이스가 준비 중이면 기다린다).
  //  토큰은 메인 밖으로 나가지 않는다 — 화면에도, 진행 알림에도, 로그에도 싣지 않는다.
  markRow("cli", "run");
  const login = await workspaceLogin(target);
  if (!login.ok) { markRow("cli", "fail", { reason: login.error }); return finish(); }

  // ② 명령어 — 클라우드는 클라우드에서, 회사 서버는 그 서버에서 받는다(ensureCli 머리말).
  let c;
  try { c = await ensureCli({ url: login.cloud ? cloudUrl() : login.gateway, cloud: login.cloud }); } catch (e) { c = { ok: false, error: e.message }; }
  if (!c.ok) { markRow("cli", "fail", { reason: c.error }); return finish(); }
  //  앱이 권한 설치(auto-tool)는 저장 직전에 «아직 그 워크스페이스를 보고 있나» 를 본다 — 명령어를 까는 몇 분 사이 옮겼으면 매지 않는다(확인 창에 적은 곳에만 맨다).
  if (still && !still()) { markRow("cli", "fail", { reason: "워크스페이스가 바뀌어 로그인 정보를 저장하지 않았습니다." }); return finish(); }
  // 로그인 정보를 이 PC 에 저장한다 — 토큰은 argv 가 아니라 env 로(ipc-contract login-token 주석).
  const links = pcLinks();
  //  #6535 살아 있는 연결이 없으면(로그아웃이 남긴 gateway-url 한 줄뿐) 매인 곳이 없는 PC 다 — 지금 워크스페이스로 로그인을 저장한다.
  const bound = pcLive() ? presentGateway() : "";
  if ((bound || links) && bound !== normGateway(login.gateway)) {
    markRow("cli", "fail", { reason: "먼저 내 컴퓨터에서 이 워크스페이스에 PC를 연결해 주세요." });
    return finish();
  }
  // 기존 연결의 도구 배선은 공용 설치본에서만 한다. 연결을 추가하는 동작은 별도 확인을 받는다.
  const lr = links ? { ok: true } : await start("login-token", { gateway: login.gateway }, { internal: true, env: {
    LIVELY_TOKEN: login.token, LIVELY_LINK_NAME: login.workspace || "" } });
  if (!lr.ok) { markRow("cli", "fail", { reason: lr.error || "로그인 정보를 저장하지 못했습니다." }); return finish(); }
  markRow("cli", "done");

  //  ③ ~ ⑤ 는 **줄이 있을 때만** 밟는다 — 확인 창에 적지 않은 일은 하지 않는다(#6015 AI 로그인의 도구 설치는 ④ · ⑤ 가 없고 — setupRows toolsOnly,
  //   앱이 권한 도구 설치는 ③ 이 없다 — auto-tool.firstRunRows).
  const hasRow = (id) => rows.some((r) => r.id === id);
  let ir = null;
  // ③ AI 도구 설치·연결 — 여러 개를 한 번에(새 CLI). 구 CLI 면 첫 도구만 종전 명령으로.
  if (hasRow("connect")) {
    markRow("connect", "run");
    const multi = (state.cliCaps || []).includes("install-multi");
    const onStep = (e) => {
      const m = /^harness-install:(.+)$/.exec(String(e.id || ""));
      if (!m) return;
      const st = e.status === "start" ? "run" : e.status === "done" ? "done" : e.status === "fail" ? "fail" : null;
      if (st) markRow(`install:${m[1]}`, st, st === "fail" ? { reason: e.reason || e.extra?.reason || null } : undefined);
    };
    ir = multi
      ? await start("install-multi", { harnesses: tools }, { internal: true, onStep })
      : await start("install", { harness: tools[0] });
  }

  // 새 PC 자동 설정에는 connect 줄이 없다. 부트스트랩이 lively.mjs 하나만 놓았더라도
  // 작업 폴더·노드 명령을 실행하기 전에 필요한 키트 파일을 설치한다.
  let repairError = "";
  const missingKit = await repairSetupKit(rows,
    (file) => existsSync(join(LIVELY_DIR, file)),
    async (missing) => {
      webProgress(progressOfRow({ id: "kit-repair", label: `라이블리 키트 파일 복구 · ${missing.join(", ")}`, status: "run" }));
      const ur = await start("update", {}, { internal: true });
      if (!ur?.ok) repairError = ur?.error || "키트 업데이트에 실패했습니다.";
    });
  if (hasRow("connect")) {
    const after = detectNow();
    for (const r of [...rows]) {
      if (!r.id.startsWith("install:") || r.status === "fail") continue;
      if (!after.includes(r.harness)) markRow(r.id, "fail", { reason: r.reason || "설치를 마쳤지만 실행 파일을 찾지 못했습니다." });
      else markRow(r.id, "done");
    }
  }
  if (missingKit.length) {
    markRow(hasRow("connect") ? "connect" : "cli", "fail", {
      reason: [ir?.error, repairError, `라이블리 키트 파일이 빠졌습니다: ${missingKit.join(", ")}.`].filter(Boolean).join(" "),
    });
    for (const id of ["workroot", "node"]) if (hasRow(id)) markRow(id, "skip");
    return finish();
  }
  if (ir) markRow("connect", ir.ok ? "done" : "fail", ir.ok ? undefined : { reason: ir.error || "AI 도구를 연결하지 못했습니다." });

  // ④ 작업 폴더 — 고정 자리(~/workspace)다. 웹 화면이 경로를 정하지 못한다.
  if (hasRow("workroot")) {
    markRow("workroot", "run");
    try { mkdirSync(WORK_ROOT, { recursive: true }); } catch { /* CLI 가 사유를 말한다 */ }
    const wr = (state.cliCaps || []).includes("work-root-add")
      ? await start("work-root-add", { path: WORK_ROOT }, { internal: true, env: targetEnv(login.gateway) })
      : { ok: false, error: "이 라이블리 명령어 버전은 작업 폴더 등록을 지원하지 않습니다." };
    markRow("workroot", wr.ok ? "done" : "fail", wr.ok ? undefined : { reason: wr.error || "작업 폴더를 등록하지 못했습니다." });
  }

  // ⑤ 웹에서 이 컴퓨터 쓰기(노드) — 이미 돌거나 이 컴퓨터가 게이트웨이 박스면 건너뛴다(web-shell.nextAfterSetup).
  if (hasRow("node")) {
    markRow("node", "run");
    if (!nextAfterSetup(state)) markRow("node", "done");
    else {
      const nr = await start("node-start", {});
      markRow("node", nr.ok ? "done" : "fail", nr.ok ? undefined : { reason: nr.error || "켜지 못했습니다." });
    }
  }
  return finish();
}

/**
 * livelyDesktop.computer.setupApply — 입력을 거르고(허용 목록) · 어디에 걸지 정하고 · **네이티브 확인을 받은 뒤에만** 설치한다.
 *  답은 `{ ok, error?, state }` 다. 거절(입력 오류 · 걸 곳 없음 · 사람이 취소)도 이 꼴로 답한다 — 아무것도 깔지 않았다는 뜻이다.
 */
async function computerSetupApply(arg) {
  const fail = (error) => ({ ok: false, error, state: computerState() });
  const v = parseSetupTools(arg);
  if (!v.ok) return fail(v.error);
  await autoTool.wait();   // 앱이 권한 도구 설치가 도는 중이면(묻는 중 포함) «작업 중» 으로 거절하지 않고 끝나길 기다린다
  if (running || computerBusy || signingIn) return fail(COMPUTER_BUSY);
  let cloud;
  try { cloud = cloudUrl(); } catch (e) { return fail(e.message); }
  const target = setupTargetOf({
    account: !!state.accountLoggedIn, selected: selectedGatewayUrl, cloud, workspaceId: workspaceIdFor(selectedGatewayUrl),
    gatewayUrl: state.gatewayUrl, hasToken: !!state.loggedIn && !state.tokenRejected,
  });
  if (target.error) return fail(target.error);
  const rows = setupRows({
    tools: v.tools, detected: detectNow(), cliUsable: !!(state.cliFound && !state.cliOutdated && !state.cliBroken),
    workRoot: tildePath(WORK_ROOT), node: true,
  });
  let out;
  computerBusy = "setup"; pushComputerChange();   // 확인 창이 떠 있는 동안에도 «작업 중» 이다 — 겹쳐 부르면 창이 또 뜨지 않게
  try {
    // ★ 깔기 전에 사람에게 묻는다 — 무엇을 까는지 전부 적는다(줄 목록 = 실제로 밟을 걸음). [취소] 가 기본 단추다.
    //  [취소] 는 실패가 아니다 — cancelled 를 실어 화면이 오류로 알리지 않게 한다(web/lib/computer-rules.ts actionResult).
    if (!(await confirmOnApp(setupConfirmSpec({ rows, target: hostOf(target.gateway) })))) out = { ok: false, cancelled: true, error: "취소했습니다." };
    else out = await applySetup({ tools: v.tools, target, rows });
  } catch (e) { out = { ok: false, error: String(e?.message || e) }; }
  finally { computerBusy = null; }
  await refreshState({ deep: true });   // 방금 깐 것을 실측으로 되읽는다(도구 연결 · 노드) — 바뀐 값이 화면으로도 간다
  return { ...out, state: computerState() };
}
// ── 새 PC 에서 라이블리 도구 설치를 먼저 권한다 (#6015) — 판단 · 순서는 auto-tool.mjs, 여기는 배선 ────────────────
//  실행 창을 없앤 뒤로(057502a95) 도구 설치는 설정 칸의 [설정 시작] 을 찾아 눌러야만 시작됐다 — 앱을 받아 처음 설정을 끝낸 사람이
//   «라이블리 도구가 아직 설치되지 않았습니다» 를 봤다. 계정으로 워크스페이스에 들어온 직후 명령어가 없거나 노드가 등록된 적 없으면 한 번 묻고
//   명령어 · 작업 폴더 · 웹에서 이 PC 쓰기를 밟는다(#6004 — AI 는 이 PC 에서 돈다).
//  ⚠ 묻지 않고 깔지 않는다(CB14) — 입장은 앱 주소(lively://open)로도 일어나고, 그 링크는 누구나 만들어 보낼 수 있다. 그 판이면 [취소] 가 있다.
//   예외는 하나 — 사람이 이 앱에서 시작한 로그인이 연 그 워크스페이스는 묻지 않는다(#6066 — 고를 단추가 하나뿐인 창이었다 · asklessFor).
const autoTool = createAutoTool({
  //  사실은 그 자리에서 다시 잰다(파일 유무 — 싸다). 30초 폴링의 옛 값으로 판단하지 않는다.
  facts: () => ({
    target: aiLoginTargetNow(),
    cliFound: !!locateCli(existsSync),
    nodeRegistered: nodeKnown ? !!state.nodeRegistered : null,
    nodeSelfBox: state.nodeSelfBox === true,
    //  #6535 살아 있는 연결(CLI 로그인 · 노드 · 여러 곳 목록)이 있을 때만 그 주소가 «매인 곳» 이다 — 로그아웃이 남긴 한 줄은 아니다.
    boundGateway: pcLive() ? readTrim(join(LIVELY_DIR, "gateway-url")) : null,
    skipped: existsSync(SETUP_SKIPPED_FILE),
    busy: !!(running || computerBusy || aiLoginSlot.current()),
  }),
  visible: () => appWinVisible() && !appWin.isMinimized(),
  hold: () => { computerBusy = "tool-install"; pushComputerChange(); },
  //  네이티브 확인 — 워크스페이스 창에 붙여 띄우고, 사람이 누른 단추 번호를 그대로 돌려준다(창을 못 띄웠으면 null — «묻지 못했다»).
  //  사람이 이 앱에서 로그인을 시작했으면 묻지 않고 곧바로 준비한다 — 그동안 화면은 온보딩 영상과 그 아래 진행 줄을 보인다(#6066).
  //   링크로 들어온 판(누가 시작했는지 모른다)만 [설정하기] · [취소] 로 묻는다.
  askless: (target) => asklessFor({ accountByApp, appLoginGateway, target }),
  confirm: () => dialog.showMessageBox(appWin, autoToolConfirmSpec({ canCancel: true })).then((r) => r.response, () => null),
  declined: () => markSetupLater(),
  apply: async (target, { fresh }) => {
    const before = accountEmail, still = () => sameLoginTarget(target, aiLoginTargetNow());
    const r = await applySetup({ tools: [], target, rows: firstRunRows({ workRoot: tildePath(WORK_ROOT) }), still });
    //  처음 설치하는 컴퓨터면 격리 실행도 이어서 뒤에서 준비한다(#6707, 상민 2026-12-23 — 따로 묻지 않는다). 위 설정이 실패했어도 한다. 서로 기대지 않는다.
    //   «작업 중» 을 놓기 전에 시작해야 화면이 준비하겠느냐고 묻지 않는다.
    if (quietGuestOk({ fresh, before, now: accountEmail, sameTarget: still() })) await guest?.begin(target.gateway);
    return r;
  },
  release: async () => {
    if (computerBusy === "tool-install") computerBusy = null;
    await refreshState({ deep: true }).catch(() => { /* 다음 폴링이 되읽는다 */ });
    pushComputerChange();
  },
});
/** 워크스페이스에 들어온 직후 부른다 — 기다리지 않는다. kick 은 던지지 않는다(auto-tool.mjs). */
function kickAutoTool() {
  //  ★ 결과를 버리지 않는다(#6095) — 실패하면 사유를 창으로 알리고 기록 파일에 남긴다. 입장은 여전히 기다리지 않는다.
  void autoTool.kick().then(reportAutoToolFail, () => { /* kick 은 던지지 않는다 */ });
}
/** (#6095) 이 PC 설정 실패를 사람에게 — 기록 파일 · 화면 진행 줄 · 알림 창. 실패가 아니면 아무것도 안 한다. */
function reportAutoToolFail(r) {
  const spec = autoToolFailSpec(r);
  if (!spec) return;
  appendSetupLog("이 PC 설정", spec.reason);
  //  진행 줄은 applySetup 이 그 줄의 실패로 이미 보냈다 — 여기서 또 보내면 같은 실패가 두 번 보인다.
  //  창은 사람이 보고 있을 때만 — 설치는 몇 분 걸려 그사이 창을 숨기거나 내렸을 수 있다(숨은 창에 붙은 알림을 띄우지 않는다). 기록은 늘 남는다.
  if (!appWin || appWin.isDestroyed() || !appWinVisible() || appWin.isMinimized()) return;
  const { reason: _r, ...box } = spec;
  void dialog.showMessageBox(appWin, box).catch(() => { /* 창을 못 띄워도 기록은 남았다 */ });
}
/** (#6095) 설정 실패 기록 — `~/.lively/logs/desktop-setup.log`. 앱은 CLI 출력을 화면에만 흘려 실패 사유가 어디에도 안 남았다. */
const SETUP_LOG_FILE = join(LIVELY_DIR, "logs", "desktop-setup.log");
function appendSetupLog(what, error) {
  try { mkdirSync(dirname(SETUP_LOG_FILE), { recursive: true }); appendFileSync(SETUP_LOG_FILE, setupFailLogLine(new Date(), what, error)); }
  catch { /* 못 적어도 화면 알림은 간다 */ }
}
/** «나중에» 표시를 남긴다(아무것도 깔지 않는다) — 설정 칸의 [나중에 하기] 와 앱이 권한 설치의 [나중에] 가 같이 쓴다. */
function markSetupLater() {
  try { mkdirSync(LIVELY_DIR, { recursive: true }); writeFileSync(SETUP_SKIPPED_FILE, new Date().toISOString() + "\n"); }
  catch { /* 못 적으면 다음에 다시 권할 뿐이다 */ }
}
// ── 이 컴퓨터에서 받는 AI 로그인 (#6015) — 규약 · 판단은 ai-login-local.mjs, 여기는 배선 ────────────────
const AI_LOGIN_DIR = join(LIVELY_DIR, "ai-login");   // 로그인마다 그 아래 난수 폴더 하나(0700) — 끝나면 지운다. 앱이 뜰 때도 통째로 치운다(중간에 죽은 판의 찌꺼기).
const aiLoginSlot = createAiLoginSlot();             // 한 번에 하나 — 도는 판 { ctl:AbortController, url:string|null, done:Promise }
/** 지금 이 창이 보는 워크스페이스 · 로그인 방식(설정과 같은 판정). 계정 서버 주소가 틀리면 던진다. */
function aiLoginTargetNow() {
  return setupTargetOf({
    account: !!state.accountLoggedIn, selected: selectedGatewayUrl, cloud: cloudUrl(), workspaceId: workspaceIdFor(selectedGatewayUrl),
    gatewayUrl: state.gatewayUrl, hasToken: !!state.loggedIn && !state.tokenRejected,
  });
}
/**
 * 그 AI 도구를 이 PC 에 깔 때의 두 걸음 — 무엇을 까는지 적어 묻고(네이티브 확인) · 그 목록 그대로 깐다.
 *  computerAiLogin(ChatGPT → Codex) · computerAiTool(#6220 Claude → Claude Code) 이 같이 쓴다 — 무엇을 어떤 확인으로 까는지가 한 곳이다.
 *  · 이미 연결된 도구는 그대로 두고 이 도구를 더해 깐다. 줄 목록 = 실제로 밟을 걸음(확인 창에 적은 그 목록을 그대로 깐다).
 *  · ★ 이 PC 에 명령어가 아직 없으면(처음 설정 — 앱이 권한 설치를 [나중에] 로 넘겼다) 작업 폴더 · 웹에서 이 PC 쓰기도 함께 한다(#6004).
 *    AI 는 이 PC 에서 돈다 — 도구만 깔고 웹에서 이 PC 쓰기가 꺼져 있으면 연결한 AI 를 쓸 곳이 없다. 명령어가 이미 있으면 도구만 깐다.
 *  use — 연결할 때 도구만 까는 길(로그인은 이 PC 에서 하지 않는다)이면 확인 창이 «이 컴퓨터에서 쓰려면» 이라고 말한다.
 */
function aiToolSteps({ harness, target, service, tool, use = false }) {
  let tools = [], rows = [];   // 깔 것 — 확인 창에 적은 그 목록을 그대로 깐다
  const plan = () => {
    tools = toolsWith(HARNESS_ORDER, state.harnessWired, harness, detectNow());   // 깔린 것만 «이미 연결» (#6173 — 라이블리가 써 둔 훅만 있는 Claude 를 함께 깔던 것)
    const firstRun = !state.cliFound;
    rows = setupRows({
      tools, detected: detectNow(), cliUsable: !!(state.cliFound && !state.cliOutdated && !state.cliBroken),
      workRoot: tildePath(WORK_ROOT), node: firstRun, toolsOnly: !firstRun,
    });
  };
  const apply = async () => {
    const done = await applySetup({ tools, target, rows });
    await refreshState({ deep: true });   // 방금 깐 것을 실측으로 되읽는다 — 설정 칸에도 간다
    return done;
  };
  return {
    confirmInstall: () => { plan(); return confirmOnApp(aiToolInstallConfirmSpec({ rows, target: hostOf(target.gateway), service, tool, use })); },
    install: apply,
    //  (#6250) 있는 도구가 라이블리와 이어졌나 — ensureAiTool 이 false 일 때만 묻고 잇는다.
    //   · 2분 안에 읽은 «이어짐» 은 그대로 쓴다 — 다시 재기(lively status --json)는 MCP 점검까지 해서 [연결] 마다 몇 초씩 걸릴 수 있다.
    //     «안 이어짐» 은 늘 다시 잰다(묻기 전에 지금 상태를 본다).
    //   · 명령어가 없으면 이어질 수 없다(false — 이을 때 명령어부터 깐다: 처음 설정 줄). 다시 잰 **뒤에** 본다(그 사이 깔렸을 수 있다).
    //   · 이 PC 의 명령어가 도구 축을 모르면(구 CLI) · 못 읽었으면 null. 이었는데도 «안 이어짐» 이던 도구는 이 실행 동안 null(묻지 않는다).
    wired: async () => {
      if (wireMismatch.has(harness)) return null;
      if (state.harnessKnown && state.harnessWired?.[harness] === true && Date.now() - (state.harnessReadAt || 0) < 120_000) return true;
      patchState({ harnessKnown: false });   // 이번에 못 읽으면 «모름» 으로 남는다(옛 판의 답을 쓰지 않는다)
      await refreshState({ deep: true });
      if (!state.cliFound) return false;
      return state.harnessKnown ? state.harnessWired?.[harness] === true : null;
    },
    confirmWire: () => { plan(); return confirmOnApp(aiToolWireConfirmSpec({ rows, target: hostOf(target.gateway), service, tool })); },
    wire: apply,
    onWireMismatch: () => { wireMismatch.add(harness); logLine({ stream: "stderr", line: `${tool}를 라이블리와 이었지만 상태가 여전히 «연결 안 됨» 입니다 — 이번 실행 동안은 다시 묻지 않습니다.` }); },
    unwiredText: `${tool}를 라이블리와 연결하지 못했습니다. 앱을 다시 연 뒤 시도하세요.`,
  };
}
//  (#6250) 이었는데도 상태가 «안 이어짐» 이던 도구 — 이 실행 동안은 묻지 않는다(이음을 알아보는 자리가 어긋난 PC 에서 [연결] 마다 묻지 않게).
const wireMismatch = new Set();
/** (#6250) 지금 아는 값으로 본 «그 도구가 라이블리와 이어졌나» — 다시 재지 않는다. false = 이어지지 않았다고 안다 · null = 모른다. */
function wiredHint(harness) {
  if (wireMismatch.has(harness)) return null;
  if (!state.cliFound) return false;
  return state.harnessKnown ? state.harnessWired?.[harness] === true : null;
}

/**
 * livelyDesktop.computer.aiTool (#6220, 상민 2026-12-14 «하네스는 가져오기에서 클로드 누르면 그때 클로드 코드 깔게») —
 *  가져오기에서 그 AI 의 [연결] 을 누르면 **그 도구가 이 PC 에 있게** 한다. 로그인은 하지 않는다(Claude 로그인은 종전대로 화면이 서버에서 받는다).
 *  · 이미 있으면 묻지도 깔지도 않는다 — 다른 작업이 돌고 있어도 «있음» 은 답한다(읽기만 한다).
 *  · 없으면 무엇을 까는지 적어 묻고(네이티브 · [취소] 가 기본), 승인하면 그것만 깐다(aiToolSteps — ChatGPT 로그인의 도구 설치와 같은 걸음).
 *  답은 `{ ok:true, installed }`(installed 거짓 = 이미 있었다) · `{ ok:false, reason, error, cancelled? }` 뿐이다 — 실행 파일 경로는 싣지 않는다.
 *  순서 판단은 ai-login-local.mjs 의 ensureAiTool 이 한다(시험은 그쪽) — 여기는 무엇이 무엇인지 잇기만 한다.
 */
async function computerAiTool(arg) {
  const fail = (reason, error) => ({ ok: false, reason, error });
  const v = parseAiToolArg(arg);
  if (!v.ok) return fail("input", v.error);
  const findBin = () => findHarnessBin({ id: v.harness, exists: existsSync, env: process.env, home: homedir() });
  //  있고 이어졌으면(또는 모르면) 곧바로 답한다 — 다른 작업이 돌고 있어도(읽기만 한다). 이어지지 않았다고 알면(#6250) 아래에서 묻고 잇는다.
  if (findBin() && wiredHint(v.harness) !== false) return { ok: true, installed: false };
  await autoTool.wait();   // 앱이 권한 도구 설치가 도는 중이면(묻는 중 포함) 거절하지 않고 끝나길 기다린다 — 처음 온 사람이 곧바로 [연결] 을 누른다
  if (running || computerBusy || signingIn || aiLoginSlot.current()) return fail("busy", COMPUTER_BUSY);
  if (!appWinVisible() || appWin.isMinimized()) return fail("busy", "라이블리 창을 연 뒤 다시 시도하세요.");
  let target;
  try { target = aiLoginTargetNow(); } catch (e) { return fail("target", e.message); }
  if (target.error) return fail("target", target.error);
  const spec = AI_TOOL_ON_CONNECT[v.harness];
  computerBusy = "ai-tool"; pushComputerChange();
  try {
    const r = await ensureAiTool({
      findBin,
      ...aiToolSteps({ harness: v.harness, target, service: spec.label, tool: spec.tool, use: true }),
      missingText: `${spec.tool}를 설치했지만 찾지 못했습니다. 앱을 다시 연 뒤 시도하세요.`,
    });
    if (r.ok && (r.installed === true || r.wired === true)) pokeNodeAi();   // (#6237) 노드가 새 AI 를 곧바로 알게(15초 판을 기다리지 않는다)
    return r.ok ? { ok: true, installed: r.installed === true, ...(r.wired === true ? { wired: true } : {}) } : r;
  } catch (e) {
    return fail("failed", progressOfError(e)?.text || `${spec.tool}를 설치하지 못했습니다.`);
  } finally { computerBusy = null; pushComputerChange(); }
}

/** (#6237) 노드에게 «이 PC 의 AI 를 깔았다 · 로그인했다» 고 알린다 — 노드가 이 파일의 시각을 보고 곧바로 다시 잰다(src/node/agent.ts). 못 적으면 노드의 주기가 잡는다. */
function pokeNodeAi() {
  try { mkdirSync(LIVELY_DIR, { recursive: true }); writeFileSync(join(LIVELY_DIR, PC_LOGIN_POKE), new Date().toISOString() + "\n"); }
  catch { /* 노드는 다음 판(15초 · 1분)에 다시 잰다 */ }
}

/**
 * livelyDesktop.computer.aiPcLogin (#6237, 상민 2026-12-14 «당연히 앱에서 AI 로그인하면 그 PC 에도 반영돼야지 · AI 로그인은 PC 에 한 번») —
 *  가져오기의 [연결] 이 **이 PC 의 평소 자리**에 로그인한다. 서버로 올리지 않는다(이 PC 의 세션이 그 로그인으로 돈다 · 중앙 로그인은 따로다).
 *  · 이미 로그인돼 있으면 브라우저를 열지 않고 `{ ok:true, already:true }` — 도구가 없으면 무엇을 까는지 적어 묻고 깐 뒤 잇는다.
 *  · 한 번에 하나 — ChatGPT 의 올리는 로그인과 같은 자리(aiLoginSlot)를 쓴다(취소 · 브라우저 다시 열기도 같다). 끝나면 노드에 알린다.
 *  순서 판단은 ai-login-local.mjs 의 aiPcLoginFlow 가 한다(시험은 그쪽) — 여기는 무엇이 무엇인지 잇기만 한다.
 */
async function computerAiPcLogin(arg) {
  const fail = (reason, error) => ({ ok: false, reason, error });
  const v = parseAiPcLoginArg(arg);
  if (!v.ok) return fail("input", v.error);
  await aiLoginSlot.clear();
  await autoTool.wait();
  if (running || computerBusy || signingIn || aiLoginSlot.current()) return fail("busy", COMPUTER_BUSY);
  if (!appWinVisible() || appWin.isMinimized()) return fail("busy", "라이블리 창을 연 뒤 다시 시도하세요.");
  let target;
  try { target = aiLoginTargetNow(); } catch (e) { return fail("target", e.message); }
  if (target.error) return fail("target", target.error);
  const spec = AI_LOGIN_PC[v.harness];
  computerBusy = "ai-login"; pushComputerChange();
  const run = aiLoginSlot.start((r) => {
    r.origin = spec.origin;   // [브라우저 다시 열기] 가 받는 출처 — 이 로그인의 것
    return aiPcLoginFlow({
      harness: v.harness, signal: r.ctl.signal,
      findBin: () => findHarnessBin({ id: v.harness, exists: existsSync, env: process.env, home: homedir() }),
      ...aiToolSteps({ harness: v.harness, target, service: spec.label, tool: spec.tool }),
      missingText: `${spec.tool}를 설치했지만 찾지 못했습니다. 앱을 다시 연 뒤 시도하세요.`,
      status: (bin) => pcLoginStatus({ harness: v.harness, bin, spawn, env: process.env, signal: r.ctl.signal }),
      progress: () => webProgress({ step: "ai-login", text: "브라우저에서 로그인을 기다리는 중입니다." }),
      login: (bin) => runPcAiLogin({ harness: v.harness, bin, spawn, env: process.env, signal: r.ctl.signal, onUrl: (u) => { r.url = u; } }),
      poke: pokeNodeAi,
    });
  }, {
    onError: (e) => fail("failed", progressOfError(e)?.text || "로그인하지 못했습니다."),
    onEnd: () => { computerBusy = null; pushComputerChange(); },
  });
  const out = await run.done;
  //  브라우저에서 끝냈다 — 사람이 돌아올 자리(라이블리 창)를 앞으로 가져온다(이미 로그인돼 있었으면 브라우저를 열지 않았으니 그대로).
  if (out.ok && !out.already) setTimeout(() => {
    if (aiLoginSlot.current()) return;
    try { app.focus({ steal: true }); if (appWin && !appWin.isDestroyed()) { appWin.show(); appWin.focus(); } } catch { /* 앞으로 못 와도 연결은 됐다 */ }
  }, 700);
  return out;
}

/**
 * livelyDesktop.computer.aiLogin — 이 컴퓨터의 그 AI 도구로 브라우저 로그인을 돌리고, 결과를 **지금 보는 워크스페이스**로 올린다.
 *  답은 `{ ok, reason?, error?, cancelled? }` 뿐이다 — 로그인 결과(토큰)는 싣지 않는다.
 *  · 로그인 자체엔 네이티브 확인이 없다(사람의 확인은 브라우저의 허용 화면이다). 다만 워크스페이스 창이 보일 때만 한다 — 안 보이는 화면이 브라우저를 열지 못한다.
 *  · 도구가 없으면 무엇을 까는지 적어 묻고(네이티브), 승인하면 **도구만** 깐 뒤 잇는다.
 *  · 앞선 로그인이 아직 돌면 그것을 멈추고 새로 한다 — 화면을 새로 고친 뒤의 [다시 시도] 가 «작업 중» 에 막히지 않게.
 *  순서와 취소 판단은 ai-login-local.mjs 의 aiLoginFlow · createAiLoginSlot 이 한다(시험은 그쪽) — 여기는 무엇이 무엇인지 잇기만 한다.
 */
async function computerAiLogin(arg) {
  const fail = (reason, error) => ({ ok: false, reason, error });
  const v = parseAiLoginArg(arg);
  if (!v.ok) return fail("input", v.error);
  await aiLoginSlot.clear();
  await autoTool.wait();   // 앱이 권한 도구 설치가 도는 중이면(묻는 중 포함) 거절하지 않고 끝나길 기다린다 — 처음 온 사람이 곧바로 [연결] 을 누른다
  if (running || computerBusy || signingIn || aiLoginSlot.current()) return fail("busy", COMPUTER_BUSY);
  if (!appWinVisible() || appWin.isMinimized()) return fail("busy", "라이블리 창을 연 뒤 다시 시도하세요.");
  let target;
  try { target = aiLoginTargetNow(); } catch (e) { return fail("target", e.message); }
  if (target.error) return fail("target", target.error);
  const spec = AI_LOGIN_LOCAL[v.harness];
  computerBusy = "ai-login"; pushComputerChange();
  const run = aiLoginSlot.start((r) => aiLoginFlow({
    harness: v.harness, purpose: v.purpose, signal: r.ctl.signal,
    findBin: () => findHarnessBin({ id: v.harness, exists: existsSync, env: process.env, home: homedir() }),
    ...aiToolSteps({ harness: v.harness, target, service: spec.label, tool: spec.tool }),
    missingText: `${spec.tool}를 설치했지만 찾지 못했습니다. 앱을 다시 연 뒤 시도하세요.`,
    progress: () => webProgress({ step: "ai-login", text: "브라우저에서 로그인을 기다리는 중입니다." }),   // 화면이 이 걸음을 보고 «브라우저를 여는 중» · [브라우저 다시 열기] 를 그린다
    login: (bin) => runLocalAiLogin({
      harness: v.harness, bin, tmpHome: join(AI_LOGIN_DIR, randomBytes(9).toString("hex")), spawn,
      mkdir: (p) => mkdirSync(p, { recursive: true, mode: 0o700 }),
      rm: (p) => rmSync(p, { recursive: true, force: true }),
      readFile: (p) => readFileSync(p, "utf8"),
      env: process.env, signal: r.ctl.signal, onUrl: (u) => { r.url = u; },
    }),
    sameTarget: () => sameLoginTarget(target, aiLoginTargetNow()),
    workspaceLogin: () => workspaceLogin(target),
    upload: (u) => uploadAiLogin({ fetchImpl: fetch, ...u }),
  }), {
    onError: (e) => fail("failed", progressOfError(e)?.text || "로그인하지 못했습니다."),
    onEnd: () => { computerBusy = null; pushComputerChange(); },
  });
  const out = await run.done;
  //  브라우저에서 끝냈다 — 사람이 돌아올 자리(라이블리 창)를 앞으로 가져온다. 화면이 곧바로 다음 로그인(자료 정리용 → 내 세션용)을 이으면
  //   브라우저가 또 열리므로 잠깐 기다려 본다 — 그 사이 새 로그인이 떴으면 가져오지 않는다(창이 앞뒤로 튀지 않게).
  if (out.ok) setTimeout(() => {
    if (aiLoginSlot.current()) return;
    try { app.focus({ steal: true }); if (appWin && !appWin.isDestroyed()) { appWin.show(); appWin.focus(); } } catch { /* 앞으로 못 와도 연결은 됐다 */ }
  }, 700);
  return out;
}

/**
 * 켜기 · 끄기 직후 노드가 정말 그 상태가 될 때까지 잠깐 다시 잰다(#5965 2026-12-09 원준 «켜기 눌러서 다 켜져도 토글이 on 이 안 된다»).
 *  왜: `node --daemon` 은 LaunchAgent 를 등록하고 바로 끝난다 — launchd 가 `bash -lc …` 로 에이전트를 띄우는 건 그 뒤라,
 *  start() 끝의 실측(refreshState deep)은 «안 돈다» 를 읽는다. 다음 실측은 30초 폴링이라 그동안 화면이 꺼짐으로 남았다.
 *  도는 동안 computerBusy 가 서 있어 화면은 진행 막대를 보인다. 시간 안에 안 바뀌면 그대로 둔다(폴링이 마저 잰다 — 추측으로 채우지 않는다).
 */
async function settleNode(want, { tries = NODE_SETTLE_TRIES, gapMs = NODE_SETTLE_GAP_MS } = {}) {
  for (let i = 0; i < tries && state.nodeRunning !== want; i++) {
    await new Promise((z) => setTimeout(z, gapMs));
    const cli = state.cliPath;
    if (!cli || running) return;
    await refreshNodeStatus(cli);
  }
}
const NODE_SETTLE_TRIES = 10, NODE_SETTLE_GAP_MS = 1000;
/** 다리의 한 번에 하나짜리 동작 — 도는 중이면 거절하고, 도는 동안 busy 를 세운다. 실패는 진행 알림(step "error")으로 말한다. */
async function computerRun(name, fn) {
  if (running || computerBusy) { webProgress(progressOfError(COMPUTER_BUSY)); return { ok: false, error: COMPUTER_BUSY }; }
  computerBusy = name; pushComputerChange();
  try {
    const r = await fn();
    //  사유는 CLI 가 만든 글이다 — 원격 페이지로 가므로 진행 줄과 같은 규칙(토큰 꼴 가림)을 거친다(computer-bridge.progressOfError).
    if (r && r.ok === false && r.error) { appendSetupLog(name, String(r.error)); webProgress(progressOfError(String(r.error))); }
    return { ok: r?.ok === true, cancelled: !!r?.cancelled, error: r?.error ? progressOfError(String(r.error)).text : undefined };
  } catch (e) {
    appendSetupLog(name, String((e && e.message) || e)); webProgress(progressOfError(e));
    return { ok: false, error: progressOfError(e).text };
  }
  finally { computerBusy = null; pushComputerChange(); }
}

// ── IPC ─────────────────────────────────────────────────────────────────────
// ── 로그인 창 채널(IPC) — 로그인만. CLI 를 돌리는 통로가 하나도 없다(종전 RUN · ANSWER · APPLY_SETUP … 은 없앴다).
ipcMain.handle(IPC.GET_STATE, () => ({ signin: signinPayload() }));
ipcMain.handle(IPC.LOGIN_START, (_e, a) => loginStart(a || {}));
ipcMain.handle(IPC.LOGIN_CANCEL, () => { loginAbort?.abort(); return { ok: true }; });
ipcMain.handle(IPC.LOGIN_REOPEN, () => { if (loginUrl) shell.openExternal(loginUrl); return { ok: !!loginUrl }; });
// 타이핑 중 되비추기(#2044) — 아무것도 실행하지 않는다(문자열 → 문자열). 정규화·판정의 정본은 여기다.
ipcMain.handle(IPC.GATEWAY_ADVICE, (_e, { url }) => gatewayAdvice(url));
// ── 웹 UI 창 채널(IPC_WEB) — 원격 페이지 쪽 다리. 보내는 프레임이 **게이트웨이 출처**일 때만 답한다(다른 사이트가 이 창에
//  실렸다면 토큰도, 로그아웃도 주지 않는다). preload/web.cjs 도 출처를 한 번 더 본다(양쪽 방어).
const fromGateway = (e) => { const o = webOrigin(selectedGatewayUrl || state.gatewayUrl); try { return !!o && new URL(e.senderFrame?.url || e.sender.getURL()).origin === o; } catch { return false; } };
// ── 이 컴퓨터 설정(#5965 2026-12-07 «창은 하나») — 웹의 `livelyDesktop.computer` ────────────────
//  종전 설치 창이 하던 일(설치 · 노드 · 점검 · 로그 · 업데이트 확인)을 워크스페이스 화면의 설정 칸이 하게 하는 다리다.
//  규약(ipc-contract IPC_WEB 머리말의 ★ 절)을 여기서 배선한다:
//   · 채널마다 **고정 동작 하나** — 종류 · 경로 · 명령을 페이지가 정하지 못한다. 등록은 전부 onComputer 를 거친다.
//   · onComputer = computer-bridge.computerHandler: 보낸 프레임이 워크스페이스 화면이 아니면 **동작을 부르기도 전에** 거절한다(상태도 주지 않는다).
//     워크스페이스 화면 = 지금 보는 게이트웨이 출처이고 계정 서버가 아닌 것(computerSenderOk) — 계정 홈을 보이는 동안엔 계정 서버 페이지도
//     «지금 보는 곳» 이라 fromGateway 만으로는 그 페이지가 이 컴퓨터를 다룰 수 있었다.
//   · 페이지가 주는 값은 둘 — 자동 시작의 켬/끔(parseAutolaunch) · 도구 id 목록(parseSetupTools). 꼴이 아니면 거절한다.
//   · 무언가를 까는 동작(SETUP_APPLY · KIT_UPDATE)과 이 컴퓨터를 웹에서 쓰게 여는 동작(NODE_START)은 네이티브 확인(confirmOnApp)을 받은 뒤에만 한다.
//     AI_LOGIN(#6015)은 도구를 깔 때만 묻는다 — 로그인은 이 컴퓨터를 바꾸지 않고(따로 된 홈 · 끝나면 지운다) 사람이 브라우저에서 직접 허용한다.
const fromWorkspace = (e) => {
  const cloud = cloudOrNull();
  let sender = ""; try { sender = e.senderFrame?.url || e.sender.getURL(); } catch { /* 떨어진 프레임 — 빈 출처는 거절된다 */ }
  return computerSenderOk({ sender, gateway: selectedGatewayUrl || state.gatewayUrl, cloud });
};
const onComputer = (channel, fn) => ipcMain.handle(channel, computerHandler(fromWorkspace, fn));
//  격리 실행(#6707) — 채널마다 고정 동작 하나. 내려받기 · 폴더 · 지우기는 guest-app 이 네이티브 확인을 받은 뒤에만 한다.
for (const [channel, name] of [[IPC_WEB.GUEST_STATE, "state"], [IPC_WEB.GUEST_ENABLE, "enable"], [IPC_WEB.GUEST_PLATFORM, "platform"], [IPC_WEB.GUEST_TOOL, "tool"], [IPC_WEB.GUEST_ACCOUNTS, "accounts"], [IPC_WEB.GUEST_DISABLE, "disable"], [IPC_WEB.GUEST_RESUME, "resume"], [IPC_WEB.GUEST_REMOVE, "remove"],
  [IPC_WEB.GUEST_FOLDER_ADD, "addFolder"], [IPC_WEB.GUEST_FOLDER_REMOVE, "removeFolder"], [IPC_WEB.GUEST_LAN, "setLan"], [IPC_WEB.GUEST_MEMORY, "setMemory"]])
  onComputer(channel, async (arg) => (guest ? guest.bridge[name](arg) : { available: false }));
onComputer(IPC_WEB.COMPUTER_STATE, async () => { await refreshState(); return computerState(); });
onComputer(IPC_WEB.COMPUTER_WORKSPACE, async action => {
  const gateway = normGateway(selectedGatewayUrl || "");
  const workspaceId = workspaceIdFor(selectedGatewayUrl);
  const fail = error => ({ ok: false, error });
  if (!gateway || !workspaceId || !state.accountLoggedIn || !accountEmail || !state.cliCaps?.includes("workspace-links"))
    return fail("앱과 라이블리 도구를 업데이트하고 다시 로그인해 주세요.");
  if (!["add", "unlink", "folder"].includes(action)) return fail("지원하지 않는 요청입니다.");
  const email = accountEmail;
  const current = () => accountEmail === email && state.accountLoggedIn && normGateway(selectedGatewayUrl || "") === gateway;
  return computerRun("workspace", async () => {
    const env = targetEnv(gateway);
    const internal = { internal: true, env };
    const target = hostOf(gateway);
    const ask = (label, message, detail) => confirmOnApp({ type: "question", buttons: [label, "취소"], defaultId: 1, cancelId: 1, noLink: true, message, detail });
    if (action === "add") {
      if (presentGateway() === gateway) return fail("이 워크스페이스에는 이미 연결되어 있습니다.");
      if (!(await ask("여기에도 연결", "이 PC를 " + target + "에도 연결할까요?", "이 워크스페이스에서 이 PC로 세션을 열 수 있습니다. 기존 연결과 세션은 유지됩니다. 다른 사람에게는 자동으로 공유되지 않습니다.")))
        return { ok: false, cancelled: true };
      if (!current()) return fail("워크스페이스가 바뀌었습니다.");
      const grant = await workspaceLogin({ mode: "account", gateway, workspaceId });
      if (!grant.ok) return grant;
      if (!current()) return fail("워크스페이스가 바뀌었습니다.");
      const login = await start("login-token", { gateway }, { internal: true, env: {
        LIVELY_TOKEN: grant.token, LIVELY_LINK_ADD: "1", LIVELY_LINK_ACCOUNT: email, LIVELY_LINK_NAME: grant.workspace || "" } });
      if (!login.ok || !current()) return login.ok ? fail("워크스페이스가 바뀌었습니다.") : login;
      const result = await start("node-start", {}, internal);
      if (!result.ok) {
        // 새로 추가한 연결 한 곳만 해제한다. 원래 연결의 서비스와 인증에는 손대지 않는다.
        const rollback = await start("logout", {}, internal);
        return rollback.ok ? result : fail("노드를 시작하지 못했습니다. 내 컴퓨터에서 이 연결의 상태를 확인해 주세요.");
      }
      for (let i = 0; i < NODE_SETTLE_TRIES && current(); i++) {
        if (!state.cliPath) break;
        await refreshNodeStatus(state.cliPath);
        if (normGateway(state.nodeGateway || "") === gateway && state.nodeConnected === true) return { ok: true };
        await new Promise(resolve => setTimeout(resolve, NODE_SETTLE_GAP_MS));
      }
      return fail("이 PC를 등록했습니다. 서버 연결은 아직 확인되지 않았습니다. 내 컴퓨터에서 연결 상태를 확인해 주세요.");
    }
    if (presentGateway() !== gateway || !pcLinks()) return fail("워크스페이스 연결을 확인해 주세요.");
    if (action === "unlink") {
      if (!(await ask("연결 해제", target + "에서 이 PC 연결을 해제할까요?", "이 워크스페이스에서 PC 사용과 로컬 기록을 중지합니다. 다른 워크스페이스의 세션과 폴더는 그대로 둡니다.")))
        return { ok: false, cancelled: true };
      if (!current()) return fail("워크스페이스가 바뀌었습니다.");
      return start("logout", {}, internal);
    }
    const pick = await dialog.showOpenDialog(appWin, { title: "새 세션을 " + target + "에 기록할 폴더 선택", properties: ["openDirectory"] });
    const folder = pick.filePaths[0];
    if (!folder || pick.canceled) return { ok: false, cancelled: true };
    if (!(await ask("이 폴더에 기억", "이 폴더에서 새로 시작하는 대화를 " + target + "에 기록할까요?",
      folder + "\n\n이 폴더와 하위 폴더를 작업 폴더로 등록합니다. 이미 열린 대화는 바뀌지 않습니다.")))
      return { ok: false, cancelled: true };
    if (!current()) return fail("워크스페이스가 바뀌었습니다.");
    const result = await start("work-root-add", { path: folder }, internal);
    if (!result.ok) return result;
    return start("remember-workspace", { path: folder }, internal);
  });
});
onComputer(IPC_WEB.COMPUTER_NODE_START, async () => {
  await computerRun("node-start", async () => {
    //  #6535 노드는 이 PC 의 CLI 로그인으로 등록한다 — 로그인이 빠졌으면 앱의 로그인으로 먼저 넣는다(터미널 로그인을 시키지 않는다).
    //   계획을 **묻기 전에** 세워, 로그인할 판이면 그 워크스페이스를 확인 창에 적는다(cliLoginTo) — 확인한 그 계획대로만 한다.
    //   묻는 사이 사실(노드 · 여러 곳 목록 · 토큰)이 바뀌었으면? 워크스페이스가 바뀐 것은 still() 이 막고, 노드 · 목록이 생긴 판은
    //   CLI 의 checkLoginTarget 이 다른 곳으로의 로그인을 거절한다(kit/cli lively.mjs) — 확인 뒤에 계획을 다시 세우지 않는 까닭이다.
    const plan = await cliLoginPlanNow();
    // 노드를 켜면 워크스페이스가 이 컴퓨터에서 세션(명령)을 돌릴 수 있다 — 페이지의 스크립트가 조용히 켜지 못하게 사람에게 묻는다.
    if (!(await confirmOnApp(nodeStartConfirmSpec({ target: hostOf(presentGateway()), loginTo: cliLoginTo(plan) })))) return { ok: false };
    const lg = await syncCliLogin(plan, { consent: true });
    if (!lg.ok) return { ok: false, error: lg.error };
    const r = await start("node-start", {});
    if (r.ok) await settleNode(true);
    return r;
  });
  return computerState();
});
//  끄는 쪽은 묻지 않는다 — 이 컴퓨터로 들어오는 길을 좁히는 동작이다.
onComputer(IPC_WEB.COMPUTER_NODE_STOP, async () => {
  await computerRun("node-stop", async () => { const r = await start("node-stop", {}); if (r.ok) await settleNode(false); return r; });
  return computerState();
});
onComputer(IPC_WEB.COMPUTER_SET_AUTOLAUNCH, async (arg) => {
  const v = parseAutolaunch(arg);
  if (!v.ok) throw new Error(v.error);   // boolean 이 아니면 아무것도 바꾸지 않는다
  await setAppAutoLaunch(v.on);
  return computerState();
});
onComputer(IPC_WEB.COMPUTER_SETUP_APPLY, (arg) => computerSetupApply(arg));
//  (#6220) 가져오기의 [연결] 이 그 AI 도구를 이 PC 에 있게 한다 — 페이지가 주는 값은 AI id 하나(parseAiToolArg). 없으면 네이티브 확인 뒤에만 깐다.
onComputer(IPC_WEB.COMPUTER_AI_TOOL, (arg) => computerAiTool(arg));
//  (#6237) 이 PC 에 남기는 AI 로그인 — 페이지가 주는 값은 AI id 하나(parseAiPcLoginArg). 결과(토큰)는 페이지로도 서버로도 가지 않는다.
onComputer(IPC_WEB.COMPUTER_AI_PC_LOGIN, (arg) => computerAiPcLogin(arg));
onComputer(IPC_WEB.COMPUTER_AI_PC_LOGOUT, async (arg) => {
  const v = parseAiPcLoginArg(arg);
  if (!v.ok) return v;
  if (running || computerBusy || signingIn || aiLoginSlot.current() || !appWinVisible() || appWin.isMinimized()) return { ok: false, error: COMPUTER_BUSY };
  const win = appWin;
  const { harness } = v;
  const spec = AI_LOGIN_PC[harness];
  computerBusy = "ai-login";
  try {
    const target = aiLoginTargetNow();
    if (target.error) return { ok: false, error: target.error };
    const bin = findHarnessBin({ id: harness, exists: existsSync, env: process.env, home: homedir() });
    return await signOutPcAi({ harness, bin, spawn, poke: pokeNodeAi, confirm: async () => {
      const { response } = await dialog.showMessageBox(win, {
        type: "question", message: `이 컴퓨터의 ${spec.label}에서 로그아웃할까요?`,
        detail: `${spec.tool}를 함께 쓰는 다른 작업에도 영향을 줄 수 있어요. 중앙 컴퓨터의 로그인은 유지돼요.`,
        buttons: ["취소", "로그아웃"], defaultId: 0, cancelId: 0,
      });
      return response === 1 && win === appWin && appWinVisible() && !win.isMinimized() && sameLoginTarget(target, aiLoginTargetNow());
    } });
  } catch { return { ok: false, error: "로그아웃을 완료하지 못했어요." }; }
  finally { computerBusy = null; pushComputerChange(); }
});
//  (#6015) 이 컴퓨터에서 받는 AI 로그인 — 페이지가 주는 값은 AI id · 용도 둘(parseAiLoginArg). 결과(토큰)는 페이지로 가지 않는다.
onComputer(IPC_WEB.COMPUTER_AI_LOGIN, (arg) => computerAiLogin(arg));
onComputer(IPC_WEB.COMPUTER_AI_LOGIN_CANCEL, () => { aiLoginSlot.abort(); return { ok: true }; });
//  다시 여는 주소는 **메인이 CLI 에게서 받아 둔 것**이다(페이지가 주지 못한다) — 그마저도 허용 출처일 때만 연다.
onComputer(IPC_WEB.COMPUTER_AI_LOGIN_REOPEN, async () => {
  const cur = aiLoginSlot.current();
  const u = cur?.url;
  let ok = false;
  //  (#6237) 출처는 그 로그인의 것(이 PC 의 Claude 로그인은 claude.ai) — 정하지 않은 판(#6015 올리는 로그인)은 종전 OpenAI 출처.
  try { ok = !!u && new URL(u).origin === (cur?.origin || LOGIN_URL_ORIGIN); } catch { ok = false; }
  if (ok) await shell.openExternal(u).catch(() => { ok = false; });
  return { ok };
});
onComputer(IPC_WEB.COMPUTER_SETUP_SKIP, async () => {
  // «나중에» — 표시만 남긴다(아무것도 깔지 않는다). 설정 칸과 앱이 다시 권할지에만 쓰인다.
  markSetupLater();
  await refreshState();
  return computerState();
});
onComputer(IPC_WEB.COMPUTER_DOCTOR, async () => {
  if (running || computerBusy) return { ok: false, text: COMPUTER_BUSY };
  computerBusy = "doctor"; pushComputerChange();
  try {
    //  #6535 점검은 이 PC 를 바꾸지 않는다 — 확인 창이 없는 동작이라 CLI 로그인을 맞추지 않는다(로그인은 주소를 적은 확인 창 뒤에만 — cli-login.mjs ★).
    //   CLI 로그인이 빠졌으면 점검 결과 맨 위에 앱에서 할 일을 적는다(cliLoginNote). CLI 의 «lively login» 안내는 그 아래에서 앱의 말로 바뀐다(appWords).
    const note = cliLoginNote(await cliLoginPlanNow());
    const rep = doctorReport(await start("doctor", {}));
    return note ? { ...rep, ok: false, text: `${note}\n\n${rep.text}` } : rep;
  }
  finally { computerBusy = null; pushComputerChange(); }
});
onComputer(IPC_WEB.COMPUTER_KIT_UPDATE, async () => {
  if (running || computerBusy) return { ok: false, text: COMPUTER_BUSY };
  if (!state.cliFound) return { ok: false, text: "라이블리 명령어가 아직 없습니다. 먼저 이 컴퓨터를 설정하세요." };
  computerBusy = "kit-update"; pushComputerChange();
  try {
    //  #6535 키트는 CLI 의 로그인으로 받는다 — 로그인이 빠졌으면 앱의 로그인으로 먼저 맞춘다(종전엔 여기서 «먼저 `lively login` 을 실행하세요» 가 화면에 떴다).
    //   로그인할 판이면 확인 창에 그 워크스페이스를 적고, 확인을 받은 뒤 그 계획대로만 한다(cli-login.mjs 머리말 ★ · 켜기와 같은 까닭으로 다시 세우지 않는다).
    const plan = await cliLoginPlanNow();
    const loginTo = cliLoginTo(plan);
    // ★ 깔린 키트(명령어 · 훅 · AI 도구 연결)를 바꾸는 일이다 — 사람에게 묻는다.
    if (!(await confirmOnApp(kitUpdateConfirmSpec({ kitVersion: state.kitVersion, loginTo })))) return { ok: false, cancelled: true, text: "취소했습니다." };
    const lg = await syncCliLogin(plan, { consent: true });
    if (!lg.ok) return kitUpdateReport({ ok: false, error: lg.error }, state.kitVersion);
    const r = await start("update", {});
    return kitUpdateReport(r, state.kitVersion);
  } finally { computerBusy = null; pushComputerChange(); }
});
//  앱 업데이트 **확인**까지다 — 적용은 종전 다리(livelyDesktop.update.apply)가 한다.
onComputer(IPC_WEB.COMPUTER_CHECK_UPDATE, async () => {
  const r = await checkUpdates();
  return updateCheckStatus({ enabled: !!(r && r.enabled), failed: !!(r && r.failed), ready: updateReady, downloaded: updateDownloaded });
});
//  노드 로그의 꼬리 — 파일은 메인이 정한다(log-view.mjs 의 고정 id). 경로를 받지 않는다.
//   원격 페이지로 가는 글이라 진행 줄과 같은 규칙으로 토큰 꼴을 가린다(computer-bridge.logTailOf).
onComputer(IPC_WEB.COMPUTER_LOG_TAIL, () => {
  const p = resolveLogPath(join, LIVELY_DIR, "node");
  if (!p || !existsSync(p)) return "";
  try { return logTailOf(tailText(readFileSync(p, "utf8")).text); } catch { return ""; }
});
ipcMain.on(IPC_WEB.BOOT, (e) => {
  const ok = fromGateway(e);
  // frameless 는 출처와 무관하다 — 이 창이 frameless 로 떠 있다는 사실이므로, 어떤 페이지가 실렸든 타이틀바는 있어야 창을 끈다.
  e.returnValue = {
    ...webBootPayload({ gatewayUrl: selectedGatewayUrl || state.gatewayUrl,
      token: ok && !selectedGatewayUrl && !state.gatewaySession ? readTrim(join(LIVELY_DIR, "token")) : null,
      appVersion: safeAppVersion(), platform: process.platform }),
    //  웹 세션으로 여는 판 — 계정 판, 그리고 회사 서버의 사람 로그인(#6238). preload 가 예전에 넣어 둔 토큰을 지운다.
    accountMode: !!selectedGatewayUrl || !!state.gatewaySession,
    frameless: framelessOn(process.platform),
    // 브라우저 서피스 능력(#1829) — 웹은 이 값의 **존재 여부로** `<webview>` 를 쓸지 폴백을 그릴지 정한다.
    //  게이트웨이 출처일 때만 준다: 남의 사이트가 이 창에 실렸다면 우리 능력을 알려 줄 이유가 없다.
    browserSurface: ok ? { version: BROWSER_SURFACE_VERSION } : null,
  };
});
// 타이틀바 색 보고(preload ③) — Windows 에서만 뜻이 있다(WCO 버튼 색). 값은 titlebarOverlayPatch 가 #RRGGBB 로 강제한다.
ipcMain.handle(IPC_WEB.TITLEBAR, (e, t) => {
  // 페이지의 실제 배경색 관측(#1683) — 창 배경을 같은 색으로 맞추고(리사이즈·재로드 중 흰 틈 방지) 다음 실행을 위해 적어 둔다.
  //  ⚠ Windows 전용 조기 반환보다 **앞**이어야 한다 — 흰 번쩍임은 모든 OS 에서 나므로.
  const pageBg = t && typeof t.color === "string" && /^#[0-9a-fA-F]{6}$/.test(t.color) ? t.color : null;
  if (pageBg) {
    try { BrowserWindow.fromWebContents(e.sender)?.setBackgroundColor(pageBg); } catch { /* 창이 이미 닫혔다 */ }
    if (fromGateway(e)) saveWebBg(pageBg);   // 게이트웨이 화면일 때만 — 남의 페이지 색을 기억하지 않는다
  }
  if (process.platform !== "win32") return { ok: false };
  const patch = titlebarOverlayPatch(t);
  if (!patch) return { ok: false };
  try { BrowserWindow.fromWebContents(e.sender)?.setTitleBarOverlay(patch); return { ok: true }; }
  catch { return { ok: false }; }
});
// 브라우저 서피스 확장(#1829) — 게이트웨이 출처에서 온 요청만. 설치는 **경로 인자를 받지 않는다**(메인이 선택창을 띄운다).
ipcMain.handle(IPC_WEB.EXT_LIST, (e) => {
  if (!fromGateway(e)) return { ok: false, error: "허용되지 않은 출처입니다." };
  return { ok: true, items: readInstalledExtensions().map((it) => ({ id: it.id, name: it.name, version: it.version })) };
});
ipcMain.handle(IPC_WEB.EXT_INSTALL, async (e) => {
  if (!fromGateway(e)) return { ok: false, error: "허용되지 않은 출처입니다." };
  return installExtensionInteractive();
});
ipcMain.handle(IPC_WEB.EXT_REMOVE, (e, arg) => {
  if (!fromGateway(e)) return { ok: false, error: "허용되지 않은 출처입니다." };
  return removeExtension(arg && arg.id);
});
// 앱 업데이트(#1838) — 메인 화면(웹 UI)이 '받아 둔 게 있다' 를 보고 그 자리에서 적용하게. 게이트웨이 출처만.
//  ⚠ 적용은 **인자 없는 단일 동작**이다(이 앱을 닫고·설치하고·다시 띄운다) — 트레이 항목이 부르는 함수와 같다.
ipcMain.handle(IPC_WEB.UPDATE_STATE, (e) => (fromGateway(e) ? webUpdate() : webUpdateState({})));
ipcMain.handle(IPC_WEB.UPDATE_APPLY, async (e) => {
  if (!fromGateway(e)) return { ok: false, error: "허용되지 않은 출처입니다." };
  return applyUpdate();
});
// ── 자동으로 가져올 폴더(#6065) — 웹의 `livelyDesktop.folders`. 판정은 auto-folders.mjs, 올리기는 웹(web/v2/bg-upload.ts)이 한다 ──
//  워크스페이스 화면(fromWorkspace — «이 컴퓨터 설정» 과 같은 문)에서 온 요청만 받는다. 아니면 빈 답이다(이유를 주지 않는다).
//  ★ 경로를 페이지가 정하지 못한다: 목록에 오르는 길은 메인이 띄운 선택창 하나이고, 훑기 · 읽기 · 빼기는 그 워크스페이스 목록에
//   **지금** 있는 경로에만 한다(목록의 칸을 쓴다 — 페이지가 준 글자를 경로로 쓰지 않는다). 읽기의 rel 은 그 폴더 안으로만 풀린다.
let autoFolderMap = null;
const autoFoldersFile = () => join(app.getPath("userData"), AUTO_FOLDERS_FILENAME);
function autoFolders() { if (!autoFolderMap) autoFolderMap = loadFoldersFile(autoFoldersFile()); return autoFolderMap; }
function setAutoFolders(next) { autoFolderMap = next; saveFoldersFile(autoFoldersFile(), next); syncFolderWatchers(); }
const onFolders = (channel, fn, denied = null) => ipcMain.handle(channel, (e, ...a) => (fromWorkspace(e) ? fn(e, ...a) : denied));
onFolders(IPC_WEB.FOLDERS_LIST, (_e, ws) => foldersOf(autoFolders(), ws), []);
onFolders(IPC_WEB.FOLDERS_PICK, async (e, ws) => {
  if (!wsKeyOf(ws)) return null;
  const parent = BrowserWindow.fromWebContents(e.sender);
  const opts = { title: "자동으로 가져올 폴더", buttonLabel: "선택", properties: ["openDirectory"] };
  const r = await (parent ? dialog.showOpenDialog(parent, opts) : dialog.showOpenDialog(opts)).catch(() => ({ canceled: true }));
  if (r.canceled || !Array.isArray(r.filePaths) || !r.filePaths[0]) return null;
  //  실제 경로로 적는다 — 링크로 고른 폴더도 지켜보기 · 안쪽 판정이 같은 자리를 본다.
  let real;
  try { real = realpathSync.native(r.filePaths[0]); } catch { return null; }
  const out = addFolder(autoFolders(), ws, real);
  if (out.added) setAutoFolders(out.map);
  return out.entry;   // 이미 있으면 그 칸 · 상한이면 null
});
onFolders(IPC_WEB.FOLDERS_REMOVE, (_e, ws, p) => {
  if (!registeredFolder(autoFolders(), ws, p)) return false;
  const out = removeFolder(autoFolders(), ws, p);
  if (out.removed) setAutoFolders(out.map);
  return out.removed;
}, false);
onFolders(IPC_WEB.FOLDERS_SCAN, (_e, ws, p) => {
  const f = registeredFolder(autoFolders(), ws, p);
  return f ? scanFolder(f.path) : null;
});
onFolders(IPC_WEB.FOLDERS_READ, (_e, ws, p, rel) => {
  const f = registeredFolder(autoFolders(), ws, p);
  return f ? readFolderFile(f.path, rel) : null;
});
//  지켜보기 — 목록에 오른 폴더마다 하나(같은 폴더를 두 워크스페이스가 올려도 하나). 변화는 폴더마다 2초 모아서 한 번 알린다 —
//   큰 폴더를 복사하는 동안 사건이 수천 개 오는데, 그때마다 화면이 다시 훑으면 안 된다. 무엇이 바뀌었는지는 화면이 훑어서 안다.
//  폴더가 지워졌거나 드라이브가 빠졌으면 그 지켜보기만 닫는다(앱은 계속). 30초 폴이 다시 걸어 본다.
const FOLDER_CHANGE_MS = 2000;
const folderWatchers = new Map();   // 경로 → { w, timer }
function closeFolderWatcher(p, it) {
  folderWatchers.delete(p);
  if (it.timer) clearTimeout(it.timer);
  try { it.w.close(); } catch { /* 이미 닫혔다 */ }
}
function startFolderWatcher(p) {
  let w;
  try { w = fsWatch(p, { recursive: true }); } catch { return; }   // 없음 · 빠진 드라이브 — 다음 폴에서 다시
  const it = { w, timer: null };
  folderWatchers.set(p, it);
  w.on("change", (_type, filename) => {
    if (it.timer || !changeMatters(typeof filename === "string" ? filename : null)) return;
    it.timer = setTimeout(() => {
      it.timer = null;
      for (const ws of watchPlan(autoFolders()).get(p) || []) sendWeb(IPC_WEB.FOLDERS_CHANGE, { ws, path: p });
    }, FOLDER_CHANGE_MS);
  });
  w.on("error", () => { if (folderWatchers.get(p) === it) closeFolderWatcher(p, it); });
}
function syncFolderWatchers() {
  if (quitting) return;
  const plan = watchPlan(autoFolders());
  for (const [p, it] of [...folderWatchers]) if (!plan.has(p)) closeFolderWatcher(p, it);
  for (const p of plan.keys()) if (!folderWatchers.has(p)) startFolderWatcher(p);
}
function stopFolderWatchers() { for (const [p, it] of [...folderWatchers]) closeFolderWatcher(p, it); }
// 웹 칸 탭 «초점 흉내»(#5577 · browser-surface createFocusKeeper) — 게이트웨이 화면이 **자기가 띄운** webview 게스트에만.
//  id 는 페이지가 주는 값이라 그대로 믿지 않는다 — 그 webContents 가 이 보낸 화면의 webview 게스트인지 메인이 다시 본다.
const keepGuestFocus = createFocusKeeper();
ipcMain.handle(IPC_WEB.BROWSER_KEEP_FOCUS, async (e, arg) => {
  const r = focusKeepRequest({ trusted: fromGateway(e), sender: e.sender, id: arg && arg.id, fromId: (n) => webContents.fromId(n) });
  if (!r.target) return { ok: false, error: r.error };
  return keepGuestFocus(r.target);
});
// 암호 관리(#5918) — 이 컴퓨터의 열쇠로 잠긴 값을 열어 웹 칸 탭에 **메인이 직접** 친다. 값은 화면(렌더러)에도 · AI 에게도 가지 않는다.
//  순서: 게이트웨이 화면인가 → 이 화면이 띄운 탭인가(focusKeepRequest) → 이 기기 앞으로 잠긴 상자를 연다(만료 · 모양) →
//   탭의 실제 주소가 상자 안 사이트(https)인가 → 격리된 세계에서 초점 칸 종류 · 보임 확인 → «매번 묻기» 면 앱 창에 묻는다(기본 = 거절) →
//   묻는 동안 페이지가 바뀌었을 수 있어 주소 · 칸을 다시 본다 → insertText(사람이 치는 것과 같은 입력 사건) → 글이 들어갔나(길이만) 확인.
const VAULT_WORLD = 5918;
let vaultKeys = null;
const vaultKeysOf = () => vaultKeys || (vaultKeys = createVaultKeys({
  read: () => { try { return readFileSync(join(app.getPath("userData"), VAULT_KEY_FILE), "utf8"); } catch { return null; } },
  write: (text) => { mkdirSync(app.getPath("userData"), { recursive: true }); writeFileSync(join(app.getPath("userData"), VAULT_KEY_FILE), text, { mode: 0o600 }); },
  encrypt: (text) => safeStorage.encryptString(text),
  decrypt: (buf) => safeStorage.decryptString(buf),
  available: () => safeStorage.isEncryptionAvailable(),
}));
let vaultAsk = Promise.resolve();
ipcMain.handle(IPC_WEB.VAULT_IDENTITY, (e) => {
  if (!fromGateway(e)) return { ok: false, error: "허용되지 않은 출처입니다." };
  try { return { ok: true, ...vaultKeysOf().identity(), label: deviceLabel(hostname()).replace(/^lively-desktop@/, "") }; }
  catch (err) { return { ok: false, error: String(err?.message || err) }; }
});
ipcMain.handle(IPC_WEB.VAULT_SIGN, (e, arg) => {
  if (!fromGateway(e)) return { ok: false, error: "허용되지 않은 출처입니다." };
  try {
    const keys = vaultKeysOf();
    const sig = arg?.kind === "register" ? keys.signRegister({ member: arg.member, ts: arg.ts })
      : keys.signRequest({ method: arg?.method, path: arg?.path, ts: arg?.ts, body_sha: arg?.body_sha });
    return { ok: true, sig, key_id: keys.identity().key_id };
  } catch (err) { return { ok: false, error: String(err?.message || err) }; }
});
ipcMain.handle(IPC_WEB.VAULT_FILL, async (e, arg) => {
  const r = focusKeepRequest({ trusted: fromGateway(e), sender: e.sender, id: arg && arg.id, fromId: (n) => webContents.fromId(n) });
  if (!r.target) return { outcome: "refused", reason: r.error };
  const wc = r.target;
  let keys, me;
  try { keys = vaultKeysOf(); me = keys.identity(); } catch (err) { return { outcome: "failed", reason: String(err?.message || err) }; }
  let p;
  if (arg && arg.local && typeof arg.local === "object") {
    //  이 컴퓨터에만 둔 개인 로그인 — 서버는 칸 번호 · 칸 종류 · 서버 쪽 권한만 보냈다. 값 · 사이트 · 이 컴퓨터 쪽 권한은 여기 파일에서 고른다.
    let d0;
    try { d0 = localFillFor(vaultLocalOf(), arg.local, me.key_id, gatewayOriginNow()); }
    catch (err) { return { outcome: "failed", reason: String(err?.message || err) }; }
    if (!d0.ok) return { outcome: "refused", reason: d0.reason };
    p = d0.p;
  } else {
    const box = arg && arg.sealed && typeof arg.sealed === "object" ? arg.sealed[me.key_id] : null;
    if (!box) return { outcome: "refused", reason: "이 컴퓨터로 보낸 값이 없습니다. [암호 관리]의 [연결된 컴퓨터]에서 이 컴퓨터가 연결되어 있는지 확인하세요." };
    try { p = keys.open(box); } catch (err) { return { outcome: "refused", reason: String(err?.message || err) }; }
  }
  const check = (phase) => wc.executeJavaScriptInIsolatedWorld(VAULT_WORLD, [{ code: elementCheckSource(p.field, phase) }]).catch(() => null);
  //  확인과 치기 사이에 페이지가 떠나면(이동 시작) 치지 않는다 — 다른 사이트의 자동 초점 칸이 값을 받는 틈(격리 리뷰 2026-12-05 3번).
  let moved = false;
  const onNav = (_e, _url, isInPlace, isMainFrame) => { if (isMainFrame !== false && !isInPlace) moved = true; };
  wc.on("did-start-navigation", onNav);
  try {
    let d = fillUrlDecision(wc.getURL(), p.hosts);
    if (!d.ok) return { outcome: "refused", reason: d.reason, host: d.host };
    let c = await check("before");
    if (!c?.ok) return { outcome: "refused", reason: c?.reason || "입력칸을 확인하지 못했습니다.", host: d.host };
    if (p.policy !== "always") {
      const parent = appWin && !appWin.isDestroyed() ? appWin : null;
      if (parent && !parent.isVisible()) parent.show();
      const spec = askDialogSpec(p, d.host);
      const ask = vaultAsk.catch(() => null).then(() => (parent ? dialog.showMessageBox(parent, spec) : dialog.showMessageBox(spec)));
      vaultAsk = ask;
      const ans = await ask;
      if (ans?.response !== 0) return { outcome: "declined", reason: "사람이 거절했습니다.", host: d.host };
      d = fillUrlDecision(wc.getURL(), p.hosts);
      if (!d.ok) return { outcome: "refused", reason: "묻는 동안 페이지가 바뀌었습니다 — " + d.reason, host: d.host };
      c = await check("before");
      if (!c?.ok) return { outcome: "refused", reason: "묻는 동안 입력칸이 바뀌었습니다 — " + (c?.reason || ""), host: d.host };
    }
    //  치기 바로 앞에서 한 번 더 — 주소 · 칸 · 이동 여부.
    d = fillUrlDecision(wc.getURL(), p.hosts);
    c = d.ok && !moved ? await check("before") : null;
    if (!d.ok || moved || !c?.ok) return { outcome: "refused", reason: "넣기 직전에 페이지 · 입력칸이 바뀌었습니다 — 다시 읽고(browser_read) 다시 부탁하세요.", host: d.host };
    await wc.insertText(p.value);
    let after = await check("after");
    if (!after?.ok) {
      for (const ch of p.value) wc.sendInputEvent({ type: "char", keyCode: ch });
      after = await check("after");
    }
    if (after?.ok) noteVaultFill(d.host);
    return after?.ok ? { outcome: "filled", host: d.host } : { outcome: "failed", reason: "값이 입력칸에 들어가지 않았습니다 — browser_handoff 로 사람에게 넘기세요.", host: d.host };
  } finally { wc.removeListener("did-start-navigation", onNav); }
});
// 암호 관리(#5918) — **이 컴퓨터에만 두는 개인 로그인**(desktop/main/vault-local.mjs). 원준 2026-12-06 «우리 서버에 개인 비번 안오는 방식 · 너도 못봐야함».
//  값을 넣고 보는 곳은 이 앱이 직접 띄우는 창(renderer/vault-save.html — 앱에 든 파일, 화면 찍기에서 빠진다)뿐이다.
//  게이트웨이가 준 웹 화면도 · AI 도 · 서버도 값을 받지 않는다 — 화면이 받는 것은 메타(이름 · 사이트 · 칸 종류 · AI 권한)와 이 컴퓨터의 서명뿐이고,
//  서버는 그 서명이 등록된 기기의 것일 때만 메타를 만든다(apps/builtin/passwords/server/local.ts). 칸은 출처(게이트웨이) · 사람(member)마다 따로다.
const gatewayOriginNow = () => webOrigin(selectedGatewayUrl || state.gatewayUrl);
const VAULT_MEMBER_RE = /^[A-Za-z0-9._@-]{1,128}$/;
let vaultLocal = null;
const vaultLocalOf = () => vaultLocal || (vaultLocal = createLocalVault({
  read: () => { try { return readFileSync(join(app.getPath("userData"), VAULT_LOCAL_FILE), "utf8"); } catch { return null; } },
  //  통째로 바꿔 쓴다(임시 파일 → 이름 바꾸기) — 쓰다 꺼져도 반쯤 쓴 파일이 남아 로그인이 통째로 사라지지 않게.
  write: (text) => {
    const dir = app.getPath("userData");
    mkdirSync(dir, { recursive: true });
    const tmp = join(dir, `${VAULT_LOCAL_FILE}.tmp`);
    writeFileSync(tmp, text, { mode: 0o600 });
    renameSync(tmp, join(dir, VAULT_LOCAL_FILE));
  },
  encrypt: (text) => safeStorage.encryptString(text),
  decrypt: (buf) => safeStorage.decryptString(buf),
  available: () => safeStorage.isEncryptionAvailable(),
}));
const thisComputerLabel = () => deviceLabel(hostname()).replace(/^lively-desktop@/, "");
const vaultWho = (arg) => ({ origin: gatewayOriginNow(), member: String((arg && arg.member) || ""), ws: String((arg && arg.ws) || "").toLowerCase() });
const shortText = (v, max) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max) : "");
/** 메타(값 없음) + 이 컴퓨터의 서명 — 화면이 서버에 그대로 올린다. */
function signedLocalMeta(item) {
  const keys = vaultKeysOf();
  const meta = metaOf(item, keys.identity().key_id, "put");
  return { meta, sig: keys.signLocalMeta(localMetaMessage(meta)) };
}
const vaultParent = () => { const w = appWin && !appWin.isDestroyed() ? appWin : null; if (w && !w.isVisible()) w.show(); return w; };

//  저장 창 — 한 번에 하나. 창의 IPC 는 그 창(webContents)이 보낸 것만 받는다. 저장(onSubmit)이 끝나면 곧바로 답하고,
//   창은 «어디에 저장했나» 를 보인 채 사람이 [확인]을 누를 때까지 남는다.
let vaultSave = null;
//  표에 없는 사이트의 그림 — 탭이 알려 온 아이콘 주소(page-favicon-updated). 저장 창을 열 때 그 탭의 세션으로 받는다(쿠키 없이 · 라이블리 서버를 지나지 않는다).
const siteIcons = createIconBook();
const tabIcon = (wc, host) => (!host || siteView(host)?.logo ? null : loadIcon(siteIcons.of(host), (url, o) => wc.session.fetch(url, o)));
/** init.icon = 표에 없는 사이트의 그림(data 주소 · 그 약속 · 없음). 늦게 와도 창은 먼저 뜨고, 오면 바꿔 그린다. */
function openVaultSaveWindow(init, onSubmit) {
  return new Promise((resolve) => {
    const parent = vaultParent();
    const w = new BrowserWindow({
      //  높이는 창이 내용을 재서 알려 온다(lively-vault-save:fit · vault-save-fit.mjs) — 그 크기로 맞춘 뒤에 보인다(창 안에 쓸데없는 스크롤이 없게).
      width: 440, height: 480, useContentSize: true, minWidth: 440, minHeight: 200, resizable: false, minimizable: false, maximizable: false, fullscreenable: false, show: false,
      title: init.mode === "edit" ? "로그인 고치기" : init.autoMode === "update" ? "비밀번호 바꾸기" : "로그인 저장",
      ...(parent ? { parent, modal: true } : {}),
      backgroundColor: osThemeBg(), autoHideMenuBar: true,
      webPreferences: {
        preload: join(HERE, "..", "preload", "vault-save.cjs"),
        contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false, devTools: !app.isPackaged,
      },
    });
    //  화면 찍기 · 화면 공유에서 빠진다(맥 · 윈도) — 같은 컴퓨터에서 화면을 보는 AI(컴퓨터 조작)도 값을 보지 못하게.
    try { w.setContentProtection(true); } catch { /* 지원하지 않는 OS */ }
    w.webContents.on("will-navigate", (ev) => ev.preventDefault());
    w.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    let settled = false;
    const st = { win: w, init, saved: false, shown: false, icon: null, onSubmit, finish: (r) => { if (!settled) { settled = true; resolve(r); } } };
    vaultSave = st;
    void Promise.resolve(init.icon).then((icon) => {
      st.icon = safeIcon(icon);
      if (st.icon && !w.isDestroyed()) w.webContents.send("lively-vault-save:icon", { host: String(init.hosts?.[0] || "").replace(/^\./, ""), icon: st.icon });
    }, () => { /* 그림이 없으면 첫 글자로 둔다 */ });
    showVaultWindowSoon(st);
    w.on("closed", () => { if (vaultSave === st) vaultSave = null; st.finish({ outcome: "declined", reason: "사람이 저장하지 않고 창을 닫았습니다." }); });
    w.loadFile(join(HERE, "..", "renderer", "vault-save.html"));
  });
}
const fromSaveWin = (e) => !!vaultSave && !vaultSave.win.isDestroyed() && e.sender === vaultSave.win.webContents;
ipcMain.handle("lively-vault-save:init", (e) => {
  if (!fromSaveWin(e)) return null;
  const i = vaultSave.init;
  return {
    mode: i.mode, hosts: i.hosts, title: i.title, message: i.message || "", values: i.values || {}, ai_policy: i.ai_policy, from_tab: !!i.fromTab,
    auto: !!i.auto, auto_mode: i.auto ? (i.autoMode === "update" ? "update" : "new") : "", auto_reason: i.auto ? i.autoReason || "" : "", site: siteView(i.hosts?.[0]), icon: vaultSave.icon,
    default_policy: i.mode === "edit" ? null : defaultPolicyOf(i.who),
  };
});
//  새 로그인의 권한 기본값(원준 2026-12-28) — 이 컴퓨터의 암호 관리 파일에 사람마다. 못 읽으면 «매번 묻기».
function defaultPolicyOf(who) { try { return vaultLocalOf().defaultPolicy(who); } catch { return "ask"; } }
ipcMain.handle("lively-vault-save:default-policy", (e, policy) => {
  if (!fromSaveWin(e)) return { ok: false, error: "허용되지 않은 창입니다." };
  try { vaultLocalOf().setDefaultPolicy(String(policy || ""), vaultSave.init.who); } catch (err) { return { ok: false, error: String(err?.message || err) }; }
  return { ok: true };
});
//  사람이 창에서 주소를 바꾸면 그 사이트의 이름 · 로고로 다시 그린다 — 앱에 든 표에서만 찾는다(바깥에 묻지 않는다).
ipcMain.handle("lively-vault-save:site", (e, host) => {
  if (!fromSaveWin(e)) return null;
  try { return siteView(normalizeHosts(String(host || "").slice(0, 300))[0]); } catch { return null; }
});
//  창 높이를 내용에 맞춘다 — 창이 잰 내용 높이(숫자 하나)를 화면 안으로 잘라 쓴다. 폭은 그대로. 첫 맞춤 뒤에 보인다.
function fitVaultWindow(st, h) {
  const w = st.win;
  let area = 0;
  try { area = screen.getDisplayMatching(w.getBounds()).workArea.height; } catch { area = 0; }
  const height = saveWindowHeight(h, area);
  if (height == null) return { ok: false };
  const [cw] = w.getContentSize();
  w.setContentSize(cw, height);
  if (!st.shown) { st.shown = true; w.show(); w.focus(); }
  return { ok: true, height };
}
//  보통은 첫 fit 에서 보인다. 창이 높이를 못 알려 와도 잠깐 뒤 그대로 보인다 — 묻는 창이 안 뜨는 일은 없게.
const showVaultWindowSoon = (st) => { st.win.once("ready-to-show", () => { setTimeout(() => { if (!st.shown && !st.win.isDestroyed()) { st.shown = true; st.win.show(); st.win.focus(); } }, 400); }); };
ipcMain.handle("lively-vault-save:fit", (e, h) => {
  if (!fromSaveWin(e)) return { ok: false };
  return fitVaultWindow(vaultSave, h);
});
ipcMain.handle("lively-vault-save:submit", async (e, raw) => {
  if (!fromSaveWin(e)) return { ok: false, error: "허용되지 않은 창입니다." };
  const st = vaultSave;
  if (st.saved) return { ok: false, error: "이미 저장했습니다." };
  let input;
  try {
    //  이름을 비워 두면 사이트 이름으로 — 이름은 여러 계정을 가를 때만 필요하다.
    const title = String(raw?.title || "").trim() || defaultTitle(normalizeHosts(raw?.hosts)[0]);
    input = normalizeSaveInput({ ...raw, title });
  } catch (err) { return { ok: false, error: err instanceof LocalInputError ? err.message : "입력을 읽지 못했습니다." }; }
  let item;
  try { item = await st.onSubmit(input); } catch (err) { return { ok: false, error: String(err?.message || err) }; }
  st.saved = true;
  st.finish({ outcome: "saved", item });
  //  shared — 승인한 다른 컴퓨터가 있으면 이 로그인도 그쪽으로 간다(동기화). 창이 «다른 컴퓨터에서 쓰는 법» 대신 그 사실을 말한다.
  let shared = false;
  try { shared = vaultLocalOf().peers(st.init.who).length > 0; } catch { shared = false; }
  return { ok: true, where: whereText(thisComputerLabel()), shared };
});
ipcMain.handle("lively-vault-save:cancel", (e) => {
  if (!fromSaveWin(e)) return { ok: false };
  const st = vaultSave;
  st.finish({ outcome: "declined", reason: "사람이 [저장 안 함]을 골랐습니다." });
  st.win.close();
  return { ok: true };
});
//  «이 사이트는 묻지 않기» — 사람이 직접 로그인해서 연 창(auto)에서만. 사이트는 메인이 정해 둔 것(창이 고르지 않는다).
ipcMain.handle("lively-vault-save:never", (e) => {
  if (!fromSaveWin(e)) return { ok: false };
  const st = vaultSave;
  if (!st.init.auto || !st.init.autoHost || !st.init.who) return { ok: false };
  try { vaultLocalOf().addNever(st.init.autoHost, st.init.who); } catch (err) { return { ok: false, error: String(err?.message || err) }; }
  st.finish({ outcome: "declined", reason: "사람이 이 사이트는 묻지 않기를 골랐습니다." });
  st.win.close();
  return { ok: true };
});
ipcMain.handle("lively-vault-save:close", (e) => {
  if (!fromSaveWin(e)) return { ok: false };
  vaultSave.win.close();
  return { ok: true };
});

//  새 로그인 — 탭(id)을 주면 그 탭의 **실제 주소**(메인이 직접 읽는다)로 사이트를 채운다. AI 가 부탁한 이름 · 말은 창에 글로만 보인다.
ipcMain.handle(IPC_WEB.VAULT_SAVE, async (e, arg) => {
  if (!fromGateway(e)) return { outcome: "refused", reason: "허용되지 않은 출처입니다." };
  const who = vaultWho(arg);
  if (!VAULT_MEMBER_RE.test(who.member)) return { outcome: "refused", reason: "로그인한 계정을 확인하지 못했습니다. 화면을 새로 고친 뒤 다시 시도하세요." };
  if (vaultSave) { try { vaultSave.win.focus(); } catch { /* noop */ } return { outcome: "refused", reason: "저장 창이 이미 열려 있습니다. 그 창에서 먼저 저장하거나 닫으세요." }; }
  const tabId = Number(arg && arg.id) || 0;
  let hosts = [], icon = safeIcon(arg && arg.icon);
  if (tabId) {
    const r = focusKeepRequest({ trusted: true, sender: e.sender, id: tabId, fromId: (n) => webContents.fromId(n) });
    if (!r.target) return { outcome: "refused", reason: r.error };
    const site = siteOfTabUrl(r.target.getURL());
    if (!site.ok) return { outcome: "refused", reason: site.reason };
    hosts = [site.host];
    icon = tabIcon(r.target, site.host);
  } else if (Array.isArray(arg && arg.hosts)) {
    //  탭 없이 연 창(화면의 [새 로그인] · 옛 서버 보관 로그인 옮기기) — 미리 채울 뿐, 사람이 창에서 보고 고친다. 정리 규칙을 못 지나면 비운다.
    try { hosts = normalizeHosts(arg.hosts.slice(0, 20)); } catch { hosts = []; }
  }
  try { vaultKeysOf().identity(); vaultLocalOf().list(who); } catch (err) { return { outcome: "failed", reason: String(err?.message || err) }; }
  const out = await openVaultSaveWindow(
    { mode: "new", hosts, title: shortText(arg && arg.title, 120), message: shortText(arg && arg.message, 500), ai_policy: defaultPolicyOf(who), who, fromTab: !!tabId, icon },
    (input) => vaultLocalOf().create(input, who));
  if (out.outcome !== "saved") return out;
  return { outcome: "saved", ...signedLocalMeta(out.item), where: whereText(thisComputerLabel()), label: thisComputerLabel() };
});
//  보기 · 고치기 — 값은 이 창에서만 보인다.
ipcMain.handle(IPC_WEB.VAULT_EDIT, async (e, arg) => {
  if (!fromGateway(e)) return { outcome: "refused", reason: "허용되지 않은 출처입니다." };
  const who = vaultWho(arg);
  if (vaultSave) { try { vaultSave.win.focus(); } catch { /* noop */ } return { outcome: "refused", reason: "저장 창이 이미 열려 있습니다. 그 창에서 먼저 저장하거나 닫으세요." }; }
  let item;
  try { item = vaultLocalOf().get(String((arg && arg.item) || ""), who); } catch (err) { return { outcome: "failed", reason: String(err?.message || err) }; }
  if (!item) return { outcome: "refused", reason: "이 컴퓨터에 그 로그인이 없습니다." };
  const out = await openVaultSaveWindow(
    { mode: "edit", who, hosts: item.hosts, title: item.title, values: item.values, ai_policy: item.ai_policy, icon: safeIcon(arg && arg.icon) },
    (input) => vaultLocalOf().update(item.id, { title: input.title, hosts: input.hosts, values: input.values, ai_policy: input.ai_policy }, who));
  if (out.outcome !== "saved") return out;
  return { outcome: "saved", ...signedLocalMeta(out.item), where: whereText(thisComputerLabel()), label: thisComputerLabel() };
});
//  이 컴퓨터의 칸 목록(값 없음) + 서명 — 화면이 서버에 아직 없는 메타를 올린다(저장 중 끊겼을 때 · 다른 길로 저장했을 때).
//   drop = 서버에서 지워진(무덤표) 칸 — 사람에게 한 번 묻고 이 컴퓨터에서도 지운다.
ipcMain.handle(IPC_WEB.VAULT_LOCAL, async (e, arg) => {
  if (!fromGateway(e)) return { ok: false, error: "허용되지 않은 출처입니다." };
  const who = vaultWho(arg);
  try {
    const lv = vaultLocalOf();
    const drop = (Array.isArray(arg && arg.drop) ? arg.drop : []).map((id) => lv.get(String(id), who)).filter(Boolean);
    if (drop.length) {
      const ans = await dialog.showMessageBox(vaultParent() || undefined, {
        type: "question", buttons: ["이 컴퓨터에서도 지우기", "남겨 두기"], defaultId: 1, cancelId: 1, noLink: true,
        message: `다른 곳에서 지운 로그인 ${drop.length}개가 이 컴퓨터에 남아 있습니다. 이 컴퓨터에서도 지울까요?`,
        detail: drop.slice(0, 8).map((it) => it.title).join("\n") + (drop.length > 8 ? `\n외 ${drop.length - 8}개` : "") + "\n\n남겨 두면 이 컴퓨터에만 남고 AI는 쓸 수 없습니다.",
      });
      if (ans.response === 0) for (const it of drop) lv.remove(it.id, who);
    }
    return { ok: true, items: lv.list(who).map((it) => signedLocalMeta(it)) };
  } catch (err) { return { ok: false, error: String(err?.message || err) }; }
});
//  지우기 — 앱이 직접 묻는다(기본 = 취소).
ipcMain.handle(IPC_WEB.VAULT_REMOVE, async (e, arg) => {
  if (!fromGateway(e)) return { ok: false, error: "허용되지 않은 출처입니다." };
  const who = vaultWho(arg);
  let item;
  try { item = vaultLocalOf().get(String((arg && arg.item) || ""), who); } catch (err) { return { ok: false, error: String(err?.message || err) }; }
  if (!item) return { ok: true, removed: false };
  const ans = await dialog.showMessageBox(vaultParent() || undefined, {
    type: "warning", buttons: ["지우기", "취소"], defaultId: 1, cancelId: 1, noLink: true,
    message: `${item.title} 로그인을 이 컴퓨터에서 지울까요?`,
    detail: "저장한 아이디, 비밀번호, 2단계 인증 키를 지웁니다. 되돌릴 수 없습니다.",
  });
  if (ans.response !== 0) return { ok: false, declined: true };
  vaultLocalOf().remove(item.id, who);
  return { ok: true, removed: true };
});
//  AI 사용 권한 — 느슨하게 바꿀 때(매번 묻기 → 바로 입력 등)는 앱이 한 번 더 묻는다.
ipcMain.handle(IPC_WEB.VAULT_POLICY, async (e, arg) => {
  if (!fromGateway(e)) return { outcome: "refused", reason: "허용되지 않은 출처입니다." };
  const to = String((arg && arg.ai_policy) || "");
  if (!AI_POLICIES.includes(to)) return { outcome: "refused", reason: "AI 사용 권한이 맞지 않습니다." };
  const who = vaultWho(arg);
  let item;
  try { item = vaultLocalOf().get(String((arg && arg.item) || ""), who); } catch (err) { return { outcome: "failed", reason: String(err?.message || err) }; }
  if (!item) return { outcome: "refused", reason: "이 컴퓨터에 그 로그인이 없습니다." };
  if (loosens(item.ai_policy, to)) {
    const ans = await dialog.showMessageBox(vaultParent() || undefined, {
      type: "question", buttons: ["바꾸기", "취소"], defaultId: 1, cancelId: 1, noLink: true,
      message: `${item.title}의 AI 사용 권한을 [${POLICY_LABEL[to]}]${to === "ask" ? "로" : "으로"} 바꿀까요?`,
      detail: to === "always" ? "AI가 부탁하면 묻지 않고 입력합니다. 저장한 웹사이트의 로그인 화면(https)에서만 입력합니다." : "AI가 부탁하면 입력하기 전에 이 앱이 묻습니다.",
    });
    if (ans.response !== 0) return { outcome: "declined", reason: "사람이 바꾸지 않았습니다." };
  }
  const next = vaultLocalOf().update(item.id, { ai_policy: to }, who);
  return { outcome: "saved", ...signedLocalMeta(next) };
});
// ── 다른 컴퓨터 승인 · 동기화(#5918 · vault-pair-desk.mjs) ─────────────────────────────────────────────
//  원준 2026-12-06 «다른 컴퓨터 접근 … 계정은 ㅇㅇ 코드 보고 확인 가능한 방식으로». 나르기는 게이트웨이 화면이(서버 /api/ui/vault/pair · /mail),
//   번호 · 계산 · 잠그기는 여기서. 번호는 이 앱 창(renderer/vault-pair.html)에만 보이고(A) · 그 창에만 들어온다(B) — 화면 · 서버 · AI 는 못 본다.
let pairDesk = null;
const pairDeskOf = () => pairDesk || (pairDesk = createPairDesk({ keys: vaultKeysOf(), local: vaultLocalOf(), label: thisComputerLabel }));
const PAIR_STATUS = {
  sent: ["ok", "승인했습니다", "내 로그인을 새 컴퓨터로 보냅니다. 이 창을 닫아도 됩니다."],
  wrong: ["bad", "번호가 맞지 않았습니다", "원래 컴퓨터의 창에 보이던 번호와 달랐습니다. 새 컴퓨터에서 처음부터 다시 하세요."],
  aborted: ["bad", "승인이 멈췄습니다", "다른 컴퓨터에서 그만두었거나 [아니요]를 눌렀습니다."],
  expired: ["bad", "시간이 지났습니다", "10분 안에 끝내지 못했습니다. 새 컴퓨터에서 처음부터 다시 하세요."],
  failed: ["bad", "승인을 끝내지 못했습니다", "인터넷 연결을 확인하고 새 컴퓨터에서 처음부터 다시 하세요."],
};
//  승인 창 — 한 번에 하나. 창의 IPC 는 그 창(webContents)이 보낸 것만 받는다.
let vaultPair = null;   // { win, pair_id, init, onCode?: (code) => object, resolve, closedByUser }
function openVaultPairWindow(init) {
  const parent = vaultParent();
  const w = new BrowserWindow({
    width: 440, height: 480, useContentSize: true, minWidth: 440, minHeight: 200, resizable: false, minimizable: false, maximizable: false, fullscreenable: false, show: false,
    title: init.mode === "show" ? "새 컴퓨터 승인" : "내 로그인 가져오기",
    ...(parent ? { parent } : {}),
    backgroundColor: osThemeBg(), autoHideMenuBar: true,
    webPreferences: {
      preload: join(HERE, "..", "preload", "vault-pair.cjs"),
      contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false, devTools: !app.isPackaged,
    },
  });
  //  번호가 보이는 창 — 화면 찍기 · 화면 공유에서 빠진다(같은 컴퓨터에서 화면을 보는 AI 도 번호를 보지 못하게).
  try { w.setContentProtection(true); } catch { /* 지원하지 않는 OS */ }
  w.webContents.on("will-navigate", (ev) => ev.preventDefault());
  w.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  const st = { win: w, pair_id: init.pair_id, init, onCode: null, resolve: null, closed: false, shown: false };
  vaultPair = st;
  showVaultWindowSoon(st);
  w.on("closed", () => {
    st.closed = true;
    if (vaultPair === st) vaultPair = null;
    //  번호를 넣기 전에 닫았다 — 기다리는 화면에 «그만둠» 을 돌려준다. 이 컴퓨터가 들고 있던 승인 계산도 버린다.
    if (st.resolve) { st.resolve({ ok: false, declined: true }); st.resolve = null; }
    try { pairDeskOf().forget(st.pair_id); } catch { /* noop */ }
  });
  w.loadFile(join(HERE, "..", "renderer", "vault-pair.html"));
  return st;
}
const fromPairWin = (e) => !!vaultPair && !vaultPair.win.isDestroyed() && e.sender === vaultPair.win.webContents;
function pairStatus(code, extra) {
  const st = vaultPair;
  if (!st || st.win.isDestroyed()) return;
  const s = PAIR_STATUS[code];
  if (!s) return;
  try { st.win.webContents.send("lively-vault-pair:status", { kind: s[0], title: s[1], detail: extra || s[2] }); } catch { /* 창이 닫혔다 */ }
}
ipcMain.handle("lively-vault-pair:init", (e) => {
  if (!fromPairWin(e)) return null;
  const i = vaultPair.init;
  return { mode: i.mode, code: i.mode === "show" ? i.code : "", peer_label: i.peer_label, label: thisComputerLabel(), deadline: i.deadline };
});
ipcMain.handle("lively-vault-pair:submit", async (e, raw) => {
  if (!fromPairWin(e)) return { ok: false, error: "허용되지 않은 창입니다." };
  const st = vaultPair;
  if (st.init.mode !== "enter" || !st.onCode || !st.resolve) return { ok: false, error: "이미 번호를 입력했습니다." };
  let out;
  try { out = st.onCode(String(raw || "")); } catch (err) { return { ok: false, error: err instanceof PairError ? err.message : "번호를 확인하지 못했습니다." }; }
  st.onCode = null;
  st.resolve({ ok: true, ...out });
  st.resolve = null;
  return { ok: true };
});
ipcMain.handle("lively-vault-pair:cancel", (e) => {
  if (!fromPairWin(e)) return { ok: false };
  vaultPair.win.close();
  return { ok: true };
});
ipcMain.handle("lively-vault-pair:fit", (e, h) => {
  if (!fromPairWin(e)) return { ok: false };
  return fitVaultWindow(vaultPair, h);
});
ipcMain.handle("lively-vault-pair:close", (e) => {
  if (!fromPairWin(e)) return { ok: false };
  vaultPair.win.close();
  return { ok: true };
});
const pairDeadline = (arg) => { const t = Date.parse(String((arg && arg.expires_at) || "")); return Math.min(Number.isFinite(t) ? t : Infinity, Date.now() + PAIR_TTL_MS); };
const pairErr = (err) => ({ ok: false, error: err instanceof PairError || err instanceof LocalInputError ? err.message : String(err?.message || err) });
ipcMain.handle(IPC_WEB.VAULT_PAIR, async (e, arg) => {
  if (!fromGateway(e)) return { ok: false, error: "허용되지 않은 출처입니다." };
  const op = String((arg && arg.op) || "");
  const pairId = String((arg && arg.pair_id) || "");
  const mine = !!vaultPair && vaultPair.pair_id === pairId && !vaultPair.closed;
  if (op === "alive") return { ok: true, open: mine };
  if (op === "status") { if (mine) pairStatus(String((arg && arg.code) || "")); return { ok: true }; }
  if (op === "cancel") { if (mine) vaultPair.win.close(); try { pairDeskOf().forget(pairId); } catch { /* noop */ } return { ok: true }; }
  const who = vaultWho(arg);
  if (!VAULT_MEMBER_RE.test(who.member)) return { ok: false, error: "로그인한 계정을 확인하지 못했습니다. 화면을 새로 고친 뒤 다시 시도하세요." };
  try {
    if (op === "approve") {
      if (vaultPair) { try { vaultPair.win.focus(); } catch { /* noop */ } return { ok: false, error: "승인 창이 이미 열려 있습니다. 그 창에서 먼저 승인을 끝내거나 닫으세요." }; }
      const r = pairDeskOf().approve({ pair_id: pairId, peer: arg && arg.peer, who });
      openVaultPairWindow({ mode: "show", pair_id: pairId, code: r.code, peer_label: r.peer.label, deadline: pairDeadline(arg) });
      return { ok: true, y_a: r.y_a };
    }
    if (op === "answer") {
      const r = pairDeskOf().answer({ pair_id: pairId, y_b: arg && arg.y_b, mac_b: arg && arg.mac_b });
      if (!r.ok) { if (mine) pairStatus("wrong", "새 컴퓨터에서 입력한 번호가 이 창의 번호와 달랐습니다. 내 로그인은 보내지 않았습니다. 내가 한 것이 아니면 [연결된 컴퓨터]에서 그 컴퓨터의 연결을 끊으세요."); return { ok: false, wrong: true }; }
      return { ok: true, bundle: r.bundle, announce: r.announce, announce_token: r.announce_token, count: r.count };
    }
    if (op === "enter") {
      if (vaultPair) { try { vaultPair.win.focus(); } catch { /* noop */ } return { ok: false, error: "승인 창이 이미 열려 있습니다. 그 창에서 먼저 승인을 끝내거나 닫으세요." }; }
      const peer = arg && arg.peer;
      const yA = String((arg && arg.y_a) || "");
      vaultLocalOf().peers(who);   // 파일을 열 수 있는지 먼저(못 열면 창을 띄우지 않는다)
      const st = openVaultPairWindow({ mode: "enter", pair_id: pairId, peer_label: String((peer && peer.label) || "원래 컴퓨터").replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 80), deadline: pairDeadline(arg) });
      st.onCode = (code) => pairDeskOf().enter({ pair_id: pairId, peer, y_a: yA, code, who });
      return await new Promise((resolve) => { st.resolve = resolve; });
    }
    if (op === "receive") {
      const r = pairDeskOf().receive({ pair_id: pairId, bundle: arg && arg.bundle });
      if (mine) {
        const s = vaultPair;
        try { s.win.webContents.send("lively-vault-pair:status", { kind: "ok", title: "내 로그인을 가져왔습니다", detail: `${r.peer.label}의 로그인 ${r.items.length}개를 이 컴퓨터에 저장했습니다. 이제 이 컴퓨터에서도 AI가 로그인 정보를 입력할 수 있습니다.` }); } catch { /* noop */ }
      }
      return { ok: true, count: r.items.length, skipped: r.skipped, metas: r.items.map((it) => signedLocalMeta(it)) };
    }
  } catch (err) {
    if (mine && (op === "receive" || op === "answer")) pairStatus("failed");
    return pairErr(err);
  }
  return { ok: false, error: "알 수 없는 요청입니다." };
});
ipcMain.handle(IPC_WEB.VAULT_SYNC, (e, arg) => {
  if (!fromGateway(e)) return { ok: false, error: "허용되지 않은 출처입니다." };
  if (arg && arg.op === "sent") { try { return { ok: true, cleared: pairDeskOf().sent(String(arg.token || "")) }; } catch (err) { return pairErr(err); } }
  const who = vaultWho(arg);
  if (!VAULT_MEMBER_RE.test(who.member)) return { ok: false, error: "로그인한 계정을 확인하지 못했습니다." };
  try {
    const r = pairDeskOf().sync({ who, inbox: arg && arg.inbox, active: arg && arg.active });
    return { ok: true, done: r.done, outbox: r.outbox, token: r.token, removed: r.removed, peers_added: r.peers_added.length, metas: r.applied.map((it) => signedLocalMeta(it)) };
  } catch (err) { return pairErr(err); }
});

// ── 사람이 직접 로그인하면 «이 컴퓨터에 저장할까요?»(#5918 · vault-autosave.mjs) ─────────────────────────────
//  원준 2026-12-06 «방금 로그인 했는데 왜 암호 관리 관련한거 안띄워?». 웹 칸 탭의 preload(surface-login.cjs)가 [로그인] 순간
//   아이디 · 비밀번호를 여기로만 보낸다 → 그 탭이 다른 주소로 가거나 비밀번호 칸이 사라지면 묻는다. 값은 메인 메모리 → 앱 창 → 키체인 파일.
//  누구의 칸인지(사람 · 워크스페이스)와 암호 관리가 켜졌는지는 게이트웨이 화면이 알려 준다(VAULT_CONTEXT) — 모르면 묻지 않는다.
const loginWatch = createLoginWatch();
const vaultContexts = new Map();        // 게이트웨이 화면 webContents id → { member, ws }
let recentVaultFills = [];              // 암호 관리가 방금 넣은 사이트 — 그 로그인은 묻지 않는다
function noteVaultFill(host) {
  const now = Date.now();
  recentVaultFills = [...recentVaultFills.filter((f) => now - f.at < 5 * 60_000), { host, at: now }].slice(-50);
}
ipcMain.handle(IPC_WEB.VAULT_CONTEXT, (e, arg) => {
  if (!fromGateway(e)) return { ok: false, error: "허용되지 않은 출처입니다." };
  const id = e.sender.id;
  const member = String((arg && arg.member) || "");
  if (!(arg && arg.on) || !VAULT_MEMBER_RE.test(member)) { vaultContexts.delete(id); return { ok: true, on: false }; }
  if (!vaultContexts.has(id)) e.sender.once("destroyed", () => { vaultContexts.delete(id); });
  vaultContexts.set(id, { member, ws: String((arg && arg.ws) || "").toLowerCase().slice(0, 64) });
  return { ok: true, on: true };
});
//  들고 있는 비밀번호는 오래 두지 않는다 — 15초마다 시간이 지난 것을 지운다(탭을 열어 둔 채 떠나도 남지 않게).
setInterval(() => { loginWatch.sweep(); }, 15_000).unref?.();
//  이 게스트 탭을 띄운 게이트웨이 화면이 «암호 관리 켜짐» 을 알렸나 — 아니면 null(값을 들지도 묻지도 않는다).
function autosaveContextOf(wc) {
  let host = null;
  try { host = wc.hostWebContents; } catch { host = null; }
  const ctx = host && !host.isDestroyed() ? vaultContexts.get(host.id) : null;
  return ctx ? { host, ctx } : null;
}
//  preload 가 보낸 것 — 웹 칸 게스트(webview)의 **맨 위 프레임**에서 온 것만. 사이트는 메인이 그 탭의 실제 주소로 정한다(페이지가 정하지 않는다).
ipcMain.on("lively-surface:login-seen", (e, raw) => {
  const wc = e.sender;
  let isGuest = false;
  try { isGuest = wc.getType() === "webview"; } catch { isGuest = false; }   // 웹 칸 게스트는 모두 서피스 파티션(will-attach-webview 가 강제)
  if (!isGuest) return;
  const frame = e.senderFrame;
  if (!frame || frame.parent) return;
  const p = normalizeSeen(raw);
  if (!p) return;
  const on = autosaveContextOf(wc);
  if (!on) { loginWatch.forget(wc.id); return; }   // 암호 관리가 꺼진 워크스페이스 · 구 화면 — 값을 들지 않는다
  const canAsk = !vaultSave;                        // 다른 저장 창이 떠 있으면 꺼내지 않고 둔다(시간이 지나면 버려진다)
  if (p.step === "gone") { vaultAutosaveAsk(wc, on, loginWatch.gone(wc.id, Date.now(), canAsk)); return; }
  if (p.step === "page") { vaultAutosaveAsk(wc, on, loginWatch.page(wc.id, p.password, Date.now(), canAsk)); return; }
  const site = siteOfTabUrl(wc.getURL());
  let path = "";
  try { path = new URL(wc.getURL()).pathname; } catch { path = ""; }
  loginWatch.seen(wc.id, site.ok ? site.host : "", p, Date.now(), path);
});
function vaultAutosaveAsk(wc, on, cand) {
  if (!cand || vaultSave) return;
  const { host, ctx } = on;
  const who = { origin: gatewayOriginNow(), member: ctx.member, ws: ctx.ws };
  let lv, d;
  try {
    lv = vaultLocalOf();
    d = autosaveDecide({ host: cand.host, username: cand.username, password: cand.password, change: cand.change === true, fresh: cand.fresh === true, guess: cand.guess === true, retry: cand.retry || "", via: cand.why, items: lv.entries(who), never: lv.neverHosts(who), recentFill: recentVaultFills });
  } catch (err) { console.warn(`[vault-autosave] 판정 실패: ${String(err?.message || err)}`); return; }
  if (!d.ask) return;
  const item = d.mode === "update" ? d.item : null;
  loginWatch.asked(wc.id);                            // 실제로 묻는 때부터 간격을 센다
  void openVaultSaveWindow(
    {
      mode: "new", auto: true, autoMode: d.mode, autoReason: d.reason || "", autoHost: cand.host, who, hosts: hostsToSave(cand.host, item ? item.hosts : []), title: item ? item.title : "",
      values: { ...(item ? item.values : {}), username: cand.username || item?.values?.username || "", password: cand.password },
      ai_policy: item ? item.ai_policy : defaultPolicyOf(who), fromTab: false, icon: tabIcon(wc, cand.host),
    },
    (input) => {
      //  새로 저장하는 창에서 사람이 적은 아이디가 이미 있는 계정이면 그 칸을 고친다 — 같은 계정이 두 개 생기지 않게.
      if (item) return lv.update(item.id, { title: input.title, hosts: input.hosts, values: input.values, ai_policy: input.ai_policy }, who);
      const same = existingFor({ host: cand.host, username: input.values?.username, items: lv.entries(who) });
      return same ? lv.update(same.id, mergeInto(same, input), who) : lv.create(input, who);
    },
  ).then((out) => {
    if (out.outcome === "declined") loginWatch.snooze(cand.host);   // [저장 안 함] · 창 닫기 — 그 사이트는 하루 동안 다시 묻지 않는다
    if (out.outcome === "saved" && !wc.isDestroyed()) loginWatch.saved(wc.id, cand.host, cand.page || "", out.item.id);
    if (out.outcome !== "saved" || !host || host.isDestroyed()) return;
    //  서명한 메타(값 없음)를 그 게이트웨이 화면에 — 화면이 서버에 올린다(AI 의 vault_list 에 보이게). 못 올리면 [암호 관리]를 열 때 올라간다.
    try { host.send(IPC_WEB.VAULT_SAVED, { ...signedLocalMeta(out.item), where: whereText(thisComputerLabel()) }); } catch { /* 화면이 닫혔다 */ }
  });
}
// 웹 칸 페이지 대화상자(#5883) — 게이트웨이 화면만 «받는다» 를 알리고 답한다. 답은 그 대화상자를 받은 화면만(중개가 id 로 확인한다).
ipcMain.handle(IPC_WEB.BROWSER_DIALOG_READY, (e) => {
  if (!fromGateway(e)) return { ok: false, error: "허용되지 않은 출처입니다." };
  const host = e.sender;
  dialogHosts.add(host);
  if (!dialogHostsWatched.has(host)) {
    dialogHostsWatched.add(host);
    host.on("did-navigate", () => { dialogHosts.delete(host); });   // 다시 실린 화면은 다시 알릴 때까지 받지 않는다(해시 이동은 did-navigate-in-page 라 그대로)
  }
  return { ok: true };
});
ipcMain.handle(IPC_WEB.BROWSER_DIALOG_ANSWER, (e, arg) => {
  if (!fromGateway(e)) return { ok: false, error: "허용되지 않은 출처입니다." };
  return dialogBroker.answer(e.sender, arg);
});
// 웹 칸 새 탭(#6305) — 게이트웨이 화면만 «받는다» 를 알린다. 다시 실린 화면은 다시 알릴 때까지 받지 않는다(대화상자 READY 와 같은 규칙).
ipcMain.handle(IPC_WEB.BROWSER_TABS_READY, (e) => {
  if (!fromGateway(e)) return { ok: false, error: "허용되지 않은 출처입니다." };
  const host = e.sender;
  tabHosts.add(host);
  if (!tabHostsWatched.has(host)) {
    tabHostsWatched.add(host);
    host.on("did-navigate", () => { tabHosts.delete(host); });
  }
  return { ok: true };
});
// #6238 [계정으로 로그인] — 토큰으로 열린 창을 사람 로그인으로(upgradeLogin). 페이지가 주는 값은 없다 — 어디서 받을지는 메인이 정한다.
ipcMain.handle(IPC_WEB.LOGIN_STATE, (e) => (fromGateway(e) ? loginModeView() : { mode: "none", upgrade: null }));
ipcMain.handle(IPC_WEB.LOGIN_UPGRADE, async (e) => {
  if (!fromGateway(e)) return { ok: false, error: "허용되지 않은 출처입니다." };
  return upgradeLogin();
});
ipcMain.handle(IPC_WEB.LOGIN_UPGRADE_CANCEL, (e) => {
  if (!fromGateway(e)) return { ok: false };
  upgrading?.abort();
  return { ok: true };
});
ipcMain.handle(IPC_WEB.LOGOUT, async (e) => {
  if (!fromGateway(e)) return { ok: false, error: "허용되지 않은 출처입니다." };
  loginAbort?.abort();
  upgrading?.abort();
  // 계정 세션과, 그 계정으로 들어가 둔 워크스페이스들의 웹 세션을 지운다. 지난번 워크스페이스 기록도 — 다음에 로그인하는 사람이 앞사람의 곳을 두드리지 않게.
  await dropCloudCookies([ACCOUNT_COOKIE, "lively_sess"]);
  await dropGatewaySession();   // #6238 회사 서버의 사람 로그인도 끝낸다
  selectedGatewayUrl = null; pendingWorkspace = null; pendingSettings = null;
  pendingTake = null;
  enteredWorkspaces.clear(); accountEmail = null; accountEmailFor = null;
  forgetLastWorkspace();
  let r = { ok: true };
  // 웹의 '로그아웃' 은 데스크톱 로그인(CLI 토큰)까지 끝낸다 — 안 그러면 다음 창 열기에서 토큰이 다시 들어가 '로그아웃이 안 된다'.
  if (state.cliPath || locateCli(existsSync)) r = await start("logout", {});
  else {
    // CLI 없이 앱만으로 회사 서버에 로그인한 사람 — 그 토큰은 앱이 적은 것이다. 앱이 지운다(안 지우면 로그아웃이 안 된다).
    try { rmSync(join(LIVELY_DIR, "token"), { force: true }); } catch { /* 없음 */ }
  }
  //  #6535 다음에 로그인하는 사람의 입장에서 처음 설정을 다시 본다 — 로그아웃이 CLI 로그인과 노드를 지웠으니, 그 사람의 CLI 로그인은 그 판이 잇는다.
  autoTool.rearm();
  await refreshState();
  // ★ 로그아웃의 끝은 로그인 창이다(#5965 2026-12-07) — 실려 있던 화면을 내리고 로그인 창을 띄운다.
  //  로그인이 남아 있으면(CLI 로그아웃이 실패했다) 창을 바꾸지 않고 그 사유를 답으로 돌려준다.
  if (!signedInOf(state)) { dropAppPage(); showSignIn(); }
  return r;
});

// ── 수명 ────────────────────────────────────────────────────────────────────
// 가려진 창·다른 데스크톱 공간의 창도 숨김으로 치지 않는다 — 사람이 다른 공간에 있는 동안 AI 가 웹 칸에서 연 페이지가
//  그려지고 찍히게(browser-surface OCCLUDED_WINDOW_SWITCH 머리말). 스위치는 앱이 준비되기 **전에** 걸어야 먹는다.
app.commandLine.appendSwitch(OCCLUDED_WINDOW_SWITCH);
// 개발 실행은 진짜 키체인을 쓰지 않는다(#6087 · vault-device keychainSwitchFor 머리말) — 설치한 앱의 열쇠를 묻는 창이 뜨지 않게. 이것도 준비 전에.
const keychainSwitch = keychainSwitchFor({ packaged: app.isPackaged, platform: process.platform });
if (keychainSwitch) app.commandLine.appendSwitch(keychainSwitch);
// 시험용 번들(#6074)의 창은 제목에 표시를 단다 — 페이지가 제목을 바꿔도 남게(작업 표시줄 · 창 목록에서 운영 앱과 가려 본다).
//  웹 칸의 팝업 창은 뒤에 거는 자기 규칙(surfacePopupTitle — 그 사이트의 주소)이 이긴다. 운영 번들은 아무것도 걸지 않는다.
if (CHANNEL.label) {
  app.on("browser-window-created", (_e, w) => {
    w.on("page-title-updated", (e, title) => { e.preventDefault(); w.setTitle(channelTitle(title)); });
  });
}
function macUpdateStillInstalling() {
  if (process.platform !== "darwin" || !existsSync(MAC_UPDATE_HANDOFF_FILE)) return false;
  let action = "clear";
  try { action = macUpdateHandoffAction(JSON.parse(readFileSync(MAC_UPDATE_HANDOFF_FILE, "utf8")), app.getVersion()); }
  catch { /* 손상된 표시 파일은 설치 중이라는 근거가 아니다 */ }
  if (action === "exit") return true;
  rmSync(MAC_UPDATE_HANDOFF_FILE, { force: true });
  return false;
}
// 두 번째 인스턴스는 창만 띄우고 죽는다 — 트레이 아이콘이 둘, CLI 가 동시에 둘 도는 걸 막는다.
if (macUpdateStillInstalling()) app.exit(0);
else if (!app.requestSingleInstanceLock()) app.quit();
else {
  // 두 번째 실행 — 앱 주소(lively://, Windows·Linux 는 인자로 온다)를 들고 왔으면 그 일을, 아니면 창만 띄운다(로그인됐으면 워크스페이스 화면).
  app.on("second-instance", (_e, argv) => { const link = deepLinkFromArgv(argv); if (link) openLink(link); else showMain(); });
  // macOS 는 앱 주소를 이 이벤트로 준다(앱이 다 뜨기 전에도 온다 — 그땐 routeDeepLink 가 잡아 둔다).
  app.on("open-url", (e, url) => { e.preventDefault(); const link = parseDeepLink(url); if (link) openLink(link); });
  app.whenReady().then(async () => {
    // ★ 로그인 셸 PATH 보강(#1541, login-path.mjs 머리말) — 이 아래의 **모든** CLI 실행(status·setup·node)이
    //  이 PATH 를 물려받는다. 실측: GUI 최소 PATH 로 노드를 재시작해 pane 이 claude 를 못 찾았다(#216은 kit 쪽 방어,
    //  이건 호출자 쪽 근본 방어 — 둘이 겹쳐야 setup·tmux 탐색까지 안전하다). 실패는 무해(현재 PATH 유지).
    enrichPathFromLoginShell(process.env, process.platform, (sh, argv) =>
      execFileSync(sh, argv, { encoding: "utf8", timeout: 8000, stdio: ["ignore", "pipe", "ignore"] }));
    //  (#6015) 중간에 죽은 AI 로그인이 남긴 임시 홈을 치운다 — 로그인 파일이 이 컴퓨터에 남지 않게.
    try { rmSync(AI_LOGIN_DIR, { recursive: true, force: true }); } catch { /* 없음 */ }
    // Windows: 이게 없으면 배너가 아예 안 뜨거나 'electron.app.Electron' 이름으로 뜬다(알림 센터가 앱을 못 묶는다).
    //  설치본의 appId(package.json build.appId)와 **같은 문자열**이어야 한다 — 다르면 알림 설정이 두 앱으로 갈린다.
    try { app.setAppUserModelId(APP_ID); } catch { /* 비치명 */ }
    tray = new Tray(trayImage());
    tray.on("click", () => showMain());            // Windows·Linux 는 좌클릭이 자연스럽다
    try { startedHidden = startedHiddenFrom({ platform: process.platform, argv: process.argv, loginItem: app.getLoginItemSettings({ args: AUTOLAUNCH_ARGS }) }); } catch { startedHidden = false; }
    await refreshState({ deep: true });
    watchGuestLogin();
    // 어느 창을 띄울지는 web-shell.startupWindow 하나가 정한다 — **로그인 여부만** 본다(#5965 2026-12-07 «창은 하나»):
    //  · 로그인 안 됐으면 로그인 창 — 로그인 자동시작으로 숨겨 떴어도(안 뜨면 "앱이 안 켜진다" 로 보인다).
    //  · 로그인됐고 사람이 켰으면 워크스페이스 화면. 로그인 때 자동으로 숨겨 떴으면 트레이만.
    //  이 컴퓨터 설정(CLI·키트·노드)이 끝났는지 · 건너뛰었는지는 창을 고르지 않는다 — 그 화면 안의 «이 컴퓨터 설정» 칸이 말한다.
    //  (종전엔 구 CLI · 키트 없음이면 설치 창이 떴다. 이제 그런 사람도 워크스페이스 화면을 보고, 트레이가 «이 컴퓨터 설정…» 을 권한다.)
    // 업데이트 적용 재시작 — 창에서 적용을 눌렀던 사람에게는 창을 되돌려준다(숨겨 떴어도 연다). 창을 닫아 둔 사이에 앱이 스스로 적용했으면 창을 띄우지 않는다(마커는 applyUpdate 가 남긴다).
    //  적용하지 못하고 남은 오래된 "hidden" 은 따르지 않는다. 사람이 직접 켠 앱이 창 없이 뜨면 안 켜진 것으로 보인다.
    let reopen = false;
    try { if (existsSync(REOPEN_FILE)) { reopen = readTrim(REOPEN_FILE) !== "hidden"; if (!reopen && Date.now() - statSync(REOPEN_FILE).mtimeMs < REOPEN_HIDDEN_MS) startedHidden = true; rmSync(REOPEN_FILE, { force: true }); } } catch { /* noop */ }
    const first = startupWindow({ signedIn: signedInOf(state), startedHidden });
    //  앱 주소(lively://open)를 들고 떴으면 창은 그 길이 정한다(routeDeepLink — 그 워크스페이스 · 계정 홈 · 로그인 창) — 여기서 먼저 열면 지난번 곳과 겹친다.
    const link0 = pendingLink || deepLinkFromArgv(process.argv);
    pendingLink = null;
    const linkDecides = !!(link0 && link0.kind === "open");
    if (!linkDecides) { if (first === "signin") showSignIn(); else if (first === "app" || reopen) showMain(); }
    //  앱을 처음 연 사람은 방금 브라우저에서 가입했다 — 로그인을 저절로 받아 온다(#6914). 처음인지는 이 파일 하나로 안다(창 자리 기록이 있으면 이 판이 나오기 전부터 쓰던 앱이다).
    const openedFile = join(LIVELY_DIR, "desktop-opened");
    const autoLogin = !linkDecides && startupLogin({ first, openedBefore: existsSync(openedFile) || existsSync(APP_BOUNDS_FILE), startedHidden, own: usesOwnServer() });
    if (!startedHidden) { try { mkdirSync(LIVELY_DIR, { recursive: true }); writeFileSync(openedFile, ""); } catch { /* 못 적으면 다음에도 처음으로 본다 */ } }
    // #5965 — 웹의 «앱에서 열기»(lively://)를 이 앱이 받는다. 개발 실행(electron .)은 등록하지 않는다(설치된 앱의 등록을 가로챈다).
    try { if (app.isPackaged) app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME); } catch { /* 비치명 — 앱에서 [브라우저에서 로그인] 으로도 들어올 수 있다 */ }
    started = true;
    if (link0) openLink(link0);
    else if (autoLogin) void loginStart({ mode: "cloud" }).catch(() => { /* 사유는 로그인 창이 말한다 */ });
    // 노드는 앱 밖에서도 죽고 살아난다(OS 데몬·사용자의 `lively node stop`). 주기적으로 되읽지 않으면
    //  트레이가 옛 상태를 계속 보여준다. 30초 — 사람이 느끼기엔 실시간이고 `status` 호출은 가볍다.
    const poll = setInterval(() => { if (!running && !computerBusy) void refreshState({ deep: true }); syncFolderWatchers(); void guest?.sync(); }, 30_000);
    if (poll.unref) poll.unref();
    syncFolderWatchers();   // 자동으로 가져올 폴더(#6065) — 앱이 켜져 있는 동안 지켜본다
    void startUpdateCheckLoop();
    // Windows: 다른 자리에 옛 설치본이 남아 있나 — 있으면 트레이에 정리 항목이 뜬다(옛 바로가기가 옛 버전을 여는 것의 뿌리).
    void detectStaleInstall({ force: true });
    //  방금 깔린 앱이면 받기 화면에 «끝났다» 를 알린다(#6783 — 윈도우만. 까닭은 install-report.mjs).
    try { if (app.isPackaged) void reportInstalled({ platform: process.platform, downloads: app.getPath("downloads"), cloudUrl: cloudUrl() }); } catch { /* 비치명 — 개발용 주소 덮어쓰기가 틀렸을 때 */ }
    // 앱 알림(#1842) — 첫 폴은 기준선만 잡는다(콜드스타트). 이후 30초마다 '지금 사람을 불러야 할 사건'만 배너로.
    void pollNotifications();
    const ntf = setInterval(() => void pollNotifications(), NOTIFY_POLL_MS);
    if (ntf.unref) ntf.unref();
    // 실시간 스트림 — 이게 주 경로다(위 폴링은 연결이 끊긴 동안의 폴백).
    void connectNotifyStream();
  });
  // ★ 창을 다 닫아도 종료하지 않는다(트레이 상주). 기본 동작(win/linux 종료)을 반드시 덮어야 한다.
  app.on("window-all-closed", () => { /* noop — 트레이로 산다 */ });
  //  격리 실행(#6707)에서 도는 작업이 있으면 끝내지 않고 창만 치운 채 남는다(#6922 — guest-quit.mjs).
  powerMonitor.on("shutdown", () => quitter.shutdown());
  app.on("before-quit", (event) => { if (!quitter.before()) event.preventDefault(); });
  app.on("before-quit", () => { if (quitter.asking()) return; quitting = true; if (updateCheckTimer) clearTimeout(updateCheckTimer); aiLoginSlot.abort(); stopFolderWatchers(); });   // 도는 AI 로그인(#6015)은 멈춘다 — 띄운 CLI 와 임시 홈을 남기지 않는다
  app.on("activate", () => showMain());            // macOS dock 클릭 — 로그인됐으면 워크스페이스 화면, 아니면 로그인 창
  process.on("uncaughtException", (e) => {
    try { dialog.showErrorBox("라이블리", String(e?.stack || e)); } catch { /* 다이얼로그도 못 뜨는 상황 */ }
  });
}
