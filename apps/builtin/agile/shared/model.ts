// 「애자일」 앱(#5975)의 셈과 말. 화면 없이 잰다(scripts/agile-app.test.mjs).
//  계획 항목을 보기 방식(보드 · 표 · 사람별 · 목적별)에 맞게 묶는 것, 날짜 셈(주 · 영업일), 스크럼 줄과 글 사이의 변환이 여기 있다.
//  재료의 꼴은 서버(server/plan.ts)가 정한다 — 여기서는 화면이 읽는 칸만 적는다.

export interface Owner { kind: 'agent' | 'member'; id: string; key?: string; name: string; member_id?: string | null }
export interface LinkedProject { id: number; hidden?: boolean; level?: string; name?: string; status_category?: string | null; parent_id?: number | null; parent_name?: string | null; linked_by?: string; linked_via?: string; note?: string | null }
export interface PlanItem {
  id: number; cycle_id: number | null; statement: string; detail_md?: string | null; track: 'sprint' | 'fundamental'; status: string; priority?: string | null; due_on?: string | null; sort: number;
  owner: Owner | null; goal: { id: number; statement?: string; hidden?: boolean } | null; measure?: { id: number; label: string } | null;
  /** 맡은 쪽 말고 같이 하는 쪽(#6081). 끝냄은 맡은 쪽이 적는다. */
  with?: Owner[];
  carried_from_id?: number | null; carried_to_id?: number | null; copied_from_id?: number | null;
  /** 적은 쪽(구성원 id 또는 'agent:<key>')과 적은 때 — 백로그는 이것으로 «쌓은 사람» 칸을 나눈다(#6639). */
  created_by?: string | null; created_at?: string | null;
  projects: LinkedProject[]; progress: { linked: number; done: number }; scrum: { lines: number; done: number };
}
export interface Cycle { id: number; title: string; period: [string, string]; status: string; note_md?: string | null; items?: number; done?: number }
export interface Line { id?: number; body: string; depth?: number; done?: boolean; first_day?: string | null; plan_item_id?: number | null; carried_from_id?: number | null }

export const ITEM_STATUS_LABEL: Readonly<Record<string, string>> = { proposed: '제안', planned: '계획', active: '진행', done: '끝냄', dropped: '버림', carried_over: '넘김' };
export const CYCLE_STATUS_LABEL: Readonly<Record<string, string>> = { planned: '계획 중', active: '진행 중', closed: '닫음' };
export const TRACK_LABEL: Readonly<Record<string, string>> = { sprint: '스프린트', fundamental: '펀더멘탈' };
export const PRIORITY_LABEL: Readonly<Record<string, string>> = { urgent: '긴급', high: '높음', normal: '보통', low: '낮음' };
/** 보드의 칸 — 왼쪽에서 오른쪽으로 일이 흘러간다. 버림 · 넘김은 한 칸(닫힘)에 모은다. */
export const BOARD_COLUMNS: ReadonlyArray<{ key: string; label: string; statuses: readonly string[]; drop: string | null }> = [
  { key: 'proposed', label: '제안', statuses: ['proposed'], drop: null },
  { key: 'planned', label: '계획', statuses: ['planned'], drop: 'planned' },
  { key: 'active', label: '진행', statuses: ['active'], drop: 'active' },
  { key: 'done', label: '끝냄', statuses: ['done'], drop: 'done' },
  { key: 'closed', label: '버림 · 넘김', statuses: ['dropped', 'carried_over'], drop: null },
];
/** 상태의 색조(상태 점) — live 민트 · watch 호박 · bad 빨강 · '' 회색. */
export const statusTone = (status: string): string => (status === 'active' ? 'live' : status === 'proposed' ? 'watch' : status === 'dropped' ? 'bad' : status === 'done' ? 'done' : '');
export const VIEWS: ReadonlyArray<{ key: string; label: string }> = [{ key: 'board', label: '보드' }, { key: 'table', label: '표' }, { key: 'people', label: '사람별' }, { key: 'goals', label: '목적별' }];

// ── 묶기 ──────────────────────────────────────────────────────────────────────────────────────
export interface Group<T> { key: string; label: string; items: T[] }
/** 보드 — 상태 칸마다. 빈 칸도 남긴다(끌어다 놓을 자리). */
export function boardGroups(items: readonly PlanItem[]): Array<Group<PlanItem> & { drop: string | null }> {
  return BOARD_COLUMNS.map((c) => ({ key: c.key, label: c.label, drop: c.drop, items: items.filter((x) => c.statuses.includes(x.status)) }));
}
/** 사람별 — 맡은 쪽마다(항목이 많은 쪽부터, 같으면 이름순). 맡은 쪽이 없는 항목은 맨 뒤 한 묶음. */
export function peopleGroups(items: readonly PlanItem[]): Array<Group<PlanItem> & { owner: Owner | null }> {
  const by = new Map<string, Group<PlanItem> & { owner: Owner | null }>();
  const put = (o: Owner | null, x: PlanItem): void => {
    const key = o?.id ?? '';
    const g = by.get(key) ?? { key, label: o?.name ?? '맡은 쪽 없음', owner: o, items: [] };
    if (!g.items.includes(x)) g.items.push(x);
    by.set(key, g);
  };
  //  함께 하는 쪽(#6081)에게도 그 항목이 보인다 — 사람별 보기는 «그 사람이 이번 주기에 할 일» 이다.
  for (const x of items) { put(x.owner, x); for (const w of x.with ?? []) put(w, x); }
  return [...by.values()].sort((a, b) => (a.key === '' ? 1 : 0) - (b.key === '' ? 1 : 0) || b.items.length - a.items.length || a.label.localeCompare(b.label, 'ko'));
}
/** 목적별 — 이어진 목적마다(목적 번호순). 볼 수 없는 목적은 «볼 수 없는 목적» 한 묶음, 목적이 없는 항목은 맨 뒤. */
export function goalGroups(items: readonly PlanItem[]): Array<Group<PlanItem> & { goalId: number | null }> {
  const by = new Map<string, Group<PlanItem> & { goalId: number | null }>();
  for (const x of items) {
    const key = !x.goal ? '' : x.goal.hidden ? 'hidden' : String(x.goal.id);
    const g = by.get(key) ?? { key, goalId: x.goal && !x.goal.hidden ? x.goal.id : null, label: !x.goal ? '목적에 이어지지 않은 일' : x.goal.hidden ? '볼 수 없는 목적' : String(x.goal.statement ?? ''), items: [] };
    g.items.push(x);
    by.set(key, g);
  }
  const rank = (k: string): number => (k === '' ? 2 : k === 'hidden' ? 1 : 0);
  return [...by.values()].sort((a, b) => rank(a.key) - rank(b.key) || Number(a.key) - Number(b.key));
}
// ── 우선순위 알약 · 백로그(#6639) ──────────────────────────────────────────────────────────────────
/** 우선순위의 차례 — 급한 것부터. */
export const PRIORITY_ORDER: readonly string[] = ['urgent', 'high', 'normal', 'low'];
/** 우선순위 알약의 글과 색조 — 긴급 bad · 높음 watch · 보통 · 낮음은 색 없이. 우선순위를 정하지 않은 항목은 알약이 없다(null).
 *  예전에는 화면이 «보통» 만 빼고 그려서 보통인 항목과 안 정한 항목이 똑같아 보였다(12/18 회의 «보통은 왜 라벨이 안 붙어»). */
