import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough,Writable } from "node:stream";
import { setImmediate as nextTurn } from "node:timers/promises";
import test from "node:test";
import { guestRuntime } from "./guest-runtime.mjs";
import { whpxGuest } from "./guest-whpx.mjs";

const dir="C:\\Lively Test\\bundle";
const idle={version:1,observed:true,executorReady:true,busy:false,reservations:0,sandboxes:0,
  mounts:0,restore:false,pendingInput:false,pendingApproval:false,persistent:false};
const proof={version:1,isolated:true,harness:"codex",initialized:true,reclaimed:true};
const reply=obj=>"LIV_REPLY "+JSON.stringify(obj)+"\r\n";
function vm({ready=true,onCommand,confirmKill=true}={}) {
  const child=Object.assign(new EventEmitter(),{
    pid:42,stdout:new PassThrough(),writes:[],kills:[],calls:[],
    send(data) { child.stdout.write(data); },
    exit() { child.emit("exit",0,null); },
    kill(signal) {
      child.kills.push(signal);
      if (confirmKill) queueMicrotask(child.exit);
      return true;
    },
    spawn(...args) {
      child.calls.push(args);
      if (ready) queueMicrotask(()=>{
        child.send("firmware\r\nkernel\nLIV_R");
        child.send("EADY\r\r");
        child.send("\n");
      });
      return child;
    },
  });
  child.stdin=new Writable({write(data,_,done) {
    const command=data.toString();
    child.writes.push(command);
    done();
    queueMicrotask(()=>{
      if (onCommand) return onCommand(command,child);
      if (command==="stop\n") return child.exit();
      const line=reply(command==="status\n"?idle:proof);
      child.send(line.slice(0,8));
      child.send(line.slice(8));
    });
  }});
  return child;
}
function machine(child,options={}) {
  return whpxGuest({dir,spawn:child.spawn,bootMs:500,statusMs:500,probeMs:500,stopMs:500,reapMs:100,...options});
}

test("고정 WHPX 묶음에서 격리 증명과 유휴 상태까지 확인하고 해제한다",async()=>{
  const child=vm(),phases=[];
  const runtime=guestRuntime({
    install:async({signal})=>machine(child,{signal}),
    wait:async()=>{},notify:p=>phases.push(p),
  });
  assert.equal(await runtime.prepare({}),"ready");
  assert.deepEqual(runtime.remaining(),{phase:"ready",folders:0,writable:false});
  assert.equal(await runtime.revoke(),"off");
  assert.deepEqual(phases,["preparing","ready","draining","off"]);
  assert.deepEqual(child.writes,["status\n","probe\n","status\n","status\n","stop\n"]);
  assert.deepEqual(child.kills,[]);
  assert.equal(child.calls.length,1);
  const [exe,args,config]=child.calls[0];
  assert.equal(exe,dir+"\\qemu-system-x86_64.exe");
  assert.deepEqual(args,[
    "-no-user-config","-nodefaults","-no-reboot","-display","none","-monitor","none","-nic","none",
    "-machine","pc","-accel","whpx","-cpu","qemu64,-svm","-smp","2","-m","3072",
    "-L",".","-bios","bios-256k.bin","-serial","stdio","-kernel","linux","-initrd","guest.img",
    "-append","console=ttyS0,115200 quiet panic=1 rdinit=/init",
  ]);
  const {env,...options}=config;
  assert.deepEqual(options,{cwd:dir,shell:false,windowsHide:true,stdio:["pipe","pipe","ignore"]});
  const SystemRoot=process.env.SystemRoot||"C:\\Windows";
  assert.deepEqual({...env},{
    SystemRoot,PATH:SystemRoot+"\\System32",SYSTEMDRIVE:SystemRoot.slice(0,2),WINDIR:SystemRoot,
    HOMEDRIVE:"",HOMEPATH:"",LOGONSERVER:"",TEMP:"",USERDOMAIN:"",USERNAME:"",USERPROFILE:"",
    NODE_V8_COVERAGE:undefined,
  });
  assert.equal(Object.getPrototypeOf(env),null);
});

test("로컬 절대 경로가 아니거나 시작 전에 취소한 경우 프로세스를 만들지 않는다",async()=>{
  const child=vm();
  for (const invalid of ["guest",".","Z:relative","\\\\host\\share","C:\\","C:\\guest\\..\\other","C:\\x:ads"]) {
    assert.throws(()=>machine(child,{dir:invalid}),/invalid-guest-dir/);
  }
  const guest=machine(child,{signal:AbortSignal.abort()});
  await assert.rejects(guest.start(),{name:"AbortError"});
  assert.equal(await guest.status(),"absent");
  assert.equal(child.calls.length,0);
});

