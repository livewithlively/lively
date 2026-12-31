// 에이전트가 가질 수 있는 도구(#6818 · 대표 결정 2026-12-24 «에이전트의 기본값은 일반 사용자의 세션 설정 · 권한과 같다»).
//  기준은 «새로 들어온 구성원 한 명의 AI 세션» 이다. 그 도구를 다 갖고, 여기에는 **빼는 것만** 까닭과 함께 적는다 — 라이블리에 도구가 늘면 사람과 함께 에이전트에게도 는다.
//   적는 도구가 새로 생기면 시험(member-tools.test)이 여기 넣을지 묻는다.
//
//   여기서 빼는 것        부르는 쪽이 사람이어야만 뜻이 있거나, 부르면 다른 사람의 이름 · 계정으로 일이 도는 도구. 책임자가 손발에서 골라도 받지 않는다
//   따로 다루는 것        되돌릴 수 없는 일 · 누가 보는지 바꾸기는 확인을 받고 한다(confirm-tools). 관리자 도구는 권한이 가른다(에이전트의 구성원은 관리자가 아니다)
//   좁은 자리            다른 조직 사람이 보는 대화에서는 이 기준을 쓰지 않는다 — 넓히기 전의 목록 그대로다(narrowToolAllowed)
import { toolCandidates, type ToolCandidate } from "../../mcp/mcp-surface.js";
import { ALWAYS_TOOLS } from "./access-spec.js";
import { CONFIRM_ONLY } from "./confirm-tools.js";
import { toolMeta } from "./service.js";

interface Left { /** 왜 빼나 — 설정 화면과 거절 글에 쓴다. */ why: string; names: readonly string[]; /** 이 이름으로 시작하는 것 전부 */ starts?: readonly string[]; /** 그래도 되는 것 */ except?: readonly string[] }
export const LEFT_OUT: readonly Left[] = [
  { why: "사람이 열어 둔 화면이나 작업 세션에 붙은 일이다. 에이전트의 실행에는 그 화면이 없다",
    starts: ["browser_", "vault_", "session_"], except: ["session_resources", "session_move"],
    names: ["me_liv_ask_secret", "me_liv_ask_choice", "me_liv_ask_upload", "project_bind_folder_v6", "project_rename_v6", "org_app_ui", "app_build_start", "app_server_deploy",
      "run_start", "run_say", "run_cancel", "run_place", "run_move"] },
  { why: "웍스 공통 안내는 구성원 본인의 대화에서 확인한다. 자기 업무와 트리거는 에이전트가 따로 설정한다",
    names: ["run_settings", "run_settings_preview", "run_settings_set"] },
  { why: "사람 한 명의 알림 · 프로필 · AI 계정에 관한 일이다",
    names: ["me_notifications", "me_notifications_read", "notify_feed", "notify_prefs", "notify_prefs_set", "project_my_status_v6", "me_liv_profile_set", "me_liv_record_answer", "me_aws_credentials", "me_connect_route_set",
      "me_connect_tools_set", "me_headless_login", "member_ai_connectors", "member_ai_connectors_refresh", "collect_claude_run", "collect_claude_run_get", "app_ai_account_set"] },
  { why: "계정을 잇고 끊는 일은 사람이 그 앱에 로그인하거나 비밀 값을 넣어야 끝난다. 에이전트가 쓸 계정은 책임자가 「에이전트」 화면에서 잇는다",
    names: ["me_credential_set", "me_credential_delete", "me_git_credential_set", "me_git_credential_delete", "me_oauth_connect", "me_oauth_disconnect",
      "org_connect_register", "org_connect_registration", "org_connect_unregister", "org_github_app_register", "org_slack_app_manifest", "org_outlook_admin_consent", "org_collect_scope_options", "org_alert_set",
      "org_github_connect", "org_google_collect_connect", "org_notion_collect_connect", "org_linear_collect_connect", "org_outlook_connect", "org_onedrive_connect", "org_dropbox_connect", "org_slack_disconnect", "collect_unit_find", "collect_unit_listing",
      ...["clickup", "dropbox", "figma", "github", "gitlab", "google", "linear", "notion", "onedrive", "outlook", "slack", "zotero"].map((app) => `org_${app}_collect_set`)] },
  { why: "사람이 라이블리 화면에서 하거나 앱의 코드 안에서 하는 일이라, 에이전트가 부르면 늘 거절되거나 비어 있다",
    names: ["task_review_get_v6", "task_review_request_v6", "knowledge_review_get", "knowledge_review_request", "category_delete", "project_purge_v6", "collect_units_sync", "collect_unit_update", "collect_unit_split", "org_liv_answers", "nas_manage", "broker_run", "me_session_secrets", "me_session_secret_delete",
      "app_notify", "app_call", "app_call_get", "app_signal", "app_signal_get", "app_signal_cancel", "app_ai_run", "app_ai_run_get", "app_ai_runs", "app_ai_run_cancel", "app_ai_targets", "app_ai_service_seat_set", "app_job_get", "app_jobs", "app_job_cancel",
      "agent_job_run", "agent_job_get", "agent_job_list", "agent_job_cancel", "delegate_status", "delegate_list", "delegate_logs", "delegate_cancel"] },
  { why: "에이전트의 도구 상한과 승인 밖에서 코드가 돌게 된다",
    names: ["delegate_run", "preview_env_set", "preview_env_ensure", "preview_env_stop", "preview_env_delete", "app_job_start", "me_app_grant", "me_app_revoke"] },
  { why: "워크스페이스를 만들거나 드나들거나 다른 워크스페이스와 잇는 일은 사람이 한다",
    names: ["workspace_create", "workspace_update", "workspace_delete", "workspace_leave", "workspace_people", "workspace_member_add", "workspace_member_remove", "workspace_invite", "workspace_invite_resend", "workspace_invite_resolve",
      "workspace_links_list", "workspace_link_set", "workspace_link_remove", "workspace_promotions_list", "workspace_promote", "workspace_promotion_resolve"] },
  { why: "볼 사람을 정해 둔 자료나 지식의 이름이 가려지지 않은 채 나온다",
    names: ["org_source_channels", "org_manager_findings", "org_distill_duty_category_preview"] },
];
const leftOut = (name: string): Left | null =>
  LEFT_OUT.find((l) => l.names.includes(name) || (!l.except?.includes(name) && (l.starts ?? []).some((p) => name.startsWith(p)))) ?? null;
