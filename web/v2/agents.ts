// v2/agents.ts — 「에이전트」 앱(#5827). 사업 목표를 맡은 에이전트를 한자리에서 본다: 무엇을 향해 일하나 · 무엇을 정했고 무엇이 나왔나 · 어떻게 나아지나.
//  재료는 에이전트 기록의 읽기(GET /api/ui/record/…) 한 번씩이다. 이 화면에서 고치는 것은 사람의 판정뿐이다 —
//  변경안의 승인 · 반려, 결과가 나온 결정의 과정 평가, 질문의 답, 검토의 확정, 계산법의 확인.
//  (목적 · 결정 · 믿음을 적는 것은 에이전트와 세션의 일이다. 이 화면은 그것을 읽고 판정하는 자리다.)
//
//  화면(주소가 정본)
//   · `#/agents`                 목록 — 에이전트마다 판 하나: 맡은 목적 · 대표 지표(기준선 → 지금 → 목표) · 사람을 기다리는 것
//   · `#/agents/<key>`           한 에이전트 — «지금» 띠 + 다섯 탭(`?tab=`): 개요 · 목표 · 행동 · 성과 · 성장
//                                `?d=<결정>` · `?b=<믿음>` 은 오른쪽 서랍으로 연다
//   · `#/agents/inbox`           판정함 — 내가 판정할 변경안 · 사후 검증 · 내게 온 질문 · 확정할 검토 · 확인할 계산법
//  디자인은 3판 «잉크와 민트»(39-ds3.css)다 — 회색 종이 위 흰 판, 주 행동만 잉크, 민트는 살아 있는 것, 색은 상태 점과 아이콘 타일에만. 화면의 말은 적게.
//  셈과 말(달성률 · 추이선 · 예상과 결과 한 줄 · 무엇이 내 차례인가)은 lib/agents-model.ts 에 두어 화면 없이 잰다(scripts/agents-app.test.mjs).
import { api, el, featureOn, personDisplayName, personFace, replaceKids, sv, toast } from '../core.js';
import { icon } from './icons.js';
import {
  AREA_LABEL, CLOSED_LABEL, CLOSE_AS_LABEL, CONFIDENCE_CHOICES, DECISION_STATUS, DUE_LABEL, PROCESS_LABEL, STAGE_LABEL, STANCE_LABEL, TIER_LABEL, WEIGHT_LABEL,
  actorLabel, attainment, beliefRows, changeDays, changeTitle, dayLabel as day, decisionOpen, decisionTone, defChangeAt, fmtVal, guardrailOk, guardsOf, leadPrediction, measureCaption, mineFor,
  outcomeText, predictionText, primaryOf, rowOutcome, sparkPath, sparkY, stageTone, turnLabel,
  type Measure, type Prediction,
} from '../lib/agents-model.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
type J = any;   // 읽기 응답 — 꼴은 서버(v6/record/tools-read)가 정한다

const TABS: ReadonlyArray<{ key: string; label: string }> = [
  { key: 'overview', label: '개요' }, { key: 'goal', label: '목표' }, { key: 'work', label: '행동' }, { key: 'result', label: '성과' }, { key: 'growth', label: '성장' },
];
const who = (id: string | null | undefined): string => actorLabel(id, (x) => personDisplayName(x) || x);
const go = (hash: string): void => { location.hash = hash; };
const dot = (tone: string): HTMLElement => el('i', { class: `ag-dot ${tone}` });
const chip = (text: string, tone = ''): HTMLElement => el('span', { class: `ag-chip ${tone}` }, text);
const empty = (text: string): HTMLElement => el('p', { class: 'ag-empty' }, text);
const head = (name: string, ic: string, tone: string, right?: unknown): HTMLElement =>
  el('header', { class: 'ag-th' }, el('span', { class: `ag-tic ${tone}` }, icon(ic)), el('h3', {}, name), right ? el('span', { class: 'ag-th-r' }, right) : null);
const tile = (cls: string, ...kids: unknown[]): HTMLElement => el('section', { class: `ag-tile ${cls}` }, ...kids);
const initial = (name: string): string => (name || '?').trim().slice(0, 1);
const area = (key: string): string => AREA_LABEL[key] ?? key;
const errText = (e: unknown): string => String((e as { message?: string } | null)?.message || e || '하지 못했어요');

// ── 추이선 ──────────────────────────────────────────────────────────────────────────────────────
function spark(m: Measure, w: number, h: number, big = false): SVGElement {
  const extra = [m.baseline, m.target, m.low, m.high], pad = big ? 10 : 4;
  const s = sparkPath(m.points, w, h, extra, pad);
  const svg = sv('svg', { viewBox: `0 0 ${w} ${h}`, class: `ag-spark${big ? ' big' : ''}`, 'aria-hidden': 'true', preserveAspectRatio: 'none' });
  if (!m.points.length) return svg;
  const line = (v: number | null, cls: string): void => { if (v != null) { const y = sparkY(m.points, h, v, extra, pad); svg.append(sv('line', { x1: 0, x2: w, y1: y, y2: y, class: cls })); } };
  line(m.target, 'goal'); line(m.high, 'limit'); line(m.low, 'limit');
  if (big) line(m.baseline, 'base');
  const cut = defChangeAt(m.points);
  if (cut != null && big) svg.append(sv('line', { x1: s.xs[cut], x2: s.xs[cut], y1: 4, y2: h - 4, class: 'cut' }));
  if (s.d) svg.append(sv('path', { d: s.d, class: 'line' }));
  if (big) s.xs.forEach((x, i) => svg.append(sv('circle', { cx: x, cy: s.ys[i], r: 3, class: 'pt' })));
  if (s.last) svg.append(sv('circle', { cx: s.last.x, cy: s.last.y, r: big ? 4.5 : 3, class: 'last' }));
  return svg;
}
const ring = (pct: number | null): SVGElement => {
  const c = 2 * Math.PI * 15;
  return sv('svg', { viewBox: '0 0 36 36', class: 'pjh-ring ag-ring', 'aria-hidden': 'true' },
    sv('circle', { cx: 18, cy: 18, r: 15, fill: 'none', 'stroke-width': 4 }),
    sv('circle', { cx: 18, cy: 18, r: 15, fill: 'none', 'stroke-width': 4, 'stroke-linecap': 'round', 'stroke-dasharray': `${c * (pct ?? 0)} ${c}`, transform: 'rotate(-90 18 18)' }));
};
const stageChip = (stage: string): HTMLElement => el('span', { class: 'ag-stage' }, dot(stageTone(stage)), STAGE_LABEL[stage] ?? stage);

