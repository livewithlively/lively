// model.ts — 「에이전트」 앱(#5827)의 셈과 말. 화면(app.ts)이 쓰는 순수 판정만 둔다(DOM 없음 — scripts/agents-app.test.mjs 가 화면 없이 잰다).
//  재료는 에이전트 기록의 읽기 응답(GET /api/ui/record/agents · /agents/:key · /inbox)이다. 응답의 꼴은 서버(v6/record/tools-read)가 정한다.

export interface Point { at: string; value: number; def_id?: number; variation?: string | null }
export interface Measure {
  id?: number; metric?: string; label: string; unit?: string | null; role: string; direction?: string | null;
  baseline: number | null; target: number | null; low: number | null; high: number | null;
  latest: { at: string; value: number } | null; points: Point[];
  def_id?: number; def_since?: string | null; def_note?: string | null; def_versions?: number; due_on?: string | null;
  proxy_rationale_md?: string | null; target_rule_md?: string | null; measured_by?: string | null; audited_by?: string | null;
}

/** 단계 · 층 · 결정의 상태 — 화면이 보여 주는 말. 서버의 값은 그대로 두고 여기서만 옮긴다. */
export const STAGE_LABEL: Readonly<Record<string, string>> = { learning: '파악하는 중', probation: '수습', working: '일하는 중', paused: '멈춤', retired: '물러남' };
export const TIER_LABEL: Readonly<Record<string, string>> = { forbidden: '금지', pre_approval: '사전 승인', post_review: '사후 검증', sole: '단독 결정' };
export const DECISION_STATUS: Readonly<Record<string, string>> = {
  draft: '초안', proposed: '승인 대기', decided: '정함', executing: '실행 중', awaiting_result: '결과 대기', measured: '결과 나옴', reviewed: '검토함', rejected: '받아들이지 않음', cancelled: '접음',
};
/** 결정 유형 가운데 기록이 정해 둔 것의 말 — 그 밖의 유형(회사가 지은 이름)은 그대로 보인다. */
export const AREA_LABEL: Readonly<Record<string, string>> = { goal: '목적', metric_def: '지표의 계산법', metric_link: '지표 사이의 연결', authority: '권한과 선', belief_adopt: '믿음을 받아들이기', principle: '일하는 원칙' };
export const ROLE_LABEL: Readonly<Record<string, string>> = { assumed: '근거로 삼음', against: '반대 근거인데 진행', tested: '이 결정으로 시험' };
/** 판정함의 «그 밖에 내가 볼 것» — 무엇을 해 달라는 줄인가. */
export const DUE_LABEL: Readonly<Record<string, string>> = { post_review: '사후 검증', question: '질문', review_confirm: '검토 확정', def_audit: '계산법 확인', access: '권한 요청' };
export const WEIGHT_LABEL: Readonly<Record<string, string>> = { small_reversible: '작은 결정', significant: '보통', hard_to_reverse: '되돌리기 어려움' };
export const PROCESS_LABEL: Readonly<Record<string, string>> = { sound: '과정이 옳았다', partly: '부분적으로 옳았다', unsound: '옳지 않았다' };
export const CLOSED_LABEL: Readonly<Record<string, string>> = { refuted: '틀린 것으로 판정', superseded: '새 답으로 바뀜', stale: '낡음' };
/** 믿음을 바꾸는 변경안에서 지금 믿는 것이 어떻게 되나 — 판정하는 사람이 읽는 말. */
export const CLOSE_AS_LABEL: Readonly<Record<string, string>> = { refuted: '틀린 것으로 닫아요', superseded: '이 답으로 바꿔요', stale: '낡은 것으로 닫아요' };
export const STANCE_LABEL: Readonly<Record<string, string>> = { support: '지지', refute: '반박', context: '배경' };
/** 단계의 색 축 — 살아 있음(민트) · 지켜보는 중(호박) · 멈춤(회색). */
export const stageTone = (stage: string): 'live' | 'watch' | 'off' => (stage === 'working' ? 'live' : stage === 'paused' || stage === 'retired' ? 'off' : 'watch');
export const decisionOpen = (status: string): boolean => ['proposed', 'decided', 'executing', 'awaiting_result'].includes(status);

/** 값 표기 — 소수는 둘째 자리까지, 뒤의 0 은 뗀다. 단위는 붙여 쓴다. */
export function fmtVal(v: number | null | undefined, unit?: string | null): string {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '–';
  const n = Math.round(Number(v) * 100) / 100;
  return String(n) + (unit ?? '');
}
/** 구성원 id 를 그대로 보이지 않게 — `agent:key` 는 에이전트, `role:admin` 은 관리자, `right:n` 은 결정권, `policy:…` 는 사람이 판정하지 않고 규칙대로 확정한 것으로 읽는다. */
export function actorLabel(a: string | null | undefined, nameOf: (id: string) => string = (id) => id): string {
  if (!a) return '';
  if (a === 'system') return '시스템';
  if (a === 'role:admin') return '관리자';
  if (a.startsWith('agent:')) return `에이전트 ${a.slice(6)}`;
  if (a.startsWith('right:')) return '결정권에 따라';
  if (a === 'policy:own-schedule') return '에이전트가 스스로';
  if (a.startsWith('policy:')) return '정해 둔 규칙에 따라';
  return nameOf(a);
}

