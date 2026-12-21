// 슬랙 표기 · 단추 · 이벤트 읽기(#6668) — 순수. 틀리면 에이전트가 슬랙 표기를 그대로 읽거나, 답이 채널 전체를 부르거나, 남의 단추를 우리 것으로 읽는다.
import test from "node:test";
import assert from "node:assert/strict";
import { bodyText, messageArgs, readPress } from "./blocks.js";
import { fromSlackText, mentionedIds, quiet } from "./text.js";
import { conversationVerdict, slackSignal } from "./receive.js";
import type { BridgeRow } from "../../org/bridge/plan.js";
import type { SocketEnvelope } from "../../org/bridge/slack/plan.js";
import { buildSlackAgentManifest, missingAgentScopes, parseSlackAgentInstall, SLACK_AGENT_BOT_SCOPES } from "../../org/credentials/slack-agent-app.js";
import { slackManifestProblems } from "../../org/credentials/slack-oauth.js";

const TOKEN = "t".repeat(32), PLACE = { channel: "C1", scope: null, ts: "2.1", root: "1.1", external: null } as const;
const BOT = { user_id: "UBOT", bot_id: "BBOT", team_id: "T1" };
const bridge = (o: Partial<BridgeRow> = {}): BridgeRow => ({ id: "liv", transport: "slack_socket", events: ["message"], places: [], bot_events: false, bot_ids: [], ...o }) as BridgeRow;
const ev = (event: Record<string, unknown>): SocketEnvelope => ({ envelope_id: "x", type: "events_api", payload: { type: "event_callback", team_id: "T1", event_id: "Ev1", event } });
const read = (e: SocketEnvelope, b = bridge()): ReturnType<typeof slackSignal> => slackSignal(e, conversationVerdict(e, b, BOT), BOT);

test("슬랙 글 → 표준 글", () => {
  const names = new Map([["U2", "유두리"]]);
  const f = (s: string): string => fromSlackText(s, { botUserId: "UBOT", names });
  assert.equal(f("<@UBOT> <@U2> 님 일정 봐 줘"), "@유두리 님 일정 봐 줘");
  assert.equal(f("<@UBOT>, 안녕 <@UBOT>"), "안녕");
  assert.equal(f("<@U9> 확인"), "@슬랙 사용자 확인", "모르는 사람의 번호를 이름처럼 넘기지 않는다");
  assert.equal(f("<https://a.b/c|문서> · <https://a.b/d> · <#C1|공지> · <!channel>"), "[문서](https://a.b/c) · https://a.b/d · #공지 · @channel");
  assert.equal(f("a &lt;b&gt; &amp; c"), "a <b> & c");
  assert.deepEqual(mentionedIds("<@U1> <@U2|두리> <@U1>"), ["U1", "U2"]);
});

test("답 글은 채널 전체도 사람도 부르지 않는다", () => {
  assert.equal(quiet("<!channel> <!here|여기> <!subteam^S1|@팀> <@U1> <@U2|두리>"), "@channel @here @팀 @사용자 @두리");
  assert.equal(bodyText({ text: "<!channel> 공지" }), "@channel 공지");
});

