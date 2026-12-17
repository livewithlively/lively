// #6535 이 PC 의 라이블리 도구(CLI) 로그인은 앱의 로그인을 따른다 — cli-login.mjs(판정 · 순서) · computer-bridge.mjs(화면 칸 · 글) · main.mjs 배선.
//  실행: node --test desktop/main/cli-login.test.mjs   (scripts/run-tests.mjs 가 desktop/**/*.test.mjs 를 모은다)
//
//  재현 상태(상민 2026-12-17 윈도우 PC): 로그아웃 뒤 새 계정으로 다른 워크스페이스에 들어왔다 — ~/.lively 에 gateway-url(옛 워크스페이스)만
//   있고 token · node-agent.env · workspace-links 가 없다. 화면은 «라이블리 도구를 업데이트해 주세요» → [업데이트] →
//   «로그인이 필요합니다 — 먼저 `lively login` 을 실행하세요.»
//
//  단언은 부작용으로 한다 — 받기(grant) · 저장(save) 호출 수와 받은 값, 화면에 실리는 칸. 사람에게 보이는 글은 «터미널 명령이 없다» 와
//   «어느 표의 글인가» 로만 본다(문구 한 글자를 다듬어도 깨지지 않게 — 표의 값과 견준다).
//
//  엣지 표(사양: 이 파일의 행 번호):
//   A. 살아 있는 연결(pcLinkLive)
//    A1 ★ 토큰 · 노드 · 여러 곳 목록 모두 없음(gateway-url 한 줄만 — 재현 상태) → 아니다
//    A2 토큰(거부 안 됨) · 노드 · 여러 곳 목록 가운데 하나 → 그렇다       A3 거부된 토큰뿐 → 아니다
//    A4 새로 들인 값이 빔(인자 없음 · null) · 참 비슷한 값("yes" · 1) → 아니다
//   B. 로그인 계획(cliLoginPlan)
//    B1 명령어 없음 → none(cli)        B2 토큰 있고 거부 안 됨 → none(logged-in)(다른 조건과 무관)
//    B3 여러 곳 목록 → none(links)     B4 회사 서버 토큰 판 → none(token-mode)
//    B5 대상 오류 · 없음 · 주소 빔 · 주소 못 읽음 · 워크스페이스 번호 없음 · 모르는 방식 → unknown
//    B6 ★ 노드 없음 · gateway-url 이 옛 워크스페이스(재현 상태) → login fresh(지금 워크스페이스)
//    B7 노드 없음 · gateway-url 없음 → login fresh        B8 거부된 토큰 · 노드 없음 → login fresh
//    B9 노드가 지금 워크스페이스(같은 출처 — 끝 빗금 · 대문자 · /ui 차이) → login restore(fresh=false)
//    B10 노드가 다른 워크스페이스 · 포트만 다름 · 프로토콜만 다름 → elsewhere(그 주소)
//    B11 노드가 있는데 gateway-url 없음 · 공백 · 못 읽음 → elsewhere(null)
//    B12 login 의 주소는 대상의 주소 그대로(앱의 대상 비교는 글자 그대로다 — sameLoginTarget)
//   C. 순서(runCliLoginSync) — 받기 · 저장 호출 수
//    C1 none · unknown · 계획 없음 → ok · 아무것도 안 부른다          C2 elsewhere → 그 까닭 · 안 부른다
//    C3 ★ 확인 없음 → 할 일(notLinked) · 안 부른다                     C4 fresh + 확인 → 받기 1 · 저장 1(받은 토큰 그대로)
//    C5 ★ 되살리기(restore)도 확인 없으면 안 부른다(노드 주인 ≠ 앱의 사람일 수 있다 — 격리 리뷰) · 확인 있으면 한다
//    C6 처음부터 다른 워크스페이스 → 안 부른다
//    C12 [점검] 이 말할 것(cliLoginNote) — fresh · restore · elsewhere 마다 그 글, 그 밖은 없음
//    C13 확인 창에 적을 주소(cliLoginTo) — 로그인 계획일 때만 그 호스트(포트 포함)
//    C7 받는 사이 옮겼다 → 받기 1 · 저장 0                              C8 받기 실패 → 그 사유 · 저장 0 / 토큰 없는 답 → 실패
//    C9 저장 실패 → 그 사유(없으면 기본 글)                              C10 진행 글에 토큰이 없다 · 진행 알림이 던져도 이어 간다
//    C11 still 이 던지면 «옮겼다» 로 친다(걸지 않는다)
//   D. 화면 칸(computerLinkView)
//    D1 ★ 연결 없음 · 옛 주소 · 계정 판 → 주소도 workspaceLink 도 싣지 않는다      D2 연결 없음 · 같은 곳 → 그곳 주소 · workspaceLink 없음
//    D3 연결 있음 · 다른 곳 → available(종전 그대로) · canLink 는 caps 로      D4 연결 있음 · 같은 곳 → connected
//    D5 여러 곳 목록만(주소 없음) → available · multiple                       D6 토큰 판(account 거짓) → workspaceLink · canLink · multiple 없음
//    D7 새로 들인 값이 빔 — caps 없음 → canLink 거짓
//   E. 글(appWords — computer-bridge 의 redact 를 거치는 모든 글)
//    E1 `lively login` 없는 글(여러 줄) → 그대로          E2 로그인 없음 두 꼴 → notSignedIn
//    E3 토큰 · 접속 열쇠 거부 → expired                     E4 게이트웨이 주소 없음 → notLinked
//    E5 점검의 고치는 법 줄 → 들여쓰기 그대로 · fix        E6 여러 줄 가운데 그 줄만 · 대소문자 무관 · 빈 값
//    E7 ★ kitUpdateReport(재현 문구) · progressOfError · setupResultOf 에 터미널 명령이 남지 않는다 · 토큰도 가린다
//    E8 다른 꼴로 `lively login` 을 말하는 줄(시작 안내 · 코드 만료 · 글머리표) · 이웃 줄은 그대로
//   F. 확인 창(kitUpdateConfirmSpec · nodeStartConfirmSpec)
//    F1 loginTo 없음 · 빈 글 · 글 아님 → 종전 글 그대로    F2 loginTo 있음 → 그 주소를 적는다 · 단추 · 기본 [취소] 그대로
//    F3 ★ [켜기] 도 같다 — 로그인할 판이면 그 주소, 아니면 원준 지정 문구 그대로 · 화면이 준 옛 주소(target)는 싣지 않는다
//   H. 배선(main.mjs 소스 계약) — 사양 H 행. [점검] 은 로그인하지 않는다 · 로그인 자리는 확인 창이 있는 둘뿐
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { pcLinkLive, cliLoginPlan, runCliLoginSync, cliLoginNote, cliLoginTo, CLI_LOGIN_TEXT } from "./cli-login.mjs";
import { computerLinkView, appWords, kitUpdateReport, kitUpdateConfirmSpec, nodeStartConfirmSpec, progressOfError, setupResultOf, doctorReport } from "./computer-bridge.mjs";

