// #6704. 되살리는 도중 어느 쓰기에서 끊겨도 같은 판으로 다시 부르면 끝난다.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ALONE, type ApplyOptions, commit, copyTree, cutter, git, listing, messy, type Packed, put, read, readdir, rm, tapped, ties, world, SEED } from "./__fixtures__/pack-world.js";

describe("되살리다 끊기기",{concurrency:8},()=>{

test("어디에서 끊겨도 같은 새 판으로 다시 부르면 끝난다",async t=>{
  const w=await world(t,{...SEED,"was-dir/in":"1","to-dir":"1"}), a=await w.machine("a"), ra=await w.worktree(a);
  await put(a.root,{"f1":"1","f2":"1","옛 폴더/f3":"1"}); await messy(ra);
  const p1=await w.pack(a);
  // 같은 두 상태를 공유 클론에 붙지 않은 일반 클론으로도 만든다. 둘째 상태의 커밋은 원격에만 있고, 추적 가지가 하나 늘었다.
  const own=await w.machine("own"), ro=join(own.root,"repo");
  await w.move(await w.pack(a,{origins:[]}),own,null,ALONE); await git(ro,"fetch","-q"); const c1=await w.pack(own);
  await put(a.root,{"f1":"2","f2":null,"옛 폴더":null,"새 폴더/f4":"2"});
  await commit(ra,"모두 커밋"); await put(ra,{"was-dir":null,"to-dir":null}); await put(ra,{"was-dir":"2","to-dir/in":"2","a.txt":"a3\n"}); await git(ra,"add","a.txt");
  const p2=await w.pack(a), whole=await w.pack(a,{origins:[]}), want=[await listing(a.root,{skip:/^repo$/}),await git(ra,"status","--porcelain","-z")];
  await w.move(whole,own,c1,ALONE); await git(ro,"push","-q","origin","HEAD:refs/heads/올림"); const c2=await w.pack(own), tied=await ties(ro);
  let points=0;
  const run=async(name:string,p:Packed,base:Packed|null,o:ApplyOptions,part:number,of:number)=>{
    const m=await w.machine(name), saved=join(w.dir,name+"-saved"), copy=(from:string,to:string)=>copyTree(from,to,{recursive:true,verbatimSymlinks:true,preserveTimestamps:true});
    if (p===c2) await git(m.base,"fetch","-q");
    if (base) { await w.move(base,m); await put(m.root,{"repo/local.cfg":"여기 설정"}); }
    await copy(m.dir,saved);
    for (let at=part;;at+=of) {
      if (await tapped(cutter(m,at),()=>w.apply(m,p,base,o)).then(()=>true,e=>{ assert.match(String(e),/끊김/); return false; })) return;
      points++;
      // 쓰기 시작했으면, 그 사이 중앙이 아는 합의가 달라졌어도 새 판이 같은 한 이어진다.
      await w.move(p,m,existsSync(join(m.root,".lively/workspace-pack.json")) ? [base,null,p][at%3] : base,o);
      assert.deepEqual([await listing(m.root,{skip:/^repo$/}),await git(join(m.root,"repo"),"status","--porcelain","-z")],want,name+" "+at);
      if (base) assert.equal(await read(m.root,"repo/local.cfg"),"여기 설정");
      if (p===c2) assert.deepEqual(await ties(join(m.root,"repo")),tied,name+" "+at);
      else if (o!==ALONE) assert.deepEqual((await readdir(join(m.base,".git/worktrees/repo"))).filter(f=>/lively|lock/.test(f)),["locked"],"쓰다 만 것은 없고 등록은 잠겨 있다");
      await rm(m.dir,{recursive:true}); await copy(saved,m.dir);
    }
  };
  // 새로 만드는 두 길은 객체·파일·색인·가지를 놓는 코드가 그 자리에서 바꿀 때와 같다. 몇 지점씩 건너뛰며 본다.
  await Promise.all([...[0,1,2].map(i=>run("in"+i,p2,p1,{},i,3)),run("new",p2,null,{},3,4),run("alone",whole,null,ALONE,1,4),run("own-in",c2,c1,{},2,4),run("own-new",c2,null,{},0,4)]);
  assert.ok(points>=45,String(points));
});

});
