// #6126 가벼운 증류의 답 거르기 — 순수(schema.ts). 행 번호(S)는 사양 엣지 표의 행이다.
import "../../core.test.js";
import test from "node:test";
import assert from "node:assert/strict";
import { STAGE1_SCHEMA, STAGE2_SCHEMA, extractJson, parseStage1, parseStage2, schemaRejected, withInlineSchema } from "./schema.js";

const unit = (o: Record<string, unknown>): Record<string, unknown> => ({ source_ids: [1], verdict: "write", confident: true, update_target: "", queries: ["가"], reason: "r", ...o });

test("S1 — 모든 대상 id 가 정확히 한 단위에: 맞으면 문제 없음", () => {
  const r = parseStage1({ units: [unit({ source_ids: [1, 2] }), unit({ source_ids: [3], verdict: "skip" })] }, [1, 2, 3]);
  assert.deepEqual(r.units.map((u) => u.source_ids), [[1, 2], [3]]);
  assert.deepEqual(r.problems, []);
});

test("S2 — 어느 단위에도 없는 id 는 문제로 적는다(조용히 버림으로 세지 않는다)", () => {
  const r = parseStage1({ units: [unit({ source_ids: [1] })] }, [1, 2, 3]);
  assert.equal(r.units.length, 1);
  assert.ok(r.problems.some((p) => p.includes("2,3")), "빠진 id 를 이름으로 말한다");
});

test("S3 — 두 단위에 겹친 id 는 앞 단위에만 남는다", () => {
  const r = parseStage1({ units: [unit({ source_ids: [1, 2] }), unit({ source_ids: [2, 3] })] }, [1, 2, 3]);
  assert.deepEqual(r.units.map((u) => u.source_ids), [[1, 2], [3]]);
  assert.ok(r.problems.some((p) => p.includes("겹쳐")));
});

test("S4 — 대상에 없는 id 는 빼고, 남은 id 가 없으면 단위째 뺀다", () => {
  const r = parseStage1({ units: [unit({ source_ids: [99] }), unit({ source_ids: [1, 77] })] }, [1]);
  assert.deepEqual(r.units.map((u) => u.source_ids), [[1]]);
  assert.ok(r.problems.some((p) => p.includes("99")) && r.problems.some((p) => p.includes("77")));
});

test("S5 — 없는 verdict 는 뺀다 · confident 는 false 일 때만 false(빠지면 확신으로 본다)", () => {
  const r = parseStage1({ units: [unit({ source_ids: [1], verdict: "maybe" }), unit({ source_ids: [2], verdict: "skip", confident: false }), { source_ids: [3], verdict: "skip" }] }, [1, 2, 3]);
  assert.deepEqual(r.units.map((u) => [u.source_ids[0], u.confident]), [[2, false], [3, true]]);
  assert.ok(r.problems.some((p) => p.includes("maybe")));
  assert.ok(r.problems.some((p) => p.includes("1")), "빠진 단위의 자료는 «들어가지 않은 id» 로 다시 잡힌다");
});

test("S6 — 검색어는 빈 것 · 겹친 것을 걷고 4개까지", () => {
  const r = parseStage1({ units: [unit({ queries: [" 가 ", "가", "", "나", "다", "라", "마"] })] }, [1]);
  assert.deepEqual(r.units[0]!.queries, ["가", "나", "다", "라"]);
});

test("S7 — units 가 없거나 배열이 아니면 단위 0 + 문제", () => {
  for (const raw of [null, {}, { units: "x" }, "글"]) {
    const r = parseStage1(raw, [1]);
    assert.equal(r.units.length, 0);
    assert.ok(r.problems.length > 0);
  }
});

