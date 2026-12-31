// =====================================================================
// 시나리오 2 — 첫 시나리오가 지나가지 않은 길을 마저 돈다.
//  결정권의 네 층(금지 · 사전 승인 · 사후 검증 · 단독 결정)과 다른 에이전트의 판정, 사람의 결정, 초안 · 접기,
//  옛 후보의 기각 · 보강, 질문의 답, 잠긴 자료에서 나온 옛 믿음, 목적의 연결 · 목표치 고침 · 닫기, 원칙의 교체 · 전사로 올리기,
//  스스로 여는 점검, 멈춤. 끝나면 실행기가 «새 표의 모든 칸에 도구로 닿는 길이 있는가»를 센다.
// =====================================================================
import { T, who } from './scenario-main.mjs';

export async function rest(h, ids) {
  const { call, blocked, check, old } = h;
  let r;
  const member = (m, now, sid) => ({ surface: 'mcp', member: m, session_id: sid, now });           // 에이전트가 붙지 않은 구성원의 세션
  const auditor = (now) => ({ surface: 'mcp', member: 'm-ceo', admin: true, agent: 'auditor', agent_job_id: 9100, now });
  const approve = (c, id) => call(c, 'change_review', { id, action: 'approve' });

  // ── 에이전트 정의 ──
  //  #5827 1단계 — «돌리는 앱» 입력은 없어졌다(agent_define 이 거절한다). 앱에 묶인 옛 에이전트(1단계 전의 자료)를 그대로 심는다 —
  await blocked(who.ceo(T('2027-02-03')), 'agent_define', { key: 'conversion', app_id: 'app-conversion', reason: '화면과 정기 작업을 담은 앱을 잇는다', apply: true },
    'invalid', '«돌리는 앱»(app_id) 입력 — 앱이 부르게 하려면 요청 관계에 앱을 넣는다');
  await h.sql(`UPDATE agent SET app_id = 'app-conversion' WHERE key = 'conversion'`);
  await call(who.ceo(T('2027-02-03', 10)), 'agent_define', { key: 'auditor', name: '근거 검토', sponsor_member: 'm-ceo', charter_md: '다른 에이전트가 낸 믿음의 후보를 근거와 견주어 판정한다', reason: '믿음 판정을 맡을 주체를 둔다', apply: true });
  r = await call(member('m-growth', T('2027-02-03', 11), 'box-m-0203'), 'agent_define', { key: 'helper', name: '도우미', sponsor_member: 'm-growth', charter_md: '시험', reason: '세션에서 에이전트를 만들자고 한다' });
  check('세션에서 낸 에이전트 정의는 변경안으로 남는다 — 확정은 사람이 화면에서', r.status === 'proposed' && r.judge === 'role:admin');
  r = await call(member('m-growth', T('2027-02-03', 12), 'box-m-0203'), 'change_withdraw', { id: r.change_request_id, note: '따로 두지 않기로 했다' });
  check('낸 쪽이 변경안을 거둔다', r.status === 'withdrawn');
  //  key 는 화면 주소 · REST 주소 · 부른 쪽 표기에 그대로 쓰인다 — 새로 만들 때 꼴을 본다(이미 있는 에이전트를 고칠 때는 보지 않는다 — 위의 'conversion' 고침).
  const mk = (key) => ({ key, name: '시험', sponsor_member: 'm-ceo', charter_md: '시험', reason: '이름의 꼴을 본다' });
  await blocked(who.ceo(T('2027-02-03', 12)), 'agent_define', mk('inbox'), 'invalid', '판정함의 주소(#/agents/inbox)와 겹치는 이름으로 에이전트를 만들려 한다');
  await blocked(who.ceo(T('2027-02-03', 12)), 'agent_define', mk('Sales Team'), 'invalid', '주소에 쓸 수 없는 꼴(대문자 · 빈칸)의 이름으로 에이전트를 만들려 한다');
  await blocked(who.ceo(T('2027-02-03', 12)), 'agent_define', mk('a'), 'invalid', '한 글자 이름으로 에이전트를 만들려 한다(경계 — 두 글자부터)');
  await blocked(who.ceo(T('2027-02-03', 12)), 'agent_define', mk(`a${'b'.repeat(40)}`), 'invalid', '41자 이름으로 에이전트를 만들려 한다(경계 — 40자까지)');
  r = await call(member('m-growth', T('2027-02-03', 12), 'box-m-0203'), 'agent_define', mk(`a${'b'.repeat(39)}`));
  check('40자 이름은 받는다(경계)', r.status === 'proposed');
  await call(member('m-growth', T('2027-02-03', 12), 'box-m-0203'), 'change_withdraw', { id: r.change_request_id, note: '이름의 꼴만 봤다' });
  r = await call(member('m-growth', T('2027-02-03', 12), 'box-m-0203'), 'agent_define', mk('a1'));
  check('두 글자 이름은 받는다(경계)', r.status === 'proposed');
  await call(member('m-growth', T('2027-02-03', 12), 'box-m-0203'), 'change_withdraw', { id: r.change_request_id, note: '이름의 꼴만 봤다' });

  // ── 결정권의 네 층 ──
  const ov0 = await call(who.growth(T('2027-02-03', 13)), 'agent_overview', { agent: 'conversion' });
  const [p1, p2] = ov0.principles.filter((x) => !x.company).map((x) => x.id);
  const m1 = ov0.goals[0].measures[0].id;
  for (const x of [
    { area: 'metric_link', tier: 'sole', basis_md: '연결은 사람이 언제든 내릴 수 있다', reason: '지표 사이의 연결을 스스로 고치게 한다' },
    { area: 'refund', tier: 'forbidden', limits: { tools: ['refund_issue', 'store_sql', 'refund_issue'] }, basis_md: '환불 정책은 법무와 재무가 정한다', reason: '환불은 맡기지 않는다' },
    { area: 'landing', tier: 'post_review', monitor: 'm-growth', limits: { tools: ['landing_publish'] }, basis_md: '되돌리기 쉽지만 브랜드 문구에 닿는다', reason: '랜딩 문구를 맡긴다' },
    { area: 'goal', tier: 'sole', basis_md: '시험', reason: '목적까지 맡겨 본다' },
  ]) await call(who.growth(T('2027-02-04')), 'right_propose', { agent: 'conversion', ...x, apply: true });
  //  결정권의 강제 — 금지된 유형에 묶인 도구만 «자율 실행에서 빠질 것» 으로 읽힌다(사후 검증 층의 landing_publish 는 아니다 · 겹쳐 적은 이름은 한 번).
  check('금지된 결정 유형에 묶인 도구가 그 담당의 자율 실행에서 빠질 도구로 읽힌다 — 금지가 아닌 층의 도구는 아니다', JSON.stringify(await h.deniedTools('conversion')) === JSON.stringify(['refund_issue', 'store_sql']));
  check('없는 담당 · 빈 담당 이름에는 빠질 도구가 없다', (await h.deniedTools('other-agent')).length === 0 && (await h.deniedTools('')).length === 0);
  for (const bad of [{ tools: 'refund_issue' }, { tools: [7] }, { tools: [''] }, ['refund_issue']])
    await blocked(who.growth(T('2027-02-04', 12)), 'right_propose', { agent: 'conversion', area: 'legal', tier: 'forbidden', limits: bad, basis_md: '시험', reason: '틀린 꼴의 한도', apply: true }, 'invalid', `결정권의 limits 를 틀린 꼴로 준다(${JSON.stringify(bad)})`);
  await blocked(who.job(T('2027-02-05')), 'decision_record', { state: 'final', area: 'refund', weight: 'small_reversible', title: '환불 기간을 늘린다', chosen_md: '14일 → 30일', rationale_md: '환불 문의가 많다' }, 'forbidden', '금지된 유형의 결정을 정하려 한다');
  r = await call(who.job(T('2027-02-05', 9)), 'metric_propose', { intent: 'link', add: [{ from: 'refund_30d', to: 'card_step_dropoff', kind: 'paired' }], reason: '카드 단계를 고칠 때 환불도 같이 본다' });
  check('단독 결정 층이면 변경안이 바로 반영되고, 판정한 것으로 그 결정권이 적힌다', r.status === 'applied' && r.by_right > 0 && r.tier === 'sole');
  r = await approve(who.growth(T('2027-02-05', 11)), await old.principle(who.job(T('2027-02-05', 10)), {
    add: [{ statement: '실험을 시작하기 전에 같은 기간의 마케팅 · 영업 일정을 확인한다', rationale_md: '영업 행사도 결과에 섞인다', supersedes_id: p1, cases: [{ decision_id: ids.d1, role: 'basis' }] }],
    add_cases: [{ principle_id: p2, decision_id: ids.d2, role: 'not_precedent', note: '가격과 무관한 실험이라 선례로 치지 않는다' }], reason: '영업 행사도 섞인다는 것을 알았다' }));
  const pNew = r.principle_ids[0];
  const kept = (await call(who.growth(T('2027-02-05', 11)), 'agent_overview', { agent: 'conversion' })).principles;
  check('대기 중이던 옛 원칙의 교체도 판정된다 — 앞의 원칙은 내려가고 새 원칙이 선다', r.status === 'applied' && kept.find((x) => x.id === pNew).status === 'active' && kept.find((x) => x.id === p1).status === 'retired');
  r = await call(who.job(T('2027-02-05', 11)), 'goal_propose', { goal_id: ids.goal, intent: 'measures', measures_change: [{ id: m1, target: 9.9 }], reason: '목표치를 올린다' });
  check('자기 목적 · 잣대 · 권한은 결정권 표에 단독 결정으로 적혀 있어도 에이전트가 스스로 확정하지 못한다', r.status === 'proposed' && r.note.includes('스스로 확정하지 못한다') && r.judge === 'm-growth');
  await call(who.job(T('2027-02-05', 12)), 'change_withdraw', { id: r.change_request_id, note: '시험이었다' });

  // ── 다른 에이전트가 판정한다 ──
  await call(who.growth(T('2027-02-06')), 'right_propose', { agent: 'conversion', area: 'belief_adopt', tier: 'pre_approval', ratifier: 'agent:auditor', basis_md: '근거 검토 에이전트가 근거와 견주어 판정한다', reason: '믿음 판정을 근거 검토 에이전트에게 맡긴다', apply: true });
  r = await old.belief(who.job(T('2027-02-07')), { belief_id: ids.belief1, claim: '요금제 선택 화면에서 가장 많이 나간다. 요금제가 셋을 넘으면 더 나간다', confidence: 0.7, origin: 'agent_inference', relation: 'more_detail',
    evidence: [{ kind: 'excerpt', stance: 'support', body: '요금제 비교표가 길어 고르기 어렵다는 문의가 잦다', source_id: 2 }, { kind: 'case', stance: 'support', body: '경쟁 제품 다섯 곳의 요금제 수', url: 'https://example.com/pricing-pages' },
      { kind: 'rationale', stance: 'context', body: '요금제 표를 그리는 화면 코드', ref_kind: 'code', locator: { repo: 'web', commit: 'abc1234', path: 'src/pricing.tsx', start: 10, end: 40 } }],
    reason: '요금제 수가 이탈과 같이 움직인다' });
  await old.mark(await old.evidence(who.job(T('2027-02-07')), ids.belief1, { candidate_id: r.candidate_id, kind: 'excerpt', stance: 'support', body: '옛 요금제 화면에 대한 문의 모음', knowledge_name: 'cs-faq-pricing' }), 'stale');
  const crMore = r.change_request_id;
  let cr = await call(who.growth(T('2027-02-07', 9)), 'change_get', { id: crMore });
  check('승인 주체가 다른 에이전트로 정해져 있다', cr.status === 'proposed' && cr.judge === 'agent:auditor');
  await blocked(who.job(T('2027-02-07', 10)), 'change_review', { id: crMore, action: 'approve' }, 'human_only', '후보를 낸 에이전트가 스스로 판정하려 한다');
  r = await call(auditor(T('2027-02-07', 11)), 'change_review', { id: crMore, action: 'approve', note: '근거 둘의 뿌리가 서로 다르다', edits: { confidence: 0.65 } });
  let b1 = await call(who.growth(T('2027-02-07', 12)), 'belief_get', { id: ids.belief1 });
  check('지정된 다른 에이전트가 판정했다 — 보강은 앞 판을 «새 판으로 바뀜»으로 닫고, 채택하며 고친 확신과 판정한 주체가 남는다. 낡은 것으로 표시된 근거는 세지 않는다(지지 2)',
    r.status === 'applied' && b1.history.at(-1).closed_as === 'superseded' && b1.current.confidence === 0.65 && b1.current.created_by === 'agent:auditor' && b1.current.support_n === 2);
  const wrong = { belief_id: ids.belief2, claim: '할인은 어떤 경우에도 하지 않는다', confidence: 0.4, origin: 'agent_inference', relation: 'conflict', evidence: [{ kind: 'rationale', stance: 'support', body: '대표가 할인 제안을 받아들이지 않았다' }], reason: '반려에서 끌어낸 추론' };
  r = await old.belief(who.job(T('2027-02-07', 13)), wrong);
  await call(auditor(T('2027-02-07', 14)), 'change_review', { id: r.change_request_id, action: 'reject', note: '한 번의 반려를 «어떤 경우에도»로 넓혔다. 근거가 그 주장을 받치지 않는다' });
  let b2 = await call(who.job(T('2027-02-07', 15)), 'belief_get', { id: ids.belief2 });
  check('기각한 후보는 기각 이유와 함께 읽히고 지금 판은 그대로다', b2.candidates.find((x) => x.id === r.candidate_id).status === 'rejected' && b2.candidates.find((x) => x.id === r.candidate_id).decision_reason.includes('넓혔다')
    && b2.current.id === ids.v2);
  r = await old.belief(who.job(T('2027-02-07', 16)), wrong);
  await call(who.job(T('2027-02-07', 17)), 'change_withdraw', { id: r.change_request_id, note: '근거가 여전히 약해 거둔다' });

  // ── 사후 검증 층의 변경안 ──
  await call(who.ceo(T('2027-02-08')), 'right_propose', { agent: 'conversion', area: 'belief_adopt', tier: 'post_review', monitor: 'm-growth', basis_md: '판정이 쌓여 믿을 만하다', reason: '믿음 채택을 사후 검증으로 넓힌다', apply: true });
  await call(who.ceo(T('2027-02-08')), 'right_propose', { agent: 'conversion', area: 'metric_link', tier: 'post_review', monitor: 'm-growth', basis_md: '연결이 화면의 순서를 바꾼다', reason: '연결은 뒤에 한 번 본다', apply: true });
  r = await call(who.job(T('2027-02-09')), 'metric_propose', { intent: 'link', add: [{ from: 'card_step_dropoff', to: 'refund_30d', kind: 'hypothesis', basis_md: '카드를 서둘러 받은 고객이 환불을 더 많이 했다' }], reason: '카드 단계와 환불을 잇는다' });
  check('사후 검증 층이면 바로 반영되고 감시 주체가 뒤에 본다', r.status === 'applied' && r.tier === 'post_review' && r.monitor === 'm-growth');
  r = await old.belief(who.job(T('2027-02-09')), { belief_id: ids.belief2, claim: '공개 가격의 할인은 영업이 맺은 기업 계약 단가보다 낮아지면 안 되고, 기간 한정 행사도 같다', confidence: 0.6, origin: 'human_statement', relation: 'more_detail',
    evidence: [{ kind: 'statement', stance: 'support', body: '행사 할인도 계약 단가 아래로 내려가면 안 된다고 영업 담당이 말했다', ref_kind: 'member', member: 'm-sales', stated_on: '2027-02-08' }], reason: '행사 할인에도 같은 기준이 걸린다' });
  r = await approve(who.growth(T('2027-02-09', 10)), r.change_request_id);
  b2 = await call(who.growth(T('2027-02-09', 11)), 'belief_get', { id: ids.belief2 });
  check('결정권을 사후 검증으로 넓힌 뒤에도 대기 중이던 후보는 사람이 판정한다', r.status === 'applied' && b2.current.claim.includes('기간 한정') && b2.current.created_by === 'm-growth');

  // ── 결정: 사람의 것 · 초안 · 작은 것 · 접기 · 사후 검증 ──
  r = await call(member('m-sales', T('2027-02-10', 13), 'box-s-0210'), 'decision_record', { state: 'final', area: 'sales_policy', weight: 'significant', title: '연간 계약은 할인 대신 온보딩 지원을 붙인다',
    situation_md: '연간 할인 제안이 계약 단가와 부딪혔다', rationale_md: '단가를 지키면서 연간 계약의 이점을 준다', rationale_basis: 'experience',
    options: [{ label: '온보딩 지원을 붙인다', chosen: true }, { label: '연간 할인', rejected_reason_md: '계약 단가를 무너뜨린다' }], predictions: [{ kind: 'none', none_reason: '회의에서 정한 방침이라 수치 예상을 두지 않았다' }],
    source_id: 2, decided_at: T('2027-01-20'), refs: [{ ref_kind: 'url', url: 'https://example.com/contract-policy' }, { ref_kind: 'decision', decision_id: ids.d3 }] });
  check('사람의 결정도 같은 표에 쌓인다(결정권 표를 타지 않는다)', r.status === 'decided' && r.tier === null);
  await old.decisionBeliefs(r.decision_id, [{ belief_id: ids.belief2, role: 'assumed' }]);
  r = await call(who.job(T('2027-02-11')), 'decision_record', { state: 'draft', area: 'onboarding_copy', weight: 'small_reversible', title: '체험 시작 화면의 문구를 줄인다', chosen_md: '세 문장을 한 문장으로' });
  check('초안은 빠진 것이 있어도 저장되고, 정하려면 무엇이 더 필요한지 돌려준다', r.status === 'draft' && r.to_finalize.some((x) => x.field === 'rationale_md'));
  r = await call(who.job(T('2027-02-11', 10)), 'decision_record', { id: r.decision_id, state: 'final', rationale_md: '첫 화면에서 읽다 나가는 사람이 많다' });
  await old.decisionBeliefs(r.decision_id, [{ belief_id: ids.belief1, role: 'against', note: '이탈이 큰 곳은 요금제 화면이지만 이 문구도 손본다' }]);
  check('작고 되돌리기 쉬운 결정은 예상 없이 무엇을 왜 했는지만 남기고, 단독 결정 층으로 바로 정해진다', r.status === 'decided' && r.tier === 'sole');
  await call(who.job(T('2027-02-12')), 'decision_update', { id: r.decision_id, review_md: '바꾼 뒤 첫 화면 이탈이 조금 줄었다', add_refs: [{ ref_kind: 'knowledge', knowledge_name: `record-belief-${ids.belief1}` }] });
  r = await call(who.job(T('2027-02-12', 10)), 'decision_record', { state: 'draft', area: 'landing', title: '랜딩 첫 문장을 바꾼다', chosen_md: '가격 대신 시간을 앞세운다' });
  r = await call(who.job(T('2027-02-12', 11)), 'decision_update', { id: r.decision_id, status: 'cancelled', note: '브랜드 문구 개편과 겹쳐 접는다' });
  check('접은 결정은 까닭과 함께 남는다', r.status === 'cancelled');
  r = await call(who.job(T('2027-02-13')), 'decision_record', { state: 'final', area: 'landing', weight: 'significant', title: '랜딩의 요금제 표를 셋에서 둘로 줄인다', situation_md: '요금제 선택 화면에서 가장 많이 나간다',
    rationale_md: '고를 것이 줄면 덜 나간다', rationale_basis: 'data', options: [{ label: '둘로 줄인다', chosen: true }, { label: '그대로 두고 설명을 더한다', rejected_reason_md: '설명이 길어지면 더 나간다' }],
    predictions: [{ kind: 'signal', signal_md: '요금제를 묻는 문의가 줄어든다', due_at: T('2027-02-27'), confidence: 0.6 }], result_due_at: T('2027-02-27') });
  const d7 = r.decision_id;
  await old.decisionBeliefs(d7, [{ belief_id: ids.belief1, role: 'assumed' }]);
  const p7 = (await call(who.job(T('2027-02-13', 10)), 'decision_get', { id: d7 })).predictions[0].id;
  await call(who.job(T('2027-02-20')), 'decision_update', { id: d7, result_due_at: T('2027-02-28'), note: '문의 집계가 하루 늦는다' });
  await call(who.job(T('2027-02-28')), 'outcome_record', { prediction_id: p7, signal_observed: 'yes', method: 'observational', action_sensitive: 'unclear', confounders_md: '같은 주에 고객 지원 인력이 늘었다', interpretation_md: '요금제 문의가 줄었다' });
  await blocked(who.job(T('2027-02-28', 8)), 'review_record', { kind: 'checkin', participants: ['agent:conversion'], summary_md: '옛 이름의 입력', hold: true }, 'unknown_input', '도구가 모르는 입력(이름을 바꾸기 전의 hold)을 준다');
  const e3 = await blocked(who.job(T('2027-02-28', 8)), 'review_record', { kind: 'checkin', participants: ['agent:conversion'], summary_md: '요금제 표를 줄인 결정을 돌아봤다', items: [{ kind: 'decision', decision_id: d7 }] }, 'incomplete', '검토 안건에 없는 종류를 적으려 한다');
  check('틀린 종류를 적으면 쓸 수 있는 종류를 문구로 알려 준다', e3.message.includes('decision_review') && e3.message.includes('target_change'));
  r = await call(who.job(T('2027-02-28', 9)), 'review_record', { kind: 'checkin', participants: ['agent:conversion'], summary_md: '요금제 표를 줄인 결정을 돌아봤다', items: [{ kind: 'decision_review', decision_id: d7 }],
    assessments: [{ target_kind: 'decision', target_id: d7, dimension: 'process', rating: 'sound', rationale_md: '되돌릴 수 있는 범위였다' }], finalize: true });
  const rv = await call(who.job(T('2027-02-28', 9)), 'review_get', { id: r.review_id });
  check('에이전트 혼자 연 검토의 평가는 결정을 «돌아봄»으로 넘기지 못한다 · 검토를 되읽을 수 있다', r.status === 'held' && r.decisions_reviewed.length === 0 && rv.items.length === 1 && rv.assessments[0].assessor_kind === 'agent');
  await blocked(who.job(T('2027-02-28', 9)), 'goal_propose', { statement: '시험', criteria_md: '시험', owner: { agent: 'conversion' }, expectation: 'maybe', reason: '도구가 미리 거르지 않는 값' }, 'invalid', '도구가 미리 거르지 못한 값이 표의 제약에 걸린다');
  let due = await call(who.growth(T('2027-02-28', 10)), 'record_due', {});
  check('감시 주체의 밀린 것에 사후 검증이 뜬다', due.member.due.some((x) => x.kind === 'post_review' && x.ref === `decision:${d7}`));
  r = await call(who.growth(T('2027-02-28', 11)), 'assessment_add', { target_kind: 'decision', target_id: d7, dimension: 'process', rating: 'sound', rationale_md: '범위가 작고 되돌릴 수 있었다' });
  check('감시 주체가 평가를 남기면 결정이 «돌아봄»으로 넘어간다', r.decision_reviewed === true);

  await blocked(who.sales(T('2027-02-28', 12)), 'assessment_add', { target_kind: 'decision', target_id: d7, dimension: 'process', rating: 'sound', rationale_md: '시험' }, 'not_judge', '감시 주체도 책임자도 아닌 구성원이 결정의 과정을 평가하려 한다');
  // 사람이 정해진 결정을 뒤에 멈춘다 → «사람이 다르게 정했다»로 남고, 그 이유가 에이전트의 다음 실행에 전해진다
  r = await call(who.job(T('2027-03-03')), 'decision_record', { state: 'final', area: 'onboarding_copy', weight: 'small_reversible', title: '체험 시작 메일의 제목을 바꾼다', chosen_md: '«7일 무료»를 앞에 둔다', rationale_md: '열람률을 올리려고' });
  const d8 = r.decision_id;
  r = await call(who.growth(T('2027-03-04')), 'decision_update', { id: d8, status: 'cancelled', note: '«무료»를 앞세우면 스팸함으로 간다. 메일 제목은 마케팅 담당과 맞춘다' });
  const told = (await call(who.job(T('2027-03-04', 10)), 'agent_brief', {})).feedback.filter((x) => x.body_md.includes('체험 시작 메일의 제목을 바꾼다'));
  check('사람이 정해진 결정을 뒤에 멈추면 «사람이 다르게 정했다»로 남고, 그 이유가 에이전트의 피드백으로 한 번 남는다', r.status === 'cancelled' && (await call(who.growth(T('2027-03-04', 10)), 'decision_get', { id: d8 })).overridden === true
    && told.length === 1 && told[0].by === 'm-growth' && told[0].body_md.includes('스팸함으로 간다'));
  await old.belief(who.job(T('2027-03-04', 11)), { slot: { question: '고객에게 보내는 메일에서 이 회사가 피하는 것은 무엇인가', kind: 'criterion' }, claim: '메일 제목에 «무료»를 앞세우지 않는다. 메일 제목은 마케팅 담당과 맞춘다', confidence: 0.7,
    origin: 'human_override', origin_ref: `decision:${d8}`, evidence: [{ kind: 'statement', stance: 'support', body: '«무료»를 앞세우면 스팸함으로 간다(결정을 멈추며 한 말)', ref_kind: 'member', member: 'm-growth', lineage_key: `decision:${d8}` }],
    decision_id: d8, reason: '멈춘 이유를 판단 기준으로 남긴다' });

  // 실험의 예상은 «대조 집단과의 차이»로 적고, 서버가 차이로 판정한다
  r = await call(who.job(T('2027-03-05')), 'decision_record', { state: 'final', area: 'experiment', weight: 'significant', exploratory: true, title: '요금제를 둘로 줄인 흐름을 무작위 실험으로 본다',
    situation_md: '요금제 선택 화면에서 가장 많이 나간다는 믿음을 한 번 더 가른다', rationale_md: '랜딩의 문의는 줄었지만 전환에 준 영향은 모른다', rationale_basis: 'data',
    options: [{ label: '유입의 20%를 무작위로 나눠 2주 본다', chosen: true }, { label: '전체에 적용하고 앞뒤를 견준다', rejected_reason_md: '다른 변화와 섞인다' }],
    predictions: [{ kind: 'numeric', metric: 'paid_conversion', segment: 'experiment:two-plans', delta_vs: 'control', low: 0.1, high: 0.5, due_at: T('2027-03-19'), confidence: 0.6, falsify_md: '차이가 0.05 아래면 영향이 작다고 본다' }] });
  await old.decisionBeliefs(r.decision_id, [{ belief_id: ids.belief1, role: 'tested' }]);
  const d9 = r.decision_id, p9 = (await call(who.job(T('2027-03-05', 10)), 'decision_get', { id: d9 })).predictions[0].id;
  await call(who.sys(T('2027-03-19', 0)), 'metric_point_record', { metric: 'paid_conversion', points: [{ at: T('2027-03-15', 0), segment: 'experiment:two-plans', value: 3.45 }, { at: T('2027-03-15', 0), segment: 'control', value: 3.10 }] });
  r = await call(who.job(T('2027-03-19')), 'outcome_record', { prediction_id: p9, window: { from: T('2027-03-08', 0), to: T('2027-03-19', 0) }, preview: true });
  check('결과는 고치지 못하므로 먼저 미리 본다 — 읽힐 두 값과 판정을 돌려주고 아무것도 적지 않는다',
    r.preview === true && r.read.delta === 0.35 && r.in_range === true && (await call(who.job(T('2027-03-19')), 'decision_get', { id: d9 })).predictions[0].outcome === null);
  r = await call(who.job(T('2027-03-19')), 'outcome_record', { prediction_id: p9, window: { from: T('2027-03-08', 0), to: T('2027-03-19', 0) }, method: 'experiment', action_sensitive: 'yes', interpretation_md: '요금제를 둘로 줄인 집단의 전환이 0.35%p 높았다' });
  check('예상에 축과 견줄 축이 적혀 있으면 구간만 줘도 서버가 두 값을 읽고(3.45 · 3.10) 차이(0.35)로 판정한다',
    r.read.actual.value === 3.45 && r.read.baseline.value === 3.1 && r.read.baseline.segment === 'control' && r.judged.value === 0.35 && r.in_range === true && r.decision_status === 'measured');

  // ── 질문의 답 · 모름 · 닫기 ──
  const heard = async (at) => (await call(who.job(at), 'agent_brief', {})).feedback.map((x) => x.body_md);
  await blocked(who.job(T('2027-02-15')), 'question_answer', { id: ids.q2, answer: '계약서마다 다르다' }, 'human_only', '에이전트가 자기 질문에 스스로 답하려 한다');
  r = await call(who.sales(T('2027-02-15')), 'question_answer', { id: ids.q2, answer: '계약서마다 다르다. 영업 CRM 의 계약 탭에 있다' });
  check('질문의 답은 판정을 거치지 않고 그 에이전트의 피드백으로 남는다', r.status === 'answered' && r.feedback_id > 0
    && (await heard(T('2027-02-15', 9))).filter((x) => x.includes('환불 기한은 계약마다 다른가') && x.includes('CRM 의 계약 탭')).length === 1);
  await blocked(who.sales(T('2027-02-15', 9)), 'question_answer', { id: ids.q2, answer: '다시 답한다' }, 'bad_state', '이미 답한 질문에 다시 답하려 한다');
  r = await call(who.job(T('2027-02-15', 9)), 'question_raise', { id: ids.q2 });
  check('이미 답한 질문을 번호로 다시 물으면 그 답을 돌려준다', r.status === 'answered' && r.answer_md.includes('계약 탭') && r.answered_by === 'm-sales');
  //  옛 판이 받은 답은 믿음의 후보로 판정을 기다린다
  r = await old.belief(who.sales(T('2027-02-15')), { belief_id: ids.belief4, claim: '기업 계약 단가는 영업 CRM 의 계약 탭에 있다', confidence: 0.9, origin: 'human_statement', answers_question_id: ids.q1, evidence: [{ kind: 'statement', stance: 'support', body: '영업 CRM 의 계약 탭에 있다', ref_kind: 'member', member: 'm-sales' }], reason: '질문에 답했다' });
  cr = await call(who.ceo(T('2027-02-15', 10)), 'change_get', { id: r.change_request_id });
  check('대기 중이던 옛 답은 관리자의 판정을 기다린다', cr.status === 'proposed' && cr.judge === 'role:admin');
  r = await approve(who.ceo(T('2027-02-15', 10)), r.change_request_id);
  const b4 = await call(who.growth(T('2027-02-15', 11)), 'belief_get', { id: ids.belief4 });
  check('대기 중이던 옛 답이 채택되면 그 자리의 첫 판이 되고 질문이 닫힌다', b4.status === 'active' && b4.current.claim.includes('CRM') && b4.open_question === null);
  r = await call(who.ceo(T('2027-02-15', 13)), 'question_answer', { id: ids.q3, state: 'unknown', note: '아직 정하지 않았다. 3월 이사회 뒤에 정한다' });
  const b3 = await call(who.ceo(T('2027-02-15', 14)), 'belief_get', { id: ids.belief3 });
  check('«모른다»도 답이다 — 옛 화면이 보낸 꼴도 받고, 믿음의 판은 만들지 않는다', r.status === 'answered' && b3.current === null && b3.open_question === null);
  check('볼 사람을 정해 둔 질문의 답은 그 질문을 볼 수 있는 자리에서만 실린다', !(await heard(T('2027-02-15', 15))).some((x) => x.includes('이사회'))
    && (await call(who.ceo(T('2027-02-15', 15)), 'agent_brief', { agent: 'conversion' })).feedback.some((x) => x.body_md.includes('모른다 — 아직 정하지 않았다')));
  r = await call(who.job(T('2027-02-16')), 'question_raise', { question: '요금제 화면을 개편한 뒤에도 같은가', reason: 'stale', task_id: 101 });
  check('물을 사람을 적지 않으면 책임자에게 묻는다', r.status === 'asked' && r.ask_whom === 'm-growth');
  r = await call(who.growth(T('2027-02-17')), 'question_answer', { id: r.question_id, close: '개편이 끝난 뒤 다시 묻는다' });
  check('답하지 않고 닫을 수 있다', r.status === 'closed');

  // ── 잠긴 자료만을 근거로 한 옛 믿음은 그 자료를 볼 수 있는 사람만 읽는다 ──
  r = await old.belief(who.chat('m-ceo', T('2027-02-18'), 'box-conv-0218'), { slot: { question: '가격 인상 검토는 어디까지 진행됐나', kind: 'fact' }, claim: '내년 가격 인상을 검토하고 있다', confidence: 0.9,
    origin: 'source_extract', origin_ref: 'source:3', evidence: [{ kind: 'excerpt', stance: 'support', body: '내년 가격 인상 검토', source_id: 3 }], reason: '경영진 메모에 있다' });
  const b5 = r.belief_id;
  r = await approve(who.ceo(T('2027-02-18', 9)), r.change_request_id);
  check('채택될 때 서버가 믿음의 공개범위를 그 자료에 맞춰 좁혔다', r.status === 'applied' && r.narrowed === true);
  await blocked(who.growth(T('2027-02-18', 10)), 'belief_get', { id: b5 }, 'not_found', '자료를 볼 수 없는 구성원이 그 자료에서 나온 믿음을 읽으려 한다');
  await approve(who.ceo(T('2027-02-19')), await old.deprecate(who.ceo(T('2027-02-19')), b5, '검토가 끝나 더 묻지 않는다'));
  check('대기 중이던 옛 자리의 폐기도 판정된다', (await call(who.ceo(T('2027-02-19', 10)), 'belief_get', { id: b5 })).status === 'deprecated');

  // ── 목적: 팀의 것 · 사람의 것 · 연결 · 목표치 고침 · 닫기 ──
  r = await call(who.ceo(T('2027-02-14')), 'goal_propose', { statement: '올해 유료 고객을 두 배로 늘린다', criteria_md: '연말 유료 고객 수가 연초의 두 배', owner: { team: 1 }, expectation: 'aspirational',
    period_start: '2027-01-01', period_end: '2027-12-31', review_every: 'quarter', measures: [{ metric: 'paid_conversion', role: 'context' }], reason: '올해의 방향', apply: true });
  const goalTop = r.goal_id;
  const top = await call(who.ceo(T('2027-02-14', 9)), 'goal_get', { id: goalTop });
  await call(who.growth(T('2027-02-14', 10)), 'metric_define', { key: 'onboarding_guide_done', label: '온보딩 안내서 완성', class: 'PI', concept_md: '새 고객이 혼자 시작할 수 있는 안내서가 있는가',
    def: { kind: 'completion', measured_by: 'member', how_md: '안내서 지식의 주소를 증거로 낸다', grain: 'month' } });
  r = await call(who.growth(T('2027-02-14', 11)), 'goal_propose', { statement: '새 고객이 혼자 시작할 수 있게 한다', criteria_md: '안내서가 있고, 지원 문의 없이 첫 결제까지 간 고객이 있다', owner: { member: 'm-growth' }, expectation: 'learning', visibility: 'members',
    measures: [{ metric: 'onboarding_guide_done', role: 'primary', proxy_rationale_md: '안내서가 있어야 혼자 시작할 수 있다', low: 1, milestones: [{ on: '2027-03-01', value: 0.5 }], due_on: '2027-03-31' }],
    links: [{ to_goal_id: goalTop, kind: 'derived' }], reason: '온보딩을 사람 손에서 뗀다', apply: true });
  const goalMine = r.goal_id;
  await call(member('m-growth', T('2027-03-01'), 'box-m-0301'), 'metric_point_record', { metric: 'onboarding_guide_done', points: [{ at: T('2027-03-01', 0), done: true, evidence_ref: 'knowledge:onboarding-guide', note: '초안을 올렸다' }] });
  await blocked(who.growth(T('2027-03-02')), 'goal_propose', { goal_id: ids.goal, intent: 'measures', links_add: [{ to_goal_id: goalTop, kind: 'causal' }], reason: '근거 없이 잇는다', apply: true }, 'incomplete', '근거를 적지 않고 목적 사이의 인과를 이으려 한다');
  r = await call(who.growth(T('2027-03-02')), 'goal_propose', { goal_id: ids.goal, intent: 'measures', measures_change: [{ id: m1, baseline: 2.95, target: 3.10 }],
    links_add: [{ to_goal_id: goalTop, kind: 'causal', basis_md: '전환이 오른 달에 유료 고객 수도 함께 늘었다' }, { to_goal_id: goalTop, kind: 'from_measure', measure_id: top.measures[0].id }], reason: '계산법이 바뀌어 기준선과 목표를 다시 잡는다', apply: true });
  const cg = await call(who.growth(T('2027-03-02', 10)), 'change_get', { id: r.change_request_id });
  check('기준선을 다시 잡자 «계산법이 바뀐 뒤 그대로»가 밀린 것에서 빠졌다', !(await call(who.job(T('2027-03-02', 11)), 'record_due', {})).agent.due.some((x) => x.kind === 'baseline_stale'));
  check('목표치를 고치면 고치기 전 값이 변경안에 남는다(3.10 → 3.26 이 2.95 → 3.10 으로)', cg.detail.before.measures[0].baseline === 3.1 && cg.detail.before.measures[0].target === 3.26);
  const mine = await call(who.growth(T('2027-03-31')), 'goal_get', { id: goalMine });
  await call(who.growth(T('2027-03-31', 9)), 'goal_propose', { goal_id: goalMine, intent: 'measures', measures_drop: [{ id: mine.measures[0].id, note: '안내서는 끝났다' }], reason: '끝난 지표를 뺀다', apply: true });
  await call(who.growth(T('2027-03-31', 10)), 'goal_propose', { goal_id: goalMine, intent: 'close', close: { status: 'carried_over', note: '문의 없이 결제한 고객은 다음 분기에 본다' }, reason: '분기를 닫는다', apply: true });
  await blocked(who.sales(T('2027-03-31', 11)), 'goal_get', { id: goalMine }, 'not_found', '대상이 아닌 구성원이 잠긴 목적을 읽으려 한다');

  // ── 지표: 계산식 연결 · 연결 내리기 · 지표 내리기 ──
  await call(who.growth(T('2027-03-31', 12)), 'metric_propose', { intent: 'link', add: [{ from: 'refund_30d', to: 'paid_conversion', kind: 'formula', formula: 'net_conversion = paid_conversion * (1 - refund_30d / 100)' }], reason: '환불을 뺀 전환을 같이 본다', apply: true });
  const mg = await call(who.growth(T('2027-03-31', 13)), 'metric_get', { key: 'paid_conversion' });
  check('지표 하나로 뜻 · 계산법의 판 · 관측 · 연결을 읽는다', mg.defs.length === 2 && mg.defs[0].until && mg.points.length >= 4 && mg.links.length === 3);
  await call(who.growth(T('2027-03-31', 14)), 'metric_propose', { intent: 'link', retire: [mg.links.find((l) => l.kind === 'paired').id], reason: '짝 지표는 가드레일로만 본다', apply: true });
  r = await call(who.growth(T('2027-04-01')), 'metric_propose', { intent: 'retire', metric: 'onboarding_guide_done', reason: '안내서가 끝나 더 재지 않는다', apply: true });
  check('쓰는 목적이 없는 지표를 내리는 것은 관리자의 판정을 기다린다', r.status === 'proposed' && r.judge === 'role:admin');
  await call(who.ceo(T('2027-04-01', 10)), 'change_review', { id: r.change_request_id, action: 'approve' });

  // ── 옛 원칙: 전사로 올리기 · 내리기 ──
  r = await approve(who.ceo(T('2027-02-20')), await old.promote(who.ceo(T('2027-02-20')), p2, '가격을 건드리는 모든 에이전트에 해당한다'));
  check('대기 중이던 «전사로 올리기»가 판정된다', r.status === 'applied' && r.principle_id > 0);
  r = await approve(who.growth(T('2027-02-20', 10)), await old.principle(who.growth(T('2027-02-20', 10)), { agent: 'conversion', retire: [{ id: pNew, note: '마케팅 일정표가 실험 도구에 붙어 저절로 확인된다' }], reason: '도구가 대신한다' }));
  check('대기 중이던 «원칙 내리기»가 판정된다', r.status === 'applied');
  const shared = (await approve(who.ceo(T('2027-02-20', 11)), await old.principle(who.ceo(T('2027-02-20', 11)), { company: true, add: [{ statement: '고객에게 보내는 글은 두 사람이 본다', rationale_md: '잘못 나간 글은 되돌릴 수 없다' }] }))).principle_ids[0];
  const left = async (ctx) => (await call(ctx, 'agent_list', {})).company_principles;
  const listed = await left(who.ceo(T('2027-02-20', 12)));
  check('남아 있는 웍스 공통 원칙은 관리자에게만 보인다', listed.length > 0 && listed.every((x) => x.statement && !('agent_id' in x)) && listed.some((x) => x.id === shared && x.rationale_md === '잘못 나간 글은 되돌릴 수 없다')
    && !listed.some((x) => x.id === pNew) && await left(who.growth(T('2027-02-20', 12))) === undefined && await left(who.job(T('2027-02-20', 12))) === undefined);
  await blocked(who.growth(T('2027-02-20', 12)), 'principle_retire', { id: shared, note: '시험' }, 'not_judge', '관리자가 아닌 구성원이 웍스 공통 원칙을 내리려 한다');
  await blocked(who.job(T('2027-02-20', 12)), 'principle_retire', { id: shared, note: '시험' }, 'human_only', '에이전트가 웍스 공통 원칙을 내리려 한다');
  await blocked(who.ceo(T('2027-02-20', 12)), 'principle_retire', { id: shared }, 'incomplete', '까닭 없이 웍스 공통 원칙을 내리려 한다');
  await blocked(who.ceo(T('2027-02-20', 12)), 'principle_retire', { id: pNew, note: '시험' }, 'not_found', '에이전트의 원칙을 공통 원칙으로 알고 내리려 한다');
  r = await call(who.ceo(T('2027-02-20', 12)), 'principle_retire', { id: shared, note: '발송 도구가 두 사람의 확인을 받는다' });
  check('관리자가 웍스 공통 원칙을 내린다 — 변경 이력이 남고 다음부터 싣지 않는다', r.status === 'applied' && !(await call(who.job(T('2027-02-20', 13)), 'agent_brief', {})).principles.some((x) => x.id === shared)
    && (await call(who.ceo(T('2027-02-20', 13)), 'change_get', { id: r.change_request_id })).status === 'applied'
    && !((await left(who.ceo(T('2027-02-20', 13)))) ?? []).some((x) => x.id === shared));
  await blocked(who.ceo(T('2027-02-20', 14)), 'principle_retire', { id: shared, note: '다시' }, 'bad_state', '이미 내린 공통 원칙을 다시 내리려 한다');

  // ── 검토: 스스로 여는 점검 · 사람이 화면에서 하는 채점 · 건너뜀 ──
  r = await call(who.job(T('2027-02-21')), 'review_record', { kind: 'checkin', goal_id: ids.goal, period_start: '2027-02-15', period_end: '2027-02-21', participants: ['agent:conversion'],
    summary_md: '이번 주: 요금제 표를 줄였다. 전환은 아직 목표 아래다', knowledge_name: `record-goal-${ids.goal}`,
    assessments: [{ target_kind: 'goal', target_id: ids.goal, dimension: 'attainment', computed_score: 0.4, judged_score: 0.5, rationale_md: '계산법이 바뀐 뒤의 기준선으로 보면 절반쯤 왔다' }], finalize: true });
  check('사람이 참여하지 않은 점검은 에이전트가 스스로 연다', r.status === 'held');
  r = await call(who.growth(T('2027-03-31', 15)), 'review_record', { kind: 'grading', agent: 'conversion', goal_id: ids.goal, period_start: '2027-01-01', period_end: '2027-03-31', participants: ['m-growth'], summary_md: '분기 채점',
    assessments: [{ target_kind: 'goal_measure', target_id: m1, dimension: 'attainment', computed_score: 0.6, judged_score: 0.7, rationale_md: '계산법이 바뀐 것을 감안해 올렸다' },
      { target_kind: 'agent', target_id: 1, dimension: '판단의 질', rating: '나아짐', rationale_md: '믿음을 먼저 가르고, 뒤집힌 이유를 원칙으로 남겼다' }], finalize: true });
  check('사람이 화면에서 적은 검토는 그 자리에서 확정된다', r.status === 'held');
  r = await call(who.job(T('2027-03-01', 9)), 'review_record', { kind: 'checkin', goal_id: ids.goal, participants: ['agent:conversion'], summary_md: '연휴로 건너뜀', status: 'skipped' });

  // ── 멈춤 · 경계 · 재시도 열쇠 ──
  await call(who.growth(T('2027-04-02')), 'agent_define', { key: 'conversion', stage: 'paused', reason: '가격 개편 동안 멈춘다', apply: true });
  await blocked(who.job(T('2027-04-02', 10)), 'question_raise', { question: '멈춘 동안의 질문', reason: 'unknown' }, 'agent_stopped', '멈춘 에이전트가 기록을 쓰려 한다');
  const br = await call(who.job(T('2027-04-02', 11)), 'agent_brief', {});
  check('멈춘 에이전트도 읽기는 된다 · 받는 글에 전사 원칙이 함께 온다', br.agent.stage === 'paused' && br.principles.some((x) => x.company));
  check('다음 실행이 이어받을 것이 받는 글에 실린다 — 끝난 결정 셋의 결과와 돌아본 글 · 마지막 검토의 요약',
    br.recent_decisions.length === 3 && br.recent_decisions.some((x) => x.outcomes.length && x.outcomes[0].interpretation_md) && br.last_review && br.last_review.summary_md.length > 0);
  await call(who.growth(T('2027-04-03')), 'agent_define', { key: 'conversion', stage: 'working', reason: '다시 연다', apply: true });
  await call(who.ceo(T('2027-04-04')), 'boundary_propose', { add: [{ all_agents: true, statement: '고객의 개인 정보를 외부 도구에 붙여 넣지 않는다', risk_md: '유출 · 법적 책임', severity: 'block' }], reason: '모든 에이전트에 건다', apply: true });
  const ov1 = await call(who.growth(T('2027-04-04', 9)), 'agent_overview', { agent: 'conversion' });
  await call(who.ceo(T('2027-04-04', 10)), 'boundary_propose', { agent: 'conversion', retire: [{ id: ov1.boundaries.find((x) => x.goal_id).id, note: '결제 시스템이 동의 없이는 금액을 바꾸지 못하게 막는다' }], reason: '시스템이 대신 막는다', apply: true });
  await call(who.job(T('2027-04-05')), 'question_raise', { question: '행사 할인의 하한은 누가 정하나', reason: 'unknown', op_key: 'job-9200:1' });
  await blocked(who.job(T('2027-04-05', 10)), 'review_record', { kind: 'checkin', summary_md: '다른 호출', op_key: 'job-9200:1' }, 'op_key_reused', '다른 도구의 호출에 쓴 열쇠를 다시 쓴다');

  // ── 목록 읽기 ──
  const al = await call(who.growth(T('2027-04-05', 11)), 'agent_list', {});
  const dl = await call(who.growth(T('2027-04-05', 12)), 'decision_list', { agent: 'conversion', belief_id: ids.belief1 });
  check('에이전트 목록 2 · 옛 믿음 1 에 기댄 결정을 믿음으로 거꾸로 찾는다(5건)', al.agents.length === 2 && dl.decisions.length === 5);
  const ov2 = await call(who.growth(T('2027-04-05', 13)), 'agent_overview', { agent: 'conversion' });
  check('단계의 이력이 남는다(수습 → 일하는 중 → 멈춤 → 일하는 중)', ov2.stages.map((x) => x.to).join('>') === 'probation>working>paused>working');
  await call(who.sys(T('2027-04-05', 23)), 'draw_docs', {});
  // ── 결정권의 강제(끝에서 본다 — 앞의 확인들을 흔들지 않게) ──
  await call(who.growth(T('2027-04-06')), 'right_propose', { agent: 'conversion', area: 'legal', tier: 'forbidden', limits: { tools: ['contract_sign', 'store_sql'] }, basis_md: '계약은 법무가 정한다', reason: '계약은 맡기지 않는다', apply: true });
  check('금지된 유형이 둘이면 묶인 도구가 합쳐진다(겹치는 이름은 한 번)', JSON.stringify(await h.deniedTools('conversion')) === JSON.stringify(['contract_sign', 'refund_issue', 'store_sql']));
  await call(who.growth(T('2027-04-07')), 'right_propose', { agent: 'conversion', area: 'refund', tier: 'pre_approval', basis_md: '환불 기준이 문서로 정리됐다', reason: '사람이 승인하면 하게 한다', apply: true });
  check('층이 금지가 아니게 되면 그 유형의 도구는 더는 빠지지 않는다(한도에 적힌 도구 이름은 그대로 남아도)', JSON.stringify(await h.deniedTools('conversion')) === JSON.stringify(['contract_sign', 'store_sql']));
  await call(who.ceo(T('2027-04-08')), 'agent_define', { key: 'conversion', stage: 'retired', reason: '전환 목표를 사람이 다시 맡는다', apply: true });
  check('물러난 담당에게 빠질 도구가 없다', (await h.deniedTools('conversion')).length === 0);
}