const NEW_WS = "https://ws-new.example.test";        // 새 계정으로 들어온 워크스페이스(시험값)
const OLD_WS = "https://ws-old.example.test";        // 로그아웃 전에 매였던 곳 — gateway-url 에 남은 한 줄
const WS_ID = "3f0c6a9e-1b2d-4c5e-8f70-9a1b2c3d4e5f";
const ACCOUNT_TARGET = { mode: "account", gateway: NEW_WS, workspaceId: WS_ID };
const TOK = ["lv", "_", "Abcdefghijklmnop0123456789"].join("");   // 토큰 꼴(시험값 — 조각으로 이어 시크릿 스캔 오인을 피한다)
//  재현 상태의 사실 — 명령어는 있고, 토큰 · 노드 · 여러 곳 목록이 없고, gateway-url 은 옛 워크스페이스.
const STALE = { target: ACCOUNT_TARGET, cliFound: true, token: false, tokenRejected: false, boundGateway: OLD_WS, nodeAgent: false, linksIndex: false };
const TERMINAL = /lively\s+login/i;

// ── A. 살아 있는 연결 ──────────────────────────────────────────────────────
test("A1 ★ gateway-url 한 줄만 남은 PC(로그아웃 뒤)는 연결이 아니다", () => {
  assert.equal(pcLinkLive({ token: false, tokenRejected: false, nodeAgent: false, linksIndex: false }), false);
});
test("A2 토큰(거부 안 됨) · 노드 · 여러 곳 목록 가운데 하나면 연결이다", () => {
  assert.equal(pcLinkLive({ token: true, tokenRejected: false, nodeAgent: false, linksIndex: false }), true);
  assert.equal(pcLinkLive({ token: false, nodeAgent: true, linksIndex: false }), true);
  assert.equal(pcLinkLive({ token: false, nodeAgent: false, linksIndex: true }), true);
  assert.equal(pcLinkLive({ token: true, tokenRejected: true, nodeAgent: true }), true, "거부된 토큰이어도 노드가 있으면 연결이다");
});
test("A3 거부된 토큰뿐이면 연결이 아니다", () => {
  assert.equal(pcLinkLive({ token: true, tokenRejected: true, nodeAgent: false, linksIndex: false }), false);
});
test("A4 새로 들인 값이 비었거나 참 비슷한 값이면 «없다» 로 읽는다", () => {
  assert.equal(pcLinkLive(), false);
  assert.equal(pcLinkLive(null), false);
  assert.equal(pcLinkLive({}), false);
  assert.equal(pcLinkLive({ token: "yes", nodeAgent: 1, linksIndex: "true" }), false);
});

