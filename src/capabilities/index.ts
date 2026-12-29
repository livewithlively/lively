// capability 레지스트리 조립 + 어댑터 2개(Stage①).
// - registerMcpCapabilities(server): registry 의 expose.mcp:true capability 를 전부 자동 등록
//   (resolveUser→requireScope→handler→json, throw 는 SDK 가 isError:true 로 변환). MCP 표면 단일 SoT.
// - restMounts(): web.ts 가 순회 마운트하는 [capability, mount] 목록.
// - registry: 파리티 스크립트의 직접 핸들러 호출 fallback 용 export.
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { resolveUser } from "../context.js";
import { capMutates, capNeed, capAllowed, capDenialText } from "./cap-permission.js";
import { viewerOf } from "./principal.js";
import { assertRequestEnumParity } from "../http/rest-util.js";
import { requireMcpTool, appMcpHidden } from "../apps/principal.js";
import { confirmAsked, lentCall, lentView } from "../v6/record/access-spec.js";
import { assertAppContextSafeTool } from "../apps/app-context.js";   // #5100 앱 맥락 범위 — 범위를 못 지키는 도구
import { agentFromExtra, sessionFromExtra, readOnlyFromExtra, nestedFromExtra } from "../org/auth/agent-identity.js";
import { boundSession } from "../mcp/current-tools.js";
import { requireSessionWriter } from "../sessions/session-identity-guard.js";   // #4135 — 남의 세션에서 다른 사람 로그인으로 쓰는 것을 멈춘다
import { contextCapabilities, repoBranchCapabilities } from "./context.js";
import { repoReadCapabilities } from "./repo-read.js";
import { setToolScopeResolver } from "../apps/grant.js";
import { deliveryCapabilities } from "./delivery.js";
import { domainmapCurationCapabilities } from "./domainmap-curation.js";
import { domainmapCrudCapabilities } from "./domainmap-crud.js";
import { domainmapIngestCapabilities } from "./domainmap-ingest.js";
// v6 은퇴(2026-06-24): mappingCapabilities(list_unmapped·mapping_candidates·curate_item_mapping) 폐기 — 레거시 item→domain 매핑(knowledge_unit_domain), v6 knowledge_link_category 대체.
import { activityCapabilities } from "./activity.js";
import { categoryCapabilities } from "./categories.js";
import { knowledgeCapabilities } from "./knowledge.js";
import { sourceCapabilities } from "./source.js";
import { projectV6Capabilities } from "./projects-v6.js";
import { listV6Capabilities } from "./lists-v6.js";
import { statusTemplateV6Capabilities } from "./status-templates-v6.js";
import { favoritesCapabilities } from "./favorites.js";
import { appCapabilities } from "./apps.js";
import { appPropertiesCapability } from "./app-properties.js";
import { agentAppTools } from "./agent-app-tools.js";
import { pairedCapability } from "./operation-pair.js";
import { operationCatalog, installedOperation } from "./operation-catalog.js";
import { requestKeyFromMcp, withRequestKey } from "./request-once.js";
import { runSettingsCapabilities } from "./run-settings.js";
import { agentMemoryCapabilities } from "./agent-memory.js";
import { sessionRunsCapability } from "./session-runs.js";
import { appSignalCapabilities } from "./app-signal.js";
import { appToolCallCapabilities } from "./app-tool-call.js";
import { appStoreCapabilities } from "./app-store.js";
import { sessionAppsCapabilities } from "./session-apps.js";
import { appChatSendCapabilities } from "./app-chat-send.js";
import { appProjectFilesCapabilities } from "./app-project-files.js";
import { appBundleCapabilities } from "./app-bundles.js";
import { appServerCapabilities } from "./app-servers.js";
import { appFolderCapabilities } from "./app-folders.js";
import { appPrefsCapabilities } from "./app-prefs.js";
import { appLaunchCapabilities } from "./app-launch.js";
import { fileCapabilities } from "./files.js";
import { agentJobCapabilities } from "./agent-jobs.js";
import { aiRunCapabilities } from "./ai-runs.js";
import { uiTranslateCapabilities } from "./ui-translate.js";
import { appJobCapabilities } from "./app-jobs.js";
import { dashPrefsCapabilities } from "./dash-prefs.js";
import { sidePrefsCapabilities } from "./side-prefs.js";
import { shellPrefsCapabilities } from "./shell-prefs.js";
import { paneStateCapabilities } from "./pane-state.js";
import { folderV6Capabilities } from "./folders-v6.js";
import { sharedFolderCapabilities } from "./shared-folder.js";
import { viewV6Capabilities } from "./views-v6.js";
import { taskDetailV6Capabilities } from "./task-detail-v6.js";
import { notifyCapabilities } from "./notify.js";
import { taskFieldV6Capabilities } from "./task-field-v6.js";
import { teamCapabilities } from "./teams.js";
import { trashCapabilities } from "./trash.js";
import { visAxesCapabilities } from "./vis-axes.js";
import { undoCapabilities } from "./undo.js";
import { cronCapabilities } from "./cron.js";
import { appScheduleCapabilities } from "./app-schedule.js";
import { feedTargetCapabilities } from "./feed-targets.js";
import { mappingCapabilities } from "./mapping.js";
import { managedSessionCapabilities } from "./managed-session.js";
import { sessionProjectCapabilities } from "./session-project.js";
import { sessionRenameCapabilities } from "./session-rename.js";
import { sessionMoveCapabilities } from "./session-move.js";
import { sessionResourceCapabilities } from "./session-resources.js";
import { sessionTaskCapabilities } from "./session-task.js";
import { sessionAskCapabilities } from "./session-ask.js";
import { collectRunCapabilities } from "./collect-run.js";
import { collectUnitCapabilities } from "./collect-units.js";
import { memberAiConnectorCapabilities } from "./member-ai-connectors.js";
import { previewEnvCapabilities } from "./preview-env.js";
import { stackProfileCapabilities } from "./stack-profiles.js";
import { delegateCapabilities } from "./delegate.js";
import { toolUsageCapabilities } from "./tool-usage.js";
import { livelyLogCapabilities } from "./lively-log.js";
import { recallCapabilities } from "./recall.js";
import { memberSecretCapabilities } from "./member-secret.js";
import { awsCredentialCapabilities } from "./aws-credentials.js";
import { nasFileCapabilities } from "./nas-files.js";
import { oauthConnectCapabilities } from "./oauth-connect.js";
import { slackConnectCapabilities } from "./slack-connect.js";
import { bridgeCapabilities } from "./bridge.js";
import { messengerCapabilities } from "./messenger.js";
import { appCredentialCapabilities } from "./app-credential.js";
import { notionConnectCapabilities } from "./notion-connect.js";
import { githubConnectCapabilities } from "./github-connect.js";
import { googleConnectCapabilities } from "./google-connect.js";
import { connectStatusCapabilities } from "./connect-status.js";
import { connectRegisterCapabilities } from "./connect-register.js";
import { memberCollectAppCapabilities } from "./member-collect-apps.js";
import { connectedFileCapabilities } from "./connected-file.js";
import "./connect-autostart-wire.js";   // #5999 — 연결을 허용하면 기본 범위로 수집을 켠다(자격 계층의 onAppConnected 고리에 건다 · 기능 목록은 없다)
import "./connect-mcp-tools.js";   // #6921 — 외부 도구 서버에 로그인하면 비어 있는 도구 목록을 받는다(onServerConsented 고리 · 기능 목록은 없다)
import { orgAppTools, orgAppToolsSetWrite } from "./app-tools.js";
import { appInstanceCapabilities } from "./app-instances.js";
import { appNotificationCapabilities } from "./app-notifications.js";
import { linkPreviewCapabilities } from "./link-preview.js";   // #4769 링크 미리보기 — 앱 화면이 붙인 링크의 카드 재료를 서버가 읽는다
import { channelPolicyCapabilities } from "./channel-policy.js";
import { brokerCapabilities } from "./broker.js";
import { meCapabilities, whoamiCapabilities } from "./whoami.js";
import { browserCapabilities } from "./browser.js";
import { browserCaptureCapabilities } from "./browser-capture.js";   // #5965 화면의 앱 토큰을 AI 가 보지 않고 내 자격 칸으로
import { headlessLoginCapabilities } from "./headless-login.js";     // #5965 자료 정리 승인(헤드리스 로그인)을 AI 세션이 대신
import { transferCapabilities } from "./transfer.js";
import { recordCapabilities } from "./record.js";   // #5827 에이전트 기록 — 목적 · 지표 · 결정 · 믿음 · 원칙 · 검토
import { recordSwitchCapabilities } from "./record-switch.js";   // #5827 에이전트 기록의 워크스페이스 스위치(관리자 · REST 만)
import { teamOnboardingCapabilities } from "./team-onboarding.js";   // #6584 팀 랜딩 온보딩 도구(계정 서버의 표시가 켜진 워크스페이스의 관리자 · 한 번)
import { recordRunCapabilities } from "./record-run.js";
import { runPlaceCapabilities } from "./run-place.js";   // #6704 에이전트의 실행이 도는 컴퓨터(run_place · run_move)
import { runsCapabilities } from "./runs.js";   // #6667 어느 길로 맡겼든 실행을 같은 말로 보고 멈춘다(run_list · run_get · run_start · run_say · run_cancel)
import { appCallCapabilities } from "./app-call.js";   // #6667 앱이 다른 앱의 공개 기능을 부른다(app_call · app_call_get) · 무엇이 열려 있나(app_functions)
import { conversationAskCapabilities } from "./conversation-ask.js";   // #6667 도는 에이전트가 대화의 사람에게 고르기를 묻는다(실행 토큰만)
import { sessionAgentCapabilities } from "./session-agent.js";   // #5827 4단계 대화 세션 = 에이전트(붙이기 · 떼기 · 읽기)   // #5827 에이전트 지금 깨우기(사람의 화면 · 책임자 · 관리자)
import { aiAccountCapabilities } from "./ai-accounts.js";   // #6745 내 AI 계정 · 워크스페이스 AI 계정
import { agentAccountCapabilities } from "./agent-accounts.js";   // #6818 에이전트의 바깥 앱 계정(책임자 · 관리자 · 화면)
import { agentGitCapabilities } from "./agent-git.js";   // #6667 에이전트 자신의 git 자격(책임자 · 관리자 · 화면)
import { agentAccessCapabilities } from "./agent-access.js";   // #6666 에이전트의 권한 요청 · 판정 · 거두기 · 실행 계정
import type { Capability, RestMount } from "./types.js";
import { DB_TOOLS } from "../tools/db.js";
import { addToolGate, builtinAutoApproveDefault, type ToolCandidate } from "../mcp/mcp-surface.js";
import { optionalAppGate } from "../apps/optional-package-gate.js";
import { addFormerNames, currentToolName } from "../mcp/tool-names.js";
import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";

