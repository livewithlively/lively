// [외부 앱 연결] 목록 한 줄 · 상세 길 칸의 말(web/lib/connect-routes-view.ts) — 값으로 지킨다(#4970 PR-B).
//
//  사양 — 서버가 고른 길(org_connect_status routes · recommended · blocked_before)을 사람 말과 단추 하나로 옮긴다.
//   V1  상태를 못 읽음(error · routes=null)        → «불러오지 못했어요» · 자세히 · 묶음 err
//   V2  길이 없음(recommended=-1)                 → 할 일 없음
//   V3~V5 모으는 중(라이블리 앱 · 개인 토큰) · Claude 커넥터 연결됨 → 관리 · 묶음 on
//   V6~V7 범위만 남음 · 다시 로그인                 → 정할 것이 남음(half)
//   V8  앱 등록(관리자)                            → [앱 등록] · 걸리는 시간
//   V9~V11 연결 전 — 라이블리 앱 [연결] · 개인 토큰 [토큰 넣기] · Claude [Claude로 연결] / 로그인 없음 [Claude 로그인]
//   V12 관리자에게 — 앱 미등록 / 수집 켜기           → 서로 다른 말
//   V13 준비 중 · 꺼짐                              → 할 일 없음
//   V14~V15 앞의 막힌 길 한 줄 · 여럿이면 잇는다
//   V16 요약 개수 · V17 앱 등록 값(빠진 칸 · 공백 · 선택 칸) · V18 키 파일 판별 · V19 공개 주소가 이 컴퓨터 자신인가 · V20 상세 길 순서 · V21 상세 상태 말
//   K1  계약 — 서버 판정(dist/org/connect-routes.js)이 낼 수 있는 모든 길·상태에 말과 단추가 있다
import { strict as assert } from "node:assert";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let pass = 0;
const eq = (got, want, what) => { assert.deepEqual(got, want, what); pass++; };
const ok = (cond, what) => { assert.ok(cond, what); pass++; };

const V = await import(join(root, "public/app/lib/connect-routes-view.js"));
ok(typeof V.rowView === "function" && typeof V.regValues === "function" && typeof V.routeBlurb === "function", "W0 배선 — 판정을 불러왔다");

const app = (o) => ({ app: "slack", label: "슬랙", app_ready: true, routes: [], recommended: -1, blocked_before: [], ...o });
const pick = (v) => [v.button, v.bucket];

// V1
eq(pick(V.rowView(app({ error: "조회 실패", routes: null, recommended: null, blocked_before: null }))), [null, "err"], "V1 못 읽음");
eq(V.rowView(app({ routes: null })).word, "상태를 불러오지 못했습니다", "V1 routes=null 도 못 읽음");
// V2
eq(pick(V.rowView(app({ routes: [], recommended: -1 }))), [null, "soon"], "V2 길 없음");
// V3~V5
eq(V.rowView(app({ routes: [{ kind: "app", state: "collecting" }], recommended: 0 })).word, "라이블리 앱으로 모으는 중", "V3");
eq(V.rowView(app({ routes: [{ kind: "app", state: "connect" }, { kind: "token", state: "collecting" }], recommended: 1 })).word, "개인 토큰으로 모으는 중", "V4");
const v5 = V.rowView(app({ routes: [{ kind: "app", state: "connect" }, { kind: "ai", state: "connected", ai_app: "slack" }], recommended: 1 }));
eq([v5.word, ...pick(v5)], ["Claude 커넥터로 연결됨", null, "on"], "V5");
// V6~V7
const collectOff = V.rowView(app({ routes: [{ kind: "app", state: "set_scope" }], recommended: 0 }));
eq([collectOff.word, collectOff.button, collectOff.bucket, collectOff.collectionOff], ["연결됨 · 수집 꺼짐", "수집 설정", "half", true], "V6");
eq(pick(V.rowView(app({ routes: [{ kind: "ai", state: "reconnect" }], recommended: 0 }))), ["다시 연결", "half"], "V7");
// V7b (#6921) 저장한 토큰을 앱이 거절했거나 아직 확인하지 못했다 — 연결됨이라 하지 않고, 두 경우를 다른 말로 한다
for (const [check, word, button] of [["rejected", "토큰을 다시 입력해 주세요", "토큰 다시 넣기"], ["unchecked", "아직 확인하지 못했어요", "다시 확인"]]) {
  const route = { kind: "token", state: "reconnect", token_check: check, token_note: "서버의 말" };
  const v = V.rowView(app({ routes: [route], recommended: 0 }));
  eq([v.word, v.button, v.bucket, v.tokenCheck, v.collectionOff], [word, button, "half", check, undefined], `V7b 목록 — ${check}`);
  eq([V.connectHeadWord(route), V.routeStateText(route, { label: "피그마" }), V.routeLinked(route)], [word, "서버의 말", false], `V7b 상세 — ${check}`);
  eq(V.tokenCheckOf({ token_check: { state: check } }), check, `V7b 칸의 기록 — ${check}`);
}
eq([{}, null, { token_check: { state: "ok" } }, { token_check: { state: "untested" } }].map(V.tokenCheckOf), [null, null, null, null], "V7b 연결로 세는 토큰");
// V8
const v8 = V.rowView(app({ app_ready: false, routes: [{ kind: "app", state: "register" }], recommended: 0, registration: { minutes: 5 } }));
eq([v8.word, ...pick(v8)], ["라이블리 앱 등록부터 합니다(약 5분)", "앱 등록", "off"], "V8");
// V9~V11
eq(pick(V.rowView(app({ routes: [{ kind: "app", state: "connect" }], recommended: 0 }))), ["연결", "off"], "V9");
eq(pick(V.rowView(app({ routes: [{ kind: "token", state: "connect" }], recommended: 0 }))), ["토큰 넣기", "off"], "V10");
eq(V.rowView(app({ routes: [{ kind: "ai", state: "connect", ai_app: "slack" }], recommended: 0 })).button, "Claude로 연결", "V11 Claude로 연결");
eq(V.rowView(app({ routes: [{ kind: "ai", state: "connect", ai_app: "slack", needs: "claude_login" }], recommended: 0 })).button, "Claude 로그인", "V11 로그인부터");
// V12
const unreg = V.rowView(app({ app_ready: false, routes: [{ kind: "app", state: "ask_admin" }], recommended: 0 }));
const noCollect = V.rowView(app({ app_ready: true, routes: [{ kind: "app", state: "ask_admin" }], recommended: 0 }));
ok(unreg.word !== noCollect.word && /등록/.test(unreg.word) && /수집/.test(noCollect.word), "V12 앱 미등록 ≠ 수집 켜기");
eq(pick(unreg), [null, "soon"], "V12 남이 할 일 — 내 단추 없음(상세가 부탁할 말을 준다)");
// V13
eq(pick(V.rowView(app({ routes: [{ kind: "app", state: "preparing" }], recommended: 0 }))), [null, "soon"], "V13 준비 중");
eq(pick(V.rowView(app({ routes: [{ kind: "ai", state: "off", off_reason: "blocked" }], recommended: 0 }))), [null, "soon"], "V13 꺼짐");
ok(V.rowView(app({ routes: [{ kind: "ai", state: "off", off_reason: "unknown" }], recommended: 0 })).word !== V.rowView(app({ routes: [{ kind: "ai", state: "off", off_reason: "blocked" }], recommended: 0 })).word, "V13 못 읽음 ≠ 관리자가 끔(관리자가 껐다고 말하지 않는다)");
ok(!/관리자/.test(V.routeStateText({ kind: "ai", state: "off", off_reason: "unknown" }, { label: "슬랙", app_ready: true })), "V13 못 읽음 상세 말에 «관리자» 가 없다");
// V14~V15
const v14 = V.rowView(app({ app_ready: false, routes: [{ kind: "app", state: "preparing" }, { kind: "ai", state: "connect", ai_app: "slack" }], recommended: 1, blocked_before: [0] }));
eq(v14.blockedNote, "라이블리 앱은 라이블리가 준비하고 있습니다", "V14 앞의 막힌 길");
eq(V.rowView(app({ routes: [{ kind: "ai", state: "connect" }], recommended: 0, blocked_before: [] })).blockedNote, null, "V14 막힌 길 없음");
const v15 = V.rowView(app({ app_ready: false, routes: [{ kind: "app", state: "ask_admin" }, { kind: "ai", state: "off", off_reason: "blocked" }, { kind: "token", state: "connect" }], recommended: 2, blocked_before: [0, 1] }));
eq(v15.blockedNote, "라이블리 앱은 관리자가 먼저 등록해야 합니다 · Claude 커넥터는 이 워크스페이스에서 쓰지 않습니다", "V15 여럿");
eq(V.rowView(app({ routes: [{ kind: "token", state: "connect" }], recommended: 0, blocked_before: [5] })).blockedNote, null, "V15 없는 자리는 무시");
// V16
eq(V.rowSummary([
  app({ routes: [{ kind: "app", state: "collecting" }], recommended: 0 }),
  app({ routes: [{ kind: "app", state: "set_scope" }], recommended: 0 }),
  app({ routes: [{ kind: "token", state: "connect" }], recommended: 0 }),
  app({ routes: [{ kind: "app", state: "preparing" }], recommended: 0 }),
  app({ routes: null, error: "x" }),
]), { on: 1, half: 1, off: 1, soon: 1, err: 1 }, "V16 요약");
// V17
const fields = [{ key: "client_id", label: "Client ID", secret: false }, { key: "client_secret", label: "Client Secret", secret: true }, { key: "note", label: "메모", secret: false, optional: true }];
eq(V.regValues(fields, { client_id: " a ", client_secret: "b" }), { ok: true, values: { client_id: "a", client_secret: "b" } }, "V17 공백 떼기 · 선택 칸 비움");
eq(V.regValues(fields, { client_id: "a", client_secret: "   " }), { ok: false, missing: "Client Secret" }, "V17 공백뿐 = 빠짐");
eq(V.regValues(fields, { client_secret: "b" }), { ok: false, missing: "Client ID" }, "V17 없음");
// V18 — 키 파일
const pem = (k) => `-----BEGIN ${k}-----\nMIIabc\n-----END ${k}-----\n`;
ok(V.looksLikePrivateKey(pem("RSA PRIVATE KEY")), "V18 깃허브 키(.pem)");
ok(V.looksLikePrivateKey(pem("PRIVATE KEY")), "V18 PKCS8");
ok(!V.looksLikePrivateKey(pem("CERTIFICATE")), "V18 인증서는 아니다");
ok(!V.looksLikePrivateKey(pem("PUBLIC KEY")), "V18 공개 키는 아니다");
ok(!V.looksLikePrivateKey("-----BEGIN RSA PRIVATE KEY-----\nMII"), "V18 잘린 키");
// V19 — 공개 주소가 이 컴퓨터 자신인가(그대로 저장하면 다른 사람이 못 돌아온다) · 사내망 주소는 막지 않는다
for (const u of ["http://localhost:8080", "http://127.0.0.1:3000", "http://[::1]:80", "http://0.0.0.0", "http://app.localhost"]) ok(V.looksLoopbackAddress(u), `V19 ${u} — 이 컴퓨터`);
for (const u of ["https://lively.acme.com", "http://10.0.0.5", "http://192.168.1.10:8080", "https://lively.corp.local", "not a url"]) ok(!V.looksLoopbackAddress(u), `V19 ${u} — 막지 않는다`);
// V20
eq(V.routeOrder({ routes: [{ kind: "app", state: "preparing" }, { kind: "ai", state: "connect" }], recommended: 1 }),
  { first: { kind: "ai", state: "connect" }, rest: [{ kind: "app", state: "preparing" }] }, "V20 권하는 길 먼저 · 나머지 순서 그대로");
