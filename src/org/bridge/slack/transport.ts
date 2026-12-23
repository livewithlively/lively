// 다리 — 슬랙 소켓 모드 받는 코드의 흐름. 켜진 슬랙 다리마다 소켓 모드 연결 하나를 쥐고(맞추기 reconcileSlackRows — manager.ts 가 부른다), 받은 envelope 을
//  거른 뒤(plan.envelopeVerdict) 공통 받기 코어(../core.ts)에 넘긴다. 슬랙에만 있는 것은 이 파일의 갈고리다:
//   봇 신원(auth.test — 봇 자신의 글을 거른다) · 사람 덧길([Slack 연결] 한 계정의 증명 · 같은 이메일) · 안내(chat.postEphemeral) · 받음 표시(reactions.add).
//
// ── 어디서 도나 ──────────────────────────────────────────────────────────────────────────
//  맞추기는 테넌트 정비가 30초마다 부른다(sessions/outbox-request-sweep.ts «bridge» — housekeeping 표시라 셀프호스트는 boot/housekeeping 이
//   워크스페이스마다 30초마다, 매니지드는 요청 정비표가 그 워크스페이스에 요청이 올 때 부른다(CP 틱은 깨어 있는 워크스페이스에만 5분마다 — lvly-cloud
//   control/src/tenanttick.ts). 연결은 이 프로세스의 메모리에 있다 — 게이트웨이가 다시 뜨면 다음 맞추기가 다시 붙인다. 매니지드에서 멈춘(한가한)
//   워크스페이스는 다음 요청까지 다시 붙지 않는다 — 고객사 셀프호스트가 주 사용처다.
//  ⚠ «오래 맞추지 않은 워크스페이스의 연결 내리기» 는 두지 않는다 — 매니지드의 멈춘 워크스페이스는 맞추기가 오지 않지만 슬랙으로는 계속 쓰인다
//   (웹을 열지 않고 슬랙으로만 묻는 모양). 지운 워크스페이스의 연결은 게이트웨이가 다시 뜰 때 사라지고, 그사이 이벤트는 앱이 없어 걸러진다.
//  게이트웨이가 둘이면(청/녹 두 슬롯) 둘 다 붙는다. 슬랙은 같은 앱의 연결이 여럿이면 이벤트를 그중 하나에만 주고, 재전송은 열쇠(org_slack_bridge_event)가 막는다.
import { slackOutsider } from "../../../messenger/slack/adapter.js";
import crypto from "node:crypto";
import type WebSocket from "ws";
import { itemsPool } from "../../../db/client.js";
import { TENANT_DEFAULT_EXPR } from "../../../db/tenant-column.js";
import { logger } from "../../../log.js";
import type { TenantContext } from "../../tenant-context.js";
import * as store from "../store.js";
import { refLabel, shortError, SLACK_BRIDGE_JOB_SOURCE, type BridgeRow } from "../plan.js";
import type { AgentPlace, ThreadLine } from "../agent-plan.js";
import { ChannelTypeMemory, pickThreadLines, slackAgentPlace } from "./plan.js";
import {
  countReceived, deleteReceiver, enqueue, failed, filtered, inTenant, newReceiver, receiverKey, receiverOf, receiversOfTenant, retire, scheduleFlush, setError, setReceiver, allReceivers,
  type BridgeTransportHooks, type CoreDeps, type Receiver, type WorkItem,
} from "../core.js";
import {
  bridgeJobBody, bridgeJobLabel, envelopeVerdict, isAppLevelToken, isBotToken, toInbound,
  type BotIdentity, type BridgeActor, type EnvelopeVerdict, type SocketEnvelope,
} from "./plan.js";
import { botAuthTest, openSocketUrl, slackCall, slackError, slackOk, type SlackApiDeps } from "./api.js";
import { clearSlackPersonCaches, memberBySlackEmail, memberBySlackLogin, type SlackPersonCtx } from "./person.js";
import { SlackSocket, type SocketState } from "./socket.js";
import { answersLinks, isLinkShared, unfurlPlan } from "./unfurl-plan.js";
import { postUnfurls } from "./unfurl.js";
import { gatewayUrl } from "../../../gateway-url.js";
import { drain } from "../../../messenger/engine.js";
import { conversationOn, receiveSlack, type Received } from "../../../messenger/slack/receive.js";
import { slackBotOf } from "../../../messenger/slack/installation.js";

