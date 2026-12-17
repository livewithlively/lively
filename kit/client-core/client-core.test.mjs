// 공유 클라이언트 코어 시험 (#6197) — 데스크톱 배너 · 휴대폰 푸시 · 휴대폰 앱이 **같은 판정**을 쓰는지 표로 못박는다.
//  판정의 본문 자체(세션 전이 · 사람 알림 · 문구)는 desktop/main/desktop-core.test.mjs 의 A·K·H 표가 이미 깊게 본다
//  (그 파일은 desktop/main/notify.mjs 를 거쳐 이 폴더의 함수를 부른다). 여기서는 새로 생긴 것 — 푸시 한 통의 모양,
//  앱 창에 실어도 되는 주소, 휴대폰 로그인 계약 — 과 «세 자리가 같은 함수를 쓴다» 는 사실을 본다.
//  node 내장만 쓴다(윈도우 CI 의 kit·desktop 시험은 npm ci 없이 돈다).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as notify from "./notify.mjs";
import { pushAlertOf, cleanPushAlert, pushTapUrl, PUSH_CONTRACT, PUSH_KEY_MAX } from "./push.mjs";
import { isInAppUrl, inAppHosts } from "./app-links.mjs";
import {
  enterUrl, mobileLoginUrl, parseAppLink, sameText, accountLoginNavigation, pickWorkspace,
  INSTALLATION_ID_RE, INSTALLATION_SECRET_RE, APP_LINK_SCHEME,
} from "./account.mjs";

const { NOTIFY, streamEvent, pickPersonEvents, bannerFor } = notify;
const WS = { slug: "lively-46e3", name: "Lively", current: true, via: "same" };
const CFG = { cloudUrl: "https://app.lvly.io", accountUrl: "https://lvly.io" };
const session = (over) => streamEvent({ type: "session", id: "box-sangmin-abc", name: "결제 백오프", prev: "busy", phase: "idle", key: "s:box-sangmin-abc:idle:100", ws: WS, ...over }, null, {});

test("내부 번호는 폴링이나 이전 서버의 실시간 알림에도 표시하지 않는다 (#6452)", () => {
  const id = "box-owner-0123abcd";
  const poll = (title, label = id) => notify.snapshotSessions([{ id, owned: true, title, label }]).get(id).name;
  assert.equal(poll(""), "이름 없는 세션");
  assert.equal(poll("제목 | 6049"), "제목 | 6049");
  assert.equal(poll(id, "직접 지은 이름"), "직접 지은 이름");
  assert.equal(poll("  ", "box-로그 확인"), "box-로그 확인");
  assert.equal(session({ id, name: id }).name, "이름 없는 세션");
  assert.equal(session({ id, name: "box-owner-1234abcd" }).name, "이름 없는 세션");
  assert.equal(session({ id, name: id + " 로그 확인" }).name, id + " 로그 확인");
});

// ── P: 푸시 한 통 = 데스크톱 배너와 같은 사건 · 같은 문구 ─────────────────────────

test("실시간 연결이 끊겨 목록을 비교할 때도 도우미의 완료만 빠지고 승인을 위한 대기는 남는다", () => {
  const rows = (working, awaiting) => notify.snapshotSessions([
    { id: "box-h", owned: true, helper: "connect", label: "새 이름", working, awaiting },
    { id: "box-me", owned: true, label: "연결 도우미", working, awaiting },
  ]);
  const before = rows(true, false);
  const unmarked = (working) => notify.snapshotSessions([{ id: "box-h", owned: true, working }]);
  assert.deepEqual(notify.diffSessions(unmarked(true), before, {}), []);
  assert.deepEqual(notify.diffSessions(before, unmarked(false), {}), []);
  for (const waiting of [false, true]) {
    const events = notify.diffSessions(before, rows(false, waiting), {});
    assert.deepEqual(events.map(e => e.id), waiting ? ["box-h", "box-me"] : ["box-me"]);
  }
});

