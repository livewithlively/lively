// 첫(전량) 수집의 진도(#6921) — 끊긴 실행이 처음부터 다시 읽지 않고 이어 읽게 한다.
//
//  왜: 커서(max_updated_iso)는 실행이 끝까지 성공해야 앞으로 간다. 그래서 첫 수집이 배포 재기동이나 12시간 상한에 끊기면
//   다음 실행이 첫 채널부터 다시 읽었다. 슬랙은 마켓플레이스에 오르지 않은 앱에 기록 · 답글 조회를 느리게 주어(한 번에 15건)
//   채널 23개 · 글 1,377개에도 몇 시간이 걸린다 — 그보다 자주 배포하면 첫 수집이 끝나지 않는다.
//
//  무엇을 적나: connector_state.cursor 의 `sweep` 칸 하나.
//   · started — 이 첫 수집을 처음 시작한 때(DB 시계). 다 읽으면 커서를 이보다 뒤로 보내지 않는다 — 먼저 읽은 채널에 그 뒤로
//     달린 답글을 다음 증분이 받는다.
//   · max     — 지금까지 본 가장 늦은 시각. 남은 채널이 없어 새로 본 글이 0건이어도 커서를 적을 수 있다.
//   · done    — 끝까지 읽은 단위와 그때. · part — 읽다 만 단위의 «여기까지».
//
//  약속: 적기 전에 그때까지 받은 자료를 먼저 저장한다(flush). 저장에 실패한 것이 있으면 그 뒤로는 적지 않는다 —
//   적으면 못 담은 자료를 다시 읽을 기회가 사라진다.

export interface SweepState {
  started: string;
  max?: string;
  done: Record<string, string>;
  part: Record<string, string>;
}

const strMap = (v: unknown): Record<string, string> =>
  v && typeof v === "object" && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string"))
    : {};

/** 커서에 적힌 진도를 읽는다 — 모양이 어긋나면 null(처음부터 읽는다). */
export function parseSweepState(cursor: Record<string, unknown> | null): SweepState | null {
  const s = cursor?.sweep as Record<string, unknown> | undefined;
  if (!s || typeof s.started !== "string" || !Number.isFinite(Date.parse(s.started))) return null;
  const max = typeof s.max === "string" && Number.isFinite(Date.parse(s.max)) ? s.max : undefined;
  return { started: s.started, ...(max ? { max } : {}), done: strMap(s.done), part: strMap(s.part) };
}

export interface SweepIo {
  /** 지금까지 받은 자료를 저장한다. */
  flush(): Promise<void>;
  /** 이 실행에서 저장에 실패한 것이 있나 — 있으면 진도를 적지 않는다. */
  failed(): boolean;
  /** 지금까지 본 가장 늦은 시각(ms · 없으면 0). */
  maxMs(): number;
  save(state: SweepState): Promise<void>;
}

/** 커넥터가 전량 수집 중에 부르는 진도. 단위 이름(key)에는 범위를 가르는 값(워크스페이스 · 시작일)을 커넥터가 넣는다. */
export class SweepProgress {
  private readonly state: SweepState;
  /** 커넥터가 한 번이라도 썼나 — 안 쓰는 커넥터의 커서에는 아무것도 남기지 않는다. */
  used = false;
  constructor(saved: SweepState | null, nowIso: string, private readonly io: SweepIo) {
    this.state = saved ?? { started: nowIso, done: {}, part: {} };
  }
  get startedIso(): string { return this.state.started; }
  get savedMaxMs(): number { return this.state.max ? Date.parse(this.state.max) : 0; }

  /** 이미 끝까지 읽은 단위면 그 읽은 때(ms). */
  doneAt(key: string): number | null {
    this.used = true;
    const ms = Date.parse(this.state.done[key] ?? "");
    return Number.isFinite(ms) ? ms : null;
  }
  /** 읽다 만 단위면 «여기까지». */
  resumeAt(key: string): string | undefined { this.used = true; return this.state.part[key]; }

  async page(key: string, at: string): Promise<void> {
    await this.write(() => { this.state.part[key] = at; });
  }
  async done(key: string, startedMs: number): Promise<void> {
    await this.write(() => { delete this.state.part[key]; this.state.done[key] = new Date(startedMs).toISOString(); });
  }
  private async write(change: () => void): Promise<void> {
    this.used = true;
    await this.io.flush();
    if (this.io.failed()) return;
    change();
    const max = Math.max(this.savedMaxMs, this.io.maxMs());
    if (max > 0) this.state.max = new Date(max).toISOString();
    await this.io.save(this.state);
  }
}
