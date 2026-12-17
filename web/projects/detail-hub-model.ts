// projects/detail-hub-model.ts — 프로젝트 허브 위젯(#3916·#4164·#4135 5판 시안)의 **순수 모델**. DOM 없음 — 테스트가 컴파일 산출물을
//  그대로 import 한다(scripts/hub-model.test.mjs). 화면(detail-hub-tasks·detail-hub-sessions)은 여기서 «무엇을 몇 줄 어떤 열로» 를 받아 그린다.
//
//  원준의 5판 원칙(2026-09-25): 카드 뷰 금지 · 프로젝트 탭 줄을 그대로 쓴다 · 새 태스크는 묶음 맨 밑 줄 · 1칸 폭은 이름 + 오른쪽 열 하나
//  (팀 설정 — 기본 담당자, 3칸 폭에서만 담당자 이름까지) · 묶기·필터·열은 1칸 폭에선 위젯 머리의 「⚙ 보기」 팝아웃에서 · 세션 줄은
//  상태 점 · 이름 · 태스크 칩(이름 바로 뒤) · 입장(이름 뒤, 다른 열을 가리지 않는다).

import { looksLikeSessionHost } from '../lib/node-coord.js';

export type TaskColKey = 'assignee' | 'due' | 'priority';
export const TASK_COLS: TaskColKey[] = ['assignee', 'due', 'priority'];
export const TASK_COL_LABEL: Record<TaskColKey, string> = { assignee: '담당자', due: '마감일', priority: '우선순위' };

/** 1칸 폭 태스크 위젯의 보기 설정 — 「⚙ 보기」 팝아웃. 저장은 브라우저(localStorage, TASKS_PREF_KEY). */
export interface TasksViewPref {
  group: 'status' | 'none';         // 묶기 — 상태별(진행 중·할 일) | 없음(한 목록)
  filter: 'all' | 'mine';           // 필터 — 전체 | 내 것(내가 담당)
  col: TaskColKey;                  // 1칸 폭의 오른쪽 열 하나
}
export const TASKS_PREF_KEY = 'lively_hub_tasks_view';
export const TASKS_PREF_DEFAULT: TasksViewPref = { group: 'status', filter: 'all', col: 'assignee' };

/** 저장본을 믿지 않는다 — 모르는 값은 기본으로. */
export function normalizeTasksPref(raw: unknown): TasksViewPref {
  const r = (raw && typeof raw === 'object') ? raw as Record<string, unknown> : {};
  return {
    group: r.group === 'none' ? 'none' : 'status',
    filter: r.filter === 'mine' ? 'mine' : 'all',
    col: (TASK_COLS as string[]).includes(String(r.col)) ? r.col as TaskColKey : 'assignee',
  };
}

/** 폭(칸)에 따라 보이는 기본 열 — 1칸: 설정한 열 하나 · 2칸: 담당자·마감일 · 3칸: 셋 다. (5판: 태그·하위는 열이 아니라 이름 옆 칩.) */
export function taskColsFor(w: number, pref: TasksViewPref): TaskColKey[] {
  if (w <= 1) return [pref.col];
  if (w === 2) return ['assignee', 'due'];
  return [...TASK_COLS];
}

// ── 줄 예산 — 위젯 한 칸 260px(행 간격 16). 머리 30 · 바닥 34 · 안쪽 여백 28 · 간격 20 ≈ 114px(실측 1×1 몸통 146px)을 빼고,
//  묶음 하나에 머리 24 + 「＋ 태스크」 28. 줄 하나 31px(허브 안 압축 — 프로젝트 탭 37px 보다 작다, 37-projects-hub.css). 최소 1줄.
export const HUB_ROW_PX = 36;
export const HUB_GROUP_PX = 30 + 34;
export const HUB_CHROME_PX = 122;
export function rowsBudget(h: number, groups: number, extraPx = 0): number {
  const total = Math.max(1, h) * 276 - 16 - HUB_CHROME_PX - Math.max(0, groups) * HUB_GROUP_PX - Math.max(0, extraPx);
  return Math.max(1, Math.floor(total / HUB_ROW_PX));
}

/** 묶음 여럿에 줄 예산을 앞에서부터 나눈다 — 앞 묶음이 다 차면 뒤 묶음은 남은 만큼(각 묶음 최소 1줄은 보장하되 예산을 넘지 않는다).
 *  넘치는 묶음은 마지막 줄을 «… N개 더» 에 내준다(cap 을 하나 줄인다). */
