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
//  ④ **화면은 웹 UI 그대로다**(web-shell.mjs) — 설치·로그인·키트가 갖춰지면 창에 게이트웨이의 /ui/ 를 싣는다.
//     앱에 화면 코드를 한 벌 더 두지 않는다(웹이 곧 앱). 마법사(renderer/)는 갖춰지기 전과 노드·점검 설정에만 쓴다.
import { app, BrowserWindow, Tray, Menu, nativeImage, nativeTheme, shell, ipcMain, dialog, screen, session, clipboard, Notification, webContents, safeStorage, autoUpdater as nativeAutoUpdater } from "electron";
import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync, rmSync, renameSync } from "node:fs";
import { spawnSync, spawn, execFile } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir, hostname } from "node:os";
import { randomBytes, createHash } from "node:crypto";
import { locateCli, cliMissingHelp, cliLaunchSpec } from "./cli-locate.mjs";
import { runBootstrap, bootstrapPreview, bootstrapManualHint } from "./bootstrap.mjs";
import { runCli, reduceProgress, cliContractVerdict } from "./cli-runner.mjs";
import { trayMenuModel } from "./tray-menu.mjs";
import { contextMenuModel, runContextMenuAction } from "./context-menu.mjs";
import { IPC, IPC_WEB, RUN_KINDS, RETRYABLE_KINDS, INTERNAL_KINDS, argvFor, cloudUrl, DEFAULT_CLOUD_URL, harnessList } from "./ipc-contract.mjs";
import { deviceStart, devicePoll, deviceLabel, fetchProfile, normGateway } from "./device-login.mjs";
import { createAppFirstFlow, AF_OPS, resumePlan, parseMark, markIsStale, sessionCookieExpiry } from "./app-first.mjs";   // #5965 앱 첫 화면 — 초대 · 가입 · 로그인 · 최초 승인
import { parseDeepLink, deepLinkFromArgv, DEEP_LINK_SCHEME } from "./deep-link.mjs";    // #5965 lively:// — 웹의 «앱에서 열기»
import { detectHarnesses, HARNESS_LABEL } from "./harness-detect.mjs";
import { gatewayAdvice } from "./gateway-input.mjs";
import { appReady, nodeStateOf, webUiUrl, webOrigin, openTargetFor, workspaceDriftFrom, startupWindow, startedHiddenFrom, AUTOLAUNCH_ARGS, isTokenRejection, tokenWatchFilter, webBootPayload, APP_WINDOW_DEFAULT, APP_WINDOW_MIN, frameOptions, framelessOn, titlebarOverlayPatch, nextAfterSetup, createHashNav } from "./web-shell.mjs";
import { BROWSER_SURFACE_VERSION, BROWSER_SURFACE_PARTITION, WEBVIEW_FORCED_PREFS, WEBVIEW_DROPPED_PREFS, OCCLUDED_WINDOW_SWITCH, surfaceNavTarget, surfaceWindowOpenTarget, surfacePopupWindowSpec, surfacePopupWebPreferences, createOpenLedger, surfacePopupTitle, restoreSurfacePopupOwner, webviewAttachDecision, surfacePermissionAllowed, focusKeepRequest, createFocusKeeper, SURFACE_DIALOG_CANCEL_EVENT, installDialogInterceptor, createDialogBroker } from "./browser-surface.mjs";
import { EXTENSIONS_DIRNAME, INSTALLED_FILE, RULESET_SHIM_PAGE, RULESET_SHIM_HTML, enableRulesetsScript, manifestRulesets, parseInstalled, serializeInstalled, crxZipOffset, readZipEntries, readZipEntryData, safeExtensionId } from "./browser-extensions.mjs";
import { TRAY_ICON_1X, TRAY_ICON_2X } from "./tray-icon.mjs";
import { VAULT_KEY_FILE, createVaultKeys, fillUrlDecision, askDialogSpec, elementCheckSource } from "./vault-device.mjs";   // #5918 암호 관리 — 이 컴퓨터의 열쇠
import {
  VAULT_LOCAL_FILE, normalizeHosts, createLocalVault, localFillFor, normalizeSaveInput, siteOfTabUrl, metaOf, localMetaMessage, whereText, loosens, POLICY_LABEL, AI_POLICIES, LocalInputError,
} from "./vault-local.mjs";   // #5918 암호 관리 — 이 컴퓨터에만 두는 개인 로그인
import { normalizeSeen, decide as autosaveDecide, createLoginWatch, askMessage as autosaveMessage } from "./vault-autosave.mjs";
import { createPairDesk } from "./vault-pair-desk.mjs";   // #5918 다른 컴퓨터 승인 · 믿는 컴퓨터끼리의 동기화
import { PAIR_TTL_MS, PairError } from "./vault-pair.mjs";   // #5918 사람이 직접 로그인하면 «저장할까요?»
import { shouldCheckForUpdates, updateFailureNote, updateStatusNote, updateReadyNote, updateCheckDelayMs, shouldAutoApplyUpdate, downloadProgressNote, webUpdateState, updateApplyReady, updateStagingNote, updateNotStagedNote, macUpdateHandoffAction, AUTO_APPLY_DELAY_MS, PROGRESS_NOTE_MIN_MS, UPDATE_OPT_OUT_ENV } from "./update-policy.mjs";
import { normalizeBounds, pickBounds } from "./window-bounds.mjs";
import { hideWindow } from "./window-hide.mjs";   // #5791 — 전체화면이면 풀고 숨긴다(안 풀고 숨기면 까만 Space 가 남는다)
import { LOG_VIEWS, resolveLogPath, tailText } from "./log-view.mjs";
import { STALE_QUERY_PS, parseStaleQuery, pickStaleInstalls, staleCleanupPs, staleInstallNote } from "./win-stale-install.mjs";
import { APP_ID } from "./win-stale-install.mjs";
import { NOTIFY_DEFAULTS, snapshotSessions, diffSessions, planBanners, bannerFor, pickPersonEvents, planPersonBanners, rememberSeen, streamEvent, parseSse, reconnectDelay, stableStream, SEEN_MAX, keepBanner, wsLabelOf, clickTarget, bannerHome, shouldFollowGateway, sessionHash, personLink, streamUrl, READ_WEB_WORKSPACE_JS } from "./notify.mjs";
import { enrichPathFromLoginShell } from "./login-path.mjs";
import { workspaceEnterRequest, workspaceExchange, accountHomeNavigation } from "./account-workspace.mjs";
import { execFileSync } from "node:child_process";

const HERE = dirname(fileURLToPath(import.meta.url));
const LIVELY_DIR = join(process.env.LIVELY_HOME || homedir(), ".lively");

const BOUNDS_FILE = join(LIVELY_DIR, "desktop-window.json");
const APP_BOUNDS_FILE = join(LIVELY_DIR, "desktop-app-window.json");   // 웹 UI 창은 마법사와 크기·자리가 다르다 — 따로 기억
const MAC_UPDATE_HANDOFF_FILE = join(LIVELY_DIR, "desktop-update-handoff.json");
const WEB_PRELOAD = join(HERE, "..", "preload", "web.cjs");
//  웹 칸 탭(남의 사이트)에 붙이는 **유일한** preload — 로그인 순간만 메인에 알린다(페이지에 아무것도 내놓지 않는다 · #5918).
const SURFACE_LOGIN_PRELOAD = join(HERE, "..", "preload", "surface-login.cjs");

let tray = null, win = null, quitting = false;
let appWin = null;                  // 웹 UI 창(게이트웨이 /ui/) — web-shell.mjs. 마법사 창(win)과 preload·채널이 다르다
let appLoaded = { url: null, token: null };   // 웹 창에 마지막으로 실은 주소·토큰 — 달라졌으면 다시 싣는다(재로그인 뒤 옛 토큰으로 401 나는 걸 막는다)
let selectedGatewayUrl = null;      // 앱 화면의 워크스페이스. CLI·노드의 바인딩과 별개다.
let pendingWorkspace = null;        // 앱 안 계정 로그인 뒤 이어서 열 워크스페이스
let rejectedToken = null;           // 게이트웨이가 401 로 거부한 토큰(문자열) — 파일의 토큰이 바뀌면(재로그인) 저절로 풀린다
let webError = null;                // 웹 창을 못 실었을 때의 사유(사람용 한 줄) — 마법사의 '라이블리 열기' 카드가 보여준다
let startedHidden = false;          // 로그인 때 자동으로(숨겨) 떴나 — 그러면 갖춰져 있어도 창을 안 띄운다
let running = null;                 // { kind, handle } — 지금 도는 CLI(동시 1개)
let lastRun = null;                 // 마지막으로 시도한 { kind, opts } — '다시 시도' 가 이걸 그대로 다시 돈다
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
let staleInstalls = [];             // Windows: 다른 자리에 남은 옛 설치본(win-stale-install.mjs) — 있으면 정리 카드가 뜬다
let staleCheckedAt = 0;
let state = {                       // 트레이·렌더러가 함께 보는 스냅샷
  cliPath: null, cliFound: false, gatewayUrl: null, loggedIn: false, kitInstalled: false,
  nodeRegistered: false, nodeDaemon: false, nodeRunning: false, busy: false,
};
let progress = null;
const pendingPrompts = new Map();
// ── 새 시작 흐름(#5650) ── 로그인 버튼은 로그인만, 설치는 «이 컴퓨터 설정» 에서 고른 것만.
//  login 은 **메모리에만** 있다(토큰 포함) — 사람이 [설정하고 시작] 을 누르기 전엔 이 PC 에 아무것도 쓰지 않는다.
//  ⚠ login.token 은 렌더러로 보내지 않는다(setupPayload 가 걸러 낸다).
let login = null;                   // { cloud, gateway, token, email, name, workspace }
let loginAbort = null;              // 기다리는 승인 폴 루프의 AbortController
let loginUrl = null;                // 승인 주소 — [브라우저 다시 열기] 가 이걸 연다(렌더러가 URL 을 넘기지 않는다)
let workRoot = join(homedir(), "workspace");   // 작업 폴더 — 네이티브 선택창으로만 바뀐다
let lastSetup = null;               // 마지막 [설정하고 시작] 의 선택 — 실패한 항목 다시 시도에 쓴다
let setupView = { screen: null };   // 렌더러가 그릴 새 흐름 화면(setupPayload 로 보낸다)
// ── 앱 첫 화면(#5965) ── 초대 확인부터 [승인하고 계속] 까지 이 앱 안에서. 판정은 app-first.mjs(순수)에 있고 여기는 배선이다.
//  ⚠ 시작 세션 · 확인 표 · 앱 세션은 afFlow 안(메모리)에만 있다 — 렌더러로 가는 것은 afFlow.view() 뿐이다.
let afFlow = null;                  // createAppFirstFlow — 앱 실행 한 번에 하나
let afWorkspace = null;             // 앱에서 승인한 워크스페이스 { id, name } — 설정 뒤 «라이블리 열기» 가 그리로 들어간다
let afPreparing = false;            // 준비(토큰 받기)를 기다리는 중 — 두 번 돌지 않게
let afApproving = false;            // 승인 직후(세션 심기 · 상태 읽기) — 그 사이 다른 동작 · 앱 주소가 화면을 바꾸지 못하게
let afEpoch = 0;                    // 계정을 놓을 때마다 오른다 — 기다리던 준비 · 승인 뒤처리가 돌아왔을 때 다르면 그 결과를 버린다
let entering = 0;                   // 워크스페이스 입장이 도는 중 — 그 안의 showApp 은 «방금 승인한 워크스페이스» 로 가로채지 않는다
let afOpening = null;               // 승인한 워크스페이스로 들어가는 중 — 자동 열기와 [라이블리 열기] 가 겹쳐도 입장은 한 번
let pendingLink = null;             // 앱이 다 뜨기 전에 온 lively:// (macOS open-url 은 ready 보다 먼저 올 수 있다)
let started = false;                // 첫 창을 정했나 — 그 전에 온 앱 주소는 pendingLink 에 둔다
//  앱에서 승인은 했는데 이 컴퓨터 설정을 마치기 전에 앱을 닫았을 때 이어 갈 자리(워크스페이스 id · 이름만 — 비밀 없음).
const APP_FIRST_FILE = join(LIVELY_DIR, "desktop-app-first.json");
const WEB_ONLY_FILE = join(LIVELY_DIR, "desktop-web-only");   // [건너뛰기] 로 웹 화면만 쓰기로 한 표시   // prompt id → resolve (렌더러의 답을 기다린다)

// ── 상태 ────────────────────────────────────────────────────────────────────
// 파일 존재는 **싸고 즉시** 알 수 있는 축이라 먼저 채운다(창을 여는 판단이 여기 달렸다).
//  노드의 실행 여부는 프로세스를 재야 알 수 있어 `lively status --json` 으로 따로 가져온다(#1541 T4).
//  ⚠ 못 잰 축은 null 로 남긴다 — 모르는 걸 false 로 눕히면 화면이 "정지됨" 이라고 거짓말한다.
// 워크스페이스 어긋남을 이미 물어본 곳(#2215) — 선언이 refreshState 보다 앞이어야 한다(그 함수가 clear 한다).
const driftAsked = new Set();
async function refreshState({ deep = false } = {}) {
  const wasReady = appReady(state);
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
  next.accountLoggedIn = (await session.defaultSession.cookies.get({ url: cloudUrl(), name: "lvly_sid" })).some((c) => c.name === "lvly_sid");
  if (next.accountLoggedIn && !selectedGatewayUrl) selectedGatewayUrl = cloudUrl();
  // 토큰이 **있다**와 **먹힌다**는 다르다 — 게이트웨이가 401 로 거부한 그 토큰이 그대로면 로그인이 필요한 상태다.
  //  파일의 토큰이 바뀌면(다시 로그인) 저절로 풀린다 — 따로 초기화할 자리가 없어 빠뜨릴 일이 없다.
  next.tokenRejected = !!(rejectedToken && readTrim(join(LIVELY_DIR, "token")) === rejectedToken);
  next.webError = webError;
  next.kitInstalled = existsSync(join(LIVELY_DIR, "kit-version"));
  // [건너뛰기] 로 웹 화면만 쓰기로 했나(#5650) — 로그인은 돼 있고 설치는 안 한 상태. 설치가 끝나면 표시를 지운다.
  next.webOnly = !!(next.loggedIn && next.gatewayUrl && existsSync(WEB_ONLY_FILE));
  next.nodeRegistered = existsSync(join(LIVELY_DIR, "node-agent.env"));
  next.appAutoLaunch = appAutoLaunchEnabled();
  // 버전 — 제보·지원에서 가장 먼저 묻는 값인데 화면 어디에도 없었다. 두 축을 따로 보여준다:
  //  앱(=이 바이너리)과 키트(=CLI 가 설치한 것). 서로 다른 주기로 갱신되므로 하나로 합치면 오해가 된다.
  next.appVersion = safeAppVersion();
  next.kitVersion = readTrim(join(LIVELY_DIR, "kit-version"));
  next.updateNote = updateNote;
  next.updateReady = updateReady;
  next.staleVersions = staleInstalls.length ? staleInstalls.map((e) => e.version).filter(Boolean).join(", ") || "이전 버전" : null;
  next.staleInstall = staleInstallNote(staleInstalls);
  // 재시도는 **실패한 게 있고 그게 안전한 작업일 때만** 제안한다(렌더러가 판단하지 않는다).
  next.retryable = !!(lastRun && RETRYABLE_KINDS.includes(lastRun.kind));
  next.logViews = LOG_VIEWS.map((v) => ({ id: v.id, label: v.label }));
  // '다 갖춰졌다' 는 **한 자리**(web-shell.appReady)에서만 판정한다 — 트레이·마법사·창 선택이 전부 이 값을 본다.
  next.ready = appReady(next);
  next.nodeState = nodeStateOf(next);   // #2215 — patchState 를 안 거치는 경로라 여기서도 채운다(빠뜨리면 옛 판정이 남는다)
  state = next;
  renderTray(); send(IPC.STATE, state); pushWebUpdate();
  if (deep && cliPath && !running) await refreshNodeStatus(cliPath);
  syncWindows(wasReady);
  return state;
}

