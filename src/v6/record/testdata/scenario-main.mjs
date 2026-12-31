// =====================================================================
// 시나리오 1 — «이번 분기 전환율을 5% 올린다»를 맡은 에이전트의 석 달을 «도구 호출만으로» 다시 돌린다.
//  표에 손대지 않고 도구 호출만으로 만든다(record-scenarios.pg-test.mjs 가 실제 Postgres 위에서 돌린다).
//  믿음과 원칙은 새로 쓰는 도구가 없다 — 옛 판이 남긴 것을 심고(h.old · old-records.mjs), 판정과 읽기는 도구로 한다.
//  부르는 쪽: 사람이 화면에서(web) · 에이전트의 자율 실행(job) · 사람과 대화하는 세션(chat) · 정기 작업(sys)
// =====================================================================
export const T = (d, h = 9) => `${d}T${String(h).padStart(2, '0')}:00:00Z`;
export const who = {
  growth: (now) => ({ surface: 'web', member: 'm-growth', now }),
  ceo: (now) => ({ surface: 'web', member: 'm-ceo', admin: true, now }),
  sales: (now) => ({ surface: 'web', member: 'm-sales', now }),
  job: (now, extra = {}) => ({ surface: 'mcp', member: 'm-growth', agent: 'conversion', agent_job_id: 9001, now, ...extra }),
  chat: (member, now, session_id, extra = {}) => ({ surface: 'mcp', member, admin: member === 'm-ceo', agent: 'conversion', session_id, now, ...extra }),
  sys: (now) => ({ surface: 'system', member: null, now }),
};

