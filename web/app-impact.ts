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
  can_remove?: boolean;
  builtin?: boolean;
}

type Action = 'enable' | 'disable' | 'remove' | 'restrict';
type Group = { kind: string; total?: number; items: Array<{ name: string; reason?: string }> };

const CHANGED = 'lively:app-enabled';
interface AppChange { id: string; enabled: boolean }
const announce = ({ id, enabled }: AppChange): void => { window.dispatchEvent(new CustomEvent(CHANGED, { detail: { id, enabled } })); };

/** 켬·끔이 바뀌었다고 알린다. 셸과 그 안의 액자는 내 정보를 따로 들고 있어, 한쪽에서 바꾸면 다른 쪽도 다시 읽게 한다. */
function appChanged(change: AppChange): void {
  announce(change);
  const frames = [...document.querySelectorAll<HTMLIFrameElement>('iframe[src*="embed=1"]')].map((f) => f.contentWindow);
  for (const other of [window.parent === window ? null : window.parent, ...frames]) other?.postMessage({ type: CHANGED, ...change }, location.origin);
}
let following = false;
/** 다른 문서(셸이나 액자)에서 바꾼 켬·끔을 이 문서에도 알린다. 문서마다 한 번만 건다. */
export function followAppChanges(): void {
  if (following) return;
  following = true;
  window.addEventListener('message', (e: MessageEvent) => {
    if (e.origin !== location.origin || e.data?.type !== CHANGED || typeof e.data.id !== 'string') return;
    void refreshProducts(() => {}).then(() => announce({ id: e.data.id, enabled: e.data.enabled === true }));
  });
}

/** host가 떠 있는 동안 앱이나 기능을 켜거나 끄면 run을 부른다. */
export function onAppChange(host: HTMLElement, run: () => void): void {
  followAppChanges();
  const heard = (): void => { if (host.isConnected) run(); else window.removeEventListener(CHANGED, heard); };
  window.addEventListener(CHANGED, heard);
}

const connections = new Map([
  ['dependents', '이 앱이 필요한 다른 앱'],
  ['agents', '담당 에이전트'], ['subscriptions', '연결된 업무'], ['triggers', '호출 규칙'], ['sessions', '세션'],
]);
let checking = false;

/** note — 앱마다 다른 결과를 알릴 때 기본 문장 대신 쓴다. */
export async function confirmAppChange(app: AppForChange, action: Action, current: () => boolean, note?: string): Promise<boolean> {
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
    let named = false;
    for (const group of p.groups as Group[]) {
      if (!Array.isArray(group.items)) throw new Error();
      if (group.kind === 'impact' && (action === 'disable' || action === 'remove')) {
        lines.push(...group.items.map(item => item.name + (item.reason ? ': ' + item.reason : '')));
        named = group.items.some(item => item.reason);
      }
      const label = connections.get(group.kind);
      const total = group.total ?? group.items.length;
      if (label && total) counts.push(label + ' ' + total + '건');
    }
    if (named) lines.unshift('다음 항목에서 이 앱을 쓸 수 없게 됩니다.');
    else if (counts.length) lines.unshift('내가 볼 수 있는 연결은 ' + counts.join(', ') + '입니다.');
    const name = '「' + app.title + '」';
    const prompt = {
      enable: { title: name + ' 앱을 켤까요?', message: '권한이 있는 구성원이 이 앱을 다시 쓸 수 있습니다.', yes: '켜기' },
      disable: { title: name + ' 앱을 끌까요?', message: app.visibility === 'me'
        ? '다시 켤 때까지 이 앱을 열 수 없습니다.' : '다시 켤 때까지 모든 구성원이 이 앱을 쓸 수 없습니다.', yes: '끄기' },
      remove: { title: name + ' 앱을 지울까요?', message: '이 앱을 만들 때 앱빌더에서 연 세션도 함께 지웁니다. 일반 대화는 남습니다.', yes: '앱 지우기' },
      restrict: { title: name + ' 앱을 나만 쓰도록 바꿀까요?', message: '다른 구성원은 이 앱을 열 수 없습니다.', yes: '나만 사용' },
    }[action];
    const body = [note || prompt.message, ...lines].map(text => el('p', { text }));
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
  if (app.builtin) await refreshProducts(item => { if (item.id === app.id) item.enabled = enabled; });
  appChanged({ id: app.id, enabled });
  toast(enabled ? '앱을 켰습니다.' : '앱을 껐습니다.');
  return true;
}

