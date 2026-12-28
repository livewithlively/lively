// 웹 UI 창 preload (#1541 · web-shell.mjs) — 게이트웨이의 /ui/ 를 앱 창에 실을 때 **딱 세 가지**만 한다.
//
//  ① 로그인 토큰 주입: CLI 가 받아 둔 `~/.lively/token` 을 그 출처의 localStorage[lively_ui_token] 에 넣는다.
//     웹 UI 는 그 키 하나만 본다(web/lib/net.ts) — 그래서 웹 코드는 한 줄도 바꾸지 않고 '이미 로그인된 화면' 이 된다.
//     ⚠ **출처가 게이트웨이일 때만** 넣는다. preload 는 이 창이 무엇을 싣든 돌므로(리다이렉트·외부 IdP 등)
//      출처를 안 보면 남의 사이트에 우리 토큰을 흘린다. 문서 시작 시점(페이지 스크립트보다 먼저)에 동기로 받는다 —
//      비동기면 웹의 boot() 가 토큰 없이 /api/ui/me 를 쳐서 로그인 화면이 한 번 깜빡인다.
//  ② `window.livelyDesktop` — 웹이 '데스크톱 안' 임을 알고, 앱만 할 수 있는 일(로그아웃·서피스·**앱 업데이트 적용**·
//     **이 컴퓨터 설정**)을 넘기게 하는 최소 다리. 전부 **인자 없는 단일 동작**이거나 메인이 형태를 강제하는 값이다.
//     ★ 종전 문장은 «설치·노드를 움직이는 채널은 여기 없다» 였다. 2026-12-07 결정 «창은 하나»(#5965)로 따로 뜨던 설치 창이
//       없어져, 그 일이 이 화면의 설정 칸으로 왔다(아래 `computer`). 그래도 **CLI 를 마음대로 돌리는 통로는 여전히 없다** —
//       `computer` 의 함수는 하나하나가 이름 붙은 고정 동작이고, 종류 · 인자 · 경로 · 명령을 페이지가 정하지 못한다.
//       무언가를 까는 동작과 이 컴퓨터를 웹에서 쓰게 여는 동작은 메인이 네이티브 확인 창을 띄워 사람이 눌러야만 한다
//       (규약 전문: main/ipc-contract.mjs IPC_WEB 머리말 · 판단: main/computer-bridge.mjs).
//  ③ 커스텀 타이틀바: 창이 frameless 라(웹셸 규약 web-shell.frameOptions) 페이지 위 36px 스트립을 **preload 가** 그린다.
//     웹(게이트웨이)이 아니라 여기가 소유하는 이유 — 타이틀바는 frameless 와 한 몸이라 **앱과 함께** 배포돼야 한다.
//     웹이 그리면 구 게이트웨이에 새 앱이 붙는 순간 '끌 수 없는 창'이 된다(드래그 영역이 없다). 색은 페이지의 실제
//     배경·글자색을 읽어 따라간다 — 웹에 다크모드가 언제 어떤 방식으로 들어와도 그대로 맞는다(관찰 기반, 토큰 결합 0).
//     ★ 인수인계(2026-08-20 상민님: "맨 위 그 줄이 텅 비어 있다 — 탭 섹션을 거기로"): 그 36px 은 늘 비어 있었다.
//     웹이 `livelyDesktop.claimTitlebar()` 로 **가져가면** 여기 띠를 걷고 본문 밀기(margin)도 되돌린다 — 그 자리엔
//     웹이 탭 줄이 든 타이틀바를 그린다(web/v2/titlebar.ts). 안 가져가면 종전 그대로 빈 띠가 남는다.
//     즉 위 '끌 수 없는 창' 위험은 그대로 막힌다: **구 웹은 아무것도 안 하므로 preload 판이 계속 산다.**
//     색 보고는 넘긴 뒤에도 여기가 계속 맡는다(웹이 준 선택자의 배경색을 읽는다) — Windows WCO 버튼 색은
//     메인만 바꿀 수 있고, 그 관찰을 두 곳이 나눠 가지면 어느 쪽이 정본인지 흐려진다.
//
// ⚠ CommonJS(.cjs): sandbox preload 는 CJS 만 로드된다. 채널 문자열은 ipc-contract.mjs 의 IPC_WEB 과 같아야 하며
//  desktop-core.test.mjs 가 두 곳을 맞춘다(로그인 창 preload 와 같은 방식).
const { contextBridge, ipcRenderer } = require("electron");

const TOKEN_KEY = "lively_ui_token";   // web/lib/net.ts 의 TOKEN_KEY 와 같은 값 — 웹이 보는 유일한 로그인 키
const TITLEBAR_H = 36;                 // web-shell.TITLEBAR_HEIGHT 와 같은 값 — 띠 높이와 웹에 알리는 높이가 한 값이어야 한다
const boot = ipcRenderer.sendSync("lively-web:boot") || {};

