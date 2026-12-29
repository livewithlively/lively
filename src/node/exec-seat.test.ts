// #6704. 노드의 실행 자리. tmux만 가짜고 프로세스·기록·파일은 실제로 쓴다.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { execSeat, type Broker, MOVE_FREEZE_MS, type SeatHost } from "./exec-seat.js";
import { readRecord, writeRecord } from "./exec-record.js";
import { seatFiles, type SeatFiles } from "./seat-files.js";
import { freezeSession, killSessionProcs, procBorn, sessionProcs } from "./proc-control.js";
import { LEASE_MS } from "../agent-runtime/lease-terms.js";
import { pidAlive } from "./conv-probe.js";

const posix={skip:process.platform==="win32"?"윈도우는 실기기에서 따로 확인한다":false};
const sha=(s:string)=>createHash("sha256").update(s).digest("hex");
const wait=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms));
const user={userId:"me"} as never;
let n=0;

async function world(t:TestContext) {
  const dir=await mkdtemp(join(tmpdir(),"seat-")), id="box-seat-"+(process.pid*100+ ++n).toString(16).padStart(8,"0").slice(-8);
  const file=join(dir,"home",".claude","projects","p","conv.jsonl"), log=join(dir,"log");
  let now=1_000_000, pid=0, jobs:string[]|null=[], fail:string|null=null, made=0;
  const spawnPane=async()=>{ const c=spawn("/bin/sh",["-c",'"$@"; exit $?',"lively-seat","/bin/sh","-c",'while :; do echo x >> "$0"; sleep 0.05; done',log],{stdio:"ignore",detached:true,env:{...process.env,LIVELY_SESSION_ID:id}}); pid=c.pid!; made++; await wait(60); };
  let working:(a:Record<string,unknown>)=>Promise<Record<string,unknown>>=async()=>({ok:true});
  let hand=seatFiles(null), untold=false, guard=true, holdable=true, typing=true, slow=0, broker:Broker|null=null;
  const host:SeatHost={
    now:()=>now, broker:()=>broker, guard:async()=>guard, holdable:async()=>holdable, input:async(_s,on)=>{ typing=on; }, panes:async()=>pid && pidAlive(pid) ? [pid] : [], gone:async()=>!(pid && pidAlive(pid)), mux:async()=>undefined,
    close:async()=>{ if (pid) await killSessionProcs(id,[{pid,born:await procBorn(pid)}]); },
    async create(_u,input) { if (fail==="before") throw Error("만들지 못함"); await spawnPane(); now+=slow; if (fail==="after") throw Error("답을 잃음"); return {id:(input as {preissued:{id:string}}).preissued.id} as never; },
    jobs:async()=>jobs, transcript:async()=>untold ? null : file, destination:async()=>file, files:async()=>hand, work:async a=>working(a),
  };
  const seat=execSeat(host,join(dir,"exec")), ref=(attempt:string)=>({session:id,run:id,attempt,owner:"me",harness:"claude",conversation:"conv",dir});
  await mkdir(dirname(file),{recursive:true}); await writeFile(file,"한 줄\n");
  t.after(async()=>{ await host.close(id); await rm(dir,{recursive:true,force:true}); });
  const begin=(attempt:string,o:Record<string,unknown>={})=>seat.start({...ref(attempt),input:{preissued:{id}},leased:true,from:now,transcript:{bytes:Buffer.byteLength("한 줄\n"),sha256:sha("한 줄\n")},...o},user);
  return {seat,ref,id,file,dir,begin,spawnPane,record:()=>readRecord(id,join(dir,"exec")),write:(r:object)=>writeRecord(r as never,join(dir,"exec")),
    set:(o:{now?:number;jobs?:string[]|null;fail?:typeof fail;guard?:boolean;holdable?:boolean;hand?:SeatFiles;untold?:boolean})=>{ hand=o.hand??hand; untold=o.untold??untold; guard=o.guard??guard; holdable=o.holdable??holdable; now=o.now??now; if (o.jobs!==undefined) jobs=o.jobs; if ("fail" in o) fail=o.fail??null; }, tick:(ms:number)=>{ now+=ms; }, slow:(ms:number)=>{ slow=ms; }, contain:(b:Broker)=>{ broker=b; }, work:(f:typeof working)=>{ working=f; }, drop:()=>host.close(id),
    now:()=>now, made:()=>made, typing:()=>typing, alive:()=>!!pid && pidAlive(pid),
    moving:async()=>{ const len=async()=>(await readFile(log,"utf8").catch(()=>"")).length; const a=await len(); await wait(250); return await len()>a; }};
}

