// #6704. 작업 폴더 담기와 되살리기. 저장소의 역사를 옮기는 것은 workspace-pack-repo.test.ts, 서버를 거치는 길은 workspace-pack-job.test.ts, 도중에 끊기는 것은 workspace-pack-cut.test.ts에 있다.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import cp from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { manifestDigest, packWorkspace, plainOrigin, type HashCache, type PackedRepo, type WorkspaceManifest } from "./workspace-pack.js";
import { runPackJob, sessionRepos } from "./workspace-pack-job.js";
import { GENERATED_BANNER, RULES_MARK } from "../v6/agents-md-rules.js";
import { type ApplyOptions, chmod, code, commit, copyTree, type Files, git, listing, lstat, type Machine, messy, mkdir, type Packed, put, read, readdir, readFile, readlink, realpath, reasons, rev, rm, SEED, sha, symlink, tapped, traces, unlink, utimes, view, world, writeFile } from "./__fixtures__/pack-world.js";

/** git이 열지 못해 두고 온 저장소. */
const shut=(p:Packed)=>p.manifest.skipped.filter(s=>s.unreadable).map(s=>s.path);

describe("작업 폴더 담기와 되살리기",{concurrency:8},()=>{

test("커밋하지 않은 변경과 올리지 않은 커밋까지 다른 컴퓨터에서 똑같이 보인다",async t=>{
  const w=await world(t,{...SEED,"both.txt":"1\n","gone.txt":"g\n","gone-staged.txt":"g\n","옛 이름.txt":"한글 이름\n".repeat(20),"run.sh":"#!/bin/sh\n",
    "to-dir":"file\n","was-dir/in.txt":"in\n","bin.dat":Buffer.from([0,255,13,10,0,1])});
  const a=await w.machine("a"), b=await w.machine("b"), r=await w.worktree(a);
  await put(r,{"local.txt":"올리지 않은 커밋\n"}); await commit(r,"하나");
  await put(r,{"local.txt":"두 번째\n"}); await commit(r,"둘");
  await put(r,{"a.txt":"스테이지함\n","both.txt":"2\n"});
  await git(r,"add","a.txt","both.txt");
  await put(r,{"both.txt":"3\n","gone.txt":null,"새 파일 이름.txt":"추적 안 함\n","깊은/폴더/파일.md":"x","empty":"","bin.dat":Buffer.from([1,0,2,0]),
    "to-dir":null,"to-dir/inside.txt":"이제 폴더\n","was-dir":null,"tool.sh":"#!/bin/sh\n"});
  await put(r,{"was-dir":"이제 파일\n"});
  await git(r,"rm","-q","gone-staged.txt"); await git(r,"mv","옛 이름.txt","새 이름.txt");
  await chmod(join(r,"run.sh"),0o755); await chmod(join(r,"tool.sh"),0o755); await symlink("a.txt",join(r,"link"));
  await put(a.root,{"문서/회의 기록.md":"기록","문서/그림.png":Buffer.from([137,80]),"script":"#!/bin/sh\n"});
  await chmod(join(a.root,"script"),0o755); await mkdir(join(a.root,"빈 폴더/안쪽"),{recursive:true});

  const p=await w.pack(a), seen=await view(r);
  await w.move(p,b);
  assert.equal((await w.pack(b)).manifest.digest,p.manifest.digest);
  assert.match(seen.status,/R {2}새 이름\.txt/);
  assert.deepEqual(await view(join(b.root,"repo")),seen);
  assert.deepEqual(await listing(b.root,{skip:/^repo$/}),await listing(a.root,{skip:/^repo$/}));
  await git(b.base,"fsck","--no-dangling");
  await git(join(b.root,"repo"),"commit","-qm","이어서");
});

test("담기는 저장소·색인·가지·파일에 아무 흔적도 남기지 않는다",async t=>{
  const w=await world(t), a=await w.machine("a"), r=await w.worktree(a);
  await put(r,{"mine.txt":"m\n"}); await commit(r,"내 커밋");
  await put(r,{"a.txt":"스테이지\n"}); await git(r,"add","a.txt"); await put(r,{"a.txt":"수정\n","new.txt":"n","b.txt":null}); await put(a.root,{"메모":"m"});
  // 색인의 시각 정보가 낡아 있어야 git이 고쳐 쓰고 싶어 한다.
  await utimes(join(r,"dir/deep/c.txt"),1000,1000);
  const status=await git(r,"--no-optional-locks","status","--porcelain"), before=await traces(a);
  const p=await w.pack(a);
  assert.ok(p.manifest.repos[0].bundle);
  assert.deepEqual(await traces(a),before);
  assert.equal(await git(r,"--no-optional-locks","status","--porcelain"),status);
  assert.deepEqual((await readdir(a.tmp)).filter(n=>!n.endsWith(".bundle")),[]);
});

test("같은 상태는 다시 담아도 같은 판이고 묶음의 바이트까지 같다",async t=>{
  const w=await world(t), a=await w.machine("a"), r=await w.worktree(a);
  await put(r,{"mine.txt":"m\n"}); await commit(r,"내 커밋"); await put(r,{"a.txt":"수정\n","new.txt":"n"});
  const one=await w.pack(a), two=await w.pack(a);
  assert.deepEqual(two.manifest,one.manifest);
  assert.equal(manifestDigest(one.manifest),one.manifest.digest);
  // 판은 내용만 센다. 묶음, 원격 주소, 제외 목록이 달라도 같다.
  assert.equal(manifestDigest({...one.manifest,skipped:[],repos:one.manifest.repos.map(x=>({...x,origin:null,needs:[],bundle:null}))}),one.manifest.digest);
  await put(r,{"new.txt":"o"});
  assert.notEqual((await w.pack(a)).manifest.digest,one.manifest.digest);
});

test("한 클론에서 뜬 워크트리가 여럿이면 원격 가지는 한 번만 읽고, 저마다 올리지 않은 커밋만 묶는다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), names=["그대로","올림","안 올림","더 올림"], seed=await rev(a.base), heads:string[]=[];
  for (const [i,n] of names.entries()) { const r=await w.worktree(a,n,"project/"+(i+1)); if (i) { await put(r,{[n]:"1\n"}); await commit(r,n); } heads.push(await rev(r)); if (i===1 || i===3) await git(r,"push","-q","origin","HEAD:refs/heads/올린-"+i); if (i===3) { await put(r,{"또":"1\n"}); await commit(r,"또"); } }
  let read=0; const p=await tapped((op,args)=>{ if (op==="spawn" && args[1].includes("for-each-ref") && String(args[2].cwd).startsWith(a.root)) read++; },()=>w.pack(a)), of=(n:string)=>{ const r=p.manifest.repos.find(x=>x.path===n)!; return [r.needs,!!r.bundle]; };
  assert.deepEqual([read,...names.map(of)],[1,[[seed],false],[[heads[1]],false],[[seed],true],[[heads[3]],true]]);
  await git(b.base,"fetch","-q","origin"); await w.move(p,b); for (const n of names) assert.deepEqual(await view(join(b.root,n)),await view(join(a.root,n)));
});

test("올린 커밋은 묶지 않고 needs로만 적는다. 바뀐 것이 없으면 묶음도 없다",async t=>{
  const w=await world(t), a=await w.machine("a"), r=await w.worktree(a), pushed=await rev(r);
  const clean=(await w.pack(a)).manifest.repos[0];
  assert.deepEqual([clean.needs,clean.bundle,clean.branch,clean.head,clean.index],[[pushed],null,"project/1",pushed,clean.work]);
  await put(r,{"more.txt":"더\n"}); await commit(r,"더");
  const ahead=(await w.pack(a)).manifest.repos[0];
  assert.deepEqual([ahead.needs,!!ahead.bundle],[[pushed],true]);
  await git(r,"push","-q","origin","HEAD");
  const done=(await w.pack(a)).manifest.repos[0];
  assert.deepEqual([done.needs,done.bundle],[[ahead.head],null]);
});

test("원격 주소는 사용자 이름과 토큰을 빼고 적고, 표기가 달라도 같은 저장소로 본다",async t=>{
  const w=await world(t), a=await w.machine("a"); await w.worktree(a);
  for (const [url,want] of [["https://me:tok@example.com/o/r.git","https://example.com/o/r.git"],["git@example.com:o/r.git","example.com:o/r.git"],["ssh://git@example.com:22/o/r","ssh://example.com:22/o/r"]]) {
    await git(a.base,"remote","set-url","origin",url);
    assert.equal((await w.pack(a)).manifest.repos[0].origin,want);
  }
  for (const url of [" git@Example.com:O/R.git ","example.com:o/r.git","example.com:/o/r","ssh://git@example.com/o/r.git/","https://me:p@ss@example.com/o/r.git//","https://example.com/o/r","HTTPS://example.com/o/R/"])
    assert.equal(plainOrigin(url),"https://example.com/o/r",url);
  for (const [url,want] of [["http://example.com/o/r.git","http://example.com/o/r"],["/srv/git/r.git","/srv/git/r"],["C:\\repos\\r","c:\\repos\\r"],["file:///srv/r.git","file:///srv/r"],["/w/r/.git","/w/r"],["",""]]) assert.equal(plainOrigin(url),want);
});

test("비밀 파일은 저장소 밖에서도 안에서도 내용이 나가지 않는다",async t=>{
  const w=await world(t,{...SEED,"certs/old.pem":"공개된 인증서\n","certs/server.key":"커밋된 키\n","conf/auth.json":"{\"v\":1}"});
  const a=await w.machine("a"), b=await w.machine("b"), r=await w.worktree(a), leak=(n:number)=>"극비-"+n;
  await put(a.root,{".env":leak(1),"sub/.env.production":leak(2),"sub/auth.json":leak(3),".ssh/id_ed25519":leak(4),"x/.aws/credentials":leak(5),"tls.P12":leak(6),"sub/.env.example":"공개 견본"});
  await put(r,{".env":leak(7),"certs/server.key":leak(8),"conf/auth.json":leak(9),".claude/settings.json":leak(10),"new.pem":leak(11),".env.sample":"공개 견본 둘"});
  await git(r,"add","new.pem","conf/auth.json");
  await put(r,{"conf/auth.json":leak(12)});
  const p=await w.pack(a), probe=join(w.dir,"probe");
  await git(w.dir,"clone","-q",w.origin,"probe");
  let all="";
  for (const [id,blob] of p.blobs) {
    if (blob.file.endsWith(".bundle")) await git(probe,"bundle","unbundle",join(w.store,id));
    else all+=await readFile(blob.file,"utf8");
  }
  all+=await git(probe,"cat-file","--batch","--batch-all-objects");
  assert.doesNotMatch(all,/극비/);
  for (const text of [/공개된 인증서/,/공개 견본/,/공개 견본 둘/]) assert.match(all,text);
  const skipped=reasons(p.manifest);
  for (const path of [".env","sub/.env.production","sub/auth.json",".ssh","x/.aws","tls.P12","repo/.env","repo/certs/server.key","repo/conf/auth.json","repo/.claude","repo/new.pem"])
    assert.ok(skipped.includes(path+" secret"),path);
  assert.ok(!skipped.some(s=>s.includes("old.pem")));
  // 받는 쪽에는 커밋돼 있던 내용이 놓이고, 다시 담아도 같은 판이다.
  await w.move(p,b);
  assert.equal(await read(b.root,"repo/certs/server.key"),"커밋된 키\n");
  assert.equal(existsSync(join(b.root,"repo/new.pem")),false);
});

// 이름만으로 가르는 판정 표. 바꿀 때는 여기부터 고친다. 이미 커밋된 파일은 역사에 들어 있으므로 이 표와 상관없이 그대로 간다.
const HIDDEN=[".env",".env.local",".ENV.Production",".env-backup",".envrc",".env.example.local","prod.env","Prod.ENV",".envs/.local/.django",
  "id_rsa","id_dsa","id_ecdsa","id_ed25519","ID_RSA","id_rsa.bak","id_rsa_work","id_ed25519_sk",
  "a.pem","a.key","a.p12","a.pfx","a.jks","a.keystore","인증서.PFX",".git-credentials",".netrc","_netrc",".npmrc",".pypirc",".pgpass",".htpasswd",".Npmrc",
  ".aws/credentials",".kube/config",".Kube/Config",".docker/config.json",".ssh/known_hosts","auth.json",
  "service-account.json","service-account-prod.json","service_account.json","serviceAccountKey.json","credentials.json","gcp-credentials-2.json","My.Credentials.JSON"];
const MOVED=[".env.example",".env.sample",".env.template",".ENV.Example","prod.env.example",".envrc.example","credentials.json.example",".npmrc.example","id_rsa.example",
  "id_rsa.pub","id_ed25519.pub","id_rsa-cert.pub","my_id_rsa.txt","env","env.ts","environment.ts","app.env.ts","dotenv","a.pem.txt","a.keys","monkey","keystore","npmrc",
  ".kube/deploy.yaml","kube/config","config","config.json","credentials.ts","credentials","account.json","service.json","service-account.md"];
test("비밀 파일 판정 표대로 가른다",async t=>{
  // 대소문자만 다른 이름이 한 폴더에서 겹치지 않게 하나씩 다른 폴더에 둔다.
  const w=await world(t,{...SEED,"커밋됨/prod.env":"이미 커밋된 값\n"}), a=await w.machine("a"), b=await w.machine("b"), r=await w.worktree(a);
  const table=Object.fromEntries([...HIDDEN,...MOVED].map((n,i)=>["표/"+i+"/"+n,"x"])), at=(n:string)=>"표/"+[...HIDDEN,...MOVED].indexOf(n)+"/"+n;
  await put(a.root,table); await put(r,table);
  const p=await w.pack(a); await w.move(p,b);
  const secret=reasons(p.manifest).filter(s=>s.endsWith(" secret")).map(s=>s.slice(0,-7));
  for (const dir of ["","repo/"]) {
    const there=Object.keys(await listing(join(b.root,dir,"표"))).filter(n=>!n.endsWith("/")).map(n=>"표/"+n);
    assert.deepEqual(there.sort(),MOVED.map(at).sort(),dir);
    for (const n of HIDDEN) assert.ok(secret.some(s=>(dir+at(n)+"/").startsWith(s+"/")),dir+n);
  }
  assert.equal(await read(b.root,"repo/커밋됨/prod.env"),"이미 커밋된 값\n");
  // 키노트 문서는 .key로 끝나지만 열쇠가 아니다.
  await put(a.root,{"발표.key":"PK"+"x".repeat(70_000)}); const k=await w.pack(a); assert.ok(k.manifest.files.some(f=>f.path==="발표.key"));
});

test("링크·특수 파일·다시 만들 수 있는 폴더·로컬 상태는 이유를 적고 뺀다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b");
  await put(w.dir,{"outside/secret.txt":"바깥 파일"});
  await put(a.root,{"keep.txt":"k",".lively/project.json":"{}","app/node_modules/x/i.js":"1","py/.venv/x":"1","py/__pycache__/a.pyc":"1","py/a.py":"a",".DS_Store":"파인더"});
  await symlink(join(w.dir,"outside"),join(a.root,"밖으로")); await symlink(join(w.dir,"outside/secret.txt"),join(a.root,"한 파일"));
  await new Promise(done=>cp.execFile("mkfifo",[join(a.root,"pipe")],done));
  const p=await w.pack(a);
  assert.deepEqual(p.manifest.files.map(f=>f.path),["keep.txt","py/a.py"]);
  // 옮길 것이 하나도 없는 폴더(app)는 판에 넣지 않는다.
  assert.deepEqual(p.manifest.dirs,["py"]);
  assert.deepEqual(reasons(p.manifest),[".DS_Store local-state",".lively local-state","app/node_modules rebuildable","pipe special","py/.venv rebuildable","py/__pycache__ rebuildable","밖으로 link","한 파일 link"]);
  await w.move(p,b);
  assert.deepEqual(Object.keys(await listing(b.root)),["keep.txt","py/","py/a.py"]);
});

