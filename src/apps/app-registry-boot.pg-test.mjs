// 준비 응답만으로는 기본 앱을 실제로 등록했는지 알 수 없다. 시딩은 부팅을 막지 않는 단계다.
// 공유 시험 서버에 역할을 만들지 않도록 단일 웍스로 첫 기동한다. 예약·외부 계정은 쓰지 않는다.
import "../../scripts/test-apps-root.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import pg from "pg";

const host = "127.0.0.1";
const entry = fileURLToPath(new URL("../../dist/index.js", import.meta.url));

async function startGateway(home, dsn) {
  const socket = createServer().listen(0, host);
  await once(socket, "listening");
  const { port } = socket.address();
  await new Promise(resolve => socket.close(resolve));
  const base = "http://" + host + ":" + port;
  const apps = path.join(home, "apps");
  const child = spawn(process.execPath, [entry], {
    cwd: home, stdio: "ignore",
    env: {
      PATH: process.env.PATH, HOME: home, TMPDIR: home,
      TERMINAL_ROOT_APPS: apps, LIVELY_APPS_DIR: apps,
      TERMINAL_ROOT_SHARED: path.join(home, "shared"),
      TERMINAL_ROOT_PERSONAL: path.join(home, "personal"),
      LIVELY_WORKSPACE_REGISTRY: "off", LIVELY_NO_SCHEDULER: "1",
      PORT: String(port), BIND_HOST: host, PUBLIC_URL: "http://localhost:" + port,
      ITEMS_DATABASE_URL: dsn,
    },
  });
  const exited = once(child, "close");
  try {
    await once(child, "spawn");
    const deadline = Date.now() + 120_000;
    while (Date.now() < deadline) {
      assert.equal(child.exitCode, null, "준비 전에 게이트웨이가 종료됐습니다.");
      assert.equal(child.signalCode, null);
      const response = await fetch(base + "/readyz", { signal: AbortSignal.timeout(4000) }).catch(() => null);
      if (response) {
        const ready = await response.json();
        assert.notEqual(ready.schema, "failed", "첫 기동에서 스키마 초기화에 실패했습니다.");
        if (ready.schema === "ready") {
          assert.equal(response.status, 200);
          assert.equal(ready.ok, true);
          assert.equal(ready.scheduler, "off");
          return;
        }
      }
      await delay(250);
    }
    assert.fail("게이트웨이가 제한 시간 안에 준비되지 않았습니다.");
  } finally {
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), 5_000);
    try { await exited; } finally { clearTimeout(timer); }
  }
}

test("빈 DB에 게이트웨이를 직접 띄우면 필수·기본·선택 앱의 설치 상태가 맞는다", async () => {
  const base = process.env.ITEMS_DATABASE_URL;
  assert.ok(base, "시험용 PostgreSQL 주소가 필요합니다.");
  const owner = new pg.Client({ connectionString: base });
  const db = "lively_pgt_appboot_" + randomUUID().replaceAll("-", "");
  const home = await mkdtemp(path.join(tmpdir(), "app-gateway-"));
  let created = false, client;
  try {
    await owner.connect();
    await owner.query("CREATE DATABASE " + db);
    created = true;
    const dsn = new URL(base);
    dsn.pathname = "/" + db;
    client = new pg.Client({ connectionString: dsn.toString() });
    await client.connect();
    await client.query("CREATE EXTENSION IF NOT EXISTS vector").catch(() => {});
    await startGateway(home, dsn.toString());
    const { rows } = await client.query("SELECT id,source,status,enabled FROM org_app");
    const on = ["learn", "sources", "agent-record", "agile", "connect", "browser", "projects", "company-brain", "dashboard"];
    const off = ["builder", "passwords", "previews"];
    assert.deepEqual(rows.filter(row => row.id !== "previews" && !row.source.product).map(row => row.id).sort(),
      ["agent-record","browser","builder","company-brain","connect","dashboard","learn","projects"]);
    for (const id of [...on, ...off]) {
      const app = rows.find(row => row.id === id);
      assert.equal(app?.source.kind, "builtin", id);
      assert.equal(app.status, "active", id);
      assert.equal(app.enabled, on.includes(id), id);
    }
    assert.ok(!rows.some(row => row.id === "deck-edit"));
  } finally {
    await client?.end().catch(() => {});
    if (created) await owner.query("DROP DATABASE " + db + " WITH (FORCE)");
    await owner.end();
    await rm(home, { recursive: true, force: true });
  }
});
