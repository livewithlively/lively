// 앱 통합 시험 전용. 웍스별 정책이 걸린 빈 DB를 만들고, 앱 역할로만 시험한다.
// 서버의 공용 풀은 처음 import 때 연결이 정해지므로 소유자 초기화는 자식에서 끝낸다.
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import pg from "pg";

const dist = new URL("../../dist/", import.meta.url).href;
export async function withAppTestDb(run) {
  if (!process.env.ITEMS_DATABASE_URL) throw new Error("시험용 ITEMS_DATABASE_URL이 필요합니다.");
  const db = "lively_pgt_apps_" + randomBytes(6).toString("hex");
  const role = "lvly_app_" + db;
  const pw = randomBytes(20).toString("hex");
  const conn = new URL(process.env.ITEMS_DATABASE_URL);
  const admin = new pg.Client({ connectionString: conn.href });
  // 유휴 연결의 오류도 시험 실패로 돌린다. 정리 중에 생기는 오류로 처음 원인을 가리지 않는다.
  const failures = [];
  const remember = error => { failures.push(error); };
  admin.on("error", remember);
  conn.pathname = "/" + db;
  let createdDb = false, createdRole = false, owner, itemsPool;
  try {
    await admin.connect();
    await admin.query(`CREATE DATABASE ${db}`);
    createdDb = true;
    await admin.query(`CREATE ROLE ${role} LOGIN PASSWORD '${pw}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE`);
    createdRole = true;
    owner = new pg.Client({ connectionString: conn.href });
    owner.on("error", remember);
    await owner.connect();
    await owner.query("CREATE EXTENSION IF NOT EXISTS vector").catch(() => {});
    for (const key of ["LIVELY_APP_DDL_DATABASE_URL", "LIVELY_OWNER_DATABASE_URL", "LIVELY_APP_DB_ROLE",
      "LIVELY_TENANT_HEADER_SECRET", "LIVELY_TENANT_BINDING", "LIVELY_TENANT_ID", "EMBEDDINGS_PROVIDER"]) delete process.env[key];
    execFileSync(process.execPath, ["--input-type=module", "-e", `
      import { initAllSchemas } from ${JSON.stringify(dist + "boot/schemas.js")};
      import { ensureTenantPolicies } from ${JSON.stringify(dist + "org/tenancy/activate.js")};
      await initAllSchemas({ quiet: true });
      await ensureTenantPolicies();
      process.exit(0);
    `], { stdio: ["ignore", "ignore", "inherit"], timeout: 300_000, env: { ...process.env, ITEMS_DATABASE_URL: conn.href } });
    await owner.query(`GRANT USAGE ON SCHEMA public TO ${role};
      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${role};
      GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO ${role}`);
    conn.username = role;
    conn.password = pw;
    process.env.ITEMS_DATABASE_URL = conn.href;
    const dbClient = await import("../../dist/db/client.js");
    itemsPool = dbClient.itemsPool;
    const { currentTenant, withTenant } = await import("../../dist/org/tenant-context.js");
    dbClient.installTenantResolver(() => currentTenant()?.id);
    const A = { id: randomUUID(), slug: "one" }, B = { id: randomUUID(), slug: "two" };
    const sql = async (text, params) => (await itemsPool.query(text, params)).rows;
    await run({ A, B, sql, owner, withTenant });
  } catch (error) {
    remember(error);
  } finally {
    async function cleanup(action) {
      try { await action(); } catch (error) { remember(error); }
    }
    await cleanup(() => itemsPool?.end());
    await cleanup(() => owner?.end());
    if (createdDb) await cleanup(() => admin.query(`DROP DATABASE ${db} WITH (FORCE)`));
    if (createdRole) await cleanup(() => admin.query(`DROP ROLE ${role}`));
    await cleanup(() => admin.end());
  }
  if (failures.length) throw failures[0];
}
