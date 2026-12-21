import { test } from "node:test";
import { isDeepStrictEqual } from "node:util";
import assert from "node:assert/strict";
import { transfers, effectKey, type Attempt, type Location, type Transfer, type Checkpoint, type TransferHost, type TransferJournal } from "./turn-transfer.js";

const a:Location={kind:"node",id:"mac"}, b:Location={kind:"node",id:"pc"}, cloud:Location={kind:"central"};
function scenario(source:Location=a, target:Location=b) {
  const from:Attempt={workspace:"ws",conversation:"c10",run:"r11",attempt:"src",place:source,
    identity:"liv",audience:"thread-123",account:"shared",harness:"codex"};
  const proof:Checkpoint={attempt:"src",id:"ck",transcript:"full",files:"f4",approvals:"a1",tools:"t8",unknownWrites:0,runningJobs:0,conflicted:false,inputSeq:10};
  const log:string[]=[];
  let entry:Transfer|null=null,live=false;
  const journal:TransferJournal={
    load:async()=>structuredClone(entry),
    insert:async m=>{if(entry) return false;entry=structuredClone(m);return true;},
    replace:async (old,m)=>{
      if(!entry||!isDeepStrictEqual(entry,old)) return false;
      entry=structuredClone(m);log.push(m.stage);return true;
    },
  };
  const host:TransferHost={
    now:()=>1,current:async()=>"active",allowed:async()=>true,
    seats:async()=>[{workspace:"ws",place:target,os:"linux",tools:["shell"],harnesses:["codex"],online:true,isolated:true,availableCpus:3,availableMb:1024}],
    reserve:async to=>({id:"ticket",attempt:to.attempt,place:to.place,expiresAt:100}),
    release:async()=>{log.push("release");},valid:async()=>true,
    checkpoint:async()=>({...proof}),
    stop:async()=>{log.push("stop");return "gone";},
    start:async(m,p)=>{
      assert.deepEqual(m.to,{...from,attempt:"dst",place:target});assert.equal(p.inputSeq,10);
      if(!live) log.push("start");
      live=true;return "running";
    },
    status:async()=>live?"running":"gone",
  };
  const svc=transfers(journal,host);
  const request={reason:"build",remaining:"test",destination:target,tools:["shell"],cpus:2,memMb:512};
  return {from,request,proof,journal,host,svc,log,plan:()=>svc.plan("key","dst",from,request)};
}

for (const [src,dst] of [[a,b],[a,cloud],[cloud,b]] as const) test("턴 사이 이동 "+src.kind+" → "+dst.kind,async()=>{
  const s=scenario(src,dst);
  const m=await s.plan();
  assert.equal(m?.stage,"reserved");
  assert.deepEqual(s.log,[]);
  assert.deepEqual(await s.plan(),m);
  assert.equal(await s.svc.advance("key"),"running");
  assert.deepEqual(s.log,["fenced","stop","stopped","starting","start","running"]);
  assert.equal(await transfers(s.journal,s.host).advance("key"),"running");
  assert.equal(s.log.filter(v=>v==="start").length,1);
  assert.equal(effectKey(s.from,1),effectKey(m!.to,1));
});

test("이동할 수 없는 작업·불명확한 전송·승인 누락·파일 충돌이면 원본을 유지한다",async()=>{
  for(const partial of [{runningJobs:1},{unknownWrites:1},{files:""},{conflicted:true},{transcript:""},{approvals:""},{attempt:"stale"}]) {
    const s=scenario();await s.plan();Object.assign(s.proof,partial);
    assert.equal(await s.svc.advance("key"),"waiting-checkpoint");
    assert.deepEqual(s.log,[]);
  }
});
test("같은 워크스페이스의 허가된 격리 기기와 자원만 후보가 된다",async()=>{
  for(const change of [{workspace:"other"},{place:cloud},{isolated:false},{online:false},{availableMb:510},{tools:[]},{harnesses:[]}]) {
    const s=scenario(),list=await s.host.seats(s.from);
    s.host.seats=async()=>[{...list[0],...change}];
    assert.equal(await s.plan(),null);
  }
});
test("예약 만료나 승인 철회·취소는 원본 종료 전에 반영한다",async()=>{
  for(const fail of ["expired","revoked","cancelled"]) {
    const s=scenario();await s.plan();
    if(fail==="expired") s.host.now=()=>101;
    if(fail==="revoked") s.host.allowed=async()=>false;
    if(fail==="cancelled") s.host.current=async()=>"cancelled";
    assert.equal(await s.svc.advance("key"),"aborted");
    assert.deepEqual(s.log,["aborted","release"]);
  }
});
test("원본의 종료 불명·목적지 소실 때 중복 실행하거나 다른 기기로 바꾸지 않는다",async()=>{
  const s=scenario();await s.plan();
  s.host.stop=async()=>"unknown";
  assert.equal(await s.svc.advance("key"),"waiting-stop");
  s.host.stop=async()=>"gone";s.host.valid=async()=>false;
  assert.equal(await transfers(s.journal,s.host).advance("key"),"waiting-destination");
  assert.equal(s.log.includes("start"),false);
  s.host.valid=async()=>true;
  assert.equal(await transfers(s.journal,s.host).advance("key"),"running");
});
test("재개 응답을 잃으면 대상 상태를 먼저 확인한다",async()=>{
  const s=scenario();await s.plan();
  const start=s.host.start;
  s.host.start=async(m,p)=>{await start(m,p);return "unknown";};
  assert.equal(await s.svc.advance("key"),"waiting-start");
  assert.equal(await transfers(s.journal,s.host).advance("key"),"running");
  assert.equal(s.log.filter(v=>v==="start").length,1);
});
test("중복 턴 종료 알림이 경합해도 한 시도만 새로 시작한다",async()=>{
  const s=scenario();await s.plan();
  await Promise.all(Array.from({length:8},()=>s.svc.advance("key")));
  assert.equal(s.log.filter(v=>v==="start").length,1);
});

