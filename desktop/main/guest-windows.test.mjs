// 운영체제나 전용 VM을 실제로 변경하지 않는다. 실행 경로와 운영체제 결과만 대역으로 받는다.
import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,realpath,rm,writeFile} from "node:fs/promises";
import {join,win32} from "node:path";
import {tmpdir} from "node:os";
import {createHash} from "node:crypto";
import {guestReadiness,windowsReadiness,enableWindowsGuestFeatures,readinessMessage} from "./guest-platforms.mjs";
import {guestControl} from "./guest-control.mjs";

const pc={platform:"win32",arch:"x64"};
const disabled={build:26200,sku:48,firmware:true,slat:true,core:2,services:2,management:2,
  hypervisor:false,cmdlet:false,access:false,pending:false};
const enabled={...disabled,hypervisor:true,core:1,services:1,management:1,cmdlet:true,access:true};

test("윈도우 준비는 하이퍼바이저와 관리 기능, 접근 권한을 구분한다",()=>{
  for (const [facts,want] of [
    [disabled,"features-off"],
    [{...enabled,build:22000},"available"],
    [{...enabled,build:21999},"untested"],
    [{...disabled,hypervisor:true,firmware:false,slat:false},"features-off"],
    [{...disabled,pending:true},"restart"],
    [{...disabled,slat:false},"hardware"],
    [{...disabled,firmware:false},"firmware"],
    [{...disabled,sku:101},"home"],
    [{...enabled,sku:101},"home"],
    [{...enabled,build:19045},"untested"],
    [{...disabled,sku:99999},"untested"],
    [{...enabled,hypervisor:false,access:false},"hypervisor-off"],
    [{...enabled,cmdlet:false,access:false,management:2},"management-off"],
    [{...enabled,cmdlet:false,access:false,management:3},"management-off"],
    [{...enabled,cmdlet:false,access:false},"management-missing"],
    [{...enabled,access:false},"access"],
    [{...enabled,firmware:false,slat:false},"available"],
    [{...disabled,core:4},"management-missing"],
    [{...disabled,pending:null},"management-missing"],
    [{...disabled,hypervisor:null},"unknown"],
  ]) assert.equal(windowsReadiness(facts),want);
});

const checkHost=(file,args)=>{
  assert.equal(file,win32.join(process.env.SystemRoot||"C:\\Windows","System32","WindowsPowerShell","v1.0","powershell.exe"));
  assert.deepEqual(args.slice(0,4),["-NoLogo","-NoProfile","-NonInteractive","-Command"]);
  assert.match(args.at(-1),/\$env:PSModulePath=\$PSHOME\+'\\Modules'/);
};

test("윈도우 진단은 시스템 도구에서 상태만 읽고 WSL과 개인 설정을 건드리지 않는다",async()=>{
  const calls=[];
  const result=await guestReadiness({...pc,run:async(file,args)=>{
    calls.push([file,args]);
    return JSON.stringify(disabled);
  }});
  assert.equal(result,"features-off");
  assert.equal(calls.length,1);
  checkHost(...calls[0]);
  const script=calls[0][1].at(-1);
  assert.match(script,/Get-CimInstance Win32_OptionalFeature/);
  assert.match(script,/Get-Command Get-VMHost/);
  assert.match(script,/RebootPending/);
  assert.doesNotMatch(script,/Start-Process|RunAs|dism\.exe|Enable-Windows|Restart-Computer|wsl|Set-Item|Set-VM/i);
  assert.equal(await guestReadiness({...pc,run:async()=>"{}extra"}),"unknown");
});

test("시스템 경로가 바뀌면 진단 명령과 권한 요청을 실행하지 않는다",async()=>{
  const previous=process.env.SystemRoot;
  const calls=[];
  const run=async(...args)=>{calls.push(args);return "0";};
  try {
    for (const root of [".","C:\\Users\\person\\Windows","\\\\server\\Windows"]) {
      process.env.SystemRoot=root;
      assert.equal(await guestReadiness({...pc,run}),"unknown");
      assert.equal(await enableWindowsGuestFeatures({...pc,run}),"setup-failed");
    }
  } finally {
    if (previous===undefined) delete process.env.SystemRoot;else process.env.SystemRoot=previous;
  }
  assert.equal(calls.length,0);
});

