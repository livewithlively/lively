// 다리 — 슬랙 받는 코드의 순수 판정 단위 시험 — 엣지 표 E(envelope) · N(슬랙 다리 칸) · C(낡은 slack_bridge_call) · J(작업 본문) · 연결 보조(spec-1782)
//  · 보내기 · 거르기 범용화(spec-bridge-egress-filter — C1~C7 · N4 · N4b · E7b · E7c · E20~E31 · J3)
//  · 공통 다리(spec-bridge-unify — 칸 이름 places · bot_events · transport · C6 «보내기는 채널을 가리지 않는다» · I1 공통 코어에 넘기는 모양).
// 실행: npm run build && node --test dist/org/bridge/slack/plan.test.js
import test from "node:test";
import assert from "node:assert/strict";
import { HttpError } from "../../../http-error.js";
import {
  BRIDGE_CALL_ARGS_MAX, BRIDGE_CALL_BLOCKED, DEFAULT_BRIDGE_EVENTS, bridgeCallPlan, bridgeJobBody, envelopeVerdict, formBodyOf, isSlackSocketUrl,
  reconnectDelayMs, socketAppIdOf, toInbound, wantsEvent, type BotIdentity, type SocketEnvelope,
} from "./plan.js";
import { normalizeBridgeInput } from "../input.js";
import { parseTokenRef, shortError, type BridgeRow } from "../plan.js";

const BOT: BotIdentity = { user_id: "UBOT", bot_id: "BBOT", team_id: "T1" };
const F = (o: Partial<Pick<BridgeRow, "events" | "places" | "bot_events">> & { bot_ids?: string[] } = {}) => ({ events: ["message", "app_mention", "block_actions"], places: ["C1"], bot_events: false, ...o });
const evEnv = (event: Record<string, unknown>, o: Record<string, unknown> = {}): SocketEnvelope => ({
  envelope_id: "env-1", type: "events_api",
  payload: { token: "verif-tok", team_id: "T1", api_app_id: "A1", type: "event_callback", event_id: "Ev1", event_time: 1700000000, event, ...o },
});
const msg = (o: Record<string, unknown> = {}) => evEnv({ type: "message", channel: "C1", user: "U1", text: "안녕", ts: "100.1", ...o });
const ia = (payload: Record<string, unknown>): SocketEnvelope => ({ envelope_id: "env-i", type: "interactive", payload: { token: "verif-tok", ...payload } });
const btn = (o: Record<string, unknown> = {}) => ia({
  type: "block_actions", trigger_id: "trig-1", user: { id: "U1", team_id: "T1" }, team: { id: "T1" },
  channel: { id: "C1" }, container: { type: "message", channel_id: "C1", message_ts: "200.1" }, message: { ts: "200.1", thread_ts: "199.9" },
  actions: [{ action_id: "ok", value: "yes" }], response_url: "https://hooks.slack.com/actions/x", ...o,
});

test("E1 · E2 사람 글 — 넘김 · 열쇠 · 채널 · ts · 스레드", () => {
  const v = envelopeVerdict(msg(), F(), BOT);
  assert.equal(v.forward, true, String(v.reason));
  assert.equal(v.key, "e:Ev1"); assert.equal(v.kind, "events_api"); assert.equal(v.type, "message");
  assert.equal(v.channel, "C1"); assert.equal(v.ts, "100.1"); assert.equal(v.thread_ts, "100.1"); assert.equal(v.slack_user, "U1");
  assert.equal(v.explicit, false, "채널의 평범한 글은 봇을 부른 것이 아니다"); assert.equal(v.bot_authored, false);
  const r = envelopeVerdict(msg({ thread_ts: "90.0", ts: "100.2" }), F(), BOT);
  assert.equal(r.thread_ts, "90.0", "E2 답글의 스레드는 부모 ts");
});

test("E3 · E4 종류 · 채널 거르기 — places 가 비면 모든 채널", () => {
  assert.equal(envelopeVerdict(evEnv({ type: "reaction_added", user: "U1", item: { type: "message", channel: "C1", ts: "1.1" } }), F(), BOT).forward, false, "E3 고르지 않은 종류");
  assert.equal(envelopeVerdict(msg({ channel: "C9" }), F(), BOT).forward, false, "E4a 고르지 않은 채널");
  assert.match(String(envelopeVerdict(msg({ channel: "C9" }), F(), BOT).reason), /채널/);
  assert.equal(envelopeVerdict(msg({ channel: "C9" }), F({ places: [] }), BOT).forward, true, "E4b places 빈 목록 = 모든 채널");
});

test("E5 이 봇 자신의 글은 늘 거른다 — bot_events 를 켜도(답이 다시 이벤트로 돌아오는 고리)", () => {
  assert.equal(envelopeVerdict(msg({ user: undefined, bot_id: "BBOT", subtype: "bot_message" }), F({ bot_events: true }), BOT).forward, false, "E5a bot_id");
  assert.equal(envelopeVerdict(msg({ user: "UBOT", bot_id: "BBOT" }), F({ bot_events: true }), BOT).forward, false, "E5a 앱이 chat.postMessage 로 단 글(user=봇)");
  assert.equal(envelopeVerdict(msg({ user: "UBOT" }), F({ bot_events: true }), BOT).forward, false, "E5b 봇 user");
  assert.equal(envelopeVerdict(evEnv({ type: "app_mention", channel: "C1", user: "UBOT", ts: "1.1" }), F({ bot_events: true }), BOT).forward, false, "E5b 봇이 저를 태그");
  //  E5c 봇 신원을 모를 때 — 다른 봇 글은 bot_events 꺼짐이면 거른다(봇 글 판정은 신원과 무관)
  assert.equal(envelopeVerdict(msg({ user: undefined, bot_id: "BX", subtype: "bot_message" }), F(), { user_id: null, bot_id: null, team_id: null }).forward, false);
});

test("E6 다른 봇 · 워크플로 글 — bot_events 꺼짐이면 거름 · 켜면 넘김(사람 없음)", () => {
  const wf = msg({ user: undefined, bot_id: "BWF", subtype: "bot_message", bot_profile: { name: "업무 요청" } });
  assert.equal(envelopeVerdict(wf, F(), BOT).forward, false, "E6a");
  const v = envelopeVerdict(wf, F({ bot_events: true }), BOT);
  assert.equal(v.forward, true, String(v.reason)); assert.equal(v.bot_authored, true); assert.equal(v.slack_user, null, "E6b 글쓴이는 사람이 아니다");
  //  새 워크플로는 subtype 없이 bot_id 만 싣기도 한다
  const wf2 = msg({ user: "UWF", bot_id: "BWF" });
  assert.equal(envelopeVerdict(wf2, F(), BOT).forward, false, "E6a bot_id 만 있는 글도 봇 글");
  assert.equal(envelopeVerdict(wf2, F({ bot_events: true }), BOT).bot_authored, true);
});

test("E7 글이 아닌 메시지 이벤트(고침 · 지움 · 들어옴)는 거르고, 스레드 방송 · 파일 공유는 넘긴다", () => {
  for (const st of ["message_changed", "message_deleted", "channel_join", "channel_topic"]) {
    assert.equal(envelopeVerdict(msg({ subtype: st }), F(), BOT).forward, false, st);
  }
  for (const st of ["thread_broadcast", "file_share"]) assert.equal(envelopeVerdict(msg({ subtype: st }), F(), BOT).forward, true, st);
});

test("E8 다른 워크스페이스 — payload 팀 · 글쓴이 팀이 봇 팀과 다르면 거름 · 봇 팀을 모르면 거르지 않는다", () => {
  assert.equal(envelopeVerdict(msg({}, ), F(), { ...BOT, team_id: "T2" }).forward, false, "E8a");
  assert.equal(envelopeVerdict(msg({ user_team: "T9" }), F(), BOT).forward, false, "E8b Slack Connect");
  assert.equal(envelopeVerdict(msg({ user_team: "T9" }), F(), { ...BOT, team_id: null }).forward, true, "E8c 봇 팀 모름");
});

