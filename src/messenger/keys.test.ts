// 대화 열쇠 — DM 하나 · 채널의 꼭대기 글과 답글이 대화 하나(#6668). 열쇠가 틀리면 남의 대화 맥락이 섞인다.
import test from "node:test";
import assert from "node:assert/strict";
import { conversationKeyOf, parseConversationKey, placeKeyOf } from "./keys.js";
import { KEY_D1, KEY_T1, KEY_T2, D1, T1 } from "../agent-runtime/examples.js";

test("공용 예시와 같은 열쇠 — DM 은 스레드와 무관하게 하나, 채널은 꼭대기 글마다 하나", () => {
  assert.equal(conversationKeyOf({ system: "slack", scope: "dm", channel: "D0000001", root: null }), KEY_D1);
  assert.equal(conversationKeyOf({ system: "slack", scope: "thread", channel: "C0000001", root: "1700000000.000100" }), KEY_T1);
  assert.equal(conversationKeyOf({ system: "slack", scope: "thread", channel: "C0000001", root: "1700000999.000200" }), KEY_T2);
  assert.equal(placeKeyOf("slack", "person", "D0000001"), D1.placeKey);
  assert.equal(placeKeyOf("slack", "channel", "C0000001"), T1.placeKey);
  assert.equal(placeKeyOf("slack", "group", "C0000001"), T1.placeKey, "비공개 채널도 같은 채널이면 같은 자리다");
});

test("열쇠를 되읽는다 · 다른 대화를 흉내 내는 칸은 거절한다", () => {
  assert.deepEqual(parseConversationKey(KEY_T1), { system: "slack", scope: "thread", channel: "C0000001", root: "1700000000.000100" });
  assert.deepEqual(parseConversationKey(KEY_D1), { system: "slack", scope: "dm", channel: "D0000001", root: null });
  for (const k of ["", "slack:dm", "slack:dm:D1:x", "slack:thread:C1", "slack:thread:C1:", "slack:other:C1", "slack:dm:D 1"]) assert.equal(parseConversationKey(k), null, k);
  assert.throws(() => conversationKeyOf({ system: "slack", scope: "dm", channel: "D1:thread:C2", root: null }));
  assert.throws(() => conversationKeyOf({ system: "slack", scope: "thread", channel: "C1", root: null }));
});