// ── 목록 ────────────────────────────────────────────────────────────────────────────────────────
async function renderList(host: HTMLElement): Promise<void> {
  const [list, inbox] = await Promise.all([api('/api/ui/record/agents'), api('/api/ui/record/inbox').catch(() => ({ to_judge: [], others: [] }))]);
  const agents: J[] = list?.agents ?? [];
  const mine = (inbox?.to_judge?.length ?? 0) + (inbox?.others?.length ?? 0);
  const top = el('header', { class: 'ag-top' },
    el('div', {}, el('h1', {}, '에이전트'), el('p', {}, '사업 목표를 맡아 결정하고, 결과로 배우는 팀원')),
    el('a', { class: `ag-btn${mine ? ' primary' : ''}`, href: '#/agents/inbox' }, icon('check'), '판정함', mine ? el('b', {}, String(mine)) : null));
  const cards = agents.map((a) => {
    const p = primaryOf(a.goals), g = (a.goals ?? [])[0];
    const guards = guardsOf(a.goals).map((m) => ({ m, ok: guardrailOk(m) })).filter((x) => x.ok !== null);
    const broken = guards.filter((x) => x.ok === false);
    return el('a', { class: 'ag-card', href: `#/agents/${encodeURIComponent(a.key)}` },
      el('div', { class: 'ag-card-h' },
        el('span', { class: 'ag-ava' }, initial(a.name)),
        el('div', { class: 'ag-card-n' }, el('strong', {}, a.name), stageChip(a.stage)),
        a.sponsor ? personFace(a.sponsor, 'ag-face', personDisplayName(a.sponsor)) : null),
      el('p', { class: 'ag-card-g' }, g ? g.statement : (a.charter_md ?? '')),
      p ? el('div', { class: 'ag-card-m' },
        el('div', { class: 'ag-card-v' }, el('b', {}, fmtVal(p.latest?.value, p.unit)), el('span', {}, p.label)),
        spark(p, 120, 36),
        el('div', { class: 'ag-card-t' }, p.baseline != null && p.target != null ? `${fmtVal(p.baseline)} → 목표 ${fmtVal(p.target, p.unit)}` : measureCaption(p).text))
        : el('div', { class: 'ag-card-m none' }, '아직 지표가 없어요'),
      el('div', { class: 'ag-card-f' },
        a.waiting_on_humans ? el('span', { class: 'wait' }, dot('watch'), `사람을 기다리는 것 ${a.waiting_on_humans}`) : el('span', {}, dot('off'), '기다리는 것 없음'),
        broken.length ? el('span', { class: 'bad' }, dot('bad'), `${broken[0].m.label} 선을 넘음`) : guards.length ? el('span', {}, dot('live'), '선 안') : null,
        a.last_decision ? el('span', { class: 'last' }, a.last_decision.title) : null));
  });
  replaceKids(host, top, agents.length ? el('div', { class: 'ag-cards' }, cards)
    : el('div', { class: 'ag-blank' }, el('span', { class: 'ag-ava big' }, icon('agent')), el('h2', {}, '아직 에이전트가 없어요'),
      el('p', {}, '세션에서 «이 목표를 맡을 에이전트를 만들자» 고 말하면 에이전트가 정의되고, 여기에서 목적 · 결정 · 성장을 볼 수 있어요.')));
}

