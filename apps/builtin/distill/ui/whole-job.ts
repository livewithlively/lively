// 자동 실행 카드가 어느 증류 잡을 대표로 보일지 고르는 데 쓴다(web/lib/stage-job-pick.ts 의 prefer).
/**
 * 증류 잡이 한 증류기에 묶이지 않았나 — 켜진 레인 전부를 접수하는 **전체 잡**인가.
 *  서버 판정(server/distill/ensure-job.ts 의 pinnedTo)과 같다: params.distiller 가 비지 않은 문자열일 때만 묶인 것이다.
 */
export function isWholeDistillJob(j: { params?: unknown }): boolean {
  const p = j.params;
  const v = p && typeof p === 'object' ? (p as Record<string, unknown>).distiller : undefined;
  return !(typeof v === 'string' && v.trim());
}
