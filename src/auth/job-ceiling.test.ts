// 작업은 시작한 주체의 권한을 넘지 않는다 (#5806 후속, 순수) — jobCeilingOf · applyJobCeiling · ceilingOfPrincipal.
//  실제 작업(앱 작업 · 에이전트 작업)에 실리는지는 apps/app-server-call.pg-test(PC) · agent-jobs/service.test(S) · agent-jobs/job-ceiling.pg-test 가 잰다.
//
//  엣지 표:
//   J1 시작한 주체 = 구성원의 지금 권한 그대로(웹 로그인 · 구성원을 따르는 토큰)         → 상한 없음(null)
//   J2 구성원보다 base scope 가 하나라도 적은 주체(골라 구운 토큰)                       → 그 주체의 scope(정렬)
//   J3 소스 한정 DB 토큰(dbSourceCeiling 있음 · db:<source>)                            → 늘 좁다 — db:<source> 를 그대로 싣는다
//   J4 구성원에게 없는 scope 를 주체가 들고 와도(있을 수 없는 행) 좁음 판정은 구성원 기준  → 구성원이 가진 것을 다 가졌으면 null
//   J5 주체 scope 가 비었거나 없음                                                     → 구성원이 하나라도 가졌으면 [] (아무것도 못 한다) · 구성원도 없으면 null
//   J6 applyJobCeiling — 상한 없음 → 그대로 · 상한 밖 scope 는 뺀다 · 'db' 상한이면 'db' 그대로
//   J7 applyJobCeiling — 소스 한정 상한(db:<source>)만 → 'db' 를 그 소스들로 · 소스 상한을 돌려준다 · 동의에 db 가 없으면 소스도 없다
//   J8 applyJobCeiling — 빈 상한([] · 도구 작업의 «못 찾음») → 아무것도 없다(닫힘)
//   J9 ceilingOfPrincipal — 소스 상한이 있으면 'db' 대신 db:<source> 로 적는다(물려받은 작업이 DB 전체로 넓어지지 않게) · 없으면 그대로(정렬 · 중복 없음)
//   J10 왕복 — 좁힌 주체 → 상한 → 작업 주체 → 물려줄 상한이 처음 상한을 넘지 않는다(scope 7개 · 소스 한정의 모든 조합)
import test from "node:test";
import assert from "node:assert/strict";
import { applyJobCeiling, ceilingOfPrincipal, jobCeilingOf } from "./job-ceiling.js";
import { SCOPES } from "./scopes.js";

const FIVE = ["items", "context", "memory", "db", "code"];

test("J1 구성원 그대로인 주체는 상한이 없다", () => {
  assert.equal(jobCeilingOf({ scopes: FIVE }, FIVE), null);
  assert.equal(jobCeilingOf({ scopes: [...FIVE].reverse() }, FIVE), null, "순서는 상관없다");
  assert.equal(jobCeilingOf({ scopes: [...FIVE, "admin", "runtime"] }, [...FIVE, "admin", "runtime"]), null);
});

test("J2 골라 구운 토큰은 그 범위가 상한이다", () => {
  assert.deepEqual(jobCeilingOf({ scopes: ["memory"] }, FIVE), ["memory"]);
  assert.deepEqual(jobCeilingOf({ scopes: ["memory", "items", "context", "code"] }, FIVE), ["code", "context", "items", "memory"]);
  assert.deepEqual(jobCeilingOf({ scopes: FIVE }, [...FIVE, "admin"]), [...FIVE].sort(), "구성원의 admin 을 싣지 않은 토큰");
});

test("J3 소스 한정 DB 토큰은 늘 좁다", () => {
  assert.deepEqual(jobCeilingOf({ scopes: ["db:crm", "memory"], dbSourceCeiling: ["crm"] }, ["memory", "db"]), ["db:crm", "memory"]);
  assert.deepEqual(jobCeilingOf({ scopes: ["db:crm", "items", "context", "memory", "code"], dbSourceCeiling: ["crm"] }, FIVE), ["code", "context", "db:crm", "items", "memory"]);
  assert.deepEqual(jobCeilingOf({ scopes: [...FIVE], dbSourceCeiling: [] }, FIVE), [...FIVE].sort(), "빈 소스 상한도 상한이다");
});

test("J4 좁음 판정은 구성원 기준이다", () => {
  assert.equal(jobCeilingOf({ scopes: [...FIVE, "admin"] }, FIVE), null, "구성원이 가진 것을 다 가졌으면 좁지 않다");
  assert.deepEqual(jobCeilingOf({ scopes: ["memory", "nope", 3 as unknown as string] }, FIVE), ["memory"], "모르는 이름 · 글이 아닌 값은 버린다");
});

