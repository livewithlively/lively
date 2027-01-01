// 앱이 추천한 담당은 사람이 고르기 전에는 생기지 않는다. 승인 시점의 원본과 승인 주체를 다시 확인한다.
import { D, policyWorld } from "./test-world.mjs";
await policyWorld("agent_recommend", async ({ W1,W2,inW,sql,chk,callIt,mintToken,rest,record,define,scopes,attempt }) => {
  const { parseAppManifest } = await import(D+"/apps/manifest.js");
  const app="paper", template="editor", role="새 소식을 검토합니다.";
  const make = title => parseAppManifest({id:app,title:"자료",version:"1.0.0",provides:{agents:[{key:template,title,role}]}});
  const manifest = make("편집");
  await sql(W1,"INSERT INTO org_app (id,version,manifest,status,title,content_hash) VALUES ($1,'1.0.0',$2,'active','자료','news')",[app,JSON.stringify(manifest)]);
  const ticket = async member => (await inW(W1,()=>mintToken({userId:member,memberId:member,scopes:[...scopes,...(member==="boss"?["admin","runtime"]:[])],label:"device-cli"},"pgt"))).token;
  const web = (tool,args) => inW(W1,()=>record.call(tool,{member:"boss",admin:true,surface:"web"},args));
  const review = id=>web("change_review",{id,action:"approve",note:"동의합니다."});
  const agent="reading", key="keeper";
  const get = async key => (await sql(W1,"SELECT * FROM agent WHERE key=$1",[key]))[0];
  await define(W1,{key,name:"기록",charter_md:"기록을 정리합니다.",sponsor_member:"sp",requesters:[{kind:"member",id:"u1"}]});
  const sp=await ticket("sp"), other=await ticket("u2"), owner=await ticket("boss");
  const path="/api/ui/record/recommendations/"+app;
  const restOffers = await rest(sp,"GET",path);
  const offers = await callIt(sp,"agent_recommendations",{app});
  const {recommendations,agents}=restOffers.json??{};
  chk("같은 선언을 REST와 MCP에서 보고, 조회만으로 에이전트는 생기지 않는다",restOffers.status===200&&offers.ok&&
    JSON.stringify(recommendations)===JSON.stringify(offers.json?.recommendations)&&recommendations?.[0]?.role===role&&!(await get(agent)),[restOffers.text,offers.text?.slice(0,125)]);
  const properties = await rest(sp,"GET","/api/ui/app-properties?kind=installed&id="+app);
  chk("앱 속성에서 고른 추천이 검토할 때와 같은 판이다",properties.status===200&&!!recommendations?.[0]?.revision&&
    properties.json?.recommendations?.[0]?.revision===recommendations[0].revision,[properties.status,properties.json?.recommendations?.[0]?.revision,recommendations?.[0]?.revision]);
  chk("관리할 수 있는 담당만 연결 대상으로 나온다",agents?.some(a=>a.key===key)&&!(await rest(other,"GET",path)).json?.agents?.some(a=>a.key===key));
  const args={app,template,revision:recommendations[0].revision,agent,reason:"검토",create:true,sponsor_member:"sp"};
  const created=await callIt(sp,"agent_from_app",args);
  chk("앱 추천을 선택해도 새 담당이 승인 전에 생기지 않는다",created.ok&&created.json?.status==="proposed"&&!(await get(agent)),created.text?.slice(0,150));
  await review(created.json.change_request_id);
  const a=await get(agent);
  chk("승인된 담당은 일반 배움 단계이며 추가 도구·업무·자동 구독이 없다",a?.name==="편집"&&a.stage==="learning"&&!a.app_id&&a.charter_md===role&&
    !a.tools?.length&&!a.routines?.length&&a.requesters.length===1&&a.requesters[0].kind==="app"&&a.requesters[0].id===app&&
    !(await sql(W1,"SELECT 1 FROM agent_work_trigger WHERE agent_key=$1",[agent])).length);
  const connect={app,template,revision:args.revision,agent:key,reason:"호출 허용",create:false};
  chk("같은 웍스의 다른 사람이 대신 연결하지 못한다",!(await callIt(other,"agent_from_app",connect)).ok);
  const stale=await web("agent_from_app",connect);
  await define(W1,{key,requesters:[{kind:"member",id:"u2"}]});
  chk("판정 전에 바뀐 요청 관계를 덮지 않는다",(await attempt(()=>review(stale.change_request_id))).threw&&(await get(key)).requesters[0].id==="u2");
  const pending=await web("agent_from_app",connect);
  await sql(W1,"UPDATE org_app SET manifest=$1 WHERE id=$2",[JSON.stringify(make("변경됨")),app]);
  chk("앱의 역할이 바뀌면 확인했던 판을 자동 적용하지 않는다",(await attempt(()=>review(pending.change_request_id))).threw);
  const renewed=(await rest(owner,"GET",path)).json.recommendations[0];
  const input={...connect,revision:renewed.revision,apply:true,op_key:"once"};
  const refused = await rest(owner,"POST",path,{...input,op_key:"no-consent"});
  chk("관리자가 세션의 바로 확정을 허용하지 않으면 설정을 지킨다",refused.json?.code==="human_only");
  const {setRecordSessionApply} = await import(D+"/v6/record/enabled.js");
  await inW(W1,()=>setRecordSessionApply(true,"boss","pgt"));
  const out=await rest(owner,"POST",path,input);
  const twice=await rest(owner,"POST",path,input);
  const linked=await get(key);
  chk("기존 담당의 번호·역할·다른 요청자를 보존하고 한 번만 연결한다",out.json?.status==="applied"&&twice.json?.change_request_id===out.json?.change_request_id&&
    linked.charter_md==="기록을 정리합니다."&&linked.requesters[0].id==="u2"&&linked.requesters[1].id===app&&linked.requesters.length===2,[out.text,twice.text]);
  chk("이미 연결한 담당은 목록에서 빠진다",!(await rest(owner,"GET",path)).json.agents.some(a=>a.key===key));
  const pendingNew=await web("agent_from_app",{...args,revision:renewed.revision,agent:"new-editor"});
  await sql(W1,"DELETE FROM org_app WHERE id=$1",[app]);
  chk("앱이 없어지면 미승인 제안은 무효이며 이미 만든 담당은 남는다",(await attempt(()=>review(pendingNew.change_request_id))).threw&&!(await get("new-editor"))&&(await get(agent)).id===a.id);
  // 추천으로 만든 업무의 출처. 지운 뒤 되돌린 업무는 출처를 유지하고, 직접 다시 만든 업무에는 붙이지 않는다.
  const board="board", shown=parseAppManifest({id:board,title:"게시판",version:"1.0.0",permissions:{tools:["app_signal"]},provides:{
    events:[{key:"post.created",title:"새 글이 올라왔습니다."}],
    agents:[{key:template,title:"게시판 담당",role,permissions:["knowledge_get","board_unknown"],
      duties:[{key:"digest",title:"새 글 요약",task:"새 글을 요약한다"}],subscriptions:[{kind:"event",name:"post.created",duty:"digest"}]}]}});
  await sql(W1,"INSERT INTO org_app (id,version,manifest,status,title,content_hash) VALUES ($1,'1.0.0',$2,'active','게시판','board')",[board,JSON.stringify(shown)]);
  const [suggestion]=(await rest(owner,"GET","/api/ui/record/recommendations/"+board)).json.recommendations;
  chk("검토할 때 필요한 도구와 사건을 사람이 읽는 이름으로 알린다",suggestion.subscriptions[0].title==="새 글이 올라왔습니다." &&
    suggestion.needs[0].name==="knowledge_get" && /[가-힣]/.test(suggestion.needs[0].title) && suggestion.needs[1].title==="board_unknown",suggestion);
  await define(W1,{key,requesters:[{kind:"app",id:board}]});
  const list=async()=>(await rest(owner,"GET",`/api/ui/record/agents/${key}/duties`)).json;
  const edit=async change=>web("agent_duty_set",{agent:key,duty:"digest",revision:(await list()).revision,reason:"업무 확인",apply:true,...change});
  const [plan]=suggestion.plans;
  await edit({patch:plan.patch,triggers:plan.triggers,recommendation:{app:board,template,revision:suggestion.revision}});
  chk("추천으로 만든 업무에서 추천한 앱을 찾는다",JSON.stringify((await list()).offers)===JSON.stringify({digest:{app:board,title:"게시판",template}}),await list());
  await edit({patch:{title:"아침 요약"}});
  chk("업무를 고쳐도 추천한 앱은 그대로다",(await list()).offers.digest?.app===board);
  const gone=await edit({remove:true});
  chk("지운 업무의 출처는 남기지 않는다",JSON.stringify((await list()).offers)==="{}" && !(await list()).duties.length && gone.status==="applied");
  await edit({undo:gone.change_request_id});
  chk("지운 업무를 되돌리면 출처도 함께 보인다",(await list()).duties[0]?.key==="digest" && (await list()).offers.digest?.app===board,await list());
  await sql(W1,"DELETE FROM org_app WHERE id=$1",[board]);
  chk("추천한 앱을 지워도 업무와 출처는 남는다",(await list()).duties[0]?.key==="digest" && (await list()).offers.digest?.title===null);
  await edit({remove:true});
  await edit({patch:{title:"직접 만든 요약",task_md:"새 글을 요약한다",cron:"",enabled:true}});
  chk("직접 다시 만든 업무를 앱의 추천으로 적지 않는다",(await list()).duties[0]?.key==="digest" && !(await list()).offers.digest,await list());
  // 앱마다 추천 업무의 이름을 따로 짓는다. 두 앱의 이름이 같아도 한 담당이 둘 다 맡을 수 있어야 한다.
  const twin=async(id,title)=>{
    const app=parseAppManifest({id,title,version:"1.0.0",permissions:{tools:["app_signal"]},provides:{events:[{key:"note.saved",title:"글이 저장됐습니다."}],
      agents:[{key:"checker",title:title+" 담당",role,duties:[{key:"review",title:title+" 검토",task:title+"의 새 글을 검토한다"}],subscriptions:[{kind:"event",name:"note.saved",duty:"review"}]}]}});
    await sql(W1,"INSERT INTO org_app (id,version,manifest,status,title,content_hash) VALUES ($1,'1.0.0',$2,'active',$3,$1)",[id,JSON.stringify(app),title]);
    const [offer]=(await rest(owner,"GET","/api/ui/record/recommendations/"+id)).json.recommendations;
    return {id,offer,plan:offer.plans[0]};
  };
  const wiki=await twin("wiki","문서"), desk=await twin("desk","과업");
  await define(W1,{key,requesters:[{kind:"app",id:wiki.id},{kind:"app",id:desk.id}]});
  const rules=async()=>(await sql(W1,"SELECT key,spec->>'app' AS app,spec->>'duty' AS duty FROM agent_work_trigger WHERE agent_key=$1 AND NOT archived AND spec->>'enabled'='true' AND spec->>'app'=ANY($2) ORDER BY spec->>'duty'",[key,[wiki.id,desk.id]])).map(r=>[r.app,r.duty].join(":")).join();
  const take=async({id,offer,plan},more={})=>attempt(async()=>web("agent_duty_set",{agent:key,duty:plan.duty,revision:(await list()).revision,reason:"추천을 맡긴다",apply:true,
    patch:plan.patch,triggers:plan.triggers,recommendation:{app:id,template:"checker",revision:offer.revision},...more}));
  const first=await take(wiki), again=await take(wiki), second=await take(desk), both=await list();
  chk("이름이 같은 두 앱의 추천 업무를 한 담당이 모두 맡는다",!first.threw && !second.threw && both.duties.filter(d=>/검토$/.test(d.title)).map(d=>d.key).sort().join()==="review,review-2" &&
    await rules()==="wiki:review,desk:review-2",[first.msg,second.msg,await rules()]);
  chk("이미 맡은 추천은 까닭을 알리고 다시 만들지 않는다",again.code==="exists" && /이미 맡은 추천/.test(again.msg),again);
  chk("두 업무의 출처를 각각 앱이 추천한 이름과 함께 알린다",both.offers.review?.app==="wiki" && !both.offers.review.duty && both.offers["review-2"]?.app==="desk" && both.offers["review-2"].duty==="review",both.offers);
  await web("agent_duty_set",{agent:key,duty:"review-2",revision:both.revision,reason:"그만 맡긴다",apply:true,remove:true});
  const asked=await take(desk,{apply:false});
  chk("지운 추천을 다시 맡길 때 승인을 거쳐도 이름이 겹치지 않는다",asked.out?.status==="proposed" && !(await attempt(()=>review(asked.out.change_request_id))).threw &&
    (await list()).offers["review-2"]?.app==="desk" && await rules()==="wiki:review,desk:review-2",[asked,await rules()]);
  chk("다른 웍스에는 담당이나 제안이 생기지 않는다",!(await sql(W2,"SELECT 1 FROM agent WHERE key=$1",[agent])).length&&!(await sql(W2,"SELECT 1 FROM change_request WHERE payload ? 'recommendation'")).length);
});
