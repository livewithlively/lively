// #5965 — 앱 문 상태를 화면에 주는 자리(GET /api/ui/me/app-gate).
//
//  가입과 워크스페이스 만들기는 웹에서, 그 뒤는 데스크톱 앱에서 잇는다. 웹 화면은 이 값이 pending 이면 홈 위에 모달을 띄워 잠근다.
//  그래서 여기서 틀리면 두 방향으로 다 아프다 — 잠글 사람을 못 잠그거나(앱 없이 처음 설정을 돈다), 잠그면 안 될 사람을 잠근다.
//  판정(appGateView)은 순수라 표로 돌고, 계정 서버를 실제로 부르는 자리(readAppGate · 창구)는 통합 경로라 분기와 순서를 소스에서 못박는다.
//
// ── 엣지 표 ──────────────────────────────────────────────────────────────────
//   K1  대기 · 그 서버의 «앱에서 열기» 주소 · 워크스페이스 · 관리자   → 그대로, 초대 가능
//   K2  마침 · 구성원                                                  → 마침, 초대 불가
//   K3  상태 없음 · null · 모르는 값                                   → 대상 아님
//   K4  답이 객체가 아님(null · 문자열 · 숫자 · undefined)             → 대상 아님
//   K5  주소가 다른 사이트 · 접두만 같은 사이트 · /get-appx · 문자열 아님 → 기본 주소(<서버>/get-app)로
//   K6  주소가 정확히 <서버>/get-app(질의 없음)                        → 그대로
//   K7  서버 주소 끝에 /                                               → 같은 결과
//   K8  서버 주소가 빔                                                 → 주소 null(다른 칸은 그대로)
//   K9  워크스페이스 없음 · id 가 빔 · id 가 문자열 아님 · 이름 없음   → 워크스페이스 null
//   K10 역할 없음 · 모르는 값                                          → 초대 불가
//   K11 배선 — 알릴 곳 없음 · 조회 실패는 «대상 아님» 이고 던지지 않는다 · 창구는 로그인부터 본다
//   K14 (#6074) 앱을 여는 스킴 — 계정 서버가 준 lively · lively-<꼬리> 는 그대로, 칸 없음 · 꼴이 어긋남은 null(화면이 lively 로 연다)
//   K15 (#6074) 문 상태가 대상 아님이어도 스킴은 준다 — 웹이 «앱에서 가져오기» 로 앱을 열 때도 이 서버의 앱(QA 번들)을 연다
//   K16 (#6051 뒤) 계정 서버가 허브의 상위 도메인(운영: app.lvly.io → lvly.io)으로 준 «앱에서 열기» · 바로 열기 · 받기 주소 → 그대로 쓴다
//   K17 믿는 출처의 경계 — 하위 도메인(워크스페이스) · 옆 도메인 · 점 없는 이름 · 글자만 겹치는 이름 · 프로토콜 · 포트 · 사용자 정보 ·
//       허브가 IP · 받기와 받은 양 읽기의 출처가 다름 → 버린다(여는 주소는 기본 주소로)
import { strict as assert } from "node:assert";
import test from "node:test";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { appGateView, NO_APP_GATE, trustedCpOrigin } from "./managed-cp.js";

const BASE = "https://app.example.test";
const WS = { id: "0f8fad5b-d9cb-469f-a165-70867728950e", name: "디자인팀" };
const answer = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  ok: true, app_gate: "pending", app_open_url: `${BASE}/get-app?ws=${WS.id}`, workspace: WS, role: "owner", ...over,
});

test("K1 ★ 대기 중인 관리자 — 상태 · 여는 주소 · 워크스페이스를 그대로 주고 초대할 수 있다", () => {
  assert.deepEqual(appGateView(answer(), BASE), { state: "pending", open_url: `${BASE}/get-app?ws=${WS.id}`, launch_url: null, download: null, workspace: WS, can_invite: true, scheme: null });
});