test("J5 주체 scope 가 비었거나 없음", () => {
  assert.deepEqual(jobCeilingOf({ scopes: [] }, FIVE), []);
  assert.deepEqual(jobCeilingOf({}, FIVE), []);
  assert.deepEqual(jobCeilingOf({ scopes: null }, ["memory"]), []);
  assert.equal(jobCeilingOf({ scopes: [] }, []), null, "구성원도 아무것도 없으면 좁을 것이 없다");
});

test("J6 applyJobCeiling — 상한 밖은 뺀다", () => {
  assert.deepEqual(applyJobCeiling(["items", "memory", "db"], null), { scopes: ["items", "memory", "db"], dbSourceCeiling: null });
  assert.deepEqual(applyJobCeiling(["items", "memory", "db"], ["memory"]), { scopes: ["memory"], dbSourceCeiling: null });
  assert.deepEqual(applyJobCeiling(["items", "memory", "db"], ["memory", "db"]), { scopes: ["memory", "db"], dbSourceCeiling: null });
  assert.deepEqual(applyJobCeiling(["items", "memory", "db"], ["db", "db:crm"]), { scopes: ["db"], dbSourceCeiling: null }, "'db' 가 있으면 소스 한정은 뜻이 없다");
});

test("J7 applyJobCeiling — 소스 한정 상한", () => {
  assert.deepEqual(applyJobCeiling(["memory", "db"], ["memory", "db:crm"]), { scopes: ["memory", "db:crm"], dbSourceCeiling: ["crm"] });
  assert.deepEqual(applyJobCeiling(["db"], ["db:erp", "db:crm"]), { scopes: ["db:crm", "db:erp"], dbSourceCeiling: ["crm", "erp"] });
  assert.deepEqual(applyJobCeiling(["memory"], ["memory", "db:crm"]), { scopes: ["memory"], dbSourceCeiling: null }, "동의에 db 가 없으면 소스도 없다");
});

test("J8 빈 상한은 닫힘이다", () => {
  assert.deepEqual(applyJobCeiling(["items", "memory", "db"], []), { scopes: [], dbSourceCeiling: null });
});

test("J9 ceilingOfPrincipal — 소스 상한을 되돌려 싣는다", () => {
  assert.deepEqual(ceilingOfPrincipal({ scopes: ["memory", "db"], dbSourceCeiling: ["crm"] }), ["db:crm", "memory"]);
  assert.deepEqual(ceilingOfPrincipal({ scopes: ["memory", "db:crm"], dbSourceCeiling: ["crm"] }), ["db:crm", "memory"]);
  assert.deepEqual(ceilingOfPrincipal({ scopes: ["memory", "items", "memory"] }), ["items", "memory"]);
  assert.deepEqual(ceilingOfPrincipal({}), []);
});

test("J10 왕복 — 물려줄 상한이 처음 상한을 넘지 않는다", () => {
  const variants: string[][] = [];
  for (let mask = 0; mask < 1 << SCOPES.length; mask++) variants.push(SCOPES.filter((_, i) => mask & (1 << i)));
  const allows = (ceiling: string[], s: string): boolean => ceiling.includes(s) || (s.startsWith("db:") && ceiling.includes("db"));
  let checked = 0;
  for (const tokenScopes of variants) for (const limited of [false, true]) {
    const caller = limited
      ? { scopes: [...tokenScopes.filter((s) => s !== "db"), "db:crm"], dbSourceCeiling: ["crm"] }
      : { scopes: tokenScopes };
    const ceiling = jobCeilingOf(caller, [...SCOPES]);
    if (!ceiling) { assert.equal(limited, false); assert.equal(tokenScopes.length, SCOPES.length); continue; }
    //  동의는 넓게(모든 scope) — 그래도 작업 주체 · 물려줄 상한은 처음 상한 안이다
    const principal = applyJobCeiling([...SCOPES], ceiling);
    for (const s of principal.scopes) assert.ok(allows(ceiling, s), `${JSON.stringify(caller)} → ${s}`);
    const handed = ceilingOfPrincipal({ scopes: principal.scopes, dbSourceCeiling: principal.dbSourceCeiling });
    for (const s of handed) assert.ok(allows(ceiling, s), `물려줄 상한 ${s}`);
    if (limited && principal.scopes.some((s) => s.startsWith("db"))) assert.ok(!handed.includes("db"), "소스 한정은 DB 전체로 넓어지지 않는다");
    checked++;
  }
  assert.ok(checked > 200, `잰 조합 수 ${checked}`);
});
