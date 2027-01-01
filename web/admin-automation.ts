// admin-automation.ts: 자동화의 두 화면(#6702). 예약(cron)과 항상 켜 두는 AI(managed session).
//  예약은 «언제 · 무엇을», 항상 켜 두는 AI 는 «어디서 · 누구로» 다. 예약의 몇몇 일은 켜 둔 AI 를 골라 거기에 시킨다.
//  예약이 할 수 있는 일과 일마다 채우는 칸은 서버가 준다(GET /api/ui/cron 의 actions). 부르는 말만 cron-fields.ts 에 있다.
import { onAppChange } from './app-impact.js';
import { turnOn, whyStopped, type StoppedBy } from './app-off.js';
import { api, el, hasScope, loadPersonDirectory, personSelect, state, toast } from './core.js';
import { actions, area, ask, button, clip, dialog, draft, failed, group, input, item, loading, menu, mono, none, notice, num, paint, row, segment, select, status, toggle, value, when, type Kid, type Opt } from './settings-ui.js';
import { actionName, byUse, choiceName, defaultOf, fieldWord, JOB_RULES, jobRuleIssue, MADE_ELSEWHERE, paramText, paramValue, type CronAction, type CronParam } from './cron-fields.js';
import { cronOwner } from './cron-owner.js';   // 잡 → 전용 화면 매핑(#1618 후속, 단일 출처)
import { atWords, cronWords, intervalWords, nextRun, parseCron } from './lib/cron-words.js';
import { openRunPreview } from './run-preview.js';
import { firstRunNote } from './lib/first-run-note.js';   // #5235 시각을 준 1회성이 언제 도는지

const post = (url: string, body?: unknown): Promise<any> => api(url, { method: 'POST', ...(body ? { body: JSON.stringify(body) } : {}) });
const enc = encodeURIComponent;
const ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;   // 서버가 받는 아이디(capabilities/cron.ts · managed-session.ts 의 ID_RE)
const ID_SAY = '아이디는 영어 소문자, 숫자, 밑줄(_), 붙임표(-)로 적어 주세요.';
/** 아이디를 비워 두면 이름의 영어와 숫자로 짓는다. 뒤의 글자는 같은 이름끼리 덮어쓰지 않게 한다. */
const newId = (kind: string, name: string): string => {
  const s = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  return (s.length > 2 ? s : kind) + '-' + Date.now().toString(36);
};
/** 고치는 창은 저장 줄이 서는 draft, 새로 만드는 창은 값만 든 것. 칸은 어느 쪽인지 몰라도 된다. */
interface Box<T> { readonly cur: T; set: (p: Partial<T>) => void }
const loose = <T extends object>(from: T): Box<T> => { let cur = from; return { get cur() { return cur; }, set: (p) => { cur = { ...cur, ...p }; } }; };
/** 사람을 이름으로 고르는 칸. 값은 구성원 아이디다. */
const person = (cur: string, name: string, empty: string, change: (id: string) => void): HTMLElement =>
  el('div', { class: 'st-x-auto-who' }, personSelect({ value: cur, label: name, emptyText: empty, placeholder: '이름으로 찾기', source: 'profiles', onChange: change }).el);
const people = async (): Promise<Map<string, string>> => new Map((await loadPersonDirectory('profiles').catch(() => [])).map((p) => [p.id, p.name] as const));
const myId = (): string => String((state.me as any)?.userId || '');
const md = (at: string): string => { const d = new Date(at); return d.getMonth() + 1 + '월 ' + d.getDate() + '일'; };
const go = (href: string): void => { location.hash = href; };

// ── 예약 ──
interface CronPanel { request?: AbortController; refreshResult?: (jobs: any[]) => void }
interface CronCtx { actions: CronAction[]; jobs: any[]; tz: string; panel: CronPanel; again: () => void }
/** 수집기를 켜서 저절로 생긴 예약이면 그 수집기를 부르는 말(#837). collector-<번호>는 지금 방식, sync-<앱>은 수집기 이전 방식이다. */
const autoSystemOf = (j: any): string | null => {
  if (j.action !== 'connector_sync') return null;
  if (/^collector-\d+(-full)?$/.test(String(j.id))) return '수집기';
  const sys = j.params?.system;
  return sys && (j.id === 'sync-' + sys || j.id === 'sync-' + sys + '-full') ? String(sys) : null;
};
/** 앱이 설치한 예약. 할 일과 시각은 앱이 정하고, 관리자는 누가 할지와 켜고 끔만 정한다(org_app_job_set). */
const madeByApp = (j: any): RegExpExecArray | null => /^app:([^:]+):(.+)$/.exec(String(j?.id || ''));
const appJobUrl = (j: any): string | null => { const m = hasScope('admin') ? madeByApp(j) : null; return m && '/api/ui/apps/' + enc(m[1]) + '/jobs/' + enc(m[2]); };
const cronKind = (j: any, all: CronAction[]): string => actionName(j.action, all.find((a) => a.key === j.action)?.label);
//  한 번만 도는 예약도 시각을 말한다(#5235). 숨기면 언제 도는지 볼 곳이 없다.
const whenWords = (j: any): string => {
  const w = j.cron_expr ? cronWords(j.cron_expr) || j.cron_expr : j.run_once ? '' : intervalWords(j.interval_sec) || '시각 없음';
  return j.run_once ? ['한 번만', w].filter(Boolean).join(' · ') : w;
};
const streakMax = (j: any): number => (j.max_fail_streak == null ? 5 : Number(j.max_fail_streak));   // 0 은 «멈추지 않음» 이라 5 로 바꾸면 안 된다(#1675)
/** 스스로 멈춘 까닭. 사람이 끈 것과 구분한다. */
const stopWords = (j: any): string => {
  const n = /연속 실패 (\d+)회/.exec(j.auto_disabled_reason || '')?.[1];
  return n || !j.auto_disabled_reason ? (n || streakMax(j)) + '번 연속 실패해 ' + md(j.auto_disabled_at) + '에 멈춤' : md(j.auto_disabled_at) + '에 멈춤. ' + j.auto_disabled_reason;
};
const RESULT = new Map(Object.entries({ skipped: '건너뜀', deferred: '미룸', running: '실행 중', queued: '실행 중' }));
const EXECUTION = new Map(Object.entries({
  queued: '대기', running: '실행 중', waiting: '응답 대기', stopping: '중지 중', cancelled: '취소',
  delivered: '전달 완료', idle: '대기',
}));
const TASK_ACTIONS = new Set(['agent_headless', 'node_action', 'map_unmapped_headless', 'classify_knowledge_headless']);
const SEND_ACTIONS = new Set(['agent_inject', 'map_unmapped', 'bootstrap_is', 'classify_knowledge', 'distill_sources']);
const validNumber = (n: unknown): boolean => typeof n === 'number' ? Number.isSafeInteger(n) && n > 0
  : typeof n === 'string' && /^[1-9][0-9]{0,15}$/.test(n) && Number.isSafeInteger(Number(n));

