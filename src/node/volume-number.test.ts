// 윈도우 11 24H2부터 일부 Node는 경로로 잰 볼륨 번호를 엉뚱한 값으로 준다(file-digest.ts의 sameVolume). 연 파일로 잰 번호는 그대로다.
// 그런 컴퓨터에서도 대화 원문을 재고 작업 폴더를 담는다. 정말 바뀐 파일은 여전히 가린다.
import assert from "node:assert/strict";
import fsp from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

const real=fsp.lstat, realStat=fsp.stat, platform=Object.getOwnPropertyDescriptor(process,"platform")!; let dir="", swap:(()=>Promise<void>)|null=null, wrong=0;
const on=(name:string)=>Object.defineProperty(process,"platform",{...platform,value:name});
before(async()=>{
  dir=await fsp.mkdtemp(join(tmpdir(),"volume-"));
  // 이 시험에서만 경로로 재는 둘을 그 컴퓨터처럼 답하게 한다.
  const like=(f:typeof real | typeof realStat)=>async(...a:Parameters<typeof real>)=>{ const s=await (f as typeof real)(...a) as unknown as {dev:bigint|number}; s.dev=typeof s.dev==="bigint" ? BigInt(wrong) : wrong; await swap?.(); return s; };
  Object.assign(fsp,{lstat:like(real),stat:like(realStat)});
  syncBuiltinESMExports();
});
after(async()=>{ Object.defineProperty(process,"platform",platform); Object.assign(fsp,{lstat:real,stat:realStat}); syncBuiltinESMExports(); await fsp.rm(dir,{recursive:true,force:true}); });

test("윈도우에서는 경로로 잰 볼륨 번호가 엉뚱해도 원문을 잰다. 다른 파일로 바뀌면 재지 않는다",async()=>{
  const {measureTransferFile,sameVolume}=await import("../agent-runtime/file-digest.js"), f=join(dir,"a.jsonl"); await fsp.writeFile(f,"{}\n");
  on("win32"); for (wrong of [0,12_345]) assert.equal((await measureTransferFile(f)).bytes,3);
  swap=async()=>{ swap=null; await fsp.rm(f); await fsp.writeFile(f,"[]\n"); }; await assert.rejects(measureTransferFile(f),/incomplete-transfer-artifact/);
  on("linux"); await assert.rejects(measureTransferFile(f),/incomplete-transfer-artifact/,"다른 운영체제에서는 볼륨까지 견준다");
  assert.equal(sameVolume({dev:7n},{dev:8n},"win32"),true); assert.equal(sameVolume({dev:7n},{dev:8n},"darwin"),false); assert.equal(sameVolume({dev:7n},{dev:7n},"darwin"),true);
});
test("윈도우에서는 경로로 잰 볼륨 번호가 엉뚱해도 작업 폴더를 담는다",async()=>{
  on("win32"); const {packWorkspace}=await import("./workspace-pack.js"), root=join(dir,"w"), tmp=join(dir,"tmp"); await fsp.mkdir(root); await fsp.mkdir(tmp); await fsp.writeFile(join(root,"메모.txt"),"사과\n");
  for (wrong of [0,12_345]) { const {manifest}=await packWorkspace(root,{tmp}); assert.deepEqual(manifest.files.map(x=>x.path),["메모.txt"]); }
});
test("윈도우에서는 경로로 잰 볼륨 번호가 엉뚱해도 이어 열 대화를 읽는다. 다른 파일로 바뀌면 읽지 않는다",async()=>{
  const {openLocalForkSource}=await import("../terminal/session-fork-copy.js"), f=join(dir,"b.jsonl"); await fsp.writeFile(f,"{}\n");
  on("win32"); for (wrong of [0,12_345]) { const {src,close}=await openLocalForkSource(f,[dir]); assert.equal(src.size,3); await close(); }
  on("linux"); await assert.rejects(openLocalForkSource(f,[dir]),/바뀌었습니다/,"다른 운영체제에서는 볼륨까지 견준다");
  on("win32"); const was=fsp.realpath; Object.assign(fsp,{realpath:async(p:string)=>{ if (p===f) { Object.assign(fsp,{realpath:was}); await fsp.rename(f,f+".old"); await fsp.writeFile(f,"[]\n"); } return was(p); }}); syncBuiltinESMExports();
  try { await assert.rejects(openLocalForkSource(f,[dir]),/바뀌었습니다/); } finally { Object.assign(fsp,{realpath:was}); syncBuiltinESMExports(); }
});
