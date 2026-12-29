// 외부 앱 연결 «다음 걸음» 판정(org/connect-next.ts) + 상태 도구(org_connect_status) — 사양 Q1~Q6 · 엣지 N1~N13(#4970).
//  실행: npm run build && node dist/capabilities/connect-status.test.js
//  ⚠ DB 를 요구하지 않는다 — DB 주소가 없으면 앱 상태 조회가 즉시 실패한다(db/client.ts #2457). 그 상태가 곧 N12(모든 앱 조회 실패)다.
import assert from "node:assert/strict";
import type { ConnectFacts } from "../org/connect-next.js";

// «DB 없는 환경»(N12) · «셀프호스트»(N12 variant) 는 이 시험의 전제다 — 실행한 셸에서 물려받지 않고 여기서 만든다.
//  db/client.ts 는 import 되는 순간 ITEMS_DATABASE_URL 을 읽으므로 **정적 import 전에** 지운다(그래서 아래는 동적 import).
//  셸에 그 주소가 있으면(pg-test 를 돌리던 개발자) N12 가 실제 DB 를 조회해 «앱마다 error» 가 깨졌다.
delete process.env.ITEMS_DATABASE_URL;
delete process.env.LIVELY_TENANT_HEADER_SECRET;
const { decideConnectNext } = await import("../org/connect-next.js");
const { registry } = await import("./index.js");
const { CONNECT_APPS, routeFactsOf, githubViaOf, githubSlotKindOf, claudeLoginOf, chatgptStatusOf, aiStatusByName, aiStatusOf, stalledOf, markStalled, memberRouteReenabledWarning } = await import("./connect-status.js");
const { CHATGPT_WORK_APPS, chatgptLoginOf, chatgptWorkAppOfKey } = await import("../org/collect/chatgpt-apps.js");
const { tokenMeta } = await import("../org/credentials/oauth-broker.js");
const { decideRoutes, appRouteState } = await import("../org/connect-routes.js");
const { APP_REGISTRATIONS, registrationView, registrationMarkdown } = await import("../org/connect-registration.js");
const { REGISTER_SAVE, slackServerPayload, slackServerUsable } = await import("./connect-register.js");
const { MCP_SERVER_PRESETS } = await import("../org/delivery/mcp-server-presets.js");
const { CONNECT_SKILL_SPECS, CONNECT_NON_APP_SKILLS } = await import("../org/delivery/connect-skills.js");

let pass = 0;
const ok = (name: string) => { pass++; console.log(`ok  ${name}`); };

const T = true, F = false;
const f = (variant: ConnectFacts["variant"], needsApp: boolean, appReady: boolean, canRegister: boolean, canCollect: boolean, meConnected: boolean, collecting: boolean): ConnectFacts =>
  ({ variant, needsApp, appReady, canRegister, canCollect, meConnected, collecting });

// ── N1~N11 판정 표 ──
{
  const rows: Array<[string, ConnectFacts, string]> = [
    ["N1 매니지드·앱 미준비 → 관리자여도 준비 중", f("managed", T, F, T, T, F, F), "preparing"],
    ["N2 매니지드·앱 미준비 → 수집 중이어도 준비 중", f("managed", T, F, F, F, T, T), "preparing"],
    ["N3 셀프호스트·앱 미준비·등록 가능 → 앱 등록", f("selfhost", T, F, T, F, F, F), "register_app"],
    ["N4 셀프호스트·앱 미준비·등록 불가 → 관리자에게", f("selfhost", T, F, F, T, T, F), "ask_admin"],
    ["N5 셀프호스트·앱 미준비 → 수집 중이어도 앱 등록이 먼저", f("selfhost", T, F, T, T, T, T), "register_app"],
    ["N6 토큰 앱은 앱 준비를 보지 않는다 → 연결", f("selfhost", F, F, F, T, F, F), "connect"],
    ["N7 토큰 앱·수집 중 → 모으는 중", f("managed", F, F, F, F, F, T), "collecting"],
    ["N8 수집 중이면 내 연결이 없어도 모으는 중", f("selfhost", T, T, F, F, F, T), "collecting"],
    ["N9 앱 준비·미연결 → 연결", f("selfhost", T, T, F, T, F, F), "connect"],
    ["N10 연결됨·수집 꺼짐·켤 수 있음 → 범위 정하기", f("managed", T, T, F, T, T, F), "set_scope"],
    ["N11 연결됨·수집 꺼짐·켤 수 없음 → 관리자에게", f("selfhost", T, T, T, F, T, F), "ask_admin"],
  ];
  for (const [name, facts, want] of rows) assert.equal(decideConnectNext(facts), want, name);
  ok(`N1~N11 판정 표 ${rows.length}행`);
}

// ── N13 상태 도구의 앱 목록 = 연결 스킬 카탈로그의 앱 스킬 ──
{
  const skillIds = new Set(CONNECT_SKILL_SPECS.map((s) => s.id));
  for (const a of CONNECT_APPS) assert.ok(skillIds.has(`liv-connect-${a.app}`), `상태 도구의 앱 '${a.app}' 에 맞는 스킬 liv-connect-${a.app} 이 카탈로그에 없다`);
  const appSkills = CONNECT_SKILL_SPECS.filter((s) => /^liv-connect-/.test(s.id) && !CONNECT_NON_APP_SKILLS.has(s.id)).map((s) => s.id.slice("liv-connect-".length));
  assert.deepEqual(CONNECT_APPS.map((a) => a.app).sort(), appSkills.sort(), "앱 스킬과 상태 도구의 앱 목록이 같아야 한다(한쪽만 늘리면 입구가 넘길 곳을 잃는다)");
  ok(`N13 상태 도구 앱 ${CONNECT_APPS.length}개 ↔ 연결 스킬 카탈로그 일치`);
}

// ── N12 / Q6 앱 조회가 전부 실패해도 도구는 성공하고 앱마다 error 를 단다 ──
{
  const cap = registry.get("org_connect_status");
  assert.ok(cap, "registry 에 org_connect_status 가 없다(배선 확인)");
  assert.equal(cap!.expose.mcp, true, "MCP 로 열려 있어야 스킬이 부른다");
  const user = { userId: "__connect_status_test__", email: "t@example.invalid", scopes: ["memory"], projects: ["*"], tokenSource: "db" } as never;
  const r = await cap!.handler({}, user) as { variant: string; can_collect: boolean; apps: Array<{ app: string; skill: string; next: unknown; error?: string; can_register: boolean }> };
  assert.equal(r.apps.length, CONNECT_APPS.length, "앱 하나의 실패가 목록을 줄이면 안 된다");
  assert.equal(r.variant, "selfhost", "테넌트 헤더 비밀이 없는 테스트 환경 = selfhost");
  assert.equal(r.can_collect, true, "memory scope = 워크스페이스 관리(수집 켜기) 가능");
  for (const a of r.apps) {
    assert.equal(a.skill, `liv-connect-${a.app}`);
    assert.ok(a.error && a.error.length > 0, `DB 없는 환경에서 '${a.app}' 는 error 가 있어야 한다(배선이 진짜 조회를 탔는지)`);
    assert.equal(a.next, null, `조회 실패한 '${a.app}' 는 다음 걸음을 지어내지 않는다`);
  }
  // 조직 앱 등록은 관리자만 한다. 깃허브의 개인 연결과 토큰 경로는 아래 G2에서 별도로 확인한다.
  const byApp = new Map(r.apps.map((a) => [a.app, a]));
  assert.equal(byApp.get("slack")!.can_register, false);
  assert.equal(byApp.get("github")!.can_register, false);
  //  (#4970 길) 조회가 실패한 앱은 길을 지어내지 않는다.
  for (const a of r.apps as unknown as Array<{ app: string; routes: unknown; recommended: unknown }>) {
    assert.equal(a.routes, null, `조회 실패한 '${a.app}' 의 길은 null`);
    assert.equal(a.recommended, null, a.app);
  }
  await assert.rejects(cap!.handler({}, undefined as never), (e: unknown) => (e as { status?: number }).status === 401, "신원 없는 호출은 401");
  ok("N12 앱 조회 실패 — 도구는 성공, 앱마다 error·next=null · 권한별 can_register · 신원 없으면 401");
}

