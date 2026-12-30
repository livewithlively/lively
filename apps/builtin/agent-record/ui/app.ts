// app.ts — 「에이전트」 앱(#5827). 사업 목표를 맡은 에이전트를 한자리에서 본다: 무엇을 향해 일하나 · 무엇을 정했고 무엇이 나왔나 · 어떻게 나아지나.
//  재료는 에이전트 기록의 읽기(GET /api/ui/record/…) 한 번씩이다. 이 화면에서 사람이 하는 일 —
//  판정(변경안의 승인 · 반려 · 과정 평가 · 질문의 답 · 검토의 확정 · 계산법의 확인), 에이전트의 설정(역할 · 일하는 방식 · 손발 · 리듬),
//  피드백, 지금 깨우기, 새 에이전트 만들기. 설정은 저장하면 다음 실행부터 먹는다 — 앱 판을 올리지 않는다(#5827 대표 결정 2026-12-01).
//  (목적 · 결정 · 믿음을 적는 것은 에이전트와 세션의 일이다.)
//
//  화면(주소가 정본)
//   · `#/agents`                 첫 판 — 회사 목표(볼 수 있는 목적 전부 · 주인 · 대표 지표) + 에이전트마다 판 하나. `?new=1` 은 새 에이전트 서랍
//   · `#/agents/<key>`           한 에이전트 — «지금» 띠 + 여섯 탭(`?tab=`): 개요 · 목표 · 행동 · 성과 · 성장 · 설정
//                                `?d=<결정>` · `?b=<믿음>` 은 오른쪽 서랍으로 연다
//   · `#/agents/inbox`           판정함 — 내가 정할 권한 요청 · 판정할 변경안 · 사후 검증 · 내게 온 질문 · 확정할 검토 · 확인할 계산법. 맨 아래에 지금 열려 있는 허용(거두기)
//  권한 요청 · 허용 · 실행 계정 · 받는 것의 칸은 access.ts 에 있다(#6666).
//  디자인은 3판 «잉크와 민트»(39-ds3.css)다 — 회색 종이 위 흰 판, 주 행동만 잉크, 민트는 살아 있는 것, 색은 상태 점과 아이콘 타일에만. 화면의 말은 적게.
//  셈과 말(달성률 · 추이선 · 예상과 결과 한 줄 · 무엇이 내 차례인가)은 model.ts 에 두어 화면 없이 잰다(scripts/agents-app.test.mjs).
import { api, featureOn, hasScope, personDisplayName, personFace, runAccountText, state } from '@lively/shell';
import { confirmDialog, el, icon, replaceKids, sv, toast } from '@lively/ui';
import { cardHead, chip, dot, empty, errText, head, lab, meId, sel, send, tile, who } from './atoms.js';
import { josa } from './access-model.js';
import { handsTile } from './hands.js';
import { appToolsTile } from './app-tools.js';
import { runTile } from './run.js';
import { dutyManager } from './duties.js';
import { triggerManager } from './triggers.js';
import { leaderManager, personalMemory } from './memory.js';
import { runPlace } from './place.js';
import { gitTile } from './git.js';
import { appAccountsTile } from './app-accounts.js';
import { accessCard, accountTile, assetsTile, grantList, grantsTile, loadAccess, personalUseTile } from './access.js';
import {
  AREA_LABEL, CLOSED_LABEL, CLOSE_AS_LABEL, CONFIDENCE_CHOICES, CRON_PRESETS, DECISION_STATUS, DUE_LABEL, PROCESS_LABEL, RUN_STATUS, STAGE_LABEL, STANCE_LABEL, TIER_LABEL, WEIGHT_LABEL,
  attainment, beliefRows, changeDays, changeTitle, cronLabel, dayLabel as day, decisionOpen, decisionTone, defChangeAt, fmtVal, goalTree, guardrailOk, guardsOf, leadPrediction,
  measureCaption, mineFor, newAgentKey, nextRoutineKey, outcomeText, predictionText, primaryOf, rowOutcome, runCost, runTone, sparkPath, sparkY, specPatch, stageTone, turnLabel, whenLabel,
  type Measure, type Prediction, type Routine, type SpecLike, exposureLines, requestersNorm,
  type Requester, type ExposureLike,
} from './model.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
type J = any;   // 읽기 응답 — 꼴은 서버(v6/record/tools-read)가 정한다

const TABS: ReadonlyArray<{ key: string; label: string }> = [
  { key: 'overview', label: '개요' }, { key: 'goal', label: '목표' }, { key: 'work', label: '행동' }, { key: 'result', label: '성과' }, { key: 'growth', label: '성장' },
  { key: 'settings', label: '설정' },
];
/** 실행되는 단계 — 멈춤 · 물러남은 깨우지 않는다(서버도 같은 규칙 · v6/record/agent-run). */
const RUNNING_STAGES: ReadonlySet<string> = new Set(['learning', 'probation', 'working']);
const go = (hash: string): void => { location.hash = hash; };
const initial = (name: string): string => (name || '?').trim().slice(0, 1);
const area = (key: string): string => AREA_LABEL[key] ?? key;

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
/** 회사 목표 한 줄 — 주인(에이전트 · 사람 · 팀) · 목적 · 대표 지표의 지금 값과 목표 · 달성 막대. 에이전트의 목적이면 그 에이전트의 «목표» 로 간다. */
function goalLine(g: J, depth: number): HTMLElement {
  const p = primaryOf([g]);
  const att = p ? attainment(p) : null;
  const o = g.owner ?? {};
  const face = o.kind === 'agent' ? el('span', { class: 'ag-ava sm' }, initial(o.name ?? o.key)) : o.kind === 'member' ? personFace(o.id, 'ag-face', o.name ?? '') : el('span', { class: 'ag-ava sm team' }, icon('people'));
  const owner = o.kind === 'agent' ? o.name : o.kind === 'team' ? (o.name ?? '팀') : who(o.id);
  const bar = el('i', { class: 'ag-bar-v' }) as HTMLElement;
  bar.style.width = `${Math.round(Math.max(0, Math.min(1, att ?? 0)) * 100)}%`;
  const kids = [face,
    el('span', { class: 'ag-gl-t' }, el('strong', {}, g.statement),
      el('small', {}, [owner, g.status === 'proposed' ? '합의 전' : null, g.period?.[1] ? `${day(g.period[1])} 까지` : null].filter(Boolean).join(' · '))),
    p ? el('span', { class: 'ag-gl-m' }, el('span', {}, el('b', {}, fmtVal(p.latest?.value, p.unit)), el('small', {}, p.target != null ? `목표 ${fmtVal(p.target, p.unit)}` : p.label)),
      el('i', { class: 'ag-bar', title: att != null ? `${Math.round(att * 100)}%` : '' }, bar))
      : el('span', { class: 'ag-gl-m none' }, '지표 없음')];
  return o.kind === 'agent' ? el('a', { class: `ag-gl d${depth}`, href: `#/agents/${encodeURIComponent(o.key)}?tab=goal` }, kids) : el('div', { class: `ag-gl d${depth}` }, kids);
}
function goalsSection(goals: J[]): HTMLElement {
  const rows = goalTree(goals);
  const SHOW = 12;
  return el('section', { class: 'ag-sect' },
    el('h2', { class: 'ag-sh' }, '회사 목표', rows.length ? el('small', {}, String(rows.length)) : null),
    el('div', { class: 'ag-tile ag-goals' }, rows.length
      ? [rows.slice(0, SHOW).map(({ goal, depth }) => goalLine(goal, depth)), rows.length > SHOW ? el('p', { class: 'ag-mute' }, `그 밖에 ${rows.length - SHOW}개`) : null]
      : empty('아직 목표가 없어요. 에이전트나 사람에게 목표를 맡기면 여기 모여요.')));
}

