// 라이블리 휴대폰 앱의 셸 — iOS · 안드로이드가 **같은 이 파일 한 벌**로 로그인 · 푸시 · 알림 이동을 한다 (#6197).
//
// ── 구조 ─────────────────────────────────────────────────────────────────────────
//  앱은 우리 웹 화면을 웹뷰에 그대로 싣는다(모바일 웹과 같은 화면). 앱만 할 수 있는 일은 이 스크립트가 한다 — esbuild 가
//  www/lively-shell.js 로 묶고, 네이티브의 아주 작은 주입부(iOS MainViewController · 안드로이드 LivelyShellPlugin)가 웹뷰의 **모든 문서
//  시작 때** 넣는다. 네이티브에는 «이 파일을 넣어라» 말고 아무 판단도 두지 않는다 — 판단을 두 언어(Swift · Java)로 두 번 적지 않으려는 구조다.
//  판정 규칙(우리 주소인가 · 로그인이 풀렸나 · 앱 주소의 모양 · 알림이 가리키는 곳)은 데스크톱 앱과 서버 푸시가 함께 쓰는
//  공유 코어(kit/client-core)의 함수를 그대로 쓴다.
//
// ── 하는 일 ──────────────────────────────────────────────────────────────────────
//  ① 설치 신원(id · 비밀)을 처음 한 번 만든다 — 계정 서버가 이 휴대폰을 그 계정의 푸시 받는 곳으로 묶는 열쇠다.
//  ② 로그인 — 시스템 브라우저에서(구글은 앱 안 웹뷰 로그인을 막는다). 돌아오는 `lively://auth` 의 코드를 PKCE verifier 와 함께
//     계정 서버에 폼으로 보내면, 계정 서버가 웹뷰에 로그인 쿠키를 심고 워크스페이스로 넘긴다.
//  ③ 워크스페이스에 닿으면 알림 권한을 묻고 푸시 열쇠(토큰)를 계정 서버에 알린다.
//  ④ 알림을 누르면 그 화면으로 · 앱이 열려 있을 때 온 알림도 띄운다(안드로이드 — iOS 는 OS 가 한다).
//  ⑤ 계정 서버 로그인 화면에 닿으면(로그인이 풀렸다) 이 휴대폰의 푸시를 끊고 시작 화면으로 돌아간다.
//  ⑥ 켤 때의 화면(로고)을 언제 걷을지 정한다(launch.mjs) — 로그인한 사람에게 로그인 화면이 보이지 않게(#6916).
import { Capacitor, CapacitorHttp, registerPlugin } from "@capacitor/core";
import { App } from "@capacitor/app";
import { Browser } from "@capacitor/browser";
import { Preferences } from "@capacitor/preferences";
import { PushNotifications } from "@capacitor/push-notifications";
import { LocalNotifications } from "@capacitor/local-notifications";
import {
  enterUrl, mobileLoginUrl, parseAppLink, sameText,
  MOBILE_SESSION_PATH, INSTALL_TOKEN_PATH, INSTALL_REMOVE_PATH, INSTALLATION_ID_RE, INSTALLATION_SECRET_RE,
} from "../../../kit/client-core/account.mjs";
import { pushTapUrl } from "../../../kit/client-core/push.mjs";
import { pageKind, workspaceHome, startTarget, startNotice, pendingAlive, localNotificationId } from "./pages.mjs";
import { until, workspaceDrawn, launchSeat, logoSeat, STUCK_MS, PASSING_MS, LAND_MS } from "./launch.mjs";
import { newLoginKeys, newInstallationSecret, uuidv4 } from "./crypto.mjs";

/* global __LIVELY_ENV__ */
//  빌드 때 정한 환경(scripts/app-env.mjs) — esbuild define 이 이 자리에 값을 박는다.
const ENV = __LIVELY_ENV__;
const CFG = { cloudUrl: ENV.cloudUrl, accountUrl: ENV.accountUrl };

const KEY = {
  install: "lively.installation",     // { id, secret }
  login: "lively.login",              // { verifier, state, at } — 로그인을 시작한 판
  last: "lively.last",                // { slug, url, at } — 지난번 워크스페이스
  push: "lively.push",                // { token, synced } — 이 설치의 푸시 열쇠와 계정 서버에 알렸는지
};
const CHANNEL = "lively_alerts";

