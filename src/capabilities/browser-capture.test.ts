// browser_capture_secret(화면의 앱 토큰을 AI 가 보지 않고 본인 금고로) 계약 (#5965) — 브라우저 중계 · 금고를 갈아 끼워 잰다.
//  실행: npm run build && node dist/capabilities/browser-capture.test.js
//
//  엣지 표
//   C1 칸 허용 목록 — 다섯 칸뿐 · 그 밖(LLM 키 · AWS 역할 · AI 로그인 자격 · 원형 이름)은 400, 저장도 페이지 읽기도 안 한다
//   C2 저장 — 값은 금고로(그 앱의 kind · meta), 결과에는 없다
//   C3 오류 — 여럿 · 없음 · 다른 사이트 · http 에서 값이 오류 문장에 없고 저장하지 않는다
//   C4 깃랩 — 읽은 사이트(https 호스트)가 칸의 구분값 · 포트가 붙은 주소는 받지 않는다
//   C5 짚은 요소 — 값 전체가 모양이면 그대로 · 문장 안에 있으면 그 조각 · ref 가 없으면 404
//   C6 페이지 코드 — AI 가 준 ref · selector 는 JSON 으로만 끼운다 · 진짜 JS 로 돌려 토큰을 찾는다(숨은 입력칸은 빼고)
//   C7 배선 — 등록부(MCP · 구성원 권한) · 권한 표 session
//   (#6584 슬랙 다리 토큰 — 팀 랜딩 온보딩 전용 · 조직 금고)
//   S1 문이 닫혀 있으면(표시 없음 · 관리자 아님 · 끝남) 거절 — 탭을 읽지도, 어느 금고에도 넣지도 않는다
//   S2 문을 지나면 조직 금고의 슬랙 다리 칸으로(kind 그대로 · 구분값은 온보딩 다리 id 고정) — 본인 금고에는 넣지 않고 결과 · 오류에 값이 없다
//   S3 꼴 검사 — 앱 수준 토큰 칸에는 xapp- 만 · 봇 토큰 칸에는 xoxb- 만 · 슬랙 앱 설정 사이트(api.slack.com · https)에서만
//   S4 본인 금고 칸은 문을 보지 않는다(종전 그대로) · 다른 조직 금고 칸 이름은 여전히 400
import assert from "node:assert/strict";
import vm from "node:vm";
import { z } from "zod";
import { CAPTURE_TARGETS, CAPTURE_TARGET_NAMES, OWN_CAPTURE_TARGET_NAMES, ORG_CAPTURE_TARGET_NAMES, captureSource, makeBrowserCaptureCapability, pickCaptured, siteScope, type CaptureDeps } from "./browser-capture.js";
import { HttpError } from "./rest-util.js";
import { registry } from "./index.js";
import { CAPABILITY_PERMISSIONS } from "./permission-map.js";
import type { LivelyUser } from "../context.js";

let pass = 0;
const ok = (name: string) => { pass++; console.log(`ok  ${name}`); };

//  가짜 토큰은 조각으로 잇는다 — 키 모양 리터럴을 저장소에 남기지 않는다(.gitleaks.toml 머리말).
const FILL = "ABCDEFGHIJKLMNOPQRSTUVWXYZ012345";
const CLICKUP = ["pk", "81234567", FILL].join("_");
const CLICKUP2 = ["pk", "81234567", "ZZZZ" + FILL.slice(4)].join("_");
const GITLAB = ["glpat", "AbCdEfGhIjKlMnOpQrSt12"].join("-");
const ZOTERO = "P9NiFoyLeZu2" + "bZNvvuQPDWsd";
const user = { userId: "m-1", email: "m@example.invalid", scopes: ["memory"], projects: ["*"], tokenSource: "db" } as unknown as LivelyUser;

