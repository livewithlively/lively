// #6704. 그 사람의 계정으로 대화 원문을 다루는 손. 파일 도우미는 이 컴퓨터의 작은 프로그램이 흉내 낸다. 직접 다룰 때와 답이 같아야 한다.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFileSync, chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const dir=mkdtempSync(join(tmpdir(),"seat-files-")), mute=join(dir,"mute"), relay=join(dir,"member.cjs");
after(()=>rmSync(dir,{recursive:true,force:true}));
writeFileSync(relay,`const fs=require("fs"),cp=require("child_process"),[,,slug,who,,...argv]=process.argv; if(fs.existsSync(${JSON.stringify(mute)}))process.exit(0);
  if(who!=="box_me")process.exit(9); const c=cp.spawn(argv[0],argv.slice(1),{stdio:"inherit"}); c.on("close",x=>process.exit(x??1));`);
Object.assign(process.env,{LIVELY_MEMBER_EXEC:process.execPath+" "+relay+" {slug}",LIVELY_SHARED_DIR:join(dir,"shared"),LIVELY_MEMBER_ISOLATION:"1"});
(await import("../terminal/catalog.js")).installTenantSlugResolver(()=>"acme");
const {mutedHere,seatFiles,sideDigest}=await import("./seat-files.js"), posix={skip:process.platform==="win32"?"게스트와 중앙은 리눅스다":false};
const sha=(s:string|Buffer)=>createHash("sha256").update(s).digest("hex"), big=Buffer.alloc(3_000_000,"가나다\n");

test("재고 읽은 값이 직접 다룰 때와 같다. 링크와 특수 파일은 세지 않는다",posix,async()=>{
  const home=join(dir,"home"), talk=join(home,"conv.jsonl"), side=join(home,"conv"); mkdirSync(join(side,"tool-results/깊이"),{recursive:true});
  writeFileSync(talk,big); writeFileSync(join(side,"tool-results/a.txt"),"결과"); writeFileSync(join(side,"tool-results/깊이/b.txt"),""); writeFileSync(join(home,"남의 것"),"비밀"); symlinkSync(join(home,"남의 것"),join(side,"link"));
  const own=seatFiles(null), member=seatFiles("box_me");
  for (const f of [own,member]) {
    assert.deepEqual(await f.measure(talk),{bytes:big.length,sha256:sha(big)}); assert.equal(await f.measure(join(home,"없음.jsonl")),null,"없는 것은 null이다"); await assert.rejects(f.measure(join(side,"link")));
    assert.deepEqual((await f.side(talk)).sort((a,b)=>a.name<b.name?-1:1),[{name:"tool-results/a.txt",size:6,sha256:sha("결과")},{name:"tool-results/깊이/b.txt",size:0,sha256:sha("")}]); assert.deepEqual(await f.side(join(home,"rollout.log")),[]);
    const mid=await f.read(talk,1_000_001,512*1024); assert.deepEqual([mid.size,sha(mid.data)],[big.length,sha(big.subarray(1_000_001,1_000_001+512*1024))]); assert.equal((await f.read(talk,big.length-3,100)).data.length,3); assert.equal((await f.read(talk,big.length,100)).data.length,0);
  }
  assert.equal(sideDigest(await own.side(talk)),sideDigest(await member.side(talk)));
});
test("이름이 여럿인 파일도 잰다. 하위 에이전트의 기록처럼 재는 사이 뒤로 자라는 곁 파일은 잰 만큼만 담고, 원문이 바뀌었으면 버린다(#6706)",posix,async()=>{
  const home=join(dir,"자라는 집"), talk=join(home,"conv.jsonl"), sub=join(home,"conv/subagents/agent-1.jsonl"), own=seatFiles(null), long=Buffer.alloc(12_000_000,"가나다\n"); mkdirSync(dirname(sub),{recursive:true});
  writeFileSync(talk,long); writeFileSync(sub,long); linkSync(talk,join(home,"다른 이름")); linkSync(sub,join(home,"또 다른 이름"));
  assert.deepEqual(await own.measure(talk),{bytes:long.length,sha256:sha(long)}); assert.equal((await own.side(talk))[0]?.sha256,sha(long));
  // 재는 동안 계속 바꾼다. 읽는 데 몇 ms는 걸리는 크기라 반드시 겹친다.
  const during=async<T>(change:()=>void,look:()=>Promise<T>)=>{ let on=true; const tick=()=>{ if (on) { change(); setImmediate(tick); } }; tick(); try { return await look(); } finally { on=false; } };
  const grow=(f:string)=>()=>appendFileSync(f,"더 적은 줄\n"), [got]=await during(grow(sub),()=>own.side(talk)); assert.ok(got!.size>=long.length); assert.equal(got!.sha256,sha(readFileSync(sub).subarray(0,got!.size)));
  await assert.rejects(during(grow(talk),()=>own.measure(talk)),/^Error: file-changed$/); const next=join(home,"새 원문");
  // 답을 하던 도중에는 원문이 계속 자란다. 앞에서 정한 만큼만 재면 그사이 자라도 값이 같다. 정한 데까지 없으면 있는 만큼이다.
  const part={bytes:7_000_001,sha256:sha(long.subarray(0,7_000_001))}; assert.deepEqual(await during(grow(talk),()=>own.measure(talk,part.bytes)),part); assert.deepEqual(await during(grow(talk),()=>seatFiles("box_me").measure(talk,part.bytes)),part);
  for (const f of [own,seatFiles("box_me")]) { assert.deepEqual(await f.measure(talk,1e12),{bytes:statSync(talk).size,sha256:sha(readFileSync(talk))}); assert.equal(await f.measure(join(home,"없음.jsonl"),10),null); }
  await assert.rejects(during(()=>{ writeFileSync(next,"다른 글"); renameSync(next,sub); },()=>own.side(talk)),/^Error: file-changed:subagents\/agent-1\.jsonl$/,"어느 파일인지 말한다");
});
test("놓을 때는 온전한 파일로 바꾼다. 도우미가 답하지 않으면 «없다»가 아니라 실패다",posix,async()=>{
  const member=seatFiles("box_me"), own=seatFiles(null), to=join(dir,"새 홈/깊은 자리/conv.jsonl"), src=(b:Buffer)=>({size:b.length,read:async (x:number,y:number)=>b.subarray(x,y)});
  await member.place(to,src(big),true); assert.equal(sha(readFileSync(to)),sha(big)); assert.equal(statSync(to).mode&0o077,0,"그 사람만 읽는다");
  await own.place(to,src(Buffer.from("새 판")),true); assert.equal(readFileSync(to,"utf8"),"새 판"); assert.equal(sha(readFileSync(to+".before-move")),sha(big)); await own.place(join(dir,"곁"),src(Buffer.from("x")),false); assert.ok(!existsSync(join(dir,"곁.before-move")));
  writeFileSync(mute,""); await assert.rejects(member.measure(to)); await assert.rejects(member.side(to)); rmSync(mute);
});

