// #6706. 사람의 컴퓨터가 맡은 세션. 가짜 노드를 실제 접속 경로로 붙여, 언제 맡기고 언제 거두며 갱신을 청하면 무엇이라 답하는지 본다. 실제 Postgres를 쓴다.
import assert from "node:assert/strict"; import { createServer } from "node:http"; import { createHash, randomUUID } from "node:crypto"; import { once } from "node:events"; import { WebSocket } from "ws";
if (!process.env.ITEMS_DATABASE_URL) throw Error("ITEMS_DATABASE_URL 필요");
process.env.ANTHROPIC_API_KEY??="시험"; // 중앙에 AI 로그인이 있다
const D=new URL("../../dist",import.meta.url).href, [{itemsPool},{setupNodeUpgrade,nodeSupports},{NODE_OPS,NODE_WS_PATH,PROTO_VER},watch,{boxes,quieted},{grantLease,leaseOf,revokeLease},{appendSessionLog},{requestTransfer}]=
  await Promise.all(["/db/client.js","/node/registry.js","/node/protocol.js","/agent-runtime/execution-watch.js","/agent-runtime/box-live.js","/agent-runtime/execution-lease.js","/v6/session-log-store.js","/agent-runtime/transfer-control.js"].map(f=>import(D+f)));
const P="nlease-"+process.pid, sql=(s,a=[])=>itemsPool.query(s,a), wait=ms=>new Promise(f=>setTimeout(f,ms)), sha=s=>createHash("sha256").update(s).digest("hex"), folder="project/"+P;
const until=async(what,ok,ms=8_000)=>{ for (const end=Date.now()+ms;;await wait(50)) { const v=await ok(); if (v) return v; if (Date.now()>end) throw Error("오지 않는 상태: "+what); } };
const clean=async()=>{ for (const t of ["org_execution_lease","org_execution_transfer","org_execution_confirm","org_execution_effect"]) await sql(`DELETE FROM ${t} WHERE run_ref LIKE $1`,["box-"+P+"%"]);
  for (const t of ["session_log_chunk","session_log","session"]) await sql(`DELETE FROM ${t} WHERE node_id LIKE $1`,[P+"%"]); await sql("DELETE FROM org_session_state WHERE owner=$1",[P]);
  await sql("DELETE FROM org_node WHERE owner_member=$1",[P]); await sql("DELETE FROM auth_token WHERE user_id=$1",[P]); await sql("DELETE FROM project WHERE folder=$1",[folder]); await sql("DELETE FROM org_member WHERE id=$1",[P]); };
const server=createServer(), sockets=[]; setupNodeUpgrade(server); server.listen(0,"127.0.0.1"); await once(server,"listening"); watch.bindExecution();
/** 그 컴퓨터. said에 자리의 답을 적는다. 적지 않은 것은 표식을 볼 줄 아는 새 판이 평소에 하는 답이다. 갱신은 ask로 청하고 답을 받는다. */
const usual={observe:{state:"running"},adopt:{ok:true,marked:false},
  prepareTransfer:a=>({ok:true,marked:false,checkpointId:"c",conversation:a.conversation,transcript:{bytes:1e12,sha256:sha("")},side:{digest:sha(""),files:[]},runningJobs:0,unknownWrites:0,conflicted:false})}; // 너무 길어 담지는 않는다
