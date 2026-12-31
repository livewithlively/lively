// 속성에서 추천을 읽는 것만으로는 담당을 만들거나 요청 권한을 바꾸지 않는다.
import { api, el, state } from '../core.js';
import { signalText, suggestedDuties, type Plan, type Signal } from './recommended-duties.js';
import { josa } from '../lib/studio-flow.js';
import { ask, button, dialog, group, input, loading, none, notice, row, select, value, type Opt } from '../settings-ui.js';

export interface Recommendation {
  key: string;
  title: string;
  role: string;
  app: string;
  revision: string;
  plans?: Plan[];
  duties?: { key: string; title: string }[];
  subscriptions?: Signal[];
  /** 앱이 필요하다고 적은 도구 */
  needs?: { name: string; title: string }[];
}
interface Candidates {
  recommendations: Recommendation[];
  agents: { key: string; name: string }[];
  connected?: { key: string; name: string }[];
}
interface Member { id: string; display_name?: string }

export function recommendedAgents(id: string, title: string, templates: Recommendation[], go: (href: string) => void): HTMLElement | null {
  const own = templates.filter(t => t?.app === id && t.key && t.title && t.role && t.revision);
  if (!own.length) return null;
  return group('담당 추천', null, ...own.map(t => row(t.title, null,
    button('검토', () => { void review(title, t, go); }, '', { label: t.title + ' 검토' }))));
}

