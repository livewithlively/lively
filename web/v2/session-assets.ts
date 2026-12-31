// 선택은 현재 입력칸에만 남긴다. 직접 비운 []와 상속받는 필드 생략을 구분한다.
import { api, el } from '../core.js';
import { button, dialog, draft, fold, group, loading, mayLeave, none, notice, row, search, value } from '../settings-ui.js';
import { openRunPreview, type RunSimulation } from '../run-preview.js';
import { instructionFields, type SessionOptions, type SessionSettings } from './session-instructions.js';
import { sessionTools } from './session-tools.js';

export const restartGuide = '작업이 끝나면 이 대화에서 [보관]을 누른 뒤 에이전트의 [지난 세션]에서 [이어서 열기]를 누르세요.';
/** 바꾼 설정으로 대화를 다시 여는 함수. 대화 목록을 아는 셸이 등록하며, 그 대화를 연 사람에게만 돌려준다. */
type Reopen = (session: string) => (() => Promise<void>) | undefined;
let reopenOf: Reopen = () => undefined;
export const setSessionReopen = (find: Reopen): void => { reopenOf = find; };
const labels = { apps: '앱', skills: '스킬', hooks: '훅', subagents: '하위 에이전트', commands: '명령', tools: '라이블리 도구' };
type Field = keyof typeof labels;
type Kind = 'skill' | 'hook' | 'subagent' | 'command';
const fields: Record<Kind,Field> = { skill: 'skills', hook: 'hooks', command: 'commands', subagent: 'subagents' };
export type SessionAssets = Partial<Record<Field | 'apps_off', string[]>>;
export type AssetChoice = { harness: string; agent: string; values: SessionAssets; toolApps?: Record<string, string> };
type Asset = { id: string; kind: Kind; label: string; source: string; version?: string; required: boolean; supported: boolean; pairedHook?: string; provider?: string; provider_title?: string };
interface AssetSupport { assets_editable?: boolean; assets_reason?: string }
const assetsReason = (status?: AssetSupport): string => status?.assets_reason ||
  '이 AI 프로그램은 대화별 앱과 도구 선택을 지원하지 않습니다. 답변 방식과 메모는 바꿀 수 있습니다.';
type Catalog = AssetSupport & { harness: string; assets: Asset[]; apps: { id: string; title: string; version?: string }[];
  product_apps?: { id: string; title: string }[] };
const fromApp = (a: Asset): string | null => a.source?.startsWith('app:') ? a.source.slice(4) : null;
const sourceLabel = ({ source, provider_title }: Asset, name?: string): string =>
  provider_title ?? (source === 'workspace' ? '웍스' : source?.startsWith('agent:') ? '담당 에이전트' : name ?? '');
const versionLabel = (s?: string): string => s ? '버전 ' + String(s).split(':', 1)[0] : '';
const keys = Object.keys(labels) as Field[];
const saved = [...keys, 'apps_off'] as const;

