// #6704. 실제 프로세스를 띄워 멈춤·재개·종료와 임대 만료를 확인한다.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { descendants, freezeSession, joined, killSessionProcs, procBorn, sessionProcs, thawSession } from "./proc-control.js";
import { blankRecord, readRecord, withRecord, writeRecord } from "./exec-record.js";
import { enforceLeases, ensureGuard, keepGuarded } from "./lease-guard.js";
import { pidAlive } from "./proc-identity.js";

const wait=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms));
const until=async(ok:()=>Promise<boolean>|boolean,ms=8000)=>{ for(const end=Date.now()+ms;Date.now()<end;await wait(50)) if(await ok()) return true; return false; };
const posix={skip:process.platform==="win32"?"윈도우는 실기기에서 따로 확인한다":false};
let n=0;
const session=()=>"box-lease-"+(process.pid*100+ ++n).toString(16).padStart(8,"0").slice(-8);

// 런처 셸 → 하네스 → 도구 셸의 모양. 자식은 0.05초마다 한 줄씩 쓴다. 따로 떨어진 작업도 하나 둔다.
async function fakePane(t:TestContext,o:{stray?:boolean}={}) {
  const dir=await mkdtemp(join(tmpdir(),"lease-")), id=session(), log=join(dir,"log"), strayPid=join(dir,"stray");
  const tick=`setInterval(()=>require("fs").appendFileSync(process.argv[1],process.pid+"\\n"),50)`;
  const harness=`const cp=require("child_process");${o.stray?`const s=cp.spawn(process.execPath,["-e",${JSON.stringify(tick)},process.argv[1]],{detached:true,stdio:"ignore"});s.unref();require("fs").writeFileSync(process.argv[2],String(s.pid));`:""}cp.spawn(process.execPath,["-e",${JSON.stringify(tick)},process.argv[1]],{detached:true,stdio:"ignore"});setInterval(()=>{},1e3)`;
  const child=spawn("/bin/sh",["-c",'"$0" -e "$1" "$2" "$3"; echo ended >> "$2"; sleep 60',process.execPath,harness,log,strayPid],
    {stdio:"ignore",env:{...process.env,LIVELY_SESSION_ID:id},detached:true});
  const roots=[{pid:child.pid!,born:await procBorn(child.pid!)}];
  t.after(async()=>{ await killSessionProcs(id,roots); await rm(dir,{recursive:true,force:true}); });
  const lines=async()=>(await readFile(log,"utf8").catch(()=>"")).split("\n").length;
  assert.ok(await until(async()=>await lines()>3),"가짜 하네스가 돌지 않는다");
  return {dir,id,roots,lines,stray:async()=>Number(await readFile(strayPid,"utf8"))};
}
const moving=async(lines:()=>Promise<number>)=>{ const a=await lines(); await wait(400); return await lines()>a; };

test("자손은 부모 먼저, 순환이 있어도 한 번씩만 센다",()=>{
  const p=new Map([[10,{ppid:1}],[11,{ppid:10}],[12,{ppid:11}],[13,{ppid:10}],[20,{ppid:21}],[21,{ppid:20}]]);
  assert.deepEqual(descendants(p,[10]),[10,11,13,12]);
  assert.deepEqual(descendants(p,[20]),[20,21]);
  assert.deepEqual(descendants(p,[99]),[]);
  // 윈도우는 죽은 부모의 번호를 남긴다. 그 번호를 새로 받은 프로세스의 자식으로 읽으면 사람의 프로그램까지 멈춘다.
  const w=new Map([[10,{ppid:1,born:5_000}],[11,{ppid:10,born:6_000}],[12,{ppid:10,born:1_000}],[13,{ppid:10,born:null}]]);
  assert.deepEqual(descendants(w,[10]),[10,11,13]);
});

test("한꺼번에 온 물음은 물은 뒤에 시작한 한 번으로 답하고, 실패는 다음 물음에 번지지 않는다",async()=>{
  let n=0, fail=false; const ask=joined(async()=>{ const k=++n; await wait(20); if (fail) throw Error("x"); return k; });
  const first=[ask(),ask(),ask()]; await wait(5); const late=[ask(),ask()]; assert.deepEqual(await Promise.all(first),[1,1,1]); assert.deepEqual(await Promise.all(late),[2,2],"도는 중에 물으면 그다음 것으로 답한다");
  fail=true; await assert.rejects(ask()); fail=false; assert.equal(await ask(),4);
});

