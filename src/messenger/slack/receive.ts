// 슬랙에서 받은 일 → 메신저 대화(#6668). 소켓 모드와 HTTP 가 같은 함수를 부른다. 슬랙을 부르지 않는다 — «받았다» 는 답이 늦지 않게 여기서는 적기만 한다.
//
// ── 무엇을 대화로 받나(대화 방식을 켠 다리) ─────────────────────────────────────────────────────────
//  봇을 부른 글(멘션 · DM) · 이미 시작한 대화의 답글 · 우리가 그린 단추 · 슬랙의 중단 단추.
//  에이전트 경로에 맞는 글 — 부르지 않은 새 글도, 봇 · 워크플로가 쓴 글(from_bot 경로)도. 봇 글과 업무(routine)가 적힌 경로의 글은 대화의 말이 아니라 그 에이전트의 업무를 깨운다.
//  받지 않고 다리의 앱 대상으로 두는 것: 어느 에이전트 경로에도 맞지 않는 새 글 · 봇 글, 앱의 단추, 그 밖의 이벤트. 이 다리에서 종전 에이전트 경로(org/bridge/agent.ts)는 돌지 않는다.
import { conversationKeyOf, parseConversationKey, type ConversationPlace } from "../keys.js";
import { runtimePort } from "../runtime.js";
import type { Signal, SignalPlace } from "../signal.js";
import * as store from "../store.js";
import { matchAgentRoute, type AgentPlace, type AgentRoute } from "../../org/bridge/agent-plan.js";
import { agentRoutesOf } from "../../org/bridge/agent.js";
import { envelopeVerdict, slackAgentPlace, type BotIdentity, type EnvelopeVerdict, type SocketEnvelope } from "../../org/bridge/slack/plan.js";
import type { BridgeRow } from "../../org/bridge/plan.js";
import { ACTION_PREFIX, readPress } from "./blocks.js";
import { mentionedIds } from "./text.js";

const NEEDED = ["message", "app_mention", "block_actions", "agent_session_stopped"];
const objOf = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {});
const sOf = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

/** 이 다리가 지금 대화 방식으로 받나. */
export const conversationOn = (b: Pick<BridgeRow, "conversation">): boolean => b.conversation.enabled && runtimePort() !== null;

/**
 * (순수) 대화에 필요한 이벤트까지 넣어 다시 판정한다 — 다리에 적힌 events 는 바꾸지 않는다(종전 경로는 적힌 그대로 거른다).
 *  우리 단추는 채널 거르기(places)를 보지 않는다: 승인은 본인과의 1:1 자리에서도 누른다.
 *  부른 글은 message 와 app_mention 두 이벤트로 온다. 어느 쪽이 먼저 와도, 하나만 와도 받는다(같은 글의 열쇠가 둘째를 막는다) — 그래서 글 이벤트에는 «app_mention 이 맡는다» 를 적용하지 않는다.
 */
export function conversationVerdict(env: SocketEnvelope, bridge: BridgeRow, bot: BotIdentity): EnvelopeVerdict {
  const ours = env.type === "interactive" && String(objOf((objOf(env.payload).actions as unknown[] | undefined)?.[0]).action_id ?? "").startsWith(ACTION_PREFIX);
  const post = objOf(objOf(env.payload).event).type === "message";
  const events = [...new Set([...bridge.events.filter((e) => e !== "*"), ...NEEDED])].filter((e) => !post || e !== "app_mention");
  return envelopeVerdict(env, { ...bridge, events, places: ours ? [] : bridge.places }, bot);
}

/**
 * (순수) 봇 · 워크플로가 쓴 새 글 — 에이전트의 업무를 깨우는 신호일 수 있다(경로가 정한다). 우리 봇의 글은 다리 판정이 이미 걸렀다.
 *  글에 우리 봇을 부르는 표기가 있으면 멘션 이벤트로도 온다. 어느 것이 먼저 와도 같은 신호로 읽는다 — 먼저 온 쪽이 글의 열쇠를 쥐므로, 하나를 모른 척하면 신호가 사라진다.
 */