test("K2 마침 · 구성원 — 마침으로 주고 초대할 수 없다", () => {
  const v = appGateView(answer({ app_gate: "done", role: "member" }), BASE);
  assert.equal(v.state, "done");
  assert.equal(v.can_invite, false);
});

test("K3 ★ 상태가 없거나 모르는 값이면 대상이 아니다 — 잠그지 않는다", () => {
  for (const g of [undefined, null, "", "locked", "PENDING", true, 1]) assert.deepEqual(appGateView(answer({ app_gate: g }), BASE), NO_APP_GATE, `app_gate=${String(g)}`);
});

test("K4 답이 객체가 아니면 대상이 아니다", () => {
  for (const r of [null, undefined, "pending", 0]) assert.deepEqual(appGateView(r, BASE), NO_APP_GATE);
});

test("K5 ★ 여는 주소는 그 계정 서버의 «앱에서 열기» 일 때만 쓴다 — 아니면 버리고 기본 주소로(다른 사이트로 보내는 통로가 되지 않는다)", () => {
  for (const bad of [
    "https://evil.example.test/get-app?ws=x",            // 다른 사이트
    `${BASE}.evil.example.test/get-app?ws=x`,            // 접두만 같은 사이트
    `${BASE}/get-appx?ws=x`,                              // 다른 경로
    `${BASE}/login?next=/get-app`,                        // 같은 서버의 다른 화면
    "javascript:alert(1)", "", 42, null, undefined,
  ]) assert.equal(appGateView(answer({ app_open_url: bad }), BASE).open_url, `${BASE}/get-app`, `받은 주소: ${String(bad)}`);
});

test("K12 ★ 바로 여는 주소 · 내려받기 주소 — 계정 서버가 실어 주면 그대로, 옛 계정 서버(칸 없음)면 null(종전 길로 간다)", () => {
  const dl = { base: `${BASE}/dl/desktop`, progress: `${BASE}/dl/progress` };
  const v = appGateView(answer({ app_launch_url: `${BASE}/app/open?ws=${WS.id}`, app_download: dl }), BASE);
  assert.equal(v.launch_url, `${BASE}/app/open?ws=${WS.id}`);
  assert.deepEqual(v.download, dl);
  assert.equal(v.open_url, `${BASE}/get-app?ws=${WS.id}`, "새 칸이 옛 주소를 지운다");
  const old = appGateView(answer(), BASE);
  assert.equal(old.launch_url, null); assert.equal(old.download, null);
  assert.equal(appGateView(answer({ app_launch_url: `${BASE}/app/open` }), BASE).launch_url, `${BASE}/app/open`, "질의 없는 경로(경계)");
  assert.deepEqual(appGateView(answer({ app_launch_url: `${BASE}/app/open?ws=1`, app_download: dl }), `${BASE}//`).download, dl, "서버 주소 끝의 /");
});

test("K13 ★ 바로 여는 주소 · 내려받기 주소가 그 계정 서버의 정해진 경로가 아니면 버린다 — 다른 사이트로 보내거나 다른 곳에서 받게 하지 않는다", () => {
  for (const bad of [
    "https://evil.example/app/open?ws=1", `${BASE}.evil.example/app/open`, `${BASE}/app/openx`, `${BASE}/app/open/../../x`,
    `${BASE}/get-app?ws=1`, "lively://open?code=x", "//evil.example/app/open", "", 7, null, { href: `${BASE}/app/open` },
  ]) assert.equal(appGateView(answer({ app_launch_url: bad }), BASE).launch_url, null, `받은 주소: ${String(bad)}`);
  const good = { base: `${BASE}/dl/desktop`, progress: `${BASE}/dl/progress` };
  for (const bad of [
    { ...good, base: "https://evil.example/dl/desktop" }, { ...good, progress: "https://evil.example/dl/progress" },
    { ...good, base: `${BASE}/dl/desktop/../x` }, { ...good, base: `${BASE}/dl/desktop?x=1` }, { base: good.base }, { progress: good.progress },
    "x", 1, null, [],
  ]) assert.equal(appGateView(answer({ app_download: bad }), BASE).download, null, `받은 값: ${JSON.stringify(bad)}`);
  //  서버 주소가 비면 둘 다 없다
  const none = appGateView(answer({ app_launch_url: "/app/open", app_download: { base: "/dl/desktop", progress: "/dl/progress" } }), "");
  assert.equal(none.launch_url, null); assert.equal(none.download, null);
});

