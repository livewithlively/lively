// 슬랙 다리(#1782) — 순수 판정. 받은 envelope 중 무엇을 앱 작업으로 넘기나 · 작업 본문 · 다리 설정 검사 · 앱이 부르는 슬랙 메서드 검사.
//  저장은 store.ts · 연결은 socket.ts · 흐름(신원 · 작업 시작 · 안내)은 manager.ts · 능력은 capabilities/slack-bridge.ts.
//
// ── 다리가 하는 일과 하지 않는 일(이슈 #1782 «정할 것» 3) ───────────────────────────────────────
//  다리는 받기(소켓 모드) · 넘기기(앱 백그라운드 작업) · 답하기(금고의 봇 토큰으로 슬랙 부르기)만 한다.
//  무엇에 답할지 · 답을 어떻게 꾸밀지 · «확인 중» 표시는 앱이 정한다. 다리 쪽 선택지는 «받는 즉시 반응 달기(react)» 하나뿐이다.
//
// ── 무엇을 받고 무엇을 부르나는 다리가 정하지 않는다(상민 2026-11-23 · 2026-12-01 «보내기랑 거르기까지 해») ──────────────
//  받기: 어떤 종류를 넘길지는 다리의 events 칸(관리자 · 앱 쪽이 고른다)이 정한다 — 코어는 종류 목록을 갖지 않는다(`*` · `<type>` · `message.<subtype>`).
//   코어가 계속 거르는 것은 «앱이 받으면 안 되는 것» 뿐이다: 고른 채널 밖, 이 봇 자신의 글 · 동작(답이 다시 이벤트로 돌아오는 고리), 다른 워크스페이스
//   (Slack Connect) 사람, 고르지 않았으면 봇 · 워크플로 글(돌릴 사람 · run_as 가 없다), 누가 했는지 모르는 이벤트(돌릴 사람이 없다), 바로 답을 돌려줘야 하는 상호작용.
//  보내기: 앱은 봇 권한(슬랙 앱의 scope — 관리자가 정한다) 안의 슬랙 메서드를 다 부른다. 코어가 막는 것은 봇 토큰을 거두거나 바꾸는 메서드뿐이다.
import { HttpError } from "../../http-error.js";
import { jobRouteError } from "../../apps/app-jobs-plan.js";

/** 금고 칸 하나를 가리키는 참조 — 값은 여기 없다(org/credentials/member-secret-store getMemberSecret 이 읽는다). */
export interface TokenRef { owner: string; kind: string; scope_key: string }

/** 다리 한 줄(org_slack_bridge) — status 는 연결을 쥔 게이트웨이가 적는 마지막 상태. */
export interface BridgeRow {
  id: string;
  app_id: string;
  route: string;
  enabled: boolean;
  app_token_ref: TokenRef;
  bot_token_ref: TokenRef;
  events: string[];
  channels: string[];
  bot_messages: boolean;
  /** 넘길 봇 · 워크플로(bot_id B…) — 비면 bot_messages 가 켜졌을 때 모든 봇 글. */
  bot_ids: string[];
  run_as: string | null;
  /** run_as 로 도는 글을 «사람이 낸 질문»으로 본다 — 자동화 표시를 달지 않는다(공용 시트를 쓸 수 있다). bot_ids 를 골랐을 때만 켤 수 있다. */
  run_as_human: boolean;
  react: string | null;
  note: string | null;
  status: BridgeStatus;
  created_at: string | null;
  updated_at: string | null;
  updated_by: string | null;
}

/** 연결 상태 — 사람이 «돌고 있나» 를 보는 칸(org_slack_bridges). 시각은 ISO 글. */
export interface BridgeStatus {
  connected?: boolean;
  state?: string;              // connecting · connected · waiting(다시 붙기 전) · stopped · error
  since?: string | null;       // 지금 상태가 된 시각
  last_event_at?: string | null;
  received?: number;           // 받은 envelope(소켓)
  forwarded?: number;          // 작업을 시작한 수
  filtered?: number;           // 거른 수(고른 종류 · 채널 밖 · 봇 글 · 사람 매핑 없음 …)
  duplicates?: number;         // 같은 이벤트를 다시 받아 건너뛴 수
  failed?: number;             // 넘기려다 실패한 수(작업 상한 · 서버 없음 …)
  last_filtered?: string | null;
  last_error?: string | null;
  last_error_at?: string | null;
  slack?: { team_id?: string | null; team?: string | null; bot_user_id?: string | null; bot_id?: string | null; app_id?: string | null };
  holder?: string | null;      // 연결을 쥔 게이트웨이(호스트 · 프로세스)
  updated_at?: string | null;
}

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
export const BRIDGE_EVENTS_MAX = 50;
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

