// 다리 — 슬랙 소켓 모드 받는 코드의 순수 판정. 받은 envelope 중 무엇을 넘기나 · 작업 본문 · 슬랙 다리 칸 검사 · 앱이 부르는 슬랙 메서드 검사(낡은 slack_bridge_call).
//  공통 칸 · 상태는 ../plan.ts · 연결은 socket.ts · 슬랙 Web API 는 api.ts · 받는 흐름(연결 · 신원 덧길 · 안내 · 받음 표시)은 transport.ts.
//
// ── 슬랙 다리가 하는 일과 하지 않는 일(이슈 #1782 «정할 것» 3) ───────────────────────────────────────
//  받기(소켓 모드) · 넘기기(공통 코어가 앱 백그라운드 작업으로)만 한다. 무엇에 답할지 · 답을 어떻게 꾸밀지는 앱이 정한다. 다리 쪽 선택지는
//  «받는 즉시 반응 달기(react)» 하나뿐이다. 답하기(보내기)는 앱 자격(app_credential_call) 하나로 모았다(상민 2026-12-02) — slack_bridge_call 은
//  한 릴리스 동안만 남는 얇은 층이다(capabilities/bridge.ts).
//
// ── 무엇을 받나는 다리가 정하지 않는다(상민 2026-11-23 · 2026-12-01 «보내기랑 거르기까지 해») ──────────────
//  어떤 종류를 넘길지는 다리의 events 칸(관리자 · 앱 쪽이 고른다)이 정한다 — 코어는 종류 목록을 갖지 않는다(`*` · `<type>` · `message.<subtype>`).
//   코어가 계속 거르는 것은 «앱이 받으면 안 되는 것» 뿐이다: 고른 채널 밖, 이 봇 자신의 글 · 동작(답이 다시 이벤트로 돌아오는 고리), 다른 워크스페이스
//   (Slack Connect) 사람, 고르지 않았으면 봇 · 워크플로 글(돌릴 사람 · run_as 가 없다), 누가 했는지 모르는 이벤트(돌릴 사람이 없다), 바로 답을 돌려줘야 하는 상호작용.
import {
  BRIDGE_BOT_IDS_MAX, BRIDGE_EVENTS_MAX, BRIDGE_PLACES_MAX, bad, boolOf, foreignPersonalRef, listOf, parseTokenRef, sameRef, strOf,
  type BridgeInput, type BridgeRow, type CommonInput, type InboundVerdict, type TokenRef,
} from "../plan.js";
import { DEFAULT_SETTINGS, type ConversationSettings } from "../../../messenger/decide.js";

// ── 고를 수 있는 것 ────────────────────────────────────────────────────────────────────────
//  events 칸의 꼴(종류 목록은 없다 — 슬랙이 보내는 것이면 무엇이든):
//   `*`                 모든 이벤트 · 상호작용 · 슬래시 명령
//   `<type>`            Events API 의 event.type(app_mention · reaction_added · member_joined_channel · app_home_opened · file_shared …) 또는
//                       Interactivity 의 payload.type(block_actions · view_submission · shortcut …)
//   `message`           새 글 — subtype 없음 · thread_broadcast · file_share · me_message · bot_message(숨은 글은 아니다)
//   `message.<subtype>` 그 부수 메시지(message_changed · message_deleted · channel_join … — 숨은 것도) · `message.*` 모든 메시지 이벤트
//   `slash_commands`    슬래시 명령(소켓 모드 envelope 종류)
export const DEFAULT_BRIDGE_EVENTS = ["message", "app_mention", "block_actions"];
/** 설명 · 목록 응답에 싣는 예(고를 수 있는 것의 전부가 아니다). */
export const BRIDGE_EVENT_EXAMPLES = [
  "message", "app_mention", "reaction_added", "member_joined_channel", "app_home_opened", "file_shared",
  "message.message_changed", "message.message_deleted", "message.*", "block_actions", "view_submission", "shortcut", "slash_commands", "*",
] as const;
/** 한 칸 — `*` 또는 소문자 종류, 그 뒤에 `.<subtype>` 이나 `.*` 하나(message 에만 붙는다 — normalizeBridgeInput). */
const EVENT_NAME_RE = /^(?:\*|[a-z][a-z0-9_]{0,63}(?:\.(?:\*|[a-z][a-z0-9_]{0,63}))?)$/;
/** 슬랙 앱 «이벤트 구독» 이름 — 이벤트 종류가 아니다(그 이벤트는 type "message" 로 온다). 적으면 아무것도 넘기지 않게 되므로 저장 때 고쳐 준다. */
const SUBSCRIPTION_NAMES: ReadonlySet<string> = new Set(["message.channels", "message.groups", "message.im", "message.mpim", "message.app_home"]);

/** 새 글로 보는 메시지 subtype — events 의 `message` 가 받는 것. 나머지(message_changed · message_deleted · channel_join …)는 `message.<subtype>` 으로 고른다. */
const MESSAGE_POST_SUBTYPES: ReadonlySet<string> = new Set(["", "thread_broadcast", "file_share", "me_message", "bot_message"]);
/** 바로 답(보기 목록)을 ack 에 실어 돌려줘야 하는 상호작용 — 다리는 ack 를 먼저 보내고 작업으로 넘기므로 답할 수 없다. `*` 로도 넘기지 않는다. */
const SYNC_INTERACTIVE_TYPES: ReadonlySet<string> = new Set(["block_suggestion"]);

/** 슬랙 Web API 메서드 이름의 꼴(주소의 경로 한 칸으로만 들어간다 — slack-api.slackCall 도 다시 본다). */
export const SLACK_METHOD_RE = /^[a-z][a-zA-Z0-9]{0,40}(?:\.[a-zA-Z][a-zA-Z0-9]{0,40}){1,4}$/;
/**
 * 다리로 부르지 않는 메서드 — 봇 토큰을 거두거나(auth.revoke) 슬랙 앱을 지우거나(apps.uninstall) 토큰을 바꾸는(oauth.* · openid.*) 것.
 *  나머지는 봇 권한(scope)이 경계다 — 권한이 없으면 슬랙이 missing_scope 로 거절한다.
 */
