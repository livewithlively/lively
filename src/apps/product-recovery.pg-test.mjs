// 실제 부팅·FK 삭제와 복원, 원본 앱의 화면 계약, 이전 판의 감사 기록을 함께 검증한다.
import pg from "pg";
import { D, policyWorld } from "../v6/record/test-world.mjs";
const base=process.env.ITEMS_DATABASE_URL;

await policyWorld("os_recover",async({W1,W2,attempt,chk,inW,scopes,sql})=>{
  const q=(t,p)=>sql(W1,t,p);
  const {registry}=await import(`${D}/capabilities/index.js`);
  const {deleteProject,deleteTaskNode}=await import(`${D}/v6/project-store.js`);
  const {deleteSource}=await import(`${D}/v6/source-store.js`);
  const {deleteKnowledge,restoreKnowledge}=await import(`${D}/v6/knowledge-store.js`);
  const {deleteCategory}=await import(`${D}/v6/category-store.js`);
  const who={source:"web",actor:"u1"};
  const call=(name,input,ws=W1,viewer="u1")=>inW(ws,()=>registry.get(name).handler(input,{userId:viewer,memberId:viewer,scopes,tokenSource:"session"},{...who,viewer}));
  const snap=(entity,id,ws,viewer)=>call("content_snapshot",{entity,key:String(id)},ws,viewer);
  const restore=(entity,id)=>call("content_restore",{entity,key:String(id)});
  const getId=async (t,p)=> (await q(t+" RETURNING id",p))[0].id;
  const root=await getId("INSERT INTO project(name,created_by,invite_only) VALUES ('일정','u1',true)");
  const task=await getId("INSERT INTO project(name,parent_id,level,created_by,status) VALUES ('검토',$1,'task','u1','todo')",[root]);
  const sub=await getId("INSERT INTO project(name,parent_id,level,created_by,status) VALUES ('하위',$1,'subtask','u1','todo')",[task]);
  const list=await getId("INSERT INTO task_checklist(task_id,name) VALUES($1,'준비')",[task]);
  await q("INSERT INTO task_checklist_item(checklist_id,name,done) VALUES($1,'열람',true)",[list]);
  await q("INSERT INTO project_member(project_id,member_id) VALUES($1,'u1')",[root]);
  await q("INSERT INTO task_comment(task_id,body,author) VALUES($1,'비공개 댓글 원문','u1')",[sub]);
  await q("INSERT INTO session_project(session_id,project_id,binding_epoch) VALUES('legacy',$1,9100000000000001)",[root]);
  const impact=(type,key,viewer="u1")=>call("content_delete_impact",{entity_type:type,entity_key:String(key)},W1,viewer);
  const before=await attempt(()=>impact("project",root));
  chk("13 삭제 전 영향에서 연결된 두 과업과 확인 목록만 알리고 댓글 내용을 제외한다",
    before.out?.relations?.some(r=>r.kind==="project" && r.count===2) && !JSON.stringify(before).includes("비공개 댓글 원문"),before);
  chk("14 초대받지 않은 사람은 삭제 전에도 영향 범위를 볼 수 없다",(await attempt(()=>impact("project",root,"u2"))).status===404);
  await inW(W1,()=>deleteProject(root,who));
  const first=await snap("project",root);
  chk("01 프로젝트를 복구하기 전에 하위 과업 두 개와 확인 목록을 알리고 댓글 원문은 숨긴다",
    first.preview.recovery==="complete" && first.preview.relations.some(r=>r.kind==="project" && r.count===2)
    && first.preview.relations.some(r=>r.kind==="task_checklist_item") && !JSON.stringify(first).includes("비공개 댓글 원문"),first);
  chk("02 다른 웍스와 초대받지 않은 사람은 삭제 범위를 보지 못한다",
    (await attempt(()=>snap("project",root,W2))).status===404 && (await attempt(()=>snap("project",root,W1,"u2"))).status===404);
  const another=await getId("INSERT INTO project(name) VALUES ('다른 프로젝트')");
  await q("INSERT INTO task_checklist(id,task_id,name) VALUES($1,$2,'다른 항목')",[list,another]);
  const blocked=await attempt(()=>restore("project",root));
  chk("03 겹친 항목이 하나라도 있으면 부분 복구하지 않는다",blocked.threw && !(await q("SELECT 1 FROM project WHERE id=$1",[root])).length,blocked);
  await q("DELETE FROM task_checklist WHERE id=$1 AND task_id=$2",[list,another]);
  if (blocked.threw) await restore("project",root);
  const verify=()=>q(`SELECT t.id,cl.done,sp.binding_epoch::text AS epoch, c.body
    FROM project p JOIN project_member m ON m.project_id=p.id JOIN project t ON t.parent_id=p.id
      JOIN project s ON s.parent_id=t.id JOIN task_checklist l ON l.task_id=t.id JOIN task_checklist_item cl ON cl.checklist_id=l.id
      JOIN task_comment c ON c.task_id=s.id JOIN session_project sp ON sp.project_id=p.id
    WHERE p.id=$1 AND s.id=$2 AND sp.session_id='legacy' AND m.member_id='u1'`,[root,sub]);
  const rows=await verify();
  chk("04 프로젝트·과업·자식·팀원·세션·확인과 댓글이 원래 번호와 함께 복원된다",rows.length===1 && rows[0].done && rows[0].body==="비공개 댓글 원문" && rows[0].epoch==="9100000000000001",rows);
  if (!rows.length) return;
  await q("INSERT INTO execution_session(id,owner,desired_project_id,desired_revision,binding_epoch,task_id) SELECT n,'u1',$1,31,12,$2 FROM unnest(ARRAY['recover','reassigned','reused','released']) AS t(n)",[root,task]);
  await q("INSERT INTO execution_session_task(session_id,task_id,pos) SELECT id,$1,1 FROM execution_session WHERE desired_project_id=$2",[task,root]);
  await inW(W1,()=>deleteProject(root,who));
  await q("UPDATE execution_session SET desired_project_id=$1,desired_revision=34,binding_epoch=14 WHERE id='reassigned'",[another]);
  await q("UPDATE execution_session SET owner='u2' WHERE id='reused'");
  await q("UPDATE execution_session SET desired_revision=35,binding_epoch=15 WHERE id='released'");
  await restore("project",root);
  const session=(await q("SELECT *, (SELECT count(*)::int FROM execution_session_task WHERE session_id='recover') AS n FROM execution_session WHERE id='recover'"))[0];
  chk("17 연결이 그대로인 대화는 소속 변경을 새 판으로 기록해 다음 요청에서 다시 적용한다",session?.desired_project_id===root && Number(session.desired_revision)===33 && Number(session.binding_epoch)===14 && session.task_id===task && session.n===1
    && (await q("SELECT project_id FROM session_project WHERE session_id='recover' ORDER BY binding_epoch")).map(r=>r.project_id).join(",")===","+root,session);
  const changed=await q("SELECT id,desired_project_id,task_id FROM execution_session WHERE id IN ('reassigned','reused','released') ORDER BY id");
  chk("18 프로젝트·주인·연결 이력이 바뀐 대화에 옛 과업을 돌려놓지 않는다",changed[0]?.desired_project_id===another && changed.slice(1).every(s=>s.desired_project_id===null)
    && changed.every(s=>s.task_id===null) && !(await q("SELECT 1 FROM execution_session_task WHERE session_id IN ('reassigned','reused','released')")).length,changed);
  await inW(W1,()=>deleteTaskNode(task,who)); await restore("project",task);
  chk("05 따로 지운 과업은 원본 프로젝트를 바꾸지 않고 그 하위만 복구한다",(await verify()).length===1);
  const src=await getId(`INSERT INTO source(name,title,body_md,raw) VALUES ('case-6933','자료','자료 내용','{"detail":"보존할 원문"}')`);
  await q("INSERT INTO knowledge(name,title,body_md) VALUES('os-item','문서','본문')");
  await q("INSERT INTO knowledge_source(name,source_id) VALUES ('os-item',$1)",[src]);
  await inW(W1,()=>deleteSource(src,who));
  const source=await snap("source",src);
  chk("06 원문 복구 영향에 인용 수만 보인다",source.preview.relations.some(r=>r.kind==="knowledge_source" && r.count===1) && !JSON.stringify(source).includes("보존할 원문"),source);
  const applied=await restore("source",src);
  chk("07 원본 세부 자료와 인용을 보존하며 응답으로 원본 필드를 더 공개하지 않는다",
    (await q("SELECT s.raw->>'detail' AS raw FROM source s JOIN knowledge_source k ON k.source_id=s.id WHERE s.id=$1",[src]))[0]?.raw==="보존할 원문" && !JSON.stringify(applied).includes("보존할 원문"));
  chk("15 지식은 이름, 원문과 분류는 번호로 조회한다",(await attempt(()=>impact("knowledge","os-item"))).out?.relations?.some(r=>r.kind==="knowledge_source" && r.count===1));
  const deleted=await inW(W1,()=>deleteKnowledge("os-item",who));
  const {recoveryPreview}=await import(`${D}/apps/recovery.js`);
  const previewFor=before=>inW(W1,()=>recoveryPreview("knowledge","os-item",before));
  const changedDocument={...deleted,body_md:"바뀐 본문"};
  chk("19 삭제 당시 시각을 포함한 원본도 감사 기록과 같은 방식으로 비교한다",
    (await attempt(()=>previewFor(deleted))).out?.recovery==="complete");
  chk("20 본문이 바뀐 사본의 미리보기와 복구를 모두 거부하고 삭제 상태를 유지한다",
    (await attempt(()=>previewFor(changedDocument))).status===409 &&
    (await attempt(()=>inW(W1,()=>restoreKnowledge(changedDocument,who)))).status===409 &&
    !(await q("SELECT 1 FROM knowledge WHERE name='os-item'")).length);
  await restore("knowledge","os-item");
  chk("08 같은 인용을 지식 쪽에서 복원해도 중복되지 않는다",(await q("SELECT * FROM knowledge_source WHERE name='os-item'")).length===1);
  const cat=await getId("INSERT INTO category(key,name) VALUES ('os-6933','분류')");
  chk("16 분류 번호로 삭제 전 영향을 알 수 있다",(await attempt(()=>impact("category",cat))).out?.recovery==="complete");
  await inW(W1,()=>deleteCategory(cat,who));
  const counts=await call("trash_counts",{});
  chk("09 분류도 브레인 안에서 개수와 복구 범위를 안다",counts.category>=1 && (await snap("category","os-6933")).preview.recovery==="complete",counts);
  await restore("category","os-6933");
  const oldKey="before-integration";
  await q(`INSERT INTO org_content_audit(entity,entity_key,op,before) VALUES('knowledge',$1,'delete',jsonb_build_object('name',$1::text,'body_md','이전 본문'))`,[oldKey]);
  chk("10 옛 기록은 본문만 되살릴 수 있음을 알린다",(await snap("knowledge",oldKey)).preview.recovery==="row");
  await restore("knowledge",oldKey);
  chk("11 옛 기록의 복원 방식이 그대로 작동한다",(await q("SELECT body_md FROM knowledge WHERE name=$1",[oldKey]))[0]?.body_md==="이전 본문");
  await inW(W1,()=>deleteSource(src,who));
  await call("content_purge",{entity:"source",key:String(src)});
  const purged=await q("SELECT before IS NULL AND after IS NULL AND b.audit_id IS NULL AS gone FROM org_content_audit a LEFT JOIN brain_recovery b ON b.audit_id=a.id WHERE entity='source' AND entity_key=$1 AND op='delete'",[String(src)]);
  chk("12 사람의 완전 삭제는 복구용 사본도 모두 지운다",purged.length===2 && purged.every(r=>r.gone),purged);
  //  새 판이 요청을 받기 시작했지만 복구 사본의 표를 아직 만들지 않은 동안이다. 표는 주인만 옮길 수 있다.
  const at=new URL(base); at.pathname="/"+(await q("SELECT current_database() AS db"))[0].db;
  const owner=new pg.Client({connectionString:at.toString()}); await owner.connect();
  for(const [table,act,left] of [["brain_recovery",()=>deleteKnowledge("os-item",who),"SELECT 1 FROM knowledge WHERE name='os-item'"],["project_recovery",()=>deleteProject(root,who),`SELECT 1 FROM project WHERE id=${root}`]]) {
    await owner.query(`ALTER TABLE ${table} RENAME TO ${table}_later`);
    const early=await attempt(()=>inW(W1,act)); await owner.query(`ALTER TABLE ${table}_later RENAME TO ${table}`);
    chk("21 복구 사본을 남길 수 없으면 까닭을 알리고 지우지 않는다 · "+table,early.status===503 && /잠시 뒤/.test(early.msg) && (await q(left)).length===1,early);
  }
  await owner.end();
});
