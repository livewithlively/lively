import { sessionChoice, type SelectSession } from '../session-choice.js';
// 코어가 제공하는 앱 속성. 같은 이름의 화면과 설치 앱을 구분한다. 담당 변경은 별도의 확인 창에서만 한다.
import { api, el, state } from '../core.js';
import { changeAppEnabled, changeModule, removeApp, type AppModule } from '../app-impact.js';
import { rendererOwner, scopedTrash, trashEntry } from '../lib/product-routes.js';
import { INSTALLED_RECENT_PREFIX, isInstalledRecentKey } from '../lib/rail-lit.js';
import { button, dialog, fold, group, loading, none, notice, row, search, status, tag, value, when } from '../settings-ui.js';
import type { CtxRow } from './ctx-menu.js';
import { icon } from './icons.js';
import { routeKey } from './tabs.js';
import { recommendedAgents, type Recommendation } from './app-recommendations.js';
import { openSessionAssets } from './session-assets.js';

export interface AppRef {
  kind: 'screen' | 'installed';
  id: string;
}

export interface AppSummary extends AppRef {
  title: string;
  status: 'active' | 'disabled' | 'failed' | 'stopped' | 'uninstalled' | null;
}

// 미제공(undefined)과 확인하지 못한 상태(null)를 구분한다. 숨겨야 하는 항목은 서버가 목록에서 뺀다.
export interface AppProperty {
  name: string;
  provided?: boolean | null;
  workspace?: boolean | null;
  allowed?: boolean | null;
  selected?: boolean | null;
  assigned?: boolean | null;
  settings?: string;
  applied?: boolean | null;
  reason?: string | null;
  restart_required?: boolean | null;
  source?: string | null;
  version?: string | null;
  /** 생기거나 바뀐 시각 */
  at?: string | null;
}

export interface AppProperties extends AppSummary {
  provider: string | null;
  origin: 'builtin' | 'custom' | 'modified' | null;
  version: string | null;
  has_server?: boolean;
  enabled?: boolean;
  can_toggle?: boolean;
  can_remove?: boolean;
  visibility?: 'all' | 'me';
  /** 앱 안에서 따로 켜고 끄는 기능. can은 지금 바꿀 수 있는 동작이다. */
  modules?: AppModule[];
  running: boolean | null;
  error: string | null;
  checked_at: string | null;
  session_id: string | null;
  settings?: string | null;
  /** 설정 화면이 따로 없는 앱의 첫 화면 */
  home?: string | null;
  recommendations?: Recommendation[];
  groups: { kind: string; items: AppProperty[]; page?: number; total?: number; more?: boolean }[];
}

const path = '/api/ui/app-properties';
const states = { active: '사용 가능', disabled: '꺼짐', failed: '시작 실패', stopped: '중지됨', uninstalled: '설치 전' };
const origins = { builtin: '기본 앱', custom: '워크스페이스 앱', modified: '워크스페이스에서 수정한 앱' };
const groups = new Map(Object.entries({
  screens: '화면', data: '데이터 종류', tools: '도구', api: 'API', mcp: 'MCP',
  events: '사건', jobs: '요청할 업무', hooks: '훅', skills: '스킬', subagents: '하위 에이전트',
  commands: '명령', instructions: '사용 안내', permissions: '권한', dependencies: '필요한 앱',
  agents: '담당 에이전트', triggers: '호출 조건', subscriptions: '연결된 업무와 호출 규칙', dependents: '이 앱이 필요한 다른 앱',
  sessions: '연결된 세션', history: '변경 이력', impact: '앱을 중지하거나 지울 때의 영향',
  permissions_history: '권한 변경 이력',
}));

/** 화면이나 전용 세션을 실행하지 않는다. 꺼진 앱은 기존 실행 목록에 넣지 않는다. */
export async function inactiveApps(): Promise<AppSummary[]> {
  const out = await api(path, { cache: 'no-store' });
  return Array.isArray(out?.apps) ? out.apps.filter((a: AppSummary) => a && a.id && a.title &&
    (a.kind === 'screen' || a.kind === 'installed') &&
    (a.status === 'disabled' || a.status === 'failed' || a.status === 'stopped' || a.status === 'uninstalled')) : [];
}

export const appState = (a: AppSummary): string => a.status ? states[a.status] : '확인하지 못함';

/** 속성 주소로 임의의 외부 페이지나 앱 실행 주소를 열지 않는다. 설정 화면에서 접근 권한을 다시 검사한다. */
function settingsRoute(href?: string | null): string | null {
  return href && /^#\/(?:system(?:\/[\w-]+)?|s\/[\w%.-]+|agents(?:\/[\w%.-]+|\?tab=defaults)?|automation|previews|connect|builder|passwords|context(?:\/(?:deliver|sources|distill|recall|records))?|app\/(?:company-brain|projects|terminal|dashboard|learn|browser|builder))$/.test(href) ? href : null;
}