//  gate: 팀 랜딩 온보딩의 문 — 기본은 닫힘(표시 없는 워크스페이스). 열 때는 null, 다른 거절은 그 오류를 준다.
const GATE_OFF = () => new HttpError(403, "이 워크스페이스는 팀 랜딩 온보딩 대상이 아닙니다", { body: { code: "team_onboarding_off" } });
function fake(page: Record<string, unknown> | null, gate: (() => Error) | null = GATE_OFF) {
  const saved: Array<Record<string, unknown>> = [];
  const orgSaved: Array<Record<string, unknown>> = [];
  const codes: string[] = [];
  const gated: string[] = [];
  const d: CaptureDeps = {
    evalInTab: async (_u, _c, code) => { codes.push(code); return { tab: "1", url: "x", value: page }; },
    save: async (memberId, i) => { saved.push({ memberId, ...i }); return { credential: { kind: i.kind } }; },
    teamOnboardingGate: async (u) => { gated.push(u.userId); if (gate) throw gate(); },
    saveOrgBridgeToken: async (actor, i) => { orgSaved.push({ actor, ...i }); return { kind: i.kind }; },
  };
  return { cap: makeBrowserCaptureCapability(d), saved, orgSaved, codes, gated };
}
const call = (cap: ReturnType<typeof makeBrowserCaptureCapability>, input: Record<string, unknown>) =>
  cap.handler(input as never, user, { source: "mcp", session: "s-1" } as never) as Promise<Record<string, unknown>>;
const clickupPage = (values: string[]) => ({ host: "app.clickup.com", protocol: "https:", values });

// C1
{
  assert.deepEqual([...OWN_CAPTURE_TARGET_NAMES].sort(), ["clickup_token", "figma_token", "github_pat", "gitlab_pat", "zotero_token"], "C1 본인 금고 칸은 다섯뿐");
  assert.deepEqual([...ORG_CAPTURE_TARGET_NAMES].sort(), ["slack_bridge_app", "slack_bridge_bot"], "C1 조직 금고 칸은 팀 랜딩 온보딩의 슬랙 다리 둘뿐");
  assert.equal(CAPTURE_TARGET_NAMES.length, 7, "C1 그 밖의 칸은 없다");
  for (const bad of ["anthropic_api_key", "aws_role_arn", "claude_setup_token", "codex_auth_json", "slack_user_token", "__proto__", "toString", "constructor"]) {
    const { cap, saved, codes } = fake(clickupPage([CLICKUP]));
    await assert.rejects(call(cap, { target: bad }), (e: unknown) => (e as { status?: number }).status === 400, `C1 ${bad} 를 받았다`);
    assert.equal(saved.length, 0, `C1 ${bad} — 저장하지 않는다`);
    assert.equal(codes.length, 0, `C1 ${bad} — 페이지도 읽지 않는다`);
  }
  const cap = registry.get("browser_capture_secret")!;
  const shape = (cap.input as Record<string, { safeParse: (v: unknown) => { success: boolean } }>).target!;
  assert.equal(shape.safeParse("anthropic_api_key").success, false, "C1 입력 검사도 막는다");
  assert.equal(shape.safeParse("clickup_token").success, true);
  ok("C1 칸 허용 목록 — 본인 다섯 칸 · 온보딩의 조직 두 칸 · 그 밖은 400(읽기 · 저장 없음)");
}

// C2
{
  const { cap, saved } = fake(clickupPage([CLICKUP]));
  const out = await call(cap, { target: "clickup_token" });
  assert.ok(!JSON.stringify(out).includes(CLICKUP), `★ C2 결과에 값이 있다: ${JSON.stringify(out)}`);
  assert.equal(out.saved, true); assert.equal(out.kind, "clickup_token");
  assert.deepEqual(saved, [{ memberId: "m-1", kind: "clickup_token", scope_key: "", secret: CLICKUP, meta: { token_prefix: "" }, label: null }], "C2 금고로 — 연결 스킬이 쓰던 칸 그대로");
  ok("C2 저장 — 금고로 가고 결과엔 없다");
}

