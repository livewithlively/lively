// v6 project 데이터 접근 — 1급 엔티티 project▸task▸subtask(parent_id self-FK). 구 org_project + W ku 통합.
//  project = level='project'(팀원·카테고리·필요/산출지식 보유) | task/subtask = 하위 작업(구 W ku 대체).
//  itemsPool 직접 + q/one 헬퍼(domainmap/db) 재사용. 감사 org_content_audit(entity='project', entity_key=id).
import { dataStores } from "../db/data-stores.js";
import { itemsPool } from "../db/client.js";
import { q, one, withTx, type Db } from "../db/client.js";
import { assigneeIds, assignmentOf, taskParticipants } from "./task-assignees.js";
import type { CheckTaskAssignees } from "./task-participation.js";
import { listProjectFields, getFieldValuesForTasks } from "./task-field-store.js";
import { getTaskTags, getTaskTime, getTaskAttachments, getTaskChecklists } from "./task-detail-store.js"; // 프로젝트 노드(project.id)도 같은 task_tag_link/task_time_entry/task_attachment 테이블 사용
import { preserveDeletion, restoreOwned } from "../apps/recovery.js";
import { auditOrgContent, type WriteCtx } from "./content-audit.js";
// 필요지식 추천(벡터검색 #172) — 카테고리 인지 유사 지식 회수. knowledge-store 는 project-store 를 import 안 함(무순환).
import { findRecommendedKnowledge, type KnowledgeRecommendRow } from "./knowledge-store.js";
import { appScopeKnowledgeWhere } from "./knowledge-common.js";   // #5100 앱 맥락 범위 — 필요 · 산출 지식
// 아웃바운드 write-through(#177) — 로컬 편집을 외부 PM(ClickUp) 푸시 아웃박스에 적재. 커넥터는 project-store 우회라 루프 없음.
import { enqueueExternalPush, closeNoteOf } from "./external-outbox.js";
// 프로젝트 검색(#631) — knowledge 와 동일 seam. 검색 경로의 쿼리 벡터 리터럴만 toVectorLiteral 로 만든다.
import { toVectorLiteral } from "./embedding-provider.js";
import { releaseProjectDraft } from "./project-draft.js";
import { projectAccessMode } from "./project-access.js";
import { axisOn } from "./visibility-axes.js";
import { ensureInviteOnlyColumn, inviteOnlyColumnExists } from "./project-invite-column.js";   // #5598 롤 창 — 칸이 아직 없는 DB
import { logger } from "../log.js";
import { projectVisFor, projectVisPredicate, canSeeProjectRow, invalidateVisibilityCache, PROJECT_VIS_ALL, type ProjectVis, type Viewer } from "./visibility.js";
// 이름 걸쇠(#2031) — 순위표·다듬기 규칙은 순수 모듈에 두고 여기서는 집행만 한다(DB 무접촉 판정 = 표로 고정).
import { type ProjectNameSource } from "./project-name.js";
// 쓰기 경로 임베딩 비동기화(#1053) — 저장/수정 시 인라인 임베딩 대신 pending 마킹 후 백그라운드 스윕에 위임(knowledge 와 동형).
import { markEmbeddingPending, PROJECT_TARGET } from "./embedding-backfill.js";
import {
  type GrepPlan, parseGrep, parsePlainGrep, grepWhere, idEquals, exactFirst, titleFirst, grepExec, grepSnippet, previewBody, RRF_K, HYBRID_CANDIDATES, embedQuery,
} from "./search-util.js";

// 세션·폴더 바인딩(#1313 R21) — 구현은 project-session-store.ts 로 분리(터미널 척추가 PM 스토어 전체를 안 끌게).
//  기존 호출부 호환을 위해 여기서 **재수출**한다. 세션 경로(terminal/·sessions/·index.ts)는 그 모듈을 직결 import.
export {
  isProjectMember, sessionBoundToMemberProject, recordSessionProject, latestProjectForSession,
  SHARED_BINDING_MEMBER, upsertProjectFolderBinding, listProjectFolderBindings, removeProjectFolderBinding,
  findProjectsByOriginKey, projectAccessByFolder,
} from "./project-session-store.js";
export type { FolderSyncMode, ProjectFolderBinding, OriginProjectCandidate } from "./project-session-store.js";

// project(=level='project') 본문 컬럼 — task/subtask 도 같은 테이블이라 level 로 구분.
//  ⚠ invite_only(#5598)는 이 묶음에 **직접 적지 않는다** — 매니지드 롤은 새 코드가 서빙을 시작한 뒤에야 공용 DB 에 새 칸을 만든다
//   (project-invite-column.ts 머리말). 묶음에 박아 두면 그 몇 분 동안 프로젝트 행을 읽는 모든 조회가 «없는 칸» 으로 실패한다.
//   그래서 묶음은 함수다: 칸이 있으면 `invite_only`, 아직 없으면 `false AS invite_only`(초대제가 없던 때와 같은 답).
const PROJECT_BASE_COLS =
  `id, level, parent_id, name, description, status, status_raw, status_category, folder, created_by,
   list_id,
   priority, assignee, start_date, due_date,
   external_system, external_instance, external_id, external_url,
   sort, created_at, updated_at, completed_at, archived_at, trashed_at, name_source, draft`;
/** 프로젝트 행을 읽는 묶음(SELECT · RETURNING). alias 를 주면 칸마다 그 별칭을 붙인다. */
export function projectCols(alias?: string): string {
  const pre = alias ? alias + "." : "";
  const base = PROJECT_BASE_COLS.split(",").map((c) => pre + c.trim()).join(", ");
  return `${base}, ${inviteOnlyColumnExists() ? pre + "invite_only" : "false AS invite_only"}`;
}
/** 스냅샷 복원(restoreSnapshot)이 INSERT 할 **칸 이름** 묶음 — 식(`false AS …`)이 들어가면 안 된다. 칸이 없으면 그 이름을 뺀다. */
function projectColNames(): string {
  return inviteOnlyColumnExists() ? `${PROJECT_BASE_COLS}, invite_only` : PROJECT_BASE_COLS;
}

export interface ProjectRow {
  id: number; level: string; parent_id: number | null;
  name: string; description: string | null; status: string;
  // status_raw = 소스 원문 상태명(개방 어휘, 네이티브는 NULL). status_category = 정규 카테고리(backlog|unstarted|started|done|canceled).
  status_raw: string | null; status_category: string | null;
  folder: string | null; created_by: string | null;
  // 리스트 묶음(level='project' 행만 의미; task/subtask 는 NULL). 0~1개 리스트에 소속. project_list.id 또는 NULL(미분류).
  list_id: number | null;
  // 태스크 필드(task/subtask 행만 채워짐; project 행은 NULL). 기간은 'YYYY-MM-DD' 문자열(schema.ts 참조).
  priority: string | null; assignee: string | null;
  assignees?: string[];
  start_date: string | null; due_date: string | null;
  external_system: string | null; external_instance: string | null;
  external_id: string | null; external_url: string | null;
  sort: number; created_at: string; updated_at: string; completed_at: string | null;
  // #1851 — 아카이브 표식(보관 시각). NULL=평소 화면. 목록은 기본으로 이 행을 뺀다(ProjectFilter.archived).
  archived_at: string | null;
  // #1851 — 휴지통 표식(버린 시각). NULL=평소. 목록은 기본으로 이 행을 뺀다(ProjectFilter.trashed). 하드 삭제 전 단계.
  trashed_at: string | null;
  // #2031 — 이 이름을 누가 지었나(rule=첫 지시에서 자른 기계값 | agent | human). NULL=구 행 → 코드가 human 으로 읽는다.
  //  걸쇠(claimProjectName)가 이 값으로 "낮은 쪽이 높은 쪽을 못 덮는다"를 집행한다. 판정표는 v6/project-name.ts.
  name_source: string | null;
  // #4170 — 초안(세션 첫 지시로 기계가 막 만든 껍데기). true 면 목록 기본 뷰가 따로 뺀다. NULL = 아직 안 따져 본 구 행
  //  → false 로 읽는다. 들어가는 길은 createProject(draft) 하나, 나오는 길은 제목·본문 직접 수정 · 완료 · 명시 해제.
  draft: boolean | null;
  // #5598 — 초대제. true 면 만든 사람(created_by)과 팀원(project_member)만 본다(v6/visibility.ts privateProjectSql — 초안과 한 술어).
  //  들어가는 길은 createProject(워크스페이스의 새 프로젝트 공개 방식 · 명시값) · setProjectAccess(만든 사람이 바꾼다) 둘.
  //  task/subtask 행에서는 뜻이 없다(늘 false) — 판정은 뿌리 프로젝트로 한다.
  invite_only: boolean | null;
  members?: unknown[]; // listProjects 가 facepile 용으로 채움(상세 getProject 의 members 와 별개)
}

// append-only 감사(org_content_audit, entity='project') — 공유 헬퍼 위임.
const auditProject = (entityKey: string, op: string, before: unknown, after: unknown, ctx?: WriteCtx): Promise<void> =>
  auditOrgContent("project", entityKey, op, before, after, ctx);

// 쓰기 경로 임베딩 비동기화(#1053, 검색 #631) — 저장/수정 시 인라인 임베딩(HTTP, 느린 CPU 백엔드는 건당 수십 초)을
//  하지 않고, 행의 벡터를 비워 pending 으로 되돌린 뒤 백그라운드 스윕(runAutoBackfillSweep)이 배치로 채운다. 저장은
//  즉시 반환. 신규 행은 이미 NULL(=pending)이라 리셋은 no-op + nudge 만. off/실패는 no-op(스윕이 스키마 보장·수렴).
//  connector-mirror(ClickUp 미러)도 이 함수를 재사용한다(#624 트리거) — 그래서 export. 미러는 서브프로세스라
//  nudge=false(리셋만; 게이트웨이 post-sync 스윕이 드레인 — 서브프로세스에서 스윕을 돌리지 않기 위함).
export async function markProjectEmbeddingPending(id: number, opts?: { nudge?: boolean }): Promise<void> {
  await markEmbeddingPending(PROJECT_TARGET, id, opts?.nudge ?? true);
}

// 네이티브 status → 정규 카테고리(크로스툴: backlog|unstarted|started|done|canceled).
//  외부 미러 행의 카테고리는 커넥터가 소스 상태에서 직접 정한다(여기는 네이티브 active/done/todo/in_progress 만).
export function categoryOf(status: string): string {
  switch (status) {
    case "done": return "done";
    case "in_progress": return "started";
    case "active": return "started";
    case "todo": return "unstarted";
    case "backlog": return "backlog";
    default: return "unstarted";
  }
}

// 화면·외부 연결에서 쓰는 원래 표기를 project.assignee에 보존하고 개인별 담당도 한 번에 갱신한다.
async function replaceTaskAssignees(db: Db, taskId: number, ids: readonly string[]): Promise<void> {
  await dataStores.projects(db).query("DELETE FROM task_assignee WHERE task_id=$1", [taskId]);
  if (ids.length) await dataStores.projects(db).query(
    `INSERT INTO task_assignee(task_id,member_id,sort)
       SELECT $1, member_id, (ordinal-1)::int FROM unnest($2::text[]) WITH ORDINALITY AS t(member_id,ordinal)`,
    [taskId, ids]);
}

export async function syncTaskAssignees(taskId: number, assignees: string[]): Promise<void> {
  const ids = [...new Set(assignees.flatMap(assigneeIds))];
  await withTx(async db => {
    await db.query("SELECT id FROM project WHERE id=$1 FOR UPDATE", [taskId]);
    await replaceTaskAssignees(db, taskId, ids);
  });
}

// ── 조회 ──────────────────────────────────────────────────────────────────
// viewerVis = 공개범위 시행 기준 신원(#475→#1291). 지정 시 이 신원에게 안 보이는 리스트의 프로젝트를 숨긴다.
//  viewer('내 프로젝트' 필터)와 직교 — viewerVis 는 mine 여부와 무관하게 항상 적용된다.
//  ⚠ #1291 이후 규약: `null`=특권(admin·내부 경로, 필터 없음) / 문자열=그 멤버로 필터.
//   구 주석의 "MCP 는 신원 없이 전체 열람"은 사실이 아니었다 — MCP 도 bearer 신원이 항상 있어 이미 필터되고 있었다.
//   판정은 v6/visibility.ts 로 일원화한다(리스트 자기 설정 ∩ 상위 스페이스 — 상속을 한 곳에서만 계산).
// archived(#1851): exclude(기본 — 보관한 프로젝트는 평소 목록에서 빠진다) · include(전부) · only(아카이브 화면).
export type ArchivedFilter = "exclude" | "include" | "only";
export interface ProjectFilter { categoryId?: number; status?: string; viewer?: string; viewerVis?: Viewer; archived?: ArchivedFilter; trashed?: ArchivedFilter }

// ── 내 할 일(#1232) — 사람 축으로 뒤집은 태스크 조회. ─────────────────────
//  listProjects 는 `level='project'` 고정이라 "내가 맡은 태스크"를 프로젝트 가로질러 볼 방법이 없었다(프로젝트를
//  하나씩 열어야만 보였다). 대시보드 '내 할 일' 위젯이 쓰는 유일한 경로.
//  담당자 판정은 두 축의 합집합 — 단일 assignee 컬럼(primary)과 task_assignee n:n(섀도). 전환기라 둘 다 봐야
//   한쪽만 채워진 행(커넥터 미러 등)이 빠지지 않는다(syncTaskAssignees 주석 참조).
//  ⚠ 공개범위 — #1291 에서 방침을 뒤집었다. 예전엔 "배정됐는데 안 보인다"를 피하려 일부러 안 걸었는데,
//   가시성이 하드 경계가 된 이상 그 예외가 곧 우회로가 된다(잠긴 리스트의 태스크 제목이 여기로 샌다).
//   배정 자체가 열람 근거가 되지는 않는다 — 배정했는데 안 보인다면 그 사람을 리스트 대상에 넣는 게 올바른 해법이다.
//   (잠긴 리스트가 없으면 결과는 종전과 100% 동일 — 잠그기 전까지 아무 변화가 없다.)
//   남의 담당 태스크는 어떤 경우에도 이 쿼리에 들어오지 않는다.
export interface MyTaskRow extends ProjectRow { project_id: number | null; project_name: string | null; project_list_id: number | null }
const assignedMembers = "ARRAY(SELECT a.member_id FROM task_assignee a WHERE a.task_id=p.id ORDER BY a.sort,a.member_id) AS assignees";
export async function listMyTasks(memberId: string, limit = 200, viewer?: Viewer): Promise<MyTaskRow[]> {
  const me = String(memberId || "").trim();
  if (!me) return [];
  // 이 쿼리는 이미 조상 프로젝트(pr)를 조인해 두었으므로 그 list_id 로 바로 판정한다(별도 서브쿼리 불요).
  const visWhere = viewer === undefined ? "TRUE" : projectVisPredicate("pr.list_id", "pr.id", await projectVisFor(viewer));
  const cols = projectCols("p");
  const max = Math.min(500, Math.max(1, Math.trunc(limit) || 1));
  const batch = Math.max(100, max);
  const mine = new Map<number, MyTaskRow>();
  // 옛 표기의 후보만 SQL에서 추리고, 상세 화면과 같은 규칙으로 읽은 다음 개수 제한을 적용한다.
  // 인용한 이름이 일치해도 실제 담당이 아닐 수 있고, 배열 안의 공백이나 이스케이프 표기도 있다.
  const candidate = (col: string) => `(strpos(${col}, '[') > 0 OR strpos(${col}, $1)>0)`;
  const sql = `
    SELECT ${cols}, ${assignedMembers},
           pr.id AS project_id, pr.name AS project_name, pr.list_id AS project_list_id
      FROM project p
      -- 부모 1단(subtask 면 task, task 면 project) → 거기서 프로젝트 행을 확정.
      LEFT JOIN project par ON par.id = p.parent_id
      LEFT JOIN project pr ON pr.id = CASE WHEN p.level = 'subtask' THEN par.parent_id ELSE par.id END
     WHERE p.level IN ('task','subtask')
       AND ${visWhere}
       AND (${candidate("p.assignee")} OR EXISTS(SELECT 1 FROM task_assignee ta WHERE ta.task_id=p.id AND ${candidate("ta.member_id")}))
       AND p.status <> 'done'
       AND COALESCE(p.status_category, '') NOT IN ('done','canceled')
     -- 기한 있는 것 먼저(임박 순), 그다음 기한 없는 것 최신 갱신 순. due_date 는 TEXT 'YYYY-MM-DD' 라 사전식=시간순.
     ORDER BY (p.due_date IS NULL), p.due_date, p.updated_at DESC, p.id DESC
     LIMIT $2 OFFSET $3`;
  for (let offset = 0; ; offset += batch) {
    const { rows } = await itemsPool.query<MyTaskRow>(sql, [me, batch, offset]);
    for (const row of rows) {
      const assignees = taskParticipants(row);
      if (assignees.includes(me)) mine.set(row.id, { ...row, assignees });
      if (mine.size === max) return [...mine.values()];
    }
    if (rows.length < batch) return [...mine.values()];
  }
}

// ── 엣지 끝점의 가시성(#1308) ─────────────────────────────────────────────
//  `project_edge` 의 끝점은 **태스크일 수도 있다** — 의존(depends_on)은 태스크 간에도 걸리고, FK 가
//  `project(id)` 를 가리키는데 그 테이블엔 task/subtask 가 함께 산다. 그런데 태스크의 list_id 는 항상
//  NULL 이라 그대로 판정하면 "미분류 = 전원 열람" 규칙에 빠져 **잠긴 프로젝트의 태스크 이름이 엣지를
//  통해 샌다.** visibility.projectRowListId 와 같은 규칙으로 루트 프로젝트를 타고 올라가 판정한다.
const EDGE_ROOT_JOIN = `
       LEFT JOIN project epar ON epar.id = p.parent_id
       LEFT JOIN project eroot ON eroot.id = CASE WHEN p.level='subtask' THEN epar.parent_id
                                                  WHEN p.level='task'    THEN epar.id
                                                  ELSE p.id END`;
const EDGE_ROOT_LIST = "COALESCE(eroot.list_id, p.list_id)";
const EDGE_ROOT_ID = "COALESCE(eroot.id, p.id)";   // #5522 초안 판정용 — 같은 뿌리의 id