test("병합·리베이스·체리픽·되돌리기·이분 탐색 중이면 담지 않는다",async t=>{
  const w=await world(t), a=await w.machine("a"), r=await w.worktree(a);
  await git(r,"checkout","-q","-b","other"); await put(r,{"a.txt":"저쪽\n"}); await commit(r,"저쪽");
  await git(r,"checkout","-q","project/1"); await put(r,{"a.txt":"이쪽\n"}); await commit(r,"이쪽"); await put(r,{"a.txt":"이쪽 더\n"}); await commit(r,"이쪽 더");
  const busy=async(start:string[],end:string[])=>{
    await git(r,...start).catch(()=>"");
    await assert.rejects(w.pack(a),code("git-operation"),start.join(" "));
    await git(r,...end);
  };
  await busy(["merge","other"],["merge","--abort"]);
  await busy(["rebase","other"],["rebase","--abort"]);
  await busy(["cherry-pick","other"],["cherry-pick","--abort"]);
  await busy(["revert","--no-edit","HEAD~1"],["revert","--abort"]);
  await busy(["bisect","start"],["bisect","reset"]);
  await w.pack(a);
  // 진행 표시는 없는데 합치지 못한 항목만 색인에 남은 상태.
  await git(r,"merge","other").catch(()=>""); await rm(join(await rev(r,"--absolute-git-dir"),"MERGE_HEAD"));
  await assert.rejects(w.pack(a),code("git-operation"));
});

test("윈도우나 맥에서 만들 수 없거나 한 파일로 합쳐지는 이름은 거절한다",async t=>{
  const w=await world(t), a=await w.machine("a"), plain=await w.machine("plain"), r=await w.worktree(a);
  const bad=["a\\b.txt","줄\n바꿈","con","NUL.txt","com1.txt","끝점.","끝 공백 ","dir./x"];
  for (const [m,dir,names] of [[plain,plain.root,bad],[a,r,["NUL.txt","dir./x"]]] as const) for (const name of names) {
    await put(dir,{[name]:"x"});
    await assert.rejects(w.pack(m),code("unsafe-path"),name);
    await rm(join(dir,name.split("/")[0]),{recursive:true,force:true});
  }
  // 이 디스크가 대소문자를 가리지 않아도 겹치는 이름을 만들 수 있게 색인에 직접 넣는다.
  const id=await rev(r,"HEAD:a.txt"), exact=["-c","core.precomposeunicode=false","update-index"];
  await put(r,{"한글":"x"});
  for (const name of ["A.TXT","DIR/new.txt","한글".normalize("NFD")]) {
    await git(r,...exact,"--add","--cacheinfo","100644,"+id+","+name);
    await assert.rejects(w.pack(a),code("unsafe-path"),name);
    await git(r,...exact,"--force-remove",name);
  }
  // 이미 커밋된 이름은 이쪽이 정할 수 없다. 그것 때문에 저장소 전체를 못 담으면 안 된다.
  await git(r,...exact,"--add","--cacheinfo","100644,"+id+",aux.c"); await git(r,"commit","-qm","윈도우에서 못 쓰는 이름");
  await put(r,{"aux.c":"고침\n"});
  assert.notEqual((await w.pack(a)).manifest.repos[0].work,await rev(r,"HEAD^{tree}"));
});

test("읽는 사이 바뀐 파일은 판으로 인정하지 않는다",async t=>{
  const w=await world(t), a=await w.machine("a"), r=await w.worktree(a), file=join(a.root,"일지.txt");
  await put(a.root,{"일지.txt":"가나다라"}); await put(r,{"new.txt":"1234"});
  await w.pack(a);
  // 크기와 수정 시각까지 되돌려도 알아본다.
  let forged=0;
  await assert.rejects(tapped(async(op,[path],handle)=>{
    if (op!=="open:after" || path!==file) return;
    const real=handle.read.bind(handle);
    handle.read=async(...args:any[])=>{
      const got=await real(...args), st=await lstat(file);
      await writeFile(file,"마바사아"); await utimes(file,st.atime,st.mtime); forged++;
      return got;
    };
  },()=>w.pack(a)),code("changed-while-reading"));
  assert.equal(forged,1);
  // 담는 사이 파일, 색인, 커밋 가운데 하나만 바뀌어도 서로 다른 시점이 섞인다.
  const next=(await git(r,"commit-tree","-m","그 사이","-p","HEAD","HEAD^{tree}")).trim();
  for (const [why,change] of [["파일",()=>writeFileSync(join(r,"new.txt"),"5678")],["색인",()=>cp.execFileSync("git",["update-index","--assume-unchanged","b.txt"],{cwd:r})],["커밋",()=>cp.execFileSync("git",["update-ref","HEAD",next],{cwd:r})]] as const) {
    let done=0;
    await assert.rejects(tapped((op,args)=>{ if (op==="spawn" && !done && args[1].includes("--add") && args[2].cwd===r) { done++; change(); } },()=>w.pack(a)),code("changed-while-reading"),why);
    assert.equal(done,1);
  }
});

test("스테이지한 직후 같은 크기로 다시 고친 파일도 놓치지 않는다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), r=await w.worktree(a);
  // git은 크기와 초 단위 시각이 같으면 색인의 시각과 견줘 의심한다. 세 동작을 한 초 안에 넣고, 초가 지난 뒤에 담는다.
  await sleep(1010-Date.now()%1000);
  await put(r,{"a.txt":"1\n"}); await git(r,"add","a.txt"); await put(r,{"a.txt":"2\n"});
  await sleep(1010);
  const p=await w.pack(a);
  await w.move(p,b);
  assert.deepEqual([await read(b.root,"repo/a.txt"),await git(join(b.root,"repo"),"show",":a.txt")],["2\n","1\n"]);
});