const all: Capability[] = [
  ...meCapabilities, // me — 웹 토큰 게이트 확인(REST 전용, avatar 포함). 정의는 whoami.ts(같은 신원 축).
  ...whoamiCapabilities, // #1072: whoami — 현재 로그인 신원(member_id·외부계정·팀·이 세션의 하네스/모드). scope=null, MCP+REST(/api/ui/me/whoami). me(웹 게이트, avatar 포함)의 하네스용 짝.
  ...contextCapabilities,
  ...domainmapCurationCapabilities, // propose_domain·domain_deprecate 만 expose.mcp=true(도메인 authoring), 나머지 REST 전용
  ...domainmapCrudCapabilities, // P-V3-4a: repo/domain 통제어휘 CRUD 5종 + hard-delete 2종(domain_delete·repo_delete) — 전부 expose.mcp=true(MCP+REST)
  ...domainmapIngestCapabilities, // 최초 is 부트스트랩 인제스트(POST /api/ui/domainmap/ingest, MCP domainmap_ingest) — payload 배치 write, insert-only·trust-first

  ...deliveryCapabilities, // 전달/관리(admin/runtime/read scope, REST 전용) — workflow-std 흡수: org-content 편집·발행·구성원·토큰 + learn(지식유형 ground-truth, P-V3-2)
  ...activityCapabilities, // P3: activity_log/activity_list — 작업(activity) 기록·조회(scope=memory). expose.mcp:true → 자동 등록.
  ...categoryCapabilities, // v6: 카테고리 CRUD + 도메인 의존엣지(should) — scope=context. category_* 8종 expose.mcp:true(자동등록)+REST(웹 3탭).
  ...teamCapabilities, // v6: 팀(스쿼드/사일로) CRUD + 멤버 + 카테고리 오너십 — scope=context. 표면화·주입의 '소프트 렌즈'(오너십≠권한). team_* expose.mcp:true(자동등록)+REST(어드민 팀 패널).
  ...knowledgeCapabilities, // v6: 지식 CRUD + lifecycle + 카테고리 연결(injection/provenance) — scope=memory. 대부분 expose.mcp:true(자동등록)+REST(웹 지식 탭). knowledge_graph 만 mcp:false(REST 전용, 그래프뷰).
  ...sourceCapabilities, // #290: 자료(source) CRUD + 지식 인용(knowledge_source) — scope=memory. raw 입력층(전사록·이메일·슬랙·미러), knowledge 와 분리(recall 미포함). expose.mcp:true(자동등록)+REST(웹 자료 탭 /api/ui/sources).
  ...projectV6Capabilities, // v6: 프로젝트/태스크/서브태스크 위계 + 카테고리·지식(필요/산출) 연결 — scope=memory(/api/ui/v6/projects). 전부 expose.mcp:true(자동등록)+REST. project_delete_v6·task_delete_v6 는 org_tool 기본 OFF(위험삭제, 운영자 토글).
  ...listV6Capabilities, // v6: 프로젝트 묶음(리스트=클릭업 List층) CRUD·멤버·프로젝트 소속 — scope=memory(/api/ui/v6/project-lists + /projects/:id/list). 네이티브 전용(외부 미러 없음). 전부 expose.mcp:true+REST.
  ...statusTemplateV6Capabilities, // v6(#729): 상태 체계 템플릿 — 스페이스 기본 + 이름있는 재사용 템플릿(/api/ui/v6/status-templates). inherit 리스트가 기본을 상속. 전부 expose.mcp:true+REST.
  ...favoritesCapabilities, // #670: 멤버별 즐겨찾기(리스트·카테고리 사이드바 핀) — scope=null(인증만), REST 전용(/api/ui/v6/favorites GET·POST).
  ...dashPrefsCapabilities, // #1129: 멤버별 대시보드 '내 프로젝트' 위젯 개인화(개요 리스트 순서·숨김·핀) — scope=null(인증만), REST 전용(/api/ui/v6/dash-prefs GET·POST). 기존 localStorage(기기별) 대체.
  ...sidePrefsCapabilities, // #1227: 멤버별 프로젝트 사이드바 개인화(폴더 접힘/펼침) — scope=null(인증만), REST 전용(/api/ui/v6/side-prefs GET·POST). 기존 인메모리 Map(새로고침 초기화) 대체.
  ...shellPrefsCapabilities, // #2460: 멤버별 새 셸(v2) 개인화(고정·치운 행·묶는 축·접힘/펼침·레일 순서·최근 앱) — scope=null(인증만), REST 전용(/api/ui/v6/shell-prefs GET·POST). 기존 localStorage(기기별) 대체.
  ...paneStateCapabilities, // #6256: 멤버별 곁칸 상태(배치·켜 둔 탭·웹 탭 주소·뷰어 파일·지식 문서 탭·기본 앱) — scope=null(인증만), REST 전용(/api/ui/v6/pane-state GET·POST). 기존 localStorage(기기별) 대체 · 저장 뒤 그 사람의 다른 창에 «pane» 사건.
  ...folderV6Capabilities, // v6(#475): 폴더(=클릭업 Folder층) CRUD + 리스트 소속 — scope=memory(/api/ui/v6/project-folders + /project-lists/:id/folder). 폴더는 정리용(멤버·권한 없음). 전부 expose.mcp:true+REST.
  ...sharedFolderCapabilities, // #1291 v2: 공유폴더 경로 공개범위(shared_folder_acl_get/_set — /api/ui/terminal/browse/acl). scope=memory, MCP+REST. 집행은 terminal-files.ts 가, 술어는 v6/shared-folder-store.ts 가.
  ...viewV6Capabilities, // v6(#541): 저장 뷰 조회(ClickUp 이관 뷰 — /api/ui/v6/project-views). 보드 '뷰' 피커 소비.
  ...taskDetailV6Capabilities, // v6: 태스크 상세 모달(클릭업형) — 태그·시간추적·체크리스트·의존성·댓글/활동피드. scope=memory. expose.mcp:true(자동등록)+REST(/api/ui/v6/tasks/:id/*).
  ...notifyCapabilities, // #1842: 나에게 온 알림(멘션·댓글·담당) — 데스크톱 앱이 OS 배너를 띄우려고 폴링한다. scope=memory. REST(/api/ui/notify/feed).
  ...taskFieldV6Capabilities, // v6: 커스텀 필드(클릭업형 "+ 컬럼 추가") — 필드 정의 CRUD + 태스크별 값 패치. scope=memory. expose.mcp:true(자동등록)+REST(/api/ui/v6/projects/:id/fields, /fields/:id, /tasks/:id/fields/:fieldId). task_field_delete_v6 는 org_tool 기본 OFF(값 손실).
  ...trashCapabilities, // v6: 휴지통(deleted_list 조회 + content_restore 복원) — 감사로그 기반 공통 경로. 복원은 사람전용(에이전트 403). 삭제는 엔티티별(knowledge_delete·category_delete·project_delete_v6). #1291: 조회·복원 모두 공개범위 판정을 탄다(지우면 열린다가 되지 않게).
  // (커넥터별 자료 공개범위 **정책 정의·소급 백필**(source_vis_policy_*)은 #1601 로 Enterprise 로 갔다 —
  //  '강제'가 EE 이기 때문이다(위키 §1-3: 발견은 코어, 강제는 EE).
  //  ★ 그 정책을 **집행**하는 v6/source-vis-policy.ts(수집 시 스탬핑·증류 지식 상속)는 코어에 그대로다.
  //   집행까지 EE 로 보내면 EE 를 걷어낸 박스에서 이미 세운 정책이 무시돼 유출이 된다 — 집행이 코어라
  //   기존 정책은 계속 지켜지고, 없는 것은 '새 정책을 만드는 능력'뿐이다.)
  ...visAxesCapabilities, // #1291: 맥락 유형별 공개범위 켜기/끄기(vis_axis_list/_set). admin scope. 끄기는 잠긴 항목을 전원 공개시키므로 confirm+작업기록 필수.
  // (긴급 열람 vis_break_glass_* 는 #1601 로 Enterprise 로 갔다 — ee/capabilities/break-glass.ts.
  //  공개범위 판정과 긴급열람 **조회**(v6/visibility.ts)는 코어에 그대로다: 그게 EE 로 가면 가시성 자체가
  //  EE 의존이 된다.
  //  무료판에서 admin 이 잠긴 맥락을 봐야 하면 **그 리스트의 멤버에 자신을 넣는다**(project_list_set_members_v6,
  //  코어). EE 가 파는 건 그 우회가 아니라 *정책을 그대로 둔 채 사유·감사·통지와 함께 한시적으로 넘는 문*이다.
  //  ⚠ vis_axis_set 은 이 용도가 아니다 — 그건 축을 통째로 끄는 것이라 잠긴 항목이 **전원에게 공개**된다.)
  ...undoCapabilities, // #702: 전역 실행취소(Cmd+Z) — org_content_audit before/after 역적용(content_undo, REST 전용 /api/ui/undo). 사람전용(에이전트 403), 대상=내 웹 채널 변경만.
  ...feedTargetCapabilities, // #976 위키 아웃바운드 — 피드 목적지(feed_target)+카테고리 N:M 매핑 CRUD+드레인. admin scope, MCP+REST(/api/ui/feed-targets*). 관리탭 '위키 아웃바운드' 패널.
  ...cronCapabilities, // 서버사이드 스케줄 잡(org_cron) 관리 — admin scope. cron_list/set/delete/run_now(REST /api/ui/cron + MCP). 트리거 표준화: is 신선화·sync 를 게이트웨이가 주기 실행(웹훅 대체).
  ...appScheduleCapabilities, // 앱 v2 #121 org_app_job_set — 앱 server 정기 작업의 실행 신원(run_as) · 켜고 끔 · 지금 한 번(admin · POST /api/ui/apps/:app_id/jobs/:job).
  ...mappingCapabilities, // 코드유닛→도메인 매핑 — context scope. list_unmapped(인박스)+map_code_unit(propose+근거, MCP+REST). LLM 판단주체: 에이전트가 도메인 should+DDD 로 분류.
  ...managedSessionCapabilities, // 상시 에이전트 세션 — admin scope. managed_session_list/set/delete/ensure. 격리 워크스페이스+keep-alive(createSession 재사용), 크론 타깃.
  ...sessionProjectCapabilities, // 세션↔프로젝트 변경(MCP+REST) + 실행 세션 동적 문맥(REST 전용). cwd가 아니라 x-lively-session/DB를 쓴다.
  ...sessionRenameCapabilities,  // #1979 세션 이름 짓기 — 세션이 자기 이름을 짓는다(헤드리스 스폰 없음). 세션당 1회 걸쇠.
  ...sessionMoveCapabilities,
  ...sessionResourceCapabilities,
  ...sessionTaskCapabilities,    // #4084 세션 = 태스크 — 이 세션이 맡은 태스크 조회·완료 처리(id 없이).
  ...sessionAskCapabilities,     // #5713 세션 요청 — 세션의 AI 가 사람에게 화면으로 받는 것(값 입력 · 고르기 · 파일 올리기). 종류는 등록부(asks/kinds).
  ...collectRunCapabilities,     // #4213 T11 수집 실행 — 내 Claude 커넥터를 읽는 `claude -p` 한 판(작은 세션 컨테이너) · 상태.
  ...collectUnitCapabilities,    // #4213 T10 수집 단위 표 — 단위·볼 수 있는 구성원(담당 후보)·지금 담당·읽은 위치 · 고치기·쪼개기·내 목록 반영 · 수집기 이관.
  ...memberAiConnectorCapabilities, // #4213 T6 구성원 Claude 커넥터 — 누가 무엇을 연결했나(보기) · 내 것 새로 확인 · 워크스페이스 정책(관리자).
  ...previewEnvCapabilities, // #1036 프리뷰 환경 — code scope. preview_env_list/set/delete/ensure/stop. /preview/<id>/ 서브패스로 워크트리 public 정적 서빙(shared-proxy).
  ...repoBranchCapabilities, // repo_branch_list — 정의는 context.ts(repo_* 군집). 자리는 여기 고정(표면 순서 = tools/list 순서).
  ...repoReadCapabilities, // 앱 v2 #124 레포 판 읽기 — repo_refs/diff/file/grep(code scope · GET /api/ui/repos/:repo/{refs,diff,file,grep}). 앱 토큰은 context.repos 에 적은 레포만.
  ...stackProfileCapabilities, // '어떻게 띄우나' 정의(stack_profile_list/set/delete) — 조회는 code, 정의는 admin(start_cmd = 셸 명령).
  ...delegateCapabilities, // P2(#869): 작업 위탁 — delegate_run/status/list/cancel(context scope, MCP+REST /api/ui/delegate*). 예상 소모량 신고→스케줄러가 노드 리소스 대조 배치, 결과는 .lively-task/<id>/.
  ...toolUsageCapabilities, // #318: MCP 호출 통계 집계(tool_usage_stats) — admin scope, REST 전용(/api/ui/tool-usage). mcp_call_log 를 요약/툴별/하네스/일별/최근으로 집계(관리탭 대시보드).
  ...livelyLogCapabilities, // #1570: 내 라이블리 사용 내역(my_lively_log) — scope=null(본인 한정), REST 전용(/api/ui/me/lively-log). 같은 mcp_call_log 를 "나에게 무슨 이득이 됐나"로 읽는 개인 서사(대시보드 위젯).
  ...recallCapabilities, // #637: 컨텍스트 라우팅(recall_route) — memory scope, REST 전용(POST /api/ui/recall/route). 작업맥락(프롬프트+최근Read경로)→도메인 HUB·leaf 지식 포인터. 훅 전용(주입은 훅이 포맷).
  // P5/P4(#746) db 접근 감사(db_audit_*)·raw-PII 언마스크 grant(db_unmask_grant_*)는 **Enterprise 표면**이다.
  //  코어는 src/ee 를 정적으로 모르므로 여기 목록에 없고, EE 적재 시 addEnterpriseCapabilities 로 합류한다.
  ...memberSecretCapabilities, // P1(#746): per-user 백엔드 자격 vault — me_credential(s)(본인, 인증만)+org_credential(s)(통합, admin). 커넥터 툴이 resolveMemberSecret 로 해소. MCP+REST(/api/ui/{me,org}/credential*).
  ...awsCredentialCapabilities, // #746 파도2: AWS STS 브로커 — me_aws_credentials(role 가정→credential_process JSON, RoleSessionName=요청자). scope=null, MCP+REST(/api/ui/me/aws-credentials).
  ...nasFileCapabilities, // NAS(FTP) 파일 도구 — 구성원 본인 FTP 자격으로만 연다(net/nas/nas-access.ts).
  ...oauthConnectCapabilities, // #746 T2: OAuth 커넥터 연결 — me_oauth_connect/disconnect(scope=null). auth_mode=oauth 프록시 MCP 에 per-user 동의. 콜백은 /oauth/callback(index.ts).
  ...slackConnectCapabilities, // #1881: "팀 자료로 모으기" — org_slack_collect(상태)/org_slack_collect_set(admin 토글). [Slack 연결] 금고를 token_source 로 가리키는 수집기 인스턴스(lively-search·lively-bot)를 만든다. 토큰 복사 0.
  ...bridgeCapabilities, // #1782 → 공통 다리: org_bridges(상태)/set/remove(admin — 받는 방식 slack_socket · webhook) + 낡은 슬랙 이름(org_slack_bridge* · slack_bridge_call — 한 릴리스). 받은 이벤트 → 앱 백그라운드 작업 · 답은 앱 자격.
  ...appCredentialCapabilities, // 앱 자격: org_app_credentials/set/remove(admin) + app_credential_call(앱 서버 전용 REST) — 관리자가 금고 칸을 한 앱의 서버에 빌려준다(정한 호스트로만).
  ...notionConnectCapabilities,
  ...githubConnectCapabilities, // #1881: 노션 "팀 자료로 모으기" — org_notion_collect(상태)/set(토글=동의 시작)/connect(페이지 더 고르기)/oauth_complete(CP 릴레이). 동의 화면의 페이지 선택이 곧 수집 범위, 수집기는 token_source=org 로 조직 슬롯을 가리킨다. 토큰 복사 0.
  orgAppTools, orgAppToolsSetWrite, // #2243 3차: 앱 상세가 «AI가 내 계정으로 하는 일»을 읽기/쓰기 동사로 보여 주는 창구(org_tool.level=L2 가 쓰기).
  ...connectedFileCapabilities,    // #6921 connected_file_read — 내가 연결한 원드라이브 · 드롭박스의 파일 하나를 글로 읽는다(수집기와 같은 글 뽑기)
  ...memberCollectAppCapabilities, // #2247: 피그마·ClickUp "모아 두기" — org_{figma,clickup}_collect(상태)/set(admin 토글). 켠 사람의 금고 토큰(figma_token·clickup_token)을 token_source=member:<나> 로 가리키는 수집기 인스턴스(lively-member). 피그마는 범위(파일 링크/팀 id) 없이는 needs_scope 로 켜지 않는다.
  ...googleConnectCapabilities, // #1881 G5: 구글 "팀 자료로 모으기" — org_google_collect(상태)/set(토글=동의 시작)/connect(범위 넓히기)/oauth_complete(CP 릴레이). 수집기는 token_source=member:<켠 관리자> 로 그 사람의 연결을 가리킨다(구글엔 봇 개념이 없어 조직 토큰이라는 게 없다). ★Gmail 은 제한범위라 명시적으로 골라야 켜진다 — 안 쓰는 서비스를 끼우면 미검증 100명 한도를 되돌릴 수 없게 태운다.
  ...connectRegisterCapabilities, // #4970: 외부 앱 «앱 등록» 값을 한 곳에서 저장 — org_connect_register. 앱마다 기존 저장(금고·슬랙 창구·GitHub App)을 그대로 부른다.
  ...connectStatusCapabilities, // #4970: 외부 앱 연결 상태를 한 번에 — org_connect_status. 앱마다 기존 상태 함수를 그대로 부르고 길·상태·권하는 길은 org/connect-routes.ts 한 곳이 정한다(옛 next 는 connect-next.ts). 연결 스킬(liv-connect)과 [가져오기] 화면의 첫 걸음.
  ...appInstanceCapabilities, // #1780 v2.1: package와 분리된 실행 인스턴스 + nullable 프로젝트 맥락. REST-only 셸 배관.
  ...appNotificationCapabilities, // #1891: 앱이 쏘는 알림(권한 fail-closed) + 내 알림 이력·읽음. inbox 앱이 소비한다.
  ...linkPreviewCapabilities, // #4769 link_preview — 링크 카드(unfurl) 재료. 앱 토큰도 부른다(permissions.tools 선언).
  ...channelPolicyCapabilities, // #1226: 대화 채널별 개인 열람/발송 허용 — me_slack_channels·me_channel_policy_set. **REST 전용·변경은 사람만**(AI 가 자기 차단을 못 풀게). 집행은 org/channels/channel-guard ← mcp-proxy.
  ...brokerCapabilities, // #746 T4: broker_run(scope=code) — per-member 브로커에서 D-도구(git·kubectl·terraform) 실행. 첫 호출에 자동 기동, 전용 uid 격리.
  ...appCapabilities, // #1780: 앱 레지스트리 — org_apps/org_app_get(조회 scope=null)·org_app_set_enabled(admin)·me_app_grant/revoke(동의 scope=null)·install/remove/activity/ui.
  appPropertiesCapability(() => registry),
  ...agentAppTools,
  operationCatalog(() => registry, toInputSchema), installedOperation(false), installedOperation(true),
  ...runSettingsCapabilities,
  ...agentMemoryCapabilities,
  sessionRunsCapability,
  ...appSignalCapabilities,
  ...appToolCallCapabilities, // #1780 PR5b: 앱 UI 브리지 tools/call(org_app_tool_call, REST 전용) — 앱 UI 의 도구 호출을 앱 principal 로 재판정 실행.
  ...appStoreCapabilities, // #1780 D6: 앱 데이터 store_*(insert/query/tables) — 앱이 자기 app 스키마 테이블을 RLS 격리 하에 읽고 쓴다.
  ...sessionAppsCapabilities, // #4225 세션에 앱 붙이기·떼기 — 붙어 있는 동안 그 세션의 AI 가 그 앱 테이블을 store_* 로 쓴다.
  ...appProjectFilesCapabilities, // #4592 붙은 앱 화면이 그 세션 프로젝트의 자료에서 파일 목록 · 내용을 읽는다(org_app_project_files · org_app_project_file, REST 전용 · 읽기만).
  ...appBundleCapabilities, // #4481 앱 판 파일 상한 보기(구성원) · 고치기(관리자) — 배포 없이 바뀌는 판·파일·워크스페이스 상한.
  ...appServerCapabilities, // #4484 앱 서버 — 빌드·배포(app_server_deploy, 그 판을 저장한 사람의 세션에서 빌드 → Lambda) · 상태 · 멈춤 · 다시 켜기 · 상한.
  ...appFolderCapabilities, // #4785 앱 폴더 상한 — 바꾸기(책임자 · 관리자) · CP 쿼터 정비가 읽는 상한 목록 · 잰 사용량 받기(80% · 100% 알림).
  ...appChatSendCapabilities, // #4594 붙은 앱 화면이 그 세션에 글을 바로 보낸다(org_app_chat_send, REST 전용) — 서버가 「(앱 「제목」에서 보냄)」 표식을 붙인다.
  ...appPrefsCapabilities, // #4601 앱 × 보는 사람 개인 설정(app_prefs_get/set, REST 전용) — 샌드박스 앱 화면은 localStorage 가 없고 SDK 에 신원이 없어 서버가 든다.
  ...appLaunchCapabilities, // #4480 v2-1 앱 주소(<앱>-<워크스페이스>.lvly.app)로 들어갈 일회용 코드(org_app_launch, REST 전용) — 사람 구성원 본인만.
  ...fileCapabilities, // #4673 파일 주소 — file_url(짧은 수명 서명 주소 GET·PUT, 받는 곳 /api/files/s/<토큰>) · file_address(세션 안 경로 → 주소) · file_path(주소 → 이 세션 안 경로). MCP+REST(/api/ui/files/*).
  ...aiRunCapabilities, // #4488 앱 AI 실행 — app_ai_run(입구 하나 · 단발+API 키=프록시 · 그 밖=작업 컨테이너) · get/runs/cancel/targets(scope null · 앱 동의) · app_ai_account(_set) · app_ai_limits(_set admin). MCP+REST(/api/ui/ai-runs* · /api/ui/ai-targets · /api/ui/ai-account · /api/ui/ai-run-limits).
  ...uiTranslateCapabilities, // #5141 화면 영어 보기 — ui_translate(REST 만 · POST /api/ui/translate · 로그인한 사람 · 워크스페이스 API 키 단발).
  ...appJobCapabilities, // #4486 앱 백그라운드 작업 — app_job_start(앱 서버 라우트를 함수에 비동기로 · 15분) · app_job_get · app_jobs · app_job_cancel(scope null · 앱 동의 — web.server 가 함의). MCP+REST(/api/ui/app-jobs*).
  ...agentJobCapabilities, // #4490 작업 컨테이너 — agent_job_run/get/list/cancel(scope=context, 보낸 사람 본인 구독 · 앱 화면은 다리로) · agent_job_limits(보기)/_set(admin). MCP+REST(/api/ui/agent-jobs*).
  ...transferCapabilities, // #5458 워크스페이스 간 옮기기 — transfer_export_catalog(·_knowledge)·transfer_export_preview·transfer_imports·transfer_import_get·transfer_import_apply(MCP+REST) · transfer_import_undo(REST 만 · 사람만). 전부 admin. 파일이 오가는 두 경로(export·upload)는 src/transfer/routes.ts.
  ...browserCapabilities, // #4993 AI 와 사람이 같이 쓰는 브라우저 — browser_status/tabs/navigate/screenshot/act/read/fill/text/eval/console/handoff(scope=null). 게이트웨이가 데스크톱 앱 화면의 <webview> 로 중계(src/browser/relay.ts). MCP+REST(/api/ui/browser/*).
  ...browserCaptureCapabilities, // #5965 browser_capture_secret — 탭의 앱 토큰(클릭업 · 피그마 · 깃랩 · Zotero · 깃허브)을 서버에서 읽어 본인 금고로. 결과엔 saved 만.
  ...headlessLoginCapabilities,  // #5965 me_headless_login — 자료 정리 승인(사람 없이 도는 AI 작업의 자격). 화면 REST 와 같은 서비스(terminal/headless-login-service.ts).
  ...recordSwitchCapabilities, // #5827 에이전트 기록 켜기/끄기 — 워크스페이스 스위치(기본 꺼짐). scope=admin · REST 만(/api/ui/org/agent-record). 꺼진 워크스페이스에서는 아래 기록 능력이 404 다.
  ...teamOnboardingCapabilities, // #6584 org_team_onboarding_run — 팀 랜딩(lvly.io/team)으로 가입한 워크스페이스에서만: 에이전트 스위치 · 기본 팀 에이전트 · 슬랙 다리 · 첫 인사를 차례로. scope=admin · 표시가 없으면 거절(도구 목록에도 없다).
  ...runPlaceCapabilities, // #6704 run_place · run_move
  ...runsCapabilities, // #6667 run_list · run_get · run_start · run_say · run_cancel — 길마다 있던 기능을 그 사람의 자격으로 부른다
  ...appCallCapabilities, // #6667 app_call · app_call_get(앱의 자격만) · app_functions
  ...conversationAskCapabilities, // #6667 conversation_ask — 실행 토큰만 · 사람의 세션 목록에는 싣지 않는다(boot/mcp-transport)
  ...sessionAgentCapabilities, // #5827 4단계 — 세션에 에이전트를 붙이면 그 세션의 기록은 그 에이전트로 · 맥락 글을 돌려준다(도구 권한은 사람의 것)
  ...recordRunCapabilities, // #5827 에이전트 지금 깨우기 — 사람이 화면에서(REST 만 · /api/ui/record/agents/:agent/run). 실행은 ai-runs 의 에이전트 갈래.
  ...recordCapabilities, // #5827 에이전트 기록 — 목적 · 지표 · 결정 · 믿음 · 원칙 · 검토를 읽고 쓰는 도구(scope=memory). 세션용은 MCP+REST(/api/ui/record/*), 사람의 판정 · 확정 · 화면용 읽기는 REST 만. 정의 record-spec.ts · 구현 v6/record · 신원 record-identity.ts.
  ...messengerCapabilities, // #6668 메신저 대화: 라이블리 슬랙 앱 설치 · 주소록(admin) · 내 메신저 계정 잇기. 대화 방식 켜기는 org_bridge_set.
  ...aiAccountCapabilities, // #6745 AI 계정의 목록 · 순서 · 승격 · 할당(사람의 화면 · REST)
  ...agentGitCapabilities,
  ...agentAccountCapabilities,
  ...agentAccessCapabilities, // #6666 access_request(도는 에이전트만 · MCP) · 판정함의 권한 요청 · 허용 거두기 · 내 권한 쓰게 하기 · 실행 계정(사람의 화면 · REST)
];
// MCP 표면 = expose.mcp:true 인 capability 전부(registerMcpCapabilities 자동등록) + db 직접등록 3툴(db_query·db_schema·db_sources, tools/db.ts).
//  (하드코딩 카운트 금지 — 컷오버마다 썩는다. 실제 집합은 buildToolCandidates/isToolExposed 가 expose.mcp 로 결정.)
//  Phase 2(2026-06-24): names 배열 이중게이트 폐기 → expose.mcp 단일 SoT. domain_*·propose_domain 은 v6 category_* 로 이관(mcp:false, REST 보존),
//  knowledge_graph 만 mcp:false(REST 전용, 그래프뷰) — knowledge_set_wiki 는 mcp:true+REST 로 전환됨(구 REST 전용, #533 확인). project_delete_v6·task_delete_v6·task_field_delete_v6 는 expose.mcp:true + org_tool 기본 OFF. item(search_items·get_item)·mapping 은 폐기됨.
//  ku/knowledge 가 단일 캐노니컬 표면 — 지식 grep/단건 knowledge_grep·knowledge_get, 활동 activity_list·activity_log. REST 전용: GET /api/ui/learn(kind_registry+data_source ground-truth).