test("E9 봇을 직접 부른 것 — 태그 · DM 은 explicit", () => {
  assert.equal(envelopeVerdict(evEnv({ type: "app_mention", channel: "C1", user: "U1", ts: "1.1" }), F(), BOT).explicit, true, "E9a");
  const dm = envelopeVerdict(msg({ channel: "D1", channel_type: "im" }), F({ places: [] }), BOT);
  assert.equal(dm.forward, true); assert.equal(dm.explicit, true, "E9b");
});

test("E10 · E11 열쇠 — event_id 없으면 envelope_id · 둘 다 없으면 거름 · event_callback 아니면 거름", () => {
  const p = msg();
  delete (p.payload as Record<string, unknown>).event_id;
  assert.equal(envelopeVerdict(p, F(), BOT).key, "v:env-1", "E10a");
  delete (p as Record<string, unknown>).envelope_id;
  assert.equal(envelopeVerdict(p, F(), BOT).forward, false, "E10b");
  assert.equal(envelopeVerdict(evEnv({ type: "message", channel: "C1", user: "U1", ts: "1.1" }, { type: "app_rate_limited" }), F(), BOT).forward, false, "E11");
});

test("E12 상호작용(버튼) — 넘김 · 열쇠 trigger · 채널 · 메시지 ts · explicit / 모달(채널 없음) · 누른 사람 없음 · 고르지 않은 종류는 거름", () => {
  const v = envelopeVerdict(btn(), F(), BOT);
  assert.equal(v.forward, true, String(v.reason)); assert.equal(v.kind, "interactive"); assert.equal(v.key, "i:trig-1");
  assert.equal(v.channel, "C1"); assert.equal(v.ts, "200.1"); assert.equal(v.thread_ts, "199.9"); assert.equal(v.slack_user, "U1"); assert.equal(v.explicit, true);
  const modal = ia({ type: "view_submission", trigger_id: "t2", user: { id: "U1", team_id: "T1" }, view: { id: "V1" } });
  assert.equal(envelopeVerdict(modal, F({ events: ["view_submission"] }), BOT).forward, false, "E12b 채널을 골랐는데 채널 없는 모달");
  assert.equal(envelopeVerdict(modal, F({ events: ["view_submission"], places: [] }), BOT).forward, true, "E12b' 채널을 안 골랐으면 모달도 넘김");
  assert.equal(envelopeVerdict(btn({ user: undefined }), F(), BOT).forward, false, "E12c");
  assert.equal(envelopeVerdict(btn(), F({ events: ["message"] }), BOT).forward, false, "E12d");
  const noTrig = btn({ trigger_id: undefined });
  assert.equal(envelopeVerdict(noTrig, F(), BOT).key, "v:env-i", "trigger 없으면 envelope_id");
});

test("E13 · E14 · E15 · E16 — 다른 envelope · 숨은 이벤트 · 글쓴이 없음 · 반응 이벤트의 대상", () => {
  assert.equal(envelopeVerdict({ envelope_id: "e", type: "slash_commands", payload: { command: "/x", user_id: "U1", channel_id: "C1" } }, F(), BOT).forward, false, "E13");
  assert.equal(envelopeVerdict({ envelope_id: "e", type: "hello" }, F(), BOT).forward, false);
  assert.equal(envelopeVerdict(msg({ hidden: true }), F(), BOT).forward, false, "E14");
  assert.equal(envelopeVerdict(msg({ user: undefined }), F(), BOT).forward, false, "E15");
  const r = envelopeVerdict(evEnv({ type: "reaction_added", user: "U1", reaction: "+1", item: { type: "message", channel: "C1", ts: "5.5" } }), F({ events: ["reaction_added"] }), BOT);
  assert.equal(r.forward, true, String(r.reason)); assert.equal(r.channel, "C1"); assert.equal(r.ts, "5.5", "E16");
});

test("J1 · J2 작업 본문 — 이벤트 · 열쇠 · 다리 · 사람이 실리고, 슬랙 검증 토큰은 어디에도 없다", () => {
  const at = new Date("2026-11-20T01:02:03.000Z");
  const e = msg();
  const v = envelopeVerdict(e, F(), BOT);
  const b = bridgeJobBody(e, v, "ops", { slack_user: "U1", member: "alice", via: "email" }, at);
  assert.equal(b.kind, "events_api"); assert.equal(b.bridge, "ops"); assert.equal(b.event_id, "Ev1"); assert.equal(b.team_id, "T1");
  assert.equal(b.received_at, "2026-11-20T01:02:03.000Z");
  assert.deepEqual(b.actor, { slack_user: "U1", member: "alice", via: "email" });
  assert.equal((b.event as { text?: string }).text, "안녕");
  assert.ok(!JSON.stringify(b).includes("verif-tok"), "J1 검증 토큰이 없다");
  const i = btn();
  const bi = bridgeJobBody(i, envelopeVerdict(i, F(), BOT), "ops", { slack_user: "U1", member: "alice", via: "identity" }, at);
  assert.equal(bi.kind, "interactive");
  assert.equal((bi.payload as { type?: string }).type, "block_actions");
  assert.deepEqual((bi.payload as { actions?: unknown }).actions, [{ action_id: "ok", value: "yes" }], "J2 나머지는 그대로");
  assert.ok(!JSON.stringify(bi).includes("verif-tok"), "J2 검증 토큰을 뺐다");
});

// ── N 다리 설정 ──
const statusOf = (e: unknown): number => (e instanceof HttpError ? e.status : -1);
const throws400 = (fn: () => unknown, re?: RegExp): void => {
  let err: unknown = null;
  try { fn(); } catch (e) { err = e; }
  assert.equal(statusOf(err), 400, `400 을 기대 — ${String(err)}`);
  if (re) assert.match((err as Error).message, re);
};
const base = { id: "ops", transport: "slack_socket", app_id: "policy", route: "/api/slack/event", app_token: "slack_bridge_app:ops", bot_token: "slack_bridge_bot:ops" };

test("N1 최소 새 다리 — 기본값", () => {
  const b = normalizeBridgeInput(base, null, "boss");
  assert.deepEqual(b.events, DEFAULT_BRIDGE_EVENTS); assert.deepEqual(b.places, []); assert.equal(b.enabled, true); assert.equal(b.bot_events, false);
  assert.equal(b.run_as, null); assert.equal(b.react, null);
  assert.deepEqual(b.app_token_ref, { owner: "gateway", kind: "slack_bridge_app", scope_key: "ops" });
});

test("N1b run_as_human — 기본 꺼짐 · 켜려면 bot_ids 가 있어야 한다 · 앞 값을 이어 쓴다 · \"true\" 글도 받는다", () => {
  assert.equal(normalizeBridgeInput(base, null, "boss").run_as_human, false);
  throws400(() => normalizeBridgeInput({ ...base, run_as: "runner", bot_events: true, run_as_human: true }, null, "boss"), /bot_ids/);
  const on = normalizeBridgeInput({ ...base, run_as: "runner", bot_events: true, bot_ids: ["BWF"], run_as_human: true }, null, "boss");
  assert.equal(on.run_as_human, true);
  assert.equal(normalizeBridgeInput({ ...base, bot_ids: ["BWF"], run_as_human: "true" }, null, "boss").run_as_human, true);
  //  고칠 때 생략하면 앞 값 그대로 — 앞 값이 켜져 있는데 bot_ids 를 비우면 거절(켠 채로 모든 봇 글을 사람의 질문으로 보지 않게)
  const prev = { ...on, status: {}, created_at: null, updated_at: null, updated_by: null };
  assert.equal(normalizeBridgeInput({ id: "ops" }, prev, "boss").run_as_human, true);
  throws400(() => normalizeBridgeInput({ id: "ops", bot_ids: [] }, prev, "boss"), /bot_ids/);
  assert.equal(normalizeBridgeInput({ id: "ops", bot_ids: [], run_as_human: false }, prev, "boss").run_as_human, false);
});