// ── (#4970 길) 앱마다 길 구성 — 사양 표 1 ──
{
  const want: Record<string, string[]> = {
    slack: ["app", "ai"], notion: ["app", "ai"], google: ["app", "ai"], linear: ["app"], outlook: ["app", "ai"], onedrive: ["app", "ai"], dropbox: ["app", "ai"],
    github: ["app"], gitlab: ["token"], clickup: ["token"], figma: ["token"], zotero: ["token"],
  };
  //  (#5999 결정 6) 구성원 토큰 길(app · token)은 한 사람에게 하나만 보인다 — 깃허브는 둘을 가졌지만 보이는 것은 앞선 하나다.
  const p = { app_ready: true, me_connected: false, collecting: false };
  const ctx = { heldBy: "workspace" as const, canRegister: false, canCollect: true, aiPolicy: "allowed" as const, aiMine: null };
  for (const a of CONNECT_APPS) {
    const d = decideRoutes(routeFactsOf(a, p, ctx));
    assert.deepEqual(d.routes.map((r) => r.kind), want[a.app], `${a.app} 의 길`);
    assert.ok(d.routes.filter((r) => r.kind !== "ai").length <= 1, `${a.app}: 구성원 토큰 길은 하나만 보인다`);
  }
  const ghD = decideRoutes(routeFactsOf(CONNECT_APPS.find((a) => a.app === "github")!, p, ctx));
  assert.deepEqual(ghD.member_token_kinds, ["app", "token"], "깃허브가 가진 구성원 토큰 길은 둘(관리자가 정할 수 있다)");
  assert.deepEqual(ghD.hidden.map((r) => r.kind), ["token"]);
  //  구글의 Claude 길은 지메일만 모은다 — 커넥터 앱 키가 gmail 이어야 «내 지메일 커넥터» 를 본다.
  assert.equal(CONNECT_APPS.find((a) => a.app === "google")!.routes.aiApp, "gmail");
  ok("G1 앱마다 길 구성(app · ai · token) — 사양 표와 같다 · 구글 Claude 길 = 지메일");
}

// ── (#4970 길) 깃허브 — 한 수집기를 앱 연결·개인 토큰이 함께 쓴다: 모으는 중이면 어느 길인가 ──
{
  const gh = CONNECT_APPS.find((a) => a.app === "github")!;
  const ctx = { heldBy: "workspace" as const, canRegister: true, canCollect: true, aiPolicy: "allowed" as const, aiMine: null };
  //  길마다의 사실은 보이는 길 + 보이지 않는 길 전부에서 본다(보이는 것은 하나 — 아래 shown).
  const ORDER = ["app", "ai", "token"];
  const allOf = (d: ReturnType<typeof decideRoutes>) => [...d.routes, ...d.hidden].sort((x, y) => ORDER.indexOf(x.kind) - ORDER.indexOf(y.kind));
  const st = (p: Parameters<typeof routeFactsOf>[1]) => allOf(decideRoutes(routeFactsOf(gh, p, ctx))).map((r) => `${r.kind}:${r.state}`);
  const shown = (p: Parameters<typeof routeFactsOf>[1]) => decideRoutes(routeFactsOf(gh, p, ctx)).routes.map((r) => `${r.kind}:${r.state}`);
  assert.deepEqual(shown({ app_ready: true, me_connected: true, collecting: true, via: { app: false, token: true } }), ["token:collecting"], "★ 보이는 길은 쓰고 있는 길 하나 — 개인 토큰으로 모으는 사람에게 앱 연결을 내밀지 않는다");
  assert.deepEqual(shown({ app_ready: true, me_connected: false, collecting: false, via: { app: false, token: false } }), ["app:connect"], "아직 연결 전 — 앞선 길(라이블리 앱) 하나");
  assert.deepEqual(st({ app_ready: true, me_connected: true, collecting: true, via: { app: true, token: false } }), ["app:collecting", "token:connect"], "앱으로 연결해 모으는 중");
  assert.deepEqual(st({ app_ready: true, me_connected: true, collecting: true, via: { app: false, token: true } }), ["app:connect", "token:collecting"], "★ 개인 토큰으로 모으는 중이면 토큰 길");
  assert.deepEqual(st({ app_ready: false, me_connected: true, collecting: true, via: { app: false, token: true } }), ["app:register", "token:collecting"], "앱 미등록이면 모으는 길은 토큰");
  assert.deepEqual(st({ app_ready: true, me_connected: false, collecting: true, via: { app: false, token: false } }), ["app:collecting", "token:connect"], "남의 연결로 모으는 중 — 앱이 있으면 앱 길");
  assert.deepEqual(st({ app_ready: true, me_connected: true, collecting: false, via: { app: true, token: true } }), ["app:set_scope", "token:set_scope"], "둘 다 연결 · 수집 꺼짐");
  //  내 연결 종류 — 같은 칸(github_pat)이라 meta 로 가른다.
  const row = (scope_key: string, meta: Record<string, unknown>) => ({ kind: "github_pat", scope_key, has_secret: true, meta });
  //  묶음 meta 는 저장 코드가 만드는 그대로(oauth-broker tokenMeta) — 저장 모양이 바뀌면 여기서 깨진다.
  const bundleMeta = tokenMeta({ access_token: "a", token_type: "bearer", expires_in: 28800, refresh_token: "r" } as never);
  assert.deepEqual(githubViaOf([row("", bundleMeta)]), { app: true, token: false }, "[GitHub 연결] 의 토큰 묶음");
  assert.deepEqual(githubViaOf([row("", { auth_header: "Authorization", token_prefix: "Bearer " })]), { app: false, token: true }, "★ 연결 스킬대로 scope_key \"\" 로 넣은 개인 토큰");
  assert.deepEqual(githubViaOf([row("github.com", {})]), { app: false, token: true }, "옛 수집기 폼의 개인 토큰(호스트)");
  assert.deepEqual(githubViaOf([{ ...row("", { token_type: "bearer" }), has_secret: false }, { kind: "slack_oauth", scope_key: "", has_secret: true, meta: { token_type: "bearer" } }]), { app: false, token: false }, "값 없는 칸 · 다른 앱 칸은 안 센다");
  //  수집기가 실제로 쓰는 칸 — 수집기와 같은 규칙(호스트 칸 먼저 → "" 칸 → 아무거나).
  const pat = (scope_key: string) => row(scope_key, { auth_header: "Authorization", token_prefix: "Bearer " });
  assert.equal(githubSlotKindOf([row("", bundleMeta)]), "app");
  assert.equal(githubSlotKindOf([pat("")]), "token");
  assert.equal(githubSlotKindOf([row("", bundleMeta), pat("github.com")]), "token", "★ 묶음과 호스트 개인 토큰이 함께면 수집기는 개인 토큰을 쓴다");
  assert.equal(githubSlotKindOf([]), null);
  //  모으는 칸이 개인 토큰이면 — 내가 앱으로 연결돼 있어도 «개인 토큰으로 모으는 중».
  const st2 = (via: { app: boolean; token: boolean; collecting?: "app" | "token" | null }, app_ready = true) =>
    allOf(decideRoutes(routeFactsOf(gh, { app_ready, me_connected: true, collecting: true, via }, ctx))).map((r) => `${r.kind}:${r.state}`);
  assert.deepEqual(st2({ app: true, token: false, collecting: "token" }), ["app:set_scope", "token:collecting"], "★ 남이 개인 토큰으로 모으는 중");
  assert.deepEqual(st2({ app: false, token: true, collecting: "app" }), ["app:collecting", "token:set_scope"], "남이 앱 연결로 모으는 중");
  ok("G2 깃허브 앱 연결·개인 토큰 — 모으는 길 가르기 · 내 연결 종류(저장 코드의 meta) · 수집기가 쓰는 칸");
}

// ── (#4970 길) Claude 커넥터 기록 → ai 길 ──
{
  const sl = CONNECT_APPS.find((a) => a.app === "slack")!;
  const p = { app_ready: true, me_connected: false, collecting: false };
  //  ★ 기록의 앱 이름은 claude.ai 가 보여 주는 이름 그대로다(Slack · Gmail · Notion · Google Drive — 대소문자 보존). 그 모양으로 시험한다.
  type Row = { app: string; status: "connected" | "needs-auth" | "failed" | "pending" | "unknown" | "removed" };
  const mine = (rows: Row[]) => aiStatusByName(rows);
  const ai = (aiPolicy: "allowed" | "blocked" | "unknown", aiMine: ReturnType<typeof mine> | null, app = sl) =>
    decideRoutes(routeFactsOf(app, p, { heldBy: "lively", canRegister: false, canCollect: true, aiPolicy, aiMine })).routes.find((r) => r.kind === "ai")!.state;
  assert.equal(ai("allowed", mine([{ app: "Slack", status: "connected" }])), "connected", "★ 기록 이름 «Slack» → 슬랙 길 연결됨");
  assert.equal(ai("allowed", mine([{ app: "Slack", status: "needs-auth" }])), "reconnect");
  assert.equal(ai("allowed", mine([{ app: "Gmail", status: "connected" }])), "connect", "다른 앱의 커넥터를 슬랙으로 치지 않는다");
  const gg = CONNECT_APPS.find((a) => a.app === "google")!;
  const no = CONNECT_APPS.find((a) => a.app === "notion")!;
  assert.equal(ai("allowed", mine([{ app: "Gmail", status: "connected" }]), gg), "connected", "구글의 Claude 길 = 지메일 커넥터");
  assert.equal(ai("allowed", mine([{ app: "Google Drive", status: "connected" }]), gg), "connect", "드라이브 커넥터는 이 길(지메일 수집)이 아니다");
  assert.equal(ai("allowed", mine([{ app: "Notion", status: "connected" }]), no), "connected");
  //  앱 키와 커넥터 이름이 다른 앱도 표(connectorOfApp)로 맞춘다 — 드라이브는 키 gdrive · 이름 «Google Drive».
  const drive = { routes: { aiApp: "gdrive" } } as Parameters<typeof routeFactsOf>[0];
  assert.equal(ai("allowed", mine([{ app: "Google Drive", status: "connected" }]), drive as never), "connected", "★ 키 gdrive ↔ 이름 Google Drive");
  assert.equal(ai("allowed", null), "connect", "기록을 못 읽으면 «연결» 로 권한다(R14)");
  assert.equal(ai("unknown", mine([{ app: "Slack", status: "connected" }])), "off", "정책을 못 읽으면 꺼짐(fail-closed)");
  //  마지막 확인 → 서버의 Claude 로그인. 로그인 사유가 아닌 실패는 모른다.
  assert.equal(claudeLoginOf(null), null, "확인한 적 없음");
  assert.equal(claudeLoginOf({ ok: true, error: null }), true);
  assert.equal(claudeLoginOf({ ok: false, error: "not-logged-in" }), false);
  assert.equal(claudeLoginOf({ ok: false, error: "not-claude-ai-login" }), false, "API 키 로그인 = claude.ai 커넥터가 없다");
  assert.equal(claudeLoginOf({ ok: false, error: "timeout" }), null, "시간 초과는 로그인 문제가 아니다");
  const needs = decideRoutes(routeFactsOf(sl, p, { heldBy: "lively", canRegister: false, canCollect: true, aiPolicy: "allowed", aiMine: mine([]), aiLogin: false })).routes[1]!.needs;
  assert.equal(needs, "claude_login", "로그인 없음이 길까지 이어진다(배선)");
  ok("G3 Claude 커넥터 기록 → ai 길 상태(앱 키 · 못 읽음 · 정책) · 서버 Claude 로그인 → «로그인부터»");
}

