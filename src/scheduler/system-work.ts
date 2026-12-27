// 서버 공통 정비 실행기. 대기·실행 중인 동일 작업은 합치고 워크스페이스를 번갈아 뽑는다.
// 뒤 작업을 앞 작업의 finally에서 시작해도 등록 당시의 테넌트와 권한을 사용해야 한다.
import { AsyncLocalStorage } from "node:async_hooks";
import { itemsPool } from "../db/client.js";

export class SystemWorkQueue {
  private readonly waiting = new Map<string, Array<() => void>>();
  private readonly outstanding = new Map<string, Promise<void>>();
  private active = 0;

  /** crowded — 참인 동안에는 한 번에 하나만 돌린다. 멈추지는 않으므로 밀린 정비가 굶지 않는다. 하나가 끝나거나 새로 들어올 때 다시 본다. */
  constructor(private readonly limit: number, private readonly crowded = () => false) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError("invalid system work limit");
  }

  submit(owner: string, key: string, work: () => Promise<unknown>): Promise<void> {
    const id = JSON.stringify([owner, key]);
    const existing = this.outstanding.get(id);
    if (existing) { this.pump(); return existing; }
    const run = AsyncLocalStorage.bind(work);
    let start!: () => void;
    const completion = new Promise<void>((resolve, reject) => {
      start = () => {
        this.active++;
        void Promise.resolve().then(run).then(() => resolve(), reject);
      };
    }).finally(() => {
      this.active--;
      this.outstanding.delete(id);
      this.pump();
    });
    this.outstanding.set(id, completion);
    const bucket = this.waiting.get(owner) ?? [];
    bucket.push(start);
    this.waiting.set(owner, bucket);
    this.pump();
    return completion;
  }

  private pump(): void {
    while (this.active < (this.crowded() ? 1 : this.limit) && this.waiting.size) {
      const [owner, bucket] = this.waiting.entries().next().value!;
      this.waiting.delete(owner);
      const start = bucket.shift()!;
      if (bucket.length) this.waiting.set(owner, bucket);
      start();
    }
  }
}

// 배차와 시간에 민감한 알림·회수는 느린 색인 작업을 기다리지 않게 한다.
const priority = new Set(["task-dispatch", "awaiting-notify", "session-stop-rule", "node-stop-rule",
  "login-job-reap", "app-job-sweep", "agent-job-sweep", "ai-run-sweep", "push-person"]);
const urgent = new SystemWorkQueue(3);
// 나머지는 요청과 같은 풀을 쓴다. 요청이 연결을 기다리기 시작하면 자리를 내준다(#6820 — 정비가 몰린 분일수록 대기가 길었다).
//  풀은 빈 연결이 있어도 요청을 잠깐 줄에 세우므로 둘을 함께 본다.
const regular = new SystemWorkQueue(4, () => itemsPool.waitingCount > 0 && itemsPool.idleCount === 0);

export function runSystemWork(owner: string, key: string, work: () => Promise<unknown>): Promise<void> {
  return (priority.has(key) ? urgent : regular).submit(owner, key, work);
}