async function renderList(host: HTMLElement, params: URLSearchParams): Promise<void> {
  const [list, inbox, goals, access] = await Promise.all([api('/api/ui/record/agents'), api('/api/ui/record/inbox').catch(() => ({ to_judge: [], others: [] })),
    api('/api/ui/record/goals').catch(() => ({ goals: [] })), loadAccess()]);
  const agents: J[] = list?.agents ?? [];
  const mine = (inbox?.to_judge?.length ?? 0) + (inbox?.others?.length ?? 0) + access.pending.length;
  const top = el('header', { class: 'ag-top' },
    el('div', {}, el('h1', {}, '에이전트'), el('p', {}, '사업 목표를 맡아 결정하고, 결과로 배우는 팀원')),
    el('a', { class: `ag-btn${mine ? ' primary' : ''}`, href: '#/agents/inbox' }, icon('check'), '승인 요청', mine ? el('b', {}, String(mine)) : null),
    el('a', { class: 'ag-btn', href: '#/agents?new=1' }, icon('plus'), '새 에이전트'));
  const cards = agents.map((a) => {
    const p = primaryOf(a.goals), g = (a.goals ?? [])[0];
    const guards = guardsOf(a.goals).map((m) => ({ m, ok: guardrailOk(m) })).filter((x) => x.ok !== null);
    const broken = guards.filter((x) => x.ok === false);
    return el('a', { class: 'ag-card', href: `#/agents/${encodeURIComponent(a.key)}` },
      el('div', { class: 'ag-card-h' },
        el('span', { class: 'ag-ava' }, initial(a.name)),
        el('div', { class: 'ag-card-n' }, el('strong', {}, a.name), a.default ? el('span', { class: 'ag-stage' }, chip('기본'), stageChip(a.stage)) : stageChip(a.stage)),
        a.sponsor ? personFace(a.sponsor, 'ag-face', personDisplayName(a.sponsor)) : null),
      el('p', { class: 'ag-card-g' }, g ? g.statement : (a.charter_md ?? '')),
      p ? el('div', { class: 'ag-card-m' },
        el('div', { class: 'ag-card-v' }, el('b', {}, fmtVal(p.latest?.value, p.unit)), el('span', {}, p.label)),
        spark(p, 120, 36),
        el('div', { class: 'ag-card-t' }, p.baseline != null && p.target != null ? `${fmtVal(p.baseline)}에서 목표 ${fmtVal(p.target, p.unit)}까지` : measureCaption(p).text))
        : el('div', { class: 'ag-card-m none' }, '아직 지표가 없어요'),
      el('div', { class: 'ag-card-f' },
        a.waiting_on_humans ? el('span', { class: 'wait' }, dot('watch'), `사람이 답해야 하는 것 ${a.waiting_on_humans}`) : el('span', {}, dot('off'), '답해야 하는 것 없음'),
        broken.length ? el('span', { class: 'bad' }, dot('bad'), `${broken[0].m.label} 한도를 넘음`) : guards.length ? el('span', {}, dot('live'), '한도 안') : null,
        a.last_run ? el('span', { class: 'last' }, `${RUN_STATUS[a.last_run.status] ?? ''} · ${whenLabel(a.last_run.at)}`)
          : a.last_decision ? el('span', { class: 'last' }, a.last_decision.title) : null));
  });
  //  기본 에이전트(#6666) — 워크스페이스마다 하나 있는 정식 에이전트다(따로 고르지 않은 대화를 맡는다). 서버가 맨 앞에 준다. 아직 세워지기 전이면(켠 직후 · 배포 중) 자리만 말한다.
  const base = agents.some((a) => a.default) ? null : el('div', { class: 'ag-card ag-card-base' },
    el('div', { class: 'ag-card-h' },
      el('span', { class: 'ag-ava' }, icon('agent')),
      el('div', { class: 'ag-card-n' }, el('strong', {}, '리브'), chip('기본'))),
    el('p', { class: 'ag-card-g' }, '따로 고르지 않은 대화를 맡는 기본 에이전트예요. 곧 만들어져요.'),
    el('div', { class: 'ag-card-f' }, el('span', {}, '관리자가 정해지면 자동으로 만들어요.')));
  replaceKids(host, top, goalsSection(goals?.goals ?? []),
    el('h2', { class: 'ag-sh' }, '에이전트', agents.length ? el('small', {}, String(agents.length)) : null),
    //  만든 에이전트가 없어도 기본 에이전트의 자리는 보인다(격리 리뷰 4단계 R1 F10).
    agents.length ? el('div', { class: 'ag-cards' }, base, cards)
      : el('div', {}, el('div', { class: 'ag-cards' }, base), el('div', { class: 'ag-blank' }, el('span', { class: 'ag-ava big' }, icon('agent')), el('h2', {}, '아직 에이전트가 없어요'),
        el('p', { say: '목표 하나를 맡길 에이전트를 만들어 보세요. 일하는 방식, 쓸 도구, 실행 시간은 만든 뒤 [설정]에서 언제든 바꿀 수 있어요.' }),
        el('a', { class: 'ag-btn primary', href: '#/agents?new=1' }, icon('plus'), '새 에이전트'))),
    params.get('new') ? newAgentDrawer(() => go('#/agents')) : null);
}

// ── 요청 관계 · 노출 경고 · 권한(#5827 1단계 · 대표 결정 2026-12-02) ─────────────────────────────────────
//  사람–에이전트 관계는 세 단계다: 보기(모두) · 요청 · 책임자. 고치기 제안은 누구나 한다. 여기서 고르는 것은 «요청» 이다.
//  에이전트는 자기 신원(워크스페이스 구성원)으로 일한다 — 실행마다 읽기를 좁히지 않는 대신, 원래 못 보는 자료가 전달될 수 있으면 경고를 보인다.
/** 요청할 수 있는 사람 — «모두» 또는 고른 사람 · 팀. 앱(부를 수 있는 곳)은 apps 를 주면 따로 고른다. 바뀔 때마다 onChange(새 목록). */
function requesterPicker(cur: Requester[], people: J[], teams: J[], apps: J[] | null, onChange: (next: Requester[]) => void): HTMLElement {
  let reqs: Requester[] = requestersNorm(cur) ?? [{ kind: 'all' }];
  const isAll = (): boolean => reqs.some((r) => r.kind === 'all');
  const has = (kind: string, id: string): boolean => reqs.some((r) => r.kind === kind && r.id === id);
  const emit = (): void => { reqs = requestersNorm(reqs) ?? []; onChange(reqs); };
  const box = (kind: 'member' | 'team' | 'app' | 'external', id: string, label: string): HTMLElement => {
    const b = el('input', { type: 'checkbox', 'aria-label': label }) as HTMLInputElement;
    b.checked = has(kind, id);
    b.addEventListener('change', () => { reqs = b.checked ? [...reqs, { kind, id }] : reqs.filter((r) => !(r.kind === kind && r.id === id)); emit(); });
    return el('label', { class: 'ag-tool' }, b, el('span', {}, el('strong', {}, label)));
  };
  const mode = sel([{ value: 'all', label: '모두' }, { value: 'some', label: '고른 사람 · 팀만' }], isAll() ? 'all' : 'some', '요청할 수 있는 사람');
  const picks = el('div', { class: 'ag-tools' }, [...people.map((m) => box('member', String(m.id), m.display_name || m.id)), ...teams.map((t) => box('team', String(t.id), `${t.name || t.key} 팀`))]) as HTMLElement;
  picks.hidden = isAll();
  mode.addEventListener('change', () => {
    const apps0 = reqs.filter((r) => r.kind === 'app' || r.kind === 'external');
    reqs = mode.value === 'all' ? [{ kind: 'all' }, ...apps0] : apps0;
    picks.hidden = mode.value === 'all';
    if (mode.value !== 'all') for (const x of Array.from(picks.querySelectorAll('input'))) (x as HTMLInputElement).checked = false;
    emit();
  });
  const appBox = apps && apps.length
    ? el('div', {}, el('small', { class: 'ag-mute' }, '부를 수 있는 앱이에요. 그 앱이 일정이나 받은 글에 따라 이 에이전트를 부를 수 있어요. 구성원이 앱에서 시킨 일이면 에이전트가 자기 컴퓨터의 셸과 파일도 쓰고, 앱이 스스로 부른 일이면 라이블리 도구만 써요'),
      el('div', { class: 'ag-tools' }, apps.map((a) => box('app', String(a.id), a.title || a.id))))
    : null;
  //  바깥 사람(#5827 2단계) — 관리자가 슬랙 다리에서 «바깥 사람 요청» 경로를 켰을 때만 쓰인다(두 열쇠). id 가 없는 칸이라 box 의 id 비교 대신 kind 로 본다.
  const ext = el('input', { type: 'checkbox', 'aria-label': '바깥 사람' }) as HTMLInputElement;
  ext.checked = reqs.some((r) => r.kind === 'external');
  ext.addEventListener('change', () => { reqs = ext.checked ? [...reqs, { kind: 'external' }] : reqs.filter((r) => r.kind !== 'external'); emit(); });
  const extBox = el('div', {}, el('label', { class: 'ag-tool' }, ext, el('span', {}, el('strong', {}, '바깥 사람(라이블리 구성원이 아닌 사람)'),
    el('small', { say: '관리자가 슬랙 봇 연결에서 [바깥 사람 요청]을 켠 곳에서만 받아요. 회사 자료가 바깥으로 나갈 수 있어요.' }))));
  return el('div', { class: 'ag-req' }, mode, el('small', { class: 'ag-mute' }, '책임자는 늘 요청할 수 있어요.'), picks, appBox, extBox);
}

/** 노출 경고 칸 — 요청 관계가 바뀌면 다시 센다(0.4초 뒤). 책임자 · 관리자만 본다(서버가 막는다 — 막히면 칸을 감춘다). */
function exposureBox(agentKey: string | null): { node: HTMLElement; recount: (reqs: Requester[] | null, writes?: SpecLike['writes'] | null) => void } {
  const node = el('div', { class: 'ag-exp', 'aria-live': 'polite' }) as HTMLElement;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let seq = 0;
  const draw = (x: ExposureLike | null, note?: string): void => {
    node.hidden = false;
    const e = exposureLines(x);
    node.className = `ag-exp ${e.tone === 'warn' ? 'ag-warn' : 'ag-mute'}`;
    replaceKids(node, [el('strong', {}, note ?? e.head), ...e.lines.map((l) => el('small', { say: l }))]);
  };
  //  요청 관계 · 쓰기 범위(#5827 2단계 — 그 채널의 사람이 에이전트의 글을 받는다)를 저장 전 값으로 센다. 주지 않은 것은 저장된 값.
  const recount = (reqs: Requester[] | null, writes?: SpecLike['writes'] | null): void => {
    if (!agentKey) { replaceKids(node, []); return; }
    if (timer) clearTimeout(timer);
    timer = setTimeout(async () => {
      const my = ++seq;
      try {
        const q = [reqs ? `requesters=${encodeURIComponent(JSON.stringify(reqs))}` : '', writes ? `writes=${encodeURIComponent(JSON.stringify(writes))}` : ''].filter(Boolean);
        const qs = q.length ? `?${q.join('&')}` : '';
        const r = await api(`/api/ui/record/agents/${encodeURIComponent(agentKey)}/exposure` + qs);
        if (my !== seq) return;
        if (!r?.ready) { draw(null, '에이전트의 계정이 아직 없어요. 처음 일할 때 만들어지고, 그때부터 셀 수 있어요.'); return; }
        draw(r.exposure as ExposureLike);
      } catch { if (my === seq) { node.hidden = true; } }
    }, 400);
  };
  return { node, recount };
}

