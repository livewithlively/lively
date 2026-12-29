// 지난 세션 화면(#/archive).
//  원준 2026-09-19: "x 를 누르면 아카이브로 보내지 말고 지난 세션으로 보내. 아카이브라는 곳을 없애고 그냥 지난 세션을
//   볼 수 있는 창으로 하는 게 좋겠음. 그 안에서도 프로젝트 단위로 묶어서 보거나 각종 필터 걸려서 쉽게 볼 수 있게."
//
//  ★ 종전엔 이 자리가 「아카이브」였고, 담는 것이 **보관한 프로젝트**였다. 그래서 세션의 두 축이 갈 곳을 잃었다:
//   · 박스가 없는 세션(실행 축)은 홈에서 흐리게 보일 뿐 모아 보는 자리가 없었다(실측 2026-09-19: 원준 계정 213건).
//   · × 로 치운 세션(보임 축)은 이 화면 발치의 「치운 세션」 표에만 있었고, × 툴팁이 그걸 «아카이브»라고 불렀다 —
//     사람에겐 «보관함에 넣었다» 로 읽혔다.
//  ⇒ 이 화면의 주인공을 **세션**으로 바꾼다. 두 축을 한 표에 싣고(가름은 칩), 보관한 프로젝트는 같은 화면의 딴 모드로 남긴다.
//   잣대는 lib/past-sess.ts 한 자리에 있다(순수 함수 — scripts/past-sess.test.mjs 가 값으로 지킨다).
//  ⚠ 주소(#/archive)는 그대로다 — 열어 둔 탭·고정한 자리가 그 문자열을 들고 있다. 바꾸면 그 창들이 빈 화면이 된다.
//  ⚠ 「내 세션」만 싣는다 — 여기서 하는 일(이어서 열기·목록으로 되돌리기·휴지통으로)이 전부 주인의 몫이다.
//   남의 세션은 프로젝트 화면 ▸ [지난 세션] 칸에서 본다.
import {
  api, groupPastByProject, isArchivedProj, isDismissedSess, isLiveSess, isTrashedProj, isTrashedSess, listDismissedSessions, NO_PROJECT_NAME, PAST_PERIODS, pastNames,
  projName, restoreDismissedSessions, selectPast, sessionNames, sessionTrashOp, sessText, standsInPast, trashProjectsFlow, confirmSessionTrash, eulReul,
  type DismissedSession, type PastPeriod, type PastScope, type PastSessLike, type Proj, type Sess, type V2Data,
} from '@lively/shell';
import { el, guard, projIcon, replaceKids, rowCheck as cb, sessDot as dot, sessIcon, showCtxMenu, toast, when, whenCell, whenMs } from '@lively/ui';

const PAGE = 50;
const num = (n: number): string => n.toLocaleString('en-US');
/** 폰의 줄 끝 [⋯] — 다른 목록과 같은 메뉴 판을 띄운다. 넓은 화면은 줄에 올리면 나오는 글자 단추를 그대로 쓴다. */
const rowMore = (title: string, rows: Parameters<typeof showCtxMenu>[2]): HTMLElement => el('button', { class: 'v2-sa-more v2-past-more', type: 'button', 'aria-label': title + ' 메뉴', glyph: '⋯',
  onclick: (ev: MouseEvent) => { ev.stopPropagation(); const b = (ev.currentTarget as HTMLElement).getBoundingClientRect(); showCtxMenu(b.right - 200, b.bottom + 4, rows, { title }); } });
// 날짜 묶음 — 오늘 · 어제 · 이번 주(7일) · 이전. 긴 목록의 눈금(OS 휴지통과 같은 문법).
const bucketOf = (iso: string): string => {
  const t = Date.parse(iso); if (!Number.isFinite(t)) return '이전';
  const d = new Date(t); const now = new Date();
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86400000);
  return diff <= 0 ? '오늘' : diff === 1 ? '어제' : diff < 7 ? '이번 주' : '이전';
};

// 곁칸의 항목 줄 하나 — 왼쪽 표식 + 이름 + 오른쪽 값.
function sideLi(lead: HTMLElement | null, label: string, value: string, href?: string): HTMLElement {
  const name = href
    ? el('a', { class: 'n', href, text: label, title: label })
    : el('span', { class: 'n', text: label, title: label });
  return el('div', { class: 'li' }, lead, name, el('span', { class: 'sp' }), el('span', { class: 'v', text: value }));
}

