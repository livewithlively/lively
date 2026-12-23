// 계정 서버 부르기(#6128) — 오래 걸리는 답을 끝까지 받고, 끊긴 것은 빨리 알아챈다. 진짜 HTTP 서버를 띄워 잰다.
//  B1 셀프호스팅이면 부르지 않는다(null) · B2 앞에 온 빈 줄은 무시한다 · B3 거절은 상태와 본문을 그대로 준다 · B4 본문이 JSON 이 아닌 거절도 상태는 준다
//  B5 빈 줄이 이어지면 idleMs 보다 오래 걸려도 받는다 · B6 조용하면 idleMs 뒤 던진다 · B7 도중에 끊기면 던진다 · B8 전체 상한 · B9 200 인데 JSON 이 아니면 던진다
//  B12 못 읽은 답의 글을 오류에 싣지 않는다 · B13 답의 크기에 끝이 있다
//  B10 인증 머리글과 본문 · B11 부른 쪽이 그만두면 계정 서버 쪽 연결도 닫힌다(모델 호출을 멈출 수 있게)
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { AccountCallError, callAccountServer } from "./account-call.js";

type Handler = (req: http.IncomingMessage, res: http.ServerResponse, body: string) => void;
async function withServer(h: Handler, run: (call: (o?: Partial<{ timeoutMs: number; idleMs: number; signal: AbortSignal }>) => ReturnType<typeof callAccountServer>) => Promise<void>): Promise<void> {
  const s = http.createServer((req, res) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => h(req, res, b)); });
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  try { await run((o) => callAccountServer("/api/tenant/distill/step", { v: 1 }, { timeoutMs: 5_000, ...o }, async () => ({ base, secret: "s3", slug: "acme" }))); }
  finally { s.closeAllConnections(); await new Promise((r) => s.close(r)); }
}
const ok = (res: http.ServerResponse): void => { res.writeHead(200, { "content-type": "application/json" }); };
const lost = (what: RegExp) => (e: unknown): boolean => e instanceof AccountCallError && what.test(e.message);

test("B1 셀프호스팅 — 계정 서버가 없으면 null", async () => {
  assert.equal(await callAccountServer("/api/tenant/plan", {}, { timeoutMs: 100 }, async () => null), null);
});
test("B2 · B5 빈 줄이 이어지는 동안은 idleMs 를 넘겨도 기다렸다 받는다", () => withServer((_q, res) => {
  ok(res); let n = 0;
  const t = setInterval(() => { if (++n < 8) return void res.write("\n"); clearInterval(t); res.end('{"v":1,"next":"done","글":"한글"}\n'); }, 40);
}, async (call) => {
  const at = Date.now();
  assert.deepEqual(await call({ idleMs: 150 }), { status: 200, body: { v: 1, next: "done", 글: "한글" } });
  assert.ok(Date.now() - at >= 280, "빈 줄이 오는 동안 끊지 않았다");
}));
test("B3 거절은 던지지 않고 상태와 본문을 준다", () => withServer((_q, res) => { res.writeHead(429, { "content-type": "application/json" }).end('{"retry_after_ms":1500}'); },
  async (call) => assert.deepEqual(await call(), { status: 429, body: { retry_after_ms: 1500 } })));
test("B4 앞단의 HTML 오류도 상태는 준다", () => withServer((_q, res) => { res.writeHead(502).end("<html>Bad Gateway</html>"); },
  async (call) => assert.deepEqual(await call(), { status: 502, body: null })));
test("B6 조용하면 idleMs 뒤에 던진다 — 전체 상한까지 기다리지 않는다", () => withServer((_q, res) => { ok(res); res.write("\n"); }, async (call) => {
  const at = Date.now();
  await assert.rejects(call({ idleMs: 120 }), lost(/120ms 동안/));
  assert.ok(Date.now() - at < 2_000);
}));
test("B6 머리글도 안 오는 서버", () => withServer(() => {}, (call) => assert.rejects(call({ idleMs: 100 }), lost(/100ms 동안/))));
test("B7 답하다가 끊긴다", () => withServer((_q, res) => { ok(res); res.write('\n{"v":1,'); setTimeout(() => res.destroy(), 30); }, (call) => assert.rejects(call({ idleMs: 1_000 }), AccountCallError)));
test("B8 빈 줄이 와도 전체 상한에서 끊는다", () => withServer((_q, res) => { ok(res); const t = setInterval(() => res.write("\n"), 20); res.on("close", () => clearInterval(t)); },
  (call) => assert.rejects(call({ timeoutMs: 200, idleMs: 100 }), AccountCallError)));
test("B9 200 인데 JSON 이 아니면 받은 것으로 치지 않는다", () => withServer((_q, res) => { ok(res); res.end("\n\n"); }, (call) => assert.rejects(call(), AccountCallError)));
test("B12 못 읽은 답의 글을 오류에 싣지 않는다 — 이 글은 기록에 남는다", () => withServer((_q, res) => { ok(res); res.end("잠긴 자료의 본문이 섞인 답"); },
  (call) => assert.rejects(call(), (e: Error) => e instanceof AccountCallError && !/잠긴|본문/.test(e.message + String((e.cause as Error)?.message)) && /JSON 이 아니다/.test(e.message))));
test("B13 끝없이 오는 답은 32MB 에서 끊는다", () => withServer((_q, res) => { ok(res); const part = Buffer.alloc(4 * 1024 * 1024, 32), more = (): void => { while (!res.destroyed && res.write(part)); if (!res.destroyed) res.once("drain", more); }; more(); },
  (call) => assert.rejects(call({ timeoutMs: 20_000, idleMs: 5_000 }), lost(/너무 크다/))));
test("B10 이 워크스페이스의 이름과 비밀로 부른다", async () => {
  let seen: { h: http.IncomingHttpHeaders; body: string; url?: string } | null = null;
  await withServer((q, res, body) => { seen = { h: q.headers, body, url: q.url }; ok(res); res.end("{}"); }, async (call) => { await call(); });
  assert.equal(seen!.url, "/api/tenant/distill/step");
  assert.equal(seen!.h["x-lively-tenant"], "acme"); assert.equal(seen!.h["x-lively-tenant-auth"], "s3"); assert.equal(seen!.body, '{"v":1}');
});
test("B11 그만두면 계정 서버 쪽 연결도 닫힌다", async () => {
  let closed = false; const stop = new AbortController();
  await withServer((_q, res) => { ok(res); res.write("\n"); res.on("close", () => { closed = true; }); setTimeout(() => stop.abort(), 30); }, async (call) => {
    const at = Date.now();
    await assert.rejects(call({ signal: stop.signal, idleMs: 1_000 }), AccountCallError);
    assert.ok(Date.now() - at < 600, "조용함 상한이 끊은 것이 아니다");
    for (let i = 0; i < 50 && !closed; i++) await new Promise((r) => setTimeout(r, 10));
  });
  assert.ok(closed);
});
