// 새 대화와 기존 대화는 같은 후보 목록을 쓴다. 기존 담당은 사람이 이 창에서 저장할 때만 바뀐다.
import { api, el, toast } from '../core.js';
import { openSessionAssets, restartGuide } from './session-assets.js';
import { button, dialog, draft, group, loading, mayLeave, none, notice, row, select, value, type Opt } from '../settings-ui.js';

interface Agent { key: string; name: string; default: boolean }
export interface AgentOptions { choices: Opt[]; agents: Agent[]; base?: Agent }

export async function sessionAgentOptions(signal: AbortSignal): Promise<AgentOptions> {
  const data = await api('/api/ui/session-agents', { signal, cache: 'no-store' });
  const agents: Agent[] = [];
  const seen = new Set<string>();
  for (const item of Array.isArray(data?.agents) ? data.agents : []) {
    if (typeof item?.key !== 'string' || !item.key.trim() || seen.has(item.key) ||
        typeof item.name !== 'string' || !item.name.trim()) continue;
    seen.add(item.key);
    agents.push({ key: item.key, name: item.name, default: item.default === true });
  }
  const base = agents.find(a => a.default);
  const choices: Opt[] = [['', base ? '기본 담당 · ' + base.name : '기본 담당']];
  for (const a of agents) if (a !== base) choices.push([a.key, '담당 · ' + a.name]);
  // 기본값을 따르는 대화는 배정을 저장하지 않는다. 담당이 한 명뿐인 웍스에서도
  // 해당 에이전트를 직접 지정할 수 있어야 기본 담당이 바뀐 뒤에도 같은 배정을 유지한다.
  if (base) choices.push([base.key, '직접 지정 · ' + base.name]);
  return { agents, base, choices };
}

interface CurrentAgent {
  session: string;
  default: boolean;
  usable?: boolean;
  agent: { key: string } | null;
}

export function openSessionAgent(session: string): void {
  const controller = new AbortController();
  const win = dialog({ title: '세션 담당', kind: 'small', closed: () => controller.abort() });
  const signal = controller.signal;
  const show = (current: CurrentAgent, options: AgentOptions): void => {
    const { agents, base } = options;
    const choices = [...options.choices];
    const assigned = agents.find(a => a.key === current.agent?.key);
    const unusable = current.usable === false || (!current.default && !assigned);
    const active = unusable ? undefined : current.default ? base : assigned;
    const name = unusable ? '요청 불가' : active?.name || '기본 담당';
    // 사용할 수 없게 된 담당과 기본값은 구분한다. 기본값을 직접 고르면 기존 배정이 해제된다.
    // 서버가 실제로는 기본 담당으로 응답해도 usable=false와 함께 이전 배정의 키를 남긴다.
    const stale = unusable && (!current.default || !!current.agent?.key);
    if (stale) choices.unshift(['@unavailable', '요청 불가']);
    const start = stale ? '@unavailable' : current.default ? '' : assigned!.key;
    const host = el('div', {});
    const error = el('div', { role: 'alert' });
    const edit = draft(host, { key: start }, {
      async save(_patch, next) {
        const key = next.key;
        if (key && !agents.some(a => a.key === key)) return false;
        selector.disabled = true;
        try {
          const result = await api(key ? '/api/ui/session-agent/attach' : '/api/ui/session-agent/detach', {
            method: 'POST', body: JSON.stringify({ session, ...(key ? { agent: key } : {}) }),
          });
          if (result?.session !== session || (key ? result.attached !== true || result.agent?.key !== key
            : typeof result.detached !== 'boolean')) throw new Error('담당 응답 오류');
          win.close();
          if (result.restart_required) toast('담당을 변경했습니다. ' + restartGuide);
          return true;
        } catch (e) {
          const code = e?.status;
          const message = code === 403 ? '이 세션이나 담당 에이전트에 접근할 권한이 없습니다.'
            : code === 409 ? '대화 설정이나 담당이 바뀌어 저장하지 못했습니다.'
            : code === 404 ? '세션이나 담당 에이전트를 찾을 수 없습니다.'
            : code === 401 ? '로그인이 만료됐습니다. 다시 로그인하세요.'
            : '담당을 바꾸지 못했습니다. 세션 담당을 다시 확인하세요.';
          error.replaceChildren(notice('bad', message));
          if (code === 409) error.append(button('다시 불러오기', () => {
            edit.set({ key: start });
            void read();
          }));
          return false;
        } finally { selector.disabled = false; }
      },
      redraw() { if (!signal.aborted) show(current, options); },
    });
    const impact = el('div', { role: 'status' });
    const selector = select(choices, start, key => {
      edit.set({ key });
      error.replaceChildren();
      impact.replaceChildren();
      if (key === start || key === '@unavailable') return;
      const next = key || base?.key;
      if (active && active.key === next) {
        impact.append(notice('', key ? '워크스페이스의 기본 담당이 바뀌어도 이 대화의 담당은 유지됩니다.'
          : '이 대화도 워크스페이스의 기본 담당을 따릅니다.'));
        return;
      }
      impact.append(notice('warn',
        '볼 수 있는 대화 내용은 이어집니다. 역할과 도구, 개인 기억은 새 담당의 권한에 맞춰 다시 적용합니다.'));
    }, { label: '담당 에이전트' });
    if (stale) selector.options[0].disabled = true;
    const open = (tab: string): void => {
      if (!active) return;
      mayLeave(win.root, () => {
        win.close();
        location.hash = '#/agents/' + encodeURIComponent(active.key) + '?tab=' + tab;
      });
    };
    host.append(group('', null,
      row('현재 담당', null, value(name)),
      row('이 대화의 앱과 도구', null, button('확인', () => openSessionAssets(session), '', { label: '이 대화의 앱과 도구 확인' })),
      agents.length || stale ? row('담당 변경', null, selector) : none('요청할 수 있는 에이전트가 없습니다.'),
      active ? row('업무와 실행 이력', null, button('열기', () => open('work'))) : null,
      active ? row('담당 설정', null, button('열기', () => open('settings'))) : null,
    )!);
    if (unusable) host.append(notice('warn', '이전에 고른 담당에게 지금은 요청할 수 없습니다.'));
    host.append(impact, error);
    win.body.replaceChildren(host);
  };
  const read = async (): Promise<void> => {
    win.body.replaceChildren(loading('세션 담당을 불러오는 중'));
    try {
      const [current, options] = await Promise.all([
        api('/api/ui/session-agent?' + new URLSearchParams({ session }), { signal, cache: 'no-store' }),
        sessionAgentOptions(signal),
      ]);
      if (signal.aborted) return;
      if (current?.session !== session || typeof current.default !== 'boolean') throw new Error('세션 응답 오류');
      show(current, options);
    } catch (e) {
      if (signal.aborted) return;
      const code = e?.status;
      win.body.replaceChildren(notice('bad', code === 403 ? '세션 담당을 볼 권한이 없습니다.'
        : code === 401 ? '로그인이 만료됐습니다. 다시 로그인하세요.'
        : code === 404 ? '이 세션의 담당을 확인할 수 없습니다.'
        : '세션 담당을 불러오지 못했습니다. 다시 시도하세요.'));
      if (![401, 403, 404].includes(code)) win.body.append(button('다시 시도', read));
    }
  };
  void read();
}