export function priorityPill(priority: string | null | undefined): { label: string; tone: string } | null {
  if (!priority) return null;
  return { label: PRIORITY_LABEL[priority] ?? priority, tone: priority === 'urgent' ? 'bad' : priority === 'high' ? 'watch' : '' };
}
/** 서버가 주는 차례(sort 다음 번호). */
const bySort = (a: Pick<PlanItem, 'id' | 'sort'>, b: Pick<PlanItem, 'id' | 'sort'>): number => a.sort - b.sort || a.id - b.id;
export interface BacklogFilter { track?: string | null; q?: string | null }
/** 백로그 거르기 — 구분 · 글 찾기(낱말이 모두 들어야 한다). 빈 칸은 거르지 않는다. 맡은 쪽으로는 거르지 않는다(백로그는 맡기는 자리가 아니라 쌓아 두는 자리다). */
export function backlogFilter(items: readonly PlanItem[], f: BacklogFilter): PlanItem[] {
  const words = String(f.q ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  return items.filter((x) => {
    if (f.track && x.track !== f.track) return false;
    if (!words.length) return true;
    const hay = [x.statement, x.detail_md ?? '', x.goal && !x.goal.hidden ? x.goal.statement ?? '' : ''].join('\n').toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}
// ── 쌓은 사람별 칸(#6639 고친 안, 원준 2026-12-21 «담당자를 지정한다고 생각하지 말고 그냥 쌓아둔다고 생각하고 … 누가 쌓느냐만 구분») ──
/** 백로그에 그 일을 쌓은 쪽 — 계획 항목의 created_by(구성원 id 또는 'agent:<key>'). member_id 는 얼굴 명부의 열쇠(에이전트는 이어진 구성원). */
export interface Stacker { id: string; name: string; agent: boolean; member_id: string | null }
export interface StackerCol { key: string; who: Stacker; me: boolean; items: PlanItem[] }
/** 얼굴 명부의 한 줄(lib/avatar.ts peopleFaces) — 에이전트 구성원은 kind 가 'agent' 다. */
export interface PersonLite { id: string; name: string; kind?: string; /** 에이전트만 — 멈췄거나 물러났으면 false */ active?: boolean }
/** 쌓은 쪽의 이름과 종류 — 명부에서 찾고, 'agent:<key>' 는 항목에 실린 얼굴(맡은 쪽 · 함께 하는 쪽)에서 이름을 찾는다. 못 찾으면 적힌 글 그대로. */
export function stackerOf(id: string | null | undefined, people: ReadonlyArray<PersonLite> = [], items: readonly PlanItem[] = []): Stacker {
  const key = String(id ?? '');
  if (!key) return { id: '', name: '알 수 없음', agent: false, member_id: null };
  if (key.startsWith('agent:')) {
    let seen: Owner | null = null;
    for (const x of items) { seen = [x.owner, ...(x.with ?? [])].find((o) => !!o && o.id === key) ?? null; if (seen) break; }
    return { id: key, name: seen?.name || key.slice(6), agent: true, member_id: seen?.member_id ?? null };
  }
  const p = people.find((m) => m.id === key);
  if (p) return { id: key, name: p.name || key, agent: p.kind === 'agent', member_id: key };
  let seen: Owner | null = null;
  for (const x of items) { seen = [x.owner, ...(x.with ?? [])].find((o) => !!o && (o.id === key || o.member_id === key)) ?? null; if (seen) break; }
  return { id: key, name: seen?.name || key, agent: seen?.kind === 'agent', member_id: key };
}
/**
 * 백로그를 쌓은 사람별 칸으로 나눈다. 차례: 나 → 다른 사람(이름 가나다) → 에이전트(이름 가나다). 칸 안은 서버와 같은 차례(sort 다음 번호).
 *  내 칸은 쌓은 일이 없어도 선다(한 줄 더하기가 거기 있다). 남의 칸은 일이 있을 때만 선다. faces = 이름을 찾을 항목(거르기 전 전체 · 기본은 items).
 */
export function backlogStackers(items: readonly PlanItem[], me: string | null | undefined, people: ReadonlyArray<PersonLite> = [], faces: readonly PlanItem[] = items): StackerCol[] {
  const mine = String(me ?? '');
  const by = new Map<string, StackerCol>();
  if (mine) by.set(mine, { key: mine, who: stackerOf(mine, people, faces), me: true, items: [] });
  for (const x of items) {
    const key = String(x.created_by ?? '');
    let col = by.get(key);
    if (!col) { col = { key, who: stackerOf(key, people, faces), me: false, items: [] }; by.set(key, col); }
    col.items.push(x);
  }
  const rank = (c: StackerCol): number => (c.me ? 0 : c.who.agent ? 2 : 1);
  const cols = [...by.values()].sort((a, b) => rank(a) - rank(b) || a.who.name.localeCompare(b.who.name, 'ko') || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  for (const c of cols) c.items.sort(bySort);
  return cols;
}
/** 칸 하나가 이보다 좁아지면 사람마다 한 줄로 바꾼다(px). */
export const BACKLOG_COL_MIN = 260;
/** 화면(애자일 칸)이 이 폭 이하면 칸을 위아래로 쌓는다(px) — ui/agile.css 의 @container aj (max-width: 640px) 와 같은 값. */
export const BACKLOG_STACK_MAX = 640;
/** 사람마다 한 줄(가로로 넘기는 줄)로 그릴지 — 칸 수로 나눈 폭이 BACKLOG_COL_MIN 보다 좁을 때. 좁은 화면(쌓이는 폭)에서는 칸을 그대로 위아래로 쌓는다.
 *  width = 칸들이 나눠 쓸 폭, containerWidth = 애자일 칸의 폭(기본 width). 폭을 아직 못 쟀으면(0) 칸으로 둔다.
 *  was = 지금 줄로 그려져 있나 — 그때는 폭이 24px 더 넓어져야 칸으로 돌아간다(세로 스크롤 막대가 생겼다 사라지며 경계에서 오락가락하지 않게). */
export function backlogUseLanes(cols: number, width: number, containerWidth: number = width, was = false): boolean {
  if (!(cols > 0) || !(width > 0) || containerWidth <= BACKLOG_STACK_MAX) return false;
  return (width - (was ? 24 : 0)) / cols < BACKLOG_COL_MIN;
}
/** 쌓아 둔 지 이 날수를 넘으면 «2주 넘음» 이다. */
export const BACKLOG_OLD_DAYS = 14;
/** 쌓은 날(created_at)의 달력 날짜 — 보는 사람의 시간대로. 못 읽으면 null.
 *  서버는 시간대가 붙은 시각(ISO · 끝에 Z)을 준다. 시간대 없는 시각 글은 브라우저가 이곳 시각으로 읽는다. */
export function stackedDay(createdAt: string | null | undefined): string | null {
  if (!createdAt) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(createdAt)) return createdAt;
  const d = new Date(createdAt);
  if (Number.isNaN(d.getTime())) return null;
  const two = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}
/** 날짜를 «MM/DD» 로(두 자리씩) — 백로그 카드의 기한 · 쌓은 날. */
export const mmdd = (d: string | null | undefined): string => (d ? `${d.slice(5, 7)}/${d.slice(8, 10)}` : '');
/** 쌓은 날 곁말 — «12/18» · 14일을 넘겼으면 «12/02 · 2주 넘음»(old). 쌓은 날을 모르면 null. today = YYYY-MM-DD. */
export function backlogAge(createdAt: string | null | undefined, today: string): { day: string; label: string; old: boolean } | null {
  const day = stackedDay(createdAt);
  if (!day) return null;
  const old = Math.round((utc(today) - utc(day)) / 86_400_000) > BACKLOG_OLD_DAYS;
  return { day, label: old ? `${mmdd(day)} · 2주 넘음` : mmdd(day), old };
}
/** 한눈에 보기를 켰는지 기억하는 자리 — 사람마다 따로(같은 브라우저를 여럿이 써도 섞이지 않게). */
export const backlogSumKey = (me: string | null | undefined): string => `lively_agile_backlog_sum:${String(me ?? '') || 'anon'}`;
/** 백로그 한눈에 — 거르기와 상관없이 백로그 전체를 센다. old = 2주 넘게 쌓인 일. 맡은 쪽은 세지 않는다(백로그에서는 맡기지 않는다). */
export function backlogCounts(items: readonly PlanItem[], today: string): { total: number; hot: number; unprioritized: number; proposed: number; old: number } {
  const n = (f: (x: PlanItem) => boolean): number => items.filter(f).length;
  return { total: items.length, hot: n((x) => x.priority === 'urgent' || x.priority === 'high'), unprioritized: n((x) => !x.priority || !PRIORITY_ORDER.includes(x.priority)),
    proposed: n((x) => x.status === 'proposed'), old: n((x) => !!backlogAge(x.created_at, today)?.old) };
}
/** 항목을 넣을 수 있는 주기 — 열린 것(계획 중 · 진행 중)만, 이른 것부터. */
export function openCycles(cycles: ReadonlyArray<Cycle>): Cycle[] {
  return cycles.filter((c) => c.status === 'planned' || c.status === 'active').sort((a, b) => (a.period[0] < b.period[0] ? -1 : a.period[0] > b.period[0] ? 1 : a.id - b.id));
}
/** 백로그에서 «넣을 주기» 의 기본 — 오늘을 품은 열린 주기(둘이면 진행 중인 것), 없으면 가장 가까운 열린 주기(거리가 같으면 올 주기). 열린 주기가 없으면 null. */
export function pickTargetCycle(cycles: ReadonlyArray<Cycle>, today: string): Cycle | null {
  const open = openCycles(cycles);
  const holds = open.filter((c) => c.period[0] <= today && today <= c.period[1]);
  if (holds.length) return holds.find((c) => c.status === 'active') ?? holds[0];
  let best: Cycle | null = null, gap = Infinity;
  for (const c of open) {
    const ahead = c.period[0] > today;
    const g = ahead ? utc(c.period[0]) - utc(today) : utc(today) - utc(c.period[1]);
    if (g < gap || (g === gap && ahead)) { best = c; gap = g; }
  }
  return best;
}
/** 끌어다 놓은 뒤 보낼 고침 한 줄 — 차례(sort)만 바뀐다. */
export interface BacklogChange { id: number; sort: number }
/**
 * 백로그에서 항목을 끌어다 놓은 뒤 보낼 고침 — 바뀐 항목만 돌려준다(옮긴 항목이 맨 앞).
 *  toKey = 놓은 칸(쌓은 쪽 · created_by), beforeId = 그 카드 앞에 놓는다(null = 칸 맨 끝 · 못 찾으면 맨 끝).
 *  같은 칸 안에서 차례만 바꾼다 — 다른 사람 칸에는 놓을 수 없다(쌓은 사람은 바뀌지 않는다 · 빈 배열).
 *  차례는 서버가 (sort, 번호)로 세우므로 옮긴 항목의 sort 하나로 그 자리에 설 수 있으면 그것만 고치고, 앞뒤 사이에 빈 차례가 없으면 뒤 항목을 필요한 데까지 민다.
 */
export function backlogMove(items: readonly PlanItem[], moveId: number, toKey: string, beforeId: number | null): BacklogChange[] {
  const keyOf = (x: PlanItem): string => String(x.created_by ?? '');
  const it = items.find((x) => x.id === moveId);
  if (!it || keyOf(it) !== toKey) return [];
  const all = items.filter((x) => keyOf(x) === toKey).sort(bySort);
  const rest = all.filter((x) => x.id !== moveId);
  //  자기 자신 앞에 놓았으면 제자리다 — 지금 바로 뒤에 선 카드 앞으로 읽는다.
  if (beforeId === moveId) { const self = all.findIndex((x) => x.id === moveId); beforeId = all[self + 1]?.id ?? null; }
  let at = beforeId == null ? rest.length : rest.findIndex((x) => x.id === beforeId);
  if (at < 0) at = rest.length;
  const order = [...rest.slice(0, at), it, ...rest.slice(at)];
  const sorts = new Map<number, number>();
  type At = [sort: number, id: number];
  const lt = (a: At, b: At): boolean => a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);
  const p = order[at - 1], n = order[at + 1];
  const fits = (s: number): boolean => (!p || lt([p.sort, p.id], [s, it.id])) && (!n || lt([s, it.id], [n.sort, n.id]));
  const one = [it.sort, ...(p ? [p.sort, p.sort + 1] : []), ...(n ? [n.sort, n.sort - 1] : [])].find(fits);
  if (one !== undefined) sorts.set(it.id, one);
  else {
    let prev: At | null = null;
    for (const x of order) {
      let v = x.sort;
      if (prev && (x === it || !lt(prev, [v, x.id]))) v = x.id > prev[1] ? prev[0] : prev[0] + 1;
      sorts.set(x.id, v);
      prev = [v, x.id];
    }
  }
  const out: BacklogChange[] = [];
  for (const x of [it, ...rest]) {
    const s = sorts.get(x.id);
    if (s !== undefined && s !== x.sort) out.push({ id: x.id, sort: s });
  }
  return out;
}
// ── 항목 모달(#6639) — 고치고 저장 ─────────────────────────────────────────────────────────────────
//  서랍은 칸을 고칠 때마다 바로 보냈고 글 칸은 초점을 잃어야 보냈다(12/11 회의 «내가 엔터를 안 쳐서 그런가?» · 계획 항목 56 «쓰다가 날라가는 문제»).
//  모달은 고친 것을 담아 두었다가 [저장] 에 바뀐 칸만 한 번에 보낸다(plan_item_set 은 여러 칸을 한 번에 받는다). 무엇을 보낼지는 여기서 값으로 센다.
/** 모달이 담아 두는 칸 — 전부 글이다(고르기 칸의 값 그대로). 맡은 사람 · 함께 하는 사람은 ownerToken, 주기 '' = 백로그, 빈 글 = 정하지 않음. */
export interface ItemDraft {
  statement: string; detail: string; owner: string; with: string[]; priority: string; status: string; due: string; cycle: string; track: string; goal: string; measure: string;
}
export type DraftKey = keyof ItemDraft;
/** 칸의 이름 — «고친 곳» 을 말로 보일 때(단추의 title). 차례는 화면의 차례다. */
export const DRAFT_LABEL: Readonly<Record<DraftKey, string>> = {
  statement: '제목', owner: '맡은 사람', with: '함께 하는 사람', priority: '우선순위', status: '상태', due: '기한', cycle: '주기', track: '구분', detail: '자세한 내용', goal: '이어진 목적', measure: '지표',
};
/** 맡은 쪽을 고르기 칸의 값으로 — 사람은 구성원 id, 구성원으로 이어진 에이전트는 그 구성원 id(명부에 그렇게 선다), 그 밖의 에이전트는 'agent:<key>', 없으면 ''. */
export const ownerToken = (o: Owner | null | undefined): string =>
  (!o ? '' : o.kind === 'agent' ? (o.member_id ? String(o.member_id) : `agent:${o.key ?? o.id.replace(/^agent:/, '')}`) : o.id);
/** 고르기 칸의 값을 서버에 보낼 꼴로 — {member} · {agent} · {none:true}. 에이전트의 구성원 id 를 {member} 로 보내면 서버가 그 에이전트로 읽는다. */
export const ownerArg = (token: string): Record<string, unknown> => (!token ? { none: true } : token.startsWith('agent:') ? { agent: token.slice(6) } : { member: token });
const oneLine = (s: string | null | undefined): string => String(s ?? '').replace(/\s*[\r\n]+\s*/g, ' ').trim();   // 결과는 한 줄이다
const prose = (s: string | null | undefined): string => String(s ?? '').replace(/\r\n?/g, '\n').trim();          // 자세한 내용 — 줄바꿈은 그대로
/** 함께 하는 사람 — 맡은 사람과 겹치는 쪽 · 빈 값 · 같은 쪽 두 번은 뺀다(서버도 그렇게 읽는다). */
const coOwners = (d: Pick<ItemDraft, 'owner' | 'with'>): string[] => [...new Set(d.with.filter((t) => t && t !== d.owner))];
const sameSet = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n');
/** 서버의 항목을 모달의 칸으로. 볼 수 없는 목적도 번호는 들고 있다(안 건드리면 그대로 남게). */
export function itemDraftOf(x: Pick<PlanItem, 'statement' | 'status' | 'track' | 'cycle_id' | 'owner' | 'goal'> & Partial<Pick<PlanItem, 'detail_md' | 'with' | 'priority' | 'due_on' | 'measure'>>): ItemDraft {
  return {
    statement: x.statement ?? '', detail: x.detail_md ?? '', owner: ownerToken(x.owner), with: (x.with ?? []).map(ownerToken), priority: x.priority ?? '', status: x.status, due: x.due_on ?? '',
    cycle: x.cycle_id != null ? String(x.cycle_id) : '', track: x.track, goal: x.goal ? String(x.goal.id) : '', measure: x.measure ? String(x.measure.id) : '',
  };
}
/** 새 항목의 빈 칸 — 미리 채울 것(그 칸의 맡은 사람 · 상태 · 지금 주기)만 받는다. */
export const blankDraft = (pre: Partial<ItemDraft> = {}): ItemDraft =>
  ({ statement: '', detail: '', owner: '', with: [], priority: '', status: 'planned', due: '', cycle: '', track: 'sprint', goal: '', measure: '', ...pre });
/** 한 칸이 같은가 — 글은 앞뒤 빈칸을 떼고(결과는 한 줄로) 견주고, 함께 하는 사람은 차례 없이 견준다. */
function sameField(k: DraftKey, a: ItemDraft, b: ItemDraft): boolean {
  if (k === 'statement') return oneLine(a.statement) === oneLine(b.statement);
  if (k === 'detail') return prose(a.detail) === prose(b.detail);
  if (k === 'with') return sameSet(coOwners(a), coOwners(b));
  return a[k] === b[k];
}
/**
 * 고친 칸 — 원래(orig)와 지금(now)이 다른 칸의 이름(화면의 차례). 개수가 «고친 곳 N» 이다.
 *  지표는 목적에 딸린 칸이다 — 목적을 바꾸면 앞 목적의 지표는 서버가 뗀다. 그래서 목적을 바꿨을 때는 새 지표를 골랐을 때만, 목적이 없으면 세지 않는다.
 */
export function draftChanges(orig: ItemDraft, now: ItemDraft): DraftKey[] {
  const out = (Object.keys(DRAFT_LABEL) as DraftKey[]).filter((k) => k !== 'measure' && !sameField(k, orig, now));
  if (now.goal && (now.goal !== orig.goal ? now.measure !== '' : now.measure !== orig.measure)) out.push('measure');
  return out;
}
/** 저장을 막는 까닭 — 없으면 null. 제목은 비울 수 없다(화면은 이 글을 제목 칸 아래에 보인다). */
export const draftProblem = (now: Pick<ItemDraft, 'statement'>): string | null => (oneLine(now.statement) ? null : '제목을 적어 주세요');
/**
 * 고친 칸만 담은 저장 body(plan_item_set 에 id 와 함께 보낸다) — 고친 것이 없으면 null.
 *  비운 칸은 clear 에 이름을 싣는다(자세한 내용 · 우선순위 · 기한 · 주기 · 목적 · 지표). 맡은 사람을 비우면 {none:true}, 함께 하는 사람은 통째로 맞춘다([] = 비움).
 *  제목이 비어 있으면 그 칸은 싣지 않는다(draftProblem 이 먼저 막는다).
 */
export function draftBody(orig: ItemDraft, now: ItemDraft): Record<string, unknown> | null {
  const ch = new Set(draftChanges(orig, now));
  const body: Record<string, unknown> = {}, clear: string[] = [];
  const put = (k: DraftKey, name: string, v: unknown): void => { if (!ch.has(k)) return; if (v === '' || v == null) clear.push(name); else body[name] = v; };
  if (ch.has('statement') && oneLine(now.statement)) body.statement = oneLine(now.statement);
  put('detail', 'detail_md', prose(now.detail));
  if (ch.has('owner')) body.owner = ownerArg(now.owner);
  if (ch.has('with')) body.with = coOwners(now).map(ownerArg);
  put('priority', 'priority', now.priority);
  if (ch.has('status')) body.status = now.status;
  put('due', 'due_on', now.due);
  put('cycle', 'cycle_id', now.cycle ? Number(now.cycle) : '');
  if (ch.has('track')) body.track = now.track;
  put('goal', 'goal_id', now.goal ? Number(now.goal) : '');
  put('measure', 'measure_id', now.measure ? Number(now.measure) : '');
  if (clear.length) body.clear = clear;
  return Object.keys(body).length ? body : null;
}
/** 새 항목을 적는 body — 채운 칸만 싣는다. 맡은 사람은 늘 싣는다(안 실으면 서버가 적은 사람으로 채운다 · 비웠으면 {none:true}). */
export function newItemBody(now: ItemDraft): Record<string, unknown> {
  const co = coOwners(now), detail = prose(now.detail);
  return {
    statement: oneLine(now.statement), owner: ownerArg(now.owner), track: now.track,
    ...(now.cycle ? { cycle_id: Number(now.cycle) } : {}), ...(now.status && now.status !== 'planned' ? { status: now.status } : {}),
    ...(co.length ? { with: co.map(ownerArg) } : {}), ...(detail ? { detail_md: detail } : {}), ...(now.priority ? { priority: now.priority } : {}), ...(now.due ? { due_on: now.due } : {}),
    ...(now.goal ? { goal_id: Number(now.goal), ...(now.measure ? { measure_id: Number(now.measure) } : {}) } : {}),
  };
}
/** 백로그 항목을 주기에 넣는 body — 고친 것이 있으면 함께 싣는다. 제안은 제안인 채, 나머지는 계획으로(보드의 [넣기] 와 같다).
 *  모달에서 상태를 직접 골랐으면(고친 곳에 센 것) 그 상태로 넣는다. */
export function putInBody(orig: ItemDraft, now: ItemDraft, cycleId: number): Record<string, unknown> {
  const body = draftBody(orig, { ...now, cycle: String(cycleId) }) ?? {};
  if (now.status === orig.status) { if (now.status === 'proposed') delete body.status; else body.status = 'planned'; }
  return { ...body, cycle_id: cycleId };
}
/** 지우기 — 서버에 지우는 길이 없다. «버림» 으로 닫고 주기에서 빼면 어느 목록에도 안 보인다(주기 다시 열기가 사본을 거두는 것과 같은 방식 · 기록은 남는다). */
export const REMOVED_NOTE = '지움';
export const removeItemBody = (id: number): Record<string, unknown> => ({ id, status: 'dropped', clear: ['cycle_id'], close_note: REMOVED_NOTE });
/** 지우기를 되돌리는 body — 지우기 전의 상태 · 주기 · 닫은 까닭으로. 되돌릴 길이 없으면 null:
 *  넘긴 항목(carried_over · 화면은 지우기를 내지 않는다)과 닫힌 주기의 항목(서버가 닫힌 주기에는 다시 넣지 않는다 · 화면은 되돌리기를 내지 않는다). */
export function restoreItemBody(x: Pick<PlanItem, 'id' | 'status' | 'cycle_id'> & { close_note?: string | null }, closedCycle = false): Record<string, unknown> | null {
  if (x.status === 'carried_over' || (closedCycle && x.cycle_id != null)) return null;
  return { id: x.id, status: x.status, ...(x.cycle_id != null ? { cycle_id: x.cycle_id } : {}), ...(x.close_note ? { close_note: x.close_note } : {}) };
}
/** 닫으려 할 때(✕ · Esc · 바깥 누르기 · 뒤로 가기 · 다른 항목으로) — 고친 것이 있으면 묻고(ask), 보내는 중이면 기다리고(wait), 없으면 닫는다(close). */
export const closeVerdict = (changes: number, saving = false): 'close' | 'ask' | 'wait' => (saving ? 'wait' : changes > 0 ? 'ask' : 'close');
/** 확인 창(항목 모달 위에 뜨는 작은 창)의 단추 — side = 아래 줄의 어느 쪽에 서는가, tone = 강조(primary) · 빨강(danger). */
export interface AskButton { key: 'save' | 'discard' | 'cancel' | 'remove'; label: string; side: 'left' | 'right'; tone: '' | 'primary' | 'danger' }
/** 확인 창이 보일 것 — focus = 열릴 때 초점을 둘 단추, submit = Ctrl/⌘+Enter 가 누르는 단추(없으면 null). Esc 와 바깥 누르기는 늘 «취소» 다. */
export interface AskSpec { title: string; text: string; buttons: AskButton[]; focus: AskButton['key']; submit: AskButton['key'] | null }
/**
 * 확인 창 — close = 저장하지 않고 닫으려 할 때, remove = 삭제할 때. undoable = 삭제를 바로 되돌릴 수 있는가(닫힌 주기의 항목은 못 한다).
 *  닫기 물음은 세 갈래다: [저장 안 함](왼쪽 · 고친 것을 버리고 가려던 곳으로) · [취소](창만 닫고 계속 고친다) · [저장](강조 · 저장하고 가려던 곳으로).
 *  삭제 물음의 초점은 [취소] 에 둔다(Enter 한 번에 지워지지 않게).
 */
export function askSpec(kind: 'close' | 'remove', undoable = true): AskSpec {
  if (kind === 'remove') return { title: '이 항목을 삭제할까요?', text: undoable ? '목록에서 사라져요. 바로 되돌릴 수 있어요.' : '목록에서 사라져요.',
    buttons: [{ key: 'cancel', label: '취소', side: 'right', tone: '' }, { key: 'remove', label: '삭제', side: 'right', tone: 'danger' }], focus: 'cancel', submit: null };
  return { title: '저장하지 않은 내용이 있어요', text: '저장하지 않고 닫으면 고친 내용이 사라져요.',
    buttons: [{ key: 'discard', label: '저장 안 함', side: 'left', tone: '' }, { key: 'cancel', label: '취소', side: 'right', tone: '' }, { key: 'save', label: '저장', side: 'right', tone: 'primary' }], focus: 'save', submit: 'save' };
}
/** 확인 창에 답한 뒤(저장했거나 저장 안 함) 갈 주소 — 가려던 곳(then)이 있으면 거기로, 주소가 이미 떠나 있으면(away) 지금 주소(here) 그대로, 아니면 모달만 닫은 주소(closed). */
export const askDest = (ask: { then: string | null; away: boolean } | null, here: string, closed: string): string => ask?.then || (ask?.away ? here : closed);
/** 앞 · 다음 항목 — order 는 지금 화면에 보이는 차례(거르기 포함). at = 몇 번째(0부터 · 목록에 없으면 -1 이고 앞뒤도 없다). */
export function stepItems(order: readonly number[], id: number | null): { prev: number | null; next: number | null; at: number; total: number } {
  const ids = [...new Set(order)];
  const at = id == null ? -1 : ids.indexOf(id);
  return { prev: at > 0 ? ids[at - 1] : null, next: at >= 0 && at < ids.length - 1 ? ids[at + 1] : null, at, total: ids.length };
}
/** 계획 탭에 보이는 차례 — 보기 방식대로(보드는 칸 차례 · 사람별과 목적별은 묶음 차례) 그리고 아래 백로그 칸. 두 번 보이는 항목(함께 하는 사람의 묶음)은 처음 자리로 센다. */
export function planOrder(view: string, items: readonly PlanItem[], backlog: readonly PlanItem[] = []): number[] {
  const shown = view === 'table' ? [...items] : view === 'people' ? peopleGroups(items).flatMap((g) => g.items) : view === 'goals' ? goalGroups(items).flatMap((g) => g.items) : boardGroups(items).flatMap((g) => g.items);
  return [...new Set([...shown, ...backlog].map((x) => x.id))];
}
/** 그사이 서버의 항목이 바뀌었나(20초마다 다시 읽을 때) — 고친 때(updated_at)로 본다. 못 읽은 값은 바뀐 것으로 치지 않는다. */
export const itemStale = (mine: string | null | undefined, theirs: string | null | undefined): boolean => !!mine && !!theirs && mine !== theirs;
/**
 * 서버의 새 값(fresh)을 받아들이되 내가 고친 칸은 그대로 둔다 — base 는 내가 고치기 시작한 값이다.
 *  «다른 사람이 이 항목을 고쳤어요 [새로 불러오기]» 와 저장 뒤(보내는 사이에 더 적은 글)가 쓴다.
 */
export function rebaseDraft(base: ItemDraft, now: ItemDraft, fresh: ItemDraft): ItemDraft {
  const out: ItemDraft = { ...fresh, with: [...fresh.with] };
  for (const k of Object.keys(DRAFT_LABEL) as DraftKey[]) if (!sameField(k, base, now)) (out as unknown as Record<string, unknown>)[k] = k === 'with' ? [...now.with] : now[k];
  return out;
}
/** 상태 고르기의 줄 — 계획 · 진행 · 끝냄 · 버림. 닫힌 주기의 항목은 다시 열지 않는다(지금 상태와 끝냄 · 버림만). 넘긴 항목은 고르지 않는다(빈 배열). */
export function statusChoices(status: string, closedCycle = false): string[] {
  if (status === 'carried_over') return [];
  const from = status === 'proposed' ? 'planned' : status;
  return closedCycle ? [...new Set([from, 'done', 'dropped'])] : ['planned', 'active', 'done', 'dropped'];
}
/** [더 보기] 를 펼친 채 열까 — 접어 둔 칸(목적 · 지표 · 실행 · 스크럼 줄 · 몇 주기째 · 복사해 온 항목) 가운데 하나라도 값이 있으면. */
export function itemHasMore(x: Pick<PlanItem, 'goal'> & Partial<Pick<PlanItem, 'measure' | 'projects' | 'copied_from_id'>> & { scrum_lines?: readonly unknown[]; carried_chain?: readonly unknown[] }): boolean {
  return !!(x.goal || x.measure || x.projects?.length || x.scrum_lines?.length || x.carried_chain?.length || x.copied_from_id != null);
}

/** 붙은 실행 한 줄 — «실행 3개 · 2개 끝» · 없으면 «실행 없음». 세션 없이 하는 일은 없는 것이 정상이라 경고로 쓰지 않는다. */
export function progressText(x: Pick<PlanItem, 'progress'>): string {
  const { linked, done } = x.progress;
  return linked ? `실행 ${linked}개${done ? ` · ${done}개 끝` : ''}` : '실행 없음';
}
/** 주기의 한 줄 요약 — «6개 가운데 2개 끝냄». */
export const cycleProgress = (total: number, done: number): string => (total ? `${total}개 가운데 ${done}개 끝냄` : '아직 항목이 없어요');

// ── 날짜 — 'YYYY-MM-DD' 글자로 다룬다 ─────────────────────────────────────────────────────────
const utc = (d: string): number => Date.parse(`${d}T00:00:00Z`);
export const addDays = (d: string, n: number): string => new Date(utc(d) + n * 86_400_000).toISOString().slice(0, 10);
export const weekdayOf = (d: string): number => new Date(utc(d)).getUTCDay();   // 0 일 … 6 토
export const mondayOf = (d: string): string => addDays(d, -((weekdayOf(d) + 6) % 7));
const WEEKDAY_KO = ['일', '월', '화', '수', '목', '금', '토'];
/** «12/7 (월)» */
export const dayLabel = (d: string): string => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))} (${WEEKDAY_KO[weekdayOf(d)]})`;
export const shortDay = (d: string | null | undefined): string => (d ? `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}` : '');
/** 직전 영업일 — 월요일이면 지난 금요일. */
export function prevBusinessDay(d: string): string {
  const w = weekdayOf(d);
  return addDays(d, w === 1 ? -3 : w === 0 ? -2 : -1);
}
/** 한 주의 보여 줄 날 — 월~금. 주말에 쓴 것이 있으면 그 날도. */
export function weekDays(monday: string, written: ReadonlySet<string>): string[] {
  const days = [0, 1, 2, 3, 4].map((n) => addDays(monday, n));
  for (const n of [5, 6]) { const d = addDays(monday, n); if (written.has(d)) days.push(d); }
  return days;
}
/** 주기의 기간 한 줄 — «12/7 ~ 12/13». */
export const periodLabel = (c: Pick<Cycle, 'period'>): string => `${shortDay(c.period[0])} ~ ${shortDay(c.period[1])}`;

// ── 주기 닫기 되돌리기 · 다시 열기 ─────────────────────────────────────────────────────────────────
/** 닫을 때 못 끝낸 일이 넘어갈 주기 — 서버(plan_cycle_set)와 같은 규칙: 이 주기 끝날보다 뒤에(엄격히) 시작하는 가장 이른 주기. 없으면 null(서버가 같은 길이로 만든다). */
export function nextCycleOf(cycle: Pick<Cycle, 'period'>, cycles: ReadonlyArray<Cycle>): Cycle | null {
  let best: Cycle | null = null;
  for (const c of cycles) if (c.period[0] > cycle.period[1] && (!best || c.period[0] < best.period[0])) best = c; // 자기 자신은 끝날 뒤에 시작할 수 없어 저절로 빠진다
  return best;
}
/** 넘겨받은 쪽 사본 — 다시 열 때 읽어 온 것(plan_item_get). */
export interface CarriedCopy { id: number; status: string; cycle?: { status: string } | null; projects?: ReadonlyArray<{ id: number }> }
export interface ReopenStep { orig: number; copy: number; origStatus: string; addToOrig: number[]; removeFromCopy: number[] }
/** 다시 열 때 할 일 — 넘김인 항목마다 사본이 아직 «계획 · 진행» 이고 그 주기가 열려 있으면 되가져온다(원래 상태: 닫기 직전 것, 모르면 사본의 지금 것).
 *  사본에 새로 이은 실행은 원래 항목으로 옮기고 사본의 고리는 모두 뗀다. 그 밖의 사본(끝냄 · 버림 · 다시 넘김 · 닫힌 주기 · 못 읽음)은 그대로 둔다(kept). */
export function reopenPlan(items: ReadonlyArray<Pick<PlanItem, 'id' | 'status' | 'carried_to_id' | 'projects'>>, copies: ReadonlyMap<number, CarriedCopy | null>,
  prev?: ReadonlyMap<number, string>): { steps: ReopenStep[]; kept: number[] } {
  const steps: ReopenStep[] = [], kept: number[] = [];
  for (const x of items) {
    if (x.status !== 'carried_over' || x.carried_to_id == null) continue;
    const t = copies.get(x.carried_to_id) ?? null;
    if (!t || (t.status !== 'planned' && t.status !== 'active') || t.cycle?.status === 'closed') { kept.push(x.id); continue; }
    const mine = new Set((x.projects ?? []).map((p) => p.id));
    const theirs = (t.projects ?? []).map((p) => p.id);
    steps.push({ orig: x.id, copy: t.id, origStatus: prev?.get(x.id) ?? t.status, addToOrig: theirs.filter((id) => !mine.has(id)), removeFromCopy: theirs });
  }
  return { steps, kept };
}

// ── 줄 편집 ───────────────────────────────────────────────────────────────────────────────────
/** 편집기의 줄 → 저장할 줄. 빈 줄은 뺀다. 맨 앞 줄은 세부 항목이 될 수 없다(윗줄이 없다). */
export function cleanLines(lines: readonly Line[]): Line[] {
  const out: Line[] = [];
  for (const l of lines) {
    const body = String(l.body ?? '').trim();
    if (!body) continue;
    out.push({ ...l, body, depth: out.length && l.depth ? 1 : 0 });
  }
  return out;
}
/** 직전 영업일에 못 끝낸 윗줄 가운데 오늘 할 일에 아직 없는 것 — «오늘로» 넘길 후보. 같은 글이면 이미 넘긴 것으로 본다. */
export function carryCandidates(prev: readonly Line[], today: readonly Line[]): Line[] {
  const have = new Set(today.map((l) => l.body.trim()));
  return prev.filter((l) => !l.depth && !l.done && !have.has(l.body.trim()));
}
/** 넘겨 올 줄 — 처음 계획한 날을 남긴다(앞 줄에 있으면 그 날, 없으면 그 줄을 쓴 날). 번호는 떼어 새 줄로 넣는다. */
export const carried = (l: Line, fromDay: string): Line => ({ body: l.body, depth: 0, done: false, first_day: l.first_day ?? fromDay, plan_item_id: l.plan_item_id ?? null });
// ── 계획 항목에서 세션 열기 ────────────────────────────────────────────────────────────────────
/** 계획 항목에서 연 세션의 첫 지시 — 무슨 일인지(결과 한 줄 · 자세한 내용 · 기한)와, 그 세션의 프로젝트가 이 항목에 이어져 있다는 것. */
export function sessionPromptFor(x: Pick<PlanItem, 'id' | 'statement'> & { detail_md?: string | null; due_on?: string | null }): string {
  return [
    `계획 항목 #${x.id} «${x.statement.trim()}» 의 일을 진행해.`,
    x.detail_md && x.detail_md.trim() ? `\n자세한 내용:\n${x.detail_md.trim()}` : '',
    x.due_on ? `\n기한: ${x.due_on}` : '',
    `\n이 세션의 프로젝트는 이 계획 항목에 이어져 있다 — 목적 · 붙은 실행 · 스크럼에 적힌 줄은 plan_item_get {id:${x.id}} 로 본다.`,
  ].join('');
}

