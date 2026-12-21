// 외부 앱 연결 «길» 판정(org/connect-routes.ts) — 사양 R1~R18(#4970 — 설계 지식 onboarding-single-flow-connect-in-own-ai-4970 의 «길» 절).
//  실행: npm run build && node dist/org/connect-routes.test.js
import assert from "node:assert/strict";
import { chatgptRoute, chatgptRouteState, decideRoutes, pickMemberTokenRoute, type AppRouteFacts, type RouteState } from "./connect-routes.js";

let pass = 0;
const t = (name: string, fn: () => void): void => { fn(); pass++; console.log(`ok  ${name}`); };

type App = NonNullable<AppRouteFacts["app"]>;
const app = (o: Partial<App> = {}): App => ({ ready: true, heldBy: "workspace", canRegister: false, canCollect: false, meConnected: false, collecting: false, ...o });
const ai = (mine: NonNullable<AppRouteFacts["ai"]>["mine"], policy: NonNullable<AppRouteFacts["ai"]>["policy"] = "allowed") => ({ aiApp: "slack", policy, mine });
const token = (o: Partial<NonNullable<AppRouteFacts["token"]>> = {}) => ({ canCollect: true, meConnected: false, collecting: false, ...o });
/** 길 상태들 · 권하는 길의 종류 · 앞의 막힌 길 종류들 */
const view = (f: AppRouteFacts): { states: RouteState[]; rec: string | null; blocked: string[] } => {
  const d = decideRoutes(f);
  return { states: d.routes.map((r) => r.state), rec: d.recommended >= 0 ? d.routes[d.recommended]!.kind : null, blocked: d.blocked_before.map((i) => d.routes[i]!.kind) };
};

