// v2/messenger-link.ts — 본인 확인(#/messenger-link/<한 번짜리 글>) (#6668): 메신저(슬랙)에서 리브가 준 주소로 온 사람이 그 메신저 계정을 자기 라이블리 계정에 잇는 자리.
//  규칙은 서버가 정한다(src/messenger/link.ts — 메신저가 확인한 이메일 = 내 이메일일 때만). 이 화면은 먼저 묻고(확인만), 사람이 눌러야 잇는다.
//  링크의 글은 한 번 쓰고 버리는 값이라 읽자마자 주소창에서 지운다 — 방문 기록 · 화면 공유에 남지 않게.
import { api, el } from '../core.js';

interface LinkView { status: 'ready' | 'linked' | 'email_mismatch' | 'expired'; messenger_name: string | null; message: string }
const ask = (token: string, confirm: boolean): Promise<LinkView> => api('/api/ui/me/messenger-link', { method: 'POST', body: JSON.stringify({ token, confirm }) }) as Promise<LinkView>;
const TITLE: Record<LinkView['status'], string> = { ready: '이 메신저 계정이 본인 것인가요?', linked: '이어졌어요', email_mismatch: '여기서는 이을 수 없어요', expired: '쓸 수 없는 링크예요' };

export function renderMessengerLink(host: HTMLElement, token: string): void {
  try { history.replaceState(null, '', location.pathname + location.search + '#/messenger-link'); } catch { /* 주소를 못 바꿔도 링크는 한 번만 쓰인다 */ }
  const title = el('h1', { text: '확인하는 중이에요…' }), sub = el('p', { class: 'ask-page-sub' }), who = el('div', { class: 'ask-page-note', hidden: true }), act = el('p', {});
  host.replaceChildren(el('div', { class: 'ask-page', role: 'status' }, el('header', { class: 'ask-page-head' }, title, sub), who, act));

  const paint = (v: LinkView): void => {
    title.textContent = TITLE[v.status] ?? '확인하지 못했어요';
    sub.textContent = v.message;
    who.hidden = !v.messenger_name; who.textContent = v.messenger_name ? `메신저 이름: ${v.messenger_name}` : '';
    act.replaceChildren(...(v.status === 'ready' ? [button] : v.status === 'linked' ? [el('span', { class: 'pn-fine', text: '이 창은 닫으셔도 됩니다.' })] : []));
  };
  const failed = (e: unknown): void => { title.textContent = '확인하지 못했어요'; sub.textContent = String((e as Error)?.message || e); act.replaceChildren(); };
  const button = el('button', { class: 'btn btn-primary', type: 'button', text: '내 계정과 잇기' }) as HTMLButtonElement;
  button.addEventListener('click', () => { button.disabled = true; ask(token, true).then(paint, failed); });
  if (!token) { paint({ status: 'expired', messenger_name: null, message: '메신저에서 받은 주소를 다시 열어 주세요.' }); return; }
  ask(token, false).then(paint, failed);
}
