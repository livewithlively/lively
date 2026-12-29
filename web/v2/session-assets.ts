// 선택은 현재 입력칸에만 남긴다. 직접 비운 []와 상속받는 필드 생략을 구분한다.
import { api, el } from '../core.js';
import { dialog, fold, group, loading, none, notice, row, search, value } from '../settings-ui.js';
import { sessionTools } from './session-tools.js';

const labels = { apps: '앱', skills: '스킬', hooks: '훅', subagents: '하위 에이전트', commands: '명령', tools: '라이블리 도구' };
type Field = keyof typeof labels;
type Kind = 'skill' | 'hook' | 'subagent' | 'command';
const fields: Record<Kind,Field> = { skill: 'skills', hook: 'hooks', command: 'commands', subagent: 'subagents' };
export type SessionAssets = Partial<Record<Field, string[]>>;
export type AssetChoice = { harness: string; agent: string; values: SessionAssets; toolApps?: Record<string, string> };
type Asset = { id: string; kind: Kind; label: string; source: string; version?: string; required: boolean; supported: boolean; pairedHook?: string };
type Catalog = { harness: string; assets: Asset[]; apps: { id: string; title: string; version?: string }[] };
const fromApp = (a: Asset): string | null => a.source?.startsWith('app:') ? a.source.slice(4) : null;
const sourceLabel = (source: string, name?: string): string =>
  source === 'workspace' ? '웍스' : source?.startsWith('agent:') ? '담당 에이전트' : name ?? '';
const versionLabel = (s?: string): string => s ? '버전 ' + String(s).split(':', 1)[0] : '';
const keys = Object.keys(labels) as Field[];

