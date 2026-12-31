import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Signal } from "../agent-runtime/work-trigger.js";
import type { LivelyUser } from "../context.js";
import type { ProjectRow } from "../v6/project-store.js";
import { itemsPool, type Db } from "../db/client.js";
import { stageProductEvent, flushProductEvent } from "./product-outbox.js";
import { perTenantState } from "../org/tenant-context.js";
import { taskParticipants } from "../v6/task-assignees.js";

type Subject = { type: "task" | "source"; id: number } | { type: "knowledge"; id: string };
type Origin = { user?: LivelyUser; runId?: string; jobId?: number; scheduled?: boolean };
const validNumber = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0;
const validName = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0 &&
  v.length <= 1024 && !v.startsWith("memory:") && !v.includes("\0");

// 임의 자료를 끼워 넣어 허용된 다른 자료의 권한으로 보내지 못하게 한다.
export function productSubject(appId: string, fields: Signal["fields"]): Subject | null {
  const keys = ["task_id", "source_id", "knowledge_id"].filter(k => Object.hasOwn(fields,k));
  if (keys.length !== 1) return null;
  if (appId === "projects" && validNumber(fields.task_id)) return { type: "task", id: fields.task_id };
  if (appId !== "company-brain") return null;
  if (validNumber(fields.source_id)) return { type: "source", id: fields.source_id };
  if (validName(fields.knowledge_id)) return { type: "knowledge", id: fields.knowledge_id };
  return null;
}

/** 보관하거나 휴지통에 있는 것을 뺀 과업(t)과 그 프로젝트(root)다. 뒤에 AND 조건을 이어 쓴다. */
export const liveTask = `FROM project t JOIN project p ON p.id=t.parent_id AND p.tenant_id=t.tenant_id
  JOIN project root ON root.id=CASE WHEN t.level='subtask' THEN p.parent_id ELSE p.id END AND root.tenant_id=t.tenant_id
  WHERE t.level IN ('task','subtask') AND root.level='project'
    AND t.trashed_at IS NULL AND p.trashed_at IS NULL AND root.trashed_at IS NULL
    AND t.archived_at IS NULL AND p.archived_at IS NULL AND root.archived_at IS NULL`;

// 열람 술어는 신규 저장도 지원하므로 없는 행에 true를 돌려준다. 존재·활성 상태와 권한을 별도로 확인한다.
async function mayRead(subject: Subject, actor: LivelyUser, fields: Signal["fields"]): Promise<boolean> {
  const { registry } = await import("../capabilities/index.js");
  const { capAllowed } = await import("../capabilities/cap-permission.js");
  const name = subject.type === "task" ? "project_get_v6" : subject.type === "source" ? "source_get" : "knowledge_get";
  const cap = registry.get(name);
  if (!cap || !capAllowed(actor, cap)) return false;
  const viewer = actor.userId;
  if (subject.type === "task") {
    const row = (await itemsPool.query(`SELECT root.id AS project_id,t.status,t.status_category,t.due_date,t.assignee,
      ARRAY(SELECT member_id FROM task_assignee WHERE task_id=t.id) AS assignees ${liveTask} AND t.id=$1`, [subject.id])).rows[0];
    if (!row || (fields.project_id !== undefined && fields.project_id !== Number(row.project_id))) return false;
    // 기한이 지났거나 새로 맡은 과업은 아직 끝나지 않았고 그 기한과 담당이 그대로일 때만 시작한다.
    if ((fields.due_date !== undefined || fields.assignee !== undefined) && isClosed(row)) return false;
    if (fields.due_date !== undefined && row.due_date !== fields.due_date) return false;
    if (fields.assignee !== undefined && !taskParticipants(row).includes(String(fields.assignee))) return false;
    const { canSeeProjectRow } = await import("../v6/visibility.js");
    return canSeeProjectRow(subject.id, viewer);
  }
  if (subject.type === "knowledge") {
    if (!(await itemsPool.query("SELECT 1 FROM knowledge WHERE name=$1 AND lifecycle='active'", [subject.id])).rowCount) return false;
    const { canSeeKnowledge } = await import("../v6/visibility.js");
    return canSeeKnowledge(subject.id, viewer);
  }
  if (!(await itemsPool.query("SELECT 1 FROM source WHERE id=$1 AND lifecycle='active'", [subject.id])).rowCount) return false;
  const { canSeeSource } = await import("../v6/source-store.js");
  return canSeeSource(subject.id, viewer);
}

export async function canReceiveProductEvent(appId: string, fields: Signal["fields"], agentKey: string): Promise<boolean> {
  const subject = productSubject(appId, fields);
  if (!subject) return false;
  const { memberOfAgentKey, agentMemberUser } = await import("../v6/record/agent-member.js");
  const member = await memberOfAgentKey(agentKey);
  // 과업을 맡았다는 사건은 그 담당 자신만 받는다.
  if (!member || (fields.assignee !== undefined && fields.assignee !== member)) return false;
  const user = await agentMemberUser(member);
  return user ? mayRead(subject, user, fields) : false;
}