test("보낼 칸 — 답은 마크다운 하나, 단추가 붙었다 떨어지는 글은 블록 · 단추에는 뜻을 싣지 않는다", () => {
  assert.deepEqual(messageArgs({ text: "**답**" }, false), { markdown_text: "**답**" });
  const rich = messageArgs({ text: "진행" }, true);
  assert.equal("markdown_text" in rich, false); assert.deepEqual(rich.blocks, [{ type: "markdown", text: "진행" }]);
  const a = JSON.stringify(messageArgs({ text: "연봉 표를 읽어도 될까요?", controls: { kind: "approval", token: TOKEN, options: [{ label: "이번만 허용", tone: "yes" }, { label: "거절", tone: "no" }] }, call: { label: "승인할 분", people: ["U1", "<x>"] } }, true));
  assert.ok(a.includes(TOKEN) && a.includes("<@U1>") && a.includes("\"danger\"")); assert.equal(/once|deny|<x>/.test(a), false);
  const many = messageArgs({ text: "?", controls: { kind: "choice", token: TOKEN, options: Array.from({ length: 25 }, (_, n) => ({ label: `안 ${n}` })), multiple: true, allowText: false } }, true);
  assert.equal((many.blocks as unknown[]).length, 1, "체크박스 상한을 넘으면 단추 없이 번호로 받는다"); assert.ok(String((many.blocks as Array<{ text: string }>)[0]!.text).includes("25. 안 24"));
  const one = messageArgs({ text: "?", controls: { kind: "choice", token: TOKEN, options: [{ label: "가".repeat(200) }], multiple: false, allowText: true } }, true);
  assert.ok(((one.blocks as Array<{ elements?: Array<{ text: { text: string } }> }>)[1]!.elements![0]!.text.text).length <= 75);
});

test("누름 — 우리 단추만 · 몇 번째인지만 읽는다", () => {
  const press = (action: Record<string, unknown>, more: Record<string, unknown> = {}): ReturnType<typeof readPress> => readPress({ type: "block_actions", actions: [action], ...more }, PLACE, "U1");
  assert.equal(press({ action_id: "ok", value: TOKEN }), null, "앱의 단추");
  assert.deepEqual(press({ action_id: "lvm:pick:1", value: TOKEN }), { kind: "press", place: PLACE, sender: { externalId: "U1" }, token: TOKEN, act: "pick", index: 1, selected: [1] });
  assert.equal((press({ action_id: "lvm:stop", value: TOKEN }) as { act: string }).act, "stop");
  assert.equal(press({ action_id: "lvm:mark" }), "idle"); assert.equal(press({ action_id: "lvm:pick:0", value: "짧다" }), "idle");
  const s = press({ action_id: "lvm:submit", value: TOKEN }, { state: { values: { b: { "lvm:mark": { selected_options: [{ value: "2" }, { value: "0" }, { value: "99" }] } } } } });
  assert.deepEqual((s as { selected: number[] }).selected, [0, 2]);
});

test("이벤트 → 공통 꼴 — 멘션 · DM · 답글 · 그룹 DM · 중단 · 봇 글", () => {
  const m = read(ev({ type: "app_mention", channel: "C1", user: "U1", ts: "1.1", text: "<@UBOT> 안녕" }));
  assert.ok(m && m !== "idle" && m.kind === "post" && m.called && m.place.root === null && m.place.scope === null);
  const d = read(ev({ type: "message", channel: "D1", channel_type: "im", user: "U1", ts: "1.1", text: "안녕" }));
  assert.ok(d && d !== "idle" && d.kind === "post" && d.called && d.place.scope === "person");
  const r = read(ev({ type: "message", channel: "C1", channel_type: "channel", user: "U1", ts: "2.1", thread_ts: "1.1", text: "<@U2> 봐 줘", files: [{ id: "F1", name: "a.pdf", mimetype: "application/pdf", size: 10 }] }));
  assert.ok(r && r !== "idle" && r.kind === "post" && !r.called && r.forOthers && r.place.root === "1.1"); assert.deepEqual(r.attachments, [{ id: "F1", name: "a.pdf", mime: "application/pdf", size: 10 }]);
  const g = read(ev({ type: "message", channel: "G1", channel_type: "mpim", user: "U1", ts: "1.1", text: "<@UBOT> 우리끼리" }));
  assert.ok(g && g !== "idle" && g.kind === "post" && g.called && g.place.scope === "group", "그룹 DM 은 멘션 이벤트가 오지 않는다");
  const s = read(ev({ type: "agent_session_stopped", channel: "C1", user: "U1", thread_ts: "1.1", event_ts: "3.1", streaming_message_ts: ["2.2"] }));
  assert.deepEqual(s, { kind: "stop", place: { channel: "C1", scope: null, ts: null, root: "1.1", external: null }, sender: { externalId: "U1" }, stoppedStreams: ["2.2"] });
  assert.equal(read(ev({ type: "message", channel: "C1", bot_id: "B2", subtype: "bot_message", ts: "1.1", text: "신호" }), bridge({ bot_events: true })), null, "봇 글은 종전 신호 경로로");
  assert.equal(read(ev({ type: "message", channel: "D1", channel_type: "im", user: "UBOT", bot_id: "BBOT", ts: "1.1", text: "내 답" })), null, "이 봇 자신의 글(고리)");
  assert.equal(read(ev({ type: "message", subtype: "message_changed", channel: "D1", channel_type: "im", message: { user: "U1" }, ts: "1.1" })), null, "고친 글");
  assert.equal(read(ev({ type: "message", channel: "C1", channel_type: "channel", user: "U1", user_team: "T9", ts: "1.1", text: "<@UBOT> 안녕" })), null, "다른 회사 사람(슬랙 커넥트)");
});