/** 슬랙 받는 코드의 바깥(시험이 바꿔 끼운다) — 공통 코어의 바깥 위에 슬랙 Web API · 소켓 주소 검사 · ws 구현 · 다시 붙기 전 기다림. */
export interface SlackDeps {
  api: SlackApiDeps;
  allowSocketUrl(url: string): boolean;
  WebSocketImpl?: typeof WebSocket;
  /** 시험용 — 다시 붙기 전 기다림. */
  delayMs?(attempt: number): number;
}
export type SlackBridgeDeps = CoreDeps & SlackDeps;

/** 받는 쪽(Receiver)에 얹는 슬랙 연결. */
interface SlackExt {
  /** 토큰 참조 + 토큰 값 지문 — 바뀌면(금고에서 토큰을 갈았거나 다른 칸을 가리키면) 다시 붙는다. */
  fingerprint: string;
  /** 소켓 모드만 — HTTP 로 받는 다리는 null */
  socket: SlackSocket | null;
  bot: BotIdentity & { team: string | null };
  /** 봇 토큰 — 메모리에만(봇 신원 · 안내 · 받음 표시 · users.info). 응답 · 로그 · 상태에 싣지 않는다. */
  botToken: string;
  /** 같은 슬랙 앱을 다른 다리가 쥐고 있어 스스로 내린 시각 — 5분 뒤 맞추기가 다시 붙여 본다(그 다리가 내려갔을 수 있다). */
  halted: number | null;
  deps: SlackDeps;
  /** 대화 방식(#6668) — 받은 것을 온 차례대로 적기 위한 줄. 적기만 하므로 짧다. */
  tail: Promise<void>;
}
interface SlackMeta { env: SocketEnvelope; v: EnvelopeVerdict }
const slackOf = (r: Receiver): SlackExt => r.ext as SlackExt;
const isSlackReceiver = (r: Receiver): boolean => r.bridge.transport === "slack_socket" && !!r.ext;
/** 연결을 내린다(HTTP 로 받는 다리는 내릴 연결이 없다). */
const stopSocket = (s: SlackExt): void => { s.socket?.stop(); };

const sha = (s: string): string => crypto.createHash("sha256").update(s).digest("hex");
const nowIso = (d: CoreDeps): string => new Date(d.now()).toISOString();

// ── 갈고리 ──────────────────────────────────────────────────────────────────────────────
const LINK_HINT = "라이블리 계정을 찾지 못했어요 — 라이블리 구성원 이메일이 슬랙 이메일과 같거나, 라이블리 [가져오기 ▸ Slack] 으로 이 슬랙 계정을 연결해야 슬랙에서 앱을 쓸 수 있어요.";

export const slackHooks: BridgeTransportHooks<SlackMeta> = {
  transport: "slack_socket",
  jobSource: SLACK_BRIDGE_JOB_SOURCE,
  identitySystem: () => "slack",
  findMember: (r, item) => findSlackMember(r, item),
  jobBody: (r, item, actor) => bridgeJobBody(item.meta.env, item.meta.v, r.bridge.id,
    { slack_user: actor.external_id, member: actor.member, via: actor.via as BridgeActor["via"] }, new Date(item.receivedAt)),
  jobLabel: (item) => bridgeJobLabel(item.meta.v),
  notice: (r, item, text) => notify(r, item.meta.v, text),
  //  받음 표시는 새 글 · 태그에만(verdict.reactable) — 반응 · 고친 글 · 들어옴 같은 이벤트에 달면 엉뚱한 글에 붙고, 봇의 반응이 다시 이벤트가 된다.
  forwarded: async (r, item) => {
    const v = item.meta.v;
    if (r.bridge.react && v.reactable && v.channel && v.ts) await react(r, v.channel, v.ts, r.bridge.react);
  },
  //  #5827 2단계 — 에이전트 경로(org/bridge/agent.ts): 새 글 · 태그 · DM 만 에이전트로 넘길 수 있다(반응 · 버튼 · 고친 글은 아니다).
  agentPlace: (_r, item) => slackAgentPlace(item.meta.env, item.meta.v),
  threadContext: (r, _item, place, agentKey) => slackThread(r, place, agentKey),
  placePrivate: (r, place) => slackPlacePrivate(r, place),
  senderOutside: (r, externalId) => slackSender(r, externalId),
  postReply: (r, channel, threadTs, text) => slackPost(r, channel, threadTs, text),
};

