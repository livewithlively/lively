// 세션 완전 삭제 확인창의 잣대(#6549, 원준 2026-12-18 «마이크 방식 + 3판 시안») — 순수. 화면(session-actions.ts purgeDialog)은 이것만 따라 그린다.
//
//  종전 창(#1850 P2~P4)은 결과물을 **모두 체크한 채** 열었고, 종류 단위로만 골랐다. 그대로 누르면 일부러 남긴 지식까지 지워졌다.
//  이 판의 약속:
//   ① 아무것도 체크하지 않은 채 연다. 그대로 누르면 대화 기록만 지운다.
//   ② 항목마다 고른다. 종류 줄 체크칸은 세 상태(모두 · 일부 · 없음)이고, 누르면 그 종류에서 고를 수 있는 것을 모두 켜거나 끈다.
//   ③ 고를 수 없는 항목은 같은 종류 안에 회색 줄로 두고 짧은 이유를 적는다(종전 아래쪽 「남는 것」 칸은 없앤다).
//      규칙 B(남이 손댄 것) · 다른 세션이 쓰는 프로젝트 · ClickUp 미러 프로젝트(1안) · 남는 지식이 쓰는 자료.
//   ④ 삭제 단추 글자가 고른 수를 따라 바뀐다. 수는 고른 항목 줄 수의 합이다.
//  서버(src/sessions/session-log-routes.ts purge)는 화면을 믿지 않고 같은 규칙으로 한 번 더 거른다.
//  시험: scripts/purge-pick.test.mjs

export interface FpKnowledge { name: string; title: string | null; touched_after?: boolean; others_during?: boolean }
export interface FpProject {
  id: number; name: string; created_here: boolean; touched_after?: boolean; other_sessions?: number;
  has_folder?: boolean; task_count?: number; external?: boolean;
}
export interface FpSource { id: number; title: string | null; kind: string | null; linked?: boolean; knowledge_names?: string[] }
export interface FpTask { id: number; name: string; project_name: string | null }
export interface FpCategory { id: number; key: string; name: string | null }
export interface FpActivity { id: number; title: string; at: string | null }
export interface Footprint {
  tmux_session_id: string | null;
  knowledge_created: FpKnowledge[];
  knowledge_edited: FpKnowledge[];
  projects: FpProject[];
  sources: FpSource[];
  tasks: FpTask[];
  categories: FpCategory[];
  activities: number;
  activity_list: FpActivity[];
}
/** 세션 하나의 선택 — 서버 POST …/sessions/:id/purge 본문. activities 는 고른 작업 기록 id. */
export interface PurgeChoice {
  log: boolean; knowledge: string[]; revert: string[]; projects: number[]; sources: number[];
  tasks: number[]; categories: number[]; activities: number[];
}

export type PurgeKind = 'kc' | 'ke' | 'pj' | 'src' | 'tk' | 'ct' | 'ac';
export interface PurgeRow {
  key: string; kind: PurgeKind; label: string;
  /** 오른쪽 보조 글 — 세션이 여럿이면 그 항목을 만든 세션 이름, 하나면 종류마다(프로젝트 안에 든 것 · 작업 기록 시각 · 태스크의 프로젝트). */
  sub: string;
  /** [열기] 주소(해시). 열 화면이 없으면 null(작업 기록). */
  href: string | null;
  /** 늘 고를 수 없는 까닭 — 있으면 회색 줄. */
  lockedWhy: string | null;
  /** 이 줄을 고르려면 먼저 체크돼 있어야 하는 줄(자료 = 붙은 지식 줄 전부). */
  needs: string[];
  /** 프로젝트에 폴더가 있나 — 첫 줄의 «폴더 N개» 를 센다. */
  folder: boolean;
}
export interface PurgeGroup { kind: PurgeKind; rows: PurgeRow[] }
export interface SessFootprint { sid: string; label: string; fp: Footprint }

export const GROUP_ORDER: PurgeKind[] = ['kc', 'ke', 'pj', 'src', 'tk', 'ct', 'ac'];
const NOUN: Record<PurgeKind, [string, string]> = {
  kc: ['만든 지식', '삭제'],
  ke: ['고친 지식', '이전으로 되돌리기'],
  pj: ['만든 프로젝트', '삭제'],
  src: ['올린 자료', '삭제'],
  tk: ['만든 태스크', '삭제'],
  ct: ['만든 분류', '삭제'],
  ac: ['작업 기록', '삭제'],
};

// 고를 수 없는 까닭 — 짧게. 화면 줄 오른쪽에 그대로 선다.
export const WHY = {
  touchedAfter: '세션이 끝난 뒤 수정됨',
  othersDuring: '다른 사람이 수정함',
  otherSessions: (n: number) => `다른 세션 ${n}개가 사용 중`,
  external: 'ClickUp과 연결됨',
  keptKnowledge: '남기는 지식에 붙어 있음',
} as const;

