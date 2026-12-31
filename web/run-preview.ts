// 실제 실행과 같은 판정을 서버에 요청한다. 실행이나 저장 요청은 보내지 않는다.
import { api, el } from './core.js';
import { dialog, fold, group, loading, none, notice, row, search, value } from './settings-ui.js';

export interface GuidePreviewPatch { revision: string; common: string; purposes: Record<string, string> }
export interface RunSimulation {
  slack?: { run_id: string };
  collect?: { mode: 'collect' | 'listing' | 'probe'; provider?: 'claude' | 'chatgpt';
    app?: 'slack' | 'gmail' | 'notion'; scheduled?: boolean; due_only?: boolean };
  agent_key?: string;
  duty?: string;
  trigger?: string;
  sample?: { event_id: string; fields: Record<string, string | number | boolean> };
  session_id?: string;
  /** 자동화의 예약. 저장된 지시와 담당으로 확인하므로 다른 값과 함께 보내지 않는다. */
  cron_id?: string;
  harness?: string;
  read_only?: boolean;
  model?: string;
  effort?: string;
  session_assets?: Record<string, string[] | null>;
  session_settings?: { response?: string | null; notes?: string | null };
  request_settings?: { response?: string };
  prompt?: string;
}

type DecisionSetting = {
  id: string; key: string; title: string; source?: string; value?: unknown; reason?: string; consumer?: string;
};
type Decision = {
  ok: boolean;
  message?: string;
  identity?: 'member' | 'agent';
  cost?: string;
  recipient?: string;
  /** null 이면 확인하지 않았다. */
  duplicate?: boolean | null;
  restart_required?: boolean;
  session_required?: boolean;
  account_pending?: boolean;
  limitations?: string[];
  tools: string[];
  tool_sources?: { name: string; app?: string; source: 'member' | 'session' | 'app' | 'role'; reason?: string }[];
  asset_sources?: { kind: 'hook' | 'command' | 'skill' | 'subagent'; id: string; app?: string; required: boolean }[];
  settings: DecisionSetting[];
};
const sources = new Map([
  ['product', '제품'], ['default', '기본값'], ['workspace', '웍스'], ['agent', '에이전트'], ['duty', '업무'],
  ['trigger', '호출 규칙'], ['session', '세션'], ['request', '이번 요청'], ['member', '구성원'],
  ['app', '앱'], ['role', '역할'],
]);

function display(v: unknown): string {
  if (typeof v === 'boolean') return v ? '켬' : '끔';
  if (typeof v === 'string' || typeof v === 'number') return String(v);
  if (Array.isArray(v)) return v.map(display).filter(Boolean).join(', ') || '선택 없음';
  return '';
}

export function settingsList(settings: DecisionSetting[]) {
  const items = document.createElement('div');
  const draw = (q: string) => {
    const query = q.trim().toLocaleLowerCase();
    const rows = settings.filter(item => [item.title, item.key, sources.get(item.source || ''), item.reason, display(item.value)]
      .some(v => v?.toLocaleLowerCase().includes(query))).map(item => {
      const source = sources.get(item.source || '') || item.source;
      const data = display(item.value);
      const sub = [source, item.reason].filter(Boolean).join(' · ');
      return row(item.title || item.key, { sub, wide: data.length > 40 }, data ? value(data) : null);
    });
    items.replaceChildren(...(rows.length ? rows : [none('일치하는 설정이 없습니다.')]));
  };
  draw('');
  return el('div', {}, settings.length > 10 ? row('', { wide: true }, search('설정 이름이나 근거로 찾기', draw)) : null, items);
}