/** 한 날의 끝낸 비율(윗줄만 센다 — 세부 항목은 그 일을 쪼갠 것이다). 줄이 없으면 null. */
export function doneRatio(lines: readonly Line[]): number | null {
  const tops = lines.filter((l) => !l.depth);
  return tops.length ? tops.filter((l) => l.done).length / tops.length : null;
}

// ═══ 스크럼 · 회고 화면의 셈(#5918 — 원준이 만든 «스크럼 · 회고» 앱의 화면을 이 앱으로 옮기며 같이 왔다) ══════════════════
//  화면은 한 줄을 «항목» 으로 다룬다 — t 글 · l 들여쓰기(0 · 1) · d 끝냄 · c 처음 계획한 날. 저장할 때만 코어 기록의 줄(Line)로 바꾼다.
//  id(기록의 줄 번호) · pi(계획 항목) · cf(이어 온 Try) 는 그대로 실어 나르고, k 는 화면 안에서만 쓰는 열쇠다(저장 뒤 받은 번호를 그 줄에 단다).
export interface Item { t: string; l: number; d: boolean; c: string | null; id?: number | null; pi?: number | null; cf?: number | null; k?: string }
export const itemOfLine = (x: Line): Item => ({ t: String(x.body ?? ''), l: x.depth ? 1 : 0, d: !!x.done, c: x.first_day ?? null, id: x.id ?? null, pi: x.plan_item_id ?? null, cf: x.carried_from_id ?? null, k: x.id != null ? `i${x.id}` : undefined });
/** 저장할 줄 — 빈 글은 빼고(cleanLines) 기록이 받는 칸만 싣는다. */
export const linesOfItems = (items: readonly Item[]): Line[] => cleanLines(items.filter((x) => String(x.t || '').trim()).map((x) => ({
  ...(x.id != null ? { id: x.id } : {}), body: x.t, depth: x.l ? 1 : 0, done: !!x.d, first_day: x.c ?? null, plan_item_id: x.pi ?? null, ...(x.cf != null ? { carried_from_id: x.cf } : {}),
})));