optionalAppGate.register(addToolGate);
export const registry: Map<string, Capability> = new Map(all.map((c) => [c.name, optionalAppGate.protect(pairedCapability(c))]));
for (const c of all) if (c.formerly) addFormerNames(c.name, c.formerly);
//  앱 동의 빈칸 판정(apps/grant.ts grantGap)이 «그 사람이 쓸 수 없는 도구» 를 세지 않게 — 도구 이름 → 요구 scope 를 알려 준다(앱 v2 #124).
//   등록부를 부를 때마다 읽으므로 나중에 합류하는 EE 표면도 따라간다.
setToolScopeResolver((name) => registry.get(currentToolName(name))?.scope ?? null);

// Enterprise(src/ee) 표면 합류 — 부팅 시 loadEnterprise() 가 EE 를 적재하면 ee/register.ts 가 이걸 호출한다.
//  ⚠ 반드시 buildToolCandidates()/restMounts() 가 처음 불리기 **전에** 끝나야 한다(index.ts 최상단에서 await).
//  EE 미탑재(무료 배포판)면 아무도 호출하지 않고, 그 표면은 존재하지 않는다.
export function addEnterpriseCapabilities(caps: Capability[]): void {
  for (const c of caps) {
    if (registry.has(c.name)) continue; // 중복 등록 방지(재적재·테스트)
    all.push(c);
    registry.set(c.name, optionalAppGate.protect(pairedCapability(c)));
  }
}