// ── 타임라인(간트)용 하위 작업 벌크 조회(#1305) ───────────────────────────
//  타임라인은 스코프 안 프로젝트 **전부**의 하위 작업을 한 화면에 계층(project▸task▸subtask)으로 그린다.
//  프로젝트마다 getProject 를 부르면 N+1 이 되고 — 그 함수는 팀원·카테고리·지식·엣지·필드·첨부까지 전부 읽는다 —
//  화면 하나에 수백 요청이 나간다. 여기서는 간트가 실제로 쓰는 컬럼만 한 쿼리로 훑는다.
//  루트 판정·공개범위는 listMyTasks 와 같은 규칙(부모 1단 조인 → 루트 프로젝트의 list_id 로 가시성 판정).
export interface ProjectTaskRow extends ProjectRow { project_id: number }
export async function listTasksForProjects(projectIds: number[], viewerVis?: Viewer): Promise<ProjectTaskRow[]> {
  const ids = [...new Set(projectIds.map(Number))].filter((n) => Number.isInteger(n) && n > 0);
  if (!ids.length) return [];
  const pv = viewerVis === undefined ? PROJECT_VIS_ALL : await projectVisFor(viewerVis);
  const cols = projectCols("p");
  // ⚠ 요청 id 는 이미 목록에서 걸러진 것들이지만, 여기서도 가시성을 다시 건다 — 주소창에 남의 프로젝트 id 를
  //  적어 넣으면 잠긴 리스트의 태스크 제목이 그대로 새는 우회로가 되기 때문(#1291 과 같은 이유).
  return q(itemsPool, `
    SELECT ${cols}, root.id AS project_id
      FROM project p
      LEFT JOIN project par ON par.id = p.parent_id
      JOIN project root ON root.id = CASE WHEN p.level='subtask' THEN par.parent_id ELSE p.parent_id END
                       AND root.level='project'
     WHERE p.level IN ('task','subtask')
       AND root.id = ANY($1)
       AND ${projectVisPredicate("root.list_id", "root.id", pv)}
     ORDER BY p.sort, p.id`, [ids]) as Promise<ProjectTaskRow[]>;
}

// ── 의존 엣지(#1308) ──────────────────────────────────────────────────────
/** level 을 가리지 않는 노드 1행. getProjectRow 는 level='project' 고정이라 태스크 끝점을 거부한다. */
export async function getNodeRow(id: number): Promise<ProjectRow | undefined> {
  return one(itemsPool, `SELECT ${projectCols()} FROM project WHERE id=$1`, [id]);
}

/** 주어진 노드들 사이에 걸린 엣지(기본 depends_on). 타임라인이 의존선을 그릴 때 쓰는 벌크 경로.
 *  **양쪽 끝이 모두 요청 집합 안에 있는 것만** 돌려준다 — 화면 밖 노드로 가는 선은 그릴 자리가 없다.
 *  가시성은 두 끝 모두에 건다(EDGE_ROOT_JOIN 주석 참조). */
export async function listEdgesForNodes(nodeIds: number[], viewerVis?: Viewer, relation = "depends_on"): Promise<Array<{ from_id: number; to_id: number; relation: string }>> {
  const ids = [...new Set(nodeIds.map(Number))].filter((n) => Number.isInteger(n) && n > 0);
  if (!ids.length) return [];
  const pv = viewerVis === undefined ? PROJECT_VIS_ALL : await projectVisFor(viewerVis);
  const vis = (alias: string) => projectVisPredicate(`COALESCE(${alias}root.list_id, ${alias}.list_id)`, `COALESCE(${alias}root.id, ${alias}.id)`, pv);
  const rootJoin = (alias: string) => `
       LEFT JOIN project ${alias}par ON ${alias}par.id = ${alias}.parent_id
       LEFT JOIN project ${alias}root ON ${alias}root.id = CASE WHEN ${alias}.level='subtask' THEN ${alias}par.parent_id
                                                                WHEN ${alias}.level='task'    THEN ${alias}par.id
                                                                ELSE ${alias}.id END`;
  const rows = await q(itemsPool, `
    SELECT pe.from_project_id AS from_id, pe.to_project_id AS to_id, pe.relation
      FROM project_edge pe
      JOIN project pf ON pf.id = pe.from_project_id ${rootJoin("pf")}
      JOIN project pt ON pt.id = pe.to_project_id   ${rootJoin("pt")}
     WHERE pe.relation = $2
       AND pe.from_project_id = ANY($1) AND pe.to_project_id = ANY($1)
       AND ${vis("pf")} AND ${vis("pt")}`, [ids, relation]);
  return rows.map((r) => ({ from_id: Number(r.from_id), to_id: Number(r.to_id), relation: String(r.relation) }));
}

/** 자동 재스케줄(#1308) — 선행이 Δ일 움직였을 때 후행 체인을 같은 Δ 로 민다.
 *  방향 규약: `from --depends_on--> to` = from 이 to 에 의존 → **to 가 선행(blocking), from 이 후행(blocked)**.
 *  명세(clickup-gantt-view-spec-1067 §11)를 따르되 그쪽 함정은 빼고 규칙을 하나로 고정한다:
 *   · 이동량은 **델타 시프트**(gap 보존)다 — 선행 종료에 붙이는 스냅이 아니다.
 *   · 전제조건 — 후행에 start_date 가 없으면 밀 자리가 없으므로 그 가지는 건너뛴다(전파도 멈춘다).
 *   · 순환은 visited 로 끊는다. 클릭업은 순환 방지를 문서화하지 않았지만 우리는 명시적으로 막는다.
 *   · '화면에 보이는 것만 민다'는 클릭업의 경로별 이원성은 재현하지 않는다 — 항상 체인 전체.
 *  날짜 산술은 SQL 의 date + int 로 한다(컬럼이 'YYYY-MM-DD' TEXT 라 JS 파싱을 거치면 TZ 함정이 생긴다). */
export async function rescheduleDependents(anchorId: number, deltaDays: number, ctx?: WriteCtx): Promise<ProjectRow[]> {
  const delta = Math.trunc(Number(deltaDays));
  if (!Number.isFinite(delta) || delta === 0) return [];
  const moved: ProjectRow[] = [];
  const visited = new Set<number>([Number(anchorId)]);
  let frontier: number[] = [Number(anchorId)];
  // 층 단위 BFS — 한 층이 통째로 밀린 뒤 그 층을 선행으로 삼아 다음 층으로 간다.
  while (frontier.length) {
    const rows = await q(itemsPool,
      `SELECT pe.from_project_id AS id FROM project_edge pe
        WHERE pe.relation='depends_on' AND pe.to_project_id = ANY($1)`, [frontier]);
    const next: number[] = [];
    for (const r of rows) {
      const id = Number(r.id);
      if (visited.has(id)) continue;   // 순환·중복 방지
      visited.add(id);
      const after: ProjectRow | undefined = await one(dataStores.projects(itemsPool), `
        UPDATE project
           SET start_date = to_char(start_date::date + $2::int, 'YYYY-MM-DD'),
               due_date   = CASE WHEN due_date IS NULL THEN NULL
                                 ELSE to_char(due_date::date + $2::int, 'YYYY-MM-DD') END,
               updated_at = now()
         WHERE id = $1 AND start_date IS NOT NULL
       RETURNING ${projectCols()}`, [id, delta]);
      if (!after) continue;            // start 가 없어 못 민 가지 — 여기서 전파도 멈춘다
      await auditProject(String(id), "reschedule", { anchor: anchorId, deltaDays: delta }, { start_date: after.start_date, due_date: after.due_date }, ctx);
      moved.push(after);
      // 자기 due 가 있어야 다음 후행을 밀 근거가 된다(선행 조건).
      if (after.due_date) next.push(id);
    }
    frontier = next;
  }
  return moved;
}

export async function listProjects(filter: ProjectFilter = {}): Promise<ProjectRow[]> {
  await ensureInviteOnlyColumn();   // 행 읽기 묶음이 칸을 읽는다(롤 창 — project-invite-column.ts). 뷰어 없는 내부 경로도 여기서 잰다
  const params: unknown[] = [];
  let join = "";
  // 가시 리스트 집합을 **한 번** 계산해 세미조인으로 붙인다(#1291). 행마다 서브쿼리를 평가하는 대신
  //  수십 행짜리 리스트 테이블을 1회 훑는다 — 보드는 프로젝트 수백 행을 한 번에 그리므로 이 차이가 크다.
  const pv = filter.viewerVis === undefined ? PROJECT_VIS_ALL : await projectVisFor(filter.viewerVis);
  // 카테고리 필터 = 소속 리스트의 카테고리 상속(#541 후속 — project_category 대체). 프로젝트→리스트→카테고리.
  //  list_id NULL(미분류) 프로젝트는 카테고리가 없어 자연히 제외. (#1631 space 폐기 — 공간으로 좁히기는 함께 사라졌다.)
  if (filter.categoryId != null) {
    params.push(filter.categoryId);
    join = `JOIN project_list plc ON plc.id=p.list_id AND plc.category_id=$${params.length}`;
  }
  const wh: string[] = [`p.level='project'`];
  if (filter.status) { params.push(filter.status); wh.push(`p.status=$${params.length}`); }
  // viewer 지정(웹 '내 프로젝트') → 생성자이거나 팀원인 것만.
  if (filter.viewer) {
    params.push(filter.viewer);
    wh.push(`(p.created_by=$${params.length} OR EXISTS(SELECT 1 FROM project_member pmv WHERE pmv.project_id=p.id AND pmv.member_id=$${params.length}))`);
  }
  wh.push("p.folder IS DISTINCT FROM '__board_anchor__'"); // 보드 커스텀 컬럼 앵커(숨김 프로젝트) 제외
  // 아카이브(#1851) — 기본은 **뺀다**. 보관은 '평소 화면에서 치운다'는 뜻이라 보드·사이드바·자동 스코프 어디에도
  //  안 보이는 게 맞고, 보려면 호출자가 archived=include|only 로 명시한다(새 셸 사이드바는 include 로 받아 스스로 가른다).
  const arch: ArchivedFilter = filter.archived || "exclude";
  if (arch === "exclude") wh.push("p.archived_at IS NULL");
  else if (arch === "only") wh.push("p.archived_at IS NOT NULL");
  // 휴지통(#1851) — 같은 규칙. 버린 프로젝트는 어디에도 안 보이고 휴지통 화면(trashed=include 로 받아 화면이 가른다)에만.
  const tr: ArchivedFilter = filter.trashed || "exclude";
  if (tr === "exclude") wh.push("p.trashed_at IS NULL");
  else if (tr === "only") wh.push("p.trashed_at IS NOT NULL");
  // 공개범위 시행(#475→#1291) — 안 보이는 리스트의 프로젝트는 뺀다. 미분류(list_id NULL)는 잠글 상위가 없어 전원 열람.
  //  #5522 — 단 **남의 초안**은 뺀다(만든 사람 · 팀원만 본다). 판정은 리스트와 한 술어다.
  wh.push(projectVisPredicate("p.list_id", "p.id", pv));
  const where = `WHERE ${wh.join(" AND ")}`;
  // DISTINCT — 다중 카테고리 매핑 시 조인 중복 제거. ORDER BY 컬럼은 SELECT DISTINCT 대상에 포함.
  //  members = facepile 용 스칼라 서브쿼리(org_member 표시명 조인, 정렬 보존).
  const cols = projectCols("p");
  return q(itemsPool,
    `SELECT DISTINCT ${cols},
       CASE WHEN p.raw->>'orderindex' ~ '^-?[0-9.]+$' THEN (p.raw->>'orderindex')::float8 END AS ext_orderindex,
       COALESCE((SELECT jsonb_agg(jsonb_build_object('member_id', pm.member_id, 'display_name', m.display_name) ORDER BY pm.sort, pm.member_id)
         FROM project_member pm LEFT JOIN org_member m ON m.id=pm.member_id WHERE pm.project_id=p.id), '[]'::jsonb) AS members,
       (SELECT count(*) FROM project c WHERE c.parent_id=p.id AND c.level='task') AS task_count,
       (SELECT count(*) FROM project c WHERE c.parent_id=p.id AND c.level='task' AND c.status='done') AS task_done_count,
       COALESCE((SELECT jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'color', t.color) ORDER BY lower(t.name))
         FROM task_tag_link l JOIN task_tag t ON t.id=l.tag_id WHERE l.task_id=p.id), '[]'::jsonb) AS tags
     FROM project p ${join} ${where} ORDER BY p.updated_at DESC`, params);
}

export interface ProjectDetail extends ProjectRow {
  members: unknown[];
  tasks: unknown[];
  categories: unknown[];
  knowledge: { required: unknown[]; produced: unknown[] };
  edges: { outgoing: unknown[]; incoming: unknown[] }; // 프로젝트↔프로젝트(project_edge) — outgoing=선행(이 프로젝트가 follow_up 하는 대상), incoming=후속(이 프로젝트를 follow_up 하는 것).
  fields: unknown[]; // 커스텀 필드(클릭업형 컬럼) 정의 — 루트 프로젝트 단위. 값은 각 task 의 field_values 에.
  tags: unknown[]; // 프로젝트 자체 태그(클릭업식 메타) — task_tag_link 를 project.id 로 사용.
  time: unknown; // 프로젝트 시간추적 { entries, total_seconds, running } — task_time_entry 를 project.id 로 사용.
  repos: string[]; // 관련 레포 이름(project_repo) — AGENTS.md '관련 레포' + '내 컴퓨터에서 작업' 모달 기본값.
  list: { id: number; name: string; color: string | null } | null; // 소속 리스트(미분류면 null) — 상세 '리스트' 필드 표시용.
  field_values: Record<string, unknown>; // #541: 프로젝트 행 자신의 커스텀필드 값(ClickUp 최상위 태스크 값 — 메타패널 표시).
  attachments: unknown[]; // #541: 이 프로젝트 행의 task_attachment(ClickUp 첨부/인라인 이미지 이관).
  checklists: unknown[]; // #6921: 이 프로젝트 행의 체크리스트(ClickUp 최상위 작업의 checklists[]). 종전엔 저장만 되고 어디에도 안 나왔다(태스크 상세는 level=task|subtask 만 연다).
}

// viewer(#1291) — 이 신원에게 안 보이는 프로젝트면 **없는 것처럼** undefined 를 돌려준다(호출부가 404 로 바꾼다).
//  403 이 아니라 404 인 이유: "권한이 없다"는 응답 자체가 '그 id 의 프로젝트가 존재한다'는 사실을 알려준다.
export async function getProject(id: number, viewer?: Viewer): Promise<ProjectDetail | undefined> {
  await ensureInviteOnlyColumn();   // 롤 창 — 행 읽기 묶음이 칸을 읽는다
  const project: ProjectRow | undefined = await one(itemsPool,
    `SELECT ${projectCols()} FROM project WHERE id=$1 AND level='project'`, [id]);
  if (!project) return undefined;
  // ⚠ 여기서 list_id 를 손으로 견주지 않는다 — 단건 판정의 SoT(canSeeProjectRow)가 리스트와 초안(#5522)을 함께 본다.
  if (viewer !== undefined && !(await canSeeProjectRow(id, viewer))) return undefined;
  const pv = viewer === undefined ? PROJECT_VIS_ALL : await projectVisFor(viewer);

  // 팀원(project_member) — 표시명은 org_member, 상태메시지는 (프로젝트,사람) 단위(pm.status_message)로 읽는다.
  //  프로젝트1의 상태가 프로젝트2에 그대로 보이지 않게 — 전역(org_member.status_message)이 아니라 이 프로젝트 행의 값.
  const members = await q(itemsPool,
    `SELECT pm.member_id, pm.role, pm.sort, pm.added_at, m.display_name, pm.status_message
     FROM project_member pm LEFT JOIN org_member m ON m.id=pm.member_id
     WHERE pm.project_id=$1 ORDER BY pm.sort, pm.member_id`, [id]);

  // 작업 위계 — 2단계 페치: task(parent=project) → subtask(parent IN task ids). 중첩 배열로 조립.
  const taskRows: ProjectRow[] = await q(itemsPool,
    `SELECT ${projectCols("p")}, ${assignedMembers} FROM project p WHERE parent_id=$1 AND level='task' ORDER BY sort, id`, [id]);
  const taskIds = taskRows.map((t) => t.id);
  let subtaskRows: ProjectRow[] = [];
  if (taskIds.length) {
    subtaskRows = await q(itemsPool,
      `SELECT ${projectCols("p")}, ${assignedMembers} FROM project p WHERE parent_id=ANY($1) AND level='subtask' ORDER BY sort, id`, [taskIds]);
  }
  // 커스텀 필드(클릭업형 컬럼) — 정의는 루트 프로젝트 단위, 값은 (field,task) 단위. 한 번에 페치해 task 트리에 매핑(N+1 회피).
  //  #541: 프로젝트 행 자신의 값도 함께(ClickUp 최상위 태스크=우리 project 행 — 표시 표면은 상세 메타패널).
  const fields = await listProjectFields(id);
  const allTaskIds = [id, ...taskIds, ...subtaskRows.map((s) => s.id)];
  const valueRows = fields.length && allTaskIds.length ? await getFieldValuesForTasks(allTaskIds) : [];
  const valuesByTask = new Map<number, Record<string, unknown>>();
  for (const r of valueRows) {
    let m = valuesByTask.get(r.task_id);
    if (!m) { m = {}; valuesByTask.set(r.task_id, m); }
    m[String(r.field_id)] = r.value;
  }
  // 태그 — 리스트뷰 행에 칩으로 표시(프론트가 최대 2 + "+N"). allTaskIds 한 번에 페치 후 매핑.
  const tagsByTask = new Map<number, unknown[]>();
  if (allTaskIds.length) {
    const tagRows = await q(itemsPool,
      `SELECT l.task_id, t.id, t.name, t.color FROM task_tag_link l JOIN task_tag t ON t.id=l.tag_id
       WHERE l.task_id = ANY($1) ORDER BY lower(t.name)`, [allTaskIds]);
    for (const r of tagRows as Array<{ task_id: number; id: number; name: string; color: string | null }>) {
      let a = tagsByTask.get(r.task_id); if (!a) { a = []; tagsByTask.set(r.task_id, a); }
      a.push({ id: r.id, name: r.name, color: r.color });
    }
  }
  const withValues = (row: ProjectRow) => ({ ...row, assignees: taskParticipants(row), field_values: valuesByTask.get(row.id) ?? {}, tags: tagsByTask.get(row.id) ?? [] });

  const tasks = taskRows.map((t) => ({
    ...withValues(t),
    subtasks: subtaskRows.filter((s) => s.parent_id === t.id).map(withValues),
  }));

  // 카테고리(도메인) — 소속 리스트에서 상속(#541 후속 — 프로젝트 단위 project_category 대체). 리스트 미지정/미분류면 0건.
  //  AGENTS.md 도메인 줄·지식추천·상세 표시가 이 필드를 소비 → 리스트 카테고리만 바꾸면 자동 반영.
  const categories = await q(itemsPool,
    `SELECT pl.category_id, c.key, c.name
     FROM project p JOIN project_list pl ON pl.id=p.list_id JOIN category c ON c.id=pl.category_id
     WHERE p.id=$1`, [id]);

  // 필요/산출 지식(project_knowledge JOIN knowledge) — relation 으로 분리.
  //  #5100 — 앱 맥락 범위가 걸린 요청은 범위 밖 지식을 싣지 않는다(공개범위 배선은 별도 — appScopeKnowledgeWhere 머리말).
  const kParams: unknown[] = [id];
  const kInScope = await appScopeKnowledgeWhere(viewer, kParams, "k");
  const kRows = await q(itemsPool,
    `SELECT pk.name, pk.relation, k.title, k.injection, k.provenance, k.lifecycle
     FROM project_knowledge pk JOIN knowledge k ON k.name=pk.name
     WHERE pk.project_id=$1 AND ${kInScope} ORDER BY pk.relation, pk.name`, kParams);
  const knowledge = {
    required: kRows.filter((r) => r.relation === "required"),
    produced: kRows.filter((r) => r.relation === "produced"),
  };

  // 프로젝트↔프로젝트 엣지(project_edge) — 양방향. outgoing: 이 프로젝트(from) → 대상(to=선행). incoming: 다른(from) → 이 프로젝트(to=후속).
  const [outRows, inRows] = await Promise.all([
    // ⚠ 이웃 프로젝트의 이름·상태가 그대로 실려 나가므로 여기에도 공개범위를 건다(#1291) —
    //  안 그러면 내 프로젝트에서 잠긴 프로젝트로 엣지를 걸어 이름을 읽는 우회로가 된다.
    q(itemsPool,
      `SELECT pe.relation, pe.to_project_id AS project_id, p.name AS project_name, p.status, p.level
       FROM project_edge pe JOIN project p ON p.id=pe.to_project_id ${EDGE_ROOT_JOIN}
       WHERE pe.from_project_id=$1 AND p.folder IS DISTINCT FROM '__board_anchor__'
         AND ${projectVisPredicate(EDGE_ROOT_LIST, EDGE_ROOT_ID, pv)}
       ORDER BY pe.relation, lower(p.name)`, [id]),
    q(itemsPool,
      `SELECT pe.relation, pe.from_project_id AS project_id, p.name AS project_name, p.status, p.level
       FROM project_edge pe JOIN project p ON p.id=pe.from_project_id ${EDGE_ROOT_JOIN}
       WHERE pe.to_project_id=$1 AND p.folder IS DISTINCT FROM '__board_anchor__'
         AND ${projectVisPredicate(EDGE_ROOT_LIST, EDGE_ROOT_ID, pv)}
       ORDER BY pe.relation, lower(p.name)`, [id]),
  ]);
  const edgeMap = (r: Record<string, unknown>) => ({ project_id: Number(r.project_id), project_name: r.project_name, status: r.status, level: r.level, relation: r.relation });
  const edges = { outgoing: outRows.map(edgeMap), incoming: inRows.map(edgeMap) };

  // 프로젝트 자체의 태그·시간추적·첨부(클릭업식 메타) — 태스크와 동일 테이블을 project.id 로 사용.
  //  첨부(#541): ClickUp 최상위 태스크의 attachments[] 가 이 project 행의 task_attachment 로 이관됨.
  const [tags, time, attachments, checklists] = await Promise.all([getTaskTags(id), getTaskTime(id), getTaskAttachments(id), getTaskChecklists(id)]);

  // 관련 레포(project_repo) — 레포 레지스트리 이름 배열(AGENTS.md '관련 레포' + 모달 기본값).
  const repoRows = await q(itemsPool, `SELECT repo FROM project_repo WHERE project_id=$1 ORDER BY sort, repo`, [id]);
  const repos = repoRows.map((r) => r.repo);

  // 소속 리스트(있으면 표시명·색) — 상세 페이지 '리스트' 필드용. 미분류면 null.
  const list = project.list_id != null
    ? ((await one(itemsPool, `SELECT id, name, color FROM project_list WHERE id=$1`, [project.list_id])) ?? null)
    : null;

  return {
    ...project, list, members, tasks, categories, knowledge, edges, fields, tags, time, repos,
    // #541: 프로젝트 행 자신의 커스텀필드 값 + 이관 첨부(상세 메타패널·첨부 섹션 소비).
    field_values: valuesByTask.get(id) ?? {}, attachments, checklists,
  };
}