// ── (#5999 결정 6) 구성원 토큰 길(라이블리 앱 · 개인 토큰)은 한 사람에게 하나만 보인다 ──
// 엣지 표(app 상태 × token 상태 × 워크스페이스 설정 → 보이는 길):
//  M1 둘 다 연결 전                         → app(앞선 길) · token 은 숨김
//  M2 app 준비 중(매니지드) · token 연결 전  → token(지금 쓸 수 있는 길) · 막힌 app 을 앞에 내밀지 않는다
//  M3 app 관리자에게 요청 · token 연결 전    → token
//  M4 app 앱 등록(관리자) · token 연결 전    → app(등록은 지금 할 수 있는 일)
//  M5 token 으로 모으는 중 · app 연결 전     → token(쓰는 길) — 설정이 app 이어도 그대로
//  M6 설정 token · 둘 다 연결 전             → token
//  M7 설정 app · app 이 막힘                 → token(정한 길이 이 사람에게 막혀 있으면 지금 할 수 있는 길 — 막다른 길을 내밀지 않는다)
//  M8 설정이 그 앱에 없는 길                 → 무시(자동)
//  M9 Claude 커넥터는 구성원 토큰이 아니다   → 그대로 남는다(보이는 길 = 구성원 토큰 하나 + ai)
//  M10 구성원 토큰 길이 하나뿐인 앱          → 그대로 · 숨김 없음
const shownOf = (f: AppRouteFacts, pref?: "app" | "token" | null) => {
  const d = decideRoutes(f, { pref });
  return { shown: d.routes.map((r) => `${r.kind}:${r.state}`), hidden: d.hidden.map((r) => `${r.kind}:${r.state}`), rec: d.recommended >= 0 ? d.routes[d.recommended]!.kind : null, blocked: d.blocked_before.length };
};
t("M1 둘 다 연결 전 → 앞선 길(라이블리 앱) 하나만 보인다", () => {
  assert.deepEqual(shownOf({ app: app(), token: token() }), { shown: ["app:connect"], hidden: ["token:connect"], rec: "app", blocked: 0 });
});
t("M2·M3 라이블리 앱이 막혔으면(준비 중 · 관리자에게 요청) 지금 쓸 수 있는 개인 토큰이 보인다 — 막힌 길을 앞에 내밀지 않는다", () => {
  assert.deepEqual(shownOf({ app: app({ ready: false, heldBy: "lively" }), token: token() }), { shown: ["token:connect"], hidden: ["app:preparing"], rec: "token", blocked: 0 });
  assert.deepEqual(shownOf({ app: app({ ready: false }), token: token() }), { shown: ["token:connect"], hidden: ["app:ask_admin"], rec: "token", blocked: 0 });
});
t("M4 관리자에게는 앱 등록이 지금 할 수 있는 일이다 → 라이블리 앱", () => {
  assert.deepEqual(shownOf({ app: app({ ready: false, canRegister: true }), token: token() }).shown, ["app:register"]);
});
t("M5 이미 쓰는 길이 먼저다 — 개인 토큰으로 모으는 사람에게 라이블리 앱을 내밀지 않는다(설정이 app 이어도)", () => {
  const f = { app: app(), token: token({ meConnected: true, collecting: true }) };
  assert.deepEqual(shownOf(f).shown, ["token:collecting"]);
  assert.deepEqual(shownOf(f, "app").shown, ["token:collecting"]);
  assert.deepEqual(shownOf({ app: app(), token: token({ meConnected: true }) }, "app").shown, ["token:set_scope"], "연결만 해 둔 길도 쓰는 길이다");
  assert.deepEqual(shownOf({ app: app({ meConnected: true, collecting: true }), token: token({ meConnected: true, collecting: true }) }).shown, ["app:collecting"], "둘 다 모으는 중이면 앞선 길");
});
t("M6·M7·M8 워크스페이스가 정한 길 — 있으면 그 길 · 그 길이 막혀 있으면 지금 할 수 있는 길 · 그 앱에 없는 길이면 무시", () => {
  assert.deepEqual(shownOf({ app: app(), token: token() }, "token").shown, ["token:connect"]);
  assert.deepEqual(shownOf({ app: app({ ready: false }), token: token() }, "app").shown, ["token:connect"], "★ 정한 길이 막혔는데 그 길만 내밀면 구성원은 아무것도 못 한다");
  assert.deepEqual(shownOf({ app: app({ ready: false, heldBy: "lively" }), token: token() }, "app").shown, ["token:connect"]);
  assert.deepEqual(shownOf({ app: app({ ready: false, canRegister: true }), token: token() }, "app").shown, ["app:register"], "등록할 수 있는 사람에게는 정한 길(앱 등록)이 보인다");
  assert.deepEqual(shownOf({ app: app({ ready: false }), token: token({ meConnected: true, canCollect: false }) }, "app").shown, ["app:ask_admin"], "전부 막혔으면 첫 길 — 막힌 사정을 말한다");
  assert.deepEqual(shownOf({ token: token() }, "app").shown, ["token:connect"]);
  assert.deepEqual(shownOf({ app: app(), token: token() }, null).shown, ["app:connect"]);
});
t("M9 Claude 커넥터는 구성원 토큰 길이 아니다 — 구성원 토큰 길 하나와 함께 남는다", () => {
  const d = shownOf({ app: app({ ready: false, heldBy: "lively" }), ai: ai(null), token: token() });
  assert.deepEqual(d.shown, ["ai:connect", "token:connect"]);
  assert.deepEqual(d.hidden, ["app:preparing"]);
});
t("M10 구성원 토큰 길이 하나뿐인 앱은 그대로다 · 숨기는 것이 없다", () => {
  assert.deepEqual(shownOf({ token: token() }), { shown: ["token:connect"], hidden: [], rec: "token", blocked: 0 });
  assert.deepEqual(decideRoutes({ app: app(), token: token() }).member_token_kinds, ["app", "token"]);
  assert.deepEqual(decideRoutes({ app: app(), ai: ai(null) }).member_token_kinds, ["app"]);
  assert.equal(pickMemberTokenRoute([]), null);
});

t("R1 매니지드 슬랙·라이블리 앱 준비 중·Claude 미연결 → 추천 ai · 앞에 «준비 중» app", () => {
  assert.deepEqual(view({ app: app({ ready: false, heldBy: "lively", canRegister: true }), ai: ai(null) }),
    { states: ["preparing", "connect"], rec: "ai", blocked: ["app"] });
});

t("R2 셀프호스트 슬랙·관리자·앱 미등록 → 추천 app(앱 등록은 지금 할 수 있는 일)", () => {
  assert.deepEqual(view({ app: app({ ready: false, canRegister: true }), ai: ai(null) }),
    { states: ["register", "connect"], rec: "app", blocked: [] });
});

t("R3 셀프호스트 슬랙·일반 구성원·앱 미등록 → 추천 ai · 앞에 «관리자에게 요청» app", () => {
  assert.deepEqual(view({ app: app({ ready: false }), ai: ai(null) }),
    { states: ["ask_admin", "connect"], rec: "ai", blocked: ["app"] });
});

