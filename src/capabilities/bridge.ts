// 다리 — 관리 도구 셋(org_bridges · org_bridge_set · org_bridge_remove)과, 한 릴리스 동안 남는 슬랙 이름들(org_slack_bridges · org_slack_bridge_set ·
//  org_slack_bridge_remove · slack_bridge_call). 흐름은 org/bridge/manager.ts · core.ts · 판정은 plan.ts(+ slack/plan.ts · webhook/plan.ts).
//
// ── 왜 하나로(상민 2026-12-02 «슬랙전용다리 없애고 공통으로 통합 · 보내기는 다 http · 받기만 통신 방식별») ──────────────────
//  다리 = 받기다(믿을 수 있는 신원 중계 — org/bridge/plan.ts 머리말). 받는 방식(transport)만 다리마다 다르다: slack_socket(슬랙 소켓 모드) · webhook
//   (POST /hooks/bridge/<id> — 검증 · 모양을 데이터로). 보내기(앱이 그 서비스에 답하기)는 앱 자격(app_credential_call) 하나다 — 슬랙도 봇 토큰 칸을
//   slack.com 에 묶은 앱 자격으로 부른다.
//  slack_bridge_call 은 한 릴리스 동안 남는다(에이전트 앱 · 고객사 앱이 옮길 때까지) — 같은 바깥 호출(apps/app-credential/call.callWithCredential)로
//   부르는 얇은 층이고, 채널 제한은 없앴다(보내기의 경계는 봇 권한과 봇이 든 채널 — 앱 자격과 같다).
//  슬랙 이름의 관리 도구(org_slack_bridge*)도 한 릴리스 동안 남는다 — slack_socket 다리만 다루고 예전 칸 이름(channels · bot_messages)을 쓴다.
//
//  slack_bridge_call 을 앱 서버만 부르게 한 까닭(app_credential_call 과 같다): ① 브라우저 쪽 앱 코드가 봇 이름으로 글을 쓰지 않게 ② 앱 화면 다리
//   (org_app_tool_call)는 인자를 호출 기록에 남긴다 — 보낸 글이 기록에 남지 않게. MCP 에도 올리지 않는다(구성원 모두의 도구 목록에 보이지 않게).
import { z } from "zod";
import type { Capability } from "./types.js";
import { HttpError } from "./rest-util.js";
import type { LivelyUser } from "../context.js";
import { getApp, getActiveGrant } from "../org/store/apps.js";
import { getMember } from "../org/store/members.js";
import { serverDeclOf } from "../apps/app-server-config.js";
import { answersLinks, LINK_SHARED } from "../org/bridge/slack/unfurl-plan.js";
import { buildSlackBridgeManifest, buildSlackUnfurlManifest, slackAppCreateUrl, slackManifestProblems } from "../org/credentials/slack-oauth.js";
import { buildSlackAgentManifest } from "../org/credentials/slack-agent-app.js";
import {
  BRIDGE_BOT_IDS_MAX, BRIDGE_EVENTS_MAX, BRIDGE_ID_RE, BRIDGE_PLACES_MAX, BRIDGE_TRANSPORTS, isSlackTransport, refLabel, sameRef, shortError,
  type BridgeInput, type BridgeRow, type BridgeStatus, type TokenRef,
} from "../org/bridge/plan.js";
import { normalizeBridgeInput } from "../org/bridge/input.js";
import { BRIDGE_CALL_BLOCKED, BRIDGE_EVENT_EXAMPLES, bridgeCallPlan, formBodyOf, isAppLevelToken, isBotToken } from "../org/bridge/slack/plan.js";
import { WEBHOOK_VERIFY_KINDS, webhookUrlOf, webhookUrlTemplate } from "../org/bridge/webhook/plan.js";
import * as store from "../org/bridge/store.js";
import { liveBridgeDeps, liveBridgeStatus, readSecretOf, reconcileBridges } from "../org/bridge/manager.js";
import { callWithCredential } from "../apps/app-credential/call.js";
import type { AppCredentialRow, CallPlan as CredCallPlan } from "../apps/app-credential/plan.js";
import { gatewayUrl } from "../gateway-url.js";
import { registryModeActive } from "../org/tenancy/state.js";
import { tenantSlug } from "../terminal/catalog.js";
import { logger } from "../log.js";
import { currentTenant } from "../org/tenant-context.js";
import { itemsPool } from "../db/client.js";
import { normalizeAgentRoutes, type AgentRoute } from "../org/bridge/agent-plan.js";
import { agentRoutesOf, closeOpenReplies, removeAgentRoutes, setAgentRoutes } from "../org/bridge/agent.js";

// ── 보기 ────────────────────────────────────────────────────────────────────────────────────
/** 보낸 쪽에 등록할 웹훅 주소(값 자리는 비운 꼴) — 공개 주소를 모르면 null. */
async function webhookUrl(r: BridgeRow): Promise<string | null> {
  const base = await gatewayUrl().catch(() => null);
  return webhookUrlTemplate(webhookUrlOf(base, r.id, registryModeActive() ? tenantSlug() : null), r.webhook);
}

/** 사람이 보는 다리 한 줄 — 값은 없다(금고 칸 참조만). 상태는 이 게이트웨이가 쥔 받는 쪽의 것이 있으면 그것, 없으면 DB 에 적힌 마지막 것. */
async function viewOf(r: BridgeRow): Promise<Record<string, unknown>> {
  const live = liveBridgeStatus(r.id);
  const st = (live ?? r.status ?? {}) as BridgeStatus;
  const base = {
    id: r.id, transport: r.transport, app_id: r.app_id, route: r.route, enabled: r.enabled,
    events: r.events, places: r.places, bot_events: r.bot_events, bot_ids: r.bot_ids, run_as: r.run_as, run_as_human: r.run_as_human, agent_only: r.agent_only, note: r.note,
    status_from: live ? "this_gateway" : "last_saved", created_at: r.created_at, updated_at: r.updated_at, updated_by: r.updated_by,
  };
  if (isSlackTransport(r.transport)) {
    const slack = { ...base, bot_token_ref: r.bot_token_ref, react: r.react, agent_routes: await agentRoutesOf(r.id), conversation: r.conversation, status: st };
    if (r.transport === "slack_socket") return { ...slack, app_token_ref: r.app_token_ref };
    //  라이블리의 슬랙 앱(relay)은 요청 주소가 라이블리 쪽에 있다 — 관리자가 슬랙에 적을 주소가 없다.
    return { ...slack, signing_secret_ref: r.slack_app?.signing_secret_ref ?? null, slack_app: r.slack_app ? { mode: r.slack_app.mode, app_id: r.slack_app.app_id, team_id: r.slack_app.team_id } : null, request_url: r.slack_app?.mode === "relay" ? null : await webhookUrl(r) };
  }
  //  웹훅은 «연결» 이 없다 — 켜져 있으면 받을 준비(listening).
  const { connected: _c, ...rest } = st;
  return {
    ...base, verify: r.webhook?.verify ?? null, shape: r.webhook?.shape ?? null, webhook_url: await webhookUrl(r),
    status: { ...rest, state: r.enabled ? (st.state && st.state !== "stopped" ? st.state : "listening") : "stopped" },
  };
}

/** 슬랙 이름 도구의 보기 — 예전 칸 이름(channels · bot_messages) 그대로. */
function legacyViewOf(r: BridgeRow): Record<string, unknown> {
  const live = liveBridgeStatus(r.id);
  return {
    id: r.id, app_id: r.app_id, route: r.route, enabled: r.enabled,
    app_token_ref: r.app_token_ref, bot_token_ref: r.bot_token_ref,
    events: r.events, channels: r.places, bot_messages: r.bot_events, bot_ids: r.bot_ids, run_as: r.run_as, run_as_human: r.run_as_human, react: r.react, note: r.note,
    status: (live ?? r.status ?? {}) as BridgeStatus, status_from: live ? "this_gateway" : "last_saved",
    created_at: r.created_at, updated_at: r.updated_at, updated_by: r.updated_by,
  };
}

