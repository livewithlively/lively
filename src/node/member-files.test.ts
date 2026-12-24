// #6704. 세션을 컨테이너로 띄우는 중앙에서 작업 폴더를 담고 푼다. 브로커와 컨테이너는 이 컴퓨터의 작은 프로그램이 흉내 내고, 담고 푸는 묶음은 배포되는 그대로를 쓴다.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const dir=mkdtempSync(join(tmpdir(),"member-files-")), shared=join(dir,"shared"), log=join(dir,"log"), old=join(dir,"old-broker");
after(()=>rmSync(dir,{recursive:true,force:true}));
const said=():{at:string;[k:string]:any}[]=>(existsSync(log) ? readFileSync(log,"utf8") : "").split("\n").filter(Boolean).map(l=>JSON.parse(l) as {at:string});
// 확보 훅: 예약을 받고, 시도를 밝힌 기동만 연다. 세션과 구성원 자리의 중계: 뒤의 명령을 그대로 돌리되 어느 자리인지 적는다.
const program=(name:string,body:string)=>{ const f=join(dir,name+".cjs"); writeFileSync(f,`const fs=require("fs"),cp=require("child_process"),note=o=>fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(o)+"\\n");\n${body}`); return process.execPath+" "+f+" {slug}"; };
// 세션으로 가는 실제 중계는 표준 입력이 끝나도 컨테이너에 알리지 않는다. 구성원 자리의 중계는 알린다.
const relay=(at:string,ends:boolean)=>`const [,,slug,who,,...argv]=process.argv; note({at:${JSON.stringify(at)},slug,who,run:argv[0]});
  const c=cp.spawn(argv[0],argv.slice(1),{stdio:["pipe","inherit","inherit"],env:{...process.env,HOME:${JSON.stringify(join(dir,"home"))}}}); process.stdin.pipe(c.stdin,{end:${ends}}); c.on("close",x=>process.exit(x??1));`;
Object.assign(process.env,{
  LIVELY_SHARED_DIR:shared, LIVELY_MEMBER_ISOLATION:"1", LIVELY_HOME:join(dir,"own"), TERMINAL_ROOT_SHARED:shared,
  LIVELY_SESSION_ENSURE:program("ensure",`let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{ const q=JSON.parse(d); note({at:"ensure",...q}); const now=Date.now();
    if (q.seat&&q.seat.op==="capabilities") return console.log(JSON.stringify({container:"none",created:false,seat:{seats:fs.existsSync(${JSON.stringify(join(dir,"left"))}) ? [{session:"box-me-1",attempt:"rest-old"},{session:"box-me-2",attempt:"rest-other"}] : []}}));
    if (q.seat&&q.seat.op==="end") return console.log(JSON.stringify({container:"none",created:false,seat:{state:"gone"}}));
    if (q.seat&&q.seat.op==="release") return console.log(JSON.stringify({container:"none",created:false,seat:{ok:true}}));
    if (q.seat&&q.seat.op==="reserve") return console.log(JSON.stringify({container:"none",created:false,seat:fs.existsSync(${JSON.stringify(join(dir,"full"))}) ? {ok:false,at:now,code:"capacity"} : {ok:true,at:now,reservation:{id:"rs.a."+q.seat.attempt,attempt:q.seat.attempt,expiresAt:now+9e5,cpus:0,memMb:1536,requestMb:768}}}));
    const made=${JSON.stringify(join(dir,"made-"))}+q.attempt, again=fs.existsSync(made); fs.writeFileSync(made,"");
    console.log(JSON.stringify({container:"c-"+q.sessionId,created:!again,...(fs.existsSync(${JSON.stringify(old)})?{}:{attempt:q.attempt})})); });`),
  LIVELY_MEMBER_EXEC:program("member",relay("구성원",true)), LIVELY_SESSION_EXEC:program("session",relay("세션",false)),
});
const {withTenant}=await import("../org/tenant-context.js"), {contained,memberFiles}=await import("./member-files.js");
(await import("../terminal/catalog.js")).installTenantSlugResolver(()=>"acme");
const root=fileURLToPath(new URL("../..",import.meta.url));
// 묶음이 없거나 지금 코드보다 오래됐으면 다시 만든다. 옛 묶음으로는 고친 것이 시험되지 않는다.
const pack=join(root,"dist/workspace-pack.mjs"), born=(f:string)=>existsSync(f) ? statSync(f).mtimeMs : 0;
if (["workspace-pack","workspace-pack-job"].some(n=>born(join(root,"dist/node",n+".js"))>born(pack))) execFileSync(process.execPath,[join(root,"scripts/build-workspace-pack.mjs")]);

