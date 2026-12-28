// 앱 주소(lively://) 읽기 + 계정 서버의 앱 창구(/app/v1/exchange · /app/v1/grant) (#5965)
//  실행: node --test desktop/main/app-first.test.mjs   (scripts/run-tests.mjs 가 desktop/**/*.test.mjs 를 모은다)
//
//  ── 2026-12-07 «창은 하나» 로 바뀐 것 ──
//   앱 안의 초대 확인 · 가입 · 로그인 · 최초 승인 흐름(createAppFirstFlow · blockFor · resumePlan · 이어 가기 표식)을 없앴다.
//   가입 · 초대 · 로그인은 웹(브라우저)이 하고, 앱은 웹의 «앱에서 열기» 가 준 코드로 그 로그인을 넘겨받는다(exchangeCode).
//   그 흐름을 시험하던 행 — F1~F19 · V1~V3 · O1 · R1 · X1 · X3 · X5 · W1~W3 · W7 · W8 — 은 흐름과 함께 지웠다(시험할 코드가 없다).
//   남긴 행: DL1~DL7(주소 읽기 — DL4 · DL6 은 새 code 칸) · G1~G6(토큰 받기 — 흐름을 거치지 않고 grantToken 을 직접 부른다) · X4(쿠키 수명) · W5 · W6.
//   새 행: DL8 · DL9 · OL1~OL8(openLinkPlan 의 표 한 줄에 하나) · EX1~EX6(exchangeCode) · G7(기다리는 사이 그만둠 — 종전 X2 를 grantToken 으로) ·
//          W4(계정 세션을 심는 자리) · W7(앱 주소 처리 배선) · W9(로그인 창의 [브라우저에서 로그인]).
//
//  단언은 «서버로 무엇이 나갔나(경로 · 본문 · 쿠키 헤더) · 몇 번 나갔나 · 무엇을 돌려줬나» 로 한다. 네트워크 · 시계 · 대기는 전부 주입한다.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseDeepLink, deepLinkFromArgv, parseInviteInput, externalLinkUrl, openLinkPlan, accountSwitchPlan, sameAccount, DEEP_LINK_SCHEME, takeHash, TAKE_MAX, TAKE_TTL_MS } from "./deep-link.mjs";
import { loginBouncePlan, REENTER_GAP_MS } from "./web-shell.mjs";
import { exchangeCode, grantToken, sessionCookieExpiry, ACCOUNT_COOKIE, GRANT_POLL_MS, GRANT_WAIT_MS, GRANT_GLITCH_MAX, SESSION_FALLBACK_S, SESSION_MAX_S } from "./app-first.mjs";

const CODE = "lvi-abcd-efgh-jkmn-pqrs";
const WS = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const WS2 = "11111111-2222-3333-4444-555555555555";
//  넘겨받기 코드 — 32바이트의 base64url 은 정확히 43자다. 조각으로 잇는다(긴 리터럴은 시크릿 스캔이 자격증명으로 오인한다 — 시험용 값이다).
const HC = ["Ab0-_", "Ab0-_", "Ab0-_", "Ab0-_", "Ab0-_", "Ab0-_", "Ab0-_", "Ab0-_", "xyz"].join("");
const RESET = "RESET-TOKEN-secret-0004.123.sig";
const SESSION = "app~acc-id.9999999999.SESSION-secret-0003";
const GW_TOKEN = "lvt_MEMBER-TOKEN-secret-0006";

// ── DL. 앱 주소 ─────────────────────────────────────────────────────────────

test("DL1 초대 주소 — 코드를 소문자 정본으로 읽는다(대문자 · 끝 슬래시 · %인코딩)", () => {
  assert.equal(DEEP_LINK_SCHEME, "lively");
  for (const raw of [
    `lively://invite/${CODE}`, `lively://invite/${CODE.toUpperCase()}`, `lively://invite/${CODE}/`, `  lively://invite/${CODE}  `,
    `LIVELY://invite/${CODE}`, `lively://invite/${encodeURIComponent(CODE)}`, `lively://invite/${CODE}?utm=mail`,
  ]) assert.deepEqual(parseDeepLink(raw), { kind: "invite", code: CODE }, raw);
});

test("DL2 초대 주소 — 코드 꼴이 아니면 버린다(짧음 · 김 · 금지 문자 · 빈 값 · 깨진 인코딩)", () => {
  for (const raw of [
    "lively://invite/", "lively://invite", "lively://invite/lvi-abcd-efgh-jkmn-pqr", "lively://invite/lvi-abcd-efgh-jkmn-pqrst",
    "lively://invite/lvi-abcd-efgh-jkmn-pq0s", "lively://invite/lvi-abcd-efgh-jkmn-pq1s", "lively://invite/abcd-efgh-jkmn-pqrs",
    `lively://invite/${CODE}/extra`, "lively://invite/%E0%A4%A", `lively://invite/x${CODE}`,
  ]) assert.equal(parseDeepLink(raw), null, raw);
});

test("DL3 재설정 주소 — 표는 16~800자의 서명 글자만", () => {
  const ok16 = "a".repeat(16), ok800 = "b".repeat(800);
  assert.deepEqual(parseDeepLink(`lively://reset?t=${ok16}`), { kind: "reset", token: ok16 });
  assert.deepEqual(parseDeepLink(`lively://reset?t=${ok800}`), { kind: "reset", token: ok800 });
  //  표에 올 수 있는 글자(점 · 밑줄 · 붙임표)가 다 통과하나. 값은 조각으로 이어 만든다 — 긴 리터럴은 시크릿 스캔이 표로 오인한다(실값 아님).
  const dotted = ["abc", "DEF_ghi-123", "4567890"].join(".");
  assert.deepEqual(parseDeepLink(`lively://reset/?t=${dotted}`), { kind: "reset", token: dotted });
  for (const raw of [
    `lively://reset?t=${"a".repeat(15)}`, `lively://reset?t=${"b".repeat(801)}`, "lively://reset", "lively://reset?t=",
    `lively://reset?t=${"a".repeat(20)}%3Cscript%3E`, `lively://reset?t=${"a".repeat(20)}%20x`, `lively://reset/more?t=${ok16}`, `lively://reset?x=${ok16}`,
  ]) assert.equal(parseDeepLink(raw), null, raw);
});

test("DL4 열기 주소 — 워크스페이스는 UUID 일 때만 싣는다(코드가 없으면 code 는 null)", () => {
  assert.deepEqual(parseDeepLink("lively://open"), { kind: "open", ws: null, code: null, take: [] });
  assert.deepEqual(parseDeepLink("lively://open/"), { kind: "open", ws: null, code: null, take: [] });
  assert.deepEqual(parseDeepLink("lively://open?ws="), { kind: "open", ws: null, code: null, take: [] });
  assert.deepEqual(parseDeepLink(`lively://open?ws=${WS.toUpperCase()}`), { kind: "open", ws: WS, code: null, take: [] });
  assert.equal(parseDeepLink("lively://open?ws=not-a-uuid"), null);
  assert.equal(parseDeepLink("lively://open?ws=../../etc"), null);
  assert.equal(parseDeepLink(`lively://open/x?ws=${WS}`), null);
});

test("DL5 ★ 그 밖은 전부 버린다 — 다른 스킴 · 모르는 자리 · 계정정보 · 문자열 아님 · 너무 김", () => {
  for (const raw of [
    `https://app.lvly.io/invite/${CODE}`, `livelyx://invite/${CODE}`, `lively:invite/${CODE}`, "lively://", "lively://admin", "lively://setup?token=abc",
    `lively://user:pw@invite/${CODE}`, `lively://invite:8080/${CODE}`, "", "   ", "not a url",
    `lively://invite/${CODE}${"?x=".padEnd(2100, "y")}`, null, undefined, 42, {}, [`lively://invite/${CODE}`],
  ]) assert.equal(parseDeepLink(raw), null, String(raw).slice(0, 60));
});

test("DL6 실행 인자 — 읽을 수 있는 첫 앱 주소 하나만", () => {
  assert.deepEqual(deepLinkFromArgv(["C:\\Lively.exe", "--hidden", `lively://invite/${CODE}`]), { kind: "invite", code: CODE });
  assert.deepEqual(deepLinkFromArgv([`lively://open`, `lively://invite/${CODE}`]), { kind: "open", ws: null, code: null, take: [] });
  assert.deepEqual(deepLinkFromArgv(["lively://admin", `lively://invite/${CODE}`]), { kind: "invite", code: CODE }, "못 읽는 주소는 건너뛴다");
  assert.equal(deepLinkFromArgv(["Lively.exe", "--flag", `https://app.lvly.io/invite/${CODE}`]), null);
  assert.equal(deepLinkFromArgv(["Lively.exe", `--url=lively://invite/${CODE}`]), null, "옵션 값에 섞인 주소는 보지 않는다");
  for (const bad of [[], undefined, null, "lively://open", [null, 3, {}]]) assert.equal(deepLinkFromArgv(bad), null);
});