test("P1(E1) 세션 완료 — 데스크톱 스트림 판정(streamEvent)이 고른 사건을 그대로 한 통으로 · 문구는 배너 함수 그대로", () => {
  const ev = session({});
  const a = pushAlertOf(ev);
  assert.equal(a.v, PUSH_CONTRACT);
  assert.equal(a.kind, NOTIFY.DONE);
  assert.equal(a.key, "s:box-sangmin-abc:idle:100");
  assert.equal(a.target, "#/s/box-sangmin-abc");
  assert.equal(a.thread, "lively-46e3");
  //  iOS 는 부제 칸이 있다(macOS 데스크톱 배너와 같은 모양) · 안드로이드는 없다(윈도우·리눅스 배너와 같은 모양)
  assert.deepEqual(a.apple, { title: "Lively", subtitle: "작업을 마쳤어요", body: "결제 백오프" });
  assert.deepEqual(a.android, { title: "Lively", body: "작업을 마쳤어요 — 결제 백오프" });
  assert.deepEqual(a.apple, bannerFor(ev, "darwin"), "iOS 문구 = 맥 데스크톱 배너 문구");
  assert.deepEqual(a.android, bannerFor(ev, "win32"), "안드로이드 문구 = 윈도우 데스크톱 배너 문구");
});

test("P2(E2) 확인 대기 — 문구 끝맺음", () => {
  const a = pushAlertOf(session({ id: "box-a-1", name: "배포 승인", prev: "busy", phase: "waiting", key: "k1" }));
  assert.equal(a.kind, NOTIFY.WAITING);
  assert.equal(a.apple.subtitle, "확인을 기다려요");
  assert.equal(a.apple.body, "배포 승인 — 눌러서 이어가세요.");
  assert.equal(a.android.body, "확인을 기다려요 — 배포 승인");
});

test("P3(E3) ★ 데스크톱이 안 띄우는 전이는 푸시도 없다 — 판정이 한 벌이라는 뜻", () => {
  for (const c of [{ prev: null, phase: "idle" }, { prev: "idle", phase: "busy" }, { prev: "waiting", phase: "waiting" }]) {
    const ev = session(c);
    assert.equal(ev, null, JSON.stringify(c));
    assert.equal(pushAlertOf(ev), null);
  }
});

test("P4(E4) ★ 사람이 끈 종류는 푸시도 없다(설정은 사람 단위 한 벌 — member_notify_pref)", () => {
  assert.equal(streamEvent({ type: "session", id: "box-a-1", name: "x", prev: "busy", phase: "idle", key: "k", ws: WS }, null, { [NOTIFY.DONE]: false }), null);
  const items = [{ key: "comment:1", link: "#/projects2/p/9", text: { title: "장원준이 댓글을 남겼어요", body: "확인 부탁" } }];
  assert.deepEqual(pickPersonEvents(items, new Set(), { [NOTIFY.PERSON]: false }, WS), []);
  //  대조군 — 켜 두면 같은 입력에서 한 통이 나온다(위 두 단언이 «원래 아무것도 안 나오는 입력» 이 아님을 보인다)
  assert.equal(pickPersonEvents(items, new Set(), {}, WS).length, 1);
});

test("P5(E5) 사람 알림 — 서버 피드 한 줄 → 한 통 · 링크는 화면 해시 모양만", () => {
  const items = [
    { key: "comment:7", link: "#/projects2/p/9", text: { title: "장원준이 «출시»에 댓글을 남겼어요", body: "이거 봐 주세요" } },
    { key: "app:3", link: "javascript:alert(1)", text: { title: "#일반 · 장원준", body: "회의 10분 뒤" } },
  ];
  const [c, x] = pickPersonEvents(items, new Set(), {}, WS).map(pushAlertOf);
  assert.equal(c.kind, NOTIFY.PERSON);
  assert.equal(c.target, "#/projects2/p/9");
  assert.deepEqual(c.apple, { title: "Lively", subtitle: "장원준이 «출시»에 댓글을 남겼어요", body: "이거 봐 주세요" });
  assert.equal(x.kind, NOTIFY.PERSON, "링크가 틀려도 알림 자체는 간다");
  assert.equal(x.target, null, "화면 해시가 아닌 링크는 싣지 않는다(가짜 링크 금지 · 앱은 그 워크스페이스만 연다)");
  //  pickPersonEvents 를 거치지 않고 사건을 직접 지은 자리(서버 코드)에서 와도 pushAlertOf 가 스스로 다시 본다
  const direct = pushAlertOf({ kind: NOTIFY.PERSON, key: "app:9", link: "javascript:alert(1)", title: "#일반", body: "x", ws: WS });
  assert.equal(direct.target, null, "pushAlertOf 는 받은 링크를 그대로 믿지 않는다");
  assert.equal(pushAlertOf({ kind: NOTIFY.PERSON, key: "app:9", link: "#/open/talk?ch=1", title: "#일반", body: "x", ws: WS }).target, "#/open/talk?ch=1");
});