function propertyRow(p: AppProperty, app: AppProperties, navigate: (href: string) => void): HTMLElement {
  const facts: string[] = [];
  const flag = (label: string, v: boolean | null | undefined, yes: string, no: string): void => {
    if (v !== undefined) facts.push(label + ' ' + (v === null ? '미확인' : v ? yes : no));
  };
  flag('앱', p.provided, '제공', '미제공');
  flag('워크스페이스', p.workspace, '허용', '차단');
  flag('내 권한', p.allowed, '허용', '차단');
  if (app.session_id) {
    flag('담당', p.assigned, '배정', '미배정');
    flag('세션', p.selected, '선택', '미선택');
    flag('세션', p.applied, '적용', '미적용');
  }
  if (p.restart_required) facts.push('다시 시작해야 함');
  if (p.source && p.source !== app.id && p.source !== app.title) facts.push(p.source);
  if (p.version) facts.push('버전 ' + p.version);
  if (p.reason) facts.push(p.reason);
  const edit = p.settings !== app.settings && app.enabled !== false && settingsRoute(p.settings);
  const word = /^#\/(?:s|agents)\//.test(p.settings || '') ? '열기' : '설정 열기';
  return row(p.name, facts.length ? { sub: facts.join(' · ') } : null, p.at ? when(p.at) : null,
    edit ? button(word, () => navigate(edit), '', { label: p.name + ' ' + word }) : null);
}

function propertyList(items: AppProperty[], app: AppProperties, navigate: (href: string) => void): HTMLElement | HTMLElement[] {
  const list = el('div', { class: 'st-fbd' }) as HTMLElement;
  const limit = 12;
  const draw = (filter: string): void => {
    const q = filter.trim().toLowerCase();
    const found = q ? items.filter(p => p.name.toLowerCase().includes(q)) : items;
    list.replaceChildren();
    if (!found.length) { list.append(none('일치하는 항목이 없습니다.')); return; }
    let offset = 0;
    const append = (): void => {
      list.append(...found.slice(offset, offset + limit).map(p => propertyRow(p, app, navigate)));
      offset += limit;
      if (offset < found.length) list.append(el('button', { class: 'st-rst', type: 'button', text: '더 보기',
        onclick: (e: Event) => { (e.currentTarget as HTMLElement).remove(); append(); } }));
    };
    append();
  };
  draw('');
  if (items.length <= limit) return list;
  return [row('', { wide: true }, search('이름으로 찾기', draw)), list];
}

function recommendationSection(p: AppProperties, navigate: (href: string) => void, signal: AbortSignal): HTMLElement | null {
  const card = (item: AppProperties) => item.status === 'active' && Array.isArray(item.recommendations)
    ? recommendedAgents(item.id, item.title, item.recommendations, navigate) : null;
  if (p.kind === 'installed') return card(p);
  // 수집·증류는 앱 찾기에서 하나의 화면이다. 추천의 원본과 판은 그중 증류 앱에서 직접 확인한다.
  // 같은 이름의 독립 앱이나 수집·증류 화면을 열 권한만으로는 추천을 표시하지 않는다.
  if (p.id !== 'context' || p.status !== 'active') return null;
  const slot = document.createElement('div');
  const query = new URLSearchParams({ kind: 'installed', id: 'distill' });
  if (p.session_id) query.set('session_id', p.session_id);
  void api(path + '?' + query, { signal, cache: 'no-store' }).then((detail: AppProperties) => {
    if (signal.aborted || detail?.kind !== 'installed' || detail.id !== 'distill' ||
        (detail.origin !== 'builtin' && detail.origin !== 'modified') ||
        (detail.session_id ?? null) !== (p.session_id ?? null)) return;
    const group = card(detail);
    if (group) slot.replaceWith(group);
  }).catch(() => { /* 원본 앱이 없거나 비공개이면 현재 화면의 속성은 그대로 유지한다. */ })
    .finally(() => { if (!signal.aborted && slot.isConnected) {
      if (p.groups.some(g => g.items.length)) slot.remove();
      else slot.replaceWith(none('표시할 항목이 없습니다.'));
    } });
  return slot;
}

