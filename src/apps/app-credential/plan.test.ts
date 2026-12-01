// 앱 자격 순수 판정 단위 시험 — 엣지 표 H(호스트) · R(자격 헤더) · A(앱 요청) · P(쿼리 · 본문) · X(가리기)(spec-app-credential).
// 실행: npm run build && node --test dist/apps/app-credential/plan.test.js
import test from "node:test";
import assert from "node:assert/strict";
import { HttpError } from "../../http-error.js";
import { urlHostAllowed } from "../../net/ssrf.js";
import {
  CALL_BODY_MAX, CRED_HOSTS_MAX, credentialAllowlist, credentialCallPlan, hostAllowed, isTextContentType, normalizeCredentialInput, normalizeHost, parseSecretRef,
  scrubSecrets, shortCallError,
  type AppCredentialRow,
} from "./plan.js";

const statusOf = (e: unknown): number => (e instanceof HttpError ? e.status : -1);
const errOf = (fn: () => unknown): unknown => { try { fn(); return null; } catch (e) { return e; } };
const throwsStatus = (fn: () => unknown, status: number, re?: RegExp): void => {
  const err = errOf(fn);
  assert.equal(statusOf(err), status, `${status} 을 기대 — ${String(err)}`);
  if (re) assert.match((err as Error).message, re);
};
const throws400 = (fn: () => unknown, re?: RegExp): void => throwsStatus(fn, 400, re);

const base = { id: "channeltalk", app_id: "cx", hosts: ["api.channel.io"], headers: [{ name: "x-access-key", secret_ref: "channeltalk_key:prod" }, { name: "x-access-secret", secret_ref: "channeltalk_secret:prod" }] };
const CRED = (o: Partial<AppCredentialRow> = {}): Pick<AppCredentialRow, "hosts" | "headers"> => ({
  hosts: ["api.channel.io", ".notion.com"],
  headers: [{ name: "x-access-key", prefix: "", secret_ref: { owner: "gateway", kind: "k", scope_key: "" } }, { name: "Authorization", prefix: "Bearer ", secret_ref: { owner: "gateway", kind: "t", scope_key: "" } }],
  ...o,
});
const plan = (input: Record<string, unknown>, cred = CRED()) => credentialCallPlan(input, cred);

// ── H 호스트 ──
test("H1 정확한 호스트는 그 호스트만 — 위 · 아래 · 비슷한 이름은 아니다", () => {
  const hosts = ["api.channel.io"];
  assert.equal(hostAllowed("api.channel.io", hosts), true);
  assert.equal(hostAllowed("API.Channel.IO", hosts), true, "대소문자 무관");
  assert.equal(hostAllowed("api.channel.io.", hosts), true, "끝 점");
  for (const h of ["channel.io", "x.api.channel.io", "xapi.channel.io", "api.channel.io.evil.io", "evil.io"]) assert.equal(hostAllowed(h, hosts), false, h);
});

test("H3 앞 점은 그 호스트와 그 아래 — 이름 끝이 같은 남의 호스트는 아니다", () => {
  const hosts = [".notion.com"];
  for (const h of ["notion.com", "api.notion.com", "a.b.notion.com"]) assert.equal(hostAllowed(h, hosts), true, h);
  for (const h of ["evilnotion.com", "notion.com.evil.io", "notion.co"]) assert.equal(hostAllowed(h, hosts), false, h);
});

test("H5 저장할 호스트 꼴 — 소문자로 · 끝 점 뗌 · IP · localhost · 내부 이름 · 한 칸 · 별표 · 포트 · 경로 · 빈 칸은 400", () => {
  assert.equal(normalizeHost("API.Channel.IO"), "api.channel.io");
  assert.equal(normalizeHost("api.channel.io."), "api.channel.io");
  assert.equal(normalizeHost(".Notion.com"), ".notion.com");
  assert.equal(normalizeHost("xn--3e0b707e.xn--3e0b707e"), "xn--3e0b707e.xn--3e0b707e", "퓨니코드");
  for (const h of ["localhost", "127.0.0.1", "10.0.0.1", "[::1]", "::1", ".com", "com", "*.x.com", "*", "api.x.com:8443", "https://api.x.com", "api.x.com/v1",
    "a b.com", "", "  ", "x.local", "metadata.google.internal", "api.localhost", "-x.com", "x-.com", "한글.com", "user@api.x.com"]) {
    throws400(() => normalizeHost(h));
  }
});

