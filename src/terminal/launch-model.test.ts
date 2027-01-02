// #6830 — 세션을 띄울 모델과 추론강도(launch-model.ts). 이름에 버전이 없거나 그 버전이 이미 없어졌을 수 있다.
//  지키는 것: 사람이 고른 살아 있는 버전은 바꾸지 않는다. 도구가 모르는 이름을 넘기지 않는다. 살아 있는 대화에는 손대지 않는다.
//  표의 행 = 아래 시험(E1~E22). 고른 것 × 이어 여는 대화가 마지막에 쓴 것 × 그 자리의 목록. 저장해 둔 값은 새로 고른 값과 달리 거절하지 않는다.
import assert from "node:assert/strict";
import test from "node:test";
import { HARNESSES } from "./catalog.js";
import { checkModel, settleModel, type ModelPick } from "./launch-model.js";
import type { ModelMenu } from "./harness-models.js";

const of = (key: string) => HARNESSES.find((h) => h.key === key)!, codex = of("codex");
const ALL = ["low", "medium", "high", "xhigh", "max", "ultra"];
const has = (...models: string[]): ModelMenu => ({ models, efforts: Object.fromEntries(models.map((m) => [m, m.endsWith("luna") ? ALL.slice(0, 5) : ALL])) });
const NOW = has("gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.1-sol", "gpt-6.1-terra", "gpt-6-luna");
const pick = (model = "", effort = ""): ModelPick => ({ model, effort });
/** 검사를 지나 띄울 값 — createSession 과 같은 순서다. */
const go = (asked: ModelPick, menu: ModelMenu | null, last: ModelPick | null = null, h = codex, saved = false): ModelPick => settleModel(h, checkModel(h, asked, menu, saved), last, menu);
const reopen = (asked: ModelPick, menu: ModelMenu | null, h = codex): ModelPick => go(asked, menu, null, h, true);

