// «사내망 주소 허용» 스위치 (#6677) — 자가호스팅에서만 듣는다. 가짜 이름풀이·가짜 전송이라 어디에도 접속하지 않는다.
import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import { collectorsCapabilities } from "../../capabilities/delivery/collectors.js";
import { HttpError } from "../../capabilities/rest-util.js";
import type { PublicFetchDeps } from "../../net/public-fetch.js";
import { blockedMessage, collectorFetch, privateNetworkAllowed, privateNetworkRefusal } from "./url-guard.js";

const KEY = "LIVELY_TENANT_HEADER_SECRET";
const before = process.env[KEY];
const mode = (managed: boolean): void => { if (managed) process.env[KEY] = "시험용"; else delete process.env[KEY]; };
afterEach(() => { if (before === undefined) delete process.env[KEY]; else process.env[KEY] = before; });

/** 이름 하나가 정해진 IP 로 풀리는 바깥. hits = 나간 요청 수. */
function world(ip: string) {
  const w = { hits: 0, deps: null as unknown as PublicFetchDeps };
  w.deps = { lookup: async () => [{ address: ip, family: 4 }], send: async () => { w.hits++; return new Response("ok"); } };
  return w;
}

test("C1~C3 스위치 × 배포 — 자가호스팅에서 정확히 true 일 때만 연다", () => {
  assert.equal(privateNetworkAllowed({ allowPrivateNetwork: true }, false), true);
  assert.equal(privateNetworkAllowed({ allowPrivateNetwork: true }, true), false);
  for (const v of [false, undefined, "true", 1, null]) {
    for (const managed of [true, false]) assert.equal(privateNetworkAllowed({ allowPrivateNetwork: v as boolean }, managed), false, `${String(v)} · ${managed}`);
  }
});
test("C1 자가호스팅 — 켜면 내부 주소로 나가고, 끄면 안 나간다", async () => {
  mode(false);
  const on = world("10.0.0.5");
  assert.equal(await (await collectorFetch("http://in.example/", {}, { allowPrivateNetwork: true }, on.deps)).text(), "ok");
  assert.equal(on.hits, 1);
  const off = world("10.0.0.5");
  await assert.rejects(collectorFetch("http://in.example/", {}, {}, off.deps), /사내망 주소 허용/);
  assert.equal(off.hits, 0);
});
test("C2 ★ 매니지드 — 켜져 있어도 내부 주소로 안 나간다 · 공개 주소는 그대로 나간다", async () => {
  mode(true);
  const inner = world("10.0.0.5");
  await assert.rejects(collectorFetch("http://in.example/", {}, { allowPrivateNetwork: true }, inner.deps), /접속하지 않습니다/);
  assert.equal(inner.hits, 0);
  const pub = world("203.0.113.10");
  await collectorFetch("http://out.example/", {}, { allowPrivateNetwork: true }, pub.deps);
  assert.equal(pub.hits, 1);
});
test("C4·C5 저장 거절 — 매니지드에서 켠 것만 거절한다(글자 \"true\" 처럼 이상하게 켠 것도)", () => {
  for (const v of [true, "true", 1]) assert.ok(privateNetworkRefusal({ allowPrivateNetwork: v }, true), String(v));
  for (const cfg of [{ allowPrivateNetwork: false }, {}, null, undefined]) assert.equal(privateNetworkRefusal(cfg, true), null);
  assert.equal(privateNetworkRefusal({ allowPrivateNetwork: true }, false), null);
});
test("C4 ★ 저장 도구가 그 거절을 실제로 쓴다 — 400 으로 사유를 준다", async () => {
  mode(true);
  const cap = collectorsCapabilities.find((c) => c.name === "org_collector_preset_upsert");
  assert.ok(cap, "저장 도구를 못 찾았다");
  await assert.rejects(
    async () => cap.handler({ key: "x", driver: "http", driver_config: { url: "http://in.example/", allowPrivateNetwork: true } } as never, { userId: "u" } as never),
    (e) => e instanceof HttpError && e.status === 400 && /사내망/.test(e.message));
});
test("C6 막혔을 때 안내 — 자가호스팅은 켜는 법을, 매니지드는 켤 수 없는 스위치를 말하지 않는다", () => {
  assert.match(blockedMessage("10.0.0.5", false), /10\.0\.0\.5.*켜세요/);
  assert.match(blockedMessage("10.0.0.5", true), /10\.0\.0\.5/);
  assert.doesNotMatch(blockedMessage("10.0.0.5", true), /허용|켜/);
});