export async function canRequestProductReview(appId: string, fields: Signal["fields"], memberId: string): Promise<boolean> {
  const subject = productSubject(appId, fields);
  if (!subject || subject.type === "source" || !memberId) return false;
  const { getMember } = await import("../org/store.js");
  const m = await getMember(memberId);
  if (!m || m.state !== "active" || m.kind !== "human") return false;
  const { grantsField, effectiveScopes } = await import("../auth/permissions.js");
  return mayRead(subject, { userId: m.id, email: m.email ?? "", scopes: effectiveScopes(m), ...grantsField(m), projects: ["*"] }, fields);
}

// 사건 원문은 권한을 다시 확인해 읽는다. 본문, 제목, 실행 토큰과 내부 지시는 구독 메시지에 저장하지 않는다.
function event(name: string, revision: unknown[], fields: Signal["fields"]): Signal {
  const id = createHash("sha256").update(JSON.stringify([name, ...revision])).digest("hex");
  return { kind: "event", name, event_id: name + ":" + id, fields };
}
type KnowledgeStamp = { created: string; changed: string | null; deletion: string | null };
const validVersion = (v: unknown): v is number => validNumber(v) && v <= 2147483647;

export function savedKnowledgeEvent(name: string, revision: string | number, stamp?: KnowledgeStamp): Signal | null {
  // 두 인자만 쓰는 형식은 이미 발행한 사건을 판별할 때만 유지한다.
  const identity = stamp ? [name, revision, stamp.created, stamp.changed, stamp.deletion] : [name, revision];
  return validName(name) ? event("knowledge.saved", identity, { knowledge_id: name, version: revision }) : null;
}

// 동명 문서의 1판과 판을 올리지 않은 본문 수정을 구분한다. JS Date로 바꾸면 마이크로초가 잘린다.
// 가져오기·복원으로 두 시각이 모두 같을 때는 마지막 삭제 기록으로 구분한다. 공개 필드는 바꾸지 않는다.
export async function storedKnowledgeEvent(db: Db, name: string, version: number): Promise<Signal | null> {
  if (!validName(name) || !validVersion(version)) return null;
  const { rows: [stamp] } = await db.query<KnowledgeStamp>(`
    SELECT extract(epoch FROM coalesce(k.created_at,k.updated_at))::text AS created,
           extract(epoch FROM k.body_updated_at)::text AS changed,
           (SELECT max(a.id)::text FROM org_content_audit a WHERE a.tenant_id=k.tenant_id
              AND a.entity='knowledge' AND a.entity_key=k.name AND a.op='delete') AS deletion
    FROM knowledge k WHERE k.name=$1 AND k.version=$2 AND k.lifecycle='active' FOR SHARE OF k`, [name, version]);
  return stamp ? savedKnowledgeEvent(name, version, stamp) : null;
}

export async function matchesPublishedVersion(db: Db, appId: string, message: Signal, queuedId?: string): Promise<boolean> {
  if (appId !== "company-brain" || message.kind !== "event" || message.name !== "knowledge.saved") return true;
  const { knowledge_id: name, version } = message.fields;
  if (!validName(name) || (typeof version !== "string" && typeof version !== "number")) return false;
  const n = Number(version);
  if (!validVersion(n) || String(n) !== String(version)) return false;
  if (message.event_id !== savedKnowledgeEvent(name, version)?.event_id) {
    return (await storedKnowledgeEvent(db, name, n))?.event_id === message.event_id;
  }
  // 구판은 이름과 판만 남아 있다. 이미 접수했다면 그 뒤 생성·수정된 원문을 열지 않는다.
  // 접수 전에는 발행 시각이 없어 삭제 이력이 있는 동명 지식을 구분할 수 없다.
  // 구판 저장·승인의 감사 기록이 있으면 당시 본문도 DB 안에서 비교한다.
  const current = await db.query(`
    SELECT 1 FROM knowledge k LEFT JOIN agent_event_queue q ON q.tenant_id=k.tenant_id AND q.id=$3
    WHERE k.name=$1 AND k.version=$2 AND k.lifecycle='active'
      AND ($3::text IS NULL OR q.created_at>=coalesce(greatest(k.created_at,k.body_updated_at),k.updated_at))
      AND NOT EXISTS (
        SELECT 1 FROM org_content_audit a
        WHERE a.tenant_id=k.tenant_id AND a.entity='knowledge' AND a.entity_key=k.name AND (
          (a.op='delete' AND ($3::text IS NULL OR a.at>=q.created_at))
          OR ($3::text IS NULL AND a.op IN ('insert','update','set_lifecycle') AND a.after->>'lifecycle'='active'
              AND a.after->>'version'=k.version::text AND a.after ? 'body_md'
              AND a.after->>'body_md' IS DISTINCT FROM k.body_md)
        )
      ) FOR SHARE OF k`, [name, n, queuedId ?? null]);
  return !!current.rowCount;
}

