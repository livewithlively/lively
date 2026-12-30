// 슬랙 대화 종류를 물을 때 쓰는 내 자격(#6921) — 못 찾으면 종류가 unknown 으로 남아 공개 채널까지 거부된다.
import assert from "node:assert/strict";
import { resolveSlackToken, type SlackTokenReaders } from "./slack-channels.js";

let passed = 0;
async function t(name: string, fn: () => Promise<void>): Promise<void> { await fn(); passed++; console.log(`ok  ${name}`); }
const none = async (): Promise<null> => null;
const from = (o: Partial<SlackTokenReaders>): SlackTokenReaders => ({ mine: none, server: none, fixed: none, ...o });

await t("서버 행이 꺼져 있거나 없어도 [Slack 연결]로 받은 내 토큰을 쓴다", async () => {
  assert.deepEqual(await resolveSlackToken("a", from({ mine: async () => "xoxp-1" })), { token: "xoxp-1", auth: "oauth" });
});
await t("내 칸이 비면 서버 행의 칸, 그다음 정적 토큰", async () => {
  assert.deepEqual(await resolveSlackToken("a", from({ server: async () => "xoxp-2", fixed: async () => "xoxp-3" })), { token: "xoxp-2", auth: "oauth" });
  assert.deepEqual(await resolveSlackToken("a", from({ fixed: async () => "xoxp-3" })), { token: "xoxp-3", auth: "token" });
});
await t("한 자리를 못 읽어도 다음 자리를 본다 · 어디에도 없으면 미연결", async () => {
  assert.equal((await resolveSlackToken("a", from({ mine: async () => { throw new Error("금고"); }, fixed: async () => "xoxp-3" })))?.token, "xoxp-3");
  assert.equal(await resolveSlackToken("a", from({})), null);
});
console.log(`\n${passed} passed`);