/** 권한 — 에이전트 구성원의 역할 · 팀 · 데이터소스. 관리자는 팀을 바로 넣고 뺀다(팀원 설정과 같은 길 — 내가 갖지 않은 위험 권한이 실린 팀에는 못 넣는다). */
function identityTile(o: J, teams: J[], after: () => void): HTMLElement {
  const id = o.spec?.identity as J | null;
  if (!id) return tile('', head('권한', 'lock', ''), el('p', { class: 'ag-mute' }, '이 에이전트의 신원(워크스페이스 구성원)은 처음 일할 때 생겨요. 그 뒤에 관리자가 팀 · 데이터소스를 정해요.'));
  const mine = new Set((id.teams ?? []).map((t: J) => String(t.id)));
  const summary = [`역할 ${id.role === 'member' ? '구성원' : id.role ?? '구성원'}`, (id.teams ?? []).length ? `팀 ${(id.teams as J[]).map((t) => t.name).join(' · ')}` : '팀 없음',
    (id.db_sources ?? []).length ? `데이터소스 ${(id.db_sources as string[]).join(' · ')}` : '데이터소스 없음'].join(' · ');
  const toggle = async (teamId: string, on: boolean, b: HTMLInputElement): Promise<void> => {
    b.disabled = true;
    try {
      const t = await api(`/api/ui/teams/${encodeURIComponent(teamId)}`);
      const cur: J[] = (t?.team?.members ?? t?.members ?? []) as J[];
      const next = on ? [...cur.map((m) => ({ member_id: m.member_id, role: m.role })), { member_id: id.member_id, role: 'member' }]
        : cur.filter((m) => m.member_id !== id.member_id).map((m) => ({ member_id: m.member_id, role: m.role }));
      await api(`/api/ui/teams/${encodeURIComponent(teamId)}/members`, { method: 'POST', body: JSON.stringify({ members: next }) });
      toast(on ? '팀에 추가했어요. 이제 그 팀이 보는 자료를 이 에이전트도 볼 수 있어요' : '팀에서 뺐어요');
      after();
    } catch (e) { b.checked = !on; toast('팀을 바꾸지 못했어요. ' + errText(e), true); }
    finally { b.disabled = false; }
  };
  const adminBox = hasScope('admin') && teams.length
    ? el('div', { class: 'ag-tools' }, teams.map((t) => {
      const b = el('input', { type: 'checkbox', 'aria-label': `팀 ${t.name || t.key}` }) as HTMLInputElement;
      b.checked = mine.has(String(t.id));
      b.addEventListener('change', () => { void toggle(String(t.id), b.checked, b); });
      return el('label', { class: 'ag-tool' }, b, el('span', {}, el('strong', {}, t.name || t.key)));
    }))
    : null;
  return tile('', head('권한', 'lock', ''),
    el('p', { class: 'ag-mute' }, '이 에이전트는 자기 신원으로 일해요(책임자 · 부른 사람의 권한을 빌리지 않아요). 볼 수 있는 자료는 이 신원의 팀 · 데이터소스가 정해요.'),
    el('p', {}, summary),
    adminBox ? el('div', {}, el('small', { class: 'ag-mute' }, '팀(관리자). 추가하면 그 팀이 보는 자료를 이 에이전트도 볼 수 있어요'), adminBox) : null);
}

/**
 * 바깥 앱(#5827 2단계) — 이 에이전트를 부르는 다리의 경로(읽기 — 관리자가 다리 설정에서 정한다)와 에이전트가 글을 쓸 수 있는 채널(다리마다 고른다 — 관리자가 판정).
 *  채널 목록은 «채널 고르기» 를 누를 때 그 다리의 봇으로 읽는다(봇이 든 채널만).
 */
function outsideTile(o: J, now: SpecLike, dirty: () => void): HTMLElement {
  const routes: J[] = o.spec?.routes ?? [];
  const bridges: J[] = o.spec?.bridges ?? [];
  const onWord = (m: J): string => (m?.on === 'mention' ? '멘션' : m?.on === 'dm' ? 'DM' : '글');
  const routeList = routes.length
    ? el('div', { class: 'ag-list' }, routes.map((r) => el('div', { class: 'ag-li' }, dot(r.enabled ? 'ok' : 'off'),
      el('span', {}, el('strong', {}, `다리 ${r.bridge_id} · ${onWord(r.match)}${r.match?.places?.length ? ` · 채널 ${r.match.places.length}개` : r.match?.on === 'dm' ? '' : ' · 어느 채널이든'}`),
        el('small', {}, [r.routine ? `리듬 ${r.routine}` : null, r.match?.text_has ? `"${r.match.text_has}"가 들어 있는 글` : null, r.match?.from_bot ? (r.match.bots?.length ? '고른 봇의 글이에요. 정해 둔 업무로 실행하고 컴퓨터도 써요' : '봇 글이에요. 봇을 고르지 않아서 라이블리 도구로만 실행해요') : null,
          r.external ? '라이블리 밖 사람의 요청도 받아요' : null].filter(Boolean).join(' · ') || '요청을 받아 그 스레드에 답해요')))))
    : el('p', { class: 'ag-mute' }, '아직 이 에이전트를 부르는 봇 연결이 없어요. 관리자가 AI에게 "이 에이전트를 봇 연결에 추가해 줘"라고 말하면 돼요.');
  const writeBox = el('div', { class: 'ag-tool-groups' }) as HTMLElement;
  replaceKids(writeBox, bridges.map((b) => {
    const placesOf = (): string[] => (now.writes ?? []).find((w) => w.bridge === b.id)?.places ?? [];
    const list = el('div', { class: 'ag-tools' }) as HTMLElement;
    const load = el('button', { class: 'ag-btn', type: 'button' }, `채널 고르기 (${placesOf().length}개)`) as HTMLButtonElement;
    load.addEventListener('click', async () => {
      if (load.disabled) return;
      load.disabled = true;
      try {
        const r = await api(`/api/ui/org/bridge/places?bridge=${encodeURIComponent(b.id)}&agent=${encodeURIComponent(o.agent.key)}`);
        if (r?.note) toast(String(r.note));
        replaceKids(list, ((r?.places ?? []) as J[]).map((pl) => {
          const box = el('input', { type: 'checkbox', 'aria-label': `#${pl.name}` }) as HTMLInputElement;
          box.checked = placesOf().includes(pl.id);
          box.addEventListener('change', () => {
            const ws = (now.writes ?? []).map((w) => ({ bridge: w.bridge, places: [...w.places] }));
            let w = ws.find((x) => x.bridge === b.id);
            if (!w) { w = { bridge: b.id, places: [] }; ws.push(w); }
            w.places = box.checked ? [...new Set([...w.places, pl.id])] : w.places.filter((x) => x !== pl.id);
            now.writes = ws.filter((x) => x.places.length);
            load.textContent = `채널 고르기 (${placesOf().length}개)`;
            dirty();
          });
          return el('label', { class: 'ag-tool' }, box, el('span', {}, el('strong', {}, `${pl.private ? '🔒 ' : '#'}${pl.name}`)));
        }));
      } catch (e) { toast('대화 장소를 불러오지 못했어요. ' + errText(e), true); }
      finally { load.disabled = false; }
    });
    return el('div', { class: 'ag-tool-g' }, el('small', { class: 'ag-mute' }, `봇 연결 ${b.id}${b.note ? ` · ${b.note}` : ''}`), load, list);
  }));
  return tile('', head('바깥 앱', 'link', ''),
    el('p', { class: 'ag-mute', say: '슬랙 같은 바깥 앱에서 이 에이전트를 부르는 곳과, 에이전트가 글을 쓸 수 있는 곳이에요. 글을 쓰려면 도구 설정에 [바깥 앱에 쓰기]도 있어야 해요.' }),
    el('div', {}, el('small', { class: 'ag-mute' }, '부르는 곳(관리자가 정해요)'), routeList),
    bridges.length ? el('div', {}, el('small', { class: 'ag-mute' }, '쓸 수 있는 채널이에요. 봇 연결마다 따로 골라요. 바꾸면 관리자가 승인해요. 비공개 채널은 관리자만 고를 수 있어요'), writeBox) : null);
}

/**
 * 대화에서 쓰기(#5827 4단계) — 사람의 대화 세션도 이 에이전트로 일할 수 있다. 붙이면 그 세션의 기록은 이 에이전트의 것으로 적히고 맡은 역할 · 일하는 방식 · 기억이
 *  세션에 실린다(도구 권한은 그 사람의 것). 일을 맡길 수 있는 사람만 붙인다.
 */
function chatTile(o: J): HTMLElement {
  const n = Number(o.spec?.sessions ?? 0);
  const may = o.viewer_may_request !== false;
  if (o.agent?.default) {
    return tile('', head('대화에서 쓰기', 'chat', ''),
      el('p', { class: 'ag-mute' }, `에이전트를 따로 고르지 않은 대화는 ${String(o.agent.name)}${josa(String(o.agent.name), '이', '가')} 맡아요. 라이블리 대화 세션의 도구 권한은 그 사람의 것이에요.`));
  }
  return tile('', head('대화에서 쓰기', 'chat', '', n ? `최근 7일 이 에이전트로 일한 세션 ${n}개` : '연결한 세션 없음'),
    el('p', { class: 'ag-mute' }, '라이블리 대화 세션에서 "이 세션을 ' + String(o.agent?.name ?? '') + josa(String(o.agent?.name ?? ''), '으로', '로') + ' 일하게 해 줘"라고 말하면 그 세션이 이 에이전트로 일해요. 세션의 결정과 결과는 이 에이전트의 기록으로 남고, 맡은 역할, 일하는 방식, 기억이 세션에 적용돼요. 도구 권한은 그 사람의 것이에요.'),
    may ? null : el('p', { class: 'ag-mute', say: '이 에이전트에게 일을 맡길 수 있는 사람만 할 수 있어요. 책임자에게 [요청할 수 있는 사람]에 추가해 달라고 하세요.' }));
}

