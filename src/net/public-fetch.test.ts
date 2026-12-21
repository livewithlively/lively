// 남이 준 주소로 나가는 요청의 경계 (#6677) — 홉 판정은 가짜 이름풀이·가짜 전송으로, 실제 연결은 이 시험이 띄운 서버로만 본다.
//  내부 서비스 · 메타데이터 주소에는 접속하지 않는다.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { fetchPublic, PublicFetchError, sendPinned, type PublicFetchDeps } from "./public-fetch.js";

const PUBLIC = "203.0.113.10", PUBLIC_2 = "198.51.100.20", INNER = "10.0.0.5";
interface Sent { url: string; method: string; headers: Record<string, string>; body?: string; to: string[] }
/** 대본대로 답하는 바깥. sent = 실제로 나간 요청(나가지 않았으면 비어 있다). */
function world(names: Record<string, string[]>, script: Record<string, { status: number; headers?: Record<string, string>; body?: string }>) {
  const sent: Sent[] = [];
  const deps: PublicFetchDeps = {
    lookup: async (host) => {
      const a = names[host];
      if (!a) throw new Error("ENOTFOUND");
      return a.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
    },
    send: async (url, hop, addresses) => {
      sent.push({ url: url.toString(), method: hop.method, headers: hop.headers, body: hop.body, to: addresses.map((x) => x.address) });
      const r = script[url.toString()];
      if (!r) throw new Error(`대본에 없는 요청: ${url}`);
      return new Response(r.body ?? null, { status: r.status, headers: r.headers });
    },
  };
  return { deps, sent };
}
const go = (location: string, status = 302) => ({ status, headers: { location } });
const fails = (code: string) => (e: unknown): boolean => { assert.ok(e instanceof PublicFetchError, String(e)); assert.equal(e.code, code); return true; };

test("B1 공개 주소는 응답을 그대로 돌려주고 한 번만 나간다 — 푼 주소를 그대로 넘긴다", async () => {
  const w = world({ "a.example": [PUBLIC, PUBLIC_2] }, { "https://a.example/x?q=1": { status: 200, body: "본문" } });
  const { res, url } = await fetchPublic("https://a.example/x?q=1", {}, w.deps);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "본문");
  assert.equal(url, "https://a.example/x?q=1");
  assert.equal(w.sent.length, 1);
  assert.deepEqual(w.sent[0].to, [PUBLIC, PUBLIC_2]);
  assert.equal(w.sent[0].headers.accept, "*/*");
  assert.ok(w.sent[0].headers["user-agent"], "기본 user-agent 가 없으면 거절하는 서버가 있다");
});
test("B2 주소 칸에 내부 IP 를 어떻게 적어도 나가지 않는다", async () => {
  for (const host of ["10.0.0.5", "127.0.0.1", "[::1]", "[::ffff:127.0.0.1]", "[::ffff:7f00:1]", "[fe90::1]", "[64:ff9b::7f00:1]", "0x7f.1", "2130706433"]) {
    const w = world({}, {});
    await assert.rejects(fetchPublic(`http://${host}/`, {}, w.deps), fails("forbidden-address"), host);
    assert.equal(w.sent.length, 0, host);
  }
});
test("B3 이름이 내부 IP 로 풀리면 나가지 않는다 — 막은 주소를 알려 준다", async () => {
  const w = world({ "in.example": [INNER] }, {});
  await assert.rejects(fetchPublic("https://in.example/", {}, w.deps), (e) => fails("forbidden-address")(e) && (e as PublicFetchError).address === INNER);
  assert.equal(w.sent.length, 0);
});
test("B4 공인과 내부가 섞여 풀리면 나가지 않는다", async () => {
  for (const list of [[PUBLIC, INNER], [INNER, PUBLIC], [PUBLIC, "::ffff:a00:5"]]) {
    const w = world({ "mix.example": list }, {});
    await assert.rejects(fetchPublic("https://mix.example/", {}, w.deps), fails("forbidden-address"));
    assert.equal(w.sent.length, 0);
  }
});
test("B5 ★ 공개 주소가 내부로 넘기면 첫 홉에서 멈춘다", async () => {
  for (const to of ["http://10.0.0.5/", "http://[::ffff:a00:5]/", "http://in.example/"]) {
    const w = world({ "a.example": [PUBLIC], "in.example": [INNER] }, { "https://a.example/": go(to) });
    await assert.rejects(fetchPublic("https://a.example/", {}, w.deps), fails("forbidden-address"), to);
    assert.deepEqual(w.sent.map((s) => s.url), ["https://a.example/"], to);
  }
});
test("B6 두 번째 홉이 내부로 넘겨도 거기서 멈춘다", async () => {
  const w = world({ "a.example": [PUBLIC], "b.example": [PUBLIC_2] },
    { "https://a.example/": go("https://b.example/n"), "https://b.example/n": go("http://10.0.0.5/", 307) });
  await assert.rejects(fetchPublic("https://a.example/", {}, w.deps), fails("forbidden-address"));
  assert.equal(w.sent.length, 2);
});
test("B7 리다이렉트 상한 — 딱 그만큼은 따라가고 하나 더는 실패한다", async () => {
  const names = { "a.example": [PUBLIC] };
  const hops = { "https://a.example/0": go("/1"), "https://a.example/1": go("/2"), "https://a.example/2": { status: 200, body: "끝" } };
  const ok = world(names, hops);
  const r = await fetchPublic("https://a.example/0", { maxRedirects: 2 }, ok.deps);
  assert.equal(await r.res.text(), "끝");
  assert.equal(r.url, "https://a.example/2");
  const over = world(names, hops);
  await assert.rejects(fetchPublic("https://a.example/0", { maxRedirects: 1 }, over.deps), fails("too-many-redirects"));
  assert.equal(over.sent.length, 2);
});
test("B8 이름이 안 풀리면(오류 · 빈 답) 나가지 않는다", async () => {
  for (const names of [{}, { "none.example": [] }]) {
    const w = world(names as Record<string, string[]>, {});
    await assert.rejects(fetchPublic("https://none.example/", {}, w.deps), fails("unresolved"));
    assert.equal(w.sent.length, 0);
  }
});

