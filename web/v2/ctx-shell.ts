// v2/ctx-shell.ts — 셸이 아는 것들의 우클릭 메뉴(#3784): 세션 · 프로젝트 · 열린 앱 행 · 앱 · 알림 · 위키 분류 ·
//  프로젝트 리스트/폴더 · 홈/확인할 것/셸 표면 · 어디서나 붙는 공통 행(선택한 글·링크·그림·이 화면 주소).
//  화면(views·side·panes)은 표(data-ctx)만 달고, 여기가 그 표를 읽어 행을 만든다. 조작의 실체는 각자 사는 곳에 둔다 —
//  세션·프로젝트 조작은 side.ts(sessionCtxRows·projectCtxRows), 항해는 main.ts 가 hooks 로 준다.
import { featureOn, state } from '../core.js';
import { openSessionAgent } from './session-agent.js';
import { setSessionReopen } from './session-assets.js';
import { reopenForAgent } from '../session-chat.js';
import { openSessionRuns } from '../session-runs.js';
import { type CtxRow } from './ctx-menu.js';
import { copyLinkRow, copyRow, registerCtx, registerCtxCommon, registerCtxSurface, windowRow, type CtxEvent, type CtxPlace } from './ctx-registry.js';
import { folderCtxRows, isInstancePinned, listCtxRows, projectCtxRows, sessText, sessionCtxRows, sideInstanceById, toggleInstancePin } from './side.js';
import { appDockRows } from './rail.js';
import { touchOnly } from '../lib/touch-only.js';
import { leaveInvitedSession } from '../session-actions.js';   // #3870 — 초대받은 사람의 나가기
import { canMoveSess, findSessIn, isInvitedSess, isLiveSess, isMineSess, projName, type Proj, type Sess, type V2Data } from './views.js';
import { forkableHarness } from './session-fork.js';
import { SESS_STATES } from '../session-status.js';
import { omniAvailable, omniOpen } from './omni.js';
import { forwardOmniToShell } from './omni-frame.js';   // #4530 액자(클래식 iframe) 안이면 셸에 부탁한다
import { isMacPlatform } from '../lib/finder-keys.js';
import { omniKeyHint } from '../lib/omni-chord.js';
import { appByKey, appHref, installedAppDefs, openLaunchpad, soloSessionUrl } from './apps.js';
import { appPropertiesRow } from './app-properties.js';
import { openSharePopover, shareSessOf } from './share-session.js';
import { markNotificationsRead } from './notifications.js';
import { NO_PROJECT_NAME } from '../lib/proj-none.js';   // #4551 — 프로젝트에 안 붙은 세션 묶음의 이름 한 자리

// ── 통합검색 열기 (#4530) ──
//  셸 문서면 바로 연다. 액자(클래식 ?embed=1) 문서는 같은 메뉴를 쓰지만 통합검색 훅이 없다 — 종전엔 «「…」 검색» 을 눌러도
//  아무 일이 없었다(점검 5번). 그때는 바깥 셸에 부탁한다(OMNI_MSG + seed).
function openSearch(seed?: string): void {
  if (omniAvailable()) omniOpen(seed);
  else forwardOmniToShell(seed);
}
/** 메뉴에 적는 단축키 이름 — 사이드바 검색 단추와 같은 이름(맥 ⌘K · 그 밖 Alt K). 종전엔 윈도우에서도 «⌘K» 였다. */
const omniHint = (): string | undefined => (touchOnly() ? undefined : omniKeyHint(isMacPlatform()));

export interface CtxShellHooks {
  data(): V2Data;
  /** 해시 주소로 간다. newTab 이면 새 셸 탭(⌥클릭과 같다). */
  openRoute(href: string, newTab?: boolean): void;
  /** [새 작업] — 늘 새 탭에 홈. seed 가 있으면 그 글을 입력칸에 담아 둔다(보내지는 않는다). */
  newTask(seed?: string): void;
  refresh(): void;
  pickProject(anchor: HTMLElement, sessionId: string): void;
  /** 세션 복제(#4135) — 그 세션의 대화를 아는 새 세션을 하나 더. 확인 창은 anchor 옆에 선다. */
  forkSession(anchor: HTMLElement, sessionId: string): void;
  closeInstance(id: string): void;
  activateInstance(id: string, route?: string): void;
  /** 지금 활성 탭의 주소(같은 화면이면 「열기」를 안 띄운다). */
  currentRoute(): string;
}