/** 새 에이전트 — 이름 · 맡은 일 · 책임자만 묻는다(나머지는 만든 뒤 «설정»). 관리자가 아니면 관리자의 판정을 기다린다. */
function newAgentDrawer(onClose: () => void): HTMLElement {
  const name = el('input', { class: 'ag-in', placeholder: '예) 전환 담당', 'aria-label': '이름', maxlength: '60' }) as HTMLInputElement;
  const charter = field('예) 유료 전환율을 맡아 실험을 정하고, 결과로 배운다', 3);
  const sponsor = el('select', { class: 'ag-in', 'aria-label': '책임자' }) as HTMLSelectElement;
  sponsor.append(el('option', { value: meId() }, `${who(meId())} (나)`));
  //  요청할 수 있는 사람 — 기본 «모두»(대표 결정). 사람 · 팀을 고르면 그 사람들만(책임자는 늘).
  let requesters: Requester[] = [{ kind: 'all' }];
  const reqSlot = el('div', {}) as HTMLElement;
  void Promise.all([api('/api/ui/dash/members').catch(() => ({ members: [] })), api('/api/ui/teams').catch(() => ({ teams: [] }))]).then(([d, t]) => {
    const people = ((d?.members ?? []) as J[]).filter((m) => m?.id);
    for (const m of people) if (m.id !== meId()) sponsor.append(el('option', { value: m.id }, m.display_name || m.id));
    replaceKids(reqSlot, [requesterPicker(requesters, people, (t?.teams ?? []) as J[], null, (next) => { requesters = next; })]);
  });
  const make = el('button', { class: 'ag-btn primary', type: 'button' }, '만들기') as HTMLButtonElement;
  make.addEventListener('click', async () => {
    const n = name.value.trim(), c = String(charter.value || '').trim();
    if (!n) { toast('이름을 적어 주세요', true); name.focus(); return; }
    if (!c) { toast('맡은 일을 적어 주세요', true); charter.focus(); return; }
    make.disabled = true;
    const key = newAgentKey();
    try {
      const r = await api('/api/ui/record/agents/define', { method: 'POST', body: JSON.stringify({ key, name: n, charter_md: c, sponsor_member: sponsor.value || meId(), requesters, reason: '「에이전트」 화면에서 만듦', apply: true }) });
      if (r?.status === 'applied') { toast('만들었어요. 일하는 방식과 실행 시간을 정해 주세요'); go(`#/agents/${encodeURIComponent(key)}?tab=settings`); }
      else { toast('관리자가 확인하면 만들어져요'); onClose(); }
    } catch (e) { make.disabled = false; toast('에이전트를 만들지 못했어요. ' + errText(e), true); }
  });
  setTimeout(() => name.focus(), 0);
  return drawer('새 에이전트', '목표 하나를 맡을 팀원', onClose,
    sec('이름', name), sec('맡은 일', charter),
    sec('책임자', sponsor, el('p', { class: 'ag-mute' }, '책임자는 이 에이전트의 승인 요청에 답하고, 권한을 넓힐지 정해요. 에이전트는 자기 계정으로 일해요.')),
    sec('요청할 수 있는 사람', reqSlot),
    hasScope('admin') ? null : el('p', { class: 'ag-mute' }, '관리자가 확인하면 만들어져요.'),
    el('div', { class: 'ag-judge-f' }, make));
}

// ── 실행 · 피드백 · 깨우기 ─────────────────────────────────────────────────────────────────────────
const runRow = (r: J): HTMLElement => el('div', { class: 'ag-li' }, dot(runTone(r.status)),
  el('span', {}, el('strong', {}, r.label ?? '실행'), el('small', { class: r.status === 'failed' ? 'bad' : '' },
    [RUN_STATUS[r.status] ?? r.status, whenLabel(r.at), runCost(r), runAccountText(r.account), r.status === 'failed' ? r.error : null].filter(Boolean).join(' · ')),
    //  위탁(source 'delegate')은 맡길 때 정한 컴퓨터에서 끝까지 돈다 — 도중에 바꾸지 않는다.
    r.ref && r.source !== 'delegate' && ['queued', 'running', 'waiting'].includes(r.status) ? runPlace(r.ref) : null,
    //  맡긴 일의 결과 — 볼 수 있는 사람에게만 서버가 싣는다. 대화의 내용은 오지 않는다.
    r.result ? el('details', { class: 'ag-run-r' }, el('summary', {}, '결과 보기'), el('p', {}, String(r.result))) : null));

/** 피드백 — 누구나 남긴다. 다음 실행의 지시에 실리고, 실리면 «전달됨». */
function feedbackTile(o: J, redraw: () => void): HTMLElement {
  const box = field('방향 · 우선순위 · 잘한 점 · 고칠 점', 2);
  const send1 = el('button', { class: 'ag-btn', type: 'button' }, icon('send'), '남기기') as HTMLButtonElement;
  send1.addEventListener('click', () => {
    const body = String(box.value || '').trim();
    if (!body) { toast('남길 말을 적어 주세요', true); box.focus(); return; }
    void send(send1, `/api/ui/record/agents/${encodeURIComponent(o.agent.key)}/feedback`, { body_md: body }, '남겼어요. 다음 실행 때 전달해요', redraw);
  });
  const fb: J[] = (o.feedback ?? []).slice(0, 3);
  //  #5827 1단계 — 피드백은 다음 실행의 지시에 실려서, 이 에이전트에게 일을 맡길 수 있는 사람(책임자 포함)만 남긴다. 그 밖의 사람은 설정에서 고치자고 제안한다.
  const may = o.viewer_may_request !== false;
  return tile('w2 h1', head('피드백', 'chat', 'violet'),
    may ? el('div', { class: 'ag-fb' }, box, send1)
      : el('p', { class: 'ag-mute', say: '피드백은 이 에이전트에게 일을 맡길 수 있는 사람이 남겨요. 바꾸고 싶은 점은 [설정]에서 제안할 수 있어요. 책임자가 승인하거나 반려해요.' }),
    fb.length ? el('div', { class: 'ag-list' }, fb.map((f) => el('div', { class: 'ag-li' }, dot(f.delivered ? 'off' : 'watch'),
      el('span', {}, el('strong', {}, f.body_md), el('small', {}, `${f.author_name ?? who(f.author)} · ${whenLabel(f.at)} · ${f.delivered ? '전달됨' : '다음 실행에 전해요'}`)))))
      : null);
}

/**
 * 지금 깨우기 — 에이전트가 자기 신원으로 한 번 돈다(#5827 1단계 — 책임자의 이름이나 동의를 빌리지 않는다). 누른 사람이 요청 관계 안이면 요청자로 남고,
 *  관계 밖 관리자면 요청자는 에이전트 자신이다(그 관리자는 이름표에만 남는다 — 결과를 받지 않는다).
 *  실행 자체는 서버가 에이전트의 설정(일하는 방식 · 손발)으로 짓는다 — 이 화면은 «깨워라» 만 보낸다.
 */
async function wake(btn: HTMLButtonElement, key: string, _host: string, after: () => void, routine?: string): Promise<void> {
  if (btn.disabled) return;
  btn.disabled = true;
  try {
    await api(`/api/ui/record/agents/${encodeURIComponent(key)}/run`, { method: 'POST', body: JSON.stringify(routine ? { routine } : {}) });
    toast('실행했어요. [행동]에서 진행을 볼 수 있어요');
    after();
  } catch (e) {
    //  워크스페이스 API 키가 없다 — 에이전트는 사람의 구독으로 돌지 않는다. 고칠 사람(관리자)과 할 일만 말한다.
    const code = (e as { body?: { code?: string } })?.body?.code;
    toast(code === 'account_unavailable' ? '실행 계정을 쓸 수 없어 실행하지 못했어요. [설정]의 실행 계정에서 이유를 볼 수 있어요' : errText(e), true);
  }
  finally { btn.disabled = false; }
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
      el('span', {}, p ? measureCaption(p).text || '아직 잰 값이 없어요' : '목적에 지표를 연결하면 여기에 보여요'), 'result'),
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
    el('div', { class: 'ag-meas-h' }, el('strong', {}, m.label), chip(m.role === 'primary' ? '대표' : m.role === 'guardrail' ? '지켜야 할 한도' : '참고', m.role === 'guardrail' ? 'amber' : '')),
    el('div', { class: 'ag-meas-v' }, el('b', {}, fmtVal(m.latest?.value, m.unit)), el('span', { class: cap.tone }, cap.text)),
    spark(m, big ? 560 : 260, big ? 150 : 56, big),
    big ? el('div', { class: 'ag-legend' }, m.target != null ? legend('goal', `목표 ${fmtVal(m.target, m.unit)}`) : null, m.baseline != null ? legend('base', `기준선 ${fmtVal(m.baseline, m.unit)}`) : null,
      m.high != null || m.low != null ? legend('limit', `지켜야 할 한도 ${fmtVal(m.high ?? m.low, m.unit)}`) : null, cut != null ? legend('cut', '계산법이 바뀐 날') : null) : null,
    big || cut != null ? el('p', { class: 'ag-meas-n' }, cut != null ? `${day(m.def_since)}에 계산법이 바뀌었어요${m.def_note ? `(${m.def_note})` : ''}. 그래서 앞뒤 값을 바로 비교하지 않아요.` : (m.proxy_rationale_md ?? '')) : null);
}