test("K14 ★ 앱을 여는 스킴 — 계정 서버가 준 lively · lively-<꼬리> 만 받는다(QA 서버는 lively-qa 로 QA 번들을 연다)", () => {
  assert.equal(appGateView(answer(), BASE).scheme, null, "옛 계정 서버(칸 없음)는 null — 화면이 lively 로 연다");
  assert.equal(appGateView(answer({ app_link_scheme: "lively" }), BASE).scheme, "lively");
  assert.equal(appGateView(answer({ app_link_scheme: "lively-qa" }), BASE).scheme, "lively-qa");
  //  ★ 이 값은 브라우저가 여는 주소의 맨 앞에 그대로 실린다 — 앱 스킴 꼴이 아니면 버린다(다른 앱 · 웹 주소 · 스크립트로 보내는 통로가 되지 않는다)
  for (const bad of ["https", "http", "javascript", "data", "slack", "Lively-QA", "lively_qa", "lively-", "lively-qa:", "lively-qa://", " lively-qa",
    "lively-" + "a".repeat(21), "", 1, true, null, { s: "lively-qa" }, ["lively-qa"]]) {
    assert.equal(appGateView(answer({ app_link_scheme: bad }), BASE).scheme, null, `받은 값: ${JSON.stringify(bad)}`);
  }
});

test("K15 ★ 문 상태가 대상 아님이어도 스킴은 준다 — 그 밖의 칸은 «대상 아님» 그대로", () => {
  for (const g of [undefined, null, "locked"]) {
    assert.deepEqual(appGateView(answer({ app_gate: g, app_link_scheme: "lively-qa" }), BASE), { ...NO_APP_GATE, scheme: "lively-qa" }, `app_gate=${String(g)}`);
  }
  assert.equal(NO_APP_GATE.scheme, null, "못 읽음 · 알릴 곳 없음은 스킴도 없다");
});

//  운영 모양 — 허브(workspace_hub_url)는 app.lvly.io, 계정 화면은 lvly.io(#6051). 여기서는 example.test 로 같은 꼴을 만든다.
const ACC = "https://example.test";
const accAnswer = (over: Record<string, unknown> = {}): Record<string, unknown> => answer({
  app_open_url: `${ACC}/get-app?ws=${WS.id}`, app_launch_url: `${ACC}/app/open?ws=${WS.id}`,
  app_download: { base: `${ACC}/dl/desktop`, progress: `${ACC}/dl/progress` }, ...over,
});

test("K16 ★ 계정 화면이 허브의 상위 도메인에 있다(#6051 — app.lvly.io → lvly.io) — 그 주소의 «앱에서 열기» · 바로 열기 · 받기를 그대로 쓴다", () => {
  const v = appGateView(accAnswer(), BASE);
  assert.equal(v.open_url, `${ACC}/get-app?ws=${WS.id}`, "★ «앱에서 열기» 를 버리고 허브의 기본 주소(워크스페이스 없이)로 보낸다");
  assert.equal(v.launch_url, `${ACC}/app/open?ws=${WS.id}`, "★ 바로 여는 주소를 버렸다 — [라이블리 열기] 가 앱 대신 계정 화면으로 간다");
  assert.deepEqual(v.download, { base: `${ACC}/dl/desktop`, progress: `${ACC}/dl/progress` }, "★ 받기 주소를 버렸다 — 원본에서 바로 받아 % 가 안 뜬다");
  assert.equal(trustedCpOrigin(`${ACC}/dl/desktop`, BASE), ACC);
  assert.equal(trustedCpOrigin(`${BASE}/dl/desktop`, BASE), BASE, "같은 출처(옛 한 주소 계정 서버)");
  assert.equal(trustedCpOrigin("http://127.0.0.1:9090/get-app", "http://127.0.0.1:9090"), "http://127.0.0.1:9090", "로컬 개발 · e2e 의 한 주소");
});

