// preload (#1541 T2) — 렌더러에 **딱 필요한 것만** 노출한다.
//
// ⚠ CommonJS(.cjs) 인 이유: `sandbox: true` 인 preload 는 CommonJS 로만 로드된다(ESM 미지원).
// ⚠ 채널 이름을 여기에 다시 적지 않는다 — ipc-contract.mjs 가 단일 출처지만 sandbox preload 는 임의 모듈을
//  import 할 수 없다. 그래서 **문자열을 인라인하되 계약 테스트로 두 곳이 어긋나지 않게 못박는다**
//  (desktop-core.test.mjs 의 preload 계약 케이스).
const { contextBridge, ipcRenderer } = require("electron");

const IPC = {
  GET_STATE: "lively:get-state",
  RUN: "lively:run",
  CANCEL: "lively:cancel",
  ANSWER: "lively:answer",
  SET_GATEWAY: "lively:set-gateway",
  OPEN_EXTERNAL: "lively:open-external",
  SET_APP_AUTOLAUNCH: "lively:set-app-autolaunch",
  RETRY: "lively:retry",
  READ_LOG: "lively:read-log",
  CHECK_UPDATE: "lively:check-update",
  APPLY_UPDATE: "lively:apply-update",
  CLEANUP_STALE: "lively:cleanup-stale",
  OPEN_APP: "lively:open-app",
  GATEWAY_ADVICE: "lively:gateway-advice",
  LOGIN_START: "lively:login-start",
  LOGIN_CANCEL: "lively:login-cancel",
  LOGIN_REOPEN: "lively:login-reopen",
  LOGIN_RESET: "lively:login-reset",
  REDETECT: "lively:redetect",
  PICK_FOLDER: "lively:pick-folder",
  APPLY_SETUP: "lively:apply-setup",
  SKIP_SETUP: "lively:skip-setup",
  SETUP: "lively:setup",
  APP_FIRST: "lively:app-first",
  STATE: "lively:state",
  PROGRESS: "lively:progress",
  LOG: "lively:log",
};

// 노출은 **함수만**. ipcRenderer 자체를 넘기면 렌더러가 임의 채널로 메인을 부를 수 있다.
contextBridge.exposeInMainWorld("lively", {
  getState: () => ipcRenderer.invoke(IPC.GET_STATE),
  run: (kind, opts) => ipcRenderer.invoke(IPC.RUN, { kind, opts }),
  cancel: () => ipcRenderer.invoke(IPC.CANCEL),
  answer: (id, value) => ipcRenderer.invoke(IPC.ANSWER, { id, value }),
  setGateway: (url) => ipcRenderer.invoke(IPC.SET_GATEWAY, { url }),
  openExternal: (url) => ipcRenderer.invoke(IPC.OPEN_EXTERNAL, { url }),
  setAppAutoLaunch: (on) => ipcRenderer.invoke(IPC.SET_APP_AUTOLAUNCH, { on }),
  retry: () => ipcRenderer.invoke(IPC.RETRY),
  // 로그는 **id 로만** 연다 — 경로를 렌더러가 정하면 XSS 한 방이 임의 파일 읽기가 된다.
  readLog: (id) => ipcRenderer.invoke(IPC.READ_LOG, { id }),
  checkUpdate: () => ipcRenderer.invoke(IPC.CHECK_UPDATE),
  applyUpdate: () => ipcRenderer.invoke(IPC.APPLY_UPDATE),
  cleanupStale: () => ipcRenderer.invoke(IPC.CLEANUP_STALE),
  openApp: () => ipcRenderer.invoke(IPC.OPEN_APP),
  // 주소칸 되비추기(#2044) — 문자열 하나를 주고 { url, cmd, error, hint } 를 받는다. 실행 없음.
  gatewayAdvice: (url) => ipcRenderer.invoke(IPC.GATEWAY_ADVICE, { url }),
  // 새 시작 흐름(#5650) — 로그인은 앱이, 설치는 고른 것만. 경로·토큰·URL 은 렌더러가 정하지 않는다(메인이 들고 있다).
  loginStart: (mode, url) => ipcRenderer.invoke(IPC.LOGIN_START, { mode, url }),
  loginCancel: () => ipcRenderer.invoke(IPC.LOGIN_CANCEL),
  loginReopen: () => ipcRenderer.invoke(IPC.LOGIN_REOPEN),
  loginReset: () => ipcRenderer.invoke(IPC.LOGIN_RESET),
  redetect: () => ipcRenderer.invoke(IPC.REDETECT),
  pickFolder: () => ipcRenderer.invoke(IPC.PICK_FOLDER),
  applySetup: (sel) => ipcRenderer.invoke(IPC.APPLY_SETUP, sel),
  skipSetup: () => ipcRenderer.invoke(IPC.SKIP_SETUP),
  // 앱 첫 화면(#5965) — 동작 이름과 그 화면의 입력값만 넘긴다. 무엇을 할지(주소 · 표 · 세션)는 메인이 정한다.
  appFirst: (op, args) => ipcRenderer.invoke(IPC.APP_FIRST, { op, args }),
  onSetup: (cb) => ipcRenderer.on(IPC.SETUP, (_e, v) => cb(v)),
  onState: (cb) => ipcRenderer.on(IPC.STATE, (_e, s) => cb(s)),
  onProgress: (cb) => ipcRenderer.on(IPC.PROGRESS, (_e, p) => cb(p)),
  onLog: (cb) => ipcRenderer.on(IPC.LOG, (_e, l) => cb(l)),
});
