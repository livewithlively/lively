// 브라우저 서피스 (#1829) — 앱 안에서 **임의의 웹**을 띄우기 위한 판단 모음(순수).
//
// 왜 별도 파일인가: web-shell.mjs 는 "게이트웨이의 /ui/ 를 앱 창에 싣는" 규약이고, 여기는 정반대다 —
//  **남의 사이트를 일부러 들이는** 규약이다. 신뢰 등급도, 이동 규칙도, 저장소도 다르므로 섞지 않는다.
//
// 왜 필요한가: 앱 계층(#1780)의 "웹" 앱처럼 임의 웹을 앱 안에서 보려는 화면이 있는데, `<iframe>` 은 사이트가 세운
//  `X-Frame-Options` / CSP `frame-ancestors` 에 막힌다. 실측(Electron 43.4.1 / Chromium 150 — 지식
//  embed-real-browser-in-app-xfo-measured-2026-08): `X-Frame-Options: deny` 인 github.com 이
//   · `<iframe>`          → 차단 ("Framing … violates … frame-ancestors 'none'")
//   · `<webview>`         → **통과** (본문 5,796자 실제 렌더)
//   · `WebContentsView`   → **통과** (본문 5,455자)
//  통과하는 둘은 **중첩 브라우징 컨텍스트가 아니라 별도 WebContents** 라 애초에 그 검사의 대상이 아니다.
//  ⚠ Electron 문서는 `<webview>` 를 "out-of-process iframe 으로 구현" 이라 적어 막힐 것처럼 읽히지만 실측은 통과다.
//   문서 표현을 근거로 배제하지 말 것. `<webview>` 를 고른 이유는 **DOM 요소**라 레이아웃·스크롤·z-order 가 공짜이기
//   때문이다(WebContentsView 는 네이티브 레이어라 우리 팝오버가 그 밑에 깔린다). 공식 권고는 WebContentsView 이므로
//   `<webview>` 가 깨지면 그쪽으로 후퇴한다 — 둘 다 통과하므로 후퇴해도 기능은 유지된다.
//
// 그래서 이 능력은 **데스크톱만** 줄 수 있다. 웹 코드는 `window.livelyDesktop.browserSurface` 로 능력을 감지해,
//  없으면 '새 탭으로 열기' 로 접는다(web/v2/browser-surface.ts).
//
// ⚠ 여기 실리는 건 남의 사이트다 — 웹 UI(우리 게이트웨이)와 같은 신뢰 등급이 아니다. 그래서 셋을 강제한다:
//   ① **파티션을 가른다** — 우리 토큰이 든 저장소와 섞지 않는다.
//   ② **preload 를 뗀다** — 토큰 주입 preload(web.cjs)가 남의 사이트에서 돌면 그 자리에서 토큰이 샌다.
//   ③ **node·격리 설정을 페이지가 못 정하게 한다** — `<webview>` 는 태그 속성으로 nodeintegration 을 켤 수 있다.
//      웹 UI 의 XSS 한 방이 그걸 켜면 원격 페이지가 이 PC 에서 코드를 돌린다. 값은 페이지가 아니라 여기가 정한다.
//
// ⚠ 이 파일엔 Electron 이 없다 — main.mjs 가 배선하고 desktop-core.test.mjs 가 표로 못박는다(web-shell 과 같은 규율).

/** 브라우저 서피스 계약 버전 — 웹이 `browserSurface.version` 으로 능력을 감지한다(없으면 폴백). */
export const BROWSER_SURFACE_VERSION = 1;

/** 남의 사이트 전용 저장소 — 게이트웨이 세션(토큰이 든 기본 파티션)과 절대 섞지 않는다. */
export const BROWSER_SURFACE_PARTITION = "persist:lively-browser";

// ── «AI 웹 칸» 표시(#6238 · 상민 2026-12-14) ─────────────────────────────────────
//  이 칸은 사람과 AI 가 같이 쓴다. 사람이 여기서 라이블리에 로그인하면 그 웹 세션이 칸에 남고, AI 는 칸을 browser_* 로 움직인다 —
//   서버의 «웹 로그인 세션 = 사람» 판정이 AI 손에서도 참이 된다. 그래서 이 칸에서 **라이블리 주소로 가는** 요청에 표시 머리줄을 붙이고,
//   서버(src/auth/ai-surface.ts)는 그 표시가 붙은 세션을 «사람만» 하는 일에서 사람으로 보지 않는다. 화면을 띄워 보는 것은 그대로다.
//  남의 사이트에는 붙이지 않는다(그 사이트에 «라이블리 AI 칸» 이라는 표지를 흘리지 않고 · 낯선 머리줄로 봇 판정을 부르지 않게 — 위 UA 머리말과 같은 조심).
export const AI_SURFACE_HEADER = "x-lively-surface";
/** 이 칸에서 «라이블리 주소» 로 익힐 쿠키 이름 — 워크스페이스 웹 세션 · 계정 서버 세션. */
export const LIVELY_SESSION_COOKIE_NAMES = Object.freeze(["lively_sess", "lvly_sid"]);
/** **순수** — 쿠키의 도메인 → 익힐 호스트 이름(앞 점 · IPv6 괄호를 뗀다). 라이블리 세션 쿠키가 아니면 null. */
export function learnedHostOf(cookie) {
  if (!cookie || !LIVELY_SESSION_COOKIE_NAMES.includes(cookie.name)) return null;
  const d = String(cookie.domain || "").replace(/^\./, "").replace(/^\[|\]$/g, "").toLowerCase();
  return d || null;
}
const hostOfUrl = (u) => { try { return new URL(String(u || "")).hostname.toLowerCase(); } catch { return ""; } };
/**
 * **순수** — 이 요청에 «AI 웹 칸» 표시를 붙이나. 라이블리 주소(이 앱이 아는 워크스페이스 주소 · 계정 서버와 그 아래)일 때만 참.
 * @param {string} url  요청 주소(http · https · ws · wss)
 * @param {{ gateways?: Array<string|null|undefined>, cloudUrl?: string|null, learnedHosts?: Set<string>|null }} o
 */
