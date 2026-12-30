// 같은 라이브러리를 여는 두 대화가 어떤 자료를 받는지 실제 앱·게이트웨이·시드 훅으로 확인한다.
// 벡터 변환만 시험용 루프백 서비스가 일정한 값으로 대신한다. 조직 계정이나 외부 모델을 쓰지 않는다.
import http from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { D,policyWorld } from "../v6/record/test-world.mjs";

await policyWorld("os_product_recall",async({W1,sql,at,rest,callIt,inW,chk,define,scopes,mintToken})=>{
  const here=fn=>inW(W1,fn);
  const q=(t,p)=>sql(W1,t,p);
  const member="u1",name="os-recall-6933",app="company-brain";
  const prompt="회수 시험 건의 반품 접수일과 담당자는 어떻게 정하나요?";
  const query={text:prompt};
  const { mintSessionHookToken, mintSessionMcpToken }=await import(`${D}/terminal/profiles.js`);
  const { verifyDbToken }=await import(`${D}/org/store/tokens.js`);
  const { upsertGrant }=await import(`${D}/org/store/apps.js`);
  const { seedDefaultContent }=await import(`${D}/org/delivery/seed-content.js`);
  const { prepareSessionAssets,sessionHooks }=await import(`${D}/agent-runtime/session-assets.js`);
  const { conversationAgent }=await import(`${D}/agent-runtime/session-ledger.js`);
  const { detachAppRow }=await import(`${D}/apps/session-apps.js`);
  const { registry }=await import(`${D}/capabilities/index.js`);
  const effective=await q("SELECT a.key FROM agent_default d JOIN agent a ON a.id=d.agent_id");
  const agent=effective[0].key;
  await define(W1,{key:agent,like_member:true,sponsor_member:"sp"});
  await here(()=>seedDefaultContent());
  const [{dim}]=await q("SELECT atttypmod AS dim FROM pg_attribute WHERE attrelid='knowledge'::regclass AND attname='embedding_vector'");
  const vector=[1,...Array(Number(dim)-1).fill(0)];
  const server=http.createServer((req,res)=>{
    let raw="";
    req.on("data",c=>raw+=c);
    req.on("end",()=>{
      const {input}=JSON.parse(raw);
      res.setHeader("Content-Type","application/json");
      res.end(JSON.stringify({data:([input].flat()).map((_,index)=>({index,embedding:vector}))}));
    });
  });
  const root=await mkdtemp(join(tmpdir(),"brain-session-"));
  await new Promise(r=>server.listen(0,"127.0.0.1",r));
  try {
    await q("UPDATE org_runtime_config SET recall_v2=$1,embedding_backfill_paused=true,embedding_config=$2 WHERE id=1",[
      {mode:"off",reader:"none"},{provider:"http",base_url:`http://127.0.0.1:${server.address().port}`,model:"test-local",dimensions:dim,send_dimensions:false,request_timeout_ms:5000,batch_size:8}]);
    await q(`INSERT INTO org_app(id,title,manifest,source,status,enabled,content_hash)
      VALUES($1,'컴퍼니 브레인','{}','{"kind":"builtin"}','active',true,'test')
      ON CONFLICT (tenant_id,id) DO UPDATE SET enabled=true,status='active'`,[app]);
    await q("UPDATE org_hook SET enabled=true WHERE id='knowledge-recall'");
    await q("INSERT INTO category(key,name) VALUES ('returns','반품 접수') ON CONFLICT DO NOTHING");
    const person=(await here(()=>mintToken({userId:member,memberId:member,scopes,followMemberScopes:true,label:"소환 검증",expiresInSec:600},"pgt"))).token;
    const saved=await callIt(person,"knowledge_save",{name,category:"returns",type:"reference",title:"반품 접수 기준",body_md:"접수한 날에 담당자를 지정한다."});
    chk("브레인에 시험용 지식을 도구로 등록한다",saved.ok,saved.text?.slice(0,90));
    await q("UPDATE knowledge SET embedding_vector=$2::vector,embedding_model='test-local',embedding_updated_at=now(),visibility='members' WHERE name=$1",[name,JSON.stringify(vector)]);
    await q("INSERT INTO knowledge_member(name,subject_kind,member_id) VALUES($1,'member',$2) ON CONFLICT DO NOTHING",[name,member]);
    await here(()=>upsertGrant(app,member,["memory"],["knowledge_get"],{actor:member,source:"web"}));

    async function start(id,hook) {
      await q("INSERT INTO org_session_state(id,owner) VALUES($1,$2)",[id,member]);
      const preissued=await here(async()=>({id,hookToken:await mintSessionHookToken(member,id),mcpToken:await mintSessionMcpToken(member,id)}));
      const claim={sessionId:id,harness:"claude",revision:"scope-v1",runId:"session:"+id};
      const plan={...claim,workspaceId:W1,agentKey:agent,settings:{values:{apps:[app],hooks:hook?["knowledge-recall"]:[]}}};
      await here(()=>prepareSessionAssets({plan,memberId:member,preissued,harness:claim.harness,runId:claim.runId}));
      const auth=await here(()=>verifyDbToken(preissued.hookToken));
      return {id,read:()=>here(()=>sessionHooks(auth,claim)),
        recall:()=>rest(preissued.hookToken,"POST","/api/ui/knowledge/recall",query,W1,id),
        receive:async()=>{
          const current=await here(()=>sessionHooks(auth,claim));
          const h=current.hooks.find(h=>h.id==="knowledge-recall");
          if(!h) return "";
          const f=join(root,id+".mjs");
          await writeFile(f,h.source_code,{mode:0o600});
          return new Promise((resolve,reject)=>{
            const child=execFile(process.execPath,[f],{env:{HOME:root,TMPDIR:root,LIVELY_GATEWAY_URL:at,LIVELY_TOKEN:preissued.hookToken,
              LIVELY_SESSION_ID:id,LIVELY_HARNESS:"claude"},timeout:15000},
              (e,s)=>e?reject(new Error("소환 훅 실행 실패")):resolve(s));
            child.stdin.end(JSON.stringify({hook_event_name:"UserPromptSubmit",session_id:id,prompt}));
          });
        },
      };
    }
    const a=await start("box-u1-1cc036d5",true);
    const b=await start("box-u1-52669331",false);
    chk("두 대화가 같은 기본 리브를 따른다",agent==="liv" && (await here(()=>conversationAgent(a.id,member)))===agent && (await here(()=>conversationAgent(b.id,member)))===agent,agent);
    chk("두 대화에서 허용한 곳에만 소환 훅이 실린다",(await a.read()).hooks.some(h=>h.id==="knowledge-recall") && !(await b.read()).hooks.length);
    const passive=await b.recall();
    chk("같은 사람의 다른 대화가 직접 요청해도 꺼 둔 훅으로 지식을 받지 않는다",passive.status===403,passive.status);
    const active=await a.recall();
    chk("허용한 대화에서 실제 저장한 문서와 판을 읽는다",active.status===200 && active.json?.entries?.some(e=>e.name===name && e.version===1),active.json);
    const output=await a.receive();
    chk("실행기로 보낸 실제 소환 훅의 표준 출력에 지식 이름이 한 번만 실린다",output.split(name).length===2,output.slice(0,105));
    const history=async()=>rest(person,"GET","/api/ui/brain/session-history?view=recall&session_id="+a.id);
    const list=await history();
    chk("브레인 화면 원본에는 허용된 세션과 그때의 지식 판을 표시한다",list.status===200 && list.json?.entries?.some(e=>e.kind==="recalled" && e.name===name && e.version===1),list.status);
    const detail=await rest(person,"GET","/api/ui/app-properties?id="+app+"&kind=installed&session_id="+a.id);
    chk("앱 속성에서도 현재 소환 훅의 실제 적용을 표시한다",detail.json?.groups?.some(g=>g.kind==="hooks"&&g.items.some(i=>i.applied)),detail.status);
    const current=registry.get("knowledge_recall");
    const privateRows=await here(()=>current.handler(query,{userId:"u2",memberId:"u2",scopes},{source:"web"}));
    chk("열람 신원을 따로 받지 못하면 요청자가 볼 수 있는 자료로 제한한다",!privateRows.entries.some(e=>e.name===name));
    await q("DELETE FROM knowledge_member WHERE name=$1 AND member_id=$2",[name,member]);
    const withdrawn=await a.recall();
    chk("원본 권한을 거두면 다음 소환과 화면 기록에서 빠진다",!withdrawn.json?.entries?.some(e=>e.name===name)&&!(await history()).json?.entries?.some(e=>e.name===name));
    await here(()=>detachAppRow(a.id,app));
    chk("앱을 떼면 열린 대화에도 훅을 보내지 않고 요청도 거절한다",!(await a.read()).hooks.length&&(await a.recall()).status===403);
  } finally {
    await new Promise(r=>server.close(r));
    await rm(root,{recursive:true,force:true});
  }
},{withBuiltinTools:true});