/** 목표까지 온 몫(0~1) — 기준선에서 목표까지의 거리 가운데 지금까지 온 만큼. 기준선 · 목표 · 지금 값 가운데 하나라도 없으면 null. */
export function attainment(m: Pick<Measure, 'baseline' | 'target' | 'latest'>): number | null {
  if (m.baseline == null || m.target == null || !m.latest || m.target === m.baseline) return null;
  const r = (m.latest.value - m.baseline) / (m.target - m.baseline);
  return Math.max(0, Math.min(1, r));
}
/** 지금 값이 기준선보다 좋아졌나(+1) · 나빠졌나(-1) · 그대로(0) — 목표가 기준선보다 위면 오르는 것이 좋다. */
export function trend(m: Pick<Measure, 'baseline' | 'target' | 'latest' | 'direction'>): -1 | 0 | 1 | null {
  if (m.baseline == null || !m.latest) return null;
  const up = m.direction ? m.direction !== 'down' : (m.target == null || m.target >= m.baseline);
  const d = m.latest.value - m.baseline;
  if (Math.abs(d) < 1e-9) return 0;
  return (d > 0) === up ? 1 : -1;
}
/** 넘으면 안 되는 선(가드레일)을 지키고 있나 — 선이 없거나 값이 없으면 null. */
export function guardrailOk(m: Pick<Measure, 'low' | 'high' | 'latest'>): boolean | null {
  if (!m.latest || (m.low == null && m.high == null)) return null;
  return (m.low == null || m.latest.value >= m.low) && (m.high == null || m.latest.value <= m.high);
}
/** 계산법이 도중에 바뀌었나 — 관측이 둘 이상의 계산법으로 재졌다. 바뀐 자리의 순번(그 관측부터 새 계산법)을 돌려준다. */
export function defChangeAt(points: readonly Point[]): number | null {
  for (let i = 1; i < points.length; i++) if (points[i].def_id != null && points[i - 1].def_id != null && points[i].def_id !== points[i - 1].def_id) return i;
  return null;
}

export interface Spark { d: string; last: { x: number; y: number } | null; xs: number[]; ys: number[] }
/**
 * 추이선의 좌표 — 값 범위에 기준선 · 목표 · 선을 함께 넣어 위아래 자리를 잡는다(선이 판 밖으로 나가지 않게).
 *  관측이 하나면 점 하나만 돌려준다(d 는 빈 글).
 */
export function sparkPath(points: readonly Point[], w: number, h: number, extra: Array<number | null | undefined> = [], pad = 4): Spark {
  const vals = points.map((p) => p.value);
  const all = [...vals, ...extra.filter((x): x is number => x != null && Number.isFinite(x))];
  if (!vals.length) return { d: '', last: null, xs: [], ys: [] };
  let lo = Math.min(...all), hi = Math.max(...all);
  if (hi - lo < 1e-9) { lo -= 1; hi += 1; }
  const y = (v: number): number => Math.round((pad + (h - pad * 2) * (1 - (v - lo) / (hi - lo))) * 10) / 10;
  const x = (i: number): number => Math.round((vals.length === 1 ? w / 2 : pad + (w - pad * 2) * (i / (vals.length - 1))) * 10) / 10;
  const xs = vals.map((_, i) => x(i)), ys = vals.map((v) => y(v));
  const d = vals.length > 1 ? vals.map((_, i) => `${i ? 'L' : 'M'}${xs[i]} ${ys[i]}`).join(' ') : '';
  return { d, last: { x: xs[xs.length - 1], y: ys[ys.length - 1] }, xs, ys };
}
/** 추이선 위에서 값 하나의 세로 자리(기준선 · 목표 눈금을 긋는 데 쓴다). sparkPath 와 같은 범위를 쓴다. */
export function sparkY(points: readonly Point[], h: number, v: number, extra: Array<number | null | undefined> = [], pad = 4): number {
  const all = [...points.map((p) => p.value), ...extra.filter((x): x is number => x != null && Number.isFinite(x))];
  let lo = Math.min(...all), hi = Math.max(...all);
  if (hi - lo < 1e-9) { lo -= 1; hi += 1; }
  return Math.round((pad + (h - pad * 2) * (1 - (v - lo) / (hi - lo))) * 10) / 10;
}

export interface Prediction {
  id: number; kind: string; metric_label?: string | null; unit?: string | null; segment?: string | null; delta_vs?: string | null;
  low: number | null; high: number | null; signal_md?: string | null; due?: string | null; none_reason?: string | null; falsify_md?: string | null; confidence?: number | null;
  outcome: null | { actual: number | null; baseline: number | null; in_range?: boolean | null; signal_observed?: string | null; action_sensitive?: string | null; def_changed?: boolean; confounders_md?: string | null; interpretation_md?: string | null; method?: string | null };
}
/** 예상 한 줄 — «유료 전환율 3.25~3.5%» · «신호: …» · «적지 않음». */
export function predictionText(p: Prediction): string {
  if (p.kind === 'numeric') {
    const range = p.low != null && p.high != null ? `${fmtVal(p.low)}~${fmtVal(p.high, p.unit)}` : p.low != null ? `${fmtVal(p.low, p.unit)} 이상` : `${fmtVal(p.high, p.unit)} 이하`;
    const vs = p.delta_vs ? ` (${p.delta_vs === 'baseline' ? '앞 값' : p.delta_vs} 대비)` : '';
    return `${p.metric_label ?? '지표'}${p.segment ? `(${p.segment})` : ''} ${range}${vs}`;
  }
  if (p.kind === 'signal') return String(p.signal_md ?? '');
  return `예상을 적지 않음: ${p.none_reason ?? ''}`;
}
/** 결과 한 줄과 그 색 — 범위 안(good) · 밖(bad) · 판정 없음(mute) · 아직(wait). */
export function outcomeText(p: Prediction): { text: string; tone: 'good' | 'bad' | 'mute' | 'wait' } {
  const o = p.outcome;
  if (p.kind === 'none') return { text: '', tone: 'mute' };
  if (!o) return { text: p.due ? `${String(p.due).slice(5, 10).replace('-', '.')}에 결과 확인` : '아직', tone: 'wait' };
  if (p.kind === 'signal') return { text: o.signal_observed === 'yes' ? '신호를 봤다' : o.signal_observed === 'partly' ? '일부만 봤다' : '보지 못했다', tone: o.signal_observed === 'yes' ? 'good' : o.signal_observed === 'partly' ? 'mute' : 'bad' };
  const val = `${o.baseline != null ? `${fmtVal(o.baseline)} → ` : ''}${fmtVal(o.actual, p.unit)}`;
  if (o.in_range == null) return { text: `${val} · 범위를 정하지 않음${o.def_changed ? '(계산법이 바뀜)' : ''}`, tone: 'mute' };
  return { text: `${val} · 예상 ${o.in_range ? '안' : '밖'}`, tone: o.in_range ? 'good' : 'bad' };
}

