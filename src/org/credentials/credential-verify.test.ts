// 자격 연결 확인 — 진단 문구 순수 단위 (#1881 F9). 네트워크 불요.
// 실행: npm run build && node dist/org/credentials/credential-verify.test.js
//
//  이 테스트가 지키는 것: 사용자가 보는 건 **한 문장**이고, 그 문장이 다음 행동을 말해 주지 못하면
//  이 기능은 없느니만 못하다("실패했습니다"만 뜨면 사용자는 멈춘다). 그래서 상태코드×본문 표를 그대로 돈다.
//  ★ 표의 첫 행은 2026-08-26 에 **실제로 받은 피그마 응답 원문**이다 — 가상의 문자열이 아니다.
import assert from "node:assert/strict";
import { diagnoseFigma, missingScopesFrom, verifierExists, verifyCredential } from "./credential-verify.js";

let pass = 0;
const t = (name: string, fn: () => void): void => { fn(); pass++; console.log(`ok  ${name}`); };

// 2026-08-26 실측 원문(팀 열거 403). 앞의 나열은 '내가 가진 스코프', 뒤의 것이 '이 호출에 필요한 스코프'다.
const REAL_403 = '{"status":403,"err":"Invalid scope(s): file_comments:read, file_content:read, folders:read, file_metadata:read, current_user:read. This endpoint requires the projects:read scope"}';

t("★ 실측 원문에서 '필요한 스코프'만 뽑는다 — 앞의 나열(가진 것)에 속지 않는다", () => {
  assert.deepEqual(missingScopesFrom(REAL_403), ["projects:read"]);
});

t("스코프 문구가 없으면 빈 배열 — 없는 것을 지어내지 않는다", () => {
  assert.deepEqual(missingScopesFrom('{"err":"Not found"}'), []);
  assert.deepEqual(missingScopesFrom(""), []);
});

t("★ 스코프 누락은 '무엇을 켜야 하는지'와 '기존 토큰은 못 고친다'를 함께 말한다", () => {
  const msg = diagnoseFigma(403, REAL_403);
  assert.match(msg, /projects:read/, "빠진 스코프 이름이 문장에 없다 — 사용자가 무엇을 켤지 모른다");
  assert.match(msg, /켜/, "다음 행동(켜라)이 없다");
  assert.match(msg, /새로 만들/, "기존 토큰은 범위를 바꿀 수 없다는 사실이 빠졌다 — 사용자가 설정에서 헤맨다");
});

t("401 은 만료·삭제로 읽고 '새로 만들어 붙여넣어라'로 끝난다", () => {
  const msg = diagnoseFigma(401, '{"status":401,"err":"Invalid token"}');
  assert.match(msg, /거부/);
  assert.match(msg, /새로 만들/);
  assert.doesNotMatch(msg, /허용범위/, "만료를 스코프 문제로 오진하면 사용자가 엉뚱한 곳을 고친다");
});

t("본문이 invalid_token 이면 상태코드가 403 이어도 만료로 읽는다(상류가 코드를 흔든다)", () => {
  assert.match(diagnoseFigma(403, '{"err":"invalid_token"}'), /거부/);
});

t("스코프 언급 없는 403 은 current_user:read 를 짚어 준다 — /v1/me 가 막히는 유일한 이유다", () => {
  const msg = diagnoseFigma(403, '{"status":403,"err":"Forbidden"}');
  assert.match(msg, /current_user:read/);
});

t("429 는 '토큰이 틀렸다'로 말하지 않는다 — 멀쩡한 토큰을 지우게 만든다", () => {
  const msg = diagnoseFigma(429, "rate limited");
  assert.match(msg, /다시 시도/);
  assert.doesNotMatch(msg, /허용범위|거부됐/);
});

t("모르는 상태코드도 문장이 되고 코드가 남는다(사람이 물어볼 단서)", () => {
  assert.match(diagnoseFigma(500, "oops"), /500/);
});

t("배선: 확인 경로가 있는 kind 만 supported 로 답한다", () => {
  assert.equal(verifierExists("figma_token"), true);
  assert.equal(verifierExists("FIGMA_TOKEN"), true, "kind 는 대소문자로 갈리면 안 된다");
  assert.equal(verifierExists("prometheus_bearer"), false, "실제로 쳐 보지 않은 kind 를 지원한다고 말하면 이 기능이 거짓말을 한다");
  assert.equal(verifierExists(""), false);
});

