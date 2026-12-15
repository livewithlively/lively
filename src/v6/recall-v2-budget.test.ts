// 자동 소환 결정모델 예산(#6183 · 2026-12-15) — 사양: spec-openrouter-budget.md 게이트웨이 엣지 표 G1~G25.
//  판정은 순수 함수로 보고(judgeDecisionBudget), OpenRouter 읽기는 가짜 fetch 의 «어느 주소를 어떤 키로 불렀나» 로 본다.
import test from "node:test";
import assert from "node:assert/strict";
import {
  BUDGET_CACHE_MS, type DecisionBudgetRaw, burnPerDay, daysToReset, fetchDecisionBudget, judgeDecisionBudget, keyLabel, liveDecisionBudget, resetDecisionBudgetCache,
} from "./recall-v2-budget.js";

const DEC = (day: number, hour = 0) => Date.UTC(2026, 11, day, hour);   // 2026년 12월(31일) — 1일 0시 = 지난 날 0
const MID = DEC(16);                                                   // 15일 지남

/** 키 상태 + 잔액 — 빠진 칸은 기본값(넉넉함). */
function raw(o: { balance?: number | null; limit?: number | null; rem?: number | null; reset?: string | null; monthly?: number | null; weekly?: number | null; daily?: number | null; keyError?: string; keyStatus?: number | null; balanceError?: string } = {}): DecisionBudgetRaw {
  const keyOk = o.keyError === undefined;
  return {
    checked_at: new Date(MID).toISOString(),
    key: keyOk ? {
      label: "lively-recall-decision (prod)", usage: 1, usage_daily: o.daily ?? null, usage_weekly: o.weekly ?? null,
      usage_monthly: o.monthly === undefined ? 0.5 : o.monthly,
      limit: o.limit === undefined ? 20 : o.limit, limit_remaining: o.rem === undefined ? 19.5 : o.rem, limit_reset: o.reset === undefined ? "monthly" : o.reset,
    } : null,
    key_error: keyOk ? null : o.keyError!, key_status: keyOk ? null : (o.keyStatus ?? null),
    balance: o.balance === undefined ? 10 : o.balance, balance_error: o.balance === null ? (o.balanceError ?? "HTTP 403") : null,
    balance_source: "key",
  };
}
const whats = (b: ReturnType<typeof judgeDecisionBudget>) => b.reasons.map((r) => `${r.what}:${r.level}`).sort();

test("G1 넉넉하면 ok · 이달 사용 ÷ 지난 날로 하루 양을 낸다", () => {
  const b = judgeDecisionBudget(raw(), MID);
  assert.equal(b.level, "ok");
  assert.deepEqual(b.reasons, []);
  assert.equal(b.burn_per_day, Math.round((0.5 / 15) * 1e4) / 1e4);
  assert.equal(b.balance, 10);
  assert.equal(b.limit_remaining, 19.5);
});

test("G2 잔액 4.99 → low(잔액)", () => {
  const b = judgeDecisionBudget(raw({ balance: 4.99 }), MID);
  assert.equal(b.level, "low");
  assert.deepEqual(whats(b), ["balance:low"]);
});

test("G3 잔액 정확히 5.00 은 ok — 5 미만만 low", () => {
  assert.equal(judgeDecisionBudget(raw({ balance: 5 }), MID).level, "ok");
});

test("G4 잔액 8 · 하루 1.2 → 6.7일 → low(날수)", () => {
  const b = judgeDecisionBudget(raw({ balance: 8, monthly: 18 }), MID);   // 18 ÷ 15일 = 1.2
  assert.equal(b.level, "low");
  assert.equal(b.days_left_balance, 6.7);
  assert.deepEqual(whats(b), ["balance:low"]);
});

