import assert from "node:assert/strict";
import { safeHref } from "../../apps/notify-policy.js";
import { isSystemDeniedTable } from "../../db/firewall.js";
import { jobIntervalMs, SWEEP_JOBS } from "../../sessions/outbox-request-sweep.js";
import { loginExpiryNotice, stageOf, type ExpiryStage } from "./login-expiry.js";

const now = Date.parse("2026-12-15T16:00:00.000Z");
const day = 86_400_000;
const assigned = { assigned: true, stopped: false };
const stopped = { assigned: false, stopped: true };
const login = (left: number) => ({ endsAt: now + left, accessUntil: now - 1, renewable: true, timeLimit: false });

// N1·N2: 경계 양쪽과 정확히 경계인 값을 같이 검증한다.
const boundaries: Array<[number, typeof assigned, ExpiryStage | null]> = [
  [7 * day + 1, assigned, null], [7 * day, assigned, 1],
  [day + 1, assigned, 1], [day, assigned, 2], [1, assigned, 2],
  [0, stopped, 3], [-1, stopped, 3],
];
for (const [left, work, expected] of boundaries) {
  assert.equal(stageOf(login(left), work, now), expected, `기한까지 ${left}ms`);
}
console.log("ok N1·N2 이레·하루·종료 시각 경계");

assert.equal(stageOf(null, stopped, now), null);
assert.equal(stageOf({ ...login(day), renewable: false }, assigned, now), null);
assert.equal(stageOf(login(8 * day), assigned, now), null, "단기 접근 토큰은 이미 끝났지만 갱신할 수 있다");
assert.equal(stageOf(login(day), stopped, now), null);
assert.equal(stageOf({ ...login(0), accessUntil: now + 1 }, stopped, now), null);
assert.equal(stageOf(login(0), assigned, now), null);
assert.equal(stageOf({ ...login(2 * day), timeLimit: true, accessUntil: 0 }, stopped, now), 3);
assert.equal(stageOf({ ...login(2 * day), timeLimit: true, accessUntil: now + 1 }, stopped, now), 3,
  "R1 공급자가 종료를 표시하고 수집이 멈췄으면 남아 있는 접근 기한과 무관하다");
assert.equal(stageOf({ ...login(2 * day), timeLimit: true }, assigned, now), null);
console.log("ok C3~C5·N3 단기 토큰·날짜 없음·조기 종료·수집 중단 구별");

const early = loginExpiryNotice(3, { ...login(2 * day), timeLimit: true }, now, "UTC");
assert.equal(early.href, "#/connect/_ai?login=claude&why=ended");
for (const stage of [1, 2, 3] as const) {
  const value = login(stage === 3 ? 0 : day);
  const notice = loginExpiryNotice(stage, value, now, "Asia/Seoul");
  assert.equal(safeHref(notice.href), notice.href);
  const p = new URLSearchParams(notice.href.split("?")[1]);
  assert.deepEqual([p.get("login"), p.get("why"), p.get("ends")],
    ["claude", stage === 3 ? "ended" : "soon", new Date(value.endsAt).toISOString()]);
}
assert.match(loginExpiryNotice(2, login(day), now, "Asia/Seoul").body, /12월 17일/);
assert.match(loginExpiryNotice(2, login(day), now, "UTC").body, /12월 16일/);
assert.equal(isSystemDeniedTable("member_ai_login_notice"), true);
const job = SWEEP_JOBS.find((j) => j.key === "login-expiry");
assert.ok(job);
assert.equal(job.scope ?? "tenant", "tenant");
assert.equal(job.housekeeping, true);
assert.equal(jobIntervalMs(job, {}), day / 4);
console.log("ok P4·W1 내부 장부 차단, 기존 재로그인 주소와 정비 주기");