export function surfaceMarkTarget(url, { gateways = [], cloudUrl = null, learnedHosts = null } = {}) {
  let host = "";
  try {
    const u = new URL(String(url || ""));
    if (!/^(https?|wss?):$/.test(u.protocol)) return false;
    host = u.hostname.toLowerCase();
  } catch { return false; }
  if (!host) return false;
  //  이 칸에 라이블리 로그인 쿠키를 가진 주소(앱이 그 칸의 쿠키에서 익힌다 — main.mjs) — 앱이 아는 이름과 다른 이름
  //   (localhost · 127.0.0.1 · 사내 IP · 별칭)으로 연 회사 서버도 여기서 잡힌다(격리 리뷰 2026-12-14).
  if (learnedHosts && typeof learnedHosts.has === "function" && learnedHosts.has(host.replace(/^\[|\]$/g, ""))) return true;
  for (const g of gateways) { const h = hostOfUrl(g); if (h && h === host) return true; }
  const cloud = hostOfUrl(cloudUrl);
  return !!cloud && (host === cloud || host.endsWith(`.${cloud}`));
}

/**
 * `<webview>` 에 **강제로** 덮어쓸 설정. 페이지가 태그 속성으로 무엇을 적었든 이 값이 이긴다(머리말 ③).
 *  preload 는 여기 없다 — Object.assign 으로는 지울 수 없어 호출부가 `delete` 한다(WEBVIEW_DROPPED_PREFS).
 */
export const WEBVIEW_FORCED_PREFS = Object.freeze({
  nodeIntegration: false,
  nodeIntegrationInSubFrames: false,
  contextIsolation: true,
  sandbox: true,
  webSecurity: true,
  allowRunningInsecureContent: false,
  experimentalFeatures: false,
  webviewTag: false, // 서피스 안에서 또 서피스를 열지 못하게(중첩으로 이 격리를 우회하는 길 차단)
  // 새 창은 페이지(webview 의 allowpopups 속성)가 아니라 **메인의 setWindowOpenHandler** 가 정한다(#5025).
  //  속성이 없으면 Electron 이 window.open 을 처리기에 넘기기도 전에 null 로 끝낸다(v43.3.0 electron_browser_client.cc
  //  CanCreateWindow — disablePopups). 구글 «팝업 로그인» 이 눌러도 반응 없던 원인이다. 열지 말지는 surfaceWindowOpenTarget.
  disablePopups: false,
});

/** assign 이 아니라 **지워야** 하는 것들 — 값이 undefined 여도 키가 있으면 Electron 이 그걸 쓴다. */
export const WEBVIEW_DROPPED_PREFS = Object.freeze(["preload", "preloadURL"]);

/**
 * 앱이 준비되기 **전에** 거는 Chromium 스위치 — 창이 가려지거나 다른 데스크톱 공간에 있어도 «숨김»으로 치지 않는다(#4993).
 *  왜: AI 가 쓰는 웹 칸은 사람이 다른 공간에서 일할 때(전체 화면 게임 등) 돈다. 그 사이 새로 연 페이지는 창이 숨김으로 쳐져
 *  한 번도 그려지지 않아 화면 찍기가 끝나지 않았다(실측 2026-10-25 상민님 앱). 같은 조건 13차 실측(Electron 43.3.0):
 *  스위치 없이는 렌더러 capturePage · 메인 capturePage(stayHidden 포함) · CDP · 창/게스트 backgroundThrottling 끄기 **8가지 모두 실패**,
 *  스위치를 걸면 8가지 모두 새 페이지가 22~461ms 에 찍혔다.
 *  ⚠ 대가: 가려진 창도 «보임»이라 그동안 웹 UI 의 숨김 절전(document.hidden)이 안 걸린다. 트레이로 닫거나 최소화한 창은 그대로 숨김이다.
 */
export const OCCLUDED_WINDOW_SWITCH = "disable-backgrounding-occluded-windows";

/**
 * 앱 안에서 열지 않고 **시스템 브라우저로 넘길** 서비스 — Widevine DRM 이 필요한 유료 스트리밍.
 *  실측: 순정 Electron 은 `com.widevine.alpha` 만 NotSupportedError 다(EME 자체와 H.264 는 멀쩡하고 CDM 만 없다).
 *  유튜브는 EME 를 아예 안 쓰므로 여기 없다 — 실측으로 그냥 재생된다(readyState 4, 재생 진행 확인).
 *  넘기지 않으면 사용자는 검은 화면만 보고 이유를 모른다. 밖으로 넘기는 편이 정직하다.
 */
export const DRM_HANDOFF_HOSTS = Object.freeze([
  "netflix.com",
  "disneyplus.com",
  "primevideo.com",
  "max.com",
  "hbomax.com",
  "wavve.com",
  "tving.com",
  "watcha.com",
  "coupangplay.com",
  "open.spotify.com",
  "music.apple.com",
  "tv.apple.com",
]);

/** host 가 목록의 도메인이거나 그 하위 도메인인가 — `a.b.com` 은 `b.com` 에 걸리고 `xb.com` 은 안 걸린다. */
export function hostMatches(host, list) {
  let h = String(host || "").toLowerCase();
  while (h.endsWith(".")) h = h.slice(0, -1); // 루트 표기(`a.com.`)를 정규화
  if (!h) return false;
  return (list || []).some((d) => h === d || h.endsWith("." + d));
}

