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
  const draw = (): void => { const { segs, params } = parse(shell?.route() ?? '#/agile'); void renderAgileApp(root, segs, params); };
  draw();
  //  같은 창에서 탭 · 주기 · 항목을 옮기거나 같은 주소로 다시 열면 셸이 알린다(asked). 세션의 새 판만 온 것이면 그대로 둔다.
  const stop = shell?.desk?.onData((asked) => { if (asked) draw(); });
  return () => { stop?.(); leaveAgile(root); };
};
