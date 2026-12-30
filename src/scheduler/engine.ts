// 인프로세스 스케줄러 엔진 — 게이트웨이 단일 프로세스가 org_cron(웹 관리) 잡을 주기 실행.
//  트리거 표준화(2026-06-26 결정): git push 웹훅 대신 서버사이드 cron 을 베이스라인으로. 게이트웨이가 바깥으로
//  fetch 하므로 inbound 도달성·repo당 등록 불요(직원 0·repo셋업 0). refresh/sync 는 멱등(last_refreshed_sha/커서)이라
//  반복 안전. 도메인 귀속: 스케줄러 엔진=횡단, 액션 refresh→도메인맵(D2)/connector_sync→컨텍스트저장소(D1).
//  프로세스 안에서는 동시 실행 수를 제한하고, 독립 시계 사이에서는 웍스별 일정 행을 점유한다.
//  보안: action 은 org_cron CHECK allowlist(임의 셸 금지). connector_sync 만 서브프로세스(검증된 run-sync CLI).
//  스케줄 2모드: cron_expr 있으면 절대(벽시계, cron-expr.ts), 없으면 interval_sec 상대(last_run+interval).
//  R16: 액션 구현·프롬프트는 registry.ts(선언+run 합류)·actions/* 로 — 여기는 틱·due 판정·실행 기록만(액션명 분기 없음).
import { dataStores } from "../db/data-stores.js";
import { itemsPool, q } from "../db/client.js";
import { TENANT_DEFAULT_EXPR } from "../db/tenant-column.js";
import { parseCron, nextCronTime } from "./cron-expr.js";
import { cronDue, runOnceDue } from "./cron-due.js";
import { withScheduleInvocation } from "../agent-runtime/invocation.js";
import { cronStaggerOffsetMs, cronStaggerSec } from "./cron-stagger.js";
import { orgTimezone } from "../org/timezone.js"; // #778 cron 벽시계 = 조직 시간대(서버 로컬 TZ 아님)
import { CRON_ACTIONS, jobDefinition, type CronJob } from "./registry.js";
import { cronBreakerDecision } from "./cron-breaker.js";
import { cronMaxConcurrency, pickCronRunnable, rotate } from "./cron-concurrency.js";
import { sendBoxAlert } from "../ops/alerts.js";
import { logger } from "../log.js";
import { currentTenant, withTenant } from "../org/tenant-context.js";
import { SystemWorkQueue } from "./system-work.js";
import { automationOf, executionKey } from "./system-automation.js";
import { schedulerTargets } from "./tenant-fanout.js";
import { claimCron, type StoredCron } from "./cron-claim.js";
import { CRON_DEFINITION, cronDefinition, cronChanged, type CronDefinition } from "../org/cron-store.js";

/** 구 DB(컬럼 부재)에서 쓸 기본 임계 — 스키마 마이그레이션 전에도 보호가 걸리게. */
const DEFAULT_MAX_FAIL_STREAK = 5;

/**
 * 브레이커 발동(#1675 ④) — 잡을 끄고 흔적을 남기고 알린다.
 *  **throw 하지 않는다**: 여기서 던지면 정작 크론 실행 기록이 날아간다.
 */
async function tripBreaker(job: StoredCron, streak: number, token: string): Promise<void> {
  const reason = `연속 실패 ${streak}회 — 자동 정지(마지막 상태: error)`;
  try {
    const r = await dataStores.agents(itemsPool).query(
      `UPDATE org_cron SET enabled=false, auto_disabled_at=now(), auto_disabled_reason=$2, updated_at=now()
        WHERE id=$1 AND enabled=true AND tenant_id=$3 AND claim_id=$4 AND version=$5`, [job.id, reason, job.tenant_id, token, job.version]);
    if (!(r.rowCount ?? 0)) return;   // 이미 꺼져 있었다 — 알림도 보내지 않는다(중복 방지)
  } catch (e) {
    logger.warn({ err: (e as Error)?.message, job: job.id }, "크론 자동 정지 실패");
    return;
  }
  logger.warn({ job: job.id, action: job.action, streak }, "크론 연속 실패 — 자동 정지");
  try {
    await sendBoxAlert({
      severity: "warn",
      title: `크론 자동 정지 — ${job.id}`,
      text:
        `'${job.id}'(${job.action}) 가 ${streak}회 연속 실패해 자동으로 멈췄습니다.\n`
        + `조치: 관리탭 ▸ 스케줄에서 마지막 실행 요약(last_summary)으로 원인을 확인하고, 고친 뒤 다시 켜세요.`
        + ` 다시 켜면 실패 카운터도 0 으로 초기화됩니다.`,
      detail: { job: job.id, action: job.action, fail_streak: streak },
    });
  } catch (e) { logger.warn({ err: (e as Error)?.message, job: job.id }, "크론 자동 정지 알림 실패"); }
}