export const BRIDGE_CALL_BLOCKED = ["auth.revoke", "apps.uninstall", "oauth.*", "openid.*"] as const;
const isBlockedMethod = (raw: string): boolean => {
  const m = raw.toLowerCase();   // 슬랙이 메서드 이름의 대소문자를 가리지 않아도 막히게(auth.Revoke)
  return BRIDGE_CALL_BLOCKED.some((b) => (b.endsWith(".*") ? m.startsWith(b.slice(0, -1)) : m === b));
};
/** JSON 본문으로 보내는 메서드 — 지금까지 JSON 으로 보내던 쓰기 메서드는 그대로 둔다. 나머지는 form(슬랙의 모든 메서드가 받는 꼴 — 객체 · 배열 값은 JSON 글). */
export const JSON_BODY_METHODS: ReadonlySet<string> = new Set(["chat.postMessage", "chat.update", "chat.delete", "chat.postEphemeral", "reactions.add", "views.open"]);

export const SLACK_CHANNEL_RE = /^[CGD][A-Z0-9]{2,30}$/;
export const SLACK_BOT_ID_RE = /^B[A-Z0-9]{2,30}$/;
const EMOJI_RE = /^[a-z0-9_+'-]{1,64}$/;
/** 앱이 넘기는 args 의 JSON 크기 상한 — 블록 키트 메시지 · 모달 한 장이 넉넉히 들어가는 크기. */
export const BRIDGE_CALL_ARGS_MAX = 100 * 1024;

/** 앱 수준 토큰(소켓 모드 연결 — connections:write)인가. */
export const isAppLevelToken = (t: string): boolean => /^xapp-/.test(t);
/** 봇 토큰인가(connectors/slack.ts isSlackBotToken 과 같은 꼴 — 토큰 회전을 켠 앱의 xoxe.xoxb- 도 받는다). */
export const isBotToken = (t: string): boolean => /^(xoxb-|xoxe\.xoxb-)/.test(t);

// ── 슬랙 다리 칸 검사(관리자 입력) ─────────────────────────────────────────────────────────
/** 대화 방식 칸 — 칸 단위로 덮는다(생략한 칸은 기존 값 · 기본은 꺼짐). */
export function normalizeConversation(raw: unknown, prev: ConversationSettings): ConversationSettings {
  if (raw === undefined) return prev;
  if (raw === null) return { ...DEFAULT_SETTINGS };
  const o = objOf(raw);
  if (!o) throw bad("conversation 은 객체입니다 — { enabled, colleagues?, thread_replies? }");
  for (const k of ["enabled", "colleagues"] as const) if (o[k] !== undefined && typeof o[k] !== "boolean") throw bad(`conversation.${k} 는 참 · 거짓입니다`);
  const replies = o.thread_replies === undefined ? prev.thread_replies : o.thread_replies;
  if (replies !== "requester" && replies !== "mention") throw bad("conversation.thread_replies 는 requester(맡긴 사람이 이어 쓴 답글은 부르지 않아도 받는다) · mention(부른 글만) 중 하나입니다");
  return { enabled: boolOf(o.enabled, prev.enabled), colleagues: boolOf(o.colleagues, prev.colleagues), thread_replies: replies };
}

/**
 * 슬랙 다리의 칸 — 공통 칸(../plan normalizeCommon) 위에 금고 칸 · 이벤트 꼴 · 채널 id · 봇 id · 받음 표시 · 대화 방식.
 *  소켓 모드는 앱 수준 토큰 · 봇 토큰, HTTP 는 봇 토큰 · 서명 비밀을 쓴다. 웹훅 칸(verify · shape)은 받지 않는다.
 *  생략한 칸은 기존 줄(prev)의 값, 없으면 기본값. 어긋나면 400(HttpError). 토큰 칸 이름은 app_token_ref · bot_token_ref(예전 입력 app_token · bot_token 도 받는다).
 */
export function normalizeSlackInput(input: Record<string, unknown>, prev: BridgeRow | null, actor: string, c: CommonInput): BridgeInput {
  const http = c.transport === "slack_http";
  for (const k of ["verify", "shape"] as const) {
    if (input[k] !== undefined && input[k] !== null) throw bad(`${k} 는 웹훅 다리의 칸입니다 — ${http ? "슬랙 HTTP 다리는 bot_token_ref · signing_secret_ref" : "슬랙 소켓 모드 다리는 app_token_ref · bot_token_ref"} 로 받습니다`);
  }
  const rawApp = input.app_token_ref !== undefined ? input.app_token_ref : input.app_token;
  const rawBot = input.bot_token_ref !== undefined ? input.bot_token_ref : input.bot_token;
  if (http && rawApp !== undefined && rawApp !== null) throw bad("app_token_ref 는 소켓 모드 다리의 칸입니다 — 슬랙 HTTP 다리는 슬랙이 보내므로 앱 수준 토큰이 필요 없습니다");
  if (!http && input.signing_secret_ref !== undefined && input.signing_secret_ref !== null) throw bad("signing_secret_ref 는 슬랙 HTTP 다리(slack_http)의 칸입니다");
  const appRef: TokenRef | null | undefined = http ? null : rawApp === undefined ? prev?.app_token_ref : parseTokenRef(rawApp, "app_token_ref", actor);
  if (!appRef && !http) throw bad("app_token_ref(앱 수준 토큰 xapp- 이 든 금고 칸 — 소켓 모드 연결용)가 필요합니다");
  const botRef: TokenRef | null | undefined = rawBot === undefined ? prev?.bot_token_ref : parseTokenRef(rawBot, "bot_token_ref", actor);
  if (!botRef) throw bad("bot_token_ref(봇 토큰 xoxb- 이 든 금고 칸 — 봇 신원 · 안내 · 받음 표시용)가 필요합니다");
  const relayed = http && prev?.slack_app?.mode === "relay";
  const signRef = !http ? null : input.signing_secret_ref === undefined ? prev?.slack_app?.signing_secret_ref ?? null : input.signing_secret_ref === null ? null : parseTokenRef(input.signing_secret_ref, "signing_secret_ref", actor);
  if (relayed && signRef) throw bad("라이블리의 슬랙 앱으로 설치한 다리입니다 — 서명은 라이블리가 확인하므로 signing_secret_ref 를 두지 않습니다");
  if (http && !relayed && !signRef) throw bad("signing_secret_ref(슬랙 앱 ▸ Basic Information ▸ Signing Secret 이 든 금고 칸)가 필요합니다 — 서명을 확인하지 않으면 누구나 슬랙인 척 보낼 수 있습니다");
  //  이어 쓴 참조(생략한 고치기)가 다른 관리자의 개인 칸이면 다리의 앱(app_id)은 바꾸지 못한다 — 바꾸면 그 사람의 토큰을 내가 고른 앱이 쓴다.
  //   끄기 · 채널 · 메모 같은 고치기는 된다(새로 적은 참조는 parseTokenRef 가 이미 본다).
  if (prev && c.app_id !== prev.app_id) {
    for (const [ref, field] of [[appRef, "app_token_ref"], [botRef, "bot_token_ref"], [signRef, "signing_secret_ref"]] as const) {
      if (ref && foreignPersonalRef(ref, actor)) {
        throw bad(`이 다리의 ${field} 는 다른 사람의 개인 금고 칸(${ref.owner})을 가리킵니다 — app_id 를 바꾸려면 ${field} 를 조직 금고나 본인 칸으로 다시 적으세요`);
      }
    }
  }
  if (appRef && sameRef(appRef, botRef)) {
    throw bad("app_token_ref 와 bot_token_ref 가 같은 금고 칸을 가리킵니다 — 앱 수준 토큰(xapp-)과 봇 토큰(xoxb-)은 다른 칸에 넣습니다");
  }
  if (signRef && sameRef(signRef, botRef)) throw bad("signing_secret_ref 와 bot_token_ref 가 같은 금고 칸을 가리킵니다 — 서명 비밀과 봇 토큰은 다른 칸에 넣습니다");

  const events = listOf(input.events, "events") ?? prev?.events ?? [...DEFAULT_BRIDGE_EVENTS];
  if (!events.length) throw bad(`events 가 비었습니다 — 넘길 종류를 하나 이상 고르세요(예 ${BRIDGE_EVENT_EXAMPLES.join(" · ")})`);
  if (events.length > BRIDGE_EVENTS_MAX) throw bad(`events 는 ${BRIDGE_EVENTS_MAX}개까지입니다 — 다 받으려면 "*" 하나를 적으세요`);
  for (const e of events) {
    if (SUBSCRIPTION_NAMES.has(e)) {
      throw bad(`events 의 '${e}' 는 슬랙 앱의 «이벤트 구독» 이름입니다 — 그 글은 종류 message 로 옵니다. "message" 를 적으세요(고친 · 지운 글 같은 부수 메시지는 "message.message_changed" 처럼)`);
    }
    if (!EVENT_NAME_RE.test(e)) {
      throw bad(`events 의 '${e.slice(0, 80)}' 는 이벤트 종류의 꼴이 아닙니다 — 소문자 종류(예 reaction_added) · "message.<subtype>" · "message.*" · "slash_commands" · "*"`);
    }
    if (e.includes(".") && !e.startsWith("message.")) {
      throw bad(`events 의 '${e}' — ".<subtype>" 은 message 에만 붙습니다(예 message.message_changed)`);
    }
  }

  const places = listOf(input.places, "places") ?? prev?.places ?? [];
  if (places.length > BRIDGE_PLACES_MAX) throw bad(`places 는 ${BRIDGE_PLACES_MAX}개까지입니다`);
  const badCh = places.filter((p) => !SLACK_CHANNEL_RE.test(p));
  if (badCh.length) throw bad(`슬랙 다리의 places 는 슬랙 채널 id(C… · G… · D…)입니다 — 이름(#채널)이 아니라 id 를 적으세요: ${badCh.slice(0, 5).join(", ")}`);

  const botIds = listOf(input.bot_ids, "bot_ids") ?? prev?.bot_ids ?? [];
  if (botIds.length > BRIDGE_BOT_IDS_MAX) throw bad(`bot_ids 는 ${BRIDGE_BOT_IDS_MAX}개까지입니다`);
  const badBot = botIds.filter((b) => !SLACK_BOT_ID_RE.test(b));
  if (badBot.length) throw bad(`슬랙 다리의 bot_ids 는 슬랙 봇 id(B…)입니다 — 봇 이름이 아니라 메시지의 bot_id 를 적으세요: ${badBot.slice(0, 5).join(", ")}`);

  let react: string | null = prev?.react ?? null;
  if (input.react !== undefined) {
    const r = input.react === null ? "" : strOf(input.react).replace(/^:|:$/g, "");
    if (r && !EMOJI_RE.test(r)) throw bad("react 는 슬랙 이모지 이름입니다(예 eyes — 콜론 없이)");
    react = r || null;
  }
  //  run_as 작업을 사람의 질문으로 보기 — 사람이 양식을 내고 답을 기다리는 워크플로만 고를 때 켠다. 넘길 봇을 고르지 않으면(채널의 모든 봇 글)
  //   알림 · 연동 봇의 글까지 사람의 질문으로 보게 되므로 bot_ids 가 있어야 한다.
  const runAsHuman = boolOf(input.run_as_human, prev?.run_as_human ?? false);
  if (runAsHuman && !botIds.length) {
    throw bad("run_as_human 을 켜려면 bot_ids 로 넘길 워크플로를 고르세요 — 고르지 않으면 채널의 모든 봇 글(알림 · 연동 봇 포함)을 사람의 질문으로 보게 됩니다");
  }
  //  #5827 2단계 — 에이전트만 받는 다리(경로에 맞지 않는 글은 앱으로 넘기지 않는다).
  const agentOnly = boolOf(input.agent_only, prev?.agent_only ?? false);
  const app = prev?.slack_app ?? null;
  return {
    ...c, app_token_ref: appRef ?? null, bot_token_ref: botRef, webhook: null,
    //  앱 · 팀 · 봇 id 는 저장하는 쪽(능력 · 설치)이 슬랙에 물어 채운다 — 관리자가 적지 않는다.
    slack_app: http ? { mode: app?.mode ?? "direct", app_id: app?.app_id ?? null, team_id: app?.team_id ?? null, bot_user_id: app?.bot_user_id ?? null, bot_id: app?.bot_id ?? null, signing_secret_ref: signRef } : null,
    conversation: normalizeConversation(input.conversation, prev?.conversation ?? DEFAULT_SETTINGS),
    events, places, bot_ids: botIds, run_as_human: runAsHuman, agent_only: agentOnly, react,
  };
}

// ── 받은 envelope 판정 ─────────────────────────────────────────────────────────────────────
/** 소켓 모드 envelope(슬랙이 보낸 그대로). */
export interface SocketEnvelope {
  envelope_id?: unknown;
  type?: unknown;
  payload?: unknown;
  retry_attempt?: unknown;
  retry_reason?: unknown;
  accepts_response_payload?: unknown;
}

/** 다리가 쥔 봇의 신원(auth.test) — 봇 자신의 글을 거르고 · 다른 워크스페이스 글을 가르는 데 쓴다. 모르면 null 칸. */
export interface BotIdentity { user_id: string | null; bot_id: string | null; team_id: string | null }

export interface EnvelopeVerdict {
  forward: boolean;
  /** 거른 까닭(forward=false) — 상태의 last_filtered 로 보인다. */
  reason: string | null;
  kind: "events_api" | "interactive" | "slash_commands" | "other";
  /** event.type · payload.type · 슬래시 명령(/…) */
  type: string | null;
  /** message 의 subtype(새 글이면 "") — message 가 아니면 null */
  subtype: string | null;
  /** 한 번만 넘기는 열쇠 — events_api 는 event_id, 상호작용 · 슬래시 명령은 trigger_id, 없으면 envelope_id. */
  key: string | null;
  /**
   * 같은 글 열쇠(m:<채널>:<ts>) — 새 글 · 태그(message · app_mention)만. 슬랙은 봇을 태그한 글 하나를 event_id 가 다른 두 이벤트로 보낸다 —
   *  이 열쇠도 함께 쥐어 둘째를 «같은 글» 로 건너뛴다(작업 · AI 실행 · 답이 둘이 되지 않게).
   */
  alt_key: string | null;
  channel: string | null;
  /** 대상 메시지 ts(새 글 · 태그 · 반응의 대상 · 고친 글) */
  ts: string | null;
  /** 안내(ephemeral)를 달 스레드 */
  thread_ts: string | null;
  /** 한 사람(사람일 때) — 글쓴이 · 누른 사람 · 반응한 사람 · 명령을 친 사람 · 봇을 초대한 사람 */
  slack_user: string | null;
  /** 워크플로 · 봇이 쓴 글(고친 · 지운 글은 원래 글쓴이 기준) */
  bot_authored: boolean;
  team_id: string | null;
  /** 사람이 봇을 직접 부른 것(태그 · DM 의 새 글 · 버튼 · 모달 · 슬래시 명령) — 신원 · 동의가 없을 때 안내를 남기는 자리. 채널의 평범한 글은 안내하지 않는다(시끄럽다). */
  explicit: boolean;
  /** 받음 표시(react)를 달 글인가 — 새 글 · 태그만(반응 · 고친 글 · 들어옴 같은 이벤트에 달면 엉뚱한 글에 붙는다). */
  reactable: boolean;
}

const sOf = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const objOf = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null);

