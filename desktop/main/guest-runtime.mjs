// 승인·배치 준비는 Electron 메인에서만 받는다. 준비 중과 실패 시에는 로컬 실행을 알리지 않는다.
import { canStopGuest,guestHost,verifyFolders } from "./guest-host.mjs";
import { installGuest,recoverGuest } from "./guest-install.mjs";
import { setTimeout as pause } from "node:timers/promises";

export function validSnapshot(s) {
  return s?.version===1 && s.executorReady===true && s.observed===true &&
    ["busy","restore","pendingInput","pendingApproval","persistent"].every(k=>typeof s[k]==="boolean") &&
    ["reservations","sandboxes","mounts"].every(k=>Number.isSafeInteger(s[k]) && s[k]>=0);
}

export function validProbe(s) {
  return s?.version===1 && s.isolated===true && s.harness==="codex" &&
    s.initialized===true && s.reclaimed===true;
}

// 시험 명령은 재시도하지 않는다. 취소 후에도 호스트 도구가 끝나지 않았다면
// 응답이 늦게 돌아와도 준비 완료로 전환하지 않고 다음 회수 확인까지 VM을 보호한다.
async function probeOnce(obj,signal,timeoutMs) {
  signal.throwIfAborted();
  const timer=new AbortController();
  const deadline=setTimeout(()=>timer.abort(),timeoutMs);
  const stop=AbortSignal.any([signal,timer.signal]);
  let abort;
  const cancelled=new Promise((_,reject)=>{
    abort=()=>reject(stop.reason);
    stop.addEventListener("abort",abort,{once:true});
  });
  try {
    obj.probing=true;
    const work=(async()=>{
      try { return await obj.machine.probe(stop); }
      finally { obj.probing=false; }
    })();
    const result=await Promise.race([work,cancelled]);
    stop.throwIfAborted();
    if (!validProbe(result)) throw Error("unconfirmed-probe");
  } finally {
    clearTimeout(deadline);
    stop.removeEventListener("abort",abort);
  }
}

async function releasePreparation(obj) {
  if (obj.probing) return "protected";
  if (!obj.preparing) return;
  obj.preparing=false;
  // 여기서 끝난 것은 호스트의 준비 요청뿐이다. 남은 샌드박스는 release가
  // 별도로 조회하며 유휴 상태를 확인하지 못하면 회수를 보류한다.
  return obj.host.release("prepare","gone");
}

