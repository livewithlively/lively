// 터미널 입장표 — 받은 워크스페이스에서, 12시간 동안, 제 쿠키 이름으로만 통한다.
import assert from "node:assert/strict";
import test from "node:test";
import { withTenant } from "../org/tenant-context.js";
import { issueTicket, lookupTicket, TICKET_COOKIE, TICKET_TTL_MS } from "./ticket.js";

const A = { id: "00000000-0000-4000-8000-00000000000a", slug: "a" }, B = { id: "00000000-0000-4000-8000-00000000000b", slug: "b" };
const cookie = (t: string): string => `other=1; ${TICKET_COOKIE}=${t}`;

test("받은 워크스페이스에서만 통한다", () => {
  const t = withTenant(A, () => issueTicket("admin"));
  assert.deepEqual(withTenant(A, () => lookupTicket(cookie(t))), { userId: "admin" });
  assert.equal(withTenant(B, () => lookupTicket(cookie(t))), null);
  assert.equal(lookupTicket(cookie(t)), null);
  assert.deepEqual(withTenant(A, () => lookupTicket(cookie(t))), { userId: "admin" }, "다른 곳에서 내밀었다고 사라지지 않는다");
});

test("워크스페이스가 하나인 배포 — 문맥 없이 받고 문맥 없이 쓴다", () => {
  assert.deepEqual(lookupTicket(cookie(issueTicket("me"))), { userId: "me" });
});

test("셀프호스트 다중 워크스페이스 — 소켓의 워크스페이스는 세션에서 되찾으므로 받은 곳과 달라도 통한다", () => {
  const keep = process.env.LIVELY_TENANCY_MODE; process.env.LIVELY_TENANCY_MODE = "registry";
  try { const t = issueTicket("me"); assert.deepEqual(withTenant(B, () => lookupTicket(cookie(t))), { userId: "me" }); }
  finally { if (keep === undefined) delete process.env.LIVELY_TENANCY_MODE; else process.env.LIVELY_TENANCY_MODE = keep; }
});

test("12시간이 지났거나 모르는 표 · 다른 이름의 쿠키는 통하지 않는다", () => {
  const t = issueTicket("me"), real = Date.now;
  try { Date.now = () => real() + TICKET_TTL_MS + 1; assert.equal(lookupTicket(cookie(t)), null); } finally { Date.now = real; }
  assert.equal(lookupTicket(cookie("없는 표")), null);
  assert.equal(lookupTicket(`x${TICKET_COOKIE}=${issueTicket("me")}`), null);
  assert.equal(lookupTicket(undefined), null);
});
