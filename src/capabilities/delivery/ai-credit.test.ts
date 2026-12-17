import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  AI_GATE_NONE_TTL_MS, AI_GATE_TTL_MS, AI_REPORT_DAYS, AI_USAGE_PATH, aiGateOf, createAiCredit,
} from "./ai-credit.js";
import type { TenantContext } from "../../org/tenant-context.js";

// #6493 사양(엣지 표 K8~K15 · K20~K22): 계정 서버가 «막음» 이라 하면 라이블리 AI 를 막는다 · 못 물으면 연다 · 셀프호스트는 묻지도 보내지도 않는다 ·
//  답은 짧게 기억하고(열림 · 막힘 15초, 집행 안 함 60초) 동시 물음은 하나로 · 보고의 답이 기억을 바로 고친다 · 워크스페이스끼리 섞이지 않는다 ·
//  보고는 잇단 크레딧을 한 번으로 묶고, 보낼 날이 없으면 보내지 않는다.

const PLAN = "/api/tenant/plan";
const BLOCK = { plan: { block_ai: true, ai_message: "AI 크레딧을 다 썼습니다", block_compute: false } };
const OPEN = { plan: { block_ai: false, ai_message: null, block_compute: false } };
const A: TenantContext = { id: "00000000-0000-4000-8000-00000000000a", slug: "acme-1" };
const B: TenantContext = { id: "00000000-0000-4000-8000-00000000000b", slug: "beta-2" };

/** 가짜 의존 — 무엇을 어디로 보냈나(경로 · 슬러그 · 본문)와 미뤄 둔 일을 적는다. */
function rig(o: { answers?: Array<unknown | Error>; days?: Array<{ date: string; credits: number }>; selfHosted?: boolean } = {}) {
  const s = {
    now: 1_000, tenant: A as TenantContext | null, ran: [] as Array<{ path: string; slug: string; body: unknown }>,
    timers: [] as Array<{ fn: () => void; ms: number }>, inTenant: [] as string[], daysAsked: 0,
  };
  const answers = o.answers ?? [];
  const credit = createAiCredit({
    tenant: () => s.tenant,
    inTenant: async (t, fn) => { s.inTenant.push(t.slug); const prev = s.tenant; s.tenant = t; try { return await fn(); } finally { s.tenant = prev; } },
    target: async () => (o.selfHosted || !s.tenant ? null : { base: "http://cp", secret: "x", slug: s.tenant.slug }),
    post: async (t, path, body) => {
      s.ran.push({ path, slug: t.slug, body });
      const a = answers.shift();
      if (a instanceof Error) throw a;
      return a;
    },
    days: async () => { s.daysAsked++; return o.days ?? [{ date: "2026-12-17", credits: 3 }]; },
    now: () => s.now,
    schedule: (fn, ms) => { s.timers.push({ fn, ms }); },
  });
  /** 미뤄 둔 일을 모두 돌리고 그 안의 비동기가 끝나길 기다린다. */
  const flush = async () => { const ts = s.timers.splice(0); for (const t of ts) t.fn(); for (let k = 0; k < 20; k++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); };
  return { s, credit, flush };
}

test("K9 계정 서버가 막으라면 막고 그 문장을 싣는다 · 물음은 이 워크스페이스로", async () => {
  const { s, credit } = rig({ answers: [BLOCK] });
  assert.deepEqual(await credit.check(), { blocked: true, message: "AI 크레딧을 다 썼습니다" });
  assert.deepEqual(s.ran.map((r) => [r.path, r.slug]), [[PLAN, "acme-1"]]);
});

test("K10 한도를 걸지 않는 워크스페이스(plan:null)는 연다 — 60초 기억한다", async () => {
  const { s, credit } = rig({ answers: [{ plan: null }, BLOCK] });
  assert.equal((await credit.check()).blocked, false);
  s.now += AI_GATE_NONE_TTL_MS - 1;
  assert.equal((await credit.check()).blocked, false);
  assert.equal(s.ran.length, 1);
  s.now += 1;
  assert.equal((await credit.check()).blocked, true, "기억이 끝나면 다시 묻는다");
});