/**
 * 준비 상태가 **바뀌었을 때** 창을 맞춘다 — 갖춰졌다가 무너지면(로그아웃·토큰 거부·CLI 고장) 웹 창을 내리고 마법사를,
 *  마법사에서 갖춰지면(설치·로그인 완료) 웹 창을 연다. 바뀐 게 없으면 아무 창도 건드리지 않는다(사람이 닫아 둔 창을 되살리지 않는다).
 */
function syncWindows(wasReady) {
  const ready = appReady(state);
  if (wasReady && !ready) {
    if (appWin && !appWin.isDestroyed() && appWin.isVisible()) { hideWindow(appWin); showWindow(); }
    return;
  }
  if (!wasReady && ready && win && !win.isDestroyed() && win.isVisible()) {
    // 마법사를 보며 로그인·설치를 마친 사람에게 결과(라이블리 화면)를 바로 준다. 마법사는 닫지 않는다 — 완료 카드(다음 할 일)가
    //  거기 있고, 창이 저절로 사라지는 건 사람을 놀라게 한다. 앞에 뜬 라이블리 창을 쓰다가 마법사는 스스로 닫는다.
    showApp();
  }
}

/** `lively status --json` 의 node 축을 읽어 실제 상태로 덮는다(폴링·작업 직후). */
async function refreshNodeStatus(cli) {
  const r = await runCli({ cli, launch: launchSpecFor(cli, argvFor("status")), env: { ...process.env }, timeoutMs: 30_000 });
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
  if (r.ok && r.result) patchState({ cliCaps: Array.isArray(r.result.caps) ? r.result.caps.map(String) : [] });
  const n = r.result?.node;
  if (!r.ok || !n) { renderTray(); send(IPC.STATE, state); return; }   // 못 읽었으면 **건드리지 않는다**(옛 값이 추측보다 낫다)
  // nodeConnected: 게이트웨이가 보는 연결 여부(true/false/null=모름). running 과 다른 축 — 프로세스가 돌아도 안 붙어 있을 수 있다.
  // nodeSleepNote(#1849): 게이트웨이가 연결 이력으로 판정한 "왜 안 붙어 있나"(잠자기 추정). 없으면 null(모름).
  //  ⚠ 문구는 서버가 만든다 — 앱이 지으면 웹·CLI 와 다른 말을 하게 된다.
  patchState({ nodeRegistered: !!n.registered, nodeDaemon: !!n.daemon, nodeRunning: n.running, nodeId: n.id || null,
    nodeConnected: typeof n.connected === "boolean" ? n.connected : null,
    // #2592 — 이 컴퓨터가 게이트웨이 박스인가(확답일 때만 true). nextAfterSetup 이 이 값으로 노드 자동 시작을 건너뛴다.
    nodeSelfBox: typeof n.selfBox === "boolean" ? n.selfBox : null,
    nodeSleepNote: (n.sleep && typeof n.sleep.note === "string" && n.sleep.note) ? n.sleep.note : null });
  renderTray(); send(IPC.STATE, state);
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
/** OS 다크모드 — frameless 창의 초기 타이틀바 색(마법사는 이 값이 전부, 웹 창은 페이지 보고가 곧 덮는다). */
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
// OS 테마가 바뀌면(라이트↔다크) 마법사 창의 Windows 창 버튼 색을 따라 바꾼다 — 마법사 CSS 는 prefers-color-scheme 로
//  이미 스스로 바뀌므로, 안 맞추면 버튼 자리만 옛 색으로 남는다. 웹 창은 페이지가 관찰·보고하므로 여기서 안 건드린다.
try {
  nativeTheme.on("updated", () => {
    if (process.platform !== "win32") return;
    const o = frameOptions("win32", osTheme()).titleBarOverlay;
    try { if (win && !win.isDestroyed()) win.setTitleBarOverlay(o); } catch { /* 비치명 */ }
  });
} catch { /* 테스트 스텁 등 nativeTheme 없음 */ }

// ── 창 배치 기억 ────────────────────────────────────────────────────────────
// 판단(화면 밖 좌표 버리기·최소 크기)은 window-bounds.mjs 가 하고 여기선 읽고 쓰기만 한다.
function loadBounds() {
  try { return normalizeBounds(JSON.parse(readFileSync(BOUNDS_FILE, "utf8")), workAreas()); }
  catch { return normalizeBounds(null, workAreas()); }
}
function workAreas() {
  try { return screen.getAllDisplays().map((d) => d.workArea); } catch { return []; }
}
function saveBounds() {
  // 최소화·전체화면 상태의 좌표를 저장하면 다음 실행이 그 이상한 자리에서 뜬다 — 정상 상태일 때만 남긴다.
  try {
    if (!win || win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return;
    const b = pickBounds(win.getNormalBounds ? win.getNormalBounds() : win.getBounds());
    if (!b) return;
    mkdirSync(LIVELY_DIR, { recursive: true });
    writeFileSync(BOUNDS_FILE, JSON.stringify(b));
  } catch { /* 저장 실패는 치명이 아니다 — 다음에 기본 위치로 뜰 뿐 */ }
}

// ── 트레이 ──────────────────────────────────────────────────────────────────
function trayImage() {
  const img = nativeImage.createFromDataURL(TRAY_ICON_1X);
  img.addRepresentation({ scaleFactor: 2, dataURL: TRAY_ICON_2X });
  img.setTemplateImage(true);   // macOS 메뉴바 다크/라이트 자동 반전
  return img;
}
function renderTray() {
  if (!tray) return;
  const model = trayMenuModel(state);
  tray.setToolTip(`라이블리 — ${model[0]?.label ?? ""}`);
  // 서브메뉴(알림 #1842)를 위해 재귀로 그린다 — 항목이 submenu 를 가지면 클릭이 아니라 펼침이다.
  const toTemplate = (m) => (m.type === "separator"
    ? { type: "separator" }
    : m.submenu
      ? { label: m.label, enabled: m.enabled !== false, submenu: m.submenu.map(toTemplate) }
      : { label: m.label, type: m.type, checked: m.checked, enabled: m.enabled !== false, click: () => onMenu(m.id) });
  tray.setContextMenu(Menu.buildFromTemplate(model.map(toTemplate)));
}
function onMenu(id) {
  if (id === "open") return showMain();          // 갖춰졌으면 라이블리 화면, 아니면 마법사
  if (id === "settings") return showWindow();    // 마법사(설치·노드·점검) — 갖춰진 뒤에도 트레이에서 언제든
  if (id === "quit") { quitting = true; return app.quit(); }
  if (id === "apply-update") return applyUpdate();
  if (id === "cleanup-stale") return cleanupStaleInstall();
  if (id === "logs") return shell.openPath(join(LIVELY_DIR, "logs"));
  if (id === "open-web") return state.gatewayUrl && shell.openExternal(state.gatewayUrl);
  if (id === "setup") { showWindow(); return start("setup", {}); }
  if (id === "node-start") return start("node-start", {});
  if (id === "node-stop") return start("node-stop", {});
  // 노드의 자동 시작 = OS 데몬 등록. `node --daemon` 이 켜고 `node stop` 이 끈다(등록·번들은 남는다).
  if (id === "node-autostart") return start(state.nodeDaemon ? "node-stop" : "node-start", {});
  if (id === "app-autolaunch") return setAppAutoLaunch(!state.appAutoLaunch);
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
  void refreshState();
}

// ── 자동 업데이트 (#1541 T6) ─────────────────────────────────────────────────
// ⚠ **앱 자신의 갱신**이다 — 키트 자동 업데이트(#858)와 다른 축이다(그건 CLI 가 자기 키트를 갱신한다).
// 실패는 치명이 아니다(앱은 그대로 쓴다) → 오류 팝업을 띄우지 않고 로그·상태로만 남긴다. 순간 장애 한 번이
//  앱 재시작까지 업데이트를 영구 정지시키면 보안 픽스도 막히므로 5→15→60분으로 백오프해 다시 확인한다.
async function checkUpdates() {
  // 받아 둔 버전이 있으면 적용만 남았다. 5분마다 같은 릴리스 메타데이터를 다시 읽을 이유가 없다.
  //  ⚠ 기준은 updateReady 가 아니라 **updateDownloaded** 다 — mac 은 받은 뒤에도 설치기 인계가 남아
  //   updateReady 가 몇 분 늦게 선다. updateReady 로 재면 그 사이 확인이 또 돌아 프록시 서버를 겹쳐 만든다(#2203).
  if (updateDownloaded) return null;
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
  });
  // 왜 안 하는지도 **화면에** 남긴다 — 로그에만 적으면 사용자는 '업데이트가 되는 앱인지'조차 모른다.
  updateNote = updateStatusNote(verdict.reason);
  if (!verdict.ok) { send(IPC.LOG, { stream: "raw", line: updateNote }); void refreshState(); return; }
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
}
function recordUpdateError(e) {
  // electron-updater 는 같은 실패를 error 이벤트로 내고 promise 도 reject 할 수 있다. 한 시도에 한 번만 센다.
  if (!updateAttemptHadError) { updateAttemptHadError = true; updateCheckFailures += 1; }
  updateNote = updateFailureNote(e);
  send(IPC.LOG, { stream: "raw", line: updateNote });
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
    send(IPC.LOG, { stream: "raw", line: `새 버전 ${i?.version || ""} 발견 — 받는 중${size ? ` (${(size / 1048576).toFixed(0)}MB)` : ""}` });
    progressNoteAt = 0; void refreshState();
  });
  autoUpdater.on("download-progress", (p) => {
    const now = Date.now();
    if (now - progressNoteAt < PROGRESS_NOTE_MIN_MS) return;   // 초당 수십 번 온다 — 트레이·렌더러를 그 속도로 그리지 않는다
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
    } catch (e) { send(IPC.LOG, { stream: "raw", line: `설치기 준비 신호를 못 듣습니다: ${String(e?.message || e).slice(0, 120)}` }); }
  }
  updater = autoUpdater;
  return updater;
}
/**
 * '받았다' 를 '누르면 된다' 로 승격할 수 있으면 승격한다 — 판정은 순수함수(updateApplyReady).
 *  아직이면 배너를 띄우지 않고(사람이 할 일이 없다) 트레이·마법사에만 '설치 준비 중' 을 적는다.
 */
