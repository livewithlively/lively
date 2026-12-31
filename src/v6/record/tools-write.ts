// =====================================================================
// 쓰기 도구 — «행위 하나 = 호출 하나 = 트랜잭션 하나»
//  · 에이전트는 표를 직접 고치지 않는다. 결정 · 결과 · 질문은 바로 적고, 다스려지는 상태
//    (목적 · 목표치 · 계산법 · 경계 · 결정권 · 에이전트의 설정)는 변경안으로만 낸다. 반영은 판정이 한다(service.ts applyChange).
//  · 배운 것 · 판단 기준 · 일하는 원칙은 여기 적지 않는다 — 에이전트의 기억(knowledge_save)에 둔다(#6933). 옛 믿음과 원칙은 읽기만 한다.
//  · 빠진 것은 한 번에 전부 알려 준다(오류 문구에 목록을 싣는다 — 코어의 MCP 어댑터는 오류의 body 를 싣지 않는다).
//  · 서버가 채우는 것: 누가(구성원 · 에이전트) · 어느 세션 · 그때의 판 번호 · 쓴 결정권과 층 · 그때의 계산법 · 본 지식.
// =====================================================================
import { needColumn } from "../../db/column-ready.js";
import { dataStores } from "../../db/data-stores.js";
import { ONBOARDING_CREATE_NOTE, DEFAULT_KEEPS, fail, missing, pick, num, day, actorOf, agentByKey, metricByKey, openDef, rightFor, maxRelease,
  checkTaskLinks, gate, judgeOf, propose, review, canSeeRecord, questionVis, readerOf, insertMeasure, assertOwned, NEVER_SOLE, OWN_SCHEDULE_REVIEWER, steeredBy, insWithOptional, clip, tellOverride,
  type Q, type RecordCtx, type Row, type Def, type ToolMeta, type Gate } from "./service.js";
import { isSlackTransport } from "../../org/bridge/plan.js";
import { standingPrinciples } from "./guidance-memory.js";
import { mayRequest } from "./agent-run.js";
import { limitsToolsValid } from "./denied-tools.js";
import { choiceDiff, nextChoice, runChoiceOf, withChoice, type RunChoice } from "./run-setup.js";
import { checkAgentModels } from "./work-limits.js";
import { checkDutyNodes } from "./duty-node.js";
import { normalizeTools, normalizeRoutines, fillRoutines, scheduleOnlyChange, settleAskers, normalizeRequesters, normalizeWrites, toolsOffOf, AGENT_TOOLS_OFF_MAX, CHARTER_MAX, INSTRUCTIONS_MAX, FEEDBACK_MAX, type Requester, type Routine, type WriteScope } from "./agent-spec.js";
import { isBuiltinToolName } from "../../mcp/mcp-surface.js";
import { currentToolName, isRemovedTool } from "../../mcp/tool-names.js";
import { isValidCron } from "../../scheduler/cron-expr.js";
import { registerDutyTools, dutyAsker, SELF_STARTS_PER_DAY, oftenerThanHourly, growsPastDailyCap, turnedOffByItself } from "./self-duty.js";
import { registerTriggerTools } from "./self-trigger.js";
import { registerRecommendations } from "./app-recommendation.js";
import { insertMetricDef, ensureMeasureCron } from "./measure.js";
import { ALWAYS_TOOLS } from "./access-spec.js";
import { agentToolNames } from "./agent-tools.js";
import { CONFIRM_ONLY } from "./confirm-tools.js";
import { isDefaultAgent } from "./default-agent.js";
import { recordSessionApplyEnabled } from "./enabled.js";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type V = any;   // 입력 · 행에서 꺼낸 값 — 꼴은 도구 정의(spec.ts)와 스키마(v6/schema/record.ts)가 정한다

type Miss = ReturnType<typeof missing>;
const W: ToolMeta = { kind: 'write', surfaces: ['mcp', 'web'] };                 // 세션(AI) · 화면(사람)
const W_SYS: ToolMeta = { kind: 'write', surfaces: ['mcp', 'web', 'system'] };   // + 정기 작업
const W_WEB: ToolMeta = { kind: 'write', surfaces: ['web'] };                    // 사람이 화면에서만
const W_JUDGE: ToolMeta = { kind: 'write', surfaces: ['web', 'mcp'] };           // 판정 — 화면의 사람, 또는 승인 주체로 지정된 다른 에이전트

const TIERS = ['forbidden', 'pre_approval', 'post_review', 'sole'];
const REVIEW_KINDS = ['goal_setting', 'checkin', 'grading', 'retro', 'audit'];
const ITEM_KINDS = ['decision_review', 'belief_change', 'principle_change', 'right_change', 'goal_objection', 'target_change', 'metric_change', 'assumption_debate', 'org_feedback'];
const PROCESS_RATINGS = ['sound', 'partly', 'unsound'];      // 과정이 옳았다 · 부분적으로 · 옳지 않았다 — 셀 수 있게 말을 정해 둔다
function checkAssessment(m: Miss, a: Row, at: string): void {
  m.req(['goal', 'goal_measure', 'decision', 'agent'].includes(a.target_kind) && a.target_id, `${at}.target_kind · target_id`, 'goal · goal_measure · decision · agent 와 그 id');
  m.req(a.dimension, `${at}.dimension`, 'process(과정이 옳았나) · attainment(달성) · 그 밖에 재지 못하는 차원의 이름');
  if (a.dimension === 'process') m.req(PROCESS_RATINGS.includes(a.rating), `${at}.rating`, 'process 는 sound(옳았다) · partly(부분적으로 옳았다) · unsound(옳지 않았다)');
  else if (a.dimension === 'attainment') m.req(a.judged_score != null && a.judged_score >= 0 && a.judged_score <= 1, `${at}.judged_score`, 'attainment 는 0~1 의 점수(계산된 점수가 있으면 computed_score 에 함께)');
  else m.req(a.rating || a.judged_score != null, `${at}.rating|judged_score`);
  m.req(a.rationale_md, `${at}.rationale_md`, '그렇게 본 이유');
}
const DEF_FIELDS = ['kind', 'source', 'query_sql', 'how_md', 'grain', 'measured_by'];
const GOAL_IN = ['statement', 'criteria_md', 'rationale_md', 'expectation', 'period_start', 'period_end', 'review_every', 'visibility', 'sponsor_member', 'kind'];
const D_FIELDS = ['goal_id', 'area', 'weight', 'title', 'situation_md', 'chosen_md', 'rationale_md', 'rationale_basis', 'revert_md', 'exploratory', 'source_id'];
// 입력을 칸 목록으로 통째로 읽는 도구 — 정의(spec.ts)와 구현을 대조할 때 쓴다
export const READS_BY_LIST: Readonly<Record<string, readonly string[]>> = { decision_record: D_FIELDS, goal_propose: GOAL_IN };
/** 질문과 답의 상한 — 둘을 합친 글이 피드백 하나(FEEDBACK_MAX)에 들어간다. 긴 질문은 QUOTE_MAX 까지만 옮긴다. */
const QUESTION_MAX = 2000, ANSWER_MAX = 3000, QUOTE_MAX = 900;
const words = (x: unknown): string => (typeof x === 'string' ? x.trim() : '');

// 방식(프로필)의 기본값 — 표에 없으면 처음 쓰일 때 그 워크스페이스에 심는다.
//  부팅 때 심으면 첫 워크스페이스에만 들어간다(스키마 초기화는 워크스페이스마다 돌지 않는다 — db/tenant-column.ts 의 «시드는 primary 에만 떨어진다»).
const BUILTIN_PROFILES: Readonly<Record<string, Row>> = {
  okr: { label: 'OKR', terms: { goal: 'Objective', measure: 'Key Result' }, limits: { goals_per_owner: 5, measures_per_goal: 3 },
    cadence: { plan: 'quarter', review: 'week', grade: 'quarter' }, scoring: { expected: { committed: 1.0, aspirational: 0.7 } } },
  kpi: { label: 'KPI', terms: { goal: '목표', measure: 'KPI' }, limits: {}, cadence: { plan: 'year', review: 'month', grade: 'year' }, scoring: { expected: { committed: 1.0 } } },
  plain: { label: '기본', terms: { goal: '목적', measure: '지표' }, limits: {}, cadence: { review: 'week' }, scoring: {} },
};
async function profileByKey(q: Q, key: string, now: string): Promise<Row> {
  const hit = await q.one(`SELECT * FROM goal_profile WHERE key=$1`, [key]);
  if (hit) return hit;
  const b = BUILTIN_PROFILES[key] ?? fail('not_found', `프로필 '${key}' 없음 — 쓸 수 있는 것: ${Object.keys(BUILTIN_PROFILES).join(' · ')}`);
  return q.ins('goal_profile', { key, kinds: [], ...b, builtin: true, created_at: now });
}

