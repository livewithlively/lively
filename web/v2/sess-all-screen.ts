// v2/sess-all-screen.ts — [AI 세션] 전체 목록(#/app/terminal). 지난 세션(apps/builtin/archive)과 같은 원장 표 문법 · 같은 기간 고르개를 쓴다.
import { el, replaceKids, state } from '../core.js';
import { sessText, sidePeople } from './side.js';
import { isMachineOpened, livWorkName, machineOpenedWhy } from '../lib/liv-work.js';   // #5579 — AI · 예약 작업이 연 세션은 「AI가 연 세션」 칩으로만 · 왜 열렸나
import { isMineSess, projName, type Sess, type V2Data } from './views.js';
import type { PastPeriod } from '../lib/past-sess.js';
import { phoneWidth } from '../lib/phone-layout.js';
import { foldWide } from './native-bars.js';
import { mainGroupBy, ownerCounts, selectAllSess, SESS_GROUP_BYS, type SessSort } from '../lib/sess-all.js';   // #4158 — [AI 세션] 전체 목록의 잣대(순수) · #4233 묶기 · 열 머리 정렬
import { sessGroupName, sessScope } from './sess-scope.js';   // #4233 2안 — 묶기 기준 · 고른 카드는 사이드바가 쥐고 여기선 읽기만
import { sessionMenuRows } from './ctx-shell.js';   // #6565 — ⋯ 는 사이드바 세션 줄과 같은 메뉴
import { sessFilterPicks, sessTable, svgI, IC_SEARCH, IC_PLUS } from './sess-table.js';   // #4865 — 세션 표 한 벌(프로젝트 보드 「리스트」 뷰와 같이 쓴다)
import { verdictStands, type SessRowVerdict } from './sess-visibility.js';   // #4158 — 홈 목록에서의 자리(판정은 셸이 홈과 같은 재료로 넘긴다)
import { NO_PROJECT_NAME } from '../lib/proj-none.js';   // #4551 — 프로젝트에 안 붙은 세션 묶음의 이름 한 자리

const PAGE = 50;

// ══════════════════════════════ AI 세션 전체 (#/app/terminal) ══════════════════════════════
//  #4158 — 회의 #3977(2026-09-14) «AI 세션 탭 = 전체 세션 풀스크린 조회» · 액션 아이템 P1-4 «풀스크린 목록, 날짜/사람 필터».
//  ★ #4233 안 A(원준 2026-09-25 «안 A 좋아 · 매니지드까지»): 위키 2판과 같은 구성으로 바꿨다.
//   · 머리 두 줄 — 1행 빵부스러기(AI 세션 / 전체 · 프로젝트), 2행 도구줄(묶기 · 기간 · 사람 · 상태 칩 · 찾기 · ＋ 새 세션). 테두리 상자 없음.
//   · 「지금 볼 것」 카드 줄(내 세션 중 확인 필요 → 작업 완료 → 작업 중 → 대기 중, 최대 4장) → 묶음별 목록(묶음 머리 + 46px 행).
//   · 묶기는 날짜 · 프로젝트 · 사람 · 상태 넷(원준 «날짜 말고 사람으로 묶거나 다른 옵션으로도»). 이름 없는 세션은 묶음마다 한 줄로 접는다.
//   · 행을 누르면 **오른쪽 사이드 피크**에 대화 끝부분이 뜬다(화면 이동 없음). 피크의 입력칸으로 도는 세션에 바로 보낸다.
//     홈으로 가는 길은 피크의 [세션 열기]와 행 두 번 클릭 — 종전 «줄을 누르면 홈에서 연다»(P1-4)를 이 결정이 바꿨다.
//  ★ 이 표가 계속 지키는 셋(#4158):
//   ① **전부** 싣는다 — 도는 것·지난 것·남의 것(프로젝트 공개·초대). 휴지통 것만 뺀다(제 화면이 있다, #1851).
//   ② 홈과 **한 자**다 — 행이 홈 목록에서 어디 있나(목록에 둠·치움)는 셸이 홈 사이드바와 같은 함수로 재어 넘기고(hooks.verdict),
//      치우기는 홈의 × 와 같은 함수로 간다(hooks.onDismiss). 치운 세션은 「치움」 꼬리표를 달고 그대로 선다.
//   ③ 홈에서 여는 길은 홈 사이드바 행과 같은 문(hooks.onOpen ← 셸 openSideRow) 하나뿐이다.
//  ★ #4233 2안(원준 2026-09-25 «2안이 좋아»): 묶기 기준은 **사이드바 머리의 드롭다운**이 고른다(side.ts renderSessions).
//   이 화면 도구줄에는 묶기 단추가 없다. 기준 · 고른 카드 · 고른 줄은 sess-scope.ts 한 자리에서 읽고, 본문 묶음은 mainGroupBy
//   (카드를 안 골랐으면 그 기준, 카드를 골랐으면 프로젝트별, 줄까지 골랐으면 시간별). 빵부스러기가 «AI 세션 / 기준 / 고른 것» 을 적는다.
//  ⚠ 거르기 · 묶기 · 카드 잣대는 lib/sess-all.ts(순수 — scripts/sess-all.test.mjs).
export interface SessAllHooks {
  /** 홈 목록에서의 자리 — **내 세션만** 잰다(남의 것은 null: 치우기도 꼬리표도 없다 — 서버도 주인만 허용한다). */
  verdict: (s: Sess) => SessRowVerdict | null;
  /** 홈에서 연다 — 홈 사이드바 행과 같은 문. 피크의 [세션 열기] · 행 두 번 클릭 · 끝난 세션에 보내기가 부른다. */
  onOpen: (s: Sess) => void;
  /** 홈 목록에서 치우기 — 홈의 × 와 같은 함수(세션은 그대로 돈다). */
  onDismiss: (s: Sess) => void;
  /** 도구줄 [＋ 새 세션] — 사이드바 머리의 ＋ 와 같은 동작(셸 onNewTask). */
  onNew?: () => void;
}