// 색인에 적힌 파일 번호를 바꾼다. 다른 컨테이너에서 연 저장소가 이렇게 보인다. 시각은 지금 파일의 것으로 맞춘다. 그러면 내용만 다른 파일은 읽어 보지 않고는 알 수 없다.
async function renumber(r:string,only=(_:string)=>true,drift=(_:string)=>0):Promise<void> {
  const file=join((await git(r,"rev-parse","--absolute-git-dir")).trim(),"index"), old=await lstat(file), b=await readFile(file), v4=b.readUInt32BE(4)===4;
  for (let n=b.readUInt32BE(8),at=12,name="";n>0;n--) {
    let p=at+62, strip=0; if (v4) for (let c=b[p++]!;;c=b[p++]!) { strip=(strip<<7)+(c&127); if (!(c&128)) break; strip++; }
    const end=b.indexOf(0,p); name=(v4 ? name.slice(0,name.length-strip) : "")+b.toString("utf8",p,end);
    const s=await lstat(join(r,name),{bigint:true}); for (const [o,ns] of [[at,s.ctimeNs],[at+8,s.mtimeNs]] as const) { b.writeUInt32BE(Number(ns/1_000_000_000n),o); b.writeUInt32BE(Number(ns%1_000_000_000n)+(o===at ? 0 : drift(name)),o+4); } if (only(name)) b.writeUInt32BE((b.readUInt32BE(at+20)^0x5a5a5a)>>>0,at+20);
    at=v4 ? end+1 : at+((end-at+8)&~7);
  }
  createHash("sha1").update(b.subarray(0,-20)).digest().copy(b,b.length-20); await writeFile(file,b); await utimes(file,old.atime,old.mtime);
}

test("파일 번호가 모두 달라진 색인에서는 바뀌지 않은 파일을 다시 읽지 않고, 바뀐 것은 그대로 찾는다",{skip:process.platform==="win32"},async t=>{
  const w=await world(t,{...SEED,"same.txt":"1\n","racy.txt":"1\n","near.txt":"1\n","긴 폴더 이름/안쪽/파일.txt":"x\n","run.sh":"#!/bin/sh\n"}), base=await w.machine("base");
  for (const version of ["2","4"]) {
    const a=await w.machine("a"+version), b=await w.machine("b"+version), r=await w.worktree(a), all=(await git(r,"ls-files","-z")).split("\0").filter(Boolean);
    await git(r,"update-index","--index-version",version); for (const f of all) await utimes(join(r,f),1000,1000);
    await git(r,"update-index","-q","--refresh"); await put(r,{"b.txt":"B\n","racy.txt":"2\n","near.txt":"2\n"}); for (const f of ["b.txt","near.txt"]) await utimes(join(r,f),1000,1000); await chmod(join(r,"run.sh"),0o755); await sleep(1010);
    // 시각이 조금 어긋난 것은 같은 파일이고, 같은 초라도 크게 어긋난 것은 다른 파일이다.
    await renumber(r,undefined,n=>n==="b.txt" ? 30e6 : n==="near.txt" ? 400e6 : 0); const index=await readFile(join((await git(r,"rev-parse","--absolute-git-dir")).trim(),"index")); assert.equal(index.readUInt32BE(4),Number(version));
    // 색인을 쓴 뒤에 고친 것, 크기와 시각까지 같게 바꿔 넣은 것, 지운 것과 새 것
    await put(r,{"a.txt":"고침\n","same.txt":"2\n","dir/deep/c.txt":null,"새 파일":"n"}); await utimes(join(r,"same.txt"),1000,1000);
    const p=await w.pack(a); assert.deepEqual(await readFile(join((await git(r,"rev-parse","--absolute-git-dir")).trim(),"index")),index); await w.apply(b,p); const at=join(b.root,"repo");
    assert.deepEqual([await read(at,"a.txt"),await read(at,"same.txt"),await read(at,"racy.txt"),await read(at,"near.txt"),await read(at,"새 파일"),existsSync(join(at,"dir/deep/c.txt")),((await lstat(join(at,"run.sh"))).mode&0o100)!==0],["고침\n","2\n","2\n","2\n","n",false,true],version);
    assert.equal(await read(at,"b.txt"),"b\n",version+": 바뀌지 않은 것으로 적힌 파일을 다시 읽었다");
    // 되살린 쪽의 색인에는 표시가 남지 않는다. 남으면 그 뒤의 수정이 git에 보이지 않는다.
    assert.equal((await git(at,"ls-files","-v")).split("\n").filter(l=>/^[a-z]/.test(l)).length,0); await put(at,{"b.txt":"이어서\n"}); assert.match(await git(at,"status","--porcelain"),/ M b\.txt/);
  }
  // 번호가 맞는 파일이 함께 있으면 보통의 컴퓨터다. 번호 하나가 다른 것은 파일을 바꿔 넣었다는 증거다.
  const r=await w.worktree(base); for (const f of ["a.txt","b.txt"]) await utimes(join(r,f),1000,1000); await git(r,"update-index","-q","--refresh"); await put(r,{"b.txt":"B\n"}); await utimes(join(r,"b.txt"),1000,1000); await sleep(1010); await renumber(r,n=>n==="b.txt");
  const p=await w.pack(base), to=await w.machine("to"); await w.apply(to,p); assert.equal(await read(to.root,"repo/b.txt"),"B\n");
});

test("번호가 달라진 색인에 번호가 맞는 파일이 섞여 있어도, 스테이지한 초에 다시 고친 것을 놓치지 않는다",{skip:process.platform==="win32"},async t=>{
  // 고르게 뽑아 보는 열여섯에 들지 않는 자리의 파일이다. 이 컨테이너에서 스테이지해 번호가 맞고, 같은 초에 같은 크기로 다시 고쳤다. git은 색인을 쓴 시각으로 의심한다.
  const names=Array.from({length:40},(_,i)=>"f"+String(i).padStart(2,"0")), w=await world(t,Object.fromEntries(names.map(n=>[n,"1\n"]))), a=await w.machine("a"), b=await w.machine("b"), r=await w.worktree(a);
  for (const n of names) await utimes(join(r,n),1000,1000); await git(r,"update-index","-q","--refresh"); await sleep(1010-Date.now()%1000);
  await put(r,{"f01":"2\n"}); await git(r,"add","f01"); await put(r,{"f01":"3\n"}); await sleep(1010); await renumber(r,n=>n!=="f01");
  await w.move(await w.pack(a),b); assert.deepEqual([await read(b.root,"repo/f01"),await git(join(b.root,"repo"),"show",":f01")],["3\n","2\n"]);
});

test("개수와 크기 한도를 지킨다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), c=await w.machine("c"), r=await w.worktree(a);
  await put(a.root,{"1":"12345","2":"12345","큰 파일":"1234567890"}); await put(r,{"n1":"12345","n2":"1234567890","a.txt":"1234567890"});
  const big=(m:WorkspaceManifest)=>m.skipped.filter(s=>s.reason==="too-large").map(s=>s.path), limits={fileBytes:9};
  assert.deepEqual(big((await w.pack(a,{limits:{fileBytes:10,totalBytes:Infinity}})).manifest),[]);
  const p=await w.pack(a,{limits});
  assert.deepEqual([p.manifest.files.map(f=>f.path),big(p.manifest)],[["1","2"],["repo/a.txt","repo/n2","큰 파일"]]);
  // 받는 폴더에 다른 파일이 많고 커도 되살리기를 막지 않는다. 파일 하나의 한도만 같으면 된다.
  await w.move(p,b,null,{limits:{...limits,files:1,totalBytes:1}});
  assert.equal(await read(b.root,"repo/a.txt"),"a\n");
  await w.pack(a,{limits:{files:6}});
  await assert.rejects(w.pack(a,{limits:{files:5}}),code("too-many-files"));
  await put(c.root,{"1":"12345","2":"12345"});
  await w.pack(c,{limits:{totalBytes:10}});
  await assert.rejects(w.pack(c,{limits:{totalBytes:9}}),code("too-large"));
});

test("이어받을 때 저장소도 양쪽에서 바뀌었으면 여기 것을 두고, 커밋과 고친 것이 모두 든 사본을 따로 둔다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), ra=await w.worktree(a); await put(ra,{"local.txt":"첫 커밋\n"}); await commit(ra,"하나");
  const p1=await w.pack(a); await w.move(p1,b); const rb=join(b.root,"repo"), rx=await w.worktree(a,"없앨 것","project/2"), p1b=await w.pack(a); await w.move(p1b,b,p1);
  await put(ra,{"local.txt":"저쪽 커밋\n"}); await commit(ra,"둘"); await put(ra,{"a.txt":"저쪽에서 고치는 중\n","새것":"저쪽"}); await git(a.base,"worktree","remove","--force",rx);
  await put(rb,{"b.txt":"여기 커밋\n"}); await commit(rb,"여기서 둘"); await put(rb,{"b.txt":"여기서 고치는 중\n"}); await put(b.root,{"없앨 것/여기만":"x"});
  const p2=await w.pack(a), mine=await view(rb), before=await listing(b.root); assert.deepEqual((await w.apply(b,p2,p1b)).conflicts,["repo","없앨 것"]); assert.deepEqual(await listing(b.root),before,"사람이 고른 이동은 아무것도 바꾸지 않고 묻는다");
  const aside="이어받은 파일 2026-12-22 18.30", r=await w.apply(b,p2,p1b,{aside}); assert.deepEqual([r.conflicts,r.aside,r.kept,r.placed],[[],["repo/"],["없앨 것"],true]);
  // 커밋과 고친 것이 모두 있고, 가지 이름만 새것이다. 여기 저장소에 붙은 작업 폴더라 그 가지를 바로 병합할 수 있다.
  const twin=join(b.root,aside,"repo"), branch=r.branches!.repo!; assert.match(branch,/^project\/1-[0-9a-f]{6}$/); assert.deepEqual(await view(rb),mine); assert.deepEqual(await view(twin),{...await view(ra),branch:branch+"\n"}); assert.equal(await read(b.root,"없앨 것/여기만"),"x");
  // 안내한 대로 지우려 하면, 옮기지 않은 수정이 남아 있을 때 git이 지우지 않는다.
  await assert.rejects(git(rb,"worktree","remove",twin)); assert.ok(existsSync(join(twin,"새것")));
  assert.equal(await realpath((await git(twin,"rev-parse","--path-format=absolute","--git-common-dir")).trim()),await realpath(join(b.base,".git"))); assert.equal((await git(rb,"merge-base",branch,"HEAD")).trim(),(await git(ra,"rev-parse","HEAD~1")).trim());
  const look=()=>listing(b.root,{stamps:true,skip:/^\.lively/}), once=await look(), again=await w.apply(b,p2,p1b,{aside}); assert.deepEqual([again.aside,again.written,again.placed],[["repo/"],0,true]); assert.deepEqual(await look(),once);
});

