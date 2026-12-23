// #6704. 저장소의 커밋을 옮긴다. 받는 쪽에 원본이 있을 때와 없을 때, 원격이 등록됐을 때와 아닐 때를 가른다.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fetchNeeds, type PackedRepo } from "./workspace-pack.js";
import { ALONE, code, commit, git, listing, type Machine, messy, type Packed, put, rev, rm, tapped, ties, view, world } from "./__fixtures__/pack-world.js";

describe("저장소의 역사를 옮기기",{concurrency:8},()=>{

test("필요한 커밋이 없으면 origin에서 한 번 받고, 그래도 없으면 멈춘다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b");
  await w.push({"later.txt":"나중"}); await git(a.base,"fetch","-q");
  const ra=await w.worktree(a); await put(ra,{"x":"0"}); await commit(ra,"올리지 않은 커밋"); await put(ra,{"x":"1"});
  const p=await w.pack(a);
  await assert.rejects(w.apply(b,p,null,ALONE),code("missing-base"));
  await assert.rejects(w.apply(b,p),code("missing-base"));
  assert.deepEqual(await listing(b.root),{});
  // 커밋은 있어도 파일 내용을 다 받지 않은 클론이면 쓰기 전에 멈춘다.
  await git(w.origin,"config","uploadpack.allowFilter","true"); await git(b.dir,"clone","-q","--filter=blob:none","--no-checkout","file://"+w.origin,"partial");
  await assert.rejects(w.apply(b,p,null,{baseRepo:async()=>join(b.dir,"partial")}),code("missing-base"));
  assert.deepEqual(await listing(b.root),{});
  let fetched=0;
  const baseRepo=async(repo:PackedRepo)=>{ await tapped((op,args)=>{ if (op==="spawn" && args[1].includes("fetch") && args[2].cwd===b.base) fetched++; },()=>fetchNeeds(b.base,repo,b.tmp)); return b.base; };
  await w.move(p,b,null,{baseRepo});
  await baseRepo(p.manifest.repos[0]);
  assert.equal(fetched,1);
  // 이미 있는 저장소에 커밋만 모자라도 같은 길로 받는다.
  await w.push({"later.txt":"더 나중"}); await git(a.base,"fetch","-q"); await commit(ra,"x"); await git(ra,"rebase","-q","origin/main");
  const q=await w.pack(a); await w.move(q,b,p,{baseRepo});
  assert.equal(fetched,2);
  // 올린 적 없는 커밋을 올린 것으로 잘못 알고 있으면 받을 길이 없다.
  await put(ra,{"x":"2"}); await commit(ra,"x"); await git(a.base,"update-ref","refs/remotes/origin/ghost",await rev(ra));
  await assert.rejects(w.apply(b,await w.pack(a),q,{baseRepo}),code("missing-base"));
  await git(b.base,"remote","set-url","origin",join(w.dir,"없는 곳"));
  await assert.rejects(fetchNeeds(b.base,{...p.manifest.repos[0],needs:["1".repeat(40)]},b.tmp),code("missing-base"));
});

test("origin이 없거나 얕은 클론이라 앞을 알 수 없으면 필요한 것을 모두 묶는다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), ra=join(a.root,"repo"), rb=join(b.root,"repo"), empty=join(b.dir,"empty");
  for (const i of ["1","2"]) await w.push({"h":i});
  // 얕아도 끝 커밋이 origin에 있으면 그 위만 묶는다.
  await git(a.root,"clone","-q","--depth","1","file://"+w.origin,"repo");
  const edge=await rev(ra); await git(ra,"checkout","-q","-b","일"); await put(ra,{"x":"1"}); await commit(ra,"c"); await put(ra,{"y":"1"});
  assert.deepEqual((await w.pack(a)).manifest.repos[0].needs,[edge]);
  await git(ra,"remote","remove","origin");
  const alone=await w.pack(a); assert.deepEqual([alone.manifest.repos[0].needs,alone.manifest.repos[0].origin],[[],null]);
  await git(b.dir,"init","-q",empty);
  await w.move(alone,b,null,{baseRepo:async()=>empty});
  assert.equal(await git(rb,"log","--format=%s"),"c\n원본\n");
  await git(empty,"fsck","--no-dangling");
  // 부모가 있는 클론에서는 역사를 자르지 않는다.
  const c=await w.machine("c"); await git(c.base,"fetch","-q");
  await w.move(alone,c);
  assert.equal(await git(join(c.root,"repo"),"log","--format=%s"),"c\n원본\n원본\n원본\n");
  assert.equal(existsSync(join(c.base,".git/shallow")),false);
});