export const BRIDGE_ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const SLACK_CHANNEL_RE = /^[CGD][A-Z0-9]{2,30}$/;
export const SLACK_BOT_ID_RE = /^B[A-Z0-9]{2,30}$/;
export const BRIDGE_BOT_IDS_MAX = 20;
const MEMBER_ID_RE = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
const EMOJI_RE = /^[a-z0-9_+'-]{1,64}$/;
const KIND_RE = /^[a-z0-9_]{1,40}$/;              // member-secret-rules.KIND_RE 와 같은 꼴
const SCOPE_RE = /^[A-Za-z0-9._:-]{0,120}$/;      // member-secret-rules.SCOPE_RE 와 같은 꼴
export const BRIDGE_CHANNELS_MAX = 100;
export const BRIDGE_NOTE_MAX = 500;
/** 앱이 넘기는 args 의 JSON 크기 상한 — 블록 키트 메시지 · 모달 한 장이 넉넉히 들어가는 크기. */
export const BRIDGE_CALL_ARGS_MAX = 100 * 1024;

/** 앱 수준 토큰(소켓 모드 연결 — connections:write)인가. */
export const isAppLevelToken = (t: string): boolean => /^xapp-/.test(t);
/** 봇 토큰인가(connectors/slack.ts isSlackBotToken 과 같은 꼴 — 토큰 회전을 켠 앱의 xoxe.xoxb- 도 받는다). */
export const isBotToken = (t: string): boolean => /^(xoxb-|xoxe\.xoxb-)/.test(t);

// ── 다리 설정 검사(관리자 입력) ─────────────────────────────────────────────────────────────
/** 다리 설정의 저장 모양(검사를 통과한 것). 생략한 칸은 기존 값 · 기본값으로 채운 뒤다. */
export interface BridgeInput {
  id: string; app_id: string; route: string; enabled: boolean;
  app_token_ref: TokenRef; bot_token_ref: TokenRef;
  events: string[]; channels: string[]; bot_messages: boolean; bot_ids: string[];
  run_as: string | null; run_as_human: boolean; react: string | null; note: string | null;
}

const bad = (msg: string): HttpError => new HttpError(400, msg);
const strOf = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/**
 * 금고 참조 — { owner?, kind, scope_key? } 또는 "kind" · "kind:scope_key" 글. owner 는 조직 금고(gateway, 기본) 또는 다리를 고치는 관리자 본인의 칸(member:<본인>)만 —
 *  남의 개인 금고를 조직 다리에 걸면 그 사람이 모르는 사이에 그 사람의 토큰으로 슬랙을 부르게 된다.
 */
export function parseTokenRef(raw: unknown, field: string, actor: string): TokenRef {
  let owner = "gateway", kind = "", scope = "";
  if (typeof raw === "string") {
    const s = raw.trim();
    const i = s.indexOf(":");
    kind = (i < 0 ? s : s.slice(0, i)).trim().toLowerCase();
    scope = i < 0 ? "" : s.slice(i + 1).trim();
  } else if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const o = raw as Record<string, unknown>;
    owner = strOf(o.owner) || "gateway";
    kind = strOf(o.kind).toLowerCase();
    scope = strOf(o.scope_key);
  } else {
    throw bad(`${field} 는 금고 칸 참조입니다 — { kind, scope_key?, owner? } 또는 "kind:scope_key"(조직 금고 · org_credential_set 으로 넣은 칸)`);
  }
  if (!KIND_RE.test(kind)) throw bad(`${field}.kind 는 금고 칸의 종류(소문자 · 숫자 · _ 1~40자)입니다`);
  if (!SCOPE_RE.test(scope)) throw bad(`${field}.scope_key 형식이 아닙니다(영문 · 숫자 · . _ : - 120자까지)`);
  if (owner !== "gateway" && owner !== `member:${actor}`) {
    throw bad(`${field}.owner 는 조직 금고(gateway) 또는 다리를 고치는 본인의 칸(member:${actor})만 가리킬 수 있습니다 — 남의 개인 금고는 그 사람 모르게 쓰이게 됩니다`);
  }
  return { owner, kind, scope_key: scope };
}

