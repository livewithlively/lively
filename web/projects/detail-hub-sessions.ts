// projects/detail-hub-sessions.ts — 허브 «세션» 위젯(#4135 5판 · #5630 2026-11-22 원준 «세션 목록은 보여줘야 — 회수된 것 포함, 누르면 다시 실행»).
//  ★ 격자 위젯(#5630) = **한 목록**: 도는 세션(확인 필요 → 작업 완료 → 작업 중 → 대기) 다음 «지난 세션»(꺼진 박스 · 기록만 남은 것, 최근 순).
//    줄 = 점 · 이름(3칸이면 하던 일 한 줄) · 태스크(2칸+) · 상태(2칸+) · 얼굴 · 때(2칸+) · 단추 하나 — 도는 것 [입장](확인 필요면 [답하기]),
//    지난 것은 [다시 실행](내 것 — 세션 화면이 도착하자마자 되살린다 #1820) / [기록 보기](남의 것). 도구 줄 · 옆 칸은 「크게 열기」 모달에만.
//  아래 크기별 설명은 모달과 종전 판의 것이다.
//  줄 = 상태 점 · 이름 · 태스크 칩(이름 바로 뒤, 2칸 이상) · [입장|열기]·[태스크에 붙이기](이름 뒤 — 다른 열을 가리지 않는다) · 상태 · 사람(2칸+) · 마지막 활동(3칸).
//   1×1  지금 볼 세션 하나(확인 필요 → 작업 완료 → 작업 중 순) + 마지막 줄 + [입장], 그 아래 한 줄 더
//   1×N  «사용 중»·«최근» 묶음, 상태 열 하나
//   2×1 · 3×1  «세션» 한 묶음
//   2×2+ 도구 줄(묶기 · 상태 · 사람) + «태스크에 붙은 세션»·«태스크 없는 세션»
//   3×2+ 왼쪽 목록 + 오른쪽 «고른 세션»(태스크 · 사람·노드 · 상태 · 마지막 몇 턴 · [입장해서 답하기][세션 기록])
//  상태 어휘는 web/session-status.ts 한 벌(확인 필요 · 작업 완료 · 작업 중 · 대기 중 · 오프라인 · 셸 · 중단됨 · 메모리 부족 · 종료됨).
//  «태스크에 붙이기» = POST /v6/projects/:id/sessions/:sid/task {taskId}(세션 = 태스크 #4084 의 잇기 규칙 그대로).
import { api, el, personFace, relTime, toast } from '../core.js';
import { pjvPopover } from './popover.js';
import { type CtxRow, type Fill, type SessView, SEP, absUrl, btn, copyRow, emptyNote, footText, hubCtx, hubIcon, lastTurns, enterSession, openRouteRow, sessDot, sessView } from './detail-hub-kit.js';
import { type SessionGroupDef, nodeLabel, orderHubSessions, sessionGroupsFor, sessionIsPast, sessionLastActivity, sessionTaskIndex, sortSessions } from './detail-hub-model.js';

// 2칸 이상 도구 줄의 필터·묶기 — 페이지 안에서만 산다(프로젝트별).
const TOOLS: Map<number, { group: 'task' | 'state'; state: string; person: string; picked: string }> = new Map();
const toolsOf = (pid: number) => { let t = TOOLS.get(pid); if (!t) { t = { group: 'task', state: '', person: '', picked: '' }; TOOLS.set(pid, t); } return t; };

const STATE_FILTERS: Array<[string, string]> = [['', '전체'], ['waiting', '확인 필요'], ['busy', '작업 중'], ['done', '작업 완료'], ['idle', '대기 중'], ['off', '끝남·오프라인']];
const stateMatch = (v: SessView, filter: string): boolean => !filter ? true : filter === 'off' ? !v.live : v.key === filter;