/** 작업 기록 시각 — «12월 17일 17:05». 브라우저 시간대. */
export function whenText(at: string | null): string {
  if (!at) return '';
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return '';
  const hh = String(d.getHours()).padStart(2, '0'), mm = String(d.getMinutes()).padStart(2, '0');
  return `${d.getMonth() + 1}월 ${d.getDate()}일 ${hh}:${mm}`;
}

function projectSub(p: FpProject): string {
  const n = Number(p.task_count) || 0;
  if (n && p.has_folder) return `태스크 ${n}건과 폴더 포함`;
  if (n) return `태스크 ${n}건 포함`;
  return p.has_folder ? '폴더 포함' : '';
}

/** 발자국 여럿을 종류별 줄로 편다. 같은 지식·프로젝트가 두 세션에 걸치면 먼저 나온 세션 것 하나만 세운다. */
export function buildPurgeGroups(list: SessFootprint[]): PurgeGroup[] {
  const multi = list.length > 1;
  const rows: Record<PurgeKind, PurgeRow[]> = { kc: [], ke: [], pj: [], src: [], tk: [], ct: [], ac: [] };
  const seen = new Set<string>();
  const once = (k: string): boolean => { if (seen.has(k)) return false; seen.add(k); return true; };
  const row = (kind: PurgeKind, key: string, label: string, sub: string, href: string | null, lockedWhy: string | null, extra: Partial<PurgeRow> = {}): PurgeRow =>
    ({ key, kind, label, sub, href, lockedWhy, needs: [], folder: false, ...extra });
  for (const { label: sessLabel, fp } of list) {
    const by = (s: string): string => multi ? sessLabel : s;
    for (const k of fp.knowledge_created || []) {
      if (!once('k:' + k.name)) continue;
      const why = k.touched_after ? WHY.touchedAfter : k.others_during ? WHY.othersDuring : null;
      rows.kc.push(row('kc', 'kc:' + k.name, k.title || k.name, by(''), '#/k/' + encodeURIComponent(k.name), why));
    }
    for (const k of fp.knowledge_edited || []) {
      if (!once('k:' + k.name)) continue;
      const why = k.touched_after ? WHY.touchedAfter : k.others_during ? WHY.othersDuring : null;
      rows.ke.push(row('ke', 'ke:' + k.name, k.title || k.name, by(''), '#/k/' + encodeURIComponent(k.name), why));
    }
    for (const p of fp.projects || []) {
      if (!p.created_here) continue;   // 이 세션이 만들지 않은 프로젝트(붙어만 있던 것)는 애초에 대상이 아니다
      if (!once('p:' + p.id)) continue;
      const why = p.external ? WHY.external : p.other_sessions ? WHY.otherSessions(p.other_sessions) : p.touched_after ? WHY.touchedAfter : null;
      rows.pj.push(row('pj', 'pj:' + p.id, p.name, by(projectSub(p)), '#/p/' + p.id, why, { folder: !!p.has_folder }));
    }
    for (const x of fp.sources || []) {
      if (!once('s:' + x.id)) continue;
      const needs = x.linked ? (x.knowledge_names || []).map((n) => 'kc:' + n) : [];
      rows.src.push(row('src', 'src:' + x.id, x.title || `자료 #${x.id}`, by(''), '#/sources/' + x.id, null, { needs }));
    }
    for (const t of fp.tasks || []) {
      if (!once('t:' + t.id)) continue;
      rows.tk.push(row('tk', 'tk:' + t.id, t.name, by(t.project_name || ''), '#/t/' + t.id, null));
    }
    for (const c of fp.categories || []) {
      if (!once('c:' + c.id)) continue;
      rows.ct.push(row('ct', 'ct:' + c.id, c.name || c.key, by(''), '#/knowledge?category=' + c.id, null));
    }
    for (const a of fp.activity_list || []) {
      if (!once('a:' + a.id)) continue;
      rows.ac.push(row('ac', 'ac:' + a.id, a.title || '작업 기록', by(whenText(a.at)), null, null));
    }
  }
  // 자료가 기대는 지식 줄이 고를 수 없는 줄이거나 아예 없으면, 그 자료도 늘 고를 수 없다(남는 지식이 쓴다).
  const pickableKc = new Set(rows.kc.filter((r) => !r.lockedWhy).map((r) => r.key));
  for (const r of rows.src) if (r.needs.length && !r.needs.every((k) => pickableKc.has(k))) r.lockedWhy = WHY.keptKnowledge;
  return GROUP_ORDER.filter((k) => rows[k].length).map((kind) => ({ kind, rows: rows[kind] }));
}