// 예약의 ok는 따로 실행되는 일의 접수까지만 보장한다. 현재 권한으로 예약 목록에 실린 상태만 읽는다.
function executionState(action: string, summary: any, execution?: { ref: string; state: string }): string | null {
  if (action === 'agent_routine') {
    const ref = summary?.run;
    const prefix = 'conversation:r';
    if (typeof ref !== 'string' || !ref.startsWith(prefix) || !validNumber(ref.slice(prefix.length)) ||
        execution?.ref !== ref) return 'accepted';
    const state = execution.state;
    return state === 'done' || state === 'failed' || EXECUTION.has(state) ? state : 'accepted';
  }
  if (action === 'app_server_job') return 'accepted';
  if (!TASK_ACTIONS.has(action) && !SEND_ACTIONS.has(action) && action !== 'distill_sources_headless') return null;
  // 이전 위탁이 아직 진행 중이면 이번 차례의 skipped에도 이전 task_id가 따라온다.
  if (typeof summary?.skipped === 'string' && summary.skipped.trim()) return 'skipped';
  if (SEND_ACTIONS.has(action) && summary?.injected === true) return 'delivered';
  // 위탁 종결 시 cron-task-feedback이 해당 작업 번호에 덧붙이는 값이다. 여러 배치 중 하나의 결과를 전체에 쓰지 않는다.
  if (TASK_ACTIONS.has(action) && validNumber(summary?.task_id) &&
      (summary.task_status === 'done' || summary.task_status === 'failed')) return summary.task_status;
  return 'accepted';
}

/** 마지막 실행 시각. 에이전트 업무의 예약은 만든 시각부터 다음 차례를 세므로, 결과가 없으면 아직 실행하지 않은 것이다. */
const ranAt = (j: any): string | null => j.last_status ? j.last_run_at : null;

function cronResult(j: any): HTMLElement {
  if (!ranAt(j)) return status('실행 전');
  if (j.last_status === 'error') return status(Number(j.fail_streak) > 1 ? j.fail_streak + '번 연속 실패' : '실패', 'bad');
  if (j.last_status !== 'ok') return status(RESULT.get(j.last_status) || '실행함');
  const state = executionState(j.action, j.last_summary, j.last_execution);
  if (state === null || state === 'done') return status('성공', 'ok');
  if (state === 'failed') return status('실패', 'bad');
  if (state === 'skipped') return status('건너뜀');
  return status(EXECUTION.get(state) || '접수');
}
const plan = (j: any): { cron: string; interval: number; once: boolean; last: string | null } => ({ cron: j.cron_expr || '', interval: Number(j.interval_sec), once: !!j.run_once, last: j.last_run_at });
/** 다음 실행을 문장으로. saved 가 아니면 «저장하면» 을 붙인다. */
function nextWords(p: ReturnType<typeof plan>, tz: string, saved: boolean): string {
  const n = nextRun(p, new Date(), tz);
  if (n.done) return '이미 한 번 실행했습니다';
  if (n.soon) return (saved ? '곧 실행' : '저장하면 곧 실행') + (n.at ? ', 그다음은 ' + atWords(n.at, tz) : '');
  return n.at ? atWords(n.at, tz) : '맞는 시각이 없습니다';
}
/** 켰거나 추가했다는 알림에 이어 붙이는 말. */
function nextTail(j: any, tz: string): string {
  const n = nextRun(plan(j), new Date(), tz);
  return n.done ? ' 이미 한 번 실행한 예약이라 다시 실행하지 않습니다.' : n.soon || n.at ? ' 다음 실행은 ' + nextWords(plan(j), tz, true) + '입니다.' : ' 맞는 시각이 없어 실행하지 않습니다.';
}

async function cronPanel(detail, _data?) {
  if (!cronPanels.has(detail)) onAppChange(detail, () => void drawCron(detail));
  await drawCron(detail, true);
}
const cronPanels = new WeakMap<HTMLElement, CronPanel>();
/** 켜 두었지만 앱이 꺼져 있어 실행하지 않는 예약이면 그 앱. */
const stoppedBy = (j: any): StoppedBy | null => j.enabled && j.stopped_by || null;
async function drawCron(detail: HTMLElement, first = false): Promise<void> {
  const panel: CronPanel = cronPanels.get(detail) || {};
  cronPanels.set(detail, panel);
  panel.request?.abort();
  const request = new AbortController();
  panel.request = request;
  if (first) detail.replaceChildren(loading());
  let r: any;
  try { r = await api('/api/ui/cron?view=workspace', { signal: request.signal, cache: 'no-store' }); }
  catch (e) {
    if (request.signal.aborted) return;
    panel.refreshResult?.([]);
    paint(detail, failed(e, '예약을 불러오지 못했습니다', () => void drawCron(detail, true)));
    return;
  }
  if (request.signal.aborted) return;
  const jobs: any[] = Array.isArray(r?.jobs) ? r.jobs : [];
  const ctx: CronCtx = { jobs, panel, actions: r?.actions || [], tz: r?.timezone || 'Asia/Seoul', again: () => void drawCron(detail) };
  panel.refreshResult?.(jobs);
  const line = (j: any): HTMLElement => {
    const name = j.label || j.id, owner = cronOwner(j.action, j.id), stopped = !j.enabled && j.auto_disabled_at;
    const by = stoppedBy(j), open = by && turnOn(by.app, !!by.module).open;
    //  다른 화면이 만든 예약(에이전트 일정 등)은 서버가 여기서 켜고 끄는 것을 받지 않는다. 켜져 있는지만 보인다.
    const app = appJobUrl(j), mine = !!app || ID.test(j.id), agent = j.action === 'agent_routine' && j.params?.agent_key;
    return item({ name, one: true, sub: stopped ? stopWords(j) : by ? whyStopped(by) : cronKind(j, ctx.actions) + ' · ' + whenWords(j), open: () => openCron(j, ctx),
      right: [stopped || by ? status('멈춤', 'warn') : [ranAt(j) ? el('span', { class: 'st-x-auto-hm' }, when(ranAt(j))) : null, cronResult(j)],
        toggle(!!j.enabled, async (on) => {
          const res = await (app ? post(app, { enabled: on }) : post('/api/ui/cron', { view: 'workspace', id: j.id, enabled: on }));
          toast(!on ? '껐습니다.' : '켰습니다.' + (j.stopped_by ? ' ' + whyStopped(j.stopped_by) : nextTail({ ...j, ...res?.job }, ctx.tz)));
          ctx.again();
        }, { label: name + ' 켜기', disabled: !mine }),
        menu([open ? { label: '앱 속성 열기', run: open } : null,
          mine ? { label: '지금 실행', run: () => runCron(j, ctx) } : null,
          owner?.href ? { label: owner.label + ' 열기', run: () => go(owner.href!) } : null,
          agent ? { label: '에이전트 화면 열기', run: () => go('#/agents/' + enc(agent) + '?tab=settings') } : null], '', name) || el('span', { class: 'st-x-auto-gap' })] });
  };
  const on = jobs.filter((j) => j.enabled), stop = jobs.filter((j) => !j.enabled && j.auto_disabled_at), off = jobs.filter((j) => !j.enabled && !j.auto_disabled_at);
  paint(detail,
    group('자동으로 멈춘 예약', null, clip(stop.map(line), 10)),
    group('켜진 예약 ' + on.length, null, on.length ? clip(on.map(line), 10) : none('켜진 예약 없음')),
    group('꺼 둔 예약 ' + off.length, null, clip(off.map(line), 10)));
  actions(detail, button('예약 추가', () => openCron(null, ctx), 'primary'));
}

