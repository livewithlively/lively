// 앱 속성에서 이 사용자가 볼 수 있는 연결만 확인한다. 앱을 시작하거나 권한을 바꾸지 않는다.
import { api, el, state, toast } from './core.js';
import { ask } from './settings-ui.js';

interface AppForChange {
  id: string;
  title: string;
  version?: string | null;
  visibility?: 'all' | 'me';
  enabled?: boolean;
  can_toggle?: boolean;
  builtin?: boolean;
}

type Action = 'enable' | 'disable' | 'remove' | 'restrict';
type Group = { kind: string; total?: number; items: Array<{ name: string }> };

const connections = new Map([
  ['dependents', '이 앱이 필요한 다른 앱'],
  ['agents', '담당 에이전트'], ['subscriptions', '연결된 업무'], ['triggers', '호출 규칙'], ['sessions', '세션'],
]);
let checking = false;

export async function confirmAppChange(app: AppForChange, action: Action, current: () => boolean): Promise<boolean> {
  if (checking || !current()) return false;
  checking = true;
  const pending = window.setTimeout(() => {
    if (current()) toast('이 앱에 연결된 업무와 세션을 확인하고 있습니다.');
  }, 600);
  try {
    const query = new URLSearchParams({ kind: 'installed', id: app.id });
    const p = await api('/api/ui/app-properties?' + query, { cache: 'no-store' });
    window.clearTimeout(pending);
    if (!current()) return false;
    if (!p || p.kind !== 'installed' || p.id !== app.id || p.session_id || !Array.isArray(p.groups)) throw new Error();
    const toggle = action === 'enable' || action === 'disable';
    if (toggle && (p.can_toggle === false || app.can_toggle && p.can_toggle !== true)) {
      toast('이 앱의 사용 설정을 변경할 권한이 없습니다.', true);
      return false;
    }
    if (p.version && app.version && p.version !== app.version ||
        toggle && p.enabled !== undefined && p.enabled !== app.enabled) {
      toast('앱 버전이나 사용 상태가 바뀌었습니다. 목록을 새로고침하세요.', true);
      return false;
    }
    const lines: string[] = [];
    const counts: string[] = [];
    for (const group of p.groups as Group[]) {
      if (!Array.isArray(group.items)) throw new Error();
      if (group.kind === 'impact' && (action === 'disable' || action === 'remove')) lines.push(...group.items.map(item => item.name));
      const label = connections.get(group.kind);
      const total = group.total ?? group.items.length;
      if (label && total) counts.push(label + ' ' + total + '건');
    }
    if (counts.length) lines.unshift('내가 볼 수 있는 연결은 ' + counts.join(', ') + '입니다.');
    const name = '「' + app.title + '」';
    const prompt = {
      enable: { title: name + ' 앱을 켤까요?', message: '권한이 있는 구성원이 이 앱을 다시 쓸 수 있습니다.', yes: '켜기' },
      disable: { title: name + ' 앱을 끌까요?', message: app.visibility === 'me'
        ? '다시 켤 때까지 이 앱을 열 수 없습니다.' : '다시 켤 때까지 모든 구성원이 이 앱을 쓸 수 없습니다.', yes: '끄기' },
      remove: { title: name + ' 앱을 지울까요?', message: '이 앱을 만들 때 앱빌더에서 연 세션도 함께 지웁니다. 일반 대화는 남습니다.', yes: '앱 지우기' },
      restrict: { title: name + ' 앱을 나만 쓰도록 바꿀까요?', message: '다른 구성원은 이 앱을 열 수 없습니다.', yes: '나만 사용' },
    }[action];
    const body = [prompt.message, ...lines].map(text => el('p', { text }));
    return await ask({ title: prompt.title, yes: prompt.yes, body, danger: action !== 'enable' }) && current();
  } catch (error: any) {
    if (current()) toast(error?.status === 403 ? '이 앱에 연결된 항목을 확인할 권한이 없습니다.'
      : '이 앱에 연결된 항목을 확인하지 못했습니다. 다시 시도하세요.', true);
    return false;
  } finally { window.clearTimeout(pending); checking = false; }
}

// 앱빌더와 속성 창은 같은 확인과 쓰기를 사용한다. 확인창을 연 사이 다른 앱으로 이동하면 쓰지 않는다.
export async function changeAppEnabled(app: AppForChange, enabled: boolean, current: () => boolean): Promise<boolean> {
  if (app.can_toggle === false || app.enabled === enabled || !await confirmAppChange(app, enabled ? 'enable' : 'disable', current)) return false;
  try {
    const result = await api('/api/ui/apps/' + encodeURIComponent(app.id) + '/enabled', {
      method: 'POST', body: JSON.stringify({ enabled }),
    });
    if (result?.ok !== true || result.app_id && result.app_id !== app.id || result.enabled !== undefined && enabled !== result.enabled) throw new Error();
  } catch (error: any) {
    toast(error?.status === 403 ? '앱 사용 설정을 바꿀 권한이 없습니다.'
      : error?.status === 409 ? error.message || '앱 상태가 바뀌었습니다. 목록을 새로고침하세요.'
      : '앱 사용 상태를 확인하지 못했습니다. 목록을 새로고침하세요.', true);
    return false;
  }
  if (app.builtin && Array.isArray(state.me?.product_apps)) {
    const viewer = state.me;
    const item = viewer.product_apps.find((row: { id: string }) => row.id === app.id);
    if (item) item.enabled = enabled;
    // 다른 기능도 함께 바뀔 수 있다. 같은 로그인에서만 현재 권한을 갱신한다.
    const latest = await api('/api/ui/me', { cache: 'no-store' }).catch(() => null);
    if (state.me === viewer && latest?.userId === viewer.userId && Array.isArray(latest.product_apps)) {
      viewer.product_apps = latest.product_apps;
      viewer.developer_preview = latest.developer_preview === true;
    }
  }
  window.dispatchEvent(new CustomEvent('lively:app-enabled', { detail: { id: app.id, enabled } }));
  toast(enabled ? '앱을 켰습니다.' : '앱을 껐습니다.');
  return true;
}
