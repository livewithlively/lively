import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { blockMessageOf, createCreditBase, createPlanGate, CREDIT_BASE_TTL_MS, creditBaseOf, PLAN_NONE_TTL_MS, PLAN_OPEN_TTL_MS } from "./plan-gate.js";

// #6266 사양: 막으라면 계정 서버의 문장으로 402 · 못 물으면 연다 · 열린 답만 잠깐 기억하고 막힌 답은 기억하지 않는다 ·
//  셀프호스트는 묻지 않는다 · 워크스페이스끼리 답이 섞이지 않는다.

const BLOCK = { plan: { block_compute: true, block_message: "다 썼습니다" } };
const OPEN = { plan: { block_compute: false, block_message: null } };

function rig(answers: Array<unknown | Error>) {
  const s = { now: 1_000, slug: "a" as string | null, asked: [] as string[] };
  const gate = createPlanGate({
    target: async () => (s.slug ? { base: "http://cp", secret: "x", slug: s.slug } : null),
    ask: async (t) => { s.asked.push(t.slug); const a = answers.shift(); if (a instanceof Error) throw a; return a; },
    now: () => s.now,
  });
  return { s, gate };
}

test("막으라면 계정 서버의 문장으로 402 를 던진다", async () => {
  const { gate } = rig([BLOCK]);
  await assert.rejects(gate(), (e: { status?: number; message: string; body?: unknown }) =>
    e.status === 402 && e.message === "다 썼습니다" && (e.body as { reason: string }).reason === "compute_credit");
});

test("막힌 답은 기억하지 않는다 — 플랜을 올리고 다시 누르면 바로 열린다", async () => {
  const { s, gate } = rig([BLOCK, OPEN]);
  await assert.rejects(gate());
  await gate();
  assert.equal(s.asked.length, 2);
});

test("열린 답은 잠깐만 기억한다", async () => {
  const { s, gate } = rig([OPEN, BLOCK]);
  await gate();
  s.now += PLAN_OPEN_TTL_MS - 1;
  await gate();
  assert.equal(s.asked.length, 1);
  s.now += 1;
  await assert.rejects(gate());
});

test("한도를 걸지 않는 워크스페이스(plan 없음)는 더 오래 기억한다", async () => {
  const { s, gate } = rig([{ plan: null }, OPEN]);
  await gate();
  s.now += PLAN_NONE_TTL_MS - 1;
  await gate();
  assert.equal(s.asked.length, 1);
  s.now += 1;
  await gate();
  assert.equal(s.asked.length, 2);
});

test("못 물으면 연다", async () => {
  const { gate } = rig([new Error("ECONNREFUSED")]);
  await gate();
});

test("워크스페이스마다 따로 기억한다", async () => {
  const { s, gate } = rig([OPEN, BLOCK]);
  await gate();
  s.slug = "b";
  await assert.rejects(gate());
  assert.deepEqual(s.asked, ["a", "b"]);
});

test("셀프호스트는 묻지 않는다", async () => {
  const { s, gate } = rig([BLOCK]);
  s.slug = null;
  await gate();
  assert.equal(s.asked.length, 0);
});

test("모양을 모르는 답은 막지 않는다", () => {
  for (const x of [null, undefined, "x", {}, { plan: null }, { plan: { block_compute: "true" } }]) assert.equal(blockMessageOf(x), null);
  assert.ok(blockMessageOf({ plan: { block_compute: true } }));
});

test("배선 — 세션은 폴더 · 토큰 · 기록 앞에서, 작업은 컨테이너 확보 앞에서 묻는다", () => {
  const read = (p: string) => readFileSync(new URL(`../../../src/${p}`, import.meta.url), "utf8");
  const s = read("terminal/sessions.ts");
  const at = s.indexOf('await gatewayCapability("assertCloudCompute")?.()');
  for (const later of ["await memberMkdir(osUser, target)", "await mintAppToken(", 'gatewayCapability("sessionAppFolders")', "await upsertSessionState(desiredRow())", "await ensureSessionContainerViaRelay("]) {
    assert.ok(at > 0 && at < s.indexOf(later), `막힌 시도가 «${later}» 를 남긴다`);
  }
  const l = read("agent-jobs/launch.ts");
  const j = l.indexOf("await assertCloudCompute()");
  assert.ok(j > 0 && j < l.indexOf("await ensureJobSeat(job, (at) => ensureSessionContainerViaRelay(sessionEnsureArgv(slug)"));
});

// #6705 — 늘린 세션의 차감 속도를 보이려고 1배의 기준 메모리를 묻는다. 표시용이라 못 물어도 던지지 않는다.
test("1배의 기준은 계정 서버가 준 값만 믿는다 — 크레딧을 쓰지 않는 곳과 옛 계정 서버에서는 말하지 않는다", () => {
  assert.equal(creditBaseOf({ plan: { session_base_mem_mb: 2560 } }), 2560);
  for (const raw of [null, {}, { plan: null }, { plan: {} }, { plan: { session_base_mem_mb: 0 } }, { plan: { session_base_mem_mb: "2560" } }, { plan: { session_base_mem_mb: NaN } }]) assert.equal(creditBaseOf(raw), null, JSON.stringify(raw));
});

test("1배의 기준은 워크스페이스마다 기억하고, 못 물은 답은 짧게만 기억한다", async () => {
  const s = { now: 1_000, slug: "a" as string | null, asked: [] as string[] }, answers: unknown[] = [{ plan: { session_base_mem_mb: 2560 } }, { plan: null }, new Error("ECONNREFUSED"), { plan: { session_base_mem_mb: 4096 } }];
  const base = createCreditBase({ target: async () => (s.slug ? { base: "http://cp", secret: "x", slug: s.slug } : null), now: () => s.now,
    ask: async (t) => { s.asked.push(t.slug); const a = answers.shift(); if (a instanceof Error) throw a; return a; } });
  assert.equal(await base(), 2560); s.now += CREDIT_BASE_TTL_MS - 1; assert.equal(await base(), 2560); assert.deepEqual(s.asked, ["a"]);
  s.slug = "b"; assert.equal(await base(), null); assert.equal(await base(), null); assert.deepEqual(s.asked, ["a", "b"], "크레딧을 쓰지 않는다는 답도 기억한다");
  s.slug = "a"; s.now += 1; assert.equal(await base(), null, "못 물으면 모른다"); s.now += PLAN_OPEN_TTL_MS; assert.equal(await base(), 4096, "곧 다시 묻는다");
  s.slug = null; assert.equal(await base(), null); assert.equal(s.asked.length, 4, "셀프호스트는 묻지 않는다");
});
