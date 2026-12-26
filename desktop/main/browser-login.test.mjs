// 앱의 [브라우저에서 로그인] — 브라우저에 된 로그인을 넘겨받는다 (#6004). 엣지 표 A1–A11 (스크래치 spec.md) 의 행마다 시험 하나.
//  기다리는 자리는 **진짜 HTTP 서버**(node:http, 127.0.0.1)다 — 브라우저 대신 이 시험이 그 주소로 요청을 보낸다.
//  계정 서버는 openUrl 에서 흉내 낸다: 연 주소의 port · challenge · state 를 읽고, 코드 하나를 만들어 그 자리로 보낸다.
//  ⚠ 새 모듈은 동적 import 로 읽는다 — 고치기 전 코드에서는 행마다 빨갛게 떨어진다.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer, request as httpRequest } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

async function mod() {
  const m = await import("./browser-login.mjs").catch(() => null);
  assert.ok(m, "browser-login.mjs 가 없다 — 앱이 브라우저의 로그인을 넘겨받지 못한다");
  return m;
}
const CODE = "Q".repeat(40) + "_-7";
const s256 = (v) => createHash("sha256").update(v).digest("base64url");

/** 브라우저처럼 GET 한 번 — host 를 바꿔 보낼 수 있다. */
function hit(port, path, { method = "GET", host } = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, path, method, headers: host ? { host } : {} }, (res) => {
      let body = ""; res.setEncoding("utf8"); res.on("data", (c) => { body += c; });
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on("error", reject); req.end();
  });
}
const parse = (url) => { const u = new URL(url); return { port: Number(u.searchParams.get("port")), challenge: u.searchParams.get("challenge"), state: u.searchParams.get("state"), u }; };

/** 한 판을 돌린다. browser(url) 가 계정 서버 + 브라우저 노릇을 한다. */
async function run(m, { browser, exchange, timeoutMs = 5000, signal, createServerImpl, acceptServer } = {}) {
  const log = { opened: [], exchanged: [], urls: [] };
  const r = await m.browserLogin({
    base: "https://cp.test/", createServer: createServerImpl || createServer, randomBytes, createHash, signal, timeoutMs, acceptServer,
    //  브라우저는 따로 돈다(앱은 열기만 하고 기다린다) — 탭이 받은 화면까지 읽은 뒤에 판정하도록 그 일을 쥐어 둔다.
    openUrl: async (url) => { log.opened.push(url); if (browser) log.browsing = new Promise((res) => setTimeout(res, 5)).then(() => browser(url, log)); },
    onUrl: (u) => log.urls.push(u),
    exchange: async (a) => { log.exchanged.push(a); return exchange ? exchange(a) : { ok: true, session: { name: "lvly_sid", value: "S", expiresIn: 1 }, account: { email: "a@x.co" }, workspaces: [] }; },
  });
  await log.browsing;
  return { r, log };
}
const good = (url, log) => { const p = parse(url); return hit(p.port, `/lively-login?code=${CODE}&state=${encodeURIComponent(p.state)}`).then((x) => { log.page = x; }); };

test("A1 · A8 · A10 ★ 맞는 요청 — 코드를 한 번 받아 verifier 와 함께 바꾸고, 탭에 «로그인했습니다» 를 주며 스스로 닫는다", async () => {
  const m = await mod();
  const { r, log } = await run(m, { browser: good });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(log.opened.length, 1);
  const p = parse(log.opened[0]);
  assert.equal(p.u.origin + p.u.pathname, "https://cp.test/app/desktop-login", "계정 서버의 입구가 아니다");
  assert.ok(p.port >= 1024 && p.port <= 65535);
  assert.deepEqual(log.urls, log.opened, "[브라우저 다시 열기] 가 다른 주소를 연다");
  assert.equal(log.exchanged.length, 1);
  assert.equal(log.exchanged[0].code, CODE);
  assert.equal(s256(log.exchanged[0].verifier), p.challenge, "주소에 실은 challenge 와 교환에 낸 verifier 가 짝이 아니다");
  assert.ok(!log.opened[0].includes(log.exchanged[0].verifier), "verifier 를 주소에 실었다");
  assert.equal(log.page.status, 200);
  assert.match(log.page.body, /<h1[^>]*>Lively 앱에 로그인하는 중입니다<\/h1>/, "탭 글이 원준 2026-12-10 문구가 아니다");
  assert.match(log.page.body, /<script>window\.close\(\)<\/script>/);
  assert.equal(log.page.headers["cache-control"], "no-store");
  assert.match(String(log.page.headers["content-security-policy"]), /default-src 'none'/);
  assert.ok(!log.page.body.includes(CODE), "탭 화면에 코드를 적었다");
});

