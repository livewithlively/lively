// projects/people-pick.ts — 프로젝트 팀원과 과업 담당으로 고를 구성원.
//  사람과 에이전트를 같은 목록에서 고른다. 이름만 찾을 때는 명부 전체를 쓰고, 고를 때는 canPick 으로 거른다.
//  서버가 담당을 받는 조건(src/v6/task-participation.ts)과 같게 멈추거나 물러난 에이전트는 고르는 목록에 없다.
import { api, el, personFace, toast } from '../core.js';
import { onPeopleChanged } from '../lib/avatar.js';

export interface Person {
  id: string; display_name?: string | null; kind?: 'agent'; active?: boolean;
  avatar_char?: string | null; avatar_color?: string | null;
}

let directory: Promise<Person[]> | null = null;
onPeopleChanged(() => { directory = null; });   // 누가 들어오거나 멈추면 다음에 열 때 다시 읽는다

/** 구성원 명부(사람과 에이전트). 한 번 읽어 함께 쓴다. 읽지 못하면 던진다. */
export function memberDirectory(): Promise<Person[]> {
  directory ??= api('/api/ui/dash/members?agents=1').then((d: any) => (d && d.members) || [])
    .catch((e: unknown) => { directory = null; throw e; });
  return directory as Promise<Person[]>;
}

export const canPick = (m: Person): boolean => m.kind !== 'agent' || m.active === true;
export const personName = (m: Person): string => String(m.display_name || m.id);
export const matchesName = (m: Person, q: string): boolean => !q || personName(m).toLowerCase().includes(q.trim().toLowerCase());

/** 고르는 줄의 이름. 에이전트에는 종류를 함께 적는다. */
export function pickName(m: Person, cls: string): HTMLElement {
  return el('span', { class: cls }, personName(m), m.kind === 'agent' ? el('span', { class: 'pjv-agent-tag', text: '에이전트' }) : null);
}

/** 고르기 창의 한 줄(얼굴 · 이름 · 체크). */
export function pickRow(m: Person, on: boolean, pick: () => void): HTMLButtonElement {
  const row = el('button', { class: 'pjv-menu-item' + (on ? ' sel' : ''), type: 'button', 'aria-pressed': String(on) },
    personFace(m.id, 'pjv-ava', personName(m)), pickName(m, 'pjv-asg-mname'),
    el('span', { class: 'pjv-asg-check', glyph: on ? '✓' : '' })) as HTMLButtonElement;
  row.onclick = (e) => { e.stopPropagation(); pick(); };
  return row;
}

/** 팀원 한 명을 더한다. 저장은 명단 전체를 바꾸므로 지금 명단을 읽고 더해야 다른 사람이 방금 넣은 팀원이 빠지지 않는다. */
export async function joinProject(projectId: number, memberId: string): Promise<boolean> {
  const url = '/api/ui/v6/projects/' + projectId;
  try {
    const d: any = await api(url);
    const now: string[] = ((d && d.project && d.project.members) || []).map((m: any) => String(m.member_id));
    if (!now.includes(memberId)) await api(url + '/members', { method: 'POST', body: JSON.stringify({ members: [...now, memberId] }) });
    return true;
  } catch (e: any) { toast('팀원을 추가하지 못했습니다. ' + e.message, true); return false; }
}