test("DL7 붙여 넣은 글에서 초대 코드 찾기 — 서버와 같은 판정", () => {
  for (const raw of [
    CODE, `  ${CODE}  `, CODE.toUpperCase(), `https://app.lvly.io/invite/${CODE}`, `https://app.lvly.io/invite/${CODE}?utm=x#top`,
    `lively://invite/${CODE}`, `초대 링크: https://app.lvly.io/invite/${CODE} 입니다`, "lvi abcd efgh jkmn pqrs", "lvi-abcd-efgh-\njkmn-pqrs",
  ]) assert.equal(parseInviteInput(raw), CODE, JSON.stringify(raw));
  for (const raw of ["", "   ", "hello", "lvi-abcd-efgh-jkmn", "lvi-abcd-efgh-jkmn-pqr", "lvi-abcd-efgh-jkmn-pqrst", "lvi-abcd-efgh-jkmn-pq0s", "abcd-efgh-jkmn-pqrs", null, undefined, 12345, {}])
    assert.equal(parseInviteInput(raw), null, JSON.stringify(raw));
});

test("DL8 ★ 넘겨받기 코드 — 정확히 43자의 base64url 만 싣고, 틀린 코드는 그 칸만 버린다(주소 · 워크스페이스는 남는다)", () => {
  assert.equal(HC.length, 43, "시험의 코드가 43자가 아니다 — 아래 경계가 무의미해진다");
  assert.deepEqual(parseDeepLink(`lively://open?ws=${WS}&code=${HC}`), { kind: "open", ws: WS, code: HC, take: [] });
  assert.deepEqual(parseDeepLink(`lively://open?code=${HC}`), { kind: "open", ws: null, code: HC, take: [] });
  assert.deepEqual(parseDeepLink(`lively://open?code=${HC}&ws=${WS.toUpperCase()}`), { kind: "open", ws: WS, code: HC, take: [] }, "칸의 차례가 바뀌어도 같다");
  //  경계: 42자 · 44자 · base64 의 다른 글자(+ / =) · 점 · 빈 값 · %인코딩된 금지 글자 — 코드만 버리고 열기는 그대로 한다.
  for (const bad of [HC.slice(1), HC + "a", HC.slice(1) + "+", HC.slice(1) + "/", HC.slice(1) + "=", HC.slice(1) + ".", "", `${HC.slice(2)}%20a`]) {
    assert.deepEqual(parseDeepLink(`lively://open?ws=${WS}&code=${bad}`), { kind: "open", ws: WS, code: null, take: [] }, `코드 «${bad.slice(-4)}» 를 실었다(또는 주소를 통째로 버렸다)`);
  }
  //  워크스페이스가 틀리면 코드가 맞아도 주소 전체를 버린다(DL4 와 같은 규약 — 코드가 틀린 ws 를 구제하지 않는다).
  assert.equal(parseDeepLink(`lively://open?ws=not-a-uuid&code=${HC}`), null);
  //  열기가 아닌 주소에 붙은 code 는 읽지 않는다.
  assert.deepEqual(parseDeepLink(`lively://invite/${CODE}?code=${HC}`), { kind: "invite", code: CODE });
});

test("DL9 초대 · 재설정 주소는 브라우저의 웹 화면으로 — 계정 서버 주소 아래, 그 밖은 열지 않는다", () => {
  const cloud = "https://app.lvly.io";
  assert.equal(externalLinkUrl({ kind: "invite", code: CODE }, cloud), `${cloud}/invite/${CODE}`);
  assert.equal(externalLinkUrl({ kind: "invite", code: CODE }, `${cloud}///`), `${cloud}/invite/${CODE}`, "끝 슬래시를 안 다듬는다");
  const dotted = ["abc", "DEF_ghi-123", "4567890"].join(".");
  assert.equal(externalLinkUrl({ kind: "reset", token: dotted }, cloud), `${cloud}/reset?t=${encodeURIComponent(dotted)}`);
  assert.equal(externalLinkUrl({ kind: "invite", code: CODE }, "http://127.0.0.1:9000"), `http://127.0.0.1:9000/invite/${CODE}`, "개발용 덮어쓰기(http)를 막는다");
  //  읽기 모듈을 안 거친 값(직접 만든 객체)도 꼴을 다시 본다 — 경로 · 질의를 끼워 넣지 못한다.
  for (const link of [{ kind: "invite", code: "../admin" }, { kind: "invite", code: `${CODE}?x=1` }, { kind: "reset", token: "short" }, { kind: "reset", token: `${"a".repeat(20)}&next=evil` },
    { kind: "open", ws: WS, code: HC }, { kind: "open", ws: null, code: null }, { kind: "nope" }, null, undefined]) {
    assert.equal(externalLinkUrl(link, cloud), null, JSON.stringify(link));
  }
  //  계정 서버 주소가 http(s) 가 아니면 아무것도 열지 않는다.
  for (const base of ["", null, "app.lvly.io", "file:///etc", "javascript:alert(1)"]) assert.equal(externalLinkUrl({ kind: "invite", code: CODE }, base), null, String(base));
});