test("한꺼번에 이어받는 세션들이 같은 것을 저마다 따로 두지 않는다. 앞서 둔 것이 앞선 내용이면 거기에 이어서 놓는다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), ra=await w.worktree(a); await put(a.root,{"글":"1"}); const p1=await w.pack(a); await w.move(p1,b); const rb=join(b.root,"repo");
  await put(ra,{"a.txt":"저쪽 하나\n"}); await commit(ra,"저쪽 하나"); await put(a.root,{"글":"저쪽 하나"}); const pA=await w.pack(a); await put(ra,{"a.txt":"저쪽 둘\n"}); await commit(ra,"저쪽 둘"); await put(ra,{"b.txt":"고치는 중\n"}); await put(a.root,{"글":"저쪽 둘"}); const pB=await w.pack(a);
  await put(rb,{"c2.txt":"여기\n"}); await commit(rb,"여기"); await put(b.root,{"글":"여기"}); const mine=await view(rb);
  const spots=(p:Packed,at:string)=>[{path:"repo",at:at+"/repo",repo:true,base:p.manifest.repos[0]!},{path:"글",at:at+"/글",repo:false,base:p.manifest.files[0]!}];
  const one=await w.apply(b,pA,p1,{aside:"따로 하나"}); assert.deepEqual([one.aside,one.at],[["repo/","글"],undefined]); const kept=await view(join(b.root,"따로 하나/repo"));
  const two=await w.apply(b,pB,p1,{aside:"따로 둘",spots:spots(pA,"따로 하나")}); assert.deepEqual([two.conflicts,two.aside,two.at,two.placed],[[],["repo/","글"],{"repo/":"따로 하나/repo","글":"따로 하나/글"},true]);
  assert.deepEqual([existsSync(join(b.root,"따로 둘")),await read(b.root,"따로 하나/글"),await read(b.root,"글")],[false,"저쪽 둘","여기"]); assert.deepEqual(await view(join(b.root,"따로 하나/repo")),{...await view(ra),branch:kept.branch}); assert.deepEqual(await view(rb),mine);
  // 사람이 따로 둔 폴더에서 다른 가지로 바꿔 쓰고 있으면 그 가지를 옮기지 않고 새로 둔다.
  const spare=join(b.root,"따로 하나/repo"), was=(await git(spare,"rev-parse","HEAD")).trim(); await git(spare,"checkout","-q","-b","사람의-가지"); const moved=await w.apply(b,pB,p1,{aside:"따로 가지",spots:spots(pB,"따로 하나")});
  assert.deepEqual([moved.at,(await git(spare,"rev-parse","사람의-가지")).trim(),existsSync(join(b.root,"따로 가지/repo"))],[{"글":"따로 하나/글"},was,true]); await git(spare,"checkout","-q",kept.branch.trim()); await git(rb,"worktree","remove","--force",join(b.root,"따로 가지/repo")); await put(b.root,{"따로 가지":null});
  // 같은 판이 또 오면 쓸 것이 없고, 저쪽에서 그 자리를 지웠다고 해도 남는다. 사람이 따로 둔 것을 고쳤으면 덮지 않고 새로 둔다.
  const base={...pB,manifest:{...pB.manifest,files:[...p1.manifest.files,{...pB.manifest.files[0]!,path:"따로 하나/글"}],repos:[...p1.manifest.repos,{...pB.manifest.repos[0]!,path:"따로 하나/repo",branch:kept.branch.trim()}]}};
  const same=await w.apply(b,pB,base,{aside:"따로 셋",spots:spots(pB,"따로 하나")}); assert.deepEqual([same.written,same.removed,same.placed,await read(b.root,"따로 하나/글"),existsSync(join(b.root,"따로 하나/repo/a.txt"))],[0,0,true,"저쪽 둘",true]);
  await put(b.root,{"따로 하나/글":"사람이 합치는 중","따로 하나/repo/a.txt":"사람이 합치는 중\n"}); const three=await w.apply(b,pB,p1,{aside:"따로 넷",spots:spots(pA,"따로 하나")});
  assert.deepEqual([three.at,three.placed,await read(b.root,"따로 하나/글"),await read(b.root,"따로 넷/글"),await read(b.root,"따로 하나/repo/a.txt"),await read(b.root,"따로 넷/repo/a.txt")],[undefined,true,"사람이 합치는 중","저쪽 둘","사람이 합치는 중\n","저쪽 둘\n"]);
});

test("이어받을 때 저장소 안의 무시하던 파일이 겹쳐도 저장소를 따로 둔다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), ra=await w.worktree(a), p1=await w.pack(a); await w.move(p1,b);
  await put(ra,{"z.log":"저쪽은 담았다"}); await git(ra,"add","-f","z.log"); await commit(ra,"무시하던 것을 담음"); await put(b.root,{"repo/z.log":"여기 기록"});
  const p2=await w.pack(a), r=await w.apply(b,p2,p1,{aside:"따로"}); assert.deepEqual([r.conflicts,r.aside,r.placed],[[],["repo/"],true]);
  assert.deepEqual([await read(b.root,"repo/z.log"),await read(b.root,"따로/repo/z.log")],["여기 기록","저쪽은 담았다"]);
});

test("너무 커졌거나 링크로 바뀌어 보내지 않은 것을 저쪽에서 지우지 않는다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), limits={fileBytes:9};
  await put(a.root,{"기록":"12345","자료/하나":"1","자료/둘":"2","지울 것":"x"}); const p1=await w.pack(a,{limits}); await w.move(p1,b,null,{limits});
  await put(a.root,{"기록":"1234567890","지울 것":null,"자료/하나":null,"자료/둘":null}); await rm(join(a.root,"자료"),{recursive:true,force:true}); await symlink(w.dir,join(a.root,"자료"));
  const p2=await w.pack(a,{limits}); assert.deepEqual(reasons(p2.manifest),["기록 too-large","자료 link"]);
  const r=await w.apply(b,p2,p1,{limits}); assert.deepEqual([r.placed,r.conflicts,r.kept],[true,[],["기록","자료/둘","자료/하나"]]);
  assert.deepEqual([await read(b.root,"기록"),await read(b.root,"자료/하나"),existsSync(join(b.root,"지울 것"))],["12345","1",false]);
});

test("하위 모듈·안에 든 다른 저장소·LFS·git에 숨긴 수정은 이유를 적고 내용은 뺀다",async t=>{
  const pointer=(s:string)=>"version https://git-lfs.github.com/spec/v1\noid sha256:"+sha(s)+"\nsize "+Buffer.byteLength(s)+"\n";
  const w=await world(t,{...SEED,".gitattributes":"*.psd filter=lfs\n*.enc filter=vault\n","same.psd":pointer("그림"),"changed.psd":pointer("그림"),"plan.enc":"암호문\n","hide.txt":"h\n","skip.txt":"s\n"});
  await w.push({"x":"1"}); await git(join(w.dir,"seed"),"submodule","add","-q",w.origin,"모듈"); await w.push({});
  const a=await w.machine("a"), b=await w.machine("b"); await git(a.base,"fetch","-q"); await git(b.base,"fetch","-q");
  const r=await w.worktree(a);
  await git(r,"submodule","update","-q","--init");
  await put(r,{"모듈/a.txt":"모듈 안의 수정","same.psd":"그림","changed.psd":"새 그림","new.psd":"새 그림","plan.enc":"풀린 내용\n","hide.txt":"숨김\n","skip.txt":"숨김\n","node_modules/x":"1","z.log":"l"});
  await git(r,"update-index","--assume-unchanged","hide.txt"); await git(r,"update-index","--skip-worktree","skip.txt");
  await git(r,"init","-q","안에 든 저장소"); await put(r,{"안에 든 저장소/f":"x"});
  await git(a.base,"config","filter.vault.clean","cat");
  const p=await w.pack(a);
  assert.deepEqual(reasons(p.manifest),["repo/changed.psd lfs","repo/hide.txt local-state","repo/new.psd lfs","repo/node_modules ignored-dir","repo/plan.enc secret",
    "repo/skip.txt local-state","repo/z.log ignored-dir","repo/모듈 submodule","repo/안에 든 저장소 submodule"]);
  assert.equal(p.manifest.repos[0].work,p.manifest.repos[0].index);
  await w.move(p,b);
  assert.equal(await read(b.root,"repo/plan.enc"),"암호문\n");
  // 무시 항목은 50개까지만 적는다.
  await put(r,Object.fromEntries(Array.from({length:60},(_,i)=>["l"+i+".log","l"])));
  assert.equal((await w.pack(a)).manifest.skipped.filter(s=>s.reason==="ignored-dir").length,50);
});

test("저장소에 적힌 명령은 담을 때도 되살릴 때도 실행하지 않는다",async t=>{
  const w=await world(t,{...SEED,".gitattributes":"*.txt filter=evil diff=evil\n"});
  const a=await w.machine("a"), b=await w.machine("b"), r=await w.worktree(a), mark=join(w.dir,"실행됨"), touch="touch '"+mark+"'";
  const bait=async(m:Machine)=>{
    const hooks=join(m.dir,"hooks");
    for (const [k,v] of [["filter.evil.clean",touch+"; cat"],["filter.evil.smudge",touch+"; cat"],["filter.evil.process",touch],["filter.evil.required","true"],["diff.evil.textconv",touch+"; cat"],["core.fsmonitor",touch+"; false"],
      ["core.hooksPath",hooks],["core.alternateRefsCommand",touch+"; :"],["core.pager",touch+"; cat"],["hook.evil.command",touch],["hook.evil.event","reference-transaction"]]) await git(m.base,"config",k,v);
    await mkdir(hooks);
    for (const h of ["post-checkout","reference-transaction","post-index-change","pre-auto-gc"]) { await writeFile(join(hooks,h),"#!/bin/sh\n"+touch+"\n"); await chmod(join(hooks,h),0o755); }
    // alternateRefsCommand는 다른 저장소의 객체를 빌려 쓸 때만 돈다.
    await put(m.base,{".git/objects/info/alternates":join(w.origin,"objects")+"\n"});
  };
  await put(r,{"new.txt":"n\n","c.md":"c"}); await git(r,"add","c.md"); await git(r,"commit","-qm","내 커밋"); await put(r,{"c.md":"d"});
  await bait(a); await bait(b);
  const p=await w.pack(a);
  assert.equal(existsSync(mark),false,"담기");
  await w.move(p,b);
  assert.equal(existsSync(mark),false,"새로 만들기");
  await put(r,{"c.md":"e","a.md":"새 파일"});
  await w.move(await w.pack(a),b,p);
  assert.equal(existsSync(mark),false,"그 자리에서 바꾸기");
  await git(join(b.root,"repo"),"status").catch(()=>"");
  assert.equal(existsSync(mark),true,"미끼는 진짜여야 한다");
});

