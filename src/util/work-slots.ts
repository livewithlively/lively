export class WorkSlotTimeout extends Error {}

/** FIFO로 기다리며, 시작 기한이 지났거나 취소된 요청은 실행하지 않는다. 서로 다른 작업은 인스턴스를 나눠 쓴다. */
export class WorkSlots {
  constructor(private readonly label: string) {}
  private active = 0;
  private readonly queue = new Set<{ limit: number; start(): void }>();

  private pump(): void {
    for (const waiter of this.queue) {
      if (this.active >= waiter.limit) return;
      this.queue.delete(waiter);
      waiter.start();
    }
  }

  take(limit: number, deadline?: number, signal?: AbortSignal): Promise<() => void> {
    return new Promise((resolve, reject) => {
      if (!Number.isInteger(limit) || limit < 1) throw new Error(`동시 ${this.label} 수가 잘못됐습니다.`);
      let timer: NodeJS.Timeout | undefined;
      const clear = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
      };
      const cancel = () => {
        clear();
        const waiting = this.queue.delete(waiter);
        reject(signal?.aborted
          ? new Error(`${this.label} 작업을 취소했습니다.`)
          : new WorkSlotTimeout(`${this.label} 순서를 기다리다 기한이 지났습니다.`));
        if (waiting) this.pump();
      };
      const waiter = { limit, start: () => {
        if (signal?.aborted || (deadline != null && deadline <= Date.now())) return cancel();
        clear();
        this.active++;
        let given = false;
        resolve(() => {
          if (given) return;
          given = true;
          this.active--;
          this.pump();
        });
      } };
      if (signal?.aborted || (deadline != null && deadline <= Date.now())) return cancel();
      signal?.addEventListener("abort", cancel, { once: true });
      if (deadline != null) timer = setTimeout(cancel, deadline - Date.now());
      this.queue.add(waiter);
      this.pump();
    });
  }
}
