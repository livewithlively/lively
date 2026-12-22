import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

// 실제 사용자 홈과 tmux를 건드리지 않는다. 환경을 읽는 모듈은 설정 후 가져온다.
const root = fs.mkdtempSync(path.join(os.tmpdir(), "node action-"));
process.env.HOME = root;
process.env.TERMINAL_ROOT_SHARED = path.join(root, "shared");
process.env.TMUX_BIN = path.join(root, "tmux");
process.env.LIVELY_MULTIPROFILE = "0";
delete process.env.ITEMS_DATABASE_URL;
fs.mkdirSync(process.env.TERMINAL_ROOT_SHARED);
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const { spawnActionSession, checkTask, livelyCliPath } = await import("./tasks.js");
const { rpcTimeoutMs, hydrateNodeStates, nodeSessionsFor } = await import("./registry.js");
const { itemsPool } = await import("../db/client.js");

test("옛 노드 상태를 불러와도 정리 작업은 숨기고 일반 세션과 위탁은 남긴다", async () => {
  const sessions = ["action", "shell", "codex", undefined].map((harness, i) => ({
    id: "box-test-" + i, owner: "test", invites: [], label: "노드 작업 storage.evict #21099", harness,
    kind: i === 2 ? "task" : "human",
  }));
  const pool = itemsPool as unknown as { query: unknown };
  const query = pool.query;
  try {
    pool.query = async () => ({ rows: [{ node_id: "test-mac", reported_at: new Date(), sessions }] });
    assert.equal(await hydrateNodeStates(), 1);
    assert.deepEqual(nodeSessionsFor("test").map(s => s.id), ["box-test-1", "box-test-2", "box-test-3"]);
  } finally { pool.query = query; }
});

test("접수 유예는 노드 자동화에만 적용한다", () => {
  assert.equal(rpcTimeoutMs("runAction"), 45_000);
  assert.equal(rpcTimeoutMs("runTask"), 15_000);
  assert.equal(rpcTimeoutMs("kill"), 15_000);
  //  #6707 격리 실행의 첫 세션은 느리다. 만들기만 더 기다린다.
  assert.deepEqual([rpcTimeoutMs("create", "guest-9c29721a13197206"), rpcTimeoutMs("kill", "guest-9c29721a13197206"), rpcTimeoutMs("create", "guest-맥북"), rpcTimeoutMs("create", "macmini")], [90_000, 15_000, 15_000, 15_000]);
});

for (const code of [0, 7]) {
  test(`종료 코드 ${code} — 접수 응답이 유실돼도 셸을 남기지 않고 결과를 읽을 수 있다`, { skip: process.platform === "win32" }, async () => {
    const cli = livelyCliPath();
    assert.ok(cli.startsWith(root + path.sep));
    fs.mkdirSync(path.dirname(cli), { recursive: true });
    fs.writeFileSync(cli, `#!/bin/sh\necho '{"type":"result","outcome":"no_pressure"}'\nexit ${code}\n`, { mode: 0o755 });
    // 가짜 tmux가 받은 시작 명령을 실제 sh에서 실행한다. 대화형 셸로 넘어가면 88로 끝난다.
    const sentinel = path.join(root, "unexpected-shell");
    fs.writeFileSync(sentinel, "#!/bin/sh\nexit 88\n", { mode: 0o755 });
    const log = path.join(root, "argv");
    fs.writeFileSync(process.env.TMUX_BIN!, `#!/bin/sh\nif [ "$1" = new-session ]; then printf '%s\\0' "$@" > "${log}"; fi\n`, { mode: 0o755 });
    const taskId = code + 1;
    const r = await spawnActionSession({
      user: { userId: "test" } as Parameters<typeof spawnActionSession>[0]["user"],
      action: "storage.evict", taskId, params: { v: 1, mode: "auto" },
    });
    const args = fs.readFileSync(log, "utf8").split("\0");
    const pos = args.indexOf("-lc");
    assert.ok(pos > 0 && args[pos + 1]);
    const run = spawnSync("sh", ["-c", args[pos + 1]], {
      cwd: r.taskDir, env: { ...process.env, SHELL: sentinel }, timeout: 3000,
    });
    const out = await checkTask({ ...r, taskId, harness: "action" });
    assert.equal(out?.exit, code);
    assert.equal(out?.ok, code === 0);
    assert.equal(JSON.parse(out!.summary!).outcome, "no_pressure");
    assert.equal(run.status, 0, run.stderr?.toString());
  });
}