/** 이력은 서버의 쪽 단위로 읽는다. 새 쪽을 받아도 지금까지 읽은 항목과 검색어를 유지한다. */
function propertyGroup(p: AppProperties, group: AppProperties['groups'][number], navigate: (href: string) => void, signal: AbortSignal) {
  if (!group.more) return propertyList(group.items, p, navigate);
  const items = [...group.items];
  const list = el('div', { class: 'st-fbd' });
  const next = el('div', {});
  let page = group.page || 1;
  let filter = '';
  const draw = (value = filter) => {
    filter = value.trim().toLowerCase();
    const matches = items.filter(p => p.name.toLowerCase().includes(filter));
    list.replaceChildren(...matches.map(item => propertyRow(item, p, navigate)));
    if (!matches.length) list.append(none('불러온 목록에 일치하는 항목이 없습니다.'));
  };
  const more = button('더 보기', async () => {
    const query = new URLSearchParams({ kind: p.kind, id: p.id, page: String(page + 1) });
    if (p.session_id) query.set('session_id', p.session_id);
    more.disabled = true;
    try {
      const response: AppProperties = await api(path + '?' + query, { signal, cache: 'no-store' });
      if (signal.aborted || !list.isConnected) return;
      const addition = response?.groups?.find(g => g.kind === group.kind);
      if (response?.id !== p.id || response.kind !== p.kind || (response.session_id || null) !== (p.session_id || null)
        || response.version !== p.version || !Array.isArray(addition?.items) || addition.page !== page + 1 ||
        !addition.items.length) throw new Error('목록 변경');
      page++;
      items.push(...addition.items);
      draw();
      next.replaceChildren(...(addition.more ? [more] : []));
    } catch (error) {
      if (!signal.aborted) next.replaceChildren(notice('bad', error?.status === 403 ? '이 목록을 볼 권한이 없습니다.'
        : '다음 목록을 불러오지 못했습니다. 앱 속성을 다시 열어 확인하세요.'), more);
    } finally { more.disabled = false; }
  }, '', { label: group.kind.endsWith('history') ? '변경 이력 더 보기' : (groups.get(group.kind) || '항목') + ' 더 보기' });
  draw();
  next.append(more);
  return [row('', { wide: true }, search('불러온 목록에서 찾기', draw)), list, next];
}

function moduleRow(app: AppProperties, m: AppModule, signal: AbortSignal, reload: () => Promise<void>): HTMLElement {
  const word = m.can === 'enable' ? '켜기' : '끄기';
  const admin = (state.me?.scopes || []).includes('admin');
  return row(m.title, m.needs && admin ? { sub: m.needs } : null, status(m.enabled ? '켜짐' : '꺼짐', m.enabled ? 'ok' : ''), m.can ? button(word, async (b) => {
    const current = () => b.isConnected && !signal.aborted;
    if (await changeModule(rendererOwner(app.id, ''), m, current) && current()) await reload();
  }, '', { label: m.title + ' ' + word }) : !m.enabled && !admin ? tag('관리자만 켤 수 있음') : null);
}

function render(p: AppProperties, navigate: (href: string) => void, signal: AbortSignal, choose: SelectSession, label: string, reload: () => Promise<void>, close: () => void): HTMLElement {
  const settings = p.enabled !== false && settingsRoute(p.settings), home = !settings && p.enabled !== false && settingsRoute(p.home);
  const scope = p.origin === 'builtin' && p.kind === 'installed' ? scopedTrash(p.id) : null;
  const trash = p.kind === 'screen' ? trashEntry(p.id) : scope ? { href: scope.href, name: p.title + ' 휴지통' } : null;
  const recommendations = recommendationSection(p, navigate, signal);
  const manage = p.kind === 'installed' && p.can_toggle === true && typeof p.enabled === 'boolean';
  const action = manage ? button(p.enabled ? '끄기' : '켜기', async (b) => {
    const current = () => b.isConnected && !signal.aborted;
    if (await changeAppEnabled({ ...p, builtin: p.origin === 'builtin' }, !p.enabled, current) && current()) await reload();
  }, '', { label: p.enabled ? '앱 끄기' : '앱 켜기' }) : null;
  const sections = p.groups.filter(g => g.items.length).map(g =>
    fold(groups.get(g.kind) || g.kind, (g.total ?? g.items.length).toLocaleString('ko-KR') + '개', () => propertyGroup(p, g, navigate, signal)));
  return el('div', {},
    group(p.title, { right: settings ? button('설정 열기', () => navigate(settings)) : home ? button('앱 열기', () => navigate(home)) : null },
      row('설치 상태', null, status(appState(p), p.status === 'failed' ? 'bad' : p.status === 'active' ? 'ok' : ''), action),
      row('실행 상태', null, value(p.has_server === false ? '별도 서버 없음' : p.running == null ? '확인하지 못함' : p.running ? '실행 중' : '실행 중지')),
      p.provider ? row('제공자', null, value(p.provider)) : null,
      p.origin ? row('출처', null, value(origins[p.origin])) : null,
      row('버전', null, value(p.version || '확인하지 못함')),
      ...sessionChoice(p.session_id, label, choose, signal),
      ...(p.session_id ? [row('이 세션의 앱과 도구', null, button('열기', () => openSessionAssets(p.session_id!)))] : []),
      p.checked_at ? row('마지막 확인', null, when(p.checked_at), manage ? button('새로고침', reload) : null) : null,
      trash ? row(trash.name, null, button('열기', () => navigate(trash.href), '', { label: trash.name + ' 열기' })) : null,
      p.can_remove === true ? row('앱 지우기', null, button('지우기', async (b) => {
        if (await removeApp(p, () => b.isConnected && !signal.aborted)) close();
      }, 'danger', { label: '앱 지우기' })) : null),
    p.error ? notice('bad', p.error) : null,
    group('기능', null, (p.modules || []).map(m => moduleRow(p, m, signal, reload))),
    recommendations, sections.length ? sections : recommendations ? null : none('표시할 항목이 없습니다.'));
}

