// =====================================================================
// 읽기 도구 — 쓰임새에 맞춘 모양으로 돌려준다(표의 행을 그대로 내놓지 않는다)
//  · agent_brief   에이전트가 깨어날 때 받는 글의 재료: 목적 · 잣대 · 넘으면 안 되는 선 · 결정권 · 일하는 방식 · 관련 믿음 · 밀린 것
//  · record_due    밀린 것 — 표에서 계산한다(저장하지 않는다). 에이전트의 것과 사람의 것
//  · record_inbox  사람이 판정할 것 — 무엇이 무엇으로 바뀌는지와 근거를 함께
//  · agent_overview 화면의 «한눈에» 가 쓰는 한 번의 읽기
//  · *_get · *_find · record_resolve
//  공개범위: 목적 · 믿음은 자리의 공개범위로, 근거 줄은 가리키는 자료의 공개범위로 거른다(보는 사람 = ctx.member, 관리자는 거르지 않는다).
// =====================================================================
import { isSlackTransport } from "../../org/bridge/plan.js";
import { orgTimezone } from "../../org/timezone.js";
import { agentGuidance, pinnedEntry, principleStatement } from "./guidance-memory.js";
import { guidanceGiven } from "./run-instructions.js";
import { nodeUsable, runChoiceOf } from "./run-setup.js";
import { fail, day, num, agentByKey, metricByKey, openVersion, rightFor, judgeOf, canSeeRecord, visSql, srcVisSql, sha256, steeredBy,
  type Q, type RecordCtx, type Row, type Def, type ToolMeta } from "./service.js";
import { runsOfAgent, feedbackOf, routineStatusOf, readOr } from "./agent-run.js";
import { ALWAYS_TOOLS } from "./access-spec.js";
import { agentToolChoices } from "./agent-tools.js";
import { agentChangeEffect, effectiveRequesters, likesMember, normalizeRequesters, normalizeWrites, personMayRequest, toolsOffOf, type Requester, type WriteScope } from "./agent-spec.js";
import { audienceOf, exposureOf, workspacePeople } from "./exposure.js";
import { identitySummary } from "./agent-member.js";
import { legacyIdentity } from "./legacy-identity.js";
import { currentToolName } from "../../mcp/tool-names.js";
import { isDefaultAgent } from "./default-agent.js";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type V = any;   // 입력 · 행에서 꺼낸 값 — 꼴은 도구 정의(spec.ts)와 스키마(v6/schema/record.ts)가 정한다

const R: ToolMeta = { kind: 'read', surfaces: ['mcp', 'web', 'system'] };
/**
 * 목적에 딸린 행(결정 · 검토)을 보는 사람의 공개범위로 거르는 조건 — 잠긴 목적에 딸린 것은 그 목적을 볼 수 있는 사람에게만, 목적이 없는 것은 누구에게나.
 *  alias 는 goal_id 칸이 있는 표의 별칭, $p 는 보는 사람의 구성원 id. 에이전트 자신의 실행도 그 실행을 돌리는 구성원의 공개범위를 따른다.
 */
const goalVis = (c: RecordCtx, alias: string, p: number): string => `(${alias}.goal_id IS NULL OR EXISTS (SELECT 1 FROM goal vg WHERE vg.id = ${alias}.goal_id AND ${visSql(c, 'goal', 'vg', p)}))`;
/** 반영된 변경안의 한 줄(판의 note)에는 목적의 문장 · 결정의 제목 · 믿음의 주장이 실린다 — 그 대상을 볼 수 있는 사람에게만 그 한 줄을 보인다. */
async function canSeeChange(q: Q, c: RecordCtx, cr: Row): Promise<boolean> {
  const p = cr.payload ?? {};
  if (String(cr.kind).startsWith('belief')) return canSeeRecord(q, c, 'belief', await q.one(`SELECT * FROM belief WHERE id=$1`, [p.belief_id ?? cr.target_id]));
  if (cr.target_kind === 'goal') return canSeeRecord(q, c, 'goal', await q.one(`SELECT * FROM goal WHERE id=$1`, [cr.target_id]));
  if (cr.kind === 'decision_approval') {
    const d = await q.one(`SELECT goal_id FROM decision WHERE id=$1`, [cr.target_id]);
    return !d?.goal_id || canSeeRecord(q, c, 'goal', await q.one(`SELECT * FROM goal WHERE id=$1`, [d.goal_id]));
  }
  if (cr.kind === 'boundary_change') {   // 목적에 딸린 선 — 더하는 선의 목적, 내리는 선의 목적을 다 볼 수 있어야 한다
    const goalIds: unknown[] = ((p.add ?? []) as Row[]).map((b) => b.goal_id).filter((x) => x != null);
    for (const b of (p.retire ?? []) as Row[]) { const row = await q.one(`SELECT goal_id FROM boundary WHERE id=$1`, [b.id]); if (row?.goal_id != null) goalIds.push(row.goal_id); }
    for (const gid of goalIds) if (!(await canSeeRecord(q, c, 'goal', await q.one(`SELECT * FROM goal WHERE id=$1`, [gid])))) return false;
  }
  return true;
}
const hiddenNote = (kind: string): string => `${KIND_LABEL[kind] ?? kind} — 볼 수 없는 내용`;
export const KIND_LABEL: Readonly<Record<string, string>> = { goal_propose: '목적 제안', goal_revise: '목적 고침', goal_close: '목적 닫기', goal_objection: '목적에 대한 이의', measure_set: '지표 · 목표치',
  metric_def_change: '계산법 바꾸기', metric_link_change: '지표 연결', metric_retire: '지표 내리기', boundary_change: '경계', right_change: '결정권',
  belief_add: '새 믿음', belief_decision: '믿음 후보 판정', belief_deprecate: '믿음 폐기', principle_change: '원칙', principle_promote: '원칙을 전사로',
  decision_approval: '결정 승인', agent_change: '에이전트', migration: '옮기기' };
export const TIER_LABEL: Readonly<Record<string, string>> = { forbidden: '금지', pre_approval: '사전 승인', post_review: '사후 검증', sole: '단독 결정' };
const CADENCE_DAYS: Readonly<Record<string, number>> = { day: 1, week: 7, month: 31, quarter: 92 };
const EVERY_KO: Readonly<Record<string, string>> = { day: '매일', week: '매주', month: '매달', quarter: '분기마다' };
const addDays = (t: string | Date, n: number): Date => new Date(new Date(t).getTime() + n * 86400000);

async function goalView(q: Q, c: RecordCtx, g: Row, { tail = 0 }: { tail?: number } = {}): Promise<Row> {
  const measures = await q.all(`
    SELECT gm.id, gm.metric_id, m.key AS metric, m.label, m.unit, gm.role, gm.proxy_rationale_md, gm.baseline::float8 AS baseline, gm.target::float8 AS target,
           gm.low::float8 AS low, gm.high::float8 AS high, gm.direction, gm.due_on::text AS due_on, gm.target_rule_md,
           d.id AS def_id, d.valid_from AS def_since, d.change_note AS def_note, d.measured_by, d.audited_by,
           (SELECT count(*)::int FROM metric_def x WHERE x.metric_id = m.id) AS def_versions
      FROM goal_measure gm JOIN metric m ON m.id = gm.metric_id LEFT JOIN metric_def d ON d.metric_id = m.id AND d.valid_to IS NULL
     WHERE gm.goal_id = $1 AND gm.status = 'active'
     ORDER BY CASE gm.role WHEN 'primary' THEN 0 WHEN 'guardrail' THEN 1 ELSE 2 END, gm.id`, [g.id]);
  for (const x of measures) {
    const pts = await q.all(`SELECT p.at, p.value::float8 AS value, p.metric_def_id AS def_id, p.variation FROM metric_point p JOIN metric_def d ON d.id = p.metric_def_id
                              WHERE d.metric_id = $1 AND p.segment = '' AND p.value IS NOT NULL ORDER BY p.at`, [x.metric_id]);
    const last = pts.filter((p: V) => p.def_id === x.def_id).at(-1);       // 지금 쓰는 계산법으로 잰 마지막 값
    x.latest = last ? { at: day(last.at), value: last.value } : null;
    x.points = (tail ? pts.slice(-tail) : pts).map((p: V) => ({ at: day(p.at), value: p.value, def_id: p.def_id, variation: p.variation }));
    x.def_since = day(x.def_since);
    delete x.metric_id;
  }
  const objections = (await q.all(`SELECT id, proposed_by, reason, status, reviewed_by, decision_note, created_at FROM change_request WHERE kind='goal_objection' AND target_id=$1 ORDER BY id`, [g.id]))
    .map((o: V) => ({ ...o, created_at: day(o.created_at) }));
  return { id: g.id, statement: g.statement, criteria_md: g.criteria_md, rationale_md: g.rationale_md, expectation: g.expectation, status: g.status,
    period: g.period_start ? [day(g.period_start), day(g.period_end)] : null, review_every: g.review_every, sponsor: g.sponsor_member, visibility: g.visibility, measures, objections };
}

async function decisionView(q: Q, c: RecordCtx, d: Row, { full = true }: { full?: boolean } = {}): Promise<Row> {
  const preds = await q.all(`
    SELECT p.id, p.kind, m.key AS metric, m.label AS metric_label, m.unit, p.metric_def_id, p.segment, p.delta_vs, p.low::float8 AS low, p.high::float8 AS high, p.signal_md, p.due_at, p.confidence::float8 AS confidence, p.falsify_md, p.none_reason,
           o.id AS outcome_id, o.metric_def_id AS measured_def_id, o.baseline_value::float8 AS baseline_value, o.actual_value::float8 AS actual_value, o.in_range, o.signal_observed, o.method, o.action_sensitive,
           o.confounders_md, o.interpretation_md, o.measured_by, o.measured_at
      FROM decision_prediction p LEFT JOIN metric m ON m.id = p.metric_id LEFT JOIN decision_outcome o ON o.prediction_id = p.id
     WHERE p.decision_id = $1 ORDER BY p.id`, [d.id]);
  const predictions = preds.map((p: V) => ({ id: p.id, kind: p.kind, metric: p.metric, metric_label: p.metric_label, unit: p.unit, metric_def_id: p.metric_def_id, segment: p.segment, delta_vs: p.delta_vs, low: p.low, high: p.high, signal_md: p.signal_md,
    due: day(p.due_at), confidence: p.confidence, falsify_md: p.falsify_md, none_reason: p.none_reason,
    outcome: p.outcome_id ? { id: p.outcome_id, metric_def_id: p.measured_def_id, def_changed: p.kind === 'numeric' && p.measured_def_id !== p.metric_def_id, baseline: p.baseline_value, actual: p.actual_value,
      in_range: p.in_range, signal_observed: p.signal_observed, method: p.method, action_sensitive: p.action_sensitive, confounders_md: p.confounders_md, interpretation_md: p.interpretation_md,
      measured_by: p.measured_by, measured_at: day(p.measured_at) } : null }));
  const beliefs = await q.all(`
    SELECT db.role, db.note, v.id AS version_id, v.belief_id, b.question, v.claim, v.confidence::float8 AS confidence, v.closed_as, cur.id AS now_version_id, cur.claim AS now_claim
      FROM decision_belief db JOIN belief_version v ON v.id = db.belief_version_id JOIN belief b ON b.id = v.belief_id
      LEFT JOIN belief_version cur ON cur.belief_id = v.belief_id AND cur.valid_to IS NULL
     WHERE db.decision_id = $1 AND ${visSql(c, 'belief', 'b', 2)} ORDER BY v.belief_id, db.role`, [d.id, c.member]);
  const effects = await q.all(`
    SELECT e.id, e.belief_id, e.version_id, e.candidate_id, e.stance, e.counted, e.body, b.question
      FROM belief_evidence e JOIN belief b ON b.id = e.belief_id
     WHERE e.lineage_key = $1 AND e.kind = 'outcome' AND ${visSql(c, 'belief', 'b', 2)} ORDER BY e.id`, [`decision:${d.id}`, c.member]);
  const assessments = await q.all(`
    SELECT s.dimension, s.rating, s.judged_score::float8 AS judged_score, s.rationale_md, s.assessor_kind, s.assessor, s.review_id, (s.review_id IS NOT NULL AND r.status <> 'held') AS provisional
      FROM assessment s LEFT JOIN review r ON r.id = s.review_id WHERE s.target_kind = 'decision' AND s.target_id = $1 ORDER BY s.id`, [d.id]);
  const agent = d.agent_id ? await q.one(`SELECT key FROM agent WHERE id=$1`, [d.agent_id]) : null;
  const out = { id: d.id, title: d.title, area: d.area, weight: d.weight, status: d.status, actor: agent ? `agent:${agent.key}` : d.actor_member, steered_by: d.steered_by ?? null, exploratory: d.exploratory,
    tier: d.tier_used, right_id: d.right_id, approver: d.approver, overridden: d.overridden, override_reason_md: d.override_reason_md, decided: day(d.decided_at), result_due: day(d.result_due_at),
    created: day(d.created_at), release_id: d.release_id, goal_id: d.goal_id, chosen_md: d.chosen_md, predictions, beliefs, effects, assessments };
  if (!full) return out;
  Object.assign(out, { situation_md: d.situation_md, rationale_md: d.rationale_md, rationale_basis: d.rationale_basis, revert_md: d.revert_md, review_md: d.review_md, cancel_note: d.cancel_note,
    session_id: d.session_id, agent_job_id: d.agent_job_id, activity_id: d.activity_id, source_id: d.source_id,
    options: await q.all(`SELECT seq, label, description_md, chosen, rejected_reason_md FROM decision_option WHERE decision_id=$1 ORDER BY seq`, [d.id]),
    refs: await q.all(`SELECT how, ref_kind, knowledge_name, source_id, metric_def_id, ref_decision_id, url, query, rank FROM decision_ref WHERE decision_id=$1 ORDER BY id`, [d.id]),
    projects: (await q.all(`SELECT dp.project_id, p.name FROM decision_project dp JOIN project p ON p.id = dp.project_id WHERE dp.decision_id=$1`, [d.id])),
    changes: (await q.all(`SELECT id, kind, status, reviewed_by, decision_note FROM change_request WHERE decision_id=$1 ORDER BY id`, [d.id])).map((x: V) => ({ ...x, kind_label: KIND_LABEL[x.kind] })) });
  return out;
}