/** 왜 못 갖나 — 가질 수 있으면 null. */
export const whyLeftOut = (name: string): string | null => leftOut(name)?.why ?? null;
/** 에이전트가 가질 수 있는 도구인가 — 이름만 본다. 관리자 도구를 가르는 것은 agentToolChoices 다. */
export const agentToolAllowed = (name: string): boolean => leftOut(name) === null;

/** 손발 후보의 묶음 — 화면이 묶어 보인다. */
export function toolGroupOf(name: string): string {
  const pre: Array<[RegExp, string]> = [[/^(knowledge|category|belief|domainmap|map)_|^(context_overview|debt_list|list_unmapped)$/, "지식"], [/^source_|^link_preview$/, "자료"], [/^(project|task|board)_|^content_restore$/, "프로젝트 · 태스크"],
    [/^activity_/, "활동"], [/^(repo|preview|stack)_/, "코드 저장소"], [/^db_/, "데이터"], [/^nas_|^file_|^shared_folder_/, "파일 · 공유 폴더"], [/^(team|workspace)_|^whoami$/, "사람 · 팀"], [/^bridge_/, "바깥 앱"],
    [/^(app|store)_|^me_app_/, "앱"], [/^me_/, "연결한 계정"], [/^(agent_job|run|delegate|broker)_/, "일 맡기기"], [/^(org|cron|collect|feed_target)_|^deleted_list$/, "워크스페이스 운영"]];
  return pre.find(([re]) => re.test(name))?.[1] ?? "그 밖";
}

export interface ToolChoice { name: string; title: string; description: string; group: string }
/** 관리자의 일인가 — 사람 · 정책 · 비밀 값 · 모두의 컴퓨터에 깔리는 것을 바꾸는 권한이 든다. 에이전트의 실행은 그 권한을 갖지 못한다(auth/permissions.runGrants). 무엇이 깔려 있는지 보는 것은 구성원 누구나 한다. */
const managersOnly = (c: Pick<ToolCandidate, "scope" | "need">): boolean =>
  (c.need ? c.need.perm === "admin" || c.need.perm === "secrets" || (c.need.perm === "harness" && c.need.level !== "read") : c.scope === "admin" || c.scope === "runtime");
