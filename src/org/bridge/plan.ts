// 다리(공통) — 순수 판정. 다리 한 줄의 모양 · 상태 · 금고 참조 · 라우트 · 관리자 입력의 공통 칸.
//  받는 코드: 슬랙 소켓 모드(slack/) · 웹훅(webhook/). 공통 받기 코어는 core.ts · 행은 store.ts · 맞추기는 manager.ts · 입력 나누기는 input.ts ·
//  능력은 capabilities/bridge.ts.
//
// ── 왜 하나로(상민 2026-12-02 «슬랙전용다리 없애고 공통으로 통합 · 보내기는 다 http · 받기만 통신 방식별») ──────────────────
//  다리가 하는 일은 «믿을 수 있는 신원 중계» 다 — 받은 이벤트가 진짜 그 서비스에서 왔나(소켓은 직접 받고 · 웹훅은 검증 비밀로 본다), 누가 한 일인가
//   (구성원 신원 표 · run_as), 그 사람이 이 앱에 동의했나, 그리고 그 사람 이름으로 앱 작업을 시작한다. 그 뒤(무엇에 답할지 · 어떻게 답할지)는 앱 몫이다.
//  그래서 층을 나눈다:
//   · 다리 한 줄 — 연결마다 한 줄(받는 방식 · 금고 칸 · 넘길 앱과 라우트 · 거르기 · run_as).
//   · 받기 공통 코어(core.ts) — 한 번만 넘기기 · 실행자 정하기 · 동의 관문 · 작업 시작 · 상태. 서비스를 모른다.
//   · 받는 코드 — 통신 방식마다 하나. 슬랙 소켓 모드(슬랙의 프로토콜이라 이벤트 모양도 그 코드에 든다) · 웹훅(HTTP POST — 검증 방식과
//     이벤트 모양을 데이터로 받는다 · 서비스마다 코드를 더하지 않는다).
//   · 보내기 — 앱 자격(app_credential_call) 하나. 슬랙 다리의 slack_bridge_call 은 한 릴리스 동안 같은 바깥 호출 위의 얇은 층으로만 남는다.
//  ⚠ 표는 예전 이름(org_slack_bridge)을 그대로 쓴다 — 매니지드 롤은 새 게이트웨이가 옛 스키마로 몇 분 돌고 셀프호스트는 옛 컨테이너가 새 스키마로
//   몇 초 돈다. 표 이름을 바꾸면 그 사이 슬랙 연결이 끊긴다. 칸(transport · config)을 더해 넓혔다(store.ts).
import { HttpError } from "../../http-error.js";
import { jobRouteError } from "../../apps/app-jobs-plan.js";
import type { ConversationSettings } from "../../messenger/decide.js";

/**
 * 받는 방식 — slack_socket(슬랙 소켓 모드 — 우리가 슬랙에 붙는다) · slack_http(슬랙이 HTTP 로 보낸다 — 여러 회사가 설치하는 앱은 이 길이다 #6668) ·
 *  webhook(그 밖의 서비스가 HTTP 로 보낸다). HTTP 두 가지는 공개 입구 /hooks/bridge/<id> 를 함께 쓴다. 슬랙 둘은 받는 길만 다르고 그 뒤는 같다.
 */
export const BRIDGE_TRANSPORTS = ["slack_socket", "slack_http", "webhook"] as const;
export type BridgeTransport = (typeof BRIDGE_TRANSPORTS)[number];
export const isSlackTransport = (t: BridgeTransport): boolean => t === "slack_socket" || t === "slack_http";
export const isBridgeTransport = (v: unknown): v is BridgeTransport => typeof v === "string" && (BRIDGE_TRANSPORTS as readonly string[]).includes(v);

/** 작업 행의 source — 앱은 x-lively-job-source 로 «어디서 온 작업» 을 가른다(apps/app-jobs.ts 가 다시 내보낸다). 슬랙 다리의 값은 예전 그대로다. */
export const SLACK_BRIDGE_JOB_SOURCE = "slack-bridge";
export const WEBHOOK_BRIDGE_JOB_SOURCE = "webhook-bridge";