// ── 같은 일 알아보기(규칙 — AI 를 쓰지 않는다) ──
//  넘겨 온 날짜(c) · 같은 글 · 비슷한 글(글자 두 개씩 겹침이 SIM 이상이거나, 한쪽이 다른 쪽을 품음). 원준 2026-12-05 «룰베이스로 이어서».
export const SIM = 0.6;
/** 넘겨 온 날짜가 맞으면 이만큼만 닮아도 같은 일로 본다(날짜만으로는 그날의 어느 일인지 모른다). */
export const C_SIM = 0.3;
/** 견줄 알맹이 — 맨 앞 (태그) · 끝의 (w/ 사람) · 끝의 (덧말) · 주소 · 빈칸과 문장부호를 뺀다. */
export function coreText(t: string): string {
  let s = String(t || '');
  s = s.replace(/^\s*(?:[(\[][^()\[\]]{1,12}[)\]]\s*)+/, '');
  s = s.replace(/\s*,?\s*(?:\(\s*w\/[^()]*\)|\bw\/\s*\S+)\s*$/i, '');
  for (let k = 0; k < 3; k++) { const s2 = s.replace(/\s*\([^()]*\)\s*$/, ''); if (s2 === s || s2.trim().length < 2) break; s = s2; }
  return s.toLowerCase().replace(/https?:\/\/\S+/g, '').replace(/[\s.,·:;!?~"'“”‘’()\[\]\-_/]+/g, '');
}
function bigrams(s: string): { g: Record<string, number>; n: number } {
  const g: Record<string, number> = {};
  let n = 0;
  for (let i = 0; i < s.length - 1; i++) { const k = s.substr(i, 2); g[k] = (g[k] || 0) + 1; n++; }
  return { g, n };
}
/** 두 글이 같은 일인 정도(0~1) — 알맹이가 같으면 1, 네 글자 이상이 다른 쪽에 들어 있으면 0.9, 아니면 두 글자씩 겹친 비율. */
export function simText(a: string, b: string): number {
  const x = coreText(a), y = coreText(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const s = x.length <= y.length ? x : y, l = s === x ? y : x;
  if (s.length >= 4 && l.indexOf(s) >= 0) return 0.9;
  const A = bigrams(x), B = bigrams(y);
  if (!A.n || !B.n) return 0;
  let inter = 0;
  for (const k of Object.keys(A.g)) if (B.g[k]) inter += Math.min(A.g[k], B.g[k]);
  return 2 * inter / (A.n + B.n);
}
/** a 다음 날부터 b 까지의 영업일 수(a < b). */
export function bizBetween(a: string, b: string): number {
  let n = 0, x = a;
  while (x < b) { x = addDays(x, 1); const w = weekdayOf(x); if (w >= 1 && w <= 5) n++; }
  return n;
}

// ── 붙여 넣은 글 읽기 — 슬랙의 • ◦ - 1. [ ] 와 «직전 영업일 한 일» 같은 제목을 알아본다 ──
const HEADS: ReadonlyArray<[RegExp, string]> = [
  [/^(직[전접]\s*영업일\s*(에\s*)?한\s*일|어제\s*한\s*일|지난\s*영업일\s*한\s*일)\s*:?$/, 'done'],
  [/^(오늘\s*(의\s*)?할\s*일|금일\s*할\s*일)\s*:?$/, 'plan'],
  [/^(메모|막힌\s*것|공유)\s*:?$/, 'note'],
  [/^keep(\s*[—–-].*)?\s*:?$/i, 'keep'],
  [/^problem(\s*[—–-].*)?\s*:?$/i, 'problem'],
  [/^try(\s*[—–-].*)?\s*:?$/i, 'try'],
];
const headOf = (s: string): string | null => { const t = s.replace(/[*_~`]/g, '').trim(); for (const [re, k] of HEADS) if (re.test(t)) return k; return null; };
/** 슬랙 글에서 복사하면 딸려 오는 *굵게* _기울임_ ~취소~ 표시와 줄 끝 쉼표를 걷는다. */
export function cleanSlack(s: string): string {
  const B = '(^|[\\s(\\[])', E = '(?=$|[\\s)\\].,:;!?])';
  for (const m of ['\\*', '_', '~']) s = s.replace(new RegExp(`${B}${m}(?=\\S)([^\\n]*?\\S)${m}${E}`, 'g'), '$1$2');
  return s.replace(/\s*[,，]\s*$/, '');
}
export interface Pasted { t: string; l: number; d: boolean; head: string | null }
/** 붙여 넣은 여러 줄 → 항목(제목 줄은 head 로 표시해 두고, 부르는 쪽이 칸을 나눈다). */
export function parseLines(text: string): Pasted[] {
  const out: Pasted[] = [];
  for (const raw of String(text).replace(/\r\n?/g, '\n').split('\n')) {
    if (!raw.trim()) continue;
    const ind = (/^[ \t ]*/.exec(raw)?.[0] ?? '').replace(/\t/g, '    ').length;
    let s = raw.trim().replace(/^>\s?/, '').trim(), l = ind >= 2 ? 1 : 0, d = false;
    const bm = /^([-*•·◦▪▫○●–]|\d{1,2}[.)])\s+/.exec(s);
    if (bm) { if (/[◦○▫]/.test(bm[1])) l = 1; s = s.slice(bm[0].length); }
    const cm = /^\[( |x|X)?\]\s*/.exec(s);
    if (cm) { d = /x/i.test(cm[1] || ''); s = s.slice(cm[0].length); }
    s = cleanSlack(s);
    if (!s.trim()) continue;
    out.push({ t: s, l, d, head: cm ? null : headOf(s) });   // 슬랙 KPT 틀은 제목도 «• Keep — …» 처럼 글머리가 붙어 있다
  }
  return out;
}

// ── 슬랙에서 가져오기 — 슬랙 채널의 스크럼 글로 빈 날을 채운다(원준 2026-12-09 «빈거만 채우고 있는걸 수정하진 못하게») ──
/** 서버(scrum_slack_read)가 돌려주는 글 하나 — day 는 스레드를 연 글의 날(워크스페이스 시간대). */
export interface SlackMsg { ts: string; day: string; written_at: string; member: string | null; text: string; slack_user?: string }
/** 슬랙 원문의 표기(사람 · 채널 · 주소 · &amp;)를 글로 푼다. */
export function slackPlain(s: string): string {
  return String(s || '')
    .replace(/<@[UW][A-Z0-9]+\|([^>]+)>/g, '@$1').replace(/<@[UW][A-Z0-9]+>/g, '')
    .replace(/<#[CG][A-Z0-9]+\|([^>]*)>/g, '#$1').replace(/<!(?:here|channel|everyone)[^>]*>/g, '')
    .replace(/<((?:https?|mailto):[^|>]+)\|([^>]+)>/g, '$2').replace(/<((?:https?|mailto):[^>]+)>/g, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}
export interface ScrumPost { member: string; day: string; ts: string; written_at: string; prev: Pasted[]; today: Pasted[]; note: string }
/** 슬랙 글 하나 → 스크럼(«오늘 할 일» 제목과 그 아래 줄이 있어야 스크럼이다). 들여쓰기는 제목이 아닌 줄 가운데 가장 얕은 것을 0 으로 잰다 — 줄마다 앞에 빈칸 하나를 둔 글이 통째로 세부 항목이 되지 않게. */
export function scrumPostOf(text: string): { prev: Pasted[]; today: Pasted[]; note: string } | null {
  const lines = slackPlain(text).replace(/\r\n?/g, '\n').split('\n');
  const indOf = (l: string): number => (/^[ \t ]*/.exec(l)?.[0] ?? '').replace(/\t/g, '    ').length;
  const body = lines.filter((l) => l.trim() && !headOf(cleanSlack(l.trim().replace(/^>\s?/, '').trim())));
  const min = body.length ? Math.min(...body.map(indOf)) : 0;
  const out = { prev: [] as Pasted[], today: [] as Pasted[], note: [] as string[] };
  let sec: string | null = null;
  for (const x of parseLines(lines.map((l) => (l.trim() ? l.slice(Math.min(min, indOf(l))) : l)).join('\n'))) {
    if (x.head) { sec = x.head; continue; }
    if (sec === 'done') out.prev.push(x); else if (sec === 'plan') out.today.push(x); else if (sec === 'note') out.note.push(x.t);
  }
  if (!out.today.length) return null;
  for (const xs of [out.prev, out.today]) if (xs[0]?.l) xs[0] = { ...xs[0], l: 0 };
  return { prev: out.prev, today: out.today, note: out.note.join('\n') };
}
/** 글들 → 사람 · 날마다 스크럼 글 하나(같은 날 둘이면 나중 글). 구성원과 이어지지 않은 사람의 글은 뺀다. */
export function scrumPosts(msgs: readonly SlackMsg[]): ScrumPost[] {
  const by = new Map<string, ScrumPost>();
  for (const m of [...msgs].sort((a, b) => Number(a.ts) - Number(b.ts))) {
    if (!m.member) continue;
    const p = scrumPostOf(m.text);
    if (p) by.set(`${m.member}|${m.day}`, { member: m.member, day: m.day, ts: m.ts, written_at: m.written_at, ...p });
  }
  return [...by.values()].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : a.member.localeCompare(b.member)));
}
export interface SlackRow { owner: { member: string }; day: string; plan: Line[]; extra: Line[]; note_md?: string; written_at: string; ref: string }
/**
 * 빈 날을 채울 스크럼 — [from, to] 안의 날 가운데 그 사람의 스크럼이 아직 없는 날만(existing 이 null). 이미 있으면(빈 스크럼이라도) 건너뛰고 셈만 한다.
 *  끝냄은 그 사람의 바로 다음 영업일 글의 «직전 영업일 한 일» 로 맞추고(한 줄은 가장 닮은 할 일 하나에만), 맞지 않은 줄은 계획 밖에 한 일로 둔다.
 *  넘겨 온 날은 직전 영업일 스크럼(이번에 채울 것 · 이미 있던 것)의 안 끝낸 윗줄과 같은 일이면 단다.
 */
export function slackScrumRows(msgs: readonly SlackMsg[], existing: (member: string, day: string) => readonly Item[] | null, from: string, to: string, ref: (p: ScrumPost) => string):
  { rows: SlackRow[]; skipped: Array<{ member: string; day: string }>; unknown: number } {
  const posts = scrumPosts(msgs);
  const made = new Map<string, Item[]>(), rows: SlackRow[] = [], skipped: Array<{ member: string; day: string }> = [];
  const unknown = new Set(msgs.filter((m) => !m.member && scrumPostOf(m.text)).map((m) => m.slack_user ?? m.ts)).size;
  for (const p of posts) {
    if (p.day < from || p.day > to) continue;
    if (existing(p.member, p.day) !== null) { skipped.push({ member: p.member, day: p.day }); continue; }
    const plan: Item[] = p.today.map((x) => ({ t: x.t, l: x.l, d: x.d, c: null }));
    const extra: Item[] = [];
    //  끝냄 — 바로 다음 영업일 글만 이 날을 말한다(사이에 쓴 글이 없는 날을 건너뛰면 그 글의 «직전 영업일» 은 이 날이 아니다).
    const nx = posts.find((q) => q.member === p.member && q.day > p.day);
    if (nx && prevBusinessDay(nx.day) === p.day) {
      const used = new Set<number>();
      for (const x of nx.prev) {
        let best = -1, score = SIM;
        plan.forEach((it, i) => { if (used.has(i)) return; const s = simText(x.t, it.t); if (s >= score) { best = i; score = s; } });
        if (best >= 0) { used.add(best); plan[best].d = true; } else extra.push({ t: x.t, l: extra.length ? x.l : 0, d: false, c: null });
      }
    }
    //  넘겨 온 날 — 직전 영업일의 안 끝낸 윗줄(이번에 채운 줄이 먼저 · 없으면 이미 있던 줄).
    const pd = prevBusinessDay(p.day), before = made.get(`${p.member}|${pd}`) ?? existing(p.member, pd) ?? [];
    for (const it of plan) {
      if (it.l) continue;
      const hit = before.find((b) => !b.l && !b.d && simText(b.t, it.t) >= SIM);
      if (hit) it.c = hit.c || pd;
    }
    made.set(`${p.member}|${p.day}`, plan);
    const line = (x: Item): Line => ({ body: x.t, depth: x.l ? 1 : 0, ...(x.d ? { done: true } : {}), ...(x.c ? { first_day: x.c } : {}) });
    rows.push({ owner: { member: p.member }, day: p.day, plan: plan.map(line), extra: extra.map(line), ...(p.note ? { note_md: p.note } : {}), written_at: p.written_at, ref: ref(p) });
  }
  return { rows, skipped, unknown };
}

// ── 슬랙에 붙여 넣을 글 — 보통 글(text)과 서식 글(html, 굵은 제목 · 글머리 목록) ──
export const escHtml = (s: unknown): string => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' } as Record<string, string>)[c]);
/** 윗줄마다 그 밑 세부 항목을 묶는다(윗줄 없이 시작한 세부 항목은 윗줄로 본다). */
export function itemGroups(items: ReadonlyArray<Pick<Item, 't' | 'l'>>): Array<{ t: string; subs: string[] }> {
  const g: Array<{ t: string; subs: string[] }> = [];
  for (const x of items) { const t = String(x.t || '').trim(); if (!t) continue; if (x.l && g.length) g[g.length - 1].subs.push(t); else g.push({ t, subs: [] }); }
  return g;
}
export function listText(items: ReadonlyArray<Pick<Item, 't' | 'l'>>, top: string, sub: string): string[] {
  const g = itemGroups(items), out: string[] = [];
  if (!g.length) return [`${top}(없음)`];
  for (const x of g) { out.push(top + x.t); for (const t of x.subs) out.push(sub + t); }
  return out;
}
export function listHtml(items: ReadonlyArray<Pick<Item, 't' | 'l'>>): string {
  const g = itemGroups(items);
  if (!g.length) return '<ul><li>(없음)</li></ul>';
  return `<ul>${g.map((x) => `<li>${escHtml(x.t)}${x.subs.length ? `<ul>${x.subs.map((t) => `<li>${escHtml(t)}</li>`).join('')}</ul>` : ''}</li>`).join('')}</ul>`;
}
export interface ScrumParts { secs: Array<[string, ReadonlyArray<Pick<Item, 't' | 'l'>>]>; note: string }
/** 스크럼 한 날 — «직전 영업일 한 일» 은 끝낸 일의 윗줄만(세부 항목은 그날 «오늘 할 일» 에 이미 적었다), «오늘 할 일» 은 세부까지. */
export function scrumParts(prevPlan: readonly Item[], prevExtra: readonly Item[], plan: readonly Item[], note: string): ScrumParts {
  const done = prevPlan.filter((x) => x.d && !x.l).concat(prevExtra.filter((x) => !x.l));
  return { secs: [['직전 영업일 한 일', done], ['오늘 할 일', plan]], note: String(note || '').trim() };
}
/** 보통 글 — 제목 줄, «• 할 일», 세부 항목은 «    ◦ », 칸 사이는 빈 줄. */
export function scrumSlackText(p: ScrumParts): string {
  const blocks = p.secs.map(([h, items]) => [h, ...listText(items, '• ', '    ◦ ')].join('\n'));
  if (p.note) blocks.push(`메모\n${p.note}`);
  return blocks.join('\n\n');
}
/** 서식 글 — 슬랙에 붙여 넣으면 굵은 제목과 글머리 목록(세부 항목은 한 단 들여서)으로 보인다. */
export function scrumSlackHtml(p: ScrumParts): string {
  const blocks = p.secs.map(([h, items]) => `<div><b>${escHtml(h)}</b></div>${listHtml(items)}`);
  if (p.note) blocks.push(`<div><b>메모</b></div><div>${escHtml(p.note).replace(/\n/g, '<br>')}</div>`);
  return `<meta charset="utf-8">${blocks.join('<div>&nbsp;</div>')}`;
}
export const KPT_SECS: ReadonlyArray<[key: 'keep' | 'problem' | 'tries', label: string, hint: string]> = [['keep', 'Keep', '계속 유지할 것'], ['problem', 'Problem', '아쉬웠거나 막혔던 것'], ['tries', 'Try', '다음번에 시도할 액션']];
type Kpt = Record<'keep' | 'problem' | 'tries', ReadonlyArray<Pick<Item, 't' | 'l'>>>;
/** 회고는 팀 템플릿 꼴 그대로 — «• Keep — 계속 유지할 것» 아래에 한 단 들여서 적은 것. */
export function retroSlackText(r: Kpt): string {
  const out: string[] = [];
  for (const [k, label, hint] of KPT_SECS) {
    out.push(`• ${label} — ${hint}`);
    for (const x of itemGroups(r[k] ?? [])) { out.push(`    ◦ ${x.t}`); for (const t of x.subs) out.push(`        ▪ ${t}`); }
  }
  return out.join('\n');
}
export function retroSlackHtml(r: Kpt): string {
  return `<meta charset="utf-8"><ul>${KPT_SECS.map(([k, label, hint]) => `<li><b>${escHtml(`${label} — ${hint}`)}</b>${itemGroups(r[k] ?? []).length ? listHtml(r[k]) : ''}</li>`).join('')}</ul>`;
}
