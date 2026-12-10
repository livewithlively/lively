// 구성원이 앱마다 «AI 가 내 계정으로 직접 사용» 을 켜고 끄는 자리(#5999 결정 4 — 인증은 한 번, 그 뒤는 토글).
//
//  종전: 이 스위치는 곧 연결이었다 — 끄면 로그인 정보가 지워졌고, 다시 켜려면 처음부터 연결해야 했다. 그래서 «자료는 모으되
//   AI 가 내 계정으로 쓰지는 못하게» 를 고를 수 없었다(같은 로그인으로 둘이 함께 돈다).
//  지금: 연결(로그인)은 그대로 두고, 이 사람이 그 앱의 도구를 쓸지 말지만 따로 적는다. 기본은 켬(줄이 없으면 켬).
//   집행은 도구가 불리는 자리 둘(http_proxy · MCP 대리)에서 한다 — 꺼 두면 그 사람의 호출은 나가지 않는다.
//   수집은 이 스위치와 무관하다(수집기와 수집용 대리 호출은 보지 않는다).
import { itemsPool } from "../../db/client.js";
import { tenantSlug } from "../../terminal/catalog.js";

/**
 * 도구 이름 · 대리 MCP 서버 이름 → 앱 키. http_proxy 프리셋은 `<앱>_` 로, 대리 MCP 도구는 `ext__<서버>__` 로 짓는다
 *  (capabilities/app-tools.ts 의 표와 같은 규약 — 그 파일이 이 표를 쓴다).
 */
export const APP_TOOL_PREFIX: Readonly<Record<string, readonly string[]>> = Object.freeze({
  github: ["github_"], gitlab: ["gitlab_", "ext__gitlab__"], slack: ["slack_"], figma: ["figma_"],
  notion: ["notion_", "ext__notion__"], google: ["google_"], linear: ["ext__linear__", "linear_"],
  clickup: ["clickup_"], prometheus: ["prom_", "prometheus_"], zotero: ["zotero_"], outlook: ["outlook_"],
});
/** 구성원이 끌 수 있는 앱 — 외부 앱 연결 화면에 서는 앱. 그 밖(관리자가 붙인 사내 도구 등)은 이 스위치가 없다. */
export const TOGGLE_APPS: ReadonlySet<string> = new Set(["github", "gitlab", "slack", "figma", "notion", "google", "linear", "clickup", "zotero", "outlook"]);

/** (순수) 도구 이름 → 앱 키(스위치가 있는 앱만). 모르는 도구면 null — 막지 않는다. */
export function appOfToolName(name: string): string | null {
  const n = String(name ?? "");
  for (const [app, pfx] of Object.entries(APP_TOOL_PREFIX)) {
    if (TOGGLE_APPS.has(app) && pfx.some((p) => n.startsWith(p))) return app;
  }
  return null;
}
/** (순수) 대리 MCP 서버 이름 → 앱 키(스위치가 있는 앱만). */
export function appOfMcpServer(name: string): string | null {
  const n = String(name ?? "").trim().toLowerCase();
  return TOGGLE_APPS.has(n) ? n : null;
}

/** 꺼 둔 사람에게 돌려주는 말 — 도구 결과로 AI 가 읽는다. */
export function toolsOffMessage(app: string): string {
  return `이 사람은 ${app} 의 «내 계정으로 직접 사용» 을 꺼 두었습니다 — 라이블리 [외부 앱 연결] ▸ ${app} 에서 켜면 쓸 수 있습니다. 대신 켜지 말고 그 사실을 알리세요.`;
}

const CACHE_MS = 20_000;
const cache = new Map<string, { at: number; off: Set<string> }>();
const keyOf = (memberId: string): string => `${tenantSlug() ?? ""}|${memberId}`;

/** 이 사람이 꺼 둔 앱들. 줄이 없으면 켬이다. */
export async function memberToolsOffApps(memberId: string): Promise<Set<string>> {
  const k = keyOf(memberId);
  const hit = cache.get(k);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.off;
  const r = await itemsPool.query(`SELECT app FROM member_connect_pref WHERE member_id=$1 AND tools_off`, [memberId]);
  const off = new Set(r.rows.map((x: { app: string }) => String(x.app)));
  cache.set(k, { at: Date.now(), off });
  return off;
}

/**
 * 이 호출을 내보내도 되나 — 꺼 둔 앱이면 false.
 *  신원이 없거나(조직 공용 도구) 스위치가 없는 앱이면 늘 true. 설정을 못 읽으면 **true**(열린 쪽): 이 스위치는 그 사람의 편의 설정이지
 *  보안 경계가 아니다 — DB 순단 한 번에 모든 구성원의 도구가 멈추는 쪽이 더 나쁘다. 경계(쓰기 승인 · 채널 정책)는 따로 닫힌 쪽으로 집행된다.
 */
export async function memberToolsAllowed(memberId: string | null | undefined, app: string | null): Promise<boolean> {
  if (!memberId || !app) return true;
  try { return !(await memberToolsOffApps(memberId)).has(app); }
  catch { return true; }
}

/** 켜고 끈다. 바뀌었으면 true. */
export async function setMemberTools(memberId: string, app: string, on: boolean): Promise<boolean> {
  const a = String(app).trim().toLowerCase();
  if (!TOGGLE_APPS.has(a)) throw new Error(`이 앱에는 «내 계정으로 직접 사용» 스위치가 없습니다: ${a}`);
  //  ON CONFLICT 타깃에 tenant_id — 테넌시 층이 PK 를 (tenant_id, …) 로 다시 쓴다(member-ai-connectors 와 같은 규약).
  const r = await itemsPool.query(
    `INSERT INTO member_connect_pref(member_id, app, tools_off, updated_at) VALUES($1,$2,$3,now())
     ON CONFLICT (tenant_id, member_id, app) DO UPDATE SET tools_off = EXCLUDED.tools_off, updated_at = now()
       WHERE member_connect_pref.tools_off IS DISTINCT FROM EXCLUDED.tools_off
     RETURNING app`, [memberId, a, !on]);
  cache.delete(keyOf(memberId));
  return (r.rowCount ?? 0) > 0;
}

/** (시험용) 캐시를 비운다. */
export function _resetConnectPrefCacheForTest(): void { cache.clear(); }