/**
 * 브라우저 서피스 **안에서의** 이동 판정. web-shell 의 openTargetFor 와 규칙이 정반대다 —
 *  거긴 "남의 사이트를 앱에 들이지 않는다" 이고, 여긴 **남의 사이트를 보는 게 목적**이다.
 *   - "allow"    http(s) → 서피스 안에서 그대로 (이게 이 기능의 존재 이유다)
 *   - "external" DRM 서비스 · `mailto:`·`tel:` 처럼 OS 가 다룰 스킴 → 시스템에 넘긴다
 *   - "deny"     그 외(`javascript:`·`file:`·`data:` 등) → 열지 않는다
 */
export function surfaceNavTarget(url) {
  let u;
  try {
    u = new URL(String(url || ""));
  } catch {
    return "deny";
  }
  if (u.protocol === "mailto:" || u.protocol === "tel:") return "external";
  if (u.protocol !== "http:" && u.protocol !== "https:") return "deny";
  return hostMatches(u.hostname, DRM_HANDOFF_HOSTS) ? "external" : "allow";
}

/**
 * 웹 칸이 동시에 띄울 수 있는 팝업 창 수. Electron 엔 크롬의 팝업 차단기(사람이 누르지 않은 팝업 거르기)가 없어서,
 *  상한이 없으면 광고 페이지가 창을 끝없이 쏟을 수 있다. 로그인 팝업은 한 번에 하나라 넉넉하다.
 */
export const SURFACE_POPUP_LIMIT = 4;

/**
 * 새 창 요청이 **탭 성격**인가 — 브라우저라면 새 탭으로 여는 것들 (#6305).
 *  · "foreground-tab"  target=_blank 링크 · 기능 문자열 없는 window.open(noopener·noreferrer 만 있어도 이쪽이다 — 크로미움은
 *                      그 둘을 «창 모양» 으로 치지 않는다)
 *  · "background-tab"  ⌘/Ctrl+클릭 · 가운데 클릭
 *  · "new-window" 인데 기능 문자열이 없다 — Shift+클릭(OpenURLFromTab). 크롬은 새 창이지만 웹 칸엔 창이 없다(주소줄 없는 창만 남는다) → 탭.
 *  disposition 문자열은 Electron 이 준다(v43.3.0 electron_api_web_contents.cc). 그 밖(default · other · 낯선 값)은 탭이 아니다.
 */
export function surfaceTabDisposition(disposition, features) {
  if (disposition === "foreground-tab" || disposition === "background-tab") return true;
  return disposition === "new-window" && !String(features || "").trim();
}

/**
 * 웹 칸 안에서 **새 창**(window.open · target=_blank)을 어디서 열지 (#5025 · #6305).
 *   - "popup"    앱 안의 작은 창으로 연다 — **opener 관계가 산다**. 구글·애플·마이크로소프트의 «팝업 로그인» 은 그 창이
 *                로그인 결과를 opener 로 돌려준다(postMessage). 시스템 브라우저로 넘기면 결과가 돌아올 길이 없다.
 *   - "tab"      그 웹 칸 탭의 세션 곁칸에 **새 웹 탭**으로 연다(#6305) — 같은 저장소(파티션)라 로그인 상태가 이어진다.
 *   - "external" 시스템 브라우저로 넘긴다
 *   - "deny"     열지 않는다
 *
 * 앱 안 창(popup)은 **스크립트가 창 기능을 주고 연 팝업**뿐이다 — disposition "new-window" 에 기능 문자열이 있을 때.
 *  탭 성격(surfaceTabDisposition)은 화면이 새 탭을 받는다고 알렸으면(tabs) 웹 칸의 새 탭으로, 아니면(구 웹 UI · 팝업 창 안)
 *  종전대로 시스템 브라우저로 보낸다. 종전엔 늘 시스템 브라우저였다 — 웹 칸에서 시작한 로그인(이메일 인증 링크 등)이 다른
 *  브라우저에서 열려 로그인 상태가 갈라졌다(상민 2026-12-15: 프로톤 메일의 Claude 로그인 버튼이 크롬으로 열렸다).
 *  탭으로 여는 건 http(s)뿐 — DRM 서비스 · mailto · tel 은 종전대로 밖으로, 빈 창 · 열 수 없는 스킴은 거부.
 *  열지 말지의 빈도·포커스 판정은 surfaceOpenGate.
 *  빈 주소(about:blank)는 «창을 먼저 열고 주소는 나중에 넣는» 흔한 모양이라 팝업으로는 받고, 탭·시스템 브라우저로는 안 보낸다.
 * @param {{ url?: string, disposition?: string, features?: string, openPopups?: number, tabs?: boolean }} [o]
 *   tabs — 그 웹 칸을 품은 화면이 새 탭을 받는다고 알렸나(메인이 정한다 · 엄격히 true 일 때만)
 */