function tabOverview(o: J, mine: J[], openD: (id: number) => void, redraw: () => void): HTMLElement {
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
    dutyTile(o),
    tile('w1 h2', head('사람이 답해야 하는 것', 'person', 'amber', waiting.length ? `${waiting.length}건` : null),
      waiting.length ? el('div', { class: 'ag-list' }, waiting) : empty('승인하거나 답할 것이 없어요.')),
    tile('w2 h2', head('최근 결정', 'bolt', 'blue'),
      recent.length ? el('div', { class: 'ag-rows' }, recent.map((d: J) => decisionRow(d, openD))) : empty('아직 결정이 없어요. 에이전트가 결정을 적으면 예상과 결과가 여기 이어져요.')),
    tile('w1 h1', head('최근 실행', 'play', 'mint'),
      (o.runs ?? []).length ? el('div', { class: 'ag-list' }, o.runs.slice(0, 4).map(runRow)) : empty('아직 실행한 적이 없어요.')),
    feedbackTile(o, redraw),
    tile('w2 h1', head('에이전트가 아직 적지 않은 기록', 'clock', ''),
      (o.due ?? []).length ? el('div', { class: 'ag-list' }, o.due.map((x: J) => el('div', { class: 'ag-li' }, dot('watch'), el('span', {}, el('strong', {}, x.text), x.since ? el('small', {}, `${day(x.since)} 부터`) : null))))
        : empty('적어야 하는데 안 적은 것이 없어요.')),
    tile('w1 h1', head('지켜야 할 한도', 'lock', 'red'),
      (o.boundaries ?? []).length ? el('div', { class: 'ag-list' }, o.boundaries.map((x: J) => el('div', { class: 'ag-li' }, dot('bad'), el('span', {}, el('strong', {}, x.statement)))))
        : empty('정해 둔 한도가 없어요.')));
}

/** 앱에서 맡은 일(#6744 — 증류 업무처럼)과 맡기로 정한 예약 작업(#6830). 누르면 그 일을 고치는 화면으로 간다. 맡은 일이 없으면 그리지 않는다. */
function dutyTile(o: J): HTMLElement | null {
  const duties: J[] = o.duties ?? [], on = duties.filter((d) => d.on), paused = o.agent.stage === 'paused';
  if (!duties.length) return null;
  const jobs = duties.every((d) => String(d.key).startsWith('cron:'));   // 예약 작업뿐이면 기다리는 자료가 없다
  return tile('w3 duties', head('맡은 업무', 'layers', 'mint', on.length === duties.length ? `${on.length}개` : `${duties.length}개 가운데 ${on.length}개 켜짐`),
    el('p', { class: 'ag-mute' }, jobs ? (paused ? '에이전트가 멈춰 있어 예약 작업을 실행하지 않아요. 다시 일하게 하면 다음 예약 시각부터 실행해요.' : '에이전트를 멈추면 예약 작업도 실행하지 않아요.')
      : paused ? '에이전트가 멈춰 있어 업무도 기다리고 있어요. 다시 일하게 하면 쌓인 자료부터 이어서 해요.' : '에이전트를 멈추면 업무도 멈추고, 자료는 사라지지 않고 기다려요.'),
    el('div', { class: 'ag-list cols' }, [...on, ...duties.filter((d) => !d.on)].map((d) => {
      const body = [dot(!d.on ? 'off' : paused || d.stopped ? 'watch' : 'live'), el('span', {}, el('strong', {}, d.label), el('small', {}, [d.note, d.stopped ?? (!d.on ? '꺼짐' : paused ? '기다리는 중' : '켜짐')].filter(Boolean).join(' · ')))];
      return d.href ? el('a', { class: 'ag-li', href: d.href }, body) : el('div', { class: 'ag-li' }, body);
    })));
}

function tabGoal(o: J): HTMLElement {
  const goals: J[] = o.goals ?? [];
  if (!goals.length) return el('div', { class: 'ag-grid' }, tile('w3', empty('아직 맡은 목적이 없어요. 목적은 사람이 제안하고, 에이전트는 이 목적이 맞는지 이의를 낼 수 있어요.')));
  return el('div', { class: 'ag-grid' }, goals.flatMap((g: J) => [
    tile('w3 goal', el('div', { class: 'ag-goal' }, el('small', {}, `목적 · ${day(g.period?.[0])} ~ ${day(g.period?.[1])}`), el('h2', {}, g.statement), g.criteria_md ? el('p', {}, el('b', {}, '잘했다고 볼 기준 '), g.criteria_md) : null)),
    ...(g.measures ?? []).map((m: Measure) => tile('w1 h1', measureBlock(m, false))),
    (o.boundaries ?? []).length ? tile('w1 h1', head('지켜야 할 한도', 'lock', 'red'), el('div', { class: 'ag-list' }, o.boundaries.map((b: J) => el('div', { class: 'ag-li' }, dot('bad'), el('span', {}, el('strong', {}, b.statement), b.risk_md ? el('small', {}, b.risk_md) : null))))) : null,
    (g.objections ?? []).length ? tile('w3', head('이 목적에 대한 이의', 'quote', 'violet'), el('div', { class: 'ag-list' }, g.objections.map((x: J) => el('div', { class: 'ag-li' }, dot(x.status === 'applied' ? 'live' : x.status === 'rejected' ? 'off' : 'watch'),
      el('span', {}, el('strong', {}, x.reason), el('small', {}, `${who(x.proposed_by)} · ${day(x.created_at)} · ${x.status === 'applied' ? `받아들임${x.decision_note ? `: ${x.decision_note}` : ''}` : x.status === 'rejected' ? `받아들이지 않음: ${x.decision_note ?? ''}` : '판정 대기'}`)))))) : null,
  ]));
}

