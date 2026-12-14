// 데스크톱 앱이 회사 서버의 브라우저 로그인을 넘겨받는 입구(#6238) — 사양 표(spec-failfirst).
//  실제 express 라우트에 실제 HTTP 로 붙는다. 사람 판정 · 코드 저장 · 세션 만들기만 대본으로 갈아 끼운다(DB 없음).
//
//  ★ 핵심(보안) — D1 · D2: 주소에 값이 실려 온 요청은 **로그인돼 있어도** 코드를 만들지 않고 [계속] 화면을 보인다.
//    앱이 연 탭과 이 컴퓨터의 다른 프로그램(AI 포함)이 `open <주소>` 로 연 탭은 Sec-Fetch-Site 가 똑같이 none 이다(#6004 실측).
//
//  D1  GET 값 + 로그인됨 + Sec-Fetch-Site none → 200 [계속] 화면(계정 표시 · 정책 · 틀 막기) · 코드 안 만듦
//  D2  GET 값 + same-origin → 역시 [계속] 화면
//  D3  GET 틀린 값(포트 32767 · 3000 · challenge 42자 · state 짧음 · 값 일부) → 400 · 코드 안 만듦
//  D4  GET 미리 읽기 · 문서 아님 → 400
//  D5  POST [계속] 같은 출처 + 로그인됨 → 303 127.0.0.1:<port>/lively-login?code&state · issue(사람, challenge) · 쥠 쿠키 지움
//  D6  POST [계속] 다른 출처 · cross-site · same-site → 403 · 코드 안 만듦
//  D7  POST [계속] 로그인 안 됨 → 303 /ui/?desktop_login=1#/login · 쥠 쿠키(HttpOnly · Lax · 600 · https 면 __Host- · Secure)
//  D8  ★ GET 값 없음 + 쥠 쿠키 + 로그인됨 → [계속] 화면(쿠키의 값을 숨은 칸에) · 코드 안 만듦 — 쿠키는 위조될 수 있다
//       (http 배포: 같은 호스트의 다른 포트 페이지가 심는다 · 격리 리뷰 2026-12-14)
//  D9  GET 값 없음 + 쿠키 없음/깨짐/포트 틀림/https 에서 __Host- 없는 이름 → 400 · 쿠키 지움
//  D10 GET 값 없음 + 쥠 쿠키 + 로그인 안 됨 → 역시 [계속] 화면 · 코드 안 만듦
//  D11 매니지드(LIVELY_LOGIN_REDIRECT_URL) → GET · POST · 교환 모두 404 · 코드 · 세션 안 만듦
//  D12 교환 — 맞으면 200 {ok, session, expires_at, expires_in} · mintSession(사람) / 틀리면 400 bad_code · 세션 안 만듦
//  D13 [계속] POST 의 출처 판정 표
//  D14 ★ AI 웹 칸(x-lively-surface)에서는 [계속] 화면 · POST 모두 403 · 코드 안 만듦
//  S1  issueDesktopCode — 평문이 아닌 sha256 저장 · challenge · 5분 · 43자 코드
//  S2  exchangeDesktopCode — 꼴이 틀리면 DB 를 안 친다 · sha256(code) 와 S256(verifier) 로 소비 · 비활성/사람 아님 → null
//  P1  parseDesktopLogin 경계 · P2 쿠키 왕복 · P3 S256 은 RFC 7636 부록 B 값
import { strict as assert } from "node:assert";
import test from "node:test";
import type { AddressInfo } from "node:net";
import { request as httpRequest } from "node:http";
import express from "express";
import {
  registerDesktopLoginRoutes, parseDesktopLogin, askToCookie, askFromCookie, s256, issueDesktopCode, exchangeDesktopCode,
  confirmPostAllowed, DESKTOP_LOGIN_RETURN, type DesktopLoginDeps,
} from "./desktop-login.js";
import { sha256 } from "../org/store/audit.js";