test("N2 id 경계(40/41) · 앱 · 라우트(메서드 앞머리 · /_lively)", () => {
  assert.equal(normalizeBridgeInput({ ...base, id: "a".repeat(40) }, null, "boss").id, "a".repeat(40));
  throws400(() => normalizeBridgeInput({ ...base, id: "a".repeat(41) }, null, "boss"));
  throws400(() => normalizeBridgeInput({ ...base, id: "Ops!" }, null, "boss"));
  throws400(() => normalizeBridgeInput({ ...base, app_id: undefined }, null, "boss"), /app_id/);
  throws400(() => normalizeBridgeInput({ ...base, route: undefined }, null, "boss"), /route/);
  assert.equal(normalizeBridgeInput({ ...base, route: "POST /api/slack/event" }, null, "boss").route, "/api/slack/event");
  throws400(() => normalizeBridgeInput({ ...base, route: "GET /api/x" }, null, "boss"), /POST/);
  throws400(() => normalizeBridgeInput({ ...base, route: "/_lively/x" }, null, "boss"));
  throws400(() => normalizeBridgeInput({ ...base, route: "api/x" }, null, "boss"));
});

test("N3 금고 참조 — 글 · 객체 · 남의 개인 칸 거절 · 본인 칸 허용 · 같은 칸 거절 · 토큰 값을 붙여도 오류 글에 값이 없다", () => {
  const o = normalizeBridgeInput({ ...base, app_token: { kind: "slack_bridge_app", scope_key: "x" } }, null, "boss");
  assert.deepEqual(o.app_token_ref, { owner: "gateway", kind: "slack_bridge_app", scope_key: "x" });
  throws400(() => normalizeBridgeInput({ ...base, app_token: { owner: "member:alice", kind: "k" } }, null, "boss"), /본인/);
  assert.equal(normalizeBridgeInput({ ...base, app_token: { owner: "member:boss", kind: "k" } }, null, "boss").app_token_ref?.owner, "member:boss");
  throws400(() => normalizeBridgeInput({ ...base, bot_token: "slack_bridge_app:ops" }, null, "boss"), /같은 금고 칸/);
  const tok = ["xoxb", "1111", "2222", "AbCdEfGhIjKl"].join("-");   // 조각으로 — 토큰 꼴 리터럴을 남기지 않는다(secret-scan)
  let err: unknown = null;
  try { parseTokenRef(tok, "bot_token", "boss"); } catch (e) { err = e; }
  assert.equal(statusOf(err), 400);
  assert.ok(!String((err as Error).message).includes("AbCdEfGhIjKl"), "N3d 오류 글에 토큰 값이 없다");
  throws400(() => parseTokenRef(42, "x", "boss"));
});

test("N4 events · places — 종류는 가리지 않는다(꼴만) · 빈 목록 · 채널 id 꼴 · 100/101", () => {
  const ev = ["pin_added", "message.message_changed", "message.*", "*", "slash_commands", "reaction_added", "view_submission"];
  assert.deepEqual(normalizeBridgeInput({ ...base, events: ev }, null, "boss").events, ev, "N4 모르는 종류도 꼴이 맞으면 저장(다리는 종류 목록을 갖지 않는다)");
  throws400(() => normalizeBridgeInput({ ...base, events: [] }, null, "boss"));
  throws400(() => normalizeBridgeInput({ ...base, places: ["#general"] }, null, "boss"), /id/);
  const ch = (n: number) => Array.from({ length: n }, (_, i) => `C${String(i).padStart(4, "0")}`);
  assert.equal(normalizeBridgeInput({ ...base, places: ch(100) }, null, "boss").places.length, 100);
  throws400(() => normalizeBridgeInput({ ...base, places: ch(101) }, null, "boss"));
  assert.deepEqual(normalizeBridgeInput({ ...base, places: "C0TESTCH01, G0AAA1111 C0TESTCH01" }, null, "boss").places, ["C0TESTCH01", "G0AAA1111"], "쉼표 · 빈칸 글 · 중복 제거");
});

test("N5 고치기 — 생략한 칸은 그대로 · null 은 지움 · 이모지 콜론", () => {
  const prev = { ...normalizeBridgeInput({ ...base, places: ["C0TESTCH01"], run_as: "bot-runner", react: "eyes", bot_events: true }, null, "boss"),
    status: {}, created_at: null, updated_at: null, updated_by: null } as BridgeRow;
  const b = normalizeBridgeInput({ id: "ops" }, prev, "boss");
  assert.deepEqual(b.places, ["C0TESTCH01"]); assert.equal(b.run_as, "bot-runner"); assert.equal(b.react, "eyes"); assert.equal(b.bot_events, true); assert.equal(b.route, "/api/slack/event");
  const c = normalizeBridgeInput({ id: "ops", run_as: null, react: ":white_check_mark:" }, prev, "boss");
  assert.equal(c.run_as, null); assert.equal(c.react, "white_check_mark");
});

// ── C 앱 호출 ──
test("C1 메서드는 가리지 않는다 — 꼴이 맞는 슬랙 메서드는 그대로 통과(봇 권한이 경계)", () => {
  for (const m of ["users.list", "users.info", "conversations.history", "chat.update", "chat.scheduleMessage", "files.getUploadURLExternal",
    "files.completeUploadExternal", "views.publish", "reactions.add", "admin.apps.approved.list", "chat.delete.all"]) {
    assert.equal(bridgeCallPlan(m, {}).method, m, m);
  }
  assert.equal(bridgeCallPlan("  conversations.history  ", {}).method, "conversations.history", "앞뒤 빈칸은 뗀다");
});

test("C2 메서드 꼴이 아니면 400 — 빈 글 · 점 없음 · 빈 칸 · 경로 · 대문자 시작 · 숫자 시작 · 글 아님", () => {
  for (const m of ["", "chat", "chat.", ".x", "chat..postMessage", "chat.post Message", "chat/../x", "chat.post-message", "1chat.x", "Chat.postMessage",
    "chat.postMessage?x=1", "chat.postMessage#a", "a.b.c.d.e.f", `chat.${"a".repeat(42)}`]) {
    throws400(() => bridgeCallPlan(m, {}), /메서드/);
  }
  throws400(() => bridgeCallPlan(42, {}));
  throws400(() => bridgeCallPlan(undefined, {}));
});

test("C3 봇 토큰을 거두거나 바꾸는 메서드는 막는다 — auth.revoke · apps.uninstall · oauth.* · openid.* (auth.test 는 된다)", () => {
  for (const m of ["auth.revoke", "apps.uninstall", "oauth.access", "oauth.v2.access", "oauth.v2.exchange", "openid.connect.token", "auth.Revoke", "apps.Uninstall", "oauth.V2.access"]) {
    throws400(() => bridgeCallPlan(m, {}), /토큰/);
  }
  assert.deepEqual([...BRIDGE_CALL_BLOCKED], ["auth.revoke", "apps.uninstall", "oauth.*", "openid.*"]);
  assert.equal(bridgeCallPlan("auth.test", {}).method, "auth.test");
  assert.equal(bridgeCallPlan("apps.event.authorizations.list", {}).method, "apps.event.authorizations.list", "apps.uninstall 만 — apps. 앞머리 전체가 아니다");
});

test("C4 args 모양 · token 칸", () => {
  throws400(() => bridgeCallPlan("chat.postMessage", "hi"));
  throws400(() => bridgeCallPlan("chat.postMessage", ["C1"]));
  throws400(() => bridgeCallPlan("users.list", { token: "x" }), /token/);
  throws400(() => bridgeCallPlan("chat.postMessage", { channel: "C1", token: "x" }), /token/);
  assert.deepEqual(bridgeCallPlan("users.info", undefined).args, {});
});

test("C3 args 크기 경계 — 정확히 상한은 통과 · 1바이트 넘으면 400", () => {
  const head = JSON.stringify({ channel: "C1", text: "" }).length;
  const exact = { channel: "C1", text: "a".repeat(BRIDGE_CALL_ARGS_MAX - head) };
  assert.equal(Buffer.byteLength(JSON.stringify(exact)), BRIDGE_CALL_ARGS_MAX);
  assert.equal(bridgeCallPlan("chat.postMessage", exact).method, "chat.postMessage");
  throws400(() => bridgeCallPlan("chat.postMessage", { ...exact, text: exact.text + "a" }), /너무 큽니다/);
});

