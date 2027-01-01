import { dataStores } from "../db/data-stores.js";
import { randomUUID } from "node:crypto";
import { itemsPool } from "../db/client.js";
import { TENANT_DEFAULT_EXPR } from "../db/tenant-column.js";
import { logger } from "../log.js";
import type { CronJob } from "./registry.js";
import { CRON_DEFINITION, cronDefinition, type CronDefinition } from "../org/cron-store.js";

export type StoredCron = CronJob & CronDefinition & { tenant_id: string };

// 긴 작업은 연결을 쥐지 않고 시한을 연장한다. 프로세스가 죽으면 다음 시계가 회수한다.
const LEASE_SECONDS = 180;
const HEARTBEAT_MS = 30_000;

/** 시계가 읽었을 때와 같은 행만 점유한다. 앞선 실행이 끝난 직후 도착한 늦은 틱도 거른다.
 * JS의 Date가 버린 마이크로초는 비교하지 않는다. 수동 실행은 원래대로 꺼진 일정도 한 번 돌린다. */
export async function claimCron(job: StoredCron, manual: boolean) {
  const token = randomUUID();
  const key = [job.id, job.tenant_id, token];
  // 앞선 위탁의 결과가 도착하면 상태와 updated_at만 바뀐다. 수동 요청은 그 사이에도
  // 같은 설정·같은 마지막 실행이라면 진행한다. 시계는 예약 시각 판정에 쓴 updated_at도 대조한다.
  const acquired = await dataStores.agents(itemsPool).query(
    `UPDATE org_cron SET claim_id=$3, claim_until=clock_timestamp()+$4*interval '1 second'
       WHERE id=$1 AND tenant_id=$2 AND tenant_id=${TENANT_DEFAULT_EXPR}
         AND (claim_until IS NULL OR claim_until<=clock_timestamp())
         AND (enabled OR $5::boolean) AND ${CRON_DEFINITION}=$6::jsonb
         AND ($5::boolean OR date_trunc('milliseconds',updated_at)=$7::timestamptz)
         AND interval_sec=$9 AND max_fail_streak IS NOT DISTINCT FROM $10::integer
         AND date_trunc('milliseconds',last_run_at) IS NOT DISTINCT FROM $8::timestamptz`,
    [...key, LEASE_SECONDS, manual, cronDefinition(job), job.updated_at, job.last_run_at,
      job.interval_sec, job.max_fail_streak ?? null]);
  if (acquired.rowCount !== 1) return null;
  let pending = false;
  const renew = async () => {
    if (pending) return;
    pending = true;
    try {
      const result = await dataStores.agents(itemsPool).query(
        `UPDATE org_cron SET claim_until=clock_timestamp()+$4*interval '1 second'
           WHERE id=$1 AND tenant_id=$2 AND claim_id=$3`, [...key, LEASE_SECONDS]);
      if (!result.rowCount) clearInterval(timer);
    } catch (err) {
      logger.warn({ err, job: job.id }, "일정 점유 연장 실패");
    } finally {
      pending = false;
    }
  };
  const timer = setInterval(() => { void renew(); }, HEARTBEAT_MS);
  timer.unref();
  return {
    token,
    renew,
    async release() {
      clearInterval(timer);
      try {
        await dataStores.agents(itemsPool).query("UPDATE org_cron SET claim_id=NULL, claim_until=NULL WHERE id=$1 AND tenant_id=$2 AND claim_id=$3", key);
      } catch (err) {
        logger.warn({ err, job: job.id }, "일정 점유 반환 실패 — 기한이 지나면 다시 실행할 수 있습니다");
      }
    },
  };
}