test("P6(E6·E7) 열쇠 · 종류 없는 사건은 보내지 않는다 · 열쇠는 상한에서 자른다", () => {
  assert.equal(pushAlertOf(null), null);
  assert.equal(pushAlertOf({ kind: NOTIFY.DONE, id: "box-a-1", name: "x" }), null, "열쇠 없음");
  assert.equal(pushAlertOf({ kind: "presence", key: "p:1" }), null, "배너 사건이 아닌 것(얼굴 줄 등)은 푸시가 아니다");
  assert.equal(pushAlertOf({ kind: NOTIFY.DONE, id: "box-a-1", key: "k".repeat(PUSH_KEY_MAX), name: "x" }).key.length, PUSH_KEY_MAX, "정확히 상한은 그대로");
  assert.equal(pushAlertOf({ kind: NOTIFY.DONE, id: "box-a-1", key: "k".repeat(PUSH_KEY_MAX + 300), name: "x" }).key.length, PUSH_KEY_MAX, "넘으면 자른다");
});

test("P7(E8) 워크스페이스 표시가 없는 사건(구 게이트웨이) — 스레드 없음 · 제목은 무슨 일(종전 배너 모양)", () => {
  const a = pushAlertOf(session({ ws: null }));
  assert.equal(a.thread, null);
  assert.deepEqual(a.apple, { title: "작업을 마쳤어요", body: "결제 백오프" });
  assert.deepEqual(a.android, { title: "작업을 마쳤어요", body: "결제 백오프" });
});

test("P8(E9) 계정 서버 쪽 다시 보기(cleanPushAlert) — 모양이 아니면 버리고, 맞으면 그대로", () => {
  const a = pushAlertOf(session({ id: "box-a-1", name: "결제", key: "k1" }));
  assert.deepEqual(cleanPushAlert(a), a);
  assert.equal(cleanPushAlert({ ...a, kind: "session_exit" }), null);
  assert.equal(cleanPushAlert({ ...a, key: "" }), null);
  assert.equal(cleanPushAlert({ ...a, target: "https://evil.example/#/s/x" }).target, null);
  assert.equal(cleanPushAlert({ ...a, thread: "../x" }).thread, null);
  assert.equal(cleanPushAlert({ ...a, apple: { title: "", body: "" } }), null);
  assert.equal(cleanPushAlert({ ...a, android: { title: " ", body: "" } }), null);
  assert.equal(cleanPushAlert(null), null);
});

// ── T: 알림을 눌렀을 때 앱 웹뷰가 열 주소 ───────────────────────────────────────

test("T1(E10·E11) 계정 서버 · 워크스페이스 주소만 연다 — 위조된 알림이 남의 사이트를 우리 화면처럼 열지 못한다", () => {
  const ok = "https://app.lvly.io/ws/4f1c2b7e-0a1b-4c2d-8e3f-1234567890ab/enter?to=%23%2Fs%2Fbox-a-1";
  assert.equal(pushTapUrl({ url: ok }, CFG), ok);
  assert.equal(pushTapUrl({ url: "https://lively-46e3.app.lvly.io/ui/#/s/box-a-1" }, CFG), "https://lively-46e3.app.lvly.io/ui/#/s/box-a-1");
  for (const bad of [
    "https://evil.example/ws/x/enter",
    "http://app.lvly.io/ws/x/enter",                 // https 만
    "https://a.b.app.lvly.io/ui/",                   // 한 단계 하위 도메인만
    "https://app.lvly.io.evil.example/",
    "https://evilapp.lvly.io/",                      // 접미만 같은 이웃 이름
    "https://user:pw@app.lvly.io/",
    "javascript:alert(1)",
  ]) assert.equal(pushTapUrl({ url: bad }, CFG), null, bad);
  assert.equal(pushTapUrl(null, CFG), null);
  assert.equal(pushTapUrl({ url: 42 }, CFG), null);
});

