// #6704. 작업 폴더를 서버를 거쳐 주고받는다. 진짜 HTTP 서버와 표로 확인한다.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { plainOrigin, WorkspacePackError, type WorkspaceManifest } from "./workspace-pack.js";
import { runPackJob, type PackApi } from "./workspace-pack-job.js";
import { central, code, commit, copyTree, git, headers, HOME, listing, type Machine, messy, mkdir, put, read, readdir, readFile, rev, rm, sha, tapped, view, world, writeFile } from "./__fixtures__/pack-world.js";

describe("작업 폴더 주고받기",{concurrency:8},()=>{

test("서버를 거쳐 보내고 받는다. 바뀐 것이 없으면 내용을 보내지 않는다",async t=>{
  const w=await world(t), s=await central(t), a=await w.machine("a"), b=await w.machine("b"), c=await w.machine("c"), r=await w.worktree(a);
  await put(a.root,{"문서.md":"문서","빈 파일":""}); await put(r,{"x":"1"}); await commit(r,"c"); await put(r,{"y":"2"});
  const push={op:"push",root:a.root,url:s.url,headers,tmp:a.tmp,cacheFile:join(a.dir,"cache/hash.json")}, one=await runPackJob(push);
  assert.equal(one.ok,true,JSON.stringify(one));
  assert.deepEqual([one.files,one.repos,one.bytesSent],[2,1,[...s.blobs.values()].reduce((n,x)=>n+x.length,0)]);
  const two=await tapped((op,[path])=>{ if (op==="open") assert.ok(!String(path).startsWith(a.root),"다시 읽음 "+path); },()=>runPackJob(push));
  assert.deepEqual([two.ok,two.bytesSent,two.digest],[true,0,one.digest]);
  s.log.length=0;
  const local=await runPackJob({op:"digest",root:a.root,tmp:a.tmp,cacheFile:push.cacheFile});
  assert.deepEqual([local.ok,local.digest,s.log],[true,one.digest,[]]);
  const pull=(m:Machine)=>({op:"pull",root:m.root,url:s.url,headers,tmp:m.tmp,repos:{repo:m.base}}), got=await runPackJob(pull(b));
  assert.deepEqual([got.ok,got.digest,got.expected],[true,one.digest,one.digest],JSON.stringify(got));
  assert.deepEqual(await view(join(b.root,"repo")),await view(r));
  // 받을 것이 없으면 블롭도 받지 않고, 이쪽 폴더를 다시 읽거나 쓰지도 않는다.
  const cached={...pull(b),cacheFile:join(b.dir,"hash.json")}; await runPackJob(cached); s.log.length=0;
  const reread=await tapped((op,[path])=>{ if (["open","writeFile","rename"].includes(op)) assert.ok(!String(path).startsWith(b.root),op+" "+path); },()=>runPackJob(cached));
  assert.deepEqual([reread.ok,s.log],[true,["GET manifest","PUT placed"]],JSON.stringify(reread));
  s.base=s.manifest; await put(r,{"y":"3"}); await runPackJob({...push,origins:[]}); await put(b.root,{"repo/y":"여기서 고침"});
  assert.deepEqual(await runPackJob(pull(b)),{ok:false,code:"conflict",conflicts:["repo"]});
  // 받는 쪽에 등록되지 않은 저장소는 묶음만으로 만든다.
  s.base=null; const whole=await runPackJob({...pull(c),repos:{}}); assert.deepEqual([whole.ok,whole.digest],[true,whole.expected],JSON.stringify(whole));
  assert.deepEqual(await view(join(c.root,"repo")),await view(r));
  // 다른 세션 몫은 담지 않는다. 다시 열기 전의 번호로 적힌 것은 이 세션의 것이고, 나눠 쓰지 않는 폴더(owners 없음)는 모두 담는다.
  await writeFile(join(await rev(r,"--absolute-git-dir"),"lively-owner.json"),"{\"session\":\"s-2\"}");
  const repos=async(o:object)=>(await runPackJob({...push,op:"digest",session:"s-1",cwd:"",...o})).repos;
  assert.deepEqual([await repos({owners:["s-1"]}),await repos({owners:["s-1"],cwd:"repo/dir"}),await repos({owners:["s-1","s-2"]}),await repos({})],[0,1,1,1]);
  assert.deepEqual([await readdir(a.tmp),await readdir(b.tmp)],[[],[]]);
});

test("서버에 남은 묶음 위에는 바뀐 것만 보내고, 서버가 지웠으면 전체를 다시 보낸다",async t=>{
  const w=await world(t), s=await central(t), a=await w.machine("a"), b=await w.machine("b"), c=await w.machine("c"), ra=join(a.root,"repo"), rb=join(b.root,"repo"), cacheFile=(m:Machine)=>join(m.dir,"cache.json");
  const job=(op:string,m:Machine)=>runPackJob({op,root:m.root,url:s.url,headers,tmp:m.tmp,cacheFile:cacheFile(m),origins:[]});
  const push=async(m:Machine)=>{ const r=await job("push",m); assert.equal(r.ok,true,JSON.stringify(r)); return Number(r.bytesSent); };
  const pull=async(m:Machine,base:unknown=null)=>{ s.base=base; s.log.length=0; const r=await job("pull",m); assert.deepEqual([r.ok,r.digest],[true,r.expected],JSON.stringify(r)); return s.log.filter(l=>l==="GET blob").length; };
  const small=(n:number)=>assert.ok(n>0 && n<3000,String(n)), large=(n:number)=>assert.ok(n>50_000,String(n));
  await git(a.root,"init","-q","repo"); await put(ra,{"큰 파일":randomBytes(50_000),"f":"1\n"}); await commit(ra,"하나");
  large(await push(a)); assert.equal(await push(a),0);
  await put(ra,{"f":"2\n"}); small(await push(a));
  // 처음 보는 컴퓨터는 전체와 증분을 받고, 받자마자 고쳐 보내도 바뀐 것만 보낸다. 돌아온 컴퓨터는 증분만 받는다.
  const agreed=s.manifest; assert.equal(await pull(b),2);
  await put(rb,{"g":"저쪽\n"}); small(await push(b)); assert.equal(await pull(a,agreed),1); assert.deepEqual(await view(ra),await view(rb));
  // 전체가 서버에 없으면 그 위에 이어 붙인 판은 아무도 풀지 못한다.
  s.blobs.delete((s.manifest as WorkspaceManifest).repos[0].whole!.sha256); await put(rb,{"g":"저쪽 2\n"}); large(await push(b));
  assert.equal(await pull(c),1); assert.deepEqual(await view(join(c.root,"repo")),await view(rb));
  // 기억이 없거나 모양이 틀렸으면 전체를 보내고, 그 다음부터 다시 바뀐 것만 보낸다. 적힌 값은 git의 인자가 되므로 옵션 모양이면 쓰지 않는다.
  const leak=join(w.dir,"옵션이 만든 파일"), saved=JSON.parse(await read(cacheFile(b))); let n=0;
  for (const repos of [undefined,5,[null],[{path:"repo"}],[{...saved.repos[0],whole:{...saved.repos[0].whole,head:"--output="+leak}}]]) {
    await writeFile(cacheFile(b),JSON.stringify({...saved,repos})); await put(rb,{"g":"기억 "+n+++"\n"}); large(await push(b));
  }
  assert.equal(existsSync(leak),false);
  await put(rb,{"g":"끝\n"}); small(await push(b));
});

test("묶음 하나가 서버의 파일 한도를 넘으면 올리기 전에 그 저장소를 알린다",async t=>{
  const w=await world(t), s=await central(t), a=await w.machine("a"), r=await w.worktree(a,"안쪽/repo"); await put(r,{"큰 파일":randomBytes(50_000)}); await commit(r,"큰 커밋");
  const job={op:"push",root:a.root,url:s.url,headers,tmp:a.tmp}, {size}=(await w.pack(a)).manifest.repos[0].bundle!, over=await runPackJob({...job,limits:{bundleBytes:size-1}});
  assert.deepEqual([over.ok,over.code,over.path,s.log],[false,"too-large","안쪽/repo",["PUT begin"]]);
  assert.equal((await runPackJob({...job,limits:{bundleBytes:size}})).ok,true);
  // 전체를 새로 묶으면 한도를 넘지만 바뀐 것은 넘지 않으면, 절반을 넘었어도 증분으로 잇는다.
  const p=await w.pack(a,{origins:[]}), {whole}=p.manifest.repos[0]; await put(r,{"큰 파일 2":randomBytes(40_000)});
  const next=async(bundleBytes:number)=>(await w.pack(a,{origins:[],sent:p.manifest.repos,limits:{bundleBytes}})).manifest.repos[0];
  assert.notEqual((await next(100_000)).whole!.sha256,whole!.sha256);
  assert.deepEqual((await next(60_000)).whole,whole);
  await assert.rejects(next(30_000),(e:unknown)=>code("too-large")(e) && (e as WorkspacePackError).path==="안쪽/repo");
});

test("git 정보가 망가진 저장소는 빼고 보낸다. 지금 일하는 저장소면 보내지 않고 알린다",async t=>{
  const w=await world(t), s=await central(t), a=await w.machine("a"), r=await w.worktree(a); await put(a.root,{"f":"1"}); await rm((await git(r,"rev-parse","--absolute-git-dir")).trim(),{recursive:true});
  const job={op:"push",root:a.root,url:s.url,headers,tmp:a.tmp}, no=await runPackJob({...job,cwd:"repo/dir"}); assert.deepEqual([no.ok,no.code,no.path,s.manifest],[false,"broken-repo","repo",null],JSON.stringify(no));
  const sent=await runPackJob({...job,cwd:""}); assert.deepEqual([sent.ok,sent.files,sent.repos,(s.manifest as WorkspaceManifest).skipped.filter(x=>x.reason!=="local-state")],[true,1,0,[{path:"repo",reason:"other-session",unreadable:true}]],JSON.stringify(sent));
});

test("중앙 안에서는 주소 없이 함수로 바로 주고받는다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), c=await w.machine("c"), r=await w.worktree(a); await messy(r); await put(a.root,{"문서.md":"문서"});
  const blobs=new Map<string,Buffer>(), log:string[]=[]; let manifest:unknown=null, closed=0;
  const api:PackApi={
    json:async(method,at,body)=>{
      const path=at.split("?")[0]; log.push(method+" "+path);
      if (path==="/missing") return {missing:(body as {sha256:string[]}).sha256.filter(id=>!blobs.has(id))};
      if (path==="/placed" || path==="/begin") return {ok:true};
      if (method==="GET") return manifest===null ? null : {manifest,base:null};
      manifest=body; return {ok:true};
    },
    upload:async x=>{ const data=await readFile(x.file); assert.deepEqual([data.length,sha(data)],[x.size,x.sha256]); blobs.set(x.sha256,data); },
    download:async(id,file)=>{ await writeFile(file,blobs.get(id)!); },
    close:()=>{ closed++; },
  };
  const push={op:"push",root:a.root,tmp:a.tmp,api}, pull=(m:Machine)=>runPackJob({op:"pull",root:m.root,tmp:m.tmp,api,repos:{repo:m.base}});
  assert.deepEqual([(await pull(b)).code,closed],["no-manifest",1]);
  const one=await runPackJob(push), got=await pull(b);
  assert.deepEqual([one.ok,one.bytesSent,got.ok,got.digest],[true,[...blobs.values()].reduce((n,x)=>n+x.length,0),true,one.digest],JSON.stringify([one,got]));
  assert.deepEqual([log,closed],[["GET /manifest","PUT /begin","POST /missing","PUT /manifest","GET /manifest","PUT /placed"],3]);
  assert.deepEqual(await view(join(b.root,"repo")),await view(r));
  // 거절과 깨진 내용은 HTTP로 받을 때와 같은 꼴로 답한다.
  const no=await runPackJob({...push,api:{...api,json:async()=>{ throw Object.assign(Error("표가 끝났습니다"),{status:401}); }}}); assert.deepEqual([no.ok,no.code,no.status],[false,"http",401]);
  for (const id of blobs.keys()) blobs.set(id,Buffer.from("다른 내용"));
  assert.equal((await pull(c)).code,"corrupt-blob"); assert.deepEqual(await listing(c.root,{skip:/^\.lively/}),{});
  // JSON으로는 함수를 넘길 수 없다. 그때는 주소가 있어야 한다.
  assert.equal((await runPackJob({...push,api:{}})).code,"bad-request");
});

test("깨진 블롭과 이동 응답은 받지 않고, 잠깐의 실패는 다시 시도한다",async t=>{
  const w=await world(t), s=await central(t), a=await w.machine("a"), b=await w.machine("b"); await w.worktree(a); await put(a.root,{"f":"내용"}); await put(b.root,{"g":"여기 것"});
  const push={op:"push",root:a.root,url:s.url,headers,tmp:a.tmp}, pull={op:"pull",root:b.root,url:s.url,headers,tmp:b.tmp,repos:{repo:b.base}};
  let left=2;
  s.fault=(req,res)=>{ if (req.method!=="PUT" || !req.url!.includes("/blob/") || !left) return false; if (--left) res.writeHead(503).end(); else req.socket.destroy(); return true; };
  assert.equal((await runPackJob(push)).ok,true); assert.equal(left,0);
  s.fault=(req,res)=>{ res.writeHead(302,{location:s.url+"/elsewhere"}).end(); return true; };
  s.log.length=0; const moved=await runPackJob(pull); assert.deepEqual([moved.ok,moved.code,moved.status,s.log],[false,"http",302,["GET manifest"]]);
  s.fault=()=>false;
  for (const [id,data] of [...s.blobs]) s.blobs.set(id,Buffer.concat([data.subarray(0,-1),Buffer.from("!")]));
  assert.equal((await runPackJob(pull)).code,"corrupt-blob");
  assert.equal((await runPackJob({...pull,headers:{}})).status,401);
  assert.deepEqual(Object.keys(await listing(b.root,{skip:/^\.lively/})),["g"]);
  // 라이브러리를 직접 부를 때도 쓰기 전에 내용을 확인한다.
  const p=await w.pack(a); await writeFile(join(w.store,p.manifest.files[0].sha256),"내욤");
  await assert.rejects(w.apply(b,p),code("corrupt-blob"));
  assert.deepEqual(Object.keys(await listing(b.root,{skip:/^\.lively/})),["g"]);
});

test("자리를 정해 주지 않으면 그 계정의 홈을 쓰고, 등록된 저장소는 공용 클론에서 되살린다",async t=>{
  // 게이트웨이가 그 사람의 계정이나 세션 컨테이너 안에서 돌릴 때의 모양이다.
  const w=await world(t), s=await central(t), a=await w.machine("a"), b=await w.machine("b"), home=join(HOME,"집"), was=process.env.HOME; await w.worktree(a); await put(a.root,{"f":"내용"});
  // 이 파일의 시험은 한 프로세스에서 함께 돈다. 홈을 바꾸는 동안 다른 시험의 git이 이름을 잃지 않게 설정을 함께 두고, 모든 시험이 끝난 다음 지워지는 자리에 만든다.
  // 이 시험의 폴더에 두면 홈을 되돌리기 전에 먼저 지워진다(뒷정리는 등록한 차례로 돈다).
  await mkdir(home,{recursive:true}); await copyTree(join(HOME,".gitconfig"),join(home,".gitconfig")); process.env.HOME=home; t.after(()=>{ process.env.HOME=was; });
  const api={url:s.url,headers}, sent=await runPackJob({op:"push",root:a.root,...api,session:"box-1",origins:[plainOrigin(w.origin)]}); assert.equal(sent.ok,true,JSON.stringify(sent)); assert.ok(existsSync(join(home,".lively","exec","pack","box-1.json")));
  const none=await runPackJob({op:"pull",root:b.root,...api,session:"box-2",clones:{repo:{name:"app",url:join(w.dir,"없는 저장소")}}}); assert.deepEqual([none.code,none.path],["repo-access","repo"]);
  await put(home,{".lively/work-roots":"# 첫 줄은 설명이다\n"+join(home,"일")+"\n"});
  const got=await runPackJob({op:"pull",root:b.root,...api,session:"box-2",clones:{repo:{name:"app",url:w.origin}}}); assert.equal(got.ok,true,JSON.stringify(got)); assert.equal(got.digest,sent.digest); assert.ok(existsSync(join(home,"일","repos","app",".git")),"워크트리 도구와 같은 자리에 받아 둔다");
});

test("실패해도 던지지 않고, 답에 토큰과 파일 내용을 싣지 않는다",async t=>{
  const w=await world(t), s=await central(t), a=await w.machine("a"); await w.worktree(a); await put(a.root,{"f":"파일-내용"});
  const good=await runPackJob({op:"push",root:a.root,url:s.url,headers,tmp:a.tmp}), bad=await runPackJob({op:"push",root:a.root,url:"http://127.0.0.1:1/x-tok-secret-1",headers,tmp:a.tmp});
  assert.deepEqual([good.ok,bad.code],[true,"network"]); assert.doesNotMatch(JSON.stringify([good,bad]),/tok-secret|파일-내용/);
  assert.equal((await runPackJob({op:"지움",root:a.root,tmp:a.tmp})).code,"bad-request");
  assert.equal((await runPackJob({op:"digest",root:join(w.dir,"없음"),tmp:a.tmp})).ok,false);
});

});