test("G5 잔액 7 · 하루 정확히 1.0 → 7.0일 은 ok — 7일 미만만 low", () => {
  const b = judgeDecisionBudget(raw({ balance: 7, monthly: 15, rem: 19.5 }), MID);   // 15 ÷ 15일 = 1.0
  assert.equal(b.days_left_balance, 7);
  assert.deepEqual(whats(b).filter((x) => x.startsWith("balance")), []);
});

test("G6 잔액 정확히 1.00 → empty — 1 이하", () => {
  const b = judgeDecisionBudget(raw({ balance: 1 }), MID);
  assert.equal(b.level, "empty");
  assert.deepEqual(whats(b), ["balance:empty"]);
});

test("G7 잔액 1.01 → low (empty 아님)", () => {
  const b = judgeDecisionBudget(raw({ balance: 1.01 }), MID);
  assert.equal(b.level, "low");
  assert.deepEqual(whats(b), ["balance:low"]);
});

test("G8 한도 20 · 남은 4.99 → low(한도)", () => {
  const b = judgeDecisionBudget(raw({ rem: 4.99 }), MID);
  assert.equal(b.level, "low");
  assert.deepEqual(whats(b), ["limit:low"]);
});

test("G9 무제한 키(limit null) — 한도는 판정에서 빠진다", () => {
  const b = judgeDecisionBudget(raw({ limit: null, rem: null, monthly: 300, balance: 1000 }), MID);   // 하루 20 — 한도가 있었다면 날수로 걸렸다
  assert.equal(b.level, "ok");
  assert.equal(b.days_left_limit, null);
});

test("G10 남은 한도 정확히 1.00 → empty", () => {
  const b = judgeDecisionBudget(raw({ rem: 1 }), MID);
  assert.equal(b.level, "empty");
  assert.deepEqual(whats(b), ["limit:empty"]);
});

test("G11 월 리셋이 바닥보다 먼저 오면 날수로는 알리지 않는다", () => {
  //  12/29 0시: 지난 28일 · 이달 56 → 하루 2 · 남은 10 → 5일 · 다음 달까지 3일
  const now = DEC(29);
  const b = judgeDecisionBudget(raw({ limit: 66, rem: 10, monthly: 56, balance: 1000 }), now);
  assert.equal(b.days_left_limit, 5);
  assert.equal(b.days_to_reset, 3);
  assert.equal(b.level, "ok");
});

test("G12 월 리셋 전에 바닥나고 7일 안이면 low(한도 날수)", () => {
  //  12/22 0시: 지난 21일 · 이달 42 → 하루 2 · 남은 10 → 5일 · 다음 달까지 10일
  const now = DEC(22);
  const b = judgeDecisionBudget(raw({ limit: 52, rem: 10, monthly: 42, balance: 1000 }), now);
  assert.equal(b.days_to_reset, 10);
  assert.equal(b.level, "low");
  assert.deepEqual(whats(b), ["limit:low"]);
});

test("G13 리셋 없는 한도 — 7일 안이면 low", () => {
  const b = judgeDecisionBudget(raw({ limit: 52, rem: 10, monthly: 30, reset: null, balance: 1000 }), MID);   // 하루 2 → 5일
  assert.equal(b.days_to_reset, null);
  assert.equal(b.level, "low");
});

test("G14 잔액을 못 읽으면(403) 잔액은 빠지고 blind 에 balance 가 실린다 — ok 가 «못 봤다» 를 숨기지 않는다", () => {
  const b = judgeDecisionBudget(raw({ balance: null, balanceError: "HTTP 403" }), MID);
  assert.equal(b.level, "ok");
  assert.equal(b.balance, null);
  assert.deepEqual(b.blind, ["balance"]);
  assert.ok(b.notes.some((n) => n.includes("잔액") && n.includes("HTTP 403") && n.includes("관리 키")), JSON.stringify(b.notes));
});

