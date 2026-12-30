import { newestModel } from './model-menu.js';

// #6336 — 현재 선택(빈 값 포함) > 하네스별 실제 사용값 > 현재 컴퓨터의 유효 기본값.
// 기억한 모델이 이 컴퓨터의 목록에 없으면 같은 계열의 가장 새 버전으로 간다(#6830). 회사가 그 버전을 없앴거나 이 컴퓨터의 AI가 모르는 것이다.
// 브라우저의 옛 공용 flags는 '선택만 한 값'일 수 있어 이 두 축의 기억으로 쓰지 않는다.
export type LastUsedModels = Record<string, Record<string, string> | undefined>;
export function modelDefault(
  choices: string[], fallback: string, name: string,
  explicit: Record<string, string> | undefined, used: Record<string, string> | undefined,
): string {
  const want = explicit && Object.hasOwn(explicit, name) ? explicit[name] : used?.[name];
  if (want === '' || (typeof want === 'string' && choices.includes(want))) return want;
  const next = want && name === '--model' ? newestModel(want, choices) : fallback;
  return [next, fallback].find((v) => v && choices.includes(v)) ?? '';
}