async function runCron(j: any, ctx: CronCtx): Promise<void> {
  toast('실행하고 있습니다.');
  const app = appJobUrl(j), r = app ? (await post(app, { run_now: true }))?.run : await post('/api/ui/cron/' + enc(j.id) + '/run'), s = r?.summary || {};
  const why = sayWhy([s.error, s.skipped, s.deferred, s.reason]), tail = why ? ' ' + why : '';
  const state = r?.status === 'ok' ? executionState(j.action, s) : null;
  if (r?.status === 'error' || state === 'failed') toast('실행하지 못했습니다.' + tail, true, 9000);
  else if (r?.status === 'skipped' || r?.status === 'deferred' || state === 'skipped') toast('이번에는 실행하지 않았습니다.' + tail);
  else if (r?.status !== 'ok') toast('실행 결과를 확인하지 못했습니다. 예약에서 최근 실행을 확인해 주세요.', true);
  else toast(state === 'accepted' ? '실행 요청을 접수했습니다.' : state === 'delivered' ? '지시를 전달했습니다.' : '실행했습니다.');
  ctx.again();
}

/** 요약에 적힌 까닭 가운데 사람이 읽을 글. 서버 안에서 쓰는 이름은 보이지 않는다. */
const sayWhy = (found: unknown[]): string => String(found.find((x) => typeof x === 'string' && /[가-힣]/.test(x)) || '').replace(/([^.!?])$/, '$1.');

function cronResultGroup(j: any, ctx: CronCtx): HTMLElement {
  const part = 'cron-result';
  if (!j) return group('실행 결과', { part }, row('최근 실행', null, status('확인 불가')))!;
  // 새 세션이 하는 일은 나중에 끝나므로 이유가 task_error에 적힌다(cron-task-feedback).
  const err = j.last_status === 'error' ? String(j.last_summary?.error || j.last_summary?.task_error || '').replace(/^timeout\((\d+)s\)$/, (_m, s) => intervalWords(s).replace(/마다$/, '') + ' 안에 끝나지 않아 멈췄습니다.') : '';
  const n = Number(j.fail_streak) || 0, max = streakMax(j);
  const passed = j.last_status === 'skipped' || (j.last_status === 'ok' && executionState(j.action, j.last_summary) === 'skipped') ? sayWhy([j.last_summary?.skipped, j.last_summary?.reason]) : '';
  const by = stoppedBy(j), how = by && turnOn(by.app, !!by.module);
  return group('실행 결과', { part, right: ID.test(j.id) || appJobUrl(j) ? button('지금 실행', () => runCron(j, ctx)) : null },
    !j.enabled && j.auto_disabled_at ? notice('warn', stopWords(j) + (j.params?.needs_agent ? '.' : '. 원인을 고친 뒤 다시 켜면 실패 횟수를 0부터 셉니다.')) : null,
    by ? row('멈춘 이유', { sub: whyStopped(by) + ' ' + how!.how }, how!.open ? button('앱 속성 열기', how!.open) : null) : null,
    row('최근 실행', null, ranAt(j) ? when(ranAt(j)) : null, cronResult(j)),
    err ? row('실패한 이유', { wide: true }, el('pre', { class: 'st-x-auto-log', text: err })) : null,
    passed && !by ? row('건너뛴 이유', { sub: passed }) : null,
    j.action === 'agent_headless' && ID.test(j.id) ? row('실행 조건', null, button('실행 전 확인', () => openRunPreview('schedule', { cron_id: j.id }))) : null,
    row(executionState(j.action, j.last_summary) === null ? '연속 실패' : '연속 접수 실패', { help: max ? '이어서 ' + max + '번 실패하면 예약을 멈추고 알립니다. 한 번 성공하면 0부터 다시 셉니다.' : '이 예약은 실패해도 멈추지 않게 해 두었습니다. 한 번 성공하면 0부터 다시 셉니다.' }, value(n + '번', n ? 'bad' : 'mut')))!;
}

//  고르는 칸이 부르는 목록. 창 하나가 한 번만 받는다.
const LISTS: Record<string, readonly [string, string]> = {
  session: ['/api/ui/managed-sessions', 'sessions'], distiller: ['/api/ui/org/distillers', 'distillers'], classifier: ['/api/ui/org/classifiers', 'classifiers'],
  manager: ['/api/ui/org/managers', 'managers'], node: ['/api/ui/nodes?usable=1', 'nodes'], repo: ['/api/ui/repos', 'domainmapRepos'],
  system: ['/api/ui/org/connectors', 'connectors'], harness: ['/api/ui/terminal/config', 'harnesses'], agent: ['/api/ui/record/agents', 'agents'],
};
const CHECKS: Record<string, string> = { mismatch: '분류가 어긋난 지식', outdated: '오래된 지식', contradiction: '서로 어긋나는 지식', code_drift: '코드와 다른 지식' };
const offWord = (x: any): string => (x.enabled ? '' : ' (꺼 둠)');

interface CronForm { id: string; label: string; action: string; params: Record<string, string>; how: 'cx' | 'iv'; cx: string; iv: string; once: boolean; max: string; on: boolean }
/** 빈 값은 싣지 않는다. 순서를 맞춰 두어 값이 같으면 고친 것으로 세지 않는다. */
const tidy = (p: Record<string, unknown>): Record<string, string> =>
  Object.fromEntries(Object.entries(p).filter(([, v]) => v != null && String(v) !== '').map(([k, v]) => [k, String(v)] as const).sort((a, b) => (a[0] < b[0] ? -1 : 1)));

