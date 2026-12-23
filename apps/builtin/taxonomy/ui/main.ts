// 분류체계 앱의 화면 입구(#6760). 셸이 web/app-ui.ts 로 부른다.
import type { MountApp } from '../../../../web/app-ui.js';
import { openTaxonomy } from './app.js';
import './taxonomy.css';

export { taxonomySide as side } from './side.js';
export const mount: MountApp = (root, { shell }) => {
  const desk = shell?.desk;
  if (!shell || !desk) throw new Error('라이블리 화면 안에서만 열립니다');
  const at = openTaxonomy(root, shell.route, () => desk.data().projects);
  const stop = desk.onData(at.again);   // 셸이 같은 창에서 이 앱을 다시 열면 새로 읽고, 새 판만 왔으면 주소가 달라졌을 때만 그린다
  return () => { stop(); at.close(); };
};