test("받는 쪽이 모르는 origin이면 올린 커밋까지 모두 묶는다",async t=>{
  const w=await world(t), a=await w.machine("a"), r=await w.worktree(a), pushed=await rev(r);
  const seen=async(origins?:string[])=>{ const x=(await w.pack(a,{origins})).manifest.repos[0]; return [x.needs,!!x.bundle]; };
  await git(a.base,"remote","set-url","origin","git@example.com:Team/App.git");
  const known=[[pushed],false], whole=[[],true];
  assert.deepEqual([await seen(),await seen(["https://other/x","https://example.com/team/app"]),await seen(["https://other/x"]),await seen([])],[known,known,whole,whole]);
  await git(a.base,"remote","remove","origin");
  assert.deepEqual(await seen(["https://example.com/team/app"]),whole);
});

test("공유 클론이 없으면 묶음만으로 연결되지 않은 저장소를 만들고, 그 뒤로도 주고받는다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), origins:string[]=[], mine=join(a.root,"로컬"), fresh=join(a.root,"fresh"), far=await w.worktree(a,"far"), thin=join(a.root,"thin");
  await w.push({"h":"1"});
  await git(a.root,"init","-q","로컬"); await put(mine,{"a":"1\n","b":"1\n"}); await commit(mine,"하나"); await git(mine,"checkout","-q","-b","일"); await put(mine,{"a":"2\n","c":"새 파일"}); await git(mine,"add","a"); await put(mine,{"a":"3\n"});
  await git(a.root,"init","-q","-b","처음","fresh"); await put(fresh,{"s":"1","u":"1"}); await git(fresh,"add","s");
  await put(far,{"x":"1"}); await commit(far,"안 올린 커밋"); await put(far,{"x":"2"});
  await git(a.root,"clone","-q","--depth","1","file://"+w.origin,"thin"); await git(thin,"checkout","-q","--detach"); await put(thin,{"x":"1"}); await commit(thin,"얕은 클론 위의 커밋");
  await git(a.base,"remote","set-url","origin","git@example.com:o/far.git");
  const p1=await w.pack(a,{origins}), there=(n:string)=>join(b.root,n);
  await w.move(p1,b,null,ALONE);
  for (const n of ["로컬","far","thin"]) assert.deepEqual(await view(there(n)),await view(join(a.root,n)),n);
  assert.equal(await git(there("fresh"),"status","--porcelain","--branch"),"## No commits yet on 처음\nA  s\n?? u\n");
  for (const n of ["로컬","far","thin","fresh"]) { assert.equal(await rev(there(n),"--absolute-git-dir"),join(there(n),".git")); await git(there(n),"fsck","--no-dangling"); }
  const remote=async(n:string)=>[await git(there(n),"config","remote.origin.url").catch(()=>""),await git(there(n),"config","remote.origin.fetch").catch(()=>"")];
  assert.deepEqual([await remote("far"),await remote("로컬")],[["git@example.com:o/far.git\n","+refs/heads/*:refs/remotes/origin/*\n"],["",""]]);
  // 저쪽에서 고쳐 돌려보내고, 이쪽에서 다시 고쳐 보낸다. 나머지 둘은 여기까지만 본다.
  for (const m of [a,b]) await put(m.root,{"fresh":null,"thin":null});
  await commit(there("로컬"),"저쪽 커밋"); await put(there("로컬"),{"b":"저쪽 수정\n"}); await put(there("far"),{"y":"저쪽"});
  const p2=await w.pack(b,{origins}); await w.move(p2,a,p1,ALONE);
  assert.equal(await git(mine,"log","--format=%s"),"저쪽 커밋\n하나\n");
  await commit(mine,"이쪽 커밋"); await put(far,{"x":"3"});
  const p3=await w.pack(a,{origins}); await w.move(p3,b,p2,ALONE);
  assert.deepEqual(await view(there("로컬")),await view(mine));
  // 연결되지 않은 저장소에는 여기에만 있는 가지나 스태시가 있을 수 있다. 저쪽에서 없애도 지우지 않는다.
  await rm(mine,{recursive:true});
  assert.deepEqual((await w.apply(b,await w.pack(a,{origins}),p3,ALONE)).conflicts,["로컬"]);
});