test("임대는 게이트웨이가 마지막으로 들은 이쪽 시각부터 센다. 늦게 닿은 시작은 띄우지 않는다",posix,async t=>{
  const w=await world(t), from=w.now();
  w.set({guard:false}); assert.deepEqual(await w.begin("a1"),{state:"refused",code:"no-guard"},"만료를 멈출 감시가 없으면 맡지 않는다"); w.set({guard:true});
  w.tick(LEASE_MS+1);
  assert.deepEqual(await w.begin("a1",{from}),{state:"refused",code:"late"}); assert.equal(w.made(),0);
  assert.deepEqual(await w.begin("a1",{from:undefined}),{state:"refused",code:"late"},"시각이 없으면 임대를 지어내지 않는다");
  w.tick(-5_000); const early=w.now()-10_000;
  assert.deepEqual(await w.begin("a1",{from:early}),{state:"running"});
  assert.equal((await w.record())!.leaseUntil,early+LEASE_MS);
  assert.deepEqual(await w.begin("a1",{from:early}),{state:"running"},"같은 시도는 한 번만 띄운다"); assert.equal(w.made(),1);
  assert.equal((await w.begin("a2")).state,"refused","다른 시도가 쓰는 자리다");
});

test("끝낸 시도는 늦게 온 시작으로 되살아나지 않는다",posix,async t=>{
  const w=await world(t);
  assert.deepEqual(await w.seat.stop(w.ref("a1")),{state:"gone"},"시작하기 전에 끝내라는 말이 먼저 닿았다");
  assert.deepEqual(await w.begin("a1"),{state:"refused",code:"retired"});
  assert.equal((await w.begin("a2")).state,"running"); assert.deepEqual(await w.seat.stop(w.ref("a1")),{state:"gone"}); assert.ok(w.alive(),"옛 시도를 끝내라는 말이 새 시도를 끝내지 않는다");
  assert.deepEqual(await w.seat.stop(w.ref("a2")),{state:"gone"}); assert.equal(w.alive(),false);
  assert.deepEqual(await w.begin("a2"),{state:"refused",code:"retired"});
});

test("띄운 뒤 답을 잃어도 한 번만 돌고, 감시가 그 시도를 안다",posix,async t=>{
  const w=await world(t); w.set({fail:"after"});
  assert.equal((await w.begin("a1")).state,"unknown");
  const r=(await w.record())!; assert.equal(r.attempt,"a1"); assert.equal(r.leaseUntil,w.now()+LEASE_MS,"판의 번호를 적기 전에도 임대가 있다");
  w.set({fail:null}); assert.deepEqual(await w.begin("a1"),{state:"running"}); assert.equal(w.made(),1);
  assert.equal((await w.record())!.procs.length,1,"다시 물었을 때 판을 적는다");
  const x=await world(t); x.set({fail:"before"}); assert.equal((await x.begin("a1")).state,"refused"); x.set({fail:null}); assert.equal((await x.begin("a1")).state,"running","뜨지 않은 것이 확실하면 다시 띄운다");
});

test("확정하려고 재는 것은 세션을 세우지 않고, 옮기려고 재는 것은 세운다",posix,async t=>{
  const w=await world(t); await w.begin("a1");
  const p=await w.seat.prepareTransfer({...w.ref("a1"),peek:true}); assert.equal(p.ok,true); assert.ok(await w.moving()); assert.equal((await w.record())!.frozen,null);
  const q=await w.seat.prepareTransfer(w.ref("a1")); assert.deepEqual([q.ok,(q.transcript as {sha256:string}).sha256],[true,sha("한 줄\n")]); assert.equal(await w.moving(),false);
  assert.deepEqual(await w.seat.resume(w.ref("a1")),{ok:true}); assert.ok(await w.moving());
  w.set({jobs:["npm run build"]}); const busy=await w.seat.prepareTransfer(w.ref("a1")); assert.deepEqual([busy.code,busy.jobs],["busy",["npm run build"]]); assert.ok(await w.moving(),"작업이 있으면 세우지 않는다");
  assert.equal((await w.seat.prepareTransfer({...w.ref("a1"),peek:true})).ok,true,"확정은 작업이 돌아도 한다"); w.set({jobs:[]});
  const half=await w.seat.prepareTransfer({...w.ref("a1"),peek:true,upto:4}); assert.deepEqual(half.transcript,{bytes:4,sha256:createHash("sha256").update(Buffer.from("한 줄\n").subarray(0,4)).digest("hex")},"도중에 저장할 때는 앞에서 정한 만큼만 잰다"); assert.ok(await w.moving());
  assert.equal((await w.seat.prepareTransfer(w.ref("a0"))).code,"expired","다른 시도의 이름으로는 재지 못한다");
});

