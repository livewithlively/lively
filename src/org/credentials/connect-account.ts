import { appOfMcpServer } from "../connect-tool-names.js";
import { MCP_SERVER_PRESETS } from "../delivery/mcp-server-presets.js";
import { GOOGLE_KIND } from "./google-oauth.js";
import { LINEAR_APP_KIND } from "./linear-oauth.js";
import { MICROSOFT_KIND } from "./microsoft-oauth.js";
import { NOTION_PUBLIC_KIND } from "./notion-oauth.js";
import { isCheckedToken } from "./token-check.js";

// 직접 로그인과 옛 자격 칸도 같은 외부 계정이다. AI 실행 계정, 사내 도구와 공용 봇은
// 이 목록 밖에 둔다. 이름 앞부분만 같은 사용자 정의 자격도 그대로 쓸 수 있어야 한다.
const direct = new Set([GOOGLE_KIND, MICROSOFT_KIND, LINEAR_APP_KIND, NOTION_PUBLIC_KIND,
  "slack_user_token", "google_oauth_refresh", "notion_token"]);

export function isConnectAccount(kind: unknown, server?: string | null): boolean {
  const key = String(kind ?? "").trim().toLowerCase();
  // 사용자가 보낸 meta에 관계없이 github_pat의 일반 토큰과 앱 로그인을 모두 포함한다.
  return isCheckedToken(key) || direct.has(key) || MCP_SERVER_PRESETS.some(p => p.auth_kind === key)
    || (!!server && !!appOfMcpServer(server));
}
