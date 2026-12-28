// greeting.ts — 시간대 인사 한 벌. 홈과 대시보드가 따로 정해 새벽 1시에 «좋은 아침» 과 «늦은 밤» 이 함께 섰다(#6920).
export function greetingAt(hour: number): string {
  if (hour < 5) return '늦은 밤이에요';
  if (hour < 11) return '좋은 아침이에요';
  if (hour < 17) return '좋은 오후예요';
  if (hour < 22) return '좋은 저녁이에요';
  return '늦은 밤이에요';
}
