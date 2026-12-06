// #5962 그 컴퓨터의 codex 모델 목록 — 사양 기반 엣지 표 + 배선 가드.
//
//  원준 2026-12-06 «맥미니 기준 또 안뜬다 6.2sol». 카탈로그(손으로 적는 표)가 새 모델마다 뒤처졌다 — 그 컴퓨터의 codex 가 받아 둔
//   models_cache.json 을 쓴다(harness-models.ts 머리말). 이 판정이 틀렸을 때 나는 일:
//   🔴 고르는 모델이 빠진다(맥미니에 6.2-sol 이 있는데 칸에 없다) — 이번 신고 그대로.
//   🔴 숨은 모델(gpt-reserve · codex-auto-review)이나 셸 글자가 든 값이 칸에 뜨고 `--model <v>` argv 로 나간다.
//   🔴 그 컴퓨터의 codex 가 모르는 모델을 계속 보여 준다(11-06 중앙 0.157.1 · gpt-6.1-sol → 매 턴 400 model_not_found).
//
//  엣지 표
//   P1 실측 꼴(0.172.0) → list 만 · priority 순 · 강도 그대로 · identity 는 안 꺼낸다
//   P2 priority 없음 → 파일 순서 · 같은 priority → 파일 순서
//   P3 깨진 JSON · models 없음 · 다 hide → null
//   P4 슬러그에 셸 글자 · 공백 · 64자 넘음 · 중복 → 버린다 · 강도도 모양만
//   C1 남의 PC 보고 거르기 — 하네스 키 모양 · 빈 메뉴 · 배열/널 · 65개째부터 버림
//   W1 메뉴 입히기 — `--model` 선택지는 '' + 그 목록(카탈로그 바꿈) · 강도는 덮기 · 다른 플래그 그대로 · 메뉴 없음/빈 메뉴 → 같은 객체
//   A1 서버 검사 — 카탈로그 ∪ 그 컴퓨터 · 둘 다 없음 → 거절 · 강도는 그 컴퓨터가 먼저
//   F1 자리 — 홈을 주면 `<홈>/.codex/models_cache.json` · 안 주면 CODEX_HOME → HOME
//   R1 읽기 — read 가 던져도 null · 메뉴는 codex 키로
//   G1~G4 배선 — 세션 만들기 · 떠 있는 세션 전환 · 노드 보고 · 게이트웨이 저장이 이 판정을 탄다
import { strict as assert } from "node:assert";
import test from "node:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  cleanModelMenu, cleanModelMenus, codexModelsCacheFile, modelAllowed, modelEfforts, parseCodexModelsCache, readModelMenus, withModelMenu,
} from "./harness-models.js";

const ALL = ["low", "medium", "high", "xhigh", "max", "ultra"];
const lv = (xs: string[]) => xs.map((effort) => ({ effort, description: effort }));
//  맥미니 ~/.codex/models_cache.json(codex-cli 0.172.0, 2026-12-06) 의 꼴 — 값은 줄였다.
const REAL = JSON.stringify({
  fetched_at: "2026-12-06T10:30:22.782485Z", etag: "W/\"x\"", client_version: "0.172.0", identity: { account: "someone@example.com" },
  models: [
    { slug: "gpt-6.2-sol", visibility: "list", priority: 1, supported_reasoning_levels: lv(ALL), default_reasoning_level: "medium" },
    { slug: "gpt-6.1-terra", visibility: "list", priority: 3, supported_reasoning_levels: lv(ALL) },
    { slug: "gpt-reserve", visibility: "hide", priority: 5, supported_reasoning_levels: lv(ALL.slice(0, 5)) },
    { slug: "gpt-6.1-sol", visibility: "list", priority: 2, supported_reasoning_levels: lv(ALL) },
    { slug: "gpt-6-luna", visibility: "list", priority: 6, supported_reasoning_levels: lv(ALL.slice(0, 5)) },
    { slug: "codex-auto-review", visibility: "hide", priority: 10, supported_reasoning_levels: lv(ALL.slice(0, 5)) },
  ],
});