test("C6 보내기는 채널을 가리지 않는다(상민 2026-12-02 — 앱 자격과 같은 경계: 봇 권한 · 봇이 든 채널) — 기록용 채널은 첫 대상", () => {
  //  예전에는 다리에 고른 채널 밖이면 403 이었다. 받기 쪽 거르기(places)만 남기고 보내기는 슬랙이 판정한다(not_in_channel · missing_scope).
  assert.equal(bridgeCallPlan("chat.postMessage", { channel: "C9", text: "x" }).channel, "C9", "아무 채널");
  assert.equal(bridgeCallPlan("conversations.join", { channel: "C9" }).channel, "C9", "봇이 다른 채널에 들어가는 것도 슬랙 권한(channels:join)이 정한다");
  assert.equal(bridgeCallPlan("chat.postMessage", { channel: "D0AAA1111", text: "x" }).channel, "D0AAA1111", "DM");
  assert.equal(bridgeCallPlan("chat.postMessage", { channel: "U0AAA1111", text: "x" }).channel, "U0AAA1111", "사람 id");
});

test("C6b 기록용 채널 — channel · channel_id · channels(쉼표 글 · 목록) · channel_ids 의 첫 값 · 채널 칸 없는 메서드는 null", () => {
  assert.equal(bridgeCallPlan("files.completeUploadExternal", { channel_id: "C9", files: [{ id: "F1" }] }).channel, "C9", "channel_id");
  assert.equal(bridgeCallPlan("files.upload", { channels: "C1, C9", content: "x" }).channel, "C1", "쉼표 글의 첫 값");
  assert.equal(bridgeCallPlan("files.upload", { channels: ["C2", "C9"], content: "x" }).channel, "C2", "목록의 첫 값");
  assert.equal(bridgeCallPlan("canvases.access.set", { canvas_id: "F1", access_level: "write", channel_ids: ["C3"] }).channel, "C3", "channel_ids");
  assert.equal(bridgeCallPlan("users.list", { limit: 200 }).channel, null, "채널 칸이 없는 메서드");
  assert.equal(bridgeCallPlan("conversations.open", { users: "U0AAA1111" }).channel, null, "DM 열기");
});

test("C5 · C7 본문 꼴 · ts — 지금까지 JSON 이던 쓰기 여섯은 JSON, 나머지 메서드는 form · ts · thread_ts · timestamp 를 기록용으로 뽑는다", () => {
  assert.equal(bridgeCallPlan("chat.postMessage", { channel: "C1", text: "x", thread_ts: "1.1" }).json, true);
  assert.equal(bridgeCallPlan("chat.postMessage", { channel: "C1", text: "x", thread_ts: "1.1" }).ts, "1.1");
  assert.equal(bridgeCallPlan("chat.update", { channel: "C1", ts: "2.2", text: "y" }).ts, "2.2");
  assert.equal(bridgeCallPlan("reactions.add", { channel: "C1", timestamp: "3.3", name: "eyes" }).ts, "3.3");
  const ui = bridgeCallPlan("users.info", { user: "U1" });
  assert.equal(ui.json, false); assert.equal(ui.channel, null);
  assert.equal(bridgeCallPlan("conversations.replies", { channel: "C1", ts: "1.1" }).json, false);
  for (const m of ["users.list", "conversations.history", "chat.scheduleMessage", "views.publish", "reactions.remove"]) {
    assert.equal(bridgeCallPlan(m, {}).json, false, `${m} 은 form(모든 메서드가 받는 꼴)`);
  }
  for (const m of ["chat.postMessage", "chat.update", "chat.delete", "chat.postEphemeral", "reactions.add", "views.open"]) {
    assert.equal(bridgeCallPlan(m, {}).json, true, `${m} 은 지금처럼 JSON`);
  }
  assert.equal(formBodyOf({ channel: "C1", blocks: [{ type: "section" }], limit: 5, skip: null }), "channel=C1&blocks=%5B%7B%22type%22%3A%22section%22%7D%5D&limit=5");
});

test("연결 보조 — 기다림 경계 · 슬랙 소켓 주소만 · app_id · 오류 글의 토큰 가림", () => {
  for (const r of [0, 0.999]) {
    const d0 = reconnectDelayMs(0, () => r);
    assert.ok(d0 >= 1000 && d0 < 1500, `첫 기다림 1초대 — ${d0}`);
  }
  assert.equal(reconnectDelayMs(1, () => 0), 2000);
  assert.equal(reconnectDelayMs(6, () => 0), 60_000, "6번째에 상한");
  assert.equal(reconnectDelayMs(100, () => 0), 60_000, "더 가도 상한");
  assert.equal(reconnectDelayMs(-3, () => 0), 1000);
  assert.ok(isSlackSocketUrl("wss://wss-primary.slack.com/link/?ticket=t&app_id=A1"));
  assert.ok(!isSlackSocketUrl("ws://wss-primary.slack.com/link"), "wss 만");
  assert.ok(!isSlackSocketUrl("wss://evil.example/slack.com"));
  assert.ok(!isSlackSocketUrl("wss://slack.com.evil.example/link"));
  assert.ok(!isSlackSocketUrl("not a url"));
  assert.equal(socketAppIdOf("wss://wss-primary.slack.com/link/?ticket=t&app_id=A123"), "A123");
  assert.equal(socketAppIdOf("::"), null);
  const j = (...p: string[]): string => p.join("-");   // 조각으로 — 토큰 꼴 리터럴을 남기지 않는다(secret-scan)
  const toks = [j("xapp", "1", "A123", "456", "abcdef"), j("xoxb", "1", "2", "ccc"), `xoxe.${j("xoxb", "1", "2")}`, j("xoxp", "9", "9")];
  const s = shortError(new Error(`실패 ${toks.join(" 와 ")}`));
  for (const t of toks) assert.ok(!s.includes(t), `${t} 가 가려져야 한다 — ${s}`);
  assert.equal((s.match(/\[토큰\]/g) ?? []).length, 4, "넷 다 가렸다(관측 장치)");
});

// ── 격리 리뷰 뒤 더한 행(spec-1782 «격리 리뷰 뒤») ──
test("E17 사람이 봇을 태그한 글 — app_mention 을 고르면 message 쪽은 거른다 · 안 고르면 넘긴다 · 봇 신원 모르면 거르지 않는다", () => {
  const tagged = msg({ text: "<@UBOT> 한도 알려 줘" });
  const v = envelopeVerdict(tagged, F(), BOT);
  assert.equal(v.forward, false, "E17");
  assert.match(String(v.reason), /app_mention/);
  assert.equal(envelopeVerdict(tagged, F({ events: ["message"] }), BOT).forward, true, "E17b app_mention 을 안 고름");
  assert.equal(envelopeVerdict(tagged, F(), { ...BOT, user_id: null }).forward, true, "E17c 봇 신원 모름");
  assert.equal(envelopeVerdict(msg({ text: "<@UOTHER> 봐 줘" }), F(), BOT).forward, true, "다른 사람 태그는 그대로");
  assert.equal(envelopeVerdict(msg({ text: "<@UBOT> 봐 줘", channel_type: "channel" }), F(), BOT).forward, false, "공개 채널(channel_type)");
  assert.equal(envelopeVerdict(msg({ text: "<@UBOT> 봐 줘", channel_type: "group", channel: "G0AAA1111" }), F({ places: [] }), BOT).forward, false, "비공개 채널");
  //  E17d — 슬랙은 DM · 그룹 DM 의 글을 app_mention 으로 보내지 않는다. 거르면 그 글이 사라진다.
  const dm = envelopeVerdict(msg({ text: "<@UBOT> DM 질문", channel: "D0AAA1111", channel_type: "im" }), F({ places: [] }), BOT);
  assert.equal(dm.forward, true, "E17d DM 의 태그 글은 넘긴다"); assert.equal(dm.explicit, true);
  assert.equal(envelopeVerdict(msg({ text: "<@UBOT> 그룹 DM", channel: "G0MPIM111", channel_type: "mpim" }), F({ places: [] }), BOT).forward, true, "E17d 그룹 DM");
  assert.equal(envelopeVerdict(msg({ text: "<@UBOT> DM(channel_type 없음)", channel: "D0AAA1111" }), F({ places: [] }), BOT).forward, true, "E17d channel_type 이 없어도 D… 면 DM");
});