const SETUP_SLACK = [
  "1) 슬랙 앱 만들기 — slack.create_url 을 열어 [Create] (소켓 모드 · 이벤트 구독 · 버튼(Interactivity)이 켜진 매니페스트가 채워져 있다).",
  "2) 앱 수준 토큰 — 슬랙 앱 ▸ Basic Information ▸ App-Level Tokens ▸ Generate(권한 connections:write) → xapp- 토큰.",
  "3) 봇 토큰 — Install to Workspace → OAuth & Permissions 의 Bot User OAuth Token(xoxb-).",
  "4) 금고에 넣기 — org_credential_set { kind: \"slack_bridge_app\", scope_key: \"<다리 id>\", secret: \"xapp-…\" } · { kind: \"slack_bridge_bot\", scope_key: \"<다리 id>\", secret: \"xoxb-…\" }.",
  "5) 다리 만들기 — org_bridge_set { id, transport: \"slack_socket\", app_id, route, app_token_ref: \"slack_bridge_app:<id>\", bot_token_ref: \"slack_bridge_bot:<id>\", places: [\"C…\"], run_as? }.",
  "6) 답하기 — org_app_credential_set { id: \"<다리 id>-slack\", app_id, hosts: [\"slack.com\"], headers: [{ name: \"Authorization\", secret_ref: \"slack_bridge_bot:<id>\", prefix: \"Bearer \" }] }. 앱은 permissions.tools 에 app_credential_call 을 선언하고 app_credential_call { credential, method: \"POST\", url: \"https://slack.com/api/chat.postMessage\", json: {…} } 로 답한다(slack_bridge_call 은 한 릴리스 동안만 남는다).",
  "7) 봇을 채널에 초대(/invite @lively-bridge) — 봇이 들어간 채널의 글만 온다. 쓰는 사람은 앱에 동의해야 한다. 받을 이벤트는 슬랙 앱의 Event Subscriptions 와 다리 events 양쪽에, 부를 메서드의 봇 권한(scope)은 OAuth & Permissions 에 더하고 다시 설치한다.",
];
const SETUP_SLACK_HTTP = [
  "1) 슬랙 앱 만들기 — slack_agent.create_url 을 열어 [Create]. 요청 주소는 3) 뒤에 채운다.",
  "2) 금고에 넣기 — org_credential_set { kind: \"slack_bridge_bot\", scope_key: \"<다리 id>\", secret: \"xoxb-…\" } · { kind: \"slack_signing\", scope_key: \"<다리 id>\", secret: \"<Basic Information ▸ Signing Secret>\" }.",
  "3) 다리 만들기 — org_bridge_set { id, transport: \"slack_http\", agent_only: true, bot_token_ref: \"slack_bridge_bot:<id>\", signing_secret_ref: \"slack_signing:<id>\" }.",
  "4) 응답의 request_url 을 슬랙 앱의 Event Subscriptions 와 Interactivity 양쪽 Request URL 에 적는다(공개 주소가 있는 배포만).",
  "5) 대화 켜기 — org_bridge_set { id, conversation: { enabled: true } }. 끄면 곧바로 종전 경로로 돌아간다.",
  "6) 봇 이름 — 부를 때 쓰는 이름은 처음에 영문이고, 앱 설정의 App Home 에서 바꾸고 다시 설치해도 그대로다. 슬랙의 앱 관리(https://<워크스페이스>.slack.com/apps/<슬랙 앱 id>) ▸ 구성 ▸ 봇 사용자 ▸ 편집에서 바꾼다(한글 가능 · 관리자).",
];
const SETUP_SLACK_UNFURL = [
  "슬랙에 붙은 라이블리 지식 · 프로젝트 · 태스크 링크에 미리보기 카드를 단다. 전원 공개인 것만, 다른 회사와 함께 쓰지 않는 채널에서만 단다. 슬랙 게스트와 라이블리에 가입하지 않은 사람도 그 채널에 있으면 카드를 본다 — 꺼리면 places 로 채널을 고른다. 게이트웨이 주소(관리 ▸ 게이트웨이 주소)가 먼저 정해져 있어야 한다.",
  "1) 슬랙 앱 만들기 — slack_unfurl.create_url 을 열어 [Create] 한 뒤 Install to Workspace(봇 토큰 xoxb-). 앱 수준 토큰(xapp-)은 Basic Information ▸ App-Level Tokens 에서 권한 connections:write 로 만든다.",
  "2) 금고에 넣기 — org_credential_set { kind: \"slack_bridge_app\", scope_key: \"<다리 id>\", secret: \"xapp-…\" } · { kind: \"slack_bridge_bot\", scope_key: \"<다리 id>\", secret: \"xoxb-…\" }.",
  "3) 다리 만들기 — org_bridge_set { id, transport: \"slack_socket\", agent_only: true, events: [\"link_shared\"], app_token_ref: \"slack_bridge_app:<id>\", bot_token_ref: \"slack_bridge_bot:<id>\" }. app_id 가 있는 다리는 카드를 달지 않고 link_shared 를 그 앱으로 넘긴다.",
];
const SETUP_WEBHOOK = [
  "1) 검증 비밀을 금고에 넣기 — 그 서비스가 주는 토큰 · 서명 비밀(채널톡: 웹훅 설정의 토큰 · 깃허브: Webhook secret) → org_credential_set { kind: \"bridge_webhook\", scope_key: \"<다리 id>\", secret }.",
  "2) 다리 만들기 — org_bridge_set { id, transport: \"webhook\", app_id, route, verify: { kind, name?, prefix?, secret_ref: \"bridge_webhook:<id>\" }, shape: { type?, key?, actor?, actor_type?, member_types?, bot_types?, place?, system?, ignore_actors? }, run_as }.",
  "   · verify 예 — 채널톡 { kind: \"token_query\", name: \"token\" } · 깃랩 { kind: \"token_header\", name: \"x-gitlab-token\" } · 깃허브 { kind: \"hmac_sha256\", name: \"x-hub-signature-256\", prefix: \"sha256=\" } · 슬랙 HTTP { kind: \"hmac_sha256\", name: \"x-slack-signature\", prefix: \"v0=\", timestamp_header: \"x-slack-request-timestamp\", template: \"v0:{timestamp}:{body}\" }.",
  "   · shape 는 본문의 경로(\"a.b.0.c\" · \"header:x-github-event\")다. 받은 본문으로 경로를 확인한다 — 경로를 비우면 모든 요청이 종류 webhook · 바깥 사람(run_as 로)이 된다.",
  "3) 응답의 webhook_url 을 그 서비스에 등록한다(token_query 면 <금고에 넣은 값> 자리에 그 토큰 — 주소에 토큰이 들어가므로 프록시 접근 기록에 남을 수 있다).",
  "4) 사람 매핑 — member_types 로 가른 사람(예 채널톡 manager)은 구성원 신원 표에서 찾는다: org_member_upsert { id, identities: [{ system: \"<shape.system>\", external_id: \"<그 서비스의 id>\" }] }. 바깥 사람(고객) · 봇은 run_as 로 돌고 자동화로 표시된다.",
  "5) 답하기 — 그 서비스의 API 자격을 앱 자격으로 묶는다(org_app_credential_set) → 앱은 app_credential_call 로 답한다. 앱이 답할 때 쓰는 봇 · 계정의 id 는 shape.ignore_actors 에 넣어 답이 다시 이벤트로 돌아오는 고리를 끊는다.",
];

// ── 관리 ────────────────────────────────────────────────────────────────────────────────────
const tokenRefSchema = z.union([
  z.string().max(200),
  z.object({ owner: z.string().max(140).optional(), kind: z.string().max(40), scope_key: z.string().max(120).optional() }),
]);