test("[P1] 실측 꼴 — 고르는 모델만 priority 순, 강도 그대로, 계정 값은 안 꺼낸다", () => {
  const m = parseCodexModelsCache(REAL)!;
  assert.deepEqual(m.models, ["gpt-6.2-sol", "gpt-6.1-sol", "gpt-6.1-terra", "gpt-6-luna"]);
  assert.deepEqual(m.efforts["gpt-6.2-sol"], ALL);
  assert.deepEqual(m.efforts["gpt-6-luna"], ["low", "medium", "high", "xhigh", "max"]);
  assert.equal(m.efforts["gpt-reserve"], undefined);
  assert.doesNotMatch(JSON.stringify(m), /someone|example\.com|etag|0\.172/);
});

test("[P2] priority 가 없거나 같으면 파일 순서", () => {
  const j = (models: unknown[]) => JSON.stringify({ models });
  assert.deepEqual(parseCodexModelsCache(j([{ slug: "b", visibility: "list" }, { slug: "a", visibility: "list" }]))!.models, ["b", "a"]);
  assert.deepEqual(parseCodexModelsCache(j([{ slug: "b", visibility: "list", priority: 2 }, { slug: "a", visibility: "list", priority: 2 }, { slug: "c", visibility: "list", priority: 1 }]))!.models, ["c", "b", "a"]);
  assert.deepEqual(parseCodexModelsCache(j([{ slug: "x", visibility: "list" }, { slug: "y", visibility: "list", priority: 9 }]))!.models, ["y", "x"], "priority 없는 것은 뒤로");
});

test("[P3] 못 읽으면 null — 카탈로그로 물러난다", () => {
  for (const t of [null, undefined, "", "{", "[]", "null", JSON.stringify({}), JSON.stringify({ models: "x" }),
    JSON.stringify({ models: [{ slug: "gpt-reserve", visibility: "hide" }] }), JSON.stringify({ models: [{ visibility: "list" }] })]) {
    assert.equal(parseCodexModelsCache(t as string), null, String(t));
  }
});

test("[P4] 슬러그·강도는 모양만 믿는다 — argv 로 나가는 값이다", () => {
  const bad = ["gpt;rm -rf ~", "gpt 6", "$(id)", "-x", "a".repeat(65), "", "../x"];
  const m = parseCodexModelsCache(JSON.stringify({ models: [
    ...bad.map((slug) => ({ slug, visibility: "list" })),
    { slug: "gpt-6.2-sol", visibility: "list", supported_reasoning_levels: [{ effort: "high" }, { effort: "UL TRA" }, { effort: 3 }, { effort: "high" }, null] },
    { slug: "gpt-6.2-sol", visibility: "list" },
  ] }))!;
  assert.deepEqual(m.models, ["gpt-6.2-sol"]);
  assert.deepEqual(m.efforts["gpt-6.2-sol"], ["high"]);
});

test("[C1] 남의 PC 가 보낸 묶음 거르기", () => {
  assert.equal(cleanModelMenus(null), null);
  assert.equal(cleanModelMenus([]), null);
  assert.equal(cleanModelMenus({ codex: { models: [] } }), null);
  //  JSON.parse 는 "__proto__" 를 제 키로 만든다(남의 PC 가 보낸 원문 그대로) — 키 모양에서 걸러야 한다.
  assert.deepEqual(cleanModelMenus(JSON.parse('{"codex":{"models":["gpt-6.2-sol"],"efforts":{"gpt-6.2-sol":["high"],"other":["low"]}},"Bad Key":{"models":["x"]},"__proto__":{"models":["y"]}}')),
    { codex: { models: ["gpt-6.2-sol"], efforts: { "gpt-6.2-sol": ["high"] } } });
  const many = cleanModelMenu({ models: Array.from({ length: 80 }, (_, i) => `m-${i}`) })!;
  assert.equal(many.models.length, 64);
  assert.deepEqual(cleanModelMenu({ models: ["a"], efforts: { a: "high" } }), { models: ["a"], efforts: {} }, "강도가 배열이 아니면 모른다");
});