let hooks: CtxShellHooks | null = null;
const sameRoute = (href: string): boolean => { const cur = hooks?.currentRoute() || ''; return cur === href || cur.split('?')[0] === href.split('?')[0]; };

const SEP: CtxRow = { sep: true, label: '' };

/**
 * 이 세션을 복제할 수 있나(#4135) — 문패 단추와 우클릭 메뉴가 **같은 이 판정**을 쓴다.
 *  내 세션(대화 기록이 만든 사람 자리에 있다) · 살아 있음(지난 세션은 「이어서 열기」 가 먼저다) · 복제 수단이 있는 AI.
 *  ⚠ 화면의 판정은 단추를 달지 말지일 뿐이다 — 최종 판정은 서버가 한다(session-fork.forkRefusal).
 */
export function canForkSess(s: Sess): boolean {
  //  ⚠ «내 세션» 을 [세션 옮기기] 보다 **좁게** 본다: 만든 사람이 적혀 있으면 그 값이 나와 같을 때만.
  //   `owned` 는 관리 권한이 있는 사람에게도 참이라(스테이지 실측 — 다른 사람 세션에도 단추가 섰다), 그대로 쓰면
  //   누르면 반드시 거절되는 단추가 선다. 복제는 대화 기록을 읽어야 해서 만든 사람 본인만 된다.
  const me = String((state.me && (state.me as { userId?: string }).userId) || '');
  const owner = String((s.raw && s.raw.owner) || '');
  const mine = owner && me ? owner === me : isMineSess(s);
  //  #3870 — 초대받은 사람도 복제한다(원준 2026-09-30 «둘 다 되게»). #5925 — 복제본은 **누른 사람의 세션**이고 처음엔 그 사람만 본다
  //   (서버 session-fork 머리말). 관리자라도 초대받지 않았으면 여전히 안 선다(owned 를 안 쓰는 이유 그대로).
  const invited = !mine && isInvitedSess(s);
  //  앱으로 연 세션은 서버가 거절한다 — 누르면 반드시 실패하는 단추를 세우지 않는다.
  const app = !!(s.raw && (s.raw.appId || s.raw.app_id));
  return (mine || invited) && !app && isLiveSess(s) && forkableHarness(s.raw && s.raw.harness);
}