const ORIGIN = "https://lively.acme.test";
const CHALLENGE = s256("v".repeat(43));
const STATE = "s".repeat(24);
const PORT = "49152";
const Q = `?port=${PORT}&challenge=${CHALLENGE}&state=${STATE}`;
const CODE = "C".repeat(43);

interface Rig { url: string; issued: Array<[string, string]>; minted: string[]; close: () => Promise<void> }
async function rig(o: { who?: { id: string; email: string | null } | null; managed?: boolean; secure?: boolean } = {}): Promise<Rig> {
  const issued: Array<[string, string]> = [];
  const minted: string[] = [];
  const deps: DesktopLoginDeps = {
    managed: () => !!o.managed,
    secure: () => o.secure !== false,
    selfOrigin: async () => ORIGIN,
    whoIs: async () => (o.who === undefined ? { id: "alice", email: "alice@acme.test" } : o.who),
    issue: async (m, c) => { issued.push([m, c]); return CODE; },
    exchange: async (code, verifier) => (code === CODE && verifier === "v".repeat(43) ? { memberId: "alice" } : null),
    mintSession: async (m) => { minted.push(m); return { sessionId: "lvs_" + "x".repeat(32), expiresAt: new Date(Date.now() + 3600_000) }; },
  };
  const app = express();
  app.use(express.json());
  registerDesktopLoginRoutes(app, deps);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const port = (server.address() as AddressInfo).port;
  return { url: `http://127.0.0.1:${port}`, issued, minted, close: () => new Promise((r) => server.close(() => r())) };
}
const nav = { "sec-fetch-dest": "document", "sec-fetch-mode": "navigate" };
/** 브라우저의 이동처럼 GET — node 의 fetch 는 sec-fetch-mode 를 cors 로 덮어써서(실측) 이동 요청을 흉내 내지 못한다. 머리줄을 그대로 보낸다. */
function go(url: string, headers: Record<string, string> = {}): Promise<{ status: number; headers: { get(n: string): string | null }; text: () => Promise<string> }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(url, { method: "GET", headers }, (res) => {
      let body = ""; res.setEncoding("utf8"); res.on("data", (c) => { body += c; });
      res.on("end", () => resolve({
        status: res.statusCode ?? 0,
        headers: { get: (n: string) => { const v = res.headers[n.toLowerCase()]; return v === undefined ? null : Array.isArray(v) ? v.join(", ") : String(v); } },
        text: async () => body,
      }));
    });
    req.on("error", reject); req.end();
  });
}
const form = (o: Record<string, string>): string => new URLSearchParams(o).toString();
const ASK = { port: PORT, challenge: CHALLENGE, state: STATE };
const postConfirm = (url: string, headers: Record<string, string>, body = form(ASK)) =>
  fetch(url + "/api/ui/desktop-login", { method: "POST", redirect: "manual", body, headers: { "content-type": "application/x-www-form-urlencoded", ...headers } });

test("D1 ★ 값이 실린 GET 은 로그인돼 있어도 코드를 만들지 않고 [계속] 화면 — 다른 프로그램이 연 탭과 앱이 연 탭은 같아 보인다", async () => {
  const r = await rig();
  try {
    const res = await go(r.url + "/api/ui/desktop-login" + Q, { ...nav, "sec-fetch-site": "none" });
    assert.equal(res.status, 200, "곧장 127.0.0.1 로 보냈다 — 사람의 [계속] 없이 로그인이 넘어간다");
    const html = await res.text();
    assert.match(html, /alice@acme\.test/, "어느 계정으로 넘기는지 보여야 한다");
    assert.match(html, /<form method="post" action="\/api\/ui\/desktop-login">/);
    assert.match(String(res.headers.get("content-security-policy")), /form-action 'self' http:\/\/127\.0\.0\.1:\*/);
    assert.match(String(res.headers.get("content-security-policy")), /frame-ancestors 'none'/);
    assert.equal(res.headers.get("x-frame-options"), "DENY");
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.deepEqual(r.issued, [], "[계속] 전에 코드를 만들었다");
  } finally { await r.close(); }
});