test("K11 못 물으면 연다(던짐 · 404 · 모양 모름) — 그리고 잠깐 기억해 회상마다 기다리지 않는다", async () => {
  const { s, credit } = rig({ answers: [new Error("시간 초과"), BLOCK] });
  assert.equal((await credit.check()).blocked, false);
  assert.equal((await credit.check()).blocked, false);
  assert.equal(s.ran.length, 1, "실패한 뒤 곧바로 다시 묻지 않는다");
  s.now += AI_GATE_TTL_MS;
  assert.equal((await credit.check()).blocked, true);
  const nf = rig({ answers: [Object.assign(new Error("404"), { status: 404 })] });
  assert.equal((await nf.credit.check()).blocked, false);
  for (const weird of [undefined, "x", { plan: "x" }, { plan: { block_ai: "true" } }]) {
    assert.equal((await rig({ answers: [weird] }).credit.check()).blocked, false, JSON.stringify(weird));
  }
});

test("K12 막힌 답 · 열린 답 모두 15초만 기억한다 — 플랜을 올리면 곧 풀린다", async () => {
  const { s, credit } = rig({ answers: [BLOCK, OPEN] });
  assert.equal((await credit.check()).blocked, true);
  s.now += AI_GATE_TTL_MS - 1;
  assert.equal((await credit.check()).blocked, true);
  assert.equal(s.ran.length, 1);
  s.now += 1;
  assert.equal((await credit.check()).blocked, false);
  assert.equal(s.ran.length, 2);
});

test("K13 같은 워크스페이스의 동시 물음은 계정 서버를 한 번만 부른다", async () => {
  const { s, credit } = rig({ answers: [BLOCK] });
  const rs = await Promise.all([credit.check(), credit.check(), credit.check()]);
  assert.deepEqual(rs.map((r) => r.blocked), [true, true, true]);
  assert.equal(s.ran.length, 1);
});

test("K15 워크스페이스마다 따로 기억한다 — A 가 막혀도 B 는 열린다", async () => {
  const { s, credit } = rig({ answers: [BLOCK, OPEN] });
  assert.equal((await credit.check()).blocked, true);
  s.tenant = B;
  assert.equal((await credit.check()).blocked, false);
  assert.deepEqual(s.ran.map((r) => r.slug), ["acme-1", "beta-2"]);
});

test("K8 · K20 셀프호스트(계정 서버 없음) · 테넌트 문맥 없음 — 묻지도 보내지도 않고 연다", async () => {
  const self = rig({ selfHosted: true });
  assert.equal((await self.credit.check()).blocked, false);
  self.credit.note();
  await self.flush();
  assert.equal(self.s.ran.length, 0);
  const none = rig();
  none.s.tenant = null;
  assert.equal((await none.credit.check()).blocked, false);
  none.credit.note();
  assert.equal(none.s.timers.length, 0, "문맥이 없으면 보고를 걸지 않는다");
  assert.equal(none.s.ran.length, 0);
});

test("K21 잇단 크레딧은 한 보고로 — 그 워크스페이스 문맥에서 합계를 읽어 보낸다", async () => {
  const { s, credit, flush } = rig({ answers: [OPEN], days: [{ date: "2026-12-16", credits: 4 }, { date: "2026-12-17", credits: 9 }] });
  credit.note(); credit.note(); credit.note();
  assert.equal(s.timers.length, 1);
  s.tenant = B;   // 보고가 돌 때의 문맥이 아니라 크레딧을 쓴 워크스페이스로 간다
  await flush();
  assert.deepEqual(s.inTenant, ["acme-1"]);
  assert.deepEqual(s.ran, [{ path: AI_USAGE_PATH, slug: "acme-1", body: { days: [{ date: "2026-12-16", credits: 4 }, { date: "2026-12-17", credits: 9 }] } }]);
  //  보낸 뒤에 쓴 크레딧은 다음 보고로 간다.
  s.tenant = A;
  credit.note();
  assert.equal(s.timers.length, 1);
});

test("K14 보고의 답이 막힘이면 다음 판정이 계정 서버를 다시 묻지 않고 막는다", async () => {
  const { s, credit, flush } = rig({ answers: [OPEN, BLOCK] });
  assert.equal((await credit.check()).blocked, false);
  credit.note();
  await flush();
  assert.equal((await credit.check()).blocked, true);
  assert.deepEqual(s.ran.map((r) => r.path), [PLAN, AI_USAGE_PATH]);
});