test("등록된 원격의 일반 클론은 받는 쪽에서도 공유 클론에 붙지 않은 저장소로 만든다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), ra=join(a.root,"repo"), rb=join(b.root,"repo"), side="refs/remotes/origin/feature/옆";
  await w.push({"later.txt":"나중"}); await git(a.root,"clone","-q",w.origin,"repo");
  await git(ra,"checkout","-q","-b","feature/옆"); await put(ra,{"옆":"1"}); await commit(ra,"옆 가지"); await git(ra,"tag","-a","v1","-m","첫 판"); await git(ra,"tag","light"); await git(ra,"push","-q","origin","HEAD","v1","light");
  await git(ra,"checkout","-q","main"); await messy(ra);
  // 원격에서 지워진 가지 둘. 하나는 받는 쪽에 커밋이 없고, 하나는 커밋만 남고 내용이 정리됐다.
  const lost=[(await git(ra,"commit-tree","-m","없는 커밋","HEAD^{tree}")).trim(),(await git(ra,"commit-tree","-m","내용 없는 커밋",(await git(ra,"write-tree")).trim())).trim()];
  for (const [i,id] of lost.entries()) await git(ra,"update-ref","refs/remotes/origin/gone/"+i,id);
  await put(w.dir,{"commit":await git(ra,"cat-file","commit",lost[1])}); assert.equal((await git(b.base,"hash-object","-w","-t","commit",join(w.dir,"commit"))).trim(),lost[1]);
  const p=await w.pack(a);
  assert.match((await ties(ra)).status,/^## main\.\.\.origin\/main \[ahead 1\]/);
  // 공유 클론에도 필요한 커밋이 없거나, 커밋만 있고 내용은 받지 않았으면 쓰기 전에 멈춘다.
  await git(w.origin,"config","uploadpack.allowFilter","true"); await git(b.dir,"clone","-q","--filter=blob:none","--no-checkout","file://"+w.origin,"partial");
  await assert.rejects(w.apply(b,p),code("missing-base")); await assert.rejects(w.apply(b,p,null,{baseRepo:async()=>join(b.dir,"partial")}),code("missing-base"));
  assert.deepEqual(await listing(b.root),{});
  // 받는 쪽 공유 클론도 main을 쓰고 있다. 거기에는 아무 흔적도 남기지 않고, 그것이 없어져도 온전하다.
  await git(b.base,"fetch","-q"); const base=await listing(b.base,{stamps:true});
  await w.move(p,b);
  assert.deepEqual(await listing(b.base,{stamps:true}),base);
  await rm(b.base,{recursive:true});
  assert.deepEqual([await view(rb),await ties(rb),await rev(rb,"--absolute-git-dir")],[await view(ra),await ties(ra),join(rb,".git")]);
  await git(rb,"fsck","--no-dangling");
  // 저쪽에서 올리기만 했으면 파일은 그대로 두고 추적 가지만 맞춘다. 따라가는 가지가 남아 있어 인자 없이 올라간다.
  await git(rb,"push","-q"); const q=await w.pack(b); await git(a.base,"fetch","-q");
  assert.equal(q.manifest.digest,p.manifest.digest);
  assert.equal((await w.move(q,a,p)).written,0);
  assert.deepEqual(await ties(ra),await ties(rb));
  const quiet=await listing(ra,{stamps:true}); await w.move(q,a,q); assert.deepEqual(await listing(ra,{stamps:true}),quiet);
  // 저쪽에서 커밋해 올린 것은 이쪽 공유 클론에만 있다. 그 사이 여기서 따로 받아 움직인 가지와 이미 있는 태그는 두고 나머지를 맞춘다.
  await commit(rb,"저쪽에서 모두 커밋"); await git(rb,"push","-q"); await git(rb,"push","-q","-f","origin","HEAD:feature/옆"); await put(rb,{"a.txt":"저쪽 수정\n"}); await git(rb,"tag","-f","light"); await git(rb,"tag","v2");
  const n=await w.pack(b); assert.deepEqual(n.manifest.repos[0].needs,[await rev(rb)]);
  await git(a.base,"fetch","-q"); await git(ra,"update-ref",side,"HEAD~1");
  const kept=()=>Promise.all([side,"refs/tags/light"].map(name=>rev(ra,name))), mark=await kept();
  await w.move(n,a,q);
  assert.deepEqual(await view(ra),await view(rb));
  assert.deepEqual(await kept(),mark);
  const [mine,theirs]=await Promise.all([ra,rb].map(ties)), rest=(refs:string[])=>refs.filter(l=>!l.startsWith(side) && !l.startsWith("refs/tags/light "));
  assert.deepEqual({...mine,refs:rest(mine.refs)},{...theirs,refs:rest(theirs.refs)});
  await git(ra,"fsck","--no-dangling");
});

