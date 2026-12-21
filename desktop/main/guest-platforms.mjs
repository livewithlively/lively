// #6683 #6684. 이 프로세스만 호스트 도구를 고른다. 웹 입력이나 모델이 보낸 명령을 실행하지 않는다.
import { canStopGuest,verifyFolders } from "./guest-host.mjs";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join, win32 } from "node:path";
import { mkdir, realpath, stat, copyFile, constants } from "node:fs/promises";

const runFile = promisify(execFile);
// 데스크톱 프로세스의 로그인·서버·SSH 환경은 게스트 도구에 넘기지 않는다.
function hostEnv(extra={}) {
  const names=["SystemRoot","SystemDrive","ProgramFiles","ProgramData","USERPROFILE","LOCALAPPDATA","TEMP","TMP","HOME","USER","TMPDIR","LANG"];
  const env=Object.fromEntries(names.filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
  env.PATH=process.platform==="win32"?win32.join(env.SystemRoot||"C:\\Windows","System32"):"/usr/bin:/bin:/usr/sbin:/sbin";
  return {...env,...extra};
}
async function execute(file, args, options = {}) {
  const {stdout} = await runFile(file, args, { encoding:"utf8", windowsHide:true, timeout:12_000, env:hostEnv(), ...options });
  return stdout.trim();
}
const powershell = () => win32.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const psArgs = script => ["-NoLogo","-NoProfile","-NonInteractive","-Command","$ErrorActionPreference='Stop'; " + script];
const winProbe = [
  "$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1",
  "$os = Get-CimInstance Win32_OperatingSystem",
  "$system = Get-CimInstance Win32_ComputerSystem",
  "$hostAccess = $false",
  "if ($system.HypervisorPresent -and (Get-Command Get-VMHost -ErrorAction SilentlyContinue)) {try { $hostAccess = [bool](Get-VMHost) } catch {}}",
  "[pscustomobject]@{build=[int]$os.BuildNumber; sku=[int]$os.OperatingSystemSKU; hypervisor=[bool]$system.HypervisorPresent; firmware=[bool]$cpu.VirtualizationFirmwareEnabled; access=$hostAccess} | ConvertTo-Json -Compress",
].join("; ");

export function windowsReadiness(facts) {
  if (!Number.isSafeInteger(facts.build) || facts.build < 22000) return "untested";
  if ([98,99,100,101].includes(facts.sku)) return "home";
  if (![4,27,48,49,121,122,125,126,161,162].includes(facts.sku)) return "untested";
  if (facts.hypervisor !== true) return facts.firmware === true ? "hypervisor-off" : "firmware";
  if (facts.access !== true) return "access";
  return "available";
}

export async function guestReadiness({platform=process.platform, arch=process.arch, run=execute}={}) {
  try {
    if (platform === "win32" && arch === "x64") return windowsReadiness(JSON.parse(await run(powershell(),psArgs(winProbe))));
    if (platform !== "darwin" || arch !== "arm64") return "untested";
    if (await run("/usr/sbin/sysctl",["-n","kern.hv_support"]) !== "1") return "firmware";
    return "available";
  } catch { return "unknown"; }
}

export const readinessMessage = {
  available:"가상화 기능을 사용할 수 있습니다. 이 확인만으로 로컬 실행을 시작하지 않습니다.",
  home:"이 Windows 에디션에서는 전용 가상 컴퓨터를 사용할 수 없습니다.",
  untested:"아직 이 기기에서 격리 실행을 검증하지 않았습니다.",
  "hypervisor-off":"기기에서 하이퍼바이저가 실행되고 있지 않습니다.",
  firmware:"하드웨어 가상화를 사용할 수 있는지 확인해 주세요.",
  access:"현재 계정으로 Hyper-V 관리 기능을 사용할 수 없습니다.",
  unknown:"기기의 가상화 상태를 확인하지 못했습니다.",
};

// LIMA_HOME은 앱이 단독으로 소유한다. 기존 개인 인스턴스나 기본 홈 마운트는 재사용하지 않는다.
// 폴더 이름과 경로는 회수 기록에 쓰지 않는다. 재기동 후 원래 연결 상태인지 비교하는 용도다.
export function mountFingerprint(mounts) {
  return createHash("sha256").update(JSON.stringify(mounts.map(m=>[m.path,m.write]))).digest("hex");
}

// 새 VM의 첫 기동에서만 쓰는 일회성 증거다. 한 번이라도 위탁 가능, 사용 중,
// 잘못된 응답을 관찰했거나 시험을 보냈다면 일반 회수 절차만 사용할 수 있다.
function firstBoot() {
  let fresh=false,answered=false;
  const offline=s=>s?.version===1 && s.executorReady===false && canStopGuest(s);
  return {
    begin(created) { fresh=created;answered=false; },
    close() { fresh=false; },
    observe(raw) {
      answered=true;
      let s;
      try { s=JSON.parse(raw);return s; }
      finally { if (!offline(s)) fresh=false; }
    },
    async confirm(snapshot,missing) {
      if (!fresh) return false;
      fresh=false;
      if (answered) return offline(await snapshot());
      return missing ? await missing() : false;
    },
  };
}

export function macGuest({binary, home, name, mounts=[], image, imageSha256, recoveryHash, run=execute}) {
  if (!/^liv-[a-f0-9]{12}$/.test(name) || !binary.startsWith("/") || !home.startsWith("/")) throw Error("invalid-host");
  const boot=firstBoot();
  const lima = (args,signal) => run(binary,args,{env:hostEnv({LIMA_HOME:home}),timeout:390_000,signal});
  const shell=(args,timeout=10_000,signal)=>run(binary,["shell","--workdir=/",name,"--",...args],
    {env:hostEnv({LIMA_HOME:home}),timeout,signal});
  const mountArgs = mounts.length ? mounts.map(m=>"--mount-only="+m.path+(m.write?":w":"")) : ["--mount-none"];
  const status = async (allowRebind=false, detached=false, signal) => {
    const dir = await stat(home);
    if (!dir.isDirectory() || (dir.mode&0o077) || dir.uid !== process.getuid() || await realpath(home)!==home) throw Error("private-home");
    const output = await lima(["list","--format","json"],signal);
    const rows = output ? output.split("\n").map(row=>JSON.parse(row)) : [];
    if (!rows.length) return "absent";
    const row = rows[0];
    const actual = row.config?.mounts ?? [];
    if (rows.length !== 1 || row.name !== name || row.dir !== join(home,name) || row.vmType !== "vz") throw Error("foreign-vm");
    const seen = actual.map(a=>({path:a.location,write:Boolean(a.writable)}));
    const matches = actual.every(a=>(a.mountPoint??a.location)===a.location) &&
      mountFingerprint(seen)===(recoveryHash??mountFingerprint(mounts));
    if (detached ? actual.length>0 : !matches && !(recoveryHash && !actual.length && row.status==="Stopped")) {
      if (allowRebind && row.status==="Stopped") return "rebind";
      throw Error("invalid-mounts");
    }
    return row.status === "Running" ? "running" : row.status === "Stopped" ? "stopped" : "unknown";
  };
  const snapshot=async()=>{
    if (await status()!=="running") throw Error("not-running");
    return boot.observe(await shell(["/usr/local/bin/lively-guest","status","--json"]));
  };
  const stop=async()=>{
    boot.close();
    if (await status()==="running") await lima(["stop",name]);
    if (!["absent","stopped"].includes(await status())) throw Error("stop-unconfirmed");
  };
  return {
    status,snapshot,stop,
    async start() {
      if (recoveryHash) throw Error("recovery-only");
      boot.close();
      await mkdir(home,{recursive:true,mode:0o700});
      await verifyFolders(mounts);
      let state = await status(true);
      const created=state==="absent";
      if (state === "absent") {
        if (!image?.startsWith("/") || !/^[a-f0-9]{64}$/.test(imageSha256)) throw Error("missing-image");
        // 새 판을 먼저 만들고 실제 마운트 목록을 확인한 다음에만 부팅한다.
        const images = JSON.stringify([{location:image,arch:"aarch64",digest:"sha256:"+imageSha256}]);
        await lima(["create","--tty=false","--name="+name,"--vm-type=vz","--cpus=3","--memory=4","--disk=14",
          "--containerd=none","--mount-type=virtiofs",...mountArgs,
          "--set",'.portForwards = [{"guestPortRange":[1,65535],"ignore":true}] | .ssh.forwardAgent = false | .ssh.loadDotSSHPubKeys = false',
          "--set",".images = "+images,"template:ubuntu-24.04"]);
        state=await status();
      } else if (state==="rebind") {
        await lima(["edit","--tty=false",...mountArgs,name]);
        state=await status();
      }
      await verifyFolders(mounts);
      if (state==="stopped") state=await status();
      if (state==="running") return "already-running";
      if (state!=="stopped") throw Error("unknown-vm");
      await lima(["start","--tty=false","--timeout=6m",name]);
      if (await status() !== "running") throw Error("not-running");
      boot.begin(created);
      return "started";
    },
    async probe(signal) {
      if (recoveryHash) throw Error("recovery-only");
      boot.close();
      signal?.throwIfAborted();
      if (await status(false,false,signal)!=="running") throw Error("not-running");
      signal?.throwIfAborted();
      return JSON.parse(await shell(["/usr/local/bin/lively-guest","probe","--json"],120_000,signal));
    },
    async stopIfUninitialized() {
      if (!await boot.confirm(snapshot,async()=>{
        if (await status()!=="running") return false;
        // SSH 실패와 실행 파일 부재를 구분한다. test의 정상 종료만 부재의 증거다.
        try { return await shell(["/usr/bin/test","!","-e","/usr/local/bin/lively-guest"])===""; }
        catch { return false; }
      })) return false;
      await stop();
      return true;
    },
    async detach() {
      const state=await status();
      if (state==="absent") return;
      if (state!=="stopped") throw Error("stop-unconfirmed");
      if ((recoveryHash??mountFingerprint(mounts))!==mountFingerprint([])) {
        await lima(["edit","--tty=false","--mount-none",name]);
        if (await status(false,true)!=="stopped") throw Error("detach-unconfirmed");
      }
    },
  };
}

// 윈도우에서는 설치기가 준비한 전용 2세대 리눅스 디스크만 쓴다.
// 이름은 조회 조건이 아니다. 기록한 VM GUID와 구성 폴더·디스크가 모두 같을 때만 조작한다.
export function windowsGuest({id,home,binary,run=execute,newlyProvisioned=false}) {
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id) ||
      !/^[a-z]:\\/i.test(home) || win32.normalize(home)!==home || home.length<=3) throw Error("invalid-guest");
  const boot=firstBoot();
  const action = (command,signal) => run(powershell(),psArgs([
    "$vm=Get-VM -Id ([guid]$env:LIV_GUEST_ID)",
    "$disks=@(Get-VMHardDiskDrive -VM $vm)",
    "if ($vm.Generation -ne 2 -or ($vm.ConfigurationLocation -ne $env:LIV_GUEST_DIR -and $vm.ConfigurationLocation -ne (Join-Path $env:LIV_GUEST_DIR $vm.Name)) -or $disks.Count -ne 1 -or $disks[0].Path -ne $env:LIV_GUEST_DISK) {throw 'foreign-vm'}",
    command,
  ].join("; ")),{env:hostEnv({LIV_GUEST_ID:id,LIV_GUEST_DIR:home,LIV_GUEST_DISK:win32.join(home,"linux.vhdx")}),timeout:120_000,signal});
  const stateOf = async signal => {
    const state = await action("[string]$vm.State",signal);
    return state==="Running"?"running":state==="Off"?"stopped":"unknown";
  };
  const status=()=>stateOf();
  const snapshot=async()=>{
    if (await status()!=="running") throw Error("not-running");
    return boot.observe(await run(binary,["status","--vm-id",id,"--json"]));
  };
  const stop=async()=>{
    boot.close();
    if (await status()==="running") await action("Stop-VM -VM $vm -Confirm:$false");
    if (await status()!=="stopped") throw Error("stop-unconfirmed");
  };
  return {
    status,snapshot,stop,
    async probe(signal) {
      boot.close();
      signal?.throwIfAborted();
      if (await stateOf(signal)!=="running") throw Error("not-running");
      signal?.throwIfAborted();
      return JSON.parse(await run(binary,["probe","--vm-id",id,"--json"],{timeout:120_000,signal}));
    },
    async start() {
      boot.close();
      const created=newlyProvisioned;
      newlyProvisioned=false;
      const state=await status();
      if (state==="running") return "already-running";
      if (state!=="stopped") throw Error("unknown-vm");
      await action("if ($vm.State -ne 'Off') {throw 'already-running'}; Start-VM -VM $vm -WarningAction Stop | Out-Null");
      if (await status()!=="running") throw Error("not-running");
      boot.begin(created);
      return "started";
    },
    async stopIfUninitialized() {
      if (!await boot.confirm(snapshot)) return false;
      await stop();
      return true;
    },
  };
}