test("프로세스를 보지 못했거나 아직 뿌리를 모르면 멈췄다고 적지 않고 다시 본다",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"guard-")); t.after(()=>rm(dir,{recursive:true,force:true}));
  const root={pid:4242,born:"Tue Dec 22 00:00:00 2026"}, put=(id:string,procs:typeof root[])=>writeRecord({...blankRecord(id),attempt:"a",procs,leaseUntil:1},dir);
  await put("box-g-1",[root]); await put("box-g-2",[]); let blind=true;
  const freeze=async(_s:string,roots:readonly unknown[])=>{ if (blind) throw Error("no-process-table"); return roots.length?[1]:[]; };
  assert.deepEqual(await enforceLeases(dir,Date.now,freeze),[]); assert.equal((await readRecord("box-g-1",dir))!.frozen,null);
  blind=false; assert.deepEqual(await enforceLeases(dir,Date.now,freeze),["box-g-1"],"띄우는 중인 판은 뿌리가 생긴 다음에 멈춘다");
  await put("box-g-2",[root]); assert.deepEqual(await enforceLeases(dir,Date.now,freeze),["box-g-2"]);
});

test("컨테이너로 뜬 세션의 임대는 브로커가 본다. 감시는 끝난 임대를 보아도 건드리지 않고, 그것 때문에 뜨지도 않는다",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"guard-")); t.after(()=>rm(dir,{recursive:true,force:true})); const froze:string[]=[];
  for (const [id,o] of [["box-g-1",{boxed:true as const}],["job-1-0a1b2c3d",{}]] as const) await writeRecord({...blankRecord(id),attempt:"a",procs:[{pid:4242,born:null}],leaseUntil:1,...o},dir);
  assert.deepEqual(await enforceLeases(dir,Date.now,async s=>{ froze.push(s); return [1]; }),["job-1-0a1b2c3d"]); assert.deepEqual(froze,["job-1-0a1b2c3d"]);
  assert.equal(await keepGuarded(dir),true); await assert.rejects(readFile(join(dir,"guard.pid")),{code:"ENOENT"});
});

test("잠금을 쥔 채 끝난 프로세스가 있으면 기다리지 않고 이어받고, 산 프로세스의 잠금은 기다린다",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"lock-")); t.after(()=>rm(dir,{recursive:true,force:true}));
  const gone=spawn(process.execPath,["-e",""]); await new Promise(r=>gone.once("exit",r));
  await writeFile(join(dir,"box-l-1.json.lock"),`${gone.pid}:1:1`); const began=Date.now();
  assert.equal(await withRecord("box-l-1",async()=>({value:7}),dir),7); assert.ok(Date.now()-began<1_000);
  let inside=0, most=0; await Promise.all(Array.from({length:12},()=>withRecord("box-l-1",async()=>{ most=Math.max(most,++inside); await wait(5); inside--; return {value:0}; },dir))); assert.equal(most,1);
});

test("멈추면 하네스와 도구 작업이 함께 서고, 다시 이으면 같은 프로세스가 계속한다",posix,async t=>{
  const s=await fakePane(t,{stray:true});
  assert.ok(await moving(s.lines));
  const before=await sessionProcs(s.id,s.roots);
  assert.ok(before.includes(await s.stray()),"따로 떨어진 작업도 이 세션의 것이다");
  await freezeSession(s.id,s.roots);
  await wait(100);
  assert.equal(await moving(s.lines),false,"멈춘 뒤에는 한 줄도 쓰지 않는다");
  await thawSession(s.id,s.roots);
  assert.ok(await moving(s.lines));
  assert.deepEqual((await sessionProcs(s.id,s.roots)).sort(),before.sort());
  assert.equal((await readFile(join(s.dir,"log"),"utf8")).includes("ended"),false,"런처 셸이 자식의 멈춤을 종료로 읽지 않는다");
});

test("끝내면 멈춰 둔 것과 떨어져 나간 작업까지 모두 사라진다",posix,async t=>{
  const s=await fakePane(t,{stray:true}), stray=await s.stray();
  await freezeSession(s.id,s.roots);
  assert.equal(await killSessionProcs(s.id,s.roots),true);
  assert.deepEqual(await sessionProcs(s.id,s.roots),[]);
  assert.equal(pidAlive(stray),false);
  assert.equal(await moving(s.lines),false);
});

test("번호가 같아도 시작 시각이 다르면 남의 프로세스로 보고 건드리지 않는다",posix,async t=>{
  const s=await fakePane(t);
  const other="box-lease-0badf00d";
  assert.deepEqual(await sessionProcs(other,[{pid:s.roots[0].pid,born:"Thu Jan  1 00:00:00 2026"}]),[]);
  assert.equal(await killSessionProcs(other,[{pid:s.roots[0].pid,born:"Thu Jan  1 00:00:00 2026"}]),true);
  assert.ok(await moving(s.lines));
});

