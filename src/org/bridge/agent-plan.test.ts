// 다리 → 에이전트(#5827 2단계)의 순수 판정 — 경로 받기 · 맞추기 · 답 나누기 · 보낼 말 · 슬랙 이벤트의 자리 · 쓰기 범위.
//  DB 쪽(넘기기 · 거름 · 바깥 사람 · 답 보내기 · 쓰기 도구 · 노출 경고)은 agent-bridge.pg-test.mjs.
//  이게 틀리면: 엉뚱한 에이전트가 답하거나(차례 · 채널 · 봇 글 · 꼭대기 · 말), 리마인더의 블록 글을 못 맞춰 스크럼이 안 돌거나, 긴 답이 잘리거나 한 줄이 사라지거나,
//   반응 · 고친 글이 에이전트를 깨우거나, 쓰기 범위 밖 채널에 쓴다.
//
//  사양 엣지 표(행 = 단언 하나 이상)
//   N1 경로 받기 — 꼴에 맞으면 받는다 · seq 는 1부터 · places 겹침 한 번 · 기본 external false · enabled true
//   N2 경로 받기 — 배열이 아님 · 객체가 아님 · 에이전트 key 꼴 · on 모름 · places 꼴 · from_bot 이 멘션 · text_has 빈 글 · routine 꼴 → 전부 모아 돌려준다
//   N3 경로 받기 — 경계: 30개 받고 31개 거절
//   M1 맞추기 — 앞에서부터 첫 경로 · 꺼진 경로 건너뜀 · on 이 다르면 아님
//   M2 맞추기 — places(채널) · from_bot(정한 것만) · top_level · text_has(대소문자 무시 · 블록 글 match_text)
//   M3 맞추기 — 맞는 것이 없으면 null
//   S1 답 나누기 — 비면 빈 목록 · 줄 경계 · 경계값 3500 은 한 조각 · 3501 은 두 조각 · 한 줄이 상한보다 길면 그 줄을 자른다(글이 사라지지 않는다)
//   P1 보낼 말 — 구성원 · 바깥 사람(옮기지 말 것) · 스레드의 앞 글 · 리듬 신호 · 마지막 답이 스레드에 올라간다는 말
//   E1 슬랙 자리 — 태그 = mention · DM 새 글 = dm · 채널 새 글 = message · 스레드 안 글은 thread_ts 가 꼭대기 · 봇 글(bot_message) · 블록 글은 match_text 에
//   E2 슬랙 자리 — 반응 · 고친 글(message_changed) · 상호작용 · 채널 없음 → null
//   W1 쓰기 범위 — 다리 겹침은 채널을 합친다 · 채널이 빈 다리는 뺀다 · 틀린 꼴은 모아 돌려준다 · mayWrite 는 그 다리 · 채널만
import assert from "node:assert/strict";
import { normalizeAgentRoutes, matchAgentRoute, splitReply, bridgePrompt, AGENT_ROUTES_MAX, REPLY_CHUNK, type AgentPlace } from "./agent-plan.js";
import { slackAgentPlace } from "./slack/plan.js";
import { normalizeWrites, mayWrite } from "../../v6/record/agent-spec.js";

let pass = 0;
const t = (name: string, fn: () => void): void => {
  try { fn(); } catch (e) { console.log(`not ok  ${name}`); throw e; }
  pass++;
  console.log(`ok  ${name}`);
};
const place = (o: Partial<AgentPlace> = {}): AgentPlace => ({ on: "mention", channel: "C0AAAAAA1", ts: "10.1", thread_ts: "10.1", in_thread: false, text: "안녕", from_bot: false, top_level: true, sender: "U1", ...o });

t("N1 경로 받기 — 꼴 · seq · places 겹침 · 기본값", () => {
  const r = normalizeAgentRoutes([{ agent: "raon-x", match: { on: "mention", places: ["C0AAAAAA1", "C0AAAAAA1"] } }, { agent: "bot-b", match: { on: "message", from_bot: true, top_level: true, text_has: " 스크럼 " }, routine: "scrum", external: true, enabled: false }]);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.routes, [
    { seq: 1, agent_key: "raon-x", match: { on: "mention", places: ["C0AAAAAA1"] }, routine: null, external: false, enabled: true },
    { seq: 2, agent_key: "bot-b", match: { on: "message", from_bot: true, top_level: true, text_has: "스크럼" }, routine: "scrum", external: true, enabled: false },
  ]);
});

