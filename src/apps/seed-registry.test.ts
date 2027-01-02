import { strict as assert } from "node:assert";
import test from "node:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { seedBuiltinApps, type SeedDeps } from "./seed.js";
import type { OrgApp } from "../org/store/apps.js";

interface Package { id: string; needs?: string[]; version?: string }
const row = (id: string, overrides: Partial<OrgApp> = {}): OrgApp => ({
  id, title: id, enabled: true, status: "active", manifest: {}, version: "1.0.0",
  source: { kind: "builtin" }, content_hash: "original", ...overrides,
} as OrgApp);

async function run(pkgs: Package[], before: OrgApp[] = [], fail?: string, fresh = false, automaticDefault = false) {
  const root = mkdtempSync(path.join(tmpdir(), "registry-seed-"));
  const installed: string[] = [], disabled: string[] = [], automatic: string[] = [];
  const rows = new Map(before.map(app => [app.id, app]));
  const deps: SeedDeps = {
    async getApp(id) { return rows.get(id) ?? null; },
    async builtinAppOn() { return true; },
    async optionalAppsStartDisabled() { return automaticDefault; },
    async installLoadedApp(pkg, _source, _ctx, opts) {
      const { id, version } = pkg.manifest;
      installed.push(id);
      if (opts?.automatic) automatic.push(id);
      if (fail === id) throw new Error("설치 실패");
      const created = !rows.has(id);
      if (opts?.initialEnabled === false) disabled.push(id);
      rows.set(id, row(id, { version, enabled: rows.get(id)?.enabled ?? opts?.initialEnabled ?? true }));
      return { id, created, components: 0 };
    },
    async setAppBuiltinVersion() {},
    async persistUiAssets() {},
    async persistRuntimeAsset() {},
    async withAppInstallLock(_id, fn) { return fn(); },
    async removeInstalledApp() { throw new Error("제거하면 안 됩니다."); },
    async appInUse() { return false; },
  };
  try {
    for (const [i, pkg] of pkgs.entries()) {
      const dir = path.join(root, "dir-" + i);
      mkdirSync(dir);
      writeFileSync(path.join(dir, "lively-app.json"), JSON.stringify({
        id: pkg.id, title: pkg.id, version: pkg.version ?? "2.0.0",
        dependencies: pkg.needs?.map(app => ({ app, min_version: "2.0.0" })),
      }));
    }
    const result = await seedBuiltinApps(root, deps, { newWorkspace: fresh });
    return { ...result, installed, disabled, rows, automatic };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test("새 웍스의 브라우저는 켜고 암호 접근·미리보기·앱빌더는 끈다. 기존 웍스의 선택은 유지한다", async () => {
  const optional = ["builder", "passwords", "previews"];
  const ids = ["learn", "sources", "agent-record", "agile", "connect", "browser", ...optional];
  const fresh = await run(ids.map(id => ({ id })), [], undefined, true);
  assert.deepEqual(fresh.disabled.sort(), [...optional].sort());
  assert.equal(fresh.rows.get("browser")?.enabled, true);
  assert.equal(fresh.rows.get("passwords")?.enabled, false);
  assert.deepEqual(fresh.installed, ids);
  assert.deepEqual(fresh.automatic, ids);
  const prior = await run(ids.map(id => ({ id })), ids.map(id => row(id, { enabled: id !== "browser" })));
  assert.deepEqual(prior.disabled, []);
  assert.equal(prior.rows.get("browser")?.enabled, false);
  assert.equal(prior.rows.get("builder")?.enabled, true);
});

test("자동 설치가 첫 부팅이나 실패 뒤 재시도여도 신규 웍스의 선택 앱은 켜지지 않는다", async () => {
  const pkgs = [{ id: "builder" }, { id: "connect" }, { id: "helper", needs: ["builder"] }];
  const partial = await run(pkgs, [], "builder", false, true);
  assert.equal(partial.rows.has("builder"), false);
  const retry = await run(pkgs, [...partial.rows.values()], undefined, false, true);
  assert.equal(retry.rows.get("builder")?.enabled, false);
  assert.equal(retry.rows.get("connect")?.enabled, true);
  assert.ok(!retry.rows.has("helper"));
  const existing = await run(pkgs);
  assert.equal(existing.rows.get("builder")?.enabled, true);
  assert.ok(existing.rows.has("helper"));
  const selected = await run(pkgs, [row("builder")], undefined, false, true);
  assert.equal(selected.rows.get("builder")?.enabled, true);
});

test("꺼진 상태로 설치하다 실패한 선택 앱은 다시 설치해도 의존 앱과 함께 켜지지 않는다", async () => {
  const pkgs = [{ id: "browser" }, { id: "helper", needs: ["browser"] }];
  for (const status of ["failed", "installing"] as const) {
    const retry = await run(pkgs, [row("browser", { status, enabled: false })]);
    assert.deepEqual(retry.installed, ["browser"]);
    assert.equal(retry.rows.get("browser")?.status, "active");
    assert.equal(retry.rows.get("browser")?.enabled, false);
    assert.deepEqual(retry.skipped, ["helper"]);
  }
  const disabled = row("browser", { enabled: false });
  assert.deepEqual((await run(pkgs, [disabled])).installed, []);
});

test("필요한 앱부터 한 번씩 설치하고 중간 실패가 나면 의존 앱의 구판을 보존한다", async () => {
  const pkgs = [{ id: "child", needs: ["parent"] }, { id: "parent", needs: ["base"] }, { id: "base" }, { id: "other" }];
  const ok = await run(pkgs);
  assert.deepEqual(ok.installed, ["base", "parent", "child", "other"]);
  const failed = await run(pkgs, [row("child"), row("parent")], "parent");
  assert.deepEqual(failed.installed, ["base", "parent", "other"]);
  assert.equal(failed.rows.get("child")?.version, "1.0.0");
});

test("같은 키의 서로 다른 번들, 순환 선언과 그 의존 앱은 건너뛰고 다른 앱을 설치한다", async () => {
  const result = await run([{ id: "aa", needs: ["bb"] }, { id: "bb", needs: ["aa"] },
    { id: "dup" }, { id: "dup", version: "3.0.0" }, { id: "bad", needs: ["dup"] }, { id: "good" }]);
  assert.deepEqual(result.installed, ["good"]);
  assert.deepEqual(result.skipped.sort(), ["aa", "bad", "bb", "dup"]);
});

test("같은 키의 커스텀 앱과 수정판, 비활성 상태를 새 웍스 초기화로 바꾸지 않는다", async () => {
  const old = [row("builder", { source: { kind: "inline" } }),
    row("browser", { source: { kind: "builtin", overrides_builtin: true, builtin_id: "browser" } }),
    row("previews", { status: "disabled" })];
  const result = await run(old.map(({ id }) => ({ id })), old, undefined, true);
  assert.deepEqual(result.installed, []);
  for (const previous of old) assert.deepEqual(result.rows.get(previous.id), previous);
});

test("기본 브라우저의 설치 재시도는 로그인 정보 접근을 바꾸지 않는다", async () => {
  const pkgs = [{id:"browser"}, {id:"passwords"}];
  const partial = await run(pkgs, [], "browser", false, true);
  assert.equal(partial.rows.has("browser"), false);
  const retry = await run(pkgs, [...partial.rows.values()], undefined, false, true);
  assert.equal(retry.rows.get("browser")?.enabled, true);
  assert.equal(retry.rows.get("passwords")?.enabled, false);
});
