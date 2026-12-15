#!/usr/bin/env node
// 코덱스 구독 사용량(5시간·7일) — 대화 기록 꼬리 파서와 보고 한 번(#6302) 사양테스트.
//  실행: node kit/hooks/usage-report-codex.test.mjs   (kit/**/*.test.mjs 라 npm test 체인에 자동 포함)
//  네트워크 없음 — 보고는 가짜 fetch 를 주입해 «무엇이 어디로 몇 번 나갔나» 를 본다. 홈은 mkdtemp 샌드박스(실 ~/.lively 무접촉).
//
// 왜 이 테스트인가 — 원칙은 상태줄 쪽(usage-report.test.mjs)과 같다: «값이 없으면 모름이지 0%가 아니다».
//  코덱스는 그 값을 상태줄이 아니라 **지난 기록 파일**에서 읽으므로 새 함정이 셋 더 생긴다 — 순서가 아닌 길이로 칸을 맞추기
//  (무료 판 primary=30일), 다른 한도 칸(premium) 건너뛰기, 옛 스냅샷을 새 값처럼 보내지 않기. 픽스처는 codex-cli 0.172.0 의
//  실제 token_count 줄 모양 그대로다(usage-report.mjs «코덱스» 머리말).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, appendFileSync, rmSync, statSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codexRateLimitsFromTail, readCodexRateLimits, reportCodexUsage, sendUsage } from "./usage-report.mjs";

// ── 픽스처(0.172.0 실측 모양) ──────────────────────────────────────────────
const T0 = "2026-12-15T08:56:17.844Z";
const T0_MS = Date.parse(T0);
const R5H = 1797341512;   // epoch 초 — 실측 값
const R7D = 1797354528;
const win = (pct, minutes, resets) => ({ used_percent: pct, window_minutes: minutes, resets_at: resets });
const snap = (primary, secondary, extra = {}) => ({
  limit_id: "codex", limit_name: null, primary, secondary,
  credits: { has_credits: true, unlimited: false, balance: null },
  individual_limit: null, spend_control_reached: null, plan_type: "unknown", rate_limit_reached_type: null, ...extra,
});
const tokenCount = (rateLimits, ts = T0) => JSON.stringify({ timestamp: ts, ordinal: 7, type: "event_msg", payload: {
  type: "token_count",
  info: { total_token_usage: { input_tokens: 1200, output_tokens: 80 }, last_token_usage: { input_tokens: 12 }, model_context_window: 258400 },
  ...(rateLimits === undefined ? {} : { rate_limits: rateLimits }),
} });
const event = (type, ts = T0) => JSON.stringify({ timestamp: ts, ordinal: 8, type: "event_msg", payload: { type } });
const text = (...lines) => lines.join("\n") + "\n";
const BOTH = { five_hour: { used_percentage: 12, resets_at: R5H }, seven_day: { used_percentage: 20, resets_at: R7D } };

// ── codexRateLimitsFromTail(text, {nowMs}) — 꼬리 텍스트 → 상태줄과 같은 꼴 | null ─────────────
test("P1 token_count 한 줄(primary 300분 · secondary 10080분) → five_hour·seven_day 값 그대로(resets_at 은 epoch 초 그대로)", () => {
  assert.deepEqual(codexRateLimitsFromTail(text(tokenCount(snap(win(12, 300, R5H), win(20, 10080, R7D))))), BOTH);
});

test("P2 token_count 여러 줄 → 마지막 줄이 이긴다", () => {
  const got = codexRateLimitsFromTail(text(
    tokenCount(snap(win(3, 300, R5H), win(9, 10080, R7D))),
    event("agent_message"),
    tokenCount(snap(win(7, 300, R5H), win(15, 10080, R7D))),
    tokenCount(snap(win(12, 300, R5H), win(20, 10080, R7D))),
    event("task_complete"),
  ));
  assert.deepEqual(got, BOTH);
});

test("P3 마지막 token_count 의 rate_limits 가 null(API 키 로그인) → 앞 줄에 값이 있어도 null", () => {
  assert.equal(codexRateLimitsFromTail(text(tokenCount(snap(win(12, 300, R5H), win(20, 10080, R7D))), tokenCount(null))), null);
});