// ── 세션 ───────────────────────────────────────────────────────────────────
const ownsSess = (s: Sess): boolean => s.raw?.owner && state.me?.userId ? s.raw.owner === state.me.userId : isMineSess(s);
/** 담당이나 대화 설정을 바꾼 뒤 같은 대화를 다시 연다. */
const reopenSess = (s: Sess, change: Parameters<typeof reopenForAgent>[1]): Promise<void> => reopenForAgent(s, change, id => {
  const route = '#/s/' + encodeURIComponent(id);
  if (hooks) hooks.openRoute(route);
  else location.hash = route;
});
/** 세션의 담당과 실행 이력을 여는 동작. 우클릭 메뉴와 세션 정보 창이 같은 판정을 쓴다. 이 사람이 열 수 없는 것은 없다. */
export function sessionDoors(s: Sess): { agent?: () => void; runs?: () => void } {
  const owner = ownsSess(s);
  const manageAgent = featureOn('agent_record') && !s.trashedAt && !s.raw?.trashedAt && (isLiveSess(s) ? isMineSess(s) || isInvitedSess(s) : owner && s.live && s.raw?.restorable);
  return {
    agent: manageAgent ? () => openSessionAgent(s.id, {
      archived: !!s.raw?.restorable,
      reopen: owner ? (agent, archived) => reopenSess(s, { agent, archived }) : undefined,
    }) : undefined,
    runs: isMineSess(s) && !s.raw?.incognito ? () => openSessionRuns({ session: s.id }, undefined, s.raw?.harness) : undefined,
  };
}
/** 세션 하나의 메뉴 — 사이드바 줄 · 세션 목록의 [⋯] · 세션 화면 머리줄 · 보관한 세션 줄이 모두 이것을 띄운다. at 은 창이 옆에 설 자리. */
export function sessionMenu(s: Sess | undefined, sid: string, at: HTMLElement, o: { hide?: () => void } = {}): { rows: CtxRow[]; title?: string; sub?: string } {
  const href = '#/s/' + encodeURIComponent(sid);
  if (!s) return { rows: [...windowRow(soloSessionUrl(sid)), copyLinkRow(href)], title: '세션' };
  const data = hooks?.data();
  const pn = data ? projName(data, s.projectId) : '';
  const text = sessText(s, pn);
  const st = SESS_STATES[s.stateKey];
  const share = shareSessOf(s);
  const doors = sessionDoors(s);
  const mid: CtxRow[] = [
    ...(doors.agent ? [{ label: '세션 담당', icon: 'person', run: doors.agent }] : []),
    ...(doors.runs ? [{ label: '실행 이력', icon: 'clock', run: doors.runs }] : []),
    ...(canMoveSess(s) ? [{ label: s.projectId ? '프로젝트 바꾸기' : '프로젝트 연결', icon: 'sessMove', hint: s.projectId ? pn : undefined, run: () => hooks?.pickProject(at, s.id) }] : []),
    ...(canForkSess(s) ? [{ label: '세션 복제', icon: 'copy', run: () => hooks?.forkSession(at, s.id) }] : []),
    ...(share ? [{ label: '공유', icon: 'share', run: () => { openSharePopover(at, share); } }] : []),
    copyLinkRow(href),
  ];
  const rows: CtxRow[] = [
    ...windowRow(soloSessionUrl(s.id)), SEP,
    ...sessionCtxRows(s, { nameEl: at.classList.contains('v2-ss-row') ? at.querySelector<HTMLElement>('.t') : null, projectName: pn, mid, hide: o.hide }),
  ];
  //  #3870 — 초대받은 사람만 나간다(만든 사람 · 관리자로 보는 남의 세션엔 없다). 되돌리기가 내 손에 없어 맨 아래 따로.
  if (isInvitedSess(s)) rows.push(SEP, { label: '이 세션에서 나가기', icon: 'leave', danger: true, run: () => { void leaveInvitedSession({ id: s.id, label: s.label }); } });
  return { rows, title: text.main || s.label || s.id, sub: [st ? st.label : s.stateLabel, s.projectId ? pn : NO_PROJECT_NAME, isLiveSess(s) ? '' : '지난 세션'].filter(Boolean).join(' · ') };
}

// ── 프로젝트 ────────────────────────────────────────────────────────────────
function projectMenu(p: Proj | undefined, pid: number): { rows: CtxRow[]; title?: string; sub?: string } {
  const board = '#/projects2/p/' + pid;
  const open = sameRoute(board) ? undefined : (): void => hooks?.openRoute(board);
  const rows: CtxRow[] = p ? projectCtxRows(p, open)
    : [...(open ? [{ label: '상세 열기', icon: 'open', run: open }] : []), ...windowRow(board), copyLinkRow(board)];
  return { rows, title: p ? p.name : '프로젝트 #' + pid };
}

const allReadRow = (h: CtxShellHooks): CtxRow => ({ label: '모두 읽음으로 표시', icon: 'check', run: () => { void markNotificationsRead().then(() => h.refresh()); } });

/** 세션 목록(표)의 [⋯] — 사이드바의 세션 줄과 같은 메뉴. */
export function sessionMenuRows(s: Sess, at: HTMLElement, hide?: () => void): CtxRow[] { return sessionMenu(s, s.id, at, { hide }).rows; }