/** 금고 칸 하나를 가리키는 참조 — 값은 여기 없다(org/credentials/member-secret-store getMemberSecret 이 읽는다). */
export interface TokenRef { owner: string; kind: string; scope_key: string }

/** 웹훅 검증 — 보낸 쪽이 검증 비밀을 아는지 본다(webhook/plan.ts verifyWebhook). */
export interface WebhookVerify {
  /** token_query: 주소의 쿼리 값 = 비밀 · token_header: 머리 값 = prefix + 비밀 · hmac_sha256: 머리 값 = prefix + HMAC(비밀, 서명할 글) */
  kind: "token_query" | "token_header" | "hmac_sha256";
  /** 쿼리 이름(token_query) 또는 머리 이름(소문자) */
  name: string;
  prefix: string;
  /** hmac 서명의 글 꼴 */
  encoding: "hex" | "base64";
  /** hmac — 템플릿에 {timestamp} 가 있으면 그 값을 읽는 머리(소문자) */
  timestamp_header: string | null;
  /** hmac — 서명할 글. {body} = 받은 본문 그대로 · {timestamp} = timestamp_header 의 값 */
  template: string;
  /** hmac + {timestamp} — 지금과 그 시각의 차이 상한(초) */
  tolerance_s: number;
  secret_ref: TokenRef;
}
/** 웹훅 이벤트 모양 — 본문(또는 머리)의 어느 칸이 무엇인가. 경로는 "a.b.0.c" 또는 "header:<이름>"(webhook/plan.ts readPath). */
export interface WebhookShape {
  /** 구성원 신원 표의 system(예 channeltalk · github) — member 로 가른 사람을 person_identity(system, actor 값)로 찾는다 */
  system: string | null;
  /** 이벤트 종류 — events 칸이 고른다. 없으면 "webhook" */
  type: string | null;
  /** 같은 이벤트 열쇠 — 없거나 비면 본문 sha256 */
  key: string | null;
  /** 한 사람(또는 봇)의 id */
  actor: string | null;
  /** 그 사람의 종류(예 manager · user · bot) — member_types · bot_types 로 가른다 */
  actor_type: string | null;
  /** 구성원으로 찾을 종류(["*"] 면 봇이 아닌 모두). 목록 밖은 바깥 사람(external — run_as 로 돈다) */
  member_types: string[];
  /** 봇 · 자동화로 볼 종류 — bot_events · bot_ids 를 따른다 */
  bot_types: string[];
  /** 자리(채팅방 · 저장소 …) — places 칸이 고른다 */
  place: string | null;
  /** 늘 거를 actor id — 앱이 답할 때 쓰는 봇 · 계정(답이 다시 이벤트로 돌아오는 고리를 끊는다) */
  ignore_actors: string[];
}
export interface WebhookConfig { verify: WebhookVerify; shape: WebhookShape }

/**
 * slack_http — 설치된 슬랙 앱. mode: direct(슬랙이 이 게이트웨이로 곧장 보낸다 — 서명 비밀 칸으로 확인) · relay(라이블리의 슬랙 앱 — 계정 서버가 슬랙 서명을
 *  확인하고 넘긴다 · slack/http-plan.ts). 봇 id 는 저장할 때 슬랙에 물어 적는다(받자마자 봇 자신의 글을 거르려고).
 */
export interface SlackAppConfig { mode: "direct" | "relay"; app_id: string | null; team_id: string | null; bot_user_id: string | null; bot_id: string | null; signing_secret_ref: TokenRef | null }

