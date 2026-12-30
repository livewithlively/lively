// v2/messenger-link.ts — 계정 연결(#/messenger-link/<한 번짜리 글>) (#6668 · #6709): 슬랙에서 리브가 준 주소로 온 사람이 그 슬랙 계정을 자기 라이블리 계정에 잇는 자리.
//  규칙은 서버가 정한다(src/messenger/link.ts). 이메일이 같으면 누르는 것으로 끝나고, 다르면 여기 보인 번호를 슬랙에서 리브에게 보내야 이어진다. 그동안 이 화면은 이어졌는지 되묻는다.
//  링크의 글은 한 번 쓰고 버리는 값이라 읽자마자 주소창에서 지운다 — 방문 기록 · 화면 공유에 남지 않게.
import { api, el, sayInto } from '../core.js';

export interface LinkView {
  status: 'ready' | 'code' | 'linked' | 'email_mismatch' | 'expired'; message: string;
  messenger_name: string | null; messenger_email?: string | null; member_name?: string | null; member_email?: string | null;
  needs_code?: boolean; code?: string; code_minutes?: number; chat_url?: string | null;
}
const ask = (token: string, confirm: boolean): Promise<LinkView> => api('/api/ui/me/messenger-link', { method: 'POST', body: JSON.stringify({ token, confirm }) }) as Promise<LinkView>;
const TITLE: Record<LinkView['status'], string> = { ready: '슬랙 계정을 연결할까요?', code: '이 번호를 슬랙에서 리브에게 보내 주세요', linked: '계정을 연결했어요', email_mismatch: '연결할 수 없어요', expired: '쓸 수 없는 링크예요' };
const ASK_EVERY_MS = 2000;

/** 주소의 해시에서 링크의 글 — 이 화면의 주소가 아니면 null, 글이 없거나 꼴이 다르면 빈 글. */
export function linkTokenOf(hash: string): string | null {
  const m = /^#\/messenger-link(?:\/([^/?]*))?(?:[/?].*)?$/.exec(hash);
  return !m ? null : /^[A-Za-z0-9_-]{20,100}$/.test(m[1] || '') ? m[1]! : '';
}

export function renderMessengerLink(host: HTMLElement, token: string): void {
  try { history.replaceState(null, '', location.pathname + location.search + '#/messenger-link'); } catch { /* 주소를 못 바꿔도 링크는 한 번만 쓰인다 */ }
  const title = el('h1', { class: 'v2-relay-title', text: '확인하는 중이에요…' }), sub = el('p', { class: 'v2-relay-sub' }), body = el('div', { class: 'ml-body' });
  host.replaceChildren(el('div', { class: 'v2-relay-page' }, el('div', { class: 'v2-relay-card ml-card', role: 'status' }, title, sub, body)));

  const account = (label: string, name: string | null | undefined, email: string | null | undefined): HTMLElement =>
    el('div', { class: 'ml-row' }, el('span', { class: 'ml-k', text: label }), el('span', { class: 'ml-v' }, el('b', { text: name || '이름 없음' }), ...(email ? [el('span', { class: 'ml-mail', text: email })] : [])));
  const home = (): HTMLElement => el('a', { class: 'v2-relay-alt', href: location.pathname + '#/', text: '라이블리 열기' });
  const chat = (v: LinkView, cls: string): HTMLElement[] => (v.chat_url && /^https:\/\//.test(v.chat_url) ? [el('a', { class: cls, href: v.chat_url, target: '_blank', rel: 'noopener', text: '슬랙 열기' })] : []);
  const failed = (e: unknown): void => { title.textContent = '확인하지 못했어요'; sayInto(sub, String((e as Error)?.message || e)); body.replaceChildren(home()); };

  const paint = (v: LinkView): void => {
    title.textContent = TITLE[v.status] ?? '확인하지 못했어요';
    sub.textContent = v.message;
    if (v.status === 'ready') {
      const go = el('button', { class: 'btn btn-primary v2-relay-close', type: 'button', text: '연결하기' }) as HTMLButtonElement;
      go.addEventListener('click', () => { go.disabled = true; ask(token, true).then(paint, failed); });
      body.replaceChildren(el('div', { class: 'ml-pair' }, account('슬랙', v.messenger_name, v.messenger_email), account('라이블리', v.member_name, v.member_email)), go);
    } else if (v.status === 'code' && v.code) showCode(v, v.code);
    else if (v.status === 'code') {   // 번호를 받아 둔 링크를 다시 열었다 — 번호는 만든 때 한 번만 오므로 새로 받게 한다
      title.textContent = '번호를 새로 받아 주세요'; sub.textContent = '앞서 받은 번호는 다시 보여 드릴 수 없어요. 새 번호를 받으면 앞 번호는 쓸 수 없어요.';
      const again = el('button', { class: 'btn btn-primary v2-relay-close', type: 'button', text: '새 번호 받기' }) as HTMLButtonElement;
      again.addEventListener('click', () => { again.disabled = true; ask(token, true).then(paint, failed); });
      body.replaceChildren(again);
    }
    else body.replaceChildren(...(v.status === 'linked' ? chat(v, 'btn btn-primary v2-relay-close') : []), home());
  };

  /** 번호를 보이고, 슬랙에서 보낸 번호로 이어졌는지 되묻는다. */
  const showCode = (v: LinkView, code: string): void => {
    const copy = el('button', { class: 'btn btn-primary v2-relay-close', type: 'button', text: '번호 복사' }) as HTMLButtonElement;
    copy.addEventListener('click', () => {
      (navigator.clipboard ? navigator.clipboard.writeText(code) : Promise.reject(new Error('no clipboard')))
        .then(() => { copy.textContent = '복사했어요'; }, () => { copy.textContent = '번호를 직접 적어 주세요'; });
    });
    body.replaceChildren(el('div', { class: 'ml-code', 'aria-label': `번호 ${code.split('').join(' ')}`, text: `${code.slice(0, 3)} ${code.slice(3)}` }), copy, ...chat(v, 'btn btn-ghost v2-relay-close ml-second'),
      el('p', { class: 'ml-fine', text: `${v.code_minutes ?? 10}분 안에 보내 주세요. 연결되면 이 화면이 바뀌어요.` }));
    const next = (): void => { setTimeout(() => {
      if (!body.isConnected) return;   // 화면을 떠났다
      ask(token, false).then((n) => { if (n.status === 'code' || n.status === 'ready') next(); else paint(n); }, next);   // 잠깐 못 물은 것이면 다시 묻는다
    }, ASK_EVERY_MS); };
    next();
  };

  if (!token) { paint({ status: 'expired', messenger_name: null, message: '슬랙에서 받은 링크를 다시 열어 주세요.' }); return; }
  ask(token, false).then(paint, failed);
}

/**
 * 셸 없이 이 화면만 — 슬랙에서 누른 링크는 평소 라이블리를 켜 두지 않은 브라우저에서 열린다(#6709). 셸을 띄우면 앱 받기 창 · 처음 설정이 이 화면을 가린다.
 *  이 주소가 아니면 아무것도 하지 않고 false.
 */
export function renderMessengerLinkAlone(): boolean {
  const token = linkTokenOf(location.hash), root = document.getElementById('v2-root');
  if (token === null || !root) return false;
  document.body.dataset.ui = 'v2';
  root.className = 'v2-relay-landing'; root.hidden = false;
  renderMessengerLink(root, token);
  window.addEventListener('hashchange', () => location.reload(), { once: true });   // «라이블리 열기» · 다른 주소 — 셸을 새로 띄운다
  return true;
}
