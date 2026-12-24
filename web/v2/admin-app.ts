// v2/admin-app.ts: 관리 패널 하나를 앱 화면으로 세운다(#6702, 원준 2026-12-23). 자동화와 미리보기 앱(apps/builtin/{automation,previews})이 @lively/shell 로 부른다.
//  둘은 한 번 정해 두는 설정이 아니라 만들고 · 돌리고 · 결과를 보는 자리라 [전체 설정]에서 꺼내 앱으로 세웠다.
//  화면은 새로 만들지 않는다. 관리 화면이 쓰던 패널을 그대로 그린다(admin-rerender rerenderPanel, 권한 판정도 그쪽 sectionHidden).
import { el, errorNote, hasScope, state } from '../core.js';
import { skeleton } from '../ui-primitives.js';
import { loadAdmin, rerenderPanel } from '../admin-rerender.js';
import { sectionHidden } from '../admin-shell.js';
import { mayLeave, notice, pageHead, saveBar, tabs } from '../settings-ui.js';

export interface AdminPanelApp {
  /** 관리 패널의 키(registerPanel). 권한도 이 키로 본다. */
  panel: string;
  title: string;
  /** 제목 옆 ? 로 펼치는 설명. */
  help?: string;
  /** 탭이 여럿이면 탭마다 그릴 패널의 키. 없으면 panel 하나를 그린다. */
  tabs?: ReadonlyArray<{ key: string; label: string; panel: string }>;
  /** 이 창의 주소(셸이 준 것). 없으면 지금 주소를 본다. */
  route?: string;
  /** 그 주소가 가리키는 패널 안의 탭. 없으면 마지막에 보던 탭이다. */
  tab?: (route: string) => string | null;
}

/** root 에 그 패널을 세우고, 치우는 함수를 돌려준다. 같은 앱 안에서 주소가 바뀌면(탭을 지목하면) 다시 그린다. */
export function mountAdminPanel(root: HTMLElement, app: AdminPanelApp): () => void {
  let alive = true, seen = app.tab?.(app.route ?? location.hash) ?? null;
  const body = el('div', {}) as HTMLElement;
  const page = el('div', { class: 'v2fs-in st-surface admin-body' }, pageHead(app.title, { help: app.help || null }), body) as HTMLElement;
  saveBar(page, page);
  root.replaceChildren(el('div', { class: 'v2fs-app' }, page));
  const draw = async (): Promise<void> => {
    const tab = seen;
    body.replaceChildren(skeleton('불러오는 중'));
    try {
      const data: any = await loadAdmin(true);
      if (!alive) return;
      state.admin.canEdit = !!data.canEdit; state.admin.canRuntime = !!data.canRuntime; state.admin.canContext = hasScope('context');
      //  주소로 들어온 사람에게 권한이 없으면 빈 화면 대신 그렇다고 말한다(앱 찾기에는 처음부터 안 선다 — apps.ts allow).
      if (sectionHidden(app.panel, data)) { body.replaceChildren(notice('', '지금 권한으로 열 수 없는 화면입니다. 관리자에게 요청하세요.')); return; }
      state.admin.tab = state.admin.tab || {};
      if (tab) state.admin.tab[app.panel] = tab;
      const one = (host: HTMLElement, key: string): void => rerenderPanel(host, key, state.admin.data);
      if (app.tabs) body.replaceChildren(tabs(app.tabs.map((t) => ({ key: t.key, label: t.label, render: (h: HTMLElement) => one(h, t.panel) })), state.admin.tab[app.panel], (k) => { state.admin.tab[app.panel] = k; }));
      else one(body, app.panel);
    } catch (e: any) { if (alive) body.replaceChildren(errorNote(e, app.title + ' 화면을 불러오지 못했습니다')); }
  };
  //  셸이 창 주소를 옮겨 적는 차례와 겨루지 않게 지금 주소를 바로 읽는다.
  const follow = (): void => { const now = app.tab?.(location.hash) ?? null, turn = !!now && now !== seen; seen = now; if (turn) mayLeave(page, () => void draw()); };
  window.addEventListener('hashchange', follow);
  void draw();
  return () => { alive = false; window.removeEventListener('hashchange', follow); };
}