export function sessionAssetEditor(harness: string, agent: string, previous: AssetChoice | undefined,
  commit: (choice?: AssetChoice) => void, session?: AssetSupport) {
  const same = previous?.harness === harness && previous.agent === agent;
  const explicit = new Set(same ? keys.filter(k => previous.values[k]) : []);
  // 기본 앱은 고르지 않아도 쓴다. 이 대화에서 끈 것만 따로 기억한다.
  const off = new Set(same ? previous.values.apps_off : []);
  let showOff = off.size > 0;
  const selected = new Map(keys.map(k => [k, new Set(same ? previous.values[k] : [])]));
  const custom = (field: Field) => selected.get(field)!;
  const controller = new AbortController();
  const message = el('div', { role: 'status', class: 'v2-def-hint' }) as HTMLElement;
  const list = el('div', { class: 'v2-session-asset-list' }) as HTMLElement;
  const label = el('span', {}) as HTMLElement;
  const reset = el('button', { class: 'btn btn-ghost', type: 'button' }, '이번 대화의 앱과 도구를 기본값으로 변경') as HTMLButtonElement;
  const stale = !!previous && !same;
  // 직전에 고른 앱이 숨겨졌거나 목록을 읽을 권한이 사라져도 사용자는 이전 선택을 거둘 수 있다.
  reset.dataset.assetReset = '';
  reset.hidden = !previous;
  const view = el('details', { class: 'v2-session-assets' }, el('summary', { 'data-session-assets': '1' },
    '이번 대화의 앱과 도구', label), message, reset, list) as HTMLDetailsElement;
  let catalog: Catalog | undefined, fetching = false, touched = false;
  // 출처는 설정 창을 다시 열 때 연결 여부를 확인하는 데만 쓴다. 요청에는 도구 이름만 보낸다.
  const owners = new Map(Object.entries(same ? previous.toolApps ?? {} : {}));
  let tools: ReturnType<typeof sessionTools> | undefined;
  const mark = (): void => { reset.hidden = !(explicit.size || off.size || stale && !touched); label.textContent = previous && !same && !touched ? '다시 선택' : explicit.size || off.size ? '직접 선택' : '기본값'; };
  mark();
  reset.onclick = () => {
    touched = true;
    explicit.clear();
    off.clear();
    showOff = false;
    for (const k of keys) custom(k).clear();
    tools?.cancel();
    tools = undefined;
    owners.clear();
    reset.hidden = true;
    mark();
    if (catalog) draw();
  };
  // 실행 도구가 대화마다 훅·파일을 따로 적용하지 못하면 선택을 받지 않는다.
  // 이전에 고른 권한 제한은 사용자가 직접 거둘 때까지 보존한다.
  let blocked = session?.assets_editable === false || !['claude', 'codex'].includes(harness);
  const explain = (support?: AssetSupport) => {
    blocked = true;
    view.ontoggle = null;
    const summary = view.querySelector('summary')!;
    summary.removeAttribute('data-session-assets');
    summary.textContent = '이번 대화의 앱과 도구';
    message.textContent = assetsReason(support);
    reset.hidden = !previous || !!session;
    view.open = true;
  };

  const offered = (a: Asset): boolean => {
    if (a.provider && off.has(a.provider) && !a.required) return false;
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
  const basic = (id: string): boolean => !!catalog?.product_apps?.some(p => p.id === id);
  const candidates = (k: Field) => k === 'apps' ? catalog!.apps.filter(a => !basic(a.id)).map(a => ({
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
      mode.onchange = () => {
        touched = true;
        if (mode.value === 'pick') explicit.add(k); else explicit.delete(k);
        if (k === 'apps' && mode.value !== 'pick') { off.clear(); showOff = false; }
        draw();
      };
      list.append(el('label', { class: 'v2-session-asset-mode' }, labels[k], mode));
      const products = k === 'apps' && (pick || showOff) ? catalog.product_apps ?? [] : [];
      for (const a of products) {
        const check = el('input', { type: 'checkbox', 'aria-label': labels.apps + ' · ' + a.title }) as HTMLInputElement;
        check.checked = !off.has(a.id);
        check.onchange = () => {
          touched = showOff = true;
          if (check.checked) off.delete(a.id); else off.add(a.id);
          draw();
        };
        list.append(el('label', { class: 'v2-session-asset-item' }, check, el('span', {}, a.title, el('small', {}, '기본 앱'))));
      }
      if (!pick) continue;
      if (k === 'tools') {
        tools ??= sessionTools(custom(k), owners, app => !explicit.has('apps') ||
          (custom('apps').has(app) && !!catalog?.apps.some(a => a.id === app)), app => off.has(app),
          controller.signal, () => { touched = true; message.textContent = ''; });
        tools.draw();
        list.append(tools.view);
        continue;
      }
      const visible = candidates(k);
      if (!visible.length && !products.length) list.append(el('div', { class: 'v2-def-hint' }, '고를 수 있는 항목이 없습니다.'));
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
        const origin = sourceLabel(a as Asset, catalog.apps.find(x => 'app:' + x.id === a.source)?.title);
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
      if (data?.harness === harness && data.assets_editable === false) { explain(data); return; }
      if (data?.harness !== harness || !Array.isArray(data.apps) || !Array.isArray(data.assets)) throw new Error();
      catalog = data;
      draw();
    } catch (e) {
      if (!controller.signal.aborted) message.textContent = e?.status === 403 ? '이 담당의 앱과 도구를 볼 권한이 없습니다.'
        : '앱과 도구를 불러오지 못했습니다. 접었다가 다시 열어 주세요.';
    } finally { fetching = false; }
  }
  if (blocked) explain(session);
  else view.ontoggle = () => { void load(); };
  return {
    view, dispose: () => controller.abort(),
    save(mode: string, apply = commit): boolean {
      if (blocked) {
        if (session || !previous) return true;
        if (!touched) {
          view.open = true;
          message.textContent = '이 AI 프로그램은 전에 고른 앱과 도구를 적용할 수 없습니다. 이전 선택을 거두거나 AI를 다시 고르세요.';
          return false;
        }
        apply(undefined);
        return true;
      }
      if (fetching || unsupported() || missingHook()) { view.open = true; return false; }
      if (stale && !touched) { view.open = true; return false; }
      if (mode === 'incognito' && (explicit.size || off.size)) {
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
      if (!catalog && (explicit.size || off.size)) { view.open = true; return false; }
      const values: SessionAssets = {};
      for (const k of explicit) {
        if (k === 'tools') { values.tools = [...custom(k)]; continue; }
        // 직접 고른 목록은 서버에서 상한으로 쓴다. 필수 항목과 함께 실행해야 하는 훅도 넣는다.
        values[k] = candidates(k).filter(a => a.supported && (a.required || custom(k).has(optionKey(k, a)) ||
          (k === 'hooks' && paired(a)))).map(a => optionKey(k, a));
        // 이 대화에 화면을 연결해 둔 기본 앱은 끄지 않는 한 연결을 유지한다.
        if (k === 'apps') values.apps!.push(...[...custom(k)].filter(id => basic(id) && !off.has(id)));
      }
      if (off.size) values.apps_off = [...off];
      const linked = [...owners].filter(([name]) => values.tools?.includes(name));
      apply(explicit.size || off.size ? { harness, agent, values, ...(linked.length ? { toolApps: Object.fromEntries(linked) } : {}) } : undefined);
      return true;
    },
  };
}

export function sessionLaunchEditor(harness: string, agent: string, previous: AssetChoice | undefined, options: SessionOptions,
  getPrompt: (() => string) | undefined, apply: (assets: AssetChoice | undefined, settings: SessionOptions) => void,
  model?: { model?: string; effort?: string }) {
  const assets = sessionAssetEditor(harness, agent, previous, () => {});
  const instructions = instructionFields(options, !!getPrompt);
  const message: HTMLElement = el('div', { class: 'v2-def-hint', role: 'alert' });
  const notes = el('details', { class: 'v2-session-assets' }, el('summary', { text: '이번 대화의 답변 방식과 메모' }), instructions.view);
  const read = (mode: string, preview: boolean): boolean => {
    const settings = instructions.values();
    message.textContent = '';
    let choice = previous;
    if (mode === 'incognito' && (settings.session_settings || settings.request_settings)) {
      message.textContent = '인코그니토에서는 답변 방식과 메모를 설정할 수 없습니다.';
      return false;
    }
    if (!assets.save(mode, value => { choice = value; })) return false;
    if (preview) {
      const prompt = getPrompt?.().trim() || '';
      if (settings.request_settings && !prompt) {
        message.textContent = '이번 요청의 답변 방식을 확인하려면 첫 지시를 입력하세요.';
        return false;
      }
      openRunPreview('conversation', {
        harness, ...(agent ? { agent_key: agent } : {}), ...(choice ? { session_assets: choice.values } : {}),
        ...(model?.model ? { model: model.model } : {}), ...(model?.effort ? { effort: model.effort } : {}),
        ...(mode === 'readonly' ? { read_only: true } : {}),
        ...settings, ...(prompt ? { prompt } : {}),
      });
    } else apply(choice, settings);
    return true;
  };
  return { view: el('div', {}, assets.view, notes, message), dispose: assets.dispose, instructions: instructions.values,
    save: (mode: string) => read(mode, false), preview: (mode: string) => read(mode, true) };
}

type Applied = {
  sessionId: string; harness: string; restartRequired: boolean; ended: boolean; appsRestricted?: boolean;
  tools?: string[];
  apps: { id: string; state: 'connected' | 'revoked' | 'disabled' | 'hidden' | 'detached'; tools: string[]; version?: string }[];
  apps_off?: { id: string; title: string }[];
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

interface EditableSession extends AssetSupport {
  revision: string;
  session_assets: SessionAssets;
  session_settings: SessionSettings;
  restart_required: boolean;
  editable: boolean;
}

async function readSession(session: string, signal: AbortSignal): Promise<EditableSession | null> {
  try {
    const data = await api('/api/ui/run-settings?' + new URLSearchParams({ session_id: session }), { signal, cache: 'no-store' });
    const entry = data?.session;
    if (entry?.editable !== true || typeof entry.revision !== 'string' || !entry.revision ||
        !entry.session_assets || !entry.session_settings || saved.some(k =>
          entry.session_assets[k] != null && !Array.isArray(entry.session_assets[k]))) return null;
    return entry;
  } catch (error) {
    if (signal.aborted || [401, 403, 404].includes(error?.status)) return null;
    throw error;
  }
}

function editSession(win: ReturnType<typeof dialog>, session: string, harness: string, entry: EditableSession,
  signal: AbortSignal, refresh: () => void): void {
  const host = el('div', {});
  const error = el('div', { role: 'alert' });
  win.body.replaceChildren(host);
  const draw = async () => {
    host.replaceChildren(loading('세션 담당을 확인하는 중'));
    let agent = '';
    try {
      const owner = await api('/api/ui/session-agent?' + new URLSearchParams({ session }), { signal, cache: 'no-store' });
      if (signal.aborted || !host.isConnected) return;
      if (owner?.session !== session || owner.usable === false || (!owner.default && !owner?.agent?.key)) throw new Error();
      agent = owner.default ? '' : owner.agent.key;
    } catch {
      if (!signal.aborted) host.replaceChildren(notice('bad', '이 대화의 담당을 확인하지 못했습니다.'), button('다시 시도', draw));
      return;
    }
    const initial = entry.session_settings;
    const original = entry.session_assets;
    const prior = Object.keys(original).length ? { agent, harness, values: original } : undefined;
    const assets = sessionAssetEditor(harness, agent, prior, () => {}, entry);
    signal.addEventListener('abort', assets.dispose, { once: true });
    const stop = () => { assets.dispose(); signal.removeEventListener('abort', assets.dispose); };
    const changes = (): RunSimulation | null => {
      let selected = original;
      if (!assets.save('normal', next => { selected = next?.values || {}; })) return null;
      const session_assets = Object.fromEntries(saved.filter(k => JSON.stringify(selected[k]) !== JSON.stringify(original[k]))
        .map(k => [k, selected[k] ?? null]));
      const session_settings = Object.fromEntries((['response', 'notes'] as const)
        .filter(k => edit.cur[k] !== (initial[k] || '')).map(k => [k, edit.cur[k].trim()]));
      return {
        session_id: session,
        ...(Object.keys(session_assets).length ? { session_assets } : {}),
        ...(Object.keys(session_settings).length ? { session_settings } : {}),
      };
    };
    const leave = () => mayLeave(win.root, () => { stop(); refresh(); });
    const edit = draft(host, { response: initial.response || '', notes: initial.notes || '', assets: false }, {
      async save() {
        const patch = changes();
        if (!patch) return false;
        if (!patch.session_assets && !patch.session_settings) return true;
        host.inert = true;
        try {
          const result = await api('/api/ui/terminal/session-assets', {
            method: 'POST', body: JSON.stringify({ ...patch, revision: entry.revision }),
          });
          if (!result?.revision || typeof result.restart_required !== 'boolean') throw new Error();
          if (result.restart_required) entry.restart_required = true;
          return true;
        } catch (e) {
          if (signal.aborted) return false;
          const code = e?.status;
          error.replaceChildren(notice('bad', code === 409 ? '다른 변경이 먼저 저장됐습니다. 초안을 복사한 뒤 다시 불러오세요.'
            : code === 403 ? '이 세션의 설정을 바꿀 권한이 없습니다.'
            : code === 400 ? '답변 방식과 메모, 앱과 도구 선택을 확인하세요.'
            : '세션 설정을 저장하지 못했습니다. 다시 시도하세요.'),
            ...(code === 409 ? [button('다시 불러오기', leave)] : []));
          return false;
        } finally { host.inert = false; }
      },
      redraw() { stop(); if (!signal.aborted) refresh(); },
    });
    const fields = instructionFields({ session_settings: initial }, false, edit.set);
    assets.view.addEventListener('change', () => edit.set({ assets: true }));
    assets.view.addEventListener('click', e => {
      if ((e.target as HTMLElement).closest('[data-asset-reset]')) edit.set({ assets: true });
    });
    const preview = () => {
      const patch = changes();
      if (patch) openRunPreview('conversation', patch);
    };
    host.replaceChildren(group('세션 설정', { right: button('적용 상태', leave) },
      fields.view, assets.view, row('설정과 적용 근거', null, button('실행 전 확인', preview)))!, error);
  };
  void draw();
}

/** 대화를 보는 사람에게 서버가 돌려준 항목만 표시한다. 앱의 탭과 AI 도구 범위는 다를 수 있다. */
export async function openSessionAssets(session: string): Promise<void> {
  const controller = new AbortController();
  const win = dialog({ title: '대화의 앱과 도구', kind: 'side', closed: () => controller.abort() });
  const reopen = async (again: () => Promise<void>): Promise<void> => {
    win.body.append(el('div', { role: 'status', text: '바꾼 설정으로 대화를 다시 열고 있습니다.' }));
    try { await again(); win.close(); }
    catch (e) {
      if (controller.signal.aborted) return;
      // 보관까지 마쳤는데 여는 데 실패했으면 이 창에서 다시 열 수 없다.
      const closed = await load(true);
      win.body.append(notice('bad', closed ? '대화를 다시 열지 못했습니다. 에이전트의 [지난 세션]에서 [이어서 열기]를 누르세요.'
        : e?.agentHint || (e?.status === 409 ? '보내는 중이거나 진행 중인 요청이 있습니다. 답변을 마친 뒤 다시 여세요.'
          : '대화를 다시 열지 못했습니다. 다시 시도하세요.')));
    }
  };
  /** 이미 끝난 대화면 true. */
  const load = async (pending = false): Promise<boolean> => {
    win.body.replaceChildren(loading());
    try {
      const data = await api('/api/ui/terminal/sessions/' + encodeURIComponent(session) + '/apps',
        { signal: controller.signal, cache: 'no-store' });
      if (controller.signal.aborted) return false;
      const info: Applied | undefined = data?.session_assets;
      if (!info || info.sessionId !== session) { win.body.replaceChildren(none('이 대화의 설정을 확인할 수 없습니다.')); return false; }
      const names = new Map<string,string>((data.apps ?? []).map((a: { app_id: string; title: string }) => [a.app_id, a.title]));
      const apps = info.apps.filter(a => a.state !== 'hidden');
      const lines = (asset: Asset, reason?: string) => row(asset.label || asset.id,
        { sub: [labels[fields[asset.kind]], sourceLabel(asset, names.get(fromApp(asset) ?? '')),
          versionLabel(asset.version), reason].filter(Boolean).join(' · ') });
      const tools = info.tools;
      let failed = false;
      const editable = info.ended ? null : await readSession(session, controller.signal).catch(() => { failed = true; return null; });
      if (controller.signal.aborted) return false;
      const restart = !info.ended && (info.restartRequired || pending || editable?.restart_required);
      const again = restart && editable ? reopenOf(session) : undefined;
      const sections = [
        restart && editable && !again ? notice('warn', restartGuide) : null,
        group('적용 상태', null, row('AI', null, value(info.harness)), row('실행 상태', null,
          value(info.ended ? '종료됨' : restart ? '다시 시작해야 함' : '실행 중'),
          again ? button('다시 열기', () => reopen(again), 'primary') : null),
          editable ? row('세션 설정', null, button('변경', () =>
            editSession(win, session, info.harness, editable, controller.signal, () => { void load(editable.restart_required); }),
            '', { label: '세션 설정 변경' })) : null,
          failed ? row('세션 설정을 불러오지 못했습니다.', null, button('다시 시도', () => load())) : null,
          info.appsRestricted === undefined ? null : row('앱 범위', null, value(info.appsRestricted ? '직접 선택' : '기본값'))),
        group('앱', null, ...apps.map(a => row(names.get(a.id) ?? a.id, { sub: [appStatus[a.state],
          a.version && '버전 ' + a.version, ...a.tools].filter(Boolean).join(' · ') })),
          ...(info.apps_off ?? []).map(a => row(a.title, null, value('이 대화에서 끔'))),
          ...[...names.entries()].filter(([key]) => info.appsRestricted && !info.apps.some(a => a.id === key))
            .map(([,name]) => row(name, null, value('화면만 연결됨')))),
        info.active.length ? fold('준비한 항목', info.active.length + '개', () => info.active.map(a => lines(a))) : null,
        info.excluded.length ? fold('제외 사유', info.excluded.length + '개', () => info.excluded.map(a => lines(a, reasons.get(a.reason) ?? '적용되지 않음'))) : null,
        Array.isArray(tools) ? fold('선택한 라이블리 도구', tools.length + '개', () => selectedTools(tools)) : null,
      ];
      win.body.replaceChildren(...sections.filter((s): s is HTMLElement => !!s));
      return info.ended;
    } catch {
      if (!controller.signal.aborted) win.body.replaceChildren(notice('bad', '이 대화의 앱과 도구를 확인할 수 없습니다.'));
      return false;
    }
  };
  await load();
}