// ── B. 로그인 계획 ────────────────────────────────────────────────────────
test("B1 명령어가 없으면 맞추지 않는다(설치가 먼저다)", () => {
  assert.deepEqual(cliLoginPlan({ ...STALE, cliFound: false }), { do: "none", why: "cli" });
  assert.deepEqual(cliLoginPlan({ ...STALE, cliFound: undefined }), { do: "none", why: "cli" });
});
test("B2 CLI 가 로그인돼 있으면(거부 안 됨) 다른 조건과 무관하게 건드리지 않는다", () => {
  for (const f of [STALE, { ...STALE, nodeAgent: true }, { ...STALE, linksIndex: true }, { ...STALE, target: { error: "x" } }]) {
    assert.deepEqual(cliLoginPlan({ ...f, token: true, tokenRejected: false }), { do: "none", why: "logged-in" });
  }
});
test("B3 여러 곳 연결 목록이 있는 PC 는 건드리지 않는다(#6299 [이 PC를 여기에도 연결] 의 일)", () => {
  assert.deepEqual(cliLoginPlan({ ...STALE, linksIndex: true }), { do: "none", why: "links" });
});
test("B4 회사 서버에 직접 로그인한 판은 건드리지 않는다(그 토큰이 곧 앱의 로그인)", () => {
  assert.deepEqual(cliLoginPlan({ ...STALE, target: { mode: "token", gateway: OLD_WS } }), { do: "none", why: "token-mode" });
});
test("B5 어느 워크스페이스에 맞출지 모르면 하지 않는다", () => {
  const cases = [
    { error: "워크스페이스를 먼저 연 뒤에 설정하세요." }, null, undefined, "주소",
    { mode: "account", gateway: "", workspaceId: WS_ID }, { mode: "account", gateway: "주소 아님", workspaceId: WS_ID },
    { mode: "account", gateway: NEW_WS }, { mode: "account", gateway: NEW_WS, workspaceId: "" }, { mode: "other", gateway: NEW_WS, workspaceId: WS_ID },
  ];
  for (const target of cases) assert.deepEqual(cliLoginPlan({ ...STALE, target }), { do: "unknown" }, JSON.stringify(target));
});
test("B6 ★ 재현 상태 — 옛 주소 한 줄만 남았으면 지금 워크스페이스로 새로 잇는다", () => {
  assert.deepEqual(cliLoginPlan(STALE), { do: "login", gateway: NEW_WS, workspaceId: WS_ID, fresh: true });
});
test("B7 · B8 gateway-url 이 없어도 · 남은 토큰이 거부됐어도 노드가 없으면 새로 잇는다", () => {
  assert.deepEqual(cliLoginPlan({ ...STALE, boundGateway: null }), { do: "login", gateway: NEW_WS, workspaceId: WS_ID, fresh: true });
  assert.deepEqual(cliLoginPlan({ ...STALE, token: true, tokenRejected: true }), { do: "login", gateway: NEW_WS, workspaceId: WS_ID, fresh: true });
});
test("B9 노드가 지금 워크스페이스에 매였는데 로그인만 빠졌으면 되살린다 — 같은 출처면 모양이 달라도 같은 곳", () => {
  for (const bound of [NEW_WS, `${NEW_WS}/`, NEW_WS.toUpperCase().replace("HTTPS", "https"), `${NEW_WS}/ui`]) {
    assert.deepEqual(cliLoginPlan({ ...STALE, nodeAgent: true, boundGateway: bound }), { do: "login", gateway: NEW_WS, workspaceId: WS_ID, fresh: false }, bound);
  }
});
test("B10 노드가 다른 워크스페이스에 매였으면 건드리지 않는다 — 포트 · 프로토콜만 달라도 다른 곳", () => {
  assert.deepEqual(cliLoginPlan({ ...STALE, nodeAgent: true }), { do: "elsewhere", gateway: OLD_WS });
  assert.deepEqual(cliLoginPlan({ ...STALE, nodeAgent: true, boundGateway: `${NEW_WS}:8443` }), { do: "elsewhere", gateway: `${NEW_WS}:8443` });
  assert.deepEqual(cliLoginPlan({ ...STALE, nodeAgent: true, boundGateway: NEW_WS.replace("https", "http") }), { do: "elsewhere", gateway: NEW_WS.replace("https", "http") });
});
test("B11 노드가 있는데 매인 주소를 모르면 «다른 곳» 으로 본다(모르는 곳에 로그인하지 않는다)", () => {
  for (const boundGateway of [null, undefined, "", "   ", "주소 아님"]) {
    assert.deepEqual(cliLoginPlan({ ...STALE, nodeAgent: true, boundGateway }), { do: "elsewhere", gateway: null }, String(boundGateway));
  }
});
test("B12 login 의 주소는 대상의 주소 그대로다 — 앱이 «아직 그 워크스페이스인가» 를 글자 그대로 견준다", () => {
  const raw = `${NEW_WS}/`;
  assert.equal(cliLoginPlan({ ...STALE, target: { ...ACCOUNT_TARGET, gateway: raw } }).gateway, raw);
});