test("D2 같은 출처에서 온 GET 도 [계속] 화면이다(묻지 않는 길이 없다)", async () => {
  const r = await rig();
  try {
    const res = await go(r.url + "/api/ui/desktop-login" + Q, { ...nav, "sec-fetch-site": "same-origin" });
    assert.equal(res.status, 200);
    assert.deepEqual(r.issued, []);
  } finally { await r.close(); }
});

test("D3 틀린 값은 400 이고 코드를 만들지 않는다", async () => {
  const r = await rig();
  try {
    for (const q of [`?port=32767&challenge=${CHALLENGE}&state=${STATE}`, `?port=${PORT}&challenge=${CHALLENGE.slice(1)}&state=${STATE}`,
      `?port=${PORT}&challenge=${CHALLENGE}&state=short`, `?port=3000&challenge=${CHALLENGE}&state=${STATE}`, `?port=${PORT}`]) {
      const res = await go(r.url + "/api/ui/desktop-login" + q, nav);
      assert.equal(res.status, 400, q);
    }
    assert.deepEqual(r.issued, []);
  } finally { await r.close(); }
});

test("D4 미리 읽기 · 문서가 아닌 요청은 400", async () => {
  const r = await rig();
  try {
    assert.equal((await go(r.url + "/api/ui/desktop-login" + Q, { ...nav, "sec-purpose": "prefetch" })).status, 400);
    assert.equal((await go(r.url + "/api/ui/desktop-login" + Q, { "sec-fetch-dest": "image", "sec-fetch-mode": "no-cors" })).status, 400);
  } finally { await r.close(); }
});

test("D5 [계속](같은 출처) + 로그인됨 → 303 127.0.0.1 루프백 · challenge 에 묶인 코드 · 쥠 쿠키 지움", async () => {
  const r = await rig();
  try {
    const res = await postConfirm(r.url, { origin: ORIGIN, "sec-fetch-site": "same-origin" });
    assert.equal(res.status, 303);
    assert.equal(res.headers.get("location"), `http://127.0.0.1:${PORT}/lively-login?code=${CODE}&state=${STATE}`);
    assert.deepEqual(r.issued, [["alice", CHALLENGE]]);
    assert.match(String(res.headers.get("set-cookie")), /^__Host-lively_desktop_login=;.*Max-Age=0/);
  } finally { await r.close(); }
});

test("D6 다른 출처 · cross-site · same-site 의 [계속] 은 403 — 자동 제출로 넘기지 못한다", async () => {
  const r = await rig();
  try {
    const tries: Array<Record<string, string>> = [{ origin: "https://evil.test", "sec-fetch-site": "cross-site" }, { origin: "https://evil.test" }, { "sec-fetch-site": "same-site", origin: "https://x.acme.test" }];
    for (const h of tries) {
      const res = await postConfirm(r.url, h);
      assert.equal(res.status, 403, JSON.stringify(h));
    }
    assert.deepEqual(r.issued, []);
  } finally { await r.close(); }
});