const bridgeSetInput = {
  id: z.string().max(40).describe("다리 id(소문자 · 숫자 · - · 예 policy-ops). 있으면 고친다 — 생략한 칸은 그대로"),
  transport: z.enum(BRIDGE_TRANSPORTS).optional().describe("받는 방식 — slack_socket(슬랙 소켓 모드) · slack_http(슬랙이 POST /hooks/bridge/<id> 로 보낸다) · webhook(그 밖의 서비스가 POST /hooks/bridge/<id>). 새로 만들 때 필수 · 바꾸지 못한다"),
  app_id: z.string().max(32).optional().describe("받은 이벤트를 넘길 앱(설치된 앱 id). 새로 만들 때 필수 — 에이전트만 받는 슬랙 다리(agent_only)는 비워도 된다"),
  route: z.string().max(2048).optional().describe("앱 서버 라우트(경로 — 예 /api/events · 'POST /api/events' 도 받는다). 작업은 POST 로 이 라우트를 부른다. 새로 만들 때 필수 — 에이전트만 받는 슬랙 다리(agent_only)는 비워도 된다"),
  enabled: z.boolean().optional().describe("켜기(기본 true). 끄면 슬랙 연결을 내리고 웹훅은 404"),
  events: z.array(z.string().max(200)).max(BRIDGE_EVENTS_MAX).optional().describe(
    "넘길 종류. 슬랙(기본 message · app_mention · block_actions): \"*\" · event.type(reaction_added …) · payload.type(block_actions · view_submission …) · \"message\"(새 글) · \"message.<subtype>\" · \"message.*\" · \"slash_commands\". " +
    "웹훅(기본 \"*\"): shape.type 경로의 값(예 message · issues)"),
  places: z.array(z.string().max(200)).max(BRIDGE_PLACES_MAX).optional().describe("넘길 자리 — 슬랙 채널 id(C… · G… · D…) · 웹훅 shape.place 경로의 값. 비우면 모두. 받기 쪽 거르기다(보내기는 가리지 않는다)"),
  bot_events: z.boolean().optional().describe("봇 · 자동화가 한 이벤트도 넘기나(기본 false). 그 이벤트는 run_as 구성원 이름으로 돌고 자동화로 표시된다. 슬랙: 워크플로 · 봇 글 · 웹훅: shape.bot_types 로 가른 actor. 이 봇 자신의 글(슬랙) · shape.ignore_actors(웹훅)는 늘 거른다"),
  bot_ids: z.array(z.string().max(200)).max(BRIDGE_BOT_IDS_MAX).optional().describe("넘길 봇 — 슬랙 bot_id(B…) · 웹훅 actor 값. 비우면 bot_events 가 켜졌을 때 모든 봇"),
  run_as: z.string().max(64).nullable().optional().describe("구성원이 아닌 actor(슬랙 워크플로 · 봇, 웹훅의 바깥 사람 · 봇)를 돌릴 구성원 id. 그 작업은 자동화로 표시돼 AI 실행에 개인 구독은 못 쓰고 공용 시트나 워크스페이스 API 키를 쓴다. 기본 권한만 가진 전용 구성원을 쓴다. null 이면 지운다"),
  run_as_human: z.boolean().optional().describe("슬랙만 — run_as 로 도는 워크플로 글을 사람이 낸 질문으로 본다(자동화 표시를 달지 않는다). bot_ids 로 워크플로를 골랐을 때만 켤 수 있다"),
  agent_only: z.boolean().optional().describe("슬랙만 — 에이전트만 받는다: agent_routes 에 맞지 않는 글은 앱 대상(app_id · route)으로 넘기지 않고 거른다. 앱이 슬랙을 더 받지 않을 때 켠다(#5827). 켠 다리는 app_id · route 없이도 저장된다 — 끄려면 둘을 함께 적는다"),
  note: z.string().max(500).nullable().optional().describe("메모"),
  app_token_ref: tokenRefSchema.optional().describe("슬랙 — 앱 수준 토큰(xapp- · connections:write)이 든 금고 칸 — \"kind:scope_key\" 또는 { kind, scope_key?, owner? }. owner 는 조직 금고(gateway, 기본) 또는 고치는 본인(member:<본인>)만"),
  bot_token_ref: tokenRefSchema.optional().describe("슬랙 — 봇 토큰(xoxb-)이 든 금고 칸. 봇 신원 · 안내 · 받음 표시가 이 토큰으로 나간다. 앱의 답은 이 칸을 묶은 앱 자격으로"),
  react: z.string().max(64).nullable().optional().describe("슬랙 — 작업을 시작한 글에 다는 받음 표시(이모지 이름 — 예 eyes). 봇에 reactions:write 가 필요하다"),
  verify: z.object({
    kind: z.enum(WEBHOOK_VERIFY_KINDS).optional().describe("token_query(주소의 쿼리 값 = 비밀) · token_header(머리 값 = prefix + 비밀) · hmac_sha256(머리 값 = prefix + HMAC-SHA256(비밀, 서명할 글))"),
    name: z.string().max(64).optional().describe("쿼리 이름(token_query — 기본 token) 또는 머리 이름(예 x-hub-signature-256 · x-gitlab-token)"),
    prefix: z.string().max(32).nullable().optional().describe("머리 값의 앞 글(예 sha256= · v0= · \"Bearer \")"),
    encoding: z.enum(["hex", "base64"]).optional().describe("hmac 서명의 꼴(기본 hex)"),
    timestamp_header: z.string().max(64).nullable().optional().describe("hmac — 템플릿의 {timestamp} 를 읽을 머리(예 x-slack-request-timestamp)"),
    template: z.string().max(100).optional().describe("hmac — 서명할 글(기본 \"{body}\" · 예 \"v0:{timestamp}:{body}\")"),
    tolerance_s: z.number().int().optional().describe("hmac + {timestamp} — 허용 시각 차(초, 기본 300)"),
    secret_ref: tokenRefSchema.optional().describe("검증 비밀이 든 금고 칸(org_credential_set 으로 먼저 넣는다)"),
  }).optional().describe("웹훅 — 검증(새로 만들 때 필수). 칸 단위로 덮는다"),
  shape: z.object({
    system: z.string().max(40).nullable().optional().describe("구성원 신원 표의 system(예 channeltalk) — member_types 의 사람을 이 system 의 신원으로 찾는다"),
    type: z.string().max(700).nullable().optional().describe("이벤트 종류 경로(예 type · header:x-github-event)"),
    key: z.string().max(700).nullable().optional().describe("같은 이벤트 열쇠 경로(예 entity.id) — 없으면 본문 sha256"),
    actor: z.string().max(700).nullable().optional().describe("한 사람(봇)의 id 경로(예 entity.personId)"),
    actor_type: z.string().max(700).nullable().optional().describe("그 사람의 종류 경로(예 entity.personType)"),
    member_types: z.array(z.string().max(200)).max(20).optional().describe("구성원으로 찾을 종류(예 [\"manager\"] · 모두면 [\"*\"]). 목록 밖은 바깥 사람(run_as)"),
    bot_types: z.array(z.string().max(200)).max(20).optional().describe("봇으로 볼 종류(예 [\"bot\"]) — bot_events · bot_ids 를 따른다"),
    place: z.string().max(700).nullable().optional().describe("자리 경로(예 entity.chatId) — places 가 고른다"),
    ignore_actors: z.array(z.string().max(200)).max(50).optional().describe("늘 거를 actor id — 앱이 답할 때 쓰는 봇 · 계정"),
  }).optional().describe("웹훅 — 이벤트 모양(본문의 어느 칸이 무엇인가). 칸 단위로 덮는다(null 이면 그 칸을 지운다)"),
  signing_secret_ref: tokenRefSchema.nullable().optional().describe("슬랙 HTTP(slack_http) — 슬랙 앱의 서명 비밀이 든 금고 칸. 이 비밀로 슬랙이 보낸 요청인지 확인한다"),
  conversation: z.object({
    enabled: z.boolean().optional().describe("켜면 봇을 부른 글(멘션 · DM)을 에이전트와의 대화로 잇는다 — 진행 표시 · 부분 답변 · 추가 지시 · 선택 · 승인 · 중단. 기본 꺼짐"),
    colleagues: z.boolean().optional().describe("라이블리에 가입하지 않은 같은 슬랙 팀 사람의 요청도 에이전트에 넘긴다(기본 꺼짐). 실제로 받을지는 에이전트의 «요청할 수 있는 사람» 이 정하고, 개인 권한은 쓰지 않는다"),
    thread_replies: z.enum(["requester", "mention"]).optional().describe("부르지 않은 스레드 답글 — requester: 맡긴 사람이 이어 쓴 것은 받는다(기본) · mention: 부른 글만"),
  }).nullable().optional().describe("슬랙 — 대화 방식(#6668). 칸 단위로 덮는다. 켜면 agent_routes 도 모두 이 길로 돈다(봇 글 신호 · 리듬 포함 — 진행과 답이 그 글의 스레드에 보인다). null 이면 끈다"),
  agent_routes: z.array(z.object({}).passthrough()).max(30).optional().describe(
    "슬랙만 — 에이전트 경로(#5827). [{ agent, match: { on: mention|dm|message, places?: [채널 id], from_bot?, top_level?, text_has? }, routine?, external?, enabled? }] — "
    + "받은 글을 앞에서부터 맞춰 처음 맞는 경로의 에이전트에게 넘긴다(앱 작업 대신 에이전트 실행 · 답은 다리의 봇으로 그 스레드에). 맞는 경로가 없으면 위 앱 · 라우트로. "
    + "보낸 사람은 구성원으로 맞춰 그 에이전트의 요청 관계 안이어야 한다. external=true 면 같은 슬랙의 구성원으로 맞추지 못한 사람(게스트 등)의 글도 받는다(기본 false — 켜면 바깥 사람이 회사 자료에 닿을 수 있다 · 그 에이전트의 요청 관계에 {kind:'external'} 도 있어야 한다). "
    + "봇 글(from_bot:true — on=message 만)은 신호다(리마인더 · 워크플로가 리듬을 깨움 · 요청자 = 에이전트 구성원) — match.bots 로 그 봇(bot id)만 고른다. "
    + "고른 봇의 글은 에이전트 자신의 정해 둔 업무로 돌고 컴퓨터(셸 · 파일)도 쓴다. bots 를 비우면 그 자리의 어느 봇 글이든 신호가 되고, 에이전트에게 정해 둔 라이블리 도구로만 돈다. "
    + "routine = 그 에이전트의 리듬 key(그 리듬의 할 일로 돈다). 통째로 갈아 끼운다 · [] 면 지운다"),
};
type BridgeSetInput = z.infer<z.ZodObject<typeof bridgeSetInput>>;

const pickKeys = (b: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const k of keys) if (b[k] !== undefined) out[k] = b[k];
  return out;
};

const toolsOf = (manifest: unknown): unknown[] => {
  const t = (manifest as { permissions?: { tools?: unknown } } | null)?.permissions?.tools;
  return Array.isArray(t) ? t : [];
};
const declares = (manifest: unknown, tool: string): boolean => toolsOf(manifest).some((t) => t === tool || t === "*");

async function checkSlackToken(ref: TokenRef, field: string, want: "app" | "bot"): Promise<void> {
  let v: string | null;
  try { v = await readSecretOf(ref); }
  catch (e) { throw new HttpError(500, `${field} 금고 칸을 읽지 못했습니다: ${shortError(e)}`); }
  if (!v) throw new HttpError(400, `${field} — 금고 칸(${refLabel(ref)})에 값이 없습니다. org_credential_set { kind: "${ref.kind}", scope_key: "${ref.scope_key}", secret } 으로 먼저 넣으세요`);
  if (want === "app" && !isAppLevelToken(v)) throw new HttpError(400, `${field} — 금고 칸(${refLabel(ref)})의 값이 앱 수준 토큰(xapp-)이 아닙니다. 슬랙 앱 ▸ Basic Information ▸ App-Level Tokens(connections:write)에서 만든 토큰을 넣으세요`);
  if (want === "bot" && !isBotToken(v)) throw new HttpError(400, `${field} — 금고 칸(${refLabel(ref)})의 값이 봇 토큰(xoxb-)이 아닙니다. 슬랙 앱 ▸ OAuth & Permissions 의 Bot User OAuth Token 을 넣으세요`);
}

/** 슬랙 HTTP 다리 — 봇 토큰으로 슬랙에 물어 팀 · 봇 번호를 채운다(받자마자 이 설치의 것인지 가르고 봇 자신의 글을 거르려고). 서명 비밀이 있는지도 본다. */
async function fillSlackApp(b: BridgeInput, warnings: string[]): Promise<void> {
  const app = b.slack_app!;
  if (app.mode === "direct" && !(await readSecretOf(app.signing_secret_ref!).catch(() => null))) {
    throw new HttpError(400, `signing_secret_ref — 금고 칸(${refLabel(app.signing_secret_ref!)})에 값이 없습니다. 슬랙 앱 ▸ Basic Information ▸ Signing Secret 을 org_credential_set 으로 먼저 넣으세요`);
  }
  const { botAuthTest } = await import("../org/bridge/slack/api.js");
  let a;
  try { a = await botAuthTest((await readSecretOf(b.bot_token_ref!))!, liveBridgeDeps().api); }
  catch (e) { throw new HttpError(400, `봇 토큰을 슬랙에서 확인하지 못했습니다: ${shortError(e)}`); }
  if (app.team_id && a.team_id && app.team_id !== a.team_id) {
    if (app.mode === "relay") throw new HttpError(409, "다른 슬랙 팀의 봇 토큰입니다 — 라이블리의 슬랙 앱으로 설치한 다리는 설치를 다시 해야 팀을 바꿉니다");
    warnings.push(`봇 토큰의 슬랙 팀이 바뀌었습니다(${app.team_id} → ${a.team_id})`);
  }
  b.slack_app = { ...app, team_id: a.team_id, bot_user_id: a.user_id, bot_id: a.bot_id };
}

