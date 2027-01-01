// 결정권의 강제(#5827) — 금지된 결정 유형에 묶인 도구를 자율 실행의 도구 상한에서 빼는 규칙(순수 세 가지).
//  DB 에서 읽는 쪽(forbiddenToolsOfAgent)은 실제 Postgres 시험(record-scenarios.pg-test.mjs · 시나리오 2 의 끝)이, 작업이 뜰 때의 배선은 agent-jobs/service.test.ts 가 본다.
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
//   J1 작업의 금지 도구 — 담당이 없는 앱 작업은 스위치도 표도 읽지 않고 빈 목록
//   J2 작업의 금지 도구 — 에이전트 기록이 꺼진 워크스페이스(기본)면 기록의 표를 읽지 않고 빈 목록(종전 그대로 돈다)
//   J3 작업의 금지 도구 — 켜져 있으면 명시한 담당의 금지 도구
//   J4 작업의 금지 도구 — 스위치 읽기가 두 번 다 던지면 던진다(표를 읽지 않는다 · 그 작업은 돌지 않는다) · 표 읽기가 던져도 던진다
//   J5 작업의 금지 도구 — 스위치 읽기가 한 번 던지고 다음에 답하면 그 답을 쓴다(꺼짐이면 빈 목록 · 켜짐이면 금지 도구) · 세 번은 읽지 않는다
//    (실제 스위치와 실제 표로 도는 것은 capabilities/record-switch.pg-test.mjs 의 W8 · W12 · W14 · W17)
import assert from "node:assert/strict";
import { ceilingWithout, deniedToolsOfJob, limitsToolsValid, toolsOfLimits } from "./denied-tools.js";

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

const denied=(key:string|null|undefined,deps:Parameters<typeof deniedToolsOfJob>[1])=>
  deniedToolsOfJob({app_id:"shared-app",record_agent:key},deps);
const world = (on: boolean | Error, forbidden: string[] | Error = ["refund_issue"]) => {
  const calls: string[] = [];
  return { calls, d: {
    on: async () => { calls.push("on"); if (on instanceof Error) throw on; return on; },
    byAgent: async (appId: string) => { calls.push(`forbidden:${appId}`); if (forbidden instanceof Error) throw forbidden; return forbidden; },
  } };
};
const ta = async (name: string, fn: () => Promise<void>): Promise<void> => {
  try { await fn(); } catch (e) { console.log(`not ok  ${name}`); throw e; }
  pass++;
  console.log(`ok  ${name}`);
};
await ta("J1 담당이 없는 앱 작업은 스위치도 표도 읽지 않고 빈 목록", async () => {
  for (const appId of [null, undefined, ""]) {
    const w = world(true);
    assert.deepEqual(await denied(appId, w.d), []);
    assert.deepEqual(w.calls, []);
  }
});
await ta("J2 꺼짐이면 기록의 표를 읽지 않고 빈 목록", async () => {
  const w = world(false);
  assert.deepEqual(await denied("owner-a", w.d), []);
  assert.deepEqual(w.calls, ["on"]);
});
await ta("J3 켜짐이면 명시한 담당의 금지 도구", async () => {
  const w = world(true, ["refund_issue", "store_sql"]);
  assert.deepEqual(await denied("owner-a", w.d), ["refund_issue", "store_sql"]);
  assert.deepEqual(w.calls, ["on", "forbidden:owner-a"]);
  assert.deepEqual(await denied("owner-b", world(true, []).d), []);
});
await ta("J4 스위치 읽기가 두 번 다 던지면 던진다(표를 읽지 않는다) · 표 읽기가 던져도 던진다", async () => {
  const w = world(new Error("읽기 실패"));
  await assert.rejects(() => denied("owner-a", w.d), /읽기 실패/);
  assert.deepEqual(w.calls, ["on", "on"]);
  const t = world(true, new Error("표 읽기 실패"));
  await assert.rejects(() => denied("owner-a", t.d), /표 읽기 실패/);
  assert.deepEqual(t.calls, ["on", "forbidden:owner-a"]);
});
await ta("J5 스위치 읽기가 한 번 던지고 다음에 답하면 그 답을 쓴다 · 세 번은 읽지 않는다", async () => {
  const flaky = (answer: boolean) => {
    const calls: string[] = []; let n = 0;
    return { calls, d: { on: async () => { calls.push("on"); if (++n === 1) throw new Error("잠깐의 읽기 실패"); return answer; }, byAgent: async (appId: string) => { calls.push(`forbidden:${appId}`); return ["refund_issue"]; } } };
  };
  const off = flaky(false);
  assert.deepEqual(await denied("owner-a", off.d), []);
  assert.deepEqual(off.calls, ["on", "on"]);
  const on = flaky(true);
  assert.deepEqual(await denied("owner-a", on.d), ["refund_issue"]);
  assert.deepEqual(on.calls, ["on", "on", "forbidden:owner-a"]);
});

console.log(`# ${pass} pass`);
