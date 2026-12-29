// #6895. 세션 컨테이너가 새로 떠서 파일 번호(inode)만 달라진 저장소를 git이 하나씩 다시 읽지 않도록, 색인 사본의 번호를 맞추는 일.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { renumber } from "./workspace-pack.js";
import { chmod, commit, git, lstat, put, read, readFile, rename, symlink, utimes, view, world, writeFile } from "./__fixtures__/pack-world.js";

// 이름의 길이마다 항목의 길이가 다르다(8의 배수로 맞춘다).
const NAMES=[...Array.from({length:18},(_,i)=>"f".repeat(i+1)),"dir/a","dir/b","dir/깊은 폴더/한글.txt","dir/깊은 폴더/한글.txt2","run.sh","link"];
const low=(n:bigint)=>Number(BigInt.asUintN(32,n)), skip=process.platform==="win32"; // 윈도우의 git은 번호를 다르게 적는다
type Format="sha1"|"sha256";
/** 색인 끝의 지문을 다시 적는다. 앞의 전부를 잰 값이다. */
function reseal(b:Buffer,format:Format):Buffer {
  const end=b.length-(format==="sha1" ? 20 : 32);
  if (b.subarray(end).some(x=>x)) createHash(format).update(b.subarray(0,end)).digest().copy(b,end);
  return b;
}
/** 그 파일의 항목이 색인의 어디에 있나. 항목은 바뀐 때와 고친 때(초, 나노초)로 시작하고 20번째 바이트에 번호가 있다. 때를 성기게 적는 파일 시스템에서는 함께 만든 파일의 때가 같아 번호로 가린다. */
async function entry(b:Buffer,file:string):Promise<number> {
  const st=await lstat(file,{bigint:true}), want=Buffer.alloc(16);
  for (const [i,ns] of [st.ctimeNs,st.mtimeNs].entries()) { want.writeUInt32BE(low(ns/1_000_000_000n),i*8); want.writeUInt32BE(Number(ns%1_000_000_000n),i*8+4); }
  let at=b.indexOf(want); while (at>0 && b.readUInt32BE(at+20)!==low(st.ino)) at=b.indexOf(want,at+1);
  assert.ok(at>0,file); return at;
}
/** 같은 초 안에서 by만큼 어긋난 나노초. */
const apart=(ns:number,by:number)=>ns<500e6 ? ns+by : ns-by;
const shift=(b:Buffer,at:number)=>{ b.writeUInt32BE((b.readUInt32BE(at+20)^0x5a5a5a5a)>>>0,at+20); };
/** 저장소 하나와, 컨테이너가 새로 뜬 것처럼 번호만 모두 달라진 색인. */
async function moved(dir:string,format:Format="sha1",...after:string[][]) {
  await git(dir,"init","-q","--object-format="+format,"."); await put(dir,Object.fromEntries(NAMES.slice(0,-1).map(n=>[n,"내용 "+n]))); await chmod(join(dir,"run.sh"),0o755); await symlink("dir/a",join(dir,"link"));
  await commit(dir,"하나"); await put(dir,{"새것":"아직 담지 않음"});
  for (const args of after) await git(dir,...args);
  const was=await readFile(join(dir,".git/index")), shifted=Buffer.from(was), at=new Map<string,number>(), copy=join(dir,".git/copy");
  for (const n of NAMES) { at.set(n,await entry(was,join(dir,n))); shift(shifted,at.get(n)!); }
  reseal(shifted,format);
  return {was,shifted,at,fix:async()=>{ await writeFile(copy,shifted); await renumber(copy,{dir,format}); return readFile(copy); }};
}
const dir=async(t:Parameters<typeof world>[0])=>{ const d=join((await world(t)).dir,"r"); await put(d,{".gitignore":"*.무시\n"}); return d; };

for (const [name,version,format,...after] of [
  ["2판",2,"sha1"],
  ["3판(작업 폴더에서 뺀 표시, 담을 예정)",3,"sha1",["update-index","--skip-worktree","ff"],["add","-N","새것"]],
  ["4판(앞 이름과 겹치는 만큼 줄여 적는다)",4,"sha1",["update-index","--index-version","4"]],
  ["sha256",2,"sha256"],
  ["지문을 적지 않은 색인",2,"sha1",["-c","index.skipHash=true","update-index","--force-write-index"]],
] as [string,number,Format,...string[][]][]) test(`번호만 달라진 색인은 처음과 같아진다: ${name}`,{skip},async t=>{
  const d=await dir(t), m=await moved(d,format,...after);
  assert.equal(m.was.readUInt32BE(4),version); assert.notDeepEqual(m.shifted,m.was);
  assert.ok((await m.fix()).equals(m.was));
  // git이 다시 읽어 봐야 한다고 여기는 파일. 색인을 고치지 않고 견주기만 하는 명령이다.
  const stale=async(b:Buffer)=>{ await writeFile(join(d,".git/index"),b); return (await git(d,"diff-files","--name-only","-z")).split("\0").filter(n=>NAMES.includes(n)).length; };
  assert.deepEqual([await stale(m.shifted),await stale(await m.fix())],[NAMES.length-(version===3 ? 1 : 0),0]);
});