test("하네스를 꺼 둔 세션은 멈출 것 없이 재고, 끝냈다는 답도 준다. 폐기한 시도면 재지 않는다",posix,async t=>{
  const w=await world(t), r=await w.seat.prepareTransfer(w.ref("s1"));
  assert.deepEqual([r.ok,r.rest,(r.transcript as {sha256:string}).sha256],[true,true,sha("한 줄\n")]); assert.equal(await w.record(),null,"멈춘 것이 없으니 적을 것도 없다");
  assert.deepEqual(await w.seat.read({...w.ref("s1"),part:"transcript",offset:0,len:100}),{size:Buffer.byteLength("한 줄\n"),data:Buffer.from("한 줄\n").toString("base64")});
  assert.deepEqual(await w.seat.stop(w.ref("s1")),{state:"gone"}); assert.equal((await w.seat.prepareTransfer(w.ref("s1"))).code,"gone");
});

test("이 기능 전에 뜬 판은 임대를 맡지 않고, 옮길 때는 치는 글만 막는다",posix,async t=>{
  const w=await world(t); w.set({holdable:false}); await w.spawnPane();
  assert.equal((await w.seat.adopt({...w.ref("a1"),leased:true,from:w.now()})).code,"old-launch"); assert.equal(await w.record(),null);
  assert.equal((await w.seat.prepareTransfer(w.ref("a1"))).ok,true); assert.equal(w.typing(),false); assert.ok(await w.moving(),"런처를 건드리지 않는다");
  assert.deepEqual(await w.seat.resume(w.ref("a1")),{ok:true}); assert.equal(w.typing(),true);
});

test("임대의 답: 이어지면 잇고, 다른 자리가 맡았으면 끝내고, 모르면 그대로 둔다",posix,async t=>{
  const w=await world(t); await w.begin("a1"); await w.seat.prepareTransfer(w.ref("a1"));
  const r=(await w.record())!; await w.write({...r,frozen:"lease",leaseUntil:w.now()-1}); // 감시가 만료로 멈춘 모양
  assert.deepEqual(await w.seat.leaseAsk(),[{run:w.id,attempt:"a1"}]);
  await w.seat.leaseAnswer(w.now(),{ok:[],gone:[]}); assert.equal(await w.moving(),false,"판정이 없으면 멈춘 채로 둔다");
  await w.seat.leaseAnswer(w.now()-LEASE_MS-5,{ok:["a1"],gone:[]}); assert.equal(await w.moving(),false,"이미 지난 답은 새 임대가 아니다");
  await w.seat.leaseAnswer(w.now(),{ok:["a1"],gone:[]}); assert.ok(await w.moving()); assert.equal((await w.record())!.leaseUntil,w.now()+LEASE_MS);
  assert.deepEqual(await w.seat.leaseAnswer(w.now(),{ok:[],gone:["a1"]}),[w.id]); assert.equal(w.alive(),false);
  assert.deepEqual(await w.seat.leaseAsk(),[]); assert.deepEqual(await w.begin("a1"),{state:"refused",code:"retired"});
});