function verdictBase(kind: EnvelopeVerdict["kind"], type: string | null): EnvelopeVerdict {
  return {
    forward: false, reason: null, kind, type, subtype: null, key: null, alt_key: null, channel: null, ts: null, thread_ts: null,
    slack_user: null, bot_authored: false, team_id: null, explicit: false, reactable: false,
  };
}
const drop = (v: EnvelopeVerdict, reason: string): EnvelopeVerdict => ({ ...v, forward: false, reason });

/**
 * events 칸이 이 이벤트를 고르나(순수). `*` 는 다. message 는 새 글(MESSAGE_POST_SUBTYPES · 숨지 않음)이면 `message`, 그 밖의 subtype · 숨은 글은
 *  `message.<subtype>` 이나 `message.*` 로만 — 고친 · 지운 글 같은 부수 메시지가 «새 글» 을 고른 앱에 쏟아지지 않게.
 */
export function wantsEvent(events: readonly string[], type: string, subtype: string | null = null, hidden = false): boolean {
  if (events.includes("*")) return true;
  if (type !== "message") return events.includes(type);
  if (events.includes("message.*")) return true;
  const st = subtype ?? "";
  if (st && events.includes(`message.${st}`)) return true;
  return !hidden && MESSAGE_POST_SUBTYPES.has(st) && events.includes("message");
}