// ── 프로젝트 쓰기 ─────────────────────────────────────────────────────────
/** 같은 사람이 같은 이름으로 이 시간 안에 또 만들면 '사고'로 보고 먼저 만든 것을 돌려준다(#1819). */
export const CREATE_DEDUPE_SEC = 30;

export async function createProject(
  input: {
    name: string; description?: string; folder?: string; members?: string[]; list_id?: number | null;
    /** 이름 기반 중복 차단(#1819)을 끈다 — **세션마다 자기 프로젝트를 가져야 하는 자동 생성**에만 쓴다(#1867).
     *  그 경로는 이름이 임시값("새 작업")이라 서로 같다: 30초 안에 두 세션을 열면 dedupe 가 **같은 프로젝트를
     *  돌려줘 두 세션이 한 폴더를 공유**한다(2026-08-25 dev 실측 — 빈 세션과 슬래시 세션이 project/2009 를 공유).
     *  사람이 이름을 지어 만드는 경로에서는 절대 끄지 마라 — 그 자리는 IME 이중 Enter·에이전트 재시도가 실재한다. */
    dedupe?: boolean;
    /** 이 이름을 누가 지었나(#2031). 생략=human — **사람이 지은 이름으로 간주**한다(에이전트가 못 덮는다).
     *  첫 지시에서 기계가 자른 임시 이름을 넣는 자동 생성 경로만 'rule' 을 준다(그것만 나중에 다듬어진다). */
    name_source?: ProjectNameSource;
    /** 초안으로 만든다(#4170) — 첫 지시로 **기계가 이름을 지은** 껍데기에만 준다(name_source='rule' 과 짝). 생략=false. */
    draft?: boolean;
    /** 초대제로 만든다(#5598) — true = 만든 사람과 팀원만 본다 · false = 리스트 공개범위만 탄다.
     *  **생략 = 워크스페이스의 새 프로젝트 공개 방식**(v6/project-access.ts — 기본 초대제)을 따른다. 사람이 만드는 길(웹 · MCP ·
     *  첫 지시 자동 생성)은 전부 생략해서 한 규칙을 탄다. 만든 사람(ctx.actor)이 없으면 늘 false 다 — 볼 사람이 없는 프로젝트가 된다. */
    invite_only?: boolean;
  },
  ctx?: WriteCtx,
): Promise<ProjectRow> {
  // folder = 평범한 선택 컬럼값(물리 폴더 생성 없음). TODO: 필요 시 capability 계층에서 createProjectFolder 선행.
  //  list_id = 소속 리스트(영역). nullable(웹은 미지정 허용, MCP 는 capability 에서 필수). FK 는 project_list(ON DELETE SET NULL).
  //
  // ── 중복 생성 차단(#1819) ────────────────────────────────────────────────
  //  같은 사람이 **같은 이름**을 몇 초 안에 두 번 만들면 그건 의도가 아니라 사고다 — 이미 만들어진 것을 돌려준다.
  //  실측(2026-08-20): 한글 이름을 치고 Enter 를 누르면 IME 조합 확정 Enter 와 진짜 Enter 가 잇달아 들어와
  //   같은 밀리초에 프로젝트가 두 개 생겼다(#1818/#1819 · #1806/#1807 · #1812/#1813). 그 입구(웹 사이드바)는
  //   따로 고쳤지만, 입구는 넷이고 앞으로도 는다(웹 모달·인라인 행·MCP·REST) — 그래서 **여기**서 구조로 막는다.
  //   에이전트 재시도(응답을 못 받고 다시 호출)도 같은 사고이므로 창을 초 단위로 넉넉히 잡는다.
  //  창 밖의 동명 프로젝트는 그대로 만들어진다(같은 이름을 일부러 여럿 두는 것은 사람의 자유다).
  //
  //  ⚠ **사전 조회만으로는 못 막는다** — 사고의 실제 모습이 '같은 밀리초에 도착한 두 요청'이라(위 실측 세 쌍의
  //   created_at 간격은 0.15~0.2ms) 둘 다 조회에서 아무것도 못 보고 둘 다 INSERT 한다. 그래서 조회와 삽입을
  //   한 트랜잭션에 넣고 (테넌트·만든이·이름) 키로 **직렬화**한다. 자문 락은 클러스터 전역이므로 키에 테넌트를
  //   반드시 섞는다(안 섞으면 남의 워크스페이스가 같은 이름을 만들 때 서로 기다린다).
  // 초대제(#5598) — 트랜잭션 밖에서 정한다(설정 조회가 자문 락을 쥔 채 기다리지 않게). 만든 사람이 없으면 닫지 않는다.
  //  생략값은 «프로젝트 공개범위 축이 켜져 있고 · 방식이 초대제» 일 때만 닫는다. 축이 꺼진 워크스페이스에서는 아무것도 가려지지
  //   않아 화면도 «나만 봅니다» 라고 말하지 않는다(web/lib/proj-access.ts) — 그런데 표시만 조용히 찍어 두면, 나중에 축을 켜는 순간
  //   그동안 전원이 보던 프로젝트가 한꺼번에 닫힌다. 만들 때 화면이 말한 것이 그 프로젝트의 약속이다.
  //  방식은 보관값이 아니라 지금 값으로 읽는다(project-access.ts projectAccessMode fresh — 열린 채 태어난 프로젝트는 되돌릴 수 없다).
  //  칸이 아직 없는 DB(롤 창 — project-invite-column.ts)에서는 표시를 찍을 자리가 없다 → 닫지 않고 종전처럼 만든다(그 칸을 INSERT 에서 뺀다).
  const hasInviteCol = await ensureInviteOnlyColumn();
  //  #5827 1단계 — 에이전트(이어진 구성원)가 만든 프로젝트는 열린 채로 만든다. 초대제로 태어나면 그 에이전트만 보고, 책임자 · 관리자도 못 보며
  //   에이전트는 공개 범위를 바꾸는 손발이 없다(격리 리뷰 R4 F3 — 대표 결정: 에이전트가 한 일은 모두 본다).
  const byAgent = !!ctx?.actor && !!(await itemsPool.query(`SELECT 1 FROM agent a WHERE to_jsonb(a)->>'member_id' = $1 LIMIT 1`, [ctx.actor]).catch(() => ({ rows: [] }))).rows[0];
  const inviteOnly = !ctx?.actor || !hasInviteCol || byAgent ? false
    : input.invite_only !== undefined ? input.invite_only === true
    : (await axisOn("project")) && (await projectAccessMode({ fresh: true })) === "invite";
  const made = await withTx(async (c): Promise<{ row: ProjectRow; deduped: boolean }> => {
    await c.query(
      `SELECT pg_advisory_xact_lock(hashtext(coalesce(current_setting('app.tenant_id', true),'') || '|' || $1))`,
      [`${ctx?.actor ?? ""}|${input.name}`]);
    const dup: ProjectRow | undefined = input.dedupe === false ? undefined : await one(c,
      `SELECT ${projectCols()} FROM project
        WHERE level='project' AND name=$1 AND created_by IS NOT DISTINCT FROM $2
          AND created_at > now() - ($3 || ' seconds')::interval
        ORDER BY id DESC LIMIT 1`,
      [input.name, ctx?.actor ?? null, String(CREATE_DEDUPE_SEC)]);
    if (dup) return { row: dup, deduped: true };
    const fresh: ProjectRow = await one(dataStores.projects(c),
      `INSERT INTO project(level, name, description, folder, list_id, created_by, status, status_category, name_source, draft${hasInviteCol ? ", invite_only" : ""}, created_at, updated_at)
       VALUES('project',$1,$2,$3,$4,$5,'active','started',$6,$7${hasInviteCol ? ",$8" : ""},now(),now())
       RETURNING ${projectCols()}`,
      [input.name, input.description ?? null, input.folder ?? null, input.list_id ?? null, ctx?.actor ?? null,
       input.name_source ?? "human", input.draft === true, ...(hasInviteCol ? [inviteOnly] : [])]);
    return { row: fresh, deduped: false };
  });
  // 이미 있던 것을 돌려주는 길에서는 뒷일(팀원 등록·감사·외부 푸시·임베딩)을 다시 하지 않는다 — 첫 생성이 이미 했다.
  if (made.deduped) return made.row;
  const row = made.row;
  // #5522 · #5598 — 비공개(초안 · 초대제)는 만든 사람과 팀원만 본다. 남의 «숨은 프로젝트» 캐시(15초)에 이 프로젝트가 아직 없으므로 버린다.
  if (row.draft === true || row.invite_only === true) invalidateVisibilityCache();
  // 팀원 초기 등록(project_member).
  //  ⚠ ON CONFLICT 에 tenant_id 를 넣지 마라 — 이 PK 는 (tenant_id, …) 로 **재작성되지 않는다**
  //   (project_id 가 project.id 대리키를 가리키는 FK 라 이미 전역 유일 — db/tenant-column.ts isNaturalKey ⓑ).
  //   넣으면 컬럼은 있는데 제약이 없어 42P10 으로 members 동반 생성이 전부 죽는다(#1821 실측).
  //   회귀 방어: db/tenant-column.test.ts 의 "재작성 제외 테이블" 테스트.
  for (const memberId of input.members ?? []) {
    await dataStores.projects(itemsPool).query(
      `INSERT INTO project_member(project_id, member_id, role, added_at)
       VALUES($1,$2,'member',now()) ON CONFLICT (project_id, member_id) DO NOTHING`,
      [row.id, memberId]);
  }
  await auditProject(String(row.id), "insert", null, row, ctx);
  await enqueueExternalPush(row.id, "upsert", ctx); // 외부 푸시(create) — 드레인이 컨테이너/부모 해소 후 ClickUp 생성+링크백.
  await markProjectEmbeddingPending(row.id); // #631/#1053 검색 임베딩 — pending 마킹(백그라운드 스윕이 채움)
  return row;
}

// 프로젝트 본문 1행(자식·정션 조인 없이) — 소유권 확인 등 가벼운 조회용. 없으면 undefined.
export async function getProjectRow(id: number): Promise<ProjectRow | undefined> {
  await ensureInviteOnlyColumn();   // 롤 창 — 뷰어 없이 부르는 내부 경로(스케줄러 · 세션)가 가장 먼저 닿는 읽기다
  return one(itemsPool, `SELECT ${projectCols()} FROM project WHERE id=$1 AND level='project'`, [id]);
}

// 리스트(영역) 1행 — 생성 시 list_id 유효성 확인용(없으면 undefined → capability 가 400).
export async function getProjectListRow(id: number): Promise<{ id: number; name: string } | undefined> {
  return one(itemsPool, `SELECT id, name FROM project_list WHERE id=$1`, [id]);
}

// 내 상태 메시지(이 프로젝트 한정) 저장 — project_member.status_message 를 (project,member) 단위로 갱신.
//  팀원 행이 없으면(생성자라서 멤버 미등록 등) 만들어 둔다. 빈 문자열은 NULL 로 저장(상태 없음).
export async function setProjectMemberStatus(projectId: number, memberId: string, message: string | null): Promise<string | null> {
  const msg = (message ?? '').trim() || null;
  await dataStores.projects(itemsPool).query(
    `INSERT INTO project_member(project_id, member_id, status_message) VALUES($1,$2,$3)
     ON CONFLICT (project_id, member_id) DO UPDATE SET status_message=EXCLUDED.status_message`,
    [projectId, memberId, msg]);
  return msg;
}

// 공유 폴더 경로 영속 — 기존 folder 컬럼 값 갱신(스키마 불변, 데이터 쓰기). 라우트가 lazy 생성 시 호출.
export async function setProjectFolder(id: number, folder: string, ctx?: WriteCtx): Promise<void> {
  const before: ProjectRow | undefined = await one(itemsPool,
    `SELECT ${projectCols()} FROM project WHERE id=$1 AND level='project'`, [id]);
  if (!before) throw new Error(`프로젝트 #${id} 없음`);
  if (before.folder === folder) return;
  await dataStores.projects(itemsPool).query(`UPDATE project SET folder=$2, updated_at=now() WHERE id=$1`, [id, folder]);
  await auditProject(String(id), "set_folder", { folder: before.folder }, { folder }, ctx);
}

// 전체와 하위 과업 모두 같은 범위 보관·감사·삭제 트랜잭션을 쓴다. 외부 반영은 커밋 후에만 보낸다.
async function deleteProjectTree(id:number, root:boolean, ctx?:WriteCtx):Promise<ProjectRow> {
  await ensureInviteOnlyColumn();
  const before=await withTx(async db=>{
    const row:ProjectRow|undefined=await one(db,
      `SELECT ${projectCols()} FROM project WHERE id=$1 AND level=ANY($2::text[]) FOR UPDATE`,
      [id,root?["project"]:["task","subtask"]]);
    if(!row) throw new Error(`${root?"프로젝트":"작업"} #${id} 없음`);
    await preserveDeletion(db,"project",String(id),row,ctx);
    await dataStores.projects(db).query("DELETE FROM project WHERE id=$1",[id]);
    return row;
  });
  invalidateVisibilityCache();
  if(before.external_id) await enqueueExternalPush(id,"delete",ctx,before.external_id);
  return before;
}

export async function deleteProject(id: number, ctx?: WriteCtx): Promise<ProjectRow> {
  return deleteProjectTree(id,true,ctx);
}
export async function deleteTaskNode(id: number, ctx?: WriteCtx): Promise<ProjectRow> {
  return deleteProjectTree(id,false,ctx);
}

export async function restoreProject(before: Record<string, unknown>, ctx?: WriteCtx): Promise<ProjectRow> {
  await ensureInviteOnlyColumn();
  const after=await withTx(db=>restoreOwned<ProjectRow>(db,"project",String(before.id),projectColNames(),before,ctx));
  invalidateVisibilityCache();
  await markProjectEmbeddingPending(after.id);
  return after;
}

/**
 * opts.keepDraft — 완료로 바꿔도 초안 표시를 그대로 둔다. **서버 안의 자동 정리 전용**이다(scheduler/actions/project-gc.ts).
 *  완료가 초안을 푸는 까닭은 «사람이나 세션이 그 일을 끝냈다» 는 뜻이기 때문이다. 방치돼서 기계가 닫는 것은 그 뜻이 아니고,
 *  초안은 만든 사람과 팀원만 보는 상태(본문에 첫 지시 원문이 있다 — v6/visibility.ts)라 거기서 풀면 정리가 곧 전원 공개가 된다.
 *  ⚠ 이 값은 입력 스키마(MCP · REST)에 없다 — 부르는 사람이 고르는 값이 아니다. 핸들러가 호출 경로를 보고 넘긴다.
 */