/** 다리 한 줄 — status 는 받는 프로세스가 적는 마지막 상태. */
export interface BridgeRow {
  id: string;
  transport: BridgeTransport;
  app_id: string;
  route: string;
  enabled: boolean;
  /** slack_socket — 앱 수준 토큰(xapp-) 칸. 나머지는 null */
  app_token_ref: TokenRef | null;
  /** 슬랙 — 봇 토큰(xoxb-) 칸. webhook 은 null */
  bot_token_ref: TokenRef | null;
  /** webhook — 검증 · 모양. 슬랙은 null */
  webhook: WebhookConfig | null;
  /** slack_http — 설치된 슬랙 앱. 나머지는 null */
  slack_app: SlackAppConfig | null;
  /** 슬랙 — 대화 방식(#6668 messenger/): 봇을 부른 글 · DM 을 에이전트와의 대화로 잇는다. 꺼져 있으면(기본) 종전대로 경로 · 앱으로 넘긴다 */
  conversation: ConversationSettings;
  /** 넘길 종류(받는 방식마다 꼴이 다르다 — slack/plan · webhook/plan) */
  events: string[];
  /** 넘길 자리(슬랙 채널 id · 웹훅 shape.place 값). 비면 모두 */
  places: string[];
  /** 봇 · 자동화가 한 이벤트도 넘기나 — 그 이벤트는 run_as 로 돈다 */
  bot_events: boolean;
  /** 넘길 봇(슬랙 bot_id · 웹훅 actor id) — 비면 bot_events 가 켜졌을 때 모든 봇 */
  bot_ids: string[];
  run_as: string | null;
  /** run_as 로 도는 이벤트를 «사람이 낸 질문»으로 본다 — 자동화 표시를 달지 않는다(슬랙 · bot_ids 를 골랐을 때만) */
  run_as_human: boolean;
  /** #5827 2단계 — 에이전트만 받는다: 에이전트 경로에 맞지 않는 글은 앱 대상으로 넘기지 않고 거른다(슬랙만) */
  agent_only: boolean;
  /** 슬랙 — 넘긴 글에 다는 받음 표시(이모지) */
  react: string | null;
  note: string | null;
  status: BridgeStatus;
  created_at: string | null;
  updated_at: string | null;
  updated_by: string | null;
}

/** 상태 — 사람이 «돌고 있나» 를 보는 칸(org_bridges). 시각은 ISO 글. */
export interface BridgeStatus {
  connected?: boolean;
  state?: string;              // connecting · connected · waiting(다시 붙기 전) · listening(웹훅) · stopped · error
  since?: string | null;
  last_event_at?: string | null;
  received?: number;           // 받은 것(소켓 envelope · 검증을 통과한 웹훅 요청)
  forwarded?: number;          // 작업을 시작한 수
  filtered?: number;           // 거른 수
  duplicates?: number;         // 같은 이벤트를 다시 받아 건너뛴 수
  failed?: number;             // 넘기려다 실패한 수
  rejected?: number;           // 웹훅 — 검증을 통과하지 못한 요청
  last_filtered?: string | null;
  last_rejected?: string | null;
  last_error?: string | null;
  last_error_at?: string | null;
  slack?: { team_id?: string | null; team?: string | null; bot_user_id?: string | null; bot_id?: string | null; app_id?: string | null };
  holder?: string | null;      // 받는 게이트웨이(호스트 · 프로세스)
  updated_at?: string | null;
}

/** 관리자 입력의 저장 모양(검사를 통과한 것). 생략한 칸은 기존 값 · 기본값으로 채운 뒤다. */
export interface BridgeInput {
  id: string; transport: BridgeTransport; app_id: string; route: string; enabled: boolean;
  app_token_ref: TokenRef | null; bot_token_ref: TokenRef | null; webhook: WebhookConfig | null; slack_app: SlackAppConfig | null; conversation: ConversationSettings;
  events: string[]; places: string[]; bot_events: boolean; bot_ids: string[];
  run_as: string | null; run_as_human: boolean; agent_only: boolean; react: string | null; note: string | null;
}

// ── 받은 것 하나(받는 코드 → 공통 코어) ──────────────────────────────────────────────────────
/**
 * 누가 한 일인가 — member: 구성원으로 찾을 사람(못 찾으면 넘기지 않는다) · bot: 봇 · 자동화(run_as 로) · external: 구성원이 아닌 바깥 사람
 *  (채널톡 고객 등 — run_as 로). external_id 는 그 서비스의 id(슬랙 U… · 웹훅 shape.actor 값).
 */
