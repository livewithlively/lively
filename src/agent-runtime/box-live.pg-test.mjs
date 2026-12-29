// #6706. 이동과 이어받기에 실제로 쓰는 모듈을 본다. 고객 컴퓨터의 격리 실행(게스트)에서 도는 세션도 그 대상이다. 실제 Postgres를 쓴다.
import assert from "node:assert/strict";
if (!process.env.ITEMS_DATABASE_URL) throw Error("ITEMS_DATABASE_URL 필요");
const D=new URL("../../dist",import.meta.url).href, {itemsPool}=await import(D+"/db/client.js"), {boxRow,boxes,grownOf}=await import(D+"/agent-runtime/box-live.js"), {trackedAt}=await import(D+"/agent-runtime/execution-watch.js"), {grantLease}=await import(D+"/agent-runtime/execution-lease.js"), {currentWorkspaceId}=await import(D+"/agent-runtime/ports.js"), P="blive-"+process.pid, sql=(s,a=[])=>itemsPool.query(s,a);
const clean=async()=>{ await sql("DELETE FROM org_execution_lease WHERE run_ref LIKE $1",["box-"+P+"%"]); await sql("DELETE FROM org_session_state WHERE owner=$1",[P]); await sql("DELETE FROM org_node WHERE owner_member=$1",[P]); };
let failed=0, mine=false; // 기록 훅은 제품이 까는 것이라 시험 DB에 없을 수 있다. 여기서 넣었으면 지운다.
try {
  await clean(); mine=(await sql("INSERT INTO org_hook(id,label,event,harness,source_code,content_hash,enabled) VALUES ('session-log-capture','기록','Stop','all','x','x',true) ON CONFLICT DO NOTHING RETURNING id")).rowCount>0;
  const node=(id,guest)=>sql("INSERT INTO org_node(id,name,owner_member,guest) VALUES ($1,$1,$2,$3::jsonb)",[P+id,P,guest ? JSON.stringify(guest) : null]), box=async(n,id)=>{ await sql("INSERT INTO org_session_state(id,owner,harness,node_id) VALUES ($1,$2,'claude',$3)",[id,P,n && P+n]); return id; };
  await node("-pc"); await node("-guest",{state:"ready",base:P+"-pc"}); const [pc,guest,central]=[await box("-pc","box-"+P+"-1"),await box("-guest","box-"+P+"-2"),await box(null,"box-"+P+"-3")];
  assert.equal((await boxRow(pc))?.node_id,P+"-pc"); assert.equal((await boxRow(central))?.node_id,null); assert.equal((await boxRow(guest))?.node_id,P+"-guest"); console.log("ok 게스트의 세션도 이동과 이어받기의 대상이다");
  // 노드의 세션은 다시 열면 번호가 바뀐다. 앞의 번호로 만든 저장소도 그 대화의 것이다. 남의 세션이 이 번호를 가리켜도 세지 않는다.
  const older=["a","b","c"].map(x=>"box-"+P+"-old-"+x); await sql("INSERT INTO org_session_state(id,owner,harness,superseded_by) VALUES ($1,$5,'claude',$2),($2,$5,'claude',$4),($3,$5||'-other','claude',$4)",[...older,pc,P]);
  assert.deepEqual([(await boxRow(pc)).was.sort(),(await boxRow(older[1])).was,(await boxRow(central)).was],[older.slice(0,2),[older[0]],[]]); await sql("DELETE FROM org_session_state WHERE id=ANY($1)",[older]); console.log("ok 다시 열기 전의 번호를 안다");
  // 옮길 때 가져갈 사양. 줄이기를 미뤄 둔 채 옮기면 줄일 크기로 연다.
  const size=(o,base={cpus:1,memMb:1024})=>grownOf({status:"ok",cpus:1,memMb:4096,base,...o});
  assert.deepEqual([size({}),size({cpus:2,memMb:1024}),size({status:"releasing",targetMemMb:2048}),size({status:"releasing",targetMemMb:1024}),size({status:"releasing"}),grownOf({status:"unavailable"}),size({status:"unsupported",memMb:null})],
    [{memMb:4096},{cpus:2},{memMb:2048},null,{memMb:4096},null,null]); console.log("ok 늘려 쓰던 사양을 가져가고, 줄이기로 한 것은 줄일 크기로 가져간다");
  // 꺼진 컴퓨터의 세션에 건 말은 중앙이 이어받는 계기다. 쉬느라 꺼 둔 게스트는 그 자리를 켜서 되살려야 하므로 그 길로 보내지 않는다.
  const at=(state,ago=0)=>sql("UPDATE org_node SET guest=$2::jsonb WHERE id=$1",[P+"-guest",JSON.stringify({device:"a".repeat(16),os:"win32",state,reason:null,at:new Date(Date.now()-ago).toISOString()})]);
  for (const [s,n] of [[pc,"-pc"],[guest,"-guest"]]) await grantLease(itemsPool,{run:s,attempt:"a-"+s,place:{kind:"node",id:P+n}}); assert.deepEqual(await trackedAt(pc),{node:P+"-pc"});
  await at("idle"); assert.equal(await trackedAt(guest),null); await at("idle",10*60_000); assert.deepEqual(await trackedAt(guest),{node:P+"-guest"},"앱이 더는 알리지 않으면 꺼진 컴퓨터다"); await at("off"); assert.deepEqual(await trackedAt(guest),{node:P+"-guest"});
  await at("ready"); assert.deepEqual(await trackedAt(guest),{node:P+"-guest"},"켜져 있다는데 닿지 않으면 끊긴 것이다"); console.log("ok 쉬느라 꺼 둔 게스트의 세션에 건 말은 중앙이 가져가지 않는다");
  // 격리하지 않은 컴퓨터는 사람이 고른 이동과 되돌아가는 것만 받는다. 격리 실행은 AI가 청해도 받는다.
  const may=(n,need)=>boxes.allowed({run:pc,identity:P,workspace:currentWorkspaceId()},{identity:P,place:{kind:"node",id:P+n}},need); assert.deepEqual(await Promise.all([may("-pc",{}),may("-pc",{chosen:true}),may("-pc",{back:true}),may("-guest",{}),may("-none",{back:true})]),[false,true,true,true,false]); console.log("ok 격리하지 않은 컴퓨터로는 되돌아갈 때와 사람이 골랐을 때만 간다");
  // 휴지통의 표시는 세션의 번호나 대화의 번호에 붙는다. 어느 쪽이든 버린 세션이고, 꺼내면 아니다.
  const {discarded,picked}=await import(D+"/agent-runtime/box-live.js"), {purgeSessions,trashSessions}=await import(D+"/sessions/session-trash.js"), binned="box-"+P+"-5", talk="blive-talk-"+process.pid; await box("-pc",binned); await sql("UPDATE org_session_state SET claude_session_id=$2 WHERE id=$1",[binned,talk]);
  for (const name of [binned,talk]) { assert.equal(await discarded(binned),false); await trashSessions(P,[name]); assert.equal(await discarded(binned),true,name); assert.equal(await discarded(pc),false,"다른 세션은 그대로다"); await picked(pc); assert.equal(await discarded(binned),true); await picked(binned); }
  assert.equal(await discarded(binned),false); assert.equal(await discarded("r12"),false,"등록 에이전트의 실행에는 휴지통이 없다"); await picked("r12"); await purgeSessions(P,[binned]); await picked(binned); assert.equal(await discarded(binned),true,"완전히 지운 것은 꺼내지 않는다"); await sql("DELETE FROM org_session_trash WHERE owner=$1",[P]); console.log("ok 휴지통에 버린 세션을 가리고, 사람이 컴퓨터를 고르면 꺼낸다");
  // 턴의 끝. 사람의 컴퓨터에서 도는 세션이고 임대가 있다. 그 컴퓨터는 붙어 있지 않아 확정은 첫 물음에서 막힌다.
  const {onPhase,pendingWork,restingTurn,settledTurn,settling}=await import(D+"/agent-runtime/execution-watch.js"), {leaseOf}=await import(D+"/agent-runtime/execution-lease.js"), {randomUUID}=await import("node:crypto");
  const idle=(o={})=>({phase:"idle",bg:0,wake:0,cron:0,harness:"claude",...o}), kinds=[idle(),idle({bg:1}),idle({bg:1,waits:false}),idle({wake:9}),idle({bg:null}),{...idle(),phase:"busy"}];
  assert.deepEqual(kinds.map(k=>[settledTurn(k),restingTurn(k)]),[[true,true],[false,false],[false,true],[false,false],[false,false],[false,false]]);
  const run="box-"+P+"-4"; await box("-pc",run); await sql("UPDATE org_session_state SET claude_session_id=$2 WHERE id=$1",[run,randomUUID()]); const a=await boxes.resolve(run); assert.ok(a); assert.equal(await grantLease(itemsPool,a),true);
  const report=async p=>{ const went=onPhase(run,p), t=Date.now(); let l; do l=await leaseOf(run); while ((l.state.phase!==p.phase || l.state.settled!==settledTurn(p) || l.state.resting!==restingTurn(p)) && Date.now()-t<3_000); return {went,pending:await pendingWork(a,l)}; };
  assert.equal((await report({...idle(),phase:"busy"})).pending,true,"턴이 돌고 있다"); const from=Date.now(), going=report(idle({bg:1}));
  await settling(run,300); assert.ok(Date.now()-from>=290,"작업이 남았어도 확정하고, 보고를 받은 때부터 다음 말을 붙든다"); assert.equal((await going).pending,true,"맡긴 작업의 결과를 기다린다"); await settling(run,8_000); const freed=Date.now()-from; assert.ok(freed<4_500,"곧 풀릴 까닭이 아니면 다음 말을 붙들지 않는다: "+freed);
  assert.equal((await report(idle({bg:1,waits:false}))).pending,false,"띄워 둔 서버만 남았으면 쉬는 것이다"); const said=await sql("INSERT INTO org_session_outbox(session_id,seq,text,status) VALUES ($1,1,'새 부탁','queued') RETURNING id",[run]); assert.equal(await pendingWork(a,await leaseOf(run)),true,"받은 말이 있으면 할 일이 있다");
  // 끝난 턴에 전한 말은 중앙에 남기지 못했어도 할 일이 아니다. 턴이 끝난 뒤에 전한 말은 시작했다는 보고가 없어도 할 일이다.
  const given=async ago=>{ await sql("UPDATE org_session_outbox SET status='delivered',delivered_at=now()-make_interval(secs=>$2) WHERE id=$1",[said.rows[0].id,ago]); return pendingWork(a,await leaseOf(run)); };
  assert.equal(await given(60),false,"이미 처리한 말이다"); assert.equal(await given(-1),true,"그 뒤에 전한 말이다"); assert.ok(Number((await leaseOf(run)).state.missed)>=1,"남기지 못한 턴을 센다");
  // 멈춘 턴에 전한 말만 고른다. 앞서 끝낸 턴의 말과, 멈춘 뒤에 이어서 처리하는 말은 다시 전해야 한다.
  const {stoppedInputs}=await import(D+"/agent-runtime/execution-watch.js"), now=Date.now(), put=async(seq,text,ago)=>Number((await sql("INSERT INTO org_session_outbox(session_id,seq,text,status,delivered_at) VALUES ($1,$2,$3,'delivered',to_timestamp($4::float8/1000)) RETURNING id",[run,seq,text,now-ago])).rows[0].id);
  const [done,edge,stopped,queued,later]=[await put(11,"표를 만들어 줘",60_000),await put(12,"끝과 함께 전한 말",30_500),await put(13,"지워  줘",20_000),await put(14,"줄 선 말",15_000),await put(15,"멈춘 뒤에 전한 말",-5_000)];
  const pick=async(asked,after=[])=>(await stoppedInputs(run,now-30_000,now,{asked,after})).sort((a,b)=>a-b); assert.deepEqual(await pick("지워 줘",["줄 선 말"]),[stopped]); assert.deepEqual(await pick("끝과 함께 전한 말",["줄 선 말"]),[edge,stopped]); assert.deepEqual(await pick(null),[stopped,queued]); assert.ok(done && later);
  const again=await put(16,"지워 줘",1_000); assert.deepEqual(await pick("지워 줘",["줄 선 말","지워 줘"]),[stopped],"같은 말을 줄 세워 두었으면 앞의 것이 멈춘 것이다"); assert.deepEqual(await pick("지워 줘",["줄 선 말"]),[stopped,again]);
  assert.deepEqual(await pick("지워 줘",["[Image #1] 줄 선 그림","지워 줘"]),[stopped],"원문에 다르게 적혀 짝을 찾지 못한 말은 버리지 않는다"); const resent=await put(17,"지워 줘",-1_000); assert.deepEqual(await pick("지워 줘",["줄 선 말"]),[stopped,again],"멈춘 다음 전한 말은 아직 원문에 없어도 멈춘 턴을 연 말이 아니다"); assert.ok(resent);
  const early=await put(18,"줄을 섰다 돈 말",45_000); assert.deepEqual(await pick("줄을 섰다 돈 말",["줄 선 말","지워 줘"]),[stopped,again,early],"앞 턴이 도는 사이 보내 두었던 말을 멈췄다");
  await sql("DELETE FROM org_session_outbox WHERE session_id=$1 AND seq>10",[run]);
  // 멈추기를 눌렀다. 줄 서 있던 말이 뒤늦게 원문에 적혀도 버리지 않고, 보는 동안 또 누르면 이어서 본다.
  await given(60); const {stopPressed}=await import(D+"/agent-runtime/execution-watch.js"), {noteLease}=await import(D+"/agent-runtime/execution-lease.js"); await noteLease(run,a.attempt,{endedAt:Date.now()-30_000,dropped:null,stopMark:null}); const send=(seq,text,ago)=>put(seq,text,ago-(Date.now()-now)), ended=[], state=async()=>(await leaseOf(run)).state;
  const marks=(...m)=>({stopped:async()=>m.length>1 ? m.shift() : m[0],ended:async(_,p)=>{ ended.push(p); }}), first=await send(21,"첫 일",20_000), waiting=await send(22,"줄 선 일",10_000);
  await stopPressed(run,Date.now(),marks({at:10,end:true,asked:"첫 일",after:[]},{at:10,end:false,asked:"첫 일",after:["줄 선 일"]})); assert.deepEqual([(await state()).dropped,ended.length],[[first],0],"줄 서 있던 말이 이어서 돈다"); assert.ok(waiting);
  const both=marks({at:20,end:true,asked:"줄 선 일",after:[]},{at:20,end:true,asked:"줄 선 일",after:[]},{at:30,end:true,asked:null,after:[]}), one=stopPressed(run,Date.now(),both), third=await send(23,"셋째 일",-100); await new Promise(f=>setTimeout(f,300)); await stopPressed(run,Date.now(),both); await one;
  assert.deepEqual([(await state()).dropped.sort((x,y)=>x-y),(await state()).stopMark,ended.length],[[first,waiting,third],30,2],"보는 동안 또 누른 것도 본다"); await sql("DELETE FROM org_session_outbox WHERE session_id=$1 AND seq>10",[run]);
  // 세션과 등록 실행의 상대를 가르는 자리에서 빠지면 이어받기가 임대를 회수해 돌아온 컴퓨터의 세션을 끈다.
  const {forgetCaptures:forget}=await import(D+"/sessions/session-log-gate.js"), {eitherBackend}=await import(D+"/agent-runtime/run-live.js"), asked=[], half=n=>new Proxy({},{get:(_,k)=>async()=>{ asked.push(n+" "+String(k)); return true; }}), whole=eitherBackend(half("세션"),half("실행")); assert.deepEqual([await whole.unkept("box-1"),await whole.unkept("r1"),asked],[true,true,["세션 unkept","실행 unkept"]]);
  // 기록을 남기지 않기로 한 세션은 중앙에 확정할 수 없으므로 옮기지도 이어받지도 않는다. 평소의 기록이 받지 않는 까닭 하나하나가 여기서도 같다.
  const conv=(await boxRow(run)).conversation, share=async v=>{ await sql("INSERT INTO org_runtime_config(id) VALUES (1) ON CONFLICT DO NOTHING"); await sql("UPDATE org_runtime_config SET session_share=$1::jsonb WHERE id=1",[JSON.stringify(v)]); }, was=(await sql("SELECT session_share FROM org_runtime_config WHERE id=1")).rows[0]?.session_share ?? {};
  const mode=(k,v)=>sql(`UPDATE org_session_state SET ${k}=$2 WHERE id=$1`,[run,v]), tomb=on=>on ? sql("INSERT INTO session_purged(node_id,session_id,purged_by) VALUES ('다른 이름',$1,$2) ON CONFLICT DO NOTHING",[conv,P]) : sql("DELETE FROM session_purged WHERE session_id=$1",[conv]);
  // 훅을 켜고 끈 것은 30초 기억한다. 시험은 기억을 비우고 본다.
  const capture=async(on,members=null)=>{ await sql("UPDATE org_hook SET enabled=$1,target_members=$2::jsonb WHERE id='session-log-capture'",[on,members && JSON.stringify(members)]); forget(); };
  const others=on=>on ? sql("INSERT INTO session(node_id,session_id,harness,owner) VALUES ($1,$2,'claude','남')",[P+"-pc",conv]) : sql("DELETE FROM session WHERE session_id=$1",[conv]);
  try {
    for (const [why,on,off] of [["읽기전용",()=>mode("read_only",true),()=>mode("read_only",false)],["인코그니토",()=>mode("incognito",true),()=>mode("incognito",false)],["세션 공유를 끔",()=>share({...was,enabled:false}),()=>share(was)],
      ["받지 않기로 한 하네스",()=>share({...was,enabled:true,harnesses:["codex"]}),()=>share(was)],["완전 삭제한 대화",()=>tomb(true),()=>tomb(false)],["남의 기록",()=>others(true),()=>others(false)],
      ["기록 훅을 끔",()=>capture(false),()=>capture(true)],["기록 훅의 대상이 아님",()=>capture(true,["다른 사람"]),()=>capture(true)]]) {
      assert.ok(await boxes.resolve(run),why+" 전"); await on(); assert.equal(await boxes.resolve(run),null,why); assert.equal(await boxes.unkept(run),true,why); await off(); assert.ok(await boxes.resolve(run),why+" 뒤");
    }
    // 도는 도중에 바뀌었으면 임대를 없앤다. 회수하면 돌아온 컴퓨터가 그 세션을 끈다.
    assert.equal((await leaseOf(run)).revoked,false); await mode("read_only",true); await onPhase(run,idle()); assert.equal(await leaseOf(run),null); await mode("read_only",false); assert.equal(await grantLease(itemsPool,a),true);
  } finally { await share(was); await tomb(false); await others(false); }
  console.log("ok 기록을 남기지 않기로 한 세션은 옮기지도 이어받지도 않는다");
  // 사람이 끝낸 세션이다. 옮기지도 이어받지도 않는다. 닿지 않는 컴퓨터의 세션을 끝내면 실행권을 거둔다.
  const {endLost}=await import(D+"/agent-runtime/execution-watch.js"); assert.equal(await endLost(run),true); assert.equal((await leaseOf(run)).revoked,true); assert.equal(await endLost(run),false);
  await sql(`UPDATE org_session_state SET end_note='{"v":1,"at":1,"why":"reclaim"}' WHERE id=$1`,[run]); assert.ok(await boxes.resolve(run),"쉬느라 끈 세션은 옮길 수 있다"); await sql(`UPDATE org_session_state SET end_note='{"v":1,"at":1,"why":"stop"}' WHERE id=$1`,[run]); assert.equal(await boxes.resolve(run),null);
  await sql("DELETE FROM org_session_outbox WHERE id=$1",[said.rows[0].id]); console.log("ok 턴이 끝나면 백그라운드 작업이 남았어도 확정하고, AI가 기다리는 것이 있을 때만 하던 일로 본다");
} catch (e) { failed++; console.error("not ok",e); } finally { await clean(); if (mine) await sql("DELETE FROM org_hook WHERE id='session-log-capture'"); await itemsPool.end(); }
process.exit(failed ? 1 : 0);
