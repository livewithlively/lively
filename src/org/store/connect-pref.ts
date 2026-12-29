// 구성원이 앱마다 «AI 가 내 계정으로 직접 사용» 을 켜고 끄는 자리(#5999 결정 4 — 인증은 한 번, 그 뒤는 토글).
//
//  종전: 이 스위치는 곧 연결이었다 — 끄면 로그인 정보가 지워졌고, 다시 켜려면 처음부터 연결해야 했다. 그래서 «자료는 모으되
//   AI 가 내 계정으로 쓰지는 못하게» 를 고를 수 없었다(같은 로그인으로 둘이 함께 돈다).
//  지금: 연결(로그인)은 그대로 두고, 이 사람이 그 앱의 도구를 쓸지 말지만 따로 적는다. 기본은 켬(줄이 없으면 켬).
//   집행은 도구가 불리는 자리 둘(http_proxy · MCP 대리)에서 한다 — 꺼 두면 그 사람의 호출은 나가지 않는다.
//   수집은 이 스위치와 무관하다(수집기와 수집용 대리 호출은 보지 않는다).
//
//  (#5999 · 2026-12-14) 같은 표에 한 칸 더 — **ai_off**: 이 앱을 이 제공자(claude · chatgpt)의 내 계정으로 모으지 않는다.
//   `ai` 길(내 AI 계정에 연결해 둔 앱)은 라이블리에 지울 로그인 정보가 없어 «연결 끊기» 가 설 자리가 없었다 — 이 칸이 그 자리다.
//   ★ tools_off 와 **반대쪽으로 닫힌다**: tools_off 는 못 읽으면 열린 쪽(편의 설정)이지만, ai_off 는 «내 메일함을 모으지 마라» 는 뜻이라
//   못 읽으면 **모으지 않는 쪽**이다. 그래서 아래 읽기 함수들은 실패를 삼키지 않고 던진다 — 접는 방향은 부르는 쪽이 정한다
//   (담당 판정 = 그 판정에서 구성원 계정을 모두 건너뜀 · 수집 실행 = 띄우지 않음 · 길 상태 = off/unknown).
//   순수부(앱 키 대응 · 색인 · SQL 조각)는 org/connect-ai-off.ts.
import { itemsPool, withTx } from "../../db/client.js";
import { tenantSlug } from "../../terminal/catalog.js";
import { isCollectProvider, type CollectProvider } from "../collect/run-provider.js";
import { aiOffPairs, aiRouteAppOf, type AiOffRow } from "../connect-ai-off.js";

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
  return `이 사람은 ${app} 의 «내 계정으로 직접 사용» 을 꺼 두었습니다 — 라이블리 [가져오기] ▸ ${app} 에서 켜면 쓸 수 있습니다. 대신 켜지 말고 그 사실을 알리세요.`;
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
  if (!TOGGLE_APPS.has(a)) throw new Error(`이 앱에서는 AI가 내 계정으로 직접 쓰는 기능을 켜거나 끌 수 없습니다: ${a}`);
  //  ON CONFLICT 타깃에 tenant_id — 테넌시 층이 PK 를 (tenant_id, …) 로 다시 쓴다(member-ai-connectors 와 같은 규약).
  const r = await itemsPool.query(
    `INSERT INTO member_connect_pref(member_id, app, tools_off, updated_at) VALUES($1,$2,$3,now())
     ON CONFLICT (tenant_id, member_id, app) DO UPDATE SET tools_off = EXCLUDED.tools_off, updated_at = now()
       WHERE member_connect_pref.tools_off IS DISTINCT FROM EXCLUDED.tools_off
     RETURNING app`, [memberId, a, !on]);
  cache.delete(keyOf(memberId));
  return (r.rowCount ?? 0) > 0;
}

// ── ai_off — 이 앱을 이 제공자의 내 계정으로 모으지 않는다(#5999) ─────────────────────────────

type Q = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }> };

/**
 * 구성원들이 꺼 둔 줄(끈 것이 하나라도 있는 줄만). **던진다** — 못 읽은 것을 «끈 것 없음» 으로 접으면 꺼 둔 사람의 계정으로 모은다.
 *  q 는 읽을 연결이다 — 담당 판정은 단위 행을 잡은 트랜잭션 안에서도 불린다(풀에서 연결을 하나 더 집지 않는다). 캐시하지 않는다:
 *  끄자마자 다음 판정부터 건너뛰어야 한다.
 */