t("R4 셀프호스트 리니어·일반 구성원·앱 미등록(다른 길 없음) → 추천은 막힌 app 그대로 · 앞의 막힌 길 없음", () => {
  assert.deepEqual(view({ app: app({ ready: false }) }), { states: ["ask_admin"], rec: "app", blocked: [] });
});

t("R5 앱 준비·남의 연결로 수집 중 → app «모으는 중» · 내가 미연결이어도 다시 연결하라고 안 한다", () => {
  assert.deepEqual(view({ app: app({ collecting: true }), ai: ai(null) }).states[0], "collecting");
  assert.equal(view({ app: app({ collecting: true }), ai: ai(null) }).rec, "app");
});

t("R6 ★ 라이블리 앱이 모으는 중이면 Claude 커넥터가 연결돼 있어도 app — 같은 자료를 두 길로 모으지 않는다", () => {
  assert.equal(view({ app: app({ collecting: true }), ai: ai("connected") }).rec, "app");
});

t("R7 ★ 앱은 준비됐지만 아무도 안 모음 · 내 Claude 슬랙 연결됨 → 추천 ai(이미 연결된 길 먼저 — A)", () => {
  assert.deepEqual(view({ app: app(), ai: ai("connected") }), { states: ["connect", "connected"], rec: "ai", blocked: [] });
});

t("R8 Claude 커넥터 다시 로그인 필요(needs-auth · failed) → ai «다시 연결» · 권하는 길", () => {
  for (const m of ["needs-auth", "failed"] as const) {
    const v = view({ app: app({ ready: false, heldBy: "lively" }), ai: ai(m) });
    assert.equal(v.states[1], "reconnect", m);
    assert.equal(v.rec, "ai", m);
  }
});

t("R9 정책 blocked·unknown(못 읽음) → ai «꺼짐» — 권하지 않는다(fail-closed) · 왜 꺼졌는지는 따로 싣는다", () => {
  for (const p of ["blocked", "unknown"] as const) {
    const v = view({ app: app({ ready: false, heldBy: "lively" }), ai: ai("connected", p) });
    assert.equal(v.states[1], "off", p);
    assert.equal(decideRoutes({ ai: ai("connected", p) }).routes[0]!.off_reason, p, `${p}: 관리자가 껐나 · 못 읽었나`);
    assert.equal(v.rec, "app", `${p}: 막힌 길만 남으면 첫 길`);
    assert.deepEqual(v.blocked, [], p);
  }
});

t("R10 깃허브 셀프호스트·일반 구성원·앱 미등록 → 추천 token · 앞에 «관리자에게 요청» app", () => {
  //  (#5999 결정 6) 막힌 라이블리 앱은 보이지 않는다 — 구성원 토큰 길은 지금 쓸 수 있는 하나(개인 토큰)만.
  assert.deepEqual(view({ app: app({ ready: false }), token: token() }), { states: ["connect"], rec: "token", blocked: [] });
});

t("R11 깃허브 개인 토큰으로 모으는 중 → 추천 token(앱이 준비돼 있어도)", () => {
  assert.equal(view({ app: app(), token: token({ meConnected: true, collecting: true }) }).rec, "token");
});

t("R12 토큰 앱(깃랩)·미연결 → token «연결» 하나", () => {
  assert.deepEqual(view({ token: token() }), { states: ["connect"], rec: "token", blocked: [] });
  assert.deepEqual(view({ token: token({ meConnected: true, canCollect: false }) }).states, ["ask_admin"]);
});

t("R13 앱 준비·연결됐는데 수집 꺼짐 → 켤 수 있으면 «범위 정하기», 없으면 «관리자에게 요청»", () => {
  assert.deepEqual(view({ app: app({ meConnected: true, canCollect: true }) }).states, ["set_scope"]);
  assert.deepEqual(view({ app: app({ meConnected: true, canCollect: false }) }).states, ["ask_admin"]);
});

t("R14 (새 칸이 빈 경우) 내 커넥터 기록이 없음·못 읽음(null) · 끊음(removed) · 확인 중(pending·unknown) → ai «연결»", () => {
  for (const m of [null, "removed", "pending", "unknown"] as const) assert.equal(view({ ai: ai(m) }).states[0], "connect", String(m));
});