/** 지난 4주의 하루별 «달라진 것» 수 — 띠의 작은 막대. today 는 YYYY-MM-DD. */
export function changeDays(changes: ReadonlyArray<{ at?: string | null }>, today: string, days = 28): number[] {
  const end = Date.parse(`${today}T00:00:00Z`);
  const out = new Array<number>(days).fill(0);
  for (const c of changes) {
    if (!c.at) continue;
    const k = Math.round((end - Date.parse(`${String(c.at).slice(0, 10)}T00:00:00Z`)) / 86400000);
    if (k >= 0 && k < days) out[days - 1 - k]++;
  }
  return out;
}

/** 'YYYY-MM-DD…' → 'MM.DD'. 없으면 빈 글. */
//  날짜만 온 것은 그대로, 때까지 온 것(…T…Z)은 보는 사람의 시간대로 읽는다 — 글자를 그대로 자르면 한국의 새벽 0~9시에 생긴 것이 하루 앞으로 보인다.
export const dayLabel = (s: string | null | undefined): string => {
  if (!s) return '';
  const t = String(s), d = /T\d/.test(t) ? new Date(t) : null;
  return d && !Number.isNaN(d.getTime()) ? whenLabel(t).slice(0, 5) : t.slice(5, 10).replace('-', '.');
};

interface Goalish { measures?: Measure[] | null }
/** 목적들에서 대표 지표 하나(없으면 null) — 목록의 판과 «지금» 띠가 보이는 수. */
export function primaryOf(goals: ReadonlyArray<Goalish> | null | undefined): Measure | null {
  return (goals ?? []).flatMap((g) => g.measures ?? []).find((m) => m.role === 'primary') ?? null;
}
/** 목적들에 붙은 «넘으면 안 되는 선» 지표 전부. */
export function guardsOf(goals: ReadonlyArray<Goalish> | null | undefined): Measure[] {
  return (goals ?? []).flatMap((g) => g.measures ?? []).filter((m) => m.role === 'guardrail');
}

/**
 * 지표 값 아래의 설명 한 줄과 그 색.
 *  대표 · 참고 — «3.1 → 목표 3.26% · 50%». 기준선보다 나빠졌으면 달성률(0%) 대신 «기준선 3.1% 보다 낮음 · 목표 3.26%» 을 warn 으로(낮을수록 좋은 지표가 올랐으면 «높음»).
 *  넘으면 안 되는 선 — «4% 이하 · 선 안», 넘었으면 «4% 이하 · 선을 넘음» 을 bad 로. 값이 아직 없으면 선만 적는다.
 */
export function measureCaption(m: Pick<Measure, 'role' | 'unit' | 'baseline' | 'target' | 'low' | 'high' | 'latest' | 'direction'>): { text: string; tone: '' | 'warn' | 'bad' } {
  if (m.role === 'guardrail') {
    const ok = guardrailOk(m);
    const line = [m.low != null ? `${fmtVal(m.low, m.unit)} 이상` : '', m.high != null ? `${fmtVal(m.high, m.unit)} 이하` : ''].filter(Boolean).join(' · ');
    return { text: [line, ok === false ? '한도를 넘음' : ok ? '한도 안' : ''].filter(Boolean).join(' · '), tone: ok === false ? 'bad' : '' };
  }
  if (trend(m) === -1 && m.latest && m.baseline != null) {
    return { text: [`기준선 ${fmtVal(m.baseline, m.unit)} 보다 ${m.latest.value < m.baseline ? '낮음' : '높음'}`, m.target != null ? `목표 ${fmtVal(m.target, m.unit)}` : ''].filter(Boolean).join(' · '), tone: 'warn' };
  }
  const att = attainment(m);
  const span = m.baseline != null && m.target != null ? `${fmtVal(m.baseline)}에서 목표 ${fmtVal(m.target, m.unit)}까지` : m.target != null ? `목표 ${fmtVal(m.target, m.unit)}` : m.baseline != null ? `기준선 ${fmtVal(m.baseline, m.unit)}` : '';
  return { text: [span, att != null ? `${Math.round(att * 100)}%` : ''].filter(Boolean).join(' · '), tone: '' };
}

