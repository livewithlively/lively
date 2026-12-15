// #6336 — 현재 선택(빈 값 포함) > 하네스별 실제 사용값 > 현재 컴퓨터의 유효 기본값.
// 브라우저의 옛 공용 flags는 '선택만 한 값'일 수 있어 이 두 축의 기억으로 쓰지 않는다.
export type LastUsedModels = Record<string, Record<string, string> | undefined>;
export function modelDefault(
  choices: string[], fallback: string, name: string,
  explicit: Record<string, string> | undefined, used: Record<string, string> | undefined,
): string {
  const want = explicit && Object.hasOwn(explicit, name) ? explicit[name] : used?.[name];
  if (want === '' || (typeof want === 'string' && choices.includes(want))) return want;
  return choices.includes(fallback) ? fallback : '';
}