let dismissedCache: DismissedSession[] = [];
let dismissedAt = 0;
let dismissedLoading = false;
/** 치운 세션 재료(#3857) — 전용 창구 하나. 이 화면이 20초마다 다시 그려져도 15초 안엔 다시 부르지 않는다. */
let repaintDismissed: () => void = () => {};   // 받는 사이 화면을 떠났다 돌아오면 자리가 바뀌므로, 끝났을 때 마지막에 그린 화면을 고친다
function ensureDismissed(repaint: () => void): void {
  repaintDismissed = repaint;
  if (dismissedLoading || Date.now() - dismissedAt <= 15_000) return;
  dismissedLoading = true;
  void listDismissedSessions()
    .then((rows) => { dismissedCache = rows; dismissedAt = Date.now(); })
    .catch(() => { /* 못 받았으면 직전 판을 그대로 둔다 */ })
    .finally(() => { dismissedLoading = false; repaintDismissed(); });
}

/** 한 줄이 들고 있는 것 — 세션 행(내 세션)과, 세션 목록엔 없고 치움 기록만 남은 행을 같은 모양으로 만든다. */
interface PastItem extends PastSessLike {
  key: string; name: string; stateKey: string; stateLabel: string; s: Sess | null; dismissed: boolean;
}

/** 화면 상태 — 모듈 수준인 이유는 셸이 목록을 새로 받을 때마다 renderPast 를 통째로 다시 부르기 때문이다. */
const pastUi = {
  mode: 'sess' as 'sess' | 'proj',      // 세션 보기 / 보관한 프로젝트 보기
  scope: 'all' as PastScope,
  period: 'all' as PastPeriod,
  group: true,                          // 프로젝트로 묶기(끄면 날짜 묶음)
  q: '', newestFirst: true, shown: PAGE,
  sel: new Set<string>(), focus: null as string | null,
  closed: new Set<number>(),            // 접어 둔 프로젝트 묶음
};

//  「보관한 프로젝트」 모드의 고른 것·초점 — 세션 모드(pastUi)와 따로 산다(칩을 오가도 각자 자리를 지킨다).
const archUi = { sel: new Set<number>(), focus: null as number | null };