eq(V.routeOrder({ routes: [{ kind: "app", state: "preparing" }], recommended: -1 }).first, null, "V20 권하는 길 없음");
// V21
ok(/등록.*약 5분/.test(V.routeStateText({ kind: "app", state: "register" }, { label: "슬랙", app_ready: false, registration: { who: "슬랙 관리자", minutes: 5 } })), "V21 앱 등록 — 등록하면 연결 · 몇 분");
ok(!/\(가\)|\(를\)/.test(V.routeStateText({ kind: "app", state: "register" }, { label: "깃허브", app_ready: false, registration: { who: "깃허브 조직 Owner", minutes: 10 } })), "V21 영어로 끝나는 이름에도 «이(가)» 자국이 없다");
ok(/라이블리에서 Claude에/.test(V.routeStateText({ kind: "ai", state: "connect", needs: "claude_login" }, { label: "슬랙", app_ready: true })), "V21 로그인부터");
ok(/Claude에서 Slack 커넥터를 연결하면/.test(V.routeStateText({ kind: "ai", state: "connect", ai_app: "slack" }, { label: "슬랙", app_ready: true })), "V21 Claude에서 연결(커넥터 이름)");
ok(/Gmail 커넥터/.test(V.routeStateText({ kind: "ai", state: "connect", ai_app: "gmail" }, { label: "구글", app_ready: true })) && !/구글을/.test(V.routeStateText({ kind: "ai", state: "connect", ai_app: "gmail" }, { label: "구글", app_ready: true })), "★V21 구글의 Claude 길은 «Gmail» 커넥터라고 말한다(드라이브를 연결한 사람이 헛걸음하지 않게)");
ok(/Gmail 커넥터로 모읍니다/.test(V.routeBlurb({ kind: "ai", state: "connect", ai_app: "gmail" }, "구글")), "V21 길 설명도 커넥터 이름 · «구글으로» 같은 조사 없음");
// ── (#5999) 구성원 토큰으로 모으는 앱은 연결한 사람이 보는 것을 모은다 — «한 사람이 연결하면 다 같이» 는 워크스페이스 단위 연결(노션)만 ──
ok(/내가 볼 수 있는 것을 모읍니다/.test(V.routeBlurb({ kind: "app", state: "connect" }, "슬랙", "slack"))
  && /각자 연결하면/.test(V.routeBlurb({ kind: "app", state: "connect" }, "깃허브", "github")), "V22 라이블리 앱 길 설명 — 사람마다 모은다");
ok(/한 사람이 연결하면 워크스페이스가 함께 모읍니다/.test(V.routeBlurb({ kind: "app", state: "connect" }, "노션", "notion")), "V22b 노션은 워크스페이스 단위 연결 그대로");
// ── (#5999 결정 6) 관리자의 «연결 방식» 칸 — 길이 둘 이상이고 바꿀 수 있는 사람에게만 ──
eq(V.routeChoiceView({ route_choice: { kinds: ["app", "token"], pref: null, can_set: true } }),
  { value: "auto", options: [{ value: "auto", text: "자동. 지금 쓸 수 있는 방법 중 권장하는 것을 씁니다" }, { value: "app", text: "라이블리 앱" }, { value: "token", text: "개인 토큰" }] }, "V23 정하지 않았으면 자동 · 고를 수 있는 길은 그 앱이 가진 것");
eq(V.routeChoiceView({ route_choice: { kinds: ["app", "token"], pref: "token", can_set: true } }).value, "token", "V23b 정한 길이 보인다");
eq(V.routeChoiceView({ route_choice: { kinds: ["app", "token"], pref: null, can_set: false } }), null, "V23c 구성원에게는 칸이 없다 — 선택지를 내밀지 않는다");
eq(V.routeChoiceView({ route_choice: { kinds: ["token"], pref: null, can_set: true } }), null, "V23d 길이 하나뿐인 앱은 정할 것이 없다");
eq(V.routeChoiceView({}), null, "V23e 옛 서버(칸 없음)는 그리지 않는다");
eq(V.routeChoiceView({ route_choice: { kinds: ["app", "token"], pref: "mcp", can_set: true } }).value, "auto", "V23f 그 앱에 없는 값이면 자동으로 읽는다");
// ── (#5999 결정 4) 상세 «연결» 칸 — 길 이름이 아니라 «연결됐나» 를 말한다 · 이미 이어졌나의 잣대 ──
{
  const want = { collecting: "연결됨", set_scope: "연결됨", connected: "연결됨", connect: "아직 연결 전", reconnect: "다시 연결이 필요합니다",
    register: "앱 등록부터 합니다", ask_admin: "관리자가 먼저 해야 합니다", preparing: "준비 중", off: "쓰지 않습니다" };
  for (const [state, word] of Object.entries(want)) eq(V.connectHeadWord({ kind: "app", state }), word, `V24 연결 칸 머리말 — ${state}`);
  ok(!Object.values(want).some((w) => /라이블리 앱|개인 토큰/.test(w)), "V24b 머리말에 길 이름이 없다 — 사람이 고를 것이 없는 이름을 내밀지 않는다");
  eq(["collecting", "set_scope", "connected"].map((state) => V.routeLinked({ state })), [true, true, true], "V25 이어진 상태");
  eq(["connect", "reconnect", "register", "ask_admin", "preparing", "off"].map((state) => V.routeLinked({ state })), [false, false, false, false, false, false],
    "V25b 이어지지 않은 상태 — 다시 연결이 필요한 것도 «이어짐» 이 아니다");
  eq([V.routeLinked(null), V.routeLinked(undefined)], [false, false], "V25c 길이 없으면 이어지지 않은 것");
}

// V22 (#5040) 자동 수집 멈춤 — 수집기는 켜져 있는데 주기 잡이 연속 실패로 꺼졌다. «모으는 중» 이라 말하면 거짓이다(셀프호스트 이틀).
{
  const stalled = V.rowView(app({ routes: [{ kind: "app", state: "collecting", stalled: true }], recommended: 0 }));
  eq([stalled.bucket, !!stalled.button], ["half", true], "V22 멈춤 — 할 일이 남은 묶음 · 단추가 있다");
  ok(/멈췄습니다/.test(stalled.word) && !/모으는 중/.test(stalled.word), "V22 목록 말이 «모으는 중» 이 아니라 멈춤");
  ok(/멈췄습니다/.test(V.routeStateText({ kind: "app", state: "collecting", stalled: true }, { label: "슬랙", app_ready: true })), "V22 상세 말도 멈춤");
  const live = V.rowView(app({ routes: [{ kind: "app", state: "collecting" }], recommended: 0 }));
  eq([live.bucket, live.button, live.word], ["on", null, "라이블리 앱으로 모으는 중"], "V22 멈춤 표시가 없으면 종전 그대로");
  eq(V.routeStateText({ kind: "app", state: "collecting" }, { label: "슬랙", app_ready: true }), "모으고 있습니다.", "V22 상세 말 종전 그대로");
}

