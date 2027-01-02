// 없앤 대화 모드로 열린 채 남은 세션 (#6862) — 판정 표와, **이 박스의 세션에 한 글자도 치지 않는지**(가짜 tmux 로 실제 경로를 돌린다).
//  L1 판정 표   L2 새 세션의 표식   L3 새 말은 큐에 넣지 않고 거절   L4 이미 큐에 있던 말은 치지 않고 사유와 함께 실패
//  L5 터미널 방식 · 못 읽음은 큐에 들어간다(대조)
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { CHAT_MODE_GONE, openedInChatMode, STAMP_TERMINAL, STAMP_UNREAD, stampForNew } from "./legacy-chat-session.js";

const HARNESSES = ["claude", "codex", "cursor", "grok", "antigravity", "opencode", "shell", ""];

test("L1 판정 — app-server · chat 표식과, 표식이 없는 codex 만 대화 모드다", () => {
  for (const harness of HARNESSES) {
    assert.equal(openedInChatMode({ harness, stamp: "app-server" }), true, harness);
    assert.equal(openedInChatMode({ harness, stamp: "chat" }), true, harness);
    assert.equal(openedInChatMode({ harness, stamp: STAMP_TERMINAL }), false, harness);
    assert.equal(openedInChatMode({ harness, stamp: STAMP_UNREAD }), false, `${harness} — 못 읽음은 단정하지 않는다`);
    for (const stamp of [undefined, null, ""]) assert.equal(openedInChatMode({ harness, stamp }), harness === "codex", `${harness} 표식 없음`);
  }
});

test("L2 새 codex 세션은 터미널 표식을 적고, 그 표식은 대화 모드로 읽히지 않는다 · 그 밖은 적지 않는다", () => {
  for (const harness of HARNESSES) {
    assert.equal(stampForNew(harness), harness === "codex" ? STAMP_TERMINAL : undefined, harness);
    assert.equal(openedInChatMode({ harness, stamp: stampForNew(harness) }), false, `새 ${harness} 세션`);
  }
});

// ── 실제 경로 — 실행 파일 자리는 모듈을 읽을 때 굳는다(catalog TMUX_BIN). import 전에 둔다. ──
const dir = mkdtempSync(path.join(os.tmpdir(), "legacy-chat-"));
const LOG = path.join(dir, "log"), STAMP = path.join(dir, "stamp"), HARNESS = path.join(dir, "harness");
process.env.TMUX_BIN = path.join(dir, "tmux");
writeFileSync(process.env.TMUX_BIN, `#!/bin/sh
echo "$*" >> '${LOG}'
case "$*" in
  *@box_runtime*) if [ "$(cat '${STAMP}')" = UNREADABLE ]; then echo "relay down" >&2; exit 1; fi; cat '${STAMP}' ;;
  *@box_harness*) cat '${HARNESS}' ;;
esac
`);
chmodSync(process.env.TMUX_BIN, 0o755);
//  after() 는 쓰지 않는다 — 아래 import 를 기다리는 사이 앞 시험이 끝나 뒷정리가 먼저 돌고, 가짜 tmux 가 사라진다.
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));

const { itemsPool } = await import("../db/client.js");
const { deliverPrompt } = await import("./deliver-prompt.js");
const { kickOutbox } = await import("../sessions/session-outbox.js");

/** 얇은 가짜 DB — 큐에 넣기 · 다음 행 꺼내기 · 결말 적기만 안다. */
const db = { inserted: [] as string[], queue: [] as Array<Record<string, unknown>>, marks: [] as unknown[][] };
(itemsPool as unknown as { query: unknown }).query = async (sql: string, params: unknown[] = []) => {
  if (/INSERT INTO org_session_outbox/.test(sql)) { db.inserted.push(String(params[1])); return { rows: [{ id: 1, seq: 1 }], rowCount: 1 }; }
  if (/SELECT \* FROM org_session_outbox/.test(sql)) { const r = db.queue.shift(); return { rows: r ? [r] : [], rowCount: r ? 1 : 0 }; }
  if (/UPDATE org_session_outbox/.test(sql)) db.marks.push(params);
  return { rows: [], rowCount: 0 };
};
//  큐에 넣기는 담당 변경과 겹치지 않게 트랜잭션 안에서 한다(acceptPrompt). 담당을 바꾸는 중인 대화는 없다.
(itemsPool as unknown as { connect: unknown }).connect = async () => ({ query: (itemsPool as unknown as { query: unknown }).query, release() {} });
function set(harness: string, stamp: string): void {
  writeFileSync(HARNESS, harness); writeFileSync(STAMP, stamp); writeFileSync(LOG, "");
  db.inserted = []; db.queue = []; db.marks = [];
}
const calls = (): string => readFileSync(LOG, "utf8");

test("L3 ★ 새 말 — 큐에 넣지 않고 409 와 사유를 돌려주고, 판에 아무것도 치지 않는다", async () => {
  for (const [harness, stamp] of [["codex", "app-server"], ["codex", ""], ["claude", "chat"]]) {
    set(harness, stamp);
    await assert.rejects(() => deliverPrompt("box-a-1", "ls 지워 줘", { nodeId: "" }),
      (e: { status?: number; message?: string }) => e.status === 409 && e.message === CHAT_MODE_GONE, `${harness}/${stamp || "표식 없음"}`);
    assert.match(calls(), /@box_runtime/, "가짜 tmux 가 실제로 불렸다");
    assert.doesNotMatch(calls(), /send-keys|paste-buffer|set-buffer/);
    assert.deepEqual(db.inserted, []);
  }
});

test("L4 ★ 이미 큐에 있던 말 — 치지 않고, 사유와 함께 실패로 남긴다", async () => {
  set("claude", "app-server");
  const now = new Date().toISOString();
  db.queue = [{ id: 7, session_id: "box-a-2", seq: 1, text: "rm 해 줘", status: "queued", kind: "prompt", attempts: 0, trust_ok: false, last_error: null, created_at: now, updated_at: now }];
  kickOutbox("box-a-2");
  for (let i = 0; i < 100 && !db.marks.some((p) => p.includes("failed")); i++) await new Promise((r) => setTimeout(r, 20));
  const failed = db.marks.find((p) => p.includes("failed"));
  assert.ok(failed, `실패로 마감하지 않았다: ${JSON.stringify(db.marks)}`);
  assert.ok(failed!.includes(CHAT_MODE_GONE), "사유가 사람에게 보일 말이다");
  assert.match(calls(), /@box_runtime/, "가짜 tmux 가 실제로 불렸다");
  assert.doesNotMatch(calls(), /send-keys|paste-buffer|set-buffer/);
});

test("L5 대조 — 터미널 방식 세션과 표식을 못 읽은 세션의 말은 큐에 들어간다", async () => {
  for (const [harness, stamp] of [["codex", "terminal"], ["claude", ""], ["codex", "UNREADABLE"]]) {
    set(harness, stamp);
    const r = await deliverPrompt("box-a-3", "안녕", { nodeId: "" });
    assert.ok("queued" in r && r.queued, `${harness}/${stamp}`);
    assert.deepEqual(db.inserted, ["안녕"]);
  }
});
