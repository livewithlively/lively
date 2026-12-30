// 같은 창에서 마지막으로 본 프로젝트·과업과 계획 주기를 함께 옮긴다. 다른 창에서 연 주소도 같은 선택을 복원한다.
import type { ProductView } from './product-routes.js';

interface WorkSelection { kind: 'p' | 't'; id: number }
const numberOf = (v?: string | null) => v && /^[1-9]\d*$/.test(v) && Number.isSafeInteger(Number(v)) ? Number(v) : 0;
const projectHome = '#/app/projects2';

export function selectedWork(params: URLSearchParams): WorkSelection | null {
  const project = numberOf(params.get('project_id')), task = numberOf(params.get('task_id'));
  if (task && project) return null;
  return task ? { kind: 't', id: task } : project ? { kind: 'p', id: project } : null;
}

/** 업무 목록과 주기 안에 있는 링크도 같은 프로젝트·과업에 남는다. 다른 화면의 주소나 명시된 선택은 바꾸지 않는다. */
export function keepWorkInPlan(hash: string, current?: URLSearchParams | null): string {
  const selected = current && selectedWork(current);
  if (!selected || !/^#\/agile(?:\/(?:scrum|retro|backlog))?(?:\?|$)/.test(hash)) return hash;
  const [path, query] = hash.split('?');
  const target = new URLSearchParams(query);
  if (target.has('project_id') || target.has('task_id')) return hash;
  target.set(selected.kind === 'p' ? 'project_id' : 'task_id', String(selected.id));
  return path + '?' + target;
}

function selectedInProject(route: string): WorkSelection | null {
  const path = /^#\/(?:app\/)?projects2\/(p|t)\/(\d+)(?:[/?]|$)/.exec(route);
  const id = numberOf(path?.[2]);
  return path && id ? { kind: path[1] === 't' ? 't' : 'p', id } : null;
}

const same = (a: WorkSelection | null, b: WorkSelection | null) => a?.kind === b?.kind && a?.id === b?.id;

export function syncProjectNavigation(back: Map<string, string>, view: ProductView, route: string) {
  const [path, raw] = route.split('?');
  const current = new URLSearchParams(raw);
  let selection = selectedInProject(back.get(projectHome) || '');
  const fromPlan = path.startsWith('#/agile') && selectedWork(current);
  if (fromPlan && !same(selection, fromPlan)) {
    selection = fromPlan;
    back.set(projectHome, '#/projects2/' + fromPlan.kind + '/' + fromPlan.id);
  }
  const cycle = (path === '#/agile' || path === '#/agile/retro') && numberOf(current.get('c'));
  for (const s of view.sections) {
    if (s.screen !== 'agile') continue;
    const [page, query] = (back.get(s.href) || s.href).split('?');
    const params = new URLSearchParams(query);
    const was = selectedWork(params);
    if (was && !same(was, selection)) {
      params.delete('i');
      params.delete('linked');
    }
    params.delete('project_id');
    params.delete('task_id');
    if (selection) params.set(selection.kind === 'p' ? 'project_id' : 'task_id', String(selection.id));
    if (cycle && (page === '#/agile' || page === '#/agile/retro')) {
      if (numberOf(params.get('c')) !== cycle) params.delete('i');
      params.set('c', String(cycle));
    }
    back.set(s.href, params.size ? page + '?' + params : page);
  }
}