// 중앙의 파일 창구를 메모리로 흉내 낸다.
const blobs=new Map<string,Buffer>(), calls:string[]=[], told:any[]=[]; let manifest:any=null, base:any=null, slow=0;
const server=http.createServer((q,r)=>{ const parts:Buffer[]=[]; q.on("data",b=>parts.push(b)).on("end",()=>{ const body=Buffer.concat(parts), json=(v:unknown)=>r.end(JSON.stringify(v)), sha=q.url!.split("/").at(-1)!, at=String(q.url!.split("?")[0]);
  if (q.headers["x-lively-transfer"]!=="ticket") { r.statusCode=401; return r.end(); }
  if (!/^\/(missing|blob)/.test(at)) calls.push(q.method+" "+at);
  if (at==="/placed" || at==="/begin") { told.push({at,...JSON.parse(body.toString())}); return json({ok:true}); }
  if (q.url==="/missing") return json({missing:JSON.parse(body.toString()).sha256.filter((h:string)=>!blobs.has(h))});
  if (at==="/manifest" && q.method==="PUT") { manifest=JSON.parse(body.toString()); return json({ok:true}); }
  if (at==="/manifest") return void setTimeout(()=>json({manifest,base}),slow);
  if (q.method==="PUT") { assert.equal(createHash("sha256").update(body).digest("hex"),sha); blobs.set(sha,body); r.statusCode=204; return r.end(); }
  r.end(blobs.get(sha)); }); });
await new Promise<void>(ok=>server.listen(0,"127.0.0.1",ok)); after(()=>server.close());
const url="http://127.0.0.1:"+(server.address() as AddressInfo).port, ask=(action:string,attempt:string,o={})=>withTenant({id:"00000000-0000-0000-0000-000000000001",slug:"acme"},()=>
  memberFiles({action,rootKey:"shared",subpath:"project/7",cwd:"project/7/app",session:"box-me-1",attempt,owner:"me",user:{userId:"me"},url,headers:{"x-lively-transfer":"ticket"},origins:[],repos:{},...o},"box_me"));

test("떠날 때는 그 세션의 컨테이너 안에서 담는다",async()=>{
  withTenant({id:"00000000-0000-0000-0000-000000000001",slug:"acme"},()=>assert.equal(contained(),true));
  mkdirSync(join(shared,"project/7/app"),{recursive:true}); writeFileSync(join(shared,"project/7/app/a.txt"),"내용");
  const r=await ask("push","a1"); assert.equal(r.ok,true,JSON.stringify(r)); assert.deepEqual(manifest.files.map((f:any)=>f.path),["app/a.txt"]);
  assert.deepEqual(said().filter(x=>x.run==="node").map(x=>[x.at,x.slug,x.who]),[["세션","acme","box-me-1"]]); assert.ok(!said().some(x=>x.at==="ensure"),"담을 때는 새 컨테이너를 열지 않는다");
});

test("올 때는 예약한 자리의 컨테이너를 그 시도로 먼저 열고, 그 안에서 푼다",async()=>{
  rmSync(join(shared,"project"),{recursive:true}); rmSync(log); calls.length=0; const r=await ask("pull","a2",{need:{cpus:2,memMb:2048}}); assert.equal(r.ok,true,JSON.stringify(r)); assert.equal(readFileSync(join(shared,"project/7/app/a.txt"),"utf8"),"내용");
  const [asked,made]=said().filter(x=>x.at==="ensure"); assert.deepEqual([asked.seat.op,asked.seat.attempt,asked.noCreate],["reserve","a2",true]);
  assert.deepEqual(asked.seat.need,{cpus:2,memMb:2048},"옮기기로 할 때와 같은 조건으로 예약한다"); assert.deepEqual(calls,["GET /manifest","PUT /placed"],"다 놓았다고 알린다");
  assert.deepEqual([made.sessionId,made.attempt,made.seat.reservation,made.osUser,made.cwd,made.tmux],["box-me-1","a2","rs.a.a2","box_me",join(shared,"project/7/app"),"inside"]);
  const steps=said().map(x=>x.at+(x.run==="node"?"*":"")); assert.ok(steps.lastIndexOf("ensure")<steps.indexOf("세션*"),"컨테이너를 연 다음에 푼다"); assert.equal(r.seat,"rs.a.a2","띄울 때 댈 예약을 알린다");
  // 같은 시도로 다시 풀면 연 컨테이너를 그대로 쓴다. 이번에 받은 예약은 쓰이지 않으니 돌려준다. 남아 있으면 브로커가 임대를 받지 않는다.
  assert.ok(!said().some(x=>x.at==="ensure" && x.seat?.op==="release")); rmSync(log); assert.equal((await ask("pull","a2")).seat,"rs.a.a2"); assert.deepEqual(said().filter(x=>x.at==="ensure").map(x=>x.seat.op ?? "open"),["reserve","open","release"]);
});

