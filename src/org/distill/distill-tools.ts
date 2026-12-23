//  증류 배치 판이 부를 수 있는 도구(#6114) — 증류에 쓰는 도구만 열고 나머지는 닫는다.
//
//  왜: 증류 헤드리스 판은 라이블리 도구 600여 개와 하네스 기본 도구 26개를 다 받은 채 돌았다. 막는 것은 프롬프트의 금지 문장
//   («레포 · 워크트리 · 빌드에 손대지 마») 뿐이었고, 실측에서 증류 판이 레포 목록을 훑고 워크트리를 뜨거나(#1289, 왕복 2회 + 디스크)
//   whoami · project_get_v6 · slack_read_file 을 부르고(오류) codex 판이 시키지도 않은 session_rename 을 불렀다(2026-12-11 실측).
//   도구 목록 자체도 비용이다 — 판은 왕복마다 시스템 앞부분을 다시 읽는데, 2026-12-11 한 줄 응답 실측(claude 2.1.345 · 같은 계정)에서
//   앞부분이 기본 도구 26 + 라이블리 618 = 45,911 토큰 → 기본 도구 3 = 20,914 → 기본 도구 3 + 라이블리 14 = 10,891 토큰이었다.
//
//  규칙은 배치를 낼 때 작업 행에 적힌다(DISTILL_RULES → org_task.run_rules). 거는 것은 코어(node/task-rules.ts)다:
//   ① 라이블리 MCP — 게이트웨이가 그 판의 요청에 도구 상한을 건다(tools/list 에서 감추고 부를 수도 없다).
//   ② 하네스 기본 도구 — claude 판에 `--disallowedTools` 로 증류와 무관한 것을 닫는다. codex 는 같은 축의 플래그가 없어 ①만 받는다.
//   ③ 지식 저장 규약 — 근거 자료 필수 · 전체 교체 거절 · 짧은 응답(capabilities/knowledge/task-save.ts).
import { logger } from "../../log.js";
import { currentTenant } from "../tenant-context.js";
import type { TaskRules } from "../../node/task-rules.js";

/**
 * 증류 판이 쓰는 라이블리 도구. 넣는 기준 = 증류 프롬프트(distiller.ts 조각 · distill.ts 전역 프롬프트 · 바이너리 규칙)와 저장 응답의 안내가
 *  부르라고 하는 것 + 실측에서 증류가 쓴 조회(knowledge_search · knowledge_grep). 프롬프트가 새 도구를 부르게 되면 여기에도 넣어야 한다 —
 *  distill-tools.test.ts 가 프롬프트에 적힌 도구 이름이 전부 이 목록에 있는지 본다.
 *  ✗ 일부러 뺀 것: category_update(분류 정의 고치기는 사람 · 분류체계 일이다) · whoami · project_* · repo_* · slack_* · session_* ·
 *   activity_log 등 증류와 무관한 것 전부.
 */
export const DISTILL_MCP_TOOLS: readonly string[] = Object.freeze([
  // 자료 읽기
  "source_get", "source_artifact", "source_undistilled",
  // 겹침 판단 — 비슷한 지식 찾기 · 검색 · 읽기
  "knowledge_similar", "knowledge_search", "knowledge_grep", "knowledge_get",
  // 분류
  "category_list",
  // 쓰기 — 저장과 그 응답이 안내하는 후속(대체 · 제목 고치기 · 지식 사이 링크 · 분류 옮기기) · 옛 두 번 호출 레인의 연결
  "knowledge_save", "knowledge_set_lifecycle", "knowledge_set_title", "knowledge_link", "knowledge_link_category", "source_link_knowledge",
]);

/**
 * claude 판에서 닫는 기본 도구 — 파일 쓰기 · 웹 · 하위 에이전트 · 예약 · 워크트리 · 알림 · 스킬 · 계획 모드 같은 증류와 무관한 것.
 *  남는 것: Bash · Read(바이너리 자료 — 그림 · PDF 를 내려받아 본다. 2026-11~12 증류 판 258건 실측에서 쓰였다) · ToolSearch(라이블리
 *  도구가 미뤄 실릴 때 꺼낸다) · 옛 판에만 있는 읽기 보조(Glob · Grep · LS — 열어 둔다).
 *  ✓ 허용 목록(`--tools`)이 아니라 거부 목록(`--disallowedTools`)인 까닭: 샌드박스의 claude 는 이미지가 깐 판(stable — 시험 기록상 2.1.27x)이라
 *   새 플래그를 모를 수 있다. 모르는 플래그면 판이 통째로 실패한다. 거부 목록은 오래된 플래그이고 **모르는 이름은 무시된다**
 *   (2026-12-11 실측 — 없는 이름을 섞어도 오류 없이 Bash · Read · ToolSearch 만 남았다, 앞부분 45,911 → 20,914 토큰).
 *  새 기본 도구가 생기면 이 목록에 더한다 — 실행 기록(#6111)의 도구 이름별 호출 수로 본다.
 */
