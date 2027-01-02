// 이 목록은 검토 기록이다. 도구 노출과 호출 권한은 실제 기능 등록부만 정한다.
// 이름 또는 주소를 정확히 열거해 새 기능이 기존 예외에 자동으로 포함되지 않게 한다.
export const classes = {
  human: "사람 확인",
  credential: "인증·자격",
  transport: "서비스 간 전달",
  ui: "화면 전용",
  same: "같은 처리",
  related: "관련 도구",
  legacy: "이전 호환",
  review: "권한·중복 검토",
  fallback: "설치 안내",
};

const split = text => text.trim() ? text.trim().split(/\s+/) : [];
export const directDbTools = new Set(["db_sources", "db_schema", "db_query"]);

// 화면 등록부가 주소를 붙이는 두 지점과 /api/ui 밖의 동적 주소를 구분한다.
// 나머지는 실제 위치를 출력하고 검토를 요구한다.
export function knownDynamic({ file, method, expression = "" }) {
  if (file === "src/web.ts" && expression === "path" && ["GET", "POST", "PUT"].includes(method)) return "registry";
  if (file === "src/index.ts" && expression === "photoRoute") return "outside";
  if (file === "src/agent-jobs/routes.ts" && expression.startsWith("`/api/agent-jobs/")) return "outside";
  if (file === "src/preview/routes.ts" && expression.startsWith('new RegExp("^/preview/')) return "outside";
}
const cap = (kind, why, names, related = "") => ({ kind, why, names: split(names), related: split(related) });
const route = (kind, why, paths) => ({
  kind, why, names: split(paths).map(path => path.replace(":", " /api/ui/")),
});