/** 저장 — 공통 · 슬랙 이름 도구가 함께 쓴다. 검사(모양 → 앱 · 구성원 · 금고 칸의 실재) → 저장 → 곧바로 맞춤. warnings 는 저장은 됐지만 그대로면 동작하지 않을 것들. */
export async function saveBridge(raw: Record<string, unknown>, user: LivelyUser): Promise<{ row: BridgeRow; created: boolean; warnings: string[] }> {
  const id = typeof raw.id === "string" ? raw.id.trim().toLowerCase() : "";
  if (!BRIDGE_ID_RE.test(id)) throw new HttpError(400, "id 는 소문자 · 숫자 · - 1~40자입니다(소문자 · 숫자로 시작 — 예 policy-ops)");
  const prev = await store.getBridge(id);
  const { agent_routes: agentRoutesRaw, ...bridgeRaw } = raw;
  const b: BridgeInput = normalizeBridgeInput({ ...bridgeRaw, id }, prev, user.userId);
  const warnings: string[] = [];
  //  #5827 2단계 — 에이전트 경로는 슬랙 다리만(답을 보낼 자리가 있다). 에이전트 · 리듬이 있는지 먼저 본다(없는 이름을 «정했다» 로 남기지 않게).
  let agentRoutes: AgentRoute[] | null = null;
  if (agentRoutesRaw !== undefined) {
    if (!isSlackTransport(b.transport)) throw new HttpError(400, "에이전트 경로(agent_routes)는 슬랙 다리만 받는다 — 웹훅에는 답할 자리가 없다");
    const n = normalizeAgentRoutes(agentRoutesRaw);
    if (n.errors.length) throw new HttpError(400, `에이전트 경로를 받지 못했습니다 — ${n.errors.join(" · ")}`);
    for (const r of n.routes) {
      const a = (await itemsPool.query(`SELECT id,key, stage, routines, tools, instructions_md FROM agent WHERE key = $1`, [r.agent_key]).catch(() => ({ rows: [] }))).rows[0] as
        { key: string; stage: string; routines: unknown; tools: unknown; instructions_md: string | null } | undefined;
      if (!a) throw new HttpError(400, `에이전트 경로 ${r.seq} — 에이전트 '${r.agent_key}' 가 없습니다`);
      if (r.routine && !(Array.isArray(a.routines) && (a.routines as Array<{ key?: string }>).some((x) => x.key === r.routine))) {
        throw new HttpError(400, `에이전트 경로 ${r.seq} — 에이전트 '${r.agent_key}' 에 리듬 '${r.routine}' 이(가) 없습니다`);
      }
      if (a.stage === "retired" && r.enabled) throw new HttpError(409, `에이전트 경로 ${r.seq}의 담당이 물러났습니다. 다른 담당을 지정하거나 호출을 꺼 주세요.`);
      if (a.stage === "paused" || a.stage === "retired") warnings.push(`에이전트 경로 ${r.seq} — 에이전트 '${r.agent_key}' 는 ${a.stage === "paused" ? "멈춤" : "물러남"} 상태라 그 글은 거른다`);
      //  다리 실행은 앱 작업의 손발 선언을 쓰지 않는다 — 에이전트의 손발 · 일하는 방식이 비면 기록 도구만으로 돈다(격리 리뷰 2단계 R2 F7).
      if (!Array.isArray(a.tools) || !(a.tools as unknown[]).length) warnings.push(`에이전트 경로 ${r.seq} — 에이전트 '${r.agent_key}' 의 손발이 비어 있어 기록 도구만으로 답한다(지식 읽기 등은 손발에 넣는다)`);
      if (!(await (await import("../v6/record/guidance-memory.js")).agentGuidance(a))?.trim()) warnings.push(`에이전트 경로 ${r.seq} — 에이전트 '${r.agent_key}' 의 일하는 방식이 비어 있다`);
      const rt = r.routine && Array.isArray(a.routines) ? (a.routines as Array<{ key?: string; cron?: string; enabled?: boolean }>).find((x) => x.key === r.routine) : undefined;
      if (rt && rt.cron && rt.cron.trim() && rt.enabled !== false) warnings.push(`에이전트 경로 ${r.seq} — 리듬 '${r.routine}' 에 정해 둔 때(${rt.cron})도 있어 신호와 정기 실행이 둘 다 돈다 — 신호로만 돌리려면 그 리듬의 때를 비운다`);
      if (r.external) warnings.push(`에이전트 경로 ${r.seq} — 바깥 사람 요청을 켰습니다: 같은 슬랙 워크스페이스에서 라이블리 구성원으로 맞추지 못한 사람(게스트 · 연결하지 않은 사람)의 글도 에이전트 '${r.agent_key}' 가 받아, 그 에이전트가 볼 수 있는 회사 자료가 그 사람에게 닿을 수 있습니다. 다른 회사(슬랙 커넥트)의 글은 다리가 먼저 거릅니다. 그 에이전트의 책임자가 «요청할 수 있는 사람» 에 «바깥 사람» 을 넣어야 실제로 받습니다(에이전트 설정의 노출 경고를 보세요)`);
      if (r.match.from_bot && !r.match.bots?.length) warnings.push(`에이전트 경로 ${r.seq} — 봇 글 경로에 bots 를 비워 두면 그 채널의 어느 봇 · 워크플로 글이든 신호가 됩니다 — 리마인더 · 워크플로의 bot id 를 적으세요. 비워 두면 라이블리 도구로만 돌고 컴퓨터는 쓰지 않습니다`);
      if (r.match.on === "message" && !r.match.text_has && !r.match.from_bot) warnings.push(`에이전트 경로 ${r.seq} — 말(text_has) 없이 글 경로를 두면 ${r.match.places?.length ? "그 채널의" : "봇이 든 모든 채널의"} 글마다 실행이 납니다(하루 상한이 있습니다)`);
      if (r.match.on !== "dm" && !r.match.places?.length) warnings.push(`에이전트 경로 ${r.seq} — 채널(places)을 고르지 않아 봇이 든 어느 채널에서나 불립니다`);
    }
    agentRoutes = n.routes;
    //  경로 표가 아직 없는 롤 창이면 다리를 저장하기 전에 멈춘다 — 다리 칸만 바뀌고 경로가 빠진 채 남지 않게(격리 리뷰 2단계 R1 F14).
    try { await itemsPool.query(`SELECT 1 FROM org_bridge_agent_route LIMIT 0`); }
    catch (e) { if (["42P01", "42703"].includes((e as { code?: string })?.code ?? "")) throw new HttpError(503, "에이전트 경로 표가 아직 없습니다(배포 중) — 잠시 뒤 다시 저장해 주세요"); throw e; }
  }

  //  #6584 — 에이전트만 받는 슬랙 다리는 넘길 앱 없이도 선다(plan.normalizeCommon 이 그 다리만 빈 app_id 를 받는다). 앱이 없으면 앱 검사를 건너뛴다.
  if (b.app_id) {
    const app = await getApp(b.app_id);
    if (!app) throw new HttpError(400, `앱 없음: ${b.app_id} — 설치된 앱 id 를 적으세요(org_apps)`);
    if (app.status !== "active" || !app.enabled) warnings.push(`앱 '${b.app_id}' 이 꺼져 있어 작업이 시작되지 않습니다`);
    if (!serverDeclOf(app.manifest)) warnings.push(`앱 '${b.app_id}' 은 서버(web.server)를 선언하지 않았습니다 — 라우트를 받을 앱 서버가 있어야 작업이 돈다`);
    if (!declares(app.manifest, "app_credential_call")) {
      warnings.push(declares(app.manifest, "slack_bridge_call") && b.transport === "slack_socket"
        ? `앱 '${b.app_id}' 은 slack_bridge_call 로 답합니다 — 낡은 이름이라 한 릴리스 뒤 없어집니다. permissions.tools 에 app_credential_call 을 선언하고 봇 토큰 칸으로 앱 자격을 만드세요(setup 6)`
        : `앱 '${b.app_id}' 이 permissions.tools 에 app_credential_call 을 선언하지 않았습니다 — 그 서비스에 답하려면 선언하고 앱 자격(org_app_credential_set)을 만든다`);
    }
  }
  if (b.run_as) {
    const m = await getMember(b.run_as);
    if (!m || m.state !== "active") throw new HttpError(400, `run_as 구성원 '${b.run_as}' 이 없거나 활성 상태가 아닙니다`);
    //  구성원이 아닌 actor 의 이벤트 하나가 그 사람의 권한(앱 동의 안)으로 돈다 — 높은 권한을 가진 사람이면 알린다(공용 시트의 «기본 권한만 가진 전용 계정» 과 같은 판단).
    const high = (m.scopes ?? []).filter((x) => !["items", "context", "memory"].includes(x));
    if (high.length) warnings.push(`run_as 구성원 '${b.run_as}' 에 높은 권한(${high.join(" · ")})이 있습니다 — 구성원이 아닌 actor 의 이벤트 하나가 그 사람 이름으로 돕니다. 기본 권한(items · context · memory)만 가진 전용 구성원을 쓰세요`);
    if (b.app_id && !(await getActiveGrant(b.app_id, m.id))) warnings.push(`run_as 구성원 '${b.run_as}' 이 앱 '${b.app_id}' 에 동의하지 않았습니다 — 그 사람이 앱을 한 번 열어 동의해야 run_as 작업이 시작됩니다`);
  }
  if (isSlackTransport(b.transport)) {
    if (answersLinks(b)) warnings.push(`링크 카드는 ${b.places.length ? "고른 채널" : "봇이 닿는 모든 채널"}의 사람 모두가 봅니다 — 슬랙 게스트와 라이블리에 가입하지 않은 사람도 전원 공개 지식 · 프로젝트의 제목과 첫 문단을 봅니다${b.places.length ? "" : ". 꺼리면 places 로 채널을 고르세요"}`);
    else if (b.events.includes(LINK_SHARED)) warnings.push(`app_id('${b.app_id}')가 있는 다리는 링크 카드를 달지 않습니다 — ${b.agent_only ? "에이전트만 받는 다리라 앱으로도 넘기지 않습니다" : "link_shared 를 그 앱으로 넘깁니다"}. 카드를 달려면 앱 없는 다리를 따로 만드세요`);
    if (b.run_as) {
      if (b.bot_events && !b.bot_ids.length) warnings.push("bot_ids 를 비워 두면 채널의 모든 봇 · 워크플로 글이 run_as 이름으로 돕니다 — 받을 워크플로의 bot_id 를 적으세요");
      if (!b.run_as_human && b.bot_events) warnings.push("run_as 작업은 자동화로 표시돼 AI 실행에 개인 구독은 못 쓰고 공용 시트나 워크스페이스 API 키를 씁니다 — 사람이 양식을 내고 답을 기다리는 워크플로만 bot_ids 로 골랐다면 run_as_human 을 켜면 사람의 질문으로 봅니다");
    } else if (b.bot_events) {
      warnings.push("bot_events 를 켰지만 run_as 가 없습니다 — 워크플로 · 봇 글은 돌릴 사람이 없어 넘기지 않습니다");
    }
    if (b.run_as_human && (!b.run_as || !b.bot_events)) warnings.push("run_as_human 은 bot_events 를 켜고 run_as 를 정했을 때만 쓰입니다 — 지금은 넘길 워크플로 글이 없습니다");
    if (b.enabled) {
      if (b.app_token_ref) await checkSlackToken(b.app_token_ref, "app_token_ref", "app");
      await checkSlackToken(b.bot_token_ref!, "bot_token_ref", "bot");
    }
    if (b.conversation.enabled) {
      const { runtimePort } = await import("../messenger/runtime.js");
      if (!runtimePort()) throw new HttpError(409, "대화 방식을 아직 켤 수 없습니다 — 이 배포에는 대화를 실행할 기능이 연결되지 않았습니다");
      if (b.app_id) warnings.push(`대화 방식을 켜면 봇을 부른 글 · DM 은 앱 '${b.app_id}' 으로 넘기지 않고 에이전트가 답합니다 — 부르지 않은 글과 봇 글은 종전대로 넘깁니다`);
      if (b.places.length) warnings.push("places 로 채널을 골랐습니다 — 고르지 않은 채널과 DM 에서 부른 글은 받지 않습니다");
      if (b.conversation.colleagues) warnings.push("같은 슬랙 팀의 가입하지 않은 사람도 요청할 수 있게 했습니다 — 에이전트가 볼 수 있는 회사 자료가 그 사람에게 닿을 수 있습니다. 에이전트의 «요청할 수 있는 사람» 에도 «바깥 사람» 이 있어야 실제로 받습니다");
    }
    if (b.transport === "slack_http" && b.enabled) await fillSlackApp(b, warnings);
    const others = (await store.listBridges()).filter((o) => o.id !== b.id && isSlackTransport(o.transport));
    const dup = others.find((o) => o.app_token_ref && b.app_token_ref && sameRef(o.app_token_ref, b.app_token_ref));
    if (dup) throw new HttpError(409, `다리 '${dup.id}' 가 같은 앱 수준 토큰 칸을 씁니다 — 슬랙은 한 앱의 이벤트를 연결 하나에만 줍니다. 다리마다 다른 슬랙 앱을 쓰세요`);
  } else {
    const shape = b.webhook!.shape;
    if (!b.run_as && !shape.member_types.length) warnings.push("run_as 도 shape.member_types 도 없습니다 — 모든 이벤트가 구성원이 아닌 바깥 사람으로 보여 돌릴 사람이 없어 넘기지 않습니다");
    else if (!b.run_as) warnings.push("run_as 가 없습니다 — 구성원으로 찾지 못하는 actor(바깥 사람 · 봇)의 이벤트는 넘기지 않습니다");
    if (b.bot_events && !shape.bot_types.length) warnings.push("bot_events 를 켰지만 shape.bot_types 가 없습니다 — 봇으로 가를 종류가 없어 그 칸은 쓰이지 않습니다");
    if (!shape.key) warnings.push("shape.key 가 없습니다 — 같은 이벤트를 본문 sha256 으로 가립니다. 7일 안에 바이트까지 같은 본문이 다시 오면(같은 «ping» · 버튼 누름처럼 id · 시각이 없는 이벤트) 넘기지 않고, 재시도 때 본문이 바뀌는 서비스면 두 번 넘어갈 수 있다 — 그 서비스의 이벤트 id 경로를 적으세요");
    if (!shape.actor) warnings.push("shape.actor 가 없습니다 — 누가 했는지 모르니 모든 이벤트가 run_as 로 돕니다(앱의 답이 다시 이벤트로 돌아오면 거를 수 없다 — ignore_actors 를 쓰려면 actor 경로가 필요하다)");
    if (b.enabled) {
      const ref = b.webhook!.verify.secret_ref;
      let v: string | null;
      try { v = await readSecretOf(ref); } catch (e) { throw new HttpError(500, `verify.secret_ref 금고 칸을 읽지 못했습니다: ${shortError(e)}`); }
      if (!v) throw new HttpError(400, `verify.secret_ref — 금고 칸(${refLabel(ref)})에 값이 없습니다. org_credential_set { kind: "${ref.kind}", scope_key: "${ref.scope_key}", secret } 으로 먼저 넣으세요`);
    }
  }

  const row = await store.upsertBridge(b, user.userId);
  if (agentRoutes) await setAgentRoutes(row.id, agentRoutes.map((r) => ({ agent: r.agent_key, match: r.match, routine: r.routine, external: r.external, enabled: r.enabled })), user.userId);
  //  껐으면 아직 보내지 않은 에이전트 답을 닫는다 — 다시 켰을 때 묵은 답이 늦게 올라가지 않게(격리 리뷰 2단계 R1 F12).
  if (!row.enabled) {
    const closed = await closeOpenReplies(row.id, "다리를 꺼서 보내지 않았습니다").catch(() => 0);
    if (closed) warnings.push(`다리를 꺼서 아직 보내지 않은 에이전트 답 ${closed}개를 닫았습니다`);
  }
  //  곧바로 맞춘다 — 저장한 다리가 다음 정비(30초)를 기다리지 않고 붙는다. 실패해도 저장은 그대로(다음 정비가 다시 맞춘다).
  await reconcileBridges(undefined, { fresh: true }).catch((e) => { warnings.push(`곧바로 맞추지 못했습니다(다음 정비가 다시 합니다): ${shortError(e)}`); });
  if (b.transport === "webhook" && !(await gatewayUrl().catch(() => null))) warnings.push("게이트웨이 공개 주소가 정해지지 않아 webhook_url 을 만들 수 없습니다 — 관리 ▸ 게이트웨이 주소를 설정하세요(웹훅은 공개 입구가 있는 배포에서만 받는다)");
  logger.info({ bridge: row.id, transport: row.transport, app: row.app_id, by: user.userId, created: !prev }, "[bridge] 다리를 저장했다");
  return { row, created: !prev, warnings };
}