test("DL10 ★ take — 열쇠 꼴(소문자 · 숫자 · _ - · 40자)만, 틀린 열쇠만 버리고 주소는 남긴다 · 중복 한 번 · 12개까지 · 없으면 []", () => {
  assert.deepEqual(parseDeepLink(`lively://open?ws=${WS}&take=slack,notion,gdrive`), { kind: "open", ws: WS, code: null, take: ["slack", "notion", "gdrive"] });
  assert.deepEqual(parseDeepLink(`lively://open?take=slack`), { kind: "open", ws: null, code: null, take: ["slack"] });
  assert.deepEqual(parseDeepLink(`lively://open?ws=${WS}&code=${HC}&take=a1,b_2,c-3`), { kind: "open", ws: WS, code: HC, take: ["a1", "b_2", "c-3"] });
  //  틀린 열쇠(대문자 · 해시 · 슬래시 · 빈 칸 · 첫 글자 기호 · 41자 · 쿼리 조각)는 그 열쇠만
  const k40 = "a".repeat(40), k41 = "a".repeat(41);
  assert.deepEqual(parseDeepLink(`lively://open?ws=${WS}&take=${encodeURIComponent(`slack,Slack,#x,a/b,,-x,_x,${k40},${k41},x?y=1,x&y`)}`).take, ["slack", k40]);
  assert.deepEqual(parseDeepLink(`lively://open?ws=${WS}&take=,,,`), { kind: "open", ws: WS, code: null, take: [] }, "열쇠가 다 틀렸다고 주소를 버린다");
  assert.deepEqual(parseDeepLink(`lively://open?ws=${WS}&take=%ZZ`), { kind: "open", ws: WS, code: null, take: [] }, "깨진 인코딩의 take 로 주소를 버린다");
  //  공백은 다듬는다 · 중복은 한 번
  assert.deepEqual(parseDeepLink(`lively://open?take=${encodeURIComponent(" slack , notion ,slack")}`).take, ["slack", "notion"]);
  //  경계: 12개까지(중복을 빼고 센다) — 13번째부터 버린다
  const keys = Array.from({ length: 14 }, (_, i) => `k${i}`);
  assert.deepEqual(parseDeepLink(`lively://open?take=k0,k0,${keys.join(",")}`).take, keys.slice(0, 12));
  assert.equal(TAKE_MAX, 12);
  //  take 가 있어도 ws 가 틀리면 주소 전체를 버린다(종전 규약 그대로)
  assert.equal(parseDeepLink(`lively://open?ws=not-a-uuid&take=slack`), null);
  //  열기가 아닌 주소에는 take 를 싣지 않는다
  assert.deepEqual(parseDeepLink(`lively://invite/${CODE}?take=slack`), { kind: "invite", code: CODE });
});

test("TK1 take → 연결 화면 해시 — 꼴을 다시 보고 짓는다(읽기 모듈을 안 거친 값도), 비면 null", () => {
  assert.equal(takeHash(["slack", "notion"]), "#/connect?take=slack,notion");
  assert.equal(takeHash([]), null);
  assert.equal(takeHash(null), null);
  assert.equal(takeHash(["slack", "x#/s/evil", "a,b", "Bad", 3, null]), "#/connect?take=slack", "꼴이 아닌 열쇠가 화면 주소에 들어간다");
  assert.equal(takeHash(["x#/evil"]), null);
  assert.equal(takeHash(Array.from({ length: 20 }, (_, i) => `k${i}`)).split(",").length, 12);
  //  계정 서버 · 코어가 받는 착지 해시 꼴(lvly-cloud returnto.ts LANDING_HASH_RE · src/org/store/session-mint.ts)과 맞다 — 다르면 입장이 해시를 버린다.
  assert.match(takeHash(["slack", "g_drive", "x-1"]), /^#\/[A-Za-z0-9/_\-.?=&%+~:@,]*$/);
  assert.ok(TAKE_TTL_MS > 0 && TAKE_TTL_MS <= 30 * 60_000);
});

// ── OL. 열기 주소의 판정(deep-link.openLinkPlan) — 머리말 표 한 줄에 행 하나 ──────────────
//  표의 «로그인(전)» 은 교환을 시도한 **뒤**의 값이다(교환이 성공했으면 account · signedIn 이 참).
const plan = (o) => openLinkPlan({ hasCode: false, exchanged: false, ws: null, account: false, signedIn: false, pick: null, ...o });

test("OL1 코드 있음 · 교환 성공 · ws 있음 → 그 워크스페이스(로그인 상태와 무관)", () => {
  for (const [account, signedIn] of [[true, true], [false, false], [false, true]]) {
    assert.deepEqual(plan({ hasCode: true, exchanged: true, ws: WS, account, signedIn, pick: { id: WS2 } }), { do: "enter", id: WS }, `${account}/${signedIn}`);
  }
});

test("OL2 코드 있음 · 교환 성공 · ws 없음 → 고른 곳(지난번 → 하나뿐) · 못 골랐으면 계정 홈", () => {
  assert.deepEqual(plan({ hasCode: true, exchanged: true, account: true, signedIn: true, pick: { id: WS2, from: "last" } }), { do: "enter", id: WS2 });
  assert.deepEqual(plan({ hasCode: true, exchanged: true, account: true, signedIn: true, pick: null }), { do: "home" });
  assert.deepEqual(plan({ hasCode: true, exchanged: true, account: true, signedIn: true, pick: { from: "only" } }), { do: "home" }, "id 없는 고름으로 빈 입장을 했다");
});

test("OL3 코드 있음 · 교환 실패 · 계정 로그인 · ws 있음 → 그 워크스페이스(죽은 코드는 버린다)", () => {
  assert.deepEqual(plan({ hasCode: true, exchanged: false, ws: WS, account: true, signedIn: true }), { do: "enter", id: WS });
});

test("OL4 코드 있음 · 교환 실패 · 로그인됨 · ws 없음 → 앱만 연다", () => {
  assert.deepEqual(plan({ hasCode: true, exchanged: false, account: true, signedIn: true }), { do: "main" });
  assert.deepEqual(plan({ hasCode: true, exchanged: false, account: false, signedIn: true }), { do: "main" }, "회사 서버 로그인만 있는 사람");
});

test("OL5 코드 있음 · 교환 실패 · 회사 서버 로그인만 · ws 있음 → 앱만 연다(계정 세션이 없어 그 워크스페이스에 못 들어간다)", () => {
  assert.deepEqual(plan({ hasCode: true, exchanged: false, ws: WS, account: false, signedIn: true }), { do: "main" });
});

test("OL6 ★ 코드 있음 · 교환 실패 · 로그인 안 됨 → 로그인 창 + 브라우저 로그인 자동 시작, ws 는 로그인 뒤에 열게 들고 간다", () => {
  assert.deepEqual(plan({ hasCode: true, exchanged: false, ws: WS, signedIn: false }), { do: "signin", ws: WS, auto: true });
  assert.deepEqual(plan({ hasCode: true, exchanged: false, ws: null, signedIn: false }), { do: "signin", ws: null, auto: true });
});

test("OL7 코드 없음 · 계정 로그인 · ws 있음 → 그 워크스페이스(종전)", () => {
  assert.deepEqual(plan({ hasCode: false, ws: WS, account: true, signedIn: true }), { do: "enter", id: WS });
});

test("OL8 코드 없음 · 그 밖 → 앱만 연다(종전 — 로그인 안 됐으면 showMain 이 로그인 창을 고른다)", () => {
  assert.deepEqual(plan({ hasCode: false, ws: WS, account: false, signedIn: true }), { do: "main" });
  assert.deepEqual(plan({ hasCode: false, ws: WS, account: false, signedIn: false }), { do: "main" }, "코드 없는 주소가 로그인을 자동으로 시작했다");
  assert.deepEqual(plan({ hasCode: false, ws: null, account: true, signedIn: true }), { do: "main" });
});

// ── AS. 넘겨받은 계정으로 바꿔도 되나 (#5965 격리 리뷰 — 로그인 고정) ──────────────────────
//  AS1 계정 로그인 없음(처음 로그인) → go(합의 흐름: 묻지 않고 곧장 워크스페이스) — 지금 · 새 이메일과 무관
//  AS2 로그인됨 · 같은 이메일(대소문자 · 앞뒤 빈칸 차이) → go
//  AS3 로그인됨 · 다른 이메일 → ask
//  AS4 로그인됨 · 지금 계정을 모름(null · 빈 글 · undefined · 글 아님) → ask
//  AS5 로그인됨 · 새 계정 이메일이 없음 → ask
//  AS6 로그인 여부가 참 같은 값(1 · "yes") → 로그인된 것으로 본다(안전한 쪽) — 같지 않으면 ask
test("AS1 처음 로그인 — 묻지 않는다", () => {
  for (const [current, next] of [[null, "a@x.com"], ["a@x.com", "b@x.com"], [undefined, undefined]])
    for (const signedIn of [false, null, undefined, 0, ""]) assert.equal(accountSwitchPlan({ signedIn, current, next }), "go", JSON.stringify({ signedIn, current, next }));
  assert.equal(accountSwitchPlan(), "go");
});
test("AS2 같은 계정 — 묻지 않는다", () => {
  assert.equal(accountSwitchPlan({ signedIn: true, current: "Owner@Dabetai.example", next: " owner@dabetai.example " }), "go");
});
test("AS3 ★ 다른 계정 — 묻는다", () => {
  assert.equal(accountSwitchPlan({ signedIn: true, current: "victim@x.com", next: "attacker@x.com" }), "ask");
});
test("AS4 지금 계정을 모르면 — 묻는다", () => {
  for (const current of [null, "", "  ", undefined, 3, {}]) assert.equal(accountSwitchPlan({ signedIn: true, current, next: "a@x.com" }), "ask", String(current));
});
test("AS5 새 계정 이메일이 없으면 — 묻는다", () => {
  for (const next of [null, "", undefined]) assert.equal(accountSwitchPlan({ signedIn: true, current: "a@x.com", next }), "ask", String(next));
});
test("AS6 로그인 여부가 참 같은 값이면 로그인된 것으로 본다", () => {
  for (const signedIn of [1, "yes"]) assert.equal(accountSwitchPlan({ signedIn, current: "a@x.com", next: "b@x.com" }), "ask", String(signedIn));
});

// ── 가짜 계정 서버 ───────────────────────────────────────────────────────────

const res = (status, body) => ({ status, ok: status >= 200 && status < 300, text: async () => (typeof body === "string" ? body : JSON.stringify(body)) });

/** 가짜 서버 — 경로별 답(값 · 함수 · 차례로 쓸 배열 · 던질 오류). 받은 요청을 전부 적어 둔다. */
function fakeServer(routes) {
  const calls = [];
  const seen = {};
  const fetchImpl = async (url, init) => {
    const path = new URL(url).pathname;
    calls.push({ url, path, body: JSON.parse(init.body), headers: init.headers, method: init.method });
    const n = (seen[path] = (seen[path] || 0) + 1);
    let h = Object.prototype.hasOwnProperty.call(routes, path) ? routes[path] : [404, { ok: false, reason: "not_found" }];
    if (typeof h === "function") h = h(calls[calls.length - 1].body, n);
    if (Array.isArray(h) && Array.isArray(h[0])) h = h[Math.min(n - 1, h.length - 1)];
    if (h instanceof Error) throw h;
    return res(h[0], h[1]);
  };
  const of = (path) => calls.filter((c) => c.path === path);
  return { calls, fetchImpl, of, last: (path) => of(path).at(-1) };
}

// ── EX. 넘겨받기(app-first.exchangeCode) ──────────────────────────────────────
//  | #   | 입력 · 서버 답                                   | 기대 |
//  | EX1 | 코드 꼴이 아님(42 · 44 · 금지 글자 · 빈 · 문자열 아님) | bad_code · 서버에 보내지 않는다 |
//  | EX2 | 200 · 계약대로                                   | ok · 세션(이름 lvly_sid · 값 · 수명) · 계정 · 워크스페이스(UUID 만, 소문자) |
//  | EX3 | 401 bad_code · 그 밖의 4xx                        | bad_code |
//  | EX4 | 5xx · 연결 실패                                   | network |
//  | EX5 | 200 인데 계약과 다름(ok 아님 · 쿠키 이름 · 값의 공백/;/, · 빈 값 · 비-JSON) | bad |
//  | EX6 | 어느 결과에도                                     | 코드가 실리지 않는다 |
//  | EX7 | 목록의 last_entered_at(ISO 글 · 없음 · 읽을 수 없는 값) | 읽을 수 있는 시각만 ISO 로 싣고, 그 밖은 null — 그 목록으로 «마지막에 들어간 곳» 이 골라진다 |
const EXCHANGED = {
  ok: true, account_session: SESSION, session_cookie: "lvly_sid", expires_in: 2592000, account: { email: "me@x.co", name: "나" },
  workspaces: [{ id: WS.toUpperCase(), name: "우리팀", state: "active" }, { id: "../etc", name: "x", state: "active" }, null, { id: WS2, name: "옆팀", state: "provisioning" }],
};
//  run() = 맞는 코드, run(x) = 그 값 그대로(undefined 도 — 기본값으로 바꿔치지 않는다).
const ex = (route) => { const sv = fakeServer({ "/app/v1/exchange": route }); return { sv, run: (...a) => exchangeCode({ base: "https://cp.test/", code: a.length ? a[0] : HC, fetchImpl: sv.fetchImpl }) }; };

test("EX1 ★ 코드 꼴이 아니면 서버에 보내지 않는다 — 추측한 코드로 계정 서버를 두드리지 않는다", async () => {
  const { sv, run } = ex([200, EXCHANGED]);
  for (const bad of [HC.slice(1), HC + "a", HC.slice(1) + "+", HC.slice(1) + "=", HC.slice(1) + " ", "", null, undefined, 42, {}]) {
    assert.deepEqual(await run(bad), { ok: false, reason: "bad_code" }, String(bad));
  }
  assert.equal(sv.calls.length, 0, "꼴이 아닌 코드를 보냈다");
});

test("EX2 계약대로면 계정 세션을 돌려준다 — POST {code} 한 번 · 쿠키 없이 · 워크스페이스는 UUID 만", async () => {
  const { sv, run } = ex([200, EXCHANGED]);
  const r = await run();
  assert.deepEqual(r, {
    ok: true, session: { name: "lvly_sid", value: SESSION, expiresIn: 2592000 }, account: { email: "me@x.co", name: "나" },
    workspaces: [{ id: WS, name: "우리팀", state: "active", last_entered_at: null }, { id: WS2, name: "옆팀", state: "provisioning", last_entered_at: null }],
  });
  assert.equal(sv.calls.length, 1);
  const c = sv.calls[0];
  assert.equal(c.url, "https://cp.test/app/v1/exchange", "계정 서버 주소의 끝 슬래시를 안 다듬는다");
  assert.equal(c.method, "POST"); assert.deepEqual(c.body, { code: HC }); assert.equal(c.headers.cookie, undefined, "넘겨받기에 쿠키를 실었다");
  assert.equal(ACCOUNT_COOKIE, "lvly_sid");
  //  서버가 수명 · 계정 · 목록을 안 주면 «모름» 으로 채운다(지어내지 않는다).
  const bare = await ex([200, { ok: true, account_session: SESSION }]).run();
  assert.deepEqual(bare, { ok: true, session: { name: "lvly_sid", value: SESSION, expiresIn: null }, account: { email: null, name: null }, workspaces: [] });
  assert.equal((await ex([200, { ...EXCHANGED, expires_in: "3600" }]).run()).session.expiresIn, null, "글자 수명을 숫자로 읽었다");
});

test("EX7 ★ 목록의 마지막 입장 시각을 버리지 않는다 — 워크스페이스가 여럿이면 그 시각으로 «마지막에 들어간 곳» 을 고른다", async () => {
  //  2026-12-11 — 계정 서버가 목록에 last_entered_at 을 싣는다(lvly-cloud appfirst.exchangeWorkspaceRow). 종전엔 여기서 id · name · state 만
  //   남기고 버려서, 넘겨받은 직후의 고르기(pickWorkspace)가 근거 없이 목록의 첫째로 갔다 — 브라우저 로그인과 다른 곳에 떨어진다.
  const { pickWorkspace } = await import("./account-workspace.mjs");
  const WS3 = "33333333-2222-3333-4444-555555555555";
  const list = [
    { id: WS, name: "오래된 곳", state: "active", last_entered_at: "2026-12-01T00:00:00.000Z" },
    { id: WS2, name: "어제 쓴 곳", state: "active", last_entered_at: "2026-12-10T13:05:00Z" },
    { id: WS3, name: "안 들어간 곳", state: "active", last_entered_at: null },
  ];
  const r = await ex([200, { ...EXCHANGED, workspaces: list }]).run();
  assert.deepEqual(r.workspaces.map((w) => w.last_entered_at), ["2026-12-01T00:00:00.000Z", "2026-12-10T13:05:00.000Z", null], "시각을 버렸거나 ISO 로 고정하지 않았다");
  assert.deepEqual(pickWorkspace({ list: r.workspaces }), { id: WS2, from: "recent" }, "넘겨받은 목록으로 마지막에 들어간 곳을 못 골랐다");
  assert.deepEqual(pickWorkspace({ list: [...r.workspaces].reverse() }), { id: WS2, from: "recent" });
  //  읽을 수 없는 값 · 글이 아닌 값 · 옛 서버(칸 없음)는 null — 아무 글이나 싣지 않는다
  const odd = await ex([200, { ...EXCHANGED, workspaces: [
    { id: WS, name: "a", state: "active", last_entered_at: "언제" }, { id: WS2, name: "b", state: "active", last_entered_at: 1796900000000 },
    { id: WS3, name: "c", state: "active", last_entered_at: "<script>" }, { id: "44444444-2222-3333-4444-555555555555", name: "d", state: "active" },
  ] }]).run();
  assert.deepEqual(odd.workspaces.map((w) => w.last_entered_at), [null, null, null, null]);
  //  옛 서버의 목록이면 종전대로 목록의 첫째다(계정 홈으로 가지 않는다)
  assert.deepEqual(pickWorkspace({ list: odd.workspaces }), { id: WS, from: "recent" });
});

test("EX3 401(틀림 · 이미 씀 · 기한 지남) · 그 밖의 4xx 는 bad_code — 다시 보내지 않는다", async () => {
  for (const route of [[401, { ok: false, reason: "bad_code", message: "만료" }], [400, { ok: false }], [403, {}], [404, "nf"], [410, {}], [429, {}]]) {
    const { sv, run } = ex(route);
    assert.deepEqual(await run(), { ok: false, reason: "bad_code" }, String(route[0]));
    assert.equal(sv.calls.length, 1, `${route[0]}: 다시 보냈다(코드는 한 번만 쓰인다)`);
  }
});

test("EX4 5xx · 연결 실패는 network — 코드가 틀렸다고 말하지 않는다", async () => {
  for (const route of [[500, {}], [502, "bad gateway"], [503, { ok: false, reason: "error" }], new Error("ECONNRESET")]) {
    assert.deepEqual(await ex(route).run(), { ok: false, reason: "network" }, String(route[0] || route.message));
  }
});

test("EX5 ★ 200 인데 계약과 다르면 bad — 쿠키 이름이 다르거나 값에 쿠키 구분자가 있으면 심지 않는다", async () => {
  for (const [name, body] of [
    ["ok 아님", { ...EXCHANGED, ok: false }], ["ok 없음", { account_session: SESSION }],
    ["다른 쿠키 이름", { ...EXCHANGED, session_cookie: "sid" }], ["쿠키 이름 null", { ...EXCHANGED, session_cookie: null }],
    ["값에 공백", { ...EXCHANGED, account_session: "abc def-123456" }], ["값에 ;", { ...EXCHANGED, account_session: "abcdef;Path=/x" }],
    ["값에 ,", { ...EXCHANGED, account_session: "abcdef,ghijk" }], ["값에 줄바꿈", { ...EXCHANGED, account_session: "abcdef\nSet-Cookie: x" }],
    ["빈 값", { ...EXCHANGED, account_session: "" }], ["값이 문자열 아님", { ...EXCHANGED, account_session: 12345678 }],
    ["비-JSON", "<html>ok</html>"], ["배열", [1, 2]],
  ]) assert.deepEqual(await ex([200, body]).run(), { ok: false, reason: "bad" }, name);
  //  쿠키 이름을 말하지 않은 서버는 받는다(계약의 기본 이름이다).
  const { session_cookie: _drop, ...noName } = EXCHANGED;
  assert.equal((await ex([200, noName]).run()).ok, true);
});

test("EX6 ★ 어느 결과에도 코드가 없다 — 부른 쪽이 결과를 기록 · 표시해도 코드가 새지 않는다", async () => {
  for (const route of [[200, EXCHANGED], [401, { ok: false, reason: "bad_code", message: `code ${HC} is used` }], [500, {}], new Error(`fail ${HC}`), [200, { ...EXCHANGED, session_cookie: "x" }]]) {
    const r = await ex(route).run();
    assert.ok(!JSON.stringify(r).includes(HC), `결과에 코드가 실렸다: ${JSON.stringify(r).slice(0, 80)}`);
  }
  //  서버가 계정 칸에 코드를 되돌려 보내도 그 칸은 이메일 · 이름 그릇일 뿐이다 — 여기서는 «결과가 코드를 만들어 내지 않는다» 만 본다.
});

// ── G. 토큰 받기(app-first.grantToken) — 종전엔 승인 흐름(flow.grant)을 거쳐 불렀다. 이제 «이 컴퓨터 설정» 이 계정 세션으로 직접 부른다 ──

const GRANTED = { ok: true, gateway_url: "https://team-1234.cp.test/", token: GW_TOKEN, workspace: "디자인팀", scopes: ["x"], include_admin: false };
function grantWith(route) {
  const sv = fakeServer({ "/app/v1/grant": route });
  let clock = 1_700_000_000_000;
  const slept = [];
  const run = (over = {}) => grantToken({
    base: "https://cp.test/", session: { name: "lvly_sid", value: SESSION }, workspaceId: WS, fetchImpl: sv.fetchImpl,
    now: () => clock, sleep: async (ms) => { slept.push(ms); clock += ms; }, ...over,
  });
  return { sv, slept, run };
}

test("G1 준비 중이면 기다렸다가 받는다 — 요청은 계정 세션 쿠키로 · 본문은 워크스페이스 id 뿐", async () => {
  const wait = [503, { ok: false, reason: "provisioning", message: "준비 중" }];
  const { sv, slept, run } = grantWith([wait, wait, [200, GRANTED]]);
  const waits = [];
  const g = await run({ onWait: (w) => waits.push(w) });
  assert.deepEqual(g, { ok: true, gateway: "https://team-1234.cp.test", token: GW_TOKEN, workspace: "디자인팀" });
  assert.deepEqual(waits, ["provisioning", "provisioning"]);
  assert.deepEqual(slept, [GRANT_POLL_MS, GRANT_POLL_MS]);
  assert.equal(sv.of("/app/v1/grant").length, 3);
  for (const c of sv.of("/app/v1/grant")) {
    assert.equal(c.headers.cookie, `lvly_sid=${SESSION}`);
    assert.deepEqual(c.body, { workspace_id: WS }, "토큰 요청에 다른 칸(관리 기능 등)을 실었다");
    assert.equal(c.url, "https://cp.test/app/v1/grant");
  }
});

test("G2 세션이 죽었거나 · 공간을 열 수 없거나 · 공간이 고장이면 기다리지 않고 끝낸다", async () => {
  for (const [route, reason] of [
    [[401, { ok: false, reason: "app_session", message: "앱에서 다시 로그인해 주세요." }], "session"],
    [[404, { ok: false, reason: "workspace", message: "열 수 없습니다." }], "workspace"],
    [[403, { ok: false, reason: "grant_failed", message: "멤버가 아닙니다" }], "workspace"],
    [[410, { ok: false, reason: "gone", message: "지워졌습니다" }], "workspace"],
    [[503, { ok: false, reason: "error", message: "운영팀이 확인 중" }], "error"],
  ]) {
    const { sv, slept, run } = grantWith(route);
    const g = await run();
    assert.equal(g.ok, false); assert.equal(g.reason, reason); assert.equal(g.error, route[1].message);
    assert.equal(sv.of("/app/v1/grant").length, 1, `${reason}: 다시 불렀다`);
    assert.equal(slept.length, 0);
  }
});

test("G3 끊김은 몇 번 참는다 — 한도까지는 계속, 한도를 넘으면 멈춘다", async () => {
  const within = grantWith([...Array(GRANT_GLITCH_MAX).fill(0).map(() => [502, "bad gateway"]), [200, GRANTED]]);
  assert.equal((await within.run()).ok, true, `${GRANT_GLITCH_MAX}번의 끊김을 못 참았다`);
  assert.equal(within.sv.of("/app/v1/grant").length, GRANT_GLITCH_MAX + 1);
  const over = grantWith(new Error("ECONNRESET"));
  const g = await over.run();
  assert.equal(g.ok, false); assert.equal(g.reason, "network"); assert.match(g.error, /연결하지 못했습니다/);
  assert.equal(over.sv.of("/app/v1/grant").length, GRANT_GLITCH_MAX + 1);
  // 준비 중 답이 사이에 끼면 끊김 횟수를 다시 센다
  const mixed = [];
  for (let i = 0; i < 3; i++) { for (let k = 0; k < GRANT_GLITCH_MAX; k++) mixed.push([500, { ok: false, reason: "x" }]); mixed.push([503, { ok: false, reason: "provisioning" }]); }
  mixed.push([200, GRANTED]);
  assert.equal((await grantWith(mixed).run()).ok, true);
});

test("G4 준비가 끝없이 길어지면 정한 시간에 멈춘다(reason slow — 부른 쪽이 다시 시도를 권한다)", async () => {
  const { sv, run } = grantWith([503, { ok: false, reason: "provisioning" }]);
  const g = await run();
  assert.equal(g.ok, false); assert.equal(g.reason, "slow"); assert.ok(g.error.length > 0, "사유가 비었다");
  assert.equal(sv.of("/app/v1/grant").length, GRANT_WAIT_MS / GRANT_POLL_MS + 1, "기다리는 시간이 정한 값과 다르다");
});

test("G5 세션 · 워크스페이스 id 가 꼴이 아니면 서버에 묻지 않는다 — 쿠키 이름은 준 것을, 없으면 lvly_sid 를 쓴다", async () => {
  const { sv, run } = grantWith([200, GRANTED]);
  for (const o of [{ session: { name: "lvly_sid", value: "" } }, { workspaceId: "nope" }, { workspaceId: "" }, { session: null }, { session: { name: "lvly_sid" } }]) {
    assert.equal((await run(o)).reason, "session", JSON.stringify(o));
  }
  assert.equal(sv.calls.length, 0, "꼴이 아닌 입력으로 서버를 두드렸다");
  //  관리 기능 같은 칸을 넘겨도 본문에는 워크스페이스 id 뿐이다(받는 쪽이 그 인자를 모른다).
  assert.equal((await run({ session: { name: "lvly_sid", value: "COOKIE-VALUE" }, includeAdmin: true })).ok, true);
  assert.deepEqual(sv.last("/app/v1/grant").body, { workspace_id: WS });
  assert.equal(sv.last("/app/v1/grant").headers.cookie, "lvly_sid=COOKIE-VALUE");
  await run({ session: { value: "NO-NAME" }, workspaceId: WS2 });
  assert.equal(sv.last("/app/v1/grant").headers.cookie, "lvly_sid=NO-NAME", "이름 없는 세션을 기본 쿠키 이름으로 안 보낸다");
  assert.deepEqual(sv.last("/app/v1/grant").body, { workspace_id: WS2 });
});

test("G6 받은 주소 · 토큰이 꼴이 아니면 받은 것으로 치지 않는다", async () => {
  for (const body of [{ ...GRANTED, gateway_url: "javascript:alert(1)" }, { ...GRANTED, gateway_url: "" }, { ...GRANTED, gateway_url: "https://x.test/$(rm -rf)" }, { ...GRANTED, token: "" }, { ...GRANTED, token: 42 }]) {
    const g = await grantWith([200, body]).run();
    assert.equal(g.ok, false); assert.equal(g.reason, "bad");
    assert.ok(!JSON.stringify(g).includes(GW_TOKEN), "꼴이 아닌 답의 토큰을 돌려줬다");
  }
});

test("G7 ★ 기다리는 사이 부른 쪽이 그만두면(로그아웃) 멈춘다 — 더 두드리지 않고, 뒤늦게 온 토큰도 돌려주지 않는다", async () => {
  const wait = [503, { ok: false, reason: "provisioning" }];
  // (a) 기다리는 중(잠든 사이)에 그만뒀다 — 깨어나서 다시 두드리지 않는다
  let stop = false;
  const a = grantWith(wait);
  assert.deepEqual(await a.run({ onWait: () => { stop = true; }, cancelled: () => stop }), { ok: false, reason: "cancelled", error: "" });
  assert.equal(a.sv.of("/app/v1/grant").length, 1, "그만둔 뒤에도 계속 두드렸다");
  // (b) 답이 오는 바로 그 사이에 그만뒀다 — 성공 답이어도 토큰을 돌려주지 않는다
  let dropped = false;
  const b = grantWith(() => { dropped = true; return [200, GRANTED]; });
  const gb = await b.run({ cancelled: () => dropped });
  assert.equal(gb.ok, false); assert.equal(gb.reason, "cancelled");
  assert.equal(JSON.stringify(gb).includes(GW_TOKEN), false, "그만둔 계정의 토큰을 돌려줬다");
  // (c) 그만두지 않았으면 기다렸다가 그대로 받는다 — true 가 아닌 값으로는 멈추지 않는다
  assert.equal((await grantWith([wait, [200, GRANTED]]).run({ cancelled: () => false })).token, GW_TOKEN);
  assert.equal((await grantWith([wait, [200, GRANTED]]).run({ cancelled: () => "yes" })).ok, true, "true 가 아닌 값으로 멈췄다");
});

// ── X4. 쿠키 수명 ─────────────────────────────────────────────────────────────

test("X4 앱 세션 쿠키의 수명은 언제나 유한하다 — 서버가 말한 만큼, 말하지 않았으면 30일, 상한은 400일", () => {
  const now = 1_700_000_000_500, base = 1_700_000_000;   // 밀리초 → 초(내림)
  assert.equal(sessionCookieExpiry(2592000, now), base + 2592000);
  assert.equal(sessionCookieExpiry(1, now), base + 1);
  assert.equal(sessionCookieExpiry(90.9, now), base + 90);
  for (const none of [0, -1, undefined, null, NaN, Infinity, "3600"]) assert.equal(sessionCookieExpiry(none, now), base + SESSION_FALLBACK_S, `수명 없음(${String(none)})`);
  assert.equal(sessionCookieExpiry(SESSION_MAX_S, now), base + SESSION_MAX_S);
  assert.equal(sessionCookieExpiry(SESSION_MAX_S + 1, now), base + SESSION_MAX_S, "상한을 넘겼다");
  assert.equal(SESSION_FALLBACK_S, 30 * 24 * 3600);
  assert.equal(SESSION_MAX_S, 400 * 24 * 3600);
});

// ── W. 배선 — 순수 모듈이 실제로 앱에 물려 있나 ──────────────────────────────
//  Electron 은 여기서 못 띄운다. 그래서 «판단은 위의 순수 모듈에 있고, main.mjs 는 그것을 부르기만 한다» 를 글로 고정한다.

const src = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const MAIN = src("./main.mjs");
/** 함수 하나의 글(선언부터 다음 최상위 선언 전까지). 못 찾으면 던진다 — 빈 글에 doesNotMatch 가 조용히 통과하지 않게. */
function fnBody(name) {
  const at = MAIN.search(new RegExp(`^(async )?function ${name}\\(`, "m"));
  assert.ok(at >= 0, `main.mjs 에 ${name} 이 없다`);
  const rest = MAIN.slice(at + 10);
  const end = rest.search(/^(async function |function |ipcMain\.|onComputer\(|\/\/ ── )/m);
  const body = MAIN.slice(at, end < 0 ? undefined : at + 10 + end);
  assert.ok(body.length > 40, `${name} 의 글을 못 잘랐다`);
  return body;
}

test("W4 ★ 계정 세션을 심는 자리는 하나 — httpOnly · 유한한 수명 · 심기 전에 앞 계정의 워크스페이스 세션을 지운다", () => {
  //  #6238 — 심는 자리는 둘이다: 계정 세션(plantAccountSession)과 회사 서버의 사람 로그인(plantGatewaySession). 둘 다 같은 규약이다.
  assert.equal(MAIN.split("cookies.set(").length - 1, 2, "쿠키를 심는 자리가 늘었다 — 새 곳도 httpOnly · 유한한 수명 · 값 꼴 검사를 지키는지 보고 이 수를 고친다");
  const gwPlant = fnBody("plantGatewaySession");
  assert.match(gwPlant, /name: GATEWAY_SESSION_COOKIE, value: ses\.value, path: "\/", httpOnly: true, secure: gatewayUrl\.startsWith\("https:"\), sameSite: "lax"/);
  assert.match(gwPlant, /expirationDate: sessionCookieExpiry\(ses\.expiresIn, Date\.now\(\)\),/);
  assert.match(gwPlant, /if \(!ses \|\| typeof ses\.value !== "string" \|\| !\/\^\[\^\\s;,\]\{8,4000\}\$\/\.test\(ses\.value\)\) throw/);
  const plant = fnBody("plantAccountSession");
  assert.match(plant, /url: cloud, name: ACCOUNT_COOKIE, value: ses\.value, path: "\/", httpOnly: true, secure: cloud\.startsWith\("https:"\), sameSite: "lax"/);
  assert.match(plant, /expirationDate: sessionCookieExpiry\(ses\.expiresIn, Date\.now\(\)\),/, "수명 없는 쿠키로 심는다 — 앱을 끄면 사라져 매번 다시 로그인한다");
  assert.match(plant, /if \(!ses \|\| typeof ses\.value !== "string" \|\| !\/\^\[\^\\s;,\]\{8,4000\}\$\/\.test\(ses\.value\)\) throw/, "쿠키 구분자가 섞인 값을 심는다");
  //  심는 길은 바꿔 심기(switchAccountSession) 하나다 — 앞 계정으로 들어가 둔 워크스페이스의 웹 세션(lively_sess)을 먼저 지운다.
  assert.equal(MAIN.split("plantAccountSession(").length - 1, 2, "바꿔 심기를 거치지 않고 세션을 심는 길이 있다(선언 + switchAccountSession 안 한 곳이어야 한다)");
  const sw = fnBody("switchAccountSession");
  assert.ok(sw.indexOf('dropCloudCookies(["lively_sess"])') >= 0 && sw.indexOf('dropCloudCookies(["lively_sess"])') < sw.indexOf("await plantAccountSession(ses)"), "앞 계정의 워크스페이스 세션을 지우기 전에 새 세션을 심는다");
  assert.match(sw, /enteredWorkspaces\.clear\(\);/);
  //  바꿔 심는 곳 — 넘겨받기(앱 주소)와 [브라우저에서 로그인] 둘뿐이다.
  assert.match(fnBody("routeDeepLink"), /await switchAccountSession\(x\.session, \{ same: sameAccount\(before, x\.account\.email\) \}\);/);
  //  #6924 — 같은 계정이면 워크스페이스 세션을 지우지 않고, 바뀌면 싣던 화면 표시를 쿠키보다 먼저 비운다.
  assert.match(sw, /if \(!same\) \{\s*\n\s*appLoaded = \{ url: null, token: null \};[^\n]*\n\s*await dropCloudCookies\(\["lively_sess"\]\);/);
  //  #6004 — [브라우저에서 로그인] 은 넘겨받은 세션(수명 포함)을, 기기 코드 길은 받은 값을 심는다. 한 자리에서 고른다.
  assert.match(fnBody("loginStart"), /await switchAccountSession\(r\.handoff \? r\.handoff\.session : \{ value: r\.accountSession, expiresIn: null \}\)/);
  //  #6238 — 토큰으로 열린 창의 [계정으로 로그인](upgradeLogin)이 넷째다. 넘겨받은 세션을 그대로 바꿔 심고, 그 전에 같은 사람인지 본다.
  assert.match(fnBody("upgradeLogin"), /try \{ await switchAccountSession\(handed\.session\); \} catch/);
  assert.equal(MAIN.split("switchAccountSession(").length - 1, 4, "세션을 바꿔 심는 곳이 늘었다 — 새 곳도 위 규약(코드 · 세션 비노출)을 지키는지 보고 이 수를 고친다");
});

test("W5 앱 주소 — 설치본만 등록하고, 받은 주소는 읽기 모듈을 거쳐 한 자리(routeDeepLink)로 간다", () => {
  assert.match(MAIN, /try \{ if \(app\.isPackaged\) app\.setAsDefaultProtocolClient\(DEEP_LINK_SCHEME\); \} catch/);
  assert.match(MAIN, /app\.on\("open-url", \(e, url\) => \{ e\.preventDefault\(\); const link = parseDeepLink\(url\); if \(link\) openLink\(link\); \}\);/);
  assert.match(MAIN, /app\.on\("second-instance", \(_e, argv\) => \{ const link = deepLinkFromArgv\(argv\); if \(link\) openLink\(link\); else showMain\(\); \}\)/);
  //  앱을 띄운 주소(첫 실행 인자 · 다 뜨기 전에 온 macOS open-url)를 본다 — 열기 주소면 창은 그 길이 정한다(먼저 다른 창을 열지 않는다).
  assert.match(MAIN, /const link0 = pendingLink \|\| deepLinkFromArgv\(process\.argv\);\s*\n\s*pendingLink = null;/, "앱을 띄운 주소를 안 본다");
  assert.match(MAIN, /const linkDecides = !!\(link0 && link0\.kind === "open"\);\s*\n\s*if \(!linkDecides\) \{/, "열기 주소를 들고 떴는데 시작 창을 먼저 연다");
  assert.match(MAIN, /started = true;\s*\n\s*if \(link0\) openLink\(link0\);/, "앱이 다 뜬 뒤에 그 주소를 처리하지 않는다");
  assert.match(fnBody("openLink"), /void routeDeepLink\(link\)\.catch\(/, "주소 처리의 예외가 앱 전체의 오류 창으로 올라간다");
  const route = fnBody("routeDeepLink");
  assert.match(route, /if \(!started\) \{ pendingLink = link; return; \}/, "앱이 다 뜨기 전에 온 주소를 버린다");
  const pkg = JSON.parse(src("../package.json"));
  assert.ok(Array.isArray(pkg.build.protocols) && pkg.build.protocols.some((p) => Array.isArray(p.schemes) && p.schemes.includes(DEEP_LINK_SCHEME)), "설치본이 lively:// 를 등록하지 않는다");
});

test("W6 계정 서버가 만드는 주소 꼴(appLink)을 그대로 읽는다 — 두 곳이 갈리면 «앱에서 열기» 가 조용히 아무 일도 안 한다", () => {
  // lvly-cloud control/src/appgate.ts appLink 와 같은 식이다(+ 넘겨받기 코드 — 웹의 «앱에서 열기» 가 붙인다)
  const appLink = (kind, value, code) => kind === "invite" ? `lively://invite/${encodeURIComponent(String(value ?? ""))}`
    : kind === "reset" ? `lively://reset?t=${encodeURIComponent(String(value ?? ""))}`
    : `lively://open${[value ? `ws=${encodeURIComponent(value)}` : "", code ? `code=${encodeURIComponent(code)}` : ""].filter(Boolean).map((s, i) => (i ? "&" : "?") + s).join("")}`;
  assert.deepEqual(parseDeepLink(appLink("invite", CODE)), { kind: "invite", code: CODE });
  assert.deepEqual(parseDeepLink(appLink("reset", RESET)), { kind: "reset", token: RESET });
  assert.deepEqual(parseDeepLink(appLink("open", WS)), { kind: "open", ws: WS, code: null, take: [] });
  assert.deepEqual(parseDeepLink(appLink("open")), { kind: "open", ws: null, code: null, take: [] });
  assert.deepEqual(parseDeepLink(appLink("open", WS, HC)), { kind: "open", ws: WS, code: HC, take: [] });
  assert.deepEqual(parseDeepLink(appLink("open", null, HC)), { kind: "open", ws: null, code: HC, take: [] });
  assert.equal(parseDeepLink(appLink("invite", "")), null);
  assert.equal(parseDeepLink(appLink("reset", "")), null);
});

test("W7 ★ 앱 주소 처리 — 초대 · 재설정은 브라우저로, 열기는 넘겨받은 뒤 openLinkPlan 이 정하고, 코드는 서버로 한 번 보내고 버린다", () => {
  const route = fnBody("routeDeepLink");
  //  초대 · 재설정: 앱 안 화면이 없다 — 계정 서버의 웹 주소를 브라우저로.
  assert.match(route, /url = externalLinkUrl\(link, cloudUrl\(\)\)/);
  assert.match(route, /if \(url\) await shell\.openExternal\(url\)/);
  assert.ok(route.indexOf("externalLinkUrl(") < route.indexOf("exchangeCode("), "열기가 아닌 주소가 넘겨받기를 거친다");
  //  넘겨받기는 코드가 있을 때만 · 성공하면 세션을 바꿔 심고 · 판정은 순수 함수가 한다.
  assert.match(route, /if \(link\.code\) \{[\s\S]*?exchangeCode\(\{ base: cloudUrl\(\), code: link\.code, fetchImpl: fetch \}\)/);
  assert.match(route, /plan = openLinkPlan\(\{ hasCode: !!link\.code, exchanged, ws: declined \? null : link\.ws, account: !!state\.accountLoggedIn, signedIn: signedInOf\(state\), pick \}\);/);
  assert.match(route, /const pick = exchanged && !link\.ws \? pickWorkspace\(\{ last: \(readLastWorkspace\(\) \|\| \{\}\)\.id, list \}\) : null;/);
  assert.match(route, /if \(linkBusy\) return;/, "같은 주소가 겹쳐 오면 코드를 두 번 쓴다");
  //  로그인 안 된 사람(죽은 코드) — 로그인 창 + 브라우저 로그인 자동 시작, 그 워크스페이스는 로그인 뒤에.
  assert.match(route, /if \(plan\.ws\) pendingWorkspace = \{ id: plan\.ws, hash: null \};\s*\n\s*showSignIn\(\);\s*\n\s*if \(plan\.auto\) void loginStart\(\{ mode: "cloud" \}\)/);
  //  ★ 코드가 나오는 자리는 셋뿐이다 — 있나 보기 · 서버로 보내기 · 판정에 «있음» 만 넘기기. 기록 · 대화상자 · 화면 어디에도 싣지 않는다.
  const uses = [...MAIN.matchAll(/link0?\.code\b[^\n]{0,40}/g)].map((m) => m[0]);
  const allowed = [/^link\.code\) \{/, /^link\.code, fetchImpl: fetch \}\)/, /^link\.code, exchanged,/];
  assert.equal(uses.length, 3, `코드를 만지는 자리가 셋이 아니다: ${JSON.stringify(uses)}`);
  for (const u of uses) assert.ok(allowed.some((re) => re.test(u)), `코드를 다른 데로 넘긴다: ${u}`);
  //  넘겨받은 세션 값도 바꿔 심기와 «이메일을 물은 세션» 표시 밖으로 나가지 않는다.
  const ses = [...route.matchAll(/x\.session\b[^\n]{0,30}/g)].map((m) => m[0]);
  for (const u of ses) assert.match(u, /^x\.session, \{ same: |^x\.session\.value;/, `넘겨받은 세션을 다른 데로 넘긴다: ${u}`);
  assert.doesNotMatch(route, /logLine|webProgress|setSignin|dialog\./, "앱 주소 처리가 기록 · 화면 · 대화상자에 무언가를 싣는다(코드가 섞일 수 있는 자리)");
});

test("W10 ★ 앱 주소로 다른 계정이 들어오면 — 바꿔 심기 전에 네이티브 확인, [취소] 면 심지 않고 링크의 워크스페이스도 버린다", () => {
  const route = fnBody("routeDeepLink");
  const ask = route.indexOf('accountSwitchPlan({ signedIn: !!state.accountLoggedIn, current: accountEmail, next: x.account.email }) === "ask"');
  assert.ok(ask > 0, "계정을 바꾸기 전에 판정하지 않는다");
  assert.ok(ask < route.indexOf("switchAccountSession(x.session,"), "판정보다 먼저 계정을 바꿔 심는다");
  assert.ok(route.indexOf("await refreshAccountEmail()") < ask, "지금 계정을 모르는 채로 판정한다(늘 묻게 되거나 · 같은 계정을 다르다고 본다)");
  assert.match(route, /&& !\(await confirmLink\(accountSwitchConfirmSpec\(\{ current: accountEmail, next: x\.account\.email \}\)\)\)\) \{ x = \{ ok: false \}; declined = true; \}/, "[취소] 해도 심는다");
  assert.equal(route.split("switchAccountSession(").length - 1, 1, "계정을 바꿔 심는 자리가 하나가 아니다");
  //  확인 창은 네이티브 · 응답 0([계정 바꾸기])만 «예» 다. 창이 없어도(링크로 막 켠 앱) 묻는다 — 묻지 않고 넘어가지 않는다.
  const cl = fnBody("confirmLink");
  assert.match(cl, /dialog\.showMessageBox\(parent, spec\) : dialog\.showMessageBox\(spec\)/);
  assert.match(cl, /return r\.response === 0;/);
  assert.doesNotMatch(cl, /return true/, "확인 없이 «예» 로 넘어가는 길이 있다");
  //  링크 처리 중 예외 — 첫 화면을 연다(링크로 시작한 실행은 기본 창을 띄우지 않는다 → 트레이만 남던 자리).
  assert.match(fnBody("openLink"), /routeDeepLink\(link\)\.catch\(\(\) => \{ try \{ showMain\(\); \}/);
});

test("W11 ★ take 배선 — 어느 길이든 워크스페이스 화면이 뜨면 연결 화면으로, 이미 그곳이면 다시 싣지 않고 해시만", () => {
  const route = fnBody("routeDeepLink");
  //  판정(openLinkPlan) 전에 든다 — 그래야 enter · home · main · signin 어느 길이든 다음 입장이 건다. [취소] 한 계정 바꾸기면 버린다.
  const arm = route.indexOf("armTake(declined ? null : takeHash(link.take));");
  assert.ok(arm > 0 && arm < route.indexOf("plan = openLinkPlan("), "판정 뒤에 들거나 아예 들지 않는다");
  assert.match(route, /if \(plan && plan\.do === "main"\) \{ showMain\(\); takeHere\(\); \}/, "이미 떠 있는 화면에 take 를 걸지 않는다");
  //  꺼내는 자리 — 입장(계정 홈에서 고름 · 로그인 뒤 · 링크의 ws)과 «이미 그곳» 의 해시 바꾸기.
  assert.match(fnBody("enterWorkspaceInApp"), /if \(!hash\) hash = takeArmed\(\);/);
  const ow = fnBody("openWorkspace");
  assert.match(ow, /const to = hash \|\| takeArmed\(\);/);
  assert.ok(ow.indexOf("hashNav.open(appWin.webContents, to)") > 0 && ow.indexOf("hashNav.open(appWin.webContents, to)") < ow.indexOf("await enterWorkspaceInApp(workspaceId, to)"), "이미 그곳인데 다시 싣는다");
  //  계정 홈에는 걸지 않는다(그건 워크스페이스 화면이 아니다) · 꺼낸 것은 한 번만 · 오래된 것은 버린다.
  const th = fnBody("takeHere");
  assert.match(th, /if \(selectedGatewayUrl && selectedGatewayUrl === cloudOrNull\(\)\) return;/);
  const ta = fnBody("takeArmed");
  assert.ok(ta.indexOf("pendingTake = null;") < ta.indexOf("return "), "꺼낸 뒤에도 남겨 둔다 — 다음 입장에서 또 뜬다");
  assert.match(ta, /Date\.now\(\) - t\.at < TAKE_TTL_MS/);
  //  화면 주소에 들어가는 글은 takeHash 가 지은 것뿐이다 — 링크의 take 를 그대로 붙이는 자리가 없다.
  assert.equal(MAIN.split("link.take").length - 1, 1, "링크의 take 를 takeHash 를 거치지 않고 쓴다");
  //  로그아웃은 들고 있던 것을 버린다.
  const lo = MAIN.slice(MAIN.indexOf("ipcMain.handle(IPC_WEB.LOGOUT"));
  assert.match(lo.slice(0, lo.indexOf("\n});")), /pendingTake = null;/);
});

test("W9 ★ [브라우저에서 로그인] — 계정 서버에만 계정 세션을 청하고, 그 답만 계정 세션으로 받는다(회사 서버의 답은 토큰뿐)", () => {
  const ls = fnBody("loginStart");
  assert.match(ls, /deviceStart\(\{ base, label: deviceLabel\(hostname\(\)\), purpose: cloud \? DESKTOP_ACCOUNT_PURPOSE : undefined,/, "회사 서버에도 계정 세션을 청한다(또는 계정 서버에 청하지 않는다)");
  //  회사 서버가 account_session 을 실어 보내도 계정 서버 쿠키로 심지 않는다(세션 고정).
  const acc = ls.indexOf("if (r.accountSession) {");
  const guard = ls.indexOf("if (!cloud) return fail(", acc);
  const plantAt = ls.indexOf("await switchAccountSession(", acc);
  assert.ok(acc > 0 && guard > acc && plantAt > guard, "회사 서버의 답을 계정 세션으로 심는다 — 남의 계정으로 로그인된 앱이 된다");
  //  실패 사유에 예외 문장을 싣지 않는다 — 로그인 창으로 가는 글이다.
  const failLine = ls.slice(plantAt, ls.indexOf("\n", ls.indexOf("catch", plantAt)));
  assert.doesNotMatch(failLine, /e\.message|e\?\.message|\$\{e/, "세션을 심다 난 예외 문장을 로그인 창에 싣는다");
  //  이미 로그인된 사람에게는 로그인 창을 띄우지 않는다 — 워크스페이스 화면으로 간다.
  const top = ls.indexOf("if (signedInOf(state)) { hideSignIn(); showMain(); return { ok: true }; }");
  assert.ok(top > 0 && top < ls.indexOf("deviceStart("), "로그인된 사람의 [브라우저에서 로그인] 이 로그인 창 · 브라우저 승인을 다시 띄운다");
  //  끝은 워크스페이스 화면이다.
  assert.ok(ls.indexOf("await openSignedIn(") > plantAt && ls.indexOf("hideSignIn();", ls.indexOf("await openSignedIn(")) > 0, "로그인 뒤 워크스페이스 화면을 열고 로그인 창을 내리지 않는다");
});

test("EX7 (#6004) verifier 를 주면 함께 보낸다 — 앱의 브라우저 로그인이 받은 코드는 그 challenge 에 묶여 있다 · 안 주면 종전 그대로 {code}", async () => {
  const sv = fakeServer({ "/app/v1/exchange": [200, EXCHANGED] });
  const V = "v".repeat(43);
  assert.equal((await exchangeCode({ base: "https://cp.test", code: HC, verifier: V, fetchImpl: sv.fetchImpl })).ok, true);
  assert.deepEqual(sv.calls[0].body, { code: HC, code_verifier: V });
  for (const verifier of [undefined, null, ""]) {
    await exchangeCode({ base: "https://cp.test", code: HC, verifier, fetchImpl: sv.fetchImpl });
    assert.deepEqual(sv.calls.at(-1).body, { code: HC }, `빈 verifier(${verifier}) 를 실었다`);
  }
});

// ── #6924 [라이블리 앱 열기]를 다시 누르면 브라우저에 앱 화면이 떴다 ──
test("LB1 같은 계정 — 모르는 이메일끼리는 같다고 하지 않는다", () => {
  assert.equal(sameAccount("Owner@x.com", " owner@x.com "), true);
  for (const [a, b] of [["a@x.com", "b@x.com"], [null, null], ["", ""], [null, "a@x.com"], ["a@x.com", undefined]]) assert.equal(sameAccount(a, b), false);
});
test("LB2 ★ 화면이 로그인 화면으로 가려 할 때 — 다시 들어가기 · 무시 · 멈춤 · 종전대로", () => {
  const gw = "https://acme.app.lvly.io", now = 1_000_000;
  const p = (o) => loginBouncePlan({ account: true, gateway: gw, loaded: true, last: 0, now, ...o });
  assert.equal(p(), "reenter");
  assert.equal(p({ loaded: false }), "ignore", "계정을 바꾸는 중 옛 화면의 요청으로 앞 계정의 워크스페이스에 들어간다");
  assert.equal(p({ gateway: null }), "ignore", "로그아웃하는 중에 브라우저를 연다");
  assert.equal(p({ gateway: null, account: false }), "external");
  assert.equal(p({ last: now - REENTER_GAP_MS + 1 }), "stop", "들어가기를 끝없이 되풀이한다");
  assert.equal(p({ last: now - REENTER_GAP_MS }), "reenter");
});
test("LB3 이동 훅이 브라우저를 열기 전에 로그인 화면을 가른다", () => {
  const hook = MAIN.slice(MAIN.indexOf("const accountWorkspaceNavigation ="), MAIN.indexOf('wc.on("will-redirect", accountWorkspaceNavigation)'));
  const at = hook.indexOf("loginBounced(wc)");
  assert.ok(at > 0 && at < hook.indexOf("shell.openExternal(url)"));
});