test("K22 보낼 날이 없거나 0 뿐이면 보내지 않는다 · 많아도 최근 날만 싣는다", async () => {
  const empty = rig({ days: [] });
  empty.credit.note();
  await empty.flush();
  assert.equal(empty.s.daysAsked, 1);
  assert.equal(empty.s.ran.length, 0);
  const zero = rig({ days: [{ date: "2026-12-17", credits: 0 }] });
  zero.credit.note();
  await zero.flush();
  assert.equal(zero.s.ran.length, 0);
  const many = rig({ answers: [OPEN], days: Array.from({ length: AI_REPORT_DAYS + 3 }, (_, k) => ({ date: `2026-12-${String(k + 1).padStart(2, "0")}`, credits: 1 })) });
  many.credit.note();
  await many.flush();
  const sent = (many.s.ran[0]!.body as { days: Array<{ date: string }> }).days;
  assert.equal(sent.length, AI_REPORT_DAYS);
  assert.equal(sent.at(-1)!.date, `2026-12-${String(AI_REPORT_DAYS + 3).padStart(2, "0")}`);
});

test("보고가 실패해도 던지지 않고 다음 크레딧이 다시 보고를 건다", async () => {
  const { s, credit, flush } = rig({ answers: [new Error("연결 실패"), OPEN] });
  credit.note();
  await flush();
  credit.note();
  assert.equal(s.timers.length, 1);
  await flush();
  assert.equal(s.ran.length, 2);
});

test("계정 서버 답 읽기(순수)", () => {
  assert.deepEqual(aiGateOf({ plan: null }), { blocked: false, message: null, none: true });
  assert.deepEqual(aiGateOf(BLOCK), { blocked: true, message: "AI 크레딧을 다 썼습니다", none: false });
  assert.equal(aiGateOf({ plan: { block_ai: true } }).message, "이번 주 AI 크레딧을 다 썼습니다.", "문장이 빠져도 막는다");
  assert.equal(aiGateOf({ plan: { block_compute: true } }).blocked, false, "컴퓨팅 소진이 AI 를 막으면 안 된다");
});

test("배선 — 회상 입구가 미리 묻고, 우리 키 해소와 회상 기록이 같은 장치를 쓴다", () => {
  const src = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
  assert.match(src("../recall.js"), /liveAiCredit\.check\(\)/);
  const pk = src("../../v6/recall-v2-platform-key.js");
  assert.match(pk, /aiAllowed:/);
  assert.match(pk, /liveAiCredit\.check\(\)\)\.blocked/);
  assert.match(src("../../v6/recall-v2.js"), /liveAiCredit\.note\(\)/);
});

test("K14+ 보고의 답이 그 전에 떠난 물음의 옛 답에 덮이지 않는다", async () => {
  //  물음(열림)이 늦게 돌아오는 사이 보고가 «막힘» 을 받았다 — 늦은 열림이 막힘을 15초 동안 덮으면 안 된다.
  let release: (v: unknown) => void = () => {};
  const slow = new Promise((r) => { release = r; });
  const posts: string[] = [];
  const timers: Array<() => void> = [];
  const credit = createAiCredit({
    tenant: () => A, inTenant: async (_t, fn) => fn(),
    target: async () => ({ base: "http://cp", secret: "x", slug: A.slug }),
    post: async (_t, path) => { posts.push(path); return path === PLAN ? slow : BLOCK; },
    days: async () => [{ date: "2026-12-17", credits: 200 }],
    now: () => 1_000, schedule: (fn) => { timers.push(fn); },
  });
  const asked = credit.check();                    // 물음이 떠난다(아직 답 없음)
  credit.note();
  timers.splice(0).forEach((fn) => fn());          // 보고가 «막힘» 을 받는다
  for (let k = 0; k < 20; k++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
  release(OPEN);                                   // 늦은 물음이 «열림» 으로 돌아온다
  assert.equal((await asked).blocked, true, "늦게 돌아온 물음도 더 새 답(막힘)을 돌려준다");
  assert.equal((await credit.check()).blocked, true, "기억도 막힘 그대로다");
  assert.deepEqual(posts, [PLAN, AI_USAGE_PATH]);
});
