// 누가 증류하나 · 쓸 수 있나 · 알릴 것(#6128) — 순수한 판정.
//  U1 업무 → 워크스페이스 → 우리 서버가 말한 기본값 → AI 계정 차례로 고른다 · U2 계정 서버의 답 읽기(모르면 열지 않는다) · U3 알림의 경계(80% · 다 씀 · 하루 상한 · 한도 없음) · U4 한 주의 시작은 한국 시간 월요일 0시
import assert from "node:assert/strict";
import test from "node:test";
import { asBy, byOf, noticeOf, useOf, weekOf, type By, type Choice, type Use } from "./use.js";

test("U1 고르는 차례", () => {
  const c = (workspace: By | null, own?: By, base: By | null = null): Choice => ({ workspace, duties: new Map(own ? [[7, own]] : []), base });
  for (const [choice, duty, want] of [[c(null), 7, "account"], [c("lively"), 7, "lively"], [c("lively", "account"), 7, "account"], [c(null, "lively"), 7, "lively"], [c("account", "lively"), 7, "lively"], [c("lively", "account"), 8, "lively"],
    [c("lively", "account"), null, "lively"], [c(null, "lively"), null, "account"]] as const) assert.equal(byOf(choice, duty), want);
  assert.equal(byOf(c(null, "lively"), "7"), "lively", "데이터베이스는 번호를 글자로 주기도 한다");
  //  아무것도 고르지 않은 몫만 기본값을 따른다(#6131)
  for (const [choice, duty, want] of [[c(null, undefined, "lively"), 7, "lively"], [c(null, undefined, "lively"), null, "lively"], [c(null, "account", "lively"), 7, "account"], [c(null, "account", "lively"), 8, "lively"], [c("account", undefined, "lively"), 7, "account"],
    [c("account", undefined, "lively"), null, "account"], [c("account", "lively", "lively"), 7, "lively"], [c("lively", undefined, "account"), 7, "lively"], [c(null, undefined, "account"), 7, "account"]] as const) assert.equal(byOf(choice, duty), want);
  assert.deepEqual(["lively", "account", "LIVELY", "", null, undefined, 1].map(asBy), ["lively", "account", null, null, null, null, null]);
});
test("U2 계정 서버의 답 — 확실히 열렸을 때만 연다", () => {
  const at = (status: number, body: unknown): string => useOf({ status, body }).state;
  assert.equal(useOf(null).state, "none"); assert.equal(at(404, {}), "none"); assert.equal(at(403, null), "none"); assert.equal(at(200, { plan: null }), "none"); assert.equal(at(200, { distill: null }), "none"); assert.equal(at(200, null), "none");
  for (const s of [0, 401, 429, 500, 502]) assert.equal(at(s, null), "unknown");
  assert.deepEqual(useOf({ status: 200, body: { distill: { blocked: false, used: 3, limit: null, priced: false } } }), { state: "open", reason: null, until: null, message: null, used: 3, limit: null, priced: false, base: null, from: null });
  assert.deepEqual(useOf({ status: 200, body: { distill: { blocked: true } } }), { state: "blocked", reason: "off", until: null, message: "지금은 라이블리 AI가 증류를 쉽니다", used: null, limit: null, priced: false, base: null, from: null });
  for (const u of [useOf(null), useOf({ status: 500, body: null }), useOf({ status: 200, body: { distill: { blocked: true } } })]) assert.ok(u.message, "쉬는 까닭이 늘 있다");
});
test("U3 알릴 것", () => {
  const now = new Date("2026-12-23T04:00:00Z"), u = (o: Partial<Use>): Use => ({ state: "open", reason: null, until: null, message: null, used: 0, limit: 1000, priced: true, base: "account", from: null, ...o }), key = (o: Partial<Use>): string | undefined => noticeOf(u(o), now)?.dedupe_key;
  assert.equal(key({ used: 799.9 }), undefined); assert.equal(key({ used: 800 }), "distill-high:2026-12-21"); assert.equal(key({ used: 1200 }), "distill-high:2026-12-21");
  assert.equal(key({ used: 9e9, limit: null }), undefined); assert.equal(key({ used: 5, limit: 0 }), undefined); assert.equal(key({ used: null }), undefined);
  for (const reason of ["credits", "share"]) assert.equal(key({ state: "blocked", reason, message: "다 썼습니다" }), "distill-stop:2026-12-21");
  for (const reason of ["daily", "off"]) assert.equal(key({ state: "blocked", reason, message: "x", used: 999 }), undefined);
  assert.equal(key({ state: "none", used: 999 }), undefined); assert.equal(key({ state: "unknown", used: 999 }), undefined);
  assert.match(noticeOf(u({ used: 851.6 }), now)!.title, /85%/); assert.match(noticeOf(u({ used: 1851.6, limit: 2000 }), now)!.body, /2,000 크레딧 가운데 1,852/);
});
test("U4 한 주의 시작", () => {
  for (const [at, want] of [["2026-12-20T14:59:59Z", "2026-12-14"], ["2026-12-20T15:00:00Z", "2026-12-21"], ["2026-12-23T04:00:00Z", "2026-12-21"], ["2026-12-27T14:59:59Z", "2026-12-21"], ["2026-12-27T15:00:00Z", "2026-12-28"], ["2027-01-01T00:00:00Z", "2026-12-28"]]) assert.equal(weekOf(new Date(at)), want, at);
});
test("U5 아무것도 고르지 않은 업무의 기본값 — 서버가 true 라고 할 때만 라이블리 AI, 묻지 못했으면 모른다", () => {
  const base = (status: number, body: unknown): By | null => useOf({ status, body }).base, open = { blocked: false };
  assert.equal(base(200, { distill: open, distill_default: true }), "lively"); assert.equal(base(200, { distill: { blocked: true, reason: "daily" }, distill_default: true }), "lively", "쉬는 중에도 기본값은 그대로다"); assert.equal(base(200, { distill_default: true }), "lively");
  assert.equal(base(200, { distill: open, distill_default: false }), "account"); assert.equal(base(200, { distill_default: false }), "account", "이 워크스페이스만 닫은 곳");
  for (const v of [undefined, null, 0, 1, "true", "yes", {}]) assert.equal(base(200, { distill: open, distill_default: v }), null, `또렷한 답이 아니면 적어 둔 값을 바꾸지 않는다 ${String(v)}`);
  assert.equal(base(200, { distill: { ...open, default: true } }), null, "칸 안의 값은 보지 않는다"); assert.equal(base(200, null), null); assert.equal(useOf(null).base, null, "계정 서버가 없는 곳");
  for (const s of [0, 401, 403, 404, 429, 500, 502]) assert.equal(base(s, { distill: open, distill_default: true }), null, `답을 못 받았다 ${s}`);
});
test("U6 기본값이 바뀔 날 — 날짜 모양이고 아직 라이블리 AI가 아닐 때만 듣는다", () => {
  const from = (body: unknown, status = 200): string | null => useOf({ status, body }).from;
  assert.equal(from({ distill_default: false, distill_default_from: "2027-01-16" }), "2027-01-16"); assert.equal(from({ distill: { blocked: false }, distill_default: false, distill_default_from: "2027-01-16" }), "2027-01-16"); assert.equal(from({ distill: { blocked: true }, distill_default: false, distill_default_from: "2027-01-16" }), "2027-01-16");
  assert.equal(from({ distill_default: true, distill_default_from: "2027-01-16" }), null); assert.equal(from({ distill_default_from: "2027-01-16" }), null, "기본값을 말하지 않은 답은 온전한 답이 아니다");
  for (const v of [undefined, null, "", "내일", "2027-1-6", "2027-01-16T00:00:00Z", " 2027-01-16", 20270116, {}]) assert.equal(from({ distill_default: false, distill_default_from: v }), null, String(v));
  for (const s of [0, 403, 404, 500]) assert.equal(from({ distill_default: false, distill_default_from: "2027-01-16" }, s), null);
});
