// 범용 수집기 두 벌이 실제로 문(url-guard)을 지나는가 (#6677) — 이 시험이 띄운 서버로만 붙는다.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, afterEach, before } from "node:test";
import type { Connector, RawItem } from "../types.js";
import { makeHttpConnector, type HttpDriverConfig } from "./http-driver.js";
import { makeRssConnector } from "./rss-driver.js";

const KEY = "LIVELY_TENANT_HEADER_SECRET";
const saved = process.env[KEY];
delete process.env[KEY];
afterEach(() => { delete process.env[KEY]; });

let server: http.Server; let base = ""; let downClosed = false;
const hits: Array<{ method?: string; url?: string; key?: string; body: string }> = [];
before(async () => {
  server = http.createServer((req, res) => {
    let body = ""; req.on("data", (c) => { body += c; });
    req.on("end", () => {
      hits.push({ method: req.method, url: req.url, key: req.headers["x-api-key"] as string | undefined, body });
      if (req.url === "/old") { res.writeHead(302, { location: "/items" }); res.end(); }
      else if (req.url === "/down") { res.statusCode = 503; res.on("close", () => { downClosed = true; }); res.write("x".repeat(200_000)); }   // 끝내지 않는다
      else if (req.url === "/feed") res.end("<rss><channel><title>소식</title><item><guid>g1</guid><title>첫 글</title></item></channel></rss>");
      else res.end(JSON.stringify([{ id: "1", t: "하나" }]));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => { server.closeAllConnections(); server.close(); if (saved !== undefined) process.env[KEY] = saved; });

const titles = async (c: Connector): Promise<Array<string | undefined>> => {
  const out: RawItem[] = [];
  for await (const x of c.backfill()) out.push(x);
  return out.map((x) => x.title);
};
const httpOf = (cfg: Partial<HttpDriverConfig>): Connector =>
  makeHttpConnector("t", { url: `${base}/items`, map: { external_id: "$.id", title: "$.t" }, ...cfg }, { token: "비밀" });
const rssOf = (allowPrivateNetwork?: boolean): Connector => makeRssConnector("t", { url: `${base}/feed`, allowPrivateNetwork }, {});

test("자가호스팅에서 켜면 두 수집기 모두 종전대로 가져온다 — 인증 헤더 · 리다이렉트 · POST 본문", async () => {
  hits.length = 0;
  const auth = { kind: "header", name: "X-Api-Key" } as const;
  assert.deepEqual(await titles(httpOf({ url: `${base}/old`, auth: { ...auth, tokenField: "key" }, allowPrivateNetwork: true })), ["하나"]);
  assert.deepEqual(hits.map((h) => h.url), ["/old", "/items"]);
  hits.length = 0;
  await titles(makeHttpConnector("t", { url: `${base}/items`, method: "POST", body: "{\"q\":1}", auth, map: { external_id: "$.id" }, allowPrivateNetwork: true }, { token: "k1" }));
  assert.deepEqual(hits[0], { method: "POST", url: "/items", key: "k1", body: "{\"q\":1}" });
  assert.deepEqual(await titles(rssOf(true)), ["첫 글"]);
});
test("★ 끄면 두 수집기 모두 나가지 않고 켜는 법을 말한다", async () => {
  hits.length = 0;
  await assert.rejects(titles(httpOf({})), /사내망 주소 허용/);
  await assert.rejects(titles(rssOf()), /사내망 주소 허용/);
  assert.equal(hits.length, 0);
});
test("★ 매니지드에서는 켜져 있어도 두 수집기 모두 나가지 않는다", async () => {
  process.env[KEY] = "시험용"; hits.length = 0;
  await assert.rejects(titles(httpOf({ allowPrivateNetwork: true })), /접속하지 않습니다/);
  await assert.rejects(titles(rssOf(true)), /접속하지 않습니다/);
  assert.equal(hits.length, 0);
});
test("메서드는 GET · POST 둘뿐이다 — 설정에 다른 값이 들어 있으면 GET 으로 보낸다", async () => {
  for (const [given, sent] of [["PUT", "GET"], ["post", "POST"], [undefined, "GET"]] as const) {
    hits.length = 0;
    await titles(httpOf({ method: given as "GET", allowPrivateNetwork: true }));
    assert.equal(hits[0].method, sent, String(given));
  }
});
test("피드가 오류를 돌려주면 까닭을 말하고 연결을 남기지 않는다", { timeout: 10_000 }, async () => {
  await assert.rejects(titles(makeRssConnector("t", { url: `${base}/down`, allowPrivateNetwork: true }, {})), /HTTP 503/);
  while (!downClosed) await new Promise((r) => setTimeout(r, 10));
});