test("기능 준비는 보이는 UAC와 시스템 DISM의 고정 인수만 쓰며 재부팅하지 않는다",async()=>{
  const calls=[];
  for (const [code,want] of [["0","recheck"],["3010","restart"],["cancelled","cancelled"],
    ["failed","setup-failed"],["1","setup-failed"],["0 extra","setup-failed"]]) {
    const value=await enableWindowsGuestFeatures({...pc,run:async(...args)=>{calls.push(args);return code;}});
    assert.equal(value,want);
  }
  assert.equal(calls.length,6);
  for (const [file,args,opts] of calls) {
    checkHost(file,args);
    assert.equal(opts.windowsHide,false);
    const script=args.at(-1);
    assert.match(script,/\$dir = \[Environment\]::SystemDirectory/);
    assert.match(script,/Start-Process -Verb RunAs -PassThru -Wait -WorkingDirectory \$dir -FilePath \(\$dir\+'\\dism\.exe'\)/);
    assert.deepEqual([...script.matchAll(/'(\/[^']+)'/g)].map(m=>m[1]),["/Online","/Enable-Feature",
      "/FeatureName:Microsoft-Hyper-V-Hypervisor","/FeatureName:Microsoft-Hyper-V-Services",
      "/FeatureName:Microsoft-Hyper-V-Management-PowerShell","/All","/NoRestart"]);
    assert.doesNotMatch(script,/WSL|PowerShell\.exe|wscript|Restart-Computer|shutdown|Add-LocalGroup|Set-Item|bcdedit|ExecutionPolicy/i);
  }
  const fail=async()=>{throw Error("unknown");};
  assert.equal(await enableWindowsGuestFeatures({...pc,run:fail}),"setup-failed");
  assert.equal(await enableWindowsGuestFeatures({platform:"darwin",arch:"arm64",run:fail}),"untested");
});

async function localPackage(t) {
  const dir=await realpath(await mkdtemp(join(tmpdir(),"lvly-guest-win-")));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const image=join(dir,"linux.vhdx"),binary=join(dir,"guestctl.exe");
  await writeFile(image,"image");
  await writeFile(binary,"helper");
  const hash=x=>createHash("sha256").update(x).digest("hex");
  return {platform:"win32",image,binary,imageSha256:hash("image"),helperSha256:hash("helper")};
}

function rig(pkg,{state="features-off",choice=0,after="available",outcome="recheck",change=""}={}) {
  const messages=[];
  let probes=0,account="first",setups=0,prepares=0,packages=0;
  const settings=guestControl({platform:"win32",
    account:()=>account,probe:async()=>{
      if (++probes===2 && change==="during-check") account="second";
      if (probes===2 && change==="hardware") return "access";
      return probes>2?after:state;
    },
    bundle:async()=>{packages++;return pkg;},
    enableFeatures:async()=>{setups++;return outcome;},
    runtime:{phase:()=>"off",prepare:async()=>{prepares++;return "ready";}},
    dialog:{showMessageBox:async o=>{
      messages.push(o);if (change==="during-prompt") account="second";return {response:choice};
    }},
  });
  return {messages,open:settings.open,counts:()=>({probes,setups,prepares,packages})};
}

test("설치 파일이나 검증값이 없으면 Windows 변경을 제안하지 않는다",async t=>{
  const pkg=await localPackage(t);
  for (const absent of [null,{...pkg,download:{}},{...pkg,platform:"darwin"},
    {...pkg,helperSha256:pkg.imageSha256},{...pkg,image:pkg.image+".missing"},{...pkg,imageSha256:pkg.helperSha256}]) {
    const ui=rig(absent);
    await ui.open();
    assert.deepEqual(ui.counts(),{probes:1,setups:0,prepares:0,packages:1});
    assert.equal(ui.messages.length,1);
    assert.equal(ui.messages[0].type,"info");
    assert.match(ui.messages[0].detail,/설치 파일.*중앙 실행/);
  }
});

test("홈·권한 부족·명령 부재·재시작 대기는 원인만 표시하고 중앙 실행을 유지한다",async()=>{
  for (const state of ["home","untested","management-missing","access","restart","firmware","hypervisor-off","unknown"]) {
    const ui=rig(null,{state});
    await ui.open();
    assert.deepEqual(ui.counts(),{probes:1,setups:0,prepares:0,packages:1});
    assert.equal(ui.messages[0].message,readinessMessage[state]);
    assert.match(ui.messages[0].detail,/중앙 실행/);
  }
});

test("취소·로그인 변경·진단 결과 변경은 Windows 기능 준비를 중단한다",async t=>{
  const pkg=await localPackage(t);
  for (const opts of [{choice:1},{choice:-1},{choice:99},{choice:null},{change:"during-check"},{change:"during-prompt"},{change:"hardware"}]) {
    const ui=rig(pkg,opts);
    await ui.open();
    assert.equal(ui.counts().setups,0);assert.equal(ui.counts().prepares,0);
    assert.deepEqual(ui.messages[0].buttons,["관리자 승인 요청","취소"]);
    assert.equal(ui.messages[0].cancelId,1);assert.equal(ui.messages[0].defaultId,1);
  }
});

test("UAC 취소·재시작·실패·완료 후 권한 부족을 구분하고 가상 머신은 따로 요청받는다",async t=>{
  const pkg=await localPackage(t);
  for (const [outcome,after,message] of [
    ["cancelled","available",null],
    ["restart","available",readinessMessage.restart],
    ["setup-failed","available",readinessMessage["setup-failed"]],
    ["recheck","access",readinessMessage.access],
    ["recheck","restart",readinessMessage.restart],
    ["recheck","available","Hyper-V를 사용할 수 있습니다."],
  ]) {
    const ui=rig(pkg,{state:"management-off",outcome,after});
    await Promise.all([ui.open(),ui.open()]);
    assert.deepEqual(ui.counts(),{setups:1,prepares:0,packages:1,probes:outcome==="recheck"?3:2});
    assert.equal(ui.messages.length,message?2:1);
    if (message) assert.equal(ui.messages[1].message,message);
  }
});
