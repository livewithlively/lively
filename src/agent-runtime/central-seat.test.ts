// #6706. 중앙에서 도는 세션을 잴 때도 그 자리의 표식을 본다. 옮기면 표식이 따라가지 않아 새 자리에서 다시 기록하게 된다.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const dir=mkdtempSync(join(tmpdir(),"central-seat-")), home=join(dir,"home"), bin=join(dir,"tmux"), cwd="/w", conv="11111111-2222-4333-8444-555555555555";
after(()=>rmSync(dir,{recursive:true,force:true}));
// 쉬느라 하네스를 끈 세션이다. 떠 있는 판이 없다고 답하는 tmux면 된다.
writeFileSync(bin,"#!/bin/sh\necho \"can't find session: x\" >&2\nexit 1\n"); chmodSync(bin,0o755);
for (const d of ["session-off","session-mode"]) mkdirSync(join(home,".lively",d),{recursive:true});
mkdirSync(join(home,".claude/projects/-w"),{recursive:true}); writeFileSync(join(home,".claude/projects/-w",conv+".jsonl"),"{}\n");
const temp=join(dir,"temp"), work=join(dir,"work"); for (const d of [temp,join(work,"x")]) mkdirSync(d,{recursive:true});
Object.assign(process.env,{HOME:home,TMUX_BIN:bin,TMPDIR:temp,TERMINAL_ROOT_SHARED:work}); delete process.env.LIVELY_HOME; delete process.env.CLAUDE_CONFIG_DIR;
const {centralSeat}=await import("./central-seat.js");

test("기록을 끈 표식이 있으면 재지 않는다. 표식이 없으면 잰다",{skip:process.platform==="win32"?"중앙은 리눅스와 맥이다":false},async()=>{
  const ask=()=>centralSeat()("prepareTransfer",{session:"box-seat-00000001",attempt:"a",owner:"me",harness:"claude",conversation:conv,dir:cwd}), mark=(d:string)=>join(home,".lively",d,conv);
  const free=await ask(); assert.deepEqual([free.ok,free.ok && free.rest,free.ok && free.transcript.bytes],[true,true,3]);
  for (const d of ["session-off","session-mode"]) { writeFileSync(mark(d),"readonly\n"); const no=await ask(); assert.deepEqual([no.ok,!no.ok && no.reason],[false,"not-kept"]); rmSync(mark(d)); }
  assert.equal((await ask()).ok,true);
});
test("옮겨 온 원문은 임시 파일에 받아 지문을 확인한 다음에만 제자리에 두고, 임시 파일은 남기지 않는다",{skip:process.platform==="win32"?"중앙은 리눅스와 맥이다":false},async()=>{
  const seat=centralSeat(), id="22222222-2222-4333-8444-555555555555", raw=Buffer.from("한 줄\n둘째 줄\n"), sha256=createHash("sha256").update(raw).digest("hex"), parts=()=>readdirSync(temp,{recursive:true}).map(String).filter(x=>/^lively-move-[^/]+\/./.test(x));
  const base={session:"box-seat-00000002",attempt:"a",user:{userId:"me"},owner:"me",harness:"claude",conversation:id,rootKey:"shared",subpath:"x",part:"transcript"}, put=(offset:number,data:Buffer)=>seat("put",{...base,offset,data:data.toString("base64")});
  const placed=()=>readdirSync(home,{recursive:true}).map(String).filter(x=>x.endsWith(id+".jsonl")).map(x=>readFileSync(join(home,x),"utf8")), commit=(o={})=>seat("commit",{...base,bytes:raw.length,sha256,...o});
  const left=(name:string,hours:number)=>{ const at=new Date(Date.now()-hours*3_600_000), d=join(temp,name); mkdirSync(d); writeFileSync(join(d,"part"),"앞 서버가 받다 만 글"); utimesSync(d,at,at); };
  left("lively-move-old",25); left("lively-move-new",23); left("other-old",25);
  await put(0,raw.subarray(0,5)); assert.deepEqual([parts().filter(x=>x.endsWith("/part")),readdirSync(temp).includes("other-old")],[["lively-move-new/part"],true],"오래된 제 폴더만 지운다"); rmSync(join(temp,"lively-move-new"),{recursive:true}); assert.equal(parts().length,1); await assert.rejects(put(9,raw.subarray(9))); await put(5,raw.subarray(5));
  const no=await commit({sha256:"0".repeat(64)}); assert.deepEqual([no.ok,!no.ok && no.code,placed(),parts()],[false,"corrupt",[],[]],"두지 못한 것도 남기지 않는다");
  await put(0,raw);
  assert.equal((await commit()).ok,true); assert.deepEqual([placed(),parts()],[[raw.toString()],[]]);
  assert.equal((await commit()).ok,false,"한 번 둔 조각은 다시 쓰지 않는다");
  // 폴더가 청소되었거나, 그 뒤 누군가 같은 이름을 다른 권한으로 만들어 두었으면 거기에 받지 않는다. 함께 온 두 파일은 새 폴더 하나를 쓴다.
  const dirs=()=>readdirSync(temp).filter(x=>x.startsWith("lively-move-")), [mine]=dirs(); rmSync(join(temp,mine!),{recursive:true}); mkdirSync(join(temp,mine!),{mode:0o755}); chmodSync(join(temp,mine!),0o755);
  await Promise.all([put(0,raw),seat("put",{...base,part:"side/a.txt",offset:0,data:""})]); assert.equal(dirs().length,2); assert.deepEqual(readdirSync(join(temp,mine!)),[],"남의 폴더에는 쓰지 않는다"); assert.equal((await commit()).ok,true); rmSync(join(temp,mine!),{recursive:true});
  assert.equal((await seat("commit",{...base,part:"side/a.txt",bytes:0,sha256:createHash("sha256").update("").digest("hex")})).ok,true);
  await put(0,Buffer.from("버릴 글")); await put(0,raw); assert.equal(parts().length,1,"처음부터 다시 보내면 앞의 것을 지운다"); assert.equal((await commit()).ok,true); assert.deepEqual([placed(),parts()],[[raw.toString()],[]]);
});
