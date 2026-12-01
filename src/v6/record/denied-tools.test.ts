// 결정권의 강제(#5827) — 금지된 결정 유형에 묶인 도구를 자율 실행의 도구 상한에서 빼는 규칙(순수 세 가지).
//  DB 에서 읽는 쪽(forbiddenToolsOfApp)은 실제 Postgres 시험(record-scenarios.pg-test.mjs · 시나리오 2 의 끝)이, 작업이 뜰 때의 배선은 agent-jobs/service.test.ts 가 본다.
//  이게 틀리면: 금지된 유형의 도구가 작업 토큰에 남아 에이전트가 그 일을 하거나, 금지 도구가 있는데 상한 없는 토큰으로 돌거나, 틀린 꼴의 limits 가 «묶었다» 로 읽힌다.
//
//  사양 엣지 표(행 = 단언 하나 이상)
//   E1 금지 도구 없음 — 상한 목록은 그대로 · 상한 없음(null)도 그대로
//   E2 금지 [b] + 상한 [a,b,c] — [a,c](순서 그대로)
//   E3 금지 도구가 상한 전부 — 빈 상한(도구 0 · null 이 아니다)
//   E4 금지 도구가 상한에 없는 이름 — 상한 그대로
//   E5 금지 도구가 있는데 상한 없음 — 던진다(사유에 그 도구 이름과 고칠 곳 ai.tools)
//   E6 돌려준 목록은 새 배열이다(받은 상한을 고치지 않는다)
//   L1 limits.tools 읽기 — 글의 배열이면 그 이름들 · 앞뒤 빈칸은 떼고 겹치면 한 번 · 글이 아닌 원소와 빈 글은 버린다
//   L2 limits.tools 읽기 — limits 가 없거나 tools 가 배열이 아니면 빈 목록
//   V1 꼴 검사 — limits 없음 · 빈 객체 · tools 없는 객체 · 빈 배열 · 글의 배열은 받는다
//   V2 꼴 검사 — tools 가 글 하나 · 수가 든 배열 · 빈 글 · 빈칸뿐인 글이 든 배열 · limits 가 배열이나 글이면 받지 않는다
import assert from "node:assert/strict";
import { ceilingWithout, limitsToolsValid, toolsOfLimits } from "./denied-tools.js";

let pass = 0;
const t = (name: string, fn: () => void): void => {
  try { fn(); } catch (e) { console.log(`not ok  ${name}`); throw e; }
  pass++;
  console.log(`ok  ${name}`);
};

t("E1 금지 도구가 없으면 상한은 그대로다 — 목록도, 상한 없음도", () => {
  assert.deepEqual(ceilingWithout(["knowledge_search", "store_sql"], []), ["knowledge_search", "store_sql"]);
  assert.equal(ceilingWithout(null, []), null);
  assert.deepEqual(ceilingWithout([], []), []);
});
t("E2 금지 도구만 빠지고 나머지는 순서 그대로", () => {
  assert.deepEqual(ceilingWithout(["a", "b", "c"], ["b"]), ["a", "c"]);
  assert.deepEqual(ceilingWithout(["a", "b", "c", "b"], ["b"]), ["a", "c"], "상한에 겹쳐 적힌 것도 전부 빠진다");
});
t("E3 금지 도구가 상한 전부면 빈 상한 — 도구 0 이지 상한 없음이 아니다", () => {
  const out = ceilingWithout(["a", "b"], ["b", "a"]);
  assert.deepEqual(out, []);
  assert.notEqual(out, null);
});
t("E4 금지 도구가 상한에 없는 이름이면 상한 그대로", () => {
  assert.deepEqual(ceilingWithout(["a", "b"], ["x"]), ["a", "b"]);
});
t("E5 금지 도구가 있는데 상한이 없으면 던진다 — 사유에 그 도구와 고칠 곳", () => {
  assert.throws(() => ceilingWithout(null, ["refund_issue", "store_sql"]), (e: Error) => e.message.includes("refund_issue") && e.message.includes("store_sql") && e.message.includes("ai.tools"));
});
t("E6 받은 상한을 고치지 않는다(새 배열을 돌려준다)", () => {
  const given = ["a", "b"];
  const same = ceilingWithout(given, []), cut = ceilingWithout(given, ["a"]);
  assert.notEqual(same, given);
  assert.deepEqual(given, ["a", "b"]);
  assert.deepEqual(cut, ["b"]);
});

t("L1 limits.tools 읽기 — 이름들 · 빈칸은 떼고 · 겹치면 한 번 · 글이 아닌 것과 빈 글은 버린다", () => {
  assert.deepEqual(toolsOfLimits({ tools: ["refund_issue", "store_sql"] }), ["refund_issue", "store_sql"]);
  assert.deepEqual(toolsOfLimits({ amount_krw: 300000, tools: [" refund_issue ", "refund_issue", "", "  ", 7, null, { a: 1 }, "store_sql"] }), ["refund_issue", "store_sql"]);
});
t("L2 limits.tools 읽기 — limits 가 없거나 tools 가 배열이 아니면 빈 목록", () => {
  for (const v of [null, undefined, {}, { tools: "refund_issue" }, { tools: { a: 1 } }, { tools: null }, "tools", 3, []]) assert.deepEqual(toolsOfLimits(v), [], JSON.stringify(v));
});

t("V1 꼴 검사 — 받는 것", () => {
  for (const v of [null, undefined, {}, { amount_krw: 300000 }, { tools: [] }, { tools: ["refund_issue"] }, { scope: "landing", tools: ["a", "b"] }]) assert.equal(limitsToolsValid(v), true, JSON.stringify(v));
});
t("V2 꼴 검사 — 받지 않는 것", () => {
  for (const v of [{ tools: "refund_issue" }, { tools: [1] }, { tools: [""] }, { tools: ["a", "  "] }, { tools: { a: 1 } }, { tools: null }, ["refund_issue"], "refund_issue", 3]) assert.equal(limitsToolsValid(v), false, JSON.stringify(v));
});

console.log(`# ${pass} pass`);