// K1 — 서버 판정이 낼 수 있는 모든 길·상태에 말과 단추가 있다(웹이 모르는 상태가 생기면 여기서 터진다).
const R = await import(join(root, "dist/org/connect-routes.js"));
const B = [true, false];
const seen = new Set();
for (const ready of B) for (const heldBy of ["lively", "workspace"]) for (const canRegister of B) for (const canCollect of B) for (const meConnected of B) for (const collecting of B)
  for (const policy of ["allowed", "blocked", "unknown"]) for (const mine of [null, "connected", "needs-auth", "failed", "pending", "removed"]) for (const login of [null, false, true])
    for (const tk of [null, { canCollect, meConnected, collecting }]) {
      const d = R.decideRoutes({ app: { ready, heldBy, canRegister, canCollect, meConnected, collecting }, ai: { aiApp: "slack", policy, mine, login }, ...(tk ? { token: tk } : {}) });
      for (let i = 0; i < d.routes.length; i++) {
        const v = V.rowView({ app: "slack", label: "슬랙", app_ready: ready, routes: d.routes, recommended: i, blocked_before: d.blocked_before, registration: { minutes: 5, who: "관리자" } });
        const r = d.routes[i];
        seen.add(`${r.kind}:${r.state}${r.needs ? ":" + r.needs : ""}`);
        assert.ok(v.word && v.word.length > 0 && !/undefined/.test(v.word), `K1 ${r.kind}:${r.state} 말`);
        assert.ok(V.routeStateText(r, { label: "슬랙", app_ready: ready, registration: { minutes: 5, who: "관리자" } }), `K1 ${r.kind}:${r.state} 상세 말`);
      }
    }
ok(seen.size >= 15, `K1 서버가 낸 길·상태 ${seen.size}가지 전부에 말이 있다`);

// ── D (#5999 · 2026-12-12 상민 «로그인해야 하는 앱을 프론트에 보여주고 로그인받고») AI 없이 바로 연결할 수 있는 앱 ──
//  D1 ★ 로그인형 다섯 앱 · 권하는 길이 라이블리 앱 길 · 그 길이 지금 시작할 수 있을 때(connect · reconnect)만 참
//  D2 ★ 앱 등록이 먼저(register) · 준비 중(preparing) · 관리자 몫(ask_admin) · 이미 이어짐(collecting · set_scope)이면 거짓 — AI 가 맡거나 할 일이 없다
//  D3 ★ 권하는 길이 토큰 · Claude 커넥터면 거짓(앱 길이 뒤에 있어도) · 권하는 길이 없으면 거짓
//  D4 대상이 아닌 앱(피그마 · 클릭업 · 깃랩) · 못 읽은 앱(error) · 빈 값은 거짓
{
  const A = (app, routes, recommended = 0, extra = {}) => ({ app, label: app, app_ready: true, routes, recommended, blocked_before: [], ...extra });
  for (const app of ["slack", "notion", "linear", "google", "outlook", "github"]) {
    assert.equal(V.directConnect(A(app, [{ kind: "app", state: "connect" }])), true, `★ D1 ${app} 연결 전인데 바로 연결이 아니다`);
    assert.equal(V.directConnect(A(app, [{ kind: "app", state: "reconnect" }])), true, `D1 ${app} 다시 로그인`);
  }
  for (const st of ["register", "preparing", "ask_admin", "collecting", "set_scope", "connected", "off"]) {
    assert.equal(V.directConnect(A("slack", [{ kind: "app", state: st }])), false, `★ D2 앱 길이 ${st} 인데 허용 화면을 바로 열려 한다`);
  }
  assert.equal(V.directConnect(A("slack", [{ kind: "app", state: "preparing" }, { kind: "ai", state: "connect" }], 1)), false, "★ D3 권하는 길이 Claude 커넥터인데 바로 연결이라 한다");
  assert.equal(V.directConnect(A("linear", [{ kind: "token", state: "connect" }, { kind: "app", state: "connect" }], 0)), false, "★ D3 권하는 길이 토큰인데 바로 연결이라 한다");
  assert.equal(V.directConnect(A("linear", [{ kind: "token", state: "connect" }, { kind: "app", state: "connect" }], 1)), true, "D3 권하는 길(둘째)이 앱 길이면 참");
  assert.equal(V.directConnect(A("slack", [{ kind: "app", state: "connect" }], null)), false, "D3 권하는 길이 없다");
  for (const app of ["figma", "clickup", "gitlab", "zotero"]) assert.equal(V.directConnect(A(app, [{ kind: "app", state: "connect" }])), false, `★ D4 ${app} 은 대상이 아니다`);
  assert.equal(V.directConnect(A("slack", [{ kind: "app", state: "connect" }], 0, { error: "못 읽음" })), false, "D4 못 읽은 앱");
  assert.equal(V.directConnect(A("slack", null)), false);
  assert.equal(V.directConnect(null), false);
  ok(true, "D 바로 연결할 수 있는 앱 — 로그인형 다섯 앱 · 권하는 길이 지금 시작할 수 있는 라이블리 앱 길일 때만");
}