// ── (#4970 리뷰) 옛 next 와 라이블리 앱 길 — 같은 판정 두 벌이 어긋나지 않는다(앱이 있어야 켜지는 앱, 모든 조합) ──
{
  const B = [true, false];
  const NEXT_OF: Record<string, string> = { register: "register_app", ask_admin: "ask_admin", preparing: "preparing", connect: "connect", set_scope: "set_scope", collecting: "collecting" };
  let n = 0;
  for (const variant of ["managed", "selfhost"] as const) for (const ready of B) for (const canRegister of B) for (const canCollect of B) for (const meConnected of B) for (const collecting of B) {
    const next = decideConnectNext({ variant, needsApp: true, appReady: ready, canRegister, canCollect, meConnected, collecting });
    const st = appRouteState({ ready, heldBy: variant === "managed" ? "lively" : "workspace", canRegister, canCollect, meConnected, collecting });
    assert.equal(NEXT_OF[st], next, `${variant} ready=${ready} reg=${canRegister} col=${canCollect} me=${meConnected} on=${collecting}: 앱 길 ${st} ≠ next ${next}`);
    n++;
  }
  ok(`G6 옛 next = 라이블리 앱 길 상태 — ${n}조합`);
}

// ── (#4970 앱 등록) 안내 데이터 — 화면·스킬 한 벌 (R16·R17) ──
{
  assert.deepEqual(Object.keys(APP_REGISTRATIONS).sort(), Object.keys(REGISTER_SAVE).sort(), "안내가 있는 앱 = 저장할 수 있는 앱");
  const needsApp = CONNECT_APPS.filter((a) => a.routes.app).map((a) => a.app).sort();
  assert.deepEqual(Object.keys(APP_REGISTRATIONS).sort(), needsApp, "라이블리 앱 길이 있는 앱마다 안내가 있다");
  const v = registrationView("notion", { callbackUrl: "https://acme.example/oauth/callback", gatewayUrl: "https://acme.example" })!;
  const cb = v.steps.find((s) => s.copy?.what === "callback_url")!;
  assert.equal(cb.copy!.value, "https://acme.example/oauth/callback", "돌아올 주소 자리에 실제 값");
  assert.deepEqual(v.missing, []);
  const none = registrationView("github", { callbackUrl: null, gatewayUrl: null })!;
  assert.deepEqual(none.missing.sort(), ["callback_url", "gateway_url"], "공개 주소가 없으면 «먼저 할 일» 로 알린다");
  assert.equal(registrationView("gitlab", { callbackUrl: null, gatewayUrl: null }), null, "앱 등록이 없는 앱");
  for (const app of Object.keys(APP_REGISTRATIONS)) {
    assert.ok(registrationView(app, { callbackUrl: null, gatewayUrl: null })!.missing.includes("callback_url"), `★ ${app}: 공개 주소가 없으면 «먼저 할 일» 이 선다(슬랙의 앱 만들기 링크 포함)`);
  }
  for (const app of Object.keys(APP_REGISTRATIONS)) {
    const md = registrationMarkdown(app);
    for (const s of APP_REGISTRATIONS[app]!.steps) assert.ok(md.includes(s.text), `${app}: 스킬 안내에 화면과 같은 걸음이 없다 — «${s.text.slice(0, 20)}…»`);
    assert.match(md, /`prereq\.callback_url`/, `${app}: 돌아올 주소 없음 처리`);
    assert.match(md, new RegExp("org_connect_register \\{ app:\"" + app + "\""), `${app}: 대화 대안이 한 문을 쓴다`);
    assert.doesNotMatch(md, /\{callback_url\}|\{gateway_url\}/, `${app}: 자리표가 그대로 남았다`);
  }
  //  알아 둘 것 — 화면(view)과 스킬(markdown)에 같은 글로.
  for (const app of Object.keys(APP_REGISTRATIONS)) {
    const notes = APP_REGISTRATIONS[app]!.notes ?? [];
    assert.deepEqual(registrationView(app, { callbackUrl: "https://x.example/oauth/callback", gatewayUrl: "https://x.example" })!.notes, notes, `${app}: 화면 알아 둘 것`);
    for (const n of notes) assert.ok(registrationMarkdown(app).includes(n), `${app}: 스킬에 알아 둘 것이 없다 — «${n.slice(0, 20)}…»`);
  }
  assert.ok((APP_REGISTRATIONS.google!.notes ?? []).some((n) => /100개/.test(n)), "구글 미검증 앱 계정 한도를 미리 알린다");
  //  깃허브 키는 파일로 받는다 — 붙여 넣기 실수(경로·잘린 값)가 흔하다.
  assert.equal(APP_REGISTRATIONS.github!.fields.find((f) => f.key === "private_key")!.file, true);
  ok("G4 앱 등록 안내 — 앱 목록 일치 · 자리표 채움 · 주소 없으면 먼저 할 일 · 스킬 글 = 화면 글");
}

// ── (#4970 앱 등록) 저장 문 — 권한·값 확인은 DB 전에 ──
{
  const cap = registry.get("org_connect_register");
  assert.ok(cap, "registry 에 org_connect_register 가 없다");
  const member = { userId: "m", email: "m@example.invalid", scopes: ["memory"], projects: ["*"], tokenSource: "db" } as never;
  const reader = { userId: "r", email: "r@example.invalid", scopes: ["context"], projects: ["*"], tokenSource: "db" } as never;
  const admin = { userId: "a", email: "a@example.invalid", scopes: ["memory", "admin"], projects: ["*"], tokenSource: "db" } as never;
  const st = (p: Promise<unknown>) => p.then(() => 200, (e) => (e as { status?: number }).status ?? 500);
  assert.equal(await st(cap!.handler({ app: "nope", values: {} }, admin)), 400, "모르는 앱");
  assert.equal(await st(cap!.handler({ app: "slack", values: { client_id: "x", client_secret: "y" } }, member)), 403, "★ 슬랙은 관리자만(금고 등록 권한)");
  const github = registry.get("org_github_app_register")!;
  for (const user of [reader, member, { ...admin as object, grants: { admin: "read" } } as never]) {
    assert.equal(await st(cap!.handler({ app: "github", values: {} }, user)), 403);
    assert.equal(await st(github.handler({}, user)), 403);
  }
  assert.equal(await st(github.handler({}, admin)), 400, "관리자만 값 검사에 도달한다");
  assert.equal(await st(github.handler({}, undefined as never)), 401);
  assert.equal(registry.get("org_github_connect")!.scope, "items");
  assert.equal(await st(cap!.handler({ app: "notion", values: { client_id: "x" } }, admin)), 400, "빠진 값은 저장 전에 거른다");
  assert.equal(await st(cap!.handler({ app: "notion", values: { client_id: "  ", client_secret: "y" } }, admin)), 400, "공백뿐인 값");
  assert.equal(await st(cap!.handler({ app: "notion", values: { client_id: "x", client_secret: "y" } }, undefined as never)), 401);
  //  권한 두 벌이 어긋나지 않게 — 저장 문의 권한 = 상태 도구의 등록 권한(can_register) = 실제로 부르는 도구의 선언 권한.
  for (const a of CONNECT_APPS) {
    const save = REGISTER_SAVE[a.app];
    if (!save) continue;
    assert.equal(save.by, a.registerBy, `${a.app}: 저장 문 권한 = 상태 도구의 registerBy`);
    const target = registry.get(save.github ? "org_github_app_register" : "org_credential_set")!;
    assert.equal(target.scope, save.by === "admin" ? "admin" : "memory", `${a.app}: 부르는 도구(${target.name})의 선언 권한과 같다`);
  }
  //  슬랙 연결 창구 — 만드는 값은 [연결]이 받는 모양이고(slackAppReady 의 조건), 관리 ▸ 도구의 프리셋과 같다.
  const pay = slackServerPayload() as Record<string, unknown>;
  assert.ok(slackServerUsable(pay as never), "만드는 창구가 [연결]을 받는 모양");
  const pre = MCP_SERVER_PRESETS.find((x) => x.name === "slack")!;
  assert.deepEqual([pay.url, pay.auth_kind, pay.scope, pay.level, pay.pii_scrub], [pre.url, pre.auth_kind, pre.scope, pre.level, pre.pii_scrub], "프리셋과 같은 값");
  assert.equal(slackServerUsable(null), false, "없으면 만든다");
  assert.equal(slackServerUsable({ mode: "proxy", auth_mode: "oauth", auth_kind: "slack_oauth", enabled: false } as never), true, "★ 꺼 둔 행이라도 모양이 맞으면 덮지 않는다");
  assert.equal(slackServerUsable({ mode: "client", auth_mode: "oauth", auth_kind: "slack_oauth" } as never), false, "모양이 틀리면 만든다");
  ok("G5 앱 등록 저장 문 — 모르는 앱 400 · 슬랙과 깃허브 관리자만 · 빠진 값 400 · 신원 없음 401 · 권한 세 벌 일치 · 슬랙 창구 모양");
}

