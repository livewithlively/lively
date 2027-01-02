import assert from "node:assert/strict";
import test from "node:test";
import { PRODUCT_PACKAGES, packageOf, newWorkspacePackages } from "./product-packages.js";

test("새 웍스에는 필수 세 앱과 기본 네 앱을 설치하며 앱빌더만 선택이다", () => {
  assert.deepEqual(newWorkspacePackages().map(p => p.key), ["company-brain", "agent-record", "projects", "connect", "dashboard", "learn", "browser"]);
  assert.equal(PRODUCT_PACKAGES.filter(p => p.install === "required").length, 3);
  assert.deepEqual(PRODUCT_PACKAGES.filter(p => p.install === "optional").map(p => p.key), ["builder"]);
  assert.equal(packageOf({kind:"builtin",id:"passwords"})?.key, "browser");
  for (const id of ["works", "previews", "settings"]) assert.equal(packageOf({ kind: "builtin", id }), undefined);
});

test("기본 앱의 등록 키와 옛 화면 주소는 각각 한 앱에만 속한다", () => {
  const keys = PRODUCT_PACKAGES.flatMap(p => [p.key, ...p.aliases]);
  const routes = PRODUCT_PACKAGES.flatMap(p => p.routes);
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(new Set(routes).size, routes.length);
  assert.equal(packageOf({ kind: "screen", id: "agents" })?.key, "agent-record");
  assert.equal(packageOf({ kind: "screen", id: "knowledge" })?.key, "company-brain");
  assert.equal(packageOf({ kind: "builtin", id: "agile" })?.key, "projects");
  for (const p of PRODUCT_PACKAGES) {
    for (const id of [p.key, ...p.aliases]) assert.equal(packageOf({ kind: "builtin", id }), p);
    for (const id of p.routes) assert.equal(packageOf({ kind: "screen", id }), p);
  }
});

test("같은 이름으로 설치한 고객 앱에 기본 앱의 소유권이 생기지 않는다", () => {
  for (const id of ["agents", "agent-record", "knowledge", "projects2", "agile", "browser", "toString"]) {
    assert.equal(packageOf({ kind: "custom", id }), undefined);
  }
});

test("모르는 이름과 여러 앱이 쓰는 옛 휴지통에 담당을 지어내지 않는다", () => {
  for (const id of ["", "__proto__", "trash"]) {
    assert.equal(packageOf({ kind: "builtin", id }), undefined);
    assert.equal(packageOf({ kind: "screen", id }), undefined);
  }
  assert.equal(packageOf({ kind: "builtin", id: "agents" }), undefined);
});