// ── (#5999 · 2026-12-14 상민 «구글 같은 애가 클로드 커넥터로 되는 것처럼 챗지피티도») ChatGPT 길 — ai 길의 이름이 제공자로 갈린다 ──
// 엣지 표(길 × 상태 → 말):
//  X1 ★ Claude 길(provider 칸 없음)의 말은 한 글자도 바뀌지 않는다 — 목록 한 줄 · 상세 상태 · 길 설명 · 막힌 길 한 마디
//  X2 ★ ChatGPT 길(provider chatgpt)의 말은 ChatGPT 이름으로 — 어느 상태에도 «Claude» · 실행 프로그램 이름(Codex)이 없다
//  X3 ★ 아직 모으지 못하는 길 — 연결됨이면 «모으기는 준비 중 · 수집은 아직 시작되지 않아요», 연결 전이면 «연결은 지금 해 둘 수 있어요» · 꺼진 길 · 모을 수 있는 길은 줄이 없다
//  X4 ChatGPT 길이 목록 줄에 서더라도(지금 서버는 권하지 않는다) «모을 수 있어요» · «모으는 중» 이라 하지 않는다
//  X4b (#6533) 모을 수 있는 앱(지메일 · 슬랙)은 무엇을 모으는지 그 앱의 말로 — 슬랙 줄에 «지메일» 이 나오지 않는다
//  X5 ChatGPT 앱 확인의 사유 · 건너뜀 → 사람 말(내부 코드가 새지 않는다)
//  X6 계약 — 서버가 낼 수 있는 ChatGPT 길 전부(dist chatgptRoute)에 말이 있다 · 상세의 길 순서에서 «다른 길» 로 선다
{
  const claude = (state, o = {}) => ({ kind: "ai", state, ai_app: "gmail", ...o });
  const gpt = (state, o = {}) => ({ kind: "ai", provider: "chatgpt", state, ai_app: "gmail", ...o });
  const A = { label: "구글", app_ready: false };
  const row = (r) => V.rowView({ app: "google", label: "구글", app_ready: false, routes: [{ kind: "app", state: "preparing" }, r], recommended: 1, blocked_before: [0] });

  // X1 — 고치기 전 글자 그대로(이 표가 종전 문구의 대조 행이다)
  eq([row(claude("connected")).word, row(claude("connected")).button], ["Claude 커넥터로 연결됨", null], "X1 목록 — 연결됨");
  eq([row(claude("connect")).word, row(claude("connect")).button], ["Claude에 연결해 둔 앱으로 모을 수 있습니다", "Claude로 연결"], "X1 목록 — 연결 전");
  eq([row(claude("connect", { needs: "claude_login" })).word, row(claude("connect", { needs: "claude_login" })).button], ["Claude 로그인부터 하면 모을 수 있습니다", "Claude 로그인"], "X1 목록 — 로그인부터");
  eq([row(claude("reconnect")).word, row(claude("reconnect")).button], ["Claude 커넥터: 다시 로그인해야 합니다", "다시 연결"], "X1 목록 — 다시 로그인");
  eq(V.routeStateText(claude("connected"), A), "Claude에 Gmail 커넥터가 연결돼 있습니다.", "X1 상세 — 연결됨");
  eq(V.routeStateText(claude("reconnect"), A), "Claude에서 Gmail 커넥터에 다시 로그인해야 합니다.", "X1 상세 — 다시 로그인");
  eq(V.routeStateText(claude("connect"), A), "Claude에서 Gmail 커넥터를 연결하면 여기서 보입니다.", "X1 상세 — 연결 전");
  eq(V.routeStateText(claude("connect", { needs: "claude_login" }), A), "먼저 라이블리에서 Claude에 로그인해야 합니다. 라이블리가 그 로그인으로 Claude에 연결된 앱을 읽습니다.", "X1 상세 — 로그인부터");
  eq(V.routeBlurb(claude("connect"), "구글", "google"), "내가 Claude에 연결해 둔 Gmail 커넥터로 모읍니다. 내가 볼 수 있는 것만 모읍니다.", "X1 길 설명");
  eq(V.blockedWord(claude("off", { off_reason: "blocked" }), true), "Claude 커넥터는 이 워크스페이스에서 쓰지 않습니다", "X1 막힌 길");
  eq(V.blockedWord(claude("off", { off_reason: "unknown" }), true), "Claude 커넥터는 지금 확인하지 못했습니다", "X1 막힌 길(못 읽음)");
  eq([V.routeName(claude("connect")), V.aiBrand(claude("connect")), V.routeName({ kind: "app" }), V.routeName({ kind: "token" })], ["Claude 커넥터", "Claude", "라이블리 앱", "개인 토큰"], "X1 길 이름");
  eq([V.isChatgptRoute(claude("connect")), V.routeCollects(claude("connect")), V.routeSoonNote(claude("connected")), V.routeSoonNote(claude("connect"))], [false, true, null, null], "X1 Claude 길은 모을 수 있는 길 — «준비 중» 줄이 없다");

  // X2
  eq([V.routeName(gpt("connect")), V.aiBrand(gpt("connect")), V.isChatgptRoute(gpt("connect"))], ["ChatGPT 앱", "ChatGPT", true], "★ X2 길 이름이 제공자로 갈린다");
  eq(V.routeStateText(gpt("connected"), A), "ChatGPT에 Gmail 앱이 연결돼 있습니다.", "★ X2 상세 — 연결됨");
  eq(V.routeStateText(gpt("reconnect"), A), "ChatGPT에서 Gmail 앱에 다시 로그인해야 합니다.", "X2 상세 — 다시 로그인");
  eq(V.routeStateText(gpt("connect"), A), "ChatGPT에서 Gmail 앱을 연결하면 여기서 보입니다.", "X2 상세 — 연결 전");
  eq(V.routeStateText(gpt("connect", { needs: "chatgpt_login" }), A), "먼저 라이블리에서 ChatGPT에 로그인해야 합니다. 라이블리가 그 로그인으로 ChatGPT에 연결된 앱을 읽습니다.", "★ X2 상세 — ChatGPT 로그인부터");
  eq(V.routeBlurb(gpt("connect"), "구글", "google"), "내 ChatGPT 계정에 Gmail 앱을 연결하는 방법입니다. 내가 볼 수 있는 것만 읽습니다.", "X2 길 설명 — «모아요» 라 하지 않는다");
  eq(V.blockedWord(gpt("off", { off_reason: "blocked" }), true), "ChatGPT 앱은 이 워크스페이스에서 쓰지 않습니다", "X2 막힌 길");
  eq([row(gpt("reconnect")).word, row(gpt("reconnect")).button, row(gpt("reconnect")).bucket], ["ChatGPT: 다시 로그인해야 합니다", "다시 연결", "half"], "X2 목록 — 다시 로그인");
  eq([row(gpt("connect", { needs: "chatgpt_login" })).word, row(gpt("connect", { needs: "chatgpt_login" })).button], ["ChatGPT 로그인부터 하면 연결할 수 있습니다", "ChatGPT 로그인"], "★ X2 목록 — ChatGPT 로그인부터");
  eq(row(gpt("connect")).button, "ChatGPT로 연결", "★ X2 목록 — [ChatGPT로 연결]");
  eq(row(gpt("connected")).word.startsWith("ChatGPT로 연결됨"), true, "★ X2 목록 — ChatGPT로 연결됨");

  // X3
  eq(V.routeSoonNote(gpt("connected")), "ChatGPT로 자료를 모으는 기능은 준비 중입니다. 연결은 돼 있지만 수집은 아직 시작되지 않습니다.", "★ X3 연결됨인데 아직 모으지 못한다는 한 줄");
  eq(V.routeSoonNote(gpt("connect")), "ChatGPT로 자료를 모으는 기능은 준비 중입니다. 연결은 지금 해 둘 수 있습니다.", "★ X3 연결 전 — 연결은 해 둘 수 있다");
  eq(V.routeSoonNote(gpt("reconnect")), V.routeSoonNote(gpt("connect")), "X3 다시 로그인도 같은 줄");
  eq(V.routeSoonNote(gpt("connect", { needs: "chatgpt_login" })), V.routeSoonNote(gpt("connect")), "X3 로그인부터여도 같은 줄");
  eq([V.routeSoonNote(gpt("off", { off_reason: "blocked" })), V.routeSoonNote({ kind: "app", state: "connect" }), V.routeSoonNote({ kind: "token", state: "collecting" })], [null, null, null], "X3 꺼진 길 · 모을 수 있는 길에는 줄이 없다");
  eq(V.routeCollects(gpt("connected")), false, "★ X3 ChatGPT 길은 아직 모으지 못한다(가져오기 칸의 «연결을 마쳤나» 가 같은 잣대를 본다)");
  eq([V.routeCollects({ kind: "app" }), V.routeCollects({ kind: "token" }), V.routeCollects({ kind: "ai", provider: null })], [true, true, true], "X3 그 밖의 길은 모은다");

  // X2·X4 — ChatGPT 길의 어느 말에도 다른 AI 이름 · 실행 프로그램 이름 · 거짓 수집 말이 없다
  const said = [];
  for (const state of ["connected", "reconnect", "connect", "off"]) for (const needs of [undefined, "chatgpt_login"]) for (const off_reason of [undefined, "blocked", "unknown"]) {
    const r = gpt(state, { ...(needs ? { needs } : {}), ...(off_reason ? { off_reason } : {}) });
    const v = row(r);
    said.push(v.word, v.button || "", V.routeStateText(r, A), V.routeBlurb(r, "구글", "google"), V.routeSoonNote(r) || "", V.blockedWord(r, true) || "", V.routeName(r));
  }
  ok(said.every((w) => !/Claude|Codex|커넥터/.test(w)), `★ X2 ChatGPT 길의 말에 Claude · Codex · 커넥터가 섞였다 — ${said.find((w) => /Claude|Codex|커넥터/.test(w))}`);
  ok(said.every((w) => !/모을 수 있습니다|모으는 중|모으고 있습니다|모읍니다/.test(w)), `★ X4 ChatGPT 길이 모은다고 말한다 — ${said.find((w) => /모을 수 있습니다|모으는 중|모으고 있습니다|모읍니다/.test(w))}`);
  ok(said.every((w) => !/undefined|null/.test(w)), "X2 말에 undefined · null 이 없다");
  ok(/모으기는 준비 중/.test(row(gpt("connected")).word) && /모으기는 준비 중/.test(row(gpt("connect")).word), "★ X4 목록 줄에 서더라도 «모으기는 준비 중» 을 붙인다");

  // X4b
  const SL = { label: "슬랙", app_ready: true };
  const reads = (app, state) => ({ kind: "ai", provider: "chatgpt", state, ai_app: app, ai_collect: true });
  const slackRow = (r) => V.rowView({ app: "slack", label: "슬랙", app_ready: true, routes: [{ kind: "app", state: "connect" }, r], recommended: 1, blocked_before: [] });
  eq([row(reads("gmail", "collecting")).word, slackRow(reads("slack", "collecting")).word], ["ChatGPT로 지메일 모으는 중", "ChatGPT로 슬랙 모으는 중"], "★ X4b 목록 — 모으는 중");
  eq([V.routeStateText(reads("gmail", "collecting"), A), V.routeStateText(reads("slack", "collecting"), SL)], ["ChatGPT 계정으로 지메일 수집을 켰습니다.", "ChatGPT 계정으로 슬랙 수집을 켰습니다."], "★ X4b 상세 — 모으는 중");
  eq(V.routeBlurb(reads("gmail", "connected"), "구글", "google"), "내 ChatGPT 계정에 연결한 지메일에서 내 메일함을 모읍니다.", "X4b 길 설명 — 지메일");
  eq(V.routeBlurb(reads("slack", "connected"), "슬랙", "slack"), "내 ChatGPT 계정에 연결한 슬랙에서 내가 볼 수 있는 대화 가운데 고른 곳을 모읍니다.", "★ X4b 길 설명 — 슬랙");
  eq([V.chatgptWhat(reads("slack", "connected"), "슬랙"), V.chatgptWhat(reads("gmail", "connected"), "구글"), V.chatgptWhat({ ai_app: "constructor" }, "모르는 앱")], ["슬랙", "지메일", "모르는 앱"], "X4b 이름");
  eq([V.routeCollects(reads("slack", "connected")), V.routeSoonNote(reads("slack", "connected"))], [true, null], "X4b 모을 수 있는 길에는 «준비 중» 이 없다");
  //  계약 — 서버가 ChatGPT 로 모을 줄 아는 앱마다 화면의 말이 있다(앱을 더하고 말을 빠뜨리면 여기서 깨진다)
  const { COLLECT_APPS } = await import(new URL("../dist/org/collect/collect-plan.js", import.meta.url).href);
  for (const k of Object.keys(COLLECT_APPS.chatgpt)) ok(V.chatgptWhat({ ai_app: k }) !== "", `★ X4b ChatGPT 로 모으는 앱 «${k}» 에 화면의 말이 없다`);

  // X5
  eq(V.chatgptScanErrorText("not-logged-in"), "ChatGPT에 로그인되어 있지 않습니다. [AI 계정]에서 ChatGPT에 로그인해 주세요.", "X5 로그인 없음");
  eq(V.chatgptScanErrorText("api-key-login"), V.chatgptScanErrorText("not-chatgpt-login"), "X5 API 키 로그인 = ChatGPT 계정 로그인이 아니다");
  ok(/ChatGPT 워크스페이스/.test(V.chatgptScanErrorText("external-policy")), "X5 워크스페이스가 앱을 막음 — 누구에게 물을지");
  ok(/다시 로그인/.test(V.chatgptScanErrorText("login-expired")), "X5 만료");
  for (const e of ["not-logged-in", "not-chatgpt-login", "api-key-login", "login-expired", "external-policy", "no-cli", "timeout", "unconfirmed-empty", "probe-output", "app-server-exit-1", "", null, undefined]) {
    const w = V.chatgptScanErrorText(e);
    ok(w.length > 0 && !/Claude|Codex|codex|probe|exit/.test(w), `X5 사유 ${e} 의 말에 내부 이름이 샌다 — ${w}`);
  }
  eq(V.chatgptScanErrorText("no-such-code"), "확인하지 못했습니다.", "X5 모르는 사유는 뭉뚱그린다");
  eq(V.chatgptSkipText("switch-off"), "이 워크스페이스는 아직 ChatGPT 연결 방법을 쓰지 않습니다.", "X5 건너뜀 — 스위치 꺼짐");
  ok(/누구의 것인지/.test(V.chatgptSkipText("shared-home")), "X5 건너뜀 — 여럿이 쓰는 자리");
  ok(!/관리자가 정한 설정/.test(V.chatgptSkipText("policy-unknown")) && /관리자가 정한 설정/.test(V.chatgptSkipText("policy-off")), "X5 설정을 못 읽은 것을 «관리자가 껐다» 고 말하지 않는다");
  eq([V.chatgptSkipText(null), V.chatgptSkipText(""), V.chatgptSkipText("busy")], [null, null, null], "X5 건너뛰지 않았으면 말이 없다");

  // X6
  let n = 0;
  for (const policy of ["allowed", "blocked", "unknown"]) for (const mine of [null, "connected", "needs-auth", "failed", "pending", "unknown", "removed"]) for (const login of [null, false, true]) for (const connectUrl of [null, "https://chatgpt.com/apps/gmail/x"]) {
    const r = R.chatgptRoute({ aiApp: "gmail", policy, mine, login, connectUrl });
    ok(V.isChatgptRoute(r) && V.routeStateText(r, A).length > 0 && V.routeBlurb(r, "구글", "google").length > 0 && row(r).word.length > 0, `X6 ${r.state} 말`);
    n++;
  }
  const d = R.decideRoutes({ app: { ready: false, heldBy: "lively", canRegister: false, canCollect: true, meConnected: false, collecting: false }, ai: { aiApp: "gmail", policy: "allowed", mine: "connected" },
    chatgpt: { aiApp: "gmail", policy: "allowed", mine: null } });
  const ord = V.routeOrder({ routes: d.routes, recommended: d.recommended });
  eq([ord.first.provider ?? null, ord.rest.map((r) => r.provider ?? r.kind)], [null, ["app", "chatgpt"]], "X6 상세의 길 순서 — 권하는 길은 Claude · ChatGPT 길은 «다른 길» 맨 뒤");
  eq(V.directConnect({ app: "google", routes: d.routes, recommended: d.recommended }), false, "X6 «바로 연결» 판정은 ChatGPT 길과 무관하다");
  ok(n === 126, `X6 서버가 낼 수 있는 ChatGPT 길 ${n}가지`);
}

