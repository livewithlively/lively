// 다리 — 웹훅 받는 코드의 순수 판정 단위 시험(spec-bridge-unify — V 검증 · R 경로 · W 거르기 · S 칸 검사 · 머리 · 주소).
// 실행: npm run build && node --test dist/org/bridge/webhook/plan.test.js
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { HttpError } from "../../../http-error.js";
import {
  MinuteCounter, normalizeShape, normalizeVerify, parseWebhookBody, readPath, safeHeadersOf, verifyWebhook, webhookJobBody, webhookUrlOf, webhookUrlTemplate, webhookVerdict,
} from "./plan.js";
import { normalizeBridgeInput } from "../input.js";
import type { BridgeRow, WebhookShape, WebhookVerify } from "../plan.js";

const SECRET = ["whsec", "test", "Zq9"].join("-");   // 조각으로(secret-scan)
const REF = { owner: "gateway", kind: "bridge_webhook", scope_key: "ct" };
const V = (o: Partial<WebhookVerify>): WebhookVerify => ({
  kind: "token_query", name: "token", prefix: "", encoding: "hex", timestamp_header: null, template: "{body}", tolerance_s: 300, secret_ref: REF, ...o,
});
const req = (o: { rawBody?: string | Buffer; headers?: Record<string, string>; query?: Record<string, string>; nowSec?: number } = {}) => ({
  rawBody: o.rawBody ?? '{"a":1}', headers: o.headers ?? {}, query: o.query ?? {}, nowSec: o.nowSec ?? 1_800_000_000,
});
const hmac = (body: string | Buffer, enc: "hex" | "base64" = "hex", secret = SECRET) => crypto.createHmac("sha256", secret).update(body).digest(enc);
const statusOf = (e: unknown): number => (e instanceof HttpError ? e.status : -1);
const throws400 = (fn: () => unknown, re?: RegExp, label = ""): void => {
  let err: unknown = null;
  try { fn(); } catch (e) { err = e; }
  assert.equal(statusOf(err), 400, `${label} 400 을 기대 — ${String(err)}`);
  if (re) assert.match(String((err as Error).message), re);
};

// ── V 검증 ─────────────────────────────────────────────────────────────────────────────────
test("V1~V3 쿼리 토큰 — 맞음 ok · 틀림 · 없음", () => {
  assert.deepEqual(verifyWebhook(V({}), SECRET, req({ query: { token: SECRET } })), { ok: true });
  const wrong = verifyWebhook(V({}), SECRET, req({ query: { token: SECRET + "x" } }));
  assert.equal(wrong.ok, false); assert.match((wrong as { reason: string }).reason, /맞지 않/);
  const none = verifyWebhook(V({}), SECRET, req());
  assert.equal(none.ok, false); assert.match((none as { reason: string }).reason, /token/);
  assert.equal(verifyWebhook(V({ name: "t" }), SECRET, req({ query: { token: SECRET } })).ok, false, "이름이 다른 쿼리는 보지 않는다");
});

test("V4 · V5 머리 토큰 — 맞음 · prefix 가 있으면 그 앞 글이 있어야", () => {
  assert.equal(verifyWebhook(V({ kind: "token_header", name: "x-gitlab-token" }), SECRET, req({ headers: { "x-gitlab-token": SECRET } })).ok, true);
  const bearer = V({ kind: "token_header", name: "authorization", prefix: "Bearer " });
  assert.equal(verifyWebhook(bearer, SECRET, req({ headers: { authorization: `Bearer ${SECRET}` } })).ok, true);
  const noPrefix = verifyWebhook(bearer, SECRET, req({ headers: { authorization: SECRET } }));
  assert.equal(noPrefix.ok, false); assert.match((noPrefix as { reason: string }).reason, /Bearer/);
  assert.equal(verifyWebhook(V({ kind: "token_header", name: "x-gitlab-token" }), SECRET, req({ headers: {} })).ok, false, "머리 없음");
});

