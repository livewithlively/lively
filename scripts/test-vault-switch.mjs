// 기존 웍스 설정만 켜면 새 웍스에서 선택 앱이 설치되지 않는다. 관리 화면이 쓰는 같은 기능을 호출한다.
import "./test-apps-root.mjs";
import assert from "node:assert/strict";
import { registry } from "../dist/capabilities/index.js";
import { joinAppTools } from "../dist/apps/builtin-tools.js";
import { vaultAvailable } from "../dist/vault/enabled.js";

export async function switchVault(enabled) {
  if (!registry.has("org_vault_set")) await joinAppTools();
  if (enabled) assert.equal(await vaultAvailable(), false, "새 웍스에서는 관리자가 켜기 전까지 암호를 다루지 않는다");
  const admin = { userId: "pg-test", email: "pg-test@example.invalid", scopes: ["admin", "runtime", "memory"] };
  const result = await registry.get("org_vault_set").handler({ enabled }, admin, { source: "web" });
  assert.notEqual(result.app, "failed");
  assert.equal(await vaultAvailable(), enabled, "앱의 설치와 사용 설정을 함께 확인한다");
}