const TICK_MS = 30_000;             // 폴 주기(잡 due 판정 해상도). interval 잡 최소 60s 앱 강제. cron 은 분당 2틱이라 매치분 안 놓침.
const scheduledSystem = new SystemWorkQueue(2); // 오래 걸리는 증류·분류가 알림과 정비를 막지 않게 별도 제한
const claiming = new Set<string>();
const running = new Set<string>();  // 잡당 인메모리 락 — 느린 잡이 다음 틱과 중첩되지 않게.

const DEFER_LOG_EVERY_MS = 5 * 60_000;
const capStats = { deferralsTotal: 0, lastDeferredAt: null as string | null, lastDeferLogAt: 0 };
let tenantRotation = 0;

/**
 * 크론 동시 실행 현황 — /readyz 가 싣는다. cap 0 = 상한 끔(기본). deferralsTotal 은 «틱마다 미룬 잡 수» 의 누계다(한 잡이 세 틱
 *  밀리면 3). 계속 늘면 상한이 부하에 비해 낮거나 잡이 한 시각에 몰려 있다.
 */
export function cronConcurrencySnapshot(): { running: number; cap: number; deferralsTotal: number; lastDeferredAt: string | null } {
  return { running: running.size, cap: cronMaxConcurrency(), deferralsTotal: capStats.deferralsTotal, lastDeferredAt: capStats.lastDeferredAt };
}

// 한 잡 실행 — 레지스트리(CRON_ACTIONS) lookup 디스패치(allowlist). 반환 summary 는 org_cron.last_summary 에 기록(관측성).
async function runJob(job: CronJob, token:string): Promise<{ status: string; summary: unknown }> {
  const def = CRON_ACTIONS.find((a) => a.key === job.action);
  if (!def) return { status: "error", summary: { error: "unknown action: " + job.action } };
  return def.run(job.params ?? {}, jobDefinition(job.action)?.claim ? { ...job, claimToken:token } : job);
}

// 다음 실행 시각(표시용 next_run_at) — cron 은 다음 매치분 + 고정 지연, interval 은 now+interval.
//  tz(#778) = 조직 시간대. cron_expr 은 그 벽시계로 해석된다(서버 로컬 TZ 아님 — cron-expr.ts 헤더 참조).
//  cron 은 isDue 와 같은 식(시작 시각 기준 다음 매치 + 지연)으로 센다 — 끝난 시각으로 세면 긴 실행 뒤 표시가 실제와 갈린다.
function computeNextRun(job: CronJob, tz: string, startedAt: Date): string | null {
  if (job.run_once) return null; // 1회성 — 다음 실행 없음
  if (job.cron_expr) {
    try {
      const n = nextCronTime(parseCron(job.cron_expr), startedAt, tz);
      return n ? new Date(n.getTime() + cronStaggerOffsetMs(job.id, job.cron_expr, cronStaggerSec())).toISOString() : null;
    } catch { return null; }
  }
  return new Date(Date.now() + Math.max(60, Number(job.interval_sec) || 600) * 1000).toISOString();
}

type Outcome = { status: string; summary: unknown };
const occupied = (key: string) => claiming.has(key) || running.has(key);
const load = () => claiming.size + running.size;