test("A2 · A3 · A4 · A5 받을 수 없는 요청은 거절하고 기다림을 끝내지 않는다 — 뒤의 맞는 요청은 받는다", async () => {
  const m = await mod();
  const seen = [];
  const { r, log } = await run(m, {
    browser: async (url, lg) => {
      const p = parse(url);
      seen.push(await hit(p.port, `/lively-login?code=${CODE}&state=${encodeURIComponent(p.state)}x`));        // A2 상태값 틀림
      seen.push(await hit(p.port, `/lively-login?code=${CODE}`));                                               // A2 상태값 없음
      seen.push(await hit(p.port, `/lively-login?state=${encodeURIComponent(p.state)}`));                       // A3 코드 없음
      seen.push(await hit(p.port, `/lively-login?code=${CODE.slice(1)}&state=${encodeURIComponent(p.state)}`)); // A3 모양 틀림
      seen.push(await hit(p.port, `/other?code=${CODE}&state=${encodeURIComponent(p.state)}`));                 // A4 다른 경로
      seen.push(await hit(p.port, `/lively-login?code=${CODE}&state=${encodeURIComponent(p.state)}`, { method: "POST" })); // A4 GET 아님
      seen.push(await hit(p.port, `/lively-login?code=${CODE}&state=${encodeURIComponent(p.state)}`, { host: `evil.test:${p.port}` })); // A5
      await good(url, lg);
    },
  });
  assert.deepEqual(seen.map((x) => x.status), [400, 400, 400, 400, 404, 405, 400]);
  for (const x of [seen[0], seen[1], seen[2], seen[3], seen[6]]) assert.match(x.body, /로그인하지 못했습니다/);
  assert.equal(r.ok, true, "틀린 요청이 기다림을 끝냈다");
  assert.equal(log.exchanged.length, 1, "틀린 요청의 코드로 교환했다");
  assert.equal(log.page.status, 200);
});

test("A6 · A11 취소하면 곧바로 끝나고 포트를 닫는다", async () => {
  const m = await mod();
  const ctl = new AbortController();
  let port = 0;
  const p = run(m, { signal: ctl.signal, browser: async (url) => { port = parse(url).port; ctl.abort(); } });
  const { r, log } = await p;
  assert.deepEqual(r, { ok: false, cancelled: true });
  assert.equal(log.exchanged.length, 0);
  await assert.rejects(() => hit(port, "/lively-login"), /ECONNREFUSED/, "끝난 뒤에도 포트가 열려 있다");
});

test("A7 시간이 지나면 사유를 말하고 포트를 닫는다", async () => {
  const m = await mod();
  let port = 0;
  const { r } = await run(m, { timeoutMs: 60, browser: async (url) => { port = parse(url).port; } });
  assert.equal(r.ok, false);
  assert.match(r.error, /시간이 지났습니다/);
  await assert.rejects(() => hit(port, "/lively-login"), /ECONNREFUSED/);
});

