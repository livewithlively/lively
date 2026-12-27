import assert from "node:assert/strict";
import { test } from "node:test";
import { assertRequest, centralLimits, chosenSeat, creditRate, heldByOthers, rememberHeld, resourceSeat, sessionResourceCapabilities, withCredit, withNextStep, type ResourceHandoff, type SeatDeps } from "./session-resources.js";
import type { ResourceReport } from "../terminal/local-resources.js";
import type { LivelyUser } from "../context.js";
import { capAllowed } from "./cap-permission.js";

const prefix = "a".repeat(12), job = "job-1-12341234", box = "box-me-00112233";
const user: LivelyUser = { userId: "me", email: "me@example.invalid", scopes: ["memory"], projects: ["*"] };
const deps = (o: Partial<SeatDeps> = {}): SeatDeps => ({ session: async () => ({ owner: "me" }), job: async () => null, managed: async () => null, foreign: async () => null, human: async () => true, ...o });
const ctx = { session: box };

test("사람 세션과 앱·상시·보조 세션은 주인이 자기 것만 조정한다", async () => {
  for (const kind of [undefined, null, "human", "task", "auxiliary", "app"]) {
    assert.deepEqual(await resourceSeat(user, ctx, deps({ session: async () => ({ owner: "me", kind }) })), { session: box, node: null, run: null });
  }
  assert.equal((await resourceSeat(user, ctx, deps({ session: async () => ({ owner: "me", node_id: "win" }) }))).node, "win");
  // 상시 세션은 장부에 행이 없다. 등록부의 계정이 나일 때만 받는다.
  assert.equal((await resourceSeat(user, ctx, deps({ session: async () => null, managed: async () => "me" }))).session, box);
  for (const row of [{ owner: "other" }, { owner: "me", kind: "login" }, { owner: "me", kind: "collect" }, { owner: "me", exited_at: "yesterday" }, { owner: "me", superseded_by: "next" }]) {
    await assert.rejects(resourceSeat(user, ctx, deps({ session: async () => row })), /자신이/);
  }
  await assert.rejects(resourceSeat(user, ctx, deps({ session: async () => null, managed: async () => "other" })));
  await assert.rejects(resourceSeat(user, { ...ctx, nested: true }, deps()));
  await assert.rejects(resourceSeat(user, {}, deps()));
  await assert.rejects(resourceSeat(user, ctx, deps({ foreign: async () => ({ note: "nested" }) })));
});

test("화면에서는 로그인한 사람이 자기가 연 세션만 고른다", async () => {
  assert.deepEqual(await chosenSeat(box, user, {}, deps({ session: async () => ({ owner: "me", node_id: "mac" }) })), { session: box, node: "mac", run: null });
  for (const row of [null, { owner: "other" }, { owner: "me", exited_at: "yesterday" }]) await assert.rejects(chosenSeat(box, user, {}, deps({ session: async () => row })), /없습니다/);
  // 세션 안의 AI가 가진 구성원 토큰으로는 이 길을 쓰지 못한다.
  await assert.rejects(chosenSeat(box, user, {}, deps({ human: async () => false })), /사람만/);
  for (const [u, c] of [[user, { nested: true }], [{ ...user, run: { ws: "org", run: "r47" } }, {}]] as const) await assert.rejects(chosenSeat(box, u, c, deps()), /사람만/);
});