export async function loadAiOffRows(q: Q, members: readonly string[]): Promise<AiOffRow[]> {
  if (!members.length) return [];
  const r = await q.query(
    `SELECT member_id, app, ai_off FROM member_connect_pref WHERE member_id = ANY($1::text[]) AND cardinality(ai_off) > 0`, [members]);
  return r.rows.map((x: any) => ({ member_id: String(x.member_id), app: String(x.app), ai_off: Array.isArray(x.ai_off) ? x.ai_off : [] }));
}

/** 이 사람이 앱마다 꺼 둔 제공자 — 가져오기의 앱 키 → 제공자들. 줄이 없으면 켬. **던진다**(위와 같은 까닭). */
export async function memberAiOffByApp(memberId: string, q: Q = itemsPool): Promise<Map<string, Set<CollectProvider>>> {
  const out = new Map<string, Set<CollectProvider>>();
  for (const r of await loadAiOffRows(q, [memberId])) {
    const set = new Set<CollectProvider>();
    for (const p of r.ai_off ?? []) if (isCollectProvider(p)) set.add(p);
    if (set.size) out.set(r.app, set);
  }
  return out;
}

/** 앱 목록은 수집 단위의 키를 쓴다. 읽지 못한 설정은 부르는 곳에서 닫힌 상태로 처리한다. */
export async function aiCollectionAllowed(memberId: string, provider: CollectProvider, apps: readonly string[], q: Q = itemsPool): Promise<boolean> {
  const off = aiOffPairs(await loadAiOffRows(q, [memberId]));
  return !off.some((entry) => entry.provider === provider && apps.includes(entry.unit_app));
}

const lockAiRoutes = (q: Q, memberId: string) =>
  q.query(`SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))`, [`ai-collection-route:${keyOf(memberId)}`]);

/** 실제 쓰기 트랜잭션 안에서 해제와 직렬화한다. 설정 행이 아직 없는 경우에도 같은 잠금을 잡는다. */
export async function lockAiCollectionAllowed(q: Q, memberId: string, provider: CollectProvider, apps: readonly string[]): Promise<boolean> {
  await lockAiRoutes(q, memberId);
  return aiCollectionAllowed(memberId, provider, apps, q);
}

/**
 * 이 앱을 이 제공자의 내 계정으로 모을지 켜고 끈다. 바뀌었으면 true. 본인 것만(부르는 쪽이 본인 id 를 넘긴다).
 *  그 (앱, 제공자)에 `ai` 길이 없으면 던진다. 켜기는 줄을 만들지 않는다(줄이 없으면 이미 켬이다).
 */
export async function setMemberAiRoute(memberId: string, app: string, provider: CollectProvider, on: boolean): Promise<boolean> {
  const a = String(app).trim().toLowerCase();
  if (!isCollectProvider(provider) || !aiRouteAppOf(a, provider)) throw new Error(`이 앱에는 그 AI 계정으로 모으는 길이 없습니다: ${a}`);
  return withTx(async (client) => {
    await lockAiRoutes(client, memberId);
    const r = await client.query(on
      ? `UPDATE member_connect_pref SET ai_off = array_remove(ai_off, $3::text), updated_at = now()
          WHERE member_id=$1 AND app=$2 AND ai_off @> ARRAY[$3::text] RETURNING app`
      : `INSERT INTO member_connect_pref(member_id, app, ai_off, updated_at) VALUES($1,$2,ARRAY[$3::text],now())
         ON CONFLICT (tenant_id, member_id, app) DO UPDATE SET ai_off = array_append(member_connect_pref.ai_off, $3::text), updated_at = now()
           WHERE NOT member_connect_pref.ai_off @> ARRAY[$3::text]
         RETURNING app`, [memberId, a, provider]);
    return (r.rowCount ?? 0) > 0;
  });
}

/** (시험용) 캐시를 비운다. */
export function _resetConnectPrefCacheForTest(): void { cache.clear(); }