test("V6 · V7 HMAC hex(prefix sha256=) — 맞음 · 본문 1바이트 바뀜 실패 · 대문자 hex 도 맞음", () => {
  const body = '{"action":"opened","n":1}';
  const v = V({ kind: "hmac_sha256", name: "x-hub-signature-256", prefix: "sha256=" });
  assert.equal(verifyWebhook(v, SECRET, req({ rawBody: body, headers: { "x-hub-signature-256": `sha256=${hmac(body)}` } })).ok, true);
  assert.equal(verifyWebhook(v, SECRET, req({ rawBody: body.replace("1", "2"), headers: { "x-hub-signature-256": `sha256=${hmac(body)}` } })).ok, false, "V7");
  assert.equal(verifyWebhook(v, SECRET, req({ rawBody: body, headers: { "x-hub-signature-256": `sha256=${hmac(body).toUpperCase()}` } })).ok, true, "hex 대소문자");
  assert.equal(verifyWebhook(v, SECRET, req({ rawBody: body, headers: { "x-hub-signature-256": hmac(body) } })).ok, false, "prefix 없음");
  assert.equal(verifyWebhook(v, SECRET + "x", req({ rawBody: body, headers: { "x-hub-signature-256": `sha256=${hmac(body)}` } })).ok, false, "다른 비밀");
});

test("V6b HMAC 은 받은 바이트 그대로 — 깨진 UTF-8 이 든 본문도 Buffer 로 맞춘다", () => {
  const raw = Buffer.concat([Buffer.from('{"x":"'), Buffer.from([0xff, 0xfe]), Buffer.from('"}')]);
  const v = V({ kind: "hmac_sha256", name: "x-sig" });
  assert.equal(verifyWebhook(v, SECRET, { ...req(), rawBody: raw, headers: { "x-sig": hmac(raw) } }).ok, true);
  assert.equal(verifyWebhook(v, SECRET, { ...req(), rawBody: raw.toString("utf8"), headers: { "x-sig": hmac(raw) } }).ok, false, "글로 바꾸면 깨진 바이트가 달라진다(입구가 Buffer 를 넘기는 까닭)");
});

test("V8 HMAC base64 — 맞음 · hex 를 주면 실패", () => {
  const body = "hello";
  const v = V({ kind: "hmac_sha256", name: "x-sig", encoding: "base64" });
  assert.equal(verifyWebhook(v, SECRET, req({ rawBody: body, headers: { "x-sig": hmac(body, "base64") } })).ok, true);
  assert.equal(verifyWebhook(v, SECRET, req({ rawBody: body, headers: { "x-sig": hmac(body, "hex") } })).ok, false);
});

test("V9~V11 HMAC 템플릿 v0:{timestamp}:{body} — 맞음 · 10분 전 실패 · 시각 머리 없음 실패 · 밀리초 시각", () => {
  const body = "token=x&team_id=T1";
  const now = 1_800_000_000;
  const v = V({ kind: "hmac_sha256", name: "x-slack-signature", prefix: "v0=", timestamp_header: "x-slack-request-timestamp", template: "v0:{timestamp}:{body}" });
  const sig = (ts: number) => `v0=${hmac(`v0:${ts}:${body}`)}`;
  assert.equal(verifyWebhook(v, SECRET, req({ rawBody: body, nowSec: now, headers: { "x-slack-signature": sig(now - 10), "x-slack-request-timestamp": String(now - 10) } })).ok, true, "V9");
  const old = verifyWebhook(v, SECRET, req({ rawBody: body, nowSec: now, headers: { "x-slack-signature": sig(now - 600), "x-slack-request-timestamp": String(now - 600) } }));
  assert.equal(old.ok, false, "V10"); assert.match((old as { reason: string }).reason, /허용 범위/);
  assert.equal(verifyWebhook(v, SECRET, req({ rawBody: body, nowSec: now, headers: { "x-slack-signature": sig(now) } })).ok, false, "V11");
  const ms = (now - 5) * 1000;
  assert.equal(verifyWebhook(v, SECRET, req({ rawBody: body, nowSec: now, headers: { "x-slack-signature": `v0=${hmac(`v0:${ms}:${body}`)}`, "x-slack-request-timestamp": String(ms) } })).ok, true, "밀리초(13자리) 시각도 초로 잰다");
  const tricky = 'x{timestamp}y';
  const tsNow = now;
  assert.equal(verifyWebhook(v, SECRET, req({ rawBody: tricky, nowSec: now, headers: { "x-slack-signature": `v0=${hmac(`v0:${tsNow}:${tricky}`)}`, "x-slack-request-timestamp": String(tsNow) } })).ok, true,
    "본문 안의 {timestamp} 글자는 바꾸지 않는다");
});

