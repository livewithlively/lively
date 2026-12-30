import { api } from '@lively/shell';
import { confirmDialog, el, replaceKids, toast } from '@lively/ui';
import { empty, head, lab, sel, tile } from './atoms.js';

type Leader = { version: number; leader: string | null; targets: string[] | null; agents: { key: string; name: string }[] };
const button = (label: string, primary = false) =>
  el('button', { type: 'button', class: 'ag-btn' + (primary ? ' primary' : '') }, label) as HTMLButtonElement;

function panel(title: string, load: (host: HTMLElement, locked: (busy: boolean) => void) => Promise<void>) {
  const open = button('열기'), container = el('div', { hidden: true }) as HTMLElement;
  open.setAttribute('aria-expanded', 'false');
  open.onclick = async () => {
    container.hidden = !container.hidden;
    open.textContent = container.hidden ? '열기' : '닫기';
    open.setAttribute('aria-expanded', String(!container.hidden));
    // 새로 열 때마다 다시 확인한다. 닫은 뒤 도착한 응답은 이전 묶음 안에서만 처리된다.
    const host = el('div', { class: 'ag-rts' }, empty('불러오는 중입니다.'));
    replaceKids(container, container.hidden ? null : host);
    if (container.hidden) return;
    try {
      await load(host, value => { if (container.contains(host)) open.disabled = value; });
    } catch (error) {
      replaceKids(host, empty((error as { status?: number }).status === 403
        ? '볼 권한이 없습니다.' : '불러오지 못했습니다. 닫은 뒤 다시 열어 주세요.'));
    }
  };
  return tile('w3', head(title, 'note', '', open), container);
}

export const leaderManager = (): HTMLElement => panel('기억 검토', async (host, lock) => {
  const path = '/api/ui/record/memory/leader';
  const show = (data: Leader): void => {
    const options = data.agents.map(a => ({ label: a.name, value: a.key }));
    if (!data.leader) options.unshift({ value: '', label: '선택하세요' });
    const leader = sel(options, data.leader || '', '검토 리더');
    const scope = sel([{ value: 'all', label: '리더를 제외한 전체' }, { value: 'pick', label: '직접 선택' }],
      data.targets === null ? 'all' : 'pick', '검토 대상');
    const save = button('저장', true), chosen = new Set(data.targets ?? []);
    const targets = el('div', { class: 'ag-list' });
    const status = el('div', { role: 'status', class: 'ag-mute' });
    const selected = () => scope.value === 'all' ? null : data.agents.filter(a => a.key !== leader.value && chosen.has(a.key)).map(a => a.key);
    const update = (): void => {
      save.disabled = !leader.value || (leader.value === data.leader && JSON.stringify(selected()) === JSON.stringify(data.targets));
      status.textContent = '';
    };
    const choices = (): void => {
      replaceKids(targets, scope.value === 'pick' ? data.agents.filter(a => a.key !== leader.value).map(a => {
        const check = el('input', { type: 'checkbox', 'aria-label': a.name }) as HTMLInputElement;
        check.checked = chosen.has(a.key);
        check.onchange = () => { if (check.checked) chosen.add(a.key); else chosen.delete(a.key); update(); };
        return el('label', { class: 'ag-li' }, check, a.name);
      }) : null);
      update();
    };
    leader.onchange = scope.onchange = choices;
    save.onclick = async () => {
      const setting = { version: data.version, leader: leader.value, targets: selected() };
      const fields = host.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLSelectElement>('input,button,select');
      fields.forEach(f => { f.disabled = true; });
      lock(true);
      try {
        const name = leader.selectedOptions[0].textContent;
        const who = setting.targets === null ? '리더를 제외한 모든 에이전트' : '선택한 에이전트 ' + setting.targets.length + '명';
        if (!await confirmDialog({ title: '기억 검토 설정을 바꿀까요?', message: '리더는 ' + name + '입니다. 검토 대상은 ' + who + '입니다.',
          confirmText: '저장', cancelText: '취소' })) return;
        const next = await api(path, { method: 'POST', body: JSON.stringify({ setting }) });
        show(next);
        toast('기억 검토 설정을 저장했습니다.');
      } catch (error) {
        const code = (error as { status?: number }).status;
        status.textContent = code === 409 ? '설정이 바뀌었습니다. 닫은 뒤 다시 열어 주세요.'
          : code === 403 ? '설정을 바꿀 권한이 없습니다.' : '저장하지 못했습니다. 다시 시도하세요.';
      } finally {
        fields.forEach(f => { f.disabled = false; });
        lock(false);
      }
    };
    replaceKids(host, el('div', { class: 'ag-f-row' }, lab('리더', leader), lab('검토 대상', scope)),
      targets, status, el('div', { class: 'ag-duty-actions' }, save));
    choices();
  };
  show(await api(path, { cache: 'no-store' }));
});

type Entry = {
  name: string; title: string; body_md?: string; version?: number; pinned?: boolean; origin?: string;
};

export const memoryProgress = (agent: string): HTMLElement => panel('리더 검토 현황', async host => {
  const progress = await api('/api/ui/record/memory/progress?' + new URLSearchParams({ agent }), { cache: 'no-store' });
  const names = { feedback: '의견', answered: '응답', verified: '재확인', improved: '개선', pending: '대기' };
  replaceKids(host, el('div', { class: 'ag-list cols' }, Object.entries(names).map(([key, title]) =>
    el('div', { class: 'ag-li' }, el('strong', {}, title), el('span', {},
      Number.isSafeInteger(progress?.[key]) ? progress[key] + '건' : '확인 불가')))));
});