/**
 * 누가 한 이벤트인가 — 사람(user) · 봇(bot_id). 고친 글은 그 글(message), 지운 글은 지우기 전 글(previous_message)의 글쓴이다.
 *  봇이 채널에 초대된 member_joined_channel 은 초대한 사람이 한 일로 본다(에이전트가 들어간 채널에서 인사하는 자리) — 초대한 사람을 모르면 봇 자신의 이벤트다.
 *  그 밖은 user(글 · 객체의 id) · user_id(file_shared 등) 순서 — 셋 다 없으면 누가 했는지 모른다(돌릴 사람이 없어 넘기지 않는다).
 */
function actorOf(type: string, subtype: string, ev: Record<string, unknown>, bot: BotIdentity): { user: string | null; botId: string | null } {
  if (type === "message" && subtype === "message_changed") { const m = objOf(ev.message); return { user: sOf(m?.user), botId: sOf(m?.bot_id) }; }
  if (type === "message" && subtype === "message_deleted") { const m = objOf(ev.previous_message); return { user: sOf(m?.user), botId: sOf(m?.bot_id) }; }
  if (type === "message") return { user: sOf(ev.user), botId: sOf(ev.bot_id) };
  if (type === "member_joined_channel" && bot.user_id && sOf(ev.user) === bot.user_id) return { user: sOf(ev.inviter) ?? bot.user_id, botId: null };
  return { user: sOf(ev.user) ?? sOf(objOf(ev.user)?.id) ?? sOf(ev.user_id), botId: sOf(ev.bot_id) };
}