interface Decisionish { status: string; overridden?: boolean | null; predictions?: Prediction[] | null }
/** 결정 한 줄의 점 색 — 사람이 뒤집었으면 bad · 아직 진행 중이면 live · 끝났으면 off. */
export const decisionTone = (d: Decisionish): 'bad' | 'live' | 'off' => (d.overridden ? 'bad' : decisionOpen(d.status) ? 'live' : 'off');
/** 결정 한 줄에 보일 예상 — «적지 않음» 이 아닌 첫 예상. */
export const leadPrediction = (d: Decisionish): Prediction | null => (d.predictions ?? []).find((p) => p.kind !== 'none') ?? null;
/**
 * 결정 한 줄의 결과 — 값과 판정만 짧게(앞 값 · 계산법이 바뀐 까닭은 서랍에서 읽는다).
 *  받아들이지 않았거나 접은 결정은 실행되지 않았으니 결과를 기다리지 않는다 — «언제 봄» 을 보이지 않는다(null). 결과가 이미 적혀 있으면 그것은 보인다.
 */
export function rowOutcome(d: Decisionish): { text: string; tone: 'good' | 'bad' | 'mute' | 'wait' } | null {
  const p = leadPrediction(d);
  if (!p) return null;
  if (!p.outcome) return d.status === 'rejected' || d.status === 'cancelled' ? null : outcomeText(p);
  const full = outcomeText(p);
  if (p.kind !== 'numeric') return full;
  return { text: `${fmtVal(p.outcome.actual, p.unit)} · ${p.outcome.in_range == null ? '범위를 정하지 않음' : p.outcome.in_range ? '예상 안' : '예상 밖'}`, tone: full.tone };
}

interface BeliefRef { version_id?: number | string | null; role?: string | null; [k: string]: unknown }
/** 결정이 기댄 믿음 — 같은 판을 두 역할로 가리킨 줄(근거로 삼으면서 시험도 함)은 한 줄로 접고 역할을 나란히 적는다. 순서는 처음 나온 대로. */
export function beliefRows<T extends BeliefRef>(list: ReadonlyArray<T> | null | undefined): Array<T & { roles: string[] }> {
  const by = new Map<string, T & { roles: string[] }>();
  (list ?? []).forEach((b, i) => {
    const key = b.version_id != null ? `v${b.version_id}` : `#${i}`;   // 판 번호가 없는 줄은 서로 접지 않는다
    const role = ROLE_LABEL[String(b.role)] ?? String(b.role ?? '');
    const hit = by.get(key);
    if (hit) { if (role && !hit.roles.includes(role)) hit.roles.push(role); } else by.set(key, { ...b, roles: role ? [role] : [] });
  });
  return [...by.values()];
}

interface ChangeItem { kind_label?: string | null; effect?: string | null; detail?: { decision?: { title?: string | null } | null; candidate?: { state?: string | null; claim?: string | null } | null } | null }
/** 변경안의 머리 한 줄 — 결정 승인은 그 결정의 제목, 믿음은 받아들이려는 답(모름이면 «모름으로 둔다»), 그 밖은 서버가 적은 «무엇이 무엇으로 바뀌나». */
export function changeTitle(x: ChangeItem): string {
  const d = x.detail ?? {};
  if (d.decision?.title) return d.decision.title;
  if (d.candidate) return d.candidate.state === 'unknown' ? '모름으로 둔다' : String(d.candidate.claim || x.effect || x.kind_label || '');
  return String(x.effect || x.kind_label || '');
}

interface InboxItem { kind?: string; kind_label?: string | null; agent?: string | null; title?: string | null; text?: string | null; effect?: string | null; detail?: { decision?: { title?: string | null } | null; question?: unknown } | null }
/** «내 차례» 한 줄 — 무엇을 해 달라는지와 무엇에 대한 것인지만(무엇이 무엇으로 바뀌는지는 판정함에서 읽는다). */
export function turnLabel(x: InboxItem): string {
  const what = x.kind_label || DUE_LABEL[String(x.kind)] || '';
  const about = x.detail?.decision?.title || x.title || (typeof x.detail?.question === 'string' ? x.detail.question : '') || '';
  return [what, about].filter(Boolean).join(' · ') || String(x.text ?? x.effect ?? '');
}
/** 판정함에서 이 에이전트의 일로 나를 기다리는 것 — 판정할 변경안 먼저, 그 밖의 것 뒤에. */
export function mineFor<T extends InboxItem>(inbox: { to_judge?: T[] | null; others?: T[] | null } | null | undefined, agentKey: string): T[] {
  return [...(inbox?.to_judge ?? []), ...(inbox?.others ?? [])].filter((x) => x.agent === agentKey);
}