/**
 * 스레드의 앞 글 — 끝 페이지까지 읽어(최대 5쪽 · 1,000개) 최근 30개와 꼭대기 글을 남긴다(이 글은 뺀다). 글자 예산은 최신부터 거꾸로 채운다.
 *  쓴 사람: 신원 표로 맞춘 구성원 · 이 다리로 보낸 답(어느 에이전트의 답인지 org_bridge_agent_run.reply_ts 로 가른다) · 맞추지 못한 사람(바깥 사람) · 봇.
 *  못 읽으면 그 사실 한 줄.
 */
const THREAD_KEEP = 30, THREAD_BUDGET = 12_000, THREAD_PAGES = 5;
async function slackThread(r: Receiver, place: AgentPlace, agentKey: string): Promise<ThreadLine[]> {
  const s = slackOf(r);
  const msgs: Array<Record<string, unknown>> = [];
  let cursor = "";
  for (let page = 0; page < THREAD_PAGES; page++) {
    const res = await slackCall(s.botToken, "conversations.replies", { channel: place.channel, ts: place.thread_ts, limit: 200, ...(cursor ? { cursor } : {}) }, { json: false }, s.deps.api);
    if (!slackOk(res)) return [{ kind: "bot", who: "라이블리", text: `(스레드를 읽지 못함: ${slackError(res)})` }];
    msgs.push(...((Array.isArray(res.body?.messages) ? res.body!.messages : []) as Array<Record<string, unknown>>));
    cursor = String((res.body?.response_metadata as { next_cursor?: string } | undefined)?.next_cursor ?? "");
    if (!cursor || res.body?.has_more === false) break;
  }
  const users = [...new Set(msgs.map((m) => m.user).filter((u): u is string => typeof u === "string"))];
  const names = new Map<string, string>();
  if (users.length) {
    const rows = (await itemsPool.query(
      `SELECT DISTINCT pi.external_id, COALESCE(om.display_name, om.id) AS name FROM person_identity pi
         JOIN org_member om ON om.id = pi.person_id AND om.tenant_id = ${TENANT_DEFAULT_EXPR}
        WHERE pi.system = 'slack' AND pi.state = 'confirmed' AND pi.external_id = ANY($1::text[])`, [users]).catch(() => ({ rows: [] }))).rows as Array<{ external_id: string; name: string }>;
    for (const x of rows) names.set(x.external_id, x.name);
  }
  //  이 다리로 보낸 답 글 → 그 에이전트(같은 봇으로 여러 에이전트가 답한다 · n:m).
  const replyOf = new Map<string, { key: string; name: string }>();
  const replies = (await itemsPool.query(
    `SELECT b.agent_key, a.name, t.ts FROM org_bridge_agent_run b LEFT JOIN agent a ON a.key = b.agent_key, unnest(b.reply_ts) AS t(ts)
      WHERE b.bridge_id = $1 AND b.channel = $2 AND b.thread_ts = $3`, [r.bridge.id, place.channel, place.thread_ts]).catch(() => ({ rows: [] }))).rows as Array<{ agent_key: string; name: string | null; ts: string }>;
  for (const x of replies) replyOf.set(x.ts, { key: x.agent_key, name: x.name ?? x.agent_key });
  return pickThreadLines(msgs, { placeTs: place.ts, threadTs: place.thread_ts, agentKey, botUserId: s.bot.user_id ?? null, names, replyOf, keep: THREAD_KEEP, budget: THREAD_BUDGET });
}

/**
 * 그 자리가 비공개 채널 · DM 인가 — ① 이벤트가 채널 종류를 말하면 그것 ② 같은 채널의 다른 이벤트가 말해 둔 종류(받을 때마다 기억 — 멘션과 함께 오는 글 이벤트가
 *  알려 준다) ③ conversations.info(봇에 channels:read · groups:read 가 있을 때) ④ 그래도 모르면 비공개로 본다(닫힌 쪽 · 다리 상태에 권한 안내).
 *  봇 권한이 없으면 conversations.info 가 늘 실패해 멘션이 모두 비공개가 됐다(격리 리뷰 2단계 R2 F1).
 */
