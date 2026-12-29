// ── 액션 레지스트리(단일 진실원천) — 각 액션의 label + 필요 params 를 데이터로 선언. ──
//  프론트(크론 폼)가 이걸 읽어 드롭다운·파라미터 필드를 동적 생성(하드코딩 syncVis 제거). cron_set 검증도 여기서.
//  R16: 선언(메타)과 디스패치(run)를 한 몸으로 — 새 액션 추가 = actions/ 에 구현 1개 + 여기 1줄(if-체인 없음). 스키마 CHECK 도 갱신.
//  키·label·params 메타는 외부 표면(capabilities/cron.ts 가 노출 — 웹 크론 폼이 소비)이라 직렬화 불변 유지, run 은 JSON.stringify 에서 자연 탈락.
//  액션 구현(actions/*)의 무거운 의존은 각 파일 안 동적 import 그대로 — 이 모듈 정적 로드는 부팅 비용에 무영향.
//  param kind: 'session'(상시 세션 피커) · 'repo'/'system'/'text'(텍스트) · 'textarea' · 'select'(choices 드롭다운)
//   · 'distiller'(#1289 자료 증류기 피커 — [자료 증류기] 섹션에서 등록한 것). 비-필수는 비워도 됨.
import { appJob } from "../apps/builtin-servers.js"; // 앱이 맡은 액션(#6759) — 구현은 앱 서버의 jobs 에 있다
import { runRefreshAll, runRefreshRepo, runRefreshBases } from "./actions/repo-refresh.js";
import { runConnectorSync, runConnectorPush, runWikiPush } from "./actions/connector.js";
import { runWikilinkSweep, runEvalDomainDebt, runEnsureManagedSessions, runPreviewReconcile, runDeriveActivityTouches } from "./actions/maintenance.js";
import { runMapInject, runMapHeadless, runBootstrapInject } from "./actions/map-bootstrap.js";
import { runAgentInject, runAgentHeadless } from "./actions/agent.js";
import { runCanaryJob } from "./actions/canary.js"; // #1657 상류 회귀 탐지
import { runProjectGc } from "./actions/project-gc.js";
import { runAppServerJob } from "./actions/app-server-job.js"; // 앱 v2 #121 앱 정기 작업의 server 갈래
import { runAgentRoutine } from "./actions/agent-routine.js"; // #5827 에이전트의 리듬
import { runMetricMeasure } from "./actions/metric-measure.js"; // #5827 3단계 지표 계산법 실행기
import { runNodeAction } from "./actions/node-action.js"; // #6097 노드 작업(이 릴리스는 스텁)
import { GC_DEFAULTS } from "./actions/project-gc-plan.js";
import { HEADLESS_KEYS } from "../node/headless-harness.js"; // #1884 헤드리스 하네스 선택지(표에서 파생)

//  #6830 kind 'agent' = 에이전트 피커(/api/ui/record/agents). 비우면 기본 에이전트.
//  #6097 kind 'node' = 실행 노드 피커(/api/ui/nodes?usable=1 — 내 노드 ∪ 공유 노드). 비우면 노드 지정 없음(스케줄러가 고른다).
export interface CronActionParam { name: string; label: string; kind: "session" | "repo" | "system" | "text" | "textarea" | "select" | "distiller" | "classifier" | "manager" | "node" | "agent"; choices?: string[]; hint?: string }
export interface CronActionDef { key: string; label: string; params: CronActionParam[]; run: CronActionRun }

export interface CronJob {
  id: string;
  action: string;
  params?: Record<string, unknown>;
  interval_sec: number;
  cron_expr?: string | null;
  version?: number;
  /** 시계에서 실제 점유한 한 차례만 확인한다. 실행 기록에는 넣지 않는다. */
  claimToken?: string;
  run_once?: boolean;
  last_run_at?: string | null;
  updated_at?: string | null; // 마지막 저장 시각 — 시각형 1회성은 그 뒤의 첫 매치에 돈다(#5235 · cron-due.ts).
  created_by?: string | null; // #1058 agent_headless 의 의뢰자 폴백(params.requester 미설정 시).
  // #1675 ④ 서킷 브레이커 — 연속 실패 횟수와 그 잡의 자동 정지 임계(0=끔). 구 DB(컬럼 부재)면 undefined.
  fail_streak?: number | null;
  max_fail_streak?: number | null;
}

