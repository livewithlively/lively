import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp,mkdir,realpath,rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { guestRuntime,validProbe } from "./guest-runtime.mjs";
import { macGuest,windowsGuest,mountFingerprint } from "./guest-platforms.mjs";
import { pinFolder } from "./guest-host.mjs";

const idle={version:1,executorReady:true,observed:true,busy:false,restore:false,pendingInput:false,
  pendingApproval:false,reservations:0,sandboxes:0,mounts:0,persistent:false};
const proof={version:1,isolated:true,harness:"codex",initialized:true,reclaimed:true};
const macTest=(name,fn)=>test(name,{skip:process.platform==="win32"},fn);
const noWait=async()=>{};

function rig(options={}) {
  const log=[];
  const state={power:{},phase:"stopped",snapshot:idle,proof};
  const machine={
    status:async()=>state.phase,
    start:async()=>{log.push("start");state.phase="running";return "started";},
    stop:async()=>{log.push("stop");state.phase="stopped";},
    claim:async()=>{log.push("claim");},
    detach:async()=>{log.push("detach");},
    clear:async()=>{log.push("clear");},
    snapshot:async()=>{log.push("status");return state.snapshot;},
    probe:async signal=>{log.push("probe");signal.throwIfAborted();return state.proof;},
  };
  const phases=[];
  const runtime=guestRuntime({install:async()=>machine,signals:()=>state.power,wait:noWait,
    notify:p=>phases.push(p),...options});
  return {runtime,machine,state,log,phases};
}

