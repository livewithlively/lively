// 윈도우 11 24H2부터 일부 Node는 경로로 잰 볼륨 번호를 0으로 준다(빌드 26100, Node 24.0.0 실측). 연 파일로 잰 번호는 그대로다.
// 그런 컴퓨터에서도 대화 원문을 재고 작업 폴더를 담는다. 정말 바뀐 파일은 여전히 가린다.
import assert from "node:assert/strict";
import fsp from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

const real=fsp.lstat; let dir="", swap:(()=>Promise<void>)|null=null;
before(async()=>{
  dir=await fsp.mkdtemp(join(tmpdir(),"volume-"));
  // 이 시험에서만 lstat을 그 컴퓨터처럼 답하게 한다.
  (fsp as {lstat:unknown}).lstat=async(...a:Parameters<typeof real>)=>{ const s=await real(...a) as unknown as {dev:bigint|number}; s.dev=typeof s.dev==="bigint" ? 0n : 0; await swap?.(); return s; };
  syncBuiltinESMExports();
});
after(async()=>{ (fsp as {lstat:unknown}).lstat=real; syncBuiltinESMExports(); await fsp.rm(dir,{recursive:true,force:true}); });

test("경로로 잰 볼륨 번호가 0이어도 원문을 잰다. 다른 파일로 바뀌면 재지 않는다",async()=>{
  const {measureTransferFile,sameVolume}=await import("../agent-runtime/file-digest.js"), f=join(dir,"a.jsonl"); await fsp.writeFile(f,"{}\n");
  assert.equal((await measureTransferFile(f)).bytes,3);
  swap=async()=>{ swap=null; await fsp.rm(f); await fsp.writeFile(f,"[]\n"); }; await assert.rejects(measureTransferFile(f),/incomplete-transfer-artifact/);
  assert.equal(sameVolume({dev:0n},{dev:7n}),true); assert.equal(sameVolume({dev:7n},{dev:0n}),true); assert.equal(sameVolume({dev:7n},{dev:8n}),false);
});
test("경로로 잰 볼륨 번호가 0이어도 작업 폴더를 담는다",async()=>{
  const {packWorkspace}=await import("./workspace-pack.js"), root=join(dir,"w"); await fsp.mkdir(root); await fsp.writeFile(join(root,"메모.txt"),"사과\n");
  const tmp=join(dir,"tmp"); await fsp.mkdir(tmp); const {manifest}=await packWorkspace(root,{tmp}); assert.deepEqual(manifest.files.map(x=>x.path),["메모.txt"]);
});