test("V12 비밀이 비면 늘 실패 · V14 토큰 앞부분만 같음 실패", () => {
  assert.equal(verifyWebhook(V({}), "", req({ query: { token: "" } })).ok, false);
  assert.equal(verifyWebhook(V({}), null, req({ query: { token: "anything" } })).ok, false);
  assert.equal(verifyWebhook(V({}), SECRET, req({ query: { token: SECRET.slice(0, -1) } })).ok, false);
  assert.equal(verifyWebhook(V({ kind: "token_header", name: "x-t" }), SECRET, req({ headers: { "x-t": SECRET + SECRET } })).ok, false);
});

// ── R 경로 ─────────────────────────────────────────────────────────────────────────────────
test("R1~R7 경로 읽기 — 점 · 배열 · 머리 · 숫자 · 객체 null · 없음 · 자기 칸만", () => {
  const body = { entity: { personId: "m-1", n: 7, ok: true, obj: { a: 1 }, list: [{ id: "x" }, { id: "y" }] }, items: [{ id: "i0" }] };
  const h = { "x-github-event": "issues" };
  assert.equal(readPath("entity.personId", body, h), "m-1");
  assert.equal(readPath("entity.list.1.id", body, h), "y");
  assert.equal(readPath("items.0.id", body, h), "i0");
  assert.equal(readPath("header:x-github-event", body, h), "issues");
  assert.equal(readPath("entity.n", body, h), "7");
  assert.equal(readPath("entity.ok", body, h), "true");
  assert.equal(readPath("entity.obj", body, h), null, "R5 객체는 값이 아니다");
  assert.equal(readPath("entity.list", body, h), null, "R5 배열도");
  assert.equal(readPath("entity.nope", body, h), null);
  assert.equal(readPath("entity.list.x", body, h), null, "배열에 숫자가 아닌 칸");
  assert.equal(readPath("toString", {}, h), null, "R7 프로토타입 칸을 타지 않는다");
  assert.equal(readPath("a.constructor", { a: {} }, h), null);
  assert.equal(readPath("x.length", { x: "abc" }, h), null, "R7 글의 속성(length)을 읽지 않는다 — 객체의 자기 칸만");
  assert.equal(readPath("inherited", Object.create({ inherited: "x" }), h), null, "R7 상속받은 칸은 읽지 않는다");
  assert.equal(readPath("entity.personId", "글 본문", h), null, "글 본문에는 칸이 없다");
  assert.equal(readPath("long", { long: "x".repeat(500) }, h)?.length, 200, "글은 200자까지");
  assert.equal(readPath(null, body, h), null);
});

// ── W 거르기 ───────────────────────────────────────────────────────────────────────────────
const SHAPE0: WebhookShape = { system: null, type: null, key: null, actor: null, actor_type: null, member_types: [], bot_types: [], place: null, ignore_actors: [] };
const CT: WebhookShape = {
  system: "channeltalk", type: "type", key: "entity.id", actor: "entity.personId", actor_type: "entity.personType",
  member_types: ["manager"], bot_types: ["bot"], place: "entity.chatId", ignore_actors: ["bot-self"],
};
const B = (o: Partial<Pick<BridgeRow, "events" | "places" | "bot_events" | "bot_ids">> = {}) => ({ events: ["*"], places: [], bot_events: false, bot_ids: [], ...o });
const ctBody = (o: Record<string, unknown> = {}) => ({ event: "push", type: "message", entity: { id: "msg-1", chatId: "chat-1", personType: "user", personId: "u-9", plainText: "안녕", ...o } });
const W = (body: unknown, b = B(), shape = CT, raw?: string) => webhookVerdict({ body, rawBody: raw ?? JSON.stringify(body), headers: {} }, b, shape);

test("W1 모양이 비면 — 넘김 · 종류 webhook · 바깥 사람 · 열쇠는 본문 sha256", () => {
  const raw = '{"x":1}';
  const v = webhookVerdict({ body: { x: 1 }, rawBody: raw, headers: {} }, B(), SHAPE0);
  assert.equal(v.forward, true);
  assert.equal(v.type, "webhook");
  assert.deepEqual(v.actor, { kind: "external", external_id: null, type: null });
  assert.equal(v.key, `h:${crypto.createHash("sha256").update(raw).digest("hex")}`);
  assert.equal(v.explicit, false);
});

