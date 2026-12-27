// 셸(src/shell/main.mjs)을 실제로 묶어(esbuild) 가짜 웹뷰에서 돌린다 — Capacitor 플러그인은 기록하는 가짜로 갈아 끼운다.
//  판정 함수의 표(pages.test)가 아니라 **배선**을 본다: 어느 문서에서 무엇을 부르고 어디로 가는가.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const ENV = { cloudUrl: "https://app.lvly.io", accountUrl: "https://lvly.io", version: "1.0.0", pushEnv: "production", scheme: "lively" };

//  @capacitor/* 를 가짜로 — 부른 것을 globalThis.__fake.calls 에 적고, 리스너는 __fake.listeners 에 쥔다.
const FAKE_SRC = `
const F = globalThis.__fake;
const rec = (name) => (...args) => { F.calls.push([name, ...args]); return Promise.resolve(F.answers[name] ? F.answers[name](...args) : undefined); };
const plugin = (p) => new Proxy({}, { get: (_, m) => m === "addListener"
  ? (ev, cb) => { (F.listeners[p + "." + ev] ||= []).push(cb); return Promise.resolve({ remove() {} }); }
  : rec(p + "." + String(m)) });
export const Capacitor = { isNativePlatform: () => F.native, getPlatform: () => F.platform };
export const CapacitorHttp = plugin("Http");
export const App = plugin("App");
export const Browser = plugin("Browser");
export const PushNotifications = plugin("Push");
export const LocalNotifications = plugin("Local");
export const registerPlugin = (name) => plugin(name);
export const Preferences = {
  get: async ({ key }) => ({ value: key in F.store ? F.store[key] : null }),
  set: async ({ key, value }) => { F.store[key] = value; },
  remove: async ({ key }) => { delete F.store[key]; },
};`;

//  시험마다 하는 일은 시계를 기다리는 것뿐이고 문서도 저마다 따로다 — 모아서 맨 끝에서 함께 돌린다(한 줄로 세우면 32초가 든다).
const cases = [];
const test = (name, fn) => cases.push([name, fn]);