test("세션 안에서 기록을 껐거나 읽기전용으로 바꾼 대화를 그 컴퓨터의 표식으로 안다(#6706)",posix,async()=>{
  const home=join(dir,"표식 집"), lively=join(home,".lively"), at=(rel:string)=>join(home,rel), hand=await seatFiles(null), here=(file:string,conv="c-1")=>mutedHere(hand,file,conv);
  const claude=at(".claude/projects/-w/c-1.jsonl"), codex=at(".codex/sessions/2026/12/23/rollout-c-1.jsonl"); for (const d of ["session-off","session-mode"]) mkdirSync(join(lively,d),{recursive:true});
  assert.deepEqual([await here(claude),await here(codex)],[false,false]);
  for (const [d,text] of [["session-off","2026"],["session-mode","readonly\n"],["session-mode",""]]) { const f=join(lively,d,"c-1"); writeFileSync(f,text); assert.deepEqual([await here(claude),await here(codex),await here(claude,"c-2")],[true,true,false],d); rmSync(f); }
  // 하네스 설정 폴더를 따로 둔 자리면 원문의 경로로는 홈을 모른다. 이 컴퓨터의 홈을 함께 본다. 읽지 못하면 «껐다»도 «아니다»도 아니다.
  writeFileSync(join(lively,"session-off","c-1"),""); const far=join(dir,"다른 자리/c-1.jsonl"), member=seatFiles("box_me"), apart=async(at:string|undefined,f:()=>Promise<void>)=>{ const was=process.env.LIVELY_HOME; if (at) process.env.LIVELY_HOME=at; try { await f(); } finally { if (was===undefined) delete process.env.LIVELY_HOME; else process.env.LIVELY_HOME=was; } };
  assert.deepEqual([await here(far),await here(claude,"")],[false,false]); await apart(home,async()=>assert.equal(await here(far),true));
  // 계정을 나눈 사람의 표식은 그 사람의 홈에만 있다. 그 계정으로 이 프로세스의 홈을 열면 권한이 없어 늘 실패하고, 그러면 그 사람은 세션을 옮기지 못한다.
  assert.equal(await mutedHere(member,claude,"c-1"),true); assert.deepEqual(member.homes(),[]); const locked=join(dir,"잠긴 홈"); mkdirSync(join(locked,".lively"),{recursive:true}); chmodSync(join(locked,".lively"),0);
  try { await apart(locked,async()=>{ if (process.getuid?.()!==0) await assert.rejects(here(far)); assert.equal(await mutedHere(member,far,"c-1"),false); }); } finally { chmodSync(join(locked,".lively"),0o700); }
  await assert.rejects(mutedHere({homes:()=>[],measure:async()=>{ throw Object.assign(Error("거절"),{code:"EACCES"}); }},claude,"c-2"));
});

test("남의 컴퓨터에서 연 클로드 세션은 그 사람 몫으로 따로 둔 폴더에서 찾는다. 다른 사람의 것은 찾지 않는다",async()=>{
  const {transcriptAt}=await import("./seat-files.js"), {memberHomes}=await import("./member-ai.js"), set={LIVELY_PROFILES_ROOT:join(dir,"profiles"),LIVELY_NODE_TOKEN:"x",LIVELY_GATEWAY_URL:"https://gw.example"}, was=Object.keys(set).map(k=>[k,process.env[k]] as const); Object.assign(process.env,set);
  try {
    const id="6f1c2d3e-0000-4000-8000-000000000001", cwd=join(dir,"work"), file=join(memberHomes("me").claudeRoot,"projects",cwd.replace(/[^a-zA-Z0-9]/g,"-"),id+".jsonl"), q={harness:"claude",conversation:id,dir:cwd,owner:"me",hostProfile:false}; mkdirSync(dirname(file),{recursive:true}); writeFileSync(file,"{}\n");
    assert.equal(await transcriptAt(q,null),file); assert.equal(await transcriptAt({...q,dir:"",reported:file},null),file,"훅이 보고한 경로"); assert.equal(await transcriptAt({...q,owner:"other",reported:file},null),null,"남의 것");
    assert.equal(await transcriptAt({...q,reported:file,hostProfile:true},null),null,"자기 컴퓨터에서 연 세션은 그 컴퓨터의 홈에서 돈다");
  } finally { for (const [k,v] of was) if (v===undefined) delete process.env[k]; else process.env[k]=v; }
});