export const personalMemory = (agent: string): HTMLElement => panel('나와 대화하며 남긴 기억', async (host, lock) => {
  const query = new URLSearchParams({ memory_of: agent });
  const list = el('div', { class: 'ag-list' });
  const more = button('더 보기'), search = button('검색');
  const field = el('input', { class: 'ag-in', type: 'search', 'aria-label': '기억 검색', placeholder: '이름이나 내용으로 찾기' }) as HTMLInputElement;
  const status = el('div', { role: 'status', class: 'ag-mute' });
  let offset = 0, word = '', serial = 0;
  let saving = false;
  const itemRow = (item: Entry) => {
    const read = button('읽기'), history = button('수정 이력'), pin = button(item.pinned ? '고정 해제' : '고정');
    const body = el('div', { class: 'ag-memory-text', hidden: true }) as HTMLElement;
    const known = Number.isSafeInteger(item.version) && Number(item.version) > 0;
    const own = item.origin === 'memory';
    const box = el('div', {});
    let request = 0;
    const expand = async (past: boolean) => {
      const current = ++request;
      const active = past ? history : read;
      const show = active.getAttribute('aria-expanded') !== 'true';
      body.hidden = !show;
      body.replaceChildren();
      for (const b of [read, history]) {
        const opened = b === active && show;
        b.textContent = opened ? '닫기' : b === read ? '읽기' : '수정 이력';
        b.setAttribute('aria-expanded', String(opened));
      }
      if (!show) return;
      body.textContent = '불러오는 중입니다.';
      try {
        if (past) {
          const data = await api('/api/ui/record/memory/history?' + new URLSearchParams({ agent, name: item.name }), { cache: 'no-store' });
          if (current !== request || !body.isConnected) return;
          if (data?.name !== item.name || !Array.isArray(data?.versions)) throw new Error();
          body.replaceChildren(...data.versions.map((v: Entry & { updated_at: string }) => el('div', { class: 'ag-memory-version' },
            el('strong', {}, [v.title, String(v.version) + '판', v.pinned ? '고정' : '', v.updated_at?.slice(0, 10)].filter(Boolean).join(' · ')),
            el('div', {}, v.body_md))));
          if (!data.versions.length) body.textContent = '수정 이력이 없습니다.';
        } else {
          const result = await api('/api/ui/knowledge/' + encodeURIComponent(item.name) + '?' + query, { cache: 'no-store' });
          if (current !== request || !body.isConnected) return;
          if (typeof result?.knowledge?.body_md !== 'string') throw new Error();
          body.textContent = result.knowledge.body_md;
        }
      } catch {
        if (current === request) body.textContent = past ? '이 기억의 이력을 읽을 수 없습니다.' : '이 기억을 읽을 수 없습니다.';
      }
    };
    read.onclick = () => { void expand(false); };
    history.onclick = () => { void expand(true); };
    read.setAttribute('aria-expanded', 'false');
    history.setAttribute('aria-expanded', 'false');
    pin.onclick = async () => {
      if (saving || !known || !own) return;
      saving = true;
      lock(true);
      pin.disabled = search.disabled = more.disabled = true;
      try {
        await api('/api/ui/record/memory/pin', {
          method: 'POST', body: JSON.stringify({ agent, name: item.name, expected_version: item.version, pinned: !item.pinned }),
        });
        await page(true);
      } catch (error) {
        const code = (error as { status?: number }).status;
        if (code === 403) list.replaceChildren();
        status.textContent = code === 409 ? '기억이 바뀌었습니다. 다시 검색한 뒤 확인하세요.'
          : code === 403 ? '이 기억을 고정할 권한이 없습니다.' : '고정 상태를 바꾸지 못했습니다. 다시 시도하세요.';
      } finally {
        pin.disabled = search.disabled = more.disabled = false;
        saving = false;
        lock(false);
      }
    };
    box.append(el('div', { class: 'ag-li ag-grant ag-memory-row' },
      el('span', {}, el('strong', {}, item.title), item.pinned ? el('small', {}, '고정됨') : null),
      el('div', { class: 'ag-duty-actions' }, read, known ? history : null, known && own ? pin : null)), body);
    return box;
  };
  const page = async (reset: boolean) => {
    const sequence = ++serial;
    if (reset) { offset = 0; list.replaceChildren(); }
    more.disabled = true;
    const params = new URLSearchParams(query);
    params.set('memory', 'true');
    params.set('light', 'true');
    params.set('limit', '10');
    params.set('offset', String(offset));
    if (word) params.set('q', word);
    status.textContent = '기억을 불러오는 중입니다.';
    try {
      const data: { entries: Entry[]; has_more: boolean } = await api('/api/ui/knowledge?' + params, { cache: 'no-store' });
      if (sequence !== serial || !host.isConnected) return;
      if (!Array.isArray(data?.entries)) throw new Error();
      for (const item of data.entries) if (!item.origin || item.origin === 'memory') list.append(itemRow(item));
      offset += data.entries.length;
      status.textContent = list.children.length ? '' : word ? '검색어에 맞는 기억이 없습니다.' : '아직 남긴 기억이 없습니다.';
      more.hidden = !data.has_more;
    } catch (error) {
      if (sequence !== serial) return;
      const code = (error as { status?: number }).status;
      if ([401, 403, 404].includes(code || 0)) {
        list.replaceChildren();
        more.hidden = true;
        status.textContent = '이 기억 목록을 볼 수 없습니다.';
      } else status.textContent = '기억 목록을 불러오지 못했습니다. 다시 검색하세요.';
    } finally { if (sequence === serial) more.disabled = false; }
  };
  more.hidden = true;
  more.onclick = () => { void page(false); };
  search.onclick = () => { word = field.value.trim(); void page(true); };
  field.onkeydown = e => {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); search.click(); }
  };
  replaceKids(host, el('div', { class: 'ag-f-row ag-memory-search' }, field, search), status, list, more);
  await page(true);
});