async function removeBridgeById(rawId: unknown, onlyTransport?: BridgeRow["transport"]): Promise<{ removed: true; id: string }> {
  const id = typeof rawId === "string" ? rawId.trim().toLowerCase() : "";
  if (!BRIDGE_ID_RE.test(id)) throw new HttpError(400, "id 는 다리 id 입니다");
  if (onlyTransport) {
    const row = await store.getBridge(id);
    if (!row || row.transport !== onlyTransport) throw new HttpError(404, `다리 없음: ${id}`);
  }
  if (!(await store.removeBridge(id))) throw new HttpError(404, `다리 없음: ${id}`);
  await removeAgentRoutes(id).catch(() => { /* 경로 표가 아직 없으면(롤 창) 지울 것도 없다 */ });
  await closeOpenReplies(id, "다리를 지워서 보내지 않았습니다").catch(() => 0);
  await import("../messenger/store.js").then((m) => m.forgetInstallation(id)).catch(() => { /* 대화 표가 아직 없으면(롤 창) 지울 것도 없다 */ });
  await reconcileBridges(undefined, { fresh: true }).catch(() => { /* 다음 정비가 내린다 */ });
  return { removed: true, id };
}

const orgBridges: Capability = {
  name: "org_bridges",
  title: "다리 목록 · 상태",
  description:
    "다리 — 게이트웨이가 바깥 서비스의 이벤트를 받아(받는 방식: slack_socket 슬랙 소켓 모드 · webhook HTTP POST) 그 일을 한 사람 이름으로 앱 백그라운드 작업을 시작한다. " +
    "다리는 받기만 한다 — 앱이 그 서비스에 답하는 것은 앱 자격(app_credential_call · org_app_credentials)이다. " +
    "다리마다 설정(받는 방식 · 앱 · 라우트 · 금고 칸 참조 · 거르기 · run_as · 웹훅의 verify · shape · webhook_url)과 상태(받은/넘긴/거른/같은/실패/검증 실패 수 · 마지막 이벤트 · 마지막 오류)를 준다. " +
    "setup = 받는 방식마다 만드는 순서 · slack = 다리용 슬랙 앱 매니페스트와 만들기 링크. 금고 값은 주지 않는다.",
  scope: "admin",
  input: {},
  expose: { mcp: true, rest: [{ method: "GET", paths: ["/api/ui/org/bridges"], parse: () => ({}) }] },
  handler: async () => {
    const rows = await store.listBridges();
    const bridges = await Promise.all(rows.map(async (r) => ({
      ...(await viewOf(r)), ...(isSlackTransport(r.transport) ? { recent_calls: await store.recentBridgeCalls(r.id, 5) } : {}),
    })));
    const manifest = buildSlackBridgeManifest();
    const problems = slackManifestProblems(manifest);
    const agent = buildSlackAgentManifest();
    const gw = await gatewayUrl().catch(() => null);
    const unfurl = gw ? buildSlackUnfurlManifest(new URL(gw).hostname) : null;
    return {
      bridges, count: bridges.length, transports: [...BRIDGE_TRANSPORTS],
      setup: { slack_socket: SETUP_SLACK, slack_http: SETUP_SLACK_HTTP, slack_unfurl: SETUP_SLACK_UNFURL, webhook: SETUP_WEBHOOK },
      //  대화 방식에 맞춘 슬랙 앱(처리 중 표시 · 중단 단추 · 그룹 DM 까지) — 이미 쓰는 앱을 바꾸지 말고 새로 만든다.
      slack_agent: { manifest: agent, create_url: slackAppCreateUrl(agent) },
      slack: { manifest, create_url: problems.length ? null : slackAppCreateUrl(manifest), ...(problems.length ? { manifest_problems: problems } : {}), event_examples: [...BRIDGE_EVENT_EXAMPLES] },
      slack_unfurl: unfurl ? { manifest: unfurl, create_url: slackAppCreateUrl(unfurl) } : null,
      webhook: { verify_kinds: [...WEBHOOK_VERIFY_KINDS], path: "/hooks/bridge/<id>" },
    };
  },
};

