// lib/agents-model.ts — 「에이전트」 앱(#5827)의 셈과 말. 화면(v2/agents.ts)이 쓰는 순수 판정만 둔다(DOM 없음 — scripts/agents-app.test.mjs 가 화면 없이 잰다).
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
  draft: '초안', proposed: '승인 대기', decided: '정함', executing: '실행 중', awaiting_result: '결과 대기', measured: '결과 나옴', reviewed: '돌아봄', rejected: '받아들이지 않음', cancelled: '접음',
};
/** 결정 유형 가운데 기록이 정해 둔 것의 말 — 그 밖의 유형(회사가 지은 이름)은 그대로 보인다. */
export const AREA_LABEL: Readonly<Record<string, string>> = { goal: '목적', metric_def: '지표의 계산법', metric_link: '지표 사이의 연결', authority: '권한과 선', belief_adopt: '믿음을 받아들이기', principle: '일하는 원칙' };
export const ROLE_LABEL: Readonly<Record<string, string>> = { assumed: '근거로 삼음', against: '반대 근거인데 진행', tested: '이 결정으로 시험' };
/** 판정함의 «그 밖에 내가 볼 것» — 무엇을 해 달라는 줄인가. */
export const DUE_LABEL: Readonly<Record<string, string>> = { post_review: '사후 검증', question: '질문', review_confirm: '검토 확정', def_audit: '계산법 확인' };
/** 사람이 답에 붙이는 확신 — 수를 묻지 않고 셋 가운데 고르게 한다. */
export const CONFIDENCE_CHOICES: ReadonlyArray<{ value: number; label: string }> = [{ value: 0.9, label: '확실해요' }, { value: 0.7, label: '아마 그럴 거예요' }, { value: 0.5, label: '추측이에요' }];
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
/** 구성원 id 를 그대로 보이지 않게 — `agent:key` 는 에이전트, `role:admin` 은 관리자, `right:n` 은 결정권으로 읽는다. */
export function actorLabel(a: string | null | undefined, nameOf: (id: string) => string = (id) => id): string {
  if (!a) return '';
  if (a === 'system') return '시스템';
  if (a === 'role:admin') return '관리자';
  if (a.startsWith('agent:')) return `에이전트 ${a.slice(6)}`;
  if (a.startsWith('right:')) return '결정권에 따라';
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
  return `예상을 적지 않음 — ${p.none_reason ?? ''}`;
}
/** 결과 한 줄과 그 색 — 범위 안(good) · 밖(bad) · 판정 없음(mute) · 아직(wait). */
export function outcomeText(p: Prediction): { text: string; tone: 'good' | 'bad' | 'mute' | 'wait' } {
  const o = p.outcome;
  if (p.kind === 'none') return { text: '', tone: 'mute' };
  if (!o) return { text: p.due ? `${String(p.due).slice(5, 10).replace('-', '.')} 에 봄` : '아직', tone: 'wait' };
  if (p.kind === 'signal') return { text: o.signal_observed === 'yes' ? '신호를 봤다' : o.signal_observed === 'partly' ? '일부만 봤다' : '보지 못했다', tone: o.signal_observed === 'yes' ? 'good' : o.signal_observed === 'partly' ? 'mute' : 'bad' };
  const val = `${o.baseline != null ? `${fmtVal(o.baseline)} → ` : ''}${fmtVal(o.actual, p.unit)}`;
  if (o.in_range == null) return { text: `${val} · 범위 판정 없음${o.def_changed ? '(계산법이 바뀜)' : ''}`, tone: 'mute' };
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
export const dayLabel = (s: string | null | undefined): string => (s ? String(s).slice(5, 10).replace('-', '.') : '');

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
    return { text: [line, ok === false ? '선을 넘음' : ok ? '선 안' : ''].filter(Boolean).join(' · '), tone: ok === false ? 'bad' : '' };
  }
  if (trend(m) === -1 && m.latest && m.baseline != null) {
    return { text: [`기준선 ${fmtVal(m.baseline, m.unit)} 보다 ${m.latest.value < m.baseline ? '낮음' : '높음'}`, m.target != null ? `목표 ${fmtVal(m.target, m.unit)}` : ''].filter(Boolean).join(' · '), tone: 'warn' };
  }
  const att = attainment(m);
  const span = m.baseline != null && m.target != null ? `${fmtVal(m.baseline)} → 목표 ${fmtVal(m.target, m.unit)}` : m.target != null ? `목표 ${fmtVal(m.target, m.unit)}` : m.baseline != null ? `기준선 ${fmtVal(m.baseline, m.unit)}` : '';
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
  return { text: `${fmtVal(p.outcome.actual, p.unit)} · ${p.outcome.in_range == null ? '판정 없음' : p.outcome.in_range ? '예상 안' : '예상 밖'}`, tone: full.tone };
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