// ── C. 순서 — 받기 · 저장 ─────────────────────────────────────────────────
function rig(over = {}) {
  const log = [];
  const d = {
    still: over.still || (() => true),
    grant: over.grant || (async (target) => { log.push(["grant", target]); return { ok: true, gateway: target.gateway, token: TOK, workspace: "새 워크스페이스" }; }),
    save: over.save || (async (login) => { log.push(["save", login]); return { ok: true }; }),
    progress: over.progress || ((text) => { log.push(["progress", text]); }),
  };
  return { d, log, n: (k) => log.filter((e) => e[0] === k).length };
}
const LOGIN_FRESH = { do: "login", gateway: NEW_WS, workspaceId: WS_ID, fresh: true };
const LOGIN_RESTORE = { ...LOGIN_FRESH, fresh: false };

test("C1 맞출 것이 없거나 모르면 아무것도 부르지 않고 ok", async () => {
  for (const plan of [{ do: "none", why: "logged-in" }, { do: "unknown" }, null, undefined, {}]) {
    const r = rig();
    assert.deepEqual(await runCliLoginSync(plan, { consent: true }, r.d), { ok: true, did: false }, JSON.stringify(plan));
    assert.deepEqual([r.n("grant"), r.n("save")], [0, 0]);
  }
});
test("C2 노드가 다른 곳에 매였으면 건드리지 않고 그 까닭을 말한다", async () => {
  const r = rig();
  assert.deepEqual(await runCliLoginSync({ do: "elsewhere", gateway: OLD_WS }, { consent: true }, r.d), { ok: false, error: CLI_LOGIN_TEXT.elsewhere });
  assert.deepEqual([r.n("grant"), r.n("save")], [0, 0]);
});
test("C3 ★ 로그인은 주소를 적은 확인 창을 받은 동작에서만 — 확인이 없으면 받지도 저장하지도 않고 할 일을 말한다", async () => {
  for (const o of [{ consent: false }, {}, { consent: "yes" }, undefined]) {
    const r = rig();
    assert.deepEqual(await runCliLoginSync(LOGIN_FRESH, o, r.d), { ok: false, error: CLI_LOGIN_TEXT.notLinked }, JSON.stringify(o));
    assert.deepEqual([r.n("grant"), r.n("save")], [0, 0], "확인 없이 새 워크스페이스의 토큰을 받았다");
  }
  //  fresh 칸이 빠진 계획도 확인을 요구한다(모르면 묻는다).
  const r = rig();
  const { fresh: _f, ...noFresh } = LOGIN_FRESH;
  assert.equal((await runCliLoginSync(noFresh, { consent: false }, r.d)).ok, false);
  assert.equal(r.n("grant"), 0);
});
test("C4 확인을 받았으면 한 번 받고 한 번 저장한다 — 받은 토큰 · 주소 · 이름 그대로", async () => {
  const r = rig();
  assert.deepEqual(await runCliLoginSync(LOGIN_FRESH, { consent: true }, r.d), { ok: true, did: true });
  assert.deepEqual(r.log.filter((e) => e[0] !== "progress"), [
    ["grant", { mode: "account", gateway: NEW_WS, workspaceId: WS_ID }],
    ["save", { gateway: NEW_WS, token: TOK, workspace: "새 워크스페이스" }],
  ]);
});
test("C5 ★ 되살리기도 확인을 받아야 한다 — 노드를 등록한 사람과 지금 앱의 사람이 다를 수 있다(격리 리뷰)", async () => {
  const no = rig();
  assert.deepEqual(await runCliLoginSync(LOGIN_RESTORE, { consent: false }, no.d), { ok: false, error: CLI_LOGIN_TEXT.restore });
  assert.deepEqual([no.n("grant"), no.n("save")], [0, 0], "확인 없이 빠진 로그인을 지금 앱의 사람으로 채웠다");
  const yes = rig();
  assert.deepEqual(await runCliLoginSync(LOGIN_RESTORE, { consent: true }, yes.d), { ok: true, did: true });
  assert.deepEqual([yes.n("grant"), yes.n("save")], [1, 1]);
});
test("C12 [점검] 이 맞추지 않고 말할 것(cliLoginNote) — 새로 잇기 · 되살리기 · 다른 곳 · 그 밖은 없음", () => {
  assert.equal(cliLoginNote(LOGIN_FRESH), CLI_LOGIN_TEXT.notLinked);
  assert.equal(cliLoginNote(LOGIN_RESTORE), CLI_LOGIN_TEXT.restore);
  assert.equal(cliLoginNote({ do: "elsewhere", gateway: OLD_WS }), CLI_LOGIN_TEXT.elsewhere);
  for (const p of [{ do: "none", why: "logged-in" }, { do: "unknown" }, null, undefined, "login"]) assert.equal(cliLoginNote(p), null, JSON.stringify(p));
});
test("C13 확인 창에 적을 주소(cliLoginTo) — 로그인할 계획일 때만 그 호스트(포트 포함) · 그 밖은 없음", () => {
  assert.equal(cliLoginTo(LOGIN_FRESH), "ws-new.example.test");
  assert.equal(cliLoginTo(LOGIN_RESTORE), "ws-new.example.test");
  assert.equal(cliLoginTo({ ...LOGIN_FRESH, gateway: "https://ws-new.example.test:8443/" }), "ws-new.example.test:8443");
  for (const p of [{ do: "elsewhere", gateway: OLD_WS }, { do: "none" }, { do: "login", gateway: "주소 아님" }, { do: "login" }, null]) {
    assert.equal(cliLoginTo(p), null, JSON.stringify(p));
  }
});
test("C6 · C11 처음부터 다른 워크스페이스를 보고 있거나 판정이 던지면 아무것도 부르지 않는다", async () => {
  for (const still of [() => false, () => { throw new Error("cloudUrl 형식 오류"); }, () => "true"]) {
    const r = rig({ still });
    const out = await runCliLoginSync(LOGIN_FRESH, { consent: true }, r.d);
    assert.equal(out.ok, false); assert.ok(out.error && !TERMINAL.test(out.error));
    assert.deepEqual([r.n("grant"), r.n("save")], [0, 0]);
  }
});
test("C7 토큰을 받는 사이 옮겼으면 저장하지 않는다", async () => {
  let calls = 0;
  const r = rig({ still: () => ++calls === 1 });
  const out = await runCliLoginSync(LOGIN_FRESH, { consent: true }, r.d);
  assert.equal(out.ok, false);
  assert.deepEqual([r.n("grant"), r.n("save")], [1, 0], "옮긴 뒤에 옛 워크스페이스의 로그인을 저장했다");
});
test("C8 받기 실패면 그 사유 · 저장 0 — 토큰 없는 답도 실패다", async () => {
  const bad = rig({ grant: async () => ({ ok: false, error: "그 워크스페이스를 열 수 없습니다." }) });
  assert.deepEqual(await runCliLoginSync(LOGIN_FRESH, { consent: true }, bad.d), { ok: false, error: "그 워크스페이스를 열 수 없습니다." });
  assert.equal(bad.n("save"), 0);
  for (const answer of [{ ok: true, gateway: NEW_WS }, { ok: true, gateway: NEW_WS, token: "" }, null, { ok: false }]) {
    const r = rig({ grant: async () => answer });
    const out = await runCliLoginSync(LOGIN_FRESH, { consent: true }, r.d);
    assert.equal(out.ok, false, JSON.stringify(answer)); assert.ok(out.error);
    assert.equal(r.n("save"), 0, "토큰 없이 저장을 불렀다");
  }
});
test("C9 저장 실패면 그 사유 — 사유가 없으면 기본 글", async () => {
  const withWhy = rig({ save: async () => ({ ok: false, error: "기존 연결이 유지됩니다." }) });
  assert.deepEqual(await runCliLoginSync(LOGIN_FRESH, { consent: true }, withWhy.d), { ok: false, error: "기존 연결이 유지됩니다." });
  for (const ans of [{ ok: false }, null, {}]) {
    const r = rig({ save: async () => ans });
    const out = await runCliLoginSync(LOGIN_FRESH, { consent: true }, r.d);
    assert.equal(out.ok, false); assert.ok(out.error && !TERMINAL.test(out.error));
  }
});
test("C10 진행 글에 토큰이 없다 · 진행 알림이 던져도 이어 간다", async () => {
  const r = rig();
  await runCliLoginSync(LOGIN_FRESH, { consent: true }, r.d);
  const texts = r.log.filter((e) => e[0] === "progress").map((e) => e[1]);
  assert.equal(texts.length, 1);
  assert.ok(!texts.join("\n").includes(TOK), "진행 글에 토큰이 실렸다");
  const throwing = rig({ progress: () => { throw new Error("창이 사라졌다"); } });
  assert.deepEqual(await runCliLoginSync(LOGIN_FRESH, { consent: true }, throwing.d), { ok: true, did: true });
});