// 시계는 점유 여부까지만 기다린다. 완료를 기다리는 수동 실행도 같은 점유와 반환을 거친다.
async function startJob(job: StoredCron, manual = false, params?: Record<string, unknown>): Promise<{ result: Promise<Outcome> }> {
  const lock = executionKey(currentTenant()?.id, job);
  const skipped = { result: Promise.resolve({ status: "skipped", summary: { detail: "already running" } }) };
  if (occupied(lock)) return skipped;
  claiming.add(lock);
  try {
    const lease = await claimCron(job, manual);
    if (!lease) return skipped;
    // 이번에만 쓰는 선택은 점유 후 실행 직전에 얹는다. 저장한 설정과 비교할 때 함께 섞지 않는다.
    running.add(lock);
    const actual = params ? { ...job, params: { ...(job.params ?? {}), ...params } } : job;
    const result = withScheduleInvocation(manual, () => executeAndRecord(actual, lease.token)).finally(async () => {
      await lease.release();
      running.delete(lock);
    });
    return { result };
  } catch (err) {
    logger.warn({ err, job: job.id }, "일정 점유 실패");
    return { result: Promise.resolve({ status: "error", summary: { error: "일정을 시작할 수 없습니다." } }) };
  } finally {
    claiming.delete(lock);
  }
}

async function executeAndRecord(job: StoredCron, token: string): Promise<Outcome> {
  const started = new Date();
  const startedIso = started.toISOString();
  let res: { status: string; summary: unknown };
  try { res = await runJob(job,token); }
  catch (e) { res = { status: "error", summary: { error: (e as Error)?.message ?? String(e) } }; }
  //  (#5235) 실행하지 않았다 — 증류 줄에서 차례를 못 얻었다. 위 `running` 의 건너뜀과 같은 뜻이라 기록하지 않는다.
  //   기록하면 1회성이 한 번도 안 돌고 꺼지고, 주기 잡은 한 주기를 통째로 잃는다. 잡은 due 로 남아 다음 틱이 다시 본다.
  if (res.status === "deferred") {
    logger.info({ job: job.id, action: job.action, summary: res.summary }, "이번엔 돌지 않았다 — 다음 틱이 다시 본다");
    return { status: "skipped", summary: res.summary };
  }
  const nextIso = computeNextRun(job, await orgTimezone(), started);
  // #1675 ④ — 연속 실패 서킷 브레이커. 판정은 순수 함수(cron-breaker)가, 기록은 여기가 한다.
  //  임계가 컬럼에 없으면(구 DB) 기본 5 로 본다 — 스키마 마이그레이션 전에도 보호가 걸리게.
  const brk = cronBreakerDecision({
    status: res.status,
    streak: Number(job.fail_streak ?? 0),
    max: job.max_fail_streak == null ? DEFAULT_MAX_FAIL_STREAK : Number(job.max_fail_streak),
  });
  try {
    const saved = await dataStores.agents(itemsPool).query(
      `UPDATE org_cron SET last_run_at=$2, last_status=$3, last_summary=$4, next_run_at=$5,
          enabled=CASE WHEN run_once THEN false ELSE enabled END, updated_at=now()
        WHERE id=$1 AND tenant_id=$6 AND claim_id=$7 AND version=$8`,
      [job.id, startedIso, res.status, JSON.stringify(res.summary), nextIso, job.tenant_id, token, job.version]);
    if (!saved.rowCount) return res; // 새 실행이나 저장된 새 일정의 결과에 앞선 응답이 끼어들지 않는다.
  } catch (e) { logger.warn({ err: e, job: job.id }, "org_cron 상태 갱신 실패"); }
  // ⚠ 서킷 브레이커 카운터는 **따로** 쓴다(#1675 리뷰). 위 UPDATE 에 fail_streak 를 끼워 넣으면 그 컬럼이 없는 DB
  //  (마이그레이션 미실행·롤백)에서 **문 전체가 실패**해 last_run_at 이 안 써지고, 그러면 isDue 가 매 틱 due 로 읽어
  //  잡이 30초마다 돈다 — 고장을 막으려던 장치가 폭주를 만든다. 기록(위)과 보호(아래)는 서로를 깨뜨리면 안 된다.
  try {
    await dataStores.agents(itemsPool).query(`UPDATE org_cron SET fail_streak=$2 WHERE id=$1 AND tenant_id=$3 AND claim_id=$4 AND version=$5`,
      [job.id, brk.nextStreak, job.tenant_id, token, job.version]);
  } catch (e) { logger.warn({ err: (e as Error)?.message, job: job.id }, "연속 실패 카운터 갱신 실패(브레이커만 비활성)"); }
  logger.info({ job: job.id, action: job.action, status: res.status, streak: brk.nextStreak }, "cron job done");
  if (brk.disable && !job.run_once) await tripBreaker(job, brk.nextStreak, token);
  return res;
}

