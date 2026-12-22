// 슬랙 OAuth v2 직결(#1881) — 라이블리(또는 셀프호스팅 고객)가 소유한 Slack 앱으로 구성원이 [Slack 연결] 한 번에 붙는다.
//
//  왜 MCP SDK 의 auth() 를 안 쓰나: 슬랙 공식 MCP(mcp.slack.com)의 OAuth 는 **유저 토큰만** 준다(oauth.v2.user.access)
//  — 그런데 우리는 한 번의 동의로 **유저 토큰(개인 AI 도구·공개채널 수집) + 봇 토큰(비공개 채널 수집)** 둘을
//  받아야 "버튼 하나" 가 성립한다. 그건 슬랙 표준 설치 플로우 `oauth/v2/authorize`(scope=봇 + user_scope=유저) →
//  `oauth.v2.access` 만 준다(응답의 access_token=봇, authed_user.access_token=유저 — docs.slack.dev/authentication/installing-with-oauth).
//  이 엔드포인트는 RFC 토큰 엔드포인트 모양이 아니라(유저 토큰이 authed_user 안에 있다) SDK 가 못 읽는다.
//
//  이 파일은 **순수 + fetch** 만 — 금고 읽기/쓰기는 oauth-broker 가 한다(순환 import 회피 + 테스트가 DB 없이 돈다).
//  PKCE 는 안 쓴다(슬랙 v2 는 미지원). CSRF 는 브로커의 서명 state(HMAC·만료·멤버 귀속)가 막는다.
//
//  토큰 회전(xoxe.)은 v1 에서 끈다(앱 설정 opt-in·비가역·갱신에 client_secret 필요 → 매니지드에선 CP 왕복). 그래서
//  블롭엔 expires_in 이 없고 oauth-proxy-auth 의 만료 판정은 '만료 아님' 으로 떨어져 갱신을 시도하지 않는다.

export const SLACK_AUTHORIZE_URL = "https://slack.com/oauth/v2/authorize";
export const SLACK_ACCESS_URL = "https://slack.com/api/oauth.v2.access";

/** 개인 AI 도구·공개채널 수집이 쓰는 유저 토큰 스코프 — 슬랙 MCP 프리셋(#746 L2 컨펌 read/search+send)을 클래식 스코프로 옮긴 것.
 *  users:read.email(PII)은 유저 토큰에서 뺀다 — 구성원 매핑은 조직 기능이라 봇 토큰이 맡는다. */
export const SLACK_USER_SCOPES = [
  // ⚠ 검색은 legacy `search:read` 가 아니다 — 새(granular) 앱의 authorize 는 그 스코프를 invalid_permissions 로 거부한다
  //  (2026-08-25 실측: 앱 생성은 통과하는데 동의 화면에서 "잘못된 권한이 요청되었습니다"). 분할형 6종 + assistant.search.context 가 현행.
  "search:read.public", "search:read.private", "search:read.mpim", "search:read.im", "search:read.files", "search:read.users",
  "channels:read", "groups:read", "im:read", "mpim:read",
  "channels:history", "groups:history", "im:history", "mpim:history",
  "users:read", "files:read", "reactions:read", "emoji:read", "chat:write",
] as const;
/** 비공개 채널 수집(봇 초대 채널) + 구성원 매핑 — #1531 봇 모드 + files:read(#1556 첨부). */
export const SLACK_BOT_SCOPES = [
  "channels:history", "groups:history", "channels:read", "groups:read",
  "users:read", "users:read.email", "files:read",
] as const;

/** 봇 토큰이 들어가는 조직 금고 슬롯 kind. scope_key = 슬랙 team_id(워크스페이스) — 한 조직이 워크스페이스 둘을 붙여도 안 섞인다. */
export const SLACK_BOT_KIND = "slack_bot";

/** 이 auth_kind 가 슬랙 직결 플로우를 타는가 — 프록시 MCP 서버 행(auth_kind=slack_oauth)·B 프리셋 그룹이 같은 값을 쓴다. */
export function isSlackOAuthKind(authKind: string | null | undefined): boolean {
  return String(authKind ?? "").toLowerCase() === "slack_oauth";
}