function openCron(job: any, ctx: CronCtx): void {
  let j = job, renew = false, typed = '';
  const isNew = !job, app = appJobUrl(job), host = el('div', {}) as HTMLElement, { tz } = ctx;
  // 목록과 같은 응답으로 실행 결과만 바꿔서 입력 중인 이름과 설정을 유지한다.
  let latest = job;
  const refreshResult = (jobs: any[]): void => {
    latest = jobs.find(next => next.id === job.id);
    host.querySelector('[data-part="cron-result"]')?.replaceWith(cronResultGroup(latest, ctx));
  };
  if (!isNew) ctx.panel.refreshResult = refreshResult;
  const allParams = (action: string): CronParam[] => ctx.actions.find((a) => a.key === action)?.params || [];
  /** 화면에 칸이 없는 값(수집기 번호 등). 같은 일을 하는 한 저장할 때 그대로 돌려준다. enabled_by 는 서버만 적는다. */
  const kept = (action: string): Record<string, unknown> => (isNew || j.action !== action ? {}
    : Object.fromEntries(Object.entries(j.params || {}).filter(([k]) => k !== 'enabled_by' && !allParams(action).some((p) => p.name === k))));
  /** «비움» 이 없는 고르기는 맨 앞의 것이 처음 값이다. */
  const firsts = (action: string): Record<string, string> => Object.fromEntries(allParams(action).filter((p) => p.kind === 'select' && p.choices?.length && !p.choices.includes('')).map((p) => [p.name, p.choices![0]]));
  /** 새로 만들 수 있는 종류. 서버가 정한다. */
  const fresh = (a: CronAction): boolean => a.creatable ?? !a.system;
  const top1 = ctx.actions.filter(fresh).sort(byUse)[0]?.key || '';
  const formOf = (): CronForm => (isNew
    ? { id: '', label: '', action: top1, params: firsts(top1), how: 'iv', cx: '', iv: '3600', once: false, max: '5', on: true }
    : { id: j.id, label: j.label || '', action: j.action, params: tidy({ ...firsts(j.action), ...Object.fromEntries(allParams(j.action).filter((p) => p.name in (j.params || {})).map((p) => [p.name, paramText(p, j.params[p.name])])) }),
      how: j.cron_expr ? 'cx' : 'iv', cx: j.cron_expr || '', iv: String(j.interval_sec || 1800), once: !!j.run_once, max: String(streakMax(j)), on: !!j.enabled });
  const got: Record<string, any[] | 'wait' | 'fail'> = {};
  /** 반복해서 도는 새 예약은 맡을 에이전트를 꼭 정한다. 담당 없이 이미 돌던 예약은 그대로 둘 수 있다. 에이전트 기능을 끈 워크스페이스에는 고를 에이전트가 없다. */
  const needsAgent = (c: CronForm): boolean => !c.once && allParams(c.action).some((p) => p.kind === 'agent')
    && (isNew || j.action !== c.action || !!j.run_once || !!j.params?.agent_key || !!j.params?.needs_agent) && !(Array.isArray(got.agent) && !got.agent.length);
  const check = (c: CronForm): string | null => {
    if (MADE_ELSEWHERE[c.action] && !app) return MADE_ELSEWHERE[c.action].make;
    if (!c.label.trim() && (isNew || j.label)) return '이름을 적어 주세요.';
    if (isNew && c.id.trim() && !ID.test(c.id.trim())) return ID_SAY;
    if (isNew && ctx.jobs.some((x) => x.id === c.id.trim())) return '이미 쓰는 아이디입니다. 다른 아이디를 적어 주세요.';
    for (const p of allParams(c.action)) { const must = fieldWord(c.action, p).must; if (must && !c.params[p.name]?.trim() && (p.kind !== 'agent' || needsAgent(c))) return must; }
    if (c.action === 'agent_headless' && c.params.node && c.params.node !== 'central' && !c.params.harness) return '컴퓨터를 골랐으면 프로그램도 골라 주세요.';
    const rule = c.once ? null : jobRuleIssue(c.params);
    if (rule) return rule;
    return c.how === 'cx' ? (parseCron(c.cx) ? null : '크론식 다섯 칸을 모두 적어 주세요. 예: 30 18 * * 1-5') : Number(c.iv) >= 60 ? null : '간격은 60초 이상이어야 합니다.';
  };
  const send = async (c: CronForm, changed: Partial<CronForm> = {}): Promise<{ job: any; note: ReturnType<typeof firstRunNote> }> => {
    if (app) { // 바꾼 것만 보낸다. 담당을 정하거나 켜면 그 관리자의 이름으로 맡기기 때문이다
      const [key, sent] = j.action === 'agent_headless' ? ['agent_key', 'agent'] : ['run_as', 'run_as'], who = c.params[key] || '';
      const r = await post(app, { ...(changed.params ? { [sent]: who } : {}), ...(changed.on === undefined ? {} : { enabled: c.on }) });
      return { job: { enabled: r?.enabled, params: { ...j.params, [key]: who, ...(who ? { needs_agent: false } : {}) } }, note: null };
    }
    //  한 번만 실행하는 예약에는 기간 · 제외일 · 하루 상한을 걸지 않는다.
    const own = Object.fromEntries(Object.entries(tidy(Object.fromEntries(Object.entries(c.params).map(([k, v]) => [k, v.trim()]))))
      .filter(([k]) => !c.once || !JOB_RULES.includes(k)).map(([k, v]) => [k, paramValue(allParams(c.action).find((p) => p.name === k), v)]));
    const max = c.max.trim();
    const body = { id: c.id.trim() || newId('schedule', c.label), label: c.label.trim() || null, action: c.action, params: { ...kept(c.action), ...own },
      interval_sec: Number(c.iv) >= 60 ? Number(c.iv) : 1800, cron_expr: c.how === 'cx' ? c.cx.trim() : '', run_once: c.once, enabled: c.on,
      //  빈 칸은 기본값 5 이지 0 이 아니다(#1675). 0 은 사람이 골랐을 때만 «멈추지 않음» 이다.
      max_fail_streak: max === '' ? 5 : Math.max(0, Math.min(100, Math.round(Number(max) || 0))) };
    const r: any = await api('/api/ui/cron', { method: 'POST', body: JSON.stringify({ ...body, view: 'workspace' }) });
    return { job: r?.job, note: firstRunNote(r?.first_run_at, tz) };   // #5235 지난 날짜를 넣으면 다음 해를 기다린다. 저장할 때 보이게 한다
  };
  const seed = (): Box<CronForm> => (isNew ? loose(formOf()) : draft(host, formOf(), { check,
    save: async (changed, c) => {
      const r = await send(c, changed);
      j = { ...j, ...r.job }; renew = true; ctx.again();
      if (r.note) setTimeout(() => toast('저장했습니다. ' + r.note!.text + '.', r.note!.warn, 9000), 0);   // «저장했습니다.» 알림 뒤에 뜬다
    },
    redraw: () => { if (renew) { renew = false; box = seed(); } draw(); } }));   // 저장한 뒤에는 서버가 돌려준 값으로 다시 시작한다
  let box = seed();

  const list = (kind: string): any[] | 'wait' | 'fail' => {
    if (!got[kind]) {
      got[kind] = 'wait';
      const [url, key] = LISTS[kind];
      //  에이전트 기능을 끈 워크스페이스는 404 다. 고를 것이 없는 것이지 못 불러온 것이 아니다.
      void api(url).then((r: any) => { got[kind] = r?.[key] || []; }, (e: any) => { got[kind] = kind === 'agent' && e?.status === 404 ? [] : 'fail'; }).then(() => { if (host.isConnected) { if (kind === 'agent') assign(); draw(); } });
    }
    return got[kind];
  };
  /** 맡을 에이전트가 필요한데 비어 있으면 기본 에이전트를 먼저 골라 둔다. */
  const assign = (): void => {
    const first = Array.isArray(got.agent) ? got.agent.find((a) => a.default && a.stage !== 'retired') : null;
    if (first && !app && needsAgent(box.cur) && !box.cur.params.agent_key) box.set({ params: { ...box.cur.params, agent_key: first.key } });
  };
  let names: Map<string, string> | null = null;
  const whoName = (id: string): string => {
    if (!names) { names = new Map(); void people().then((m) => { names = m; if (m.has(id) && host.isConnected) draw(); }); }
    return (names.get(id) || id) + (id && id === myId() ? ' (나)' : '');
  };
  const OPTION: Record<string, (x: any) => Opt> = {
    session: (s) => [s.id, (s.label || s.id) + offWord(s)], distiller: (d) => [d.key, (d.label || d.key) + offWord(d)], classifier: (c) => [c.key, (c.label || c.key) + offWord(c)],
    manager: (g) => [g.key, (g.label || g.key) + (CHECKS[g.kind] ? ' · ' + CHECKS[g.kind] : '') + offWord(g)],
    node: (n) => [n.id, (n.name || n.id) + (n.shared ? ' (공유' : ' (내 컴퓨터') + (n.online ? ')' : ', 꺼짐)')], repo: (r) => [r.name, r.name], system: (c) => [c.system, c.label || c.system],
    agent: (a) => [a.key, (a.name || a.key) + (a.stage === 'paused' ? ' (멈춤)' : a.stage === 'retired' ? ' (물러남)' : '')],
  };
  const field = (p: CronParam): HTMLElement => {
    const { action, params } = box.cur, w = fieldWord(action, p), cur = params[p.name] || '', help = w.help;
    const put = (v: string): void => box.set({ params: tidy({ ...box.cur.params, [p.name]: v }) });
    //  목록에 없는 값은 지우지 않고 그대로 둔 채 말한다. 조용히 «모두» 로 바뀌면 다음 저장에서 범위가 넓어진다.
    const choose = (opts: Opt[], change = put, missing = ' (목록에 없음, 확인 필요)'): HTMLElement =>
      row(w.name, { help }, select(cur && !opts.some(([v]) => v === cur) ? [...opts, [cur, cur + missing]] : opts, cur, change, { width: 260 }));
    if (p.name === 'system' && kept(action).collector_id != null) return row(w.name, { help }, value('이 예약을 만든 수집기', 'mut'));
    if (p.kind === 'textarea') return row(w.name, { help, wide: true }, area(cur, put, { rows: 5, placeholder: w.empty }));
    if (p.kind === 'window') {
      const span: { start?: string; end?: string } = cur ? JSON.parse(cur) : {};
      const local = (t?: string): string => { const d = t ? new Date(t) : null; return d && !Number.isNaN(+d) ? new Date(+d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16) : ''; };
      const at = (side: 'start' | 'end', label: string): HTMLElement => input(local(span[side]), (v) => {
        if (v) span[side] = new Date(v).toISOString(); else delete span[side];
        put(span.start || span.end ? JSON.stringify(span) : '');
      }, { kind: 'datetime-local', label, width: 200 });
      return row(w.name, { help }, at('start', '실행 시작 시각'), '부터', at('end', '실행 종료 시각'), '까지');
    }
    //  다른 사람의 권한으로는 저장되지 않는다(서버). 컴퓨터를 고르면 그 컴퓨터의 규칙을 따르므로 사람을 고르게 둔다.
    if (p.name === 'requester' && action === 'agent_headless' && (!params.node || params.node === 'central')) return row(w.name, { help }, value(whoName(cur || (isNew ? myId() : j.created_by || '')) || w.empty || ''));
    if (p.name === 'requester' || p.name === 'run_as') return row(w.name, { help }, person(cur, w.name, w.empty || '', put));
    if (w.unit) return row(w.name, { help }, num(cur, put, { unit: w.unit, min: w.min, max: w.max, placeholder: defaultOf(p) }));
    if (p.name === 'model' || p.name === 'effort') {
      //  모델과 정도는 프로그램마다 다르다. Claude Code 의 것은 예약이 직접 주고, 나머지는 세션을 만들 때 쓰는 목록에서 온다.
      const tool = params.harness || 'claude', all = tool === 'claude' ? [] : list('harness');
      const flag = Array.isArray(all) ? all.find((h) => h.key === tool)?.flags?.find((f: any) => f.name === '--' + p.name) : null;
      if (tool !== 'claude' && Array.isArray(all) && !flag && !cur) return row(w.name, { help }, value('이 프로그램에서는 고르지 않습니다', 'mut'));
      if (flag?.type === 'text' || all === 'fail') return row(w.name, { help }, input(cur, put, { placeholder: w.empty }));
      return choose((tool === 'claude' ? p.choices || [''] : flag?.choices || ['']).map((v: string) => [v, choiceName(p.name, v, w.empty)] as const), put, '');
    }
    if (p.name === 'harness') {
      const n = Array.isArray(got.node) ? got.node.find((x) => x.id === params.node) : null, can: string[] = Array.isArray(n?.harnesses) ? n.harnesses.filter((h: string) => h !== 'shell') : [];
      const r = choose((p.choices || ['']).map((v) => [v, choiceName('harness', v, w.empty)] as const), (v) => {
        const { model: _m, effort, ...rest } = box.cur.params;   // 앞 프로그램의 모델은 새 프로그램이 모른다
        box.set({ params: tidy({ ...rest, effort: ['low', 'medium', 'high'].includes(effort) ? effort : '', harness: v }) }); draw();
      });
      if (can.length) r.querySelector('.st-rl')?.append(el('div', { class: 'st-rd', text: '이 컴퓨터에서 쓸 수 있는 것: ' + can.map((h) => choiceName('harness', h)).join(', ') }));
      return r;
    }
    if (p.kind === 'select') return choose((p.choices || []).map((v) => [v, choiceName(p.name, v, w.empty || '기본')] as const));
    const kind = p.name === 'node' ? 'node' : p.kind, all = LISTS[kind] ? list(kind) : null;
    if (all === 'fail') return row(w.name, { help, sub: '목록을 불러오지 못해 직접 적습니다.' }, input(cur, put, { placeholder: w.empty }));
    if (all === 'wait') return choose([['', cur ? w.empty || '' : '불러오는 중']], put, '');
    if (all) return choose([['', kind === 'agent' && needsAgent(box.cur) ? '고르기' : w.empty || ''], ...(kind === 'node' && p.kind === 'text' ? [['central', '중앙 컴퓨터'] as const] : []), ...all.filter((x) => (kind === 'agent' ? x.stage !== 'retired' || x.key === cur : !x.deprecated || x.name === cur)).map(OPTION[kind])],
      kind === 'node' ? (v) => { put(v); draw(); } : put, kind === 'node' ? ' (쓸 수 없는 컴퓨터, 확인 필요)' : undefined);
    return row(w.name, { help }, input(cur, put, { placeholder: w.empty }));
  };

  const draw = (): void => {
    const c = box.cur, made = MADE_ELSEWHERE[c.action], fixed = !isNew && (!!made || !ID.test(j.id)), owner = isNew ? null : cronOwner(j.action, j.id);
    const type = actionName(c.action, ctx.actions.find((a) => a.key === c.action)?.label), city = tz === 'Asia/Seoul' ? '서울' : tz;
    const link = (text: string, href: string): Kid => [' ', el('a', { class: 'st-lk', href, text, onclick: () => win.close() })];
    const top = (): Kid => {
      if (madeByApp(j)) return notice('', app ? '앱을 설치할 때 함께 만들어진 작업입니다. 할 일과 시각은 앱이 정합니다.' : MADE_ELSEWHERE.app_server_job.say);
      if (made && !isNew) return notice('', made.say, j.action === 'agent_routine' && j.params?.agent_key ? link('에이전트 화면 열기', '#/agents/' + enc(j.params.agent_key) + '?tab=settings') : null);
      if (made) return notice('', made.make);
      const auto = isNew ? null : autoSystemOf(j);
      const say = auto === '수집기' ? '수집기를 켤 때 자동으로 만들어진 예약입니다. ' + owner?.why : owner?.why;
      const old = isNew ? null : ctx.actions.find((a) => a.key === j.action)?.replaced;
      return [old ? notice('', '이 예약은 계속 실행하고 고칠 수 있습니다. ' + old.why) : null,
        say ? notice('', say, owner?.href ? link(owner.label + ' 열기', owner.href) : null) : null];
    };
    const result = (): Kid => isNew ? null : cronResultGroup(latest, ctx);
    if (fixed) {
      //  에이전트 일정의 이름은 «에이전트 <이름> · <할 일>» 이다. 안쪽 값(키) 대신 그 말을 보인다.
      const said = j.action === 'agent_routine' ? /^에이전트 (.+?) · (.+)$/.exec(j.label || '') : null;
      paint(host, top(), result(),
        group('', null, row('이름', null, value(j.label || j.id)), row('아이디', null, mono(j.id))),
        group('할 일', null, row('종류', null, value(type)), allParams(j.action).map((p) => app && (p.kind === 'agent' || p.name === 'run_as') ? field(p) : row(fieldWord(j.action, p).name, { help: fieldWord(j.action, p).help },
          value((said && (p.name === 'agent_key' ? said[1] : said[2])) || c.params[p.name] || fieldWord(j.action, p).empty || '없음')))),
        group('실행 시각', null, row('반복', null, value(whenWords(j))), row('다음 실행', null, value(!j.enabled ? '꺼 두어 실행하지 않습니다' : j.stopped_by ? whyStopped(j.stopped_by) : nextWords(plan(j), tz, true), 'mut')),
          row('연속으로 실패하면 멈추기', null, value(streakMax(j) ? streakMax(j) + '번' : '멈추지 않음')), row('켜기', null, app ? toggle(c.on, (v) => box.set({ on: v })) : status(j.enabled ? '켜짐' : '꺼 둠', j.enabled ? 'ok' : ''))));
      return;
    }
    const words = value(''), next = value('', 'st-x-auto-r');
    //  적는 동안에는 풀이만 바꾼다. 다시 그리면 치던 글자가 끊긴다.
    const tick = (): void => {
      const x = box.cur, ok = x.how === 'cx' ? !!parseCron(x.cx) : Number(x.iv) >= 60;
      words.textContent = !ok ? (x.how === 'cx' ? '다섯 칸을 모두 적어 주세요. 예: 30 18 * * 1-5' : '60초 이상') : x.how === 'cx' ? cronWords(x.cx) : intervalWords(x.iv);
      words.className = 'st-tx' + (!ok ? ' bad' : x.how === 'iv' ? ' mut' : '');
      next.textContent = !x.on ? '꺼 두어 실행하지 않습니다' : j?.stopped_by && x.action === j.action ? whyStopped(j.stopped_by) : !ok ? '정해지지 않음' : nextWords({ cron: x.how === 'cx' ? x.cx : '', interval: Number(x.iv), once: x.once, last: j?.last_run_at || null }, tz, !isNew);
    };
    const kinds = ctx.actions.filter((a) => fresh(a) || MADE_ELSEWHERE[a.key] || a.key === j?.action).sort(byUse).map((a) => [a.key, actionName(a.key, a.label)] as const);
    paint(host, top(), result(),
      group('', null,
        row('이름', null, input(c.label, (v) => box.set({ label: v }), { placeholder: '예: 아침 보고 만들기', max: 200 })),
        row('아이디', { help: isNew ? '영어 소문자와 숫자로 적습니다. 만든 뒤에는 바꿀 수 없습니다.' : null }, isNew ? input(c.id, (v) => box.set({ id: v }), { placeholder: '비우면 자동으로 정함', max: 64 }) : mono(j.id))),
      group('할 일', null,
        row('종류', null, select(kinds, c.action, (v) => { box.set({ action: v, params: v === j?.action ? formOf().params : firsts(v) }); assign(); draw(); }, { width: 260 })),
        made ? null : allParams(c.action).filter((p) => !JOB_RULES.includes(p.name)).map(field)),
      made ? null : group('실행 시각', null,
        row('방법', null, segment([['cx', '정해진 시각'], ['iv', '간격마다']], c.how, (v) => {
          if (v === 'iv') { typed = box.cur.cx; box.set({ how: 'iv', cx: formOf().cx }); } else box.set({ how: 'cx', cx: typed || box.cur.cx || '0 9 * * *' });
          draw();
        })),
        c.how === 'cx' ? [
          row('크론식', { help: '분, 시, 일, 월, 요일 순서로 다섯 칸을 적습니다. ' + city + ' 시각입니다. 예를 들어 30 18 * * 1-5 는 평일 18:30입니다.' }, input(c.cx, (v) => { box.set({ cx: v }); tick(); }, { mono: true, width: 160, placeholder: '30 18 * * 1-5', max: 120 })),
          row('반복', null, words)] : row('간격', null, words, num(c.iv, (v) => { box.set({ iv: v }); tick(); }, { unit: '초', min: 60 })),
        row('다음 실행', null, next),
        row('한 번만 실행하고 끄기', { help: '정해진 시각이면 저장한 뒤 처음 맞는 시각에, 간격마다면 저장하고 곧 한 번 실행합니다.' }, toggle(c.once, (v) => { box.set({ once: v }); assign(); draw(); })),
        c.once ? null : allParams(c.action).filter((p) => JOB_RULES.includes(p.name)).map(field)),
      made ? null : group('', null,
        row('연속으로 실패하면 멈추기', { help: '이 횟수만큼 이어서 실패하면 예약을 멈추고 알립니다. 한 번 성공하면 0부터 다시 셉니다. 0이면 멈추지 않습니다.' }, num(c.max, (v) => box.set({ max: v }), { unit: '번', max: 100, placeholder: '5' })),
        row(isNew ? '저장하면 바로 켜기' : '켜기', null, toggle(c.on, (v) => { box.set({ on: v }); tick(); }))),
      isNew ? null : group('', null, row('예약 삭제', null, button('삭제', async () => {
        const auto = autoSystemOf(j);
        if (!await ask({ title: '예약을 삭제할까요?', yes: '삭제', danger: true, body: auto === '수집기'
          ? '수집기가 자동으로 만든 예약입니다. 삭제해도 수집기를 다시 켜면 또 생깁니다. 그때까지는 수집기가 켜져 있어도 자료를 가져오지 않습니다. 그만 가져오려면 수집기를 끄세요.'
          : auto ? '더는 실행되지 않습니다. 이 서비스의 연결을 다시 켜면 또 생길 수 있습니다.' : '더는 실행되지 않습니다.' })) return;
        await post('/api/ui/cron/' + enc(j.id) + '/delete');
        toast('예약을 삭제했습니다.'); win.close(); ctx.again();
      }, 'danger'))));
    tick();
  };
  const win = dialog({ kind: 'side', title: isNew ? '예약 추가' : job.label || job.id, body: host,
    closed: () => { if (ctx.panel.refreshResult === refreshResult) delete ctx.panel.refreshResult; },
    foot: !isNew ? undefined : (close) => [button('취소', () => close()), button('추가', async () => {
    const why = check(box.cur);
    if (why) { toast(why, true); return; }
    const r = await send(box.cur);
    toast('예약을 추가했습니다.' + (r.note ? ' ' + r.note.text + '.' : box.cur.on && r.job ? nextTail(r.job, tz) : ''), !!r.note?.warn, 9000);
    close(); ctx.again();
  }, 'primary')] });
  draw();
}