// ── (#5040) 자동 수집 멈춤 — 수집기는 켜져 있는데 주기 잡이 연속 실패로 꺼졌다. 셀프호스트에서 이틀 동안 «수집 중» 으로 보였다. ──
{
  const stalledJob = { enabled: false, interval_sec: 1800, fail_streak: 6, auto_disabled_at: "2026-10-26 08:31:22+00", auto_disabled_reason: "연속 실패 6회" };
  const liveJob = { enabled: true, interval_sec: 600, fail_streak: 0, auto_disabled_at: null, auto_disabled_reason: null };
  const col = (id: number, preset_key: string, label: string, sync_job: typeof stalledJob | typeof liveJob, enabled = true, instance_key = "lively-member") =>
    ({ id, preset_key, instance_key, label, enabled, sync_job, last_run: { id: id * 10, status: "error", mode: "incremental", started_at: "x", finished_at: "y", error: "봇이 초대된 채널 0개" } });
  const COLS = [
    col(2, "slack", "Slack — 팀 공개 채널", stalledJob), col(3, "slack", "Slack — Lively 봇이 초대된 채널", liveJob),
    col(1, "linear", "Linear — 워크스페이스 이슈·문서", stalledJob), col(7, "gmail", "Gmail — 팀 메일", stalledJob),
    col(8, "gdrive", "Google Drive — 팀 문서", stalledJob, false),
  ];
  const sl = stalledOf("slack", COLS, "m1");
  assert.deepEqual(sl.map((s) => s.id), [2], "F1 슬랙은 멈춘 검색 수집기만(돌고 있는 봇 수집기·다른 앱 제외)");
  assert.match(sl[0]!.note, /«Slack — 팀 공개 채널»/, "F1 안내가 그 수집기 이름을 말한다");
  assert.deepEqual(stalledOf("google", COLS, "m1").map((s) => s.id), [7], "F1 구글은 지메일·드라이브 둘 다 본다(꺼진 드라이브는 멈춤이 아니다)");
  assert.deepEqual(stalledOf("notion", COLS, "m1"), [], "F1 수집기가 없는 앱은 빈 배열");
  //  F4 사람마다 하나인 수집기(zotero — instance `<instance>:<구성원 id>`) — 부른 사람의 것만. 남의 멈춤을 내 상태로 말하지 않는다.
  const Z = [col(21, "zotero", "Zotero (alice)", stalledJob, true, "lively-member:alice"), col(22, "zotero", "Zotero (bob)", liveJob, true, "lively-member:bob")];
  assert.deepEqual(stalledOf("zotero", Z, "bob"), [], "F4 내 수집기는 멀쩡한데 남의 멈춤이 보인다 — [다시 켜기]가 남의 수집기를 켠다");
  assert.deepEqual(stalledOf("zotero", Z, "alice").map((s) => s.id), [21], "F4 내 멈춘 수집기는 보인다");
  assert.deepEqual(stalledOf("zotero", Z, "ali").map((s) => s.id), [], "F4 접두가 같은 다른 사람과 섞이지 않는다");
  //  F5(#5999) 사람마다 하나가 되기 전의 옛 단일 수집기(키에 구성원이 없다)도 주인이 있다 — 남의 연결로 도는 멈춤은 내 것이 아니다.
  const legacy = (owner: string) => [{ ...col(31, "github", "GitHub — 내 저장소의 이슈·PR", stalledJob), config: { token_source: `member:${owner}` } }];
  assert.deepEqual(stalledOf("github", legacy("alice"), "bob"), [], "F5 남의 연결로 도는 옛 수집기의 멈춤을 내 상태로 말하지 않는다");
  assert.deepEqual(stalledOf("github", legacy("alice"), "alice").map((s) => s.id), [31], "F5 내 연결로 도는 옛 수집기의 멈춤은 보인다");
  //   주인이 없는 수집기(봇 · 붙여 넣은 토큰)와 워크스페이스에 하나인 앱(ClickUp)은 누구에게나 보인다.
  const bot = [{ ...col(32, "slack", "Slack — Lively 봇이 초대된 채널", stalledJob), config: { token_source: "bot" } }];
  assert.deepEqual(stalledOf("slack", bot, "bob").map((s) => s.id), [32], "F5 봇 수집기의 멈춤은 누구에게나 보인다");
  const cu = [{ ...col(33, "clickup", "ClickUp", stalledJob), config: { token_source: "member:alice" } }];
  assert.deepEqual(stalledOf("clickup", cu, "bob").map((s) => s.id), [33], "F5 워크스페이스에 하나인 앱은 누구의 연결이든 보인다");
  ok("F1 앱별 멈춘 수집기 — 그 앱 프리셋만 · 구글 둘 · 꺼진 수집기 제외");

  const routes = decideRoutes(routeFactsOf(CONNECT_APPS.find((a) => a.app === "slack")!,
    { app_ready: true, me_connected: true, collecting: true },
    { heldBy: "workspace", canRegister: true, canCollect: true, aiPolicy: "allowed", aiMine: null, aiLogin: null })).routes;
  assert.ok(routes.some((r) => r.kind === "app" && r.state === "collecting") && routes.some((r) => r.kind === "ai"), "배선: 앱 길(모으는 중)과 Claude 길이 있다");
  const marked = markStalled(routes, sl);
  assert.deepEqual(marked.map((r) => [r.kind, r.state]), routes.map((r) => [r.kind, r.state]), "F2 상태·순서는 그대로");
  assert.equal(marked.find((r) => r.kind === "app")!.stalled, true, "F2 모으는 앱 길에 멈춤 표시");
  assert.equal(marked.find((r) => r.kind === "ai")!.stalled, undefined, "F2 Claude 길(조직 수집기가 아님)엔 표시하지 않는다");
  //  계약 — 지금 판정은 Claude 길을 collecting 으로 내지 않지만, 낸다 해도 그건 조직 수집기가 아니다(멈춤은 조직 수집기 사정).
  const synthetic = markStalled([{ kind: "ai", state: "collecting", ai_app: "slack" }, { kind: "token", state: "collecting" }, { kind: "app", state: "connect" }], sl);
  assert.deepEqual(synthetic.map((r) => r.stalled ?? null), [null, true, null], "F2 Claude 길·모으지 않는 길엔 표시하지 않고 개인 토큰 길엔 표시");
  assert.equal(markStalled(routes, []), routes, "F3 멈춤이 없으면 길을 건드리지 않는다");
  ok("F2·F3 길 표시 — 모으는 app·token 길만 stalled · 상태·순서 그대로 · 멈춤 없으면 그대로");
}

