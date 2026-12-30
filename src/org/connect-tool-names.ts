/**
 * 도구 이름 · 대리 MCP 서버 이름 → 앱 키. http_proxy 프리셋은 `<앱>_` 로, 대리 MCP 도구는 `ext__<서버>__` 로 짓는다
 *  (capabilities/app-tools.ts 의 표와 같은 규약 — 그 파일이 이 표를 쓴다).
 */
export const APP_TOOL_PREFIX: Readonly<Record<string, readonly string[]>> = Object.freeze({
  github: ["github_"], gitlab: ["gitlab_", "ext__gitlab__"], slack: ["slack_"], figma: ["figma_"],
  notion: ["notion_", "ext__notion__"], google: ["google_"], linear: ["ext__linear__", "linear_"],
  clickup: ["clickup_"], prometheus: ["prom_", "prometheus_"], zotero: ["zotero_"], outlook: ["outlook_"],
  onedrive: ["onedrive_"], dropbox: ["dropbox_"],
});
/** 구성원이 끌 수 있는 앱 — 외부 앱 연결 화면에 서는 앱. 그 밖(관리자가 붙인 사내 도구 등)은 이 스위치가 없다. */
export const TOGGLE_APPS: ReadonlySet<string> = new Set(["github", "gitlab", "slack", "figma", "notion", "google", "linear", "clickup", "zotero", "outlook", "onedrive", "dropbox"]);

// 구글 프리셋 세 개는 하나의 사용 설정을 따른다. 비슷한 이름의 사내 서버는 포함하지 않는다.
// 쓰기 도구 일괄 변경에도 쓰이는 APP_TOOL_PREFIX와 별도로 둔다.
const GOOGLE_MCP_SERVERS = new Set(["google-gmail", "google-drive", "google-calendar"]);

/** (순수) 도구 이름 → 앱 키(스위치가 있는 앱만). 모르는 도구면 null — 막지 않는다. */
export function appOfToolName(name: string): string | null {
  const n = String(name ?? "");
  const proxy = /^ext__(.+?)__/.exec(n);
  if (proxy) return appOfMcpServer(proxy[1]);
  for (const [app, pfx] of Object.entries(APP_TOOL_PREFIX)) {
    if (TOGGLE_APPS.has(app) && pfx.some((p) => n.startsWith(p))) return app;
  }
  return null;
}
/** (순수) 대리 MCP 서버 이름 → 앱 키(스위치가 있는 앱만). */
export function appOfMcpServer(name: string): string | null {
  const n = String(name ?? "").trim().toLowerCase();
  const app = GOOGLE_MCP_SERVERS.has(n) ? "google" : n;
  return TOGGLE_APPS.has(app) ? app : null;
}