/** 라우트 — "POST /api/slack/event" 처럼 메서드를 앞에 붙여도 받는다(작업은 늘 POST 다). 경로 규칙은 앱 작업과 같다(jobRouteError). */
export function normalizeRoute(raw: unknown): string {
  let s = strOf(raw);
  const m = /^([A-Za-z]+)\s+(\/.*)$/.exec(s);
  if (m) {
    if (m[1]!.toUpperCase() !== "POST") throw bad("route 는 POST 로만 부릅니다(앱 백그라운드 작업) — 메서드를 빼거나 POST 로 적으세요");
    s = m[2]!.trim();
  }
  const err = jobRouteError(s);
  if (err) throw bad(err);
  return s;
}

function listOf(raw: unknown, field: string): string[] | undefined {
  if (raw === undefined) return undefined;
  if (raw === null || raw === "") return [];
  const arr = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/[\s,]+/) : null;
  if (!arr) throw bad(`${field} 는 목록(배열 또는 쉼표로 나눈 글)입니다`);
  const out: string[] = [];
  for (const v of arr) {
    if (typeof v !== "string") throw bad(`${field} 의 항목은 글이어야 합니다`);
    const s = v.trim();
    if (s && !out.includes(s)) out.push(s);
  }
  return out;
}

/**
 * 관리자 입력 → 저장 모양. 생략한 칸은 기존 줄(prev)의 값, 없으면 기본값. 어긋나면 400(HttpError).
 *  앱 · 구성원 · 금고 칸이 정말 있는지는 부르는 쪽(능력)이 DB 로 본다 — 여기는 모양만.
 */