// ── (#5999) ChatGPT 길 — 출시 스위치가 켜진 워크스페이스의, 길을 여는 앱(구글)에만 ──
// 엣지 표(스위치 × 앱 × 내 chatgpt 기록 → 길):
//  H1 스위치 꺼짐(ctx.chatgpt 없음 · null)            → 어느 앱에도 ChatGPT 길이 없다 · 구글의 길이 종전과 글자까지 같다(대조 행)
//  H2 켜짐 · 기록 없음                                → 구글에만 맨 뒤 ai/chatgpt «connect» + 화면 주소(업무 앱 표의 실측 값)
//  H3 켜짐 · 로그인 없음(마지막 확인)                 → needs chatgpt_login
//  H4 켜짐 · 기록 «Gmail» connected / needs-auth      → connected / reconnect · 다른 앱(Google Drive)의 기록은 지메일로 치지 않는다
//  H5 켜져도 다른 앱(슬랙 · 노션 …)의 길은 그대로 · 구글의 앞 길과 권하는 길도 그대로
//  H6 마지막 ChatGPT 확인 → 로그인 판정 표(chatgptLoginOf)
//  H7 길을 여는 앱 표 = 구글 하나 · 그 앱 키는 업무 앱 표에 있고 화면 주소는 chatgpt.com/apps 의 https 주소다
{
  const p = { app_ready: false, me_connected: false, collecting: false };
  const base = { heldBy: "lively" as const, canRegister: false, canCollect: true, aiPolicy: "allowed" as const, aiMine: aiStatusByName([{ app: "Gmail", status: "connected" as const }]), aiLogin: true };
  const gg = CONNECT_APPS.find((a) => a.app === "google")!;
  type Row = { app: string; status: "connected" | "needs-auth" | "failed" | "pending" | "unknown" | "removed" };
  const on = (rows: Row[] | null, login: boolean | null = null) => ({ mine: rows ? aiStatusByName(rows) : null, login });
  const routesOf = (a: (typeof CONNECT_APPS)[number], chatgpt?: ReturnType<typeof on> | null) => decideRoutes(routeFactsOf(a, p, { ...base, ...(chatgpt === undefined ? {} : { chatgpt }) }));
  const gptOf = (chatgpt: ReturnType<typeof on>) => routesOf(gg, chatgpt).routes.find((r) => r.provider === "chatgpt");

  // H1
  const off = routesOf(gg);
  assert.deepEqual(off.routes, [{ kind: "app", state: "preparing" }, { kind: "ai", state: "connected", ai_app: "gmail" }], "H1 구글의 길(스위치 꺼짐)");
  assert.equal(JSON.stringify(routesOf(gg, null)), JSON.stringify(off), "H1 ctx.chatgpt 가 null 이어도 같다");
  for (const a of CONNECT_APPS) {
    assert.equal(routeFactsOf(a, p, base).chatgpt, undefined, `H1 ${a.app}: 스위치가 꺼졌는데 ChatGPT 사실이 실린다`);
    assert.equal(JSON.stringify(routesOf(a)).includes("chatgpt"), false, `H1 ${a.app}`);
  }

  for (const app of ["outlook", "onedrive"]) {
    const spec = CONNECT_APPS.find((a) => a.app === app)!;
    const chatgpt = on([{ app: "Microsoft Outlook Email", status: "connected" }]);
    const d = routesOf(spec, chatgpt);
    assert.equal(d.routes.at(-1)?.state, app === "outlook" ? "connected" : "connect");
    if (app === "outlook") assert.equal(d.routes[d.recommended].provider, "chatgpt");
    assert.equal(routesOf(spec, on([{ app: "Microsoft SharePoint", status: "connected" }])).routes.at(-1)?.state,
      app === "onedrive" ? "connected" : "connect");
    assert.ok(d.routes.filter(r => r.kind === "ai").every(r => r.connection_only && r.state !== "collecting"));
    const retry = decideRoutes(routeFactsOf(spec, p, { ...base, aiMine: aiStatusByName([{ app: "Microsoft 365", status: "needs-auth" }]),
      chatgpt: on([{ app: app === "outlook" ? "Microsoft Outlook Email" : "Microsoft SharePoint", status: "connected" }]) }));
    assert.equal(retry.routes[retry.recommended].provider, "chatgpt");
    const ms = { ...base, aiMine: aiStatusByName([{ app: "Microsoft 365", status: "connected" }]), chatgpt };
    const linked = decideRoutes(routeFactsOf(spec, p, ms));
    assert.equal(linked.routes.find(r => r.kind === "ai" && !r.provider)?.state, "connected");
    const blocked = decideRoutes(routeFactsOf(spec, p, { ...ms, aiPolicy: "blocked" }));
    assert.ok(blocked.routes.filter(r => r.kind === "ai").every(r => r.state === "off"));
  }

  //  (#6921) 아웃룩 — Claude 의 Microsoft 365 로는 모은다. ChatGPT 의 Outlook Email 은 아직 연결 확인까지다.
  //   OM1 직접 읽을 수 없는 워크스페이스(정책 · 자리 · 공개범위)에서는 두 길 모두 연결 전용 그대로 · OM2 읽을 수 있으면 Claude 길만 풀린다 ·
  //   OM3 둘 다 연결됨이면 Claude 를 권한다 · OM4 Claude 만 다시 로그인이면 모으는 길을 먼저 고친다 · OM5 ChatGPT 에만 연결돼 있으면 종전대로 그 연결을 보인다 ·
  //   OM6 Claude 길을 꺼 두었으면 ChatGPT 연결을 보인다 · OM7 라이블리 앱이 모으는 중이면 그 길 · OM8 원드라이브 · 드롭박스는 그대로 연결 전용
  {
    const spec = CONNECT_APPS.find((a) => a.app === "outlook")!;
    const gptOn = on([{ app: "Microsoft Outlook Email", status: "connected" }]);
    const claude = (status: "connected" | "needs-auth") => aiStatusByName([{ app: "Microsoft 365", status }]);
    const route = (o: Record<string, unknown> = {}, probe = p) => decideRoutes(routeFactsOf(spec, probe, { ...base, aiMine: aiStatusByName([]), chatgpt: gptOn, canReadDirect: true, ...o }));
    const seen = (d: ReturnType<typeof route>) => d.routes.map((r) => `${r.provider ?? r.kind}:${r.state}${r.connection_only ? "/only" : ""}`);
    const pick = (d: ReturnType<typeof route>) => { const r = d.routes[d.recommended]!; return r.provider ?? r.kind; };
    for (const canReadDirect of [undefined, false]) {
      assert.deepEqual(seen(route({ aiMine: claude("connected"), canReadDirect })), ["app:preparing", "ai:connected/only", "chatgpt:connected/only"], `OM1 ${canReadDirect}`);
    }
    const both = route({ aiMine: claude("connected") });
    assert.deepEqual(seen(both), ["app:preparing", "ai:connected", "chatgpt:connected/only"], "★ OM2 Claude 길만 풀린다");
    assert.equal(both.routes.at(-1)!.ai_collect, undefined, "★ OM2 ChatGPT 아웃룩을 모을 수 있다고 말한다");
    assert.equal(pick(both), "ai", "OM3");
    const retry = route({ aiMine: claude("needs-auth") });
    assert.deepEqual([seen(retry)[1], pick(retry)], ["ai:reconnect", "ai"], "★ OM4 모으던 길이 끊겼는데 모으지 못하는 길을 권한다");
    assert.equal(pick(route()), "chatgpt", "OM5");
    const off = route({ aiMine: claude("connected"), memberOff: { claude: true } });
    assert.deepEqual([seen(off)[1], pick(off)], ["ai:off", "chatgpt"], "OM6");
    assert.equal(pick(route({ aiMine: claude("connected") }, { app_ready: true, me_connected: true, collecting: true })), "app", "OM7");
    for (const app of ["onedrive", "dropbox"]) {
      const d = decideRoutes(routeFactsOf(CONNECT_APPS.find((a) => a.app === app)!, p, { ...base, chatgpt: gptOn, canReadDirect: true }));
      assert.ok(d.routes.length === 2 && d.routes.every((r) => r.connection_only === true), `★ OM8 ${app} 를 모을 수 있다고 말한다`);
    }
  }

  //  (#6546) 드롭박스 — 원드라이브와 같은 «연결 전용» 앱이다. 라이블리 앱 길 · 수집기가 없고, Claude 의 Dropbox 커넥터 · ChatGPT 의 Dropbox 앱에 연결만 한다.
  //   엣지 표: DB1 표의 줄(이름 · 앱 등록 불요 · 길 칸) · DB2 프로브는 모두 거짓 · DB3 Claude 기록 «Dropbox» connected → Claude 길 connected(대소문자 무시) ·
  //   DB4 ChatGPT 기록 «Dropbox» connected → ChatGPT 길 connected · DB5 ChatGPT 설치 주소는 잰 적이 없어 길에 싣지 않는다 ·
  //   DB6 두 길 모두 connection_only · 어떤 기록이어도 collecting 이 아니다 · DB7 다른 앱의 기록(Microsoft 365 · SharePoint)으로 연결됨이 되지 않는다 ·
  //   DB8 관리자가 막으면 두 길 모두 off · DB9 아무것도 연결 전이면 두 길 모두 connect
  {
    const db = CONNECT_APPS.find((a) => a.app === "dropbox");
    assert.ok(db, "DB1 서버 연결 표에 드롭박스가 없다");
    assert.deepEqual({ label: db!.label, needsApp: db!.needsApp, registerBy: db!.registerBy, routes: db!.routes },
      { label: "드롭박스", needsApp: false, registerBy: "admin", routes: { app: true, appWhenReady: true, aiApp: "dropbox", chatgptApp: "dropbox", connectionOnly: true } }, "DB1 표의 줄");
    assert.equal(CONNECT_APPS.findIndex((a) => a.app === "dropbox"), CONNECT_APPS.findIndex((a) => a.app === "onedrive") + 1, "DB1 원드라이브 바로 뒤");
    //  DB2 (#6921) — 라이블리 앱 길: 라이블리가 앱을 쥐는데 준비 전이면 길을 싣지 않는다(AI 계정 길만 있던 때와 같다). 준비되면 맨 앞에 선다. 셀프호스트는 준비 전에도 «앱 등록» 이 보인다.
    for (const app of ["onedrive", "dropbox"]) {
      const spec = CONNECT_APPS.find((a) => a.app === app)!;
      const first = (ready: boolean, heldBy: "lively" | "workspace", canRegister = false) =>
        decideRoutes(routeFactsOf(spec, { app_ready: ready, me_connected: false, collecting: false }, { ...base, heldBy, canRegister })).routes.map((r) => `${r.kind}:${r.state}`)[0];
      assert.equal(first(false, "lively"), "ai:connect", `★ DB2 ${app} 준비 전 매니지드`);
      assert.equal(first(true, "lively"), "app:connect", `★ DB2 ${app} 준비된 매니지드`);
      assert.equal(first(false, "workspace", true), "app:register", `★ DB2 ${app} 셀프호스트`);
      const on = decideRoutes(routeFactsOf(spec, { app_ready: true, me_connected: true, collecting: true }, base)).routes[0]!;
      assert.equal(`${on.kind}:${on.state}:${on.connection_only ?? false}`, "app:collecting:false", `★ DB2 ${app} 모으는 중`);
    }
    //  DB3 — aiStatusOf 는 커넥터 이름 표(connectorOfApp)에 없는 앱 키를 그 키 그대로 찾는다: «dropbox» 와 Claude 의 «Dropbox» 가 대소문자 무시로 맞는다.
    assert.equal(aiStatusOf(aiStatusByName([{ app: "Dropbox", status: "connected" }]), "dropbox"), "connected", "★ DB3 Claude 기록의 Dropbox 를 찾지 못한다");
    assert.equal(aiStatusOf(aiStatusByName([{ app: " DROPBOX ", status: "needs-auth" }]), "dropbox"), "needs-auth", "DB3 대소문자 · 공백을 접는다");
    const claudeDb = decideRoutes(routeFactsOf(db!, p, { ...base, aiMine: aiStatusByName([{ app: "Dropbox", status: "connected" }]), chatgpt: on([]) }));
    assert.deepEqual(claudeDb.routes.map((r) => `${r.provider ?? "claude"}:${r.state}`), ["claude:connected", "chatgpt:connect"], "★ DB3 Claude 의 Dropbox 연결이 Claude 길에 닿지 않는다");
    assert.equal(claudeDb.routes[claudeDb.recommended]!.provider, undefined, "DB3 이어진 길(Claude)을 권한다");
    const gptDb = decideRoutes(routeFactsOf(db!, p, { ...base, aiMine: aiStatusByName([]), chatgpt: on([{ app: "Dropbox", status: "connected" }]) }));
    assert.deepEqual(gptDb.routes.map((r) => `${r.provider ?? "claude"}:${r.state}`), ["claude:connect", "chatgpt:connected"], "★ DB4 ChatGPT 의 Dropbox 연결이 ChatGPT 길에 닿지 않는다");
    assert.equal(gptDb.routes[gptDb.recommended]!.provider, "chatgpt", "DB4 이어진 길(ChatGPT)을 권한다");
    //  DB5 — chatgpt-apps 표의 Dropbox 줄에는 installUrl 이 없다(잰 적 없음 — 지어내지 않는다). 길에 주소 칸이 없으면 화면은 null 로 다룬다.
    assert.equal(chatgptWorkAppOfKey("dropbox")?.installUrl, undefined, "DB5 Dropbox 의 ChatGPT 설치 주소는 잰 적이 없다");
    for (const d of [claudeDb, gptDb]) {
      const g = d.routes.find((r) => r.provider === "chatgpt")!;
      assert.equal(g.ai_connect_url ?? null, null, "★ DB5 잰 적 없는 설치 주소가 길에 실렸다");
      assert.equal(g.ai_app, "dropbox");
    }
    //  DB6 — 연결 전용: 어떤 기록 · 로그인이어도 수집 중이 아니다.
    for (const st of ["connected", "needs-auth", "failed"] as const) for (const login of [null, false, true]) {
      const d = decideRoutes(routeFactsOf(db!, { app_ready: true, me_connected: true, collecting: true },
        { ...base, aiLogin: login, aiMine: aiStatusByName([{ app: "Dropbox", status: st }]), chatgpt: on([{ app: "Dropbox", status: st }], login) }));
      const ai = d.routes.filter((r) => r.kind === "ai");
      assert.ok(ai.length === 2 && ai.every((r) => r.connection_only === true), `DB6 ${st}/${login} AI 길 둘 모두 연결 전용`);
      assert.ok(ai.every((r) => r.state !== "collecting"), `★ DB6 ${st}/${login} 연결 전용 앱이 «모으는 중» 이 됐다`);
    }
    //  DB7 — 원드라이브의 연결 증명(Microsoft 365 · SharePoint)을 빌려 쓰지 않는다.
    const msOnly = decideRoutes(routeFactsOf(db!, p, { ...base, aiMine: aiStatusByName([{ app: "Microsoft 365", status: "connected" }]),
      chatgpt: on([{ app: "Microsoft SharePoint", status: "connected" }, { app: "Box", status: "connected" }]) }));
    assert.deepEqual(msOnly.routes.map((r) => r.state), ["connect", "connect"], "★ DB7 다른 앱의 연결로 드롭박스가 연결됨이 됐다");
    //  DB8 · DB9
    assert.deepEqual(decideRoutes(routeFactsOf(db!, p, { ...base, aiPolicy: "blocked", chatgpt: on([{ app: "Dropbox", status: "connected" }]) })).routes.map((r) => `${r.state}/${r.off_reason}`),
      ["off/blocked", "off/blocked"], "DB8 관리자가 막으면 두 길 모두 off");
    assert.deepEqual(decideRoutes(routeFactsOf(db!, p, { ...base, aiMine: aiStatusByName([]), chatgpt: on([]) })).routes.map((r) => r.state), ["connect", "connect"], "DB9 연결 전");
  }

  // H2
  const fresh = routesOf(gg, on([]));
  const url = chatgptWorkAppOfKey("gmail")!.installUrl!;
  assert.deepEqual(fresh.routes[2], { kind: "ai", provider: "chatgpt", state: "connect", ai_app: "gmail", ai_connect_url: url }, "★ H2 구글에 ChatGPT 길 «connect»");
  assert.deepEqual(gptOf(on(null)), fresh.routes[2], "H2 기록을 못 읽어도 «연결» 로 권한다");

  // H3
  assert.equal(gptOf(on([], false))!.needs, "chatgpt_login", "★ H3 로그인 없음이 길까지 이어진다(배선)");
  assert.equal(gptOf(on([], true))!.needs, undefined);

  // H4
  assert.equal(gptOf(on([{ app: "Gmail", status: "connected" }]))!.state, "connected", "★ H4 chatgpt 기록 «Gmail» connected → 연결됨");
  assert.equal(gptOf(on([{ app: "gmail", status: "connected" }]))!.state, "connected", "이름의 대소문자는 접는다");
  assert.equal(gptOf(on([{ app: "Gmail", status: "needs-auth" }]))!.state, "reconnect");
  assert.equal(gptOf(on([{ app: "Gmail", status: "unknown" }]))!.state, "connect", "ChatGPT 에 있지만 쓸 수 없는 앱(unknown)은 연결 전이다");
  assert.equal(gptOf(on([{ app: "Google Drive", status: "connected" }]))!.state, "connect", "드라이브 앱은 이 길(지메일)이 아니다");
  assert.equal(chatgptStatusOf(aiStatusByName([{ app: "Gmail", status: "connected" }]), "no-such-app"), null, "업무 앱 표에 없는 앱 키");
  assert.equal(chatgptStatusOf(null, "gmail"), null);
  //  ★ 두 제공자의 기록은 따로다 — Claude 기록의 Gmail 이 connected 여도 chatgpt 기록이 비면 ChatGPT 길은 연결 전이다.
  assert.equal(gptOf(on([]))!.state, "connect", "Claude 기록을 ChatGPT 길의 상태로 읽었다");
  assert.equal(decideRoutes(routeFactsOf(gg, p, { ...base, aiMine: aiStatusByName([]), chatgpt: on([{ app: "Gmail", status: "connected" }]) })).routes[1]!.state, "connect", "chatgpt 기록을 Claude 길의 상태로 읽었다");

  // H5
  for (const a of CONNECT_APPS.filter((x) => !x.routes.chatgptApp)) {
    assert.equal(JSON.stringify(routesOf(a, on([{ app: "Gmail", status: "connected" }, { app: "Slack", status: "connected" }, { app: "Notion", status: "connected" }]))), JSON.stringify(routesOf(a)),
      `★ H5 ${a.app}: 스위치가 켜지자 길이 달라졌다`);
  }
  const lit = routesOf(gg, on([{ app: "Gmail", status: "connected" }]));
  assert.deepEqual(lit.routes.slice(0, 2), off.routes, "H5 구글의 앞 길(라이블리 앱 · Claude)은 그대로");
  assert.equal(lit.recommended, off.recommended, "H5 권하는 길은 그대로");
  assert.deepEqual(lit.blocked_before, off.blocked_before);
  //  ★ Claude 는 연결 전이고 ChatGPT 에만 연결된 사람 — 권하는 길은 여전히 Claude 길이다(«ChatGPT 에 연결됨» 이 이어진 길로 읽히면 안 된다).
  const claudeNot = { ...base, aiMine: aiStatusByName([]) };
  const onlyGpt = decideRoutes(routeFactsOf(gg, p, { ...claudeNot, chatgpt: on([{ app: "Gmail", status: "connected" }]) }));
  const noGpt = decideRoutes(routeFactsOf(gg, p, claudeNot));
  assert.deepEqual(onlyGpt.routes.map((r) => `${r.provider ?? r.kind}:${r.state}`), ["app:preparing", "ai:connect", "chatgpt:connected"]);
  assert.equal(onlyGpt.recommended, noGpt.recommended, "★ H5 ChatGPT 에만 연결되자 권하는 길이 바뀌었다");
  assert.equal(onlyGpt.routes[onlyGpt.recommended]!.provider, undefined, "H5 권하는 길이 ChatGPT 길이다");
  //  정책은 Claude 길과 한 칸이다 — 관리자가 끄면 두 길이 함께 꺼진다.
  const blocked = decideRoutes(routeFactsOf(gg, p, { ...base, aiPolicy: "blocked", chatgpt: on([{ app: "Gmail", status: "connected" }]) })).routes;
  assert.deepEqual(blocked.map((r) => r.state), ["preparing", "off", "off"]);
  assert.equal(blocked[2]!.off_reason, "blocked");

  // H6
  assert.equal(chatgptLoginOf(null), null, "H6 확인한 적 없음 = 모른다");
  assert.equal(chatgptLoginOf(undefined), null);
  assert.equal(chatgptLoginOf({ ok: true, error: null }), true);
  for (const e of ["not-logged-in", "not-chatgpt-login", "api-key-login", "login-expired"]) assert.equal(chatgptLoginOf({ ok: false, error: e }), false, `H6 ${e} = ChatGPT 로그인이 필요하다`);
  for (const e of ["timeout", "external-policy", "probe-output", "no-cli", "unconfirmed-empty", null]) assert.equal(chatgptLoginOf({ ok: false, error: e }), null, `H6 ${e} 는 로그인 탓이 아니다`);

  // H7
  assert.deepEqual(CONNECT_APPS.filter((a) => a.routes.chatgptApp).map((a) => `${a.app}:${a.routes.chatgptApp}`), ["slack:slack", "google:gmail", "outlook:outlookmail", "onedrive:sharepoint", "dropbox:dropbox"], "H7 ChatGPT 지원 앱");
  //  (#6546) 설치 주소는 잰 앱에만 있다(chatgpt-apps 머리말 — 지어내지 않는다). 드롭박스는 잰 적이 없어 비어 있고, 스킬이 ChatGPT 의 앱 메뉴에서 이름으로 찾는다.
  const UNMEASURED_URL = new Set(["dropbox"]);
  for (const a of CONNECT_APPS.filter((x) => x.routes.chatgptApp)) {
    const w = chatgptWorkAppOfKey(a.routes.chatgptApp!);
    assert.ok(w, `H7 ${a.app}: 길을 여는 앱 키가 업무 앱 표에 없다 — 기록의 이름을 못 찾는다`);
    if (UNMEASURED_URL.has(a.app)) { assert.equal(w!.installUrl, undefined, `H7 ${a.app}: 잰 적 없는 설치 주소가 표에 있다`); continue; }
    assert.match(w!.installUrl ?? "", /^https:\/\/chatgpt\.com\/apps\/[a-z0-9-]+\/[A-Za-z0-9_]+$/, `H7 ${a.app}: 화면 주소가 실측 꼴이 아니다`);
  }
  //  화면 주소의 끝은 그 앱의 id 다(실측 꼴) — 다른 앱의 주소를 잘못 붙여 넣지 않았다.
  for (const [id, w] of Object.entries(CHATGPT_WORK_APPS)) if (w.installUrl) assert.ok(w.installUrl.endsWith("/" + id), `H7 ${w.name} 의 주소가 제 id 로 끝나지 않는다`);
  assert.equal(chatgptWorkAppOfKey("GMAIL")!.name, "Gmail");
  assert.equal(chatgptWorkAppOfKey(""), null);
  assert.equal(chatgptWorkAppOfKey("constructor"), null, "표의 키가 아닌 글자");
  ok("H1~H7 · DB1~DB9 ChatGPT 길 — 꺼지면 종전과 같다 · 켜지면 구글·아웃룩·원드라이브·드롭박스에 표시 · 기록 → 상태 · 로그인 → 먼저 할 일 · 다른 앱과 권하는 길은 그대로");
}