const CODEX = {
  key: "codex",
  flags: [
    { name: "--model", label: "모델", choices: ["", "gpt-6.1-sol", "gpt-6-sol"], default: "gpt-6-sol" },
    { name: "--effort", label: "추론강도", choices: ["", "low", "medium", "high", "xhigh", "max", "ultra"] },
  ],
  effortsByModel: { "gpt-6.1-sol": ALL, "gpt-6-sol": ALL },
};

test("[W1] 메뉴 입히기 — 모델 칸은 그 컴퓨터의 목록으로 바꾸고 강도는 덮는다", () => {
  const menu = { models: ["gpt-6.2-sol", "gpt-6.1-sol"], efforts: { "gpt-6.2-sol": ALL, "gpt-6.1-sol": ["low"] } };
  const h = withModelMenu(CODEX, menu);
  assert.deepEqual(h.flags[0].choices, ["", "gpt-6.2-sol", "gpt-6.1-sol"], "카탈로그에만 있는 gpt-6-sol 은 빠진다(그 컴퓨터가 모른다)");
  assert.equal(h.flags[0].default, "gpt-6-sol", "기본값 표기는 그대로 — 화면이 choices 에 없으면 안 고른다(flagDefault)");
  assert.deepEqual(h.flags[1], CODEX.flags[1]);
  assert.deepEqual(h.effortsByModel, { "gpt-6.1-sol": ["low"], "gpt-6-sol": ALL, "gpt-6.2-sol": ALL });
  assert.deepEqual(CODEX.flags[0].choices, ["", "gpt-6.1-sol", "gpt-6-sol"], "카탈로그 원본은 안 바뀐다");
  for (const m of [null, undefined, { models: [], efforts: {} }]) assert.equal(withModelMenu(CODEX, m), CODEX);
  const noModel = { key: "x", flags: [{ name: "--effort", choices: ["", "low"] }] };
  assert.equal(withModelMenu(noModel, menu), noModel, "모델 칸이 없는 하네스는 그대로");
});

test("[A1] 서버 검사 — 카탈로그 ∪ 그 컴퓨터, 강도는 그 컴퓨터가 먼저", () => {
  const menu = { models: ["gpt-6.2-sol"], efforts: { "gpt-6.2-sol": ["low", "high"] } };
  assert.equal(modelAllowed(CODEX.flags[0].choices, null, "gpt-6.2-sol"), false, "목록이 없으면 종전대로 거절");
  assert.equal(modelAllowed(CODEX.flags[0].choices, menu, "gpt-6.2-sol"), true);
  assert.equal(modelAllowed(CODEX.flags[0].choices, menu, "gpt-6-sol"), true, "카탈로그 값은 그대로 받는다");
  assert.equal(modelAllowed(CODEX.flags[0].choices, menu, "gpt-9"), false);
  assert.equal(modelAllowed(undefined, undefined, "gpt-6-sol"), false);
  assert.deepEqual(modelEfforts(CODEX.effortsByModel, menu, "gpt-6.2-sol"), ["low", "high"]);
  assert.deepEqual(modelEfforts(CODEX.effortsByModel, { models: ["gpt-6-sol"], efforts: { "gpt-6-sol": ["low"] } }, "gpt-6-sol"), ["low"]);
  assert.deepEqual(modelEfforts(CODEX.effortsByModel, null, "gpt-6-sol"), ALL);
  assert.equal(modelEfforts(CODEX.effortsByModel, menu, "gpt-9"), undefined, "둘 다 모르면 거르지 않는다");
});

test("[F1] 목록 파일 자리 — 세션이 쓰는 홈과 같은 규칙", () => {
  assert.equal(codexModelsCacheFile("/home/box_a"), path.join("/home/box_a", ".codex", "models_cache.json"));
  assert.equal(codexModelsCacheFile(undefined, { CODEX_HOME: "/c", HOME: "/h" }), path.join("/c", "models_cache.json"));
  assert.equal(codexModelsCacheFile(undefined, { HOME: "/h" }), path.join("/h", ".codex", "models_cache.json"));
});