// ── 한 에이전트 ─────────────────────────────────────────────────────────────────────────────────
function nowBand(o: J, mine: J[], tabTo: (t: string) => void): HTMLElement {
  const p = primaryOf(o.goals);
  const att = p ? attainment(p) : null;
  const open = (o.decisions ?? []).filter((d: J) => decisionOpen(d.status));
  const nextDue = open.map((d: J) => d.result_due).filter(Boolean).sort()[0];
  const last = (o.changes ?? [])[(o.changes ?? []).length - 1];
  const bars = changeDays(o.changes ?? [], String(o.as_of ?? '').slice(0, 10) || new Date().toISOString().slice(0, 10));
  const max = Math.max(1, ...bars);
  //  raw = 값 칸을 감싸지 않고 그대로 둔다(내 차례의 줄 목록 — 칸 너비 안에서 말줄임이 되려면 띠의 직계여야 한다).
  const cell = (cls: string, k: unknown, v: unknown, s: unknown, to: string, raw = false): HTMLElement =>
    el('div', { class: `h3-nc go ${cls}`, tabindex: '0', role: 'link', onclick: () => tabTo(to), onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter' && e.target === e.currentTarget) tabTo(to); } },
      el('div', { class: 'h3-nc-k' }, k), raw ? v : el('div', { class: 'h3-nc-v' }, v), el('div', { class: 'h3-nc-s' }, s));
  return el('section', { class: 'h3-now ag-now' },
    cell('m', p ? p.label : '대표 지표',
      p ? [ring(att), el('span', { class: 'h3-num' }, fmtVal(p.latest?.value), el('small', {}, p.unit ?? ''))] : el('span', { class: 'h3-num' }, '–'),
      el('span', {}, p ? measureCaption(p).text || '아직 잰 값이 없어요' : '목적에 지표가 붙으면 여기 보여요'), 'result'),
    cell(`turn${mine.length ? ' has' : ''}`, '내 차례',
      mine.length ? el('div', { class: 'h3-turn-l' }, mine.slice(0, 2).map((x) => el('button', { class: 'h3-turn-i session', type: 'button', onclick: (e: Event) => { e.stopPropagation(); go('#/agents/inbox'); } }, el('i', {}), el('span', {}, turnLabel(x)), el('em', {}, '열기'))))
        : el('div', { class: 'h3-nc-v' }, el('span', { class: 'h3-num' }, '0')),
      el('span', {}, mine.length ? `${mine.length}건이 나를 기다려요` : '기다리는 것이 없어요'), 'overview', true),
    cell('d', '진행 중인 결정', el('span', { class: 'h3-num' }, String(open.length), el('small', {}, '건')),
      el('span', {}, nextDue ? `다음 결과 ${day(nextDue)}` : (o.decisions ?? []).length ? '결과를 기다리는 결정이 없어요' : '아직 결정이 없어요'), 'work'),
    cell('c', '달라진 것 · 4주',
      sv('svg', { viewBox: `0 0 ${bars.length * 5} 34`, class: 'h3-bars', 'aria-hidden': 'true' }, bars.map((n, i) => sv('rect', { x: i * 5, y: 34 - Math.max(3, (n / max) * 34), width: 3, height: Math.max(3, (n / max) * 34), rx: 1.5, class: n ? `on${i === bars.length - 1 ? ' today' : ''}` : '' }))),
      el('span', {}, last ? `${day(last.at)} ${last.note}` : '아직 달라진 것이 없어요'), 'growth'));
}

function decisionRow(d: J, openD: (id: number) => void): HTMLElement {
  const first = leadPrediction(d), oc = rowOutcome(d);
  return el('button', { class: 'ag-row', type: 'button', onclick: () => openD(d.id) },
    dot(decisionTone(d)),
    el('span', { class: 'ag-row-t' }, el('strong', {}, d.title), el('small', {}, `${DECISION_STATUS[d.status] ?? d.status}${d.overridden ? ' · 사람이 다르게 정함' : ''}${d.exploratory ? ' · 시험' : ''}`)),
    first ? el('span', { class: 'ag-row-p' }, el('small', {}, '예상'), predictionText(first)) : el('span', { class: 'ag-row-p' }),
    oc && oc.text ? el('span', { class: `ag-row-o ${oc.tone}` }, el('small', {}, '결과'), oc.text) : el('span', { class: 'ag-row-o' }),
    el('span', { class: 'ag-row-d' }, day(d.decided ?? d.created)));
}

function measureBlock(m: Measure, big: boolean): HTMLElement {
  const cap = measureCaption(m), cut = defChangeAt(m.points);
  const legend = (cls: string, text: string): HTMLElement => el('span', {}, el('i', { class: cls }), text);
  return el('div', { class: `ag-meas${big ? ' big' : ''}` },
    el('div', { class: 'ag-meas-h' }, el('strong', {}, m.label), chip(m.role === 'primary' ? '대표' : m.role === 'guardrail' ? '넘으면 안 되는 선' : '참고', m.role === 'guardrail' ? 'amber' : '')),
    el('div', { class: 'ag-meas-v' }, el('b', {}, fmtVal(m.latest?.value, m.unit)), el('span', { class: cap.tone }, cap.text)),
    spark(m, big ? 560 : 260, big ? 150 : 56, big),
    big ? el('div', { class: 'ag-legend' }, m.target != null ? legend('goal', `목표 ${fmtVal(m.target, m.unit)}`) : null, m.baseline != null ? legend('base', `기준선 ${fmtVal(m.baseline, m.unit)}`) : null,
      m.high != null || m.low != null ? legend('limit', `넘으면 안 되는 선 ${fmtVal(m.high ?? m.low, m.unit)}`) : null, cut != null ? legend('cut', '계산법이 바뀐 날') : null) : null,
    big || cut != null ? el('p', { class: 'ag-meas-n' }, cut != null ? `${day(m.def_since)} 에 계산법이 바뀌었어요${m.def_note ? ` — ${m.def_note}` : ''}. 앞뒤 값은 바로 견주지 않아요.` : (m.proxy_rationale_md ?? '')) : null);
}

function tabOverview(o: J, mine: J[], openD: (id: number) => void): HTMLElement {
  const recent = (o.decisions ?? []).slice(-4).reverse();
  //  사람을 기다리는 것 — 판정을 기다리는 변경안(누구의 판정인지와 함께) · 내게 온 그 밖의 일 · 사람에게 물은 질문. 내 것은 판정함으로 간다.
  const myChanges = new Set(mine.filter((x) => x.kind_label).map((x) => x.id));
  const waiting = [
    ...(o.waiting ?? []).map((x: J) => {
      const me = myChanges.has(x.id);
      const body = [dot('watch'), el('span', {}, el('strong', {}, changeTitle(x)), el('small', {}, `${x.kind_label} · ${me ? '내 판정을 기다려요' : `${who(x.judge)}의 판정을 기다려요`}`))];
      return me ? el('button', { class: 'ag-li', type: 'button', onclick: () => go('#/agents/inbox') }, body) : el('div', { class: 'ag-li' }, body);
    }),
    ...mine.filter((x) => !x.kind_label).map((x) => el('button', { class: 'ag-li', type: 'button', onclick: () => go('#/agents/inbox') },
      dot('watch'), el('span', {}, el('strong', {}, x.title ?? x.text), el('small', {}, `${DUE_LABEL[x.kind] ?? ''} · 내 차례예요`)))),
    ...(o.questions ?? []).map((q: J) => el('div', { class: 'ag-li' }, dot(q.status === 'asked' ? 'watch' : 'off'),
      el('span', {}, el('strong', {}, q.question), el('small', {}, q.ask_whom ? `질문 · ${who(q.ask_whom)}에게 물었어요` : '질문 · 아직 묻지 않았어요')))),
  ];
  return el('div', { class: 'ag-grid' },
    tile('w1 h2', head('사람을 기다리는 것', 'person', 'amber', waiting.length ? `${waiting.length}건` : null),
      waiting.length ? el('div', { class: 'ag-list' }, waiting) : empty('판정을 기다리는 것도, 답을 기다리는 질문도 없어요.')),
    tile('w2 h2', head('최근 결정', 'bolt', 'blue'),
      recent.length ? el('div', { class: 'ag-rows' }, recent.map((d: J) => decisionRow(d, openD))) : empty('아직 결정이 없어요. 에이전트가 결정을 적으면 예상과 결과가 여기 이어져요.')),
    tile('w2 h1', head('에이전트에게 밀린 일', 'clock', ''),
      (o.due ?? []).length ? el('div', { class: 'ag-list' }, o.due.map((x: J) => el('div', { class: 'ag-li' }, dot('watch'), el('span', {}, el('strong', {}, x.text), x.since ? el('small', {}, `${day(x.since)} 부터`) : null))))
        : empty('적어야 하는데 안 적은 것이 없어요.')),
    tile('w1 h1', head('넘으면 안 되는 선', 'lock', 'red'),
      (o.boundaries ?? []).length ? el('div', { class: 'ag-list' }, o.boundaries.map((x: J) => el('div', { class: 'ag-li' }, dot('bad'), el('span', {}, el('strong', {}, x.statement)))))
        : empty('정해 둔 선이 없어요.')));
}

function tabGoal(o: J): HTMLElement {
  const goals: J[] = o.goals ?? [];
  if (!goals.length) return el('div', { class: 'ag-grid' }, tile('w3', empty('아직 맡은 목적이 없어요. 목적은 사람이 제안하고, 에이전트는 «이 목적이 맞는가» 에 이의를 낼 수 있어요.')));
  return el('div', { class: 'ag-grid' }, goals.flatMap((g: J) => [
    tile('w3 goal', el('div', { class: 'ag-goal' }, el('small', {}, `목적 · ${day(g.period?.[0])} ~ ${day(g.period?.[1])}`), el('h2', {}, g.statement), g.criteria_md ? el('p', {}, el('b', {}, '잘했다고 볼 기준 '), g.criteria_md) : null)),
    ...(g.measures ?? []).map((m: Measure) => tile('w1 h1', measureBlock(m, false))),
    (o.boundaries ?? []).length ? tile('w1 h1', head('넘으면 안 되는 선', 'lock', 'red'), el('div', { class: 'ag-list' }, o.boundaries.map((b: J) => el('div', { class: 'ag-li' }, dot('bad'), el('span', {}, el('strong', {}, b.statement), b.risk_md ? el('small', {}, b.risk_md) : null))))) : null,
    (g.objections ?? []).length ? tile('w3', head('이 목적에 대한 이의', 'quote', 'violet'), el('div', { class: 'ag-list' }, g.objections.map((x: J) => el('div', { class: 'ag-li' }, dot(x.status === 'applied' ? 'live' : x.status === 'rejected' ? 'off' : 'watch'),
      el('span', {}, el('strong', {}, x.reason), el('small', {}, `${who(x.proposed_by)} · ${day(x.created_at)} · ${x.status === 'applied' ? `받아들임${x.decision_note ? ` — ${x.decision_note}` : ''}` : x.status === 'rejected' ? `받아들이지 않음 — ${x.decision_note ?? ''}` : '판정 대기'}`)))))) : null,
  ]));
}

function tabWork(o: J, openD: (id: number) => void): HTMLElement {
  const ds: J[] = (o.decisions ?? []).slice().reverse();
  const rights: J[] = (o.rights ?? []).filter((r: J) => r.open);
  return el('div', { class: 'ag-grid' },
    tile('w2 h3', head('결정', 'bolt', 'blue', `${ds.length}건`), ds.length ? el('div', { class: 'ag-rows' }, ds.map((d) => decisionRow(d, openD))) : empty('아직 결정이 없어요.')),
    tile('w1 h3', head('무엇을 혼자 정하나', 'sliders', ''),
      rights.length ? el('div', { class: 'ag-list' }, rights.map((r) => el('div', { class: 'ag-li' }, dot(r.tier === 'sole' || r.tier === 'post_review' ? 'live' : r.tier === 'forbidden' ? 'bad' : 'watch'),
        el('span', {}, el('strong', {}, area(r.area)), el('small', {}, `${TIER_LABEL[r.tier] ?? r.tier}${r.ratifier ? ` · ${who(r.ratifier)} 승인` : ''}${r.monitor ? ` · ${who(r.monitor)} 확인` : ''}`)))))
        : empty('정해진 결정권이 없어요. 표에 없는 유형은 사전 승인으로 처리돼요.')));
}

function tabResult(o: J): HTMLElement {
  const ms: Measure[] = (o.goals ?? []).flatMap((g: J) => g.measures ?? []);
  if (!ms.length) return el('div', { class: 'ag-grid' }, tile('w3', empty('지표가 붙으면 목표에 얼마나 다가갔는지 여기 보여요.')));
  return el('div', { class: 'ag-grid' }, ms.map((m, i) => tile(i === 0 ? 'w2 h3' : 'w1 h3', measureBlock(m, i === 0))));
}

function tabGrowth(o: J, openB: (id: number) => void): HTMLElement {
  const s = o.summary ?? {};
  const num = (v: unknown, k: string, sub?: string): HTMLElement => el('div', { class: 'ag-stat' }, el('b', {}, String(v ?? 0)), el('span', {}, k), sub ? el('small', {}, sub) : null);
  const changes: J[] = (o.changes ?? []).slice().reverse();
  return el('div', { class: 'ag-grid' },
    tile('w3 stats',
      num(s.rights_widened, '넓어진 결정권', s.rights_narrowed ? `좁아진 것 ${s.rights_narrowed}` : undefined),
      num(s.beliefs_refuted_by_own_test, '스스로 시험해 고친 믿음'),
      num(s.overrides_absorbed, '사람이 뒤집은 이유를 배움', `뒤집힌 결정 ${s.overridden_by_human ?? 0}`),
      num(s.principles_active, '일하는 원칙'),
      num(s.exploratory, '시험하려고 내린 결정', `전체 ${s.decisions ?? 0}`)),
    tile('w2 h3', head('달라진 것', 'timeline', 'mint'),
      changes.length ? el('div', { class: 'ag-tl' }, changes.map((c) => el('div', { class: 'ag-tl-i' }, el('time', {}, day(c.at)), el('span', {}, el('strong', {}, c.note), el('small', {}, `${who(c.proposed_by)} 제안 · ${who(c.reviewed_by)} 판정`)))))
        : empty('아직 달라진 것이 없어요.')),
    tile('w1 h3', head('믿음', 'layers', 'violet'),
      (o.beliefs ?? []).length ? el('div', { class: 'ag-list' }, o.beliefs.map((b: J) => el('button', { class: 'ag-li', type: 'button', onclick: () => openB(b.id) },
        dot((b.history ?? []).some((h: J) => h.closed_as === 'refuted') ? 'watch' : 'live'),
        el('span', {}, el('strong', {}, b.current ? (b.current.state === 'unknown' ? '모름' : b.current.claim) : b.question),
          el('small', {}, `${b.question}${(b.history ?? []).length ? ` · ${b.history.length}번 고침` : ''}`)))))
        : empty('이 에이전트가 쓰거나 고친 믿음이 없어요.')),
    (o.principles ?? []).length ? tile('w3', head('일하는 원칙', 'note', ''), el('div', { class: 'ag-list cols' }, o.principles.map((p: J) => el('div', { class: 'ag-li' }, dot(p.status === 'active' ? 'live' : 'off'),
      el('span', {}, el('strong', {}, p.statement), el('small', {}, `${p.company ? '전사 원칙 · ' : ''}${(p.cases ?? []).length ? `결정 ${p.cases.length}건에서 나옴` : p.rationale_md ?? ''}`)))))) : null);
}

// ── 서랍(결정 · 믿음) ───────────────────────────────────────────────────────────────────────────
function drawer(title: string, sub: string, onClose: () => void, ...body: unknown[]): HTMLElement {
  const panel = el('aside', { class: 'ag-drawer', role: 'dialog', 'aria-modal': 'true', 'aria-label': title, tabindex: '-1', onkeydown: (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } } },
    el('header', {}, el('div', {}, el('small', {}, sub), el('h2', {}, title)), el('button', { class: 'ag-x', type: 'button', 'aria-label': '닫기', onclick: onClose }, icon('x'))),
    el('div', { class: 'ag-drawer-b' }, ...body));
  const back = el('div', { class: 'ag-drawer-back', onclick: (e: Event) => { if (e.target === back) onClose(); } }, panel);
  return back;
}
const sec = (name: string, ...kids: unknown[]): HTMLElement | null => (kids.flat(Infinity).some((k) => k != null) ? el('section', { class: 'ag-sec' }, el('h4', {}, name), ...kids) : null);
const para = (text: string | null | undefined): HTMLElement | null => (text ? el('p', {}, text) : null);

