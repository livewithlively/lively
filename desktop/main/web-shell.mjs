// 웹 UI 셸 (#1541) — 데스크톱 창에 **게이트웨이가 서빙하는 웹 UI(/ui/)를 그대로** 싣기 위한 판단 모음(순수).
//
// 왜 이렇게 하나: 화면 코드를 앱에 한 벌 더 두지 않는다. 웹이 곧 앱이다 — 게이트웨이가 갱신되면 앱도 같은 화면을
//  본다(#1719 결정 5 "데스크톱 재사용 규약": 새 셸은 정적 자산 + 해시 라우트 + 상대경로 API + bearer/쿠키뿐이라
//  `BrowserWindow.loadURL(<gateway>/ui/)` 로 충분하다). 앱이 더하는 건 넷뿐이다 —
//   ① 로그인 토큰 주입: CLI 가 받아 둔 `~/.lively/token` 을 그 출처의 localStorage[lively_ui_token] 에 넣는다(웹은 그 키만 본다).
//   ② 창 열기 규칙: 웹이 `window.open`·`target=_blank` 로 여는 것 중 **같은 출처**(터미널 새 창 등)는 앱 안의 새 창으로,
//      바깥(노션·IdP·문서)은 시스템 브라우저로 — 앱 안에 남의 사이트가 뜨지 않게.
//   ③ 창 판정: 로그인돼 있으면(signedInOf) 워크스페이스 창, 아니면 로그인 창 — 창은 그 둘뿐이다(#5965 2026-12-07 «창은 하나»).
//      이 컴퓨터 설정(CLI·키트·노드)이 끝났는지(appReady)는 창을 고르지 않는다 — 워크스페이스 화면 안의 설정 칸이 그 일을 한다.
//   ④ 401 감지: 게이트웨이가 우리 토큰을 거부하면(회수·만료) 로그인 창으로 돌아가 다시 로그인하게 한다.
//
// ⚠ 이 파일엔 Electron 이 없다 — main.mjs 가 이 판정을 그대로 배선하고, desktop-core.test.mjs 가 표로 못박는다.

/**
 * **이 컴퓨터 설정**이 '다 갖춰졌다' 고 보는 조건 — **한 자리**. 트레이·설정 칸(livelyDesktop.computer 의 setup.done)이 전부 이걸 본다.
 *  종전엔 main.mjs·tray-menu.mjs·renderer/app.js 세 곳이 같은 식을 각자 적고 있었다(한 곳이 빠지면 "구 CLI 인데 완료" 같은
 *  거짓 초록불이 났다 — 실측 있었음).
 *  ⚠ 창을 고르는 판정이 아니다(#5965 2026-12-07) — 그건 signedInOf 다. 로그인된 사람은 설정 전에도 워크스페이스 화면을 본다.
 * @param {object} s 상태 스냅샷
 */
export function appReady(s) {
  const st = s || {};
  // ⚠ 계정 로그인(쿠키)만으로 '준비됨' 이라 하지 않는다(#5650) — 그러면 이 PC 에 CLI·키트·노드가 하나도 없어도
  //  설정 칸이 «끝났다» 고 말해 사람은 설치된 줄 안다(0.1.414~0.1.423 클라우드 신규 설치 전부).
  return !!(st.cliFound && !st.cliOutdated && !st.cliBroken && st.loggedIn && st.kitInstalled && !st.tokenRejected);
}