test("E18 같은 글 열쇠 — message · app_mention 은 m:<채널>:<ts> · 버튼 · 반응은 없음", () => {
  assert.equal(envelopeVerdict(msg(), F(), BOT).alt_key, `m:C1:${(msg().payload as { event: { ts: string } }).event.ts}`);
  const m = envelopeVerdict(evEnv({ type: "app_mention", channel: "C1", user: "U1", ts: "7.7" }), F(), BOT);
  assert.equal(m.alt_key, "m:C1:7.7");
  assert.equal(envelopeVerdict(btn(), F(), BOT).alt_key, null, "버튼");
  assert.equal(envelopeVerdict(evEnv({ type: "reaction_added", user: "U1", item: { type: "message", channel: "C1", ts: "5.5" } }), F({ events: ["reaction_added"] }), BOT).alt_key, null, "반응");
});

test("E19 bot_ids — 고른 봇 글만 · 다른 봇 · bot_id 없는 봇 글은 거름 · 비었으면 모든 봇 글", () => {
  const wf = (botId?: string) => msg({ user: undefined, subtype: "bot_message", ...(botId ? { bot_id: botId } : {}) });
  const on = (ids: string[]) => F({ bot_events: true, bot_ids: ids });
  assert.equal(envelopeVerdict(wf("B0TESTWF01"), on(["B0TESTWF01"]), BOT).forward, true, "E19a");
  assert.equal(envelopeVerdict(wf("BOTHER"), on(["B0TESTWF01"]), BOT).forward, false, "E19b 다른 봇");
  assert.equal(envelopeVerdict(wf(), on(["B0TESTWF01"]), BOT).forward, false, "E19b bot_id 없음");
  assert.equal(envelopeVerdict(wf("BOTHER"), on([]), BOT).forward, true, "E19c 비었으면 모든 봇");
  assert.equal(envelopeVerdict(wf("BBOT"), on(["BBOT"]), BOT).forward, false, "이 봇 자신은 목록에 있어도 거른다");
});

test("N8 bot_ids — 꼴 · 20/21 · 생략하면 유지", () => {
  assert.deepEqual(normalizeBridgeInput({ ...base, bot_ids: ["B0TESTWF01"] }, null, "boss").bot_ids, ["B0TESTWF01"]);
  assert.deepEqual(normalizeBridgeInput(base, null, "boss").bot_ids, [], "기본은 빈 목록");
  throws400(() => normalizeBridgeInput({ ...base, bot_ids: ["워크플로"] }, null, "boss"), /bot_id/);
  throws400(() => normalizeBridgeInput({ ...base, bot_ids: ["U1234"] }, null, "boss"));
  const ids = (n: number) => Array.from({ length: n }, (_, i) => `B${String(i).padStart(5, "0")}`);
  assert.equal(normalizeBridgeInput({ ...base, bot_ids: ids(20) }, null, "boss").bot_ids.length, 20);
  throws400(() => normalizeBridgeInput({ ...base, bot_ids: ids(21) }, null, "boss"));
  const prev = { ...normalizeBridgeInput({ ...base, bot_ids: ["B0TESTWF01"] }, null, "boss"), status: {}, created_at: null, updated_at: null, updated_by: null } as BridgeRow;
  assert.deepEqual(normalizeBridgeInput({ id: "ops" }, prev, "boss").bot_ids, ["B0TESTWF01"], "생략 = 유지");
  assert.deepEqual(normalizeBridgeInput({ id: "ops", bot_ids: [] }, prev, "boss").bot_ids, [], "빈 목록 = 지움");
});

// ── 보내기 · 거르기 범용화(spec-bridge-egress-filter) — 받을 종류는 events 칸이 정하고, 코어는 채널 · 봇 자신 · 신원만 본다 ──
const ANY = (o: Partial<BridgeRow> = {}) => F({ events: ["*"], places: [], ...o });

test("N4b events 꼴이 아니면 400 — 대문자 · 끝 점 · 두 점 · 빈칸 · 구독 이름(message.channels …) · message 밖 subtype · 65자 · 51개", () => {
  for (const e of ["Message", "message.", "message..x", "a b", "reaction_added.x", "*.message", "message.Changed", "1message", "-", "x".repeat(65)]) {
    throws400(() => normalizeBridgeInput({ ...base, events: [e] }, null, "boss"));
  }
  for (const e of ["message.channels", "message.groups", "message.im", "message.mpim", "message.app_home"]) {
    throws400(() => normalizeBridgeInput({ ...base, events: [e] }, null, "boss"), /구독/);
  }
  const many = (n: number) => Array.from({ length: n }, (_, i) => `ev_${i}`);
  assert.equal(normalizeBridgeInput({ ...base, events: many(50) }, null, "boss").events.length, 50);
  throws400(() => normalizeBridgeInput({ ...base, events: many(51) }, null, "boss"), /"\*"/);
  assert.equal(normalizeBridgeInput({ ...base, events: ["x".repeat(64)] }, null, "boss").events[0]!.length, 64, "64자는 된다");
});

test("W wantsEvent — * · 종류 · message 새 글 / 부수 메시지 / 숨은 글 · message.* · message.<subtype>", () => {
  assert.equal(wantsEvent(["*"], "pin_added"), true);
  assert.equal(wantsEvent(["*"], "message", "message_changed", true), true, "* 는 숨은 부수 메시지까지");
  assert.equal(wantsEvent(["reaction_added"], "reaction_added"), true);
  assert.equal(wantsEvent(["reaction_added"], "reaction_removed"), false);
  for (const st of ["", "thread_broadcast", "file_share", "me_message", "bot_message"]) assert.equal(wantsEvent(["message"], "message", st), true, `새 글 ${st || "(없음)"}`);
  for (const st of ["message_changed", "message_deleted", "channel_join", "channel_topic", "message_replied"]) assert.equal(wantsEvent(["message"], "message", st), false, `부수 ${st}`);
  assert.equal(wantsEvent(["message"], "message", "", true), false, "숨은 새 글은 message 에 안 든다");
  assert.equal(wantsEvent(["message.*"], "message", "", true), true);
  assert.equal(wantsEvent(["message.*"], "message", "channel_join"), true);
  assert.equal(wantsEvent(["message.message_changed"], "message", "message_changed", true), true, "고른 부수 메시지는 숨어도");
  assert.equal(wantsEvent(["message.message_changed"], "message", ""), false, "부수만 골랐으면 새 글은 아니다");
  assert.equal(wantsEvent(["message.file_share"], "message", "file_share"), true, "새 글 subtype 도 콕 집어 고를 수 있다");
  assert.equal(wantsEvent(["message.*"], "app_mention"), false, "message.* 는 메시지만");
});

test("E7b 부수 메시지를 고르면 넘긴다 — 한 사람은 고친 글(message.user) · 지운 글(previous_message.user) · 들어옴(user)", () => {
  const changed = msg({ subtype: "message_changed", hidden: true, user: undefined, ts: "300.2", message: { type: "message", user: "U1", text: "고침", ts: "300.1", edited: { user: "U1", ts: "300.2" } } });
  const v = envelopeVerdict(changed, F({ events: ["message.message_changed"] }), BOT);
  assert.equal(v.forward, true, String(v.reason)); assert.equal(v.slack_user, "U1"); assert.equal(v.subtype, "message_changed"); assert.equal(v.ts, "300.1", "대상은 고친 그 글");
  assert.equal(v.reactable, false, "고친 글엔 받음 표시를 달지 않는다"); assert.equal(v.explicit, false); assert.equal(v.alt_key, null);
  const deleted = msg({ subtype: "message_deleted", hidden: true, user: undefined, ts: "301.9", deleted_ts: "301.1", previous_message: { type: "message", user: "U2", text: "옛 글", ts: "301.1" } });
  const d = envelopeVerdict(deleted, F({ events: ["message.message_deleted"] }), BOT);
  assert.equal(d.forward, true, String(d.reason)); assert.equal(d.slack_user, "U2"); assert.equal(d.ts, "301.1");
  const joined = envelopeVerdict(msg({ subtype: "channel_join", user: "U3", text: "<@U3> 님이 들어옴" }), F({ events: ["message.channel_join"] }), BOT);
  assert.equal(joined.forward, true, String(joined.reason)); assert.equal(joined.slack_user, "U3");
  assert.equal(envelopeVerdict(changed, F({ events: ["message.message_deleted"] }), BOT).forward, false, "다른 부수 메시지만 골랐으면 거름");
  assert.match(String(envelopeVerdict(changed, F(), BOT).reason), /message_changed/, "기본 events — 까닭에 subtype");
});

