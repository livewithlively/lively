// 준비 확인 전용 VM. 세션·호스트 폴더·네트워크를 연결하는 명령은 없다.
import { spawn as spawnChild } from "node:child_process";
import { win32 } from "node:path";

const args=[
  "-no-user-config","-nodefaults","-no-reboot","-display","none","-monitor","none","-nic","none",
  "-machine","pc","-accel","whpx","-cpu","qemu64,-svm","-smp","2","-m","3072",
  "-L",".","-bios","bios-256k.bin","-serial","stdio","-kernel","linux","-initrd","guest.img",
  "-append","console=ttyS0,115200 quiet panic=1 rdinit=/init",
];

function decode(line,op) {
  if (!line.startsWith("LIV_REPLY ")) throw Error("unexpected-reply");
  const raw=line.slice("LIV_REPLY ".length).trim();
  const reply=JSON.parse(raw);
  // 전용 게스트가 JSON.stringify로 쓴 원문만 받는다. 같은 키가 두 번 오면 유휴로 오인하지 않는다.
  if (JSON.stringify(reply)!==raw) throw Error("noncanonical-reply");
  // 최종 유휴·격리 판정은 guest-runtime이 한다. 여기서는 다른 명령의 응답을 거부한다.
  if (reply?.version!==1 || (op==="status"
    ? typeof reply.observed!=="boolean" || "initialized" in reply
    : typeof reply.initialized!=="boolean" || "observed" in reply)) throw Error("wrong-reply");
  return reply;
}

// 응답에 요청 번호가 없으므로 한 번에 한 명령만 보낸다. 동기화를 잃은 연결은
// 폐기하며, 뒤늦은 응답이나 종료 이벤트가 다음 기동에 영향을 줄 수 없다.
function serialLink(child,{bootMs,statusMs,probeMs,stopMs,reapMs}) {
  let state="boot",pending=null,partial="",remaining=0;
  let exited;
  const gone=new Promise(resolve=>{ exited=resolve; });

  function finish(error,value) {
    const job=pending;
    if (!job) return;
    pending=null;
    clearTimeout(job.timer);
    job.signal?.removeEventListener("abort",disconnect);
    if (error) job.reject(Error(error));
    else job.resolve(value);
  }
  function onExit() {
    state="stopped";
    finish("guest-exited");
    exited();
  }
  function disconnect() {
    if (state==="stopped" || state==="broken" || state==="stopping") return;
    state="broken";
    finish("guest-disconnected");
    child.stdin.destroy();
    // 이 앱이 직접 띄운 시험 전용 자식이다. 다른 VM이나 PID를 조회하지 않는다.
    try { child.kill("SIGKILL"); } catch {}
  }
  async function awaitExit(ms) {
    if (state==="stopped") return true;
    let timer;
    try {
      await Promise.race([gone,new Promise(resolve=>{ timer=setTimeout(resolve,ms); })]);
      return state==="stopped";
    } finally { clearTimeout(timer); }
  }
  function onData(chunk) {
    if (state==="stopped" || state==="broken" || state==="stopping") return;
    remaining-=chunk.length;
    if (!pending || remaining<0) return disconnect();
    const data=chunk.toString("latin1");
    if (!data.includes("\n")) { partial+=data;return; }
    const lines=(partial+data).split("\n");
    partial=lines.pop();
    for (let i=0;i<lines.length;i++) {
      const raw=lines[i];
      if (state==="boot" && !raw.startsWith("LIV_")) continue;
      if (i!==lines.length-1 || partial) return disconnect();
      let end=raw.length;
      while (end && raw[end-1]==="\r") end--;
      const line=raw.slice(0,end);
      if (state==="boot") {
        if (line!=="LIV_READY") return disconnect();
        state="running";
        finish(null,"started");
      } else if (line==="LIV_ERROR") {
        finish("guest-command-failed");
      } else {
        try { finish(null,decode(line,pending.op)); }
        catch { disconnect(); }
      }
    }
  }

  child.once("exit",onExit);
  child.once("close",()=>{
    // spawn 실패 시에는 exit가 없다. 파이프가 닫힌 것만으로는 종료로 보지 않는다.
    if (child.pid==null || child.exitCode!=null || child.signalCode!=null) onExit();
    else disconnect();
  });
  child.on("error",disconnect);
  child.stdin.on("error",disconnect).once("close",disconnect);
  child.stdout.on("error",disconnect).once("end",disconnect).once("close",disconnect);
  child.stdout.on("data",onData);

  async function request(op,ms,signal) {
    signal?.throwIfAborted();
    if (pending || state!==(op==="boot"?"boot":"running")) throw Error("guest-unavailable");
    remaining=op==="boot"?262144:8192;
    try {
      return await new Promise((resolve,reject)=>{
        pending={resolve,reject,op,signal,timer:setTimeout(disconnect,ms)};
        signal?.addEventListener("abort",disconnect,{once:true});
        if (op==="boot") return;
        try { child.stdin.write(op+"\n","ascii",error=>{ if (error) disconnect(); }); }
        catch { disconnect(); }
      });
    } catch (e) {
      if (state==="broken") await awaitExit(reapMs);
      throw e;
    }
  }

  async function stop() {
    if (state==="stopped") return;
    if (pending || state!=="running") throw Error("guest-unavailable");
    state="stopping";
    // 종료 중 시리얼의 ACK, 오류, EOF 모두 종료 증명이 아니다.
    try { child.stdin.write("stop\n","ascii"); } catch { child.stdin.destroy(); }
    if (!await awaitExit(stopMs)) {
      child.stdin.destroy();
      throw Error("unconfirmed-stop");
    }
  }
  return {
    boot:signal=>request("boot",bootMs,signal),
    status:()=>state==="boot" || state==="broken" || state==="stopping"?"unknown":state,
    snapshot:signal=>request("status",statusMs,signal),
    probe:signal=>request("probe",probeMs,signal),
    stop,
  };
}

