// 자동화의 화면 입구(#6702). 셸이 web/app-ui.ts 로 부른다. 관리 화면의 패널을 그대로 세우는 앱이라 혼자 띄우는 index.html 은 없다.
import { mountAdminPanel } from '@lively/shell';
import type { MountApp } from '../../../../web/app-ui.js';

export const mount: MountApp = (root, { shell }) => mountAdminPanel(root, {
  panel: 'automation', title: '자동화', help: '예약은 정해진 시각이나 간격에 맞춰 실행됩니다. 항상 켜 두는 AI는 멈추면 다시 켭니다.',
  tabs: [{ key: 'cron', label: '예약', panel: 'cron' }, { key: 'sessions', label: '항상 켜 두는 AI', panel: 'managed-sessions' }],
  //  #/automation/sessions 는 [항상 켜 두는 AI] 탭(옛 주소 #/system/managed-sessions 가 오는 자리)
  route: shell?.route(),
  tab: (route) => (/^#\/automation\/sessions(?:[/?]|$)/.test(route) ? 'sessions' : null),
});