t("N2 경로 받기 — 틀린 것을 전부 모은다", () => {
  assert.equal(normalizeAgentRoutes({}).errors.length, 1);
  const r = normalizeAgentRoutes(["x", { agent: "Bad Key", match: { on: "mention" } }, { agent: "ok-a", match: { on: "shout" } }, { agent: "ok-a", match: { on: "dm", places: ["nope"] } },
    { agent: "ok-a", match: { on: "mention", from_bot: true } }, { agent: "ok-a", match: { on: "message", text_has: "  " } }, { agent: "ok-a", match: { on: "dm" }, routine: "Bad" }]);
  assert.equal(r.errors.length, 7);
  assert.equal(r.routes.length, 0);
});

t("N3 경로 받기 — 경계 30 받고 31 거절", () => {
  const many = (n: number) => Array.from({ length: n }, () => ({ agent: "ok-a", match: { on: "dm" } }));
  assert.equal(AGENT_ROUTES_MAX, 30);
  assert.equal(normalizeAgentRoutes(many(30)).errors.length, 0);
  assert.equal(normalizeAgentRoutes(many(31)).errors.length, 1);
});

t("M1 · M2 · M3 맞추기", () => {
  const { routes } = normalizeAgentRoutes([
    { agent: "off-a", match: { on: "mention" }, enabled: false },
    { agent: "chan-a", match: { on: "mention", places: ["C0BBBBBB2"] } },
    { agent: "any-a", match: { on: "mention" } },
    { agent: "scrum-a", match: { on: "message", from_bot: true, top_level: true, text_has: "스크럼" }, routine: "scrum" },
    { agent: "dm-a", match: { on: "dm" } },
  ]);
  assert.equal(matchAgentRoute(routes, place({ channel: "C0BBBBBB2" }))?.agent_key, "chan-a");
  assert.equal(matchAgentRoute(routes, place())?.agent_key, "any-a", "꺼진 경로를 건너뛰고 채널이 다른 경로도 건너뛴다");
  assert.equal(matchAgentRoute(routes, place({ on: "dm" }))?.agent_key, "dm-a");
  const reminder = place({ on: "message", from_bot: true, top_level: true, text: "", match_text: " [{\"text\":\"오늘의 스크럼 시간\"}]" });
  assert.equal(matchAgentRoute(routes, reminder)?.agent_key, "scrum-a", "블록 글(match_text)로 맞춘다");
  assert.equal(matchAgentRoute(routes, { ...reminder, top_level: false }), null, "스레드 안 글은 top_level 경로에 맞지 않는다");
  assert.equal(matchAgentRoute(routes, { ...reminder, from_bot: false }), null, "사람 글은 봇 글 경로에 맞지 않는다");
  assert.equal(matchAgentRoute(routes, { ...reminder, match_text: "점심 공지" }), null);
});

t("S1 답 나누기 — 빈 글 · 경계 · 긴 한 줄", () => {
  assert.deepEqual(splitReply("   "), []);
  assert.equal(REPLY_CHUNK, 3500);
  assert.deepEqual(splitReply("가".repeat(3500)), ["가".repeat(3500)]);
  assert.deepEqual(splitReply("가".repeat(3501)).map((x) => x.length), [3500, 1]);
  const two = splitReply(`${"가".repeat(3000)}\n${"나".repeat(1000)}`);
  assert.deepEqual(two.map((x) => x.length), [3000, 1000], "줄 경계에서 자른다");
  assert.equal(splitReply(`첫줄\n${"다".repeat(8000)}\n끝줄`).join("").replace(/\n/g, "").length, 2 + 8000 + 2, "글이 사라지지 않는다");
});