/** 기본 앱의 서버 코드가 내는 도구(#6759 apps/builtin-servers.ts). 역시 buildToolCandidates()/restMounts() 가 처음 불리기 전에 끝나야 한다. 이름이 겹치면 던진다. */
export function addAppCapabilities(caps: readonly Capability[]): void {
  for (const c of caps) {
    const taken = [c.name, ...(c.formerly ?? [])].find((n) => registry.has(currentToolName(n)));
    if (taken) throw new Error(`도구 이름이 이미 있습니다: ${taken}`);
    all.push(c);
    registry.set(c.name, optionalAppGate.protect(pairedCapability(c)));
    if (c.formerly) addFormerNames(c.name, c.formerly);
  }
}

const json = (d: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(d, null, 2) }] });

// ── MCP 표면 노출 판정 (웹 후보 buildToolCandidates 와 실제 노출 registerMcpCapabilities 가 공유하는 단일 SoT) ──
// 후보 = expose.mcp:true 인 capability(= "이건 MCP 도구다" 선언). 그 외(순수 웹 REST: org_*/dm_*/dash_*/task 상세)는 expose.mcp:false → MCP 표면 아님.
//  expose.mcp:false 는 org_tool 에 builtin 행이 잘못 들어와도 절대 노출 안 됨(표면 오염/취약 차단).
// "기본은 꺼두되 운영자가 켤 수 있는" 도구(project_delete_v6·task_delete_v6·task_field_delete_v6 등 위험삭제)도 expose.mcp:true(후보)로 두고,
//  기본 미노출은 org_tool 시드(enabled=false, schema init)로 표현한다 — 노출 상태의 SoT 는 DB(org_tool).
//  expose.mcp 는 "MCP 도구냐"만 선언하고 노출 여부를 코드에 하드코딩하지 않는다(구 MCP_TOGGLE_CANDIDATES Set 폐기 — stale 원천 제거).
export function isToolExposed(cap: Capability, overrides?: ReadonlyMap<string, boolean>): boolean {
  if (!cap.expose.mcp) return false;
  return overrides?.has(cap.name) ? overrides.get(cap.name)! : true;
}

