// 셸의 판정(src/shell/pages.mjs) — «지금 문서가 무엇인가» 표 · 처음 켰을 때 갈 곳 · 기다리는 로그인의 수명.
import { test } from "node:test";
import assert from "node:assert/strict";
import { pageKind, workspaceHome, startTarget, startNotice, pendingAlive, LOGIN_PENDING_MS, localNotificationId } from "../src/shell/pages.mjs";

const PROD = { cloudUrl: "https://app.lvly.io", accountUrl: "https://lvly.io" };
const QA = { cloudUrl: "https://qa.lvly.io", accountUrl: "https://qa.lvly.io" };
const APP = ["capacitor://localhost", "https://localhost"];

test("P1 문서 종류 표 — 운영", () => {
  const rows = [
    ["capacitor://localhost/", "app"],
    ["capacitor://localhost/?signed_out=1", "app"],
    ["https://localhost/index.html", "app"],
    ["https://app.lvly.io/login", "login"],
    ["https://lvly.io/login", "login"],
    ["https://lvly.io/login?to=%2Fws%2Fx%2Fenter", "login"],
    ["https://lively-46e3.app.lvly.io/ui/", "workspace"],
    ["https://lively-46e3.app.lvly.io/ui/#/s/box-a-1", "workspace"],
    ["https://lively-46e3.app.lvly.io/api/ui/session/exchange?code=x", "cloud"],
    ["https://app.lvly.io/ws/3f2b1a7c-0000-4000-8000-000000000000/enter", "cloud"],
    ["https://app.lvly.io/app/v1/mobile-session", "cloud"],
    ["https://lvly.io/privacy", "cloud"],
    ["https://admin.lvly.io/login", "foreign"],         // 운영 화면은 앱 창이 열지 않는다
    ["https://accounts.google.com/o/oauth2/auth", "foreign"],
    ["https://evil.example/app.lvly.io/login", "foreign"],
    ["http://lively-46e3.app.lvly.io/ui/", "foreign"],  // https 만
    ["https://a.b.app.lvly.io/ui/", "foreign"],         // 한 단계 하위 도메인만 워크스페이스
    ["https://localhost.evil/", "foreign"],
  ];
  for (const [href, want] of rows) assert.equal(pageKind(href, PROD, APP), want, href);
});

test("P2 문서 종류 표 — QA(주소를 나누지 않은 계정 서버)", () => {
  assert.equal(pageKind("https://qa.lvly.io/login", QA, APP), "login");
  assert.equal(pageKind("https://ws1.qa.lvly.io/ui/", QA, APP), "workspace");
  assert.equal(pageKind("https://lvly.io/login", QA, APP), "foreign", "QA 앱은 운영 계정 화면을 우리 것으로 치지 않는다");
  assert.equal(pageKind("https://lively-46e3.app.lvly.io/ui/", QA, APP), "foreign");
});

test("P3 워크스페이스 첫 화면 — slug 와 /ui/ 주소, 계정 서버 자신은 아니다", () => {
  assert.deepEqual(workspaceHome("https://lively-46e3.app.lvly.io/ui/#/s/box-1", PROD), { slug: "lively-46e3", url: "https://lively-46e3.app.lvly.io/ui/" });
  assert.equal(workspaceHome("https://app.lvly.io/ui/", PROD), null);
  assert.equal(workspaceHome("https://lvly.io/ui/", PROD), null);
  assert.equal(workspaceHome("https://x.example.com/ui/", PROD), null);
});

test("P4 켜자마자 갈 곳 — 눌린 알림 → 지난 워크스페이스 → 없음, 우리 주소가 아니면 버린다", () => {
  const tap = "https://app.lvly.io/ws/3f2b1a7c-0000-4000-8000-000000000000/enter?to=%23%2Fs%2Fbox-1";
  const last = { url: "https://lively-46e3.app.lvly.io/ui/" };
  assert.equal(startTarget({ tap, last }, PROD), tap);
  assert.equal(startTarget({ last }, PROD), last.url);
  assert.equal(startTarget({ tap: "https://evil.example/", last }, PROD), last.url);
  assert.equal(startTarget({ last: { url: "https://evil.example/ui/" } }, PROD), null, "저장소가 깨져도 남의 사이트로 가지 않는다");
  assert.equal(startTarget({ last: { url: "https://app.lvly.io/home" } }, PROD), null, "워크스페이스 주소만 기억해 둔 곳으로 친다");
  assert.equal(startTarget({}, PROD), null);
  assert.equal(startTarget(null, PROD), null);
});

test("P5 시작 화면 한 줄 — 돌아온 까닭별 문구는 어미까지 끝맺는다", () => {
  for (const q of ["?login_failed=1", "?signed_out=1", "?login_expired=1"]) {
    const t = startNotice(q);
    assert.ok(t.length > 0 && /[다요]\.$/.test(t), `${q} → ${t}`);
  }
  assert.equal(startNotice(""), "");
});

test("P6 기다리는 로그인 — 15분 안, 모양이 맞을 때만 살아 있다", () => {
  const now = 1_800_000_000_000;
  const ok = { state: "s".repeat(24), verifier: "v".repeat(43), at: now - 1000 };
  assert.equal(pendingAlive(ok, now), true);
  assert.equal(pendingAlive({ ...ok, at: now - LOGIN_PENDING_MS - 1 }, now), false);
  assert.equal(pendingAlive({ ...ok, at: now + 60_000 }, now), false, "앞선 시계는 믿지 않는다");
  assert.equal(pendingAlive({ ...ok, state: undefined }, now), false);
  assert.equal(pendingAlive(null, now), false);
});

test("P7 앞쪽 알림 번호 — 같은 사건은 같은 번호(두 번 와도 한 장), 32비트 양수", () => {
  assert.equal(localNotificationId("s:box-1:idle:1"), localNotificationId("s:box-1:idle:1"));
  assert.notEqual(localNotificationId("s:box-1:idle:1"), localNotificationId("s:box-1:idle:2"));
  for (const k of ["", "a", "comment:1", "가나다"]) {
    const n = localNotificationId(k);
    assert.ok(Number.isInteger(n) && n > 0 && n <= 0x7fffffff, `${k} → ${n}`);
  }
});
