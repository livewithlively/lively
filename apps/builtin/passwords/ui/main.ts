// 암호 관리의 화면 입구(#6759). 셸이 web/app-ui.ts 로 부른다. 로그인과 데스크톱 앱이 있어야 도는 화면이라 혼자 띄우는 index.html 은 없다.
import { errorNote } from '@lively/ui';
import type { AppUi, MountApp } from '../../../../web/app-ui.js';
import { leavePasswords, renderPasswords } from './app.js';
import { startVaultAutosave } from './autosave.js';
import { saveLogin, vaultComputer } from './save-login.js';
import './passwords.css';

export const mount: MountApp = (root, { shell }) => {
  let at = shell?.route();
  const draw = (): void => { renderPasswords(root).catch((e) => root.replaceChildren(errorNote(e, '화면을 그리지 못했습니다'))); };
  //  같은 창에서 #/passwords?item=<id> 로 옮겨 왔다 — 셸은 이미 선 앱을 다시 그리지 않는다. 셸의 듣개가 먼저 걸려 있어 이때 route() 는 새 주소다.
  const follow = (): void => { const now = shell?.route(); if (now !== at) { at = now; draw(); } };
  window.addEventListener('hashchange', follow);
  draw();
  return () => { window.removeEventListener('hashchange', follow); leavePasswords(root); };
};

export const start: AppUi['start'] = startVaultAutosave;
export const functions: AppUi['functions'] = { vaultComputer, saveLogin };