export const capabilityRules = [
  cap("human", "공용 슬랙 봇에서 담당을 다시 호출하도록 허용하거나 중지할 때 관리자가 대상 규칙 한 건과 현재 권한을 확인한다.",
    `agent_connection_set`),
  cap("human", "과업을 자동으로 닫을 조건과 당시의 확인 항목을 사람이 직접 확정한다.",
    `task_completion_rule_v6`),
  cap("human", "사람 관리자가 담당에게 허용할 설치 앱과 해당 판의 도구를 확인하고 정한다.",
    `agent_app_tools agent_app_tools_set`),
  cap("human", "승인·계정·자격을 정하는 사람이 직접 처리한다. 허용과 회수를 합친 동작은 자동으로 허용하지 않는다.",
    `agent_retirement agent_handover agent_access_decide agent_account_keys agent_personal_use_set agent_default agent_memory_leader agent_run_now
    org_agent_record_set org_record_session_apply_set org_vault_set`),
  cap("human", "책임자와 관리자가 담당의 독립 업무 기억과 리더의 의견을 읽는다. 일반 대화에는 늘 담당이 있어 도구로 열면 다른 에이전트가 이 기억을 읽게 된다. 담당은 자신의 기억 도구, 리더는 agent_memory_review 를 쓴다.",
    `agent_memory_work agent_memory_opinions`),
  cap("human", "사람이 대상과 목적을 정해 리더의 실행을 시작한다. 리더는 자신의 업무에서 agent_memory_review 로 점검한다.",
    `agent_memory_check`),
  cap("human", "담당 배정·평가·판정은 대화의 실제 신원과 판정자를 구분한다.",
    `agent_exposure agent_overview assessment_add metric_def_audit question_answer record_inbox review_confirm`),
  cap("human", "업무용 AI 계정의 공유·배정·순서·등록 정보를 소유자가 바꾼다.",
    `ai_account_assign ai_account_order ai_account_remove ai_account_rename ai_account_share ai_account_unassign
    ai_account_unshare ai_accounts`),
  cap("human", "사용자 이름으로 외부에 게시하거나 개인 채널·메신저의 연결 범위를 정한다.",
    `agile_slack_publish agile_slack_publish_resolve agile_slack_publish_settings_set me_channel_policy_set
    me_messenger_link`),
  cap("human", "조직 구조 또는 웍스의 기본 공개 범위를 바꾼다. 기존 프로젝트 묶음의 일괄 전환은 확인이 필요하다.",
    `team_create team_delete team_set_members team_update project_access_existing_close project_access_set`),
  cap("human", "탈퇴·자기 소개·온보딩 응답·직접 요청은 본인의 화면에 귀속된다.",
    `me_account_delete me_account_delete_plan me_profile_update me_welcome_apply me_welcome_progress
    me_team_onboarding_survey me_onboarding_set session_ask_dismiss session_ask_submit session_ask_tell`),
  cap("human", "삭제한 본문·이전 판의 공개, 복구·파기와 검토는 권한 확인 또는 사람의 판단이 필요하다.",
    `content_purge content_snapshot content_undo knowledge_history_entry knowledge_revert knowledge_revision_get
    knowledge_revision_review knowledge_revisions review_queue_summary transfer_import_undo`),
  cap("human", "화면 검색은 일반 자동 검색에서 제외된 지식도 찾는다.",
    `knowledge_screen_search`),
  cap("human", "공유 자료의 큐레이션과 화면 배치를 변경한다. 영역별로 사람과 에이전트의 처리 권한이 다르다.",
    `dm_debt_status dm_layout_save dm_mapping_confirm dm_mapping_move dm_mapping_reject dm_restore`),
  cap("human", "공용 관리 로그의 인자·저장소 주소 검사는 사람의 화면에서 범위를 제한한다.",
    `tool_usage_stats repo_check`),
  cap("human", "하네스별 권한·개인 기기·앱 목록을 사용자 본인이 조정한다.",
    `me_asset_pref_set me_harness_asset_draft me_harness_local_pref me_harness_machine_alias
    me_harness_machine_remove me_local_mode_set me_local_scope_set app_instance_session_dismiss
    app_instance_session_restore`),
  cap("human", "본인의 컴퓨터에 설치할 스킬을 본인이 받고 바꾼다. 모든 팀원에게 배포하는 동작은 사람 관리자가 화면에서 확인한다.",
    `me_skill_update me_skill_take me_skill_promote`),
  cap("credential", "기기 승인·키 대여·로그인 교환 과정에서 인증값이나 권한을 직접 다룬다.",
    `device_approve device_deny device_lookup me_git_credential_lease me_session_secret_lease me_session_secret_set
    org_session_mint org_token_mint_self agent_account_connect agent_account_disconnect agent_account_key_set
    agent_account_key_verify agent_git_credential_delete agent_git_credential_set ai_account_login_cancel
    ai_account_login_paste ai_account_login_start ai_account_login_state ai_account_login_token`),
  cap("credential", "외부 계정 서버가 검증한 인증 회신·설치를 마무리한다.",
    `org_github_oauth_complete org_google_oauth_complete org_linear_oauth_complete org_messenger_install_complete
    org_messenger_install_for org_notion_oauth_complete org_outlook_oauth_complete org_slack_oauth_complete`),
  cap("transport", "앱 서버·화면·기기·실행기의 전용 자격으로 호출하거나 자료를 전달한다.",
    `org_runner_hook_report app_credential_call app_folder_limits app_folder_usage_report me_harness_report
    org_runner_asset_files me_skills_plan me_skills_files me_skills_upload me_skills_state
    org_runner_assets org_runner_hooks org_app_chat_send org_app_launch org_app_project_file org_app_project_files
    org_app_tool_call session_project_context session_project_context_applied session_app_instructions_applied`),
  cap("transport", "화면에서 연결·상담을 열거나 답을 가져온다. 에이전트가 같은 대화를 재호출하지 않게 한다.",
    `me_connect_close me_connect_open me_connect_turn me_liv_open me_liv_session`),
  cap("transport", "검색 주입과 예산 관리에서 자동으로 요청한 결과를 받는다.",
    `knowledge_recall knowledge_recall_result recall_route org_recall_v2_budget`),
  cap("ui", "화면 배치·보관 상태·개인별 보기·목록 설정을 읽거나 바꾼다.",
    `app_instance_session_dismissed_list app_prefs_get app_prefs_set category_view_set dash_members
    dash_prefs_index dash_prefs_set dash_watch_get dash_watch_set favorites_index favorites_set knowledge_props_ui
    knowledge_view_get knowledge_view_set pane_state_index pane_state_set shell_prefs_index shell_prefs_set
    side_prefs_index side_prefs_set site_icon ui_translate`),
  cap("ui", "목록 안에서 사람이 끌어 놓은 순서를 기록한다.",
    `project_folder_reorder_v6 project_list_reorder_v6 project_reorder_v6 task_reorder_v6`),
  cap("ui", "화면을 그리기 위한 설정·선택 상태·설치 안내·맞춤 미리보기다.",
    `me_app_gate me_liv_home me_onboarding_get me_team_onboarding me_welcome_get me_welcome_setup org_guide_preview
    org_hooks_preview org_onboarding org_preview`),
  cap("ui", "세션·프로젝트를 열 때 보여 줄 개인 앱 실행 창을 만든다.",
    `app_instance_close app_instance_get app_instance_list app_instance_open app_instance_set_project
    app_instance_update`),
  cap("ui", "목록·미리보기·탭을 조립한다. 실제 자료의 읽기·변경은 개별 업무에서 다시 확인한다.",
    `dm_domainmap_view knowledge_graph knowledge_tree project_access_existing project_trash_preview_v6 trash_counts`),
  cap("related", "현재 실행의 조회·변경은 session_resources가 맡는다. 화면용 식별자로 다른 실행을 지정하는 권한을 추가하지 않는다.",
    `session_resources_of`, "session_resources"),
  cap("related", "요청을 건 대화에서는 session_ask_status로 자기 요청의 상태를 확인한다. 화면의 전체 대기 목록은 열지 않는다.",
    `session_ask_get session_ask_list`, "session_ask_status"),
  cap("related", "도구의 신원·승인 결과와 화면의 로그인 확인은 표시 항목이 다르다.",
    `me`, "whoami"),
  cap("related", "큰 관리 화면은 항목별 관리 도구로 나뉘어 있다.",
    `org_overview`, "org_profile org_members org_hooks"),
  cap("related", "프로젝트와 할 일의 화면용 조합 조회다. 프로젝트별 읽기와 내 업무 검색은 기존 도구를 사용한다.",
    `my_tasks_v6 project_tasks_v6`, "project_get_v6 project_list_v6"),
  cap("legacy", "남아 있는 옛 화면이나 이전 설치본을 위한 경로다. 지원되는 구판을 확인하기 전에 없애지 않는다.",
    `org_distill_duty_category_list slack_bridge_call`),
  cap("human", "본인의 요청 조회·권한 회수는 사람이 화면에서 확인한다. 동의를 부여하거나 다른 사람의 권한을 대리하지 않는다.",
    `agent_access agent_access_revoke`),
  cap("human", "계정·외부 연결과 조직 채널의 개인별 정보는 현재의 공개 범위를 먼저 지킨다.",
    `agent_account agent_accounts agent_git_credentials me_slack_channels`),
  cap("ui", "화면의 계정·교육·설치·사용 현황을 조립하거나 개인별 선택을 미리 보여 준다.",
    `bridge_places dash_people learn me_assets_get me_harness_detail me_harness_get me_harness_local_pref_plan
    me_liv_profile_get me_local_mode_get me_local_scope_get me_profile_get me_usage my_lively_log
    me_skills me_skill_file`),
  cap("ui", "외부 공개용 개인 글과 게시 조건을 확인하는 화면에서만 채널 원문과 게시 상태를 읽는다.",
    `agile_slack_publish_settings agile_slack_publish_status scrum_slack_read`),
  cap("ui", "도메인 화면의 원본·상세·변경 이력을 그린다. 화면 전용이라고 명시한 검토 경로다.",
    `dm_domain_detail dm_history domainmap_proxy`),
  cap("same", "dm_debt_list와 debt_list는 모두 listProductDebts를 호출한다. 저장소 인자의 필수 여부는 다르다.",
    `dm_debt_list`, "debt_list"),
  cap("human", "담당 자산의 이름과 본인 동의 상태는 사람이 확인한다. 자산 원문과 다른 사람의 상태를 대화에 추가하지 않는다.",
    `agent_assets agent_personal_use`),
  cap("related", "일반 설정은 org_runtime_update로 처리한다. 초기화 중 값이 비었을 때만 채우는 화면 경로를 구분한다.",
    `org_context_job_runner_fill`, "org_runtime_update"),
];