const channelTypes = new ChannelTypeMemory();
function rememberChannelType(r: Receiver, env: SocketEnvelope): void {
  channelTypes.remember(r.bridge.id, (env.payload as { event?: unknown } | undefined)?.event, Date.now());
}
async function slackPlacePrivate(r: Receiver, place: AgentPlace): Promise<boolean> {
  if (typeof place.private === "boolean") return place.private;
  const known = channelTypes.privateOf(r.bridge.id, place.channel, Date.now());
  if (known !== null) return known;
  const s = slackOf(r);
  const res = await slackCall(s.botToken, "conversations.info", { channel: place.channel }, { json: false }, s.deps.api).catch(() => null);
  if (!res || !slackOk(res)) {
    if (res && slackError(res) === "missing_scope") setError(r, "채널 종류를 몰라 비공개로 봤습니다 — 다리 봇에 channels:read · groups:read 권한이 없습니다(슬랙 앱에 더하고 다시 설치)");
    return true;
  }
  const c = (res.body?.channel ?? {}) as Record<string, unknown>;
  const priv = c.is_private === true || c.is_im === true || c.is_mpim === true || c.is_group === true;
  channelTypes.set(r.bridge.id, place.channel, priv, Date.now());
  return priv;
}

/** 그 사람이 우리 슬랙의 사람인가(메신저와 같은 자) — 못 읽었거나 어느 팀 사람인지 견줄 수 없으면 null(모르는 쪽으로 본다). */
async function slackSender(r: Receiver, externalId: string): Promise<{ outside: boolean; name: string | null } | null> {
  const s = slackOf(r), res = await slackCall(s.botToken, "users.info", { user: externalId }, { json: false }, s.deps.api).catch(() => null);
  if (!res || !slackOk(res)) return null;
  const u = (res.body?.user ?? {}) as Record<string, unknown>, p = (u.profile ?? {}) as Record<string, unknown>;
  if (!s.bot.team_id || typeof u.team_id !== "string" || !u.team_id) return null;
  return { outside: slackOutsider(u, s.bot.team_id), name: [p.display_name, p.real_name, u.name].find((x): x is string => typeof x === "string" && !!x.trim()) ?? null };
}

/** 에이전트의 답을 그 스레드에 보낸다(다리의 봇). 보낸 글의 ts. 실패하면 던진다(까닭에 슬랙 오류 이름 — 다시 보낼지 가른다). */
async function slackPost(r: Receiver, channel: string, threadTs: string | null, text: string): Promise<string | null> {
  const s = slackOf(r);
  const res = await slackCall(s.botToken, "chat.postMessage", { channel, ...(threadTs ? { thread_ts: threadTs } : {}), text, unfurl_links: false, unfurl_media: false }, { json: true }, s.deps.api);
  if (!slackOk(res)) throw new Error(`chat.postMessage 실패: ${slackError(res)}`);
  return typeof res.body?.ts === "string" ? res.body.ts : null;
}