test("K17 ★ 믿는 출처의 경계 — 상위 도메인이 아니면 버린다(다른 곳으로 보내거나 다른 곳에서 받게 하지 않는다)", () => {
  const bads: [string, string][] = [
    ["https://ws1.app.example.test", "하위 도메인 — 워크스페이스 · 프리뷰 서버가 도는 자리"],
    ["https://admin.example.test", "옆 도메인"],
    ["https://test", "점 없는 이름"],
    ["https://ample.test", "글자만 겹치는 이름(app.ex|ample.test)"],
    ["https://xexample.test", "앞에 글자가 붙은 이름"],
    ["http://example.test", "프로토콜이 다르다"],
    ["https://example.test:8443", "포트가 다르다"],
    ["https://u:p@example.test", "사용자 정보가 붙었다"],
  ];
  for (const [o, why] of bads) {
    assert.equal(trustedCpOrigin(`${o}/app/open`, BASE), null, why);
    const v = appGateView(answer({ app_open_url: `${o}/get-app?ws=1`, app_launch_url: `${o}/app/open?ws=1`, app_download: { base: `${o}/dl/desktop`, progress: `${o}/dl/progress` } }), BASE);
    assert.equal(v.open_url, `${BASE}/get-app`, `여는 주소 · ${why}`);
    assert.equal(v.launch_url, null, `바로 열기 · ${why}`);
    assert.equal(v.download, null, `받기 · ${why}`);
  }
  assert.equal(trustedCpOrigin("http://0.0.1:9090/app/open", "http://127.0.0.1:9090"), null, "허브가 IP 면 같은 주소만");
  assert.equal(trustedCpOrigin("not a url", BASE), null);
  assert.equal(trustedCpOrigin(`${ACC}/x`, "not a url"), null);
  //  받은 양은 받기를 중계한 서버의 메모리에 있다 — 둘의 출처가 다르면 % 를 못 읽는다
  assert.equal(appGateView(accAnswer({ app_download: { base: `${ACC}/dl/desktop`, progress: `${BASE}/dl/progress` } }), BASE).download, null, "받기와 받은 양 읽기의 출처가 다르다");
  assert.equal(appGateView(accAnswer({ app_download: { base: `${BASE}/dl/desktop`, progress: `${ACC}/dl/progress` } }), BASE).download, null, "받기와 받은 양 읽기의 출처가 다르다(반대)");
  //  상위 도메인이어도 정해진 경로가 아니면 버린다
  assert.equal(appGateView(accAnswer({ app_launch_url: `${ACC}/login?to=/app/open` }), BASE).launch_url, null);
  assert.equal(appGateView(accAnswer({ app_open_url: `${ACC}/get-appx` }), BASE).open_url, `${BASE}/get-app`);
});

test("K6 질의가 없는 «앱에서 열기» 주소도 받는다(경계 — 정확히 그 경로)", () => {
  assert.equal(appGateView(answer({ app_open_url: `${BASE}/get-app` }), BASE).open_url, `${BASE}/get-app`);
});

test("K7 서버 주소 끝의 / 는 결과를 바꾸지 않는다", () => {
  assert.deepEqual(appGateView(answer(), `${BASE}/`), appGateView(answer(), BASE));
  assert.equal(appGateView(answer({ app_open_url: "x" }), `${BASE}///`).open_url, `${BASE}/get-app`);
});

test("K8 서버 주소가 비면 여는 주소는 없다 — 상태와 다른 칸은 그대로다", () => {
  const v = appGateView(answer(), "");
  assert.equal(v.open_url, null);
  assert.equal(v.state, "pending");
  assert.deepEqual(v.workspace, WS);
});

