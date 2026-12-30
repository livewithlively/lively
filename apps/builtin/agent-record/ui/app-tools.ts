// 설치 앱의 도구는 이 에이전트와 게시된 앱 버전 한 곳에만 허용한다.
// 계정 연결, 개인의 앱 동의, 에이전트 역할 변경안과 별도로 저장한다.
import { api, hasScope } from '@lively/shell';
import { confirmDialog, el, replaceKids } from '@lively/ui';
import { empty, head, tile } from './atoms.js';
import { distinctAppTitles, type WorkApp } from './model.js';

interface AppGrant extends WorkApp {
  release: string;
  allowed: boolean;
  available: boolean;
  stale?: boolean;
  permissions: { scopes: string[]; tools: string[] };
}
interface Registry { agent: string; revision: string; editable: boolean; apps: AppGrant[] }

const button = (label: string, primary = false): HTMLButtonElement =>
  el('button', { type: 'button', class: 'ag-btn' + (primary ? ' primary' : '') }, label) as HTMLButtonElement;

export function appToolsTile(agent: string, name: string): HTMLElement | null {
  if (!hasScope('admin')) return null;
  const path = '/api/ui/record/agents/' + encodeURIComponent(agent) + '/app-tools';
  const status = el('p', { class: 'ag-rt-s', role: 'status' }) as HTMLElement;
  const list = el('div', { class: 'ag-list' }) as HTMLElement;
  const box = tile('ag-app-grants', head('설치 앱의 도구', 'lock', ''), status, list);
  box.hidden = true;
  let busy = false;
  const hide = (): void => { box.hidden = true; list.replaceChildren(); status.textContent = ''; };
  async function read(note = ''): Promise<void> {
    try {
      const data: Registry = await api(path, { cache: 'no-store' });
      if (!hasScope('admin')) { hide(); return; }
      if (data.agent !== agent || typeof data.revision !== 'string' || !Array.isArray(data.apps)) throw new Error();
      status.textContent = note;
      replaceKids(list, data.apps.length ? distinctAppTitles(data.apps).map(app => row(app, data)) : empty('도구를 제공하는 설치 앱이 없습니다.'));
    } catch (e) {
      const code = (e as { status?: number }).status;
      if (code === 403 || code === 404 || code === 401) { hide(); return; }
      status.textContent = '앱 허용 상태를 확인하지 못했습니다.';
      const retry = button('다시 확인');
      retry.onclick = () => { retry.disabled = true; void read(); };
      replaceKids(list, retry);
    }
    box.hidden = false;
  }
  async function change(app: AppGrant, revision: string, allow: boolean): Promise<void> {
    if (busy || !hasScope('admin')) return;
    busy = true;
    const action = allow ? app.stale ? '다시 허용' : '허용' : '거두기';
    try {
      const ok = await confirmDialog({
        title: allow ? name + '에게 ' + app.title + ' 도구를 허용할까요?' : name + '의 ' + app.title + ' 도구 권한을 거둘까요?',
        message: allow ? '현재 게시된 버전에서만 사용할 수 있습니다. 앱 버전이 바뀌면 다시 허용해야 합니다.'
          : '이 에이전트는 다음 호출부터 이 앱의 도구를 쓸 수 없습니다.',
        confirmText: action, danger: !allow,
      });
      if (!ok || !box.isConnected || !hasScope('admin')) return;
      replaceKids(list, empty('허용 상태를 바꾸고 있습니다.'));
      await api(path, { method: 'POST', body: JSON.stringify({
        revision, app: app.id, release: app.release, allow, reason: '에이전트 설정에서 설치 앱 도구 ' + action,
      }) });
      await read(allow ? '도구를 허용했습니다.' : '도구 권한을 거뒀습니다.');
    } catch (e) {
      const code = (e as { status?: number }).status;
      if (code === 401 || code === 403) { hide(); return; }
      await read(code === 409 ? '앱이나 허용 상태가 바뀌었습니다. 권한을 다시 확인하세요.'
        : '변경 결과를 확인하지 못했습니다. 현재 허용 상태를 확인하세요.');
    } finally { busy = false; }
  }
  function row(app: AppGrant, data: Registry): HTMLElement {
    const state = !app.available ? '사용 불가' : app.stale ? '다시 허용 필요' : app.allowed ? '허용됨' : '미허용';
    const reveal = button('권한 확인');
    reveal.setAttribute('aria-label', app.title + ' 권한 확인');
    reveal.setAttribute('aria-expanded', 'false');
    const details = el('div', { class: 'ag-app-grant-details' }) as HTMLElement;
    details.hidden = true;
    reveal.onclick = () => {
      details.hidden = !details.hidden;
      reveal.setAttribute('aria-expanded', String(!details.hidden));
      reveal.textContent = details.hidden ? '권한 확인' : '닫기';
      if (details.hidden || details.childElementCount) return;
      const permitted = app.permissions;
      const complete = app.available && Array.isArray(permitted?.scopes) && Array.isArray(permitted?.tools)
        && !!app.release && Array.isArray(app.tools) && app.tools.length > 0;
      if (complete) {
        details.append(
          el('span', {}, '필요한 권한 · ' + (permitted.scopes.join(', ') || '없음')),
          el('span', {}, '앱이 쓰는 도구 · ' + (permitted.tools.join(', ') || '없음')),
          el('div', { class: 'ag-app-decls' }, app.tools.map(tool => el('span', {},
            el('strong', {}, tool.title || tool.name), el('small', {}, tool.name + ' · ' + (tool.write ? '쓰기' : '읽기'))))),
        );
      } else details.append(empty('이 에이전트는 현재 이 앱의 도구를 쓸 수 없습니다.'));
      if (!data.editable) return;
      const actions = el('div', { class: 'ag-duty-actions' });
      if (app.stale || app.allowed) {
        const revoke = button('거두기');
        revoke.onclick = () => { void change(app, data.revision, false); };
        actions.append(revoke);
      }
      if (complete && (app.stale || !app.allowed)) {
        const grant = button(app.stale ? '다시 허용' : '허용', true);
        grant.onclick = () => { void change(app, data.revision, true); };
        actions.append(grant);
      }
      details.append(actions);
    };
    return el('div', { class: 'ag-app-grant' },
      el('div', { class: 'ag-li ag-grant' },
        el('span', {}, el('strong', {}, app.title), el('small', {}, state)), reveal), details);
  }
  void read();
  return box;
}