test("역사 전체는 한 번만 묶고, 그 뒤로는 바뀐 것만 묶어 차례로 푼다",async t=>{
  const w=await world(t), [a,b,c,d,e]=await Promise.all(["a","b","c","d","e"].map(n=>w.machine(n))), ra=join(a.root,"repo"), rb=join(b.root,"repo"), rd=join(d.root,"repo");
  const pack=(m:Machine,last?:Packed)=>w.pack(m,{origins:[],sent:last?.manifest.repos}), pair=(p:Packed)=>{ const {bundle,whole}=p.manifest.repos[0]; assert.ok(bundle && whole); return {bundle,whole}; };
  // 되살리며 내려받은 묶음을 돌려준다.
  const receive=async(p:Packed,from:string,m:Machine,base:Packed|null)=>{
    const asked:string[]=[]; await w.move(p,m,base,{...ALONE,blob:async id=>{ asked.push(id); return join(w.store,id); }});
    assert.deepEqual(await view(join(m.root,"repo")),await view(from)); await git(join(m.root,"repo"),"fsck","--no-dangling");
    return asked;
  };
  await git(a.root,"init","-q","repo"); await put(ra,{"큰 파일":randomBytes(50_000),"f":"1\n"}); await commit(ra,"하나");
  const p1=await pack(a), first=pair(p1);
  assert.deepEqual([first.whole.sha256,first.whole.head],[first.bundle.sha256,await rev(ra)]);
  const again=await pack(a,p1); assert.deepEqual([again.manifest,again.blobs.size],[p1.manifest,0]);
  assert.deepEqual(await receive(p1,ra,b,null),[first.whole.sha256]);
  await put(ra,{"f":"2\n"}); await commit(ra,"둘"); await put(ra,{"g":"새 파일\n"});
  const p2=await pack(a,p1), second=pair(p2), {size}=second.bundle;
  assert.deepEqual([second.whole,size<3000],[first.whole,true],String(size));
  // 전체를 이미 가진 컴퓨터는 증분만, 처음 보는 컴퓨터는 둘 다 받는다.
  assert.deepEqual(await receive(p2,ra,b,p1),[second.bundle.sha256]);
  assert.deepEqual(await receive(p2,ra,c,null),[first.whole.sha256,second.bundle.sha256]);
  // 절반까지는 증분이고 1바이트라도 넘으면 전체다.
  const forged=async(half:number)=>pair(await w.pack(a,{origins:[],sent:[{...p1.manifest.repos[0],whole:{...first.whole,size:half}}]})).whole.sha256===first.whole.sha256;
  assert.deepEqual([await forged(size*2),await forged(size*2-1)],[true,false]);
  // 되살린 컴퓨터에서 곧바로 고쳐 보내도 증분이다.
  await commit(rb,"저쪽 커밋"); const p3=await pack(b,p2); assert.deepEqual([pair(p3).whole,pair(p3).bundle.size<3000],[first.whole,true]);
  assert.deepEqual(await receive(p3,rb,a,p2),[pair(p3).bundle.sha256]);
  // 많이 늘었거나, 되돌렸거나, 역사를 고쳐 썼으면 전체를 새로 묶는다.
  const fresh=async(last:Packed)=>{ const p=await pack(a,last), {whole,bundle}=pair(p); assert.deepEqual([whole.sha256,whole.head],[bundle.sha256,await rev(ra)]); assert.notEqual(whole.sha256,pair(last).whole.sha256); return p; };
  await put(ra,{"큰 파일 2":randomBytes(50_000)}); await commit(ra,"셋"); const p4=await fresh(p3);
  await git(ra,"reset","-q","--hard","HEAD~1"); const p5=await fresh(p4);
  await git(ra,"commit","-q","--amend","-m","고쳐 쓴 커밋"); await receive(await fresh(p5),ra,b,p3);
  // 얕은 클론은 역사가 끊긴 자리까지 그대로 이어진다.
  await w.push({"큰 파일":randomBytes(50_000)}); await git(d.root,"clone","-q","--depth","1","file://"+w.origin,"repo");
  const q1=await pack(d); await put(rd,{"x":"1"}); await commit(rd,"얕은 클론 위의 커밋"); const q2=await pack(d,q1);
  assert.deepEqual([pair(q2).whole,pair(q2).bundle.size<3000],[pair(q1).whole,true]);
  await receive(q2,rd,e,null);
});