test("A13 ★ 브라우저 열기가 늦게 돌아와도 — 그 전에 온 코드를 받는다(이미 로그인된 브라우저는 곧바로 보낸다)", async () => {
  const m = await mod();
  const log = { exchanged: [] };
  const r = await m.browserLogin({
    base: "https://cp.test/", createServer, randomBytes, createHash, timeoutMs: 3000,
    //  openUrl 이 돌아오기 전에 브라우저의 요청이 앱에 닿는다(Windows 에서 열기가 늦게 돌아오는 경우). 답은 그 뒤에 온다.
    openUrl: async (url) => { log.browsing = good(url, log); await new Promise((res) => setTimeout(res, 150)); },
    exchange: async (a) => { log.exchanged.push(a); return { ok: true, session: { name: "lvly_sid", value: "S", expiresIn: 1 }, account: {}, workspaces: [] }; },
  });
  await log.browsing;
  assert.equal(r.ok, true, `열기 전에 온 코드를 놓쳤다: ${JSON.stringify(r)}`);
  assert.equal(log.exchanged.length, 1);
  assert.equal(log.page.status, 200, "탭에 실패 화면을 줬다");
});

test("A9 이 컴퓨터에서 기다릴 수 없으면(포트를 못 연다) fallback — 브라우저를 열지 않는다", async () => {
  const m = await mod();
  const broken = (h) => { const s = createServer(h); s.listen = function () { setImmediate(() => s.emit("error", new Error("EACCES"))); return s; }; return s; };
  const { r, log } = await run(m, { createServerImpl: broken });
  assert.equal(r.ok, false); assert.equal(r.fallback, true);
  assert.equal(log.opened.length, 0, "기다리지 못하는데 브라우저를 열었다");
});

test("A14 OS 가 준 포트가 계정 서버가 받는 범위(32768~) 밖이면 fallback — 브라우저를 열지 않고 포트를 닫는다", async () => {
  const m = await mod();
  assert.equal(m.EPHEMERAL_MIN, 32768);
  let closed = 0;
  const low = (port) => (h) => { const sv = createServer(h); const real = sv.address.bind(sv); sv.address = () => ({ ...real(), port }); const c = sv.close.bind(sv); sv.close = (...a) => { closed++; return c(...a); }; return sv; };
  const { r, log } = await run(m, { createServerImpl: low(32767) });
  assert.equal(r.ok, false); assert.equal(r.fallback, true);
  assert.equal(log.opened.length, 0, "계정 서버가 받지 않을 포트로 브라우저를 열었다");
  assert.equal(closed, 1, "열어 둔 포트를 닫지 않았다");
  //  경계: 32768 은 받는다(브라우저를 연다).
  const ok = await run(m, { createServerImpl: low(32768), timeoutMs: 50 });
  assert.equal(ok.log.opened.length, 1);
});

test("A10′ 교환이 실패하면 탭에 «로그인하지 못했습니다» 를 주고 사유를 말한다(네트워크와 그 밖을 가른다)", async () => {
  const m = await mod();
  for (const [x, want] of [[{ ok: false, reason: "bad_code" }, /받지 못했습니다/], [{ ok: false, reason: "network" }, /서버에 연결하지 못했습니다/]]) {
    const { r, log } = await run(m, { browser: good, exchange: () => x });
    assert.equal(r.ok, false); assert.match(r.error, want);
    assert.equal(log.page.status, 400);
    assert.match(log.page.body, /로그인하지 못했습니다/);
  }
});

test("A12 판정 함수 — 경계: localhost 이름도 받는다 · 포트가 다르면 받지 않는다", async () => {
  const m = await mod();
  const base = { method: "GET", url: `/lively-login?code=${CODE}&state=sss`, port: 5000, state: "sss" };
  assert.equal(m.judgeCallback({ ...base, host: "127.0.0.1:5000" }).code, CODE);
  assert.equal(m.judgeCallback({ ...base, host: "localhost:5000" }).code, CODE);
  assert.equal(m.judgeCallback({ ...base, host: "127.0.0.1:5001" }).code, null);
  assert.equal(m.judgeCallback({ ...base, host: "" }).code, null);
  assert.equal(m.judgeCallback({ ...base, host: "127.0.0.1:5000", state: "ssss" }).code, null, "길이가 다른 상태값");
});