export function decisionView(decision: Decision, text: string): HTMLElement {
  const d = decision;
  if (typeof d?.ok !== 'boolean' || !Array.isArray(d.settings) || !Array.isArray(d.tools)) throw new Error();
  const limitations = (Array.isArray(d.limitations) ? d.limitations : []).filter(s => typeof s === 'string' && s.trim());
  const identity = d.identity === 'agent' ? '에이전트' : d.identity === 'member' ? '구성원' : '';
  const tools = new Map((d.tool_sources || []).map(item => [item.name, item]));
  const assets = d.asset_sources || [];
  const kinds = { hook: '훅', command: '명령', skill: '스킬', subagent: '하위 에이전트' };
  return el('div', { class: 'run-check' },
    d.message ? notice(d.ok ? 'warn' : 'bad', d.message) : null,
    group('실행 조건', null,
      row('실행 가능 여부', null, value(!d.ok ? '불가' : d.account_pending ? '계정 확인 전' : '가능')),
      typeof d.session_required === 'boolean' ? row('세션', null, value(d.session_required ? '필요함' : '필요 없음')) : null,
      identity ? row('실행 신원', null, value(identity)) : null,
      d.cost ? row('비용', null, value(d.cost)) : null,
      d.recipient ? row('결과를 받는 사람', null, value(d.recipient)) : null,
      d.duplicate === undefined ? null : row('중복 실행', null, value(d.duplicate === null ? '확인하지 않음' : d.duplicate ? '중복' : '중복 없음')),
      d.restart_required ? row('적용 시점', null, value('세션을 다시 시작한 뒤')) : null),
    ...limitations.map(text => notice('warn', text)),
    group('적용 설정과 근거', { note: d.settings.length + '개' },
      d.settings.length ? settingsList(d.settings) : none('확인할 설정이 없습니다.')),
    d.session_required === false ? null : fold('사용할 도구', d.tools.length + '개', () => d.tools.length
      ? settingsList(d.tools.map(name => {
        const detail = tools.get(name);
        return { id: name, key: name, title: name, source: detail?.source,
          reason: [detail?.app, detail?.reason].filter(Boolean).join(' · ') };
      })) : none('사용할 도구가 없습니다.')),
    d.session_required !== false && assets.length ? fold('훅과 명령, 스킬, 하위 에이전트', assets.length + '개', () => settingsList(assets.map(a => ({
      id: a.id, key: a.id, title: a.id, reason: [kinds[a.kind], a.app, a.required ? '필수' : ''].filter(Boolean).join(' · '),
    })))) : null,
    d.session_required !== false && text ? group('전달할 안내문', null,
      row('', { wide: true }, el('pre', { class: 'run-check-text', text }))) : null);
}

export function openRunPreview(purpose: 'manual' | 'conversation' | 'event' | 'app' | 'schedule' | 'delegate' | 'slack' | 'collect',
  simulation: RunSimulation, patch?: GuidePreviewPatch): void {
  const controller = new AbortController();
  const win = dialog({ title: '실행 전 확인', kind: 'side', closed: () => controller.abort() });
  const { signal } = controller;
  const route = location.hash;
  window.addEventListener('hashchange', () => { if (route !== location.hash) win.close(); }, { signal });
  win.body.replaceChildren(loading('실행 조건을 확인하는 중'));
  void api('/api/ui/run-settings/preview', { method: 'POST', body: JSON.stringify({ purpose, simulation, patch }), signal })
    .then(result => {
      if (signal.aborted) return;
      if (result?.purpose !== purpose || typeof result.revision !== 'string' || (patch && result.revision !== patch.revision)) throw new Error();
      win.body.replaceChildren(decisionView(result.decision, typeof result.text === 'string' ? result.text : ''));
    }).catch(error => {
      if (signal.aborted) return;
      const code = error?.status;
      win.body.replaceChildren(notice('bad', code === 403 ? '이 실행의 설정을 볼 권한이 없습니다.'
        : code === 401 ? '로그인이 만료됐습니다. 다시 로그인하세요.'
        : code === 409 ? '실행 설정이 바뀌었습니다. 다시 불러오세요.'
        : code === 400 ? '선택한 담당과 실행 설정을 확인하세요.'
        : code === 404 ? '세션이나 업무, 호출 규칙을 찾을 수 없습니다.'
        : '실행 조건을 확인하지 못했습니다. 다시 시도하세요.'));
    });
}