async function beliefView(q: Q, c: RecordCtx, b: Row, { full = true }: { full?: boolean } = {}): Promise<Row> {
  const versions = (await q.all(`SELECT id, state, claim, confidence::float8 AS confidence, support_n, refute_n, last_tested_at, valid_from, valid_to, closed_as, close_note, created_by, change_request_id
                                   FROM belief_version WHERE belief_id=$1 ORDER BY valid_from, id`, [b.id]))
    .map((v: V) => ({ ...v, last_tested_at: day(v.last_tested_at), since: day(v.valid_from), until: day(v.valid_to), valid_from: undefined, valid_to: undefined, open: !v.valid_to }));
  const current = versions.find((v: V) => v.open) ?? null;
  const candidates = (await q.all(`SELECT id, state, claim, confidence::float8 AS confidence, origin, origin_ref, relation, relation_note, status, duplicate_of, decision_reason, decided_by, created_by, created_at, change_request_id
                                     FROM belief_candidate WHERE belief_id=$1 ORDER BY id`, [b.id])).map((x: V) => ({ ...x, created_at: day(x.created_at) }));
  const total = (await q.one(`SELECT count(*)::int AS n FROM belief_evidence WHERE belief_id=$1`, [b.id])).n;
  const evidence = await q.all(`
    SELECT e.id, e.candidate_id, e.version_id, e.kind, e.stance, e.body, e.ref_kind, e.source_id, s.title AS source_title, e.knowledge_name, e.outcome_id, e.url, e.method, e.counted, e.lineage_key, e.stated_on::text AS stated_on, e.created_by
      FROM belief_evidence e LEFT JOIN source s ON s.id = e.source_id WHERE e.belief_id=$1 AND ${srcVisSql(c, 'e', 2)} ORDER BY e.id`, [b.id, c.member]);
  const question = await q.one(`SELECT id, question, reason, ask_whom, status, ask_count FROM open_question WHERE belief_id=$1 AND status IN ('open','asked')`, [b.id]);
  const metric = b.metric_id ? await q.one(`SELECT key, label FROM metric WHERE id=$1`, [b.metric_id]) : null;
  const out = { id: b.id, question: b.question, kind: b.kind, scope_md: b.scope_md, status: b.status, visibility: b.visibility, metric: metric?.key ?? null, metric_label: metric?.label ?? null,
    current, pending: candidates.filter((x: V) => x.status === 'pending'), open_question: question, history: versions.filter((v: V) => !v.open) };
  if (!full) return out;
  return { ...out, candidates, evidence, evidence_hidden: total - evidence.length,
    used_by: await q.all(`SELECT d.id AS decision_id, d.title, d.status, db.role, db.belief_version_id AS version_id FROM decision_belief db JOIN decision d ON d.id = db.decision_id
                            JOIN belief_version v ON v.id = db.belief_version_id WHERE v.belief_id=$1 AND ${goalVis(c, 'd', 2)} ORDER BY d.id, db.role`, [b.id, c.member]) };
}

// 변경안을 판정하는 사람이 보는 모양 — 무엇이 무엇으로 바뀌나(effect)와 근거(detail)
/**
 * 그 에이전트의 구성원 — 책임자 · 관리자가 사람의 화면에서 열면 없을 때 만든다(옛 에이전트도 첫 실행 전에 관리자가 권한을 주고 책임자가 노출을 본다 ·
 *  설계 §3.1 · 격리 리뷰 R4 F4). 다른 사람 · 세션은 만들지 않는다. 만들지 못하면(롤 창 등) 지금 값.
 */
async function viewMember(c: RecordCtx, a: Row): Promise<string | null> {
  const now: string | null = typeof a.member_id === 'string' && a.member_id ? a.member_id : null;
  if (now || c.surface !== 'web' || !(c.admin || c.member === a.sponsor_member) || a.stage === 'retired') return now;
  const { ensureAgentMember } = await import('./agent-member.js');
  return ensureAgentMember({ id: a.id, key: String(a.key), name: String(a.name), stage: String(a.stage) }).catch(() => null);
}

/**
 * 에이전트의 노출 경고(#5827 1 · 2단계) — 바로 받는 사람(요청 관계 + 책임자 + 슬랙 자리의 구성원) · 열린 자리 셈 · 슬랙(바깥 사람 수 · 어느 채널이든 · 바깥 사람 경로 ·
 *  못 셈 · 상한). requesters · writes 를 주면 그것으로 미리 센다(저장 전 · 판정 카드). 칸이 아직 없으면 ready:false.
 */
async function agentExposureOf(a: Row, o: { requesters?: Requester[]; writes?: WriteScope[] } = {}): Promise<Row> {
  const reqs = o.requesters ?? effectiveRequesters(a.requesters);
  const memberId: string | null = typeof a.member_id === 'string' && a.member_id ? a.member_id : null;
  if (!memberId) return { ready: false, requesters: reqs };
  const everyone = await workspacePeople();
  const direct = await audienceOf(reqs, String(a.sponsor_member), everyone);
  //  #5827 2단계 — 슬랙: 이 에이전트를 부르는 다리의 자리(경로의 places) · 쓰기 범위의 채널에 든 사람도 바로 받는다(답 · 글이 그 채널에 올라간다).
  //   자리를 고르지 않은 멘션 · 글 경로는 봇이 든 어느 채널에서나 불린다(anywhere — 셀 수 없다). 구성원으로 맞추지 못한 사람은 따로 센다(outside).
  const { routesOfAgent, slackChannelPeople } = await import('../../org/bridge/agent.js');
  const routes = await routesOfAgent(String(a.key));
  const byBridge = new Map<string, Set<string>>();
  let anywhere = false;
  for (const r of routes.filter((x) => x.enabled)) {
    if (r.match.places?.length) { const set = byBridge.get(r.bridge_id) ?? new Set<string>(); for (const p of r.match.places) set.add(p); byBridge.set(r.bridge_id, set); }
    else if (r.match.on !== 'dm') anywhere = true;
  }
  const writes = o.writes ?? (Array.isArray(a.writes) ? normalizeWrites(a.writes).writes : []);
  for (const w of writes) {
    const set = byBridge.get(String(w.bridge)) ?? new Set<string>();
    for (const p of w.places) set.add(String(p));
    byBridge.set(String(w.bridge), set);
  }
  let outside = 0, capped = false;
  const errors: string[] = [];
  const channelPeople = new Set<string>();
  for (const [bridge, places] of byBridge) {
    const got = await slackChannelPeople(bridge, [...places]).catch((e) => ({ members: [] as string[], outside: 0, error: String((e as Error)?.message ?? e), capped: false }));
    for (const m of got.members) channelPeople.add(m);
    outside += got.outside;
    capped ||= got.capped === true;
    if (got.error) errors.push(got.error);
  }
  const everyoneSet = new Set(everyone);
  const directAll = [...new Set([...direct, ...[...channelPeople].filter((m) => everyoneSet.has(m))])];
  const slack = { channels: [...byBridge].map(([bridge, places]) => ({ bridge, places: [...places] })), outside, anywhere, capped,
    external_routes: routes.filter((r) => r.enabled && r.external).map((r) => ({ bridge: r.bridge_id, seq: r.seq })),
    external_allowed: reqs.some((r) => r.kind === 'external'), errors };
  return { ready: true, requesters: reqs, audience: directAll.length, people: everyone.length, exposure: { ...(await exposureOf(memberId, directAll, everyone)), slack } };
}