export function splitRows(lengths: number[], budget: number): number[] {
  const n = lengths.length;
  if (!n) return [];
  const caps = lengths.map(() => 0);
  let left = Math.max(0, budget);
  // 최소 1줄씩(있는 묶음만)
  for (let i = 0; i < n && left > 0; i++) if (lengths[i] > 0) { caps[i] = 1; left--; }
  for (let i = 0; i < n && left > 0; i++) { const want = Math.max(0, lengths[i] - caps[i]); const give = Math.min(want, left); caps[i] += give; left -= give; }
  // 넘치면 «… 더» 줄 자리를 비운다(줄이 둘 이상일 때만 — 한 줄뿐이면 그 한 줄이 «더» 다).
  return caps.map((c, i) => (lengths[i] > c && c > 1 ? c - 1 : c));
}

// ── 태스크 묶기·필터 ───────────────────────────────────────────────────────────
export interface TaskLike { id: number | string; name?: string; status?: string; assignee?: string | null; assignees?: string[] | null; due_date?: string | null; level?: string; subtasks?: TaskLike[] }
export interface TaskGroupDef { key: string; label: string; status: 'todo' | 'in_progress' | 'done'; tasks: TaskLike[]; add: boolean }

const isDone = (t: TaskLike): boolean => t.status === 'done';
const isProg = (t: TaskLike): boolean => t.status === 'in_progress' || t.status === 'active';   // #6549 옛 값 active = 진행 중
export const assigneesOf = (t: TaskLike): string[] => Array.isArray(t.assignees) && t.assignees.length ? t.assignees.map(String) : (t.assignee ? [String(t.assignee)] : []);
export const isMine = (t: TaskLike, meId: string): boolean => !!meId && assigneesOf(t).includes(meId);
export const openTasks = (tasks: TaskLike[]): TaskLike[] => tasks.filter((t) => !isDone(t));

/** ISO 날짜(YYYY-MM-DD…)를 그 날 0시(로컬)로 — 마감 비교용. 못 읽으면 NaN. */
export function dayStart(iso: string | null | undefined): number {
  const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return NaN;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
}
const DAY = 86400000;
/** 오늘 0시(로컬) — ⚠ toISOString() 을 거치면 UTC 날짜가 되어 KST 새벽 0~9시에 «어제» 가 오늘로 잡힌다(리뷰 지적 2026-09-25). */
export function todayStart(nowMs: number): number {
  const n = new Date(nowMs);
  return new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime();
}
export const isOverdue = (t: TaskLike, nowMs: number): boolean => { const d = dayStart(t.due_date); return !isDone(t) && Number.isFinite(d) && d < todayStart(nowMs); };
/** 이번 주 마감 = 오늘부터 7일 안(마감 지난 것 포함 — «이번 주에 끝내야 할 것» 을 보는 자리다). 완료는 뺀다. */
export function dueThisWeek(tasks: TaskLike[], nowMs: number): TaskLike[] {
  const today = todayStart(nowMs);
  return tasks.filter((t) => { if (isDone(t)) return false; const d = dayStart(t.due_date); return Number.isFinite(d) && d <= today + 7 * DAY; })
    .sort((a, b) => dayStart(a.due_date) - dayStart(b.due_date));
}
export const overdueCount = (tasks: TaskLike[], nowMs: number): number => tasks.filter((t) => isOverdue(t, nowMs)).length;

/** 크기·설정에 따른 묶음 — 5판 그대로:
 *   1×1: «내 것 · 열림»(내가 담당한 열린 태스크 — meId 없거나 필터가 전체면 «열림») 한 묶음
 *   2×1: «이번 주 마감» 한 묶음
 *   그 밖: 묶기=상태면 «진행 중»·«할 일», 묶기=없음이면 «열림» 한 묶음. 필터=내 것이면 내 담당만.
 *  완료(done)는 어느 크기에도 안 그린다(«완료 N 는 접힘» 은 바닥 줄 글). */