test("바뀐 때, 고친 때, 크기 가운데 하나라도 다른 파일은 그대로 두어 git이 읽게 한다",{skip},async t=>{
  const d=await dir(t), m=await moved(d), old=await lstat(join(d,"ff")), changed=["f","ff","fff","ffff","fffff","dir/a"];
  await sleep(1_100); // 색인은 초까지만 견준다
  await chmod(join(d,"f"),0o600); await chmod(join(d,"f"),0o644);
  await put(d,{"ff":"내용 FF","잠깐":"내용 FFF","ffff":"더 긴 내용이다","fffff":null}); await utimes(join(d,"ff"),old.atime,old.mtime);
  await rename(join(d,"잠깐"),join(d,"fff")); await put(d,{"dir/a":"내용 dir/a"});
  // 같은 초 안에 바뀐 것은 나노초만 다르다. git은 초까지만 견주므로 번호를 맞추면 알아채지 못한다.
  for (const [n,column] of [["run.sh",4],["dir/b",12]] as const) { const p=m.at.get(n)!+column; for (const b of [m.was,m.shifted]) b.writeUInt32BE(apart(b.readUInt32BE(p),150e6),p); changed.push(n); }
  const want=Buffer.from(m.was); for (const n of changed) shift(want,m.at.get(n)!);
  assert.ok((await m.fix()).equals(reseal(want,"sha1")));
});

test("다른 컨테이너가 적은 색인이면 때가 0.1초까지 어긋난 것도 같은 파일로 보고, 번호가 맞는 파일이 있는 보통의 색인이면 보지 않는다",{skip},async t=>{
  // 파일을 만든 컨테이너가 본 때와 그 뒤의 컨테이너가 보는 때는 몇 ms씩 다르다. 그보다 크게 어긋났으면 다른 파일이다.
  const d=await dir(t), m=await moved(d), off={"ff":30e6,"run.sh":30e6,"fff":150e6}, put4=(to:Buffer,from:Buffer,n:string)=>{ for (const c of [4,12,20]) { const p=m.at.get(n)!+c; to.writeUInt32BE(from.readUInt32BE(p),p); } };
  for (const [n,by] of Object.entries(off)) for (const c of [4,12]) { const p=m.at.get(n)!+c; m.shifted.writeUInt32BE(apart(m.shifted.readUInt32BE(p),by),p); }
  shift(m.shifted,await entry(m.was,join(d,".gitignore"))); const want=Buffer.from(m.was); put4(want,m.shifted,"fff"); assert.ok((await m.fix()).equals(reseal(want,"sha1")),"조금 어긋난 때까지 지금 것으로 맞춘다");
  // 번호가 맞는 파일이 많다. 번호가 다르면 같은 때에 바꿔 넣은 것일 수 있다.
  for (const n of NAMES.slice(5)) if (!(n in off)) shift(m.shifted,m.at.get(n)!);
  for (const n of ["ff","run.sh"]) put4(want,m.shifted,n); assert.ok((await m.fix()).equals(reseal(want,"sha1")));
});

test("모르는 꼴의 색인은 고치지 않는다",{skip},async t=>{
  const d=await dir(t), m=await moved(d), copy=join(d,".git/copy"), same=async(b:Buffer,why:string)=>{ await writeFile(copy,b); await renumber(copy,{dir:d,format:"sha1"}).catch(()=>undefined); assert.ok((await readFile(copy)).equals(b),why); };
  const five=Buffer.from(m.shifted); five.writeUInt32BE(5,4);
  for (const [why,b] of [["5판",five],["잘린 색인",m.shifted.subarray(0,300)],["빈 파일",Buffer.alloc(0)],["다른 파일",Buffer.from("x".repeat(500))]] as const) await same(b,why);
  // 나눠 적은 색인은 나머지 항목이 다른 파일에 있다.
  await git(d,"update-index","--split-index"); await put(d,{"ff":"고침"}); await git(d,"-c","splitIndex.maxPercentChange=100","add","ff");
  const split=await readFile(join(d,".git/index")); assert.ok(split.includes("link")); shift(split,await entry(split,join(d,"ff"))); await same(reseal(split,"sha1"),"나눠 적은 색인");
});

test("번호가 모두 달라진 뒤에도 고친 것을 빠뜨리지 않고 담고, 사용자의 색인은 건드리지 않는다",{skip},async t=>{
  const w=await world(t), a=await w.machine("a"), b=await w.machine("b"), r=await w.worktree(a), file=join(r,"b.txt"), old=await lstat(file);
  await git(r,"status"); const index=(await git(r,"rev-parse","--path-format=absolute","--git-path","index")).trim(), bytes=await readFile(index);
  for (const n of ["a.txt","b.txt","dir/deep/c.txt",".gitignore"]) shift(bytes,await entry(bytes,join(r,n))); await writeFile(index,reseal(bytes,"sha1"));
  await sleep(1_100); await writeFile(file,"B\n"); await utimes(file,old.atime,old.mtime); // 크기와 고친 때가 같다
  const p=await w.pack(a); assert.ok((await readFile(index)).equals(bytes));
  await w.move(p,b); assert.equal(await read(b.root,"repo/b.txt"),"B\n"); assert.deepEqual(await view(join(b.root,"repo")),await view(r));
});