try {
  if (boot.origin && window.location.origin === boot.origin && boot.accountMode) {
    // 계정 입장으로 만든 웹 세션을 쓴다. 예전에 이 출처에 주입한 CLI 토큰이 남으면 다른 계정으로 보일 수 있다.
    window.localStorage.removeItem(TOKEN_KEY);
  } else if (boot.origin && window.location.origin === boot.origin && boot.token) {
    // 있으면 덮는다 — 다시 로그인해 토큰이 바뀌었을 때 옛 토큰이 남아 401 → 게이트로 튕기는 걸 막는다.
    if (window.localStorage.getItem(TOKEN_KEY) !== boot.token) window.localStorage.setItem(TOKEN_KEY, boot.token);
  }
} catch { /* localStorage 를 못 쓰는 문맥(about:blank 등) — 웹이 로그인 화면을 띄우고, 그건 정직한 상태다 */ }

// 웹이 타이틀바를 가져갈 때 preload 가 실행할 인수인계 — ③ 블록이 mount 뒤에 채워 넣는다(그 전엔 '못 가져감').
let handOver = null;

/** 메인 → 웹 알림의 구독 한 벌 — 구독 해제 함수를 돌려준다(화면이 다시 그려질 때 해제하지 않으면 리스너가 쌓인다). */
const subscribe = (channel, cb) => {
  if (typeof cb !== "function") return () => {};
  const h = (_e, payload) => { try { cb(payload); } catch { /* 화면 쪽 오류가 다리를 끊지 않게 */ } };
  ipcRenderer.on(channel, h);
  return () => ipcRenderer.removeListener(channel, h);
};
/** 페이지가 준 값 → 글자(상한까지). 글자가 아니면 빈 글자 — 메인이 꼴을 보고 거절한다. */
const str = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");

// 트레이의 «이 컴퓨터 설정…» — 메인이 `{ section: "computer" }` 를 보낸다. 웹의 화면 코드는 문서가 뜬 **뒤에** 구독하므로,
//  그 사이에 온 알림 하나는 여기서 들고 있다가 첫 구독자에게 건넨다(안 그러면 «눌렀는데 아무 일도 없다» 가 된다).
//  값은 메인이 정한 고정 꼴만 통과시킨다 — 다른 section 을 여는 통로로 쓰이지 않게.
const settingsSubs = new Set();
let pendingSettings = null;
const settingsOf = (p) => (p && p.section === "computer" ? { section: "computer" } : null);
ipcRenderer.on("lively-web:open-settings", (_e, payload) => {
  const v = settingsOf(payload);
  if (!v) return;
  if (!settingsSubs.size) { pendingSettings = v; return; }
  for (const cb of [...settingsSubs]) { try { cb(v); } catch { /* 화면 쪽 오류가 다리를 끊지 않게 */ } }
});