export function taskGroupsFor(tasks: TaskLike[], w: number, h: number, pref: TasksViewPref, meId: string, nowMs: number): TaskGroupDef[] {
  const open = openTasks(tasks);
  if (w <= 1 && h <= 1) {
    const mine = pref.filter === 'mine' || !!meId ? open.filter((t) => isMine(t, meId)) : [];
    const useMine = !!meId && (pref.filter === 'mine' || mine.length > 0);
    const list = useMine ? mine : open;
    return [{ key: 'mine', label: useMine ? '내 것 · 열림' : '열림', status: 'todo', tasks: [...list.filter(isProg), ...list.filter((t) => !isProg(t))], add: true }];
  }
  const base = pref.filter === 'mine' && meId ? open.filter((t) => isMine(t, meId)) : open;
  if (h <= 1 && w === 2) {
    const week = dueThisWeek(tasks, nowMs);
    // 이번 주 마감이 없으면 빈 묶음 머리만 남기지 않는다 — «열림» 으로(바닥 줄이 «이번 주 마감 0» 을 말한다).
    if (week.length) return [{ key: 'week', label: '이번 주 마감', status: 'todo', tasks: week, add: true }];
    return [{ key: 'open', label: '열림', status: 'todo', tasks: [...base.filter(isProg), ...base.filter((t) => !isProg(t))], add: true }];
  }
  // 3×1 — 한 줄 높이엔 묶음 둘을 세울 자리가 없다: «열림» 한 묶음(진행 중 먼저).
  if (h <= 1) return [{ key: 'open', label: '열림', status: 'todo', tasks: [...base.filter(isProg), ...base.filter((t) => !isProg(t))], add: true }];
  if (pref.group === 'none') return [{ key: 'open', label: '열림', status: 'todo', tasks: [...base.filter(isProg), ...base.filter((t) => !isProg(t))], add: true }];
  return [
    { key: 'in_progress', label: '진행 중', status: 'in_progress', tasks: base.filter(isProg), add: true },
    { key: 'todo', label: '할 일', status: 'todo', tasks: base.filter((t) => !isProg(t)), add: true },
  ];
}

/** 바닥 줄 글 — 5판: 1×1 «… N개 더»(listed = 그 묶음의 전체 수, 없으면 열린 수) · 1×N «마감 지남 N · 완료 N 는 접힘» · 2×1 «이번 주 마감 N · 마감 지남 N» · 그 밖 «열림 N · 마감 지남 N». */
export function tasksFootText(tasks: TaskLike[], w: number, h: number, shown: number, nowMs: number, listed?: number): string {
  const open = openTasks(tasks).length, done = tasks.length - open, over = overdueCount(tasks, nowMs);
  if (w <= 1 && h <= 1) { const total = listed == null ? open : listed; const more = Math.max(0, total - shown); return more ? '… ' + more + '개 더' : '열림 ' + total; }
  if (w <= 1) return '마감 지남 ' + over + ' · 완료 ' + done + ' 는 접힘';
  if (h <= 1 && w === 2) return '이번 주 마감 ' + dueThisWeek(tasks, nowMs).length + ' · 마감 지남 ' + over;
  return '열림 ' + open + ' · 마감 지남 ' + over + (done ? ' · 완료 ' + done + ' 는 접힘' : '');
}

// ── 세션 ─────────────────────────────────────────────────────────────────────
export interface SessionLike { id: string; label?: string | null; owner?: string | null; created?: number | null; lastActive?: number | null; lastBusy?: number | null; lastAttached?: number | null; lastViewed?: number | null; agentState?: string | null; working?: boolean; awaiting?: boolean; background?: boolean; attached?: boolean; restorable?: boolean; harness?: string | null; node?: { id?: string; name?: string; online?: boolean } | null }
export interface SessionGroupDef { key: string; label: string; sessions: SessionLike[] }

/** 마지막 활동 시각(ms) — 마지막 작업(서버 응답 `lastActive` — sessions.ts 가 lastBusy 를 그 이름으로 싣는다, web/session-status.ts SessLike 와 같다)
 *  > 붙은 시각 > 본 시각 > 만든 시각. 초 단위(created)는 ms 로. */
export function sessionLastActivity(s: SessionLike): number {
  const ms = (v: number | null | undefined): number => { const n = Number(v) || 0; return n && n < 1e12 ? n * 1000 : n; };
  return Math.max(ms(s.lastActive), ms(s.lastBusy), ms(s.lastAttached), ms(s.lastViewed), ms(s.created));
}