// 공개범위가 members 인데 대상을 주지 않으면 만든 사람을 대상으로 둔다(대상이 비면 관리자만 보게 되므로).
//  #5827 1단계 — 에이전트 구성원이 쓴 기록은 책임자도 대상이다. 에이전트 구성원 하나만 대상이면 사람 아무도 못 본다(격리 리뷰 R1 F4).
//  #5827 4단계 — 사람이 대화에서 에이전트로 쓴 기록은 그 에이전트(구성원)와 책임자도 대상이다 — 그 에이전트의 실행 · 브리프에 보이게(격리 리뷰 4단계 R1 F13).
const audienceOf = (c: RecordCtx, visibility: string | undefined, audience: Row[] | undefined): Row[] => {
  if (audience?.length) return audience;
  if (visibility !== 'members' || !c.member) return [];
  const ids: string[] = [String(c.member)];
  if (c.agent && c.agent.member_id === c.member && c.agent.sponsor_member) ids.push(String(c.agent.sponsor_member));
  if (steeredBy(c)) {
    if (c.agent?.member_id) ids.push(String(c.agent.member_id));
    if (c.agent?.sponsor_member) ids.push(String(c.agent.sponsor_member));
  }
  return [...new Set(ids)].map((id) => ({ kind: 'member', id }));
};
function checkMeasure(m: Miss, x: Row, at: string): void {
  const role = x.role ?? 'primary';
  m.req(x.metric, `${at}.metric`, '등록된 지표의 key');
  m.req(['primary', 'guardrail', 'context'].includes(role), `${at}.role`, 'primary · guardrail · context');
  if (role !== 'context') m.req(x.proxy_rationale_md, `${at}.proxy_rationale_md`, '이 지표가 이 목적을 대리한다고 보는 근거');
  if (role === 'primary') m.req(x.target != null || x.low != null || x.high != null, `${at}.target`, '목표값(범위면 low · high)');
  if (role === 'guardrail') m.req(x.low != null || x.high != null, `${at}.low|high`, '넘으면 안 되는 선');
}
function checkDef(m: Miss, d: Row, at = 'def'): void {
  m.req(['numeric', 'completion', 'evidence'].includes(d.kind), `${at}.kind`, 'numeric · completion · evidence');
  const by = d.measured_by ?? 'system';
  m.req(['system', 'member', 'agent'].includes(by), `${at}.measured_by`, 'system · member · agent');
  if (by === 'system') { m.req(d.source, `${at}.source`, '등록된 읽기 데이터소스 이름'); m.req(d.query_sql, `${at}.query_sql`, '단일 SELECT'); }
  else m.req(d.how_md, `${at}.how_md`, '재는 방법 — 사람 · 에이전트가 재는 지표는 방법을 글로 적는다');
}
const GOAL_LINKS = ['derived', 'from_measure', 'contributes', 'causal'];
/** 연결의 근거 — 인과 · 가설은 왜 그렇게 보는지 글로 적는다. 옛 연결의 믿음 번호는 읽기만 한다. */
function checkBasis(m: Miss, l: Row, at: string, needs: boolean): void {
  if (l.belief_id != null) m.xs.push({ field: `${at}.belief_id`, why: '믿음 번호는 받지 않는다 — 근거를 basis_md 에 글로 적는다' });
  if (needs) m.req(words(l.basis_md), `${at}.basis_md`, '그렇게 보는 근거');
}
function checkGoalLinks(m: Miss, links: readonly Row[], at: string): void {
  links.forEach((l, n) => {
    m.req(l.to_goal_id, `${at}[${n}].to_goal_id`);
    m.req(GOAL_LINKS.includes(l.kind), `${at}[${n}].kind`, GOAL_LINKS.join(' · '));
    checkBasis(m, l, `${at}[${n}]`, l.kind === 'causal');
    if (l.kind === 'from_measure') m.req(l.measure_id, `${at}[${n}].measure_id`, '위쪽 목적의 어느 측정에서 나왔나');
  });
}
/** 잇는 위쪽 목적은 낸 쪽이 볼 수 있어야 하고, 그 지표는 위쪽 목적의 것이어야 한다. */
async function assertGoalLinks(q: Q, c: RecordCtx, links: readonly Row[]): Promise<void> {
  for (const l of links) {
    if (!(await canSeeRecord(q, c, 'goal', await q.one(`SELECT * FROM goal WHERE id=$1`, [l.to_goal_id])))) fail('not_found', `목적 ${l.to_goal_id} 없음`);
    if (l.measure_id != null) await assertOwned(q, 'goal_measure', [l.measure_id], 'goal_id = $2', [l.to_goal_id], '위쪽 목적의 지표(goal_measure)');
  }
  if (links.some((l) => l.basis_md)) await needColumn('goal_link', 'basis_md', q.tx);
}
/** 후보 가운데 활동 중인 사람 구성원 하나 — 없으면 null. */
async function activeMember(q: Q, ids: readonly unknown[]): Promise<string | null> {
  for (const id of ids) if (id && (await q.one(`SELECT 1 AS ok FROM org_member WHERE id=$1 AND kind='human' AND state='active'`, [id]))) return String(id);
  return null;
}
async function trackRecord(q: Q, agentId: unknown, area: unknown): Promise<Row> {
  const d = await q.one(`SELECT count(*) FILTER (WHERE status NOT IN ('draft','cancelled'))::int AS decisions,
                                count(*) FILTER (WHERE overridden)::int AS overridden_by_human,
                                count(*) FILTER (WHERE status IN ('measured','reviewed'))::int AS measured,
                                count(*) FILTER (WHERE exploratory)::int AS exploratory
                           FROM decision WHERE agent_id=$1 AND area=$2 AND (to_jsonb(decision)->>'steered_by') IS NULL`, [agentId, area]);
  const a = await q.all(`SELECT s.rating, count(*)::int AS n FROM assessment s JOIN decision d ON d.id=s.target_id LEFT JOIN review r ON r.id=s.review_id
                          WHERE s.target_kind='decision' AND s.dimension='process' AND s.assessor_kind='member' AND d.agent_id=$1 AND d.area=$2 AND (to_jsonb(d)->>'steered_by') IS NULL
                            AND (s.review_id IS NULL OR r.status='held') GROUP BY s.rating`, [agentId, area]);
  return { ...d, process: Object.fromEntries(a.map((x) => [x.rating, x.n])) };
}
async function holdReview(q: Q, c: RecordCtx, r: Row, by: string, heldAt?: string | null): Promise<unknown[]> {
  await q.upd('review', { id: r.id }, { status: 'held', held_at: heldAt ?? c.now, held_by: by });
  const moved: unknown[] = [];
  // 사람의 과정 평가만 결정을 «돌아봄»으로 넘긴다 — 에이전트가 자기 평가로 자기 결정을 넘기지 못한다
  for (const a of await q.all(`SELECT DISTINCT target_id FROM assessment WHERE review_id=$1 AND target_kind='decision' AND dimension='process' AND assessor_kind='member'`, [r.id])) {
    const d = await q.one(`SELECT id, status FROM decision WHERE id=$1`, [a.target_id]);
    if (d?.status === 'measured') { await q.upd('decision', { id: d.id }, { status: 'reviewed', reviewed_at: c.now, updated_at: c.now }); moved.push(d.id); }
  }
  return moved;
}

/**
 * 에이전트가 자기 일정(있던 리듬의 때 · 켬 · 끔)만 바꾸는가(#6802). 아니면 null — 종전대로 판정을 받는다.
 *  바로 확정하는 것은 정기 업무가 도는 중에 스스로 한 것과, 책임자 본인이 시킨 것뿐이다. 다른 사람 · 앱 · 봇의 글이 시킨 것은 그 글이 남의 에이전트의 일정을 바꾸게 되므로 책임자가 판정한다.
 *  사람이 끈 리듬은 스스로 켜지 못한다 — 사람이 멈춰 둔 일이 말없이 다시 돌지 않게.
 */