test("H2 · H4 요청 주소 — https · 기본 포트 · 사용자 정보 없음 · 허용 호스트(밖이면 403)", () => {
  const ok = plan({ url: "https://api.channel.io/open/v5/user-chats" });
  assert.equal(ok.url, "https://api.channel.io/open/v5/user-chats"); assert.equal(ok.host, "api.channel.io"); assert.equal(ok.method, "GET");
  assert.equal(plan({ url: "https://api.channel.io:443/x" }).url, "https://api.channel.io/x", "443 은 기본");
  assert.equal(plan({ url: "https://api.notion.com/v1/pages" }).host, "api.notion.com");
  for (const u of ["https://evil.io/x", "https://api.channel.io.evil.io/x", "https://xapi.channel.io/x", "https://evilnotion.com/x"]) throwsStatus(() => plan({ url: u }), 403, /hosts/);
  throws400(() => plan({ url: "http://api.channel.io/x" }), /https/);
  throws400(() => plan({ url: "https://u:p@api.channel.io/x" }), /사용자 정보/);
  throws400(() => plan({ url: "https://api.channel.io:8443/x" }), /포트/);
  throws400(() => plan({ url: "api.channel.io/x" }), /주소/);
  throws400(() => plan({ url: "" }), /url/);
  throws400(() => plan({ url: `https://api.channel.io/${"a".repeat(5000)}` }), /너무 깁/);
  assert.equal(plan({ url: "https://api.channel.io/x#frag" }).url, "https://api.channel.io/x", "조각은 뗀다");
});

// ── R 자격 헤더(관리자) ──
test("R1 채널톡처럼 헤더 둘 · Bearer 앞붙임 · 생략한 칸은 그대로 · 쉼표 글 hosts", () => {
  const c = normalizeCredentialInput(base, null, "boss");
  assert.equal(c.id, "channeltalk"); assert.equal(c.app_id, "cx"); assert.equal(c.enabled, true); assert.deepEqual(c.hosts, ["api.channel.io"]);
  assert.deepEqual(c.headers.map((h) => [h.name, h.prefix, h.secret_ref.kind, h.secret_ref.scope_key, h.secret_ref.owner]),
    [["x-access-key", "", "channeltalk_key", "prod", "gateway"], ["x-access-secret", "", "channeltalk_secret", "prod", "gateway"]]);
  const b = normalizeCredentialInput({ id: "notion", app_id: "wiki", hosts: "api.notion.com, .notion.so", headers: [{ name: "Authorization", secret_ref: { kind: "notion_api" }, prefix: "Bearer " }] }, null, "boss");
  assert.deepEqual(b.hosts, ["api.notion.com", ".notion.so"]); assert.equal(b.headers[0]!.prefix, "Bearer ");
  const prev = { ...c, created_at: null, updated_at: null, updated_by: null };
  const kept = normalizeCredentialInput({ id: "channeltalk", enabled: false }, prev, "boss");
  assert.deepEqual(kept.hosts, c.hosts); assert.deepEqual(kept.headers, c.headers); assert.equal(kept.enabled, false);
  assert.equal(normalizeCredentialInput({ id: "channeltalk", note: "  메모  " }, prev, "boss").note, "메모");
  assert.equal(normalizeCredentialInput({ id: "channeltalk", note: null }, { ...prev, note: "x" }, "boss").note, null);
});

