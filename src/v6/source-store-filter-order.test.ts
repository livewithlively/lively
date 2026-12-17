// 자료 목록·총계의 WHERE 에서 검색어(q) 술어가 다른 거르개보다 뒤에 오는지 잠근다.
//  앱 역할은 FORCE RLS 아래서 읽어 ILIKE·jsonb ->> 가 인덱스 조건이 못 되고 순차 스캔의 필터로 적힌 순서대로 돈다.
//  본문 ILIKE 가 채널·종류 조건보다 앞에 오면 테넌트 전 자료의 본문을 훑는다 — 결과는 같아서 pg-test 로는 안 잡힌다.
//  근거는 source-store.ts sourceListFilter 의 q 주석.
//
// 실행: npm run build && node dist/v6/source-store-filter-order.test.js
import assert from "node:assert/strict";
import { itemsPool } from "../db/client.js";
import { countSources, listSourcesPage } from "./source-store.js";

let pass = 0;
const ok = (n: string): void => { pass++; console.log(`ok  ${n}`); };

const captured: string[] = [];
(itemsPool as any).query = async (sqlIn: unknown) => {
  const sql = String(sqlIn).replace(/\s+/g, " ").trim();
  if (/\bFROM org_runtime_config\b/.test(sql)) return { rows: [] };   // 공개범위 축 설정(visAxes) — 없으면 전부 켜짐
  if (/\bFROM source s\b/.test(sql)) { captured.push(sql); return { rows: [{ n: 0, id: 1, _total: 1 }] }; }
  throw new Error(`페이크가 모르는 SQL: ${sql.slice(0, 120)}`);
};

const FILTER = { q: "배포", container: "c", kind: "k", author: "a", system: "slack", root: "project" };
const CHEAP = ["s.kind=", "s.external_system=", "container_name'", "'root'", "author_name'"];

function assertQLast(where: string, label: string): void {
  const firstIlike = where.indexOf("ILIKE");
  assert.ok(firstIlike > 0, `${label}: q 술어(ILIKE)가 WHERE 에 없다 — ${where}`);
  for (const m of CHEAP) {
    const at = where.indexOf(m);
    assert.ok(at >= 0, `${label}: ${m} 거르개가 WHERE 에 없다 — ${where}`);
    assert.ok(at < firstIlike, `${label}: ${m} 가 ILIKE 뒤에 있다 — 본문 ILIKE 가 싼 거르개보다 먼저 돈다`);
  }
}

{
  captured.length = 0;
  await countSources(FILTER);
  assert.equal(captured.length, 1, "총계 SQL 하나");
  const where = captured[0].slice(captured[0].indexOf(" WHERE "));
  assertQLast(where, "countSources");
  ok("countSources: ILIKE 가 종류·출처·채널·자리·작성자 거르개보다 뒤");
}

{
  captured.length = 0;
  await listSourcesPage(FILTER);
  assert.equal(captured.length, 1, "목록 SQL 하나(총계를 따로 부르지 않는다)");
  const sql = captured[0];
  //  hit 의 SELECT 목록(title_hit)에도 ILIKE 가 있으므로 hit CTE 의 WHERE 만 잘라 본다.
  const hitStart = sql.indexOf("hit AS MATERIALIZED");
  const pageStart = sql.indexOf("page AS (");
  assert.ok(hitStart >= 0 && pageStart > hitStart, `hit·page CTE 모양이 아니다 — ${sql}`);
  const hit = sql.slice(hitStart, pageStart);
  assertQLast(hit.slice(hit.indexOf(" WHERE ")), "listSourcesPage hit");
  assert.ok(!hit.includes("jsonb_agg"), "hit 에 무거운 목록 열(카테고리 집계)이 들어왔다 — 맞는 행 전체에 계산된다");
  ok("listSourcesPage: hit CTE 의 WHERE 에서 ILIKE 가 싼 거르개보다 뒤");
}

console.log(`\nsource-store-filter-order tests: ${pass} passed`);