contextBridge.exposeInMainWorld("livelyDesktop", {
  platform: boot.platform || null,
  appVersion: boot.appVersion || null,
  // 커스텀 타이틀바 능력(#1541 → 2026-08-20 인수인계). **frameless 창일 때만** 값이 있다 —
  //  웹은 이게 있으면 창 맨 윗줄을 자기가 그리고(탭 줄), 없으면(브라우저·리눅스) 종전 배치를 유지한다.
  titlebar: boot.frameless ? { height: TITLEBAR_H } : null,
  // 웹이 그 줄을 가져간다 — preload 의 빈 띠와 본문 밀기를 걷는다. 성공하면 true.
  //  opts.selector = 웹이 그린 타이틀바의 CSS 선택자(그 배경색을 Windows 창 버튼 색으로 계속 보고한다).
  claimTitlebar: (opts) => {
    if (typeof handOver !== "function") return false;
    const sel = opts && typeof opts.selector === "string" ? opts.selector : "";
    return handOver(sel);
  },
  // 웹의 logout() 이 데스크톱 안이면 이걸 부른다(web/core.ts) — 메인이 계정 세션과 CLI 로그인을 지우고 창을 로그인 창으로 바꾼다.
  logout: () => ipcRenderer.invoke("lively-web:logout"),
  // 토큰으로 열린 창을 사람 로그인으로(#6238) — 인자 없는 고정 동작 셋. 어디서 받을지(계정 서버 · 회사 서버)는 메인이 정한다.
  //  있고 없음이 곧 능력 선언이다: 구 앱이면 이 객체가 없어 웹은 단추 대신 안내 글을 보인다.
  login: {
    state: () => ipcRenderer.invoke("lively-web:login-state"),
    upgrade: () => ipcRenderer.invoke("lively-web:login-upgrade"),
    cancel: () => ipcRenderer.invoke("lively-web:login-upgrade-cancel"),
  },
  // 이 컴퓨터 설정(#5965 2026-12-07 «창은 하나») — 종전 설치 창이 하던 일을 워크스페이스 화면의 설정 칸이 하게 하는 다리.
  //  · 있고 없음이 곧 능력 선언이다: 구 앱이면 이 객체가 없어 웹은 설정 칸을 그리지 않는다(브라우저에서 연 웹 UI 도 같다).
  //  · 함수 하나 = 고정 동작 하나. 페이지가 주는 값은 둘뿐이다 — setAutolaunch 의 켬/끔 · setupApply 의 도구 id 목록.
  //    둘 다 메인이 다시 본다(boolean 이 아니면 거절 · 허용 목록에 없는 id 가 하나라도 있으면 통째로 거절).
  //    여기서는 **그 칸만** 골라 넘긴다 — 페이지가 얹은 다른 칸(경로 · 주소 · 명령)은 메인까지 가지도 않는다.
  //  · setupApply · kitUpdate · nodeStart 는 메인이 네이티브 확인 창을 띄운다 — 사람이 [취소] 하면 아무것도 하지 않는다.
  //  · 답에는 토큰 · 세션 · 파일 경로가 없다(ComputerState — main/computer-bridge.mjs computerStateOf).
  //  · 게이트웨이 출처가 아닌 화면이 부르면 전부 거절된다(메인이 보낸 프레임의 출처를 본다 — 여기서 판단하지 않는다).
  // 이 컴퓨터의 격리 실행(#6707). 함수 하나가 고정 동작 하나다. 내려받기 · 폴더 열어 주기 · 지우기는 앱이 네이티브 창으로 다시 묻는다.
  guest: {
    state: () => ipcRenderer.invoke("lively-web:guest:state"),
    enable: (opts) => ipcRenderer.invoke("lively-web:guest:enable", { harnesses: Array.isArray(opts && opts.harnesses) ? opts.harnesses.map(String).slice(0, 8) : [],
      accounts: Array.isArray(opts && opts.accounts) ? opts.accounts.map(String).slice(0, 8) : null }),
    platform: () => ipcRenderer.invoke("lively-web:guest:platform"),
    tool: (id) => ipcRenderer.invoke("lively-web:guest:tool", { harnesses: [String(id || "")] }),
    accounts: (ids) => ipcRenderer.invoke("lively-web:guest:accounts", { accounts: Array.isArray(ids) ? ids.map(String).slice(0, 16) : null }),
    disable: () => ipcRenderer.invoke("lively-web:guest:disable"),
    resume: () => ipcRenderer.invoke("lively-web:guest:resume"),
    remove: () => ipcRenderer.invoke("lively-web:guest:remove"),
    addFolder: () => ipcRenderer.invoke("lively-web:guest:folder-add"),
    removeFolder: (id) => ipcRenderer.invoke("lively-web:guest:folder-remove", { id: String(id || "") }),
    setLan: (on) => ipcRenderer.invoke("lively-web:guest:lan", { on: typeof on === "boolean" ? on : null }),
    setMemory: (gb, restart) => ipcRenderer.invoke("lively-web:guest:memory", { gb: typeof gb === "number" ? gb : null, restart: restart === true }),
    onChange: (cb) => subscribe("lively-web:guest:change", cb),
  },
  computer: {
    state: () => ipcRenderer.invoke("lively-web:computer:state"),
    nodeStart: () => ipcRenderer.invoke("lively-web:computer:node-start"),
    workspace: (action) => ipcRenderer.invoke("lively-web:computer:workspace", ["add", "unlink", "folder"].includes(action) ? action : null),
    nodeStop: () => ipcRenderer.invoke("lively-web:computer:node-stop"),
    //  값을 고쳐 읽지 않는다 — "false" 같은 글을 여기서 참으로 바꾸면 메인의 거절이 뜻을 잃는다. boolean 이 아니면 null 로 보내 거절되게 한다.
    setAutolaunch: (on) => ipcRenderer.invoke("lively-web:computer:set-autolaunch", { on: typeof on === "boolean" ? on : null }),
    setupApply: (opts) => ipcRenderer.invoke("lively-web:computer:setup-apply", {
      tools: opts && Array.isArray(opts.tools) ? opts.tools.slice(0, 32).map((t) => (typeof t === "string" ? t.slice(0, 64) : "")) : null,
    }),
    setupSkip: () => ipcRenderer.invoke("lively-web:computer:setup-skip"),
    doctor: () => ipcRenderer.invoke("lively-web:computer:doctor"),
    kitUpdate: () => ipcRenderer.invoke("lively-web:computer:kit-update"),
    checkUpdate: () => ipcRenderer.invoke("lively-web:computer:check-update"),
    logTail: () => ipcRenderer.invoke("lively-web:computer:log-tail"),
    //  (#6015) 이 컴퓨터에서 받는 AI 로그인 — ChatGPT 를 기기 코드 없이. **두 칸만** 골라 넘긴다(AI id · 용도). 결과(토큰)는 오지 않는다 —
    //   메인이 워크스페이스로 직접 올리고 `{ ok, reason?, error? }` 만 답한다. 있고 없음이 능력 선언이다(구 앱엔 이 함수가 없다).
    aiLogin: (opts) => ipcRenderer.invoke("lively-web:computer:ai-login", {
      harness: opts && typeof opts.harness === "string" ? opts.harness.slice(0, 64) : null,
      purpose: opts && typeof opts.purpose === "string" ? opts.purpose.slice(0, 64) : null,
    }),
    aiLoginCancel: () => ipcRenderer.invoke("lively-web:computer:ai-login-cancel"),
    aiLoginReopen: () => ipcRenderer.invoke("lively-web:computer:ai-login-reopen"),
    //  (#6220) 가져오기의 [연결] 이 그 AI 도구(Claude Code)를 이 PC 에 있게 한다 — **한 칸만** 넘긴다(AI id). 로그인은 하지 않는다.
    //   없으면 메인이 네이티브 확인 뒤에만 깐다. 있고 없음이 능력 선언이다(구 앱엔 이 함수가 없다 — 화면은 종전 길로 간다).
    aiTool: (opts) => ipcRenderer.invoke("lively-web:computer:ai-tool", {
      harness: opts && typeof opts.harness === "string" ? opts.harness.slice(0, 64) : null,
    }),
    //  (#6237) 가져오기의 [연결] 이 이 PC 의 평소 자리에 로그인한다 — **한 칸만** 넘긴다(AI id). 결과(토큰)는 오지 않는다(서버로도 가지 않는다).
    //   이미 로그인돼 있으면 메인이 브라우저를 열지 않고 곧바로 답한다. 있고 없음이 능력 선언이다(구 앱엔 이 함수가 없다 — 화면은 종전 길로 간다).
    aiPcLogin: (opts) => ipcRenderer.invoke("lively-web:computer:ai-pc-login", {
      harness: opts && typeof opts.harness === "string" ? opts.harness.slice(0, 64) : null,
    }),
    aiPcLogout: (opts) => ipcRenderer.invoke("lively-web:computer:ai-pc-logout", {
      harness: opts && typeof opts.harness === "string" ? opts.harness.slice(0, 64) : null,
    }),
    onChange: (cb) => subscribe("lively-web:computer:change", cb),
    onProgress: (cb) => subscribe("lively-web:computer:progress", cb),
  },
  // 자동으로 가져올 폴더(#6065) — 사람이 고른 이 컴퓨터의 폴더를 앱이 지켜보고, 화면(web/v2/bg-upload.ts)이 새 · 바뀐 파일을 올린다.
  //  · 폴더를 목록에 올리는 길은 pick 하나다 — 메인이 네이티브 선택창을 띄운다. 페이지가 경로를 넣는 함수는 없다.
  //  · remove · scan · read 의 path 는 그 워크스페이스 목록에 있는 것만 메인이 받는다. read 의 rel 은 그 폴더 안으로만 풀린다.
  //  · 인자는 글자로만, 길이를 잘라 넘긴다(str) — 판정은 메인이 다시 한다. 워크스페이스 화면이 아니면 메인이 빈 답을 준다.
  //  · 있고 없음이 능력 선언이다: 구 앱 · 브라우저면 이 객체가 없어 웹은 그 칸을 그리지 않는다.
  folders: {
    list: (ws) => ipcRenderer.invoke("lively-web:folders:list", str(ws, 80)),
    pick: (ws) => ipcRenderer.invoke("lively-web:folders:pick", str(ws, 80)),
    remove: (ws, path) => ipcRenderer.invoke("lively-web:folders:remove", str(ws, 80), str(path, 4096)),
    scan: (ws, path) => ipcRenderer.invoke("lively-web:folders:scan", str(ws, 80), str(path, 4096)),
    //  메인은 ArrayBuffer 를 준다. 형식화 배열로 와도(구조화 복제의 차이) ArrayBuffer 로 맞춰 돌려준다.
    read: (ws, path, rel) => ipcRenderer.invoke("lively-web:folders:read", str(ws, 80), str(path, 4096), str(rel, 1024)).then((r) => (
      r instanceof ArrayBuffer ? r : ArrayBuffer.isView(r) ? r.buffer.slice(r.byteOffset, r.byteOffset + r.byteLength) : null)),
    onChange: (cb) => subscribe("lively-web:folders:change", cb),
  },
  // 트레이의 «이 컴퓨터 설정…» 을 누르면 `{ section: "computer" }` 가 온다 — 웹은 그 설정 칸을 연다. 구독 해제 함수를 돌려준다.
  onOpenSettings: (cb) => {
    if (typeof cb !== "function") return () => {};
    settingsSubs.add(cb);
    if (pendingSettings) {
      const v = pendingSettings;
      pendingSettings = null;
      //  구독하는 그 자리에서 곧장 부르지 않는다 — 부른 쪽이 돌려받을 해제 함수를 아직 못 받은 때다.
      Promise.resolve().then(() => { if (settingsSubs.has(cb)) { try { cb(v); } catch { /* noop */ } } });
    }
    return () => { settingsSubs.delete(cb); };
  },
  // 브라우저 서피스(#1829) — **능력 선언**이다. 웹은 이게 있으면 `<webview>` 로 남의 사이트를 앱 안에 띄우고,
  //  없으면(=브라우저에서 연 웹 UI) '새 탭으로 열기' 폴백을 그린다(web/v2/browser-surface.ts).
  //  값은 메인이 준다 — preload 가 스스로 "된다" 고 말하면 게이트웨이 출처가 아닐 때도 능력이 새어 나간다.
  //  ⚠ 여긴 `<webview>` 를 **만드는 함수가 없다**. 태그는 페이지가 직접 만든다 — 우리는 만들 권한만 열어 두고,
  //   붙는 순간의 안전(preload 제거·node 차단·파티션 격리)은 메인의 will-attach-webview 가 강제한다.
  browserSurface: boot.browserSurface || null,
  // 확장(애드온) (#1829) — 서피스 세션에만 걸리는 확장의 목록·설치·제거.
  //  ⚠ **install 은 인자를 받지 않는다.** 경로를 페이지가 정할 수 있으면 웹 UI 의 XSS 한 방이 임의 파일을
  //   확장으로 심는다(그 확장은 서피스에서 도는 코드다). 메인이 네이티브 선택창을 띄우고 사람이 고른 것만 받는다.
  //  능력이 없으면(브라우저에서 연 웹 UI) 이 객체 자체가 null 이라 화면이 확장 UI 를 안 그린다.
  browserExtensions: boot.browserSurface ? {
    list: () => ipcRenderer.invoke("lively-web:ext-list"),
    install: () => ipcRenderer.invoke("lively-web:ext-install"),
    remove: (id) => ipcRenderer.invoke("lively-web:ext-remove", { id: String(id || "") }),
  } : null,
  // 웹 칸 탭 «초점 흉내»(#5577) — AI 가 쓰는 탭에만 웹이 부른다(web/v2/browser-host.ts keepAiFocus). 사람이 다른 데서 글을 치는 동안
  //  AI 의 클릭이 키보드 초점을 가져가지 않게 웹이 초점을 돌려주는데, 그때 페이지가 blur 를 받아 AI 가 연 목록이 닫히지 않게 한다.
  //  값은 **그 탭의 webContents id 하나**다 — 메인이 «이 화면이 띄운 webview 게스트» 인지 확인한 뒤에만 건다(다른 창·앱 창 자신 거절).
  //  있고 없음이 능력 선언이다: 구 앱이면 없어서 웹은 흉내 없이 지키기만 한다.
  browserKeepFocus: boot.browserSurface ? (id) => ipcRenderer.invoke("lively-web:browser-keep-focus", { id: Number(id) || 0 }) : null,
  // 웹 칸 페이지 대화상자(#5883) — 페이지의 alert·confirm·prompt 를 앱 창 전체를 막는 시스템 창 대신 **그 탭 위에** 그리고, AI 도 답하게 한다
  //  (web/v2/browser-tabs.ts). subscribe 가 곧 «이 화면이 받는다» 선언이다 — 부른 화면의 게스트 대화상자만 여기로 오고, 안 부른 화면(구 웹 UI)은
  //  종전 시스템 창 그대로다. 있고 없음이 능력 선언이다: 구 앱이면 없어서 웹은 대화상자를 모른 채 종전대로 둔다.
  //  ⚠ 답은 id · 확인 여부 · 글(prompt)뿐 — 어느 탭인지는 메인이 id 로 안다(그 대화상자를 받은 화면만 답할 수 있다).
  browserDialogs: boot.browserSurface ? {
    subscribe: (cb) => {
      if (typeof cb !== "function") return () => {};
      const h = (_e, payload) => { try { cb(payload); } catch { /* 화면 쪽 오류가 다리를 끊지 않게 */ } };
      ipcRenderer.on("lively-web:browser-dialog", h);
      ipcRenderer.invoke("lively-web:browser-dialog-ready").catch(() => { /* 구 메인 — 시스템 창 그대로 */ });
      return () => ipcRenderer.removeListener("lively-web:browser-dialog", h);
    },
    answer: (arg) => ipcRenderer.invoke("lively-web:browser-dialog-answer", {
      id: String((arg && arg.id) || ""),
      accept: !!(arg && arg.accept),
      ...(arg && typeof arg.text === "string" ? { text: arg.text.slice(0, 20000) } : {}),
    }),
  } : null,
  // 웹 칸 새 탭(#6305) — 웹 칸 페이지가 새 탭으로 여는 링크를 시스템 브라우저 대신 그 세션 곁칸의 새 웹 탭으로(web/v2/browser-tabs.ts).
  //  subscribe 가 곧 «이 화면이 받는다» 선언이다 — 부른 화면의 게스트만 여기로 오고, 안 부른 화면(구 웹 UI)은 종전대로 시스템 브라우저다.
  //  오는 값은 { guest, url, background } 뿐이고 페이지가 메인에 주는 값은 없다. 있고 없음이 능력 선언이다: 구 앱이면 없어서 웹은 모른 채 둔다.
  browserNewTabs: boot.browserSurface ? {
    subscribe: (cb) => {
      if (typeof cb !== "function") return () => {};
      const h = (_e, payload) => { try { cb(payload); } catch { /* 화면 쪽 오류가 다리를 끊지 않게 */ } };
      ipcRenderer.on("lively-web:browser-new-tab", h);
      ipcRenderer.invoke("lively-web:browser-tabs-ready").catch(() => { /* 구 메인 — 시스템 브라우저 그대로 */ });
      return () => ipcRenderer.removeListener("lively-web:browser-new-tab", h);
    },
  } : null,
  // 암호 관리(#5918) — 이 컴퓨터의 열쇠(메인 desktop/main/vault-device.mjs). 화면은 공개 열쇠 · 서명 · «넣어라» 만 받는다.
  //  ⚠ 값은 이 다리를 지나지 않는다 — fill 은 잠긴 상자를 메인에 넘기고 결과(넣음 · 거절 · 이유)만 받는다. 개인 열쇠는 메인 밖으로 나오지 않는다.
  //  있고 없음이 능력 선언이다: 구 앱이면 없어서 웹은 [이 컴퓨터 등록]을 그리지 않고, AI 의 넣기는 «앱을 업데이트하세요» 로 거절한다.
  browserVault: boot.browserSurface ? {
    identity: () => ipcRenderer.invoke("lively-web:vault-identity"),
    sign: (arg) => ipcRenderer.invoke("lively-web:vault-sign", {
      kind: arg && arg.kind === "register" ? "register" : "request",
      method: String((arg && arg.method) || ""), path: String((arg && arg.path) || ""), body_sha: String((arg && arg.body_sha) || ""),
      member: String((arg && arg.member) || ""), ts: Number(arg && arg.ts) || 0,
    }),
    fill: (arg) => ipcRenderer.invoke("lively-web:vault-fill", {
      id: Number(arg && arg.id) || 0, sealed: (arg && arg.sealed) || null,
      ...(arg && arg.local && typeof arg.local === "object" ? { local: {
        item: String(arg.local.item || ""), key: String(arg.local.key || ""), member: String(arg.local.member || ""),
        keys: Array.isArray(arg.local.keys) ? arg.local.keys.slice(0, 20).map((k) => String(k || "").slice(0, 64)) : [],
        field: String(arg.local.field || ""), policy: String(arg.local.policy || ""), ws: String(arg.local.ws || "").slice(0, 64),
      } } : {}),
    }),
    //  이 컴퓨터에만 두는 개인 로그인 — 값은 앱이 직접 띄우는 창에서만 넣고 본다. 여기로 돌아오는 것은 메타(값 없음) · 서명 · 결과뿐이다.
    //  ws = 화면이 지금 보는 워크스페이스(비면 기본) — 칸은 워크스페이스마다 따로다.
    save: (arg) => ipcRenderer.invoke("lively-web:vault-save", {
      id: Number(arg && arg.id) || 0, member: String((arg && arg.member) || ""), ws: String((arg && arg.ws) || "").slice(0, 64),
      title: String((arg && arg.title) || "").slice(0, 200), message: String((arg && arg.message) || "").slice(0, 600),
      //  미리 채울 사이트(탭이 없을 때만 쓴다 — 사람이 창에서 보고 고친다).
      hosts: Array.isArray(arg && arg.hosts) ? arg.hosts.slice(0, 20).map((h) => String(h).slice(0, 260)) : [],
      icon: String((arg && arg.icon) || "").slice(0, 300000),   // 화면이 이미 보이는 그 사이트의 그림(data 주소) — 메인이 다시 검사한다(vault-site.mjs safeIcon)
    }),
    edit: (arg) => ipcRenderer.invoke("lively-web:vault-edit", { item: String((arg && arg.item) || ""), member: String((arg && arg.member) || ""), ws: String((arg && arg.ws) || "").slice(0, 64), icon: String((arg && arg.icon) || "").slice(0, 300000) }),
    local: (arg) => ipcRenderer.invoke("lively-web:vault-local", {
      member: String((arg && arg.member) || ""), ws: String((arg && arg.ws) || "").slice(0, 64), drop: Array.isArray(arg && arg.drop) ? arg.drop.slice(0, 200).map(String) : [],
    }),
    remove: (arg) => ipcRenderer.invoke("lively-web:vault-remove", { item: String((arg && arg.item) || ""), member: String((arg && arg.member) || ""), ws: String((arg && arg.ws) || "").slice(0, 64) }),
    policy: (arg) => ipcRenderer.invoke("lively-web:vault-policy", {
      item: String((arg && arg.item) || ""), member: String((arg && arg.member) || ""), ws: String((arg && arg.ws) || "").slice(0, 64), ai_policy: String((arg && arg.ai_policy) || ""),
    }),
    //  사람이 웹 칸에서 직접 로그인하면 앱이 «저장할까요?» 를 묻는다 — 화면은 누구의 칸인지만 알리고(context) 저장 뒤 메타를 받는다(onSaved).
    context: (arg) => ipcRenderer.invoke("lively-web:vault-context", {
      on: !!(arg && arg.on), member: String((arg && arg.member) || ""), ws: String((arg && arg.ws) || "").slice(0, 64),
    }),
    onSaved: (cb) => {
      const h = (_e, p) => { try { cb(p); } catch { /* noop */ } };
      ipcRenderer.on("lively-web:vault-saved", h);
      return () => ipcRenderer.removeListener("lively-web:vault-saved", h);
    },
    //  다른 컴퓨터 승인 — 번호는 앱 창에만(이 화면에는 오지 않는다). 화면이 나르는 것은 Y · 확인값 · 잠긴 꾸러미 · 컴퓨터 공개 열쇠뿐이다.
    pair: (arg) => {
      const a = arg && typeof arg === "object" ? arg : {};
      const key = (d) => (d && typeof d === "object" ? {
        key_id: String(d.key_id || "").slice(0, 64), enc_pub: String(d.enc_pub || "").slice(0, 64), sign_pub: String(d.sign_pub || "").slice(0, 64), label: String(d.label || "").slice(0, 120),
      } : null);
      return ipcRenderer.invoke("lively-web:vault-pair", {
        op: String(a.op || "").slice(0, 16), pair_id: String(a.pair_id || "").slice(0, 64), member: String(a.member || ""), ws: String(a.ws || "").slice(0, 64),
        expires_at: String(a.expires_at || "").slice(0, 40), code: String(a.code || "").slice(0, 16),
        peer: key(a.peer), y_a: String(a.y_a || "").slice(0, 64), y_b: String(a.y_b || "").slice(0, 64), mac_b: String(a.mac_b || "").slice(0, 64),
        bundle: a.bundle && typeof a.bundle === "object" ? a.bundle : null,
      });
    },
    //  믿는 컴퓨터끼리의 잠긴 우편 — 서버가 준 우편(inbox)과 연결된 컴퓨터 목록(active)을 넘기면 열 것 · 보낼 것을 돌려준다.
    sync: (arg) => {
      const a = arg && typeof arg === "object" ? arg : {};
      if (a.op === "sent") return ipcRenderer.invoke("lively-web:vault-sync", { op: "sent", token: String(a.token || "").slice(0, 64) });
      return ipcRenderer.invoke("lively-web:vault-sync", {
        op: "sync", member: String(a.member || ""), ws: String(a.ws || "").slice(0, 64),
        inbox: Array.isArray(a.inbox) ? a.inbox.slice(0, 200) : [], active: Array.isArray(a.active) ? a.active.slice(0, 100).map((k) => String(k || "").slice(0, 64)) : [],
      });
    },
  } : null,
  // 앱 업데이트(#1838) — 받아 둔 새 버전을 **웹 UI 가 알고, 그 자리에서 적용**하게 하는 다리.
  //  · 있고 없음이 곧 능력 선언이다: 구 앱 + 새 웹이면 이 객체가 없어 웹은 아무것도 그리지 않는다(브라우저도 같다).
  //  · 값을 넣어 두지 않고 물어보게 한다(get) — preload 는 문서 시작 때 한 번 도는데, 업데이트는 그 뒤에 받아진다.
  //  · onChange 는 **구독 해제 함수**를 돌려준다. 화면이 다시 그려질 때 해제하지 않으면 리스너가 쌓이고,
  //    그만큼 같은 갱신이 여러 번 그려진다(트레이 리스너 누적으로 이미 겪은 자리다 — main.getUpdater 머리말).
  //  ⚠ 인자를 받지 않는다 — 페이지가 정할 값이 하나도 없다. 하는 일은 '이 앱을 다시 시작' 하나뿐이다.
  update: {
    get: () => ipcRenderer.invoke("lively-web:update-state"),
    apply: () => ipcRenderer.invoke("lively-web:update-apply"),
    onChange: (cb) => {
      if (typeof cb !== "function") return () => {};
      const h = (_e, payload) => { try { cb(payload); } catch { /* 화면 쪽 오류가 다리를 끊지 않게 */ } };
      ipcRenderer.on("lively-web:update", h);
      return () => ipcRenderer.removeListener("lively-web:update", h);
    },
  },
});

