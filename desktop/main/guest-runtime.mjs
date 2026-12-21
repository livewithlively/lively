// 승인·배치 준비는 Electron 메인에서만 받는다. 준비 중과 실패 시에는 로컬 실행을 알리지 않는다.
import { guestHost,verifyFolders } from "./guest-host.mjs";
import { installGuest,recoverGuest } from "./guest-install.mjs";
import { setTimeout as pause } from "node:timers/promises";

export function validSnapshot(s) {
  return s?.version===1 && s.executorReady===true && s.observed===true &&
    ["busy","restore","pendingInput","pendingApproval","persistent"].every(k=>typeof s[k]==="boolean") &&
    ["reservations","sandboxes","mounts"].every(k=>Number.isSafeInteger(s[k]) && s[k]>=0);
}

const constrained=s=>s.battery || s.pressure || s.lowPower;
export function guestRuntime({root,install=installGuest,reopen=recoverGuest,notify=()=>{},signals=()=>({}),clock=Date.now,wait=pause,idleMs}) {
  let instance=null,pending=null,phase="off",checking=false,settled=Promise.resolve(),recovering=null;
  const update=p=>{ phase=p;notify(p); };
  const remaining=()=>({phase,folders:instance?.count??null,writable:instance?.writable??null});

  function track(machine,folders,count=folders.length,writable=folders.some(m=>m.write)) {
    const snapshot=async()=>{
      const s=await machine.snapshot();
      if (!validSnapshot(s)) throw Error("unconfirmed");
      return s;
    };
    const host=guestHost({machine,snapshot,folders,clock,idleMs});
    return {host,machine,snapshot,folders,count,writable,closing:null};
  }

  // 종료 확인과 마운트 해제를 둘 다 마치기 전에는 기동 전 기록을 지우지 않는다.
  const finish=async (obj,stopped=false)=>{
    if (instance!==obj) return phase;
    if (obj.closing) return obj.closing;
    update("draining");
    obj.closing=(async()=>{
      try {
        if (!stopped && !["absent","stopped"].includes(await obj.machine.status()) &&
            await obj.host.revoke()!=="stopped") return phase;
        await obj.machine.detach?.();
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
      const {host,snapshot}=obj;
      await host.enable();
      signal.throwIfAborted();
      if (constrained(signals())) throw Error("power");
      await machine.claim?.();
      instance=obj;
      signal.throwIfAborted();
      if (await host.acquire("prepare",signals())!=="acquired") throw Error("not-running");
      try {
        // 윈도우에서 VM이 Running이어도 게스트 소켓을 아직 못 여는 시간이 있다.
        for (let i=0;i<6;i++) {
          signal.throwIfAborted();
          try { await snapshot(); break; }
          catch (e) { if (i===5) throw e; await wait(1500,undefined,{signal}); }
        }
        await verifyFolders(folders,root);
        signal.throwIfAborted();
        if (constrained(signals())) throw Error("power");
      } finally {
        // 준비 작업은 샌드박스를 만들지 않는다. 실제 세션 유무는 별도 조회로 판정한다.
        await host.release("prepare","gone");
      }
      signal.throwIfAborted();
      update("ready");
      return phase;
    } catch (e) {
      if (obj && instance===obj) await finish(obj);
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
