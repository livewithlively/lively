import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,mkdir,writeFile,realpath,rm,rename} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createHash} from "node:crypto";
import {guestPackage,installGuest,verifyArtifact} from "./guest-install.mjs";
import {checkWhpx} from "./guest-bundle.mjs";
import {guestControl} from "./guest-control.mjs";
import {whpxReadiness,enableWindowsGuestFeatures} from "./guest-platforms.mjs";

async function fixture(t) {
  const base=await realpath(await mkdtemp(join(tmpdir(),"lively-whpx-test-")));
  t.after(()=>rm(base,{recursive:true,force:true}));
  const dir=join(base,"guest","win32-x64");
  await mkdir(dir,{recursive:true});
  const files={};
  for (const name of ["guestctl.exe","linux","guest.img","qemu-system-x86_64.exe","bios-256k.bin",
      "kvmvapic.bin","linuxboot_dma.bin","sdl3.dll"]) {
    await writeFile(join(dir,name),name);
    files[name]=createHash("sha256").update(name).digest("hex");
  }
  const load=(extra={})=>guestPackage({platform:"win32",arch:"x64",resources:base,
    manifest:async()=>JSON.stringify({backend:"whpx",version:2,files,...extra})});
  return {base,dir,files,load,pkg:await load()};
}

test("가속 전용 묶음의 누락, 명세 밖의 DLL, 교체, 폴더 연결을 거부한다",async t=>{
  const {pkg,dir,files,load,base}=await fixture(t);
  const beforeStart=await checkWhpx(pkg,verifyArtifact);
  await beforeStart();
  await assert.rejects(installGuest({pkg,root:base,folders:[{}]}),/win-folder/);
  for (const change of [{downloads:[]},{files:{...files,linux:undefined}},
      {files:{...files,"../remote.dll":files.linux}},{files:{...files,"driver.exe":files.linux}}])
    await assert.rejects(load(change),/bad-manifest/);
  await writeFile(join(dir,"fake.dll"),"");
  await assert.rejects(beforeStart(),/incomplete/);
  await rename(join(dir,"fake.dll"),join(base,"fake.dll"));
  await writeFile(join(dir,"linux"),"tamper");
  await assert.rejects(beforeStart(),/changed/);
  await assert.rejects(checkWhpx(pkg,verifyArtifact),/wrong-artifact/);
});

test("개발 도구나 Hyper-V 관리 명령이 없어도 실제 가속이 가능하면 관리 기능을 요구하지 않는다",async()=>{
  const facts={build:26300,sku:98,cmdlet:false,access:false,platform:2,hypervisor:true,pending:false};
  const probe=(r,f=facts)=>whpxReadiness({binary:"test.exe"},async file=>
    JSON.stringify(file==="test.exe"?r:f));
  assert.equal(await probe({version:1,available:true,hypervisorPresent:true}),"available");
  const off={version:1,available:false};
  assert.equal(await probe(off),"platform-off");
  assert.equal(await probe(off,{...facts,hypervisor:false,firmware:false}),"firmware");
  assert.equal(await probe(off,{...facts,pending:true}),"restart");
  assert.equal(await probe(off,{...facts,platform:null}),"unknown");
  assert.equal(await probe({version:2}),"unknown");
  assert.equal(await enableWindowsGuestFeatures({platform:"win32",arch:"x64",whpx:true,run:async(_,args)=>{
    assert.match(args.at(-1),/FeatureName:HypervisorPlatform/);
    assert.match(args.at(-1),/NoRestart/);
    assert.doesNotMatch(args.at(-1),/Microsoft-Hyper-V|wsl|Restart-Computer/i);
    return "3010";
  }}),"restart");
});

test("가속 활성화 동의와 VM 준비 동의를 구분하며 거절하거나 파일이 바뀌면 멈춘다",async t=>{
  const {dir,pkg}=await fixture(t);
  for (const path of ["ready","cancel","setup","changed"]) {
    const calls=[];
    const ui=guestControl({platform:"win32",account:()=>"me",bundle:async()=>pkg,
      accelerator:async()=>path==="ready"?"available":"platform-off",
      probe:async()=>{calls.push("legacy");},
      runtime:{phase:()=>"off",prepare:async (x,folders)=>{
        assert.equal(x,pkg);assert.deepEqual(folders,[]);calls.push("prepare");return "ready";
      }},
      enableFeatures:async ({whpx})=>{calls.push(whpx?"enable":"unexpected");return "restart";},
      dialog:{async showMessageBox(q){
        if (q.type==="info") return {response:0};
        assert.equal(q.cancelId,1);
        if (path==="changed") await writeFile(join(dir,"linux"),"changed");
        return {response:path==="cancel"?1:0};
      }}});
    await ui.open();
    assert.deepEqual(calls,path==="ready"?["prepare"]:path==="setup"?["enable"]:[]);
  }
});