/** 어디서 · 어느 글에서 — 반응은 item 안에, 고친 글은 message 안에, 지운 글은 deleted_ts. 채널은 글 · 객체(id) · channel_id 순서. */
function placeOf(type: string, subtype: string, ev: Record<string, unknown>): { channel: string | null; ts: string | null; threadTs: string | null } {
  if (type === "reaction_added" || type === "reaction_removed") {
    const item = objOf(ev.item);
    const ts = sOf(item?.ts);
    return { channel: sOf(item?.channel), ts, threadTs: ts };
  }
  const channel = sOf(ev.channel) ?? sOf(objOf(ev.channel)?.id) ?? sOf(ev.channel_id);
  if (type === "message" && subtype === "message_changed") {
    const m = objOf(ev.message);
    const ts = sOf(m?.ts) ?? sOf(ev.ts);
    return { channel, ts, threadTs: sOf(m?.thread_ts) ?? ts };
  }
  if (type === "message" && subtype === "message_deleted") {
    const ts = sOf(ev.deleted_ts) ?? sOf(ev.ts);
    return { channel, ts, threadTs: sOf(objOf(ev.previous_message)?.thread_ts) ?? ts };
  }
  const ts = sOf(ev.ts);
  return { channel, ts, threadTs: sOf(ev.thread_ts) ?? ts };
}

const isDmChannel = (c: string | null): boolean => !!c && c.startsWith("D");

/**
 * envelope 하나를 넘기나(순수). 거르는 순서: 종류 → 고른 종류(events) → 워크스페이스 → 봇 자신 → 봇 · 워크플로 글 → 태그 글 한쪽 → 채널 → 한 사람 → 열쇠.
 *  bridge 는 거르기 칸만 본다(events · places(채널) · bot_events · bot_ids). 신원(구성원 매핑) · 동의는 여기서 보지 않는다 — DB 가 필요하다(공통 코어 core.ts).
 */
export function envelopeVerdict(env: SocketEnvelope, bridge: Pick<BridgeRow, "events" | "places" | "bot_events"> & { bot_ids?: string[] }, bot: BotIdentity): EnvelopeVerdict {
  const envType = sOf(env.type);
  const payload = objOf(env.payload);
  const envelopeKey = sOf(env.envelope_id);
  if (envType === "events_api") {
    if (!payload) return drop(verdictBase("events_api", null), "본문(payload)이 없습니다");
    const ev = objOf(payload.event);
    const type = sOf(ev?.type);
    const v0 = verdictBase("events_api", type);
    if (sOf(payload.type) !== "event_callback" || !ev || !type) return drop(v0, `넘기지 않는 Events API 꼴(${sOf(payload.type) ?? "?"})`);
    const eventId = sOf(payload.event_id);
    const team = sOf(payload.team_id) ?? sOf(ev.team);
    const subtype = type === "message" ? sOf(ev.subtype) ?? "" : null;
    const st = subtype ?? "";
    const v: EnvelopeVerdict = { ...v0, subtype, key: eventId ? `e:${eventId}` : envelopeKey ? `v:${envelopeKey}` : null, team_id: team };
    if (!wantsEvent(bridge.events, type, subtype, ev.hidden === true)) {
      return drop(v, `고르지 않은 종류(${type}${st ? "." + st : ""}${ev.hidden === true ? " · 숨은 이벤트" : ""})`);
    }
    if (bot.team_id && team && team !== bot.team_id) return drop(v, "다른 슬랙 워크스페이스의 이벤트");
    //  다른 워크스페이스 사람(Slack Connect) — 고친 · 지운 글은 그 글(message · previous_message) 안에 글쓴이의 팀이 있다.
    const inner = st === "message_changed" ? objOf(ev.message) : st === "message_deleted" ? objOf(ev.previous_message) : null;
    const userTeam = sOf(ev.user_team) ?? sOf(inner?.user_team) ?? sOf(inner?.team);
    if (bot.team_id && userTeam && userTeam !== bot.team_id) return drop(v, "다른 워크스페이스 사람의 글(Slack Connect)");

    const actor = actorOf(type, st, ev, bot);
    //  봇 자신 — 앱이 다리로 단 답 · 고친 글 · 받음 표시가 다시 이벤트로 돌아온다. 넘기면 끝없는 고리가 된다.
    if ((bot.bot_id && actor.botId === bot.bot_id) || (bot.user_id && actor.user === bot.user_id)) return drop(v, "이 봇 자신의 글 · 동작");
    //  봇 · 워크플로가 한 일 — 종류를 가리지 않는다(워크플로가 봇을 태그한 app_mention 도 bot_id 를 싣는다). 돌릴 사람이 없어 bot_events · bot_ids · run_as 를 따른다.
    const botAuthored = st === "bot_message" || !!actor.botId;
    if (botAuthored && !bridge.bot_events) return drop({ ...v, bot_authored: true }, "봇 · 워크플로가 쓴 글(bot_events 꺼짐)");
    const botIds = bridge.bot_ids ?? [];
    if (botAuthored && botIds.length && (!actor.botId || !botIds.includes(actor.botId))) return drop({ ...v, bot_authored: true }, `고르지 않은 봇의 글(${actor.botId ?? "bot_id 없음"})`);
    const post = type === "message" && MESSAGE_POST_SUBTYPES.has(st) && ev.hidden !== true;
    //  사람이 채널에서 봇을 태그한 새 글 — 앱이 app_mention 도 고르면 그쪽으로 받는다(같은 글이 두 이벤트로 와 작업이 둘이 되지 않게 · 앱은 태그를 app_mention 으로 가른다).
    //   채널(공개 · 비공개)에서만 — 슬랙은 DM 의 글을 app_mention 으로 보내지 않는다(DM · 그룹 DM 에서 거르면 그 글이 사라진다). 둘 다 오는 자리는 같은 글 열쇠가 막는다.
    const channelType = sOf(ev.channel_type);
    const chId = sOf(ev.channel) ?? "";
    const inChannel = channelType ? channelType === "channel" || channelType === "group" : !!chId && !chId.startsWith("D");
    if (post && !botAuthored && inChannel && bot.user_id && wantsEvent(bridge.events, "app_mention")
      && typeof ev.text === "string" && ev.text.includes(`<@${bot.user_id}>`)) {
      return drop(v, "봇을 태그한 글 — app_mention 으로 넘긴다");
    }

    const { channel, ts, threadTs } = placeOf(type, st, ev);
    const w: EnvelopeVerdict = { ...v, channel, ts, thread_ts: threadTs, bot_authored: botAuthored, slack_user: botAuthored ? null : actor.user };
    if (bridge.places.length && (!channel || !bridge.places.includes(channel))) return drop(w, `고르지 않은 채널(${channel ?? "채널 없음"})`);
    if (!botAuthored && !actor.user) return drop(w, `누가 했는지 알 수 없는 이벤트(${type}${st ? "." + st : ""})`);
    if (!w.key) return drop(w, "event_id 가 없습니다");
    const explicit = type === "app_mention" || (post && isDmChannel(channel));
    const altKey = (type === "app_mention" || post) && channel && ts ? `m:${channel}:${ts}` : null;
    return { ...w, forward: true, explicit, alt_key: altKey, reactable: type === "app_mention" || post };
  }
  if (envType === "interactive") {
    if (!payload) return drop(verdictBase("interactive", null), "본문(payload)이 없습니다");
    const type = sOf(payload.type);
    const v0 = verdictBase("interactive", type);
    if (!type) return drop(v0, "payload.type 이 없습니다");
    const userObj = objOf(payload.user);
    const user = sOf(userObj?.id);
    const team = sOf(objOf(payload.team)?.id) ?? sOf(userObj?.team_id);
    const container = objOf(payload.container);
    const message = objOf(payload.message);
    const channel = sOf(objOf(payload.channel)?.id) ?? sOf(container?.channel_id);
    const ts = sOf(container?.message_ts) ?? sOf(message?.ts);
    const trigger = sOf(payload.trigger_id);
    const v: EnvelopeVerdict = {
      ...v0, team_id: team, channel, ts, thread_ts: sOf(message?.thread_ts) ?? ts, slack_user: user,
      key: trigger ? `i:${trigger}` : envelopeKey ? `v:${envelopeKey}` : null,
    };
    if (SYNC_INTERACTIVE_TYPES.has(type)) return drop(v, `바로 답을 돌려줘야 하는 상호작용(${type})은 넘기지 않습니다`);
    if (!wantsEvent(bridge.events, type)) return drop(v, `고르지 않은 종류(${type})`);
    if (bot.team_id && team && team !== bot.team_id) return drop(v, "다른 슬랙 워크스페이스의 상호작용");
    if (bridge.places.length && (!channel || !bridge.places.includes(channel))) return drop(v, `고르지 않은 채널(${channel ?? "채널 없음 — 모달 등"})`);
    if (!user) return drop(v, "누른 사람을 알 수 없는 상호작용");
    if (!v.key) return drop(v, "trigger_id · envelope_id 가 없습니다");
    return { ...v, forward: true, explicit: true };
  }
  if (envType === "slash_commands") {
    if (!payload) return drop(verdictBase("slash_commands", null), "본문(payload)이 없습니다");
    const command = sOf(payload.command);
    const user = sOf(payload.user_id);
    const team = sOf(payload.team_id);
    const channel = sOf(payload.channel_id);
    const trigger = sOf(payload.trigger_id);
    const v: EnvelopeVerdict = {
      ...verdictBase("slash_commands", command), team_id: team, channel, slack_user: user,
      key: trigger ? `i:${trigger}` : envelopeKey ? `v:${envelopeKey}` : null,
    };
    if (!wantsEvent(bridge.events, "slash_commands")) return drop(v, "고르지 않은 종류(slash_commands)");
    if (bot.team_id && team && team !== bot.team_id) return drop(v, "다른 슬랙 워크스페이스의 슬래시 명령");
    if (bridge.places.length && (!channel || !bridge.places.includes(channel))) return drop(v, `고르지 않은 채널(${channel ?? "채널 없음"})`);
    if (!user) return drop(v, "명령을 친 사람을 알 수 없습니다");
    if (!v.key) return drop(v, "trigger_id · envelope_id 가 없습니다");
    return { ...v, forward: true, explicit: true };
  }
  return drop(verdictBase("other", envType), `다리가 넘기지 않는 envelope 종류(${envType ?? "?"})`);
}