test("옮기려고 멈춘 채 게이트웨이가 사라졌다 돌아오면, 아직 이쪽 시도일 때 다시 잇는다",posix,async t=>{
  const w=await world(t); await w.begin("a1",{leased:false,from:undefined}); assert.equal((await w.record())!.leaseUntil,null);
  assert.deepEqual(await w.seat.leaseAsk(),[],"임대 없는 세션은 묻지 않는다");
  await w.seat.prepareTransfer(w.ref("a1")); assert.deepEqual(await w.seat.leaseAsk(),[{run:w.id,attempt:"a1"}],"멈춘 세션은 임대가 없어도 묻는다");
  await w.seat.leaseAnswer(w.now(),{ok:["a1"],gone:[]}); assert.equal(await w.moving(),false,"옮기는 중일 수 있다");
  w.tick(MOVE_FREEZE_MS+1); await w.seat.leaseAnswer(w.now(),{ok:["a1"],gone:[],hold:["a1"]}); assert.equal(await w.moving(),false,"게이트웨이가 옮기는 중이라고 하면 오래 걸려도 풀지 않는다");
  await w.seat.leaseAnswer(w.now(),{ok:["a1"],gone:[]}); assert.ok(await w.moving());
  await w.seat.prepareTransfer(w.ref("a1")); await w.seat.leaseAnswer(w.now(),{ok:[],gone:[],free:["a1"]}); assert.equal(await w.moving(),false,"멈추기 직전에 떠난 답일 수 있다");
  w.tick(MOVE_FREEZE_MS+1); await w.seat.leaseAnswer(w.now(),{ok:[],gone:[],free:["a1"]}); assert.ok(await w.moving(),"중앙이 맡지 않는 세션이면 잇는다");
});

test("재다가 실패하거나 도중에 에이전트가 죽어도 멈춘 채 버려지지 않는다",posix,async t=>{
  const w=await world(t); await w.begin("a1"); await rm(w.file);
  assert.equal((await w.seat.prepareTransfer(w.ref("a1"))).ok,false); assert.ok(await w.moving()); assert.equal((await w.record())!.frozen,null);
  // 멈추기 전에 적으므로, 적은 다음 죽은 에이전트의 기록에는 멈춤이 남아 있다. 다시 뜬 에이전트가 그 기록으로 잇는다.
  const r=(await w.record())!; await freezeSession(w.id,r.procs); await w.write({...r,frozen:"move",frozenAt:w.now()}); assert.equal(await w.moving(),false);
  assert.deepEqual(await w.seat.resume(w.ref("a1")),{ok:true}); assert.ok(await w.moving());
});

test("임대를 모르는 옛 서버에 붙으면 임대를 내려놓고, 아는 서버에 다시 붙으면 먼저 묻는다",posix,async t=>{
  const w=await world(t); await w.begin("a1"); const r=(await w.record())!; await freezeSession(w.id,r.procs); await w.write({...r,frozen:"lease",leaseUntil:w.now()-1}); assert.equal(await w.moving(),false);
  await w.seat.park(); assert.ok(await w.moving()); assert.equal((await w.record())!.leaseUntil,null);
  assert.deepEqual(await w.seat.leaseAsk(),[{run:w.id,attempt:"a1"}]); await w.seat.leaseAnswer(w.now(),{ok:["a1"],gone:[]}); assert.equal((await w.record())!.leaseUntil,w.now()+LEASE_MS); assert.equal((await w.record())!.parked,undefined);
});

test("폐기했지만 끝내지 못한 판은 다음 갱신 때 마저 끝낸다. 그 사이 새로 뜬 같은 번호의 판은 건드리지 않는다",posix,async t=>{
  const w=await world(t); await w.begin("a1"); const r=(await w.record())!; await w.write({...r,attempt:null,leaseUntil:null,retired:["a1"]});
  assert.deepEqual(await w.seat.leaseAsk(),[]); assert.equal(w.alive(),false); assert.deepEqual((await w.record())!.procs,[]);
  const v=await world(t); await v.begin("b1"); await v.write({...(await v.record())!,attempt:null,leaseUntil:null,retired:["b1"],procs:[{pid:1,born:"Thu Jan  1 00:00:00 1970"}]});
  await v.seat.leaseAsk(); assert.ok(v.alive()); assert.deepEqual((await v.record())!.procs,[]);
});

test("띄우는 데 임대보다 오래 걸리면 그 판을 거두고 거절한다",posix,async t=>{
  const w=await world(t); w.slow(LEASE_MS+1); assert.deepEqual(await w.begin("a1"),{state:"refused",code:"late"}); assert.equal(w.alive(),false);
});