export interface InboundActor { kind: "member" | "bot" | "external"; external_id: string | null; type: string | null }
/** 받는 코드의 거르기 결과 — 넘기면 공통 코어가 열쇠 → 실행자 → 관문 → 작업 순서로 처리한다. */
export interface InboundVerdict {
  forward: boolean;
  /** 거른 까닭(forward=false) — 상태의 last_filtered 로 보인다 */
  reason: string | null;
  /** 이벤트 종류(이름표 · 기록) */
  type: string | null;
  /** 한 번만 넘기는 열쇠 */
  key: string | null;
  /** 같은 일을 다른 이벤트로도 보내는 서비스의 둘째 열쇠(슬랙 — 봇을 태그한 글) */
  alt_key: string | null;
  actor: InboundActor;
  /** 사람이 봇을 직접 부른 것 — 신원 · 동의가 없을 때 그 사람에게 안내를 남길 자리가 있다(슬랙) */
  explicit: boolean;
}

// ── 고를 수 있는 것 · 상한 ──────────────────────────────────────────────────────────────────
export const BRIDGE_ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const MEMBER_ID_RE = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
const APP_ID_RE = /^[a-z0-9][a-z0-9-]{1,31}$/;
const KIND_RE = /^[a-z0-9_]{1,40}$/;              // member-secret-rules.KIND_RE 와 같은 꼴
const SCOPE_RE = /^[A-Za-z0-9._:-]{0,120}$/;      // member-secret-rules.SCOPE_RE 와 같은 꼴
export const BRIDGE_EVENTS_MAX = 50;
export const BRIDGE_PLACES_MAX = 100;
export const BRIDGE_BOT_IDS_MAX = 20;
export const BRIDGE_NOTE_MAX = 500;

export const bad = (msg: string): HttpError => new HttpError(400, msg);
export const strOf = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
export const boolOf = (v: unknown, prev: boolean): boolean => (v === undefined ? prev : v === true || v === "true");

/**
 * 금고 참조 — { owner?, kind, scope_key? } 또는 "kind" · "kind:scope_key" 글. owner 는 조직 금고(gateway, 기본) 또는 다리를 고치는 관리자 본인의 칸(member:<본인>)만 —
 *  남의 개인 금고를 조직 다리에 걸면 그 사람이 모르는 사이에 그 사람의 토큰 · 비밀이 쓰인다.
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

/** 같은 금고 칸인가. */
export const sameRef = (a: TokenRef, b: TokenRef): boolean => a.owner === b.owner && a.kind === b.kind && a.scope_key === b.scope_key;
/** 사람이 읽는 칸 이름 — "kind:scope" (개인 칸이면 앞에 owner). */
export const refLabel = (r: TokenRef): string => `${r.owner === "gateway" ? "" : r.owner + " · "}${r.kind}${r.scope_key ? ":" + r.scope_key : ""}`;
/** 이어 쓴 참조(고치기에서 생략한 칸)가 다른 사람의 개인 칸인가 — 그러면 다리의 앱을 바꾸지 못한다(그 사람의 비밀을 내가 고른 앱이 쓰게 된다). */
export const foreignPersonalRef = (r: TokenRef | null | undefined, actor: string): boolean => !!r && r.owner !== "gateway" && r.owner !== `member:${actor}`;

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

