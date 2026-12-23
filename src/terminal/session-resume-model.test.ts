// #6782 — 옮겨 온 클로드 대화를 띄우는 **실제 명령**. 가짜 tmux 가 받은 인자를 본다(노드의 길이라 DB 가 없다).
//  모델은 쓰던 이름으로 한 번만 싣고, 세션에 저장하는 설정은 별칭 그대로여야 한다. 이름이 저장되면 다시 열 때마다 옛 모델에 묶인다.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { CreateInput } from "./catalog.js";

// 실제 사용자 홈과 tmux 를 건드리지 않는다. 환경을 읽는 모듈은 설정 후 가져온다.
const root = fs.mkdtempSync(path.join(os.tmpdir(), "resume-model-")), log = path.join(root, "argv");
Object.assign(process.env, { HOME: root, TERMINAL_ROOT_SHARED: path.join(root, "shared"), TMUX_BIN: path.join(root, "tmux"), LIVELY_MULTIPROFILE: "0" });
for (const k of ["ITEMS_DATABASE_URL", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX"]) delete process.env[k];
fs.mkdirSync(process.env.TERMINAL_ROOT_SHARED!);
fs.writeFileSync(process.env.TMUX_BIN!, `#!/bin/sh\nfor a in "$@"; do if [ "$a" = new-session ]; then printf '%s\\0' "$@" > "${log}"; fi; done\n`, { mode: 0o755 });
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const { createSession } = await import("./sessions.js");
const ID = "dd17f75c-f920-4883-ad9a-7cbc2000bd50", skip = process.platform === "win32";

async function opened(more: Partial<CreateInput>) {
  fs.rmSync(log, { force: true });   // 앞 시험이 남긴 기록을 이번 것으로 읽지 않는다
  const made = await createSession({ userId: "test" } as Parameters<typeof createSession>[0], {
    kind: "human", label: "시험", rootKey: "shared", subpath: "", harness: "claude", autoApprove: false, resume: ID, flags: { "--model": "opus", "--effort": "high" }, ...more,
  } as CreateInput);
  const args = fs.readFileSync(log, "utf8").split("\0"), at = args.lastIndexOf("--resume");
  assert.ok(at > 0, "이어 열기로 뜨지 않았다");
  return { flags: made.flags, args: args.slice(at, at + 6), models: args.filter((a) => a === "--model").length };
}

test("옮겨 온 대화는 쓰던 모델로 뜨고, 저장하는 설정은 별칭 그대로다", { skip }, async () => {
  assert.deepEqual(await opened({ resumeModel: "claude-opus-5-5" }),
    { flags: { "--model": "opus", "--effort": "high" }, args: ["--resume", ID, "--model", "claude-opus-5-5", "--effort", "high"], models: 1 });
});
test("모델을 고르지 않은 세션도 쓰던 모델로 잇고, 저장하는 설정에 모델이 생기지 않는다", { skip }, async () => {
  assert.deepEqual(await opened({ resumeModel: "claude-opus-5-5", flags: { "--effort": "high" } }),
    { flags: { "--effort": "high" }, args: ["--resume", ID, "--model", "claude-opus-5-5", "--effort", "high"], models: 1 });
});
test("쓰던 모델을 모르거나 믿을 수 없으면 종전과 같은 명령이다", { skip }, async () => {
  for (const resumeModel of [undefined, "", "--dangerously-skip-permissions"]) {
    assert.deepEqual(await opened({ resumeModel }), { flags: { "--model": "opus", "--effort": "high" }, args: ["--resume", ID, "--model", "opus", "--effort", "high"], models: 1 }, String(resumeModel));
  }
});