export function renderPast(host: HTMLElement, data: V2Data, changed: () => void, aside: HTMLElement): void {
  const ui = pastUi;
  const now = Date.now();
  const dism = new Set(dismissedCache.map((d) => String(d.session_id || '')).filter(Boolean));
  const archProjs = data.projects.filter((p) => isArchivedProj(p) && !isTrashedProj(p));   // 버린 것은 휴지통이 맡는다

  // ── 재료 ──
  const items: PastItem[] = [];
  const known = new Set<string>();
  for (const s of data.sessions) {
    if (!s.owned || isTrashedSess(s)) continue;
    if (!standsInPast(s, dism)) continue;
    const it: PastItem = {
      id: s.id, logId: s.logId || null, altIds: s.altIds, projectId: s.projectId,
      live: s.live, alive: s.alive, trashedAt: s.trashedAt || null, lastSeen: s.lastSeen,
      key: s.id, name: sessText(s, projName(data, s.projectId)).main || s.label || s.id,
      stateKey: s.stateKey, stateLabel: s.stateLabel, s, dismissed: isDismissedSess(s, dism),
    };
    items.push(it);
    for (const n of pastNames(it)) known.add(n);
  }
  //  세션 목록엔 없고 치움 기록만 남은 줄 — 그래도 세운다(치운 것이 «어디에도 없는» 상태가 #3857 이 고친 그 증상이다).
  //  ⚠ 서버가 gone 이라 한 것은 뺀다 — 되살릴 수도 열 수도 없어 되돌려도 설 자리가 없다.
  for (const d of dismissedCache) {
    const sid = String(d.session_id || '');
    if (!sid || known.has(sid) || d.subject_state === 'gone') continue;
    known.add(sid);
    items.push({
      id: sid, projectId: d.subject_project_id ?? null, live: false, alive: false, trashedAt: null,
      lastSeen: Date.parse(String(d.closed_at || '')) || 0,
      key: sid, name: String(d.subject_label || d.title || sid), stateKey: 'log', stateLabel: '기록', s: null, dismissed: true,
    });
  }

  let needle = ui.q.trim().toLowerCase();
  const hay = (it: PastItem): string => `${it.name} ${projName(data, it.projectId ?? null)} ${it.id}`.toLowerCase();
  const visible = (): PastItem[] => selectPast(items, {
    dismissed: dism, scope: ui.scope, period: ui.period, now, newestFirst: ui.newestFirst,
    match: needle ? (it: PastItem) => hay(it).includes(needle) : undefined,
  });
  const dismN = items.filter((it) => it.dismissed).length;

  // 고른 것 청소 — 다시 그릴 때 사라진 줄은 선택에서도 뺀다.
  const keys = new Set(items.map((it) => it.key));
  for (const k of Array.from(ui.sel)) if (!keys.has(k)) ui.sel.delete(k);
  if (ui.focus && !keys.has(ui.focus)) ui.focus = null;

  // ── 동작 ──
  const restoreRows = (list: PastItem[]): Promise<void> => guard(async () => {
    const ids = [...new Set(list.flatMap((it) => pastNames(it)))];
    if (!ids.length) return;
    try { await restoreDismissedSessions(ids); }
    catch (e: any) { toast('되돌리지 못했어요. ' + (e?.message || e), true); return; }
    toast(list.length === 1 ? `「${list[0].name}」${eulReul(list[0].name)} 홈 목록으로 되돌렸어요.` : `세션 ${list.length}개를 홈 목록으로 되돌렸어요.`);
    ui.sel.clear(); dismissedAt = 0; changed();
  });
  const trashRows = (list: PastItem[]): Promise<void> => guard(async () => {
    const names = [...new Set(list.flatMap((it) => (it.s ? sessionNames(it.s) : [it.id])))];
    if (!names.length) return;
    //  사이드바 휴지통 단추와 같은 확인창(#3778) — 종전엔 이 화면만 묻지 않고 보냈다. «다음부터 묻지 않기» 를 켠 사람에겐 어디서든 안 묻는다.
    if (!await confirmSessionTrash({ title: list.length === 1 ? `「${list[0].name}」${eulReul(list[0].name)} 휴지통으로 보낼까요?` : `세션 ${list.length}개를 휴지통으로 보낼까요?`, n: list.length })) return;
    try {
      const out = await sessionTrashOp('trash', names);
      if (!out.done.length) { toast('휴지통으로 보내지 못했어요. ' + (out.skipped[0]?.why || '처리된 세션이 없어요'), true); return; }
    } catch (e: any) { toast('휴지통으로 보내지 못했어요. ' + (e?.message || e), true); return; }
    toast((list.length === 1 ? `「${list[0].name}」${eulReul(list[0].name)}` : `세션 ${list.length}개를`) + ' 휴지통으로 보냈어요. 휴지통에서 되돌릴 수 있어요.');
    ui.sel.clear(); dismissedAt = 0; changed();
  });

  // ── 조각 ──
  const tblWrap = el('div', { class: 'v2-bin-tblwrap' });
  const chipsEl = el('div', { class: 'v2-bin-chips' });
  const toolsEl = el('div', { class: 'v2-bin-tools' });
  const barEl = el('div', { class: 'v2-bin-selbar' });
  const countEl = el('span', { class: 'v2-bin-count' });
  const search = el('input', { type: 'search', class: 'v2-bin-search', placeholder: '이름으로 찾기', 'aria-label': '지난 세션에서 찾기' }) as HTMLInputElement;
  search.value = ui.q;
  search.addEventListener('input', () => { ui.q = search.value; ui.shown = PAGE; paint(); });

  const chip = (on: boolean, label: string, n: number, onclick: () => void) =>
    el('button', { class: 'v2-bin-chip' + (on ? ' on' : ''), type: 'button', text: `${label} ${num(n)}`, 'aria-pressed': String(on), onclick });
  const paintChips = () => {
    chipsEl.replaceChildren(
      chip(ui.mode === 'sess' && ui.scope === 'all', '전체', items.length, () => { ui.mode = 'sess'; ui.scope = 'all'; ui.shown = PAGE; paint(); }),
      chip(ui.mode === 'sess' && ui.scope === 'dismissed', '치운 것', dismN, () => { ui.mode = 'sess'; ui.scope = 'dismissed'; ui.shown = PAGE; paint(); }),
      //  ★ 보관한 프로젝트는 **없어지지 않는다** — 자리만 이 화면 안의 딴 모드로 옮겼다(사이드바 ▸ 프로젝트 우클릭 ▸ [보관하기]의 도착지).
      chip(ui.mode === 'proj', '보관한 프로젝트', archProjs.length, () => { ui.mode = 'proj'; ui.shown = PAGE; paint(); }));
  };
  const paintTools = () => {
    if (ui.mode === 'proj') { toolsEl.replaceChildren(chipsEl); return; }
    const period = el('select', { class: 'v2-bin-pick', 'aria-label': '기간', onchange: (e: Event) => { ui.period = (e.target as HTMLSelectElement).value as PastPeriod; ui.shown = PAGE; paint(); } },
      ...PAST_PERIODS.map((p) => el('option', { value: p.key, text: p.label, ...(p.key === ui.period ? { selected: 'selected' } : {}) }))) as HTMLSelectElement;
    period.value = ui.period;
    const grpBtn = el('button', { class: 'v2-bin-chip' + (ui.group ? ' on' : ''), type: 'button', text: '프로젝트로 묶기',
      'aria-pressed': String(ui.group), title: ui.group ? '끄면 시간 순서로 늘어놓습니다' : '프로젝트마다 묶어서 보여 줍니다',
      onclick: () => { ui.group = !ui.group; ui.shown = PAGE; paint(); } });
    const sortBtn = el('button', { class: 'v2-bin-chip v2-bin-sort', type: 'button', text: ui.newestFirst ? '최근 순' : '오래된 순', title: '정렬을 바꿉니다',
      onclick: () => { ui.newestFirst = !ui.newestFirst; paint(); } });
    toolsEl.replaceChildren(chipsEl, period, grpBtn, el('span', { class: 'sp' }), search, sortBtn);
  };
  const paintBar = () => {
    const vis = visible();
    const picked = vis.filter((it) => ui.sel.has(it.key));
    const anyDism = picked.some((it) => it.dismissed);
    const cut = !!needle || ui.period !== 'all';   // 전체 수는 위 갈래가 말한다. 이 줄은 골랐거나 거른 때에만 선다
    barEl.hidden = !picked.length && !cut;
    replaceKids(barEl, ...(picked.length ? [
      el('span', { class: 'n', text: `${num(picked.length)}개 선택` }),
      anyDism ? el('button', { class: 'btn-text', type: 'button', text: '홈 목록으로', title: '홈 목록에 다시 세웁니다', onclick: () => void restoreRows(picked.filter((it) => it.dismissed)) }) : null,
      el('button', { class: 'btn-text danger', type: 'button', text: '휴지통으로', onclick: () => void trashRows(picked) }),
      el('button', { class: 'btn-text', type: 'button', text: '선택 해제', onclick: () => { ui.sel.clear(); paint(); } }),
    ] : []), cut ? countEl : null);
    countEl.textContent = `${num(vis.length)}개 표시 · 전체 ${num(items.length)}`;
  };

  const rowOf = (it: PastItem): HTMLElement => {
    const actions = () => el('span', { class: 'acts' },
      it.dismissed ? el('button', { class: 'btn-text', type: 'button', text: '홈 목록으로', title: '홈 목록에 다시 세웁니다', onclick: () => void restoreRows([it]) }) : null,
      el('button', { class: 'btn-text danger', type: 'button', text: '휴지통으로', title: '휴지통으로 보내요. 되돌릴 수 있어요', onclick: () => void trashRows([it]) }));
    const tr = el('tr', { class: (ui.focus === it.key ? 'focus' : '') + (it.dismissed ? ' dism' : '') },
      el('td', { class: 'c-cb' }, cb(ui.sel.has(it.key), it.name + ' 선택', (on) => { if (on) ui.sel.add(it.key); else ui.sel.delete(it.key); paintBar(); paintAside(); })),
      el('td', { class: 'c-name' }, sessIcon(),
        el('a', { class: 't', href: '#/s/' + encodeURIComponent(it.key), 'data-ctx-name': '열기', text: it.name, title: '세션을 열어요. 대화를 계속할 수 있어요', onclick: (ev: Event) => { ev.stopPropagation(); dismissedAt = 0; } }),
        it.dismissed ? el('span', { class: 'v2-bin-tag', text: '치움', title: '내가 홈 목록에서 치운 세션이에요. [홈 목록으로]를 누르면 다시 보여요' }) : null),
      ...(ui.group ? [] : [el('td', { class: 'c-in' }, projIcon(!!it.projectId), el('span', { text: it.projectId ? projName(data, it.projectId) : NO_PROJECT_NAME }))]),   // #4233 — 세션 목록의 같은 열과 맞춘다
      el('td', { class: 'c-kind' }, dot(it.stateKey), el('span', { text: it.stateLabel || '지난 세션' })),
      el('td', { class: 'c-when' }, el('span', { class: 'm', text: whenMs(Number(it.lastSeen) || 0), title: it.lastSeen ? new Date(Number(it.lastSeen)).toLocaleString() : '' })),
      el('td', { class: 'c-acts' }, actions(), rowMore(it.name, [
        { label: '열기', icon: 'open', run: () => { dismissedAt = 0; location.hash = '#/s/' + encodeURIComponent(it.key); } },
        ...(it.dismissed ? [{ label: '홈 목록으로', icon: 'home', run: () => void restoreRows([it]) }] : []),
        { label: '휴지통으로', icon: 'trash', danger: true, run: () => void trashRows([it]) }])));
    tr.addEventListener('click', (ev) => {
      const t = ev.target as HTMLElement;
      if (t.closest('button, input, a')) return;
      if (matchMedia('(max-width: 640px)').matches) { (tr.querySelector('a.t') as HTMLAnchorElement | null)?.click(); return; }
      ui.focus = ui.focus === it.key ? null : it.key;
      paint();
    });
    return tr;
  };

  //  묶음 머리줄 — 프로젝트로 묶었으면 프로젝트(접을 수 있다), 아니면 날짜.
  const projHead = (g: { id: number; rows: PastItem[] }): HTMLElement => {
    const p = g.id ? data.projects.find((x) => x.id === g.id) : null;
    const closed = ui.closed.has(g.id);
    const name = g.id ? (p ? p.name : `#${g.id}`) : NO_PROJECT_NAME;
    const sel = g.rows.every((it) => ui.sel.has(it.key));
    return el('tr', { class: 'g' + (closed ? ' closed' : '') },
      el('td', { class: 'c-cb' }, cb(sel, `${name} 전체 선택`, (on) => { for (const it of g.rows) { if (on) ui.sel.add(it.key); else ui.sel.delete(it.key); } paint(); }, !sel && g.rows.some((it) => ui.sel.has(it.key)))),
      el('td', { colspan: '3' },
        el('button', { class: 'v2-bin-gt', type: 'button', 'aria-expanded': String(!closed), title: closed ? '펴기' : '접기',
          onclick: () => { if (closed) ui.closed.delete(g.id); else ui.closed.add(g.id); paint(); } },
          el('span', { class: 'v2-car', 'aria-hidden': 'true', glyph: '›' }), projIcon(!!g.id), el('b', { text: name }), el('span', { class: 'n', text: num(g.rows.length) })),
        p && isArchivedProj(p) ? el('span', { class: 'v2-bin-tag', text: '보관됨', title: '보관한 프로젝트예요. [보관한 프로젝트]에서 해제할 수 있어요' }) : null),
      el('td', { class: 'c-acts' }, g.id
        ? el('a', { class: 'btn-text', href: '#/p/' + g.id, text: '프로젝트 열기', title: '그 프로젝트 화면을 엽니다' })
        : null));
  };

  const paintTable = () => {
    const vis = visible();
    const body = el('tbody', {});
    let drawn = 0;
    if (ui.group) {
      const groups = groupPastByProject(vis);
      for (const g of groups) {
        if (drawn >= ui.shown) break;
        body.append(projHead(g));
        if (ui.closed.has(g.id)) continue;
        for (const it of g.rows) {
          if (drawn >= ui.shown) break;
          body.append(rowOf(it)); drawn++;
        }
      }
    } else {
      let cur = '';
      for (const it of vis.slice(0, ui.shown)) {
        const b = bucketOf(new Date(Number(it.lastSeen) || 0).toISOString());
        if (b !== cur) {
          cur = b;
          const grp = vis.filter((x) => bucketOf(new Date(Number(x.lastSeen) || 0).toISOString()) === b);
          const gAll = grp.every((x) => ui.sel.has(x.key));
          body.append(el('tr', { class: 'g' },
            el('td', { class: 'c-cb' }, cb(gAll, `${b} 전체 선택`, (on) => { for (const x of grp) { if (on) ui.sel.add(x.key); else ui.sel.delete(x.key); } paint(); }, !gAll && grp.some((x) => ui.sel.has(x.key)))),
            el('td', { colspan: '5' }, el('b', { text: b }), el('span', { class: 'n', text: num(grp.length) }))));
        }
        body.append(rowOf(it)); drawn++;
      }
    }
    const allOn = vis.length > 0 && vis.every((it) => ui.sel.has(it.key));
    const master = cb(allOn, '보이는 세션 전체 선택', (on) => { for (const it of vis) { if (on) ui.sel.add(it.key); else ui.sel.delete(it.key); } paint(); }, !allOn && vis.some((it) => ui.sel.has(it.key)));
    const left = vis.length - drawn;
    tblWrap.replaceChildren(
      el('table', { class: 'v2-bin-tbl arch past' },
        el('thead', {}, el('tr', {},
          el('th', { class: 'c-cb' }, master), el('th', { text: '세션' }),
          ...(ui.group ? [] : [el('th', { text: '프로젝트' })]),
          el('th', { text: '상태' }), el('th', { text: '마지막' }), el('th', {}))),
        body),
      ...(left > 0 ? [el('button', { class: 'btn-text v2-bin-more', type: 'button', text: `외 ${num(left)}개 더 보기`, onclick: () => { ui.shown += PAGE; paint(); } })] : []),
      ...(!vis.length ? [el('p', { class: 'v2-bin-empty', text: dismissedLoading && !dismissedAt ? '불러오는 중…' : needle || ui.period !== 'all' || ui.scope !== 'all' ? '조건에 맞는 세션이 없어요. 조건이나 기간을 바꿔 보세요.' : '지난 세션이 없어요. 멈췄거나 목록에서 치운 세션이 여기에 보여요.' })] : []));
  };

  const paintAside = () => {
    const box = el('div', { class: 'v2-bin-side' });
    const vis = visible();
    const picked = vis.filter((it) => ui.sel.has(it.key));
    if (picked.length > 1) {
      box.append(el('div', { class: 'v2-bin-side-sum' },
        el('h4', { text: `고른 ${picked.length}개` }),
        el('p', { class: 'd', text: `치운 것 ${picked.filter((it) => it.dismissed).length} · 멈춘 것 ${picked.filter((it) => !it.dismissed).length}` }),
        el('div', { class: 'act' },
          picked.some((it) => it.dismissed) ? el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: '홈 목록으로', onclick: () => void restoreRows(picked.filter((it) => it.dismissed)) }) : null,
          el('button', { class: 'btn-text danger', type: 'button', text: '휴지통으로', onclick: () => void trashRows(picked) }))));
    }
    const it = items.find((x) => x.key === ui.focus) || (picked.length === 1 ? picked[0] : null);
    if (!it) {
      if (!picked.length) box.append(el('p', { class: 'v2-bin-side-hint', text: '줄을 누르면 그 세션의 내용이 여기에 열려요. 이름을 누르면 그 대화를 계속할 수 있어요.' }));
      aside.replaceChildren(box);
      return;
    }
    const detail = el('div', { class: 'v2-bin-side-detail' },
      el('div', { class: 'h' }, sessIcon(), el('b', { text: it.name }), it.dismissed ? el('span', { class: 'tag', text: '치움' }) : null),
      el('p', { class: 'meta', text: `${it.projectId ? projName(data, it.projectId) : NO_PROJECT_NAME} · ${it.stateLabel || '지난 세션'} · 마지막 ${whenMs(Number(it.lastSeen) || 0)}` }));
    detail.append(el('div', { class: 'act' },
      el('a', { class: 'btn btn-ghost btn-sm', href: '#/s/' + encodeURIComponent(it.key), text: '이어서 열기', onclick: () => { dismissedAt = 0; } }),
      it.dismissed ? el('button', { class: 'btn-text', type: 'button', text: '홈 목록으로', onclick: () => void restoreRows([it]) }) : null,
      el('button', { class: 'btn-text danger', type: 'button', text: '휴지통으로', onclick: () => void trashRows([it]) }),
      it.projectId ? el('a', { class: 'btn-text', href: '#/p/' + it.projectId, text: '프로젝트 열기' }) : null));
    box.append(detail);
    aside.replaceChildren(box);
  };

  const paint = () => {
    needle = ui.q.trim().toLowerCase();
    const focused = document.activeElement === search;
    const caret = search.selectionStart;
    if (ui.mode === 'proj') { paintChips(); paintTools(); archivedProjects(tblWrap, barEl, data, changed, aside, paint); return; }
    paintChips(); paintTools(); paintTable(); paintBar(); paintAside();
    if (focused) { search.focus(); try { search.setSelectionRange(caret, caret); } catch { /* search selection is optional */ } }
  };

  const hadFocus = document.activeElement instanceof HTMLElement && document.activeElement.classList.contains('v2-bin-search');
  const pane = host.parentElement, scrollTop = pane?.scrollTop ?? 0;   // 스크롤하는 것은 앱의 자리가 아니라 그것을 담은 칸이다
  host.replaceChildren(el('div', { class: 'v2-center v2-binpage v2-past-page wide' },
    el('div', { class: 'v2-bin-top' },
      el('div', {},
        el('h1', { class: 'v2-title', text: '지난 세션' }),
        el('p', { class: 'v2-desc', text: '멈췄거나 홈 목록에서 치운 세션을 다시 열 수 있어요.' }))),
    el('section', { class: 'v2-bin-sec' }, toolsEl, barEl, tblWrap)));
  paint();
  ensureDismissed(() => { if (host.isConnected) renderPast(host, data, changed, aside); });
  if (hadFocus) { search.focus(); const n = search.value.length; try { search.setSelectionRange(n, n); } catch { /* 일부 브라우저는 search 타입에 거부 */ } }
  if (pane && scrollTop) pane.scrollTop = scrollTop;
}