test("상태 요청만 재시도하며 시험 요청과 회수 뒤 유휴 확인이 끝나야 준비된다",async()=>{
  const {runtime,machine,log,phases}=rig();
  let tries=0;
  machine.snapshot=async()=>{
    log.push("status");
    if (++tries<3) throw Error("not-connected");
    return idle;
  };
  assert.equal(await runtime.prepare({}),"ready");
  assert.deepEqual(log,["claim","start","status","status","status","probe","status"]);
  assert.deepEqual(phases,["preparing","ready"]);
  await runtime.tick();
  await runtime.shutdown();
  assert.equal(log.filter(v=>v==="probe").length,1);
  assert.deepEqual(log.slice(-3),["stop","detach","clear"]);
});
test("격리·코덱스 초기화·회수 증명은 정확한 형식으로 받고 부가 지표는 무시한다",async()=>{
  assert.ok(validProbe({...proof,elapsedMs:15}));
  for (const result of [null,{},idle,...Object.keys(proof).map(key=>({...proof,[key]:undefined})),
      {...proof,version:"1"},{...proof,isolated:"true"},{...proof,harness:"other"},
      {...proof,initialized:1},{...proof,reclaimed:false}]) {
    const {runtime,state,log,phases}=rig();
    state.proof=result;
    assert.equal(validProbe(result),false);
    assert.equal(await runtime.prepare({}),"failed");
    assert.equal(log.filter(v=>v==="probe").length,1);
    assert.ok(!phases.includes("ready"));
    assert.equal(runtime.phase(),"off");
  }
});
test("시험 부품이 없거나 명령이 실패하면 상태 조회만으로 성공하지 않는다",async()=>{
  for (const missing of [false,true]) {
    const {runtime,machine,log,phases}=rig();
    if (missing) delete machine.probe;
    else machine.probe=async()=>{log.push("probe");throw Error("not-implemented");};
    assert.equal(await runtime.prepare({}),"failed");
    assert.equal(log.filter(v=>v==="probe").length,missing?0:1);
    assert.ok(!phases.includes("ready"));
  }
});
test("기존 기동·상태 불명·기동 경합에서는 시험·종료·폴더 작업을 하지 않는다",async()=>{
  for (const phase of ["running","unknown","race"]) {
    const {runtime,state,machine,log}=rig();
    if (phase==="race") machine.start=async()=>{state.phase="running";return "already-running";};
    else state.phase=phase;
    assert.equal(await runtime.prepare({}),"failed");
    assert.deepEqual(log,phase==="race"?["claim","clear"]:[]);
    assert.equal(runtime.phase(),"off");
  }
});
test("준비 전 사용 중이면 시험을 거절하고 준비 후 잔여 작업이 확인되면 보호한다",async()=>{
  for (const busy of [{busy:true},{restore:true},{pendingInput:true},{pendingApproval:true},{persistent:true},
      {reservations:1},{sandboxes:1},{mounts:1},{observed:false},{executorReady:false},{busy:"false"}]) {
    for (const before of [true,false]) {
      const {runtime,state,machine,log,phases}=rig();
      if (before) state.snapshot={...idle,...busy};
      else machine.probe=async()=>{log.push("probe");state.snapshot={...idle,...busy};return proof;};
      assert.equal(await runtime.prepare({}),"failed");
      assert.equal(log.includes("probe"),!before);
      assert.equal(runtime.phase(),"draining");
      assert.ok(!log.includes("stop")&&!phases.includes("ready"));
      state.snapshot=idle;
      await runtime.tick();
      assert.equal(runtime.phase(),"off");
      assert.deepEqual(log.slice(-3),["stop","detach","clear"]);
    }
  }
});
test("사용 중 취소·제한 시간 초과 뒤 늦은 응답으로 준비되지 않으며 확인 전까지 종료를 보류한다",async()=>{
  for (const cancel of [true,false]) {
    const {runtime,machine,state,phases,log}=rig({probeTimeoutMs:cancel?30_000:10});
    let begin,finish,signal;
    const started=new Promise(resolve=>{begin=resolve;});
    machine.probe=s=>new Promise(resolve=>{finish=resolve;signal=s;begin();});
    const job=runtime.prepare({});
    await started;
    assert.equal(await runtime.prepare({}),"busy");
    if (cancel) assert.equal(await runtime.revoke(),"cancelling");
    assert.equal(await job,cancel?"cancelled":"failed");
    assert.ok(signal.aborted);
    assert.equal(runtime.phase(),"draining");
    await runtime.tick();
    assert.ok(!log.includes("stop"));
    state.snapshot={...idle,sandboxes:1};
    finish(proof);
    await Promise.resolve();
    await runtime.tick();
    assert.equal(runtime.phase(),"draining");
    assert.ok(!log.includes("stop"));
    state.snapshot=idle;
    await runtime.tick();
    assert.equal(runtime.phase(),"off");
    assert.ok(!phases.includes("ready"));
  }
});
test("상태 확인이 끝나기 전 동의 철회나 절전 전환이 있으면 시험을 생략한다",async()=>{
  for (const revoke of [true,false]) {
    const {runtime,state,machine,log}=rig();
    let first=true;
    machine.snapshot=async()=>{
      if (first) {
        first=false;
        if (revoke) await runtime.revoke();
        else state.power={battery:true};
      }
      return idle;
    };
    assert.equal(await runtime.prepare({}),revoke?"cancelled":"failed");
    assert.ok(!log.includes("probe"));
    assert.equal(runtime.phase(),"off");
  }
});
test("재기동 회수 시 기동과 시험 및 신규 VM 회수 예외를 다시 요청하지 않는다",async()=>{
  const {state,log,machine}=rig();
  state.phase="running";
  state.snapshot={...idle,executorReady:false};
  machine.stopIfUninitialized=async()=>{log.push("unsafe");return true;};
  const runtime=guestRuntime({reopen:async()=>({machine,confirmed:true,folders:0,writable:false})});
  assert.equal(await runtime.recover(),"draining");
  await runtime.tick();
  assert.deepEqual(log,["status","status"]);
  state.snapshot=idle;
  await runtime.tick();
  assert.deepEqual(log.slice(-4),["status","stop","detach","clear"]);
});

async function macRig(t,{initial="",status=()=>JSON.stringify(idle),missing=false,probe=()=>JSON.stringify(proof)}={}) {
  const root=await realpath(await mkdtemp(join(tmpdir(),"liv-probe-")));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const name="liv-000000000123",home=join(root,"vz"),project=join(root,"project");
  await mkdir(home,{mode:0o700});
  await mkdir(project);
  const mounts=[await pinFolder(project)];
  const log=[],calls=[];
  let guest=initial,shared=Boolean(initial);
  const run=async(binary,args,options)=>{
    assert.equal(binary,"/mock/limactl");
    assert.equal(options.env.LIMA_HOME,home);
    const [cmd]=args;
    if (cmd==="list") return guest?JSON.stringify({
      name,vmType:"vz",dir:join(home,name),status:guest,config:{mounts:shared?[{location:project,writable:false}]:[]},
    }):"";
    calls.push({args,options});
    if (cmd==="shell") {
      if (args[4]==="/usr/bin/test") {
        log.push("missing");
        if (!missing) throw Error("not-proven");
        return "";
      }
      log.push(args[5]);
      return args[5]==="status"?status():probe();
    }
    log.push(cmd);
    if (cmd==="create") { guest="Stopped";shared=true; }
    if (cmd==="start") guest="Running";
    if (cmd==="stop") guest="Stopped";
    if (cmd==="edit") {assert.equal(guest,"Stopped");shared=false;}
    return "";
  };
  const options={binary:"/mock/limactl",image:"/mock/linux.img",imageSha256:"1".repeat(64),home,name,mounts,run};
  const machine=macGuest(options);
  machine.clear=async()=>{assert.equal(shared,false);log.push("clear");};
  const runtime=guestRuntime({wait:noWait,install:async()=>machine});
  return {runtime,machine,mounts,log,calls,options};
}