async function computer(name) {
  const id=P+name, token="lvk_"+randomUUID().replaceAll("-",""), c={id,said:{},heard:[],answers:new Map()};
  await sql("INSERT INTO auth_token(token_hash,user_id,label,scopes) VALUES ($1,$2,$3,'[]')",[sha(token),P,"node:"+id]); await sql("INSERT INTO org_node(id,name,owner_member,token_hash) VALUES ($1,$1,$2,$3)",[id,P,sha(token)]);
  const ws=new WebSocket(`ws://127.0.0.1:${server.address().port}${NODE_WS_PATH}`,{headers:{authorization:"Bearer "+token}}); sockets.push(ws);
  ws.on("message",raw=>{ const m=JSON.parse(String(raw)); if (m.t==="leased") c.answers.get(m.at)?.(m); if (m.t!=="req" || m.op!=="exec") return;
    c.heard.push(m.args); const v=c.said[m.args.op] ?? usual[m.args.op]; ws.send(JSON.stringify({t:"res",id:m.id,ok:true,data:{at:Date.now(),...(typeof v==="function" ? v(m.args) : v)}})); });
  await once(ws,"open"); ws.send(JSON.stringify({t:"hello",ver:PROTO_VER,caps:[...NODE_OPS],harnesses:["claude"],platform:"darwin"})); await until("붙음",()=>nodeSupports(id,"exec"));
  let at=Date.now(); c.ask=(...seats)=>new Promise(f=>{ const n=++at; c.answers.set(n,m=>f({ok:m.ok,gone:m.gone,free:m.free})); ws.send(JSON.stringify({t:"lease",at:n,seats})); }); c.ops=()=>c.heard.splice(0).map(a=>a.op); return c;
}
const idle=(o={})=>({phase:"idle",bg:0,wake:0,cron:0,harness:"claude",...o}), busy=(o={})=>idle({phase:"busy",...o}), row=(id,k,v)=>sql(`UPDATE org_session_state SET ${k}=$2 WHERE id=$1`,[id,v]);
const say=(node,conv)=>appendSessionLog({nodeId:node,sessionId:conv,atOffset:0,data:Buffer.from('{"type":"user"}\n'),harness:"claude",owner:P});
let n=0; const box=async(node,o={})=>{ const id=`box-${P}-${++n}`, conv=randomUUID(); await sql("INSERT INTO org_session_state(id,owner,harness,node_id,claude_session_id,root_key,subpath) VALUES ($1,$2,'claude',$3,$4,'shared',$5)",[id,P,node,conv,folder]); if (o.recorded!==false) await say(node,conv); return {id,conv}; };
const at=(node,attempt)=>({place:{kind:"node",id:node},attempt}), moved=(from,to)=>sql("INSERT INTO org_execution_transfer(move_id,run_ref,from_attempt,to_attempt,stage,payload) VALUES ($1,$2,$3,$4,'running',$5::jsonb)",
  [randomUUID(),from.run,from.attempt,to.attempt,JSON.stringify({id:"m",stage:"running",from,to,request:{tools:[]},created:Date.now()})]);