export function buildSlackAuthorizeUrl(p: { clientId: string; redirectUri: string; state: string }): string {
  const u = new URL(SLACK_AUTHORIZE_URL);
  u.searchParams.set("client_id", p.clientId);
  u.searchParams.set("scope", SLACK_BOT_SCOPES.join(","));       // 봇 스코프 → 응답 access_token(xoxb)
  u.searchParams.set("user_scope", SLACK_USER_SCOPES.join(",")); // 유저 스코프 → 응답 authed_user.access_token(xoxp)
  u.searchParams.set("redirect_uri", p.redirectUri);
  u.searchParams.set("state", p.state);
  return u.toString();
}

/** oauth.v2.access 응답에서 우리가 쓰는 것만. */
export interface SlackInstall {
  user: { access_token: string; scope: string; token_type: string; slack_user_id: string | null };
  /** 봇 토큰 — 앱에 봇 스코프가 없거나 팀 정보가 없으면 null(유저 토큰만으로도 연결은 성립한다). */
  bot: { access_token: string; scope: string; bot_user_id: string | null } | null;
  team: { id: string; name: string | null } | null;
}

interface AccessResp {
  ok?: unknown; error?: unknown;
  access_token?: unknown; scope?: unknown; token_type?: unknown; bot_user_id?: unknown;
  team?: { id?: unknown; name?: unknown } | null;
  authed_user?: { id?: unknown; access_token?: unknown; scope?: unknown; token_type?: unknown } | null;
}
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

/**
 * 교환 응답 파싱 — 실패는 던진다(슬랙은 실패도 HTTP 200 + ok:false). **유저 토큰이 없으면 연결이 아니다**: 개인 도구가
 *  그 토큰으로 돌고, 봇 토큰만으론 "내 계정으로" 가 성립하지 않는다(유저 스코프를 거부한 동의 = 미연결).
 *  봇 토큰은 선택 — 앱에 봇 스코프가 없거나(셀프호스팅 최소 앱) team 이 없으면 봇 슬롯을 만들지 않는다(team_id 가 슬롯 키다).
 */
export function parseSlackAccessResponse(j: unknown): SlackInstall {
  const r = (j ?? {}) as AccessResp;
  if (r.ok !== true) throw new Error(`슬랙 토큰 교환 실패: ${str(r.error) ?? "unknown_error"}`);
  const au = r.authed_user ?? null;
  const userTok = str(au?.access_token);
  if (!userTok) throw new Error("슬랙이 사용자 토큰을 주지 않았습니다 — 동의 화면에서 사용자 권한을 허용해야 연결됩니다(authed_user.access_token 없음).");
  const teamId = str(r.team?.id);
  const botTok = str(r.access_token);
  return {
    user: { access_token: userTok, scope: str(au?.scope) ?? "", token_type: str(au?.token_type) ?? "user", slack_user_id: str(au?.id) },
    bot: botTok && teamId ? { access_token: botTok, scope: str(r.scope) ?? "", bot_user_id: str(r.bot_user_id) } : null,
    team: teamId ? { id: teamId, name: str(r.team?.name) } : null,
  };
}

/** SSRF-가드 fetch(makeSsrfFetch)와 전역 fetch 둘 다 받는 최소 시그니처. */
export type FetchLike = (url: string | URL, init?: RequestInit) => Promise<Response>;

/** code → 토큰 교환. client_secret 은 이 호출 안에서만 산다(응답·로그에 실리지 않는다). */
export async function exchangeSlackCode(p: {
  clientId: string; clientSecret: string; code: string; redirectUri: string;
  fetchFn?: FetchLike;
}): Promise<SlackInstall> {
  const form = new URLSearchParams({ client_id: p.clientId, client_secret: p.clientSecret, code: p.code, redirect_uri: p.redirectUri });
  const f = p.fetchFn ?? fetch;
  const res = await f(SLACK_ACCESS_URL, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: form.toString() });
  let j: unknown;
  try { j = await res.json(); } catch { throw new Error(`슬랙 토큰 교환 응답을 읽지 못했습니다(HTTP ${res.status})`); }
  return parseSlackAccessResponse(j);
}