test("스스로 끝난 세션은 더 청하지 않고, 같은 시도로 다시 뜨지 않는다",posix,async t=>{
  const w=await world(t); await w.begin("a1"); await w.seat.stop({...w.ref("없는시도")}); assert.ok(w.alive());
  const pids=await sessionProcs(w.id,(await w.record())!.procs); for (const p of pids) try { process.kill(p,"SIGKILL"); } catch { /* 짧은 자식은 그 사이 끝난다 */ } while (w.alive()) await wait(20);
  assert.deepEqual(await w.seat.leaseAsk(),[]); const r=(await w.record())!; assert.deepEqual([r.attempt,r.leaseUntil],[null,null]);
  assert.deepEqual(await w.begin("a1"),{state:"refused",code:"ended"});
  // 원문은 여기 있다. 쉬느라 끈 지 오래된 세션도 다른 컴퓨터로 옮길 수 있어야 한다.
  const rest=await w.seat.prepareTransfer(w.ref("a1")); assert.deepEqual([rest.ok,rest.rest],[true,true]); assert.deepEqual(await w.seat.stop(w.ref("a1")),{state:"gone"}); assert.equal((await w.seat.prepareTransfer(w.ref("a1"))).code,"gone","떠난 다음에는 재지 않는다");
});

test("대화 곁의 자리 밖은 읽지도 쓰지도 못하고, 조각은 순서와 지문이 맞아야 놓인다",posix,async t=>{
  const w=await world(t), ref={...w.ref("a9"),rootKey:"shared",subpath:"x"}, put=(part:string,offset:number,s:string)=>w.seat.put({...ref,part,offset,data:Buffer.from(s).toString("base64")});
  await writeFile(join(w.dir,"secret"),"비밀"); await assert.rejects(w.seat.read({...ref,part:"side/../../secret",offset:0,len:10})); await assert.rejects(w.seat.read({...ref,part:"../secret",offset:0,len:10}));
  await put("transcript",0,"새 "); await assert.rejects(put("transcript",99,"x"),/순서/); await put("transcript",4,"글\n");
  assert.deepEqual(await w.seat.commit({...ref,part:"transcript",bytes:8,sha256:sha("다른 글")},user),{ok:false,code:"corrupt"}); assert.equal(await readFile(w.file,"utf8"),"한 줄\n");
  await put("transcript",0,"새 글\n"); assert.equal((await w.seat.commit({...ref,part:"transcript",bytes:Buffer.byteLength("새 글\n"),sha256:sha("새 글\n")},user)).ok,true);
  assert.equal(await readFile(w.file,"utf8"),"새 글\n"); assert.equal(await readFile(w.file+".before-move","utf8"),"한 줄\n","앞의 사본은 하나 남긴다");
  await put("side/../../x",0,"x"); assert.deepEqual(await w.seat.commit({...ref,part:"side/../../x",bytes:1,sha256:sha("x")},user),{ok:false,code:"no-place"});
  await put("side/a/b.txt",0,"곁"); assert.equal((await w.seat.commit({...ref,part:"side/a/b.txt",bytes:3,sha256:sha("곁")},user)).ok,true); assert.equal(await readFile(join(dirname(w.file),"conv","a","b.txt"),"utf8"),"곁");
  const stage=join(w.dir,"exec","stage"), old=async(name:string,hours:number)=>{ await writeFile(join(stage,name),"옮기다 만 조각"); const at=new Date(Date.now()-hours*3_600_000); await utimes(join(stage,name),at,at); };
  await old("a",25); await old("b",23); await put("side/c",0,"x"); assert.deepEqual((await readdir(stage)).filter(x=>x.length===1),["b"],"하루가 지난 조각만 지운다");
  await w.spawnPane(); await put("transcript",0,"늦은 글"); assert.deepEqual(await w.seat.commit({...ref,part:"transcript",bytes:Buffer.byteLength("늦은 글"),sha256:sha("늦은 글")},user),{ok:false,code:"conflict"},"도는 세션의 원문은 바꾸지 않는다");
});