// 주소의 첫 콜론만 HTTP 메서드와 경로 사이의 구분자다. :id 등은 등록 원문 그대로다.
export const routeRules = [
  route("human", "프로젝트 폴더의 원본·자료 반출·삭제·복구에는 경로와 자료별 접근 검사가 필요하다.", `
    GET:v6/projects/:id/files GET:v6/projects/:id/file PUT:v6/projects/:id/file GET:v6/projects/:id/zip
    POST:v6/projects/:id/folder POST:v6/projects/:id/file/rename POST:v6/projects/:id/move DELETE:v6/projects/:id/file
    POST:v6/projects/:id/file-trash/restore POST:v6/projects/:id/file-trash/purge GET:v6/projects/:id/shared/manifest
  `),
  route("transport", "저장소 준비는 실행 위치별로 파일과 자격을 확인하는 절차다.", `
    POST:v6/projects/:id/provision GET:v6/projects/:id/provision/status
  `),
  route("related", "활동 이력은 activity_list가 같은 프로젝트를 지정해 읽는다.", `
    GET:v6/projects/:id/activity
  `),
  route("human", "공유 작업 규칙을 고치면 뒤에 열리는 모든 대화의 지시가 달라진다. project_rules_get_v6는 읽기만 제공한다.", `
    POST:v6/projects/:id/rules
  `),
  route("transport", "실행 중인 훅이 생성한 프로젝트 안내 파일의 최신 본문과 바이트 수를 받는다. 규칙을 읽는 도구에는 자동 생성된 문서 전체가 필요하지 않다.", `
    GET:v6/projects/:id/agents
  `),
  route("same", "세션을 여는 기존 화면도 session_create와 같은 담당·프로젝트·과업·초대·실행 위치 검사를 사용한다.", `
    POST:v6/projects/:id/sessions POST:terminal/sessions
  `),
  route("fallback", "상용 기능이 없는 서버의 안내 응답이다. 실제 업무는 상용 기능 정의표가 맡는다.", `
    GET:source-vis-policy GET:source-vis-policy/targets POST:source-vis-policy POST:source-vis-policy/backfill
    POST:source-vis-policy/delete
  `),
  route("human", "감사 자료의 내보내기 범위와 파일은 관리자 권한으로 확인한다.", `
    GET:audit-export.csv GET:audit-export/plan
  `),
  route("credential", "인증·기기·로컬 암호를 주고받는다. 감사나 기기 서명 검사를 거친다.", `
    GET:auth-config GET:auth/oidc/callback GET:auth/oidc/start GET:auth/providers GET:desktop-login
    GET:me/ai-accounts GET:me/ai-accounts/identity GET:me/ai-login/state GET:me/headless-login/state GET:me/logins
    GET:session/exchange GET:vault/mail GET:vault/pair/:id GET:vault/state GET:vault/uses POST:desktop-login
    POST:desktop-login/exchange POST:login POST:logout POST:me/ai-accounts/check POST:me/ai-accounts/device
    POST:me/ai-accounts/logout POST:me/ai-login/cancel POST:me/ai-login/import POST:me/ai-login/paste
    POST:me/ai-login/prepare POST:me/ai-login/start POST:me/headless-login/cancel POST:me/headless-login/paste
    POST:me/headless-login/start POST:me/oidc/unlink POST:password POST:terminal/ticket POST:vault/devices
    POST:vault/devices/:id/revoke POST:vault/groups POST:vault/groups/:id POST:vault/groups/:id/delete
    POST:vault/items POST:vault/items/:id POST:vault/items/:id/delete POST:vault/items/:id/people
    POST:vault/items/:id/reveal POST:vault/local-items POST:vault/mail POST:vault/mail/ack
    POST:vault/pair/:id/abort POST:vault/pair/:id/answer POST:vault/pair/:id/bundle POST:vault/pair/:id/finish
    POST:vault/pair/:id/offer POST:vault/pair/start POST:vault/teams/:id/move
  `),
  route("transport", "브라우저 실행기의 상태·전달 통로이다.", `
    GET:browser/host/stream POST:browser/host/reply POST:browser/host/reveal POST:browser/host/state
  `),
  route("transport", "파일과 미디어를 전송하거나 임시 전송권을 확인한다.", `
    GET:linear-assets/:file GET:me/nas/file GET:notion-assets/:file GET:sources/:id/original
    GET:transfer/files/blob/:sha GET:transfer/files/manifest POST:transfer/export POST:transfer/files/missing
    POST:transfer/upload PUT:me/nas/upload PUT:transfer/files/begin PUT:transfer/files/blob/:sha
    PUT:transfer/files/manifest PUT:transfer/files/merged PUT:transfer/files/placed
  `),
  route("transport", "기기 설치·저장소 정비·실행 상태는 실행 노드와 서비스의 절차에서 다룬다.", `
    GET:node-agent GET:nodes/:id/storage GET:nodes/:id/storage/artifact POST:node/session-host/ensure
    POST:nodes/:id/storage/auto POST:nodes/:id/storage/run
  `),
  route("human", "개인용 리브의 AI 계정, 읽을 채널과 비공개 초대 대상은 가입한 본인이 직접 확인한다.",
    "POST:me/personal-liv"),
  route("human", "기기 등록·삭제·토큰·공유와 사용 한도는 소유자가 확인한다.", `
    DELETE:nodes/:id GET:nodes POST:nodes POST:nodes/:id/enable POST:nodes/:id/guest POST:nodes/:id/guest/wake
    POST:nodes/:id/keep-awake POST:nodes/:id/name POST:nodes/:id/revoke-token POST:nodes/:id/rotate
    POST:nodes/:id/share POST:nodes/:id/stop-rule POST:nodes/:id/task-slots POST:nodes/guest POST:nodes/self-check
  `),
  route("transport", "상태 변경·사용량·전달 확인·대화 자료는 실행기와 연결된 요청에 한정한다.", `
    GET:notify/stream GET:terminal/sessions/:id/events GET:terminal/sessions/:id/file GET:terminal/sessions/:id/ls
    GET:terminal/sessions/:id/transcript GET:terminal/sessions/:id/upload-root GET:v6/sessions/:id/log
    GET:v6/sessions/:id/log/watermark POST:terminal/sessions/:id/active POST:terminal/sessions/:id/claude-uuid
    POST:terminal/sessions/:id/ended POST:terminal/sessions/:id/exited POST:terminal/sessions/:id/keys
    POST:terminal/sessions/:id/last-prompt POST:terminal/sessions/:id/mark-auxiliary
    POST:terminal/sessions/:id/mkdir POST:terminal/sessions/:id/prompt POST:terminal/sessions/:id/seen
    POST:terminal/usage POST:v6/sessions/:id/log PUT:terminal/sessions/:id/file
  `),
  route("human", "대화 실행·전환·참여·삭제와 재전송은 해당 대화와 기기에서 본인 선택을 확인한다.", `
    DELETE:terminal/sessions/:id DELETE:terminal/sessions/:id/place DELETE:v6/sessions/:id GET:terminal/sessions
    GET:terminal/sessions/:id GET:terminal/sessions/:id/outbox GET:terminal/sessions/:id/place
    GET:terminal/sessions/:id/prompts POST:terminal/session-trash
    POST:terminal/sessions/:id POST:terminal/sessions/:id/ai-login POST:terminal/sessions/:id/effect
    POST:terminal/sessions/:id/fork POST:terminal/sessions/:id/handoff POST:terminal/sessions/:id/leave
    POST:terminal/sessions/:id/leave-invite POST:terminal/sessions/:id/outbox/:oid/discard
    POST:terminal/sessions/:id/outbox/:oid/retry POST:terminal/sessions/:id/outbox/cancel
    POST:terminal/sessions/:id/place POST:terminal/sessions/:id/restore POST:terminal/sessions/:id/runtime
    POST:terminal/sessions/:id/switch-ai POST:terminal/sessions/theme POST:v6/sessions/:id/purge
    POST:v6/sessions/:id/resume
  `),
  route("human", "개인별 실행 계정·프로필 및 관리자용 대화 목록이다.", `
    GET:me/headless GET:terminal/admin/sessions GET:terminal/profiles POST:me/headless/prefs
    POST:me/headless/runner POST:me/headless/runner/replace POST:terminal/members/provision-os
    POST:terminal/profiles/provision
  `),
  route("ui", "화면 설정이나 최근 검색 상태에 쓰는 주소다.", `
    GET:terminal/config GET:terminal/prompts/search GET:terminal/session-log-policy GET:v6/search-log/summary
    POST:v6/search-log
  `),
  route("human", "기기의 실제 파일을 다루므로 파일별 소유권과 공개 범위를 확인해야 한다.", `
    DELETE:terminal/browse GET:terminal/browse GET:terminal/browse/file GET:terminal/browse/info
    GET:terminal/browse/moved GET:terminal/browse/similar POST:terminal/browse/mkdir POST:terminal/browse/rename
    POST:terminal/browse/trash/purge POST:terminal/browse/trash/restore PUT:terminal/browse/file
  `),
  route("ui", "사람의 세션 탐색 화면은 열람자·초대·보관 정책을 적용한 대화 원문과 부분 검색 결과를 보여 준다. 실행 번호 조회 권한으로 타인의 대화 원문을 제공하지 않는다.", `
    GET:v6/projects/:id/session-logs GET:v6/session-journal GET:v6/session-search
    GET:v6/session-search/hits GET:v6/session-search/messages GET:v6/sessions GET:v6/sessions/:id/subagents POST:v6/session-search/messages
  `),
  route("human", "내 대화 흔적의 일괄 삭제 범위와 실제 보관된 자격을 확인하는 화면이다. 작업 도구는 해당 실행과 내 과업만 확인한다.", `
    GET:terminal/session-ledger GET:v6/sessions/:id/footprint
  `),
];