export async function updateProjectStatus(id: number, status: string, ctx?: WriteCtx, statusRaw?: string | null,
  opts: { keepDraft?: boolean } = {}): Promise<ProjectRow> {
  const before: ProjectRow | undefined = await one(itemsPool,
    `SELECT ${projectCols()} FROM project WHERE id=$1 AND level='project'`, [id]);
  if (!before) throw new Error(`프로젝트 #${id} 없음`);
  // done → 완료시각 기록, active 복귀 → 완료시각 해제. 완료는 초안(#4170)도 끝낸다 — 끝난 일은 정리할 껍데기가 아니다
  //  (keepDraft 는 예외 — 위 머리말).
  // status_raw = 리스트 커스텀 상태명(개방 어휘, #475). undefined=무변경(기존 보존), null=해제, 그 외=설정.
  const rawGiven = statusRaw !== undefined;
  const after: ProjectRow = await one(dataStores.projects(itemsPool),
    `UPDATE project SET status=$2, status_category=$3,
       status_raw = CASE WHEN $5::bool THEN $4 ELSE status_raw END,
       completed_at=CASE WHEN $2='done' THEN now() ELSE NULL END,
       draft = CASE WHEN $2='done' AND NOT $6::bool THEN false ELSE draft END, updated_at=now()
     WHERE id=$1 RETURNING ${projectCols()}`, [id, status, categoryOf(status), statusRaw ?? null, rawGiven, opts.keepDraft === true]);
  await auditProject(String(id), "set_status", before, after, ctx);
  if (before.draft === true && after.draft !== true) invalidateVisibilityCache();   // #5522 초안이 풀렸다 — 곧바로 보이게
  // 외부 푸시(status) — 드레인이 ClickUp 상태 PUT. 닫힘 전이면 근거 노트를 실어 코멘트로 남긴다.
  await enqueueExternalPush(id, "upsert", ctx, null, closeNoteOf(before.status_category, after.status_category, ctx));
  return after;
}

// 아카이브(#1851) — 프로젝트를 통째로 보관(archived_at=now())하거나 되돌린다(NULL). 삭제가 아니다: 태스크·팀원·지식 연결·
//  세션 전부 그대로고, 목록(listProjects 기본 exclude)과 새 셸 사이드바에서만 빠진다. 감사는 op='archive'|'unarchive'.
export async function setProjectArchived(id: number, archived: boolean, ctx?: WriteCtx): Promise<ProjectRow> {
  const before: ProjectRow | undefined = await one(itemsPool,
    `SELECT ${projectCols()} FROM project WHERE id=$1 AND level='project'`, [id]);
  if (!before) throw new Error(`프로젝트 #${id} 없음`);
  if (!!before.archived_at === archived) return before;   // 이미 그 상태 — 멱등(감사도 남기지 않는다)
  const after: ProjectRow = await one(dataStores.projects(itemsPool),
    `UPDATE project SET archived_at = CASE WHEN $2::bool THEN now() ELSE NULL END, updated_at=now()
     WHERE id=$1 AND level='project' RETURNING ${projectCols()}`, [id, archived]);
  await auditProject(String(id), archived ? "archive" : "unarchive", before, after, ctx);
  return after;
}

// 휴지통(#1851) — 프로젝트를 통째로 버리거나(trashed_at=now()) 되돌린다(NULL). 행은 남는다 — 하드 삭제는 완전 삭제(deleteProject)에서.
//  세션 묶음은 capability 가 함께 처리한다(sessions/session-trash-ops). 감사 op='trash'|'untrash'.
export async function setProjectTrashed(id: number, trashed: boolean, ctx?: WriteCtx): Promise<ProjectRow> {
  const before: ProjectRow | undefined = await one(itemsPool,
    `SELECT ${projectCols()} FROM project WHERE id=$1 AND level='project'`, [id]);
  if (!before) throw new Error(`프로젝트 #${id} 없음`);
  if (!!before.trashed_at === trashed) return before;
  const after: ProjectRow = await one(dataStores.projects(itemsPool),
    `UPDATE project SET trashed_at = CASE WHEN $2::bool THEN now() ELSE NULL END, updated_at=now()
     WHERE id=$1 AND level='project' RETURNING ${projectCols()}`, [id, trashed]);
  await auditProject(String(id), trashed ? "trash" : "untrash", before, after, ctx);
  return after;
}

/** 본문을 고치기 시작한 글(description_base)과 지금 DB 의 본문이 **꼬리 덧붙임 말고 다른 데서** 어긋났다(#4084).
 *  덮어쓰면 남의 수정이 사라지므로 저장하지 않고 던진다 — 부른 쪽(capability)이 409 로 바꿔 화면이 사람에게 묻게 한다. */
export class ProjectBodyConflictError extends Error {
  constructor(id: number) { super(`프로젝트 #${id} 본문이 다른 곳에서 바뀌었습니다`); this.name = "ProjectBodyConflictError"; }
}

// 프로젝트 이름/설명 수정(level='project'). 주어진 키만 변경(부재=무변경, description null=해제).
//  append_description: 전체 교체 대신 기존 본문 끝에 이어쓰기(원문 보존·보강). description 과 상호배타(capability 가 게이트).
//  description_base(#4084): description(전체 교체)과 함께 오면 **가드 저장**이다 — 화면이 고치기 시작한 글을 같이 보내,
//   그 사이 세션이 append 로 붙인 꼬리를 살려 합친다(아래 SQL). 꼬리가 아닌 곳이 바뀌었으면 ProjectBodyConflictError.
export async function updateProject(
  id: number,
  patch: Partial<{ name: string; description: string | null; append_description: string; description_base: string | null;
    priority: string | null; assignee: string | null; start_date: string | null; due_date: string | null;
    draft: boolean }>,
  ctx?: WriteCtx,
): Promise<ProjectRow> {
  const before: ProjectRow | undefined = await one(itemsPool,
    `SELECT ${projectCols()} FROM project WHERE id=$1 AND level='project'`, [id]);
  if (!before) throw new Error(`프로젝트 #${id} 없음`);
  const sets: string[] = [];
  const vals: unknown[] = [];
  const set = (col: string, v: unknown) => { vals.push(v); sets.push(`${col}=$${vals.length}`); };
  // 이름을 명시적으로 고치는 길은 **의도된 개명**이다(웹 인라인 편집 · 사람이 시켜서 부르는 에이전트) —
  //  그래서 출처를 human 으로 올린다(#2031). 그 뒤로는 자동 이름짓기가 이 프로젝트를 건드리지 않는다.
  //  기계의 임시 이름(rule)은 createProject 로, 에이전트의 자동 이름(agent)은 claimProjectName 으로 들어온다.
  if (patch.name !== undefined) { set("name", patch.name); set("name_source", "human"); }
  // 초안 해제(#4170)에 쓸 «제목·본문이 실제로 바뀌나» 식 — 아래 본문 분기가 채운다. SET 의 오른쪽은 **바뀌기 전** 값을
  //  보므로 같은 문장 안에서 새 값과 옛 값을 견줄 수 있다(읽고-판정하고-쓰기 사이에 끼는 append 가 없다).
  const changed: string[] = [];
  if (patch.name !== undefined) changed.push(`name IS DISTINCT FROM $${vals.length - 1}`);
  // 가드 저장(#4084) — 곁칸 본문 편집은 **일하는 세션 옆에서** 돈다. 세션은 append 로 본문 끝에 기록을 붙이는데 사람의
  //  자동저장은 통째 교체라, 그 사이에 붙은 기록을 지운다. 그래서 화면이 «고치기 시작한 글»을 함께 보내면:
  //   · 지금 본문이 그 글로 **시작**한다(= 그 뒤에 꼬리만 붙었다) → 새 글 + 그 꼬리. 같으면 꼬리는 빈 문자열이다.
  //   · 아니다(앞·중간이 바뀌었다) → 아무것도 안 쓰고 충돌로 던진다(WHERE 가 행을 못 잡는다).
  //   · ★기준이 **빈 글**이면 «시작한다» 가 늘 참이다(빈 문자열은 모든 글의 앞부분) — 그대로 두면 남이 그 사이 쓴 글에
  //     내 글이 구분 없이 들러붙고(`World`+`Hello`) 성공으로 보고된다(격리 리뷰 2026-09-20). 빈 기준은 **지금도 비어
  //     있을 때만** 통과시킨다 — 빈 본문에 누가 먼저 썼으면 그건 꼬리가 아니라 충돌이다.
  //  읽고-판정하고-쓰면 그 사이에 또 append 가 낀다 — 판정과 합치기를 **UPDATE 한 문장**에 둔다(append 와 같은 이유).
  let bodyGuard = "";
  if (patch.description !== undefined && patch.description_base !== undefined) {
    vals.push(patch.description ?? ""); const pn = `$${vals.length}`;
    vals.push(patch.description_base ?? ""); const pb = `$${vals.length}`;
    const merged = `NULLIF(${pn} || substr(COALESCE(description,''), char_length(${pb}) + 1), '')`;
    sets.push(`description = ${merged}`);
    changed.push(`description IS DISTINCT FROM ${merged}`);
    bodyGuard = ` AND (CASE WHEN ${pb} = '' THEN COALESCE(description,'') = '' ELSE left(COALESCE(description,''), char_length(${pb})) = ${pb} END)`;
  }
  else if (patch.description !== undefined) {
    set("description", patch.description);
    changed.push(`description IS DISTINCT FROM $${vals.length}`);
  }
  // append 모드 — 기존 본문 보존 후 끝에 이어붙인다. 읽고-쓰기 경합을 피하려 SQL 에서 원자적 concat:
  //  빈/NULL 본문이면 구분자 없이 그대로, 아니면 빈 줄(newline×2)로 문단 분리. description(교체)과는 상호배타(capability 게이트).
  else if (patch.append_description !== undefined) {
    vals.push(patch.append_description);
    const p = `$${vals.length}`;
    sets.push(`description = CASE WHEN description IS NULL OR description = '' THEN ${p} ELSE description || chr(10) || chr(10) || ${p} END`);
    changed.push("true");   // 이어쓰기는 늘 본문을 바꾼다(빈 append 는 capability 가 막는다)
  }
  if (patch.priority !== undefined) set("priority", patch.priority);
  if (patch.assignee !== undefined) set("assignee", patch.assignee);
  if (patch.start_date !== undefined) set("start_date", patch.start_date);
  if (patch.due_date !== undefined) set("due_date", patch.due_date);
  // 초안(#4170) — 명시값이 있으면 그 값, 없으면 **제목이나 본문이 실제로 바뀔 때** 초안에서 나온다(사람이 고쳤든 AI 가
  //  project_update_v6 로 정리했든). 같은 글을 다시 저장하는 자동저장은 바뀐 게 없으니 초안 그대로다.
  // ⚠ #5522 — 명시값은 **false(공개하기)만** 받는다. 초안은 만든 사람과 팀원만 보는 상태라, true 를 받아 주면
  //  아무나 남의 프로젝트를 초안으로 되돌려 모두에게서 숨길 수 있다(«한 번 올라가면 돌아가지 않는다» 도 깨진다).
  if (patch.draft === false) set("draft", false);
  else if (changed.length) sets.push(`draft = CASE WHEN draft AND (${changed.join(" OR ")}) THEN false ELSE draft END`);
  if (!sets.length) return before; // 패치 비어있음 — no-op
  sets.push("updated_at=now()");
  vals.push(id);
  const after: ProjectRow | undefined = await one(dataStores.projects(itemsPool),
    `UPDATE project SET ${sets.join(", ")} WHERE id=$${vals.length} AND level='project'${bodyGuard} RETURNING ${projectCols()}`, vals);
  // 행은 있는데(before) UPDATE 가 못 잡았다 = 가드가 막았다. 같은 패치의 다른 키도 함께 안 쓰인다(반쪽 저장 없음).
  if (!after) throw new ProjectBodyConflictError(id);
  await auditProject(String(id), "update", before, after, ctx);
  if (before.draft === true && after.draft !== true) invalidateVisibilityCache();   // #5522 초안이 풀렸다 — 곧바로 보이게
  await enqueueExternalPush(id, "upsert", ctx); // 외부 푸시(name/desc/필드) — 드레인이 ClickUp PUT.
  // 이름/설명이 '실제로 바뀐' 경우에만 재임베딩 — 필드 존재(patch)가 아니라 before↔after 값 비교. no-op·미변경 저장,
  //  잦은 웹 인라인편집·MCP·ClickUp writeback 이 텍스트를 그대로 실어보내도 헛임베딩 방지(임베딩 부하 = 실제 텍스트 변경 수). #624/#631
  if (after.name !== before.name || (after.description ?? null) !== (before.description ?? null))
    await markProjectEmbeddingPending(id);
  return after;
}

// 프로젝트 이름 **걸쇠**(#2031) — `source` 가 지금 출처를 이길 때만 이름을 바꾸고, 이겼는지 돌려준다.
//
//  왜 SQL 한 방인가: 읽고-판정하고-쓰면 그 사이에 다른 쓰는 자리가 낀다(이름 쓰는 자리가 셋이다 — 자동 생성·
//   웹 편집·에이전트 이름짓기). 순위 비교를 UPDATE 의 WHERE 에 넣으면 판정과 쓰기가 한 문장이라 낄 틈이 없다.
//   순위표는 v6/project-name.ts 의 RANK 와 **같은 값**이어야 한다 — 한쪽만 바꾸면 DB 와 코드가 다르게 판정한다.
//  반환 applied=false 의 뜻은 둘이다: ⓐ 졌다(이미 같거나 높은 출처가 지었다) ⓑ 그런 프로젝트가 없다.
//   둘 다 **실패가 아니다** — 호출자는 지금 이름을 그대로 두면 된다(이름은 화면 표시값이지 작업이 아니다).
//  세션 이름 걸쇠(sessions/session-state.claimSessionLabel)와 같은 꼴이다. 다른 점은 소유자 게이트가 여기 없다는
//   것 — 프로젝트는 개인 소유가 아니라 공개범위(visibility)로 통제하고, 그 판정은 capability 가 앞에서 한다.
export async function claimProjectName(
  id: number, name: string, source: ProjectNameSource, ctx?: WriteCtx,
): Promise<{ applied: boolean; project: ProjectRow | null }> {
  const before: ProjectRow | undefined = await one(itemsPool,
    `SELECT ${projectCols()} FROM project WHERE id=$1 AND level='project'`, [id]);
  if (!before) return { applied: false, project: null };
  const after: ProjectRow | undefined = await one(dataStores.projects(itemsPool),
    `UPDATE project SET name=$2, name_source=$3, updated_at=now()
      WHERE id=$1 AND level='project' AND ($3='human' OR ${nameRankSql("$3")} > ${nameRankSql("COALESCE(name_source,'human')")})
      RETURNING ${projectCols()}`, [id, name, source]);
  if (!after) return { applied: false, project: before };
  await auditProject(String(id), "update", before, after, ctx);
  await enqueueExternalPush(id, "upsert", ctx);   // 외부 푸시(name) — 드레인이 ClickUp PUT.
  if (after.name !== before.name) await markProjectEmbeddingPending(id);
  return { applied: true, project: after };
}

/** 이름 출처의 순위(SQL 식) — v6/project-name.ts 의 RANK 와 같은 값이어야 한다. 프로젝트·태스크 걸쇠가 같은 표를 쓴다. */
const nameRankSql = (expr: string): string =>
  `CASE ${expr} WHEN 'human' THEN 4 WHEN 'agent' THEN 3 WHEN 'session' THEN 2 ELSE 1 END`;

// 태스크 이름 **걸쇠**(#4418) — claimProjectName 의 태스크 판. 같은 순위표, 같은 «한 문장 판정».
//
//  왜: 세션이 맡은 태스크의 이름을 세션 이름으로 따라 바꾸던 판정이 «태스크 이름 == 직전 세션 이름» 이었다. 그런데
//   ⓐ **태스크에서 연 세션**은 세션 이름이 태스크 이름에서 오므로 두 값이 늘 같아, 사람이 지은 태스크 이름을 세션이 지은
//     이름으로 오인해 덮었다(#4418 관측: 「앱 붙였다 떼기」).
//   ⓑ 세션이 **스스로 만든** 태스크는 반대로 규칙 이름 끝의 말줄임(…)을 떼고 만들어 두 값이 늘 달라, 따라가야 할 때 못 갔다
//     (보드에 첫 지시를 자른 이름이 그대로 남았다).
//   이름 글자로 «누가 지었나» 를 추측해서 생긴 일이다 — 세션 이름 걸쇠(#1979)가 고친 것과 같은 병이라 같은 처방을 쓴다:
//   출처를 칸(name_source)에 남기고 순위로 판정한다. 세션이 만든 태스크는 'session' 으로 태어나고(createTask), 사람이
//   이름을 실제로 바꾸면 'human' 이 된다(updateTask). **출처가 비어 있으면 사람 이름으로 본다** — 이 칸 이전의 태스크와
//   사람이 만든 태스크가 여기 온다(따라가지 않는 쪽이 안전하다).
//  반환 applied=false 는 실패가 아니다(졌거나 없는 태스크) — 호출자는 그대로 두면 된다.
export async function claimTaskName(
  id: number, name: string, source: ProjectNameSource, ctx?: WriteCtx,
  stillAssigned?: (db: import("pg").PoolClient) => Promise<boolean>,
): Promise<{ applied: boolean; task: ProjectRow | null }> {
  const { before, after, events } = await withTx(async db => {
    if (stillAssigned && !await stillAssigned(db)) return { before: undefined, after: undefined, events: [] };
    const before: ProjectRow | undefined = await one(db,
      `SELECT ${projectCols()} FROM project WHERE id=$1 AND level IN ('task','subtask') FOR UPDATE`, [id]);
    if (!before) return { before, after: undefined, events: [] };
    const after: ProjectRow | undefined = await one(dataStores.projects(db),
      `UPDATE project SET name=$2, name_source=$3, updated_at=now()
        WHERE id=$1 AND level IN ('task','subtask') AND ($3='human' OR ${nameRankSql("$3")} > ${nameRankSql("COALESCE(name_source,'human')")})
        RETURNING ${projectCols()}`, [id, name, source]);
    return { before, after, events: after ? await stageTaskWrite(db, before, after, ctx) : [] };
  });
  if (!after || !before) return { applied: false, task: before ?? null };
  await auditProject(String(id), "update", before, after, ctx);
  await enqueueExternalPush(id, "upsert", ctx);   // 외부 푸시(name) — 드레인이 ClickUp PUT.
  if (after.name !== before.name) await markProjectEmbeddingPending(id);
  await sendTaskEvents(events);
  return { applied: true, task: after };
}