// ── (#5999 · 2026-12-14 상민 «클로드로 연결돼 있는데 해제 왜 못하냐») 내가 끄는 ai 길 — 끊기 판정 · 확인 창 · 꺼 둔 길의 말 ──
//  엣지 표
//   M1 ★ [연결 끊기] 판정 — 로그인 정보가 없고 ai 길로만 이어져 있으면 그 길을 끈다(연결됨 · 다시 로그인 필요 · 모으는 중)
//   M2 ★ 로그인 정보(계정 연결 · 토큰)가 있으면 종전 해제가 먼저다 — ai 길이 함께 이어져 있어도
//   M3 ★ 끊을 것이 없으면 단추가 없다 — 연결 전 · 관리자가 끔 · 이미 내가 끔 · 라이블리 앱 길만 · 길을 못 읽음
//   M4 두 제공자가 다 이어져 있으면 둘 다 끈다(Claude 먼저)
//   M5 ★ 확인 창 — 잃는 것(앞으로 내 Claude 계정으로 모으지 않는다)과 남는 것(이미 모은 자료 · Claude 안의 연결)을 말한다 · 로그인 정보를 지운다고 하지 않는다
//   M6 확인 창 — ChatGPT 길만 끌 때는 «모으지 않아요» 라 하지 않는다(모으고 있지 않았다) · 둘을 함께 끌 때는 두 이름
//   M7 ★ 꺼 둔 길의 말 — 목록 줄 · 막힌 길 한 마디 · 상세 한 마디가 «내가 꺼 둔» 이라 말한다. «이 워크스페이스는 … 쓰지 않아요» · «관리자» 가 없다
//   M8 관리자가 끈 길 · 못 읽은 길의 말은 종전 그대로다(다시 켜기를 내밀지 않는다)
//   M9 잣대 — 내가 꺼 둔 길인가(off + member 만) · 제공자 · 끈 뒤 알림 말
//   M10 서버가 낼 수 있는 «내가 끈» 길 전부에 말이 있다(계약 — decideRoutes 가 낸 길로)
//  N. (#5999 · 2026-12-15) AI 계정 길로 잇게 될 앱인가 · 로그인이 빠졌다고 싣기
{
  const AI = (state, o = {}) => ({ kind: "ai", state, ai_app: "gmail", ...o });
  const H = (routes, recommended, o = {}) => V.aiRouteHarness({ routes, recommended, ...o });
  const PREP = { kind: "app", state: "preparing" };
  eq(["connect", "reconnect", "connected", "off"].map((s) => H([PREP, AI(s)], 1)), ["claude", "claude", "claude", null], "★ N1 권하는 길이 Claude 길이면 그 AI · 꺼진 길은 아니다");
  eq(H([PREP, AI("connect", { provider: "chatgpt" })], 1), "codex", "N1 ChatGPT 길");
  eq(H([{ kind: "app", state: "connect" }, AI("connect")], 0), null, "★ N2 권하는 길이 라이블리 앱이면 로그인을 묻지 않는다");
  eq([H([{ kind: "token", state: "connect" }], 0), H([], -1), H(null, null), H([AI("connect")], 0, { error: "x" }), V.aiRouteHarness(null)], [null, null, null, null, null], "N3 토큰 길 · 길 없음 · 못 읽음");
  eq([V.withLoginFirst(AI("connect")).needs, V.withLoginFirst(AI("reconnect", { provider: "chatgpt" })).needs], ["claude_login", "chatgpt_login"], "N4 로그인부터");
  for (const r of [AI("connected"), AI("off"), PREP]) eq(V.withLoginFirst(r), r, "N4 연결할 것이 없는 길은 그대로");
}

