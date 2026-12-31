import { dataStores } from "../db/data-stores.js";
import type { PoolClient } from "pg";
import type { RunRow } from "../agent-runtime/store.js";
import type { LivelyUser } from "../context.js";
import { itemsPool, withTx, type Db } from "../db/client.js";
import { HttpError } from "../http-error.js";
import { auditOrgContent } from "../v6/content-audit.js";
import { canSeeProjectRow, canSeeProjectRowVis, projectVisFor } from "../v6/visibility.js";
import { checkProof, checklistRule, taskContent, type Check, type TaskBasis, type TaskProof } from "./task-proof.js";
import { inId, outId } from "../agent-runtime/plan.js";

type Rule = ReturnType<typeof checklistRule>;
type Assignment = { id:number; name:string; description:string | null; updated_at:Date; owner:string | null; creator:string | null; rule:Rule | null; active:boolean; assigned:boolean };

async function assignment(db:Db, id:number, member:string, lock=false):Promise<Assignment | undefined> {
  const r = await db.query<Assignment>(`SELECT t.id,t.name,t.description,t.updated_at,p.created_by AS owner,t.created_by AS creator,
    to_jsonb(t)->'task_completion' AS rule, (t.status <> 'done' AND COALESCE(t.status_category,'') NOT IN ('canceled','done')) AS active,
    (t.assignee=$2 OR EXISTS (SELECT 1 FROM task_assignee a WHERE a.task_id=t.id AND a.member_id=$2)) IS TRUE AS assigned
    FROM project t JOIN project parent ON t.parent_id=parent.id AND t.tenant_id=parent.tenant_id
    JOIN project p ON p.id=CASE WHEN t.level='subtask' THEN parent.parent_id ELSE parent.id END AND p.tenant_id=t.tenant_id
    WHERE t.id=$1 AND t.level IN ('task','subtask') AND p.level='project'
      AND t.trashed_at IS NULL AND parent.trashed_at IS NULL AND p.trashed_at IS NULL
      AND t.archived_at IS NULL AND parent.archived_at IS NULL AND p.archived_at IS NULL
    ${lock ? "FOR UPDATE OF t" : ""}`, [id,member]);
  return r.rows[0];
}

const basisOf = (row:Assignment):TaskBasis => ({ content:taskContent(row), rule:row.rule?.definition ?? null });
/** 실행하는 동안 맡긴 내용이나 완료 기준이 달라졌나. 시작할 때의 내용이 없는 이전 실행은 마지막 수정 시각으로 본다. */
function sameTask(row:Assignment, run:RunRow):boolean {
  const from = run.work?.taskBasis, now = basisOf(row);
  return from ? from.content === now.content && from.rule === now.rule : row.updated_at <= (run.started_at ?? run.created_at);
}

/** 처음 시작하는 실행에 과업의 지금 내용을 적어 둔다. */
export async function rememberTask(run:RunRow):Promise<void> {
  if (!run.work || run.work.taskBasis || (!run.work.taskId && !run.requester.signalId)) return;
  const { sourceTaskForRun } = await import("../agent-runtime/event-queue.js");
  const taskId = await sourceTaskForRun(outId("r",run.id));
  const row = taskId ? await assignment(itemsPool,taskId,"") : undefined;
  if (row) await (await import("../agent-runtime/store.js")).storeTaskBasis(run.id,basisOf(row));
}

/** 실행이 자기 과업의 본문에 결과를 적은 것은 맡긴 내용이 달라진 것이 아니다. 다른 사람이 먼저 고친 과업이면 적용하지 않는다. */
export async function keepTaskBasis(db:Db, before:{ id:number|string; name:string; description:string|null }, after:typeof before, origin?:{ runId?:string; user?:LivelyUser }):Promise<void> {
  const from = taskContent(before), to = taskContent(after);
  if (from === to || !origin) return;
  const { appRunOrigin } = await import("./app-run-origin.js");
  const run = inId("r",origin.runId ?? (origin.user && await appRunOrigin(origin.user)) ?? "");
  if (run != null) await (await import("../agent-runtime/store.js")).moveTaskBasis(run,from,to,db);
}