// C3
{
  const st = (s: number, ...hide: string[]) => (e: unknown) => {
    const m = String((e as Error).message);
    for (const h of hide) assert.ok(!m.includes(h), `★ C3 오류 문장에 값이 있다: ${m}`);
    return (e as { status?: number }).status === s;
  };
  let f = fake(clickupPage([CLICKUP, CLICKUP2]));
  await assert.rejects(call(f.cap, { target: "clickup_token" }), st(409, CLICKUP, CLICKUP2), "C3 여럿");
  assert.equal(f.saved.length, 0);
  f = fake(clickupPage(["API Token", "Generate"]));
  await assert.rejects(call(f.cap, { target: "clickup_token" }), st(404), "C3 없음");
  f = fake({ host: "evil.example", protocol: "https:", values: [CLICKUP] });
  await assert.rejects(call(f.cap, { target: "clickup_token" }), st(403, CLICKUP), "C3 다른 사이트");
  assert.equal(f.saved.length, 0);
  f = fake({ host: "app.clickup.com", protocol: "http:", values: [CLICKUP] });
  await assert.rejects(call(f.cap, { target: "clickup_token" }), st(403, CLICKUP), "C3 http");
  f = fake({ host: "www.figma.com", protocol: "https:", values: [CLICKUP] });
  await assert.rejects(call(f.cap, { target: "clickup_token" }), st(403, CLICKUP), "C3 다른 앱 사이트");
  assert.equal(f.saved.length, 0);
  ok("C3 오류 — 값 없이 · 저장 없이");
}

// C4
{
  const { cap, saved } = fake({ host: "gitlab.corp.example", protocol: "https:", values: [`Your new personal access token ${GITLAB}`] });
  const out = await call(cap, { target: "gitlab_pat" });
  assert.equal(out.scope_key, "gitlab.corp.example"); assert.equal(saved[0]!.scope_key, "gitlab.corp.example");
  assert.equal(saved[0]!.secret, GITLAB);
  assert.deepEqual(saved[0]!.meta, { auth_header: "PRIVATE-TOKEN", token_prefix: "" });
  const p = fake({ host: "gitlab.corp.example:8443", protocol: "https:", values: [GITLAB] });
  await assert.rejects(call(p.cap, { target: "gitlab_pat" }), (e: unknown) => (e as { status?: number }).status === 403, "C4 포트가 붙은 주소");
  ok("C4 깃랩 — 읽은 호스트가 칸의 구분값");
}

// C5
{
  const t = CAPTURE_TARGETS.zotero_token!;
  assert.deepEqual(pickCaptured(t, [ZOTERO]), { ok: true, value: ZOTERO }, "C5 값 전체가 모양");
  assert.deepEqual(pickCaptured(t, [`Key Created. Your new private key is: ${ZOTERO}`]), { ok: true, value: ZOTERO }, "C5 문장 안의 조각");
  assert.equal(pickCaptured(t, ["internationalizationsXYZ"]).ok, false, "C5 숫자 없는 24자 낱말은 키가 아니다");
  const { cap } = fake({ host: "www.zotero.org", protocol: "https:", miss: "ref", values: [] });
  await assert.rejects(call(cap, { target: "zotero_token", ref: "e9" }), (e: unknown) => (e as { status?: number }).status === 404, "C5 ref 없음");
  ok("C5 짚은 요소 — 전체 · 조각 · 없는 ref");
}

