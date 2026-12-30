// 외부 앱의 «구성원 토큰 길» 을 워크스페이스가 정해 두는 자리(#5999 결정 6).
//
//  기본은 정하지 않음 — 앱마다 지금 쓸 수 있는 길 중 앞선 것 하나가 구성원에게 보인다(org/connect-routes.pickMemberTokenRoute).
//  길이 둘 이상인 앱(지금은 깃허브: 라이블리 앱 · 개인 토큰)에서 관리자가 «우리는 이 길로 연결한다» 를 정할 수 있다.
//  org_runtime_config.connect_route_pref 한 칸만 읽고 쓴다(앱 키 → "app" | "token"). 비어 있는 앱 = 정하지 않음.
import { dataStores } from "../../db/data-stores.js";
import { itemsPool } from "../../db/client.js";
import { audit } from "./audit.js";
import { isMemberTokenRoute, type MemberTokenRoute } from "../connect-routes.js";

/** (순수) 저장된 값 → 앱별 길. 모르는 값 · 모양이 다른 값은 버린다(정하지 않음으로 읽는다). */
export function normalizeRoutePrefs(v: unknown): Record<string, MemberTokenRoute> {
  const out: Record<string, MemberTokenRoute> = {};
  if (!v || typeof v !== "object" || Array.isArray(v)) return out;
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    const app = String(k).trim().toLowerCase();
    if (app && isMemberTokenRoute(x)) out[app] = x;
  }
  return out;
}

export async function connectRoutePrefs(): Promise<Record<string, MemberTokenRoute>> {
  const r = await itemsPool.query(`SELECT connect_route_pref FROM org_runtime_config WHERE id=1`);
  return normalizeRoutePrefs(r.rows[0]?.connect_route_pref);
}

/** 앱 하나의 길을 정하거나(route) 푼다(null). 바뀌었으면 true. */
export async function setConnectRoutePref(
  app: string, route: MemberTokenRoute | null, ctx: { actor?: string; source?: string } = {},
): Promise<boolean> {
  const key = String(app).trim().toLowerCase();
  const before = await connectRoutePrefs();
  if ((before[key] ?? null) === route) return false;
  //  그 앱의 칸만 고친다(원자적) — 읽고 합쳐 통째로 덮으면 두 관리자가 다른 앱을 함께 바꿀 때 한쪽이 사라진다.
  const r = route
    ? await dataStores.agents(itemsPool).query(
      `UPDATE org_runtime_config SET connect_route_pref = COALESCE(connect_route_pref, '{}'::jsonb) || jsonb_build_object($1::text, $2::text) WHERE id=1`, [key, route])
    : await dataStores.agents(itemsPool).query(`UPDATE org_runtime_config SET connect_route_pref = COALESCE(connect_route_pref, '{}'::jsonb) - $1::text WHERE id=1`, [key]);
  if (!(r.rowCount ?? 0)) throw new Error("워크스페이스 설정 행이 없어 연결 길을 저장하지 못했습니다");
  const after = { ...before };
  if (route) after[key] = route; else delete after[key];
  await audit("org_runtime_config", "1", "connect_route_pref", before, after, ctx.actor, ctx.source);
  return true;
}
