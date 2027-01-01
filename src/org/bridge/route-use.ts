// 슬랙 호출 규칙이 지금 부를 수 있는 때와 횟수인가 — 종전 다리(agent.ts), 대화 방식(messenger/inbound.ts), 모의 실행이 함께 쓴다.
import { itemsPool } from "../../db/client.js";
import { TENANT_DEFAULT_EXPR } from "../../db/tenant-column.js";
import { orgTimezone } from "../timezone.js";
import { routeHold, ruleOf, type RouteHold, type RouteRule } from "./route-rule.js";

/** 저장된 규칙 하나. uid 는 차례를 바꾸거나 조건을 고쳐도 그대로다(agent.ts setAgentRoutes). */
interface SavedRoute { bridge_id: string; seq: number; agent_key: string; uid: string | null }
/** 최근 24시간에 이 규칙으로 시작한 일 — 받는 방식을 바꿔도 이어서 센다. uid 를 적기 전의 기록은 차례로 센다.
 *  before 는 수신함의 번호다: 먼저 받아 아직 처리하지 않은 글도 센다(함께 온 두 글이 한도를 넘지 않게). */
export async function routeUsed(r: SavedRoute, before?: number): Promise<number> {
  const mine = "agent_key=$2 AND (route_uid=$3 OR (route_uid IS NULL AND route_seq=$4)) AND created_at > now() - interval '1 day'";
  const { rows } = await itemsPool.query(`SELECT (SELECT count(*) FROM org_bridge_agent_run WHERE tenant_id=${TENANT_DEFAULT_EXPR} AND bridge_id=$1 AND ${mine})
    + (SELECT count(*) FROM org_messenger_inbox WHERE tenant_id=${TENANT_DEFAULT_EXPR} AND installation_id=$1 AND ${mine}
      AND (outcome ~ '^(run:|duplicate$)' OR (done_at IS NULL AND id < $5::bigint))) AS n`, [r.bridge_id, r.agent_key, r.uid, r.seq, before ?? null]);
  return Number(rows[0].n);
}

export const limited = (rule: RouteRule): boolean => !!rule.active_window || !!rule.exceptions?.length || rule.daily_limit != null;
export async function holdOf(rule: RouteRule, r: SavedRoute, before?: number): Promise<RouteHold | null> {
  if (!limited(rule)) return null;
  return routeHold(rule, { now: Date.now(), timezone: await orgTimezone(), used: rule.daily_limit == null ? 0 : await routeUsed(r, before) });
}
/** 저장된 규칙을 지금 읽어 판정한다. */
export async function routeHoldNow(bridge: string, seq: number, agent: string, before?: number): Promise<RouteHold | null> {
  const row = (await itemsPool.query(`SELECT to_jsonb(r)->'rule' AS rule, to_jsonb(r)->>'uid' AS uid FROM org_bridge_agent_route r WHERE r.tenant_id=${TENANT_DEFAULT_EXPR} AND r.bridge_id=$1 AND r.seq=$2 AND r.agent_key=$3`, [bridge, seq, agent])).rows[0];
  return holdOf(ruleOf(row?.rule), { bridge_id: bridge, seq, agent_key: agent, uid: row?.uid ?? null }, before);
}