// ── 설정 · 실행(#5827 동적 설정 — 대표 결정 2026-12-01 «앱 판을 올리지 않고 에이전트 설정을 바꾼다») ──────────────────────────
/** 편집하는 실행값만 명시한다. 나머지는 서버의 원래 값을 보존한다. */
export interface WorkOptions {
  model?: string; effort?: string; completion?: string; readOnly?: true; tools?: string[]; apps?: string[];
  node?: string; groupBy?: 'request' | 'duty'; resultTarget?: 'record' | 'sponsor'; timeoutSec?: number;
  resources?: { memoryMb?: number; [key: string]: unknown };
  [key: string]: unknown;
}
export interface WorkApp {
  id: string; title: string;
  tools: { name: string; title: string; write: boolean }[];
}
/** 이름이 같은 설치 앱은 허용을 결정하기 전부터 앱 번호로 구분한다. */
export function distinctAppTitles<T extends WorkApp>(apps: T[]): T[] {
  const seen = new Set<string>(), repeated = new Set<string>();
  for (const app of apps) { if (seen.has(app.title)) repeated.add(app.title); seen.add(app.title); }
  return apps.map(app => repeated.has(app.title) ? { ...app, title: app.title + ' (' + app.id + ')' } : app);
}
/** 업무 한 건을 조회·변경하는 전용 API의 응답. */
export interface Routine { key: string; title: string; cron: string; task_md: string; enabled: boolean; task_id?: number | null; execution?: WorkOptions; /** 한 번 실행의 시간 상한(분) */ timeout_min?: number; /** 이 예약을 부탁한 사람(#6745) — 그 사람의 AI 계정부터 쓴다. 없으면 null */ asked_by?: string | null }
/** 예약이 있는 업무의 다음 시각과 지난 결과(서버 routineStatusOf). */
export interface Booking { next_at?: string | null; last_at?: string | null; last_status?: string | null; last_note?: string | null; stopped?: boolean }
export const BOOKING_STOPPED = '연속 실패로 예약이 중지됐습니다. 업무를 고쳐 저장하면 다시 시작합니다.';
const BOOKED: Record<string, string> = { ok: '시작함', skipped: '건너뜀', error: '실패' };
/** 업무 한 줄에 붙이는 예약 상태. 아직 돈 적이 없으면 다음 시각만 적는다. */
export function bookingText(b: Booking | null | undefined): string | null {
  if (!b) return null;
  const last = b.last_at ? ['지난번', whenLabel(b.last_at), BOOKED[b.last_status ?? '']].filter(Boolean).join(' ') : '';
  const why = last && b.last_status !== 'ok' && b.last_note ? ': ' + b.last_note : '';
  return [b.next_at ? '다음 ' + whenLabel(b.next_at) : '', last + why].filter(Boolean).join(' · ') || null;
}
/** 고르기 쉬운 때 — 고르면 이 cron 이 들어간다. 그 밖의 cron 은 «직접» 으로 보인다. */
export const CRON_PRESETS: ReadonlyArray<{ cron: string; label: string }> = [
  //  #5827 2단계 — 정해 둔 때 없는 리듬(바깥 앱 신호 · 지금 깨우기로만 — 슬랙 리마인더가 깨우는 스크럼).
  //   지금 깨우기로도 돌지만 그때는 슬랙 스레드에 답하지 않는다(격리 리뷰 2단계 R3 F10) — 놓친 신호는 그 스레드에서 다시 부르는 경로로 잇는다.
  { cron: '', label: '정해 둔 시간 없음. 바깥 앱이 알리거나 [지금 실행]을 누르면 실행해요' },
  { cron: '0 9 * * 1-5', label: '평일 아침 9시' }, { cron: '0 9 * * *', label: '매일 아침 9시' }, { cron: '0 9 * * 1', label: '매주 월요일 아침 9시' },
  { cron: '0 17 * * 5', label: '매주 금요일 오후 5시' }, { cron: '0 * * * *', label: '매시간' },
];
const DOW = ['일', '월', '화', '수', '목', '금', '토'];
const hm = (h: string, m: string): string => `${Number(h) < 12 ? '오전' : '오후'} ${Number(h) % 12 === 0 ? 12 : Number(h) % 12}시${Number(m) ? ` ${Number(m)}분` : ''}`;
/** cron 을 사람의 말로 — 고르기 쉬운 때는 그 이름, 흔한 꼴(매일 · 평일 · 매주 하루 · 매시간)은 말로, 그 밖은 cron 그대로. */
export function cronLabel(expr: string | null | undefined): string {
  const e = String(expr ?? '').trim().replace(/\s+/g, ' ');
  const p = CRON_PRESETS.find((x) => x.cron === e);
  if (p) return p.label;
  let m: RegExpMatchArray | null;
  if ((m = e.match(/^(\d{1,2}) (\d{1,2}) \* \* \*$/))) return `매일 ${hm(m[2], m[1])}`;
  if ((m = e.match(/^(\d{1,2}) (\d{1,2}) \* \* 1-5$/))) return `평일 ${hm(m[2], m[1])}`;
  if ((m = e.match(/^(\d{1,2}) (\d{1,2}) \* \* ([0-6])$/))) return `매주 ${DOW[Number(m[3])]}요일 ${hm(m[2], m[1])}`;
  if ((m = e.match(/^(\d{1,2}) \* \* \* \*$/))) return Number(m[1]) ? `매시간 ${Number(m[1])}분` : '매시간';
  return e;
}
/** 새 업무의 key — 이미 쓰는 key 와 겹치지 않는 r1 · r2 …(사람은 key 를 보지 않는다 · 서버 꼴 [a-z][a-z0-9-]{1,39}). */
export function nextRoutineKey(taken: ReadonlyArray<string>): string {
  for (let n = 1; ; n++) if (!taken.includes(`r${n}`)) return `r${n}`;
}
/** 새 에이전트의 key — 사람에게 묻지 않는다(주소 · 기록의 이름표에만 쓰인다). 서버 꼴: 소문자로 시작하는 2~40자. */
export const newAgentKey = (now: number = Date.now()): string => `ag-${now.toString(36)}`;