// ── 보드(프로젝트 목록) 커스텀 컬럼 ───────────────────────────────────────────
//  task_field 는 루트 프로젝트(project_id)에 매이므로, 보드 전역 컬럼은 숨김 앵커 프로젝트
//  (folder='__board_anchor__')에 정의를 달고 값은 각 프로젝트 행(task_field_value.task_id=프로젝트 id)에 둔다.
//  앵커는 listProjects 에서 제외(보드에 안 보임). level='project' 라 FK·createField(level 체크) 통과.
export async function getOrCreateBoardAnchor(): Promise<number> {
  const existing: { id: number } | undefined = await one(itemsPool,
    `SELECT id FROM project WHERE level='project' AND folder='__board_anchor__' LIMIT 1`, []);
  if (existing) return existing.id;
  const row: { id: number } = await one(dataStores.projects(itemsPool),
    `INSERT INTO project(level, name, status, folder, created_at, updated_at)
     VALUES('project', '__board__', 'active', '__board_anchor__', now(), now()) RETURNING id`, []);
  return row.id;
}

// 보드 커스텀 컬럼 = 앵커의 필드 정의 + 프로젝트별 값(프론트가 각 프로젝트에 field_values 로 머지).
export async function getBoardFields(): Promise<{ anchorId: number; fields: any[]; valuesByProject: Record<number, Record<string, unknown>> }> {
  const anchorId = await getOrCreateBoardAnchor();
  const fields = await listProjectFields(anchorId);
  const valuesByProject: Record<number, Record<string, unknown>> = {};
  if (fields.length) {
    const rows: Array<{ id: number }> = await q(itemsPool,
      `SELECT id FROM project WHERE level='project' AND folder IS DISTINCT FROM '__board_anchor__'`, []);
    const ids = rows.map((r) => r.id);
    const valueRows = ids.length ? await getFieldValuesForTasks(ids) : [];
    for (const r of valueRows as Array<{ task_id: number; field_id: number; value: unknown }>) {
      if (!valuesByProject[r.task_id]) valuesByProject[r.task_id] = {};
      valuesByProject[r.task_id][String(r.field_id)] = r.value;
    }
  }
  return { anchorId, fields, valuesByProject };
}

export async function setProjectMembers(projectId: number, memberIds: string[], ctx?: WriteCtx): Promise<string[]> {
  const before = await q(itemsPool,
    `SELECT member_id FROM project_member WHERE project_id=$1 ORDER BY sort, member_id`, [projectId]);
  // 통째 교체 — 기존 삭제 후 재삽입(중복 제거).
  await dataStores.projects(itemsPool).query(`DELETE FROM project_member WHERE project_id=$1`, [projectId]);
  const seen = new Set<string>();
  const ids: string[] = [];
  let sort = 0;
  for (const memberId of memberIds) {
    if (seen.has(memberId)) continue;
    seen.add(memberId);
    await dataStores.projects(itemsPool).query(
      `INSERT INTO project_member(project_id, member_id, role, sort, added_at)
       VALUES($1,$2,'member',$3,now())`, [projectId, memberId, sort++]);
    ids.push(memberId);
  }
  await auditProject(String(projectId), "set_members", before.map((r) => r.member_id), ids, ctx);
  invalidateVisibilityCache();   // #5522 · #5598 — 비공개(초안 · 초대제)는 팀원이 곧 볼 수 있는 사람이다
  return ids;
}

/** 지금 팀원(project_member)의 id — 순서대로. 만든 사람은 팀원 행이 있을 때만 든다(listProjectMemberIds 는 만든 사람을 늘 더한다). */
export async function projectMemberIds(projectId: number): Promise<string[]> {
  const rows = await q(itemsPool,
    `SELECT member_id FROM project_member WHERE project_id=$1 ORDER BY sort, member_id`, [projectId]);
  return rows.map((r) => String(r.member_id ?? "")).filter(Boolean);
}

/** 공개 범위를 적을 칸이 이 DB 에 아직 없다(#5598 — 배포가 스키마를 맞추는 몇 분). 부른 쪽(capability)이 503 으로 바꾼다. */
export class ProjectAccessUnavailableError extends Error {
  constructor() { super("배포 중이라 공개 범위를 아직 바꿀 수 없습니다 — 잠시 뒤 다시 시도하세요"); this.name = "ProjectAccessUnavailableError"; }
}

/** 공개 범위는 만든 사람만 바꾼다(#5598) — 부른 쪽(capability)이 403 으로 바꾼다. */
export class ProjectAccessOwnerError extends Error {
  constructor(id: number) { super(`프로젝트 #${id} 의 공개 범위는 만든 사람만 바꿀 수 있습니다`); this.name = "ProjectAccessOwnerError"; }
}

/**
 * 프로젝트 하나의 공개 범위를 바꾼다(#5598) — invite = 만든 사람과 팀원만 · open = 리스트 공개범위만 탄다(잠긴 리스트가 아니면 전원).
 *
 *  ⚠ **만든 사람(created_by)만** 바꾼다. 닫는 방향은 남의 프로젝트를 모두에게서 숨기는 길이고(#5522 가 draft:true 를 안 받는 까닭),
 *   여는 방향은 초대받은 사람이 남의 프로젝트를 전원에게 여는 길이다 — 어느 쪽도 만든 사람의 일이다. 만든 사람이 비어 있는 행
 *   (커넥터 미러 · 옛 행)은 닫을 수 없다: 닫으면 팀원 말고는 아무도 못 보고, 팀원이 없으면 영영 아무도 못 본다.
 *   판정과 쓰기를 UPDATE 한 문장에 둔다(읽고-판정하고-쓰는 사이에 끼는 것이 없다).
 *  open 은 **초안도 함께 내린다** — 사람이 «전체 공개» 를 눌렀는데 초안이라 계속 닫혀 있으면 그 단추가 거짓말이 된다.
 *   invite 는 초안을 건드리지 않는다(초안은 «아직 껍데기» 라는 표시이고, 닫힘은 invite_only 가 맡는다).
 *  같은 값으로 부르면 아무것도 안 바뀐다(감사도 안 남는다).
 */
export async function setProjectAccess(id: number, access: "invite" | "open", ctx?: WriteCtx): Promise<ProjectRow> {
  //  칸이 아직 없는 DB(롤 창)에서는 바꿀 자리가 없다 — 조용히 넘어가면 «닫았다» 고 믿은 프로젝트가 열린 채 남는다. 거절한다.
  if (!(await ensureInviteOnlyColumn())) throw new ProjectAccessUnavailableError();
  const before: ProjectRow | undefined = await one(itemsPool,
    `SELECT ${projectCols()} FROM project WHERE id=$1 AND level='project'`, [id]);
  if (!before) throw new Error(`프로젝트 #${id} 없음`);
  const actor = ctx?.actor ?? null;
  if (!actor || before.created_by !== actor) throw new ProjectAccessOwnerError(id);
  const inviteOnly = access === "invite";
  if ((before.invite_only === true) === inviteOnly && (inviteOnly || before.draft !== true)) return before;
  const after: ProjectRow | undefined = await one(dataStores.projects(itemsPool),
    `UPDATE project SET invite_only = $2, draft = CASE WHEN $2 THEN draft ELSE false END, updated_at = now()
      WHERE id=$1 AND level='project' AND created_by = $3 RETURNING ${projectCols()}`, [id, inviteOnly, actor]);
  if (!after) throw new ProjectAccessOwnerError(id);   // 그 사이 만든 사람이 바뀌었다(옮겨 받기 등)
  await auditProject(String(id), "set_access", { invite_only: before.invite_only === true, draft: before.draft === true },
    { invite_only: after.invite_only === true, draft: after.draft === true }, ctx);
  // 닫았으면 — **이미 이 프로젝트에서 일하던 사람**을 팀원으로 넣는다. 닫는 순간 그 사람들이 하던 일에서 밀려나지 않게.
  //   · 이 프로젝트의 세션에 초대돼 있던 사람 — 세션 판정은 «숨은 프로젝트의 세션은 초대받은 사람에게도 닫는다»
  //     (terminal/write-cap.ts sessionVisible)라, 안 넣으면 초대받은 세션을 못 연다. 세션 초대 때와 같은 규칙이다
  //     (sessions/session-state.ts syncPrivateInviteMembers — 세션에 초대 = 프로젝트에도 초대).
  //   · 이 프로젝트에서 세션을 돌리던 사람 — 제 세션은 계속 열리지만(주인) 프로젝트와 그 폴더의 파일이 가려진다.
  //   · 이 프로젝트 · 그 태스크 · 서브태스크의 담당자 — 안 넣으면 제 일이 «내 할 일» 에서 말없이 사라진다.
  //     담당자 칸에는 구성원이 아닌 외부 신원도 들어간다(ClickUp 미러) — 구성원(org_member)인 사람만 넣는다.
  //  넣은 사람은 응답의 팀원 명단으로 화면에 곧바로 보인다(만든 사람이 [공유] 에서 뺄 수 있다).
  //  best-effort: 실패해도 공개 범위는 이미 바뀌었다(만든 사람이 [공유]에서 다시 넣을 수 있다).
  if (inviteOnly) {
    await dataStores.projects(itemsPool).query(
      `WITH node AS (
         SELECT r.id, r.assignee FROM project r WHERE r.id = $1
         UNION ALL
         SELECT t.id, t.assignee FROM project t WHERE t.parent_id = $1 AND t.level = 'task'
         UNION ALL
         SELECT s.id, s.assignee FROM project s JOIN project t ON t.id = s.parent_id AND t.level = 'task' AND t.parent_id = $1
          WHERE s.level = 'subtask'
       ), who AS (
         -- 세션 초대는 초대할 때 이미 구성원인지 가렸다(terminal validateInvites) — 그대로 넣는다.
         SELECT inv.member_id, false AS check_member
           FROM org_session_state s
           CROSS JOIN LATERAL jsonb_array_elements_text(
             CASE WHEN jsonb_typeof(s.invites) = 'array' THEN s.invites ELSE '[]'::jsonb END) AS inv(member_id)
          WHERE s.project_id = $1
         UNION ALL SELECT s.owner, true FROM org_session_state s WHERE s.project_id = $1 AND s.owner IS NOT NULL
         UNION ALL SELECT n.assignee, true FROM node n WHERE n.assignee IS NOT NULL
         UNION ALL SELECT ta.member_id, true FROM task_assignee ta JOIN node n ON n.id = ta.task_id
       )
       INSERT INTO project_member(project_id, member_id, role, sort, added_at)
       SELECT DISTINCT $1::int, w.member_id, 'member', 100, now()
         FROM who w
        WHERE w.member_id <> '' AND w.member_id IS DISTINCT FROM $2
          AND (NOT w.check_member OR EXISTS (SELECT 1 FROM org_member m WHERE m.id = w.member_id))
       ON CONFLICT (project_id, member_id) DO NOTHING`, [id, actor])
      .catch((e) => logger.warn({ projectId: id, err: (e as Error)?.message }, "[project-access] 일하던 사람(세션 초대 · 담당자)을 팀원으로 넣지 못했다(비치명)"));
  }
  invalidateVisibilityCache();   // 남의 «숨은 프로젝트» 캐시에 곧바로 들어가거나 빠지게
  // 열었으면 밖(ClickUp)으로도 나갈 수 있다 — 닫혀 있는 동안 반출이 건너뛴 것을 다시 줄 세운다(clickup-push 의 초대제 가드).
  if (!inviteOnly) await enqueueExternalPush(id, "upsert", ctx);
  return after;
}

// 프로젝트 접근 가능자 전원(id) — 생성자(created_by) ∪ 팀원(project_member). 게이트웨이 프로젝트 세션 attach 게이트
//  (isProjectMember)와 **같은 집합**을 뽑아, 노드 프로젝트 세션의 공동입장 스냅샷(#905 C4)으로 넘긴다: 노드 세션
//  가시성은 owner∪invites 라, 이 집합을 초대목록으로 노드에 넘겨야 생성자 외 다른 멤버도 입장할 수 있다.
export async function listProjectMemberIds(projectId: number): Promise<string[]> {
  const rows = await q(itemsPool,
    // level='project' 로 자기방어 — task/subtask id 를 넘겨도 그 created_by 를 '멤버'로 오인하지 않는다(sibling isProjectMember 와 정합).
    `SELECT created_by AS member_id FROM project WHERE id=$1 AND level='project' AND created_by IS NOT NULL
     UNION
     SELECT member_id FROM project_member WHERE project_id=$1`, [projectId]);
  return rows.map((r) => r.member_id).filter((x: unknown): x is string => typeof x === "string" && x.length > 0);
}

/** 과업을 저장한 거래에 알릴 사건을 남기고 그 번호를 돌려준다. 동기화가 넣은 변경이면 바깥에서 바뀐 시각(changedAt)을 준다. */
export async function stageTaskWrite(db: Db, before: ProjectRow|null, task: ProjectRow, ctx?:WriteCtx, changedAt?:string):Promise<string[]> {
  if (!ctx?.origin) return [];
  const projectId=await rootProjectIdOfTaskNode(task,db);
  if (!projectId) return [];
  const {eventForTask,eventsForAssignees}=await import("../apps/product-events.js");
  const {stageProductEvent}=await import("../apps/product-outbox.js");
  const ids:string[]=[];
  for (const message of [eventForTask(before,task,projectId),...eventsForAssignees(before,task,projectId)]) {
    const id=await stageProductEvent(db,"projects",message,ctx.origin,changedAt);
    if (id) ids.push(id);
  }
  return ids;
}

// 만든 사건을 먼저 보내고 그 뒤의 변경을 보낸다.
async function sendTaskEvents(ids:readonly string[]) {
  if (!ids.length) return;
  const {flushProductEvent}=await import("../apps/product-outbox.js");
  for (const id of ids) await flushProductEvent(id);
}

// ── 작업(task/subtask) 쓰기 ───────────────────────────────────────────────
export async function createTask(
  input: { projectId: number; parentTaskId?: number; name: string; description?: string; assignees?: string[];
    /** #4418 이름의 출처 — 세션이 스스로 만든 태스크만 'session' 을 준다(세션이 처음 지은 이름으로 한 번 따라간다).
     *  생략 = 비어 있음 = 사람이 지은 이름으로 본다(claimTaskName). */
    name_source?: ProjectNameSource },
  ctx?: WriteCtx,
  verify?: CheckTaskAssignees,
  // 연결이 성립한 과업만 생성 기록·외부 동기화·앱 구독에 내보낸다.
  startInSession?: (db: Db, task: ProjectRow) => Promise<void>,
): Promise<ProjectRow> {
  // 부모 해석 — parentTaskId 있으면 그 작업(level='task' → 신규 subtask), 없으면 projectId(level='project' → 신규 task).
  let parentId: number;
  let level: string;
  if (input.parentTaskId != null) {
    const parent: ProjectRow | undefined = await one(itemsPool,
      `SELECT ${projectCols()} FROM project WHERE id=$1`, [input.parentTaskId]);
    if (!parent) throw new Error(`부모 작업 #${input.parentTaskId} 없음`);
    if (parent.level !== "task") throw new Error(`부모 작업 #${input.parentTaskId} 은 task 가 아니어서 하위작업을 만들 수 없습니다(level=${parent.level})`);
    parentId = parent.id;
    level = "subtask";
  } else {
    const parent: ProjectRow | undefined = await one(itemsPool,
      `SELECT ${projectCols()} FROM project WHERE id=$1`, [input.projectId]);
    if (!parent) throw new Error(`프로젝트 #${input.projectId} 없음`);
    if (parent.level !== "project") throw new Error(`#${input.projectId} 은 project 가 아니어서 작업을 만들 수 없습니다(level=${parent.level})`);
    parentId = parent.id;
    level = "task";
  }
  // 네이티브 태스크 기본 상태 = 'todo'(다단계 상태 모델). project 의 active|done 와 구분 — 리스트뷰가 상태로 그룹.
  //  (클릭업 미러 태스크는 connector-mirror 가 'active' 로 적재 — 합집합 CHECK 가 둘 다 허용, schema.ts:5b 참조.)
  const assignment = assignmentOf(input);
  const create = (db: Db): Promise<ProjectRow> => one(dataStores.projects(db),
    `INSERT INTO project(level, parent_id, name, description, created_by, status, status_category, name_source, assignee, created_at, updated_at)
     VALUES($1,$2,$3,$4,$5,'todo','unstarted',$6,$7,now(),now())
     RETURNING ${projectCols()}`,
    [level, parentId, input.name, input.description ?? null, ctx?.actor ?? null, input.name_source ?? null, assignment?.saved ?? null]);
  // 구독자가 생성 직후 과업을 마쳐도 세션 초기화가 그 완료를 덮지 않도록 두 변경을 같이 확정한다.
  const { created, row, events } = startInSession || assignment || ctx?.origin ? await withTx(async db => {
    if (assignment) await verify?.(db, []);
    const made = await create(db);
    await startInSession?.(db, made);
    if (assignment) await replaceTaskAssignees(db, made.id, assignment.ids);
    const created = assignment ? { ...made, assignees: assignment.ids } : made;
    const events = await stageTaskWrite(db, null, created, ctx);
    if (!startInSession) return { created, row: created, events };
    const active: ProjectRow = await one(dataStores.projects(db),
      `UPDATE project SET status='in_progress', status_category=$2, updated_at=now()
        WHERE id=$1 RETURNING ${projectCols()}`, [made.id, categoryOf("in_progress")]);
    const row = assignment ? { ...active, assignees: assignment.ids } : active;
    return { created, row, events: [...events, ...await stageTaskWrite(db, created, row, ctx)] };
  }) : await create(itemsPool).then(row => ({ created: row, row, events: [] }));
  await auditProject(String(row.id), "insert", null, created, ctx);
  if (startInSession) await auditProject(String(row.id), "update", created, row, ctx);
  await enqueueExternalPush(row.id, "upsert", ctx);
  await markProjectEmbeddingPending(row.id);
  await sendTaskEvents(events);
  return row;
}