// 실행 시그니처 — runJob(engine.ts)이 (job.params ?? {}, job) 를 넘긴다. 헤드리스판 어댑터가 job.id·created_by 를 뽑아 쓴다.
export type CronActionRun = (params: Record<string, unknown>, job: CronJob) => Promise<{ status: string; summary: unknown }>;

/** 증류 잡의 액션 — «지금 돌리면 무엇이 나가나»(cron_run_plan)를 물을 수 있는 것. */
export const DISTILL_ACTIONS: ReadonlySet<string> = new Set(["distill_sources", "distill_sources_headless"]);
/** «지금 수집한 뒤 증류»(org_pipeline_run_now)가 이어서 돌리는 잡의 액션 — 자료 → 지식, 카테고리 붙이기. 그 길은 cron_run_now 의 검사를 지나지 않으므로 다른 잡은 받지 않는다. */
export const PIPELINE_ACTIONS: ReadonlySet<string> = new Set([...DISTILL_ACTIONS, "classify_knowledge", "classify_knowledge_headless"]);

// 헤드리스 실행 하네스(#1884) — 비우면 자동: 의뢰자가 로그인한 하네스 ∩ 헤드리스 가능(둘 이상이면 claude 우선) → claude.
//  종전엔 이 축이 없어 모든 헤드리스 잡이 claude 고정이었고, codex 로만 로그인한 매니지드 테넌트의 파이프라인이 통째로 죽었다.
//  choices 는 tasks.ts HEADLESS 표(헤드리스 규약을 실측한 하네스)에서 파생 — 표에 없는 하네스는 여기 안 보인다.
const HEADLESS_HARNESS_PARAM: CronActionParam = { name: "harness", label: "하네스", kind: "select", choices: ["", ...HEADLESS_KEYS], hint: "비우면 자동(의뢰자가 로그인한 하네스 기준 — 둘 이상이면 claude). 아래 모델·effort 는 claude 에만 적용된다." };
// 헤드리스(claude -p) 실행 모델·추론강도 — claude 하네스 플래그(--model/--effort)와 동일 choices(terminal-sessions.ts HARNESSES).
//  비우면 계정 기본 모델(관리세션의 sonnet/xhigh 같은 설정이 헤드리스엔 전달 안 돼 기본으로 떨어지던 #1101 갭을 메움).
//  런타임 값은 tasks.ts FLAG_WHITELIST 가 **그 하네스의 표**로 한 번 더 검증하므로 여기 choices 가 UI 가드, 그쪽이 실행 가드다
//  (claude 별칭은 codex 표에 없어 codex 실행에선 자연히 탈락 — 그래서 'claude 에만 적용').
const HEADLESS_MODEL_PARAM: CronActionParam = { name: "model", label: "모델 (claude)", kind: "select", choices: ["", "fable", "opus", "sonnet", "haiku"], hint: "헤드리스 claude -p 실행 모델(claude 에만 적용). 비우면 계정 기본. 분류·판단 무거운 배치는 sonnet+ 권장." };
const HEADLESS_EFFORT_PARAM: CronActionParam = { name: "effort", label: "effort(추론 강도, claude)", kind: "select", choices: ["", "low", "medium", "high", "xhigh", "max"], hint: "claude 에만 적용. 비우면 기본. 분류·부트스트랩 등 판단 무거운 배치는 high+ 권장." };
export const CRON_ACTIONS: CronActionDef[] = [
  { key: "refresh_all", label: "전 repo is 신선화", params: [], run: runRefreshAll },
  { key: "refresh_repo", label: "한 repo is 신선화", params: [{ name: "repo", label: "repo", kind: "repo", hint: "context-ontology" }], run: runRefreshRepo },
  { key: "refresh_bases", label: "작업 base 레포 확보·최신화 (워크트리 원본)", params: [], run: runRefreshBases },
  { key: "connector_sync", label: "커넥터 sync (외부→우리)", params: [{ name: "system", label: "커넥터 system", kind: "system", hint: "비우면 active 전체" }], run: runConnectorSync },
  { key: "connector_push", label: "커넥터 push (우리→외부)", params: [{ name: "system", label: "커넥터 system", kind: "system", hint: "비우면 active 전체(run-push 는 clickup 전용)" }], run: runConnectorPush },
  // #976 위키 아웃바운드 — 등록 노션 feed_target(카테고리 N:M 매핑)로 정본 지식을 피드 카드로 투영. connector_push(프로젝트)의 위키판. 옵트인(매핑 없으면 무동작).
  { key: "wiki_push", label: "위키 push (산출 지식 → 노션 피드)", params: [], run: runWikiPush },
  { key: "eval_domain_debt", label: "도메인 부채 평가", params: [], run: runEvalDomainDebt },
  //  ⚠ 이 액션의 크론 행이 있는 DB 에서는 이 액션을 모르는 이전 릴리스가 부팅하지 못한다(org_cron_action_chk 를 다시 걸다 실패).
  //   이전 릴리스로 돌아갈 때는 이 크론 행을 먼저 지운다.
  { key: "derive_activity_touches", label: "작업 기록 커밋 → 코드 단위 연결(activity_touch) 유도", params: [], run: runDeriveActivityTouches },
  // #1419 T5 관리기 — 쌓인 지식을 계속 옳게 유지(분류 어긋남·아웃데이티드·모순·지식↔코드).
  //  결정적 종류(어긋남·아웃데이티드)는 이 틱 안에서 끝나고(LLM 비용 0), 판단이 필요한 종류만 배치로 나간다.
  { key: "run_managers", label: "관리기 실행 (지식 유지보수 — 어긋남·아웃데이티드·모순·코드괴리)", params: [
    { name: "manager", label: "관리기 (선택)", kind: "manager", hint: "[수집 · 증류 ▸ 점검 설정]에서 등록한 관리기. 비우면 **켜진 관리기 전부**를 순서대로 실행." },
    { name: "requester", label: "의뢰자 (멤버 id/이메일)", kind: "text", hint: "모순·코드괴리 판정에만 필요(그 멤버의 AI 계정으로 실행·과금). 어긋남·아웃데이티드만 쓰면 비워도 된다." },
    HEADLESS_HARNESS_PARAM, HEADLESS_MODEL_PARAM, HEADLESS_EFFORT_PARAM,
  ], run: appJob("run_managers") },
  // #907 본문 [[위키링크]] → 지식 엣지 수렴. 저장 시 그 문서는 이미 수렴하니 이 잡의 값어치는 **시간이 푸는 것들**이다:
  //  붕 뜬 링크의 대상이 나중에 생기거나(그때 저장을 다시 하지 않는다), 대상이 지워졌다 되살아나거나, 저장 중
  //  best-effort 로 흘린 실패를 되잡는다. 전수 재계산(수렴형)이라 몇 번을 돌려도 같은 결과다.
  { key: "wikilink_sweep", label: "지식 본문 [[위키링크]] → 엣지 수렴", params: [], run: runWikilinkSweep },
  // #1657 상류 회귀 자동탐지 — 실자격으로 실호출하고 응답 내용을 단언한다(스키마 diff 로는 이 계열 고장을 못 잡는다).
  //  ⚠ 잡 생성자의 자격으로 상류에 실제 요청이 나간다 — 라이블리 카나리 계정으로 만들 것.
  { key: "run_canary", label: "상류 회귀 탐지(카나리) 1회전 — 커넥터가 조용히 막혔는지", params: [], run: runCanaryJob },
  { key: "map_unmapped", label: "미매핑 코드 LLM 분류 (세션 주입)", params: [{ name: "session", label: "타깃 상시 세션", kind: "session", hint: "‘상시 세션’ 탭에서 등록한 관리 세션. 죽어도 재생성·현재 세션으로 자동 해소." }], run: runMapInject },
  // #1061 map_unmapped 의 헤드리스판 — 상시세션 대신 매 배치 새 claude -p(fresh 컨텍스트)로 분류(관성 없음). agent_headless 파이프라인 재사용. 인박스 있을 때만 접수.
  { key: "map_unmapped_headless", label: "미매핑 코드 LLM 분류 (헤드리스 — 매 배치 새 세션)", params: [
    { name: "repo", label: "repo", kind: "repo", hint: "분류 대상 레포(비우면 context-ontology). 지정 레포의 base clone→worktree 를 작업 cwd 로 자동 준비 → 코드를 Read/Grep 할 수 있다." },
    { name: "requester", label: "의뢰자 (멤버 id/이메일)", kind: "text", hint: "헤드리스 실행 신원·과금 귀속(그 멤버의 클로드 로그인/프로필). 비우면 잡 생성자(created_by)." },
    { name: "prompt", label: "프롬프트 (선택 오버라이드)", kind: "textarea", hint: "비우면 기본 분류 프롬프트. 인박스 비면 접수 안 함." },
    HEADLESS_HARNESS_PARAM, HEADLESS_MODEL_PARAM, HEADLESS_EFFORT_PARAM,
  ], run: (p, job) => runMapHeadless(p, job.id, job.created_by ?? null) },
  // #982 미분류 지식 분류 — map_unmapped 의 지식판. 카테고리 0건 지식(노션 미러 등)을 상시세션에 주입해 분류. 인박스 있을 때만 주입.
  //  #4194 — 사람에겐 «분류기» 가 아니라 증류기의 **카테고리 붙이기 레인**이다(증류 = 지식을 완성시킨다). 액션 키·잡 id 는
  //   그대로 둔다 — 컨트롤플레인이 새 테넌트마다 이 키로 잡을 심고(lvly-cloud provisioner), 옛 이미지로 롤백해도 행이 유효해야 한다.
  { key: "classify_knowledge", label: "증류 — 카테고리 붙이기 (세션 주입)", params: [{ name: "session", label: "타깃 상시 세션", kind: "session", hint: "‘상시 세션’ 탭에서 등록한 관리 세션(map_unmapped 와 공용 가능)." }], run: appJob("classify_knowledge") },
  // #1061 classify_knowledge 의 헤드리스판 — 상시세션 관성(옛 should 로 판단 — classify-knowledge-stale-session-inertia)을 매 배치 fresh 컨텍스트로 근본 회피. 인박스 있을 때만 접수.
  { key: "classify_knowledge_headless", label: "증류 — 카테고리 붙이기 (헤드리스 — 매 배치 새 세션)", params: [
    { name: "classifier", label: "카테고리 붙이기 업무 (선택)", kind: "classifier", hint: "[수집 · 증류 ▸ 증류 업무 설정 ▸ 카테고리 붙이기]에서 만든 업무. 비우면 **켜진 것 전부**를 각각 접수(병렬). 켜진 것이 하나도 없으면 미분류 지식 전부를 기본 기준 하나로 본다." },
    { name: "requester", label: "의뢰자 (멤버 id/이메일)", kind: "text", hint: "헤드리스 실행 신원·과금 귀속(그 멤버의 클로드 로그인/프로필). 비우면 잡 생성자(created_by)." },
    { name: "prompt", label: "프롬프트 (선택 오버라이드)", kind: "textarea", hint: "비우면 기본 분류 프롬프트(관성 대응 — 매 배치 should 재조회·근거 인용 강제 포함). 인박스 비면 접수 안 함." },
    HEADLESS_HARNESS_PARAM, HEADLESS_MODEL_PARAM, HEADLESS_EFFORT_PARAM,
  ], run: appJob("classify_knowledge_headless") },
  // 최초 is 부트스트랩 — 결정론 사실(dm scan)을 파일로 뽑고 runbook-bootstrap-domains 를 세션에 주입(map_unmapped 동형). 유닛 0 인 신규 레포 콜드스타트용.
  { key: "bootstrap_is", label: "레포 is 최초 부트스트랩 (세션 주입)", params: [
    { name: "repo", label: "repo", kind: "repo", hint: "부트스트랩할 레포 — 클론이 있어야 함(먼저 refresh_repo/refresh_all 로 clone)." },
    { name: "session", label: "타깃 상시 세션", kind: "session", hint: "부트스트랩 수행 관리 세션 — runbook-bootstrap-domains 따라 사실 grep→유닛/매핑 판단→domainmap_ingest 로 기록." },
  ], run: runBootstrapInject },
  // 자료 distill(#541) — 미증류 source(slack/gmail 등 raw)를 상시세션 LLM 이 지식으로 자동증류. 미증류 자료 있을 때만 주입.
  //  #1289 증류기 연동: distiller 를 고르면 그 증류기의 스코프·기준·형식으로, 비우면 잔량 있는 최우선 증류기 하나를
  //  자동 선택(세션은 한 번에 한 작업이라 N개 동시 주입은 쌓이기만 한다). 증류기가 0개면 구 전역 동작으로 폴백.
  { key: "distill_sources", label: "증류 — 자료 → 지식 (세션 주입)", params: [
    { name: "session", label: "타깃 상시 세션", kind: "session", hint: "distill 을 수행할 관리 세션 — 자료(source)를 읽어 지식으로 증류(knowledge_save+source_link)." },
    { name: "distiller", label: "증류 업무 (선택)", kind: "distiller", hint: "[수집 · 증류 ▸ 증류 업무 설정]에서 만든 증류 업무(자료 → 지식). 비우면 잔량이 있는 최우선 증류 업무를 매 틱 하나씩 자동 선택." },
    { name: "prompt", label: "프롬프트 (선택 오버라이드)", kind: "textarea", hint: "비우면 증류 업무 설정(기준·형식)으로 조립된 프롬프트. 직접 쓰면 기준·형식 문구만 이걸로 갈리고, 대상 자료 지정(이 증류 업무 몫의 id 목록)은 서버가 앞에 유지한다 — 커스텀 프롬프트가 스코프 해제가 되지 않게." },
  ], run: appJob("distill_sources") },
  // #1289 distill_sources 의 헤드리스판 — 매 배치 새 claude -p(fresh 컨텍스트). 증류기별로 **각각** 접수해 병렬로 돈다
  //  (세션판과 달리 한 세션에 쌓이지 않는다). 프로젝트 #1289 의 기본 운전 모드.
  { key: "distill_sources_headless", label: "증류 — 자료 → 지식 (헤드리스 — 증류 업무별 매 배치 새 세션)", params: [
    { name: "distiller", label: "증류 업무 (선택)", kind: "distiller", hint: "비우면 **켜진 증류 업무 전부**를 각각 접수(병렬). 하나만 고르면 그것만." },
    { name: "node", label: "실행 노드 (선택)", kind: "text", hint: "비우면 스케줄러가 램 여유가 큰 노드를 고른다(중앙 후순위). 'central' = 게이트웨이 박스에서, 또는 특정 노드 id. 그 노드가 꺼져 있으면 배치가 큐에 대기한다." },
    { name: "requester", label: "의뢰자 (멤버 id/이메일)", kind: "text", hint: "헤드리스 실행 신원·과금 귀속(그 멤버의 클로드 로그인/프로필). 비우면 증류 업무 설정값 → 잡 생성자(created_by)." },
    { name: "prompt", label: "프롬프트 (선택 오버라이드)", kind: "textarea", hint: "비우면 증류 업무 설정으로 조립. 직접 쓰면 기준·형식만 갈린다 — 대상 자료 지정(스코프)은 서버가 앞에 붙여 유지한다." },
    HEADLESS_HARNESS_PARAM, HEADLESS_MODEL_PARAM, HEADLESS_EFFORT_PARAM,
  ], run: appJob("distill_sources_headless") },
  // 일반 에이전트 태스크 — (세션=환경·맥락·계정) × (프롬프트=작업)으로 잡마다 임의 작업. recurring 에이전트 잡을 코드 없이 데이터로.
  { key: "agent_inject", label: "에이전트 태스크 (상시 세션에 프롬프트 주입)", params: [
    { name: "session", label: "타깃 상시 세션", kind: "session", hint: "작업을 수행할 관리 세션 — 그 세션의 워크스페이스 맥락·계정(클로드 로그인)이 작업 환경을 정한다." },
    { name: "prompt", label: "프롬프트 (작업 지시)", kind: "textarea", hint: "이 세션에 주입할 작업. 세션 워크스페이스 + lively MCP 로 수행. (개행은 주입 시 공백으로 합쳐짐 — 한 단락 권장.)" },
  ], run: runAgentInject },
  // #1058 agent_inject 의 헤드리스판 — 상시세션에 주입하는 대신 매 실행 새 `claude -p` one-shot(빈 컨텍스트)을 위탁(delegate)
  //  파이프라인으로 배치·실행한다. 상시세션의 컨텍스트 관성(옛 should 로 판단 — classify-knowledge-stale-session-inertia)이 없어
  //  분류·재판단류 배치에 정합. 과금은 구독 크레딧(F5 실측 2026-07-15 — claude -p 가 공유 ~/.claude OAuth 로 실행, 별도 API 과금 아님).
  { key: "agent_headless", label: "에이전트 태스크 (헤드리스 claude -p — 매 실행 새 세션)", params: [
    { name: "prompt", label: "프롬프트 (작업 지시)", kind: "textarea", hint: "매 실행 새 헤드리스 세션(빈 컨텍스트)에서 lively MCP 로 수행. 상시세션 주입과 달리 관성이 없어 매번 최신 SoT 를 다시 읽는다(개행 허용 — 파일로 전달)." },
    { name: "requester", label: "의뢰자 (멤버 id/이메일)", kind: "text", hint: "이 헤드리스 실행의 신원·과금 귀속(그 멤버의 클로드 로그인/프로필). 비우면 워크스페이스 실행 멤버 → 잡 생성자. 실행 노드를 고르면 서버가 정한다(개인 컴퓨터 = 그 주인 · 공유 노드 = 비우면 저장한 사람)." },
    { name: "repo", label: "레포 (선택)", kind: "repo", hint: "지정하면 공유 base clone→worktree 를 자동 준비해 작업 cwd 로 삼는다(프롬프트에 클론 지시 불필요). 비우면 빈 워크스페이스." },
    { name: "node", label: "실행 노드 (선택)", kind: "node", hint: "이 컴퓨터에서 돌린다. 내 컴퓨터는 나만 걸 수 있고 내 이름으로 돈다 · 공유 노드는 내 Claude 셋업토큰이 있어야 한다(주인 제외). 노드를 고르면 하네스를 그 노드가 띄울 수 있는 것으로 꼭 고른다. 비우면 스케줄러가 고른다." },
    { name: "agent_key", label: "맡을 에이전트 (선택)", kind: "agent", hint: "이 에이전트로 일한다 — 맡은 역할과 일하는 방식을 싣고, 그 에이전트에 할당된 AI 계정부터 쓰고, 실행이 그 에이전트의 화면에 남는다. 그 에이전트를 멈추면 이 잡도 쉰다. 그 에이전트에게 일을 맡길 수 있는 사람만 정한다. 비우면 기본 에이전트." },
    HEADLESS_HARNESS_PARAM, HEADLESS_MODEL_PARAM, HEADLESS_EFFORT_PARAM,
    { name: "timeout_min", label: "시간 상한 (분)", kind: "text", hint: "한 번의 실행이 이 시간을 넘으면 멈추고 실패로 적는다. 1~360. 기본 60." },
  ], run: (p, job) => runAgentHeadless(p, job.id, job.created_by ?? null, job) },
  // 세션 첫 지시로 자동 생성된 프로젝트 중 방치된 것을 닫거나(기록 있음 · 초안에서 풀림) 닫고 휴지통에 넣는다(남긴 것 없는 초안·기계 이름). 기본은 report(쓰기 0).
  //  판정은 actions/project-gc-plan.ts, 기록·손길의 정의는 actions/project-gc.ts CANDIDATE_SQL.
  { key: "project_gc", label: "자동 생성 프로젝트 정리 (방치·장기 미활동)", params: [
    { name: "mode", label: "모드", kind: "select", choices: ["report", "on"], hint: "report = 후보 수와 앞 id 만 요약(쓰기 0, 기본) · on = 실제로 닫고 휴지통에 넣는다. on 이 아니면 report." },
    { name: "empty_days", label: "기록 없는 프로젝트 기준(일)", kind: "text", hint: `아직 초안이고 기록(지식·작업 기록·연결·댓글·체크리스트·첨부·시간 기록·대화·팀원·하위 여럿·세션이 만든 파일·일부러 만든 태스크)이 없는 프로젝트에 손길이 이만큼 없으면 정리. 기계 이름이면 닫고 휴지통, 다듬은 이름이면 닫기만. 닫아도 초안은 풀리지 않는다(만든 사람과 팀원만 본다). 기본 ${GC_DEFAULTS.emptyDays}.` },
    { name: "idle_days", label: "기록 있는 프로젝트 기준(일)", kind: "text", hint: `기록이 있거나 초안에서 풀린 프로젝트에 손길이 이만큼 없으면 닫는다(휴지통 아님). 기본 ${GC_DEFAULTS.idleDays}.` },
    { name: "batch_trash", label: "회차당 휴지통 상한", kind: "text", hint: `기본 ${GC_DEFAULTS.batchTrash}.` },
    { name: "batch_close", label: "회차당 닫기 상한", kind: "text", hint: `기본 ${GC_DEFAULTS.batchClose}.` },
    { name: "batch_children", label: "회차당 하위 태스크 닫기 상한", kind: "text", hint: `기본 ${GC_DEFAULTS.batchChildren}. 모자라면 그 프로젝트는 다음 회차로 넘긴다(회차 첫 프로젝트는 상한보다 많아도 처리).` },
    { name: "cap", label: "단계별 후보 상한", kind: "text", hint: `한 단계의 후보가 이보다 많으면 그 단계는 멈추고 요약에 halted 로 남기며 운영 경보를 보낸다(기준값 오입력 방지). 기본 ${GC_DEFAULTS.cap}.` },
  ], run: runProjectGc },
  { key: "ensure_managed_sessions", label: "상시 세션 keep-alive", params: [], run: runEnsureManagedSessions },
  // 앱 v2 #121 — 앱 매니페스트 jobs[].run.kind "server" 가 까는 잡(앱 설치만 만든다 · id = app:<앱>:<key>). 정한 때에 앱 서버 라우트를 백그라운드 작업으로 부른다.
  //  누구로 도나 · 표시 · skipped/error 가름은 actions/app-server-job.ts 머리말. run_as 는 org_app_job_set 으로 정한다(재설치가 덮지 않는다).
  { key: "app_server_job", label: "앱 정기 작업 (앱 서버 라우트 — 앱 설치가 깐다)", params: [
    { name: "app_id", label: "앱", kind: "text", hint: "앱 설치가 채운다." },
    { name: "route", label: "앱 라우트", kind: "text", hint: "앱 설치가 채운다(매니페스트 jobs[].run.route)." },
    { name: "run_as", label: "누구로 (구성원 id)", kind: "text", hint: "비우면 앱 책임자 → 설치한 사람 → 잡을 만든 사람. org_app_job_set 으로 정한다." },
  ], run: runAppServerJob },
  // #5827 에이전트의 리듬 — 에이전트 기록 agent.routines 한 줄(행은 에이전트 변경안의 반영만 만든다 · id agent:<key>:<리듬>). 책임자 이름으로 그 에이전트의 실행을 띄운다.
  //  누구로 도나 · skipped/error 가름은 actions/agent-routine.ts 머리말. 시각 · 할 일은 「에이전트」 화면의 설정에서 바꾼다.
  { key: "agent_routine", label: "에이전트의 리듬 (「에이전트」 화면의 설정이 깐다)", params: [
    { name: "agent_key", label: "에이전트", kind: "text", hint: "리듬 설정이 채운다." },
    { name: "routine", label: "리듬", kind: "text", hint: "리듬 설정이 채운다." },
  ], run: runAgentRoutine },
  // #5827 3단계 — 시스템이 재는 지표의 계산법을 정해진 때 돌린다. 행은 지표 계산법이 연다(id record:metric_measure — cron_set 은 이 액션을 받지 않는다).
  { key: "metric_measure", label: "지표 계산법 실행 (지표 계산법이 깐다)", params: [], run: runMetricMeasure },
  // #6097 노드 작업 — 노드에서 도는 등록 작업(첫 작업 저장소 정리). 행은 노드 화면만 만든다(id nodeact-* · cron_set 은 거절).
  //  판정·큐 적재는 actions/node-action.ts, 노드 배정은 task-scheduler(exec_profile='action').
  { key: "node_action", label: "노드 작업 (노드 화면이 깐다)", params: [
    { name: "node", label: "노드", kind: "text", hint: "노드 화면이 채운다." },
    { name: "action_key", label: "작업", kind: "text", hint: "노드 화면이 채운다." },
  ], run: (p, job) => runNodeAction(p, job) },
  // #1036 프리뷰 환경 — 유휴 TTL 회수 + auto 트리거 stage 재-merge(작업 브랜치 갱신 반영). 정지된 건 안 켬(온디맨드).
  { key: "preview_reconcile", label: "프리뷰 환경 reconcile (유휴 회수 + auto stage 재-merge)", params: [], run: runPreviewReconcile },
];
export const CRON_ACTION_KEYS: string[] = CRON_ACTIONS.map((a) => a.key);