/** 요청 관계 한 줄(#5827 1단계) — all = 모두 · member · team = 그 사람 · 그 팀 · app = 그 앱이 자기 로직으로 부를 수 있다. */
/** external — 라이블리 구성원이 아닌 사람(관리자가 슬랙 다리의 «바깥 사람 요청» 경로를 켰을 때만 쓰인다 · #5827 2단계). */
export interface Requester { kind: 'all' | 'member' | 'team' | 'app' | 'external'; id?: string }
/** 바깥 앱에 쓰기 범위 한 줄(#5827 2단계) — 다리 · 그 다리의 채널 id. */
export interface WriteScope { bridge: string; places: string[] }
export interface SpecLike { name?: string; charter_md?: string | null; instructions_md?: string | null; tools?: string[] | null; /** 구성원과 같은 기본 도구를 쓰나 */ like_member?: boolean; /** 그 기본 도구에서 뺀 것 */ tools_off?: string[]; /** 도는 모델 · 생각 깊이 · 컴퓨터 — 빈 글은 기본값이다 */ model?: string; effort?: string; node?: string; stage?: string; sponsor_member?: string; requesters?: Requester[] | null; writes?: WriteScope[] }
const SPEC_KEYS: ReadonlyArray<keyof SpecLike> = ['name', 'charter_md', 'instructions_md', 'tools', 'like_member', 'tools_off', 'model', 'effort', 'node', 'stage', 'sponsor_member', 'requesters', 'writes'];
/** 쓰기 범위를 견줄 꼴 — 다리 · 채널 차례와 무관 · 채널이 빈 다리는 뺀다. */
export const writesNorm = (v: unknown): WriteScope[] => (Array.isArray(v) ? (v as WriteScope[]) : [])
  .map((w) => ({ bridge: String(w?.bridge ?? ''), places: [...new Set((Array.isArray(w?.places) ? w.places : []).map(String))].sort() }))
  .filter((w) => w.bridge && w.places.length).sort((a, b) => a.bridge.localeCompare(b.bridge));
/** 요청 관계를 견줄 꼴 — 차례와 무관 · all 이 있으면 사람 · 팀은 뜻이 없다(서버 normalizeRequesters 와 같은 규칙). */
export function requestersNorm(v: unknown): Requester[] | null {
  if (!Array.isArray(v)) return null;
  const seen = new Set<string>();
  const xs: Requester[] = [];
  for (const r of v as Requester[]) {
    if (!r || !['all', 'member', 'team', 'app', 'external'].includes(r.kind)) continue;
    const bare = r.kind === 'all' || r.kind === 'external';
    const id = bare ? '' : String(r.id ?? '').trim();
    if (!bare && !id) continue;
    const k = `${r.kind}:${id}`;
    if (seen.has(k)) continue;
    seen.add(k);
    xs.push(bare ? { kind: r.kind } : { kind: r.kind, id });
  }
  const all = xs.some((r) => r.kind === 'all');
  return (all ? xs.filter((r) => r.kind === 'all' || r.kind === 'app' || r.kind === 'external') : xs).sort((a, b) => `${a.kind}:${a.id ?? ''}`.localeCompare(`${b.kind}:${b.id ?? ''}`));
}
/** 앱 목록에서 읽는 칸. */
interface ListedApp { id: string; title?: string | null; manifest?: { permissions?: { ai_runs?: unknown; tools?: string[] }; provides?: { events?: unknown[]; requests?: unknown[] } } | null }
/** 「부를 수 있는 앱」에 올릴 앱. AI 실행을 쓰거나 사건 · 업무 요청을 보내는 앱이다. 이미 허용한 앱은 목록에서 빠졌어도 남긴다 — 그래야 허용을 풀 수 있다. */
export function callingApps(apps: readonly ListedApp[], reqs: readonly Requester[]): { id: string; title: string }[] {
  const allowed = reqs.flatMap((r) => (r.kind === 'app' && r.id ? [r.id] : []));
  const calls = ({ manifest: m }: ListedApp): boolean => m?.permissions?.ai_runs === true || !!m?.permissions?.tools?.includes('app_ai_run') || !!m?.provides?.events?.length || !!m?.provides?.requests?.length;
  const shown = apps.filter((x) => x.id !== 'agent-record' && (allowed.includes(x.id) || calls(x)));
  return [...shown.map((x) => ({ id: x.id, title: x.title || x.id })), ...allowed.filter((id) => !shown.some((x) => x.id === id)).map((id) => ({ id, title: `${id} (지금 목록에 없는 앱)` }))];
}
const specNorm = (k: keyof SpecLike, v: unknown): unknown => {
  if (k === 'tools') return Array.isArray(v) ? [...v].sort() : null;
  if (k === 'tools_off') return Array.isArray(v) ? [...v].sort() : [];
  if (k === 'requesters') return requestersNorm(v);
  if (k === 'writes') return writesNorm(v);
  if (typeof v === 'string') return v.trim() === '' && (k === 'instructions_md' || k === 'charter_md') ? null : v.trim();
  return v ?? null;
};
/** 고를 수 있는 모델 — 버전은 적지 않는다(실행할 때 가장 새 것이 된다, #6830). 지금 쓰는 것이 여기 없으면(버전까지 정한 것 · 직접 적은 id) 그 값도 한 줄로 보인다. */
export const RUN_MODELS: ReadonlyArray<{ value: string; label: string }> = [{ value: '', label: '계정의 기본 모델' }, { value: 'opus', label: 'Opus' }, { value: 'sonnet', label: 'Sonnet' }, { value: 'haiku', label: 'Haiku' }, { value: 'fable', label: 'Fable' }];
export const RUN_EFFORTS: ReadonlyArray<{ value: string; label: string }> = [{ value: '', label: '계정의 기본값' }, { value: 'low', label: '얕게' }, { value: 'medium', label: '보통' }, { value: 'high', label: '깊게' }, { value: 'xhigh', label: '더 깊게' }, { value: 'max', label: '가장 깊게' }];
/** 고르는 줄에 지금 값을 빠뜨리지 않는다 — 목록에 없는 값이 조용히 기본값으로 바뀌어 저장되지 않게. */
export const withNow = (xs: ReadonlyArray<{ value: string; label: string }>, now: string, why = ''): Array<{ value: string; label: string }> => (now && !xs.some((x) => x.value === now) ? [...xs, { value: now, label: `${now}${why}` }] : [...xs]);
/**
 * 저장할 것 — 바뀐 칸만(같은 값을 다시 보내면 판 이력에 빈 변경이 쌓인다). 도구는 차례와 무관하게 견주고, 빈 글은 «없음» 으로 본다.
 *  맡은 업무와 일정은 duties.ts가 업무별 판을 확인해 별도 저장한다.
 */