test("작업의 토큰은 그 작업 하나로만 연결한다", async () => {
  const asked: unknown[] = [];
  const mine = deps({ job: async (p, run) => { asked.push([p, run]); return { session: job, node: "mac", live: true }; }, session: async () => { throw Error("세션 머리글을 보지 않는다"); } });
  const token = { ...user, tokenHashPrefix: prefix };
  assert.deepEqual(await resourceSeat({ ...token, run: { ws: "org", run: "r47" } }, ctx, mine), { session: job, node: "mac", run: "r47" });
  // 사람이 맡긴 작업과 앱의 AI 작업에는 실행 번호가 없다.
  for (const u of [token, { ...token, appId: "notes" }]) assert.deepEqual(await resourceSeat(u, ctx, mine), { session: job, node: "mac", run: null });
  assert.deepEqual(asked, [[prefix, 47], [prefix, null], [prefix, null]]);
  // 끝났거나 취소 중인 작업의 토큰으로 같은 사람의 다른 세션을 고를 수 없다.
  await assert.rejects(resourceSeat(token, ctx, deps({ job: async () => ({ session: job, node: null, live: false }) })), /자신이/);
  await assert.rejects(resourceSeat({ ...token, run: { ws: "org", run: "r47" } }, ctx, deps()));
  await assert.rejects(resourceSeat({ ...token, appId: "notes" }, ctx, deps()));
  await assert.rejects(resourceSeat({ ...user, run: { ws: "org", run: "r47" } }, ctx, mine), /자신이/);
  await assert.rejects(resourceSeat({ ...token, run: { ws: "org", run: "r47", grant: "g1" } }, ctx, mine));
  // API 키나 공용 계정으로 도는 앱의 작업은 앱 서버와 같은 급의 토큰을 받는다. 그 토큰도 작업 하나에만 발급된다.
  const byKey = { ...token, appId: "notes", appServer: true };
  assert.deepEqual(await resourceSeat(byKey, ctx, mine), { session: job, node: "mac", run: null });
  await assert.rejects(resourceSeat(byKey, { ...ctx, source: "mcp" }, deps({ session: async () => ({ owner: "me", app_id: "notes" }) })), /자신이/, "앱 서버에는 자기 실행이 없다");
  await assert.rejects(resourceSeat(token, ctx, deps({ job: async () => ({ session: box, node: null, live: true }) })), /자신이/, "작업 번호가 아닌 세션을 가리키면 받지 않는다");
});

test("앱으로 연 세션의 AI는 그 앱의 세션만 다룬다", async () => {
  // 앱 토큰은 사람과 앱에 묶이고 세션에는 묶이지 않는다. 머리글이 가리킨 세션이 그 앱의 것인지 장부로 가린다.
  const app = { ...user, tokenHashPrefix: prefix, appId: "notes" }, ai = { ...ctx, source: "mcp" };
  const row = (o: object) => deps({ session: async () => ({ owner: "me", kind: "app", app_id: "notes", ...o }) });
  assert.deepEqual(await resourceSeat(app, ai, row({ node_id: "win" })), { session: box, node: "win", run: null });
  for (const o of [{ app_id: "crm" }, { app_id: null }, { owner: "other" }, { exited_at: "yesterday" }]) await assert.rejects(resourceSeat(app, ai, row(o)), /자신이/, JSON.stringify(o));
  await assert.rejects(resourceSeat(app, ai, deps({ session: async () => null, managed: async () => "me" })), /자신이/, "상시 세션은 앱의 것이 아니다");
  // 앱의 화면이 다리로 부른 것은 세션 안의 AI가 아니다.
  for (const source of ["app-ui", "web", undefined]) await assert.rejects(resourceSeat(app, { ...ctx, source }, row({})), /자신이/, String(source));
});

test("OAuth로 붙은 바깥 AI는 세션 번호를 적어 보내도 세션을 다루지 못한다", async () => {
  await assert.rejects(resourceSeat({ ...user, tokenHashPrefix: prefix, oauthClientId: "outside" }, { ...ctx, source: "mcp" }, deps()), /자신이/);
});

test("자기 실행의 상한은 지식·프로젝트 권한과 상관없다", () => {
  const cap = sessionResourceCapabilities.find((c) => c.name === "session_resources")!;
  // 맥락 권한이 없는 앱과 구성원의 실행도 쓴다. 누구의 실행인지는 resourceSeat이 가린다.
  for (const u of [{ ...user, scopes: [] }, { ...user, scopes: ["items"] as LivelyUser["scopes"] }]) assert.equal(capAllowed(u, cap), true);
  assert.equal(capAllowed({ ...user, scopes: [] }, sessionResourceCapabilities.find((c) => c.name === "session_resources_of")!), false, "화면에서 남이 고르는 길은 그대로다");
});

test("요청의 짝이 맞지 않으면 실행기에 보내지 않는다", () => {
  const version = "c".repeat(32);
  assertRequest({ action: "inspect" }); assertRequest({ action: "release", version }); assertRequest({ action: "resize", version, cpus: 2 });
  for (const q of [{ action: "resize", memMb: 700 }, { action: "release" }, { action: "resize", version }, { action: "release", version, cpus: 1 }, { action: "inspect", memMb: 1 }] as const) {
    assert.throws(() => assertRequest(q));
  }
});