t("R15 (경계) 길이 하나도 없으면 추천 -1 · 모두 막히면 첫 길 · 앞의 막힌 길 없음", () => {
  const none = decideRoutes({});
  assert.deepEqual([none.routes.length, none.recommended, none.blocked_before], [0, -1, []]);
  assert.deepEqual(view({ app: app({ ready: false, heldBy: "lively" }), ai: ai(null, "blocked") }), { states: ["preparing", "off"], rec: "app", blocked: [] });
});

t("R16 배포 차이는 heldBy 하나 — 같은 사실이면 heldBy 만 바꿔 준비 중 ↔ 앱 등록·관리자에게", () => {
  assert.deepEqual(view({ app: app({ ready: false, heldBy: "lively", canRegister: true }) }).states, ["preparing"]);
  assert.deepEqual(view({ app: app({ ready: false, heldBy: "workspace", canRegister: true }) }).states, ["register"]);
  assert.deepEqual(view({ app: app({ ready: false, heldBy: "workspace", canRegister: false }) }).states, ["ask_admin"]);
  //  앱이 준비되면 heldBy 는 판정에 안 들어간다 — 매니지드·셀프호스트가 같은 길을 간다.
  for (const heldBy of ["lively", "workspace"] as const) assert.deepEqual(view({ app: app({ heldBy, meConnected: true, canCollect: true }) }).states, ["set_scope"], heldBy);
});

t("R17 ai 길은 그 커넥터의 앱 키를 싣는다(구글 = 지메일)", () => {
  const d = decideRoutes({ ai: { aiApp: "gmail", policy: "allowed", mine: null } });
  assert.equal(d.routes[0]!.ai_app, "gmail");
});

t("R18 서버에 Claude 로그인이 없으면(마지막 확인 not-logged-in) ai 길에 «로그인부터» — 연결할 때만", () => {
  const needs = (mine: NonNullable<AppRouteFacts["ai"]>["mine"], login: boolean | null, policy: NonNullable<AppRouteFacts["ai"]>["policy"] = "allowed") =>
    decideRoutes({ ai: { aiApp: "slack", policy, mine, login } }).routes[0]!.needs ?? null;
  assert.equal(needs(null, false), "claude_login", "연결 전 · 로그인 없음");
  assert.equal(needs("needs-auth", false), "claude_login", "다시 연결 · 로그인 없음");
  assert.equal(needs("connected", false), null, "이미 연결됨이면 할 일을 늘리지 않는다");
  assert.equal(needs(null, null), null, "모르면(확인한 적 없음) 말하지 않는다");
  assert.equal(needs(null, true), null);
  assert.equal(needs(null, false, "blocked"), null, "꺼진 길엔 붙이지 않는다");
  //  추천은 그대로 — 로그인은 그 길의 첫 걸음일 뿐 길을 막지 않는다.
  const d = decideRoutes({ app: app({ ready: false, heldBy: "lively" }), ai: { aiApp: "slack", policy: "allowed", mine: null, login: false } });
  assert.equal(d.routes[d.recommended]!.kind, "ai");
});

// ── (#5999 · 2026-12-14 상민 «구글 같은 애가 클로드 커넥터로 되는 것처럼 챗지피티도») ChatGPT 길 — 연결까지만 ──
// 엣지 표(chatgpt 사실 × 앞 길 → 길 목록 · 권하는 길):
//  C1 chatgpt 사실 없음(스위치 꺼짐 · 길을 여는 앱이 아님)          → 결과 전체가 이 길이 생기기 전과 같다 · provider 칸이 어디에도 없다
//  C2 사실 있음 · 기록 없음                                        → 맨 뒤에 ai/chatgpt «connect» · 화면 주소 · 로그인 없음이면 needs chatgpt_login
//  C3 기록 connected / needs-auth · failed / unknown · pending     → connected / reconnect / connect — ★ 어느 입력에도 collecting 은 없다
//  C4 앞 길들 · 권하는 길 · 막힌 길 · 숨긴 길은 chatgpt 사실과 무관하게 같다(전 조합) — ChatGPT 길은 권하는 길이 되지 않는다
//  C5 정책 blocked / unknown                                       → off + 왜 · 열 주소를 싣지 않는다
//  C6 Claude 길은 provider 칸을 싣지 않는다(종전 꼴 그대로)
//  C7 구성원 토큰 길(app · token)과 함께 — 하나만 보이는 규칙은 그대로 · ChatGPT 길은 구성원 토큰 길이 아니다
type Gpt = NonNullable<AppRouteFacts["chatgpt"]>;
const URL_GMAIL = "https://chatgpt.com/apps/gmail/connector_x";
const gpt = (o: Partial<Gpt> = {}): Gpt => ({ aiApp: "gmail", policy: "allowed", mine: null, login: null, connectUrl: URL_GMAIL, ...o });
const gmailAi = (mine: NonNullable<AppRouteFacts["ai"]>["mine"], o: Partial<NonNullable<AppRouteFacts["ai"]>> = {}) => ({ aiApp: "gmail", policy: "allowed" as const, mine, ...o });