function tabWork(o: J, openD: (id: number) => void): HTMLElement {
  const ds: J[] = (o.decisions ?? []).slice().reverse();
  const rights: J[] = (o.rights ?? []).filter((r: J) => r.open);
  const runs: J[] = o.runs ?? [];
  const mayManage = hasScope('admin') || (!!meId() && o.agent.sponsor === meId());
  return el('div', { class: 'ag-grid' },
    tile('w1 h3', head('실행', 'play', 'mint', runs.length ? `최근 ${runs.length}번` : null), runs.length ? el('div', { class: 'ag-list' }, runs.map(runRow)) : empty('아직 실행한 적이 없어요. [지금 실행]을 누르거나 정해 둔 시간이 되면 실행돼요.')),
    tile('w2 h3', head('결정', 'bolt', 'blue', `${ds.length}건`), ds.length ? el('div', { class: 'ag-rows' }, ds.map((d) => decisionRow(d, openD))) : empty('아직 결정이 없어요.')),
    mayManage ? dutyManager(o.agent.key, o.spec) : null,
    mayManage ? triggerManager(o.agent.key, o.spec) : null,
    tile('w3', head('무엇을 혼자 정하나', 'sliders', ''),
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
    personalMemory(o.agent.key),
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

// ── 설정 ────────────────────────────────────────────────────────────────────────────────────────
//  역할 · 일하는 방식 · 손발 · 리듬 · 책임자 · 단계 · 돌리는 앱. 저장은 에이전트 정의 하나(POST /api/ui/record/agents/define · apply) —
//  책임자 · 관리자면 바로 반영, 아니면 책임자의 판정을 기다린다. 바뀐 칸만 보낸다(model.ts specPatch).
/** 리듬 한 줄 — 켜고 끄기 · 이름 · 때(고르기 쉬운 때 또는 직접) · 할 일 · 지금 상태(다음 때 · 지난번). r 을 그 자리에서 고친다. */
function routineEditor(r: Routine, status: J | null, onChange: () => void, onRemove: () => void): HTMLElement {
  const on = el('input', { type: 'checkbox', class: 'ag-sw', 'aria-label': '켜기' }) as HTMLInputElement;
  on.checked = r.enabled !== false;
  on.addEventListener('change', () => { r.enabled = on.checked; onChange(); });
  const title = el('input', { class: 'ag-in', value: r.title, placeholder: '이름 (예: 아침 확인)', 'aria-label': '리듬 이름', maxlength: '60' }) as HTMLInputElement;
  title.addEventListener('input', () => { r.title = title.value; onChange(); });
  const preset = CRON_PRESETS.some((x) => x.cron === r.cron);
  const when = sel([...CRON_PRESETS.map((x) => ({ value: x.cron, label: x.label })), { value: 'custom', label: '직접 정하기' }], preset ? r.cron : 'custom', '도는 때');
  const cron = el('input', { class: 'ag-in mono', value: r.cron, placeholder: '분 시 일 월 요일 (예: 30 8 * * 1-5)', 'aria-label': '도는 때(cron)' }) as HTMLInputElement;
  const cronHint = el('small', { class: 'ag-rt-c' }, cronLabel(r.cron)) as HTMLElement;
  cron.hidden = preset; cronHint.hidden = preset;
  when.addEventListener('change', () => {
    const custom = when.value === 'custom';
    cron.hidden = !custom; cronHint.hidden = !custom;
    if (!custom) { r.cron = when.value; cron.value = r.cron; }
    else cron.focus();
    edited();
  });
  cron.addEventListener('input', () => { r.cron = cron.value; cronHint.textContent = cronLabel(cron.value); edited(); });
  const task = el('textarea', { class: 'ag-why', rows: '2', placeholder: '그때 할 일 (예: 어제 전환율을 재고, 떨어졌으면 원인을 찾아 결정으로 남긴다)', 'aria-label': '할 일' }, r.task_md) as HTMLTextAreaElement;
  task.addEventListener('input', () => { r.task_md = task.value; edited(); });
  //  부탁한 사람(#6745) — 그 사람의 AI 계정부터 쓴다. 본인만 적을 수 있고, 남이 부탁한 일을 고치면 풀린다(서버 agent-spec.settleAskers 와 같은 규칙).
  const was = { by: r.asked_by ?? null, cron: r.cron, task: r.task_md }, other = !!was.by && was.by !== meId();
  const mine = el('input', { type: 'checkbox' }) as HTMLInputElement, said = el('strong', {}) as HTMLElement, changedBy = el('small', {}) as HTMLElement;
  const drawAsk = (): void => {
    const lost = other && r.asked_by === null && (r.cron !== was.cron || r.task_md !== was.task);
    mine.checked = !!r.asked_by;
    said.textContent = other && !lost && (r.asked_by === was.by || r.asked_by === null) ? `${who(was.by)} 님이 부탁한 일` : '내가 부탁한 일';
    changedBy.textContent = lost ? `${who(was.by)} 님이 부탁한 일을 고쳐서, 저장하면 그 사람의 계정을 쓰지 않아요` : other && r.asked_by === was.by ? `${who(was.by)} 님의 AI 계정부터 써요. 할 일이나 때를 고치면 풀려요` : '내 AI 계정부터 써요';
  };
  //  적힌 적이 없으면 보내지 않는다. 적혀 있던 것을 지울 때만 null 을 보낸다(안 보내면 서버가 그대로 둔다).
  const ask = (by: string | null): void => { r.asked_by = by ?? (was.by ? null : undefined); };
  const same = (): boolean => r.cron === was.cron && r.task_md === was.task;
  const edited = (): void => { if (other) ask(same() ? was.by : r.asked_by === was.by ? null : r.asked_by ?? null); drawAsk(); onChange(); };
  mine.addEventListener('change', () => { ask(!mine.checked ? null : other && same() ? was.by : meId()); drawAsk(); onChange(); });
  drawAsk();
  const del = el('button', { class: 'ag-x', type: 'button', 'aria-label': '이 리듬 빼기', title: '빼기', onclick: onRemove }, icon('x'));
  const st = status
    ? [r.enabled !== false && status.next_at ? `다음 ${whenLabel(status.next_at)}` : r.enabled === false ? '꺼 둠' : null,
      status.last_at ? `지난번 ${whenLabel(status.last_at)} ${status.last_status === 'ok' ? '시작함' : status.last_status === 'skipped' ? '건너뜀' : status.last_status === 'error' ? '고장' : ''}${status.last_note && status.last_status !== 'ok' ? ` — ${status.last_note}` : ''}` : '아직 실행한 적 없음',
      status.stopped ? '연속으로 실패해 멈췄어요. 고쳐서 저장하면 다시 켜져요' : null].filter(Boolean).join(' · ')
    : '저장하면 정한 때부터 돌아요';
  return el('div', { class: `ag-rt${r.enabled === false ? ' off' : ''}` },
    el('div', { class: 'ag-rt-h' }, on, title, when, del), cron, cronHint, task,
    el('label', { class: 'ag-tool ag-rt-a' }, mine, el('span', {}, said, changedBy)),
    el('small', { class: `ag-rt-s${status?.last_status === 'error' || status?.stopped ? ' bad' : ''}` }, st));
}

async function tabSettings(o: J, redraw: () => void): Promise<HTMLElement> {
  const a = o.agent, spec = o.spec ?? {};
  const [people, apps, teamsRes] = await Promise.all([api('/api/ui/dash/members').catch(() => ({ members: [] })), api('/api/ui/apps').catch(() => ({ apps: [] })),
    api('/api/ui/teams').catch(() => ({ teams: [] }))]);
  const teams: J[] = teamsRes?.teams ?? [];
  //  timeout_min(한 번 실행의 시간 상한)은 화면에서 고치지 않지만 지킨다 — 빼면 설정 저장이 그 칸을 지운다(#5827 2단계).
  const routinesOf = (rs: J[]): Routine[] => (rs ?? []).map((r) => ({ key: r.key, title: r.title, cron: r.cron, task_md: r.task_md, enabled: r.enabled !== false,
    ...(typeof r.timeout_min === 'number' ? { timeout_min: r.timeout_min } : {}), ...(typeof r.asked_by === 'string' ? { asked_by: r.asked_by } : {}) }));
  //  요청 관계 — 정하기 전(옛 에이전트)이면 서버가 «모두 + 돌리던 앱» 으로 펼쳐 준다. 그것을 «전» 으로 두어, 고치지 않으면 보내지 않는다.
  const before: SpecLike = { name: a.name, charter_md: a.charter_md, instructions_md: spec.instructions_md, tools: spec.tools ?? null, ...(typeof spec.like_member === 'boolean' ? { like_member: spec.like_member, tools_off: spec.tools_off ?? [] } : {}), routines: routinesOf(spec.routines),
    ...(spec.run ? { model: spec.run.model ?? '', effort: spec.run.effort ?? '', node: spec.run.node ?? '' } : {}), stage: a.stage, sponsor_member: a.sponsor, requesters: (spec.requesters ?? [{ kind: 'all' }]) as Requester[], writes: (spec.writes ?? []) as SpecLike['writes'] };
  const now: SpecLike = { ...before, tools: spec.tools == null ? null : [...spec.tools], routines: routinesOf(spec.routines), requesters: [...(before.requesters ?? [])],
    writes: (before.writes ?? []).map((w) => ({ bridge: w.bridge, places: [...w.places] })) };
  const status: Record<string, J> = Object.fromEntries((spec.routines ?? []).map((r: J) => [r.key, r.status ?? null]));
  const save = el('button', { class: 'ag-btn primary', type: 'button', disabled: 'true' }, '저장') as HTMLButtonElement;
  const changed = el('small', { class: 'ag-save-n' }, '') as HTMLElement;
  const dirty = (): void => { const n = Object.keys(specPatch(before, now)).length; save.disabled = n === 0; changed.textContent = n ? '저장하지 않은 바뀐 것이 있어요' : ''; };

  // 역할
  const name = el('input', { class: 'ag-in', value: a.name, 'aria-label': '이름', maxlength: '60' }) as HTMLInputElement;
  name.addEventListener('input', () => { now.name = name.value; dirty(); });
  const charter = el('textarea', { class: 'ag-why', rows: '3', 'aria-label': '맡은 일' }, a.charter_md ?? '') as HTMLTextAreaElement;
  charter.addEventListener('input', () => { now.charter_md = charter.value; dirty(); });
  const members: J[] = people?.members ?? [];
  const sponsor = sel([...(members.some((m) => m.id === a.sponsor) ? [] : [{ value: a.sponsor, label: who(a.sponsor) }]), ...members.map((m) => ({ value: m.id, label: m.display_name || m.id }))], a.sponsor, '책임자');
  sponsor.addEventListener('change', () => { now.sponsor_member = sponsor.value; dirty(); });
  //  기본 에이전트는 물러나게 할 수 없다(서버도 막는다) — 멈출 수는 있다.
  const stage = sel(['learning', 'probation', 'working', 'paused', ...(a.default ? [] : ['retired'])].map((k) => ({ value: k, label: STAGE_LABEL[k] ?? k })), a.stage, '단계');
  stage.addEventListener('change', () => { now.stage = stage.value; dirty(); });

  // 일하는 방식
  const instr = el('textarea', { class: 'ag-why', rows: '6', 'aria-label': '일하는 방식',
    placeholder: '예) 결정하기 전에 지난 결과를 먼저 본다. 실험은 한 번에 하나. 보고는 세 줄로, 숫자부터.' }, spec.instructions_md ?? '') as HTMLTextAreaElement;
  instr.addEventListener('input', () => { now.instructions_md = instr.value; dirty(); });

  // 요청할 수 있는 사람 · 노출 경고
  const exp = exposureBox(a.key);
  const runnable = ((apps?.apps ?? []) as J[]).filter((x) => x.id !== 'agent-record' && (x.manifest?.permissions?.ai_runs === true || (x.manifest?.permissions?.tools ?? []).includes('app_ai_run')));
  const reqPicker = requesterPicker(now.requesters ?? [], ((people?.members ?? []) as J[]).filter((m) => m?.id), teams, runnable, (next) => { now.requesters = next; dirty(); exp.recount(next, now.writes ?? null); });
  exp.recount(null);

  // 리듬
  const list = el('div', { class: 'ag-rts' }) as HTMLElement;
  const drawRoutines = (): void => {
    replaceKids(list, (now.routines ?? []).map((r) => routineEditor(r, status[r.key] ?? null, dirty, () => { now.routines = (now.routines ?? []).filter((x) => x !== r); drawRoutines(); dirty(); })));
  };
  drawRoutines();
  const add = el('button', { class: 'ag-btn', type: 'button' }, icon('plus'), '리듬 더하기') as HTMLButtonElement;
  add.addEventListener('click', () => {
    if ((now.routines ?? []).length >= 12) { toast('실행 시간은 12개까지 정할 수 있어요.', true); return; }
    now.routines = [...(now.routines ?? []), { key: nextRoutineKey((now.routines ?? []).map((r) => r.key)), title: '', cron: CRON_PRESETS[0].cron, task_md: '', enabled: true }];
    drawRoutines(); dirty();
    (list.lastElementChild?.querySelector('input.ag-in') as HTMLInputElement | null)?.focus();
  });
  const reason = el('input', { class: 'ag-in', placeholder: '바꾸는 이유(선택). 버전 이력에 남아요', 'aria-label': '바꾸는 까닭' }) as HTMLInputElement;
  save.addEventListener('click', async () => {
    const patch = specPatch(before, now);
    if (!Object.keys(patch).length) return;
    //  물러나게 하기는 되돌리기 어렵다 — 리듬이 모두 꺼지고 그 에이전트는 기록을 쓰지 못한다. 한 번 묻는다.
    if (patch.stage === 'retired' && !(await confirmDialog({ title: `${a.name} 에이전트의 일을 끝낼까요?`, danger: true, confirmText: '일 끝내기', cancelText: '취소',
      message: '정해 둔 때가 모두 꺼지고, 이 에이전트는 더 기록을 쓰지 못해요. 지난 기록은 그대로 남아요.' }))) return;
    save.disabled = true;
    try {
      const r = await api('/api/ui/record/agents/define', { method: 'POST', body: JSON.stringify({ key: a.key, ...patch, reason: reason.value.trim() || '「에이전트」 화면에서 설정을 바꿈', apply: true }) });
      toast(r?.status === 'applied' ? '저장했어요. 다음 실행부터 적용돼요' : r?.judge === 'role:admin' ? '관리자가 확정하면 바뀌어요' : `${who(r?.judge)} 님이 확정하면 바뀌어요`);
      redraw();
    } catch (e) { save.disabled = false; toast('저장하지 못했어요. ' + errText(e), true); }
  });

  return el('div', { class: 'ag-set' },
    tile('', head('역할', 'person', ''),
      el('div', { class: 'ag-f-row' }, lab('이름', name), lab('책임자', sponsor), lab('단계', stage)),
      //  기본 에이전트의 역할은 사람의 세션에도 실린다(서버 org/delivery/publish.defaultAgentRole) — 고치기 전에 알 수 있게 적는다.
      lab('맡은 일', charter, a.default ? '구성원의 AI 세션이 시작될 때도 전달돼요. 관리 화면의 공통 문구에 페르소나를 적어 두었으면 그 글이 대신 쓰여요. 이름과 맡은 일을 바꾸면 관리자가 확정해요.' : undefined)),
    tile('', head('요청할 수 있는 사람', 'people', ''), reqPicker, exp.node),
    tile('', head('일하는 방식', 'note', ''), lab('', instr, '실행할 때마다 지시에 포함돼요. 사람이 남긴 피드백은 따로 추가돼요.')),
    handsTile(spec, now, dirty),
    appToolsTile(String(a.key), String(a.name)),
    identityTile(o, teams, redraw),
    grantsTile(o),
    personalUseTile(o),
    accountTile(o),
    runTile(spec, now, dirty),
    gitTile(String(a.key), spec.run),
    appAccountsTile(String(a.key), String(a.name)),
    assetsTile(o),
    outsideTile(o, now, () => { dirty(); exp.recount(now.requesters ?? null, now.writes ?? null); }),
    chatTile(o),
    tile('', head('리듬', 'clock', '', (now.routines ?? []).length ? `${(now.routines ?? []).length}개` : null),
      list,
      el('p', { class: 'ag-mute', say: (now.routines ?? []).length ? '에이전트가 스스로 때를 바꾸거나 켜고 끌 수 있어요. 한 시간에 한 번, 모두 합쳐 하루 24번까지예요. 사람이 끈 리듬은 스스로 켜지 못해요.'
        : '정해 둔 시간이 없으면 [지금 실행]을 누르거나 앱이 부를 때만 실행돼요.' }),
      el('div', {}, add)),
    el('div', { class: 'ag-save' }, reason, changed, save));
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
        p.outcome?.confounders_md ? el('small', {}, `결과에 영향을 준 다른 요인: ${p.outcome.confounders_md}`) : null, p.outcome?.interpretation_md ? el('small', {}, p.outcome.interpretation_md) : null,
        !p.outcome && p.falsify_md ? el('small', {}, p.falsify_md) : null));
  }));
}

