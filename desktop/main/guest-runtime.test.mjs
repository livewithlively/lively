import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp,realpath,rm,writeFile,readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { guestRuntime,validSnapshot } from "./guest-runtime.mjs";
import { guestPackage,installGuest,verifyArtifact } from "./guest-install.mjs";
import { guestControl } from "./guest-control.mjs";
import { macGuest,provisionWindowsGuest } from "./guest-platforms.mjs";
import { trayMenuModel } from "./tray-menu.mjs";

const idle={version:1,executorReady:true,observed:true,busy:false,restore:false,pendingInput:false,
  pendingApproval:false,reservations:0,sandboxes:0,mounts:0,persistent:false};
async function folder(t) {
  const d=await realpath(await mkdtemp(join(tmpdir(),"liv-guest-")));
  t.after(()=>rm(d,{recursive:true,force:true}));
  return d;
}
function rig() {
  const status={clock:0,signals:{},proof:{...idle},starts:0,stops:0};
  const machine={
    status:async()=>status.running?"running":"stopped",
    start:async()=>{status.starts++;status.running=true;return "started";},
    stop:async()=>{status.stops++;status.running=false;},
    snapshot:async()=>status.proof,
    probe:async()=>({version:1,isolated:true,harness:"codex",initialized:true,reclaimed:true}),
  };
  const runtime=guestRuntime({install:async()=>machine,clock:()=>status.clock,signals:()=>status.signals,wait:async()=>{},idleMs:10});
  return {status,runtime,machine};
}
test("배포물 누락·해시 불일치·취소 시 VM 정보를 기록하지 않는다",async t=>{
  const root=await folder(t),image=join(root,"image"),binary=join(root,"helper");
  await writeFile(image,"sample");await writeFile(binary,"sample");
  const digest=createHash("sha256").update("sample").digest("hex");
  await verifyArtifact(binary,digest);
  const pkg={platform:"darwin",image,binary,imageSha256:"0".repeat(64),helperSha256:digest};
  await assert.rejects(installGuest({pkg,root}),/wrong-artifact/);
  await assert.rejects(readFile(join(root,"instance.json")),/ENOENT/);
  const controller=new AbortController();controller.abort();
  await assert.rejects(installGuest({pkg,root,signal:controller.signal}),{name:"AbortError"});
  const noPackage=async()=>{ throw Object.assign(Error(),{code:"ENOENT"}); };
  const spec={platform:"darwin",arch:"arm64",resources:root};
  assert.equal(await guestPackage({...spec,manifest:noPackage}),null);
  await assert.rejects(guestPackage({...spec,manifest:async()=>JSON.stringify({version:2})}),/bad-manifest/);
  const file=await guestPackage({...spec,manifest:async()=>JSON.stringify({...pkg,version:1})});
  assert.equal(file.image,join(root,"guest","darwin-arm64","linux.img"));
});
test("준비 창을 취소하거나 설치 파일이 없으면 가상 머신을 기동하지 않는다",async()=>{
  for(const choice of [-1,2,1,"absent"]){
    const {runtime,status}=rig();
    const settings=guestControl({runtime,account:()=>"org",probe:async()=>"available",
      bundle:async()=>choice==="absent"?null:{platform:"darwin"},dialog:{
        showMessageBox:async()=>({response:choice}),showOpenDialog:async()=>({canceled:true}),
      }});
    await settings.open();assert.equal(status.starts,0);
  }
});
test("승인된 폴더와 선택한 권한만 사용한다. 로그인 계정이 바뀌면 준비를 해제한다",async()=>{
  let workspace="first",requested=null;
  const responses=[1,0,0];
  const runtime={phase:()=>requested?"ready":"off",prepare:async(_,folders)=>{requested=folders;return "ready";},revoke:async()=>{requested=null;}};
  const settings=guestControl({runtime,account:()=>workspace,probe:async()=>"available",bundle:async()=>({platform:"darwin"}),
    pin:async path=>({path,identity:"first",write:false}),
    dialog:{showMessageBox:async()=>({response:responses.shift()}),showOpenDialog:async()=>({filePaths:["/chosen"]})}});
  await settings.open();
  assert.deepEqual(requested,[{path:"/chosen",identity:"first",write:false}]);
  workspace="second";await settings.tick();assert.equal(requested,null);
});
test("실행기 응답이 불확실할 때 준비 완료나 강제 종료로 표시하지 않는다",async()=>{
  for(const invalid of [{busy:null},{sandboxes:-1},{reservations:"0"},{version:2},{executorReady:false},{observed:false}]) {
    const {runtime,status}=rig();
    Object.assign(status.proof,invalid);assert.equal(validSnapshot(status.proof),false);
    assert.equal(await runtime.prepare({}),"failed");assert.equal(status.stops,0);
    assert.equal(runtime.phase(),"draining");
    status.proof={...idle};await runtime.tick();
    assert.equal(runtime.phase(),"off");assert.equal(status.stops,1);
  }
});
test("기동 중 중복·취소는 기동 완료 뒤 회수하고 다시 준비하지 않는다",async()=>{
  const {runtime,status,machine}=rig();
  let ready,finish;
  const pending=new Promise(resolve=>{ready=resolve;});
  machine.start=()=>new Promise(resolve=>{status.running=true;ready();finish=()=>resolve("started");});
  const work=runtime.prepare({});
  await pending;
  assert.equal(await runtime.prepare({}),"busy");
  assert.equal(await runtime.revoke(),"cancelling");finish();
  assert.equal(await work,"cancelled");assert.equal(runtime.phase(),"off");assert.equal(status.stops,1);
});
test("사용 중에는 유휴 반환을 보류하고 배터리 전환 시 새 실행을 막는다",async()=>{
  const {runtime,status}=rig();
  status.signals={lowPower:true};
  assert.equal(await runtime.prepare({}),"power");assert.equal(status.starts,0);
  status.signals={};
  assert.equal(await runtime.prepare({}),"ready");
  status.proof.pendingApproval=true;status.clock=1000;await runtime.tick();
  assert.equal(status.stops,0);
  status.signals={battery:true};await runtime.tick();
  assert.equal(runtime.phase(),"draining");assert.equal(status.stops,0);
  status.proof.pendingApproval=false;await runtime.tick();
  assert.equal(status.stops,1);
});
test("윈도우 VM 등록은 새 디스크 사본만 사용한다",async()=>{
  let copied=false;
  const name="liv-000000000001",id="66840000-1111-2222-3333-444444444444",home="C:\\Liv\\"+name;
  const result=await provisionWindowsGuest({name,home,image:"C:\\release\\linux.vhdx",
    make:async(_,opts)=>assert.equal(opts.recursive,false),
    copy:async(_,destination,flags)=>{assert.equal(destination,home+"\\linux.vhdx");assert.ok(flags);copied=true;},
    run:async(_bin,args)=>{
      const script=args.at(-1);
      assert.ok(copied);assert.doesNotMatch(script,/Remove-VM|Start-VM|Stop-VM|Enable-Windows|wsl/i);
      if(script.includes("New-VM -Name")) {assert.match(script,/SecureBoot/);return id;}
      return "Off";
    }});
  assert.equal(result,id);
});
test("맥 신규 생성 시 기본 공유를 막고 승인되지 않은 마운트는 부팅 전 거절한다",{skip:process.platform==="win32"},async t=>{
  const home=await folder(t),name="liv-000000000001",calls=[];
  let created=false;
  const vm=macGuest({name,home,binary:"/mock/limactl",image:"/dist/linux.img",imageSha256:"1".repeat(64),run:async(_,args,opts)=>{
    calls.push(args[0]);assert.equal(opts.env.LIMA_HOME,home);
    if(args[0]==="list") return created?JSON.stringify({vmType:"vz",name,dir:join(home,name),status:"Stopped",
      config:{mounts:[{location:"/other",writable:true}]}}):"";
    if(args[0]==="create") {created=true;assert.ok(args.includes("--mount-none"));assert.ok(args.includes("--containerd=none"));}
    return "";
  }});
  await assert.rejects(vm.start(),/invalid-mounts/);
  assert.deepEqual(calls,["list","create","list"]);
});
test("로그아웃 후에도 기기에 남은 VM을 회수할 수 있다",()=>{
  for(const guestPhase of ["preparing","ready","unconfirmed"]){
    assert.equal(trayMenuModel({guestPhase}).find(item=>item.id==="guest-revoke")?.enabled,true);
  }
});
test("앱 종료 시 이미 시작된 기동의 응답 뒤 회수를 확인한다",async()=>{
  const {machine,runtime,status}=rig();
  let begin,finish;
  const started=new Promise(r=>{begin=r;});
  machine.start=()=>new Promise(r=>{status.running=true;begin();finish=()=>r("started");});
  const preparing=runtime.prepare({});
  await started;
  const quit=runtime.shutdown();
  finish();
  assert.equal(await preparing,"cancelled");
  await quit;
  assert.equal(status.stops,1);
  assert.equal(runtime.phase(),"off");
});
test("유휴 회수 후에는 기동·상태 요청을 반복하지 않는다",async()=>{
  const {runtime,status}=rig();
  assert.equal(await runtime.prepare({}),"ready");
  status.clock=10;
  await runtime.tick();await runtime.tick();
  assert.equal(runtime.phase(),"off");
  assert.equal(status.stops,1);assert.equal(status.starts,1);
});
test("맥의 기존 게스트가 완전히 정지했을 때만 승인한 폴더로 교체한다",{skip:process.platform==="win32"},async t=>{
  const home=await folder(t),name="liv-000000000002",calls=[];
  let state="Running",mounts=[{location:"/old",writable:true}];
  const vm=macGuest({name,home,binary:"/mock/limactl",image:"/dist/linux.img",imageSha256:"1".repeat(64),run:async(_,args)=>{
    calls.push(args[0]);
    if (args[0]==="list") return JSON.stringify({vmType:"vz",name,dir:join(home,name),status:state,config:{mounts}});
    if (args[0]==="edit") { assert.ok(args.includes("--mount-none"));mounts=[]; }
    if (args[0]==="start") state="Running";
    if (args[0]==="shell") return JSON.stringify(idle);
    return "";
  }});
  await assert.rejects(vm.start(),/invalid-mounts/);
  assert.deepEqual(calls,["list"]);
  state="Stopped";await vm.start();
  assert.deepEqual(await vm.snapshot(),idle);
  assert.deepEqual(calls,["list","list","edit","list","list","start","list","list","shell"]);
});

