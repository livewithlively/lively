// 암호 관리의 화면 입구(#6759). 셸이 web/app-ui.ts 로 부른다. 로그인과 데스크톱 앱이 있어야 도는 화면이라 혼자 띄우는 index.html 은 없다.
import { errorNote } from '@lively/ui';
import type { AppUi, MountApp } from '../../../../web/app-ui.js';
import { leavePasswords, renderPasswords } from './app.js';
import { startVaultAutosave } from './autosave.js';
import { saveLogin, vaultComputer } from './save-login.js';
import './passwords.css';

export const mount: MountApp = (root, { shell }) => {
  const draw = (): void => { renderPasswords(root).catch((e) => root.replaceChildren(errorNote(e, '화면을 그리지 못했습니다'))); };
  draw();
  //  같은 창에서 #/passwords?item=<id> 로 옮겨 오거나 같은 주소로 다시 열면 셸이 알린다(asked). 세션의 새 판만 온 것이면 그대로 둔다.
  const stop = shell?.desk?.onData((asked) => { if (asked) draw(); });
  return () => { stop?.(); leavePasswords(root); };
};

export const start: AppUi['start'] = startVaultAutosave;
export const functions: AppUi['functions'] = { vaultComputer, saveLogin };
