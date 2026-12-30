// 대시보드는 저장한 배치에 따라 위젯을 연다. 이전 따라하기 주소도 한 번만 실행한다.
import type { AsyncMountApp } from '../../../../web/app-ui.js';
import { renderMyDashboard, startDashboardSessionTour } from './shell.js';

export const mount: AsyncMountApp = async (root, { shell }) => {
  const route = shell?.route() || '#/dashboard';
  await renderMyDashboard(root);
  const params = new URLSearchParams(route.split('?')[1]);
  if (root.isConnected && params.get('tour') === '1' && location.hash === route) {
    history.replaceState(null, '', '#/dashboard');
    void startDashboardSessionTour(params.get('from') === 'onboarding' ? '#/start' : undefined);
  }
  return () => {};
};
