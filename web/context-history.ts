// 세션과 지식을 함께 읽을 수 있는 기록만 서버가 돌려준다. 개인 기억과 실행 원문은 조회하지 않는다.
import { api, el, relTime } from './core.js';
import { RECALL_HOOK, openHookAudience } from './admin-hooks-assets.js';
import { loadAdmin } from './admin-rerender.js';
import { openRouteMsg } from './lib/open-route.js';
import { sessionChoice } from './session-choice.js';
import { button, group, loading, none, notice, row, toggle, value } from './settings-ui.js';

type HistoryView = 'records' | 'recall';
interface Entry {
  session_id: string;
  at: string;
  kind: 'saved' | 'opened' | 'recalled' | 'excluded';
  name: string;
  title: string;
  version: number | null;
  current_version: number;
  reason?: string;
}
interface Page { page: number; entries: Entry[]; more: boolean }
const labels = { saved: '저장', opened: '열람', recalled: '소환', excluded: '제외' };
const requests = new WeakMap<HTMLElement, AbortController>();

function link(text: string, href: string) {
  return el('a', { href, text, onclick: (e: MouseEvent) => {
    if (window.parent === window || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    window.parent.postMessage(openRouteMsg(href), location.origin);
  } });
}
function historyRow(item: Entry) {
  const version = item.version == null ? '판 기록 없음' : '당시 ' + item.version + '판';
  const current = item.version === item.current_version ? '' : '현재 ' + item.current_version + '판';
  const status = [labels[item.kind], version, current, item.reason].filter(Boolean).join(' · ');
  const name = link(item.title || item.name, '#/k/' + encodeURIComponent(item.name));
  const session = link('세션 열기', '#/s/' + encodeURIComponent(item.session_id));
  session.setAttribute('aria-label', (item.title || item.name) + ' ' + labels[item.kind] + ' 세션 열기');
  return row(name, { sub: status }, el('time', { datetime: item.at, title: item.at, text: relTime(item.at) }), session);
}

/** 자동 소환을 켜고 끄는 줄. 훅을 고칠 수 있는 사람에게만 서버가 훅 목록을 보내므로 그 밖에는 줄이 없다. */
async function recallRows(redraw: () => void): Promise<HTMLElement[]> {
  const hook = ((await loadAdmin().catch(() => null))?.orgHooks || []).find((h: any) => h.id === RECALL_HOOK);
  if (!hook) return [];
  const name = '요청에 맞는 지식 자동 소환', n = hook.target_members?.length || 0;
  return [
    row(name, { help: '요청을 보내면 관련된 지식을 찾아 AI에게 함께 보냅니다. 구성원의 다음 대화부터 적용됩니다.' }, toggle(hook.enabled !== false, async (on) => {
      await api('/api/ui/org/hook', { method: 'POST', body: JSON.stringify({ id: RECALL_HOOK, enabled: on }) });
      hook.enabled = on;
    }, { label: name })),
    row('받는 사람', null, value(n ? n + '명' : '모두', 'mut'), button('바꾸기', () => openHookAudience(RECALL_HOOK, redraw), '', { label: '받는 사람 바꾸기' })),
  ];
}

export async function renderBrainHistory(view: HTMLElement, kind: HistoryView) {
  requests.get(view)?.abort();
  const controller = new AbortController();
  requests.set(view, controller);
  const signal = controller.signal;
  const root = el('div', { class: 'ctx-history' });
  view.replaceChildren(root);
  let ticket = 0;
  const fromSettings = new URLSearchParams(location.hash.split('?')[1]).get('from') === 'settings';
  const show = async (session: string, label: string) => {
    const current = ++ticket;
    const list = el('div', {});
    const next = el('div', {});
    const choose = (id: string, name: string) => {
      const picked = new URLSearchParams({ ...(id ? { session_id: id } : {}), ...(fromSettings ? { from: 'settings' } : {}) }).toString();
      const href = '#/context/' + kind + (picked ? '?' + picked : '');
      if (window.parent !== window) window.parent.postMessage(openRouteMsg(href), location.origin);
      else {
        history.replaceState(history.state, '', href);
        void show(id, name);
      }
    };
    const load = async (page: number) => {
      next.replaceChildren(loading('기록을 불러오는 중'));
      try {
        const params = new URLSearchParams({ page: String(page), view: kind });
        if (session) params.set('session_id', session);
        const data: Page = await api('/api/ui/brain/session-history?' + params, { signal, cache: 'no-store' });
        if (signal.aborted || ticket !== current || !list.isConnected) return;
        if (!Array.isArray(data?.entries) || data.page !== page || data.entries.some(e =>
          (session && e.session_id !== session) || !e.name || !e.session_id ||
          !(kind === 'records' ? ['saved', 'opened'] : ['recalled', 'excluded']).includes(e.kind))) throw new Error();
        list.append(...data.entries.map(historyRow));
        next.replaceChildren();
        if (data.more) next.append(button('더 보기', () => load(page + 1)));
        else if (!list.childNodes.length) list.append(none(kind === 'records'
          ? '저장하거나 읽은 지식이 없습니다.' : '소환하거나 제외한 지식이 없습니다.'));
      } catch (e) {
        if (signal.aborted || ticket !== current || !list.isConnected) return;
        if (e?.status === 403 || e?.status === 404 || e?.status === 401) {
          list.replaceChildren();
          next.replaceChildren(notice('bad', e.status === 404 ? '세션을 찾을 수 없습니다.' :
            e.status === 401 ? '로그인이 만료됐습니다. 다시 로그인하세요.' : '기록을 볼 권한이 없습니다.'));
        } else next.replaceChildren(notice('bad', '기록을 불러오지 못했습니다.'), button('다시 시도', () => load(page)));
      }
    };
    const recall = kind === 'recall';
    const right = !recall ? link('기록 요청 설정', '#/context/deliver/stop') : fromSettings ? link('전체 설정으로 돌아가기', '#/system/inject') : null;
    const rows = recall ? await recallRows(() => void show(session, label)) : [];
    if (signal.aborted || ticket !== current) return;
    const picker = sessionChoice(session, label, choose, signal);
    root.replaceChildren(group(recall ? '지식 소환' : '세션 기록', { right }, ...rows, ...picker),
      group(recall ? '소환한 지식과 제외한 지식' : '저장하고 읽은 지식', { foot: next }, list));
    await load(1);
  };
  const query = new URLSearchParams(location.hash.split('?')[1]);
  await show(query.get('session_id') || '', '');
}