/** 예상과 결과의 줄들 — 결정 서랍과 판정함의 사후 검증이 같이 쓴다. */
function predictionList(preds: Prediction[]): HTMLElement | null {
  if (!preds.length) return null;
  return el('div', { class: 'ag-list' }, preds.map((p) => {
    const oc = outcomeText(p);
    return el('div', { class: 'ag-li' }, dot(oc.tone === 'good' ? 'live' : oc.tone === 'bad' ? 'bad' : oc.tone === 'wait' ? 'watch' : 'off'),
      el('span', {}, el('strong', {}, predictionText(p)), oc.text ? el('small', { class: oc.tone }, oc.text) : null,
        p.outcome?.confounders_md ? el('small', {}, `섞인 요인 — ${p.outcome.confounders_md}`) : null, p.outcome?.interpretation_md ? el('small', {}, p.outcome.interpretation_md) : null,
        !p.outcome && p.falsify_md ? el('small', {}, p.falsify_md) : null));
  }));
}

function decisionDrawer(d: J, onClose: () => void): HTMLElement {
  return drawer(d.title, `${area(d.area)} · ${WEIGHT_LABEL[d.weight] ?? d.weight} · ${DECISION_STATUS[d.status] ?? d.status}${d.tier ? ` · ${TIER_LABEL[d.tier] ?? d.tier}` : ''}`, onClose,
    d.overridden ? el('div', { class: 'ag-note bad' }, el('strong', {}, `${who(d.approver)} — ${d.status === 'rejected' ? '받아들이지 않음' : '다르게 정함'}`), para(d.override_reason_md)) : null,
    sec('상황', para(d.situation_md)),
    sec('고른 것', para(d.chosen_md), para(d.rationale_md)),
    sec('검토한 선택지', (d.options ?? []).length ? el('div', { class: 'ag-list' }, d.options.map((x: J) => el('div', { class: 'ag-li' }, dot(x.chosen ? 'live' : 'off'), el('span', {}, el('strong', {}, x.label), x.rejected_reason_md ? el('small', {}, `버린 이유 — ${x.rejected_reason_md}`) : null)))) : null),
    sec('예상과 결과', predictionList(d.predictions ?? [])),
    sec('근거로 삼은 믿음', (d.beliefs ?? []).length ? el('div', { class: 'ag-list' }, beliefRows(d.beliefs as J[]).map((b: J) => el('div', { class: 'ag-li' }, dot(b.closed_as === 'refuted' ? 'bad' : 'live'),
      el('span', {}, el('strong', {}, b.claim), el('small', {}, b.roles.join(' · ')), b.closed_as ? el('small', {}, `그 뒤 ${CLOSED_LABEL[b.closed_as] ?? b.closed_as} — 지금은 «${b.now_claim ?? ''}»`) : null)))) : null),
    sec('이 결과가 바꾼 것', (d.effects ?? []).length ? el('div', { class: 'ag-list' }, d.effects.map((e: J) => el('div', { class: 'ag-li' }, dot(e.stance === 'refute' ? 'bad' : e.stance === 'support' ? 'live' : 'off'),
      el('span', {}, el('strong', {}, e.body), el('small', {}, `«${e.question}» 에 ${STANCE_LABEL[e.stance] ?? e.stance} 근거${e.counted ? '' : '(세지 않음 — 행동 때문인지 가를 수 없어서)'}`))))) : null),
    sec('돌아보기', para(d.review_md), (d.assessments ?? []).map((a: J) => el('p', {}, el('b', {}, `${who(a.assessor)} · ${a.dimension === 'process' ? PROCESS_LABEL[a.rating] ?? a.rating : a.rating ?? fmtVal(a.judged_score)} `), a.rationale_md))),
    sec('되돌리는 법', para(d.revert_md)));
}