export function mountCtxShell(h: CtxShellHooks): void {
  hooks = h;
  const data = (): V2Data => h.data();
  const findSess = (id: string): Sess | undefined => findSessIn(data().sessions, id);
  const findProj = (id: number): Proj | undefined => data().projects.find((x) => Number(x.id) === id);

  setSessionReopen(id => {
    const s = findSess(id);
    return s && ownsSess(s) && isLiveSess(s) ? () => reopenSess(s, { archived: false }) : undefined;
  });
  registerCtx('session', (hit) => { const sid = String(hit.data.sid || ''); if (!sid) return null; return sessionMenu(findSess(sid), sid, hit.el); });
  registerCtx('project', (hit) => { const pid = Number(hit.data.pid || 0); if (!(pid > 0)) return null; return projectMenu(findProj(pid), pid); });

  // 열린 앱 행(사이드바 홈·AI 세션·확인할 것 세 구역이 한 붓) — 세션 행이면 세션 메뉴 + 이 행의 뜻(고정·닫기).
  registerCtx('inst', (hit) => {
    const id = String(hit.data.instance || '');
    const inst = sideInstanceById(id);
    if (!inst) return null;
    const route = inst.route || '';
    //  세션 행의 id 는 'sess:<박스 id>' (main.ts sideRowKey) — route 는 홈 목록만 채우므로(#2033) id 로 먼저 판정한다.
    //  프리뷰 실측(2026-09-09): route 만 보면 [AI 세션] 구역 행이 세션 메뉴 없이 「열기·고정·닫기」만 떴다.
    const m = /^#\/s\/([^?]+)/.exec(route);
    const sidFromId = id.startsWith('sess:') ? id.slice(5) : '';
    if (m || sidFromId) {
      const sid = m ? decodeURIComponent(m[1]) : sidFromId;
      //  줄이 제 «숨기기» 를 들고 온 목록(프로젝트 카드 안 · 지난 세션)은 그 뜻을 쓴다. 휴지통은 세션 메뉴에 이미 있다.
      const s = findSess(sid), m2 = sessionMenu(s, sid, hit.el, { hide: inst.close && inst.close.kind !== 'trash' ? () => inst.close!.run() : undefined });
      //  목록에서 못 찾은 세션(열어 둔 창으로만 선 줄)도 고정과 숨기기는 이 줄의 일이라 된다.
      return s ? m2 : { ...m2, title: inst.title || m2.title, rows: [...m2.rows, SEP, { label: isInstancePinned(id) || inst.pinned ? '맨 위 고정 해제' : '맨 위에 고정', icon: 'pin', run: () => toggleInstancePin(id) },
        { label: '목록에서 숨기기', icon: 'x', run: () => { if (inst.close) inst.close.run(); else h.closeInstance(id); } }] };
    }
    const on = isInstancePinned(id) || !!inst.pinned;
    const close = inst.close;
    return { title: inst.title, rows: [
      ...(route ? windowRow(route) : [{ label: '열기', icon: 'open', run: () => h.activateInstance(inst.id, inst.route) }]), SEP,
      { label: on ? '맨 위 고정 해제' : '맨 위에 고정', icon: 'pin', run: () => toggleInstancePin(id) },
      ...(route ? [copyLinkRow(route)] : []), SEP,
      close && close.kind === 'trash' ? { label: '휴지통으로', icon: 'trash', danger: true, run: () => close.run() }
        : { label: '목록에서 숨기기', icon: 'x', run: () => { if (close) close.run(); else h.closeInstance(id); } },
    ] };
  });

  // 앱(홈 「최근에 연 앱」 · 런치패드 타일)
  registerCtx('app', (hit) => {
    const key = String(hit.data.app || '');
    const a = appByKey(key) || installedAppDefs().find(x => x.key === key);
    if (!a) return null;
    const href = appHref(a);
    return { rows: [{ label: '열기', icon: 'open', run: () => h.openRoute(href) }, ...windowRow(href), appPropertiesRow(key), SEP, ...appDockRows(a.key), copyLinkRow(href)], title: a.title };
  });

  // 알림 행(확인할 것)
  registerCtx('noti', (hit) => {
    const id = String(hit.data.nid || '');
    const href = (hit.el as HTMLAnchorElement).getAttribute?.('href') || '';
    const unread = hit.el.classList.contains('unread');
    const rows: CtxRow[] = [];
    if (href) rows.push({ label: '열기', icon: 'open', run: () => hit.el.click() }, ...windowRow(href), SEP);
    if (id && unread) rows.push({ label: '읽음으로 표시', icon: 'mailopen', run: () => {
      void markNotificationsRead([id]).then(() => { hit.el.classList.remove('unread'); hit.el.querySelector('.v2-noti-dot')?.classList.remove('on'); h.refresh(); });
    } });
    rows.push(allReadRow(h));
    if (href) rows.push(copyLinkRow(href));
    return { rows, title: hit.el.querySelector('.t')?.textContent || '알림' };
  });

  // 위키 분류(사이드바) · 프로젝트 리스트/폴더(사이드바 트리)
  registerCtx('wikicat', (hit) => {
    const id = String(hit.data.cat || '');
    const href = '#/knowledge?category=' + encodeURIComponent(id);
    return { rows: [{ label: '새 문서', icon: 'plus', run: () => h.openRoute('#/knowledge/new?category=' + encodeURIComponent(id)) }, ...windowRow(href), SEP,
      { label: '분류 고치기', icon: 'tags', run: () => h.openRoute('#/taxonomy/' + encodeURIComponent(id)) }, copyLinkRow(href)], title: String(hit.data.name || '분류') };
  });
  registerCtx('plist', (hit) => {
    const id = Number(hit.data.lid);
    return { rows: listCtxRows(id), title: String(hit.data.name || '리스트') };
  });
  registerCtx('pfolder', (hit) => {
    const id = Number(hit.data.fid);
    return { rows: folderCtxRows(id), title: String(hit.data.name || '폴더') };
  });

  // ── 표면 — 빈 자리 ─────────────────────────────────────────────────────
  registerCtxSurface('home', () => [
    { label: '새 작업', icon: 'plus', run: () => h.newTask() },
    { label: '모든 앱', icon: 'apps', run: () => openLaunchpad() },
    { label: '통합검색', icon: 'search', hint: omniHint(), run: () => openSearch() },
  ]);
  registerCtxSurface('inbox', () => [
    allReadRow(h),
    { label: '새로고침', icon: 'refresh', run: () => h.refresh() },
  ]);
  registerCtxSurface('shell', () => [
    { label: '새 작업', icon: 'plus', run: () => h.newTask() },
    { label: '통합검색', icon: 'search', hint: omniHint(), run: () => openSearch() },
    { label: '새로고침', icon: 'refresh', run: () => h.refresh() },
  ]);

  // ── 공통 — 어디서나 맨 아래 ────────────────────────────────────────────
  registerCtxCommon((ev, at) => commonRows(ev, at, h));
}