macTest("맥은 고정 인자로 한 번만 시험하고 회수 전용 기기는 직접 시험할 수 없다",async t=>{
  const {runtime,log,mounts,calls,options}=await macRig(t);
  assert.equal(await runtime.prepare({},mounts),"ready");
  assert.deepEqual(log,["create","start","status","probe","status"]);
  const invocation=calls.find(c=>c.args[5]==="probe");
  assert.deepEqual(invocation.args,["shell","--workdir=/",options.name,"--","/usr/local/bin/lively-guest","probe","--json"]);
  assert.equal(invocation.options.timeout,120_000);
  assert.ok(invocation.options.signal);
  const recovered=macGuest({...options,recoveryHash:mountFingerprint(mounts)});
  await assert.rejects(recovered.probe(),/recovery-only/);
  await runtime.shutdown();
  assert.deepEqual(log.slice(-3),["stop","edit","clear"]);
  assert.equal(log.filter(k=>k==="probe").length,1);
});
macTest("실행 파일 부재를 증명한 새 맥 VM만 정상 종료하고 공유를 해제한다",async t=>{
  const {runtime,log,mounts,calls,options}=await macRig(t,{status:()=>{throw Error("ssh");},missing:true});
  assert.equal(await runtime.prepare({},mounts),"failed");
  assert.equal(runtime.phase(),"off");
  assert.ok(!log.includes("probe"));
  assert.deepEqual(log.slice(-4),["missing","stop","edit","clear"]);
  assert.deepEqual(calls.find(c=>c.args[4]==="/usr/bin/test").args,
    ["shell","--workdir=/",options.name,"--","/usr/bin/test","!","-e","/usr/local/bin/lively-guest"]);
  assert.deepEqual(calls.find(c=>c.args[0]==="stop").args,["stop",options.name]);
  assert.ok(calls.find(c=>c.args[0]==="edit").args.includes("--mount-none"));
});
macTest("응답 실패만으로 종료하지 않으며 사용 중·형식 오류·기존 VM은 신규 회수에서 제외한다",async t=>{
  const unreachable=()=>{throw Error("unreachable");};
  for (const setup of [
    {status:unreachable},
    {status:unreachable,missing:true,initial:"Stopped"},
    {status:()=>"{",missing:true},
    {status:()=>JSON.stringify({...idle,busy:true}),missing:true},
    {status:()=>JSON.stringify({...idle,executorReady:false,sandboxes:1}),missing:true},
    {status:()=>JSON.stringify({...idle,executorReady:false}),missing:true,initial:"Stopped"},
  ]) {
    const {runtime,log,mounts}=await macRig(t,setup);
    assert.equal(await runtime.prepare({},mounts),"failed");
    assert.equal(runtime.phase(),"draining");
    await runtime.tick();
    assert.ok(!log.some(k=>["probe","stop","edit","clear"].includes(k)));
    assert.equal(log.filter(k=>k==="missing").length,setup.missing?0:1);
  }
});
macTest("시험을 호출한 뒤 실행기가 사라져도 파일 부재만으로 정리하지 않는다",async t=>{
  let sent=false;
  const {runtime,log,mounts}=await macRig(t,{
    status:()=>{if (sent) throw Error("lost");return JSON.stringify(idle);},
    probe:()=>{sent=true;throw Error("lost");},missing:true,
  });
  assert.equal(await runtime.prepare({},mounts),"failed");
  assert.equal(runtime.phase(),"draining");
  assert.ok(!log.some(k=>["missing","stop","edit","clear"].includes(k)));
});