// ── 저장소 ──────────────────────────────────────────────────────────────────────
async function readJson(key) {
  try { const { value } = await Preferences.get({ key }); return value ? JSON.parse(value) : null; } catch { return null; }
}
async function writeJson(key, v) {
  await Preferences.set({ key, value: JSON.stringify(v) });
}

/** ① 설치 신원 — 없거나 모양이 깨졌으면 새로 만든다(계정 서버는 다음 로그인 때 새 id 로 묶는다). */
async function installation() {
  const cur = await readJson(KEY.install);
  if (cur && INSTALLATION_ID_RE.test(cur.id || "") && INSTALLATION_SECRET_RE.test(cur.secret || "")) return cur;
  const fresh = { id: uuidv4(), secret: newInstallationSecret() };
  await writeJson(KEY.install, fresh);
  return fresh;
}

//  안드로이드의 셸 주입 플러그인(LivelyShellPlugin.java) — 그 빌드에 파이어베이스 설정이 들었는지도 답한다. iOS 엔 없다.
const LivelyShell = registerPlugin("LivelyShell");
//  iOS 의 공유 창 준비 플러그인(LivelySharePlugin.swift, #6565) — 안드로이드엔 없다.
const LivelyShare = registerPlugin("LivelyShare");
//  iOS 의 켤 때 화면을 걷는 플러그인(LivelyLaunchCover.swift, #6916) — 안드로이드엔 없다.
const LivelyLaunch = registerPlugin("LivelyLaunch");
const platform = () => Capacitor.getPlatform();               // "ios" | "android"

// ── 공유 창 준비 (#6565) ─────────────────────────────────────────────────────────
//  아이폰 공유 시트의 «Lively»(공유 확장)는 앱과 **다른 프로세스**라 이 웹뷰의 로그인 쿠키 · 저장소를 보지 못한다.
//  그래서 워크스페이스에 닿을 때와 앱을 떠날 때(공유하러 다른 앱으로 갈 때) 앱이 두 가지를 공유 창 몫으로 옮겨 둔다:
//   · 워크스페이스 주소와 로그인 쿠키 — 네이티브가 웹뷰 쿠키 상자에서 직접 읽어 키체인에 둔다. 이 스크립트는 쿠키 값을 만지지 않는다.
//   · 실행 설정(어느 컴퓨터 · 어느 AI — web/v2/run-prefs.ts 의 기억) — 공유 창의 시키는 칸이 홈과 같은 기본값으로 서게.
//  안드로이드 공유 창(ShareActivity)은 같은 앱 프로세스의 웹뷰라 쿠키 · 저장소를 그대로 쓴다 — 옮길 것이 없다.
//   · 중앙 컴퓨터 안내의 «다시 보지 않기»(web/lib/central-notice-rules.ts) — 공유 창의 저장소는 매번 비어 있어, 안 옮기면 보낼 때마다 다시 묻는다.
const SHARE_PREFS = /^(lively_term_create_prefs(::|$)|lively-central-notice-skip:)/;

function sharePrefs() {
  const out = {};
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !SHARE_PREFS.test(k)) continue;
      const v = localStorage.getItem(k);
      if (typeof v === "string") out[k] = v;
    }
  } catch { /* 저장소를 못 읽는 문서 — 공유 창은 기본값으로 선다 */ }
  return out;
}

async function syncShare(home) {
  if (platform() !== "ios") return;
  try { await LivelyShare.save({ url: home.url, prefs: sharePrefs() }); } catch { /* 공유 창만 못 쓸 뿐 — 앱은 그대로 */ }
}

// ── ⑥ 켤 때의 화면 (#6916) ─────────────────────────────────────────────────────────

/**
 * 덮개를 걷는다 — 이미 걷었으면 네이티브가 아무 일도 하지 않는다. 덮개를 모르는 옛 앱에서는 부름이 실패하고 끝난다.
 *  seat(launchSeat · logoSeat)를 주면 덮개의 점이나 로고가 그 자리로 옮겨 간다. 앉을 때까지 웹의 것은 숨겨 둔다 — 둘로 보이지 않게.
 */
