import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Signal } from "../agent-runtime/work-trigger.js";
import type { LivelyUser } from "../context.js";
import type { ProjectRow } from "../v6/project-store.js";
import { itemsPool } from "../db/client.js";
import { logger } from "../log.js";
import { perTenantState } from "../org/tenant-context.js";

type Product = "projects" | "company-brain";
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

const liveTask = `FROM project t JOIN project p ON p.id=t.parent_id AND p.tenant_id=t.tenant_id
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
    const row = (await itemsPool.query(`SELECT root.id AS project_id,t.status_category,t.due_date ${liveTask} AND t.id=$1`, [subject.id])).rows[0];
    if (!row || (fields.project_id !== undefined && fields.project_id !== Number(row.project_id))) return false;
    if (fields.due_date !== undefined && (row.due_date !== fields.due_date || ["done","canceled"].includes(row.status_category))) return false;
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
  const user = member && await agentMemberUser(member);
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
export function savedKnowledgeEvent(name: string, revision: string | number): Signal | null {
  return validName(name) ? event("knowledge.saved", [name, revision], { knowledge_id: name, version: revision }) : null;
}

export function eventForTask(before: ProjectRow | null, task: ProjectRow, projectId: number, today?: string): Signal | null {
  if (!["task","subtask"].includes(task.level) || task.trashed_at || task.archived_at || !validNumber(projectId)) return null;
  const fields = { task_id: Number(task.id), project_id: projectId, status: task.status };
  const done = task.status_category === "done" || task.status === "done";
  if (today) {
    if (done || task.status_category === "canceled" || !task.due_date || task.due_date >= today) return null;
    return event("task.overdue", [task.id,task.due_date], { ...fields, due_date: task.due_date });
  }
  const keys = ["name","description","status","status_raw","priority","start_date","due_date","assignee","assignees","parent_id"] as const;
  if (before && keys.every(key => isDeepStrictEqual(before[key],task[key]))) return null;
  const finished = done && before && before.status !== "done" && before.status_category !== "done";
  const name = !before ? "task.created" : finished ? "task.completed" : "task.updated";
  return event(name,[task.id,task.updated_at,keys.map(key => task[key])],fields);
}

export async function hasSubscription(app: Product, name: string) {
  const result = await itemsPool.query(`SELECT 1 FROM agent_work_trigger WHERE NOT archived AND spec->>'kind'='event'
    AND spec->>'enabled'='true' AND spec->>'app'=$1 AND spec->>'name'=$2 LIMIT 1`, [app,name]);
  return !!result.rowCount;
}

async function publish(app: Product, message: Signal | null, origin: Origin, subscribed = false): Promise<void> {
  if (!message) return;
  try {
    if (!subscribed && !await hasSubscription(app,message.name)) return;
    const { publishAppEvent } = await import("../agent-runtime/event-queue.js");
    await publishAppEvent(app,message,origin);
  } catch (error) {
    // 원본 저장은 끝났다. 전송 오류를 저장 실패로 알려 동일한 업무가 새로 생기는 일을 막는다.
    logger.warn({ app, name: message.name, id: message.event_id, type: error instanceof Error ? error.name : "unknown" },
      "앱 사건 전달을 마치지 못했습니다.");
  }
}

export async function publishKnowledgeSaved(user: LivelyUser, name: string, revision: number | string): Promise<void> {
  await publish("company-brain",savedKnowledgeEvent(name,revision),{ user });
}
export async function publishSourceCollected(id: number, origin: Origin): Promise<void> {
  if (validNumber(id)) await publish("company-brain",event("source.collected",[id],{source_id:id}),origin);
}
export async function publishTaskChange(before: ProjectRow | null, task: ProjectRow, projectId: number, origin: Origin): Promise<void> {
  await publish("projects",eventForTask(before,task,projectId),origin);
}

export async function publishCollectedBatch(ids: ReadonlySet<number>): Promise<void> {
  if (!ids.size || !await hasSubscription("company-brain","source.collected").catch(() => false)) return;
  for (const id of ids) if (validNumber(id)) {
    await publish("company-brain", event("source.collected",[id],{source_id:id}), {scheduled:true}, true);
  }
}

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
    await publish("projects",message,{scheduled:true},true);
  }
  cursor.after = rows.length === 32 ? Number(rows[rows.length-1].id) : 0;
  return rows.length;
}
