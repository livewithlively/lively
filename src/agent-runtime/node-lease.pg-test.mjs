// #6706. 사람의 컴퓨터가 맡은 세션. 가짜 노드를 실제 접속 경로로 붙여, 언제 맡기고 언제 거두며 갱신을 청하면 무엇이라 답하는지 본다. 실제 Postgres를 쓴다.
import assert from "node:assert/strict"; import { createServer } from "node:http"; import { createHash, randomUUID } from "node:crypto"; import { once } from "node:events"; import { WebSocket } from "ws";
if (!process.env.ITEMS_DATABASE_URL) throw Error("ITEMS_DATABASE_URL 필요");
process.env.ANTHROPIC_API_KEY??="시험"; // 중앙에 AI 로그인이 있다
process.env.PUBLIC_URL??="http://127.0.0.1:1"; // 노드가 폴더를 올릴 주소. 가짜 노드는 올리지 않는다
const D=new URL("../../dist",import.meta.url).href, [{itemsPool},{setupNodeUpgrade,nodeOnline,nodeSupports},{NODE_OPS,NODE_WS_PATH,PROTO_VER},watch,{boxes,deliverQueued,quieted},{grantLease,leaseOf,revokeLease},{appendSessionLog},{requestTransfer,takeOver},{trashMarkedIds,trashSessions},{beginFiles,openTicket,saveManifest},{carryOutbox,enqueuePrompt}]=
  await Promise.all(["/db/client.js","/node/registry.js","/node/protocol.js","/agent-runtime/execution-watch.js","/agent-runtime/box-live.js","/agent-runtime/execution-lease.js","/v6/session-log-store.js","/agent-runtime/transfer-control.js","/sessions/session-trash.js","/agent-runtime/transfer-files.js","/sessions/session-outbox.js"].map(f=>import(D+f)));
const { registerGatewayCapabilities } = await import(D + "/sessions/gateway-capabilities.js");
registerGatewayCapabilities({
  trackedSession: {
    at: watch.trackedAt,
    movedTo: watch.movedTo,
    leaving: watch.leaving,
    lost: watch.promptForLost,
    deliver: (id, node) => deliverQueued(id, { kind: "node", id: node }),
  },
});

const P="nlease-"+process.pid, sql=(s,a=[])=>itemsPool.query(s,a), wait=ms=>new Promise(f=>setTimeout(f,ms)), sha=s=>createHash("sha256").update(s).digest("hex"), folder="project/"+P;
const until=async(what,ok,ms=8_000)=>{ for (const end=Date.now()+ms;;await wait(50)) { const v=await ok(); if (v) return v; if (Date.now()>end) throw Error("오지 않는 상태: "+what); } };
const clean=async()=>{ for (const t of ["org_execution_lease","org_execution_transfer","org_execution_confirm","org_execution_effect"]) await sql(`DELETE FROM ${t} WHERE run_ref LIKE $1`,["box-"+P+"%"]);
  for (const t of ["session_log_chunk","session_log","session"]) await sql(`DELETE FROM ${t} WHERE node_id LIKE $1`,[P+"%"]); await sql("DELETE FROM org_session_outbox WHERE session_id LIKE $1",["box-"+P+"%"]); await sql("DELETE FROM org_session_state WHERE owner=$1",[P]); await sql("DELETE FROM org_session_trash WHERE owner=$1",[P]);
  await sql("DELETE FROM org_node WHERE owner_member=$1",[P]); await sql("DELETE FROM auth_token WHERE user_id=$1",[P]); await sql("DELETE FROM project WHERE folder=$1",[folder]); await sql("DELETE FROM org_member WHERE id=$1",[P]); };
const server=createServer(), sockets=[]; setupNodeUpgrade(server); server.listen(0,"127.0.0.1"); await once(server,"listening"); watch.bindExecution();
/** 그 컴퓨터. said에 자리의 답을 적는다. 적지 않은 것은 표식을 볼 줄 아는 새 판이 평소에 하는 답이다. 갱신은 ask로 청하고 답을 받는다. */
const usual={observe:{state:"running"},adopt:{ok:true,marked:false},reserve:a=>({ok:true,reservation:{id:"rs-"+a.attempt,attempt:a.attempt,expiresAt:Date.now()+60_000,cpus:0,memMb:0,requestMb:1}}),release:{ok:true},resume:{ok:true},
  prepareTransfer:a=>({ok:true,marked:false,checkpointId:"c",conversation:a.conversation,transcript:{bytes:1e12,sha256:sha("")},side:{digest:sha(""),files:[]},runningJobs:0,unknownWrites:0,conflicted:false})}; // 너무 길어 담지는 않는다