/** 앱에 넘기기 전에 뺄 칸 — 슬랙의 옛 검증 토큰(token)은 그 슬랙 앱의 공유 비밀이다(남의 HTTP 요청을 이 앱인 척 꾸미는 데 쓰인다). */
function withoutToken(o: Record<string, unknown>): Record<string, unknown> {
  const { token: _t, ...rest } = o;
  return rest;
}

/** 작업을 돌리는 사람 — 어떻게 찾았나(via): identity(구성원 신원) · slack_login(그 사람이 [Slack 연결] 한 계정) · email · run_as(사람이 쓰지 않은 글). */
export interface BridgeActor { slack_user: string | null; member: string; via: "identity" | "slack_login" | "email" | "run_as" }

/**
 * 앱 라우트가 받는 작업 본문(이슈 #1782 «넘기기»). events_api 는 event 를, interactive · slash_commands 는 payload 를 그대로(옛 검증 토큰만 뺀다) 싣는다.
 *  bridge = 이 다리 id(앱이 slack_bridge_call 로 답할 때 그대로 넘긴다) · actor = 작업을 돌리는 사람과 찾은 길.
 */
export function bridgeJobBody(env: SocketEnvelope, v: EnvelopeVerdict, bridgeId: string, actor: BridgeActor, receivedAt: Date): Record<string, unknown> {
  const payload = objOf(env.payload) ?? {};
  const base: Record<string, unknown> = {
    kind: v.kind, bridge: bridgeId, team_id: v.team_id, received_at: receivedAt.toISOString(),
    actor: { slack_user: actor.slack_user, member: actor.member, via: actor.via },
  };
  if (v.kind === "events_api") {
    return { ...base, event_id: sOf(payload.event_id), event_time: typeof payload.event_time === "number" ? payload.event_time : null, event: objOf(payload.event) ?? {} };
  }
  return { ...base, event_id: null, payload: withoutToken(payload) };
}

/** 작업 이름표 — 앱의 작업 목록에서 «슬랙 app_mention» 처럼 보인다. */
export const bridgeJobLabel = (v: EnvelopeVerdict): string => `슬랙 ${v.type ?? v.kind}`;

