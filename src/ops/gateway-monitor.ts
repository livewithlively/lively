// #6412 게이트웨이가 밀린 순간을 찾는다. 요청 본문·세션 식별자 없이 프로세스당 분당 한 줄,
// 타이머가 1초 이상 늦으면 실행을 재개한 첫 틱에 즉시 남긴다.
import { PerformanceObserver } from "node:perf_hooks";
import { logger } from "../log.js";

type PoolCounts = { totalCount: number; idleCount: number; waitingCount: number };
type PaneCounts = { running: number; queued: number; peakQueue: number; started: number; joined: number; failed: number };

export function gatewaySampler(pool: PoolCounts, panes: () => PaneCounts | undefined, now = performance.now()) {
  let last = now, since = now;
  let gcMs = 0, longestGcMs = 0, peakWaiting = 0, maxLagMs = 0;
  return {
    gc(ms: number) {
      gcMs += ms;
      longestGcMs = Math.max(longestGcMs, ms);
    },
    sample(at: number) {
      maxLagMs = Math.max(maxLagMs, at - last - 1000);
      peakWaiting = Math.max(peakWaiting, pool.waitingCount);
      last = at;
      if (maxLagMs < 1000 && at - since < 60_000) return;
      const { rss, heapUsed } = process.memoryUsage();
      const out = {
        intervalMs: Math.round(at - since), maxLagMs: Math.round(maxLagMs),
        rssMb: Math.round(rss / 1048576), heapMb: Math.round(heapUsed / 1048576),
        gcMs: Math.round(gcMs), longestGcMs: Math.round(longestGcMs),
        dbPool: { total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount, peakWaiting },
        panes: panes(),
      };
      since = at;
      gcMs = longestGcMs = peakWaiting = maxLagMs = 0;
      return out;
    },
  };
}

export function startGatewayMonitor(pool: PoolCounts, panes: () => PaneCounts | undefined): () => void {
  const sampler = gatewaySampler(pool, panes);
  const gc = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) sampler.gc(entry.duration);
  });
  gc.observe({ entryTypes: ["gc"] });
  const timer = setInterval(() => {
    const gatewayLoad = sampler.sample(performance.now());
    if (!gatewayLoad) return;
    if (gatewayLoad.maxLagMs >= 1000) logger.warn({ gatewayLoad }, "게이트웨이 타이머 지연");
    else logger.info({ gatewayLoad }, "게이트웨이 부하");
  }, 1000);
  timer.unref();
  return () => { clearInterval(timer); gc.disconnect(); };
}

export async function traceSessionSweep<T>(job: string, run: () => Promise<T>): Promise<T> {
  const started = performance.now();
  logger.info({ job }, "세션 점검 시작");
  try {
    return await run();
  } finally {
    logger.info({ job, durationMs: Math.round(performance.now() - started) }, "세션 점검 종료");
  }
}