export function slackBotPost(env: SocketEnvelope, v: EnvelopeVerdict): Extract<Signal, { kind: "post" }> | null {
  if (!v.forward || !v.bot_authored || !v.channel || v.kind !== "events_api") return null;
  const at = slackAgentPlace(env, v), ev = objOf(objOf(env.payload).event), type = sOf(ev.channel_type);
  if (!at?.sender || at.on === "dm") return null;
  return {
    kind: "post", sender: { externalId: at.sender, bot: true }, text: at.text, called: false, forOthers: false, attachments: [],
    place: { channel: v.channel, ts: at.ts, root: at.in_thread ? at.thread_ts : null, external: null, scope: type === "mpim" || type === "group" ? "group" : type === "channel" ? "channel" : null },
  };
}

/** (순수) 슬랙 이벤트 → 메신저 공통 꼴. 대화의 일이 아니면 null, 우리 것이지만 할 일이 없으면 "idle". */
export function slackSignal(env: SocketEnvelope, v: EnvelopeVerdict, bot: BotIdentity): Signal | "idle" | null {
  if (!v.forward || v.bot_authored || !v.slack_user || !v.channel) return null;
  const dm = v.channel.startsWith("D");
  if (v.kind === "interactive") {
    return readPress(objOf(env.payload), { channel: v.channel, scope: dm ? "person" : null, ts: v.ts, root: v.thread_ts !== v.ts ? v.thread_ts : null, external: null }, v.slack_user);
  }
  if (v.kind !== "events_api") return null;
  const ev = objOf(objOf(env.payload).event);
  const sender = { externalId: v.slack_user };
  if (v.type === "agent_session_stopped") {
    if (!dm && !sOf(ev.thread_ts)) return "idle";   // 어느 스레드의 중단인지 말하지 않았다 — 짐작해서 멈추지 않는다
    const refs = Array.isArray(ev.streaming_message_ts) ? ev.streaming_message_ts.filter((x): x is string => typeof x === "string") : [];
    return { kind: "stop", place: { channel: v.channel, scope: dm ? "person" : null, ts: null, root: sOf(ev.thread_ts), external: null }, sender, stoppedStreams: refs };
  }
  const at = slackAgentPlace(env, v);   // 새 글 · 멘션 · DM 만 — 고친 글 · 반응은 null
  if (!at) return null;
  const type = sOf(ev.channel_type);
  const place: SignalPlace = {
    channel: v.channel, ts: at.ts, root: at.in_thread ? at.thread_ts : null, external: null,
    scope: dm || type === "im" ? "person" : type === "mpim" || type === "group" ? "group" : type === "channel" ? "channel" : null,
  };
  const ids = mentionedIds(at.text);
  const called = v.type === "app_mention" || place.scope === "person" || (!!bot.user_id && ids.includes(bot.user_id));
  const attachments = (Array.isArray(ev.files) ? ev.files : []).map(objOf).filter((f) => sOf(f.id)).slice(0, 20)
    .map((f) => ({ id: String(f.id), name: (sOf(f.name) ?? sOf(f.title) ?? "파일").slice(0, 200), ...(sOf(f.mimetype) ? { mime: String(f.mimetype) } : {}), ...(typeof f.size === "number" ? { size: f.size } : {}) }));
  return { kind: "post", place, sender, text: at.text, called, forOthers: !called && ids.length > 0, attachments };
}

const placeOfKey = (p: SignalPlace): ConversationPlace => (p.channel.startsWith("D") || p.scope === "person"
  ? { system: "slack", scope: "dm", channel: p.channel, root: null }
  : { system: "slack", scope: "thread", channel: p.channel, root: p.root ?? p.ts });

/** 같은 글은 글·멘션 중 어느 이벤트가 먼저 와도 같은 규칙을 고른다. 미리보기도 이 순서를 따른다. */
export function slackConversationRoute<R extends AgentRoute>(routes: readonly R[], at: AgentPlace, called: boolean): R | null {
  if (at.on === "dm") return matchAgentRoute(routes, at, true);
  return (called ? matchAgentRoute(routes, { ...at, on: "mention" }, true) : null)
    ?? matchAgentRoute(routes, { ...at, on: "message" }, true);
}

export type Received =
  /** 적었다 — 이 대화의 받은 일을 처리하면 된다 */
  | { took: true; conv: store.Conv }
  /** 이미 받은 이벤트 · 할 일이 없는 누름 */
  | { took: true; conv: null; why: "duplicate" | "idle" }
  /** 대화의 일이 아니다 — 종전 경로로 */
  | { took: false };

