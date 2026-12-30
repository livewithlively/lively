// 연결하면 그 앱의 AI 도구가 준비된다(#6921) — 묶음을 빠뜨리면 «연결됐는데 못 읽는다» 가 된다.
import assert from "node:assert/strict";
import { prepareTools, toolGroupsFor } from "./connect-tools.js";
import { HTTP_TOOL_PRESETS } from "../org/delivery/http-tool-presets.js";

assert.deepEqual(toolGroupsFor("google").sort(), ["google-calendar", "google-drive", "google-gmail"], "구글 연결 하나가 세 묶음을 준비한다");
assert.deepEqual(toolGroupsFor("github"), ["github"]);
assert.deepEqual(toolGroupsFor("outlook"), [], "전용 설치 고리와 중복 실행하지 않는다");
assert.deepEqual(toolGroupsFor("linear"), [], "묶음이 없는 앱(MCP 서버로 읽는다)은 준비할 것이 없다");
assert.deepEqual(toolGroupsFor("slack"), [], "슬랙의 도구 구성은 보존한다");
//  구글 묶음이 늘면 저절로 따라온다 — 손으로 적은 목록이 아니다.
assert.deepEqual(toolGroupsFor("google"), HTTP_TOOL_PRESETS.filter((g) => g.key.startsWith("google-")).map((g) => g.key));
// 실제 연결 처리에 설치 함수를 주입해 직렬 실행과 오류 격리를 확인한다.
for (const app of ["google", "github"] as const) {
  const calls: string[] = [];
  const failures: string[] = [];
  const expected = app === "google" ? ["google-drive", "google-gmail", "google-calendar"] : ["github"];
  await prepareTools(app, async (key) => {
    calls.push("start:" + key);
    await Promise.resolve();
    calls.push("end:" + key);
    if (key === "google-gmail") throw new Error("test");
  }, (key) => failures.push(key));
  assert.deepEqual(calls, expected.flatMap((key) => ["start:" + key, "end:" + key]));
  assert.deepEqual(failures, app === "google" ? ["google-gmail"] : []);
}
console.log("connect-tools tests: 8 passed");