// ── 받은 envelope ────────────────────────────────────────────────────────────────────────
/** 받은 envelope(ack 는 소켓이 이미 보냈다). 대화 방식을 켠 다리는 대화의 일인지 먼저 보고(#6668), 아니면 종전 경로로 간다. */
function onEnvelope(r: Receiver, env: SocketEnvelope): void {
  countReceived(r);
  rememberChannelType(r, env);
  if (answersLinks(r.bridge) && isLinkShared(env)) { void unfurlLinks(r, env); return; }
  if (!conversationOn(r.bridge)) { forwardEnvelope(r, env); return; }
  const s = slackOf(r);
  s.tail = s.tail.then(() => inTenant(r, async () => {
    const got = await receiveKept(r, s, env);
    if (!got.took) { forwardEnvelope(r, env); return; }
    if (got.conv) { r.status.forwarded = (r.status.forwarded ?? 0) + 1; drain(got.conv); }
    else if (got.why === "duplicate") r.status.duplicates = (r.status.duplicates ?? 0) + 1;
    scheduleFlush(r);
  })).catch((e) => { failed(r, `받은 이벤트를 적지 못했습니다: ${shortError(e)}`); });
}
/** 소켓은 이미 «받았다» 고 답했다 — 적지 못한 것을 슬랙이 다시 보내 주지 않는다. 표가 잠깐 막힌 것이면 몇 번 더 적어 본다(그동안 뒤의 글은 차례를 기다린다). */
const KEEP_RETRY_MS = [500, 2_000, 8_000];
async function receiveKept(r: Receiver, s: SlackExt, env: SocketEnvelope): Promise<Received> {
  for (let n = 0; ; n++) {
    try { return await receiveSlack(r.bridge, s.bot, env); }
    catch (e) {
      if (n >= KEEP_RETRY_MS.length || r.retired) throw e;
      await new Promise<void>((ok) => { setTimeout(ok, KEEP_RETRY_MS[n]!); });
    }
  }
}
/** 라이블리 링크에 미리보기 카드를 단다. 던지지 않는다 — 카드가 없어도 글은 그대로이고, 까닭은 다리 상태에 남는다. */
export async function unfurlLinks(r: Receiver, env: SocketEnvelope): Promise<void> {
  try {
    const s = slackOf(r);
    await inTenant(r, async () => {
      const gateway = await gatewayUrl();
      if (!gateway) { filtered(r, "게이트웨이 주소가 정해지지 않아 링크를 알아볼 수 없습니다"); return; }
      const plan = unfurlPlan(env, r.bridge, s.bot, gateway);
      if ("skip" in plan) { filtered(r, plan.skip); return; }
      if (!(await postUnfurls(plan, s.botToken, s.deps.api))) { filtered(r, "전원 공개가 아니거나 없는 것의 링크"); return; }
      r.status.forwarded = (r.status.forwarded ?? 0) + 1;
      scheduleFlush(r);
    });
  } catch (e) { setError(r, `링크 미리보기를 달지 못했습니다: ${shortError(e)}`); }
}
/** 종전 경로 — 거르고, 넘기면 처리 줄에 넣는다(열쇠는 줄에서 쥔다). */
function forwardEnvelope(r: Receiver, env: SocketEnvelope): void {
  const v = envelopeVerdict(env, r.bridge, slackOf(r).bot);
  if (!v.forward) { filtered(r, v.reason ?? "거름"); return; }
  const item: WorkItem<SlackMeta> = { verdict: toInbound(v), kind: v.kind, meta: { env, v }, receivedAt: r.deps.now(), claimed: false };
  enqueue(r, item as WorkItem);
}

// ── 사람 덧길(신원 표 다음) ─────────────────────────────────────────────────────────────────
async function findSlackMember(r: Receiver, item: WorkItem<SlackMeta>): Promise<{ member: string; via: string } | { error: string; notice: string | null }> {
  const s = slackOf(r);
  const su = item.verdict.actor.external_id!;
  const ctx: SlackPersonCtx = { key: r.key, api: s.deps.api, botToken: s.botToken, teamId: s.bot.team_id, now: r.deps.now };
  const login = await memberBySlackLogin(ctx, su);
  if (login) return { member: login, via: "slack_login" };
  const m = await memberBySlackEmail(ctx, su);
  return "member" in m ? { member: m.member, via: "email" } : { error: m.error, notice: item.verdict.explicit && !m.quiet ? LINK_HINT : null };
}

// ── 슬랙에 남기기(안내 · 반응) ─────────────────────────────────────────────────────────────
/** 같은 사람에게 같은 안내를 10분에 한 번만. */
const noticeSeen = new Map<string, number>();
const NOTICE_EVERY_MS = 10 * 60_000;

async function notify(r: Receiver, v: EnvelopeVerdict, text: string): Promise<void> {
  if (!v.channel || !v.slack_user) return;   // 채널이 없는 상호작용(모달 등) — 남길 자리가 없다
  const s = slackOf(r);
  const k = `${r.key}|${v.slack_user}|${text}`;
  const at = noticeSeen.get(k) ?? 0;
  if (r.deps.now() - at < NOTICE_EVERY_MS) return;
  noticeSeen.set(k, r.deps.now());
  if (noticeSeen.size > 5000) noticeSeen.clear();
  try {
    const res = await slackCall(s.botToken, "chat.postEphemeral",
      { channel: v.channel, user: v.slack_user, text, ...(v.thread_ts ? { thread_ts: v.thread_ts } : {}) }, { json: true }, s.deps.api);
    if (!slackOk(res)) logger.warn({ bridge: r.bridge.id, err: slackError(res) }, "[bridge:slack] 안내를 남기지 못했다");
  } catch (e) { logger.warn({ bridge: r.bridge.id, err: shortError(e) }, "[bridge:slack] 안내를 남기지 못했다"); }
}

