// 워크스페이스 스위치에 묶인 도구(#5827) — 도구 후보 보관소(mcp-surface)의 판정 셋: 지금 꺼진 도구 · 세션 도구의 덮어쓰기 · 보여 주는 후보.
//  실제 스위치(DB)와 실제 세션의 도구 목록 · 관리 화면의 목록으로 도는 것은 실제 Postgres 시험(capabilities/record-switch.pg-test.mjs W4 · W6 · W12 · W13 · W17)이 본다.
//  이게 틀리면: 꺼진 워크스페이스의 세션에 써 보지 않은 도구가 실리거나, 켠 워크스페이스에서 관리자가 따로 꺼 둔 도구가 되살아나거나, 스위치 읽기 한 번의 실패가 도구 목록 전체를 넘어뜨린다.
//
//  사양 엣지 표(행 = 단언 하나 이상)
//   N0 묶음이 하나도 없음 — 꺼진 도구 없음 · 후보 전부
//   N1 묶음이 켜져 있음 — 그 도구는 꺼진 것이 아니다
//   N2 묶음이 꺼져 있음 — 그 도구 전부가 꺼진 것이다
//   N3 스위치 읽기가 던짐 — 꺼진 것으로 본다(던지지 않는다)
//   N4 스위치가 true 가 아닌 값(1 · "true" · undefined)을 답함 — 꺼진 것으로 본다
//   N5 묶음 둘 — 하나는 켜지고 하나는 꺼짐: 꺼진 쪽의 도구만
//   N6 스위치는 부를 때마다 묻는다(답이 바뀌면 결과도 바뀐다 — 워크스페이스마다 답이 다르다)
//   W18 꺼진 도구 있음 + 덮어쓰기 없음 — 그 도구 전부 «꺼짐» 인 덮어쓰기
//   W19 꺼진 도구 없음 — 받은 덮어쓰기 그대로(같은 것 · 없으면 없음)
//   W20 꺼진 도구 있음 + 다른 도구의 덮어쓰기 — 그것은 남고 꺼진 도구만 더해진다 · 관리자가 켜 둔 것도 꺼진다 · 받은 Map 은 그대로다
//   C1 보여 주는 후보 — 꺼진 도구만 빠지고 순서는 그대로 · 꺼진 것이 없으면 전부
//   C2 이름이 빌트인의 것인가(isBuiltinToolName)는 스위치와 무관하다 — 꺼진 도구의 이름도 빌트인의 것이다
import assert from "node:assert/strict";
import { addToolGate, gatedOffToolNames, isBuiltinToolName, liveToolCandidates, setToolCandidates, withToolsOff, type ToolCandidate } from "./mcp-surface.js";

let pass = 0;
const t = async (name: string, fn: () => void | Promise<void>): Promise<void> => {
  try { await fn(); } catch (e) { console.log(`not ok  ${name}`); throw e; }
  pass++;
  console.log(`ok  ${name}`);
};
const cand = (name: string): ToolCandidate => ({ name, title: name, description: "", defaultExposed: true, kind: "capability" });
setToolCandidates(["knowledge_search", "goal_get", "whoami", "decision_record", "beta_tool"].map(cand));
const names = async (): Promise<string[]> => (await liveToolCandidates()).map((c) => c.name);

await t("N0 묶음이 하나도 없으면 꺼진 도구가 없고 후보는 전부다", async () => {
  assert.deepEqual([...(await gatedOffToolNames())], []);
  assert.deepEqual(await names(), ["knowledge_search", "goal_get", "whoami", "decision_record", "beta_tool"]);
});

//  묶음 A(기록 도구 둘) — 답을 시험이 바꾼다. 묶음은 한 번 걸면 내릴 수 없으므로(제품에도 내리는 길이 없다) 차례대로 건다.
let answerA: unknown = true, askedA = 0;
addToolGate(["goal_get", "decision_record"], async () => { askedA++; if (answerA instanceof Error) throw answerA; return answerA as boolean; });