/** 직접 만든 앱을 지운다. 나만 보는 앱과 공개한 앱은 지우는 창구가 다르다. */
export async function removeApp(app: AppForChange, current: () => boolean): Promise<boolean> {
  if (app.can_remove !== true || !await confirmAppChange(app, 'remove', current,
    (app.visibility === 'me' ? '이 앱을 다시 열 수 없습니다.' : '모든 구성원이 이 앱을 쓸 수 없습니다.') + ' 앱에 저장한 데이터는 7일 동안 보관합니다. 대화는 남습니다.')) return false;
  try {
    const result = await api('/api/ui/apps/' + encodeURIComponent(app.id) + (app.visibility === 'me' ? '/discard' : '/remove'), { method: 'POST', body: '{}' });
    if (result?.ok !== true || result.removed !== app.id) throw new Error();
  } catch (error: any) {
    toast(error?.status === 403 ? '이 앱을 지울 권한이 없습니다.' : error?.status === 404 ? '이미 지운 앱입니다. 목록을 새로고침하세요.'
      : error?.status === 409 ? error.message || '앱 상태가 바뀌었습니다. 목록을 새로고침하세요.'
      : '앱을 지웠는지 확인하지 못했습니다. 목록을 새로고침하세요.', true);
    return false;
  }
  appChanged({ id: app.id, enabled: false });
  toast('「' + app.title + '」 앱을 지웠습니다.');
  return true;
}

/** 바꾼 값을 먼저 반영하고 내 정보를 다시 읽는다. 다른 기능도 함께 바뀔 수 있다. 같은 로그인에서만 현재 권한을 갱신한다. */
async function refreshProducts(apply: (item: { id: string; enabled: boolean; modules: Record<string, boolean> }) => void): Promise<void> {
  const viewer = state.me;
  if (!Array.isArray(viewer?.product_apps)) return;
  viewer.product_apps.forEach(apply);
  const latest = await api('/api/ui/me', { cache: 'no-store' }).catch(() => null);
  if (state.me !== viewer || latest?.userId !== viewer.userId || !Array.isArray(latest.product_apps)) return;
  viewer.product_apps = latest.product_apps;
  for (const key of ['developer_preview', 'agent_record', 'agile', 'vault']) viewer[key] = latest[key] === true;
}

export interface AppModule { id: string; title: string; enabled: boolean; can?: 'enable' | 'disable'; stops?: string; needs?: string }

// 하위 기능마다 이미 있는 저장 창구를 그대로 쓴다. 누가 바꿀 수 있는지는 그 창구가 정한다. 여기에 없는 기능은 앱 등록부의 켬·끔을 쓴다.
const moduleWrites: Record<string, { path: string; field: string }> = {
  agents: { path: '/api/ui/org/agent-record', field: 'enabled' },
  agile: { path: '/api/ui/org/agent-record', field: 'agile' },
  passwords: { path: '/api/ui/org/vault', field: 'enabled' },
};
const registry = (id: string) => ({ path: '/api/ui/apps/' + encodeURIComponent(id) + '/enabled', field: 'enabled' });

/** 앱 안의 기능 하나를 켜거나 끈다. 앱과 다른 기능은 그대로 둔다. */
export async function changeModule(product: string, module: AppModule, current: () => boolean): Promise<boolean> {
  if (!module.can || checking || !current()) return false;
  const enabled = module.can === 'enable';
  const writes = [moduleWrites[module.id] || registry(module.id)];
  // 암호 관리는 관리자 설정과 앱 등록부가 모두 켜져 있어야 쓴다.
  if (enabled && module.id === 'passwords') writes.push(registry(module.id));
  const ok = await ask({ title: '「' + module.title + '」 기능을 ' + (enabled ? '켤까요?' : '끌까요?'), yes: enabled ? '켜기' : '끄기', danger: !enabled,
    body: el('p', { text: !enabled && module.stops || '이 워크스페이스의 모든 구성원에게 적용합니다.' }) });
  if (!ok || !current()) return false;
  try {
    for (const write of writes) {
      const result = await api(write.path, { method: 'POST', body: JSON.stringify({ [write.field]: enabled }) });
      if (result?.[write.field] !== enabled) throw new Error();
    }
  } catch (error: any) {
    toast(error?.status === 403 ? '이 기능의 사용 설정을 바꿀 권한이 없습니다.' : '기능의 사용 상태를 확인하지 못했습니다. 앱 속성을 다시 여세요.', true);
    return false;
  }
  await refreshProducts(item => { if (item.id === product && item.modules) item.modules[module.id] = enabled; });
  appChanged({ id: module.id, enabled });
  toast(enabled ? '기능을 켰습니다.' : '기능을 껐습니다.');
  return true;
}