async function computer(name) {
  const id=P+name, token="lvk_"+randomUUID().replaceAll("-",""), c={id,said:{},heard:[],told:[],dead:new Set(),answers:new Map()};
  await sql("INSERT INTO auth_token(token_hash,user_id,label,scopes) VALUES ($1,$2,$3,'[]')",[sha(token),P,"node:"+id]); await sql("INSERT INTO org_node(id,name,owner_member,token_hash) VALUES ($1,$1,$2,$3)",[id,P,sha(token)]);
  const ws=new WebSocket(`ws://127.0.0.1:${server.address().port}${NODE_WS_PATH}`,{headers:{authorization:"Bearer "+token}}); sockets.push(ws);
  ws.on("message",raw=>{ const m=JSON.parse(String(raw)); if (m.t==="leased") c.answers.get(m.at)?.(m); if (m.t!=="req") return;
    if (m.op!=="exec") { if (m.args?.text) c.told.push([m.args.id,m.args.text]); return ws.send(JSON.stringify({t:"res",id:m.id,ok:true,data:m.op==="gone" ? c.dead.has(m.args.id) : {}})); } // 세션은 떠 있다. 꺼 둔 것은 dead에 넣는다
    if (m.args.op!=="capabilities") c.heard.push(m.args); // 다른 시험이 옮길 곳을 고를 때 모든 컴퓨터에 여유를 묻는다
    const v=c.said[m.args.op] ?? usual[m.args.op], said=typeof v==="function" ? v(m.args) : v; if (said!==null) ws.send(JSON.stringify({t:"res",id:m.id,ok:true,data:{at:Date.now(),...said}})); }); // null이면 답하지 않는다
  await once(ws,"open"); ws.send(JSON.stringify({t:"hello",ver:PROTO_VER,caps:[...NODE_OPS],harnesses:["claude"],platform:"darwin"})); await until("붙음",()=>nodeSupports(id,"exec"));
  let at=Date.now(); c.ask=(...seats)=>new Promise(f=>{ const n=++at; c.answers.set(n,m=>f(Object.fromEntries(["ok","gone","free"].map(k=>[k,[...m[k]].sort()])))); ws.send(JSON.stringify({t:"lease",at:n,seats})); }); c.ops=()=>c.heard.splice(0).map(a=>a.op); c.close=()=>ws.terminate(); return c;
}
const idle=(o={})=>({phase:"idle",bg:0,wake:0,cron:0,harness:"claude",...o}), busy=(o={})=>idle({phase:"busy",...o}), row=(id,k,v)=>sql(`UPDATE org_session_state SET ${k}=$2 WHERE id=$1`,[id,v]);
const say=(node,conv)=>appendSessionLog({nodeId:node,sessionId:conv,atOffset:0,data:Buffer.from('{"type":"user"}\n'),harness:"claude",owner:P});
let n=0; const box=async(node,o={})=>{ const id=`box-${P}-${++n}`, conv=randomUUID(); await sql("INSERT INTO org_session_state(id,owner,harness,node_id,claude_session_id,root_key,subpath) VALUES ($1,$2,'claude',$3,$4,'shared',$5)",[id,P,node,conv,folder]); if (o.recorded!==false) await say(node,conv); return {id,conv}; };
const at=(node,attempt)=>({place:{kind:"node",id:node},attempt}), moved=(from,to)=>sql("INSERT INTO org_execution_transfer(move_id,run_ref,from_attempt,to_attempt,stage,payload) VALUES ($1,$2,$3,$4,'running',$5::jsonb)",
  [randomUUID(),from.run,from.attempt,to.attempt,JSON.stringify({id:"m",stage:"running",from,to,request:{tools:[]},created:Date.now()})]);
