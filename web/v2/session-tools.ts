// 앱·도구를 직접 선택한 대화에서만 연다. 일반 대화 시작 때에는 전체 도구 목록을 조회하지 않는다.
import { api, el } from '../core.js';

interface Operation { name: string; title: string; app: string; write: boolean; consent?: boolean }
interface Page { operations: Operation[]; next?: number | null }
const size = 30;

export function sessionTools(
  picked: Set<string>, owners: Map<string, string>, appAllowed: (app: string) => boolean, appOff: (app: string) => boolean,
  signal: AbortSignal, touched: () => void,
) {
  const input = el('input', { class: 'term-input', type: 'search', placeholder: '도구 이름 또는 ID', maxlength: 160,
    autocomplete: 'off', 'aria-label': '라이블리 도구 찾기' }) as HTMLInputElement;
  const find = el('button', { type: 'button', class: 'btn btn-ghost btn-sm', 'aria-label': '라이블리 도구 검색' }, '검색');
  const status = el('div', { class: 'v2-def-hint', role: 'status' });
  const pickedRows = el('div', { class: 'v2-session-asset-list' });
  const results = el('div', { class: 'v2-session-asset-list' });
  const paging = el('div', { class: 'v2-session-tool-line' });
  const view = el('div', { class: 'v2-session-asset-list' },
    el('div', { class: 'v2-session-tool-line' }, input, find), status, pickedRows, results, paging) as HTMLElement;
  const seen = new Map<string, Operation>();
  let page: Operation[] = [], version = 0, shown = 12;
  const reason = (name: string): string => {
    if (seen.get(name)?.consent === false) return '앱 동의 필요';
    const app = owners.get(name);
    if (app) return appAllowed(app) ? '' : '이번 대화에 연결한 앱의 도구만 고를 수 있습니다.';
    return appOff(seen.get(name)?.app ?? '') ? '이 대화에서 끈 앱의 도구입니다.' : '';
  };
  function item(name: string, checked: boolean): HTMLElement {
    const op = seen.get(name);
    const why = reason(name);
    const id = '라이블리 도구 · ' + name;
    const box = el('input', { type: 'checkbox', 'aria-label': id }) as HTMLInputElement;
    box.checked = checked;
    // 권한이나 앱 연결이 바뀐 도구라도 이미 선택한 경우 직접 해제할 수 있어야 한다.
    box.disabled = !checked && !!why;
    box.onchange = () => {
      if (box.checked) picked.add(name); else picked.delete(name);
      touched();
      draw();
      ([...view.querySelectorAll<HTMLInputElement>('input')].find(x => x.getAttribute('aria-label') === id) ?? input)
        .focus({ preventScroll: true });
    };
    const meta = [op?.title && op.title !== name ? name : '', op?.write ? '쓰기' : op ? '읽기' : '', why].filter(Boolean);
    return el('label', { class: 'v2-session-asset-item' }, box, el('span', {}, op?.title || name,
      meta.length ? el('small', {}, meta.join(' · ')) : null));
  }
  function draw(): void {
    const names = [...picked];
    pickedRows.replaceChildren(el('div', { class: 'v2-def-hint' }, names.length
      ? '선택한 도구 ' + names.length + '개' : '선택한 도구가 없습니다.'));
    pickedRows.append(...names.slice(0, shown).map(name => item(name, true)));
    if (names.length > shown) pickedRows.append(el('button', { type: 'button', class: 'btn btn-ghost btn-sm',
      onclick: () => { shown += 12; draw(); } }, '선택한 도구 더 보기'));
    results.replaceChildren(...page.filter(op => !picked.has(op.name)).map(op => item(op.name, false)));
  }
  function clear(): void {
    version++;
    page = [];
    status.textContent = '';
    results.replaceChildren();
    paging.replaceChildren();
  }
  async function search(offset = 0): Promise<void> {
    clear();
    const request = version;
    const term = input.value.trim();
    const query = new URLSearchParams({ limit: String(size), offset: String(offset) });
    // 이름의 정확한 길이 한도는 160, 부분 검색어의 한도는 120이다.
    query.set(term.length > 120 ? 'name' : 'query', term);
    status.textContent = '도구를 찾고 있습니다.';
    try {
      const data: Page = await api('/api/ui/operations?' + query, { cache: 'no-store', signal });
      if (signal.aborted || version !== request) return;
      if (!Array.isArray(data?.operations)) throw new Error();
      page = data.operations.slice(0, size).filter(op => typeof op?.name === 'string' && op.name);
      for (const op of page) {
        seen.set(op.name, op);
        if (op.consent !== undefined) owners.set(op.name, op.app);
        else owners.delete(op.name);
      }
      status.textContent = page.length ? '' : '검색 결과가 없습니다.';
      draw();
      if (offset > 0) paging.append(el('button', { type: 'button', class: 'btn btn-ghost btn-sm',
        'aria-label': '라이블리 도구 이전 결과', onclick: () => { void search(Math.max(0, offset - size)); } }, '이전'));
      if (data.next === offset + size) paging.append(el('button', { type: 'button', class: 'btn btn-ghost btn-sm',
        'aria-label': '라이블리 도구 다음 결과', onclick: () => { void search(offset + size); } }, '다음'));
    } catch (e) {
      if (signal.aborted || version !== request) return;
      status.textContent = e?.status === 403 ? '도구를 검색할 권한이 없습니다.'
        : e?.status === 401 ? '다시 로그인한 뒤 검색하세요.' : '도구를 찾지 못했습니다. 다시 검색하세요.';
    }
  }
  find.onclick = () => { void search(); };
  input.oninput = clear;
  input.onkeydown = e => {
    if (e.key !== 'Enter' || e.isComposing) return;
    e.preventDefault();
    e.stopPropagation();
    void search();
  };
  return { view, draw, cancel: clear, invalid: () => [...picked].some(reason) };
}