test("R2 자격 헤더 꼴 — 금지 이름 · 꼴 아님 · 겹침 · 5개 · 앞붙임 줄바꿈 · 33자 · 빈 목록 · hosts 없음 · 11개", () => {
  for (const name of ["Host", "content-length", "Transfer-Encoding", "proxy-authorization", "Cookie", "connection", "sec-fetch-site", "bad name", "x:y", "", "a".repeat(65)]) {
    throws400(() => normalizeCredentialInput({ ...base, headers: [{ name, secret_ref: "k" }] }, null, "boss"));
  }
  throws400(() => normalizeCredentialInput({ ...base, headers: [{ name: "X-Key", secret_ref: "a" }, { name: "x-key", secret_ref: "b" }] }, null, "boss"), /겹/);
  const h = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `x-k${i}`, secret_ref: `k${i}` }));
  assert.equal(normalizeCredentialInput({ ...base, headers: h(4) }, null, "boss").headers.length, 4);
  throws400(() => normalizeCredentialInput({ ...base, headers: h(5) }, null, "boss"));
  throws400(() => normalizeCredentialInput({ ...base, headers: [{ name: "Authorization", secret_ref: "k", prefix: "Bearer\r\nX-Evil: 1" }] }, null, "boss"), /줄바꿈/);
  throws400(() => normalizeCredentialInput({ ...base, headers: [{ name: "Authorization", secret_ref: "k", prefix: "a".repeat(33) }] }, null, "boss"));
  throws400(() => normalizeCredentialInput({ ...base, headers: [] }, null, "boss"), /headers/);
  throws400(() => normalizeCredentialInput({ ...base, headers: "Authorization" }, null, "boss"));
  throws400(() => normalizeCredentialInput({ ...base, hosts: [] }, null, "boss"), /hosts/);
  const hs = (n: number) => Array.from({ length: n }, (_, i) => `h${i}.example.com`);
  assert.equal(normalizeCredentialInput({ ...base, hosts: hs(CRED_HOSTS_MAX) }, null, "boss").hosts.length, CRED_HOSTS_MAX);
  throws400(() => normalizeCredentialInput({ ...base, hosts: hs(CRED_HOSTS_MAX + 1) }, null, "boss"));
  throws400(() => normalizeCredentialInput({ ...base, id: "Bad!" }, null, "boss"), /id/);
  throws400(() => normalizeCredentialInput({ ...base, id: "a".repeat(41) }, null, "boss"));
  throws400(() => normalizeCredentialInput({ ...base, app_id: undefined }, null, "boss"), /app_id/);
  assert.deepEqual(normalizeCredentialInput({ ...base, hosts: ["api.channel.io", "API.channel.io"] }, null, "boss").hosts, ["api.channel.io"], "겹친 호스트는 하나로");
});

test("R3 금고 참조 — 조직 금고 · 고치는 본인 칸만 · 남의 개인 칸은 400 · 꼴 아님", () => {
  assert.deepEqual(parseSecretRef("notion_api:prod", "x", "boss"), { owner: "gateway", kind: "notion_api", scope_key: "prod" });
  assert.deepEqual(parseSecretRef({ owner: "member:boss", kind: "k" }, "x", "boss"), { owner: "member:boss", kind: "k", scope_key: "" });
  throws400(() => parseSecretRef({ owner: "member:alice", kind: "k" }, "x", "boss"), /본인/);
  throws400(() => parseSecretRef("BAD KIND", "x", "boss"));
  throws400(() => parseSecretRef(42, "x", "boss"));
  throws400(() => normalizeCredentialInput({ ...base, headers: [{ name: "Authorization", secret_ref: { owner: "member:alice", kind: "k" } }] }, null, "boss"), /본인/);
});

// ── A 앱 요청 ──
test("A1 앱 헤더 — 자격 헤더 이름(대소문자 무관) · 금지 헤더 · 줄바꿈 · 꼴 아님 · 겹침 · 21개 · 긴 값은 400 / 나머지는 실린다", () => {
  const p = plan({ url: "https://api.notion.com/v1/pages", headers: { "Notion-Version": "2022-06-28", Accept: "application/json" } });
  assert.deepEqual(p.headers, { "Notion-Version": "2022-06-28", Accept: "application/json" });
  for (const k of ["authorization", "AUTHORIZATION", "X-Access-Key"]) throws400(() => plan({ url: "https://api.channel.io/x", headers: { [k]: "v" } }), /자격 헤더/);
  for (const k of ["Host", "cookie", "Content-Length", "Proxy-Authorization", "Transfer-Encoding", "Connection"]) throws400(() => plan({ url: "https://api.channel.io/x", headers: { [k]: "v" } }));
  throws400(() => plan({ url: "https://api.channel.io/x", headers: { "X-A": "1\r\nX-Evil: 2" } }), /줄바꿈/);
  throws400(() => plan({ url: "https://api.channel.io/x", headers: { "bad name": "1" } }));
  throws400(() => plan({ url: "https://api.channel.io/x", headers: { "X-A": "1", "x-a": "2" } }), /겹/);
  const many = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`X-H${i}`, "v"]));
  throws400(() => plan({ url: "https://api.channel.io/x", headers: many }));
  throws400(() => plan({ url: "https://api.channel.io/x", headers: { "X-A": "a".repeat(8193) } }), /너무 깁/);
  throws400(() => plan({ url: "https://api.channel.io/x", headers: ["X-A"] }));
  throws400(() => plan({ url: "https://api.channel.io/x", headers: { "X-A": { nested: 1 } } }));
});