// ── 항상 켜 두는 AI ──
//  계정의 사용 한도(5시간 · 7일). 훅이 (계정, 프로그램)마다 알려 온 값이다(usage-store). 없으면 «모름» 이지 0% 가 아니다.
const USAGE_PENDING: Record<string, string> = {
  claude: 'Claude Code가 켜져서 첫 답을 하면 값이 들어옵니다. 구독 계정에만 있습니다.',
  codex: 'Codex가 답을 마칠 때마다 값이 들어옵니다. ChatGPT 구독으로 로그인했을 때만 있습니다.',
};
const usageOf = (u: any): Array<{ name: string; pct: number; hot: boolean; at: string }> =>
  ([['5시간', u?.five_hour], ['7일', u?.seven_day]] as const).filter(([, w]) => w).map(([name, w]) => {
    const pct = Math.round(w.used_percentage);   // 보이는 값으로 판정한다. 79.6% 가 «80%» 로 보이면서 경고가 아니면 안 된다
    return { name, pct, hot: pct >= 80, at: typeof w.resets_at === 'number' && w.resets_at > 0
      ? new Date(w.resets_at * 1000).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '' };
  });
//  프로그램과 그 프로그램이 받는 것은 서버의 목록에서 온다(#1711). 못 읽으면 이것으로 연다.
const TOOLS: any[] = [{ key: 'claude', flags: [
  { name: '--model', type: 'select', choices: ['', 'fable', 'opus', 'sonnet', 'haiku'] }, { name: '--effort', type: 'select', choices: ['', 'low', 'medium', 'high', 'xhigh', 'max'] },
] }, { key: 'codex', flags: [] }, { key: 'shell', flags: [], hasAutoApprove: false }];
const toolName = (key: string, label?: string): string => { const n = choiceName('harness', key); return n === key ? label || key : n; };
const FLAG: Record<string, string> = { '--model': '모델', '--effort': '생각할 정도' };

