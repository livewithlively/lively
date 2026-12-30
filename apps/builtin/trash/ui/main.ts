// 휴지통의 화면 입구(#6760). 셸이 web/app-ui.ts 로 부른다. 셸이 들고 있는 세션과 프로젝트를 그리는 화면이라 혼자 띄우는 index.html 은 없다.
import type { MountApp } from '../../../../web/app-ui.js';
import { renderTrash } from './app.js';
import { isTrashTab, type TrashTab } from './tabs.js';
import './trash.css';

export const mount: MountApp = (root, { shell }) => {
  if (!shell?.desk) throw new Error('라이블리 화면 안에서만 열립니다');
  const { data, onData, refresh, setRoute } = shell.desk;
  const params = (): URLSearchParams => new URLSearchParams(shell.route().split('?')[1] || '');
  const requested = (): TrashTab | undefined => {
    const tab = params().get('tab');
    return isTrashTab(tab) ? tab : undefined;
  };
  // 원본 앱에서 들어온 주소만 탭을 따른다. 예전 #/trash 는 마지막 선택을 계속 기억한다.
  const onTab = (event: Event): void => {
    if (!requested()) return;
    const tab = (event as CustomEvent<TrashTab>).detail;
    if (!isTrashTab(tab)) return;
    const query = params();
    query.set('tab', tab);
    const route = '#/trash?' + query;
    if (location.hash === shell.route()) history.replaceState(history.state, '', location.pathname + location.search + route);
    setRoute(route);
  };
  const draw = (): void => renderTrash(root, data(), refresh, requested());
  root.addEventListener('trash-tab', onTab);
  draw();
  const stop = onData(draw);
  return () => { stop(); root.removeEventListener('trash-tab', onTab); };
};