test("다 읽었으면 blind 는 비어 있다 · 키 401 은 blind 가 아니라 «거절»", () => {
  assert.deepEqual(judgeDecisionBudget(raw(), MID).blind, []);
  assert.deepEqual(judgeDecisionBudget(raw({ keyError: "HTTP 401", keyStatus: 401, balance: 5 }), MID).blind, []);
  assert.deepEqual(judgeDecisionBudget(raw({ keyError: "시간 초과", keyStatus: null, balance: null }), MID).blind, ["balance", "key"]);
});

test("G15 키 상태 401 → empty(키 거절)", () => {
  const b = judgeDecisionBudget(raw({ keyError: "HTTP 401", keyStatus: 401, balance: null }), MID);
  assert.equal(b.level, "empty");
  assert.deepEqual(whats(b), ["key:empty"]);
});

test("G16 키 상태 시간 초과 · 잔액도 없음 → unknown", () => {
  const b = judgeDecisionBudget(raw({ keyError: "시간 초과", keyStatus: null, balance: null }), MID);
  assert.equal(b.level, "unknown");
  assert.deepEqual(b.reasons, []);
});

test("G17 키 상태는 못 읽어도 잔액이 바닥이면 empty", () => {
  const b = judgeDecisionBudget(raw({ keyError: "시간 초과", keyStatus: null, balance: 0.5 }), MID);
  assert.equal(b.level, "empty");
  assert.deepEqual(whats(b), ["balance:empty"]);
});

test("G18 이달 사용 0 — 하루 양 0 · 날수 없음 · 절대 문턱만 본다", () => {
  const ok = judgeDecisionBudget(raw({ monthly: 0, balance: 6 }), MID);
  assert.equal(ok.burn_per_day, 0);
  assert.equal(ok.days_left_balance, null);
  assert.equal(ok.level, "ok");
  assert.equal(judgeDecisionBudget(raw({ monthly: 0, balance: 4 }), MID).level, "low");
});

test("G19 달 첫날(0.3일 지남) — 나누는 날수는 최소 1일", () => {
  const b = judgeDecisionBudget(raw({ monthly: 0.6 }), Date.UTC(2026, 11, 1, 7, 12));
  assert.equal(b.burn_per_day, 0.6);
});

test("G20 잔액 low + 한도 empty → empty · 사유 둘 다", () => {
  const b = judgeDecisionBudget(raw({ balance: 3, rem: 0.4 }), MID);
  assert.equal(b.level, "empty");
  assert.deepEqual(whats(b), ["balance:low", "limit:empty"]);
});

test("G23 키 상태에 칸이 빠져도 죽지 않는다 — 하루 양은 null", () => {
  const r = raw({ monthly: null });
  const b = judgeDecisionBudget(r, MID);
  assert.equal(b.burn_per_day, null);
  assert.equal(b.days_left_balance, null);
  assert.equal(b.level, "ok");
});

test("하루 양 — 달 중간에 만든 키는 이번 주 평균이 정한다(2026-12-15 실측 재현: 이달 평균 $0.047 · 실제 약 $0.5)", () => {
  const now = Date.UTC(2026, 11, 15, 8, 25);   // 화요일 — 이번 주 1.35일 · 이달 14.35일
  const b = judgeDecisionBudget(raw({ monthly: 0.6785, weekly: 0.6785, daily: 0.2693, balance: 10.029 }), now);
  assert.equal(b.burn_per_day, Math.round((0.6785 / ((now - Date.UTC(2026, 11, 14)) / 86_400_000)) * 1e4) / 1e4);
  assert.ok(b.burn_per_day! > 0.45 && b.burn_per_day! < 0.55, String(b.burn_per_day));
  assert.ok(b.days_left_balance! > 19 && b.days_left_balance! < 21, String(b.days_left_balance));
});

test("하루 양 — 오늘 쓴 양이 가장 크면 그것(늘려 잡지 않는다)", () => {
  assert.equal(burnPerDay({ usage_monthly: 3, usage_weekly: null, usage_daily: 0.9 }, MID), 0.9);   // 이달 평균 0.2
});