// 신원 판정(viewerOf·isAdmin)의 본체는 ./principal.ts(import 0 leaf) — 여기는 기존 import 스펙 호환 재수출.
//  ⚠ 새 소비자는 principal 을 **직결** import 하라: 이 조립자를 경유하면 3줄 판정을 쓰려고 registry 전체
//   (delivery 포함 수백 op)를 로드하게 되고, capability 파일이면 index ↔ 자기 자신 순환이 된다(#1313 R25).
export { viewerOf, isAdmin } from "./principal.js";

// capMutates(이 기능이 컨텍스트를 바꾸는가) · capNeed · capAllowed 의 본체는 ./cap-permission.ts(등록부를 import 하지 않는 잎) —
//  여기는 기존 import 스펙 호환 재수출. 등록부가 import 하는 capability 파일(app-tool-call 등)은 잎을 **직결** import 한다(순환 방지 #1313 R25).
export { capMutates, capNeed, capAllowed, capDenialText };

// 읽기전용에서 차단 **예외**(#1007 사용자 스코프) — 컨텍스트 스토어 콘텐츠 쓰기가 아니라 '코드실행/오프로드'라 기밀 세션에서도 유지한다.
//  broker_run(브로커 도구 실행)·delegate_run/cancel(무거운 작업 위탁)은 읽기전용이어도 '일'(빌드·테스트)을 계속하게 둔다는 사용자 결정.
//  ⚠ 지식·프로젝트·작업 등 스토어 콘텐츠 쓰기는 여기 절대 넣지 않는다 — 그걸 막는 게 읽기전용의 본령이다.
export const READONLY_KEEP: ReadonlySet<string> = new Set(["broker_run", "delegate_run", "delegate_cancel"]);