// ── 같은 화면의 딴 모드: 보관한 프로젝트 ────────────────────────────────────────
//  통째로 치워 둔 프로젝트와 그 아래 세션. 동사는 둘(보관 해제 · 휴지통으로) — 여기엔 파괴 동사가 없다.
//  ⚠ 「아카이브」라는 **자리**는 없앴지만 프로젝트 보관 자체는 그대로다(사이드바 우클릭 ▸ [보관하기]).
//   그 도착지가 이 모드다 — 없애면 보관한 프로젝트를 되돌릴 길이 사라진다.
function archivedProjects(tblWrap: HTMLElement, barEl: HTMLElement, data: V2Data, changed: () => void, aside: HTMLElement, repaint: () => void): void {
  const projs = data.projects.filter((p) => isArchivedProj(p) && !isTrashedProj(p));
  const sessOf = (p: Proj): Sess[] => data.sessions.filter((s) => Number(s.projectId) === p.id && !isTrashedSess(s))
    .sort((a, b) => Number(isLiveSess(b)) - Number(isLiveSess(a)) || b.lastSeen - a.lastSeen);
  const liveOf = (p: Proj): number => sessOf(p).filter(isLiveSess).length;

  const ui = archUi;
  const ids = new Set(projs.map((p) => p.id));
  for (const k of Array.from(ui.sel)) if (!ids.has(k)) ui.sel.delete(k);
  if (ui.focus != null && !ids.has(ui.focus)) ui.focus = null;

  const unarchive = (list: Proj[]): Promise<void> => guard(async () => {
    let done = 0, failed = 0; let why = '';
    for (const p of list) {
      try { await api('/api/ui/v6/projects/' + p.id + '/archive', { method: 'POST', body: JSON.stringify({ archived: false }) }); done++; }
      catch (e: any) { failed++; why = e?.message || String(e); }
    }
    if (!done) { toast('보관을 해제하지 못했어요. ' + (why || '처리된 프로젝트가 없어요'), true); return; }
    toast((list.length === 1 ? `「${list[0].name}」 보관을 해제했어요. 사이드바에 다시 보여요.` : `프로젝트 ${done}개의 보관을 해제했어요.`) + (failed ? ` ${failed}개는 해제하지 못했어요. ${why}` : ''), failed > 0);
    ui.sel.clear(); changed();
  });
  // 휴지통으로 — 어느 화면이든 같은 길(session-actions.trashProjectsFlow, #3778).
  //  종전엔 «잃는 것이 없다 → 확인창 없이 바로» 였는데 그 전제가 이 표에서는 틀렸다: 같은 줄이 「도는 중 n」을 보여 주고,
  //   서버는 그 세션들을 **멈춘다**(stopLive). 멈추는 것은 잃는 것이다 — 확인창이 그 개수를 말하고 묻는다.
  const toTrash = (list: Proj[]): Promise<void> => guard(async () => {
    const done = await trashProjectsFlow(list.map((p) => ({ id: p.id, name: p.name })));
    if (done) { ui.sel.clear(); changed(); }
  });

  const visible = (): Proj[] => projs.slice().sort((a, b) => String(b.archived_at || '').localeCompare(String(a.archived_at || '')));

  const rowOf = (p: Proj): HTMLElement => {
    const ss = sessOf(p); const live = liveOf(p);
    const tr = el('tr', { class: (ui.focus === p.id ? 'focus' : '') },
      el('td', { class: 'c-cb' }, cb(ui.sel.has(p.id), p.name + ' 선택', (on) => { if (on) ui.sel.add(p.id); else ui.sel.delete(p.id); repaint(); })),
      el('td', { class: 'c-name' }, projIcon(),
        el('a', { class: 't', href: '#/p/' + p.id, text: p.name, title: '프로젝트 화면을 엽니다', onclick: (ev: Event) => ev.stopPropagation() }),
        el('span', { class: 'mono', text: `#${p.id}` })),
      el('td', { class: 'c-in' }, live ? dot('busy') : null, el('span', { text: ss.length ? `${ss.length}개${live ? ` · 도는 중 ${live}` : ''}` : '없음' })),
      el('td', { class: 'c-when' }, whenCell(p.archived_at)),
      el('td', { class: 'c-acts' }, el('span', { class: 'acts' },
        el('button', { class: 'btn-text', type: 'button', text: '보관 해제', title: '원래 위치(사이드바, 보드)로 되돌려요', onclick: () => void unarchive([p]) }),
        el('button', { class: 'btn-text danger', type: 'button', text: '휴지통으로', title: '휴지통으로 보내요. 되돌릴 수 있어요', onclick: () => void toTrash([p]) })),
        rowMore(p.name, [
          { label: '열기', icon: 'open', run: () => { location.hash = '#/p/' + p.id; } },
          { label: '보관 해제', icon: 'undo', run: () => void unarchive([p]) },
          { label: '휴지통으로', icon: 'trash', danger: true, run: () => void toTrash([p]) }])));
    tr.addEventListener('click', (ev) => {
      const t = ev.target as HTMLElement;
      if (t.closest('button, input, a')) return;
      ui.focus = ui.focus === p.id ? null : p.id;
      repaint();
    });
    return tr;
  };

  const vis = visible();
  const body = el('tbody', {});
  for (const p of vis) body.append(rowOf(p));
  const allOn = vis.length > 0 && vis.every((p) => ui.sel.has(p.id));
  const master = cb(allOn, '보이는 항목 전체 선택', (on) => { for (const p of vis) { if (on) ui.sel.add(p.id); else ui.sel.delete(p.id); } repaint(); }, !allOn && vis.some((p) => ui.sel.has(p.id)));
  tblWrap.replaceChildren(
    el('table', { class: 'v2-bin-tbl arch' },
      el('thead', {}, el('tr', {},
        el('th', { class: 'c-cb' }, master), el('th', { text: '이름' }), el('th', { text: '세션' }),
        el('th', { text: '보관한 때' }), el('th', {}))),
      body),
    ...(!vis.length ? [el('p', { class: 'v2-bin-empty', text: '보관한 프로젝트가 없어요. 사이드바에서 프로젝트의 메뉴를 열고 [보관]을 고르면 여기에서 볼 수 있어요.' })] : []));

  const picked = vis.filter((p) => ui.sel.has(p.id));
  barEl.hidden = !picked.length;
  replaceKids(barEl, ...(picked.length ? [
    el('span', { class: 'n', text: `${picked.length}개 선택` }),
    el('button', { class: 'btn-text', type: 'button', text: '보관 해제', onclick: () => void unarchive(picked) }),
    el('button', { class: 'btn-text danger', type: 'button', text: '휴지통으로', onclick: () => void toTrash(picked) }),
    el('button', { class: 'btn-text', type: 'button', text: '선택 해제', onclick: () => { ui.sel.clear(); repaint(); } }),
  ] : []));

  const box = el('div', { class: 'v2-bin-side' });
  const p = projs.find((x) => x.id === ui.focus) || (picked.length === 1 ? picked[0] : null);
  if (!p) {
    box.append(el('p', { class: 'v2-bin-side-hint', text: '줄을 누르면 그 프로젝트의 세션이 여기에 열려요.' }));
    aside.replaceChildren(box);
    return;
  }
  const ss = sessOf(p);
  const detail = el('div', { class: 'v2-bin-side-detail' },
    el('div', { class: 'h' }, projIcon(), el('b', { text: p.name }), el('span', { class: 'tag', text: `#${p.id}` })),
    el('p', { class: 'meta', text: `보관 ${when(p.archived_at)} · 세션 ${ss.length}개` }));
  if (ss.length) {
    detail.append(el('h5', { text: '세션' }));
    for (const s of ss.slice(0, 8)) detail.append(sideLi(dot(s.stateKey), sessText(s, p.name).main || s.id, s.stateLabel, '#/s/' + encodeURIComponent(s.id)));
    if (ss.length > 8) detail.append(el('p', { class: 'meta', text: `외 ${ss.length - 8}개` }));
  } else detail.append(el('p', { class: 'meta', text: '이 프로젝트엔 세션이 없어요.' }));
  detail.append(el('div', { class: 'act' },
    el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: '보관 해제', onclick: () => void unarchive([p]) }),
    el('button', { class: 'btn-text danger', type: 'button', text: '휴지통으로', onclick: () => void toTrash([p]) }),
    el('a', { class: 'btn-text', href: '#/p/' + p.id, text: '프로젝트 열기' })));
  box.append(detail);
  aside.replaceChildren(box);
}