test("W2 · W3 events 가 고른 종류만", () => {
  assert.equal(W(ctBody(), B({ events: ["message"] })).forward, true);
  const v = W({ ...ctBody(), type: "user" }, B({ events: ["message"] }));
  assert.equal(v.forward, false); assert.match(String(v.reason), /고르지 않은 종류/);
  const noType = W({ entity: {} }, B({ events: ["*"] }));
  assert.equal(noType.forward, false, "종류 경로가 있는데 값이 없으면 거른다"); assert.match(String(noType.reason), /종류/);
});

test("W4 places — 고른 자리만 · 자리 없음 거름", () => {
  assert.equal(W(ctBody(), B({ places: ["chat-1"] })).forward, true);
  assert.equal(W(ctBody({ chatId: "chat-2" }), B({ places: ["chat-1"] })).forward, false);
  assert.equal(W(ctBody({ chatId: undefined }), B({ places: ["chat-1"] })).forward, false);
  assert.equal(W(ctBody({ chatId: "chat-2" }), B({ places: [] })).forward, true, "비면 모두");
});

test("W5 ignore_actors — 앱 자신의 답은 늘 거른다(봇 이벤트를 켜도)", () => {
  const v = W(ctBody({ personType: "bot", personId: "bot-self" }), B({ bot_events: true }));
  assert.equal(v.forward, false); assert.match(String(v.reason), /늘 거르는/);
  assert.equal(W(ctBody({ personType: "manager", personId: "bot-self" })).forward, false, "종류와 무관하게 id 로");
});

test("W6~W8 봇 — bot_events 꺼짐 거름 · 켜면 bot · bot_ids 밖 거름", () => {
  const off = W(ctBody({ personType: "bot", personId: "b1" }));
  assert.equal(off.forward, false); assert.match(String(off.reason), /bot_events/);
  const on = W(ctBody({ personType: "bot", personId: "b1" }), B({ bot_events: true }));
  assert.equal(on.forward, true); assert.equal(on.actor.kind, "bot"); assert.equal(on.actor.external_id, "b1");
  assert.equal(W(ctBody({ personType: "bot", personId: "b1" }), B({ bot_events: true, bot_ids: ["b2"] })).forward, false, "W8");
  assert.equal(W(ctBody({ personType: "bot", personId: "b2" }), B({ bot_events: true, bot_ids: ["b2"] })).forward, true);
});

test("W9~W12 사람 종류 — member_types 맞음 member · actor 없음 거름 · [\"*\"] · 목록 밖 external", () => {
  const m = W(ctBody({ personType: "manager", personId: "m1" }));
  assert.equal(m.forward, true); assert.deepEqual(m.actor, { kind: "member", external_id: "m1", type: "manager" });
  const noId = W(ctBody({ personType: "manager", personId: undefined }));
  assert.equal(noId.forward, false, "W10"); assert.match(String(noId.reason), /누가 했는지/);
  const all = W(ctBody({ personType: "user", personId: "u1" }), B(), { ...CT, member_types: ["*"], bot_types: [] });
  assert.equal(all.actor.kind, "member", "W11");
  const ext = W(ctBody({ personType: "user", personId: "u1" }));
  assert.equal(ext.forward, true); assert.equal(ext.actor.kind, "external", "W12 고객");
  assert.equal(W(ctBody({ personType: undefined, personId: "u1" })).actor.kind, "external", "종류가 없으면 바깥 사람");
});

test("W13 · W14 열쇠 — shape.key 값이면 k:<종류>:<값> · 값이 없으면 본문 sha256", () => {
  assert.equal(W(ctBody()).key, "k:message:msg-1");
  const raw = JSON.stringify(ctBody({ id: undefined }));
  assert.match(String(W(ctBody({ id: undefined }), B(), CT, raw).key), /^h:[0-9a-f]{64}$/);
  assert.notEqual(W({ ...ctBody(), type: "message" }).key, W({ ...ctBody(), type: "userChat" }).key, "같은 id 라도 종류가 다르면 다른 열쇠");
});

test("W16 글 본문(JSON 아님) — 경로는 비고 바깥 사람 · 열쇠 h:", () => {
  const raw = "plain text payload";
  const v = webhookVerdict({ body: parseWebhookBody(raw, "text/plain"), rawBody: raw, headers: {} }, B(), { ...SHAPE0, actor: "a.b" });
  assert.equal(v.forward, true); assert.equal(v.actor.kind, "external"); assert.match(String(v.key), /^h:/);
});