function beliefDrawer(b: J, onClose: () => void): HTMLElement {
  const cur = b.current;
  return drawer(b.question, `믿음 · ${b.visibility === 'members' ? '일부 구성원만' : '회사 공용'}`, onClose,
    cur ? el('div', { class: 'ag-note' }, el('strong', {}, cur.state === 'unknown' ? '모름' : cur.claim), el('p', {}, `확신 ${fmtVal(cur.confidence)} · 지지 ${cur.support_n} · 반박 ${cur.refute_n} · ${day(cur.since)} 부터`)) : el('div', { class: 'ag-note' }, '아직 받아들인 답이 없어요'),
    sec('앞서 믿던 것', (b.history ?? []).length ? el('div', { class: 'ag-list' }, b.history.map((h: J) => el('div', { class: 'ag-li' }, dot(h.closed_as === 'refuted' ? 'bad' : 'off'),
      el('span', {}, el('strong', {}, h.claim), el('small', {}, `${day(h.since)} ~ ${day(h.until)} · ${CLOSED_LABEL[h.closed_as] ?? h.closed_as}${h.close_note ? ` — ${h.close_note}` : ''}`))))) : null),
    sec('근거', (b.evidence ?? []).length ? el('div', { class: 'ag-list' }, b.evidence.map((e: J) => el('div', { class: 'ag-li' }, dot(e.stance === 'support' ? 'live' : e.stance === 'refute' ? 'bad' : 'off'),
      el('span', {}, el('strong', {}, e.body), el('small', {}, `${STANCE_LABEL[e.stance] ?? e.stance}${e.source_title ? ` · ${e.source_title}` : ''}${e.stance !== 'context' && !e.counted ? ' · 세지 않음' : ''}`))))) : null,
      b.evidence_hidden ? el('p', { class: 'ag-mute' }, `볼 수 없는 자료에서 나온 근거 ${b.evidence_hidden}줄은 싣지 않았어요.`) : null),
    sec('이 믿음에 기댄 결정', (b.used_by ?? []).length ? el('div', { class: 'ag-list' }, b.used_by.map((u: J) => el('div', { class: 'ag-li' }, dot('off'), el('span', {}, el('strong', {}, u.title), el('small', {}, DECISION_STATUS[u.status] ?? u.status))))) : null),
    b.open_question ? sec('열린 질문', para(b.open_question.question)) : null);
}

