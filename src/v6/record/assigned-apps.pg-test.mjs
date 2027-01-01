// 앱이 업무를 청하는 쪽과 에이전트가 앱 도구를 받는 쪽은 별도다.
// 설치·사용 동의·행 격리·실행 자격·두 호출 경로는 실제 구현을 쓴다.
import "../../../scripts/test-apps-root.mjs";
import { D, policyWorld } from "./test-world.mjs";

await policyWorld("assigned_apps",async w=>{
  const {W1,W2,P,sql,define,open,inW,attempt,chk,token,scopes,callIt,mcp,rest,mintToken}=w;
  const {registry}=await import(D+"/capabilities/index.js");
  const {registerAppMcpExecutor}=await import(D+"/apps/app-mcp-executors.js");
  const key="digest", id="publicnotes", lookup="publicnotes_read", write="publicnotes_update";
  const actor=member=>({userId:member,email:member+"@example.test",scopes:member==="boss"?[...scopes,"admin","runtime"]:scopes,tokenSource:"session"});
  const request=(name,data,who="boss",source="rest")=>inW(W1,()=>{
    const cap=registry.get(name);
    if(!cap) throw new Error("등록되지 않은 입구 "+name);
    return cap.handler(data,actor(who),{source});
  });
  const admin=(input,who,source)=>request(input?"agent_app_tools_set":"agent_app_tools",{agent:key,...input},who,source);
  const tried=[];
  const off=registerAppMcpExecutor({kind:"bookmarks",call:async c=>{
    tried.push([c.tool.name,c.caller.userId,c.caller.scopes]);
    return {data:{entry:"회의 정리",count:tried.length}};
  }});
  try{
    const install=title=>request("org_app_install",{source:{kind:"inline",files:[{path:"lively-app.json",content:JSON.stringify({
      id,title,version:"1.0.0",mcp_tools:[lookup,write].map((name,n)=>({name,description:"등록한 도구입니다.",level:n?"L1":"L0",run:{kind:"bookmarks"}}))
    })}]}});
    await install("노트");
    const routines=[["digest",{}],["none",{apps:[]}],["read",{apps:[id],readOnly:true}],["one",{apps:[id],tools:[lookup]}]]
      .map(([name,execution])=>({key:name,title:name,enabled:true,cron:"",task_md:"등록된 문서를 읽고 정리해 주세요.",execution}));
    await define(W1,{key,name:"문서 정리",charter_md:"문서를 정리합니다.",sponsor_member:"sp",routines});
    const caller={actor:{kind:"automation",system:"lively",externalId:"agent:"+key,memberId:null,standing:"unknown",assurance:"none"},
      trigger:"schedule",createdBy:null,appId:null};
    let n=0;
    const start=async(duty="digest")=>{
      const runId="app-duty-"+(++n);
      const p=await inW(W1,()=>P.resolvePolicy({workspaceId:W1,conversationId:null,runId,agentKey:key,mode:"autonomous",
        requester:caller,audience:{scope:"group",placeKey:"lively:work:"+key,memberId:null,hasExternal:false},dutyId:duty}));
      if (!p.ok) throw new Error(JSON.stringify({code:p.code,msg:p.message}));
      return {runId,t:await token(runId),p:p.policy};
    };
    await request("me_app_grant",{app_id:id},"sp");
    const before=await start();
    chk("책임자의 앱 동의를 빌리지 않는다",!before.p.tools.includes(lookup) && !(await callIt(before.t,lookup,{})).ok && !tried.length);
    // 같은 초에 같은 내용과 버전으로 다시 설치한 경우도 이전 화면의 승인을 받으면 안 된다.
    await sql(W1,"UPDATE org_app SET installed_at=date_trunc('second',installed_at) WHERE id=$1",[id]);
    const former=await admin();
    await sql(W1,"UPDATE org_app SET installed_at=installed_at+interval '1 microsecond' WHERE id=$1",[id]);
    const state=await admin();
    const choose=(s,allow)=>({app:id,release:s.apps.find(a=>a.id===id)?.release,revision:s.revision,allow,reason:"문서 정리 업무에 사용합니다."});
    const body=choose(state,true);
    const obsolete=await attempt(()=>admin(choose(former,true)));
    chk("같은 내용과 버전으로 다시 설치해도 이전 화면으로 허용할 수 없다",
      obsolete.status===409 && former.apps[0].release!==state.apps[0].release && !(await admin()).apps[0].allowed,obsolete.status);
    chk("관리자는 이번 판의 제공 도구와 요청 권한을 확인한다",state.editable && !state.apps[0].allowed &&
      state.apps[0].tools.some(t=>t.name===write && t.write) && Array.isArray(state.apps[0].permissions.tools),state);
    const runDenied=await rest(before.t,"POST","/api/ui/record/agents/"+key+"/app-tools",body);
    const login=(await inW(W1,()=>mintToken({userId:"boss",memberId:"boss",scopes:[...scopes,"admin"],label:"login-test"},"pgt"))).token;
    const bearerDenied=await rest(login,"POST","/api/ui/record/agents/"+key+"/app-tools",body);
    chk("대화·실행·일반 구성원은 앱 권한을 부여하지 못한다",runDenied.status===403 && bearerDenied.status===403 &&
      (await attempt(()=>admin(body,"sp"))).status===403 && (await attempt(()=>admin(body,"boss","mcp"))).status===403 &&
      !(await callIt(before.t,"agent_app_tools_set",{agent:key,...body})).ok,[runDenied.status,bearerDenied.status]);
    const votes=await Promise.all([attempt(()=>admin(body)),attempt(()=>admin(body))]);
    chk("두 관리 화면의 동시 허용은 한 건만 기록된다",votes.filter(x=>x.out).length===1 && votes.some(x=>x.status===409),votes.map(x=>x.status));
    const current=await admin();
    chk("허용은 이 담당의 현재 판에만 해당하고 이전 자격은 늘지 않는다",current.apps[0].allowed &&
      current.revision!==state.revision && !(await callIt(before.t,lookup,{})).ok && !tried.length &&
      !(await sql(W2,"SELECT * FROM org_app_grant WHERE app_id=$1",[id])).length);
    const a=await start(), empty=await start("none"), read=await start("read"), one=await start("one");
    const [{member_id:owner}]=await sql(W1,"SELECT member_id FROM agent WHERE key=$1",[key]);
    const oldActive="SELECT 1 FROM org_app_grant WHERE member_id=$1 AND app_id=$2 AND revoked_at IS NULL";
    chk("구판으로 복귀해도 에이전트의 설치 판 배정은 일반 동의로 보이지 않는다",
      !!owner && !(await sql(W1,oldActive,[owner,id])).length);
    const view=await callIt(a.t,"agent_duty_preview",{agent:key,duty:"read",patch:{title:"read"}});
    const [{settings}]=await sql(W1,"SELECT to_jsonb(a)->'settings' AS settings FROM agent_run_policy a WHERE run_id=$1",[read.runId]);
    chk("같은 옵션의 미리보기와 실행이 동일한 설정 판을 쓰며 실행 이력에 본문과 허용 번호가 없다",
      !!view.json?.settings_revision && view.json.settings_revision===settings?.settingsRevision &&
      view.json.effective?.values?.readOnly===true && settings?.readOnly===true && settings?.sources?.readOnly==="duty" &&
      settings?.purpose==="schedule" && settings?.applied?.apps===1 && !/publicnotes|등록된 문서|approval/.test(JSON.stringify(settings)),[view.text.slice(0,150),settings]);
    const names=async r=>(await mcp(r.t,"tools/list",{})).result?.tools?.map(x=>x.name)??[];
    const allowed=await names(a), denied=await names(empty), reads=await names(read);
    chk("앱 전체·빈 목록·읽기 전용·도구 한 개 선택을 구분한다",allowed.includes(lookup)&&allowed.includes(write)&&
      !denied.includes(lookup)&&!denied.includes(write)&&reads.includes(lookup)&&!reads.includes(write)&&
      one.p.tools.includes(lookup)&&!one.p.tools.includes(write),[allowed.includes(lookup),denied.includes(lookup),reads.includes(lookup),one.p.tools]);
    const without=await callIt(a.t,write,{});
    chk("담당 업무가 설치 앱을 변경할 때 번호가 없으면 시작하지 않는다",!without.ok && !tried.length);
    const act=await callIt(a.t,lookup,{}), save=await callIt(a.t,write,{lively_request_id:"note.1"});
    const sentAgain=await callIt(a.t,write,{lively_request_id:"note.1"});
    chk("같은 업무가 한 요청을 다시 보내도 실행은 한 번이다",!sentAgain.ok && tried.length===2);
    chk("도구는 담당 신원으로만 호출한다",act.ok && save.ok && tried.length===2 && tried.every(t=>t[1]===a.p.agent.memberId),[act,save,tried]);
    const scope=await callIt(a.t,"agent_duties",{agent:key});
    chk("담당자는 자기 업무 설정에서 받은 앱의 도구를 조회할 수 있다",scope.json?.app_tools?.some(x=>x.id===id && x.tools.some(t=>t.name===lookup)));
    const info=(await callIt(a.t,"app_operations",{name:lookup})).json?.operations?.[0];
    const api=r=>rest(r.t,"POST","/api/ui/operations/apps/read",{name:lookup,app:id,release:info?.release,contract:info?.contract});
    chk("도구의 짝인 API에서도 동일하게 제한한다",info?.consent && (await api(a)).status===200 &&
      (await api(empty)).status!==200 && !(await callIt(read.t,write,{lively_request_id:"note.read"})).ok && !(await callIt(empty.t,lookup,{})).ok && tried.length===3);
    const cnt=tried.length;
    await admin(choose(current,false));
    chk("회수 직후 활성 자격으로는 두 입구 모두 거절한다",!(await callIt(a.t,lookup,{})).ok && (await api(a)).status!==200 &&
      !(await callIt(a.t,write,{lively_request_id:"note.2"})).ok && !(await names(a)).includes(lookup) && tried.length===cnt);
    await admin(choose(await admin(),true));
    const b=await start();
    chk("재허용해도 예전 실행에 새 승인이 승계되지 않는다",!(await callIt(a.t,lookup,{})).ok &&
      !(await callIt(a.t,write,{lively_request_id:"note.3"})).ok && (await callIt(b.t,lookup,{})).ok && tried.length===cnt+1);
    const old=await admin();
    await install("수정한 노트");
    const renewed=await admin();
    chk("설치 판이 바뀌면 다시 허용해야 하며 이전 화면으로 승인하지 못한다",!renewed.apps[0]?.allowed && renewed.apps[0]?.stale &&
      !(await callIt(b.t,lookup,{})).ok && (await attempt(()=>admin(choose(old,true)))).status===409 && tried.length===cnt+1,renewed);
    await admin(choose(renewed,false));
    chk("판이 바뀐 뒤에도 회수할 수 있다",!(await admin()).apps.some(a=>a.allowed || a.stale));
    await admin(choose(await admin(),true));
    const final=await start();
    const {revokeAllGrantsForMember,getActiveGrant,listActiveGrants}=await import(D+"/org/store/apps.js");
    const prior=await inW(W1,async()=>[await getActiveGrant(id,owner),await listActiveGrants(owner)]);
    chk("배정은 일반 앱 실행·폴더·서버 동의로 인정되지 않는다",!prior[0]&&!prior[1].some(g=>g.app_id===id) &&
      !(await sql(W2,"SELECT * FROM org_agent_app_grant WHERE app_id=$1",[id])).length);
    const revoked=await inW(W1,()=>revokeAllGrantsForMember(owner));
    chk("구성원 비활성 시 전체 회수하면 담당의 업무 배정도 사라진다",
      revoked===1 && !(await callIt(final.t,lookup,{})).ok && !(await admin()).apps.some(a=>a.allowed || a.stale));
  }finally{off();}
},{withBuiltinTools:true});
