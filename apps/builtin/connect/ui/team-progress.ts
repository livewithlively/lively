// team-progress.ts — 팀 랜딩 온보딩의 «어디까지 왔나» 퍼센트(#6584). 순수 함수만 둔다(시험: scripts/team-progress.test.mjs).
//
//  원준 2026-12-21: «조작이 시간이 조금씩 걸리는데 제대로 진행 중인지 헷갈린다 · 퍼센트가 실제로 증가하는 모습을 보여 줘야 하고 멈춰 있지 않아야 한다».
//  얼마나 남았는지 정확히는 모른다(AI 가 화면을 조작하는 시간은 그때그때 다르다). 그래서 두 값을 섞는다:
//   ① 바닥 — 끝난 걸음으로 정해지는 값(세 칸 막대 · 서버가 알려 준 온보딩 걸음). 걸음이 끝나야만 오른다.
//   ② 흐름 — 지금 걸음 안에서 지난 시간만큼 다음 바닥을 향해 다가간다. 다음 바닥에는 닿지 않는다(걸음이 끝나야 넘어간다).
//  보이는 값은 내려가지 않는다(teamPercentShown).

/** 세 칸(AI 계정 · 슬랙 · 리브)의 몫 — 합 100. 리브가 슬랙에 들어오는 칸이 가장 길다. */
export const TEAM_SHARE: readonly [number, number, number] = [20, 25, 55];

const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, Number.isFinite(n) ? n : lo));

/**
 * 바닥과 다음 바닥. bars 는 칸마다 0~1(끝난 칸 1 · 지금 칸은 그 칸의 걸음 중 끝난 비율 · 아직인 칸 0), stepOf 는 지금 칸의 걸음 하나가 그 칸에서 차지하는 비율(0~1).
 *  지금 칸이 없으면(다 끝남) floor = ceil = 100.
 */
export function teamPercentSpan(bars: readonly number[], now: number | null, stepOf: number): { floor: number; ceil: number } {
  let floor = 0;
  for (let i = 0; i < TEAM_SHARE.length; i++) floor += TEAM_SHARE[i] * clamp(bars[i] ?? 0, 0, 1);
  if (now == null || now < 0 || now >= TEAM_SHARE.length) return { floor: clamp(Math.round(floor), 0, 100), ceil: clamp(Math.round(floor), 0, 100) };
  const ceil = floor + TEAM_SHARE[now] * clamp(stepOf, 0, 1);
  return { floor: clamp(floor, 0, 99), ceil: clamp(ceil, 0, 99) };
}

/** 보이기 시작하는 값 — 0% 는 «아무것도 안 됐다» 로 읽혀 3 에서 시작한다. 가입하며 슬랙에 앱을 먼저 추가했으면(#6783) 그 칸의 몫을 얹는다. */
export function teamPercentStart(slackFirst: boolean): number {
  return 3 + (slackFirst ? TEAM_SHARE[1] : 0);
}

/** 한 걸음이 보통 걸리는 시간 — 이만큼 지나면 그 걸음 몫의 63% 쯤 왔다고 본다. */
export const TEAM_STEP_MS = 40_000;

/** 지금 걸음에서 지난 시간만큼 다음 바닥으로 다가간 값. 다음 바닥의 92% 지점을 넘지 않는다. */
export function teamPercentCreep(span: { floor: number; ceil: number }, elapsedMs: number, stepMs = TEAM_STEP_MS): number {
  const room = Math.max(0, span.ceil - span.floor) * 0.92;
  const t = clamp(elapsedMs, 0, Number.MAX_SAFE_INTEGER);
  return span.floor + room * (1 - Math.exp(-t / Math.max(1, stepMs)));
}

/** 보이는 값 — 정수 · 내려가지 않는다 · 끝나기 전에는 99 를 넘지 않는다. */
export function teamPercentShown(prev: number, value: number, done: boolean): number {
  if (done) return 100;
  return clamp(Math.max(Math.floor(prev), Math.floor(value)), 0, 99);
}

/**
 * 리브 칸(슬랙 앱 만들기 → 슬랙에 들어가기 → 첫 인사)의 진행(0~1)과 지금 칩(0~2 · 3 = 다 끝남).
 *  서버의 온보딩 걸음(steps_done)은 맨 끝의 도구 호출에서 한꺼번에 선다 — 그 앞(슬랙 앱 화면 조작)은 화면이 본 박자로 가늠한다:
 *  beats = 이 칸에서 사람에게 넘겼다가 돌려받은 횟수 + 답을 받은 물음 수(워크스페이스 고르기 · 설치 허용 · 동의 · 채널 고르기).
 */
export function teamAgentProgress(stepsDone: readonly string[], greetingPosted: boolean, beats = 0): { ratio: number; chip: number } {
  const has = (k: string): boolean => stepsDone.includes(k);
  if (greetingPosted || has('greeting')) return { ratio: 1, chip: 3 };
  if (has('bridge')) return { ratio: 0.85, chip: 2 };
  const b = Math.max(0, Math.floor(beats));
  const ratio = Math.min(0.72, b * 0.18);
  return { ratio: has('agent') ? Math.max(ratio, 0.78) : ratio, chip: has('agent') || b >= 3 ? 2 : b >= 1 ? 1 : 0 };
}

/** 고른 도구를 이어서 연결하는 동안의 바닥과 다음 바닥 — 도구마다 몫이 같다. 끝난(건너뛴) 도구 수로만 오른다. */
export function teamToolSpan(over: number, total: number): { floor: number; ceil: number } {
  const n = Math.max(1, Math.floor(total));
  const at = clamp(Math.floor(over), 0, n);
  return { floor: clamp((at / n) * 100, 0, 99), ceil: clamp((Math.min(n, at + 1) / n) * 100, 0, 99) };
}
