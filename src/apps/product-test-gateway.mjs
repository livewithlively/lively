// 제품 화면과 앱 설치 검사는 각각 전용 데이터베이스와 빈 사용자 폴더에서 실제 게이트웨이를 실행한다.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import pg from "pg";

export const productRoot = process.env.SRC_ROOT || fileURLToPath(new URL("../..", import.meta.url));
const host = "127.0.0.1";

async function startGateway(home, dsn, inspect, { root = productRoot, skipSchema = false } = {}) {
  const entry = path.join(root, "dist/index.js");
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
      NODE_OPTIONS: process.env.NODE_OPTIONS,
      AWS_CONFIG_FILE: "/dev/null", AWS_SHARED_CREDENTIALS_FILE: "/dev/null", AWS_EC2_METADATA_DISABLED: "true",
      TERMINAL_ROOT_APPS: apps, LIVELY_APPS_DIR: apps,
      TERMINAL_ROOT_SHARED: path.join(home, "shared"),
      TERMINAL_ROOT_PERSONAL: path.join(home, "personal"),
      LIVELY_WORKSPACE_REGISTRY: "off", LIVELY_NO_SCHEDULER: "1",
      PORT: String(port), BIND_HOST: host, PUBLIC_URL: "http://localhost:" + port,
      ITEMS_DATABASE_URL: dsn, ...(skipSchema && { LIVELY_SKIP_SCHEMA_INIT: "1" }),
    },
  });
  const exited = once(child, "close");
  try {
    await once(child, "spawn");
    const deadline = Date.now() + 120_000;
    let phase = "준비 응답 없음";
    while (Date.now() < deadline) {
      assert.equal(child.exitCode, null, "준비 전에 게이트웨이가 종료됐습니다.");
      assert.equal(child.signalCode, null);
      const response = await fetch(base + "/readyz", { signal: AbortSignal.timeout(4000) }).catch(() => null);
      if (response) {
        const ready = await response.json();
        phase = "응답 " + response.status + ", 스키마 초기화 중";
        assert.notEqual(ready.schema, "failed", "첫 기동에서 스키마 초기화에 실패했습니다.");
        if (ready.schema === "ready" || (skipSchema && ready.schema === "skipped")) {
          assert.equal(response.status, 200);
          assert.equal(ready.ok, true);
          assert.equal(ready.scheduler, "off");
          return await inspect(base);
        }
      }
      await delay(250);
    }
    assert.fail("게이트웨이가 제한 시간 안에 준비되지 않았습니다. " + phase);
  } finally {
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), 5_000);
    try { await exited; } finally { clearTimeout(timer); }
  }
}

export async function withProductGateway(inspect, options) {
  const base = process.env.ITEMS_DATABASE_URL;
  assert.ok(base, "시험용 PostgreSQL 주소가 필요합니다.");
  const errors = [];
  const owner = new pg.Client({ connectionString: base });
  owner.on("error", error => errors.push(error));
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
    client.on("error", error => errors.push(error));
    await client.connect();
    await client.query("CREATE EXTENSION IF NOT EXISTS vector").catch(() => {});
    // 구판과 신판은 같은 시험 DB에서만 만난다. 서비스별로 빈 홈과 서로 다른 포트를 사용한다.
    const alongside = async (opts, visit) => {
      const other = await mkdtemp(path.join(home, "slot-"));
      return startGateway(other, dsn.toString(), visit, opts);
    };
    await startGateway(home, dsn.toString(), base => inspect({ base, client, home, dsn: dsn.toString(), alongside }), options);
    if (errors.length) throw new AggregateError(errors, "시험 데이터베이스 연결이 끊겼습니다.");
  } finally {
    await client?.end().catch(() => {});
    try {
      if (created) await owner.query("DROP DATABASE " + db + " WITH (FORCE)");
    } finally {
      await owner.end().catch(() => {});
      await rm(home, { recursive: true, force: true });
    }
  }
}
