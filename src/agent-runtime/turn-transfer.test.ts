import { test } from "node:test";
import { isDeepStrictEqual } from "node:util";
import assert from "node:assert/strict";
import { transfers, effectKey, unfit, type Attempt, type Location, type Transfer, type Checkpoint, type TransferHost, type TransferJournal } from "./turn-transfer.js";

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

// ── #6704 사양만 바꾸기 · 직접 고른 컴퓨터 · 예약과 상한 · 단절 복구 · 목적지 교체 ──
const row=(x:object={})=>({workspace:"ws",place:b,os:"linux",tools:["shell"],harnesses:["codex"],online:true,isolated:true,availableCpus:3,availableMb:1024,...x});

test("사양만 바꾸는 요청은 지금 자리에서만 되고, 원본이 끝난 뒤 새 시도로 연다",async()=>{
  const s=scenario(a,a), {destination:_d,...need}=s.request;
  assert.equal(await s.svc.plan("moved","dst",s.from,need),null,"사양 변경이라고 밝히지 않으면 같은 자리로 옮기지 않는다");
  assert.equal(unfit(s.from,{...need,respec:true},row()),"here","다른 자리는 사양 변경의 대상이 아니다");
  const fullUp={...row(),place:s.from.place,blocked:"memory"};
  assert.equal(unfit(s.from,{...need,respec:true},fullUp),null,"꽉 찬 자리에서도 앉은 세션의 사양은 바꿀 수 있다");
  assert.equal(unfit(s.from,{...need,respec:true},{...fullUp,blocked:"update"}),"offline"); assert.equal(unfit(s.from,need,row({blocked:"memory"})),"offline");
  assert.equal(unfit(s.from,{...need,respec:true,chosen:true,destination:s.from.place},{...fullUp,isolated:false}),"not-isolated","사람이 골라도 격리하지 않은 자리에는 걸 상한이 없다");
  const m=await s.svc.plan("key","dst",s.from,{...need,respec:true});
  assert.deepEqual([m?.to.place,m?.to.attempt,m?.to.run],[a,"dst","r11"]);
  assert.equal(await s.svc.advance("key"),"running");
  assert.deepEqual(s.log,["fenced","stop","stopped","starting","start","running"]);
});

test("격리하지 않은 컴퓨터는 사람이 그 컴퓨터를 직접 골랐을 때만 간다",()=>{
  const {from,request}=scenario(), native=row({isolated:false}), {destination,...open}=request;
  assert.equal(unfit(from,request,native),"not-isolated","에이전트가 이름을 대도 가지 않는다");
  assert.equal(unfit(from,{...open,chosen:true},native),"not-isolated","어느 컴퓨터인지 고르지 않았다");
  assert.equal(unfit(from,{...request,chosen:true},native),null);
});

test("메모리는 새로 예약할 양과 한 자리의 상한을 따로 본다",()=>{
  const {from,request}=scenario();
  const need=(memMb:number,requestMb?:number)=>({...request,memMb,...(requestMb?{requestMb}:{})});
  assert.equal(unfit(from,need(4096,768),row({availableMb:1024,maxMb:5120})),null);
  assert.equal(unfit(from,need(4096,2048),row({availableMb:1024,maxMb:5120})),"memory","예약할 자리가 모자란다");
  assert.equal(unfit(from,need(6144,768),row({availableMb:1024,maxMb:5120})),"memory","한 자리의 상한을 넘는다");
  assert.equal(unfit(from,need(2048),row({availableMb:1024})),"memory","예약량을 모르면 상한만큼 비어 있어야 한다");
});

