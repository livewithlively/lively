// 노드 저장 공간 화면의 순수 조각(#6097) — 정리 기준 기본값을 화면에 «비우면 N GB» 로 보여 준다.
//
//  ⚠ 정본은 노드에서 도는 kit 러너다(kit/cli/node-action-core.mjs defaultThresholds) — 실제로 쓰는 값은 그쪽이 그 컴퓨터의 디스크로 정한다.
//   여기는 **보여 주기용 같은 식**이다. 두 식이 갈라지면 화면이 말한 기준과 실제 기준이 달라진다 — node-storage-view.test 가 둘을 대조한다.
export const GB = 1e9;

/** (순수) 디스크 크기 비례 기본값(설계 D4) — 시작 = min(20GB, 10%) 남음 · 목표 = min(40GB, 20%) 남음. 크기를 모르면 상한값. */
export function defaultThresholdsBytes(totalBytes: number | null | undefined): { pressureFreeBytes: number; targetFreeBytes: number } {
  const t = Number(totalBytes);
  if (!Number.isFinite(t) || t <= 0) return { pressureFreeBytes: 20 * GB, targetFreeBytes: 40 * GB };
  return { pressureFreeBytes: Math.min(20 * GB, t * 0.10), targetFreeBytes: Math.min(40 * GB, t * 0.20) };
}

/**
 * (순수) 화면용 — GB 소수 한 자리. 쉬는 기간은 정해 두지 않으면 남은 공간으로 정한다(kit idleDaysFor — #6183):
 *  시작 기준 아래 1일 · 그 절반(critical_free_gb) 아래 6시간. 그래서 기본값 idle_days 는 null 이다(고정 «3일» 이 아니다).
 */
export function defaultThresholdsGb(totalBytes: number | null | undefined): { pressure_free_gb: number; target_free_gb: number; idle_days: null; critical_free_gb: number } {
  const d = defaultThresholdsBytes(totalBytes);
  return { pressure_free_gb: Math.round(d.pressureFreeBytes / GB * 10) / 10, target_free_gb: Math.round(d.targetFreeBytes / GB * 10) / 10, idle_days: null,
    critical_free_gb: Math.round(d.pressureFreeBytes / 2 / GB * 10) / 10 };
}
