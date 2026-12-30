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
  await q("UPDATE project SET invite_only=true,created_by='u2' WHERE id=$1",[id]);
  const closed=await rest(p,"GET",path+"/tasks");
  chk("08 세션 주인이어도 현재 프로젝트 권한이 없으면 목록이 나오지 않는다",closed.status===404,closed);
  chk("12 프로젝트 접근 권한을 잃은 뒤 예전 주소에 쓰지 못한다",(await rest(p,"PUT",path+"/tasks",{taskIds:[]})).status===404);
  const invalid=await rest(p,"POST",path+"/tasks",{taskIds:[]});
  chk("09 접근할 수 없는 프로젝트의 과업 순서가 지워지지 않는다",invalid.status===404 &&
    (await q("SELECT 1 FROM execution_session_task WHERE session_id=$1",[sid])).length===2,invalid);
});