test("A15 앱 로그인 창의 단추 이름은 [계속하기] 다(원준 2026-12-10 → 2026-12-13 «Lively 앱 열기 → 계속하기»)", () => {
  const html = readFileSync(fileURLToPath(new URL("../renderer/index.html", import.meta.url)), "utf8");
  assert.match(html, /<button class="btn pri wide" id="go-cloud">계속하기<\/button>/);
  assert.ok(!html.includes(">브라우저에서 로그인<"), "옛 단추 이름이 남았다");
  assert.ok(!html.includes(">Lively 앱 열기<"), "옛 단추 이름이 남았다 — 이미 앱 안이라 «앱 열기» 는 어색하다");
});

// ── CS. 회사 서버 주소를 넘겨받는다 (#6719) ─────────────────────────────────
//  회사 도메인이라 가입이 막힌 사람을 계정 서버가 그 회사 라이블리로 보낸다(lvly-cloud appdl.ts serverHandoffUrl · signup.ts companyScreen).
const CORP = "https://lively.corp.test";
const toServer = (server, st) => (url, log) => { const p = parse(url); return hit(p.port, `/lively-login?${new URLSearchParams({ server, state: st ?? p.state })}`).then((x) => { (log.pages ||= []).push(x); }); };

test("CS1 ★ 코드 대신 온 회사 주소 — 로그인도 교환도 하지 않고 그 주소만 돌려준다 · 탭은 앱에서 이어 하라고 말한다", async () => {
  const m = await mod();
  const { r, log } = await run(m, { acceptServer: true, browser: toServer(CORP) });
  assert.deepEqual(r, { ok: false, server: CORP });
  assert.equal(log.exchanged.length, 0);
  assert.equal(new URL(log.opened[0]).searchParams.get("server"), "1", "계정 서버가 이 앱이 주소를 받는지 알 수 없다");
  const page = log.pages[0];
  assert.equal(page.status, 200);
  assert.match(page.body, /<h1[^>]*>Lively 앱에서 이어서 진행하세요<\/h1>/);
  assert.match(page.body, /\[다음\]/);
  assert.ok(!page.body.includes("corp.test"), "받은 값을 탭에 적는다");
  assert.ok(!page.body.includes("window.close"), "할 일을 읽기 전에 닫는다");
});

test("CS2 ★ 받겠다고 하지 않은 로그인(회사 서버 · 업그레이드) — 주소에 표식이 없고, 온 주소는 거절하고 계속 기다린다", async () => {
  const m = await mod();
  const { r, log } = await run(m, { browser: async (u, lg) => { await toServer(CORP)(u, lg); await good(u, lg); } });
  assert.equal(r.ok, true, "주소가 기다림을 끝냈다");
  assert.equal(new URL(log.opened[0]).searchParams.has("server"), false);
  assert.equal(log.pages[0].status, 400);
});

test("CS3 ★ 받을 수 없는 요청은 거절하고 계속 기다린다 — state 틀림 · 웹 주소 아님 · 이름을 속이는 꼴 · 너무 김 · 빈 값 · 코드와 함께 온 것", async () => {
  const m = await mod();
  const bad = ["javascript:alert(1)", "file:///etc/passwd", "lively://open", "lively.corp.test", "https://corp.test@evil.test", "https://a:b@evil.test", `https://a.test/${"x".repeat(500)}`, ""];
  const { r, log } = await run(m, { acceptServer: true, browser: async (u, lg) => {
    await toServer(CORP, "s".repeat(24))(u, lg);
    for (const b of bad) await toServer(b)(u, lg);
    const p = parse(u);
    lg.pages.push(await hit(p.port, `/lively-login?code=short&server=${encodeURIComponent(CORP)}&state=${p.state}`));
    await good(u, lg);
  } });
  assert.deepEqual(log.pages.map((x) => x.status), Array(bad.length + 2).fill(400));
  assert.equal(r.ok, true);
  assert.equal(log.exchanged.length, 1);
});

test("CS4 주소의 꼴 — 경로와 포트는 남기고 끝 빗금만 뗀다 · 길이 경계 500자", async () => {
  const m = await mod();
  assert.equal(m.handedServer("https://lively.corp.test/"), CORP);
  assert.equal(m.handedServer("https://portal.corp.test/lively/"), "https://portal.corp.test/lively");
  assert.equal(m.handedServer("http://10.0.0.5:8080"), "http://10.0.0.5:8080");
  const at = (n) => "https://a.test/" + "x".repeat(n - 15);
  assert.equal(m.handedServer(at(500)), at(500));
  assert.equal(m.handedServer(at(501)), null);
  for (const v of [null, undefined, 5, {}]) assert.equal(m.handedServer(v), null);
});

