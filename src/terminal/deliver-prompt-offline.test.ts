// 꺼졌거나 연결이 끊긴 컴퓨터의 세션에 말을 보냈을 때의 답(#6827). 화면은 «보내지 못했습니다.» 뒤에 이 글을 그대로 붙이고, 친 글을 입력칸에 돌려준다.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "deliver-offline-"));
process.env.TMUX_BIN = path.join(dir, "tmux");   // 중앙에는 그 세션이 없다. 모듈이 읽기 전에 정한다.
fs.writeFileSync(process.env.TMUX_BIN, `#!/bin/sh\necho "can't find session" >&2\nexit 1\n`, { mode: 0o755 });
const { itemsPool } = await import("../db/client.js"), { hydrateNodeStates } = await import("../node/registry.js"), { deliverPromptForMember } = await import("./deliver-prompt.js");
const pool = itemsPool as unknown as { query: (sql: string, args?: unknown[]) => Promise<unknown> }, real = pool.query;
test.after(() => { pool.query = real; fs.rmSync(dir, { recursive: true, force: true }); });

test("연결이 끊긴 컴퓨터의 세션에 보낸 말은 까닭을 사람 말로 돌려준다", { skip: process.platform === "win32" && "가짜 tmux 가 셸 스크립트다" }, async () => {
  const at = { id: "box-kim-1a2b3c4d", owner: "kim", invites: [], label: "일하던 세션", harness: "claude", kind: "human" };
  pool.query = async (sql) => /FROM org_session_assets/.test(sql) ? { rowCount: 0, rows: [] } : ({ rowCount: 1, rows: [/org_session_state/.test(sql) ? { ...at, session_id: at.id, node_id: "macmini", root_key: "shared" }
    : /FROM org_node WHERE/.test(sql) ? { id: "macmini", guest: null } : { node_id: "macmini", reported_at: new Date(), sessions: [at] }] });
  await hydrateNodeStates();
  await assert.rejects(deliverPromptForMember(at.id, "kim", "이어서 해 줘"), { status: 503, message: "이 세션을 실행하는 컴퓨터가 꺼져 있거나 연결이 끊겼습니다. 컴퓨터가 켜져 있고 라이블리가 실행 중인지 확인해 주세요." });
});