test("K9 워크스페이스가 없거나 모양이 아니면 null — 상태는 그대로 준다(잠금은 워크스페이스 이름에 달려 있지 않다)", () => {
  for (const w of [undefined, null, "ws", { id: "", name: "x" }, { id: 7, name: "x" }, { id: "a" }]) {
    const v = appGateView(answer({ workspace: w }), BASE);
    assert.equal(v.workspace, null, JSON.stringify(w));
    assert.equal(v.state, "pending");
  }
});

test("K10 ★ 초대할 수 있는 것은 관리자(owner)뿐 — 역할이 없거나 모르는 값이면 못 한다", () => {
  for (const r of [undefined, null, "", "member", "admin", "OWNER"]) assert.equal(appGateView(answer({ role: r }), BASE).can_invite, false, `role=${String(r)}`);
});

// ── K11 배선 ─────────────────────────────────────────────────────────────────
const here = path.dirname(fileURLToPath(import.meta.url));
const srcOf = (f: string): string => {
  const p = [path.join(here, f), path.join(here, "../../../src/capabilities/delivery", f)].find(existsSync);
  assert.ok(p, `${f} 를 찾지 못했다`);
  return readFileSync(p!, "utf8");
};
const between = (s: string, a: string, b: string): string => {
  const i = s.indexOf(a); assert.ok(i >= 0, `없음: ${a}`);
  const j = s.indexOf(b, i + a.length); assert.ok(j > i, `없음: ${b}`);
  return s.slice(i, j);
};

test("K11 ★ 못 읽으면 잠그지 않는다 — 알릴 곳이 없으면(셀프호스트) 부르지 않고, 조회가 실패해도 던지지 않고 «대상 아님» 을 준다", () => {
  const body = between(srcOf("managed-cp.ts"), "export async function readAppGate(", "\n}\n");
  assert.match(body, /const t = await resolveCpTarget\(user, \{ optional: true \}\);\s*if \(!t\) return NO_APP_GATE;/);
  assert.match(body, /const \[r, team\] = await Promise\.all\(\[callCp<unknown>\(t, "\/api\/tenant\/membership", \{\}, \{ timeoutMs: [\d_]+ \}\), teamOnboardingOn\(\)\]\);\s*const view = appGateView\(r, t\.base\);/);
  //  팀 온보딩 표시 — 문 대상일 때만 싣는다. 이 칸이 없거나 거짓이면 화면은 일반 얼굴이다(scripts/app-gate-modal.test.mjs T1 · T2)
  assert.match(body, /return view\.state \? \{ \.\.\.view, team \} : view;/);
  assert.match(body, /\} catch \(err\) \{[\s\S]*return NO_APP_GATE;\s*\}/);
  //  부르는 것도, 답을 고르는 것도 try 안이다 — 밖에 있으면 계정 서버가 죽은 날 화면 부팅이 500 을 받는다
  assert.ok(body.indexOf("try {") < body.indexOf("resolveCpTarget("), "resolveCpTarget 이 try 밖에 있다");
});

test("K11b 창구 — GET /api/ui/me/app-gate 는 로그인부터 보고, 판정은 한 곳(readAppGate)에 맡긴다. 에이전트 도구로는 내지 않는다", () => {
  const body = between(srcOf("welcome.ts"), 'restRead("me_app_gate"', "  // ── ④ 반영");
  assert.match(body, /\[\{ method: "GET", paths: \["\/api\/ui\/me\/app-gate"\], parse: \(\) => \(\{\}\) \}\]/);
  const login = body.indexOf("if (!user?.userId) throw new HttpError(401");
  assert.ok(login >= 0, "로그인 확인이 없다");
  assert.ok(login < body.indexOf("readAppGate(user)"), "로그인 확인이 조회보다 뒤에 있다");
  assert.match(body, /return readAppGate\(user\);\s*\}, false, \{\}\),/);
});