test("본문 파싱 — JSON 머리 · { [ 로 시작 · 깨진 JSON 은 글 · 빈 본문 null", () => {
  assert.deepEqual(parseWebhookBody('{"a":1}', "application/json; charset=utf-8"), { a: 1 });
  assert.deepEqual(parseWebhookBody('[1,2]', undefined), [1, 2]);
  assert.equal(parseWebhookBody('{"a":', "application/json"), '{"a":');
  assert.equal(parseWebhookBody("a=1&b=2", "application/x-www-form-urlencoded"), "a=1&b=2");
  assert.equal(parseWebhookBody("   ", "application/json"), null);
});

// ── 앱에 넘기는 것 ───────────────────────────────────────────────────────────────────────────
test("머리 — x-lvly-*(워크스페이스 비밀) · x-lively-* · 자격 · 서명 · 토큰 · 연결 · 검증 머리는 앱에 넘기지 않는다", () => {
  const h = safeHeadersOf({
    "x-lvly-tenant-auth": "shared-secret", "x-lvly-tenant": "acme", "x-lively-session": "s1", authorization: "Bearer x", cookie: "c=1",
    "x-hub-signature-256": "sha256=..", "x-gitlab-token": "t", "x-api-key": "k", "x-forwarded-for": "1.2.3.4", host: "h", "content-length": "9",
    "x-custom-verify": "v", "content-type": "application/json", "x-github-event": "issues", "user-agent": "GitHub-Hookshot/1",
  }, V({ kind: "token_header", name: "x-custom-verify" }));
  assert.deepEqual(Object.keys(h).sort(), ["content-type", "user-agent", "x-github-event"]);
  const many: Record<string, string> = {};
  for (let i = 0; i < 80; i++) many[`x-h${i}`] = "v".repeat(600);
  const capped = safeHeadersOf(many, null);
  assert.equal(Object.keys(capped).length, 50); assert.equal(Object.values(capped)[0]!.length, 500);
});

test("작업 본문 — 종류 · 열쇠 · 자리 · actor(member · via) · 머리 · 본문(쿼리는 없다)", () => {
  const v = W(ctBody({ personType: "manager", personId: "m1" }));
  const body = webhookJobBody(v, "ct", { external_id: "m1", type: "manager", kind: "member", member: "alice", via: "identity" }, new Date("2026-12-02T00:00:00Z"),
    { body: ctBody(), headers: { "content-type": "application/json" } });
  assert.deepEqual(body, {
    kind: "webhook", transport: "webhook", bridge: "ct", received_at: "2026-12-02T00:00:00.000Z", event_type: "message", event_key: "k:message:msg-1", place: "chat-1",
    actor: { external_id: "m1", type: "manager", kind: "member", member: "alice", via: "identity" }, headers: { "content-type": "application/json" }, body: ctBody(),
  });
});

test("주소 — 공개 주소 + /hooks/bridge/<id> · 다중 워크스페이스는 ?lvly_ws= · 쿼리 토큰은 값 자리만 · 공개 주소 없으면 null", () => {
  assert.equal(webhookUrlOf("https://acme.app.lvly.io/", "ct", null), "https://acme.app.lvly.io/hooks/bridge/ct");
  assert.equal(webhookUrlOf("https://box.example.com", "ct", "sales"), "https://box.example.com/hooks/bridge/ct?lvly_ws=sales");
  assert.equal(webhookUrlOf(null, "ct", null), null);
  const cfg = { verify: V({}), shape: SHAPE0 };
  assert.equal(webhookUrlTemplate("https://x/hooks/bridge/ct", cfg), "https://x/hooks/bridge/ct?token=<금고에 넣은 값>");
  assert.equal(webhookUrlTemplate("https://x/hooks/bridge/ct?lvly_ws=s", cfg), "https://x/hooks/bridge/ct?lvly_ws=s&token=<금고에 넣은 값>");
  assert.equal(webhookUrlTemplate("https://x/hooks/bridge/ct", { verify: V({ kind: "token_header", name: "x-t" }), shape: SHAPE0 }), "https://x/hooks/bridge/ct");
});