{
  const AI = (state, o = {}) => ({ kind: "ai", state, ai_app: "gmail", ...o });
  const GPT = (state, o = {}) => ({ kind: "ai", provider: "chatgpt", state, ai_app: "gmail", ...o });
  const NONE = { viaOAuth: false, viaToken: false };
  const plan = (cred, routes) => V.disconnectPlan(cred, routes === undefined ? null : { routes });
  // M1
  for (const st of ["connected", "reconnect", "collecting"]) {
    eq(plan(NONE, [{ kind: "app", state: "preparing" }, AI(st)]), { kind: "ai", routes: [AI(st)] }, `★ M1 ai 길이 ${st} 인데 끊을 길이 없다 — [연결 끊기] 가 뜨지 않는다`);
  }
  // M2
  eq(plan({ viaOAuth: true, viaToken: false }, [{ kind: "app", state: "collecting" }, AI("connected")]), { kind: "cred" }, "★ M2 계정 연결이 있으면 종전 해제");
  eq(plan({ viaOAuth: false, viaToken: true }, [{ kind: "token", state: "collecting" }, AI("connected")]), { kind: "cred" }, "M2 토큰이 있으면 종전 해제");
  eq(plan({ viaOAuth: true, viaToken: false }, undefined), { kind: "cred" }, "M2 길을 못 읽어도 지울 로그인 정보가 있으면 종전 해제");
  // M3
  for (const routes of [
    [{ kind: "app", state: "connect" }, AI("connect")],
    [AI("connect", { needs: "claude_login" })],
    [AI("off", { off_reason: "blocked" })], [AI("off", { off_reason: "unknown" })], [AI("off", { off_reason: "member" })],
    [{ kind: "app", state: "collecting" }], [{ kind: "token", state: "set_scope" }], [],
  ]) eq(plan(NONE, routes), null, `★ M3 끊을 것이 없는데 단추가 선다 — ${JSON.stringify(routes)}`);
  eq(plan(NONE, undefined), null, "M3 길을 못 읽었다");
  eq(V.disconnectPlan(NONE, { routes: null }), null, "M3 routes=null");
  // M8 (#6709) 슬랙 — 서버가 정한 범위대로 말한다
  {
    const team = V.readSlackOff({ scope: "team", left: null, others: 0 }), mine = V.readSlackOff({ scope: "mine", left: "others", others: 2 }), bot = V.readSlackOff({ scope: "mine", left: "bot", others: 0 });
    const all = (p) => { const c = V.slackOffConfirm(p); return [c.title, c.message, ...c.lines].join("\n"); };
    for (const p of [team, mine, bot]) ok(/자료함에 남습니다/.test(all(p)) && /리브와 나누는 대화는 그대로/.test(all(p)), `★ M8 남는 것을 말한다 — ${all(p)}`);
    for (const p of [team, mine, bot]) ok(!/다시 연결하면 이어서/.test(all(p)) && /다시 연결한 뒤 \[자료 가져오기\]를 켜면 계속 가져옵니다/.test(all(p)), `★ M8 다시 연결해도 수집은 저절로 켜지지 않는다 — ${all(p)}`);
    const det = V.slackOffDetail || (() => "");
    ok(/슬랙 자료 가져오기가 멈추고/.test(det(team)) && /다른 구성원 2명/.test(det(mine)) && /계속됩니다/.test(det(mine)) && /관리자가 연결을 끊어야/.test(det(bot)) && !/자료 가져오기도 함께 멈추고/.test(det(mine) + det(bot)), `★ M8 앱 상세의 말도 범위를 따른다 — ${det(mine)}`);
    ok(/워크스페이스에서 슬랙 자료를 더 가져오지 않고/.test(all(team)) && !/계속됩니다/.test(all(team) + V.slackOffToast(team)), "★ M8 모두 끊을 때 계속된다고 하지 않는다");
    ok(/다른 구성원 2명/.test(all(mine)) && /계속됩니다/.test(all(mine)) && /다른 구성원 2명/.test(V.slackOffToast(mine)), `★ M8 팀에 남는 것을 확인 창과 결과에서 말한다 — ${V.slackOffToast(mine)}`);
    ok(/관리자가 연결을 끊어야/.test(all(bot)) && /관리자가 연결을 끊어야/.test(V.slackOffToast(bot)), "★ M8 관리자가 아니면 누가 끌 수 있는지 말한다");
    eq([V.slackOffNote({ scope: "none", left: "bot", others: 0 }), V.slackOffNote({ scope: "none", left: "others", others: 1 }), V.slackOffNote({ scope: "none", left: null, others: 0 }), V.slackOffNote(team)],
      ["워크스페이스의 슬랙 수집이 켜져 있습니다. 워크스페이스 관리자가 끊을 수 있습니다.", "다른 구성원 1명이 연결해 두었습니다. 내가 끊을 연결은 없습니다.", null, null], "★ M8 단추 자리의 까닭");
    eq([null, {}, { scope: "x" }, { scope: "none", left: "?", others: -1 }].map(V.readSlackOff), [null, null, null, { scope: "none", left: null, others: 0 }], "M8 옛 서버 · 모르는 꼴");
  }
  // M4
  eq(plan(NONE, [AI("connected"), GPT("connected")]), { kind: "ai", routes: [AI("connected"), GPT("connected")] }, "M4 두 길 다");
  eq(plan(NONE, [AI("off", { off_reason: "member" }), GPT("connected")]), { kind: "ai", routes: [GPT("connected")] }, "M4 이미 끈 길은 다시 끄지 않는다");
  // M5
  const c = V.aiOffConfirm("구글", [AI("connected")]);
  eq(c, {
    title: "구글을 Claude로 모으는 것을 끌까요?",
    message: "앞으로 내 Claude 계정으로 구글 자료를 모으지 않습니다.",
    note: "이미 모은 자료는 남습니다. Claude 안의 구글 연결도 그대로입니다. 그 연결까지 끊으려면 Claude 설정에서 해제해 주세요.",
    confirmText: "끄기",
  }, "★ M5 확인 창 글");
  ok(!/로그인 정보|지워|처음부터/.test(c.title + c.message + c.note), "★ M5 로그인 정보를 지운다고 말하지 않는다(지울 것이 없는 길이다)");
  eq(V.aiOffConfirm("Slack", [AI("connected", { ai_app: "slack" })]).title, "Slack를 Claude로 모으는 것을 끌까요?", "M5 한글이 아닌 이름의 조사");
  ok(!/을\(를\)|\(을\)|undefined|null/.test(JSON.stringify(V.aiOffConfirm("노션", [AI("reconnect")]))), "M5 조사 자국 · 빈 값이 없다");
  // M6
  const g = V.aiOffConfirm("구글", [GPT("connected")]);
  ok(/ChatGPT/.test(g.title) && !/모으/.test(g.title + g.message) && /ChatGPT 설정에서 해제/.test(g.note), `M6 ChatGPT 길만 — ${JSON.stringify(g)}`);
  const both = V.aiOffConfirm("구글", [AI("connected"), GPT("connected")]);
  ok(/Claude 와 ChatGPT/.test(both.title) && /모으지 않습니다/.test(both.message), `M6 둘 다 — ${JSON.stringify(both)}`);
  // M7
  const mine = AI("off", { off_reason: "member" });
  const rowMine = V.rowView(app({ app: "google", label: "구글", routes: [mine], recommended: 0 }));
  eq([rowMine.word, rowMine.button, rowMine.bucket], ["꺼 둔 연결 방법입니다. 다시 켜면 계속 모읍니다", "다시 켜기", "soon"], "★ M7 목록 줄");
  eq(V.blockedWord(mine, true), "Claude 커넥터는 내가 꺼 두었습니다", "★ M7 막힌 길 한 마디");
  eq(V.routeStateText(mine, { label: "구글", app_ready: false }), "꺼 둔 연결 방법입니다. 내 Claude 계정으로 Gmail 자료를 모으지 않습니다.", "★ M7 상세 한 마디");
  const gptMine = GPT("off", { off_reason: "member" });
  eq([V.rowView(app({ routes: [gptMine], recommended: 0 })).word, V.blockedWord(gptMine, true), V.routeStateText(gptMine, { label: "구글", app_ready: false })],
    ["꺼 둔 연결 방법입니다", "ChatGPT 앱은 내가 꺼 두었습니다", "꺼 둔 연결 방법입니다."], "M7 ChatGPT 길");
  for (const r of [mine, gptMine]) {
    const all = [V.rowView(app({ routes: [r], recommended: 0 })).word, V.blockedWord(r, true), V.routeStateText(r, { label: "구글", app_ready: false })].join(" ");
    ok(!/워크스페이스|관리자|확인하지 못했/.test(all), `★ M7 본인이 끈 길에 «워크스페이스 · 관리자 · 못 읽음» 말이 나온다 — ${all}`);
    eq(V.routeSoonNote(r), null, "M7 꺼 둔 길에 «준비 중» 줄을 붙이지 않는다");
  }
  const v = V.rowView(app({ routes: [{ kind: "token", state: "connect" }, mine], recommended: 0, blocked_before: [] }));
  eq(v.blockedNote, null, "M7 권하는 길 뒤의 꺼 둔 길은 «앞의 막힌 길» 이 아니다");
  eq(V.rowView(app({ routes: [mine, { kind: "token", state: "connect" }], recommended: 1, blocked_before: [0] })).blockedNote, "Claude 커넥터는 내가 꺼 두었습니다", "M7 앞의 막힌 길로는 선다");
  // M8
  eq(pick(V.rowView(app({ routes: [AI("off", { off_reason: "blocked" })], recommended: 0 }))), [null, "soon"], "M8 관리자가 끈 길 — 단추 없음");
  eq(V.rowView(app({ routes: [AI("off", { off_reason: "blocked" })], recommended: 0 })).word, "이 워크스페이스는 이 연결 방법을 쓰지 않습니다", "M8 종전 말");
  eq(V.rowView(app({ routes: [AI("off", { off_reason: "unknown" })], recommended: 0 })).word, "지금 확인하지 못했습니다. 잠시 뒤 다시 열어 주세요", "M8 못 읽음 종전 말");
  eq(V.routeStateText(AI("off", { off_reason: "blocked" }), { label: "구글", app_ready: true }), "이 워크스페이스는 관리자 설정으로 이 연결 방법을 쓰지 않습니다.", "M8 상세 종전 말");
  eq(V.blockedWord(AI("off", { off_reason: "blocked" }), true), "Claude 커넥터는 이 워크스페이스에서 쓰지 않습니다", "M8 막힌 길 종전 말");
  // M9
  eq([mine, AI("off", { off_reason: "blocked" }), AI("off", { off_reason: "unknown" }), AI("off"), AI("connected"), { kind: "app", state: "off", off_reason: "member" }, null].map((r) => V.memberOffRoute(r)),
    [true, false, false, false, false, false, false], "★ M9 내가 꺼 둔 길 = off + member 인 ai 길만");
  eq([V.aiRouteProvider(AI("connected")), V.aiRouteProvider(GPT("connected"))], ["claude", "chatgpt"], "M9 제공자");
  eq(["connected", "collecting", "reconnect", "connect", "off"].map((st) => V.aiRouteLinked(AI(st))), [true, true, true, false, false], "M9 이어진 ai 길");
  eq(V.aiRouteLinked({ kind: "app", state: "collecting" }), false, "M9 라이블리 앱 길은 ai 길이 아니다");
  ok(/껐습니다/.test(V.aiOffToast("구글", [AI("connected")], false)) && /이미 모은 자료는 남습니다/.test(V.aiOffToast("구글", [AI("connected")], false)) && /다시 켰습니다/.test(V.aiOffToast("구글", [mine], true)), "M9 알림 말");
  // M10
  let n = 0;
  for (const mineSt of [null, "connected", "needs-auth", "failed"]) for (const login of [null, false, true]) {
    const d = R.decideRoutes({ app: { ready: false, heldBy: "lively", canRegister: false, canCollect: true, meConnected: false, collecting: false },
      ai: { aiApp: "gmail", policy: "allowed", mine: mineSt, login, memberOff: true }, chatgpt: { aiApp: "gmail", policy: "allowed", mine: mineSt, login, memberOff: true } });
    for (const r of d.routes.filter((x) => x.kind === "ai")) {
      ok(V.memberOffRoute(r) && /꺼 둔 연결 방법입니다/.test(V.routeStateText(r, { label: "구글", app_ready: false })) && /내가 꺼 두었습니다/.test(V.blockedWord(r, false)), `M10 서버가 낸 길 — ${JSON.stringify(r)}`);
      n++;
    }
  }
  ok(n === 24, `M10 서버가 낼 수 있는 «내가 끈» 길 ${n}가지`);
}