export function surfaceWindowOpenTarget({ url, disposition, features, openPopups = 0, tabs = false } = {}) {
  const raw = String(url || "").trim();
  const blank = !raw || /^about:blank(?:[?#]|$)/i.test(raw);
  if (disposition === "new-window" && String(features || "").trim()) {
    const t = blank ? "allow" : surfaceNavTarget(raw);
    if (t !== "allow") return t;
    return openPopups >= SURFACE_POPUP_LIMIT ? "deny" : "popup";
  }
  const nav = surfaceNavTarget(raw);
  if (nav === "deny") return "deny";
  if (nav === "allow" && tabs === true && surfaceTabDisposition(disposition, features)) return "tab";
  return "external";
}

/**
 * 웹 칸 새 탭 요청(#6305) — 메인이 그 게스트를 품은 화면에 보내는 꼴. 화면은 guest(그 탭의 webContents id)로 어느 세션의
 *  어느 탭에서 왔는지 찾고, 그 옆에 새 웹 탭을 세운다. ⌘/가운데 클릭(background-tab)만 켜지 않고 둔다(브라우저 관례).
 */
export function surfaceTabRequest({ guest, url, disposition } = {}) {
  return { guest: Number(guest) || 0, url: String(url || ""), background: disposition === "background-tab" };
}

/** 팝업 창의 최소 크기 — 이보다 작으면 사람이 못 보고 못 닫는다(1×1 창 같은 속임수). */
export const SURFACE_POPUP_MIN_SIZE = Object.freeze({ width: 320, height: 240 });

/**
 * 팝업 창의 BrowserWindow 설정을 **우리가** 짓는다 (#5025). Electron 은 window.open 의 기능 문자열에서 frame·modal·show·
 *  alwaysOnTop·skipTaskbar·closable·focusable·transparent·opacity·x·y·width·height·titleBarStyle 등을 읽어 창 설정에 섞는다
 *  (v43.3.0 parse-features-string.ts allowedWindowOptions → guest-window-manager.ts). 그대로 쓰면 남의 페이지가 «닫기 없는
 *  모달 창(주인 창이 막힌다)» · «보이지 않는 창» · «화면 밖·화면보다 큰 창» 을 만든다.
 *  그래서 **기본 거부**다 — 받는 건 크기뿐이고 그것도 작업 영역 안으로 줄인다. 위치는 작업 영역 가운데. 나머지는 전부 고정값.
 * @param {object} requested Electron 이 섞은 설정(페이지의 기능 문자열 포함)
 * @param {{x:number,y:number,width:number,height:number}} area 주인 창이 있는 화면의 작업 영역
 */
export function surfacePopupWindowSpec(requested, area) {
  const r = requested || {};
  const a = area && area.width > 0 && area.height > 0 ? area : { x: 0, y: 0, width: 1280, height: 800 };
  const num = (v, d) => (typeof v === "number" && Number.isFinite(v) ? v : d);
  const width = Math.round(Math.min(Math.max(num(r.width, 800), SURFACE_POPUP_MIN_SIZE.width), a.width));
  const height = Math.round(Math.min(Math.max(num(r.height, 600), SURFACE_POPUP_MIN_SIZE.height), a.height));
  return {
    width,
    height,
    x: Math.round(a.x + (a.width - width) / 2),
    y: Math.round(a.y + (a.height - height) / 2),
    show: true,
    frame: true,          // 남의 사이트는 우리 타이틀바를 그리지 않는다 — 테두리를 걷으면 닫을 자리가 없다
    thickFrame: true,
    modal: false,         // parent 와 같이 오면 주인(라이블리) 창이 막힌다
    alwaysOnTop: false,
    skipTaskbar: false,
    closable: true,
    movable: true,
    resizable: true,
    focusable: true,
    minimizable: true,
    maximizable: true,
    fullscreenable: false,
    transparent: false,
    opacity: 1,
    hasShadow: true,
    enableLargerThanScreen: false,
    hiddenInMissionControl: false,
    autoHideMenuBar: true,
    backgroundColor: "#ffffff",
  };
}

/** 팝업을 닫으면 주인 창으로 돌아간다. 이미 다른 창에 초점이 갔으면 그 창을 그대로 둔다. */
export function restoreSurfacePopupOwner(owner, focused) {
  if (!owner || owner.isDestroyed() || (focused && focused !== owner)) return;
  if (owner.isMinimized()) owner.restore();
  owner.show();
}

/**
 * 팝업 창 webContents 의 격리 — 웹 칸과 같다. 부를 때마다 **새 객체**다(Electron 이 넘겨받은 값에 써 넣을 수 있다).
 *  · setWindowOpenHandler 의 overrideBrowserWindowOptions.webPreferences 는 페이지가 못 바꾸는 쪽이다(기능 문자열 < 부모 < 이것).
 *  · 파티션도 웹 칸 것 — window.open 으로 연 창은 opener 저장소에서 태어나지만, opener 없이 새로 만드는 창은 이 값이 없으면
 *    **기본 파티션(우리 토큰이 든 저장소)** 에 남의 사이트가 뜬다.
 *  · preload 키는 아예 두지 않는다 — 값이 undefined 여도 키가 있으면 Electron 이 그걸 쓴다(WEBVIEW_DROPPED_PREFS).
 */
export function surfacePopupWebPreferences() {
  return { ...WEBVIEW_FORCED_PREFS, partition: BROWSER_SURFACE_PARTITION };
}

/** 새 창 문(surfaceOpenGate)의 정책값 — 10초 안 3번(구글 버튼 연타·두 번 누름은 통과) · 1분에 12번. */
export const SURFACE_OPEN_BURST = 3;
export const SURFACE_OPEN_BURST_MS = 10_000;
export const SURFACE_OPEN_PER_MINUTE = 12;

/**
 * 새 창(앱 안 팝업이든 시스템 브라우저든)을 지금 열어도 되는가 (#5025).
 *  Electron 엔 크롬의 팝업 차단기가 없고, 처리기엔 «사람이 눌렀나» 가 오지 않는다(HandlerDetails 에 없다 · input-event 는
 *  주 프레임만 봐서 구글 버튼 같은 다른 출처 iframe 클릭을 못 센다). 그래서 그 대신 둘을 본다 —
 *   ① 사람이 그 앱 창을 쓰고 있다(주인 창 포커스): 뒤에 깔린 창·AI 혼자 도는 탭이 사람 화면에 창을 띄우지 않는다.
 *   ② 빈도: 10초 안 3번 · 1분에 12번까지 — 막 열어 대는 페이지가 창·시스템 브라우저 탭을 쏟지 못한다.
 *  기록은 탭 가족 단위로 둔다(createOpenLedger) — 팝업마다 따로 세면 팝업이 또 여는 사슬이 상한을 피한다.
 * @param {{hostFocused: boolean, recent?: number[], now: number}} p recent = 그 가족이 최근 연 시각들(앞 판정의 반환값)
 * @returns {{ok: boolean, recent: number[]}} recent 는 1분 안의 기록만 남기고, 열었으면 now 를 더한다
 */
export function surfaceOpenGate({ hostFocused, recent, now } = {}) {
  const t = Number(now);
  const kept = (Array.isArray(recent) ? recent : []).filter((v) => typeof v === "number" && Number.isFinite(v) && v <= t && t - v < 60_000);
  if (!hostFocused || !Number.isFinite(t)) return { ok: false, recent: kept };
  const burst = kept.filter((v) => t - v < SURFACE_OPEN_BURST_MS).length;
  if (burst >= SURFACE_OPEN_BURST || kept.length >= SURFACE_OPEN_PER_MINUTE) return { ok: false, recent: kept };
  return { ok: true, recent: [...kept, t] };
}

/**
 * 새 창 문의 기록 장부 — **탭 가족**(처음 연 웹 칸 탭 + 거기서 이어 열린 팝업들) 단위로 센다 (#5025 격리 리뷰).
 *  팝업마다 따로 세면 팝업이 또 팝업을 여는 사슬이 매번 빈 기록으로 시작해 상한이 무력해진다(리뷰 모델: 60초에 80번).
 *  열쇠는 webContents 객체(WeakMap) — 닫힌 창의 기록은 저절로 사라진다. webContents 가 아니면 열지 않는다(실패 닫힘).
 */
export function createOpenLedger() {
  const familyOf = new WeakMap();
  const history = new WeakMap();
  const isKey = (wc) => !!wc && (typeof wc === "object" || typeof wc === "function");
  const family = (wc) => {
    let f = familyOf.get(wc);
    if (!f) { f = {}; familyOf.set(wc, f); }
    return f;
  };
  return {
    /** child(팝업 webContents)를 parent(그 팝업을 연 webContents)의 가족으로 넣는다. */
    adopt(child, parent) {
      if (isKey(child) && isKey(parent)) familyOf.set(child, family(parent));
    },
    /** 지금 열어도 되는가 — 되면 그 가족의 기록에 남긴다. */
    check(wc, { hostFocused, now } = {}) {
      if (!isKey(wc)) return false;
      const f = family(wc);
      const g = surfaceOpenGate({ hostFocused, recent: history.get(f), now });
      history.set(f, g.recent);
      return g.ok;
    },
  };
}

/**
 * 팝업 창 제목 — 앞에 **실제 출처(호스트)** 를 붙인다. 팝업엔 주소줄이 없어서, 남의 페이지가 그럴듯한 로그인 화면을 띄워도
 *  어디인지 보이게 한다(크롬도 팝업엔 출처를 보인다). 빈 창(about:blank)은 «빈 창» 이라고만 붙인다 — 그 창을 누가 썼는지는
 *  제목만으론 알 수 없다. opener(최상위 페이지)의 호스트를 빌리면, 믿을 만한 페이지 안의 남의 iframe 이 연 빈 창이 그 페이지
 *  이름을 달고 선다(격리 리뷰 3차). 스크립트가 빈 창에 쓴 거짓 제목도 «빈 창 — …» 으로 서서 출처 없이 서지 않는다.
 */
export function surfacePopupTitle(url, title) {
  let host = "";
  try {
    const x = new URL(String(url || ""));
    if (x.protocol === "http:" || x.protocol === "https:") host = x.host;
  } catch { /* 깨진 주소 — 호스트 없음 */ }
  const label = host || "빈 창";
  const t = String(title || "").trim();
  return t && t !== label ? `${label} — ${t}` : label;
}

// ── UA — 스톡 Electron UA 를 그대로 둔다(고쳐 쓰지 않는다) ─────────────────────────────────
//  #5023: 서피스 세션의 UA 문자열을 재작성하면(Electron·앱 토큰 제거) Cloudflare Turnstile 이 600010
//   («Security check failed. Please try refreshing or using a different browser.») 으로 막는다 —
//   UA 문자열과 클라이언트 힌트(sec-ch-ua)가 어긋나 위장으로 읽히기 때문이다. 네이티브 UA 그대로면 통과한다.
//   외부 최소재현 2건이 같은 결론: akriaueno/electron-turnstile-repro("the UA string ... alone flips the
//   outcome · native UA passes, any rewrite fails") · stablyai/orca#18749("Keep the stock Electron UA").
//   같은 조사에서 window.chrome·navigator.webdriver 위장은 **그 자체가 봇 signature** 라 하지 않는다.
//  그래서 예전 cleanUserAgent(보험용 토큰 제거)를 폐지하고 main.mjs 의 setUserAgent 호출을 뗐다.
//  ⚠ 앞으로도 UA 를 바꾸지 말 것. 꼭 신원을 숨겨야 하면 UA 문자열만 바꾸지 말고 CDP(Network.setUserAgentOverride)로
//   userAgentMetadata(sec-ch-ua)까지 함께 맞춰야 한다 — 안 그러면 Turnstile 이 다시 깨진다(orca#19927 가 그 역전으로 재발을 자인).

/**
 * `<webview>` 를 붙여도 되는가 (will-attach-webview). src 가 열 수 없는 스킴이면 **붙이지 않는다** —
 *  붙인 뒤 will-navigate 로 막으면 빈 서피스가 남아 '왜 안 되는지 모르는 화면' 이 된다.
 *  빈 src 는 허용한다(서피스를 먼저 띄우고 주소는 나중에 넣는 흐름).
 * @returns {{allow: boolean, external: boolean}} external = 앱이 아니라 시스템 브라우저로 보내야 함
 */
export function webviewAttachDecision(params) {
  const src = String((params && params.src) || "").trim();
  if (!src || src === "about:blank") return { allow: true, external: false };
  const t = surfaceNavTarget(src);
  return { allow: t === "allow", external: t === "external" };
}

/**
 * 서피스가 요구할 수 있는 권한 — 기본은 **전부 거부**다. 남의 사이트가 이 PC 의 카메라·마이크·위치를 조용히
 *  얻어가면 안 된다. 사람이 명시적으로 허용하는 흐름이 생기기 전까지는 목록이 비어 있는 게 맞다
 *  (`clipboard-read` 처럼 무해해 보이는 것도 여기 넣지 않는다 — 넣는 순간 근거가 필요해진다).
 */
export const SURFACE_ALLOWED_PERMISSIONS = Object.freeze([]);

/** 서피스 안에서 그 권한을 줄 것인가. 목록에 없으면 거부. */
export function surfacePermissionAllowed(permission) {
  return SURFACE_ALLOWED_PERMISSIONS.includes(String(permission || ""));
}

/**
 * 웹 칸 탭의 «초점 흉내» 를 걸어도 되는 대상인가 (#5577 — 아래 createFocusKeeper).
 *  웹 UI(게이트웨이 출처 — 호출부가 fromGateway 로 먼저 본다)가 **자기가 띄운** `<webview>` 게스트에만 건다.
 *  다른 창의 게스트 · 앱 창 자신 · 서피스 팝업 창(BrowserWindow, type "window")은 아니다 — id 하나로 아무 webContents 에나
 *  디버거를 붙이는 통로가 되면 안 된다. 판정이 던지면(이미 닫힌 webContents 등) 거절이다.
 */
export function focusKeepTargetOk({ sender, target } = {}) {
  if (!sender || !target || target === sender) return false;
  try {
    if (typeof target.isDestroyed === "function" && target.isDestroyed()) return false;
    return target.getType() === "webview" && target.hostWebContents === sender;
  } catch { return false; }
}

/** 초점 흉내 명령 — 디버거로 보내는 **유일한** 명령이다(createFocusKeeper 머리말). */
export const FOCUS_EMULATION_COMMAND = "Emulation.setFocusEmulationEnabled";

/**
 * AI 가 쓰는 웹 칸 탭이 **사람이 다른 데서 글을 치는 동안에도** 초점을 가진 줄 알게 한다 (#5577, 원준 2026-11-30).
 *  웹 UI 의 초점 지킴이(web/v2/browser-focus-guard.ts)는 AI 의 클릭이 가져간 키보드 초점을 사람 자리로 돌려준다 — 사람이 치던
 *  글이 그 페이지로 새지 않게. 그런데 초점을 잃은 페이지는 blur 를 받아, AI 가 눌러서 연 자동완성·콤보 목록이 곧바로 닫힌다
 *  (Electron 43.3 실측: 흉내 없음 → focus·blur 로 목록 닫힘 / 흉내 있음 → 열린 채, document.hasFocus() true).
 *  헤드리스 자동화가 뒤에 깔린 페이지에 쓰는 바로 그 방법이다. 한 번 걸면 같은 게스트의 다음 문서(교차 출처 이동 포함)에도 남는다(실측).
 *  ⚠ 디버거로는 이 명령 하나만 보낸다 — Runtime·Page 같은 도메인을 켜지 않는다. 봇 검사(Cloudflare 등)는 그런 도메인이 남긴
 *   흔적을 본다(#5023 Turnstile 은 UA 한 줄로도 깨졌다). 디버거가 떨어지면(게스트 닫힘·다른 쪽이 뗌) 다음 부름에 다시 건다.
 * @returns {(wc: any) => Promise<{ok: boolean, already?: boolean, error?: string}>}
 */
export function createFocusKeeper() {
  const kept = new WeakSet();
  const watched = new WeakSet();   // detach 듣개는 게스트마다 한 번 — 누가 붙였든 떨어지면 «다시 걸 것» 으로 돌린다
  return async function keepFocus(wc) {
    if (kept.has(wc)) return { ok: true, already: true };
    let dbg = null;
    let attachedHere = false;
    try {
      dbg = wc.debugger;
      if (!watched.has(wc)) { watched.add(wc); dbg.on("detach", () => kept.delete(wc)); }
      if (!dbg.isAttached()) { dbg.attach("1.3"); attachedHere = true; }
      await dbg.sendCommand(FOCUS_EMULATION_COMMAND, { enabled: true });
    } catch (e) {
      //  붙이기만 하고 흉내를 못 걸었으면 떼어 둔다 — 쓸모없는 디버거를 남기지 않는다(다음 부름에 다시 시도).
      if (attachedHere) { try { dbg.detach(); } catch { /* 이미 떨어졌다 */ } }
      return { ok: false, error: String((e && e.message) || e) };
    }
    kept.add(wc);
    return { ok: true };
  };
}

/**
 * 메인 핸들러의 판정 몸통(#5577) — 출처 → id 모양 → 그 webContents 찾기 → «이 화면이 띄운 webview 게스트» 순서.
 *  Electron 없이 시험하려고 찾기(fromId)를 주입받는다. 돌려주는 target 에만 흉내를 건다.
 * @returns {{target: any} | {error: string}}
 */
export function focusKeepRequest({ trusted, sender, id, fromId } = {}) {
  if (!trusted) return { error: "허용되지 않은 출처입니다." };
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) return { error: "이 화면의 웹 칸 탭이 아닙니다." };
  let target = null;
  try { target = fromId(n) || null; } catch { target = null; }
  if (!focusKeepTargetOk({ sender, target })) return { error: "이 화면의 웹 칸 탭이 아닙니다." };
  return { target };
}

// ── 페이지 대화상자(#5883) — alert · confirm · prompt 를 «앱 창 전체를 막는 시스템 창» 대신 웹 칸으로 넘긴다 ─────────────
//  왜: 웹 칸 페이지가 alert() 을 부르면 Electron 은 그걸 **앱 창에 붙은 시스템 창(맥 시트)** 으로 띄운다. 그동안
//   ① 그 페이지는 멈춰 있어 AI 의 읽기·누르기·자바스크립트가 하나도 안 돌아오고(시간 초과만 거듭된다),
//   ② 시트가 라이블리 창 전체를 덮어 사람은 다른 세션도 못 만지며,
//   ③ AI 는 그 창을 볼 수도 누를 수도 없다 — 사람이 직접 [OK] 를 누를 때까지 멈춘다(상민님 2026-12-02 홈택스 «작성일자는 현재일까지…»).
//  어떻게: Electron 43 은 대화상자를 C++ 가 아니라 JS 에서 띄운다 — `WebContents::RunJavaScriptDialog` 가 사적 사건 `-run-dialog`
//   (info = { frame, dialogType, messageText, defaultPromptText }, callback(success, userInput)) 을 내고, Electron 자신의 듣개
//   (v43.3.0 lib/browser/api/web-contents.ts `_init`)가 dialog.showMessageBox 로 시스템 창을 띄운다. 그 듣개를 **웹 칸 게스트에서만**
//   우리 것으로 갈아 끼운다 — 페이지 코드는 손대지 않으므로 모든 프레임(다른 출처 iframe 포함)·페이지가 미리 잡아 둔 alert 참조까지
//   그대로 잡히고, 페이지 쪽에서 보이는 흔적(함수 바꿔치기)이 없다. 렌더러는 진짜 대화상자를 기다리는 그대로 멈춰 있다(의미 그대로).
//  누가 답하나: 웹 UI(browser-tabs)가 받아 그 탭 위에 대화상자를 그리고(사람이 누른다), AI 의 browser_dialog 도 같은 답 통로로 답한다.
//   먼저 답한 쪽이 이긴다. 웹 UI 가 받겠다고 한 적이 없으면(구 웹 UI · 아직 안 뜬 화면) Electron 의 원래 듣개로 넘긴다 — 종전 시스템 창 그대로.
//  prompt: Electron 43 렌더러는 페이지가 prompt() 를 부르는 순간 «prompt() is not supported.» 를 던져 여기까지 오지 않는다(실측 43.3.0 —
//   게스트·꼭대기 모두). 그래도 종류는 받아 둔다(Electron 이 언젠가 넘기면 기본값으로 답한다 — 콜백이 영영 안 불리는 것보다 낫다).
//  ⚠ 사적 사건이다: 이름(`-run-dialog`)이 바뀌거나 듣개가 없어지면(Electron 업그레이드) 갈아 끼우지 않고 종전대로 둔다(installDialogInterceptor).
//   Electron 을 올릴 땐 desktop/main/browser-surface.test.mjs 의 DL 행과 실기기 하네스로 다시 잰다.

/** Electron 이 대화상자를 띄울 때 내는 사적 사건 — v43.3.0 shell/browser/api/electron_api_web_contents.cc RunJavaScriptDialog. */
export const SURFACE_DIALOG_EVENT = "-run-dialog";
/** Chromium 이 열린 대화상자를 거둘 때(이동·닫기) 내는 사적 사건 — 같은 파일 CancelDialogs. 이때 콜백은 부르지 않는다(Electron 도 안 부른다). */
export const SURFACE_DIALOG_CANCEL_EVENT = "-cancel-dialogs";
/** 대화상자 종류 — Electron 이 주는 dialogType 그대로. */
export const SURFACE_DIALOG_KINDS = Object.freeze(["alert", "confirm", "prompt"]);
/** 웹 UI 로 넘기는 글의 상한 — 페이지가 정하는 값이라 자른다(화면·AI 결과가 한 줄 대화상자에 수 MB 를 싣지 않게). */
export const SURFACE_DIALOG_MESSAGE_MAX = 4_000;
export const SURFACE_DIALOG_DEFAULT_MAX = 2_000;
export const SURFACE_DIALOG_URL_MAX = 2_000;
/** prompt 에 돌려줄 글의 상한(AI 의 browser_dialog text 상한과 같다). */
export const SURFACE_DIALOG_ANSWER_MAX = 20_000;

/**
 * `-run-dialog` 의 info → 웹 UI 에 넘길 모양. 모르는 종류면 null(우리가 받지 않고 Electron 에 넘긴다).
 *  출처·주소는 **메인이 본 프레임 값**이다 — 페이지가 고칠 수 없다. 다른 출처 iframe 이 띄운 창이면 그 iframe 의 출처가 온다
 *  (사람이 «누가 묻는가» 를 보게 — 크롬의 «○○ 의 메시지» 와 같은 이유). main_frame = 꼭대기 프레임이 띄웠나.
 */
export function surfaceDialogInfo(info) {
  const kind = info && SURFACE_DIALOG_KINDS.includes(info.dialogType) ? info.dialogType : null;
  if (!kind) return null;
  let origin = "";
  let url = "";
  let mainFrame = true;
  try {
    const f = info.frame;
    if (f) {
      origin = String(f.origin || "");
      url = String(f.url || "");
      mainFrame = !f.parent;
    }
  } catch { /* 프레임이 막 사라졌다 — 출처 없이 넘긴다(화면은 «이 페이지» 로 적는다) */ }
  return {
    kind,
    message: String(info.messageText ?? "").slice(0, SURFACE_DIALOG_MESSAGE_MAX),
    default_text: kind === "prompt" ? String(info.defaultPromptText ?? "").slice(0, SURFACE_DIALOG_DEFAULT_MAX) : "",
    origin: origin === "null" ? "" : origin.slice(0, SURFACE_DIALOG_URL_MAX),
    url: url.slice(0, SURFACE_DIALOG_URL_MAX),
    main_frame: mainFrame,
  };
}

/**
 * 답 → Electron 콜백 인자 [success, userInput]. 페이지가 받는 값은 Chromium 이 이걸로 정한다 —
 *  alert: 무엇이든 닫힌다(돌려주는 값 없음) · confirm: success 가 곧 true/false · prompt: success 면 글, 아니면 null.
 *  prompt 를 확인하면서 글을 안 주면 페이지가 준 기본값이다(사람이 칸을 안 건드리고 [확인] 을 누른 것과 같다).
 */
export function surfaceDialogCallbackArgs(kind, answer, defaultText = "") {
  const accept = !!(answer && answer.accept);
  if (kind === "alert") return [true, ""];
  if (kind === "prompt") {
    if (!accept) return [false, ""];
    const t = answer && typeof answer.text === "string" ? answer.text : String(defaultText ?? "");
    return [true, t.slice(0, SURFACE_DIALOG_ANSWER_MAX)];
  }
  return [accept, ""];
}

/**
 * 웹 칸 게스트의 `-run-dialog` 듣개를 갈아 끼운다. onDialog(info, callback) 가 true 를 돌려주면 우리가 맡은 것이고,
 *  아니면(받을 화면이 없다 · 모르는 종류) Electron 의 **원래 듣개**에 그대로 넘긴다 — 종전 시스템 창.
 *  원래 듣개가 하나도 없으면(Electron 내부가 바뀌었다) 아무것도 안 하고 false — 갈아 끼울 대상을 모른 채 덮으면
 *  대화상자가 영영 안 닫히는(콜백이 안 불리는) 페이지가 생긴다.
 * @returns {boolean} 갈아 끼웠나
 */
export function installDialogInterceptor(wc, onDialog) {
  let originals = [];
  try { originals = wc.listeners(SURFACE_DIALOG_EVENT); } catch { return false; }
  if (!Array.isArray(originals) || !originals.length || typeof onDialog !== "function") return false;
  wc.removeAllListeners(SURFACE_DIALOG_EVENT);
  const fallback = (info, callback) => {
    for (const fn of originals) { try { fn.call(wc, info, callback); } catch { /* Electron 듣개의 오류가 다른 듣개를 막지 않게 */ } }
  };
  wc.on(SURFACE_DIALOG_EVENT, (info, callback) => {
    let mine = false;
    try { mine = onDialog(info, callback) === true; } catch { mine = false; }
    if (!mine) fallback(info, callback);
  });
  return true;
}

/**
 * 대화상자 중개 — 게스트가 띄운 대화상자를 그 게스트를 품은 웹 UI 화면으로 넘기고, 답(사람 · AI)을 받아 콜백을 **한 번** 부른다.
 *  Electron 없이 시험하려고 둘을 주입받는다:
 *   - routeOf(guest) → 넘길 화면(webContents) 또는 null(받겠다고 한 화면이 없다 → 원래 시스템 창)
 *   - deliver(host, payload) → 보냈나(false 면 그 화면이 이미 닫혔다 → 원래 시스템 창)
 *  지키는 것:
 *   · 답은 **그 대화상자를 받은 화면만** 할 수 있다(다른 창·다른 화면이 남의 id 를 주워 답하지 못한다).
 *   · 콜백은 한 번 — 답한 뒤 · 거둔 뒤(cancel) · 게스트가 닫힌 뒤엔 다시 안 부른다(Electron 듣개도 거둔 뒤엔 안 부른다).
 *   · 거두면(이동 · 닫기 · 페이지 프로세스 죽음) 화면에 «닫혔다» 를 알린다 — 화면이 떠 있지 않은 대화상자를 그리지 않게.
 */
export function createDialogBroker({ routeOf, deliver, newId } = {}) {
  const pending = new Map();   // id → { guest, host, kind, defaultText, callback }
  let seq = 0;
  const makeId = typeof newId === "function" ? newId : () => `d${Date.now().toString(36)}${(++seq).toString(36)}`;
  const guestGone = (g) => { try { return typeof g.isDestroyed === "function" && g.isDestroyed(); } catch { return true; } };
  const guestId = (g) => { try { return Number(g.id) || 0; } catch { return 0; } };
  return {
    /** @returns {{routed: "host", id: string} | {routed: "fallback"}} */
    open(guest, rawInfo, callback) {
      const info = surfaceDialogInfo(rawInfo);
      if (!info || typeof callback !== "function") return { routed: "fallback" };
      let host = null;
      try { host = routeOf(guest) || null; } catch { host = null; }
      if (!host) return { routed: "fallback" };
      const id = String(makeId());
      pending.set(id, { guest, host, kind: info.kind, defaultText: info.default_text, callback });
      let sent = false;
      try { sent = deliver(host, { type: "open", id, guest: guestId(guest), ...info }) === true; } catch { sent = false; }
      if (!sent) { pending.delete(id); return { routed: "fallback" }; }
      return { routed: "host", id };
    },
    /** 화면(sender)이 보낸 답. @returns {{ok: true, kind: string} | {ok: false, error: string}} */
    answer(sender, arg) {
      const id = String((arg && arg.id) || "");
      const p = pending.get(id);
      if (!p) return { ok: false, error: "이미 닫힌 대화상자입니다." };
      if (!sender || sender !== p.host) return { ok: false, error: "이 화면의 대화상자가 아닙니다." };
      pending.delete(id);
      if (guestGone(p.guest)) return { ok: false, error: "그 탭이 이미 닫혔습니다." };
      const [success, input] = surfaceDialogCallbackArgs(p.kind, arg, p.defaultText);
      try { p.callback(success, input); } catch { /* 콜백이 이미 무효(페이지가 막 바뀌었다) — 다시 부르지 않는다 */ }
      return { ok: true, kind: p.kind };
    },
    /** 그 게스트의 대화상자를 거둔다(콜백은 안 부른다). @returns {number} 거둔 수 */
    cancel(guest, reason = "cancelled") {
      let n = 0;
      for (const [id, p] of [...pending]) {
        if (p.guest !== guest) continue;
        pending.delete(id);
        n++;
        try { deliver(p.host, { type: "close", id, guest: guestId(guest), reason: String(reason) }); } catch { /* 화면도 닫혔다 */ }
      }
      return n;
    },
    /** 기다리는 대화상자 수(시험 · 진단). */
    size() { return pending.size; },
  };
}