export function normalizeBridgeInput(input: Record<string, unknown>, prev: BridgeRow | null, actor: string): BridgeInput {
  const id = strOf(input.id).toLowerCase();
  if (!BRIDGE_ID_RE.test(id)) throw bad("id 는 소문자 · 숫자 · - 1~40자입니다(소문자 · 숫자로 시작 — 예 policy-ops)");
  const appId = input.app_id === undefined ? prev?.app_id ?? "" : strOf(input.app_id);
  if (!appId) throw bad("app_id(이 다리가 넘길 앱)가 필요합니다");
  if (!/^[a-z0-9][a-z0-9-]{1,31}$/.test(appId)) throw bad("app_id 형식이 아닙니다(앱 id — 소문자 · 숫자 · -)");
  const route = input.route === undefined ? (prev?.route ?? "") : normalizeRoute(input.route);
  if (!route) throw bad("route(슬랙 이벤트를 받을 앱 서버 라우트 — 예 /api/slack/event)가 필요합니다");
  const appRef = input.app_token === undefined ? prev?.app_token_ref : parseTokenRef(input.app_token, "app_token", actor);
  if (!appRef) throw bad("app_token(앱 수준 토큰 xapp- 이 든 금고 칸 — 소켓 모드 연결용)이 필요합니다");
  const botRef = input.bot_token === undefined ? prev?.bot_token_ref : parseTokenRef(input.bot_token, "bot_token", actor);
  if (!botRef) throw bad("bot_token(봇 토큰 xoxb- 이 든 금고 칸 — 답하기용)이 필요합니다");
  //  이어 쓴 참조(생략한 고치기)가 다른 관리자의 개인 칸이면 다리의 앱(app_id)은 바꾸지 못한다 — 바꾸면 그 사람의 토큰을 내가 고른 앱의 서버가 쓴다.
  //   끄기 · 채널 · 메모 같은 고치기는 된다(새로 적은 참조는 parseTokenRef 가 이미 본다).
  if (prev && appId !== prev.app_id) {
    for (const [ref, field] of [[appRef, "app_token"], [botRef, "bot_token"]] as const) {
      if (ref.owner !== "gateway" && ref.owner !== `member:${actor}`) {
        throw bad(`이 다리의 ${field} 는 다른 사람의 개인 금고 칸(${ref.owner})을 가리킵니다 — app_id 를 바꾸려면 ${field} 를 조직 금고나 본인 칸으로 다시 적으세요`);
      }
    }
  }
  if (appRef.owner === botRef.owner && appRef.kind === botRef.kind && appRef.scope_key === botRef.scope_key) {
    throw bad("app_token 과 bot_token 이 같은 금고 칸을 가리킵니다 — 앱 수준 토큰(xapp-)과 봇 토큰(xoxb-)은 다른 칸에 넣습니다");
  }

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

  const channels = listOf(input.channels, "channels") ?? prev?.channels ?? [];
  if (channels.length > BRIDGE_CHANNELS_MAX) throw bad(`channels 는 ${BRIDGE_CHANNELS_MAX}개까지입니다`);
  const badCh = channels.filter((c) => !SLACK_CHANNEL_RE.test(c));
  if (badCh.length) throw bad(`channels 는 슬랙 채널 id(C… · G… · D…)입니다 — 이름(#채널)이 아니라 id 를 적으세요: ${badCh.slice(0, 5).join(", ")}`);

  const botIds = listOf(input.bot_ids, "bot_ids") ?? prev?.bot_ids ?? [];
  if (botIds.length > BRIDGE_BOT_IDS_MAX) throw bad(`bot_ids 는 ${BRIDGE_BOT_IDS_MAX}개까지입니다`);
  const badBot = botIds.filter((b) => !SLACK_BOT_ID_RE.test(b));
  if (badBot.length) throw bad(`bot_ids 는 슬랙 봇 id(B…)입니다 — 봇 이름이 아니라 메시지의 bot_id 를 적으세요: ${badBot.slice(0, 5).join(", ")}`);

  let runAs: string | null = prev?.run_as ?? null;
  if (input.run_as !== undefined) {
    const r = input.run_as === null ? "" : strOf(input.run_as).toLowerCase();
    if (r && !MEMBER_ID_RE.test(r)) throw bad("run_as 는 구성원 id 입니다");
    runAs = r || null;
  }
  let react: string | null = prev?.react ?? null;
  if (input.react !== undefined) {
    const r = input.react === null ? "" : strOf(input.react).replace(/^:|:$/g, "");
    if (r && !EMOJI_RE.test(r)) throw bad("react 는 슬랙 이모지 이름입니다(예 eyes — 콜론 없이)");
    react = r || null;
  }
  let note: string | null = prev?.note ?? null;
  if (input.note !== undefined) {
    const n = input.note === null ? "" : String(input.note).trim();
    if (n.length > BRIDGE_NOTE_MAX) throw bad(`note 는 ${BRIDGE_NOTE_MAX}자까지입니다`);
    note = n || null;
  }
  const enabled = input.enabled === undefined ? (prev?.enabled ?? true) : input.enabled === true || input.enabled === "true";
  const botMessages = input.bot_messages === undefined ? (prev?.bot_messages ?? false) : input.bot_messages === true || input.bot_messages === "true";
  //  run_as 작업을 사람의 질문으로 보기 — 사람이 양식을 내고 답을 기다리는 워크플로만 고를 때 켠다. 넘길 봇을 고르지 않으면(채널의 모든 봇 글)
  //   알림 · 연동 봇의 글까지 사람의 질문으로 보게 되므로 bot_ids 가 있어야 한다.
  const runAsHuman = input.run_as_human === undefined ? (prev?.run_as_human ?? false) : input.run_as_human === true || input.run_as_human === "true";
  if (runAsHuman && !botIds.length) {
    throw bad("run_as_human 을 켜려면 bot_ids 로 넘길 워크플로를 고르세요 — 고르지 않으면 채널의 모든 봇 글(알림 · 연동 봇 포함)을 사람의 질문으로 보게 됩니다");
  }
  return { id, app_id: appId, route, enabled, app_token_ref: appRef, bot_token_ref: botRef, events, channels, bot_messages: botMessages, bot_ids: botIds, run_as: runAs, run_as_human: runAsHuman, react, note };
}

/** 같은 금고 칸인가 — 한 슬랙 앱(앱 수준 토큰)에 다리 둘이 붙으면 슬랙이 이벤트를 둘 중 한 연결에만 줘 서로 반씩 잃는다. */
export const sameRef = (a: TokenRef, b: TokenRef): boolean => a.owner === b.owner && a.kind === b.kind && a.scope_key === b.scope_key;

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
 *  bridge 는 거르기 칸만 본다(events · channels · bot_messages · bot_ids). 신원(구성원 매핑) · 동의는 여기서 보지 않는다 — DB 가 필요하다(manager.ts).
 */