test("다른 저장소를 가리키게 고친 .git은 따라가지 않는다",async t=>{
  const w=await world(t), a=await w.machine("a"), r=await w.worktree(a), second=await w.worktree(a,"repo2","project/2"), other=join(w.dir,"남의 저장소"), dot=join(r,".git"), real=await read(dot);
  await git(w.dir,"init","-q",other); await put(other,{"private.txt":"남의 비밀"}); await commit(other,"비공개");
  await w.pack(a);
  await put(a.root,{"가짜/HEAD":"ref: refs/heads/main\n","가짜/commondir":join(other,".git")+"\n","가짜/gitdir":dot+"\n"});
  const forge:Record<string,()=>Promise<unknown>>={
    "남의 .git 폴더":()=>writeFile(dot,"gitdir: "+join(other,".git")+"\n"),
    "링크":()=>symlink(join(other,".git"),dot),
    "commondir":()=>put(dot,{"HEAD":"ref: refs/heads/main\n","commondir":join(other,".git")+"\n","refs/x":"","objects/x":""}),
    "꾸민 관리 폴더":()=>writeFile(dot,"gitdir: "+join(a.root,"가짜")+"\n"),
    // 두 워크트리의 등록이 섞인 사고 상태.
    "섞인 등록":async()=>writeFile(dot,await read(second,".git")),
  };
  for (const [why,change] of Object.entries(forge)) {
    await rm(dot,{recursive:true}); await change();
    assert.match(await rev(r),/^[0-9a-f]{40}$/,why+": git은 따라간다");
    const {manifest,blobs}=await w.pack(a);
    assert.deepEqual([manifest.repos.map(x=>x.path),manifest.skipped],[["repo2"],[{path:"repo",reason:"other-session",unreadable:true}]],why);
    assert.equal([...blobs.values()].some(b=>b.file.startsWith(other)) || manifest.files.some(f=>f.path.startsWith("repo/")),false,why);
  }
  await rm(dot,{recursive:true}); await writeFile(dot,real);
  assert.deepEqual((await w.pack(a)).manifest.repos.map(x=>x.path),["repo","repo2"]);
});

test("git이 열 수 없는 저장소는 그것만 두고 나머지를 옮긴다. 받는 쪽에 있는 것은 없앤 것으로 보지 않는다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), dead=await w.worktree(a,"묶음/dead","project/2"), mine=await w.worktree(a), there=join(b.root,"묶음/dead");
  await put(dead,{"작업":"올린 적 없음"}); await commit(dead,"둘"); const p1=await w.pack(a); await w.move(p1,b);
  // 다른 컨테이너의 `git worktree prune`이 등록을 지웠고, 폴더째 복사해 남의 등록을 가리키는 워크트리도 있다.
  await rm(await rev(dead,"--absolute-git-dir"),{recursive:true}); await assert.rejects(rev(dead)); await copyTree(mine,join(a.root,"copy"),{recursive:true});
  await put(mine,{"a.txt":"고침\n"}); await put(dead,{"작업":"고치던 것"}); await put(a.root,{"글":"새 글"});
  const p2=await w.pack(a); assert.deepEqual([p2.manifest.repos.map(r=>r.path),shut(p2),p2.manifest.dirs],[["repo"],["copy","묶음/dead"],[]]);
  const before=await listing(there,{stamps:true}), done=await w.apply(b,p2,p1);
  assert.deepEqual([done.conflicts,done.kept,done.placed,await read(b.root,"repo/a.txt"),await read(b.root,"글"),existsSync(join(b.root,"copy"))],[[],[],true,"고침\n","새 글",false]); assert.deepEqual(await listing(there,{stamps:true}),before);
  // 세션이 일하던 저장소면 두고 가지 않는다. 받는 쪽에서 빈 폴더에 앉게 된다.
  for (const cwd of ["묶음/dead","묶음/dead/안/쪽"]) await assert.rejects(w.pack(a,{cwd}),(e:unknown)=>{ assert.equal((e as {path?:string}).path,"묶음/dead"); return code("unreadable-repo")(e); }); for (const cwd of ["","repo","묶음","묶음/dead2"]) assert.equal(shut(await w.pack(a,{cwd})).length,2,cwd);
  // 거꾸로, 받는 쪽의 것이 열리지 않으면 덮지 않는다. 물어볼 사람이 없으면 저쪽 것을 따로 둔다.
  const back=await w.pack(b), folder=await listing(dead,{stamps:true}); assert.deepEqual(back.manifest.repos.map(r=>r.path),["repo","묶음/dead"]);
  assert.deepEqual((await w.apply(a,back,p1)).conflicts,["묶음/dead"]);
  const r=await w.apply(a,back,p1,{aside:"따로"}); assert.deepEqual([r.conflicts,r.aside,r.placed,await read(a.root,"따로/묶음/dead/작업")],[[],["묶음/dead/"],true,"올린 적 없음"]); assert.deepEqual(await listing(dead,{stamps:true}),folder);
});

test("커밋이 없어진 저장소도 그것만 두고 온다. 다음에는 될 수 있는 실패면 저장소를 뺀 판을 남기지 않는다",async t=>{
  const w=await world(t), a=await w.machine("a"), r=await w.worktree(a,"broken","project/2"); await w.worktree(a);
  await put(r,{"x":"1"}); await commit(r,"하나"); const head=await rev(r), object=join(a.base,".git/objects",head.slice(0,2),head.slice(2)), kept=await readFile(object); await rm(object,{force:true}); assert.deepEqual(shut(await w.pack(a)),["broken"]);
  await git(r,"symbolic-ref","HEAD","refs/heads/없음"); assert.deepEqual(shut(await w.pack(a)),[],"아직 커밋이 없는 가지는 열 수 있다"); await writeFile(join(await git(r,"rev-parse","--absolute-git-dir").then(x=>x.trim()),"HEAD"),head+"\n"); assert.deepEqual(shut(await w.pack(a)),["broken"],"가지 없이 커밋을 가리켜도 같다"); await writeFile(object,kept);
  // HEAD가 깨졌거나 읽을 권한이 없는 것도 그것만 두고 온다.
  const link=(await rev(r,"--absolute-git-dir")); await writeFile(join(link,"HEAD"),""); assert.deepEqual(shut(await w.pack(a)),["broken"]); await writeFile(join(link,"HEAD"),head+"\n");
  if (process.platform!=="win32" && process.getuid!()!==0) { await chmod(link,0); assert.deepEqual(shut(await w.pack(a)),["broken"]); await chmod(link,0o755); } assert.deepEqual(shut(await w.pack(a)),[]);
  // git이 모르는 형식이면 뼈대가 있어도 열 수 없다.
  const config=join(a.base,".git/config"), plain=await readFile(config,"utf8"); await writeFile(config,plain.replace(/repositoryformatversion = \d/,"repositoryformatversion = 9")); assert.deepEqual(shut(await w.pack(a)),["broken","repo"]); await writeFile(config,plain);
  // git이 같은 번호로 끝났지만 다시 물으면 답한다.
  let failed=0; const once=(e:Record<string,string>)=>(op:string,args:any[])=>{ if (op==="spawn" && !failed && String(args[2].cwd)===r && args[1].includes("--show-object-format")) { failed++; Object.assign(args[2].env,e); } };
  await assert.rejects(tapped(once({GIT_DIR:join(w.dir,"없는 곳")}),()=>w.pack(a)),code("git-failed")); assert.equal(failed,1); assert.deepEqual(shut(await w.pack(a)),[]);
  await assert.rejects(tapped((op,args)=>{ if (op==="spawn" && String(args[2].cwd)===r) throw Error("띄우지 못함"); },()=>w.pack(a)),/띄우지 못함/);
});

test("캐시가 있으면 바뀐 파일만 다시 읽는다",async t=>{
  const w=await world(t), a=await w.machine("a"), cache:HashCache=new Map(), file=join(a.root,"d1/f1");
  await put(a.root,Object.fromEntries(Array.from({length:40},(_,i)=>["d"+i%4+"/f"+i,"내용"+i]))); await utimes(file,1000,1000);
  let opened:string[]=[];
  const count=()=>{ opened=[]; return tapped((op,[path])=>{ if (op==="open" && String(path).startsWith(a.root)) opened.push(path); },()=>packWorkspace(a.root,{tmp:a.tmp,cache})); };
  const one=await count();
  assert.equal(opened.length,40);
  const two=await count();
  assert.deepEqual([opened,two.manifest],[[],one.manifest]);
  // 크기와 수정 시각이 같아도 다시 쓴 파일은 다시 읽는다.
  await writeFile(file,"내용9"); await utimes(file,1000,1000); await unlink(join(a.root,"d2/f2"));
  const three=await count();
  assert.deepEqual(opened,[file]);
  assert.equal(three.manifest.files.find(f=>f.path==="d1/f1")?.sha256,sha("내용9"));
  assert.equal(cache.size,39);
});

test("다른 세션이 주인인 저장소는 빼고 이유를 적는다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), gitDir=join(w.dir,"admin"), owner=join(gitDir,"lively-owner.json");
  for (const [text,cwd,want] of [["{\"session\":\"s-1\"}","",true],["{\"session\":\"s-2\"}","",false],["{\"session\":\"s-0\"}","",true],["{\"session\":\"s-2\"}","repo",true],["{\"session\":\"s-2\"}","repo/dir/deep",true],["{\"session\":\"s-2\"}","repo-2",false],
    [null,"",true],["{\"session\":null,\"project_id\":1}","",true],["{ 쓰다 만","",true],["null","",true]] as const) {
    await put(gitDir,{"lively-owner.json":text});
    // s-0은 이 대화가 다시 열리기 전의 번호다.
    assert.equal(await sessionRepos(["s-1","s-0"],cwd)({path:"repo",gitDir}),want,existsSync(owner)+" "+text+" "+cwd);
  }
  await w.worktree(a,"mine","b/mine");
  // 남의 저장소는 열어 보지도 않는다. 병합 중이어도 이쪽 담기를 막지 않는다.
  await put(await rev(await w.worktree(a,"group/theirs","b/theirs"),"--absolute-git-dir"),{"lively-owner.json":"{\"session\":\"s-2\"}","MERGE_HEAD":"x"});
  const p=await w.pack(a,{include:sessionRepos(["s-1"],"")});
  assert.deepEqual([p.manifest.repos.map(r=>r.path),reasons(p.manifest),p.manifest.dirs],[["mine"],["group/theirs other-session"],[]]);
  // 받는 쪽에 있는 남의 저장소는 건드리지도, 판에 넣지도 않는다.
  const theirs=await w.worktree(b,"theirs","b/x"); await put(theirs,{"작업":"남의 것"});
  const before=await listing(theirs,{stamps:true});
  await w.move(p,b);
  assert.deepEqual(await listing(theirs,{stamps:true}),before);
});

