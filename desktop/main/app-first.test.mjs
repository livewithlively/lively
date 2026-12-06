// 앱 첫 화면 (#5965) — 앱 주소(lively://) 읽기 + 초대 확인 · 가입 · 로그인 · 최초 승인 흐름.
//  실행: node --test desktop/main/app-first.test.mjs   (scripts/run-tests.mjs 가 desktop/**/*.test.mjs 를 모은다)
//
//  사양 · 엣지 표의 행 번호(DL · F · G · V · O · R)가 테스트 이름 앞에 있다. 네트워크 · 시계 · 난수는 전부 주입한다.
//  단언은 «서버로 무엇이 나갔나(경로 · 본문 · 쿠키 헤더) · 몇 번 나갔나 · 화면이 어디로 갔나» 로 한다.
//
//  ── 격리 리뷰 뒤에 더한 행(2026-12-06) ──
//   X1 도는 동작 중에 계정을 놓음(clear)      → 결과를 버린다(화면 안 바꿈) · 써 넣은 본인 확인 · 세션이 남지 않는다 · 다음 동작은 돈다
//   X2 토큰을 기다리는 중에 계정을 놓음        → "cancelled" · 더 두드리지 않는다 / 성공 답이 와도 토큰을 돌려주지 않는다 / 부른 쪽 세대(o.cancelled)
//   X3 도는 동작 중에 온 재설정 링크           → 상태를 바꾸지 않는다 / 도는 동작이 없으면 받는다
//   X4 쿠키 수명 — 양수 / 0 · 없음 · 음수 · NaN · 무한 / 상한 정확히 · 상한+1 / 1초 · 소수
//   X5 이어 가기 표식 — 표식 있고 세션 없음 / 표식 있고 세션 있음 / 표식 없음
//   W8 배선 — 세대 · 승인 직후 잠금 · 입장 중 가로채기 금지 · [다시 시도] 가 세션을 다시 심음 · 이어 가던 공간이 남의 것이면 처음으로
import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash, randomBytes } from "node:crypto";
import { parseDeepLink, deepLinkFromArgv, parseInviteInput, DEEP_LINK_SCHEME } from "./deep-link.mjs";
import { createAppFirstFlow, blockFor, resumePlan, parseMark, markIsStale, sessionCookieExpiry, AF_OPS, AF_SCREENS, GRANT_POLL_MS, GRANT_WAIT_MS, GRANT_GLITCH_MAX, SESSION_FALLBACK_S, SESSION_MAX_S } from "./app-first.mjs";
import { s256 } from "./device-login.mjs";

const CODE = "lvi-abcd-efgh-jkmn-pqrs";
const WS = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const WS2 = "11111111-2222-3333-4444-555555555555";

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