// 별도 승인으로 받은 디스크 사본만 쓴다. 기존 배포판과 VM은 검색·변경하지 않는다.
// 디스크와 설정 폴더가 이미 있으면 새로 만들지 않고 중단한다.
export async function provisionWindowsGuest({name,home,image,run=execute,copy=copyFile,make=mkdir}) {
  if (!/^liv-[a-f0-9]{12}$/.test(name) || !/^[a-z]:\\/i.test(home) ||
      win32.normalize(home)!==home || win32.basename(home)!==name) throw Error("invalid-guest");
  await make(home,{recursive:false});
  const disk=win32.join(home,"linux.vhdx");
  await copy(image,disk,constants.COPYFILE_EXCL);
  const id=await run(powershell(),psArgs([
    "$vm=New-VM -Name $env:LIV_GUEST_NAME -Path $env:LIV_GUEST_DIR -Generation 2 -MemoryStartupBytes 4GB -VHDPath $env:LIV_GUEST_DISK",
    "Set-VM -VM $vm -AutomaticStartAction Nothing -AutomaticStopAction ShutDown -CheckpointType Disabled",
    "Set-VMProcessor -VM $vm -Count 3",
    "Set-VMFirmware -VM $vm -EnableSecureBoot On -SecureBootTemplate MicrosoftUEFICertificateAuthority",
    "[string]$vm.Id",
  ].join("; ")),{env:hostEnv({LIV_GUEST_NAME:name,LIV_GUEST_DIR:home,LIV_GUEST_DISK:disk}),timeout:120_000});
  if (await windowsGuest({id,home,run}).status()!=="stopped") throw Error("unexpected-guest");
  return id;
}