// ── ③ 커스텀 타이틀바 — frameless 창에서만(리눅스는 네이티브 프레임 그대로 → boot.frameless=false) ──────────
if (boot.frameless) (() => {
  const H = TITLEBAR_H;
  const BAR_ID = "lively-desktop-titlebar";

  /** computed color("rgb(a)…") → "#rrggbb". 투명·못 읽음 = null(호출부가 폴백). */
  const hexOf = (css) => {
    const m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(String(css || ""));
    if (!m) return null;
    if (m[4] !== undefined && parseFloat(m[4]) < 0.5) return null;   // 반투명/투명은 '배경' 이 아니다
    const h = (n) => Math.max(0, Math.min(255, parseInt(n, 10))).toString(16).padStart(2, "0");
    return `#${h(m[1])}${h(m[2])}${h(m[3])}`;
  };
  // 웹이 타이틀바를 가져갔으면 그 요소의 선택자 — 색은 이제 **그 줄**의 배경을 따른다(창 버튼이 그 위에 얹히므로).
  let ownSel = "";
  /** 페이지의 실제 배경·글자색 — body 가 투명하면 html 로, 그래도 없으면 밝은 기본값. */
  const pageColors = () => {
    let bg = null, fg = null;
    try {
      const b = getComputedStyle(document.body), r = getComputedStyle(document.documentElement);
      // 웹이 그린 줄이 있으면 그 배경이 우선 — 없거나(아직 안 그림) 투명이면 페이지 배경으로 폴백한다.
      if (ownSel) { const own = document.querySelector(ownSel); if (own) bg = hexOf(getComputedStyle(own).backgroundColor); }
      bg = bg || hexOf(b.backgroundColor) || hexOf(r.backgroundColor);
      fg = hexOf(b.color) || hexOf(r.color);
    } catch { /* 문서가 아직 없다 */ }
    return { bg: bg || "#ffffff", fg: fg || "#16181d" };
  };

  let raf = 0;
  const apply = () => {
    raf = 0;
    const bar = document.getElementById(BAR_ID);
    if (!bar && !ownSel) return;                 // 아직 안 그렸고 웹도 안 가져갔다 — 볼 것이 없다
    const { bg, fg } = pageColors();
    if (bar) {
      bar.style.background = bg;
      // 경계는 글자색의 아주 옅은 판 — 다크/라이트 어느 쪽에서도 '한 장' 처럼 보이되 면이 갈라져 보이게.
      bar.style.borderBottom = `1px solid color-mix(in srgb, ${fg} 14%, transparent)`;
    }
    // Windows 네이티브 창 버튼(WCO) 색은 메인만 바꿀 수 있다 — 관찰값을 보고한다(맥·비frameless 에선 메인이 무시).
    ipcRenderer.invoke("lively-web:titlebar", { color: bg, symbol: fg }).catch(() => { /* 비치명 */ });
  };
  const schedule = () => { if (!raf) raf = requestAnimationFrame(apply); };

  let layoutStyle = null;   // 본문을 36px 밀어 두는 스타일 — 인수인계 때 이것도 함께 걷는다
  let claimed = false;      // 웹이 이미 가져갔다 — 그러면 우리 띠는 **영영 그리지 않는다**(아래 순서 함정)
  // 테마 관찰 — 색 보고는 우리 띠가 없어도(웹이 가져간 뒤에도) 계속 돌아야 한다(Windows 창버튼 색).
  let observing = false;
  const observe = () => {
    if (observing) return;
    observing = true;
    try { window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", schedule); } catch { /* 구형 */ }
    const mo = new MutationObserver(schedule);
    if (document.documentElement) mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style", "data-theme", "data-ui"] });
    if (document.body) mo.observe(document.body, { attributes: true, attributeFilter: ["class", "style", "data-theme", "data-ui"] });
    window.addEventListener("load", schedule);   // 스타일시트가 늦게 오면 첫 계산이 기본색이다
  };
  const mount = () => {
    // ⚠ 순서 함정: 페이지의 module 스크립트는 DOMContentLoaded **전에** 돈다. 웹이 그때 이미 가져갔다면
    //  여기서 띠를 다시 그리는 순간 타이틀바가 두 겹이 되고 본문이 36px 더 밀린다. 그래서 먼저 본다.
    if (claimed) return;
    if (document.getElementById(BAR_ID) || !document.body) return;
    const style = document.createElement("style");
    style.textContent = [
      // 스트립 자체 — 전면 드래그. 위 몇 px 은 리사이즈 히트존으로 남긴다(no-drag 가 아니라 상단 여백 없이도 OS 가 처리).
      `#${BAR_ID}{position:fixed;top:0;left:0;right:0;height:${H}px;z-index:2147483000;-webkit-app-region:drag;-webkit-user-select:none;user-select:none;box-sizing:border-box}`,
      // 본문을 스트립만큼 내린다. 100vh 로 화면을 채우는 정적 컨테이너(우리 코드 — v2 셸·독립 터미널)는 명시적으로 줄인다.
      `body{margin-top:${H}px !important}`,
      `body[data-ui="v2"],body[data-ui="v2"] #app,#v2-root{height:calc(100vh - ${H}px) !important}`,
      `#ws{height:calc(100vh - ${H}px) !important}`,
      // 클래식 셸의 sticky 상단바는 뷰포트 0 에 붙는다 — 스트립 아래로 내려 겹침을 없앤다.
      `.topbar{top:${H}px !important}`,
    ].join("\n");
    layoutStyle = style;
    document.head ? document.head.appendChild(style) : document.documentElement.appendChild(style);
    const bar = document.createElement("div");
    bar.id = BAR_ID;
    document.body.prepend(bar);
    apply();
    observe();   // 테마 전환 관찰 — OS 다크모드 · 클래스/속성 토글(무엇을 쓰든 배경색 변화로 잡힌다)
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount);
  else mount();

  // ── 인수인계 — 웹이 이 줄을 가져간다 ────────────────────────────────────────
  //  걷는 것은 **우리 띠와 우리가 밀어 둔 본문**뿐이다: 창을 끌 수 있게 하는 책임이 웹으로 넘어가므로,
  //  웹은 자기 줄에 `-webkit-app-region: drag` 를 직접 건다(web/v2/titlebar.ts + 40-v2.css .v2-topbar).
  //  ⚠ 되돌리는 길은 두지 않는다 — 한 창에서 웹이 한 번 가져가면 그 창은 웹 셸이 산다(왔다갔다 하면 그 사이에
  //   드래그 영역이 없는 순간이 생긴다). 새 창은 다시 preload 판으로 시작한다.
  handOver = (sel) => {
    claimed = true;                                   // 아직 안 그렸어도 **앞으로도 안 그린다**(위 순서 함정)
    ownSel = String(sel || "");
    const bar = document.getElementById(BAR_ID);
    if (bar) bar.remove();
    if (layoutStyle) { layoutStyle.remove(); layoutStyle = null; }
    observe();       // mount 를 건너뛰었을 수도 있다 — 색 관찰은 여기서라도 걸어 둔다
    schedule();      // 색 소스가 바뀌었다 — 새 줄의 배경으로 다시 보고
    return true;
  };
})();