test("하루 양 — 주 첫날 이른 시각이면 나누는 날수는 최소 1일", () => {
  const mon6 = Date.UTC(2026, 11, 21, 6);   // 월요일 6시 — 이번 주 0.25일
  assert.equal(burnPerDay({ usage_monthly: 2, usage_weekly: 0.3, usage_daily: 0.3 }, mon6), 0.3);
  assert.equal(burnPerDay({ usage_monthly: null, usage_weekly: null, usage_daily: null }, mon6), null);
  assert.equal(burnPerDay(null, mon6), null);
});

test("키 이름 — 가린 키는 끝자리만(«…b3e») · 사람이 붙인 이름은 그대로 · 끝자리가 없는 키 모양은 버린다", () => {
  assert.equal(keyLabel("sk-or-v1-f47...b3e"), "…b3e");
  assert.equal(keyLabel("lively-recall-decision (prod)"), "lively-recall-decision (prod)");
  assert.equal(keyLabel("sk-or-v1-abcdef0123"), null);
  assert.equal(keyLabel(""), null);
  assert.equal(keyLabel(null), null);
});

test("판정 입력이 없으면 unknown", () => {
  assert.equal(judgeDecisionBudget(null, MID).level, "unknown");
});

test("리셋까지 남은 날 — daily · weekly(월요일) · monthly · 없음", () => {
  const tue = Date.UTC(2026, 11, 15, 12);   // 2026-12-15 화요일 12시 UTC
  assert.equal(daysToReset("daily", tue), 0.5);
  assert.equal(daysToReset("weekly", tue), 5.5);           // 다음 월요일 12/21 0시
  assert.equal(daysToReset("monthly", tue), 16.5);         // 1/1 0시
  assert.equal(daysToReset(null, tue), null);
  assert.equal(daysToReset("weekly", Date.UTC(2026, 11, 21)), 7);   // 월요일 0시 → 다음 월요일
});