interface AlwaysCtx { sessions: any[]; live: string[] | null; names: Map<string, string>; again: () => void }
const alwaysState = (m: any, live: string[] | null): HTMLElement => (!m.enabled ? status('꺼 둠')
  : live === null ? status('확인하지 못함') : m.session_id && live.includes(m.session_id) ? status('실행 중', 'ok') : status('멈춤', 'warn'));

async function managedSessionsPanel(detail, _data?) { await drawAlways(detail, true); }
async function drawAlways(detail: HTMLElement, first = false): Promise<void> {
  if (first) detail.replaceChildren(loading());
  let sessions: any[];
  const more = Promise.all([api('/api/ui/terminal/sessions').then((t: any) => (t?.sessions || []).map((s: any) => String(s.id)), () => null), people()]);
  try { sessions = ((await api('/api/ui/managed-sessions')) as any)?.sessions || []; }
  catch (e) { paint(detail, failed(e, '항상 켜 두는 AI를 불러오지 못했습니다', () => void drawAlways(detail, true))); return; }
  const [live, names] = await more, ctx: AlwaysCtx = { sessions, live, names, again: () => void drawAlways(detail) };
  paint(detail, group('', null, sessions.length ? sessions.map((m) => {
    const name = m.label || m.id, alive = !!live?.includes(m.session_id), extra = Number(m.orphan_count) + Number(m.unmarked_count);
    return item({ name, open: () => openAlways(m, ctx),
      sub: [m.account ? names.get(m.account) || m.account : '계정 없음', toolName(m.harness || 'claude'), ...usageOf(m.usage).map((u) => u.name + ' ' + u.pct + '%'), extra ? '같은 폴더에 다른 세션 ' + extra + '개' : ''].filter(Boolean).join(' · '),
      right: [alwaysState(m, live),
        toggle(!!m.enabled, async (on) => { await post('/api/ui/managed-sessions', { id: m.id, enabled: on }); toast(on ? '켰습니다. 멈추면 다시 켭니다.' : '껐습니다. 이제 멈춰도 다시 켜지 않습니다.'); ctx.again(); }, { label: name + ' 항상 켜 두기' }),
        menu([{ label: alive ? '다시 만들기' : '시작', run: () => ensureAlways(m, ctx) }], '', name)] });
  }) : none('항상 켜 두는 AI 없음')));
  actions(detail, button('AI 추가', () => openAlways(null, ctx), 'primary'));
}
async function ensureAlways(m: any, ctx: AlwaysCtx): Promise<void> {
  const r = await post('/api/ui/managed-sessions/' + enc(m.id) + '/ensure');
  toast(r?.action === 'alive' ? '이미 실행하고 있습니다.' : '실행했습니다.');
  ctx.again();
}

