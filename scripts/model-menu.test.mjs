// #5962 화면의 모델 칸(web/lib/model-menu)과 서버의 검사(src/terminal/harness-models)가 **같은 규칙**인가 — 같은 표로 돌린다.
//
//  원준 2026-12-06 «맥미니 기준 또 안뜬다 6.2sol». 화면은 config 가 준 그 컴퓨터의 목록(nodes[].models · central.models)으로 모델 칸을
//   그리고, 서버는 같은 목록으로 세션 만들기·전환을 받는다. 둘이 갈리면 «칸에는 있는데 고르면 400» 이나 «받아 주는데 칸에 없다» 가 된다.
//  엣지 표
//   M1 메뉴 입히기 — 화면 사본과 서버 정본이 같은 값(바꿈 · 기본값 · 강도 덮기 · 없음/빈 메뉴 → 그대로 · 모델 칸 없는 하네스)
//   M2 어느 컴퓨터의 목록인가 — 노드 id 면 그 노드(없거나 보고 없음 → null) · '' 면 중앙 · 그 하네스 키만
//   M3 (#6830) 버전 없는 이름과 없어진 버전을 고르는 규칙 — 화면 사본 = 서버 정본(newestModel · 강도)
//   M4 (#6830) 기억한 모델이 이 컴퓨터에 없을 때 새 세션 칸에 고른 채 보이는 것(last-used-model)
// 실행: npm run build 뒤 — 러너 `node scripts/run-tests.mjs --build`(화면 모듈은 public/app, 서버 모듈은 dist).
import { strict as assert } from "node:assert";
import test from "node:test";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const web = await import(pathToFileURL(path.join(ROOT, "public/app/lib/model-menu.js")).href);
const { modelDefault } = await import(pathToFileURL(path.join(ROOT, "public/app/lib/last-used-model.js")).href);
const srv = await import(pathToFileURL(path.join(ROOT, "dist/terminal/harness-models.js")).href);
const line = await import(pathToFileURL(path.join(ROOT, "dist/node/model-line.js")).href);
const { HARNESSES } = await import(pathToFileURL(path.join(ROOT, "dist/terminal/catalog.js")).href);

const ALL = ["low", "medium", "high", "xhigh", "max", "ultra"];
const MENUS = [
  null, undefined, { models: [], efforts: {} },
  { models: ["gpt-6.2-sol"], efforts: { "gpt-6.2-sol": ALL } },
  { models: ["gpt-6.2-sol", "gpt-6-sol"], efforts: { "gpt-6-sol": ["low"] } },
  { models: ["gpt-7"], efforts: {} },
  { models: ["gpt-6-luna", "gpt-7-sol", "gpt-6.10-sol", "gpt-6.10-terra", "gpt-6.9-terra"], efforts: { "gpt-7-sol": ["low"] } },
  { models: ["gemini-4-hydrogen-high", "gemini-helium-low", "grok-4.6", "grok-4.5"], efforts: {} },
];

test("M1 화면 사본 = 서버 정본(실 카탈로그 하네스 전부 × 메뉴 표)", () => {
  for (const h of HARNESSES) {
    for (const m of MENUS) {
      const a = web.withModelMenu(h, m), b = srv.withModelMenu(h, m);
      assert.deepEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b)), `${h.key} × ${JSON.stringify(m)}`);
      if (!m || !m.models.length) assert.equal(a, h, `${h.key} — 메뉴가 없으면 같은 객체`);
    }
  }
  const codex = HARNESSES.find((h) => h.key === "codex");
  const got = web.withModelMenu(codex, MENUS[4]);
  assert.deepEqual(got.flags.find((f) => f.name === "--model").choices, ["", "gpt-6.2-sol", "gpt-6-sol"]);
  assert.deepEqual(got.effortsByModel["gpt-6-sol"], ["low"]);
  assert.equal(got.flags.find((f) => f.name === "--model").default, "gpt-6.2-sol", "기본값은 그 컴퓨터의 가장 새 것");
});

