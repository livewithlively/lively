// 상한이나 순환 때문에 시작하지 못한 호출. 대기열과 표를 나눠 하루 실행 횟수, 같은 원인의 이력, 중복 판정에 들어가지 않게 한다.
import { itemsPool } from "../db/client.js";
import { dataStores } from "../db/data-stores.js";
import { logger } from "../log.js";
import type { Q } from "../v6/record/service.js";
import type { TriggerRow } from "./work-trigger.js";

/** 한 원인에서 시작할 수 있는 업무 수. */
export const MAX_CHAIN_WORK = 32;
const REASONS = {
  daily: "하루 실행 상한에 도달해 시작하지 않았습니다.",
  depth: "최대 연쇄 단계를 넘어 시작하지 않았습니다.",
  cycle: "같은 원인에서 이미 맡은 업무라 다시 시작하지 않았습니다.",
  chain: `한 원인에서 시작할 수 있는 업무 ${MAX_CHAIN_WORK}건이 모두 차서 시작하지 않았습니다.`,
} as const;
type Reason = keyof typeof REASONS;
export interface BlockedCall { rule: Pick<TriggerRow,"agent_key"|"key"|"revision">; reason: Reason }
export interface BlockedSummary { trigger: string; reason: string; count: number; last_at: Date }

const TODAY = "(now() AT TIME ZONE 'Asia/Seoul')::date";
const DAYS = 7;
// 하루에 구분해 세는 사건 수. 다 찬 뒤에는 마지막 시각만 고친다.
const EVENTS_PER_DAY = 1000;

/** 접수 거래가 끝난 뒤 규칙·이유·날짜별 한 줄에 모은다. 같은 사건을 다시 보내도 한 번만 센다.
 * 그 사이 바뀌거나 보관한 규칙에는 남기지 않으며, 기록에 실패해도 접수 결과는 그대로다. */
export async function recordBlocked(calls: readonly BlockedCall[], event: string): Promise<void> {
  if (!calls.length) return;
  try {
    await dataStores.agents(itemsPool).query(`INSERT INTO agent_event_blocked AS b(agent_key,trigger_key,reason,day,events)
      SELECT t.agent_key,t.key,x.reason,${TODAY},ARRAY[$2::text]
      FROM jsonb_to_recordset($1::jsonb) AS x(agent text,rule text,revision int,reason text)
      JOIN agent_work_trigger t ON t.agent_key=x.agent AND t.key=x.rule AND t.revision=x.revision AND NOT t.archived
      ORDER BY t.agent_key,t.key FOR SHARE OF t
      ON CONFLICT(tenant_id,agent_key,trigger_key,reason,day) DO UPDATE SET last_at=EXCLUDED.last_at,
        events=CASE WHEN cardinality(b.events)<$3 THEN b.events||EXCLUDED.events ELSE b.events END
      WHERE NOT b.events @> EXCLUDED.events`,
      [JSON.stringify(calls.map(({ rule, reason }) => ({ agent:rule.agent_key, rule:rule.key, revision:rule.revision, reason }))),
        event.slice(0,16), EVENTS_PER_DAY]);
    await dataStores.agents(itemsPool).query(`DELETE FROM agent_event_blocked WHERE agent_key=ANY($1::text[]) AND day<=${TODAY}-$2::int`,
      [[...new Set(calls.map(c => c.rule.agent_key))], DAYS]);
  } catch (error) {
    logger.warn({ type:error instanceof Error ? error.name : "unknown", code:(error as { code?: string } | null)?.code },
      "시작하지 못한 호출을 기록하지 못했습니다.");
  }
}

// 새 판이 표를 만들기 전에 요청을 받는 동안에는 기록이 없는 것으로 본다.
const ready = async (q: Q) => !!(await q.one("SELECT to_regclass('agent_event_blocked') IS NOT NULL AS ready"))?.ready;

/** 지정한 규칙의 오늘을 포함한 최근 7일 기록. */
export async function blockedCalls(q: Q, agent: string, rules: readonly string[]): Promise<BlockedSummary[]> {
  if (!rules.length || !await ready(q)) return [];
  const rows = await q.all(`SELECT trigger_key AS trigger,reason,sum(cardinality(events))::int AS count,max(last_at) AS last_at
    FROM agent_event_blocked WHERE agent_key=$1 AND trigger_key=ANY($2::text[]) AND day>${TODAY}-$3::int
    GROUP BY trigger_key,reason ORDER BY max(last_at) DESC,trigger_key,reason`,[agent,rules,DAYS]);
  return rows.map(row => ({ ...row, reason:REASONS[row.reason as Reason] ?? row.reason }));
}

/** 담당이 물러나거나 규칙을 보관·복구하거나 다른 호출로 바꾸면 지운다. 같은 이름의 새 규칙에 이전 기록이 섞이지 않는다. */
export async function clearBlocked(q: Q, agent: string, rules?: readonly string[]): Promise<void> {
  if ((rules && !rules.length) || !await ready(q)) return;
  await q.all("DELETE FROM agent_event_blocked WHERE agent_key=$1 AND ($2::text[] IS NULL OR trigger_key=ANY($2))",[agent,rules ?? null]);
}