// ── OpenRouter 읽기(가짜 fetch — 어디를 어떤 키로 불렀나) ─────────────────────────
type Call = { url: string; auth: string | null };
function fakeFetch(routes: Record<string, { status?: number; body?: unknown; throwName?: string; delayMs?: number }>) {
  const calls: Call[] = [];
  const f = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    calls.push({ url: u, auth: new Headers(init?.headers).get("authorization") });
    const hit = Object.entries(routes).find(([k]) => u.endsWith(k))?.[1];
    if (!hit) return new Response("no", { status: 404 });
    if (hit.delayMs) await new Promise((r) => setTimeout(r, hit.delayMs));
    if (hit.throwName) { const e = new Error("boom secret-should-not-leak"); e.name = hit.throwName; throw e; }
    return new Response(JSON.stringify(hit.body ?? {}), { status: hit.status ?? 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { f, calls };
}
//  label 은 실측(2026-12-15)대로 이름이 아니라 가린 키다.
const KEY_BODY = { data: { label: "sk-or-v1-f47...b3e", usage: 2.5, usage_daily: 0.4, usage_weekly: 0.9, usage_monthly: 1.5, limit: 20, limit_remaining: 18.5, limit_reset: "monthly" } };
const CREDITS_BODY = { data: { total_credits: 115, total_usage: 104.78 } };
//  가짜 키 — 조각으로 이어 만든다(키 모양 리터럴을 남기면 시크릿 스캔이 잡는다).
const SECRET = ["or", "test", "decision", "key", "TESTSECRET", "0123"].join("-");

test("G21 키 상태와 잔액을 결정모델 키로 함께 읽는다(배선) · 잔액 = 산 것 − 쓴 것", async () => {
  const { f, calls } = fakeFetch({ "/v1/key": { body: KEY_BODY }, "/v1/credits": { body: CREDITS_BODY } });
  const r = await fetchDecisionBudget(SECRET, { fetchImpl: f, env: {} as NodeJS.ProcessEnv, nowMs: MID });
  assert.deepEqual(calls.map((c) => c.url).sort(), ["https://openrouter.ai/api/v1/credits", "https://openrouter.ai/api/v1/key"]);
  assert.ok(calls.every((c) => c.auth === `Bearer ${SECRET}`));
  assert.equal(r.key?.usage_monthly, 1.5);
  assert.equal(r.key?.usage_weekly, 0.9);
  assert.equal(r.key?.limit_remaining, 18.5);
  assert.equal(r.key?.label, "…b3e", "가린 키는 끝자리만");
  assert.equal(Math.round(r.balance! * 100) / 100, 10.22);
  assert.equal(r.key_error, null);
});

test("관리 키가 있으면 잔액만 그 키로 · 키 상태는 결정모델 키로 읽는다(배선)", async () => {
  const MGMT = "or-test-mgmt-key-SECRET-9876";
  const { f, calls } = fakeFetch({ "/v1/key": { body: KEY_BODY }, "/v1/credits": { body: CREDITS_BODY } });
  const r = await fetchDecisionBudget(SECRET, { mgmtKey: MGMT, fetchImpl: f, env: {} as NodeJS.ProcessEnv, nowMs: MID });
  const by = Object.fromEntries(calls.map((c) => [c.url.replace(/^.*\/v1\//, ""), c.auth]));
  assert.deepEqual(by, { key: `Bearer ${SECRET}`, credits: `Bearer ${MGMT}` });
  assert.equal(r.balance_source, "management");
  const out = JSON.stringify({ r, j: judgeDecisionBudget(r, MID) });
  assert.ok(!out.includes(MGMT) && !out.includes(SECRET), out);
});

test("관리 키가 빈 값이면 없는 것과 같다 — 결정모델 키로 잔액을 시도한다", async () => {
  const { f, calls } = fakeFetch({ "/v1/key": { body: KEY_BODY }, "/v1/credits": { status: 403 } });
  const r = await fetchDecisionBudget(SECRET, { mgmtKey: "  ", fetchImpl: f, env: {} as NodeJS.ProcessEnv });
  assert.ok(calls.every((c) => c.auth === `Bearer ${SECRET}`));
  assert.equal(r.balance_source, "key");
  assert.equal(r.balance_error, "HTTP 403");
});

test("LIVELY_OPENROUTER_BASE_URL 이 있으면 그 아래로 부른다", async () => {
  const { f, calls } = fakeFetch({ "/v1/key": { body: KEY_BODY }, "/v1/credits": { body: CREDITS_BODY } });
  await fetchDecisionBudget(SECRET, { fetchImpl: f, env: { LIVELY_OPENROUTER_BASE_URL: "http://relay.test/api/" } as NodeJS.ProcessEnv });
  assert.ok(calls.every((c) => c.url.startsWith("http://relay.test/api/v1/")), JSON.stringify(calls));
});

test("G14/G15 읽기 — 잔액 403 · 키 401 · 시간 초과를 오류 문장으로 남긴다", async () => {
  const a = await fetchDecisionBudget(SECRET, { fetchImpl: fakeFetch({ "/v1/key": { body: KEY_BODY }, "/v1/credits": { status: 403, body: { error: "x" } } }).f, env: {} as NodeJS.ProcessEnv });
  assert.equal(a.balance, null);
  assert.equal(a.balance_error, "HTTP 403");
  const b = await fetchDecisionBudget(SECRET, { fetchImpl: fakeFetch({ "/v1/key": { status: 401 }, "/v1/credits": { status: 401 } }).f, env: {} as NodeJS.ProcessEnv });
  assert.equal(b.key, null);
  assert.equal(b.key_status, 401);
  const c = await fetchDecisionBudget(SECRET, { fetchImpl: fakeFetch({ "/v1/key": { throwName: "TimeoutError" }, "/v1/credits": { throwName: "TypeError" } }).f, env: {} as NodeJS.ProcessEnv });
  assert.equal(c.key_error, "시간 초과");
  assert.equal(c.key_status, null);
  assert.equal(c.balance_error, "연결 실패");
});

test("G24 어떤 결과에도 키 값이 실리지 않는다", async () => {
  for (const routes of [
    { "/v1/key": { body: KEY_BODY }, "/v1/credits": { body: CREDITS_BODY } },
    { "/v1/key": { status: 401 }, "/v1/credits": { status: 403 } },
    { "/v1/key": { throwName: "TimeoutError" }, "/v1/credits": { throwName: "TypeError" } },
  ]) {
    const r = await fetchDecisionBudget(SECRET, { fetchImpl: fakeFetch(routes).f, env: {} as NodeJS.ProcessEnv, nowMs: MID });
    const out = JSON.stringify({ r, j: judgeDecisionBudget(r, MID) });
    assert.ok(!out.includes(SECRET) && !out.includes("TESTSECRET") && !out.includes("should-not-leak") && !out.includes("sk-or"), out);
  }
});

test("G22 결정모델 키가 없으면 none · OpenRouter 를 부르지 않는다 · blind 는 비어 있다(볼 것이 없다)", async () => {
  resetDecisionBudgetCache();
  const { f, calls } = fakeFetch({});
  const b = await liveDecisionBudget({ resolveKey: async () => null, resolveMgmtKey: async () => null, fetchImpl: f, nowMs: MID });
  assert.equal(b.level, "none");
  assert.deepEqual(b.blind, []);
  assert.equal(calls.length, 0);
});

test("살아 있는 읽기 — 관리 키를 찾아 잔액에 쓴다(배선)", async () => {
  resetDecisionBudgetCache();
  const { f, calls } = fakeFetch({ "/v1/key": { body: KEY_BODY }, "/v1/credits": { body: CREDITS_BODY } });
  let mgmtReads = 0;
  const b = await liveDecisionBudget({
    resolveKey: async () => ({ key: SECRET, source: "workspace" }), resolveMgmtKey: async () => { mgmtReads++; return "or-test-mgmt-key"; }, fetchImpl: f, nowMs: MID,
  });
  assert.equal(mgmtReads, 1);
  assert.equal(b.balance_source, "management");
  assert.ok(calls.some((c) => c.url.endsWith("/v1/credits") && c.auth === "Bearer or-test-mgmt-key"));
  assert.deepEqual(b.blind, []);
});

test("동시에 온 읽기는 OpenRouter 를 한 번만 부른다", async () => {
  resetDecisionBudgetCache();
  const { f, calls } = fakeFetch({ "/v1/key": { body: KEY_BODY, delayMs: 30 }, "/v1/credits": { body: CREDITS_BODY, delayMs: 30 } });
  const d = { resolveKey: async () => ({ key: SECRET, source: "workspace" as const }), resolveMgmtKey: async () => null, fetchImpl: f, nowMs: MID };
  const [a, b2, c] = await Promise.all([liveDecisionBudget(d), liveDecisionBudget(d), liveDecisionBudget({ ...d, fresh: true })]);
  assert.equal(calls.length, 2, JSON.stringify(calls));
  assert.equal(a.level, "ok");
  assert.equal(b2, a);
  assert.equal(c, a);
});

test("maxWaitMs — 늦으면 기다리지 않고 «확인 중»(unknown)을 주고, 읽기는 뒤에서 마저 해 다음 호출이 받는다", async () => {
  resetDecisionBudgetCache();
  const { f, calls } = fakeFetch({ "/v1/key": { body: KEY_BODY, delayMs: 120 }, "/v1/credits": { body: CREDITS_BODY, delayMs: 120 } });
  const d = { resolveKey: async () => ({ key: SECRET, source: "workspace" as const }), resolveMgmtKey: async () => null, fetchImpl: f, nowMs: MID };
  const t0 = Date.now();
  const quick = await liveDecisionBudget({ ...d, maxWaitMs: 20 });
  assert.ok(Date.now() - t0 < 100, "기다리지 않았다");
  assert.equal(quick.level, "unknown");
  assert.ok(quick.notes.some((n) => n.includes("확인 중")), JSON.stringify(quick.notes));
  await new Promise((r) => setTimeout(r, 200));
  const later = await liveDecisionBudget({ ...d, maxWaitMs: 20 });
  assert.equal(later.level, "ok", "뒤에서 마친 읽기를 받는다");
  assert.equal(calls.length, 2, "다시 부르지 않았다");
});

test("maxWaitMs — 기억이 낡았으면 새로 읽는 동안 낡은 판정을 준다", async () => {
  resetDecisionBudgetCache();
  const slow = fakeFetch({ "/v1/key": { body: KEY_BODY, delayMs: 120 }, "/v1/credits": { body: CREDITS_BODY, delayMs: 120 } });
  const d = { resolveKey: async () => ({ key: SECRET, source: "workspace" as const }), resolveMgmtKey: async () => null };
  const first = await liveDecisionBudget({ ...d, fetchImpl: fakeFetch({ "/v1/key": { body: KEY_BODY }, "/v1/credits": { body: { data: { total_credits: 10, total_usage: 6 } } } }).f, nowMs: MID });
  assert.equal(first.balance, 4);
  const stale = await liveDecisionBudget({ ...d, fetchImpl: slow.f, nowMs: MID + BUDGET_CACHE_MS + 1, maxWaitMs: 20 });
  assert.equal(stale, first, "낡은 판정을 준다");
});

test("«우리 키» 를 빌려 쓰는 곳은 none · 숫자를 보이지 않고 OpenRouter 를 부르지 않는다", async () => {
  resetDecisionBudgetCache();
  const { f, calls } = fakeFetch({ "/v1/key": { body: KEY_BODY }, "/v1/credits": { body: CREDITS_BODY } });
  const b = await liveDecisionBudget({ resolveKey: async () => ({ key: SECRET, source: "platform" }), resolveMgmtKey: async () => "or-test-mgmt-key", fetchImpl: f, nowMs: MID });
  assert.equal(b.level, "none");
  assert.equal(b.key_source, "platform");
  assert.equal(b.balance, null);
  assert.equal(calls.length, 0);
});

test("G25 10분 안에 다시 부르면 기억한 것을 주고 · fresh 면 다시 읽는다", async () => {
  resetDecisionBudgetCache();
  const { f, calls } = fakeFetch({ "/v1/key": { body: KEY_BODY }, "/v1/credits": { body: CREDITS_BODY } });
  const resolveKey = async () => ({ key: SECRET, source: "workspace" as const });
  const resolveMgmtKey = async () => null;
  const a = await liveDecisionBudget({ resolveKey, resolveMgmtKey, fetchImpl: f, nowMs: MID });
  assert.equal(a.level, "ok");
  assert.equal(a.key_source, "workspace");
  assert.equal(calls.length, 2);
  await liveDecisionBudget({ resolveKey, resolveMgmtKey, fetchImpl: f, nowMs: MID + BUDGET_CACHE_MS - 1 });
  assert.equal(calls.length, 2, "10분 안 — 다시 안 부른다");
  await liveDecisionBudget({ resolveKey, resolveMgmtKey, fetchImpl: f, nowMs: MID + 1000, fresh: true });
  assert.equal(calls.length, 4, "fresh — 다시 부른다");
  await liveDecisionBudget({ resolveKey, resolveMgmtKey, fetchImpl: f, nowMs: MID + 1000 + BUDGET_CACHE_MS });
  assert.equal(calls.length, 6, "10분 지나면 다시 부른다");
});