async function hideCover(seat = null) {
  if (platform() !== "ios") return;
  try {
    if (seat && !(await LivelyLaunch.status()).covered) return;
    if (seat) seat.el.style.visibility = "hidden";
    await painted();                                          // 숨긴 것과 바꾼 화면이 칠해지기 전에 걷으면 둘이 겹쳐 비친다
    await Promise.race([LivelyLaunch.hide(seat ? seat.at : {}), new Promise((r) => setTimeout(r, LAND_MS))]);
  } catch { /* 네이티브의 한도가 걷는다 */ }
  if (seat) seat.el.style.visibility = "";
}

/** 워크스페이스 문서 — 첫 화면이 다 그려지면 걷는다. 상단 바가 섰다는 알림은 문서 시작 때부터 들어야 놓치지 않는다. */
async function hideCoverWhenDrawn() {
  if (platform() !== "ios") return;
  let bar = !(window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.livelyPhoneChrome);
  window.addEventListener("lively:native-phone-ready", (e) => { if (e.detail && (e.detail.headerVisible || e.detail.terminal)) bar = true; });
  await workspaceDrawn(document, () => bar);
  await hideCover(launchSeat(document));
}

/** 방금 바뀐 화면이 실제로 칠해질 때까지 — 앱이 뒤로 가 있으면 그리기가 멈추므로 1초 넘게 기다리지 않는다. */
function painted() {
  return new Promise((r) => { setTimeout(r, 1000); requestAnimationFrame(() => requestAnimationFrame(() => r())); });
}

/** 시작 화면의 모습 — opening(로고만) · login(로그인) · stuck(워크스페이스를 열지 못했다). 로고만 보일 때가 아니면 덮개도 걷는다. */
async function showStart(view, text) {
  if (!document.getElementById("opening")) return;             // 시작 화면이 아닌 문서
  document.documentElement.dataset.view = view;
  if (text !== undefined) say(text);
  if (view === "opening") return;
  await hideCover(logoSeat(document));
}

/** 계정 서버가 이 기기를 알아볼 이름 — 사람이 «내 기기» 목록에서 알아볼 만큼만(모델명까지 캐지 않는다). */
function deviceName() {
  const ua = navigator.userAgent || "";
  if (/iPad/.test(ua)) return "iPad";
  if (/iPhone/.test(ua)) return "iPhone";
  if (/Android/.test(ua)) return "Android";
  return platform();
}

/** 앱 자체 출처 — Capacitor 가 문서마다 WEBVIEW_SERVER_URL 로 알려 준다(iOS capacitor://localhost · 안드로이드 https://localhost). */
function appOrigin() {
  const w = typeof window.WEBVIEW_SERVER_URL === "string" ? window.WEBVIEW_SERVER_URL : "";
  if (w) return w.replace(/\/+$/, "");
  return platform() === "android" ? "https://localhost" : "capacitor://localhost";
}

/** 시작 화면으로 — 물음표 뒤 표식(startNotice)이 무엇이 있었는지 말한다. */
function goStart(flag) {
  location.replace(`${appOrigin()}/${flag ? `?${flag}=1` : ""}`);
}

// ── ② 로그인 ────────────────────────────────────────────────────────────────────

/** [라이블리에 로그인] — 열쇠를 만들어 쥐고 시스템 브라우저로 계정 서버의 휴대폰 로그인 입구를 연다. */
async function startLogin() {
  const keys = newLoginKeys();
  await writeJson(KEY.login, { verifier: keys.verifier, state: keys.state, at: Date.now() });
  const url = mobileLoginUrl({ base: CFG.cloudUrl, challenge: keys.challenge, state: keys.state });
  if (!url) throw new Error("로그인 주소를 만들지 못했습니다.");
  await Browser.open({ url });
}

let finishing = false;

