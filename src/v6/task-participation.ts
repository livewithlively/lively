import { itemsPool } from "../db/client.js";
import { IDENTITY_GLOBAL_DEFAULT_EXPR, TENANT_DEFAULT_EXPR } from "../db/tenant-column.js";
import { HttpError } from "../http-error.js";
import { assignmentOf, taskParticipants } from "./task-assignees.js";
import { canSeeProjectRow } from "./visibility.js";

/** 담당자를 지정해도 열람 범위는 바뀌지 않는다. 새로 추가하는 사람과 에이전트는 같은 기준으로 확인한다.
 * 외부 서비스의 예전 이름은 편집할 때 보존하되, 새 이름을 구성원인 것처럼 넣지 않는다. */
export async function checkTaskAssignees(rowId: number, input: Parameters<typeof assignmentOf>[0], updating = false) {
  const assignment = assignmentOf(input);
  if (!assignment?.ids.length) return;
  const before = updating
    ? taskParticipants((await itemsPool.query(`SELECT assignee,
        ARRAY(SELECT member_id FROM task_assignee WHERE task_id=$1 ORDER BY sort, member_id) AS assignees
        FROM project WHERE id=$1`, [rowId])).rows[0] ?? { assignee: null })
    : [];
  const adding = assignment.ids.filter(id => !before.includes(id));
  if (!adding.length) return;
  // getMember와 같은 순서로 고른 뒤 활동 상태를 확인한다. 현재 웍스의 비활성 신원을 전역 행으로 대체하지 않는다.
  const { rows } = await itemsPool.query<{ id: string; agent: boolean }>(
    `SELECT id, agent FROM (
        SELECT DISTINCT ON (m.id) m.id, to_jsonb(m)->>'kind'='agent' AS agent, m.state FROM org_member m
         WHERE m.id=ANY($1::text[]) AND m.tenant_id IN (${TENANT_DEFAULT_EXPR}, ${IDENTITY_GLOBAL_DEFAULT_EXPR})
         ORDER BY m.id, (m.tenant_id=${TENANT_DEFAULT_EXPR}) DESC
      ) chosen WHERE state='active'`, [adding]);
  const blocked = () => new HttpError(400, "담당할 구성원이 활동 중이고 이 프로젝트를 볼 수 있는지 확인해 주세요.");
  if (rows.length !== adding.length) throw blocked();
  const agents = rows.filter(r => r.agent).map(r => r.id);
  if (agents.length) {
    const active = await itemsPool.query(
      `SELECT DISTINCT to_jsonb(a)->>'member_id' AS id FROM agent a
         WHERE a.tenant_id=${TENANT_DEFAULT_EXPR} AND to_jsonb(a)->>'member_id'=ANY($1::text[])
           AND a.stage NOT IN ('retired','paused')`, [agents]);
    if (active.rows.length !== agents.length) throw blocked();
  }
  for (const { id } of rows) if (!await canSeeProjectRow(rowId, id)) throw blocked();
}