async function changeView(q: Q, c: RecordCtx, cr: Row, o: { exposure?: boolean } = {}): Promise<Row> {
  const agent = cr.agent_id ? await q.one(`SELECT key, name FROM agent WHERE id=$1`, [cr.agent_id]) : null;
  const p = cr.payload ?? {};
  const base = { id: cr.id, kind: cr.kind, kind_label: KIND_LABEL[cr.kind], status: cr.status, agent: agent?.key ?? null, agent_name: agent?.name ?? null, proposed_by: cr.proposed_by, proposed_via: cr.proposed_via, steered_by: cr.steered_by ?? null,
    reason: cr.reason, judge: cr.status === 'proposed' ? await judgeOf(q, cr) : null, reviewed_by: cr.reviewed_by, decision_note: cr.decision_note, created: day(cr.created_at), reviewed: day(cr.reviewed_at),
    decision_id: cr.decision_id, review_id: cr.review_id };
  let effect = null, detail = null;
  //  볼 수 없는 목적 · 믿음에 대한 변경안은 «있다» 는 것만 싣는다 — 내용도, 낸 이유(자유로운 글)도, 딸린 결정 · 검토의 번호도 싣지 않는다.
  if (!(await canSeeChange(q, c, cr))) return { ...base, reason: null, decision_id: null, review_id: null, hidden: true, effect: '볼 수 없는 내용에 대한 변경안' };
  switch (cr.kind) {
    case 'belief_add': case 'belief_decision': {
      const b = await q.one(`SELECT * FROM belief WHERE id=$1`, [p.belief_id ?? cr.target_id]);
      if (!(await canSeeRecord(q, c, 'belief', b))) return { ...base, hidden: true, effect: '볼 수 없는 믿음에 대한 변경안' };
      const cand = p.candidate_id ? await q.one(`SELECT id, state, claim, confidence::float8 AS confidence, origin, origin_ref, relation, relation_note FROM belief_candidate WHERE id=$1`, [p.candidate_id]) : null;
      const cur = cr.status === 'proposed' ? await openVersion(q, b.id) : null;
      const evidence = cand ? await q.all(`SELECT e.id, e.kind, e.stance, e.body, e.method, e.counted, e.source_id, s.title AS source_title, e.outcome_id FROM belief_evidence e LEFT JOIN source s ON s.id=e.source_id
                                            WHERE e.candidate_id=$1 AND ${srcVisSql(c, 'e', 2)} ORDER BY e.id`, [cand.id, c.member]) : [];
      detail = { belief_id: b.id, question: b.question, belief_kind: b.kind, candidate: cand, current: cur ? { id: cur.id, claim: cur.claim, confidence: num(cur.confidence), support_n: cur.support_n, refute_n: cur.refute_n } : null, close_current_as: p.close_current_as ?? null, evidence };
      const how = ({ refuted: '틀린 것으로', superseded: '새 판으로 바뀐 것으로', stale: '낡은 것으로' } as Record<string, string>)[p.close_current_as] ?? '';
      effect = !cand ? `«${b.question}» 자리를 연다` : cur ? `지금 판 «${cur.claim}» 을 ${how} 닫고 «${cand.claim}» 을 새 판으로 연다` : `«${cand.claim ?? '모름'}» 을 첫 판으로 연다`;
      break;
    }
    case 'decision_approval': {
      const d = await q.one(`SELECT * FROM decision WHERE id=$1`, [cr.target_id]);
      if (d?.goal_id && !(await canSeeRecord(q, c, 'goal', await q.one(`SELECT * FROM goal WHERE id=$1`, [d.goal_id])))) return { ...base, hidden: true, effect: '볼 수 없는 목적의 결정에 대한 변경안' };
      detail = { decision: await decisionView(q, c, d) };
      effect = `승인하면 «${d.title}» 을(를) 실행한다. 반려하면 그 이유가 판단 기준의 재료가 된다`;
      break;
    }
    case 'goal_propose': case 'goal_revise': case 'goal_objection': case 'measure_set': case 'goal_close': {
      const g = await q.one(`SELECT * FROM goal WHERE id=$1`, [cr.target_id]);
      if (!(await canSeeRecord(q, c, 'goal', g))) return { ...base, hidden: true, effect: '볼 수 없는 목적에 대한 변경안' };
      detail = { goal_id: g.id, statement: g.statement, criteria_md: g.criteria_md, goal_status: g.status, patch: p.patch ?? null, measures_add: p.measures_add ?? null, measures_change: p.measures_change ?? null, measures_drop: p.measures_drop ?? null, close: cr.kind === 'goal_close' ? p : null, before: p.before ?? null };
      effect = cr.kind === 'goal_propose' ? `목적 «${g.statement}» 에 합의한다`
        : cr.kind === 'goal_close' ? `목적을 ${p.status} 로 닫는다`
        : [p.patch?.statement ? `목적 문장: «${p.before?.goal?.statement ?? g.statement}» → «${p.patch.statement}»` : null,
           (p.measures_add ?? []).length ? `지표 더함: ${p.measures_add.map((x: V) => `${x.metric}(${x.role ?? 'primary'})`).join(', ')}` : null,
           (p.measures_change ?? []).length ? `목표치 고침 ${p.measures_change.length}건` : null, (p.measures_drop ?? []).length ? `지표 뺌 ${p.measures_drop.length}건` : null].filter(Boolean).join(' · ');
      break;
    }
    case 'right_change': {
      const cur = cr.status === 'proposed' ? await rightFor(q, p.agent_id, p.area) : null;
      const from = cr.status === 'proposed' ? cur?.tier ?? null : p.before?.tier ?? null;
      detail = { area: p.area, from, to: p.tier, ratifier: p.ratifier, monitor: p.monitor, limits: p.limits, basis_md: p.basis_md, track: p.track };
      effect = `'${p.area}' 유형의 결정권: ${from ? TIER_LABEL[from] : '정해지지 않음(사전 승인으로 처리)'} → ${TIER_LABEL[p.tier]}`;
      break;
    }
    case 'principle_change': {
      //  경험(결정)의 제목과 메모는 그 결정의 목적을 볼 수 있는 사람에게만 싣는다 — 못 보면 «어느 결정» 인지(번호 · 역할)만 남긴다.
      const caseOf = async (cs: V): Promise<Row> => {
        const d = await q.one(`SELECT d.title FROM decision d WHERE d.id=$1 AND ${goalVis(c, 'd', 2)}`, [cs.decision_id, c.member]);
        return d ? { ...cs, title: d.title } : { principle_id: cs.principle_id, decision_id: cs.decision_id, role: cs.role, hidden: true };
      };
      const add: Row[] = [];
      for (const a of p.add ?? []) add.push({ statement: a.statement, rationale_md: a.rationale_md, cases: await Promise.all((a.cases ?? []).map(caseOf)) });
      detail = { add, retire: p.retire ?? [], add_cases: await Promise.all((p.add_cases ?? []).map(caseOf)) };
      effect = [add.length ? `원칙 ${add.length}개를 더한다` : null, (p.retire ?? []).length ? `원칙 ${p.retire.length}개를 내린다` : null].filter(Boolean).join(' · ');
      break;
    }
    case 'principle_promote': {
      const pr = await q.one(`SELECT ${principleStatement} AS statement FROM principle p WHERE p.id=$1`, [p.principle_id]);
      detail = { principle_id: p.principle_id, statement: pr?.statement }; effect = `원칙 «${pr?.statement}» 을 전사 원칙으로 올린다`; break;
    }
    case 'metric_def_change': {
      const m = await q.one(`SELECT key, label FROM metric WHERE id=$1`, [p.metric_id]);
      const cur = cr.status === 'proposed' ? await q.one(`SELECT id, query_sql, how_md FROM metric_def WHERE metric_id=$1 AND valid_to IS NULL`, [p.metric_id]) : null;
      detail = { metric: m.key, label: m.label, from: cur, to: p.def, change_note: p.change_note }; effect = `«${m.label}» 의 계산법을 바꾼다: ${p.change_note}`; break;
    }
    case 'metric_link_change': detail = { add: p.add ?? [], retire: p.retire ?? [] }; effect = `지표 연결 ${(p.add ?? []).length}개를 더한다`; break;
    case 'metric_retire': detail = p; effect = `지표를 내린다`; break;
    case 'boundary_change': detail = { add: p.add ?? [], retire: p.retire ?? [] };
      effect = [(p.add ?? []).map((b: V) => `경계를 더한다: «${b.statement}»`).join(' / '), (p.retire ?? []).length ? `경계 ${p.retire.length}개를 내린다` : null].filter(Boolean).join(' · '); break;
    case 'agent_change': {
      //  판정하는 사람이 읽는 한 줄(agentChangeEffect) — 칸 이름 · 날 값 · JSON 을 쓰지 않는다(리듬이 «[object Object]» 로 찍히던 것 · 2026-12-01).
      //   판정 전이면 지금 행이 «바뀌기 전» 이다. 판정이 끝난 변경안은 지금 행이 이미 바뀐 뒤라 바뀐 뒤 값만 적는다.
      const before = cr.status === 'proposed' && p.agent_id ? await q.one(`SELECT * FROM agent WHERE id=$1`, [p.agent_id]) : null;
      const next = p.create ?? p.patch ?? {};
      const ids = (k: string): string[] => [...new Set([before?.[k], next[k]].filter((x): x is string => typeof x === 'string' && x !== ''))];
      //  요청 관계(#5827 1단계)의 사람 · 팀 · 앱 이름도 함께 읽는다.
      const reqIds = (kind: string): string[] => [before?.requesters, next.requesters].flatMap((v) => Array.isArray(v) ? v : [])
        .filter((r: V) => r?.kind === kind && r?.id != null).map((r: V) => String(r.id));
      const byIds = async (name: string, sql: string, xs: string[]): Promise<Map<string, string>> => new Map(xs.length
        ? (await readOr(q, name, () => q.all(sql, [[...new Set(xs)]]), () => [] as V[])).map((r: V) => [String(r.id), String(r.label ?? '')]) : []);
      const members = await byIds('change_member_names', `SELECT id, display_name AS label FROM org_member WHERE id = ANY($1)`, [...ids('sponsor_member'), ...reqIds('member')]);
      const apps = await byIds('change_app_names', `SELECT id, title AS label FROM org_app WHERE id = ANY($1)`, [...ids('app_id'), ...reqIds('app'), ...(p.work_trigger?.spec?.app ? [String(p.work_trigger.spec.app)] : [])]);
      const teams = await byIds('change_team_names', `SELECT id::text AS id, name AS label FROM team WHERE id::text = ANY($1)`, reqIds('team'));
      //  도는 컴퓨터(#6666) — 판정하는 사람이 누구의 컴퓨터인지 알게 이름과 주인을 함께 적는다.
      const nodes = await byIds('change_node_names', `SELECT n.id, '«' || n.name || '»(' || CASE WHEN n.shared THEN '함께 쓰는 컴퓨터' ELSE COALESCE(m.display_name, n.owner_member) || '의 컴퓨터' END || ')' AS label FROM org_node n LEFT JOIN org_member m ON m.id = n.owner_member WHERE n.id = ANY($1)`,
        [before?.run_setup, next.run_setup].map((x) => runChoiceOf(x).node).filter((x): x is string => x !== null));
      const timezone = await orgTimezone();
      detail = p;
      effect = agentChangeEffect(p, before, { member: (id) => members.get(id) || id,
        time: (iso) => new Date(iso).toLocaleString('sv-SE', { timeZone: timezone, dateStyle: 'short', timeStyle: 'short' }),
        app: (id) => { const t = apps.get(id); return t && t !== id ? `«${t}»(${id})` : id; },
        team: (id) => teams.get(id) || id, node: (id) => nodes.get(id) || id });
      //  #5827 1단계 — 요청 관계가 바뀌는 변경안을 판정할 때 노출 경고를 함께 보인다(대표 결정 2026-12-02 — 만들기 · 고치기 때 경고).
      //   한 장 보기(change_get)에서만 · 책임자 · 관리자에게만 센다 — 사람마다 세어 무겁고, 제한 자료의 수 · 분류 이름이 실린다.
      //   #5827 2단계 — 쓰기 범위(바깥 앱 채널)가 바뀌는 변경안도 센다(그 채널의 사람이 에이전트의 글을 받는다 — 격리 리뷰 2단계 R1 F6). 판정 주체는 관리자다.
      //   책임자가 바뀌는 변경안도 센다(바로 받는 사람이 바뀐다 — 격리 리뷰 R4 F1).
      const reqsChange = Array.isArray(p.patch?.requesters), writesChange = Array.isArray(p.patch?.writes), sponsorChange = typeof p.patch?.sponsor_member === 'string';
      if (o.exposure && before?.member_id && (reqsChange || writesChange || sponsorChange) && (c.admin || c.member === before.sponsor_member)) {
        const got = await agentExposureOf(sponsorChange ? { ...before, sponsor_member: p.patch.sponsor_member } : before, {
          ...(reqsChange ? { requesters: normalizeRequesters(p.patch.requesters).requesters } : {}),
          ...(writesChange ? { writes: normalizeWrites(p.patch.writes).writes } : {}),
        });
        const ex = got.exposure as Row | undefined;
        detail = { ...p, exposure: ex };
        if (ex?.people) effect += ` · 노출: 원래 못 보는 자료를 요청해 바로 받을 수 있는 사람 ${ex.direct_people}명 · 에이전트가 쓴 기록 · 지식으로 볼 수 있는 사람 ${ex.people}명`;
        const sl = ex?.slack as Row | undefined;
        if (sl?.outside) effect += ` · 슬랙 채널의 라이블리 밖 사람 ${sl.outside}명${sl.capped ? " 이상" : ""}`;
        if (sl?.errors?.length) effect += ` · 슬랙 채널 사람을 다 세지 못함(${String(sl.errors[0]).slice(0, 80)})`;
        break;
      }
      break;
    }
    default: detail = p;
  }
  return { ...base, effect, detail };
}

/**
 * 밀린 것 한 줄을 이 사람이 봐도 되나 — 줄의 글에 결정의 제목 · 믿음의 주장 · 질문이 실려 있어, 그 줄이 가리키는 목적 · 믿음을 볼 수 있을 때만 싣는다.
 *  ref 로 가리키는 것을 따라가 목적 · 믿음을 찾는다(beliefId = 글에 주장이 실린 믿음 — ref 가 결정을 가리키는 줄에서).
 */
async function canSeeDue(q: Q, c: RecordCtx, x: Row, beliefId: unknown): Promise<boolean> {
  const [kind, idText] = String(x.ref).split(':');
  const id = Number(idText);
  let goalId: unknown = null, belief: unknown = beliefId ?? null;
  if (kind === 'prediction') goalId = (await q.one(`SELECT d.goal_id FROM decision_prediction p JOIN decision d ON d.id=p.decision_id WHERE p.id=$1`, [id]))?.goal_id;
  else if (kind === 'decision') goalId = (await q.one(`SELECT goal_id FROM decision WHERE id=$1`, [id]))?.goal_id;
  else if (kind === 'goal') goalId = id;
  else if (kind === 'goal_measure') goalId = (await q.one(`SELECT goal_id FROM goal_measure WHERE id=$1`, [id]))?.goal_id;
  else if (kind === 'question') belief = (await q.one(`SELECT belief_id FROM open_question WHERE id=$1`, [id]))?.belief_id;
  else if (kind === 'belief') belief = id;
  if (goalId != null && !(await canSeeRecord(q, c, 'goal', await q.one(`SELECT * FROM goal WHERE id=$1`, [goalId])))) return false;
  if (belief != null && !(await canSeeRecord(q, c, 'belief', await q.one(`SELECT * FROM belief WHERE id=$1`, [belief])))) return false;
  return true;
}