// ── (#5999 · 2026-12-14) 본인이 끈 `ai` 길 — 사실 옮기기 · 앱 키 대응 한 곳 · 도구의 문(DB 없이 닿는 갈래) ──
//  엣지 표
//   J1 본인 설정을 안 넘기거나(생략 · null) 끄지 않았으면(false) 길 사실이 종전과 같다(memberOff 칸이 생기지 않는다)
//   J2 claude 만 끔 → ai 사실에만 memberOff · chatgpt 만 끔 → chatgpt 사실에만 · 못 읽음("unknown")도 그대로 옮긴다
//   J3 ai 길이 없는 앱(깃허브)은 본인 설정을 넘겨도 사실이 그대로다
//   J4 ★ 길을 내는 표(CONNECT_APPS)의 aiApp · chatgptApp 은 앱 키 대응 표(AI_ROUTE_APPS)와 같다 — 표에만 있고 길이 없는 앱도 없다
//   J5 me_connect_route_set — 등록 · 본인 도구(scope null) · 바꾸는 도구 · REST 문
//   J6 문 — 로그인 없음 401 · 모르는 앱 · ai 길이 없는 앱 · 그 제공자의 길이 없는 앱 404 · enabled 가 참거짓이 아니면 400 · 모르는 제공자 400
//   J7 ChatGPT 길 — 출시 스위치를 못 읽으면(DB 없음) 꺼진 것 = 그 길이 없다(404)
{
  const { AI_ROUTE_APPS } = await import("../org/connect-ai-off.js");
  const google = CONNECT_APPS.find((a) => a.app === "google")!;
  const github = CONNECT_APPS.find((a) => a.app === "github")!;
  const p = { app_ready: false, me_connected: false, collecting: false };
  const ctx = { heldBy: "lively" as const, canRegister: false, canCollect: true, aiPolicy: "allowed" as const, aiMine: aiStatusByName([{ app: "Gmail", status: "connected" }]), aiLogin: true,
    chatgpt: { mine: aiStatusByName([{ app: "Gmail", status: "connected" }]), login: true } };

  // J1
  const base = routeFactsOf(google, p, ctx);
  for (const memberOff of [undefined, null, {}, { claude: false, chatgpt: false }] as const) {
    assert.equal(JSON.stringify(routeFactsOf(google, p, { ...ctx, memberOff })), JSON.stringify(base), `J1 ${JSON.stringify(memberOff)}`);
  }
  assert.equal("memberOff" in base.ai!, false, "J1 종전 사실에 칸이 생기지 않는다");
  assert.equal(JSON.stringify(decideRoutes(routeFactsOf(google, p, { ...ctx, memberOff: { claude: false, chatgpt: false } }))), JSON.stringify(decideRoutes(base)), "J1 길도 같다");

  // J2
  const offClaude = routeFactsOf(google, p, { ...ctx, memberOff: { claude: true } });
  assert.equal(offClaude.ai!.memberOff, true);
  assert.equal("memberOff" in offClaude.chatgpt!, false, "J2 Claude 만 껐다 — ChatGPT 길의 사실은 그대로");
  assert.deepEqual(decideRoutes(offClaude).routes.map((r) => `${r.kind}${r.provider ? "/" + r.provider : ""}:${r.state}${r.off_reason ? "/" + r.off_reason : ""}`),
    ["app:preparing", "ai:off/member", "ai/chatgpt:connected"]);
  const offGpt = routeFactsOf(google, p, { ...ctx, memberOff: { chatgpt: true } });
  assert.equal("memberOff" in offGpt.ai!, false);
  assert.equal(offGpt.chatgpt!.memberOff, true);
  const unread = routeFactsOf(google, p, { ...ctx, memberOff: { claude: "unknown", chatgpt: "unknown" } });
  assert.deepEqual(decideRoutes(unread).routes.slice(1).map((r) => r.off_reason), ["unknown", "unknown"], "J2 못 읽음은 unknown 으로");

  // J3
  const gh = { app_ready: true, me_connected: false, collecting: false, via: { app: false, token: false } };
  assert.equal(JSON.stringify(routeFactsOf(github, gh, { ...ctx, memberOff: { claude: true, chatgpt: true } })), JSON.stringify(routeFactsOf(github, gh, ctx)), "J3");

  // J4
  for (const a of CONNECT_APPS) {
    assert.equal(a.routes.aiApp, AI_ROUTE_APPS[a.app]?.claude, `J4 ${a.app}: Claude 길의 앱 키가 대응 표와 다르다 — 끈 설정이 그 단위를 못 찾는다`);
    assert.equal(a.routes.chatgptApp, AI_ROUTE_APPS[a.app]?.chatgpt, `J4 ${a.app}: ChatGPT 길의 앱 키가 대응 표와 다르다`);
  }
  for (const app of Object.keys(AI_ROUTE_APPS)) assert.ok(CONNECT_APPS.some((a) => a.app === app), `J4 ${app}: 대응 표에만 있고 길을 내는 앱이 없다`);
  assert.deepEqual(CONNECT_APPS.filter((a) => a.routes.aiApp).map((a) => `${a.app}:${a.routes.aiApp}`), ["slack:slack", "notion:notion", "google:gmail", "outlook:outlook", "onedrive:onedrive", "dropbox:dropbox"], "J4 Claude 길을 내는 앱(#6546 드롭박스를 더했다)");

  // J5
  const cap = registry.get("me_connect_route_set");
  assert.ok(cap, "J5 me_connect_route_set 이 등록돼 있다");
  assert.equal(cap!.scope, null, "J5 본인 도구 — 로그인만");
  assert.equal(cap!.mutates, true);
  const rest = Array.isArray(cap!.expose.rest) ? cap!.expose.rest : [];
  assert.deepEqual(rest.map((r) => `${r.method} ${r.paths.join(",")}`), ["POST /api/ui/me/connect/route"]);
  const tools = registry.get("me_connect_tools_set")!;
  assert.deepEqual([cap!.scope, cap!.mutates, cap!.expose.mcp], [tools.scope, tools.mutates, tools.expose.mcp], "J5 me_connect_tools_set 과 같은 꼴");

  // J6 · J7
  const me = { userId: "u1", email: "u1@example.invalid", scopes: ["memory"], projects: ["*"], tokenSource: "db" } as never;
  const status = async (input: Record<string, unknown>, user: unknown = me): Promise<number | null> => {
    try { await cap!.handler(input as never, user as never); return 200; }
    catch (e) { return (e as { status?: number }).status ?? null; }
  };
  assert.equal(await status({ app: "google", enabled: false }, { userId: "" }), 401, "J6 로그인 없음");
  assert.equal(await status({ app: "nope", enabled: false }), 404, "J6 모르는 앱");
  assert.equal(await status({ app: "github", enabled: false }), 404, "J6 ai 길이 없는 앱");
  assert.equal(await status({ app: "gmail", enabled: false }), 404, "J6 ★ 단위의 앱 키(gmail)는 가져오기의 앱 키가 아니다");
  assert.equal(await status({ app: "notion", provider: "chatgpt", enabled: false }), 404, "J6 노션에는 ChatGPT 길이 없다");
  assert.equal(await status({ app: "google", enabled: "no" }), 400, "J6 enabled 가 참거짓이 아니다");
  assert.equal(await status({ app: "google" }), 400, "J6 enabled 가 없다");
  assert.equal(await status({ app: "google", provider: "gemini", enabled: false }), 400, "J6 모르는 제공자");
  assert.equal(await status({ app: "google", provider: "chatgpt", enabled: false }), 404, "J7 출시 스위치를 못 읽으면 ChatGPT 길은 없는 길이다");
  ok("J1~J7 본인이 끈 ai 길 — 사실 옮기기 · 앱 키 대응 한 곳 · me_connect_route_set 의 문");

  // J8 (#5999 · 2026-12-14 윤상민 «AI 도 켤 수 있게. 단 AI 에게 경고 응답을 줘서 유저에게 해당 사실을 알리게 유도해»)
  //   꺼 둔 길을 다시 켠 호출이 돌려주는 경고 글 — 무엇이 바뀌었나 · 사람이 직접 껐던 길임 · 알리라는 지시 · 사람에게 할 말 · 되돌리는 길.
  //   (언제 싣는지 — 다시 켰을 때만 — 는 DB 가 필요하다: connect-route-off.pg-test R15)
  const w = memberRouteReenabledWarning("구글", "claude", "Gmail");
  for (const [re, what] of [
    [/직접 꺼 두었던 길/, "사람이 직접 껐던 길임"], [/다시 켜졌다/, "무엇이 바뀌었나"], [/Claude 계정에 구글\(Gmail\) 연결이 살아 있으면 그 계정으로 다시 모은다/, "어느 계정 · 무엇을 · 조건"],
    [/반드시 알려라/, "알리라는 지시"], [/«꺼 두셨던 구글\(Gmail\)의 Claude 계정 연결을 다시 켰어요\. Claude 에 연결돼 있으면 그 계정으로 다시 모아요\./, "사람에게 할 말"], [/가져오기에서 다시 끌 수 있어요/, "되돌리는 길"],
  ] as Array<[RegExp, string]>) assert.ok(re.test(w), `J8 경고 글에 ${what} 이(가) 없다 — ${w}`);
  //  ★ 사실만 말한다(격리 리뷰) — 구글의 Claude 길은 지메일만 모은다(드라이브까지 모은다고 읽히면 안 된다) · 켠 뒤의 길이 연결 전일 수도 있다.
  assert.ok(!/구글 자료/.test(w), `J8 ★ «구글 자료» 라고 말한다 — 이 길은 Gmail 만 모은다: ${w}`);
  assert.ok(/연결 전 · 다시 로그인이 필요한 상태면 그것부터다/.test(w), "J8 «다시 모은다» 를 단정한다 — 켠 뒤 연결 전 · 다시 로그인일 수 있다");
  assert.ok(/슬랙의 Claude 계정 연결을 다시 켰어요/.test(memberRouteReenabledWarning("슬랙", "claude")) && !/\(/.test(memberRouteReenabledWarning("슬랙", "claude").split("«")[1]!), "J8 앱과 모으는 것이 같으면 앱 이름만");
  //  ★ ChatGPT 길은 아직 모으지 못한다 — «다시 모은다» 고 말하면 AI 가 사람에게 거짓을 전한다.
  const wg = memberRouteReenabledWarning("구글", "chatgpt", "Gmail");
  assert.ok(/ChatGPT 계정으로 모으기는 아직 준비 중이라 지금은 수집이 시작되지 않는다/.test(wg) && /«꺼 두셨던 구글\(Gmail\)의 ChatGPT 계정 연결을 다시 켰어요\. ChatGPT 로 모으기는 아직 준비 중이라 지금은 수집이 시작되지 않아요\./.test(wg), `J8 ★ ChatGPT 길의 경고 — ${wg}`);
  assert.ok(!/다시 모(은다|아요)/.test(wg) && !/Claude/.test(wg), `J8 ★ ChatGPT 길의 경고가 «다시 모은다» 고 말한다 — ${wg}`);
  assert.ok(/반드시 알려라/.test(wg) && /가져오기에서 다시 끌 수 있어요/.test(wg) && /직접 꺼 두었던 길/.test(wg), "J8 ChatGPT 길의 경고에도 지시 · 되돌리는 길");
  const wgCollect = memberRouteReenabledWarning("구글", "chatgpt", "Gmail", true);
  assert.match(wgCollect, /ChatGPT 계정에 연결돼 있고 모으도록 켠 곳을 이 계정이 맡으면 이어서 모아요/);
  assert.match(memberRouteReenabledWarning("슬랙", "chatgpt", null, true), /«꺼 두셨던 슬랙의 ChatGPT 계정 연결을 다시 켰어요\. ChatGPT 계정에 연결돼 있고 모으도록 켠 곳을/);
  assert.doesNotMatch(wgCollect, /준비 중|Claude/);
  assert.ok(!/undefined|null|\$\{/.test(w + wg), "J8 빈 값 · 틀 자국이 없다");
  assert.ok(/enabled:true 인데 changed:true\) 응답에 warning/.test(cap!.description) && /AI 도 켤 수 있다 — 사람이 켜 달라고 했을 때 켠다\(스스로 켜지 않는다\)/.test(cap!.description), "J8 도구 설명이 경고 칸과 «AI 도 켤 수 있다» 를 말한다(스킬의 «켜 달라고 하면» 과 같은 말)");
  assert.ok(!/AI 가 스스로 켜지 않는다 — 사람이 켜 달라고 했을 때만/.test(cap!.description), "J8 «AI 는 켜지 않는다» 는 옛 문장이 남아 있다");
  assert.ok(/켜면 응답의 warning 대로 다시 켰다고 알린다/.test(registry.get("org_connect_status")!.description), "J8 상태 도구의 member 안내가 경고를 말한다");
  ok("J8 꺼 둔 길을 다시 켰을 때의 경고 글 · 도구 설명");
}

console.log(`\n${pass} passed`);