export function openAppProperties(ref: AppRef, sessionId?: string | null, beforeNavigate?: () => void): void {
  if (sessionId === undefined && location.hash.startsWith('#/s/')) sessionId = routeKey(location.hash).slice(2);
  const query = new URLSearchParams({ kind: ref.kind, id: ref.id });
  if (sessionId) query.set('session_id', sessionId);
  const controller = new AbortController();
  const win = dialog({ title: '앱 속성', kind: 'side', closed: () => controller.abort() });
  let label = '';
  const choose: SelectSession = (id, name) => {
    label = name;
    sessionId = id || null;
    if (id) query.set('session_id', id); else query.delete('session_id');
    void load();
  };
  const go = (href: string): void => { win.close(); beforeNavigate?.(); location.hash = href; };
  const load = async (): Promise<void> => {
    // 다시 시도 단추를 지우기 전에 초점을 속성 창으로 돌린다.
    if (win.body.contains(document.activeElement)) {
      win.body.closest<HTMLElement>('[role="dialog"]')?.focus({ preventScroll: true });
    }
    win.body.replaceChildren(loading('앱 속성을 불러오는 중'));
    try {
      const p: AppProperties = await api(path + '?' + query, { signal: controller.signal, cache: 'no-store' });
      if (controller.signal.aborted) return;
      if (!p || p.id !== ref.id || p.kind !== ref.kind || !Array.isArray(p.groups) ||
        (p.session_id || null) !== (sessionId || null)) throw new Error('앱 식별자 불일치');
      win.body.replaceChildren(render(p, go, controller.signal, choose, label, load, () => win.close()));
    } catch (error) {
      if (controller.signal.aborted) return;
      const code = error?.status;
      const message = code === 403 ? '앱 속성을 볼 권한이 없습니다.'
        : code === 404 ? '앱을 찾을 수 없습니다.'
        : code === 401 ? '로그인이 만료됐습니다. 다시 로그인하세요.'
        : '앱 속성을 불러오지 못했습니다. 다시 시도하세요.';
      win.body.replaceChildren(notice('bad', message));
      if (sessionId) win.body.append(button('세션 선택 해제', () => choose('', '')));
      if (![401, 403, 404].includes(code)) win.body.append(button('다시 시도', load));
    }
  };
  void load();
}

/** 앱 창 머리줄의 [앱 속성]. 구판 서버는 기본 앱을 화면 이름으로만 안다. */
export function appPropertiesButton(id: string, title: string, screen = id): HTMLElement {
  return el('button', { class: 'btn-text v2-app-props', type: 'button', title: '앱 속성', 'aria-label': title + ' 앱 속성',
    onclick: () => openAppProperties(Array.isArray(state.me?.product_apps) ? { kind: 'installed', id } : { kind: 'screen', id: screen }) }, icon('info'));
}

export function appPropertiesRow(key: string, sessionId?: string | null, beforeNavigate?: () => void): CtxRow {
  const product = rendererOwner(key, '');
  const builtin = Array.isArray(state.me?.product_apps) && state.me.product_apps.some(item => item.id === product);
  const ref: AppRef = isInstalledRecentKey(key)
    ? { kind: 'installed', id: key.slice(INSTALLED_RECENT_PREFIX.length) }
    : builtin ? { kind: 'installed', id: product } : { kind: 'screen', id: key };
  return { label: '앱 속성', icon: 'info', run: () => openAppProperties(ref, sessionId, beforeNavigate) };
}