test("P4 rate_limits 키 자체가 없는 token_count → null", () => {
  assert.equal(codexRateLimitsFromTail(text(tokenCount(undefined))), null);
});

test("P5 모르는 창 길이(primary 43200분 = 무료 판 30일)만 있으면 → null(5시간·7일 칸에 넣지 않는다)", () => {
  assert.equal(codexRateLimitsFromTail(text(tokenCount(snap(win(5, 43200, R7D), null, { plan_type: "free" })))), null);
});

test("P6 모르는 길이 + 7일 → seven_day 만(five_hour 키 없음)", () => {
  const got = codexRateLimitsFromTail(text(tokenCount(snap(win(5, 43200, R5H), win(20, 10080, R7D)))));
  assert.deepEqual(got, { seven_day: { used_percentage: 20, resets_at: R7D } });
  assert.equal("five_hour" in got, false);
});

test("P7 primary=10080분 · secondary=300분(순서 뒤바뀜) → 길이로 칸을 맞춘다", () => {
  const got = codexRateLimitsFromTail(text(tokenCount(snap(win(20, 10080, R7D), win(12, 300, R5H)))));
  assert.deepEqual(got, BOTH);
});

test("P8 마지막 스냅샷이 다른 한도 칸(limit_id=premium · 창 null) → 그 앞의 codex 스냅샷", () => {
  const got = codexRateLimitsFromTail(text(
    tokenCount(snap(win(12, 300, R5H), win(20, 10080, R7D))),
    tokenCount(snap(null, null, { limit_id: "premium", rate_limit_reached_type: "workspace_member_usage_limit_reached" })),
  ));
  assert.deepEqual(got, BOTH);
});

test("P9 token_count 가 없는 꼬리 · 빈 텍스트 → null", () => {
  assert.equal(codexRateLimitsFromTail(text(event("task_started"), event("agent_message"), event("task_complete"))), null);
  assert.equal(codexRateLimitsFromTail(""), null);
});

test("P10 used_percent 가 비수치(문자열)인 창은 버린다 — 유효 창만 남는다", () => {
  const got = codexRateLimitsFromTail(text(tokenCount(snap(win("12", 300, R5H), win(20, 10080, R7D)))));
  assert.deepEqual(got, { seven_day: { used_percentage: 20, resets_at: R7D } });
});

test("P11 스냅샷이 15분(서버 TTL)보다 오래됐으면 → null", () => {
  const t = text(tokenCount(snap(win(12, 300, R5H), win(20, 10080, R7D))));
  assert.equal(codexRateLimitsFromTail(t, { nowMs: T0_MS + 15 * 60 * 1000 + 1 }), null);
});

test("P11b 정확히 15분 된 스냅샷은 보낸다(경계 — 초과만 버린다)", () => {
  const t = text(tokenCount(snap(win(12, 300, R5H), win(20, 10080, R7D))));
  assert.deepEqual(codexRateLimitsFromTail(t, { nowMs: T0_MS + 15 * 60 * 1000 }), BOTH);
});

test("P12 리셋 시각이 이미 지난 창은 버린다(그 창만)", () => {
  const nowMs = T0_MS + 60_000;
  const passed = Math.floor(nowMs / 1000) - 1;
  const got = codexRateLimitsFromTail(text(tokenCount(snap(win(97, 300, passed), win(20, 10080, R7D)))), { nowMs });
  assert.deepEqual(got, { seven_day: { used_percentage: 20, resets_at: R7D } });
});

test("P16 nowMs 를 안 주면(순수 매핑) 신선도·리셋 검사 없이 매핑만", () => {
  const old = text(tokenCount(snap(win(12, 300, R5H), win(20, 10080, R7D)), "2020-01-01T00:00:00.000Z"));
  assert.deepEqual(codexRateLimitsFromTail(old), BOTH);
});

// ── readCodexRateLimits(path, {tailBytes}) — 유한 꼬리 읽기 ─────────────────────────
const DIR = mkdtempSync(join(tmpdir(), "usage-codex-test-"));
process.on("exit", () => { try { rmSync(DIR, { recursive: true, force: true }); } catch { /* 무시 */ } });
let fileNo = 0;
const rollout = (content) => { const p = join(DIR, `rollout-${++fileNo}.jsonl`); writeFileSync(p, content); return p; };
const META = JSON.stringify({ timestamp: T0, type: "session_meta", payload: { id: "01a2781b-313c-72f3-99bd-9459d2d6b103", originator: "codex-tui", source: "cli", cli_version: "0.172.0" } });

