// 세션이 만든 과업과 그다음 과업도 프로젝트 구독에 한 번만 전달한다.
import { readFileSync } from "node:fs";
import { D, policyWorld } from "../v6/record/test-world.mjs";

await policyWorld("product_session",async ({W1,chk,sql,record,define,inW,scopes,own})=>{
  const here=fn=>inW(W1,fn), q=(t,p)=>sql(W1,t,p);
  const {parseAppManifest}=await import(D+"/apps/manifest.js");
  const {setExecutionSessionProject}=await import(D+"/v6/execution-session-store.js");
  const {ensureSessionTask,renameSessionTaskForLabel,setSessionTaskStatus}=await import(D+"/v6/session-task.js");
  const {projectQueueUpdate,projectQueueBind}=await import(D+"/capabilities/project-sessions.js");
  const manifest=parseAppManifest(JSON.parse(readFileSync(new URL("../../apps/builtin/projects/lively-app.json",import.meta.url),"utf8")));
  await q(`INSERT INTO org_app(id,version,title,manifest,status,content_hash,source,enabled)
    VALUES ('projects',$1,$2,$3,'active','test','{"kind":"builtin"}',true)`,[manifest.version,manifest.title,JSON.stringify(manifest)]);
  const key="worker";
  await define(W1,{key,name:"담당",sponsor_member:"sp",charter_md:"검토한다.",
    routines:[{key:"review",title:"변경 점검",task_md:"변경 내용을 확인한다.",enabled:true,cron:""}],
    requesters:[{kind:"all"},{kind:"app",id:"projects"}]});
  const user={userId:"u1", scopes, projects:["*"]};
  const [{id:projectId}]=await q("INSERT INTO project(name,created_by,invite_only) VALUES('세션의 후속 검토','u1',false) RETURNING id");
  for(const name of ["created","updated","completed"]) {
    const sub=await here(()=>record.call("agent_trigger_set",{surface:"web",member:"sp",asker:"sp"},
      {agent:key,trigger:"watch_"+name,revision:0,apply:true,reason:"과업의 변경을 확인합니다.",
        patch:{app:"projects",kind:"event",name:"task."+name,duty:"review",delay_seconds:600}}));
    chk("과업 구독 "+name, sub.status==="applied");
  }
  const owner=user.userId;
  const open=async n=>{
    const sessionId="box-product-event-"+n;
    await here(()=>setExecutionSessionProject({id:sessionId,owner,harness:"claude",projectId}));
    return {sessionId,owner,user};
  };
  const writes=()=>q(`SELECT signal->>'name' AS name, (signal->'fields'->>'task_id')::int AS task, sender, origin
    FROM agent_event_queue WHERE app_id='projects' ORDER BY created_at,id`);
  const count=async (id,kind)=>(await writes()).filter(r=>r.task===id && r.name==="task."+kind).length;
  const session=await open(1);
  const create=()=>here(()=>ensureSessionTask({...session,name:"검토 중"}));
  const [a,b]=await Promise.all([create(),create()]);
  chk("동시 시작은 같은 과업을 한 번만 만든다",!!a && a.id===b?.id && a.created!==b?.created);
  const initial=await writes();
  chk("연결에 이긴 과업만 발행한다",initial.length===2 && initial.every(r=>r.task===a?.id && r.sender===owner && r.origin?.actor==='member') &&
    await count(a?.id,"created")===1 && await count(a?.id,"updated")===1);
  chk("수신된 변경의 발행 대기 기록은 남지 않는다",!(await q("SELECT event_id FROM agent_event_outbox")).length);
  chk("경합에서 진 과업은 휴지통이나 보드에 남지 않는다",
    (await q("SELECT id FROM project WHERE parent_id=$1 AND level='task'",[projectId])).length===1);
  await create();
  chk("다시 열어도 재발행하지 않는다",(await writes()).length===initial.length);
  await here(()=>renameSessionTaskForLabel({...session,name:"검토 공지 작성"}));
  chk("세션을 따라 과업 이름이 바뀔 때 한 건만 발행한다",await count(a?.id,"updated")===2);
  const makeTask=async name=>(await q(`INSERT INTO project(level,parent_id,name,created_by,status,status_category)
     VALUES ('task',$1,$2,'u1','todo','unstarted') RETURNING id`,[projectId,name]))[0].id;
  const next=await makeTask("보드에서 붙이기"),last=await makeTask("마지막 확인");
  const {sessionId}=await open(2);
  await here(()=>projectQueueBind(user,projectId,sessionId,next));
  await here(()=>projectQueueUpdate(user,projectId,sessionId,[next,last]));
  chk("보드에서 지정하면 진행 변경을 알리고 중복 지정은 알리지 않는다",await count(next,"updated")===1);
  await here(()=>setSessionTaskStatus({sessionId,owner,user,status:"done"}));
  chk("완료와 다음 차례의 진행이 각각 한 번 발행된다",await count(next,"completed")===1 && await count(last,"updated")===1);
  const {bindSessionTask}=await import(D+"/v6/session-task.js");
  // 완료 기준을 검사한 뒤 이미 다른 과업이 시작된 경우, 새 과업을 대신 완료하면 안 된다.
  const stale=await here(()=>setSessionTaskStatus({sessionId,owner,user,status:"done",expectedTaskId:next}))
    .then(()=>0,e=>e.status);
  chk("검사 뒤 담당이 바뀌면 새 과업의 완료를 거절한다",stale===409 &&
    (await q("SELECT status FROM project WHERE id=$1",[last]))[0]?.status==="in_progress" && !await count(last,"completed"));
  const unset=await makeTask("이미 교체된 순서");
  await here(()=>projectQueueUpdate(user,projectId,sessionId,[last,unset]));
  await q("UPDATE project SET status='done',status_category='done',completed_at=now() WHERE id=$1",[last]);
  const moved=await here(()=>bindSessionTask({sessionId,owner,user,keepOrder:true,expectedTaskId:next}));
  chk("이미 담당을 바꾼 뒤에는 자동 넘기기가 끼어들지 않는다",!moved &&
    (await q("SELECT task_id FROM execution_session WHERE id=$1",[sessionId]))[0]?.task_id===last && !await count(unset,"updated"));
  const blocked = await makeTask("연결 저장 실패");
  await own.query(`ALTER TABLE project ADD CONSTRAINT test_bind_failure CHECK (name<>'연결 저장 실패' OR status<>'in_progress') NOT VALID`);
  const order=async()=> (await q("SELECT task_id FROM execution_session_task WHERE session_id=$1 ORDER BY pos",[sessionId])).map(r=>r.task_id).join();
  try {
    const before=await order();
    for (const [label,assign] of [
      ["단건",()=>projectQueueBind(user,projectId,sessionId,blocked)],
      ["목록",()=>projectQueueUpdate(user,projectId,sessionId,[blocked,last])],
    ]) {
      const rejected=await here(assign).then(()=>false,e=>e.code==="23514");
      chk("진행 상태를 저장하지 못하면 담당과 순서도 보존한다 "+label,rejected && await order()===before &&
        (await q("SELECT task_id FROM execution_session WHERE id=$1",[sessionId]))[0]?.task_id===last &&
        (await q("SELECT status FROM project WHERE id=$1",[blocked]))[0]?.status==="todo" && !(await count(blocked,"updated")));
    }
  } finally {
    await own.query("ALTER TABLE project DROP CONSTRAINT test_bind_failure");
  }
  await q("UPDATE project SET name_source='session' WHERE id=$1",[next]);
  const sorted = await here(()=>projectQueueUpdate(user,projectId,sessionId,[next]));
  chk("끝난 과업만 있는 목록을 정렬해도 다시 열지 않는다",sorted.tasks[0]?.status==="done" && await count(next,"completed")===1);
  const eventsBeforeRename=(await writes()).length;
  const renameDone=await here(()=>renameSessionTaskForLabel({sessionId,owner,user,name:"다른 대화의 제목"}));
  const preserved=(await q("SELECT name,status,name_source FROM project WHERE id=$1",[next]))[0];
  chk("이름을 보고 담은 완료 과업은 다른 대화의 제목으로 바꾸지 않는다",
    !renameDone && preserved.name==="보드에서 붙이기" && preserved.name_source==="human" &&
    preserved.status==="done" && (await writes()).length===eventsBeforeRename);
  const other=await open(8);
  const beforeMove=(await writes()).length;
  const cross=await here(()=>ensureSessionTask({...other,name:"과거 요청",projectId:projectId+999})).catch(e=>e.status);
  chk("검사한 소속과 달라지면 이동한 프로젝트에 과업을 만들지 않는다",
    cross===409 && (await writes()).length===beforeMove && !(await q("SELECT 1 FROM project WHERE name='과거 요청'")).length);
  const step=await open(9);
  const first=await makeTask("시작 과업"),second=await makeTask("먼저 완료되는 과업"),third=await makeTask("다음 순서");
  await here(()=>projectQueueUpdate(user,projectId,step.sessionId,[first,second,third]));
  await own.query(`CREATE FUNCTION test_race_finish() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.signal->>'name'='task.completed' AND (NEW.signal->'fields'->>'task_id')::int=${Number(first)} THEN
        UPDATE project SET status='done',status_category='done',completed_at=now() WHERE id=${Number(second)};
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER test_race_finish AFTER INSERT ON agent_event_queue FOR EACH ROW EXECUTE FUNCTION test_race_finish()`);
  try {
    const progress=await here(()=>setSessionTaskStatus({...step,status:"done",expectedTaskId:first}));
    chk("다음 일을 다른 세션이 끝냈으면 남은 첫 과업을 이어 간다",progress?.next?.id===third &&
      (await q("SELECT status FROM project WHERE id=$1",[second]))[0]?.status==="done" && await count(third,"updated")===1);
  } finally {
    await own.query("DROP TRIGGER test_race_finish ON agent_event_queue; DROP FUNCTION test_race_finish()");
  }
  // 구독자가 생성 직후 곧장 처리한 상황이다. 그 뒤 세션의 초기화가 결과를 덮어쓰면 안 된다.
  const fast=await open(5);
  await own.query(`CREATE FUNCTION test_immediate_task_completion() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.signal->>'name'='task.created' THEN
        UPDATE project SET status='done',status_category='done',completed_at=now()
          WHERE id=(NEW.signal->'fields'->>'task_id')::int AND name='빠른 완료';
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER test_immediate_task AFTER INSERT ON agent_event_queue
      FOR EACH ROW EXECUTE FUNCTION test_immediate_task_completion()`);
  try {
    const made=await here(()=>ensureSessionTask({...fast,name:"빠른 완료"}));
    const stored=await q("SELECT status,assignee FROM project WHERE id=$1",[made?.id]);
    chk("생성 사건을 듣자마자 완료해도 초기화가 완료를 취소하지 않는다",
      stored[0]?.status==="done" && stored[0]?.assignee===owner,stored[0]?.status);
  } finally {
    await own.query("DROP TRIGGER test_immediate_task ON agent_event_queue; DROP FUNCTION test_immediate_task_completion()");
  }
  const retry=await open(6);
  const beforeFail=(await writes()).length;
  await own.query(`ALTER TABLE project ADD CONSTRAINT test_start_interrupted
    CHECK (name<>'초기화 실패' OR status<>'in_progress') NOT VALID`);
  try {
    const failed=await here(()=>ensureSessionTask({...retry,name:"초기화 실패"}));
    const state=await q("SELECT task_id FROM execution_session WHERE id=$1",[retry.sessionId]);
    chk("진행 상태 저장이 실패하면 과업과 연결과 사건이 모두 취소된다",!failed && state[0]?.task_id===null &&
      !(await q("SELECT 1 FROM project WHERE parent_id=$1 AND name='초기화 실패'",[projectId])).length &&
      (await writes()).length===beforeFail);
  } finally { await own.query("ALTER TABLE project DROP CONSTRAINT test_start_interrupted"); }
  const recovered=await here(()=>ensureSessionTask({...retry,name:"초기화 실패"}));
  chk("실패한 세션을 다시 열면 한 건만 만들어 담당과 상태를 확정한다",
    recovered?.created && recovered.status==="in_progress" && await count(recovered?.id,"created")===1);
  const original=(await writes()).length;
  const draft=await open(3);
  const hidden=await here(()=>ensureSessionTask({...draft,user:{...user,appId:"view",appAddress:"draft"},name:"초안 시험"}));
  chk("미리보기 앱에서 만든 과업은 구독을 실행하지 않는다",hidden?.created && (await writes()).length===original);
  const another=await open(4);
  const noActor=await here(()=>ensureSessionTask({...another,user:undefined,name:"옛 복원"}));
  chk("신원 정보 없는 복원에서 소유자를 발행자로 추정하지 않는다",noActor?.created && (await writes()).length===original);
});