function settleUpdateReady() {
  const ready = updateApplyReady({ downloadedVersion: updateDownloaded, squirrelReady, platform: process.platform });
  if (!ready) {
    updateNote = updateStagingNote(updateDownloaded);
    send(IPC.LOG, { stream: "raw", line: updateNote });
    void refreshState();
    return;
  }
  if (updateReady === updateDownloaded) return;   // 같은 사실을 두 번 알리지 않는다(두 이벤트가 겹쳐 올 수 있다)
  updateReady = updateDownloaded;
  updateNote = updateReadyNote(updateReady);
  send(IPC.LOG, { stream: "raw", line: updateNote });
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
  if (running) return { ok: false, error: "작업이 끝난 뒤에 적용합니다." };
  try {
    const u = await getUpdater();
    // 창을 보고 있던 사람이 적용을 눌렀으면 재시작 뒤 **그 창을 다시 연다**(#1541 실측: 트레이에만 떠서 손으로 열었다).
    //  마커 내용 = 어느 창이었나("app" 라이블리 화면 / "setup" 마법사). 자동 적용(창 숨김)은 마커를 안 쓴다 — 안 보는데 창이 튀면 안 된다.
    try {
      const which = appWinVisible() ? "app" : (win && win.isVisible()) ? "setup" : null;
      if (which) writeFileSync(join(LIVELY_DIR, "desktop-reopen"), which);
    } catch { /* 마커 실패는 비치명 */ }
    if (process.platform === "darwin") {
      try {
        mkdirSync(LIVELY_DIR, { recursive: true });
        writeFileSync(MAC_UPDATE_HANDOFF_FILE, JSON.stringify({ version: updateReady, startedAt: Date.now() }));
      } catch { /* 쓰지 못해도 설치기는 시도한다 */ }
    }
    quitting = true;                                   // 창 close 핸들러가 숨기기 대신 닫게
    send(IPC.LOG, { stream: "raw", line: `업데이트 적용 — 앱을 다시 시작합니다 (${updateReady})…` });
    u.quitAndInstall(true, true);                      // Windows: 설치기 /S --force-run · Linux AppImage: 교체 후 재실행
    // macOS 에서 앱이 5초 뒤에도 살아 있으면 강제 종료해 ShipIt 이 기존 앱을 교체할 수 있게 한다.
    // 다른 OS 는 종전처럼 quit 플래그를 되돌려 창 닫기 규약을 지킨다.
    const guard = setTimeout(() => {
      if (process.platform === "darwin") app.exit(0);
      else quitting = false;
    }, process.platform === "darwin" ? 5_000 : 20_000);
    if (guard.unref) guard.unref();
    return { ok: true };
  } catch (e) {
    if (process.platform === "darwin") rmSync(MAC_UPDATE_HANDOFF_FILE, { force: true });
    quitting = false;
    const line = `업데이트 적용 실패: ${String(e?.message || e).slice(0, 200)}`;
    send(IPC.LOG, { stream: "raw", line }); updateNote = line; void refreshState();
    return { ok: false, error: line };
  }
}
/** 창이 안 보이면(트레이 상주) 잠시 뒤 자동 적용 — 판단은 shouldAutoApplyUpdate(순수·표로 못박음). 창을 열면 취소. */
function scheduleAutoApply() {
  if (autoApplyTimer) { clearTimeout(autoApplyTimer); autoApplyTimer = null; }
  // '보고 있나' 는 두 창 다 본다 — 라이블리 화면을 보는 중에 앱이 스스로 재시작하면 안 된다.
  const ok = shouldAutoApplyUpdate({ ready: !!updateReady, busy: !!running, windowVisible: anyWindowVisible(), promptsPending: pendingPrompts.size });
  if (!ok) return;
  autoApplyTimer = setTimeout(() => {
    autoApplyTimer = null;
    // 예약 뒤 상황이 바뀌었을 수 있다(창을 열었다·작업을 시작했다) — 다시 판정한다.
    if (shouldAutoApplyUpdate({ ready: !!updateReady, busy: !!running, windowVisible: anyWindowVisible(), promptsPending: pendingPrompts.size })) void applyUpdate();
  }, AUTO_APPLY_DELAY_MS);
}
const appWinVisible = () => !!(appWin && !appWin.isDestroyed() && appWin.isVisible());
const anyWindowVisible = () => !!(win && !win.isDestroyed() && win.isVisible()) || appWinVisible();
// ── Windows: 다른 자리에 남은 옛 설치본 (#1541 · win-stale-install.mjs 머리말) ────────────────
/** 감지 — 패키지된 Windows 앱에서만. 실패는 '없음' 으로(감지 못 한다고 앱을 막지 않는다). 5분에 한 번이면 충분하다. */
async function detectStaleInstall({ force = false } = {}) {
  if (process.platform !== "win32" || !app.isPackaged) return;
  if (!force && Date.now() - staleCheckedAt < 5 * 60_000) return;
  staleCheckedAt = Date.now();
  const out = await new Promise((resolve) => {
    try {
      execFile("powershell", ["-NoProfile", "-NonInteractive", "-Command", STALE_QUERY_PS],
        { windowsHide: true, timeout: 20_000, maxBuffer: 1 << 20 }, (err, stdout) => resolve(err ? "" : String(stdout || "")));
    } catch { resolve(""); }
  });
  staleInstalls = pickStaleInstalls(parseStaleQuery(out), process.execPath);
  if (staleInstalls.length) send(IPC.LOG, { stream: "raw", line: staleInstallNote(staleInstalls) });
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
  if (!staleInstalls.length) return { ok: false, error: "정리할 옛 설치본이 없습니다." };
  if (running) return { ok: false, error: "작업이 끝난 뒤에 정리합니다." };
  const notes = repointToSelf();
  for (const n of notes) send(IPC.LOG, { stream: "raw", line: n });
  const script = staleCleanupPs({ stale: staleInstalls, ownExe: process.execPath });
  const b64 = Buffer.from(script, "utf16le").toString("base64");
  try {
    send(IPC.LOG, { stream: "raw", line: `이전 버전(${staleInstalls.map((e) => e.version).join(", ")}) 제거 — 화면이 어두워지며 관리자 확인 창이 뜹니다(안 보이면 작업 표시줄의 방패 아이콘). 끝나면 앱이 다시 열립니다.` });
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
    send(IPC.LOG, { stream: "raw", line });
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
function showWindow() {
  void detectStaleInstall();   // 5분 스로틀 — 정리 뒤 다시 열렸을 때 카드가 사라지게(강제 아님)
  if (win) { win.show(); win.focus(); return win; }
  // 지난번 자리·크기로 연다. 모니터를 뺐거나 해상도가 바뀌었으면 좌표를 버린다(window-bounds.mjs) —
  //  안 그러면 창이 보이지 않는 곳에 떠서 사용자에겐 "앱이 안 열린다" 로 보인다.
  const b = loadBounds();
  win = new BrowserWindow({
    ...b, ...frameOptions(process.platform, osTheme()), minWidth: 860, minHeight: 600, title: "라이블리", show: false,
    backgroundColor: osThemeBg(),   // #1683 — 첫 그림 전 흰 번쩍임 방지(마법사는 OS 설정을 따른다)
    autoHideMenuBar: true,   // frameless 에서 메뉴 막대가 남으면 그게 곧 '이상한 바' 다 — Alt 로는 나온다
    webPreferences: {
      preload: join(HERE, "..", "preload", "preload.cjs"),
      contextIsolation: true, nodeIntegration: false, sandbox: true,   // 렌더러는 신뢰하지 않는다
    },
  });
  win.once("ready-to-show", () => win.show());
  // 창을 닫아도 앱은 트레이에 남는다 — 노드 리모컨이 사라지면 안 된다.
  //  ⚠ 자리는 **숨기기 직전에** 저장한다. 'closed' 는 트레이 상주라 앱 종료 때까지 안 올 수도 있다.
  win.on("close", (e) => { saveBounds(); if (!quitting) { e.preventDefault(); hideWindow(win); } });
  // 업데이트 자동 적용은 '사람이 안 보고 있을 때'만 — 창을 숨기면 예약하고, 다시 보이면 취소한다.
  win.on("hide", () => scheduleAutoApply());
  win.on("show", () => { if (autoApplyTimer) { clearTimeout(autoApplyTimer); autoApplyTimer = null; } });
  win.on("closed", () => { win = null; });
  win.on("moved", saveBounds);
  win.on("resized", saveBounds);
  win.loadFile(join(HERE, "..", "renderer", "index.html"));
  return win;
}
const send = (ch, payload) => { try { win?.webContents.send(ch, payload); } catch { /* 창 없음 */ } };

// ── 웹 UI 창들에 밀기 (#1838) ───────────────────────────────────────────────
// 마법사(send)와 달리 창이 여럿이다 — 라이블리 화면 + 거기서 연 자식 창(터미널 새 창 등). **게이트웨이 출처를
//  실은 창에만** 보낸다: 창이 잠깐 다른 사이트(IdP·외부 문서)를 싣고 있을 수 있고, 그 페이지에 우리 신호를 줄
//  이유가 없다. 창 목록을 따로 들고 다니지 않는 이유 — 자식 창은 setWindowOpenHandler 가 만들어 우리가 참조를
//  못 받고, 들고 다니면 닫힌 창을 지우는 자리가 또 생긴다(그게 실제 누수의 흔한 자리다).
function sendWeb(ch, payload) {
  const origin = webOrigin(state.gatewayUrl);
  if (!origin) return;
  for (const w of BrowserWindow.getAllWindows()) {
    try {
      if (w.isDestroyed()) continue;
      const u = w.webContents.getURL();
      if (!u || new URL(u).origin !== origin) continue;
      w.webContents.send(ch, payload);
    } catch { /* 그 사이 사라진 창 — 다음 창으로 */ }
  }
}
/** 지금의 업데이트 상태(웹용). 트레이·마법사가 보는 것과 **같은 사실**을 세 값으로 줄인 것이다. */
const webUpdate = () => webUpdateState({ ready: !!updateReady, version: updateReady, busy: !!running });
/** 바뀌었을 때만 민다 — refreshState 는 30초 폴링·CLI 이벤트마다 돌지만 이 값은 거의 안 바뀐다. */
let webUpdateSent = "";
function pushWebUpdate() {
  const payload = webUpdate();
  const key = JSON.stringify(payload);
  if (key === webUpdateSent) return;
  webUpdateSent = key;
  sendWeb(IPC_WEB.UPDATE, payload);
}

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
async function enterFailed(err, browserUrl) {
  const msg = String((err && err.message) || err || "");
  //  싣기가 다른 싣기에 밀린 것(ERR_ABORTED, -3)은 실패가 아니다 — 뒤의 싣기가 이어 간다(did-fail-load 와 같은 규약).
  if (/ERR_ABORTED|\(-3\)/.test(msg)) return;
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

async function accountCookie(cloud) {
  const cookies = await session.defaultSession.cookies.get({ url: cloud, name: "lvly_sid" });
  const value = cookies.find((c) => c.name === "lvly_sid")?.value;
  if (!value) return null;
  try {
    const res = await fetch(`${cloud}/api/me`, { headers: { Cookie: `lvly_sid=${value}` }, signal: AbortSignal.timeout(10_000) });
    if (res.ok) return value;
    if (res.status !== 401) throw new Error("계정 서버에 연결하지 못했습니다.");
  } catch { throw new Error("계정 서버에 연결하지 못했습니다."); }
  return null;
}

async function enterWorkspaceInApp(workspaceId, hash = null) {
  entering++;
  try { return await enterWorkspaceNow(workspaceId, hash); } finally { entering--; }
}
async function enterWorkspaceNow(workspaceId, hash = null) {
  const cloud = cloudUrl();
  const sid = await accountCookie(cloud);
  if (!sid) {
    pendingWorkspace = { id: workspaceId, hash };
    selectedGatewayUrl = cloud;
    const opened = showApp();
    if (!opened.ok) throw new Error(opened.error || "계정 로그인 화면을 열지 못했습니다.");
    return;
  }
  pendingWorkspace = null;
  for (let attempt = 0; attempt < 31; attempt++) {
    const path = `${cloud}/api/workspaces/${encodeURIComponent(workspaceId)}/enter${hash ? `?to=${encodeURIComponent(hash)}` : ""}`;
    const res = await fetch(path, {
      headers: { Cookie: `lvly_sid=${sid}` }, signal: AbortSignal.timeout(15_000),
    });
    const result = await res.json().catch(() => ({}));
    if (res.status === 503 && (result.status === "waking" || result.status === "provisioning")) {
      await new Promise((resolve) => setTimeout(resolve, 4000));
      continue;
    }
    if (!res.ok || result.status !== "redirect") throw new Error(result.message || "접근 권한 또는 워크스페이스 상태를 확인해 주세요.");
    const target = workspaceExchange(result.url, webOrigin(cloud));
    if (!target) throw new Error("워크스페이스 입장 주소가 올바르지 않습니다.");
    const exchange = new URL(target.exchangeUrl);
    if (hash) { exchange.searchParams.set("to", hash); exchange.hash = hash; }
    if (!appWin || appWin.isDestroyed()) {
      const r = showApp();
      if (!r.ok) throw new Error(r.error || "앱 창을 열지 못했습니다.");
    }
    selectedGatewayUrl = target.gatewayUrl;
    lastGen = null;
    appLoaded = { url: target.uiUrl, token: null };
    await appWin.loadURL(exchange.href);
    resetNotifyBinding();
    appWin.show(); appWin.focus();
    return;
  }
  throw new Error("워크스페이스가 아직 준비되지 않았습니다. 잠시 뒤 다시 시도해 주세요.");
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
}

async function notifyConnection() {
  if (selectedGatewayUrl) {
    if (selectedGatewayUrl === cloudUrl()) return null;
    const cookies = await session.defaultSession.cookies.get({ url: selectedGatewayUrl, name: "lively_sess" });
    const sid = cookies.find((c) => c.name === "lively_sess")?.value;
    return sid ? { gw: selectedGatewayUrl, headers: { Cookie: `lively_sess=${sid}` } } : null;
  }
  const token = state.ready ? readTrim(join(LIVELY_DIR, "token")) : "";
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
    const res = await fetch(streamUrl(gw), {
      headers: { ...auth.headers, Accept: "text/event-stream" },
      signal: ctl.signal,
    });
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
//  창 열기 규칙(같은 출처=앱 안 새 창, 바깥=브라우저)·401 감지(토큰 거부→마법사) 셋뿐이다.
/** 사람이 '창 열기' 를 눌렀을 때 — 갖춰졌으면 라이블리 화면, 아니면 마법사(할 일이 있다). */
//  ★ 준비 전이면 **마법사의 시작 카드**다(#5520). #5430 이 여기서 곧장 클라우드 계정 로그인 화면을 띄웠더니
//   시작 카드의 «회사에 직접 설치했어요 — 주소 입력» 갈래가 화면에서 사라져 셀프호스팅 사용자가 로그인할 길이 없어졌다.
//   시작 카드의 [라이블리 클라우드로 로그인]은 설치 흐름(setup-cloud → onboardCloud)이다(#5650) — 두 갈래를 나란히 둔다.
function showMain() {
  if (state.ready || state.webOnly) return showApp().ok ? appWin : showWindow();
  return showWindow();
}
function showApp() {
  // #5965 — 앱에서 방금 승인한 워크스페이스가 있으면 계정 홈이 아니라 그리로 들어간다.
  //  · 이 컴퓨터 설정을 마친 뒤에만(ready · webOnly) — 준비 · 설정 화면 도중의 호출(트레이 «열기» 등)이 마법사를 두고 가지 않게.
  //  · 입장이 도는 중(entering)의 호출은 아래로 흘려보낸다 — 입장(enterWorkspaceInApp)이 창을 만들려고 이 함수를 부르고,
  //    사람이 **다른** 워크스페이스를 고른 입장을 승인한 워크스페이스로 바꿔치지 않는다.
  if (afWorkspace && !entering && (state.ready || state.webOnly)) { void openLively(); return { ok: true }; }
  if (!state.ready && !state.webOnly && selectedGatewayUrl !== cloudUrl()) return { ok: false, error: "아직 설치·로그인이 끝나지 않았습니다." };
  const displayGateway = selectedGatewayUrl || state.gatewayUrl;
  const url = selectedGatewayUrl === cloudUrl() ? `${cloudUrl()}${state.accountLoggedIn ? "/home" : "/login"}` : webUiUrl(displayGateway);
  if (!url) return { ok: false, error: "게이트웨이 주소가 없습니다." };
  const token = selectedGatewayUrl ? null : readTrim(join(LIVELY_DIR, "token"));
  if (token) watchTokenRejection(state.gatewayUrl);
  if (!appWin || appWin.isDestroyed()) {
    const b = loadAppBounds();
    appWin = new BrowserWindow({
      ...b, ...frameOptions(process.platform, osTheme()), minWidth: APP_WINDOW_MIN.width, minHeight: APP_WINDOW_MIN.height, title: "라이블리", show: false,
      backgroundColor: loadWebBg(),   // #1683 — 지난번 웹 화면의 실제 배경색(테마 선택 반영)으로 시작한다
      autoHideMenuBar: true,   // Windows·Linux: 메뉴 막대를 숨긴다(Alt 로 나온다) — 웹 화면 위에 File/Edit 줄이 얹히면 웹이 아니다
      webPreferences: {
        preload: WEB_PRELOAD,
        contextIsolation: true, nodeIntegration: false, sandbox: true,   // 원격 페이지다 — 마법사보다 더 믿지 않는다
        // 브라우저 서피스(#1829) — 웹 UI 가 `<webview>` 로 남의 사이트를 앱 안에 띄울 수 있게 한다(iframe 은 XFO 에 막힌다).
        //  ⚠ 켠다고 페이지가 마음대로 하는 게 아니다 — 붙는 순간 will-attach-webview 가 preload 를 떼고 node·격리·파티션을
        //   강제한다(browser-surface.mjs). 그 훅이 없으면 이 한 줄은 XSS→RCE 승격 통로가 된다.
        webviewTag: true,
      },
    });
    // 첫 그림이 준비되면 보인다. 게이트웨이가 느리면 1.5초 뒤엔 빈 창이라도 띄운다(아무것도 안 뜨면 "안 열린다" 로 보인다).
    const fallback = setTimeout(() => { if (appWin && !appWin.isDestroyed() && !appWin.isVisible()) appWin.show(); }, 1500);
    appWin.once("ready-to-show", () => { clearTimeout(fallback); if (appWin && !appWin.isDestroyed()) appWin.show(); });
    // 마법사 창과 같은 수명 규약 — 닫아도 앱은 트레이에 남는다(노드 리모컨이 사라지면 안 된다).
    //  ⌘W(기본 메뉴 Window ▸ Close)도 여기로 온다. 전체화면이면 풀고 숨긴다(#5791 — 안 풀면 까만 화면만 남았다).
    appWin.on("close", (e) => { saveAppBounds(); if (!quitting) { e.preventDefault(); hideWindow(appWin); } });
    appWin.on("hide", () => scheduleAutoApply());
    appWin.on("show", () => {
      if (autoApplyTimer) { clearTimeout(autoApplyTimer); autoApplyTimer = null; }
      void reloadIfStale();   // #1841 — 창은 닫아도 안 죽는다. 다시 보일 때 낡았으면 스스로 다시 싣는다.
    });
    appWin.on("closed", () => { appWin = null; appLoaded = { url: null, token: null }; hashNav.failed(); });
    appWin.on("moved", saveAppBounds);
    appWin.on("resized", saveAppBounds);
    // 못 실었으면(게이트웨이 다운·주소 오류·오프라인) 빈 창을 두지 않는다 — 마법사의 '라이블리 열기' 카드에 사유를 적고 거기서 다시 시도한다.
    //  -3(ERR_ABORTED)은 리다이렉트·중복 로드의 부수 신호라 오류가 아니다.
    appWin.webContents.on("did-fail-load", (_e, code, desc, failedUrl, isMainFrame) => {
      if (!isMainFrame || code === -3) return;
      hashNav.failed();   // 못 실은 창으로 가려던 알림 클릭은 버린다 — 나중에 성공한 로드가 그 옛 클릭으로 끌고 가지 않게(#3896)
      webError = `라이블리 화면을 열지 못했습니다 — ${desc || code} (${failedUrl || url})`;
      appLoaded = { url: null, token: null };
      send(IPC.LOG, { stream: "raw", line: webError });
      if (appWin && !appWin.isDestroyed()) hideWindow(appWin);
      showWindow(); void refreshState();
    });
    appWin.webContents.on("did-finish-load", () => {
      if (appWin && !appWin.isDestroyed()) hashNav.loaded(appWin.webContents);   // 싣는 도중 누른 알림 — 다 실린 지금 그 화면으로(#3896)
      if (webError) { webError = null; void refreshState(); }
    });
    // #4054 — did-finish-load 시점엔 isLoadingMainFrame() 이 **아직 참**이다(실측 43.3.0: finish 에서 참 → 곧이은 did-stop-loading 에서 거짓).
    //  그 틈에 누른 클릭은 대기로 가는데 그 대기를 풀 did-finish-load 는 다시 오지 않는다 — 멈춘 순간에도 한 번 더 푼다(loaded 는 기다리는 것이 있을 때만 움직인다).
    //  실패한 로드는 did-fail-load 가 먼저 대기를 버리므로 여기서 엉뚱한 화면으로 가지 않는다.
    appWin.webContents.on("did-stop-loading", () => {
      if (appWin && !appWin.isDestroyed()) hashNav.loaded(appWin.webContents);
    });
    // 사람이 웹에서 **다른 워크스페이스로 옮겨 갔나**(#2215) — 웹뷰만 옮겨가고 이 PC 의 로컬(토큰·노드·MCP)은
    //  그대로라 조용히 어긋난다. 해시 라우팅이라 in-page 도 함께 듣는다(둘 다 같은 자리로 보낸다).
    appWin.webContents.on("did-navigate", (_e, navUrl) => {
      void offerWorkspaceRebind(navUrl);
      if (!pendingWorkspace || !accountHomeNavigation(navUrl, webOrigin(cloudUrl()))) return;
      const next = pendingWorkspace;
      pendingWorkspace = null;
      void enterWorkspaceInApp(next.id, next.hash).catch((err) => {
        void dialog.showMessageBox({ type: "error", message: "워크스페이스를 열지 못했습니다.", detail: String(err?.message || err) });
      });
    });
    appWin.webContents.on("did-navigate-in-page", (_e, navUrl, isMainFrame) => {
      if (isMainFrame) void offerWorkspaceRebind(navUrl);
    });
  }
  // 주소나 토큰이 바뀌었으면(다른 게이트웨이·다시 로그인) 다시 싣는다 — preload 가 문서 시작 때 새 토큰을 넣는다.
  //  ⚠ loadURL 의 거절을 받아 둔다 — 안 받으면 게이트웨이가 꺼져 있을 때 unhandled rejection 이 uncaughtException 으로 올라가
  //   오류 대화상자가 뜬다. 실패의 처리는 위 did-fail-load 한 곳이 한다(마법사 카드에 사유 + 다시 시도).
  if (appLoaded.url !== url || appLoaded.token !== token) { appLoaded = { url, token }; appWin.loadURL(url).catch(() => { /* did-fail-load 가 처리 */ }); }
  appWin.show(); appWin.focus();
  return { ok: true };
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
function saveAppBounds() {
  try {
    if (!appWin || appWin.isDestroyed() || appWin.isMinimized() || appWin.isFullScreen()) return;
    const b = pickBounds(appWin.getNormalBounds ? appWin.getNormalBounds() : appWin.getBounds());
    if (!b) return;
    mkdirSync(LIVELY_DIR, { recursive: true });
    writeFileSync(APP_BOUNDS_FILE, JSON.stringify(b));
  } catch { /* 저장 실패는 치명이 아니다 */ }
}
/**
 * 게이트웨이가 우리 토큰을 거부하면(회수·만료 — `/api/ui/*` 401) 마법사로 돌아가 다시 로그인하게 한다.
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
    // ⚠ 401 을 그대로 믿지 않는다(#1541 실측: 원준님 맥 — 유효한 토큰인데 어떤 웹 요청 하나의 401 로 '만료' 오판
    //  → 재로그인은 CLI 가 "이미 로그인됨"으로 즉시 끝나 파일이 안 바뀌고 → 오판 플래그가 영영 안 풀리는 루프).
    //  onHeadersReceived 는 그 요청이 bearer 를 실었는지도 모른다(무인증 요청의 401 일 수 있다). 그래서 감지는
    //  후보일 뿐이고, **메인이 파일 토큰으로 /api/ui/me 를 직접 쳐서** 진짜 거부일 때만 마법사로 보낸다.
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
    send(IPC.LOG, { stream: "raw", line: "게이트웨이가 로그인 토큰을 거부했습니다(만료 또는 회수) — 다시 로그인이 필요합니다." });
    void refreshState();   // → ready=false → syncWindows 가 웹 창을 내리고 마법사를 띄운다
  } catch { /* 네트워크 실패 = 판정 불가 — 거짓 '만료'가 판정 불가보다 나쁘다. 다음 401 에서 다시 검증한다. */ }
  finally { verifyingToken = false; }
}
// 브라우저 서피스(#1829)의 세션 — 남의 사이트 전용 저장소. 한 번만 채비한다(파티션이 하나라 세션도 하나).
//  ① UA 에서 임베디드 표식을 뗀다(보험 — 실측상 지금 막히는 건 없다) ② 권한은 전부 거부(카메라·마이크·위치…).
//  ⚠ app ready 전에 부르면 안 된다(session.fromPartition 이 죽는다) — 그래서 부착 훅에서 지연 생성한다.
let surfaceSessionReady = false;
function browserSurfaceSession() {
  const s = session.fromPartition(BROWSER_SURFACE_PARTITION);
  if (!surfaceSessionReady) {
    surfaceSessionReady = true;
    // UA 는 스톡 Electron UA 그대로 둔다(고쳐 쓰지 않는다) — #5023. UA 문자열을 재작성하면 Cloudflare Turnstile 이
    //  600010 으로 막는다(UA 와 클라이언트 힌트가 어긋나 위장으로 읽힘). 상세·근거는 browser-surface.mjs 「UA」 머리말.
    // 요구를 조용히 삼키지 않고 거부한다. 사람이 허용하는 흐름이 생기면 surfacePermissionAllowed 를 그때 넓힌다.
    try { s.setPermissionRequestHandler((_wc, permission, cb) => cb(surfacePermissionAllowed(permission))); } catch { /* 비치명 */ }
    try { s.setPermissionCheckHandler((_wc, permission) => surfacePermissionAllowed(permission)); } catch { /* 비치명 */ }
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
      send(IPC.LOG, { stream: "raw", line: `확장 '${ext.name}' 의 차단 규칙을 켜지 못했습니다 — ${e && e.message ? e.message : e}` });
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
    if (stats.dropped) send(IPC.LOG, { stream: "raw", line: `확장 압축에서 안전하지 않은 경로 ${stats.dropped}건을 버렸습니다.` });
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
    catch (e) { send(IPC.LOG, { stream: "raw", line: `확장 '${it.name || it.id}' 을 불러오지 못했습니다 — ${e && e.message ? e.message : e}` }); }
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

// 웹이 새 창을 열려 할 때(`window.open`·`target=_blank`)와 최상위 이동 — **두 규칙이 산다**:
//  · 웹 UI(우리 페이지·자식 창): web-shell.openTargetFor — 같은 출처는 앱 안의 새 창으로(토큰이 같은 localStorage 라
//    그대로 로그인 상태), 바깥은 시스템 브라우저로, 그 외(javascript: 등)는 열지 않는다. 자식 창에도 같은 preload·격리를 준다.
//  · 브라우저 서피스 게스트(#1829)와 그 팝업 창(#5025): browser-surface.surfaceNavTarget — **정반대다**(남의 사이트를 보는 게 목적).
//  그래서 서피스를 **먼저** 가르고 빠져나간다. 순서가 뒤집히면 서피스가 죽는다(browser-surface.test.mjs F1).
app.on("web-contents-created", (_e, wc) => {
  // ── 우클릭 메뉴(#1870) — 모든 webContents 공통(웹 UI·자식 창·서피스 게스트). 앱은 브라우저와 달리
  //  기본 우클릭 메뉴가 없어 링크 주소를 복사할 길이 없었다. 항목 판정은 context-menu.mjs(순수 모델)가 한다.
  wc.on("context-menu", (_ev, params) => {
    const model = contextMenuModel(params);
    if (!model.length) return;
    Menu.buildFromTemplate(model.map((m) => (m.type === "separator"
      ? { type: "separator" }
      : { label: m.label, click: () => runContextMenuAction(m.id, params, wc, clipboard) }))).popup();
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
      //  그 밖(target=_blank 링크 · Shift+클릭 · 기능 없는 window.open)은 시스템 브라우저로. 판정 표는 surfaceWindowOpenTarget.
      const t = surfaceWindowOpenTarget({ url, disposition, features, openPopups: surfacePopups.size });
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
        width: 1100, height: 760, autoHideMenuBar: true, title: "라이블리",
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
  if (running) return;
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
  if (running) return { ok: false, error: "이미 실행 중인 작업이 있습니다." };
  // 내부 작업(#5650 applySetup)은 렌더러의 RUN 으로는 못 온다 — IPC.RUN 핸들러는 internal 을 넘기지 않는다.
  if (!RUN_KINDS.includes(kind) && !(internal && INTERNAL_KINDS.includes(kind))) return { ok: false, error: `알 수 없는 작업: ${kind}` };
  const cli = state.cliPath || locateCli(existsSync);
  if (!cli) return { ok: false, error: cliMissingHelp(state.gatewayUrl) };
  let args;
  try { args = argvFor(kind, opts); } catch (e) { return { ok: false, error: e.message }; }

  if (!internal) lastRun = { kind, opts: opts || {} };   // '다시 시도' 가 쓸 값 — 렌더러가 argv 를 다시 만들지 않게 메인이 기억한다
  state = { ...state, busy: true }; renderTray(); send(IPC.STATE, state);
  // ★ 비운 것을 **화면에도 알린다** — 렌더러가 «새 실행» 을 알아야 지난 실행에서 답한 질문 id 기억을 비운다.
  //  안 보내면 그 기억이 창이 살아 있는 내내 남아, 같은 id 로 오는 다음 실행의 질문 카드를 숨긴다(renderer answeredPrompts).
  progress = null; send(IPC.PROGRESS, progress);
  running = { kind, handle: null };
  pushWebUpdate();   // '작업 중' 은 웹의 [다시 시작하여 반영하기] 도 잠근다 — 눌러 놓고 거절당하지 않게(#1838)
  const r = await runCli({
    cli, launch: launchSpecFor(cli, args),
    env: { ...process.env, ...env },
    onHandle: (h) => { if (running) running.handle = h; },
    onEvent: (e) => { progress = reduceProgress(progress, e); send(IPC.PROGRESS, progress); if (onStep && e?.t === "step") onStep(e); },
    onStderr: (line) => send(IPC.LOG, { stream: "stderr", line }),
    // 프롬프트는 **사람에게** 넘긴다. 창이 없으면 띄운다 — 답할 사람이 없으면 CLI 가 매달린다.
    onPrompt: (p) => askUser(p),
  });
  running = null;
  scheduleAutoApply();   // 작업 중엔 미뤄 둔 업데이트 적용을 다시 판정한다
  // 재로그인(setup·login)이 성공했으면 '거부된 토큰' 판정을 푼다 — CLI 는 기존 토큰이 **먹히면** 재발급 없이
  //  "이미 로그인됨"으로 끝내므로(파일 불변), 파일 비교만으로는 오판이 영영 안 풀린다(#1541 원준님 맥 루프).
  if (r.ok && (kind === "setup" || kind === "login" || kind === "login-token")) rejectedToken = null;
  state = { ...state, busy: false };
  await refreshState({ deep: true });          // 방금 바꾼 상태를 **실측으로** 되읽는다(추측으로 그리지 않는다)
  renderTray(); send(IPC.STATE, state);
  send(IPC.PROGRESS, progress);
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
  state = { ...state, busy: true }; renderTray(); send(IPC.STATE, state);
  progress = reduceProgress(null, { t: "start", cmd: "bootstrap" });
  progress = reduceProgress(progress, { t: "step", id: "bootstrap", label, status: "start", i: 1, n: 2 });
  send(IPC.PROGRESS, progress);
  send(IPC.LOG, { stream: "raw", line: `$ ${bootstrapPreview(src.url) || ""}` });   // 무엇을 실행하는지 숨기지 않는다
  const b = await runBootstrap({ gatewayUrl: src.url, onLine: (line) => send(IPC.LOG, { stream: "stderr", line }), timeoutMs: 15 * 60_000 });
  // ★ 종료코드가 아니라 **CLI 가 실제로 생겼는지**로 판정한다 — `curl | sh` 는 curl 이 404 를 받아도 0 으로 끝난다.
  const cli = locateCli(existsSync);
  // ★ 업그레이드였다면 **실제로 말이 통하게 됐는지 다시 잰다.** 파일이 있다는 것만으로 넘어가면,
  //  부트스트랩이 옛 키트를 그대로 남긴 경우(주소 오타로 404 등) 똑같은 침묵이 한 번 더 반복된다.
  if (cli && existing) { state = { ...state, cliOutdated: undefined, cliBroken: null }; await refreshNodeStatus(cli); }
  const stillBad = !cli || (existing && (state.cliOutdated || state.cliBroken));
  if (stillBad) {
    progress = reduceProgress(progress, { t: "step", id: "bootstrap", label, status: "fail", i: 1, n: 2 });
    progress = reduceProgress(progress, { t: "end", ok: false, code: 1 });
    state = { ...state, busy: false }; renderTray(); send(IPC.STATE, state); send(IPC.PROGRESS, progress);
    // CLI 가 아예 안 생겼으면(윈도우) 손으로 하는 한 줄을 붙인다 — 회사 정책·사내 프록시에 막힌 PC 의 출구다(bootstrap.mjs 머리 주석).
    const note = b.error || bootstrapFailNote(src, cli);
    const manual = cli ? null : bootstrapManualHint(src.url);
    return { ok: false, error: manual ? `${note}\n${manual}` : note };
  }
  progress = reduceProgress(progress, { t: "step", id: "bootstrap", label, status: "done", i: 1, n: 2 });
  send(IPC.PROGRESS, progress);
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
      + "회사에 직접 설치한 라이블리라면 아래 «회사에 직접 설치했어요» 에 그 주소를 넣으세요.";
  }
  // ★ 여기서 "주소가 맞는지 확인하세요" 로 끝내면 사람은 **맞는 주소를 어디서 보는지**를 모른다(#2044).
  //  매니지드에서 가장 흔한 원인이 그것이라(로그인 주소를 넣음) 다음 행동을 같이 준다.
  return `이 주소에서 라이블리 CLI 를 받지 못했습니다: ${src.url}\n`
    + "라이블리 클라우드라면 app.lvly.io 홈의 «데스크톱 앱·CLI 로 연결» 에 있는 워크스페이스 주소를, "
    + "회사에 직접 설치했다면 관리자에게 받은 주소를 넣으세요.";
}

/**
 * 온보딩 (#1541 T3) — 주소 입력 한 번으로 **끝까지** 간다: (없으면) CLI 부트스트랩 → `lively setup`.
 *
 * `setup` 은 CLI 안에서 로그인 + 설치를 순서대로 한다. 앱이 login·install 을 따로 부르지 않는 이유가 그거다 —
 *  그 순서·조건(이미 로그인돼 있으면 설치만 등)은 CLI 가 이미 알고 있고, 앱이 다시 판단하면 규약이 둘로 갈린다.
 */
async function onboard(url) {
  if (running) return { ok: false, error: "이미 실행 중인 작업이 있습니다." };
  // 입력 해석 + 진행을 막아야 하는 사유(라이블리 클라우드 로그인 주소를 넣은 경우 등)를 **먼저** 본다 —
  //  그냥 진행하면 부트스트랩이 404 를 받고 "CLI 설치가 끝났는데 실행파일이 없습니다" 라는 엉뚱한 진단이 남는다(#2044).
  const advice = gatewayAdvice(url);
  if (advice.error) return { ok: false, error: advice.error };
  try { argvFor("login", { gateway: advice.url }); } catch (e) { return { ok: false, error: e.message }; }  // 형식 검사(한 자)
  const gw = advice.url;
  // 셀프호스팅 갈래를 골랐다 — 앞서 클라우드 갈래를 눌러 봤어도 앱 창은 이 게이트웨이를 싣는다(#5520).
  //  안 지우면 설치를 마친 뒤 '라이블리 열기' 가 이 회사 주소가 아니라 클라우드 로그인 화면을 연다.
  //  (클라우드 계정에 이미 로그인돼 있으면 refreshState 가 종전대로 계정 화면을 다시 고른다.)
  if (selectedGatewayUrl === cloudUrl() && !state.accountLoggedIn) selectedGatewayUrl = null;

  const c = await ensureCli({ url: gw, cloud: false });
  if (!c.ok) return c;
  // 로그인 + 키트 설치는 CLI 의 setup 이 통째로 한다(순서·조건은 거기가 정본).
  const r = await start("setup", { gateway: gw });
  if (!r.ok) return r;
  // 설치의 끝은 노드까지(web-shell.nextAfterSetup) — start() 끝의 deep refresh 가 nodeRunning 을 실측으로
  //  되읽은 뒤라 이 판정은 현재 상태 기준이다. 노드 시작이 실패하면 그 실패를 흐름의 결과로 돌려준다 —
  //  진행 UI 가 실패(예: tmux 안내)를 보여주고 '다시 시도'는 node-start 를 재시도한다(lastRun).
  if (nextAfterSetup(state)) return start("node-start", {});
  return r;
}

/**
 * 클라우드 시작 (#2044 의 나머지 반쪽 — #3968) — **주소를 묻지 않는 경로도 CLI 가 없는 PC 에서 시작돼야 한다.**
 *
 * ★ 종전엔 이 버튼이 곧장 `start("setup-cloud")` 로 갔고, 거기 CLI 가드가
 *   «라이블리 CLI 를 찾지 못했습니다. 먼저 게이트웨이 주소를 입력하면 앱이 설치를 진행합니다.»
 *  로 튕겼다. 그 문장은 이 버튼을 누른 사람에게 **알 수 없는 주소를 물어보는 것**이라, #2044 §0 이 없앤
 *  닭-달걀(주소를 보려면 로그인해야 하고, 로그인하려면 주소가 필요하다)이 그대로 돌아온다.
 *  매니지드 신규 설치는 **언제나 CLI 가 없는 PC** 라 이 경로는 첫 사용자에게 사실상 늘 막혀 있었다.
 *
 * ★ 설치의 끝은 주소 경로와 **같아야 한다**(노드까지) — 같은 앱에서 어떻게 시작했느냐로 결과가 갈리면 안 된다.
 */
async function onboardCloud(opts) {
  if (running) return { ok: false, error: "이미 실행 중인 작업이 있습니다." };
  let url;
  try { url = cloudUrl(); } catch (e) { return { ok: false, error: e.message }; }   // 개발용 덮어쓰기(env)의 형식 오류
  const c = await ensureCli({ url, cloud: true });
  if (!c.ok) return c;
  const r = await start("setup-cloud", opts || {});
  if (!r.ok) return r;
  return nextAfterSetup(state) ? start("node-start", {}) : r;
}

/** prompt → 렌더러로 넘기고 답을 기다린다. device-code 는 통지형이라 답하지 않는다(undefined). */
function askUser(p) {
  if (p.kind === "device-code") {
    showWindow();
    if (p.verification_uri_complete || p.verification_uri) shell.openExternal(p.verification_uri_complete || p.verification_uri);
    return undefined;
  }
  showWindow();
  return new Promise((resolve) => { pendingPrompts.set(p.id, resolve); });
}

// ── 새 시작 흐름(#5650) ─────────────────────────────────────────────────────
//  ① 로그인(앱이 직접, 아무것도 안 깐다) → ② «이 컴퓨터 설정»(고른 것만) → ③ 설정 중 → ④ 완료 / 일부 실패.
//  종전 흐름(onboard·onboardCloud — CLI 가 로그인과 설치를 한꺼번에)은 브라우저 로그인을 모르는 구 게이트웨이와
//  «고쳐야 할 때»(구 CLI·토큰 거부) 화면이 계속 쓴다.
const tildePath = (p) => { const h = homedir(); return p && p.startsWith(h) ? "~" + p.slice(h.length) : p; };
const hostOf = (u) => { try { return new URL(u).host; } catch { return u || ""; } };
function detectNow() { return detectHarnesses({ exists: existsSync, env: process.env, home: homedir() }); }

/** 렌더러로 보낼 화면 상태 — **토큰은 절대 싣지 않는다.** */
function setupPayload() {
  return {
    ...setupView,
    account: login ? { email: login.email, name: login.name, workspace: login.workspace, gateway: login.gateway } : null,
    found: detectNow(),
    workRoot: tildePath(workRoot),
    platform: process.platform,
  };
}
function setView(patch) {
  setupView = { ...setupView, ...patch };
  send(IPC.SETUP, setupPayload());
}
function markRow(id, status, extra) {
  const rows = (setupView.rows || []).map((r) => (r.id === id ? { ...r, status, ...(extra || {}) } : r));
  setView({ rows });
}

async function loginStart({ mode, url } = {}) {
  if (running || loginAbort) return { ok: false, error: "이미 진행 중인 작업이 있습니다." };
  const cloud = mode !== "gateway";
  let base;
  if (cloud) {
    // #5965 — 클라우드 로그인은 이 앱 안에서 한다(브라우저의 기기 코드 승인 없이). 앱 창구를 모르는 옛 계정 서버만 아래 종전 흐름으로.
    const af = await afRun("to-login");
    if (!af.unsupported) return af;
    try { base = cloudUrl(); } catch (e) { return { ok: false, error: e.message }; }
  } else {
    const advice = gatewayAdvice(url);
    if (advice.error) return { ok: false, error: advice.error };
    try { argvFor("login", { gateway: advice.url }); } catch (e) { return { ok: false, error: e.message }; }
    base = advice.url;
  }
  const s0 = await deviceStart({ base, label: deviceLabel(hostname()), fetchImpl: fetch, randomBytes, createHash });
  if (!s0.ok) {
    // 브라우저 로그인을 모르는 구 게이트웨이 — 종전 흐름(CLI 가 로그인과 설치를 한꺼번에)으로 간다.
    if (s0.unsupported && !cloud) { setView({ screen: null }); return onboard(base); }
    return { ok: false, error: s0.error };
  }
  loginUrl = s0.start.verification_uri_complete || s0.start.verification_uri || null;
  setView({ screen: "wait", code: s0.start.user_code || "", cloud, error: null });
  showWindow();
  if (loginUrl) shell.openExternal(loginUrl);
  const ctl = new AbortController();
  loginAbort = ctl;
  const r = await devicePoll({ base, start: s0.start, verifier: s0.verifier, fetchImpl: fetch,
    // 취소하면 기다리던 간격을 끊고 바로 돌아온다(안 끊으면 [취소] 뒤 몇 초 동안 화면이 그대로다).
    sleep: (ms) => new Promise((res) => { const tm = setTimeout(res, ms); ctl.signal.addEventListener("abort", () => { clearTimeout(tm); res(); }, { once: true }); }),
    signal: ctl.signal });
  loginAbort = null; loginUrl = null;
  const back = cloud ? "start" : "server";
  if (!r.ok) { setView({ screen: back, error: r.cancelled ? null : r.error }); return { ok: false, error: r.error }; }
  const gw = normGateway(cloud ? r.gateway : base);
  if (!gw) { setView({ screen: back, error: "로그인은 됐지만 워크스페이스 주소를 받지 못했습니다. 다시 시도하세요." }); return { ok: false }; }
  const prof = await fetchProfile({ gateway: gw, token: r.token, fetchImpl: fetch });
  if (!prof.ok && prof.rejected) { setView({ screen: back, error: prof.error }); return { ok: false, error: prof.error }; }
  login = { cloud, gateway: gw, token: r.token, email: prof.email || null, name: prof.name || null, workspace: r.workspace || hostOf(gw) };
  setView({ screen: "setup", error: null, rows: null });
  showWindow();
  return { ok: true };
}

/** 고른 것을 설치한다. 각 항목의 결과를 줄마다 보여 주고, 한 항목이 실패해도 나머지는 계속한다(명령어 설치 실패만 멈춘다). */
async function applySetup(sel = {}) {
  if (!login) return { ok: false, error: "먼저 로그인하세요." };
  if (running) return { ok: false, error: "이미 진행 중인 작업이 있습니다." };
  let list;
  try { list = harnessList(sel.harnesses); } catch (e) { return { ok: false, error: e.message }; }
  if (!list.length) return { ok: false, error: "연결할 AI 도구를 하나 이상 고르세요." };
  const want = { harnesses: list, workRoot: !!sel.workRoot, node: !!sel.node };
  lastSetup = want;
  const before = detectNow();
  const label = (h) => HARNESS_LABEL[h] || h;
  const rows = [
    { id: "cli", label: "라이블리 명령어 설치", status: "wait" },
    ...list.filter((h) => !before.includes(h)).map((h) => ({ id: `install:${h}`, label: `${label(h)} 설치`, status: "wait", harness: h })),
    { id: "connect", label: `AI 도구 연결 · ${list.map(label).join(", ")}`, status: "wait" },
    ...(want.workRoot ? [{ id: "workroot", label: `작업 폴더 등록 · ${tildePath(workRoot)}`, status: "wait" }] : []),
    ...(want.node ? [{ id: "node", label: "웹에서 이 컴퓨터 쓰기 켜기", status: "wait" }] : []),
  ];
  setView({ screen: "running", rows, error: null, startedAt: Date.now() });
  const finish = () => {
    const failed = (setupView.rows || []).filter((r) => r.status === "fail");
    if (!failed.length) { try { rmSync(WEB_ONLY_FILE, { force: true }); } catch { /* 없음 */ } forgetAppFirstMark(); }
    setView({ screen: failed.length ? "partial" : "done", installed: list.filter((h) => detectNow().includes(h)).map(label) });
    void refreshState({ deep: true });
    showWindow();
    return { ok: !failed.length };
  };

  // ① 명령어 — 클라우드는 클라우드에서, 회사 서버는 그 서버에서 받는다(ensureCli 머리말).
  markRow("cli", "run");
  let c;
  try { c = await ensureCli({ url: login.cloud ? cloudUrl() : login.gateway, cloud: login.cloud }); } catch (e) { c = { ok: false, error: e.message }; }
  if (!c.ok) { markRow("cli", "fail", { reason: c.error }); return finish(); }
  // 로그인 정보를 이 PC 에 저장한다 — 토큰은 argv 가 아니라 env 로(ipc-contract login-token 주석).
  const lr = await start("login-token", { gateway: login.gateway }, { internal: true, env: { LIVELY_TOKEN: login.token } });
  if (!lr.ok) { markRow("cli", "fail", { reason: lr.error || "로그인 정보를 저장하지 못했습니다." }); return finish(); }
  markRow("cli", "done");

  // ② AI 도구 설치·연결 — 여러 개를 한 번에(새 CLI). 구 CLI 면 첫 도구만 종전 명령으로.
  markRow("connect", "run");
  const multi = (state.cliCaps || []).includes("install-multi");
  const onStep = (e) => {
    const m = /^harness-install:(.+)$/.exec(String(e.id || ""));
    if (!m) return;
    const st = e.status === "start" ? "run" : e.status === "done" ? "done" : e.status === "fail" ? "fail" : null;
    if (st) markRow(`install:${m[1]}`, st, st === "fail" ? { reason: e.reason || e.extra?.reason || null, docs: e.docs || e.extra?.docs || null } : undefined);
  };
  const ir = multi
    ? await start("install-multi", { harnesses: list }, { internal: true, onStep })
    : await start("install", { harness: list[0] });
  const after = detectNow();
  for (const r of setupView.rows || []) {
    if (!r.id.startsWith("install:") || r.status === "fail") continue;
    if (!after.includes(r.harness)) markRow(r.id, "fail", { reason: r.reason || "설치를 마쳤지만 실행 파일을 찾지 못했습니다." });
    else markRow(r.id, "done");
  }
  if (ir.ok) markRow("connect", "done");
  else markRow("connect", "fail", { reason: ir.error || "AI 도구를 연결하지 못했습니다." });

  // ③ 작업 폴더
  if (want.workRoot) {
    markRow("workroot", "run");
    try { mkdirSync(workRoot, { recursive: true }); } catch { /* CLI 가 사유를 말한다 */ }
    const wr = (state.cliCaps || []).includes("work-root-add")
      ? await start("work-root-add", { path: workRoot }, { internal: true })
      : { ok: false, error: "이 라이블리 명령어 버전은 작업 폴더 등록을 지원하지 않습니다." };
    markRow("workroot", wr.ok ? "done" : "fail", wr.ok ? undefined : { reason: wr.error || "작업 폴더를 등록하지 못했습니다." });
  }

  // ④ 웹에서 이 컴퓨터 쓰기(노드)
  if (want.node) {
    markRow("node", "run");
    if (!nextAfterSetup(state)) markRow("node", "done");
    else {
      const nr = await start("node-start", {});
      markRow("node", nr.ok ? "done" : "fail", nr.ok ? undefined : { reason: nr.error || "켜지 못했습니다." });
    }
  }
  return finish();
}

/** 실패한 항목만 다시 — 고른 것 중 실패한 도구·폴더·노드만 다시 돈다(나머지는 그대로 둔다). */
async function retrySetup() {
  if (!lastSetup) return { ok: false, error: "다시 시도할 설정이 없습니다." };
  const rows = setupView.rows || [];
  const failed = new Set(rows.filter((r) => r.status === "fail").map((r) => r.id));
  if (failed.has("cli") || failed.has("connect")) return applySetup(lastSetup);
  const tools = rows.filter((r) => failed.has(r.id) && r.harness).map((r) => r.harness);
  return applySetup({
    harnesses: tools.length ? tools : lastSetup.harnesses,
    workRoot: failed.has("workroot"),
    node: failed.has("node"),
  });
}

/** [건너뛰기] — 설치 없이 웹 화면만. 로그인 정보는 이 PC 에 저장한다(웹 창이 그 토큰으로 열린다). */
function skipSetup() {
  if (!login) return { ok: false, error: "먼저 로그인하세요." };
  try {
    mkdirSync(LIVELY_DIR, { recursive: true });
    writeFileSync(join(LIVELY_DIR, "token"), login.token + "\n", { mode: 0o600 });
    writeFileSync(join(LIVELY_DIR, "gateway-url"), login.gateway + "\n");
    writeFileSync(WEB_ONLY_FILE, new Date().toISOString() + "\n");
  } catch (e) { return { ok: false, error: `로그인 정보를 저장하지 못했습니다. (${e.message})` }; }
  rejectedToken = null;
  forgetAppFirstMark();
  setView({ screen: null });
  return refreshState().then(async () => {
    const r = await openLively();
    if (r.ok && win && !win.isDestroyed()) hideWindow(win);
    return r;
  });
}

/** 웹 화면만 쓰던 사람이 설정 창을 다시 열면 — 저장된 로그인으로 «이 컴퓨터 설정» 을 다시 보여 준다. */
function resumeFromWebOnly() {
  if (login || !state.webOnly || state.ready) return;
  const tok = readTrim(join(LIVELY_DIR, "token")), gw = readTrim(join(LIVELY_DIR, "gateway-url"));
  if (!tok || !gw) return;
  login = { cloud: false, gateway: normGateway(gw), token: tok, email: null, name: null, workspace: hostOf(gw) };
  setupView = { screen: "setup" };
  void fetchProfile({ gateway: login.gateway, token: tok, fetchImpl: fetch }).then((p) => {
    if (p.ok && login) { login = { ...login, email: p.email, name: p.name }; send(IPC.SETUP, setupPayload()); }
  });
}

// ── 앱 첫 화면(#5965) — 배선 ─────────────────────────────────────────────────
function afFlowOf() {
  if (afFlow) return afFlow;
  afFlow = createAppFirstFlow({
    base: cloudUrl(), fetchImpl: fetch, randomBytes, createHash, deviceName: deviceLabel(hostname()),
    sleep: (ms) => new Promise((res) => setTimeout(res, ms)),
  });
  return afFlow;
}
/** 흐름의 결과를 화면에 — screen 이 있으면 그 화면으로, 없으면 지금 화면에 사유만. */
function afShow(r) {
  const af = afFlow ? afFlow.view() : null;
  if (r && r.screen) setView({ screen: r.screen, error: r.error || null, af, prep: null });
  else setView({ error: (r && r.error) || null, af });
}
/** 화면의 동작 하나 — 초대 확인 · 가입 · 로그인 · 승인 · 취소 …(app-first.mjs AF_OPS). */
async function afRun(op, args) {
  if (running || loginAbort || afPreparing || afApproving) return { ok: false, error: "이미 진행 중인 작업이 있습니다." };
  let flow;
  try { flow = afFlowOf(); } catch (e) { return { ok: false, error: e.message }; }
  const r = await flow.run(op, args);
  if (r.cancelled) return { ok: false, error: null };   // 도는 사이에 계정을 놓았다 — 그 결과로 화면을 바꾸지 않는다
  if (r.unsupported) {
    // 앱 창구를 모르는 옛 계정 서버 — 초대는 종전 웹 화면으로 넘긴다(로그인은 부른 쪽이 브라우저 로그인으로 넘어간다).
    if (op === "invite" && r.code) {
      void shell.openExternal(`${cloudUrl()}/invite/${r.code}`);
      setView({ screen: "start", error: "이 서버는 앱 안 가입을 지원하지 않아 브라우저에서 초대를 열었습니다.", af: flow.view() });
    }
    return { ok: false, unsupported: true, error: r.error || null };
  }
  if (r.busy) return { ok: false, error: r.error };
  afShow(r);
  if (r.screen && AF_OPS.includes(op)) showWindow();
  if (r.approved) void afAfterApprove();
  return { ok: !!r.ok, error: r.error || null };
}
function readAppFirstMark() { return parseMark(readTrim(APP_FIRST_FILE)); }
function writeAppFirstMark(ws) {
  try { mkdirSync(LIVELY_DIR, { recursive: true }); writeFileSync(APP_FIRST_FILE, JSON.stringify({ workspace_id: ws.id, name: ws.name || "", at: new Date().toISOString() }) + "\n"); }
  catch { /* 못 적으면 다시 켰을 때 이어 가지 못할 뿐이다 — 승인 자체는 서버에 남아 있다 */ }
}
function forgetAppFirstMark() { try { rmSync(APP_FIRST_FILE, { force: true }); } catch { /* 없음 */ } }
/** 이 앱의 계정 세션 쿠키를 지운다 — 다른 계정으로 바꾸거나 세션이 만료됐을 때. */
async function dropAccountSession() {
  try {
    const cloud = new URL(cloudUrl());
    for (const c of await session.defaultSession.cookies.get({ name: "lvly_sid" })) {
      const host = c.domain.replace(/^\./, "");
      if (host !== cloud.hostname && !host.endsWith(`.${cloud.hostname}`)) continue;
      await session.defaultSession.cookies.remove(`${c.secure ? "https" : "http"}://${host}${c.path || "/"}`, c.name);
    }
  } catch { /* 지울 것이 없다 */ }
  if (selectedGatewayUrl === cloudUrl()) selectedGatewayUrl = null;
}
/** 앱 첫 화면의 계정을 놓는다 — 세대를 올려, 기다리던 준비 · 승인 뒤처리가 돌아와도 앞 계정의 로그인을 되살리지 못하게 한다. */
function afDrop() { afEpoch++; afFlow?.clear(); afWorkspace = null; forgetAppFirstMark(); }
/** 승인으로 받은 앱 세션을 이 앱의 쿠키로 심는다 — 계정 서버 주소에만, httpOnly 로, 언제나 유한한 수명으로. 화면(렌더러)은 이 값을 못 본다. */
async function afPlantSession(ses) {
  const cloud = cloudUrl();
  await session.defaultSession.cookies.set({
    url: cloud, name: ses.name, value: ses.value, path: "/", httpOnly: true, secure: cloud.startsWith("https:"), sameSite: "lax",
    expirationDate: sessionCookieExpiry(ses.expiresIn, Date.now()),
  });
}
/**
 * ★ 승인이 끝났다 — 서버가 준 앱 세션을 이 앱의 쿠키로 심는다(그 세션이 있어야 새 멤버십의 워크스페이스가 열린다).
 *  이미 이 컴퓨터를 설정한 사람(새 팀에 합류)은 설정 화면 없이 그 팀을 열고, 처음인 사람은 준비 → «이 컴퓨터 설정» 으로 간다.
 *  ⚠ 기다리는 걸음마다 세대(afEpoch)를 본다 — 그 사이 «다른 계정» · 로그아웃이 있었으면 여기서 멈춘다(앞 계정을 되살리지 않는다).
 */
async function afAfterApprove() {
  const flow = afFlow, ses = flow && flow.session(), ws = flow && flow.workspace();
  if (!ses || !ws) return;
  const epoch = afEpoch;
  const prep = (p) => { if (epoch === afEpoch) setView({ screen: "prep", error: null, af: flow.view(), prep: { name: ws.name, ...p } }); };
  afApproving = true;
  try {
    prep({ status: "wait" });
    //  승인은 서버에서 이미 끝났다 — 워크스페이스를 먼저 잡아 둔다. 쿠키를 못 심어도 [다시 시도] 가 여기서부터 이어 간다.
    afWorkspace = { id: ws.id, name: ws.name };
    try { await afPlantSession(ses); }
    catch (e) { prep({ status: "failed", error: `로그인 정보를 이 앱에 저장하지 못했습니다. (${e?.message || e})` }); return; }
    if (epoch !== afEpoch) { await dropAccountSession(); return; }   // 심는 사이에 계정을 놓았다 — 방금 심은 것도 지운다
    await refreshState();
    if (epoch !== afEpoch) return;
    if (state.ready || state.webOnly) {
      const r = await openLively();
      if (epoch !== afEpoch) return;
      if (r.ok) { flow.clear(); setView({ screen: null, af: null, prep: null }); if (win && !win.isDestroyed()) hideWindow(win); }
      else prep({ status: "failed", error: r.error || "워크스페이스를 열지 못했습니다." });
      return;
    }
    writeAppFirstMark(ws);
  } finally { afApproving = false; }
  await afPrepare({});
}
/** 그 워크스페이스의 주소와 토큰을 받아 «이 컴퓨터 설정» 으로 — 새 공간이면 준비가 끝날 때까지 기다린다. */
async function afPrepare(o) {
  if (afPreparing || !afWorkspace) return { ok: false };
  let flow;
  try { flow = afFlowOf(); } catch (e) { return { ok: false, error: e.message }; }
  const epoch = afEpoch;
  const name = afWorkspace.name || "";
  const prep = (p) => { if (epoch === afEpoch) setView({ screen: "prep", error: null, af: flow.view(), prep: { name, ...p } }); };
  afPreparing = true;
  prep({ status: "wait" });
  showWindow();
  let g;
  try { g = await flow.grant({ ...o, cancelled: () => epoch !== afEpoch, onWait: (why) => prep({ status: why }) }); }
  catch (e) { g = { ok: false, reason: "network", error: String(e?.message || e) }; }
  finally { afPreparing = false; }
  //  기다리는 사이 계정을 놓았다(«다른 계정» · 로그아웃) — 받은 토큰을 버린다. 앞 계정의 로그인으로 «이 컴퓨터 설정» 에 가지 않는다.
  if (epoch !== afEpoch) return { ok: false };
  if (!g.ok) {
    if (g.reason === "session") {
      // 앱 세션이 죽었다 — 이어 갈 수 없다. 처음 화면에서 다시 로그인한다(승인한 팀은 서버에 남아 있다).
      afDrop(); await dropAccountSession();
      setView({ screen: "start", error: "로그인이 만료됐습니다. 다시 로그인해 주세요.", af: flow.view(), prep: null });
      void refreshState();
      return { ok: false, error: g.error };
    }
    if (o.resumed && g.reason === "workspace") {
      // 다시 켜서 이어 가려던 공간이 지금 이 앱의 계정 것이 아니다(계정이 바뀌었거나 그 팀에서 빠졌다) — 낡은 표식을 버리고 처음으로.
      //  [다시 시도] 만 있는 실패 화면에 세워 두면 나갈 길이 없다. 계정 세션은 그대로 둔다(그 계정은 멀쩡하다).
      forgetAppFirstMark(); afWorkspace = null; flow.clear();
      setView({ screen: "start", error: "이어 가려던 워크스페이스를 열 수 없습니다. 다시 로그인해 주세요.", af: flow.view(), prep: null });
      return { ok: false, error: g.error };
    }
    prep({ status: "failed", reason: g.reason, error: g.error });
    return { ok: false, error: g.error };
  }
  const prof = await fetchProfile({ gateway: g.gateway, token: g.token, fetchImpl: fetch });
  if (epoch !== afEpoch) return { ok: false };
  if (!prof.ok && prof.rejected) { prep({ status: "failed", error: prof.error }); return { ok: false, error: prof.error }; }
  const acc = flow.account();
  login = { cloud: true, gateway: g.gateway, token: g.token, email: prof.email || (acc && acc.email) || null, name: prof.name || (acc && acc.name) || null, workspace: g.workspace || hostOf(g.gateway) };
  setView({ screen: "setup", error: null, rows: null, af: null, prep: null });
  showWindow();
  return { ok: true };
}
/** 준비가 늦거나 실패했을 때의 [다시 시도] · 앱을 다시 켰을 때의 이어 가기 — 표가 없으면 이 앱의 계정 세션으로 받는다. */
async function afResumePrepare() {
  if (!afWorkspace) return { ok: false, error: "이어 갈 워크스페이스가 없습니다." };
  if (afPreparing || afApproving) return { ok: false, error: "이미 진행 중인 작업이 있습니다." };
  const epoch = afEpoch, ws = afWorkspace;
  const failed = (error) => {
    setView({ screen: "prep", error: null, af: afFlow ? afFlow.view() : null, prep: { name: ws.name || "", status: "failed", error } });
    return { ok: false, error };
  };
  //  방금 승인한 실행이면 그 세션을 (다시) 심는다 — 승인 직후 쿠키를 못 심었던 경우의 [다시 시도] 가 여기서 풀린다.
  const fresh = afFlow ? afFlow.session() : null;
  if (fresh) {
    try { await afPlantSession(fresh); }
    catch (e) { return epoch === afEpoch ? failed(`로그인 정보를 이 앱에 저장하지 못했습니다. (${e?.message || e})`) : { ok: false }; }
    if (epoch !== afEpoch) { await dropAccountSession(); return { ok: false }; }
    await refreshState();
    if (epoch !== afEpoch) return { ok: false };
  }
  if (state.ready || state.webOnly) {
    const r = await openLively();
    if (epoch !== afEpoch) return { ok: false };
    if (!r.ok) return failed(r.error || "워크스페이스를 열지 못했습니다.");
    afFlow?.clear(); setView({ screen: null, af: null, prep: null }); if (win && !win.isDestroyed()) hideWindow(win);
    return r;
  }
  if (fresh) { writeAppFirstMark(ws); return afPrepare({}); }
  let sid = null;
  try { sid = (await session.defaultSession.cookies.get({ url: cloudUrl(), name: "lvly_sid" })).find((c) => c.name === "lvly_sid")?.value || null; } catch { sid = null; }
  if (epoch !== afEpoch) return { ok: false };
  return afPrepare({ session: { name: "lvly_sid", value: sid }, workspaceId: ws.id, includeAdmin: false, resumed: true });
}
/** 앱을 다시 켰다 — 승인까지 마치고 이 컴퓨터 설정 전에 닫았으면 거기서 이어 간다(app-first.resumePlan). */
function resumeAppFirst() {
  if (afPreparing || afApproving) return;
  const mark = readAppFirstMark();
  //  표식은 있는데 이 앱에 계정 세션이 없다(로그아웃 · 만료) — 낡은 표식을 버린다. 다음에 로그인한 다른 계정이 앞사람의 공간을 이어 가지 않게.
  if (!afWorkspace && markIsStale({ mark, accountLoggedIn: !!state.accountLoggedIn })) { forgetAppFirstMark(); return; }
  const plan = resumePlan({ mark, accountLoggedIn: !!state.accountLoggedIn, ready: !!state.ready, webOnly: !!state.webOnly, hasLogin: !!login, screen: setupView.screen });
  if (!plan) return;
  afWorkspace = { id: plan.workspaceId, name: plan.name };
  void afResumePrepare();
}
/** 라이블리 화면을 연다 — 방금 앱에서 승인한 워크스페이스가 있으면 그리로 들어간다(계정 홈을 거치지 않는다). */
function openLively() {
  if (!afWorkspace) return Promise.resolve(showApp());
  if (afOpening) return afOpening;
  const ws = afWorkspace;
  afOpening = enterWorkspaceInApp(ws.id)
    .then(() => { if (afWorkspace === ws) afWorkspace = null; return { ok: true }; })
    .catch((e) => { const error = String(e?.message || e); webError = error; void refreshState(); return { ok: false, error }; })
    .finally(() => { afOpening = null; });
  return afOpening;
}
/** `lively://…` 을 받았다 — 초대는 확인 화면으로, 재설정은 새 비밀번호 화면으로, 열기는 그 워크스페이스(또는 앱만). */
async function routeDeepLink(link) {
  if (!link) return;
  if (!started) { pendingLink = link; return; }
  if (link.kind === "open") {
    if (link.ws && state.accountLoggedIn) {
      //  방금 승인한 바로 그 워크스페이스면 «라이블리 열기» 와 같은 길로(들어가면 승인 흔적을 놓는다). 다른 곳이면 그곳으로 —
      //   입장 중에는 showApp 이 승인한 워크스페이스로 가로채지 않는다(entering).
      if (afWorkspace && afWorkspace.id === link.ws && (state.ready || state.webOnly)) { await openLively(); return; }
      try { await enterWorkspaceInApp(link.ws); } catch (e) { void enterFailed(e, null); }
      return;
    }
    showMain();
    return;
  }
  showWindow();
  if (setupView.screen === "running") return;   // 설치 중에는 화면을 바꾸지 않는다
  if (link.kind === "invite") {
    const r = await afRun("invite", { invite: link.code });
    //  다른 일이 도는 중이라 못 열었다 — 조용히 삼키지 않는다. 지금 화면에 사유를 적는다(링크를 다시 누르면 된다).
    if (!r.ok && r.error && !r.unsupported && (running || loginAbort || afPreparing || afApproving)) setView({ error: `${r.error} 끝난 뒤 초대 링크를 다시 눌러 주세요.` });
    return;
  }
  if (running || loginAbort || afPreparing || afApproving) return;
  let flow;
  try { flow = afFlowOf(); } catch { return; }
  const r = flow.openReset(link.token);
  if (!r.busy) afShow(r);
}

async function pickFolder() {
  const r = await dialog.showOpenDialog(win && !win.isDestroyed() ? win : undefined, {
    title: "작업 폴더 고르기", defaultPath: workRoot, properties: ["openDirectory", "createDirectory"],
  });
  if (!r.canceled && r.filePaths?.[0]) workRoot = r.filePaths[0];
  send(IPC.SETUP, setupPayload());
  return { ok: true, workRoot: tildePath(workRoot) };
}

// ── IPC ─────────────────────────────────────────────────────────────────────
ipcMain.handle(IPC.GET_STATE, async () => { const st = await refreshState(); resumeFromWebOnly(); resumeAppFirst(); return { state: st, progress, setup: setupPayload() }; });
// 앱 첫 화면(#5965) — 동작 이름은 허용 목록만. 비밀번호는 여기를 지나 계정 서버로만 간다(기록하지 않는다).
ipcMain.handle(IPC.APP_FIRST, (_e, a) => {
  const op = String((a && a.op) || "");
  if (op === "retry-prep") return afResumePrepare();
  if (!AF_OPS.includes(op)) return { ok: false, error: "알 수 없는 동작입니다." };
  return afRun(op, a && a.args);
});
ipcMain.handle(IPC.LOGIN_START, (_e, a) => loginStart(a || {}));
ipcMain.handle(IPC.LOGIN_CANCEL, () => { loginAbort?.abort(); return { ok: true }; });
ipcMain.handle(IPC.LOGIN_REOPEN, () => { if (loginUrl) shell.openExternal(loginUrl); return { ok: !!loginUrl }; });
ipcMain.handle(IPC.LOGIN_RESET, () => {
  if (running) return { ok: false, error: "설정이 진행 중입니다." };
  loginAbort?.abort(); login = null; lastSetup = null;
  // #5965 — 앱에서 승인한 계정도 함께 놓는다(안 놓으면 «다른 계정» 을 골라도 앞 계정의 세션이 남는다).
  afDrop(); void dropAccountSession().then(() => refreshState());
  setView({ screen: "start", error: null, rows: null, af: null, prep: null });
  return { ok: true };
});
ipcMain.handle(IPC.REDETECT, () => { send(IPC.SETUP, setupPayload()); return { ok: true }; });
ipcMain.handle(IPC.PICK_FOLDER, () => pickFolder());
ipcMain.handle(IPC.APPLY_SETUP, (_e, sel) => (sel && sel.retry ? retrySetup() : applySetup(sel || {})));
ipcMain.handle(IPC.SKIP_SETUP, () => skipSetup());
ipcMain.handle(IPC.RUN, async (_e, { kind, opts }) => {
  // 클라우드 설치(#2044·#3968)는 **온보딩과 같은 흐름**이다: (없으면) CLI 부트스트랩 → setup → 노드까지.
  //  주소 경로(onboard)가 그렇게 하는데 이쪽만 안 하면, 같은 앱에서 어떻게 시작했느냐로 결과가 갈린다.
  if (kind === "setup-cloud") return onboardCloud(opts);
  return start(kind, opts || {});
});
ipcMain.handle(IPC.CANCEL, () => { running?.handle?.cancel(); return { ok: true }; });
ipcMain.handle(IPC.ANSWER, (_e, { id, value }) => {
  const r = pendingPrompts.get(id);
  if (!r) return { ok: false };
  pendingPrompts.delete(id); r(value);
  // ★ 답한 프롬프트는 진행 상태에서도 지운다. 안 지우면 다음 step 이벤트가 올 때 리듀서의 옛 prompt 로
  //  **카드가 다시 뜬다** — 사용자는 방금 누른 확인을 또 보게 되고, 어느 게 유효한지 알 수 없다
  //  (실측: 맥 풀 플로우에서 '예' 를 세 번 누르게 됐다).
  progress = progress ? { ...progress, prompt: null } : progress;
  send(IPC.PROGRESS, progress);
  return { ok: true };
});
ipcMain.handle(IPC.SET_GATEWAY, (_e, { url }) => onboard(url));
// 타이핑 중 되비추기(#2044) — 아무것도 실행하지 않는다(문자열 → 문자열). 정규화·판정의 정본은 여기다.
ipcMain.handle(IPC.GATEWAY_ADVICE, (_e, { url }) => gatewayAdvice(url));
// 다시 시도 — **렌더러가 무엇을 재시도할지 정하지 않는다.** 메인이 기억한 마지막 작업을 그대로 돌린다
//  (렌더러가 kind 를 보내면 '실패한 것'과 '보내고 싶은 것'이 갈라져 임의 작업 실행 통로가 된다).
ipcMain.handle(IPC.RETRY, () => {
  if (!lastRun) return { ok: false, error: "다시 시도할 작업이 없습니다." };
  if (!RETRYABLE_KINDS.includes(lastRun.kind)) return { ok: false, error: "이 작업은 자동으로 다시 시도하지 않습니다." };
  return start(lastRun.kind, lastRun.opts);
});
// 로그 꼬리 — id 는 화이트리스트(log-view.mjs). 경로를 렌더러가 정할 수 없다.
ipcMain.handle(IPC.READ_LOG, (_e, { id }) => {
  const p = resolveLogPath(join, LIVELY_DIR, id);
  if (!p) return { ok: false, error: "알 수 없는 로그입니다." };
  if (!existsSync(p)) return { ok: true, text: "", missing: true, path: p };
  try { return { ok: true, ...tailText(readFileSync(p, "utf8")), path: p }; }
  catch (e) { return { ok: false, error: String(e?.message || e) }; }
});
ipcMain.handle(IPC.CHECK_UPDATE, async () => { await checkUpdates(); return { ok: true, note: updateNote }; });
ipcMain.handle(IPC.APPLY_UPDATE, async () => applyUpdate());
ipcMain.handle(IPC.CLEANUP_STALE, async () => cleanupStaleInstall());
ipcMain.handle(IPC.OPEN_APP, () => showApp());
ipcMain.handle(IPC.SET_APP_AUTOLAUNCH, (_e, { on }) => { setAppAutoLaunch(!!on); return { ok: true, on: appAutoLaunchEnabled() }; });
// ── 웹 UI 창 채널(IPC_WEB) — 원격 페이지 쪽 다리. 보내는 프레임이 **게이트웨이 출처**일 때만 답한다(다른 사이트가 이 창에
//  실렸다면 토큰도, 로그아웃도 주지 않는다). preload/web.cjs 도 출처를 한 번 더 본다(양쪽 방어).
const fromGateway = (e) => { const o = webOrigin(selectedGatewayUrl || state.gatewayUrl); try { return !!o && new URL(e.senderFrame?.url || e.sender.getURL()).origin === o; } catch { return false; } };
ipcMain.on(IPC_WEB.BOOT, (e) => {
  const ok = fromGateway(e);
  // frameless 는 출처와 무관하다 — 이 창이 frameless 로 떠 있다는 사실이므로, 어떤 페이지가 실렸든 타이틀바는 있어야 창을 끈다.
  e.returnValue = {
    ...webBootPayload({ gatewayUrl: selectedGatewayUrl || state.gatewayUrl,
      token: ok && !selectedGatewayUrl ? readTrim(join(LIVELY_DIR, "token")) : null,
      appVersion: safeAppVersion(), platform: process.platform }),
    accountMode: !!selectedGatewayUrl,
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
    if (!box) return { outcome: "refused", reason: "이 컴퓨터 앞으로 잠긴 값이 없습니다 — [암호 관리] ▸ [연결된 컴퓨터]에서 이 컴퓨터가 연결돼 있는지 보세요." };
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
//  서버는 그 서명이 등록된 기기의 것일 때만 메타를 만든다(src/vault/local.ts). 칸은 출처(게이트웨이) · 사람(member)마다 따로다.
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
function openVaultSaveWindow(init, onSubmit) {
  return new Promise((resolve) => {
    const parent = vaultParent();
    const w = new BrowserWindow({
      //  내용 높이 기준(제목 줄 빼고) — 2단계 인증 키를 펼치면 더 길어지니 늘릴 수 있고, 넘치면 창 안에서 내려 본다.
      width: 480, height: 720, useContentSize: true, minWidth: 420, minHeight: 480, resizable: true, minimizable: false, maximizable: false, fullscreenable: false, show: false,
      title: init.mode === "edit" ? "암호 관리 — 로그인 보기 · 고치기" : init.autoMode === "update" ? "암호 관리 — 비밀번호 바꾸기" : "암호 관리 — 로그인 저장",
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
    const st = { win: w, init, saved: false, onSubmit, finish: (r) => { if (!settled) { settled = true; resolve(r); } } };
    vaultSave = st;
    w.once("ready-to-show", () => { w.show(); w.focus(); });
    w.on("closed", () => { if (vaultSave === st) vaultSave = null; st.finish({ outcome: "declined", reason: "사람이 저장하지 않고 창을 닫았습니다." }); });
    w.loadFile(join(HERE, "..", "renderer", "vault-save.html"));
  });
}
const fromSaveWin = (e) => !!vaultSave && !vaultSave.win.isDestroyed() && e.sender === vaultSave.win.webContents;
ipcMain.handle("lively-vault-save:init", (e) => {
  if (!fromSaveWin(e)) return null;
  const i = vaultSave.init;
  return { mode: i.mode, hosts: i.hosts, title: i.title, message: i.message || "", values: i.values || {}, ai_policy: i.ai_policy, label: i.label, from_tab: !!i.fromTab, auto: !!i.auto, auto_mode: i.auto ? (i.autoMode === "update" ? "update" : "new") : "", policy_label: POLICY_LABEL };
});
ipcMain.handle("lively-vault-save:submit", async (e, raw) => {
  if (!fromSaveWin(e)) return { ok: false, error: "허용되지 않은 창입니다." };
  const st = vaultSave;
  if (st.saved) return { ok: false, error: "이미 저장했습니다." };
  let input;
  try { input = normalizeSaveInput(raw); } catch (err) { return { ok: false, error: err instanceof LocalInputError ? err.message : "입력을 읽지 못했습니다." }; }
  let item;
  try { item = await st.onSubmit(input); } catch (err) { return { ok: false, error: String(err?.message || err) }; }
  st.saved = true;
  st.finish({ outcome: "saved", item });
  return { ok: true, where: whereText(thisComputerLabel(), item.title) };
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
  if (!VAULT_MEMBER_RE.test(who.member)) return { outcome: "refused", reason: "누구의 로그인인지 모릅니다 — 화면을 새로 고친 뒤 다시 하세요." };
  if (vaultSave) { try { vaultSave.win.focus(); } catch { /* noop */ } return { outcome: "refused", reason: "저장 창이 이미 열려 있습니다 — 그 창을 먼저 끝내 주세요." }; }
  const tabId = Number(arg && arg.id) || 0;
  let hosts = [];
  if (tabId) {
    const r = focusKeepRequest({ trusted: true, sender: e.sender, id: tabId, fromId: (n) => webContents.fromId(n) });
    if (!r.target) return { outcome: "refused", reason: r.error };
    const site = siteOfTabUrl(r.target.getURL());
    if (!site.ok) return { outcome: "refused", reason: site.reason };
    hosts = [site.host];
  } else if (Array.isArray(arg && arg.hosts)) {
    //  탭 없이 연 창(화면의 [새 로그인] · 옛 서버 보관 로그인 옮기기) — 미리 채울 뿐, 사람이 창에서 보고 고친다. 정리 규칙을 못 지나면 비운다.
    try { hosts = normalizeHosts(arg.hosts.slice(0, 20)); } catch { hosts = []; }
  }
  try { vaultKeysOf().identity(); vaultLocalOf().list(who); } catch (err) { return { outcome: "failed", reason: String(err?.message || err) }; }
  const out = await openVaultSaveWindow(
    { mode: "new", hosts, title: shortText(arg && arg.title, 120) || hosts[0] || "", message: shortText(arg && arg.message, 500), ai_policy: "ask", label: thisComputerLabel(), fromTab: !!tabId },
    (input) => vaultLocalOf().create(input, who));
  if (out.outcome !== "saved") return out;
  return { outcome: "saved", ...signedLocalMeta(out.item), where: whereText(thisComputerLabel(), out.item.title), label: thisComputerLabel() };
});
//  보기 · 고치기 — 값은 이 창에서만 보인다.
ipcMain.handle(IPC_WEB.VAULT_EDIT, async (e, arg) => {
  if (!fromGateway(e)) return { outcome: "refused", reason: "허용되지 않은 출처입니다." };
  const who = vaultWho(arg);
  if (vaultSave) { try { vaultSave.win.focus(); } catch { /* noop */ } return { outcome: "refused", reason: "저장 창이 이미 열려 있습니다 — 그 창을 먼저 끝내 주세요." }; }
  let item;
  try { item = vaultLocalOf().get(String((arg && arg.item) || ""), who); } catch (err) { return { outcome: "failed", reason: String(err?.message || err) }; }
  if (!item) return { outcome: "refused", reason: "이 컴퓨터에 그 로그인이 없습니다." };
  const out = await openVaultSaveWindow(
    { mode: "edit", hosts: item.hosts, title: item.title, values: item.values, ai_policy: item.ai_policy, label: thisComputerLabel() },
    (input) => vaultLocalOf().update(item.id, { title: input.title, hosts: input.hosts, values: input.values, ai_policy: input.ai_policy }, who));
  if (out.outcome !== "saved") return out;
  return { outcome: "saved", ...signedLocalMeta(out.item), where: whereText(thisComputerLabel(), out.item.title), label: thisComputerLabel() };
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
        message: `다른 곳에서 지운 로그인 ${drop.length}개가 이 컴퓨터에 남아 있습니다`,
        detail: drop.slice(0, 8).map((it) => `· ${it.title}`).join("\n") + (drop.length > 8 ? `\n… 외 ${drop.length - 8}개` : "") + "\n\n남겨 두면 AI 는 쓰지 못하고, 이 컴퓨터의 파일에만 남습니다.",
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
    message: `이 컴퓨터에서 «${item.title}» 로그인을 지울까요?`,
    detail: "아이디 · 비밀번호 · 2단계 인증 키가 이 컴퓨터에서 지워집니다. 되돌릴 수 없습니다.",
  });
  if (ans.response !== 0) return { ok: false, declined: true };
  vaultLocalOf().remove(item.id, who);
  return { ok: true, removed: true };
});
//  AI 사용 권한 — 느슨하게 바꿀 때(매번 묻기 → 바로 넣기 등)는 앱이 한 번 더 묻는다.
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
      message: `«${item.title}» 의 AI 사용 권한을 «${POLICY_LABEL[to]}»(으)로 바꿀까요?`,
      detail: to === "always" ? "AI 가 부탁하면 묻지 않고 넣습니다(저장한 사이트의 https 로그인 화면에서만)." : "AI 가 부탁하면 넣기 전에 이 앱이 묻습니다.",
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
  sent: ["ok", "승인했습니다", "새 컴퓨터가 내 로그인을 받습니다. 이 창을 닫아도 됩니다."],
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
    width: 440, height: 400, useContentSize: true, minWidth: 380, minHeight: 360, resizable: true, minimizable: false, maximizable: false, fullscreenable: false, show: false,
    title: init.mode === "show" ? "암호 관리 — 새 컴퓨터 승인" : "암호 관리 — 내 로그인 가져오기",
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
  const st = { win: w, pair_id: init.pair_id, init, onCode: null, resolve: null, closed: false };
  vaultPair = st;
  w.once("ready-to-show", () => { w.show(); w.focus(); });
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
  if (st.init.mode !== "enter" || !st.onCode || !st.resolve) return { ok: false, error: "이미 번호를 넣었습니다." };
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
  if (!VAULT_MEMBER_RE.test(who.member)) return { ok: false, error: "누구의 로그인인지 모릅니다 — 화면을 새로 고친 뒤 다시 하세요." };
  try {
    if (op === "approve") {
      if (vaultPair) { try { vaultPair.win.focus(); } catch { /* noop */ } return { ok: false, error: "승인 창이 이미 열려 있습니다 — 그 창을 먼저 끝내 주세요." }; }
      const r = pairDeskOf().approve({ pair_id: pairId, peer: arg && arg.peer, who });
      openVaultPairWindow({ mode: "show", pair_id: pairId, code: r.code, peer_label: r.peer.label, deadline: pairDeadline(arg) });
      return { ok: true, y_a: r.y_a };
    }
    if (op === "answer") {
      const r = pairDeskOf().answer({ pair_id: pairId, y_b: arg && arg.y_b, mac_b: arg && arg.mac_b });
      if (!r.ok) { if (mine) pairStatus("wrong", "새 컴퓨터에서 넣은 번호가 이 창의 번호와 달랐습니다. 내 로그인은 보내지 않았습니다. 내가 한 것이 아니면 [연결된 컴퓨터]에서 그 컴퓨터의 연결을 끊으세요."); return { ok: false, wrong: true }; }
      return { ok: true, bundle: r.bundle, announce: r.announce, announce_token: r.announce_token, count: r.count };
    }
    if (op === "enter") {
      if (vaultPair) { try { vaultPair.win.focus(); } catch { /* noop */ } return { ok: false, error: "승인 창이 이미 열려 있습니다 — 그 창을 먼저 끝내 주세요." }; }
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
        try { s.win.webContents.send("lively-vault-pair:status", { kind: "ok", title: "내 로그인을 가져왔습니다", detail: `«${r.peer.label}» 의 로그인 ${r.items.length}개를 이 컴퓨터에 넣었습니다. 이제 이 컴퓨터에서도 AI 가 대신 로그인할 수 있습니다.` }); } catch { /* noop */ }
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
  if (!VAULT_MEMBER_RE.test(who.member)) return { ok: false, error: "누구의 로그인인지 모릅니다." };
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
  if (p.step === "gone") { vaultAutosaveAsk(wc.id, on, loginWatch.gone(wc.id, Date.now(), canAsk)); return; }
  if (p.step === "page") { vaultAutosaveAsk(wc.id, on, loginWatch.page(wc.id, p.password, Date.now(), canAsk)); return; }
  const site = siteOfTabUrl(wc.getURL());
  loginWatch.seen(wc.id, site.ok ? site.host : "", p);
});
function vaultAutosaveAsk(tab, on, cand) {
  if (!cand || vaultSave) return;
  const { host, ctx } = on;
  const who = { origin: gatewayOriginNow(), member: ctx.member, ws: ctx.ws };
  let lv, d;
  try {
    lv = vaultLocalOf();
    d = autosaveDecide({ host: cand.host, username: cand.username, password: cand.password, items: lv.entries(who), never: lv.neverHosts(who), recentFill: recentVaultFills });
  } catch (err) { console.warn(`[vault-autosave] 판정 실패: ${String(err?.message || err)}`); return; }
  if (!d.ask) return;
  const item = d.mode === "update" ? d.item : null;
  loginWatch.asked(tab);                            // 실제로 묻는 때부터 간격을 센다
  void openVaultSaveWindow(
    {
      mode: "new", auto: true, autoMode: d.mode, autoHost: cand.host, who, hosts: item ? item.hosts : [cand.host], title: item ? item.title : cand.host,
      message: autosaveMessage(d.mode, cand.host, cand.username),
      values: { ...(item ? item.values : {}), username: cand.username || item?.values?.username || "", password: cand.password },
      ai_policy: item ? item.ai_policy : "ask", label: thisComputerLabel(), fromTab: false,
    },
    (input) => (item
      ? lv.update(item.id, { title: input.title, hosts: input.hosts, values: input.values, ai_policy: input.ai_policy }, who)
      : lv.create(input, who)),
  ).then((out) => {
    if (out.outcome === "declined") loginWatch.snooze(cand.host);   // [저장 안 함] · 창 닫기 — 그 사이트는 하루 동안 다시 묻지 않는다
    if (out.outcome !== "saved" || !host || host.isDestroyed()) return;
    //  서명한 메타(값 없음)를 그 게이트웨이 화면에 — 화면이 서버에 올린다(AI 의 vault_list 에 보이게). 못 올리면 [암호 관리]를 열 때 올라간다.
    try { host.send(IPC_WEB.VAULT_SAVED, { ...signedLocalMeta(out.item), where: whereText(thisComputerLabel(), out.item.title) }); } catch { /* 화면이 닫혔다 */ }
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
ipcMain.handle(IPC_WEB.LOGOUT, async (e) => {
  if (!fromGateway(e)) return { ok: false, error: "허용되지 않은 출처입니다." };
  const cookies = await session.defaultSession.cookies.get({});
  for (const c of cookies) {
    if (c.name !== "lvly_sid" && c.name !== "lively_sess") continue;
    const host = c.domain.replace(/^\./, "");
    if (host !== new URL(cloudUrl()).hostname && !host.endsWith(`.${new URL(cloudUrl()).hostname}`)) continue;
    await session.defaultSession.cookies.remove(`${c.secure ? "https" : "http"}://${host}${c.path || "/"}`, c.name);
  }
  selectedGatewayUrl = null;
  afDrop();   // #5965 — 앱에서 승인한 흔적도 함께. 기다리던 준비가 돌아와도 이 계정을 되살리지 않는다(세대)
  await refreshState();
  if (!state.cliPath && !locateCli(existsSync)) return { ok: true };
  // 웹의 '로그아웃' 은 데스크톱 로그인(CLI 토큰)까지 끝낸다 — 안 그러면 다음 창 열기에서 토큰이 다시 들어가 '로그아웃이 안 된다'.
  return start("logout", {});
});
// 외부 링크는 메인만 연다 — 렌더러에 shell 을 노출하면 임의 URL·파일 열기가 된다.
ipcMain.handle(IPC.OPEN_EXTERNAL, (_e, { url }) => {
  if (!/^https?:\/\//i.test(String(url || ""))) return { ok: false };
  shell.openExternal(url); return { ok: true };
});

// ── 수명 ────────────────────────────────────────────────────────────────────
// 가려진 창·다른 데스크톱 공간의 창도 숨김으로 치지 않는다 — 사람이 다른 공간에 있는 동안 AI 가 웹 칸에서 연 페이지가
//  그려지고 찍히게(browser-surface OCCLUDED_WINDOW_SWITCH 머리말). 스위치는 앱이 준비되기 **전에** 걸어야 먹는다.
app.commandLine.appendSwitch(OCCLUDED_WINDOW_SWITCH);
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
  // 두 번째 실행 — 앱 주소(lively://, Windows·Linux 는 인자로 온다)를 들고 왔으면 그 화면으로, 아니면 창만 띄운다.
  app.on("second-instance", (_e, argv) => { const link = deepLinkFromArgv(argv); if (link) void routeDeepLink(link); else showMain(); });
  // macOS 는 앱 주소를 이 이벤트로 준다(앱이 다 뜨기 전에도 온다 — 그땐 routeDeepLink 가 잡아 둔다).
  app.on("open-url", (e, url) => { e.preventDefault(); const link = parseDeepLink(url); if (link) void routeDeepLink(link); });
  app.whenReady().then(async () => {
    // ★ 로그인 셸 PATH 보강(#1541, login-path.mjs 머리말) — 이 아래의 **모든** CLI 실행(status·setup·node)이
    //  이 PATH 를 물려받는다. 실측: GUI 최소 PATH 로 노드를 재시작해 pane 이 claude 를 못 찾았다(#216은 kit 쪽 방어,
    //  이건 호출자 쪽 근본 방어 — 둘이 겹쳐야 setup·tmux 탐색까지 안전하다). 실패는 무해(현재 PATH 유지).
    enrichPathFromLoginShell(process.env, process.platform, (sh, argv) =>
      execFileSync(sh, argv, { encoding: "utf8", timeout: 8000, stdio: ["ignore", "pipe", "ignore"] }));
    // Windows: 이게 없으면 배너가 아예 안 뜨거나 'electron.app.Electron' 이름으로 뜬다(알림 센터가 앱을 못 묶는다).
    //  설치본의 appId(package.json build.appId)와 **같은 문자열**이어야 한다 — 다르면 알림 설정이 두 앱으로 갈린다.
    try { app.setAppUserModelId(APP_ID); } catch { /* 비치명 */ }
    tray = new Tray(trayImage());
    tray.on("click", () => showMain());            // Windows·Linux 는 좌클릭이 자연스럽다
    try { startedHidden = startedHiddenFrom({ platform: process.platform, argv: process.argv, loginItem: app.getLoginItemSettings({ args: AUTOLAUNCH_ARGS }) }); } catch { startedHidden = false; }
    await refreshState({ deep: true });
    // 어느 창을 띄울지는 web-shell.startupWindow 하나가 정한다:
    //  · 할 일이 있으면(CLI 없음·구 CLI·로그인·키트) 마법사 — 로그인 자동시작으로 숨겨 떴어도. ⚠ `cliOutdated` 를 빼먹으면
    //    **가장 나쁜 조합**이 된다 — 구 CLI 인 PC 는 파일이 다 있어 '완료' 로 판정되니 창이 아예 안 뜨고, 트레이 앱은 조용히
    //    앉아 아무것도 안 한다(실측: 이 검증 하네스가 그 상태를 그대로 잡았다). 그래서 판정은 appReady 한 자리다.
    //  · 갖춰졌고 사람이 켰으면 라이블리 화면(웹 UI). 로그인 때 자동으로 숨겨 떴으면 트레이만.
    const first = startupWindow({ ready: state.ready, startedHidden });
    if (first === "setup") showMain(); else if (first === "app") showApp();
    // 업데이트 적용 재시작 — 창에서 적용을 눌렀던 사람에게 **그 창**을 되돌려준다(마커는 applyUpdate 가 창이 보일 때만 남긴다).
    try { const m = join(LIVELY_DIR, "desktop-reopen"); if (existsSync(m)) { const which = readTrim(m); rmSync(m, { force: true }); if (which === "app") showApp(); else showWindow(); } } catch { /* noop */ }
    // #5965 — 웹의 «앱에서 열기»(lively://)를 이 앱이 받는다. 개발 실행(electron .)은 등록하지 않는다(설치된 앱의 등록을 가로챈다).
    try { if (app.isPackaged) app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME); } catch { /* 비치명 — 초대 코드는 손으로도 넣을 수 있다 */ }
    started = true;
    { const link = pendingLink || deepLinkFromArgv(process.argv); pendingLink = null; if (link) void routeDeepLink(link); }
    // 노드는 앱 밖에서도 죽고 살아난다(OS 데몬·사용자의 `lively node stop`). 주기적으로 되읽지 않으면
    //  트레이가 옛 상태를 계속 보여준다. 30초 — 사람이 느끼기엔 실시간이고 `status` 호출은 가볍다.
    const poll = setInterval(() => { if (!running) void refreshState({ deep: true }); }, 30_000);
    if (poll.unref) poll.unref();
    void startUpdateCheckLoop();
    // Windows: 다른 자리에 옛 설치본이 남아 있나 — 있으면 정리 카드·트레이 항목이 뜬다(옛 바로가기가 옛 버전을 여는 것의 뿌리).
    void detectStaleInstall({ force: true });
    // 앱 알림(#1842) — 첫 폴은 기준선만 잡는다(콜드스타트). 이후 30초마다 '지금 사람을 불러야 할 사건'만 배너로.
    void pollNotifications();
    const ntf = setInterval(() => void pollNotifications(), NOTIFY_POLL_MS);
    if (ntf.unref) ntf.unref();
    // 실시간 스트림 — 이게 주 경로다(위 폴링은 연결이 끊긴 동안의 폴백).
    void connectNotifyStream();
  });
  // ★ 창을 다 닫아도 종료하지 않는다(트레이 상주). 기본 동작(win/linux 종료)을 반드시 덮어야 한다.
  app.on("window-all-closed", () => { /* noop — 트레이로 산다 */ });
  app.on("before-quit", () => { quitting = true; if (updateCheckTimer) clearTimeout(updateCheckTimer); });
  app.on("activate", () => showMain());            // macOS dock 클릭 — 갖춰졌으면 라이블리 화면
  process.on("uncaughtException", (e) => {
    try { dialog.showErrorBox("라이블리", String(e?.stack || e)); } catch { /* 다이얼로그도 못 뜨는 상황 */ }
  });
}
