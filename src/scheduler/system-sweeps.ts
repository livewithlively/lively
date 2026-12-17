// 셀프호스트의 한 시점에 돌아온 정비들은 대상 워크스페이스를 한 번만 찾는다.
// 조회·실행은 매니지드와 같은 제한과 테넌트 문맥을 사용한다.
import { currentTenant } from "../org/tenant-context.js";
import { logger } from "../log.js";
import { dispatchSweeps } from "../sessions/sweep-targets.js";
import { forEachTenant, schedulerTargets } from "./tenant-fanout.js";
import { checkIndexWork, needsIndexCheck } from "./index-work.js";
import { runSystemWork } from "./system-work.js";

interface Pending {
  key: string;
  run: () => Promise<unknown>;
  started: Promise<void>[];
  done: Promise<void>;
  finish: () => void;
}

export function createSweepBatch(targets = schedulerTargets) {
  const pending = new Map<string, Pending>();

  async function flush(): Promise<void> {
    const batch = [...pending.values()];
    pending.clear();
    try {
      await forEachTenant("system-sweeps", async () => {
        const owner = currentTenant()?.id ?? "";
        await dispatchSweeps(batch.filter(job => needsIndexCheck(job.key)), job => {
          const work = runSystemWork(owner, job.key, () => checkIndexWork(job.key, job.run));
          job.started.push(work.catch(err => logger.warn({ err, job: job.key, owner }, "정비 실행 실패")));
        });
      }, targets);
    } catch (err) {
      logger.warn({ err }, "정비 대상 열거 실패");
    } finally {
      // 선행 작업을 기다리는 호출자(상태 복구 후 유휴 회수)는 그 작업의 완료만 기다린다.
      for (const job of batch) void Promise.all(job.started).then(job.finish);
    }
  }

  return (key: string, run: Pending["run"]): Promise<void> => {
    const existing = pending.get(key);
    if (existing) return existing.done;
    let finish!: () => void;
    const done = new Promise<void>(resolve => { finish = resolve; });
    if (!pending.size) setImmediate(() => void flush());
    pending.set(key, { key, run, started: [], done, finish });
    return done;
  };
}

export const scheduleSelfHosted = createSweepBatch();