async function renderAgent(host: HTMLElement, key: string, params: URLSearchParams): Promise<void> {
  const [o, inbox] = await Promise.all([api(`/api/ui/record/agents/${encodeURIComponent(key)}`), api('/api/ui/record/inbox').catch(() => ({ to_judge: [], others: [] }))]);
  const a = o.agent;
  const mine: J[] = mineFor(inbox, a.key);
  const tab = TABS.some((t) => t.key === params.get('tab')) ? String(params.get('tab')) : 'overview';
  const base = `#/agents/${encodeURIComponent(key)}`;
  const tabTo = (t: string): void => go(`${base}${t === 'overview' ? '' : `?tab=${t}`}`);
  const openD = (id: number): void => go(`${base}?tab=${tab}&d=${id}`);
  const openB = (id: number): void => go(`${base}?tab=${tab}&b=${id}`);
  const close = (): void => tabTo(tab);
  const body = tab === 'goal' ? tabGoal(o) : tab === 'work' ? tabWork(o, openD) : tab === 'result' ? tabResult(o) : tab === 'growth' ? tabGrowth(o, openB) : tabOverview(o, mine, openD);
  const d = params.get('d') ? (o.decisions ?? []).find((x: J) => String(x.id) === params.get('d')) : null;
  const b = params.get('b') ? (o.beliefs ?? []).find((x: J) => String(x.id) === params.get('b')) : null;
  replaceKids(host,
    el('header', { class: 'ag-top one' },
      el('a', { class: 'ag-back', href: '#/agents', 'aria-label': '에이전트 목록' }, icon('chevL')),
      el('span', { class: 'ag-ava' }, initial(a.name)),
      el('div', {}, el('h1', {}, a.name, stageChip(a.stage)), el('p', {}, a.charter_md ?? '')),
      a.sponsor ? el('span', { class: 'ag-sponsor' }, personFace(a.sponsor, 'ag-face', personDisplayName(a.sponsor)), el('small', {}, `${who(a.sponsor)} 책임`)) : null),
    nowBand(o, mine, tabTo),
    el('nav', { class: 'ag-tabs', role: 'tablist' }, TABS.map((t) => el('button', { class: t.key === tab ? 'on' : '', type: 'button', role: 'tab', 'aria-selected': String(t.key === tab), onclick: () => tabTo(t.key) }, t.label))),
    body,
    d ? decisionDrawer(d, close) : b ? beliefDrawer(b, close) : null);
}

// ── 판정함 ──────────────────────────────────────────────────────────────────────────────────────
/** 판정 하나를 보낸다 — 보내는 동안 그 단추를 잠가 두 번 보내지 않고, 되면 판정함을 다시 그린다. 서버가 돌려준 까닭은 그대로 보인다. */
async function send(btn: HTMLButtonElement, path: string, body: Record<string, unknown>, done: string, redraw: () => void): Promise<void> {
  if (btn.disabled) return;
  btn.disabled = true;
  try {
    await api(path, { method: 'POST', body: JSON.stringify(body) });
    toast(done);
    redraw();
  } catch (e) { btn.disabled = false; toast(errText(e), true); }
}
const cardHead = (kind: string, from: string, since: string | null | undefined): HTMLElement =>
  el('div', { class: 'ag-judge-h' }, chip(kind), el('span', {}, [from, day(since)].filter(Boolean).join(' · ')));
const field = (placeholder: string, rows = 2): HTMLTextAreaElement => el('textarea', { class: 'ag-why', rows: String(rows), placeholder, 'aria-label': placeholder });
/** 하나만 고르는 단추 묶음. 고른 값은 돌려준 get() 으로 읽는다. */
function choice<T>(options: ReadonlyArray<{ value: T; label: string }>, initialIndex: number, label: string): { node: HTMLElement; get: () => T | null } {
  let at = initialIndex;
  const node = el('div', { class: 'ag-seg', role: 'radiogroup', 'aria-label': label }, options.map((o, i) => el('button', { type: 'button', role: 'radio', 'aria-checked': String(i === at), class: i === at ? 'on' : '',
    onclick: () => { at = i; [...node.children].forEach((b, j) => { b.classList.toggle('on', j === at); b.setAttribute('aria-checked', String(j === at)); }); } }, o.label)));
  return { node, get: () => (at >= 0 ? options[at].value : null) };
}