test("중앙의 최대치는 기본 상한의 두 배다. 정책이 없으면 한도를 보내지 않는다", () => {
  assert.deepEqual(centralLimits({ per_session_max_mb: 2560, per_session_high_mb: 1920 }), { memMb: 5120, extraMb: 5120 });
  assert.deepEqual(centralLimits({ per_session_max_mb: 0, per_session_high_mb: 1000 }), { memMb: 2000, extraMb: 2000 });
  assert.equal(centralLimits({ per_session_max_mb: 0, per_session_high_mb: 0 }), undefined);
});

test("늘린 만큼 크레딧이 빨리 줄어드는 속도를 붙인다 — 계정 서버의 차감과 같은 식", () => {
  //  lvly-cloud sessionusage.test.ts S22·S23 과 같은 표다. 한쪽만 바뀌면 화면과 실제 차감이 어긋난다.
  const rate = (memMb: number, cpus: number | null, base: object = { memMb: 1536, cpus: 1.5 }) => creditRate({ memMb, cpus, base });
  assert.deepEqual([rate(1536, 1.5), rate(3072, 1.5), rate(1536, 1.75), rate(2304, 1.75), rate(768, 0.5), rate(3072, 0.5)], [1, 2, 1.17, 1.5, 1, 2]);
  assert.deepEqual([rate(1536, null, { memMb: 1536, cpus: null }), rate(9999, 3, {}), rate(4096, 1.5, { memMb: 4096, cpus: 1.5 })], [1, 1, 1], "기준을 모르거나 그 세션의 기본 그대로면 1");
  const r = { status: "observed", memMb: 5120, cpus: 1.75, base: { cpus: 1.5, memMb: 2560 } };
  assert.deepEqual(withCredit(r, { small: 0.5 }).credit, { perHour: 2 });
  //  작은 사양(브로커가 small 로 알린다). 그 안에서 도는 동안만 덜 쓰고, 늘렸으면 늘린 만큼이다.
  const small = (now: unknown, o: object = {}, per = 0.5) => (withCredit({ status: "observed", memMb: 2560, cpus: 1.5, base: { memMb: 2560, cpus: 1.5 }, small: { memMb: 640, now }, ...o }, { small: per }).credit as { perHour: number }).perHour;
  assert.deepEqual([small(true), small(false), small("true"), small(true, { cpus: 1.75 }), small(true, { memMb: 5120 }), small(true, {}, 1)], [0.5, 1, 1, 1.17, 2, 1]);
  assert.equal("credit" in withCredit(r, null), false, "크레딧을 쓰지 않는 곳에서는 말하지 않는다");
  assert.equal("credit" in withCredit({ status: "unavailable" }, { small: 0.5 }), false);
});

test("다른 세션이 방금 더 가져간 몫을 다음 요청에 알린다", () => {
  const grew = (requestMb: number) => ({ status: "applied", requestMb, base: { cpus: 1, memMb: 1536, requestMb: 768 } });
  rememberHeld("acme", "box-a", grew(2304), 0);
  rememberHeld("acme", "box-b", grew(1024), 1000);
  rememberHeld("other", "box-c", grew(9999), 1000);
  assert.deepEqual([heldByOthers("acme", "box-b", 2000), heldByOthers("acme", "box-a", 2000), heldByOthers("acme", "box-z", 2000)], [1536, 256, 1792]);
  rememberHeld("acme", "box-a", { status: "unavailable" }, 2000);
  assert.equal(heldByOthers("acme", "box-b", 2000), 1536, "모르는 답으로 지우지 않는다");
  rememberHeld("acme", "box-a", grew(768), 3000);
  assert.equal(heldByOthers("acme", "box-b", 3000), 0, "돌려준 몫은 세지 않는다");
  rememberHeld("acme", "box-a", grew(2304), 0);
  assert.equal(heldByOthers("acme", "box-b", 121_000), 0, "두 분이 지나면 브로커의 박동이 안다");
});