test("임대가 끝난 시도만 멈추고, 잡는 사이 갱신됐으면 그대로 둔다",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"lease-rec-")); t.after(()=>rm(dir,{recursive:true,force:true}));
  const rec=(leaseUntil:number|null)=>({...blankRecord(session()),attempt:"a",leaseUntil});
  const due=rec(100), alive=rec(300), free=rec(null), renewed=rec(100);
  for (const r of [due,alive,free,renewed]) await writeRecord(r,dir);
  const frozen:string[]=[];
  let renewing=true;
  const now=()=>200;
  const freeze=async(id:string)=>{ frozen.push(id); return [1]; };
  // 목록을 읽은 뒤 갱신이 먼저 자리를 잡는다.
  const racing=withRecord(renewed.session,async r=>{ while(renewing) await wait(5); return {next:{...r!,leaseUntil:900},value:0}; },dir);
  const run=enforceLeases(dir,now,freeze);
  await wait(60); renewing=false; await racing;
  assert.deepEqual(await run,[due.session]);
  assert.deepEqual(frozen,[due.session]);
  assert.equal((await readRecord(due.session,dir))?.frozen,"lease");
  assert.equal((await readRecord(renewed.session,dir))?.frozen,null);
  assert.deepEqual(await enforceLeases(dir,now,freeze),[],"이미 멈춘 것은 다시 멈추지 않는다");
});

test("감시는 에이전트 없이 따로 돌며 만료된 세션을 2초 안에 멈춘다",posix,async t=>{
  const s=await fakePane(t), dir=join(s.dir,"exec");
  await writeRecord({...blankRecord(s.id),attempt:"a",procs:s.roots,leaseUntil:Date.now()+1500},dir);
  const running=async()=>Number((await readFile(join(dir,"guard.pid"),"utf8")).split(" ")[0]);
  assert.equal(await ensureGuard(dir),true,"돌고 있는 것을 확인한 다음에 답한다");
  const pid=await running(); t.after(()=>{ try { process.kill(pid,"SIGKILL"); } catch { /* 이미 끝났다 */ } });
  assert.equal(await ensureGuard(dir),true); assert.equal(await running(),pid,"이미 돌고 있으면 하나 더 띄우지 않는다");
  assert.ok(await moving(s.lines),"만료 전에는 멈추지 않는다");
  const due=(await readRecord(s.id,dir))!.leaseUntil!;
  assert.ok(await until(async()=>(await readRecord(s.id,dir))?.frozen==="lease"));
  assert.ok(Date.now()-due<2000,`만료 뒤 ${Date.now()-due}ms`);
  assert.equal(await moving(s.lines),false);
});

test("같은 번호의 세션이 다른 tmux 서버에서 돌면 건드리지 않는다",posix,async t=>{
  // 옮긴 세션은 번호가 같다. 중앙과 노드가 한 컴퓨터에 있을 때 옛 자리를 끝내면서 새 자리까지 끝내면 안 된다.
  const id=session(), kids=["/a,1","/b,2"].map(m=>spawn(process.execPath,["-e","setInterval(()=>{},1e3)"],{stdio:"ignore",detached:true,env:{...process.env,LIVELY_SESSION_ID:id,TMUX:m+",0"}}));
  t.after(()=>{ for (const k of kids) try { process.kill(-k.pid!,"SIGKILL"); } catch { /* 이미 끝났다 */ } });
  await wait(200); const [a,b]=kids.map(k=>k.pid!), gone={pid:2**22-1,born:null,mux:"/a,1"}; // 판은 이미 닫히고 떨어진 작업만 남은 모양
  assert.deepEqual(await sessionProcs(id,[gone]),[a]); assert.deepEqual(await sessionProcs(id,[{...gone,mux:undefined}]),[],"어느 서버인지 모르면 어느 것도 이 판의 것으로 보지 않는다"); assert.deepEqual(await sessionProcs(id,[],"/a,1"),[a],"뿌리를 모르면 서버를 따로 준다");
  assert.equal(await killSessionProcs(id,[gone]),true); assert.equal(pidAlive(b!),true);
});

test("감시가 뜨지 못하면 있다고 답하지 않고, 번호만 같은 다른 프로그램도 감시로 읽지 않는다",posix,async t=>{
  const dir=await mkdtemp(join(tmpdir(),"lease-none-")); t.after(()=>rm(dir,{recursive:true,force:true}));
  assert.equal(await ensureGuard(dir,"/usr/bin/false"),false);
  // 재부팅 뒤 같은 번호를 다른 프로그램이 받은 모양. 감시라면 매초 시각을 새로 한다.
  await writeFile(join(dir,"guard.pid"),process.pid+" dev"); await utimes(join(dir,"guard.pid"),new Date(0),new Date(0));
  assert.equal(await ensureGuard(dir,"/usr/bin/false"),false);
});

test("읽을 수 없는 기록은 없는 것으로 치지 않는다",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"lease-bad-")); t.after(()=>rm(dir,{recursive:true,force:true}));
  const id=session();
  assert.equal(await readRecord(id,dir),null);
  await writeFile(join(dir,id+".json"),"{");
  await assert.rejects(readRecord(id,dir));
  await assert.rejects(readRecord("../x",dir));
});
