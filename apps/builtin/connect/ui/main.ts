// 가져오기의 화면 입구(#6760). 셸이 web/app-ui.ts 로 부른다. 처음 설정(#/welcome)도 이 화면이다.
import { el } from '@lively/ui';
import { findSessIn, readCentralLogin } from '@lively/shell';
import type { AppUi, MountApp } from '../../../../web/app-ui.js';
import { type Hub, markSetupDone, renderConnectHub, welcomeSteps } from './app.js';
import { hubDrive } from './drive.js';
import './connect.css';

/** `#/connect/<칸>?…` → 고른 칸과 물음표 뒤. 밑줄로 시작하는 칸(_git · _db)은 앱이 아니라 코드와 데이터다(#2556). */
function parse(route: string): { welcome: boolean; pane: string; params: URLSearchParams } {
  const [path, ...q] = route.replace(/^#\/?/, '').split('?');
  const [page, pane = ''] = path.split('/').filter(Boolean);
  return { welcome: page === 'welcome', pane: decodeURIComponent(pane), params: new URLSearchParams(q.join('?')) };
}

export const titleOf: AppUi['titleOf'] = (route) => {
  const { pane } = parse(route);
  return !pane ? '가져오기' : pane === '_git' ? '코드 저장소' : pane === '_db' ? '데이터베이스' : '앱 연결';
};

export const functions: AppUi['functions'] = { setupSteps: welcomeSteps, finishSetup: markSetupDone };

export const mount: MountApp = (root, { shell }) => {
  if (!shell?.desk) throw new Error('라이블리 화면 안에서만 열립니다');
  const { route, desk } = shell;
  let hub: Hub | null = null, onb = false, at = '';   // at — 지금 연 칸

  /** 주소대로 연다. 이미 서 있으면 고른 칸만 바꾼다. */
  function open(): void {
    const { welcome, pane, params } = parse(route());
    //  take — 웹에서 고르고 [앱에서 가져오기] 로 넘어온 칸(#6065) · helper — 알림이 가리키는 연결 도우미. 한 번만 쓴다: 주소에서 걷어 새로 고침이 다시 시작하지 않게.
    const take = params.get('take'), helper = params.get('helper') || '';
    const { sessions, hidden } = desk!.data();
    const noticeSid = helper && ((findSessIn(sessions, helper) ?? findSessIn(hidden ?? [], helper))?.id ?? helper);
    if (!welcome && (take || helper)) {
      const to = '#/connect' + (pane ? '/' + encodeURIComponent(pane) : '');
      if (location.hash === route()) history.replaceState(history.state, '', location.pathname + location.search + to);
      desk!.setRoute(to);
    }
    //  #6237 — 중앙 컴퓨터 로그인 자리(#/connect/_ai?login=<AI>&why=<까닭>&app=<앱>&back=<주소>, 셸의 v2/central-login.ts). 주소에 남겨 둔다 — 새로 고쳐도 같은 자리가 서고,
    //   같은 주소로 다시 오면 그 탭으로 간다(탭이 늘지 않는다). 이미 로그인했으면 띠가 «마쳤어요» 로 선다.
    const login = readCentralLogin(params);
    if (hub && !welcome && !onb && !take) {
      if (!noticeSid || pane !== at) { hub.select(pane || null); hub.showLogin(login); }
      if (noticeSid) hub.revealHelper(noticeSid);
      at = pane;
      return;
    }
    hub?.destroy();
    onb = welcome; at = pane;
    desk!.lock(welcome);
    const onDone = (): void => { void desk!.refresh('sessions'); };
    //  처음 설정이 남았으면 잠그고 마치면 푼다 — 두 창이 같이 쓴다. 온보딩 창이 풀지 않으면 마친 사람의 홈 이동을 셸이 뒤로 가기로 알고 되돌린다(#6783 · main.ts setupHolds).
    const onFirstRun = (): void => desk!.lock(!!hub?.firstRun());
    if (welcome) {
      const host = el('div', { class: 'cnh-host' });
      root.replaceChildren(host);
      hub = renderConnectHub(host, { mode: 'onboarding', drive: hubDrive(desk!), onDone, onFirstRun });
    } else {
      // 개인용 관리 창으로 오갈 때는 처음 주소의 일회성 인수를 다시 실행하지 않는다.
      const showNormal = (personalManage: boolean, first = false): void => {
        if (!first) hub?.destroy();
        const drive = hubDrive(desk!, personalManage);
        hub = renderConnectHub(root, {
          mode: 'normal', pane: at || null, drive, personalManage,
          onWebPersonal: personalManage || !drive ? showNormal : undefined,
          ...(first ? { take: take ? take.split(',') : null, noticeSid: take ? '' : noticeSid, login } : {}),
          returnToSource: desk!.back, onDone, onFirstRun,
        });
      };
      showNormal(false, true);
    }
  }
  open();
  const stop = desk.onData((asked) => { if (asked) open(); });
  return () => { stop(); hub?.destroy(); hub = null; desk.lock(false); };
};