/**
 * 노드 상태 판정 — **한 자리**(#2215). 배지·상세 문구·트레이가 전부 이걸 본다.
 *
 * 왜 한 자리인가: 종전엔 세 곳이 각자 식을 적었고 **실제로 어긋나 있었다** — `renderer/app.js` 의 배지는
 *  `running === null`(못 쟀다)을 «노드 정지됨» 으로 떨어뜨렸는데, 같은 파일의 상세 문구는 «확인하지
 *  못했습니다» 로 그렸다. `appReady` 가 같은 이유로 이미 한 자리에 모여 있다.
 *
 * ★ 두 축을 섞지 않는다:
 *  · `running`   — 이 PC 의 프로세스 실측(true/false/**null=못 쟀다**)
 *  · `connected` — 게이트웨이가 보는 사실(true/false/null=모름)
 *
 * ★ `connected === true` 면 «정지됨» 이라 말하지 않는다. 게이트웨이가 붙어 있다고 보는 것은 그 프로세스가
 *  산다는 강한 증거다 — 로컬 프로브가 못 봐도 그쪽이 이긴다. 실측(2026-08-28, hammurabi): 윈도우 제한
 *  계정에서 프로브가 실패해 `running=false` 가 됐는데 노드는 멀쩡히 붙어 있었고, 화면만 «정지됨» 이었다.
 *
 * @returns {"unregistered"|"running"|"zombie"|"unknown"|"stopped"}
 */
export function nodeStateOf(s) {
  const st = s || {};
  if (!st.nodeRegistered) return "unregistered";
  if (st.nodeConnected === true) return "running";       // 붙어 있다 = 돈다(프로브보다 강한 증거)
  if (st.nodeRunning === true) return st.nodeConnected === false ? "zombie" : "running";
  if (st.nodeRunning === null || st.nodeRunning === undefined) return "unknown";  // 모름 — 정지됐다고 말하지 않는다
  return "stopped";
}

