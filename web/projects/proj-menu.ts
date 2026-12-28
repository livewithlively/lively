// projects/proj-menu.ts — 프로젝트 하나의 메뉴(#6565). 보드의 줄 · 칸반 카드 · 타임라인과 셸 사이드바가 **같은 이 행**을 쓴다.
//  종전엔 자리마다 따로 짜여 같은 일을 «이름 변경 · 이름 바꾸기», «삭제 · 휴지통으로 보내기», «보드로 열기 · 보드에서 보기» 로 다르게 불렀다.
//  상태와 리스트 저장은 여기서 끝낸다. 화면마다 다른 일(이름 고치는 칸 · 보관하며 세션 멈추기 · 다시 그리기)은 부르는 쪽이 준다.
//  ⚠ 셸도 싣는 파일이다 — board.ts 나 배럴(../projects.js)을 끌어오지 않는다.
import { api, toast } from '../core.js';
import { copyLinkRow, windowRow } from '../v2/ctx-registry.js';
import type { CtxRow } from '../v2/ctx-menu.js';
import { PJV_STATUS_CATS, pjvListIsCustomStatus, pjvListStatusDefs, pjvNativeStatusOf, pjvProjStatusMeta, pjvResolveStatusDef, pjvStatusReg } from './status.js';

export interface ProjMenuOpts {
  /** 이미 받아 둔 리스트 목록. 없으면 「리스트 옮기기」 를 펼칠 때 받는다. */
  lists?: any[];
  /** 「리스트 옮기기」 맨 아래의 「새 리스트」 — 만드는 창이 있는 화면(보드)만 준다. */
  newList?(): void;
  /** 상태나 리스트를 바꾼 뒤 — 화면을 다시 그린다. */
  after(): void;
  rename(): void;
  newSession?(): void;
  /** 상세 화면으로 간다. 이미 그 화면이면 주지 않는다. */
  open?(): void;
  pin?: CtxRow | null;
  archived?: boolean;
  archive(on: boolean): void;
  trash?: (() => void) | null;
}

const SEP: CtxRow = { label: '', sep: true };
export const projHref = (id: number | string): string => '#/projects2/p/' + id;

const save = async (id: number | string, path: string, body: unknown, done: string, after: () => void): Promise<void> => {
  try { await api('/api/ui/v6/projects/' + id + path, { method: 'POST', body: JSON.stringify(body) }); toast(done); after(); }
  catch (e: any) { toast('바꾸지 못했습니다. ' + ((e && e.message) || e), true); }
};

/** 상태 ▸ — 프로젝트와 태스크가 같이 쓴다. 소속 리스트에 정한 상태(defs)가 있으면 그것들, 없으면 할 일 · 진행 중 · 완료(native = 지금 것). */
export function statusMenuRow(defs: any[] | null, raw: string | null | undefined, native: string, pick: (status: string, raw: string | null) => void): CtxRow {
  if (defs && defs.length) {
    const cur = pjvResolveStatusDef(raw, native, defs);
    const rows = PJV_STATUS_CATS.flatMap((c) => defs.filter((d) => d.category === c.key));
    return { label: '상태', icon: 'check', hint: cur ? cur.label : undefined, sub: rows.map((d) => ({ label: d.label, checked: !!cur && cur.key === d.key,
      run: () => { if (!cur || cur.key !== d.key) pick(pjvNativeStatusOf(d.category), d.key); } })) };
  }
  return { label: '상태', icon: 'check', hint: pjvProjStatusMeta(native).label, sub: ['todo', 'in_progress', 'done'].map((k) => ({ label: pjvProjStatusMeta(k).label, checked: native === k,
    run: () => { if (native !== k) pick(k, null); } })) };
}
export function projStatusRow(p: any, after: () => void, lists?: any[]): CtxRow {
  const list = p.list_id != null && lists ? lists.find((l) => Number(l.id) === Number(p.list_id)) : null;
  const defs = (p.list_id != null && pjvStatusReg.get(Number(p.list_id))) || (pjvListIsCustomStatus(list) ? pjvListStatusDefs(list) : null);
  const st = p.status || (p.status_category === 'done' ? 'done' : p.status_category === 'unstarted' ? 'todo' : 'in_progress');
  return statusMenuRow(defs, p.status_raw, pjvProjStatusMeta(st).key,
    (status, raw) => { void save(p.id, '/status', raw ? { status, status_raw: raw } : { status }, '상태를 바꿨습니다.', after); });
}

/** 리스트 옮기기 ▸ — 목록이 없으면 펼칠 때 받아 그 자리에서 다시 그린다. */
export function projMoveRow(p: any, after: () => void, lists?: any[], newList?: () => void): CtxRow {
  let got: any[] | null = lists && lists.length ? lists : null;
  let err = '', asked = false;
  return { label: '리스트 옮기기', icon: 'moveto', sub: (again) => {
    if (!got && !asked) {
      asked = true;
      void api('/api/ui/v6/project-lists').then((d: any) => { got = (d && d.lists) || []; }).catch((e: any) => { err = (e && e.message) || String(e); }).finally(again);
    }
    if (!got) return [{ label: err ? '리스트를 불러오지 못했습니다' : '불러오는 중…', off: true, hint: err || undefined }];
    const row = (label: string, id: number | null): CtxRow => {
      const on = (p.list_id == null ? null : Number(p.list_id)) === id;
      return { label, checked: on, run: () => { if (!on) void save(p.id, '/list', { list_id: id }, '리스트를 옮겼습니다.', after); } };
    };
    return [row('기타 (미분류)', null), ...got.map((l) => row(String(l.name), Number(l.id))), ...(newList ? [SEP, { label: '새 리스트', icon: 'plus', run: newList }] : [])];
  } };
}

export function projectMenuRows(p: any, o: ProjMenuOpts): CtxRow[] {
  const href = projHref(p.id);
  const rows: CtxRow[] = [];
  if (o.newSession) rows.push({ label: '새 세션', icon: 'sessNew', run: () => o.newSession!() });
  if (o.open) rows.push({ label: '상세 열기', icon: 'open', run: () => o.open!() });
  rows.push(...windowRow(href), SEP);
  rows.push({ label: '이름 바꾸기', icon: 'pen', run: () => o.rename() });
  if (o.pin) rows.push(o.pin);
  rows.push(projStatusRow(p, o.after, o.lists), projMoveRow(p, o.after, o.lists, o.newList), copyLinkRow(href), SEP);
  rows.push(o.archived ? { label: '보관 해제', icon: 'archive', run: () => o.archive(false) } : { label: '보관', icon: 'archive', run: () => o.archive(true) });
  if (o.trash) rows.push(SEP, { label: '휴지통으로', icon: 'trash', danger: true, run: () => o.trash!() });
  return rows;
}
