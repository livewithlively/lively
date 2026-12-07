// lib/agile-model.ts — 「애자일」 앱(#5975)의 셈과 말. 화면(web/v2/agile.ts) 없이 잰다(scripts/agile-app.test.mjs).
//  계획 항목을 보기 방식(보드 · 표 · 사람별 · 목적별)에 맞게 묶는 것, 날짜 셈(주 · 영업일), 스크럼 줄과 글 사이의 변환이 여기 있다.
//  재료의 꼴은 서버(v6/record/tools-plan)가 정한다 — 여기서는 화면이 읽는 칸만 적는다.

export interface Owner { kind: 'agent' | 'member'; id: string; key?: string; name: string; member_id?: string | null }
export interface LinkedProject { id: number; hidden?: boolean; level?: string; name?: string; status_category?: string | null; parent_id?: number | null; parent_name?: string | null; linked_by?: string; linked_via?: string; note?: string | null }
export interface PlanItem {
  id: number; cycle_id: number | null; statement: string; detail_md?: string | null; track: 'sprint' | 'fundamental'; status: string; priority?: string | null; due_on?: string | null; sort: number;
  owner: Owner | null; goal: { id: number; statement?: string; hidden?: boolean } | null; measure?: { id: number; label: string } | null;
  carried_from_id?: number | null; carried_to_id?: number | null; projects: LinkedProject[]; progress: { linked: number; done: number }; scrum: { lines: number; done: number };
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
  for (const x of items) {
    const key = x.owner?.id ?? '';
    const g = by.get(key) ?? { key, label: x.owner?.name ?? '맡은 쪽 없음', owner: x.owner, items: [] };
    g.items.push(x);
    by.set(key, g);
  }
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
/** 옮겨 온 기록의 원문 — 주소면 누를 수 있게(https 만), 아니면 출처 이름. */
export const importedLink = (from: string | null | undefined): { href: string | null; label: string } | null =>
  (from && from.trim() ? { href: /^https:\/\//.test(from.trim()) ? from.trim() : null, label: from.trim() } : null);

/** 한 날의 끝낸 비율(윗줄만 센다 — 세부 항목은 그 일을 쪼갠 것이다). 줄이 없으면 null. */
export function doneRatio(lines: readonly Line[]): number | null {
  const tops = lines.filter((l) => !l.depth);
  return tops.length ? tops.filter((l) => l.done).length / tops.length : null;
}