const SECRETS = { Authorization: "Bearer t", "X-Api-Key": "k", Cookie: "c=1", Accept: "application/json" };
async function secondHop(from: string, to: string): Promise<Record<string, string>> {
  const w = world({ "a.example": [PUBLIC], "b.example": [PUBLIC_2] }, { [from]: go(to), [new URL(to, from).toString()]: { status: 200 } });
  await fetchPublic(from, { headers: SECRETS }, w.deps);
  assert.equal(w.sent[0].headers["x-api-key"], "k", "첫 홉에는 실려야 한다");
  return w.sent[1].headers;
}
test("B9 ★ 다른 호스트로 넘어가면 자격 헤더를 이름과 상관없이 벗긴다", async () => {
  const h = await secondHop("https://a.example/", "https://b.example/");
  assert.deepEqual([h.authorization, h["x-api-key"], h.cookie], [undefined, undefined, undefined]);
  assert.equal(h.accept, "application/json", "자격이 아닌 헤더는 남는다");
});
test("B10 같은 출처 · 같은 호스트의 https 승격은 헤더를 그대로 들고 간다", async () => {
  for (const [from, to] of [["https://a.example/", "/next"], ["http://a.example/", "https://a.example/"]]) {
    const h = await secondHop(from, to);
    assert.deepEqual([h.authorization, h["x-api-key"]], ["Bearer t", "k"], `${from} → ${to}`);
  }
});
test("B11 http 로 내려가거나 포트가 바뀌면 벗긴다", async () => {
  for (const [from, to] of [["https://a.example/", "http://a.example/"], ["https://a.example/", "https://a.example:8443/"], ["http://a.example:8080/", "https://a.example/"]]) {
    const h = await secondHop(from, to);
    assert.deepEqual([h.authorization, h["x-api-key"]], [undefined, undefined], `${from} → ${to}`);
  }
});
test("B12 POST 뒤 301·302·303 은 본문 없는 GET 으로, 307·308 은 그대로 보낸다", async () => {
  for (const [status, method, body] of [[301, "GET", undefined], [302, "GET", undefined], [303, "GET", undefined], [307, "POST", "{}"], [308, "POST", "{}"]] as const) {
    const w = world({ "a.example": [PUBLIC] }, { "https://a.example/": go("/n", status), "https://a.example/n": { status: 200 } });
    await fetchPublic("https://a.example/", { method: "POST", body: "{}", headers: { "Content-Type": "application/json" } }, w.deps);
    assert.deepEqual([w.sent[1].method, w.sent[1].body], [method, body], String(status));
    assert.equal(w.sent[1].headers["content-type"], body ? "application/json" : undefined, String(status));
  }
});
test("B13 http(s) 가 아니거나 계정 정보가 든 주소로는 나가지 않는다 — 리다이렉트도 같다", async () => {
  for (const bad of ["ftp://a.example/", "file:///etc/hosts", "그냥 글자", "https://u:p@a.example/"]) {
    const w = world({ "a.example": [PUBLIC] }, {});
    await assert.rejects(fetchPublic(bad, {}, w.deps), fails("bad-url"), bad);
    assert.equal(w.sent.length, 0, bad);
  }
  const w = world({ "a.example": [PUBLIC] }, { "https://a.example/": go("file:///etc/hosts") });
  await assert.rejects(fetchPublic("https://a.example/", {}, w.deps), fails("bad-url"));
  assert.equal(w.sent.length, 1);
});
test("B17 홉마다 부르는 추가 검사 — 첫 주소와 다음 주소 모두, 나가기 전에", async () => {
  const w = world({ "a.example": [PUBLIC], "b.example": [PUBLIC_2] }, { "https://a.example/": go("https://b.example/") });
  const seen: string[] = [];
  const checkUrl = (u: URL): void => { seen.push(u.hostname); if (u.hostname === "b.example") throw new Error("그만"); };
  await assert.rejects(fetchPublic("https://a.example/", { checkUrl }, w.deps), /그만/);
  assert.deepEqual(seen, ["a.example", "b.example"]);
  assert.equal(w.sent.length, 1);
});
test("allowPrivate 를 켠 때만 내부 주소로 나간다 — 켜도 주소 형식 검사는 그대로다", async () => {
  const w = world({ "in.example": [INNER] }, { "http://in.example/": { status: 200, body: "사내" } });
  assert.equal(await (await fetchPublic("http://in.example/", { allowPrivate: true }, w.deps)).res.text(), "사내");
  await assert.rejects(fetchPublic("ftp://in.example/", { allowPrivate: true }, w.deps), fails("bad-url"));
});