t("C1 chatgpt 사실이 없으면 응답이 종전과 같다 — 길 수 · 꼴 · 권하는 길 · provider 칸 없음(대조 행)", () => {
  const google = { app: app({ ready: false, heldBy: "lively" }), ai: gmailAi(null) };
  const d = decideRoutes(google);
  assert.deepEqual(d, { routes: [{ kind: "app", state: "preparing" }, { kind: "ai", state: "connect", ai_app: "gmail" }], recommended: 1, blocked_before: [0], hidden: [], member_token_kinds: ["app"] });
  assert.equal(JSON.stringify(d).includes("provider"), false, "스위치가 꺼진 워크스페이스의 응답에 새 칸이 실린다");
  assert.equal(JSON.stringify(d).includes("chatgpt"), false);
});

t("C2 스위치 켜짐 · 기록 없음 → 맨 뒤에 ChatGPT 길 «connect» · 화면 주소 · 로그인이 없으면 needs chatgpt_login", () => {
  const d = decideRoutes({ app: app({ ready: false, heldBy: "lively" }), ai: gmailAi(null), chatgpt: gpt() });
  assert.deepEqual(d.routes[2], { kind: "ai", provider: "chatgpt", state: "connect", ai_app: "gmail", ai_connect_url: URL_GMAIL });
  assert.equal(d.routes.length, 3);
  assert.equal(chatgptRoute(gpt({ login: false })).needs, "chatgpt_login", "★ Codex 가 ChatGPT 로 로그인돼 있지 않으면 로그인부터");
  assert.equal(chatgptRoute(gpt({ login: true })).needs, undefined);
  assert.equal(chatgptRoute(gpt({ login: null })).needs, undefined, "모르면 로그인하라고 시키지 않는다(스킬의 첫 걸음이 잰다)");
  assert.equal(chatgptRoute(gpt({ connectUrl: null })).ai_connect_url, undefined, "잰 적 없는 앱은 주소 칸이 없다 — 지어내지 않는다");
  assert.equal("ai_connect_url" in chatgptRoute(gpt({ connectUrl: null })), false);
});

t("C3 기록 → 상태: connected · reconnect(needs-auth · failed) · connect(그 밖) — ★ collecting 은 어느 입력에도 없다", () => {
  const st = (mine: Gpt["mine"], o: Partial<Gpt> = {}) => chatgptRoute(gpt({ mine, ...o }));
  assert.equal(st("connected").state, "connected", "★ Gmail 이 연결돼 있으면 연결됨(모으는 중이 아니다)");
  assert.equal(st("needs-auth").state, "reconnect");
  assert.equal(st("failed").state, "reconnect");
  for (const m of ["unknown", "pending", "removed", null] as const) assert.equal(st(m).state, "connect", String(m));
  assert.equal(st("connected", { login: false }).needs, undefined, "이미 연결됨이면 로그인을 먼저 말하지 않는다");
  assert.equal(st("needs-auth", { login: false }).needs, "chatgpt_login", "다시 로그인도 ChatGPT 로그인이 먼저다");
  assert.equal(st("connected").ai_connect_url, URL_GMAIL);
  for (const policy of ["allowed", "blocked", "unknown"] as const) for (const mine of [null, "connected", "needs-auth", "failed", "pending", "unknown", "removed"] as const) for (const login of [null, true, false]) {
    assert.notEqual(chatgptRouteState(gpt({ policy, mine, login })), "collecting", `${policy}/${mine}/${login}`);
  }
});