test("P13 꼬리 창이 token_count 줄 **가운데서** 시작하면 그 잘린 줄은 쓰지 않는다(그 줄뿐이면 null)", () => {
  const line = tokenCount(snap(win(12, 300, R5H), win(20, 10080, R7D)));
  const before = text(META, event("task_started"));
  const p = rollout(before + text(line, event("task_complete")));
  const size = statSync(p).size;
  const lineStart = Buffer.byteLength(before);
  //  창이 그 줄의 5바이트 뒤에서 시작한다 — 남은 조각엔 rate_limits 전체가 그대로 들어 있다.
  const tailBytes = size - (lineStart + 5);
  assert.ok(readFileSync(p, "utf8").slice(-tailBytes).includes('"rate_limits"'), "배선: 창 안에 잘린 줄의 rate_limits 가 있어야 시험이 성립한다");
  assert.equal(readCodexRateLimits(p, { nowMs: T0_MS, tailBytes }), null);
});

test("P14 꼬리 창이 **정확히 줄 경계**에서 시작하면 그 첫 줄은 온전한 줄이다 — 쓴다", () => {
  const line = tokenCount(snap(win(12, 300, R5H), win(20, 10080, R7D)));
  const before = text(META, event("task_started"));
  const p = rollout(before + text(line, event("task_complete")));
  const tailBytes = statSync(p).size - Buffer.byteLength(before);   // 창 = token_count 줄의 첫 바이트부터
  assert.deepEqual(readCodexRateLimits(p, { nowMs: T0_MS, tailBytes }), BOTH);
});

test("P13b 끝 줄이 쓰는 중인 반쪽(줄바꿈 없음)이면 그 앞의 온전한 token_count", () => {
  const half = tokenCount(snap(win(55, 300, R5H), win(66, 10080, R7D))).slice(0, 150);
  assert.ok(half.includes('"token_count"'), "배선: 반쪽 줄도 token_count 줄로 보여야 시험이 성립한다");
  const p = rollout(text(META, tokenCount(snap(win(12, 300, R5H), win(20, 10080, R7D)))) + half);
  assert.deepEqual(readCodexRateLimits(p, { nowMs: T0_MS }), BOTH);
});

test("P15 없는 대화 기록 → null(던지지 않는다)", () => {
  assert.equal(readCodexRateLimits(join(DIR, "nope.jsonl"), { nowMs: T0_MS }), null);
});

// ── reportCodexUsage / sendUsage — 보고 한 번(가짜 fetch · 샌드박스 홈) ────────────────────
//  지금 시각 기준의 신선한 스냅샷(리셋은 미래)이어야 보낸다 — 이 아래는 nowMs 를 실제 시각으로 둔다.
const NOW = Date.now();
const FRESH = new Date(NOW - 60_000).toISOString();
const F5H = Math.floor(NOW / 1000) + 3600;
const F7D = Math.floor(NOW / 1000) + 86400;
const freshRollout = (p5, p7) => rollout(text(META, tokenCount(snap(win(p5, 300, F5H), win(p7, 10080, F7D)), FRESH), event("task_complete", FRESH)));
const newHome = () => mkdtempSync(join(DIR, "home-"));
const envFor = (token, extra = {}) => ({ LIVELY_TOKEN: token, LIVELY_GATEWAY_URL: "http://gw.test", LIVELY_SESSION_ID: "box-usage-test-1234abcd", ...extra });
function recorder({ throwIt = false } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, init }); if (throwIt) throw new Error("gateway down"); return { ok: true }; };
  return { calls, fetchImpl };
}

test("R1 유효한 대화 기록 + 토큰 → POST 1번: …/api/ui/terminal/usage · Bearer · 본문 {rate_limits: <매핑>, harness:'codex'}", async () => {
  const { calls, fetchImpl } = recorder();
  const got = await reportCodexUsage({ payload: { session_id: "s1", transcript_path: freshRollout(12, 20) }, env: envFor("tok-a"), home: newHome(), fetchImpl });
  assert.equal(got, "sent");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "http://gw.test/api/ui/terminal/usage");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers.authorization, "Bearer tok-a");
  assert.equal(calls[0].init.headers["x-lively-session"], "box-usage-test-1234abcd");
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    rate_limits: { five_hour: { used_percentage: 12, resets_at: F5H }, seven_day: { used_percentage: 20, resets_at: F7D } },
    harness: "codex",
  });
});

