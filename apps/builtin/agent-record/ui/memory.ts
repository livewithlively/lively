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

type Entry = { name: string; title: string; body_md?: string };
export const personalMemory = (agent: string): HTMLElement => panel('나와 대화하며 남긴 기억', async host => {
  const query = 'memory_of=' + encodeURIComponent(agent);
  const list = el('div', { class: 'ag-list' });
  const more = button('더 보기');
  let offset = 0;
  const page = async (): Promise<void> => {
    more.disabled = true;
    try {
      const data: { entries: Entry[]; has_more: boolean } = await api(
        '/api/ui/knowledge?memory=true&light=true&limit=10&offset=' + offset + '&' + query, { cache: 'no-store' });
      for (const item of data.entries) {
        const read = button('읽기');
        const body = el('div', { class: 'ag-memory-text', hidden: true }) as HTMLElement;
        read.setAttribute('aria-expanded', 'false');
        read.onclick = async () => {
          body.hidden = !body.hidden;
          body.textContent = '';
          read.textContent = body.hidden ? '읽기' : '닫기';
          read.setAttribute('aria-expanded', String(!body.hidden));
          if (body.hidden) return;
          read.disabled = true;
          try {
            const result = await api('/api/ui/knowledge/' + encodeURIComponent(item.name) + '?' + query, { cache: 'no-store' });
            body.textContent = result.knowledge.body_md;
          } catch { body.textContent = '이 기억을 읽을 수 없습니다.'; }
          finally { read.disabled = false; }
        };
        list.append(el('div', {}, el('div', { class: 'ag-li ag-grant' }, el('span', {}, item.title), read), body));
      }
      offset += data.entries.length;
      if (!offset) list.append(empty('아직 남긴 기억이 없습니다.'));
      more.hidden = !data.has_more;
    } finally { more.disabled = false; }
  };
  more.onclick = () => { void page().catch(() => toast('기억 목록을 불러오지 못했습니다.', true)); };
  await page();
  replaceKids(host, list, more);
});
