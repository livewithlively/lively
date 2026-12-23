// #6704. 그 사람의 계정으로 대화 원문을 다루는 손. 파일 도우미는 이 컴퓨터의 작은 프로그램이 흉내 낸다. 직접 다룰 때와 답이 같아야 한다.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir=mkdtempSync(join(tmpdir(),"seat-files-")), mute=join(dir,"mute"), relay=join(dir,"member.cjs");
after(()=>rmSync(dir,{recursive:true,force:true}));
writeFileSync(relay,`const fs=require("fs"),cp=require("child_process"),[,,slug,who,,...argv]=process.argv; if(fs.existsSync(${JSON.stringify(mute)}))process.exit(0);
  if(who!=="box_me")process.exit(9); const c=cp.spawn(argv[0],argv.slice(1),{stdio:"inherit"}); c.on("close",x=>process.exit(x??1));`);
Object.assign(process.env,{LIVELY_MEMBER_EXEC:process.execPath+" "+relay+" {slug}",LIVELY_SHARED_DIR:join(dir,"shared"),LIVELY_MEMBER_ISOLATION:"1"});
(await import("../terminal/catalog.js")).installTenantSlugResolver(()=>"acme");
const {seatFiles,sideDigest}=await import("./seat-files.js"), posix={skip:process.platform==="win32"?"게스트와 중앙은 리눅스다":false};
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
test("놓을 때는 온전한 파일로 바꾼다. 도우미가 답하지 않으면 «없다»가 아니라 실패다",posix,async()=>{
  const member=seatFiles("box_me"), own=seatFiles(null), to=join(dir,"새 홈/깊은 자리/conv.jsonl"), src=(b:Buffer)=>({size:b.length,read:async (x:number,y:number)=>b.subarray(x,y)});
  await member.place(to,src(big),true); assert.equal(sha(readFileSync(to)),sha(big)); assert.equal(statSync(to).mode&0o077,0,"그 사람만 읽는다");
  await own.place(to,src(Buffer.from("새 판")),true); assert.equal(readFileSync(to,"utf8"),"새 판"); assert.equal(sha(readFileSync(to+".before-move")),sha(big)); await own.place(join(dir,"곁"),src(Buffer.from("x")),false); assert.ok(!existsSync(join(dir,"곁.before-move")));
  writeFileSync(mute,""); await assert.rejects(member.measure(to)); await assert.rejects(member.side(to)); rmSync(mute);
});
