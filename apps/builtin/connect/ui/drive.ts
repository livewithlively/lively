// 가져오기가 연결을 AI 세션에 맡기는 길(#5965 — «연결은 터미널 세션이 브라우저를 조작하면서 한다»). 화면(app.ts)은 세션 화면 · 웹 칸을 모른다 — 여기서 셸의 부품을 건넨다:
//  가져오기에 맡기는 문(run.ts) · 세션 화면(renderSession) · AI 와 사람이 같이 쓰는 웹 칸(browser.ts).
//  AI 가 조작할 브라우저는 데스크톱 앱 안에만 있다 — 없는 화면(브라우저로 연 웹 · 팝아웃 · 끼워 넣은 판)에서는 null 을 주고, 화면은 그때 [연결] 로 종전의 직접 연결 상세를 연다.
import { findSessIn, onTabEvent, onUnheardHandoff, pickHelper, renderSession, state, type Sess, tabsOfSession } from '@lively/shell';
import { el } from '@lively/ui';
import type { ShellHost } from '../../../../web/app-ui.js';
import type { HubDrive } from './app.js';
import { mountConnectBrowser, primeConnectTab, resetConnectTabs } from './browser.js';
import { openConnectRun } from './run.js';

export function hubDrive(desk: NonNullable<ShellHost['desk']>, personalManage = false): HubDrive | null {
  // 개인용은 브라우저에서도 서버의 연결 도우미와 로그인 창을 쓴다.
  const personalWeb = !desk.helperBrowser && (personalManage || (state.me as { personal_first_run?: boolean } | null)?.personal_first_run === true);
  if (!desk.helperBrowser && !personalWeb) return null;
  const { data } = desk;   // 부를 때마다 지금 판을 준다
  const findSess = (id: string): Sess | undefined => findSessIn(data().sessions, id) ?? findSessIn(data().hidden ?? [], id);
  let opened: { id: string; computer: string; ai: string } | undefined;
  return {
    //  (#5999 · 2026-12-12) 리브 세션이 아니라 가져오기 세션에 맡긴다 — 이번 차례의 세션이 멈췄으면 서버가 새로 연다(openConnectRun).
    start: async (text, o) => {
      const r = await openConnectRun({ text, ...o });
      if (r.ai && r.execution) opened = { id: r.sessionId, ...r.execution };
      return r.ai ? { ai: true, sessionId: r.sessionId, created: r.created, canceledAsks: r.canceledAsks } : { ai: false };
    },
    //  (2026-12-17 상민 «앱이 바뀌면 상태가 그대로 유지되면 안 되는 거 아닌가») 다른 앱을 맡기기 전에 도우미 탭에 남은 앞 일의 화면을 걷는다.
    personalWeb,
    reset: personalWeb ? undefined : (sid, since) => resetConnectTabs(sid, since),
    prime: personalWeb ? undefined : (sid, url, since) => primeConnectTab(sid, url, since),
    execution: (sid) => {
      if (opened?.id === sid) return opened;
      const s = findSess(sid);
      const raw = s?.raw as { harness?: string; node?: { name?: string } } | undefined;
      return s?.live && raw?.harness ? { computer: raw.node?.name || s.node || '중앙 컴퓨터', ai: raw.harness } : null;
    },
    session: (host, sid, moved) => {
      let dead = false;
      let h: { destroy(): void } | null = null;
      const mount = (): void => {
        if (dead) return;
        //  세션 화면이 스스로 주소를 바꾸지 않게 onResumed 를 준다(안 주면 되살린 세션으로 #/s/<id> 이동 — 처음 설정이 끊긴다).
        h = renderSession(host, data(), sid, { trail: null, isVisible: () => host.isConnected && !host.closest('[hidden]'), onResumed: (nid) => moved(nid) });
      };
      //  방금 연 세션은 목록에 아직 없을 수 있다 — 목록을 한 번 읽고 세운다.
      if (findSess(sid)) mount();
      else {
        host.replaceChildren(el('div', { class: 'pn-empty' }, el('p', { class: 'pn-fine', text: '연결 세션을 여는 중이에요…' })));
        void desk.refresh('sessions').then(() => { if (!dead) { host.replaceChildren(); mount(); } });
      }
      return { destroy: () => { dead = true; try { h?.destroy(); } catch (_) { /* 비치명 */ } } };
    },
    browser: personalWeb ? () => null : (host, sid, handoff, nav, bar) => mountConnectBrowser(host, bar, sid, { handoff }, nav),
    //  목록을 한 번이라도 다 읽었을 때만 답한다(못 읽었으면 모름 — 연결 화면이 차례를 걷지 않는다).
    exists: (sid) => (data().loadedAt ? !!findSess(sid) : null),
    //  (#5999) 그 세션의 AI 가 일하는 중인가 — 세션 목록의 행 그대로(턴 · 질문 · 띄운 작업). 목록을 못 읽었거나 행이 없으면 모름.
    busy: (sid) => {
      const s = data().loadedAt ? findSess(sid) : undefined;
      if (!s || !s.live || !s.alive) return null;
      const r = (s.raw || {}) as { working?: unknown; harnessWorking?: unknown; awaiting?: unknown; background?: unknown };
      return !!(r.working || r.harnessWorking || r.awaiting || r.background);
    },
    //  (#5999 · 2026-12-15) 그 세션이 지금 떠 있나 — 목록의 행이 «멈췄다» 고 할 때만 false. 목록을 못 읽었거나 행이 아직 없으면(방금 열었다) 모름.
    alive: (sid) => {
      const s = data().loadedAt ? findSess(sid) : undefined;
      return s ? !!(s.live && s.alive) : null;
    },
    //  (#5999 · 2026-12-15) 살아 있는 내 연결 도우미 — 숨은 목록(data.hidden)의 떠 있는 행. 서버가 «도우미» 표시를 그 사람의 기록으로 달아 내 것만 온다.
    //   둘 이상이면 사람이 눌러야 할 것(넘김)이 있는 것 → 일하는 것 → 맨 앞 순으로 하나. 넘김은 그 세션의 어느 탭이든 본다.
    //   떠 있는 것이 없으면 넘김을 남긴 채 닫힌 가장 최근 도우미(closed) — 고르기는 pickHelper.
    helper: (requested) => {
      if (!data().loadedAt) return null;
      const rows = (data().hidden ?? []).map((s) => {
        const r = (s.raw || {}) as { working?: unknown; harnessWorking?: unknown; awaiting?: unknown; background?: unknown; lastPrompt?: unknown; restorable?: unknown };
        return { id: s.id, up: !!(s.live && s.alive), down: r.restorable === true, busy: !!(r.working || r.harnessWorking || r.awaiting || r.background), handoff: tabsOfSession(s.id).some((t) => !!t.handoff),
          createdAt: s.createdAt ?? 0, prompt: typeof r.lastPrompt === 'string' ? r.lastPrompt : '' };
      });
      const target = requested && rows.find((r) => r.id === requested && r.up);
      return pickHelper(target ? [target] : rows);
    },
    //  넘김이 뜨거나 걷혔다 · 탭이 생기거나 사라졌다 — 가져오기 화면이 곧 다시 본다.
    watch: (fn) => onTabEvent((ev) => { if (ev.type === 'handoff' || ev.type === 'tabs') fn(); }),
    //  사람이 넘김에 답했는데 그 세션에 전하지 못했다(browser-host opHandoff) — 가져오기 화면이 받아 이어 간다.
    unheard: (take) => onUnheardHandoff(take),
    page: personalWeb ? undefined : (host, key, url, nav, bar) => mountConnectBrowser(host, bar, key, { url }, nav),
  };
}