// ── (#5999 · 2026-12-14 윤상민 «권고대로») 내가 꺼 둔 길이 있는 앱의 목록 줄 — 가져오기 칸의 말이 여기서 온다 ──
//   N1 ★ 권하는 길이 «준비 중» 인데 내가 꺼 둔 길이 있다 → 줄은 «내가 꺼 둔 길» + [다시 켜기](종전: «라이블리가 준비하고 있어요» 로 돌아갔다)
//   N2 ★ 권하는 길로 이어져 있거나 지금 연결할 수 있으면 종전 그대로(그 길이 먼저다) — 모으는 중 · 연결됨 · 범위만 · 수집은 관리자가 · 연결 전 · 앱 등록 · 다시 로그인
//   N3 권하는 길이 없거나 · 관리자가 앱을 먼저 등록해야 하거나 · 다른 길이 관리자 설정으로 꺼졌어도 → «내가 꺼 둔 길»
//   N4 관리자가 끈 길 · 못 읽은 길만 있으면 종전 그대로(내가 끈 것이 아니다) · 못 읽은 앱은 «못 읽음»
//   N5 앞의 막힌 길 줄 — «내가 꺼 두었어요» 를 두 번 말하지 않는다 · 다른 막힌 길의 말은 남는다
//   N6 묶음 — 내가 꺼 둔 앱은 «연결됨» 도 «바로 연결» 도 아니다(soon)
//   N7 ★ 서버(AI_ROUTE_COLLECTS)와 화면(routeCollects)의 «모으는 길» 잣대가 같다
{
  const AI = (state, o = {}) => ({ kind: "ai", state, ai_app: "gmail", ...o });
  const GPT = (state, o = {}) => ({ kind: "ai", provider: "chatgpt", state, ai_app: "gmail", ...o });
  const MINE = AI("off", { off_reason: "member" });
  const OFF = ["꺼 둔 연결 방법입니다. 다시 켜면 계속 모읍니다", "다시 켜기", "soon"];
  const row = (o) => V.rowView(app({ app: "google", label: "구글", ...o }));
  const face = (o) => { const v = row(o); return [v.word, v.button, v.bucket]; };
  // N1
  eq(face({ app_ready: false, routes: [{ kind: "app", state: "preparing" }, MINE, GPT("connect")], recommended: 0 }), OFF, "★ N1 구글 — 앱 길은 준비 중 · Claude 길은 내가 끔");
  eq(face({ app_ready: false, routes: [{ kind: "app", state: "preparing" }, MINE], recommended: 0 }), OFF, "★ N1 ChatGPT 길이 없는 워크스페이스");
  eq(face({ app_ready: false, routes: [{ kind: "app", state: "preparing" }, AI("connect"), GPT("off", { off_reason: "member" })], recommended: 1 })[2], "off", "N1 대조 — ChatGPT 길만 끄고 Claude 길은 연결할 수 있으면 종전 그대로");
  // N2
  for (const [first, word] of [
    [{ kind: "app", state: "collecting" }, "라이블리 앱으로 모으는 중"],
    [{ kind: "app", state: "set_scope" }, "연결됨 · 수집 꺼짐"],
    [{ kind: "app", state: "connect" }, "아직 연결하지 않았습니다. 계정으로 한 번 허용하면 됩니다"],
    [{ kind: "app", state: "register" }, "라이블리 앱 등록부터 합니다"],
    [{ kind: "app", state: "reconnect" }, "라이블리 앱: 다시 로그인해야 합니다"],
    [{ kind: "app", state: "ask_admin" }, "연결됨. 수집은 관리자가 켭니다"],
    [{ kind: "token", state: "ask_admin" }, "연결됨. 수집은 관리자가 켭니다"],
    [{ kind: "token", state: "connect" }, "아직 연결하지 않았습니다. 개인 토큰으로 연결합니다"],
  ]) eq(row({ app_ready: true, routes: [first, MINE], recommended: 0 }).word, word, `★ N2 권하는 길이 먼저다 — ${first.kind}/${first.state}`);
  eq(row({ app_ready: false, routes: [{ kind: "app", state: "preparing" }, AI("connected"), GPT("off", { off_reason: "member" })], recommended: 1 }).word, "Claude 커넥터로 연결됨", "N2 Claude 로 이어져 있으면 ChatGPT 길을 꺼도 «연결됨»");
  // N3
  eq(face({ app_ready: false, routes: [MINE], recommended: null }), OFF, "N3 권하는 길이 없다(종전: «연결할 방법이 없습니다»)");
  eq(face({ app_ready: false, routes: [{ kind: "app", state: "ask_admin" }, MINE], recommended: 0 }), OFF, "N3 관리자가 앱을 먼저 등록해야 한다(이어진 것이 아니다)");
  eq(face({ app_ready: false, routes: [{ kind: "app", state: "preparing" }, AI("off", { off_reason: "blocked" }), GPT("off", { off_reason: "member" })], recommended: 0 }), ["꺼 둔 연결 방법입니다", "다시 켜기", "soon"],
    "★ N3 Claude 길은 관리자가 · ChatGPT 길은 내가 끔 — 아직 모으지 못하는 길만 껐으면 «이어서 모아요» 라고 말하지 않는다");
  eq(face({ app_ready: false, routes: [{ kind: "app", state: "preparing" }, MINE, GPT("off", { off_reason: "member" })], recommended: 0 }), OFF, "N3 둘 다 껐으면 모으는 길(Claude)의 말");
  // N4
  eq(row({ app_ready: false, routes: [{ kind: "app", state: "preparing" }, AI("off", { off_reason: "blocked" })], recommended: 0 }).word, "라이블리가 준비하고 있습니다", "★ N4 관리자가 끈 길만 있으면 종전 그대로");
  eq(row({ app_ready: false, routes: [{ kind: "app", state: "preparing" }, AI("off", { off_reason: "unknown" })], recommended: 0 }).word, "라이블리가 준비하고 있습니다", "N4 못 읽은 길만 있으면 종전 그대로");
  eq(row({ app_ready: false, routes: [{ kind: "app", state: "preparing" }, AI("off")], recommended: 0 }).button, null, "N4 까닭 없는 꺼짐 — 다시 켜기를 내밀지 않는다");
  eq(row({ error: "x", routes: [{ kind: "app", state: "preparing" }, MINE], recommended: 0 }).bucket, "err", "N4 못 읽은 앱");
  eq(row({ routes: null, recommended: 0 }).bucket, "err", "N4 길이 없는 응답");
  // N5
  eq(row({ app_ready: false, routes: [MINE, { kind: "app", state: "preparing" }], recommended: 1, blocked_before: [0] }).blockedNote, null, "★ N5 «내가 꺼 두었어요» 를 두 번 말하지 않는다");
  eq(row({ app_ready: false, routes: [{ kind: "app", state: "preparing" }, MINE, AI("off", { off_reason: "blocked" })], recommended: 2, blocked_before: [0, 1] }).blockedNote, "라이블리 앱은 라이블리가 준비하고 있습니다", "N5 다른 막힌 길의 말은 남는다");
  // N6
  eq(V.rowSummary([app({ app: "google", app_ready: false, routes: [{ kind: "app", state: "preparing" }, MINE], recommended: 0 })]).soon, 1, "N6 묶음은 soon");
  // N7 ★ «모으는 길» 잣대 셋이 한 값이다 — 서버의 표(AI_ROUTE_COLLECTS · 다시 켠 호출의 경고가 읽는다) · 화면(routeCollects) · 서버의 길 판정(decideRoutes 가
  //   ChatGPT 길에 collecting 을 내는가). 하나만 바꾸면 서버의 경고 · 화면의 말 · 길 상태가 갈린다(격리 리뷰 2026-12-15).
  {
    const off = await import(join(root, "dist/org/connect-ai-off.js"));
    eq([off.AI_ROUTE_COLLECTS.claude, off.AI_ROUTE_COLLECTS.chatgpt], [V.routeCollects({ kind: "ai" }), V.routeCollects({ kind: "ai", provider: "chatgpt" })], "★ N7 AI_ROUTE_COLLECTS(서버) = routeCollects(화면)");
    const states = new Set();
    for (const mine of [null, "connected", "needs-auth", "failed"]) for (const login of [null, false, true]) for (const collecting of [false, true]) {
      const d = R.decideRoutes({ app: { ready: false, heldBy: "lively", canRegister: false, canCollect: true, meConnected: false, collecting },
        ai: { aiApp: "gmail", policy: "allowed", mine, login }, chatgpt: { aiApp: "gmail", policy: "allowed", mine, login } });
      for (const r of d.routes.filter((x) => x.kind === "ai" && x.provider === "chatgpt")) states.add(r.state);
    }
    ok(states.size > 0, "N7 서버가 ChatGPT 길을 낸다(시험 재료)");
    eq(states.has("collecting"), off.AI_ROUTE_COLLECTS.chatgpt, `★ N7 서버의 길 판정이 ChatGPT 길에 collecting 을 내는가 = AI_ROUTE_COLLECTS.chatgpt — 낸 상태: ${[...states].join(" · ")}`);
  }
}