const lost={at:1,leaseUntil:1,confirmed:7};
test("끊긴 자리에서 잇는 이동은 근거를 장부에 남기고 같은 순서로 넘긴다",async()=>{
  const s=scenario(a,cloud);
  const m=await s.svc.plan("key","dst",s.from,s.request,lost);
  assert.deepEqual(m?.lost,lost);
  assert.equal(await s.svc.advance("key"),"running");
  assert.deepEqual((await s.journal.load("key"))?.lost,lost);
  assert.deepEqual(s.log,["fenced","stop","stopped","starting","start","running"]);
});
test("실행권을 거두기 전에 원래 컴퓨터가 돌아오면 복구를 그만두고 자리를 돌려준다",async()=>{
  const s=scenario(a,cloud);
  await s.svc.plan("key","dst",s.from,s.request,lost);
  s.host.returned=async()=>true;
  assert.equal(await s.svc.advance("key"),"aborted");
  assert.deepEqual(s.log,["aborted","release"]);
});
test("계획한 이동은 원래 컴퓨터가 살아 있다는 이유로 그만두지 않는다",async()=>{
  const s=scenario(a,cloud);await s.plan();
  s.host.returned=async()=>true;
  assert.equal(await s.svc.advance("key"),"running");
});
test("이미 실행권을 거둔 뒤에 돌아온 컴퓨터는 이동을 되돌리지 못한다",async()=>{
  const s=scenario(a,cloud);
  await s.svc.plan("key","dst",s.from,s.request,lost);
  s.host.stop=async()=>"unknown";
  assert.equal(await s.svc.advance("key"),"waiting-stop");
  s.host.returned=async()=>true;s.host.stop=async()=>"gone";
  assert.equal(await s.svc.advance("key"),"running");
});

