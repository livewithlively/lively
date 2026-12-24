// 미리보기의 화면 입구(#6702). 셸이 web/app-ui.ts 로 부른다. 관리 화면의 패널을 그대로 세우는 앱이라 혼자 띄우는 index.html 은 없다.
import { mountAdminPanel } from '@lively/shell';
import type { MountApp } from '../../../../web/app-ui.js';

export const mount: MountApp = (root) => mountAdminPanel(root, { panel: 'preview-envs', title: '미리보기', help: '아직 반영하지 않은 화면을 시험용으로 띄웁니다.' });