export function specPatch(before: SpecLike, after: SpecLike): Partial<SpecLike> {
  const out: Record<string, unknown> = {};
  for (const k of SPEC_KEYS) {
    if (!(k in after)) continue;
    const a = specNorm(k, after[k]), b = specNorm(k, before[k]);
    if (JSON.stringify(a) !== JSON.stringify(b)) out[k] = k === 'tools' ? (after.tools == null ? null : [...after.tools]) : a;
  }
  return out as Partial<SpecLike>;
}

/** 노출 경고(#5827 1단계)의 셈 — 서버 agent_exposure 의 exposure. */
export interface ExposureLike {
  people: number; direct_people?: number; checked: number; capped: boolean;
  knowledge: { count: number; top: Array<{ name: string; n: number }> };
  sources: { count: number; top: Array<{ name: string; n: number }> };
  records?: { count: number; top: Array<{ name: string; n: number }> };
  db_sources: string[]; unmask?: number; lists: number; projects?: number; db_note: boolean;
  /** #5827 2단계 — 슬랙: 부르는 자리 · 쓰기 채널의 라이블리 밖 사람 수 · 어느 채널에서나 불리나 · 바깥 사람 요청을 켠 경로 */
  slack?: { outside: number; anywhere: boolean; capped?: boolean; external_routes: Array<{ bridge: string; seq: number }>; external_allowed?: boolean; errors?: string[] };
}
/**
 * 노출 경고의 말 — 없으면 «원래 볼 수 없는 자료가 이 에이전트를 통해 전달될 사람은 없어요».
 *  있으면 둘로 말한다: 에이전트가 쓴 기록 · 지식(기본 공개범위가 «모두»)으로 볼 수 있는 사람 수, 그 가운데 요청해 답으로 바로 받을 수 있는 사람 수.
 *  그다음 무엇을(지식 · 자료 · 기록 · 데이터소스 · 가린 칸 보기 권한 · 비공개 목록 — 큰 묶음부터 셋). 센 사람이 200명에서 잘렸으면 «약».
 *  데이터소스가 있으면 바깥 DB 는 따로 걸러질 수 있다는 말을 덧붙인다.
 */
export function exposureLines(x: ExposureLike | null | undefined): { tone: 'ok' | 'warn'; head: string; lines: string[] } {
  if (!x) return { tone: 'ok', head: '', lines: [] };
  const n = (v: number): string => v.toLocaleString('ko-KR');
  const tops = (t: Array<{ name: string; n: number }>): string => (t.length ? ` — ${t.map((c) => `${c.name} ${c.n}건`).join(' · ')}` : '');
  const lines = [
    x.knowledge.count ? `지식 ${n(x.knowledge.count)}건${tops(x.knowledge.top)}` : null,
    x.sources.count ? `자료 ${n(x.sources.count)}건${tops(x.sources.top)}` : null,
    x.records?.count ? `기록 ${n(x.records.count)}건${tops(x.records.top)}` : null,
    x.db_sources.length ? `데이터소스 ${x.db_sources.join(' · ')}` : null,
    x.unmask ? `가린 칸 보기 권한 ${n(x.unmask)}개` : null,
    x.lists ? `비공개 목록 ${x.lists}개` : null,
    x.projects ? `비공개 프로젝트 ${x.projects}개` : null,
  ].filter((v): v is string => !!v);
  const sl = x.slack;
  const extBridges = [...new Set((sl?.external_routes ?? []).map((r) => r.bridge))].join(' · ');
  const note = [
    ...(x.db_note ? ['바깥 데이터소스는 그쪽 설정에 따라 사람마다 따로 걸러질 수 있어요.'] : []),
    ...(sl?.anywhere ? ['슬랙에서 봇이 들어간 모든 채널에서 이 에이전트를 부를 수 있어요. 그 채널의 사람도 답을 봐요. 채널을 고르지 않아 몇 명이 보는지 셀 수 없어요.'] : []),
    ...(sl?.outside ? [`슬랙 채널에 라이블리 밖 사람(봇 포함)이 ${n(sl.outside)}명${sl.capped ? ' 이상' : ''} 있어요. 그 사람들도 답과 글을 봐요.`] : []),
    ...(sl?.errors?.length ? [`슬랙 채널의 사람을 다 세지 못했어요. ${sl.errors[0]}${sl.errors.length > 1 ? ` 외 ${sl.errors.length - 1}건` : ''} 지금 보이는 수는 확인한 만큼이에요.`] : []),
    ...(extBridges && sl?.external_allowed ? [`라이블리 구성원이 아닌 사람의 요청도 받아요(다리 ${extBridges}).`] : []),
    ...(extBridges && !sl?.external_allowed ? [`관리자가 봇 연결 ${extBridges}에서 바깥 사람 요청을 켰지만, [요청할 수 있는 사람]에 바깥 사람이 없어 받지 않아요.`] : []),
    ...(!extBridges && sl?.external_allowed ? ['[요청할 수 있는 사람]에 바깥 사람을 추가했지만, 바깥 사람 요청을 켠 봇 연결이 없어 아직 받지 않아요.'] : []),
  ];
  //  셀 수 없음(어느 채널이든 · 못 셈)도 경고다 — «없음» 으로 보이지 않게(격리 리뷰 2단계 R1 F6).
  const unknown = !!(sl?.anywhere || sl?.errors?.length || sl?.capped);
  const extOn = !!(extBridges && sl?.external_allowed);
  if (!x.people) return { tone: sl?.outside || extOn || unknown ? 'warn' : 'ok', head: '원래 볼 수 없는 자료가 이 에이전트를 통해 전달될 라이블리 구성원은 없어요.', lines: note };
  const about = x.capped ? '약 ' : '';
  //  두 수를 늘 함께 — 요청 관계를 좁히면 «바로 받는 사람» 이 줄고(0명도 적는다), 열린 자리의 수는 기록 · 지식의 공개범위를 좁혀야 준다(격리 리뷰 R4 F9).
  const direct = ` 그 가운데 ${about}${n(x.direct_people ?? 0)}명은 이 에이전트에게 요청해 답으로 바로 받을 수 있어요.`;
  return {
    tone: 'warn',
    head: `${about}${n(x.people)}명이 원래 볼 수 없는 자료를 이 에이전트가 쓴 기록 · 지식으로 볼 수 있어요.${direct}`,
    lines: [...lines, ...note, '바로 받는 사람은 [요청할 수 있는 사람]을 줄이면 줄어요. 기록과 지식으로 볼 수 있는 사람은 에이전트가 쓰는 기록의 공개 범위를 좁혀야 줄어요.'],
  };
}

