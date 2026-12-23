// 애자일의 화면 입구(#6760). 셸이 web/app-ui.ts 로 부른다. 로그인이 있어야 도는 화면이라 혼자 띄우는 index.html 은 없다.
import type { AppUi, MountApp } from '../../../../web/app-ui.js';
import { leaveAgile, renderAgileApp, tabOf } from './app.js';
import type { Tab } from './scrum-retro.js';
import './agile.css';

const NAMES: Record<Tab, string> = { plan: '애자일', backlog: '백로그', scrum: '스크럼', retro: '회고' };
/** `#/agile/scrum?d=…` → 칸 이름들과 물음표 뒤. */
function parse(route: string): { segs: string[]; params: URLSearchParams } {
  const [path, ...q] = route.replace(/^#\/?/, '').split('?');
  return { segs: path.split('/').filter(Boolean), params: new URLSearchParams(q.join('?')) };
}

export const titleOf: AppUi['titleOf'] = (route) => NAMES[tabOf(parse(route).segs)];

export const mount: MountApp = (root, { shell }) => {
  let at = shell?.route() ?? '#/agile';
  const draw = (): void => { const { segs, params } = parse(at); void renderAgileApp(root, segs, params); };
  //  같은 창에서 탭 · 주기 · 항목을 옮겼다 — 셸은 이미 선 앱을 다시 그리지 않는다. 셸의 듣개가 먼저 걸려 있어 이때 route() 는 새 주소다.
  const follow = (): void => { const now = shell?.route() ?? at; if (now !== at) { at = now; draw(); } };
  window.addEventListener('hashchange', follow);
  draw();
  return () => { window.removeEventListener('hashchange', follow); leaveAgile(root); };
};