/** 세션이 도는 자리의 짧은 이름 — 없으면 «중앙», 서버 세션 호스트(sesshost-…)는 «서버», 그 밖은 노드 이름(«.local» 은 뗀다). 긴 인스턴스 id 를 화면에 내지 않는다. */
export function nodeLabel(node: { id?: string | null; name?: string | null } | null | undefined): string {
  if (!node || (!node.id && !node.name)) return '중앙';
  const id = String(node.id || '');
  if (looksLikeSessionHost(id)) return '서버';   // 세션 호스트 판정 한 벌(web/lib/node-coord.ts — 대화창의 «그 컴퓨터» 갈래와 같은 자)
  const nm = String(node.name || id).replace(/\.local$/i, '');
  return nm || '중앙';
}

/** #5630 허브 «세션» 줄 — 지난 세션(박스가 꺼졌거나 기록만 남은 것)인가. 꺼진 박스는 restorable, 기록만 남은 것은 _logOnly. */
export function sessionIsPast(s: { restorable?: boolean; _logOnly?: boolean } | null | undefined): boolean {
  return !!s && (!!s.restorable || !!s._logOnly);
}
/** #5630 허브 «세션» 순서 — 도는 것(순위 → 최근) 먼저, 그 뒤에 지난 세션(최근에 쓴 순). */
export function orderHubSessions<T extends SessionLike & { restorable?: boolean; _logOnly?: boolean }>(sessions: T[], rank: (s: T) => number): { live: T[]; past: T[] } {
  const live = sortSessions(sessions.filter((s) => !sessionIsPast(s)), rank);
  const past = sessions.filter((s) => sessionIsPast(s)).sort((a, b) => sessionLastActivity(b) - sessionLastActivity(a));
  return { live, past };
}

/** 세션이 맡은 태스크 — 프로젝트 상세의 tasks[].sessions 를 뒤집어 세션 id → 태스크. 한 세션은 태스크 하나(#4084). */
export function sessionTaskIndex(tasks: Array<{ id: number | string; name?: string; sessions?: Array<{ id: string }> | null }>): Map<string, { id: number | string; name: string }> {
  const m = new Map<string, { id: number | string; name: string }>();
  for (const t of tasks || []) for (const s of (Array.isArray(t.sessions) ? t.sessions : [])) if (s && s.id && !m.has(String(s.id))) m.set(String(s.id), { id: t.id, name: String(t.name || '') });
  return m;
}

/** 묶음 — 5판: 1×N «사용 중»·«최근» · 2×1/3×1 한 묶음 «세션» · 2×2 이상 «태스크에 붙은 세션»·«태스크 없는 세션». live 판정은 호출자가 준다(상태 어휘는 session-status.ts). */
export function sessionGroupsFor(sessions: SessionLike[], w: number, h: number, isLive: (s: SessionLike) => boolean, hasTask: (s: SessionLike) => boolean): SessionGroupDef[] {
  if (w <= 1 && h >= 2) return [{ key: 'live', label: '사용 중', sessions: sessions.filter(isLive) }, { key: 'recent', label: '최근', sessions: sessions.filter((s) => !isLive(s)) }];
  if (h <= 1) return [{ key: 'all', label: '세션', sessions }];
  return [{ key: 'bound', label: '태스크에 붙은 세션', sessions: sessions.filter(hasTask) }, { key: 'free', label: '태스크 없는 세션', sessions: sessions.filter((s) => !hasTask(s)) }];
}

/** 정렬 — 순위(작을수록 먼저: 확인 필요 → 작업 완료 → 작업 중 → 대기 → …) 다음 마지막 활동 내림차순. rank 는 호출자(session-status.ts sessRank). */
export function sortSessions<T extends SessionLike>(sessions: T[], rank: (s: T) => number): T[] {
  return [...sessions].sort((a, b) => (rank(a) - rank(b)) || (sessionLastActivity(b) - sessionLastActivity(a)));
}

