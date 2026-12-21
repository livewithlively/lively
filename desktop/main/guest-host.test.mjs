import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, symlink, rm, rename } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { canStopGuest, guestHost, pinFolder, verifyFolders } from "./guest-host.mjs";
import { guestReadiness, windowsReadiness, windowsGuest } from "./guest-platforms.mjs";

const empty = {observed:true,busy:false,restore:false,pendingInput:false,pendingApproval:false,
  reservations:0,sandboxes:0,mounts:0,persistent:false};
test("확인 실패·승인 대기·복구·상시 작업·마운트가 하나라도 남으면 종료하지 않는다",()=>{
  assert.ok(canStopGuest(empty));
  assert.equal(canStopGuest(null),false);
  for(const k of Object.keys(empty)){
    assert.equal(canStopGuest({...empty,[k]:undefined}),false);
    assert.equal(canStopGuest({...empty,[k]:typeof empty[k]==="number"?1:!empty[k]}),false);
  }
});
test("마지막 시도 종료 확인 뒤에만 유휴 시간이 흐르고 동의 철회는 신규 실행을 막는다",async()=>{
  let now=0, stops=0, starts=0;
  const host=guestHost({machine:{start:async()=>{starts++;},stop:async()=>{stops++;}},
    snapshot:async()=>empty,clock:()=>now,idleMs:10});
  assert.equal(await host.acquire("x"),"central");
  await host.enable();
  assert.equal(await host.acquire("x",{battery:true}),"central");
  await Promise.all([host.acquire("a"),host.acquire("b")]);
  assert.equal(await host.release("a","gone"),"protected");
  assert.equal(await host.release("b","unknown"),"protected");
  now=30;
  assert.equal(await host.tick({pressure:true}),"protected");
  assert.equal(stops,0);
  assert.equal(await host.release("b","gone"),"idle");
  now=39;
  assert.equal(await host.tick(),"idle");
  now=40;
  assert.equal(await host.tick(),"stopped");
  await host.acquire("c");
  assert.equal(await host.revoke(),"protected");
  assert.equal(await host.acquire("d"),"central");
  assert.equal(await host.release("c","gone"),"stopped");
  assert.deepEqual([starts,stops],[3,2]);
});
test("개인 홈·겹치는 경로·심볼릭 링크·같은 경로의 새 디렉터리를 거절한다",{skip:process.platform==="win32"},async t=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),"liv-folder-")));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const folder=join(root,"project");
  await mkdir(folder);
  const m=await pinFolder(folder);
  await assert.rejects(verifyFolders([m],join(folder,".lively","guest")),/private-folder/);
  await assert.rejects(verifyFolders([m],root),/private-folder/);
  await verifyFolders([m],join(root,"app"));
  assert.equal(m.write,false);
  await assert.rejects(pinFolder(homedir()));
  await assert.rejects(pinFolder("/"));
  await symlink(folder,join(root,"alias"));
  await assert.rejects(pinFolder(join(root,"alias")));
  await assert.rejects(verifyFolders([m,await pinFolder(root,true)]));
  await rename(folder,join(root,"old"));
  await assert.rejects(verifyFolders([m]));
  await mkdir(folder);
  await assert.rejects(verifyFolders([m]));
});
test("윈도우 홈·가상화 꺼짐·권한 부족·미검증 판은 기존 경로를 유지한다",async()=>{
  const facts={build:26200,sku:48,hypervisor:false,firmware:true,access:false};
  assert.equal(windowsReadiness(facts),"hypervisor-off");
  assert.equal(windowsReadiness({...facts,sku:101}),"home");
  assert.equal(windowsReadiness({...facts,build:19045}),"untested");
  assert.equal(windowsReadiness({...facts,hypervisor:true}),"access");
  assert.equal(windowsReadiness({...facts,hypervisor:true,access:true}),"available");
  const result=await guestReadiness({platform:"win32",arch:"x64",run:async(_,args)=>{
    assert.doesNotMatch(args.join(" "),/Start-VM|New-VM|Enable-Windows|wsl|Restart-Computer/i);
    return JSON.stringify(facts);
  }});
  assert.equal(result,"hypervisor-off");
});
test("윈도우 제어는 전용 VM 한 대의 식별자·폴더·디스크를 모두 검사한다",async()=>{
  let state="Off";
  const vm=windowsGuest({id:"66840000-1111-2222-3333-444444444444",home:"C:\\Liv\\test",run:async(_,args,opts)=>{
    const script=args.at(-1);
    assert.match(script,/Get-VM -Id/);assert.match(script,/ConfigurationLocation/);assert.match(script,/Get-VMHardDiskDrive/);
    assert.doesNotMatch(script,/wsl|Remove-VM|TurnOff|Force|Enable-Windows/i);
    assert.equal(opts.env.LIV_GUEST_DISK,"C:\\Liv\\test\\linux.vhdx");
    if(script.includes("Start-VM"))state="Running";
    if(script.includes("Stop-VM"))state="Off";
    return state;
  }});
  await vm.start();assert.equal(await vm.status(),"running");
  await vm.stop();assert.equal(await vm.status(),"stopped");
});
