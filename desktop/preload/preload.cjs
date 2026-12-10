// 로그인 창 preload (#1541 T2 → #5965 2026-12-07 «창은 하나») — 화면에 **딱 필요한 것만** 노출한다.
//
//  이 창은 로그인만 한다(단추 둘: 브라우저에서 로그인 · 회사 서버 주소로 연결). 종전에 여기 있던 설치 · 노드 · 점검 ·
//  로그 · 업데이트 · 앱 첫 화면(초대 · 가입 · 승인) 다리는 전부 없앴다 — 그 일은 워크스페이스 화면의 «이 컴퓨터 설정»
//  (preload/web.cjs 의 livelyDesktop.computer)과 브라우저의 웹이 한다. 그래서 이 다리에는 CLI 를 돌리는 통로가 없다.
//
// ⚠ CommonJS(.cjs) 인 이유: `sandbox: true` 인 preload 는 CommonJS 로만 로드된다(ESM 미지원).
// ⚠ 채널 이름을 여기에 다시 적지 않는다 — ipc-contract.mjs 가 단일 출처지만 sandbox preload 는 임의 모듈을
//  import 할 수 없다. 그래서 **문자열을 인라인하되 계약 테스트로 두 곳이 어긋나지 않게 못박는다**
//  (desktop-core.test.mjs 의 preload 계약 케이스).
const { contextBridge, ipcRenderer } = require("electron");

const IPC = {
  GET_STATE: "lively:get-state",
  LOGIN_START: "lively:login-start",
  LOGIN_CANCEL: "lively:login-cancel",
  LOGIN_REOPEN: "lively:login-reopen",
  GATEWAY_ADVICE: "lively:gateway-advice",
  SIGNIN: "lively:signin",
};

// 노출은 **함수만**. ipcRenderer 자체를 넘기면 화면이 임의 채널로 메인을 부를 수 있다.
contextBridge.exposeInMainWorld("lively", {
  getState: () => ipcRenderer.invoke(IPC.GET_STATE),
  // 주소칸 되비추기(#2044) — 문자열 하나를 주고 { url, cmd, error, hint } 를 받는다. 실행 없음.
  gatewayAdvice: (url) => ipcRenderer.invoke(IPC.GATEWAY_ADVICE, { url }),
  // 로그인은 앱이 한다(#5650) — 화면은 «어느 쪽» 과 사람이 친 서버 주소만 넘긴다. 승인 주소 · 세션 · 토큰은 메인이 들고 있다.
  loginStart: (mode, url) => ipcRenderer.invoke(IPC.LOGIN_START, { mode, url }),
  loginCancel: () => ipcRenderer.invoke(IPC.LOGIN_CANCEL),
  loginReopen: () => ipcRenderer.invoke(IPC.LOGIN_REOPEN),
  onSignin: (cb) => ipcRenderer.on(IPC.SIGNIN, (_e, v) => cb(v)),
});