test("T2(E12) 주소 길이 경계 — 2048자까지 받고 넘으면 거절", () => {
  const head = "https://app.lvly.io/";
  assert.equal(pushTapUrl({ url: head + "a".repeat(2048 - head.length) }, CFG)?.length, 2048);
  assert.equal(pushTapUrl({ url: head + "a".repeat(2049 - head.length) }, CFG), null);
});

test("T3(E13~E15) 운영 화면 거절 · 개발 localhost · 웹뷰 호스트 목록", () => {
  assert.equal(isInAppUrl("https://lvly.io/login", CFG), true);
  assert.equal(isInAppUrl("https://admin.lvly.io/ops", CFG), false, "운영 화면은 앱 창에서 열지 않는다");
  assert.equal(isInAppUrl("http://localhost:9090/home", { cloudUrl: "http://localhost:9090" }), true);
  assert.equal(isInAppUrl("http://evil.example/", { cloudUrl: "http://localhost:9090" }), false);
  assert.equal(isInAppUrl("https://app.lvly.io/", {}), false, "기계 주소를 모르면 아무것도 앱 창에 싣지 않는다");
  assert.deepEqual(inAppHosts(CFG), ["app.lvly.io", "*.app.lvly.io", "lvly.io"]);
});

// ── L: 휴대폰 로그인 계약 ─────────────────────────────────────────────────────

const CH = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
const CODE = "A".repeat(43);

test("L1(E16·E17) 로그인 주소 — challenge · state · base 모양이 아니면 만들지 않는다(state 길이 경계 포함)", () => {
  assert.equal(mobileLoginUrl({ base: "https://app.lvly.io/", challenge: CH, state: "s".repeat(24) }),
    `https://app.lvly.io/app/mobile-login?challenge=${CH}&state=${"s".repeat(24)}`);
  assert.equal(mobileLoginUrl({ base: "https://app.lvly.io", challenge: "short", state: "s".repeat(24) }), null);
  assert.equal(mobileLoginUrl({ base: "https://app.lvly.io", challenge: CH, state: "짧음짧음짧음짧음짧음짧음" }), null);
  assert.equal(mobileLoginUrl({ base: "app.lvly.io", challenge: CH, state: "s".repeat(24) }), null);
  assert.equal(mobileLoginUrl({ base: "https://app.lvly.io", challenge: CH, state: "s".repeat(15) }), null);
  assert.ok(mobileLoginUrl({ base: "https://app.lvly.io", challenge: CH, state: "s".repeat(16) }));
  assert.ok(mobileLoginUrl({ base: "https://app.lvly.io", challenge: CH, state: "s".repeat(128) }));
  assert.equal(mobileLoginUrl({ base: "https://app.lvly.io", challenge: CH, state: "s".repeat(129) }), null);
});

test("L2(E18) 앱 주소 — auth 는 코드 · state 모양일 때만 · open 의 코드는 쓰지 않는다(로그인 위조 차단)", () => {
  assert.deepEqual(parseAppLink(`lively://auth?code=${CODE}&state=${"s".repeat(20)}`), { type: "auth", code: CODE, state: "s".repeat(20) });
  assert.equal(parseAppLink(`lively://auth?code=short&state=${"s".repeat(20)}`), null);
  assert.equal(parseAppLink(`lively://auth?code=${CODE}`), null, "state 없음");
  assert.equal(parseAppLink(`other://auth?code=${CODE}&state=${"s".repeat(20)}`), null);
  assert.equal(parseAppLink(`lively://settings?code=${CODE}&state=${"s".repeat(20)}`), null, "모르는 자리");
  const open = parseAppLink(`lively://open?ws=4F1C2B7E-0A1B-4C2D-8E3F-1234567890AB&code=${CODE}`);
  assert.deepEqual(open, { type: "open", ws: "4f1c2b7e-0a1b-4c2d-8e3f-1234567890ab" });
  assert.ok(!("code" in open), "묶이지 않은 코드는 넘기지 않는다");
  assert.deepEqual(parseAppLink("lively://open"), { type: "open", ws: null });
  assert.equal(APP_LINK_SCHEME, "lively");
});