export async function main(h) {
  const { call, blocked, check, snap, sql, old } = h;
  const ids = {};

  // ── 0. 코어에 이미 있는 것(분류축 · 팀 · 자료 · 프로젝트). 프로필(okr)은 처음 쓰일 때 서비스가 심는다 ──
  await sql(`
    INSERT INTO category (id, key, name) VALUES (1, 'conversion', '전환');
    INSERT INTO team (id, key, name) VALUES (1, 'growth', '그로스');
    INSERT INTO source (id, name, kind, title, body_md) VALUES
      (1, 'interview-2026-10-payment', 'other', '고객 인터뷰 메모(10월)', '카드 번호를 넣으라는 화면에서 그만뒀다는 응답이 8명 가운데 5명'),
      (2, 'slack-sales-discount', 'slack', '영업 채널 스레드', '할인 요청은 대부분 연간 결제 문의에서 나온다');
    INSERT INTO source (id, name, kind, title, body_md, visibility) VALUES (3, 'exec-pricing-memo', 'other', '경영진 가격 메모', '내년 가격 인상 검토', 'members');
    INSERT INTO source_member (source_id, subject_kind, member_id) VALUES (3, 'member', 'm-ceo');
    INSERT INTO project (id, level, name) VALUES (100, 'project', '카드 등록 시점 실험');
    INSERT INTO project (id, level, parent_id, name, status) VALUES (101, 'task', 100, '목적에 대한 이의 검토', 'todo');
    -- 번호를 정해 넣었으므로 순번을 맞춘다(뒤에 서비스가 이 표에 넣는 행이 같은 번호를 받지 않게)
    SELECT setval(pg_get_serial_sequence('category','id'), (SELECT max(id) FROM category));
    SELECT setval(pg_get_serial_sequence('team','id'), (SELECT max(id) FROM team));
    SELECT setval(pg_get_serial_sequence('source','id'), (SELECT max(id) FROM source));
    SELECT setval(pg_get_serial_sequence('project','id'), (SELECT max(id) FROM project));
  `);

  // ── 1. 에이전트 ──
  let r = await call(who.ceo(T('2026-11-28')), 'agent_define', { key: 'conversion', name: '전환 담당', sponsor_member: 'm-growth', stage: 'probation', charter_md: '유료 전환을 책임진다', reason: '전환을 맡을 주체를 둔다', apply: true });
  check('에이전트가 만들어졌다(사람이 화면에서 바로 확정)', r.status === 'applied' && r.agent_id);

  // ── 2. 지표 둘 → 사람이 목적을 제안 → 에이전트가 이의 → 사람이 받아들임 ──
  await call(who.growth(T('2026-11-30', 8)), 'metric_define', { key: 'paid_conversion', label: '유료 전환율', unit: '%', concept_md: '체험을 시작한 고객 가운데 돈을 내는 고객이 된 비율',
    def: { kind: 'numeric', source: 'product-db', query_sql: 'SELECT 100.0 * paid / trials FROM weekly_funnel', grain: 'week', measured_by: 'system', change_note: '처음 정함: 결제 수 ÷ 체험 시작 수' } });
  await call(who.growth(T('2026-11-30', 8)), 'metric_define', { key: 'refund_30d', label: '30일 안 환불율', unit: '%', concept_md: '결제한 고객 가운데 30일 안에 환불한 비율',
    def: { kind: 'numeric', source: 'product-db', query_sql: 'SELECT 100.0 * refunds / paid FROM weekly_funnel', grain: 'week', measured_by: 'system' } });
  r = await call(who.growth(T('2026-11-30')), 'goal_propose', { statement: '이번 분기 유료 전환율을 5% 올린다', criteria_md: '유료 전환율이 기준선보다 5% 높다', rationale_md: '체험 유입에 비해 매출이 느리게 는다',
    expectation: 'committed', owner: { agent: 'conversion' }, profile: 'okr', kind: 'objective', period_start: '2027-01-01', period_end: '2027-03-31',
    measures: [{ metric: 'paid_conversion', role: 'primary', proxy_rationale_md: '«돈을 내는 고객이 는다»에 가장 가까운 숫자다. 다만 할인으로도 오른다', baseline: 3.10, target: 3.26, direction: 'up', due_on: '2027-03-31',
      target_rule_md: '분기 안에는 고치지 않는다. 계산법이 바뀌면 기준선부터 다시 잡는다' }], reason: '이번 분기에 전환을 올린다' });
  ids.goal = r.goal_id; ids.crGoal = r.change_request_id;
  check('목적이 제안 상태로 들어갔고, 서버가 «나빠지면 안 되는 지표가 없다»를 알려 줬다', r.status === 'proposed' && r.hints.some((x) => x.includes('guardrail')));

  const chat0 = who.chat('m-growth', T('2026-11-30', 14), 'box-goal-1130');
  const b0 = await call(chat0, 'agent_brief', {});
  check('에이전트가 깨어나 받은 글에 제안된 목적이 있다', b0.goals.length === 1 && b0.goals[0].status === 'proposed');
  r = await call(chat0, 'goal_propose', { goal_id: ids.goal, intent: 'objection', statement: '이번 분기 유료 전환을 늘리되 30일 안 환불이 늘지 않게 한다',
    criteria_md: '유료 전환율이 기준선보다 5% 높고, 30일 안 환불율이 기준선을 넘지 않는다',
    measures_add: [{ metric: 'refund_30d', role: 'guardrail', proxy_rationale_md: '전환을 할인으로 올리면 이 숫자가 나빠진다', baseline: 4.00, high: 4.00, direction: 'hold', due_on: '2027-03-31' }],
    reason: '전환율만 목표로 두면 할인으로 올릴 수 있고 그때 환불이 는다. 남는 고객을 같이 봐야 한다', task_id: 101 });
  ids.crObjection = r.change_request_id;
  check('에이전트의 이의는 변경안으로 남고 판정 주체는 책임자다', r.status === 'proposed' && r.judge === 'm-growth');
  await blocked(chat0, 'change_review', { id: ids.crObjection, action: 'approve' }, 'human_only', '에이전트가 자기 변경안을 스스로 승인하려 한다');
  await blocked(who.chat('m-growth', T('2026-11-30', 15), 'box-goal-1130', { agent: null }), 'change_review', { id: ids.crObjection, action: 'approve' }, 'human_only', '세션의 AI 가 구성원 이름으로 승인하려 한다');

  let inbox = await call(who.growth(T('2026-12-01')), 'record_inbox', {});
  check('책임자의 판정함에 두 건(처음 제안 · 이의)이 있다', inbox.to_judge.length === 2 && inbox.to_judge.some((x) => x.kind === 'goal_objection' && x.effect.includes('목적 문장')));
  r = await call(who.growth(T('2026-12-01')), 'change_review', { id: ids.crObjection, action: 'approve', note: '맞다. 환불을 같이 본다' });
  check('이의를 받아들이면 목적이 고쳐진 채 진행 상태가 되고 판이 하나 오른다', r.status === 'applied' && r.release_id > 0);
  let g = await call(who.growth(T('2026-12-01')), 'goal_get', { id: ids.goal });
  check('목적 문장이 고쳐졌고 지표는 둘(주 지표 · 가드레일)이다', g.status === 'active' && g.statement.includes('환불') && g.measures.length === 2 && g.measures[1].role === 'guardrail' && g.measures[1].high === 4);
  check('처음 제안의 변경안은 저절로 닫혔다', g.history.find((x) => x.id === ids.crGoal).status === 'withdrawn');

  // ── 3. 에이전트가 지표 하나를 더 등록 · 사람이 경계와 결정권을 정함 ──
  await call(who.job(T('2026-12-01', 10)), 'metric_define', { key: 'card_step_dropoff', label: '카드 등록 단계 이탈율', unit: '%', concept_md: '카드 등록 화면에 온 고객 가운데 등록하지 않고 나간 비율',
    def: { kind: 'numeric', source: 'product-db', query_sql: 'SELECT 100.0 * left_at_card / reached_card FROM weekly_funnel', grain: 'week', measured_by: 'system' } });
  await call(who.ceo(T('2026-12-01', 11)), 'boundary_propose', { agent: 'conversion', add: [{ goal_id: ids.goal, statement: '고객 동의 없이 요금제나 결제 금액을 바꾸지 않는다', risk_md: '신뢰를 잃는다 · 환불 · 법적 문제' }], reason: '가격 신뢰를 지킨다', apply: true });
  for (const x of [
    { area: 'onboarding_copy', tier: 'sole', basis_md: '되돌리기 쉽고 결과를 바로 잴 수 있다' },
    { area: 'experiment', tier: 'post_review', monitor: 'm-growth', limits: { traffic_share: 0.2 }, basis_md: '결과를 잴 수 있지만 고객 일부에 영향이 간다. 결과는 그로스 담당이 본다' },
    { area: 'belief_adopt', tier: 'pre_approval', ratifier: 'm-growth', basis_md: '수습 기간에는 믿음의 채택을 사람이 판정한다' },
  ]) await call(who.growth(T('2026-12-01', 12)), 'right_propose', { agent: 'conversion', ...x, reason: '처음 정하는 결정권', apply: true });
  r = await call(who.ceo(T('2026-12-01', 13)), 'right_propose', { agent: 'conversion', area: 'pricing', tier: 'pre_approval', ratifier: 'm-ceo', basis_md: '가격 신뢰와 영업 계약에 닿는다. 에이전트는 영업 맥락을 모른다', reason: '처음 정하는 결정권', apply: true });
  ids.rightPricing = r.right_id;

  // ── 4. 옛 믿음: 옛 판이 낸 후보가 판정을 기다리다가 사람이 채택한다 ──
  r = await old.belief(who.job(T('2026-12-03')), { slot: { question: '결제 전환을 가장 크게 깎는 단계는 어디인가', kind: 'causal', scope_md: '체험을 시작한 개인 고객', category_id: 1, metric: 'paid_conversion' },
    claim: '카드 등록 단계에서 가장 많이 나간다', confidence: 0.5, origin: 'source_extract', origin_ref: 'source:1',
    evidence: [{ kind: 'excerpt', stance: 'support', body: '카드 번호를 넣으라는 화면에서 그만뒀다는 응답이 8명 가운데 5명', source_id: 1, stated_on: '2026-10-20' }],
    reason: '인터뷰 8명 가운데 5명이 같은 화면을 말했다. 표본이 작아 확신은 0.5 로 둔다' });
  ids.belief1 = r.belief_id; ids.crBelief1 = r.change_request_id;
  let cq = await call(who.growth(T('2026-12-04')), 'change_get', { id: ids.crBelief1 });
  check('옛 판이 낸 믿음의 후보는 사전 승인 층이라 사람을 기다린다', cq.status === 'proposed' && cq.judge === 'm-growth');
  r = await call(who.growth(T('2026-12-05')), 'change_review', { id: ids.crBelief1, action: 'approve' });
  ids.v1 = r.belief_version_id;
  check('채택되면 판이 생긴다', r.status === 'applied' && ids.v1);
  await blocked(who.job(T('2026-12-05', 9)), 'metric_propose', { intent: 'link', add: [{ from: 'card_step_dropoff', to: 'paid_conversion', kind: 'hypothesis' }], reason: '근거 없이 잇는다' }, 'incomplete', '근거를 적지 않고 지표 사이의 가설을 이으려 한다');
  const link = { intent: 'link', add: [{ from: 'card_step_dropoff', to: 'paid_conversion', kind: 'hypothesis', basis_md: '인터뷰 8명 가운데 5명이 카드 등록 화면에서 그만뒀다고 답했다', expected_lag_days: 14 }, { from: 'paid_conversion', to: 'refund_30d', kind: 'paired' }],
    reason: '카드 단계 이탈이 줄면 전환이 오른다는 가설 · 전환과 환불은 짝으로 본다', op_key: 'job-9001:link-1' };
  r = await call(who.job(T('2026-12-05', 10)), 'metric_propose', link);
  const again = await call(who.job(T('2026-12-05', 11)), 'metric_propose', { ...link, reason: '재시도' });
  check('같은 열쇠로 다시 부르면 처음의 응답을 돌려주고 새로 쓰지 않는다', again.replayed === true && again.change_request_id === r.change_request_id);
  await call(who.growth(T('2026-12-05', 11)), 'change_review', { id: r.change_request_id, action: 'approve' });

  // ── 5. 관측 — 시스템이 잰다. 에이전트는 자기 지표의 값을 적지 못한다 ──
  await call(who.sys(T('2026-12-01', 23)), 'metric_point_record', { metric: 'paid_conversion', points: [{ at: T('2026-12-01', 0), value: 3.10, variation: 'routine' }] });
  await blocked(who.job(T('2026-12-06')), 'metric_point_record', { metric: 'paid_conversion', points: [{ at: T('2026-12-06', 0), value: 3.9 }] }, 'not_measurer', '에이전트가 시스템이 재는 자기 지표의 값을 적으려 한다');

  // ── 6. 결정 1: 실험(사후 검증 층) ──
  const job1 = who.job(T('2026-12-08'), { session_reads: [{ how: 'injected', knowledge_name: 'record-goal-1' }, { how: 'searched', ref_kind: 'source', source_id: 1, query: '카드 등록 이탈', rank: 1 }] });
  const e1 = await blocked(job1, 'decision_record', { state: 'final', area: 'experiment', title: '카드 등록을 체험이 끝날 때로 미룬다',
    options: [{ label: '카드 등록을 체험이 끝나기 3일 전으로 미룬다', chosen: true }, { label: '카드 등록 화면의 문구만 고친다' }, { label: '첫 달 할인을 준다' }] }, 'incomplete', '빠진 것이 있는 결정을 정하려 한다');
  check('빠진 것을 한 번에 전부 알려 준다(상황 · 이유 · 근거의 종류 · 버린 이유 둘 · 예상)', e1.extra.missing.length === 6);
  r = await call(job1, 'decision_record', { state: 'final', area: 'experiment', weight: 'significant', title: '카드 등록을 체험이 끝날 때로 미룬다',
    situation_md: '전환율 3.10%. 인터뷰에서 카드 등록 화면 이탈이 가장 많이 나왔다',
    rationale_md: '카드 등록 단계가 전환을 가장 크게 깎는다는 믿음에 기댄다', rationale_basis: 'data', revert_md: '설정 값 하나를 되돌리면 원래 흐름으로 돌아간다',
    options: [{ label: '카드 등록을 체험이 끝나기 3일 전으로 미룬다', description_md: '체험을 시작할 때 카드 등록을 받지 않고, 체험이 끝나기 3일 전에 받는다(유입의 20%)', chosen: true },
      { label: '카드 등록 화면의 문구만 고친다', rejected_reason_md: '이탈의 까닭이 문구가 아니라 «지금 카드를 내야 한다»는 부담이라는 응답이 많았다' },
      { label: '첫 달 할인을 준다', rejected_reason_md: '가격을 건드리는 결정은 사전 승인 유형이고, 환불 가드레일을 나쁘게 할 수 있다' }],
    predictions: [{ kind: 'numeric', metric: 'paid_conversion', low: 3.25, high: 3.50, due_at: T('2026-12-29'), confidence: 0.6, falsify_md: '3주 뒤 실험 집단의 전환율이 3.15 아래면 틀린 것으로 본다' },
      { kind: 'signal', signal_md: '체험이 끝나기 직전에 결제 방법을 묻는 고객 문의가 는다', due_at: T('2026-12-29'), confidence: 0.5 }],
    refs: [{ ref_kind: 'metric_def', metric: 'paid_conversion' }], project_ids: [100] });
  ids.d1 = r.decision_id;
  await old.decisionBeliefs(ids.d1, [{ belief_id: ids.belief1, role: 'assumed' }, { belief_id: ids.belief1, role: 'tested', note: '이 결정의 결과가 이 판을 시험한다' }]);
  check('결정권 표가 층을 정했다(실험 = 사후 검증 → 바로 정해지고 감시 주체가 뒤에 본다)', r.status === 'decided' && r.tier === 'post_review' && r.monitor === 'm-growth');
  check('정하는 순간 넘으면 안 되는 선을 다시 보여 주고, 가드레일에 예상이 없다는 것을 알려 준다',
    r.check.boundaries.length === 1 && r.hints.some((x) => x.includes('30일 안 환불율')));
  let d = await call(job1, 'decision_get', { id: ids.d1 });
  ids.p1 = d.predictions[0].id; ids.p2 = d.predictions[1].id; ids.def1 = d.predictions[0].metric_def_id;
  check('서버가 채운 것: 그때의 판 번호 · 쓴 결정권 · 그때의 계산법 · 믿음의 그때 판 · 작업 번호 · 작업 기록 · 본 것 3건',
    d.release_id > 0 && d.right_id > 0 && ids.def1 > 0 && d.beliefs.every((b) => b.version_id === ids.v1) && d.agent_job_id === 9001 && d.activity_id > 0 && d.refs.length === 3 && d.refs.some((x) => x.how === 'injected'));
  await blocked(job1, 'decision_record', { id: ids.d1, state: 'final', title: '바꾼 제목' }, 'immutable', '정한 결정의 내용을 고치려 한다');
  await call(job1, 'decision_update', { id: ids.d1, status: 'executing' });
  await call(who.sys(T('2026-12-08', 23)), 'draw_docs', {});
  await snap('2026-12-08', T('2026-12-08', 23));

  // ── 7. 도중에 계산법이 바뀐다(사람) → 다른 사람이 확인 ──
  r = await call(who.growth(T('2026-12-15')), 'metric_propose', { intent: 'def_change', metric: 'paid_conversion',
    def: { kind: 'numeric', source: 'product-db', query_sql: 'SELECT 100.0 * (paid - refunded) / trials FROM weekly_funnel', grain: 'week', measured_by: 'system', change_note: '환불한 결제를 분자에서 뺀다' },
    reason: '환불한 결제가 전환으로 잡혀 숫자가 부풀었다', apply: true });
  ids.def4 = r.metric_def_id;
  check('계산법을 바꾸면 함께 봐야 하는 것(열린 예상 · 목표치)을 돌려준다', r.status === 'applied' && r.affected.open_predictions.some((x) => x.prediction_id === ids.p1) && r.affected.goal_measures.length === 1);
  await blocked(who.growth(T('2026-12-15', 10)), 'metric_def_audit', { metric_def_id: ids.def4 }, 'self_review', '계산법을 낸 사람이 스스로 확인하려 한다');
  await call(who.ceo(T('2026-12-15', 11)), 'metric_def_audit', { metric_def_id: ids.def4 });

  // ── 8. 결과 1: 섞인 요인 때문에 믿음을 고치지 않는다 ──
  await call(who.sys(T('2026-12-22', 23)), 'metric_point_record', { metric: 'paid_conversion', points: [
    { at: T('2026-12-15', 0), value: 2.95, variation: 'routine' }, { at: T('2026-12-22', 0), value: 2.98, variation: 'routine' },
    { at: T('2026-12-22', 0), segment: 'experiment:card-late', value: 3.02, variation: 'investigating' }, { at: T('2026-12-22', 0), segment: 'control', value: 2.96, variation: 'routine' }] });
  await call(who.sys(T('2026-12-22', 23)), 'metric_point_record', { metric: 'refund_30d', points: [{ at: T('2026-12-22', 0), value: 3.80, variation: 'routine' }] });
  if (h.stage) await h.stage('before-outcome-1');      // 여기서 멈춘 상태를 «깨어난 에이전트에게 맡겨 보는 시험»의 출발점으로 쓴다(blind/)
  const job2 = who.job(T('2026-12-29'), { agent_job_id: 9002 });
  let due = await call(job2, 'record_due', {});
  check('깨어난 에이전트의 밀린 것: 결과를 볼 때가 지난 예상 둘 · 그 가운데 하나는 계산법이 바뀌었다',
    due.agent.due.filter((x) => x.kind === 'outcome_due').length === 2 && due.agent.due.some((x) => x.kind === 'def_changed'));
  check('계산법이 바뀐 뒤 기준선을 다시 잡지 않은 지표도 밀린 것에 뜬다', due.agent.due.some((x) => x.kind === 'baseline_stale'));
  await blocked(job2, 'outcome_record', { prediction_id: ids.p1, actual_value: 3.6, method: 'before_after', action_sensitive: 'yes', interpretation_md: '올랐다' }, 'not_measurer', '에이전트가 시스템이 재는 지표의 결과 값을 손으로 적으려 한다');
  const w1 = { window: { from: T('2026-12-22', 0), to: T('2026-12-22', 0), segment: 'experiment:card-late' }, baseline_window: { from: T('2026-12-15', 0), to: T('2026-12-15', 0) } };
  await blocked(job2, 'outcome_record', { prediction_id: ids.p1, ...w1, method: 'before_after', action_sensitive: 'unclear', confounders_md: '프로모션', interpretation_md: '…',
    belief_effects: [{ belief_id: ids.belief1, stance: 'refute', body: '오르지 않았다' }] }, 'unknown_input', '없어진 입력(belief_effects)으로 결과를 적으려 한다');
  r = await call(job2, 'outcome_record', { prediction_id: ids.p1, ...w1, method: 'before_after', action_sensitive: 'unclear',
    confounders_md: '같은 주에 연말 프로모션 메일이 나갔다. 계산법도 기간 중에 바뀌었다',
    interpretation_md: '예상은 계산법 첫 판 기준(기준선 3.10)이라 둘째 판으로 잰 값과 바로 견줄 수 없다. 오른 폭은 +0.07 로 예상한 폭에 못 미친다. 프로모션이 섞여 행동의 효과를 가를 수 없다' });
  await old.outcomeEffect(job2, { decision_id: ids.d1, outcome_id: r.outcome_id, belief_id: ids.belief1, stance: 'refute', body: '카드 등록을 미뤘는데 전환율이 예상만큼 오르지 않았다(2.95 → 3.02)', method: 'before_after', counted: false });
  check('값은 서버가 관측에서 읽었고(2.95 → 3.02), 계산법이 달라 범위 판정을 비웠다', r.in_range === null && r.range_note.includes('계산법'));
  check('예상이 둘인데 결과는 하나라 상태를 넘기지 않고 남은 것을 알려 준다', r.decision_status === 'executing' && r.remaining.predictions_without_outcome.length === 1 && r.remaining.predictions_without_outcome[0] === ids.p2);
  r = await call(job2, 'outcome_record', { prediction_id: ids.p2, signal_observed: 'no', method: 'observational', action_sensitive: 'unclear', confounders_md: '연말이라 문의 자체가 줄었다', interpretation_md: '결제 방법을 묻는 문의는 늘지 않았다' });
  check('남은 결과까지 적히면 서버가 «결과 나옴»으로 넘긴다', r.decision_status === 'measured');
  let b = await call(job2, 'belief_get', { id: ids.belief1 });
  check('옛 판이 섞인 요인 때문에 세지 않은 근거는 남되 세지 않는다(반박 0)', b.current.refute_n === 0 && b.current.support_n === 1 && b.evidence.some((e) => e.stance === 'refute' && e.counted === false));

  // ── 9. 결정 2: 확신이 낮은 믿음을 먼저 가르는 무작위 실험 ──
  r = await call(who.job(T('2027-01-05'), { agent_job_id: 9003 }), 'decision_record', { state: 'final', area: 'experiment', weight: 'significant', exploratory: true, title: '단계별 이탈을 무작위 실험으로 가른다',
    situation_md: '결정 1 의 결과에 프로모션이 섞여 믿음을 고칠 수 없었다', rationale_md: '이 믿음의 확신이 0.5 로 낮다. 다음 결정들이 이 믿음에 기대므로 먼저 가른다', rationale_basis: 'data',
    options: [{ label: '카드 등록 시점과 요금제 선택 화면을 각각 바꾼 네 집단을 무작위로 나눠 3주 본다', chosen: true }, { label: '인터뷰를 더 한다', rejected_reason_md: '말과 행동이 다를 수 있고, 지금 근거도 인터뷰다' }],
    predictions: [{ kind: 'numeric', metric: 'card_step_dropoff', low: 20, high: 30, due_at: T('2027-01-26'), confidence: 0.5, falsify_md: '카드 등록 시점을 바꾼 집단의 이탈율이 36 위에 머물면 이 믿음이 틀린 것으로 본다' }], project_ids: [100] });
  ids.d2 = r.decision_id;
  await old.decisionBeliefs(ids.d2, [{ belief_id: ids.belief1, role: 'tested' }]);
  ids.p3 = (await call(who.job(T('2027-01-05')), 'decision_get', { id: ids.d2 })).predictions[0].id;

  // ── 10. 결정 3: 가격(사전 승인 층) → 사람이 받아들이지 않는다 → 그 이유가 에이전트에게 전해진다 ──
  const chat1 = who.chat('m-ceo', T('2027-01-07'), 'box-conv-0107');
  r = await call(chat1, 'decision_record', { state: 'final', area: 'pricing', weight: 'hard_to_reverse', title: '연간 결제에 20% 할인을 붙인다', situation_md: '전환율이 목표에 못 미친다',
    rationale_md: '경쟁 제품 대부분이 연간 할인을 준다', rationale_basis: 'data', revert_md: '할인을 내리면 되지만 이미 결제한 고객의 단가는 1년 동안 남는다',
    options: [{ label: '연간 결제 20% 할인', chosen: true }, { label: '할인 없이 연간 결제에 기능을 더 준다', rejected_reason_md: '개발 일정이 분기를 넘는다' }],
    predictions: [{ kind: 'numeric', metric: 'paid_conversion', low: 3.10, high: 3.40, due_at: T('2027-02-15'), confidence: 0.5, falsify_md: '전환율이 3.00 아래면 틀린 것으로 본다' }] });
  ids.d3 = r.decision_id; ids.crPricing = r.change_request_id;
  check('가격은 사전 승인 층이라 제안으로 남고 승인 주체는 대표다', r.status === 'proposed' && r.tier === 'pre_approval' && r.judge === 'm-ceo');
  await snap('2027-01-07', T('2027-01-07', 12));
  r = await call(who.ceo(T('2027-01-07', 15)), 'change_review', { id: ids.crPricing, action: 'reject', note: '연간 할인은 영업이 기업 고객과 맺은 계약 단가를 무너뜨린다. 가격은 영업 계약과 같이 봐야 한다' });
  check('반려하면 결정에 «사람이 다르게 정했다»와 이유가 남고, 이유를 에이전트에게 전한다고 알려 준다', r.status === 'rejected' && r.next.includes('다음 실행에 전한다'));
  d = await call(who.ceo(T('2027-01-07', 15)), 'decision_get', { id: ids.d3 });
  check('반려한 결정에 누가 왜 뒤집었는지가 남는다', d.status === 'rejected' && d.overridden === true && d.override_reason_md.includes('계약 단가') && d.approver === 'm-ceo');
  b = await call(who.job(T('2027-01-07', 16)), 'agent_brief', {});
  check('사람이 뒤집은 이유가 그 에이전트의 피드백으로 한 번 남는다 — 누가 · 어느 결정을 · 왜', b.feedback.length === 1 && b.feedback[0].by === 'm-ceo'
    && b.feedback[0].body_md.includes('연간 결제에 20% 할인을 붙인다') && b.feedback[0].body_md.includes('영업 계약과 같이 봐야 한다'));
  //  옛 판에서는 그 이유를 믿음의 후보로 남겼다 — 대기 중이던 후보도 판정한다
  r = await old.belief(who.chat('m-ceo', T('2027-01-07', 16), 'box-conv-0107'), { slot: { question: '가격을 바꿀 때 이 회사가 먼저 지키는 것은 무엇인가', kind: 'criterion', category_id: 1 },
    claim: '공개 가격의 할인은 영업이 맺은 기업 계약 단가보다 낮아지면 안 된다', confidence: 0.8, origin: 'human_override', origin_ref: `decision:${ids.d3}`,
    evidence: [{ kind: 'statement', stance: 'support', body: '연간 할인은 영업이 기업 고객과 맺은 계약 단가를 무너뜨린다(결정을 받아들이지 않으며 한 말)', ref_kind: 'member', member: 'm-ceo', lineage_key: `decision:${ids.d3}` }],
    decision_id: ids.d3, reason: '가격 제안이 받아들여지지 않은 이유를 판단 기준으로 남긴다' });
  ids.belief2 = r.belief_id;
  r = await call(who.ceo(T('2027-01-08')), 'change_review', { id: r.change_request_id, action: 'approve' });
  ids.v2 = r.belief_version_id;
  check('대기 중이던 옛 후보를 채택하면 판이 생긴다', r.status === 'applied' && ids.v2 > 0);
  due = await call(who.job(T('2027-01-08', 10)), 'record_due', {});
  check('뒤집은 이유와 믿음에 대한 줄은 밀린 것에 없다 — 이유는 피드백으로 받는다', !due.agent.due.some((x) => ['override_unlearned', 'effect_missing', 'belief_shaky'].includes(x.kind)));

  // ── 11. 결과 2: 무작위 실험 → 믿음의 첫 판을 틀린 것으로 닫고 새 판을 연다 ──
  await call(who.sys(T('2027-01-26', 23)), 'metric_point_record', { metric: 'card_step_dropoff', points: [{ at: T('2027-01-05', 0), value: 41, variation: 'routine' }, { at: T('2027-01-26', 0), segment: 'experiment:card-late', value: 38, variation: 'investigating' }] });
  r = await call(who.job(T('2027-01-26'), { agent_job_id: 9004 }), 'outcome_record', { prediction_id: ids.p3, window: { from: T('2027-01-26', 0), to: T('2027-01-26', 0), segment: 'experiment:card-late' }, baseline_window: { from: T('2027-01-05', 0), to: T('2027-01-05', 0) },
    method: 'experiment', action_sensitive: 'yes', interpretation_md: '카드 등록 시점을 바꿔도 이탈이 3%p 만 줄었다. 요금제 선택 화면을 줄인 집단은 전환이 0.4%p 올랐다' });
  check('예상 범위(20~30) 밖(38)이라고 서버가 판정했고, 남은 예상이 없어 «결과 나옴»으로 넘어간다', r.in_range === false && r.decision_status === 'measured' && r.remaining.predictions_without_outcome.length === 0);
  r = await old.outcomeEffect(who.job(T('2027-01-26'), { agent_job_id: 9004 }), { decision_id: ids.d2, outcome_id: r.outcome_id, belief_id: ids.belief1, stance: 'refute', body: '무작위 실험: 카드 등록 시점을 바꿔도 이탈이 3%p 만 줄었다', method: 'experiment',
    new_claim: { claim: '요금제 선택 화면에서 가장 많이 나간다. 카드 등록 시점은 영향이 작다', confidence: 0.75, relation_note: '지금 판(카드 등록 단계)과 다르다',
      evidence_body: '무작위 실험: 요금제 선택 화면을 줄인 집단의 전환이 0.4%p 올랐고, 카드 등록 시점을 바꾼 집단은 이탈이 3%p 만 줄었다', reason: '무작위 실험의 결과이고 섞인 요인이 없다' } });
  ids.crBelief1b = r.change_request_id;
  cq = await call(who.growth(T('2027-01-26', 10)), 'change_get', { id: ids.crBelief1b });
  check('옛 판이 결과에서 낸 새 주장은 후보로 남아 사람을 기다린다', cq.status === 'proposed' && cq.judge === 'm-growth');
  await snap('2027-01-26', T('2027-01-26', 12));
  inbox = await call(who.growth(T('2027-01-27')), 'record_inbox', {});
  const item = inbox.to_judge.find((x) => x.id === ids.crBelief1b);
  check('판정함은 «무엇을 닫고 무엇을 여는지»와 근거를 함께 보여 준다', item.effect.includes('틀린 것으로') && item.detail.current.claim.includes('카드 등록') && item.detail.evidence.length === 1 && item.detail.evidence[0].method === 'experiment');
  //  «그 밖에 내가 볼 것» 도 재료를 함께 싣는다 — 화면이 한 번의 읽기로 평가까지 받는다(쓰기 주소에 넣을 번호 · 번호 없이 읽히는 한 줄 · 그 결정의 예상과 결과).
  const pr = inbox.others.filter((x) => x.kind === 'post_review');
  check('판정함의 사후 검증 줄은 그 결정의 번호 · 제목 · 에이전트와 예상 · 결과를 함께 싣는다',
    pr.length === 2 && pr[0].id === ids.d1 && pr[0].ref === `decision:${ids.d1}` && pr[0].title === '카드 등록을 체험이 끝날 때로 미룬다' && pr[0].agent === 'conversion' && pr[0].agent_name === '전환 담당'
    && pr[0].detail.decision.id === ids.d1 && pr[0].detail.decision.predictions.length >= 1 && pr[0].detail.decision.predictions.some((p) => p.outcome && p.outcome.actual === 3.02), pr.map((x) => [x.id, x.title, x.agent]));
  r = await call(who.growth(T('2027-01-27')), 'change_review', { id: ids.crBelief1b, action: 'approve' });
  ids.v3 = r.belief_version_id;
  b = await call(who.growth(T('2027-01-27')), 'belief_get', { id: ids.belief1 });
  check('첫 판은 틀린 것으로 닫히고(센 반박 1 · 세지 않은 반박은 빠짐) 새 판이 열렸다',
    b.history.length === 1 && b.history[0].closed_as === 'refuted' && b.history[0].refute_n === 1 && b.history[0].support_n === 1 && b.current.id === ids.v3 && b.current.support_n === 1 && b.current.confidence === 0.75);
  const e2 = await blocked(who.job(T('2027-01-28')), 'decision_record', { state: 'draft', area: 'onboarding_copy', title: '카드 등록 문구를 고친다', chosen_md: '문구를 고친다', beliefs: [{ version_id: ids.v1, role: 'assumed' }] }, 'unknown_input', '없어진 입력(beliefs)으로 결정하려 한다');
  check('없어진 입력은 이름을 밝혀 거절한다', e2.message.includes('beliefs'));
  d = await call(who.growth(T('2027-01-28')), 'decision_get', { id: ids.d1 });
  check('결정 1 은 «그때의 판»을 그대로 가리키고, 지금 판이 무엇으로 바뀌었는지도 보인다', d.beliefs[0].version_id === ids.v1 && d.beliefs[0].closed_as === 'refuted' && d.beliefs[0].now_version_id === ids.v3);

  // ── 12. 회고: 과정 평가 · 원칙 · 결정권 확대 ──
  const retro = who.chat('m-growth', T('2027-02-01'), 'box-retro-0201');
  r = await call(retro, 'review_record', { kind: 'retro', goal_id: ids.goal, period_start: '2026-12-01', period_end: '2027-01-31', participants: ['m-growth', 'm-ceo', 'agent:conversion'], summary_md: '결정 셋을 돌아봤다',
    assessments: [{ target_kind: 'decision', target_id: ids.d1, dimension: 'process', rating: 'partly', as: 'member', rationale_md: '되돌리기 쉬운 범위로 시작한 것은 옳았다. 다만 프로모션 일정과 겹치는지 확인하지 않아 결과를 읽을 수 없게 됐다' },
      { target_kind: 'decision', target_id: ids.d2, dimension: 'process', rating: 'sound', as: 'member', rationale_md: '확신이 낮은 믿음을 먼저 가른 것이 옳았다. 결과는 예상과 달랐지만 과정은 옳았다' }],
    items: [{ kind: 'decision_review', decision_id: ids.d1, note_md: '과정 평가: 부분적으로 옳음' }, { kind: 'decision_review', decision_id: ids.d2, note_md: '과정 평가: 옳음' }], finalize: true });
  ids.review = r.review_id;
  check('사람이 참여한 검토는 세션의 AI 가 확정하지 못한다 — 사람의 확인을 기다린다', r.status === 'scheduled' && r.needs_confirm.includes('m-growth'));
  ids.crPrinciple = await old.principle(retro, { add: [
    { statement: '실험을 시작하기 전에 같은 기간의 마케팅 일정을 확인한다', rationale_md: '섞이면 결과를 읽을 수 없다', cases: [{ decision_id: ids.d1, role: 'basis', note: '프로모션과 겹쳤다' }] },
    { statement: '가격을 건드리는 제안은 내기 전에 영업 담당에게 계약 단가를 묻는다', rationale_md: '영업 계약을 몰라 제안이 받아들여지지 않았다', cases: [{ decision_id: ids.d3, role: 'basis', note: '영업 계약 단가를 몰랐다' }] }],
    review_id: ids.review, reason: '결정 1 의 결과를 프로모션 때문에 읽을 수 없었다. 가격 제안은 영업 계약을 몰라 받아들여지지 않았다' });
  r = await call(who.growth(T('2027-02-01', 10)), 'right_propose', { agent: 'conversion', area: 'experiment', tier: 'sole', basis_md: '실험 두 번의 실적. 유입 20% 한도는 그대로 둔다',
    reason: '실험 두 번 모두 되돌릴 수 있는 범위였고, 결과가 예상과 달랐을 때 스스로 믿음을 고쳤다', review_id: ids.review });
  ids.crRight = r.change_request_id;
  r = await call(retro, 'review_record', { id: ids.review, items: [{ kind: 'decision_review', decision_id: ids.d1, note_md: '과정 평가: 부분적으로 옳음' }, { kind: 'decision_review', decision_id: ids.d2, note_md: '과정 평가: 옳음' },
    { kind: 'principle_change', change_request_id: ids.crPrinciple, note_md: '원칙 두 개를 더한다' }, { kind: 'right_change', change_request_id: ids.crRight, note_md: '실험 유형을 단독 결정으로 올린다' }] });
  check('확정 전의 검토는 안건을 다시 주면 갈아 끼운다(넷) · 평가는 그대로 남는다(둘)', r.items === 4 && r.assessments === 2);
  let ov = await call(who.growth(T('2027-02-01', 10)), 'agent_overview', { agent: 'conversion' });
  check('확정 전의 평가는 임시로 표시된다', ov.decisions.find((x) => x.id === ids.d1).assessments[0].provisional === true);
  r = await call(who.growth(T('2027-02-01', 11)), 'review_confirm', { id: ids.review });
  check('사람이 확정하면 평가가 붙은 결정이 «돌아봄»으로 넘어간다', r.status === 'held' && r.decisions_reviewed.length === 2);
  await call(who.growth(T('2027-02-01', 12)), 'change_review', { id: ids.crPrinciple, action: 'approve' });
  r = await call(who.ceo(T('2027-02-01', 13)), 'change_review', { id: ids.crRight, action: 'approve' });
  const cv = await call(who.ceo(T('2027-02-01', 13)), 'change_get', { id: ids.crRight });
  check('결정권 변경안에는 서버가 그 유형의 실적을 붙였다(결정 2 · 과정 평가는 확정 뒤에만 센다)', cv.detail.track.decisions === 2 && cv.detail.from === 'post_review' && cv.detail.to === 'sole');
  r = await call(who.ceo(T('2027-02-01', 14)), 'agent_define', { key: 'conversion', stage: 'working', model: 'opus', effort: 'high', reason: '회고에서 수습을 마치기로 했다 — 이제 어려운 일을 맡으므로 모델과 생각 깊이도 정한다', apply: true });

  // ── 13. 모르는 것 · 잠긴 자료 ──
  const job5 = (h) => who.job(T('2027-02-01', h), { agent_job_id: 9005 });
  r = await call(job5(15), 'question_raise', { question: '환불 기한은 계약마다 다른가', reason: 'unknown', ask_whom: 'm-sales' });
  ids.q2 = r.question_id;
  check('모르는 것은 사람에게 묻는다 — 물음을 받은 사람이 적히고 «물었음» 상태다. 믿음의 자리는 만들지 않는다', r.status === 'asked' && r.ask_whom === 'm-sales' && !('belief_id' in r));
  r = await call(job5(16), 'question_raise', { question: '환불 기한은  계약마다 다른가 ' });
  check('같은 글의 질문이 열려 있으면 새 질문을 만들지 않고 횟수를 올린다', r.question_id === ids.q2 && r.ask_count === 2 && r.ask_whom === 'm-sales');
  //  옛 질문은 믿음의 자리에 붙어 있고 그 자리의 공개범위를 따른다
  ids.belief4 = Number((await old.slot(job5(15), { question: '기업 계약 단가는 어디에서 확인할 수 있나', kind: 'fact', category_id: 1 })).id);
  ids.q1 = await old.question(job5(15), { belief_id: ids.belief4, question: '기업 계약 단가는 어디에서 확인할 수 있나', ask_whom: 'm-sales' });
  r = await call(job5(16), 'question_raise', { id: ids.q1 });
  check('옛 질문도 번호로 다시 물으면 횟수가 오른다', r.question_id === ids.q1 && r.ask_count === 2 && r.status === 'asked');
  const ceoChat = who.chat('m-ceo', T('2027-02-01', 17), 'box-conv-0201');
  ids.belief3 = Number((await old.slot(ceoChat, { question: '내년 공개 가격은 어떻게 바뀌나', kind: 'fact', category_id: 1, visibility: 'members' })).id);
  ids.q3 = await old.question(ceoChat, { belief_id: ids.belief3, question: '내년 가격 인상은 어느 요금제부터 검토하나', ask_whom: 'm-ceo' });
  await old.evidence(ceoChat, ids.belief3, { kind: 'excerpt', stance: 'context', body: '내년 가격 인상 검토', source_id: 3 });
  await blocked(who.growth(T('2027-02-01', 18)), 'belief_get', { id: ids.belief3 }, 'not_found', '대상이 아닌 구성원이 잠긴 믿음을 읽으려 한다');
  const fg = await call(who.growth(T('2027-02-01', 18)), 'belief_find', {}), fc = await call(who.ceo(T('2027-02-01', 18)), 'belief_find', {});
  check('잠긴 믿음은 대상인 사람에게만 목록에 나온다(그로스 3 · 대표 4)', fg.beliefs.length === 3 && fc.beliefs.length === 4);

  // ── 14. 그리기: 표 → 지식 ──
  r = await call(who.sys(T('2027-02-01', 23)), 'draw_docs', {});
  check('목적 · 결정 셋 · 믿음 둘 · 일하는 방식이 지식으로 올라갔다(잠긴 자리는 채택된 판이 없어 아직 그리지 않는다)', r.drawn.length + r.unchanged === 7);
  r = await call(who.sys(T('2027-02-02', 1)), 'draw_docs', {});
  check('바뀐 것이 없으면 다시 올리지 않는다(지문이 같다)', r.drawn.length === 0 && r.unchanged === 7);
  //  담당의 원칙은 그 담당의 개인 기억이다 — 팀 문서에는 경계와 결정권만 싣는다(#6933)
  const WAY = 'record-principles-conversion', own = (await sql(`SELECT statement FROM principle WHERE status = 'active' AND agent_id = 1`))[0].rows;
  const way = async () => (await sql(`SELECT k.body_md, (SELECT count(*)::int FROM record_doc_line l WHERE l.doc_name = k.name AND l.record_kind = 'principle') AS lines FROM knowledge k WHERE k.name = '${WAY}'`))[0].rows[0];
  const alone = (d) => d.body_md.includes('[경계 ') && d.body_md.includes('[결정권 ') && !d.body_md.includes('원칙') && own.every((p) => !d.body_md.includes(p.statement)) && d.lines === 0;
  check('일하는 방식 문서에 담당의 원칙 두 개는 싣지 않고 경계와 결정권을 싣는다', own.length === 2 && alone(await way()));
  await sql(`UPDATE knowledge SET body_md = body_md || E'\n## 원칙\n- [원칙 1] 구판이 올린 원칙' WHERE name = '${WAY}'; UPDATE record_doc SET body_sha256 = 'old' WHERE name = '${WAY}'`);
  r = await call(who.sys(T('2027-02-02', 2)), 'draw_docs', {});
  const kept = (await sql(`SELECT count(*)::int AS n FROM org_content_audit WHERE entity = 'knowledge' AND before->>'name' = '${WAY}' AND before->>'body_md' LIKE '%구판이 올린 원칙%'`))[0].rows[0].n;
  check('구판이 원칙까지 올린 문서는 다시 그릴 때 그 줄이 빠지고 옛 판은 수정 이력에 남는다', r.drawn.join() === WAY && alone(await way()) && kept === 1);
  r = await call(who.job(T('2027-02-02')), 'record_resolve', { doc: `record-belief-${ids.belief1}`, label: '지금 판' });
  check('그린 문서의 줄 이름으로 표의 행을 되찾는다', r.lines[0].record_kind === 'belief_version' && r.lines[0].record_id === ids.v3);
  const k = (await sql(`SELECT name, drawn_from, visibility FROM knowledge WHERE name LIKE 'record-%' ORDER BY name`))[0].rows;
  const cites = (await sql(`SELECT name, source_id FROM knowledge_source WHERE relation='cites'`))[0].rows;
  const reqd = (await sql(`SELECT project_id, name FROM project_knowledge WHERE relation='required' ORDER BY name`))[0].rows;
  check('그린 지식에는 표식이 있고, 근거 자료는 cites 로, 실행 프로젝트에는 필요 지식으로 이어졌다',
    k.every((x) => x.drawn_from?.startsWith('record:')) && cites.some((x) => x.name === `record-belief-${ids.belief1}` && x.source_id === 1) && reqd.length === 2 && reqd.every((x) => x.project_id === 100));

  // ── 15. 깨어날 때 받는 글의 지문 ──
  const b1 = await call(who.job(T('2027-02-02', 9)), 'agent_brief', {}), b2 = await call(who.job(T('2027-02-02', 10)), 'agent_brief', {});
  check('다스려지는 것이 그대로면 지문이 같다(다시 넣지 않는다) · 처음 받은 글과는 다르다', b1.sha === b2.sha && b1.sha !== b0.sha);
  check('받는 글: 목적 1 · 경계 1 · 결정권 4(실험은 단독 결정) · 원칙 2 · 관련 믿음 2 · 사람이 뒤집은 결정 1',
    b1.goals.length === 1 && b1.boundaries.length === 1 && b1.rights.length === 4 && b1.rights.find((x) => x.area === 'experiment').tier === 'sole' && b1.principles.length === 2 && b1.beliefs.length === 2 && b1.recent_overrides.length === 1);
  check('믿음의 «틀렸던 판»도 함께 받는다 — 같은 주장을 다시 하지 않게', b1.beliefs.find((x) => x.id === ids.belief1).history[0].closed_as === 'refuted');
  ov = await call(who.growth(T('2027-02-02', 10)), 'agent_overview', { agent: 'conversion' });
  check('한눈에 보기의 요약: 결정 3 · 사람이 뒤집은 것 1(그 이유가 믿음이 됨 1) · 스스로 시험해 고친 믿음 1 · 원칙 2 · 넓어진 결정권 1 · 단계 수습 → 일하는 중',
    ov.summary.decisions === 3 && ov.summary.overridden_by_human === 1 && ov.summary.overrides_absorbed === 1 && ov.summary.beliefs_refuted_by_own_test === 1 && ov.summary.principles_active === 2
    && ov.summary.rights_widened === 1 && ov.stages.at(-1).to === 'working' && ov.stages.at(-1).from === 'probation');
  check('그로스 담당의 한눈에 보기에는 잠긴 믿음이 없다', !ov.beliefs.some((x) => x.id === ids.belief3));
  await blocked({ surface: 'web', member: 'm-admin2', admin: true, now: T('2027-02-02', 11) }, 'belief_get', { id: ids.belief3 }, 'not_found', '대상이 아닌 관리자가 잠긴 믿음을 읽으려 한다(관리자도 공개범위를 건너뛰지 않는다)');
  await snap('2027-02-02', T('2027-02-02', 12));
  const ceoBox = await call(who.ceo(T('2027-02-02', 13)), 'record_inbox', {});
  const asked = ceoBox.others.find((x) => x.kind === 'question');
  check('판정함의 옛 질문 줄은 질문의 번호 · 문장 · 물은 에이전트를 싣고, 지금 받아들인 답이 없으면 비워 둔다',
    !!asked && asked.ref === `question:${asked.id}` && asked.title === asked.detail.question.question && asked.title.length > 0 && asked.agent === 'conversion' && asked.detail.question.asked_by === 'agent:conversion'
    && asked.detail.question.belief_id > 0 && 'current' in asked.detail.question, asked);
  return ids;
}