t("C3b ChatGPT 수집 가능 상태와 담당 상태는 각각 확인한다", () => {
  const mine = gpt({ mine: "connected", canRead: true });
  const decide = (chatgpt: Gpt) => decideRoutes({ app: app({ ready: false, heldBy: "lively" }), ai: gmailAi(null), chatgpt });
  const ready = decide(mine);
  assert.equal(ready.routes.at(-1)?.ai_collect, true);
  assert.equal(ready.routes.at(-1)?.state, "connected");
  assert.equal(ready.routes[ready.recommended]?.provider, undefined);
  const active = decide({ ...mine, collecting: true });
  assert.equal(active.routes[active.recommended]?.provider, "chatgpt");
  assert.equal(active.routes[active.recommended]?.state, "collecting");
  assert.equal(chatgptRoute({ ...mine, canRead: false, collecting: true }).state, "connected");
  assert.equal(chatgptRoute({ ...mine, collecting: true, memberOff: true }).state, "off");
  assert.equal(chatgptRoute({ ...mine, collecting: true, mine: "needs-auth" }).state, "reconnect");
});

t("C4 ★ ChatGPT 길은 권하는 길을 바꾸지 않는다 — 앞 길들 · recommended · blocked_before · 숨긴 길이 chatgpt 사실과 무관하게 같다(전 조합)", () => {
  const B = [true, false];
  let n = 0;
  for (const ready of B) for (const heldBy of ["lively", "workspace"] as const) for (const canRegister of B) for (const canCollect of B) for (const meConnected of B) for (const collecting of B)
    for (const policy of ["allowed", "blocked", "unknown"] as const) for (const mine of [null, "connected", "needs-auth"] as const) for (const withToken of B)
      for (const gm of [null, "connected", "needs-auth", "unknown"] as const) for (const glogin of [null, false]) {
        const base: AppRouteFacts = { app: app({ ready, heldBy, canRegister, canCollect, meConnected, collecting }), ai: gmailAi(mine, { policy }), ...(withToken ? { token: token() } : {}) };
        const a = decideRoutes(base);
        const b = decideRoutes({ ...base, chatgpt: gpt({ policy, mine: gm, login: glogin }) });
        assert.deepEqual(b.routes.slice(0, -1), a.routes, "앞 길들이 달라졌다");
        assert.equal(b.routes.length, a.routes.length + 1);
        assert.equal(b.routes[b.routes.length - 1]!.provider, "chatgpt", "ChatGPT 길은 맨 뒤다");
        assert.equal(b.recommended, a.recommended, `권하는 길이 달라졌다 — app ready=${ready} ai=${mine} chatgpt=${gm}`);
        assert.deepEqual(b.blocked_before, a.blocked_before);
        assert.deepEqual(b.hidden, a.hidden);
        assert.deepEqual(b.member_token_kinds, a.member_token_kinds);
        n++;
      }
  assert.ok(n > 1000, `조합 ${n}`);
  //  대표 행 — ChatGPT 에만 연결돼 있고 Claude 는 연결 전: 권하는 길은 여전히 Claude(지금 모을 수 있는 길)다.
  const d = decideRoutes({ app: app({ ready: false, heldBy: "lively" }), ai: gmailAi(null), chatgpt: gpt({ mine: "connected" }) });
  assert.deepEqual(d.routes.map((r) => `${r.kind}${r.provider ? "/" + r.provider : ""}:${r.state}`), ["app:preparing", "ai:connect", "ai/chatgpt:connected"]);
  assert.equal(d.recommended, 1, "★ «ChatGPT 에 연결됨» 이 «이미 이어진 길» 로 읽혀 Claude 길을 밀어냈다");
  //  앞 길이 전부 막혀도 ChatGPT 길을 권하지 않는다(아직 모으지 못하는 길이다) — 첫 길이 막힌 사정을 말한다.
  const allBlocked = decideRoutes({ app: app({ ready: false, heldBy: "lively" }), ai: gmailAi(null, { policy: "blocked" }), chatgpt: gpt({ policy: "allowed" }) });
  assert.equal(allBlocked.recommended, 0);
});

t("C5 정책이 막혔거나 못 읽었으면 off + 왜 — 쓰지 않는 길에 열 주소를 싣지 않는다", () => {
  assert.deepEqual(chatgptRoute(gpt({ policy: "blocked", mine: "connected" })), { kind: "ai", provider: "chatgpt", state: "off", ai_app: "gmail", off_reason: "blocked" });
  assert.deepEqual(chatgptRoute(gpt({ policy: "unknown", login: false })), { kind: "ai", provider: "chatgpt", state: "off", ai_app: "gmail", off_reason: "unknown" });
});

