// 에이전트 기록의 도구 정의(#5827) — 이름 · 설명 · 입력 · REST 경로. capabilities/record.ts 가 이 표로 능력(MCP · REST)을 만든다.
//  face  'mcp'   세션의 AI 와 화면이 같은 구현을 쓴다(MCP 에 싣고 REST 등가가 붙는다)
//        'human' 사람이 화면에서만 쓴다(MCP 에 싣지 않는다 — 쓰기는 구현이 «사람의 화면에서 온 요청인가» 를 본다)
//  입력은 전부 선택으로 선언한다. 무엇이 빠졌는지는 구현이 한 번에 모아 문구로 돌려준다 — 스키마에서 필수로 막으면
//   하네스가 한 칸씩만 알려 주고, 그 실패는 호출 기록에도 남지 않는다(mcp-input-schema.test 의 R5 가 같은 까닭을 적어 둔다).
//  안쪽이 객체인 입력(선택지 · 예상 · 근거 …)은 꼴을 설명 글에 적는다(코어의 입력 스키마는 맨 위가 평평한 객체여야 한다 — capabilities/types.ts).
//  쓰는 도구는 모두 op_key(재시도 열쇠)를 받는다. 정의에 없는 입력은 구현이 거절한다.
import { z } from "zod";
import { signalSample, triggerPatch } from "../agent-runtime/work-trigger.js";
import { DUTY_TRIGGERS_MAX } from "../agent-runtime/duty-format.js";
import { dutyOptions } from "../agent-runtime/work-settings.js";
import { slackConditions } from "../org/bridge/route-rule.js";
import { ROUTE_PER_DAY } from "../org/bridge/agent-plan.js";

export interface RecordToolSpec {
  /** 능력 이름(MCP 도구 이름) */
  name: string;
  /** 서비스(v6/record)의 도구 이름 — 대개 name 과 같다 */
  tool: string;
  face: "mcp" | "human";
  kind: "read" | "write";
  rest: { method: "GET" | "POST"; path: string } | null;
  title: string;
  description: string;
  input: z.ZodRawShape;
}

const str = (d: string) => z.string().optional().describe(d);
const int = (d: string) => z.number().int().optional().describe(d);
const num = (d: string) => z.number().optional().describe(d);
const bool = (d: string) => z.boolean().optional().describe(d);
const obj = (d: string) => z.object({}).passthrough().optional().describe(d);
const objs = (d: string) => z.array(z.object({}).passthrough()).optional().describe(d);
const ints = (d: string) => z.array(z.number().int()).optional().describe(d);
const strs = (d: string) => z.array(z.string()).optional().describe(d);

const dutyEdit = {
  recommendation:z.object({app:z.string().min(1),template:z.string().min(1),revision:z.string().min(1)}).strict()
    .optional().describe("앱의 제안에서 시작한 업무는 추천 앱과 추천안의 이름·판을 함께 확인합니다."),
  undo: int("되돌릴 업무 변경 번호. patch와 remove를 함께 쓰지 않습니다."),
  reason: str("바꾸는 이유"),
  agent: str("에이전트 이름. 자신의 실행에서는 생략할 수 있습니다."),
  duty: str("바꾸거나 만들 업무의 고정 이름"),
  revision: str("agent_duties에서 받은 최신 판. 저장할 때 필요합니다."),
  patch: z.object({
    title: str("업무 제목"), task_md: str("일할 때 할 일"), cron: str("정기 실행 시각. 비우면 예약만 해제합니다."),
    task_id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable().optional().describe("결과를 연결할 과업 번호입니다. null로 해제합니다."),
    asked_by: z.literal("me").nullable().optional().describe("예약을 직접 부탁한 본인이면 me로 지정합니다. 그 사람의 AI 계정부터 사용하며 null로 해제합니다. 에이전트가 대신 지정할 수 없습니다."),
    enabled: bool("업무 활성화 여부"), timeout_min: z.number().int().nullable().optional().describe("실행 제한 시간(분), null은 기본값"),
    execution: dutyOptions.nullable().optional().describe("모델·추론 강도·도구와 자산 선택, 읽기 전용, 완료 조건과 응답 방식을 지정합니다. null은 전체 초기화입니다."),
  }).strict().optional(),
  triggers: z.array(z.object({
    trigger: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/), revision:z.number().int().min(0),
    patch: triggerPatch,
  }).strict()).min(1).max(DUTY_TRIGGERS_MAX).optional().describe("함께 만들거나 변경할 앱 호출 규칙입니다. trigger는 규칙 이름, revision은 첫 등록 시 0, patch에 kind·app·name·조건을 적습니다. 이 업무에만 연결하며 한 건이라도 실패하면 모두 적용하지 않습니다."),
  remove: bool("이 업무와 연결된 일정을 함께 보관합니다. patch와 함께 쓸 수 없습니다."),
  apply: bool("책임자가 직접 확정할 때 씁니다. 에이전트의 자기 업무에는 필요 없습니다."),
};

const triggerEdit = {
  agent: dutyEdit.agent,
  trigger: str("이 호출 규칙의 고정 이름. 슬랙 호출은 agent_triggers의 slack에 있는 key(slack:연결:순번)입니다."),
  revision: int("agent_triggers에서 받은 최신 판. 처음 만들 때는 0"),
  patch: triggerPatch.extend({
    daily_limit: z.number().int().min(1).max(ROUTE_PER_DAY).nullable().optional().describe("하루 상한. 앱 호출은 24회, 슬랙 호출은 300회(외부 요청은 50회)까지입니다. 슬랙 호출에서만 null로 비웁니다."),
    slack: slackConditions.optional().describe("슬랙 호출의 받는 조건입니다. places(채널), text_has(글에 든 말), top_level(새 글만), bots(봇), external(외부 사람)을 agent_triggers의 allowed 안에서만 바꿉니다."),
  }).optional().describe("앱 호출은 kind(event 또는 request), app, name, duty를 지정합니다. 조건은 match에 값으로 적습니다. delay_seconds만큼 지연한 뒤 queue_timeout_sec 동안 시작을 기다립니다(1~86400초, 기본 86400초). retries는 재시도 횟수, retry_seconds는 첫 재시도 간격입니다(1~300초, 기본 10초). 간격은 매번 두 배로 늘리고 300초를 넘지 않습니다. 슬랙 호출에서는 enabled, description, active_window, exceptions, daily_limit, slack만 바꿉니다."),
  undo: int("되돌릴 변경 번호"), remove: bool("앱 호출 규칙을 보관합니다. 슬랙 호출은 enabled를 false로 바꿉니다."),
  reason: str("바꾸는 이유"), apply: dutyEdit.apply,
};