async function checklist(db:Db, taskId:number, lock=false):Promise<Check[]> {
  if (lock) await db.query("SELECT id FROM task_checklist WHERE task_id=$1 ORDER BY id FOR UPDATE", [taskId]);
  const r = await db.query<Check>(`SELECT i.id,i.name,i.done FROM task_checklist l JOIN task_checklist_item i ON i.checklist_id=l.id
    WHERE l.task_id=$1 ORDER BY i.id ${lock ? "FOR UPDATE OF i" : ""}`,[taskId]);
  return r.rows;
}

export async function taskForReview(taskId:number, user:LivelyUser, viewer:string|null) {
  if (!user.userId || !await canSeeProjectRow(taskId,viewer)) throw new HttpError(404,"과업을 찾을 수 없습니다.");
  const row = await assignment(itemsPool,taskId,user.userId);
  if (!row) throw new HttpError(404,"과업을 찾을 수 없습니다.");
  return row;
}

export async function setTaskCompletionRule(taskId:number, mode:"review"|"checklist", user:LivelyUser, admin:boolean) {
  const visible = await projectVisFor(user.userId);
  return withTx(async db => {
    const row = await assignment(db,taskId,user.userId,true);
    if (!row || !await canSeeProjectRowVis(taskId,visible,db)) throw new HttpError(404,"과업을 찾을 수 없습니다.");
    if (!admin && row.owner !== user.userId && row.creator !== user.userId) throw new HttpError(403,"과업 또는 프로젝트를 만든 사람만 완료 기준을 바꿀 수 있습니다.");
    const items = mode === "checklist" ? await checklist(db,taskId,true) : [];
    if (mode === "checklist" && !items.length) throw new HttpError(400,"완료 여부를 확인할 항목을 먼저 추가해 주세요.");
    const rule = mode === "checklist" ? checklistRule(items) : null;
    await dataStores.projects(db).query("UPDATE project SET task_completion=$2::jsonb, updated_at=clock_timestamp() WHERE id=$1", [taskId,rule]);
    await auditOrgContent("project",String(taskId),"completion_rule",
      {completion:row.rule?.kind ?? "review"},{completion:mode},{actor:user.userId,source:"web"},undefined,db);
    return { completion:mode };
  });
}

// 검토와 과업 공개 범위는 실행 답변의 공개 범위보다 넓을 수 있다. 답변·요청·계정은 원래 실행에서만 연다.
export async function taskResults(taskId:number, page:number) {
  const take = 30;
  const {rows} = await itemsPool.query(`SELECT id,COALESCE(agent->>'name',work->>'agentKey') AS agent,state,ended_at,
    work->'taskProof' AS evidence FROM org_agent_run
    WHERE work ? 'taskProof' AND work->'taskProof'->>'id'=$1 AND ended_at IS NOT NULL ORDER BY ended_at DESC,id DESC LIMIT $2 OFFSET $3`,
    [String(taskId),take+1,(page-1)*take]);
  return {page, more:rows.length>take,results:rows.slice(0,take).map(r => ({
    run_id:outId("r",Number(r.id)), agent:r.agent, state:r.state, ended_at:r.ended_at,
    proof:r.evidence.proof, checks:r.evidence.checks, total:r.evidence.total,
  }))};
}

async function authorize(run: RunRow, taskId:number, member:string, runId:string) {
  const { agentMemberUser, memberOfAgentKey } = await import("../v6/record/agent-member.js");
  const { capAllowed } = await import("../capabilities/cap-permission.js");
  const { registry } = await import("../capabilities/index.js");
  const { requireRunTool } = await import("../v6/record/run-gate.js");
  const { currentWorkspaceId } = await import("../agent-runtime/ports.js");
  const { gatedOffToolNames } = await import("../mcp/mcp-surface.js");
  const { listBuiltinOverrides } = await import("../org/store/tools.js");
  const tool = "task_set_status_v6", cap = registry.get(tool);
  if (!cap || !run.work || await memberOfAgentKey(run.work.agentKey) !== member) return false;
  const user = await agentMemberUser(member);
  if (!user || !capAllowed(user,cap) || (await gatedOffToolNames()).has(tool) || (await listBuiltinOverrides()).get(tool) === false) return false;
  // 이번 실행의 잠긴 설정, 담당의 현재 권한, 읽기 전용과 개인 자료 사용을 도구 호출과 똑같이 확인한다.
  const checked = await requireRunTool({ ...user, run:{ ws:currentWorkspaceId(),run:runId } },tool,
    { writes:true,args:{ id:taskId,status:"done" } });
  return checked.userId === member;
}