test("충돌이 하나라도 있으면 아무것도 쓰지 않는다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), r=await w.worktree(a), rb=join(b.root,"repo");
  await put(a.root,{"같음":"1","바뀜":"1","지움":"1","지움2":"1"}); await put(r,{"n.txt":"1"});
  const base=await w.pack(a); await w.move(base,b);
  await put(a.root,{"바뀜":"2","지움":null,"지움2":null,"새 파일":"n","새 폴더/파일":"n"}); await put(r,{"n.txt":"2","m.txt":"m"}); await commit(r,"내 커밋");
  const next=await w.pack(a);
  const refuse=async(want:string[])=>{
    const before=await traces(b), got=await w.apply(b,next,base);
    assert.deepEqual([got.conflicts,got.written,got.removed],[want,0,0]);
    assert.deepEqual(await traces(b),before);
  };
  const edit=async(files:Files,want:string[],undo:Files)=>{ await put(b.root,files); await refuse(want); await put(b.root,undo); };
  await edit({"바뀜":"여기서 고침","지움":"여기서 고침","새 파일":"다른 내용"},["바뀜","새 파일","지움"],{"바뀜":"1","지움":"1","새 파일":null});
  await edit({"새 폴더":"파일이다","repo/n.txt":"여기서 고침"},["repo","새 폴더"],{"새 폴더":null,"repo/n.txt":"1"});
  await edit({"새 파일/안에":"폴더다","repo/b.txt":null},["repo","새 파일"],{"새 파일":null,"repo/b.txt":"b\n"});
  await edit({"repo/내 파일":"여기서 만듦"},["repo"],{"repo/내 파일":null});
  await git(rb,"add","n.txt"); await refuse(["repo"]); await git(rb,"reset","-q");
  // 이름만 같은 링크를 따라가 바깥에 쓰지 않는다.
  await mkdir(join(w.dir,"바깥")); await symlink(join(w.dir,"바깥"),join(b.root,"새 폴더"));
  await git(rb,"commit","-q","--allow-empty","-m","여기서 커밋"); await refuse(["repo","새 폴더"]); await git(rb,"reset","-q","--soft","HEAD~1"); await rm(join(b.root,"새 폴더"));
  await w.move(next,b,base);
  // base를 모르면 다른 내용은 전부 충돌이고, 같은 내용은 그대로 둔다.
  assert.deepEqual((await w.apply(b,base,null)).conflicts,["repo","바뀜"]);
});

test("저쪽이 손대지 않은 것은 여기서 고친 채로 두고, 나머지가 모두 놓였는지 말한다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), r=await w.worktree(a), rb=join(b.root,"repo"), other=await w.worktree(a,"다른","project/2");
  await put(a.root,{"그대로":"1","바뀜":"1","지움":"1"}); await put(r,{"n.txt":"1"}); await put(other,{"o":"1"});
  const base=await w.pack(a); await w.move(base,b);
  await put(a.root,{"바뀜":"2","지움":null}); await put(r,{"n.txt":"2"});
  const next=await w.pack(a);
  await put(b.root,{"그대로":"여기서 고침","여기만":"x","다른/o":"여기서 고침"}); await commit(join(b.root,"다른"),"여기서 커밋");
  const done=await w.apply(b,next,base);
  assert.deepEqual([done.conflicts,done.kept,done.placed,done.digest===next.manifest.digest],[[],["그대로","다른"],true,false]);
  assert.deepEqual(await Promise.all([read(b.root,"그대로"),read(b.root,"바뀜"),read(b.root,"여기만"),read(b.root,"다른/o"),read(rb,"n.txt")]),["여기서 고침","2","x","여기서 고침","2"]);
  assert.equal(existsSync(join(b.root,"지움")),false);
  // 여기서 지운 파일은 저쪽이 손대지 않았으면 되살리지 않는다. 폴더를 통째로 비웠으면 지운 것으로 보지 않고 다시 놓는다.
  await put(a.root,{"둘":"2","셋":"3"}); const more=await w.pack(a); await w.apply(b,more,next); await put(b.root,{"둘":null});
  const again=await w.apply(b,more,more); assert.deepEqual([again.kept.includes("둘"),again.placed,existsSync(join(b.root,"둘"))],[true,true,false]);
  const many=Object.fromEntries(Array.from({length:21},(_,i)=>["여럿/"+i,String(i)])); await put(a.root,many); const full=await w.pack(a); await w.apply(b,full,more);
  await put(b.root,{...Object.fromEntries(Object.keys(many).map(k=>[k,null])),"그대로":null,"바뀜":null,"셋":null}); assert.equal((await w.apply(b,full,full)).placed,true); assert.deepEqual([await read(b.root,"둘"),await read(b.root,"셋"),await read(b.root,"여럿/3")],["2","3","3"]);
  await put(a.root,Object.fromEntries(Object.keys(many).map(k=>[k,null]))); await w.apply(b,await w.pack(a),full);
  await put(b.root,{"그대로":"여기서 고침"});
  // 받은 뒤 저쪽이 고치면 그때는 양쪽이 고친 것이다.
  await put(a.root,{"그대로":"저쪽도 고침"});
  assert.deepEqual((await w.apply(b,await w.pack(a),next)).conflicts,["그대로"]);
});

test("겹친 파일을 따로 둘 폴더를 주면 여기 것을 지키고 새 판은 거기에 둔다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), r=await w.worktree(a);
  await put(a.root,{"둘 다":"1","지움":"1","안 겹침":"1"}); await put(r,{"n.txt":"1"});
  const base=await w.pack(a); await w.move(base,b);
  await put(a.root,{"둘 다":"저쪽","지움":null,"안 겹침":"2","폴더/안":"저쪽","빈 폴더/x":"1"}); await put(a.root,{"빈 폴더/x":null});
  const next=await w.pack(a), here={"둘 다":"여기","지움":"여기서 고침","폴더":"파일이다","빈 폴더":"이것도 파일"};
  await put(b.root,here);
  assert.deepEqual((await w.apply(b,next,base)).conflicts,["둘 다","빈 폴더","지움","폴더"].sort());
  const done=await w.apply(b,next,base,{aside:"겹친 파일"});
  assert.deepEqual([done.conflicts,done.aside,done.kept,done.placed],[[],["둘 다","폴더/안"],["빈 폴더","지움","폴더"],true],JSON.stringify(done));
  for (const [f,text] of Object.entries(here)) assert.equal(await read(b.root,f),text,f);
  assert.deepEqual([await read(b.root,"겹친 파일/둘 다"),await read(b.root,"겹친 파일/폴더/안"),await read(b.root,"안 겹침")],["저쪽","저쪽","2"]);
  // 저장소가 겹쳐도 같은 폴더에 따로 둔다.
  await put(r,{"n.txt":"저쪽"}); await put(join(b.root,"repo"),{"n.txt":"여기"}); await put(a.root,{"안 겹침":"3"});
  const last=await w.apply(b,await w.pack(a),next,{aside:"겹친 파일"});
  assert.deepEqual([last.conflicts,last.aside.includes("repo/"),last.placed,await read(b.root,"안 겹침"),await read(b.root,"repo/n.txt"),await read(b.root,"겹친 파일/repo/n.txt")],[[],true,true,"3","여기","저쪽"]);
});

test("라이블리가 만든 AGENTS.md는 컴퓨터마다 글이 달라도, 사람이 적은 규칙이 같으면 겹친 것으로 보지 않는다",async t=>{
  const w=await world(t), made=(digest:string,rules="- 먼저 묻는다")=>`# 시험   (프로젝트 #1)\n\n${GENERATED_BANNER}\n${digest}\n${RULES_MARK}\n## 규칙\n${rules}\n`;
  let n=0;
  const tried=async(theirs:string,mine:string,path:string,o:ApplyOptions={})=>{
    const a=await w.machine("a"+ ++n), b=await w.machine("b"+n); await put(a.root,{[path]:theirs,"함께":"1"}); await put(b.root,{[path]:mine});
    const r=await w.apply(b,await w.pack(a),null,o); return [r.conflicts,r.kept,r.aside,r.placed,await read(b.root,path)===mine];
  };
  assert.deepEqual(await tried(made("태스크 3개"),made("태스크 2개"),"AGENTS.md"),[[],["AGENTS.md"],[],true,true]);
  // 규칙이 다르거나, 사람이 쓴 문서이거나, 아래 폴더의 것이면 겹친 것이다.
  const cases:[string,string,string][]=[[made("태스크","- 저쪽 규칙"),made("태스크"),"AGENTS.md"],["사람이 쓴 글",made("태스크"),"AGENTS.md"],[made("태스크"),"사람이 쓴 글","AGENTS.md"],[made("하나"),made("둘"),"아래/AGENTS.md"]];
  for (const [theirs,mine,path] of cases) {
    assert.deepEqual(await tried(theirs,mine,path),[[path],[],[],false,true],theirs);
    assert.deepEqual(await tried(theirs,mine,path,{aside:"따로"}),[[],[],[path],true,true],theirs);
  }
});

test("합의한 판과 같은 파일만 바꾸고 지운다. 여기에만 있는 파일은 둔다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b");
  await put(a.root,{"keep":"1","edit":"1","drop":"1","old/x/y":"1","Readme.md":"r","file":"1","folder/in":"1","개인/메모":"1"}); await chmod(join(a.root,"edit"),0o755);
  const base=await w.pack(a); await w.move(base,b);
  await chmod(join(b.root,"개인/메모"),0o600);
  await put(a.root,{"edit":"2","drop":null,"old":null,"Readme.md":null,"file":null,"folder":null,"개인/메모":"2"});
  await put(a.root,{"README.md":"r","file/in":"2","folder":"2"}); await chmod(join(a.root,"edit"),0o644);
  const next=await w.pack(a), kept=await lstat(join(b.root,"keep"),{bigint:true});
  await put(b.root,{"여기만":"x","old/.DS_Store":"파인더"});
  const done=await w.apply(b,next,base);
  assert.deepEqual(done.conflicts,[]);
  assert.deepEqual(await listing(b.root,{skip:/^(?:여기만|\.lively)$/}),await listing(a.root));
  assert.equal(await read(b.root,"여기만"),"x");
  assert.equal((await lstat(join(b.root,"keep"),{bigint:true})).ctimeNs,kept.ctimeNs);
  // 나만 읽게 해 둔 파일을 되살리면서 남에게 열지 않는다.
  assert.equal((await lstat(join(b.root,"개인/메모"))).mode&0o777,0o600);
  assert.notEqual(done.digest,next.manifest.digest);
  await put(b.root,{"여기만":null});
  assert.equal((await w.pack(b)).manifest.digest,next.manifest.digest);
});

