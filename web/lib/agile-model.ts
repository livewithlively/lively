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
/** 옮겨 온 기록의 원문 — 주소면 누를 수 있게(https 만), 아니면 출처 이름. */
export const importedLink = (from: string | null | undefined): { href: string | null; label: string } | null =>
  (from && from.trim() ? { href: /^https:\/\//.test(from.trim()) ? from.trim() : null, label: from.trim() } : null);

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
  return `<meta charset="utf-8">${blocks.join('<div><br></div>')}`;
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