function windowsRig(newlyProvisioned,status=idle) {
  const id="66840000-1111-2222-3333-444444444444",binary="C:\\mock\\guestctl.exe";
  const calls=[];
  let state="Off";
  const machine=windowsGuest({id,binary,home:"C:\\guest\\liv-000000000123",newlyProvisioned,
    run:async(file,args,options)=>{
      if (file===binary) {
        calls.push({args,options});
        return JSON.stringify(args[0]==="probe"?proof:status);
      }
      const script=args.at(-1);
      assert.doesNotMatch(script,/TurnOff|Force|Remove-VM/i);
      if (script.includes("Start-VM")) state="Running";
      if (script.includes("Stop-VM")) state="Off";
      return state;
    }});
  return {id,calls,machine,runtime:guestRuntime({install:async()=>machine,wait:noWait})};
}
test("윈도우 전용 도구에도 같은 증명을 요청하며 가상 머신 식별자를 고정한다",async()=>{
  const {id,calls,runtime}=windowsRig(true);
  assert.equal(await runtime.prepare({}),"ready");
  assert.deepEqual(calls.map(c=>c.args[0]),["status","probe","status"]);
  assert.deepEqual(calls[1].args,["probe","--vm-id",id,"--json"]);
  assert.equal(calls[1].options.timeout,120_000);
  assert.ok(calls[1].options.signal);
  await runtime.shutdown();
  assert.equal(runtime.phase(),"off");
});
test("윈도우는 새로 등록한 첫 기동에서 유휴·위탁 불가를 재확인한 경우에만 예외로 정리한다",async()=>{
  for (const fresh of [true,false]) {
    const {calls,runtime,machine}=windowsRig(fresh,{...idle,executorReady:false});
    assert.equal(await runtime.prepare({}),"failed");
    assert.equal(runtime.phase(),fresh?"off":"draining");
    assert.ok(calls.every(c=>c.args[0]==="status"));
    assert.equal(await machine.status(),fresh?"stopped":"running");
  }
});
test("기동 기록 직후 동의를 철회하면 같은 시점에 다른 곳에서 기동한 VM을 종료하지 않는다",async()=>{
  const {runtime,machine,state,log}=rig();
  machine.claim=async()=>{
    log.push("claim");
    state.phase="running";
    await runtime.revoke();
  };
  assert.equal(await runtime.prepare({}),"cancelled");
  assert.deepEqual(log,["claim","clear"]);
  assert.equal(state.phase,"running");
});
test("잘못된 상태 응답은 일시적인 접속 지연으로 간주하지 않는다",async()=>{
  const {runtime,machine,log}=rig();
  let first=true;
  machine.snapshot=async()=>{
    if (first) {first=false;throw SyntaxError("bad-json");}
    return idle;
  };
  assert.equal(await runtime.prepare({}),"failed");
  assert.ok(!log.includes("probe"));
  assert.equal(runtime.phase(),"off");
});
test("기동 결과가 불명확하면 나중에 유휴로 보여도 다른 프로세스의 VM을 정리하지 않는다",async()=>{
  for (const failure of ["list-failed","unknown","confirm-failed"]) {
    const {runtime,machine,state,log}=rig();
    machine.start=async()=>{
      state.phase="running";
      if (failure==="list-failed") throw Error("status-unavailable");
      return failure==="unknown"?undefined:"started";
    };
    machine.confirm=async()=>{throw Error("write-failed");};
    machine.stopIfUninitialized=async()=>{log.push("unsafe");return true;};
    assert.equal(await runtime.prepare({}),"failed");
    assert.equal(runtime.phase(),"unconfirmed");
    await runtime.tick();
    await runtime.shutdown();
    assert.deepEqual(log,["claim"]);
    assert.equal(state.phase,"running");
    state.phase="stopped";
    await runtime.tick();
    assert.deepEqual(log,["claim","clear"]);
    assert.equal(runtime.phase(),"off");
  }
});
macTest("맥 기동 직전 다른 프로세스가 켜거나 상태 확인이 실패하면 기동·종료를 시도하지 않는다",async t=>{
  for (const race of ["started-by-other","list-failed"]) {
    const {options,mounts}=await macRig(t,{initial:"Stopped"});
    let reads=0;
    const actions=[];
    const machine=macGuest({...options,run:async(_,args)=>{
      if (args[0]!=="list") { actions.push(args[0]);throw Error("unexpected"); }
      reads++;
      if (reads===3 && race==="list-failed") throw Error("list-failed");
      return JSON.stringify({vmType:"vz",name:options.name,dir:join(options.home,options.name),
        status:reads<3?"Stopped":"Running",config:{mounts:[{location:mounts[0].path,writable:false}]}});
    }});
    const runtime=guestRuntime({install:async()=>machine,wait:noWait});
    assert.equal(await runtime.prepare({},mounts),"failed");
    await runtime.tick();
    assert.deepEqual(actions,[]);
  }
});