test("D7 [계속] + 로그인 안 됨 → 로그인 화면으로, 세 값을 쥔 쿠키(https 면 __Host- · Secure)", async () => {
  const r = await rig({ who: null });
  try {
    const res = await postConfirm(r.url, { origin: ORIGIN, "sec-fetch-site": "same-origin" });
    assert.equal(res.status, 303);
    assert.equal(res.headers.get("location"), DESKTOP_LOGIN_RETURN);
    const c = String(res.headers.get("set-cookie"));
    assert.ok(c.startsWith(`__Host-lively_desktop_login=${PORT}.${CHALLENGE}.${STATE};`), c);
    assert.match(c, /HttpOnly/); assert.match(c, /SameSite=Lax/); assert.match(c, /Max-Age=600/); assert.match(c, /Secure/); assert.match(c, /Path=\//);
    assert.deepEqual(r.issued, []);
  } finally { await r.close(); }
  const h = await rig({ who: null, secure: false });
  try {
    const res = await postConfirm(h.url, { origin: ORIGIN, "sec-fetch-site": "same-origin" });
    const c = String(res.headers.get("set-cookie"));
    assert.ok(c.startsWith("lively_desktop_login="), "http 배포는 __Host- 를 못 쓴다");
    assert.doesNotMatch(c, /Secure/);
  } finally { await h.close(); }
});

test("D8 ★ 쿠키로 돌아온 GET 도 [계속] 화면 — 서버가 준 적 없는(위조한) 쿠키로 로그인된 브라우저를 열어도 코드가 나가지 않는다", async () => {
  const r = await rig();
  try {
    //  AI 가 제 포트 · challenge · state 를 쿠키에 심고(http 배포의 다른 포트 페이지) 값 없는 주소를 연 경우.
    const res = await go(r.url + "/api/ui/desktop-login", { ...nav, "sec-fetch-site": "none", cookie: `__Host-lively_desktop_login=${PORT}.${CHALLENGE}.${STATE}` });
    assert.equal(res.status, 200, "쿠키만 보고 127.0.0.1 로 넘겼다 — 사람 클릭 없이 로그인이 넘어간다");
    const html = await res.text();
    assert.match(html, new RegExp(`name="port" value="${PORT}"`));
    assert.match(html, new RegExp(`name="challenge" value="${CHALLENGE}"`));
    assert.match(String(res.headers.get("content-security-policy")), /frame-ancestors 'none'/);
    assert.deepEqual(r.issued, [], "[계속] 전에 코드를 만들었다");
  } finally { await r.close(); }
});

test("D9 값 없는 GET + 쿠키 없음/깨짐/포트 틀림/https 의 __Host- 없는 이름 → 400 · 쿠키 지움", async () => {
  const r = await rig();
  try {
    for (const cookie of ["", `__Host-lively_desktop_login=1234.${CHALLENGE}.${STATE}`, "__Host-lively_desktop_login=garbage", `lively_desktop_login=${PORT}.${CHALLENGE}.${STATE}`]) {
      const res = await go(r.url + "/api/ui/desktop-login", { ...nav, ...(cookie ? { cookie } : {}) });
      assert.equal(res.status, 400, cookie || "(쿠키 없음)");
      assert.match(String(res.headers.get("set-cookie")), /Max-Age=0/);
    }
    assert.deepEqual(r.issued, [], "https 배포에서 __Host- 없는 같은 이름 쿠키를 받았다(형제 하위 도메인이 심을 수 있는 이름이다)");
  } finally { await r.close(); }
});

test("D10 쿠키로 돌아왔는데 아직 로그인 안 됨 → [계속] 화면(누르면 다시 로그인 화면) · 코드 안 만듦", async () => {
  const r = await rig({ who: null });
  try {
    const res = await go(r.url + "/api/ui/desktop-login", { ...nav, cookie: `__Host-lively_desktop_login=${PORT}.${CHALLENGE}.${STATE}` });
    assert.equal(res.status, 200);
    assert.match(await res.text(), /계속하면 로그인 화면으로 갑니다/);
    assert.deepEqual(r.issued, []);
  } finally { await r.close(); }
});

test("D11 매니지드에서는 입구가 없다 — GET · POST · 교환 404", async () => {
  const r = await rig({ managed: true });
  try {
    assert.equal((await go(r.url + "/api/ui/desktop-login" + Q, nav)).status, 404);
    assert.equal((await postConfirm(r.url, { origin: ORIGIN, "sec-fetch-site": "same-origin" })).status, 404);
    const x = await fetch(r.url + "/api/ui/desktop-login/exchange", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: CODE, code_verifier: "v".repeat(43) }) });
    assert.equal(x.status, 404);
    assert.deepEqual(r.issued, []); assert.deepEqual(r.minted, []);
  } finally { await r.close(); }
});