let bundled = null;
const shellSource = () => (bundled ||= bundle());
async function bundle() {
  const out = await build({
    entryPoints: [fileURLToPath(new URL("../src/shell/main.mjs", import.meta.url))],   // .pathname 은 윈도우에서 /C:/… 가 되어 못 찾는다
    bundle: true, format: "iife", platform: "browser", write: false, logLevel: "silent",
    define: { __LIVELY_ENV__: JSON.stringify(ENV) },
    plugins: [{
      name: "fake-capacitor",
      setup(b) {
        b.onResolve({ filter: /^@capacitor\// }, () => ({ path: "fake", namespace: "fake" }));
        b.onLoad({ filter: /.*/, namespace: "fake" }, () => ({ contents: FAKE_SRC, loader: "js" }));
      },
    }],
  });
  return out.outputFiles[0].text;
}

/** 가짜 문서 하나에서 셸을 돌린다. */
async function runShell({ href, native = true, platform = "ios", store = {}, answers = {}, meta = false, local = null, page = null, fast = 1, online = true, bar = false, seats = [], top = null }) {
  const u = new URL(href);
  const nav = [];
  const forms = [];
  const els = {
    status: { textContent: "" },
    login: { disabled: false, handlers: [], addEventListener(ev, cb) { this.handlers.push(cb); } },
    retry: { handlers: [], addEventListener(ev, cb) { this.handlers.push(cb); } },
    ...(/^(capacitor|https):\/\/localhost/.test(href) ? { opening: { style: {}, getBoundingClientRect: () => ({ x: 117, y: 285, width: 168, height: 46 }) } } : {}),   // 앱 자체 화면에만 있다
    ...(page || {}),                                          // 워크스페이스 문서의 #app · #gate
  };
  const fake = { calls: [], listeners: {}, store: { ...store }, answers: { "LivelyLaunch.status": () => ({ covered: true }), ...answers }, native, platform };
  const docListeners = {};
  const document = {
    readyState: "complete",
    visibilityState: "visible",
    getElementById: (id) => els[id] || null,
    querySelectorAll: (sel) => (sel === ".v2-phone-home-pulse" ? seats : []),
    elementFromPoint: () => top,
    querySelector: (sel) => (meta && sel.includes("login-failed") ? {} : null),
    addEventListener(ev, cb) { (docListeners[ev] ||= []).push(cb); },
    createElement: (tag) => ({ tag, style: {}, children: [], appendChild(c) { this.children.push(c); }, submit() { forms.push(this); } }),
    body: { appendChild() {} },
    documentElement: { dataset: {}, appendChild() {} },
  };
  const location = { href, search: u.search, assign: (x) => nav.push(["assign", x]), replace: (x) => nav.push(["replace", x]) };
  const winListeners = {};
  const window = {
    WEBVIEW_SERVER_URL: platform === "android" ? "https://localhost" : "capacitor://localhost",
    addEventListener(ev, cb) { (winListeners[ev] ||= []).push(cb); },
    ...(bar ? { webkit: { messageHandlers: { livelyPhoneChrome: {} } } } : {}),
  };
  const navigator = { userAgent: "Mozilla/5.0 (iPhone) LivelyMobile/1.0.0", onLine: online };
  //  fast 배로 빨리 가는 시계 — 12초 · 10초 한도를 실제로 기다리지 않고 본다. 남은 타이머가 시험 프로세스를 붙들지 않게 unref 한다.
  const born = Date.now();
  const now = () => born + (Date.now() - born) * fast;
  class FakeDate extends Date { constructor(...a) { if (a.length) super(...a); else super(now()); } static now() { return now(); } }
  const later = (cb, ms = 0) => { const h = setTimeout(cb, ms / fast); h.unref?.(); return h; };
  const ctx = vm.createContext({
    window, document, location, navigator, history: { back() {} }, Date: FakeDate, requestAnimationFrame: (cb) => later(cb, 16),
    globalThis: null, crypto: globalThis.crypto, TextEncoder, URL, URLSearchParams, setTimeout: later, clearTimeout, btoa, console,
  });
  ctx.globalThis = ctx;
  ctx.__fake = fake;
  if (local) {
    //  웹 저장소(localStorage) — 공유 창 준비(#6565)가 실행 설정을 읽는다. 안 주면 없는 문서(읽기가 던진다)와 같다.
    const keys = () => Object.keys(local);
    ctx.localStorage = { get length() { return keys().length; }, key: (i) => keys()[i] ?? null, getItem: (k) => (k in local ? local[k] : null) };
  }
  Object.assign(window, { __fake: fake });
  vm.runInContext(await shellSource(), ctx);
  await new Promise((r) => setTimeout(r, 450));               // 시작 화면의 «알림 먼저» 기다림(300ms)을 넘긴다
  const visibility = async (v) => { document.visibilityState = v; for (const cb of docListeners.visibilitychange || []) cb(); await new Promise((r) => setTimeout(r, 20)); };
  const emit = async (ev, e = {}) => { for (const cb of winListeners[ev] || []) cb(e); await new Promise((r) => setTimeout(r, 20)); };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const covered = () => !names(fake.calls).includes("LivelyLaunch.hide");
  return { fake, nav, forms, els, visibility, emit, wait, covered, html: document.documentElement.dataset, navigator, fire: async (name, payload) => { for (const cb of fake.listeners[name] || []) await cb(payload); await new Promise((r) => setTimeout(r, 20)); } };
}

const names = (calls) => calls.map((c) => c[0]);

test("S1 우리 주소가 아닌 문서 · 보통 브라우저 — 아무 리스너도 걸지 않는다", async () => {
  const foreign = await runShell({ href: "https://accounts.google.com/signin" });
  assert.deepEqual(Object.keys(foreign.fake.listeners), []);
  const browser = await runShell({ href: "https://lively-46e3.app.lvly.io/ui/", native: false });
  assert.deepEqual(Object.keys(browser.fake.listeners), []);
});

test("S2 시작 화면 — 기억한 곳이 없으면 머물고, [로그인] 은 시스템 브라우저로 PKCE 로그인 주소를 연다", async () => {
  const s = await runShell({ href: "capacitor://localhost/" });
  assert.deepEqual(s.nav, []);
  await s.els.login.handlers[0]();
  await new Promise((r) => setTimeout(r, 20));
  const open = s.fake.calls.find((c) => c[0] === "Browser.open");
  assert.ok(open, "Browser.open 을 불렀다");
  const url = new URL(open[1].url);
  assert.equal(url.origin + url.pathname, "https://app.lvly.io/app/mobile-login");
  const pending = JSON.parse(s.fake.store["lively.login"]);
  assert.equal(url.searchParams.get("state"), pending.state);
  assert.match(url.searchParams.get("challenge"), /^[A-Za-z0-9_-]{43}$/);
});

test("S3 시작 화면 — 지난번 워크스페이스가 있으면 곧장 그리로(눌린 알림이 없을 때)", async () => {
  const s = await runShell({ href: "capacitor://localhost/", store: { "lively.last": JSON.stringify({ slug: "lively-46e3", url: "https://lively-46e3.app.lvly.io/ui/" }) } });
  assert.deepEqual(s.nav, [["replace", "https://lively-46e3.app.lvly.io/ui/"]]);
});

test("S4 로그인에서 돌아옴 — state 가 맞으면 브라우저를 닫고 계정 서버로 코드 · verifier · 설치 신원을 폼으로 보낸다", async () => {
  const store = { "lively.login": JSON.stringify({ verifier: "v".repeat(43), state: "s".repeat(24), at: Date.now() }), "lively.push": JSON.stringify({ token: "tok-1", synced: true }) };
  const s = await runShell({ href: "capacitor://localhost/?signed_out=1", store });
  await s.fire("App.appUrlOpen", { url: `lively://auth?code=${"c".repeat(43)}&state=${"s".repeat(24)}` });
  assert.ok(names(s.fake.calls).includes("Browser.close"));
  assert.equal(s.forms.length, 1);
  const f = s.forms[0];
  assert.equal(f.method, "POST");
  assert.equal(f.action, "https://app.lvly.io/app/v1/mobile-session");
  const fields = Object.fromEntries(f.children.map((i) => [i.name, i.value]));
  assert.equal(fields.code, "c".repeat(43));
  assert.equal(fields.code_verifier, "v".repeat(43));
  assert.match(fields.installation_id, /^[0-9a-f-]{36}$/);
  assert.match(fields.installation_secret, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(fields.platform, "ios");
  assert.equal(fields.push_env, "production");
  assert.equal(fields.push_token, "tok-1", "이미 받은 푸시 열쇠는 로그인과 함께 묶는다");
  assert.equal(s.fake.store["lively.login"], undefined, "한 번 쓴 열쇠는 버린다");
});

test("S5 로그인에서 돌아옴 — state 가 다르거나 · 기다리는 로그인이 없거나 · 다른 스킴이면 아무것도 보내지 않는다", async () => {
  const pending = JSON.stringify({ verifier: "v".repeat(43), state: "s".repeat(24), at: Date.now() });
  const a = await runShell({ href: "capacitor://localhost/?x=1", store: { "lively.login": pending } });
  await a.fire("App.appUrlOpen", { url: `lively://auth?code=${"c".repeat(43)}&state=${"t".repeat(24)}` });
  assert.equal(a.forms.length, 0);
  const b = await runShell({ href: "capacitor://localhost/?x=1" });
  await b.fire("App.appUrlOpen", { url: `lively://auth?code=${"c".repeat(43)}&state=${"s".repeat(24)}` });
  assert.equal(b.forms.length, 0);
  const c = await runShell({ href: "capacitor://localhost/?x=1", store: { "lively.login": pending } });
  await c.fire("App.appUrlOpen", { url: `lively-qa://auth?code=${"c".repeat(43)}&state=${"s".repeat(24)}` });
  assert.equal(c.forms.length, 0, "운영 빌드는 QA 스킴을 받지 않는다");
});

test("S6 워크스페이스 화면 — 그곳을 기억하고, 권한을 물어 등록하고, 받은 열쇠를 설치 비밀로 계정 서버에 알린다", async () => {
  const s = await runShell({
    href: "https://lively-46e3.app.lvly.io/ui/#/s/box-1",
    answers: { "Push.checkPermissions": () => ({ receive: "prompt" }), "Push.requestPermissions": () => ({ receive: "granted" }), "Http.post": () => ({ status: 200 }) },
  });
  assert.deepEqual(JSON.parse(s.fake.store["lively.last"]).url, "https://lively-46e3.app.lvly.io/ui/");
  assert.deepEqual(names(s.fake.calls).filter((n) => n.startsWith("Push.")), ["Push.checkPermissions", "Push.requestPermissions", "Push.register"]);
  assert.ok(!names(s.fake.calls).includes("LivelyShell.pushSupport"), "iOS 에는 그 플러그인이 없다 — 묻지 않는다");
  await s.fire("Push.registration", { value: "apns-token-1" });
  const post = s.fake.calls.find((c) => c[0] === "Http.post");
  assert.equal(post[1].url, "https://app.lvly.io/app/v1/installations/token");
  assert.equal(post[1].data.push_token, "apns-token-1");
  assert.match(post[1].data.installation_secret, /^[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(JSON.parse(s.fake.store["lively.push"]), { token: "apns-token-1", synced: true });
});

test("S7 안드로이드 워크스페이스 — 알림 칸을 만들고, 앱이 열려 있을 때 온 알림은 로컬 알림으로 띄운다", async () => {
  const s = await runShell({
    href: "https://lively-46e3.app.lvly.io/ui/", platform: "android",
    answers: { "LivelyShell.pushSupport": () => ({ ready: true }), "Push.checkPermissions": () => ({ receive: "granted" }) },
  });
  assert.ok(names(s.fake.calls).includes("Push.createChannel"));
  await s.fire("Push.pushNotificationReceived", { title: "Lively", body: "작업을 마쳤어요 — 세션", data: { key: "s:box-1:idle:1", url: "https://app.lvly.io/ws/x/enter" } });
  const sched = s.fake.calls.find((c) => c[0] === "Local.schedule");
  assert.equal(sched[1].notifications[0].channelId, "lively_alerts");
  assert.equal(sched[1].notifications[0].body, "작업을 마쳤어요 — 세션");
});

test("S7b 안드로이드 — 파이어베이스 설정(google-services.json)이 없는 빌드는 권한도 묻지 않고 등록하지 않는다(등록이 앱을 죽인다)", async () => {
  for (const answer of [() => ({ ready: false }), () => undefined]) {
    const s = await runShell({
      href: "https://lively-46e3.app.lvly.io/ui/", platform: "android",
      answers: { "LivelyShell.pushSupport": answer, "Push.checkPermissions": () => ({ receive: "granted" }) },
    });
    const called = names(s.fake.calls);
    assert.ok(called.includes("LivelyShell.pushSupport"), "배선: 먼저 물었다");
    assert.deepEqual(called.filter((n) => /^Push\.(checkPermissions|requestPermissions|createChannel|register)$/.test(n)), []);
  }
});

test("S8 알림을 누르면 — 우리 주소면 그리로, 아니면 그대로", async () => {
  const s = await runShell({ href: "https://lively-46e3.app.lvly.io/ui/", answers: { "Push.checkPermissions": () => ({ receive: "denied" }) } });
  const to = "https://app.lvly.io/ws/3f2b1a7c-0000-4000-8000-000000000000/enter?to=%23%2Fs%2Fbox-1";
  await s.fire("Push.pushNotificationActionPerformed", { notification: { data: { url: to } } });
  assert.deepEqual(s.nav, [["assign", to]]);
  await s.fire("Push.pushNotificationActionPerformed", { notification: { data: { url: "https://evil.example/" } } });
  assert.equal(s.nav.length, 1, "남의 주소로는 가지 않는다");
});

test("S9 계정 서버 로그인 화면 — 로그인이 풀렸다: 이 설치의 푸시를 끊고 시작 화면으로", async () => {
  const s = await runShell({ href: "https://lvly.io/login?to=%2Fws%2Fx%2Fenter", store: { "lively.last": JSON.stringify({ url: "https://lively-46e3.app.lvly.io/ui/" }) }, answers: { "Http.post": () => ({ status: 200 }) } });
  const post = s.fake.calls.find((c) => c[0] === "Http.post");
  assert.equal(post[1].url, "https://app.lvly.io/app/v1/installations/remove");
  assert.equal(s.fake.store["lively.last"], undefined);
  assert.deepEqual(s.nav, [["replace", "capacitor://localhost/?signed_out=1"]]);
});

// ── 공유 창 준비(#6565) — 사양 표 10행(스크래치 spec-share-sync.md 와 같은 표) ──
const WS = "https://lively-46e3.app.lvly.io/ui/#/s/box-1";
const DENY = { "Push.checkPermissions": () => ({ receive: "denied" }) };
const shareCalls = (s, op) => s.fake.calls.filter((c) => c[0] === `LivelyShare.${op}`);
//  셸은 vm 안에서 돈다 — 그 안에서 만든 객체는 원형이 달라 deepStrictEqual 이 다르다고 본다. 값만 견준다.
const plain = (o) => JSON.parse(JSON.stringify(o));

test("S11 iOS 워크스페이스 — 주소와 실행 설정 열쇠만 넘긴다(토큰 · 비슷한 이름은 빼고) [표 1·2]", async () => {
  const local = {
    "lively_term_create_prefs::m-1": '{"harness":"codex"}', "lively_term_create_prefs": "{}",
    "lively_ui_token": "secret-token", "lively_term_create_prefs_x": "nope", "xlively_term_create_prefs": "nope",
  };
  const s = await runShell({ href: WS, local, answers: DENY });
  assert.equal(shareCalls(s, "save").length, 1);
  assert.equal(shareCalls(s, "save")[0][1].url, "https://lively-46e3.app.lvly.io/ui/");
  assert.deepEqual(plain(shareCalls(s, "save")[0][1].prefs), { "lively_term_create_prefs::m-1": '{"harness":"codex"}', "lively_term_create_prefs": "{}" });
});

test("S12 iOS 워크스페이스 — 웹 저장소가 없는 문서여도 주소는 넘긴다(빈 설정) [표 3]", async () => {
  const s = await runShell({ href: WS, answers: DENY });   // local 없음 = localStorage 를 부르면 던진다
  assert.equal(shareCalls(s, "save").length, 1);
  assert.deepEqual(plain(shareCalls(s, "save")[0][1].prefs), {});
});

test("S13 앱을 떠날 때(숨김) 그때의 값을 다시 넘기고, 다시 보일 때는 넘기지 않는다 [표 4·5]", async () => {
  const local = { "lively_term_create_prefs::m-1": '{"harness":"codex"}' };
  const s = await runShell({ href: WS, local, answers: DENY });
  local["lively_term_create_prefs::m-1"] = '{"harness":"claude"}';
  await s.visibility("hidden");
  assert.equal(shareCalls(s, "save").length, 2);
  assert.deepEqual(plain(shareCalls(s, "save")[1][1].prefs), { "lively_term_create_prefs::m-1": '{"harness":"claude"}' });
  await s.visibility("visible");
  assert.equal(shareCalls(s, "save").length, 2);
});

test("S14 넘기기가 실패해도 푸시 등록은 그대로 한다 [표 6]", async () => {
  const s = await runShell({ href: WS, local: {}, answers: { "LivelyShare.save": () => Promise.reject(new Error("keychain")), "Push.checkPermissions": () => ({ receive: "granted" }) } });
  assert.equal(shareCalls(s, "save").length, 1, "배선: 넘기기를 시도했다");
  assert.ok(names(s.fake.calls).includes("Push.register"));
});

test("S15 안드로이드는 넘기지도 지우지도 않는다(같은 웹뷰 저장소) [표 7·9]", async () => {
  const a = await runShell({ href: WS, platform: "android", local: { "lively_term_create_prefs": "{}" }, answers: { "LivelyShell.pushSupport": () => ({ ready: false }) } });
  assert.ok(names(a.fake.calls).includes("LivelyShell.pushSupport"), "배선: 워크스페이스 문서로 돌았다");
  assert.ok(!names(a.fake.calls).some((n) => n.startsWith("LivelyShare.")));
  const out = await runShell({ href: "https://lvly.io/login", platform: "android", answers: { "Http.post": () => ({ status: 200 }) } });
  assert.ok(names(out.fake.calls).includes("Http.post"), "배선: 로그아웃 처리를 탔다");
  assert.ok(!names(out.fake.calls).some((n) => n.startsWith("LivelyShare.")));
});

test("S16 iOS 로그아웃은 공유 창 몫을 지우고, 시작 화면은 넘기지 않는다 [표 8·10]", async () => {
  const out = await runShell({ href: "https://lvly.io/login", answers: { "Http.post": () => ({ status: 200 }) } });
  assert.equal(shareCalls(out, "clear").length, 1);
  const order = names(out.fake.calls);
  assert.ok(order.indexOf("LivelyShare.clear") < order.indexOf("Http.post"), "망을 기다리는 사이 앱이 꺼져도 옛 로그인이 남지 않게 먼저 지운다: " + order);
  const start = await runShell({ href: "capacitor://localhost/", local: { "lively_term_create_prefs": "{}" } });
  assert.equal(shareCalls(start, "save").length, 0);
});

test("S17 iOS 워크스페이스 — 중앙 컴퓨터 안내의 «다시 보지 않기» 도 넘긴다(공유 창의 저장소는 매번 비어 있어 안 넘기면 보낼 때마다 다시 묻는다) [표 11]", async () => {
  const local = { "lively-central-notice-skip:m-1": "1", "lively-central-notice": "nope", "xlively-central-notice-skip:m-1": "nope" };
  const s = await runShell({ href: WS, local, answers: DENY });
  assert.deepEqual(plain(shareCalls(s, "save")[0][1].prefs), { "lively-central-notice-skip:m-1": "1" });
});

test("S10 계정 서버가 로그인 실패 화면을 주면 시작 화면으로 «다시 시도» 를 띄운다", async () => {
  const s = await runShell({ href: "https://app.lvly.io/app/v1/mobile-session", meta: true });
  assert.deepEqual(s.nav, [["replace", "capacitor://localhost/?login_failed=1"]]);
});

// ── 켤 때의 화면(#6916) — 로그인한 사람에게 로그인 화면이 보이지 않는다 ──
//  덮개(네이티브)는 «걷어라» 만 듣는다. 여기서는 언제 그 말을 하나, 시작 화면이 무엇을 보이나를 본다.
const LAST = { "lively.last": JSON.stringify({ slug: "lively-46e3", url: "https://lively-46e3.app.lvly.io/ui/" }) };
const HOME = "https://lively-46e3.app.lvly.io/ui/";
const booted = () => ({ app: { hidden: true }, gate: { hidden: true } });
const BAR = { detail: { version: 1, headerVisible: true, terminal: false } };

test("S18 로그인한 사람이 켰다 — 로고만 보인 채 워크스페이스로 가고, 덮개를 걷지 않는다", async () => {
  const s = await runShell({ href: "capacitor://localhost/", store: LAST });
  assert.deepEqual(s.nav, [["replace", HOME]]);
  assert.equal(s.html.view, "opening");
  assert.ok(s.covered(), "워크스페이스가 그려지기 전에 걷었다");
});

test("S19 로그인 전 · 로그아웃 뒤 — 로그인 화면을 세우고 덮개를 걷는다", async () => {
  for (const href of ["capacitor://localhost/", "capacitor://localhost/?signed_out=1", "capacitor://localhost/?login_failed=1"]) {
    const s = await runShell({ href, store: href.includes("?") ? LAST : {} });
    assert.equal(s.html.view, "login", href);
    assert.ok(!s.covered(), href);
    assert.deepEqual(s.nav, [], href);
  }
});

test("S20 워크스페이스를 열지 못하면 — 까닭을 말하고 덮개를 걷고, [다시 시도] 는 같은 곳으로 다시 간다", async () => {
  const s = await runShell({ href: "capacitor://localhost/", store: LAST, fast: 40 });
  assert.equal(s.html.view, "stuck");
  assert.match(s.els.status.textContent, /열지 못했습니다\..*다시 시도하세요\.$/);
  assert.ok(!s.covered());
  s.els.retry.handlers[0]();
  await s.wait(5);
  assert.equal(s.html.view, "opening", "다시 여는 동안은 로고만");
  await s.wait(20);
  assert.deepEqual(s.nav, [["replace", HOME], ["replace", HOME]]);
});

test("S21 인터넷이 끊겨 있으면 — 12초를 기다리지 않고 바로 그렇게 말한다", async () => {
  const s = await runShell({ href: "capacitor://localhost/", store: LAST, online: false });
  assert.equal(s.html.view, "stuck");
  assert.match(s.els.status.textContent, /^인터넷에 연결되어 있지 않습니다\./);
  assert.ok(!s.covered());
});

test("S22 워크스페이스 — 화면이 드러나도 첫 화면을 다 그리고 상단 바가 설 때까지 기다렸다가 걷는다", async () => {
  const page = booted();
  const s = await runShell({ href: HOME, page, bar: true, answers: DENY });
  assert.ok(s.covered(), "아직 부팅 중이다");
  s.html.shell = "booting"; page.app.hidden = false;
  await s.wait(150);
  assert.ok(s.covered(), "껍데기만 섰다");
  s.html.shell = "ready";
  await s.wait(150);
  assert.ok(s.covered(), "상단 바가 아직 없다");
  await s.emit("lively:native-phone-ready", BAR);
  await s.wait(150);
  assert.ok(!s.covered());
});

test("S23 상단 바를 쓰지 않는 기기 — 첫 화면만 다 그리면 걷는다", async () => {
  const page = booted();
  const s = await runShell({ href: HOME, page, answers: DENY });
  s.html.shell = "ready"; page.app.hidden = false;
  await s.wait(150);
  assert.ok(!s.covered());
});

test("S24 표시를 모르는 옛 웹 · 끝내 안 서는 상단 바 — 화면이 드러난 뒤 1.2초면 걷는다", async () => {
  for (const shell of [undefined, "ready"]) {
    const page = booted();
    const s = await runShell({ href: HOME, page, bar: true, answers: DENY });
    if (shell) s.html.shell = shell;
    page.app.hidden = false;
    await s.wait(600);
    assert.ok(s.covered(), `${shell}: 너무 일찍 걷었다`);
    await s.wait(1000);
    assert.ok(!s.covered(), `${shell}: 걷지 않았다`);
  }
});

test("S25 웹이 부팅에서 멈췄다 — 10초면 걷어 웹의 안내가 보이게 한다", async () => {
  for (const [shell, hidden] of [[undefined, true], ["booting", false]]) {
    const page = booted();
    const s = await runShell({ href: HOME, page, bar: true, answers: DENY, fast: 10 });
    s.html.shell = shell; page.app.hidden = hidden;           // 웹은 이 둘을 같은 순간에 바꾼다
    assert.ok(s.covered(), "4.5초");
    await s.wait(900);
    assert.ok(!s.covered(), "13.5초");
  }
});

test("S26 웹의 로그인 문 · 같은 주소로 온 서버 안내 — 곧바로 걷는다", async () => {
  const gate = await runShell({ href: HOME, page: { app: { hidden: true }, gate: { hidden: false } }, bar: true, answers: DENY });
  assert.ok(!gate.covered(), "로그인 문");
  const notice = await runShell({ href: HOME, bar: true, answers: DENY });   // #app 이 없는 문서
  assert.ok(!notice.covered(), "서버 안내");
});

test("S27 지나가는 주소 — 넘어가면 그대로, 1.5초 넘게 서 있으면 걷는다", async () => {
  const s = await runShell({ href: "https://app.lvly.io/ws/x/enter" });
  assert.ok(s.covered());
  await s.wait(1300);
  assert.ok(!s.covered());
});

test("S28 로그인에서 돌아오면 로고만 보이고, 서버에 닿지 못하면 로그인 화면으로 되돌린다", async () => {
  const pending = () => ({ "lively.login": JSON.stringify({ verifier: "v".repeat(43), state: "s".repeat(24), at: Date.now() }) });
  const back = { url: `lively://auth?code=${"c".repeat(43)}&state=${"s".repeat(24)}` };
  const ok = await runShell({ href: "capacitor://localhost/?signed_out=1", store: pending() });
  await ok.fire("App.appUrlOpen", back);
  assert.equal(ok.forms.length, 1);
  assert.equal(ok.html.view, "opening");
  const lost = await runShell({ href: "capacitor://localhost/?signed_out=1", store: pending(), fast: 40 });
  await lost.fire("App.appUrlOpen", back);
  await lost.wait(300);
  assert.equal(lost.html.view, "login");
  assert.match(lost.els.status.textContent, /^로그인을 아직 마치지 못했습니다\./);
});

test("S29 로그인 주소가 앱을 깨웠다 — 폼을 보낸 뒤 지난번 워크스페이스로 새지 않는다", async () => {
  const store = { ...LAST, "lively.login": JSON.stringify({ verifier: "v".repeat(43), state: "s".repeat(24), at: Date.now() }) };
  const s = await runShell({ href: "capacitor://localhost/", store, fast: 40, answers: { "App.getLaunchUrl": () => ({ url: `lively://auth?code=${"c".repeat(43)}&state=${"s".repeat(24)}` }) } });
  assert.equal(s.forms.length, 1);
  assert.deepEqual(s.nav, []);
});

test("S30 알림을 눌러 켰다 — 그 화면으로 바로 가고, 못 열면 같은 곳으로 다시 시도한다", async () => {
  const to = "https://app.lvly.io/ws/3f2b1a7c-0000-4000-8000-000000000000/enter?to=%23%2Fs%2Fbox-1";
  const s = await runShell({ href: "capacitor://localhost/", store: LAST, online: false });
  await s.fire("Push.pushNotificationActionPerformed", { notification: { data: { url: to } } });
  assert.deepEqual(s.nav.at(-1), ["replace", to]);
  await s.wait(400);
  assert.equal(s.html.view, "stuck");
  s.els.retry.handlers[0]();
  await s.wait(20);
  assert.deepEqual(s.nav.at(-1), ["replace", to]);
});

test("S31 안드로이드에는 덮개가 없다 — 시작 화면의 모습만 바꾼다", async () => {
  const s = await runShell({ href: "https://localhost/", platform: "android" });
  assert.equal(s.html.view, "login");
  const w = await runShell({ href: HOME, platform: "android", page: { app: { hidden: false } }, answers: { "LivelyShell.pushSupport": () => ({ ready: false }) } });
  assert.ok(names(w.fake.calls).includes("LivelyShell.pushSupport"), "배선: 워크스페이스 문서로 돌았다");
  assert.ok(s.covered() && w.covered());
});

test("S32 뒤로 밀어 되살아난 시작 화면은 처음부터 다시 정한다", async () => {
  const s = await runShell({ href: "capacitor://localhost/?signed_out=1" });
  await s.emit("pageshow", { persisted: false });
  assert.deepEqual(s.nav, []);
  await s.emit("pageshow", { persisted: true });
  assert.deepEqual(s.nav, [["replace", "capacitor://localhost/"]]);
});

/** 홈의 보내기 단추에 있는 점 — inside 는 단추 안의 요소(점 위에 겹친 «보내는 중» 표시도 여기 든다). */
function pulse(box) {
  const inside = {};
  const button = { contains: (x) => x === inside };
  return { inside, el: { style: {}, closest: () => button, getBoundingClientRect: () => box } };
}

test("S33 홈 — 로고의 점이 앉을 자리를 알리고, 앉을 때까지 웹의 점을 숨긴다", async () => {
  const hidden = pulse({ x: 0, y: 0, width: 0, height: 0 }), at = { x: 339, y: 361, width: 29, height: 29 }, dot = pulse(at);
  let land;
  const s = await runShell({ href: HOME, page: { app: { hidden: false } }, seats: [hidden.el, dot.el], top: dot.inside, fast: 4, answers: { "LivelyLaunch.hide": () => new Promise((r) => { land = r; }) } });
  assert.deepEqual({ ...s.fake.calls.find((c) => c[0] === "LivelyLaunch.hide")[1] }, { kind: "dot", ...at });
  assert.equal(dot.el.style.visibility, "hidden");
  land();
  await s.wait(20);
  assert.equal(dot.el.style.visibility, "");
});

test("S34 앉았다는 답이 오지 않아도 1.5초면 웹의 점을 다시 보인다", async () => {
  const dot = pulse({ x: 339, y: 361, width: 29, height: 29 });
  const s = await runShell({ href: HOME, page: { app: { hidden: false } }, seats: [dot.el], top: dot.inside, fast: 10, answers: { "LivelyLaunch.hide": () => new Promise(() => {}) } });
  await s.wait(150);
  assert.ok(!s.covered());
  assert.equal(dot.el.style.visibility, "");
});

test("S35 점이 다른 것에 가렸거나 화면에 없으면 자리를 주지 않는다", async () => {
  const dot = pulse({ x: 339, y: 361, width: 29, height: 29 });
  for (const top of [null, { contains: () => true }]) {        // 화면 밖 · 점을 품은 바탕(점이 눌리지 않는 자리다)
    const s = await runShell({ href: HOME, page: { app: { hidden: false } }, seats: [dot.el], top, fast: 10 });
    assert.deepEqual({ ...s.fake.calls.find((c) => c[0] === "LivelyLaunch.hide")[1] }, {});
    assert.equal(dot.el.style.visibility, undefined);
  }
});

test("S36 로그인 화면으로 열릴 때 — 덮개의 로고가 옮겨 갈 자리를 알리고, 그동안 화면의 로고를 숨긴다", async () => {
  let land;
  const s = await runShell({ href: "capacitor://localhost/", answers: { "LivelyLaunch.hide": () => new Promise((r) => { land = r; }) } });
  await s.wait(150);
  assert.equal(s.html.view, "login");
  assert.deepEqual({ ...s.fake.calls.find((c) => c[0] === "LivelyLaunch.hide")[1] }, { kind: "logo", x: 117, y: 285, width: 168, height: 46 });
  assert.equal(s.els.opening.style.visibility, "hidden");
  land();
  await s.wait(20);
  assert.equal(s.els.opening.style.visibility, "");
});

test("S37 덮개가 이미 걷혔으면 — 화면의 로고를 숨겼다 보이지 않는다", async () => {
  const s = await runShell({ href: "capacitor://localhost/?signed_out=1", answers: { "LivelyLaunch.status": () => ({ covered: false }) } });
  assert.equal(s.html.view, "login");
  assert.ok(s.covered());                                     // hide 를 부르지 않았다
  assert.equal(s.els.opening.style.visibility, undefined);
});

describe("셸", { concurrency: 8 }, () => { for (const [name, fn] of cases) it(name, fn); });