test("컨테이너로 뜬 판은 멈춤·임대·종료를 브로커에 맡기고 프로세스를 건드리지 않는다",posix,async t=>{
  // 브로커의 규칙(lvly-cloud sessiontenure)만 흉내 낸다: 폐기한 시도는 되살지 않고, 거절한 임대는 기록에 남기지 않는다.
  const w=await world(t), said:string[]=[], ended=new Set<string>(); let no=false; const heard=()=>said.splice(0);
  w.contain({
    hold:async q=>{ said.push(q.on?"멈춤":"이음"); return no ? {ok:false,code:"failed"} : {ok:true}; },
    lease:async q=>{ said.push(q.until===null?"임대 없앰":"임대 "+(q.until-q.from)); return no || ended.has(q.attempt) ? {ok:false,code:"expired"} : {ok:true}; },
    end:async q=>{ said.push("끝"); ended.add(q.attempt); if (no) return {state:"still"}; await w.drop(); return {state:"gone"}; },
  });
  w.set({guard:false}); assert.equal((await w.begin("a0")).code,"no-guard"); w.set({guard:true});
  assert.equal((await w.begin("a1")).state,"running"); assert.deepEqual(heard(),["임대 "+LEASE_MS],"띄우기 전에 임대부터 적는다"); assert.equal((await w.record())!.leaseUntil,w.now()+LEASE_MS);
  const seen:Record<string,unknown>=await w.seat.observe(w.ref("a1")); assert.deepEqual([seen.state,seen.harness],["running",undefined],"컨테이너 안의 하네스는 보이지 않는다고 말한다");
  no=true; assert.deepEqual(await w.seat.prepareTransfer(w.ref("a1")).then(r=>[r.ok,r.reason],e=>[e.message]),["hold-failed"],"멈췄는지 모르면 잰 값을 주지 않는다"); assert.equal((await w.record())!.frozen,"move","기록이 남아 다음 갱신이 다시 잇는다"); no=false; heard();
  assert.equal((await w.seat.prepareTransfer(w.ref("a1"))).ok,true); assert.deepEqual(heard(),["멈춤"]); assert.ok(await w.moving(),"프로세스에는 신호를 보내지 않는다");
  await w.seat.leaseAnswer(w.now(),{ok:["a1"],gone:[],hold:["a1"]}); assert.deepEqual(heard(),["임대 "+LEASE_MS,"멈춤"],"옮기는 동안은 멈춤을 다시 알린다");
  w.tick(MOVE_FREEZE_MS+1); await w.seat.leaseAnswer(w.now(),{ok:["a1"],gone:[]}); assert.deepEqual(heard(),["임대 "+LEASE_MS,"이음"]); assert.equal((await w.record())!.frozen,null);
  const until=(await w.record())!.leaseUntil; w.tick(1_000); no=true; await w.seat.leaseAnswer(w.now(),{ok:["a1"],gone:[]}); assert.equal((await w.record())!.leaseUntil,until,"브로커가 받지 않은 임대는 적지 않는다"); no=false; heard();
  await w.seat.leaseAnswer(w.now(),{ok:[],gone:[],free:["a1"]}); assert.deepEqual(heard(),["임대 없앰"]); assert.equal((await w.record())!.leaseUntil,null);
  no=true; assert.deepEqual(await w.seat.stop(w.ref("a1")),{state:"still"}); assert.ok(w.alive()); assert.equal((await w.record())!.attempt,null,"폐기는 먼저 적는다");
  no=false; heard(); assert.deepEqual(await w.seat.leaseAsk(),[]); assert.deepEqual(heard(),["끝"],"끝날 때까지 다시 청한다"); assert.equal(w.alive(),false); assert.deepEqual((await w.record())!.procs,[]);
  assert.deepEqual(await w.begin("a1"),{state:"refused",code:"retired"}); assert.equal((await w.begin("a2")).state,"running"); assert.deepEqual(await w.seat.stop(w.ref("a2")),{state:"gone"});
});