const choose=async s=>assert.equal((await requestTransfer(s.id,undefined,P,{reason:"r",remaining:"이어서",tools:[],chosen:true,destination:{kind:"node",id:P+"-pc"}})).status,"reserved");
/** 중앙에 저장한 적이 있다. */
const kept=s=>sql("INSERT INTO org_execution_confirm(run_ref,attempt,checkpoint) VALUES ($1,$1,$2::jsonb)",[s.id,JSON.stringify({id:"확정",seal:{bytes:1}})]);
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
      const [b,d]=[randomUUID(),randomUUID()]; await row(s.id,"claude_session_id",b); c.said={prepareTransfer:{ok:false,code:"unmeasurable",reason:"no-transcript"}}; await watch.onPhase(s.id,busy()); assert.equal((await leaseOf(s.id)).state.talk,s.conv,"아직 재지 못했다"); c.said={}; c.heard.length=0; await sql("UPDATE org_execution_lease SET state=state||'{\"stopMark\":999999,\"dropped\":[1]}' WHERE run_ref=$1",[s.id]);
      await watch.onPhase(s.id,busy()); assert.deepEqual(c.heard.map(a=>[a.op,a.conversation,a.peek]),[["prepareTransfer",b,true]]); const now=(await leaseOf(s.id)).state; assert.deepEqual([now.talk,now.stopMark,now.dropped],[b,null,null],"멈춘 자국은 앞 대화의 것이다");
      await row(s.id,"claude_session_id",d); c.said={prepareTransfer:{ok:false,code:"unmeasurable",reason:"not-kept"}}; await watch.onPhase(s.id,busy()); assert.equal(await leaseOf(s.id),null);
    }),
    test("옛 판이 맡아 둔 임대는 거두지 않고 지금 대화를 알린다. 꺼 둔 대화면 거둔다",async()=>{
      const c=await computer("-blind"), [s,t]=[await box(c.id),await box(c.id)]; for (const x of [s,t]) assert.equal(await grantLease(itemsPool,{run:x.id,...at(c.id,x.id)}),true); c.said={prepareTransfer:a=>a.conversation===t.conv ? {ok:false,code:"unmeasurable",reason:"not-kept"} : usual.prepareTransfer(a)};
      assert.deepEqual(await c.ask({run:s.id,attempt:s.id,blind:true},{run:t.id,attempt:t.id,blind:true}),{ok:[s.id,t.id].sort(),gone:[],free:[]}); await until("알림",async()=>(await leaseOf(s.id))?.state.talk===s.conv); await until("거둠",async()=>!await leaseOf(t.id));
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
    test("답을 멈춘 뒤에는 다음 말을 기다리지 않고 옮긴다. 켜 둔 작업이 있는지는 그 컴퓨터가 답하고, 예약해 둔 일이 있으면 기다린다",async()=>{
      const c=await computer("-stop"), line=(type,text)=>JSON.stringify({type,message:{role:type,content:[{type:"text",text}]}})+"\n", asked=line("user","긴 일"), cut=asked+line("user","[Request interrupted by user]"), text=new Map();
      c.said={read:a=>{ const b=Buffer.from(text.get(a.session)); return {size:b.length,data:b.subarray(a.offset,a.offset+a.len).toString("base64")}; },prepareTransfer:a=>a.peek===false ? {ok:false,code:"busy",reason:"jobs",jobs:["node dev.js"]} : usual.prepareTransfer(a)};
      const left=s=>c.heard.filter(a=>a.session===s.id && a.op==="prepareTransfer" && a.peek===false).length, held=async s=>(await sql("SELECT note->'held'->>'code' AS h FROM org_execution_transfer WHERE run_ref=$1 ORDER BY id DESC LIMIT 1",[s.id])).rows[0]?.h;
      const go=async(now,before,chosen=true)=>{ const s=await box(c.id); text.set(s.id,now); if (before) await watch.onPhase(s.id,before); await watch.onPhase(s.id,busy()); assert.equal((await requestTransfer(s.id,undefined,P,{reason:"r",remaining:"이어서",tools:[],...(chosen ? {chosen,destination:{kind:"node",id:pc.id}} : {destination:{kind:"central"}})})).status,"reserved"); return s; };
      await Promise.all([
        (async()=>{ const s=await go(asked); await wait(2_600); assert.equal(left(s),0,"도는 턴이다"); text.set(s.id,cut); await watch.stopPressed(s.id); await until("떠나려고 잼",()=>left(s),2_000); await until("까닭",async()=>await held(s)==="jobs",3_000); })(),
        (async()=>{ const s=await go(cut); await until("멈춘 다음에 고른 것도 떠나려고 잼",()=>left(s),4_000); })(),
        (async()=>{ const s=await go(cut,idle({cron:1})); await wait(4_000); assert.equal(left(s),0,"옮기면 예약해 둔 일이 사라진다"); })(),
        (async()=>{ const s=await go(cut,null,false); await watch.stopPressed(s.id); await wait(2_500); assert.equal(left(s),0,"AI가 스스로 청한 이동이다. 떠나면 새 자리에서 멈춘 일을 이어서 한다"); })(),
        (async()=>{ const s=await go(cut+line("assistant","이어서 하는 중")); await wait(4_000); assert.equal(left(s),0,"멈춘 뒤 다시 일하고 있다"); })(),
        // 멈춘 턴을 확정한 다음에 골랐다. 확정한 곳부터만 읽으면 멈춘 자국이 보이지 않는다.
        (async()=>{ const s=await box(c.id); text.set(s.id,cut); await watch.onPhase(s.id,busy()); await sql("INSERT INTO org_execution_confirm(run_ref,attempt,checkpoint) VALUES ($1,$1,$2::jsonb)",[s.id,JSON.stringify({id:"확정",seal:{bytes:Buffer.byteLength(cut)}})]);
          await choose(s); await until("확정한 뒤에 고른 것도 떠나려고 잼",()=>left(s),4_000); })(),
        // 임대가 없는 세션도 예약해 둔 일이 있으면 기다린다.
        (async()=>{ const s=await box(c.id); text.set(s.id,cut); await row(s.id,"subpath",folder+"/.."); await watch.onPhase(s.id,idle({cron:1})); await watch.onPhase(s.id,busy()); assert.equal(await leaseOf(s.id),null); await row(s.id,"subpath",folder); await choose(s); await wait(3_000); assert.equal(left(s),0,"임대가 없어도 예약을 안다"); })(),
      ]);
    }),
    test("사람이 컴퓨터를 고르는 동안에는 쉬는 세션의 옛 자리로 말을 보내지도, 거기서 되살리지도 않는다. 고르기가 거절되면 기다리던 말을 옛 자리에 전한다",async()=>{
      const c=await computer("-pick"), at=async s=>[await watch.trackedAt(s.id),await watch.restoreGate(s.id,0)], here=[{node:c.id},"go"], shut=["moving","moving"], put=(s,t)=>sql("INSERT INTO org_session_outbox(session_id,seq,text) VALUES ($1,(SELECT COALESCE(MAX(seq),0)+1 FROM org_session_outbox WHERE session_id=$1),$2)",[s.id,t]), told=s=>c.told.filter(([id])=>id===s.id).map(([,t])=>t);
      const pick = (session, owner = P) => {
        const work = Promise.withResolvers();
        let started = false;
        const done = watch.whilePicking(session.id, owner, () => {
          started = true;
          return work.promise;
        }).then((value) => [value], (error) => error.message);
        return { ok: work.resolve, no: work.reject, started: () => started, done };
      };
      const rest=async(o={})=>{ const s=await box(c.id); await watch.onPhase(s.id,busy()); await watch.onPhase(s.id,idle(o)); assert.deepEqual(await at(s),here); return s; };
      // 답이 끝나 쉬는 세션. 거절되면(그 컴퓨터가 받을 수 없다) 고르는 동안 온 말은 옛 자리에서 처리한다.
      const closed=s=>until("막음",async()=>(await at(s)).every(v=>v==="moving")), s=await rest(), p=pick(s); await closed(s); await wait(400); assert.deepEqual(await at(s),shut,"쉬는 세션이라 풀지 않는다"); await put(s,"고르는 중에 보낸 말"); await wait(300); assert.deepEqual(told(s),[]); p.no(Error("받을 수 없다")); assert.equal(await p.done,"받을 수 없다"); assert.deepEqual(await at(s),here); await until("거절된 뒤 전함",()=>told(s).length); assert.deepEqual(told(s),["고르는 중에 보낸 말"]);
      // 회수돼 꺼져 있는 세션과, 켜 둔 서버만 남은 세션도 같다. 겹쳐 골랐으면 마지막 것이 끝날 때까지 막는다.
      const off=await box(c.id), serving=await rest({bg:1,waits:false}); await watch.onPhase(off.id,busy()); c.dead.add(off.id); const [a,b,d]=[pick(off),pick(off),pick(serving)]; await closed(off); await closed(serving); await put(off,"꺼진 세션에 보낸 말"); await wait(400); assert.deepEqual([await at(off),await at(serving)],[shut,shut]); a.ok(1); assert.deepEqual(await a.done,[1]); assert.deepEqual(await at(off),shut); b.ok(2); d.ok(3); assert.deepEqual([await b.done,await d.done],[[2],[3]]); assert.deepEqual([await at(off),await at(serving)],[here,here]);
      // 바꾸지 못하고 끝났는데 세션이 꺼져 있다. 거기로 보내면 갔는지 모르는 말로 남으므로 줄에 둔다. 새 번호로 다시 열면 그리로 넘겨 그 컴퓨터에 전한다.
      const line=async x=>(await sql("SELECT text,status,last_error AS why FROM org_session_outbox WHERE session_id=$1",[x.id])).rows; assert.deepEqual(await line(off),[{text:"꺼진 세션에 보낸 말",status:"queued",why:"session-gone-restorable"}]); assert.deepEqual(told(off),[]);
      const again=await box(c.id); let woke; assert.equal(await carryOutbox(off.id,again.id,x=>{ woke=deliverQueued(x,{kind:"node",id:c.id}); }),1); await woke; assert.deepEqual([told(again),(await line(again))[0].status,await line(off)],[["꺼진 세션에 보낸 말"],"delivered",[]]);
      // 답하는 중이면 곧바로 푼다. 그 말은 지금 도는 턴의 자리로 간다. 예약해 둔 일이나 백그라운드 작업이 남은 세션도 바로 떠나지 못하니 같다.
      for (const phase of [busy(), idle({ cron: 1 }), idle({ bg: 1 })]) {
        const session = await box(c.id);
        await watch.onPhase(session.id, busy());
        await watch.onPhase(session.id, phase);
        const selection = pick(session);
        await until("고르기 시작", selection.started);
        // 옛 자리의 입력이 먼저 풀렸으면, 새로 저장한 말은 실제 보내기 경로가 배달을 깨운다.
        await enqueuePrompt(session.id, "도는 중에 보낸 말");
        await until("고르는 중에 전함", () => told(session).length);
        assert.deepEqual(await at(session), here);
        selection.ok(1);
        assert.deepEqual(await selection.done, [1]);
        assert.deepEqual(told(session), ["도는 중에 보낸 말"]);
      }
      // 남의 세션을 골라도 그 사람의 입력은 막히지 않는다.
      const mine=await rest(), other=pick(mine,"남"); await wait(200); assert.deepEqual(await at(mine),here); other.ok(1); assert.deepEqual(await other.done,[1]);
    }),
    test("답이 끝난 세션을 골랐는데 남은 일이 있으면 까닭을 알리고, 다시 답하기 시작하면 지운다. 켜 둔 서버만 남았으면 다음 턴을 기다리지 않고 떠나 본다",async()=>{
      const c=await computer("-left"), left=s=>c.heard.filter(a=>a.session===s.id && a.op==="prepareTransfer" && a.peek===false).length, held=async s=>(await sql("SELECT note->'held' AS h FROM org_execution_transfer WHERE run_ref=$1 ORDER BY id DESC LIMIT 1",[s.id])).rows[0]?.h ?? null;
      c.said={prepareTransfer:a=>a.peek===false ? {ok:false,code:"busy",reason:"jobs",jobs:["node dev.js"]} : usual.prepareTransfer(a)};
      const go=async(o,later)=>{ const s=await box(c.id); await watch.onPhase(s.id,busy()); if (!later) await watch.onPhase(s.id,idle(o)); await choose(s); if (later) await watch.onPhase(s.id,idle(o)); return s; };
      await Promise.all([
        (async()=>{ const s=await go({cron:1}); await until("예약",async()=>(await held(s))?.code==="booked"); await watch.onPhase(s.id,busy()); await until("다시 답하는 중",async()=>await held(s)===null,12_000); assert.equal(left(s),0); })(),
        (async()=>{ const s=await go({bg:2}); await until("작업",async()=>(await held(s))?.code==="jobs"); await wait(1_000); assert.equal(left(s),0,"끝나기를 기다리는 작업이다"); })(),
        ...[false,true].map(async later=>{ const s=await go({bg:1,waits:false},later); await until("떠나려고 잼",()=>left(s)); await until("그 컴퓨터가 답한 까닭",async()=>(await held(s))?.detail?.jobs?.[0]==="node dev.js"); }),
      ]);
    }),
    test("멈춘 뒤에 보낸 말이 아직 원문에 없으면 떠나지 않는다. 떠나면 그 말은 어디서도 돌지 않는다",async()=>{
      const c=await computer("-flight"), line=(type,t)=>JSON.stringify({type,message:{role:type,content:[{type:"text",text:t}]}})+"\n", cut=line("user","긴 일")+line("user","[Request interrupted by user]"), text=new Map(), left=s=>c.heard.filter(a=>a.session===s.id && a.op==="prepareTransfer" && a.peek===false).length;
      c.said={read:a=>{ const b=Buffer.from(text.get(a.session)); return {size:b.length,data:b.subarray(a.offset,a.offset+a.len).toString("base64")}; },prepareTransfer:a=>a.peek===false ? {ok:false,code:"busy",reason:"jobs",jobs:["x"]} : usual.prepareTransfer(a)};
      const sent=(s,t,ago=0)=>sql("INSERT INTO org_session_outbox(session_id,seq,text,status,delivered_at) VALUES ($1,(SELECT COALESCE(MAX(seq),0)+1 FROM org_session_outbox WHERE session_id=$1),$2,'delivered',now()-make_interval(secs=>$3))",[s.id,t,ago]), typed=(s,t,ago=0)=>sql("UPDATE org_session_state SET last_prompt=$2,last_prompt_at=now()-make_interval(secs=>$3) WHERE id=$1",[s.id,t,ago]);
      const long=line("user","긴 일")+line("assistant","가".repeat(100*1024))+line("user","[Request interrupted by user]");
      const at=async(before,after,said=cut)=>{ const s=await box(c.id); text.set(s.id,said); await watch.onPhase(s.id,busy()); await before?.(s); if (after) { await watch.stopPressed(s.id); await after(s); } await choose(s); return s; };
      const stays=async(why,s)=>{ await wait(3_000); assert.equal(left(s),0,why); }, goes=(why,s)=>until(why,()=>left(s),4_000);
      await Promise.all([
        at(async s=>{ await sent(s,"긴 일",20); await typed(s,"긴  일",20); }).then(s=>goes("멈춘 말만 있다",s)), at(s=>sent(s,"새 말")).then(s=>stays("화면에서 새 말을 보냈다",s)), at(s=>typed(s,"터미널에 친 새 말")).then(s=>stays("터미널에 새 말을 쳤다",s)),
        at(s=>sent(s,"긴 일",20),s=>sent(s,"긴 일")).then(s=>stays("멈춘 말과 같은 글을 다시 보냈다",s)), at(s=>typed(s,"긴 일",20),s=>typed(s,"긴 일")).then(s=>stays("멈춘 말과 같은 글을 터미널에 다시 쳤다",s)), at(async s=>{ await sent(s,"그림과 함께 보낸 말",300); await typed(s,"오래전 말",300); }).then(s=>goes("오래전 말은 원문에 다르게 적혔어도 기다리지 않는다",s)),
        at(s=>typed(s,"긴 일",20),null,long).then(s=>goes("멈춘 턴이 길어 보낸 말이 원문의 끝자락에 없다",s)), at(s=>typed(s,"새 말"),null,long).then(s=>stays("긴 턴을 멈춘 뒤 새 말을 쳤다",s)),
      ]);
    }),
    test("바깥에 쓰는 명령이 도는 중에 멈추면 그 명령만 끝난 것으로 적고 떠난다. 백그라운드로 띄운 것은 끝을 모른다",async()=>{
      const c=await computer("-cut"), row1=x=>JSON.stringify(x)+"\n", said=t=>row1({type:"user",message:{role:"user",content:[{type:"text",text:t}]}}), got=(id,content)=>row1({type:"user",message:{role:"user",content:[{type:"tool_result",tool_use_id:id,content}]}}), left=s=>c.heard.filter(a=>a.session===s.id && a.op==="prepareTransfer" && a.peek===false).length;
      const text=said("올려 줘")+got("bg","Command running in background with ID: b1")+got("fg","The user doesn't want to proceed with this tool use. The tool use was rejected (eg.")+said("[Request interrupted by user for tool use]");
      c.said={read:a=>{ const b=Buffer.from(text); return {size:b.length,data:b.subarray(a.offset,a.offset+a.len).toString("base64")}; },prepareTransfer:a=>a.peek===false ? {ok:false,code:"busy",reason:"jobs",jobs:["x"]} : usual.prepareTransfer(a)};
      const s=await box(c.id); await watch.onPhase(s.id,busy()); for (const id of ["bg","fg"]) assert.equal((await watch.sessionEffect(s.id,{phase:"begin",call:id,digest:sha(id),label:id})).go,true); await choose(s); await until("떠나려고 잼",()=>left(s),4_000);
      assert.deepEqual((await sql("SELECT call_id,done_at IS NOT NULL AS done FROM org_execution_effect WHERE run_ref=$1 ORDER BY call_id",[s.id])).rows.map(r=>[r.call_id,r.done]),[["bg",false],["fg",true]]);
    }),
    test("맡아 두지 않은 세션도 턴이 끝나면 끝을 알리지 못한 바깥 동작을 닫는다. 남으면 그 세션은 옮길 수 없다",async()=>{
      const s=await box(pc.id); await row(s.id,"subpath","다른 폴더"); await watch.onPhase(s.id,busy()); assert.equal(await leaseOf(s.id),null); assert.equal((await watch.sessionEffect(s.id,{phase:"begin",call:"c1",digest:sha("c1"),label:"c1"})).go,true);
      const open=async()=>Number((await sql("SELECT count(*) AS n FROM org_execution_effect WHERE run_ref=$1 AND done_at IS NULL",[s.id])).rows[0].n); assert.equal(await open(),1); await watch.onPhase(s.id,idle({bg:1})); assert.equal(await open(),1,"맡긴 작업이 남아 있으면 모른다"); await watch.onPhase(s.id,idle()); assert.equal(await open(),0);
    }),
    test("휴지통에 버린 세션은 하던 일이 있어도 끊겼다고 중앙이 되살리지 않는다. 사람이 컴퓨터를 고르면 꺼내고, 고른 다음에 버린 것과 AI가 청한 이동은 꺼내지 않는다",async()=>{
      const c=await computer("-bin"), marks=async s=>(await trashMarkedIds(P,[s.id,s.conv])).length, toss=s=>trashSessions(P,[s.id,s.conv]), working=async(o={})=>{ const s=await box(c.id); await watch.onPhase(s.id,busy()); if (o.toss) await toss(s); return s; };
      const cut=async s=>{ await sql("UPDATE org_execution_lease SET lease_until=now()-interval '5 minutes' WHERE run_ref=$1",[s.id]); return takeOver(await leaseOf(s.id)); }, [left,tossed]=[await working(),await working({toss:true})];
      assert.deepEqual([await cut(left),await cut(tossed)],["unconfirmed","idle"],"버리지 않은 것은 이어받을 지점을 찾는 데까지 간다"); assert.equal(await marks(tossed),2);
      const ai=await working({toss:true}), need={reason:"r",remaining:"이어서",tools:[],destination:{kind:"central"}}; assert.equal((await requestTransfer(ai.id,undefined,P,need)).status,"reserved"); assert.equal(await marks(ai),2,"AI가 청했다");
      const mine=await working({toss:true}); await choose(mine); assert.equal(await marks(mine),0); await toss(mine); await wait(300); assert.equal(await marks(mine),2,"고른 다음에 버렸다"); await choose(mine); assert.equal(await marks(mine),0,"같은 것을 다시 골랐다");
      // 꺼진 컴퓨터의 세션. 사람이 컴퓨터를 골랐을 때만 꺼낸다. 말은 예약된 일이 보낸 것일 수도 있다.
      const [spoke,chose]=[await working({toss:true}),await working({toss:true})]; for (const s of [spoke,chose]) await kept(s);
      c.close(); await until("끊김",()=>!nodeOnline(c.id)); assert.equal(await watch.promptForLost(spoke.id),"soon"); await choose(chose); assert.deepEqual([await marks(spoke),await marks(chose)],[2,0]);
    }),
    test("답을 하던 도중 도구가 끝난 자리에서 저장을 맡으면 곧바로 답하고, 저장하는 동안 다음 도구를 붙들어 둔다. 1분 안에 또 부탁하면 남은 때를 답한다",async()=>{
      const c=await computer("-half"), row1=(conv,type,content)=>JSON.stringify({type,sessionId:conv,message:{role:type,content}})+"\n", ask=conv=>row1(conv,"user",[{type:"text",text:"긴 일"}]), use=(conv,id)=>row1(conv,"assistant",[{type:"tool_use",id,name:"Bash",input:{}}]), used=(conv,id)=>row1(conv,"user",[{type:"tool_result",tool_use_id:id,content:"끝"}]), text=new Map();
      const of=a=>Buffer.from(text.get(a.session)).subarray(0,a.upto ?? Infinity), acts=[]; let packing=false, good=false, mute=false;
      c.said={read:a=>{ const b=of({session:a.session}); return {size:b.length,data:b.subarray(a.offset,a.offset+a.len).toString("base64")}; },
        prepareTransfer:a=>mute && a.upto ? null : {...usual.prepareTransfer(a),transcript:{bytes:of(a).length,sha256:sha(of(a))}},
        files:a=>{ acts.push([a.session,a.action]); if (good) { packing=true; const t=a.headers["x-lively-transfer"], v={v:1,digest:sha("폴더"),files:[],dirs:[],repos:[],skipped:[]}; void beginFiles(t,"root-"+P).then(async()=>saveManifest(await openTicket(t,"push"),v)).finally(()=>{ packing=false; }); } return {state:"running",waitMs:50}; },
        filesStatus:()=>packing ? {state:"running",waitMs:50} : {state:"done",result:good ? {ok:true,digest:sha("폴더")} : {ok:false,code:"root-repo"}}};
      const hook=(s,b)=>watch.sessionEffect(s.id,b), point=(s,call="t1",o={})=>hook(s,{phase:"point",call,...o}), noted=async s=>(await leaseOf(s.id))?.state ?? {}, saved=async s=>(await sql("SELECT checkpoint->'seal' AS seal FROM org_execution_confirm WHERE run_ref=$1 ORDER BY id DESC LIMIT 1",[s.id])).rows[0]?.seal;
      const start=async(o={})=>{ const s=await box(c.id,{recorded:false,...o}); text.set(s.id,ask(s.conv)+use(s.conv,"t1")); await watch.onPhase(s.id,busy()); return s; }, up=(s,t)=>appendSessionLog({nodeId:c.id,sessionId:s.conv,atOffset:0,data:Buffer.from(t),harness:"claude",owner:P});
      // 새 세션의 첫 턴. 아직 올라온 기록이 없으면 기록 훅부터 돌리게 한다. 올라오면 임대를 두고 저장한다.
      const s=await start(); assert.equal(await leaseOf(s.id),null); assert.deepEqual(await point(s),{go:true,wait:0,record:"session-log-capture"}); assert.equal(await leaseOf(s.id),null,"기록하는 세션인지 모르는 동안에는 맡지 않는다");
      await up(s,text.get(s.id)); packing=true; assert.deepEqual(await point(s),{go:true,saving:true}); text.set(s.id,text.get(s.id)+used(s.conv,"t1")); await until("담기 시작",()=>acts.some(([id])=>id===s.id));
      const l=await leaseOf(s.id); assert.deepEqual([l.node,l.state.phase,l.state.settled],[c.id,"busy",false]); let started=false; const next=hook(s,{phase:"hold",after:"t1"}).then(r=>{ started=true; return r; }); assert.deepEqual(await point(s,"t9"),{go:true,saving:true},"한 번에 하나만 저장한다"); await wait(400); assert.equal(started,false,"다음 도구는 기다린다"); packing=false; assert.deepEqual(await next,{go:true}); assert.deepEqual(await hook(s,{phase:"hold",after:"t1"}),{go:true});
      // 폴더를 담지 못하는 까닭이면 1분 뒤에 다시 해 본다. 화면에는 턴이 끝났을 때의 것만 알린다.
      const again=await point(s,"t2"); assert.ok(again.wait>40_000 && again.wait<=60_000,JSON.stringify(again)); assert.equal((await noted(s)).confirmHeld,undefined); assert.equal(await saved(s),undefined);
      // 저장되면 그때부터 1분을 센다.
      const ok=async(o={})=>{ const x=await start(o); await up(x,text.get(x.id)); text.set(x.id,text.get(x.id)+used(x.conv,"t1")); return x; }, x=await ok(); await row(x.id,"subpath",""); await itemsPool.query("UPDATE org_session_state SET root_key='personal' WHERE id=$1",[x.id]); assert.ok((await point(x)).wait>=600_000-1,"프로젝트 밖의 세션은 이어받을 수 없다"); assert.equal(await leaseOf(x.id),null);
      assert.ok((await point(await box(null,{recorded:false}))).wait>=3_600_000-1,"중앙의 세션은 저장할 것이 없다"); const y=await ok(); await watch.onPhase(y.id,busy({quiet:true})); assert.ok((await point(y)).wait>=3_600_000-1,"읽기전용"); assert.ok((await point(y,"t1",{quiet:true})).wait>0); assert.equal(await leaseOf(y.id),null);
      // 저장했으면 그 자리와 때를 적고, 그 앞의 일(멈춘 자국, 확정하지 못한 턴)은 잊는다.
      const k=await ok(); good=true; await watch.onPhase(k.id,busy()); await sql("UPDATE org_execution_lease SET state=state||'{\"stopMark\":5,\"missed\":3,\"dropped\":[1]}' WHERE run_ref=$1",[k.id]); await point(k); const from=Date.now(); await until("저장",()=>saved(k),12_000); await until("적음",async()=>(await noted(k)).confirmedAt>=from-1_000); good=false;
      const n=await noted(k), seal=await saved(k); assert.deepEqual([seal.halfway,seal.bytes,n.stopMark,n.missed,n.dropped,n.phase],[true,Buffer.byteLength(text.get(k.id)),null,0,null,"busy"]); const w=await point(k,"t2"); assert.ok(w.wait>50_000 && w.wait<=60_000,JSON.stringify(w));
      // 저장하는 사이 사람이 멈췄으면 그 자국은 남긴다. 저장한 데보다 뒤의 일이다.
      const v=await ok(); good=true; await watch.onPhase(v.id,busy()); const mark=Buffer.byteLength(text.get(v.id))+10; await sql("UPDATE org_execution_lease SET state=state||$2::jsonb WHERE run_ref=$1",[v.id,JSON.stringify({stopMark:mark,dropped:[7]})]); await point(v); await until("저장",()=>saved(v),12_000); await until("적음",async()=>(await noted(v)).missed===0); good=false; assert.deepEqual([(await noted(v)).stopMark,(await noted(v)).dropped],[mark,[7]]);
      // 다음 도구가 먼저 시작했으면 뒤늦게 닿은 부탁은 받지 않는다. 충분히 기다린 도구가 거두면 하던 저장을 버린다.
      const u=await ok(), begun=x=>acts.filter(([id])=>id===x.id).length; assert.deepEqual(await hook(u,{phase:"hold",after:"t1"}),{go:true}); assert.deepEqual(await point(u),{go:true,wait:10_000}); await wait(300); assert.equal(begun(u),0);
      packing=true; assert.deepEqual(await point(u,"t0"),{go:true,saving:true}); text.set(u.id,text.get(u.id)+use(u.conv,"t0")+used(u.conv,"t0")); await until("담기 시작",()=>begun(u)); const at=Date.now(); await hook(u,{phase:"hold",after:"t0",quit:true}); assert.ok(Date.now()-at<500); await until("그만둠",async()=>(await point(u,"t3")).wait>10_000,3_000); assert.equal(packing,true,"그 컴퓨터가 끝나기를 기다리지 않는다"); packing=false;
      // 훅이 붙들어 두는 때보다 3초 일찍 마치지 못하면 놓아주고 버린다.
      const q=await ok(), shot=Date.now(); packing=true; assert.deepEqual(await point(q,"t1",{hold:4_000}),{go:true,saving:true}); await hook(q,{phase:"hold",after:"t1"}); const took=Date.now()-shot; assert.ok(took>=950 && took<3_000,took+"ms"); await until("그만둠",async()=>(await point(q,"t4")).wait>10_000,3_000); assert.equal(await saved(q),undefined); packing=false; assert.deepEqual(await point(q,"t5",{hold:3_000}),{go:true,wait:10_000},"남는 때가 없으면 시작하지 않는다");
      const r=await ok(), since=Date.now(); mute=true; assert.deepEqual(await point(r,"t1",{hold:4_000}),{go:true,saving:true}); await hook(r,{phase:"hold",after:"t1"}); assert.ok(Date.now()-since>=950 && Date.now()-since<3_000,"그 컴퓨터가 답하지 않아도 제때 놓아준다"); mute=false;
      // 저장하는 도중 턴이 끝나면 그 저장은 그만두고, 끝난 턴을 확정한다.
      const z=await ok(); packing=true; await point(z); await until("담기 시작",()=>begun(z)); text.set(z.id,text.get(z.id)+row1(z.conv,"assistant",[{type:"text",text:"다 했다"}])); const ended=watch.onPhase(z.id,idle()); await wait(400); assert.ok((await point(z,"t9")).wait>0,"끝난 턴에 도중의 저장이 남지 않는다");
      packing=false; good=true; const last=await until("끝난 턴의 확정",()=>saved(z),12_000); good=false; assert.deepEqual([last.halfway,last.bytes],[undefined,Buffer.byteLength(text.get(z.id))]); await ended;
    }),
    test("중앙에서 할 수 없는 세션은 맡기지 않는다",async()=>{
      const s=await box(pc.id); await row(s.id,"subpath","다른 폴더"); await watch.onPhase(s.id,busy()); assert.equal(await leaseOf(s.id),null); await row(s.id,"subpath",folder); await watch.onPhase(s.id,busy()); assert.ok(await leaseOf(s.id));
      // 옮기고 난 자리의 임대는 평소에도 두는 세션이면 남긴다. 기록은 대화와 함께 새 자리의 것이 되어 있다.
      const a=await boxes.resolve(s.id); await watch.letGo(a); assert.ok(await leaseOf(s.id)); await row(s.id,"read_only",true); await watch.letGo(a); assert.equal(await leaseOf(s.id),null);
    }),
  ]);
  // 시계를 앞으로 돌려 본다. 함께 도는 시험이 없을 때 한다.
  await test("끊긴 컴퓨터의 세션은 고르는 동안 입력을 풀지 않고, 저장된 것이 없으면 기다리지 않고 까닭을 답한다 (#6895)",async()=>{
    const c=await computer("-gone"), [none,never,saved]=[await box(c.id),await box(c.id),await box(c.id)]; for (const s of [never,saved]) await watch.onPhase(s.id,busy()); await kept(saved);
    const why=()=>Promise.all([none,never,saved].map(s=>watch.strandedThere(s.id))); assert.deepEqual(await why(),[null,null,null]); c.close(); await until("끊김",()=>!nodeOnline(c.id)); assert.deepEqual(await why(),[null,null,null],"막 끊겼다. 곧 다시 붙을 수 있다");
    const now=Date.now; Date.now=()=>now()+60_000; try { assert.deepEqual(await why(),["only-there","unconfirmed",null]); } finally { Date.now=now; }
    // 끝난 턴이 여럿 저장되지 않았으면 사람이 정하기를 기다린다. 끊긴 것을 보고 고른 이동이 있으면 그 사람은 이미 정했다.
    const late=await box(c.id,{recorded:false}); await sql("INSERT INTO org_execution_lease(run_ref,attempt,node_id,lease_until,state) VALUES ($1,$1,$2,now()+interval '1 minute','{\"phase\":\"idle\",\"settled\":true,\"missed\":2}') ON CONFLICT DO NOTHING",[late.id,c.id]); await kept(late);
    assert.equal(await watch.promptForLost(late.id),"behind"); Date.now=()=>now()+60_000; try { await choose(late); } finally { Date.now=now; } assert.equal(await watch.promptForLost(late.id),"soon");
    let end; const done=watch.whilePicking(saved.id,P,()=>new Promise(f=>{ end=f; })); await wait(400); assert.equal(await watch.trackedAt(saved.id),"moving","답하던 중에 끊겼어도 풀면 그 말이 중앙을 먼저 잡는다"); end(1); assert.equal(await done,1); assert.deepEqual(await watch.trackedAt(saved.id),{node:c.id});
  });
} catch (e) { failed++; console.error("not ok",e); }
finally { for (const s of sockets) s.terminate(); await wait(200); await clean().catch(e=>console.error(e.message)); if (hook) await sql("DELETE FROM org_hook WHERE id='session-log-capture'"); server.close(); await itemsPool.end(); }
process.exit(failed ? 1 : 0);