// ── D. 화면 칸 ────────────────────────────────────────────────────────────
const VIEW = { live: false, linked: false, present: OLD_WS, gatewayUrl: OLD_WS, links: null, account: true, caps: [] };
test("D1 ★ 연결이 없는 PC 는 옛 주소를 «매인 곳» 으로 싣지 않는다 — workspaceLink 도 없다", () => {
  const v = computerLinkView(VIEW);
  assert.equal(v.gatewayUrl, null);
  assert.ok(!("workspaceLink" in v), "연결이 없는 PC 를 «다른 워크스페이스에 연결된 PC» 로 실었다");
  assert.equal(v.canLink, false); assert.equal(v.multiple, false);
});
test("D2 연결이 없어도 같은 곳이면 그 주소는 싣는다 — workspaceLink 는 없다(연결된 게 아니다)", () => {
  const v = computerLinkView({ ...VIEW, linked: true, present: NEW_WS, gatewayUrl: NEW_WS });
  assert.equal(v.gatewayUrl, NEW_WS);
  assert.ok(!("workspaceLink" in v));
});
test("D3 연결이 있고 다른 곳이면 종전 그대로 available — canLink 는 caps 가 정한다", () => {
  assert.deepEqual(computerLinkView({ ...VIEW, live: true }), { gatewayUrl: OLD_WS, workspaceLink: "available", canLink: false, multiple: false });
  assert.equal(computerLinkView({ ...VIEW, live: true, caps: ["install-multi", "workspace-links"] }).canLink, true);
});
test("D4 연결이 있고 같은 곳이면 connected", () => {
  assert.deepEqual(computerLinkView({ ...VIEW, live: true, linked: true, present: NEW_WS, gatewayUrl: NEW_WS }), { gatewayUrl: NEW_WS, workspaceLink: "connected", canLink: false, multiple: false });
});
test("D5 여러 곳 목록만 있어도(주소 파일 없음) 연결이다 — available · multiple", () => {
  const v = computerLinkView({ ...VIEW, live: true, present: "", gatewayUrl: null, links: [] });
  assert.equal(v.workspaceLink, "available"); assert.equal(v.multiple, true); assert.equal(v.gatewayUrl, null);
});
test("D6 회사 서버 토큰 판이면 연결 칸(workspaceLink · canLink · multiple)을 싣지 않는다", () => {
  assert.deepEqual(computerLinkView({ ...VIEW, live: true, account: false }), { gatewayUrl: OLD_WS });
  assert.deepEqual(computerLinkView({ ...VIEW, account: false }), { gatewayUrl: null });
});
test("D7 새로 들인 값이 빔 — caps 없음 · 글 아닌 주소", () => {
  assert.equal(computerLinkView({ ...VIEW, live: true, caps: undefined }).canLink, false);
  assert.equal(computerLinkView({ ...VIEW, live: true, gatewayUrl: "" }).gatewayUrl, null);
});

