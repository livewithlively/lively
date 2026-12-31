// 프로젝트·과업의 상세 주소와 보드 범위를 같은 제품에서 관리한다.
import type { AsyncMountApp } from '../../../../web/app-ui.js';
import { pjvRenderTaskRoute, renderProjectV2Detail, renderProjectsV2 } from '@lively/shell';

const scopes = new Map([
  ['none', '__none__'], ['all', '__all__'], ['drafts', '__drafts__'],
  ['invited', '__invited__'], ['mine', '__mine__'],
]);

// 범위가 없는 원래 주소에서는 보던 리스트와 폴더를 그대로 쓴다.
function boardScope(kind: string, id: string | undefined): string | null {
  if (id && (kind === 'l' || kind === 'f')) return kind.toUpperCase() + id;
  return scopes.get(kind) ?? null;
}

export const mount: AsyncMountApp = async (root, { shell }) => {
  const route = shell?.route() || '#/projects2';
  const query = route.indexOf('?');
  const path = query < 0 ? route : route.slice(0, query);
  const params = new URLSearchParams(query < 0 ? '' : route.slice(query + 1));
  const [, kind = '', id] = path.replace(/^#\/(?:app\/)?/, '').split('/').filter(Boolean);
  const detail = !!id && (kind === 'p' || kind === 't');
  document.body.dataset.route = detail ? 'projects2-detail' : 'projects2-board';
  if (id && kind === 'p') await renderProjectV2Detail(root, id);
  else if (id && kind === 't') await pjvRenderTaskRoute(root, id);
  else await renderProjectsV2(root, 'dashboard', params, boardScope(kind, id));
  return () => {};
};