test("합의한 뒤 손대지 않은 워크트리는 수정이 남아 있어도 저쪽 커밋을 받는다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), ra=await w.worktree(a), rb=join(b.root,"repo");
  await messy(ra);
  const p1=await w.pack(a); await w.move(p1,b);
  assert.deepEqual(await view(rb),await view(ra));
  await put(rb,{"node.txt":"x\n"}); await commit(rb,"저쪽에서 모두 커밋");
  await w.move(await w.pack(b),a,p1);
  assert.deepEqual([await rev(ra),await git(ra,"status","--porcelain"),await read(ra,"local.cfg")],[await rev(rb),"","무시하는 설정"]);
});

test("턴을 주고받으며 두 컴퓨터를 오가도 판이 같다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), ra=await w.worktree(a), rb=join(b.root,"repo");
  await put(ra,{"a.txt":"1\n","new.txt":"1\n"}); await put(a.root,{"메모":"1"});
  const p1=await w.pack(a); await w.move(p1,b);
  await commit(rb,"b의 커밋"); await put(rb,{"dir/deep/c.txt":null,"dir/other.txt":"o"}); await put(b.root,{"메모":"2"});
  const p2=await w.pack(b); await w.move(p2,a,p1);
  assert.deepEqual(await view(ra),await view(rb));
  // 커밋을 고쳐 쓰거나 가지를 바꿔도 따라간다. 옛 가지는 남는다.
  await git(ra,"commit","-qa","--amend","-m","고쳐 쓴 커밋"); await git(ra,"checkout","-q","-b","project/1-b"); await put(ra,{"b.txt":"3\n"});
  const p3=await w.pack(a); await w.move(p3,b,p2);
  assert.deepEqual(await view(rb),await view(ra));
  assert.equal(await rev(rb,"project/1"),p2.manifest.repos[0].head);
  // 바뀌지 않은 파일은 다시 쓰지 않는다.
  await put(ra,{"new.txt":"4\n"});
  const p4=await w.pack(a), stamp=async()=>(await lstat(join(rb,"a.txt"),{bigint:true})).ctimeNs, before=await stamp();
  assert.deepEqual([(await w.move(p4,b,p3)).written,await stamp()],[1,before]);
});

test("무시 파일과 비밀 파일은 그대로 두고, 덮어야 하면 충돌로 알린다",async t=>{
  const w=await world(t,{...SEED,"conf/auth.json":"{}"}), a=await w.machine("a"), b=await w.machine("b"), ra=await w.worktree(a), rb=join(b.root,"repo");
  await put(ra,{"new.txt":"1"});
  const p1=await w.pack(a); await w.move(p1,b);
  const local={"node_modules/x/i.js":"여기 것",".env":"여기 비밀","z.log":"로그","local.cfg":"여기 설정","conf/auth.json":"여기 비밀"};
  await put(rb,local); await put(b.root,{".env":"여기 비밀","node_modules/y":"여기 것"});
  await put(ra,{"new.txt":"2","dir/x":"x"}); await commit(ra,"c");
  const p2=await w.pack(a); await w.move(p2,b,p1);
  for (const [path,text] of Object.entries(local)) assert.equal(await read(rb,path),text,path);
  assert.deepEqual([await read(b.root,".env"),await read(b.root,"node_modules/y")],["여기 비밀","여기 것"]);
  // 저쪽이 같은 자리를 커밋하면 여기 파일을 덮어야 한다.
  await put(ra,{"local.cfg":"저쪽 설정","conf/auth.json":"{\"v\":2}","node_modules":"파일이 됨"}); await git(ra,"add","-A","-f"); await git(ra,"commit","-qm","d");
  const p3=await w.pack(a), before=await traces(b);
  assert.deepEqual((await w.apply(b,p3,p2)).conflicts,["repo/conf/auth.json","repo/local.cfg","repo/node_modules"]);
  assert.deepEqual(await traces(b),before);
  // 내용이 이미 같으면 막을 이유가 없다.
  await put(rb,{"local.cfg":"저쪽 설정","conf/auth.json":"{\"v\":2}","node_modules":null});
  await w.move(p3,b,p2);
});

test("되살리다 끊긴 뒤 더 새 판이 와도 이어서 맞춘다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), ra=await w.worktree(a);
  await put(a.root,{"f1":"1","f2":"1"}); await put(ra,{"a.txt":"1\n","n":"1"});
  const p1=await w.pack(a); await w.move(p1,b);
  await put(a.root,{"f1":"2","f2":"2","f3":"2"}); await put(ra,{"a.txt":"2\n","b.txt":"2\n","n":"2","dir/m":"2"});
  const p2=await w.pack(a);
  await put(a.root,{"f1":"3","f3":null}); await put(ra,{"a.txt":"3\n","dir/m":null}); await commit(ra,"c");
  const p3=await w.pack(a);
  // 저장소 파일을 다 옮기고 색인을 바꾸기 직전, 그리고 평면 파일을 하나 놓은 뒤에 끊는다.
  const cut=(where:(to:string)=>boolean,at:number)=>{ let n=0; return tapped((op,args)=>{ if (op==="rename" && where(String(args[1])) && ++n===at) throw Error("끊김"); },()=>w.apply(b,p2,p1)); };
  await assert.rejects(cut(to=>to.startsWith(b.base) && to.endsWith("index"),1),/끊김/);
  assert.equal(await read(b.root,"repo/a.txt"),"2\n");
  await assert.rejects(cut(to=>to.startsWith(join(b.root,"f")),2),/끊김/);
  await put(b.root,{"f1":"사람이 고침"});
  assert.deepEqual((await w.apply(b,p3,p1)).conflicts,["f1"]);
  await put(b.root,{"f1":"2"});
  await w.move(p3,b,p1);
  assert.equal(existsSync(join(b.root,".lively")),false);
});

test("여기에만 있는 파일 때문에 판이 달라도 지난번에 받은 파일을 이쪽 수정으로 보지 않는다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), c=await w.machine("c"), ra=await w.worktree(a);
  await put(a.root,{"f":"1","g":"1","h":"1"}); await put(ra,{"n":"1"});
  const p1=await w.pack(a);
  // c에는 같은 내용이 이미 있어 쓸 것이 없다.
  await w.move(p1,c); await put(b.root,{"여기만":"b"}); await put(c.root,{"여기만":"c"});
  await put(a.root,{"f":"2","g":null}); await put(ra,{"n":"2","m":"2"}); await commit(ra,"c");
  const p2=await w.pack(a);
  for (const m of [b,c]) {
    const first=await w.apply(m,p1);
    assert.deepEqual([first.conflicts,first.digest===p1.manifest.digest],[[],false]);
    // 판이 달라 부른 쪽은 합의를 적지 못했다. 그래서 base가 여전히 없다.
    await put(m.root,{"h":"사람이 고침"});
    assert.deepEqual((await w.apply(m,p2)).conflicts,["h"]);
    await put(m.root,{"h":"1"});
    assert.deepEqual((await w.apply(m,p2)).conflicts,[]);
    assert.deepEqual([await read(m.root,"f"),existsSync(join(m.root,"g")),await rev(join(m.root,"repo")),existsSync(join(m.root,"여기만"))],["2",false,await rev(ra),true]);
    // 사람이 앞 판의 내용으로 되돌린 것은 그 사람이 고친 것이다. 놓기 전에 있던 내용이라고 덮지 않는다.
    await put(m.root,{"f":"1"}); assert.deepEqual((await w.apply(m,p2)).conflicts,["f"]); await put(m.root,{"f":"2"});
    // 같은 판을 거듭 받아도 기록이 불어나지 않는다.
    const size=async()=>(await read(m.root,".lively/workspace-pack.json")).length, again=async()=>{ await w.apply(m,p2); return size(); }; assert.equal(await again(),await again());
    await put(m.root,{"여기만":null});
    await w.move(p2,m);
    assert.equal(existsSync(join(m.root,".lively")),false);
  }
});

test("옆 세션의 더 옛 판이 늦게 와도, 방금 놓은 더 새 파일을 옛것으로 보고 덮거나 지우지 않는다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), ra=await w.worktree(a);
  await put(a.root,{"글":"1"}); await w.move(await w.pack(a),b); await put(b.root,{"여기만":"b"});
  // 한 컴퓨터에서 두 세션이 차례로 확정했다. 그 사이 글이 바뀌고 파일이 생겼다. 끊긴 뒤 나중 판이 먼저 놓였다.
  const older=await w.pack(a); await put(a.root,{"글":"2","새것":"x"}); await put(ra,{"b.txt":"2\n"}); const newer=await w.pack(a);
  assert.equal((await w.apply(b,newer,older)).placed,true); const r=await w.apply(b,older,older); assert.deepEqual([r.conflicts,r.placed],[[],true]);
  assert.deepEqual([await read(b.root,"글"),await read(b.root,"새것"),await read(b.root,"repo/b.txt")],["2","x","2\n"]);
});

test("낡은 끊김 기록을 근거로 사람이 고친 파일을 덮지 않는다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b");
  await put(a.root,{"f1":"1","f2":"1"}); const p1=await w.pack(a); await w.move(p1,b);
  await put(a.root,{"f1":"2","f2":"2"}); const p2=await w.pack(a);
  await assert.rejects(tapped((op,args)=>{ if (op==="rename" && String(args[1]).startsWith(join(b.root,"f"))) throw Error("끊김"); },()=>w.apply(b,p2,p1)),/끊김/);
  assert.ok(existsSync(join(b.root,".lively")));
  // 그 뒤 이 컴퓨터에서 계속 일해 새 합의가 생겼다. 사람이 우연히 옛 판과 같은 내용으로 고쳤어도 새 합의와는 다르다.
  await put(b.root,{"f3":"b"}); const mine=await w.pack(b); await w.apply(a,mine,p1);
  await put(b.root,{"f2":"2"}); await put(a.root,{"f1":"1","f2":"3","f3":"b"});
  assert.deepEqual((await w.apply(b,await w.pack(a),mine)).conflicts,["f2"]);
});