test("S8 — 2단계: 없는 action 은 빼고, 칸이 빠져도 빈 값으로 채운다", () => {
  const r = parseStage2({ items: [{ action: "create", name: "a-b", title: "제목", type: "decision", body_md: "본문", derived_from: [1, "2", 0, -1] }, { action: "overwrite" }, { action: "edit", target_name: "x", edits: [{ old: "가", new: "나" }, { old: "", new: "버림" }, "깨짐"] }] });
  assert.equal(r.items.length, 2);
  assert.deepEqual(r.items[0]!.derived_from, [1, 2]);
  assert.equal(r.items[0]!.lifecycle, "active");
  assert.equal(r.items[0]!.category, "");
  assert.deepEqual(r.items[1]!.edits, [{ old: "가", new: "나" }], "old 가 빈 고침은 뺀다");
  assert.ok(r.problems.some((p) => p.includes("overwrite")));
});

test("S9 — 2단계: items 가 없으면 건 0 + 문제 · pending 만 pending", () => {
  assert.equal(parseStage2({}).items.length, 0);
  assert.ok(parseStage2(null).problems.length > 0);
  assert.equal(parseStage2({ items: [{ action: "skip", lifecycle: "pending" }] }).items[0]!.lifecycle, "pending");
  assert.equal(parseStage2({ items: [{ action: "skip", lifecycle: "archived" }] }).items[0]!.lifecycle, "active");
});

test("S10 — JSON 꺼내기: 통짜 · 코드 울타리 · 앞뒤 말 · 못 꺼냄", () => {
  assert.deepEqual(extractJson("{\"a\":1}"), { a: 1 });
  assert.deepEqual(extractJson("다음과 같습니다.\n```json\n{\"a\":2}\n```\n끝"), { a: 2 });
  assert.deepEqual(extractJson("답: {\"a\":{\"b\":3}} 입니다"), { a: { b: 3 } });
  assert.equal(extractJson("JSON 이 없다"), null);
  assert.equal(extractJson(""), null);
});

test("S11 — 구조화 출력 스키마 제약: 객체마다 additionalProperties:false 와 required 전부 · 길이 제약 없음", () => {
  const walk = (n: unknown, path: string): void => {
    if (!n || typeof n !== "object") return;
    const o = n as Record<string, unknown>;
    if (o.type === "object") {
      assert.equal(o.additionalProperties, false, `${path}: additionalProperties:false 가 있어야 한다`);
      assert.deepEqual([...(o.required as string[])].sort(), Object.keys(o.properties as object).sort(), `${path}: 모든 칸이 required 여야 한다`);
    }
    for (const k of ["minLength", "maxLength", "minItems", "maxItems", "minimum", "maximum"]) assert.equal(k in o, false, `${path}: ${k} 는 구조화 출력이 받지 않는다`);
    for (const [k, v] of Object.entries(o)) walk(v, `${path}.${k}`);
  };
  walk(STAGE1_SCHEMA, "stage1"); walk(STAGE2_SCHEMA, "stage2");
});

test("S12 — 구조화 출력 거절 판정: 400 이고 오류가 형식 · 스키마를 말할 때만(자격 · 한도 · 과부하는 다시 부르지 않는다)", () => {
  assert.equal(schemaRejected(400, "invalid_request_error: output_config.format.schema: unsupported keyword"), true);
  assert.equal(schemaRejected(400, "invalid_request_error: Structured outputs are not available for this organization"), true);
  assert.equal(schemaRejected(400, "invalid_request_error: max_tokens: too large"), false);
  assert.equal(schemaRejected(401, "authentication_error: invalid x-api-key (schema)"), false);
  assert.equal(schemaRejected(529, "overloaded_error: Overloaded"), false);
  assert.equal(schemaRejected(400, null), false);
});

test("S13 — 스키마를 글로 실은 프롬프트: 원래 글 뒤에 형식 절과 스키마 원문 · 그 답은 extractJson 이 읽는다", () => {
  const p = withInlineSchema("원래 프롬프트", STAGE1_SCHEMA);
  assert.ok(p.startsWith("원래 프롬프트\n\n[출력 형식]"));
  assert.ok(p.endsWith(JSON.stringify(STAGE1_SCHEMA)));
  assert.ok(p.includes("JSON 객체 하나만 출력한다"));
});