// 읽기전용 세션이 이 capability 를 차단해야 하는가 — 쓰기(capMutates)이면서 예외(READONLY_KEEP)가 아닐 때.
//  MCP(등록 스킵)·REST(403) 두 어댑터가 공유하는 단일 판정 — 표면 간 read-only 정책 불일치 방지.
export function isReadOnlyBlocked(cap: Capability): boolean {
  return capMutates(cap) && !READONLY_KEEP.has(cap.name);
}

// MCP 툴 description 에 붙일 REST 등가 힌트(#550) — 이 capability 가 REST 로도 열려 있으면 경로를 노출한다.
//  co-exposed(같은 handler)라 REST body 필드 = 이 툴의 inputSchema 와 동일 → 에이전트가 소스를 뒤지지 않고
//  대량·기계적 작업 때 REST 반복호출 스크립트를 짤 수 있다(#533 '코드/대량은 REST', #550 실박스 계정 60+개 계기).
function restEquivHint(cap: Capability): string {
  const rest = cap.expose.rest;
  const paths = Array.isArray(rest) ? rest.flatMap((r) => r.paths.map((p) => `${r.method} ${p}`)) : [];
  return paths.length
    ? `\n\nREST 등가: ${paths.join(" · ")} — body 는 이 입력 스키마와 동일 필드(같은 handler). 대량·기계적 작업(예: 계정 수십 개 일괄)은 MCP 건별 대신 이 경로로 REST 반복호출 스크립트가 낫다.`
    : "";
}