/** 변경안 — 승인 · 반려. 반려에는 이유가 있어야 한다(그 이유가 에이전트의 다음 판단 재료가 된다). */
function judgeCard(x: J, redraw: () => void): HTMLElement {
  const dt = x.detail ?? {}, title = changeTitle(x);
  const why = field('반려하는 이유 — 다음 판단의 재료가 돼요');
  why.hidden = true;
  const approve = el('button', { class: 'ag-btn primary', type: 'button' }, '승인') as HTMLButtonElement;
  const reject = el('button', { class: 'ag-btn', type: 'button' }, '반려') as HTMLButtonElement;
  approve.addEventListener('click', () => void send(approve, `/api/ui/record/changes/${x.id}/judge`, { action: 'approve' }, '승인했어요', redraw));
  reject.addEventListener('click', () => {
    if (why.hidden) { why.hidden = false; why.focus(); reject.textContent = '이 이유로 반려'; return; }
    const note = String(why.value || '').trim();
    if (!note) { toast('반려하는 이유를 적어 주세요', true); why.focus(); return; }
    void send(reject, `/api/ui/record/changes/${x.id}/judge`, { action: 'reject', note }, '반려했어요', redraw);
  });
  const more: unknown[] = [];
  if (dt.decision) {
    const d = dt.decision;
    more.push(para(d.chosen_md), (d.predictions ?? []).filter((p: Prediction) => p.kind !== 'none').map((p: Prediction) => el('p', { class: 'ag-mute' }, `예상 — ${predictionText(p)}${p.falsify_md ? ` · ${p.falsify_md}` : ''}`)), d.revert_md ? el('p', { class: 'ag-mute' }, `되돌리는 법 — ${d.revert_md}`) : null);
  } else if (dt.candidate) {
    //  믿음 — 무엇을 받아들이는지(머리)와, 지금 믿는 것이 어떻게 되는지 · 근거를 나란히.
    more.push(dt.current ? el('p', {}, `지금 믿는 «${dt.current.claim ?? '모름'}» 은 ${CLOSE_AS_LABEL[dt.close_current_as] ?? '닫아요'}.`) : el('p', {}, '아직 받아들인 답이 없는 질문이에요.'),
      (dt.evidence ?? []).map((e: J) => el('p', { class: 'ag-mute' }, `${STANCE_LABEL[e.stance] ?? e.stance} 근거 — ${e.body}`)));
  } else if (x.effect && x.effect !== title) more.push(el('p', {}, x.effect));
  if (dt.basis_md) more.push(el('p', { class: 'ag-mute' }, dt.basis_md));
  return el('article', { class: 'ag-judge' },
    cardHead(x.kind_label ?? x.kind, x.agent_name ?? who(x.proposed_by), x.created),
    dt.candidate && dt.question ? el('small', {}, dt.question) : null,
    el('h3', {}, title), ...more,
    x.reason ? el('p', { class: 'ag-mute' }, `이유 — ${x.reason}`) : null,
    why, el('div', { class: 'ag-judge-f' }, approve, reject));
}

/** 사후 검증 — 결과가 나온 결정의 «과정» 을 본다(결과가 좋았는지가 아니라). */
function assessCard(x: J, redraw: () => void): HTMLElement {
  const d = x.detail?.decision;
  const rate = choice(Object.entries(PROCESS_LABEL).map(([value, label]) => ({ value, label })), -1, '과정 평가');
  const why = field('그렇게 본 이유');
  const save = el('button', { class: 'ag-btn primary', type: 'button' }, '평가 남기기') as HTMLButtonElement;
  save.addEventListener('click', () => {
    const rating = rate.get(), note = String(why.value || '').trim();
    if (!rating) { toast('과정을 어떻게 보셨는지 골라 주세요', true); return; }
    if (!note) { toast('그렇게 본 이유를 적어 주세요', true); why.focus(); return; }
    void send(save, '/api/ui/record/assessments', { target_kind: 'decision', target_id: x.id, dimension: 'process', rating, rationale_md: note }, '평가를 남겼어요', redraw);
  });
  return el('article', { class: 'ag-judge' },
    cardHead(DUE_LABEL.post_review, x.agent_name ?? '', x.since),
    el('h3', {}, x.title ?? x.text),
    d ? [para(d.chosen_md), predictionList(d.predictions ?? [])] : null,
    el('p', { class: 'ag-mute' }, '결과가 좋았는지가 아니라, 정할 때의 과정이 옳았는지를 봐요.'),
    rate.node, why,
    el('div', { class: 'ag-judge-f' }, save, x.agent && x.id ? el('a', { class: 'ag-btn', href: `#/agents/${encodeURIComponent(x.agent)}?tab=work&d=${x.id}` }, '결정 전체 보기') : null));
}

/** 내게 온 질문 — 답하거나, 모른다고 답한다(왜 모르는지 · 어디서 알 수 있는지도 재료다). */
function questionCard(x: J, redraw: () => void): HTMLElement {
  const qd = x.detail?.question;
  let unknown = false;
  const conf = choice(CONFIDENCE_CHOICES, 1, '얼마나 확실한가');
  const ans = field('답', 3);
  const save = el('button', { class: 'ag-btn primary', type: 'button' }, '답하기') as HTMLButtonElement;
  const flip = el('button', { class: 'ag-btn', type: 'button' }, '모르겠어요') as HTMLButtonElement;
  flip.addEventListener('click', () => {
    unknown = !unknown;
    conf.node.hidden = unknown;
    ans.placeholder = unknown ? '왜 모르는지, 어디서 알 수 있는지' : '답';
    ans.setAttribute('aria-label', ans.placeholder);
    save.textContent = unknown ? '모른다고 답하기' : '답하기';
    flip.textContent = unknown ? '답할게요' : '모르겠어요';
    ans.focus();
  });
  save.addEventListener('click', () => {
    const text = String(ans.value || '').trim();
    if (!text) { toast(unknown ? '왜 모르는지 적어 주세요' : '답을 적어 주세요', true); ans.focus(); return; }
    void send(save, `/api/ui/record/questions/${x.id}/answer`, unknown ? { state: 'unknown', note: text } : { claim: text, confidence: conf.get() }, '답을 남겼어요', redraw);
  });
  return el('article', { class: 'ag-judge' },
    cardHead(DUE_LABEL.question, x.agent_name ?? who(qd?.asked_by), x.since),
    el('h3', {}, x.title ?? x.text),
    qd?.current ? el('p', { class: 'ag-mute' }, `지금 알고 있는 것 — ${qd.current.state === 'unknown' ? '모름' : `«${qd.current.claim}»`}`) : null,
    ans, conf.node,
    el('div', { class: 'ag-judge-f' }, save, flip));
}

