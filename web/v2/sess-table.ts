// v2/sess-table.ts — 세션 표 한 벌(#4865): [세션 목록] 앱(sess-all-screen.ts)과 프로젝트 보드 「리스트」 뷰(projects/session-list.ts)가 같이 그린다.
//  원준 2026-10-19 «리스트 뷰는 세션목록 앱 참고해서 제대로» — 종전 보드는 비슷하게 **따로** 그려 진행 상태 아이콘이 묶음마다 서고 결이 깨졌다.
//  그래서 표를 여기 두고 두 화면이 이 함수 하나를 부른다(클래스 · 열 · 정렬 · 접기 · 더 보기가 한 자).
//  ⚠ 이 모듈은 액자(클래식 ?embed=1) 문서에도 실린다 — 셸 화면 전체를 끄는 views.ts · side.ts 를 들이지 마라(sess-merge.ts 만).
//  ⚠ 거르기 · 묶기 · 정렬의 잣대는 lib/sess-all.ts(순수). 여기는 그리기만 한다.
import { el, personFace, sv } from '../core.js';
import { PAST_PERIODS, type PastPeriod } from '../lib/past-sess.js';
import { groupAllSess, nextSessSort, sortAllSess, type AllSessLike, type SessGroupBy, type SessSort, type SessSortKey } from '../lib/sess-all.js';
import { NO_PROJECT_NAME } from '../lib/proj-none.js';
import { SESS_STATES } from '../session-status.js';
import { projIcon, sessDot, sessIcon, whenMs } from './bin-rows.js';
import { showRowMenu, type CtxRow } from './ctx-menu.js';
import { dotCls, type Sess } from './sess-merge.js';

/** 표의 한 줄 — 거르기 잣대(AllSessLike) + 그릴 글. 부르는 쪽이 sessNameFace 로 이름을 정해 넘긴다. */
export interface SessTableItem extends AllSessLike {
  s: Sess; name: string; untitled: boolean;
  /** 세션이 아니라 **프로젝트 한 줄**(프로젝트 보드 리스트 뷰 — 원준 2026-10-21 «프로젝트 탭인데 세션마다 한 행을 구성하게 하면 안되지»).
   *  이 줄의 s 는 자리채움이다 — 표는 s 를 읽지 않고 이 값과 name · lastSeen 을 쓴다.
   *  rank: 「상태」 열 정렬 순위(프로젝트 상태). sess: 「세션」 열 — 내가 볼 수 있는 세션 중 가장 급한 상태와 그 수(없으면 n 0). */
  pj?: { id: number; status: string; /** 상태 그림(진행 고리 · 체크) — 휴대폰 줄의 앞자리. */ mark?: () => Node; made: number; rank?: number; sess?: { n: number; key: string; label: string } | null };
}
/** 표가 쥐는 화면 상태 — 부르는 쪽이 모듈 수준으로 들고 있다(통째로 다시 그려도 남게). */
export interface SessTableUi { shown: number; closed: Set<string>; openUntitled: Set<string>; sort: SessSort | null;
  /** #5630 — groupCap 을 넘겨 끝까지 편 묶음(`${by}:${key}`). */
  expanded?: Set<string>;
  /** #5630 — «처음부터 접어 둔» 묶음 중 사람이 아직 손대지 않은 것. 그런 묶음이 화면의 유일한 묶음이면 펴서 그린다
   *  (머리 한 줄만 서서 빈 화면처럼 보이지 않게). 사람이 머리를 누르면 여기서 빠지고 그 뒤로는 closed 만 따른다. */
  softClosed?: Set<string> }
export const SESS_TABLE_PAGE = 50;