let failed=0, hook=false; const test=async(name,f)=>{ try { await f(); console.log("ok "+name); } catch (e) { failed++; console.error("not ok "+name,e); } };
try {
  await clean(); await sql("INSERT INTO org_member(id,display_name) VALUES ($1,$1)",[P]); await sql("INSERT INTO project(name,folder) VALUES ($1,$2)",[P,folder]);
  hook=(await sql("INSERT INTO org_hook(id,label,event,harness,source_code,content_hash,enabled) VALUES ('session-log-capture','기록','Stop','all','x','x',true) ON CONFLICT DO NOTHING RETURNING id")).rowCount>0;
  const [mac,pc]=[await computer("-mac"),await computer("-pc")];
  // 서로 기대지 않는다. 기다리는 시험이 많아 함께 돌린다.
  await Promise.all([
    test("기록이 한 번 올라온 다음에 맡긴다. 기다리는 사이 새 말이 오면 끝난 턴으로 덮어쓰지 않는다",async()=>{
      const s=await box(mac.id,{recorded:false}); await watch.onPhase(s.id,busy()); assert.equal(await leaseOf(s.id),null,"아직 올라온 기록이 없다");
      const turn=watch.onPhase(s.id,idle()); await wait(300); assert.equal(await leaseOf(s.id),null); await watch.onPhase(s.id,busy()); await say(mac.id,s.conv);
      const l=await until("맡김",()=>leaseOf(s.id)); await until("단계",async()=>(await leaseOf(s.id)).state.phase); const now=(await leaseOf(s.id)).state; assert.deepEqual([now.phase,now.settled,now.talk,l.node],["busy",false,s.conv,mac.id]); await turn;
    }),
    test("훅이 읽기전용이라고 알리면 거두고, 멈추기를 눌러도 그대로다. 풀렸다고 알리면 다시 맡긴다",async()=>{
      const s=await box(mac.id); await watch.onPhase(s.id,busy()); assert.ok(await leaseOf(s.id)); await watch.onPhase(s.id,busy({quiet:true})); assert.equal(await leaseOf(s.id),null); assert.equal(await boxes.resolve(s.id),null);
      await watch.onPhase(s.id,idle({bg:null,wake:null,cron:null,waits:false,stopped:true})); assert.equal(await leaseOf(s.id),null,"멈춘 턴은 훅이 알린 것이 아니다"); assert.equal(await boxes.confirm(s.id),"skipped");
      assert.equal((await requestTransfer(s.id,undefined,P,{reason:"r",remaining:"",tools:[],chosen:true,destination:{kind:"node",id:pc.id}})).status,"unavailable","옮기지도 않는다");
      await watch.onPhase(s.id,busy()); assert.ok(await leaseOf(s.id)); assert.ok(!quieted.has(s.id));
    }),
    test("도는 도중 그 컴퓨터에서 기록을 끄면 거두고, 하던 대로 돌게 둔다",async()=>{
      const s=await box(mac.id); await watch.onPhase(s.id,busy()); assert.deepEqual(await mac.ask({run:s.id,attempt:s.id}),{ok:[s.id],gone:[],free:[]});
      assert.deepEqual(await mac.ask({run:s.id,attempt:s.id,off:true}),{ok:[],gone:[],free:[s.id]}); assert.equal(await leaseOf(s.id),null); assert.deepEqual(await mac.ask({run:s.id,attempt:s.id,off:true}),{ok:[],gone:[],free:[s.id]},"답을 잃어 다시 물어도 같다");
    }),
    test("그사이 다른 자리가 맡았으면 기록을 껐다고 해도 풀어 주지 않는다. 같은 대화가 두 곳에서 돌지 않는다",async()=>{
      const s=await box(mac.id), was=await boxes.resolve(s.id), next={...was,...at(pc.id,"다음-"+s.id)}; await watch.onPhase(s.id,busy()); await revokeLease(itemsPool,was); await moved(was,next); await row(s.id,"node_id",pc.id);
      assert.deepEqual(await mac.ask({run:s.id,attempt:s.id,off:true}),{ok:[],gone:[s.id],free:[]},"거둔 임대다"); assert.equal(await grantLease(itemsPool,next),true); assert.deepEqual(await mac.ask({run:s.id,attempt:s.id,off:true}),{ok:[],gone:[s.id],free:[]},"다른 시도가 맡았다");
      assert.deepEqual(await mac.ask({run:s.id,attempt:next.attempt,off:true}),{ok:[],gone:[next.attempt],free:[]},"맡지 않은 컴퓨터의 말이다"); assert.equal((await leaseOf(s.id)).attempt,next.attempt);
      // 새 자리에서 읽기전용으로 바꿔 임대가 없어졌다. 예전에 떠난 컴퓨터가 돌아와도 풀어 주지 않는다.
      await row(s.id,"read_only",true); await watch.onPhase(s.id,busy()); assert.equal(await leaseOf(s.id),null); assert.deepEqual(await mac.ask({run:s.id,attempt:s.id}),{ok:[],gone:[s.id],free:[]}); assert.deepEqual(await pc.ask({run:s.id,attempt:next.attempt}),{ok:[],gone:[],free:[next.attempt]});
    }),
    test("표식을 볼 줄 모르는 옛 판에는 맡기지 않고, 이미 맡았으면 거둔다",async()=>{
      const old=await computer("-old"), s=await box(old.id); old.said={adopt:{ok:true,marked:undefined}}; await watch.onPhase(s.id,busy()); assert.ok(old.ops().includes("adopt")); assert.equal(await leaseOf(s.id),null); assert.deepEqual(await old.ask({run:s.id,attempt:s.id}),{ok:[],gone:[],free:[s.id]});
      const t=await box(old.id); assert.equal(await grantLease(itemsPool,{run:t.id,...at(old.id,t.id)},undefined,{talk:t.conv}),true); old.said={prepareTransfer:a=>({ok:true,checkpointId:"c",conversation:a.conversation,transcript:{bytes:3,sha256:sha("abc")},side:{digest:sha(""),files:[]},runningJobs:0,unknownWrites:0,conflicted:false})};
      await watch.onPhase(t.id,idle()); assert.equal(await leaseOf(t.id),null); assert.deepEqual(old.ops().filter(o=>o==="read"),[],"대화를 읽어 가지 않는다");
    }),
    test("대화를 새로 시작하면 그 컴퓨터에 새 대화를 알린다. 꺼 둔 대화면 거두고, 닿지 않으면 그대로 둔다",async()=>{
      const c=await computer("-clear"), s=await box(c.id); await watch.onPhase(s.id,busy()); assert.equal((await leaseOf(s.id)).state.talk,s.conv); c.ops(); await watch.onPhase(s.id,busy()); assert.deepEqual(c.ops(),[],"같은 대화면 묻지 않는다");
      const [b,d]=[randomUUID(),randomUUID()]; await row(s.id,"claude_session_id",b); c.said={prepareTransfer:{ok:false,code:"unmeasurable",reason:"no-transcript"}}; await watch.onPhase(s.id,busy()); assert.equal((await leaseOf(s.id)).state.talk,s.conv,"아직 재지 못했다"); c.said={}; c.heard.length=0;
      await watch.onPhase(s.id,busy()); assert.deepEqual(c.heard.map(a=>[a.op,a.conversation,a.peek]),[["prepareTransfer",b,true]]); assert.equal((await leaseOf(s.id)).state.talk,b);
      await row(s.id,"claude_session_id",d); c.said={prepareTransfer:{ok:false,code:"unmeasurable",reason:"not-kept"}}; await watch.onPhase(s.id,busy()); assert.equal(await leaseOf(s.id),null);
    }),
    test("옛 판이 맡아 둔 임대는 거두지 않고 지금 대화를 알린다. 꺼 둔 대화면 거둔다",async()=>{
      const c=await computer("-blind"), [s,t]=[await box(c.id),await box(c.id)]; for (const x of [s,t]) assert.equal(await grantLease(itemsPool,{run:x.id,...at(c.id,x.id)}),true); c.said={prepareTransfer:a=>a.conversation===t.conv ? {ok:false,code:"unmeasurable",reason:"not-kept"} : usual.prepareTransfer(a)};
      assert.deepEqual(await c.ask({run:s.id,attempt:s.id,blind:true},{run:t.id,attempt:t.id,blind:true}),{ok:[s.id,t.id],gone:[],free:[]}); await until("알림",async()=>(await leaseOf(s.id))?.state.talk===s.conv); await until("거둠",async()=>!await leaseOf(t.id));
      assert.deepEqual(c.heard.map(a=>[a.op,a.peek]),[["prepareTransfer",true],["prepareTransfer",true]]); assert.deepEqual(await c.ask({run:s.id,attempt:s.id},{run:t.id,attempt:t.id}),{ok:[s.id],gone:[],free:[t.id]});
    }),
    test("읽기전용 세션의 바깥 동작은 적지 않는다. 이어받은 뒤에 확인이 끝나지 않은 동작이 있으면 적지 않고 견주기만 한다",async()=>{
      const s=await box(mac.id), act=(call,o={})=>watch.sessionEffect(s.id,{phase:"begin",call,digest:sha("git push"),label:"git push origin 비밀",kinds:["git push"],...o}), rows=async()=>(await sql("SELECT call_id,label FROM org_execution_effect WHERE run_ref=$1 ORDER BY op",[s.id])).rows.map(r=>[r.call_id,r.label]);
      assert.deepEqual(await act("c1",{quiet:true}),{go:true}); assert.deepEqual(await rows(),[]); assert.deepEqual(await act("c2"),{go:true}); assert.deepEqual(await rows(),[["c2","git push origin 비밀"]]);
      // 끊기기 전의 동작이 되었다고 하자. 훅이 알린 것이든 서버가 아는 것이든 되풀이를 막고, 확인했다고 하면 보낸다.
      await sql("UPDATE org_execution_effect SET replay_of='m',attempt='앞 시도' WHERE run_ref=$1",[s.id]); assert.equal((await act("c3",{quiet:true})).go,false); await row(s.id,"read_only",true); assert.equal((await act("c4")).go,false); assert.deepEqual(await act("c5",{checked:true}),{go:true});
      assert.deepEqual(await rows(),[["c2","git push origin 비밀"]]); assert.deepEqual(await act("c6"),{go:true},"확인이 끝났으면 묻지 않는다"); assert.equal((await rows()).length,1);
    }),
    test("중앙의 세션도 훅의 읽기전용을 듣고, 풀렸다고 하면 바로 푼다",async()=>{
      const s=await box(null,{recorded:false}), a=await boxes.resolve(s.id); await sql("INSERT INTO org_execution_transfer(move_id,run_ref,from_attempt,to_attempt,stage,payload) VALUES ($1,$2,$3,'다음','aborted',$4::jsonb)",[randomUUID(),s.id,a.attempt,JSON.stringify({id:"m",stage:"aborted",from:a,to:{...a,attempt:"다음"},request:{tools:[]},created:Date.now()})]);
      await watch.onPhase(s.id,busy({quiet:true})); assert.equal(await boxes.resolve(s.id),null); await watch.onPhase(s.id,busy()); assert.ok(await boxes.resolve(s.id));
    }),
    test("중앙에서 할 수 없는 세션은 맡기지 않는다",async()=>{
      const s=await box(pc.id); await row(s.id,"subpath","다른 폴더"); await watch.onPhase(s.id,busy()); assert.equal(await leaseOf(s.id),null); await row(s.id,"subpath",folder); await watch.onPhase(s.id,busy()); assert.ok(await leaseOf(s.id));
      // 옮기고 난 자리의 임대는 평소에도 두는 세션이면 남긴다. 기록은 대화와 함께 새 자리의 것이 되어 있다.
      const a=await boxes.resolve(s.id); await watch.letGo(a); assert.ok(await leaseOf(s.id)); await row(s.id,"read_only",true); await watch.letGo(a); assert.equal(await leaseOf(s.id),null);
    }),
  ]);
} catch (e) { failed++; console.error("not ok",e); }
finally { for (const s of sockets) s.terminate(); await wait(200); await clean().catch(e=>console.error(e.message)); if (hook) await sql("DELETE FROM org_hook WHERE id='session-log-capture'"); server.close(); await itemsPool.end(); }
process.exit(failed ? 1 : 0);