/** 화면 상태 — 모듈 수준인 이유는 pastUi 와 같다(셸의 결이 render 를 통째로 다시 부른다). 기억하지 않는다(페이지 수명). */
const allUi = {
  period: 'all' as PastPeriod, owner: '', state: '', q: '', searching: false,
  /** #5579 — 「AI가 연 세션」 칩. 꺼져 있으면(기본) 사람이 연 세션만, 켜면 AI · 예약 작업이 연 세션만 보인다(lib/sess-all machine 축). */
  machine: false,
  shown: PAGE,
  /** 마지막으로 그린 사이드바 선택(기준 · 카드 · 줄) — 바뀌면 [더 보기]는 처음부터. */
  scopeKey: '',
  /** 접은 묶음(`기준:key`) · 펼친 «이름 없는 세션» 줄(`기준:key`). */
  closed: new Set<string>(), openUntitled: new Set<string>(),
  /** 열 머리로 고른 정렬(null = 기본, 최근 활동 순). 묶는 기준과 따로 논다 — 묶음 안 줄 순서만 바꾼다. */
  sort: null as SessSort | null,
};

//  표 부품(이름 없는 세션 이름 · 상태 칸 · 만든 때 칸 · 아이콘)은 sess-table.ts 로 옮겼다(#4865).

