import test from "node:test";
import assert from "node:assert/strict";
import { packageOf, registeredProduct } from "./product-packages.js";

const row = (id: string, origin = "builtin", enabled = true, status = "active") =>
  ({ id, source: { kind: origin }, status, enabled, version: "1.2.3" });
const product = (id: string) => packageOf({ kind: "screen", id })!;

test("기본 앱은 현재 화면을 맡은 실제 등록과 연결한다", () => {
  const rows = ["learn", "sources", "taxonomy", "distill", "agile", "agent-record", "archive", "browser"].map(id => row(id));
  for (const [screen, record] of [
    ["system", "learn"], ["projects2", "agile"], ["agile", "agile"], ["knowledge", "sources"],
    ["taxonomy", "taxonomy"], ["sessions", "agent-record"], ["archive", "archive"], ["browser", "browser"],
  ]) assert.equal(registeredProduct(product(screen), screen, rows)?.id, record);
});

test("명시한 화면의 꺼짐이나 설치 실패를 다른 화면의 활성 상태로 가리지 않는다", () => {
  const rows = [row("taxonomy", "builtin", false), row("sources"), row("distill", "builtin", true, "failed")];
  assert.equal(registeredProduct(product("taxonomy"), "taxonomy", rows)?.enabled, false);
  assert.equal(registeredProduct(product("knowledge"), "knowledge", rows)?.id, "sources");
  const primary = row("company-brain", "builtin", true, "failed");
  assert.equal(registeredProduct(product("knowledge"), "knowledge", [...rows, primary])?.status, "failed");
});

test("같은 이름의 고객 앱으로 대체하지 않고 등록한 수정판을 읽는다", () => {
  const override = { ...row("agile"), source: { kind: "builtin", overrides_builtin: true } };
  assert.equal(registeredProduct(product("projects2"), "projects2", [row("projects", "inline"), override]), override);
  assert.equal(registeredProduct(product("browser"), "browser", [row("browser", "inline")]), null);
});