/** #6666 본인에게 확인을 청하고 멈춘 호출 — 오류가 아니라 «아직 하지 않았다, 기다린다» 는 답으로 돌려준다(v6/record/run-gate). 다른 오류는 그대로 던진다. */
const answerAsked = <A extends unknown[], R>(run: (...a: A) => Promise<R>) => async (...a: A): Promise<R | ReturnType<typeof json>> => {
  try { return await run(...a); } catch (e) { const asked = confirmAsked(e); if (asked) return json(asked); throw e; }
};

// MCP 어댑터 — registry capability 를 isToolExposed 단일 판정으로 등록(후보 + 코드기본 + 운영자 override 한 경로).
// (과거엔 tools/*.ts 가 이름목록을 넘기는 이중 게이트라 expose.mcp:true 인데 목록 누락 시 "고스트"가 생겼다.)
export function registerMcpCapabilities(
  server: McpServer,
  overrides?: ReadonlyMap<string, boolean>,
  alwaysLoadOverrides?: ReadonlyMap<string, boolean>,
  harness?: string | null,
  readOnly?: boolean,
  incognito?: boolean,
  appId?: string | null, // 앱 토큰 세션(#1780 v2.1 R4-M1) — EXEMPT 배관 도구를 tools/list 에서 감춘다(핸들러도 403). 일반 세션 null.
): void {
  // 인코그니토 세션(#1007+): lively 툴을 **하나도** 등록하지 않는다 → tools/list 빈 표면 = 사실상 연결 없음(읽기·쓰기 모두 불가).
  //  (물리적 연결 차단은 per-session 으로 안 되므로 서버측 전체차단으로 대신.) 무상태 /mcp 라 요청마다 헤더로 재계산 = per-session.
  if (incognito) return;
  for (const cap of registry.values()) {
    if (!isToolExposed(cap, overrides)) continue;
    // 읽기전용 세션(#1007): 컨텍스트 스토어에 쓰는 툴은 아예 등록하지 않는다 → tools/list 에서 소거되어
    //  하네스가 그 툴의 존재조차 모른다(호출 시도·혼란 0). 무상태 /mcp 라 요청마다 헤더로 재계산 = per-session.
    if (readOnly && isReadOnlyBlocked(cap)) continue;
    // 앱 토큰(#1780): EXEMPT 배관 도구는 REST 전용 — LLM 도구 표면에서 소거(appMcpHidden 주석). 등록 필터는 UX,
    //  경계는 아래 핸들러의 requireMcpTool(sessioned 서버 재사용·헤더 드리프트에도 안전).
    if (appMcpHidden(appId, cap.name)) continue;
    const meta = resolveToolMeta(cap, alwaysLoadOverrides, harness);
    server.registerTool(
      cap.name,
      //  strictInput(types.ts) — 켠 도구만 모르는 입력 이름을 거절하는 스키마로 싣는다. 나머지는 종전 그대로 raw shape 다.
      { title: cap.title, description: cap.description + restEquivHint(cap), inputSchema: cap.strictInput ? z.object(cap.input).strict() : cap.input, ...(meta ? { _meta: meta } : {}) },
      answerAsked(async (args: Record<string, unknown>, extra: unknown) => {
        const caller = resolveUser(extra);
        //  #1780: 앱 세션이면 그 앱 grant 의 도구 allowlist 로 축소(일반 세션은 통과) · 앱 토큰이 EXEMPT 배관 도구를 MCP 로 부르면 403 · #6666: 실행 토큰이면 실행 · 허용을
        //   지금 다시 본다. 돌려받은 u 가 이 호출의 주체다 — 본인이 빌려준 자료를 여는 호출만 caller 와 다르다. 아래 권한 판정도 u 로 한다.
        const u = await requireMcpTool(caller, cap.name, { args, writes: isReadOnlyBlocked(cap) });
        // 권한 판정(#5799 capAllowed — 새 권한이 실린 주체는 영역 × 수준, 옛 scope 만 가진 주체는 종전 그대로). 거절 문구는 종전 꼴.
        if (!capAllowed(u, cap)) throw new Error(capDenialText(u, cap, "mcp"));
        await assertAppContextSafeTool(u, cap.name, "mcp");   // #5100: 맥락 범위를 선언한 앱이면 범위를 못 지키는 도구는 403(기록은 instrument)
        // 작업자(AI) — 게이트웨이가 접속 신원(x-lively-harness 헤더 우선, 없으면 User-Agent)으로 식별(프로젝트 #182). 자기보고 대신 권위 신원.
        const agent = agentFromExtra(extra) ?? undefined;
        // 작업이 이뤄진 터미널 세션 — 같은 원리로 접속 헤더(x-lively-session)에서(#852). 세션 밖이면 undefined.
        const session = boundSession(caller,sessionFromExtra(extra));
        // #4135 — 기록의 주인은 **세션을 연 사람**이다(원준 2026-09-28). 이 요청이 말한 세션의 주인과 토큰의 사람이 다르면
        //  쓰는 도구는 거절한다 — 공용 컴퓨터에 깔린 로그인으로 남의 세션의 기록이 남던 것(session-identity-guard 머리말).
        //  읽기전용 판정과 같은 집합(isReadOnlyBlocked)이라 «무엇이 쓰기인가» 가 두 벌이 되지 않는다.
        if (session && isReadOnlyBlocked(cap)) await requireSessionWriter(u.userId, session);
        //  #6123 — 그 세션 안에서 띄운 안쪽 실행의 호출인가(x-lively-nested). 세션 도구가 바깥 세션에 적용하지 않는다(nested-caller.ts).
        const nested = nestedFromExtra(extra) || undefined;
        const requestKey = requestKeyFromMcp(extra);
        const out = await withRequestKey(cap, u, args, requestKey, () => cap.handler(args, u, { source: "mcp", requestKey, actor: u.confirmed ? u.userId : caller.userId, ...(u.confirmed ? { confirmed: true } : {}), agent, session, ...(nested ? { nested } : {}), readOnly: readOnlyFromExtra(extra), viewer: viewerOf(u) }));
        //  #6666 본인이 빌려준 자료를 연 호출이면 그 자료만 남긴다 — 딸려 오는 이웃의 이름은 빌려준 것이 아니다.
        const shown = lentCall(caller, u) ? lentView(cap.name, out) : out;
        // #4993 — 그림(스크린샷)이 든 결과는 조각으로 낸다. 훅이 없거나 null 이면 종전대로 JSON 글 한 덩어리.
        const parts = cap.mcpContent ? cap.mcpContent(shown) : null;
        return parts && parts.length ? { content: parts } : json(shown);
      }),
    );
  }
}