/** 확정할 검토 — 사람이 참여한 검토는 사람이 확정해야 그 평가가 기록으로 세어진다. */
function confirmCard(x: J, redraw: () => void): HTMLElement {
  const r = x.detail?.review;
  const ok = el('button', { class: 'ag-btn primary', type: 'button' }, '확정') as HTMLButtonElement;
  ok.addEventListener('click', () => void send(ok, `/api/ui/record/reviews/${x.id}/confirm`, {}, '검토를 확정했어요', redraw));
  return el('article', { class: 'ag-judge' },
    cardHead(DUE_LABEL.review_confirm, x.agent_name ?? '', x.since),
    el('h3', {}, `${x.title ?? x.text}${r?.period ? ` · ${day(r.period[0])} ~ ${day(r.period[1])}` : ''}`),
    r?.summary_md ? el('p', { class: 'ag-pre' }, r.summary_md) : null,
    (r?.items ?? []).filter((it: J) => it.note_md).map((it: J) => el('p', { class: 'ag-mute' }, it.note_md)),
    el('p', { class: 'ag-mute' }, '확정하면 이 검토에서 남긴 평가가 기록으로 세어져요.'),
    el('div', { class: 'ag-judge-f' }, ok));
}

/** 확인할 계산법 — 낸 사람이 아닌 다른 사람이 «재려는 것을 그대로 재는가» 를 본다. */
function auditCard(x: J, redraw: () => void): HTMLElement {
  const m = x.detail?.metric_def;
  const ok = el('button', { class: 'ag-btn primary', type: 'button' }, '확인했어요') as HTMLButtonElement;
  ok.addEventListener('click', () => void send(ok, `/api/ui/record/metric-defs/${x.id}/audit`, {}, '계산법을 확인했어요', redraw));
  return el('article', { class: 'ag-judge' },
    cardHead(DUE_LABEL.def_audit, m?.proposed_by ? `${who(m.proposed_by)} 제안` : '', x.since),
    el('h3', {}, `${x.title ?? ''} 의 새 계산법`),
    m?.concept_md ? el('p', {}, `재려는 것 — ${m.concept_md}`) : null,
    m?.change_note ? el('p', { class: 'ag-mute' }, `바꾼 이유 — ${m.change_note}`) : null,
    m?.how_md ? el('p', { class: 'ag-pre' }, m.how_md) : null,
    m?.query_sql ? el('pre', { class: 'ag-code' }, m.query_sql) : null,
    el('p', { class: 'ag-mute' }, '이 계산법이 재려는 것을 그대로 재는지 봐 주세요.'),
    el('div', { class: 'ag-judge-f' }, ok));
}

async function renderInbox(host: HTMLElement): Promise<void> {
  const redraw = (): void => { void renderInbox(host); };
  const inbox = await api('/api/ui/record/inbox');
  const tj: J[] = inbox?.to_judge ?? [], others: J[] = inbox?.others ?? [];
  const cards = [
    ...tj.map((x) => judgeCard(x, redraw)),
    //  재료(번호)가 실리지 않은 줄 — 가리키는 것이 그사이 없어졌거나 내가 볼 수 없는 목적의 것 — 은 글만 보인다(누를 것이 없다).
    ...others.map((x) => (!x.id ? el('article', { class: 'ag-judge' }, cardHead(DUE_LABEL[x.kind] ?? x.kind, '', x.since), el('h3', {}, x.title ?? x.text))
      : x.kind === 'post_review' ? assessCard(x, redraw) : x.kind === 'question' ? questionCard(x, redraw) : x.kind === 'review_confirm' ? confirmCard(x, redraw) : x.kind === 'def_audit' ? auditCard(x, redraw)
        : el('article', { class: 'ag-judge' }, cardHead(DUE_LABEL[x.kind] ?? x.kind, '', x.since), el('h3', {}, x.title ?? x.text)))),
  ];
  replaceKids(host,
    el('header', { class: 'ag-top one' }, el('a', { class: 'ag-back', href: '#/agents', 'aria-label': '에이전트 목록' }, icon('chevL')),
      el('div', {}, el('h1', {}, '판정함'), el('p', {}, cards.length ? `${cards.length}건이 나를 기다려요` : '승인 · 반려와 평가는 여기에서 남겨요'))),
    cards.length ? el('div', { class: 'ag-judges' }, cards)
      : el('div', { class: 'ag-blank' }, el('span', { class: 'ag-ava big' }, icon('check')), el('h2', {}, '기다리는 것이 없어요'), el('p', {}, '에이전트가 승인을 구하거나 물어볼 것이 생기면 여기 올라와요.')));
}

// ── 들머리 ──────────────────────────────────────────────────────────────────────────────────────
/** `#/agents…` 를 그린다. segs = 해시를 `/` 로 가른 것(segs[0] = 'agents'). 늦게 도착한 응답이 새 화면을 덮지 않게 그리기마다 번호를 센다. */
let seq = 0;
export async function renderAgentsApp(center: HTMLElement, segs: string[], params: URLSearchParams): Promise<void> {
  const mine = ++seq;
  let page = center.querySelector(':scope > .ag-page') as HTMLElement | null;
  if (!page) { page = el('div', { class: 'ag-page ds3' }) as HTMLElement; replaceKids(center, page); }
  const stage = el('div', { class: 'ag-wrap' }) as HTMLElement;
  //  에이전트 기록이 꺼진 워크스페이스(기본) — 기록을 부르지 않는다(주소가 없다 · 404). 주소로 들어온 사람에게 왜 비어 있는지만 말한다.
  if (!featureOn('agent_record')) {
    replaceKids(stage, el('div', { class: 'ag-blank' }, el('h2', {}, '이 워크스페이스에는 에이전트 앱이 켜져 있지 않아요'),
      el('p', {}, '에이전트 기록은 워크스페이스마다 관리자가 켜야 쓸 수 있어요.'), el('a', { class: 'ag-btn', href: '#/' }, '홈으로')));
    replaceKids(page, stage);
    return;
  }
  try {
    const s1 = segs[1] ? decodeURIComponent(segs[1]) : '';
    if (!s1) await renderList(stage);
    else if (s1 === 'inbox') await renderInbox(stage);
    else await renderAgent(stage, s1, params);
  } catch (e) {
    replaceKids(stage, el('div', { class: 'ag-blank' }, el('h2', {}, '불러오지 못했어요'), el('p', {}, errText(e)), el('a', { class: 'ag-btn', href: '#/agents' }, '목록으로')));
  }
  if (mine !== seq) return;
  replaceKids(page, stage);
  //  서랍이 열려 있으면 초점을 서랍에 둔다 — Esc 가 바로 닫고, 화면 낭독기가 서랍부터 읽는다(붙은 뒤라야 초점이 간다).
  (page.querySelector('.ag-drawer') as HTMLElement | null)?.focus({ preventScroll: true });
}