// ── 본문·코멘트 ─────────────────────────────────────────────────────────────
/** 안 읽은 코멘트 수 — 기기별 마지막 읽음 id(localStorage `pjv_cmt_read_<pid>`)보다 새 것, 내가 쓴 건 제외(detail-body 와 같은 규칙). */
export function unreadComments(comments: Array<{ id?: number | string; actor?: string | null }>, lastReadId: number, meId: string): number {
  return comments.filter((c) => (Number(c.id) || 0) > lastReadId && c.actor !== meId).length;
}
/** 본문 글자 수 — 마크다운 기호·공백을 걷은 뒤. */
export function bodyCharCount(md: string): number {
  return String(md || '').replace(/[#>*_`\[\]()]/g, '').replace(/\s+/g, '').length;
}

// ── 폴더 ────────────────────────────────────────────────────────────────────
export interface FileLike { name: string; type?: string; size?: number; mtime?: number }
export const splitDirs = (items: FileLike[]): { dirs: FileLike[]; files: FileLike[] } => ({ dirs: items.filter((i) => i.type === 'dir'), files: items.filter((i) => i.type !== 'dir') });
/** 최근 순 파일 n개(폴더 제외, mtime 내림차순 — 같으면 이름순). */
export function recentFiles(items: FileLike[], n: number): FileLike[] {
  return splitDirs(items).files.slice().sort((a, b) => (Number(b.mtime) || 0) - (Number(a.mtime) || 0) || String(a.name).localeCompare(String(b.name))).slice(0, Math.max(0, n));
}

// ── 타임라인 — «누가 어떤 작업을 하는가» ─────────────────────────────────────────────
//  ⚠ 건수·빈도를 그리는 셈(사람 × 날 건수, 점 크기 단계)은 여기서 걷었다(원준 2026-09-27: «점 크기는 누가 더 많이 했는지
//   비교하는 용도밖에 안 된다»). 이 위젯의 단위는 «사람 + 그 사람이 한 작업의 내용» 이다 — 셈이 아니라 나열과 자리 나눔만 한다.
export interface ActLike { author_person?: string | null; committed_at?: string | null; created_at?: string | null }
export const actWhen = (a: ActLike): number => { const t = Date.parse(String(a.committed_at || a.created_at || '')); return Number.isFinite(t) ? t : 0; };
/** 로컬 날짜 키 YYYY-MM-DD. */
export function dayKey(ms: number): string {
  const d = new Date(ms);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
const WEEKDAY = ['일', '월', '화', '수', '목', '금', '토'];
/** 피드의 날 라벨 — 오늘 · 어제 · M/D. */
export function feedDayLabel(ms: number, nowMs: number): string {
  const k = dayKey(ms), t = dayKey(nowMs), y = dayKey(nowMs - DAY);
  if (k === t) return '오늘'; if (k === y) return '어제';
  const d = new Date(ms); return (d.getMonth() + 1) + '/' + d.getDate();
}
/** 피드의 날 머리 — 시안: «오늘 금 9/25» · «어제 목 9/24» · 그 전은 «9/23». */
export function feedDayHead(ms: number, nowMs: number): string {
  const l = feedDayLabel(ms, nowMs);
  if (l !== '오늘' && l !== '어제') return l;
  const d = new Date(ms);
  return l + ' ' + WEEKDAY[d.getDay()] + ' ' + (d.getMonth() + 1) + '/' + d.getDate();
}
/** 날 칸(판의 왼쪽 축) — 큰 글 «오늘 · 어제 · 9/25», 작은 글 «일 9/27»(오늘·어제) 또는 요일. */
export function dayParts(ms: number, nowMs: number): { main: string; sub: string } {
  const main = feedDayLabel(ms, nowMs);
  const d = new Date(ms);
  const wd = WEEKDAY[d.getDay()];
  return { main, sub: main === '오늘' || main === '어제' ? wd + ' ' + (d.getMonth() + 1) + '/' + d.getDate() : wd };
}
/** 짧은 때 — 오늘이면 «14:05», 어제면 «어제 14:05», 그 전은 «9/25». 날 머리 없이 서는 줄(사람별 최근)에서 쓴다. */
export function whenShort(ms: number, nowMs: number): string {
  if (!ms) return '';
  const d = new Date(ms);
  const hm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  const l = feedDayLabel(ms, nowMs);
  return l === '오늘' ? hm : l === '어제' ? '어제 ' + hm : l;
}
/** 요약 «중분류 - 내용»(activity_log 의 규약)을 가른다 — 줄의 큰 글은 내용, 중분류는 작은 글. 가를 수 없으면 kind = ''. */
export function splitSummary(raw: unknown): { kind: string; text: string } {
  const s = String(raw ?? '').replace(/\s+/g, ' ').trim();
  const m = s.match(/^(.{1,24}?)\s[-–—]\s(.+)$/);
  if (!m || !m[2].trim()) return { kind: '', text: s };
  return { kind: m[1].trim(), text: m[2].trim() };
}
/** 기록이 있는 사람들 — **가장 최근에 일한 사람부터**(많이 한 순이 아니다). 사람 없는 기록은 뺀다. */
export function peopleByRecency(acts: ActLike[]): string[] {
  const last = new Map<string, number>();
  for (const a of acts) {
    const p = String(a.author_person || ''); const t = actWhen(a);
    if (!p || !t) continue;
    if (!last.has(p) || t > last.get(p)!) last.set(p, t);
  }
  return [...last.entries()].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0])).map((e) => e[0]);
}
export interface BoardCol { key: string; ids: string[] }
/** 판의 열 — 사람마다 한 열. 사람이 열 수보다 많으면 마지막 열은 «그 밖»(key 'others')으로 나머지를 모은다. */
export function boardCols(people: string[], maxCols: number): BoardCol[] {
  const n = Math.max(1, Math.floor(maxCols));
  if (people.length <= n) return people.map((p) => ({ key: p, ids: [p] }));
  return [...people.slice(0, n - 1).map((p) => ({ key: p, ids: [p] })), { key: 'others', ids: people.slice(n - 1) }];
}
export interface BoardDay<T> { key: string; at: number; cells: T[][] }
/** 날 × 열 — **기록이 있는 날만**, 최근 날부터. 칸 안은 최근 것부터. 어느 열에도 안 드는 기록(사람 없음)은 빠진다. */
export function boardDays<T extends ActLike>(acts: T[], cols: BoardCol[]): Array<BoardDay<T>> {
  const colOf = new Map<string, number>();
  cols.forEach((c, i) => { for (const id of c.ids) colOf.set(id, i); });
  const days = new Map<string, BoardDay<T>>();
  for (const a of acts.slice().sort((x, y) => actWhen(y) - actWhen(x))) {
    const t = actWhen(a); const ci = colOf.get(String(a.author_person || ''));
    if (!t || ci == null) continue;
    const k = dayKey(t);
    let d = days.get(k);
    if (!d) { d = { key: k, at: t, cells: cols.map(() => [] as T[]) }; days.set(k, d); }
    d.cells[ci].push(a);
  }
  return [...days.values()].sort((x, y) => (x.key < y.key ? 1 : x.key > y.key ? -1 : 0));
}
/** 사람별 최근 n개 — 한 줄 높이 위젯(2×1 · 3×1)의 열. */
export function recentByCol<T extends ActLike>(acts: T[], cols: BoardCol[], n: number): T[][] {
  const sorted = acts.slice().sort((x, y) => actWhen(y) - actWhen(x));
  return cols.map((c) => sorted.filter((a) => c.ids.includes(String(a.author_person || '')) && actWhen(a)).slice(0, Math.max(0, n)));
}
/** 판에 세울 열 수 — 열 하나가 글을 읽을 만한 폭(최소 colMin)을 가져야 한다. 1~4. */
export const boardMaxCols = (boardWidth: number, gutter = 64, colMin = 236): number =>
  Math.max(1, Math.min(4, Math.floor((Math.max(0, boardWidth) - gutter) / colMin)));