// C6
{
  const evilSel = `a'); alert(1); ('`;
  const src = captureSource({ selector: evilSel, scan: CAPTURE_TARGETS.clickup_token!.scan });
  assert.ok(src.includes(JSON.stringify(evilSel)), "C6 selector 는 JSON 으로만 끼운다");
  assert.ok(!/\beval\(|new Function/.test(src), "C6 문자열을 코드로 만들지 않는다(사이트 CSP)");
  //  진짜 JS 로 돌린다 — 숨은 입력칸(CSRF 등)은 빼고, 보이는 입력칸 · 본문에서 찾는다.
  const run = (code: string, dom: Record<string, unknown>) => JSON.parse(JSON.stringify(vm.runInNewContext(code, dom))) as { values: string[]; host: string; protocol: string };   // 다른 realm 의 배열 → 이 realm 으로
  const dom = {
    location: { href: "https://app.clickup.com/settings/apps", host: "app.clickup.com", protocol: "https:" },
    window: {},
    document: {
      querySelectorAll: () => [{ type: "hidden", value: ["pk", "1", "HIDDEN".repeat(4) + "1"].join("_") }, { type: "text", value: CLICKUP }],
      body: { innerText: `API Token\n${CLICKUP}\nCopy` },
    },
  };
  const got = run(captureSource({ scan: CAPTURE_TARGETS.clickup_token!.scan }), dom);
  assert.deepEqual(got.values, [CLICKUP], "C6 보이는 값 하나(중복 합침 · 숨은 칸 제외)");
  assert.equal(got.host, "app.clickup.com");
  const el = { tagName: "INPUT", value: CLICKUP };
  const withRef = run(captureSource({ ref: "e3", scan: "x" }), { ...dom, window: { __livelyRefs: { doc: dom.document, byId: new Map([["e3", { deref: () => el }]]) } } });
  assert.deepEqual(withRef.values, [CLICKUP], "C6 ref 로 짚은 입력칸의 값");
  ok("C6 페이지 코드 — JSON 으로만 끼움 · 진짜로 돈다");
}

// C7
{
  const cap = registry.get("browser_capture_secret");
  assert.ok(cap && cap.expose.mcp, "C7 등록부에 MCP 로");
  assert.equal(cap!.scope, "memory", "C7 브라우저 도구와 같은 구성원 권한");
  assert.ok(CAPABILITY_PERMISSIONS.session.includes("browser_capture_secret"), "C7 권한 표 session");
  ok("C7 배선");
}

// ── #6584 슬랙 다리 토큰(팀 랜딩 온보딩 전용 · 조직 금고) ──
const XAPP = ["xapp", "1", "A0TESTAPP01", "7000000000001", FILL.toLowerCase() + FILL.toLowerCase()].join("-");
const XOXB = ["xoxb", "7000000000001", "7000000000002", FILL.slice(0, 24)].join("-");
const slackPage = (values: string[], o: Record<string, unknown> = {}) => ({ host: "api.slack.com", protocol: "https:", values, ...o });
const admin = { userId: "boss", email: "b@example.invalid", scopes: ["memory", "admin"], projects: ["*"], tokenSource: "db" } as unknown as LivelyUser;
const callAs = (cap: ReturnType<typeof makeBrowserCaptureCapability>, u: LivelyUser, input: Record<string, unknown>) =>
  cap.handler(input as never, u, { source: "mcp", session: "s-1" } as never) as Promise<Record<string, unknown>>;

// S1
{
  for (const [why, gate, status] of [
    ["표시 없음", GATE_OFF, 403],
    ["관리자 아님", () => new HttpError(403, "이 워크스페이스의 관리자만", { body: { code: "not_admin" } }), 403],
    ["이미 끝남", () => new HttpError(409, "팀 랜딩 온보딩은 이미 끝났습니다", { body: { code: "already_done" } }), 409],
  ] as const) {
    for (const [target, tok] of [["slack_bridge_app", XAPP], ["slack_bridge_bot", XOXB]] as const) {
      const f = fake(slackPage([tok]), gate);
      await assert.rejects(callAs(f.cap, admin, { target }), (e: unknown) => {
        assert.ok(!String((e as Error).message).includes(tok), `★ S1 오류 문장에 값이 있다`);
        return (e as { status?: number }).status === status;
      }, `S1 ${why} · ${target} 을 받았다`);
      assert.equal(f.codes.length, 0, `★ S1 ${why} · ${target} — 탭을 읽지 않는다`);
      assert.equal(f.orgSaved.length, 0, `★ S1 ${why} · ${target} — 조직 금고에 넣지 않는다`);
      assert.equal(f.saved.length, 0, `S1 ${why} · ${target} — 본인 금고에도 넣지 않는다`);
      assert.deepEqual(f.gated, ["boss"], "S1 문은 부른 사람으로 본다");
    }
  }
  ok("S1 문이 닫혀 있으면 거절 — 표시 없음 · 관리자 아님 · 끝남(읽기 · 저장 없음)");
}

// S2
{
  for (const [target, tok, kind] of [["slack_bridge_app", XAPP, "slack_bridge_app"], ["slack_bridge_bot", XOXB, "slack_bridge_bot"]] as const) {
    const f = fake(slackPage([`Token ${tok} Copy`]), null);
    const out = await callAs(f.cap, admin, { target });
    assert.ok(!JSON.stringify(out).includes(tok), `★ S2 결과에 값이 있다: ${JSON.stringify(out)}`);
    assert.equal(out.saved, true); assert.equal(out.kind, kind); assert.equal(out.vault, "org");
    assert.equal(out.scope_key, "team", "S2 구분값은 온보딩이 만드는 다리의 id 로 고정");
    assert.deepEqual(f.orgSaved, [{ actor: "boss", kind, scope_key: "team", secret: tok }], "S2 조직 금고의 슬랙 다리 칸으로");
    assert.equal(f.saved.length, 0, "S2 본인 금고에는 넣지 않는다");
  }
  //  구분값은 입력으로 바꿀 수 없다 — 다리 id 같은 입력을 받지 않는다(다른 다리의 칸을 덮지 못한다).
  const shape = z.object(registry.get("browser_capture_secret")!.input as z.ZodRawShape);
  assert.deepEqual(Object.keys(shape.shape).sort(), ["ref", "selector", "tab", "target"], "S2 입력에 구분값 · 금고 칸이 없다");
  assert.deepEqual(siteScope(CAPTURE_TARGETS.slack_bridge_bot!, { protocol: "https:", host: "api.slack.com" }), { ok: true, scope_key: "team", host: "api.slack.com" });
  ok("S2 문을 지나면 조직 금고의 슬랙 다리 칸으로 — 값은 결과에 없다 · 구분값 고정");
}

// S3
{
  const none = (e: unknown) => (e as { status?: number }).status === 404;
  let f = fake(slackPage([XOXB]), null);
  await assert.rejects(callAs(f.cap, admin, { target: "slack_bridge_app" }), none, "S3 앱 수준 토큰 칸에 봇 토큰");
  assert.equal(f.orgSaved.length, 0);
  f = fake(slackPage([XAPP]), null);
  await assert.rejects(callAs(f.cap, admin, { target: "slack_bridge_bot" }), none, "S3 봇 토큰 칸에 앱 수준 토큰");
  assert.equal(f.orgSaved.length, 0);
  f = fake(slackPage(["xoxp-" + XOXB.slice(5), "xapp-nope", "xoxb-short"]), null);
  await assert.rejects(callAs(f.cap, admin, { target: "slack_bridge_bot" }), none, "S3 사용자 토큰 · 짧은 글은 봇 토큰이 아니다");
  for (const page of [{ host: "app.slack.com", protocol: "https:", values: [XOXB] }, { host: "api.slack.com.evil.example", protocol: "https:", values: [XOXB] },
    { host: "api.slack.com", protocol: "http:", values: [XOXB] }, { host: "api.slack.com:8443", protocol: "https:", values: [XOXB] }]) {
    f = fake(page, null);
    await assert.rejects(callAs(f.cap, admin, { target: "slack_bridge_bot" }), (e: unknown) => {
      assert.ok(!String((e as Error).message).includes(XOXB), "★ S3 오류 문장에 값이 있다");
      return (e as { status?: number }).status === 403;
    }, `S3 ${page.protocol}//${page.host} 에서 받았다`);
    assert.equal(f.orgSaved.length, 0, "S3 다른 사이트 — 넣지 않는다");
  }
  f = fake(slackPage([XOXB, XOXB.slice(0, -4) + "ZZZZ"]), null);
  await assert.rejects(callAs(f.cap, admin, { target: "slack_bridge_bot" }), (e: unknown) => (e as { status?: number }).status === 409, "S3 여럿이면 고르지 않는다");
  assert.equal(f.orgSaved.length, 0);
  ok("S3 꼴 검사 — xapp- · xoxb- 가 제 칸에만 · 슬랙 앱 설정 사이트(https)에서만");
}

// S4
{
  const f = fake(clickupPage([CLICKUP]));   // 문은 닫혀 있다(표시 없는 워크스페이스)
  const out = await call(f.cap, { target: "clickup_token" });
  assert.equal(out.saved, true, "S4 본인 금고 칸은 종전 그대로 된다");
  assert.equal(f.gated.length, 0, "S4 본인 금고 칸은 온보딩의 문을 보지 않는다");
  assert.equal(f.orgSaved.length, 0); assert.equal(out.vault, undefined, "S4 종전 결과 모양 그대로");
  for (const bad of ["anthropic_api_key", "slack_bridge", "slack_bridge_app:other", "bridge_webhook", "slack_bot_token"]) {
    const g = fake(slackPage([XOXB]), null);
    await assert.rejects(callAs(g.cap, admin, { target: bad }), (e: unknown) => (e as { status?: number }).status === 400, `S4 ${bad} 를 받았다`);
    assert.equal(g.codes.length, 0); assert.equal(g.orgSaved.length, 0);
  }
  ok("S4 본인 금고 칸은 종전 그대로 · 다른 조직 금고 칸은 400");
}

console.log(`\n${pass} passed`);