t("C6 Claude 길은 provider 칸을 싣지 않는다 — ChatGPT 길이 함께 있어도 종전 꼴 그대로", () => {
  const d = decideRoutes({ app: app({ ready: false, heldBy: "lively" }), ai: gmailAi("needs-auth", { login: false }), chatgpt: gpt() });
  assert.deepEqual(d.routes[1], { kind: "ai", state: "reconnect", ai_app: "gmail", needs: "claude_login" });
  assert.equal("provider" in d.routes[1]!, false);
  assert.equal("provider" in d.routes[0]!, false);
});

t("C7 구성원 토큰 길은 여전히 하나 — ChatGPT 길은 그 규칙 밖이다(숨기지도 세지도 않는다)", () => {
  const d = decideRoutes({ app: app(), token: token(), chatgpt: gpt() }, { pref: "token" });
  assert.deepEqual(d.routes.map((r) => r.kind), ["token", "ai"]);
  assert.deepEqual(d.hidden.map((r) => r.kind), ["app"]);
  assert.deepEqual(d.member_token_kinds, ["app", "token"]);
  assert.equal(d.recommended, 0);
  assert.equal(pickMemberTokenRoute(d.routes)!.kind, "token", "ChatGPT 길을 구성원 토큰 길로 고르지 않는다");
});

// ── (#5999 · 2026-12-14) 본인이 끈 `ai` 길 — 윤상민 «클로드로 연결돼 있는데 해제 왜 못하냐» ──
// 엣지 표(정책 × 본인 설정 × 내 커넥터 상태 → 길):
//  F1 본인 설정 없음(생략 · false)                       → 종전과 글자 하나 같은 길(칸이 늘지 않는다)
//  F2 정책 allowed · 본인이 끔 · 연결됨                    → off · member(needs 없음)
//  F3 정책 blocked · 본인이 끔                           → off · blocked(정책이 먼저 — 다시 켜도 쓸 수 없는 길에 «내가 꺼 둔 길» 이라 하지 않는다)
//  F4 정책 unknown · 본인이 끔                           → off · unknown
//  F5 정책 allowed · 본인 설정을 못 읽음("unknown")        → off · unknown(«내가 껐다» 고도 «관리자가 껐다» 고도 하지 않는다)
//  F6 권하는 길 — 끈 길은 권하지 않는다: 다른 길이 지금 할 수 있으면 그 길 · 끄기 전엔 «이어진 길» 로 권해지던 자리
//  F7 길이 전부 막혔으면 종전 규칙(첫 길 — 막힌 사정을 말하려고)
//  F8 ChatGPT 길은 따로 끈다 — Claude 만 끄면 ChatGPT 길은 그대로 · ChatGPT 만 끄면 Claude 길은 그대로 · 끈 ChatGPT 길에는 열 주소가 없다
//  F9 본인이 끈 길은 «구성원 토큰 길은 하나» 규칙 밖이다(숨기지도 세지도 않는다)
t("F1 본인 설정이 없으면(생략 · false) 길이 종전과 글자 하나 같다", () => {
  const base = decideRoutes({ app: app({ ready: false, heldBy: "lively" }), ai: gmailAi("connected"), chatgpt: gpt({ mine: "connected" }) });
  for (const memberOff of [undefined, false] as const) {
    const d = decideRoutes({ app: app({ ready: false, heldBy: "lively" }), ai: { ...gmailAi("connected"), memberOff }, chatgpt: { ...gpt({ mine: "connected" }), memberOff } });
    assert.equal(JSON.stringify(d), JSON.stringify(base));
  }
  assert.deepEqual(base.routes[1], { kind: "ai", state: "connected", ai_app: "gmail" });
});

t("F2 ★ 본인이 끈 Claude 길 → off · member — 연결돼 있어도 · 다시 로그인이 필요해도 · 로그인이 없어도(needs 를 싣지 않는다)", () => {
  for (const mine of ["connected", "needs-auth", "failed", null] as const) {
    const d = decideRoutes({ ai: { ...gmailAi(mine, { login: false }), memberOff: true } });
    assert.deepEqual(d.routes, [{ kind: "ai", state: "off", ai_app: "gmail", off_reason: "member" }], String(mine));
  }
});

t("F3·F4 ★ 워크스페이스 정책이 먼저다 — 관리자가 막았으면 blocked · 정책을 못 읽었으면 unknown(본인이 껐어도)", () => {
  assert.equal(decideRoutes({ ai: { ...gmailAi("connected", { policy: "blocked" }), memberOff: true } }).routes[0]!.off_reason, "blocked");
  assert.equal(decideRoutes({ ai: { ...gmailAi("connected", { policy: "unknown" }), memberOff: true } }).routes[0]!.off_reason, "unknown");
  assert.equal(chatgptRoute({ ...gpt({ policy: "blocked", mine: "connected" }), memberOff: true }).off_reason, "blocked");
});