test("멈춘 컨테이너에서 작업 폴더를 담는 동안만 잇는다. 그 사이 임대를 갱신해도 다시 멈추지 않는다",posix,async t=>{
  const w=await world(t), did:string[]=[]; let lost=false;
  w.contain({hold:async q=>{ did.push(q.on?"멈춤":"이음"); return lost ? {ok:false,code:"failed"} : {ok:true}; },lease:async()=>({ok:true}),end:async()=>({state:"gone"})});
  assert.equal((await w.begin("a1")).state,"running"); const push={...w.ref("a1"),action:"push"};
  w.work(async()=>{ did.push("담기"); return {ok:true}; });
  // 확정만 하려고 담을 때는 세워 둔 것이 없다. 도는 채로 담는다.
  assert.deepEqual(await w.seat.files(push),{ok:true}); assert.deepEqual(did.splice(0),["담기"]);
  assert.equal((await w.seat.prepareTransfer(w.ref("a1"))).ok,true); assert.deepEqual(did.splice(0),["멈춤"]);
  w.work(async()=>{ did.push("담기"); await w.seat.leaseAnswer(w.now(),{ok:["a1"],gone:[],hold:["a1"]}); return {ok:true}; });
  assert.deepEqual(await w.seat.files(push),{ok:true,woke:true}); assert.deepEqual(did.splice(0),["이음","담기","멈춤"],"담는 사이 온 갱신이 멈추지 않았다");
  await w.seat.leaseAnswer(w.now(),{ok:["a1"],gone:[],hold:["a1"]}); assert.deepEqual(did.splice(0),["멈춤"],"담은 다음에는 갱신마다 멈춤을 이어 간다");
  // 담은 다음 원문이 그대로인지 다시 잰다. 멈춘 컨테이너 안에는 도는 것을 물을 수 없다. 멈추지 않았는데 모르면 옮기지 않는다.
  w.set({jobs:null}); assert.equal((await w.seat.prepareTransfer(w.ref("a1"))).ok,true); did.length=0; assert.ok((await w.seat.resume(w.ref("a1"))).ok); assert.equal((await w.seat.prepareTransfer(w.ref("a1"))).reason,"no-process-table");
  w.set({jobs:[]}); assert.equal((await w.seat.prepareTransfer(w.ref("a1"))).ok,true); did.length=0;
  // 담다가 실패해도, 다시 멈추지 못했어도 성공으로 답하지 않는다.
  w.work(async()=>{ throw Error("담지 못함"); }); await assert.rejects(w.seat.files(push),/담지 못함/); assert.deepEqual(did.splice(0),["이음","멈춤"]);
  w.work(async()=>{ lost=true; return {ok:true}; }); await assert.rejects(w.seat.files(push),/hold-failed/);
  // 받을 때와 다른 시도의 요청은 이 세션을 건드리지 않는다.
  lost=false; did.length=0; w.work(async()=>({ok:true})); await w.seat.files({...push,action:"pull"}); await w.seat.files({...push,attempt:"a2"}); assert.deepEqual(did,[]);
});

test("사람이 이 컴퓨터에서 기록을 끈 대화는 맡지도 재지도 않고, 도중에 끄면 갱신할 때 알린다(#6706)",posix,async t=>{
  const w=await world(t), mark=(conv="conv",home=join(w.dir,"home"))=>join(home,".lively","session-mode",conv), off=async(on:boolean,f=mark())=>{ await mkdir(dirname(f),{recursive:true}); if (on) await writeFile(f,"readonly\n"); else await rm(f,{force:true}); };
  await w.spawnPane(); await off(true); const take=()=>w.seat.adopt({...w.ref("a1"),leased:true,from:1_000_000}), peek=(o={})=>w.seat.prepareTransfer({...w.ref("a1"),peek:true,...o});
  assert.equal((await take()).code,"not-kept"); assert.equal(await w.record(),null,"맡지 않았으면 아무것도 적지 않는다");
  await off(false); const got=await take(); assert.deepEqual([got.ok,got.marked],[true,false]); assert.deepEqual(await w.seat.leaseAsk(),[{run:w.id,attempt:"a1"}]); const seen=await peek(); assert.deepEqual([seen.ok,seen.marked],[true,false],"표식을 보았고 없다");
  await off(true); assert.deepEqual(await w.seat.leaseAsk(),[{run:w.id,attempt:"a1",off:true}]); const no=await peek(); assert.deepEqual([no.ok,no.code,no.reason],[false,"unmeasurable","not-kept"]); await off(false);
  // 대화를 새로 시작했다(/clear). 그 대화를 재면 그때부터 새 대화의 표식을 본다.
  assert.equal((await peek({conversation:"새 대화"})).ok,true); await off(true); assert.deepEqual(await w.seat.leaseAsk(),[{run:w.id,attempt:"a1"}],"지난 대화의 표식이다"); await off(true,mark("새 대화")); assert.deepEqual(await w.seat.leaseAsk(),[{run:w.id,attempt:"a1",off:true}]); await off(false,mark("새 대화"));
  // 워크스페이스를 따로 이은 노드는 LIVELY_HOME에 표식을 둔다.
  const apart=join(w.dir,"따로 둔 홈"), was=process.env.LIVELY_HOME; process.env.LIVELY_HOME=apart; try { await off(true,mark("새 대화",apart)); assert.deepEqual(await w.seat.leaseAsk(),[{run:w.id,attempt:"a1",off:true}]); } finally { if (was===undefined) delete process.env.LIVELY_HOME; else process.env.LIVELY_HOME=was; }
  // 임대를 풀면 세션은 하던 대로 돈다. 더는 갱신을 청하지 않는다.
  await w.seat.leaseAnswer(1_000_000,{ok:[],gone:[],free:["a1"]}); assert.equal((await w.record())!.leaseUntil,null); assert.deepEqual(await w.seat.leaseAsk(),[]); assert.equal((await w.seat.observe(w.ref("a1"))).state,"running");
});