test("이어받을 때 겹친 파일은 여기 것을 두고 새 판을 따로 둔다. 어느 계정으로 풀어도 같다",async()=>{
  const at=(p:string)=>p ? join(shared,"project/7",p) : join(shared,"project/7"), read=(p:string)=>existsSync(at(p)) ? readFileSync(at(p),"utf8") : null, {ownFiles}=await import("./workspace-jobs.js"), {resolveRootPath}=await import("../terminal/profiles.js");
  assert.equal((await resolveRootPath({userId:"me"} as never,"shared","project/7",null)).abs,at(""),"시험 폴더 밖에는 쓰지 않는다");
  const own=(o:object)=>withTenant({id:"00000000-0000-0000-0000-000000000001",slug:"acme"},()=>ownFiles({action:"pull",rootKey:"shared",subpath:"project/7",cwd:"project/7/app",session:"box-me-1",attempt:"a6",owner:"me",user:{userId:"me"},url,headers:{"x-lively-transfer":"ticket"},repos:{},...o}));
  for (const [i,pull] of [(o:object)=>ask("pull","a6",o),own].entries()) {
    writeFileSync(at("app/a.txt"),"여기서 고침"); const stop=await pull({}); assert.deepEqual([stop.ok,stop.code,stop.conflicts],[false,"conflict",["app/a.txt"]]); assert.equal(read("app/a.txt"),"여기서 고침");
    calls.length=0; const aside="이어받은 파일 "+i, r=await pull({aside}); assert.deepEqual([r.ok,r.aside],[true,["app/a.txt"]],JSON.stringify(r));
    assert.deepEqual([read("app/a.txt"),read(aside+"/app/a.txt")],["여기서 고침","내용"]); assert.equal(calls.at(-1),"PUT /placed");
    // 따로 둔 것은 아직 담은 것이 아니다. 어디에 두었는지, 어느 폴더인지 함께 알린다.
    const {root:mark,...said}=told.at(-1); assert.deepEqual(said,{at:"/placed",aside:{folder:aside,paths:["app/a.txt"]},left:[]}); assert.equal(mark,read(".lively/folder-id")!.trim()); assert.match(mark,/^[0-9a-f-]{36}$/);
  }
});

test("다시 열어 번호가 바뀐 세션은 앞의 번호로 만든 저장소도 담는다. 어느 계정으로 담아도 같다",async()=>{
  const at=join(shared,"project/7/mine"), {ownFiles}=await import("./workspace-jobs.js"); execFileSync("git",["init","-q",at]); writeFileSync(join(at,".git/lively-owner.json"),"{\"session\":\"box-me-0\"}"); writeFileSync(join(at,"f"),"1");
  const own=(o:object)=>withTenant({id:"00000000-0000-0000-0000-000000000001",slug:"acme"},()=>ownFiles({action:"push",rootKey:"shared",subpath:"project/7",cwd:"project/7",session:"box-me-1",owner:"me",user:{userId:"me"},url,headers:{"x-lively-transfer":"ticket"},origins:[],...o}));
  for (const push of [(o:object)=>ask("push","a7",{cwd:"project/7",...o}),own]) {
    const got=[]; for (const was of [undefined,["box-x","box-me-0"]]) { const r=await push({was}); assert.equal(r.ok,true,JSON.stringify(r)); got.push([manifest.repos.map((x:any)=>x.path),manifest.skipped.filter((s:any)=>s.reason==="other-session").map((s:any)=>s.path)]); }
    assert.deepEqual(got,[[[],["mine"]],[["mine"],[]]]);
  }
  rmSync(at,{recursive:true});
});

test("한 폴더로 여럿이 한꺼번에 와도 앞 판을 다 놓은 다음에 뒤 판의 기준을 묻는다",async()=>{
  rmSync(join(shared,"project"),{recursive:true}); calls.length=0; slow=250;
  const all=await Promise.all(["b1","b2","b3"].map(a=>ask("pull",a,{session:"box-me-"+a}))); slow=0; assert.ok(all.every(r=>r.ok),JSON.stringify(all));
  assert.deepEqual(calls,Array(3).fill(["GET /manifest","PUT /placed"]).flat());
});

test("하네스를 꺼 둔 세션은 담는 동안만 컨테이너를 열고, 담다가 실패해도 거둔다",async()=>{
  const seats=()=>said().filter(x=>x.at==="ensure").map(x=>[x.seat.op??"open",x.seat.attempt??x.attempt]);
  rmSync(log); writeFileSync(join(dir,"left"),""); const r=await ask("push","a5",{rest:true}); assert.equal(r.ok,true,JSON.stringify(r)); rmSync(join(dir,"left"));
  const ops=seats(), mine=ops[2]![1] as string; assert.match(mine,/^rest-[0-9a-f-]{36}$/);
  assert.deepEqual(ops,[["capabilities",undefined],["end","rest-old"],["reserve",mine],["open",mine],["end",mine]],"앞서 남은 것을 치우고, 연 것은 거둔다");
  const steps=said().map(x=>x.at==="ensure" ? x.seat.op??"open" : x.run==="node" ? x.at : "").filter(Boolean); assert.deepEqual(steps.slice(-3),["open","세션","end"]);
  rmSync(log); assert.equal((await ask("push","a5",{rest:true,url:"http://127.0.0.1:1"})).ok,false); assert.equal(seats().at(-1)![0],"end");
});

test("자리가 없거나 예약을 모르는 브로커면 풀지 않고 까닭을 말한다",async()=>{
  rmSync(log); writeFileSync(join(dir,"full"),""); await assert.rejects(ask("pull","a3"),(e:any)=>e.code==="no-room"); rmSync(join(dir,"full"));
  writeFileSync(old,""); await assert.rejects(ask("pull","a4"),(e:any)=>e.code==="old-broker"); assert.ok(!said().some(x=>x.at==="세션" && x.run==="node"));
});