// 잡이 지금 due 인가 — cron_expr(절대) 또는 interval_sec(상대). tz(#778) = cron 벽시계 기준 = 조직 시간대.
function isDue(job: CronJob, now: number, tz: string): boolean {
  //  1회성 — 시각이 있으면 저장 뒤 첫 매치에, 없으면 다음 틱에. 실행되면 executeAndRecord 가 비활성화.
  if (job.run_once) return runOnceDue({ expr: job.cron_expr, lastRunAt: job.last_run_at, savedAt: job.updated_at, now, tz });
  //  절대(벽시계): «마지막 실행 이후 첫 매치가 지났나»(#3994 T4 · cron-due.ts).
  //   종전엔 «지금이 매치 분인가» 였는데 그건 30초 틱을 전제한 판정이라, 매니지드의 5분 격자 틱
  //   (CP 가 HTTP 로 부른다 — web.ts:115)에서 `30 4 * * *` 같은 잡이 그 분을 영영 못 만났다(실측 10일).
  //   매치 뒤 잡 id 로 정한 고정 지연만큼 늦춘다 — 정각에 몰린 잡들이 한 틱에 같이 뜨지 않게(cron-stagger.ts).
  if (job.cron_expr) return cronDue({ expr: job.cron_expr, lastRunAt: job.last_run_at, now, tz, offsetMs: cronStaggerOffsetMs(job.id, job.cron_expr, cronStaggerSec()) });
  // 상대(interval): last_run + interval 경과 시.
  const last = job.last_run_at ? new Date(job.last_run_at).getTime() : 0;
  return now - last >= Math.max(60, Number(job.interval_sec) || 600) * 1000;
}

/**
 * 틱 1회(#1437 중앙 모드) — **요청 컨텍스트 안에서** 부르면 itemsPool 파사드가 그 테넌트로 바인딩돼
 *  org_cron 조회·실행 전부가 그 테넌트 스코프가 된다. 잡 실행은 fire-and-forget(내부 락이 중첩 방지)
 *  이라 이 함수는 빨리 돌아온다 — HTTP 틱 엔드포인트에 그대로 얹어도 요청이 붙잡히지 않는다.
 */
export async function runSchedulerTickOnce(): Promise<void> { return tick(); }

// 워크스페이스 순회 (#2418) — 판정·대상 조회는 scheduler/tenant-fanout.ts(위탁 큐와 공유).
//  tick() 자체는 그대로다: **테넌트 컨텍스트 안에서 부르면** itemsPool 파사드가 그 테넌트로 바인딩돼
//  org_cron 조회·실행이 전부 그 스코프가 된다. 바뀐 것은 "누가 어떤 컨텍스트로 부르는가" 뿐이다.
async function tickAllTenants(): Promise<void> {
  const targets = await schedulerTargets();
  if (targets === null) return tick();     // 단일 테넌트 배포 — 종전 경로
  for (const t of rotate(targets, tenantRotation++)) {
    // 한 워크스페이스의 실패가 나머지를 막지 않는다(잡 단위 격리는 executeAndRecord 가 이미 한다).
    try { await withTenant(t, () => tick()); }
    catch (e) { logger.warn({ err: e, workspace: t.slug }, "scheduler tick failed (workspace)"); }
  }
}