test("DL4 열기 주소 — 워크스페이스는 UUID 일 때만 싣는다", () => {
  assert.deepEqual(parseDeepLink("lively://open"), { kind: "open", ws: null });
  assert.deepEqual(parseDeepLink("lively://open/"), { kind: "open", ws: null });
  assert.deepEqual(parseDeepLink("lively://open?ws="), { kind: "open", ws: null });
  assert.deepEqual(parseDeepLink(`lively://open?ws=${WS.toUpperCase()}`), { kind: "open", ws: WS });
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
  assert.deepEqual(deepLinkFromArgv([`lively://open`, `lively://invite/${CODE}`]), { kind: "open", ws: null });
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

// ── 흐름 — 가짜 계정 서버 ────────────────────────────────────────────────────

const BOOT_TOKEN = "BOOT-TOKEN-secret-0001";
const TICKET = "TICKET-secret-0002";
const SESSION = "app~acc-id.9999999999.SESSION-secret-0003";
const RESET = "RESET-TOKEN-secret-0004.123.sig";
const PASSWORD = ["correct", "horse", "battery", "0005"].join("-");   // 조각으로 잇는다 — 시험용 값이다(시크릿 스캔이 리터럴을 자격증명으로 오인한다)
const GW_TOKEN = "lvt_MEMBER-TOKEN-secret-0006";
const BOOT = { ok: true, boot: BOOT_TOKEN, expires_in: 1800, app_first: true, password_min: 8, consent_url: "/legal/consent", privacy_url: "https://cp.test/privacy", terms_url: "javascript:alert(1)", reset_mail: true };
const INVITE_TEAM = { ok: true, next: "signup", invite: { kind: "workspace", code: CODE, email: "new@team.co", email_fixed: true, workspace: { name: "디자인팀" }, inviter: "김하나", co_admin: false } };
const IDENT = { ok: true, ticket: TICKET, expires_in: 900, account: { email: "new@team.co", name: null } };
const CTX_JOIN = { ok: true, account: { email: "new@team.co", name: null }, target: { mode: "join", workspace: { name: "디자인팀" }, inviter: "김하나", co_admin: false }, workspaces: [] };
const CTX_CREATE = { ok: true, account: { email: "me@x.co", name: "나" }, target: { mode: "create", workspace: { name: "내 워크스페이스" } }, workspaces: [] };
const wsRow = (id, name, admin) => ({ id, name, state: "active", role: admin ? "소유자" : "구성원", admin });
const CTX_PICK1 = { ok: true, account: { email: "me@x.co", name: "나" }, target: { mode: "pick", workspace_id: WS }, workspaces: [wsRow(WS, "우리팀", true)] };
const CTX_PICK_MANY = { ok: true, account: { email: "me@x.co", name: "나" }, target: { mode: "pick", workspace_id: null }, workspaces: [wsRow(WS, "우리팀", true), wsRow(WS2, "옆팀", false)] };
const APPROVED = { ok: true, account_session: SESSION, session_cookie: "lvly_sid", expires_in: 2592000, account: { email: "new@team.co", name: null }, workspace: { id: WS, name: "디자인팀", state: "active", created: false, joined: true } };
const GRANTED = { ok: true, gateway_url: "https://team-1234.cp.test/", token: GW_TOKEN, workspace: "디자인팀", scopes: ["x"], include_admin: false };

const res = (status, body) => ({ status, ok: status >= 200 && status < 300, text: async () => (typeof body === "string" ? body : JSON.stringify(body)) });

/** 가짜 서버 — 경로별 답(값 · 함수 · 차례로 쓸 배열). 받은 요청을 전부 적어 둔다. */
function fakeServer(routes) {
  const calls = [];
  const seen = {};
  const fetchImpl = async (url, init) => {
    const path = new URL(url).pathname;
    calls.push({ path, body: JSON.parse(init.body), headers: init.headers, method: init.method });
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

function mk(routes = {}, o = {}) {
  const sv = fakeServer({ "/app/v1/boot": [200, BOOT], ...routes });
  let clock = 1_700_000_000_000;
  const slept = [];
  let verifier = null;
  const flow = createAppFirstFlow({
    base: "https://cp.test/", fetchImpl: sv.fetchImpl, createHash, deviceName: "lively-desktop@mac",
    randomBytes: (n) => { const b = randomBytes(n); verifier = b.toString("base64url"); return b; },
    now: () => clock, sleep: async (ms) => { slept.push(ms); clock += o.tick === undefined ? ms : o.tick; },
  });
  return { flow, sv, slept, verifier: () => verifier, advance: (ms) => { clock += ms; } };
}

/** 초대 확인 → 계속 → 가입까지 간 흐름(승인 화면 직전). */
async function toApprove(routes = {}, o) {
  const x = mk({ "/app/v1/invite": [200, INVITE_TEAM], "/app/v1/signup": [200, IDENT], "/app/v1/context": [200, CTX_JOIN], ...routes }, o);
  assert.equal((await x.flow.run("invite", { invite: CODE })).screen, "invite");
  assert.equal((await x.flow.run("continue", {})).screen, "signup");
  const r = await x.flow.run("signup", { password: PASSWORD, password2: PASSWORD, agree: true });
  return { ...x, r };
}
/** 초대 없이 로그인해 승인 화면까지. */
async function loginTo(ctx, routes = {}, o) {
  const x = mk({ "/app/v1/login": [200, { ...IDENT, account: { email: "me@x.co", name: "나" } }], "/app/v1/context": [200, ctx], ...routes }, o);
  assert.equal((await x.flow.run("to-login")).screen, "login");
  const r = await x.flow.run("login", { email: "me@x.co", password: PASSWORD });
  return { ...x, r };
}

// ── F. 흐름 ─────────────────────────────────────────────────────────────────

test("F1 시작 세션 — challenge 는 S256(verifier) 이고 verifier 원문은 보내지 않는다", async () => {
  const { flow, sv, verifier } = mk();
  assert.deepEqual(await flow.run("to-login"), { ok: true, screen: "login" });
  const boot = sv.last("/app/v1/boot");
  assert.equal(boot.method, "POST");
  assert.equal(boot.body.code_challenge, s256(verifier(), createHash));
  assert.ok(!JSON.stringify(boot.body).includes(verifier()), "verifier 원문을 시작 요청에 실었다");
  // 살아 있는 동안은 다시 받지 않는다
  await flow.run("to-forgot"); await flow.run("to-login");
  assert.equal(sv.of("/app/v1/boot").length, 1);
});

test("F2 ★ 옛 계정 서버(404 · 501 · 비-JSON)는 «지원 안 함», 연결 실패와 500 은 오류 — 엉뚱한 종전 길로 보내지 않는다", async () => {
  for (const [name, route] of [["404", [404, { ok: false }]], ["501", [501, {}]], ["비-JSON", [200, "<html>login</html>"]]]) {
    const { flow } = mk({ "/app/v1/boot": route });
    const r = await flow.run("to-login");
    assert.equal(r.unsupported, true, name);
    assert.equal(r.ok, false, name);
  }
  const net = await mk({ "/app/v1/boot": new Error("ENOTFOUND") }).flow.run("to-login");
  assert.equal(net.ok, false); assert.ok(!net.unsupported, "연결 실패를 옛 서버로 오판했다");
  assert.equal(net.screen, "start"); assert.match(net.error, /연결하지 못했습니다/);
  const five = await mk({ "/app/v1/boot": [500, { ok: false, message: "점검 중입니다." }] }).flow.run("to-login");
  assert.ok(!five.unsupported); assert.equal(five.error, "점검 중입니다.");
  // 옛 서버에서 초대를 확인하려 했으면 코드를 돌려준다(부른 쪽이 웹 초대 화면으로 넘긴다)
  const inv = await mk({ "/app/v1/boot": [404, {}] }).flow.run("invite", { invite: `https://cp.test/invite/${CODE}` });
  assert.equal(inv.unsupported, true); assert.equal(inv.code, CODE);
});

test("F3 초대 입력이 코드 모양이 아니면 서버에 묻지 않는다", async () => {
  for (const raw of ["", "hello world", "lvi-abcd-efgh", 42, undefined]) {
    const { flow, sv } = mk({ "/app/v1/invite": [200, INVITE_TEAM] });
    const r = await flow.run("invite", { invite: raw });
    assert.equal(r.ok, false); assert.equal(r.screen, "start"); assert.match(r.error, /초대 링크나 코드/);
    assert.equal(sv.calls.length, 0, `서버를 불렀다: ${JSON.stringify(raw)}`);
  }
});

test("F4 초대 확인(주소가 박힌 팀 초대) → 초대 화면 → [계속] 은 추가 확인 없이 가입으로", async () => {
  const { flow, sv } = mk({ "/app/v1/invite": [200, INVITE_TEAM] });
  assert.deepEqual(await flow.run("invite", { invite: `초대: https://cp.test/invite/${CODE.toUpperCase()}` }), { ok: true, screen: "invite" });
  assert.deepEqual(sv.last("/app/v1/invite").body, { boot: BOOT_TOKEN, invite: CODE });
  const v = flow.view();
  assert.deepEqual(v.invite, { kind: "workspace", email: "new@team.co", emailFixed: true, workspace: "디자인팀", inviter: "김하나", coAdmin: false });
  assert.equal(v.email, "new@team.co"); assert.equal(v.next, "signup"); assert.equal(v.code, CODE);
  assert.deepEqual(await flow.run("continue", { email: "someone@else.co" }), { ok: true, screen: "signup" });
  assert.equal(sv.of("/app/v1/invite").length, 1, "주소가 박힌 초대에 다시 물었다");
  assert.equal(flow.view().email, "new@team.co", "박힌 주소를 사람이 넣은 값으로 바꿨다");
  // 계정이 있는 사람은 로그인으로
  const b = mk({ "/app/v1/invite": [200, { ...INVITE_TEAM, next: "login" }] });
  await b.flow.run("invite", { invite: CODE });
  assert.deepEqual(await b.flow.run("continue", {}), { ok: true, screen: "login" });
});

test("F5 아이디가 될 주소를 모르는 초대 — 빈 주소는 묻지 않고, 주소를 받으면 그 주소로 다시 확인한다", async () => {
  const open = { ok: true, next: "email", invite: { kind: "account", code: CODE, email: null, email_fixed: false, workspace: null, inviter: null, co_admin: false } };
  const { flow, sv } = mk({ "/app/v1/invite": (body) => (body.email ? [200, { ...open, next: "signup", invite: { ...open.invite, email: body.email } }] : [200, open]) });
  await flow.run("invite", { invite: CODE });
  assert.equal(flow.view().next, "email");
  assert.deepEqual(flow.view().invite, { kind: "account", email: "", emailFixed: false, workspace: null, inviter: null, coAdmin: false });
  const empty = await flow.run("continue", { email: "   " });
  assert.equal(empty.ok, false); assert.equal(empty.screen, "invite"); assert.match(empty.error, /이메일을 입력/);
  assert.equal(sv.of("/app/v1/invite").length, 1, "빈 주소로 서버를 불렀다");
  assert.deepEqual(await flow.run("continue", { email: " me@x.co " }), { ok: true, screen: "signup" });
  assert.deepEqual(sv.last("/app/v1/invite").body, { boot: BOOT_TOKEN, invite: CODE, email: "me@x.co" });
  assert.equal(flow.view().email, "me@x.co");
  // 서버가 여전히 주소를 못 정하면 다음 화면으로 가지 않는다
  const stuck = mk({ "/app/v1/invite": [200, open] });
  await stuck.flow.run("invite", { invite: CODE });
  const s2 = await stuck.flow.run("continue", { email: "me@x.co" });
  assert.equal(s2.ok, false); assert.equal(s2.screen, "invite");
});

test("F6 ★ 막힌 초대 — 사유마다 다음 걸음이 다르다", async () => {
  const first = { unknown: "back", expired: "back", revoked: "back", declined: "back", closed: "back", used: "to-login", already: "to-login", mismatch: "switch-account" };
  for (const [reason, lead] of Object.entries(first)) {
    const { flow } = mk({ "/app/v1/invite": [409, { ok: false, reason, title: `제목-${reason}`, message: `문장-${reason}` }] });
    const r = await flow.run("invite", { invite: CODE });
    assert.deepEqual(r, { ok: false, screen: "blocked" }, reason);
    const b = flow.view().block;
    assert.equal(b.reason, reason); assert.equal(b.title, `제목-${reason}`); assert.equal(b.message, `문장-${reason}`);
    assert.equal(b.actions[0], lead, `${reason} 의 첫 걸음`);
    for (const a of b.actions) assert.ok(AF_OPS.includes(a), `막힘 화면의 걸음 ${a} 가 허용 목록에 없다 — 누르면 아무 일도 안 일어난다`);
  }
  // 서버가 제목 · 문장을 안 줘도 화면이 비지 않는다 · 모르는 사유는 «처음으로» 하나만
  assert.ok(blockFor("expired").title.length > 3 && blockFor("expired").message.length > 3);
  assert.deepEqual(blockFor("weird", { message: "서버 문장" }), { reason: "other", title: "진행할 수 없습니다", message: "서버 문장", hint: null, actions: ["back"] });
  assert.equal(blockFor("__proto__").reason, "other");
});

test("F7 가입 — 동의 · 최소 길이(경계) · 두 칸 일치가 맞아야 서버로 간다", async () => {
  const x = mk({ "/app/v1/invite": [200, INVITE_TEAM], "/app/v1/signup": [200, IDENT], "/app/v1/context": [200, CTX_JOIN] });
  await x.flow.run("invite", { invite: CODE }); await x.flow.run("continue", {});
  const bad = [
    [{ password: PASSWORD, password2: PASSWORD, agree: false }, /동의/],
    [{ password: PASSWORD, password2: PASSWORD }, /동의/],
    [{ password: "1234567", password2: "1234567", agree: true }, /8자 이상/],
    [{ password: PASSWORD, password2: PASSWORD + "x", agree: true }, /서로 다릅니다/],
    [{ password: undefined, password2: undefined, agree: true }, /8자 이상/],
  ];
  for (const [args, re] of bad) {
    const r = await x.flow.run("signup", args);
    assert.equal(r.ok, false); assert.equal(r.screen, "signup"); assert.match(r.error, re);
  }
  assert.equal(x.sv.of("/app/v1/signup").length, 0, "막아야 할 가입이 서버로 갔다");
  const ok = await x.flow.run("signup", { password: "12345678", password2: "12345678", agree: true });   // 정확히 최소 길이
  assert.deepEqual(ok, { ok: true, screen: "approve" });
  assert.deepEqual(x.sv.last("/app/v1/signup").body, { boot: BOOT_TOKEN, invite: CODE, email: "new@team.co", password: "12345678", agree: true });
  // 서버의 더 엄한 규칙은 서버 문장 그대로
  const strict = mk({ "/app/v1/invite": [200, INVITE_TEAM], "/app/v1/signup": [400, { ok: false, reason: "password", message: "너무 흔한 비밀번호입니다." }] });
  await strict.flow.run("invite", { invite: CODE }); await strict.flow.run("continue", {});
  assert.deepEqual(await strict.flow.run("signup", { password: PASSWORD, password2: PASSWORD, agree: true }), { ok: false, screen: "signup", error: "너무 흔한 비밀번호입니다." });
});

test("F8 로그인 — 빈 값은 묻지 않고, 틀림 · 너무 잦음은 로그인 화면에 서버 문장으로 남는다", async () => {
  const { flow, sv } = mk({ "/app/v1/login": [[401, { ok: false, reason: "credentials", message: "이메일 또는 비밀번호가 맞지 않습니다." }], [429, { ok: false, reason: "slow_down", message: "시도가 너무 많습니다." }]] });
  await flow.run("to-login");
  for (const args of [{}, { email: "me@x.co" }, { email: "  ", password: PASSWORD }, { email: "me@x.co", password: "" }]) {
    const r = await flow.run("login", args);
    assert.equal(r.screen, "login"); assert.match(r.error, /이메일과 비밀번호/);
  }
  assert.equal(sv.of("/app/v1/login").length, 0);
  assert.deepEqual(await flow.run("login", { email: " me@x.co ", password: PASSWORD }), { ok: false, screen: "login", error: "이메일 또는 비밀번호가 맞지 않습니다." });
  assert.deepEqual(sv.last("/app/v1/login").body, { boot: BOOT_TOKEN, email: "me@x.co", password: PASSWORD }, "초대가 없는데 초대를 실었다");
  assert.deepEqual(await flow.run("login", { email: "me@x.co", password: PASSWORD }), { ok: false, screen: "login", error: "시도가 너무 많습니다." });
  assert.equal(flow.view().account, null);
});

test("F9 승인 화면의 대상 — 합류 · 새 공간 · 하나뿐인 공간 · 여럿(미정)", async () => {
  const j = await toApprove();
  assert.deepEqual(j.r, { ok: true, screen: "approve" });
  assert.deepEqual(j.sv.last("/app/v1/context").body, { boot: BOOT_TOKEN, ticket: TICKET, invite: CODE });
  assert.deepEqual(j.flow.view().target, { mode: "join", workspace: "디자인팀", inviter: "김하나", coAdmin: false });
  assert.deepEqual(j.flow.view().account, { email: "new@team.co", name: null });
  assert.equal(j.flow.view().device, "lively-desktop@mac");

  const c = await loginTo(CTX_CREATE);
  assert.deepEqual(c.sv.last("/app/v1/context").body, { boot: BOOT_TOKEN, ticket: TICKET }, "초대 없는 로그인에 초대를 실었다");
  assert.deepEqual(c.flow.view().target, { mode: "create", workspace: "내 워크스페이스" });
  assert.equal(c.flow.view().picked, null);

  const one = await loginTo(CTX_PICK1);
  assert.deepEqual(one.flow.view().target, { mode: "pick" });
  assert.equal(one.flow.view().picked, WS);

  const many = await loginTo(CTX_PICK_MANY);
  assert.equal(many.flow.view().picked, null);
  assert.equal(many.flow.view().workspaces.length, 2);

  // 서버가 내 목록에 없는 공간을 가리키면 고른 것으로 치지 않는다 · 꼴이 틀린 행은 버린다
  const odd = await loginTo({ ...CTX_PICK1, target: { mode: "pick", workspace_id: WS2 }, workspaces: [wsRow(WS, "우리팀", true), { id: "nope", name: "x" }, null] });
  assert.equal(odd.flow.view().picked, null);
  assert.equal(odd.flow.view().workspaces.length, 1);
});

test("F10 ★ 공간이 여럿인데 안 골랐으면 승인하지 않는다 — 내 목록의 공간만 고를 수 있다", async () => {
  const { flow, sv } = await loginTo(CTX_PICK_MANY, { "/app/v1/approve": [200, { ...APPROVED, workspace: { id: WS2, name: "옆팀", state: "active", created: false, joined: false } }] });
  const none = await flow.run("approve", {});
  assert.equal(none.ok, false); assert.equal(none.screen, "approve"); assert.match(none.error, /골라 주세요/);
  assert.equal(sv.of("/app/v1/approve").length, 0, "고르지 않은 승인이 서버로 갔다");
  const foreign = await flow.run("pick", { workspace_id: "99999999-9999-9999-9999-999999999999" });
  assert.equal(foreign.ok, false); assert.equal(flow.view().picked, null);
  assert.deepEqual(await flow.run("pick", { workspace_id: WS2.toUpperCase() }), { ok: true, screen: "approve" });
  assert.equal(flow.view().picked, WS2);
  assert.equal((await flow.run("approve", {})).approved, true);
  assert.equal(sv.last("/app/v1/approve").body.workspace_id, WS2);
  // 초대로 합류하는 승인에는 고를 것이 없다
  const j = await toApprove();
  assert.equal((await j.flow.run("pick", { workspace_id: WS })).ok, false);
});

test("F11 ★ 최초 승인 — 앱의 비밀 · 확인 표 · 초대 · 이 컴퓨터 이름을 보내고, 성공해야만 앱 세션이 생긴다", async () => {
  const { flow, sv, verifier } = await toApprove({ "/app/v1/approve": [200, APPROVED] });
  assert.equal(flow.session(), null, "승인 전에 세션이 있다");
  assert.equal(flow.workspace(), null);
  assert.deepEqual(await flow.run("approve", {}), { ok: true, screen: "prep", approved: true });
  assert.deepEqual(sv.last("/app/v1/approve").body, { boot: BOOT_TOKEN, verifier: verifier(), ticket: TICKET, label: "lively-desktop@mac", invite: CODE });
  assert.deepEqual(flow.session(), { name: "lvly_sid", value: SESSION, expiresIn: 2592000 });
  assert.deepEqual(flow.workspace(), { id: WS, name: "디자인팀", state: "active", created: false, joined: true });
  assert.deepEqual(flow.view().approved, { name: "디자인팀", created: false, joined: true });
  // 쿠키 이름이 이상하면 정해진 이름으로 — 서버가 준 글이 그대로 쿠키 이름이 되지 않는다
  const odd = await toApprove({ "/app/v1/approve": [200, { ...APPROVED, session_cookie: "a=b; Domain=evil", expires_in: "soon" }] });
  await odd.flow.run("approve", {});
  assert.deepEqual(odd.flow.session(), { name: "lvly_sid", value: SESSION, expiresIn: 0 });
});

test("F12 승인 응답이 비었으면(세션 · 워크스페이스 없음) 승인으로 치지 않는다", async () => {
  for (const body of [{ ...APPROVED, account_session: "" }, { ...APPROVED, account_session: undefined }, { ...APPROVED, workspace: { id: "x" } }, { ...APPROVED, workspace: null }, { ok: true }]) {
    const { flow } = await toApprove({ "/app/v1/approve": [200, body] });
    const r = await flow.run("approve", {});
    assert.equal(r.ok, false); assert.equal(r.screen, "approve"); assert.ok(!r.approved);
    assert.equal(flow.session(), null);
  }
});

test("F13 ★ 서버가 «처음부터 다시» 라고 하면 어느 걸음에서든 다시 확인 화면 — [다시 시작] 은 초대부터(없으면 로그인부터)", async () => {
  for (const reason of ["boot_expired", "ticket_expired", "boot_mismatch"]) {
    const { flow, sv } = await toApprove({ "/app/v1/approve": [401, { ok: false, reason, message: "시간이 지났습니다." }] });
    assert.deepEqual(await flow.run("approve", {}), { ok: false, screen: "blocked" }, reason);
    const v = flow.view();
    assert.equal(v.block.reason, "session"); assert.deepEqual(v.block.actions, ["restart"]);
    assert.equal(v.account, null); assert.equal(v.target, null); assert.equal(flow.session(), null);
    assert.equal(v.code, CODE, "초대까지 버렸다");
    const boots = sv.of("/app/v1/boot").length;
    assert.deepEqual(await flow.run("restart"), { ok: true, screen: "invite" });
    assert.equal(sv.of("/app/v1/boot").length, boots + 1, "시작 세션을 새로 받지 않았다");
    assert.equal(sv.of("/app/v1/invite").length, 2);
  }
  // 초대 없이 로그인하던 사람은 로그인부터
  const l = await loginTo(CTX_CREATE, { "/app/v1/approve": [401, { ok: false, reason: "ticket_expired", message: "x" }] });
  await l.flow.run("approve", {});
  assert.deepEqual(await l.flow.run("restart"), { ok: true, screen: "login" });
  // 초대 확인 · 가입 · 로그인 걸음에서도 같다
  const early = mk({ "/app/v1/invite": [401, { ok: false, reason: "boot_expired", message: "x" }] });
  assert.deepEqual(await early.flow.run("invite", { invite: CODE }), { ok: false, screen: "blocked" });
  assert.equal(early.flow.view().block.reason, "session");
});

test("F14 확인 표의 시간이 지났으면(이 컴퓨터의 시계) 서버에 보내지 않고 다시 확인 화면으로", async () => {
  const { flow, sv, advance } = await toApprove({ "/app/v1/approve": [200, APPROVED] });
  advance((900 - 30) * 1000 - 1);
  assert.equal((await flow.run("pick", { workspace_id: WS })).screen, "approve", "아직 유효한데 막혔다");
  advance(1);   // 정각 — 서버보다 30초 먼저 낡았다고 본다
  assert.deepEqual(await flow.run("approve", {}), { ok: false, screen: "blocked" });
  assert.equal(flow.view().block.reason, "session");
  assert.equal(sv.of("/app/v1/approve").length, 0, "죽은 표로 승인을 보냈다");
});

test("F15 ★ 취소 — 세션도 권한도 만들지 않고 처음 화면으로, 초대는 다시 확인할 수 있게 남는다", async () => {
  const { flow, sv } = await toApprove({ "/app/v1/decline": [200, { ok: true }], "/app/v1/approve": [200, APPROVED] });
  assert.deepEqual(await flow.run("decline"), { ok: true, screen: "start" });
  assert.deepEqual(sv.of("/app/v1/decline").map((c) => c.body), [{ boot: BOOT_TOKEN, ticket: TICKET }]);
  assert.equal(sv.of("/app/v1/approve").length, 0);
  const v = flow.view();
  assert.equal(flow.session(), null); assert.equal(v.account, null); assert.equal(v.target, null);
  assert.equal(v.code, CODE); assert.match(v.notice, /승인하지 않았습니다/);
  // 취소 뒤에는 다시 본인 확인을 해야 승인할 수 있다
  assert.deepEqual(await flow.run("approve", {}), { ok: false, screen: "blocked" });
  assert.equal(sv.of("/app/v1/approve").length, 0, "취소한 뒤 승인이 서버로 갔다");
  // 기록 호출이 실패해도 결과는 같다
  const net = await toApprove({ "/app/v1/decline": new Error("offline") });
  assert.deepEqual(await net.flow.run("decline"), { ok: true, screen: "start" });
});

test("F16 ★ 막힌 초대는 로그인으로 들고 가지 않는다(다시 막혀 맴돈다) — 이미 수락한 팀 초대만 들고 간다", async () => {
  for (const [reason, kept] of [["expired", false], ["unknown", false], ["revoked", false], ["declined", false], ["closed", false], ["used", false], ["mismatch", false], ["already", true]]) {
    const { flow, sv } = mk({
      "/app/v1/invite": [[200, INVITE_TEAM], [409, { ok: false, reason, title: "t", message: "m" }]],
      "/app/v1/login": [200, IDENT], "/app/v1/context": [200, CTX_PICK1],
    });
    await flow.run("invite", { invite: CODE });                       // 한 번은 통과해 초대를 쥔다
    await flow.run("continue", {});
    // 두 번째 확인에서 막힌다(그 사이 만료 · 취소됐다)
    await flow.run("back"); await flow.run("invite", { invite: CODE });
    assert.equal(flow.view().block.reason, reason);
    assert.deepEqual(await flow.run("to-login"), { ok: true, screen: "login" });
    await flow.run("login", { email: "me@x.co", password: PASSWORD });
    assert.equal("invite" in sv.last("/app/v1/login").body, kept, `${reason}: 초대 ${kept ? "를 버렸다" : "를 들고 갔다"}`);
    if (kept) assert.equal(sv.last("/app/v1/login").body.invite, CODE);
    assert.equal(flow.view().code, kept ? CODE : null, `${reason}: 화면에 남은 초대`);
  }
  // 다른 이메일로 온 초대 → [다른 계정으로 로그인] 은 초대를 든 채 로그인 화면으로
  const m = await loginTo(CTX_PICK1, { "/app/v1/invite": [200, INVITE_TEAM] });
  await m.flow.run("back"); await m.flow.run("invite", { invite: CODE });
  assert.deepEqual(await m.flow.run("switch-account"), { ok: true, screen: "login" });
  assert.equal(m.flow.view().code, CODE); assert.equal(m.flow.view().email, "");
});

test("F17 재설정 — 메일의 링크가 준 표로 새 비밀번호를 정하고 이어서 승인 화면으로", async () => {
  const { flow, sv } = mk({ "/app/v1/reset": [200, { ...IDENT, account: { email: "me@x.co", name: "나" } }], "/app/v1/context": [200, CTX_PICK1] });
  assert.deepEqual(flow.openReset(RESET), { ok: true, screen: "reset" });
  assert.equal(flow.view().hasReset, true);
  for (const [args, re] of [[{ password: "short", password2: "short" }, /8자 이상/], [{ password: PASSWORD, password2: "other-password" }, /서로 다릅니다/]]) {
    const r = await flow.run("reset", args);
    assert.equal(r.screen, "reset"); assert.match(r.error, re);
  }
  assert.equal(sv.of("/app/v1/reset").length, 0);
  assert.deepEqual(await flow.run("reset", { password: PASSWORD, password2: PASSWORD }), { ok: true, screen: "approve" });
  assert.deepEqual(sv.last("/app/v1/reset").body, { boot: BOOT_TOKEN, t: RESET, password: PASSWORD });
  assert.equal(flow.view().hasReset, false, "쓴 표를 들고 있다");
  // 낡은 링크 · 표 없이 온 요청 · 빈 표
  const stale = mk({ "/app/v1/reset": [410, { ok: false, reason: "stale", message: "이미 쓰였습니다." }] });
  stale.flow.openReset(RESET);
  assert.deepEqual(await stale.flow.run("reset", { password: PASSWORD, password2: PASSWORD }), { ok: false, screen: "blocked" });
  assert.equal(stale.flow.view().block.reason, "stale"); assert.equal(stale.flow.view().block.message, "이미 쓰였습니다.");
  assert.deepEqual(stale.flow.view().block.actions, ["to-forgot", "to-login"]);
  const none = mk();
  assert.deepEqual(await none.flow.run("reset", { password: PASSWORD, password2: PASSWORD }), { ok: false, screen: "blocked" });
  assert.equal(none.sv.calls.length, 0);
  assert.equal(mk().flow.openReset("").screen, "blocked");
});

test("F18 재설정 메일 요청 — 빈 주소는 묻지 않고, 보낼 수 없는 서버면 그렇게 말한다", async () => {
  const { flow, sv } = mk({ "/app/v1/forgot": [[200, { ok: true, sent: true, expires_minutes: 30 }], [200, { ok: true, sent: false }]] });
  await flow.run("to-login");
  assert.deepEqual(await flow.run("to-forgot"), { ok: true, screen: "forgot" });
  assert.equal((await flow.run("forgot", { email: "" })).screen, "forgot");
  assert.equal(sv.of("/app/v1/forgot").length, 0);
  assert.deepEqual(await flow.run("forgot", { email: " me@x.co " }), { ok: true, screen: "sent" });
  assert.deepEqual(sv.last("/app/v1/forgot").body, { boot: BOOT_TOKEN, email: "me@x.co" });
  assert.deepEqual(flow.view().sent, { email: "me@x.co", sent: true, minutes: 30 });
  await flow.run("forgot", { email: "me@x.co" });
  assert.deepEqual(flow.view().sent, { email: "me@x.co", sent: false, minutes: 30 });
});

test("F19 ★ 관리 기능은 사람이 골랐고 · 내가 관리자인 대상이고 · 방금 본인 확인한 실행일 때만 요청한다", async () => {
  const grantBody = async (x, includeAdmin) => {
    await x.flow.run("approve", includeAdmin === undefined ? {} : { include_admin: includeAdmin });
    await x.flow.grant({});
    return x.sv.last("/app/v1/grant").body;
  };
  const routes = { "/app/v1/approve": [200, APPROVED], "/app/v1/grant": [200, GRANTED] };
  // 새 공간 + 체크 → 요청(시작 세션 · 그 주인임을 보이는 앱의 비밀 · 확인 표를 함께 — 표만 새어 나가서는 관리 기능을 못 받는다)
  const admin = await loginTo(CTX_CREATE, routes);
  assert.deepEqual(await grantBody(admin, true), { workspace_id: WS, include_admin: true, boot: BOOT_TOKEN, verifier: admin.verifier(), ticket: TICKET });
  assert.ok(admin.verifier() && admin.verifier().length >= 16, "앱의 비밀이 비어 있다 — 위 단언이 무의미해진다");
  // 내가 관리자인 공간 + 체크 → 요청
  assert.equal((await grantBody(await loginTo(CTX_PICK1, routes), true)).include_admin, true);
  // 합류(구성원) + 체크 → 요청 안 함
  assert.deepEqual(await grantBody(await toApprove(routes), true), { workspace_id: WS });
  // 관리자가 아닌 공간 + 체크 → 요청 안 함
  const member = await loginTo({ ...CTX_PICK1, workspaces: [wsRow(WS, "우리팀", false)] }, routes);
  assert.equal(member.flow.view().canAdmin, false);
  assert.deepEqual(await grantBody(member, true), { workspace_id: WS });
  // 체크 안 함 · true 가 아닌 값 → 요청 안 함
  assert.deepEqual(await grantBody(await loginTo(CTX_CREATE, routes), undefined), { workspace_id: WS });
  assert.deepEqual(await grantBody(await loginTo(CTX_CREATE, routes), "yes"), { workspace_id: WS });
  assert.equal((await loginTo(CTX_CREATE, routes)).flow.view().canAdmin, true);
});

// ── G. 토큰 받기 ────────────────────────────────────────────────────────────

const approved = async (routes, o) => { const x = await toApprove({ "/app/v1/approve": [200, APPROVED], ...routes }, o); await x.flow.run("approve", {}); return x; };

test("G1 준비 중이면 기다렸다가 받는다 — 요청은 앱 세션 쿠키로 간다", async () => {
  const wait = [503, { ok: false, reason: "provisioning", message: "준비 중" }];
  const { flow, sv, slept } = await approved({ "/app/v1/grant": [wait, wait, [200, GRANTED]] });
  const waits = [];
  const g = await flow.grant({ onWait: (w) => waits.push(w) });
  assert.deepEqual(g, { ok: true, gateway: "https://team-1234.cp.test", token: GW_TOKEN, workspace: "디자인팀", includeAdmin: false });
  assert.deepEqual(waits, ["provisioning", "provisioning"]);
  assert.deepEqual(slept, [GRANT_POLL_MS, GRANT_POLL_MS]);
  assert.equal(sv.of("/app/v1/grant").length, 3);
  for (const c of sv.of("/app/v1/grant")) assert.equal(c.headers.cookie, `lvly_sid=${SESSION}`);
  // 다른 창구에는 세션 쿠키를 싣지 않는다
  for (const c of sv.calls.filter((c) => c.path !== "/app/v1/grant")) assert.equal(c.headers.cookie, undefined, c.path);
});

test("G2 세션이 죽었거나 · 공간을 열 수 없거나 · 공간이 고장이면 기다리지 않고 끝낸다", async () => {
  for (const [route, reason] of [
    [[401, { ok: false, reason: "app_session", message: "앱에서 다시 로그인해 주세요." }], "session"],
    [[404, { ok: false, reason: "workspace", message: "열 수 없습니다." }], "workspace"],
    [[403, { ok: false, reason: "grant_failed", message: "멤버가 아닙니다" }], "workspace"],
    [[503, { ok: false, reason: "error", message: "운영팀이 확인 중" }], "error"],
  ]) {
    const { flow, sv, slept } = await approved({ "/app/v1/grant": route });
    const g = await flow.grant({});
    assert.equal(g.ok, false); assert.equal(g.reason, reason); assert.equal(g.error, route[1].message);
    assert.equal(sv.of("/app/v1/grant").length, 1, `${reason}: 다시 불렀다`);
    assert.equal(slept.length, 0);
  }
});

test("G3 끊김은 몇 번 참는다 — 한도까지는 계속, 한도를 넘으면 멈춘다", async () => {
  const glitch = new Error("ECONNRESET");
  const within = await approved({ "/app/v1/grant": [...Array(GRANT_GLITCH_MAX).fill(0).map(() => [0]).map(() => [502, "bad gateway"]), [200, GRANTED]] });
  assert.equal((await within.flow.grant({})).ok, true, `${GRANT_GLITCH_MAX}번의 끊김을 못 참았다`);
  assert.equal(within.sv.of("/app/v1/grant").length, GRANT_GLITCH_MAX + 1);
  const over = await approved({ "/app/v1/grant": glitch });
  const g = await over.flow.grant({});
  assert.equal(g.ok, false); assert.equal(g.reason, "network"); assert.match(g.error, /연결하지 못했습니다/);
  assert.equal(over.sv.of("/app/v1/grant").length, GRANT_GLITCH_MAX + 1);
  // 준비 중 답이 사이에 끼면 끊김 횟수를 다시 센다
  const mixed = [];
  for (let i = 0; i < 3; i++) { for (let k = 0; k < GRANT_GLITCH_MAX; k++) mixed.push([500, { ok: false, reason: "x" }]); mixed.push([503, { ok: false, reason: "provisioning" }]); }
  mixed.push([200, GRANTED]);
  assert.equal((await (await approved({ "/app/v1/grant": mixed })).flow.grant({})).ok, true);
});

test("G4 준비가 끝없이 길어지면 멈추고 다시 시도할 수 있게 한다", async () => {
  const { flow, sv } = await approved({ "/app/v1/grant": [503, { ok: false, reason: "provisioning" }] });
  const g = await flow.grant({});
  assert.equal(g.ok, false); assert.equal(g.reason, "slow"); assert.match(g.error, /승인은 끝났/);
  const n = sv.of("/app/v1/grant").length;
  assert.equal(n, GRANT_WAIT_MS / GRANT_POLL_MS + 1, "기다리는 시간이 정한 값과 다르다");
});

test("G5 승인 전에는 받지 못하고, 앱을 다시 켠 뒤에는 지정한 세션으로(관리 기능 없이) 받는다", async () => {
  const before = await toApprove({ "/app/v1/grant": [200, GRANTED] });
  const g0 = await before.flow.grant({});
  assert.equal(g0.ok, false); assert.equal(g0.reason, "session");
  assert.equal(before.sv.of("/app/v1/grant").length, 0);
  const cold = mk({ "/app/v1/grant": [200, GRANTED] });
  for (const o of [{ session: { name: "lvly_sid", value: "" }, workspaceId: WS }, { session: { name: "lvly_sid", value: "X" }, workspaceId: "nope" }, { session: null, workspaceId: WS }])
    assert.equal((await cold.flow.grant(o)).reason, "session");
  assert.equal(cold.sv.calls.length, 0);
  const g = await cold.flow.grant({ session: { name: "lvly_sid", value: "COOKIE-VALUE" }, workspaceId: WS, includeAdmin: true });
  assert.equal(g.ok, true);
  assert.deepEqual(cold.sv.last("/app/v1/grant").body, { workspace_id: WS }, "표 없이 관리 기능을 요청했다");
  assert.equal(cold.sv.last("/app/v1/grant").headers.cookie, "lvly_sid=COOKIE-VALUE");
  // 방금 본인 확인한 실행이어도, 세션을 지정해 받는 길(이어 가기)에는 관리 기능을 싣지 않는다
  const warm = await loginTo(CTX_CREATE, { "/app/v1/approve": [200, APPROVED], "/app/v1/grant": [200, GRANTED] });
  await warm.flow.run("approve", { include_admin: true });
  await warm.flow.grant({ session: { name: "lvly_sid", value: "OTHER-COOKIE" }, workspaceId: WS2, includeAdmin: true });
  assert.deepEqual(warm.sv.last("/app/v1/grant").body, { workspace_id: WS2 });
  assert.equal(warm.sv.last("/app/v1/grant").headers.cookie, "lvly_sid=OTHER-COOKIE");
});

test("G6 받은 주소 · 토큰이 꼴이 아니면 받은 것으로 치지 않는다", async () => {
  for (const body of [{ ...GRANTED, gateway_url: "javascript:alert(1)" }, { ...GRANTED, gateway_url: "" }, { ...GRANTED, gateway_url: "https://x.test/$(rm -rf)" }, { ...GRANTED, token: "" }, { ...GRANTED, token: 42 }]) {
    const { flow } = await approved({ "/app/v1/grant": [200, body] });
    const g = await flow.grant({});
    assert.equal(g.ok, false); assert.equal(g.reason, "bad");
  }
});

// ── V. 화면으로 가는 것 ─────────────────────────────────────────────────────

test("V1 ★ 화면으로 가는 값과 동작 결과 어디에도 비밀이 없다", async () => {
  const out = [];
  const x = mk({
    "/app/v1/invite": [200, INVITE_TEAM], "/app/v1/signup": [200, IDENT], "/app/v1/login": [200, IDENT], "/app/v1/context": [200, CTX_JOIN],
    "/app/v1/approve": [200, APPROVED], "/app/v1/grant": [200, GRANTED], "/app/v1/reset": [200, IDENT], "/app/v1/forgot": [200, { ok: true, sent: true }],
  });
  const step = async (op, args) => { out.push(await x.flow.run(op, args)); out.push(x.flow.view()); };
  out.push(x.flow.openReset(RESET)); out.push(x.flow.view());
  await step("reset", { password: PASSWORD, password2: PASSWORD });
  await step("back");
  await step("invite", { invite: CODE }); await step("continue", {});
  await step("signup", { password: PASSWORD, password2: PASSWORD, agree: true });
  await step("switch-account"); await step("login", { email: "new@team.co", password: PASSWORD });
  await step("approve", { include_admin: true });
  const text = JSON.stringify(out);
  for (const [name, secret] of [["시작 세션", BOOT_TOKEN], ["앱의 비밀", x.verifier()], ["확인 표", TICKET], ["앱 세션", SESSION], ["재설정 표", RESET], ["비밀번호", PASSWORD]]) {
    assert.ok(secret && secret.length > 8, `${name} 을 못 잡았다 — 이 검사가 아무것도 안 본다`);
    assert.ok(!text.includes(secret), `${name} 이(가) 화면으로 샜다`);
  }
  assert.ok(text.includes("new@team.co") && text.includes("디자인팀"), "화면에 그릴 것이 비었다 — 수집이 죽었다");
  // 메인만 보는 값은 따로 있고, 토큰은 grant 결과로만 나온다
  assert.equal(x.flow.session().value, SESSION);
  assert.ok(!JSON.stringify(x.flow.view()).includes(GW_TOKEN));
});

test("V2 서버가 안내 값을 안 줘도 화면이 선다 — 최소 길이 기본 8 · 안내 주소 없음", async () => {
  const { flow } = mk({ "/app/v1/boot": [200, { ok: true, boot: BOOT_TOKEN }] });
  await flow.run("to-login");
  assert.deepEqual(flow.view().caps, { passwordMin: 8, consentUrl: null, privacyUrl: null, termsUrl: null, resetMail: true, appFirst: false });
  for (const min of [0, -1, 129, 999, 1.5, null, "abc", {}]) {
    const x = mk({ "/app/v1/boot": [200, { ...BOOT, password_min: min }] });
    await x.flow.run("to-login");
    assert.equal(x.flow.view().caps.passwordMin, 8, JSON.stringify(min));
  }
  for (const min of [1, 12, 128]) {   // 받는 범위의 양 끝
    const x = mk({ "/app/v1/boot": [200, { ...BOOT, password_min: min }] });
    await x.flow.run("to-login");
    assert.equal(x.flow.view().caps.passwordMin, min);
  }
  // 시작 세션이 비었으면 시작으로 치지 않는다
  for (const body of [{ ok: true }, { ok: true, boot: "" }, { ok: false, boot: BOOT_TOKEN, message: "막힘" }]) {
    const r = await mk({ "/app/v1/boot": [200, body] }).flow.run("to-login");
    assert.equal(r.ok, false); assert.ok(!r.unsupported);
  }
});

test("V3 안내 주소는 http(s) 만 — 상대 주소는 계정 서버 기준으로 풀고, 그 밖은 버린다", async () => {
  const { flow } = mk();
  await flow.run("to-login");
  const c = flow.view().caps;
  assert.equal(c.consentUrl, "https://cp.test/legal/consent");
  assert.equal(c.privacyUrl, "https://cp.test/privacy");
  assert.equal(c.termsUrl, null, "javascript: 주소를 화면에 넘겼다");
});

// ── O. 동작 이름 ────────────────────────────────────────────────────────────

test("O1 허용 목록 밖의 이름은 아무 일도 하지 않고, 도는 중에는 겹쳐 돌지 않는다", async () => {
  const { flow, sv } = mk();
  for (const op of ["grant", "session", "clear", "openReset", "__proto__", "constructor", "", undefined, "retry-prep"]) {
    const r = await flow.run(op, {});
    assert.equal(r.ok, false); assert.equal(r.screen, undefined, String(op));
  }
  assert.equal(sv.calls.length, 0);
  let release;
  const slow = mk({ "/app/v1/boot": () => [200, BOOT] });
  const gate = new Promise((r) => { release = r; });
  const held = createAppFirstFlow({ base: "https://cp.test", createHash, randomBytes, sleep: async () => {}, fetchImpl: async (u, i) => { await gate; return slow.sv.fetchImpl(u, i); } });
  const first = held.run("to-login");
  const second = await held.run("to-login");
  assert.equal(second.busy, true); assert.equal(second.ok, false);
  release();
  assert.deepEqual(await first, { ok: true, screen: "login" });
  // 화면 이름 · 동작 이름이 겹치지 않고 비어 있지 않다(렌더러와 메인이 같은 목록을 쓴다)
  assert.equal(new Set(AF_SCREENS).size, AF_SCREENS.length); assert.equal(new Set(AF_OPS).size, AF_OPS.length);
  assert.ok(AF_SCREENS.length >= 9 && !AF_SCREENS.includes("start"));
});

// ── R. 다시 켰을 때 ─────────────────────────────────────────────────────────

test("R1 승인은 했고 이 컴퓨터 설정은 아직일 때만 이어 간다", () => {
  const base = { mark: { workspace_id: WS, name: "디자인팀" }, accountLoggedIn: true, ready: false, webOnly: false, hasLogin: false, screen: null };
  assert.deepEqual(resumePlan(base), { workspaceId: WS, name: "디자인팀" });
  assert.deepEqual(resumePlan({ ...base, mark: { workspace_id: WS.toUpperCase() } }), { workspaceId: WS, name: "" });
  for (const [name, over] of [
    ["표식 없음", { mark: null }], ["표식 손상", { mark: { workspace_id: "x" } }], ["세션 없음", { accountLoggedIn: false }],
    ["이미 설정함", { ready: true }], ["웹 화면만 쓰는 중", { webOnly: true }], ["로그인 쥐고 있음", { hasLogin: true }], ["다른 화면 진행 중", { screen: "login" }],
  ]) assert.equal(resumePlan({ ...base, ...over }), null, name);
  assert.deepEqual(parseMark(JSON.stringify({ workspace_id: WS, name: "디자인팀", at: "2026-12-06" })), { workspace_id: WS, name: "디자인팀" });
  for (const bad of ["", null, "not json", "[]", "{}", JSON.stringify({ workspace_id: 3 }), JSON.stringify({ workspace_id: "../x" })]) assert.equal(parseMark(bad), null, String(bad));
});

// ── X. 기다리는 사이 계정을 놓았을 때 · 쿠키 수명 · 낡은 표식 ───────────────────

test("X1 ★ 도는 동작 중에 계정을 놓으면(clear) 그 결과를 버린다 — 화면을 안 바꾸고, 써 넣은 본인 확인 · 세션이 남지 않는다", async () => {
  // 로그인 답이 오는 사이에 «다른 계정» · 로그아웃
  let x;
  x = mk({ "/app/v1/login": () => { x.flow.clear(); return [200, { ...IDENT, account: { email: "me@x.co", name: "나" } }]; }, "/app/v1/context": [200, CTX_CREATE] });
  assert.equal((await x.flow.run("to-login")).screen, "login");
  assert.deepEqual(await x.flow.run("login", { email: "me@x.co", password: PASSWORD }), { ok: false, cancelled: true });
  assert.equal(x.flow.account(), null, "놓은 계정의 본인 확인이 남았다");
  assert.equal(x.flow.view().account, null); assert.equal(x.flow.view().target, null);
  assert.equal((await x.flow.run("to-login")).screen, "login", "그 뒤의 동작이 안 돈다(잠금이 안 풀렸다)");
  // 승인 답이 오는 사이에 놓았다 — approved 가 없어야 메인이 세션을 심지 않는다
  let y;
  y = await loginTo(CTX_CREATE, { "/app/v1/approve": () => { y.flow.clear(); return [200, APPROVED]; } });
  assert.deepEqual(await y.flow.run("approve", {}), { ok: false, cancelled: true });
  assert.equal(y.flow.session(), null, "놓은 계정의 앱 세션이 남았다");
  assert.equal(y.flow.workspace(), null);
  // 놓지 않았으면 그대로 승인된다(취소 판정이 늘 참이 아니다)
  const z = await loginTo(CTX_CREATE, { "/app/v1/approve": [200, APPROVED] });
  assert.equal((await z.flow.run("approve", {})).approved, true);
  assert.equal(z.flow.session().value, SESSION);
});

test("X2 ★ 토큰을 기다리는 중에 계정을 놓으면 멈춘다 — 더 두드리지 않고, 뒤늦게 온 토큰도 돌려주지 않는다", async () => {
  const wait = [503, { ok: false, reason: "provisioning" }];
  // (a) 기다리는 중(잠든 사이)에 놓았다 — 깨어나서 다시 두드리지 않는다
  const a = await approved({ "/app/v1/grant": wait });
  assert.deepEqual(await a.flow.grant({ onWait: () => a.flow.clear() }), { ok: false, reason: "cancelled", error: "" });
  assert.equal(a.sv.of("/app/v1/grant").length, 1, "놓은 뒤에도 계속 두드렸다");
  // (b) 답이 오는 바로 그 사이에 놓았다 — 성공 답이어도 토큰을 돌려주지 않는다
  let b;
  b = await approved({ "/app/v1/grant": () => { b.flow.clear(); return [200, GRANTED]; } });
  const gb = await b.flow.grant({});
  assert.equal(gb.ok, false); assert.equal(gb.reason, "cancelled");
  assert.equal(JSON.stringify(gb).includes(GW_TOKEN), false, "놓은 계정의 토큰을 돌려줬다");
  // (c) 부른 쪽의 세대(o.cancelled) — 앱을 다시 켠 뒤 이어 가기(세션 지정)도 같다
  let dropped = false;
  const c = mk({ "/app/v1/grant": () => { dropped = true; return [200, GRANTED]; } });
  const gc = await c.flow.grant({ session: { name: "lvly_sid", value: "COOKIE" }, workspaceId: WS, cancelled: () => dropped });
  assert.equal(gc.reason, "cancelled"); assert.equal(c.sv.of("/app/v1/grant").length, 1);
  // (d) 놓지 않았으면 기다렸다가 그대로 받는다
  const d = await approved({ "/app/v1/grant": [wait, [200, GRANTED]] });
  assert.equal((await d.flow.grant({ cancelled: () => false })).token, GW_TOKEN);
  assert.equal((await (await approved({ "/app/v1/grant": [wait, [200, GRANTED]] })).flow.grant({ cancelled: () => "yes" })).ok, true, "true 가 아닌 값으로 멈췄다");
});

test("X3 도는 동작 중에 온 재설정 링크는 상태를 바꾸지 않는다 — 도는 동작이 없으면 받는다", async () => {
  let x, got;
  x = mk({ "/app/v1/login": () => { got = x.flow.openReset(RESET); return [401, { ok: false, reason: "credentials", message: "틀림" }]; } });
  await x.flow.run("to-login");
  await x.flow.run("login", { email: "me@x.co", password: PASSWORD });
  assert.deepEqual(got, { ok: false, busy: true, error: "이미 진행 중입니다." });
  assert.equal(x.flow.view().hasReset, false, "도는 동작의 상태에 재설정 표가 끼어들었다");
  assert.deepEqual(x.flow.openReset(RESET), { ok: true, screen: "reset" });
  assert.equal(x.flow.view().hasReset, true);
});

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

test("X5 이어 가기 표식 — 계정 세션이 없으면 낡은 것이다(다음 계정이 앞사람의 공간을 이어 가지 않게)", () => {
  const mark = { workspace_id: WS, name: "디자인팀" };
  assert.equal(markIsStale({ mark, accountLoggedIn: false }), true);
  assert.equal(markIsStale({ mark, accountLoggedIn: true }), false, "로그인해 있는 사람의 표식을 버린다 — 이어 가기가 깨진다");
  assert.equal(markIsStale({ mark: null, accountLoggedIn: false }), false);
  assert.equal(markIsStale({ mark: null, accountLoggedIn: true }), false);
});

// ── W. 배선 — 순수 모듈이 실제로 앱에 물려 있나 ──────────────────────────────
//  Electron 은 여기서 못 띄운다. 그래서 «판단은 위의 순수 모듈에 있고, main.mjs · preload · 렌더러는 그것을 부르기만 한다» 를 글로 고정한다.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { IPC } from "./ipc-contract.mjs";
const src = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const MAIN = src("./main.mjs"), PRELOAD = src("../preload/preload.cjs"), APPJS = src("../renderer/app.js"), HTML = src("../renderer/index.html");
/** 함수 하나의 글(선언부터 다음 최상위 선언 전까지). 못 찾으면 던진다 — 빈 글에 doesNotMatch 가 조용히 통과하지 않게. */
function fnBody(name) {
  const at = MAIN.search(new RegExp(`^(async )?function ${name}\\(`, "m"));
  assert.ok(at >= 0, `main.mjs 에 ${name} 이 없다`);
  const rest = MAIN.slice(at + 10);
  const end = rest.search(/^(async function |function |ipcMain\.|\/\/ ── )/m);
  const body = MAIN.slice(at, end < 0 ? undefined : at + 10 + end);
  assert.ok(body.length > 40, `${name} 의 글을 못 잘랐다`);
  return body;
}

test("W1 채널 — 계약 · preload · 메인에 같은 이름으로 있고, 메인은 허용 목록의 동작만 흐름에 넘긴다", () => {
  assert.equal(IPC.APP_FIRST, "lively:app-first");
  assert.match(PRELOAD, /APP_FIRST: "lively:app-first"/);
  assert.match(PRELOAD, /appFirst: \(op, args\) => ipcRenderer\.invoke\(IPC\.APP_FIRST, \{ op, args \}\)/);
  const at = MAIN.indexOf("ipcMain.handle(IPC.APP_FIRST");
  assert.ok(at > 0, "메인에 처리기가 없다");
  const h = MAIN.slice(at, MAIN.indexOf("ipcMain.handle(IPC.LOGIN_START"));
  const guard = h.indexOf('if (!AF_OPS.includes(op)) return { ok: false'), pass = h.indexOf("return afRun(op,");
  assert.ok(guard > 0 && pass > guard, "허용 목록을 보기 전에 흐름으로 넘긴다");
  assert.match(h, /if \(op === "retry-prep"\) return afResumePrepare\(\);/);
});

test("W2 렌더러 — 화면 9개가 다 있고, 누르는 것마다 허용 목록의 동작이며, 막힘 화면의 걸음마다 단추 글이 있다", () => {
  const list = /const AF = \[([^\]]+)\];/.exec(APPJS);
  assert.ok(list, "app.js 에 화면 목록이 없다");
  assert.deepEqual(list[1].split(",").map((x) => x.trim().replace(/"/g, "")), AF_SCREENS, "렌더러와 메인의 화면 목록이 다르다");
  for (const scr of AF_SCREENS) assert.ok(HTML.includes(`id="scr-${scr}"`), `index.html 에 scr-${scr} 가 없다`);
  assert.match(APPJS, /if \(v === "wait" \|\| v === "setup" \|\| AF\.includes\(v\)\) return v;/, "메인이 고른 화면을 렌더러가 안 따른다");
  const ops = [...APPJS.matchAll(/afCall\("([a-z-]+)"/g)].map((m) => m[1]);
  assert.ok(ops.length >= 15, `배선된 동작이 ${ops.length}개뿐이다`);
  for (const op of ops) assert.ok(op === "retry-prep" || AF_OPS.includes(op), `렌더러가 모르는 동작을 보낸다: ${op}`);
  for (const must of ["invite", "continue", "signup", "login", "forgot", "reset", "approve", "decline", "switch-account", "pick", "refresh", "to-login", "to-forgot", "back", "retry-prep"])
    assert.ok(ops.includes(must), `${must} 를 보내는 단추가 없다`);
  // 렌더러가 집는 id 는 전부 index.html 에 있다(없으면 그 자리에서 던져 화면 전체가 선다)
  const ids = new Set([...APPJS.matchAll(/\$\("([a-z0-9-]+)"\)/g)].map((m) => m[1]));
  const has = new Set([...HTML.matchAll(/id="([a-z0-9-]+)"/g)].map((m) => m[1]));
  assert.ok(ids.size > 100);
  for (const id of ids) assert.ok(has.has(id), `app.js 가 집는 #${id} 가 index.html 에 없다`);
  // 막힘 화면
  const labels = /const ACTION_LABEL = \{([^}]+)\}/.exec(APPJS);
  assert.ok(labels);
  const named = [...labels[1].matchAll(/"?([a-z-]+)"?:\s*"/g)].map((m) => m[1]);
  for (const reason of ["unknown", "used", "expired", "revoked", "declined", "already", "closed", "mismatch", "session", "stale", "other"])
    for (const a of blockFor(reason).actions) assert.ok(named.includes(a), `막힘(${reason})의 걸음 ${a} 에 단추 글이 없다`);
  for (const n of named) assert.ok(AF_OPS.includes(n), `단추 글만 있고 동작이 없다: ${n}`);
  // 비밀번호는 type=password 칸에서만 읽고, 화면을 떠나면 비운다
  for (const id of ["signup-pw", "signup-pw2", "login-pw", "reset-pw", "reset-pw2"]) assert.match(HTML, new RegExp(`<input[^>]*id="${id}"[^>]*type="password"|<input[^>]*type="password"[^>]*id="${id}"`), id);
  assert.match(APPJS, /if \(entered\) for \(const el of document\.querySelectorAll\('input\[type="password"\]'\)\) el\.value = "";/);
  assert.doesNotMatch(APPJS, /console\.(log|info|debug)\([^)]*(password|args)/, "입력값을 콘솔에 적는다");
});

test("W3 ★ [이미 계정이 있습니다] — 앱 안 로그인을 먼저 타고, 앱 창구를 모르는 옛 서버일 때만 브라우저 로그인으로 넘어간다", () => {
  const body = fnBody("loginStart");
  const af = body.indexOf('const af = await afRun("to-login");'), back = body.indexOf("if (!af.unsupported) return af;"), device = body.indexOf("deviceStart(");
  assert.ok(af > 0 && back > af, "앱 안 로그인을 타지 않는다");
  assert.ok(device > back, "브라우저 로그인이 앱 안 로그인보다 먼저다");
  const run = fnBody("afRun");
  assert.match(run, /return \{ ok: false, unsupported: true, error: r\.error \|\| null \};/);
  assert.match(run, /if \(r\.approved\) void afAfterApprove\(\);/, "승인 뒤 걸음이 안 물려 있다");
  assert.match(run, /if \(running \|\| loginAbort \|\| afPreparing \|\| afApproving\) return \{ ok: false/, "설치 · 로그인 · 승인 뒤처리 중에도 흐름이 돈다");
});

test("W4 ★ 앱 세션 — 승인 뒤 걸음에서만 이 앱의 쿠키로 심고(httpOnly), 화면으로는 view() 만 간다", () => {
  assert.equal(MAIN.split("cookies.set(").length - 1, 1, "쿠키를 심는 자리가 하나가 아니다");
  const plant = fnBody("afPlantSession");
  assert.match(plant, /url: cloud, name: ses\.name, value: ses\.value, path: "\/", httpOnly: true, secure: cloud\.startsWith\("https:"\), sameSite: "lax"/);
  assert.match(plant, /expirationDate: sessionCookieExpiry\(ses\.expiresIn, Date\.now\(\)\),/, "수명 없는 쿠키로 심는다 — 앱을 끄면 사라져 이어 가기가 깨진다");
  assert.equal(MAIN.split("afPlantSession(").length - 1, 3, "세션을 심는 길은 승인 뒤 걸음과 [다시 시도] 둘뿐이다(+ 선언)");
  const after = fnBody("afAfterApprove");
  const set = after.indexOf("await afPlantSession(ses)"), prep = after.indexOf("await afPrepare("), enter = after.indexOf("await openLively()");
  assert.ok(set > 0 && prep > set && enter > set, "세션을 심기 전에 워크스페이스를 연다");
  assert.match(after, /if \(!ses \|\| !ws\) return;/);
  // 세션 값은 그 함수와 «다시 켰을 때 이어 가기» 밖으로 나가지 않는다
  for (const name of ["afShow", "afRun", "afPrepare", "resumeAppFirst", "routeDeepLink", "setupPayload", "writeAppFirstMark"]) {
    const b = fnBody(name);
    assert.doesNotMatch(b, /ses\.value|\.session\(\)\.value|sid\b/, `${name} 이 세션 값을 만진다`);
  }
  assert.doesNotMatch(fnBody("setupPayload"), /token|session\(|ticket|verifier/i, "화면으로 가는 값에 비밀이 실렸다");
  assert.match(fnBody("afShow"), /const af = afFlow \? afFlow\.view\(\) : null;/);
  for (const m of MAIN.matchAll(/\baf: ([^,}\n]+)/g)) assert.match(m[1].trim(), /^(af|null|flow\.view\(\)|afFlow \? afFlow\.view\(\) : null)$/, `화면으로 가는 af 가 view() 가 아니다: ${m[1]}`);
  // 이어 가기 표식에는 워크스페이스 id · 이름 · 시각만
  assert.match(fnBody("writeAppFirstMark"), /JSON\.stringify\(\{ workspace_id: ws\.id, name: ws\.name \|\| "", at: new Date\(\)\.toISOString\(\) \}\)/);
});

test("W5 앱 주소 — 설치본만 등록하고, 받은 주소는 읽기 모듈을 거쳐 화면만 고른다(주소가 승인하지 못한다)", () => {
  assert.match(MAIN, /try \{ if \(app\.isPackaged\) app\.setAsDefaultProtocolClient\(DEEP_LINK_SCHEME\); \} catch/);
  assert.match(MAIN, /app\.on\("open-url", \(e, url\) => \{ e\.preventDefault\(\); const link = parseDeepLink\(url\); if \(link\) void routeDeepLink\(link\); \}\);/);
  assert.match(MAIN, /app\.on\("second-instance", \(_e, argv\) => \{ const link = deepLinkFromArgv\(argv\); if \(link\) void routeDeepLink\(link\); else showMain\(\); \}\)/);
  assert.match(MAIN, /const link = pendingLink \|\| deepLinkFromArgv\(process\.argv\); pendingLink = null; if \(link\) void routeDeepLink\(link\);/, "앱을 띄운 주소(첫 실행 인자)를 안 본다");
  const route = fnBody("routeDeepLink");
  assert.match(route, /if \(!started\) \{ pendingLink = link; return; \}/, "앱이 다 뜨기 전에 온 주소를 버린다");
  assert.match(route, /await afRun\("invite", \{ invite: link\.code \}\)/);
  assert.match(route, /const r = flow\.openReset\(link\.token\);\s*\n\s*if \(!r\.busy\) afShow\(r\);/);
  assert.doesNotMatch(route, /"approve"|afAfterApprove|cookies\.|afPrepare/, "주소 하나로 승인 · 세션까지 간다");
  assert.match(route, /if \(setupView\.screen === "running"\) return;/, "설치 중에 화면을 바꾼다");
  const pkg = JSON.parse(src("../package.json"));
  assert.ok(Array.isArray(pkg.build.protocols) && pkg.build.protocols.some((p) => Array.isArray(p.schemes) && p.schemes.includes(DEEP_LINK_SCHEME)), "설치본이 lively:// 를 등록하지 않는다");
});

test("W6 계정 서버가 만드는 주소 꼴(appLink)을 그대로 읽는다 — 두 곳이 갈리면 «앱에서 열기» 가 조용히 아무 일도 안 한다", () => {
  // lvly-cloud control/src/appgate.ts appLink 와 같은 식이다
  const appLink = (kind, value) => kind === "invite" ? `lively://invite/${encodeURIComponent(String(value ?? ""))}`
    : kind === "reset" ? `lively://reset?t=${encodeURIComponent(String(value ?? ""))}`
    : value ? `lively://open?ws=${encodeURIComponent(value)}` : "lively://open";
  assert.deepEqual(parseDeepLink(appLink("invite", CODE)), { kind: "invite", code: CODE });
  assert.deepEqual(parseDeepLink(appLink("reset", RESET)), { kind: "reset", token: RESET });
  assert.deepEqual(parseDeepLink(appLink("open", WS)), { kind: "open", ws: WS });
  assert.deepEqual(parseDeepLink(appLink("open")), { kind: "open", ws: null });
  assert.equal(parseDeepLink(appLink("invite", "")), null);
  assert.equal(parseDeepLink(appLink("reset", "")), null);
});

test("W7 다시 켰을 때 · 계정을 바꿀 때 — 이어 가기를 묻고, 놓을 것은 다 놓는다", () => {
  assert.match(MAIN, /ipcMain\.handle\(IPC\.GET_STATE, async \(\) => \{ const st = await refreshState\(\); resumeFromWebOnly\(\); resumeAppFirst\(\);/);
  const resume = fnBody("resumeAppFirst");
  assert.match(resume, /resumePlan\(\{ mark, accountLoggedIn: !!state\.accountLoggedIn, ready: !!state\.ready, webOnly: !!state\.webOnly, hasLogin: !!login, screen: setupView\.screen \}\)/);
  assert.match(resume, /if \(afPreparing \|\| afApproving\) return;/);
  assert.match(resume, /if \(!afWorkspace && markIsStale\(\{ mark, accountLoggedIn: !!state\.accountLoggedIn \}\)\) \{ forgetAppFirstMark\(\); return; \}/, "낡은 표식을 안 버린다");
  assert.ok(resume.indexOf("markIsStale(") < resume.indexOf("resumePlan("), "낡은 표식으로 먼저 이어 간다");
  const reset = MAIN.slice(MAIN.indexOf("ipcMain.handle(IPC.LOGIN_RESET"), MAIN.indexOf("ipcMain.handle(IPC.LOGIN_RESET") + 900);
  assert.match(reset, /afDrop\(\); void dropAccountSession\(\)/, "«다른 계정» 을 골라도 앞 계정이 남는다");
  assert.match(fnBody("afDrop"), /afEpoch\+\+; afFlow\?\.clear\(\); afWorkspace = null; forgetAppFirstMark\(\);/, "놓을 것을 다 놓지 않는다(세대 · 흐름 · 승인한 워크스페이스 · 표식)");
  // 준비에서 세션이 죽었으면 쿠키 · 표식을 지우고 처음으로
  const prep = fnBody("afPrepare");
  assert.match(prep, /if \(g\.reason === "session"\) \{[^}]*afDrop\(\); await dropAccountSession\(\);/);
  assert.match(prep, /login = \{ cloud: true, gateway: g\.gateway, token: g\.token,/);
  assert.match(prep, /setView\(\{ screen: "setup", error: null, rows: null, af: null, prep: null \}\);/, "토큰을 받고도 «이 컴퓨터 설정» 으로 안 간다");
  // 설정을 마치면(또는 건너뛰면) 승인한 워크스페이스로 들어간다
  assert.match(fnBody("showApp"), /if \(afWorkspace && !entering && \(state\.ready \|\| state\.webOnly\)\) \{ void openLively\(\); return \{ ok: true \}; \}/,
    "설정 도중의 [열기] 가 마법사를 두고 가거나, 다른 워크스페이스로 가는 입장을 가로챈다");
  assert.match(fnBody("openLively"), /afOpening = enterWorkspaceInApp\(ws\.id\)/);
});

test("W8 ★ 기다리는 사이 계정을 놓으면 앞 계정을 되살리지 않는다 — 세대 · 승인 직후 잠금 · 입장 중 가로채기 금지 · [다시 시도]", () => {
  const GONE = "if (epoch !== afEpoch) return { ok: false };";
  // 준비 — 토큰을 받은 뒤 · 로그인을 쥐기 전에 세대를 본다(사람 정보를 읽은 뒤에도)
  const prep = fnBody("afPrepare");
  const grant = prep.indexOf("await flow.grant("), check = prep.indexOf(GONE), prof = prep.indexOf("await fetchProfile("), hold = prep.indexOf("login = { cloud: true");
  assert.ok(grant > 0 && check > grant && prof > check && hold > prof, "토큰을 받고 세대를 안 본다 — 놓은 계정으로 «이 컴퓨터 설정» 에 간다");
  const check2 = prep.indexOf(GONE, prof);
  assert.ok(check2 > prof && check2 < hold, "사람 정보를 읽는 사이 놓은 계정을 되살린다");
  assert.match(prep, /cancelled: \(\) => epoch !== afEpoch/, "놓은 뒤에도 토큰 창구를 계속 두드린다");
  // 다시 켜서 이어 가려던 공간이 지금 계정 것이 아니면 — 막다른 실패 화면이 아니라 처음으로
  assert.match(prep, /if \(o\.resumed && g\.reason === "workspace"\) \{[^}]*forgetAppFirstMark\(\); afWorkspace = null; flow\.clear\(\);\s*\n\s*setView\(\{ screen: "start"/);
  // 웹의 로그아웃도 세대를 올린다
  const at = MAIN.indexOf("ipcMain.handle(IPC_WEB.LOGOUT");
  assert.match(MAIN.slice(at, at + 1400), /\n  afDrop\(\);/, "로그아웃이 세대를 안 올린다");
  // 승인 직후 — 잠그고 · 워크스페이스를 먼저 잡고 · 심은 뒤 세대가 바뀌었으면 심은 것도 지운다
  const after = fnBody("afAfterApprove");
  let last = -1;
  for (const n of ["afApproving = true;", "afWorkspace = { id: ws.id, name: ws.name };", "await afPlantSession(ses)", "if (epoch !== afEpoch) { await dropAccountSession(); return; }", "await refreshState();", "writeAppFirstMark(ws);", "} finally { afApproving = false; }", "await afPrepare({});"]) {
    const i = after.indexOf(n);
    assert.ok(i > last, `승인 뒤 걸음의 순서가 어긋났다: ${n}`);
    last = i;
  }
  // 놓는 사이에 끝난 동작은 화면을 바꾸지 않는다
  const run = fnBody("afRun");
  const cancelled = run.indexOf("if (r.cancelled) return { ok: false, error: null };");
  assert.ok(cancelled > 0 && cancelled < run.indexOf("afShow(r);") && cancelled < run.indexOf("if (r.approved)"), "놓은 계정의 결과로 화면을 바꾼다");
  // 입장이 도는 동안에는 showApp 이 가로채지 않는다
  assert.match(MAIN, /async function enterWorkspaceInApp\(workspaceId, hash = null\) \{\n  entering\+\+;\n  try \{ return await enterWorkspaceNow\(workspaceId, hash\); \} finally \{ entering--; \}\n\}/);
  // [다시 시도] — 방금 승인한 실행이면 세션을 다시 심고 나서 연다
  const retry = fnBody("afResumePrepare");
  const again = retry.indexOf("await afPlantSession(fresh)"), open = retry.indexOf("await openLively()"), resume = retry.indexOf("resumed: true");
  assert.ok(again > 0 && open > again && resume > open, "[다시 시도] 가 세션을 다시 심지 않는다 — 승인 직후 쿠키를 못 심으면 나갈 길이 없다");
  assert.match(retry, /if \(afPreparing \|\| afApproving\) return \{ ok: false/);
  // 앱 주소 — 방금 승인한 그 워크스페이스면 «열기» 와 같은 길로
  assert.match(fnBody("routeDeepLink"), /if \(afWorkspace && afWorkspace\.id === link\.ws && \(state\.ready \|\| state\.webOnly\)\) \{ await openLively\(\); return; \}/);
});
