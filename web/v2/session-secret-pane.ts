// v2/session-secret-pane.ts — [환경설정 ▸ 비밀값](#6811). 여기 저장한 이름과 값이 내 모든 샌드박스 세션에 환경변수나 파일로 들어간다.
//
//  이 창의 디자인 규칙(지식 settings-modal-design-rule-6657)을 따른다 — 이름 · 상태 · 단추만, 한 줄에 단추 하나, 고치는 칸은 그 줄 아래에 펼친다.
//   모양은 [AI 계정]의 것(.v2ac-* — public/styles/46-v2-me.css)을 그대로 쓴다.
//  저장한 값은 서버가 돌려주지 않는다. 그래서 [수정]은 새 값을 받는다.
import { api, el, sayInto, errorNote } from '../core.js';
import { skeleton } from '../ui-primitives.js';

interface Secret { name: string; type: 'env' | 'file'; auto: boolean }
const LIST = '/api/ui/me/session-secrets', ONE = '/api/ui/me/session-secret';
const TYPES = { env: '환경변수', file: '파일' } as const;
const post = (path: string, body: unknown): Promise<unknown> => api(path, { method: 'POST', body: JSON.stringify(body) });
const btn = (text: string, onclick: () => void, cls = 'btn-ghost'): HTMLButtonElement =>
  el('button', { type: 'button', class: 'btn btn-sm ' + cls, text, onclick }) as HTMLButtonElement;

export function mountSessionSecretPane(host: HTMLElement): void {
  let list: Secret[] = [];
  let open: { name: string; node: HTMLElement } | null = null;   // 펼친 칸. name 이 빈 글이면 새로 추가하는 칸이다
  const show = (name: string, node: HTMLElement): void => {
    open = { name, node }; draw();
    node.querySelector<HTMLElement>('input:not(:disabled), textarea, button')?.focus({ preventScroll: true });
  };
  const close = (): void => { open = null; draw(); };
  async function reload(): Promise<void> {
    try { list = (await api(LIST) as { secrets: Secret[] }).secrets; open = null; draw(); }
    catch (e) { host.replaceChildren(errorNote(e, '비밀값을 불러오지 못했습니다')); }
  }
  /** 서버를 바꾸고 다시 읽는다. 거절되면 그 까닭을 칸 안에 적고 단추를 되돌린다. */
  const run = (go: HTMLButtonElement, say: HTMLElement, path: string, body: unknown): void => {
    go.disabled = true; say.textContent = '';
    post(path, body).then(reload, (e) => { go.disabled = false; sayInto(say, String((e as Error)?.message || e)); });
  };
  const note = (): HTMLElement => el('p', { class: 'v2ac-say', role: 'status' });

  function edit(cur: Secret | null): void {
    const name = el('input', { type: 'text', placeholder: 'NPM_TOKEN', 'aria-label': '이름', value: cur?.name ?? '', disabled: !!cur, autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' }) as HTMLInputElement;
    const type = el('select', { 'aria-label': '종류' }, ...Object.entries(TYPES).map(([k, v]) => el('option', { value: k, text: v }))) as HTMLSelectElement;
    type.value = cur?.type ?? 'env';
    const field = (): HTMLInputElement | HTMLTextAreaElement => {
      const lines = type.value === 'file';
      const v = el(lines ? 'textarea' : 'input', { ...(lines ? { rows: '5' } : { type: 'password' }), placeholder: cur ? '새 값' : '값', 'aria-label': '값', autocomplete: 'off', spellcheck: 'false' }) as HTMLInputElement | HTMLTextAreaElement;
      if (!lines) v.onkeydown = (e: KeyboardEvent) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); save(); } };
      return v;
    };
    let value = field();
    type.onchange = () => { const next = field(); next.value = value.value; value.replaceWith(next); value = next; };
    const say = note(), go = btn('저장', save, 'btn-primary');
    function save(): void {
      const empty = !name.value.trim() ? name : !value.value.trim() ? value : null;
      if (empty) { empty.focus(); return; }
      if (!go.disabled) run(go, say, ONE, { name: name.value.trim(), type: type.value, value: value.value, add: !cur });
    }
    show(cur?.name ?? '', el('div', { class: 'v2ac-sub' },
      el('div', { class: 'v2ac-fl' }, name, type), el('div', { class: 'v2ac-fl v2ac-pick' }, value), say,
      el('div', { class: 'v2ac-end' }, cur ? btn('지우기', () => remove(cur)) : null, btn('취소', close), go)));
  }
  function remove(s: Secret): void {
    const say = note(), go = btn('지우기', () => run(go, say, ONE + '/delete', { name: s.name }), 'btn-danger');
    show(s.name, el('div', { class: 'v2ac-sub' }, el('b', { text: '이 비밀값을 지울까요?' }), say, el('div', { class: 'v2ac-end' }, btn('취소', close), go)));
  }
  function draw(): void {
    host.replaceChildren(el('div', { class: 'v2ac-bx' },
      ...list.map((s) => el('div', null,
        el('div', { class: 'v2ac-rw v2ac-one' },
          el('div', { class: 'v2ac-tx' }, el('div', null, el('b', { text: s.name }), el('span', { class: 'v2ac-ml', text: TYPES[s.type] })),
            s.auto ? null : el('span', { class: 'v2ac-st off', text: 'AI 계정과 겹쳐 자동으로 전달하지 않음' })),
          el('div', { class: 'v2ac-ac' }, btn('수정', () => edit(s)))),
        open?.name === s.name ? open.node : null)),
      open?.name === '' ? el('div', { class: 'v2ac-new' }, open.node)
        : el('div', { class: 'v2ac-ft' }, el('b', { text: list.length ? '' : '저장한 비밀값이 없습니다' }), btn('추가', () => edit(null)))));
  }
  host.replaceChildren(skeleton(2));
  void reload();
}
