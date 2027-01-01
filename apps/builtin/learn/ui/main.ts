// 사용 가이드의 화면 입구(#6759). 셸과 옛 화면은 web/app-ui.ts 로, 혼자 띄울 때는 index.html 이 부른다.
import type { AppUi, MountApp } from '../../../../web/app-ui.js';
import { GUIDE_HOME, guideTabTitle, guideWhereOfHash, leaveGuide, renderGuideApp, type GuideWhere } from './app.js';
import './guide.css';

const whereOf = (route: string): GuideWhere => guideWhereOfHash(route) ?? GUIDE_HOME;

export const titleOf: AppUi['titleOf'] = (route) => guideTabTitle(whereOf(route));

export const mount: MountApp = (root, { shell }) => {
  renderGuideApp(root, whereOf(shell ? shell.route() : location.hash), { shell: !shell?.classic, films: shell?.films,
    props: shell?.props?.('learn', '사용 가이드') });
  return () => leaveGuide(root);
};
