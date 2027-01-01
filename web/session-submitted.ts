// 화면에서 메시지·답변을 보냈다는 사실만 셸에 알린다. 열람이나 서버가 넣은 지시는 해당하지 않는다.
export const SESSION_SUBMITTED = 'lively:session-submitted';
export function noteSubmitted(id: string): void {
  if (id && typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(SESSION_SUBMITTED, { detail: { id } }));
}