async function tick(): Promise<void> {
  let jobs: StoredCron[];
  try { jobs = await q(itemsPool, `SELECT * FROM org_cron WHERE tenant_id=${TENANT_DEFAULT_EXPR}
    AND enabled=true AND (claim_until IS NULL OR claim_until<=clock_timestamp())`); }
  catch { return; } // 테이블 부재/DB 미연결 → 조용히 패스(다음 틱 재시도).

  //  #4742 수집 단위 표 — 지금 수집기 설정을 단위로 다시 맞춘다(워크스페이스마다 6시간에 한 번 · 이 컨텍스트가 그 워크스페이스).
  //   읽기 도구가 쓰기를 하지 않게 조회 경로가 아니라 여기서 한다. 안에서 시각을 보고 대부분의 틱은 바로 돌아온다. 기다리지 않는다.
  void import("../org/collect/unit-store.js").then((m) => m.ensureCollectorUnitsFresh()).catch(() => undefined);
  //  #4744 지속 수집 트리거(기본 주기 하나) — 때가 된 수집 단위의 담당자별로 Claude 커넥터 수집 실행을 띄우고, 저장 단계를 못 탄 실행을 마저
  //   처리한다. 안에서 워크스페이스마다 1분에 한 번만 일하고(대부분의 틱은 바로 돌아온다) 던지지 않는다. 기다리지 않는다.
  void import("../terminal/personal-liv.js").then(m=>m.personalTick()).catch(()=>undefined);
  void import("../org/collect/collect-schedule.js").then((m) => m.collectScheduleTick()).catch(() => undefined);

  const tz = await orgTimezone(); // 틱당 1회(캐시) — cron_expr 벽시계 기준.
  const now = Date.now();
  const tenant = currentTenant()?.id;
  const due = jobs.filter((job) => !occupied(executionKey(tenant, job)) && isDue(job, now, tz));
  const cap = cronMaxConcurrency();
  const { run, deferred } = pickCronRunnable(due, load(), cap);
  for (const job of run) {
    if (automationOf(job).kind === "workspace") {
      if (cap && load() >= cap) continue;
      const { result } = await startJob(job);
      void result.catch(err => logger.warn({ err, job: job.id }, "일정 실행 실패"));
      continue;
    }
    // 한 서버의 모든 시스템 일정을 합쳐 제한한다. 대기 중 저장·중지·즉시 실행될 수 있어
    // 슬롯을 얻은 뒤 현재 설정으로 다시 판정한다. 대기 자체는 사용자 예약 한도를 차지하지 않는다.
    void scheduledSystem.submit(tenant ?? "", job.id, async () => {
      const [fresh]: StoredCron[] = await q(itemsPool,
        `SELECT * FROM org_cron WHERE id=$1 AND tenant_id=${TENANT_DEFAULT_EXPR} AND enabled=true`, [job.id]);
      if (!fresh || automationOf(fresh).kind !== "system" || !isDue(fresh, Date.now(), tz)) return;
      if (cap && load() >= cap) return;
      await (await startJob(fresh)).result;
    }).catch(err => logger.warn({ err, job: job.id }, "시스템 자동화 실행 실패"));
  }
  if (deferred.length) {
    capStats.deferralsTotal += deferred.length;
    capStats.lastDeferredAt = new Date(now).toISOString();
    if (now - capStats.lastDeferLogAt >= DEFER_LOG_EVERY_MS) {
      capStats.lastDeferLogAt = now;
      logger.warn({ deferred: deferred.map((j) => j.id), running: running.size, cap, pool_waiting: itemsPool.waitingCount },
        "크론 동시 실행 상한에 걸려 잡을 다음 틱으로 미뤘다(CRON_MAX_CONCURRENCY)");
    }
  }
}