const orgBridgeSet: Capability = {
  name: "org_bridge_set",
  title: "다리 만들기 · 고치기",
  description:
    "다리를 만들거나 고친다(admin). 다리 하나 = 바깥 서비스 연결 하나 ↔ 라이블리 앱 하나의 라우트. transport 로 받는 방식을 고른다(만든 뒤 바꾸지 못한다): " +
    "slack_socket — 슬랙 소켓 모드(공개 주소 없이도 된다 · app_token_ref(xapp-) · bot_token_ref(xoxb-) · places = 채널 id · react). 저장하면 곧바로 붙는다. 한 슬랙 앱에는 다리 하나만. " +
    "slack_http — 슬랙이 응답의 request_url 로 보낸다(공개 입구가 있는 배포만 · bot_token_ref · signing_secret_ref). 받은 뒤는 소켓 모드와 같다. " +
    "슬랙 다리는 conversation 을 켜면 봇을 부른 글 · DM 을 에이전트와의 대화로 잇는다(끄면 곧바로 종전 경로). " +
    "webhook — 그 서비스가 POST /hooks/bridge/<id> 로 보낸다(응답의 webhook_url · 공개 입구가 있는 배포만). verify(쿼리 토큰 · 머리 토큰 · HMAC 서명 — 검증 비밀은 금고 칸)로 보낸 쪽을 확인하고, " +
    "shape(본문의 경로 — 종류 · 열쇠 · actor · actor 종류 · 자리)로 이벤트를 읽는다. 서비스마다 코드가 없다 — 채널톡 · 깃허브 · 사내 시스템 모두 데이터로 붙인다. " +
    "받은 이벤트는 그 일을 한 사람을 구성원으로 찾아(구성원 신원 표 — 슬랙 system=slack · 웹훅 shape.system, 슬랙은 [Slack 연결] 계정 · 같은 이메일도) 그 사람 이름으로 앱 작업을 시작한다" +
    "(source slack-bridge · webhook-bridge — 앱은 x-lively-job-source 로 가른다). 못 찾거나 앱에 동의하지 않았으면 시작하지 않는다(슬랙은 봇을 직접 부른 사람에게만 안내). " +
    "구성원이 아닌 actor(슬랙 워크플로 · 봇 · 웹훅의 바깥 사람 · 봇)는 run_as 구성원 이름으로 돌고 자동화로 표시된다(AI 실행은 공용 시트나 워크스페이스 API 키). " +
    "작업 본문: 슬랙 { kind(events_api · interactive · slash_commands), bridge, team_id, received_at, actor:{slack_user,member,via}, event_id, event | payload } · " +
    "웹훅 { kind: webhook, bridge, received_at, event_type, event_key, place, actor:{external_id,type,kind,member,via}, headers, body }(쿼리 · 검증 머리 · x-lvly-* 는 넘기지 않는다). " +
    "같은 이벤트는 한 번만 넘긴다. 전달은 최대 한 번이다(받았다는 답을 먼저 보낸다). 토큰 · 비밀 값은 받지 않는다 — 금고 칸 참조만. 응답의 warnings 는 저장은 됐지만 그대로면 동작하지 않을 것들이다.",
  scope: "admin",
  input: bridgeSetInput,
  expose: { mcp: true, rest: [{ method: "POST", paths: ["/api/ui/org/bridge"], parse: (req) => pickKeys((req.body ?? {}) as Record<string, unknown>, Object.keys(bridgeSetInput)) }] },
  handler: async (input: BridgeSetInput, user: LivelyUser) => {
    const { row, created, warnings } = await saveBridge(input as Record<string, unknown>, user);
    return { bridge: await viewOf(row), created, warnings };
  },
};

const orgBridgeRemove: Capability = {
  name: "org_bridge_remove",
  title: "다리 지우기",
  description: "다리를 지운다(admin) — 슬랙 연결을 내리고(웹훅은 곧바로 404), 한 번만 넘기기 기록도 함께 지운다. 금고 칸은 그대로 둔다(org_credential_delete 로 따로 지운다). 앱 자격은 따로다(org_app_credential_remove).",
  scope: "admin",
  input: { id: z.string().max(40).describe("지울 다리 id") },
  expose: { mcp: true, rest: [{ method: "POST", paths: ["/api/ui/org/bridge/remove"], parse: (req) => ({ id: (req.body ?? {}).id }) }] },
  handler: async (input: { id?: unknown }) => removeBridgeById(input.id),
};

// ── 한 릴리스 동안 남는 슬랙 이름(관리) ─────────────────────────────────────────────────────────
const DEPRECATED = "낡은 이름입니다(한 릴리스 뒤 없어집니다) — org_bridges · org_bridge_set { transport: \"slack_socket\", places, bot_events } · org_bridge_remove 를 쓰세요";

const slackSetInput = {
  id: bridgeSetInput.id,
  app_id: bridgeSetInput.app_id,
  route: bridgeSetInput.route,
  enabled: bridgeSetInput.enabled,
  app_token_ref: bridgeSetInput.app_token_ref,
  bot_token_ref: bridgeSetInput.bot_token_ref,
  events: bridgeSetInput.events,
  channels: z.array(z.string().max(32)).max(100).optional().describe("넘길 채널 id 목록(C… · G… · D…) — org_bridge_set 의 places"),
  bot_messages: z.boolean().optional().describe("워크플로 · 봇 글도 넘기나 — org_bridge_set 의 bot_events"),
  bot_ids: bridgeSetInput.bot_ids,
  run_as: bridgeSetInput.run_as,
  run_as_human: bridgeSetInput.run_as_human,
  agent_only: bridgeSetInput.agent_only,
  react: bridgeSetInput.react,
  note: bridgeSetInput.note,
};
type SlackSetInput = z.infer<z.ZodObject<typeof slackSetInput>>;

const orgSlackBridges: Capability = {
  name: "org_slack_bridges",
  title: "슬랙 다리 목록(낡은 이름)",
  description: `슬랙 소켓 모드 다리만 예전 칸 이름(channels · bot_messages)으로 준다. ${DEPRECATED}.`,
  scope: "admin",
  input: {},
  expose: { mcp: true, rest: [{ method: "GET", paths: ["/api/ui/org/slack/bridges"], parse: () => ({}) }] },
  handler: async () => {
    const rows = await store.listBridges({ transport: "slack_socket" });
    const bridges = await Promise.all(rows.map(async (r) => ({ ...legacyViewOf(r), recent_calls: await store.recentBridgeCalls(r.id, 5) })));
    const manifest = buildSlackBridgeManifest();
    const problems = slackManifestProblems(manifest);
    return {
      bridges, count: bridges.length,
      manifest, create_url: problems.length ? null : slackAppCreateUrl(manifest), ...(problems.length ? { manifest_problems: problems } : {}),
      setup: SETUP_SLACK, call_blocked: [...BRIDGE_CALL_BLOCKED], event_examples: [...BRIDGE_EVENT_EXAMPLES], deprecated: DEPRECATED,
    };
  },
};

const orgSlackBridgeSet: Capability = {
  name: "org_slack_bridge_set",
  title: "슬랙 다리 만들기 · 고치기(낡은 이름)",
  description: `슬랙 소켓 모드 다리를 예전 칸 이름(channels · bot_messages)으로 만들거나 고친다(admin) — org_bridge_set { transport: "slack_socket" } 과 같은 저장 · 검사다. ${DEPRECATED}.`,
  scope: "admin",
  input: slackSetInput,
  expose: { mcp: true, rest: [{ method: "POST", paths: ["/api/ui/org/slack/bridge"], parse: (req) => pickKeys((req.body ?? {}) as Record<string, unknown>, Object.keys(slackSetInput)) }] },
  handler: async (input: SlackSetInput, user: LivelyUser) => {
    const { channels, bot_messages, ...rest } = input as Record<string, unknown>;
    const { row, created, warnings } = await saveBridge(
      { ...rest, transport: "slack_socket", ...(channels !== undefined ? { places: channels } : {}), ...(bot_messages !== undefined ? { bot_events: bot_messages } : {}) }, user);
    return { bridge: legacyViewOf(row), created, warnings, deprecated: DEPRECATED };
  },
};