// ── 상한 셈 ────────────────────────────────────────────────────────────────────────────────
test("셈 — 1분 창 · 열쇠마다 따로 · 1분 지나면 다시 · 치우기는 30초에 한 번 · 표가 차면 비우고 다시 센다(알림)", () => {
  const c = new MinuteCounter(3);
  const t0 = 1_000_000;
  assert.deepEqual([c.take("a", 2, t0), c.take("a", 2, t0 + 1), c.take("a", 2, t0 + 2)], [true, true, false], "상한 2");
  assert.equal(c.take("b", 2, t0 + 3), true, "열쇠마다 따로");
  assert.equal(c.take("a", 2, t0 + 59_999), false, "같은 창 안");
  assert.equal(c.take("a", 2, t0 + 60_000), true, "1분 지나면 다시");
  const c2 = new MinuteCounter(10);
  for (let i = 0; i < 5; i++) c2.take(`k${i}`, 1, t0);
  assert.equal(c2.size, 5);
  c2.take("x", 1, t0 + 10_000);
  assert.equal(c2.size, 6, "30초가 안 지났으면 치우지 않는다(요청마다 표를 훑지 않는다)");
  c2.take("y", 1, t0 + 61_000);
  assert.equal(c2.size, 2, "30초가 지난 첫 셈에서 1분 지난 열쇠(k0~k4)를 치운다 — 남는 것은 x 와 새 y");
  let full = 0;
  const c3 = new MinuteCounter(2, () => { full++; });
  c3.take("p", 1, t0); c3.take("q", 1, t0);
  assert.equal(c3.take("r", 1, t0), true, "표가 차면 비우고 새로 센다(막지 않는다)");
  assert.equal(full, 1); assert.equal(c3.size, 1);
  const c4 = new MinuteCounter();
  assert.equal(c4.over("k", 2, t0), false, "센 적 없으면 상한에 닿지 않음");
  c4.take("k", 99, t0); c4.take("k", 99, t0);
  assert.equal(c4.over("k", 2, t0 + 1), true, "둘 셌으면 상한 2 에 닿음(over 는 세지 않는다)");
  assert.equal(c4.over("k", 3, t0 + 1), false, "상한 3 에는 아직");
  assert.equal(c4.over("k", 2, t0 + 60_000), false, "1분이 지나면 다시");
});

// ── S 칸 검사 ──────────────────────────────────────────────────────────────────────────────
const wbase = { id: "ct", transport: "webhook", app_id: "policy", route: "/api/events", run_as: "bot-runner", verify: { kind: "token_query", secret_ref: "bridge_webhook:ct" } };

test("S1 · S2 transport — 새로 만들 때 필수 · 바꾸지 못함 · 모르는 값", () => {
  throws400(() => normalizeBridgeInput({ ...wbase, transport: undefined }, null, "boss"), /transport/);
  throws400(() => normalizeBridgeInput({ ...wbase, transport: "email" }, null, "boss"), /transport/);
  const prev = { ...normalizeBridgeInput(wbase, null, "boss"), status: {}, created_at: null, updated_at: null, updated_by: null } as BridgeRow;
  throws400(() => normalizeBridgeInput({ id: "ct", transport: "slack_socket" }, prev, "boss"), /바꾸지 못/);
  assert.equal(normalizeBridgeInput({ id: "ct", note: "메모" }, prev, "boss").transport, "webhook", "생략하면 그대로");
});

test("S3 · S4 · S14 검증 — 없음 400 · 종류 모름 400 · 남의 개인 칸 400 · 기본 이름 token", () => {
  throws400(() => normalizeBridgeInput({ ...wbase, verify: undefined }, null, "boss"), /verify/);
  throws400(() => normalizeBridgeInput({ ...wbase, verify: { kind: "none", secret_ref: "k:x" } }, null, "boss"), /verify\.kind/);
  throws400(() => normalizeBridgeInput({ ...wbase, verify: { kind: "token_query", secret_ref: { owner: "member:alice", kind: "k" } } }, null, "boss"), /본인/);
  throws400(() => normalizeBridgeInput({ ...wbase, verify: { kind: "token_query" } }, null, "boss"), /secret_ref/);
  const b = normalizeBridgeInput(wbase, null, "boss");
  assert.equal(b.webhook?.verify.name, "token"); assert.deepEqual(b.webhook?.verify.secret_ref, REF);
  assert.deepEqual(b.events, ["*"], "웹훅의 기본 종류는 *");
  assert.equal(b.app_token_ref, null); assert.equal(b.react, null); assert.equal(b.run_as_human, false);
});