/**
 * Slack 앱 매니페스트(#1881 §5) — 이 게이트웨이(또는 라이블리 CP)가 콜백을 받는 앱을 **한 클릭**에 만들게 한다.
 *  `https://api.slack.com/apps?new_app=1&manifest_json=<urlencoded>` 로 열면 이름·봇 유저·스코프·redirect 가 채워진 생성 화면이
 *  뜬다(docs.slack.dev/app-manifests). 셀프호스팅 관리자가 하는 일은 [Create] 와 Client ID/Secret 복사뿐이다.
 *  `is_mcp_enabled` 는 넣지 않는다 — 도구 면은 Web API(B)라 슬랙 MCP 서버를 안 쓰고, 마켓플레이스 미등록 앱은 어차피 거부된다.
 *  토큰 회전은 끈다(비가역·갱신에 client_secret 필요 → 매니지드에선 CP 왕복).
 *
 *  ⚠ 링크로 받은 매니페스트는 슬랙 화면에서 손으로 고치면 [Create and Install] 이 꺼진다(#4940 실측 — 설명을 "test" 로
 *   바꿔도 꺼졌다). 받는 사람이 고쳐서 통과시킬 길이 없으므로 **출고값이 그대로 슬랙 규칙을 통과해야 한다**.
 *   그래서 이름·봇 이름에 조직 이름을 붙이지 않는다 — 한글·괄호는 봇 이름 규칙(a-z0-9-_.)에 걸리고, 길이는 바이트로 잰다
 *   (설명 67자=158바이트가 140 한도에 걸린 것이 위시스트 대표님이 막힌 원인이었다).
 */
export function buildSlackAppManifest(redirectUrls: string[]): Record<string, unknown> {
  return {
    display_information: {
      name: "Lively",
      description: "라이블리 AI가 내 계정으로 슬랙을 읽고 검색합니다.",
      background_color: "#1f2937",
    },
    features: { bot_user: { display_name: "lively", always_online: false } },
    oauth_config: {
      redirect_urls: [...new Set(redirectUrls)],
      scopes: { bot: [...SLACK_BOT_SCOPES], user: [...SLACK_USER_SCOPES] },
    },
    settings: { org_deploy_enabled: false, socket_mode_enabled: false, token_rotation_enabled: false },
  };
}
/** #1782 슬랙 다리용 봇 권한 — 답하기(chat:write) · 받기(채널 · 비공개 채널 · DM 글, 태그) · 사람 매핑(users:read.email) · 받음 표시(reactions:write). */
export const SLACK_BRIDGE_BOT_SCOPES = [
  "chat:write", "channels:history", "groups:history", "im:history", "app_mentions:read", "users:read", "users:read.email", "reactions:write",
  //  #5827 2단계 — 에이전트 경로: 채널 종류(비공개 판정) · 쓰기 범위의 채널 목록 · 노출 경고의 채널 사람(conversations.info · users.conversations · conversations.members)
  "channels:read", "groups:read", "im:read", "mpim:read",
] as const;
/** #1782 슬랙 다리가 구독하는 봇 이벤트 — 소켓 모드라 요청 주소(request_url)가 필요 없다. */
export const SLACK_BRIDGE_BOT_EVENTS = ["app_mention", "message.channels", "message.groups", "message.im"] as const;

/**
 * #1782 슬랙 다리용 앱 매니페스트 — buildSlackAppManifest 의 다른 갈래. 소켓 모드 · 이벤트 구독 · 상호작용(버튼)을 켜고, OAuth 돌아올 주소는 두지 않는다
 *  (봇 토큰은 [Install to Workspace] 로 받는다). 게이트웨이가 바깥으로 나가는 연결만 쓰므로 사내 IP 로 막아 둔 게이트웨이에서도 된다.
 *  앱 수준 토큰(xapp- · connections:write)은 매니페스트로 만들 수 없다 — 만든 뒤 Basic Information ▸ App-Level Tokens 에서 사람이 만든다.
 *  (#6584) 이름 · 봇 이름 · 설명만 바꿔 받을 수 있다 — 팀 랜딩 온보딩은 슬랙에서 보이는 이름을 팀원의 이름(«리브»)으로 낸다. 권한 · 이벤트는 같다.
 */
export function buildSlackBridgeManifest(o: { name?: string; botName?: string; description?: string } = {}): Record<string, unknown> {
  return {
    display_information: {
      name: o.name ?? "Lively Bridge",
      description: o.description ?? "라이블리 앱이 슬랙 글을 받아 답합니다.",
      background_color: "#1f2937",
    },
    features: { bot_user: { display_name: o.botName ?? "lively-bridge", always_online: true } },
    oauth_config: { scopes: { bot: [...SLACK_BRIDGE_BOT_SCOPES] } },
    settings: {
      event_subscriptions: { bot_events: [...SLACK_BRIDGE_BOT_EVENTS] },
      interactivity: { is_enabled: true },
      org_deploy_enabled: false, socket_mode_enabled: true, token_rotation_enabled: false,
    },
  };
}
/**
 * 라이블리 링크의 미리보기 카드만 다는 슬랙 앱 — 글을 읽는 권한이 없다(슬랙은 등록한 도메인의 링크만 알려 준다). domain 은 게이트웨이 호스트.
 */
