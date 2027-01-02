// 컴퍼니 브레인의 지식 목록. 문서 주소와 검색 상태는 창마다 보관한다.
import type { MountApp } from '../../../../web/app-ui.js';
import { mountWiki } from './wiki-main.js';

export const mount: MountApp = (root, { shell }) =>
  mountWiki(root, shell?.route ?? (() => '#/app/knowledge'), shell?.desk?.onData);
