// 꺼 둔 앱이나 기능의 주소를 열었을 때의 안내(#6933). 무엇이 꺼져 있고 누가 어디서 켜는지 적고, 켤 수 있는 사람에게는 그 창을 연다.
import { el, hasScope, state } from '../core.js';
import { josa } from '../lib/studio-flow.js';
import { productOn, rendererOwner, routeOn, routeScreen, viewOf } from '../lib/product-routes.js';
import { openAppProperties } from './app-properties.js';
import { appByKey } from './apps.js';

const appName = (key: string): string => viewOf(key)?.title || appByKey(key)?.title || (key === 'browser' ? '웹 브라우저' : '이 화면');
/** 앱은 켜져 있고 이 기능만 꺼졌을 때 부르는 이름. 화면 이름이 앱 이름과 같은 것만 적는다. */
const FEATURES: Record<string, string> = { agents: '담당과 업무' };
const screenName = (screen: string): string => appByKey(screen)?.title || appName(rendererOwner(screen, ''));

/** 막힌 화면의 이름. 열 수 있는 화면이면 빈 값이다. */
export const blockedTitle = (screen: string): string => productOn(state.me, screen) ? '' : screenName(screen);
/** 막힌 주소의 화면 이름. 전달 설정과 기록처럼 그 화면의 일부만 열리는 주소가 있어 주소로 판정한다. */
export const blockedRoute = (route: string): string => routeOn(state.me, route) ? '' : screenName(routeScreen(route));

export function blockedScreen(screen: string): HTMLElement {
  const app = rendererOwner(screen, ''), title = appName(app);
  const item = state.me?.product_apps?.find((p: { id: string; enabled: boolean }) => p.id === app);
  const part = item?.enabled && FEATURES[screen] || screenName(screen);
  const box = (...kids: unknown[]): HTMLElement => el('div', { class: 'pn-empty', 'data-blocked': screen }, ...kids) as HTMLElement;
  if (!item) return box(el('b', { text: josa(part, '은') + ' 이 워크스페이스에서 제공하지 않습니다' }));
  // 앱 전체는 앱을 켤 권한이 있는 구성원이, 앱 안의 기능은 관리자만 켠다. 서버가 켤 때 보는 권한과 같다.
  const can = hasScope(item.enabled ? 'admin' : 'memory');
  return box(
    el('b', { text: josa(item.enabled && part !== title ? title + '의 ' + part : title, '이') + ' 꺼져 있습니다' }),
    el('p', { text: (can ? '' : item.enabled ? '워크스페이스 관리자가 ' : '‘지식과 메모리’ 권한이 있는 구성원이 ') + '앱 속성에서 켤 수 있습니다.' }),
    el('p', { text: '저장한 내용은 그대로 있습니다.' }),
    can ? el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: '앱 속성 열기', onclick: () => openAppProperties({ kind: 'installed', id: app }) }) : null);
}
