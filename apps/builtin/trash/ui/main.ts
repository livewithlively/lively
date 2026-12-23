// 휴지통의 화면 입구(#6760). 셸이 web/app-ui.ts 로 부른다. 셸이 들고 있는 세션과 프로젝트를 그리는 화면이라 혼자 띄우는 index.html 은 없다.
import type { MountApp } from '../../../../web/app-ui.js';
import { renderTrash } from './app.js';
import './trash.css';

export const mount: MountApp = (root, { shell }) => {
  if (!shell?.desk) throw new Error('라이블리 화면 안에서만 열립니다');
  const { data, onData, refresh } = shell.desk;
  const draw = (): void => renderTrash(root, data(), refresh);
  draw();
  return onData(draw);
};
