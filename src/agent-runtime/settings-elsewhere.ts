// 실행 설정의 저장 요청(run_settings_set · agent_define · agent_duty_set · agent_trigger_set · session_create · session_assets_set · run_say)으로
// 바꾸지 않는 항목. 무엇이 정하는지와 바꾸는 곳을 적는다. 바꾸는 곳이 있는 항목은 요청 이름과 넣을 자리를 준다(등록부에 없으면 시험이 실패한다).
import type { SettingKey } from "./setting-fields.js";

/** other = 다른 기능에서 바꾼다 · server = 실행할 때 서버가 정하며 바꿀 수 없다 · unsupported = 아직 지원하지 않는다 */
export type ElsewhereState = "other" | "server" | "unsupported";
export interface Elsewhere { state: ElsewhereState; by: string; how: string; change?: ReadonlyArray<{ operation: string; path: string }> }

const other = (by: string, how: string, ...at: string[]): Elsewhere => ({ state: "other", by, how,
  ...(at.length ? { change: at.map(s => { const i = s.indexOf("."); return { operation: s.slice(0, i), path: s.slice(i + 1) }; }) } : {}) });
const server = (by: string, how: string): Elsewhere => ({ state: "server", by, how });
const missing = (by: string, how: string): Elsewhere => ({ state: "unsupported", by, how });