const orgSlackBridgeRemove: Capability = {
  name: "org_slack_bridge_remove",
  title: "슬랙 다리 지우기(낡은 이름)",
  description: `슬랙 소켓 모드 다리를 지운다(admin) — 웹훅 다리는 «없음»(org_bridge_remove 로). ${DEPRECATED}.`,
  scope: "admin",
  input: { id: z.string().max(40).describe("지울 다리 id") },
  expose: { mcp: true, rest: [{ method: "POST", paths: ["/api/ui/org/slack/bridge/remove"], parse: (req) => ({ id: (req.body ?? {}).id }) }] },
  handler: async (input: { id?: unknown }) => removeBridgeById(input.id, "slack_socket"),
};

// ── 한 릴리스 동안 남는 slack_bridge_call(앱 자격 길 위의 얇은 층) ──────────────────────────────────
/** 다리마다 분당 호출 상한 — 앱 코드의 고리(답이 답을 부르는 것)가 봇 이름으로 채널을 덮지 않게. 슬랙 자체 상한(chat.postMessage 채널당 초당 1회 안팎)보다 넉넉하다. */
export const BRIDGE_CALLS_PER_MIN = 120;
const callWindow = new Map<string, number[]>();
/** 분당 상한 — 열쇠는 «워크스페이스 · 다리 id»(매니지드는 한 프로세스가 워크스페이스 여럿을 돌리고, 다리 id 는 워크스페이스마다 같을 수 있다). */
function takeCall(bridgeId: string, now: number): boolean {
  const key = `${currentTenant()?.id ?? ""}|${bridgeId}`;
  const arr = (callWindow.get(key) ?? []).filter((t) => now - t < 60_000);
  if (arr.length >= BRIDGE_CALLS_PER_MIN) { callWindow.set(key, arr); return false; }
  arr.push(now);
  callWindow.set(key, arr);
  if (callWindow.size > 5000) for (const [k, ts] of callWindow) if (!ts.some((t) => now - t < 60_000)) callWindow.delete(k);
  return true;
}

/** 슬랙 Web API 주소 — 메서드 이름은 bridgeCallPlan 이 꼴을 본다(경로 한 칸으로만 들어간다). */
const SLACK_API_HOST = "slack.com";

const bridgeCallInput = {
  bridge: z.string().max(40).describe("다리 id — 작업 본문의 bridge 그대로"),
  method: z.string().max(200).describe("부를 슬랙 Web API 메서드(예 chat.postMessage · chat.update · conversations.history · users.list) — 봇 권한(scope) 안이면 다 된다. auth.revoke · apps.uninstall · oauth.* · openid.* 만 막는다"),
  args: z.record(z.unknown()).optional().describe("메서드 인자(슬랙 문서 그대로 — 예 chat.postMessage { channel, text, thread_ts, blocks }). token 은 넣지 않는다 — 다리가 금고의 봇 토큰을 싣는다"),
};

const slackBridgeCall: Capability = {
  name: "slack_bridge_call",
  title: "슬랙 다리로 답하기(앱 서버 · 낡은 이름)",
  description:
    "낡은 이름입니다(한 릴리스 뒤 없어집니다) — 봇 토큰 칸을 slack.com 에 묶은 앱 자격(org_app_credential_set)과 app_credential_call 로 옮기세요. " +
    "앱 서버가 슬랙 다리의 봇 토큰(금고)으로 슬랙 Web API 를 부른다 — 토큰은 게이트웨이 밖으로 나가지 않는다(앱 자격과 같은 바깥 호출 · DNS 고정 · 사설 IP 차단). " +
    "그 다리의 앱(app_id)인 앱 서버만 부를 수 있다(앱이 permissions.tools 에 slack_bridge_call 을 선언하고 · 부르는 사람이 동의했어야 한다 — 다리 작업 안에서는 작업 돌기 신원 그대로). " +
    "메서드 · 채널은 가리지 않는다 — 봇 권한(scope)과 봇이 든 채널이 경계다. " +
    `봇 토큰을 거두거나 바꾸는 ${BRIDGE_CALL_BLOCKED.join(" · ")} 만 막는다. 권한이 없는 메서드는 슬랙이 missing_scope 로 거절한다(ok:false). ` +
    "form 으로 가는 메서드의 목록 값은 슬랙 문서대로 넘긴다(쉼표 글을 받는 칸은 \"C1,C2\" 처럼 — 배열은 JSON 글로 간다). " +
    `다리마다 분당 ${BRIDGE_CALLS_PER_MIN}회. 답: { ok, method, status, error, response } — 슬랙 응답은 response 안에 그대로 있다(예 conversations.replies 의 글은 response.messages). ` +
    "슬랙의 실패는 던지지 않고 ok:false · error 로 돌려준다(HTTP 200) — ok 를 꼭 확인한다. 응답이 2MB 를 넘으면 ok:false(limit · cursor 로 나눠 받는다). " +
    "호출마다 메서드 · 채널 · ts · 결과를 기록한다(보낸 글은 남기지 않는다).",
  scope: null,
  input: bridgeCallInput,
  expose: {
    mcp: false,
    rest: [{ method: "POST", paths: ["/api/ui/slack-bridge/call"], parse: (req) => { const b = (req.body ?? {}) as Record<string, unknown>; return { bridge: b.bridge, method: b.method, args: b.args }; } }],
  },
  handler: async (input: { bridge?: unknown; method?: unknown; args?: unknown }, user: LivelyUser) => {
    if (!user?.userId) throw new HttpError(401, "인증이 필요합니다");
    if (!user.appId || user.appServer !== true) {
      throw new HttpError(403, "slack_bridge_call 은 앱 서버만 부릅니다 — 다리에 걸린 앱의 서버 코드가 앱 서버 토큰 + 사람(또는 작업) 신원으로 부르세요");
    }
    const id = typeof input.bridge === "string" ? input.bridge.trim().toLowerCase() : "";
    const b = BRIDGE_ID_RE.test(id) ? await store.getBridge(id) : null;
    //  남의 앱의 다리 · 슬랙이 아닌 다리는 «없음» 과 같다(있는지도 말하지 않는다).
    if (!b || b.app_id !== user.appId || b.transport !== "slack_socket" || !b.bot_token_ref) throw new HttpError(404, `다리 없음: ${id || "(빈 값)"}`);
    if (!b.enabled) throw new HttpError(409, `다리 '${b.id}' 가 꺼져 있습니다`);
    const plan = bridgeCallPlan(input.method, input.args);
    if (!takeCall(b.id, Date.now())) throw new HttpError(429, `다리 '${b.id}' 의 호출이 분당 ${BRIDGE_CALLS_PER_MIN}회를 넘었습니다 — 잠시 뒤 다시 하세요`);
    const token = await readSecretOf(b.bot_token_ref).catch(() => null);
    if (!token || !isBotToken(token)) throw new HttpError(409, `다리 '${b.id}' 의 봇 토큰이 금고에 없습니다 — 관리자가 금고 칸을 채워야 합니다`);
    //  앱 자격과 같은 바깥 호출 — 봇 토큰 칸을 slack.com 에만 싣는 자격(이 다리의 앱 것)으로 부른다.
    const cred: AppCredentialRow = {
      id: b.id, app_id: b.app_id, enabled: true, hosts: [SLACK_API_HOST],
      headers: [{ name: "Authorization", secret_ref: b.bot_token_ref, prefix: "Bearer " }], note: null, created_at: null, updated_at: null, updated_by: null,
    };
    const contentType = plan.json ? "application/json; charset=utf-8" : "application/x-www-form-urlencoded";
    const call: CredCallPlan = {
      method: "POST", url: `https://${SLACK_API_HOST}/api/${plan.method}`, host: SLACK_API_HOST, path: `/api/${plan.method}`,
      headers: { "Content-Type": contentType }, body: plan.json ? JSON.stringify(plan.args) : formBodyOf(plan.args), contentType,
    };
    const rec = { bridge_id: b.id, app_id: b.app_id, member: user.userId, job_id: user.appJobId ?? null, method: plan.method, channel: plan.channel, ts: plan.ts };
    let result;
    try {
      ({ result } = await callWithCredential(cred, call));
    } catch (e) {
      const why = e instanceof HttpError ? e.message : shortError(e);
      await store.logBridgeCall({ ...rec, ok: false, error: why }).catch(() => {});
      throw e instanceof HttpError ? e : new HttpError(502, why);
    }
    const body = !result.truncated && result.body && typeof result.body === "object" && !Array.isArray(result.body) ? result.body as Record<string, unknown> : null;
    const ok = result.ok && body?.ok === true;
    const error = ok ? null : result.truncated ? "응답이 너무 큽니다" : typeof body?.error === "string" ? body.error : result.ok ? "ok:false" : `HTTP ${result.status}`;
    const msg = body?.message && typeof body.message === "object" ? body.message as Record<string, unknown> : null;
    const ts = rec.ts ?? (typeof body?.ts === "string" ? body.ts : typeof msg?.ts === "string" ? msg.ts : null);
    const channel = rec.channel ?? (typeof body?.channel === "string" ? body.channel : null);
    await store.logBridgeCall({ ...rec, channel, ts, ok, error })
      .catch((e) => logger.warn({ bridge: b.id, err: shortError(e) }, "[bridge:slack] 호출 기록 실패(비치명)"));
    return { ok, method: plan.method, status: result.status, error, response: body };
  },
};