// ── E. 글 ──────────────────────────────────────────────────────────────────
test("E1 `lively login` 이 없는 글은 그대로다(여러 줄 · 다른 명령 안내 포함)", () => {
  const s = "✓ CLI\n! PATH — d\n    → lively node --daemon";
  assert.equal(appWords(s), s);
  assert.equal(appWords("키트를 업데이트했습니다."), "키트를 업데이트했습니다.");
});
test("E2 · E3 · E4 로그인 없음 · 거부 · 주소 없음 — 각자 표의 글로", () => {
  assert.equal(appWords("로그인이 필요합니다 — 먼저 `lively login` 을 실행하세요."), CLI_LOGIN_TEXT.notSignedIn);
  assert.equal(appWords("로그인이 필요합니다 — `lively login` 을 먼저 실행하세요."), CLI_LOGIN_TEXT.notSignedIn);
  assert.equal(appWords("토큰이 유효하지 않습니다 — `lively login` 으로 다시 등록하세요."), CLI_LOGIN_TEXT.expired);
  assert.equal(appWords("접속 열쇠가 유효하지 않습니다(만료·해제됨?) — `lively login` 으로 다시 등록하세요."), CLI_LOGIN_TEXT.expired);
  assert.equal(appWords("게이트웨이 주소를 모릅니다 — `lively login --gateway <url>` 로 지정하세요."), CLI_LOGIN_TEXT.notLinked);
});
test("E5 점검의 고치는 법 줄은 들여쓰기를 두고 바뀐다", () => {
  assert.equal(appWords("    → lively login"), `    → ${CLI_LOGIN_TEXT.fix}`);
  assert.equal(appWords("    → lively login --gateway <url>"), `    → ${CLI_LOGIN_TEXT.fix}`);
});
test("E8 다른 꼴로 `lively login` 을 말하는 줄도 터미널 명령 없이 — 시작 안내 · 코드 만료(격리 리뷰)", () => {
  assert.equal(appWords("로그인돼 있지 않습니다 — `lively login --cloud` 로 시작하세요."), CLI_LOGIN_TEXT.notSignedIn);
  assert.equal(appWords("코드가 만료됐습니다 — `lively login` 을 다시 실행하세요."), CLI_LOGIN_TEXT.expired);
  assert.equal(appWords("  · 비대화형 환경입니다 — `lively login --token <토큰>` 또는 LIVELY_TOKEN 환경변수를 쓰세요."), `  ${CLI_LOGIN_TEXT.notSignedIn}`,
    "들여쓰기는 두고 그 줄(글머리표 포함)은 앱의 말로 바뀐다");
  //  `lively login` 이 없는 이웃 줄(«기존 연결이 유지됩니다…»)은 건드리지 않는다.
  const keep = "기존 연결이 유지됩니다. 데스크톱 앱에서 내 컴퓨터를 열고 이 PC를 추가로 연결해 주세요.";
  assert.equal(appWords(`${keep}\n→ lively login`), `${keep}\n→ ${CLI_LOGIN_TEXT.fix}`);
});
test("E6 여러 줄이면 그 줄만 · 대소문자 무관 · 빈 값", () => {
  assert.equal(appWords("첫 줄\n로그인이 필요합니다 — 먼저 `lively login` 을 실행하세요.\n끝 줄"), `첫 줄\n${CLI_LOGIN_TEXT.notSignedIn}\n끝 줄`);
  assert.equal(appWords("Run `Lively Login` first"), CLI_LOGIN_TEXT.notSignedIn);
  assert.equal(appWords(""), ""); assert.equal(appWords(null), ""); assert.equal(appWords(undefined), "");
  for (const v of Object.values(CLI_LOGIN_TEXT)) assert.ok(!TERMINAL.test(v), `표의 글이 터미널 명령을 시킨다: ${v}`);
});
test("E7 ★ 재현 문구 — 업데이트 결과 · 실패 진행 줄 · 설정 결과 · 점검에 터미널 명령이 남지 않고 토큰은 가린다", () => {
  const SEEN = "로그인이 필요합니다 — 먼저 `lively login` 을 실행하세요.";   // 스크린샷의 그 글
  assert.deepEqual(kitUpdateReport({ ok: false, error: SEEN }, "c61138eed188"), { ok: false, text: CLI_LOGIN_TEXT.notSignedIn });
  assert.equal(progressOfError(SEEN).text, CLI_LOGIN_TEXT.notSignedIn);
  const setup = setupResultOf([{ label: "라이블리 명령어 확인 · 로그인 저장", status: "fail", reason: `${SEEN} ${TOK}` }]);
  assert.ok(!TERMINAL.test(setup.error) && !setup.error.includes(TOK), setup.error);
  const doc = doctorReport({ ok: true, result: { checks: [{ name: "토큰", pass: false, detail: "없음", fix: "lively login" }, { name: "토큰 유효", pass: false, detail: "미인증", fix: "lively login" }] } });
  assert.ok(!TERMINAL.test(doc.text), doc.text);
  assert.equal(doc.text.split("\n").length, 4, "점검 줄 수가 바뀌었다");
});