async function dueForAgent(q: Q, c: RecordCtx, agent: Row): Promise<Row[]> {
  const all: Row[] = [], now = c.now;
  const beliefOf = new Map<Row, unknown>();
  const add = (kind: string, ref: string, text: string, next: string, since: unknown, beliefId?: unknown): void => { const x = { kind, ref, text, next, since: day(since) }; all.push(x); if (beliefId != null) beliefOf.set(x, beliefId); };
  for (const r of await q.all(`SELECT p.id, p.kind, p.due_at, d.id AS decision_id, d.title, m.label FROM decision_prediction p JOIN decision d ON d.id=p.decision_id
                                 LEFT JOIN metric m ON m.id=p.metric_id LEFT JOIN decision_outcome o ON o.prediction_id=p.id
                                WHERE d.agent_id=$1 AND d.status IN ('decided','executing','awaiting_result') AND p.kind <> 'none' AND o.id IS NULL AND p.due_at <= $2::timestamptz ORDER BY p.due_at`, [agent.id, now]))
    add('outcome_due', `prediction:${r.id}`, `결정 ${r.decision_id} «${r.title}» 의 예상 ${r.id}(${r.kind === 'numeric' ? r.label : '신호'}) — 결과를 볼 때가 지났다`, `outcome_record {prediction_id:${r.id}, …}`, r.due_at);
  for (const r of await q.all(`SELECT d.id, d.title, v.id AS version_id, v.belief_id, v.claim FROM decision d JOIN decision_belief db ON db.decision_id=d.id AND db.role='tested' JOIN belief_version v ON v.id=db.belief_version_id
                                WHERE d.agent_id=$1 AND d.status IN ('decided','executing','awaiting_result')
                                  AND EXISTS (SELECT 1 FROM decision_prediction p WHERE p.decision_id=d.id AND p.kind <> 'none')
                                  AND NOT EXISTS (SELECT 1 FROM decision_prediction p LEFT JOIN decision_outcome o ON o.prediction_id=p.id WHERE p.decision_id=d.id AND p.kind <> 'none' AND o.id IS NULL)
                                  AND NOT EXISTS (SELECT 1 FROM belief_evidence e WHERE e.lineage_key = 'decision:' || d.id AND e.belief_id = v.belief_id)`, [agent.id]))
    add('effect_missing', `decision:${r.id}`, `결정 ${r.id} «${r.title}» 가 시험한 믿음(판 ${r.version_id} «${r.claim}»)에 결과가 무엇을 뜻하는지 적지 않았다`, `belief_evidence_add {belief_id, version_id:${r.version_id}, kind:'outcome', outcome_id, stance, body}`, null, r.belief_id);
  //  #5827 4단계 — 사람이 대화에서 쓴 초안은 실행의 밀린 일이 아니다(실행은 그 초안을 잇지도 접지도 못한다 · 격리 리뷰 4단계 R2 N6) — 대화의 사람에게는 그 사람의 초안만.
  for (const r of await q.all(`SELECT id, title, created_at FROM decision WHERE agent_id=$1 AND status='draft' AND created_at < $2::timestamptz - interval '3 days'
                                  AND coalesce(to_jsonb(decision)->>'steered_by', '') = $3`, [agent.id, now, steeredBy(c) ?? '']))
    add('draft_stale', `decision:${r.id}`, `결정 ${r.id} «${r.title}» 가 초안으로 사흘 넘게 남아 있다`, `decision_record {id:${r.id}, state:'final'} 또는 decision_update {id:${r.id}, status:'cancelled', note}`, r.created_at);
  for (const r of await q.all(`SELECT d.id, d.title, d.updated_at FROM decision d WHERE d.agent_id=$1 AND d.overridden AND (to_jsonb(d)->>'steered_by') IS NULL
                                  AND NOT EXISTS (SELECT 1 FROM belief_candidate bc WHERE bc.origin = 'human_override' AND bc.origin_ref = 'decision:' || d.id)`, [agent.id]))
    add('override_unlearned', `decision:${r.id}`, `결정 ${r.id} «${r.title}» 을 사람이 받아들이지 않았는데, 그 이유가 믿음의 후보로 남지 않았다`, `belief_propose {origin:'human_override', origin_ref:'decision:${r.id}', …}`, r.updated_at);
  for (const r of await q.all(`SELECT oq.id, oq.question, oq.created_at FROM open_question oq WHERE oq.created_by=$1 AND oq.status='open'`, [`agent:${agent.key}`]))
    add('question_unasked', `question:${r.id}`, `열린 질문 ${r.id} «${r.question}» 을 아직 누구에게도 묻지 않았다`, `question_raise {belief_id, ask_whom}`, r.created_at);
  for (const g of await q.all(`SELECT id, statement, review_every, agreed_at FROM goal WHERE agent_id=$1 AND status='active' AND review_every IS NOT NULL`, [agent.id])) {
    const lr = await q.one(`SELECT id, held_at FROM review WHERE agent_id=$1 AND status='held' AND (goal_id=$2 OR goal_id IS NULL) ORDER BY held_at DESC LIMIT 1`, [agent.id, g.id]);
    const dueAt = addDays(lr?.held_at ?? g.agreed_at, CADENCE_DAYS[g.review_every]);
    if (dueAt <= new Date(now)) add('review_due', `goal:${g.id}`, `목적 ${g.id} 의 검토(${EVERY_KO[g.review_every]})를 할 때가 지났다 — ${lr ? `마지막 검토는 ${lr.id}번(${day(lr.held_at)})` : `아직 검토가 없다(목적에 합의한 ${day(g.agreed_at)} 부터 센다)`}`,
      `review_record {kind:'checkin', goal_id:${g.id}, period_start, period_end, summary_md, finalize:true} — 밀린 것이 여러 번이면 기간을 넓혀 한 번에 적는다`, dueAt);
  }
  for (const g of await q.all(`SELECT g.id, g.statement FROM goal g WHERE g.agent_id=$1 AND g.status='active'
                                 AND NOT EXISTS (SELECT 1 FROM goal_measure gm WHERE gm.goal_id=g.id AND gm.role='primary' AND gm.status='active')`, [agent.id]))
    add('goal_no_measure', `goal:${g.id}`, `목적 ${g.id} 에 그것을 재는 지표가 없다`, `goal_propose {goal_id:${g.id}, intent:'measures', measures_add:[…]}`, null);
  for (const r of await q.all(`SELECT gm.id, g.id AS goal_id, m.label FROM goal_measure gm JOIN goal g ON g.id=gm.goal_id JOIN metric m ON m.id=gm.metric_id
                                WHERE g.agent_id=$1 AND g.status='active' AND gm.status='active' AND gm.role='primary' AND gm.baseline IS NULL`, [agent.id]))
    add('no_baseline', `goal_measure:${r.id}`, `목적 ${r.goal_id} 의 지표 «${r.label}» 에 기준선이 없다`, `goal_propose {goal_id:${r.goal_id}, intent:'measures', measures_change:[{id:${r.id}, baseline}]}`, null);
  for (const r of await q.all(`SELECT gm.id, g.id AS goal_id, m.label, d.valid_from, d.id AS def_id FROM goal_measure gm JOIN goal g ON g.id=gm.goal_id JOIN metric m ON m.id=gm.metric_id
                                 JOIN metric_def d ON d.metric_id=m.id AND d.valid_to IS NULL LEFT JOIN change_request cr ON cr.id=gm.change_request_id
                                WHERE g.agent_id=$1 AND g.status='active' AND gm.status='active' AND gm.baseline IS NOT NULL
                                  AND EXISTS (SELECT 1 FROM metric_def x WHERE x.metric_id=m.id AND x.id <> d.id) AND d.valid_from > coalesce(cr.applied_at, gm.created_at)
                                  AND NOT EXISTS (SELECT 1 FROM change_request w WHERE w.target_kind='goal' AND w.target_id=g.id AND w.kind IN ('measure_set','goal_revise') AND w.status='proposed')`, [agent.id]))
  {
    const fp = await q.one(`SELECT value::float8 AS value, at FROM metric_point WHERE metric_def_id=$1 AND segment='' AND value IS NOT NULL ORDER BY at LIMIT 1`, [r.def_id]);
    add('baseline_stale', `goal_measure:${r.id}`, `목적 ${r.goal_id} 의 지표 «${r.label}» 은 계산법이 바뀐 뒤(${day(r.valid_from)}) 기준선과 목표를 다시 잡지 않았다 — 옛 계산법의 값이다${fp ? `. 새 계산법의 첫 관측은 ${day(fp.at)} 의 ${fp.value}` : ''}`,
      `goal_propose {goal_id:${r.goal_id}, intent:'measures', measures_change:[{id:${r.id}, baseline, target}], reason} — 어느 관측을 기준으로 삼았는지 reason 에 적는다`, r.valid_from);
  }
  for (const r of await q.all(`SELECT p.id, d.id AS decision_id, d.title FROM decision_prediction p JOIN decision d ON d.id=p.decision_id JOIN metric_def md ON md.id=p.metric_def_id
                                 LEFT JOIN decision_outcome o ON o.prediction_id=p.id
                                WHERE d.agent_id=$1 AND d.status IN ('decided','executing','awaiting_result') AND o.id IS NULL AND md.valid_to IS NOT NULL`, [agent.id]))
    add('def_changed', `prediction:${r.id}`, `결정 ${r.decision_id} «${r.title}» 의 예상 ${r.id} 는 바뀌기 전 계산법 기준이다 — 결과를 바로 견주지 못한다`, '결과를 적을 때 해석에 밝힌다(서버가 범위 판정을 비운다)', null);
  for (const r of await q.all(`SELECT DISTINCT v.id, v.belief_id, v.claim, v.support_n, v.refute_n FROM decision d JOIN decision_belief db ON db.decision_id=d.id AND db.role='assumed' JOIN belief_version v ON v.id=db.belief_version_id
                                WHERE d.agent_id=$1 AND d.status IN ('decided','executing','awaiting_result') AND v.valid_to IS NULL AND v.refute_n > 0 AND v.refute_n >= v.support_n`, [agent.id]))
    add('belief_shaky', `belief:${r.belief_id}`, `진행 중인 결정이 기대는 믿음(판 ${r.id} «${r.claim}»)에 반박(${r.refute_n})이 지지(${r.support_n}) 이상이다`, `belief_get {id:${r.belief_id}} 로 근거를 다시 본다`, null);
  //  보는 사람이 볼 수 있는 목적 · 믿음에 대한 줄만 싣는다 — 에이전트 자신의 실행도 그 실행을 돌리는 구성원의 공개범위를 따른다.
  const seen: Row[] = [];
  for (const x of all) if (await canSeeDue(q, c, x, beliefOf.get(x))) seen.push(x);
  //  걸러진 것이 있으면 그 수를 남긴다 — «밀린 것이 없다» 로 읽히지 않게(무엇인지는 싣지 않는다).
  if (seen.length < all.length) seen.push({ kind: 'hidden', ref: '', text: `볼 수 없는 목적 · 믿음에 대한 것 ${all.length - seen.length}건은 싣지 않았다`, next: '그 목적 · 믿음의 책임자에게 대상에 넣어 달라고 한다', since: null });
  return seen;
}