test("L3(E19) 입장 주소 — id 는 UUID 꼴만 · 해시는 화면 해시 모양일 때만 to 로 싣는다", () => {
  const id = "4f1c2b7e-0a1b-4c2d-8e3f-1234567890ab";
  assert.equal(enterUrl("https://app.lvly.io", id, "#/s/box-a-1"), `https://app.lvly.io/ws/${id}/enter?to=%23%2Fs%2Fbox-a-1`);
  assert.equal(enterUrl("https://app.lvly.io", id, "javascript:x"), `https://app.lvly.io/ws/${id}/enter`);
  assert.equal(enterUrl("https://app.lvly.io", id), `https://app.lvly.io/ws/${id}/enter`);
  assert.equal(enterUrl("https://app.lvly.io", "nope", null), null);
  assert.equal(enterUrl("app.lvly.io", id, null), null);
});

test("L4(E20) 로그아웃 신호 — 계정 서버 기계 주소 · 계정 주소의 /login 둘 다(#6051 로 주소가 나뉘었다)", () => {
  const origins = ["https://app.lvly.io", "https://lvly.io"];
  assert.equal(accountLoginNavigation("https://lvly.io/login?to=%2F", origins), true);
  assert.equal(accountLoginNavigation("https://app.lvly.io/login", origins), true);
  assert.equal(accountLoginNavigation("https://lively-46e3.app.lvly.io/login", origins), false, "워크스페이스의 /login 은 계정 서버 로그인이 아니다");
  assert.equal(accountLoginNavigation("https://lvly.io/signup", origins), false);
  assert.equal(accountLoginNavigation("https://app.lvly.io/login", "https://app.lvly.io"), true, "데스크톱처럼 하나만 줘도 된다");
  assert.equal(accountLoginNavigation("https://lvly.io/login", "https://app.lvly.io"), false);
});

test("L5(E21) 설치 신원 모양 · 비교", () => {
  assert.ok(INSTALLATION_ID_RE.test("4f1c2b7e-0a1b-4c2d-8e3f-1234567890ab"));
  assert.ok(!INSTALLATION_ID_RE.test("4f1c2b7e-0a1b-1c2d-8e3f-1234567890ab"), "v4 꼴만");
  assert.ok(INSTALLATION_SECRET_RE.test("a".repeat(43)));
  assert.ok(!INSTALLATION_SECRET_RE.test("a".repeat(42)));
  assert.equal(sameText("abc", "abc"), true);
  assert.equal(sameText("abc", "abd"), false);
  assert.equal(sameText("abc", "abcd"), false);
  assert.equal(sameText(null, ""), true);
});

test("L6 워크스페이스 고르기 — 데스크톱과 같은 차례(이 함수 하나를 둘이 쓴다)", () => {
  const a = "4f1c2b7e-0a1b-4c2d-8e3f-1234567890ab", b = "5f1c2b7e-0a1b-4c2d-8e3f-1234567890ab";
  assert.deepEqual(pickWorkspace({ list: [{ id: a, last_entered_at: "2026-12-01T00:00:00Z" }, { id: b, last_entered_at: "2026-12-10T00:00:00Z" }] }), { id: b, from: "recent" });
});

// ── S: 세 자리가 같은 파일을 쓴다(되돌아가 두 벌이 생기지 않게) ─────────────────────

test("S1(E22) ★ 데스크톱의 notify.mjs · account-workspace.mjs 에 판정 본문이 다시 생기지 않는다 — 공유 코어를 다시 내보낼 뿐", () => {
  const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
  const desk = read("../../desktop/main/notify.mjs");
  assert.ok(/from "\.\/client-core\.mjs"/.test(desk), "데스크톱 notify.mjs 가 공유 코어를 싣지 않는다");
  for (const fn of ["phaseEventKind", "diffSessions", "pickPersonEvents", "streamEvent", "bannerFor", "wsLabelOf", "sessionHash", "personLink"]) {
    assert.ok(!new RegExp(`export function ${fn}\\b`).test(desk), `desktop/main/notify.mjs 에 ${fn} 본문이 되살아났다 — kit/client-core/notify.mjs 를 고쳐라`);
  }
  const acct = read("../../desktop/main/account-workspace.mjs");
  assert.ok(!/export function pickWorkspace\b/.test(acct), "desktop/main/account-workspace.mjs 에 pickWorkspace 본문이 되살아났다");
});