/**
 * 손발 칸의 «권한이 있어야 써요» 표시(#5827 1단계) — 에이전트는 자기 신원(구성원)의 권한으로 일한다. 데이터 조회(db_query · db_schema)는
 *  그 신원에 데이터소스 권한이 없으면 실행에서 막힌다. 신원이 아직 없으면(첫 실행 전) 표시하지 않는다. 표시할 것이 없으면 null.
 */
export function toolNeedsGrant(name: string, identity: { db_sources?: string[] | null } | null | undefined): string | null {
  if (!identity) return null;
  if ((name === 'db_query' || name === 'db_schema') && !(identity.db_sources ?? []).length) return '관리자가 [권한]에서 데이터소스를 허용해야 써요';
  return null;
}

export const RUN_STATUS: Readonly<Record<string, string>> = { queued: '기다리는 중', running: '실행 중', waiting: '답을 기다리는 중', done: '끝남', failed: '실패', canceled: '취소함' };
export const runTone = (status: string): 'live' | 'bad' | 'off' => (status === 'queued' || status === 'running' || status === 'waiting' ? 'live' : status === 'failed' ? 'bad' : 'off');
/** 실행 한 줄의 뒤꼬리 — 쓴 토큰 · 비용(있는 것만). 실행 기록이 화면에 보이는 유일한 비용 표시다. */
export function runCost(r: { tokens?: number | null; cost_usd?: number | null }): string {
  const parts: string[] = [];
  if (typeof r.tokens === 'number' && r.tokens > 0) parts.push(`${r.tokens >= 10000 ? `${Math.round(r.tokens / 1000)}천` : r.tokens.toLocaleString('ko-KR')} 토큰`);
  if (typeof r.cost_usd === 'number' && r.cost_usd > 0) parts.push(`$${r.cost_usd < 0.01 ? r.cost_usd.toFixed(3) : r.cost_usd.toFixed(2)}`);
  return parts.join(' · ');
}
/** 때 — 월.일 시:분(그 사람의 시계). 없으면 빈 글. */
export function whenLabel(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}.${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export interface GoalNode { id: number; parents?: Array<{ id: number }>; children?: Array<{ id: number }> }
/**
 * 회사 목표의 차례 — 위 목적(볼 수 있는 위가 없는 것)부터, 그 아래 목적을 바로 밑에 한 단 들여서. 같은 목적은 한 번만(둘 이상의 위에 걸려도 처음 만난 자리).
 *  들여쓰기는 두 단까지 — 그보다 깊은 것은 두 단으로 보인다(화면이 좁아지지 않게).
 */
export function goalTree<T extends GoalNode>(goals: ReadonlyArray<T>): Array<{ goal: T; depth: number }> {
  const byId = new Map(goals.map((g) => [g.id, g]));
  const seen = new Set<number>();
  const out: Array<{ goal: T; depth: number }> = [];
  const walk = (g: T, depth: number): void => {
    if (seen.has(g.id)) return;
    seen.add(g.id);
    out.push({ goal: g, depth: Math.min(depth, 2) });
    for (const c of g.children ?? []) { const x = byId.get(c.id); if (x) walk(x, depth + 1); }
  };
  for (const g of goals) if (!(g.parents ?? []).some((p) => byId.has(p.id))) walk(g, 0);
  for (const g of goals) walk(g, 0);   // 고리(서로가 서로의 위)로 뿌리가 없는 것도 빠뜨리지 않는다
  return out;
}
