// 셸이 앱마다 물어보는 선언 둘(builtin-decl.ts) — 앱 아이콘과 «제 머리줄이 있나».
//  표: 앱의 종류(기본 · 워크스페이스가 고친 기본 · 구성원이 만든 앱) × 제 판의 선언(있음 · 없음 · 틀림) → 무엇이 나오나.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { appIconOf, ownHeaderOf } from "./builtin-decl.js";
import { builtinAppsRoot, setBuiltinAppsRootForTest } from "./builtin-root.js";
import { appIconSpecOf } from "./manifest.js";

const OURS = { path: "M4 4h16v16H4z", color: "#B0323F", color_dark: "#E8737F" };
const MINE = { path: "M3 3h18v18H3z", color: "#112233" };
const release = (id: string, manifest: unknown): void => {
  mkdirSync(path.join(root, id), { recursive: true });
  writeFileSync(path.join(root, id, "lively-app.json"), typeof manifest === "string" ? manifest : JSON.stringify(manifest));
};
const root = mkdtempSync(path.join(tmpdir(), "builtin-decl-"));
release("deck", { id: "deck", icon: OURS, web: { own_header: true } });
release("plain", { id: "plain" });
release("broken", "{ 이것은 JSON 이 아니다");
test.before(() => setBuiltinAppsRootForTest(root));
test.after(() => { setBuiltinAppsRootForTest(null); rmSync(root, { recursive: true, force: true }); });

const builtin = (id: string, manifest: unknown = {}, more: object = {}) => ({ id, source: { kind: "builtin", ...more }, manifest });
const member = (id: string, manifest: unknown = {}) => ({ id, source: { kind: "inline" }, manifest });
const ours = appIconSpecOf({ icon: OURS });
const mine = appIconSpecOf({ icon: MINE });

test("B1 기본 앱 — 제 판에 적힌 선언이 나온다", () => {
  assert.deepEqual(appIconOf(builtin("deck", { icon: OURS })), ours);
  assert.equal(ownHeaderOf(builtin("deck", { web: { own_header: true } })), true);
});

test("B2 워크스페이스가 고친 기본 앱 — 갈라진 뒤에 릴리스가 더한 선언도 나온다", () => {
  const old = builtin("deck", { id: "deck", version: "3.2.4" }, { overrides_builtin: true, builtin_id: "deck" });
  assert.deepEqual(appIconOf(old), ours);
  assert.equal(ownHeaderOf(old), true);
});

test("B3 구성원이 앱빌더에서 고른 아이콘이 릴리스의 아이콘보다 먼저다", () => {
  assert.deepEqual(appIconOf(builtin("deck", { icon: MINE }, { overrides_builtin: true, builtin_id: "deck" })), mine);
});

test("B4 틀린 아이콘 선언은 없는 것과 같다 — 릴리스의 아이콘으로", () => {
  assert.deepEqual(appIconOf(builtin("deck", { icon: { path: "<script>", color: "red" } })), ours);
});

test("B5 구성원이 만든 앱 — 제 아이콘은 쓰고, 이름이 기본 앱과 같아도 릴리스에서 받아 오지 않는다", () => {
  assert.deepEqual(appIconOf(member("memo", { icon: MINE })), mine);
  assert.equal(appIconOf(member("deck")), null);
});

test("B6 구성원이 만든 앱은 own_header 를 적어도 셸의 머리줄을 치우지 못한다", () => {
  assert.equal(ownHeaderOf(member("memo", { web: { own_header: true } })), false);
  assert.equal(ownHeaderOf(member("deck", { web: { own_header: true } })), false);
});

test("B7 고친 판이 own_header 를 더해도 릴리스가 선언하지 않았으면 받지 않는다", () => {
  assert.equal(ownHeaderOf(builtin("plain", { web: { own_header: true } }, { overrides_builtin: true, builtin_id: "plain" })), false);
});

test("B8 선언이 없거나 · 릴리스에 없거나 · 매니페스트가 깨졌으면 없는 것이다(던지지 않는다)", () => {
  for (const id of ["plain", "gone", "broken"]) {
    assert.equal(appIconOf(builtin(id)), null, id);
    assert.equal(ownHeaderOf(builtin(id)), false, id);
  }
  assert.equal(appIconOf({ id: "deck", source: null, manifest: null }), null);
});

test("B9 갈라진 뿌리의 이름이 경로로 새지 않는다 — 앱 이름으로 돌아간다", () => {
  assert.deepEqual(appIconOf(builtin("deck", {}, { builtin_id: "../../secret" })), ours);
});

test("B10 장표 수정 — 셸이 이름으로 알던 그림과 머리줄 규칙이 매니페스트에 있다", () => {
  setBuiltinAppsRootForTest(null);
  try {
    const manifest = JSON.parse(readFileSync(path.join(builtinAppsRoot(), "deck-edit", "lively-app.json"), "utf8"));
    assert.deepEqual(appIconSpecOf(manifest), appIconOf(builtin("deck-edit")));
    assert.ok(appIconSpecOf(manifest));
    assert.equal(ownHeaderOf(builtin("deck-edit")), true);
  } finally { setBuiltinAppsRootForTest(root); }
});
