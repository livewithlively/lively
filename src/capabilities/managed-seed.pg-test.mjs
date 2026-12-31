// 관리 서버(lvly-cloud control/src/provisioner.ts)가 웍스를 만들고 다시 갖출 때 심는 일정과 업무. 여기서 거절하면 새 웍스가 만들어지지 않는다.
//  관리 서버는 담당을 보내지 않는다. 요청 본문을 그대로 옮겨 두 번 보낸다(처음 만들 때 · 다시 갖출 때).
import "../../scripts/test-apps-root.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { productRoot, withProductGateway } from "../apps/product-test-gateway.mjs";

const CRONS = [["distill-sources-headless", "distill_sources_headless", 1800], ["classify-knowledge-headless", "classify_knowledge_headless", 1800],
  ["run-managers", "run_managers", 3600]];
const ROWS = [["/api/ui/org/distillers", { key: "default", label: "기본 증류", enabled: true, mode: "headless", criteria_md: "결정·합의·절차·수치만 지식으로 만든다." }],
  ["/api/ui/org/classifiers", { key: "default", label: "기본 카테고리 붙이기", enabled: true, mode: "headless" }],
  ["/api/ui/org/managers", { key: "mismatch", kind: "mismatch", label: "분류 불일치 점검", enabled: true }],
  ["/api/ui/org/managers", { key: "outdated", kind: "outdated", label: "낡은 지식 점검", enabled: true }]];
const PASSWORD = "managed-seed-check-1", NEXT = "managed-seed-check-2";

function call(base, cookie) {
  return async (method, url, body) => {
    const response = await fetch(base + url, { method, signal: AbortSignal.timeout(30_000),
      headers: { "content-type": "application/json", ...(cookie.value && { cookie: cookie.value }) },
      ...(body !== undefined && { body: JSON.stringify(body) }) });
    const text = await response.text();
    assert.ok(response.ok, `${method} ${url} — ${response.status} ${text.slice(0, 300)}`);
    for (const set of response.headers.getSetCookie()) if (set.startsWith("lively_sess=")) cookie.value = set.split(";")[0];
    return text ? JSON.parse(text) : {};
  };
}

test("관리 서버가 담당 없이 보내는 기본 일정과 업무를 새 웍스에서 만들고, 다시 갖춰도 사람이 끈 것을 켜지 않는다", async () => {
  await withProductGateway(async ({ base, client, dsn, home }) => {
    const seeded = spawnSync(process.execPath, [path.join(productRoot, "deploy/bootstrap-admin.mjs")], { cwd: productRoot, encoding: "utf8", timeout: 90_000,
      env: { PATH: process.env.PATH, HOME: home, NODE_OPTIONS: process.env.NODE_OPTIONS ?? "", ITEMS_DATABASE_URL: dsn, LIVELY_WORKSPACE_REGISTRY: "off",
        LIVELY_NO_SCHEDULER: "1", BOOTSTRAP_ADMIN_ID: "managed-cp", BOOTSTRAP_ADMIN_EMAIL: "managed@example.com", BOOTSTRAP_ADMIN_PASSWORD: PASSWORD } });
    assert.equal(seeded.status, 0, seeded.stderr);
    const api = call(base, { value: "" });
    await api("POST", "/api/ui/login", { email: "managed@example.com", password: PASSWORD });
    await api("POST", "/api/ui/password", { current: PASSWORD, next: NEXT });

    const seed = async () => {
      const { jobs } = await api("GET", "/api/ui/cron?view=all");
      for (const [id, action, interval_sec] of CRONS)
        await api("POST", "/api/ui/cron", { id, action, interval_sec, enabled: jobs.find(j => j.id === id)?.enabled ?? true });
      for (const [url, body] of ROWS) await api("POST", url, body);
    };
    const rows = async () => (await client.query("SELECT id,action,enabled,params->>'agent_key' AS agent FROM org_cron WHERE id=ANY($1) ORDER BY id",
      [CRONS.map(c => c[0])])).rows;

    await seed();
    const first = await rows();
    assert.deepEqual(first.map(r => [r.id, r.action, r.enabled]), CRONS.map(([id, action]) => [id, action, true]).sort());
    await api("POST", "/api/ui/cron", { id: "distill-sources-headless", enabled: false });
    await seed();
    assert.deepEqual((await rows()).map(r => [r.id, r.enabled]), CRONS.map(([id]) => [id, id !== "distill-sources-headless"]).sort());
    const count = async table => (await client.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n;
    assert.ok(await count("org_distiller") >= 1 && await count("org_manager") === 2);
  });
});