test("E1 · E2 · E3 ★ 계열과 없어진 버전은 가장 새 것으로, 살아 있는 버전은 그대로 뜬다", () => {
  assert.deepEqual(go(pick("gpt-sol", "medium"), NOW), pick("gpt-6.2-sol", "medium"));
  assert.deepEqual(go(pick("gpt-6.1-sol", "high"), NOW), pick("gpt-6.1-sol", "high"), "🔴 사람이 고른 버전을 바꿨다");
  assert.deepEqual(go(pick("gpt-5.6-sol"), NOW), pick("gpt-6.2-sol"));
  assert.deepEqual(go(pick("gpt-6.3-astra"), NOW), pick("gpt-6.3-astra"), "카탈로그에 없어도 그 컴퓨터가 알면 뜬다");
});
test("E4 · E5 ★ 목록을 모르면 계열 이름은 넘기지 않고, 버전이 든 이름은 도구에 맡긴다", () => {
  for (const none of [null, { models: [], efforts: {} }]) {
    assert.deepEqual(go(pick("gpt-sol", "medium"), none), pick("", "medium"), "🔴 도구가 모르는 이름을 넘겼다");
    assert.deepEqual(go(pick("gpt-5.6-sol"), none), pick("gpt-5.6-sol"));
  }
  assert.deepEqual(go(pick("gpt-sol", "ultra"), has("gpt-6-luna")), pick("", "ultra"), "그 계열이 통째로 없다");
});
test("E6 강도만 고르면 모델은 정하지 않는다", () => {
  for (const menu of [null, NOW]) assert.deepEqual(go(pick("", "high"), menu), pick("", "high"));
  assert.deepEqual(go(pick(), NOW), pick());
});
test("E7 · E8 그 모델이 받지 않는 강도와 모르는 이름은 400 이다", () => {
  const no = (asked: ModelPick, menu: ModelMenu | null, why: RegExp, h = codex) => assert.throws(() => checkModel(h, asked, menu), (e: { status?: number; message: string }) => e.status === 400 && why.test(e.message), JSON.stringify(asked));
  no(pick("gpt-6-luna", "ultra"), NOW, /gpt-6-luna 모델은 ultra/);
  no(pick("gpt-luna", "ultra"), NOW, /gpt-6-luna 모델은 ultra/);
  no(pick("gpt-luna", "ultra"), null, /gpt-luna 모델은 ultra/);
  no(pick("gpt-5.6-luna", "ultra"), null, /ultra/);
  for (const model of ["gpt-7-nova", "opus", "constructor", "__proto__", "gpt-6.2-sol;id"]) for (const menu of [null, NOW]) no(pick(model), menu, /모델 값이 허용 목록에 없습니다/);
  no(pick("gpt-sol", "bogus"), NOW, /bogus/); no(pick("", "bogus"), NOW, /추론강도.*허용 목록에 없습니다/);
  no(pick("opus", "ultra"), null, /추론강도.*허용 목록에 없습니다/, of("claude"));
  no(pick("", "high"), null, /허용 목록에 없습니다/, of("opencode"));
  assert.doesNotThrow(() => checkModel(codex, pick("gpt-9-sol", "hyper"), { models: ["gpt-9-sol"], efforts: { "gpt-9-sol": ["hyper"] } }), "새 강도도 그 컴퓨터가 안다면 받는다");
});
test("E9 ★ 이어 여는 대화의 모델이 살아 있으면 아무것도 정하지 않는다", () => {
  assert.deepEqual(go(pick(), NOW, pick("gpt-6.1-sol", "low")), pick());
  assert.deepEqual(go(pick("", "high"), NOW, pick("gpt-6.1-sol", "low")), pick("", "high"), "고른 강도는 싣는다");
  assert.deepEqual(go(pick(), null, pick("gpt-5.6-sol", "low")), pick(), "목록을 모르면 손대지 않는다");
  for (const last of [null, pick(), pick("", "low")]) assert.deepEqual(go(pick(), NOW, last), pick(), "마지막 모델을 모른다");
});
test("E10 · E11 · E12 ★ 그 모델이 없어졌으면 같은 계열로 잇고 쓰던 강도를 지킨다", () => {
  assert.deepEqual(go(pick(), NOW, pick("gpt-5.6-sol", "xhigh")), pick("gpt-6.2-sol", "xhigh"));
  assert.deepEqual(go(pick(), NOW, pick("gpt-5.6-terra", "max")), pick("gpt-6.1-terra", "max"));
  assert.deepEqual(go(pick(), NOW, pick("gpt-5.6-sol", "minimal")), pick("gpt-6.2-sol"), "🔴 새 모델이 모르는 강도 때문에 열리지 않는다");
  assert.deepEqual(go(pick(), { models: ["gpt-6.2-sol"], efforts: {} }, pick("gpt-5.6-sol", "minimal")), pick("gpt-6.2-sol"), "강도 목록이 없으면 카탈로그로 본다");
  assert.deepEqual(go(pick("", "high"), NOW, pick("gpt-5.6-sol", "xhigh")), pick("gpt-6.2-sol", "high"), "고른 강도가 먼저다");
  assert.deepEqual(go(pick("", "ultra"), NOW, pick("gpt-5.4-luna", "low")), pick("gpt-6-luna", "low"), "고른 강도를 새 모델이 받지 않으면 쓰던 강도로");
});
test("E13 고른 모델이 대화의 모델보다 먼저다", () => {
  assert.deepEqual(go(pick("gpt-6.1-terra", "high"), NOW, pick("gpt-5.6-sol", "low")), pick("gpt-6.1-terra", "high"));
});
test("E14 이름을 스스로 푸는 하네스는 적힌 그대로다", () => {
  assert.deepEqual(go(pick("opus", "high"), null, null, of("claude")), pick("opus", "high"));
});
test("E15 이어 여는 대화의 계열이 통째로 없어졌으면 정하지 않는다", () => {
  assert.deepEqual(go(pick(), has("gpt-6-luna"), pick("gpt-5.6-sol", "low")), pick());
});

