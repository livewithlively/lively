// 커서 전진 불변식(#1313 R44) — run-sync 의 "모든 단계 성공 후에만 전진"을 담는 **순수** 판정.
//  DB·네트워크 무의존 leaf 라 단위 테스트로 조건 조합을 고정한다(sync-cursor.test.ts).
//  구 run-sync.ts 의 커서 전진 블록을 그대로 옮긴 것 — 조건을 바꾸지 말고, 바꿔야 하면 테스트부터 바꿔라.
import type { PostSyncResult } from "./types.js";

export const CURSOR_EPSILON_MS = 1000; // strict greater-than 커서의 동일 ms 경계 유실 방지 재폴링(멱등이라 무비용).

/** 바깥의 목록·검색에 늦게 나타나는 시간. 이미 읽은 위치보다 조금 먼저 만든 항목은 그 뒤에 새로 들어온 것으로 본다. */
const LATE_MS = 3_600_000;

/**
 * 구독한 업무에 알릴 변경의 기준 시각(ms) — 이 범위를 지난 수집이 어디까지 읽었나.
 *  처음 읽는 범위(읽은 위치 없음)면 undefined 다. 과거 자료로 업무가 한꺼번에 시작되지 않게 아무것도 알리지 않는다.
 *  전체를 다시 읽는 실행(full)도 수집기의 읽은 위치를 쓴다. 새로 맡은 단위만 읽는 판(takeover)은 그 단위의 읽은 위치를 쓴다.
 */
export function eventsFrom(prevMs: number, full = false, pass?: { kind: "cursor" | "takeover"; since: string | null }): number | undefined {
  const readMs = pass?.kind === "takeover" && !full ? Date.parse(pass.since ?? "") : prevMs;
  return readMs > 0 ? readMs - LATE_MS : undefined;
}

export interface CursorPlanInput {
  /** 저장돼 있던 커서 시각(ISO) 원문 — 문자열이 아니면 '없음' 취급. */
  prevIso: unknown;
  /** prevIso 의 ms(파싱 실패/부재는 0). */
  prevMs: number;
  /** 이번 run 이 관측한 최대 updated_at ms. */
  maxMs: number;
  /**
   * 이 수집을 시작한 때(ms · DB 시계). 커서는 이보다 뒤로 가지 않는다(#6921) — 오래 도는 실행은 먼저 읽은 채널 · 저장소에
   *  그 뒤로 생긴 것을 못 봤는데, 마지막에 읽은 쪽의 새 글이 커서를 그 너머로 밀면 다음 증분도 건너뛴다.
   */
  startMs?: number;
  /** 항목 단위 미러 실패 수(#541) — 1건이라도 있으면 시각커서 전진 금지. */
  mirrorFailures: number;
  /** 커서에 저장돼 있던 재시도 목록(변경 여부 대사용). */
  prevRetry: string[];
  /** 커넥터 postSync 훅의 반환값(훅 없으면 null). */
  post: PostSyncResult | null;
  /** 커서에 저장돼 있던 이어 읽기 표식(변경 여부 대사용). */
  prevState?: unknown;
}

export interface CursorPlan {
  /** 훅이 요구한 동결 — run 을 실패로 보고(exit 1) 커서를 **기록하지 않는다**. */
  freeze: boolean;
  /** 시각커서 전진 여부(로그·기록 페이로드 결정). */
  advance: boolean;
  /** connector_state 에 기록할 커서(없으면 기록 자체를 생략 — 무변경 write 노이즈 방지). */
  write: Record<string, unknown> | null;
}

/**
 * 커서 기록 계획 — 전진/동결 판정 한 곳.
 *  · 훅이 freezeCursor 를 반환하면 무조건 동결(적재분은 멱등 보존, 다음 run 이 같은 윈도 재수집).
 *  · 시각커서는 **미러 실패 0 이고 관측 최대가 이전보다 클 때만** 전진하고, 수집을 시작한 때를 넘지 않는다(시계 추측 금지: 0건/무진전이면 유지).
 *  · 이어 읽기 표식(post.state, #6921)은 **미러 실패가 0일 때만** 기록한다 — 시각이 안 올라도(지운 것뿐인 실행 · 0건) 표식은 나아간다.
 *  · 재시도 목록만 바뀐 경우(#586 부분 성공)는 기존 시각커서를 그대로 보존한 채 retry_ids 만 기록한다.
 */
export function planCursorWrite(inp: CursorPlanInput): CursorPlan {
  if (inp.post?.freezeCursor) return { freeze: true, advance: false, write: null };
  const retryIds = inp.post?.retryIds ?? null;
  const maxMs = inp.startMs !== undefined && Number.isFinite(inp.startMs) ? Math.min(inp.maxMs, inp.startMs) : inp.maxMs;
  const advance = inp.mirrorFailures === 0 && maxMs > inp.prevMs;
  const retryChanged = retryIds != null
    && (retryIds.length !== inp.prevRetry.length || retryIds.some((x) => !inp.prevRetry.includes(x)));
  const state = inp.mirrorFailures === 0 ? inp.post?.state : undefined;
  const stateChanged = state !== undefined && JSON.stringify(state) !== JSON.stringify(inp.prevState);
  //  표식을 쓰는 커넥터인데 이번에 못 적으면(적재 실패) 저장돼 있던 표식을 지킨다 — 커서는 통째로 덮어써진다.
  const keepState = state ?? (inp.post?.state !== undefined ? inp.prevState : undefined);
  if (!advance && !retryChanged && !stateChanged) return { freeze: false, advance, write: null };
  return {
    freeze: false,
    advance,
    write: {
      ...(advance ? { max_updated_iso: new Date(maxMs).toISOString() }
        : (typeof inp.prevIso === "string" && inp.prevIso ? { max_updated_iso: inp.prevIso } : {})),
      ...(retryIds != null ? { retry_ids: retryIds } : {}),
      ...(keepState !== undefined ? { state: keepState } : {}),
    },
  };
}

/**
 * #2243 3차 — 앱 상세의 «언제부터»(config.backfill_since)를 증분 since 의 **하한**으로 쓴다.
 *  · 첫 수집(커서 없음): backfill_since 가 곧 since — 그 날짜 이후만 읽는다.
 *  · 증분: 커서가 더 최신이므로 커서가 이긴다(과거로 되돌아가 다시 읽지 않는다).
 *  날짜가 아니면(오타·빈 값) 무시한다 — 설정 한 칸 때문에 수집이 멈추면 안 된다.
 */
export function sinceFloor(since: string | undefined, backfillSince: unknown): string | undefined {
  const b = typeof backfillSince === "string" ? backfillSince.trim() : "";
  const bMs = b ? Date.parse(b.length === 10 ? b + "T00:00:00Z" : b) : NaN;
  if (!Number.isFinite(bMs)) return since;
  const bIso = new Date(bMs).toISOString();
  if (!since) return bIso;
  const sMs = Date.parse(since);
  if (!Number.isFinite(sMs)) return bIso;
  return sMs >= bMs ? since : bIso;
}
