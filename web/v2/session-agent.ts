// 새 대화와 기존 대화는 같은 후보 목록을 쓴다. 기존 담당은 사람이 이 창에서 저장할 때만 바뀐다.
import { api, el, toast } from '../core.js';
import { openAppProperties } from './app-properties.js';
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
  // 담당은 한 명에 한 줄이다. 기본 담당을 고르면 배정을 따로 저장하지 않는다.
  const choices: Opt[] = [['', base ? '기본 담당 · ' + base.name : '기본 담당']];
  for (const a of agents) if (a !== base) choices.push([a.key, '담당 · ' + a.name]);
  return { agents, base, choices };
}

interface CurrentAgent {
  session: string;
  default: boolean;
  usable?: boolean;
  handoff_pending?: boolean;
  previous_agent?: string | null;
  can_restore_agent?: boolean;
  archived?: boolean;
  agent: { key: string; name?: string } | null;
  /** 기본 담당이 바뀌었다. 지금 담당이 계속 맡고, 이 대화를 다시 열 때 이 담당이 이어받는다. */
  next_agent?: { key: string; name: string };
  /** 앱이 연 대화라면 그 앱. 담당은 열 때 정하고 도구는 이 앱의 것만 쓴다. */
  app?: { id: string; title: string };
  /** 초대받은 대화다. 담당은 대화를 연 사람이 정한다. own_agent는 예전에 내가 붙여 둔 배정이다. */
  can_change?: boolean;
  own_agent?: { key: string; name?: string } | null;
}

/** 무엇이 막았고 무엇을 하면 되는지 서버가 사람에게 보일 문장으로 적어 주는 거절이다. */
const toldWhy: readonly unknown[] = ['handoff_scope', 'handoff_history', 'no_handoff_dialogue'];

interface SessionAgentActions {
  archived?: boolean;
  /** agent 가 없으면 담당을 따로 고르지 않고 다시 연다. */
  reopen?: (agent: string | undefined, archived: boolean) => Promise<void>;
}