export function sessionAssetEditor(harness: string, agent: string, previous: AssetChoice | undefined, commit: (choice?: AssetChoice) => void) {
  const same = previous?.harness === harness && previous.agent === agent;
  const explicit = new Set(same ? Object.keys(previous.values) as Field[] : []);
  const selected = new Map(keys.map(k => [k, new Set(same ? previous.values[k] : [])]));
  const custom = (field: Field) => selected.get(field)!;
  const controller = new AbortController();
  const message = el('div', { role: 'status', class: 'v2-def-hint' }) as HTMLElement;
  const list = el('div', { class: 'v2-session-asset-list' }) as HTMLElement;
  const label = el('span', {}) as HTMLElement;
  const reset = el('button', { class: 'btn btn-ghost', type: 'button' }, '이번 대화의 앱과 도구를 기본값으로 변경') as HTMLButtonElement;
  const stale = !!previous && !same;
  // 직전에 고른 앱이 숨겨졌거나 목록을 읽을 권한이 사라져도 사용자는 이전 선택을 거둘 수 있다.
  reset.hidden = !previous;
  const view = el('details', { class: 'v2-session-assets' }, el('summary', { 'data-session-assets': '1' },
    '이번 대화의 앱과 도구', label), message, reset, list) as HTMLDetailsElement;
  let catalog: Catalog | undefined, fetching = false, touched = false;
  // 출처는 설정 창을 다시 열 때 연결 여부를 확인하는 데만 쓴다. 요청에는 도구 이름만 보낸다.
  const owners = new Map(Object.entries(same ? previous.toolApps ?? {} : {}));
  let tools: ReturnType<typeof sessionTools> | undefined;
  const mark = (): void => { label.textContent = previous && !same && !touched ? '다시 선택' : explicit.size ? '직접 선택' : '기본값'; };
  mark();
  reset.onclick = () => {
    touched = true;
    explicit.clear();
    for (const k of keys) custom(k).clear();
    tools?.cancel();
    tools = undefined;
    owners.clear();
    reset.hidden = true;
    mark();
    if (catalog) draw();
  };

  const offered = (a: Asset): boolean => {
    const owner = fromApp(a);
    return !owner || (explicit.has('apps') && custom('apps').has(owner));
  };
  const optionKey = (field: Field, a: { id: string; source: string }): string => {
    const repeated = field !== 'apps' && catalog!.assets.some(x => fields[x.kind] === field && x.id === a.id && a.source !== x.source);
    return repeated ? a.source + '/' + a.id : a.id;
  };
  const needsHook = (a: Asset) => offered(a) && !!a.pairedHook &&
    (a.required || (explicit.has(fields[a.kind]) && custom(fields[a.kind]).has(optionKey(fields[a.kind], a))));
  const paired = (hook: {id: string; source: string}): boolean =>
    hook.source === 'workspace' && !!catalog?.assets.some(a => a.pairedHook === hook.id && needsHook(a));
  const candidates = (k: Field) => k === 'apps' ? catalog!.apps.map(a => ({
    id: a.id, label: a.title, supported: true, required: false, version: a.version, source: '',
  })) : catalog!.assets.filter(a => fields[a.kind] === k && offered(a));
  const unsupported = () => catalog?.assets.some(a => offered(a) && a.required && !a.supported);
  const missingHook = () => catalog?.assets.some(a => needsHook(a) && !catalog?.assets.some(h =>
    h.kind === 'hook' && h.source === 'workspace' && h.id === a.pairedHook && h.supported));
  function draw(): void {
    if (!catalog) return;
    const current = document.activeElement;
    const restore = list.contains(current) ? current?.getAttribute('aria-label') : '';
    list.replaceChildren();
    mark();
    for (const k of keys) {
      const pick = explicit.has(k);
      const mode = el('select', { class: 'term-input v2-def-sel', 'aria-label': '이번 대화의 ' + labels[k] },
        el('option', { value: 'default' }, '기본값'), el('option', { value: 'pick' }, '직접 선택')) as HTMLSelectElement;
      mode.value = pick ? 'pick' : 'default';
      mode.onchange = () => { touched = true; if (mode.value === 'pick') explicit.add(k); else explicit.delete(k); draw(); };
      list.append(el('label', { class: 'v2-session-asset-mode' }, labels[k], mode));
      if (!pick) continue;
      if (k === 'tools') {
        tools ??= sessionTools(custom(k), owners, app => !explicit.has('apps') ||
          (custom('apps').has(app) && !!catalog?.apps.some(a => a.id === app)),
          controller.signal, () => { touched = true; message.textContent = ''; });
        tools.draw();
        list.append(tools.view);
        continue;
      }
      const visible = candidates(k);
      if (!visible.length) list.append(el('div', { class: 'v2-def-hint' }, '고를 수 있는 항목이 없습니다.'));
      for (const a of visible) {
        const key = optionKey(k, a);
        const tied = k === 'hooks' && paired(a);
        const fixed = a.required || tied;
        const check = el('input', { type: 'checkbox', 'aria-label': labels[k] + ' · ' + a.label }) as HTMLInputElement;
        check.checked = fixed || custom(k).has(key);
        check.disabled = fixed || !a.supported;
        check.onchange = () => {
          touched = true;
          if (check.checked) custom(k).add(key); else custom(k).delete(key);
          if (k !== 'hooks') draw();
        };
        const origin = sourceLabel(a.source, catalog.apps.find(x => 'app:' + x.id === a.source)?.title);
        const meta = [!a.supported ? '지원 안 함' : a.required ? '필수' : tied ? '선택한 항목에 필요' : '', origin,
          versionLabel(a.version)].filter(Boolean).join(' · ');
        list.append(el('label', { class: 'v2-session-asset-item' }, check, el('span', {}, a.label,
          meta ? el('small', {}, meta) : null)));
      }
    }
    message.textContent = unsupported() ? '이 AI는 필수 항목을 지원하지 않습니다. 다른 AI를 선택하세요.'
      : missingHook() ? '선택한 스킬에 필요한 훅을 지원하지 않습니다. 스킬을 해제하거나 다른 AI를 선택하세요.'
      : stale && !touched ? 'AI 또는 담당이 바뀌었습니다. 앱과 도구를 다시 선택하세요.' : '';
    if (restore) [...list.querySelectorAll<HTMLElement>('[aria-label]')].find(x => x.getAttribute('aria-label') === restore)?.focus({ preventScroll: true });
  }
  async function load(): Promise<void> {
    if (!view.open || fetching || catalog) return;
    const query = new URLSearchParams({ harness });
    if (agent) query.set('agent_key', agent);
    fetching = true;
    message.textContent = '앱과 도구를 불러오는 중입니다.';
    try {
      const data: Catalog = await api('/api/ui/terminal/session-assets?' + query, { cache: 'no-store', signal: controller.signal });
      if (controller.signal.aborted) return;
      if (data?.harness !== harness || !Array.isArray(data.apps) || !Array.isArray(data.assets)) throw new Error();
      catalog = data;
      draw();
    } catch (e) {
      if (!controller.signal.aborted) message.textContent = e?.status === 403 ? '이 담당의 앱과 도구를 볼 권한이 없습니다.'
        : '앱과 도구를 불러오지 못했습니다. 접었다가 다시 열어 주세요.';
    } finally { fetching = false; }
  }
  view.ontoggle = () => { void load(); };
  return {
    view, dispose: () => controller.abort(),
    save(mode: string): boolean {
      if (fetching || unsupported() || missingHook()) { view.open = true; return false; }
      if (stale && !touched) { view.open = true; return false; }
      if (mode === 'incognito' && explicit.size) {
        message.textContent = '인코그니토에서는 앱과 도구를 선택할 수 없습니다. 기본값으로 변경하세요.';
        view.open = true;
        return false;
      }
      if (explicit.has('tools') && tools?.invalid()) {
        message.textContent = '동의하거나 연결하지 않은 앱의 도구가 있습니다. 앱을 확인하거나 해당 도구를 해제하세요.';
        view.open = true;
        return false;
      }
      if (!touched) return true;
      if (!catalog && explicit.size) { view.open = true; return false; }
      const values: SessionAssets = {};
      for (const k of explicit) {
        if (k === 'tools') { values.tools = [...custom(k)]; continue; }
        // 직접 고른 목록은 서버에서 상한으로 쓴다. 필수 항목과 함께 실행해야 하는 훅도 넣는다.
        values[k] = candidates(k).filter(a => a.supported && (a.required || custom(k).has(optionKey(k, a)) ||
          (k === 'hooks' && paired(a)))).map(a => optionKey(k, a));
      }
      const linked = [...owners].filter(([name]) => values.tools?.includes(name));
      commit(explicit.size ? { harness, agent, values, ...(linked.length ? { toolApps: Object.fromEntries(linked) } : {}) } : undefined);
      return true;
    },
  };
}

