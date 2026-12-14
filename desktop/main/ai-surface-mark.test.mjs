// AI 웹 칸 표시(#6238) — 앱이 그 칸에서 라이블리 주소로 가는 요청에만 x-lively-surface 를 붙인다(browser-surface.mjs surfaceMarkTarget).
//  서버(src/auth/ai-surface.ts)는 그 표시가 붙은 세션을 «사람만» 판정에서 사람으로 보지 않는다.
//
//  M1 붙일 곳 — 이 앱의 워크스페이스 주소(셀프호스팅 · 계정 판의 선택 주소) · 계정 서버와 그 아래(테넌트 · wss 포함) → 참 /
//     남의 사이트 · 꼬리만 같은 주소(notapp.lvly.io · app.lvly.io.evil.test) · http(s)/ws(s) 아닌 주소 · 깨진 주소 · 빈 주소 목록의 null → 거짓
//  M2 머리줄 이름이 서버와 같다(서버가 읽는 이름과 한 글자라도 다르면 표시가 없는 것과 같다)
//  M3 ★ 배선 — 그 칸의 세션(기본 세션이 아니다)에 onBeforeSendHeaders 를 걸고, 붙일 곳일 때만 "browser" 를 싣는다 · 걸지 못하면 남긴다
//  M4 ★ 익힌 주소 — 그 칸에 라이블리 로그인 쿠키(lively_sess · lvly_sid)를 가진 주소면 앱이 모르는 이름(사내 IP · localhost · 별칭)이어도 붙인다
//     다른 쿠키 이름은 익히지 않는다 · 앞 점 · IPv6 괄호를 뗀다 · 켤 때 훑고 새로 생기면 더한다(배선)
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { surfaceMarkTarget, learnedHostOf, AI_SURFACE_HEADER } from "./browser-surface.mjs";

const CLOUD = "https://app.lvly.io";
const GW = "https://lively.acme.test";

test("M1 붙일 곳 — 라이블리 주소에만", () => {
  const o = { gateways: [GW, null, undefined], cloudUrl: CLOUD };
  assert.equal(surfaceMarkTarget(GW + "/api/ui/vault/devices", o), true, "셀프호스팅 워크스페이스 주소에 안 붙였다");
  assert.equal(surfaceMarkTarget("https://lively-46e3.app.lvly.io/ui/", o), true, "매니지드 테넌트에 안 붙였다");
  assert.equal(surfaceMarkTarget("wss://lively-46e3.app.lvly.io/ws", o), true);
  assert.equal(surfaceMarkTarget("https://app.lvly.io/app/desktop-login", o), true, "계정 서버에 안 붙였다");
  assert.equal(surfaceMarkTarget("https://www.google.com/", o), false, "남의 사이트에 붙였다");
  assert.equal(surfaceMarkTarget("https://notapp.lvly.io/", o), false);
  assert.equal(surfaceMarkTarget("https://app.lvly.io.evil.test/", o), false);
  assert.equal(surfaceMarkTarget("https://lively.acme.test.evil.test/", o), false);
  assert.equal(surfaceMarkTarget("data:text/html,hi", o), false);
  assert.equal(surfaceMarkTarget("file:///etc/hosts", o), false);
  assert.equal(surfaceMarkTarget("not a url", o), false);
  assert.equal(surfaceMarkTarget(GW + "/", { gateways: [], cloudUrl: null }), false, "아는 주소가 없으면 붙일 곳도 없다");
  assert.equal(surfaceMarkTarget("http://10.0.0.5:8080/ui/", { gateways: ["http://10.0.0.5:8080"], cloudUrl: CLOUD }), true, "포트가 있는 셀프호스팅 주소");
});

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const code = (s) => s.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");

test("M2 머리줄 이름이 서버와 같다", () => {
  const server = read("../../src/auth/ai-surface.ts");
  const m = /export const AI_SURFACE_HEADER = "([^"]+)"/.exec(server);
  assert.ok(m, "서버의 머리줄 이름을 못 읽었다");
  assert.equal(AI_SURFACE_HEADER, m[1]);
});