// ── #5827 2단계 — 에이전트의 «바깥 앱에 쓰기» 손발 · 쓰기 범위를 고를 채널 목록 ───────────────────────────────
/** 이 요청의 에이전트(에이전트 작업 토큰 — 도구 상한 · 앱 없음 · 이어진 구성원). 아니면 403. */
async function callerAgent(user: LivelyUser): Promise<{ key: string; stage: string; writes: unknown }> {
  if (user.appId || user.toolCeiling == null) throw new HttpError(403, "바깥 앱에 쓰기(bridge_post)는 에이전트의 작업에서만 부른다 — 사람 · 앱은 그 앱의 자격(app_credential_call)으로 쓴다");
  const a = (await itemsPool.query(`SELECT key, stage, to_jsonb(a)->'writes' AS writes FROM agent a WHERE a.member_id = $1`, [user.userId]).catch(() => ({ rows: [] }))).rows[0] as
    { key: string; stage: string; writes: unknown } | undefined;
  if (!a) throw new HttpError(403, "이 토큰은 에이전트의 작업 토큰이 아니다");
  if (a.stage === "paused" || a.stage === "retired") throw new HttpError(403, `에이전트 '${a.key}' 는 ${a.stage === "paused" ? "멈춤" : "물러남"} 상태다`);
  return a;
}

const bridgePost: Capability = {
  name: "bridge_post",
  title: "바깥 앱에 쓰기(슬랙)",
  description: "에이전트가 슬랙 다리의 봇으로 채널 · 스레드에 글을 쓴다(#5827). 그 에이전트의 쓰기 범위(에이전트 설정 «바깥 앱» — 다리마다 고른 채널) 안에서만 — 밖이면 403 이고 쓸 수 있는 채널을 알려 준다. "
    + "에이전트의 작업에서만 부른다(사람 · 앱 토큰은 거절). 부른 글에 답하는 것은 이 도구가 아니다 — 다리가 부른 실행의 마지막 답은 게이트웨이가 그 스레드에 보낸다.",
  scope: "memory",
  input: {
    bridge: z.string().max(40).optional().describe("다리 id"),
    channel: z.string().max(40).optional().describe("슬랙 채널 id(C… · G…)"),
    text: z.string().max(12000).optional().describe("보낼 글(슬랙 mrkdwn · 3,500자가 넘으면 나눠 보낸다)"),
    thread_ts: z.string().max(40).optional().describe("스레드에 달 때 그 꼭대기 글의 ts"),
  },
  //  REST 도 둔다 — MCP 만 있는 쓰기는 읽기 전용 세션의 판정(쓰기 · 막음)과 «MCP 만 = 읽기» 불변식이 어긋난다. 핸들러가 에이전트 작업 토큰만 받는다.
  expose: { mcp: true, rest: [{ method: "POST", paths: ["/api/ui/org/bridge/post"],
    parse: (req) => { const b = (req.body ?? {}) as Record<string, unknown>; return { bridge: b.bridge, channel: b.channel, text: b.text, thread_ts: b.thread_ts }; } }] },
  handler: async (input: { bridge?: string; channel?: string; text?: string; thread_ts?: string }, user: LivelyUser) => {
    const a = await callerAgent(user);
    const bridge = String(input.bridge ?? "").trim().toLowerCase(), channel = String(input.channel ?? "").trim(), text = String(input.text ?? "").trim();
    if (!bridge || !channel || !text) throw new HttpError(400, "bridge · channel · text 가 필요하다");
    const { mayWrite, normalizeWrites } = await import("../v6/record/agent-spec.js");
    //  #6666 — 쓰기 범위 밖이어도 관리자가 이번 일 · 이 대화에 이 자리를 허용했으면 쓴다(그 실행의 살아 있는 허용을 지금 다시 본다).
    const allowedNow = mayWrite(a.writes, bridge, channel) || (!!user.run && (await (await import("../v6/record/access.js")).hasWriteGrant(user.run.run, bridge, channel)));
    if (!allowedNow) {
      const allowed = Array.isArray(a.writes) ? normalizeWrites(a.writes).writes.map((w) => `${w.bridge}: ${w.places.join(", ")}`).join(" / ") : "";
      throw new HttpError(403, `에이전트 '${a.key}' 는 다리 '${bridge}' 의 채널 ${channel} 에 쓸 수 없다 — 쓸 수 있는 곳: ${allowed || "없음"}(에이전트 설정 «바깥 앱» 에서 고르면 관리자가 판정한다)`);
    }
    const row = await store.getBridge(bridge);
    if (!row || !isSlackTransport(row.transport) || !row.enabled || !row.bot_token_ref) throw new HttpError(409, `다리 '${bridge}' 가 없거나 꺼졌거나 슬랙 다리가 아니다`);
    const token = await readSecretOf(row.bot_token_ref);
    if (!token) throw new HttpError(409, `다리 '${bridge}' 의 봇 토큰 칸이 비었다`);
    const { slackCall, slackOk, slackError, liveSlackApi } = await import("../org/bridge/slack/api.js");
    const { splitReply, quietBroadcasts } = await import("../org/bridge/agent-plan.js");
    let ts: string | null = null;
    //  채널 전체 알림은 끈다 — 에이전트의 글은 인용 자료에 휘둘릴 수 있다(격리 리뷰 2단계 R1 F5).
    for (const chunk of splitReply(quietBroadcasts(text))) {
      const res = await slackCall(token, "chat.postMessage", { channel, ...(input.thread_ts ? { thread_ts: input.thread_ts } : {}), text: chunk, unfurl_links: false }, { json: true }, liveSlackApi());
      const ok = slackOk(res);
      await store.logBridgeCall({ bridge_id: bridge, app_id: `agent:${a.key}`, member: user.userId, job_id: null, method: "chat.postMessage", channel, ts: input.thread_ts ?? null, ok, error: ok ? null : slackError(res) }).catch(() => {});
      if (!ok) throw new HttpError(502, `슬랙이 받지 않았다: ${slackError(res)}`);
      ts ??= typeof res.body?.ts === "string" ? res.body.ts : null;
    }
    return { ok: true, bridge, channel, ts, thread_ts: input.thread_ts ?? null };
  },
};

const bridgePlaces: Capability = {
  name: "bridge_places",
  title: "다리의 채널 목록",
  description: "슬랙 다리의 봇이 들어 있는 채널(id · 이름 · 비공개) — 에이전트의 쓰기 범위를 고를 때 화면이 쓴다. 관리자는 모든 채널, 그 에이전트의 책임자는 공개 채널만 본다(agent 를 준다 · 비공개 채널에 쓰게 하는 것은 관리자가 정한다).",
  scope: "memory",
  input: { bridge: z.string().max(40).optional().describe("다리 id"), agent: z.string().max(40).optional().describe("쓰기 범위를 고르는 에이전트 key(책임자 확인)") },
  expose: { mcp: false, rest: [{ method: "GET", paths: ["/api/ui/org/bridge/places"], parse: (req) => ({ bridge: req.query?.bridge, agent: req.query?.agent }) }] },
  handler: async (input: { bridge?: string; agent?: string }, user: LivelyUser) => {
    const admin = (user.scopes ?? []).includes("admin");
    if (!admin) {
      const a = (await itemsPool.query(`SELECT sponsor_member FROM agent WHERE key = $1`, [String(input.agent ?? "")]).catch(() => ({ rows: [] }))).rows[0] as { sponsor_member?: string } | undefined;
      if (!a || a.sponsor_member !== user.userId) throw new HttpError(403, "채널 목록은 관리자 · 그 에이전트의 책임자가 본다");
    }
    const row = await store.getBridge(String(input.bridge ?? "").trim().toLowerCase());
    if (!row || !isSlackTransport(row.transport) || !row.bot_token_ref) throw new HttpError(404, "슬랙 다리가 없다");
    const token = await readSecretOf(row.bot_token_ref);
    if (!token) throw new HttpError(409, `다리 '${row.id}' 의 봇 토큰 칸이 비었다`);
    const { slackCall, slackOk, slackError, liveSlackApi } = await import("../org/bridge/slack/api.js");
    const places: Array<{ id: string; name: string; private: boolean }> = [];
    let cursor = "";
    for (let page = 0; page < 10; page++) {
      const res = await slackCall(token, "users.conversations", { types: "public_channel,private_channel", exclude_archived: true, limit: 200, ...(cursor ? { cursor } : {}) }, { json: false }, liveSlackApi());
      if (!slackOk(res)) {
        if (slackError(res) === "missing_scope") throw new HttpError(409, "다리 봇에 채널 목록을 읽을 권한(channels:read · groups:read)이 없습니다 — 슬랙 앱의 OAuth & Permissions 에 더하고 다시 설치하세요");
        throw new HttpError(502, `슬랙이 채널 목록을 주지 않았다: ${slackError(res)}`);
      }
      for (const c of (Array.isArray(res.body?.channels) ? res.body!.channels : []) as Array<Record<string, unknown>>) {
        //  비공개 채널은 관리자만 본다 — 책임자가 자기가 없는 비공개 채널의 이름을 보거나 회사 봇으로 쓰게 하지 않는다(격리 리뷰 2단계 R1 F9).
        if (typeof c.id === "string" && (admin || c.is_private !== true)) places.push({ id: c.id, name: String(c.name ?? c.id), private: c.is_private === true });
      }
      cursor = String((res.body?.response_metadata as { next_cursor?: string } | undefined)?.next_cursor ?? "");
      if (!cursor) break;
    }
    return { bridge: row.id, places: places.sort((x, y) => x.name.localeCompare(y.name)), ...(admin ? {} : { note: "비공개 채널은 관리자가 고릅니다" }) };
  },
};

export const bridgeCapabilities: Capability[] = [orgBridges, orgBridgeSet, orgBridgeRemove, orgSlackBridges, orgSlackBridgeSet, orgSlackBridgeRemove, slackBridgeCall, bridgePost, bridgePlaces];
