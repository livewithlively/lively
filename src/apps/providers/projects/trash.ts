import { dataStores } from "../../../db/data-stores.js";
import type { RecoveryPlan } from "../../recovery.js";

// 순서를 바꾸면 아래쪽 행이 먼저 원본을 참조할 수 있다. 새 FK는 실제 부팅한 DB의 대조 시험에서 확인한다.
export const projectTrash = {
  archive: "project_recovery", root: "project", key: "id", label: "하위 과업",
  links: [
    ["project_member","팀원","project_id"],
    ["project_category","분류 연결","project_id"],
    ["project_knowledge","지식 연결","project_id"],
    ["project_repo","저장소 연결","project_id"],
    ["project_edge","프로젝트 관계","from_project_id","to_project_id"],
    ["project_chat","프로젝트 대화","project_id"],
    ["project_folder_binding","작업 폴더","project_id"],
    ["plan_item_project","계획","project_id"],
    ["decision_project","결정","project_id"],
    ["session_project","세션 연결 이력","project_id"],
    ["execution_session_task","세션과 과업 연결","task_id"],
    ["task_assignee","담당 배정","task_id"],
    ["task_attachment","첨부 파일","task_id"],
    ["task_checklist","확인 목록","task_id"],
    ["task_comment","댓글","task_id"],
    ["task_field","사용자 지정 필드","project_id"],
    ["task_link","과업 관계","from_task","to_task"],
    ["task_tag_link","태그","task_id"],
    ["task_time_entry","시간 기록","task_id"],
  ],
  nested: [
    ["task_checklist_item","확인 항목","checklist_id","task_checklist"],
    ["task_comment_reaction","댓글 반응","comment_id","task_comment"],
    ["task_field_value","입력한 값","field_id","task_field","task_id"],
  ],
  references: [
    ["activity","활동","project_id"], ["change_request","변경 요청","task_id"],
    ["execution_session","세션의 프로젝트","desired_project_id"],
    ["execution_session","세션의 과업","task_id"], ["open_question","확인 요청","task_id"],
  ],
  restore: async (before,ctx)=>(await import("../../../v6/project-store.js")).restoreProject(before,ctx),
} as const satisfies RecoveryPlan;

// 삭제가 분리해 둔 대화만 다시 연결한다. 그 뒤 선택한 프로젝트나 과업은 건드리지 않는다.
// 다른 세션이 같은 id를 다시 쓰거나 연결을 여러 차례 바꾼 경우도 따로 확인한다.
export const sessionBindings = `'bindings',jsonb_build_object('entries',(
  SELECT jsonb_agg(to_jsonb(b)) FROM (
    SELECT s.id,s.owner,s.created_at,s.desired_project_id,s.binding_epoch,s.desired_revision,s.task_id,
      COALESCE(s.desired_project_id=ANY($1::int[]),false) AS detached,
      COALESCE(s.task_id=ANY($1::int[]),false) AS cleared,
      (SELECT jsonb_agg(jsonb_build_array(e.task_id,e.pos,extract(epoch from e.added_at)) ORDER BY e.task_id)
       FROM execution_session_task e WHERE e.session_id=s.id AND e.task_id<>ALL($1::int[])) AS remaining
    FROM execution_session s
    WHERE s.desired_project_id=ANY($1::int[]) OR s.task_id=ANY($1::int[]) OR EXISTS(
      SELECT 1 FROM execution_session_task t WHERE t.session_id=s.id AND t.task_id=ANY($1::int[]))
    ORDER BY s.id FOR UPDATE OF s) b))`;

export async function restoreBindings(db:import("pg").PoolClient, auditId:string) {
  const {rows}=await dataStores.agents(db).query<{id:string;detached:boolean}>(`WITH archive AS (
      SELECT data FROM project_recovery WHERE audit_id=$1
    ), original AS (
      SELECT x.* FROM archive a,
      jsonb_to_recordset(NULLIF(a.data#>'{bindings,entries}', 'null'::jsonb))
        x(id text,owner text,created_at timestamptz,desired_project_id int,binding_epoch bigint,desired_revision bigint,
          task_id int,detached boolean,cleared boolean,remaining jsonb)
    )
      UPDATE execution_session s SET
        desired_project_id=x.desired_project_id,
        desired_revision=s.desired_revision+x.detached::int,
        binding_epoch=s.binding_epoch+x.detached::int,
        task_id=x.task_id, updated_at=now(), last_seen=now()
      FROM original x
      WHERE s.id=x.id AND s.owner=x.owner AND s.created_at=x.created_at
        AND s.binding_epoch=x.binding_epoch+x.detached::int
        AND s.desired_revision=x.desired_revision+x.detached::int
        AND s.desired_project_id IS NOT DISTINCT FROM CASE WHEN NOT x.detached THEN x.desired_project_id END
        AND s.task_id IS NOT DISTINCT FROM CASE WHEN NOT x.cleared THEN x.task_id END
        AND x.remaining IS NOT DISTINCT FROM (
          SELECT jsonb_agg(jsonb_build_array(e.task_id,e.pos,extract(epoch from e.added_at)) ORDER BY e.task_id)
          FROM execution_session_task e WHERE e.session_id=s.id)
      RETURNING s.id,x.detached`,[auditId]);
  // 방금 바뀐 세션을 잠근 트랜잭션에서 프로젝트 담당 연결만 되살린다.
  if(!rows.length) return;
  const detached=rows.filter(r=>r.detached).map(r=>r.id);
  if(detached.length) await dataStores.projects(db).query(`INSERT INTO session_project(session_id,project_id,binding_epoch)
      SELECT id,desired_project_id,binding_epoch FROM execution_session WHERE id=ANY($1::text[])`,[detached]);
  await dataStores.projects(db).query(`INSERT INTO execution_session_task(session_id,task_id,pos,added_at)
    SELECT t.session_id,t.task_id,t.pos,t.added_at FROM project_recovery a,
      jsonb_populate_recordset(NULL::execution_session_task,NULLIF(a.data->'execution_session_task','null'::jsonb)) t
      WHERE a.audit_id=$1 AND t.session_id=ANY($2::text[])`,[auditId,rows.map(r=>r.id)]);
}
