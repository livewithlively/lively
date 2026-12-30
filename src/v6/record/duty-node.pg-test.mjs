// 업무별 컴퓨터 선택이 기존 에이전트 설정의 승인·접근 권한을 벗어나지 않는다.
import { D, policyWorld } from "./test-world.mjs";

await policyWorld("duty_node",async ({W1, inW, sql, define, chk, record, attempt, open, token, callIt})=>{
  const key="analyst";
  for (const [id,owner,shared] of [["own","sp",false],["other","u1",false],["team","boss",true]]) {
    await sql(W1,"INSERT INTO org_node(id,name,kind,owner_member,shared,enabled) VALUES($1,$1,'member',$2,$3,true)",[id,owner,shared]);
  }
  await define(W1,{key,name:"분석 담당",sponsor_member:"sp",charter_md:"현황을 확인한다."});
  const requester={actor:{system:"lively",externalId:"agent:"+key,kind:"automation",memberId:null,standing:"unknown",assurance:"none"},
    trigger:"schedule",createdBy:null,appId:null};
  const run=await open({conv:null,requester,audience:{scope:"group",placeKey:"lively:work:"+key,memberId:null,hasExternal:false},
    mode:"autonomous",agent:key});
  const credential=await token(run.id);
  const self=(name,args)=>callIt(credential,name,{agent:key,...args});
  const by=(admin,name,input)=>inW(W1,()=>record.call(name,{surface:"web",member:admin?"boss":"sp",admin},input));
  const current=async()=> (await sql(W1,"SELECT routines FROM agent WHERE key=$1",[key]))[0]?.routines ?? [];
  const revision=(await self("agent_duties",{})).json?.revision;
  const work={title:"문서 검토",task_md:"회사에 공개한 자료를 확인한다",enabled:true};
  const ask=(node)=>({agent:key,duty:"check",revision,patch:{...work,execution:{node}},reason:"승인받은 컴퓨터에서 확인한다",apply:true});
  const preview=(await self("agent_duty_preview",ask("node:own"))).json;
  const proposal=(await self("agent_duty_set",ask("node:own"))).json;
  chk("에이전트가 자기 업무의 새 컴퓨터를 직접 확정할 수 없다",preview?.decision==="review" &&
    proposal?.status==="proposed" && proposal?.judge==="role:admin" && (await current()).length===0,proposal);
  const sponsor=await by(false,"agent_duty_preview",ask("node:own"));
  const admin=await by(true,"agent_duty_preview",ask("node:own"));
  chk("같은 업무도 책임자는 검토만 신청할 수 있고 관리자는 확정할 수 있다",sponsor.decision==="review" && admin.decision==="apply");
  const review=(admin)=>by(admin,"change_review",{id:proposal.change_request_id,action:"approve",note:"확인"});
  chk("책임자 승인이나 관리자가 지정한 타인의 컴퓨터도 거부한다",
    (await attempt(()=>review(false))).threw && (await attempt(()=>by(true,"agent_duty_set",ask("node:other")))).threw);
  await sql(W1,"UPDATE org_node SET enabled=false WHERE id='own'");
  chk("제안 뒤 컴퓨터가 중지되면 관리자 승인도 적용하지 않는다",
    (await attempt(()=>review(true))).threw && (await current()).length===0);
  await sql(W1,"UPDATE org_node SET enabled=true WHERE id='own'");
  chk("현재 사용 가능하고 관리자가 승인한 업무만 저장한다",
    (await review(true)).status==="applied" && (await current())[0]?.execution?.node==="node:own");
  const {workSettings}=await import(D+"/v6/record/work-brief.js");
  const [agent]=await sql(W1,"SELECT * FROM agent WHERE key=$1",[key]);
  const active=()=>inW(W1,()=>workSettings(agent,agent.routines[0],undefined,requester,
    {scope:"group",placeKey:"lively:work:"+key,memberId:null,hasExternal:false},"agent",false));
  chk("승인한 컴퓨터가 실제 실행 설정에 적용된다",(await active()).setup.node==="own");
  await sql(W1,"UPDATE org_node SET owner_member='u1' WHERE id='own'");
  chk("실행 전에 소유자가 바뀌면 기존 업무도 시작할 수 없다",(await attempt(active)).code==="invalid");
  await sql(W1,"UPDATE org_node SET owner_member='sp' WHERE id='own'");
  const requested=await by(false,"agent_define",{key,routines:[{key:"check",execution:{node:"node:team"}}],reason:"위치 변경",apply:true});
  chk("일반 설정을 통한 위치 변경에도 같은 승인 규칙을 적용한다",
    requested.status==="proposed" && requested.judge==="role:admin" && (await current())[0]?.execution?.node==="node:own");
});