/** 받은 이벤트 하나를 대화의 일로 적는다. 던지면(DB) 받지 못한 것이다 — HTTP 는 다시 보내게 답하고, 소켓은 상태에 남긴다. */
export async function receiveSlack(bridge: BridgeRow, bot: BotIdentity, env: SocketEnvelope): Promise<Received> {
  if (!conversationOn(bridge)) return { took: false };
  const v = conversationVerdict(env, bridge, bot);
  let signal = slackSignal(env, v, bot) ?? slackBotPost(env, v);
  if (signal === "idle") return { took: true, conv: null, why: "idle" };
  if (!signal || !v.key) return { took: false };
  let key: string;
  try { key = conversationKeyOf(placeOfKey(signal.place)); } catch { return { took: false }; }   // 자리의 꼴이 우리가 아는 것이 아니다 — 여기서 던지는 것은 표에 닿지 못한 것뿐이게 한다
  let routeSeq: number | undefined, routeVersion: string | undefined, agentKey: string | null = null, outside = false, byRoute = false, task: store.Task | undefined;
  if (signal.kind === "post") {
    const byBot = signal.sender.bot === true, at = slackAgentPlace(env, v)!;
    //  에이전트 경로 — 부른 글 · 봇 글 · 아무도 부르지 않은 새 글에서 본다. 이미 하던 대화의 답글은 그 대화의 말이다: 경로로 다른 에이전트에 새지 않고, 그 안의 봇 글은 깨우지 않는다(봇끼리 서로 부르지 않게).
    const inTalk = !signal.called && signal.place.root !== null && await store.conversationExists({ install: bridge.id, key });
    const routes = inTalk && !byBot ? [] : await agentRoutesOf(bridge.id,true);
    const route = slackConversationRoute(routes, at, signal.called);
    if (byBot && route?.match.from_bot !== true) return { took: false };   // 봇 글은 봇 글 경로로만 — 채널의 아무 알림이나 에이전트를 깨우지 않게
    if (byBot && inTalk) return { took: true, conv: null, why: "idle" };
    if (route?.retired) {
      // 이 사건은 처리한 것으로만 남긴다. 담당을 바꾼 뒤 재전달돼도 옛 글로 새 담당을 부르지 않는다.
      const stored = await store.claimAndPut({ install: bridge.id, key }, v.key, v.alt_key, v.kind, null, false);
      return { took: true, conv: null, why: stored === "duplicate" ? "duplicate" : "idle" };
    }
    routeSeq = route?.seq;
    routeVersion = route?.revision;
    if (!signal.called && !route && !inTalk) return { took: false };
    if (byBot || route?.routine) {
      const own = byBot && !!route!.match.bots?.length, maker = byBot && !own ? route!.maker : null;
      task = { routine: route!.routine, ...(own ? { own: true as const } : {}), ...(maker ? { maker } : {}) };
    }
    if (route && !signal.called) { byRoute = !byBot; signal = { ...signal, called: true }; }   // 경로가 고른 글은 부른 글과 같다
    agentKey = route?.agent_key ?? null;
    outside = route?.external === true;
  } else if (signal.kind === "press") {
    //  단추는 그 실행의 대화에 속한다 — 승인은 다른 자리(본인 DM)에서도 누르므로 누른 자리로 짐작하지 않는다.
    const owner = signal.act === "stop" ? await store.runByStopToken(bridge.id, signal.token) : await store.promptByToken(bridge.id, signal.token);
    if (owner && parseConversationKey(owner.key)) key = owner.key;
  }
  const conv = { install: bridge.id, key };
  const done = await store.claimAndPut(conv, v.key, v.alt_key, v.kind, { signal, agentKey, outside, ...(routeSeq ? { routeSeq, routeVersion } : {}), ...(task ? { task } : {}), ...(byRoute ? { byRoute: true as const } : {}) }, signal.kind === "post" && signal.called);
  if (done === "filtered") return { took: true, conv: null, why: "idle" };
  return done === "duplicate" ? { took: true, conv: null, why: "duplicate" } : { took: true, conv };
}