const HARNESS_NAME: Record<string, string> = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini', cursor: 'Cursor', grok: 'Grok', opencode: 'OpenCode', antigravity: 'Antigravity', shell: '셸' };
export const harnessName = (s: Sess): string => {
  const h = String((s.raw && s.raw.harness) || '').toLowerCase();
  return HARNESS_NAME[h] || (h ? h[0].toUpperCase() + h.slice(1) : '');
};
export const stateRank = (k: string): number => (SESS_STATES[k] ? SESS_STATES[k].rank : 99);
/** 상태 표시 — 눈에 띄어야 할 셋(확인 필요 · 작업 완료 · 작업 중)은 알약, 나머지는 점 + 흐린 글. */
//  Emil 안 14 — 직전에 그린 상태를 세션마다 기억해, 바뀐 판에만 이전 글자를 한 겹 남긴다(표는 통째로 새로 그리므로 노드가 기억하지 못한다).
const shownState = new Map<string, { k: string; label: string }>();
function stateCell(s: Sess): HTMLElement {
  const label = s.stateLabel || '지난 세션'; const prev = shownState.get(s.id);
  shownState.set(s.id, { k: s.stateKey, label });
  return stateFace(s.stateKey, label, prev && prev.k !== s.stateKey ? prev : null);
}
/** 상태 글자 — was 가 있으면(방금 바뀜) 이전 글자를 같은 자리에 한 겹 두었다가 다 나가면 뗀다(Emil 안 14, 47-v2-rail .v2-st). */
export function stateText(label: string, was: { k: string; label: string } | null): HTMLElement {
  const ghost = was ? el('span', { class: 'was', 'data-was': was.k, 'aria-hidden': 'true', text: was.label }) as HTMLElement : null;
  ghost?.addEventListener('animationend', () => ghost.remove());
  return el('span', { class: 'v2-st' + (was ? ' chg' : '') }, ghost, el('span', { class: 'in', text: label }));
}
function stateFace(k: string, label: string, was: { k: string; label: string } | null = null): HTMLElement {
  if (k === 'waiting' || k === 'done' || k === 'busy') return el('span', { class: 'v2-sa-st ' + dotCls(k) }, sessDot(k), stateText(label, was));
  return el('span', { class: 'v2-sa-st quiet' }, sessDot(k), stateText(label, was));
}
/** 「만든 때」 칸 — 오늘 것은 시:분, 그 밖은 월/일 시:분. **마지막 활동(상대 표기)과 눈으로 갈리게** 절대 시각으로 적는다
 *  (#4233, 원준 2026-09-26 «기존의 시각은 구분되게 이름 변경»). 모르면 빈 칸으로 둔다 — 「방금」 으로 꾸미지 않는다. */