test("D12 교환 — 맞으면 사람 세션, 틀리면 400 이고 세션을 만들지 않는다", async () => {
  const r = await rig();
  try {
    const ok = await fetch(r.url + "/api/ui/desktop-login/exchange", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: CODE, code_verifier: "v".repeat(43) }) });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("cache-control"), "no-store");
    const j = await ok.json() as { ok: boolean; session: string; expires_at: string; expires_in: number };
    assert.equal(j.ok, true);
    assert.match(j.session, /^lvs_/);
    assert.ok(j.expires_in > 3500 && j.expires_in <= 3600, String(j.expires_in));
    assert.deepEqual(r.minted, ["alice"]);
    const bad = await fetch(r.url + "/api/ui/desktop-login/exchange", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: CODE, code_verifier: "w".repeat(43) }) });
    assert.equal(bad.status, 400);
    assert.deepEqual(r.minted, ["alice"], "틀린 verifier 로 세션이 생겼다");
  } finally { await r.close(); }
});

test("D14 ★ AI 웹 칸(x-lively-surface)에서는 [계속] 화면도 [계속] POST 도 받지 않는다 — 그 칸은 AI 가 누를 수 있다", async () => {
  const r = await rig();
  try {
    const page = await go(r.url + "/api/ui/desktop-login" + Q, { ...nav, "sec-fetch-site": "none", "x-lively-surface": "browser" });
    assert.equal(page.status, 403);
    assert.doesNotMatch(await page.text(), /<form/, "AI 웹 칸에 [계속] 단추를 그렸다");
    const post = await postConfirm(r.url, { origin: ORIGIN, "sec-fetch-site": "same-origin", "x-lively-surface": "browser" });
    assert.equal(post.status, 403);
    assert.deepEqual(r.issued, [], "AI 웹 칸에서 코드를 만들었다");
  } finally { await r.close(); }
});

test("D13 [계속] POST 의 출처 판정 — Origin null 은 same-origin 일 때만 · 아무 머리줄도 없으면 거절", () => {
  assert.equal(confirmPostAllowed({ origin: "null", "sec-fetch-site": "same-origin" }, ORIGIN), true);
  assert.equal(confirmPostAllowed({ origin: "null" }, ORIGIN), false);
  assert.equal(confirmPostAllowed({}, ORIGIN), false);
  assert.equal(confirmPostAllowed({ origin: ORIGIN }, ORIGIN), true);
  assert.equal(confirmPostAllowed({ origin: ORIGIN, "sec-fetch-site": "cross-site" }, ORIGIN), false);
  assert.equal(confirmPostAllowed({ "sec-fetch-site": "same-origin", origin: "https://evil.test" }, ORIGIN), false);
});

test("P1 넘김 값의 경계 — 포트 32768~65535 다섯 자리 · challenge 43자 · state 16~128", () => {
  assert.equal(parseDesktopLogin("32767", CHALLENGE, STATE), null);
  assert.deepEqual(parseDesktopLogin("32768", CHALLENGE, STATE), { port: 32768, challenge: CHALLENGE, state: STATE });
  assert.ok(parseDesktopLogin("65535", CHALLENGE, STATE));
  assert.equal(parseDesktopLogin("65536", CHALLENGE, STATE), null);
  assert.equal(parseDesktopLogin("049152", CHALLENGE, STATE), null);
  assert.equal(parseDesktopLogin(PORT, CHALLENGE + "A", STATE), null);
  assert.equal(parseDesktopLogin(PORT, CHALLENGE.slice(1), STATE), null);
  assert.equal(parseDesktopLogin(PORT, CHALLENGE, "a".repeat(15)), null);
  assert.ok(parseDesktopLogin(PORT, CHALLENGE, "a".repeat(16)));
  assert.ok(parseDesktopLogin(PORT, CHALLENGE, "a".repeat(128)));
  assert.equal(parseDesktopLogin(PORT, CHALLENGE, "a".repeat(129)), null);
  assert.equal(parseDesktopLogin(PORT, CHALLENGE, "a b".repeat(8)), null);
});

