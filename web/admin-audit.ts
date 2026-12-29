// admin-audit.ts: 사용 기록의 데이터베이스 조회(#746 P5 · #6702)와 나머지 두 화면의 재수출.
//  누가 언제 어떤 표를 조회했고 무엇을 가렸는지를 본다. 기록은 앞 기록과 이어진 값(해시체인)을 달고 있어 고치면 드러난다.
//  '누구의 정보인지'를 남길 항목은 가져오기의 데이터베이스(admin-db-sources)에서 정한다(#837).
import { api, el, state } from './core.js';
import { button, check, dialog, group, input, mono, row, select, status, table, tag, value, when, type Kid } from './settings-ui.js';
import { audExportCsv, auditView, audPeriod, audPeriodQs } from './admin-audit-common.js';

const AI: Record<string, string> = { 'claude-code': 'Claude Code', claude: 'Claude Code', codex: 'Codex', cursor: 'Cursor' };
const nf = (v: unknown): string => (Number(v) || 0).toLocaleString('ko-KR');
const db = (name: unknown): string => (name === 'self' ? '라이블리 (self)' : String(name || '알 수 없음'));
const subjects = (r: any): number => (r.subject_keys ? Object.keys(r.subject_keys).length : 0);
const result = (r: any): HTMLElement => (r.ok ? status('성공', 'ok') : status('차단', 'bad'));

