// admin-app-archives.ts: 지운 앱 보관함(#4733 앱 v2-19 · #4778 앱 폴더). 관리자 전용. [전체 설정 / 일반]의 한 줄이고, 누르면 옆 창이 열린다(#6702).
//  ① 앱이 만든 표 = 앱이 표를 선언에서 빼거나(데이터가 있을 때) 칸을 지울 때(drop_columns) 그 데이터를 잃지 않으려고 옮겨 둔 표.
//   앱은 더 쓰지 않지만 워크스페이스 표 개수 한도에 세어지고, 앱을 고쳐서는 줄지 않는다 → 여기서 보고 비운다.
//   서버: GET /api/ui/app-archives(app_archives) · POST /api/ui/app-archives/clear(app_archive_clear). 비우기는 서버가 지우기 직전
//   앱 데이터 백업(7일)에 담는다 — 되살리기(app_data_restore)는 보관 표를 되살리지 않는다(백업에만 남는다 · 상민 2026-10-15).
//   앱을 지우면 그 앱의 보관 표는 제거가 함께 지운다 — 여기 남는 것은 주로 «주인 모름» · 지운 앱의 남은 것 · 쓰는 앱의 옛 값이다.
//  ② 앱 폴더(#4778) = 앱을 지울 때 그 앱 폴더(apps/<앱>/)를 옮겨 둔 것 — 같은 id 로 다시 만든 앱은 빈 앱 폴더로 시작한다.
//   보관 기간(앱 데이터와 같은 7일)이 지나면 정비가 지운다. 여기서 비우거나(되살릴 수 없다), 같은 id 의 앱이 다시 있으면 되돌린다.
//   서버: GET /api/ui/app-folder-archives(app_folder_archives) · POST …/clear(app_folder_archive_clear) · …/restore(app_folder_restore).
//  ③ 앱 없이 남은 폴더(고아) — 앱 행 없이 남은 앱 폴더. 정비는 훑지 않는다(상민 2026-10-16) — 여기서 보관으로 옮긴다(…/orphans).
import { api, el, toast } from './core.js';
import { fmtBytes, sectionHead } from './admin-widgets.js';
import { ask, button, check, dialog, failed, group, item, loading, notice, row, status, table, value, when, type Dialog } from './settings-ui.js';

const OWNER_TEXT: Record<string, string> = { recorded: '', guessed: ' (이름으로 짐작)', unknown: '주인 모름' };
const REASON_TEXT: Record<string, string> = { install: '앱 저장', publish: '앱 공개' };
//  앱 폴더를 어느 입구에서 옮겼나(서버 entry).
const ENTRY_TEXT: Record<string, string> = {
  remove: '관리자가 앱을 지움', discard: '나만 보는 앱을 지움', retire: '기본 앱을 뺌', 'draft-drop': '빈 앱 정리',
  create: '같은 이름으로 새로 만듦', orphan: '앱 없는 폴더를 옮김', unknown: '이유 기록 없음',
};
const n = (v: number): string => v.toLocaleString('ko-KR');
/** 세다 멈춘 값은 «이상» 을 붙인다. */
const more = (text: string, cut: boolean): string => text + (cut ? ' 이상' : '');
/** 확인 창의 글. 고른 이름을 여덟 개까지 적고 나머지는 수로 말한다. */
const sure = (l: string[], text: string): HTMLElement => el('div', { class: 'st-x-gen-ask' }, el('p', { text: l.slice(0, 8).join(', ') + (l.length > 8 ? ' 외 ' + n(l.length - 8) + '개' : '') }), el('p', { text }));