// ── (#6546) 드롭박스 — 원드라이브와 같은 연결 전용 앱이지만 Microsoft 가 아니다. 두 AI 모두 «Dropbox» 라는 이름으로 잇는다 ──
//  엣지 표
//   DB1 ★ 길 설명 — Claude 길 «Claude 에 드롭박스를 연결해 두면 …» · ChatGPT 길 «ChatGPT 의 Dropbox 앱으로 …» (길 설명은 연결할 때 읽는 글)
//   DB2 ★ 상세 상태 말 — 두 길 모두 Dropbox 라는 이름 · Claude 는 «커넥터» · ChatGPT 는 «앱»
//   DB3 ★ 서버가 낼 수 있는 드롭박스 길 전부(dist decideRoutes)의 어느 말에도 Microsoft · 365 · SharePoint · 아웃룩 · 원드라이브가 없다 · 모은다고 하지 않는다 · 빈 값이 없다
//   DB4 (대조) 아웃룩 · 원드라이브의 마이크로소프트 말은 그대로다
{
  const CL = (state, o = {}) => ({ kind: "ai", state, ai_app: "dropbox", connection_only: true, ...o });
  const GPT = (state, o = {}) => ({ kind: "ai", provider: "chatgpt", state, ai_app: "dropbox", connection_only: true, ...o });
  const A = { label: "드롭박스", app_ready: false };
  // DB1
  eq(V.routeBlurb(CL("connect"), "드롭박스", "dropbox"), "Claude에 드롭박스를 연결해 두면 Claude가 내 드롭박스 파일을 찾아 읽을 수 있습니다.", "★ DB1 Claude 길 설명");
  eq(V.routeBlurb(GPT("connect"), "드롭박스", "dropbox"), "ChatGPT의 Dropbox 앱으로 내 드롭박스 파일을 찾아 읽을 수 있습니다.", "★ DB1 ChatGPT 길 설명");
  // DB2
  eq([V.routeStateText(CL("connected"), A), V.routeStateText(CL("reconnect"), A), V.routeStateText(CL("connect"), A)],
    ["Claude에 Dropbox 커넥터가 연결돼 있습니다.", "Claude에서 Dropbox 커넥터에 다시 로그인해야 합니다.", "Claude에서 Dropbox 커넥터를 연결하면 여기서 보입니다."], "★ DB2 Claude 길 상태 말");
  eq([V.routeStateText(GPT("connected"), A), V.routeStateText(GPT("reconnect"), A), V.routeStateText(GPT("connect"), A)],
    ["ChatGPT에 Dropbox 앱이 연결돼 있습니다.", "ChatGPT에서 Dropbox 앱에 다시 로그인해야 합니다.", "ChatGPT에서 Dropbox 앱을 연결하면 여기서 보입니다."], "★ DB2 ChatGPT 길 상태 말");
  // DB3 — 서버의 판정이 낼 수 있는 드롭박스 길 전부
  const said = [];
  let n = 0;
  for (const policy of ["allowed", "blocked", "unknown"]) for (const mine of [null, "connected", "needs-auth", "failed"]) for (const login of [null, false, true]) for (const memberOff of [undefined, true]) {
    const d = R.decideRoutes({ connectionOnly: true, ai: { aiApp: "dropbox", policy, mine, login, ...(memberOff ? { memberOff } : {}) },
      chatgpt: { aiApp: "dropbox", policy, mine, login, connectUrl: null, ...(memberOff ? { memberOff } : {}) } });
    const app = { app: "dropbox", label: "드롭박스", app_ready: false, routes: d.routes, recommended: d.recommended, blocked_before: d.blocked_before };
    const v = V.rowView(app);
    said.push(v.word, v.button || "", v.blockedNote || "");
    for (const r of d.routes) {
      said.push(V.routeStateText(r, A), V.routeBlurb(r, "드롭박스", "dropbox"), V.routeSoonNote(r) || "", V.blockedWord(r, false) || "", V.routeName(r));
      n++;
    }
  }
  ok(n === 144, `DB3 서버가 낸 드롭박스 길 ${n}개`);
  ok(said.every((w) => !/Microsoft|마이크로소프트|365|SharePoint|셰어포인트|아웃룩|원드라이브/.test(w)), `★ DB3 드롭박스 말에 마이크로소프트가 섞였다 — ${said.find((w) => /Microsoft|마이크로소프트|365|SharePoint|셰어포인트|아웃룩|원드라이브/.test(w))}`);
  ok(said.every((w) => !/모을 수 있습니다|모으는 중|모으고 있습니다|모읍니다/.test(w)), `★ DB3 연결 전용 앱이 모은다고 말한다 — ${said.find((w) => /모을 수 있습니다|모으는 중|모으고 있습니다|모읍니다/.test(w))}`);
  ok(said.every((w) => !/undefined|null/.test(w)), "DB3 말에 undefined · null 이 없다");
  // MX — (#6921) 아웃룩의 Claude 길이 모으는 길로 온다(connection_only 없음). 무엇을 모으는지 말하고, 일정 · 원드라이브까지 모은다고 하지 않는다.
  const MX = (state, o = {}) => CL(state, { ai_app: "outlook", connection_only: undefined, ...o });
  eq(V.routeBlurb(MX("connect"), "아웃룩", "outlook"), "내가 Claude에 연결해 둔 Microsoft 365 커넥터로 내 아웃룩 메일을 모읍니다.", "★ MX 아웃룩 Claude 길 설명");
  eq([V.routeCollects(MX("connected")), V.routeCollects(GPT("connected", { ai_app: "outlookmail" }))], [true, false], "MX 모으는 길은 Claude 하나다");
  eq(V.routeStateText(MX("connected"), A), "Claude에 Microsoft 365 커넥터가 연결돼 있습니다.", "MX 커넥터 이름은 그대로");
  // MX2 — 연결됐는데 모이지 않는 까닭(서버가 trouble 로 준다)이 있으면 «연결됨» 이라고만 하지 않는다.
  const why = "Claude에 연결한 아웃룩 계정이 라이블리 이메일과 다릅니다. 라이블리 이메일과 같은 계정으로 다시 연결해 주세요.";
  const bad = MX("connected", { trouble: { code: "mailbox", text: why } });
  const line = V.rowView({ app: "outlook", label: "아웃룩", app_ready: null, routes: [bad], recommended: 0, blocked_before: [] });
  eq([line.word, line.button, line.bucket], [why, "원인 보기", "half"], "★ MX2 목록 한 줄이 까닭을 말한다");
  eq(V.routeStateText(bad, A), why, "★ MX2 상세도 같은 말");
  // DB4 (대조)
  eq(V.routeBlurb(CL("connect", { ai_app: "onedrive" }), "원드라이브", "onedrive"), "마이크로소프트 365에 한 번 연결하면 아웃룩과 원드라이브를 함께 쓸 수 있습니다.", "DB4 원드라이브 Claude 길 설명 그대로");
  eq(V.routeBlurb(GPT("connect", { ai_app: "sharepoint" }), "원드라이브", "onedrive"), "셰어포인트 앱으로 회사·학교 계정의 원드라이브 파일을 찾습니다. 개인 계정은 지원하지 않습니다.", "DB4 셰어포인트 길 설명 그대로");
  eq(V.routeBlurb(GPT("connect", { ai_app: "outlookmail" }), "아웃룩", "outlook"), "아웃룩 메일 앱에서 내 메일을 검색하고 읽을 수 있습니다.", "DB4 아웃룩 메일 길 설명 그대로");
  eq([V.routeStateText(CL("connected", { ai_app: "outlook" }), A), V.routeStateText(GPT("connected", { ai_app: "sharepoint" }), A)],
    ["Claude에 Microsoft 365 커넥터가 연결돼 있습니다.", "ChatGPT에 Microsoft SharePoint 앱이 연결돼 있습니다."], "DB4 마이크로소프트 이름 그대로");
}

console.log(`connect-routes-view.test: ${pass} ok`);
