// #5962 화면의 모델 칸(web/lib/model-menu)과 서버의 검사(src/terminal/harness-models)가 **같은 규칙**인가 — 같은 표로 돌린다.
//
//  원준 2026-12-06 «맥미니 기준 또 안뜬다 6.2sol». 화면은 config 가 준 그 컴퓨터의 목록(nodes[].models · central.models)으로 모델 칸을
//   그리고, 서버는 같은 목록으로 세션 만들기·전환을 받는다. 둘이 갈리면 «칸에는 있는데 고르면 400» 이나 «받아 주는데 칸에 없다» 가 된다.
//  엣지 표
//   M1 메뉴 입히기 — 화면 사본과 서버 정본이 같은 값(바꿈 · 강도 덮기 · 없음/빈 메뉴 → 그대로 · 모델 칸 없는 하네스)
//   M2 어느 컴퓨터의 목록인가 — 노드 id 면 그 노드(없거나 보고 없음 → null) · '' 면 중앙 · 그 하네스 키만
// 실행: npm run build 뒤 — 러너 `node scripts/run-tests.mjs --build`(화면 모듈은 public/app, 서버 모듈은 dist).
import { strict as assert } from "node:assert";
import test from "node:test";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const web = await import(pathToFileURL(path.join(ROOT, "public/app/lib/model-menu.js")).href);
const srv = await import(pathToFileURL(path.join(ROOT, "dist/terminal/harness-models.js")).href);
const { HARNESSES } = await import(pathToFileURL(path.join(ROOT, "dist/terminal/catalog.js")).href);

const ALL = ["low", "medium", "high", "xhigh", "max", "ultra"];
const MENUS = [
  null, undefined, { models: [], efforts: {} },
  { models: ["gpt-6.2-sol"], efforts: { "gpt-6.2-sol": ALL } },
  { models: ["gpt-6.2-sol", "gpt-6-sol"], efforts: { "gpt-6-sol": ["low"] } },
  { models: ["gpt-7"], efforts: {} },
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