/** 앱 주소(`lively://…`)를 받았다 — 로그인의 ② 또는 «앱에서 열기». */
async function onAppLink(raw) {
  const link = parseAppLink(raw, ENV.scheme);                 // 이 빌드의 스킴만(운영 lively · QA lively-qa)
  if (!link) return;
  if (link.type === "open") {
    //  브라우저의 «앱에서 열기» — 실린 코드는 쓰지 않는다(account.mjs parseAppLink 머리말). 앱이 앞으로 왔으니 그 워크스페이스로만.
    const to = link.ws ? enterUrl(CFG.cloudUrl, link.ws) : null;
    if (to) location.assign(to);
    return;
  }
  if (finishing) return;                                       // getLaunchUrl 과 appUrlOpen 이 같은 주소를 두 번 줄 수 있다
  const pending = await readJson(KEY.login);
  //  기다리던 로그인이 없다 — 이미 끝낸 판의 주소가 다시 왔다(iOS 는 앱을 깨운 주소를 앱이 살아 있는 동안 계속 준다). 아무것도 하지 않는다.
  if (!pending) return;
  if (!pendingAlive(pending)) {                                // 너무 오래 걸렸다 — 그 판의 열쇠는 버린다
    await Preferences.remove({ key: KEY.login });
    await closeBrowser();
    await showStart("login", "로그인 시간이 지났습니다. 다시 시도해 주세요.");
    return;
  }
  if (!sameText(pending.state, link.state)) return;            // 이 앱이 시작한 로그인이 아니다 — 아무것도 하지 않는다
  finishing = true;
  void showStart("opening", "");                               // 돌아온 순간부터 워크스페이스가 설 때까지 로고만 보인다
  await Preferences.remove({ key: KEY.login });                // 한 번 쓴 열쇠는 버린다
  await closeBrowser();
  const inst = await installation();
  const push = await readJson(KEY.push);
  submitForm(`${CFG.cloudUrl}${MOBILE_SESSION_PATH}`, {
    code: link.code,
    code_verifier: pending.verifier,
    installation_id: inst.id,
    installation_secret: inst.secret,
    platform: platform(),
    push_env: ENV.pushEnv,
    app_version: ENV.version,
    device_name: deviceName(),
    ...(push && typeof push.token === "string" && push.token ? { push_token: push.token } : {}),
  });
  void afterSubmit();
}

/** 로그인 폼을 보낸 뒤 — 시작 화면에서 보냈을 때만 지켜본다. */
async function afterSubmit() {
  if (!document.getElementById("opening")) return;
  //  보낸 폼에 답이 오면 이 문서는 사라진다. 아직 여기 있으면 느리거나 닿지 못한 것이다(늦게라도 답이 오면 그대로 넘어간다) — 한 번 쓴 코드는 다시 못 쓰므로 로그인부터 다시 할 수 있게 한다.
  await until(() => navigator.onLine === false, STUCK_MS);
  finishing = false;
  await showStart("login", navigator.onLine === false ? "인터넷에 연결되어 있지 않습니다. 연결을 확인하고 다시 로그인하세요." : "로그인을 아직 마치지 못했습니다. 네트워크를 확인하고 다시 로그인하세요.");
}

async function closeBrowser() {
  try { await Browser.close(); } catch { /* 이미 닫혔다(안드로이드 커스텀 탭은 앱 주소를 열며 스스로 물러난다) */ }
}

/**
 * 웹뷰가 계정 서버로 폼을 보낸다 — 계정 서버의 응답이 이 웹뷰에 로그인 쿠키를 심는다(HttpOnly — 스크립트도 네이티브도 그 값을 만지지 않는다).
 *  fetch 로 보내지 않는 까닭: 쿠키가 웹뷰의 쿠키 상자에 들어가야 하고, 응답의 303(워크스페이스 입장)을 웹뷰가 그대로 따라가야 한다.
 */
function submitForm(action, fields) {
  const form = document.createElement("form");
  form.method = "POST";
  form.action = action;
  form.style.display = "none";
  for (const [k, v] of Object.entries(fields)) {
    const i = document.createElement("input");
    i.type = "hidden"; i.name = k; i.value = String(v);
    form.appendChild(i);
  }
  (document.body || document.documentElement).appendChild(form);
  form.submit();
}

// ── ③ 푸시 ──────────────────────────────────────────────────────────────────────
let pushAsked = false;
let pushState = { permission: "unknown", token: false };