test("M2 어느 컴퓨터의 목록인가", () => {
  const mac = { codex: { models: ["gpt-6.2-sol"], efforts: {} } };
  const central = { codex: { models: ["gpt-6-sol"], efforts: {} } };
  const nodes = [{ id: "macmini", models: mac }, { id: "old-pc" }, { id: "null-pc", models: null }];
  assert.equal(web.menuAt(nodes, central, "macmini", "codex"), mac.codex);
  assert.equal(web.menuAt(nodes, central, "", "codex"), central.codex, "'' = 중앙");
  assert.equal(web.menuAt(nodes, central, "old-pc", "codex"), null, "구 번들(보고 없음) — 중앙 목록으로 새지 않는다");
  assert.equal(web.menuAt(nodes, central, "null-pc", "codex"), null);
  assert.equal(web.menuAt(nodes, central, "gone", "codex"), null);
  assert.equal(web.menuAt(nodes, central, "macmini", "claude"), null, "그 하네스 키만");
  assert.equal(web.menuAt(nodes, null, "", "codex"), null, "구 게이트웨이(central 없음)");
});

test("M3 ★ 버전 없는 이름과 없어진 버전 — 화면과 서버가 같은 것을 고른다. 강도도 같은 표로 본다", () => {
  const wants = ["", "gpt-sol", "gpt-luna", "gpt-terra", "gpt-6.2-sol", "gpt-5.6-sol", "gpt-9-luna", "gpt-4-nope", "gemini-hydrogen-high", "gemini-helium-low", "gemini-3.8-flash-high", "grok", "grok-3", "opus"];
  const picked = new Set();
  for (const h of HARNESSES.filter((x) => x.flags.some((f) => f.name === "--model" && f.choices))) for (const m of MENUS) for (const want of wants) {   // 고르는 모델 칸이 있는 것만
    const names = m?.models ?? [], a = web.newestModel(want, names); picked.add(a);
    assert.equal(a, line.newestModel(want, names), `${want} × ${JSON.stringify(names)}`);
    assert.deepEqual(web.modelEfforts(web.withModelMenu(h, m).effortsByModel, want), srv.modelEfforts(h.effortsByModel, m, want), `${h.key} ${want} × ${JSON.stringify(m)}`);
  }
  for (const v of ["gpt-7-sol", "gpt-6.10-terra", "gpt-6-luna", "gemini-4-hydrogen-high", "grok-4.6"]) assert.ok(picked.has(v), `${v} 를 고른 적이 없다 — 시험이 헛돈다`);
});

test("M4 ★ 기억한 버전이 이 컴퓨터에 없으면 같은 계열의 새 버전을 고른 채 보인다. 계열도 없으면 기본값이다", () => {
  const box = ["", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-luna"], def = "gpt-6.2-sol", at = (used, explicit, name = "--model") => modelDefault(box, def, name, explicit, used && { [name]: used });
  for (const [used, want, why] of [["gpt-6-luna", "gpt-6-luna", "있으면 그대로"], ["gpt-5.6-terra", "gpt-6.1-terra", "없어진 버전"], ["gpt-terra", "gpt-6.1-terra", "버전 없는 이름"], ["gpt-9-luna", "gpt-6-luna", "이 컴퓨터의 AI 가 아직 모르는 버전"], ["gpt-4-nope", def, "계열이 없다"], ["nope", def, "모르는 이름"], [undefined, def, "기억이 없다"]]) assert.equal(at(used), want, why);
  assert.equal(at(undefined, { "--model": "gpt-5.6-terra" }), "gpt-6.1-terra", "지금 칸에서 고른 것도 다른 컴퓨터로 바꾸면 같은 규칙");
  assert.equal(at("gpt-6-luna", { "--model": "" }), "", "«기본» 을 고른 것은 지킨다");
  assert.equal(modelDefault(["", "gpt-sol"], "", "--model", undefined, { "--model": "gpt-6.2-sol" }), "gpt-sol", "목록을 모르는 컴퓨터 — 계열로 보인다");
  assert.equal(modelDefault(["", "low"], "gone", "--model", undefined, { "--model": "nope" }), "", "기본값마저 없으면 비운다");
  assert.equal(modelDefault(["", "level-7", "medium"], "medium", "--effort", undefined, { "--effort": "level-6" }), "medium", "강도는 이름으로 짐작하지 않는다");
});