// ── 실제 연결 — 이 시험이 띄운 서버로만 ──
let server: http.Server; let port = 0;
const LOCAL = [{ address: "127.0.0.1", family: 4 }];
const at = (p: string): URL => new URL(`http://name.invalid:${port}${p}`);   // 어디서도 풀리지 않는 이름
const hop = { method: "GET", headers: {} };
before(async () => {
  server = http.createServer((req, res) => {
    const p = req.url ?? "";
    if (p === "/echo") {
      let body = ""; req.on("data", (c) => { body += c; });
      req.on("end", () => res.end(JSON.stringify({ method: req.method, host: req.headers.host, length: req.headers["content-length"] ?? null, body })));
    } else if (p === "/gzip") { res.setHeader("content-encoding", "gzip"); res.end(zlib.gzipSync("압축된 글")); }
    else if (p === "/cut") { const z = zlib.gzipSync("잘린 글"); res.setHeader("content-encoding", "gzip"); res.end(z.subarray(0, z.length - 6)); }
    else if (p === "/br") { res.setHeader("content-encoding", "br"); res.end(zlib.brotliCompressSync("압축된 글")); }
    else if (p === "/204") { res.statusCode = 204; res.end(); }
    else if (p === "/999") { res.statusCode = 999; res.end("x"); }
    else if (p === "/korean") { res.writeHead(302, { location: Buffer.from("/글", "utf8").toString("latin1") }); res.end(); }
    else if (p === encodeURI("/글")) res.end("한글 주소");
    else if (p === "/hang") { res.write("앞"); }
    else if (p === "/hang-gzip") { res.setHeader("content-encoding", "gzip"); res.write(zlib.gzipSync("앞").subarray(0, 12)); }
    else if (p === "/silent") { /* 답하지 않는다 */ }
    else res.end("ok");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
});
after(() => { server.closeAllConnections(); server.close(); });

test("B14 ★ 이름을 다시 풀지 않고 넘겨받은 주소로 붙는다 — Host 는 원래 이름이다", async () => {
  const r = await (await sendPinned(at("/echo"), { method: "POST", headers: {}, body: "본문" }, LOCAL)).json() as Record<string, unknown>;
  assert.deepEqual(r, { method: "POST", host: `name.invalid:${port}`, length: String(Buffer.byteLength("본문")), body: "본문" });
});
test("B15 압축은 풀어서 주고(끝이 조금 잘린 것도) 본문 없는 응답과 규격 밖 상태코드도 받는다", async () => {
  assert.equal(await (await sendPinned(at("/gzip"), hop, LOCAL)).text(), "압축된 글");
  assert.equal(await (await sendPinned(at("/br"), hop, LOCAL)).text(), "압축된 글");
  assert.equal(await (await sendPinned(at("/cut"), hop, LOCAL)).text(), "잘린 글");
  const empty = await sendPinned(at("/204"), hop, LOCAL);
  assert.deepEqual([empty.status, await empty.text()], [204, ""]);
  assert.equal((await sendPinned(at("/999"), hop, LOCAL)).ok, false);
});
test("B16 취소하면 멈춰 있지 않고 실패로 끝난다 — 답이 아예 없을 때 · 본문 도중 · 압축 본문 도중", { timeout: 10_000 }, async () => {
  for (const p of ["/silent", "/hang", "/hang-gzip"]) {
    const ctl = new AbortController();
    setTimeout(() => ctl.abort(), 40);
    await assert.rejects(sendPinned(at(p), { ...hop, signal: ctl.signal }, LOCAL).then((r) => r.text()), (e) => e instanceof Error, p);
  }
});
test("한글이 그대로 든 Location 도 따라간다", async () => {
  const deps: PublicFetchDeps = { lookup: async () => LOCAL, send: sendPinned };
  const { res } = await fetchPublic(at("/korean").toString(), { allowPrivate: true }, deps);
  assert.equal(await res.text(), "한글 주소");
});

test("E1 범용 수집기와 링크 미리보기는 전역 fetch 를 직접 부르지 않는다 — 부르면 위 규칙을 건너뛴다", () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../src");
  const generic = path.join(root, "connectors/generic");
  const files = [...readdirSync(generic).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts")).map((f) => path.join(generic, f)),
    path.join(root, "capabilities/link-preview.ts")];
  assert.ok(files.length >= 9, "볼 파일을 못 찾았다");
  for (const f of files) {
    const code = readFileSync(f, "utf8").split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
    assert.equal(/(?<![\w.])fetch\(/.test(code), false, path.basename(f));
  }
});