async function dueForMember(q: Q, c: RecordCtx, member: string): Promise<Row[]> {
  const out: Row[] = [];
  const add = (kind: string, ref: string, text: string, since: unknown): number => out.push({ kind, ref, text, since: day(since) });
  for (const cr of await q.all(`SELECT * FROM change_request WHERE status='proposed' ORDER BY id`)) {
    const j = await judgeOf(q, cr);
    if (j === member || (c.admin && member === c.member && j === 'role:admin')) add('to_judge', `change:${cr.id}`, `${KIND_LABEL[cr.kind]} — ${cr.proposed_by} 가 냈다${cr.steered_by ? `(${cr.steered_by} 님의 대화 세션에서)` : ''}`, cr.created_at);
  }
  for (const d of await q.all(`SELECT d.id, d.title, d.goal_id, d.updated_at FROM decision d JOIN decision_right r ON r.id=d.right_id
                                WHERE d.tier_used='post_review' AND r.monitor=$1 AND d.status='measured'
                                  AND NOT EXISTS (SELECT 1 FROM assessment s WHERE s.target_kind='decision' AND s.target_id=d.id AND s.assessor_kind='member')`, [member])) {
    //  잠긴 목적의 결정은 그 목적을 볼 수 없는 사람에게 제목을 싣지 않는다 — 줄은 남긴다(감시 주체로 지정됐다는 것과 무엇이 막혔는지는 알아야 한다).
    const seen = !d.goal_id || await canSeeRecord(q, c, 'goal', await q.one(`SELECT * FROM goal WHERE id=$1`, [d.goal_id]));
    add('post_review', `decision:${d.id}`, seen ? `사후 검증 — 결정 ${d.id} «${d.title}» 의 결과가 나왔다. 과정을 보고 평가를 남긴다`
      : `사후 검증 — 볼 수 없는 목적의 결정 ${d.id} 의 결과가 나왔다. 그 목적의 책임자에게 대상에 넣어 달라고 한다`, d.updated_at);
  }
  for (const r of await q.all(`SELECT id, question, created_at FROM open_question WHERE ask_whom=$1 AND status='asked'`, [member]))
    add('question', `question:${r.id}`, `질문 — «${r.question}»`, r.created_at);
  for (const r of await q.all(`SELECT id, kind, created_at FROM review WHERE status='scheduled' AND summary_md IS NOT NULL AND $1 = ANY(participants)`, [member]))
    add('review_confirm', `review:${r.id}`, `검토 ${r.id}(${r.kind}) — 기록을 확인하고 확정한다`, r.created_at);
  for (const r of await q.all(`SELECT DISTINCT d.id, m.label, d.valid_from FROM metric_def d JOIN metric m ON m.id=d.metric_id JOIN goal_measure gm ON gm.metric_id=m.id AND gm.status='active'
                                 JOIN goal g ON g.id=gm.goal_id LEFT JOIN change_request cr ON cr.id=d.change_request_id
                                WHERE d.valid_to IS NULL AND d.audited_at IS NULL AND g.status='active' AND g.sponsor_member=$1 AND coalesce(cr.proposed_by, '') <> $1 AND d.change_request_id IS NOT NULL`, [member]))
    add('def_audit', `metric_def:${r.id}`, `«${r.label}» 의 새 계산법이 뜻대로 재는지 확인한다`, r.valid_from);
  return out;
}

const REVIEW_KIND_KO: Readonly<Record<string, string>> = { goal_setting: '목적 정하기', checkin: '점검', grading: '평가', retro: '회고', audit: '감사' };
/**
 * 판정함의 «그 밖에 내가 볼 것» 한 줄에 싣는 재료 — 화면이 한 번의 읽기로 평가 · 답 · 확정까지 받게 한다(판정할 변경안의 detail 과 같은 뜻).
 *  id = 그 줄이 가리키는 행의 번호(쓰기 주소에 그대로 넣는다) · title = 번호 없이 읽히는 한 줄 · detail = 종류별 재료.
 *  가리키는 행이 그사이 없어졌으면 빈 객체 — 줄은 남고 화면은 글만 보인다.
 */
async function dueDetail(q: Q, c: RecordCtx, x: Row): Promise<Row> {
  const id = Number(String(x.ref).split(':')[1]);
  if (!Number.isFinite(id)) return {};
  if (x.kind === 'post_review') {
    const d = await q.one(`SELECT d.*, a.key AS agent_key, a.name AS agent_name FROM decision d LEFT JOIN agent a ON a.id=d.agent_id WHERE d.id=$1`, [id]);
    if (!d) return {};
    //  잠긴 목적의 결정은 그 목적을 볼 수 있는 사람에게만 싣는다(decision_get 과 같은 판정 — 관리자도 공개범위를 건너뛰지 않는다).
    if (d.goal_id && !(await canSeeRecord(q, c, 'goal', await q.one(`SELECT * FROM goal WHERE id=$1`, [d.goal_id])))) return {};
    return { id, title: d.title, agent: d.agent_key, agent_name: d.agent_name, detail: { decision: await decisionView(q, c, d) } };
  }
  if (x.kind === 'question') {
    const r = await q.one(`SELECT oq.id, oq.question, oq.reason, oq.created_by, oq.belief_id FROM open_question oq WHERE oq.id=$1`, [id]);
    if (!r) return {};
    //  지금 채택된 판은 그 자리를 볼 수 있는 사람에게만 싣는다(질문 문장은 물음을 받은 사람에게 이미 보인다).
    const b = await q.one(`SELECT * FROM belief WHERE id=$1`, [r.belief_id]);
    const cur = (await canSeeRecord(q, c, 'belief', b)) ? await openVersion(q, r.belief_id) : null;
    const by = String(r.created_by).startsWith('agent:') ? await q.one(`SELECT key, name FROM agent WHERE key=$1`, [String(r.created_by).slice(6)]) : null;
    return { id, title: r.question, ...(by ? { agent: by.key, agent_name: by.name } : {}),
      detail: { question: { id: r.id, question: r.question, reason: r.reason, asked_by: r.created_by, belief_id: r.belief_id, current: cur ? { state: cur.state, claim: cur.claim } : null } } };
  }
  if (x.kind === 'review_confirm') {
    const r = await q.one(`SELECT r.id, r.kind, r.period_start, r.period_end, r.participants, r.summary_md, a.key AS agent_key, a.name AS agent_name FROM review r LEFT JOIN agent a ON a.id=r.agent_id WHERE r.id=$1`, [id]);
    if (!r) return {};
    return { id, title: `${REVIEW_KIND_KO[r.kind] ?? r.kind} 기록`, agent: r.agent_key, agent_name: r.agent_name,
      detail: { review: { id: r.id, kind: r.kind, kind_label: REVIEW_KIND_KO[r.kind] ?? r.kind, period: r.period_start ? [day(r.period_start), day(r.period_end)] : null, participants: r.participants, summary_md: r.summary_md,
        items: await q.all(`SELECT kind, decision_id, note_md FROM review_item WHERE review_id=$1 ORDER BY id`, [r.id]) } } };
  }
  if (x.kind === 'def_audit') {
    const r = await q.one(`SELECT d.id, d.kind, d.source, d.query_sql, d.how_md, d.grain, d.measured_by, d.valid_from, d.change_note, m.label, m.unit, m.concept_md, cr.proposed_by
                             FROM metric_def d JOIN metric m ON m.id=d.metric_id LEFT JOIN change_request cr ON cr.id=d.change_request_id WHERE d.id=$1`, [id]);
    if (!r) return {};
    return { id, title: r.label, detail: { metric_def: { id: r.id, label: r.label, unit: r.unit, concept_md: r.concept_md, kind: r.kind, source: r.source, query_sql: r.query_sql, how_md: r.how_md, grain: r.grain,
      measured_by: r.measured_by, since: day(r.valid_from), change_note: r.change_note, proposed_by: r.proposed_by } } };
  }
  return {};
}