async function review(app: string, template: Recommendation, go: (href: string) => void, preferred?: string): Promise<void> {
  const controller = new AbortController();
  const win = dialog({ title: '담당 추천 검토', kind: 'mid', closed: () => controller.abort() });
  const path = '/api/ui/record/recommendations/' + encodeURIComponent(template.app);
  const config = { cache: 'no-store' as const, signal: controller.signal };
  win.body.replaceChildren(loading('담당 추천을 불러오는 중'));
  let data: Candidates;
  try {
    data = await api(path, config);
  } catch (e) {
    if (controller.signal.aborted) return;
    win.body.replaceChildren(notice('bad', e?.status === 403 ? '담당 추천을 볼 권한이 없습니다.' : '담당 추천을 불러오지 못했습니다. 다시 열어 주세요.'));
    return;
  }
  if (controller.signal.aborted) return;
  const fresh = data?.recommendations?.find(r => r.key === template.key && r.app === template.app);
  if (!fresh || fresh.revision !== template.revision || fresh.title !== template.title || fresh.role !== template.role) {
    win.body.replaceChildren(notice('warn', '추천 내용이 바뀌었습니다. 앱 속성을 다시 열어 확인하세요.'));
    return;
  }
  const agents = data.agents ?? [];
  const people = new Map<string,string>();
  if (state.me?.userId) people.set(state.me.userId, '나');
  const slot = el('div', {}) as HTMLElement;
  const result = el('div', { role: 'status' }) as HTMLElement;
  const submit = button('확인', () => { void save(); }, 'primary', { label: '담당 변경 확인' });
  const reason = input('', () => update(), { label: '담당 변경 이유', max: 500, full: true });
  const existing = select([['', '선택'], ...agents.map(a => [a.key, a.name] as const)], '', () => update(), { label: '연결할 에이전트' });
  const sponsor = select([...people], state.me?.userId ?? '', () => update(), { label: '새 담당의 책임자' });
  const duties = suggestedDuties(fresh, data.connected || [], controller.signal, preferred);
  const modes: Opt[] = duties ? [['duties', '연결된 담당의 추천 업무']] : [['', '선택']];
  if (agents.length) modes.push(['existing', '기존 담당 연결']);
  modes.push(['new', '새 담당 제안']);
  const mode = select(modes, duties ? 'duties' : '', () => {
    if (!mode.value) slot.replaceChildren();
    else if (duties && mode.value === 'duties') slot.replaceChildren(duties);
    else if (mode.value === 'existing') slot.replaceChildren(row('에이전트', null, existing));
    else {
      slot.replaceChildren(row('책임자', null, sponsor));
      if (!requested) void members();
    }
    if (mode.value !== 'duties') slot.append(...offered, row('변경 이유(필수)', { wide: true }, reason), row('', null, submit));
    result.replaceChildren();
    update();
  }, { label: '담당 선택 방식' });
  const offered = [...(fresh.duties || []).map(d => row('추천 업무', null, value(d.title))),
    ...(fresh.subscriptions || []).map(s => row('호출', null, value(signalText(s))))];
  let busy = false, requested = false;
  async function members(): Promise<void> {
    requested = true;
    try {
      const loaded: { members: Member[] } = await api('/api/ui/dash/members', config);
      if (controller.signal.aborted) return;
      for (const m of loaded.members) if (m.id && !people.has(m.id)) {
        people.set(m.id, m.display_name || m.id);
        sponsor.add(new Option(m.display_name || m.id, m.id));
      }
    } catch {
      if (mode.value === 'new') result.replaceChildren(notice('warn', '구성원 목록을 불러오지 못했습니다. 다시 열면 다른 책임자를 선택할 수 있습니다.'));
    }
    update();
  }
  function update(): void {
    const valid = mode.value === 'new' ? people.has(sponsor.value) : mode.value === 'existing' && agents.some(a => a.key === existing.value);
    submit.disabled = busy || !valid || !reason.value.trim();
    for (const field of [reason, mode, existing, sponsor]) field.disabled = busy;
  }
  async function save(): Promise<void> {
    if (busy || submit.disabled) return;
    busy = true;
    update();
    const create = mode.value === 'new';
    const name = create ? template.title : existing.selectedOptions[0].text;
    const accepted = await ask({
      title: create ? '새 담당을 제안할까요?' : '기존 담당을 연결할까요?',
      body: create ? '책임자는 ' + people.get(sponsor.value) + '입니다. 적용되면 ' + josa('‘' + name + '’', '이') + ' 배움 단계에서 시작하고 ‘' + app + '’ 앱이 업무를 요청할 수 있습니다.'
        : '‘' + app + '’ 앱이 ‘' + name + '’에게 업무를 요청할 수 있습니다. 기존 역할은 그대로 유지됩니다.',
      yes: create ? '제안' : '연결',
    });
    if (!accepted || controller.signal.aborted) { busy = false; update(); return; }
    const agent = create ? 'ag-' + crypto.randomUUID().replaceAll('-', '') : existing.value;
    try {
      const response = await api(path, { method: 'POST', body: JSON.stringify({
        template: template.key, revision: template.revision, agent, create,
        ...(create ? { sponsor_member: sponsor.value } : {}), reason: reason.value.trim(), apply: true, op_key: crypto.randomUUID(),
      }) });
      if (controller.signal.aborted) return;
      if (response?.status !== 'applied' && response?.status !== 'proposed') throw new Error('담당 적용 상태를 확인할 수 없습니다.');
      const applied = response.status === 'applied';
      const target = applied ? '#/agents/' + encodeURIComponent(agent) + '?tab=settings' : '#/agents';
      win.body.replaceChildren(none(applied ? create ? '새 담당을 만들었습니다.' : '기존 담당을 연결했습니다.' : '승인을 요청했습니다.'),
        button(applied ? '담당 설정 열기' : '에이전트 열기', () => { win.close(); go(target); }));
      if (applied && fresh?.plans?.length) win.body.append(button('업무 검토', () => {
        win.close();
        void review(app, template, go, agent);
      }, 'primary'));
    } catch (e) {
      if (controller.signal.aborted) return;
      // 전송한 변경의 결과가 불분명할 때 새 이름을 발급해 중복으로 만들지 않는다.
      if (e?.status === 400 && e?.body?.code !== 'stale') { busy = false; update(); }
      result.replaceChildren(notice('bad', e?.status === 409 || e?.body?.code === 'stale'
        ? '추천 내용이 바뀌었습니다. 앱 속성을 다시 열어 확인하세요.'
        : e?.status === 403 ? '담당을 바꿀 권한이 없습니다.'
        : e?.status === 400 ? '담당과 변경 이유를 확인하세요.'
        : '변경 결과를 확인하지 못했습니다. 에이전트 화면에서 확인하세요.'));
    }
  }
  win.body.replaceChildren(group(template.title, null, row('앱', null, value(app)), row('맡은 일', { wide: true }, value(template.role)),
    fresh.needs?.length ? row('필요한 권한', { wide: true }, value(fresh.needs.map(n => n.title).join(', '))) : null,
    row('담당 선택', null, mode), slot)!, result);
  if (duties) slot.append(duties);
  else slot.append(...offered, row('변경 이유(필수)', { wide: true }, reason), row('', null, submit));
  update();
}