function dbAuditEditor(detail: HTMLElement, data: any): void {
  const f = state.admin.dbAuditFilter || (state.admin.dbAuditFilter = { source: '', op: '', result: '', period: '7d', from: '', to: '', user: '', table: '', at: 0 });
  const members: any[] = data.members || [];
  const nameOf = (id: string): string => { const m = members.find((x) => x.id === id); return m?.display_name || id || '알 수 없음'; };
  //  서버는 구성원의 식별값으로만 거른다. 화면에 보이는 이름을 적어도 찾는다.
  const idOf = (t: string): string => members.find((m) => m.id === t || m.display_name === t || m.nickname === t)?.id || t;
  const typed = { user: f.user ? nameOf(f.user) : '', table: f.table };
  const commit = (): void => { f.user = typed.user.trim() ? idOf(typed.user.trim()) : ''; f.table = typed.table.trim(); };
  const qs = (): URLSearchParams => {
    const q = new URLSearchParams(), { since, until } = audPeriodQs(f);
    if (f.source) q.set('source', f.source);
    if (f.op) q.set('op', f.op);
    if (f.result === 'errors') q.set('errors', '1');
    if (f.user) q.set('user', f.user);
    if (f.table) q.set('table', String(f.table).toLowerCase());
    if (since) q.set('since', since);
    if (until) q.set('until', until);
    return q;
  };
  const list = (l: any): Kid => (l?.length ? mono(l.join(', ')) : value('없음', 'mut'));
  const open = (r: any): void => {
    dialog({ title: r.ok ? '조회 내용' : '차단된 조회', body: group('', null,
      r.ok ? null : row('이유', null, value(r.error || '이유가 기록되지 않았습니다')),
      row('시각', null, value(new Date(r.at).toLocaleString('ko-KR'))), row('누가', null, value(nameOf(r.user_id)), r.harness ? tag(AI[r.harness] || r.harness) : null),
      row('데이터베이스', null, value(db(r.source))), row('조회 종류', null, value(r.op === 'schema' ? '구조 확인' : '자료 조회')), row('표', null, list(r.tables)),
      row('가린 항목', null, list(r.masked_columns)), row('원본을 본 항목', null, list(r.unmasked_columns)),
      row('조회 대상을 남긴 항목', { help: '누구의 정보를 조회했는지 알 수 있도록 값을 함께 남기는 항목입니다. 가져오기의 데이터베이스에서 정합니다.' }, list(Object.keys(r.subject_keys || {}))),
      r.ok ? row('줄 수', null, value(nf(r.row_count))) : null) });
  };

  const said = value('', 'mut');
  /** 처음부터 끝까지 이어서 검사한다. 서버는 한 번에 5,000건을 본다. */
  const verify = async (): Promise<void> => {
    let done = 0, after = 0;
    said.replaceChildren('검사하는 중');
    try {
      for (;;) {
        const r = await api('/api/ui/db-audit/verify' + (after ? '?after_id=' + after : ''));
        done += Number(r.checked) || 0;
        if (!r.ok) { said.replaceChildren(status(`${r.broken?.id}번 기록에서 고친 흔적을 찾았습니다. ${String(r.broken?.reason || '').startsWith('prev') ? '앞 기록과 이어지지 않습니다.' : '내용이 처음과 다릅니다.'} 이 뒤의 기록은 믿을 수 없습니다.`, 'bad')); return; }
        if (!r.has_more || !(Number(r.to_id) > after)) break;
        after = Number(r.to_id); said.replaceChildren(`${nf(done)}건 검사함`);
      }
      said.replaceChildren(status(`${nf(done)}건에 고친 흔적 없음`, 'ok'));
    } catch (e) { said.replaceChildren(); throw e; }
  };

  auditView(detail, {
    //  CSV 는 아직 [조회]를 누르지 않은 누가 · 표 이름까지 담는다.
    key: 'db', what: '데이터베이스 조회', state: f, path: '/api/ui/db-audit', qs, csv: () => { commit(); return audExportCsv('db', qs()); },
    bar: (_r, change) => {
      const apply = (): void => { commit(); change(); }, word = (k: 'user' | 'table', name: string, width: number): HTMLElement => input(typed[k], (v) => { typed[k] = v; }, { placeholder: name, label: name, width, enter: apply });
      return [...audPeriod(f, change),
        select([['', '모든 데이터베이스'], ...(data.dbSources || []).map((s: any) => [s.name, db(s.name)] as const)], f.source, (v) => { f.source = v; change(); }, { label: '데이터베이스' }),
        select([['', '자료와 구조'], ['query', '자료 조회'], ['schema', '구조 확인']], f.op, (v) => { f.op = v; change(); }, { label: '조회 종류' }),
        word('user', '누가', 110), word('table', '표 이름', 130), check('차단만', f.result === 'errors', (v) => { f.result = v ? 'errors' : ''; change(); }), button('조회', apply),
        f.source || f.op || f.result || f.user || f.table ? button('조건 지우기', () => { Object.assign(f, { source: '', op: '', result: '', user: '', table: '' }); typed.user = typed.table = ''; change(); }, 'link') : null];
    },
    body: (r, page) => [group('', null, table([
      { name: '시각', cell: (x: any) => when(x.at) }, { name: '누가', cell: (x: any) => nameOf(x.user_id) }, { name: 'AI', cell: (x: any) => (x.harness ? AI[x.harness] || x.harness : '') }, { name: '데이터베이스', cell: (x: any) => db(x.source) },
      { name: '표', cell: (x: any) => el('span', {}, x.tables?.length ? mono(x.tables.join(', ')) : x.op === 'schema' ? '구조 확인' : '없음', subjects(x) ? [' ', tag(`대상 ${subjects(x)}`)] : null) as HTMLElement },
      { name: '줄 수', num: true, cell: (x: any) => (x.ok ? nf(x.row_count) : '') }, { name: '가린 항목', num: true, cell: (x: any) => (x.masked_columns?.length ? nf(x.masked_columns.length) : '없음') },
      { name: '원본 열람', cell: (x: any) => (x.unmasked_columns?.length ? status(x.unmasked_columns.length > 1 ? `${x.unmasked_columns[0]} 외 ${x.unmasked_columns.length - 1}개` : x.unmasked_columns[0], 'warn') : '없음') },
      { name: '결과', cell: result },
    ], r.rows || [], { open, name: (x: any) => nameOf(x.user_id) + ' 조회', empty: '이 조건에 맞는 조회가 없습니다' }), page(Number(r.total) || 0))],
  }, group('', null, row('기록을 고친 흔적 검사', { help: '조회 기록은 앞 기록과 이어져 있어 하나를 고치거나 지우면 드러납니다. 위에서 거른 조건과 상관없이 처음부터 모두 검사합니다.' }, said, button('검사', verify))));
}

export {
  dbAuditEditor,
};
export { tuPageNumbers } from './admin-audit-common.js';
export { toolUsagePanel } from './admin-audit-tools.js';
export { orgAuditPanel } from './admin-audit-org.js';