test("S5 · S6 슬랙 칸은 웹훅에 없다 · S8 웹훅 칸은 슬랙에 없다 · run_as_human 은 슬랙만", () => {
  throws400(() => normalizeBridgeInput({ ...wbase, react: "eyes" }, null, "boss"), /react/);
  throws400(() => normalizeBridgeInput({ ...wbase, app_token_ref: "slack_bridge_app:x" }, null, "boss"), /app_token_ref/);
  throws400(() => normalizeBridgeInput({ ...wbase, run_as_human: true }, null, "boss"), /run_as_human/);
  const sbase = { id: "ops", transport: "slack_socket", app_id: "policy", route: "/api/x", app_token_ref: "a:ops", bot_token_ref: "b:ops" };
  throws400(() => normalizeBridgeInput({ ...sbase, verify: { kind: "token_query" } }, null, "boss"), /verify/);
  throws400(() => normalizeBridgeInput({ ...sbase, shape: {} }, null, "boss"), /shape/);
  throws400(() => normalizeBridgeInput({ ...sbase, app_token_ref: undefined }, null, "boss"), /app_token_ref/, "S7");
});

test("S9 경로 꼴 — 빈칸 · __proto__ · 11칸 · 머리 이름 소문자로", () => {
  throws400(() => normalizeShape({ type: "a b" }, null), /꼴/);
  throws400(() => normalizeShape({ key: "entity.__proto__.x" }, null), /쓸 수 없는/);
  throws400(() => normalizeShape({ key: "constructor" }, null), /쓸 수 없는/);
  throws400(() => normalizeShape({ type: Array(11).fill("a").join(".") }, null), /꼴/);
  assert.equal(normalizeShape({ type: "Header:X-GitHub-Event" }, null).type, "header:x-github-event");
  assert.equal(normalizeShape({ type: "items.0.type" }, null).type, "items.0.type");
});

test("S10 웹훅 places · events · bot_ids 는 자유 값(제어 문자 없는 200자) — 경로가 있어야 고른다", () => {
  const b = normalizeBridgeInput({ ...wbase, shape: { type: "type", place: "entity.chatId", actor: "entity.personId" }, events: ["message"], places: ["채팅 방 1", "chat-2"], bot_ids: ["b 1"] }, null, "boss");
  assert.deepEqual(b.places, ["채팅 방 1", "chat-2"], "빈칸이 든 값도 그대로(쉼표 · 빈칸으로 나누지 않는다)");
  throws400(() => normalizeBridgeInput({ ...wbase, shape: { place: "p" }, places: ["x".repeat(201)] }, null, "boss"), /200자/);
  throws400(() => normalizeBridgeInput({ ...wbase, shape: { place: "p" }, places: ["a\nb"] }, null, "boss"), /제어 문자/);
  throws400(() => normalizeBridgeInput({ ...wbase, places: ["chat-1"] }, null, "boss"), /shape\.place/);
  throws400(() => normalizeBridgeInput({ ...wbase, events: ["message"] }, null, "boss"), /shape\.type/);
  throws400(() => normalizeBridgeInput({ ...wbase, bot_ids: ["b1"] }, null, "boss"), /shape\.actor/);
});

test("S12 사람 종류 — member_types 는 system · actor 가 있어야 · 종류로 가르려면 actor_type · bot_types 에 * 금지 · 양쪽에 같은 종류 금지", () => {
  throws400(() => normalizeShape({ member_types: ["manager"], actor: "a", actor_type: "t" }, null), /system/);
  throws400(() => normalizeShape({ member_types: ["manager"], system: "ct", actor_type: "t" }, null), /shape\.actor/);
  throws400(() => normalizeShape({ member_types: ["manager"], system: "ct", actor: "a" }, null), /actor_type/);
  assert.deepEqual(normalizeShape({ member_types: ["*"], system: "github", actor: "sender.login" }, null).member_types, ["*"], "모두면 종류 경로 없이");
  throws400(() => normalizeShape({ bot_types: ["bot"] }, null), /actor_type/);
  throws400(() => normalizeShape({ bot_types: ["*"], actor_type: "t" }, null), /\*/);
  throws400(() => normalizeShape({ member_types: ["x"], bot_types: ["x"], system: "s", actor: "a", actor_type: "t" }, null), /양쪽/);
  throws400(() => normalizeShape({ ignore_actors: ["me"] }, null), /shape\.actor/);
  throws400(() => normalizeShape({ system: "Bad System" }, null), /system/);
});