/** 워크스페이스에 닿았을 때 — 권한을 묻고(처음 한 번만 OS 가 묻는다) 푸시 열쇠를 받는다. 거절했으면 다시 조르지 않는다. */
async function ensurePush() {
  if (pushAsked) return;
  pushAsked = true;
  try {
    if (platform() === "android") {
      //  파이어베이스 설정(google-services.json)이 없는 빌드(시험 빌드)는 푸시 등록에서 앱이 죽는다 — FirebaseMessaging 이
      //  예외를 던지고 Capacitor 는 플러그인 안의 예외를 다시 던진다. 그래서 권한을 묻기 전에 먼저 물어보고 건너뛴다.
      const support = await LivelyShell.pushSupport().catch(() => null);
      if (!support || support.ready !== true) { pushState.error = "push-not-configured"; return; }
    }
    let perm = await PushNotifications.checkPermissions();
    if (perm.receive === "prompt" || perm.receive === "prompt-with-rationale") perm = await PushNotifications.requestPermissions();
    pushState.permission = perm.receive;
    if (perm.receive !== "granted") return;
    if (platform() === "android") {
      //  알림 칸(채널) — 사람이 휴대폰 설정에서 «라이블리 알림» 하나로 켜고 끈다. 중요도 높음 = 화면 위로 잠깐 내려온다.
      await PushNotifications.createChannel({ id: CHANNEL, name: "라이블리 알림", description: "AI 가 확인을 기다리거나 일을 마쳤을 때, 누가 나를 불렀을 때 옵니다.", importance: 4, visibility: 0, vibration: true });
    }
    await PushNotifications.register();                        // → "registration" 으로 열쇠가 온다
  } catch (e) {
    //  등록이 실패해도(권한 · 네트워크) 화면은 그대로 쓰게 둔다.
    pushState.error = String(e && e.message || e);
  }
}

/** 받은 푸시 열쇠를 계정 서버에 알린다 — 바뀌었거나 아직 못 알렸을 때만. 설치 비밀로 부른다(로그인 쿠키가 필요 없다). */
async function onPushToken(token) {
  if (typeof token !== "string" || !token) return;
  pushState.token = true;
  const prev = await readJson(KEY.push);
  if (prev && prev.token === token && prev.synced) return;
  await writeJson(KEY.push, { token, synced: false });
  const inst = await installation();
  try {
    const res = await CapacitorHttp.post({
      url: `${CFG.cloudUrl}${INSTALL_TOKEN_PATH}`,
      headers: { "Content-Type": "application/json" },
      data: { installation_id: inst.id, installation_secret: inst.secret, platform: platform(), push_token: token, push_env: ENV.pushEnv, app_version: ENV.version },
    });
    //  404 = 계정 서버가 이 설치를 모른다(아직 로그인으로 묶이지 않았거나 지워졌다) — 로그인이 풀린 것이 아니다. 다음 로그인이 토큰째 묶는다.
    if (res.status >= 200 && res.status < 300) await writeJson(KEY.push, { token, synced: true });
  } catch { /* 망이 없다 — 다음 문서에서 다시 알린다(synced:false 가 남아 있다) */ }
}

// ── ④ 알림 누르기 · 앞쪽 알림 ────────────────────────────────────────────────────
let tapped = false;

/** 눌린 알림 → 그 화면(공유 코어 pushTapUrl 이 우리 주소인지 본다). 주소가 없으면 지금 화면 그대로. */
function openFromPush(data) {
  const url = pushTapUrl(data, CFG);
  if (!url) return;
  tapped = true;
  if (document.getElementById("opening")) void goWorkspace(url);   // 시작 화면 — 못 열면 그 자리에서 말한다
  else location.assign(url);
}

/** 안드로이드 — 앱이 열려 있으면 FCM 알림은 OS 가 띄우지 않는다. 같은 제목 · 본문으로 직접 띄운다(iOS 는 presentationOptions 가 한다). */
async function showForeground(n) {
  if (platform() !== "android") return;
  try {
    const data = n && n.data && typeof n.data === "object" ? n.data : {};
    await LocalNotifications.schedule({
      notifications: [{
        id: localNotificationId(data.key || n.id || `${n.title}:${n.body}`),
        title: String(n.title || "라이블리"),
        body: String(n.body || ""),
        channelId: CHANNEL,
        smallIcon: "ic_stat_lively",
        iconColor: "#16C79A",
        extra: data,
      }],
    });
  } catch { /* 앞쪽 알림은 덤이다 — 실패해도 앱은 계속 돈다 */ }
}