/** 공통 코어에 넘기는 모양 — 봇 · 워크플로 글은 bot(run_as 로), 사람은 member(구성원으로 찾는다 · 슬랙 다리에는 바깥 사람이 없다 — Slack Connect 는 거른다). */
export function toInbound(v: EnvelopeVerdict): InboundVerdict {
  return {
    forward: v.forward, reason: v.reason, type: v.type ?? v.kind, key: v.key, alt_key: v.alt_key, explicit: v.explicit,
    actor: v.bot_authored ? { kind: "bot", external_id: null, type: "bot" } : { kind: "member", external_id: v.slack_user, type: "user" },
  };
}

// ── 앱이 부르는 슬랙 메서드 검사(낡은 slack_bridge_call — 한 릴리스 동안) ──────────────────────
export interface CallPlan { method: string; args: Record<string, unknown>; json: boolean; channel: string | null; ts: string | null }

/** args 가 가리키는 채널들 — channel · channel_id(files.completeUploadExternal 등) · channels · channel_ids(canvases.access.set 등 — 쉼표 글 또는 목록). 기록에만 쓴다. */
function channelsOfArgs(a: Record<string, unknown>): string[] {
  const out: string[] = [];
  const add = (v: unknown): void => { const s = sOf(typeof v === "string" ? v.trim() : v); if (s && !out.includes(s)) out.push(s); };
  add(a.channel);
  add(a.channel_id);
  for (const list of [a.channels, a.channel_ids]) {
    if (typeof list === "string") for (const c of list.split(",")) add(c);
    else if (Array.isArray(list)) for (const c of list) add(c);
  }
  return out;
}

/**
 * slack_bridge_call 입력 검사(순수) — 메서드 꼴 · 막는 메서드 · args 모양 · 크기. 어느 메서드를 부를 수 있나는 봇 권한(scope)이 정한다 —
 *  코어는 봇 토큰을 거두거나 바꾸는 메서드만 막는다(BRIDGE_CALL_BLOCKED). 어느 채널로 나가나도 가리지 않는다(상민 2026-12-02 — 보내기는 앱 자격과
 *  같은 경계: 봇 권한과 봇이 든 채널). 다리의 places 는 받기 쪽 거르기다.
 */
export function bridgeCallPlan(method: unknown, args: unknown): CallPlan {
  const m = typeof method === "string" ? method.trim() : "";
  if (!SLACK_METHOD_RE.test(m)) throw bad("method 는 슬랙 Web API 메서드 이름입니다(예 chat.postMessage · conversations.history · users.list)");
  if (isBlockedMethod(m)) throw bad(`${m} 은(는) 다리로 부르지 않습니다 — 봇 토큰을 거두거나 바꾸는 메서드입니다(${BRIDGE_CALL_BLOCKED.join(" · ")})`);
  const a = args === undefined || args === null ? {} : objOf(args);
  if (!a) throw bad("args 는 슬랙 메서드에 넘길 객체입니다(예 { channel, text, thread_ts })");
  if ("token" in a) throw bad("args 에 token 을 넣지 않습니다 — 다리가 금고의 봇 토큰을 싣습니다");
  let size = 0;
  try { size = Buffer.byteLength(JSON.stringify(a), "utf8"); } catch { throw bad("args 를 JSON 으로 만들 수 없습니다"); }
  if (size > BRIDGE_CALL_ARGS_MAX) throw bad(`args 가 너무 큽니다(${size}바이트 — ${BRIDGE_CALL_ARGS_MAX}바이트까지)`);
  const ts = sOf(a.ts) ?? sOf(a.thread_ts) ?? sOf(a.timestamp) ?? sOf(a.message_ts);
  return { method: m, args: a, json: JSON_BODY_METHODS.has(m), channel: channelsOfArgs(a)[0] ?? null, ts };
}

/** form 본문 — 객체 · 배열 값은 JSON 글로(슬랙 form 관례 — blocks 등). */
export function formBodyOf(args: Record<string, unknown>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(args)) {
    if (v === undefined || v === null) continue;
    p.set(k, typeof v === "object" ? JSON.stringify(v) : String(v));
  }
  return p.toString();
}

// ── 연결 ──────────────────────────────────────────────────────────────────────────────────
/** 다시 붙기까지 기다릴 시간 — 1초부터 두 배씩 60초까지 + 0~0.5초 흔들기(여러 다리가 한꺼번에 몰리지 않게). */
export function reconnectDelayMs(attempt: number, rand: () => number = Math.random): number {
  const n = Math.max(0, Math.min(6, Math.floor(attempt)));
  return Math.min(60_000, 1000 * 2 ** n) + Math.floor(rand() * 500);
}

/** 슬랙이 준 소켓 주소인가 — wss 이고 slack.com 아래만(apps.connections.open 응답을 그대로 믿지 않는다). */
export function isSlackSocketUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === "wss:" && (u.hostname === "slack.com" || u.hostname.endsWith(".slack.com"));
  } catch { return false; }
}

/** 소켓 주소의 app_id(슬랙 앱) — 한 슬랙 앱에 다리 둘이 붙었는지 가르는 데 쓴다. 없으면 null. */
export function socketAppIdOf(raw: string): string | null {
  try { return new URL(raw).searchParams.get("app_id"); } catch { return null; }
}