// ── F. 업데이트 확인 창 ─────────────────────────────────────────────────────
test("F1 새로 잇는 로그인이 없으면 종전 글 그대로", () => {
  const base = kitUpdateConfirmSpec({ kitVersion: "1.2.3" });
  for (const loginTo of [null, undefined, "", 42, {}]) assert.deepEqual(kitUpdateConfirmSpec({ kitVersion: "1.2.3", loginTo }), base, String(loginTo));
  assert.ok(!base.detail.includes("연결합니다"));
});
test("F2 로그인할 판이면 그 주소를 창에 적는다 — 단추 · 기본 [취소] 는 그대로", () => {
  const base = kitUpdateConfirmSpec({ kitVersion: "1.2.3" });
  const s = kitUpdateConfirmSpec({ kitVersion: "1.2.3", loginTo: "ws-new.example.test" });
  assert.ok(s.detail.includes("ws-new.example.test"), "어디에 로그인하는지 적지 않았다");
  assert.deepEqual([s.buttons, s.defaultId, s.cancelId, s.message], [base.buttons, base.defaultId, base.cancelId, base.message]);
  assert.ok(!TERMINAL.test(s.detail));
});
test("F3 ★ [켜기] 확인 창도 — 로그인할 판이면 그 주소를 적고(격리 리뷰 막음 1건), 아니면 원준 지정 문구 그대로 · 화면이 준 target 은 싣지 않는다", () => {
  const base = nodeStartConfirmSpec({ target: "ws-old.example.test" });
  assert.deepEqual(nodeStartConfirmSpec(), base); assert.deepEqual(nodeStartConfirmSpec({}), base);
  for (const loginTo of [null, undefined, "", 7]) assert.deepEqual(nodeStartConfirmSpec({ target: "ws-old.example.test", loginTo }), base, String(loginTo));
  assert.ok(!base.detail.includes("ws-old.example.test"), "남아 있던 옛 주소(target)를 창에 적었다");
  const s = nodeStartConfirmSpec({ target: "ws-old.example.test", loginTo: "ws-new.example.test" });
  assert.ok(s.detail.includes("ws-new.example.test") && !s.detail.includes("ws-old.example.test"), s.detail);
  assert.deepEqual([s.buttons, s.defaultId, s.cancelId, s.message], [base.buttons, base.defaultId, base.cancelId, base.message]);
});