export const DISTILL_CLAUDE_DENY: readonly string[] = Object.freeze([
  "Task", "Agent", "Workflow", "SendMessage", "ListAgents", "TaskStop", "TaskOutput",
  "Write", "Edit", "MultiEdit", "NotebookEdit",
  "WebFetch", "WebSearch",
  "CronCreate", "CronDelete", "CronList", "ScheduleWakeup", "RemoteTrigger", "Monitor", "McpTaskCheck",
  "EnterWorktree", "ExitWorktree", "DesignSync", "LSP", "PushNotification", "ReportFindings",
  "Skill", "SlashCommand", "TodoWrite", "TodoRead", "AskUserQuestion", "EnterPlanMode", "ExitPlanMode", "KillShell", "BashOutput",
]);

/** 증류 잡의 크론 액션 — 헤드리스 배치만(세션 주입판 distill_sources 는 위탁 판을 만들지 않는다). */
export const DISTILL_ACTION = "distill_sources_headless";

/** 위탁 표식(requester_session) → 크론 잡 id. 크론 표식이 아니면 null. 표식 모양: `cron:<잡>` · `cron:<잡>#<레인>`. */
export function cronJobOfMarker(marker: unknown): string | null {
  const m = typeof marker === "string" ? marker : "";
  if (!m.startsWith("cron:")) return null;
  const job = m.slice(5).split("#")[0] ?? "";
  return job ? job : null;
}

/**
 * 증류 배치 하나에 딸린 규칙 — 배치를 낼 때 작업 행에 적는다(scheduler/actions/distill.ts).
 *  claude 인자는 쉼표로 이은 **한 인자**다. 가변인자 플래그라 뒤에 다른 `--플래그` 가 와야 끊긴다(판 명령은 둘 다 뒤에 `--output-format` ·
 *  `--mcp-config` 가 온다).
 */
export const DISTILL_RULES: TaskRules = Object.freeze({
  mcpTools: DISTILL_MCP_TOOLS,
  harnessArgs: { claude: ["--disallowedTools", DISTILL_CLAUDE_DENY.join(",")] },
  save: { label: "증류 배치", requireSource: true, noReplace: true, shortReply: true, narrowOwnOnly: true },
});

// ── 옛 행 ────────────────────────────────────────────────────────────────
//  규칙 칸이 생기기 전에 접수된 증류 배치는 표식만 있다. 업데이트할 때 대기 · 실행 중이던 것과, 새 판으로 바뀌는 동안 옛 판이 낸 것이다.
//   그 행도 전과 같은 규칙을 받게 표식 → 크론 잡 → 액션으로 알아본다. 켜짐은 보지 않는다 — 잡이 나중에 꺼져도 그 판은 증류 배치였다.
//  잡의 액션은 거의 안 바뀐다 — 짧게 담아 둔다(MCP 요청마다 DB 를 치지 않게).
//  ⚠ 열쇠에 워크스페이스를 넣는다 — 한 게이트웨이가 여러 워크스페이스를 받고, 잡 id(예: distill-sources-headless)는 워크스페이스마다 같다.
const TTL_MS = 5 * 60_000;
const MAX_ENTRIES = 2000;
type Hit<T> = { v: T; at: number };
const jobActions = new Map<string, Hit<string | null>>();
function remember<T>(m: Map<string, Hit<T>>, k: string, v: T, now: number): T {
  if (m.size >= MAX_ENTRIES) m.clear();
  m.set(k, { v, at: now });
  return v;
}

async function lookupJobAction(job: string): Promise<string | null> {
  const { itemsPool } = await import("../../db/client.js");
  const r = await itemsPool.query(`SELECT action FROM org_cron WHERE id=$1`, [job]);
  return (r.rows[0] as { action?: string } | undefined)?.action ?? null;
}

/** 시험이 DB 없이 판정을 잰다(주입). */
export interface DistillLookups {
  jobAction(job: string): Promise<string | null>;
  now(): number;
  /** 지금 요청의 워크스페이스(담아 둔 판정의 열쇠). */
  tenant(): string;
}
const live: DistillLookups = {
  jobAction: lookupJobAction, now: () => Date.now(),
  tenant: () => currentTenant()?.id ?? "",
};

async function jobActionOf(job: string, d: DistillLookups): Promise<string | null> {
  const now = d.now();
  const key = `${d.tenant()} ${job}`;
  const hit = jobActions.get(key);
  if (hit && now - hit.at < TTL_MS) return hit.v;
  return remember(jobActions, key, await d.jobAction(job), now);
}

/** 이 위탁(표식)이 증류 배치인가. 판정을 못 하면 false(닫지 않는다). */
export async function isDistillMarker(marker: unknown, d: DistillLookups = live): Promise<boolean> {
  const job = cronJobOfMarker(marker);
  if (!job) return false;
  try { return (await jobActionOf(job, d)) === DISTILL_ACTION; }
  catch (e) { logger.warn({ job, err: (e as Error)?.message }, "[distill] 위탁의 크론 잡을 못 읽음 — 증류 배치로 보지 않는다"); return false; }
}

/** 규칙 칸이 빈 위탁의 규칙 — 표식이 증류 배치면 DISTILL_RULES, 아니면 null. 던지지 않는다. */
export async function legacyDistillRules(marker: unknown, d: DistillLookups = live): Promise<TaskRules | null> {
  return (await isDistillMarker(marker, d)) ? DISTILL_RULES : null;
}

/** 시험용 — 담아 둔 판정을 비운다. */
export function resetDistillToolCache(): void { jobActions.clear(); }