function decisionDrawer(d: J, onClose: () => void): HTMLElement {
  return drawer(d.title, `${area(d.area)} · ${WEIGHT_LABEL[d.weight] ?? d.weight} · ${DECISION_STATUS[d.status] ?? d.status}${d.tier ? ` · ${TIER_LABEL[d.tier] ?? d.tier}` : ''}`, onClose,
    d.overridden ? el('div', { class: 'ag-note bad' }, el('strong', {}, `${who(d.approver)}: ${d.status === 'rejected' ? '받아들이지 않음' : '다르게 정함'}`), para(d.override_reason_md)) : null,
    sec('상황', para(d.situation_md)),
    sec('고른 것', para(d.chosen_md), para(d.rationale_md)),
    sec('검토한 선택지', (d.options ?? []).length ? el('div', { class: 'ag-list' }, d.options.map((x: J) => el('div', { class: 'ag-li' }, dot(x.chosen ? 'live' : 'off'), el('span', {}, el('strong', {}, x.label), x.rejected_reason_md ? el('small', {}, `버린 이유: ${x.rejected_reason_md}`) : null)))) : null),
    sec('예상과 결과', predictionList(d.predictions ?? [])),
    sec('근거로 삼은 믿음', (d.beliefs ?? []).length ? el('div', { class: 'ag-list' }, beliefRows(d.beliefs as J[]).map((b: J) => el('div', { class: 'ag-li' }, dot(b.closed_as === 'refuted' ? 'bad' : 'live'),
      el('span', {}, el('strong', {}, b.claim), el('small', {}, b.roles.join(' · ')), b.closed_as ? el('small', {}, `그 뒤 ${CLOSED_LABEL[b.closed_as] ?? b.closed_as}. 지금은 "${b.now_claim ?? ''}"라고 알고 있어요`) : null)))) : null),
    sec('이 결과가 바꾼 것', (d.effects ?? []).length ? el('div', { class: 'ag-list' }, d.effects.map((e: J) => el('div', { class: 'ag-li' }, dot(e.stance === 'refute' ? 'bad' : e.stance === 'support' ? 'live' : 'off'),
      el('span', {}, el('strong', {}, e.body), el('small', {}, `"${e.question}"에 ${STANCE_LABEL[e.stance] ?? e.stance} 근거${e.counted ? '' : '(세지 않음. 이 행동 때문인지 확인할 수 없어서예요)'}`))))) : null),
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
  const [o, inbox, access] = await Promise.all([api(`/api/ui/record/agents/${encodeURIComponent(key)}`), api('/api/ui/record/inbox').catch(() => ({ to_judge: [], others: [] })), loadAccess(key)]);
  const a = o.agent;
  //  권한 요청이 앞이다 — 에이전트가 그 답을 기다리며 멈춰 있다.
  const mine: J[] = [...access.pending.map((x) => ({ kind: 'access', title: x.title })), ...mineFor(inbox, a.key)];
  const tab = TABS.some((t) => t.key === params.get('tab')) ? String(params.get('tab')) : 'overview';
  const base = `#/agents/${encodeURIComponent(key)}`;
  const tabTo = (t: string): void => go(`${base}${t === 'overview' ? '' : `?tab=${t}`}`);
  const openD = (id: number): void => go(`${base}?tab=${tab}&d=${id}`);
  const openB = (id: number): void => go(`${base}?tab=${tab}&b=${id}`);
  const close = (): void => tabTo(tab);
  //  다시 그리기 — 지금 주소 그대로(저장 · 피드백 · 깨우기 뒤 새 값을 읽는다).
  const redraw = (): void => { if (shellCenter) void renderAgentsApp(shellCenter, ['agents', encodeURIComponent(key)], new URLSearchParams(location.hash.split('?')[1] ?? '')); };
  const body = tab === 'goal' ? tabGoal(o) : tab === 'work' ? tabWork(o, openD) : tab === 'result' ? tabResult(o) : tab === 'growth' ? tabGrowth(o, openB)
    : tab === 'settings' ? await tabSettings(o, redraw) : tabOverview(o, mine, openD, redraw);
  //  지금 깨우기 — 책임자 · 관리자에게만(서버도 같은 규칙). 멈춤 · 물러남은 깨우지 않는다.
  const canWake = (hasScope('admin') || a.sponsor === meId()) && RUNNING_STAGES.has(a.stage);
  const wakeBtn = canWake ? el('button', { class: 'ag-btn primary', type: 'button' }, icon('play'), '지금 실행') as HTMLButtonElement : null;
  wakeBtn?.addEventListener('click', () => void wake(wakeBtn, a.key, '', () => (tab === 'work' ? redraw() : tabTo('work'))));
  const d = params.get('d') ? (o.decisions ?? []).find((x: J) => String(x.id) === params.get('d')) : null;
  const b = params.get('b') ? (o.beliefs ?? []).find((x: J) => String(x.id) === params.get('b')) : null;
  replaceKids(host,
    el('header', { class: 'ag-top one' },
      el('a', { class: 'ag-back', href: '#/agents', 'aria-label': '에이전트 목록' }, icon('chevL')),
      el('span', { class: 'ag-ava' }, initial(a.name)),
      el('div', {}, el('h1', {}, a.name, a.default ? chip('기본') : null, stageChip(a.stage)), el('p', {}, a.charter_md ?? '')),
      a.sponsor ? el('span', { class: 'ag-sponsor' }, personFace(a.sponsor, 'ag-face', personDisplayName(a.sponsor)), el('small', {}, `${who(a.sponsor)} 책임`)) : null,
      wakeBtn),
    nowBand(o, mine, tabTo),
    el('nav', { class: 'ag-tabs', role: 'tablist' }, TABS.map((t) => el('button', { class: t.key === tab ? 'on' : '', type: 'button', role: 'tab', 'aria-selected': String(t.key === tab), onclick: () => tabTo(t.key) }, t.label))),
    body,
    d ? decisionDrawer(d, close) : b ? beliefDrawer(b, close) : null);
}

// ── 판정함 ──────────────────────────────────────────────────────────────────────────────────────
/**
 * (#6107) 관리자 세션의 바로 확정 — 관리자에게만 판정함 맨 위에 그 스위치를 둔다. 켜면 관리자가 대화 세션에 시킨 변경이 이 판정함을 거치지 않고 반영된다.
 *  세션 · 앱의 자격으로는 못 바꾼다(서버 capabilities/record-switch — 사람의 화면에서 온 요청만 받는다). 자기 업무와 호출 규칙의 권한은 별도로 판단한다.
 */
function sessionApplyCard(redraw: () => void): HTMLElement | null {
  if (!hasScope('admin')) return null;
  const on = featureOn('record_session_apply');
  const btn = el('button', { class: on ? 'ag-btn' : 'ag-btn primary', type: 'button' }, on ? '끄기' : '켜기') as HTMLButtonElement;
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    try {
      const r = await api('/api/ui/org/record-session-apply', { method: 'POST', body: JSON.stringify({ enabled: !on }) });
      if (state.me) (state.me as Record<string, unknown>).record_session_apply = r?.enabled === true;
      toast(r?.enabled === true ? '관리자 세션의 바로 확정을 켰어요' : '관리자 세션의 바로 확정을 껐어요');
      redraw();
    } catch (e) {
      btn.disabled = false;
      toast('설정을 바꾸지 못했어요. ' + String((e as Error)?.message || e), true);
    }
  });
  return el('article', { class: 'ag-judge ag-session-apply' },
    el('h3', {}, `관리자 세션의 바로 확정 · ${on ? '켜짐' : '꺼짐'}`),
    el('p', { class: 'ag-mute' }, `${on ? '' : '켜면 '}관리자가 대화 세션에서 시킨 에이전트, 목적, 지표 변경이 승인 없이 바로 반영돼요. 이 설정을 꺼도 에이전트는 기본적으로 자기 업무와 호출 규칙을 직접 바꿀 수 있어요.`),
    el('div', { class: 'ag-judge-f' }, btn));
}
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
  const why = field('반려하는 이유예요. 다음 판단에 참고해요');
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
    more.push(para(d.chosen_md), (d.predictions ?? []).filter((p: Prediction) => p.kind !== 'none').map((p: Prediction) => el('p', { class: 'ag-mute' }, `예상: ${predictionText(p)}${p.falsify_md ? ` · ${p.falsify_md}` : ''}`)), d.revert_md ? el('p', { class: 'ag-mute' }, `되돌리는 방법: ${d.revert_md}`) : null);
  } else if (dt.candidate) {
    //  믿음 — 무엇을 받아들이는지(머리)와, 지금 믿는 것이 어떻게 되는지 · 근거를 나란히.
    more.push(dt.current ? el('p', {}, `지금 "${dt.current.claim ?? '모름'}"라고 알고 있는 것은 ${CLOSE_AS_LABEL[dt.close_current_as] ?? '닫아요'}.`) : el('p', {}, '아직 받아들인 답이 없는 질문이에요.'),
      (dt.evidence ?? []).map((e: J) => el('p', { class: 'ag-mute' }, `${STANCE_LABEL[e.stance] ?? e.stance} 근거: ${e.body}`)));
  } else if (x.effect && x.effect !== title) more.push(el('p', {}, x.effect));
  if (dt.basis_md) more.push(el('p', { class: 'ag-mute' }, dt.basis_md));
  //  #5827 1단계 — 에이전트 변경안(요청 관계 · 책임자가 바뀜)은 판정하는 사람에게 노출 경고를 보인다(대표 결정 — 판정 카드에서도 · 격리 리뷰 R4 F1).
  //   판정함 목록은 사람마다 세지 않는다(무겁다) — 카드가 그 한 장을 늦게 읽는다.
  const exp = el('div', { class: 'ag-exp ag-mute', 'aria-live': 'polite' }) as HTMLElement;
  exp.hidden = true;
  if (x.kind === 'agent_change' && (Array.isArray(dt.patch?.requesters) || Array.isArray(dt.patch?.writes) || typeof dt.patch?.sponsor_member === 'string')) {
    void api(`/api/ui/record/changes/${encodeURIComponent(String(x.id))}`).then((full: J) => {
      const ex = full?.detail?.exposure as ExposureLike | undefined;
      if (!ex) return;
      const e = exposureLines(ex);
      exp.className = `ag-exp ${e.tone === 'warn' ? 'ag-warn' : 'ag-mute'}`;
      replaceKids(exp, [el('strong', {}, `이 변경을 승인하면: ${e.head}`), ...e.lines.map((l) => el('small', { say: l }))]);
      exp.hidden = false;
    }).catch(() => { /* 노출을 못 세도 판정은 그대로 한다 */ });
  }
  more.push(exp);
  return el('article', { class: 'ag-judge' },
    //  사람이 대화에서 에이전트로 낸 변경안은 그 사람을 함께 보인다(#5827 4단계 격리 리뷰 R1 F2).
    cardHead(x.kind_label ?? x.kind, x.agent_name ? (x.steered_by ? `${x.agent_name} · ${who(x.steered_by)} 님의 대화 세션` : x.agent_name) : who(x.proposed_by), x.created),
    dt.candidate && dt.question ? el('small', {}, dt.question) : null,
    el('h3', {}, title), ...more,
    x.reason ? el('p', { class: 'ag-mute' }, `이유: ${x.reason}`) : null,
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
    qd?.current ? el('p', { class: 'ag-mute' }, `지금 알고 있는 것: ${qd.current.state === 'unknown' ? '모름' : `«${qd.current.claim}»`}`) : null,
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
    m?.concept_md ? el('p', {}, `재려는 것: ${m.concept_md}`) : null,
    m?.change_note ? el('p', { class: 'ag-mute' }, `바꾼 이유: ${m.change_note}`) : null,
    m?.how_md ? el('p', { class: 'ag-pre' }, m.how_md) : null,
    m?.query_sql ? el('pre', { class: 'ag-code' }, m.query_sql) : null,
    el('p', { class: 'ag-mute' }, '이 계산법이 재려는 것을 그대로 재는지 봐 주세요.'),
    el('div', { class: 'ag-judge-f' }, ok));
}