/** 목록 칸 — 배열 또는 쉼표 · 빈칸으로 나눈 글. 같은 값은 한 번만. undefined 면 undefined(«고치지 않음»), null · "" 이면 빈 목록. */
export function listOf(raw: unknown, field: string): string[] | undefined {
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

/** 공통 칸 — 받는 방식과 무관한 것. 받는 방식마다의 칸(이벤트 꼴 · 자리 꼴 · 금고 칸 · 검증 · 모양)은 slack/plan · webhook/plan 이 본다. */
export interface CommonInput {
  id: string; transport: BridgeTransport; app_id: string; route: string; enabled: boolean;
  bot_events: boolean; run_as: string | null; note: string | null;
}

/**
 * 공통 칸 검사 — transport 는 만들 때 필수이고 바꾸지 못한다(받는 방식이 다르면 칸 · 검증 · 연결이 다 다르다 — 새 다리를 만든다).
 *  앱 · 구성원 · 금고 칸이 정말 있는지는 부르는 쪽(능력)이 DB 로 본다 — 여기는 모양만.
 */
export function normalizeCommon(input: Record<string, unknown>, prev: BridgeRow | null): CommonInput {
  const id = strOf(input.id).toLowerCase();
  if (!BRIDGE_ID_RE.test(id)) throw bad("id 는 소문자 · 숫자 · - 1~40자입니다(소문자 · 숫자로 시작 — 예 policy-ops)");
  let transport: BridgeTransport;
  if (input.transport === undefined || input.transport === null || input.transport === "") {
    if (!prev) throw bad(`transport(받는 방식 — ${BRIDGE_TRANSPORTS.join(" · ")})가 필요합니다`);
    transport = prev.transport;
  } else {
    if (!isBridgeTransport(input.transport)) throw bad(`transport 는 ${BRIDGE_TRANSPORTS.join(" · ")} 중 하나입니다`);
    if (prev && prev.transport !== input.transport) {
      throw bad(`다리 '${id}' 는 ${prev.transport} 다리입니다 — 받는 방식은 바꾸지 못합니다(지우고 새로 만드세요)`);
    }
    transport = input.transport;
  }
  //  #6584 — 에이전트만 받는 슬랙 다리(agent_only)는 넘길 앱이 없다: 에이전트 경로에 맞지 않는 글은 거르므로(core.forwardClaimed) app_id · route 를 쓰는 길에 닿지 않는다.
  //   그래서 그 다리만 둘을 비워도 받는다(DB 칸에는 빈 글). agent_only 를 끄는 저장은 여기서 다시 둘을 요구한다 — 앱 없이 앱으로 넘기는 다리가 생기지 않게.
  const agentOnly = isSlackTransport(transport) && boolOf(input.agent_only, prev?.agent_only ?? false);
  const appId = input.app_id === undefined || input.app_id === null ? prev?.app_id ?? "" : strOf(input.app_id);
  if (!appId && !agentOnly) {
    throw bad(prev?.agent_only
      ? "app_id(이 다리가 넘길 앱)가 필요합니다 — 에이전트만 받기(agent_only)를 끄려면 넘길 앱과 route 를 함께 적으세요"
      : "app_id(이 다리가 넘길 앱)가 필요합니다");
  }
  if (appId && !APP_ID_RE.test(appId)) throw bad("app_id 형식이 아닙니다(앱 id — 소문자 · 숫자 · -)");
  const rawRoute = input.route === undefined || input.route === null ? undefined : strOf(input.route);
  const route = rawRoute === undefined ? (prev?.route ?? "") : rawRoute === "" && agentOnly ? "" : normalizeRoute(rawRoute);
  if (!route && !agentOnly) throw bad("route(받은 이벤트를 넘길 앱 서버 라우트 — 예 /api/slack/event)가 필요합니다");
  let runAs: string | null = prev?.run_as ?? null;
  if (input.run_as !== undefined) {
    const r = input.run_as === null ? "" : strOf(input.run_as).toLowerCase();
    if (r && !MEMBER_ID_RE.test(r)) throw bad("run_as 는 구성원 id 입니다");
    runAs = r || null;
  }
  let note: string | null = prev?.note ?? null;
  if (input.note !== undefined) {
    const n = input.note === null ? "" : String(input.note).trim();
    if (n.length > BRIDGE_NOTE_MAX) throw bad(`note 는 ${BRIDGE_NOTE_MAX}자까지입니다`);
    note = n || null;
  }
  return {
    id, transport, app_id: appId, route, enabled: boolOf(input.enabled, prev?.enabled ?? true),
    bot_events: boolOf(input.bot_events, prev?.bot_events ?? false), run_as: runAs, note,
  };
}

/** 오류 글 — 상태 칸에 남길 짧은 글(토큰 모양은 가린다 · 300자). */
export function shortError(e: unknown): string {
  const s = String((e as { message?: unknown })?.message ?? e ?? "오류");
  return s.replace(/x(?:app|oxb|oxp|oxe)[-.][A-Za-z0-9.-]+/g, "[토큰]").slice(0, 300);
}