/** 지울 때까지 남은 시간. 하루가 안 남으면 눈에 띄게 적는다. */
function left(iso: string): HTMLElement {
  const h = Math.floor((new Date(iso).getTime() - Date.now()) / 3_600_000);
  if (!Number.isFinite(h)) return value('');
  return h < 0 ? value('다음 정비 때 지움', 'warn') : h < 24 ? value(Math.max(1, h) + '시간', 'warn') : value(Math.floor(h / 24) + '일');
}
/** 보관한 표의 이름. 원래 표를 모르면 보관한 이름을 그대로 보인다(그것 말고는 가릴 말이 없다). */
const tableName = (a: any): string => (a.kind === 'column'
  ? (a.table && a.column ? `${a.table}.${a.column} 칸의 값` : `${a.name} (지운 칸의 값)`)
  : (a.table ? `${a.table} 표` : a.name));
const tableOwner = (a: any): string => (a.app_id ? a.app_id + (OWNER_TEXT[a.owner] ?? '') : OWNER_TEXT.unknown);

export function appArchivesEditor(detail: HTMLElement, _data: unknown): void {
  const S: { folders: any; tables: any; folderErr: unknown; tableErr: unknown } = { folders: null, tables: null, folderErr: null, tableErr: null };
  const picked = { folders: new Set<string>(), tables: new Set<string>(), orphans: new Set<string>() };
  let win: Dialog | null = null;
  const host = el('div') as HTMLElement;
  detail.replaceChildren(sectionHead('지운 앱 보관함', ''), host);

  const summary = (): Node | null => {
    if (S.folderErr || S.tableErr) return status('불러오지 못함', 'bad');
    if (!S.folders || !S.tables) return null;
    const f = (S.folders.archives || []).length, t = (S.tables.archives || []).length, o = (S.folders.orphans || []).length;
    const parts = [f ? `폴더 ${n(f)}개` : '', t ? `표 ${n(t)}개` : '', o ? `앱 없이 남은 폴더 ${n(o)}개` : ''].filter(Boolean);
    return value(parts.length ? parts.join(', ') + (f || t ? ' · ' + fmtBytes((S.folders.bytes || 0) + (S.tables.bytes || 0)) : '') : '비어 있음', 'mut');
  };
  const draw = (): void => {
    host.replaceChildren(group('앱', null, item({ name: '지운 앱 보관함', right: summary(), open })) as HTMLElement);
    win?.redraw();
  };
  const get = async (url: string, ok: (r: any) => void, bad: (e: unknown) => void): Promise<void> => { try { ok(await api(url)); bad(null); } catch (e) { bad(e); } };
  const load = async (): Promise<void> => {
    await Promise.all([
      get('/api/ui/app-folder-archives', (r) => { S.folders = r; }, (e) => { S.folderErr = e; }),
      get('/api/ui/app-archives', (r) => { S.tables = r; }, (e) => { S.tableErr = e; }),
    ]);
    draw();
  };
  const open = (): void => {
    win = dialog({ title: '지운 앱 보관함', kind: 'side', help: '앱을 지우거나 앱이 쓰던 표를 뺄 때, 그 안의 파일과 데이터를 옮겨 두는 곳입니다.', closed: () => { win = null; },
      tabs: [{ key: 'folders', label: '앱 폴더', body: foldersTab }, { key: 'tables', label: '앱이 만든 표', body: tablesTab }, { key: 'orphans', label: '앱 없이 남은 폴더', body: orphansTab }] });
  };

  /** 고르는 표 하나와 고른 것에 쓰는 단추 하나. 세 탭이 같은 꼴을 쓴다. */
  const picker = (o: { title: string; list: any[]; key: (x: any) => string; sel: Set<string>; first: string; label: (x: any) => string; sub?: (x: any) => string;
    cols: Array<{ name: string; num?: boolean; cell: (x: any) => any }>; act: string; danger?: boolean; run: (keys: string[]) => Promise<void> }): HTMLElement | null => {
    for (const k of [...o.sel]) if (!o.list.some((x) => o.key(x) === k)) o.sel.delete(k);
    const foot = el('div', { class: 'st-cr' }) as HTMLElement;
    const sync = (): void => foot.replaceChildren(value(o.sel.size ? n(o.sel.size) + '개 고름' : '', 'mut'), button(o.act, () => o.run([...o.sel]), o.danger ? 'danger' : '', { disabled: !o.sel.size }));
    sync();
    const pick = (x: any): HTMLElement => {
      const sub = o.sub?.(x);
      return check(el('span', {}, o.label(x), sub ? el('div', { class: 'st-rd', text: sub }) : null), o.sel.has(o.key(x)), (on) => { if (on) o.sel.add(o.key(x)); else o.sel.delete(o.key(x)); sync(); });
    };
    return group(o.title, o.list.length ? { foot } : null, table([{ name: o.first, cell: pick }, ...o.cols], o.list));
  };
  /** 고른 것을 서버에 보내고, 무엇이 실패해도 목록은 지금 상태로 다시 그린다(지운 것이 화면에 남아 있지 않게). */
  const send = async (url: string, body: unknown, say: (out: any) => [string, boolean]): Promise<void> => {
    try { const [text, bad] = say(await api(url, { method: 'POST', body: JSON.stringify(body) })); toast(text, bad); } finally { await load(); }
  };
  const result = (done: number, verb: string, rest: any[]): [string, boolean] => [`${n(done)}개를 ${verb}.` + (rest.length ? ` ${n(rest.length)}개는 그대로 두었습니다. ${rest[0].why || ''}` : ''), rest.length > 0];

  // ── 앱 폴더 ──
  function foldersTab(): any {
    if (S.folderErr) return failed(S.folderErr, '앱 폴더를 불러오지 못했습니다', () => void load());
    if (!S.folders) return loading();
    const r = S.folders, list = (r.archives || []) as any[], app = new Map(list.map((a) => [a.name, a.app_id]));
    //  되돌리기는 같은 이름의 앱이 지금 있고 · 파일이 있고 · 보관 기간 안이고 · 지우다 멈춘 보관이 아닐 때만(서버도 같은 조건으로 409).
    const canBack = (a: any): boolean => a.app_exists && !a.missing && !a.expired && !a.last_try_at;
    return [
      r.scan_error ? notice('warn', '앱 폴더를 확인하지 못해 기록만 보입니다. ', String(r.scan_error)) : null,
      group('', null, row('보관 기간', { help: '기간이 지나면 저절로 지웁니다. 그 전에 같은 이름으로 앱을 다시 만들면 폴더를 되돌릴 수 있습니다.' }, value((r.keep_days ?? '?') + '일'))),
      picker({ title: '', list, key: (a) => a.name, sel: picked.folders, first: '앱', label: (a) => a.app_id,
        sub: (a) => [a.missing ? '파일 없음' : a.files == null ? '' : more(`파일 ${n(a.files)}개`, a.truncated), (ENTRY_TEXT[a.entry] ?? ENTRY_TEXT.unknown) + (a.archived_by ? ` (${a.archived_by})` : ''), a.last_error || ''].filter(Boolean).join(', '),
        cols: [
          { name: '크기', num: true, cell: (a) => (a.missing ? '' : a.bytes == null ? '모름' : more(fmtBytes(a.bytes), a.truncated)) },
          { name: '옮긴 때', cell: (a) => when(a.archived_at, '') },
          { name: '남은 시간', cell: (a) => (a.last_error ? status('지우지 못함', 'bad') : left(a.expires_at)) },
          { name: '', cell: (a) => (canBack(a) ? button('되돌리기', () => back(a), '', { label: a.app_id + ' 되돌리기' }) : null) },
        ],
        act: '완전히 지우기', danger: true, run: async (keys) => {
          if (!await ask({ title: `고른 폴더 ${n(keys.length)}개를 완전히 지울까요?`, body: sure(keys.map((k) => app.get(k) ?? k), '되살릴 수 없습니다.'), yes: '완전히 지우기', danger: true })) return;
          await send('/api/ui/app-folder-archives/clear', { names: keys }, (out) => result((out.cleared || []).length, '지웠습니다', out.kept || []));
        } }),
    ];
  }
  async function back(a: any): Promise<void> {
    if (!await ask({ title: `${a.app_id} 앱 폴더를 되돌릴까요?`, body: '지금 그 앱의 폴더가 비어 있을 때만 되돌립니다. 앱 데이터(표)는 따로 되돌려야 합니다.', yes: '되돌리기' })) return;
    await send('/api/ui/app-folder-archives/restore', { name: a.name }, () => [`${a.app_id} 앱 폴더를 되돌렸습니다.`, false]);
  }

  // ── 앱이 만든 표 ──
  function tablesTab(): any {
    if (S.tableErr) return failed(S.tableErr, '보관한 표를 불러오지 못했습니다', () => void load());
    if (!S.tables) return loading();
    const r = S.tables, list = (r.archives || []) as any[], lim = r.table_limit || {}, at = new Map(list.map((a) => [a.name, a]));
    return [
      group('', null, row('워크스페이스의 표', { sub: `쓰는 표 ${n(lim.current ?? 0)}개, 보관한 표 ${n(lim.archived ?? 0)}개`, help: '보관한 표도 최대 개수에 들어갑니다. 비우면 그만큼 줄어듭니다.' },
        value(`${n((lim.current ?? 0) + (lim.archived ?? 0))}개 / 최대 ${lim.limit == null ? '?' : n(lim.limit)}개`))),
      picker({ title: '보관한 표', list, key: (a) => a.name, sel: picked.tables, first: '표', label: tableName, sub: tableOwner,
        cols: [
          { name: '줄 수', num: true, cell: (a) => (a.rows == null ? '모름' : n(a.rows)) },
          { name: '크기', num: true, cell: (a) => fmtBytes(a.bytes || 0) },
          { name: '옮긴 때', cell: (a) => when(a.archived_at, '') },
          { name: '이유', cell: (a) => (a.reason ? REASON_TEXT[a.reason] ?? a.reason : '') },
        ],
        act: '비우기', danger: true, run: async (keys) => {
          if (!await ask({ title: `고른 표 ${n(keys.length)}개를 비울까요?`, body: sure(keys.map((k) => { const a = at.get(k); return a ? `${tableName(a)} (${tableOwner(a)})` : k; }), '되살릴 수 없습니다. 지우기 직전의 내용은 앱 데이터 백업에 7일 동안 남습니다.'), yes: '비우기', danger: true })) return;
          await send('/api/ui/app-archives/clear', { names: keys }, (out) => result((out.cleared || []).length, '비웠습니다', out.kept || []));
        } }),
    ];
  }

  // ── 앱 없이 남은 폴더 ──
  function orphansTab(): any {
    if (S.folderErr) return failed(S.folderErr, '앱 폴더를 불러오지 못했습니다', () => void load());
    if (!S.folders) return loading();
    const r = S.folders;
    return picker({ title: '', list: (r.orphans || []) as any[], key: (o) => o.app_id, sel: picked.orphans, first: '폴더', label: (o) => o.app_id,
      cols: [
        { name: '파일', num: true, cell: (o) => more(n(o.files ?? 0) + '개', o.truncated) },
        { name: '크기', num: true, cell: (o) => more(fmtBytes(o.bytes || 0), o.truncated) },
      ],
      act: '보관함으로 옮기기', run: async (keys) => {
        if (!await ask({ title: `고른 폴더 ${n(keys.length)}개를 보관함으로 옮길까요?`, body: sure(keys, `보관 기간(${r.keep_days ?? '?'}일)이 지나면 지웁니다. 그 전에 같은 이름의 앱을 다시 만들면 되돌릴 수 있습니다.`), yes: '옮기기' })) return;
        await send('/api/ui/app-folder-archives/orphans', { app_ids: keys }, (out) => result((out.archived || []).length, '옮겼습니다', out.skipped || []));
      } });
  }

  draw();
  void load();
}
