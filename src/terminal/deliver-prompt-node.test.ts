// 노드(멤버 PC) 세션에 말을 보내는 마지막 갈래 — 없앤 대화 모드로 열린 세션의 판은 셸이라 치지 않는다(#3982 · legacy-chat-session.ts).
import assert from "node:assert/strict";
import test from "node:test";
import { deliverPromptToNode, __nodeSessionStampForTest } from "./deliver-prompt.js";
import { CHAT_MODE_GONE, STAMP_UNREAD } from "./legacy-chat-session.js";

/** 보내 보고 «쳤나 · 막혔나» 를 돌려준다. */
async function send(o: { harness: string; stamp?: string }): Promise<{ typed: number; error?: { status?: number; message?: string } }> {
  let typed = 0;
  try { await deliverPromptToNode(o, async () => { typed++; }); return { typed }; }
  catch (e) { return { typed, error: e as { status?: number; message?: string } }; }
}

test("터미널 방식 세션은 그대로 친다 — codex(terminal 표식) · 표식 없는 그 밖의 하네스 · 하네스를 모를 때", async () => {
  for (const o of [{ harness: "codex", stamp: "terminal" }, { harness: "claude" }, { harness: "cursor" }, { harness: "" }]) {
    assert.deepEqual(await send(o), { typed: 1 }, JSON.stringify(o));
  }
});

test("★ 대화 모드로 열린 채 남은 세션은 한 글자도 치지 않고 사유를 알린다", async () => {
  for (const o of [{ harness: "codex", stamp: "app-server" }, { harness: "codex" }, { harness: "claude", stamp: "chat" }]) {
    const r = await send(o);
    assert.equal(r.typed, 0, JSON.stringify(o));
    assert.equal(r.error?.status, 409);
    assert.equal(r.error?.message, CHAT_MODE_GONE);
  }
});

test("표식을 못 읽은 codex 는 막지 않는다 — 갓 만든 세션의 첫 말이 막히면 안 된다(#5332)", async () => {
  assert.deepEqual(await send({ harness: "codex", stamp: STAMP_UNREAD }), { typed: 1 });
});

test("노드 표식 읽기 — 행이 있으면 그 값(없으면 undefined), 행이 끝내 없으면 «못 읽음»", async () => {
  const sleep = async (): Promise<void> => {};
  assert.equal(await __nodeSessionStampForTest("n", "s", { row: () => ({ row: true, stamp: "terminal" }), sleep }), "terminal");
  assert.equal(await __nodeSessionStampForTest("n", "s", { row: () => ({ row: true }), sleep }), undefined);
  assert.equal(await __nodeSessionStampForTest("n", "s", { row: () => ({ row: false }), sleep }), STAMP_UNREAD);
  let n = 0;
  assert.equal(await __nodeSessionStampForTest("n", "s", { row: () => (++n < 3 ? { row: false } : { row: true, stamp: "terminal" }), sleep }), "terminal", "잠깐 뒤 올라온 행을 기다린다");
});
