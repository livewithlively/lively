// admin-audit-tools.ts: 사용 기록의 AI 도구 호출(#318 · #6702). 어떤 도구를 누가 얼마나 불렀나.
//  서버는 /api/ui/tool-usage(src/capabilities/tool-usage.ts, mcp_call_log 집계). 읽기 전용이고 기록 보관 기간만 여기서 정한다(#1082).
import { api, el, relTime } from './core.js';
import { fmtBytes } from './admin-widgets.js';
import { check, dialog, draft, group, mono, none, notice, num, paint, row, select, status, table, tag, value, when, button, type Kid } from './settings-ui.js';
import { AUD_CUSTOM, audDayEnd, audDayStart, audExportCsv, auditView, audPeriod } from './admin-audit-common.js';

//  from · to(#1309)는 「날짜 고르기」의 시작과 끝(YYYY-MM-DD, 보는 사람 시간대). window 가 custom 일 때만 쓴다. at 은 최근 호출의 몇 번째 줄부터인지.
const ST = { window: '7d', from: '', to: '', harness: '', tool: '', errorsOnly: false, at: 0, allTools: false };
const WINDOWS: Record<string, string> = { '1h': '최근 1시간', '24h': '최근 24시간', '7d': '최근 7일', '30d': '최근 30일', '90d': '최근 90일', all: '전체 기간' };
const TOP = 10;   // 도구별 표의 첫 줄 수. 앞의 몇 개가 대부분을 차지하고, 서버는 최대 200종을 준다
const nf = (v: unknown): string => (Number(v) || 0).toLocaleString('ko-KR');
const short = (n: number): string => (n >= 10000 ? (n / 10000).toFixed(1) + '만' : nf(n));
const program = (h: unknown): string => (!h || h === '(미상)' ? '알 수 없음' : String(h));
/** 걸린 시간. 큰 값은 초와 분으로 바꿔 한눈에 크기를 읽게 한다(#853). */
const took = (ms: unknown): string => { const n = Number(ms); return ms == null || !Number.isFinite(n) ? '' : n < 1000 ? Math.round(n) + 'ms' : n < 60000 ? (n / 1000).toFixed(1) + '초' : (n / 60000).toFixed(1) + '분'; };
const pre = (text: string): HTMLElement => el('pre', { class: 'st-mono st-x-e-p', text }) as HTMLElement;

function qs(): URLSearchParams {
  const q = new URLSearchParams();
  if (ST.window === AUD_CUSTOM) {
    const s = audDayStart(ST.from), u = audDayEnd(ST.to);
    if (s) q.set('since', s);
    if (u) q.set('until', u);
    if (!s && !u) q.set('window', 'all');   // 날짜를 아직 안 골랐다
  } else q.set('window', ST.window);
  if (ST.harness) q.set('harness', ST.harness);
  if (ST.tool) q.set('tool', ST.tool);
  if (ST.errorsOnly) q.set('errors', '1');
  return q;
}

/** 보낸 값. 외부로 나가는 도구는 값을 저장하지 않는다(#1082). 빈 칸으로 두면 고장으로 읽혀 무엇이 왜 없는지 말한다. */
function sentArgs(v: any): Kid {
  if (v && typeof v === 'object' && v.__omitted === 'external_tool_args') {
    const keys = Array.isArray(v.keys) ? v.keys : null;
    return [notice('', '외부 서비스로 나가는 도구라 보낸 값을 저장하지 않았습니다. 내용은 그 서비스에서 확인해 주세요. AI 도구의 외부 도구 서버에서 서버마다 저장을 켤 수 있습니다.'),
      keys ? row('보낸 항목', null, value(keys.length ? keys.join(', ') : '없음')) : typeof v.items === 'number' ? row('보낸 항목', null, value(nf(v.items) + '개')) : null,
      typeof v.bytes === 'number' ? row('크기', null, value(fmtBytes(v.bytes))) : null];
  }
  if (v == null || (typeof v === 'object' && !Object.keys(v).length)) return none('보낸 값 없음');
  try { return pre(JSON.stringify(v, null, 2)); } catch { return pre(String(v)); }
}
const result = (c: any): HTMLElement => (c.ok ? status('성공', 'ok') : status('실패', 'bad'));
function openCall(c: any): void {
  dialog({ kind: 'side', title: mono(String(c.tool)), body: [
    group('', null, row('결과', null, result(c)), row('시각', null, value(new Date(c.called_at).toLocaleString('ko-KR'))), row('누구', null, value(c.actor || '알 수 없음')),
      row('프로그램', null, value(program(c.harness))), row('걸린 시간', null, value(took(c.duration_ms) || '기록 없음'))),
    c.error ? group('실패한 이유', null, pre(String(c.error))) : null, group('보낸 값', null, sentArgs(c.args))] });
}

/** 날짜별 막대. 서버는 최신부터 최대 30일을 준다. 날이 많으면 날짜를 드문드문 적는다. */
function days(list: any[]): HTMLElement | null {
  const l = [...list].reverse(), top = Math.max(1, ...l.map((d) => d.calls)), many = l.length > 14, every = Math.ceil(l.length / 10);
  if (!l.length) return null;
  return group('날짜별 호출', { note: '조직 시간대 기준', help: '하루 단위로 최근 30일까지 보입니다.' }, el('div', { class: 'st-x-e-y' + (many ? ' many' : '') }, ...l.map((d, i) => {
    const [, m, dd] = String(d.day).split('-');
    return el('div', { title: `${d.day}, ${nf(d.calls)}회${d.errors ? `, 오류 ${nf(d.errors)}회` : ''}` }, many ? null : el('b', { text: short(d.calls) }),
      el('i', { class: !ST.errorsOnly && d.calls > 0 && d.errors >= d.calls ? 'bad' : null, style: 'height:' + Math.max(2, Math.round((d.calls / top) * 110)) + 'px' }),
      el('span', { text: many && (l.length - 1 - i) % every ? '' : `${Number(m)}/${Number(dd)}` }));
  })));
}
const count = (n: unknown, bad = false): HTMLElement => value(nf(n), bad && Number(n) > 0 ? 'bad' : '');