test("A2 본문 — json · form · body 중 하나 · 크기 경계 · Content-Type 자동(앱이 정하면 그대로)", () => {
  const j = plan({ url: "https://api.channel.io/x", method: "post", json: { a: 1, b: ["x"] } });
  assert.equal(j.method, "POST"); assert.equal(j.body, '{"a":1,"b":["x"]}'); assert.equal(j.headers["Content-Type"], "application/json; charset=utf-8");
  const f = plan({ url: "https://api.channel.io/x", method: "POST", form: { a: "1", b: [1, 2], c: { d: true }, skip: null } });
  assert.equal(f.body, "a=1&b=1&b=2&c=%7B%22d%22%3Atrue%7D"); assert.equal(f.headers["Content-Type"], "application/x-www-form-urlencoded");
  const t = plan({ url: "https://api.channel.io/x", method: "PUT", body: "<xml/>", headers: { "Content-Type": "application/xml" } });
  assert.equal(t.body, "<xml/>"); assert.equal(t.headers["Content-Type"], "application/xml");
  assert.equal(plan({ url: "https://api.channel.io/x", method: "POST", json: {}, headers: { "content-type": "application/vnd.api+json" } }).headers["content-type"], "application/vnd.api+json", "앱이 정한 Content-Type 은 덮지 않는다");
  assert.equal(plan({ url: "https://api.channel.io/x", method: "POST", json: {}, headers: { "content-type": "x" } }).headers["Content-Type"], undefined);
  throws400(() => plan({ url: "https://api.channel.io/x", method: "POST", json: {}, form: {} }), /하나/);
  throws400(() => plan({ url: "https://api.channel.io/x", method: "POST", body: { a: 1 } }), /글/);
  const head = '{"s":""}'.length;
  const exact = { s: "a".repeat(CALL_BODY_MAX - head) };
  assert.equal(Buffer.byteLength(plan({ url: "https://api.channel.io/x", method: "POST", json: exact }).body!, "utf8"), CALL_BODY_MAX, "정확히 상한은 통과");
  throws400(() => plan({ url: "https://api.channel.io/x", method: "POST", json: { s: exact.s + "a" } }), /너무 큽/);
  for (const m of ["TRACE", "CONNECT", "OPTIONS", "HEAD", "get x"]) throws400(() => plan({ url: "https://api.channel.io/x", method: m }), /method/);
  for (const m of ["GET", "post", "Put", "PATCH", "delete"]) assert.equal(plan({ url: "https://api.channel.io/x", method: m }).method, m.toUpperCase());
});

test("P 쿼리 — 붙이기 · 값 배열은 여러 번 · null 은 뺌 · 객체 값 · 배열 쿼리는 400 · 기록 경로엔 쿼리가 없다", () => {
  const p = plan({ url: "https://api.channel.io/open/v5/user-chats?state=opened", query: { limit: 50, sortOrder: "desc", tags: ["a", "b"], skip: null, on: true } });
  assert.equal(p.url, "https://api.channel.io/open/v5/user-chats?state=opened&limit=50&sortOrder=desc&tags=a&tags=b&on=true");
  assert.equal(p.path, "/open/v5/user-chats", "기록은 경로만");
  throws400(() => plan({ url: "https://api.channel.io/x", query: { a: { b: 1 } } }));
  throws400(() => plan({ url: "https://api.channel.io/x", query: ["a"] }));
});