// ── 문서마다 ─────────────────────────────────────────────────────────────────────

function listen() {
  App.addListener("appUrlOpen", ({ url }) => { void onAppLink(url); });
  PushNotifications.addListener("registration", ({ value }) => { void onPushToken(value); });
  PushNotifications.addListener("registrationError", (e) => { pushState.error = String(e && e.error || "registration"); });
  PushNotifications.addListener("pushNotificationActionPerformed", (a) => openFromPush(a && a.notification && a.notification.data));
  PushNotifications.addListener("pushNotificationReceived", (n) => { void showForeground(n); });
  LocalNotifications.addListener("localNotificationActionPerformed", (a) => openFromPush(a && a.notification && a.notification.extra));
  if (platform() === "android") {
    //  뒤로 단추 — 웹 화면에 뒤로 갈 곳이 있으면 뒤로, 없으면 앱을 내린다(끄지 않는다 — 다시 열면 그 화면 그대로).
    App.addListener("backButton", ({ canGoBack }) => { if (canGoBack) history.back(); else void App.minimizeApp(); });
  }
}

/** 웹 화면이 나중에 쓸 작은 다리 — 데스크톱의 window.livelyDesktop 과 겹치지 않는 이름. */
function exposeBridge() {
  Object.defineProperty(window, "livelyApp", {
    value: Object.freeze({
      platform: platform(),
      version: ENV.version,
      push: Object.freeze({ status: async () => ({ ...pushState }) }),
    }),
    configurable: false, writable: false,
  });
}

/** 시작 화면의 상태 한 줄 — 시작 화면이 아닌 문서에선 아무 일도 하지 않는다. */
function say(text) {
  const el = document.getElementById("status");
  if (el) el.textContent = text;
}

/** 문서의 본문이 다 읽힐 때까지 — 셸은 문서 시작 때 들어오므로, 화면 요소를 만지기 전에 기다린다. */
function domReady() {
  if (document.readyState !== "loading") return Promise.resolve();
  return new Promise((r) => document.addEventListener("DOMContentLoaded", () => r(), { once: true }));
}

/** 워크스페이스로 간다 — 넘어가면 이 문서는 사라진다. 남아 있으면 왜 못 여는지 말하고 다시 시도할 단추를 준다. */
let going = 0;
let target = "";
async function goWorkspace(to) {
  const turn = ++going;
  target = to;
  await showStart("opening", "");
  location.replace(to);
  await until(() => navigator.onLine === false || turn !== going, STUCK_MS);
  if (turn !== going || finishing) return;                     // 다른 곳으로 가는 중이다
  await showStart("stuck", navigator.onLine === false ? "인터넷에 연결되어 있지 않습니다. 연결을 확인하고 다시 시도하세요." : "워크스페이스를 아직 열지 못했습니다. 네트워크를 확인하고 다시 시도하세요.");
}

