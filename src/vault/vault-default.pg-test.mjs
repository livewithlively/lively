// 새 설치와 기존 워크스페이스의 암호 관리 기본값을 실제 부팅·시더 판정으로 확인한다(#6283).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";

test("암호 관리 기본 제공", async (t) => {
  const base = process.env.ITEMS_DATABASE_URL;
  assert.ok(base, "ITEMS_DATABASE_URL(테스트 PostgreSQL)이 필요합니다");
  const db = `lively_pgt_vault_default_${randomUUID().replaceAll("-", "")}`;
  const owner = new pg.Client({ connectionString: base });
  await owner.connect();
  let endPool;
  try {
    await owner.query(`CREATE DATABASE ${db}`);
    const dsn = new URL(base);
    dsn.pathname = `/${db}`;
    process.env.ITEMS_DATABASE_URL = dsn.toString();
    const client = await import("../../dist/db/client.js");
    endPool = client.endPool;
    const { itemsPool, installTenantResolver } = client;
    const { initAllSchemas } = await import("../../dist/boot/schemas.js");
    const { currentTenant, withTenant } = await import("../../dist/org/tenant-context.js");
    const { setVaultEnabled, vaultEnabled, VAULT_APP_ID } = await import("../../dist/vault/enabled.js");
    const { builtinAppOn } = await import("../../dist/apps/seed.js");
    const boot = () => initAllSchemas({ quiet: true });
    const inWorkspace = (id, fn) => withTenant({ id, slug: id }, fn);
    const legacy = randomUUID();
    const disabled = randomUUID();
    const enabled = randomUUID();
    const fresh = randomUUID();
    const canInstall = () => builtinAppOn(VAULT_APP_ID);
    await boot();
    installTenantResolver(() => currentTenant()?.id ?? null);

    await t.test("새 셀프호스팅 설치에서 기본 앱을 제공한다", async () => {
      assert.equal(await vaultEnabled(), true);
      assert.equal(await canInstall(), true);
    });
    await t.test("설정 행이 아직 없는 워크스페이스에서도 기본 앱을 제공한다", async () => {
      assert.equal(await inWorkspace(fresh, canInstall), true);
    });

    await itemsPool.query(`ALTER TABLE org_runtime_config ALTER COLUMN vault SET DEFAULT false`);
    await itemsPool.query(`UPDATE org_runtime_config SET vault = false`);
    await itemsPool.query(`INSERT INTO org_runtime_config(tenant_id) VALUES ($1)`, [legacy]);
    await inWorkspace(enabled, () => setVaultEnabled(true));
    await inWorkspace(disabled, async () => {
      await setVaultEnabled(true);
      await setVaultEnabled(false);
    });
    await boot();

    await t.test("기존 기본값은 두 배포 방식에서 새 기본값으로 전환한다", async () => {
      assert.deepEqual([await canInstall(), await inWorkspace(legacy, canInstall)], [true, true]);
    });
    await t.test("기존에 켠 설정과 관리자가 명시적으로 끈 설정을 적용한다", async () => {
      assert.deepEqual([await inWorkspace(enabled, canInstall), await inWorkspace(disabled, canInstall)], [true, false]);
    });
    await t.test("업데이트 뒤 새로 저장하는 워크스페이스에도 기본값을 적용한다", async () => {
      await itemsPool.query(`INSERT INTO org_runtime_config(tenant_id) VALUES ($1)`, [fresh]);
      assert.equal(await inWorkspace(fresh, canInstall), true);
    });
    await t.test("재부팅이 관리자가 끈 설정을 되돌리지 않는다", async () => {
      await inWorkspace(fresh, () => setVaultEnabled(false));
      await boot();
      assert.equal(await inWorkspace(fresh, canInstall), false);
    });
    await t.test("암호 관리를 켜면 웹 브라우저에만 연결하고 별도 제품을 만들지 않는다", async () => {
      const { livelyFor } = await import("../../dist/apps/builtin-servers.js");
      const { installBuiltin } = await livelyFor(VAULT_APP_ID);
      await inWorkspace(enabled, async () => {
        const apps = async () => (await itemsPool.query(`SELECT id FROM org_app WHERE tenant_id = $1 ORDER BY id`, [enabled])).rows.map((r) => r.id);
        assert.deepEqual(await apps(), []);
        assert.equal(await installBuiltin(VAULT_APP_ID), "installed");
        assert.deepEqual(await apps(), ["browser", VAULT_APP_ID]);
        const ownerOfVault = async () => (await itemsPool.query(
          "SELECT source->>'product' AS owner, status FROM org_app WHERE tenant_id=$1 AND id=$2",
          [enabled, VAULT_APP_ID],
        )).rows[0];
        assert.deepEqual(await ownerOfVault(), { owner: "browser", status: "active" });
        assert.equal(await installBuiltin(VAULT_APP_ID), "unchanged");
        assert.deepEqual(await apps(), ["browser", VAULT_APP_ID]);
        await setVaultEnabled(false);
        assert.equal(await canInstall(), false);
        assert.equal(await builtinAppOn("browser"), true);
        assert.deepEqual(await ownerOfVault(), { owner: "browser", status: "active" });
      });
    });
  } finally {
    try {
      await endPool?.();
      await owner.query(`DROP DATABASE IF EXISTS ${db}`);
    } finally {
      await owner.end();
    }
  }
});