// Claude setup-token 조직 확인 — 실측 전이라 200 + organization_uuid 만 ok=true, 401/403 을 포함한 나머지는 전부 «확인 못 함»(null)이다.
//  fetch 를 바꿔 끼워 상류 응답 모양들을 돌린다. 요청 모양(POST·Bearer·URL)이 번들과 어긋나면 상류가 다른 답을 낸다.
{
  const realFetch = globalThis.fetch;
  const cases: Array<{ name: string; reply: () => Response; ok: boolean | null; who?: string; msg: RegExp }> = [
    { name: "200 + organization_uuid → 그 조직", ok: true, who: "org-uuid-1", msg: /org-uuid-1/,
      reply: () => new Response(JSON.stringify({ organization_uuid: "org-uuid-1" }), { status: 200 }) },
    { name: "401 → 확인 못 함(실측 전이라 거부로 단정하지 않는다)", ok: null, msg: /거부 응답 401.*단정하지 않습니다/,
      reply: () => new Response("unauthorized", { status: 401 }) },
    { name: "403 → 확인 못 함(실측 전이라 거부로 단정하지 않는다)", ok: null, msg: /거부 응답 403.*단정하지 않습니다/,
      reply: () => new Response("forbidden", { status: 403 }) },
    { name: "429 → 잠시 뒤 다시", ok: null, msg: /잠깐 뒤 다시/,
      reply: () => new Response("slow down", { status: 429 }) },
    { name: "500 → 확인 못 함(토큰 탓 아님)", ok: null, msg: /확인하지 못했어요\(응답 500\)/,
      reply: () => new Response("oops", { status: 500 }) },
    { name: "네트워크 오류 → 확인 못 함", ok: null, msg: /네트워크/,
      reply: () => { throw new TypeError("fetch failed"); } },
    { name: "200 인데 JSON 아님 → 확인 못 함", ok: null, msg: /모양/,
      reply: () => new Response("<html>", { status: 200 }) },
    { name: "200 + {}(uuid 없음) → 확인 못 함", ok: null, msg: /모양/,
      reply: () => new Response("{}", { status: 200 }) },
    { name: "201 + organization_uuid → 확인 못 함(200 만 믿는다)", ok: null, msg: /201/,
      reply: () => new Response(JSON.stringify({ organization_uuid: "org-uuid-1" }), { status: 201 }) },
  ];
  try {
    for (const c of cases) {
      const calls: Array<{ url: string; init?: RequestInit }> = [];
      globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: String(url), init });
        return c.reply();
      }) as typeof fetch;
      const r = await verifyCredential("claude_setup_token", "sk-ant-oat01-test");
      assert.equal(r.ok, c.ok, `${c.name}: ok`);
      assert.match(r.message, c.msg, `${c.name}: 문구`);
      if (c.who) assert.equal(r.who, c.who, `${c.name}: who`);
      assert.doesNotMatch(r.message, /sk-ant-oat01-test/, `${c.name}: 토큰 값이 문구에 새면 안 된다`);
      assert.equal(calls.length, 1, `${c.name}: 한 번만 묻는다`);
      assert.match(calls[0].url, /^https:\/\/[^/]+\/api\/oauth\/org$/, `${c.name}: URL`);
      assert.equal(calls[0].init?.method, "POST", `${c.name}: POST`);
      assert.equal((calls[0].init?.headers as Record<string, string>).Authorization, "Bearer sk-ant-oat01-test", `${c.name}: Bearer`);
      assert.equal((calls[0].init?.headers as Record<string, string>)["Content-Type"], "application/json", `${c.name}: Content-Type(번들과 같은 헤더)`);
      pass++; console.log(`ok  claude_setup_token: ${c.name}`);
    }
    let asked = 0;
    globalThis.fetch = (async () => { asked++; return new Response("{}", { status: 200 }); }) as typeof fetch;
    const empty = await verifyCredential("claude_setup_token", "");
    assert.equal(empty.ok, false, "빈 토큰은 묻지 않고 없다고 답한다");
    assert.equal(asked, 0, "빈 토큰으로 상류를 부르면 안 된다");
  } finally { globalThis.fetch = realFetch; }
  assert.equal(verifierExists("claude_setup_token"), true, "claude_setup_token 이 supported 로 답해야 me_credential_verify 가 확인기에 닿는다");
}