test("E7c message.* · * 는 모든 메시지 — 새 글도 · 부수 메시지도 · 숨은 글도", () => {
  for (const events of [["message.*"], ["*"]]) {
    assert.equal(envelopeVerdict(msg(), F({ events }), BOT).forward, true, `${events} 새 글`);
    assert.equal(envelopeVerdict(msg({ subtype: "channel_topic", user: "U1" }), F({ events }), BOT).forward, true, `${events} 주제 바꿈`);
    assert.equal(envelopeVerdict(msg({ hidden: true }), F({ events }), BOT).forward, true, `${events} 숨은 글`);
  }
});

test("E20 * 는 무엇이든 — 반응 · 들어옴 · 홈 탭 · 파일 · 모달 · 바로가기 · 슬래시 명령", () => {
  const r = envelopeVerdict(evEnv({ type: "reaction_added", user: "U1", reaction: "+1", item_user: "UBOT", item: { type: "message", channel: "C1", ts: "5.5" } }), ANY(), BOT);
  assert.equal(r.forward, true, String(r.reason)); assert.equal(r.slack_user, "U1", "반응한 사람"); assert.equal(r.reactable, false, "반응 이벤트엔 받음 표시를 달지 않는다");
  const j = envelopeVerdict(evEnv({ type: "member_joined_channel", user: "U2", channel: "C1", channel_type: "C", team: "T1" }), ANY(), BOT);
  assert.equal(j.forward, true, String(j.reason)); assert.equal(j.slack_user, "U2"); assert.equal(j.channel, "C1");
  const home = envelopeVerdict(evEnv({ type: "app_home_opened", user: "U1", channel: "D0HOME111", tab: "home" }), ANY(), BOT);
  assert.equal(home.forward, true, String(home.reason)); assert.equal(home.explicit, false, "홈 탭 열기는 안내 자리가 아니다");
  const file = envelopeVerdict(evEnv({ type: "file_shared", user_id: "U1", file_id: "F1", channel_id: "C1", file: { id: "F1" } }), ANY(), BOT);
  assert.equal(file.forward, true, String(file.reason)); assert.equal(file.slack_user, "U1", "E31 file_shared 의 user_id"); assert.equal(file.channel, "C1", "E31 channel_id");
  const modal = envelopeVerdict(ia({ type: "view_submission", trigger_id: "t5", user: { id: "U1", team_id: "T1" }, view: { id: "V1" } }), ANY(), BOT);
  assert.equal(modal.forward, true, String(modal.reason));
  const sc = envelopeVerdict(ia({ type: "shortcut", trigger_id: "t6", callback_id: "ask", user: { id: "U1", team_id: "T1" }, team: { id: "T1" } }), ANY(), BOT);
  assert.equal(sc.forward, true, String(sc.reason));
  const slash = envelopeVerdict({ envelope_id: "env-s", type: "slash_commands", payload: { token: "verif-tok", command: "/raon", text: "상태", user_id: "U1", channel_id: "C1", team_id: "T1", trigger_id: "trig-s" } }, ANY(), BOT);
  assert.equal(slash.forward, true, String(slash.reason));
});

test("E21 고르지 않은 새 종류는 거르고 · 고르면 넘긴다(종류 목록이 코어에 없다)", () => {
  const pin = evEnv({ type: "pin_added", user: "U1", channel_id: "C1", item: { type: "message", channel: "C1" } });
  const v = envelopeVerdict(pin, F({ places: [] }), BOT);
  assert.equal(v.forward, false); assert.match(String(v.reason), /pin_added/);
  const w = envelopeVerdict(pin, F({ events: ["pin_added"], places: [] }), BOT);
  assert.equal(w.forward, true, String(w.reason)); assert.equal(w.slack_user, "U1"); assert.equal(w.channel, "C1");
  const userObj = envelopeVerdict(evEnv({ type: "user_change", user: { id: "U7", name: "x" } }), F({ events: ["user_change"], places: [] }), BOT);
  assert.equal(userObj.forward, true, String(userObj.reason)); assert.equal(userObj.slack_user, "U7", "user 가 객체면 그 id");
});

test("E22 이 봇 자신 — 봇 글을 고친 · 지운 이벤트(앱의 chat.update · 펼침)도 * 로도 거른다", () => {
  const ownEdit = msg({ subtype: "message_changed", hidden: true, user: undefined, message: { type: "message", bot_id: "BBOT", user: "UBOT", text: "고친 답", ts: "9.1" } });
  for (const events of [["message.message_changed"], ["*"]]) {
    const v = envelopeVerdict(ownEdit, F({ events, bot_events: true }), BOT);
    assert.equal(v.forward, false, `${events}`); assert.match(String(v.reason), /봇 자신/);
  }
  const ownEditByUser = msg({ subtype: "message_changed", user: undefined, message: { type: "message", user: "UBOT", text: "x", ts: "9.2" } });
  assert.equal(envelopeVerdict(ownEditByUser, ANY({ bot_events: true }), BOT).forward, false, "message.user = 봇");
  const ownDelete = msg({ subtype: "message_deleted", hidden: true, user: undefined, deleted_ts: "9.3", previous_message: { type: "message", bot_id: "BBOT", text: "지운 답", ts: "9.3" } });
  assert.equal(envelopeVerdict(ownDelete, ANY({ bot_events: true }), BOT).forward, false, "지운 봇 글");
});

test("E23 다른 봇 · 워크플로 글을 고친 이벤트는 봇 글 — bot_events · bot_ids 를 따른다", () => {
  const wfEdit = msg({ subtype: "message_changed", user: undefined, message: { type: "message", bot_id: "BWF", text: "양식 고침", ts: "8.1" } });
  const off = envelopeVerdict(wfEdit, F({ events: ["message.message_changed"] }), BOT);
  assert.equal(off.forward, false); assert.equal(off.bot_authored, true);
  const on = envelopeVerdict(wfEdit, F({ events: ["message.message_changed"], bot_events: true }), BOT);
  assert.equal(on.forward, true, String(on.reason)); assert.equal(on.bot_authored, true); assert.equal(on.slack_user, null);
  assert.equal(envelopeVerdict(wfEdit, F({ events: ["message.message_changed"], bot_events: true, bot_ids: ["BOTHER"] }), BOT).forward, false, "고르지 않은 봇");
});

test("E24 숨은 새 글 — message 만 고르면 거르고 message.* 면 넘긴다", () => {
  assert.equal(envelopeVerdict(msg({ hidden: true }), F(), BOT).forward, false);
  assert.match(String(envelopeVerdict(msg({ hidden: true }), F(), BOT).reason), /숨은/);
  const h = envelopeVerdict(msg({ hidden: true }), F({ events: ["message.*"] }), BOT);
  assert.equal(h.forward, true);
  assert.equal(h.reactable, false, "숨은 글은 새 글이 아니다 — 받음 표시 · 같은 글 열쇠 · 안내 자리가 아니다"); assert.equal(h.alt_key, null);
});

test("E25 이 봇의 반응(받음 표시)은 거른다 — 반응이 다시 작업이 되는 고리", () => {
  const own = evEnv({ type: "reaction_added", user: "UBOT", reaction: "eyes", item: { type: "message", channel: "C1", ts: "5.5" } });
  const v = envelopeVerdict(own, ANY(), BOT);
  assert.equal(v.forward, false); assert.match(String(v.reason), /봇 자신/);
  assert.equal(envelopeVerdict(evEnv({ type: "reaction_removed", user: "UBOT", reaction: "eyes", item: { type: "message", channel: "C1", ts: "5.5" } }), ANY(), BOT).forward, false);
});