test("다시 열어 이을 수 없는 실행은 쓰는 양이 줄 때 적용하도록 한 번 더 청한다", async () => {
  const seat = { session: "job-7-0123abcd", node: null, run: null }, q = { action: "resize" as const, version: "c".repeat(32), memMb: 512 }, refused = { status: "restart-required", reason: "memory-in-use", appliesAt: null };
  const h = (status: string): ResourceHandoff => ({ respec: async () => ({ status }), places: async () => [] });
  let asked = 0;
  const later = (r: ResourceReport) => async () => { asked++; return r; };
  const put = { status: "releasing", reason: "memory-in-use", appliesAt: "when-free", targetMemMb: 512 };
  assert.deepEqual(await withNextStep(refused, seat, user, q, h("unsupported"), later(put)), put);
  assert.deepEqual(await withNextStep(refused, seat, user, q, null, later(put)), put, "대화를 옮기지 않는 배포에서도 미룬다");
  assert.equal((await withNextStep(refused, seat, user, q, h("unsupported"), later({ status: "applied", memMb: 512 }))).status, "applied", "그사이 줄었으면 바로 적용된 것이다");
  assert.equal(asked, 3);
  // 미루기를 모르는 실행기는 다시 거절한다. 그 답을 새 소식처럼 전하지 않는다.
  assert.deepEqual(await withNextStep(refused, seat, user, q, h("unsupported"), later(refused)), { ...refused, handoff: "unsupported" });
  assert.deepEqual(await withNextStep(refused, seat, user, q, h("unsupported"), async () => { throw Error("끊김"); }), { ...refused, handoff: "unsupported" });
  asked = 0;
  assert.equal((await withNextStep(refused, seat, user, q, h("reserved"), later(put))).handoff, "reserved", "다시 열어 이을 수 있으면 미루지 않는다");
  assert.equal((await withNextStep(refused, seat, user, q, h("cooldown"), later(put))).handoff, "cooldown");
  assert.equal((await withNextStep({ ...refused, reason: "sandbox-cpu-count" }, seat, user, q, h("unsupported"), later(put))).status, "restart-required", "쓰는 양 때문이 아니면 기다려도 풀리지 않는다");
  assert.equal(asked, 0);
});

test("실행 중에 못 바꾼 요청만 다음 턴이나 다른 자리로 잇는다", async () => {
  const seat = { session: box, node: null, run: null }, q = { action: "resize" as const, version: "c".repeat(32), memMb: 512 };
  const needs: unknown[] = [];
  const h: ResourceHandoff = {
    respec: async (_s, _u, need) => { needs.push(need); return { status: "reserved", expiresAt: 99 }; },
    places: async () => [{ place: { kind: "node", id: "mac" }, cpus: 4, memMb: 8192 }],
  };
  const r = await withNextStep({ status: "restart-required", reason: "memory-in-use", appliesAt: null }, seat, user, q, h);
  assert.deepEqual([r.status, r.appliesAt, r.handoff, r.expiresAt], ["restart-required", "next-turn", "reserved", 99]);
  assert.deepEqual(needs, [{ memMb: 512, reason: "memory-in-use" }]);
  await withNextStep({ status: "restart-required" }, seat, user, { ...q, chosen: true }, h);
  assert.deepEqual(needs[1], { memMb: 512, reason: "restart-required", chosen: true }, "사람이 화면에서 고른 것은 가려서 넘긴다");
  const full = await withNextStep({ status: "capacity", alternatives: [{ place: { kind: "central" }, cpus: 1, memMb: 512 }] }, seat, user, q, h);
  assert.equal((full.alternatives as unknown[]).length, 2);
  for (const status of ["applied", "stale", "observed"]) assert.deepEqual(await withNextStep({ status }, seat, user, q, h), { status });
  // 인계가 거절되거나 실패해도 사유는 그대로 남고, 적용 시점을 지어내지 않는다.
  assert.deepEqual(await withNextStep({ status: "restart-required", appliesAt: null }, seat, user, q, { ...h, respec: async () => ({ status: "unavailable" }) }), { status: "restart-required", appliesAt: null, handoff: "unavailable" });
  assert.deepEqual(await withNextStep({ status: "restart-required" }, seat, user, q, { ...h, respec: async () => { throw Error("x"); } }), { status: "restart-required" });
  assert.deepEqual(await withNextStep({ status: "limit" }, seat, user, q, null), { status: "limit" });
});