// (#6921) 붙여 넣는 앱 토큰 다섯 — «이 토큰을 받지 않는다» 와 «못 물어봤다» 를 가른다. 거절 답은 2026-12-28 에 지어낸 토큰으로 실제로 받은 원문이다.
{
  const realFetch = globalThis.fetch;
  const J = (status: number, body: unknown) => (): Response => new Response(JSON.stringify(body), { status });
  const down = (): Response => { throw new TypeError("fetch failed"); };
  type Row = { kind: string; host?: string; url: string; header: [string, string]; ok: () => Response; who: string; no: Array<() => Response>; soft: Array<() => Response> };
  const T = "not-a-real-token";
  const rows: Row[] = [
    { kind: "figma_token", url: "https://api.figma.com/v1/me", header: ["X-Figma-Token", T], ok: J(200, { email: "a@example.invalid" }), who: "a@example.invalid",
      no: [J(401, { status: 401, err: "Invalid token" })], soft: [J(429, {}), J(500, {}), J(404, {}), down] },
    { kind: "clickup_token", url: "https://api.clickup.com/api/v2/user", header: ["Authorization", T], ok: J(200, { user: { username: "kim" } }), who: "kim",
      no: [J(401, { err: "Token invalid", ECODE: "OAUTH_025" })], soft: [J(429, {}), J(502, {}), down] },
    { kind: "zotero_token", url: "https://api.zotero.org/keys/current", header: ["Zotero-API-Key", T], ok: J(200, { username: "kim", access: { user: { library: true, notes: true } } }), who: "kim",
      no: [() => new Response("Invalid key", { status: 403 })], soft: [J(429, {}), J(503, {}), down] },
    { kind: "github_pat", url: "https://api.github.com/user", header: ["Authorization", `Bearer ${T}`], ok: J(200, { login: "kim" }), who: "kim",
      no: [J(401, { message: "Bad credentials" })], soft: [J(403, { message: "API rate limit exceeded" }), J(404, {}), J(429, {}), J(500, {}), down] },
    { kind: "github_pat", host: "Git.Example.org", url: "https://git.example.org/api/v3/user", header: ["Authorization", `Bearer ${T}`], ok: J(200, { login: "kim" }), who: "kim",
      no: [J(401, {})], soft: [J(404, {}), down] },
    { kind: "gitlab_pat", url: "https://gitlab.com/api/v4/user", header: ["PRIVATE-TOKEN", T], ok: J(200, { username: "kim" }), who: "kim",
      no: [J(401, { message: "401 Unauthorized" }), J(403, { error: "insufficient_scope" })], soft: [J(403, { message: "403 Forbidden" }), J(404, {}), J(429, {}), J(500, {}), down] },
    { kind: "gitlab_pat", host: "gitlab.example.org", url: "https://gitlab.example.org/api/v4/user", header: ["PRIVATE-TOKEN", T], ok: J(200, { username: "kim" }), who: "kim", no: [J(401, {})], soft: [down] },
  ];
  try {
    for (const r of rows) {
      const name = r.kind + (r.host ? ` @${r.host}` : "");
      let call: { url: string; init?: RequestInit } | null = null;
      const ask = async (reply: () => Response) => {
        globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => { call = { url: String(url), init }; return reply(); }) as typeof fetch;
        const v = await verifyCredential(r.kind, T, r.host ?? "");
        assert.ok(!v.message.includes(T), `${name}: 토큰 값이 문구에 새면 안 된다`);
        return v;
      };
      const good = await ask(r.ok);
      assert.deepEqual([good.ok, good.token, good.who], [true, "accepted", r.who], `${name}: 통한 토큰`);
      const c = call as { url: string; init?: RequestInit } | null;
      assert.equal(c?.url, r.url, `${name}: 묻는 주소`);
      assert.equal((c?.init?.headers as Record<string, string>)[r.header[0]], r.header[1], `${name}: 헤더`);
      assert.equal(c?.init?.redirect, "error", `${name}: 다른 주소로 넘기면 토큰이 따라간다`);
      for (const no of r.no) { const v = await ask(no); assert.deepEqual([v.ok, v.token], [false, "rejected"], `${name}: 거절`); assert.match(v.message, /새로 만들|새 키|복사해 다시/, `${name}: 다음에 할 일이 없다`); }
      for (const [i, soft] of r.soft.entries()) { const v = await ask(soft); assert.deepEqual([v.ok, v.token], [null, undefined], `${name}: 못 물어본 것(${i})을 거절로 말하면 멀쩡한 토큰을 지우게 만든다`); }
      assert.equal(verifierExists(r.kind), true, name);
      pass++; console.log(`ok  ${name}: 통함 · 거절 ${r.no.length} · 못 물어봄 ${r.soft.length}`);
    }
    globalThis.fetch = (async () => J(403, { status: 403, err: "This endpoint requires the current_user:read scope" })()) as typeof fetch;
    const scope = await verifyCredential("figma_token", T);
    assert.deepEqual([scope.ok, scope.token], [false, "accepted"], "허용 범위만 빠진 피그마 토큰은 살아 있다 — 연결을 끊지 않고 안내만 한다");
    assert.match(scope.message, /current_user:read/);
    pass++; console.log("ok  figma_token: 범위 누락은 거절이 아니다");
  } finally { globalThis.fetch = realFetch; }
}

console.log(`\ncredential-verify tests: ${pass} passed`);
