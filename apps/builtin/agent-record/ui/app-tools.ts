// 설치 앱의 도구는 이 에이전트와 게시된 앱 버전 한 곳에만 허용한다.
// 계정 연결, 개인의 앱 동의, 에이전트 역할 변경안과 별도로 저장한다.
import { api, hasScope } from '@lively/shell';
import { confirmDialog, el, replaceKids } from '@lively/ui';
import { empty, head, lab, sel, tile } from './atoms.js';
import { distinctAppTitles, type WorkApp } from './model.js';

interface AppGrant extends WorkApp {
  release: string;
  allowed: boolean;
  available: boolean;
  stale?: boolean;
  builtin?: boolean;
  inherited?: boolean;
  reason?: string;
  /** 저장한 뒤 달라져 확인이 필요한 기능. 도구 이름이나 종류:이름이다. */
  review?: { added: string[]; changed: string[]; removed: string[] };
  assets?: { kind: string; id: string; title: string }[];
  selected_tools?: string[];
  selected_assets?: string[];
  permissions: { scopes: string[]; tools: string[] };
}
interface Registry { agent: string; revision: string; editable: boolean; apps: AppGrant[] }

const MODES = { inherit: '일반 설정', pick: '직접 선택', exclude: '제외' };
/** 저장한 사용 범위. 확인이 필요한 앱도 직접 선택한 상태다. */
const modeOf = (app: AppGrant): keyof typeof MODES => app.inherited ? 'inherit' : app.allowed || app.stale ? 'pick' : 'exclude';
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
  async function change(app: AppGrant, revision: string, allow: boolean,
    selection?: { tools?: string[]; assets?: string[]; inherit?: boolean }): Promise<void> {
    if (busy || !hasScope('admin')) return;
    busy = true;
    const action = selection ? '저장' : allow ? app.stale ? '다시 허용' : '허용' : '거두기';
    try {
      const ok = await confirmDialog({
        title: selection ? name + '의 ' + app.title + ' 사용 범위를 바꿀까요?' : allow ? name + '에게 ' + app.title + ' 도구를 허용할까요?' : name + '의 ' + app.title + ' 도구 권한을 거둘까요?',
        message: selection ? selection.inherit ? '다음 실행부터 일반 설정을 따릅니다.'
          : allow ? '선택한 도구 ' + selection.tools!.length + '개와 추가 항목 ' + selection.assets!.length + '개만 허용합니다.'
          : '다음 실행부터 이 앱의 도구와 추가 항목을 제외합니다.'
          : allow ? '현재 게시된 버전에서만 사용할 수 있습니다. 앱 버전이 바뀌면 다시 허용해야 합니다.'
          : '이 에이전트는 다음 호출부터 이 앱의 도구를 쓸 수 없습니다.',
        confirmText: action, danger: !allow && !selection?.inherit,
      });
      if (!ok || !box.isConnected || !hasScope('admin')) return;
      replaceKids(list, empty('허용 상태를 바꾸고 있습니다.'));
      await api(path, { method: 'POST', body: JSON.stringify({
        revision, app: app.id, release: app.release, allow, ...selection, reason: selection ? '에이전트 설정에서 기본 앱의 사용 범위 변경' : '에이전트 설정에서 설치 앱 도구 ' + action,
      }) });
      await read(selection ? '사용 범위를 저장했습니다.' : allow ? '도구를 허용했습니다.' : '도구 권한을 거뒀습니다.');
    } catch (e) {
      const code = (e as { status?: number }).status;
      if (code === 401 || code === 403) { hide(); return; }
      await read(code === 409 ? '앱이나 허용 상태가 바뀌었습니다. 권한을 다시 확인하세요.'
        : '변경 결과를 확인하지 못했습니다. 현재 허용 상태를 확인하세요.');
    } finally { busy = false; }
  }
  function builtin(app: AppGrant, data: Registry, details: HTMLElement): void {
    if (app.reason) details.append(el('small', { class: 'ag-mute' }, app.reason));
    if (!app.available) {
      details.append(empty('현재 이 앱을 사용할 수 없습니다.'));
      return;
    }
    const initial = modeOf(app);
    const mode = sel([{ value: 'inherit', label: '일반 설정 따르기' }, { value: 'pick', label: '직접 선택' },
      { value: 'exclude', label: '이 앱 제외' }], initial, app.title + ' 사용 범위');
    const tools = app.tools ?? [], assets = app.assets ?? [];
    const fromTools = app.selected_tools ?? tools.map(t => t.name);
    const fromAssets = app.selected_assets ?? assets.map(a => a.kind + ':' + a.id);
    const selectedTools = new Set(fromTools), selectedAssets = new Set(fromAssets);
    const labels = new Map([['skill', '스킬'], ['hook', '훅'], ['command', '명령'], ['subagent', '하위 에이전트']]);
    const added = new Set(app.review?.added), widened = new Set(app.review?.changed);
    const note = (key: string) => added.has(key) ? ' · 새로 추가됨' : widened.has(key) ? ' · 읽기에서 쓰기로 바뀜' : '';
    // 확인할 기능을 목록 앞에 둔다.
    const ahead = <T>(items: T[], key: (item: T) => string): T[] => [...items.filter(i => note(key(i))), ...items.filter(i => !note(key(i)))];
    const save = button('저장', true);
    const list = el('div', { class: 'ag-app-decls' });
    const changed = (keys: Set<string>, prior: string[]) => keys.size !== prior.length || prior.some(k => !keys.has(k));
    const update = () => {
      list.hidden = mode.value === 'exclude';
      list.querySelectorAll('input').forEach((i: HTMLInputElement) => { i.disabled = mode.value !== 'pick' || !data.editable; });
      save.disabled = !data.editable || (mode.value === initial && !(mode.value === 'pick' &&
        (app.stale || changed(selectedTools, fromTools) || changed(selectedAssets, fromAssets))));
    };
    const choose = (keys: Set<string>, key: string, label: string, title: string, meta: string) => {
      const input = el('input', { type: 'checkbox', 'aria-label': label }) as HTMLInputElement;
      input.checked = keys.has(key);
      input.onchange = () => { if (input.checked) keys.add(key); else keys.delete(key); update(); };
      return el('label', { class: 'ag-li' }, input, el('span', {}, el('strong', {}, title), el('small', {}, meta)));
    };
    for (const t of ahead(tools, t => t.name)) list.append(choose(selectedTools, t.name, '도구 · ' + t.name, t.title || t.name,
      t.name + ' · ' + (t.write ? '쓰기' : '읽기') + note(t.name)));
    const assetKey = (a: { kind: string; id: string }) => a.kind + ':' + a.id;
    for (const a of ahead(assets, assetKey)) {
      const kind = labels.get(a.kind) || a.kind;
      list.append(choose(selectedAssets, assetKey(a), kind + ' · ' + a.title, a.title, kind + ' · ' + a.id + note(assetKey(a))));
    }
    if (!tools.length && !assets.length) list.append(empty('이 앱에서 고를 수 있는 항목이 없습니다.'));
    const gone = (app.review?.removed ?? []).map(key => {
      const [kind, id] = key.split(':');
      return id ? (labels.get(kind) || kind) + ' ' + id : key;
    });
    if (gone.length) details.append(el('small', {}, '앱에서 없어진 기능 · ' + gone.join(', ')));
    mode.onchange = update;
    mode.disabled = !data.editable;
    save.onclick = () => {
      if (save.disabled || busy) return;
      const pick = mode.value === 'pick';
      void change(app, data.revision, pick, pick ? {
        tools: tools.map(t => t.name).filter(k => selectedTools.has(k)),
        assets: assets.map(a => a.kind + ':' + a.id).filter(k => selectedAssets.has(k)),
      } : mode.value === 'inherit' ? { inherit: true } : {});
    };
    details.append(lab('사용 범위', mode), list);
    if (data.editable) details.append(el('div', { class: 'ag-duty-actions' }, save));
    update();
  }
  function row(app: AppGrant, data: Registry): HTMLElement {
    const state = !app.available ? '사용 불가'
      : app.builtin ? MODES[modeOf(app)] + (app.stale ? ' · 확인 필요' : '')
      : app.stale ? '다시 허용 필요' : app.allowed ? '허용됨' : '미허용';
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
      if (app.builtin) { builtin(app, data, details); return; }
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
