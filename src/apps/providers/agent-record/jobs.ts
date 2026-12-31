import { type JobSpec, HEADLESS_HARNESS_PARAM, HEADLESS_MODEL_PARAM, HEADLESS_EFFORT_PARAM, lazy } from "../job.js";

export const jobs: JobSpec[] = [
  // 일반 에이전트 태스크 — (세션=환경·맥락·계정) × (프롬프트=작업)으로 잡마다 임의 작업. recurring 에이전트 잡을 코드 없이 데이터로.
  { key: "agent_inject", order:190, label: "에이전트 태스크 (상시 세션에 프롬프트 주입)", params: [
    { name: "session", label: "타깃 상시 세션", kind: "session", hint: "작업을 수행할 관리 세션 — 그 세션의 워크스페이스 맥락·계정(클로드 로그인)이 작업 환경을 정한다." },
    { name: "prompt", label: "프롬프트 (작업 지시)", kind: "textarea", hint: "이 세션에 주입할 작업. 세션 워크스페이스 + lively MCP 로 수행. (개행은 주입 시 공백으로 합쳐짐 — 한 단락 권장.)" },
  ], run: lazy(() => import("../../../scheduler/actions/agent.js").then(m=>m.runAgentInject)) },
  // #1058 agent_inject 의 헤드리스판 — 상시세션에 주입하는 대신 매 실행 새 `claude -p` one-shot(빈 컨텍스트)을 위탁(delegate)
  //  파이프라인으로 배치·실행한다. 상시세션의 컨텍스트 관성(옛 should 로 판단 — classify-knowledge-stale-session-inertia)이 없어
  //  분류·재판단류 배치에 정합. 과금은 구독 크레딧(F5 실측 2026-07-15 — claude -p 가 공유 ~/.claude OAuth 로 실행, 별도 API 과금 아님).
  { key: "agent_headless", order:200, label: "에이전트 태스크 (헤드리스 claude -p — 매 실행 새 세션)", params: [
    { name: "prompt", label: "프롬프트 (작업 지시)", kind: "textarea", hint: "매 실행 새 헤드리스 세션(빈 컨텍스트)에서 lively MCP 로 수행. 상시세션 주입과 달리 관성이 없어 매번 최신 SoT 를 다시 읽는다(개행 허용 — 파일로 전달)." },
    { name: "requester", label: "의뢰자 (멤버 id/이메일)", kind: "text", hint: "이 헤드리스 실행의 신원·과금 귀속(그 멤버의 클로드 로그인/프로필). 비우면 워크스페이스 실행 멤버 → 잡 생성자. 실행 노드를 고르면 서버가 정한다(개인 컴퓨터 = 그 주인 · 공유 노드 = 비우면 저장한 사람)." },
    { name: "repo", label: "레포 (선택)", kind: "repo", hint: "지정하면 공유 base clone→worktree 를 자동 준비해 작업 cwd 로 삼는다(프롬프트에 클론 지시 불필요). 비우면 빈 워크스페이스." },
    { name: "node", label: "실행 노드 (선택)", kind: "node", hint: "이 컴퓨터에서 돌린다. 내 컴퓨터는 나만 걸 수 있고 내 이름으로 돈다 · 공유 노드는 내 Claude 셋업토큰이 있어야 한다(주인 제외). 노드를 고르면 하네스를 그 노드가 띄울 수 있는 것으로 꼭 고른다. 비우면 스케줄러가 고른다." },
    { name: "agent_key", label: "맡을 에이전트 (선택)", kind: "agent", hint: "이 에이전트로 일한다 — 맡은 역할과 일하는 방식을 싣고, 그 에이전트에 할당된 AI 계정부터 쓰고, 실행이 그 에이전트의 화면에 남는다. 그 에이전트를 멈추면 이 잡도 쉰다. 그 에이전트에게 일을 맡길 수 있는 사람만 정한다. 비우면 기본 에이전트." },
    HEADLESS_HARNESS_PARAM, HEADLESS_MODEL_PARAM, HEADLESS_EFFORT_PARAM,
    { name: "timeout_min", label: "시간 상한 (분)", kind: "text", hint: "한 번의 실행이 이 시간을 넘으면 멈추고 실패로 적는다. 1~360. 기본 60." },
    { name: "active_window", label: "실행 기간", kind: "window", hint: "이 기간에만 정해진 때에 실행한다." },
    { name: "exceptions", label: "실행 제외일", kind: "dates", hint: "조직 시간대로 이 날짜에는 실행하지 않는다." },
    { name: "daily_limit", label: "하루 상한 (회)", kind: "text", hint: "최근 24시간에 이만큼 실행했으면 다음 차례를 건너뛴다. 1~300. 비우면 제한 없음." },
  ], run: async (p,job) => (await import("../../../scheduler/actions/agent.js")).runAgentHeadless(p, job.id, job.created_by ?? null, job) },
  { key: "ensure_managed_sessions", order:220, label: "상시 세션 keep-alive", system:{ids:["keepalive-managed-sessions"]}, seeds:[
    { id:"keepalive-managed-sessions", on:"boot", label:"상시 세션 keep-alive", interval_sec:120, enabled:true,
      note:"enabled 상시 세션(org_managed_session)의 tmux 세션을 보장 — 죽었으면 격리 워크스페이스에 재생성. 등록된 상시 세션 없으면 no-op." },
  ], params: [], run: lazy(() => import("../../../scheduler/actions/maintenance.js").then(m=>m.runEnsureManagedSessions)) },
  // #5827 에이전트의 리듬 — 에이전트 기록 agent.routines 한 줄(행은 에이전트 변경안의 반영만 만든다 · id agent:<key>:<리듬>). 책임자 이름으로 그 에이전트의 실행을 띄운다.
  //  누구로 도나 · skipped/error 가름은 actions/agent-routine.ts 머리말. 시각 · 할 일은 「에이전트」 화면의 설정에서 바꾼다.
  { key: "agent_routine", order:240, claim:true, talk:({id,params:p})=>typeof p?.agent_key==="string" && typeof p.routine==="string" && id===`agent:${p.agent_key}:${p.routine}` ? {agent:p.agent_key,routine:p.routine} : null, reserved:"agent_routine 은 에이전트의 업무 일정입니다. 에이전트 화면에서 바꿔 주세요.", label: "에이전트 업무 일정", params: [
    { name: "agent_key", label: "에이전트", kind: "text", hint: "리듬 설정이 채운다." },
    { name: "routine", label: "리듬", kind: "text", hint: "리듬 설정이 채운다." },
  ], run: lazy(() => import("../../../scheduler/actions/agent-routine.js").then(m=>m.runAgentRoutine)) },
  // #5827 3단계 — 시스템이 재는 지표의 계산법을 정해진 때 돌린다. 행은 지표 계산법이 연다(id record:metric_measure — cron_set 은 이 액션을 받지 않는다).
  { key: "metric_measure", order:250, reserved:"metric_measure 는 지표 계산법이 만드는 잡입니다 — 시스템이 재는 계산법을 정하면 저절로 깔립니다", label: "지표 계산법 실행 (지표 계산법이 깐다)", params: [], run: lazy(() => import("../../../scheduler/actions/metric-measure.js").then(m=>m.runMetricMeasure)) },
];