test("같은 이동 번호를 다른 신원으로 재사용할 수 없다",async()=>{
  const s=scenario();
  await s.plan();
  for(const key of ["workspace","conversation","run","attempt","identity","account","audience","harness"]) {
    await assert.rejects(s.svc.plan("key","dst",{...s.from,[key]:"other"},s.request),/foreign-move/);
  }
});

test("최종 저장을 기다리다가 동의를 거두면 원본을 끄지 않는다",async()=>{
  const s=scenario();await s.plan();
  s.host.checkpoint=async()=>{s.host.allowed=async()=>false;return s.proof;};
  assert.equal(await s.svc.advance("key"),"aborted");
  assert.deepEqual(s.log,["aborted","release"]);
});

test("재개 도중 취소했으면 목적지 종료도 확인한 뒤에만 예약을 돌려준다",async()=>{
  const s=scenario();await s.plan();
  s.host.start=async()=>{s.host.current=async()=>"cancelled";return "running";};
  s.host.stop=async a=>a.attempt==="src"?"gone":"unknown";
  assert.equal(await s.svc.advance("key"),"waiting-stop");
  assert.equal(s.log.includes("release"),false);
  s.host.stop=async()=>"gone";
  assert.equal(await transfers(s.journal,s.host).advance("key"),"aborted");
  assert.equal(s.log.includes("running"),false);
  assert.deepEqual(s.log.slice(-2),["aborted","release"]);
});

test("목적지 시작 직후 응답 유실과 승인 철회가 겹치면 정상 실행으로 확정하지 않는다",async()=>{
  const s=scenario();await s.plan();
  const start=s.host.start;
  s.host.start=async(m,p)=>{await start(m,p);return "unknown";};
  assert.equal(await s.svc.advance("key"),"waiting-start");
  s.host.allowed=async()=>false;
  assert.equal(await transfers(s.journal,s.host).advance("key"),"aborted");
  assert.equal(s.log.filter(v=>v==="start").length,1);
  assert.equal(s.log.includes("running"),false);
});

test("원본 종료 뒤 예약이 만료되면 같은 목적지와 시도 번호로만 다시 확보한다",async()=>{
  const s=scenario();await s.plan();
  s.host.stop=async()=>{s.host.now=()=>101;return "gone";};
  s.journal.renew=async(m,seat)=>s.journal.replace(m,{...m,seat});
  s.host.reserve=async to=>({id:"new",attempt:to.attempt,place:cloud,expiresAt:200});
  assert.equal(await s.svc.advance("key"),"waiting-destination");
  s.host.reserve=async to=>({id:"new",attempt:to.attempt,place:to.place,expiresAt:200});
  assert.equal(await transfers(s.journal,s.host).advance("key"),"running");
  assert.equal(s.log.filter(v=>v==="start").length,1);
});

test("취소를 기록하기 직전에 실행권이 넘어갔으면 이전 예약을 반납하지 않는다",async()=>{
  const s=scenario();
  const m=await s.plan();assert.ok(m);
  s.host.valid=async()=>{
    await s.journal.replace(m,{...m,stage:"fenced",checkpoint:s.proof});
    return false;
  };
  assert.equal(await s.svc.advance("key"),"conflict");
  assert.equal(s.log.includes("release"),false);
});

test("예약 반납 중 연결이 끊어지면 취소를 유지한 채 같은 자리만 다시 회수한다",async()=>{
  const s=scenario();await s.plan();
  s.host.now=()=>102;
  s.host.release=async()=>{throw Error("lost");};
  assert.equal(await s.svc.advance("key"),"waiting-release");
  assert.equal((await s.journal.load("key"))?.stage,"aborted");
  s.host.release=async seat=>{assert.equal(seat.id,"ticket");s.log.push("release");};
  assert.equal(await transfers(s.journal,s.host).advance("key"),"aborted");
  assert.deepEqual(s.log,["aborted","release"]);
});

test("목적지 확인을 기다리던 요청은 동시에 취소가 확정되면 새 프로세스를 시작하지 않는다",async()=>{
  const s=scenario();await s.plan();
  s.host.status=async()=>{
    s.host.current=async()=>"cancelled";
    assert.equal(await transfers(s.journal,s.host).advance("key"),"aborted");
    return "gone";
  };
  assert.equal(await s.svc.advance("key"),"conflict");
  assert.equal(s.log.includes("start"),false);
  assert.equal((await s.journal.load("key"))?.stage,"aborted");
});

test("취소 뒤에 늦게 기동했다는 응답이 오면 목적지 종료를 다시 확인한다",async()=>{
  const s=scenario();await s.plan();
  let stops=0;
  s.host.stop=async a=>{if(a.attempt==="dst") stops++;return "gone";};
  s.host.start=async()=>{
    s.host.current=async()=>"cancelled";
    assert.equal(await transfers(s.journal,s.host).advance("key"),"aborted");
    return "running";
  };
  assert.equal(await s.svc.advance("key"),"conflict");
  assert.equal(stops,2);
  assert.equal((await s.journal.load("key"))?.stage,"aborted");
});