await t("N1 묶음이 켜져 있으면 그 도구는 꺼진 것이 아니다", async () => {
  answerA = true;
  assert.deepEqual([...(await gatedOffToolNames())], []);
  assert.deepEqual(await names(), ["knowledge_search", "goal_get", "whoami", "decision_record", "beta_tool"]);
});
await t("N2 묶음이 꺼져 있으면 그 도구 전부가 꺼진 것이다", async () => {
  answerA = false;
  assert.deepEqual([...(await gatedOffToolNames())].sort(), ["decision_record", "goal_get"]);
});
await t("N3 스위치 읽기가 던지면 꺼진 것으로 본다 — 던지지 않는다", async () => {
  answerA = new Error("읽기 실패");
  assert.deepEqual([...(await gatedOffToolNames())].sort(), ["decision_record", "goal_get"]);
  assert.deepEqual(await names(), ["knowledge_search", "whoami", "beta_tool"]);
});
await t("N4 스위치가 true 가 아닌 값을 답하면 꺼진 것으로 본다", async () => {
  for (const v of [1, "true", undefined, null, {}]) { answerA = v; assert.equal((await gatedOffToolNames()).size, 2, String(v)); }
});
await t("N6 스위치는 부를 때마다 묻는다 — 답이 바뀌면 결과도 바뀐다", async () => {
  const before = askedA;
  answerA = false; assert.equal((await gatedOffToolNames()).size, 2);
  answerA = true; assert.equal((await gatedOffToolNames()).size, 0);
  assert.equal(askedA, before + 2);
});

let answerB = false;
addToolGate(["beta_tool"], async () => answerB);
await t("N5 묶음 둘 — 꺼진 쪽의 도구만 꺼진 것이다", async () => {
  answerA = true; answerB = false;
  assert.deepEqual([...(await gatedOffToolNames())], ["beta_tool"]);
  answerA = false; answerB = true;
  assert.deepEqual([...(await gatedOffToolNames())].sort(), ["decision_record", "goal_get"]);
  answerA = false; answerB = false;
  assert.deepEqual([...(await gatedOffToolNames())].sort(), ["beta_tool", "decision_record", "goal_get"]);
});

await t("C1 보여 주는 후보 — 꺼진 도구만 빠지고 순서는 그대로 · 꺼진 것이 없으면 전부", async () => {
  answerA = false; answerB = true;
  assert.deepEqual(await names(), ["knowledge_search", "whoami", "beta_tool"]);
  answerA = true; answerB = true;
  assert.deepEqual(await names(), ["knowledge_search", "goal_get", "whoami", "decision_record", "beta_tool"]);
});
await t("C2 이름이 빌트인의 것인가는 스위치와 무관하다", () => {
  answerA = false;
  assert.equal(isBuiltinToolName("goal_get"), true);
  assert.equal(isBuiltinToolName("없는_도구"), false);
});

const OFF = new Set(["goal_get", "goal_propose", "decision_record"]);
await t("W18 꺼진 도구 있음 + 덮어쓰기 없음 — 그 도구 전부 «꺼짐» 인 덮어쓰기", () => {
  assert.deepEqual([...(withToolsOff(undefined, OFF) ?? [])], [["goal_get", false], ["goal_propose", false], ["decision_record", false]]);
});
await t("W19 꺼진 도구 없음 — 받은 덮어쓰기 그대로(같은 것 · 없으면 없음)", () => {
  const given = new Map([["goal_get", false], ["knowledge_search", false]]);
  assert.equal(withToolsOff(given, new Set()), given);
  assert.equal(withToolsOff(undefined, new Set()), undefined);
});
await t("W20 꺼진 도구 있음 + 다른 도구의 덮어쓰기 — 그것은 남고 꺼진 도구만 더해진다 · 켜 둔 것도 꺼진다 · 받은 Map 은 그대로다", () => {
  const given = new Map([["knowledge_search", false], ["project_delete_v6", true], ["goal_get", true]]);
  const out = withToolsOff(given, OFF);
  assert.deepEqual(Object.fromEntries(out ?? []), { knowledge_search: false, project_delete_v6: true, goal_get: false, goal_propose: false, decision_record: false });
  assert.deepEqual([...given], [["knowledge_search", false], ["project_delete_v6", true], ["goal_get", true]]);
  assert.notEqual(out, given);
});

console.log(`# ${pass} pass`);
