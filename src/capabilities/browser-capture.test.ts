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
import assert from "node:assert/strict";
import vm from "node:vm";
import { CAPTURE_TARGETS, CAPTURE_TARGET_NAMES, captureSource, makeBrowserCaptureCapability, pickCaptured, type CaptureDeps } from "./browser-capture.js";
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

function fake(page: Record<string, unknown> | null) {
  const saved: Array<Record<string, unknown>> = [];
  const codes: string[] = [];
  const d: CaptureDeps = {
    evalInTab: async (_u, _c, code) => { codes.push(code); return { tab: "1", url: "x", value: page }; },
    save: async (memberId, i) => { saved.push({ memberId, ...i }); return { credential: { kind: i.kind } }; },
  };
  return { cap: makeBrowserCaptureCapability(d), saved, codes };
}
const call = (cap: ReturnType<typeof makeBrowserCaptureCapability>, input: Record<string, unknown>) =>
  cap.handler(input as never, user, { source: "mcp", session: "s-1" } as never) as Promise<Record<string, unknown>>;
const clickupPage = (values: string[]) => ({ host: "app.clickup.com", protocol: "https:", values });

// C1
{
  assert.deepEqual([...CAPTURE_TARGET_NAMES].sort(), ["clickup_token", "figma_token", "github_pat", "gitlab_pat", "zotero_token"], "C1 칸은 다섯뿐");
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
  ok("C1 칸 허용 목록 — 다섯 칸 · 그 밖은 400(읽기 · 저장 없음)");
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

console.log(`\n${pass} passed`);
