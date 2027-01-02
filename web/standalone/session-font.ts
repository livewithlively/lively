/** 실행 중인 터미널, 지난 대화와 설정 창이 같은 값을 읽는다. */
export function sessionFontSize(saved: unknown): number {
  const size = Number(saved);
  return Number.isFinite(size) && size > 0 ? Math.max(6, Math.min(72, size)) : 14;
}