test("P2 쥠 쿠키 왕복 · 고친 값은 버린다", () => {
  const a = parseDesktopLogin(PORT, CHALLENGE, STATE)!;
  assert.deepEqual(askFromCookie(askToCookie(a)), a);
  assert.equal(askFromCookie(`${PORT}.${CHALLENGE}`), null);
  assert.equal(askFromCookie(`80.${CHALLENGE}.${STATE}`), null);
  assert.equal(askFromCookie(`${PORT}.${CHALLENGE}.${STATE}.x`), null);
  assert.equal(askFromCookie("x".repeat(300)), null);
});

test("P3 S256 은 RFC 7636 부록 B 의 값과 같다(앱 device-login.s256 과 한 벌)", () => {
  assert.equal(s256("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
});

// ── 저장 — 가짜 풀(같은 SQL 을 받는다) ──────────────────────────────────────
type Q = { text: string; params: unknown[] };
function fakeDb(rows: (q: Q) => unknown[]) {
  const seen: Q[] = [];
  return { seen, db: { query: async (text: string, params: unknown[] = []) => { const q = { text, params }; seen.push(q); return { rows: rows(q), rowCount: 0 }; } } };
}

test("S1 코드 만들기 — 평문이 아니라 sha256 을 저장하고 challenge · 5분에 묶는다", async () => {
  const f = fakeDb(() => []);
  const t0 = Date.now();
  const code = await issueDesktopCode("alice", CHALLENGE, f.db as never);
  assert.match(code, /^[A-Za-z0-9_-]{43}$/);
  const ins = f.seen.find((q) => /INSERT INTO pending_desktop_login/.test(q.text));
  assert.ok(ins, "저장하지 않았다");
  assert.equal(ins.params[0], sha256(code));
  assert.ok(!ins.params.includes(code), "평문 코드를 저장했다");
  assert.equal(ins.params[1], "alice");
  assert.equal(ins.params[2], CHALLENGE);
  const exp = Date.parse(String(ins.params[3]));
  assert.ok(exp - t0 >= 5 * 60_000 - 1000 && exp - t0 <= 5 * 60_000 + 1000, String(exp - t0));
});

test("S2 교환 — 꼴이 틀리면 DB 를 안 친다 · sha256(code) 와 S256(verifier) 로 소비 · 비활성/사람 아님은 null", async () => {
  const none = fakeDb(() => []);
  assert.equal(await exchangeDesktopCode("short", "v".repeat(43), {}, none.db as never), null);
  assert.equal(await exchangeDesktopCode(CODE, "bad verifier!", {}, none.db as never), null);
  assert.equal(none.seen.length, 0, "꼴이 틀린 값으로 DB 를 쳤다");

  const member = (state: string, kind: string) => fakeDb((q) => /UPDATE pending_desktop_login/.test(q.text) ? [{ member_id: "alice" }] : /FROM org_member/.test(q.text) ? [{ state, kind }] : []);
  const ok = member("active", "human");
  assert.deepEqual(await exchangeDesktopCode(CODE, "v".repeat(43), { ip: "1.2.3.4" }, ok.db as never), { memberId: "alice" });
  const up = ok.seen.find((q) => /UPDATE pending_desktop_login/.test(q.text));
  assert.ok(up, "소비하지 않았다");
  assert.match(up.text, /used_at IS NULL/); assert.match(up.text, /expires_at > now\(\)/); assert.match(up.text, /challenge=\$2/);
  assert.deepEqual(up.params, [sha256(CODE), s256("v".repeat(43))]);
  assert.equal(await exchangeDesktopCode(CODE, "v".repeat(43), {}, member("disabled", "human").db as never), null);
  assert.equal(await exchangeDesktopCode(CODE, "v".repeat(43), {}, member("active", "service").db as never), null);
  assert.equal(await exchangeDesktopCode(CODE, "v".repeat(43), {}, fakeDb(() => []).db as never), null);
});