test("S2(E23) ★ 이 폴더는 실행 환경을 모른다 — Node · Electron · DOM · Capacitor 를 import 하지 않는다", () => {
  for (const f of ["notify.mjs", "push.mjs", "account.mjs", "app-links.mjs"]) {
    const src = readFileSync(fileURLToPath(new URL(f, import.meta.url)), "utf8");
    const imports = [...src.matchAll(/^\s*import\s[^"']*["']([^"']+)["']/gm)].map((m) => m[1]);
    for (const spec of imports) assert.ok(spec.startsWith("./"), `${f} 가 ${spec} 를 import 한다 — 공유 코어는 자기 폴더만 쓴다`);
  }
});

//  ── 앱 주소 읽기 — 비특수 스킴의 호스트를 못 읽는 웹뷰에서도(#6197 2026-12-14) ───────────────────────────────
//  안드로이드 시스템 웹뷰 124(에뮬레이터 실측)에서 `new URL("lively-qa://auth?code=x&state=y")` 는 host "" · pathname "//auth" 다
//  (URL 표준은 // 뒤를 호스트로 읽지만 옛 Chromium 은 비특수 스킴에서 그러지 않았다). 앱은 그 주소를 «모르는 꼴» 로 보고 로그인
//  돌아오기를 말없이 버렸다 — QA 에서 코드는 발급됐는데 쓰이지 않았다. 그래서 그 웹뷰처럼 구는 URL 로 바꿔 끼우고 잰다.
test("C-APPLINK-LEGACY ★ 앱 주소 — 비특수 스킴의 호스트를 못 읽는 웹뷰에서도 auth · open 을 읽는다 · 엄격함은 그대로", () => {
  const Real = globalThis.URL;
  const special = (p) => /^(https?|wss?|ftp|file):$/.test(p);
  class LegacyURL extends Real {
    get host() { return special(this.protocol) ? super.host : ""; }
    get hostname() { return special(this.protocol) ? super.hostname : ""; }
    get pathname() { return special(this.protocol) ? super.pathname : `//${super.host}${super.pathname}`; }
  }
  globalThis.URL = LegacyURL;
  try {
    const probe = new URL("lively-qa://auth?code=x&state=y");
    assert.equal(probe.host, "", "끼운 URL 이 그 웹뷰처럼 굴지 않는다(배선)");
    assert.equal(probe.pathname, "//auth");
    const S = "s".repeat(20), WS = "0f8fad5b-d9cb-469f-a165-70867728950e";
    assert.deepEqual(parseAppLink(`lively://auth?code=${CODE}&state=${S}`), { type: "auth", code: CODE, state: S });
    assert.deepEqual(parseAppLink(`lively-qa://auth?code=${CODE}&state=${S}`, "lively-qa"), { type: "auth", code: CODE, state: S });
    assert.deepEqual(parseAppLink(`lively://auth/?code=${CODE}&state=${S}`), { type: "auth", code: CODE, state: S });
    assert.deepEqual(parseAppLink(`lively://open?ws=${WS}`), { type: "open", ws: WS });
    //  엄격함 — 남의 스킴 · 다른 자리 · // 없는 꼴 · 경로가 붙은 꼴 · 사용자 정보 · 틀린 값
    for (const bad of [
      `lively-qa://auth?code=${CODE}&state=${S}`,          // 이 빌드(lively)의 스킴이 아니다
      `lively://evil?code=${CODE}&state=${S}`,
      `lively:auth?code=${CODE}&state=${S}`,
      `lively://auth/x?code=${CODE}&state=${S}`,
      `lively://user:pw@auth?code=${CODE}&state=${S}`,
      `lively://auth?code=short&state=${S}`,
      `lively://auth?code=${CODE}`,
      "", "lively://", "javascript:alert(1)",
    ]) assert.equal(parseAppLink(bad), null, bad);
  } finally { globalThis.URL = Real; }
});