export function envelopeVerdict(env: SocketEnvelope, bridge: Pick<BridgeRow, "events" | "channels" | "bot_messages"> & { bot_ids?: string[] }, bot: BotIdentity): EnvelopeVerdict {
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
    //  봇 · 워크플로가 한 일 — 종류를 가리지 않는다(워크플로가 봇을 태그한 app_mention 도 bot_id 를 싣는다). 돌릴 사람이 없어 bot_messages · bot_ids · run_as 를 따른다.
    const botAuthored = st === "bot_message" || !!actor.botId;
    if (botAuthored && !bridge.bot_messages) return drop({ ...v, bot_authored: true }, "봇 · 워크플로가 쓴 글(bot_messages 꺼짐)");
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
    if (bridge.channels.length && (!channel || !bridge.channels.includes(channel))) return drop(w, `고르지 않은 채널(${channel ?? "채널 없음"})`);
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
    if (bridge.channels.length && (!channel || !bridge.channels.includes(channel))) return drop(v, `고르지 않은 채널(${channel ?? "채널 없음 — 모달 등"})`);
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
    if (bridge.channels.length && (!channel || !bridge.channels.includes(channel))) return drop(v, `고르지 않은 채널(${channel ?? "채널 없음"})`);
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

// ── 앱이 부르는 슬랙 메서드 검사 ────────────────────────────────────────────────────────────
export interface CallPlan { method: string; args: Record<string, unknown>; json: boolean; channel: string | null; ts: string | null }

/** DM 으로 가는 대상인가 — DM 채널(D…) 또는 사람 id(U… · W… — chat.postMessage 는 그 사람과 봇의 DM 으로 보낸다). */
const isDmTarget = (c: string): boolean => /^D[A-Z0-9]{2,30}$/.test(c) || /^[UW][A-Z0-9]{2,30}$/.test(c);

/** args 가 가리키는 채널들 — channel · channel_id(files.completeUploadExternal 등) · channels · channel_ids(canvases.access.set 등 — 쉼표 글 또는 목록). */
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
 * slack_bridge_call 입력 검사(순수) — 메서드 꼴 · 막는 메서드 · args 모양 · 크기 · 채널. 어느 메서드를 부를 수 있나는 봇 권한(scope)이 정한다 —
 *  코어는 봇 토큰을 거두거나 바꾸는 메서드만 막는다(BRIDGE_CALL_BLOCKED). 다리에 채널을 골라 두었으면 채널을 가리키는 칸(channel · channel_id · channels)은
 *  그 채널(또는 DM)만 — 다리 설정이 앱이 움직이는 자리를 정한다(앱 코드가 다른 채널에 글을 뿌리지 못하게). 채널 칸이 없는 메서드(users.list 등)는 통과한다.
 */
export function bridgeCallPlan(method: unknown, args: unknown, bridge: Pick<BridgeRow, "channels">): CallPlan {
  const m = typeof method === "string" ? method.trim() : "";
  if (!SLACK_METHOD_RE.test(m)) throw bad("method 는 슬랙 Web API 메서드 이름입니다(예 chat.postMessage · conversations.history · users.list)");
  if (isBlockedMethod(m)) throw bad(`${m} 은(는) 다리로 부르지 않습니다 — 봇 토큰을 거두거나 바꾸는 메서드입니다(${BRIDGE_CALL_BLOCKED.join(" · ")})`);
  const a = args === undefined || args === null ? {} : objOf(args);
  if (!a) throw bad("args 는 슬랙 메서드에 넘길 객체입니다(예 { channel, text, thread_ts })");
  if ("token" in a) throw bad("args 에 token 을 넣지 않습니다 — 다리가 금고의 봇 토큰을 싣습니다");
  let size = 0;
  try { size = Buffer.byteLength(JSON.stringify(a), "utf8"); } catch { throw bad("args 를 JSON 으로 만들 수 없습니다"); }
  if (size > BRIDGE_CALL_ARGS_MAX) throw bad(`args 가 너무 큽니다(${size}바이트 — ${BRIDGE_CALL_ARGS_MAX}바이트까지)`);
  const targets = channelsOfArgs(a);
  if (bridge.channels.length) {
    const outside = targets.filter((c) => !bridge.channels.includes(c) && !isDmTarget(c));
    if (outside.length) {
      throw new HttpError(403, `이 다리는 고른 채널(${bridge.channels.join(", ")})과 DM 에서만 부를 수 있습니다 — ${outside.join(", ")} 은(는) 다리 설정(channels) 밖입니다`);
    }
  }
  const ts = sOf(a.ts) ?? sOf(a.thread_ts) ?? sOf(a.timestamp) ?? sOf(a.message_ts);
  return { method: m, args: a, json: JSON_BODY_METHODS.has(m), channel: targets[0] ?? null, ts };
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

/** 오류 글 — 상태 칸에 남길 짧은 글(토큰 모양은 가린다 · 300자). */
export function shortError(e: unknown): string {
  const s = String((e as { message?: unknown })?.message ?? e ?? "오류");
  return s.replace(/x(?:app|oxb|oxp|oxe)[-.][A-Za-z0-9.-]+/g, "[토큰]").slice(0, 300);
}