test("다른 작업 폴더가 쓰는 가지나 잃을 커밋이 있는 가지는 옮기지 않는다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), ra=await w.worktree(a), held=join(w.dir,"다른 자리");
  await put(ra,{"x":"1"}); await commit(ra,"c");
  const p=await w.pack(a);
  await git(b.base,"worktree","add","-q","-b","project/1",held,"origin/main");
  const refuse=async()=>{ const before=await traces(b); assert.deepEqual((await w.apply(b,p)).conflicts,["repo"]); assert.deepEqual(await traces(b),before); };
  await refuse();
  // 폴더만 지워진 등록은 쓰는 사람이 없다. 뒤처진 가지는 앞으로 옮긴다.
  await rm(held,{recursive:true});
  await w.move(p,b);
  assert.equal(await rev(b.base,"project/1"),p.manifest.repos[0].head);
  await git(b.base,"worktree","remove","--force",join(b.root,"repo"));
  const lone=(await git(b.base,"commit-tree","-m","아직 올리지 않은 일","-p","project/1","project/1^{tree}")).trim(); await git(b.base,"update-ref","refs/heads/project/1",lone);
  await refuse();
  // 다른 가지에서 닿는 커밋이면 잃지 않는다.
  await git(b.base,"update-ref","refs/remotes/origin/saved",lone);
  await w.move(p,b);
});

test("줄바꿈 자동 변환 설정이 서로 달라도 같은 판이다",async t=>{
  const w=await world(t,{...SEED,"crlf.txt":"1\r\n2\r\n","unix.txt":"1\n2\n","keep.txt":"1\n"}), win=await w.machine("win","autocrlf = true\n"), mac=await w.machine("mac"), rw=await w.worktree(win), rx=join(mac.root,"repo");
  assert.equal(await read(rw,"a.txt"),"a\r\n");
  await put(rw,{"b.txt":"b\r\nb2\r\n","new.txt":"n\r\n"});
  const p1=await w.pack(win); await w.move(p1,mac);
  assert.deepEqual([await read(rx,"a.txt"),await read(rx,"b.txt"),await read(rx,"new.txt"),await read(rx,"crlf.txt")],["a\n","b\nb2\n","n\n","1\r\n2\r\n"]);
  assert.equal(await git(rx,"status","--porcelain")," M b.txt\n?? new.txt\n");
  // 변환하는 쪽에서는 CRLF로 만든 파일이 LF로 읽힌다. 그래도 되살린 판을 잃지 않는다.
  await put(rx,{"unix.txt":"1\r\n2\r\n","표.csv":"가,나\r\n","keep.txt":"1\n2\n"});
  const p2=await w.pack(mac); await w.move(p2,win,p1);
  assert.equal(await read(rw,"표.csv"),"가,나\r\n");
  assert.equal((await w.pack(win)).manifest.digest,p2.manifest.digest);
  assert.equal((await w.move(p2,win,p1)).written,0);
  await put(rw,{"keep.txt":"3\r\n"});
  await w.move(await w.pack(win),mac,p2);
  assert.deepEqual([await read(rx,"표.csv"),await read(rx,"unix.txt"),await read(rx,"keep.txt")],["가,나\r\n","1\r\n2\r\n","3\n"]);
});

test("실행 표시와 링크를 표현하지 못하는 컴퓨터를 거쳐도 잃지 않는다",async t=>{
  const w=await world(t), a=await w.machine("a"), win=await w.machine("win","filemode = false\nsymlinks = false\n"), c=await w.machine("c"), ra=await w.worktree(a);
  await put(ra,{"tool.sh":"#!/bin/sh\n"}); await chmod(join(ra,"tool.sh"),0o755); await symlink("a.txt",join(ra,"link")); await put(a.root,{"run":"#!/bin/sh\n","plain":"p"}); await chmod(join(a.root,"run"),0o755);
  const p=await w.pack(a);
  // 윈도우처럼 chmod가 아무 일도 하지 않는다.
  await tapped((op,[path])=>op==="chmod" && String(path).startsWith(win.root) ? "skip" : undefined,()=>w.move(p,win));
  assert.deepEqual([(await lstat(join(win.root,"run"))).mode&0o111,(await lstat(join(win.root,"repo/link"))).isFile()],[0,true]);
  await put(win.root,{"plain":"고침","run":"#!/bin/sh\necho 1\n","repo/b.txt":"고침\n"});
  const q=await w.pack(win);
  assert.deepEqual(q.manifest.files.map(f=>[f.path,f.exec]),[["plain",false],["run",true]]);
  await w.move(q,c);
  assert.ok((await lstat(join(c.root,"repo/tool.sh"))).mode&0o100); assert.ok((await lstat(join(c.root,"run"))).mode&0o100);
  assert.equal(await readlink(join(c.root,"repo/link")),"a.txt");
});

test("저쪽에서 없앤 워크트리는 여기에만 있는 파일이 없을 때만 걷는다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), ra=await w.worktree(a), rb=join(b.root,"repo"); await w.worktree(a,"other","project/2");
  await put(ra,{"x":"1"}); await commit(ra,"c");
  const p=await w.pack(a); await w.move(p,b);
  await git(a.base,"worktree","remove","--force",ra);
  const q=await w.pack(a);
  await put(rb,{"local.cfg":"여기 설정"});
  assert.deepEqual((await w.apply(b,q,p)).conflicts,["repo"]);
  assert.equal(await read(rb,"local.cfg"),"여기 설정");
  await put(rb,{"local.cfg":null,"node_modules/x":"1"});
  await w.move(q,b,p);
  assert.equal(existsSync(rb),false);
  assert.doesNotMatch(await git(b.base,"worktree","list"),/root\/repo/);
  assert.equal(await rev(b.base,"project/1"),p.manifest.repos.find(r=>r.path==="repo")!.head);
  // 다른 세션 몫이라 뺀 것은 없앤 것이 아니다.
  const m={...q.manifest,repos:[],skipped:[{path:"other",reason:"other-session" as const}]};
  assert.deepEqual((await w.apply(b,{...q,manifest:{...m,digest:manifestDigest(m)}},q)).conflicts,[]);
  assert.ok(existsSync(join(b.root,"other/a.txt")));
});

test("목록이 깨졌거나 폴더 밖을 가리키면 받지 않는다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"); await w.worktree(a); await put(a.root,{"f":"1"});
  const p=await w.pack(a), file=p.manifest.files[0], repo=p.manifest.repos[0];
  const refuse=(want:string,change:Partial<WorkspaceManifest>)=>{ const m={...p.manifest,...change}; return assert.rejects(w.apply(b,{...p,manifest:{...m,digest:manifestDigest(m)}}),code(want),JSON.stringify(change)); };
  for (const path of ["../f","/f","a/../../f","x/.git/hooks/post-checkout","x/.GIT/config",".lively/workspace-pack.json","a//b","a\\..\\b",""]) {
    await refuse("unsafe-path",{files:[{...file,path}]});
    await refuse("unsafe-path",{files:[],repos:[{...repo,path}]});
    await refuse("unsafe-path",{dirs:[path]});
  }
  await refuse("unsafe-path",{files:[{...file,path:"repo/x"}]});
  await refuse("unsafe-path",{files:[file,file]});
  for (const branch of ["../../HEAD","a..b","a.lock","a.lock/b","a b","-x","a/.b","a//b","a/","/a","a.","@{x","a~1","a:b","a\\b",""]) await refuse("unsafe-path",{repos:[{...repo,branch}]});
  const clone={refs:[],head:null,upstream:null}, whole={sha256:file.sha256,size:1,head:repo.head,commits:1}, bundle={sha256:file.sha256,size:1};
  for (const name of ["heads/main","remotes/origin/../../heads/main","remotes/up/x","remotes/origin/a\nb","tags/","tags/a.lock","HEAD"]) await refuse("corrupt-blob",{repos:[{...repo,clone:{...clone,refs:[[name,repo.head]]}}]});
  for (const bad of [{...clone,refs:[["tags/a","--all"]]},{...clone,head:"../x"},{...clone,upstream:"a b"},{refs:null}]) await refuse("corrupt-blob",{repos:[{...repo,clone:bad as PackedRepo["clone"]}]});
  for (const bad of [{...whole,sha256:"../x"},{...whole,size:-1},{...whole,head:"--all"},{...whole,commits:0.5}]) await refuse("corrupt-blob",{repos:[{...repo,bundle,whole:bad}]});
  await refuse("corrupt-blob",{repos:[{...repo,bundle:null,whole}]});
  await refuse("corrupt-blob",{repos:[{...repo,head:"--all"}]});
  await refuse("corrupt-blob",{files:[{...file,sha256:"../../etc/passwd"}]});
  await assert.rejects(w.apply(b,{...p,manifest:{...p.manifest,files:[]}}),code("corrupt-blob"));
  for (const broken of [null,{},{...p.manifest,skipped:[null]},{...p.manifest,files:[null]},{...p.manifest,repos:[{...repo,needs:null}]}]) await assert.rejects(w.apply(b,{...p,manifest:broken as WorkspaceManifest}),code("corrupt-blob"));
  assert.deepEqual(await listing(b.root),{});
});

test("처음 쓰는 자리이거나 이쪽 기록이 없고 깨져 있어도 된다",async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), c=await w.machine("c"), d=await w.machine("d"), r=join(a.root,"repo");
  // 빈 작업 폴더를 아직 없는 폴더로.
  const none=await w.pack(a), away={...b,root:join(b.dir,"아직/없음")};
  await w.move(none,away);
  assert.deepEqual([none.manifest.files,none.manifest.dirs,none.manifest.repos,await listing(away.root)],[[],[],[],{}]);
  // 색인이 아직 없는 워크트리.
  await git(a.base,"worktree","add","-q","--no-checkout","-b","project/1",r); await put(a.root,{"f":"1"}); await put(c.root,{"f":"1"});
  const p=await w.pack(a); await w.move(p,b);
  assert.deepEqual(await view(join(b.root,"repo")),await view(r));
  const file=".lively/workspace-pack.json", cacheFile=join(a.dir,"hash.json");
  for (const [text,from,to] of [["{ 깨짐",c,d],["null",c,d],["[]",c,d],["5",c,d],["{\"exec\":5,\"repos\":\"x\",\"pending\":7}",c,d],["{\"exec\":[null,1,[2]]}",c,d],
    ["{\"pending\":{\"to\":\"x\",\"mark\":{\"id\":\"1\"},\"files\":[null,[1]],\"dirs\":[null],\"repos\":[null,{},{\"path\":\"repo\"}]}}",c,d],["{\"repos\":[null,{\"path\":\"repo\"},{\"path\":\"repo\",\"raw\":[null,[1]],\"modes\":[3]}]}",a,b]] as const) {
    await put(from.root,{[file]:text}); await put(to.root,{[file]:text}); await writeFile(cacheFile,text);
    const q=await w.pack(from), got=await runPackJob({op:"digest",root:from.root,tmp:from.tmp,cacheFile});
    assert.deepEqual([got.ok,got.digest],[true,q.manifest.digest],text);
    if (from===a) assert.equal(q.manifest.digest,p.manifest.digest);
    await w.move(q,to);
  }
});

});