test("M3 ★ 배선 — 그 칸의 세션에, 붙일 곳일 때만", () => {
  const main = code(read("./main.mjs"));
  const fn = /function browserSurfaceSession\(\) \{[\s\S]*?\n\}/.exec(main)?.[0] ?? "";
  assert.ok(fn, "칸 세션 채비 함수를 못 찾았다");
  assert.match(fn, /s\.webRequest\.onBeforeSendHeaders\(/, "그 칸의 세션에 머리줄을 붙이지 않는다");
  assert.match(fn, /surfaceMarkTarget\(details\.url, \{ gateways: \[state\.gatewayUrl, selectedGatewayUrl\], cloudUrl: safeCloudUrl\(\), learnedHosts: surfaceLivelyHosts \}\)/);
  assert.match(fn, /if \(mark\) cb\(\{ requestHeaders: \{ \.\.\.details\.requestHeaders, \[AI_SURFACE_HEADER\]: "browser" \} \}\);\s*else cb\(\{\}\);/);
  assert.doesNotMatch(main, /session\.defaultSession\.webRequest\.onBeforeSendHeaders/, "앱 본 창(사람)의 요청에도 표시를 붙인다");
});

test("M4 ★ 익힌 주소 — 이 칸에 라이블리 로그인 쿠키가 있는 주소면 앱이 모르는 이름이어도 붙인다", () => {
  assert.equal(learnedHostOf({ name: "lively_sess", domain: "10.0.0.5" }), "10.0.0.5");
  assert.equal(learnedHostOf({ name: "lvly_sid", domain: ".corp.example" }), "corp.example");
  assert.equal(learnedHostOf({ name: "lively_sess", domain: "[::1]" }), "::1");
  assert.equal(learnedHostOf({ name: "session", domain: "10.0.0.5" }), null, "라이블리가 아닌 쿠키로 익혔다");
  assert.equal(learnedHostOf(null), null);
  const learned = new Set(["10.0.0.5", "localhost", "::1"]);
  const o = { gateways: ["https://lively.acme.test"], cloudUrl: CLOUD, learnedHosts: learned };
  assert.equal(surfaceMarkTarget("http://10.0.0.5:3000/api/ui/vault/devices", o), true, "앱이 모르는 이름(사내 IP)으로 연 라이블리에 안 붙였다");
  assert.equal(surfaceMarkTarget("http://localhost:3000/api/ui/me", o), true);
  assert.equal(surfaceMarkTarget("http://[::1]:3000/api/ui/me", o), true);
  assert.equal(surfaceMarkTarget("http://10.0.0.6:3000/", o), false, "익히지 않은 주소에 붙였다");
  assert.equal(surfaceMarkTarget("http://10.0.0.5:3000/", { ...o, learnedHosts: null }), false);
});

test("M5 배선 — 켤 때 그 칸의 쿠키를 훑고, 새 라이블리 로그인 쿠키가 생기면 익히고, 걸지 못하면 남긴다", () => {
  const main = code(read("./main.mjs"));
  const fn = /function browserSurfaceSession\(\) \{[\s\S]*?\n\}/.exec(main)?.[0] ?? "";
  assert.match(fn, /learnedHosts: surfaceLivelyHosts/, "익힌 주소를 판정에 넘기지 않는다");
  assert.match(fn, /s\.cookies\.on\("changed", \(_e, cookie, _cause, removed\) => \{ const h = !removed && learnedHostOf\(cookie\); if \(h\) surfaceLivelyHosts\.add\(h\); \}\);/);
  assert.match(fn, /s\.cookies\.get\(\{\}\)\.then\(\(list\) => \{ for \(const c of list\) \{ const h = learnedHostOf\(c\); if \(h\) surfaceLivelyHosts\.add\(h\); \} \}\)/, "켤 때 이미 있는 쿠키를 훑지 않는다");
  assert.match(fn, /catch \(e\) \{\s*logLine\(\{ stream: "raw", line: `AI 웹 칸 표시를 걸지 못했습니다/, "표시를 걸지 못한 것을 삼킨다");
});
