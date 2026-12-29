import type { PoolClient } from "pg";
import { itemsPool } from "../db/client.js";
import { IDENTITY_GLOBAL_DEFAULT_EXPR, TENANT_DEFAULT_EXPR } from "../db/tenant-column.js";
import { HttpError } from "../http-error.js";
import { assignmentOf, taskParticipants } from "./task-assignees.js";
import { canSeeProjectRowVis, projectVisFor, type ProjectVis } from "./visibility.js";

export type CheckTaskAssignees = (db: PoolClient, previous: readonly string[]) => Promise<void>;

/** 담당자를 지정해도 열람 범위는 바뀌지 않는다. 새로 추가하는 사람과 에이전트는 같은 기준으로 확인한다.
 * 외부 서비스의 예전 이름은 편집할 때 보존하되, 새 이름을 구성원인 것처럼 넣지 않는다. */
export async function prepareTaskAssignees(rowId: number, input: Parameters<typeof assignmentOf>[0], updating = false): Promise<CheckTaskAssignees | undefined> {
  const assignment = assignmentOf(input);
  if (!assignment?.ids.length) return;
  const before = updating
    ? taskParticipants((await itemsPool.query(`SELECT assignee,
        ARRAY(SELECT member_id FROM task_assignee WHERE task_id=$1 ORDER BY sort, member_id) AS assignees
        FROM project WHERE id=$1`, [rowId])).rows[0] ?? { assignee: null })
    : [];
  // 가시 리스트 계산은 공유 풀을 쓰므로 거래 전에 준비한다. 작업을 잠근 뒤에 실제로 추가할 사람을 정한다.
  const visibility = new Map<string, ProjectVis>();
  for (const id of assignment.ids) if (!before.includes(id)) visibility.set(id, await projectVisFor(id));

  return async (db, previous) => {
    const adding = assignment.ids.filter(id => !previous.includes(id));
    if (!adding.length) return;
    if (adding.some(id => !visibility.has(id))) throw new HttpError(409, "다른 편집에서 담당이 바뀌었습니다. 지금 담당을 확인해 주세요.");
    const blocked = () => new HttpError(400, "담당할 구성원이 활동 중이고 이 프로젝트를 볼 수 있는지 확인해 주세요.");
    // 저장할 때까지 구성원과 에이전트를 잠근다. 웍스의 비활성 행을 전역 행으로 대체하지 않는다.
    const { rows } = await db.query<{ id: string; agent: boolean }>(
      `WITH locked AS (
         SELECT m.id, to_jsonb(m)->>'kind'='agent' AS agent, m.state, m.tenant_id FROM org_member m
          WHERE m.id=ANY($1::text[]) AND m.tenant_id IN (${TENANT_DEFAULT_EXPR}, ${IDENTITY_GLOBAL_DEFAULT_EXPR})
          ORDER BY m.id,m.tenant_id FOR SHARE
       ), chosen AS (
         SELECT DISTINCT ON (id) * FROM locked ORDER BY id,(tenant_id=${TENANT_DEFAULT_EXPR}) DESC
       ) SELECT id,agent FROM chosen WHERE state='active'`, [adding]);
    if (rows.length !== adding.length) throw blocked();
    const agents = rows.filter(r => r.agent).map(r => r.id);
    if (agents.length) {
      const active = await db.query<{id:string}>(
        `SELECT to_jsonb(a)->>'member_id' AS id FROM agent a
          WHERE a.tenant_id=${TENANT_DEFAULT_EXPR} AND to_jsonb(a)->>'member_id'=ANY($1::text[])
            AND a.stage NOT IN ('retired','paused') ORDER BY a.id FOR SHARE`, [agents]);
      if (new Set(active.rows.map(r => r.id)).size !== agents.length) throw blocked();
    }
    for (const { id } of rows) if (!await canSeeProjectRowVis(rowId, visibility.get(id)!, db)) throw blocked();
  };
}