/** 게이트웨이 주소 → 웹 UI 주소. 뒤 슬래시를 정리하고 `/ui/` 를 붙인다(경로 접두가 있는 게이트웨이도 그대로 살린다). 형식이 아니면 null. */
export function webUiUrl(gatewayUrl) {
  const gw = String(gatewayUrl || "").trim().replace(/\/+$/, "");
  if (!/^https?:\/\/[^\s"'`;|&$()<>\\]+$/i.test(gw)) return null;
  return gw + "/ui/";
}

/** 게이트웨이의 **출처**(scheme://host[:port]) — 토큰을 주입할 자리·같은-출처 판정의 기준. 형식이 아니면 null. */
export function webOrigin(gatewayUrl) {
  try { return new URL(String(gatewayUrl || "")).origin; } catch { return null; }
}

/**
 * 못 실은 주소를 사람에게 보일 꼴 — 출처 + 경로만(#5965). 물음표 뒤 · # 뒤는 싣지 않는다.
 *  ⚠ 워크스페이스 창이 싣는 주소엔 일회용 세션 교환 코드(`/api/ui/session/exchange?code=…`)가 있다 — 그 로드가 실패하면
 *   이 글이 오류 대화상자와 기록(logLine → 워크스페이스 화면의 진행 줄)으로 간다. 코드는 거기 어디에도 실리면 안 된다.
 *  http(s) 가 아니거나 읽을 수 없는 주소는 빈 글(무엇을 실으려 했는지 보다 사유가 중요하다).
 */
export function shownUrl(u) {
  try { const x = new URL(String(u || "")); return x.protocol === "https:" || x.protocol === "http:" ? x.origin + x.pathname : ""; } catch { return ""; }
}

/**
 * 앱 창이 다다른 곳이 **이 PC 가 매인 워크스페이스와 다른 워크스페이스**인가(순수, #2215).
 *
 * 왜: 계정 하나가 여러 워크스페이스에 속하는데(1:N) 이 PC 의 로컬 상태는 한 벌이다
 *  (`~/.lively/{gateway-url,token}` + `node-agent.env` + 하네스 MCP). 사람이 웹에서 워크스페이스를 바꾸면
 *  **웹뷰만 옮겨가고 로컬은 그대로**라, 새 워크스페이스에선 이 PC 로 세션을 못 열고 옛 워크스페이스에는
 *  노드가 계속 붙어 있다. 그 어긋남이 조용하면 아무도 모른다 — 그래서 앱이 알아채고 묻는다.
 *
 * 판정은 **게이트웨이 웹 UI(`/ui`)로 간 것만** 센다. CP 홈(`/home`)·로그인·승인 화면은 워크스페이스가
 *  아니라 그 앞단이라, 거기까지 세면 로그인 흐름 도중에 매번 물어보게 된다.
 *
 * @returns {{from: string, to: string} | null} 옮겨갈 곳이 있으면 두 출처, 아니면 null.
 */
export function workspaceDriftFrom(navigatedUrl, gatewayUrl) {
  let u;
  try { u = new URL(String(navigatedUrl || "")); } catch { return null; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (!/^\/ui(\/|$)/.test(u.pathname)) return null;
  const from = webOrigin(gatewayUrl);
  if (!from || u.origin === from) return null;
  return { from, to: u.origin };
}

/**
 * 웹이 새 창을 열려 할 때(`window.open`·`target=_blank`) 어디에 열지.
 *  - "child"    같은 출처의 http(s) → 앱 안의 새 창(터미널 새 창·그래프 등 — 토큰이 같은 localStorage 라 그대로 로그인 상태)
 *  - "external" 다른 출처의 http(s) → 시스템 브라우저(노션 링크·IdP·문서 — 앱 안에 남의 사이트를 두지 않는다)
 *  - "deny"     그 외(javascript:·file:·data: 등) → 열지 않는다
 */
export function openTargetFor(url, gatewayUrl) {
  let u;
  try { u = new URL(String(url || "")); } catch { return "deny"; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return "deny";
  const origin = webOrigin(gatewayUrl);
  return origin && u.origin === origin ? "child" : "external";
}

/** 앱 안에서 다시 들어간 뒤 이 시간 안에 또 로그인 화면으로 보내지면 되풀이하지 않는다. */
export const REENTER_GAP_MS = 30_000;
/**
 * 워크스페이스 화면이 401 을 받아 계정 서버의 로그인 화면으로 가려 한다(web/core.ts showGate) — 앱이 무엇을 할지 (#6924).
 *  종전에는 바깥 주소로 보고 시스템 브라우저를 열었다. 브라우저에 로그인이 살아 있으면 앱에서 보던 화면이 브라우저에 떴다.
 *  - "external" 회사 서버에 직접 로그인한 판 — 앱이 다시 들어갈 계정 세션이 없다(종전 그대로)
 *  - "ignore"   로그아웃했거나 계정을 바꾸는 중이다 — 내려갈 옛 화면의 요청이다
 *  - "reenter"  계정 세션으로 그 워크스페이스에 다시 들어간다
 *  - "stop"     방금 다시 들어갔는데 또 왔다 — 되풀이하지 않고 사유를 말한다
 * @param {{ account:boolean, gateway:string|null, loaded:boolean, last:number, now:number }} o
 *  account = 계정 세션으로 로그인했나 · gateway = 계정으로 보는 워크스페이스 · loaded = 앱이 싣기로 한 화면이 있나 · last = 마지막으로 다시 들어간 때
 */
export function loginBouncePlan({ account, gateway, loaded, last = 0, now }) {
  if (!gateway) return account ? "ignore" : "external";
  if (!loaded) return "ignore";
  return last && now - last < REENTER_GAP_MS ? "stop" : "reenter";
}

/**
 * 로그인돼 있나 — **한 자리**(#5965 2026-12-07 결정 «창은 하나»). 창 선택·트레이·앱 주소가 전부 이걸 본다.
 *
 *  · 계정 세션(계정 서버의 `lvly_sid` 쿠키)이 있거나
 *  · 쓸 수 있는 게이트웨이 로그인(이 컴퓨터의 토큰 + 주소, 게이트웨이가 거부하지 않은 것)이 있으면 로그인된 것이다.
 *
 * ★ `appReady`(이 컴퓨터 설정까지 끝났나)와 **다른 축**이다. 로그인된 사람은 설정을 안 했어도 워크스페이스 화면을 본다 —
 *  이 컴퓨터 설정은 그 화면 안의 설정 칸이다(livelyDesktop.computer). 그래서 여기에 CLI · 키트를 넣지 않는다.
 *  ⚠ 토큰이 거부됐어도 계정 세션이 살아 있으면 로그인된 것이다(둘은 다른 로그인이다 — 계정 세션으로 워크스페이스가 열린다).
 * @param {object} s 상태 스냅샷
 */
export function signedInOf(s) {
  const st = s || {};
  return !!(st.accountLoggedIn || (st.loggedIn && st.gatewayUrl && !st.tokenRejected));
}

/**
 * 시작할 때 어느 창을 보여줄지 — **로그인 여부만** 본다(이 컴퓨터 설정이 끝났는지 · 건너뛰었는지는 보지 않는다).
 *  - 로그인 안 됐으면 로그인 창 — 로그인 자동시작으로 숨겨 떴어도 마찬가지(안 뜨면 "앱이 안 켜진다" 로 보인다).
 *  - 로그인됐고 사람이 직접 켰으면 워크스페이스 창. 로그인 때 자동으로 숨겨 떴으면 아무 창도 안 띄운다(트레이만 — 매 부팅마다 창이 뜨면 방해다).
 * @returns {"signin"|"app"|"none"}
 */
export function startupWindow({ signedIn, startedHidden }) {
  if (!signedIn) return "signin";
  return startedHidden ? "none" : "app";
}
/**
 * 앱을 켜자마자 로그인을 저절로 시작할까(순수) — 설치하고 **처음 연** 사람만이다(#6914 원준 2026-12-27).
 *  그 사람은 방금 브라우저에서 가입하고 앱을 받았다. 로그인하라고 묻지 않고 그 로그인을 받아 온다(main.mjs loginStart "cloud").
 *  두 번째부터는 [로그인하기] 를 누를 때까지 기다린다 — 컴퓨터를 켤 때마다 브라우저가 열리면 안 된다.
 *  회사 서버를 쓰는 컴퓨터(own)도 기다린다 — 계정 서버의 로그인 화면을 열어도 들어갈 곳이 없다.
 */
export function startupLogin({ first, openedBefore, startedHidden, own }) {
  return first === "signin" && !openedBefore && !startedHidden && !own;
}

/**
 * 로그인 상태가 **바뀌었을 때** 창을 어떻게 맞출지(순수). 바뀐 게 없으면 아무 창도 건드리지 않는다(사람이 닫아 둔 창을 되살리지 않는다).
 *  - 로그인이 풀렸고(로그아웃 · 토큰 거부 · 세션 만료) 워크스페이스 창을 보고 있었으면 → 그 창을 내리고 로그인 창("to-signin")
 *  - 로그인 창을 보는 사이 밖에서 로그인됐으면(터미널의 `lively login` 등) → 워크스페이스 창("to-app").
 *    앱의 로그인 흐름이 도는 중(flowBusy)에는 그 흐름이 직접 창을 연다 — 여기서 또 열면 계정 홈과 워크스페이스가 겹쳐 실린다.
 * @returns {"to-signin"|"to-app"|"none"}
 */
export function windowSyncPlan({ was, now, appVisible, signinVisible, flowBusy }) {
  if (was && !now) return appVisible ? "to-signin" : "none";
  if (!was && now) return signinVisible && !flowBusy ? "to-app" : "none";
  return "none";
}

/**
 * 로그인 때 자동으로(숨겨) 떴나. Electron 의 로그인 항목은 플랫폼마다 신호가 다르다 —
 *  macOS 는 getLoginItemSettings().wasOpenedAsHidden / wasOpenedAtLogin, Windows 는 우리가 등록할 때 넣은 `--hidden` 인자.
 *  못 재면 false(사람이 켰다고 본다 — 창을 하나 더 띄우는 쪽이 안 띄우는 쪽보다 낫다).
 */
export function startedHiddenFrom({ platform, argv, loginItem }) {
  if (Array.isArray(argv) && argv.includes("--hidden")) return true;
  if (platform === "darwin") { const li = loginItem || {}; return !!(li.wasOpenedAsHidden || li.wasOpenedAtLogin); }
  return false;
}
/** 로그인 항목 등록 인자 — Windows 는 `--hidden` 으로, macOS 는 openAsHidden 으로 '숨겨 시작' 을 표현한다. */
export const AUTOLAUNCH_ARGS = ["--hidden"];

/**
 * 게이트웨이 응답이 '우리 토큰을 거부했다' 인가 — 그 출처의 `/api/ui/*` 가 401 이면 그렇다.
 *  `/api/ui/login`(비밀번호 틀림)은 토큰과 무관하므로 뺀다. 다른 출처(외부 창) 응답은 우리 소관이 아니다.
 * @param {{url:string,statusCode:number}} d  onHeadersReceived 의 details
 */
export function isTokenRejection(d, gatewayUrl) {
  if (!d || d.statusCode !== 401) return false;
  const gw = String(gatewayUrl || "").trim().replace(/\/+$/, "");
  const url = String(d.url || "");
  if (!gw || !url.startsWith(gw + "/api/ui/")) return false;
  const path = url.slice(gw.length).split(/[?#]/)[0];
  return path !== "/api/ui/login";
}
/** onHeadersReceived 필터 — 그 게이트웨이의 `/api/ui/*` 만 본다(전 요청을 훑지 않는다). */
export function tokenWatchFilter(gatewayUrl) {
  const gw = String(gatewayUrl || "").trim().replace(/\/+$/, "");
  return gw ? { urls: [gw + "/api/ui/*"] } : null;
}

/**
 * 웹 preload 가 시작할 때 메인에게 받는 값 — 토큰은 **그 출처에만** 넣도록 origin 을 함께 준다
 *  (preload 는 그 창이 어디를 싣든 돌므로, 다른 사이트에 우리 토큰을 흘리면 안 된다).
 */
export function webBootPayload({ gatewayUrl, token, appVersion, platform }) {
  return {
    origin: webOrigin(gatewayUrl),
    token: typeof token === "string" && token.trim() ? token.trim() : null,
    appVersion: appVersion || null,
    platform: platform || null,
  };
}

/** 창 기본 크기 — 워크스페이스 창과 로그인 창이 같은 값을 쓴다(#6914). 로그인이 끝나면 같은 자리에서 화면만 바뀐 것처럼 보인다. */
export const APP_WINDOW_DEFAULT = { width: 1280, height: 840 };
export const APP_WINDOW_MIN = { width: 900, height: 600 };
/** 로그인 창 맨 윗줄의 색 — 온보딩 창 뒤 그림의 맨 윗줄과 같다(public/styles/41-onboarding.css #360D37). 윈도우의 창 단추 자리도 이 색이다(안 맞추면 오른쪽 위에 흰 네모가 남는다). */
export const SIGNIN_TOP = { color: "#360D37", symbolColor: "#ffffff" };
/** 로그인 정보가 이만큼 안 넘어오면 «브라우저에서 로그인하세요» 로 바꾼다 — 브라우저에 로그인돼 있으면 보통 그 전에 끝난다. */
export const SIGNIN_OPENING_MS = 8000;

// ── 커스텀 타이틀바 (#1541) ──────────────────────────────────────────────────
// OS 기본 타이틀바를 걷고(frameless) 페이지 위 36px 를 우리 타이틀바로 쓴다. 규약:
//  · Windows: titleBarStyle hidden + **WCO overlay**(네이티브 최소화/최대화/닫기만 남는다) — 버튼 색은 페이지 테마를 따라
//    setTitleBarOverlay 로 맞춘다(다크모드가 웹에 들어오면 저절로 따라온다).
//  · macOS: hiddenInset — 신호등이 페이지 위에 얹힌다(색 개념 없음 — 페이지 배경이 곧 타이틀바 색).
//  · Linux: 손대지 않는다(서버측 장식 없이 frameless 면 이동·리사이즈 UX 가 무너진다 — 있는 척하지 않는다).
// 드래그 영역·색 관찰은 **preload(web.cjs)가 소유**한다 — 웹 레포·게이트웨이 배포와 버전이 어긋나도
//  (구 게이트웨이에 새 앱, 또는 그 반대) 창이 항상 끌리고 색이 항상 맞아야 하기 때문이다.
export const TITLEBAR_HEIGHT = 36;

/** 창 생성 옵션 조각 — 로그인 창·웹 창·자식 창이 전부 같은 규약을 받는다. theme 는 초기 색(페이지 보고가 오기 전)뿐이다. */
export function frameOptions(platform, theme) {
  if (platform === "win32") {
    const dark = theme === "dark";
    return {
      titleBarStyle: "hidden",
      titleBarOverlay: { color: dark ? "#14161a" : "#ffffff", symbolColor: dark ? "#e8eaed" : "#16181d", height: TITLEBAR_HEIGHT },
    };
  }
  if (platform === "darwin") return { titleBarStyle: "hiddenInset" };
  return {};
}

/** 이 플랫폼에서 frameless(=preload 가 타이틀바를 그려야 하는가). Linux 는 false — 네이티브 프레임 그대로. */
export function framelessOn(platform) { return platform === "win32" || platform === "darwin"; }

/**
 * preload 의 색 보고 → Windows setTitleBarOverlay 인자. **#RRGGBB 만** 받는다(렌더러발 값이므로 형태를 강제 —
 *  잘못된 값이면 null, 조용히 무시된다). Windows 외 플랫폼에선 호출부가 부르지 않는다.
 */
export function titlebarOverlayPatch(input) {
  const hex = (v) => (typeof v === "string" && /^#[0-9a-fA-F]{6}$/.test(v) ? v : null);
  const color = hex(input?.color), symbolColor = hex(input?.symbol);
  if (!color || !symbolColor) return null;
  return { color, symbolColor, height: TITLEBAR_HEIGHT };
}

/**
 * 설치(setup) 성공 직후 이어서 할 일 (#1541) — 설치의 끝은 "이 PC 가 노드로 돈다"까지다(프로젝트 제목이 그거다).
 *  새 PC 에서 setup 만 끝내고 노드는 사람이 [노드 시작]을 눌러야 했던 단차를 없앤다(실측 2026-08-20 원준 맥).
 *  이미 돌고 있으면 건드리지 않는다(재온보딩·재로그인이 멀쩡한 노드를 재시작하지 않게).
 *
 * ★ **매니지드·셀프호스트를 가리지 않는다**(#2044 결정, 상민). 배포 모양으로 분기하지 않는 이유: 이 앱을 깐
 *  사람은 어느 쪽이든 "이 PC 가 라이블리에 붙는다"를 기대하고, 분기하면 그 기대가 배포 종류에 따라 갈린다.
 *  매니지드에서 이게 조용히 실패하던 원인(노드 WS 가 테넌트 컨텍스트 밖)은 코어에서 고쳤다 —
 *  src/node/registry-scope.ts 머리말. 여기서 조건을 붙여 증상을 가리는 쪽으로 가지 마라.
 * ★ 단 하나의 예외 (#2592): **이 컴퓨터가 게이트웨이가 도는 그 박스일 때.** 그때 노드를 세우면 그 노드는
 *  게이트웨이와 같은 tmux 를 보고 중앙 세션을 자기 것으로 보고한다 — 접속이 노드 릴레이로 새고 목록에 거짓
 *  좌표가 붙는다(dev 실측 2026-09-03). 배포 모양(매니지드/셀프호스트)이 아니라 **이 기계에 대한 사실**로
 *  갈리므로 위 원칙과 어긋나지 않는다. 모름(null·undefined)은 시작 쪽이다 — 확답일 때만 건너뛴다.
 * @returns "node-start" | null
 */
export function nextAfterSetup(state) {
  if (state && state.nodeSelfBox === true) return null;
  if (state && state.nodeRunning) return null;
  return "node-start";
}

/**
 * 알림 클릭 → 웹 창을 그 화면(해시)으로 보낸다 (#3896). 창이 아니라 **webContents 하나만** 받는다 — 판정을 표로 못박으려고.
 *
 * ★ 기다릴지는 `isLoadingMainFrame()` 으로 정한다 — `isLoading()` 이 아니다. electron.d.ts 가 둘을 가른다: 앞의 것은
 *  "본문 문서(액자 말고)가 싣는 중인가", 뒤의 것은 "어느 프레임이든 싣는 중인가". 종전 코드는 `isLoading()` 이 참이면
 *  `did-finish-load` 를 기다렸는데 그 이벤트는 **본문 문서만** 낸다. 세션 화면은 터미널을 액자로 실으므로, 그 액자가 싣는
 *  순간 누른 클릭은 본문이 이미 다 실려 있어 **다시 오지 않을** 이벤트를 기다리다 사라졌다.
 * · 싣는 중에 누르면 갈 곳을 **하나만** 기억한다(마지막 클릭). 누를 때마다 리스너를 쌓으면 한참 뒤 다른 로드에서 옛 클릭이 튀어나온다.
 * · 지금 가는 클릭은 기다리던 옛 클릭을 지운다 — 다음 로드가 그 옛 화면으로 되돌리지 않게.
 * · 본문 로드가 실패하거나 창이 닫히면 기억을 버린다(`failed`) — 나중에 성공한 로드가 옛 클릭으로 사람을 끌고 가면 안 된다.
 * · ★ `loaded` 는 did-finish-load **와** did-stop-loading 두 자리에서 부른다(#4054). did-finish-load 시점엔
 *   isLoadingMainFrame() 이 아직 참이라(실측 43.3.0 — 실제 웹 화면에선 50ms 넘게) 그 틈의 클릭은 대기로 가고,
 *   그 대기를 풀 did-finish-load 는 다시 오지 않는다. 멈춘 순간(did-stop-loading)이 그것을 푼다(verify-notify-click R6).
 * @returns {{ open(wc: object, hash: string): "now"|"pending"|"skip", loaded(wc: object): boolean, failed(): void }}
 */
export function createHashNav() {
  let pending = null;
  const alive = (wc) => !!wc && !(typeof wc.isDestroyed === "function" && wc.isDestroyed());
  const go = (wc, hash) => {
    try {
      const p = wc.executeJavaScript(`location.hash = ${JSON.stringify(hash)}`);
      if (p && typeof p.catch === "function") p.catch(() => { /* 그 사이 문서가 바뀌었다 */ });
    } catch { /* 그 사이 창이 사라졌다 */ }
  };
  return {
    open(wc, hash) {
      if (!hash || !alive(wc)) return "skip";
      //  isLoadingMainFrame 이 없는 판(구 Electron·가짜 객체)이면 isLoading 으로 잰다 — 종전 판정으로 물러설 뿐 더 나빠지지 않는다.
      const mainLoading = typeof wc.isLoadingMainFrame === "function" ? wc.isLoadingMainFrame() : !!(wc.isLoading && wc.isLoading());
      if (mainLoading) { pending = hash; return "pending"; }
      pending = null;
      go(wc, hash);
      return "now";
    },
    loaded(wc) {
      if (!pending) return false;
      const hash = pending;
      pending = null;
      if (!alive(wc)) return false;
      go(wc, hash);
      return true;
    },
    failed() { pending = null; },
  };
}