/** 지금 고를 수 있나 — 늘 막힌 줄은 아니고, 기대는 줄(자료의 지식)이 모두 체크돼 있어야 한다. */
export function rowEnabled(r: PurgeRow, checked: ReadonlySet<string>): boolean {
  return !r.lockedWhy && r.needs.every((k) => checked.has(k));
}
/** 회색 줄 오른쪽 글 — 막힌 까닭이 있으면 그것, 아니면 보조 글. */
export function rowNote(r: PurgeRow, checked: ReadonlySet<string>): string {
  if (r.lockedWhy) return r.lockedWhy;
  if (!r.needs.every((k) => checked.has(k))) return WHY.keptKnowledge;
  return r.sub;
}
/** 고를 수 있는 줄 수(늘 막힌 줄만 뺀다) — 종류 줄 라벨의 N. */
export function pickableCount(g: PurgeGroup): number { return g.rows.filter((r) => !r.lockedWhy).length; }

/** 종류 줄 라벨 — «만든 지식 3건 삭제». 고를 것이 없으면 이름만. */
export function groupLabel(g: PurgeGroup): string {
  const [noun, verb] = NOUN[g.kind];
  const n = pickableCount(g);
  return n ? `${noun} ${n}건 ${verb}` : noun;
}

/** 체크 정리 — 더는 고를 수 없게 된 줄(붙은 지식의 체크를 푼 자료)을 뺀다. 체크를 풀면 그 자료도 함께 풀린다. */
export function normalizeChecked(groups: PurgeGroup[], checked: ReadonlySet<string>): Set<string> {
  const out = new Set(checked);
  for (let changed = true; changed;) {
    changed = false;
    for (const g of groups) for (const r of g.rows) if (out.has(r.key) && !rowEnabled(r, out)) { out.delete(r.key); changed = true; }
  }
  return out;
}

export type TriState = 'all' | 'some' | 'none';
/** 세 상태 — 고를 수 있는 줄 기준. 고를 수 있는 줄이 없으면 'none'. */
export function triState(rows: PurgeRow[], checked: ReadonlySet<string>): TriState {
  const live = rows.filter((r) => !r.lockedWhy);
  const on = live.filter((r) => checked.has(r.key)).length;
  if (!on) return 'none';
  return on === live.length ? 'all' : 'some';
}
export const groupState = (g: PurgeGroup, checked: ReadonlySet<string>): TriState => triState(g.rows, checked);
export const allState = (groups: PurgeGroup[], checked: ReadonlySet<string>): TriState => triState(groups.flatMap((g) => g.rows), checked);

// 켤 때는 기대는 줄이 먼저 켜져야 하므로(자료는 지식 뒤), 지금 켤 수 있는 줄을 더 없을 때까지 켠다.
function checkAll(rows: PurgeRow[], checked: Set<string>): Set<string> {
  for (let changed = true; changed;) {
    changed = false;
    for (const r of rows) if (!checked.has(r.key) && rowEnabled(r, checked)) { checked.add(r.key); changed = true; }
  }
  return checked;
}
/** 종류 줄을 눌렀을 때 — 모두 켜져 있으면 모두 끄고, 아니면 고를 수 있는 것을 모두 켠다. */
export function toggleGroup(groups: PurgeGroup[], kind: PurgeKind, checked: ReadonlySet<string>): Set<string> {
  const g = groups.find((x) => x.kind === kind);
  if (!g) return new Set(checked);
  const out = new Set(checked);
  if (groupState(g, checked) === 'all') { for (const r of g.rows) out.delete(r.key); return normalizeChecked(groups, out); }
  return checkAll(g.rows, out);
}
/** [전체 선택] — 모두 켜져 있으면 모두 끄고, 아니면 전부 켠다. */
export function toggleAll(groups: PurgeGroup[], checked: ReadonlySet<string>): Set<string> {
  if (allState(groups, checked) === 'all') return new Set();
  return checkAll(groups.flatMap((g) => g.rows), new Set(checked));
}
/** 줄 하나를 눌렀을 때. 고를 수 없는 줄이면 그대로. */
export function toggleRow(groups: PurgeGroup[], key: string, checked: ReadonlySet<string>): Set<string> {
  const r = groups.flatMap((g) => g.rows).find((x) => x.key === key);
  if (!r) return new Set(checked);
  const out = new Set(checked);
  if (out.has(key)) out.delete(key);
  else if (rowEnabled(r, out)) out.add(key);
  return normalizeChecked(groups, out);
}

/** 고른 항목 수 — 단추 글의 N. */
export function pickedCount(groups: PurgeGroup[], checked: ReadonlySet<string>): number {
  return groups.reduce((n, g) => n + g.rows.filter((r) => checked.has(r.key) && rowEnabled(r, checked)).length, 0);
}