export function renderSessAll(host: HTMLElement, data: V2Data, hooks: SessAllHooks): void {
  const ui = allUi;
  const sc = sessScope();
  const scKey = `${sc.by}|${sc.group ?? ''}|${sc.proj ?? ''}`;
  if (ui.scopeKey !== scKey) { ui.scopeKey = scKey; ui.shown = PAGE; }   // 사이드바에서 다른 걸 골랐으면 [더 보기]는 처음부터
  const mby = mainGroupBy(sc);
  const now = Date.now();
  const people = sidePeople();
  const repaint = (): void => renderSessAll(host, data, hooks);
  const listOf = new Map(data.projects.map((p) => [p.id, p.list_id ?? null]));
  const items = data.sessions.map((s) => {
    const t = sessText(s, projName(data, s.projectId));
    const machine = isMachineOpened(s);
    return {
      s, projectId: s.projectId, trashedAt: s.trashedAt || null, lastSeen: s.lastSeen, stateKey: s.stateKey,
      listId: s.projectId != null ? (listOf.get(s.projectId) ?? null) : null,
      owner: isMineSess(s) ? 'me' : String((s.raw && s.raw.owner) || ''),
      //  #5579 — AI · 예약 작업이 연 세션의 이름은 사이드바와 같은 규칙(«리브 작업 #N» — 기본 이름 «위탁 #N» 은 사람이 읽을 이름이 아니다).
      name: machine && s.task ? livWorkName(s.label, s.task) : (t.main || s.label || s.id), untitled: machine ? false : t.untitled,
      machine,
    };
  });
  const meId = String((state.me && state.me.userId) || '');
  const ownerName = (k: string): string => (k === 'me' ? '나' : (people[k] && people[k].display_name) || k || '알 수 없음');
  const q = { proj: sc.proj, group: sc.group !== null ? { by: sc.by, key: sc.group } : null, period: ui.period, owner: ui.owner, state: ui.state, now, machine: ui.machine };
  const inProj = selectAllSess(items, { ...q, period: 'all', owner: '', state: '' });
  const needle = ui.q.trim().toLowerCase();
  const vis = selectAllSess(items, q).filter((it) => !needle
    || it.name.toLowerCase().includes(needle) || projName(data, it.projectId).toLowerCase().includes(needle));
  //  빵부스러기 — «AI 세션 / 기준 / 고른 것». 고른 것이 없으면 «전체».
  const byLabel = (SESS_GROUP_BYS.find((b) => b.key === sc.by) || SESS_GROUP_BYS[0]).label;
  const pickedProj = sc.proj === null ? '' : (projName(data, sc.proj) || NO_PROJECT_NAME);
  const crumbs = [sc.group !== null ? sessGroupName(sc.by, sc.group, data, ownerName) : '', pickedProj].filter(Boolean);
  const byState = (k: string): number => inProj.filter((it) => it.owner === 'me' && it.stateKey === k).length;
  const open = (s: Sess): void => hooks.onOpen(s);

  // ── 2행 도구줄 — 기간 · 사람 · 상태 칩 · 찾기 · ＋ 새 세션(묶기는 사이드바 머리의 드롭다운) ──
  //  기간 · 사람 · 상태 칩은 sess-table.ts 한 벌(#4865 — 프로젝트 보드 「리스트」 뷰도 같은 것을 쓴다).
  //  #5579 — 「AI가 연 세션」 칩의 수: 지금 걸린 다른 거르개(프로젝트 · 기간 · 사람 · 상태 · 카드) 안에서 AI · 예약 작업이 연 세션 수.
  const machineCount = selectAllSess(items, { ...q, machine: true }).length;
  const picks = sessFilterPicks(ui, { owners: ownerCounts(items, q), ownerName, myStateCount: byState, machineCount, repaint });
  const search = ui.searching || ui.q
    ? el('input', { class: 'v2-sa-q', type: 'search', placeholder: '세션 이름 · 프로젝트 찾기', 'data-pick': 'q', value: ui.q,
        oninput: (e: Event) => { ui.q = (e.target as HTMLInputElement).value; ui.shown = PAGE; repaint(); },
        onkeydown: (e: KeyboardEvent) => { if (e.key === 'Escape') { ui.q = ''; ui.searching = false; repaint(); } } })
    : el('button', { class: 'v2-sa-tb ic', type: 'button', 'aria-label': '찾기', title: '세션 찾기', onclick: () => { ui.searching = true; repaint(); host.querySelector<HTMLElement>('[data-pick="q"]')?.focus(); } }, svgI(IC_SEARCH));
  //  휴대폰(#6920) — 찾기 · 새 세션 · 메뉴는 제목 줄 오른쪽에 선다. 도구 줄에는 거르는 것만 남아 머리가 두 줄이다. 찾는 동안은 찾는 칸이 제목 줄을 쓴다.
  const phone = phoneWidth(host, () => { if (host.querySelector('.v2-sa:not(.v2-wk)')) repaint(); });
  const finding = ui.searching || !!ui.q;
  const acts = [search,
    phone && finding ? el('button', { class: 'v2-sa-cancel', type: 'button', text: '취소', onclick: () => { ui.q = ''; ui.searching = false; repaint(); } }) : null,
    hooks.onNew ? el('button', { class: 'v2-sa-new', type: 'button', title: '새 세션. 홈에서 무엇이든 시키면 열립니다', onclick: () => hooks.onNew?.() },
      svgI(IC_PLUS), el('span', { text: '새 세션' })) : null,
    el('details', { class: 'v2-session-manage-menu' }, el('summary', { 'aria-label': '세션 메뉴', glyph: '···' }), el('a', { href: '#/terminal', text: '세션 관리' }))];
  //  펼친 화면(#6915) — 목록 옆 567폭에 거르개와 단추가 한 줄에 다 서지 못해 찾기 · 새 세션이 화면 밖으로 밀렸다. 단추는 제목 줄로 올린다.
  const actsUp = phone || foldWide();
  const tools = el('div', { class: 'v2-sa-tools' }, ...picks, ...(actsUp ? [] : [el('span', { class: 'sp' }), ...acts]));

  //  「지금 볼 것」 카드 줄은 걷었다(원준 2026-09-27): «AI 세션의 목표는 기존에 만들었던 세션들에 대한 정보를 얻거나
  //   거기로 가는 것이 우선인데, 실행 상태별로 보여주는 것은 이 탭의 취지와 안 맞는다». 상태로 좁히는 길은
  //   도구줄의 상태 칩(확인 필요 · 작업 중)에 남아 있다.

  // ── 묶음별 목록 — 표는 sess-table.ts 한 벌(#4865: 프로젝트 보드 「리스트」 뷰도 같은 함수를 부른다) ──
  const { list, more } = sessTable({
    vis, by: mby, ui, now, cols: sc.proj === null, meId, open,
    projName: (pid) => projName(data, pid ?? null), ownerName, groupLabel: (key) => sessGroupName(mby, key, data, ownerName),
    //  숨기기는 **홈 목록에 서 있는 내 세션**에만 — 안 서 있는 줄에서 «목록에서 숨기기» 는 뜻이 없다(홈의 × 도 선 줄에만 있다).
    menuRows: (it, btn) => { const v = hooks.verdict(it.s); return sessionMenuRows(it.s, btn, v && verdictStands(v) ? () => hooks.onDismiss(it.s) : undefined); },
    rowClass: (it) => (hooks.verdict(it.s) === 'dismissed' ? ' dism' : ''),
    //  #5579 — AI · 예약 작업이 연 세션은 이름 옆에 «왜 열렸나» 한 줄(원준 «그리고 그 세션이 왜 열렸는지»). 치운 꼬리표보다 앞선다 — 이 칩을
    //   켠 사람이 줄마다 알고 싶은 것은 그 세션이 무슨 일로 섰나다.
    rowTag: (it) => (it.machine ? el('span', { class: 'v2-sa-why', text: machineOpenedWhy(it.s), title: machineOpenedWhy(it.s) })
      : hooks.verdict(it.s) === 'dismissed' ? el('span', { class: 'v2-bin-tag', text: '치움', title: '내가 홈 목록에서 치운 세션입니다. 열면 홈 목록에 돌아옵니다' }) : null),
    repaint,
  });
  const empty = ui.machine ? '이 조건에 맞는 AI가 연 세션이 없습니다. 거르기를 풀면 사람이 연 세션으로 돌아갑니다.'
    : !inProj.length
    ? (sc.group === null && sc.proj === null ? '아직 세션이 없습니다. 홈에서 무엇이든 시켜 보세요.' : '고른 묶음에 세션이 없습니다.')
    : '이 조건에 맞는 세션이 없습니다. 기간 · 사람 · 상태를 바꿔 보세요.';

  const hadPick = document.activeElement instanceof HTMLElement && host.contains(document.activeElement) ? (document.activeElement.dataset.pick || '') : '';
  const act = document.activeElement;
  const caret = hadPick && (act instanceof HTMLTextAreaElement || act instanceof HTMLInputElement) ? [act.selectionStart, act.selectionEnd] : null;
  const bodyOld = host.querySelector<HTMLElement>('.v2-sa-body');
  const scrollTop = bodyOld ? bodyOld.scrollTop : 0;
  replaceKids(host, el('div', { class: 'v2-sa' },
    phone ? el('div', { class: 'v2-sa-top' + (finding ? ' finding' : '') },
      ...(finding ? [] : [el('b', { class: 'now', text: crumbs.length ? crumbs[crumbs.length - 1] : '세션 목록' }), el('span', { class: 'desc', text: vis.length.toLocaleString('en-US') }), el('span', { class: 'sp' })]), ...acts)
    : el('div', { class: 'v2-sa-top' },
      el('span', { class: 'crumb', text: '세션 목록' }), el('span', { class: 'sl', text: '/' }),
      el('span', { class: 'crumb k', 'data-by': sc.by, text: byLabel }), el('span', { class: 'sl', text: '/' }),
      ...crumbs.slice(0, -1).flatMap((c) => [el('span', { class: 'crumb', text: c }), el('span', { class: 'sl', text: '/' })]),
      el('b', { class: 'now', text: crumbs.length ? crumbs[crumbs.length - 1] : '전체' }),
      el('span', { class: 'desc', text: vis.length === inProj.length ? `${inProj.length.toLocaleString('ko-KR')}개` : `${vis.length.toLocaleString('ko-KR')}개 표시 · 전체 ${inProj.length.toLocaleString('ko-KR')}` }),
      ...(actsUp ? [el('span', { class: 'sp' }), ...acts] : [])),
    tools,
    el('div', { class: 'v2-sa-body' },
      list,
      more,
      !vis.length ? el('p', { class: 'v2-bin-empty', text: empty }) : null)));
  //  셸의 결(8초)이 통째로 다시 그려도 고르던 칸 · 보던 자리 · 입력 중인 글을 잃지 않게 — 「지난 세션」의 검색칸과 같은 규율.
  if (hadPick) {
    const f = host.querySelector<HTMLElement>(`[data-pick="${hadPick}"]`);
    f?.focus();
    if (f instanceof HTMLTextAreaElement || f instanceof HTMLInputElement) {
      const n = f.value.length;
      const a = caret && caret[0] != null ? Math.min(Number(caret[0]), n) : n;
      const b = caret && caret[1] != null ? Math.min(Number(caret[1]), n) : n;
      try { f.setSelectionRange(a, b); } catch (_) { /* search 입력은 선택 범위를 안 받는 브라우저가 있다 */ }
    }
  }
  const bodyNew = host.querySelector<HTMLElement>('.v2-sa-body');
  if (bodyNew && scrollTop) bodyNew.scrollTop = scrollTop;
}