export async function updateTaskStatus(id: number, status: string, ctx?: WriteCtx, verify?: (db: import("pg").PoolClient) => Promise<void>): Promise<ProjectRow> {
  const write = async (db: Db) => {
    const before: ProjectRow | undefined = await one(db,
      `SELECT ${projectCols()} FROM project WHERE id=$1 AND level IN ('task','subtask')${verify || ctx?.origin ? " FOR UPDATE" : ""}`, [id]);
    if (!before) throw new Error(`작업 #${id} 없음`);
    const after: ProjectRow = await one(dataStores.projects(db),
      // 고유 상태 이름은 기존 단계에 속한다. 단계를 바꿀 때만 비워서 목록의 새 단계 표시를 따른다.
      `UPDATE project SET status=$2, status_category=$3,
       status_raw=CASE WHEN status IS DISTINCT FROM $2 THEN NULL ELSE status_raw END,
       completed_at=CASE WHEN $2='done' THEN now() ELSE NULL END, updated_at=now()
       WHERE id=$1 RETURNING ${projectCols()}`, [id, status, categoryOf(status)]);
    return {before,after,events:await stageTaskWrite(db,before,after,ctx)};
  };
  const {before,after,events} = verify || ctx?.origin ? await withTx(async db => {
    await verify?.(db);
    const changed=await write(db);
    await auditOrgContent("project",String(id),"set_status",changed.before,changed.after,ctx,undefined,db);
    return changed;
  }) : await write(itemsPool);
  if (!verify && !ctx?.origin) await auditProject(String(id), "set_status", before, after, ctx);
  // 외부 푸시(status) — 드레인이 ClickUp 상태 PUT. 닫힘 전이면 근거 노트를 실어 코멘트로 남긴다.
  await enqueueExternalPush(id, "upsert", ctx, null, closeNoteOf(before.status_category, after.status_category, ctx));
  await sendTaskEvents(events);
  return after;
}

// 작업 재정렬(#366) — 주어진 순서(ids)대로 sort 를 0,1,2… 로 다시 매긴다. 형제 작업 목록의 순서 저장 전용.
//  프론트가 항상 '실제 형제 전체'를 화면 순서대로 넘기므로 parent 검증 없이 sort 만 재부여한다(태스크 SELECT 는 ORDER BY sort,id).
//  level 가드로 프로젝트(level='project') 행은 절대 건드리지 않는다. id 는 파라미터 바인딩, sort 는 배열 인덱스(정수 리터럴, 안전).
export async function reorderTasks(ids: number[], _ctx?: WriteCtx): Promise<{ updated: number }> {
  const clean = (ids || []).map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0);
  if (clean.length < 2) return { updated: 0 };
  const tuples = clean.map((_id, i) => `($${i + 1}::int, ${i}::int)`).join(", ");
  const res = await dataStores.projects(itemsPool).query(
    `UPDATE project AS p SET sort = v.sort, updated_at = now()
       FROM (VALUES ${tuples}) AS v(id, sort)
      WHERE p.id = v.id AND p.level IN ('task','subtask')`, clean);
  return { updated: res.rowCount || 0 };
}

// 프로젝트 행 재정렬(#541 수동 정렬) — reorderTasks 동형, level='project' 전용. 그룹 내 드래그가 화면 순서
//  전체(그 그룹의 형제 프로젝트 id들)를 넘기면 sort=0,1,2… 재부여. 표시 우선순위는 프론트 비교자(sort → ClickUp
//  ext_orderindex → 최신순)가 담당 — sort 는 로컬 전용(커넥터 불간섭)이라 재정렬이 싱크에 덮이지 않는다.
export async function reorderProjects(ids: number[], _ctx?: WriteCtx): Promise<{ updated: number }> {
  const clean = (ids || []).map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0);
  if (clean.length < 2) return { updated: 0 };
  const tuples = clean.map((_id, i) => `($${i + 1}::int, ${i + 1}::int)`).join(", "); // sort 1부터 — 0(미지정 기본값)과 구분
  // updated_at 은 건드리지 않는다 — 순서는 내용 변경이 아니고, 갱신일 컬럼(#541 원본시각 보존)을 오염시키면 안 된다.
  const res = await dataStores.projects(itemsPool).query(
    `UPDATE project AS p SET sort = v.sort
       FROM (VALUES ${tuples}) AS v(id, sort)
      WHERE p.id = v.id AND p.level = 'project'`, clean);
  return { updated: res.rowCount || 0 };
}

// 작업 필드 패치 — name/description/status/priority/assignee/start_date/due_date 중 **주어진 키만** 갱신.
//  undefined=변경 없음, null=값 비우기(예: 담당자/마감일 해제). status 갱신 시 completed_at 동기(done→now, 그 외→NULL).
//  리스트뷰 인라인 편집의 단일 진입점(상태칩·담당자·마감일·우선순위). status 전용 updateTaskStatus 와 병존(토글은 그쪽).
export async function updateTask(
  id: number,
  patch: TaskPatch,
  ctx?: WriteCtx,
  verify?: CheckTaskAssignees,
): Promise<ProjectRow> {
  const result = await withTx(db => stageTaskUpdate(db, id, patch, ctx, verify));
  await result.afterCommit();
  return result.task;
}

type TaskPatch = Partial<{
  name: string; description: string | null; append_description: string; status: string; status_raw: string | null;
  priority: string | null; assignee: string | null; assignees: string[]; start_date: string | null; due_date: string | null;
}>;

// 세션에서 바꿀 때는 과업 연결·진행 상태·구독 사건을 같은 트랜잭션에 넣는다.
// 담당·상태는 행을 잠근 뒤 읽는다. 보드 동기화와 수신자 호출은 커밋한 뒤에만 한다.
export async function stageTaskUpdate(
  db: import("pg").PoolClient, id: number,
  change: TaskPatch | ((before: ProjectRow) => TaskPatch),
  ctx?: WriteCtx, verify?: CheckTaskAssignees,
) {
  const current: ProjectRow | undefined = await one(db,
    `SELECT ${projectCols()} FROM project WHERE id=$1 AND level IN ('task','subtask') FOR UPDATE`, [id]);
  if (!current) throw new Error(`작업 #${id} 없음`);
  let before = current;
  if (typeof change === "function" || change.assignee !== undefined || change.assignees !== undefined) {
    const rows = await q(db, "SELECT member_id FROM task_assignee WHERE task_id=$1 ORDER BY sort,member_id", [id]);
    before = { ...current, assignees: taskParticipants({ ...current, assignees: rows.map(r => r.member_id) }) };
  }
  const patch = typeof change === "function" ? change(before) : change;

  const sets: string[] = [];
  const vals: unknown[] = [];
  const set = (col: string, v: unknown) => { vals.push(v); sets.push(`${col}=$${vals.length}`); };
  if (patch.name !== undefined) {
    set("name", patch.name);
    // #4418 — 이름을 **실제로 바꾸는** 패치는 사람의 개명이다(웹 인라인 편집 · 사람이 시켜 부르는 task_update_v6 · 되돌리기) —
    //  출처를 human 으로 올려, 세션의 이름 승계(claimTaskName)가 그 이름을 덮지 못하게 한다(updateProject #2031 과 같은 뜻).
    //  같은 이름을 다시 싣는 저장(폼 재전송)은 출처를 그대로 둔다 — 개명이 아닌데 승계를 막지 않게. SET 의 오른쪽은 바뀌기
    //  전 값을 보므로 판정과 쓰기가 한 문장이다.
    sets.push(`name_source = CASE WHEN name IS DISTINCT FROM $${vals.length} THEN 'human' ELSE name_source END`);
  }
  if (patch.description !== undefined) set("description", patch.description);
  // append 모드 — 기존 본문 보존 후 끝에 이어붙인다(전체 교체 아님). SQL 원자적 concat: 빈/NULL 본문이면 구분자 없이,
  //  아니면 빈 줄(newline×2)로 문단 분리. description(교체)과는 상호배타(capability 게이트). project 본문과 동형(#357).
  else if (patch.append_description !== undefined) {
    vals.push(patch.append_description);
    const p = `$${vals.length}`;
    sets.push(`description = CASE WHEN description IS NULL OR description = '' THEN ${p} ELSE description || chr(10) || chr(10) || ${p} END`);
  }
  if (patch.priority !== undefined) set("priority", patch.priority);
  const assignment = assignmentOf(patch);
  if (assignment) set("assignee", assignment.saved);
  if (patch.start_date !== undefined) set("start_date", patch.start_date);
  if (patch.due_date !== undefined) set("due_date", patch.due_date);
  if (patch.status !== undefined) {
    vals.push(patch.status);
    const si = vals.length;
    sets.push(`status=$${si}`);
    sets.push(`completed_at=CASE WHEN $${si}='done' THEN now() ELSE NULL END`);
    vals.push(categoryOf(patch.status));
    sets.push(`status_category=$${vals.length}`);
  }
  // #731 리스트 커스텀 상태 키(개방 어휘). status 와 함께(또는 단독) 지정 — 태스크도 프로젝트처럼 status_raw 로 커스텀 상태 보존.
  //  주어졌을 때만 갱신(부재=무변경, null=해제). 커스텀 리스트 태스크는 항상 status_raw 를 함께 보낸다.
  if (patch.status_raw !== undefined) set("status_raw", patch.status_raw);
  if (!sets.length) return { task: before, afterCommit: async () => {} };
  if (assignment) await verify?.(db, before.assignees ?? []);
  sets.push("updated_at=now()");
  vals.push(id);
  const updated: ProjectRow = await one(dataStores.projects(db),
    `UPDATE project SET ${sets.join(", ")} WHERE id=$${vals.length} AND level IN ('task','subtask') RETURNING ${projectCols()}`, vals);
  if (assignment) await replaceTaskAssignees(db, id, assignment.ids);
  const assignees = assignment?.ids ?? before.assignees;
  const after = assignees ? { ...updated, assignees } : updated;
  const events = await stageTaskWrite(db, before, after, ctx);
  if (ctx?.origin) await (await import("../apps/task-results.js")).keepTaskBasis(db, before, after, ctx.origin);
  return { task: after, afterCommit: async () => {
    await auditProject(String(id), "update", before, after, ctx);
    // 외부 푸시(name/desc/필드) — 드레인이 ClickUp PUT. 상태가 닫힘으로 넘어갔으면 근거 노트를 싣는다.
    await enqueueExternalPush(id, "upsert", ctx, null, closeNoteOf(before.status_category, after.status_category, ctx));
    // 이름/설명이 '실제로 바뀐' 경우에만 재임베딩 — before↔after 값 비교(필드 존재가 아니라). 상태·담당자·기간 인라인
    //  편집이 잦아도(웹 blur 저장 등) 텍스트가 안 바뀌면 스킵 → 임베딩 부하 = 실제 텍스트 변경 수로 상한. #624/#631
    if (after.name !== before.name || (after.description ?? null) !== (before.description ?? null))
      await markProjectEmbeddingPending(id);
    await sendTaskEvents(events);
  } };
}

// 작업(task/subtask) 노드의 루트 프로젝트(level='project') id 해석 — AGENTS.md 태스크 인덱스 재생성 대상.
//  task 면 parent_id 가 곧 프로젝트, subtask 면 부모 task 를 한 단계 더 거슬러 올라간다. 해석 실패 시 undefined.
export async function rootProjectIdOfTaskNode(node: { level: string; parent_id: number | null }, db: Db = itemsPool): Promise<number | undefined> {
  if (node.level === "task") return node.parent_id ?? undefined;
  if (node.level === "subtask") {
    if (node.parent_id == null) return undefined;
    const parent: ProjectRow | undefined = await one(db,
      `SELECT ${projectCols()} FROM project WHERE id=$1`, [node.parent_id]);
    return parent?.parent_id ?? undefined;
  }
  return undefined;
}

// ── 정션: 카테고리/지식 연결 ──────────────────────────────────────────────
//  카테고리(도메인)는 이제 **소속 리스트가 소유**(#541 후속) — 프로젝트 단위 매핑을 리스트 category_id 로 대체.
//  아래 project 카테고리 툴들은 하위호환을 위해 **프로젝트가 속한 리스트의 카테고리**를 설정한다(형제 프로젝트 공유).
//  프로젝트가 리스트에 없으면(미분류) no-op — 먼저 리스트에 넣어야 카테고리를 이을 수 있다.
//  반환: { applied, listId, changed, reason } — applied=리스트가 있어 반영 가능했는지(호출자 응답 정직성),
//   changed=실제 값이 바뀌었는지(형제 AGENTS.md 재생성 트리거 판단), listId=영향받은 리스트(형제 열거용),
//   reason=반영 못 한 사유(호출자가 404/409 를 갈라 쓰도록 — 예전엔 둘 다 listId=null 로 뭉개져 구분이 안 됐다).
//  🔴 applied=false 를 성공으로 포장하지 마라 — 이 계층이 정직해도 핸들러가 이 값을 버리면 그대로
//   silent false-success 가 된다(실제로 project_link_category_v6 가 무조건 {linked:true} 를 돌려줬다).
export type CategoryApply = { applied: boolean; listId: number | null; changed: boolean; reason?: "no_project" | "no_list" | "no_category" | null };
export async function setListCategoryForProject(projectId: number, categoryId: number | null, ctx?: WriteCtx): Promise<CategoryApply> {
  const row: { list_id: number | null; category_id: number | null } | undefined = await one(itemsPool,
    `SELECT p.list_id, pl.category_id FROM project p LEFT JOIN project_list pl ON pl.id=p.list_id WHERE p.id=$1`, [projectId]);
  if (!row) return { applied: false, listId: null, changed: false, reason: "no_project" }; // 없는 id — 404 로 끊어야 할 건이지 no-op 이 아니다
  const next = categoryId != null && Number(categoryId) > 0 ? Number(categoryId) : null;
  // 없는 카테고리는 여기서 끊는다 — 안 막으면 FK 위반이 HTTP status 없는 DatabaseError 로 새어
  //  호출자는 500 과 제약조건 이름만 받는다(무엇을 잘못했는지도, 어떻게 고칠지도 모른다).
  //  리스트 유무보다 **먼저** 본다: 틀린 id 는 리스트 상태와 무관하게 틀린 id 인데, 순서가 뒤면
  //  #1631 의 자리 만들기(ensureListForCategory)가 없는 축에 대해 null 을 돌려준 뒤 «리스트가 없다»는
  //  엉뚱한 409 로 나간다.
  //  ⚠ 병합된 축(state='merged')은 **없는 것과 같이** 본다 — 이 술어가 ensureListForCategory 와 갈리면
  //   같은 어긋남이 그대로 재현된다: 자리 만들기는 merged 를 못 찾아 null 을 돌려주는데 존재확인만
  //   통과해서, 리스트 없는 프로젝트가 «리스트에 먼저 넣으세요»(409)를 받는다. 그 안내를 따라도 결과가
  //   달라지지 않으니 틀린 대처법이다. merged 는 category_list·categoryByKey·도메인맵·임베딩이 전부
  //   빼는 묘비 상태라(key 유니크 인덱스도 부분 인덱스다) 호출자 눈엔 애초에 존재하지 않는 id 다.
  if (next != null && !(await one(itemsPool, `SELECT 1 AS ok FROM category WHERE id=$1 AND state<>'merged'`, [next])))
    return { applied: false, listId: row.list_id ?? null, changed: false, reason: "no_category" };
  const listId = row.list_id ?? null;
  if (listId == null) return { applied: false, listId: null, changed: false, reason: "no_list" }; // 미분류 프로젝트 — 소유할 리스트가 없어 no-op
  const before = row.category_id ?? null;
  if (before === next) return { applied: true, listId, changed: false }; // 무변경 — 허위 audit 방지
  await dataStores.projects(itemsPool).query(`UPDATE project_list SET category_id=$2, updated_at=now() WHERE id=$1`, [listId, next]);
  await auditOrgContent("project_list", String(listId), "set_category", { category_id: before }, { category_id: next }, ctx);
  return { applied: true, listId, changed: true };
}
export async function linkProjectCategory(projectId: number, categoryId: number, ctx?: WriteCtx): Promise<CategoryApply> {
  return setListCategoryForProject(projectId, categoryId, ctx);
}

export async function unlinkProjectCategory(projectId: number, categoryId: number, ctx?: WriteCtx): Promise<CategoryApply> {
  // 해제 — 현재 리스트 카테고리가 그 값일 때만 NULL 로(다른 값이면 무시, 오삭제·허위 audit 방지).
  const row: { list_id: number | null; category_id: number | null } | undefined = await one(itemsPool,
    `SELECT p.list_id, pl.category_id FROM project p LEFT JOIN project_list pl ON pl.id=p.list_id WHERE p.id=$1`, [projectId]);
  if (!row) return { applied: false, listId: null, changed: false, reason: "no_project" };
  const listId = row.list_id ?? null;
  if (listId == null) return { applied: false, listId: null, changed: false, reason: "no_list" };
  if (row.category_id == null || Number(row.category_id) !== Number(categoryId)) return { applied: true, listId, changed: false }; // 이미 그 카테고리가 아님 = 원하는 상태
  return setListCategoryForProject(projectId, null, ctx);
}

// 리스트에 속한 프로젝트(level='project') id — 리스트 카테고리 변경 시 형제 전부의 AGENTS.md 재생성 대상 열거(#541 후속 F4).
export async function projectIdsInList(listId: number): Promise<number[]> {
  if (!Number.isInteger(Number(listId)) || Number(listId) <= 0) return [];
  const rows = await q(itemsPool, `SELECT id FROM project WHERE list_id=$1 AND level='project'`, [listId]);
  return rows.map((r) => Number(r.id)).filter((n) => Number.isInteger(n) && n > 0);
}
// 프로젝트의 소속 리스트 id(미분류면 null) — 카테고리 변경 후 형제 AGENTS.md 재생성 스코프 해소용.
export async function listIdOfProject(projectId: number): Promise<number | null> {
  const row: { list_id: number | null } | undefined = await one(itemsPool, `SELECT list_id FROM project WHERE id=$1`, [projectId]);
  return row?.list_id ?? null;
}

export async function linkProjectKnowledge(projectId: number, name: string, relation: string, ctx?: WriteCtx): Promise<void> {
  await dataStores.projects(itemsPool).query(
    `INSERT INTO project_knowledge(project_id, name, relation, added_at)
     VALUES($1,$2,$3,now()) ON CONFLICT (project_id, name, relation) DO NOTHING`,
    [projectId, name, relation]);
  await auditProject(String(projectId), "link_knowledge", null, { name, relation }, ctx);
  // #5522 — 산출지식이 붙었다 = 이 프로젝트가 무언가를 남겼다 → 초안이면 푼다(필요지식 연결은 정리지 산출이 아니라 세지 않는다).
  if (relation === "produced") await releaseProjectDraft(projectId, "produced_knowledge", ctx);
}