/** 고른 글(text) · 표 없는 링크와 그림(link) · 빈 자리(blank). 클래식 판(iframe 안)도 같은 함수를 쓴다. */
export function commonRows(ev: CtxEvent, at: CtxPlace, o: { newTask?(seed?: string): void } = {}): CtxRow[] {
  if (at === 'text') {
    const sel = ev.selection;
    const short = sel.length > 24 ? sel.slice(0, 24) + '…' : sel;
    return [copyRow('복사', sel), { label: `「${short}」 검색`, icon: 'search', run: () => openSearch(sel) },
      ...(o.newTask ? [{ label: '이 글로 새 작업', icon: 'plus', run: () => o.newTask!(sel) }] : [])];
  }
  if (at === 'blank') return [{ sep: true, label: '' }, copyLinkRow(location.href, '이 화면 링크 복사')];
  const rows: CtxRow[] = [];
  const href = ev.link?.getAttribute('href') || '';
  if (href.startsWith('#/') || href.startsWith('/') || /^https?:/i.test(href)) rows.push(...windowRow(href), copyLinkRow(href));
  else if (/^mailto:/i.test(href)) rows.push(copyRow('메일 주소 복사', decodeURIComponent(href.slice(7).split('?')[0])));
  const src = ev.img?.currentSrc || '';
  if (src && !src.startsWith('data:') && !src.startsWith('blob:')) rows.push(...windowRow(src, '그림을 새 창에서 열기'), copyLinkRow(src, '그림 링크 복사'));
  return rows;
}