test("부팅 중 EOF·프로세스 오류·시한 초과·순서 오류에는 연결한 프로세스만 회수한다",async()=>{
  for (const fail of [c=>c.stdout.end(),c=>c.emit("error",Error("error")),()=>{},
    c=>c.send(reply(idle)),c=>c.send("LIV_READY\nLIV_READY\n")]) {
    const child=vm({ready:false}),guest=machine(child,{bootMs:10});
    const start=guest.start();
    fail(child);
    await assert.rejects(start);
    assert.equal(await guest.status(),"stopped");
    assert.deepEqual(child.kills,["SIGKILL"]);
  }
});

test("spawn 실패와 실제 프로세스의 종료 미확인을 구분한다",async()=>{
  const child=vm({ready:false,confirmKill:false}),guest=machine(child,{reapMs:5});
  const started=guest.start();
  child.emit("error",Error("failure"));
  child.emit("close");
  await assert.rejects(started);
  assert.equal(await guest.status(),"unknown");
  assert.equal(await guest.stopIfUninitialized(),false);
  assert.equal(await guest.start(),"already-running");
  await assert.rejects(guest.detach(),/unconfirmed-stop/);
  child.exit();
  assert.equal(await guest.status(),"stopped");
  const missing=vm({ready:false,confirmKill:false}),failed=machine(missing);
  missing.pid=undefined;
  const attempt=failed.start();
  missing.emit("error",Error("not found"));
  missing.emit("close",-1);
  await assert.rejects(attempt);
  assert.equal(await failed.status(),"stopped");
});

test("부팅 로그와 응답의 누적 바이트 상한을 경계값까지 확인한다",async()=>{
  for (const extra of [0,1]) {
    const child=vm({ready:false}),guest=machine(child);
    const boot=guest.start();
    const tail="\nLIV_READY\n";
    child.send("X".repeat(262144-tail.length+extra));
    child.send(tail);
    if (extra) {
      await assert.rejects(boot);
      assert.equal(await guest.status(),"stopped");
    } else {
      assert.equal(await boot,"started");
      await guest.stop();
    }
    const server=vm({onCommand(){}});
    const second=machine(server);
    await second.start();
    const status=second.snapshot();
    const body=reply(idle);
    server.send("LIV_REPLY ");
    server.send(" ".repeat(8192-body.length+extra));
    server.send(body.slice("LIV_REPLY ".length));
    if (extra) await assert.rejects(status);
    else assert.deepEqual(await status,idle);
    server.exit();
  }
});

test("다른 종류·중복·누락·잘못된 응답과 대기 중이지 않은 메시지 뒤에는 명령을 보내지 않는다",async()=>{
  for (const data of [reply(proof),reply({...idle,...proof}),reply(idle)+reply(idle),
    reply(idle).replace('"busy":false','"busy":true,"busy":false'),
    reply(idle)+"LIV","LIV_REPLY {bad}\n","LIV_READY\n","unknown\n"]) {
    const child=vm({onCommand:()=>child.send(data)}),guest=machine(child);
    await guest.start();
    await assert.rejects(guest.snapshot(),/guest-disconnected/);
    await assert.rejects(guest.probe(),/guest-unavailable/);
    assert.deepEqual(child.writes,["status\n"]);
  }
  const child=vm(),guest=machine(child);
  await guest.start();
  child.send(reply(idle));
  await assert.rejects(guest.snapshot());
  assert.deepEqual(child.writes,[]);
});

test("동시 요청은 쓰지 않고 LIV_ERROR 한 줄은 현재 요청에만 적용한다",async()=>{
  const child=vm({onCommand(){}}),guest=machine(child);
  assert.equal(await guest.start(),"started");
  assert.equal(await guest.start(),"already-running");
  const probe=guest.probe();
  await assert.rejects(guest.snapshot(),/guest-unavailable/);
  await assert.rejects(guest.stop(),/guest-unavailable/);
  child.send("LIV_ERROR\r\n");
  await assert.rejects(probe,/guest-command-failed/);
  const status=guest.snapshot();
  child.send(reply(idle));
  assert.deepEqual(await status,idle);
  assert.deepEqual(child.writes,["probe\n","status\n"]);
  child.exit();
});