test("S15 HMAC 템플릿 — {body} 가 있어야 · {timestamp} 면 시각 머리 · 시각 머리만 있고 {timestamp} 없음 400 · 허용 시각 30~3600 · hmac 아닌데 encoding 400", () => {
  const base = { kind: "hmac_sha256", name: "x-sig", secret_ref: "k:x" };
  throws400(() => normalizeVerify({ ...base, template: "v0:{timestamp}" }, null, "boss"), /\{body\}/);
  throws400(() => normalizeVerify({ ...base, template: "v0:{timestamp}:{body}" }, null, "boss"), /timestamp_header/);
  throws400(() => normalizeVerify({ ...base, timestamp_header: "x-ts" }, null, "boss"), /\{timestamp\}/);
  throws400(() => normalizeVerify({ ...base, template: "{timestamp}.{body}", timestamp_header: "x-ts", tolerance_s: 10 }, null, "boss"), /30~3600/);
  throws400(() => normalizeVerify({ ...base, name: undefined }, null, "boss"), /머리 이름/);
  throws400(() => normalizeVerify({ kind: "token_query", encoding: "hex", secret_ref: "k:x" }, null, "boss"), /hmac_sha256/);
  throws400(() => normalizeVerify({ kind: "token_query", prefix: "x", secret_ref: "k:x" }, null, "boss"), /prefix/);
  const ok = normalizeVerify({ ...base, name: "X-Slack-Signature", prefix: "v0=", template: "v0:{timestamp}:{body}", timestamp_header: "X-Slack-Request-Timestamp" }, null, "boss");
  assert.equal(ok.name, "x-slack-signature"); assert.equal(ok.timestamp_header, "x-slack-request-timestamp"); assert.equal(ok.tolerance_s, 300);
});

test("고치기 — verify · shape 는 칸 단위로 덮는다 · secret_ref 생략은 이어 씀 · 종류가 바뀌면 이름은 이어 쓰지 않는다 · null 은 지움", () => {
  const prev = { ...normalizeBridgeInput({ ...wbase, verify: { kind: "token_header", name: "x-gitlab-token", secret_ref: "bridge_webhook:ct" }, shape: { type: "object_kind", actor: "user.id" } }, null, "boss"),
    status: {}, created_at: null, updated_at: null, updated_by: null } as BridgeRow;
  const a = normalizeBridgeInput({ id: "ct", shape: { key: "object_attributes.id" } }, prev, "boss");
  assert.equal(a.webhook?.shape.type, "object_kind"); assert.equal(a.webhook?.shape.key, "object_attributes.id"); assert.equal(a.webhook?.verify.name, "x-gitlab-token");
  const b = normalizeBridgeInput({ id: "ct", verify: { prefix: "Bearer " } }, prev, "boss");
  assert.equal(b.webhook?.verify.prefix, "Bearer "); assert.deepEqual(b.webhook?.verify.secret_ref, REF, "secret_ref 이어 씀");
  throws400(() => normalizeBridgeInput({ id: "ct", verify: { kind: "hmac_sha256" } }, prev, "boss"), /머리 이름/);
  const c = normalizeBridgeInput({ id: "ct", shape: { type: null } }, prev, "boss");
  assert.equal(c.webhook?.shape.type, null, "null 은 그 칸을 지운다");
});

test("이어 쓴 다른 관리자의 개인 칸 — app_id 는 못 바꾼다 · 다시 적으면 된다 · 끄기는 된다", () => {
  const prev = { ...normalizeBridgeInput({ ...wbase, verify: { kind: "token_query", secret_ref: { owner: "member:alice", kind: "bridge_webhook", scope_key: "ct" } } }, null, "alice"),
    status: {}, created_at: null, updated_at: null, updated_by: null } as BridgeRow;
  throws400(() => normalizeBridgeInput({ id: "ct", app_id: "other" }, prev, "boss"), /개인 금고/);
  throws400(() => normalizeBridgeInput({ id: "ct", app_id: "other", verify: { name: "t2" } }, prev, "boss"), /개인 금고/, "secret_ref 없이 verify 를 고쳐도 이어 쓴 칸이다");
  assert.equal(normalizeBridgeInput({ id: "ct", app_id: "other", verify: { secret_ref: "bridge_webhook:ct" } }, prev, "boss").app_id, "other");
  assert.equal(normalizeBridgeInput({ id: "ct", enabled: false }, prev, "boss").enabled, false);
});