async function react(r: Receiver, channel: string, ts: string, name: string): Promise<void> {
  const s = slackOf(r);
  try {
    const res = await slackCall(s.botToken, "reactions.add", { channel, timestamp: ts, name }, { json: true }, s.deps.api);
    if (!slackOk(res) && slackError(res) !== "already_reacted") setError(r, `받음 표시(reactions.add)를 달지 못했습니다: ${slackError(res)}${slackError(res) === "missing_scope" ? " — 봇에 reactions:write 를 더하세요" : ""}`);
  } catch (e) { setError(r, `받음 표시를 달지 못했습니다: ${shortError(e)}`); }
}

// ── 연결 ────────────────────────────────────────────────────────────────────────────────
function onSocketState(r: Receiver, state: SocketState, detail?: { error?: string; slackAppId?: string | null }): void {
  const s = slackOf(r);
  r.status.state = state;
  r.status.connected = state === "connected";
  r.status.since = nowIso(r.deps);
  if (state === "connected") {
    r.status.last_error = null;
    r.status.slack = { ...(r.status.slack ?? {}), app_id: detail?.slackAppId ?? r.status.slack?.app_id ?? null };
    //  한 슬랙 앱에 다리 둘이 붙으면 슬랙이 이벤트를 둘 중 한 연결에만 줘 서로 반씩 잃는다 — 같은 테넌트의 다른 다리가 같은 슬랙 앱이면 이쪽을 내린다.
    const appId = detail?.slackAppId ?? null;
    if (appId) {
      for (const o of receiversOfTenant(r.tenantKey)) {
        if (o !== r && isSlackReceiver(o) && o.status.slack?.app_id === appId && o.status.connected) {
          stopSocket(s);
          s.halted = r.deps.now();
          r.status.state = "error";
          r.status.connected = false;
          setError(r, `같은 슬랙 앱(${appId})을 다리 '${o.bridge.id}' 가 이미 씁니다 — 슬랙은 한 앱의 이벤트를 연결 하나에만 줍니다. 다리마다 다른 슬랙 앱(앱 수준 토큰)을 쓰세요`);
          return;
        }
      }
    }
    logger.info({ bridge: r.bridge.id, app: r.bridge.app_id, slack_app: appId }, "[bridge:slack] 슬랙에 붙었다");
  }
  if (state === "waiting" && detail?.error) {
    setError(r, detail.error);
    logger.warn({ bridge: r.bridge.id, err: detail.error }, "[bridge:slack] 연결이 끊겨 다시 붙는다");
    return;
  }
  scheduleFlush(r);
}

/**
 * 슬랙 연결을 내린다. drop — 기다리던 줄도 버린다(다리를 껐거나 지웠다). 다시 붙이느라 내리는 것(토큰 교체 · 같은 앱 충돌)이면 drop=false 로,
 *  이미 ack 해 슬랙이 다시 보내지 않는 이벤트를 옛 연결이 끝까지 처리한다(상태는 새 연결이 적는다 — retired).
 */
export function stopSlackReceiver(r: Receiver, drop = true): void {
  retire(r, drop);
  if (isSlackReceiver(r)) { try { stopSocket(slackOf(r)); } catch { /* 이미 내림 */ } }
}