t("P1 보낼 말", () => {
  const p = bridgePrompt({ agentName: "라온", who: "김하나", external: false, on: "mention", text: "오늘 일정?", thread: ["- 이: 앞 글"], nowText: "2026-12-02 10:00", routine: null });
  assert.match(p, /라이블리 구성원 김하나/);
  assert.match(p, /이 스레드의 앞 글[\s\S]*- 이: 앞 글/);
  assert.match(p, /스레드에 그대로 올라간다/);
  assert.doesNotMatch(p, /옮기지 말고/);
  const x = bridgePrompt({ agentName: "라온", who: "U9", external: true, on: "dm", text: "자료 줘", thread: [], nowText: "t", routine: "scrum" });
  assert.match(x, /구성원이 아닌 사람/);
  assert.match(x, /옮기지 말고/);
  assert.match(x, /리듬의 신호/);
  assert.doesNotMatch(x, /앞 글/);
});

t("E1 · E2 슬랙 자리", () => {
  const v = (o: Record<string, unknown>) => ({ forward: true, reason: null, kind: "events_api", type: "message", subtype: "", key: "e:1", alt_key: null, channel: "C0AAAAAA1", ts: "20.2",
    thread_ts: null, slack_user: "U1", bot_authored: false, team_id: "T1", explicit: false, reactable: true, ...o }) as never;
  const env = (event: Record<string, unknown>) => ({ type: "events_api", envelope_id: "x", payload: { event } }) as never;
  assert.equal(slackAgentPlace(env({ type: "app_mention", text: "<@UBOT> 안녕" }), v({ type: "app_mention", subtype: null }))?.on, "mention");
  assert.equal(slackAgentPlace(env({ type: "message", channel_type: "im", text: "질문" }), v({}))?.on, "dm");
  const inThread = slackAgentPlace(env({ type: "message", text: "답글", thread_ts: "5.5" }), v({}));
  assert.deepEqual({ on: inThread?.on, thread_ts: inThread?.thread_ts, in_thread: inThread?.in_thread, top: inThread?.top_level }, { on: "message", thread_ts: "5.5", in_thread: true, top: false });
  const bot = slackAgentPlace(env({ type: "message", subtype: "bot_message", bot_id: "BREM", text: "", blocks: [{ text: "스크럼" }] }), v({ subtype: "bot_message", bot_authored: true, slack_user: null }));
  assert.deepEqual({ on: bot?.on, from_bot: bot?.from_bot, sender: bot?.sender, top: bot?.top_level, has: /스크럼/.test(bot?.match_text ?? "") }, { on: "message", from_bot: true, sender: "BREM", top: true, has: true });
  assert.equal(slackAgentPlace(env({ type: "reaction_added" }), v({ type: "reaction_added", subtype: null })), null);
  assert.equal(slackAgentPlace(env({ type: "message", subtype: "message_changed" }), v({ subtype: "message_changed" })), null);
  assert.equal(slackAgentPlace(env({}), v({ kind: "interactive", type: "block_actions" })), null);
  assert.equal(slackAgentPlace(env({ type: "app_mention" }), v({ type: "app_mention", channel: null })), null);
});

t("W1 쓰기 범위", () => {
  const r = normalizeWrites([{ bridge: "Raon", places: ["C0AAAAAA1"] }, { bridge: "raon", places: ["C0BBBBBB2", "C0AAAAAA1"] }, { bridge: "empty", places: [] }]);
  assert.deepEqual(r, { writes: [{ bridge: "raon", places: ["C0AAAAAA1", "C0BBBBBB2"] }], errors: [] });
  assert.equal(normalizeWrites([{ bridge: "x y", places: [] }, { bridge: "ok", places: ["#general"] }, "no"]).errors.length, 3);
  assert.equal(mayWrite(r.writes, "raon", "C0BBBBBB2"), true);
  assert.equal(mayWrite(r.writes, "raon", "C0CCCCCC3"), false);
  assert.equal(mayWrite(r.writes, "other", "C0AAAAAA1"), false);
  assert.equal(mayWrite(null, "raon", "C0AAAAAA1"), false);
});

console.log(`# ${pass} pass`);