// 외부에서 취소한 과업은 상태 칸이 done이고 분류만 canceled다. 분류가 있으면 분류로 완료를 가린다.
const phaseOf = (task: Pick<ProjectRow, "status" | "status_category">) => task.status_category ?? task.status;
const isDone = (task: ProjectRow) => phaseOf(task) === "done";
const isClosed = (task: Pick<ProjectRow, "status" | "status_category">) => ["done","canceled"].includes(phaseOf(task));
const isListed = (task: ProjectRow, projectId: number) =>
  ["task","subtask"].includes(task.level) && !task.trashed_at && !task.archived_at && validNumber(projectId);
const taskFields = (task: ProjectRow, projectId: number) => ({ task_id: Number(task.id), project_id: projectId, status: task.status });

export function eventForTask(before: ProjectRow | null, task: ProjectRow, projectId: number, today?: string): Signal | null {
  if (!isListed(task,projectId)) return null;
  const fields = taskFields(task,projectId);
  if (today) {
    if (isClosed(task) || !task.due_date || task.due_date >= today) return null;
    return event("task.overdue", [task.id,task.due_date], { ...fields, due_date: task.due_date });
  }
  const keys = ["name","description","status","status_raw","priority","start_date","due_date","assignee","assignees","parent_id"] as const;
  if (before && keys.every(key => isDeepStrictEqual(before[key],task[key]))) return null;
  const name = !before ? "task.created" : isDone(task) && !isDone(before) ? "task.completed" : "task.updated";
  return event(name,[task.id,task.updated_at,keys.map(key => task[key])],fields);
}

/** 담당에 새로 들어온 구성원마다 한 건이다. 받을 수 있는 쪽은 그 담당뿐이라 사람의 것은 발행할 때 걸러진다. */
export function eventsForAssignees(before: ProjectRow | null, task: ProjectRow, projectId: number): Signal[] {
  if (!isListed(task,projectId) || isClosed(task)) return [];
  const previous = before ? taskParticipants(before) : [];
  return taskParticipants(task).filter(id => !previous.includes(id)).map(assignee =>
    event("task.assigned",[task.id,task.updated_at,assignee],{ ...taskFields(task,projectId), assignee }));
}

export const stageSourceCollected=(db:Db,id:number,origin:Origin) =>
  stageProductEvent(db,"company-brain",validNumber(id) ? event("source.collected",[id],{source_id:id}) : null,origin);

const scan = perTenantState(() => ({ after: 0, next: 0 }));
/** 기한은 달력 날짜다. 구독하기 전에 이미 지난 기한을 한꺼번에 소급 청구하지 않는다.
 * 다음 정비에서 이어 보며, 여러 서버가 같은 행을 보더라도 실행 원장은 기한별로 한 번만 접수한다. */
export async function checkOverdueTasks(now = Date.now()): Promise<number> {
  const cursor = scan();
  if (cursor.next > now) return 0;
  cursor.next = now + 60_000;
  const first = (await itemsPool.query(`SELECT to_char(min(updated_at) AT TIME ZONE 'Asia/Seoul','YYYY-MM-DD') AS since,
    to_char(now() AT TIME ZONE 'Asia/Seoul','YYYY-MM-DD') AS today FROM agent_work_trigger
    WHERE NOT archived AND spec->>'kind'='event' AND spec->>'enabled'='true' AND spec->>'app'='projects'
      AND spec->>'name'='task.overdue'`)).rows[0];
  if (!first?.since) { cursor.after = 0; return 0; }
  const rows = (await itemsPool.query<ProjectRow & { project_id: number }>(
    `SELECT t.id,t.status,t.status_category,t.due_date,t.level,root.id AS project_id ${liveTask}
      AND t.id>$1 AND t.due_date >= $2 AND t.due_date < $3 AND t.status NOT IN ('done','canceled')
      AND COALESCE(t.status_category,'') NOT IN ('done','canceled')
      AND NOT EXISTS (SELECT 1 FROM agent_event_queue q WHERE q.app_id='projects'
        AND q.signal->>'name'='task.overdue' AND q.signal->'fields'->>'task_id'=t.id::text
        AND q.signal->'fields'->>'due_date'=t.due_date)
      ORDER BY t.id LIMIT 32`, [cursor.after, first.since, first.today])).rows;
  for (const task of rows) {
    const message = eventForTask(null,task,Number(task.project_id),first.today);
    await flushProductEvent(await stageProductEvent(itemsPool,"projects",message,{scheduled:true}));
  }
  cursor.after = rows.length === 32 ? Number(rows[rows.length-1].id) : 0;
  return rows.length;
}