const specs: RecordToolSpec[] = [
  {
    name: "agent_brief", tool: "agent_brief", face: "mcp", kind: "read", rest: { method: "GET", path: "/api/ui/record/agents/:agent/brief" },
    title: "깨어날 때 받는 글",
    description: "에이전트가 일을 시작할 때 가장 먼저 부른다. 맡은 목적과 잣대(지금 값 포함) · 넘으면 안 되는 선 · 유형별 결정권 · 일하는 방식(원칙) · 관련 믿음의 지금 판과 틀렸던 판 · 열린 결정 · 끝난 결정 셋의 결과와 돌아본 글 · 마지막 검토의 요약 · 사람의 판정을 기다리는 것 · 밀린 것을 한 번에 돌려준다. 자신의 독립 업무에서는 아직 답하지 않은 리더 의견의 수(memory_feedback)도 준다. 앞선 실행이 남긴 «이어 갈 것»은 끝난 결정의 돌아본 글과 마지막 검토의 요약에 있다. 역할 · 일하는 방식 · 원칙의 문장 자리에 in_start_text 가 있으면 이 실행의 시작 글에 같은 글이 있다는 뜻이다. 세션에 에이전트가 붙어 있으면 agent 를 생략한다. sha 는 다스려지는 부분의 지문이다 — 지난번과 같으면 목적 · 결정권 · 원칙 · 믿음은 그대로다.",
    input: {
      agent: str("에이전트 key(생략 = 이 세션에 붙은 에이전트)"),
    },
  },
  {
    name: "record_due", tool: "record_due", face: "mcp", kind: "read", rest: { method: "GET", path: "/api/ui/record/due" },
    title: "밀린 것",
    description: "적어야 하는데 아직 적지 않은 것을 표에서 계산해 돌려준다. 에이전트의 것: 결과를 볼 때가 지난 예상 · 시험한 믿음에 결과의 뜻을 적지 않은 결정 · 묵은 초안 · 사람이 뒤집은 이유를 믿음으로 남기지 않은 결정 · 아직 묻지 않은 질문 · 때가 지난 검토 · 잣대가 빈 목적 · 계산법이 바뀐 뒤 다시 잡지 않은 기준선 · 계산법이 바뀐 예상 · 흔들리는 믿음(진행 중인 결정이 기대는 믿음에 반박이 지지 이상일 때). 항목마다 다음에 부를 도구(next)가 붙는다. 일을 마치기 전에 한 번 더 불러 빈 것이 없는지 본다.",
    input: {
      agent: str("에이전트 key(생략 = 이 세션의 에이전트)"),
      member: str("구성원 id — 그 사람이 판정 · 확인할 것(자기 자신 · 남의 것은 관리자만)"),
    },
  },
  {
    name: "goal_get", tool: "goal_get", face: "mcp", kind: "read", rest: { method: "GET", path: "/api/ui/record/goals/:id" },
    title: "목적 하나",
    description: "목적의 서술문 · 평가 준거 · 붙은 지표(기준선 · 목표 · 지금 쓰는 계산법 · 관측) · 경계 · 연결 · 그 목적의 결정 목록 · 바뀐 이력(이의 포함)을 돌려준다.",
    input: {
      id: int("목적 id"),
    },
  },
  {
    name: "metric_get", tool: "metric_get", face: "mcp", kind: "read", rest: { method: "GET", path: "/api/ui/record/metrics/:key" },
    title: "지표 하나",
    description: "지표의 뜻 · 계산법의 판(지금 것과 닫힌 것) · 관측 · 다른 지표와의 연결을 돌려준다. 관측마다 어느 계산법으로 쟀는지(def_id) · 어느 축인지(segment — 빈 글이면 전체) · 변동 판정(variation: routine 평소 범위 · exception 예외 · investigating 조사 중)이 붙는다. 계산법이 다른 값끼리는 바로 견주지 않는다.",
    input: {
      key: str("지표 key"),
      segment: str("나눠 본 축(생략 = 전부)"),
    },
  },
  {
    name: "decision_get", tool: "decision_get", face: "mcp", kind: "read", rest: { method: "GET", path: "/api/ui/record/decisions/:id" },
    title: "결정 하나",
    description: "상황 · 선택지와 버린 이유 · 예상(id 포함)과 결과 · 근거로 삼은 믿음의 «그때 판»과 지금 판 · 결정할 때 본 것 · 사람의 판정 · 평가를 돌려준다. 결과를 적기 전에 예상의 id 를 여기서 확인한다.",
    input: {
      id: int("결정 id"),
    },
  },
  {
    name: "decision_list", tool: "decision_list", face: "mcp", kind: "read", rest: { method: "GET", path: "/api/ui/record/decisions" },
    title: "결정 찾기",
    description: "결정을 조건으로 찾는다. belief_id 를 주면 그 믿음에 기댄 결정을 거꾸로 찾는다 — 믿음이 바뀌었을 때 다시 봐야 하는 결정이다.",
    input: {
      agent: str("에이전트 key"),
      status: str("draft | proposed | decided | executing | awaiting_result | measured | reviewed | rejected | cancelled"),
      area: str("결정 유형"),
      goal_id: int("목적 id"),
      belief_id: int("이 믿음에 기댄 결정"),
      q: str("제목 · 고른 것에 든 낱말"),
      limit: int("기본 30"),
    },
  },
  {
    name: "belief_find", tool: "belief_find", face: "mcp", kind: "read", rest: { method: "GET", path: "/api/ui/record/beliefs" },
    title: "믿음 찾기",
    description: "회사 공용 믿음을 찾는다(질문과 지금 판의 주장에서). 결정을 정하기 전에 «이 가정이 이미 회사의 믿음에 있는가»를 여기서 본다. 뜻으로 찾으려면 knowledge_search 를 쓴다 — 믿음마다 그린 문서(record-belief-<id>)가 지식에 있다.",
    input: {
      q: str("낱말"),
      kind: str("causal · metric_relation · criterion · fact"),
      limit: int("기본 30"),
    },
  },
  {
    name: "belief_get", tool: "belief_get", face: "mcp", kind: "read", rest: { method: "GET", path: "/api/ui/record/beliefs/:id" },
    title: "믿음 하나",
    description: "질문 · 지금 판(확신 · 서로 독립인 지지와 반박의 수) · 닫힌 판(틀린 것으로 닫힌 판 포함) · 후보 · 근거 줄 · 열린 질문 · 이 믿음에 기댄 결정을 돌려준다. 볼 수 없는 자료에서 나온 근거 줄은 빠지고 그 수(evidence_hidden)만 온다.",
    input: {
      id: int("믿음 id"),
    },
  },
  {
    name: "change_get", tool: "change_get", face: "mcp", kind: "read", rest: { method: "GET", path: "/api/ui/record/changes/:id" },
    title: "변경안 하나",
    description: "변경안의 종류 · 낸 쪽 · 이유 · 판정 주체 · 상태와, 반영되면 무엇이 무엇으로 바뀌는지(effect) · 근거(detail)를 돌려준다.",
    input: {
      id: int("변경안 id"),
    },
  },
  {
    name: "review_get", tool: "review_get", face: "mcp", kind: "read", rest: { method: "GET", path: "/api/ui/record/reviews/:id" },
    title: "검토 하나",
    description: "검토의 기간 · 참여자 · 요약 · 안건(items) · 평가(assessments) · 확정 여부를 돌려준다. 확정 전에 적은 것을 되읽고 고칠 때 쓴다.",
    input: {
      id: int("검토 id"),
    },
  },
  {
    name: "record_resolve", tool: "record_resolve", face: "mcp", kind: "read", rest: { method: "GET", path: "/api/ui/record/docs/:doc/lines" },
    title: "그린 문서의 줄 → 표의 행",
    description: "지식에 올라간 그린 문서(record-goal-* · record-decision-* · record-belief-* · record-principles-*)의 줄 이름으로 표의 행을 찾는다. 지식 검색으로 찾은 글의 «[지금 판]» · «[예상 3]» 같은 줄이 어느 행인지 알려 준다.",
    input: {
      doc: str("지식 이름"),
      label: str("줄 이름(생략 = 그 문서의 모든 줄)"),
    },
  },
  {
    name: "agent_list", tool: "agent_list", face: "mcp", kind: "read", rest: { method: "GET", path: "/api/ui/record/agents" },
    title: "에이전트 목록",
    description: "에이전트마다 단계 · 책임자 · 맡은 목적과 주 지표의 지금 값 · 사람을 기다리는 것의 수 · 마지막 결정 · 마지막으로 달라진 것을 돌려준다. 관리자에게는 구성원 신원으로 옮기기 전의 참조 건수(legacy_identity: 구성원이 없는 에이전트 · 예전 담당 앱이 적힌 에이전트 · 앱 토큰으로 돈 작업)도 준다.",
    input: {

    },
  },
  {
    name: "decision_record", tool: "decision_record", face: "mcp", kind: "write", rest: { method: "POST", path: "/api/ui/record/decisions" },
    title: "결정 적기",
    description: "결정 하나를 한 번에 적는다. state:\"draft\" 는 초안(유형 · 제목 · 고른 것만 있으면 저장), state:\"final\" 은 정하기다. 정할 때 빠진 것이 있으면 아무것도 저장하지 않고 빠진 것을 전부 알려 준다. 무게(weight)가 significant 이상이면 상황 · 이유 · 근거의 종류 · 선택지 둘 이상(고르지 않은 것은 버린 이유) · 예상이 있어야 한다. hard_to_reverse 는 되돌리는 법과 «이러면 틀린 것으로 본다»까지. 서버가 결정권 표에서 이 유형(area)의 층을 읽어 가른다 — 단독 결정 · 사후 검증이면 바로 정해지고, 사전 승인이면 승인 주체의 판정을 기다리며(status proposed), 금지면 거절한다. 서버가 채우는 것: 누가 · 어느 세션 · 그때의 판 번호 · 쓴 결정권 · 예상할 때의 계산법 · 믿음의 그때 판 · 본 지식. 응답의 check 는 넘으면 안 되는 선과 원칙, hints 는 놓친 것(가드레일 예상 없음 · 확신 낮은 믿음에 기댐 · 근거로 삼은 믿음 없음)이다. 정한 결정은 고치지 않는다.",
    input: {
      id: int("초안을 이어 쓸 때 그 결정 id"),
      state: str("draft | final"),
      goal_id: int("목적 id(맡은 목적이 하나면 서버가 채운다)"),
      area: str("결정 유형 — 결정권 표의 말과 같게('experiment' · 'pricing' · 'onboarding_copy' …)"),
      weight: str("small_reversible | significant(기본) | hard_to_reverse"),
      title: str("제목"),
      situation_md: str("무엇을 보고 시작했나"),
      chosen_md: str("고른 것(선택지에 chosen 을 표시하면 생략)"),
      rationale_md: str("그렇게 믿은 이유"),
      rationale_basis: str("data | experience | principle | directive"),
      revert_md: str("되돌리는 법"),
      exploratory: bool("확신이 낮은 믿음을 시험하려는 결정이면 true(시험하는 믿음을 role tested 로 가리켜야 한다)"),
      options: objs("[{label, description_md?, chosen?, rejected_reason_md?}]"),
      predictions: objs("[{kind:'numeric', metric, low?, high?, due_at, segment?, delta_vs?, confidence?, falsify_md?} | {kind:'signal', signal_md, due_at, confidence?} | {kind:'none', none_reason}] — segment 는 어느 축의 값인가(실험 집단 등). delta_vs 를 주면 low · high 는 수준이 아니라 차이다: 'baseline'(앞 값과의 차이) 또는 견줄 축의 이름('control')"),
      beliefs: objs("[{belief_id | version_id, role:'assumed'|'against'|'tested', note?}] — belief_id 를 주면 서버가 지금 판으로 적는다"),
      refs: objs("[{ref_kind:'knowledge'|'source'|'metric_def'|'decision'|'url', knowledge_name? | source_id? | metric? | decision_id? | url?}] — 인용한 것(검색 · 열람은 서버가 세션 기록에서 옮긴다)"),
      project_ids: ints("[실행할 프로젝트 · 태스크 id]"),
      result_due_at: str("결과를 볼 때(생략 = 예상의 가장 늦은 due_at)"),
      actor_member: str("사람의 결정으로 적을 때 그 구성원 id — 자기 자신이거나, 관리자가 화면에서 남의 결정을 대신 적을 때만 받는다. 에이전트의 신원으로 부를 때는 쓰지 못한다(그 에이전트의 결정으로 적히고 결정권의 층을 따른다)"),
      decided_at: str("사람의 결정이 내려진 때"),
      source_id: int("회의 · 슬랙에서 뽑은 결정이면 그 자료 id"),
      op_key: str("재시도 열쇠"),
    },
  },
  {
    name: "decision_update", tool: "decision_update", face: "mcp", kind: "write", rest: { method: "POST", path: "/api/ui/record/decisions/:id/update" },
    title: "결정의 진행",
    description: "정한 결정의 진행을 적는다: 실행 시작(executing) · 결과를 기다림(awaiting_result) · 접기(cancelled — note 필수). 실행 프로젝트 · 인용을 더하고, 결과 볼 때를 미루고(note 필수), 돌아본 글(review_md — 그 결정을 내린 쪽이 자유롭게 적는 글. 과정이 옳았는지의 등급은 review_record 의 평가로 남긴다)을 남긴다. 결과가 다 적히면 서버가 «결과 나옴»으로 넘기므로 그 상태는 직접 적지 않는다(결과를 적기 전에 awaiting_result 로 넘길 필요도 없다). 돌아본 글에는 다음 실행이 이어받을 것(이어 갈지 · 되돌릴지 · 남은 것)을 적는다 — 깨어날 때 받는 글에 실린다. 사람이 화면에서 에이전트의 결정을 접으면 «사람이 다르게 정했다»로 남는다.",
    input: {
      id: int("결정 id"),
      status: str("executing | awaiting_result | cancelled"),
      note: str("접는 까닭 · 미루는 까닭"),
      add_project_ids: ints("[프로젝트 · 태스크 id]"),
      add_refs: objs("[{ref_kind, …}]"),
      result_due_at: str("새로 볼 때"),
      review_md: str("돌아본 글"),
      op_key: str("재시도 열쇠 — 같은 열쇠로 다시 부르면 처음의 응답을 그대로 돌려주고 다시 쓰지 않는다(호출마다 새로 짓는다)"),
    },
  },
  {
    name: "outcome_record", tool: "outcome_record", face: "mcp", kind: "write", rest: { method: "POST", path: "/api/ui/record/outcomes" },
    title: "결과 적기",
    description: "예상 하나의 결과를 적는다(예상 하나에 한 번 — 적은 뒤에는 고치지 못하니 구간을 확인하고 적는다). 시스템이 재는 지표면 값을 직접 적지 않고 관측에서 읽을 구간(window · baseline_window)을 준다. 서버는 그 구간 · 그 축의 관측 가운데 가장 늦은 한 건을 읽고(관측의 at 이 from 이상 to 이하), 읽은 값을 응답의 read 로 돌려준다. 예상에 축(segment)이나 견줄 축(delta_vs)이 적혀 있으면 구간에 축을 다시 적지 않아도 된다. 예상에 축이 없으면 구간의 segment 를 꼭 준다 — 주지 않으면 전체 값을 읽는다. 무엇이 읽힐지는 preview:true 로 먼저 본다(아무것도 적지 않는다). 범위 판정은 예상할 때와 계산법이 같을 때만 낸다(차이 예상이면 차이로 판정한다). 먼저 «이 결과가 그 행동 때문에 달라졌다고 볼 수 있나»(action_sensitive)를 적는다 — yes 는 «무작위로 나눴다»가 결정 기록에 적혀 있고 두 집단에 똑같이 닿은 요인뿐일 때만이다. 배정 방식을 기록에서 확인할 수 없거나, 앞뒤 비교인데 같은 기간에 다른 변화가 있었으면 unclear. 다른 까닭이 분명하면 no. yes 가 아니면 섞인 요인을 적어야 하고, 그 결과는 근거로 남되 믿음을 고치는 근거로 세지 않으며 새 주장(new_claim)도 내지 못한다. 결정이 시험한 믿음마다 이 결과가 무엇을 뜻하는지 belief_effects 로 적는다(결정에 한 번이면 된다 — 어느 예상의 결과에 붙여도 된다. 미리 적어 둔 틀림 선(falsify_md)에 닿았으면 refute, 예상 범위 안이면 support, 그 사이거나 잴 수 없으면 context). 신호 예상에서 센 수치는 interpretation_md 에 적는다. 빠지면 결정이 «결과 나옴»으로 넘어가지 않고 응답의 remaining 에 남는다.",
    input: {
      prediction_id: int("예상 id(decision_get 으로 확인)"),
      metric_def_id: int("지난 계산법으로 쟀을 때 그 계산법 id(생략 = 지금 쓰는 계산법)"),
      window: obj("{from, to, segment?} — 결과 값을 읽을 관측 구간"),
      baseline_window: obj("{from, to, segment?} — 견줄 기준 값을 읽을 구간"),
      actual_value: num("사람이 재는 지표일 때만 직접"),
      baseline_value: num("사람이 재는 지표일 때만 직접"),
      preview: bool("적지 않고 읽힐 값과 판정만 볼 때 true"),
      signal_observed: str("yes | partly | no(신호 예상)"),
      method: str("experiment | before_after | observational | judgment"),
      action_sensitive: str("yes | no | unclear"),
      confounders_md: str("섞인 요인(action_sensitive 가 yes 가 아니면 필수)"),
      interpretation_md: str("결과를 어떻게 읽었나"),
      belief_effects: objs("[{belief_id | version_id, stance:'support'|'refute'|'context', body, new_claim?:{claim, confidence, relation?, relation_note?, evidence_body?, close_current_as?, reason?}}]"),
      op_key: str("재시도 열쇠"),
    },
  },
  {
    name: "belief_evidence_add", tool: "belief_evidence_add", face: "mcp", kind: "write", rest: { method: "POST", path: "/api/ui/record/beliefs/:belief_id/evidence" },
    title: "근거 붙이기",
    description: "믿음에 근거 한 줄을 붙인다. 지지 · 반박은 어느 주장에 대한 것인지가 있어야 한다 — candidate_id 나 version_id 를 주고, 둘 다 없으면 지금 판에 붙는다. 배경(context)은 자리 전체에 붙는다. 볼 수 없는 자료는 근거로 들지 못한다. 같은 뿌리(lineage_key — 같은 자료 · 같은 결정)의 근거는 여러 줄이어도 한 번만 센다.",
    input: {
      belief_id: int("믿음 id"),
      candidate_id: int("후보 id"),
      version_id: int("판 id"),
      kind: str("excerpt(글자 그대로) | outcome | statement | rationale | case"),
      stance: str("support | refute | context"),
      body: str("근거 글"),
      source_id: int("자료 id"),
      knowledge_name: str("지식 이름"),
      outcome_id: int("결과 id"),
      url: str("주소"),
      ref_kind: str("member | code | metric_point 처럼 위 칸으로 드러나지 않을 때"),
      member: str("말한 사람"),
      locator: obj("다시 찾는 좌표"),
      method: str("experiment | before_after | observational | statement"),
      counted: bool("세지 않으려면 false"),
      stated_on: str("근거에 적힌 날짜"),
      lineage_key: str("뿌리(생략하면 서버가 정한다)"),
      op_key: str("재시도 열쇠 — 같은 열쇠로 다시 부르면 처음의 응답을 그대로 돌려주고 다시 쓰지 않는다(호출마다 새로 짓는다)"),
    },
  },
  {
    name: "belief_evidence_mark", tool: "belief_evidence_mark", face: "mcp", kind: "write", rest: { method: "POST", path: "/api/ui/record/evidence/:id/mark" },
    title: "근거 표시",
    description: "근거를 낡은 것(stale) · 거둔 것(retired)으로 표시한다. 지우지 않고 셈에서 뺀다. 에이전트는 자기가 붙인 근거만 표시한다.",
    input: {
      id: int("근거 id"),
      status: str("stale | retired | active"),
      op_key: str("재시도 열쇠 — 같은 열쇠로 다시 부르면 처음의 응답을 그대로 돌려주고 다시 쓰지 않는다(호출마다 새로 짓는다)"),
    },
  },
  {
    name: "question_raise", tool: "question_raise", face: "mcp", kind: "write", rest: { method: "POST", path: "/api/ui/record/questions" },
    title: "모르는 것 남기기",
    description: "모르는 것을 지어내지 않고 질문으로 남긴다. 답이 회사의 믿음으로 남을 물음에 쓴다(«기업 계약 단가는 어디서 확인하나»). 한 번 듣고 끝나는 운영 문의(«프로모션이 언제 끝나나»)는 여기가 아니라 태스크나 대화로 묻는다. 질문은 자기 자리를 가진다 — 있는 자리면 belief_id, 없으면 slot 으로 새 자리. 자리마다 열린 질문은 하나라, 또 모르면 새로 만들지 않고 횟수를 올린다. ask_whom 을 주면 그 사람의 «확인할 것»에 뜬다. 답이 오면 후보로 들어가 그 자리의 판이 된다.",
    input: {
      belief_id: int("자리 id"),
      slot: obj("{question, kind:causal|metric_relation|criterion|fact, scope_md?, category_id?, visibility?:open|members, audience?} — 새 자리"),
      question: str("사람에게 그대로 물을 문장"),
      reason: str("unknown | conflict | stale"),
      ask_whom: str("물을 사람(구성원 id)"),
      task_id: int("사람이 처리할 태스크"),
      confirm_new_slot: bool("비슷한 자리를 보고도 새 자리로 둘 때 true"),
      op_key: str("재시도 열쇠"),
    },
  },
  {
    name: "metric_define", tool: "metric_define", face: "mcp", kind: "write", rest: { method: "POST", path: "/api/ui/record/metrics" },
    title: "지표 등록",
    description: "새 지표와 첫 계산법을 등록한다. 뜻(concept_md)은 계산법이 바뀌어도 그대로인 «무엇을 재려 하는가»다. 시스템이 재는 계산법은 등록된 읽기 데이터소스와 조회문이, 사람 · 에이전트가 재는 계산법은 재는 방법이 있어야 한다. 이미 쓰는 계산법을 바꾸는 것은 metric_propose 다.",
    input: {
      key: str("고정된 이름"),
      label: str("화면 이름"),
      concept_md: str("무엇을 재려 하는가"),
      unit: str("단위"),
      class: str("분류 이름"),
      def: obj("{kind:'numeric'|'completion'|'evidence', measured_by:'system'|'member'|'agent', source?, query_sql?, how_md?, grain?:'event'|'day'|'week'|'month'|'quarter', change_note?}"),
      op_key: str("재시도 열쇠 — 같은 열쇠로 다시 부르면 처음의 응답을 그대로 돌려주고 다시 쓰지 않는다(호출마다 새로 짓는다)"),
    },
  },
  {
    name: "metric_point_record", tool: "metric_point_record", face: "mcp", kind: "write", rest: { method: "POST", path: "/api/ui/record/metrics/:metric/points" },
    title: "관측 적기",
    description: "사람 · 에이전트가 재는 지표의 관측을 적는다. 계산법에 적힌 «재는 주체»만 적을 수 있다 — 시스템이 재는 지표의 값은 정기 작업만 적는다. 같은 때 · 같은 축의 값은 덮어쓴다.",
    input: {
      metric: str("지표 key"),
      points: objs("[{at, segment?, value? | done? | evidence_ref?, variation?, note?}] — variation 은 변동 판정: routine(평소 범위) | exception(예외) | investigating(조사 중)"),
      metric_def_id: int("지난 계산법으로 소급해 적을 때"),
      op_key: str("재시도 열쇠 — 같은 열쇠로 다시 부르면 처음의 응답을 그대로 돌려주고 다시 쓰지 않는다(호출마다 새로 짓는다)"),
    },
  },
  {
    name: "review_record", tool: "review_record", face: "mcp", kind: "write", rest: { method: "POST", path: "/api/ui/record/reviews" },
    title: "검토 적기",
    description: "점검 · 채점 · 회고 · 감사 · 목적 정하기를 적는다. 다룬 결정과 거기서 나온 변경안은 items 로, 평가는 assessments 로 함께 남긴다. 결정의 과정 평가(dimension process)는 결과와 따로 적는다 — 결과가 나빴어도 과정은 옳았을 수 있다. 밀린 검토가 여러 번이면 주마다 따로 적지 않고 기간(period)을 넓혀 한 번에 적는다(기간의 시작은 마지막 검토 다음 날, 검토가 없었으면 목적에 합의한 날). 검토에서 변경안을 낼 때는 순서가 있다 — 검토를 먼저 만들어 id 를 받고, 변경안을 낼 때 review_id 를 달고, 그 변경안의 id 를 안건의 change_request_id 에 단 뒤 확정한다. finalize:true 로 확정한다(확정 전의 상태는 scheduled, 확정되면 held). 확정 전에는 id 로 다시 불러 고칠 수 있다 — items 를 다시 주면 안건 전체를, assessments 를 다시 주면 같은 평가자의 평가를 갈아 끼운다(review_get 으로 되읽는다). 사람이 참여했거나 사람의 평가가 든 검토는 사람이 화면에서 확정해야 하고(응답의 needs_confirm), 그 전의 평가는 실적으로 세지 않는다. 에이전트 혼자 하는 점검은 스스로 확정하지만, 그 평가가 결정을 «돌아봄»으로 넘기지는 않는다(사람의 평가가 넘긴다).",
    input: {
      id: int("이어 쓸 검토 id"),
      kind: str("goal_setting | checkin | grading | retro | audit"),
      agent: str("에이전트 key"),
      goal_id: int("목적 id"),
      period_start: str("기간"),
      period_end: str("기간"),
      participants: strs("[구성원 id | 'agent:<key>']"),
      summary_md: str("무엇을 다뤘고 무엇이 나왔나"),
      items: objs("[{kind, decision_id?, change_request_id?, note_md?}] — kind: decision_review(결정 돌아보기 — decision_id 필수) | belief_change | principle_change | right_change | goal_objection | target_change(목표치) | metric_change(지표 · 계산법) | assumption_debate | org_feedback. 변경안에서 나온 안건이면 change_request_id 를 단다"),
      assessments: objs("[{target_kind:'goal'|'goal_measure'|'decision'|'agent', target_id, dimension, rating? | judged_score?, computed_score?, rationale_md, as?:'member'|'agent'}] — dimension 'process'(결정의 과정)는 rating: sound | partly | unsound. 'attainment'(달성)는 judged_score 0~1. 그 밖의 차원은 이름을 지어 적는다"),
      knowledge_name: str("회의록 지식"),
      finalize: bool("확정하려면 true"),
      held_at: str("열린 때(생략 = 지금)"),
      status: str("건너뛰었으면 'skipped'"),
      op_key: str("재시도 열쇠 — 같은 열쇠로 다시 부르면 처음의 응답을 그대로 돌려주고 다시 쓰지 않는다(호출마다 새로 짓는다)"),
    },
  },
  {
    name: "goal_propose", tool: "goal_propose", face: "mcp", kind: "write", rest: { method: "POST", path: "/api/ui/record/goals/propose" },
    title: "목적 제안 · 이의 · 고침",
    description: "목적을 새로 제안하거나(intent new), 있는 목적에 이의를 내거나(objection — «이 목적 · 이 지표가 맞는가»), 고치거나(revise), 지표와 목표치를 고치거나(measures), 닫는다(close). 전부 변경안이 되고 판정이 나야 반영된다. 에이전트는 자기 목적 · 잣대를 스스로 확정하지 못한다. 지표를 붙일 때는 «이 지표가 이 목적을 대리한다고 보는 근거»를 적는다. reason 은 이 변경안을 내는 이유이고(늘 적는다 — 기준선을 고칠 때는 어느 관측을 기준으로 삼았는지도), rationale_md 는 목적 자체를 정한 이유로 목적에 남는 글이다. 낸 뒤에는 글을 고치지 못한다 — 거두고(change_withdraw) 다시 낸다.",
    input: {
      goal_id: int("있는 목적 id(없으면 새 목적)"),
      intent: str("new | objection | revise | measures | close"),
      statement: str("이루려는 것"),
      criteria_md: str("무엇을 보고 잘했다고 할지"),
      rationale_md: str("정한 이유"),
      expectation: str("committed | aspirational | learning"),
      owner: obj("{agent} | {member} | {team} — 새 목적의 주인"),
      sponsor_member: str("책임지는 사람(주인이 에이전트면 그 에이전트의 책임자가 기본)"),
      profile: str("방식('okr' …)"),
      kind: str("방식이 정한 종류 이름"),
      period_start: str("계획 기간"),
      period_end: str("계획 기간"),
      review_every: str("day | week | month | quarter"),
      visibility: str("open | members"),
      audience: objs("[{kind?, id}]"),
      measures: objs("[{metric, role:primary|guardrail|context, proxy_rationale_md, baseline?, target?, low?, high?, direction?:up|down|hold, due_on?, milestones?, target_rule_md?}] — 새 목적"),
      measures_add: objs("같은 꼴 — 더할 지표"),
      measures_change: objs("[{id, baseline?, target?, low?, high?, direction?, due_on?, milestones?, target_rule_md?, proxy_rationale_md?}] — id 는 goal_get 의 measures[].id"),
      measures_drop: objs("[{id, note}]"),
      links: objs("[{to_goal_id, kind:derived|from_measure|contributes|causal, measure_id?, belief_id?}] — 새 목적"),
      links_add: objs("같은 꼴"),
      close: obj("{status:'closed'|'dropped'|'carried_over', note}"),
      reason: str("왜"),
      task_id: int("사람이 처리할 태스크"),
      review_id: int("어느 검토에서 나왔나"),
      apply: bool("바로 확정 — 화면에서, 그리고 관리자의 대화 세션에서 된다(조직 설정 «관리자 세션의 바로 확정» 이 켜졌을 때 · 에이전트로 일하는 세션 · 에이전트의 실행은 제외). 안 되는 자리면 거절되니 그때는 apply 없이 내 변경안으로 남긴다"),
      op_key: str("재시도 열쇠 — 같은 열쇠로 다시 부르면 처음의 응답을 그대로 돌려주고 다시 쓰지 않는다(호출마다 새로 짓는다)"),
    },
  },
  {
    name: "metric_propose", tool: "metric_propose", face: "mcp", kind: "write", rest: { method: "POST", path: "/api/ui/record/metrics/propose" },
    title: "계산법 · 지표 연결 고치기",
    description: "쓰는 계산법을 바꾸거나(def_change), 지표 사이 연결을 더하고 내리거나(link), 지표를 내린다(retire). 계산법을 바꾸면 응답의 affected 가 함께 봐야 하는 것(그 계산법으로 낸 열린 예상 · 다시 잡을 기준선)을 알려 준다. 가설 연결은 그것을 받치는 믿음을 가리켜야 한다.",
    input: {
      intent: str("def_change | link | retire"),
      metric: str("지표 key"),
      def: obj("새 계산법(metric_define 의 def 와 같은 꼴)"),
      add: objs("[{from, to, kind:formula|hypothesis|paired, formula?, belief_id?, expected_lag_days?}]"),
      retire: ints("[연결 id]"),
      reason: str("왜"),
      apply: bool("바로 확정 — 화면에서, 그리고 관리자의 대화 세션에서 된다(조직 설정 «관리자 세션의 바로 확정» 이 켜졌을 때 · 에이전트로 일하는 세션 · 에이전트의 실행은 제외). 안 되는 자리면 거절되니 그때는 apply 없이 내 변경안으로 남긴다"),
      op_key: str("재시도 열쇠 — 같은 열쇠로 다시 부르면 처음의 응답을 그대로 돌려주고 다시 쓰지 않는다(호출마다 새로 짓는다)"),
    },
  },
  {
    name: "belief_propose", tool: "belief_propose", face: "mcp", kind: "write", rest: { method: "POST", path: "/api/ui/record/beliefs/propose" },
    title: "믿음의 후보 내기",
    description: "회사 공용 믿음에 후보를 낸다. 믿음은 «후보 → 채택된 판»으로만 바뀐다 — 에이전트는 후보까지만 내고 채택은 판정이 한다. 있는 자리면 belief_id 와 지금 판과의 관계(relation), 없으면 slot 으로 새 자리. 새 자리는 비슷한 질문이 이미 있으면 만들지 않고 먼저 보여 준다. 주장에는 받치는 근거가 하나 이상 있어야 한다. 같은 주장이 기각된 적이 있으면 다시 올리지 않고 기각 이유를 돌려준다. 지금 판과 같은 주장이면 후보가 아니라 근거로 붙는다. 사람이 제안을 받아들이지 않은 이유는 origin human_override 로 낸다 — 이 회사의 판단 기준(kind criterion)이 된다.",
    input: {
      belief_id: int("자리 id"),
      slot: obj("{question, kind:causal|metric_relation|criterion|fact, scope_md?, category_id?, metric?, visibility?, audience?} — 새 자리"),
      state: str("claim(기본) | unknown"),
      claim: str("주장 한 문장"),
      confidence: num("0~1"),
      origin: str("decision_outcome | human_statement | human_override | source_extract | agent_inference | review"),
      origin_ref: str("'decision:12' · 'source:34' …"),
      relation: str("conflict | more_detail | same — 지금 판이 있을 때"),
      relation_note: str("관계의 설명"),
      evidence: objs("[{kind, stance, body, source_id? | knowledge_name? | url? | ref_kind?, member?, stated_on?, method?}]"),
      close_current_as: str("superseded(기본) | refuted | stale"),
      reason: str("왜 이 후보를 내나"),
      decision_id: int("어느 결정에서 나왔나"),
      review_id: int("어느 검토에서 나왔나"),
      answers_question_id: int("이 후보가 답하는 열린 질문"),
      new_evidence_since_rejection: bool("기각된 주장을 새 근거와 함께 다시 낼 때 true"),
      confirm_new_slot: bool("비슷한 자리를 보고도 새 자리로 둘 때 true"),
      deprecate: obj("{note} — 자리를 폐기하자고 낼 때"),
      op_key: str("재시도 열쇠"),
      apply: bool("바로 확정 — 화면에서, 그리고 관리자의 대화 세션에서 된다(조직 설정 «관리자 세션의 바로 확정» 이 켜졌을 때 · 에이전트로 일하는 세션 · 에이전트의 실행은 제외). 안 되는 자리면 거절되니 그때는 apply 없이 내 변경안으로 남긴다"),
    },
  },
  {
    name: "principle_propose", tool: "principle_propose", face: "mcp", kind: "write", rest: { method: "POST", path: "/api/ui/record/principles/propose" },
    title: "공식 원칙 변경 제안",
    description: "결정에 근거한 공식 원칙을 추가(add)·교체(add의 supersedes_id)·철회(retire)하거나, 반례와 예외를 연결(add_cases)하고 전사 원칙으로 제안한다(promote). 에이전트는 근거가 된 결정(cases)을 하나 이상 적는다. 승인된 담당 원칙은 업무 기억에 남는다. 개인 교훈은 기억을 허용한 자리에서 knowledge_save(memory:true)로 남긴다.",
    input: {
      agent: str("에이전트 key(생략 = 이 세션의 에이전트)"),
      company: bool("전사 원칙이면 true"),
      add: objs("[{statement, rationale_md, supersedes_id?, cases:[{decision_id, role?:basis|counter|not_precedent, note?}]}]"),
      retire: objs("[{id, note}]"),
      add_cases: objs("[{principle_id, decision_id, role:basis|counter|not_precedent, note?}]"),
      promote: obj("{principle_id}"),
      reason: str("왜"),
      review_id: int("어느 검토에서 나왔나"),
      apply: bool("바로 확정 — 화면에서, 그리고 관리자의 대화 세션에서 된다(조직 설정 «관리자 세션의 바로 확정» 이 켜졌을 때 · 에이전트로 일하는 세션 · 에이전트의 실행은 제외). 안 되는 자리면 거절되니 그때는 apply 없이 내 변경안으로 남긴다"),
      op_key: str("재시도 열쇠 — 같은 열쇠로 다시 부르면 처음의 응답을 그대로 돌려주고 다시 쓰지 않는다(호출마다 새로 짓는다)"),
    },
  },
  {
    name: "right_propose", tool: "right_propose", face: "mcp", kind: "write", rest: { method: "POST", path: "/api/ui/record/rights/propose" },
    title: "결정권 고치기",
    description: "결정 유형 하나의 층을 바꾸자고 낸다: forbidden(금지) · pre_approval(사전 승인) · post_review(사후 검증) · sole(단독 결정). 근거(basis_md)에는 그 유형의 지식이 누구에게 있는지 · 결과를 잴 수 있는지 · 최악의 결과 · 실적을 적는다. 서버가 그 유형의 실적(결정 수 · 사람이 뒤집은 수 · 확정된 과정 평가)을 붙인다. 에이전트는 자기 결정권을 스스로 확정하지 못한다.",
    input: {
      agent: str("에이전트 key"),
      area: str("결정 유형"),
      tier: str("forbidden | pre_approval | post_review | sole"),
      ratifier: str("승인 주체(구성원 id | 'agent:<key>') — 사전 승인 층"),
      monitor: str("감시 주체 — 사후 검증 층"),
      limits: obj("한도와 묶인 도구 — {amount_krw, scope …} 처럼 그 유형의 한도를 적는다. tools:[도구 이름 …] 에는 그 유형의 일을 실제로 하는 도구를 적는다 — 층이 forbidden 인 동안 그 도구들은 이 에이전트의 자율 실행에서 빠진다(그 작업이 쓸 도구를 앱의 ai.tools 에 적어 둔 경우. 적지 않은 작업은 돌지 않는다)"),
      basis_md: str("이 층으로 정하는 근거"),
      reason: str("왜 지금 바꾸나"),
      review_id: int("어느 검토에서 나왔나"),
      apply: bool("바로 확정 — 화면에서, 그리고 관리자의 대화 세션에서 된다(조직 설정 «관리자 세션의 바로 확정» 이 켜졌을 때 · 에이전트로 일하는 세션 · 에이전트의 실행은 제외). 안 되는 자리면 거절되니 그때는 apply 없이 내 변경안으로 남긴다"),
      op_key: str("재시도 열쇠 — 같은 열쇠로 다시 부르면 처음의 응답을 그대로 돌려주고 다시 쓰지 않는다(호출마다 새로 짓는다)"),
    },
  },
  {
    name: "boundary_propose", tool: "boundary_propose", face: "mcp", kind: "write", rest: { method: "POST", path: "/api/ui/record/boundaries/propose" },
    title: "넘으면 안 되는 선 고치기",
    description: "경계를 더하거나 내리자고 낸다. 경계는 부정문이나 최소 기준으로 적는다(«…하지 않는다»). 결정권(할 수 있는 것)과 따로다.",
    input: {
      agent: str("에이전트 key"),
      add: objs("[{statement, risk_md, severity?:block|warn, goal_id?, all_agents?}]"),
      retire: objs("[{id, note}]"),
      reason: str("왜"),
      review_id: int("어느 검토에서 나왔나"),
      apply: bool("바로 확정 — 화면에서, 그리고 관리자의 대화 세션에서 된다(조직 설정 «관리자 세션의 바로 확정» 이 켜졌을 때 · 에이전트로 일하는 세션 · 에이전트의 실행은 제외). 안 되는 자리면 거절되니 그때는 apply 없이 내 변경안으로 남긴다"),
      op_key: str("재시도 열쇠 — 같은 열쇠로 다시 부르면 처음의 응답을 그대로 돌려주고 다시 쓰지 않는다(호출마다 새로 짓는다)"),
    },
  },
  {
    name: "agent_recommendations", tool: "agent_recommendations", face: "mcp", kind: "read", rest: { method: "GET", path: "/api/ui/record/recommendations/:app" },
    title: "앱이 추천한 담당", description: "설치한 앱의 공개 추천안과 연결할 수 있는 담당을 확인합니다. 추천 내용은 참고 자료이며 승인 전에는 에이전트에 적용되지 않습니다.",
    input: { app: str("앱 이름") },
  },
  {
    name: "agent_from_app", tool: "agent_from_app", face: "mcp", kind: "write", rest: { method: "POST", path: "/api/ui/record/recommendations/:app" },
    title: "앱 담당 제안", description: "공개된 추천안에서 새 담당을 제안하거나, 기존 담당에게 해당 앱이 요청할 수 있도록 제안합니다. 담당의 도구와 업무는 바뀌지 않습니다. 별도 판정이 필요합니다.",
    input: { app: str("앱 이름"), template: str("추천안의 key"), revision: str("추천안을 조회한 판"),
      agent: str("담당의 고정 이름"), create: bool("새 담당은 true, 기존 담당은 false"), sponsor_member: str("새로 만들 때 책임질 사람"),
      reason: str("추천안을 선택한 이유"), apply: bool("판정 권한이 있는 사람이 직접 확정합니다."), op_key: str("재시도 열쇠") },
  },
  {
    name: "agent_triggers", tool: "agent_triggers", face: "mcp", kind: "read", rest: { method: "GET", path: "/api/ui/record/agents/:agent/triggers" },
    title: "업무 호출 규칙", description: "연결된 업무와 예약, 신청할 수 있는 앱의 사건과 업무 요청, 호출 규칙(triggers)과 배정된 슬랙 호출(slack), 최근 7일 동안 시작하지 못한 호출과 이유(blocked)를 조회합니다. slack의 allowed는 바꿀 수 있는 범위입니다.",
    input: { agent: dutyEdit.agent },
  },
  {
    name: "agent_trigger_preview", tool: "agent_trigger_preview", face: "mcp", kind: "read", rest: { method: "POST", path: "/api/ui/record/agents/:agent/trigger/preview" },
    title: "호출 규칙 미리보기", description: "설정의 변경 전후와 승인 필요 여부를 확인합니다. sample을 주면 가상 사건의 조건·업무 권한·중복·남은 횟수를 확인합니다. 저장하거나 실행하지 않습니다.",
    input: {...triggerEdit,sample:signalSample.optional().describe("가상 사건의 event_id와 fields입니다. 기존 규칙을 시험할 때는 patch를 생략해도 됩니다. 슬랙 호출의 fields에는 text, channel, bot, in_thread를 적습니다.")},
  },
  {
    name: "agent_trigger_set", tool: "agent_trigger_set", face: "mcp", kind: "write", rest: { method: "POST", path: "/api/ui/record/agents/:agent/trigger" },
    title: "업무 호출 규칙 변경", description: "자기 업무를 언제 어떤 앱이 부르는지 설정합니다. 허용된 앱과 업무 안에서 만들고 변경하고 끄고 켜는 일은 기본으로 바로 적용됩니다. 배정된 슬랙 호출의 조건·기간·상한과 켬·끔도 여기서 바꿉니다. 예약 시각은 agent_duty_set에서 설정합니다.",
    input: { ...triggerEdit, op_key: str("재시도 열쇠") },
  },
  {
    name: "agent_duties", tool: "agent_duties", face: "mcp", kind: "read", rest: { method: "GET", path: "/api/ui/record/agents/:agent/duties" },
    title: "맡은 업무",
    description: "내 업무와 일정, 설정을 바꿀 수 있는지, 현재 판을 조회합니다. 예약이 있는 업무의 다음 시각과 지난 결과는 schedule에 업무 이름별로 있습니다.",
    input: { agent: dutyEdit.agent },
  },
  {
    name: "agent_duty_preview", tool: "agent_duty_preview", face: "mcp", kind: "read", rest: { method: "POST", path: "/api/ui/record/agents/:agent/duty/preview" },
    title: "업무 변경 미리보기",
    description: "업무 하나의 변경 전후와 즉시 적용 여부, 승인이 필요한 이유를 조회합니다. 저장하거나 실행하지 않습니다.",
    input: dutyEdit,
  },
  {
    name: "agent_duty_set", tool: "agent_duty_set", face: "mcp", kind: "write", rest: { method: "POST", path: "/api/ui/record/agents/:agent/duty" },
    title: "업무 변경",
    description: "agent_duties에서 받은 revision과 업무 이름 duty로 업무 하나를 추가·수정·중지·재개·보관합니다. 자기 업무는 기본으로 바로 적용됩니다. triggers를 함께 보내면 예약과 앱 호출도 한 번에 저장합니다. 다른 업무는 유지됩니다.",
    input: { ...dutyEdit, op_key: str("재시도 시 같은 요청임을 식별할 값") },
  },
  {
    name: "agent_define", tool: "agent_define", face: "mcp", kind: "write", rest: { method: "POST", path: "/api/ui/record/agents/define" },
    title: "에이전트 정의",
    description: "에이전트를 만들거나 역할 · 단계 · 책임자 · 요청 관계 · 설정(일하는 방식 · 손발 · 리듬)을 고치자고 낸다. 에이전트의 기본 도구 · 스킬은 일반 구성원의 AI 세션과 같다. 에이전트는 자기 신원(워크스페이스 구성원)으로 일한다 — 책임자 · 요청자의 신원을 빌리지 않는다. 사람이 이 에이전트를 만들라고(또는 이렇게 고치라고) 시켰으면 apply 로 바로 확정한다. 시키지 않았는데 먼저 제안하는 것이면 등록 전에 그 사람에게 한 번 확인받는다. 바로 확정은 관리자의 대화 세션에서 조직 설정 «관리자 세션의 바로 확정» 이 켜졌을 때 된다 — 그 밖의 자리(관리자가 아닌 세션 · 설정이 꺼진 워크스페이스)에서는 변경안으로 남는다. 설정은 다음 실행부터 먹는다 — 앱 판을 올리지 않는다. 단계(learning · probation · working)는 표시이고 권한은 결정권 표가 정한다. paused · retired 면 그 에이전트는 기록을 쓰지 못하고 실행되지 않는다. 한 앱이 에이전트 여럿을 돌린다.",
    input: {
      key: str("고정된 짧은 이름"),
      name: str("이름"),
      sponsor_member: str("책임지는 사람"),
      stage: str("learning | probation | working | paused | retired"),
      charter_md: str("맡은 역할"),
      app_id: str("없어짐 — 주면 거절한다(돌리는 앱은 없어졌다. 앱이 이 에이전트를 부르게 하려면 requesters 에 {kind:'app', id})"),
      requesters: objs("요청 관계 — 일을 맡길 수 있는 쪽 [{kind:'all'} | {kind:'member', id} | {kind:'team', id} | {kind:'app', id} | {kind:'external'}](app = 그 앱이 자기 로직으로 부를 수 있다 · external = 라이블리 구성원이 아닌 사람 — 관리자가 슬랙 다리에서 «바깥 사람 요청» 경로를 켰을 때만 쓰인다). 통째로 갈아 끼운다 · 50개까지. 책임자는 늘 요청할 수 있다. 새 에이전트의 기본은 모두(바깥 사람은 넣지 않는다)"),
      writes: objs("바깥 앱에 쓰기 범위 — [{bridge, places:[슬랙 채널 id]}] · 에이전트가 bridge_post 로 글을 쓸 수 있는 다리 · 채널. 통째로 갈아 끼운다 · [] 면 어디에도 쓰지 못한다. 관리자가 판정한다(수집기의 채널 고르기와 같다). 손발에 bridge_post 가 있어야 쓴다"),
      instructions_md: str("일하는 방식 — 실행마다 지시에 실린다(12,000자까지)"),
      tools: strs("손발 — 기본 도구(like_member)에 더할 라이블리 도구 이름(60개까지). 기본 도구와 기록 도구는 적지 않는다. 관리자 도구와 사람의 화면 · 작업 세션에 붙은 도구는 받지 않는다. 쓸 수 있는지는 에이전트 구성원의 권한(관리자가 정한다)이 정한다"),
      like_member: bool("구성원과 같은 기본 도구 — 모든 에이전트의 기본값(true)이다. 일반 구성원의 AI 세션이 기본으로 쓰는 도구를 함께 쓴다(워크스페이스에 새로 켜지는 것도 따라온다). false 면 tools 에 적은 것과 기록 도구만 쓴다"),
      tools_off: strs("기본 도구에서 이 에이전트에게서 뺄 도구 이름(바깥 앱의 도구도 된다). 통째로 갈아 끼운다 · [] 면 아무것도 빼지 않는다"),
      model: str("도는 모델(예: opus · gpt-sol — 버전을 빼면 실행할 때 가장 새 것이 된다) — 빈 글('')이면 계정의 기본값"),
      effort: str("생각 깊이 low | medium | high | xhigh | max — 빈 글이면 계정의 기본값"),
      node: str("도는 컴퓨터(노드 id) — 워크스페이스가 함께 쓰는 컴퓨터이거나 책임자의 컴퓨터. 빈 글이면 워크스페이스의 실행 자리. 바꾸면 그 컴퓨터의 셸을 쓰게 되므로 관리자가 판정한다"),
      routines: objs("리듬 — 정기 실행 [{key, title, cron, task_md, enabled?, asked_by?}] · asked_by = 어떤 사람이 자기를 위해 부탁한 예약이면 그 본인('me' = 지금 부탁하는 사람). 그 사람의 AI 계정부터 쓴다. 본인만 적을 수 있고, 남이 할 일이나 때를 바꾸면 지워진다. 팀의 정기 업무면 적지 않는다 · cron 은 조직 시간대 벽시계 5칸(평일 9시 = '0 9 * * 1-5') · cron 을 빈 글('')로 두면 정해 둔 때 없이 바깥 앱 신호(다리의 에이전트 경로 routine) · 지금 깨우기로만 돈다 · task_md 는 그때 할 일(4,000자까지) · 12개까지. 목록을 통째로 갈아 끼운다(뺀 것은 없어진다) · 있던 리듬은 key 와 바꿀 칸만 적어도 된다 · 에이전트가 자기 정기 업무 중에 때와 켬 · 끔만 바꾸면 판정 없이 바로 반영된다(리듬마다 한 시간에 한 번 · 모두 합쳐 하루 24번까지 · 사람이 끈 것을 켜는 것은 판정)"),
      reason: str("왜"),
      apply: bool("바로 확정 — 화면에서, 그리고 관리자의 대화 세션에서 된다(조직 설정 «관리자 세션의 바로 확정» 이 켜졌을 때 · 에이전트로 일하는 세션 · 에이전트의 실행은 제외). 안 되는 자리면 거절되니 그때는 apply 없이 내 변경안으로 남긴다"),
      op_key: str("재시도 열쇠 — 같은 열쇠로 다시 부르면 처음의 응답을 그대로 돌려주고 다시 쓰지 않는다(호출마다 새로 짓는다)"),
    },
  },
  {
    name: "feedback_add", tool: "feedback_add", face: "mcp", kind: "write", rest: { method: "POST", path: "/api/ui/record/agents/:agent/feedback" },
    title: "에이전트에게 피드백",
    description: "사람이 에이전트에게 한마디 남긴다(방향 · 우선순위 · 잘한 점 · 고칠 점). 다음 실행의 지시에 실리고 실린 실행이 적힌다(전달됨). 에이전트의 신원으로는 남기지 못한다.",
    input: {
      agent: str("에이전트 key"),
      body_md: str("할 말(4,000자까지)"),
      op_key: str("재시도 열쇠 — 같은 열쇠로 다시 부르면 처음의 응답을 그대로 돌려주고 다시 쓰지 않는다(호출마다 새로 짓는다)"),
    },
  },
  {
    name: "record_goals", tool: "record_goals", face: "mcp", kind: "read", rest: { method: "GET", path: "/api/ui/record/goals" },
    title: "회사 목표",
    description: "볼 수 있는 목적 전부 — 주인(에이전트 · 사람 · 팀) · 대표 지표의 기준선 · 목표 · 지금 값과 최근 관측 · 위아래 연결. status 를 안 주면 살아 있는 목적만(제안 · 합의 · 진행), 'all' 이면 닫힌 것까지.",
    input: {
      status: str("생략 = 살아 있는 목적만 · all = 닫힌 것까지"),
    },
  },
  {
    name: "change_withdraw", tool: "change_withdraw", face: "mcp", kind: "write", rest: { method: "POST", path: "/api/ui/record/changes/:id/withdraw" },
    title: "변경안 거두기",
    description: "자기가 낸, 아직 판정되지 않은 변경안을 거둔다. 까닭을 적는다.",
    input: {
      id: int("변경안 id"),
      note: str("왜 거두나"),
      op_key: str("재시도 열쇠 — 같은 열쇠로 다시 부르면 처음의 응답을 그대로 돌려주고 다시 쓰지 않는다(호출마다 새로 짓는다)"),
    },
  },
  {
    name: "change_review", tool: "change_review", face: "mcp", kind: "write", rest: { method: "POST", path: "/api/ui/record/changes/:id/judge" },
    title: "변경안 판정",
    description: "대기 중인 변경안을 승인 · 반려한다. 사람은 화면(에이전트 ▸ 승인 요청)에서 한다 — 판정 주체(결정권 표의 승인 주체 · 책임자)나 관리자가 승인 · 반려하며, 반려에는 이유가 있어야 한다. 믿음은 주장 · 확신을 고쳐서 채택할 수 있고, 결정은 다른 선택지를 골라 승인할 수 있다(이유 필수). 세션에서는 결정권 표에 승인 주체로 지정된 에이전트만 부른다 — 다른 에이전트가 낸 변경안을 근거와 견주어 판정하고, 자기가 낸 변경안은 판정하지 못한다. 그 밖의 세션에서는 거절된다 — 관리자의 대화 세션은 변경안을 낼 때 그 도구의 apply 로 바로 확정한다(이미 낸 변경안이면 같은 내용을 apply 로 다시 내고 앞의 것은 거둔다).",
    input: {
      id: int("변경안 id"),
      action: str("approve | reject"),
      note: str("판정 이유(반려는 필수)"),
      edits: obj("{claim?, confidence?, close_current_as?, choose_seq?, reason?} — 채택하며 고치거나(믿음) 다른 선택지로 승인할 때(결정)"),
      op_key: str("재시도 열쇠 — 같은 열쇠로 다시 부르면 처음의 응답을 그대로 돌려주고 다시 쓰지 않는다(호출마다 새로 짓는다)"),
    },
  },
  {
    name: "record_inbox", tool: "record_inbox", face: "human", kind: "read", rest: { method: "GET", path: "/api/ui/record/inbox" },
    title: "승인 요청",
    description: "내가 판정할 변경안을 «무엇이 무엇으로 바뀌는지 · 근거 · 낸 쪽»과 함께 돌려준다. 사후 검증 · 내게 온 질문 · 확정할 검토 · 확인할 계산법도 함께.",
    input: {
      all: bool("관리자가 전부 볼 때"),
      member: str("관리자가 다른 사람의 승인 요청을 볼 때"),
    },
  },
  {
    name: "agent_retirement", tool: "agent_retirement", face: "human", kind: "read", rest: { method: "GET", path: "/api/ui/record/agents/:agent/retirement" },
    title: "은퇴 전에 확인할 연결",
    description: "담당 업무와 호출, 예약, 진행 중인 위탁과 대화, 맡은 열린 과업, 기억 검토 리더 지정과 후임에게 옮길 수 있는 연결을 확인합니다.",
    input: { agent: str("현재 담당의 키") },
  },
  {
    name: "agent_connection_set", tool: "agent_connection_set", face: "human", kind: "write", rest: { method: "POST", path: "/api/ui/record/agents/:agent/connection" },
    title: "슬랙 호출 승인 변경",
    description: "관리자가 확인한 슬랙 호출 한 건을 켜거나 끕니다. 봇과 채널, 다른 호출은 유지합니다.",
    input: { agent: str("담당의 키"), connection: str("확인한 슬랙 호출의 키"), revision: str("연결 목록의 판"),
      enabled: z.boolean().describe("호출 허용 여부"), reason: str("허용 여부를 바꾸는 이유") },
  },
  {
    name: "agent_handover", tool: "agent_handover", face: "human", kind: "write", rest: { method: "POST", path: "/api/ui/record/agents/:agent/handover" },
    title: "후임에게 업무와 호출 넘기기",
    description: "확인한 연결만 후임의 기존 권한으로 옮깁니다. 대화·기억과 자격은 이전하지 않습니다.",
    input: { agent: str("현재 담당의 키"), successor: str("새 담당의 키"),
      revision: str("은퇴 전에 확인한 연결의 판"), connections: strs("옮기기로 고른 연결의 키"), reason: str("담당을 바꾸는 이유") },
  },
  {
    name: "agent_exposure", tool: "agent_exposure", face: "human", kind: "read", rest: { method: "GET", path: "/api/ui/record/agents/:agent/exposure" },
    title: "에이전트 노출 경고",
    description: "이 에이전트를 통해 원래 볼 수 없는 자료가 전달될 수 있는 사람 수와 그 자료(지식 · 자료 · 기록 · 데이터소스 · DB 언마스크 · 비공개 목록)를 센다. 에이전트가 아는 것은 그 에이전트의 결과를 받는 사람 모두가 알 수 있다고 보고 둘로 센다 — 바로 받는 사람(일을 맡길 수 있는 사람 · 책임자)과 열린 자리로 받는 사람(워크스페이스 사람 전원 — 기록 · 지식의 기본 공개범위가 open 이다). requesters 를 주면 저장하기 전의 요청 관계로 센다. 책임자 · 관리자만 본다.",
    input: {
      agent: str("에이전트 key"),
      requesters: str("JSON 배열 — 저장하기 전의 요청 관계로 셀 때([{kind:'all'} | {kind:'member',id} | {kind:'team',id} | {kind:'app',id} | {kind:'external'}])"),
      writes: str("JSON 배열 — 저장하기 전의 바깥 앱 쓰기 범위로 셀 때([{bridge, places:[채널 id]}] · 그 채널의 사람이 에이전트의 글을 받는다)"),
    },
  },
  {
    name: "agent_overview", tool: "agent_overview", face: "human", kind: "read", rest: { method: "GET", path: "/api/ui/record/agents/:agent" },
    title: "에이전트 한눈에",
    description: "화면 한 장이 쓰는 한 번의 읽기 — 목적과 잣대 · 사람을 기다리는 것 · 결정과 결과 · 믿음 · 일하는 방식 · 결정권의 이력 · 검토 · 달라진 것.",
    input: {
      agent: str("에이전트 key"),
    },
  },
  {
    name: "review_confirm", tool: "review_confirm", face: "human", kind: "write", rest: { method: "POST", path: "/api/ui/record/reviews/:id/confirm" },
    title: "검토 확정",
    description: "참여한 사람이 검토 기록을 확인하고 확정한다. 확정되면 과정 평가가 붙은 결정이 «돌아봄»으로 넘어가고 평가가 실적에 든다.",
    input: {
      id: int("검토 id"),
      held_at: str("열린 때(생략 = 지금)"),
      op_key: str("재시도 열쇠 — 같은 열쇠로 다시 부르면 처음의 응답을 그대로 돌려주고 다시 쓰지 않는다(호출마다 새로 짓는다)"),
    },
  },
  {
    name: "assessment_add", tool: "assessment_add", face: "human", kind: "write", rest: { method: "POST", path: "/api/ui/record/assessments" },
    title: "평가 남기기",
    description: "사후 검증 층의 감시 주체가 결정의 과정을 보고 남기는 평가 등, 검토 밖에서 사람이 남기는 평가. 결정의 과정 평가는 그 결정권의 감시 주체 · 에이전트의 책임자 · 관리자가 남긴다.",
    input: {
      target_kind: str("goal | goal_measure | decision | agent"),
      target_id: int("id"),
      dimension: str("process | attainment | 그 밖의 차원"),
      rating: str("process 는 sound | partly | unsound"),
      judged_score: num("attainment 는 0~1"),
      computed_score: num("계산된 점수"),
      rationale_md: str("이유"),
      op_key: str("재시도 열쇠 — 같은 열쇠로 다시 부르면 처음의 응답을 그대로 돌려주고 다시 쓰지 않는다(호출마다 새로 짓는다)"),
    },
  },
  {
    name: "question_answer", tool: "question_answer", face: "human", kind: "write", rest: { method: "POST", path: "/api/ui/record/questions/:id/answer" },
    title: "질문에 답하기",
    description: "열린 질문에 답한다. 답은 후보로 들어가 그 자리의 판이 된다. «모른다»도 답이다(state unknown).",
    input: {
      id: int("질문 id"),
      state: str("claim | unknown"),
      claim: str("답"),
      confidence: num("0~1"),
      relation: str("그 자리에 지금 판이 있을 때 그것과의 관계(기본 more_detail)"),
      note: str("모르는 까닭"),
      close: str("답 없이 닫을 때 그 까닭"),
      op_key: str("재시도 열쇠 — 같은 열쇠로 다시 부르면 처음의 응답을 그대로 돌려주고 다시 쓰지 않는다(호출마다 새로 짓는다)"),
    },
  },
  {
    name: "metric_def_audit", tool: "metric_def_audit", face: "human", kind: "write", rest: { method: "POST", path: "/api/ui/record/metric-defs/:metric_def_id/audit" },
    title: "계산법 확인",
    description: "계산법이 뜻대로 재는지, 그것을 낸 사람이 아닌 다른 사람이 확인한다.",
    input: {
      metric_def_id: int("계산법 id"),
      op_key: str("재시도 열쇠 — 같은 열쇠로 다시 부르면 처음의 응답을 그대로 돌려주고 다시 쓰지 않는다(호출마다 새로 짓는다)"),
    },
  },
];

/** 기록 도구의 정의 전부. 앱이 얹은 것(addRecordSpecs)은 앱이 뜬 뒤에 들어온다. */
export const RECORD_TOOL_SPECS: readonly RecordToolSpec[] = specs;
const mcpNames = specs.filter((s) => s.face === "mcp").map((s) => s.name);
/** 세션(MCP)에 싣는 기록 도구의 이름 — 에이전트 기록이 꺼진 워크스페이스(기본)에서는 싣지 않는다(record.ts 가 mcp-surface 에 건다). 사람 화면 전용은 여기 없다. */
export const RECORD_MCP_TOOL_NAMES: readonly string[] = mcpNames;

/** 앱의 기록 도구를 얹는다(record.ts addRecordTools). 이미 있는 이름은 건너뛴다. */
export function addRecordSpecs(more: readonly RecordToolSpec[]): void {
  const fresh = more.filter((m) => !specs.some((s) => s.name === m.name));
  specs.push(...fresh);
  mcpNames.push(...fresh.filter((s) => s.face === "mcp").map((s) => s.name));
}
