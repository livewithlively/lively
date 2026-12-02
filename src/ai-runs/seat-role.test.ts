// 공용 시트가 될 수 있는 역할 조합 (2026-12-02 셀프호스트 사고) — SEAT_ROLE · 거절 문장 · 시트를 이관하지 않는 까닭.
//  사고: 자동 이관이 공용 시트 계정(items · context · memory)을 «구성원 + 코드 고치기» 로 옮기자 권한 사본에 code · db 가 생겨 시트가 «높은 권한» 으로 꺼졌다.
//  이관이 시트를 빼는 것은 auth/role-migration.test T16 · auth/role-migration.pg-test U1~U8 이 잰다.
//
//  엣지 표:
//   R1 SEAT_ROLE(게스트 + 맥락 고치기 · 외부 앱 고치기) → 권한 사본이 기본 셋 정확히 · 높은 권한 아님
//   R2 구성원 역할(새 구성원의 기본) · 옛 기본 셋을 잃는 것 없이 옮긴 결과 → 높은 권한(시트를 옮기면 꺼진다 — 그래서 옮기지 않고, 거절 문장이 조합을 알려 준다)
//   R3 지정 거절(serviceSeatChange) · 실행 거절(구독 거절의 높은 권한 꼬리) 문장에 조합(role guest · content:write · external:write)이 실린다
import test from "node:test";
import assert from "node:assert/strict";
import { SEAT_ROLE, SEAT_BASIC_SCOPES, seatElevated, serviceSeatChange, subscriptionRefusal } from "./plan.js";
import { ROLE_GRANTS, mergeGrants, grantsToLegacyScopes, type Grants } from "../auth/permissions.js";
import { planMemberMigration } from "../auth/role-migration.js";

const copyOf = (g: Grants): string[] => [...grantsToLegacyScopes(g)].sort();

test("R1 SEAT_ROLE 의 권한 사본은 기본 셋 정확히 — 높은 권한이 아니다", () => {
  const sc = copyOf(mergeGrants(ROLE_GRANTS[SEAT_ROLE.role], SEAT_ROLE.grants as Grants));
  assert.deepEqual(sc, [...SEAT_BASIC_SCOPES].sort());
  assert.equal(seatElevated(sc), false);
});

test("R2 구성원 역할 · 옛 기본 셋을 잃는 것 없이 옮긴 결과는 높은 권한이다", () => {
  assert.equal(seatElevated(copyOf(ROLE_GRANTS.member)), true, "새 구성원(구성원 역할)은 시트가 될 수 없다");
  const p = planMemberMigration({ id: "seat", role: null, scopes: ["items", "context", "memory"] }, { keep: true });
  assert.ok(p.role, "시트 목록 없이 세운 계획은 옮긴다(관측 장치)");
  assert.equal(seatElevated(copyOf(mergeGrants(ROLE_GRANTS[p.role!], p.grants))), true, "옮기면 시트가 꺼진다");
});

test("R3 거절 문장이 시트로 쓸 역할 조합을 알려 준다", () => {
  const hint = /role guest · grants content:write · external:write/;
  const r = serviceSeatChange(undefined, { member: "boss", admin: true }, { member: "seat", exists: true, active: true, human: true, elevated: true }, true, "2026-12-02T00:00:00.000Z");
  assert.ok("refusal" in r && r.status === 409 && hint.test(r.refusal), JSON.stringify(r));
  const run = subscriptionRefusal(
    { kind: "subscription", member: "seat" } as never,
    { member: "alice", kind: "member" } as never, null,
    { facts: { consented: true, active: true, elevated: true }, requesterActive: true } as never,
  );
  assert.ok(run && hint.test(run), String(run));
});