const agy = of("antigravity"), GEMINI: ModelMenu = { models: ["gemini-helium-high", "gemini-4-hydrogen-high"], efforts: {} };
test("E16 · E17 ★ 저장해 둔 모델의 계열이 없어졌으면 모델 없이 연다. 목록을 모르면 적힌 그대로다", () => {
  assert.deepEqual(reopen(pick("gemini-3.8-flash-high"), GEMINI, agy), pick(), "🔴 없는 모델로 띄운다");
  assert.deepEqual(reopen(pick("gemini-3.8-hydrogen-high"), GEMINI, agy), pick("gemini-4-hydrogen-high"), "계열이 살아 있으면 새 것으로");
  assert.deepEqual(reopen(pick("gpt-5-nova", "high"), NOW), pick("", "high"), "강도는 지킨다");
  for (const none of [null, { models: [], efforts: {} }]) assert.deepEqual(reopen(pick("gemini-3.8-flash-high"), none, agy), pick("gemini-3.8-flash-high"));
});
test("E18 · E19 ★ 저장해 둔 값에서 받을 수 없는 것만 뺀다 — 그 세션은 다시 열린다", () => {
  for (const model of ["gpt-6.2-sol;id", "a b", "--help", "x".repeat(80), "x\n/quit"]) for (const menu of [null, NOW]) assert.deepEqual(reopen(pick(model, "high"), menu), pick("", "high"), model);
  assert.deepEqual(reopen(pick("gpt-6.2-sol", "bogus"), NOW), pick("gpt-6.2-sol"));
  assert.deepEqual(reopen(pick("gpt-5.6-luna", "ultra"), NOW), pick("gpt-6-luna"), "새 버전이 받지 않는 강도");
  assert.deepEqual(reopen(pick("claude-nope-1", "high"), null, of("claude")), pick("", "high")); assert.deepEqual(reopen(pick("opus", "bogus"), null, of("claude")), pick("opus"));
  assert.deepEqual(reopen(pick("gpt-6.1-sol", "low"), NOW), pick("gpt-6.1-sol", "low"), "멀쩡한 값은 그대로");
});
const DAY = 24 * 60 * 60_000, OLD = has("gpt-5.6-sol", "gpt-5.6-terra");
test("E20 · E22 ★ 프로그램에 든 목록과 묵은 목록은 그 뒤에 나온 모델을 모른다 — 거기 없다고 없어진 것이 아니다", () => {
  for (const [why, old] of [["프로그램에 든 목록", { ...OLD, builtin: true }], ["하루 된 목록", { ...OLD, at: Date.now() - DAY }], ["때를 알 수 없이 오래된 목록", { ...OLD, at: 1 }]] as Array<[string, ModelMenu]>) {
    for (const how of [go, reopen]) assert.deepEqual(how(pick("gpt-7-sol", "high"), old), pick("gpt-7-sol", "high"), `🔴 ${why} — 새로 나온 모델을 옛 것으로 바꿨다`);
    assert.deepEqual(reopen(pick("gpt-6-luna", "high"), old), pick("gpt-6-luna", "high"), `🔴 ${why} — 새로 생긴 계열을 지웠다`);
    assert.deepEqual(go(pick(), old, pick("gpt-7-sol", "low")), pick(), `${why} — 이어 여는 대화의 모델도 손대지 않는다`);
    assert.deepEqual(go(pick("gpt-5.4-sol"), old), pick("gpt-5.6-sol"), `${why} — 그 목록보다 오래된 버전이 없으면 없어진 것이다`);
    assert.deepEqual(go(pick(), old, pick("gpt-5.4-sol", "low")), pick("gpt-5.6-sol", "low"), why);
    assert.deepEqual(go(pick("gpt-sol"), old), pick("gpt-5.6-sol"), why); assert.deepEqual(go(pick("gpt-luna"), old), pick(), why);
  }
  for (const at of [undefined, Date.now() - DAY + 60_000]) {
    const now: ModelMenu = { ...OLD, at };
    assert.deepEqual(reopen(pick("gpt-7-sol", "high"), now), pick("gpt-5.6-sol", "high"), "하루가 안 된 목록에 없으면 이 계정이 쓸 수 없는 모델이다");
    assert.deepEqual(reopen(pick("gpt-6-luna", "high"), now), pick("", "high"));
  }
});
test("E21 ★ 새로 고른 값도 서버의 목록에 계열이 없으면 정하지 않는다 — 여는 일은 막지 않는다", () => {
  for (const model of ["gpt-luna", "gpt-5.6-luna"]) assert.deepEqual(go(pick(model, "high"), has("gpt-6.2-sol")), pick("", "high"), model);
});
