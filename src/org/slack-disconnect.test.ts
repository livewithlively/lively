// 슬랙 [연결 끊기] 의 범위(#6709) — 순수 판정. 실행: npm run build && node dist/org/slack-disconnect.test.js
//  이게 틀리면: 끊었는데 «연결됨» 으로 남고 단추가 사라지거나(고치기 전), 한 사람이 끊을 때 남의 수집까지 멈춘다.
import test from "node:test";
import assert from "node:assert/strict";
import { slackOffPlan, usesSlackBot, usesSlackLogin } from "./slack-disconnect.js";

test("끊는 범위 — 사실 넷의 모든 조합", () => {
  //  내 로그인 · 다른 연결 수 · 봇 연결 · 관리 자격 → 범위 · 남는 것
  const rows: Array<[boolean, number, boolean, boolean, string, string | null]> = [
    [true, 0, true, true, "team", null], [true, 0, false, true, "team", null],
    [false, 0, true, true, "team", null],     // ★ 갇힌 상태 — 내 로그인은 이미 지웠고 봇 수집만 남았다
    [false, 0, false, true, "none", null],
    [true, 0, true, false, "mine", "bot"], [true, 0, false, false, "mine", null],
    [false, 0, true, false, "none", "bot"], [false, 0, false, false, "none", null],
    [true, 2, true, true, "mine", "others"], [true, 1, false, true, "mine", "others"],   // ★ 관리자여도 남의 연결이 있으면 팀 것은 두고 간다
    [false, 1, true, true, "none", "others"], [false, 1, false, true, "none", "others"],
    [true, 1, true, false, "mine", "others"], [true, 1, false, false, "mine", "others"], [false, 1, true, false, "none", "others"], [false, 1, false, false, "none", "others"],
  ];
  assert.equal(new Set(rows.map((r) => `${r[0]}${r[1] > 0}${r[2]}${r[3]}`)).size, 16);
  for (const [mine, others, bot, canManage, scope, left] of rows) assert.deepEqual(slackOffPlan({ mine, others, bot, canManage }), { scope, left }, JSON.stringify({ mine, others, bot, canManage }));
});

test("봇 연결로 도는 슬랙 수집기만 고른다", () => {
  const c = (preset_key: string, token_source?: string): Parameters<typeof usesSlackBot>[0] => ({ preset_key, config: token_source === undefined ? {} : { token_source } });
  for (const s of ["bot", "bot:T1", " bot "]) assert.equal(usesSlackBot(c("slack", s)), true, s);
  for (const x of [c("slack", "member:a"), c("slack", ""), c("slack"), c("slack", "bots"), c("notion", "bot"), { preset_key: "slack", config: null }]) assert.equal(usesSlackBot(x), false, JSON.stringify(x));
  assert.equal(usesSlackLogin(c("slack", "member:a")), true);
  for (const x of [c("slack", "bot"), c("slack", "member:"), c("slack", ""), c("slack"), c("notion", "member:a")]) assert.equal(usesSlackLogin(x), false, JSON.stringify(x));
});