/** 앱 자체 화면(시작 화면) — 로그인 단추와, 켜자마자 갈 곳. */
async function onStartPage() {
  await domReady();
  const button = document.getElementById("login");
  say(startNotice(location.search));
  if (button) {
    button.addEventListener("click", () => {
      button.disabled = true;
      say("브라우저에서 로그인을 마치면 앱으로 돌아옵니다.");
      startLogin().catch(() => say("브라우저를 열지 못했습니다. 다시 시도해 주세요.")).finally(() => { button.disabled = false; });
    });
  }
  const retry = document.getElementById("retry");
  if (retry) retry.addEventListener("click", () => { if (target) void goWorkspace(target); });
  //  밀어서 뒤로 와 멈춰 있던 이 화면이 되살아났다(로그인하고 넘어간 자리) — 처음 켠 것처럼 다시 정한다.
  window.addEventListener("pageshow", (e) => { if (e.persisted) goStart(); });
  //  시작 화면의 바깥 문서(개인정보 처리방침 등)는 시스템 브라우저로 — 앱 웹뷰에는 뒤로 갈 단추가 없어 그 문서에 갇힌다.
  for (const a of document.querySelectorAll("a[data-external]")) {
    a.addEventListener("click", (ev) => { ev.preventDefault(); void Browser.open({ url: a.href }); });
  }
  //  사람이 로그인 브라우저를 그냥 닫았다 — 단추를 다시 누를 수 있게 한 줄로 알린다.
  Browser.addListener("browserFinished", () => { if (!finishing) say("로그인을 마치지 않았습니다. 다시 누르면 이어서 할 수 있습니다."); });
  if (location.search) { await showStart("login"); return; }   // 로그아웃 · 실패로 돌아온 화면 — 사람이 단추를 누를 때까지 머문다
  //  차가운 시작 — 로그인 브라우저에서 돌아온 주소가 있으면 그것부터(그 경우 아래 «곧장 가기» 를 하지 않는다).
  try {
    const launch = await App.getLaunchUrl();
    if (launch && launch.url && parseAppLink(launch.url, ENV.scheme)) {
      await onAppLink(launch.url);
      if (finishing) return;
    }
  } catch { /* 없다 */ }
  //  눌린 알림이 앱을 깨웠으면 Capacitor 가 그 사건을 쥐고 있다가 위 리스너에 준다 — 잠깐 기다려 그쪽이 먼저 가게 한다.
  await new Promise((r) => setTimeout(r, 300));
  if (tapped) return;
  const to = startTarget({ last: await readJson(KEY.last) }, CFG);
  if (to) await goWorkspace(to); else await showStart("login");
}

/** 계정 서버 로그인 화면에 닿았다 — 로그인이 풀렸다. 이 휴대폰의 푸시를 끊고 시작 화면으로. */
async function onSignedOut() {
  //  공유 창 몫(로그인 쿠키 · 주소)부터 지운다 — 아래 망 요청을 기다리는 사이 앱이 꺼져도 공유 창이 옛 로그인으로 보내지 않게(#6565).
  if (platform() === "ios") { try { await LivelyShare.clear(); } catch { /* 없다 */ } }
  try {
    const inst = await installation();
    await CapacitorHttp.post({
      url: `${CFG.cloudUrl}${INSTALL_REMOVE_PATH}`,
      headers: { "Content-Type": "application/json" },
      data: { installation_id: inst.id, installation_secret: inst.secret },
    });
  } catch { /* 망이 없어도 시작 화면으로는 간다 — 계정 서버는 무효 토큰 정리로 결국 끊는다 */ }
  await Preferences.remove({ key: KEY.last });
  const push = await readJson(KEY.push);
  if (push) await writeJson(KEY.push, { token: push.token, synced: false });   // 다음 로그인이 토큰째 다시 묶는다
  goStart("signed_out");
}

async function main() {
  if (window.__livelyShell) return;                            // 같은 문서에 두 번(주입 + index.html 의 script) 들어와도 한 번만
  window.__livelyShell = true;
  if (!Capacitor.isNativePlatform()) return;                   // 보통 브라우저에서 열린 문서 — 앱 기능이 없다
  const kind = pageKind(location.href, CFG, [appOrigin()]);
  if (kind === "foreign") return;                              // 우리 화면이 아니다 — 앱 기능을 열지 않는다
  listen();
  exposeBridge();
  if (kind === "app") { await onStartPage(); return; }
  if (kind === "login") { await onSignedOut(); return; }
  if (kind === "workspace") {
    void hideCoverWhenDrawn();
    const home = workspaceHome(location.href, CFG);
    if (home) {
      await writeJson(KEY.last, { ...home, at: Date.now() });
      void syncShare(home);
      //  실행 설정은 이 화면에서 바뀐다 — 앱을 떠나는 순간(다른 앱에서 공유를 누르기 직전)의 값을 다시 옮긴다.
      document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") void syncShare(home); });
    }
    await ensurePush();
    return;
  }
  //  cloud — 계정 서버가 로그인 실패 화면을 줬으면 시작 화면으로(lvly-cloud /app/v1/mobile-session 의 표식).
  void domReady().then(() => setTimeout(() => { void hideCover(); }, PASSING_MS));
  const failed = () => document.querySelector('meta[name="lively-app-state"][content="login-failed"]');
  if (failed()) { goStart("login_failed"); return; }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => { if (failed()) goStart("login_failed"); }, { once: true });
  }
}

void main();