function madeCell(ms: number): HTMLElement {
  if (!ms || !Number.isFinite(ms)) return el('span', { class: 'm none', text: '' });
  const d = new Date(ms);
  const p2 = (n: number): string => String(n).padStart(2, '0');
  const hm = `${p2(d.getHours())}:${p2(d.getMinutes())}`;
  const today = new Date();
  const sameDay = d.getFullYear() === today.getFullYear() && d.getMonth() === today.getMonth() && d.getDate() === today.getDate();
  return el('span', { class: 'm', text: sameDay ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`, title: d.toLocaleString() });
}
export const svgI = (d: string, cls = 'v2-sa-ic'): SVGElement => sv('svg', { viewBox: '0 0 24 24', class: cls, 'aria-hidden': 'true' }, sv('path', { d }));
export const IC_SEARCH = 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z M21 21l-4.3-4.3';
const IC_CHEV = 'M6 9l6 6 6-6';
const IC_UP = 'M18 15l-6-6-6 6';
const IC_MORE = 'M5 12h.01 M12 12h.01 M19 12h.01';
export const IC_PLUS = 'M12 5v14 M5 12h14';

// ── 도구줄의 거르개 셋 — 기간 · 사람 · 상태 칩. [세션 목록] 과 보드 리스트 뷰가 같은 것을 쓴다. ──
export interface SessPickUi { period: PastPeriod; owner: string; state: string;
  /** #5579 — 「AI가 연 세션」 칩이 켜졌나(lib/sess-all AllSessQuery.machine). 이 칩을 안 쓰는 자리(프로젝트 보드)는 없다. */
  machine?: boolean }
/** 「사람」 고르기에서 «AI가 연 세션» 을 가리키는 값 — 실제 사람 키(멤버 id · 'me')와 겹치지 않는 글자. */
const AI_OPENED = '*ai';
export function sessFilterPicks(ui: SessPickUi & { shown: number }, o: {
  owners: Array<{ key: string; n: number }>;
  ownerName: (k: string) => string;
  /** 내 세션 중 그 상태 수(칩 숫자). */
  myStateCount: (k: string) => number;
  /** #5579 — 지금 걸린 다른 거르개 안에서 AI · 예약 작업이 연 세션 수. 없으면 「AI가 연 세션」 칩을 안 그린다(프로젝트 보드). */
  machineCount?: number;
  repaint: () => void;
}): Array<HTMLElement | null> {
  //  휴대폰(#6920) — 아무것도 고르지 않은 칸은 «기간» «사람» 두 글자로 줄여, 상태 칩까지 한 줄에 선다. 고르면 그 값이 보인다.
  //   넓은 창에서는 껍데기를 스타일이 걷는다(91-controls.css). 그릴 때 폭을 재면, 틀이 아직 좁을 때 그린 컴퓨터 화면에 두 글자가 남는다.
  const pick = (sel: HTMLSelectElement, name: string): HTMLElement => {
    const now = sel.selectedOptions[0]?.textContent || name;
    return el('span', { class: 'v2-sa-pickw' + (sel.selectedIndex > 0 ? ' set' : '') }, el('span', { class: 't', 'aria-hidden': 'true', text: sel.selectedIndex > 0 ? now : name }), svgI(IC_CHEV, 'v2-sa-ic sm'), sel);
  };
  const period = el('select', { class: 'v2-sa-pick', 'aria-label': '기간', 'data-pick': 'period',
    onchange: (e: Event) => { ui.period = (e.target as HTMLSelectElement).value as PastPeriod; ui.shown = SESS_TABLE_PAGE; o.repaint(); } },
    ...PAST_PERIODS.map((p) => el('option', { value: p.key, text: p.label }))) as HTMLSelectElement;
  period.value = ui.period;
  const who = el('select', { class: 'v2-sa-pick', 'aria-label': '사람', 'data-pick': 'owner',
    onchange: (e: Event) => {
      const v = (e.target as HTMLSelectElement).value;
      if (v === AI_OPENED) { ui.machine = true; ui.owner = ''; } else { if (ui.machine && !ui.owner) ui.machine = false; ui.owner = v; }
      ui.shown = SESS_TABLE_PAGE; o.repaint(); } },
    el('option', { value: '', text: '모든 사람' }),
    ...o.owners.map((x) => el('option', { value: x.key, text: `${o.ownerName(x.key)} ${x.n}` })),
    //  휴대폰(#6920) — 「AI가 연 세션」 칩까지 세우면 도구가 세 줄이 되어, 칩 대신 이 고르기의 마지막 줄로 켠다(칩은 91-controls.css 가 걷는다).
    o.machineCount || ui.machine ? el('option', { value: AI_OPENED, text: `AI가 연 세션 ${(o.machineCount || 0).toLocaleString('en-US')}` }) : null) as HTMLSelectElement;
  who.value = ui.machine && !ui.owner ? AI_OPENED : ui.owner;
  const chip = (key: string, label: string, cls: string): HTMLElement | null => {
    const n = o.myStateCount(key);
    if (!n && ui.state !== key) return null;
    const on = ui.state === key;
    return el('button', { class: `v2-sa-chip ${cls}${on ? ' on' : ''}`, type: 'button', 'aria-pressed': String(on),
      title: on ? '거르기를 풉니다' : `내 세션 중 ${label}만 봅니다`,
      onclick: () => { ui.state = on ? '' : key; ui.shown = SESS_TABLE_PAGE; o.repaint(); } }, el('span', { text: `${label} ${n}` }));
  };
  //  #5579 — 「AI가 연 세션」: 세션 안의 AI(위탁)나 예약 작업이 연 세션은 기본 보기에 없고 이 칩을 켜야 보인다(원준 «특별히 원할 때만 접근»).
  //   0개면 칩도 없다 — 상태 칩과 같은 규율(켜 둔 채 0 이 되면 끌 길이 있어야 하니 남긴다).
  const machine = o.machineCount === undefined ? null : (() => {
    const on = !!ui.machine;
    if (!o.machineCount && !on) return null;
    return el('button', { class: `v2-sa-chip mach${on ? ' on' : ''}`, type: 'button', 'aria-pressed': String(on), 'data-pick': 'machine',
      title: on ? '사람이 연 세션으로 돌아갑니다' : '세션 안의 AI나 예약 작업이 연 세션만 봅니다',
      onclick: () => { ui.machine = !on; ui.shown = SESS_TABLE_PAGE; o.repaint(); } }, el('span', { text: `AI가 연 세션 ${(o.machineCount || 0).toLocaleString('en-US')}` }));
  })();
  return [pick(period, '기간'), pick(who, '사람'), chip('waiting', '확인 필요', 'warn'), chip('busy', '작업 중', 'blue'), machine];
}

export interface SessTableOpts<T extends SessTableItem> {
  /** 이미 거른 줄(최근 순). */
  vis: T[];
  /** 묶는 기준 — 'none' 이면 묶음 머리 없이 한 목록. */
  by: SessGroupBy;
  ui: SessTableUi;
  now: number;
  /** 「프로젝트」 열을 둘까 — 한 프로젝트만 보는 자리면 겹치므로 뺀다. */
  cols: boolean;
  projName: (pid: number | null | undefined) => string;
  ownerName: (k: string) => string;
  groupLabel: (key: string) => string;
  meId: string;
  /** 줄을 누르면 연다. */
  open: (s: Sess) => void;
  /** 프로젝트 줄(it.pj)을 누르면 연다 — 프로젝트 줄을 넣는 쪽만 준다. */
  openProj?: (it: T) => void;
  /** 첫 열 머리 글 — 기본 「세션」. */
  nameHead?: string;
  /** 둘째 열(「프로젝트」) 머리 글 — 프로젝트 줄만 그리는 자리는 이 칸에 세션 요약을 넣고 「세션」 으로 부른다. */
  projHead?: string;
  /** ⋯ 메뉴의 행 전부(#6565) — 우클릭도 같은 것을 띄운다. 비면 ⋯ 를 안 세운다. btn 은 메뉴 옆에 설 창의 자리. */
  menuRows?: (it: T, btn: HTMLElement) => CtxRow[];
  /** 줄에 붙는 클래스 · 이름 뒤 꼬리표(예: 「치움」). */
  rowClass?: (it: T) => string;
  rowTag?: (it: T) => HTMLElement | null;
  /** #5630 — 프로젝트 줄의 「사람」 칸을 부르는 쪽이 그린다(리드 + 함께 얼굴 묶음). 주면 그 칸이 이름 바로 다음(둘째 열)으로 올라오고 넓어진다. */
  peopleCell?: (it: T) => HTMLElement | null;
  /** #5630 — 묶음마다 처음 몇 줄만(넘치면 묶음 끝에 «N개 더»). 관계 묶음(초대받은 · 내가 만든 · 그 밖)이 한 화면에 다 서게 —
   *  없으면 첫 묶음이 쪽(50줄)을 다 먹어 둘째 묶음 머리가 첫 화면에 안 선다. */
  groupCap?: number;
  /** #5630 — 묶음 머리 개수 뒤 흐린 설명 한 줄(관계 묶음이 «무엇이 여기 드나» 를 말한다). */
  groupHint?: (key: string) => string;
  repaint: () => void;
}

/** 휴대폰의 줄 앞자리(#6920) — 줄마다 똑같은 세션 · 과녁 그림 대신 상태를 그 자리에 세운다. 상태 글자 칸이 빠져 제목이 그만큼 길게 선다.
 *  넓은 창에서는 91-controls.css 가 걷는다(그 창에는 상태 칸이 따로 있다). */
const leadMark = (label: string, mark: Node | null): HTMLElement => el('span', { class: 'c-lead', role: 'img', 'aria-label': label, title: label }, mark);

/** 세션 표 — 열 머리 한 줄(붙어 있음 · 누르면 정렬) + 묶음 머리(이름 · 개수 · 접기) + 46px 행 + «이름 없는 세션» 접기 + [더 보기].
 *  돌려주는 list 는 `.v2-sa-list`, more 는 [외 N개 더 보기](없으면 null). */
export function sessTable<T extends SessTableItem>(o: SessTableOpts<T>): { list: HTMLElement; more: HTMLElement | null } {
  const { ui, by, vis, cols } = o;
  //  열 머리는 **표 맨 위 한 줄**뿐이다(#4233, 원준 2026-09-26 «리스트별로 묶으면 묶음마다 열 제목이 화면 절반»).
  //   클릭업 리스트 뷰와 같게 머리를 하나만 두고 **붙여 둔다**(sticky). 묶음 머리줄은 이름과 개수만 든다.
  //  ★ 열 머리를 누르면 그 열로 정렬한다(원준 2026-09-27 «클릭업 참고»). 오름차순 → 내림차순 → 기본.
  //   ⚠ 묶는 기준은 **건드리지 않는다** — 묶음의 순서·구성은 그대로 두고 묶음 안 줄만 다시 센다.
  const hc = (key: SessSortKey, label: string): HTMLElement => {
    const on = ui.sort && ui.sort.key === key ? ui.sort : null;
    return el('button', { class: `hc hc-${key}` + (on ? ' on' : ''), type: 'button',
      'aria-sort': on ? (on.dir === 'asc' ? 'ascending' : 'descending') : 'none',
      title: on ? (on.dir === 'asc' ? `${label} 오름차순. 다시 누르면 내림차순` : `${label} 내림차순. 다시 누르면 기본 순서로`) : `${label} 순으로 묶음 안 줄을 정렬합니다`,
      onclick: () => { ui.sort = nextSessSort(ui.sort, key); ui.shown = SESS_TABLE_PAGE; o.repaint(); } },
      el('span', { text: label }),
      on ? svgI(on.dir === 'asc' ? IC_UP : IC_CHEV, 'v2-sa-ic sm') : null);
  };
  //  #5630 사람 칸 격상 — peopleCell 을 주면 「사람」 이 이름 바로 다음 열로 오고(.pp 격자), 리드 + 함께가 이름과 함께 읽힌다.
  const pp = !!o.peopleCell;
  const tableHead = (): HTMLElement => el('div', { class: 'v2-sa-head' + (cols ? '' : ' np') + (pp ? ' pp' : '') },
    hc('name', o.nameHead || '세션'),
    ...(pp ? [hc('owner', '사람')] : []),
    ...(cols ? [hc('proj', o.projHead || '프로젝트')] : []),
    hc('state', '상태'), ...(pp ? [] : [hc('owner', '사람')]),
    hc('made', '생성 시각'), hc('seen', '마지막 활동'), el('span', {}));
  const rowOf = (it: T): HTMLElement => (it.pj ? projRowOf(it, it.pj) : sessRowOf(it));
  const moreBtn = (it: T, title: string): HTMLElement | null => (o.menuRows ? el('button', { class: 'v2-sa-more', type: 'button', 'aria-label': '더 보기', title: '더 보기',
    onclick: (ev: MouseEvent) => {
      ev.stopPropagation();
      const btn = ev.currentTarget as HTMLElement;
      showRowMenu(btn, o.menuRows!(it, btn), { title });
    } }, svgI(IC_MORE)) : null);
  //  프로젝트 줄 — 세션 줄과 같은 칸에 프로젝트 것을 넣는다: 이름(과녁) · 프로젝트 칸 비움(이름과 겹친다) · 상태 = 프로젝트 상태 · 사람 = 만든 사람.
  const projRowOf = (it: T, pj: NonNullable<SessTableItem['pj']>): HTMLElement => {
    const go = (): void => { if (o.openProj) o.openProj(it); };
    const href = '#/projects2/p/' + pj.id;
    const more = moreBtn(it, it.name);
    const who = o.peopleCell
      ? el('div', { class: 'c-who c-ppl' }, o.peopleCell(it))
      : el('div', { class: 'c-who' }, it.owner ? personFace(it.owner === 'me' ? o.meId : it.owner, 'v2-sall-face', o.ownerName(it.owner)) : null);
    const row = el('div', { class: 'v2-sa-row pj' + (cols ? '' : ' np') + (pp ? ' pp' : '') + (o.rowClass ? o.rowClass(it) : ''),
      role: 'button', tabindex: '0', 'data-pid': String(pj.id) },
      el('div', { class: 'c-name' }, leadMark(pj.status, pj.mark ? pj.mark() : projIcon(true)), projIcon(true),
        el('a', { class: 't', href, text: it.name, onclick: (ev: MouseEvent) => { if (ev.metaKey || ev.ctrlKey || ev.shiftKey) return; ev.preventDefault(); ev.stopPropagation(); go(); } }),
        o.rowTag ? o.rowTag(it) : null),
      pp ? who : null,
      cols ? sessSumCell(pj.sess) : null,
      el('div', { class: 'c-kind' }, el('span', { class: 'v2-sa-st quiet' }, el('span', { text: pj.status }))),
      pp ? null : who,
      el('div', { class: 'c-made' }, madeCell(pj.made)),
      el('div', { class: 'c-when' }, el('span', { class: 'm', text: whenMs(Number(it.lastSeen) || 0), title: it.lastSeen ? new Date(Number(it.lastSeen)).toLocaleString() : '' })),
      el('div', { class: 'c-acts' }, more));
    row.addEventListener('click', (ev) => { if ((ev.target as HTMLElement).closest('button, a, input, select')) return; go(); });
    row.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && ev.target === row) { ev.preventDefault(); go(); } });
    return row;
  };
  //  「세션」 칸 — 가장 급한 상태 하나 + 수. 볼 세션이 없으면 흐린 «—»(남의 세션은 초대받은 것만 보인다 — 0 이 «세션 없음» 은 아니다).
  const sessSumCell = (ss: NonNullable<SessTableItem['pj']>['sess']): HTMLElement => (ss && ss.n
    ? el('div', { class: 'c-proj c-sess' }, stateFace(ss.key, ss.label || '지난 세션'), ss.n > 1 ? el('span', { class: 'n', text: `외 ${ss.n - 1}` }) : null)
    : el('div', { class: 'c-proj none' }, ss ? el('span', { class: 'm', text: '—' }) : null));
  const sessRowOf = (it: T): HTMLElement => {
    const s = it.s;
    //  ⌘/Ctrl/Shift+클릭은 브라우저 몫으로 둔다(새 창·새 탭) — 셸 안 링크의 관례(main.ts bindAltOpen 머리말)와 같다.
    const nameClick = (ev: MouseEvent): void => {
      if (ev.metaKey || ev.ctrlKey || ev.shiftKey) return;
      ev.preventDefault(); ev.stopPropagation(); o.open(s);
    };
    const more = moreBtn(it, it.untitled ? '이름 없는 세션' : it.name);
    const pn = o.projName(s.projectId);
    const row = el('div', { class: 'v2-sa-row' + (cols ? '' : ' np') + (o.rowClass ? o.rowClass(it) : ''),
      role: 'button', tabindex: '0', 'data-sid': s.id },
      el('div', { class: 'c-name' }, leadMark(s.stateLabel || '지난 세션', sessDot(s.stateKey)), sessIcon(),
        el('a', { class: 't' + (it.untitled ? ' un' : ''), href: '#/s/' + encodeURIComponent(s.id), text: it.untitled ? `이름 없는 세션 · ${harnessName(s)}` : it.name, onclick: nameClick }),
        o.rowTag ? o.rowTag(it) : null),
      cols ? el('div', { class: 'c-proj' + (s.projectId ? '' : ' none') }, projIcon(!!s.projectId), el('span', { text: pn || NO_PROJECT_NAME })) : null,
      el('div', { class: 'c-kind' }, stateCell(s)),
      el('div', { class: 'c-who' }, personFace(it.owner === 'me' ? o.meId : it.owner, 'v2-sall-face', o.ownerName(it.owner))),
      el('div', { class: 'c-made' }, madeCell(Number(s.createdAt) || 0)),
      el('div', { class: 'c-when' }, el('span', { class: 'm', text: whenMs(Number(s.lastSeen) || 0), title: s.lastSeen ? new Date(Number(s.lastSeen)).toLocaleString() : '' })),
      el('div', { class: 'c-acts' }, more));
    //  #4233(원준 2026-09-26 «사이드 피크 개념 그냥 없애자») — 한 번 누르면 바로 그 세션을 연다.
    row.addEventListener('click', (ev) => { if ((ev.target as HTMLElement).closest('button, a, input, select')) return; o.open(s); });
    row.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && ev.target === row) { ev.preventDefault(); o.open(s); } });
    return row;
  };
  const list = el('div', { class: 'v2-sa-list', 'aria-label': '세션 목록' });
  //  정렬이 읽는 값 — 표에 그려진 그 글자여야 사람이 «이 열 기준» 을 눈으로 확인할 수 있다.
  //  프로젝트 줄의 「세션」 열은 급한 상태 순 → 많은 순으로 선다(글자 비교라 순위·수를 자릿수 맞춘 글로 만든다 · 세션 없음 '~' 은 맨 뒤).
  const sessSort = (ss: NonNullable<SessTableItem['pj']>['sess']): string => (ss && ss.n
    ? String(stateRank(ss.key)).padStart(3, '0') + String(9999 - Math.min(ss.n, 9999)).padStart(4, '0') : '~');
  const sortFields = (it: T) => ({ name: it.name, proj: it.pj && it.pj.sess !== undefined ? sessSort(it.pj.sess) : o.projName(it.projectId) || '', owner: o.ownerName(it.owner),
    rank: it.pj && it.pj.rank != null ? it.pj.rank : stateRank(String(it.stateKey || '')), made: it.pj ? it.pj.made : Number(it.s.createdAt) || 0, seen: Number(it.lastSeen) || 0 });
  const ordered = (rs: readonly T[]): T[] => sortAllSess(rs, ui.sort, sortFields);
  const groups = by === 'none' ? [] : groupAllSess(vis, by, o.now, stateRank);
  const capOf = (gk: string): number => (o.groupCap && !(ui.expanded && ui.expanded.has(gk)) ? o.groupCap : Infinity);
  //  [더 보기]의 «외 N개» — 쪽수 때문에 못 그린 줄만 센다. 접은 묶음 · 접은 «이름 없는 세션» 은 더 보기로 나오지 않으니 빼고 센다.
  const isClosed = (gk: string): boolean => ui.closed.has(gk) && !(groups.length === 1 && !!ui.softClosed && ui.softClosed.has(gk));
  const reachable = by === 'none' ? vis.length : groups.reduce((n, g) => {
    const gk = `${by}:${g.key}`;
    if (isClosed(gk)) return n;
    const un = g.rows.filter((it) => it.untitled).length;
    const named = Math.min(g.rows.length - un, capOf(gk));
    return n + named + (ui.openUntitled.has(gk) ? un : 0);
  }, 0);
  let budget = ui.shown;
  let drawn = 0;
  //  묶지 않음 — 묶음 머리 없이 열 머리 한 줄, 이름 없는 세션도 접지 않고 전부 최근 순(«완전 raw 한 전체보기»).
  if (vis.length) list.append(tableHead());
  if (by === 'none' && vis.length) {
    for (const it of ordered(vis)) { if (budget-- <= 0) break; list.append(rowOf(it)); drawn++; }
  }
  for (const g of groups) {
    if (budget <= 0) break;
    const gk = `${by}:${g.key}`;
    const closed = isClosed(gk);
    list.append(el('div', { class: 'v2-sa-gh plain' + (pp ? ' pp' : '') + (by === 'rel' ? ' rel rel-' + g.key : '') },
      el('button', { class: 'l', type: 'button', 'aria-expanded': String(!closed), onclick: () => { if (closed) ui.closed.delete(gk); else ui.closed.add(gk); if (ui.softClosed) ui.softClosed.delete(gk); o.repaint(); } },
        el('span', { class: 'car' + (closed ? ' shut' : '') }, svgI(IC_CHEV, 'v2-sa-ic sm')),
        el('span', { class: 'pill', text: o.groupLabel(g.key) }), el('span', { class: 'n', text: g.rows.length.toLocaleString('en-US') }),
        o.groupHint ? el('span', { class: 'hint', text: o.groupHint(g.key) }) : null)));
    if (closed) continue;
    const rows = ordered(g.rows);
    const named = rows.filter((it) => !it.untitled);
    const unnamed = rows.filter((it) => it.untitled);
    const cap = capOf(gk);
    let k = 0;
    for (const it of named) { if (k >= cap || budget-- <= 0) break; list.append(rowOf(it)); drawn++; k++; }
    //  #5630 묶음 끝 «N개 더» / «접기» — 이 묶음만 편다(쪽 [더 보기]와 따로).
    if (o.groupCap && named.length > o.groupCap && budget > 0) {
      const open = !!(ui.expanded && ui.expanded.has(gk));
      list.append(el('button', { class: 'v2-sa-fold v2-sa-gmore', type: 'button', 'aria-expanded': String(open),
        onclick: () => { ui.expanded = ui.expanded || new Set(); if (open) ui.expanded.delete(gk); else ui.expanded.add(gk); o.repaint(); } },
        el('span', { class: 'car' + (open ? '' : ' shut') }, svgI(IC_CHEV, 'v2-sa-ic sm')),
        el('span', { text: open ? '접기' : `${o.groupLabel(g.key)} ${named.length - o.groupCap}개 더 보기` })));
    }
    if (unnamed.length && budget > 0) {
      const uOpen = ui.openUntitled.has(gk);
      const hs = [...new Set(unnamed.map((it) => harnessName(it.s)).filter(Boolean))].join(' · ');
      list.append(el('button', { class: 'v2-sa-fold', type: 'button', 'aria-expanded': String(uOpen),
        onclick: () => { if (uOpen) ui.openUntitled.delete(gk); else ui.openUntitled.add(gk); o.repaint(); } },
        el('span', { class: 'car' + (uOpen ? '' : ' shut') }, svgI(IC_CHEV, 'v2-sa-ic sm')),
        el('span', { text: `이름 없는 세션 ${unnamed.length}개${hs ? ' · ' + hs : ''}` })));
      if (uOpen) for (const it of unnamed) { if (budget-- <= 0) break; list.append(rowOf(it)); drawn++; }
    }
  }
  const left = Math.max(0, reachable - drawn);
  const more = left > 0 ? el('button', { class: 'btn-text v2-bin-more', type: 'button', text: `외 ${left.toLocaleString('ko-KR')}개 더 보기`, onclick: () => { ui.shown += SESS_TABLE_PAGE; o.repaint(); } }) : null;
  return { list, more };
}