/** 권한이 없다는 답만 «제한»이다. 잠깐의 연결 오류로 확인하지 못했으면 실행 권한을 닫기 전에 다시 묻고, 그래도 안 되면 결과 연결을 정비로 미룬다.
 *  그때는 실행 권한이 닫혀 있어 물을 수 없다(null). */
async function mayComplete(...on: Parameters<typeof authorize>): Promise<boolean | null> {
  for (let left = 2; ; left--) {
    try { return await authorize(...on); } catch (e) {
      if (e instanceof HttpError && e.status < 500) return e.body?.code === "run_closed" ? null : false;
      if (!left) throw e;
      await new Promise(next => setTimeout(next, 200));
    }
  }
}

// 실행 원장이 확정된 뒤 원래의 실행 권한을 닫기 전에만 처리한다. 재시작한 정비도 같은 실행을 본다.
export async function linkTaskResult(run:RunRow):Promise<void> {
  if (!run.ended_at || !run.work || run.relay?.returnTo || (!run.work.taskId && !run.requester.signalId)) return;
  const { sourceTaskForRun, askedByPerson } = await import("../agent-runtime/event-queue.js");
  const runId = outId("r",run.id), taskId = await sourceTaskForRun(runId);
  if (!taskId) return;
  const asked = await askedByPerson(run.requester.signalId);
  const member = run.identity?.kind === "agent" ? run.identity.memberId : "";
  const { sameAudience } = await import("../agent-runtime/contract.js");
  const visible = !!member && !!run.visible_to && sameAudience(run.audience,run.visible_to) && await canSeeProjectRow(taskId,member);
  const previous = await assignment(itemsPool,taskId,member);
  if (!previous) return;
  const canComplete = visible && !asked && previous.assigned && previous.rule?.kind === "checklist"
    ? await mayComplete(run,taskId,member,runId) : true;
  const judge = (row:Assignment, items:Check[]) => checkProof({
    state:run.state,visible,assigned:row.assigned,asked,canComplete,open:row.active,rule:row.rule,items,unchanged:sameTask(row,run),
    hasResult:!!run.result_text?.trim() && run.result_text.trim() !== "답을 남기지 않고 끝났어요. 다시 맡겨 주세요.",
  });
  const { storeTaskProof } = await import("../agent-runtime/store.js");
  let evidence:TaskProof = judge(previous, await checklist(itemsPool,taskId));
  if (evidence.proof === "completed") {
    const { updateTaskStatus } = await import("../v6/project-store.js");
    const scope = await projectVisFor(member);
    const refused = new Error("과업 완료 기준이 달라졌습니다.");
    const verify = async (db:PoolClient) => {
      const row = await assignment(db,taskId,member,true);
      if (!row || !await canSeeProjectRowVis(taskId,scope,db)) throw refused;
      evidence = judge(row,await checklist(db,taskId,true));
      // 증빙·과업 상태·감사 기록은 같은 거래다. 다른 정비가 먼저 기록했다면 다시 완료하지 않는다.
      if (evidence.proof !== "completed" || !await storeTaskProof(run.id,taskId,evidence,db)) throw refused;
    };
    try {
      await updateTaskStatus(taskId,"done",{actor:member,source:"mcp",origin:{runId},
        reason:`실행 ${runId}에서 완료 기준 ${evidence.total}개를 모두 확인했습니다.`},verify);
      return;
    } catch (err) {
      if (err !== refused) throw err;
      if (evidence.proof === "completed") evidence = { ...evidence, proof:"restricted" };
    }
  }
  await storeTaskProof(run.id,taskId,evidence);
}

/** 연계 업무의 자동 완료는 결과와 체크리스트가 확인되는 한 경로에서만 한다.
 * 사람이 직접 처리하는 검토와 일반 대화, 다른 과업에 대한 정상 편집은 종전 권한을 따른다. */
export async function guardLinkedTaskCompletion(user: LivelyUser, id:number) {
  const { appRunOrigin }=await import("./app-run-origin.js");
  const run=await appRunOrigin(user);
  if (!run) return;
  const { sourceTaskForRun } = await import("../agent-runtime/event-queue.js");
  if ((await sourceTaskForRun(run)) === id) {
    throw new HttpError(409,"이 과업은 실행 결과와 완료 기준을 함께 확인합니다. 확인 항목을 갱신하고 처리 결과를 남겨 주세요.");
  }
}
