// 대화만 설치할 때는 봇 권한만 받는다. 관리자가 통합 설치를 선택한 경우에만 자료 권한도 확인한다.
import { parseSlackAccessResponse, SLACK_AUTHORIZE_URL, SLACK_BOT_SCOPES, SLACK_USER_SCOPES, type SlackInstall } from "./slack-oauth.js";

/** 봇 권한 — 대화에 쓰는 것만. 채널 글은 봇이 든 채널의 것만 온다. */
export const SLACK_AGENT_BOT_SCOPES = [
  "assistant:write", "chat:write", "chat:write.customize",                   // 처리 중 표시 · 답 · 담당 에이전트 이름과 사진
  "app_mentions:read", "im:history", "mpim:history", "channels:history", "groups:history",   // 부른 글 · DM · 맡긴 스레드의 이어진 글
  "im:read", "mpim:read", "channels:read", "groups:read",                    // 답을 누가 볼 수 있는 자리인가(공개 · 비공개 · 외부 공유)
  "users:read", "users:read.email",                                          // 보낸 사람을 라이블리 구성원으로 잇기
  "reactions:write",                                                         // 추가 지시를 받았다는 표시
] as const;
/** 구독하는 이벤트 — agent_session_stopped 를 구독해야 슬랙의 중단 단추가 보인다. 뒤의 둘은 설치가 끝난 것을 안다. */
export const SLACK_AGENT_BOT_EVENTS = ["app_mention", "message.im", "message.mpim", "message.channels", "message.groups", "agent_session_stopped", "app_uninstalled", "tokens_revoked"] as const;

/**
 * 매니페스트 — requestUrl 이 있으면 슬랙이 그 주소로 보내고(HTTP), 없으면 소켓 모드다. redirectUrls 는 여러 회사가 설치하는 앱만 쓴다.
 *  ⚠ agent_view 는 한 번 켜면 되돌릴 수 없다(docs.slack.dev/ai/migrating-to-agent-messaging) — 이미 쓰는 앱의 매니페스트를 이것으로 바꾸지 말고 새 앱을 만든다.
 */
export function buildSlackAgentManifest(o: { name?: string; botName?: string; requestUrl?: string | null; redirectUrls?: string[] } = {}): Record<string, unknown> {
  const url = o.requestUrl ?? null;
  return {
    display_information: { name: o.name ?? "Lively", description: "슬랙에서 일을 맡기고 답을 받습니다.", background_color: "#1f2937" },
    features: {
      app_home: { home_tab_enabled: false, messages_tab_enabled: true, messages_tab_read_only_enabled: false },
      bot_user: { display_name: o.botName ?? "lively", always_online: true },
      agent_view: { agent_description: "팀의 라이블리에서 자료를 찾고 정리하고 맡긴 일을 합니다. 권한이 필요하면 담당자에게 먼저 묻습니다." },
    },
    oauth_config: { scopes: { bot: [...SLACK_AGENT_BOT_SCOPES] }, ...(o.redirectUrls?.length ? { redirect_urls: o.redirectUrls } : {}) },
    settings: {
      event_subscriptions: { bot_events: [...SLACK_AGENT_BOT_EVENTS], ...(url ? { request_url: url } : {}) },
      interactivity: { is_enabled: true, ...(url ? { request_url: url } : {}) },
      org_deploy_enabled: false, socket_mode_enabled: !url, token_rotation_enabled: false,
    },
  };
}

/** 설치 동의 주소 — 봇 권한만(user_scope 없음). */
export function buildSlackAgentAuthorizeUrl(p: { clientId: string; redirectUri: string; state: string }): string {
  const u = new URL(SLACK_AUTHORIZE_URL);
  u.searchParams.set("client_id", p.clientId);
  u.searchParams.set("scope", SLACK_AGENT_BOT_SCOPES.join(","));
  u.searchParams.set("redirect_uri", p.redirectUri);
  u.searchParams.set("state", p.state);
  return u.toString();
}

export interface SlackAgentInstall { botToken: string; scopes: string[]; botUserId: string; appId: string; team: { id: string; name: string | null }; installer: string | null }
const objOf = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {});
const sOf = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
/** oauth.v2.access 응답 → 설치. 쓸 수 없는 설치면 까닭을 말하며 던진다(토큰은 오류 글에 싣지 않는다). */
export function parseSlackAgentInstall(j: unknown): SlackAgentInstall {
  const r = objOf(j), team = objOf(r.team);
  if (r.ok !== true) throw new Error(`슬랙이 설치를 받지 않았습니다: ${sOf(r.error) ?? "알 수 없는 오류"}`);
  if (r.is_enterprise_install === true) throw new Error("조직 전체 설치는 아직 받지 않습니다. 슬랙 워크스페이스 하나를 골라 설치해 주세요.");
  const botToken = sOf(r.access_token), botUserId = sOf(r.bot_user_id), appId = sOf(r.app_id), teamId = sOf(team.id);
  if (!botToken || !/^xoxb-/.test(botToken)) throw new Error("슬랙이 봇 토큰을 주지 않았습니다(토큰 회전을 켠 앱은 아직 받지 않습니다).");
  if (!botUserId || !appId || !teamId) throw new Error("슬랙 응답에 앱 · 팀 · 봇 정보가 없습니다.");
  if (!/^A[A-Z0-9]{2,30}$/.test(appId) || !/^T[A-Z0-9]{2,30}$/.test(teamId)) throw new Error("슬랙 응답의 앱 · 팀 번호가 아는 꼴이 아닙니다.");
  return { botToken, scopes: (sOf(r.scope) ?? "").split(",").filter(Boolean), botUserId, appId, team: { id: teamId, name: sOf(team.name) }, installer: sOf(objOf(r.authed_user).id) };
}
/** 받지 못한 권한 — 있으면 대체 표시로 돌거나 일부가 되지 않는다. */
export const missingAgentScopes = (granted: readonly string[]): string[] => SLACK_AGENT_BOT_SCOPES.filter((s) => !granted.includes(s));

/** 같은 동의 응답으로 양쪽 권한을 확인한 뒤에만 저장을 시작한다. */
export function parseUnifiedSlackInstall(access: unknown): { agent: SlackAgentInstall; data: SlackInstall } {
  const agent = parseSlackAgentInstall(access), data = parseSlackAccessResponse(access);
  const user = new Set(data.user.scope.split(","));
  if (!agent.installer || !data.bot || data.team?.id !== agent.team.id || data.user.token_type !== "user"
    || !SLACK_USER_SCOPES.every(s => user.has(s))
    || ![...SLACK_BOT_SCOPES, "chat:write", "app_mentions:read", "im:history"].every(s => agent.scopes.includes(s))) {
    throw new Error("슬랙 자료 연결과 대화에 필요한 권한을 모두 허용해 주세요.");
  }
  return { agent, data };
}