type Applied = {
  sessionId: string; harness: string; restartRequired: boolean; ended: boolean; appsRestricted?: boolean;
  tools?: string[];
  apps: { id: string; state: 'connected' | 'revoked' | 'disabled' | 'hidden' | 'detached'; tools: string[]; version?: string }[];
  active: Asset[]; excluded: (Asset & { reason: string })[];
};
const appStatus = { connected: '연결됨', revoked: '동의 철회', disabled: '앱 꺼짐', hidden: '', detached: '연결 해제' };
const reasons = new Map([['changed','버전 변경'], ['disconnected','연결 해제'], ['unsupported','지원 안 함'],
  ['not_selected','선택 안 함'], ['unapproved','승인 전'], ['paired_hook','연결된 훅 없음']]);

function selectedTools(names: string[]): HTMLElement {
  if (!names.length) return none('선택한 도구가 없습니다.');
  const list = document.createElement('div');
  function draw(query: string) {
    list.replaceChildren();
    const q = query.trim().toLowerCase();
    const filtered = q ? names.filter(x => x.toLowerCase().includes(q)) : names;
    if (!filtered.length) { list.append(none('일치하는 도구가 없습니다.')); return; }
    let offset = 0;
    function more() {
      list.append(...filtered.slice(offset, offset + 12).map(name => row(name, null)));
      offset += 12;
      if (offset < filtered.length) list.append(el('button', { class: 'st-rst', type: 'button', text: '더 보기',
        onclick: (e: Event) => { (e.currentTarget as HTMLElement).remove(); more(); } }));
    }
    more();
  }
  draw('');
  return el('div', {}, row('앱 연결·동의·권한', null, value('사용할 때 확인')),
    names.length > 12 ? row('', { wide: true }, search('도구 이름으로 찾기', draw)) : null, list);
}

/** 대화를 보는 사람에게 서버가 돌려준 항목만 표시한다. 앱의 탭과 AI 도구 범위는 다를 수 있다. */
export async function openSessionAssets(session: string): Promise<void> {
  const controller = new AbortController();
  const win = dialog({ title: '대화의 앱과 도구', kind: 'side', closed: () => controller.abort() });
  win.body.replaceChildren(loading());
  try {
    const data = await api('/api/ui/terminal/sessions/' + encodeURIComponent(session) + '/apps',
      { signal: controller.signal, cache: 'no-store' });
    if (controller.signal.aborted) return;
    const info: Applied | undefined = data?.session_assets;
    if (!info || info.sessionId !== session) { win.body.replaceChildren(none('이 대화의 설정을 확인할 수 없습니다.')); return; }
    const names = new Map<string,string>((data.apps ?? []).map((a: { app_id: string; title: string }) => [a.app_id, a.title]));
    const apps = info.apps.filter(a => a.state !== 'hidden');
    const lines = (asset: Asset, reason?: string) => row(asset.label || asset.id,
      { sub: [labels[fields[asset.kind]], sourceLabel(asset.source, names.get(fromApp(asset) ?? '')),
        versionLabel(asset.version), reason].filter(Boolean).join(' · ') });
    const tools = info.tools;
    const sections = [
      group('적용 상태', null, row('AI', null, value(info.harness)), row('실행 상태', null, value(info.ended ? '종료됨' : info.restartRequired ? '다시 시작해야 함' : '실행 중')),
        info.appsRestricted === undefined ? null : row('앱 범위', null, value(info.appsRestricted ? '직접 선택' : '기본값'))),
      group('앱', null, ...apps.map(a => row(names.get(a.id) ?? a.id, { sub: [appStatus[a.state],
        a.version && '버전 ' + a.version, ...a.tools].filter(Boolean).join(' · ') })),
        ...[...names.entries()].filter(([key]) => info.appsRestricted && !info.apps.some(a => a.id === key))
          .map(([,name]) => row(name, null, value('화면만 연결됨')))),
      info.active.length ? fold('적용 항목', info.active.length + '개', () => info.active.map(a => lines(a))) : null,
      info.excluded.length ? fold('제외 사유', info.excluded.length + '개', () => info.excluded.map(a => lines(a, reasons.get(a.reason) ?? '적용되지 않음'))) : null,
      Array.isArray(tools) ? fold('선택한 라이블리 도구', tools.length + '개', () => selectedTools(tools)) : null,
    ];
    win.body.replaceChildren(...sections.filter((s): s is HTMLElement => !!s));
  } catch {
    if (!controller.signal.aborted) win.body.replaceChildren(notice('bad', '이 대화의 앱과 도구를 확인할 수 없습니다.'));
  }
}