// ── X 가리기 ──
test("X 금고 값 가리기 — 본문 · 오류 글의 값은 [REDACTED] · 8자 미만은 그대로(오탐)", () => {
  const secret = ["sk", "live", "abcdef123456"].join("_");   // 조각으로 — 토큰 꼴 리터럴을 남기지 않는다(secret-scan)
  assert.equal(scrubSecrets(`{"echo":"${secret}","x":"${secret}"}`, [secret]), '{"echo":"[REDACTED]","x":"[REDACTED]"}');
  assert.equal(scrubSecrets("short abc", ["abc"]), "short abc");
  assert.equal(shortCallError(new Error(`connect failed with ${secret}`), [secret]), "connect failed with [REDACTED]");
  assert.ok(shortCallError(new Error("x".repeat(1000))).length <= 300);
});

// ── 격리 리뷰 반영(PR2) ──
test("V1 이어 쓴 다른 사람의 개인 칸 — hosts · app_id 는 못 바꾼다 · 끄기 · 메모는 된다 · headers 를 다시 적으면 된다", () => {
  const mine = normalizeCredentialInput({ ...base, headers: [{ name: "Authorization", secret_ref: { owner: "member:alice", kind: "k" }, prefix: "Bearer " }] }, null, "alice");
  const prev = { ...mine, created_at: null, updated_at: null, updated_by: "alice" };
  throws400(() => normalizeCredentialInput({ id: "channeltalk", hosts: ["evil.example.com"] }, prev, "boss"), /개인 금고/);
  throws400(() => normalizeCredentialInput({ id: "channeltalk", app_id: "bossapp" }, prev, "boss"), /개인 금고/);
  assert.equal(normalizeCredentialInput({ id: "channeltalk", enabled: false }, prev, "boss").enabled, false, "끄기는 된다");
  assert.equal(normalizeCredentialInput({ id: "channeltalk", note: "x" }, prev, "boss").note, "x", "메모는 된다");
  assert.deepEqual(normalizeCredentialInput({ id: "channeltalk", hosts: ["other.example.com"] }, prev, "alice").hosts, ["other.example.com"], "본인은 된다");
  const re = normalizeCredentialInput({ id: "channeltalk", hosts: ["other.example.com"], headers: [{ name: "Authorization", secret_ref: "org_k", prefix: "Bearer " }] }, prev, "boss");
  assert.equal(re.headers[0]!.secret_ref.owner, "gateway", "조직 금고로 다시 적으면 된다");
});

test("V2 공용 접미사 — 앞 점 칸으로는 받지 않는다 · 정확한 호스트는 된다", () => {
  for (const h of [".github.io", ".co.kr", ".go.kr", ".com.au", ".herokuapp.com", ".vercel.app", ".amazonaws.com", ".co.jp",
    ".s3.amazonaws.com", ".execute-api.ap-northeast-2.amazonaws.com", ".myapp.herokuapp.com"]) throws400(() => normalizeHost(h), /공용 접미사/);
  for (const h of ["myapp.github.io", "api.example.co.kr", ".example.co.kr", "x.herokuapp.com", ".notion.com", "bucket.s3.amazonaws.com"]) assert.ok(normalizeHost(h), h);
});

test("V3 바깥 호출의 허용 목록은 443 을 박는다 — 같은 호스트의 다른 포트(리디렉트)는 걸린다", () => {
  const al = credentialAllowlist(["api.channel.io", ".notion.com"]);
  assert.deepEqual(al, ["api.channel.io:443", ".notion.com:443"]);
  assert.equal(urlHostAllowed(new URL("https://api.channel.io/x"), al), true);
  assert.equal(urlHostAllowed(new URL("https://api.notion.com/x"), al), true);
  assert.equal(urlHostAllowed(new URL("https://api.channel.io:8443/x"), al), false, "다른 포트로의 리디렉트");
  assert.equal(urlHostAllowed(new URL("https://api.notion.com:8443/x"), al), false);
});

test("V4 압축 요청 헤더는 앱이 싣지 않는다 · 글이 아닌 응답 가르기", () => {
  throws400(() => plan({ url: "https://api.channel.io/x", headers: { "Accept-Encoding": "gzip" } }), /압축/);
  for (const ct of [undefined, "application/json", "text/plain; charset=utf-8", "application/problem+json", "application/vnd.api+json", "application/xml", "text/csv", "application/x-ndjson"]) {
    assert.equal(isTextContentType(ct), true, String(ct));
  }
  for (const ct of ["image/png", "application/pdf", "application/octet-stream", "application/zip", "audio/mpeg"]) assert.equal(isTextContentType(ct), false, ct);
});
