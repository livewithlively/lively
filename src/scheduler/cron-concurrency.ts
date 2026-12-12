// 크론 동시 실행 상한 — due 잡을 한 틱에 전부 띄우면 DB 풀을 크론이 다 차지해 대화형 요청(검색·도구 호출)이
//  풀 대기로 멈출 수 있다. 상한을 켜면 넘는 잡은 띄우지 않고 due 로 남겨 다음 틱이 다시 본다(last_run_at 을 쓰지 않으므로 한 주기를 잃지 않는다).
//  판정은 순수 함수로 두어 테스트가 상한·순서 규칙을 직접 고정한다.
//
//  기본은 끔(0)이다. 상한은 잡 «수»만 센다 — 오래 기다리는 잡(connector_sync 는 수집 자식이 끝날 때까지 쥔다)이 풀은 거의 안 쓰면서
//   자리를 차지하고, 잡마다 시간 제한이 없어 멈춘 잡은 자리를 놓지 않으며(미룸은 실패가 아니라 경보도 없다), 실행 중 집합이
//   프로세스 전역이라 요청별 테넌시(공유 게이트웨이)에서는 모든 워크스페이스에 상한 하나가 걸린다. 잡이 많아 풀 대기가 보이는
//   설치만 env 로 켠다(예: 8). 현황은 /readyz 의 cron·dbPool.

export const DEFAULT_CRON_MAX_CONCURRENCY = 0;

/** `CRON_MAX_CONCURRENCY` → 상한. 0 = 끔(무제한 · 기본). 음수·숫자 아님·빈 값·0 과 1 사이 값은 기본값(끔). 소수는 내린다. */
export function cronMaxConcurrency(raw: string | undefined = process.env.CRON_MAX_CONCURRENCY): number {
  const s = (raw ?? "").trim();
  if (s === "") return DEFAULT_CRON_MAX_CONCURRENCY;
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0 || (n > 0 && n < 1)) return DEFAULT_CRON_MAX_CONCURRENCY;
  return Math.floor(n);
}

export interface CronCandidate { id: string; last_run_at?: string | Date | null }

/** 워크스페이스 순회 시작점을 틱마다 한 칸씩 옮긴다 — 상한이 전역이라 고정 순서면 앞 워크스페이스가 매 틱 빈자리를 먼저 가져간다. */
export function rotate<T>(items: T[], offset: number): T[] {
  if (items.length < 2) return items;
  const k = ((offset % items.length) + items.length) % items.length;
  return [...items.slice(k), ...items.slice(0, k)];
}

/**
 * 이번 틱에 띄울 잡과 미룰 잡을 가른다. 오래 기다린 잡(마지막 실행이 오래됐거나 한 번도 안 돈 잡)부터 자리를 준다 —
 *  조회 순서대로 채우면 같은 잡들이 매 틱 앞자리를 차지해 뒤쪽 잡이 계속 밀린다.
 */
export function pickCronRunnable<T extends CronCandidate>(due: T[], running: number, cap: number): { run: T[]; deferred: T[] } {
  if (cap <= 0) return { run: due, deferred: [] };
  const free = Math.max(0, cap - running);
  const ts = (j: T): number => {
    const t = j.last_run_at ? new Date(j.last_run_at).getTime() : Number.NaN;
    return Number.isNaN(t) ? Number.NEGATIVE_INFINITY : t;
  };
  const ordered = [...due].sort((a, b) => ts(a) - ts(b) || a.id.localeCompare(b.id));
  return { run: ordered.slice(0, free), deferred: ordered.slice(free) };
}