/** 로그인 창의 화면 코드(renderer/app.js)를 가짜 화면에서 돌린다 — 메인이 보낸 상태가 주소 칸에 어떻게 남는지 본다. */
async function signinWindow() {
  const els = new Map(), calls = [];
  const el = (id) => { if (!els.has(id)) els.set(id, { id, value: "", textContent: "", on: {}, disabled: false, focus() {}, setAttribute() {}, classList: { set: new Set(), toggle(c, v) { v ? this.set.add(c) : this.set.delete(c); } }, addEventListener(t, f) { this.on[t] = f; } }); return els.get(id); };
  let push = null;
  const ctx = { document: { getElementById: el, body: { classList: { toggle() {} } } }, console, window: { lively: {
    onSignin: (f) => { push = f; }, getState: async () => ({ signin: { screen: "start", error: null, code: "", cloud: true, gw: "" } }),
    loginStart: async (...a) => { calls.push(a); return { ok: false, error: null }; }, loginCancel() {}, loginReopen() {},
    gatewayAdvice: async (v) => (v === "bad" ? { error: "틀린 주소" } : { url: v, error: "", hint: "" }),
  } } };
  vm.runInNewContext(readFileSync(fileURLToPath(new URL("../renderer/app.js", import.meta.url)), "utf8"), ctx);
  const tick = () => new Promise((r) => setTimeout(r, 0));
  await tick();
  return { el, calls, push: async (v) => { push(v); await tick(); }, shown: () => ["start", "server", "wait"].filter((x) => !el(`scr-${x}`).classList.set.has("hidden")) };
}

test("CS5 ★ 로그인 창 — 넘어온 주소가 칸에 채워지고 [다음] 을 누르기 전에는 연결하지 않는다 · 누르면 그 주소로", async () => {
  const w = await signinWindow();
  await w.push({ screen: "server", error: null, code: "", cloud: true, gw: CORP });
  assert.deepEqual(w.shown(), ["server"]);
  assert.equal(w.el("gw").value, CORP);
  assert.match(w.el("gw-hint").textContent, /브라우저에서 받은 주소입니다/);
  assert.equal(w.calls.length, 0, "사람이 누르기 전에 연결했다");
  w.el("gw-go").on.click();
  assert.deepEqual(w.calls, [["gateway", CORP]]);
});

test("CS6 ★ 사람이 고친 주소를 덮지 않는다 — 같은 상태가 다시 와도 그대로 · 실패 사유가 남는다 · 새로 넘어오면 다시 채운다", async () => {
  const w = await signinWindow();
  await w.push({ screen: "server", error: null, gw: CORP });
  w.el("gw").value = "https://other.test"; await w.el("gw").on.input();
  assert.equal(w.el("gw-hint").textContent, "https:// 는 생략해도 됩니다.");
  await w.push({ screen: "server", error: "연결하지 못했습니다", gw: CORP });
  assert.equal(w.el("gw").value, "https://other.test");
  assert.equal(w.el("gw-err").textContent, "연결하지 못했습니다");
  await w.push({ screen: "wait", error: null, gw: "" });   // [계속하기] 를 다시 눌렀다
  await w.push({ screen: "server", error: null, gw: CORP });
  assert.equal(w.el("gw").value, CORP);
});

test("CS7 넘어온 주소가 없던 사람이 손으로 친 주소는 [계속하기] 를 눌렀다 와도 남는다", async () => {
  const w = await signinWindow();
  w.el("gw").value = "lively.corp.test";
  await w.push({ screen: "wait", error: null, gw: "" });
  await w.push({ screen: "start", error: null, gw: "" });
  assert.equal(w.el("gw").value, "lively.corp.test");
});