test("옮겨 와서 연 세션도 대화의 자리를 적는다. 자리를 모르는 옛 판의 임대는 알려 달라고 하고, 등록 에이전트의 실행은 그대로 둔다(#6706)",posix,async t=>{
  const w=await world(t); assert.equal((await w.begin("a1")).state,"running"); const r=(await w.record())!; assert.deepEqual(r.talk,{owner:"me",file:w.file,conversation:"conv"}); assert.deepEqual(await w.seat.leaseAsk(),[{run:w.id,attempt:"a1"}]);
  await w.write({...r,talk:undefined}); assert.deepEqual(await w.seat.leaseAsk(),[{run:w.id,attempt:"a1",blind:true}]); assert.equal((await w.seat.prepareTransfer({...w.ref("a1"),peek:true})).ok,true); assert.deepEqual(await w.seat.leaseAsk(),[{run:w.id,attempt:"a1"}],"지금 대화를 재면 그때부터 안다");
  await w.write({...r,talk:undefined,run:"r7"}); assert.deepEqual(await w.seat.leaseAsk(),[{run:"r7",attempt:"a1"}]); await w.write({...r,talk:undefined,leaseUntil:null}); assert.deepEqual(await w.seat.leaseAsk(),[],"맡은 것이 없다");
  // 새로 시작한 대화의 원문이 아직 없다. 바로 그 턴에 꺼도 알아본다.
  await w.write(r); w.set({untold:true}); assert.equal((await w.seat.prepareTransfer({...w.ref("a1"),peek:true,conversation:"막 연 대화"})).reason,"no-transcript"); assert.equal((await w.record())!.talk!.conversation,"막 연 대화");
  const f=join(w.dir,"home",".lively","session-off","막 연 대화"); await mkdir(dirname(f),{recursive:true}); await writeFile(f,""); assert.deepEqual(await w.seat.leaseAsk(),[{run:w.id,attempt:"a1",off:true}]);
});

test("표식을 읽지 못하면 중앙에 두지 않는다. 다만 껐다고 알리지도, 갱신을 늦추지도 않는다(#6706)",posix,async t=>{
  const w=await world(t); await w.spawnPane(); const take=()=>w.seat.adopt({...w.ref("a1"),leased:true,from:1_000_000}), plain=seatFiles(null), measure=(f:(p:string)=>Promise<never>)=>w.set({hand:{...plain,measure:p=>p.includes(".lively") ? f(p) : plain.measure(p)}});
  assert.equal((await take()).ok,true); measure(async()=>{ throw Object.assign(Error("거절"),{code:"EACCES"}); }); assert.equal((await take()).code,"marks"); assert.equal((await w.seat.prepareTransfer({...w.ref("a1"),peek:true})).reason,"marks"); assert.deepEqual(await w.seat.leaseAsk(),[{run:w.id,attempt:"a1"}]); const r=(await w.record())!;
  await w.write({...r,talk:{...r.talk!,conversation:"본 적 없는 대화"}}); assert.deepEqual(await w.seat.leaseAsk(),[{run:w.id,attempt:"a1"}],"에이전트가 다시 떠서 앞서 본 값이 없어도 같다"); await w.write(r);
  let asked=0; measure(()=>{ asked++; return new Promise(()=>undefined); }); const from=Date.now(); assert.deepEqual(await w.seat.leaseAsk(),[{run:w.id,attempt:"a1"}]); const once=asked; assert.ok(once>0); assert.deepEqual(await w.seat.leaseAsk(),[{run:w.id,attempt:"a1"}]); assert.ok(Date.now()-from<5_000,"답하지 않는 자리를 기다리느라 임대가 끝나면 하네스가 멈춘다"); assert.equal(asked,once,"아직 답하지 않은 자리에 겹쳐 묻지 않는다");
});