function startSlackReceiver(row: BridgeRow, appToken: string, botToken: string, fp: string, deps: SlackBridgeDeps): Receiver {
  const r = newReceiver(row, slackHooks as BridgeTransportHooks<never>, deps);
  //  #5827 2단계 — 에이전트 실행의 답을 보내는 훑기(멱등 · 프로세스를 붙잡지 않는다).
  void import("../agent.js").then((m) => m.ensureAgentReplySweeper()).catch(() => {});
  const s: SlackExt = { fingerprint: fp, socket: null, bot: { user_id: null, bot_id: null, team_id: null, team: null }, botToken, halted: null, deps, tail: Promise.resolve() };
  r.ext = s;
  //  봇 신원 — 봇 자신의 글을 거르는 데 꼭 필요하다(모르면 앱의 답이 다시 이벤트로 돌아와 끝없는 고리가 된다). 못 읽으면 붙지 않고 다음 연결 시도에 다시 읽는다.
  const auth = async (): Promise<void> => {
    if (s.bot.user_id || s.bot.bot_id) return;
    const a = await botAuthTest(s.botToken, deps.api);
    s.bot = { user_id: a.user_id, bot_id: a.bot_id, team_id: a.team_id, team: a.team };
    r.status.slack = { ...(r.status.slack ?? {}), team_id: a.team_id, team: a.team, bot_user_id: a.user_id, bot_id: a.bot_id };
  };
  s.socket = new SlackSocket({
    openUrl: async () => { await auth(); return openSocketUrl(appToken, deps.api); },
    allowUrl: deps.allowSocketUrl,
    onEnvelope: (env) => onEnvelope(r, env),
    onState: (state, detail) => onSocketState(r, state, detail),
    ...(deps.WebSocketImpl ? { WebSocketImpl: deps.WebSocketImpl } : {}),
    ...(deps.delayMs ? { delayMs: deps.delayMs } : {}),
    now: deps.now,
  });
  s.socket.start();
  return r;
}

// ── HTTP 로 받는 슬랙 다리(#6668) ────────────────────────────────────────────────────────────────
/** 받는 길만 다르다 — 신원 · 답 · 안내 · 받음 표시는 소켓 모드와 같은 갈고리다. */
export const slackHttpHooks: BridgeTransportHooks<SlackMeta> = { ...slackHooks, transport: "slack_http" };

/** 이 다리의 받는 쪽 — 없으면 만들고, 봇 토큰이 바뀌었으면 새로 읽는다. 첫 요청과 맞추기(다시 뜬 뒤 남은 답을 보내려고)가 부른다. */
export async function ensureSlackHttp(row: BridgeRow, deps: SlackBridgeDeps): Promise<Receiver> {
  const token = row.bot_token_ref ? await deps.readSecret(row.bot_token_ref) : null;
  if (!token || !isBotToken(token)) throw new Error("봇 토큰이 금고에 없습니다");
  let r = receiverOf(row.id);
  if (!r || r.retired || r.bridge.transport !== "slack_http") r = newReceiver(row, slackHttpHooks as BridgeTransportHooks<never>, deps, null, "listening");
  r.bridge = row;
  if ((r.ext as SlackExt | null)?.botToken !== token) {
    const bot = await slackBotOf(row, token);
    r.ext = { fingerprint: "", socket: null, bot: { ...bot, team: null }, botToken: token, halted: null, deps, tail: Promise.resolve() } satisfies SlackExt;
    r.status.slack = { ...(r.status.slack ?? {}), app_id: row.slack_app?.app_id ?? null, team_id: bot.team_id, bot_user_id: bot.user_id, bot_id: bot.bot_id };
    void import("../agent.js").then((m) => m.ensureAgentReplySweeper()).catch(() => {});
  }
  setReceiver(r);
  return r;
}
/** 받는 쪽이 쥔 봇 신원 — 봇 자신의 글을 거르는 데 쓴다. */
export const slackIdentityOf = (r: Receiver): BotIdentity => slackOf(r).bot;

export interface SlackReconcileOut { active: number; started: number; stopped: number; restarted: number; errors: number }

/** 연결을 못 만든 다리의 마지막 오류(같은 오류를 30초마다 다시 적지 않게). */
const lastSetupError = new Map<string, string>();

export async function setupError(r: BridgeRow, tk: string, deps: CoreDeps, msg: string, out: SlackReconcileOut): Promise<void> {
  out.errors++;
  const key = receiverKey(tk, r.id);
  if (lastSetupError.get(key) === msg && r.status?.last_error === msg) return;
  lastSetupError.set(key, msg);
  await store.saveBridgeStatus(r.id, {
    ...r.status, connected: false, state: "error", since: nowIso(deps), last_error: msg, last_error_at: nowIso(deps), holder: deps.holder, updated_at: nowIso(deps),
  }).catch(() => {});
}

/**
 * 이 워크스페이스의 켜진 슬랙 다리와 이 프로세스의 연결을 맞춘다 — 없으면 붙이고 · 토큰이 바뀌었으면 다시 붙이고 · 거르기 칸은 그 자리에서 바꾼다.
 *  (꺼졌거나 지운 다리를 내리는 것은 manager.ts 가 받는 방식과 무관하게 먼저 한다.)
 */