// ── 배선(main.mjs loginStart) ───────────────────────────────────────────────
const main = readFileSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), "utf8");
test("W1 ★ [브라우저에서 로그인](cloud) 은 넘겨받기로 시작하고, 기다릴 수 없을 때만 기기 코드로 간다 — 회사 서버(gateway)는 종전 그대로", () => {
  const at = main.indexOf("async function loginStart(");
  const fn = main.slice(at, main.indexOf("\n}\n", at));
  const i = (s) => { const k = fn.indexOf(s); assert.ok(k >= 0, `없음: ${s}`); return k; };
  assert.ok(i("if (cloud) {") < i("handed = await browserLogin({") && i("handed = await browserLogin({") < i("const s0 = await deviceStart("), "기기 코드를 먼저 연다");
  assert.match(fn, /setSignin\(\{ screen: "wait", code: "", cloud, error: null, gw: "" \}\);/, "넘겨받기 창에 코드 칸이나 앞서 받은 주소가 남는다");
  assert.match(fn, /exchange: \(\{ code, verifier \}\) => exchangeCode\(\{ base, code, verifier, fetchImpl: fetch \}\),/, "verifier 를 교환에 싣지 않는다");
  assert.match(fn, /if \(handed\.fallback\) handed = null;\s*else if \(!handed\.ok\) return fail\(handed\.cancelled \? null : handed\.error\);/);
  assert.match(fn, /if \(handed\) r = \{ ok: true, accountSession: handed\.session\.value, handoff: handed \};\s*else \{/);
  assert.match(fn, /switchAccountSession\(r\.handoff \? r\.handoff\.session : \{ value: r\.accountSession, expiresIn: null \}\)/, "받은 세션의 수명을 버린다");
  assert.match(fn, /openSignedIn\(r\.handoff \? \{ list: r\.handoff\.workspaces \} : \{\}\)/, "받은 워크스페이스 목록으로 고르지 않는다");
  assert.ok(i("hideSignIn();") < i("bringAppFront();"), "브라우저 뒤의 앱 창을 앞으로 올리지 않는다");
  //  Windows 는 창 가로채기를 막는다 — 잠깐 맨 위로 올렸다 내린다(올린 채로 두지 않는다).
  const front = main.slice(main.indexOf("function bringFront(w)"), main.indexOf("\n}\n", main.indexOf("function bringFront(w)")));
  assert.match(main, /const bringAppFront = \(\) => bringFront\(appWin\);/);
  assert.match(front, /if \(process\.platform === "win32"\) \{ w\.setAlwaysOnTop\(true\); w\.show\(\); w\.focus\(\); w\.setAlwaysOnTop\(false\); \}/);
  assert.match(front, /if \(process\.platform === "darwin"\) app\.focus\(\{ steal: true \}\);/);
  //  넘겨받기의 기다림도 [취소] · [브라우저 다시 열기] 가 닿는 자리(loginAbort · loginUrl)를 쓴다.
  assert.match(fn, /onUrl: \(u\) => \{ loginUrl = u; \},/);
  assert.ok(i("loginAbort = ctl;") < i("handed = await browserLogin({"));
});

test("W2 ★ 회사 주소를 받으면 채운 화면을 앞으로 올리고 끝난다 — 세션도 회사 서버 연결도 시작하지 않는다 · [계속하기] 에서만 받는다", () => {
  const at = main.indexOf("async function loginStart(");
  const fn = main.slice(at, main.indexOf("\n}\n", at));
  const a = fn.indexOf("if (handed.server) {"), body = fn.slice(a, fn.indexOf("\n      }\n", a));
  assert.ok(a > 0 && a < fn.indexOf("if (handed.fallback)") && a < fn.indexOf("deviceStart("), "받은 주소를 다른 답으로 다룬다");
  assert.match(body, /setSignin\(\{ screen: "server", error: null, code: "", gw: handed\.server \}\);\s*showSignIn\(\);\s*bringFront\(win\);\s*return \{ ok: false, error: null \};/);
  assert.equal(main.split("acceptServer: true").length - 1, 1, "업그레이드 로그인도 주소를 받는다");
});
