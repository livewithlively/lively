// 승인·배치 준비는 Electron 메인에서만 받는다. 준비 중과 실패 시에는 로컬 실행을 알리지 않는다.
import { guestHost,verifyFolders } from "./guest-host.mjs";
import { installGuest } from "./guest-install.mjs";
import { setTimeout as pause } from "node:timers/promises";

export function validSnapshot(s) {
  return s?.version===1 && s.executorReady===true && s.observed===true &&
    ["busy","restore","pendingInput","pendingApproval","persistent"].every(k=>typeof s[k]==="boolean") &&
    ["reservations","sandboxes","mounts"].every(k=>Number.isSafeInteger(s[k]) && s[k]>=0);
}

const constrained=s=>s.battery || s.pressure || s.lowPower;
export function guestRuntime({root,install=installGuest,notify=()=>{},signals=()=>({}),clock=Date.now,wait=pause,idleMs}) {
  let instance=null,pending=null,phase="off",checking=false,settled=Promise.resolve();
  const update=p=>{ phase=p;notify(p); };

  const finish=async obj=>{
    if (instance!==obj) return phase;
    update("draining");
    try {
      if (await obj.host.revoke()==="stopped") { instance=null; update("off"); }
    } catch { update("unconfirmed"); }
    return phase;
  };
  async function prepare(pkg,folders=[]) {
    if (pending || instance) return "busy";
    if (constrained(signals())) return "power";
    let resolve;
    settled=new Promise(done=>{ resolve=done; });
    pending=new AbortController();
    const {signal}=pending;
    update("preparing");
    let obj;
    try {
      const machine=await install({pkg,root,folders,signal});
      signal.throwIfAborted();
      const snapshot=async()=>{
        const s=await machine.snapshot();
        if (!validSnapshot(s)) throw Error("unconfirmed");
        return s;
      };
      const host=guestHost({machine,snapshot,folders,clock,idleMs});
      obj={host,machine,snapshot,folders};
      await host.enable();
      signal.throwIfAborted();
      if (constrained(signals())) throw Error("power");
      instance=obj;
      if (await host.acquire("prepare",signals())!=="acquired") throw Error("not-running");
      try {
        // 윈도우에서 VM이 Running이어도 게스트 소켓을 아직 못 여는 시간이 있다.
        for (let i=0;i<6;i++) {
          signal.throwIfAborted();
          try { await snapshot(); break; }
          catch (e) { if (i===5) throw e; await wait(1500,undefined,{signal}); }
        }
        await verifyFolders(folders);
        signal.throwIfAborted();
        if (constrained(signals())) throw Error("power");
      } finally {
        // 준비 작업은 샌드박스를 만들지 않는다. 실제 세션 유무는 별도 조회로 판정한다.
        await host.release("prepare","gone");
      }
      signal.throwIfAborted();
      update("ready");
      return phase;
    } catch {
      if (obj && instance===obj) {
        try {
          if (["absent","stopped"].includes(await obj.machine.status())) instance=null;
        } catch { /* 상태 불명은 강제로 끄지 않는다. */ }
        if (instance===obj) await finish(obj);
      }
      if (!instance) update("off");
      return signal.aborted?"cancelled":"failed";
    } finally { pending=null;resolve(); }
  }

  async function revoke() {
    if (pending) { pending.abort(); update("cancelling");return phase; }
    return instance?finish(instance):phase;
  }

  async function tick() {
    if (!instance || pending || checking) return;
    checking=true;
    const obj=instance;
    try {
      if (["stopped","absent"].includes(await obj.machine.status())) {
        if (instance===obj) { instance=null;update("off"); }
        return;
      }
      if (phase!=="ready") return await finish(obj);
      await verifyFolders(obj.folders);
      if (constrained(signals())) return await finish(obj);
      await obj.snapshot();
      if (await obj.host.tick()==="stopped" && instance===obj) { instance=null;update("off"); }
    } catch { await finish(obj); }
    finally { checking=false; }
  }
  async function shutdown() {
    await revoke();
    await settled;
  }
  return {prepare,revoke,tick,shutdown,phase:()=>phase};
}