test("E26 들어옴 — 사람은 그 사람 · 봇이 초대되면 초대한 사람 · 초대한 사람을 모르면 봇 자신이라 거름", () => {
  const human = envelopeVerdict(evEnv({ type: "member_joined_channel", user: "U2", channel: "C1", inviter: "U9" }), ANY(), BOT);
  assert.equal(human.slack_user, "U2", "사람이 들어오면 그 사람(초대한 사람이 아니다)");
  const invited = envelopeVerdict(evEnv({ type: "member_joined_channel", user: "UBOT", channel: "C1", inviter: "U9" }), ANY(), BOT);
  assert.equal(invited.forward, true, String(invited.reason)); assert.equal(invited.slack_user, "U9", "봇을 초대한 사람으로 돈다");
  const alone = envelopeVerdict(evEnv({ type: "member_joined_channel", user: "UBOT", channel: "C1" }), ANY(), BOT);
  assert.equal(alone.forward, false); assert.match(String(alone.reason), /봇 자신/);
});

test("E27 슬래시 명령 — 고르면 넘김(종류 · 열쇠 · 채널 · 사람 · explicit) · 안 고름 · 다른 팀 · 채널 밖 · 사람 없음 · 열쇠 없음은 거름", () => {
  const sl = (o: Record<string, unknown> = {}, env: Record<string, unknown> = {}): SocketEnvelope => ({
    envelope_id: "env-s1", type: "slash_commands", accepts_response_payload: true, ...env,
    payload: { token: "verif-tok", command: "/raon", text: "오늘 상태", user_id: "U1", channel_id: "C1", team_id: "T1", trigger_id: "trig-s1", response_url: "https://hooks.slack.com/commands/x", ...o },
  });
  const v = envelopeVerdict(sl(), F({ events: ["slash_commands"] }), BOT);
  assert.equal(v.forward, true, String(v.reason));
  assert.equal(v.kind, "slash_commands"); assert.equal(v.type, "/raon"); assert.equal(v.key, "i:trig-s1"); assert.equal(v.channel, "C1"); assert.equal(v.slack_user, "U1");
  assert.equal(v.explicit, true, "명령을 친 사람에게는 안내한다"); assert.equal(v.reactable, false); assert.equal(v.alt_key, null);
  assert.equal(envelopeVerdict(sl(), F(), BOT).forward, false, "안 고름(기본 events)");
  assert.equal(envelopeVerdict(sl({ team_id: "T2" }), F({ events: ["slash_commands"] }), BOT).forward, false, "다른 팀");
  assert.equal(envelopeVerdict(sl({ channel_id: "C9" }), F({ events: ["slash_commands"] }), BOT).forward, false, "채널 밖");
  assert.equal(envelopeVerdict(sl({ user_id: undefined }), F({ events: ["slash_commands"] }), BOT).forward, false, "사람 없음");
  assert.equal(envelopeVerdict(sl({ trigger_id: undefined }), F({ events: ["slash_commands"] }), BOT).key, "v:env-s1", "trigger 없으면 envelope_id");
  assert.equal(envelopeVerdict(sl({ trigger_id: undefined }, { envelope_id: undefined }), F({ events: ["slash_commands"] }), BOT).forward, false, "열쇠 없음");
  assert.equal(envelopeVerdict({ envelope_id: "e", type: "slash_commands" }, F({ events: ["slash_commands"] }), BOT).forward, false, "본문 없음");
});

test("E28 block_suggestion 은 * 로도 넘기지 않는다 — 보기 목록을 ack 에 실어 바로 돌려줘야 한다", () => {
  const sug = ia({ type: "block_suggestion", user: { id: "U1", team_id: "T1" }, action_id: "pick", value: "카", container: { type: "message", channel_id: "C1", message_ts: "1.1" } });
  for (const events of [["*"], ["block_suggestion"]]) {
    const v = envelopeVerdict(sug, F({ events, places: [] }), BOT);
    assert.equal(v.forward, false, `${events}`); assert.match(String(v.reason), /block_suggestion/);
  }
});

test("E29 받음 표시(reactable)는 새 글 · 태그에만 — 버튼 · 반응 · 고친 글 · 들어옴 · 슬래시는 아니다", () => {
  assert.equal(envelopeVerdict(msg(), ANY(), BOT).reactable, true, "새 글");
  assert.equal(envelopeVerdict(msg({ subtype: "file_share" }), ANY(), BOT).reactable, true, "파일 공유 글");
  assert.equal(envelopeVerdict(evEnv({ type: "app_mention", channel: "C1", user: "U1", ts: "1.1" }), ANY(), BOT).reactable, true, "태그");
  assert.equal(envelopeVerdict(btn(), ANY(), BOT).reactable, false, "버튼(지금까지와 같다)");
  assert.equal(envelopeVerdict(msg({ subtype: "channel_join", user: "U3" }), ANY(), BOT).reactable, false, "들어옴 글");
});

test("E30 * 로 받을 때도 사람이 채널에서 봇을 태그한 새 글은 app_mention 하나로만", () => {
  const tagged = msg({ text: "<@UBOT> 오늘 스크럼", channel_type: "channel" });
  const v = envelopeVerdict(tagged, ANY(), BOT);
  assert.equal(v.forward, false); assert.match(String(v.reason), /app_mention/);
  assert.equal(envelopeVerdict(evEnv({ type: "app_mention", channel: "C1", user: "U1", text: "<@UBOT> 오늘 스크럼", ts: "1.1" }), ANY(), BOT).forward, true);
  const editedTag = msg({ subtype: "message_changed", user: undefined, message: { type: "message", user: "U1", text: "<@UBOT> 고침", ts: "1.1" } });
  assert.equal(envelopeVerdict(editedTag, ANY(), BOT).forward, true, "태그가 든 글을 고친 이벤트는 그대로(슬랙은 고친 글로 app_mention 을 다시 보내지 않는다)");
});

test("E31 누가 했는지 모르는 이벤트는 거른다 — 돌릴 사람이 없다", () => {
  const v = envelopeVerdict(evEnv({ type: "channel_created", channel: { id: "C5", name: "새 채널", creator: "U1" } }), ANY(), BOT);
  assert.equal(v.forward, false); assert.match(String(v.reason), /누가 했는지/);
  assert.equal(v.channel, "C5", "채널이 객체면 그 id");
});

test("I1 공통 코어에 넘기는 모양(toInbound) — 사람 글은 member(슬랙 사람 id) · 봇 · 워크플로 글은 bot · 열쇠 · 같은 글 열쇠 · 직접 부름 · 종류", () => {
  const human = toInbound(envelopeVerdict(evEnv({ type: "app_mention", channel: "C1", user: "U1", text: "<@UBOT> 안녕", ts: "100.1" }), F(), BOT));
  assert.equal(human.forward, true);
  assert.deepEqual(human.actor, { kind: "member", external_id: "U1", type: "user" });
  assert.equal(human.key, "e:Ev1"); assert.equal(human.alt_key, "m:C1:100.1"); assert.equal(human.explicit, true); assert.equal(human.type, "app_mention");
  const wf = toInbound(envelopeVerdict(msg({ user: undefined, bot_id: "BWF", subtype: "bot_message" }), F({ bot_events: true }), BOT));
  assert.equal(wf.forward, true);
  assert.equal(wf.actor.kind, "bot", "봇 · 워크플로 글은 run_as 로 — 사람 id 를 싣지 않는다");
  assert.equal(wf.actor.external_id, null);
  const dropped = toInbound(envelopeVerdict(msg({ channel: "C9" }), F(), BOT));
  assert.equal(dropped.forward, false); assert.match(String(dropped.reason), /채널/);
  const btn0 = toInbound(envelopeVerdict(btn(), F(), BOT));
  assert.equal(btn0.type, "block_actions"); assert.equal(btn0.key, "i:trig-1"); assert.equal(btn0.explicit, true);
});

test("J3 슬래시 명령 작업 본문 — kind slash_commands · payload(검증 토큰 뺌) · event_id 없음 · 이름표는 명령", () => {
  const env: SocketEnvelope = { envelope_id: "env-s2", type: "slash_commands", payload: { token: "verif-tok", command: "/raon", text: "상태", user_id: "U1", channel_id: "C1", team_id: "T1", trigger_id: "trig-s2" } };
  const v = envelopeVerdict(env, F({ events: ["slash_commands"] }), BOT);
  const b = bridgeJobBody(env, v, "ops", { slack_user: "U1", member: "alice", via: "identity" }, new Date("2026-12-01T00:00:00.000Z"));
  assert.equal(b.kind, "slash_commands"); assert.equal(b.event_id, null);
  assert.equal((b.payload as { command?: string }).command, "/raon"); assert.equal((b.payload as { text?: string }).text, "상태");
  assert.ok(!JSON.stringify(b).includes("verif-tok"), "검증 토큰을 뺐다");
});