test("분리된 HEAD와 첫 커밋 전의 저장소도 옮긴다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), ra=await w.worktree(a), fresh=join(a.root,"fresh"), empty=join(b.dir,"empty");
  await git(ra,"checkout","-q","--detach"); await put(ra,{"x":"1"}); await commit(ra,"c"); await put(ra,{"x":"2"});
  await git(a.root,"init","-q","fresh"); await put(fresh,{"s":"1","u":"1"}); await git(fresh,"add","s");
  await git(b.dir,"init","-q",empty);
  const baseRepo=async(r:PackedRepo)=>r.path==="fresh" ? empty : b.base, p=await w.pack(a);
  assert.deepEqual(p.manifest.repos.map(r=>[r.path,r.branch,/^0+$/.test(r.head)]),[["fresh","main",true],["repo",null,false]]);
  // 받는 쪽 빈 저장소의 HEAD가 같은 가지를 가리키면 그 가지를 쓰는 중이다.
  assert.deepEqual((await w.apply(b,p,null,{baseRepo})).conflicts,["fresh"]);
  await git(empty,"symbolic-ref","HEAD","refs/heads/base");
  await w.move(p,b,null,{baseRepo});
  assert.deepEqual(await view(join(b.root,"repo")),await view(ra));
  assert.equal(await git(join(b.root,"fresh"),"status","--porcelain"),"A  s\n?? u\n");
  // 내용은 그대로고 가지 이름만 바꿨다.
  await git(fresh,"symbolic-ref","HEAD","refs/heads/다른-이름"); const q=await w.pack(a); await w.move(q,b,p,{baseRepo});
  assert.equal(await git(join(b.root,"fresh"),"symbolic-ref","HEAD"),"refs/heads/다른-이름\n");
  await git(fresh,"commit","-qm","첫 커밋"); await commit(ra,"분리된 채로 커밋"); await git(ra,"checkout","-q","project/1");
  await w.move(await w.pack(a),b,q,{baseRepo});
  assert.equal(await git(join(b.root,"fresh"),"log","--format=%s"),"첫 커밋\n");
});

});