test("상태 요청이 만료된 뒤 도착한 이전 프로세스의 응답은 새 기동에서 무시한다",async()=>{
  const first=vm({onCommand(){}}),second=vm({onCommand(){}});
  const children=[first,second];
  const guest=machine(first,{spawn:()=>children.shift().spawn(),statusMs:10});
  await guest.start();
  await assert.rejects(guest.snapshot(),/guest-disconnected/);
  assert.equal(await guest.status(),"stopped");
  assert.equal(await guest.start(),"started");
  const status=guest.snapshot();
  first.send(reply({...idle,busy:true}));
  first.exit();
  second.send(reply(idle));
  assert.deepEqual(await status,idle);
  assert.deepEqual(first.kills,["SIGKILL"]);
  assert.deepEqual(second.kills,[]);
  second.exit();
});

test("종료 응답이나 EOF만으로 종료 완료를 보고하지 않으며 이후 실제 종료를 확인한다",async()=>{
  const child=vm({onCommand:()=>{
    child.send("LIV_REPLY {}\r\nshutdown\r\n");
    child.stdout.end();
  }});
  const guest=machine(child,{stopMs:10});
  await guest.start();
  await assert.rejects(guest.stop(),/unconfirmed-stop/);
  assert.equal(await guest.status(),"unknown");
  await assert.rejects(guest.detach());
  assert.deepEqual(child.kills,[]);
  child.exit();
  assert.equal(await guest.status(),"stopped");
  await guest.detach();
});

test("실행 확인 중 준비를 취소하면 늦은 성공에도 준비 완료로 전환하지 않는다",async()=>{
  let signalProbe;
  const probing=new Promise(resolve=>{signalProbe=resolve;});
  const child=vm({onCommand:command=>{
    if (command==="probe\n") signalProbe();
    else child.send(reply(idle));
  }});
  const phases=[];
  const runtime=guestRuntime({install:async({signal})=>machine(child,{signal}),
    wait:async()=>{},notify:p=>phases.push(p)});
  const result=runtime.prepare({});
  await probing;
  assert.equal(await runtime.revoke(),"cancelling");
  child.send(reply(proof));
  assert.equal(await result,"cancelled");
  // 준비 취소 통보가 회수 확인보다 먼저 올 수 있다.
  await nextTurn();
  await runtime.tick();
  assert.equal(runtime.phase(),"off");
  assert.ok(!phases.includes("ready"));
  assert.deepEqual(child.kills,["SIGKILL"]);
});

test("유휴 회수와 실행 중 보호를 구분하고 강제 종료하지 않는다",async()=>{
  let busy=false,time=0;
  const child=vm({onCommand:command=>{
    if (command==="stop\n") return child.exit();
    child.send(reply(command==="probe\n"?proof:{...idle,busy}));
  }});
  const runtime=guestRuntime({install:async()=>machine(child),clock:()=>time,idleMs:10});
  assert.equal(await runtime.prepare({}),"ready");
  busy=true;
  time=10;
  await runtime.tick();
  assert.equal(runtime.phase(),"ready");
  assert.ok(!child.writes.includes("stop\n"));
  busy=false;
  await runtime.tick();
  time=20;
  await runtime.tick();
  assert.equal(runtime.phase(),"off");
  assert.equal(child.writes.at(-1),"stop\n");
  assert.deepEqual(child.kills,[]);
});

test("준비 후 프로세스가 사라지면 다음 점검에서 해제한다",async()=>{
  const child=vm(),runtime=guestRuntime({install:async()=>machine(child)});
  assert.equal(await runtime.prepare({}),"ready");
  child.exit();
  await runtime.tick();
  assert.equal(runtime.phase(),"off");
  assert.deepEqual(child.writes,["status\n","probe\n","status\n"]);
  assert.deepEqual(child.kills,[]);
});

test("실행 확인이 응답하지 않거나 다른 명령의 응답이 오면 준비를 중단한다",async()=>{
  for (const wrong of [true,false]) {
    const child=vm({onCommand:cmd=>{
      if (wrong || cmd==="status\n") child.send(reply(idle));
    }});
    const runtime=guestRuntime({install:async()=>machine(child,{probeMs:10}),wait:async()=>{}});
    assert.equal(await runtime.prepare({}),"failed");
    assert.equal(runtime.phase(),"off");
    assert.deepEqual(child.writes,["status\n","probe\n"]);
    assert.deepEqual(child.kills,["SIGKILL"]);
  }
});