interface AlwaysForm { id: string; label: string; account: string; dir: string; tool: string; flags: Record<string, string>; auto: boolean; on: boolean }
function openAlways(row0: any, ctx: AlwaysCtx): void {
  let m = row0, renew = false, tools = TOOLS;
  const isNew = !row0, host = el('div', {}) as HTMLElement;
  const formOf = (): AlwaysForm => (isNew ? { id: '', label: '', account: '', dir: '', tool: 'claude', flags: {}, auto: true, on: true }
    : { id: m.id, label: m.label || '', account: m.account || '', dir: m.workspace_subpath || '', tool: m.harness || 'claude', flags: tidy(m.flags || {}), auto: !!m.auto_approve, on: !!m.enabled });
  const check = (c: AlwaysForm): string | null => (!c.label.trim() && (isNew || m.label) ? '이름을 적어 주세요.' : isNew && c.id.trim() && !ID.test(c.id.trim()) ? ID_SAY
    : isNew && ctx.sessions.some((x) => x.id === c.id.trim()) ? '이미 쓰는 아이디입니다. 다른 아이디를 적어 주세요.' : null);
  const flagsOf = (tool: string): any[] => (tools.find((t) => t.key === tool)?.flags || []).filter((f: any) => f.type === 'select' || f.type === 'text');
  const send = async (c: AlwaysForm): Promise<any> => {
    //  그 프로그램이 받는 것만 보낸다. 목록에 없는 프로그램이면 아는 것이 없으니 있던 값을 그대로 둔다.
    const known = tools.some((t) => t.key === c.tool), names = flagsOf(c.tool).map((f) => f.name);
    const flags = known ? Object.fromEntries(Object.entries(c.flags).filter(([k]) => names.includes(k))) : c.flags;
    const body = { id: c.id.trim() || newId('always', c.label), label: c.label.trim() || null, account: c.account || null, workspace_subpath: c.dir.trim() || null, harness: c.tool, auto_approve: c.auto, enabled: c.on, flags };
    return ((await post('/api/ui/managed-sessions', body)) as any)?.session;
  };
  const seed = (): Box<AlwaysForm> => (isNew ? loose(formOf()) : draft(host, formOf(), { check,
    save: async (_p, c) => { m = { ...m, ...await send(c) }; renew = true; ctx.again(); },
    redraw: () => { if (renew) { renew = false; box = seed(); } draw(); } }));
  let box = seed();
  const draw = (): void => {
    const c = box.cur, tool = tools.find((t) => t.key === c.tool), use = isNew ? [] : usageOf(m.usage), lost = m?.orphan_count == null, orphans = Number(m?.orphan_count) || 0, others = Number(m?.unmarked_count) || 0;
    const flag = (f: any): HTMLElement => {
      const name = FLAG[f.name] || f.label || f.name, cur = c.flags[f.name] || '', put = (v: string): void => box.set({ flags: tidy({ ...box.cur.flags, [f.name]: v }) });
      const help = /xhigh/.test(f.desc || '') ? '오래 걸리는 작업에는 매우 높음을 권합니다.' : f.desc || null;
      if (f.type === 'text') return row(name, { help }, input(cur, put, { placeholder: 'AI 설정 그대로' }));
      const opts: Opt[] = (f.choices || ['']).map((v: string) => [v, f.name === '--effort' ? choiceName('effort', v, 'AI 설정 그대로') : v || 'AI 설정 그대로'] as const);
      return row(name, { help }, select(cur && !opts.some(([v]) => v === cur) ? [...opts, [cur, cur]] : opts, cur, put, { width: 200 }));
    };
    const keys: Opt[] = tools.map((t) => [t.key, toolName(t.key, t.label)] as const);
    paint(host,
      isNew ? null : group('', null,
        row('상태', { help: m.enabled ? '멈추면 2분 안에 다시 켭니다.' : null }, alwaysState(m, ctx.live), button(m.session_id && ctx.live?.includes(m.session_id) ? '다시 만들기' : '시작', () => ensureAlways(m, ctx))),
        row('지금 세션', null, m.session_id ? mono(m.session_id) : value('없음', 'mut')),
        use.length ? use.map((u) => row(u.name + ' 사용량', { sub: u.at ? u.at + '에 0%로 돌아갑니다' : null }, value(u.pct + '%', u.hot ? 'warn' : '')))
          : row('사용량', { help: USAGE_PENDING[m.harness || 'claude'] || '이 프로그램은 사용량을 알려 주지 않습니다. Claude Code와 Codex만 보입니다.' }, value('보고된 값 없음', 'mut')),
        row('같은 폴더에 열린 다른 세션', { help: lost ? '지금 세션 목록을 읽지 못했습니다. 없다는 뜻이 아닙니다. 잠시 뒤 다시 열어 보세요.' : !orphans ? null : m.enabled
          ? '2분 안에 자동으로 정리하고 가장 오래된 하나만 남깁니다.' : '꺼 둔 AI라서 자동으로 정리하지 않습니다. 켜면 정리합니다. 켜지 않을 거라면 그 세션을 직접 종료하세요.' }, value(lost ? '확인하지 못함' : orphans ? orphans + '개' : '없음', orphans ? 'warn' : 'mut')),
        row('다른 방법으로 연 세션', { help: others ? '같은 폴더에서 사람이 열었거나 예전에 만든 세션입니다. 자동으로 정리하지 않습니다. 필요 없으면 직접 종료하세요.' : null }, value(lost ? '확인하지 못함' : others ? others + '개' : '없음', others ? 'warn' : 'mut'))),
      group('', null,
        row('이름', null, input(c.label, (v) => box.set({ label: v }), { placeholder: '예: 고객 문의 정리 담당', max: 200 })),
        row('아이디', { help: isNew ? '영어 소문자와 숫자로 적습니다. 만든 뒤에는 바꿀 수 없습니다.' : null }, isNew ? input(c.id, (v) => box.set({ id: v }), { placeholder: '비우면 자동으로 정함', max: 64 }) : mono(m.id)),
        row('실행 계정', { help: '고른 사람의 권한과 AI 로그인으로 실행합니다. 그 사람이 AI에 먼저 로그인해 두어야 합니다.' }, person(c.account, '실행 계정', '고르기', (v) => box.set({ account: v }))),
        row('전용 폴더', { help: '공유 폴더 아래에 이 AI만 쓰는 폴더를 둡니다. 프로젝트 폴더는 쓸 수 없습니다. 여러 사람이 함께 쓰는 곳이라 자동 정리와 맞지 않습니다.' }, input(c.dir, (v) => box.set({ dir: v }), { placeholder: '비우면 자동으로 만듦', max: 200 })),
        row('항상 켜 두기', { help: '세션이 멈추면 다시 켭니다.' }, toggle(c.on, (v) => box.set({ on: v })))),
      group('AI', null,
        row('프로그램', null, select(keys.some(([k]) => k === c.tool) ? keys : [...keys, [c.tool, toolName(c.tool)]], c.tool, (v) => {
          const next = tools.find((t) => t.key === v)?.flags || [];   // 새 프로그램이 받지 않는 값은 비운다
          box.set({ tool: v, flags: tidy(Object.fromEntries(Object.entries(box.cur.flags).filter(([k, x]) => next.some((f: any) => f.name === k && (f.type === 'text' || f.choices?.includes(x)))))) }); draw();
        }, { width: 200 })),
        flagsOf(c.tool).map(flag),
        row('묻지 않고 실행', { help: ['사람 없이 돌릴 때 필요합니다. AI가 승인을 묻지 않습니다.', tool?.autoApproveFlag ? [' 실행할 때 ', mono(tool.autoApproveFlag), '를 붙입니다.'] : null], sub: tool?.hasAutoApprove === false ? '이 프로그램에는 없는 기능입니다' : null },
          toggle(c.auto, (v) => box.set({ auto: v }), { disabled: tool?.hasAutoApprove === false }))),
      isNew ? null : group('', null, row('등록 삭제', null, button('삭제', async () => {
        if (!await ask({ title: '등록을 삭제할까요?', body: '목록에서 빠지고 더는 자동으로 켜지 않습니다. 지금 열려 있는 세션은 남으므로 필요 없으면 따로 종료하세요.', yes: '삭제', danger: true })) return;
        await post('/api/ui/managed-sessions/' + enc(m.id) + '/delete');
        toast('등록을 삭제했습니다.'); win.close(); ctx.again();
      }, 'danger'))));
  };
  const win = dialog({ kind: 'side', title: isNew ? '항상 켜 둘 AI 추가' : m.label || m.id, body: host, foot: !isNew ? undefined : (close) => [button('취소', () => close()), button('추가', async () => {
    const why = check(box.cur);
    if (why) { toast(why, true); return; }
    await send(box.cur);
    toast(box.cur.on ? '추가했습니다. 곧 실행합니다.' : '추가했습니다.'); close(); ctx.again();
  }, 'primary')] });
  draw();
  void api('/api/ui/terminal/config').then((r: any) => { const l = (r?.harnesses || []).filter((h: any) => h?.key); if (l.length && host.isConnected) { tools = l; draw(); } }, () => { /* 목록을 못 읽으면 위의 것으로 연다 */ });
}

export {
  cronPanel,
  managedSessionsPanel,
};