function rerouting() {
  const s=scenario(cloud,b);
  let other:Transfer|null=null;
  const load=s.journal.load;
  s.journal.load=async id=>id==="key"?load(id):structuredClone(other);
  const replace=s.journal.replace;
  s.journal.replace=async(old,m)=>{
    if(old.id==="key") return replace(old,m);
    if(!other||!isDeepStrictEqual(other,old)) return false;
    other=structuredClone(m);s.log.push("2:"+m.stage);return true;
  };
  s.journal.redirect=async(old,next)=>{
    if(!isDeepStrictEqual(await load("key"),old)) return false;
    await replace(old,{...old,stage:"aborted",releasePending:true});
    other=structuredClone(next);s.log.push("redirect");return true;
  };
  s.host.start=async m=>{s.log.push("start:"+m.to.attempt);return "running";};
  const seats=s.host.seats;
  s.host.seats=async at=>[...await seats(at),row({place:cloud})];
  return s;
}
test("원본을 멈춘 뒤 목적지가 사라지면 같은 확정 지점을 다른 자리에서 잇는다",async()=>{
  const s=rerouting();await s.plan();
  s.host.valid=async seat=>seat.place.kind==="central";
  s.host.stop=async()=>{s.host.valid=async seat=>seat.place.kind==="central";return "gone";};
  s.host.valid=async()=>true;
  assert.equal(await s.svc.advance("key"),"waiting-destination");
  const next=await s.svc.redirect("key","next","dst2",cloud);
  assert.ok(next && typeof next==="object");
  assert.deepEqual([next.stage,next.redirected,next.checkpoint?.id,next.from,next.to.place],["stopped","key","ck",s.from,cloud],"원래 자리로도 돌아갈 수 있다");
  assert.equal(await s.svc.advance("next"),"running");
  assert.equal(await s.svc.advance("key"),"aborted");
  assert.deepEqual(s.log.filter(x=>x.startsWith("start:")),["start:dst2"]);
});
test("다른 자리로 돌려도 누가 청한 이동이었는지는 그대로다. 격리하지 않은 노드로 돌아가는 허락은 따로 적는다",async()=>{
  const cases:[true|undefined,Location][]=[[undefined,a],[true,a],[undefined,cloud],[true,cloud]];
  for (const [chosen,home] of cases) {
    const s=rerouting(), seats=s.host.seats;if (chosen) Object.assign(s.request,{chosen});await s.plan();
    s.host.seats=async at=>[...await seats(at),row({place:a,isolated:false})];
    s.host.stop=async()=>{s.host.valid=async seat=>seat.attempt!=="dst";return "gone";};
    assert.equal(await s.svc.advance("key"),"waiting-destination");
    const next=await s.svc.redirect("key","next","dst2",home);assert.ok(next && typeof next==="object",JSON.stringify([chosen,home]));
    assert.deepEqual([next.request.chosen,next.request.back,next.request.wanted],[chosen,home===a ? true : undefined,b],"처음 고른 자리도 적어 둔다");
  }
});
test("이미 시작했을 수 있는 목적지는 끝난 것을 확인하기 전에 버리지 않는다",async()=>{
  const s=rerouting();await s.plan();
  s.host.start=async()=>"unknown";s.host.status=async()=>"unknown";
  assert.equal(await s.svc.advance("key"),"waiting-start");
  s.host.stop=async()=>"unknown";
  assert.equal(await s.svc.redirect("key","next","dst2",cloud),"waiting-stop");
  assert.equal(s.log.includes("redirect"),false);
  assert.equal((await s.journal.load("key"))?.stopping,true,"늦게 떠도 확정되지 않게 표시한다");
  s.host.stop=async()=>"gone";
  assert.equal(typeof await s.svc.redirect("key","next","dst2",cloud),"object");
  assert.equal(s.log.includes("redirect"),true);
});
test("다른 자리로 돌리는 사이 다른 확인이 들어와도 이동을 접지 않는다. 표시만 하고 서버가 꺼졌어도 이어서 돌린다",async()=>{
  const begin=async()=>{ const s=rerouting();await s.plan();s.host.start=async()=>"unknown";s.host.status=async()=>"unknown";assert.equal(await s.svc.advance("key"),"waiting-start");return s; };
  const s=await begin();let seen="";
  s.host.stop=async()=>{ if(!seen) { seen="…";seen=await s.svc.advance("key"); } return "gone"; };
  const next=await s.svc.redirect("key","next","dst2",cloud);
  assert.deepEqual([seen,next && typeof next==="object" ? next.stage : next],["waiting-destination","stopped"],"원본은 이미 멈췄다. 접으면 아무 데서도 잇지 못한다");
  const t=await begin();t.host.stop=async()=>"unknown";
  assert.equal(await t.svc.redirect("key","next","dst2",cloud),"waiting-stop");
  assert.equal(await t.svc.advance("key"),"waiting-destination");t.host.stop=async()=>"gone";
  assert.equal(await t.svc.advance("key"),"waiting-destination");
  assert.equal(typeof await t.svc.redirect("key","next","dst2",cloud),"object");
  const u=await begin();u.host.stop=async()=>"unknown";await u.svc.redirect("key","next","dst2",cloud);
  u.host.stop=async()=>"gone";u.host.current=async()=>"cancelled";
  assert.equal(await u.svc.advance("key"),"aborted","취소한 실행이면 끝까지 접는다");
});
test("원본이 아직 살아 있거나 취소한 이동은 다른 자리로 돌리지 않는다",async()=>{
  const s=rerouting();await s.plan();
  assert.equal(await s.svc.redirect("key","next","dst2",cloud),null,"예약만 한 상태");
  s.host.stop=async()=>"unknown";
  assert.equal(await s.svc.advance("key"),"waiting-stop");
  assert.equal(await s.svc.redirect("key","next","dst2",cloud),null,"원본이 끝난 것을 모른다");
  s.host.stop=async()=>"gone";s.host.valid=async()=>false;
  assert.equal(await s.svc.advance("key"),"waiting-destination");
  s.host.valid=async()=>true;
  assert.equal(await s.svc.redirect("key","next","src",cloud),null,"쓰던 시도 번호는 다시 쓰지 않는다");
  s.host.current=async()=>"cancelled";
  assert.equal(await s.svc.redirect("key","next","dst2",cloud),null,"취소한 실행");
});