// ── H. 배선(main.mjs) ─────────────────────────────────────────────────────
const main = readFileSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), "utf8");
const handler = (k) => { const at = main.indexOf(`onComputer(IPC_WEB.${k},`); assert.ok(at > 0, k); return main.slice(at, main.indexOf("\n});", at) + 4); };
const order = (src, list, why) => {
  let at = -1;
  for (const s of list) { const i = src.indexOf(s, at + 1); assert.ok(i > at, `${why} — «${s}» 가 없거나 순서가 다르다`); at = i; }
};
test("H1 [업데이트] — 계획 → 확인(로그인할 판이면 그 주소) → 그 계획대로 로그인(확인 받음) → 업데이트, 로그인 실패면 업데이트하지 않는다", () => {
  const ku = handler("COMPUTER_KIT_UPDATE");
  order(ku, ["const plan = await cliLoginPlanNow();", "const loginTo = cliLoginTo(plan);",
    "if (!(await confirmOnApp(kitUpdateConfirmSpec({ kitVersion: state.kitVersion, loginTo })))) return { ok: false, cancelled: true",
    "const lg = await syncCliLogin(plan, { consent: true });", "if (!lg.ok) return kitUpdateReport(", 'const r = await start("update", {});'],
  "업데이트 앞에서 로그인을 맞추지 않거나 · 확인 전에 로그인한다");
});
test("H2 ★ [점검] 은 이 PC 를 바꾸지 않는다 — 로그인을 맞추지 않고 할 일만 적는다 · 점검은 돈다", () => {
  const dr = handler("COMPUTER_DOCTOR");
  order(dr, ["const note = cliLoginNote(await cliLoginPlanNow());", 'doctorReport(await start("doctor", {}))'], "점검 결과에 CLI 로그인의 할 일을 적지 않는다");
  assert.ok(!/syncCliLogin|consent:/.test(dr), "확인 창이 없는 점검이 CLI 로그인을 바꾼다");
});
test("H3 ★ [켜기] — 계획 → 확인(로그인할 판이면 그 주소) → 그 계획대로 로그인 → 노드 시작, 로그인 실패면 켜지 않는다", () => {
  const ns = handler("COMPUTER_NODE_START");
  order(ns, ["const plan = await cliLoginPlanNow();", "await confirmOnApp(nodeStartConfirmSpec({ target: hostOf(presentGateway()), loginTo: cliLoginTo(plan) }))",
    "const lg = await syncCliLogin(plan, { consent: true });",
    "if (!lg.ok) return { ok: false, error: lg.error };", 'const r = await start("node-start", {});'], "켜기 앞에서 로그인을 맞추지 않거나 · 확인 창에 주소를 적지 않거나 · 확인 전에 한다");
  //  syncCliLogin 을 부르는 자리는 확인 창이 있는 둘뿐이다 — 다른 자리가 생기면 그 자리도 주소를 적은 확인 창 뒤여야 한다.
  assert.equal(main.split("await syncCliLogin(").length - 1, 2, "CLI 로그인을 맞추는 자리가 [업데이트] · [켜기] 말고도 있다");
});
test("H4 화면 칸 · 처음 설정 · 설정 — 살아 있는 연결로만 «매인 곳» 을 본다", () => {
  const cs = main.slice(main.indexOf("const computerState = () => {"), main.indexOf("let computerSent ="));
  assert.match(cs, /computerLinkView\(\{ live: pcLive\(\), linked, present: gateway, gatewayUrl: state\.gatewayUrl, links: pcLinks\(\),/);
  assert.ok(!/view\.workspaceLink =/.test(cs), "workspaceLink 를 computerLinkView 밖에서 따로 싣는다");
  const auto = main.slice(main.indexOf("const autoTool = createAutoTool({"), main.indexOf("function kickAutoTool() {"));
  assert.match(auto, /boundGateway: pcLive\(\) \? readTrim\(join\(LIVELY_DIR, "gateway-url"\)\) : null,/);
  const setup = main.slice(main.indexOf("async function applySetup("), main.indexOf("async function computerSetupApply("));
  assert.match(setup, /const bound = pcLive\(\) \? presentGateway\(\) : "";/);
  const lf = main.slice(main.indexOf("function linkFacts() {"), main.indexOf("const pcLive = () =>"));
  for (const f of ['join(LIVELY_DIR, "token")', 'join(LIVELY_DIR, "node-agent.env")', 'join(LIVELY_DIR, "workspace-links", "index.json")', "rejectedToken === tok"]) {
    assert.ok(lf.includes(f), `살아 있는 연결의 사실에서 ${f} 가 빠졌다`);
  }
});
test("H5 로그인 맞춤의 실제 일 — 받기는 workspaceLogin(계정 세션) · 저장은 login-token(토큰은 env) · 대상 비교는 그때의 화면", () => {
  const sc = main.slice(main.indexOf("function syncCliLogin("), main.indexOf("\n}\n", main.indexOf("function syncCliLogin(")));
  assert.match(sc, /still: \(target\) => sameLoginTarget\(target, aiLoginTargetNow\(\)\),/);
  assert.match(sc, /grant: \(target\) => workspaceLogin\(target\),/);
  assert.match(sc, /save: \(login\) => start\("login-token", \{ gateway: login\.gateway \}, \{ internal: true, env: \{\s*LIVELY_TOKEN: login\.token,/);
  assert.ok(!/console\.|logLine\(|appendSetupLog\(/.test(sc), "로그인 맞춤이 무언가를 기록한다(토큰이 섞일 수 있다)");
});
test("H6 로그아웃 — CLI 로그아웃 뒤 처음 설정을 다시 볼 수 있게 한다", () => {
  const lo = main.slice(main.indexOf("ipcMain.handle(IPC_WEB.LOGOUT,"), main.indexOf("\n});", main.indexOf("ipcMain.handle(IPC_WEB.LOGOUT,")));
  order(lo, ['r = await start("logout", {});', "autoTool.rearm();", "await refreshState();"], "로그아웃 뒤 처음 설정을 다시 보지 않는다");
});