export const ELSEWHERE = {
  // 언제
  startAt: other("일정 계산", "한 번만 실행하는 예약을 만들어 시각을 정합니다.", "cron_set.run_once"),
  catchUp: server("일정 계산", "놓친 차례가 여러 번이어도 한 번만 실행하고 다음 차례로 넘어갑니다."),
  overlap: server("업무 중복 검사", "앞선 실행이 끝나지 않았으면 이번 예약을 건너뜁니다."),
  // 어디서
  placement: other("실행 자리 배정", "실행할 컴퓨터를 정하면 그 컴퓨터에서, 정하지 않으면 웍스에서 실행합니다.", "agent_define.node", "agent_duty_set.patch.execution.node", "session_create.node"),
  nodes: other("실행 자리 배정", "웍스가 함께 쓰는 컴퓨터와 책임자의 컴퓨터만 사용합니다. 함께 쓸 컴퓨터는 관리자가 컴퓨터 화면에서 정합니다. 자료 보관 지역은 고를 수 없습니다."),
  isolation: server("실행 자리 배정", "웍스에서는 격리된 자리에서, 지정한 컴퓨터에서는 그 컴퓨터에서 실행합니다."),
  workspaceMode: server("실행 환경 판정", "요청한 사람과 답하는 자리의 공개 범위에 맞는 작업 폴더를 씁니다."),
  autoScale: missing("실행 자리 배정", "자원을 자동으로 늘리거나 줄이는 설정은 아직 없습니다."),
  cpu: other("실행 자리 배정", "위탁은 요청할 때 정하고, 열린 대화는 실행 중에 늘리거나 줄입니다. 업무에는 정할 수 없습니다.", "delegate_run.need_cpu", "session_resources.cpus"),
  memoryMb: other("실행 자리 배정", "위탁은 요청할 때 정하고, 열린 대화는 실행 중에 늘리거나 줄입니다. 업무는 자원별 최대 허용량에서 정합니다.", "delegate_run.need_ram_mb", "session_resources.memMb"),
  storage: other("실행 자리 배정", "위탁을 요청할 때 저장공간을 정합니다. 가속기는 고를 수 없습니다.", "delegate_run.need_disk_mb"),
  fallback: missing("실행 자리 전환", "대신 쓸 실행 도구나 컴퓨터의 순서를 정하는 설정은 아직 없습니다. AI 계정의 순서는 AI 계정에서 정합니다."),
  // 누가
  defaultAgent: other("담당 확인", "관리자가 에이전트의 공통 설정에서 고릅니다. 이미 연 대화는 지금 담당이 계속 맡고, Claude Code와 Codex 대화는 다시 열 때 새 담당이 문답을 이어받습니다.", "agent_default.agent"),
  owner: other("담당 이관", "맡은 업무를 다른 에이전트에게 넘길 때 바뀝니다.", "agent_handover.successor"),
  accounts: other("AI 사용 계정 배정", "AI 계정에서 순서를 정하고 에이전트에 할당합니다.", "ai_account_order.ids", "ai_account_assign.agent"),
  account: other("AI 사용 계정 배정", "AI 계정에서 에이전트에 할당합니다. 업무마다 다른 계정을 고를 수는 없습니다.", "ai_account_assign.agent"),
  failover: other("AI 사용 계정 배정", "한도나 로그인 때문에 멈추면 AI 계정에서 정한 순서대로 다음 계정을 씁니다.", "ai_account_order.ids"),
  identity: server("신원 판정", "사람이 연 대화는 그 사람으로, 에이전트의 업무는 그 에이전트로 실행합니다."),
  consent: other("본인 동의 검사", "본인이 에이전트의 접근 요청을 허용하거나 거절합니다.", "agent_access_decide.choice", "agent_personal_use_set.on"),
  messenger: other("메신저 연결", "슬랙 연결에서 봇을 정합니다.", "org_bridge_set.bot_token_ref"),
  external: other("권한 판정", "슬랙 연결의 에이전트별 호출 규칙에서 관리자가 정합니다.", "org_bridge_set.agent_routes"),
  billing: other("AI 사용 계정 배정", "실행에 쓴 AI 계정의 사용량으로 남습니다. 에이전트가 쓸 계정은 AI 계정에서 할당합니다.", "ai_account_assign.agent"),
  delegation: other("권한 판정", "본인이 접근 요청을 허용할 때 범위와 기간을 고릅니다.", "agent_access_decide.choice"),
  // 무엇을
  productGuide: server("시작 안내문 조립", "제품이 제공하는 사용법과 권한 안내입니다."),
  guidance: other("시작 안내문 조립", "안내문마다 받을 구성원과 에이전트를 정합니다.", "org_harness_rule_set.rule"),
  inputSchema: missing("업무 접수", "업무마다 입력 형식을 정하는 설정은 아직 없습니다. 앱이 보내는 사건의 입력 형식은 그 앱이 정합니다."),
  attachments: other("요청 전달", "대화 입력창에서 파일을 붙입니다."),
  rules: other("규칙 불러오기", "팀과 프로젝트, 개인 규칙의 원문에서 고칩니다. 볼 수 있는 규칙만 불러옵니다."),
  recall: other("관련 기억 조회", "웍스의 자동 소환 설정을 따릅니다. 볼 수 있는 자료만 찾습니다.", "org_recall_v2_set.mode"),
  pins: other("고정 기억 조회", "에이전트가 자기 기억을 고정하거나 해제합니다.", "agent_memory_pin.pinned"),
  contextBudget: server("안내문 분량 검사", "실행 도구가 받을 수 있는 분량에 맞춥니다."),
  continuation: other("대화 연결", "업무와 호출은 세션을 묶는 기준에서 정합니다. 사람의 대화는 이어 보낼 대화를 고릅니다.", "agent_duty_set.patch.execution.groupBy", "agent_trigger_set.patch.execution.groupBy", "run_say.ref"),
  sessionRef: other("대화 연결", "이어 보낼 대화를 고릅니다.", "run_say.ref"),
  thread: server("대화 연결", "요청이 온 원글에 답합니다."),
  keepThread: server("대화 연결", "같은 원글에서 온 요청은 같은 대화로 이어집니다."),
  history: missing("대화 연결", "이전 대화를 어디까지 쓸지 고르는 설정은 아직 없습니다. 지금 볼 수 있는 기록만 이어 씁니다."),
  idleTimeout: other("대화 정리", "웍스의 세션 정리 기준을 따릅니다.", "org_runtime_update.session_reclaim_policy"),
  restore: server("대화 연결", "이어 쓸 기록을 확인하고, 복원 결과를 실행 기록에 남깁니다."),
  // 어떻게
  assetPolicy: other("자산 배정", "자산마다 받을 구성원과 에이전트, 켬과 끔을 정합니다.", "org_harness_rule_set.rule", "org_asset_pref_set.state"),
  guards: server("자산 배정", "보호 훅은 서버가 붙이며 끌 수 없습니다."),
  catalog: other("자산 배정", "스킬과 훅, 명령의 원본을 등록하거나 고칩니다.", "org_harness_asset_upsert.id"),
  shell: server("실행 환경 판정", "구성원이 맡긴 일과 에이전트 자신의 업무에서만 켭니다. 읽기 전용이면 끕니다."),
  access: other("권한 판정", "구성원의 권한과 자료마다 정한 공개 범위를 부를 때마다 확인합니다. 에이전트가 쓸 도구는 에이전트 설정에서 정합니다.", "agent_define.tools"),
  recipients: other("권한 판정", "요청이 온 자리에만 답합니다. 슬랙에서 응답할 채널은 관리자가 정합니다.", "org_bridge_set.agent_routes"),
  credentials: other("권한 판정", "연결 자격은 웍스의 연결 설정에서, 에이전트의 저장소 자격은 에이전트에서 등록합니다.", "org_credential_set.secret", "agent_git_credential_set.agent"),
  selfManagement: server("권한 판정", "에이전트는 자기 업무와 호출 규칙만 바꿀 수 있습니다. 사람이 멈춘 것을 다시 켜려면 승인이 필요합니다."),
  approval: server("권한 판정", "바꾸는 내용에 따라 승인이 필요한지 판정합니다."),
  calls: missing("도구 호출 검사", "도구나 모델을 부르는 횟수를 제한하는 설정은 아직 없습니다."),
  children: missing("위탁 접수", "위탁의 깊이와 동시에 맡길 수를 정하는 설정은 아직 없습니다."),
  visibility: other("권한 판정", "대화를 열 때 함께 볼 사람을 초대하거나, 프로젝트 안에서 볼 사람을 더 좁힙니다.", "session_create.invites", "session_create.restrictRead"),
  notify: other("결과 전달", "각자 자기 알림을 켜거나 끕니다. 업무 결과를 책임자에게 보내려면 결과를 보낼 곳을 정합니다.", "notify_prefs_set.person", "agent_duty_set.patch.execution.resultTarget"),
  versionPolicy: missing("자산 배정", "자산의 판을 고르는 설정은 아직 없습니다. 지금 설치된 판을 씁니다."),
  // 왜
  eventTypes: other("호출 규칙 검사", "앱이 공개한 사건과 요청만 고를 수 있습니다. 목록은 그 앱이 정합니다."),
  provenance: server("호출 규칙 검사", "보낸 앱의 신원과 설치를 확인한 요청만 받습니다."),
} as const satisfies Partial<Record<SettingKey, Elsewhere>>;

export type ElsewhereKey = keyof typeof ELSEWHERE;
export const elsewhereOf = (key: SettingKey): Elsewhere | undefined => Object.hasOwn(ELSEWHERE, key) ? ELSEWHERE[key as ElsewhereKey] : undefined;