function keepFor(host: HTMLElement, r: any): void {
  let from = r.retention_source;
  const d = draft(host, { days: String(r.retention?.retention_days ?? 90) }, {
    check: (v) => (Number(v.days || 0) > 3650 ? '보관 기간은 3,650일까지입니다.' : null),
    save: async (_p, v) => { await api('/api/ui/org/runtime-config', { method: 'POST', body: JSON.stringify({ call_log_policy: { retention_days: Math.floor(Number(v.days) || 0) } }) }); from = 'db'; },
    redraw: () => draw(),
  });
  const draw = (): void => paint(host, group('', null, row('기록 보관 기간', { help: '0이면 계속 보관합니다. 사람 단위로 남는 기록이라 필요한 기간만 두세요. 기간이 지난 기록은 자동으로 지웁니다.' },
    from === 'db' ? null : tag(from === 'env' ? '설치할 때 정한 값' : '기본값'), num(d.cur.days, (v) => d.set({ days: v }), { unit: '일', max: 3650 }))));
  draw();
}

function toolUsagePanel(detail: HTMLElement): void {
  const keep = el('div') as HTMLElement;
  let kept = false;
  auditView(detail, {
    key: 'tools', what: 'AI 도구 호출', state: ST, path: '/api/ui/tool-usage', qs, csv: () => audExportCsv('tools', qs()),
    bar: (r, change) => {
      const has = (l: Array<readonly [string, string]>, v: string): Array<readonly [string, string]> => (v && !l.some(([x]) => x === v) ? [...l, [v, v] as const] : l);   // 고른 값이 이 기간의 목록에 없어도 선택을 잃지 않는다
      const names = (r?.byHarness || []).map((h: any) => h.harness).filter((h: string) => h && h !== '(미상)');
      return [...audPeriod(ST, change, 'window', (r?.windows || Object.keys(WINDOWS)).map((w: string) => [w, WINDOWS[w] || w] as const)),
        select(has([['', '모든 프로그램'], ...names.map((h: string) => [h, h] as const)], ST.harness), ST.harness, (v) => { ST.harness = v; change(); }, { label: '프로그램' }),
        select(has([['', '모든 도구'], ...(r?.toolOptions || []).map((t: any) => [t.tool, `${t.tool} (${nf(t.calls)})`] as const)], ST.tool), ST.tool, (v) => { ST.tool = v; change(); }, { label: '도구', width: 200 }),
        check('오류만', ST.errorsOnly, (v) => { ST.errorsOnly = v; change(); }),
        ST.harness || ST.tool || ST.errorsOnly ? button('조건 지우기', () => { ST.harness = ''; ST.tool = ''; ST.errorsOnly = false; change(); }, 'link') : null];
    },
    body: (r, page, again) => {
      if (!kept) { kept = true; keepFor(keep, r); }
      const s = r.summary || {}, tools: any[] = r.byTool || [], programs: any[] = r.byHarness || [];
      const stat = (name: string, v: Kid): HTMLElement => el('div', {}, el('span', { text: name }), el('b', {}, v)) as HTMLElement;
      const empty = '이 조건에 맞는 호출이 없습니다';
      return [
        el('div', { class: 'st-x-e-n' }, stat('호출', nf(s.total)), stat('오류', nf(s.errors)), stat('도구', nf(s.tools)), stat('프로그램', nf(s.harnesses)), stat('마지막 호출', s.last_at ? relTime(s.last_at) : '없음')),
        days(r.byDay || []),
        group('도구별', null, table([
          { name: '도구', cell: (t: any) => mono(t.tool) }, { name: '호출', num: true, cell: (t: any) => count(t.calls) }, { name: '오류', num: true, cell: (t: any) => count(t.errors, true) },
          { name: '평균', num: true, cell: (t: any) => took(t.avg_ms) }, { name: '최대', num: true, cell: (t: any) => took(t.max_ms) }, { name: '마지막', cell: (t: any) => when(t.last_at) },
        ], ST.allTools ? tools : tools.slice(0, TOP), { empty }),
        tools.length > TOP ? el('button', { type: 'button', class: 'st-rst', text: ST.allTools ? `처음 ${TOP}개만 보기` : `나머지 ${nf(tools.length - TOP)}개 보기`, onclick: () => { ST.allTools = !ST.allTools; void again(); } }) as HTMLElement : null),
        programs.length ? group('프로그램별', null, table([{ name: '프로그램', cell: (h: any) => program(h.harness) }, { name: '호출', num: true, cell: (h: any) => count(h.calls) }, { name: '오류', num: true, cell: (h: any) => count(h.errors, true) }], programs)) : null,
        group('최근 호출', null, table([
          { name: '시각', cell: (c: any) => when(c.called_at) }, { name: '도구', cell: (c: any) => mono(c.tool) }, { name: '프로그램', cell: (c: any) => program(c.harness) },
          { name: '누구', cell: (c: any) => c.actor || '알 수 없음' }, { name: '걸린 시간', num: true, cell: (c: any) => took(c.duration_ms) }, { name: '결과', cell: result },
        ], r.recent || [], { open: openCall, name: (c: any) => c.tool, empty }), page(Number(s.total) || 0)),
      ];
    },
  }, keep);
}

export { toolUsagePanel };
