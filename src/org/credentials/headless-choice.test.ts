// 사람 없이 도는 일의 AI 고르기 · 한도 읽기(#6657) — 순수 판정만. DB 배선은 _headless · headless-harness 가 부른다.
//  걱정하는 두 방향: 계정을 바꿨는데도 지난 계정의 한도에 묶여 멈춰 있는 것 · 어림한 시각을 «그때 풀린다» 로 보이는 것.
import test from "node:test";
import assert from "node:assert/strict";
import { changedAtOf, headlessPrefOf, headlessPrefPatch, holdsRun, HOLD_RETRY_MS, limitOf } from "./headless-choice.js";

const FAILED = "2026-12-20T00:00:00Z";
const failedMs = Date.parse(FAILED);
const run = (text: string, status = "failed") => ({ status, text, finished_at: FAILED });
const LIMIT = "You've hit your weekly limit · resets Dec 24, 9am (Asia/Seoul)";
const H = 60 * 60_000;

test("C1 고르지 않았으면 기본 AI 없음 · 넘어가기 켬", () => {
  for (const raw of [undefined, null, {}, [], "x", { default: "grok", fallback: "no" }]) assert.deepEqual(headlessPrefOf(raw), { default: null, fallback: true });
  assert.deepEqual(headlessPrefOf({ default: "codex", fallback: false, login_claude: "x" }), { default: "codex", fallback: false });
});
test("C2 화면이 보낸 값 — 한도 초과 시 다른 AI 를 쓸지만 받는다. 기본 AI 는 «내 계정» 의 차례로 정한다(#6830)", () => {
  for (const v of [true, false]) assert.deepEqual(headlessPrefPatch({ fallback: v }), { fallback: v });
  assert.deepEqual(headlessPrefPatch({ default: "codex", fallback: false, login_claude: "2030" }), { fallback: false }, "다른 칸은 싣지 않는다");
  for (const bad of [null, {}, [], "x", { default: "claude" }, { fallback: "true" }, { fallback: null }, { fallback: 1 }]) assert.equal(headlessPrefPatch(bad), null);
});
test("C3 한도 — 풀리는 시각을 읽었으면 exact", () => {
  assert.deepEqual(limitOf(run(LIMIT), null, failedMs + H), { until: "2026-12-24T00:00:00.000Z", exact: true });
});
test("C4 ★ 시각을 못 읽은 한도는 exact 가 아니다(어림한 1시간을 풀리는 시각으로 보이지 않는다)", () => {
  assert.deepEqual(limitOf(run("You've hit your usage limit. Try again later."), null, failedMs + 1), { until: new Date(failedMs + H).toISOString(), exact: false });
});
test("C4b ★ Codex 는 풀리는 시각에 시간대를 적지 않는다 — 어느 컴퓨터의 글인지 알 때만 믿는다(#6830)", () => {
  const text = "You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at Dec 27th, 2026 5:26 AM.", finished_at = "2026-12-24T05:29:57Z", now = Date.parse("2026-12-24T05:35:00Z");
  assert.deepEqual(limitOf({ status: "failed", text, finished_at, tz: "UTC" }, null, now), { until: "2026-12-27T05:26:00.000Z", exact: true });
  assert.equal(limitOf({ status: "failed", text, finished_at }, null, now)?.exact, false);
});
test("C5 ★ 실패 뒤에 계정을 바꿨으면 한도가 아니다 · 그 전에 바꾼 것은 상관없다", () => {
  assert.equal(limitOf(run(LIMIT), failedMs + 1, failedMs + H), null);
  assert.ok(limitOf(run(LIMIT), failedMs - 1, failedMs + H));
});
test("C6 성공했거나 · 다른 실패거나 · 풀렸거나 · 돌린 적이 없으면 한도가 아니다", () => {
  assert.equal(limitOf(run(LIMIT, "done"), null, failedMs + H), null);
  assert.equal(limitOf(run("exit 1"), null, failedMs + H), null);
  assert.equal(limitOf(run(LIMIT), null, Date.parse("2026-12-24T00:00:00Z")), null);
  assert.equal(limitOf(undefined, null, failedMs), null);
});
test("C7 ★ 쉬기는 6시간에 한 번 시험한다 — 우리가 모르는 길로 계정을 바꾼 사람이 풀림 시각까지 묶이지 않게", () => {
  const l = limitOf(run(LIMIT), null, failedMs + H);
  assert.equal(holdsRun(l, run(LIMIT), failedMs + HOLD_RETRY_MS - 1), true);
  assert.equal(holdsRun(l, run(LIMIT), failedMs + HOLD_RETRY_MS), false);
  assert.equal(holdsRun(null, run(LIMIT), failedMs + 1), false);
});
test("C8 ★ 계정을 바꾼 때 — codex 저장본은 판이 갱신할 때마다 다시 쓰이므로 화면에서 연결한 때만 본다", () => {
  const sec = { has_secret: true, updated_at: "2026-12-21T00:00:00Z", meta: { issued_at: "2026-12-01T00:00:00Z" } };
  assert.equal(changedAtOf("claude", sec, {}), Date.parse("2026-12-21T00:00:00Z"));
  assert.equal(changedAtOf("codex", sec, {}), Date.parse("2026-12-01T00:00:00Z"));
});
test("C9 중앙 컴퓨터 로그인도 «바꾼 때» 다 — 늦은 쪽 · 다른 AI 의 로그인은 아니다 · 없으면 null", () => {
  assert.equal(changedAtOf("claude", { has_secret: true, updated_at: "2026-12-10T00:00:00Z" }, { login_claude: "2026-12-12T00:00:00Z" }), Date.parse("2026-12-12T00:00:00Z"));
  assert.equal(changedAtOf("claude", undefined, { login_codex: "2026-12-12T00:00:00Z" }), null);
  assert.equal(changedAtOf("claude", { has_secret: false, updated_at: "2026-12-10T00:00:00Z" }, { login_claude: "junk" }), null);
});
