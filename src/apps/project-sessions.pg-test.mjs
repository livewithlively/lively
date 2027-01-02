// UI와 같은 세션 및 과업 테이블, REST와 MCP의 실제 권한을 두 웍스에서 확인한다.
import { D,policyWorld } from "../v6/record/test-world.mjs";

await policyWorld("project_queue",async ({W1,W2,chk,callIt,inW,mintToken,rest,scopes,sql,attempt})=>{
  const token=async (userId,ws=W1)=>(await inW(ws,()=>mintToken({userId,memberId:userId,scopes,followMemberScopes:true,
    expiresInSec:600,label:"과업 순서 시험"},"pgt"))).token;
  const p=await token("u1"), other=await token("u2"), second=await token("u1",W2);
  const q=(s,a)=>sql(W1,s,a);
  const root=async name=>(await q("INSERT INTO project(name,created_by,folder) VALUES($1,'u1','project/6933') RETURNING id",[name]))[0].id;
  const id=await root("검증"), wrong=await root("다른 프로젝트");
  const task=async (name,pid=id)=>(await q("INSERT INTO project(name,level,parent_id,status,created_by) VALUES($1,'task',$2,'todo','u1') RETURNING id",[name,pid]))[0].id;
  const a=await task("첫 번째"),b=await task("두 번째"),foreign=await task("다른 과업",wrong);
  const sid="box-os-queue";
  await q("INSERT INTO execution_session(id,owner,harness,desired_project_id) VALUES ($1,'u1','codex',$2)",[sid,id]);
  const path=`/api/ui/v6/projects/${id}/sessions/${sid}`;
  const args={id,session_id:sid};
  const bound=await callIt(p,"project_session_bind_v6",{...args,taskId:a});
  chk("01 과업을 현재 세션에 연결하고 담당을 지정한다",bound.ok && bound.json.task.id===a,bound);
  const set=await rest(p,"POST",path+"/tasks",{taskIds:[b,a]});
  const order=await callIt(p,"project_session_tasks_v6",args);
  chk("02 화면에서 바꾼 순서와 다음 과업을 도구로 확인한다",set.status===200 && order.ok &&
     order.json.tasks.map(r=>r.id).join()===b+","+a && order.json.tasks[0].current,[set,order]);
  const deny=await callIt(other,"project_session_tasks_v6",args);
  const missing=await rest(second,"GET",path+"/tasks",undefined,W2);
  chk("03 다른 구성원이나 다른 웍스에서 내 대화의 과업을 확인할 수 없다",!deny.ok && missing.status===404,[deny,missing]);
  const cannotMove=await rest(p,"POST",path+"/tasks",{taskIds:[b,foreign]});
  const cannotRead=await callIt(p,"project_session_tasks_v6",{...args,id:wrong});
  const unchanged=await rest(p,"GET",path+"/tasks");
  chk("04 프로젝트가 다른 과업은 추가할 수 없고 기존 순서가 보존된다",cannotMove.status===404 &&
    !cannotRead.ok && unchanged.json.tasks.map(r=>r.id).join()===b+","+a,[cannotMove,cannotRead,unchanged]);
  const changed=await callIt(p,"project_session_tasks_set_v6",{...args,taskIds:[a,b]});
  chk("05 도구로도 같은 순서를 편집한다",changed.ok && changed.json.tasks[0].id===a && changed.json.tasks[0].current,changed);
  const rebound=await rest(p,"POST",path+"/task",{taskId:String(a)});
  const legacy=await rest(p,"PUT",path+"/tasks",{taskIds:[String(b),String(a)]});
  const oldRead=await rest(p,"GET",path+"/tasks");
  chk("10 예전 화면의 연결과 순서 변경을 같은 과업 목록에서 읽는다",rebound.status===200 && rebound.json?.task?.id===a &&
    legacy.status===200 && oldRead.status===200 && oldRead.json.tasks.map(t=>t.id).join()===b+","+a,[rebound,legacy,oldRead]);
  const invalidOld=await rest(p,"PUT",path+"/tasks",{taskIds:[a,String(a)]});
  const wrongOld=await rest(p,"PUT",path+"/tasks",{taskIds:[a,foreign]});
  const otherOld=await rest(other,"PUT",path+"/tasks",{taskIds:[]});
  const otherBind=await rest(other,"POST",path+"/task",{taskId:a});
  chk("11 예전 주소로도 중복과 다른 프로젝트 과업, 남의 세션 변경을 막는다",invalidOld.status===400 && wrongOld.status===404 &&
    otherOld.status===404 && otherBind.status===404 && (await rest(p,"GET",path+"/tasks")).json.tasks.map(t=>t.id).join()===b+","+a,
    [invalidOld,wrongOld,otherOld,otherBind]);
  const session=await import(`${D}/project/project-routes.js`);
  const member={userId:"u1",scopes,tokenSource:"session"};
  const blocked=await attempt(()=>inW(W1,()=>session.launchProjectSession(member,id,{harness:"codex",taskId:foreign},{})));
  const outside=await attempt(()=>inW(W1,()=>session.launchProjectSession(member,id,{harness:"codex",subpath:"project/other"},{})));
  chk("06 다른 과업과 다른 폴더를 지정한 요청이 하네스에 도착하기 전에 중단된다",blocked.status===400 && outside.status===400,[blocked,outside]);
  const mismatched=await callIt(p,"session_create",{projectId:id,harness:"codex",taskId:foreign});
  chk("07 세션 생성 도구도 같은 검사를 거친다",!mismatched.ok && mismatched.text.includes("태스크"),mismatched);
  // 다른 프로젝트의 과업을 써서 구 구현에서도 실제 하네스까지 도달하지 않게 한다.
  for (const input of [{readOnly:true,taskId:foreign},{incognito:true,taskIds:[foreign]}]) {
    const denied=await attempt(()=>inW(W1,()=>session.launchProjectSession(member,id,{harness:"codex",...input},{})));
    chk("과업을 쓸 수 없는 새 세션은 과업 조회 전 거절한다 "+Object.keys(input)[0],denied.status===403,denied.status);
  }
  for (const mode of ["readonly","incognito"]) {
    const denied=await attempt(()=>inW(W1,()=>session.launchProjectSession(member,id,{harness:"codex",taskId:foreign},{"x-lively-mode":mode})));
    chk("기존 주소도 요청한 대화의 모드가 우선한다 "+mode,denied.status===403,denied.status);
  }
  const {sessionTaskCapabilities:[taskTool]}=await import(D+"/capabilities/session-task.js");
  const {projectSessionCapabilities:all}=await import(D+"/capabilities/project-sessions.js");
  const {relabelSession}=await import(D+"/terminal/session-relabel.js");
  const current=async s=>(await q("SELECT task_id FROM execution_session WHERE id=$1",[s]))[0]?.task_id;
  const modeSession=async (name,readOnly,incognito)=>{
    const key=sid+"-"+name;
    await q("INSERT INTO execution_session(id,owner,harness,desired_project_id) VALUES ($1,'u1','codex',$2)",[key,id]);
    await q("INSERT INTO org_session_state(id,owner,label,label_source,read_only,incognito) VALUES ($1,'u1',$1,'id',$2,$3)",[key,readOnly,incognito]);
    return key;
  };
  for (const [label,ro,privateMode,actor,fromReadOnly] of [
    ["ro",true,false,member,false],["private",false,true,member,false],
    ["no-right",false,false,{...member,scopes:[]},false],["source",false,false,member,true],
  ]) {
    const key=await modeSession(label,ro,privateMode);
    const result=await inW(W1,()=>relabelSession(actor,key,"대화만 변경","agent",fromReadOnly));
    chk("대화 이름만 바꾸고 과업을 만들지 않는다 "+label,result.applied && !result.task && !(await current(key)));
    const read=await attempt(()=>inW(W1,()=>taskTool.handler({session_id:key},actor,{readOnly:fromReadOnly})));
    const safeRead=privateMode || !actor.scopes.length ? read.status===403
      : read.out?.ok===true && read.out.task===null && read.out.reason==="no-task";
    chk("확인만 요청해도 과업 생성이 제한된다 "+label,safeRead && !(await current(key)),read.status);
    const status=await attempt(()=>inW(W1,()=>taskTool.handler({session_id:key,status:"done"},actor,{readOnly:fromReadOnly})));
    chk("금지된 완료 요청을 기록하지 않는다 "+label,status.status===403 && !(await current(key)),status.status);
    for (const [tool,fields] of [["project_session_bind_v6",{taskId:b}],["project_session_tasks_set_v6",{taskIds:[b]}]]) {
      const change=await attempt(()=>inW(W1,()=>all.find(c=>c.name===tool).handler({id,session_id:key,...fields},actor,{readOnly:fromReadOnly})));
      chk("담당 과업과 순서를 쓸 수 없다 "+label+" "+tool,change.status===403 && !(await current(key)),change.status);
    }
  }
  await q("INSERT INTO org_session_state(id,owner,label,label_source) VALUES ($1,'u1','사용자 이름','human')",[sid]);
  const notMine=await inW(W1,()=>relabelSession({...member,scopes:[]},sid,"덮어쓰지 않음","agent"));
  chk("이름이 유지될 때에도 내용 권한이 없는 요청에 과업을 내보내지 않는다",!notMine.applied && !notMine.task);
  await q("UPDATE project SET invite_only=true,created_by='u2' WHERE id=$1",[id]);
  const closed=await rest(p,"GET",path+"/tasks");
  chk("08 세션 주인이어도 현재 프로젝트 권한이 없으면 목록이 나오지 않는다",closed.status===404,closed);
  chk("12 프로젝트 접근 권한을 잃은 뒤 예전 주소에 쓰지 못한다",(await rest(p,"PUT",path+"/tasks",{taskIds:[]})).status===404);
  const lost=await attempt(()=>inW(W1,()=>taskTool.handler({session_id:sid,status:"done"},member)));
  const labelLost=await inW(W1,()=>relabelSession(member,sid,"변경 시도","agent"));
  chk("프로젝트 접근이 사라지면 완료도 거절하고 이름 답변에 과업을 싣지 않는다",
    lost.status===404 && !labelLost.task && await current(sid)===b,lost.status);
  const invalid=await rest(p,"POST",path+"/tasks",{taskIds:[]});
  chk("09 접근할 수 없는 프로젝트의 과업 순서가 지워지지 않는다",invalid.status===404 &&
    (await q("SELECT 1 FROM execution_session_task WHERE session_id=$1",[sid])).length===2,invalid);
});