/**
 * 에이전트가 가질 수 있는 도구 — 설정 화면이 고르는 목록이고, 실행의 상한이 이 안에서 정해진다.
 *  빼는 것: 위의 LEFT_OUT · 기록 도구와 ALWAYS_TOOLS(늘 켜져 있다 — 고르거나 뺄 수 있는 것처럼 보이지 않게) · 관리자의 도구(managersOnly) · 확인을 받고 쓰는 도구(고른다고 확인 없이 열리지 않는다). base 를 주면 그 이름도 뺀다(실행 접수는 능력 층의 이름 목록을 준다).
 */
export async function agentToolChoices(base: readonly string[] = []): Promise<ToolChoice[]> {
  const baseSet = new Set(base), out: ToolChoice[] = [];
  for (const c of toolCandidates()) {
    if (baseSet.has(c.name) || toolMeta(c.name) || ALWAYS_TOOLS.includes(c.name) || CONFIRM_ONLY.has(c.name) || !agentToolAllowed(c.name)) continue;
    if (managersOnly(c)) continue;
    out.push({ name: c.name, title: c.title, description: String(c.description ?? "").split("\n")[0].slice(0, 160), group: toolGroupOf(c.name) });
  }
  return out.sort((a, b) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name));
}
/** 손발로 받을 수 있는 이름(agent_define 이 본다). */
export async function agentToolNames(base: readonly string[] = []): Promise<Set<string>> {
  return new Set((await agentToolChoices(base)).map((c) => c.name));
}

// ── 다른 조직 사람이 보는 자리 ─────────────────────────────────────────────────────────────────
//  답을 바깥에서 보는 대화다. 여기서는 넓히기 전의 기준(#5827 · #6666)을 그대로 쓴다 — 여는 것만 적은 목록이라, 도구가 늘어도 저절로 들어오지 않는다.
//   읽기만 여는 워크스페이스 묶음에서도 부르는 사람 자신의 것 · 사람이 누를 링크 · 담긴 내용이 나오는 것(실행 로그 · 자료 표본 · 채널 이름)은 뺀다.
const NARROW_FAMILIES: readonly string[] = ["knowledge_", "source_", "project_", "task_", "board_", "activity_", "repo_", "team_", "file_", "nas_", "category_"];
const NARROW_SINGLES: ReadonlySet<string> = new Set(["db_query", "db_schema", "db_sources", "whoami", "context_overview", "debt_list", "list_unmapped", "session_move", "session_resources"]);
const NARROW_DENY: readonly RegExp[] = [
  /(_delete|_purge|_trash|_restore|_remove)(_v6)?$/,
  /^project_(set_access|set_members|list_set_members|list_set_teams|list_set_settings|list_delete|folder_delete|archive|status_template_(create|update|set_default))(_v6)?$/,
  /^repo_(create|delete|rename|deprecate|set_source|refresh)$/, /^category_(create|update|edge_set|group_upsert|set_repos)$/,
  /^knowledge_set_(wiki|searchable|lifecycle)$/, /^file_url$/, /^nas_manage$/, /^shared_folder_acl_set$/,
];
const WORKSPACE_READ_RE = /^(org|cron|collect|feed_target)_|^(shared_folder_acl_get|deleted_list)$/;
const WORKSPACE_READ_SKIP: ReadonlySet<string> = new Set(["org_app_ui", "org_slack_app_manifest", "org_outlook_admin_consent", "org_connect_registration", "org_collect_scope_options", "org_github_connect_status",
  "org_liv_answers", "org_mcp_server_presets", "org_http_tool_presets", "org_asset_prefs", "collect_claude_run_get", "collect_unit_find", "org_app_activity", "org_classifier_list",
  "org_connector_run_log", "org_auto_run_detail", "org_hooks", "org_tools", "org_harness_assets", "org_asset_members", "org_harness_rules", "org_distill_duty_preview", "org_distill_duty_category_preview", "org_source_channels", "org_manager_findings", "org_connector_members"]);
/** 그 자리에서도 저절로 켜지는 도구인가. reads 는 읽기만 하는 도구인가(mcp-surface 의 mutates === false) — 모르면 넘기지 않는다. */
export function narrowToolAllowed(name: string, reads = false): boolean {
  if (!agentToolAllowed(name)) return false;
  if (WORKSPACE_READ_RE.test(name)) return reads && !WORKSPACE_READ_SKIP.has(name);
  return (NARROW_SINGLES.has(name) || NARROW_FAMILIES.some((p) => name.startsWith(p))) && !NARROW_DENY.some((re) => re.test(name));
}