test("채널을 고른 다리 — 고르지 않은 채널은 받지 않지만, 본인 DM 의 승인 단추는 받는다", () => {
  const b = bridge({ places: ["C1"] });
  assert.equal(read(ev({ type: "app_mention", channel: "C2", user: "U1", ts: "1.1", text: "<@UBOT> 안녕" }), b), null);
  const click = (id: string): SocketEnvelope => ({ envelope_id: "y", type: "interactive", payload: { type: "block_actions", trigger_id: "tr", team: { id: "T1" }, user: { id: "U1" }, channel: { id: "D7" }, container: { message_ts: "5.1" }, actions: [{ action_id: id, value: TOKEN }] } });
  const p = read(click("lvm:pick:0"), b); assert.ok(p && p !== "idle" && p.kind === "press" && p.place.scope === "person");
  assert.equal(read(click("other"), b), null);
});

test("대화용 슬랙 앱 — 봇 권한만 · 중단 이벤트를 구독 · 슬랙 규칙을 지킨다 · 쓸 수 없는 설치는 까닭을 말한다", () => {
  const m = buildSlackAgentManifest({ requestUrl: "https://app.example/hooks" }) as { oauth_config: { scopes: Record<string, unknown> }; settings: { socket_mode_enabled: boolean; event_subscriptions: { bot_events: string[]; request_url?: string }; interactivity: { request_url?: string } }; features: { agent_view: { agent_description: string } } };
  assert.deepEqual(slackManifestProblems(m as unknown as Record<string, unknown>), []);
  assert.deepEqual(Object.keys(m.oauth_config.scopes), ["bot"], "사람의 개인 자료 권한을 묻지 않는다");
  assert.ok(m.settings.event_subscriptions.bot_events.includes("agent_session_stopped")); assert.equal(m.settings.socket_mode_enabled, false); assert.ok(m.features.agent_view.agent_description.length <= 300);
  const socket = buildSlackAgentManifest() as typeof m; assert.equal(socket.settings.socket_mode_enabled, true); assert.equal("request_url" in socket.settings.interactivity, false);
  const tok = ["xoxb", "1", "2", "abc"].join("-");
  const ok = { ok: true, access_token: tok, bot_user_id: "UBOT", app_id: "A1BC", scope: "chat:write", team: { id: "T1BC", name: "팀" }, authed_user: { id: "U1" }, is_enterprise_install: false };
  assert.deepEqual(parseSlackAgentInstall(ok), { botToken: tok, scopes: ["chat:write"], botUserId: "UBOT", appId: "A1BC", team: { id: "T1BC", name: "팀" }, installer: "U1" });
  assert.equal(missingAgentScopes(["chat:write"]).length, SLACK_AGENT_BOT_SCOPES.length - 1);
  for (const bad of [{ ...ok, ok: false, error: "invalid_code" }, { ...ok, is_enterprise_install: true }, { ...ok, access_token: "xoxe.xoxb-1" }, { ...ok, team: null }, { ...ok, team: { id: "../x" } }]) {
    assert.throws(() => parseSlackAgentInstall(bad), (e: Error) => !e.message.includes("xox"));
  }
});