// ── 관련 레포(project_repo, n:n) — 전체 교체 셋(웹 세부설정 멀티선택). repo 레지스트리 이름 참조. ──
export async function getProjectRepos(projectId: number): Promise<string[]> {
  const rows = await q(itemsPool, `SELECT repo FROM project_repo WHERE project_id=$1 ORDER BY sort, repo`, [projectId]);
  return rows.map((r) => r.repo);
}
export async function setProjectRepos(projectId: number, repos: string[], ctx?: WriteCtx): Promise<string[]> {
  const clean = [...new Set(repos.map((r) => String(r).trim()).filter(Boolean))].slice(0, 50);
  const before = await getProjectRepos(projectId);
  await dataStores.projects(itemsPool).query(`DELETE FROM project_repo WHERE project_id=$1`, [projectId]);
  for (let i = 0; i < clean.length; i++) {
    await dataStores.projects(itemsPool).query(`INSERT INTO project_repo(project_id, repo, sort) VALUES($1,$2,$3)`, [projectId, clean[i], i]);
  }
  await auditProject(String(projectId), "set_repos", { repos: before }, { repos: clean }, ctx);
  return clean;
}

// ── 카테고리 설정 — 이제 **소속 리스트의 카테고리**를 정한다(#541 후속). 카테고리는 리스트 소유·프로젝트 상속(단일). ──
//  하위호환: categoryIds 배열을 받지만 첫 항목만 사용(리스트는 0~1개 카테고리). 빈 배열=해제. 반환=적용된 카테고리 배열(0~1).
// 반영 결과 — **왜 안 됐는지까지** 돌려준다(#2474).
//  종전엔 `number[]` 만 돌려줬다. 그러면 두 경우가 **똑같이 `[]`** 로 보인다:
//    ① 리스트가 없어 반영 못 함(실패)   ② 리스트는 있고 카테고리를 해제함(성공)
//  호출자는 그 둘을 구분할 수 없어 «툴이 고장났나» 로 읽는다 — 실제로 2026-09-01 에 그렇게 오진했고
//  사용자에게 오보까지 나갔다. 빈 배열로 성공을 가장하지 않는 것은 옳았으나, **말하지 않는 no-op** 이었다.
// 리스트 없는 프로젝트에 카테고리를 정하면 **자리를 만들어 준다**(#1631).
//
//  왜: 카테고리는 리스트가 소유하고 프로젝트가 상속한다(#541). 그런데 세션이 자동 생성하는 프로젝트는
//   리스트 없이 태어나고(first-prompt-project — 그때는 주제를 모르니 옳다), 그 뒤로 리스트를 정해 주는
//   경로가 없다. 그래서 이 함수가 no-op 이었고 «먼저 리스트에 넣으세요» 안내만 했다 — **막다른 길이었다.**
//   실측(2026-09-02 dev, 페르소나 2명): 프로젝트 7개 중 카테고리가 붙은 것 0, 리스트 0개.
//   위키는 개인화된 축으로 갈라지는데 프로젝트 탭만 통째로 미분류였다.
//
//  같은 축을 고른 형제는 **같은 리스트를 공유한다**(새로 만들기 전에 먼저 찾는다) — #541 의 의도 그대로다.
//  ⚠ 해제(빈 배열)는 리스트를 만들지 않는다. 없는 것을 지우려고 자리를 만들 이유가 없다.
export async function setProjectCategories(projectId: number, categoryIds: number[], ctx?: WriteCtx): Promise<CategoryApply & { categoryIds: number[] }> {
  const clean = [...new Set((categoryIds || []).map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0))];
  const catId = clean.length ? clean[0] : null;

  if (catId != null && (await listIdOfProject(projectId)) == null) {
    const listId = await ensureListForCategory(catId, ctx);
    if (listId != null) {
      await dataStores.projects(itemsPool).query(`UPDATE project SET list_id=$2, updated_at=now() WHERE id=$1`, [projectId, listId]);
      await auditProject(String(projectId), "set_list", { list_id: null }, { list_id: listId }, ctx);
      await releaseProjectDraft(projectId, "list", ctx);   // #5522 — 분류가 정해졌다 = 정리된 프로젝트
    }
  }

  const res = await setListCategoryForProject(projectId, catId, ctx);
  //  여기까지 왔는데도 리스트가 없으면(해제 요청이거나 축이 사라진 경우) 정직하게 빈 배열로 답한다.
  //  사유는 setListCategoryForProject 가 판정한 것을 그대로 올린다 — 여기서 "no_list" 로 덮으면
  //  없는 프로젝트·없는 카테고리가 «리스트가 없다»로 뭉개져 핸들러가 404 를 못 만든다.
  //  성공 경로엔 reason 을 **명시적 null** 로 둔다 — undefined 면 strict 비교로 사유를 읽는 호출자가 갈린다(#2474).
  return { ...res, reason: res.reason ?? null, categoryIds: res.applied && catId != null ? [catId] : [] };
}

/** 이 카테고리를 소유한 리스트를 찾고, 없으면 축 이름으로 만든다. 축이 없으면 null(자리를 만들지 않는다). */
async function ensureListForCategory(categoryId: number, ctx?: WriteCtx): Promise<number | null> {
  const cat: { name: string | null; key: string } | undefined = await one(itemsPool,
    `SELECT name, key FROM category WHERE id=$1 AND state<>'merged'`, [categoryId]);
  if (!cat) return null;
  const existing: { id: number } | undefined = await one(itemsPool,
    `SELECT id FROM project_list WHERE category_id=$1 ORDER BY sort, id LIMIT 1`, [categoryId]);
  if (existing) return Number(existing.id);
  //  이름이 비어 있으면 key 로 짓는다 — 이름 없는 리스트는 사이드바에서 빈 줄이 된다.
  const { createProjectList } = await import("./list-store.js");
  const made = await createProjectList({ name: (cat.name ?? "").trim() || cat.key, category_id: categoryId }, ctx);
  return Number(made.id);
}

export async function unlinkProjectKnowledge(projectId: number, name: string, relation: string, ctx?: WriteCtx): Promise<void> {
  await dataStores.projects(itemsPool).query(
    `DELETE FROM project_knowledge WHERE project_id=$1 AND name=$2 AND relation=$3`, [projectId, name, relation]);
  await auditProject(String(projectId), "unlink_knowledge", { name, relation }, null, ctx);
}

// ── 프로젝트↔프로젝트 엣지(project_edge) — from --relation--> to. follow_up: from 이 to 의 후속(from=후속, to=선행). ──
export async function linkProjectEdge(fromId: number, toId: number, relation: string, ctx?: WriteCtx): Promise<void> {
  await dataStores.projects(itemsPool).query(
    `INSERT INTO project_edge(from_project_id, to_project_id, relation, created_by)
     VALUES($1,$2,$3,$4) ON CONFLICT (from_project_id, to_project_id, relation) DO NOTHING`,
    [fromId, toId, relation, ctx?.actor ?? null]);
  await auditProject(String(fromId), "link_project", null, { to: toId, relation }, ctx);
}
export async function unlinkProjectEdge(fromId: number, toId: number, relation: string, ctx?: WriteCtx): Promise<void> {
  await dataStores.projects(itemsPool).query(
    `DELETE FROM project_edge WHERE from_project_id=$1 AND to_project_id=$2 AND relation=$3`, [fromId, toId, relation]);
  await auditProject(String(fromId), "unlink_project", { to: toId, relation }, null, ctx);
}

// 역방향 조회 — 이 지식을 필요(required)/산출(produced)로 연결한 프로젝트 목록(위키 상세 '연결된 프로젝트').
//  보드 앵커(__board_anchor__) 숨김 프로젝트는 제외. relation·이름 순.
//  ⚠ viewer(#5522 격리 리뷰) — 이 조회는 프로젝트 **이름**을 돌려준다. 공개범위를 안 걸면 지식 이름 하나로 잠긴 리스트의 프로젝트와
//   남의 초안(필요지식만 이은 초안은 풀리지 않는다)의 제목이 그대로 나간다. 연결은 태스크에도 걸리므로 뿌리 프로젝트로 판정한다.
//   undefined = 필터 없음(내부 경로) · 그 밖은 그 신원으로 건다(#1291 규약).
export async function projectsForKnowledge(name: string, viewer?: Viewer): Promise<{ project_id: number; project_name: string; status: string; relation: string }[]> {
  const pv = viewer === undefined ? PROJECT_VIS_ALL : await projectVisFor(viewer);
  const rows = await q(itemsPool,
    `SELECT pk.project_id, pk.relation, p.name AS project_name, p.status
     FROM project_knowledge pk JOIN project p ON p.id=pk.project_id
     WHERE pk.name=$1 AND p.folder IS DISTINCT FROM '__board_anchor__'
       AND ${projectVisPredicate(PROJECT_ROW_LIST_ID_SQL, PROJECT_ROW_ROOT_ID_SQL, pv)}
     ORDER BY pk.relation, lower(p.name)`, [name]);
  return rows.map((r) => ({ project_id: Number(r.project_id), project_name: r.project_name, status: r.status, relation: r.relation }));
}

// 필요지식 추천(벡터검색 #172) — 노드(프로젝트·작업) 이름+설명(의미) + **소속 카테고리 공유(가산점·구제)** 로 지식 추천.
//  이미 연결된(required/produced) 지식은 제외. 임베딩 off 여도 카테고리만으로 추천 가능(graceful). 설명·카테고리 둘 다 없으면 빈 배열.
//  '✨ 자동으로 고르기'(웹) + project_recommend_knowledge_v6(MCP) + 생성 시 prior-art 표면화(#639)의 데이터. 카테고리 인지 랭킹은 findRecommendedKnowledge.
//  nodeId 는 프로젝트뿐 아니라 task/subtask 도 받는다(같은 project 테이블) — task 는 자기 이름+설명으로 검색하되 카테고리는 부모 프로젝트에서 상속.
export async function recommendKnowledgeForProject(
  nodeId: number, opts: { limit?: number; minScore?: number; viewer?: Viewer } = {},
): Promise<KnowledgeRecommendRow[]> {
  const node = await getProjectRow(nodeId);
  if (!node) throw new Error(`프로젝트/작업 #${nodeId} 없음`);
  const text = [node.name, node.description].map((s) => (s ?? "").trim()).filter(Boolean).join("\n\n");
  // 카테고리 신호 = 소속 리스트에서 상속(#541 후속 — project_category 대체). 리스트 미지정/미분류면 카테고리 신호 없음.
  //  task/subtask 는 createTask 가 list_id 를 넣지 않아 생성 직후엔 비어 있다(나중에 채워짐) → 생성 시 prior-art 호출
  //  시점엔 자기 list_id 로 카테고리를 못 잡으므로, 부모를 타고 올라가 소속 프로젝트의 리스트 카테고리를 잇는다(#639 — project/task 공용).
  const catRows = await q(itemsPool,
    `WITH RECURSIVE anc(id, parent_id, list_id) AS (
       SELECT id, parent_id, list_id FROM project WHERE id=$1
       UNION ALL
       SELECT p.id, p.parent_id, p.list_id FROM project p JOIN anc ON p.id=anc.parent_id
     )
     SELECT pl.category_id FROM anc JOIN project_list pl ON pl.id=anc.list_id
      WHERE pl.category_id IS NOT NULL LIMIT 1`, [nodeId]);
  const categoryIds = catRows.map((r) => Number(r.category_id)).filter((n) => Number.isInteger(n) && n > 0);
  const linkedRows = await q(itemsPool, `SELECT name FROM project_knowledge WHERE project_id=$1`, [nodeId]);
  const exclude = linkedRows.map((r) => r.name);
  if (!text && !categoryIds.length) return [];   // 의미·카테고리 신호 둘 다 없음 → 추천 불가
  // 추천도 그 사람이 볼 수 있는 지식만 — 안 보이는 지식을 "이거 참고하세요"로 들이밀면 제목이 그대로 새어나간다(#1291).
  return findRecommendedKnowledge({
    text, categoryIds, exclude, limit: opts.limit ?? 10, minScore: opts.minScore,
  }, opts.viewer);
}

// ── 프로젝트 검색(#631) — grep(name/description) + 벡터(임베딩) RRF 하이브리드. knowledge 검색과 동형(search-util 공유). ──
//  아직 UI 미정 → 백엔드 API 만. project_grep(정확 토큰/정규식) + project_search(의미·하이브리드) 두 표면.
//  대상 = project·task·subtask 전부(level 필터로 좁힘). 내부 보드 앵커(__board_anchor__)는 항상 제외.
//  결과는 knowledge 와 동일하게 전문(description) 미포함 — 매치 줄 스니펫만, 전문은 project_get_v6/task_detail_v6.
export interface ProjectSearchRow {
  id: number; level: string; parent_id: number | null;
  name: string; status: string; status_category: string | null;
  list_id: number | null; updated_at: string;
  /** 보관된 것인가(#4530) — 검색엔 남기되 화면이 «보관» 이라고 단다. 휴지통은 검색에서 아예 빠진다. */
  archived: boolean;
  /** 아직 이름·본문이 다듬어지지 않은 초안(첫 지시에서 자동으로 만든 것)인가(#4530). */
  draft: boolean;
  /** 태스크·서브태스크면 바로 위 프로젝트(태스크)의 이름 — 같은 이름의 태스크를 화면에서 가를 단서(#4530). */
  parent_name: string | null;
  snippet?: string;   // names 모드 생략
  score?: number;     // 하이브리드(project_search) RRF 점수 — grep(searchProjects)은 미설정
}
export type ProjectGrepMode = "snippets" | "names" | "count";
// viewer(#1291) — 검색도 목록과 같은 공개범위를 탄다. 목록은 막히는데 검색으로 이름·본문 스니펫이 새면
//  "가려졌다"는 약속이 표면마다 달라진다(가장 흔한 우회로).
//  plain(#4530) — 화면 검색이 사람이 친 글을 글자 그대로 찾는다(search-util parsePlainGrep). 없으면 종전 grep(정규식·토큰).
export interface ProjectSearchOpts { level?: string; listId?: number; status?: string; limit?: number; mode?: ProjectGrepMode; context?: number; viewer?: Viewer; plain?: boolean }

// grep 결과 SELECT — 전문(description)은 스니펫 계산용으로만, 응답에선 뺀다(전문 누출·토큰폭주 방지).
//  보관·초안 표시와 상위 이름(#4530)도 싣는다 — 상위 이름은 행마다 하위 질의가 아니라 `pp` 한 번의 LEFT JOIN(P_PARENT_JOIN)으로.
//  ⚠ 보관·휴지통 표식은 **맨 위 프로젝트 행에만** 붙는다(setProjectArchived/Trashed 가 level='project' 만 고친다). 그래서 태스크의
//   «보관됨» 은 제 뿌리(태스크 → 부모 · 서브태스크 → 조부모)를 봐야 한다 — pp(부모)·pr(뿌리) 두 번의 LEFT JOIN 으로 한 번에 편다.
const P_GREP_SEL = ["id", "level", "parent_id", "name", "description", "status", "status_category", "list_id", "updated_at"]
  .map((c) => "p." + c).join(", ");
const P_GREP_NAMES_SEL = ["id", "level", "parent_id", "name", "status", "status_category", "list_id", "updated_at"]
  .map((c) => "p." + c).join(", ");
const P_PARENT_JOIN = "LEFT JOIN project pp ON pp.id = p.parent_id LEFT JOIN project pr ON pr.id = CASE WHEN p.level='subtask' THEN pp.parent_id ELSE pp.id END";
const P_PARENT_SEL = "pp.name AS parent_name, (p.archived_at IS NOT NULL OR pr.archived_at IS NOT NULL) AS archived, COALESCE(p.draft, false) AS draft";
// 내부 보드 앵커(__board__)는 검색 대상 아님(listProjects 도 제외) — task/subtask 는 folder NULL 이라 통과.
//  ★ 휴지통도 검색 대상이 아니다(#4530) — 목록(listProjects)은 trashed_at 을 빼는데 검색 경로들만 안 빼서, 버린 프로젝트가
//   표시 없이 결과에 섞였다. 게다가 버리는 순간 updated_at 이 갱신돼 글자 검색(최신순)에서 오히려 1위로 올랐다(실측 #4304).
//   태스크·서브태스크는 표식이 뿌리에만 있으므로 부모·조부모 중 버려진 것이 있으면 함께 뺀다.
//  ⚠ 부모(tp)를 번호로 바로 찾고 조부모(tg)는 그 부모에서 잇는다 — 상관 조건은 `tp.id = p.parent_id` 하나뿐이다.
//   처음 꼴(`tr.trashed_at IS NOT NULL AND (tr.id = p.parent_id OR tr.id = (SELECT … ))`)은 실행 계획에 따라 «맞은 줄 × 휴지통 줄 전부»
//   를 대조하며 줄마다 부모를 다시 찾았다(PG17 실측: «세션» 1,511줄 × 134 = 202,297번). 매니지드에서 «세션» 7.3초 · «배포» 3.5초
//   (배포 뒤 실측, 같은 WHERE 의 개수 세기는 0.8초 · 0.5초 — 계획이 달랐다). 이 꼴은 어떤 계획이든 줄마다 번호 조회 한두 번이다.
const P_SEARCH_BASE = `p.folder IS DISTINCT FROM '__board_anchor__' AND p.trashed_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM project tp LEFT JOIN project tg ON tg.id = tp.parent_id
                   WHERE tp.id = p.parent_id AND (tp.trashed_at IS NOT NULL OR tg.trashed_at IS NOT NULL))`;

// 공통 WHERE(grep 매처 + 앵커 제외 + level/list_id/status 필터). params 에 push 하고 절 문자열 반환.
function projectGrepWhere(plan: GrepPlan, opts: ProjectSearchOpts, params: unknown[], pv?: ProjectVis, raw?: string): string {
  //  **번호로도 찾는다**(2026-08-25 상민님). 사람은 프로젝트를 번호로 부른다(#1835) — 그런데 종전엔 이름·본문만 봐서,
  //   본문에 우연히 그 숫자가 없으면 자기 번호로 자기를 못 찾았다. 정확일치만 OR 로 얹는다(부분일치는 idEquals 주석 참고).
  //   공개범위·앵커 제외 같은 **기본 필터는 그대로 AND** 다 — 번호를 안다고 안 보이는 것이 보이면 안 된다.
  const idPred = raw ? idEquals("p.id", raw, params) : null;
  //  **번호의 식구도 함께**(#4530 검색 품질, 원준 2026-10-05 «프로젝트나 세션의 4자리 … 검색하면 어떤게 나올지는 너가 알아서 좀 잘») —
  //   화면 검색(plain)에서 번호를 치면 그 번호 한 줄만 나왔다. 프로젝트 번호면 그 태스크·서브태스크가, 태스크 번호면 바로 위 프로젝트가
  //   같이 나와야 «그 번호의 일» 이 한눈에 보인다. 번호의 주인은 exactFirst 가 맨 위에 세운다(searchProjects). 에이전트 grep 은 종전 그대로.
  const idParam = idPred ? `$${params.length}` : "";
  const family = idPred && opts.plain
    ? ` OR p.parent_id = ${idParam} OR p.id = (SELECT x.parent_id FROM project x WHERE x.id = ${idParam})`
      + ` OR p.parent_id IN (SELECT y.id FROM project y WHERE y.parent_id = ${idParam})`
    : "";
  const match = grepWhere(["p.name", "p.description"], plan, params);
  const wh: string[] = [idPred ? `((${match}) OR ${idPred}${family})` : match, P_SEARCH_BASE];
  if (opts.level) { params.push(opts.level); wh.push(`p.level=$${params.length}`); }
  if (opts.listId != null) { params.push(opts.listId); wh.push(`p.list_id=$${params.length}`); }
  if (opts.status) { params.push(opts.status); wh.push(`p.status=$${params.length}`); }
  // 공개범위(#1291) — 태스크/서브태스크는 자기 list_id 가 비어 있으므로 **조상 프로젝트**의 list_id 로 판정한다.
  //  (자기 행 기준으로 걸면 잠긴 프로젝트의 태스크가 'NULL=전원'으로 전부 새어나간다.)
  if (pv !== undefined) wh.push(projectVisPredicate(PROJECT_ROW_LIST_ID_SQL, PROJECT_ROW_ROOT_ID_SQL, pv));
  return wh.join(" AND ");
}