// ── 격리 리뷰 반영(PR1) ──
test("E32 워크플로 · 봇이 봇을 태그한 app_mention 도 봇 글 — bot_events 꺼짐이면 거름 · 켜면 넘김(사람 없음) · bot_ids 따름", () => {
  const wfTag = evEnv({ type: "app_mention", channel: "C1", bot_id: "BWF", text: "<@UBOT> 업무 요청 접수", ts: "12.1" });
  const off = envelopeVerdict(wfTag, F(), BOT);
  assert.equal(off.forward, false); assert.equal(off.bot_authored, true); assert.match(String(off.reason), /bot_events/);
  const on = envelopeVerdict(wfTag, F({ bot_events: true }), BOT);
  assert.equal(on.forward, true, String(on.reason)); assert.equal(on.bot_authored, true); assert.equal(on.slack_user, null, "돌릴 사람은 run_as");
  assert.equal(envelopeVerdict(wfTag, F({ bot_events: true, bot_ids: ["BOTHER"] }), BOT).forward, false, "고르지 않은 봇");
  const wfTagUser = evEnv({ type: "app_mention", channel: "C1", user: "UWFBOT", bot_id: "BWF", text: "<@UBOT> 요청", ts: "12.2" });
  assert.equal(envelopeVerdict(wfTagUser, F(), BOT).forward, false, "봇 사용자 id 를 함께 실어도 봇 글");
});

test("E33 Slack Connect — 고친 · 지운 글은 안쪽 글의 팀으로 가른다", () => {
  const edit = msg({ subtype: "message_changed", user: undefined, message: { type: "message", user: "UEXT", user_team: "T9", text: "x", ts: "13.1" } });
  assert.equal(envelopeVerdict(edit, ANY(), BOT).forward, false); assert.match(String(envelopeVerdict(edit, ANY(), BOT).reason), /Slack Connect/);
  const del = msg({ subtype: "message_deleted", user: undefined, deleted_ts: "13.2", previous_message: { type: "message", user: "UEXT", team: "T9", text: "x", ts: "13.2" } });
  assert.equal(envelopeVerdict(del, ANY(), BOT).forward, false, "previous_message.team");
  const mine = msg({ subtype: "message_changed", user: undefined, message: { type: "message", user: "U1", user_team: "T1", text: "x", ts: "13.3" } });
  assert.equal(envelopeVerdict(mine, ANY(), BOT).forward, true, "같은 팀은 그대로");
});

// ── 앱 자격 PR 격리 리뷰에서 함께 고친 것 ──
test("N11 이어 쓴 다른 사람의 개인 칸 — 다리의 app_id 는 못 바꾼다 · 끄기 · 채널은 된다 · 토큰 칸을 다시 적으면 된다", () => {
  const mine = normalizeBridgeInput({ ...base, app_token: { owner: "member:alice", kind: "k" }, bot_token: { owner: "member:alice", kind: "b" } }, null, "alice");
  const prev = { ...mine, status: {}, created_at: null, updated_at: null, updated_by: "alice" } as BridgeRow;
  throws400(() => normalizeBridgeInput({ id: "ops", app_id: "bossapp" }, prev, "boss"), /개인 금고/);
  assert.equal(normalizeBridgeInput({ id: "ops", enabled: false }, prev, "boss").enabled, false, "끄기는 된다");
  assert.deepEqual(normalizeBridgeInput({ id: "ops", places: ["C0TESTCH01"] }, prev, "boss").places, ["C0TESTCH01"], "채널은 된다");
  assert.equal(normalizeBridgeInput({ id: "ops", app_id: "aliceapp" }, prev, "alice").app_id, "aliceapp", "본인은 된다");
  const re = normalizeBridgeInput({ id: "ops", app_id: "bossapp", app_token: "slack_bridge_app:ops", bot_token: "slack_bridge_bot:ops" }, prev, "boss");
  assert.equal(re.app_id, "bossapp", "조직 금고로 다시 적으면 된다");
});

// ── #6584 에이전트만 받는 다리 — 넘길 앱(app_id · route) 없이 선다 ──
//  엣지 표(행마다 시험 하나)
//   A1 agent_only 면 app_id · route 없이 저장된다(둘 다 빈 글) · 적어 주면 종전처럼 꼴을 본다
//   A2 agent_only 가 아니면 종전 그대로 400(app_id · route 각각) · 웹훅 다리는 agent_only 를 줘도 면제가 없다
//   A3 agent_only 를 끄는데 app_id 가 비면 400 · 앱과 라우트를 함께 적으면 끌 수 있다 · 생략한 고치기는 면제를 이어 쓴다
const noApp = { id: "team", transport: "slack_socket", app_token: "slack_bridge_app:team", bot_token: "slack_bridge_bot:team" };

test("A1 에이전트만 받는 슬랙 다리 — app_id · route 없이 저장된다", () => {
  const b = normalizeBridgeInput({ ...noApp, agent_only: true }, null, "boss");
  assert.equal(b.agent_only, true); assert.equal(b.app_id, "", "DB 칸에는 빈 글"); assert.equal(b.route, "", "DB 칸에는 빈 글");
  assert.equal(normalizeBridgeInput({ ...noApp, agent_only: true, app_id: "", route: "" }, null, "boss").app_id, "", "빈 글로 적어도 같다");
  //  적어 주면 종전 검사 그대로 — 면제는 «비워도 된다» 이지 «아무 글이나 된다» 가 아니다
  throws400(() => normalizeBridgeInput({ ...noApp, agent_only: true, app_id: "Bad App!" }, null, "boss"), /app_id 형식/);
  throws400(() => normalizeBridgeInput({ ...noApp, agent_only: true, app_id: "policy", route: "GET /api/x" }, null, "boss"), /POST/);
  const both = normalizeBridgeInput({ ...noApp, agent_only: true, app_id: "policy", route: "/api/slack/event" }, null, "boss");
  assert.equal(both.app_id, "policy"); assert.equal(both.route, "/api/slack/event");
});

test("A2 agent_only 가 아니면 종전 그대로 400 — 웹훅 다리에는 면제가 없다", () => {
  throws400(() => normalizeBridgeInput(noApp, null, "boss"), /app_id/);
  throws400(() => normalizeBridgeInput({ ...noApp, agent_only: false }, null, "boss"), /app_id/);
  throws400(() => normalizeBridgeInput({ ...noApp, app_id: "policy" }, null, "boss"), /route/);
  throws400(() => normalizeBridgeInput({ ...noApp, app_id: "policy", route: "" }, null, "boss"));
  throws400(() => normalizeBridgeInput({ id: "hook", transport: "webhook", agent_only: true, verify: { kind: "token_query", secret_ref: "bridge_webhook:hook" } }, null, "boss"), /app_id/);
});

test("A3 agent_only 를 끄는데 app_id 가 비면 400 — 앱과 라우트를 함께 적어야 끈다", () => {
  const made = normalizeBridgeInput({ ...noApp, agent_only: true }, null, "boss");
  const prev = { ...made, status: {}, created_at: null, updated_at: null, updated_by: "boss" } as BridgeRow;
  throws400(() => normalizeBridgeInput({ id: "team", agent_only: false }, prev, "boss"), /app_id.*agent_only/);
  throws400(() => normalizeBridgeInput({ id: "team", agent_only: false, app_id: "policy" }, prev, "boss"), /route/);
  const off = normalizeBridgeInput({ id: "team", agent_only: false, app_id: "policy", route: "/api/slack/event" }, prev, "boss");
  assert.equal(off.agent_only, false); assert.equal(off.app_id, "policy");
  //  생략한 고치기(끄기 · 채널)는 면제를 이어 쓴다 — 빈 app_id 때문에 다리를 끌 수도 없게 되지 않는다
  const paused = normalizeBridgeInput({ id: "team", enabled: false }, prev, "boss");
  assert.equal(paused.enabled, false); assert.equal(paused.agent_only, true); assert.equal(paused.app_id, "");
});