export function buildSlackUnfurlManifest(domain: string): Record<string, unknown> {
  return {
    display_information: { name: "Lively Links", description: "라이블리 링크에 미리보기 카드를 답니다.", background_color: "#1f2937" },
    features: { bot_user: { display_name: "lively-links", always_online: true }, unfurl_domains: [domain] },
    oauth_config: { scopes: { bot: ["links:read", "links:write"] } },
    settings: {
      event_subscriptions: { bot_events: ["link_shared"] },
      org_deploy_enabled: false, socket_mode_enabled: true, token_rotation_enabled: false,
    },
  };
}
/**
 * 슬랙이 매니페스트에 거는 규칙 중 우리가 채우는 칸의 것(docs.slack.dev/reference/app-manifest). 길이는 **UTF-8 바이트**로 잰다 —
 *  문서는 «characters» 라 적지만 실측은 바이트였다(한글 한 글자 = 3). 어긴 칸마다 한 줄, 없으면 빈 배열.
 */
export function slackManifestProblems(manifest: Record<string, unknown>): string[] {
  const m = manifest as { display_information?: { name?: unknown; description?: unknown }; features?: { bot_user?: { display_name?: unknown } } };
  const bytes = (s: string): number => Buffer.byteLength(s, "utf8");
  const out: string[] = [];
  const name = typeof m.display_information?.name === "string" ? m.display_information.name : "";
  if (!name) out.push("앱 이름이 비었습니다");
  else if (bytes(name) > 35) out.push(`앱 이름이 ${bytes(name)}바이트 — 슬랙은 35바이트까지 받습니다`);
  const desc = m.display_information?.description;
  if (typeof desc === "string" && bytes(desc) > 140) out.push(`앱 설명이 ${bytes(desc)}바이트 — 슬랙은 140바이트까지 받습니다`);
  const bot = m.features?.bot_user;
  if (bot) {
    const dn = typeof bot.display_name === "string" ? bot.display_name : "";
    if (!/^[a-z0-9._-]{1,80}$/.test(dn)) out.push(`봇 이름 «${dn}» — 슬랙은 영문 소문자·숫자·- _ . 로 1~80자만 받습니다`);
  }
  return out;
}
export function slackAppCreateUrl(manifest: Record<string, unknown>): string {
  return "https://api.slack.com/apps?new_app=1&manifest_json=" + encodeURIComponent(JSON.stringify(manifest));
}

/** 매니지드 릴레이 시작 URL(#1881 T5) — CP `/oauth/slack/start` 에 서명 state 와 이 게이트웨이 주소(테넌트 식별)를 실어 보낸다. */
export function relayStartUrl(relayBase: string, state: string, gatewayUrl: string): string {
  const u = new URL(relayBase);
  u.searchParams.set("state", state);
  u.searchParams.set("gw", gatewayUrl);
  return u.toString();
}

/** 금고에 넣을 모양 — 브로커가 그대로 setMemberSecret 에 넘긴다. 유저 블롭은 OAuthTokens 형식(oauth-proxy-auth 가 access_token 만 뽑아 싣는다). */
export function slackInstallToSlots(i: SlackInstall): {
  user: { secret: string; meta: Record<string, unknown> };
  bot: { scopeKey: string; secret: string; meta: Record<string, unknown> } | null;
} {
  const teamMeta = i.team ? { team_id: i.team.id, team_name: i.team.name } : {};
  return {
    user: {
      secret: JSON.stringify({ access_token: i.user.access_token, token_type: "bearer", scope: i.user.scope }),
      meta: { ...teamMeta, scope: i.user.scope, token_type: "bearer", slack_user_id: i.user.slack_user_id, via: "slack_oauth_v2" },
    },
    bot: i.bot && i.team ? {
      scopeKey: i.team.id,
      secret: i.bot.access_token,
      meta: { ...teamMeta, scope: i.bot.scope, bot_user_id: i.bot.bot_user_id, via: "slack_oauth_v2" },
    } : null,
  };
}