/** 태스크 색인 — id → 태스크(하위까지). 기록의 project_id 가 이 프로젝트가 아니면 그 태스크의 일이다. */
export function taskIndex(tasks: any[]): Map<number, any> {
  const m = new Map<number, any>();
  const walk = (ts: any[]): void => { for (const t of ts || []) { if (t && t.id != null) m.set(Number(t.id), t); if (t && Array.isArray(t.subtasks)) walk(t.subtasks); } };
  walk(tasks || []);
  return m;
}

// ── 본문 안내문 ───────────────────────────────────────────────────────────────
/** 서버(src/project/first-prompt-project.ts)가 본문 맨 앞 인용으로 쓰는 «어떻게 만들어진 프로젝트인가» 안내문. 본문 위젯은 이를 들어내 칩으로 보인다(원준 2026-09-27: 자리를 너무 먹는다). */
export interface BodyNote { kind: 'named' | 'auto-first' | 'auto-empty'; label: string; text: string }
const NOTE_KINDS: Array<{ kind: BodyNote['kind']; label: string; re: RegExp }> = [
  { kind: 'named', label: '직접 만든 프로젝트', re: /사람이 이름을 지어/ },
  { kind: 'auto-first', label: '첫 지시로 자동 생성', re: /첫 지시에서[^\n]*자동 생성/ },
  { kind: 'auto-empty', label: '자동 생성 · 임시 이름', re: /세션을 열 때[^\n]*자동 생성/ },
];
/** 본문 맨 앞의 안내 인용(연속된 것 전부)을 떼어 낸다. 임시 이름 안내는 뒤따르는 설명 두 문단(작업 폴더 귀속 · 보강 안내)도 같은 안내문이다. 마커 주석은 어디 있든 지운다. */
export function splitBodyNotes(md: string): { notes: BodyNote[]; rest: string } {
  const src = String(md || '').replace(/<!--\s*lively:auto-created-from-first-prompt\s*-->/g, '');
  const lines = src.split('\n');
  const notes: BodyNote[] = [];
  let i = 0;
  const skipBlank = () => { while (i < lines.length && !lines[i].trim()) i++; };
  skipBlank();
  while (i < lines.length && /^>\s?/.test(lines[i])) {
    const plain = lines[i].replace(/^>\s?/, '').replace(/\*\*/g, '').trim();
    const k = NOTE_KINDS.find((x) => x.re.test(plain));
    if (!k) break;
    i++;
    let text = plain;
    if (k.kind === 'auto-empty') {
      skipBlank();
      while (i < lines.length && /^(이 세션의 작업 폴더가|무엇을 하는 일인지)/.test(lines[i].trim())) { text += '\n' + lines[i].trim(); i++; }
    }
    notes.push({ kind: k.kind, label: k.label, text });
    skipBlank();
  }
  if (!notes.length) return { notes, rest: src.replace(/^\s*\n/, '').replace(/\s+$/, '') };
  return { notes, rest: lines.slice(i).join('\n').trim() };
}