// 즉시 실행(온디맨드 'refresh now') — cron_run_now capability 가 호출. 스케줄과 무관하게 1회.
//  params(#5235) — **이번 1회에만** 잡 params 위에 얹는 값이다. 잡 행은 바꾸지 않는다.
export async function runCronById(id: string, params?: Record<string, unknown>, checked?: CronDefinition): Promise<{ status: string; summary: unknown }> {
  const rows = await q(itemsPool, `SELECT * FROM org_cron WHERE id=$1 AND tenant_id=${TENANT_DEFAULT_EXPR}
    AND ($2::jsonb IS NULL OR ${CRON_DEFINITION}=$2::jsonb)`, [id, checked ? cronDefinition(checked) : null]);
  if (!rows.length && checked) throw cronChanged();
  if (!rows.length) return { status: "error", summary: { error: "no such cron job: " + id } };
  const job = rows[0] as StoredCron;
  const started = await startJob(job, true, params);
  return started.result;
}

let timer: NodeJS.Timeout | null = null;

// 부팅 시 1회 호출(index.ts, 스키마 init 직렬 체인 후). 멱등(중복 호출 무시).
export function startScheduler(): void {
  if (timer) return;
  logger.info("scheduler started (in-process, org_cron)");
  //  잘못 쓴 CRON_STAGGER_SEC 는 조용히 기본값(꺼짐)으로 접힌다(cronStaggerSec) — 운영자가 켠 줄 알고 있지 않게 부팅 때 한 번 드러낸다.
  //   소수는 내려서 쓰므로(45.9 → 45) 읽지 못한 값이 아니다.
  const staggerRaw = process.env.CRON_STAGGER_SEC;
  const staggerSec = cronStaggerSec();
  if (staggerRaw != null && staggerRaw.trim() !== "" && Math.floor(Number(staggerRaw)) !== staggerSec) {
    logger.warn({ raw: staggerRaw, applied_sec: staggerSec }, "CRON_STAGGER_SEC 를 읽지 못해 기본값으로 적용했다(0 이상의 수만 쓴다 · 0 이면 끔)");
  } else {
    logger.info({ applied_sec: staggerSec }, "시각형 크론 고정 지연 폭(CRON_STAGGER_SEC · 0 이면 끔)");
  }
  const capRaw = process.env.CRON_MAX_CONCURRENCY;
  const cap = cronMaxConcurrency();
  if (capRaw != null && capRaw.trim() !== "" && Math.floor(Number(capRaw)) !== cap) {
    logger.warn({ raw: capRaw, applied: cap }, "CRON_MAX_CONCURRENCY 를 읽지 못해 기본값(끔)으로 적용했다(켜려면 1 이상의 정수 · 0 이면 끔)");
  } else {
    logger.info({ applied: cap }, "크론 동시 실행 상한(CRON_MAX_CONCURRENCY · 0 이면 끔 · 기본 끔)");
  }
  timer = setInterval(() => { tickAllTenants().catch((e) => logger.warn({ err: e }, "scheduler tick failed")); }, TICK_MS);
  if (timer.unref) timer.unref(); // 스케줄러 타이머가 프로세스 정상 종료를 막지 않게.
  // 기존 설치 이행(#586) — notion 활성 커넥터의 일일 full 스윕 잡이 없으면 생성(커넥터 재저장 없이도 적용).
  //  증분이 델타(변경 비례)로 바뀌면서 아카이브·멘션 제목·댓글 단독 변경의 수렴은 이 잡이 담보한다.
  void (async () => {
    try {
      const on = await q(itemsPool, `SELECT 1 FROM org_connector WHERE system='notion' AND enabled=true`);
      if (!on.length) return;
      await q(dataStores.agents(itemsPool),
        `INSERT INTO org_cron(id, label, action, params, interval_sec, enabled)
           VALUES('sync-notion-full','Notion 일일 전체 스윕(아카이브·완결성)','connector_sync','{"system":"notion","full":true}'::jsonb,86400,true)
         ON CONFLICT (tenant_id, id) DO NOTHING`);
    } catch (e) { logger.warn({ err: (e as Error)?.message }, "notion full 스윕 잡 보장 실패(비치명)"); }
  })();
}

// #1780 v2 §7-1 — 실-DB 스모크(scripts/app-cron-redeploy.itest.mjs)가 "재전개 직후 due 아님" 경계를 재기 위한 노출. 운영 호출 금지.
export const __test_isDue = isDue;