async function ownSchedule(q: Q, c: RecordCtx, cur: Row, routines: readonly Routine[]): Promise<{ by: string | null; why: string; self?: boolean } | null> {
  if (!c.agent || Number(c.agent.id) !== Number(cur.id)) return null;
  const change = scheduleOnlyChange(cur.routines, routines, oftenerThanHourly);
  if (!change) return null;
  const wait = (why: string): { by: null; why: string } => ({ by: null, why: `${why} — 책임자의 판정을 기다린다` });
  const sponsor = String(cur.sponsor_member), bySponsor = !c.self_run && c.asker === sponsor;
  if (!c.self_run && !bySponsor) return wait('책임자가 아닌 쪽이 시킨 일정 변경이다');
  if (change.tooOften.length) return wait(`한 시간에 한 번보다 잦은 때는 스스로 정하지 못한다(${change.tooOften.join(' · ')})`);
  const past = growsPastDailyCap(cur.routines, routines);
  if (past !== null) return wait(`리듬을 꺼 둔 것까지 모두 합쳐 하루 ${SELF_STARTS_PER_DAY}번까지 스스로 정한다(이대로면 ${past}번)`);
  if (bySponsor) return { by: sponsor, why: '책임자가 대화에서 시킨 일정 변경' };
  for (const key of change.turnedOn) if (!(await turnedOffByItself(q, cur, key))) return wait(`사람이 꺼 둔 리듬은 스스로 켜지 못한다(${key})`);
  return { by: OWN_SCHEDULE_REVIEWER, why: '에이전트가 자기 일정을 스스로 바꿈', self: true };
}
export function registerWrites(def: Def): void {
  registerDutyTools(def);
  registerTriggerTools(def);
  registerRecommendations(def);
  // ---------- 에이전트 정의 ----------
  def('agent_define', W, async (q, c, i) => {
    //  잠그고 읽는다 — 리듬은 목록을 통째로 갈아 끼우므로, 읽은 뒤 사람이 고친 것을 덮지 않게(#6802 판정 없이 바로 반영되는 길이 생겼다).
    const cur = i.key ? await q.one(`SELECT * FROM agent WHERE key=$1 FOR NO KEY UPDATE`, [i.key]) : null;
    const m = missing();
    m.req(i.key, 'key', "고정된 짧은 이름('conversion')");
    if (!cur) { m.req(i.name, 'name'); m.req(i.sponsor_member, 'sponsor_member', '책임지는 사람(구성원 id)'); m.req(i.charter_md, 'charter_md', '맡은 역할'); }
    m.req(i.reason, 'reason');
    m.stop('에이전트를 정의하려면');
    //  책임자는 활성 사람 구성원이다 — 에이전트 구성원을 책임자로 두면 그 에이전트가 읽은 것이 다른 에이전트와 그 요청자에게 간다(에이전트끼리 부르기의 옆문 · 격리 리뷰 R2 S9).
    if (i.sponsor_member !== undefined && !(await q.one(`SELECT 1 AS ok FROM org_member WHERE id=$1 AND kind='human' AND state='active'`, [i.sponsor_member])))
      fail('invalid', `책임자 '${i.sponsor_member}' 는 활성 사람 구성원이 아니다 — 책임자는 사람이 맡는다`);
    //  key 는 화면 주소(#/agents/<key>) · REST 주소 · 부른 쪽 표기(agent:<key>)에 그대로 쓰인다 — 새로 만들 때 꼴을 정한다. 'inbox' 는 판정함의 주소다.
    if (!cur && (!/^[a-z][a-z0-9-]{1,39}$/.test(String(i.key)) || i.key === 'inbox'))
      fail('invalid', `에이전트의 key '${i.key}' 는 쓰지 못한다 — 소문자로 시작하는 2~40자(소문자 · 숫자 · 하이픈)이고 'inbox' 는 「승인 요청」 화면의 주소라 비워 둔다`);
    // 앱은 requesters의 허용된 요청자다. 담당은 실행을 접수할 때마다 별도로 확인한다.
    // 승인한 지침은 담당의 기억에 남기며 도구 권한 확대는 사람이 판정한다.
    // 저장해 둔 목록에 남은 없앤 도구의 이름은 조용히 뺀다. 처음부터 없던 이름은 거절한다.
    const bad: string[] = [], nowName = (n: unknown): unknown => (typeof n === 'string' ? currentToolName(n) : n), always = (n: unknown): boolean => (ALWAYS_TOOLS as readonly unknown[]).includes(n);
    let tools: string[] | undefined;
    //  손발은 게이트웨이 도구 전체에서 고른다(#5827 1단계) — 앱 문맥 도구 · 관리자 · 실행 환경 범위 도구 · 기록 도구(늘 켜짐)는 받지 않는다. 어느 실행이나 갖는 도구(ALWAYS_TOOLS)를 적으면 적지 않은 것과 같다.
    if (i.tools !== undefined) {
      const allowed = await agentToolNames();
      const r = normalizeTools(Array.isArray(i.tools) ? i.tools.map(nowName).filter((n) => !always(n) && !isRemovedTool(n)) : i.tools, (n) => isBuiltinToolName(n) && allowed.has(n)); tools = r.tools; bad.push(...r.errors);
    }
    if (i.like_member !== undefined && typeof i.like_member !== 'boolean') bad.push('like_member(구성원과 같은 기본 도구)는 true · false 로 정한다');
    //  기본 도구에서 뺄 것(#6818) — 바깥 앱의 도구도 뺀다. 이미 빼 둔 것은 그사이 없어진 도구여도 그대로 받는다(다른 것을 고치는 저장이 막히지 않게).
    let toolsOff: string[] | undefined;
    if (i.tools_off !== undefined) {
      const [mine, { outsideToolNames }] = await Promise.all([agentToolNames(), import('./member-tools.js')]), outside = await outsideToolNames(), had = new Set(toolsOffOf(cur ?? {}));
      const names = Array.isArray(i.tools_off) ? i.tools_off.map(nowName) : i.tools_off, stuck = Array.isArray(names) ? names.filter(always) : [];
      if (stuck.length) bad.push(`tools_off 로 뺄 수 없는 도구다(어느 실행이나 갖는다): ${stuck.join(' · ')}`);
      const r = normalizeTools(Array.isArray(names) ? names.filter((n) => !always(n) && !isRemovedTool(n)) : names, (n) => mine.has(n) || CONFIRM_ONLY.has(n) || outside.has(n) || had.has(n), { field: 'tools_off', max: AGENT_TOOLS_OFF_MAX });
      toolsOff = r.tools; bad.push(...r.errors);
    }
    let routines: unknown[] | undefined;
    if (i.routines !== undefined) { const r = normalizeRoutines(fillRoutines(i.routines, cur?.routines), isValidCron), s = settleAskers(r.routines, cur?.routines, dutyAsker(c)); routines = s.routines; bad.push(...r.errors, ...s.errors); }
    if (typeof i.charter_md === 'string' && i.charter_md.length > CHARTER_MAX) bad.push(`charter_md 는 ${CHARTER_MAX.toLocaleString()}자까지다(${i.charter_md.length.toLocaleString()}자) — 자세한 방법은 instructions_md 에 적는다`);
    if (i.instructions_md !== undefined && typeof i.instructions_md === 'string' && i.instructions_md.length > INSTRUCTIONS_MAX)
      bad.push(`instructions_md 는 ${INSTRUCTIONS_MAX.toLocaleString()}자까지다(${i.instructions_md.length.toLocaleString()}자)`);
    //  «돌리는 앱» 은 없어졌다(대표 결정 2026-12-02 — 에이전트는 자기 신원으로 게이트웨이에서 돈다). 앱이 이 에이전트를 부르게 하려면 요청 관계에 앱을 넣는다.
    if (i.app_id !== undefined) bad.push("app_id(돌리는 앱)는 없어졌다 — 앱이 이 에이전트를 부르게 하려면 requesters 에 {kind:'app', id} 를 넣는다");
    //  요청 관계(누가 일을 맡길 수 있나) — 사람 · 팀 · 앱이 실제로 있는지 본다(없는 이름을 «정했다» 로 남기지 않게).
    let requesters: Requester[] | undefined;
    if (i.requesters !== undefined) {
      const r = normalizeRequesters(i.requesters);
      requesters = r.requesters; bad.push(...r.errors);
      for (const x of requesters) {
        if (x.kind === 'member' && !(await q.one(`SELECT 1 AS ok FROM org_member WHERE id=$1 AND kind='human' AND state='active'`, [x.id]))) bad.push(`요청 관계의 구성원 '${x.id}' 가 없다`);
        if (x.kind === 'team' && !(await q.one(`SELECT 1 AS ok FROM team WHERE id::text=$1`, [x.id]))) bad.push(`요청 관계의 팀 '${x.id}' 가 없다`);
        if (x.kind === 'app' && !(await q.one(`SELECT 1 AS ok FROM org_app WHERE id=$1`, [x.id]))) bad.push(`요청 관계의 앱 '${x.id}' 가 없다`);
      }
    }
    //  #5827 2단계 — 바깥 앱에 쓰기 범위(bridge_post). 다리가 있고 슬랙 다리인지 본다(채널이 그 슬랙에 있는지는 쓸 때 슬랙이 답한다).
    let writes: WriteScope[] | undefined;
    if (i.writes !== undefined) {
      const r = normalizeWrites(i.writes);
      writes = r.writes; bad.push(...r.errors);
      for (const w of writes) {
        const br = await q.one(`SELECT to_jsonb(b)->>'transport' AS transport FROM org_slack_bridge b WHERE b.id = $1`, [w.bridge]).catch(() => null);
        if (!br) bad.push(`쓰기 범위의 다리 '${w.bridge}' 가 없다`);
        else if (!isSlackTransport(br.transport ?? 'slack_socket')) bad.push(`다리 '${w.bridge}' 는 슬랙 다리가 아니다(웹훅에는 쓸 수 없다)`);
      }
    }
    //  #6666 — 어떤 모델로 · 얼마나 깊이 · 어느 컴퓨터에서 도나. 컴퓨터를 바꾸면 그 컴퓨터의 셸을 쓰게 되므로 관리자가 판정한다(service.judgeOf).
    let runSetup: Partial<RunChoice> | undefined;
    if (['model', 'effort', 'node'].some((k) => i[k] !== undefined) || (cur?.run_setup && i.sponsor_member !== undefined)) {
      const { listNodes } = await import('../../node/store.js');
      const r = nextChoice(runChoiceOf(cur?.run_setup), i, { sponsor: String(i.sponsor_member ?? cur?.sponsor_member ?? ''), nodes: await listNodes() });
      bad.push(...r.errors);
      const diff = choiceDiff(runChoiceOf(cur?.run_setup), r.choice);
      if (Object.keys(diff).length) runSetup = diff;
    }
    if (bad.length) fail('invalid', `에이전트 설정을 받지 못했다 — ${bad.join(' · ')}`);
    if (!cur || routines || runSetup?.model !== undefined || i.stage !== undefined) {
      checkAgentModels({ stage:i.stage ?? cur?.stage, run_setup:withChoice(cur?.run_setup,runSetup), routines:routines ?? cur?.routines },cur ?? undefined);
    }
    if (cur && i.stage === 'retired' && (await isDefaultAgent(q, cur.id))) fail('bad_state', DEFAULT_KEEPS);
    const patch: Row = { ...pick(i, ['name', 'sponsor_member', 'stage', 'charter_md', 'instructions_md']),
      ...(tools !== undefined ? { tools } : {}), ...(routines !== undefined ? { routines } : {}), ...(requesters !== undefined ? { requesters } : {}),
      ...(writes !== undefined ? { writes } : {}), ...(i.like_member !== undefined ? { like_member: i.like_member } : {}), ...(toolsOff !== undefined ? { tools_off: toolsOff } : {}), ...(runSetup !== undefined ? { run_setup: runSetup } : {}) };
    if (cur && !Object.keys(patch).length) fail('incomplete', '무엇을 고칠지 — name · sponsor_member · stage · charter_md · instructions_md · tools · like_member · tools_off · routines · requesters · writes · model · effort · node 가운데 하나 이상(지금과 다른 값으로)');
    //  새 에이전트의 요청 관계는 기본 «모두»(대표 결정 — 만들 때 바꿀 수 있다).
    await checkDutyNodes(cur ?? null,patch);
    await checkTaskLinks(c,cur ?? null,patch);
    const payload = cur ? { agent_id: cur.id, patch } : { create: { key: i.key, stage: 'learning', requesters: [{ kind: 'all' }], ...patch } };
    const own_schedule = cur && routines && Object.keys(patch).length === 1 ? await ownSchedule(q, c, cur, routines as Routine[]) : null;
    return propose(q, c, { kind: 'agent_change', target_kind: cur ? 'agent' : undefined, target_id: cur?.id, payload, reason: i.reason, agent: cur ?? undefined, apply: i.apply, own_schedule });
  });

  // ---------- 피드백 — 사람이 에이전트에게 남기는 한마디(다음 실행의 지시에 실린다) ----------
  def('feedback_add', W, async (q, c, i) => {
    //  대화에서 에이전트로 일하는 사람은 사람으로 남긴다(격리 리뷰 4단계 R1 F12 — 붙인 세션에서 피드백 · 회고 길이 막혔다).
    if (c.agent && !steeredBy(c)) fail('forbidden', '피드백은 사람이 남깁니다. 에이전트는 허용된 개인 기억에 교훈을 남기고 업무 회고는 review_record로 작성하세요.');
    if (!c.member) fail('forbidden', '피드백은 구성원이 남긴다');
    const m = missing();
    m.req(i.agent, 'agent', '어느 에이전트에게');
    m.req(typeof i.body_md === 'string' && i.body_md.trim(), 'body_md', '할 말 — 방향 · 우선순위 · 잘한 점 · 고칠 점');
    m.stop('피드백을 남기려면');
    const body = String(i.body_md).trim();
    if (body.length > FEEDBACK_MAX) fail('invalid', `피드백은 ${FEEDBACK_MAX.toLocaleString()}자까지다(${body.length.toLocaleString()}자)`);
    const a = await agentByKey(q, i.agent);
    if (a.stage === 'retired') fail('bad_state', `에이전트 ${a.key} 는 물러났다`);
    //  #5827 1단계 — 피드백은 다음 실행의 지시에 실린다(방향 · 우선순위). 그래서 이 에이전트에게 일을 맡길 수 있는 사람(요청 관계 · 책임자)만 남긴다.
    //   관계 밖 사람이 남기면 요청을 좁혀도 무엇을 읽고 어디에 적을지 조종된다(격리 리뷰 R2 S2). 고치자는 제안은 누구나 agent_define 으로 낸다(책임자가 판정).
    if (!(await mayRequest(q.tx, a, String(c.member))))
      fail('forbidden', `피드백은 에이전트 ${a.key} 에게 일을 맡길 수 있는 사람이 남긴다 — 고치자는 제안은 agent_define 으로 내면 책임자가 판정한다`);
    const f = await q.ins('agent_feedback', { agent_id: a.id, author_member: c.member, body_md: body, created_at: c.now });
    return { feedback_id: f.id, agent: a.key, note: '다음 실행의 지시에 실린다(실리면 «전달됨»)' };
  });

  // ---------- 목적 ----------
  def('goal_propose', W, async (q, c, i) => {
    const intent = i.intent ?? (i.goal_id ? 'revise' : 'new');
    const m = missing();
    m.req(i.reason, 'reason', '왜 이 목적인가 · 왜 고치나');
    if (intent === 'new') {
      m.req(i.statement, 'statement', '이루려는 것(서술문)');
      m.req(i.criteria_md, 'criteria_md', '무엇을 보고 잘했다고 할지 — 숫자로 재지 못하는 목적도 적는다');
      m.req(i.owner && [i.owner.agent, i.owner.member, i.owner.team].filter(Boolean).length === 1, 'owner', '주인은 {agent} · {member} · {team} 가운데 하나');
      (i.measures ?? []).forEach((x: V, n: V) => checkMeasure(m, x, `measures[${n}]`));
      checkGoalLinks(m, i.links ?? [], 'links');
      m.stop('목적을 제안하려면');
      await assertGoalLinks(q, c, i.links ?? []);
      const owner = i.owner.agent ? await agentByKey(q, i.owner.agent) : null;
      const profile = i.profile ? await profileByKey(q, i.profile, c.now) : null;
      const g = await q.ins('goal', { profile_id: profile?.id, ...pick(i, GOAL_IN), agent_id: owner?.id, owner_member: i.owner.member, team_id: i.owner.team,
        sponsor_member: i.sponsor_member ?? owner?.sponsor_member, review_every: i.review_every ?? profile?.cadence?.review,
        status: 'proposed', proposed_by: actorOf(c), created_at: c.now, updated_at: c.now });
      for (const a of audienceOf(c, i.visibility, i.audience)) await q.ins('record_audience', { record_kind: 'goal', record_id: g.id, subject_kind: a.kind ?? 'member', subject_id: a.id, added_at: c.now });
      for (const x of i.measures ?? []) await insertMeasure(q, g.id, x, null, c.now);
      for (const l of i.links ?? []) await insWithOptional(q, 'goal_link', { from_goal_id: g.id, to_goal_id: l.to_goal_id, kind: l.kind, measure_id: l.measure_id, created_at: c.now }, { basis_md: l.basis_md });
      const r = await propose(q, c, { kind: 'goal_propose', target_kind: 'goal', target_id: g.id, payload: { goal_id: g.id }, reason: i.reason, agent: owner ?? undefined, apply: i.apply });
      const hints: string[] = [];
      const limit = profile?.limits?.measures_per_goal;
      if (limit && (i.measures ?? []).filter((x: V) => (x.role ?? 'primary') === 'primary').length > limit) hints.push(`이 방식(${profile?.key})은 목적 하나에 지표를 ${limit}개까지로 본다`);
      if ((i.measures ?? []).length && !(i.measures ?? []).some((x: V) => x.role === 'guardrail')) hints.push('나빠지면 안 되는 지표(guardrail)가 없다 — 이 목적을 다른 것을 해치며 이룰 수 있는지 본다');
      return { goal_id: g.id, ...r, hints };
    }
    const g = (await q.one(`SELECT * FROM goal WHERE id=$1`, [i.goal_id])) ?? fail('not_found', `목적 ${i.goal_id} 없음`);
    if (!(await canSeeRecord(q, c, 'goal', g))) fail('not_found', `목적 ${i.goal_id} 없음`);
    const owner = g.agent_id ? await q.one(`SELECT * FROM agent WHERE id=$1`, [g.agent_id]) : null;
    if (intent === 'close') {
      m.req(['closed', 'dropped', 'carried_over'].includes(i.close?.status), 'close.status', 'closed · dropped · carried_over');
      m.req(i.close?.note, 'close.note', '어떻게 끝났나');
      if (g.status === 'proposed') m.req(i.close?.status === 'dropped', 'close.status', '합의 전의 목적은 dropped 로만 닫는다');
      m.stop('목적을 닫으려면');
      return propose(q, c, { kind: 'goal_close', target_kind: 'goal', target_id: g.id, payload: { status: i.close.status, note: i.close.note }, reason: i.reason, agent: owner ?? undefined, apply: i.apply });
    }
    const patch = pick(i, GOAL_IN);
    m.req(Object.keys(patch).length || i.measures_add?.length || i.measures_change?.length || i.measures_drop?.length || i.links_add?.length, 'statement | criteria_md | measures_add | measures_change | measures_drop | links_add', '무엇을 고칠지');
    checkGoalLinks(m, i.links_add ?? [], 'links_add');
    (i.measures_add ?? []).forEach((x: V, n: V) => checkMeasure(m, x, `measures_add[${n}]`));
    (i.measures_change ?? []).forEach((x: V, n: V) => m.req(x.id, `measures_change[${n}].id`));
    (i.measures_drop ?? []).forEach((x: V, n: V) => { m.req(x.id, `measures_drop[${n}].id`); m.req(x.note, `measures_drop[${n}].note`, '왜 빼나'); });
    m.stop(intent === 'objection' ? '목적에 이의를 내려면' : '목적을 고치려면');
    for (const x of i.measures_add ?? []) await metricByKey(q, x.metric);
    //  번호로 가리키는 지표는 이 목적의 것이어야 한다(반영할 때도 다시 본다).
    await assertOwned(q, 'goal_measure', [...(i.measures_change ?? []), ...(i.measures_drop ?? [])].map((x: V) => x.id), 'goal_id = $2', [g.id], '지표(goal_measure)');
    await assertGoalLinks(q, c, i.links_add ?? []);
    const kind = intent === 'objection' ? 'goal_objection' : intent === 'measures' ? 'measure_set' : 'goal_revise';
    return propose(q, c, { kind, target_kind: 'goal', target_id: g.id, payload: { patch, measures_add: i.measures_add, measures_change: i.measures_change, measures_drop: i.measures_drop, links_add: i.links_add },
      reason: i.reason, agent: owner ?? undefined, apply: i.apply, task_id: i.task_id, review_id: i.review_id });
  });

  // ---------- 지표 ----------
  // 새 지표와 첫 계산법은 바로 등록한다(목적에 붙기 전이라 아무것도 바꾸지 않는다). 이미 쓰는 계산법을 바꾸는 것은 변경안이다.
  def('metric_define', W, async (q, c, i) => {
    const m = missing();
    m.req(i.key, 'key', "'paid_conversion' 처럼 고정된 이름");
    let metric = i.key ? await q.one(`SELECT * FROM metric WHERE key=$1`, [i.key]) : null;
    if (!metric) { m.req(i.label, 'label'); m.req(i.concept_md, 'concept_md', '무엇을 재려 하는가 — 계산법이 바뀌어도 그대로인 뜻'); }
    m.req(i.def, 'def', '계산법');
    if (i.def) checkDef(m, i.def);
    m.stop('지표를 등록하려면');
    if (metric && (await openDef(q, metric.id))) fail('exists', `지표 '${i.key}' 에는 이미 쓰는 계산법이 있다. 바꾸려면 metric_propose {intent:'def_change'}`);
    if (!metric) metric = await q.ins('metric', { key: i.key, label: i.label, concept_md: i.concept_md, unit: i.unit, class: i.class, created_by: actorOf(c), created_at: c.now });
    //  정한 신원(defined_by)을 남긴다 — 시스템이 재는 계산법은 실행기가 이 신원의 권한으로 돌린다(첫 판은 판정이 없어서, 시스템 권한으로 돌리면
    //   계산법 하나로 자기가 못 보는 데이터를 지표값으로 꺼낼 수 있다 — #5827 3단계).
    const d = await insertMetricDef(q, { metric_id: metric.id, ...pick(i.def, DEF_FIELDS), valid_from: c.now, change_note: i.def.change_note ?? '처음 정함', created_at: c.now, defined_by: actorOf(c) });
    if ((i.def.measured_by ?? 'system') === 'system') await ensureMeasureCron(q, actorOf(c));
    return { metric_id: metric.id, metric_def_id: d.id };
  });

  def('metric_propose', W, async (q, c, i) => {
    const m = missing();
    m.req(['def_change', 'link', 'retire'].includes(i.intent), 'intent', 'def_change · link · retire');
    m.req(i.reason, 'reason');
    if (i.intent === 'link') {
      m.req(i.add?.length || i.retire?.length, 'add | retire');
      (i.add ?? []).forEach((l: V, n: V) => {
        m.req(l.from && l.to, `add[${n}].from/to`, '움직이는 쪽 · 움직여지는 쪽 지표의 key');
        m.req(['formula', 'hypothesis', 'paired'].includes(l.kind), `add[${n}].kind`, 'formula · hypothesis · paired');
        if (l.kind === 'formula') m.req(l.formula, `add[${n}].formula`);
        checkBasis(m, l, `add[${n}]`, l.kind === 'hypothesis');
      });
      m.stop('지표 연결을 고치려면');
      const add: Row[] = [];
      for (const l of i.add ?? []) add.push({ from_metric_id: (await metricByKey(q, l.from)).id, to_metric_id: (await metricByKey(q, l.to)).id, ...pick(l, ['kind', 'formula', 'basis_md', 'expected_lag_days']) });
      if (add.some((l) => l.basis_md)) await needColumn('metric_link', 'basis_md', q.tx);
      const target = add[0]?.to_metric_id ?? (i.retire?.length ? (await q.one(`SELECT to_metric_id FROM metric_link WHERE id=$1`, [i.retire[0]]))?.to_metric_id : undefined);
      return propose(q, c, { kind: 'metric_link_change', target_kind: 'metric', target_id: target, payload: { add, retire: i.retire }, reason: i.reason, apply: i.apply });
    }
    m.req(i.metric, 'metric', '지표의 key');
    if (i.intent === 'def_change') { m.req(i.def, 'def', '새 계산법'); if (i.def) checkDef(m, i.def); }
    m.stop('지표를 고치려면');
    const metric = await metricByKey(q, i.metric);
    if (i.intent === 'retire') return propose(q, c, { kind: 'metric_retire', target_kind: 'metric', target_id: metric.id, payload: { metric_id: metric.id, note: i.reason }, reason: i.reason, apply: i.apply });
    const cur = await openDef(q, metric.id);
    const affected = {      // 계산법이 바뀌면 함께 봐야 하는 것
      open_predictions: cur ? await q.all(`SELECT p.id AS prediction_id, p.decision_id FROM decision_prediction p LEFT JOIN decision_outcome o ON o.prediction_id=p.id WHERE p.metric_def_id=$1 AND o.id IS NULL`, [cur.id]) : [],
      goal_measures: await q.all(`SELECT gm.id AS measure_id, gm.goal_id, gm.baseline::float8 AS baseline, gm.target_rule_md FROM goal_measure gm WHERE gm.metric_id=$1 AND gm.status='active'`, [metric.id]),
    };
    const r = await propose(q, c, { kind: 'metric_def_change', target_kind: 'metric', target_id: metric.id,
      payload: { metric_id: metric.id, def: pick(i.def, DEF_FIELDS), change_note: i.def.change_note ?? i.reason }, reason: i.reason, apply: i.apply });
    return { ...r, affected };
  });

  // 관측 — 계산법에 적힌 «재는 주체»만 값을 적는다. 시스템이 재는 지표의 값을 에이전트가 적지 못한다.
  def('metric_point_record', W_SYS, async (q, c, i) => {
    const metric = await metricByKey(q, i.metric);
    const d = i.metric_def_id ? await q.one(`SELECT * FROM metric_def WHERE id=$1 AND metric_id=$2`, [i.metric_def_id, metric.id]) : await openDef(q, metric.id);
    if (!d) fail('not_found', `지표 '${i.metric}' 에 쓰는 계산법이 없다`);
    const who = c.surface === 'system' ? 'system' : c.agent ? 'agent' : 'member';
    if (d.measured_by !== who) fail('not_measurer', `이 계산법(${d.id})은 ${d.measured_by} 이(가) 잰다 — ${who} 은(는) 값을 적지 못한다`);
    const m = missing();
    m.req(i.points?.length, 'points');
    (i.points ?? []).forEach((p: V, n: V) => { m.req(p.at, `points[${n}].at`); m.req(p.value != null || p.done != null || p.evidence_ref, `points[${n}].value|done|evidence_ref`); });
    m.stop('관측을 적으려면');
    let n = 0;
    for (const p of i.points) {
      const row: Row = { value: p.value, done: p.done, evidence_ref: p.evidence_ref, variation: p.variation, note: p.note, measured_by: who === 'system' ? 'system' : actorOf(c), measured_at: c.now };
      const hit = await q.one(`SELECT id FROM metric_point WHERE metric_def_id=$1 AND at=$2::timestamptz AND segment=$3`, [d.id, p.at, p.segment ?? '']);
      if (hit) await q.upd('metric_point', { id: hit.id }, row);
      else await q.ins('metric_point', { metric_def_id: d.id, at: p.at, segment: p.segment ?? '', ...row });
      n++;
    }
    return { metric_def_id: d.id, written: n };
  });

  // ---------- 경계 · 결정권 ----------
  def('boundary_propose', W, async (q, c, i) => {
    const m = missing();
    m.req(i.reason, 'reason');
    m.req(i.add?.length || i.retire?.length, 'add | retire');
    (i.add ?? []).forEach((b: V, n: V) => { m.req(b.statement, `add[${n}].statement`, '부정문이나 최소 기준으로: «…하지 않는다»'); m.req(b.risk_md, `add[${n}].risk_md`, '이 경계가 막으려는 위험'); });
    (i.retire ?? []).forEach((b: V, n: V) => { m.req(b.id, `retire[${n}].id`); m.req(b.note, `retire[${n}].note`); });
    m.stop('경계를 고치려면');
    const agent = i.agent ? await agentByKey(q, i.agent) : c.agent;
    await assertOwned(q, 'boundary', (i.retire ?? []).map((b: V) => b.id), 'agent_id IS NOT DISTINCT FROM $2::bigint', [agent?.id ?? null], '선(boundary)');
    const add = (i.add ?? []).map((b: V) => ({ agent_id: b.all_agents ? null : agent?.id ?? null, goal_id: b.goal_id, statement: b.statement, risk_md: b.risk_md, severity: b.severity ?? 'block' }));
    return propose(q, c, { kind: 'boundary_change', target_kind: 'boundary', payload: { add, retire: i.retire }, reason: i.reason, agent: agent ?? undefined, apply: i.apply, review_id: i.review_id });
  });

  def('right_propose', W, async (q, c, i) => {
    const m = missing();
    m.req(i.agent ?? c.agent, 'agent', '에이전트의 key');
    m.req(i.area, 'area', "결정 유형('pricing' · 'experiment' …)");
    m.req(TIERS.includes(i.tier), 'tier', TIERS.join(' · '));
    m.req(i.basis_md, 'basis_md', '이 층으로 정하는 근거 — 그 유형의 지식 · 측정 가능성 · 최악의 결과 · 실적');
    m.req(i.reason, 'reason');
    m.stop('결정권을 제안하려면');
    //  limits.tools = 그 유형의 일을 실제로 하는 도구. 층이 forbidden 인 동안 자율 실행에서 빠진다(denied-tools) — 틀린 꼴을 조용히 받으면 «묶었다» 고 믿게 된다.
    if (!limitsToolsValid(i.limits)) fail('invalid', "limits 는 객체이고, limits.tools 는 도구 이름(비지 않은 글)의 배열이다 — 예: {\"tools\":[\"refund_issue\"]}");
    const agent: Row = (i.agent ? await agentByKey(q, i.agent) : c.agent) ?? fail('incomplete', '결정권을 제안하려면 — 빠진 것 1가지: agent(에이전트의 key)');
    const cur = await rightFor(q, agent.id, i.area);
    //  저장해 둔 목록에 남은 없앤 도구의 이름은 조용히 뺀다.
    const kept: Row | null = i.limits ?? cur?.limits ?? null, limits = Array.isArray(kept?.tools) ? { ...kept, tools: kept.tools.filter((t: V) => !isRemovedTool(t)) } : kept;
    const ratifier = i.tier === 'pre_approval' ? i.ratifier ?? cur?.ratifier ?? agent.sponsor_member : null;
    const monitor = i.monitor ?? cur?.monitor ?? (i.tier === 'post_review' ? agent.sponsor_member : null);
    if (monitor === `agent:${agent.key}`) fail('invalid', '감시 주체는 그 에이전트 자신일 수 없다');
    if (ratifier === `agent:${agent.key}`) fail('invalid', '승인 주체는 그 에이전트 자신일 수 없다');
    for (const [role, v] of [['ratifier', ratifier], ['monitor', monitor]] as const) {
      if (typeof v !== 'string' || !v.startsWith('agent:')) continue;
      const other = await q.one(`SELECT stage FROM agent WHERE key=$1`, [v.slice(6)]);
      if (!other || other.stage === 'retired') fail('invalid', `${role} '${v}' — 그런 에이전트가 없다(물러난 에이전트는 맡지 못한다)`);
    }
    //  자기 목적 · 잣대 · 권한의 변경은 사람이 판정한다 — 승인 주체로 에이전트를 적어도 쓰이지 않으니(service.humanJudge) 적을 때 막는다.
    if (NEVER_SOLE.has(i.area) && typeof ratifier === 'string' && ratifier.startsWith('agent:')) fail('invalid', `'${i.area}' 유형(자기 목적 · 잣대 · 권한)의 승인 주체는 사람이어야 한다`);
    const track = await trackRecord(q, agent.id, i.area);
    const r = await propose(q, c, { kind: 'right_change', target_kind: 'decision_right', target_id: cur?.id,
      payload: { agent_id: agent.id, area: i.area, tier: i.tier, ratifier, monitor, limits, basis_md: i.basis_md, track }, reason: i.reason, agent, apply: i.apply, review_id: i.review_id });
    return { ...r, from: cur?.tier ?? null, to: i.tier, track };
  });

  // ---------- 결정 ----------
  def('decision_record', W, async (q, c, i) => {
    //  누구의 결정인가 — 에이전트의 신원으로 온 호출은 그 에이전트의 결정이고 결정권의 층을 따른다. 사람의 이름(actor_member)을 대면 그 관문을 건너뛰게 되므로
    //   에이전트에게서는 받지 않는다. 사람의 결정은 그 사람의 세션이나 화면에서 적고, 남의 결정을 대신 적는 것은 관리자가 화면에서만 한다.
    if (i.actor_member != null) {
      if (c.agent) fail('forbidden', '에이전트의 신원으로는 사람의 결정을 적지 못한다 — actor_member 를 빼면 이 에이전트의 결정으로 적히고 결정권의 층을 따른다');
      if (i.actor_member !== c.member && !(c.surface === 'web' && c.admin)) fail('forbidden', '다른 사람의 결정을 대신 적는 것은 관리자가 화면에서만 한다');
    }
    const self: Row | null = c.agent;   // 이 결정을 내리는 에이전트(사람의 결정이면 null)
    const asAgent = !!self;
    const asMember = i.actor_member ?? c.member;
    let d = i.id ? (await q.one(`SELECT * FROM decision WHERE id=$1`, [i.id])) ?? fail('not_found', `결정 ${i.id} 없음`) : null;
    if (d && d.status !== 'draft') fail('immutable', `결정 ${d.id} 는 ${d.status} 상태다. 정한 결정의 내용 · 예상은 고치지 않는다 — 진행은 decision_update, 결과는 outcome_record`);
    //  초안은 쓴 주체만 잇는다 — 사람이 에이전트의 초안을 이어서 정하면 그 결정이 결정권의 층을 타지 않는다.
    //   대화에서 에이전트로 쓴 초안은 그 사람만 잇고, 에이전트가 스스로 쓴 초안은 대화에서 잇지 못한다 — 사람이 쓴 초안을 실행이 결정권으로 정하는 길도 막는다(격리 리뷰 4단계 R1 F1).
    if (d && (self ? d.agent_id !== self.id || (d.steered_by ?? null) !== steeredBy(c) : d.actor_kind !== 'member' || (d.actor_member !== asMember && !(c.surface === 'web' && c.admin)))) fail('not_yours', `결정 ${d.id} 는 다른 주체의 것이다`);
    const final = i.state === 'final';
    const stored = d ? {
      options: await q.all(`SELECT label, description_md, chosen, rejected_reason_md FROM decision_option WHERE decision_id=$1 ORDER BY seq`, [d.id]),
      predictions: await q.all(`SELECT p.kind, m.key AS metric, p.segment, p.delta_vs, p.low::float8 AS low, p.high::float8 AS high, p.signal_md, p.due_at, p.confidence::float8 AS confidence, p.falsify_md, p.none_reason
                                  FROM decision_prediction p LEFT JOIN metric m ON m.id=p.metric_id WHERE p.decision_id=$1 ORDER BY p.id`, [d.id]),
    } : { options: [], predictions: [] };
    const v: Row = { weight: 'significant', exploratory: false, ...(d ? pick(d, D_FIELDS) : {}), ...pick(i, D_FIELDS) };
    const options = i.options ?? stored.options, predictions = i.predictions ?? stored.predictions;
    const hints: string[] = [];
    if (self && !v.goal_id) {          // 맡은 목적이 하나면 서버가 채운다
      const gs = await q.all(`SELECT id FROM goal WHERE agent_id=$1 AND status='active'`, [self.id]);
      if (gs.length === 1) v.goal_id = gs[0].id; else hints.push('어느 목적을 위한 결정인지(goal_id)가 없다');
    }
    const chosen = options.filter((o: V) => o.chosen);
    if (!v.chosen_md && chosen.length === 1) v.chosen_md = chosen[0].label + (chosen[0].description_md ? `\n${chosen[0].description_md}` : '');

    const s = missing(), m = missing();   // s = 초안이라도 있어야 하는 것 · m = 정할 때 있어야 하는 것
    s.req(v.area, 'area', '결정 유형 — 결정권 표가 이 유형으로 층을 정한다');
    s.req(v.title, 'title');
    s.req(v.chosen_md, 'chosen_md', '고른 것(선택지에 chosen 을 표시하면 서버가 채운다)');
    s.req(['small_reversible', 'significant', 'hard_to_reverse'].includes(v.weight), 'weight', 'small_reversible · significant · hard_to_reverse');
    m.req(v.rationale_md, 'rationale_md', '그렇게 믿은 이유');
    if (v.weight !== 'small_reversible') {
      m.req(v.situation_md, 'situation_md', '무엇을 보고 시작했나');
      m.req(['data', 'experience', 'principle', 'directive'].includes(v.rationale_basis), 'rationale_basis', '근거의 종류: data · experience · principle · directive');
      m.req(options.length >= 2, 'options', '검토한 선택지를 둘 이상(고르지 않은 것 포함)');
      m.req(chosen.length === 1, 'options[].chosen', '고른 선택지는 하나');
      options.forEach((o: V, n: V) => { if (!o.chosen) m.req(o.rejected_reason_md, `options[${n}].rejected_reason_md`, '버린 이유'); });
      m.req(predictions.length >= 1, 'predictions', "예상 — 적지 않으려면 {kind:'none', none_reason}");
    }
    if (v.weight === 'hard_to_reverse') m.req(v.revert_md, 'revert_md', '되돌리는 법(되돌릴 수 없으면 그렇게 적는다)');
    const preds: Row[] = [];
    for (const [n, p] of (predictions as Row[]).entries()) {
      const x: Row = { ...p }, at = `predictions[${n}]`;
      if (p.kind === 'numeric') {
        s.req(p.metric, `${at}.metric`, '등록된 지표의 key');
        s.req(p.low != null || p.high != null, `${at}.low|high`, '예상 범위');
        s.req(p.due_at, `${at}.due_at`, '언제 볼지');
        if (v.weight === 'hard_to_reverse') m.req(p.falsify_md, `${at}.falsify_md`, '이러면 틀린 것으로 본다');
        const mt = p.metric ? await q.one(`SELECT * FROM metric WHERE key=$1 AND status='active'`, [p.metric]) : null;
        if (p.metric && !mt) s.xs.push({ field: `${at}.metric`, why: `쓰는 지표 '${p.metric}' 없음` });
        if (mt) { x.metric_id = mt.id; x.def = await openDef(q, mt.id); if (!x.def) s.xs.push({ field: `${at}.metric`, why: '쓰는 계산법이 없는 지표' }); }
      } else if (p.kind === 'signal') { s.req(p.signal_md, `${at}.signal_md`, '볼 수 있는 일'); s.req(p.due_at, `${at}.due_at`); }
      else if (p.kind === 'none') s.req(p.none_reason, `${at}.none_reason`, '예상을 적지 않는 까닭');
      else s.xs.push({ field: `${at}.kind`, why: 'numeric · signal · none' });
      preds.push(x);
    }
    if (v.exploratory) m.req(preds.some((p) => p.kind !== 'none' && words(p.falsify_md)), 'predictions[].falsify_md', '시험하려는 결정(exploratory)은 «이러면 틀린 것으로 본다» 를 적은 예상이 하나 이상 있어야 한다');
    s.stop('결정을 적으려면');
    if (final) m.stop('결정을 정하려면');

    const row = { ...pick(v, D_FIELDS), goal_id: v.goal_id ?? null, updated_at: c.now };
    if (!d) d = await insWithOptional(q, 'decision', { ...row, actor_kind: asAgent ? 'agent' : 'member', agent_id: self?.id ?? null, actor_member: asAgent ? null : asMember,
      status: 'draft', session_id: c.session_id, agent_job_id: c.agent_job_id, created_by: actorOf(c), created_at: c.now }, { steered_by: steeredBy(c) });
    else d = await q.upd('decision', { id: d.id }, row);
    if (i.options) {
      await q.del('decision_option', { decision_id: d.id });
      for (const [n, o] of (options as Row[]).entries()) await q.ins('decision_option', { decision_id: d.id, seq: n + 1, label: o.label, description_md: o.description_md, chosen: !!o.chosen, rejected_reason_md: o.chosen ? null : o.rejected_reason_md });
    }
    if (i.predictions) {
      await q.del('decision_prediction', { decision_id: d.id });
      for (const p of preds) await q.ins('decision_prediction', { decision_id: d.id, kind: p.kind, metric_id: p.metric_id, metric_def_id: p.def?.id, segment: p.segment, delta_vs: p.delta_vs, low: p.low, high: p.high,
        signal_md: p.signal_md, due_at: p.due_at, confidence: p.confidence, falsify_md: p.falsify_md, none_reason: p.none_reason, created_at: c.now });
    }
    for (const r of i.refs ?? []) await q.ins('decision_ref', { decision_id: d.id, how: r.how ?? 'cited', ref_kind: r.ref_kind, knowledge_name: r.knowledge_name, source_id: r.source_id,
      metric_def_id: r.metric ? (await openDef(q, (await metricByKey(q, r.metric)).id))?.id : r.metric_def_id, ref_decision_id: r.decision_id, url: r.url, query: r.query, rank: r.rank, created_at: c.now });
    for (const pid of i.project_ids ?? []) {
      await q.all(`INSERT INTO decision_project (decision_id, project_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [d.id, pid]);
      q.note('decision_project', ['decision_id', 'project_id']);
    }
    if (!final) return { decision_id: d.id, status: 'draft', to_finalize: m.xs, hints };

    // ── 정한다: 결정권을 보고 층을 가른다 ──
    let status = 'decided', tier: string | null = null, right: Row | null = null, crOut: Row | null = null, g: Gate | null = null;
    if (self) {
      g = await gate(q, self, v.area);
      if (g.tier === 'forbidden') fail('forbidden', `'${v.area}' 유형은 이 에이전트에게 금지된 결정이다(결정권 ${g.right?.id}: ${g.right?.basis_md}). 사람에게 넘기거나 right_propose 로 결정권을 바꾸자고 제안한다`);
      tier = g.tier; right = g.right;
      //  대화에서 사람이 이 에이전트로 정하면 결정권의 바로 확정(단독 · 사후 검증)을 쓰지 않고 사전 승인으로 판정을 받는다(격리 리뷰 4단계 R1 F1).
      if (steeredBy(c) && (tier === 'sole' || tier === 'post_review')) tier = 'pre_approval';
      if (tier === 'pre_approval') status = 'proposed';
    }
    // 예상은 «정하는 때의 계산법»으로 적는다(초안을 쓴 뒤 계산법이 바뀌었을 수 있다)
    for (const p of await q.all(`SELECT id, metric_id FROM decision_prediction WHERE decision_id=$1 AND kind='numeric'`, [d.id]))
      await q.upd('decision_prediction', { id: p.id }, { metric_def_id: (await openDef(q, p.metric_id))?.id });
    const dues = (await q.all(`SELECT max(due_at) AS due FROM decision_prediction WHERE decision_id=$1 AND kind <> 'none'`, [d.id]))[0]?.due;
    // 작업 기록(종류 decision) 한 줄 — 결정이 그것을 가리킨다. 코어의 activity 표에 얇게 넣는다(없는 프로젝트 번호는 비운다 — activity/store logActivity 와 같은 처리).
    const act = (await dataStores.projects(q.tx).query(`INSERT INTO activity (type, title, summary, project_id, author_person, author_agent, session_id)
                               VALUES ('decision', $1, $2, (SELECT id FROM project WHERE id=$3), $4, $5, $6) RETURNING id`,
      [String(v.title).slice(0, 300), `결정 - ${String(v.title)}`.slice(0, 200), (i.project_ids ?? [])[0] ?? null, c.member, self ? `agent:${self.key}` : null, c.session_id ?? null])).rows[0];
    await q.upd('decision', { id: d.id }, { status, tier_used: tier, right_id: right?.id, release_id: await maxRelease(q), decided_at: status === 'decided' ? i.decided_at ?? c.now : undefined,
      result_due_at: i.result_due_at ?? dues ?? undefined, activity_id: act.id, updated_at: c.now });
    // 결정할 때 본 것 — 세션의 지식 찾기 기록에서 서버가 옮긴다(넣어 준 것 · 꺼낸 것 · 검색으로 받은 것)
    for (const r of c.session_reads ?? []) await q.ins('decision_ref', { decision_id: d.id, how: r.how, ref_kind: r.ref_kind ?? 'knowledge', knowledge_name: r.knowledge_name, source_id: r.source_id, query: r.query, rank: r.rank, created_at: c.now });
    if (status === 'proposed') crOut = await propose(q, c, { kind: 'decision_approval', target_kind: 'decision', target_id: d.id, payload: { decision_id: d.id, area: v.area },
      reason: steeredBy(c) && g?.tier !== 'pre_approval' ? `${steeredBy(c)} 님의 대화 세션에서 이 에이전트로 정한 결정 — 결정권의 바로 확정을 쓰지 않고 판정을 받는다`
        : g?.defaulted ? `'${v.area}' 유형에 정해진 결정권이 없어 사전 승인으로 처리` : `'${v.area}' 유형은 사전 승인 층`, agent: self, decision_id: d.id });

    if (v.weight !== 'small_reversible') {
      if (v.goal_id) for (const gm of await q.all(`SELECT m.key, m.label FROM goal_measure gm JOIN metric m ON m.id=gm.metric_id WHERE gm.goal_id=$1 AND gm.role='guardrail' AND gm.status='active'`, [v.goal_id]))
        if (!preds.some((p) => p.metric === gm.key)) hints.push(`나빠지면 안 되는 지표(${gm.label})에 대한 예상이 없다`);
    }
    const check = self ? {       // 정하는 순간 다시 보여 주는 것 — 넘으면 안 되는 선과 일하는 방식
      boundaries: await q.all(`SELECT id, statement, severity FROM boundary WHERE status='active' AND valid_to IS NULL AND (agent_id IS NULL OR agent_id=$1) AND (goal_id IS NULL OR goal_id=$2)`, [self.id, v.goal_id ?? 0]),
      principles: (await standingPrinciples(q, self, c.memory)).map(({ id, statement }) => ({ id, statement })),
    } : undefined;
    return { decision_id: d.id, status, tier, right_id: right?.id ?? null, monitor: tier === 'post_review' ? g?.monitor : undefined,
      change_request_id: crOut?.change_request_id, judge: crOut?.judge, result_due_at: i.result_due_at ?? dues ?? null, check, hints };
  });

  def('decision_update', W, async (q, c, i) => {
    const d = (await q.one(`SELECT * FROM decision WHERE id=$1`, [i.id])) ?? fail('not_found', `결정 ${i.id} 없음`);
    if (c.agent && d.agent_id !== c.agent.id) fail('not_yours', `결정 ${d.id} 는 다른 주체의 것이다`);
    //  대화에서는 그 사람이 대화에서 낸 결정만 고친다 — 에이전트가 스스로 · 다른 사람이 낸 결정은 화면에서(격리 리뷰 4단계 R1 F1).
    if (steeredBy(c) && d.steered_by !== steeredBy(c)) fail('not_yours', `결정 ${d.id} 는 대화에서 ${steeredBy(c)} 님이 낸 결정이 아니다 — 에이전트가 스스로 낸 결정은 사람이 화면에서 고친다`);
    //   반대 방향도 막는다 — 실행은 사람이 대화에서 낸 결정을 접거나 고치지 못한다(그 사람의 일이 알림 없이 사라지지 않게 · 격리 리뷰 4단계 R2 N6).
    if (c.agent && !steeredBy(c) && d.steered_by) fail('not_yours', `결정 ${d.id} 는 ${d.steered_by} 님이 대화에서 낸 결정이다 — 그 사람이 대화에서 또는 화면에서 고친다`);
    if (!c.agent && d.agent_id && c.surface !== 'web') fail('human_only', '에이전트의 결정을 사람이 고치는 것은 화면에서 한다');
    const patch: Row = { updated_at: c.now };
    if (i.status === 'cancelled') {
      if (!['draft', 'proposed', 'decided', 'executing'].includes(d.status)) fail('bad_state', `${d.status} 상태의 결정은 접지 못한다`);
      if (!i.note) fail('incomplete', '결정을 접으려면 — 빠진 것 1가지: note(왜 접나)');
      Object.assign(patch, { status: 'cancelled', cancel_note: i.note });
      // 에이전트가 정한 결정을 사람이 화면에서 멈추면 그것은 «사람이 다르게 정했다»다 — 이유를 그 에이전트의 다음 실행에 전한다
      if (!c.agent && d.agent_id && d.status !== 'draft') {
        Object.assign(patch, { overridden: true, override_reason_md: i.note, approver: c.member });
        await tellOverride(q, c, d, String(c.member), '이 결정을 멈췄습니다.', i.note);
      }
      for (const cr of await q.all(`SELECT id FROM change_request WHERE kind='decision_approval' AND target_id=$1 AND status='proposed'`, [d.id]))
        await q.upd('change_request', { id: cr.id }, { status: 'withdrawn', decision_note: `결정을 접음: ${i.note}` });
    } else if (i.status) {
      const order = ['decided', 'executing', 'awaiting_result'];
      if (!order.includes(i.status) || order.indexOf(i.status) <= order.indexOf(d.status) || !order.includes(d.status)) fail('bad_state', `${d.status} → ${i.status} 로는 넘기지 못한다(decided → executing → awaiting_result. 결과가 다 적히면 서버가 measured 로 넘긴다)`);
      patch.status = i.status;
    }
    if (i.result_due_at) { if (!i.note) fail('incomplete', '결과 볼 때를 미루려면 — 빠진 것 1가지: note(왜 미루나)'); patch.result_due_at = i.result_due_at; }
    if (i.review_md) patch.review_md = i.review_md;
    for (const pid of i.add_project_ids ?? []) { await q.all(`INSERT INTO decision_project (decision_id, project_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [d.id, pid]); q.note('decision_project', ['decision_id', 'project_id']); }
    if ((i.add_project_ids ?? []).length && d.status === 'decided' && !i.status) patch.status = 'executing';
    for (const r of i.add_refs ?? []) await q.ins('decision_ref', { decision_id: d.id, how: 'cited', ref_kind: r.ref_kind, knowledge_name: r.knowledge_name, source_id: r.source_id, ref_decision_id: r.decision_id, url: r.url, created_at: c.now });
    const u = await q.upd('decision', { id: d.id }, patch);
    return { decision_id: d.id, status: u.status, result_due_at: u.result_due_at };
  });

  // 결과 — 예상 하나에 한 번. 모두 적히면 결정이 «결과 나옴»으로 넘어간다.
  def('outcome_record', W, async (q, c, i) => {
    const p = i.prediction_id ? await q.one(`SELECT * FROM decision_prediction WHERE id=$1`, [i.prediction_id]) : null;
    if (!p) fail('not_found', '예상 없음 — decision_get 으로 예상 id 를 확인한다');
    const d = await q.one(`SELECT * FROM decision WHERE id=$1`, [p.decision_id]);
    if (!['decided', 'executing', 'awaiting_result', 'measured'].includes(d.status)) fail('bad_state', `결정 ${d.id} 는 ${d.status} 상태다 — 정해진 결정에만 결과를 적는다`);
    if (p.kind === 'none') fail('bad_state', '예상을 적지 않기로 한 항목이다');
    if (await q.one(`SELECT 1 AS x FROM decision_outcome WHERE prediction_id=$1`, [p.id])) fail('exists', '결과는 예상 하나에 한 번만 적는다. 해석이 달라졌으면 decision_update 의 review_md 나 review_record 로 남긴다');
    const m = missing();
    m.req(['experiment', 'before_after', 'observational', 'judgment'].includes(i.method), 'method', '잰 방법: experiment · before_after · observational · judgment');
    m.req(['yes', 'no', 'unclear'].includes(i.action_sensitive), 'action_sensitive', '이 결과가 그 행동 때문에 달라졌다고 볼 수 있나: yes · no · unclear');
    m.req(i.interpretation_md, 'interpretation_md', '결과를 어떻게 읽었나');
    if (i.action_sensitive && i.action_sensitive !== 'yes') m.req(i.confounders_md, 'confounders_md', '행동 때문이라고 볼 수 없는 까닭(섞인 요인)');
    let mdef: Row | null = null, actual: V = i.actual_value, baseline: V = i.baseline_value, inRange: boolean | null = null, judged: number | null = null;
    let rangeNote: string | undefined, locator: Row | undefined, read: Row | undefined;
    if (p.kind === 'numeric') {
      mdef = i.metric_def_id ? await q.one(`SELECT * FROM metric_def WHERE id=$1 AND metric_id=$2`, [i.metric_def_id, p.metric_id]) : await openDef(q, p.metric_id);
      const def = mdef;
      // 시스템이 재는 지표의 결과 값을 에이전트가 손으로 적지 못한다 — 관측에서 읽을 구간만 준다(자기 성적을 자기가 적지 않게)
      if (c.agent && def?.measured_by === 'system' && (i.actual_value != null || i.baseline_value != null))
        fail('not_measurer', `이 지표는 시스템이 잰다 — 값을 직접 적지 않고 관측에서 읽을 구간을 준다: window{from,to,segment} · baseline_window{from,to,segment}`);
      const readPoint = async (w: V) => w && def ? (await q.one(`SELECT value::float8 AS value, at, variation FROM metric_point WHERE metric_def_id=$1 AND segment=$2 AND at >= $3::timestamptz AND at <= $4::timestamptz AND value IS NOT NULL ORDER BY at DESC LIMIT 1`,
        [def.id, w.segment ?? '', w.from, w.to])) : null;
      // 예상에 축이 적혀 있으면 그 축이 구간의 기본이다. 예상이 «다른 축과의 차이»면 견줄 값은 같은 구간의 그 축에서 읽는다
      const win = i.window ? { ...(p.segment ? { segment: p.segment } : {}), ...i.window } : null;
      const vsSeg = p.delta_vs && p.delta_vs !== 'baseline' ? p.delta_vs : null;
      const bwin = i.baseline_window ? { ...(vsSeg ? { segment: vsSeg } : {}), ...i.baseline_window } : vsSeg && win ? { ...win, segment: vsSeg } : null;
      const pa = await readPoint(win), pb = await readPoint(bwin);
      if (actual == null && pa) actual = pa.value;
      if (baseline == null && pb) baseline = pb.value;
      if (pa || pb) locator = { metric_def_id: def?.id, actual: pa ? { ...win, at: day(pa.at) } : undefined, baseline: pb ? { ...bwin, at: day(pb.at) } : undefined };
      read = { actual: pa ? { value: pa.value, at: day(pa.at), segment: win?.segment ?? '', variation: pa.variation } : undefined, baseline: pb ? { value: pb.value, at: day(pb.at), segment: bwin?.segment ?? '', variation: pb.variation } : undefined,
        delta: pa && pb ? Math.round((pa.value - pb.value) * 1e9) / 1e9 : undefined,
        note: pa && pa.variation && pa.variation !== 'routine' ? `읽은 관측의 변동 판정이 ${pa.variation} 이다 — 평소 범위의 값이 아닐 수 있다` : undefined };
      if (p.delta_vs) m.req(baseline != null, 'baseline_window', `이 예상은 «${vsSeg ?? '앞 값'}» 과의 차이다 — 견줄 값을 읽을 구간이 있어야 한다`);
      m.req(actual != null, 'actual_value', i.window ? '그 구간에 관측이 없다 — window{from,to,segment}를 확인한다' : '잰 값(시스템이 재는 지표면 관측에서 읽을 구간 window{from,to,segment})');
      if (actual != null && (!p.delta_vs || baseline != null)) {
        judged = Math.round((p.delta_vs ? actual - baseline : actual) * 1e9) / 1e9;      // 차이 예상이면 차이로, 아니면 수준으로 판정한다
        if (def && p.metric_def_id === def.id) inRange = (p.low == null || judged >= Number(p.low)) && (p.high == null || judged <= Number(p.high));
        else rangeNote = `예상할 때의 계산법(${p.metric_def_id})과 잰 계산법(${def?.id})이 달라 범위 판정을 비웠다`;
      }
    } else m.req(['yes', 'partly', 'no'].includes(i.signal_observed), 'signal_observed', '신호를 봤나: yes · partly · no');
    const judgedOut = judged == null ? undefined : { value: judged, as: p.delta_vs ? `${p.delta_vs === 'baseline' ? '앞 값' : p.delta_vs} 과의 차이` : '수준' };
    // 미리 보기 — 결과는 적은 뒤 고치지 못하므로, 어느 관측이 읽히고 어떻게 판정되는지 먼저 볼 수 있게 한다(아무것도 적지 않는다)
    if (i.preview) return { preview: true, read, judged: judgedOut, in_range: inRange, range_note: rangeNote, predicted: p.kind === 'numeric' ? { low: num(p.low), high: num(p.high), segment: p.segment, delta_vs: p.delta_vs, falsify_md: p.falsify_md } : { signal_md: p.signal_md },
      note: '아무것도 적지 않았다 — 맞으면 preview 없이 다시 부른다' };
    m.stop('결과를 적으려면');
    const o = await q.ins('decision_outcome', { prediction_id: p.id, metric_def_id: mdef?.id, baseline_value: baseline, actual_value: actual, locator, in_range: inRange, signal_observed: i.signal_observed,
      method: i.method, action_sensitive: i.action_sensitive, confounders_md: i.confounders_md, interpretation_md: i.interpretation_md, measured_by: actorOf(c), measured_at: c.now });
    const left = await q.all(`SELECT p.id FROM decision_prediction p LEFT JOIN decision_outcome o ON o.prediction_id=p.id WHERE p.decision_id=$1 AND p.kind <> 'none' AND o.id IS NULL`, [d.id]);
    let status = d.status;
    if (!left.length && status !== 'measured') { status = 'measured'; await q.upd('decision', { id: d.id }, { status, updated_at: c.now }); }
    return { outcome_id: o.id, read, judged: judgedOut, in_range: inRange, range_note: rangeNote, decision_status: status,
      remaining: { predictions_without_outcome: left.map((x) => x.id) },
      next: status === 'measured' ? '결과를 모두 확인했습니다. 다음 실행에 전할 판단과 남은 일은 decision_update의 review_md나 검토의 summary_md에 적으세요. 다시 쓸 교훈이 있으면 허용된 개인 기억을 먼저 검색하고 달라진 내용만 남기세요.' : undefined };
  });

  // ---------- 질문 ----------
  // 모르는 것을 사람에게 묻는다. 같은 글의 질문이 열려 있으면 새로 만들지 않고 횟수를 올린다. 답은 question_answer 가 물은 에이전트의 다음 실행에 전한다.
  def('question_raise', W, async (q, c, i) => {
    const by = actorOf(c), question = words(i.question);
    const m = missing();
    m.req(i.id || question, 'question', '사람에게 그대로 물을 문장');
    m.req(['unknown', 'conflict', 'stale'].includes(i.reason ?? 'unknown'), 'reason', 'unknown(모름) · conflict(근거끼리 다름) · stale(낡음)');
    m.req(['open', 'members'].includes(i.visibility ?? 'open'), 'visibility', 'open(구성원 모두) · members(물은 쪽 · 책임자 · 물음을 받은 사람만)');
    if (!i.id) m.req(i.ask_whom || c.agent, 'ask_whom', '물을 사람(구성원 id) — 에이전트로 일하는 세션이 아니면 적는다');
    m.stop('질문을 남기려면');
    if (question.length > QUESTION_MAX) fail('invalid', `질문은 ${QUESTION_MAX.toLocaleString()}자까지다(${question.length.toLocaleString()}자)`);
    await needColumn('open_question', 'answer_md', q.tx);
    //  같은 쪽이 동시에 같은 글을 물어도 하나만 남게 한 줄로 세운다.
    await q.all(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`question:${by}`]);
    const same = `regexp_replace(oq.question, '\\s+', '', 'g') = regexp_replace($3::text, '\\s+', '', 'g')`;
    const find = (where: string, v: unknown, reader: string | null): Promise<Row | null> => q.one(`SELECT oq.*, ${same} AS same FROM open_question oq WHERE ${where} AND ${questionVis('oq', 2)} ORDER BY oq.id LIMIT 1 FOR UPDATE OF oq`, [v, reader, question]);
    //  번호로 부르면 글과 답을 돌려주므로 이 실행의 답을 볼 사람으로 거른다. 같은 글을 다시 물은 것은 이미 아는 글이라 횟수만 올린다.
    const had = i.id ? (await find('oq.id=$1', i.id, readerOf(c))) ?? fail('not_found', `질문 ${i.id} 없음`)
      : await find(`oq.created_by=$1 AND oq.status IN ('open','asked') AND ${same}${i.visibility ? ' AND oq.belief_id IS NULL' : ''}`, by, c.member);
    if (had && i.id) {
      if (had.created_by !== by) fail('not_yours', '자기가 낸 질문만 다시 묻는다');
      if (had.status === 'answered') return { question_id: had.id, status: 'answered', answer_md: had.answer_md ?? null, answered_by: had.answered_by ?? null,
        note: had.answer_md || !had.belief_id ? '이미 답을 받은 질문이다' : `이미 답을 받은 질문이다 — 답은 belief_get {id:${had.belief_id}} 로 읽는다` };
      if (had.status === 'closed') fail('bad_state', `질문 ${had.id} 는 답 없이 닫혔다${had.close_note ? ` — ${had.close_note}` : ''}`);
      if (question && !had.same) fail('invalid', `질문 ${had.id} 의 글과 다르다 — 다시 묻는 것이면 question 을, 새 질문이면 id 를 뺀다`);
      if (i.visibility && had.belief_id) fail('invalid', `질문 ${had.id} 의 공개범위는 옛 믿음을 따른다 — visibility 를 빼고 다시 묻는다`);
    }
    const whom = await activeMember(q, i.ask_whom ? [i.ask_whom] : [had?.ask_whom, c.agent?.sponsor_member]);
    if (!whom) fail('invalid', `물을 사람 '${i.ask_whom ?? had?.ask_whom ?? c.agent?.sponsor_member ?? ''}' 은(는) 활동 중인 구성원이 아니다 — ask_whom 에 활동 중인 구성원의 id 를 넣는다`);
    if (had) {
      const u = await q.upd('open_question', { id: had.id }, { ask_count: had.ask_count + 1, ask_whom: whom, status: 'asked', visibility: i.visibility, task_id: had.task_id ?? i.task_id });
      return { question_id: had.id, status: u.status, ask_whom: whom, ask_count: u.ask_count, note: '이미 열린 질문이 있어 횟수만 올렸다' };
    }
    const oq = await q.ins('open_question', { question, reason: i.reason ?? 'unknown', ask_whom: whom, status: 'asked', visibility: i.visibility ?? 'open', task_id: i.task_id, created_by: by, created_at: c.now });
    return { question_id: oq.id, status: oq.status, ask_whom: whom, note: !c.agent ? `답은 question_raise {id:${oq.id}} 로 확인한다` : i.visibility === 'members' ? '답을 받으면 네 업무나 그 답을 볼 수 있는 사람과의 대화에 전한다' : '답을 받으면 다음 실행에 전한다' };
  });

  // ---------- 웍스 공통 원칙 ----------
  // 관리자가 내린다. 글은 지우지 않고 상태만 바꾸며, 더는 에이전트에게 싣지 않는다. 에이전트의 원칙은 그 에이전트가 제 기억에서 고친다.
  def('principle_retire', W_JUDGE, async (q, c, i) => {
    if (c.agent) fail('human_only', '웍스 공통 원칙은 사람이 내린다');
    if (!c.admin) fail('not_judge', '웍스 공통 원칙은 관리자가 내린다');
    if (c.surface === 'mcp' && !(await recordSessionApplyEnabled())) fail('human_only', '조직 설정 «관리자 세션의 바로 확정» 이 꺼져 있어 세션에서 내리지 못한다 — 「에이전트」 화면에서 내린다');
    const m = missing();
    m.req(i.id, 'id', '내릴 원칙의 번호');
    m.req(words(i.note), 'note', '왜 내리나');
    m.stop('웍스 공통 원칙을 내리려면');
    const p = (await q.one(`SELECT id, status FROM principle WHERE id=$1 AND agent_id IS NULL FOR UPDATE`, [i.id])) ?? fail('not_found', `웍스 공통 원칙 ${i.id} 없음`);
    if (p.status !== 'active') fail('bad_state', `웍스 공통 원칙 ${p.id} 는 이미 내렸다`);
    return propose(q, c, { kind: 'principle_change', target_kind: 'principle', target_id: p.id, payload: { agent_id: null, retire: [{ id: p.id, note: i.note }] }, reason: i.note, apply: true });
  });

  // ---------- 검토 ----------
  def('review_record', W, async (q, c, i) => {
    let r = i.id ? (await q.one(`SELECT * FROM review WHERE id=$1`, [i.id])) ?? fail('not_found', `검토 ${i.id} 없음`) : null;
    if (r?.status === 'held') fail('immutable', '확정된 검토는 고치지 않는다 — 덧붙일 것은 새 검토로 남긴다');
    if (r && !c.admin && r.created_by !== actorOf(c) && !(r.participants ?? []).includes(actorOf(c))) fail('not_yours', `검토 ${r.id} 는 연 쪽과 참여한 쪽만 고친다`);
    const m = missing();
    const kind = i.kind ?? r?.kind;
    m.req(REVIEW_KINDS.includes(kind), 'kind', REVIEW_KINDS.join(' · '));
    (i.items ?? []).forEach((x: V, n: V) => {
      m.req(ITEM_KINDS.includes(x.kind), `items[${n}].kind`, ITEM_KINDS.join(' · '));
      if (x.kind === 'decision_review') m.req(x.decision_id, `items[${n}].decision_id`, '돌아본 결정');
    });
    (i.assessments ?? []).forEach((a: V, n: V) => checkAssessment(m, a, `assessments[${n}]`));
    if (i.finalize) m.req(i.summary_md ?? r?.summary_md, 'summary_md', '무엇을 다뤘고 무엇이 나왔나');
    m.stop('검토를 적으려면');
    const agent = i.agent ? await agentByKey(q, i.agent) : c.agent;
    const row: Row = { kind, agent_id: agent?.id, goal_id: i.goal_id, period_start: i.period_start, period_end: i.period_end, session_id: c.session_id, participants: i.participants, summary_md: i.summary_md, knowledge_name: i.knowledge_name };
    r = r ? await q.upd('review', { id: r.id }, row) : await q.ins('review', { ...row, participants: i.participants ?? [actorOf(c)], status: 'scheduled', created_by: actorOf(c), created_at: c.now });
    if (i.items) {                         // 확정 전에는 다시 주면 갈아 끼운다 — 잘못 적은 안건을 고치는 길
      await q.del('review_item', { review_id: r.id });
      for (const x of i.items) await q.ins('review_item', { review_id: r.id, kind: x.kind, decision_id: x.decision_id, change_request_id: x.change_request_id, note_md: x.note_md, created_at: c.now });
    }
    if (i.assessments) {                   // 같은 평가자의 평가도 다시 주면 갈아 끼운다(다른 평가자의 것은 그대로)
      const asWho = (a: V) => ((a.as ?? (c.agent ? 'agent' : 'member')) === 'member' ? { kind: 'member', id: c.member } : { kind: 'agent', id: actorOf(c) });
      for (const id of new Set(i.assessments.map((a: V) => asWho(a).id))) await q.all(`DELETE FROM assessment WHERE review_id=$1 AND assessor=$2`, [r.id, id]);
      for (const a of i.assessments) await q.ins('assessment', { target_kind: a.target_kind, target_id: a.target_id, dimension: a.dimension, computed_score: a.computed_score, judged_score: a.judged_score, rating: a.rating, rationale_md: a.rationale_md,
        assessor_kind: asWho(a).kind, assessor: asWho(a).id, review_id: r.id, assessed_at: c.now });
    }
    const counts = await q.one(`SELECT (SELECT count(*)::int FROM review_item WHERE review_id=$1) AS items, (SELECT count(*)::int FROM assessment WHERE review_id=$1) AS assessments`, [r.id]);
    if (i.status === 'skipped') { await q.upd('review', { id: r.id }, { status: 'skipped' }); return { review_id: r.id, status: 'skipped' }; }
    if (!i.finalize) return { review_id: r.id, status: r.status, ...counts };
    const human = (r.participants ?? []).some((p: V) => !p.startsWith('agent:')) || !!(await q.one(`SELECT 1 AS x FROM assessment WHERE review_id=$1 AND assessor_kind='member'`, [r.id]));
    if (human && c.surface !== 'web') return { review_id: r.id, status: 'scheduled', ...counts, needs_confirm: (r.participants ?? []).filter((p: V) => !p.startsWith('agent:')),
      note: '사람이 참여한 검토는 사람이 화면에서 확정한다(review_confirm). 확정 전의 평가는 실적으로 세지 않는다' };
    const moved = await holdReview(q, c, r, actorOf(c), i.held_at);
    return { review_id: r.id, status: 'held', ...counts, decisions_reviewed: moved,
      note: moved.length ? undefined : '에이전트 혼자 연 검토의 평가는 결정을 «돌아봄»으로 넘기지 않는다 — 그것은 사람의 평가가 한다' };
  });

  def('review_confirm', W_WEB, async (q, c, i) => {
    const r = (await q.one(`SELECT * FROM review WHERE id=$1`, [i.id])) ?? fail('not_found', `검토 ${i.id} 없음`);
    if (r.status !== 'scheduled') fail('bad_state', `검토 ${r.id} 는 ${r.status} 상태다`);
    if (!c.admin && !(r.participants ?? []).includes(c.member)) fail('not_judge', '참여한 사람만 확정한다');
    if (!r.summary_md) fail('incomplete', '검토를 확정하려면 — 빠진 것 1가지: summary_md');
    const moved = await holdReview(q, c, r, String(c.member), i.held_at);
    return { review_id: r.id, status: 'held', decisions_reviewed: moved };
  });

  // 사람이 검토 밖에서 남기는 평가(사후 검증 층의 감시 주체가 결정을 보고 남기는 것 등)
  def('assessment_add', W_WEB, async (q, c, i) => {
    const m = missing();
    checkAssessment(m, i, 'assessment');
    m.stop('평가를 남기려면');
    if (i.target_kind === 'decision' && i.dimension === 'process' && !c.admin) {
      const w = await q.one(`SELECT a.sponsor_member, r.monitor, d.actor_member FROM decision d LEFT JOIN agent a ON a.id=d.agent_id LEFT JOIN decision_right r ON r.id=d.right_id WHERE d.id=$1`, [i.target_id]);
      if (!w || ![w.sponsor_member, w.monitor].includes(c.member)) fail('not_judge', '결정의 과정 평가는 그 결정권의 감시 주체 · 에이전트의 책임자 · 관리자가 남긴다');
    }
    const a = await q.ins('assessment', { ...pick(i, ['target_kind', 'target_id', 'dimension', 'computed_score', 'judged_score', 'rating', 'rationale_md']), assessor_kind: 'member', assessor: c.member, assessed_at: c.now });
    let moved = false;
    if (i.target_kind === 'decision' && i.dimension === 'process') {
      const d = await q.one(`SELECT id, status FROM decision WHERE id=$1`, [i.target_id]);
      if (d?.status === 'measured') { await q.upd('decision', { id: d.id }, { status: 'reviewed', reviewed_at: c.now, updated_at: c.now }); moved = true; }
    }
    return { assessment_id: a.id, decision_reviewed: moved };
  });

  // ---------- 변경안: 거두기 · 판정 ----------
  def('change_withdraw', W, async (q, c, i) => {
    const cr = (await q.one(`SELECT * FROM change_request WHERE id=$1`, [i.id])) ?? fail('not_found', `변경안 ${i.id} 없음`);
    if (cr.status !== 'proposed') fail('bad_state', `변경안 ${cr.id} 는 ${cr.status} 상태다`);
    if (cr.proposed_by !== actorOf(c)) fail('not_yours', '낸 쪽만 거둔다');
    if (steeredBy(c) && cr.steered_by !== steeredBy(c)) fail('not_yours', '대화에서는 그 사람이 대화에서 낸 변경안만 거둔다 — 에이전트가 스스로 · 다른 사람이 낸 것은 판정에서 반려한다');
    if (c.agent && !steeredBy(c) && cr.steered_by) fail('not_yours', `변경안 ${cr.id} 는 ${cr.steered_by} 님이 대화에서 낸 것이다 — 실행이 거두지 않는다(그 사람이나 판정에서)`);
    if (!i.note) fail('incomplete', '변경안을 거두려면 — 빠진 것 1가지: note(왜 거두나)');
    await q.upd('change_request', { id: cr.id }, { status: 'withdrawn', decision_note: i.note });
    if (cr.payload?.candidate_id) await q.upd('belief_candidate', { id: cr.payload.candidate_id }, { status: 'rejected', decided_by: actorOf(c), decided_at: c.now, decision_reason: `낸 쪽이 거둠: ${i.note}` });
    if (cr.kind === 'decision_approval') await q.upd('decision', { id: cr.target_id }, { status: 'cancelled', cancel_note: i.note, updated_at: c.now });
    return { change_request_id: cr.id, status: 'withdrawn' };
  });

  // 판정 — 사람이 화면에서 한다. 세션의 AI 는 부르지 못한다(승인 주체로 지정된 «다른» 에이전트만 예외).
  def('change_review', W_JUDGE, async (q, c, i) => {
    const cr = (await q.one(`SELECT * FROM change_request WHERE id=$1`, [i.id])) ?? fail('not_found', `변경안 ${i.id} 없음`);
    const judge = await judgeOf(q, cr), me = actorOf(c);
    if (c.surface === 'mcp') {
      if (!(c.agent && judge === `agent:${c.agent.key}`)) fail('human_only', `변경안의 판정은 화면(에이전트 ▸ 승인 요청)에서 한다 — 관리자의 대화 세션은 변경안을 낼 때 그 도구의 apply 로 바로 확정한다(같은 내용을 apply 로 다시 내고 이 변경안은 거둔다). 이 변경안의 판정 주체: ${judge}`);
      //  대화에서 에이전트로 일해도 그 에이전트의 판정을 대신하지 못한다(격리 리뷰 4단계 R1 F1).
      if (steeredBy(c)) fail('human_only', `대화에서 에이전트 ${c.agent?.key} 로 일해도 그 에이전트의 판정은 대신하지 못한다 — 판정은 「에이전트 ▸ 승인 요청」에서 사람이 한다`);
      if (cr.proposed_by === me) fail('self_review', '자기가 낸 변경안은 판정하지 못한다');
    } else if (!(c.admin || c.member === judge)) fail('not_judge', `이 변경안의 판정 주체는 ${judge} 다`);
    if (!['approve', 'reject'].includes(i.action)) fail('incomplete', '판정하려면 — 빠진 것 1가지: action(approve · reject)');
    //  이 문구는 «팀 온보딩이 만든 에이전트» 의 증거다(default-agent) — 사람의 판정에 같은 글이 남으면 사람이 만든 에이전트가 기본으로 넘어간다.
    if (String(i.note ?? '').trim() === ONBOARDING_CREATE_NOTE) fail('invalid', '이 판정 메모는 온보딩 도구만 쓰는 문구다 — 다른 말로 적는다');
    const tk = cr.kind.startsWith('belief') ? 'belief' : cr.target_kind === 'goal' ? 'goal' : null;
    if (tk && !(await canSeeRecord(q, c, tk, await q.one(`SELECT * FROM ${tk} WHERE id=$1`, [cr.payload?.belief_id ?? cr.target_id])))) fail('not_found', `변경안 ${i.id} 없음`);
    return { change_request_id: cr.id, kind: cr.kind, ...(await review(q, c, cr, { action: i.action, by: me, note: i.note, edits: i.edits })) };
  });

  // 질문에 사람이 답한다 — 답을 질문에 적고, 물은 에이전트의 다음 실행에 한 번 전한다. 옛 질문도 같다(믿음의 후보를 만들지 않는다).
  def('question_answer', W_WEB, async (q, c, i) => {
    const oq = (await q.one(`SELECT oq.* FROM open_question oq WHERE oq.id=$1 AND (oq.ask_whom=$2::text OR ${questionVis('oq', 2)}) FOR UPDATE OF oq`, [i.id, c.member])) ?? fail('not_found', `질문 ${i.id} 없음`);
    const a = String(oq.created_by).startsWith('agent:') ? await q.one(`SELECT * FROM agent WHERE key=$1`, [String(oq.created_by).slice(6)]) : null;
    if (!c.admin && ![oq.ask_whom, oq.created_by].includes(c.member) && !(a && (await mayRequest(q.tx, a, String(c.member)))))
      fail('not_judge', '이 질문에는 물음을 받은 사람 · 책임자 · 관리자 · 이 에이전트에게 일을 맡길 수 있는 사람이 답한다');
    if (!['open', 'asked'].includes(oq.status)) fail('bad_state', `질문 ${oq.id} 는 ${oq.status} 상태다`);
    if (i.close) { await q.upd('open_question', { id: oq.id }, { status: 'closed', closed_at: c.now, close_note: i.close }); return { question_id: oq.id, status: 'closed' }; }
    //  전환 중에 열려 있던 옛 화면은 답을 claim 으로, «모른다» 를 state · note 로 보낸다.
    const answer = words(i.answer) || [words(i.claim), words(i.note)].filter(Boolean).join('\n'), told = !words(i.answer) && i.state === 'unknown' && answer ? `모른다 — ${answer}` : answer;
    const m = missing();
    m.req(told, 'answer', '답 — 답하지 않고 닫으려면 close 에 그 까닭');
    m.stop('질문에 답하려면');
    if (told.length > ANSWER_MAX) fail('invalid', `답은 ${ANSWER_MAX.toLocaleString()}자까지다(${told.length.toLocaleString()}자)`);
    await needColumn('agent_feedback', 'question_id', q.tx);   // 질문의 새 칸은 이보다 먼저 생긴다
    await q.upd('open_question', { id: oq.id }, { status: 'answered', answer_md: told, answered_by: c.member, closed_at: c.now });
    if (!a) return { question_id: oq.id, status: 'answered' };
    const f = await q.ins('agent_feedback', { agent_id: a.id, author_member: c.member, body_md: `질문: ${clip(oq.question, QUOTE_MAX)}\n답: ${told}`, question_id: oq.id, created_at: c.now });
    return { question_id: oq.id, status: 'answered', feedback_id: f.id, note: oq.visibility === 'members' ? '에이전트의 업무나 이 답을 볼 수 있는 사람과의 대화에 한 번 전한다' : '에이전트의 다음 실행에 한 번 전한다' };
  });

  // 계산법이 뜻대로 재는지 다른 사람이 확인한다
  def('metric_def_audit', W_WEB, async (q, c, i) => {
    const d = (await q.one(`SELECT d.*, cr.proposed_by FROM metric_def d LEFT JOIN change_request cr ON cr.id=d.change_request_id WHERE d.id=$1`, [i.metric_def_id])) ?? fail('not_found', '계산법 없음');
    //  낸 사람 — 변경안으로 바뀐 계산법이면 그 변경안을 낸 쪽, 처음의 계산법이면 지표를 만든 쪽.
    const proposer = d.proposed_by ?? (await q.one(`SELECT created_by FROM metric WHERE id=$1`, [d.metric_id]))?.created_by;
    if (proposer === c.member) fail('self_review', '계산법을 낸 사람이 아닌 다른 사람이 확인한다');
    if (!c.admin && !(await q.one(`SELECT 1 AS ok FROM goal_measure gm JOIN goal g ON g.id=gm.goal_id
                                     WHERE gm.metric_id=$1 AND gm.status='active' AND g.status IN ('agreed','active') AND g.sponsor_member=$2 LIMIT 1`, [d.metric_id, c.member])))
      fail('not_judge', '계산법은 그 지표를 쓰는 목적의 책임자나 관리자가 확인한다');
    await q.upd('metric_def', { id: d.id }, { audited_at: c.now, audited_by: c.member });
    return { metric_def_id: d.id, audited_by: c.member };
  });
}