export function registerReads(def: Def): void {
  //  노출 경고(#5827 1단계 · 대표 결정 2026-12-02) — 이 에이전트를 통해 원래 못 보는 자료가 전달될 수 있는 사람. 실행마다 읽기를 좁히지 않는 대신 만들기 · 고치기 때 보인다.
  //   둘로 센다: 바로 받는 사람(요청 관계 ∪ 책임자) · 열린 자리로 받는 사람(워크스페이스 사람 전원 — 기록 · 지식의 기본 공개범위가 open · 격리 리뷰 R2 S6).
  //   requesters 를 주면 저장하기 전의 요청 관계로 센다(화면이 고르는 동안). 책임자 · 관리자만 본다(제한 자료의 수 · 카테고리 이름이 실린다).
  def('agent_exposure', R, async (q, c, i) => {
    const a = await agentByKey(q, i.agent);
    if (!c.admin && c.member !== a.sponsor_member) fail('forbidden', '노출 경고는 그 에이전트의 책임자 · 관리자가 본다');
    const parse = (v: unknown, what: string): unknown => {
      if (v === undefined || v === null || v === '') return undefined;
      if (typeof v !== 'string') return v;
      try { return JSON.parse(v); } catch { return fail('invalid', `${what} 는 JSON 배열이다`); }
    };
    const rawReqs = parse(i.requesters, 'requesters');
    let reqs: Requester[] | undefined;
    if (rawReqs !== undefined) {
      const r = normalizeRequesters(rawReqs);
      if (r.errors.length) fail('invalid', r.errors.join(' · '));
      reqs = r.requesters;
    }
    const rawWrites = parse(i.writes, 'writes');
    let writes: WriteScope[] | undefined;
    if (rawWrites !== undefined) {
      const w = normalizeWrites(rawWrites);
      if (w.errors.length) fail('invalid', w.errors.join(' · '));
      writes = w.writes;
    }
    //  책임자 · 관리자가 화면에서 열면 구성원이 없을 때 만든다(격리 리뷰 R4 F4).
    const memberId = await viewMember(c, a);
    return agentExposureOf(memberId ? { ...a, member_id: memberId } : a, { requesters: reqs, writes });
  });

  def('agent_list', R, async (q, c) => {
    const out: Row[] = [];
    //  기본 에이전트(#6666)를 맨 앞에 — 따로 고르지 않은 대화가 가는 곳이다. 어느 것인가는 이름이 아니라 agent_default 가 정한다.
    const defaultId = num(await readOr(q, 'default_agent', async () => (await q.one(`SELECT agent_id FROM agent_default WHERE id = 1`))?.agent_id ?? null, () => null));
    for (const a of await q.all(`SELECT * FROM agent ORDER BY (id = $1::bigint) DESC NULLS LAST, id`, [defaultId])) {
      const goals: Row[] = [];
      for (const g of await q.all(`SELECT * FROM goal g WHERE g.agent_id=$1 AND g.status IN ('proposed','agreed','active') AND ${visSql(c, 'goal', 'g', 2)} ORDER BY g.id`, [a.id, c.member])) {
        const v = await goalView(q, c, g, { tail: 8 });
        goals.push({ id: v.id, statement: v.statement, status: v.status, period: v.period, measures: v.measures.map((m: V) => ({ label: m.label, unit: m.unit, role: m.role, baseline: m.baseline, target: m.target, high: m.high, low: m.low, latest: m.latest, points: m.points })) });
      }
      const waiting = (await q.one(`SELECT count(*)::int AS n FROM change_request WHERE agent_id=$1 AND status='proposed'`, [a.id])).n;
      const lastRow = await q.one(`SELECT r.note, r.released_at, cr.kind, cr.target_kind, cr.target_id, cr.payload FROM state_release r JOIN change_request cr ON cr.id=r.change_request_id WHERE cr.agent_id=$1 ORDER BY r.id DESC LIMIT 1`, [a.id]);
      const last = lastRow ? { note: (await canSeeChange(q, c, lastRow)) ? lastRow.note : hiddenNote(lastRow.kind), released_at: lastRow.released_at } : null;
      const d = await q.one(`SELECT d.id, d.title, d.status FROM decision d WHERE d.agent_id=$1 AND d.status <> 'draft' AND ${goalVis(c, 'd', 2)} ORDER BY d.id DESC LIMIT 1`, [a.id, c.member]);
      const run = (await runsOfAgent(q, a, 1))[0] ?? null;
      out.push({ key: a.key, name: a.name, default: defaultId !== null && Number(a.id) === defaultId, stage: a.stage, sponsor: a.sponsor_member, charter_md: a.charter_md, goals, waiting_on_humans: waiting,
        last_change: last ? { note: last.note, at: day(last.released_at) } : null, last_decision: d,
        last_run: run ? { id: run.id, label: run.label, status: run.status, at: run.at } : null, routines: Array.isArray(a.routines) ? a.routines.length : 0 });
    }
    //  관리자에게는 구성원 신원으로 옮기기 전의 참조가 몇 건 남았는지 함께 준다(없으면 0). 배포 중이라 못 세면 싣지 않는다.
    const legacy = c.admin ? await readOr(q, 'legacy_identity', () => legacyIdentity(q.tx), () => null) : null;
    return { agents: out, ...(legacy ? { legacy_identity: legacy } : {}) };
  });

  // 깨어날 때 받는 글 — 지식으로 올리지 않고 부를 때마다 표에서 그린다(열린 결정처럼 자주 바뀌는 것을 담는다).
  //  sha 는 «다스려지는 부분»(목적 · 잣대의 정의 · 경계 · 결정권 · 원칙 · 믿음의 지금 판)의 지문이다. 훅은 이 값이 바뀔 때만 다시 넣는다.
  def('agent_brief', R, async (q, c, i) => {
    const agent = i.agent ? await agentByKey(q, i.agent) : c.agent ?? fail('incomplete', '어느 에이전트의 글인지(agent) — 이 세션에는 에이전트가 붙어 있지 않다');
    const goals: Row[] = [];
    for (const g of await q.all(`SELECT * FROM goal g WHERE g.agent_id=$1 AND g.status IN ('proposed','agreed','active') AND ${visSql(c, 'goal', 'g', 2)} ORDER BY g.id`, [agent.id, c.member])) goals.push(await goalView(q, c, g, { tail: 6 }));
    const boundaries = await q.all(`SELECT b.id, b.statement, b.severity, b.goal_id, (b.agent_id IS NULL) AS all_agents FROM boundary b
                                      WHERE b.status='active' AND b.valid_to IS NULL AND (b.agent_id IS NULL OR b.agent_id=$1) AND ${goalVis(c, 'b', 2)} ORDER BY b.id`, [agent.id, c.member]);
    const rights = (await q.all(`SELECT id, area, tier, ratifier, monitor, limits, valid_from FROM decision_right WHERE agent_id=$1 AND valid_to IS NULL ORDER BY area`, [agent.id])).map((r: V) => ({ ...r, since: day(r.valid_from), valid_from: undefined }));
    agent.instructions_md=await agentGuidance(agent,q.tx);
    const principles = await q.all(`SELECT p.id, ${principleStatement} AS statement, p.rationale_md, (p.agent_id IS NULL) AS company, (SELECT count(*)::int FROM principle_case pc WHERE pc.principle_id=p.id) AS cases
                                      FROM principle p WHERE p.status='active' AND (p.agent_id IS NULL OR p.agent_id=$1) ORDER BY p.id`, [agent.id]);
    const ids = await q.all(`
      SELECT DISTINCT b.id FROM belief b
       WHERE b.status = 'active' AND ${visSql(c, 'belief', 'b', 3)} AND (
             b.metric_id IN (SELECT gm.metric_id FROM goal_measure gm JOIN goal g ON g.id=gm.goal_id WHERE g.agent_id=$1 AND gm.status='active')
          OR b.id IN (SELECT ml.belief_id FROM metric_link ml WHERE ml.belief_id IS NOT NULL AND ml.status='active'
                         AND (ml.to_metric_id IN (SELECT gm.metric_id FROM goal_measure gm JOIN goal g ON g.id=gm.goal_id WHERE g.agent_id=$1)
                           OR ml.from_metric_id IN (SELECT gm.metric_id FROM goal_measure gm JOIN goal g ON g.id=gm.goal_id WHERE g.agent_id=$1)))
          OR b.id IN (SELECT v.belief_id FROM decision_belief db JOIN decision d ON d.id=db.decision_id JOIN belief_version v ON v.id=db.belief_version_id WHERE d.agent_id=$1)
          OR b.id IN (SELECT bc.belief_id FROM belief_candidate bc WHERE bc.created_by=$2))
       ORDER BY b.id`, [agent.id, `agent:${agent.key}`, c.member]);
    const beliefs: Row[] = [];
    for (const { id } of ids) beliefs.push(await beliefView(q, c, await q.one(`SELECT * FROM belief WHERE id=$1`, [id]), { full: false }));
    const open: Row[] = [];
    for (const d of await q.all(`SELECT d.* FROM decision d WHERE d.agent_id=$1 AND d.status IN ('draft','proposed','decided','executing','awaiting_result') AND ${goalVis(c, 'd', 2)} ORDER BY d.id`, [agent.id, c.member])) {
      const v = await decisionView(q, c, d, { full: false });
      open.push({ id: v.id, title: v.title, status: v.status, area: v.area, tier: v.tier, result_due: v.result_due, ...(v.steered_by ? { steered_by: v.steered_by } : {}), predictions: v.predictions.map((p: V) => ({ id: p.id, kind: p.kind, metric: p.metric, low: p.low, high: p.high, signal_md: p.signal_md, due: p.due, has_outcome: !!p.outcome })) });
    }
    const overrides = await q.all(`SELECT d.id AS decision_id, d.title, d.override_reason_md, d.approver FROM decision d WHERE d.agent_id=$1 AND d.overridden AND ${goalVis(c, 'd', 2)} ORDER BY d.id DESC LIMIT 5`, [agent.id, c.member]);
    const waiting: Row[] = [];
    for (const cr of await q.all(`SELECT * FROM change_request WHERE proposed_by=$1 AND status='proposed' ORDER BY id`, [`agent:${agent.key}`]))
      waiting.push({ change_request_id: cr.id, kind: cr.kind, kind_label: KIND_LABEL[cr.kind], judge: await judgeOf(q, cr), since: day(cr.created_at), ...(cr.steered_by ? { steered_by: cr.steered_by } : {}) });
    const due = await dueForAgent(q, c, agent);
    // 다음 실행이 이어받을 것 — 끝난 결정의 결과와 돌아본 글, 마지막 검토의 요약. 열린 결정에서 빠진 뒤에도 여기서 읽힌다
    const recent: Row[] = [];
    for (const d of await q.all(`SELECT d.* FROM decision d WHERE d.agent_id=$1 AND d.status IN ('measured','reviewed','rejected','cancelled') AND ${goalVis(c, 'd', 2)} ORDER BY d.updated_at DESC, d.id DESC LIMIT 3`, [agent.id, c.member])) {
      const v = await decisionView(q, c, d, { full: false });
      recent.push({ id: v.id, title: v.title, status: v.status, decided: v.decided, review_md: d.review_md, cancel_note: d.cancel_note, override_reason_md: v.override_reason_md,
        outcomes: v.predictions.filter((p: V) => p.outcome).map((p: V) => ({ prediction_id: p.id, kind: p.kind, metric: p.metric, baseline: p.outcome.baseline, actual: p.outcome.actual, in_range: p.outcome.in_range,
          signal_observed: p.outcome.signal_observed, action_sensitive: p.outcome.action_sensitive, interpretation_md: p.outcome.interpretation_md })) });
    }
    const lv = await q.one(`SELECT rv.id, rv.kind, rv.held_at, rv.summary_md FROM review rv WHERE rv.agent_id=$1 AND rv.status='held' AND ${goalVis(c, 'rv', 2)} ORDER BY rv.held_at DESC, rv.id DESC LIMIT 1`, [agent.id, c.member]);
    //  설정(#5827 동적 설정) — 일하는 방식과 리듬은 다스려지는 부분이라 지문(sha)에 넣는다. 아직 전하지 않은 피드백은 자주 바뀌어 넣지 않는다.
    const routines = Array.isArray(agent.routines) ? agent.routines.map((r: V) => ({ key: r.key, title: r.title, cron: r.cron, enabled: r.enabled !== false })) : [];
    const feedback = (await feedbackOf(q, Number(agent.id), 10)).filter((f) => !f.delivered).reverse().map((f) => ({ id: f.id, by: f.author_name, at: day(f.at), body_md: f.body_md }));
    const stable = { charter: agent.charter_md, instructions: agent.instructions_md ?? null, routines: routines.map((r: V) => [r.key, r.cron, r.enabled]), stage: agent.stage, goals: goals.map((g) => ({ id: g.id, s: g.statement, c: g.criteria_md, st: g.status, m: g.measures.map((m: V) => [m.id, m.role, m.baseline, m.target, m.low, m.high, m.def_id]) })),
      boundaries: boundaries.map((b: V) => [b.id, b.statement]), rights: rights.map((r: V) => [r.id, r.area, r.tier]), principles: principles.map((p: V) => [p.id, p.statement]),
      beliefs: beliefs.map((b) => [b.id, b.current?.id ?? null]) };
    //  이 실행의 시작 글에 그대로 실린 역할 · 일하는 방식 · 원칙의 문장은 되풀이하지 않는다. 그 뒤 바뀐 글과 시작 글을 받지 않은 호출에는 전문을 준다.
    const start = c.agent && Number(c.agent.id) === Number(agent.id) ? c.start_text ?? '' : '', given = guidanceGiven(start, agent);
    const lines = `\n${start}\n`, shown = principles.map((p: V) => (!p.company && lines.includes(`\n${pinnedEntry(p.statement, p.id)}\n`) ? { ...p, statement: null, in_start_text: true } : p));
    return { agent: { key: agent.key, name: agent.name, stage: agent.stage, sponsor: agent.sponsor_member, charter_md: given ? null : agent.charter_md,
        instructions_md: given ? null : agent.instructions_md ?? null, ...(given ? { in_start_text: true } : {}), routines }, feedback, sha: sha256(JSON.stringify(stable)).slice(0, 16),
      release: (await q.one(`SELECT max(id) AS id FROM state_release`)).id, goals, boundaries, rights, default_tier: 'pre_approval', principles: shown, beliefs, open_decisions: open, recent_decisions: recent,
      last_review: lv ? { id: lv.id, kind: lv.kind, held: day(lv.held_at), summary_md: lv.summary_md } : null, recent_overrides: overrides,
      waiting_on_humans: waiting, due };
  });

  def('record_due', R, async (q, c, i) => {
    const out: Row = {};
    if (i.member != null && i.member !== c.member && !c.admin) fail('forbidden', '다른 사람이 판정 · 확인할 것은 관리자만 본다');
    const agent = i.agent ? await agentByKey(q, i.agent) : c.agent;
    if (agent) out.agent = { key: agent.key, due: await dueForAgent(q, c, agent) };
    if (i.member ?? (!agent && c.member)) out.member = { id: i.member ?? c.member, due: await dueForMember(q, c, i.member ?? c.member) };
    return out;
  });

  def('record_inbox', R, async (q, c, i) => {
    if ((i.all || (i.member != null && i.member !== c.member)) && !c.admin) fail('forbidden', '전체 · 다른 사람의 판정함은 관리자만 본다');
    const member = i.member ?? c.member;
    const items: Row[] = [];
    for (const cr of await q.all(`SELECT * FROM change_request WHERE status='proposed' ORDER BY id`)) {
      const j = await judgeOf(q, cr);
      if (j === member || (c.admin && member === c.member && j === 'role:admin') || i.all) items.push(await changeView(q, c, cr));
    }
    const others: Row[] = [];
    for (const x of (await dueForMember(q, c, member)).filter((x) => x.kind !== 'to_judge')) others.push({ ...x, ...(await dueDetail(q, c, x)) });
    return { member, to_judge: items, others };
  });

  def('change_get', R, async (q, c, i) => changeView(q, c, (await q.one(`SELECT * FROM change_request WHERE id=$1`, [i.id])) ?? fail('not_found', `변경안 ${i.id} 없음`), { exposure: true }));

  // 회사 목표 — 볼 수 있는 목적 전부(주인이 에이전트 · 사람 · 팀 누구든)와 대표 지표의 지금 값 · 위아래 연결. 「에이전트」 화면의 첫 판이 읽는다.
  //  status 를 안 주면 살아 있는 목적(제안 · 합의 · 진행)만, 'all' 이면 닫힌 것까지. 잠긴 목적은 볼 수 있는 사람에게만 실린다(visSql).
  def('record_goals', R, async (q, c, i) => {
    const live = i.status !== 'all';
    const rows = await q.all(`SELECT g.*, a.key AS agent_key, a.name AS agent_name, t.name AS team_name, m.display_name AS member_name
                                FROM goal g LEFT JOIN agent a ON a.id = g.agent_id LEFT JOIN team t ON t.id = g.team_id LEFT JOIN org_member m ON m.id = g.owner_member
                               WHERE ${live ? "g.status IN ('proposed','agreed','active')" : 'TRUE'} AND ${visSql(c, 'goal', 'g', 1)} ORDER BY g.id`, [c.member]);
    const seen = new Set(rows.map((g: V) => Number(g.id)));
    const links = rows.length ? await q.all(`SELECT from_goal_id, to_goal_id, kind FROM goal_link WHERE from_goal_id = ANY($1::bigint[]) OR to_goal_id = ANY($1::bigint[])`, [[...seen]]) : [];
    const goals: Row[] = [];
    for (const g of rows) {
      const v = await goalView(q, c, g, { tail: 8 });
      const owner = g.agent_id ? { kind: 'agent', key: g.agent_key, name: g.agent_name }
        : g.team_id ? { kind: 'team', id: g.team_id, name: g.team_name } : { kind: 'member', id: g.owner_member, name: g.member_name ?? g.owner_member };
      goals.push({ id: v.id, statement: v.statement, criteria_md: v.criteria_md, expectation: v.expectation, status: v.status, period: v.period, review_every: v.review_every,
        sponsor: v.sponsor, owner, measures: v.measures.map((m: V) => ({ id: m.id, metric: m.metric, label: m.label, unit: m.unit, role: m.role, baseline: m.baseline, target: m.target,
          low: m.low, high: m.high, direction: m.direction, due_on: m.due_on, latest: m.latest, points: m.points, def_since: m.def_since })),
        //  위아래 — 볼 수 있는 목적끼리만(잠긴 목적은 «있다» 도 싣지 않는다).
        parents: links.filter((l: V) => Number(l.from_goal_id) === Number(g.id) && seen.has(Number(l.to_goal_id))).map((l: V) => ({ id: Number(l.to_goal_id), kind: l.kind })),
        children: links.filter((l: V) => Number(l.to_goal_id) === Number(g.id) && seen.has(Number(l.from_goal_id))).map((l: V) => ({ id: Number(l.from_goal_id), kind: l.kind })) });
    }
    return { as_of: day(c.now), goals };
  });

  def('goal_get', R, async (q, c, i) => {
    const g = await q.one(`SELECT * FROM goal WHERE id=$1`, [i.id]);
    if (!(await canSeeRecord(q, c, 'goal', g))) fail('not_found', `목적 ${i.id} 없음`);
    const v = await goalView(q, c, g);
    v.boundaries = await q.all(`SELECT id, statement, risk_md, severity FROM boundary WHERE status='active' AND goal_id=$1`, [g.id]);
    v.links = await q.all(`SELECT gl.kind, gl.to_goal_id, t.statement AS to_statement, gl.belief_id FROM goal_link gl JOIN goal t ON t.id=gl.to_goal_id WHERE gl.from_goal_id=$1`, [g.id]);
    v.decisions = (await q.all(`SELECT id, title, status, weight, area, decided_at FROM decision WHERE goal_id=$1 AND status <> 'draft' ORDER BY id`, [g.id])).map((d: V) => ({ ...d, decided_at: day(d.decided_at) }));
    v.history = (await q.all(`SELECT cr.id, cr.kind, cr.status, cr.proposed_by, cr.reviewed_by, cr.reason, cr.reviewed_at FROM change_request cr WHERE cr.target_kind='goal' AND cr.target_id=$1 ORDER BY cr.id`, [g.id]))
      .map((x: V) => ({ ...x, kind_label: KIND_LABEL[x.kind], reviewed_at: day(x.reviewed_at) }));
    return v;
  });

  def('metric_get', R, async (q, c, i) => {
    const m = await metricByKey(q, i.key);
    //  정한 신원 · 계산법 실행기의 마지막 고장(#5827 3단계)은 칸이 없는 롤 창에도 읽히게 to_jsonb 로 꺼낸다.
    const defs = (await q.all(`SELECT d.id, d.kind, d.source, d.query_sql, d.how_md, d.grain, d.measured_by, d.valid_from, d.valid_to, d.change_note, d.audited_by,
                                      to_jsonb(d)->>'defined_by' AS defined_by, to_jsonb(d)->>'measure_error' AS measure_error, to_jsonb(d)->>'measure_error_at' AS measure_error_at
                                 FROM metric_def d WHERE d.metric_id=$1 ORDER BY d.valid_from`, [m.id]))
      .map((d: V) => ({ ...d, since: day(d.valid_from), until: day(d.valid_to), valid_from: undefined, valid_to: undefined }));
    const points = (await q.all(`SELECT p.metric_def_id AS def_id, p.at, p.segment, p.value::float8 AS value, p.done, p.evidence_ref, p.variation, p.note FROM metric_point p JOIN metric_def d ON d.id=p.metric_def_id
                                  WHERE d.metric_id=$1 AND ($2::text IS NULL OR p.segment = $2) ORDER BY p.at, p.segment`, [m.id, i.segment ?? null])).map((p: V) => ({ ...p, at: day(p.at) }));
    const links = await q.all(`SELECT ml.id, ml.kind, f.key AS from_metric, t.key AS to_metric, ml.formula, ml.belief_id, ml.expected_lag_days, ml.status FROM metric_link ml JOIN metric f ON f.id=ml.from_metric_id JOIN metric t ON t.id=ml.to_metric_id
                                WHERE ml.from_metric_id=$1 OR ml.to_metric_id=$1 ORDER BY ml.id`, [m.id]);
    return { key: m.key, label: m.label, concept_md: m.concept_md, unit: m.unit, class: m.class, status: m.status, defs, points, links };
  });

  def('decision_get', R, async (q, c, i) => {
    const d = (await q.one(`SELECT * FROM decision WHERE id=$1`, [i.id])) ?? fail('not_found', `결정 ${i.id} 없음`);
    if (d.goal_id && !(await canSeeRecord(q, c, 'goal', await q.one(`SELECT * FROM goal WHERE id=$1`, [d.goal_id])))) fail('not_found', `결정 ${i.id} 없음`);
    return decisionView(q, c, d);
  });

  def('decision_list', R, async (q, c, i) => {
    const agent = i.agent ? await agentByKey(q, i.agent) : null;
    const rows = await q.all(`
      SELECT d.* FROM decision d LEFT JOIN goal g ON g.id = d.goal_id
       WHERE ($1::bigint IS NULL OR d.agent_id = $1) AND ($2::text IS NULL OR d.status = $2) AND ($3::text IS NULL OR d.area = $3) AND ($4::bigint IS NULL OR d.goal_id = $4)
         AND ($5::bigint IS NULL OR EXISTS (SELECT 1 FROM decision_belief db JOIN belief_version v ON v.id=db.belief_version_id WHERE db.decision_id=d.id AND v.belief_id=$5))
         AND ($6::text IS NULL OR d.title ILIKE '%' || $6 || '%' OR d.chosen_md ILIKE '%' || $6 || '%')
         AND (d.goal_id IS NULL OR ${visSql(c, 'goal', 'g', 7)})
       ORDER BY d.id DESC LIMIT ${Math.min(Number(i.limit) || 30, 100)}`, [agent?.id ?? null, i.status ?? null, i.area ?? null, i.goal_id ?? null, i.belief_id ?? null, i.q ?? null, c.member]);
    const out: Row[] = [];
    for (const d of rows) { const v = await decisionView(q, c, d, { full: false }); out.push({ id: v.id, title: v.title, actor: v.actor, area: v.area, weight: v.weight, status: v.status, tier: v.tier, decided: v.decided, overridden: v.overridden, result_due: v.result_due }); }
    return { decisions: out };
  });

  def('belief_get', R, async (q, c, i) => {
    const b = await q.one(`SELECT * FROM belief WHERE id=$1`, [i.id]);
    if (!(await canSeeRecord(q, c, 'belief', b))) fail('not_found', `믿음 ${i.id} 없음`);
    return beliefView(q, c, b);
  });

  def('belief_find', R, async (q, c, i) => {
    const rows = await q.all(`
      SELECT b.* FROM belief b LEFT JOIN belief_version v ON v.belief_id=b.id AND v.valid_to IS NULL
       WHERE b.status <> 'deprecated' AND ${visSql(c, 'belief', 'b', 1)}
         AND ($2::text IS NULL OR b.question ILIKE '%' || $2 || '%' OR v.claim ILIKE '%' || $2 || '%') AND ($3::text IS NULL OR b.kind = $3)
       ORDER BY b.id LIMIT ${Math.min(Number(i.limit) || 30, 100)}`, [c.member, i.q ?? null, i.kind ?? null]);
    const out: Row[] = [];
    for (const b of rows) { const v = await beliefView(q, c, b, { full: false }); out.push({ id: v.id, question: v.question, kind: v.kind, claim: v.current?.claim ?? null, confidence: v.current?.confidence ?? null,
      support_n: v.current?.support_n ?? 0, refute_n: v.current?.refute_n ?? 0, last_tested_at: v.current?.last_tested_at ?? null, pending: v.pending.length, open_question: !!v.open_question, refuted_before: v.history.filter((h: V) => h.closed_as === 'refuted').length }); }
    return { beliefs: out };
  });

  def('review_get', R, async (q, c, i) => {
    const r = (await q.one(`SELECT * FROM review WHERE id=$1`, [i.id])) ?? fail('not_found', `검토 ${i.id} 없음`);
    if (r.goal_id && !(await canSeeRecord(q, c, 'goal', await q.one(`SELECT * FROM goal WHERE id=$1`, [r.goal_id])))) fail('not_found', `검토 ${i.id} 없음`);
    return { id: r.id, kind: r.kind, status: r.status, goal_id: r.goal_id, period: r.period_start ? [day(r.period_start), day(r.period_end)] : null, participants: r.participants, summary_md: r.summary_md,
      held: day(r.held_at), held_by: r.held_by, knowledge_name: r.knowledge_name,
      items: await q.all(`SELECT id, kind, decision_id, change_request_id, note_md FROM review_item WHERE review_id=$1 ORDER BY id`, [r.id]),
      assessments: await q.all(`SELECT id, target_kind, target_id, dimension, rating, computed_score::float8 AS computed_score, judged_score::float8 AS judged_score, rationale_md, assessor_kind, assessor FROM assessment WHERE review_id=$1 ORDER BY id`, [r.id]) };
  });

  // 그린 문서의 «줄 이름» → 표의 행
  def('record_resolve', R, async (q, c, i) => {
    const rows = await q.all(`SELECT label, seq, record_kind, record_id FROM record_doc_line WHERE doc_name=$1 AND ($2::text IS NULL OR label=$2) ORDER BY label, seq`, [i.doc, i.label ?? null]);
    if (!rows.length) fail('not_found', `그린 문서 '${i.doc}'${i.label ? ` 에 줄 '${i.label}'` : ''} 없음`);
    const doc = await q.one(`SELECT kind, target_kind, target_id, release_id FROM record_doc WHERE name=$1`, [i.doc]);
    return { doc: i.doc, ...doc, lines: rows };
  });

  // 화면의 «한눈에» — 에이전트 한 명
  def('agent_overview', R, async (q, c, i) => {
    const a = await agentByKey(q, i.agent);
    a.instructions_md=await agentGuidance(a,q.tx);
    const goals: Row[] = [];
    for (const g of await q.all(`SELECT * FROM goal g WHERE g.agent_id=$1 AND ${visSql(c, 'goal', 'g', 2)} ORDER BY g.id`, [a.id, c.member])) goals.push(await goalView(q, c, g));
    const decisions: Row[] = [];
    for (const d of await q.all(`SELECT d.* FROM decision d WHERE d.agent_id=$1 AND d.status <> 'draft' AND ${goalVis(c, 'd', 2)} ORDER BY coalesce(d.decided_at, d.created_at), d.id`, [a.id, c.member])) decisions.push(await decisionView(q, c, d));
    const bids = await q.all(`
      SELECT DISTINCT b.id FROM belief b WHERE ${visSql(c, 'belief', 'b', 3)} AND (
             b.id IN (SELECT v.belief_id FROM decision_belief db JOIN decision d ON d.id=db.decision_id JOIN belief_version v ON v.id=db.belief_version_id WHERE d.agent_id=$1)
          OR b.id IN (SELECT bc.belief_id FROM belief_candidate bc WHERE bc.created_by=$2)
          OR b.id IN (SELECT oq.belief_id FROM open_question oq WHERE oq.created_by=$2)) ORDER BY b.id`, [a.id, `agent:${a.key}`, c.member]);
    const beliefs: Row[] = [];
    for (const { id } of bids) beliefs.push(await beliefView(q, c, await q.one(`SELECT * FROM belief WHERE id=$1`, [id])));
    const hiddenBeliefs = (await q.one(`SELECT count(DISTINCT bc.belief_id)::int AS n FROM belief_candidate bc WHERE bc.created_by=$1`, [`agent:${a.key}`])).n
      + 0 - beliefs.filter((b) => b.candidates.some((x: V) => x.created_by === `agent:${a.key}`)).length;
    const rights = (await q.all(`SELECT r.id, r.area, r.tier, r.ratifier, r.monitor, r.limits, r.basis_md, r.valid_from, r.valid_to, r.created_by FROM decision_right r WHERE r.agent_id=$1 ORDER BY r.area, r.valid_from`, [a.id]))
      .map((r: V) => ({ ...r, since: day(r.valid_from), until: day(r.valid_to), open: !r.valid_to, valid_from: undefined, valid_to: undefined }));
    const principles: Row[] = [];
    for (const p of await q.all(`SELECT id, ${principleStatement} AS statement, rationale_md, status, valid_from, valid_to, (agent_id IS NULL) AS company FROM principle p WHERE agent_id=$1 OR agent_id IS NULL ORDER BY id`, [a.id]))
      principles.push({ ...p, since: day(p.valid_from), until: day(p.valid_to), valid_from: undefined, valid_to: undefined,
        cases: (await q.all(`SELECT pc.decision_id, pc.role, pc.note, d.title, ${goalVis(c, 'd', 2)} AS seen FROM principle_case pc JOIN decision d ON d.id=pc.decision_id WHERE pc.principle_id=$1`, [p.id, c.member]))
          .map(({ seen, ...x }: V) => (seen ? x : { decision_id: x.decision_id, role: x.role, hidden: true })) });
    const boundaries = (await q.all(`SELECT b.id, b.statement, b.risk_md, b.severity, b.status, b.goal_id, (b.agent_id IS NULL) AS all_agents, b.valid_from FROM boundary b
                                      WHERE (b.agent_id=$1 OR b.agent_id IS NULL) AND ${goalVis(c, 'b', 2)} ORDER BY b.id`, [a.id, c.member])).map((b: V) => ({ ...b, since: day(b.valid_from), valid_from: undefined }));
    const reviews: Row[] = [];
    for (const r of await q.all(`SELECT rv.* FROM review rv WHERE rv.agent_id=$1 AND ${goalVis(c, 'rv', 2)} ORDER BY coalesce(rv.held_at, rv.created_at)`, [a.id, c.member]))
      reviews.push({ id: r.id, kind: r.kind, status: r.status, held: day(r.held_at), held_by: r.held_by, period: r.period_start ? [day(r.period_start), day(r.period_end)] : null, participants: r.participants, summary_md: r.summary_md,
        items: await q.all(`SELECT kind, decision_id, change_request_id, note_md FROM review_item WHERE review_id=$1 ORDER BY id`, [r.id]) });
    const waiting: Row[] = [];
    for (const cr of await q.all(`SELECT * FROM change_request WHERE agent_id=$1 AND status='proposed' ORDER BY id`, [a.id])) waiting.push(await changeView(q, c, cr));
    const questions = await q.all(`SELECT oq.id, oq.belief_id, oq.question, oq.reason, oq.ask_whom, oq.status, oq.ask_count FROM open_question oq
                                     WHERE oq.created_by=$1 AND oq.status IN ('open','asked') AND EXISTS (SELECT 1 FROM belief b WHERE b.id=oq.belief_id AND ${visSql(c, 'belief', 'b', 2)}) ORDER BY oq.id`, [`agent:${a.key}`, c.member]);
    // 달라진 것 — 반영된 변경안을 때 순서로(판 번호와 함께)
    const RANK: Record<string, number> = { forbidden: 0, pre_approval: 1, post_review: 2, sole: 3 };
    const changeRows = await q.all(`SELECT r.id AS release_id, r.note, r.released_at, cr.id AS change_request_id, cr.kind, cr.proposed_by, cr.reviewed_by, cr.reason, cr.decision_id, cr.review_id, cr.payload, cr.target_kind, cr.target_id
                                      FROM state_release r JOIN change_request cr ON cr.id=r.change_request_id WHERE cr.agent_id=$1 ORDER BY r.id`, [a.id]);
    //  볼 수 없는 목적 · 믿음에 대한 변경은 «달라졌다» 는 것만 남기고 한 줄과 이유를 가린다(번호도 싣지 않는다).
    for (const x of changeRows) if (!(await canSeeChange(q, c, x))) Object.assign(x, { note: hiddenNote(x.kind), reason: null, decision_id: null, review_id: null, hidden: true });
    const changes = changeRows
      .map(({ payload, target_kind: _tk, target_id: _ti, ...x }: V) => ({ ...x, at: day(x.released_at), released_at: undefined, kind_label: KIND_LABEL[x.kind],
        widened: x.kind === 'right_change' && payload?.before ? RANK[payload.tier] > RANK[payload.before.tier] : undefined,
        narrowed: x.kind === 'right_change' && payload?.before ? RANK[payload.tier] < RANK[payload.before.tier] : undefined }));
    const stages = (await q.all(`SELECT cr.payload, cr.reviewed_by, cr.reviewed_at, cr.reason FROM change_request cr WHERE cr.kind='agent_change' AND cr.agent_id=$1 AND cr.status='applied' ORDER BY cr.id`, [a.id]))
      .filter((x: V) => x.payload?.patch?.stage || x.payload?.create).map((x: V) => ({ at: day(x.reviewed_at), from: x.payload?.before?.stage ?? null, to: x.payload?.patch?.stage ?? x.payload?.create?.stage, by: x.reviewed_by, reason: x.reason }));
    //  #5827 4단계 — 사람이 대화에서 낸 결정은 에이전트의 실적이 아니다(격리 리뷰 4단계 R2 N7) — 목록에는 남고(steered_by) 요약에서는 뺀다.
    const dn = decisions.filter((d) => !['cancelled'].includes(d.status) && !d.steered_by);
    const summary = {
      decisions: dn.length, by_tier: Object.fromEntries(['sole', 'post_review', 'pre_approval'].map((t) => [t, dn.filter((d) => d.tier === t).length])),
      exploratory: dn.filter((d) => d.exploratory).length, overridden_by_human: dn.filter((d) => d.overridden).length,
      overrides_absorbed: (await q.one(`SELECT count(DISTINCT d.id)::int AS n FROM decision d JOIN belief_candidate bc ON bc.origin='human_override' AND bc.origin_ref='decision:' || d.id AND bc.status='adopted' WHERE d.agent_id=$1 AND d.overridden`, [a.id])).n,
      beliefs_revised: changes.filter((x: V) => x.kind === 'belief_decision' && /앞 판/.test(x.note ?? '')).length,
      beliefs_refuted_by_own_test: (await q.one(`SELECT count(DISTINCT v.id)::int AS n FROM belief_version v JOIN belief_evidence e ON e.version_id=v.id AND e.stance='refute' AND e.counted
                                                   JOIN decision d ON e.lineage_key = 'decision:' || d.id WHERE v.closed_as='refuted' AND d.agent_id=$1`, [a.id])).n,
      principles_active: principles.filter((p) => p.status === 'active' && !p.company).length,
      rights_widened: changes.filter((x: V) => x.widened).length, rights_narrowed: changes.filter((x: V) => x.narrowed).length,
    };
    //  설정(일하는 방식 · 손발 · 리듬) — 화면의 «설정» 이 이것을 그대로 보이고 고친다(agent_define). 고를 수 있는 손발은 그 앱의 동의 안.
    //  run_host — 실행이 도는 앱(정하지 않았으면 기본 「에이전트」 앱) · consent — 책임자가 그 앱에 동의했나(리듬은 책임자 이름으로 돈다) · routine_status — 리듬마다 다음 때 · 지난번 결과.
    const status = await routineStatusOf(q, String(a.key), new Date(c.now));
    //  #5827 1단계 — 에이전트는 자기 신원(구성원)으로 일한다. 설정에는 요청 관계(정하기 전이면 «모두 + 돌리던 앱») · 신원의 권한 요약 · 게이트웨이 도구 전체의 손발 후보를 싣는다.
    //   «돌리는 앱» · 책임자 동의는 없어졌다(에이전트는 책임자 이름으로 돌지 않는다).
    const memberId: string | null = await viewMember(c, a);
    //  #6818 — 에이전트는 일반 구성원의 AI 가 기본으로 쓰는 도구를 함께 쓴다(통째로 끄거나 하나씩 뺀다). 지금 무엇이 거기 드는지 이름으로 보인다.
    const spec = { instructions_md: a.instructions_md ?? null, tools: Array.isArray(a.tools) ? a.tools.map(currentToolName).filter((t: string) => !ALWAYS_TOOLS.includes(t)) : null,
      like_member: likesMember(a), tools_off: toolsOffOf(a), member_tools: await (await import('./member-tools.js')).memberToolsView(memberId ?? ''), tool_rules: await (await import('./ceiling.js')).toolRulesView(String(a.key)),
      routines: (Array.isArray(a.routines) ? a.routines : []).map((r: V) => ({ ...r, status: status[r.key] ?? null })),
      requesters: effectiveRequesters(a.requesters), requesters_set: Array.isArray(a.requesters),
      tool_choices: await agentToolChoices(),
      //  #6666 — 모델 · 생각 깊이 · 도는 컴퓨터와 고를 수 있는 컴퓨터(함께 쓰는 것 · 책임자의 것).
      run: { ...runChoiceOf(a.run_setup), nodes: (await (await import('../../node/store.js')).listNodes()).filter((n) => nodeUsable(n, String(a.sponsor_member))).map((n) => ({ id: n.id, name: n.name, shared: n.shared, last_seen: n.last_seen })) },
      identity: memberId ? await identitySummary(memberId) : null,
      //  #5827 2단계 — 바깥 앱: 이 에이전트를 부르는 다리의 경로(읽기 — 관리자가 다리 설정에서 정한다) · 쓰기 범위(관리자가 판정) · 고를 수 있는 슬랙 다리.
      writes: Array.isArray(a.writes) ? a.writes : [],
      routes: await (await import('../../org/bridge/agent.js')).routesOfAgent(String(a.key)),
      bridges: (await q.all(`SELECT b.id, b.note, to_jsonb(b)->>'transport' AS transport FROM org_slack_bridge b WHERE b.enabled ORDER BY b.id`))
        .filter(b => isSlackTransport(b.transport ?? "slack_socket")).map(b => ({ id: b.id, note: b.note ?? null })),
      //  #5827 4단계 — 지금 이 에이전트가 붙은 대화 세션 수(«대화에서 쓰기» 타일).
      sessions: await (await import('./session-agent.js')).liveSessionCount(String(a.key)) };
    //  보는 사람이 이 에이전트에게 일을 맡길 수 있나(피드백 · 요청) — 화면이 피드백 칸을 보일지 정한다(서버도 같은 판정으로 막는다 — tools-write feedback_add).
    const viewerTeams = c.member ? (await q.all(`SELECT tm.team_id::text AS id FROM team_member tm JOIN team t ON t.id = tm.team_id WHERE tm.member_id = $1 AND t.state <> 'archived'`, [c.member])).map((r: V) => String(r.id)) : [];
    const viewerMayRequest = personMayRequest(spec.requesters, c.member ?? null, viewerTeams, String(a.sponsor_member));
    //  #6744 — 앱에서 맡은 일(증류 업무 …)과 맡기로 정해 둔 정기 작업(#6830).
    const duties = await (await import('./duties.js')).dutiesOfAgent(String(a.key));
    return { agent: { key: a.key, name: a.name, default: await isDefaultAgent(q, a.id), stage: a.stage, sponsor: a.sponsor_member, charter_md: a.charter_md, created: day(a.created_at) }, as_of: day(c.now),
      goals, waiting, duties, questions, decisions, beliefs, beliefs_hidden: Math.max(0, hiddenBeliefs), principles, boundaries, rights, reviews, changes, stages, summary, due: await dueForAgent(q, c, a),
      spec, runs: await runsOfAgent(q, a, 20, { member: c.member, admin: c.admin }), feedback: await feedbackOf(q, Number(a.id), 30), viewer_may_request: viewerMayRequest };
  });
}