/** 위험 단추 글. withProjects = 프로젝트 자체도 함께 지우는 창(휴지통 프로젝트 탭). */
export function buttonText(n: number, withProjects = false): string {
  if (withProjects) return n ? `프로젝트, 대화 기록과 ${n}건 삭제` : '프로젝트와 대화 기록 삭제';
  return n ? `대화 기록과 ${n}건 삭제` : '대화 기록만 삭제';
}

// 받침에 맞는 조사(은/는).
function eunNeun(word: string): string {
  const c = word.trim().slice(-1).charCodeAt(0);
  if (c >= 0xac00 && c <= 0xd7a3) return (c - 0xac00) % 28 ? '은' : '는';
  return '은';
}

/** 첫 두 줄. l1 은 무엇을 지우는지(대화 기록 · 프로젝트), l2 는 체크하면 함께 지울 수 있는 지식·프로젝트·폴더 수.
 *  l2 는 고를 수 있는 것만 세고 0인 종류는 뺀다. 셋 다 0이면 null. */
export function leadText(groups: PurgeGroup[], opts: { logs: number; sessions: number; projects?: number }): { l1: string; l2: string | null } {
  const pj = opts.projects || 0;
  const multi = opts.sessions > 1;
  const undo = ' 되돌릴 수 없습니다.';
  let l1: string;
  if (pj && opts.logs) l1 = `프로젝트 ${pj}개와 대화 기록 ${opts.logs}개를 삭제합니다.` + undo;
  else if (pj) l1 = `프로젝트 ${pj}개를 삭제합니다.` + undo;
  else if (!opts.logs) l1 = (multi ? `세션 ${opts.sessions}개를 삭제합니다.` : '세션을 삭제합니다.') + undo;
  else if (multi) l1 = `대화 기록 ${opts.logs}개를 삭제합니다.` + undo;
  else l1 = '대화 기록을 삭제합니다.' + undo;
  const g = (k: PurgeKind): PurgeGroup | undefined => groups.find((x) => x.kind === k);
  const kcG = g('kc');
  const kn = kcG ? pickableCount(kcG) : 0;
  const pjRows = (g('pj')?.rows || []).filter((r) => !r.lockedWhy);
  const folders = pjRows.filter((r) => r.folder).length;
  const parts = [kn ? `지식 ${kn}건` : '', pjRows.length ? `프로젝트 ${pjRows.length}건` : '', folders ? `폴더 ${folders}개` : ''].filter(Boolean);
  if (!parts.length) return { l1, l2: null };
  const tail = parts.join(', ');
  const who = multi || pj ? '이 세션들이' : '이 세션이';
  return { l1, l2: `${who} 만든 것 중 ${tail}${eunNeun(tail)} 체크하면 함께 삭제합니다.` };
}

/** 머리 제목. */
export function headTitle(sessions: number, projects = 0): string {
  if (projects && sessions) return `프로젝트 ${projects}개와 세션 ${sessions}개 완전 삭제`;
  if (projects) return projects > 1 ? `프로젝트 ${projects}개 완전 삭제` : '프로젝트 완전 삭제';
  return sessions > 1 ? `세션 ${sessions}개 완전 삭제` : '세션 완전 삭제';
}
/** 머리 부제 — 이름 둘까지, 나머지는 «외 N개». */
export function headSub(names: string[]): string {
  const xs = names.filter(Boolean);
  if (xs.length <= 2) return xs.join(', ');
  return `${xs.slice(0, 2).join(', ')} 외 ${xs.length - 2}개`;
}

/** 세션 하나의 서버 선택 — 체크한 줄 중 이 세션 발자국에 든 것만. 아무것도 안 골랐으면 대화 기록만. */
export function choiceFor(fp: Footprint | null, groups: PurgeGroup[], checked: ReadonlySet<string>): PurgeChoice {
  const on = (key: string): boolean => {
    if (!checked.has(key)) return false;
    const r = groups.flatMap((g) => g.rows).find((x) => x.key === key);
    return !!r && rowEnabled(r, checked);
  };
  return {
    log: true,
    knowledge: (fp?.knowledge_created || []).filter((k) => on('kc:' + k.name)).map((k) => k.name),
    revert: (fp?.knowledge_edited || []).filter((k) => on('ke:' + k.name)).map((k) => k.name),
    projects: (fp?.projects || []).filter((p) => on('pj:' + p.id)).map((p) => p.id),
    sources: (fp?.sources || []).filter((x) => on('src:' + x.id)).map((x) => x.id),
    tasks: (fp?.tasks || []).filter((t) => on('tk:' + t.id)).map((t) => t.id),
    categories: (fp?.categories || []).filter((c) => on('ct:' + c.id)).map((c) => c.id),
    activities: (fp?.activity_list || []).filter((a) => on('ac:' + a.id)).map((a) => a.id),
  };
}