export function openSessionAgent(session: string, actions: SessionAgentActions = {}): void {
  const controller = new AbortController();
  const win = dialog({ title: '세션 담당', closed: () => controller.abort() });
  const signal = controller.signal;
  const getCurrent = async (): Promise<CurrentAgent> => {
    const current = await api('/api/ui/session-agent?' + new URLSearchParams({ session }), { signal, cache: 'no-store' });
    if (current?.session !== session || typeof current.default !== 'boolean') throw new Error('세션 응답 오류');
    return current;
  };
  const assign = async (key: string) => {
    const result = await api(key ? '/api/ui/session-agent/attach' : '/api/ui/session-agent/detach', {
      method: 'POST', body: JSON.stringify({ session, ...(key ? { agent: key } : {}) }),
    });
    if (result?.session !== session || (key ? result.attached !== true || result.agent?.key !== key
      : typeof result.detached !== 'boolean')) throw new Error('담당 응답 오류');
    return result;
  };
  const busy = '보내는 중이거나 진행 중인 요청이 있습니다.';
  const showGuest = (current: CurrentAgent, failure?: string): void => {
    const { agent, own_agent: own } = current;
    const clear = button('해제', async () => {
      try { await assign(''); } catch (e) {
        await read(e?.status === 401 ? '로그인이 만료됐습니다. 다시 로그인하세요.' : '담당을 해제하지 못했습니다. 다시 시도하세요.');
        return;
      }
      await read();
    });
    win.body.replaceChildren(group('', null,
      row('현재 담당', null, value(!agent ? '없음' : current.usable === false ? '요청 불가' : agent.name || agent.key)),
      own ? row('내가 전에 고른 담당 · ' + (own.name || own.key), null, clear) : null)!);
    if (failure) win.body.append(notice('bad', failure));
  };
  /** resume — 방금 이 창에서 담당을 저장했다. 저장이 곧 «이 대화를 새 담당과 잇겠다» 는 뜻이라 단추를 한 번 더 누르게 하지 않는다. */
  const show = (current: CurrentAgent, options: AgentOptions, failure?: string, resume = false): void => {
    if (current.can_change === false) { showGuest(current, failure); return; }
    const { agents, base } = options;
    const choices = [...options.choices];
    const assigned = agents.find(a => a.key === current.agent?.key);
    const unusable = current.usable === false || (!current.default && !assigned);
    const active = unusable ? undefined : current.default ? assigned ?? base : assigned;
    // 기본 담당을 따르는 대화는 그 담당이 멈춰도 본인 권한으로 이어진다. 막힌 것은 직접 고른 담당뿐이다.
    const bare = unusable && current.default && !current.handoff_pending;
    const name = bare ? '없음' : unusable ? '요청 불가' : active?.name || '기본 담당';
    // 기본 담당이 바뀌어도 열려 있던 대화는 지금까지의 담당이 맡는다. 요청할 수 있는 담당 가운데 기본 담당이 아닌 에이전트가 맡고 있으면 그 상태다.
    const kept = current.default && (assigned ? assigned !== base : !!base && !!current.agent && current.agent.key !== base.key);
    const why = !unusable ? null : notice('warn', bare
      ? (kept ? '이 대화를 맡아 온 담당에게 지금은 요청할 수 없습니다.' : current.agent ? '기본 담당에게 지금은 요청할 수 없습니다.'
        : '이 워크스페이스에 기본 담당이 없습니다.') + ' 이 대화는 담당 없이 본인 권한으로 이어집니다.'
      : '이전에 고른 담당에게 지금은 요청할 수 없습니다.');
    const archived = current.archived ?? !!actions.archived;
    const app = current.app;
    const next = current.next_agent;
    const nextRow = next ? row('바뀐 기본 담당 · ' + next.name, null, actions.reopen && !archived ? button('다시 열기', async () => {
      try { await actions.reopen!(undefined, false); win.close(); } catch (e) {
        await read(e?.agentHint || (e?.status === 409 && e?.body?.code === 'agent_busy' ? busy + ' 답변을 마친 뒤 대화를 다시 여세요.'
          : '대화를 다시 열지 못했습니다. 다시 시도하세요.'));
      }
    }) : value('다시 열 때 이어받음')) : null;
    const appRow = app ? row(app.title, { sub: '이 앱의 도구만 쓰는 대화' }, button('앱 속성', () =>
      openAppProperties({ kind: 'installed', id: app.id }, session, () => win.close()))) : null;
    // 보관한 대화는 읽기만 한다. 아직 새 담당으로 열지 못한 대화에만 재개와 원래 배정 복구를 제공한다.
    if (current.handoff_pending || archived) {
      const previous = current.previous_agent;
      const prior = previous === null ? base : agents.find(a => a.key === previous);
      const canUndo = current.handoff_pending && current.can_restore_agent === true &&
        (previous === null || (typeof previous === 'string' && !!previous));
      const status = el('div', { role: 'status' });
      const apply = async (undo: boolean): Promise<void> => {
        reopen.disabled = restore.disabled = true;
        status.textContent = undo ? '이전 담당으로 되돌리고 있습니다.' : '새 담당으로 대화를 다시 열고 있습니다.';
        try {
          // 저장 뒤 다른 창에서 이미 되돌렸거나 담당이 바뀌었을 수 있다. 보관 여부도 지금 다시 확인한다.
          const latest = await getCurrent();
          if (signal.aborted) return;
          if (!latest.handoff_pending || latest.agent?.key !== current.agent?.key || latest.default !== current.default ||
              (undo ? !latest.can_restore_agent || latest.previous_agent !== previous : latest.usable === false)) {
            await read('대화 설정이 바뀌었습니다. 담당을 다시 확인하세요.');
            return;
          }
          if (undo) {
            const result = await assign(previous ?? '');
            if (result.handoff_pending) { await read(); return; }
            toast('이전 담당으로 되돌렸습니다.');
          } else {
            await actions.reopen!(latest.agent?.key ?? '', latest.archived ?? archived);
          }
          win.close();
        } catch (e) {
          if (signal.aborted) return;
          const message = e?.agentHint || (e?.status === 409 && e?.body?.code === 'agent_busy'
            ? busy + (undo ? ' 답변을 마친 뒤 되돌리세요.' : ' 답변을 마친 뒤 대화를 다시 여세요.')
            : e?.status === 409 && toldWhy.includes(e?.body?.code) ? e.message
            : e?.status === 409 ? '대화 상태가 바뀌어 요청을 마치지 못했습니다. 담당을 다시 확인하세요.'
            : e?.status === 403 ? '이 세션이나 담당 에이전트에 접근할 권한이 없습니다.'
            : e?.status === 401 ? '로그인이 만료됐습니다. 다시 로그인하세요.'
            : e?.status === 404 ? '세션이나 담당 에이전트를 찾을 수 없습니다.'
            : undo ? '이전 담당으로 되돌리지 못했습니다. 담당을 다시 확인하세요.'
            : '대화를 다시 열지 못했습니다. 세션 담당을 확인하고 다시 여세요.');
          await read(message);
        }
      };
      const reopen = button('다시 열기', () => apply(false), 'primary');
      const restore = button('되돌리기', () => apply(true));
      win.body.replaceChildren(group('', null,
        row(current.handoff_pending ? '새 담당' : '현재 담당', null, value(name)),
        nextRow, appRow,
        current.handoff_pending && !unusable && actions.reopen ? row('이 대화', null, reopen) : null,
        canUndo ? row(prior ? '이전 담당 · ' + prior.name : '이전 담당', null, restore) : null,
      )!, status);
      if (why && !(bare && archived)) win.body.append(why);
      if (failure) win.body.append(notice('bad', failure));
      //  여는 데 실패하면 apply 가 이 화면을 까닭과 함께 다시 그린다 — 그때는 사람이 [다시 열기]와 [되돌리기] 중에 고른다.
      if (resume && reopen.isConnected) void apply(false);
      return;
    }
    const open = (tab: string): void => {
      if (!active) return;
      mayLeave(win.root, () => {
        win.close();
        location.hash = '#/agents/' + encodeURIComponent(active.key) + '?tab=' + tab;
      });
    };
    const more = active ? [row('업무와 실행 이력', null, button('열기', () => open('work'))),
      row('담당 설정', null, button('열기', () => open('settings')))] : [];
    if (appRow) {
      win.body.replaceChildren(group('', null,
        row('현재 담당', null, value(name)), appRow,
        row('담당 변경', null, value('이 대화에서는 바꿀 수 없음')), ...more)!);
      if (why) win.body.append(why);
      return;
    }
    // 사용할 수 없게 된 담당과 기본값은 구분한다. 기본값을 직접 고르면 기존 배정이 해제된다.
    const stale = unusable && !bare;
    if (stale) choices.unshift(['@unavailable', '요청 불가']);
    // 첫 줄은 지금 맡고 있는 담당이고, 바뀐 기본 담당은 다른 에이전트처럼 고른다.
    if (kept) {
      const others = choices.slice(1).filter(([key]) => key !== assigned?.key);
      choices.splice(0, choices.length, ['', assigned ? '담당 · ' + assigned.name : '담당 없음'],
        ...(base ? [[base.key, '기본 담당 · ' + base.name] as Opt] : []), ...others);
    }
    // 기본 담당을 직접 맡긴 대화도 목록에서는 같은 줄이다.
    const start = stale ? '@unavailable' : current.default || assigned === base ? '' : assigned!.key;
    const host = el('div', {});
    const error = el('div', { role: 'alert' });
    const edit = draft(host, { key: start }, {
      async save(_patch, next) {
        const key = next.key;
        if (key && !agents.some(a => a.key === key)) return false;
        selector.disabled = true;
        try {
          const result = await assign(key);
          if (result.handoff_pending) { await read(undefined, true); return true; }
          win.close();
          if (result.restart_required) toast('담당을 변경했습니다. ' + restartGuide);
          return true;
        } catch (e) {
          const code = e?.status, told = code === 409 && toldWhy.includes(e?.body?.code);
          const message = told ? e.message
            : code === 403 ? '이 세션이나 담당 에이전트에 접근할 권한이 없습니다.'
            : code === 409 && e?.body?.code === 'agent_busy' ? busy + ' 답변을 마친 뒤 담당을 바꿔 주세요.'
            : code === 409 ? '대화 설정이나 담당이 바뀌어 저장하지 못했습니다.'
            : code === 404 ? '세션이나 담당 에이전트를 찾을 수 없습니다.'
            : code === 401 ? '로그인이 만료됐습니다. 다시 로그인하세요.'
            : '담당을 바꾸지 못했습니다. 세션 담당을 다시 확인하세요.';
          error.replaceChildren(notice('bad', message));
          if (code === 409 && !told) error.append(button('다시 불러오기', () => {
            edit.set({ key: start });
            void read();
          }));
          return false;
        } finally { selector.disabled = false; }
      },
      redraw() { if (!signal.aborted && host.isConnected) show(current, options); },
    });
    const impact = el('div', { role: 'status' });
    const selector = select(choices, start, key => {
      edit.set({ key });
      error.replaceChildren();
      impact.replaceChildren();
      if (key === start || key === '@unavailable') return;
      impact.append(notice('warn', (actions.reopen ? '저장하면 이 대화를 새 담당으로 다시 엽니다. ' : '대화를 다시 열면 새 담당이 이어받습니다. ') +
        '볼 수 있는 문답만 이어지고 원본은 보관됩니다. 역할과 도구, 개인 기억은 새 담당의 권한에 맞춰 적용합니다.'));
    }, { label: '담당 에이전트' });
    if (stale) selector.options[0].disabled = true;
    host.append(group('', null,
      row('현재 담당', null, value(name)), nextRow,
      row('이 대화의 앱과 도구', null, button('확인', () => openSessionAssets(session), '', { label: '이 대화의 앱과 도구 확인' })),
      agents.length || stale ? row('담당 변경', null, selector) : none('요청할 수 있는 에이전트가 없습니다.'),
      ...more)!);
    if (why) host.append(why);
    if (failure) host.append(notice('bad', failure));
    host.append(impact, error);
    win.body.replaceChildren(host);
  };
  const read = async (failure?: string, resume = false): Promise<void> => {
    if (signal.aborted) return;
    win.body.replaceChildren(loading('세션 담당을 불러오는 중'));
    try {
      const [current, options] = await Promise.all([getCurrent(), sessionAgentOptions(signal)]);
      if (signal.aborted) return;
      show(current, options, failure, resume);
    } catch (e) {
      if (signal.aborted) return;
      const code = e?.status;
      win.body.replaceChildren(notice('bad', code === 403 ? '세션 담당을 볼 권한이 없습니다.'
        : code === 401 ? '로그인이 만료됐습니다. 다시 로그인하세요.'
        : code === 404 ? '이 세션의 담당을 확인할 수 없습니다.'
        : '세션 담당을 불러오지 못했습니다. 다시 시도하세요.'));
      if (![401, 403, 404].includes(code)) win.body.append(button('다시 시도', () => read(failure)));
    }
  };
  void read();
}