test("R2 같은 값을 곧바로 다시 → 보내지 않는다(스로틀)", async () => {
  const { calls, fetchImpl } = recorder();
  const home = newHome(); const p = freshRollout(12, 20);
  await reportCodexUsage({ payload: { transcript_path: p }, env: envFor("tok-a"), home, fetchImpl });
  const again = await reportCodexUsage({ payload: { transcript_path: p }, env: envFor("tok-a"), home, fetchImpl });
  assert.equal(again, "throttled");
  assert.equal(calls.length, 1);
});

test("R3 30초 안이라도 값(정수 %)이 바뀌면 → 다시 보낸다", async () => {
  const { calls, fetchImpl } = recorder();
  const home = newHome(); const p = freshRollout(12, 20);
  await reportCodexUsage({ payload: { transcript_path: p }, env: envFor("tok-a"), home, fetchImpl });
  appendFileSync(p, text(tokenCount(snap(win(13, 300, F5H), win(20, 10080, F7D)), FRESH)));
  assert.equal(await reportCodexUsage({ payload: { transcript_path: p }, env: envFor("tok-a"), home, fetchImpl }), "sent");
  assert.equal(calls.length, 2);
  assert.equal(JSON.parse(calls[1].init.body).rate_limits.five_hour.used_percentage, 13);
});

test("R4 토큰이 어디에도 없으면 → 보내지 않는다", async () => {
  const { calls, fetchImpl } = recorder();
  const got = await reportCodexUsage({ payload: { transcript_path: freshRollout(12, 20) }, env: { LIVELY_GATEWAY_URL: "http://gw.test" }, home: newHome(), fetchImpl });
  assert.equal(got, "no-token");
  assert.equal(calls.length, 0);
});

test("R5 대화 기록에 한도가 없으면(API 키) · transcript_path 가 없으면 → 보내지 않는다", async () => {
  const { calls, fetchImpl } = recorder();
  const p = rollout(text(META, tokenCount(null, FRESH)));
  assert.equal(await reportCodexUsage({ payload: { transcript_path: p }, env: envFor("tok-a"), home: newHome(), fetchImpl }), "none");
  assert.equal(await reportCodexUsage({ payload: { session_id: "s1" }, env: envFor("tok-a"), home: newHome(), fetchImpl }), "none");
  assert.equal(calls.length, 0);
});

test("R6 게이트웨이가 죽어 fetch 가 던져도 → 던지지 않는다(fail-open)", async () => {
  const { calls, fetchImpl } = recorder({ throwIt: true });
  const got = await reportCodexUsage({ payload: { transcript_path: freshRollout(12, 20) }, env: envFor("tok-a"), home: newHome(), fetchImpl });
  assert.equal(got, "failed");
  assert.equal(calls.length, 1);
});

test("R7 공유 홈 — 다른 토큰(다른 계정)의 같은 값 보고는 앞 사람의 스로틀에 삼켜지지 않는다", async () => {
  const { calls, fetchImpl } = recorder();
  const home = newHome(); const p = freshRollout(12, 20);
  await reportCodexUsage({ payload: { transcript_path: p }, env: envFor("tok-a"), home, fetchImpl });
  const b = await reportCodexUsage({ payload: { transcript_path: p }, env: envFor("tok-b"), home, fetchImpl });
  assert.equal(b, "sent");
  assert.deepEqual(calls.map((c) => c.init.headers.authorization), ["Bearer tok-a", "Bearer tok-b"]);
});

test("R8 하네스를 안 주는 보고(Claude 상태줄 입구)의 본문엔 harness 가 없다 — 종전 본문 그대로", async () => {
  const { calls, fetchImpl } = recorder();
  const rl = { five_hour: { used_percentage: 23, resets_at: 1000 } };
  await sendUsage(rl, { stateName: "claude-sid.usage", env: envFor("tok-a"), home: newHome(), fetchImpl });
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(calls[0].init.body), { rate_limits: rl });
});