// 툴 _meta 계산 — alwaysLoad(상시로드) 비트를 하네스가 이해하는 키로 변환(#187 — 산출지식 mcp-tool-deferred-injection-harness-187).
//  · 코드 기본 cap.meta(anthropic/alwaysLoad)에서 출발 → 운영자 override(org_tool.always_load: true/false)가 그 비트만 덮어쓴다(다른 _meta 키 보존).
//  · claude-code(또는 미식별 null) → anthropic/alwaysLoad 유지(Claude Code v2.1.121+ 가 deferred 해제). 미식별도 emit = 현행 무회귀
//    (Claude 가 UA 만 보내거나 헤더 누락해도 상시로드가 꺼지지 않게 — null 은 Claude 로 간주).
//  · 양성 식별된 비-Anthropic 하네스(codex 등) → 이 키 무의미(Codex 는 서버 _meta defer 미지원, 전부 upfront 주입) → 제거.
export function resolveToolMeta(
  cap: Capability,
  alwaysLoadOverrides?: ReadonlyMap<string, boolean>,
  harness?: string | null,
): Record<string, unknown> | undefined {
  const base: Record<string, unknown> = { ...(cap.meta ?? {}) };
  const codeDefault = cap.meta?.["anthropic/alwaysLoad"] === true;
  const alwaysLoad = alwaysLoadOverrides?.has(cap.name) ? alwaysLoadOverrides.get(cap.name)! : codeDefault;
  const anthropicHarness = harness == null || harness === "claude-code";
  if (alwaysLoad && anthropicHarness) base["anthropic/alwaysLoad"] = true;
  else delete base["anthropic/alwaysLoad"];
  return Object.keys(base).length ? base : undefined;
}

// capability.input(zod raw shape) → JSON Schema(하네스가 tools/list 에서 보는 입력 표면). 변환 실패 시 빈 객체 스키마.
export function toInputSchema(input: unknown): unknown {
  try {
    return zodToJsonSchema(z.object((input ?? {}) as z.ZodRawShape), { $refStrategy: "none" });
  } catch { return { type: "object", properties: {} }; }
}

// 웹 도구탭·검증용 후보 — expose.mcp:true 인 capability + db 직접등록. 부팅 시 mcp-surface 에 주입.
//  여기 후보 집합 == registerMcpCapabilities 가 노출할 수 있는 집합(isToolExposed) — 둘 다 expose.mcp 를 본다.
//  description/inputSchema 는 하네스가 보는 MCP 표면 그대로(웹 도구탭에서 운영자가 확인). db 직등록은 db.ts 의 DB_TOOLS 가 보유.
export function buildToolCandidates(): ToolCandidate[] {
  const out: ToolCandidate[] = [];
  for (const cap of registry.values()) {
    if (!cap.expose.mcp) continue;
    out.push({
      name: cap.name, ...(cap.formerly ? { formerly: cap.formerly } : {}), title: cap.title, description: cap.description,
      defaultExposed: cap.expose.mcp, kind: "capability", inputSchema: toInputSchema(cap.input),
      alwaysLoadDefault: cap.meta?.["anthropic/alwaysLoad"] === true,
      autoApproveDefault: builtinAutoApproveDefault(cap.name),
      scope: cap.scope ?? null, need: capNeed(cap), mutates: isReadOnlyBlocked(cap),
    });
  }
  for (const d of DB_TOOLS) out.push({
    name: d.name, title: d.title, description: d.description,
    defaultExposed: true, kind: "db", inputSchema: d.inputSchema, alwaysLoadDefault: false, mutates: false, need: { perm: "db", level: "read" },   // DB 조회 3종 — 읽기 전용 트랜잭션이다 autoApproveDefault: builtinAutoApproveDefault(d.name),
  });
  return out;
}

// REST 어댑터 입력 — web.ts 가 순회하며 동일 경로(+alias)에 마운트한다.
//  parse 산출은 여기서 한 번 더 zod input 의 enum 선언에 비춰 검증한다(assertEnumParity) — MCP 는 SDK 가
//  z.object(cap.input) 로 이미 거르는 판정이라, 이 자리가 REST 쪽 짝이다. 마운트 전 공용 지점에 두는 게
//  핵심이다: 각 parse 의 손베낀 화이트리스트에 맡기면 새 enum 필드가 그 목록에서 빠지는 걸 아무도 못 막는다
//  (실측 갭 ~100 필드 — knowledge_save.type 은 DB 제약까지 새어 500 이 나갔다).
export function restMounts(): { cap: Capability; mount: RestMount }[] {
  const out: { cap: Capability; mount: RestMount }[] = [];
  for (const cap of registry.values()) {
    if (!cap.expose.rest) continue;
    for (const mount of cap.expose.rest) out.push({ cap, mount: guardEnumParity(cap, mount) });
  }
  return out;
}

/** mount.parse 를 감싸 산출을 cap.input(zod) 의 enum 선언으로 검증한다. 원 mount 는 불변(테스트·R4 관측이 원본을 본다). */
function guardEnumParity(cap: Capability, mount: RestMount): RestMount {
  return {
    ...mount,
    parse: (req) => {
      const input = mount.parse(req);
      assertRequestEnumParity(cap.input ?? {}, req, input);
      return input;
    },
  };
}