test("[R1] 읽기 — 그 홈의 파일을 codex 키로 · 못 읽으면 null", async () => {
  const seen: string[] = [];
  assert.deepEqual(await readModelMenus(async (f) => { seen.push(f); return REAL; }, "/home/box_a"),
    { codex: parseCodexModelsCache(REAL) });
  assert.deepEqual(seen, [path.join("/home/box_a", ".codex", "models_cache.json")]);
  assert.equal(await readModelMenus(async () => { throw new Error("EACCES"); }, "/h"), null);
  assert.equal(await readModelMenus(async () => null, "/h"), null);
});

const src = (p: string): string => readFileSync(path.join(process.cwd(), p), "utf8");

test("[G1] 세션 만들기 — 모델 검사가 그 홈의 목록을 받는다(카탈로그에 없을 때만 다시 읽는다)", () => {
  const s = src("src/terminal/sessions.ts");
  assert.match(s, /await memberModelMenus\(osUser, \{ fresh: !catalogModels\?\.includes\(selectedModel\) \}\)/);
  assert.match(s, /const modelEfforts = selectedModel \? effortsFor\(harness\.effortsByModel, menu, selectedModel\) : undefined;/);
  assert.match(s, /const ok = def\.name === "--model" \? modelAllowed\(def\.choices, menu, v\) : !!def\.choices\?\.includes\(v\);/);
});

test("[G2] 떠 있는 세션 전환 — 노드면 그 노드의 보고, 중앙이면 주인 홈 · 강도 두 자리도 같은 표", () => {
  const r = src("src/terminal/routes.ts");
  assert.match(r, /const menu = await sessionModelMenu\(h\.key, nodeId, st\?\.owner, !!wantModel && !catalogModels\?\.includes\(wantModel\)\);/);
  assert.match(r, /const known = w\.axis === "model" \? modelAllowed\(choices, menu, w\.v\) : choices\.includes\(w\.v\);/);
  assert.match(r, /const ok = modelEfforts\(h\.effortsByModel, menu, wm\);/);
  assert.match(r, /const okE = f\["--model"\] \? modelEfforts\(h\.effortsByModel, menu, f\["--model"\]\) : undefined;/);
  assert.match(r, /return nodeModelMenus\(nodeId\)\?\.\[harnessKey\] \?\? null;/);
  //  생성폼 — 노드마다 · 중앙
  assert.match(r, /models: live\.get\(n\.id\)\?\.models \?\? null,/);
  assert.match(r, /central: \{ models: await centralModelsFor\(req\) \},/);
});

test("[G3] 노드 — hello 에 싣고, 파일이 바뀌면 다시 보낸다 · 끊기면 멈춘다", () => {
  const a = src("src/node/agent.ts");
  assert.match(a, /\.\.\.\(models \? \{ models \} : \{\}\),\n\s+\} satisfies NodeToGwMsg\)\);/);
  assert.match(a, /ws\.send\(JSON\.stringify\(\{ t: "models", models: m \?\? \{\} \} satisfies NodeToGwMsg\)\);/);
  assert.match(a, /if \(modelsWatch\) \{ clearInterval\(modelsWatch\); modelsWatch = null; \}/);
});

test("[G4] 게이트웨이 — hello · models 둘 다 거른 값으로 덮는다 · 새 연결은 모른다(null)에서 시작", () => {
  const g = src("src/node/registry.ts");
  assert.match(g, /c\.harnesses = nodeHarnesses\(m\.harnesses\);\n\s+c\.models = cleanModelMenus\(m\.models\);/);
  assert.match(g, /if \(m\.t === "models"\) \{\n\s+c\.models = cleanModelMenus\(m\.models\);\n\s+return;\n\s+\}/);
  assert.match(g, /harnesses: \[\.\.\.NODE_BASELINE_HARNESSES\], models: null,/);
});