// 행이 속한 **프로젝트의** list_id — 프로젝트 행은 자기 값, task/subtask 는 부모(→조부모)를 타고 올라간다.
//  ⚠ 프로젝트 행(parent_id NULL)에서 서브쿼리만 쓰면 결과가 NULL 이 되어 '미분류=전원'으로 오판한다 → COALESCE 순서가 중요.
const PROJECT_ROW_LIST_ID_SQL = `COALESCE(p.list_id, (
  SELECT pr2.list_id FROM project par2
    LEFT JOIN project pr2 ON pr2.id = CASE WHEN p.level='subtask' THEN par2.parent_id ELSE par2.id END
   WHERE par2.id = p.parent_id))`;
// 행이 속한 **프로젝트의** id(#5522 초안 판정) — 위와 같은 조상 타기. 프로젝트 행은 자기 id.
const PROJECT_ROW_ROOT_ID_SQL = `COALESCE((
  SELECT CASE WHEN p.level='subtask' THEN par3.parent_id ELSE par3.id END FROM project par3
   WHERE par3.id = p.parent_id), p.id)`;

function toProjectRow(r: Record<string, unknown>): ProjectSearchRow {
  return {
    id: Number(r.id), level: r.level as string, parent_id: r.parent_id == null ? null : Number(r.parent_id),
    name: r.name as string, status: r.status as string, status_category: (r.status_category as string | null) ?? null,
    list_id: r.list_id == null ? null : Number(r.list_id), updated_at: r.updated_at as string,
    archived: r.archived === true, draft: r.draft === true,
    parent_name: typeof r.parent_name === "string" ? r.parent_name : null,
  };
}

// mode='count' — 매치 총건수만(페이징·존재확인용).
export async function countProjectGrep(qstr: string, opts: ProjectSearchOpts = {}): Promise<number> {
  const pv = opts.viewer === undefined ? undefined : await projectVisFor(opts.viewer);
  const { result } = await grepExec(qstr, async (plan) => {
    const params: unknown[] = [];
    const where = projectGrepWhere(plan, opts, params, pv, qstr);
    const rows = await q(itemsPool, `SELECT count(*)::int AS n FROM project p WHERE ${where}`, params);
    return Number(rows[0]?.n ?? 0);
  }, { plain: opts.plain });
  return result;
}

// grep — name/description 매칭(정규식 또는 토큰 AND) → 매치 줄 스니펫. 의미검색 아님(그건 hybridSearchProjects). 최신순.
export async function searchProjects(qstr: string, opts: ProjectSearchOpts = {}): Promise<ProjectSearchRow[]> {
  const withBody = opts.mode !== "names";
  const sel = withBody ? P_GREP_SEL : P_GREP_NAMES_SEL;
  const pv = opts.viewer === undefined ? undefined : await projectVisFor(opts.viewer);
  const { result: rows, plan } = await grepExec(qstr, async (p) => {
    const params: unknown[] = [];
    const where = projectGrepWhere(p, opts, params, pv, qstr);
    const first = exactFirst("p.id", qstr, "id", params);   // 번호의 주인이 LIMIT 에 잘리지 않게(exactFirst 주석)
    const tf = titleFirst("p.name", p, params);              // 이름에 모든 낱말이 든 것이 본문만 스친 최근 것에 잘리지 않게(#4530)
    params.push(Math.min(opts.limit ?? 20, 100));
    //  ★ 두 번에 나눈다 — ① 맞은 것 중 n 개의 번호만 고르고 ② 그 n 줄에만 상위(부모 이름·뿌리 보관)를 붙인다(#4530 배포 뒤 실측).
    //   한 문장일 때 매니지드에서 흔한 낱말이 느렸다 — «세션»(맞는 줄 1,502) 6.5~7.3초 · «배포»(679) 3.2~3.5초. 같은 WHERE 로
    //   개수만 세면 0.8초 · 0.5초, 종류(level)·상태로 좁히면 0.1~0.6초 — JS 경로는 같고 SQL 만 달랐다. 로컬(PG17, 같은 데이터)에선
    //   재현되지 않아 실행 계획을 특정하지 못했다 — 그래서 어느 계획이 골라지든 JOIN 이 n 줄에만 돌게 문장을 나눈다.
    const ids = (await q(itemsPool,
      `SELECT p.id FROM project p WHERE ${where} ORDER BY ${first}${tf}p.updated_at DESC, p.id DESC LIMIT $${params.length}`, params))
      .map((r) => Number(r.id));
    if (!ids.length) return [];
    const byId = new Map((await q(itemsPool,
      `SELECT ${sel}, ${P_PARENT_SEL} FROM project p ${P_PARENT_JOIN} WHERE p.id = ANY($1::int[])`, [ids])).map((r) => [Number(r.id), r]));
    return ids.map((id) => byId.get(id)).filter((r): r is Record<string, unknown> => !!r);
  }, { plain: opts.plain });
  return rows.map((r) => {
    const base = toProjectRow(r);
    if (withBody) base.snippet = grepSnippet((r.description as string | null) ?? "", plan, opts.context, "project_get_v6");
    return base;
  });
}

// ── 하이브리드 검색(project_search) — 벡터(cosine) ∪ 렉시컬(grep) RRF 융합. knowledge hybridSearchKnowledge 와 동형. ──
//  임베딩 off / 쿼리 임베딩 실패 / SQL 실패 → 전부 searchProjects(렉시컬)로 폴백(하위호환·safe-by-construction).
export async function hybridSearchProjects(qstr: string, opts: ProjectSearchOpts = {}): Promise<ProjectSearchRow[]> {
  //  질의 임베딩은 한 자리(embedQuery — 기억·동시 요청 공유·짧은 상한, #4530). off·실패 → grep 그대로.
  const qvec = (await embedQuery(qstr)).vec;
  if (!qvec) return searchProjects(qstr, opts);               // off · 쿼리 임베딩 실패 → 폴백
  try {
    const pv = opts.viewer === undefined ? undefined : await projectVisFor(opts.viewer);
    return await rrfSearchProjects(qstr, qvec, opts, pv);
  } catch (e) {
    console.warn(`[embeddings] 프로젝트 하이브리드 검색 실패 — 렉시컬 폴백: ${(e as Error)?.message}`);
    return searchProjects(qstr, opts);                        // pgvector 컬럼 부재 등 → 폴백
  }
}

// RRF 융합 = SQL 한 방(쿼리 임베딩은 JS 에서 계산해 $n::vector 로 주입). lex/vec CTE 각 후보 → row_number rank → RRF 점수.
//  knowledge rrfSearch 와 동일 골격(테이블·키·컬럼만 project). lex 채널은 최신순 랭크(knowledge 와 동일 — 렉시컬 상대순위 없음).
async function rrfSearchProjects(qstr: string, qvec: number[], opts: ProjectSearchOpts, pv?: ProjectVis): Promise<ProjectSearchRow[]> {
  const withBody = opts.mode !== "names";
  const sel = withBody ? P_GREP_SEL : P_GREP_NAMES_SEL;
  const limit = Math.min(opts.limit ?? 20, 100);
  const plan = opts.plain ? parsePlainGrep(qstr) : parseGrep(qstr);
  const params: unknown[] = [];
  // 렉시컬 채널 WHERE — grep 매처 + 앵커 제외 + level/list/status(searchProjects 와 동일).
  //  ⚠ 공개범위 술어는 여기(후보 CTE)가 아니라 **최종 SELECT** 에 건다(아래) — 벡터 채널이 HNSW 근사탐색이라
  //   후보 단계에서 걸러내면 이웃 상위 N 개가 비가시 문서로 채워졌을 때 결과가 통째로 비는 리콜 붕괴가 난다.
  //   이름이 DB 밖으로 나가지 않으므로 최종 필터로도 누출은 없다.
  const lexWhere = projectGrepWhere(plan, opts, params, undefined, qstr);
  // 벡터 채널 WHERE — 같은 필터(+ 임베딩 보유 행만). params 공유.
  const vecWh: string[] = [P_SEARCH_BASE, `p.embedding_vector IS NOT NULL`];
  if (opts.level) { params.push(opts.level); vecWh.push(`p.level=$${params.length}`); }
  if (opts.listId != null) { params.push(opts.listId); vecWh.push(`p.list_id=$${params.length}`); }
  if (opts.status) { params.push(opts.status); vecWh.push(`p.status=$${params.length}`); }
  const vecWhere = vecWh.join(" AND ");
  params.push(toVectorLiteral(qvec)); const qp = `$${params.length}::vector`;
  params.push(HYBRID_CANDIDATES); const candP = `$${params.length}`;
  params.push(RRF_K); const kP = `$${params.length}`;
  params.push(limit); const limP = `$${params.length}`;
  //  번호 지목이면 그 행을 후보 자르기 전·최종 정렬 모두에서 맨 앞에(exactFirst 주석 — 같은 이유로 RRF 합산에서도 밀린다).
  const first = exactFirst("p.id", qstr, "id", params);
  //  렉시컬 순위도 «이름에 모든 낱말이 든 것 먼저» (#4530, knowledge rrfSearch 와 같은 이유).
  const tf = titleFirst("p.name", plan, params);
  const sql = `
    WITH lex AS (
      SELECT p.id, row_number() OVER (ORDER BY ${first}${tf}p.updated_at DESC) AS rank
      FROM project p WHERE ${lexWhere} ORDER BY ${first}${tf}p.updated_at DESC LIMIT ${candP}
    ),
    vec AS (
      SELECT p.id, row_number() OVER (ORDER BY p.embedding_vector <=> ${qp}) AS rank
      FROM project p WHERE ${vecWhere} ORDER BY p.embedding_vector <=> ${qp} LIMIT ${candP}
    ),
    fused AS (
      SELECT id, SUM(1.0/(${kP} + rank)) AS score
      FROM (SELECT id, rank FROM lex UNION ALL SELECT id, rank FROM vec) u
      GROUP BY id
    )
    SELECT ${sel}, ${P_PARENT_SEL}, f.score::float8 AS score
    FROM fused f JOIN project p ON p.id=f.id ${P_PARENT_JOIN}
    WHERE ${projectVisPredicate(PROJECT_ROW_LIST_ID_SQL, PROJECT_ROW_ROOT_ID_SQL, pv ?? PROJECT_VIS_ALL)}
    ORDER BY ${first}f.score DESC LIMIT ${limP}`;
  const rows = await q(itemsPool, sql, params);
  return rows.map((r) => {
    const base = toProjectRow(r);
    base.score = Number(r.score);
    if (withBody) base.snippet = grepSnippet((r.description as string | null) ?? "", plan, opts.context, "project_get_v6");
    return base;
  });
}

// ── 유사 프로젝트(절대 코사인, #1762) — knowledge findSimilarKnowledge 와 동형. ──
//  hybridSearchProjects(RRF) 와 직교: RRF 점수는 **순위 역수**(Σ 1/(k+rank))라 절대 의미가 없다 —
//  무관한 질의에도 상위 N 이 늘 나오므로 "관련 있으면 보여주고 없으면 아무것도 안 한다"는 게이팅에 쓸 수 없다.
//  (실측 2026-08-18: 무관 질의 top5 가 0.0164·0.0161·0.0159… 로 촘촘 — 임계를 그을 자리가 없다.)
//  이건 코사인 유사도(0~1)를 그대로 돌려주므로 minScore 로 임계 비교가 된다. 용도: 세션↔프로젝트 연결 후보
//  회수(훅), 신규 프로젝트 생성 전 중복 확인. 임베딩 off / 대상 미임베딩이면 **빈 결과**(폴백 없음 — 벡터 전용).
export interface ProjectSimilarRow extends ProjectSearchRow { similarity: number }
export interface ProjectSimilarOpts {
  text?: string;          // 기준 텍스트(즉시 임베딩) — id 와 택일
  id?: number;            // 기준 프로젝트(저장된 임베딩 재사용, 자기 제외) — text 와 택일
  limit?: number; minScore?: number;
  level?: string; listId?: number; status?: string;
  includeDone?: boolean;  // 기본 false — done·canceled 는 제외(연결 후보로 죽은 프로젝트를 권하지 않는다)
  viewer?: Viewer;
}
export async function findSimilarProjects(opts: ProjectSimilarOpts = {}, diag?: { embeddings?: "off"; degraded?: boolean }): Promise<ProjectSimilarRow[]> {
  // 1) 쿼리 벡터 리터럴 — id(저장된 벡터 재사용, 재임베딩 불요) 또는 text(즉시 임베딩).
  const pv = opts.viewer === undefined ? undefined : await projectVisFor(opts.viewer);
  let vecLiteral: string | null = null;
  if (opts.id != null) {
    // 기준 프로젝트도 볼 수 있어야 한다 — 안 보이는 프로젝트의 임베딩으로 이웃을 훑는 건 그 프로젝트를
    //  지렛대 삼아 "무엇에 대한 일인가"를 역추적하는 우회로다(knowledge similar 의 assertKnowledgeVisible 과 같은 이유).
    const vis = pv === undefined ? "TRUE" : projectVisPredicate(PROJECT_ROW_LIST_ID_SQL, PROJECT_ROW_ROOT_ID_SQL, pv);
    const r = await one(itemsPool, `SELECT p.embedding_vector::text AS v FROM project p WHERE p.id=$1 AND ${vis}`, [opts.id]);
    vecLiteral = (r as { v?: string | null } | undefined)?.v ?? null;   // 미임베딩·비가시 → null → []
  } else if (opts.text && opts.text.trim()) {
    const qe = await embedQuery(opts.text);
    if (qe.status === "off") { if (diag) diag.embeddings = "off"; return []; }   // 임베딩 off → 유사 없음(꺼졌다고 말한다)
    if (!qe.vec) { if (diag) diag.degraded = true; return []; }                   // 쿼리 임베딩 실패·시간 초과 → 빈 결과 + «못 물어봄»(#4530)
    vecLiteral = toVectorLiteral(qe.vec);
  }
  if (!vecLiteral) return [];
  // 2) 최근접 — 코사인 거리 오름차순. 미임베딩·앵커·(기본)완료 제외, minScore 이상만.
  const limit = Math.min(Math.max(opts.limit ?? 5, 1), 50);
  const minScore = typeof opts.minScore === "number" ? opts.minScore : 0;
  try {
    const params: unknown[] = [vecLiteral]; const qp = `$1::vector`;    // $1 = 쿼리 벡터(거리·유사도·정렬에 공유)
    const wh: string[] = [P_SEARCH_BASE, `p.embedding_vector IS NOT NULL`];
    if (opts.id != null) { params.push(opts.id); wh.push(`p.id <> $${params.length}`); }
    if (opts.level) { params.push(opts.level); wh.push(`p.level=$${params.length}`); }
    if (opts.listId != null) { params.push(opts.listId); wh.push(`p.list_id=$${params.length}`); }
    if (opts.status) { params.push(opts.status); wh.push(`p.status=$${params.length}`); }
    if (!opts.includeDone) wh.push(`COALESCE(p.status_category,'') NOT IN ('done','canceled')`);
    params.push(minScore); const minP = `$${params.length}`;
    params.push(Math.min(limit * 10, 500)); const candP = `$${params.length}`;   // 후보는 넓게(공개범위 필터 여유분)
    params.push(limit); const limP = `$${params.length}`;
    // ⚠ 공개범위 술어를 **후보 스캔(cand)에 넣지 않는다** — 이 스캔이 곧 HNSW 근사탐색(ORDER BY <=> … LIMIT)이라
    //  거기에 술어를 얹으면 탐색목록 안에서만 사후 필터돼 결과가 통째로 비는 리콜 붕괴가 난다(#1291 R2-#6, knowledge 와 동일).
    //  cand 가 level·parent_id·list_id 를 실어야 바깥 술어(PROJECT_ROW_LIST_ID_SQL, 별칭 p)가 그대로 붙는다.
    const vis = pv === undefined ? "TRUE" : projectVisPredicate(PROJECT_ROW_LIST_ID_SQL, PROJECT_ROW_ROOT_ID_SQL, pv);
    const sql = `
      WITH cand AS (
        SELECT ${P_GREP_SEL}, p.archived_at, p.draft, (1 - (p.embedding_vector <=> ${qp}))::float8 AS similarity
        FROM project p
        WHERE ${wh.join(" AND ")} AND (1 - (p.embedding_vector <=> ${qp})) >= ${minP}
        ORDER BY p.embedding_vector <=> ${qp}
        LIMIT ${candP}
      )
      SELECT ${P_GREP_SEL}, p.similarity, ${P_PARENT_SEL} FROM cand p ${P_PARENT_JOIN}
      WHERE ${vis}
      ORDER BY p.similarity DESC
      LIMIT ${limP}`;
    const rows = await q(itemsPool, sql, params);
    return rows.map((r) => {
      const base = toProjectRow(r) as ProjectSimilarRow;
      base.similarity = Number(r.similarity);
      base.snippet = previewBody((r.description as string | null) ?? "");   // 식별용 앞부분(전문은 project_get_v6)
      return base;
    });
  } catch (e) {
    console.warn(`[embeddings] 유사 프로젝트 조회 실패: ${(e as Error)?.message}`);
    if (diag) diag.degraded = true;
    return [];                                                          // pgvector 부재 등 → 빈 결과(검색·저장 무손상)
  }
}