export const fillSessions: Fill = (ctx, f, body, foot, sub, acts) => {
  const { o, P, pid } = ctx;
  const w = f.w, h = f.h;
  const modal = !!f.modal;   // 모달 — 모든 세션 · 두 줄짜리 줄(이름 / 도는 자리 · 태스크) + 상태·사람·마지막 활동 열 · 넓은 옆 칸(마지막 열 턴 · 세션 id · 만든 때)
  const phone = modal && ctx.narrow;   // 좁은 화면의 모달 — 열은 상태 · 얼굴 둘(나머지는 줄 둘째 줄과 아래 «고른 세션»)
  const tools = toolsOf(pid);
  const taskIdx = sessionTaskIndex(P.tasks || []);
  const hasTask = (s: any) => taskIdx.has(String(s.id));
  const openTasks: any[] = (P.tasks || []).filter((t: any) => t.status !== 'done');
  const memberName = ctx.memberName;
  const newBtn = () => btn('＋ 새 세션', 'btn-ghost', () => { if (o.newSession) o.newSession(); else ctx.openTool('sessions'); });
  const logBtn = () => btn('세션 기록', 'btn-ghost', () => { if (o.sessionLog) o.sessionLog(); else ctx.openTool('sessions'); });

  body.append(el('div', { class: 'pjh-stat', text: '세션을 불러오는 중' }));
  ctx.D.sessions().then((raw: any[]) => {
    body.replaceChildren();
    const now = Date.now();
    const views = new Map<string, SessView>();
    const V = (s: any): SessView => { let v = views.get(s.id); if (!v) { v = sessView(s, now); views.set(s.id, v); } return v; };
    const ss = sortSessions(raw, (s) => V(s).rank);
    const live = ss.filter((s) => V(s).live);
    const waiting = ss.filter((s) => V(s).key === 'waiting').length;
    const noTask = ss.filter((s) => !hasTask(s)).length;
    sub.textContent = !ss.length ? '' : (w <= 1 && h <= 1 && waiting) ? '확인 필요 ' + waiting : ss.length + (live.length ? ' · 사용 중 ' + live.length : '');
    if (!ss.length) {
      body.append(emptyNote('아직 세션이 없습니다.'), el('div', {}, newBtn()));
      foot.append(footText('세션 0'));
      return;
    }

    // ── 태스크 칩 · 동작 단추 ──
    const taskChip = (s: any): HTMLElement | null => {
      const t = taskIdx.get(String(s.id));
      if (!t) return null;
      const c = el('button', { class: 'pjh-tb', type: 'button', title: '태스크: ' + t.name + '. 누르면 태스크를 엽니다' }, hubIcon('tasks', 11), el('span', { text: t.name }));
      c.onclick = (e) => { e.stopPropagation(); if (o.openTask) o.openTask(Number(t.id)); else location.hash = '#/projects2/t/' + t.id; };
      return c;
    };
    const attachTo = async (s: any, t: any): Promise<void> => {
      try {
        await api(o.base + pid + '/sessions/' + encodeURIComponent(s.id) + '/task', { method: 'POST', body: JSON.stringify({ taskId: t.id }) });
        toast('"' + (t.name || t.id) + '" 태스크에 연결했습니다. 태스크가 진행 중으로 바뀝니다');
        o.reload();
      } catch (err: any) { toast('연결하지 못했습니다. ' + (err && err.message || err), true); }
    };
    //  우클릭 — 줄 · «지금» 카드 · 옆 칸이 같은 행을 쓴다. 「태스크에 붙이기」 는 하위 메뉴로 열린 태스크를 편다.
    const sessRows = (s: any): Array<CtxRow | null> => {
      const v = V(s); const t = taskIdx.get(String(s.id));
      const href = '#/s/' + encodeURIComponent(String(s.id));
      return [
        { label: v.live ? '입장' : '열기', icon: 'term', run: () => enterSession(s) },
        openRouteRow('새 탭에서 열기', href),
        SEP,
        t ? { label: '태스크 열기', icon: 'doc', hint: String(t.name || '').slice(0, 18), run: () => { if (o.openTask) o.openTask(Number(t.id)); else location.hash = '#/projects2/t/' + t.id; } } : null,
        !t && openTasks.length ? { label: '태스크에 붙이기', icon: 'link', sub: openTasks.slice(0, 14).map((x) => ({ label: String(x.name || ('#' + x.id)).slice(0, 44), run: () => { void attachTo(s, x); } })) } : null,
        !t && !openTasks.length ? { label: '태스크에 붙이기', icon: 'link', off: true, hint: '열린 태스크 없음' } : null,
        { label: '세션 기록', icon: 'clock', run: () => { if (o.sessionLog) o.sessionLog(); else ctx.openTool('sessions'); } },
        SEP,
        copyRow('세션 이름 복사', String(s.label || s.id)),
        copyRow('세션 id 복사', String(s.id)),
        copyRow('링크 복사', absUrl(href), '링크를 복사했습니다', 'link'),
      ];
    };
    const withMenu = <T extends HTMLElement>(node: T, s: any): T => hubCtx(node, String(s.label || s.id), '세션 · ' + V(s).label, () => sessRows(s));
    const attachBtn = (s: any): HTMLElement => {
      const b = el('button', { class: 'pjh-sbtn ghost', type: 'button', title: '이 세션을 이 프로젝트의 태스크에 잇는다(세션 = 태스크)' }, hubIcon('link', 12), '태스크에 붙이기');
      b.onclick = (e) => {
        e.stopPropagation();
        const menu = el('div', { class: 'pjv-menu pjh-pop' });
        const close = pjvPopover(b, menu);
        menu.append(el('div', { class: 'pjh-pop-h', text: '어느 태스크에 붙일까요' }));
        if (!openTasks.length) { menu.append(el('div', { class: 'pjv-menu-hint', text: '열린 태스크가 없습니다. 태스크 위젯에서 먼저 적으세요.' })); return; }
        const list = el('div', {});
        const paint = (q: string) => {
          list.replaceChildren(...openTasks.filter((t) => !q || String(t.name || '').toLowerCase().includes(q)).slice(0, 12).map((t) =>
            el('button', { class: 'pjv-menu-item', type: 'button', text: t.name || ('#' + t.id), onclick: async (ev: Event) => {
              ev.stopPropagation(); close();
              try {
                await api(o.base + pid + '/sessions/' + encodeURIComponent(s.id) + '/task', { method: 'POST', body: JSON.stringify({ taskId: t.id }) });
                toast('"' + (t.name || t.id) + '" 태스크에 연결했습니다. 태스크가 진행 중으로 바뀝니다');
                o.reload();   // tasks[].sessions 가 바뀐다 — 상세 전체 재조회(태스크 위젯 칩도 같이 바뀐다)
              } catch (err: any) { toast('연결하지 못했습니다. ' + (err && err.message || err), true); }
            } })));
        };
        if (openTasks.length > 6) {
          const q = el('input', { type: 'search', class: 'pjh-search-in', placeholder: '태스크 이름으로 찾기…' });
          q.addEventListener('input', () => paint(q.value.trim().toLowerCase()));
          menu.append(q);
          setTimeout(() => q.focus(), 0);
        }
        paint('');
        menu.append(list);
      };
      return b;
    };
    const enterBtn = (s: any, label?: string): HTMLElement => {
      const v = V(s);
      const b = el('button', { class: 'pjh-sbtn' + (v.live ? '' : ' ghost'), type: 'button' }, hubIcon('term', 12), label || (v.live ? '입장' : sessionIsPast(s) && s.owned ? '다시 실행' : '열기'));
      b.onclick = (e) => { e.stopPropagation(); enterSession(s); };
      return b;
    };
    const ownerCell = (s: any): HTMLElement => el('span', { class: 'pjh-sr-c', title: memberName(s.owner) }, personFace(s.owner, 'pjv-ava', memberName(s.owner)), phone ? null : el('span', { class: 'pjh-sr-cn', text: memberName(s.owner) }));
    const stateCell = (s: any): HTMLElement => el('span', { class: 'pjh-sr-c', text: V(s).label });
    const actCell = (s: any): HTMLElement => { const at = sessionLastActivity(s); return el('span', { class: 'pjh-sr-c', text: at ? relTime(new Date(at).toISOString()) : '' }); };

    // ── #5630 격자 위젯 — 한 목록(도는 세션 → 지난 세션). 도구 줄 · 옆 칸 · 묶기는 모달에만. ──
    if (!modal) {
      const { live: liveRows, past } = orderHubSessions(raw, (x) => V(x).rank);
      const wide = w >= 2, full = w >= 3;
      const whenOf = (x: any): string => { const at = sessionLastActivity(x); return at ? relTime(new Date(at).toISOString()) : ''; };
      const workOf = (x: any): string => { const t = String(x.title || x._logTitle || '').trim(); return t && t !== String(x.label || '') ? t : ''; };
      const isMine = (x: any): boolean => !!x.owned || (!!ctx.meId && String(x.owner || '') === ctx.meId);
      const actBtn = (x: any): HTMLElement => {
        const v = V(x), gone = sessionIsPast(x), mine = isMine(x);
        const label = gone ? (mine ? '다시 실행' : '기록 보기') : v.key === 'waiting' ? '답하기' : '입장';
        const b = el('button', { class: 'pjh-sbtn' + (!gone && v.key === 'waiting' ? '' : ' ghost'), type: 'button',
          title: gone ? (mine ? '다시 실행. 꺼진 세션을 다시 켜고 대화를 계속합니다' : '이 세션의 대화 기록 보기') : '세션 화면으로 갑니다', 'aria-label': label },
          hubIcon(gone && mine ? 'replay' : 'term', 13), el('span', { class: 'pjh-sbtn-l', text: label }));
        b.onclick = (e) => { e.stopPropagation(); enterSession(x); };
        return b;
      };
      //  세션 = 태스크(#4084)라 이름이 같은 일이 흔하다 — 같은 글자를 칩으로 한 번 더 그리지 않는다.
      const sameAsTask = (x: any): boolean => { const t = taskIdx.get(String(x.id)); return !!t && String(t.name || '').trim() === String(x.label || '').trim(); };
      const rowOf = (x: any): HTMLElement => {
        const v = V(x), gone = sessionIsPast(x), work = workOf(x);
        const r = el('div', { class: 'pjh-sx' + (wide ? ' wide' : '') + (gone ? ' past' : '') + (!gone && v.key === 'waiting' ? ' wait' : ''), 'data-sid': String(x.id) },
          el('div', { class: 'pjh-sx-n' }, gone ? el('span', { class: 'pjh-dot off', title: v.label }) : sessDot(v),
            el('span', { class: 'pjh-sr-n', text: x.label || x.id }),
            full && work ? el('span', { class: 'pjh-sx-w', text: work }) : null,
            wide && !sameAsTask(x) ? taskChip(x) : null),
          //  3판 — 상태는 도는 세션에만 색 칩으로. 지난 세션은 «지난 세션» 머리가 이미 말했으니 줄마다 «중단됨» 을 되풀이하지 않는다.
          wide ? (gone ? el('span', { class: 'pjh-sx-s' }) : el('span', { class: 'pjh-sx-s k-' + v.key }, el('i', { 'aria-hidden': 'true' }), v.label)) : null,
          el('span', { class: 'pjh-sx-f' }, personFace(x.owner, 'pjv-ava', memberName(x.owner))),
          wide ? el('span', { class: 'pjh-sx-t', text: whenOf(x) }) : null,
          el('span', { class: 'pjh-sx-a' }, actBtn(x))) as HTMLElement;
        //  도는 세션은 줄을 눌러도 들어간다. 지난 세션은 단추로만 — 줄을 스친 클릭이 꺼진 세션을 다시 켜지 않게.
        if (!gone) { r.classList.add('go'); r.onclick = () => enterSession(x); }
        return withMenu(r, x);
      };
      const plus = el('button', { class: 'pjh-hbtn', type: 'button', title: '새 세션', 'aria-label': '새 세션', onclick: (e: Event) => { e.stopPropagation(); if (o.newSession) o.newSession(); else ctx.openTool('sessions'); } }, hubIcon('plus', 15));
      acts.prepend(plus);
      //  머리의 수 — 지금 손이 가야 하는 것만(확인 필요 · 작업 중). 없으면 전체 수 하나.
      const busyN = liveRows.filter((x) => V(x).key === 'busy').length;
      sub.textContent = [waiting ? '확인 필요 ' + waiting : '', busyN ? '작업 중 ' + busyN : ''].filter(Boolean).join(' · ') || String(ss.length);
      //  3판 — 넓은 위젯(2칸 × 2줄 이상)에선 열려 있는 세션을 «카드» 로 먼저 세운다: 이름 · 상태 · 누구 · 언제(하던 말 줄은 걷었다 — «글이 많으면 안 본다»).
      //   같이 일하는 사람이 «저 세션이 지금 뭘 하고 있나» 를 들어가 보지 않고 안다. 넷까지 카드, 그 뒤는 줄. 지난 세션은 늘 줄.
      const cardOf = (x: any): HTMLElement => {
        const v = V(x);
        const c = el('div', { class: 'pjh-sc' + (v.key === 'waiting' ? ' wait' : '') + (v.key === 'busy' ? ' busy' : ''), 'data-sid': String(x.id), role: 'button', tabindex: '0', title: '세션 화면으로 갑니다' },
          el('div', { class: 'pjh-sc-h' }, el('span', { class: 'pjh-sx-s k-' + v.key }, el('i', { 'aria-hidden': 'true' }), v.label), el('span', { class: 'pjh-sc-sp' }),
            el('span', { class: 'pjh-sc-t', text: whenOf(x) }), personFace(x.owner, 'pjv-ava', memberName(x.owner))),
          el('div', { class: 'pjh-sc-n', text: x.label || x.id }),
          el('span', { class: 'pjh-sc-go' + (v.key === 'waiting' ? ' on' : '') }, v.key === 'waiting' ? '답하기' : '입장', hubIcon('right', 12))) as HTMLElement;
        c.onclick = () => enterSession(x);
        c.addEventListener('keydown', (e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); enterSession(x); } });
        return withMenu(c, x);
      };
      const cardMode = w >= 2 && h >= 2;
      const glist = el('div', { class: 'pjh-sxl', 'data-mscroll': 'sess' });
      const cards = cardMode ? liveRows.slice(0, 4) : [];
      if (cards.length) glist.append(el('div', { class: 'pjh-scs' + (w >= 3 ? ' c3' : '') + (cards.length === 1 ? ' one' : '') }, ...cards.map(cardOf)));
      for (const x of liveRows.slice(cards.length)) glist.append(rowOf(x));
      if (past.length) {
        if (liveRows.length) glist.append(el('div', { class: 'pjh-sx-div' }, el('span', { text: '지난 세션' }), el('span', { class: 'pjh-sg-n', text: String(past.length) })));
        for (const x of past) glist.append(rowOf(x));
      }
      body.append(glist);
      return;
    }

    // ── 목록(2칸 이상은 도구 줄) ──
    let groups: SessionGroupDef[] = sessionGroupsFor(ss, w, modal ? 3 : h, (s) => V(s).live, hasTask);
    const toolsRow = modal || (w >= 2 && h >= 2);
    if (toolsRow) {
      if (tools.group === 'state') groups = [{ key: 'live', label: '사용 중', sessions: ss.filter((s) => V(s).live) }, { key: 'recent', label: '최근', sessions: ss.filter((s) => !V(s).live) }];
      groups = groups.map((g) => ({ ...g, sessions: g.sessions.filter((s) => stateMatch(V(s), tools.state) && (!tools.person || (tools.person === 'me' ? s.owner === ctx.meId : s.owner === tools.person))) }));
    }
    const sidePane = modal || (w >= 3 && h >= 2);
    // 줄 수를 자르지 않는다(2026-09-27) — 넘치면 목록 안에서 스크롤.
    const caps = groups.map((g) => g.sessions.length);
    // 열 — 1칸: 상태 · 2칸 한 줄 높이: 상태·사람 · 2×2 와 3칸: 상태·사람·마지막 활동(옆 칸이 있으면 활동은 뺀다 — 자리가 좁다)
    //  모달: 상태·사람·마지막 활동. «도는 자리» 와 태스크는 이름 아래 둘째 줄로 — 이름 열을 열 넷이 눌러 이름이 잘리던 것(실측 106px)을 푼다.
    const colDefs: Array<{ key: string; label: string; px: number; cell: (s: any) => HTMLElement }> = phone ? [
      { key: 'state', label: '상태', px: 68, cell: stateCell },
      { key: 'owner', label: '', px: 28, cell: ownerCell },
    ] : [
      { key: 'state', label: '상태', px: modal ? 84 : 74, cell: stateCell },
      ...(w >= 2 ? [{ key: 'owner', label: '사람', px: modal ? 104 : 104, cell: ownerCell }] : []),
      ...(modal || ((w >= 3 || (w >= 2 && h >= 2)) && !sidePane) ? [{ key: 'act', label: '마지막 활동', px: modal ? 88 : 100, cell: actCell }] : []),
    ];
    const gridCols = 'minmax(0,1fr) ' + colDefs.map((c) => c.px + 'px').join(' ');

    if (toolsRow) {
      const chip = (k: string, v: string, onclick: (b: HTMLElement) => void) => {
        const c = el('button', { class: 'pjh-chip', type: 'button' }, k + ' ', el('b', { text: v }), hubIcon('chev', 11));
        c.onclick = (e) => { e.stopPropagation(); onclick(c); };
        return c;
      };
      const menuOf = (anchor: HTMLElement, items: Array<[string, string]>, cur: string, pick: (v: string) => void) => {
        const menu = el('div', { class: 'pjv-menu' });
        const close = pjvPopover(anchor, menu);
        for (const [v, label] of items) menu.append(el('button', { class: 'pjv-menu-item' + (v === cur ? ' sel' : ''), type: 'button', text: label, onclick: (e: Event) => { e.stopPropagation(); close(); pick(v); } }));
      };
      const people: Array<[string, string]> = [['', '전체'], ...(ctx.meId ? [['me', '나'] as [string, string]] : []), ...[...new Set(ss.map((s) => String(s.owner || '')))].filter(Boolean).map((id) => [id, memberName(id)] as [string, string])];
      body.append(el('div', { class: 'pjh-tools' },
        chip('묶기', tools.group === 'task' ? '태스크 연결' : '상태', (b) => menuOf(b, [['task', '태스크 연결'], ['state', '상태']], tools.group, (v) => { tools.group = v as 'task' | 'state'; ctx.refreshGrid(); })),
        chip('상태', (STATE_FILTERS.find((x) => x[0] === tools.state) || STATE_FILTERS[0])[1], (b) => menuOf(b, STATE_FILTERS, tools.state, (v) => { tools.state = v; ctx.refreshGrid(); })),
        chip('사람', !tools.person ? '전체' : tools.person === 'me' ? '나' : memberName(tools.person), (b) => menuOf(b, people, tools.person, (v) => { tools.person = v; ctx.refreshGrid(); }))));
    }

    const list = el('div', { class: 'pjh-slist', 'data-mscroll': 'sess' });
    let side: HTMLElement | null = null;
    const paintSide = (s: any) => {
      if (!side) return;
      withMenu(side, s);
      const v = V(s); const t = taskIdx.get(String(s.id));
      const tail = el('div', { class: 'pjh-stail', text: v.live ? '마지막 줄을 읽는 중…' : '기록을 읽는 중…' });
      const made = Number(s.created) ? new Date(Number(s.created) < 1e12 ? Number(s.created) * 1000 : Number(s.created)) : null;
      side.replaceChildren(
        el('div', { class: 'pjh-side-l', text: '고른 세션' }),
        el('div', { class: 'pjh-side-t' }, sessDot(v), el('span', { class: 'pjh-sr-n', text: s.label || s.id })),
        el('div', { class: 'pjh-kv' },
          el('b', { text: '태스크' }), el('span', { text: t ? t.name : '없음' }),
          el('b', { text: '사람' }), el('span', { text: memberName(s.owner) + (modal ? '' : ' · ' + nodeLabel(s.node)) }),
          ...(modal ? [el('b', { text: '도는 자리' }), el('span', { text: nodeLabel(s.node) + (s.node && s.node.online === false ? ' · 꺼져 있음' : '') })] : []),
          el('b', { text: '상태' }), el('span', { text: v.label + (sessionLastActivity(s) ? ' · ' + relTime(new Date(sessionLastActivity(s)).toISOString()) : '') }),
          ...(modal && made ? [el('b', { text: '만든 때' }), el('span', { text: relTime(made.toISOString()) })] : []),
          ...(modal && s.harness ? [el('b', { text: 'AI' }), el('span', { text: String(s.harness) })] : []),
          ...(modal ? [el('b', { text: '세션 id' }), el('span', { class: 'pjh-mono', text: String(s.id) })] : [])),
        el('div', { class: 'pjh-side-l', text: modal ? '마지막 대화' : '마지막 줄' }),
        tail,
        el('div', { class: 'pjh-side-acts' }, enterBtn(s, v.key === 'waiting' ? '입장해서 답하기' : undefined), t ? null : attachBtn(s), logBtn()));
      lastTurns(s, modal ? 10 : 4).then((turns) => {
        if (!turns.length) { tail.textContent = '읽을 대화가 없습니다.'; return; }
        tail.replaceChildren(...turns.map((x) => el('div', { class: 'pjh-stail-' + (x.who === 'ai' ? 'ai' : 'me'), text: (x.who === 'ai' ? '' : '› ') + x.text })));
      });
    };
    const srow = (s: any): HTMLElement => {
      const v = V(s);
      // 모달 — 줄이 둘: 이름(올리면 [입장]) / 도는 자리 · 태스크. «태스크에 붙이기» 는 옆 칸에 있다(줄에 또 두지 않는다).
      const nameCell = modal
        ? el('div', { class: 'pjh-sr-t two' },
          el('div', { class: 'pjh-sr-l1' }, sessDot(v), el('span', { class: 'pjh-sr-n', text: s.label || s.id }), el('span', { class: 'pjh-sr-acts' }, enterBtn(s))),
          el('div', { class: 'pjh-sr-l2' }, el('span', { class: 'pjh-sr-node', title: '실행 중인 컴퓨터: ' + (s.node ? String(s.node.name || s.node.id || '') : '중앙') }, hubIcon('monitor', 12), el('span', { text: nodeLabel(s.node) })), taskChip(s)))
        : el('div', { class: 'pjh-sr-t' }, sessDot(v), el('span', { class: 'pjh-sr-n', text: s.label || s.id }), w >= 2 ? taskChip(s) : null,
          el('span', { class: 'pjh-sr-acts' }, enterBtn(s), hasTask(s) ? null : attachBtn(s)));
      const r = el('div', { class: 'pjh-sr' + (modal ? ' two' : '') + (sidePane && tools.picked === s.id ? ' on' : ''), 'data-sid': String(s.id), style: 'grid-template-columns:' + gridCols },
        nameCell,
        ...colDefs.map((c) => c.cell(s)));
      if (sidePane) r.onclick = () => { tools.picked = s.id; list.querySelectorAll('.pjh-sr.on').forEach((x) => x.classList.remove('on')); r.classList.add('on'); paintSide(s); };
      return withMenu(r as HTMLElement, s);
    };
    groups.forEach((g, i) => {
      const cap = caps[i];
      if (!g.sessions.length && groups.length > 1 && !(w <= 1)) return;   // 빈 묶음은 접는다(1칸 폭은 «사용 중 0» 도 정보라 남긴다)
      list.append(el('div', { class: 'pjh-sg', style: 'grid-template-columns:' + gridCols },
        el('div', { class: 'pjh-sg-l' }, el('span', { text: g.label }), el('span', { class: 'pjh-sg-n', text: String(g.sessions.length) })),
        ...colDefs.map((c) => el('span', { class: 'pjh-sr-c', text: i === 0 ? c.label : '' }))));
      for (const s of g.sessions.slice(0, cap)) list.append(srow(s));
      if (g.sessions.length > cap) list.append(el('button', { class: 'pjv-more-row', type: 'button', text: '… ' + (g.sessions.length - cap) + '개 더', onclick: () => ctx.openTool('sessions') }));
    });

    if (sidePane) {
      side = el('div', { class: 'pjh-side' });
      body.append(el('div', { class: 'pjh-two-s', style: modal ? 'grid-template-columns:minmax(0,1fr) 340px' : '' }, list, side));
      const picked = ss.find((s) => s.id === tools.picked) || ss[0];
      tools.picked = picked.id;
      list.querySelectorAll('.pjh-sr').forEach((x) => x.classList.toggle('on', (x as HTMLElement).dataset.sid === String(picked.id)));
      paintSide(picked);
    } else {
      body.append(list);
    }
    // 목록 줄의 «마지막 줄» 은 안 싣는다(5판 — 줄이 좁다). 사용 중 세션의 상태 열이 그 역할이다.
    const footTxt = phone ? '사용 중 ' + live.length + ' · 최근 ' + (ss.length - live.length)
      : (w >= 2 ? '사용 중 ' + live.length + ' · 최근 ' + (ss.length - live.length) : '세션 ' + ss.length) + (noTask ? ' · 태스크 없는 세션 ' + noTask : '');
    foot.append(footText(footTxt), newBtn());
    if (w >= 2) foot.append(logBtn());
  });
};