// ── #5827 2단계 — 에이전트 경로를 맞출 자리(org/bridge/agent-plan.ts) ──
/** (순수) 슬랙 이벤트 → 에이전트 경로를 맞출 자리. 새 글 · 태그 · DM 이 아니면 null. */
export function slackAgentPlace(env: SocketEnvelope, v: EnvelopeVerdict): import("../agent-plan.js").AgentPlace | null {
  if (v.kind !== "events_api" || !v.channel || !v.ts) return null;
  const ev = ((env.payload as { event?: Record<string, unknown> } | undefined)?.event ?? {}) as Record<string, unknown>;
  //  새 글 — 다리가 새 글로 넘기는 하위 종류 그대로(파일 공유 · «채널에도 보내기» 답글 · /me · 봇 글). 고친 글 · 지운 글 · 반응은 넘기지 않는다.
  const fresh = v.type === "message" && MESSAGE_POST_SUBTYPES.has(v.subtype ?? "") && ev.hidden !== true;
  if (v.type !== "app_mention" && !fresh) return null;
  const threadTs = typeof ev.thread_ts === "string" && ev.thread_ts ? ev.thread_ts : null;
  const text = typeof ev.text === "string" ? ev.text : "";
  const extra = [ev.blocks, ev.attachments].filter((x) => Array.isArray(x) && x.length).map((x) => JSON.stringify(x)).join(" ");
  const on = v.type === "app_mention" ? "mention" : ev.channel_type === "im" && !v.bot_authored ? "dm" : "message";
  const files = (Array.isArray(ev.files) ? ev.files : []).map((f) => (f && typeof f === "object" ? String((f as Record<string, unknown>).name ?? (f as Record<string, unknown>).title ?? "") : ""))
    .filter(Boolean).slice(0, 10);
  //  채널 종류를 이벤트가 말하면(message 이벤트) 비공개인지 여기서 안다. 멘션은 말하지 않아 받는 코드가 conversations.info 로 본다.
  const ct = typeof ev.channel_type === "string" ? ev.channel_type : null;
  return {
    on, channel: v.channel, ts: v.ts, thread_ts: threadTs ?? v.ts, in_thread: !!threadTs && threadTs !== v.ts, text,
    match_text: extra ? `${text} ${extra}` : text, from_bot: v.bot_authored, top_level: !threadTs || threadTs === v.ts,
    sender: v.slack_user ?? (typeof ev.bot_id === "string" ? ev.bot_id : null),
    ...(files.length ? { files } : {}),
    ...(ct ? { private: ct !== "channel" } : {}),
    ...(typeof (env.payload as { is_ext_shared_channel?: unknown } | undefined)?.is_ext_shared_channel === "boolean" ? { external: (env.payload as { is_ext_shared_channel: boolean }).is_ext_shared_channel } : {}),
  };
}

/**
 * (순수) 스레드 앞 글 고르기 — 꼭대기 글 + 최근 keep 개(이 글은 뺀다 · 겹친 ts 는 한 번). 글자 예산은 최신부터 거꾸로 채운다(꼭대기 글은 남긴다).
 *  쓴 사람: 이 다리로 보낸 답(replyOf: ts → 에이전트 key · 이름)은 이 에이전트(self) · 다른 에이전트 · 그 밖의 이 다리 봇 글은 봇 · 신원 표로 맞춘 사람은 구성원 ·
 *  못 맞춘 사람은 바깥 사람 · 사용자 없는 글은 봇.
 */
export function pickThreadLines(msgs: ReadonlyArray<Record<string, unknown>>, o: {
  placeTs: string; threadTs: string; agentKey: string; botUserId: string | null; names: ReadonlyMap<string, string>;
  replyOf: ReadonlyMap<string, { key: string; name: string }>; keep?: number; budget?: number;
}): import("../agent-plan.js").ThreadLine[] {
  const keep = o.keep ?? 30, budget0 = o.budget ?? 12_000;
  const seen = new Set<string>();
  const all = msgs.filter((m) => typeof m.ts === "string" && m.ts !== o.placeTs && !seen.has(m.ts) && (seen.add(m.ts), true));
  const top = all.find((m) => m.ts === o.threadTs);
  const recent = all.filter((m) => m !== top).slice(-keep);
  const lineOf = (m: Record<string, unknown>): import("../agent-plan.js").ThreadLine => {
    const text = String(m.text ?? "").slice(0, 1500);
    const mine = typeof m.ts === "string" ? o.replyOf.get(m.ts) : undefined;
    if (mine) return mine.key === o.agentKey ? { kind: "self", who: mine.name, text } : { kind: "agent", who: mine.name, text };
    if (typeof m.user === "string" && o.botUserId && m.user === o.botUserId) return { kind: "bot", who: "이 다리의 봇", text };
    if (typeof m.user === "string") return o.names.has(m.user) ? { kind: "member", who: o.names.get(m.user)!, text, id: m.user } : { kind: "outside", who: m.user, text, id: m.user };
    return { kind: "bot", who: typeof m.bot_id === "string" ? m.bot_id : "?", text };
  };
  const out: import("../agent-plan.js").ThreadLine[] = [];
  let budget = budget0 - (top ? lineOf(top).text.length : 0);
  for (let k = recent.length - 1; k >= 0; k--) {
    const line = lineOf(recent[k]);
    if ((budget -= line.text.length + 40) < 0) break;
    out.unshift(line);
  }
  return top ? [lineOf(top), ...out] : out;
}

/**
 * 채널 종류 기억(#5827 2단계 · 격리 리뷰 R2 F1) — 받은 이벤트가 말한 채널 종류(channel_type)를 다리 · 채널마다 하루 기억한다. 멘션 이벤트는 종류를 말하지
 *  않아, 같은 채널의 글 이벤트가 알려 준 것을 쓴다(봇 권한에 channels:read 가 없으면 conversations.info 로도 알 수 없다). DM(D…)은 늘 비공개.
 */
export class ChannelTypeMemory {
  private readonly m = new Map<string, { at: number; private: boolean }>();
  constructor(private readonly ttlMs = 24 * 3600_000, private readonly max = 2000) {}
  /** 이벤트 하나에서 — channel 과 channel_type 이 다 있을 때만. */
  remember(bridgeId: string, event: unknown, now: number): void {
    const ev = event && typeof event === "object" ? (event as Record<string, unknown>) : null;
    const ch = ev && typeof ev.channel === "string" ? ev.channel : null;
    const ct = ev && typeof ev.channel_type === "string" ? ev.channel_type : null;
    if (ch && ct) this.set(bridgeId, ch, ct !== "channel", now);
  }
  set(bridgeId: string, channel: string, isPrivate: boolean, now: number): void {
    if (this.m.size >= this.max) this.m.clear();
    this.m.set(`${bridgeId}:${channel}`, { at: now, private: isPrivate });
  }
  /** 아는 종류(비공개면 true) — 모르면 null. DM 채널(D…)은 늘 true. */
  privateOf(bridgeId: string, channel: string, now: number): boolean | null {
    if (channel.startsWith("D")) return true;
    const hit = this.m.get(`${bridgeId}:${channel}`);
    return hit && now - hit.at < this.ttlMs ? hit.private : null;
  }
}