export async function reconcileSlackRows(rows: BridgeRow[], tenant: TenantContext | null, tk: string, deps: SlackBridgeDeps, out: SlackReconcileOut): Promise<void> {
  void tenant;
  //  같은 앱 수준 토큰을 다른 칸에 넣어 다리 둘이 같은 슬랙 앱을 가리키는 것 — 값의 지문으로 가른다(먼저 온 id 가 쥔다).
  const appTokenOwner = new Map<string, string>();
  for (const row of rows) {
    const key = receiverKey(tk, row.id);
    const cur = receiversOfTenant(tk).find((x) => x.key === key);
    const drop = (): void => { if (cur) { stopSlackReceiver(cur); deleteReceiver(cur); out.stopped++; } };
    if (!row.app_token_ref || !row.bot_token_ref) { drop(); await setupError(row, tk, deps, "슬랙 다리의 토큰 칸(app_token_ref · bot_token_ref)이 비었습니다", out); continue; }
    let app: string | null = null, bot: string | null = null;
    try { [app, bot] = await Promise.all([deps.readSecret(row.app_token_ref), deps.readSecret(row.bot_token_ref)]); }
    catch (e) { await setupError(row, tk, deps, `금고를 읽지 못했습니다: ${shortError(e)}`, out); continue; }
    const problem = !app ? `앱 수준 토큰이 금고 칸(${refLabel(row.app_token_ref)})에 없습니다 — org_credential_set 으로 xapp- 토큰을 넣으세요`
      : !isAppLevelToken(app) ? `금고 칸(${refLabel(row.app_token_ref)})의 값이 앱 수준 토큰(xapp-)이 아닙니다 — 슬랙 앱 ▸ Basic Information ▸ App-Level Tokens(connections:write)에서 만든 토큰을 넣으세요`
      : !bot ? `봇 토큰이 금고 칸(${refLabel(row.bot_token_ref)})에 없습니다 — xoxb- 토큰을 넣으세요`
      : !isBotToken(bot) ? `금고 칸(${refLabel(row.bot_token_ref)})의 값이 봇 토큰(xoxb-)이 아닙니다 — 슬랙 앱 ▸ OAuth & Permissions 의 Bot User OAuth Token 을 넣으세요`
      : null;
    if (problem || !app || !bot) { drop(); await setupError(row, tk, deps, problem ?? "토큰이 없습니다", out); continue; }
    const appHash = sha(app);
    const holderOfApp = appTokenOwner.get(appHash);
    if (holderOfApp) {
      drop();
      await setupError(row, tk, deps, `다리 '${holderOfApp}' 와 같은 앱 수준 토큰입니다 — 슬랙은 한 앱의 이벤트를 연결 하나에만 줍니다. 다리마다 다른 슬랙 앱을 쓰세요`, out);
      continue;
    }
    appTokenOwner.set(appHash, row.id);
    const fp = sha(JSON.stringify([row.app_token_ref, row.bot_token_ref, appHash, sha(bot)]));
    let r = cur && isSlackReceiver(cur) ? cur : undefined;
    if (r && (slackOf(r).fingerprint !== fp || (slackOf(r).halted !== null && deps.now() - slackOf(r).halted! > 5 * 60_000))) {
      stopSlackReceiver(r, false); deleteReceiver(r); r = undefined; out.restarted++;
    }
    if (r) {
      r.bridge = row;            // 거르기 · 라우트 · run_as 같은 칸은 그 자리에서 바꾼다(다시 붙을 필요가 없다)
      slackOf(r).botToken = bot;
      out.active++;
      continue;
    }
    lastSetupError.delete(key);
    r = startSlackReceiver(row, app, bot, fp, deps);
    setReceiver(r);
    out.started++;
    out.active++;
  }
}

/** 시험 · 내리기 — 슬랙 쪽 기억을 비운다(연결은 manager.stopAllBridges 가 내린다). */
export function clearSlackCaches(): void {
  lastSetupError.clear();
  clearSlackPersonCaches();
  noticeSeen.clear();
}

/** 이 프로세스의 모든 슬랙 연결(시험). */
export const slackReceiverCount = (): number => allReceivers().filter(isSlackReceiver).length;