const constrained=s=>s.battery || s.pressure || s.lowPower;
export function guestRuntime({root,install=installGuest,reopen=recoverGuest,notify=()=>{},signals=()=>({}),clock=Date.now,wait=pause,idleMs,probeTimeoutMs=120_000}) {
  let instance=null,pending=null,phase="off",checking=false,settled=Promise.resolve(),recovering=null;
  const update=p=>{ phase=p;notify(p); };
  const remaining=()=>({phase,folders:instance?.count??null,writable:instance?.writable??null});

  function track(machine,folders,count=folders.length,writable=folders.some(m=>m.write)) {
    const snapshot=async()=>{
      const s=await machine.snapshot();
      if (!validSnapshot(s)) throw Error("unconfirmed");
      return s;
    };
    const obj={machine,snapshot,folders,count,writable,closing:null,probing:false,preparing:false,ownsMachine:false,bootUncertain:false};
    const start=async()=>{
      // start 요청만으로는 소유권을 얻지 않는다. 상태 조회가 실패한 뒤 다른
      // 프로세스가 기동했을 수 있어, 나중에 running을 보더라도 추정하지 않는다.
      obj.bootUncertain=true;
      const outcome=await machine.start();
      if (outcome==="already-running") {
        obj.bootUncertain=false;
        throw Error("already-running");
      }
      if (outcome!=="started") throw Error("unconfirmed-start");
      await machine.confirm?.();
      obj.ownsMachine=true;
      obj.bootUncertain=false;
    };
    obj.host=guestHost({machine:{...machine,start},snapshot,folders,clock,idleMs});
    return obj;
  }

  // 종료 확인과 마운트 해제를 둘 다 마치기 전에는 기동 전 기록을 지우지 않는다.
  const finish=async (obj,stopped=false,failedStartup=false)=>{
    if (instance!==obj) return phase;
    if (obj.closing) return obj.closing;
    update("draining");
    obj.closing=(async()=>{
      try {
        if (obj.probing) return phase;
        if (obj.bootUncertain) {
          // 확인되지 않은 기기는 실행기 호출·종료·마운트 편집 없이 관찰만 한다.
          // 폴더가 남지 않은 정지 상태까지 확인된 뒤에만 기록을 없앤다.
          const state=await obj.machine.status(false,true);
          if (!["absent","stopped"].includes(state)) throw Error("unconfirmed-start");
        }
        if (obj.ownsMachine) {
          await releasePreparation(obj);
          const state=stopped?"stopped":await obj.machine.status();
          if (!["running","absent","stopped"].includes(state)) throw Error("unknown-vm");
          if (state==="running" && await obj.host.revoke()!=="stopped") {
            // 새로 만들었고 위탁이 한 번도 가능하지 않았다는 증거가 있어야 한다.
            // 재기동 시나 주기적인 회수에서는 이 예외를 적용하지 않는다.
            if (!failedStartup || !await obj.machine.stopIfUninitialized?.()) return phase;
          }
          await obj.machine.detach?.();
        }
        await obj.machine.clear?.();
        instance=null;
        update("off");
      } catch { update("unconfirmed"); }
      return phase;
    })();
    try { return await obj.closing; } finally { obj.closing=null; }
  };

  async function recover() {
    if (recovering) return recovering;
    if (pending || instance) return phase;
    update("recovering");
    recovering=(async()=>{
      try {
        const old=await reopen({root});
        if (!old) { update("off");return phase; }
        instance=track(old.machine,[],old.folders,old.writable);
        instance.ownsMachine=old.confirmed===true;
        instance.bootUncertain=!instance.ownsMachine;
        return await finish(instance);
      } catch { update("unconfirmed");return phase; }
    })();
    try { return await recovering; } finally { recovering=null; }
  }

  async function prepare(pkg,folders=[]) {
    if (pending || instance || phase!=="off") return "busy";
    if (constrained(signals())) return "power";
    let resolve;
    settled=new Promise(done=>{ resolve=done; });
    pending=new AbortController();
    const {signal}=pending;
    update("preparing");
    let obj;
    try {
      await verifyFolders(folders,root);
      signal.throwIfAborted();
      const machine=await install({pkg,root,folders,signal});
      signal.throwIfAborted();
      obj=track(machine,folders);
      const {host}=obj;
      await host.enable();
      signal.throwIfAborted();
      if (constrained(signals())) throw Error("power");
      // 이미 실행 중인 기기에는 시험을 보내지 않고, 종료나 폴더 변경도 하지 않는다.
      if (!["absent","stopped","rebind"].includes(await machine.status(true))) throw Error("already-running");
      signal.throwIfAborted();
      await machine.claim?.();
      instance=obj;
      signal.throwIfAborted();
      if (await host.acquire("prepare",signals())!=="acquired") throw Error("not-running");
      obj.preparing=true;
      // 부팅 직후 게스트 소켓이 열리기까지 상태 요청만 재시도한다.
      let current;
      for (let i=0;i<6;i++) {
        signal.throwIfAborted();
        try { current=await machine.snapshot(); break; }
        catch (e) {
          if (i===5 || e instanceof SyntaxError) throw e;
          await wait(1500,undefined,{signal});
        }
      }
      if (!validSnapshot(current) || !canStopGuest(current)) throw Error("in-use");
      await verifyFolders(folders,root);
      if (constrained(signals())) throw Error("power");
      await probeOnce(obj,signal,probeTimeoutMs);
      if (await releasePreparation(obj)!=="idle") throw Error("not-idle");
      await verifyFolders(folders,root);
      signal.throwIfAborted();
      if (constrained(signals())) throw Error("power");
      update("ready");
      return phase;
    } catch (e) {
      if (obj && instance===obj) await finish(obj,false,true);
      if (!instance) update(e?.code==="EEXIST"?"unconfirmed":"off");
      return signal.aborted?"cancelled":"failed";
    } finally { pending=null;resolve(); }
  }

  async function revoke() {
    if (pending) { pending.abort(); update("cancelling");return phase; }
    if (!instance && phase!=="off") return recover();
    return instance?finish(instance):phase;
  }

  async function tick() {
    if (!instance && phase==="unconfirmed") return recover();
    if (!instance || pending || checking || recovering) return;
    checking=true;
    const obj=instance;
    try {
      if (phase!=="ready") return await finish(obj);
      if (["stopped","absent"].includes(await obj.machine.status())) return await finish(obj,true);
      await verifyFolders(obj.folders,root);
      if (constrained(signals())) return await finish(obj);
      await obj.snapshot();
      if (await obj.host.tick()==="stopped") await finish(obj,true);
    } catch { await finish(obj); }
    finally { checking=false; }
  }
  async function shutdown() {
    await revoke();
    await settled;
    return remaining();
  }
  return {prepare,recover,revoke,tick,shutdown,remaining,phase:()=>phase};
}