/** 지식 검색 미리보기 — 서버가 준 매치 줄(«L12: …» 줄 번호 · 마크다운 기호 · [[위키 링크]] · 줄 사이 «⋯»)을 읽는 글 한 덩이로 다듬고 n 자에서 끊는다. */
export function searchSnippet(raw: unknown, n: number): string {
  const t = String(raw ?? '')
    .replace(/(^|\s)L\d+:\s*/g, '$1')
    .replace(/\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(^|\s)#{1,6}(?=\s|$)/g, '$1')
    .replace(/(^|\s)[-*>]\s+/g, '$1')
    .replace(/[*_`]+/g, '')
    .replace(/\[\[|\]\]/g, '')
    .replace(/\s*[⋯…]+\s*/g, ' … ')
    .replace(/\s+/g, ' ')
    .replace(/(?:… )+…/g, '…')
    .trim()
    .replace(/^(?:…\s*)+|(?:\s*…)+$/g, '')
    .trim();
  return t.length > n ? t.slice(0, n).trimEnd() + '…' : t;
}

// ── «지금» 띠(#5630 3판 · detail-hub-now.ts) 의 셈 — 화면 없이 시험한다 ──
/** 나를 기다리는 것 — 답할 세션(확인 필요 · 내 것)이 먼저, 그다음 내가 맡은 열린 태스크(진행 중 먼저). */
export function myTurnItems(sessions: Array<{ s: any; key: string; mine: boolean }>, tasks: any[], meId: string): Array<{ kind: 'session' | 'task'; ref: any; label: string }> {
  const out: Array<{ kind: 'session' | 'task'; ref: any; label: string }> = [];
  for (const x of sessions) if (x.key === 'waiting' && x.mine) out.push({ kind: 'session', ref: x.s, label: String(x.s.label || x.s.id) });
  if (meId) {
    const mine = tasks.filter((t) => t && t.status !== 'done' && assigneesOf(t).includes(meId));
    mine.sort((a, b) => Number(b.status === 'in_progress') - Number(a.status === 'in_progress'));
    for (const t of mine) out.push({ kind: 'task', ref: t, label: String(t.name || ('#' + t.id)) });
  }
  return out;
}