import { guestIdentity,guestQuitAllowed } from "./guest-control.mjs";
import { recoverGuest } from "./guest-install.mjs";

test("같은 서버에서 계정·로그인 판·기기 연결 중 하나만 바뀌어도 동의가 끝난다",async()=>{
  const first={gateway:"https://example.invalid",member:"one",generation:2,binding:"slot"};
  for (const change of [{member:"two"},{generation:3},{binding:"other"}]) {
    const {runtime,status}=rig();
    let current=first;
    const settings=guestControl({runtime,account:()=>guestIdentity(current),
      probe:async()=>"available",bundle:async()=>({platform:"darwin"}),
      dialog:{showMessageBox:async()=>({response:0})}});
    await settings.open();assert.equal(runtime.phase(),"ready");
    current={...first,...change};
    await settings.tick();assert.equal(runtime.phase(),"off");assert.equal(status.stops,1);
  }
});
test("미회수 상태가 남으면 종료 전 폴더 권한과 자원 사용을 알리고 유지가 기본이다",async()=>{
  const active={phase:"draining",folders:2,writable:true};
  let seen;
  const dialog={showMessageBox:async spec=>{seen=spec;return {response:0};}};
  const runtime={shutdown:async()=>{},remaining:()=>active};
  assert.equal(await guestQuitAllowed(runtime,dialog),false);
  assert.equal(seen.cancelId,0);assert.equal(seen.defaultId,0);
  assert.match(seen.detail,/2개/);assert.match(seen.detail,/읽기·쓰기/);assert.match(seen.detail,/메모리/);
  const accept={showMessageBox:async()=>({response:1})};
  assert.equal(await guestQuitAllowed(runtime,accept),true);
  runtime.remaining=()=>({phase:"off"});
  assert.equal(await guestQuitAllowed(runtime,{showMessageBox:async()=>assert.fail()}),true);
});
test("종료 대기 시간이 지났다고 강제 종료하지 않는다",async()=>{
  const runtime={shutdown:()=>new Promise(()=>{}),remaining:()=>({phase:"unconfirmed",folders:null})};
  const dialog={showMessageBox:async spec=>{assert.match(spec.detail,/연결이 남아/);return {response:0};}};
  assert.equal(await guestQuitAllowed(runtime,dialog,1),false);
});
test("앱을 다시 띄우면 승인·작업이 끝날 때까지 기다리고 VM 종료·폴더 해제·기록 정리를 순차 확인한다",async()=>{
  const calls=[];
  let proof={...idle,pendingApproval:true};
  const machine={
    status:async()=>"running",start:async()=>assert.fail("회수 중에 기동"),
    snapshot:async()=>proof,stop:async()=>{calls.push("stop");},
    detach:async()=>{calls.push("detach");},clear:async()=>{calls.push("clear");},
  };
  const runtime=guestRuntime({reopen:async()=>({machine,confirmed:true,folders:1,writable:false})});
  assert.equal(await runtime.recover(),"draining");
  assert.deepEqual(runtime.remaining(),{phase:"draining",folders:1,writable:false});
  assert.equal(await runtime.prepare({}),"busy");
  proof=null;await runtime.tick();assert.deepEqual(calls,[]);
  proof={...idle};await runtime.tick();
  assert.deepEqual(calls,["stop","detach","clear"]);assert.equal(runtime.phase(),"off");
});
test("게스트 관리 도구가 없으면 회수 표시와 기록을 남기고 신규 실행을 막는다",async()=>{
  let offline=true;
  const runtime=guestRuntime({reopen:async()=>{
    if (offline) throw Error("unavailable");
    return {machine:{status:async()=>"stopped",clear:async()=>{}},folders:0,writable:false};
  }});
  assert.equal(await runtime.recover(),"unconfirmed");
  assert.equal(await runtime.prepare({}),"busy");
  offline=false;await runtime.tick();assert.equal(runtime.phase(),"off");
});
test("게스트 기동 기록이 디스크에 남고 기존 인스턴스만 회수하며 경로와 동의를 복원하지 않는다",{skip:process.platform==="win32"},async t=>{
  const root=await folder(t);
  const pkg={platform:"darwin",image:join(root,"linux.img"),binary:join(root,"helper"),imageSha256:"2".repeat(64)};
  const verify=async()=>{};
  const options={pkg,root,verify};
  const machine=await installGuest(options);
  await machine.claim();
  await machine.confirm();
  const log=await readFile(join(root,"reclaim.json"),"utf8");
  assert.equal(log.includes(root),false);
  const other=await installGuest(options);
  await assert.rejects(other.claim(),{code:"EEXIST"});
  const params={root,verify,bundle:async()=>pkg,mac:({recoveryHash})=>{
    assert.equal(recoveryHash,JSON.parse(log).mountHash);
    return {status:async()=>"stopped",start:async()=>assert.fail("복원 중 시작")};
  }};
  const record=await recoverGuest(params);
  assert.equal(record.machine.start,undefined);
  const runtime=guestRuntime({root,reopen:()=>recoverGuest(params)});
  assert.equal(await runtime.recover(),"off");
  assert.equal(await recoverGuest(params),null);
});