async function renderInbox(host: HTMLElement): Promise<void> {
  const redraw = (): void => { void renderInbox(host); };
  const [inbox, access] = await Promise.all([api('/api/ui/record/inbox'), loadAccess()]);
  const tj: J[] = inbox?.to_judge ?? [], others: J[] = inbox?.others ?? [];
  const cards = [
    //  권한 요청이 맨 앞이다 — 에이전트가 그 답을 기다리며 멈춰 있고, 기한이 지나면 사라진다.
    ...access.pending.map((x) => accessCard(x, redraw)),
    ...tj.map((x) => judgeCard(x, redraw)),
    //  재료(번호)가 실리지 않은 줄 — 가리키는 것이 그사이 없어졌거나 내가 볼 수 없는 목적의 것 — 은 글만 보인다(누를 것이 없다).
    ...others.map((x) => (!x.id ? el('article', { class: 'ag-judge' }, cardHead(DUE_LABEL[x.kind] ?? x.kind, '', x.since), el('h3', {}, x.title ?? x.text))
      : x.kind === 'post_review' ? assessCard(x, redraw) : x.kind === 'question' ? questionCard(x, redraw) : x.kind === 'review_confirm' ? confirmCard(x, redraw) : x.kind === 'def_audit' ? auditCard(x, redraw)
        : el('article', { class: 'ag-judge' }, cardHead(DUE_LABEL[x.kind] ?? x.kind, '', x.since), el('h3', {}, x.title ?? x.text)))),
  ];
  replaceKids(host,
    el('header', { class: 'ag-top one' }, el('a', { class: 'ag-back', href: '#/agents', 'aria-label': '에이전트 목록' }, icon('chevL')),
      el('div', {}, el('h1', {}, '승인 요청'), el('p', {}, cards.length ? `${cards.length}건이 나를 기다려요` : '승인, 반려, 평가를 여기에서 해요'))),
    sessionApplyCard(redraw),
    hasScope('admin') ? leaderManager() : null,
    cards.length ? el('div', { class: 'ag-judges' }, cards)
      : el('div', { class: 'ag-blank' }, el('span', { class: 'ag-ava big' }, icon('check')), el('h2', {}, '기다리는 것이 없어요'), el('p', {}, '에이전트가 승인을 구하거나 물어볼 것이 생기면 여기 올라와요.')),
    access.grants.length ? el('section', { class: 'ag-sect ag-grants' }, el('h2', { class: 'ag-sh' }, '지금 열려 있는 허용', el('small', {}, String(access.grants.length))),
      tile('', el('p', { class: 'ag-mute' }, '이번 일이나 한 대화에만 허용한 것이에요. 취소하면 다음 도구 호출부터 쓸 수 없어요.'), grantList(access.grants, redraw, true))) : null);
}

// ── 들머리 ──────────────────────────────────────────────────────────────────────────────────────
/** `#/agents…` 를 그린다. segs = 해시를 `/` 로 가른 것(segs[0] = 'agents'). 늦게 도착한 응답이 새 화면을 덮지 않게 그리기마다 번호를 센다. */
let seq = 0;
let shellCenter: HTMLElement | null = null;
export async function renderAgentsApp(center: HTMLElement, segs: string[], params: URLSearchParams): Promise<void> {
  const mine = ++seq;
  shellCenter = center;
  let page = center.querySelector(':scope > .ag-page') as HTMLElement | null;
  if (!page) { page = el('div', { class: 'ag-page ds3' }) as HTMLElement; replaceKids(center, page); }
  const stage = el('div', { class: 'ag-wrap' }) as HTMLElement;
  //  에이전트 기록이 꺼진 워크스페이스(기본) — 기록을 부르지 않는다(주소가 없다 · 404). 주소로 들어온 사람에게 왜 비어 있는지만 말한다.
  if (!featureOn('agent_record')) {
    replaceKids(stage, el('div', { class: 'ag-blank' }, el('h2', {}, '이 워크스페이스는 에이전트를 꺼 두었어요'),
      el('p', {}, '관리자가 다시 켜면 쓸 수 있어요. 앞서 남긴 기록은 그대로 있어요.'), el('a', { class: 'ag-btn', href: '#/' }, '홈으로')));
    replaceKids(page, stage);
    return;
  }
  try {
    const s1 = segs[1] ? decodeURIComponent(segs[1]) : '';
    if (!s1) await renderList(stage, params);
    else if (s1 === 'inbox') await renderInbox(stage);
    else await renderAgent(stage, s1, params);
  } catch (e) {
    replaceKids(stage, el('div', { class: 'ag-blank' }, el('h2', {}, '불러오지 못했어요'), el('p', { say: errText(e) }), el('a', { class: 'ag-btn', href: '#/agents' }, '목록으로')));
  }
  if (mine !== seq) return;
  replaceKids(page, stage);
  //  서랍이 열려 있으면 초점을 서랍에 둔다 — Esc 가 바로 닫고, 화면 낭독기가 서랍부터 읽는다(붙은 뒤라야 초점이 간다).
  (page.querySelector('.ag-drawer') as HTMLElement | null)?.focus({ preventScroll: true });
}
/** 셸이 그 칸을 다른 화면에 내주거나 창을 닫았다 — 아직 오는 응답과 다시 그리기를 버린다. */
export function leaveAgents(center: HTMLElement): void { if (shellCenter === center) { shellCenter = null; seq++; } }