t("F5 ★ 본인 설정을 못 읽었으면 off · unknown — 집행(못 읽으면 모으지 않는다)과 같은 쪽 · «내가 껐다» 고 말하지 않는다", () => {
  const d = decideRoutes({ ai: { ...gmailAi("connected"), memberOff: "unknown" }, chatgpt: { ...gpt({ mine: "connected" }), memberOff: "unknown" } });
  assert.deepEqual(d.routes.map((r) => `${r.state}:${r.off_reason}`), ["off:unknown", "off:unknown"]);
});

t("F6 ★ 끈 길은 권하지 않는다 — 끄기 전엔 «이어진 길» 로 권해지던 자리를 지금 할 수 있는 다른 길이 받는다", () => {
  const before = decideRoutes({ app: app(), ai: gmailAi("connected") });
  assert.equal(before.routes[before.recommended]!.kind, "ai", "끄기 전 — 이미 이어진 Claude 길을 권한다(시험 전제)");
  const after = decideRoutes({ app: app(), ai: { ...gmailAi("connected"), memberOff: true } });
  assert.deepEqual(after.routes.map((r) => `${r.kind}:${r.state}`), ["app:connect", "ai:off"]);
  assert.equal(after.routes[after.recommended]!.kind, "app", "★ 꺼 둔 길을 권하는 길로 되돌려 내밀지 않는다");
  //  끈 길이 앞에 있으면 «앞의 막힌 길» 로 센다(왜 그 길이 아닌지 말한다).
  const tok = decideRoutes({ ai: { ...gmailAi("connected"), memberOff: true }, token: token() });
  assert.equal(tok.routes[tok.recommended]!.kind, "token");
  assert.deepEqual(tok.blocked_before, [0]);
});

t("F7 길이 전부 막혔으면 종전 규칙 — 첫 길(막힌 사정을 말하려고)", () => {
  const d = decideRoutes({ app: app({ ready: false, heldBy: "lively" }), ai: { ...gmailAi("connected"), memberOff: true } });
  assert.deepEqual(d.routes.map((r) => `${r.kind}:${r.state}`), ["app:preparing", "ai:off"]);
  assert.equal(d.recommended, 0);
  assert.equal(decideRoutes({ ai: { ...gmailAi("connected"), memberOff: true } }).recommended, 0, "길이 그것 하나면 그 길 — 꺼 둔 사정을 말한다");
});

t("F8 ChatGPT 길은 따로 끈다 — 한쪽을 꺼도 다른 쪽은 그대로 · 끈 ChatGPT 길에는 열 주소가 없다", () => {
  const onlyClaude = decideRoutes({ ai: { ...gmailAi("connected"), memberOff: true }, chatgpt: gpt({ mine: "connected" }) });
  assert.deepEqual(onlyClaude.routes.map((r) => `${r.provider ?? "claude"}:${r.state}`), ["claude:off", "chatgpt:connected"]);
  const onlyGpt = decideRoutes({ ai: gmailAi("connected"), chatgpt: { ...gpt({ mine: "connected" }), memberOff: true } });
  assert.deepEqual(onlyGpt.routes[0], { kind: "ai", state: "connected", ai_app: "gmail" });
  assert.deepEqual(onlyGpt.routes[1], { kind: "ai", provider: "chatgpt", state: "off", ai_app: "gmail", off_reason: "member" }, "★ 쓰지 않는 길에 ChatGPT 화면 주소 · 로그인 먼저를 싣지 않는다");
  assert.equal(chatgptRouteState({ ...gpt({ mine: "connected" }), memberOff: true }), "off");
});

t("F9 본인이 끈 길은 «구성원 토큰 길은 하나» 규칙 밖이다", () => {
  const d = decideRoutes({ app: app(), token: token(), ai: { ...gmailAi("connected"), memberOff: true } });
  assert.deepEqual(d.routes.map((r) => r.kind), ["app", "ai"]);
  assert.deepEqual(d.hidden.map((r) => r.kind), ["token"]);
  assert.deepEqual(d.member_token_kinds, ["app", "token"]);
});

console.log(`connect-routes.test: ${pass} ok`);