import { mountFingerprint } from "./guest-platforms.mjs";

test("재시작 후에는 이전 VM의 종료를 확인하고 폴더 연결을 해제한 뒤에만 회수 기록을 비운다",{skip:process.platform==="win32"},async t=>{
  const home=await folder(t),name="liv-000000000003",calls=[];
  let status="Running",mounts=[{location:"/approved",writable:true}];
  const machine=macGuest({home,name,binary:"/mock/limactl",
    recoveryHash:mountFingerprint([{path:"/approved",write:true}]),
    run:async(_bin,args)=>{
      if (args[0]==="list") return JSON.stringify({vmType:"vz",name,dir:join(home,name),status,config:{mounts}});
      calls.push(args[0]);
      if (args[0]==="shell") return JSON.stringify(idle);
      if (args[0]==="stop") status="Stopped";
      if (args[0]==="edit") {
        assert.equal(status,"Stopped");assert.ok(args.includes("--mount-none"));mounts=[];
      }
      return "";
    }});
  await assert.rejects(machine.start(),/recovery-only/);
  machine.clear=async()=>{assert.equal(mounts.length,0);calls.push("clear");};
  const runtime=guestRuntime({reopen:async()=>({machine,confirmed:true,folders:1,writable:true})});
  await runtime.recover();
  assert.equal(runtime.phase(),"off");
  assert.deepEqual(calls,["shell","stop","edit","clear"]);
});
test("연결 해제가 실패한 경우 기록을 보존하고 해제만 다시 시도한다",async()=>{
  let disconnected=false,stop=0,clear=0;
  const machine={status:async()=>"stopped",stop:async()=>{stop++;},clear:async()=>{clear++;},
    detach:async()=>{if (!disconnected) throw Error("unconfirmed");}};
  const runtime=guestRuntime({reopen:async()=>({machine,confirmed:true,folders:1,writable:false})});
  assert.equal(await runtime.recover(),"unconfirmed");
  assert.equal(clear,0);
  disconnected=true;
  await runtime.tick();
  assert.equal(clear,1);assert.equal(stop,0);assert.equal(runtime.phase(),"off");
});
test("부팅 성공을 기록하지 않은 채 앱이 종료되면 다음 실행에서도 기동 소유권을 추정하지 않는다",{skip:process.platform==="win32"},async t=>{
  const root=await folder(t);
  const pkg={platform:"darwin",image:join(root,"linux.img"),binary:join(root,"helper"),imageSha256:"2".repeat(64)};
  const verify=async()=>{};
  const machine=await installGuest({pkg,root,verify});
  await machine.claim();
  const calls=[];
  let state="running";
  const reopen=()=>recoverGuest({root,verify,bundle:async()=>pkg,mac:()=>({
    status:async()=>state,snapshot:async()=>{calls.push("snapshot");return idle;},
    stop:async()=>calls.push("stop"),detach:async()=>calls.push("detach"),
  })});
  const old=await reopen();
  assert.equal(old.confirmed,false);
  assert.equal(old.machine.stop,undefined);
  const runtime=guestRuntime({root,reopen});
  assert.equal(await runtime.recover(),"unconfirmed");
  await runtime.tick();
  await runtime.shutdown();
  assert.deepEqual(calls,[]);
  assert.ok(await reopen());
  state="stopped";
  await runtime.tick();
  assert.equal(await reopen(),null);
  assert.deepEqual(calls,[]);
});
test("기동마다 다른 기록을 사용하며 예전 프로세스가 다음 시도의 기기를 종료하거나 기록을 삭제하지 않는다",{skip:process.platform==="win32"},async t=>{
  const root=await folder(t);
  const pkg={platform:"darwin",image:join(root,"linux.img"),binary:join(root,"helper"),imageSha256:"2".repeat(64)};
  const verify=async()=>{};
  const first=await installGuest({pkg,root,verify});
  await first.claim();
  await first.confirm();
  const calls=[];
  const previous=await recoverGuest({root,verify,bundle:async()=>pkg,mac:()=>({stop:async()=>calls.push("stop")})});
  assert.equal(previous.confirmed,true);
  await first.clear();
  const next=await installGuest({pkg,root,verify});
  await next.claim();
  await next.confirm();
  await assert.rejects(previous.machine.stop(),/changed-claim/);
  await assert.rejects(previous.machine.clear(),/changed-claim/);
  await assert.rejects(first.confirm(),/changed-claim/);
  assert.deepEqual(calls,[]);
  await next.clear();
});