// dir은 설치기에서 검증한 단일 묶음 디렉터리다.
export function whpxGuest({dir,signal,spawn=spawnChild,bootMs=90_000,statusMs=12_000,
  probeMs=110_000,stopMs=10_000,reapMs=2_000}) {
  if (typeof dir!=="string" || !/^[a-z]:\\[^\\]/i.test(dir) || win32.normalize(dir)!==dir ||
      /[:\x00-\x1f]/.test(dir.slice(2))) throw Error("invalid-guest-dir");
  const SystemRoot=process.env.SystemRoot || "C:\\Windows";
  if (!/^[a-z]:\\Windows$/i.test(SystemRoot)) throw Error("unsupported-windows-root");
  // libuv src/win/process.c의 required_vars는 생략한 항목을 부모에서 채운다.
  // 개인 값은 명시적으로 비우고 Node의 커버리지 경로 복사도 막는다.
  const env=Object.freeze({
    __proto__:null,SystemRoot,PATH:win32.join(SystemRoot,"System32"),SYSTEMDRIVE:SystemRoot.slice(0,2),WINDIR:SystemRoot,
    HOMEDRIVE:"",HOMEPATH:"",LOGONSERVER:"",TEMP:"",USERDOMAIN:"",USERNAME:"",USERPROFILE:"",
    NODE_V8_COVERAGE:undefined,
  });
  let link=null;
  const status=()=>link?.status()??"absent";
  return {
    async start() {
      signal?.throwIfAborted();
      if (link && status()!=="stopped") return "already-running";
      const child=spawn(win32.join(dir,"qemu-system-x86_64.exe"),[...args],{
        cwd:dir,shell:false,windowsHide:true,stdio:["pipe","pipe","ignore"],env,
      });
      link=serialLink(child,{bootMs,statusMs,probeMs,stopMs,reapMs});
      return link.boot(signal);
    },
    async status() { return status(); },
    async snapshot() {
      if (!link) throw Error("guest-unavailable");
      // 취소가 이미 끝난 뒤의 상태 요청은 회수 여부를 확인하는 데 필요하다.
      return link.snapshot(signal?.aborted?undefined:signal);
    },
    async probe(cancel) {
      if (!link) throw Error("guest-unavailable");
      return link.probe(cancel??signal);
    },
    async stop() { await link?.stop(); },
    async stopIfUninitialized() { return !link || status()==="stopped"; },
    async detach() {
      if (link && status()!=="stopped") throw Error("unconfirmed-stop");
    },
  };
}
