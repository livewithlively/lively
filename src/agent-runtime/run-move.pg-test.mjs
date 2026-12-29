// #6704. 등록 에이전트의 실행을 옮기고, 끊긴 컴퓨터에서 중앙이 이어받는다. 실제 Postgres와 실제 판(agent-jobs/runner)을 쓴다. 컴퓨터는 홈이 다른 프로세스 무리이고,
// 저마다 제 문(포트)으로만 서버에 닿는다. 문을 닫으면 끊긴 것이다. 하네스와 모델만 가짜다. 대화 파일을 남기고, 훅을 부르고, 명령은 실제로 돌린다.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import express from "express";
if (!process.env.ITEMS_DATABASE_URL) throw Error("ITEMS_DATABASE_URL 필요");
process.env.LIVELY_APP_BLOB_STORE ??= "db";
const D=new URL("../../dist",import.meta.url).href;
const {itemsPool,one}=await import(D+"/db/client.js"), {SINGLE_TENANT_ID}=await import(D+"/db/tenant-column.js"), {createRuntime}=await import(D+"/agent-runtime/runtime.js"), {jobExecutor}=await import(D+"/agent-runtime/job-executor.js");
const bridge=await import(D+"/agent-runtime/job-bridge.js"), ports=await import(D+"/agent-runtime/ports.js"), store=await import(D+"/agent-jobs/store.js"), svc=await import(D+"/agent-jobs/service.js"), X=await import(D+"/agent-runtime/examples.js");
const {BOOT_SOURCE,JOB_BOOT_ENV,JOB_ID_ENV,JOB_PORT_ENV}=await import(D+"/agent-jobs/runner.js"), {DEFAULT_AGENT_JOB_POLICY}=await import(D+"/org/policies/agent-job-policy.js");
const store2=await import(D+"/agent-runtime/store.js"), saves=await import(D+"/agent-runtime/run-saves.js"), place=await import(D+"/agent-runtime/run-place.js"), {runDriver}=await import(D+"/agent-runtime/run-driver.js"), {PACK_LOADER,packCode}=await import(D+"/node/member-files.js");
const {bindTransferBackend,cancelTransfer,placeStatus,recoverTransfers,requestTransfer,takeOver}=await import(D+"/agent-runtime/transfer-control.js"), {registerTransferFiles}=await import(D+"/agent-runtime/transfer-files-routes.js");
const {runGuard}=await import(D+"/agent-runtime/run-guard.js"), {lastConfirmed,leaseOf}=await import(D+"/agent-runtime/execution-lease.js"), {lastTransfer,moveNote,noteMove,transferJournal}=await import(D+"/agent-runtime/turn-transfer-store.js"), {transfers}=await import(D+"/agent-runtime/turn-transfer.js");

const work=mkdtempSync(join(tmpdir(),"run-move-")), sql=(s,p=[])=>itemsPool.query(s,p), sleep=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(what,ok,ms=30_000)=>{ for (const end=Date.now()+ms;Date.now()<end;await sleep(60)) { const v=await ok(); if (v) return v; } throw Error("오지 않는 상태: "+what); };

// ── 하네스 ── 부탁에 적힌 «실행:» 줄을 차례로 돌리고 끝나면 답한다. 이미 결과가 적힌 줄은 다시 돌리지 않는다. 이어받은 기록에서도 같다.
mkdirSync(join(work,"bin")); writeFileSync(join(work,"bin/claude"),`#!${process.execPath}
const fs=require("fs"),path=require("path"),cp=require("child_process"),uuid=require("crypto").randomUUID, A=process.argv.slice(2), arg=n=>{ const i=A.indexOf(n); return i<0?null:A[i+1]; }, nap=ms=>new Promise(r=>setTimeout(r,ms));
const cfg=process.env.CLAUDE_CONFIG_DIR, dir=path.join(cfg,"projects",fs.realpathSync(process.cwd()).replace(/[^a-zA-Z0-9]/g,"-")), id=uuid(), file=path.join(dir,id+".jsonl"), hooks=(JSON.parse(arg("--settings")||"{}").hooks)||{};
fs.mkdirSync(dir,{recursive:true}); const out=o=>process.stdout.write(JSON.stringify(o)+"\\n"), put=(type,content,u)=>fs.appendFileSync(file,JSON.stringify({type,sessionId:id,uuid:u||uuid(),message:{role:type,content}})+"\\n");
const from=arg("--resume"); if (from) { const f=path.join(dir,from+".jsonl"); if (!fs.existsSync(f)) { console.error("No conversation found with session ID: "+from); process.exit(1); }
  fs.writeFileSync(file,fs.readFileSync(f,"utf8").split("\\n").filter(Boolean).map(l=>JSON.stringify({...JSON.parse(l),sessionId:id})).join("\\n")+"\\n"); }
if (!from) fs.writeFileSync(file,JSON.stringify({type:"mode",sessionId:id})+"\\n"); // 말보다 먼저 적는 줄이 있다. 말은 조금 늦게 적는다.
if (from && !fs.readFileSync(file,"utf8").includes('"type":"user"')) { out({type:"result",subtype:"error_during_execution",is_error:true,session_id:id,num_turns:0}); process.exit(1); }
const talk=()=>fs.existsSync(file) ? fs.readFileSync(file,"utf8").split("\\n").filter(Boolean).map(l=>JSON.parse(l).message).filter(Boolean) : [];
const hook=async(event,input)=>{ for (const h of (hooks[event]||[]).flatMap(x=>x.hooks)) { const r=cp.spawnSync("/bin/sh",["-c",h.command],{input:JSON.stringify(input),encoding:"utf8"}); if (r.stderr) fs.appendFileSync(path.join(cfg,"hook.err"),r.stderr);
  try { const d=JSON.parse(r.stdout).hookSpecificOutput; if (d.permissionDecision==="deny") return d.permissionDecisionReason; } catch {} } };
const tool=async(name,input)=>{ const t="toolu_"+uuid().slice(0,12); put("assistant",[{type:"tool_use",id:t,name,input}]); out({type:"assistant",message:{content:[{type:"tool_use",id:t,name,input}]}}); const base={tool_name:name,tool_input:input,tool_use_id:t};
  const no=await hook("PreToolUse",base); let text=no, bad=!!no; if (!no && input.run_in_background) { cp.exec(input.command,{cwd:process.cwd()},()=>{}); text="Command running in background with ID: b1"; await hook("PostToolUse",base); } else if (!no && name==="Bash") { const r=await new Promise(ok=>cp.exec(input.command,{cwd:process.cwd()},(e,a,b)=>ok([a+b,!!e]))); [text,bad]=r; await hook(bad ? "PostToolUseFailure" : "PostToolUse",base); } else if (!no) text="확인함";
  put("user",[{type:"tool_result",tool_use_id:t,content:text||"(빈 결과)",is_error:bad}]); out({type:"user",message:{content:[{type:"tool_result",tool_use_id:t,content:text,is_error:bad}]}}); return no; };
const queue=[]; let closed=false,busy=false;
const pump=async()=>{ if (busy) return; busy=true; while (queue.length) { const m=queue.shift(), said=String(m.message.content); out({type:"user",isReplay:true,uuid:m.uuid,message:m.message}); await nap(1200); put("user",said,m.uuid);
    for (;;) { const all=talk(), asked=all.filter(x=>x.role==="user"&&typeof x.content==="string").flatMap(x=>x.content.split("\\n")).filter(l=>l.includes("실행:")).map(l=>l.slice(l.indexOf("실행:")+3));
      const done=new Set(all.flatMap(x=>Array.isArray(x.content)?x.content:[]).filter(c=>c.type==="tool_result").map(c=>c.tool_use_id)), ran=all.flatMap(x=>Array.isArray(x.content)?x.content:[]).filter(c=>c.type==="tool_use"&&c.name==="Bash"&&done.has(c.id)).map(c=>(c.input.run_in_background?"뒤에서 ":"")+c.input.command);
      const next=asked.find(c=>{ const i=ran.indexOf(c); if (i>=0) { ran.splice(i,1); return false; } return true; }); await nap(Number(process.env.FAKE_THINK||500)); if (!next) break;
      const no=await tool("Bash",next.startsWith("뒤에서 ") ? {command:next.slice(4),run_in_background:true} : {command:next}); if (no) { fs.appendFileSync(path.join(process.cwd(),"막힘.txt"),no.slice(0,60)+"\\n"); } }
    const n=talk().filter(x=>x.role==="user"&&typeof x.content==="string").length, text="답"+n+"번"; put("assistant",[{type:"text",text}]); out({type:"assistant",message:{content:[{type:"text",text}]}}); out({type:"result",subtype:"success",is_error:false,result:text,session_id:id}); }
  busy=false; if (closed) process.exit(0); };
out({type:"system",subtype:"init",session_id:id,model:"fake"}); let buf=""; process.stdin.setEncoding("utf8").on("data",d=>{ buf+=d; let i; while ((i=buf.indexOf("\\n"))>=0) { queue.push(JSON.parse(buf.slice(0,i))); buf=buf.slice(i+1); } pump(); }).on("end",()=>{ closed=true; pump(); });
`); chmodSync(join(work,"bin/claude"),0o755);

// 바깥. 무엇이 몇 번 닿았는지 센다.
const outside=[], sink=http.createServer((q,r)=>{ let b=""; q.on("data",d=>b+=d).on("end",()=>{ outside.push(b); r.end("ok"); }); }); await new Promise(ok=>sink.listen(0,"127.0.0.1",ok)); const SINK="http://127.0.0.1:"+sink.address().port;
const send=what=>`curl -s -d ${what} ${SINK}`;

// 상황을 한꺼번에 돌린다. 실행마다 제 세상의 자리와 정책을 찾는다.
let worlds=0; const owners=new Map(), people=new Map(), messenger=new X.MemoryMessenger(), procs=new Map();
// 대기열은 하나라 남의 세상 작업을 집을 수 있다. 맡긴 사람으로 제 세상을 찾아 거기서 띄운다.
const worldOf=job=>people.get(job.requester.split(":").at(-1)), worldAt=node=>[...people.values()].find(w=>w.n===Number(node.split("-")[2]));
class Policy extends X.FixedPolicy { async resolvePolicy(i) { const w=people.get(i.requester.actor.externalId); this.setup=w.setup; const r=await super.resolvePolicy(i); return {...r,policy:{...r.policy,agent:{...r.policy.agent,key:"liv"+w.n}}}; } } // 같은 에이전트면 폴더의 기록도 함께 쓴다
ports.registerPolicy(new Policy());
const driverOf=async ref=>owners.get(ref.startsWith("job-") ? (await place.runSeat(ref))?.run : ref)?.driver, by=f=>async(x,...rest)=>{ const ref=typeof x==="string" ? x : x.run ?? x.from.run, d=await driverOf(ref); return d ? d[f]?.(x,...rest) : null; };
const bySeat=f=>async s=>{ for (const w of new Set(owners.values())) if (w.owns(s.place)) return w.driver[f](s); return true; };
const backend={...Object.fromEntries(["current","allowed","seats","reserve","checkpoint","stop","start","status","resolve","returned","idle","pendingWork","preparing","folded","finished","relayAvailable","resizeAvailable","mayRun"].map(f=>[f,by(f)])),valid:bySeat("valid"),release:bySeat("release"),startsOnAccept:m=>owners.get(m.from.run)?.driver.startsOnAccept(m),
  now:Date.now,later:(run,ms)=>void setTimeout(()=>void run().catch(()=>{}),Math.min(ms,300)),placeName:async p=>p.id ?? "중앙"}; bindTransferBackend(()=>backend);
/** 컴퓨터 셋과 서버 하나. home은 에이전트에 정해 둔 자리다. */
async function world(home="mac",o={}) {
  const w={n:++worlds,giveUp:!!o.giveUp,messenger,adopted:[],online:{central:true,mac:true,pc:true},procs,fail:{}};
  const id=name=>name==="central"?null:`pgm-${name}-${w.n}`, nameOf=node=>node?node.split("-")[1]:"central", names=["central","mac","pc"], dirs=Object.fromEntries(names.map(n=>[n,join(work,w.n+"-"+n)]));
  const who={...X.U1,externalId:"U-pgm-"+w.n}; w.setup={builtin:true,home:"conversation",model:null,effort:null,node:id(home),timeoutMin:null}; people.set(who.externalId,w); w.id=id; w.owns=p=>p.kind==="central" || p.id.endsWith("-"+w.n); w.at=n=>({kind:n==="central"?"central":"node",...(n==="central"?{}:{id:id(n)})});
  // 서버 하나에 컴퓨터마다 문이 하나씩이다.
  const app=express(); app.use("/api/ui/transfer/files/blob",(q,r,next)=>q.method==="GET" && w.fail.pull===Object.keys(doors).find(n=>doors[n].port===q.socket.localPort) ? r.status(500).end() : w.slowPull ? setTimeout(next,w.slowPull) : next()); const wrap=f=>(q,r)=>f(q,r).catch(e=>r.status(e.status??500).json({error:e.message})), num=q=>Number(q.params.id), key=q=>String(q.headers.authorization??"").slice(7); registerTransferFiles(app);
  const json=express.json({limit:"8mb"}), gz=express.raw({type:()=>true,limit:"9mb"}), base="/api/agent-jobs/:id/";
  app.post(base+"point",gz,wrap(async(q,r)=>r.json(await svc.onPoint(num(q),key(q),q.body,q.headers["x-lively-conversation"],q.headers["x-lively-point"],w.jobs)))); app.post(base+"transcript",gz,wrap(async(q,r)=>r.json(await svc.onTranscript(num(q),key(q),q.body,q.headers["x-lively-conversation"],w.jobs))));
  for (const [path,run] of [["boot",async q=>({...await svc.onBoot(num(q),key(q),w.jobs),tickMs:400})],["boot-failed",q=>svc.onBootFailed(num(q),key(q),q.body,w.jobs)],["tick",q=>svc.onTick(num(q),key(q),q.body,w.jobs)],["result",q=>svc.onResult(num(q),key(q),q.body,w.jobs)],
    ["save",q=>svc.onSaveCall(num(q),key(q),"save",q.body,w.jobs)],["effect",q=>svc.onSaveCall(num(q),key(q),"effect",q.body,w.jobs)]]) app.post(base+path,json,wrap(async(q,r)=>r.json(await run(q))));
  const doors={}; for (const n of names) { mkdirSync(join(dirs[n],"home"),{recursive:true}); const d=doors[n]={sockets:new Set(),server:http.createServer((q,r)=>w.online[n]?app(q,r):q.destroy())}; d.server.on("connection",s=>{ d.sockets.add(s); s.on("close",()=>d.sockets.delete(s)); }); await new Promise(ok=>d.server.listen(0,"127.0.0.1",ok)); d.port=d.server.address().port; }
  const later=(fn,ms)=>{ setTimeout(()=>void Promise.resolve().then(fn).catch(e=>{ if (process.env.SHOW) console.error("뒤로 미룬 일 실패",e.message); }),ms); };
  // 도커로 띄우는 중앙은 작업마다 빈 폴더를 준다(o.temp).
  const folder=(n,cwd,id)=>{ const d=join(dirs[n],"agents",cwd.startsWith("/work/agents/") ? cwd.split("/").at(-1) : "job-"+id); mkdirSync(d,{recursive:true}); return d; }; w.folder=(n)=>{ const at=join(dirs[n],"agents"); return existsSync(at) ? readdirSync(at).map(x=>join(at,x)) : []; };
  w.read=(n,f)=>{ for (const d of w.folder(n)) if (existsSync(join(d,f))) return readFileSync(join(d,f),"utf8"); return null; };
  const kill=async sid=>{ const p=w.procs.get(sid); if (!p || p.exitCode!==null || p.signalCode) return; for (const s of ["SIGCONT","SIGTERM"]) { try { process.kill(-p.pid,s); } catch {} } await Promise.race([new Promise(ok=>p.once("exit",ok)),sleep(3_000)]); try { process.kill(-p.pid,"SIGKILL"); } catch {} };
  const view=(job,node)=>({cwd:folder(nameOf(node),job.cwd,job.id),gateway:"http://127.0.0.1:"+doors[nameOf(node)].port,workspace:null});
  const deps={pack:async()=>({loader:PACK_LOADER,code:await packCode()}),guarded:async s=>!!s.node && !w.unguarded,everyMs:o.everyMs??300,
    guard:runGuard({online:node=>w.online[nameOf(node)] && !w.fail.ask,central:async()=>!w.fail.central,home:async key=>key==="liv"+w.n ? id(home) : null,name:async()=>"맥",watch:()=>{},carry:(run,x)=>w.rt.carry(run,x),
      ask:async(node,q)=>{ const n=nameOf(node); if (!w.online[n] || w.fail.ask===q.op) throw Error("node-offline"); if (q.op==="observe") return {state:"running",at:Date.now()}; w.adopted.push(q.session); if (w.fail.ask==="lost") { await w.cut(n); throw Error("연결이 끊겼다"); } return {ok:true}; }})}, plain=async()=>(await deps.pack());
  w.deps=deps; const accounts={stopReason:async()=>null,note:async()=>{}};
  w.jobs={store,policy:async()=>({...DEFAULT_AGENT_JOB_POLICY,max_running:20,max_running_per_member:20,max_queued:50}),available:async()=>true,agentFolders:!o.temp,
    launch:async(job,boot)=>{ if (worldOf(job)!==w) return worldOf(job).jobs.launch(job,boot); const node=await store.agentJobNode(job.id), n=nameOf(node), secret=boot.secret??boot; if (!w.online[n] || w.fail[n]==="launch") throw Object.assign(Error("그 컴퓨터에 닿지 못했습니다"),{transient:true});
      const p=spawn(process.execPath,["-e",BOOT_SOURCE],{cwd:dirs[n],detached:true,stdio:["ignore","ignore",process.env.SHOW?"inherit":"ignore"],env:{PATH:join(work,"bin")+":"+process.env.PATH,HOME:join(dirs[n],"home"),TMPDIR:tmpdir(),[JOB_ID_ENV]:String(job.id),[JOB_BOOT_ENV]:secret,[JOB_PORT_ENV]:String(doors[n].port),FAKE_THINK:String(o.think??500),LAG:n==="central"?"0":"60"}});
      p.world=w; p.place=n; w.procs.set(job.session_id,p); return {container:"p"+p.pid}; }, kill,
    paneView:async job=>worldOf(job)!==w ? worldOf(job).jobs.paneView(job) : view(job,await store.agentJobNode(job.id)),assertJobAllowed:async()=>{},listeningSince:()=>0,jobScopeCeiling:async()=>null,callerCeiling:async()=>null,jobDeniedTools:async()=>[],jobEffort:j=>store.agentJobEffort(j.id),jobMcpOnly:j=>store.agentJobMcpOnly(j.id),
    jobToolAllowlist:j=>store.agentJobToolAllowlist(j.id),jobSystem:async()=>null,jobRecordAgent:j=>store.agentJobRecordAgent(j.id),mintMcpToken:async job=>{ const c=await bridge.segmentOfJob(job.id); return bridge.mintConversationToken(c.runId,60,job.session_id); },
    jobEnv:async(job,at)=>bridge.conversationProxyEnv((await bridge.segmentOfJob(job.id)).segmentId,at),onJobEnded:async job=>w.rt.segmentEnded(String(job.id)),onJobResult:async job=>bridge.jobReported(job,w.rt,accounts),
    conversation:{is:async j=>(await store.agentJobRunSegment(j))!==null,kit:async()=>({files:[],hooks:null,browser:null}),tick:(j,t)=>bridge.tickConversation(j,t,w.rt),saves:{
      boot:(s,v)=>saves.savesFor(s,v,deps,true), leave:async(s,v)=>await saves.leaveNow(s) ? {save:await saves.savesFor(s,v,deps) ?? await plain()} : null,
      call:async(s,kind,b,v)=>kind==="effect" ? saves.runEffect(s,b) : b.step==="ready" ? saves.readyAt(s,b,deps) : b.step==="start" ? saves.startAt(s,b.files,deps) : w.fail.save ? {gone:true} : saves.openSave(s,v),
      point:(s,p,g,raw)=>saves.savePoint(s,p,g,raw,deps), end:async(s,x,v)=>{ const step=await saves.leaveAtEnd(s,x); return step==="save" ? {status:"save",save:await saves.savesFor(s,v,deps) ?? await plain()} : step ? {status:step} : null; }}},
    revokeToken:async()=>{},assertProjectCwd:async()=>{},assertAppUsable:async()=>{},later,workspaceSlug:()=>null,hex8:()=>Math.random().toString(16).slice(2).padEnd(8,"0").slice(0,8),now:()=>Date.now()};
  // 다른 세상의 정비가 이 세상의 실행을 띄울 수도 있다(데이터베이스가 하나다). 기다릴지는 그 컴퓨터가 있는 세상을 따른다.
  const nodeCheck=async node=>{ const at=worldAt(node); return at.online[nameOf(node)] ? null : {why:"컴퓨터가 꺼져 있어요",transient:true,long:at.giveUp}; };
  w.exec=jobExecutor({jobs:async()=>w.jobs,jobOfSegment:store.agentJobOfSegment,appId:"agent-record",nodeSeat:async node=>node,nodeCheck,leaseState:async()=>"ready"});
  w.rt=createRuntime({policy:ports.policyPort,messenger:()=>w.messenger,executor:w.exec,account:async()=>({account:{kind:"workspace_key",provider:"anthropic"},use:{kind:"workspace_key",provider:"anthropic"},availability:{available:true,code:"ready",message:"",fix:null,until:null}}),isManager:async()=>false,later,now:()=>Date.now(),
    places:{next:place.nextPlace,leaving:place.leaving,strand:x=>deps.guard.strand(x)}});
  w.driver=runDriver({now:Date.now,online:p=>w.online[nameOf(p.id)],wake:async p=>{ const n=nameOf(p.id); w.woken?.push(n); if (w.wakes) w.online[n]=true; return w.online[n]; },name:async p=>({central:"중앙 컴퓨터",mac:"맥",pc:"윈도우"})[nameOf(p.id)],kill,carry:(run,x)=>w.rt.carry(run,x),next:c=>w.rt.startNext(c),allowed:async(_s,p,need)=>p.kind==="central" || nameOf(p.id)!==w.deny && ( need.chosen===true || need.back===true || p.id===id(home)),
    candidates:async(_s,a)=>names.map(n=>({workspace:a.workspace,place:w.at(n),os:"linux",tools:[],harnesses:["claude"],online:w.online[n] || w.woken!==undefined,isolated:n==="central"||n===home,availableCpus:8,availableMb:8192})),
    stopOnNode:async(node,q)=>{ if (!w.online[nameOf(node)]) return null; await kill(q.session); return "gone"; },
    close:async(job,fresh)=>{ const row=await store.finishAgentJob(job,{status:(await store.getAgentJob(job))?.result?"done":"canceled",from:fresh?["queued","starting"]:["queued","starting","running"]}); if (row) later(()=>svc.reapJob(row,w.jobs),0); return !!row; }});
  let ev=0; w.send=(kind,payload,x={})=>w.rt.receive(X.inbound(kind,payload,{workspaceId:SINGLE_TENANT_ID,installationId:"pgm-"+process.pid+"-"+w.n,eventId:"m"+w.n+"-"+ ++ev,actorRef:who,...x}));
  w.say=async(text,x={})=>{ const r=await w.send("message",{text},x); assert.equal(r.status,"accepted",JSON.stringify(r)); owners.set(r.runId,w); return r.runId; };
  w.seat=run=>place.runSeat(run); w.where=async run=>nameOf((await place.runSeat(run))?.node ?? null); w.mine=()=>[...procs].filter(([,p])=>p.world===w); w.runs=()=>w.mine().filter(([,p])=>p.exitCode===null&&!p.signalCode).map(([sid])=>sid);
  w.points=async run=>(await itemsPool.query("SELECT attempt,checkpoint FROM org_execution_confirm WHERE run_ref=$1 ORDER BY id",[run])).rows; w.stage=async run=>(await lastTransfer(run))?.stage;
  w.done=(run,ms)=>until(run+" 끝",async()=>w.messenger.sent.find(s=>s.event.runId===run&&["completed","failed","cancelled"].includes(s.event.kind))?.event,ms);
  w.go=(run,to,x={})=>requestTransfer(run,run,undefined,{reason:"시험",remaining:"남은 줄을 이어서 돌린다",tools:[],destination:w.at(to),chosen:true,...x});
  // 연결이 끊겼다. 그 컴퓨터의 감시가 판을 세운다. 돌아오면 다시 잇는다.
  w.cut=async(n,hold=true)=>{ w.online[n]=false; for (const s of doors[n].sockets) s.destroy(); if (hold) for (const [,p] of w.mine()) if (p.exitCode===null && p.place===n) try { process.kill(-p.pid,"SIGSTOP"); } catch {} };
  w.expire=run=>sql("UPDATE org_execution_lease SET lease_until=now()-interval '1 minute' WHERE run_ref=$1",[run]);
  // 감시가 판의 박동이 끊긴 것을 보고 작업을 닫았다(agent-jobs의 정비가 90초 뒤에 하는 일). 끝났다는 알림과 정비가 그 끝을 함께 볼 수 있다. 그래도 한 번만 잇는다.
  w.lost=async run=>{ const s=await place.runSeat(run), row=await store.finishAgentJob(s.job,{status:"failed",error:"작업 컨테이너가 90초 동안 응답하지 않았습니다",from:["starting","running"]}); assert.ok(row); await Promise.all([svc.reapJob(row,w.jobs),...Array.from({length:3},()=>w.rt.segmentEnded(String(s.job)))]); };
  w.close=async()=>{ for (const [sid] of w.mine()) await kill(sid); for (const n of names) { for (const s of doors[n].sockets) s.destroy(); doors[n].server.close(); } };
  return w;
}
const lines=t=>(t??"").split("\n").filter(Boolean);
// 고른 자리가 1분 넘게 받지 못한 것으로 해 두고 정비를 부른다. 정비가 막힌 때를 스스로 적는 것과 겹칠 수 있어, 다른 자리로 돌릴 때까지 되풀이한다.
const stuck=async run=>{ const id=(await lastTransfer(run)).id; await until("다른 자리로 돌림",async()=>{ await noteMove(id,{stuckAt:Date.now()-120_000}); await recoverTransfers(); return (await lastTransfer(run)).id!==id; }); };

const T={
  "실패한 바깥 명령은 끝난 것으로 적어, 그 뒤의 동작까지 결과를 모르는 것으로 남기지 않는다":async()=>{
    const w=await world("mac"), step="실행:sleep 0.3", run=await w.say(["올려 줘","실행:curl -s -m 1 -d f http://127.0.0.1:9",...Array(6).fill(step),"실행:echo 끝 >> log.txt"].join("\n"));
    const p=await until("실패한 뒤의 저장 지점",()=>one(itemsPool,"SELECT checkpoint FROM org_execution_confirm WHERE run_ref=$1 AND confirmed_at>(SELECT MIN(done_at) FROM org_execution_effect WHERE run_ref=$1) ORDER BY id DESC LIMIT 1",[run])); assert.equal(p.checkpoint.seal.ops,1);
    assert.equal((await w.done(run)).kind,"completed"); await w.close();
  },
  "백그라운드로 시킨 바깥 동작은 끝난 것으로 확정하지 않아, 이어받은 다음 확인하기 전에는 되풀이하지 못한다":async()=>{
    const w=await world("mac"), b=send("b"+w.n), step="실행:sleep 0.3", run=await w.say(["맡겨 줘","실행:뒤에서 "+b,...Array(6).fill(step),"실행:echo 하나 >> log.txt","실행:sleep $LAG","실행:"+b,`실행:curl -s -m 9 -d b${w.n} ${SINK}`,"실행:echo 끝 >> log.txt"].join("\n"));
    const later=()=>one(itemsPool,"SELECT checkpoint FROM org_execution_confirm WHERE run_ref=$1 AND confirmed_at>(SELECT MIN(started_at) FROM org_execution_effect WHERE run_ref=$1) ORDER BY id DESC LIMIT 1",[run]);
    await until("보냄",()=>outside.includes("b"+w.n)); const p=(await until("맡긴 뒤의 저장 지점",later)).checkpoint; assert.ok(p.seal.bytes>0); assert.equal(p.seal.ops,0,"결과를 모르는 동작의 앞까지만 확정한다");
    await until("긴 명령",async()=>lines(w.read("mac","log.txt")).length===1); await sleep(1_000); await w.cut("mac"); await w.expire(run); assert.equal(await takeOver(await leaseOf(run)),"started"); const end=await w.done(run); assert.equal(end.kind,"completed",JSON.stringify(end.payload));
    assert.equal(outside.filter(x=>x==="b"+w.n).length,1,"똑같이 시키든 옵션을 바꿔 시키든 한 번은 막는다"); assert.equal((w.read("central","막힘.txt")??"").match(/연결이 끊기/g)?.length,2); assert.equal(lines(w.read("central","log.txt")).at(-1),"끝"); await w.close();
  },
  "도는 도중 컴퓨터가 끊기면 마지막 저장 지점에서 중앙이 잇는다. 이미 보낸 것은 다시 보내지 않고, 돌아온 컴퓨터는 물러난다":async()=>{
    const w=await world("mac"), run=await w.say(["정리해 줘","실행:echo 하나 >> log.txt","실행:echo 둘 >> log.txt","실행:sleep 1","실행:"+send("a"+w.n)+" && echo 셋 >> log.txt","실행:sleep $LAG; echo 늦음 >> log.txt","실행:echo 끝 >> log.txt"].join("\n"));
    // 첫 지점 뒤로는 저장하지 못한다. 그래서 그다음에 보낸 것은 지점에 없다.
    await until("저장 지점",async()=>(await w.points(run)).some(p=>p.checkpoint.seal.bytes>0)); w.fail.save=true; await until("보냄",()=>outside.filter(x=>x==="a"+w.n).length===1); assert.equal((await w.points(run)).at(-1).checkpoint.seal.ops,0);
    await until("늦은 명령 시작",async()=>lines(w.read("mac","log.txt")).length===3); await sleep(1_300); const old=(await w.runs())[0], a=await place.runAttempt(run); assert.equal(await w.where(run),"mac");
    await w.cut("mac"); await takeOver(await leaseOf(run)); assert.equal(await lastTransfer(run),null,"임대가 남은 동안에는 이어받지 않는다");
    await w.expire(run); assert.equal(await takeOver(await leaseOf(run)),"started"); await until("중앙에서 이어짐",async()=>await w.stage(run)==="running" && await w.where(run)==="central");
    const now=await place.runAttempt(run); assert.equal(now.run,a.run); assert.equal(now.conversation,a.conversation); assert.notEqual(now.attempt,a.attempt);
    const end=await w.done(run); assert.equal(end.kind,"completed",JSON.stringify(end.payload)); assert.equal(outside.filter(x=>x==="a"+w.n).length,1,"두 번 보내지 않는다");
    const log=lines(w.read("central","log.txt")); assert.deepEqual([log[0],log.at(-1),log.filter(x=>x==="하나").length],["하나","끝",1]); assert.match(w.read("central","막힘.txt")??"",/연결이 끊기/,"확인하기 전에는 되풀이하지 못하게 막는다");
    // 원래 컴퓨터가 돌아왔다. 제 비밀은 이미 죽었고, 답을 들으면 끝낸다.
    w.online.mac=true; const p=w.procs.get(old); try { process.kill(-p.pid,"SIGCONT"); } catch {} await until("옛 판이 물러남",()=>p.exitCode!==null||p.signalCode); assert.ok(!lines(w.read("mac","log.txt")).includes("끝"));
    assert.equal(w.messenger.sent.filter(s=>s.event.runId===run&&s.event.kind==="completed").length,1,"답은 한 번이다"); await w.close();
  },
  "에이전트가 스스로 옮기기로 하면 그 턴을 마친 다음 같은 기록과 파일로 옮긴 자리에서 이어진다. 여섯 방향을 돌아도 같다":async()=>{
    const w=await world("mac",{everyMs:60_000}), run=await w.say("표를 고쳐 줘\n실행:echo 맥 >> path.txt"); await until("뜸",async()=>(await w.seat(run))?.session && (await w.points(run)).length); let first=(await place.runAttempt(run)).attempt;
    // 도는 작업 안에서 도구로 청한 이동이다. 그 작업의 세션과 실행을 함께 밝힌다. 격리하지 않은 다른 컴퓨터는 사람이 골라야 한다.
    const self=async to=>{ const s=await w.seat(run); return requestTransfer(s.session,run,undefined,{reason:"필요한 도구가 거기 있다",remaining:"남은 줄을 이어서 돌린다\n실행:echo "+to+" >> path.txt",tools:[],destination:w.at(to)}); };
    assert.equal((await self("pc")).status,"unavailable"); assert.equal((await self("central")).status,"reserved"); await until("중앙에서 이어짐",async()=>await w.stage(run)==="running" && await w.where(run)==="central"); assert.notEqual((await place.runAttempt(run)).attempt,first);
    // 나머지는 사람이 고른다. 도는 도중이면 도구가 끝난 사이에 멈추고 옮긴다.
    for (const to of ["pc","mac","pc","central","mac"]) { const from=await w.where(run); first=(await place.runAttempt(run)).attempt; await w.send("followup",{text:"더 해 줘\n실행:echo "+to+" >> path.txt\n실행:sleep 1.5; echo 뒤-"+to+" >> path.txt\n실행:echo 끝-"+to+" >> path.txt"},{targetRunId:run});
      await until("그 줄을 돌림",()=>lines(w.read(from,"path.txt")).includes(to)); assert.equal((await w.go(run,to)).status,"reserved",from+" → "+to); await until(from+" → "+to,async()=>await w.stage(run)==="running" && await w.where(run)===to).catch(async e=>{ throw Error(e.message+" "+JSON.stringify({move:await lastTransfer(run),seat:await w.seat(run),jobs:(await itemsPool.query("SELECT id,session_id,node_id,status,error,started_at,last_tick_at,now() FROM org_agent_job WHERE run_segment IN (SELECT id FROM org_agent_run_segment WHERE run_id=$1) ORDER BY id DESC LIMIT 3",[Number(run.slice(1))])).rows,alive:w.runs()})); }); assert.notEqual((await place.runAttempt(run)).attempt,first); assert.equal((await w.runs()).length,1,"한 곳에서만 돈다"); }
    const end=await w.done(run); assert.equal(end.kind,"completed",JSON.stringify(end.payload)); assert.deepEqual(lines(w.read("mac","path.txt")),["맥","central",...["pc","mac","pc","central","mac"].flatMap(x=>[x,"뒤-"+x,"끝-"+x])],"차례도 한 번씩도 그대로다");
    // 같은 대화에 이어서 맡긴 새 일은 파일이 있는 자리에서 한다.
    const next=await w.say("다음 일\n실행:cp path.txt copy.txt"); await w.done(next); assert.equal(await w.where(next),"mac"); assert.equal(lines(w.read("mac","copy.txt")).length,17); await w.close();
  },
  "쓰지 않아 꺼 둔 격리 실행을 고르면 켜서 옮기고, 켜지지 않으면 옮기지 않는다":async()=>{
    const w=await world("mac"), run=await w.say("해 줘\n실행:echo 맥 >> path.txt\n실행:sleep 1.5\n실행:echo 끝 >> path.txt"); await until("뜸",async()=>(await w.seat(run))?.session && lines(w.read("mac","path.txt")).length===1);
    await w.cut("pc",false); w.woken=[]; w.wakes=false; assert.equal((await w.go(run,"pc")).status,"unavailable"); assert.equal(await lastTransfer(run),null);
    w.wakes=true; assert.equal((await w.go(run,"pc")).status,"reserved"); await until("켜서 옮김",async()=>await w.stage(run)==="running" && await w.where(run)==="pc"); assert.deepEqual(w.woken.slice(0,2),["pc","pc"]);
    assert.equal((await w.done(run)).kind,"completed"); assert.deepEqual(lines(w.read("pc","path.txt")),["맥","끝"]); await w.close();
  },
  "에이전트가 청한 이동이 턴 도중 접히면 남은 일을 지금 자리에서 마친다":async()=>{
    const w=await world("mac"), run=await w.say("해 줘\n실행:echo 하나 >> path.txt\n실행:sleep 2"); await until("돎",()=>lines(w.read("mac","path.txt")).length===1); const s=await w.seat(run);
    assert.equal((await requestTransfer(s.session,run,undefined,{reason:"메모리가 더 필요하다",remaining:"남은 줄을 돌린다\n실행:echo 남은일 >> path.txt",tools:[],destination:w.at("central")})).status,"reserved");
    await sql("UPDATE org_execution_transfer SET payload=jsonb_set(payload,'{seat,expiresAt}','1') WHERE run_ref=$1",[run]); await until("접힘",async()=>{ await recoverTransfers(); return (await one(itemsPool,"SELECT stage FROM org_execution_transfer WHERE run_ref=$1",[run])).stage==="aborted"; });
    assert.equal((await w.done(run)).kind,"completed"); assert.equal(await w.where(run),"mac"); assert.deepEqual(lines(w.read("mac","path.txt")),["하나","남은일"]); await w.close();
  },
  "답을 기다리는 사이 컴퓨터가 꺼지면 답을 받은 다음 중앙에서 잇는다. 기다리는 동안 자리만 옮길 수도 있다":async()=>{
    const ask=async w=>{ const run=await w.say("고르고 이어 가\n실행:echo 앞 >> path.txt"); await until("돎",()=>lines(w.read("mac","path.txt")).length===1); const {waitId}=await w.rt.askChoice(run,{question:"어느 쪽?",options:[{id:"a",label:"가안"},{id:"b",label:"나안"}],multiple:false,allowText:false});
      await until("기다림",async()=>(await w.seat(run)).waiting); return [run,()=>w.send("choice",{waitId,optionIds:["a"]},{targetRunId:run})]; };
    const w=await world("mac",{giveUp:true}), [run,answer]=await ask(w); await w.cut("mac"); assert.equal(await takeOver(await leaseOf(run)),"idle","기다리는 동안에는 이어받을 일이 없다"); await answer();
    const end=await w.done(run); assert.equal(end.kind,"completed",JSON.stringify(end.payload)); assert.equal(await w.where(run),"central"); assert.deepEqual(lines(w.read("central","path.txt")),["앞"],"파일도 왔다"); await w.close();
    const v=await world("mac"), [other,reply]=await ask(v), before=v.mine().length;
    // 격리 실행의 번호를 단 노드의 실행도 옮길 수 있다. 도는 작업의 번호를 바꾸면 그 틈에 온 요청이 없는 컴퓨터를 찾아 작업이 실패하므로, 작업이 끝난 다음에 바꿔 본다.
    const {job,node}=await v.seat(other); await until("작업이 끝남",async()=>(await one(itemsPool,"SELECT ended_at FROM org_agent_job WHERE id=$1",[job])).ended_at); await sql("UPDATE org_agent_job SET node_id='guest-0123456789abcdef' WHERE id=$1",[job]);
    const g=await place.runAttempt(other); assert.equal(g.place.id,"guest-0123456789abcdef"); assert.ok((await v.driver.seats(g)).length>0); assert.equal(await v.driver.allowed(g,{...g,place:v.at("central")},{}),true); await sql("UPDATE org_agent_job SET node_id=$2 WHERE id=$1",[job,node]);
    assert.equal((await v.go(other,"pc")).status,"reserved"); await until("자리만 옮김",async()=>await v.stage(other)==="running"); assert.equal(v.mine().length,before,"할 일이 없으면 띄우지 않는다"); assert.ok((await v.seat(other)).waiting);
    await reply(); assert.equal((await v.done(other)).kind,"completed"); assert.equal(await v.where(other),"pc"); assert.deepEqual(lines(v.read("pc","path.txt")),["앞"]); await v.close();
  },
  "정해 둔 컴퓨터가 처음부터 꺼져 있으면 중앙에서 하고, 돌아온 다음에 맡긴 일은 중앙에서 한 것을 받아 다시 거기서 한다":async()=>{
    const w=await world("mac",{giveUp:true}); w.online.mac=false; const run=await w.say("해 줘\n실행:echo 하나 >> path.txt"), end=await w.done(run); assert.equal(end.kind,"completed",JSON.stringify(end.payload)); assert.equal(await w.where(run),"central");
    w.online.mac=true; const next=await w.say("더\n실행:echo 둘 >> path.txt"); await w.done(next); assert.equal(await w.where(next),"mac"); assert.deepEqual([...new Set(lines(w.read("mac","path.txt")))].sort(),["둘","하나"]); await w.close();
  },

  "사람이 고른 자리는 그 사람이 같은 대화에서 맡긴 다음 일만 따라간다. 남이 맡긴 일의 셸이 남의 컴퓨터에서 돌지 않는다":async()=>{
    const w=await world("mac"), run=await w.say("해 줘\n실행:echo 하나 >> path.txt\n실행:sleep 1.5; echo 둘 >> path.txt"), id=Number(run.slice(1)); await until("돎",()=>lines(w.read("mac","path.txt")).length===1); await w.go(run,"pc"); await w.done(run); assert.equal(await w.where(run),"pc");
    const {conversation_id,requester_member:me}=await one(itemsPool,"SELECT conversation_id,requester_member FROM org_agent_run WHERE id=$1",[id]), next=(who,work=null)=>place.nextPlace(itemsPool,{id:id+1e9,conversation_id:Number(conversation_id),requester_member:who,work}), pc=w.id("pc");
    const own=async(o,shared=false)=>{ await sql("DELETE FROM org_node WHERE id=$1",[pc]); await sql("INSERT INTO org_node(id,name,owner_member,shared) VALUES ($1,'시험',$2,$3)",[pc,o,shared]); };
    await own(me); assert.deepEqual(await next(me),{node:pc}); assert.equal(await next("다른 사람"),null,"주인이 맡긴 일이 아니다"); assert.equal(await next(null),null); assert.equal(await next(me,{title:"정해 둔 업무"}),null,"정해 둔 업무는 정해 둔 컴퓨터를 찾는다");
    // 끊겨서 간 자리는 그 실행만의 자리다. 사람이 고른 자리에서 열렸거나 노드로 되돌아간 것이면 따라간다. 고른 자리가 받지 못해 돌린 것은 고른 자리가 아니다.
    const by=(await lastTransfer(run)).id, kept=(await one(itemsPool,"SELECT payload FROM org_execution_transfer WHERE move_id=$1",[by])).payload, went=async(request,more={})=>{ const {chosen:_c,...rest}=kept.request; await sql("UPDATE org_execution_transfer SET payload=$2::jsonb WHERE move_id=$1",[by,JSON.stringify({...kept,lost:{at:1,leaseUntil:1,confirmed:1},...more,request:{...rest,...request}})]); return next(me); };
    assert.deepEqual([await went({chosen:true}),await went({back:true}),await went({}),await went({chosen:true},{redirected:"앞"}),await went({chosen:true,back:true},{redirected:"앞"}),await went({chosen:true,wanted:{kind:"node",id:pc}},{redirected:"앞"})],[{node:pc},{node:pc},null,null,{node:pc},{node:pc}]); await sql("UPDATE org_execution_transfer SET payload=$2::jsonb WHERE move_id=$1",[by,JSON.stringify(kept)]);
    await own("다른 사람"); assert.equal(await next(me),null); await own("다른 사람",true); assert.deepEqual(await next(me),{node:pc},"함께 쓰는 컴퓨터는 누구나 따라간다"); await sql("DELETE FROM org_node WHERE id=$1",[pc]); await w.close();
  },
  "답을 기다리는 동안 자리만 옮긴 실행도 그 컴퓨터가 꺼지면 중앙에서 잇는다. 기다리는 동안 다시 옮길 수도 있다":async()=>{
    const ask=async w=>{ const run=await w.say("고르고 이어 가\n실행:echo 앞 >> path.txt"); await until("돎",()=>lines(w.read("mac","path.txt")).length===1); const {waitId}=await w.rt.askChoice(run,{question:"어느 쪽?",options:[{id:"a",label:"가안"},{id:"b",label:"나안"}],multiple:false,allowText:false});
      await until("기다림",async()=>(await w.seat(run)).waiting); return [run,()=>w.send("choice",{waitId,optionIds:["a"]},{targetRunId:run})]; }, moved=(w,run,to)=>until(to+"로 옮김",async()=>{ const a=await place.runAttempt(run); return a.place.id===(w.id(to)??undefined) && await w.stage(run)==="running"; });
    const w=await world("mac",{giveUp:true}), [run,answer]=await ask(w); await w.go(run,"pc"); await moved(w,run,"pc"); await w.cut("pc"); await answer(); assert.equal((await w.done(run)).kind,"completed"); assert.equal(await w.where(run),"central"); assert.deepEqual(lines(w.read("central","path.txt")),["앞"]); await w.close();
    const v=await world("mac"), [other,reply]=await ask(v), n=v.mine().length; await v.go(other,"central"); await moved(v,other,"central"); assert.equal((await v.go(other,"pc")).status,"reserved"); await moved(v,other,"pc"); assert.equal(v.mine().length,n,"할 일이 없으면 띄우지 않는다"); await reply(); assert.equal((await v.done(other)).kind,"completed"); assert.equal(await v.where(other),"pc"); assert.deepEqual(lines(v.read("pc","path.txt")),["앞"]); await v.close();
    // 답하기 전에 사람이 중앙을 고른다. 옮겨 간 자리에서 돈 적이 없으면 넘겨받은 지점에서, 돈 적이 있으면 저장 지점에서 잇는다.
    const u=await world("mac"), [last,say]=await ask(u); await u.go(last,"pc"); await moved(u,last,"pc"); await u.cut("pc"); assert.equal(await u.deps.guard.recover(last),"started"); await moved(u,last,"central"); await say(); assert.equal((await u.done(last)).kind,"completed"); assert.equal(await u.where(last),"central"); assert.deepEqual(lines(u.read("central","path.txt")),["앞"]); await u.close();
  },
  "옮기는 사이 온 말은 처음 고른 자리가 실패해도 다음 자리에서 처리한다. 도착할 때 다른 확인이 돌고 있어도, 옮기는 사이 그 자리를 못 쓰게 돼도 끝까지 간다":async()=>{
    const job="해 줘\n실행:echo 하나 >> path.txt\n실행:sleep 1.5; echo 둘 >> path.txt";
    const w=await world("mac"), run=await w.say(job); await until("돎",()=>lines(w.read("mac","path.txt")).length===1); const old=(await w.seat(run)).session; w.fail.pull="pc"; await w.go(run,"pc"); await until("떠남",async()=>await w.stage(run)==="starting"); await w.send("followup",{text:"하나 더\n실행:echo 넷 >> path.txt"},{targetRunId:run});
    assert.equal(await saves.leaveAtEnd(old,{ok:true,cut:true,tried:false,result:null}),"moved","다시 온 보고에 옮기지 못했다고 답하지 않는다"); await until("받지 못함",async()=>await one(itemsPool,"SELECT 1 FROM org_agent_job WHERE status='failed' AND run_segment IN (SELECT id FROM org_agent_run_segment WHERE run_id=$1)",[Number(run.slice(1))]));
    await stuck(run); assert.equal((await w.done(run)).kind,"completed"); assert.equal(await w.where(run),"central"); assert.deepEqual(lines(w.read("central","path.txt")).sort(),["넷","둘","하나"].sort()); assert.ok(!(await itemsPool.query("SELECT text FROM org_agent_run_input WHERE run_id=$1",[Number(run.slice(1))])).rows.some(r=>/옮기지 못해/.test(r.text))); await w.close();
    const v=await world("mac"), slow=await v.say(job); await until("돎",()=>lines(v.read("mac","path.txt")).length===1); const start=v.driver.start; v.driver.start=async(m,p)=>{ const r=await start(m,p); await sleep(1_500); return r; }; await v.go(slow,"pc"); assert.equal((await v.done(slow)).kind,"completed"); assert.equal(await v.where(slow),"pc"); assert.deepEqual(lines(v.read("pc","path.txt")),["하나","둘"]); await v.close();
    const u=await world("mac"), shut=await u.say(job); await until("돎",()=>lines(u.read("mac","path.txt")).length===1); u.slowPull=1_200; await u.go(shut,"pc"); await until("떠남",async()=>await u.stage(shut)==="starting"); u.deny="pc"; await sleep(2_500); await stuck(shut); assert.equal((await u.done(shut)).kind,"completed"); assert.equal(await u.where(shut),"central"); assert.deepEqual(lines(u.read("central","path.txt")),["하나","둘"]); await u.close();
  },
  "다시 띄우려던 쪽이 늦게 깨어나도, 그 사이 다른 자리로 돌린 실행을 밀어내지 않는다":async()=>{
    const w=await world("mac"), run=await w.say("해 줘\n실행:echo 하나 >> path.txt\n실행:sleep 1.5; echo 둘 >> path.txt"); await until("돎",()=>lines(w.read("mac","path.txt")).length===1);
    // 고른 자리가 파일을 받지 못했다. 거기서 다시 띄우려는 순간 멈춰 두고, 다른 확인이 그 이동을 접어 중앙으로 돌린다.
    const start=w.driver.start; let wake, tries=0; const asleep=new Promise(ok=>{ wake=ok; }); w.driver.start=async(m,p)=>{ if (m.to.place.id===w.id("pc") && ++tries===2) await asleep; return start(m,p); };
    w.fail.pull="pc"; await w.go(run,"pc"); await until("다시 띄우려 함",()=>tries===2); const old=await lastTransfer(run), book=transfers(transferJournal(),backend), next=await book.redirect(old.id,"race-"+w.n+"-"+process.pid,"race-to-"+w.n+"-"+process.pid,{kind:"central"}); assert.equal(next?.stage,"stopped",JSON.stringify(next));
    void book.advance(next.id); await until("중앙에서 띄움",async()=>await one(itemsPool,"SELECT 1 FROM org_agent_run_segment WHERE run_id=$1 AND moved->>'attempt'=$2 AND exec_ref IS NOT NULL",[Number(run.slice(1)),next.to.attempt])); wake(); await sleep(300); void recoverTransfers();
    const end=await w.done(run); assert.equal(end.kind,"completed",JSON.stringify(end.payload)); assert.equal(await w.where(run),"central"); assert.deepEqual(lines(w.read("central","path.txt")),["하나","둘"]);
    const made=(await itemsPool.query("SELECT moved->>'attempt' AS a FROM org_agent_run_segment WHERE run_id=$1 ORDER BY n",[Number(run.slice(1))])).rows.map(r=>r.a===next.to.attempt ? "중앙" : r.a===old.to.attempt ? "윈도우" : "맥"); assert.deepEqual(made,["맥","윈도우","중앙"],"접은 자리에 다시 띄우지 않는다"); await w.close();
  },
  "하네스가 받았어도 저장한 대화에 없는 말은 읽은 것으로 세지 않는다":async()=>{
    const w=await world("mac",{everyMs:60_000}), run=await w.say("해 줘\n실행:echo 하나 >> path.txt\n실행:sleep 3; echo 둘 >> path.txt"); await until("돎",()=>lines(w.read("mac","path.txt")).length===1); await w.send("followup",{text:"하나 더"},{targetRunId:run}); const s=await w.seat(run), rows=async()=>(await itemsPool.query("SELECT id,sent_at FROM org_agent_run_input WHERE run_id=$1 ORDER BY id",[Number(run.slice(1))])).rows; await until("건넴",async()=>(await rows())[0]?.sent_at);
    await store2.markRead(itemsPool,s.id,s.segment,[Number((await rows())[0].id)]); const p=(await w.points(run)).at(-1).checkpoint, id="0a1b2c3d-0000-4000-8000-0000000000cd", gz=gzipSync(JSON.stringify({v:1,cfg:"/x",files:[]})), read=async list=>{ assert.ok(await saves.savePoint(s.session,{conversation:id,files:p.files,read:list,last:false},gz,40,w.deps)); return (await w.points(run)).at(-1).checkpoint.seal.read; };
    assert.deepEqual(await read([]),[]); assert.deepEqual(await read([Number((await rows())[0].id)]),[Number((await rows())[0].id)]); await w.done(run); await w.close();
  },
  "고른 자리가 파일을 받지 못하면 중앙에서, 저장하지 못하면 그 자리에서 이어 간다":async()=>{
    const job="해 줘\n실행:echo 하나 >> path.txt\n실행:sleep 1.5; echo 둘 >> path.txt\n실행:echo 셋 >> path.txt";
    const w=await world("mac"), run=await w.say(job); w.fail.pull="pc"; await until("돎",()=>lines(w.read("mac","path.txt")).length===1); await w.go(run,"pc"); await until("받지 못함",async()=>(await lastTransfer(run))?.stage==="starting" && await one(itemsPool,"SELECT 1 FROM org_agent_job WHERE status='failed' AND run_segment IN (SELECT id FROM org_agent_run_segment WHERE run_id=$1)",[Number(run.slice(1))]));
    await stuck(run); const end=await w.done(run); assert.equal(end.kind,"completed",JSON.stringify(end.payload)); assert.equal(await w.where(run),"central"); assert.deepEqual(lines(w.read("central","path.txt")),["하나","둘","셋"]); assert.ok(!lines(w.read("pc","path.txt")).includes("셋")); await w.close();
    const v=await world("mac"), same=await v.say(job); await until("돎",()=>lines(v.read("mac","path.txt")).length===1); v.fail.save=true; const s=await v.seat(same); assert.equal((await requestTransfer(s.session,same,undefined,{reason:"도구",remaining:"남은 것",tools:[],destination:v.at("central")})).status,"reserved");
    const done=await v.done(same); assert.equal(done.kind,"completed",JSON.stringify(done.payload)); assert.equal(await v.where(same),"mac"); assert.notEqual(await v.stage(same),"running"); assert.deepEqual(lines(v.read("mac","path.txt")),["하나","둘","셋"]); await v.close();
    const u=await world("mac"), root=await u.say("해 줘\n실행:git init -q .; echo 하나 >> path.txt\n실행:sleep 1.5; echo 둘 >> path.txt\n실행:sleep 1.5; echo 셋 >> path.txt"); await until("돎",()=>lines(u.read("mac","path.txt")).length===1); await u.go(root,"pc");
    await until("까닭을 보임",async()=>(await placeStatus(root,null))?.failed?.detail.code==="root-repo"); assert.equal((await u.done(root)).kind,"completed"); assert.deepEqual(lines(u.read("mac","path.txt")),["하나","둘","셋"]); assert.match((await itemsPool.query("SELECT text FROM org_agent_run_input WHERE run_id=$1",[Number(root.slice(1))])).rows.map(r=>r.text).join(),/작업 폴더 자체가 git 저장소/); await u.close();
  },
  "말을 막 받은 실행은 그 말이 기록에 적힌 다음에 떠난다. 받는 쪽이 인계 도중 끊기면 거기 남은 판을 기다리지 않고 중앙에서 잇는다":async()=>{
    const w=await world("mac"), run=await w.say("해 줘\n실행:echo 하나 >> path.txt"); await until("뜸",async()=>(await w.seat(run))?.session && (await w.points(run)).length); await w.go(run,"pc"); assert.equal((await w.done(run)).kind,"completed"); assert.equal(await w.where(run),"pc"); assert.deepEqual(lines(w.read("pc","path.txt")),["하나"]); await w.close();
    const v=await world("mac"), other=await v.say("해 줘\n실행:echo 하나 >> path.txt\n실행:sleep 1.5; echo 둘 >> path.txt"); await until("돎",()=>lines(v.read("mac","path.txt")).length===1); v.fail.pull="pc"; await v.go(other,"pc"); await until("떠남",async()=>await v.stage(other)==="starting"); await v.cut("pc");
    await stuck(other); assert.equal((await v.done(other)).kind,"completed"); assert.equal(await v.where(other),"central"); assert.deepEqual(lines(v.read("central","path.txt")),["하나","둘"]); await v.close();
  },
  "옮기기로 했다가 그만두고 다시 고를 수 있다. 옮기기로 한 채 끊기면 고른 자리에서 잇는다":async()=>{
    const job="해 줘\n실행:echo 하나 >> path.txt\n실행:sleep 1.5; echo 둘 >> path.txt\n실행:sleep 3; echo 셋 >> path.txt", w=await world("mac",{think:1200}), run=await w.say(job); await until("돎",()=>lines(w.read("mac","path.txt")).length===1);
    assert.equal((await w.go(run,"central")).status,"reserved"); assert.equal(await cancelTransfer(run,null),"cancelled"); assert.equal((await w.go(run,"pc")).status,"reserved","그만둔 다음에도 다시 고를 수 있다"); assert.equal((await w.done(run)).kind,"completed"); assert.equal(await w.where(run),"pc"); assert.deepEqual(lines(w.read("pc","path.txt")),["하나","둘","셋"]); await w.close();
    const v=await world("mac"), other=await v.say(job); await until("지점",async()=>lines(v.read("mac","path.txt")).length===2 && (await v.points(other)).some(p=>p.checkpoint.seal.bytes>0)); assert.equal((await v.go(other,"pc")).status,"reserved"); await v.cut("mac"); await v.expire(other); assert.equal(await takeOver(await leaseOf(other)),"started");
    assert.equal((await v.done(other)).kind,"completed"); assert.equal(await v.where(other),"pc"); assert.deepEqual([...new Set(lines(v.read("pc","path.txt")))],["하나","둘","셋"]); await v.close();
  },
  "답을 기다리는 동안 골랐는데 아직 저장한 것이 없으면, 답을 받아 그 자리에서 한 번 더 돌고 떠난다":async()=>{
    const w=await world("mac"), run=await w.say("고르고 이어 가\n실행:echo 앞 >> path.txt"); await until("돎",()=>lines(w.read("mac","path.txt")).length===1); w.fail.save=true; const {waitId}=await w.rt.askChoice(run,{question:"어느 쪽?",options:[{id:"a",label:"가안"},{id:"b",label:"나안"}],multiple:false,allowText:false});
    await until("기다림",async()=>(await w.seat(run)).waiting); assert.equal((await w.go(run,"pc")).status,"reserved"); await until("저장한 것이 없다",async()=>(await moveNote((await lastTransfer(run)).id))?.held?.code==="unsaved"); delete w.fail.save;
    await w.send("choice",{waitId,optionIds:["a"]},{targetRunId:run}); assert.equal((await w.done(run)).kind,"completed"); await until("옮김",async()=>await w.stage(run)!=="reserved"); assert.deepEqual(lines(w.read(await w.where(run),"path.txt")),["앞"]); await w.close();
  },
  "하네스를 띄우기 직전에 끊기면 그 컴퓨터는 띄우지 않고, 중앙이 처음부터 한다. 임대를 맡겼다는 답을 잃어도 같다":async()=>{
    const job="해 줘\n실행:echo 하나 >> path.txt\n실행:echo 둘 >> path.txt";
    for (const how of ["lost","observe","app","first"]) { // first는 첫 지점을 두기 전에 끊긴 것이다
      const w=await world("mac"); w.fail.ask=how==="lost" ? how : "observe"; const run=await w.say(job); await until("시작 직전",async()=>how==="lost" ? !w.online.mac : (await leaseOf(run))?.state.asked); if (how!=="lost") { await sleep(1_500); assert.equal(w.read("mac","path.txt"),null,"답을 듣기 전에는 띄우지 않는다"); }
      const old=(await w.runs())[0]; assert.equal((await leaseOf(run)).state.preparing,true); if (how==="first") await sql("DELETE FROM org_execution_confirm WHERE run_ref=$1",[run]); if (how==="observe"||how==="first") await w.cut("mac",false); if (how!=="app") await w.lost(run); // 앱만 꺼진 컴퓨터의 판은 계속 묻는다. 임대만큼 기다린 다음 중앙이 잇는다.
      else await sql("UPDATE org_execution_lease SET state=jsonb_set(state,'{asked}',to_jsonb((state->>'asked')::float8-61000)) WHERE run_ref=$1",[run]); const end=await w.done(run); assert.equal(end.kind,"completed",JSON.stringify(end.payload)); assert.equal(await w.where(run),"central"); assert.deepEqual(lines(w.read("central","path.txt")),["하나","둘"]);
      // 돌아온 컴퓨터의 판은 답을 듣고 물러난다. 하네스를 띄운 적이 없다.
      delete w.fail.ask; w.online.mac=true; const p=w.procs.get(old); try { process.kill(-p.pid,"SIGCONT"); } catch {} await until("옛 판이 물러남",()=>p.exitCode!==null||p.signalCode); assert.equal(w.read("mac","path.txt"),null); await w.close();
    }
  },
  "옮겨 온 자리에서 하네스를 띄우기 직전에 끊겨도 앞 자리의 지점에서 잇는다":async()=>{
    const w=await world("mac"), run=await w.say("해 줘\n실행:echo 하나 >> path.txt\n실행:sleep 1.5; echo 둘 >> path.txt\n실행:echo 셋 >> path.txt"); await until("돎",()=>lines(w.read("mac","path.txt")).length===1); w.fail.ask="observe"; await w.go(run,"pc");
    await until("도착",async()=>await w.stage(run)==="running" && await w.where(run)==="pc"); await until("시작 직전",async()=>(await leaseOf(run))?.state.preparing===true); await sleep(1_000); assert.ok(!lines(w.read("pc","path.txt")).includes("둘")||lines(w.read("mac","path.txt")).includes("둘")); await w.cut("pc",false); await w.lost(run);
    const end=await w.done(run); assert.equal(end.kind,"completed",JSON.stringify(end.payload)); assert.equal(await w.where(run),"central"); assert.deepEqual(lines(w.read("central","path.txt")),["하나","둘","셋"]); assert.ok(!lines(w.read("pc","path.txt")).includes("셋")); await w.close();
  },
  "옮기는 도중 온 말은 새 자리에서 한 번 처리하고, 멈추라고 하면 두 곳 모두 멈춘다":async()=>{
    const job="해 줘\n실행:echo 하나 >> path.txt\n실행:sleep 1.5; echo 둘 >> path.txt\n실행:echo 셋 >> path.txt", w=await world("mac"), run=await w.say(job); await until("돎",()=>lines(w.read("mac","path.txt")).length===1);
    await w.go(run,"pc"); await until("떠남",async()=>await w.stage(run)==="starting"); await w.send("followup",{text:"하나 더\n실행:echo 넷 >> path.txt"},{targetRunId:run}); assert.equal((await w.done(run)).kind,"completed"); assert.equal(await w.where(run),"pc"); assert.deepEqual(lines(w.read("pc","path.txt")).sort(),["넷","둘","셋","하나"].sort()); await w.close();
    const v=await world("mac"), other=await v.say(job); await until("돎",()=>lines(v.read("mac","path.txt")).length===1); v.fail.pull="pc"; await v.go(other,"pc"); await until("떠남",async()=>await v.stage(other)==="starting"); await v.send("cancel",{},{targetRunId:other});
    assert.equal((await v.done(other)).kind,"cancelled"); await until("이동도 접음",async()=>await v.stage(other)==="aborted"); await until("모두 멈춤",async()=>!(await v.runs()).length); await v.close();
    const u=await world("mac"), third=await u.say("해 줘\n실행:echo 하나 >> path.txt\n실행:sleep $LAG"); await until("돎",()=>lines(u.read("mac","path.txt")).length===1); await u.go(third,"pc"); await u.send("cancel",{},{targetRunId:third}); assert.equal((await u.done(third)).kind,"cancelled"); await recoverTransfers(); assert.equal(await u.stage(third),undefined,"끝난 실행의 예약은 남지 않는다"); await u.close();
  },
  "옮기는 도중 서버가 다시 떠도 정비가 끝까지 잇는다. 중앙이 이을 수 없는 실행은 끊겨도 멈추지 않지만 사람은 옮길 수 있다":async()=>{
    const w=await world("mac"), run=await w.say("해 줘\n실행:echo 하나 >> path.txt\n실행:sleep 1.5; echo 둘 >> path.txt\n실행:echo 셋 >> path.txt"); w.unguarded=true; await until("돎",()=>lines(w.read("mac","path.txt")).length===1); w.fail.pull="central"; await w.go(run,"central"); await until("떠남",async()=>await w.stage(run)==="starting");
    delete w.fail.pull; await w.rt.sweep(); assert.equal((await w.done(run)).kind,"completed"); assert.equal(await w.where(run),"central"); assert.deepEqual(lines(w.read("central","path.txt")),["하나","둘","셋"]); await w.close();
    const v=await world("mac"); v.unguarded=true; const other=await v.say("해 줘\n실행:echo 하나 >> path.txt\n실행:sleep 1.5; echo 둘 >> path.txt"); await until("돎",()=>lines(v.read("mac","path.txt")).length===1); assert.equal(await leaseOf(other),null); assert.equal((await v.points(other)).length,0);
    await v.go(other,"pc"); assert.equal((await v.done(other)).kind,"completed"); assert.equal(await v.where(other),"pc"); assert.deepEqual(lines(v.read("pc","path.txt")),["하나","둘"]); await v.close();
  },
  "한 에이전트의 두 대화가 서로 다른 자리에서 같은 폴더를 써도 앞서 바뀐 것을 받고 시작한다":async()=>{
    const w=await world("mac"); w.setup.home="own"; const file="공용-"+w.n+".txt", run=await w.say("해 줘\n실행:echo 맥 >> "+file); await w.done(run);
    const other=await w.say("해 줘\n실행:echo 가운데 >> 다른.txt\n실행:sleep 1.5; echo 옮긴뒤 >> "+file+"\n실행:echo 끝 >> "+file,{conversationKey:"other-"+w.n}); await until("돎",()=>lines(w.read("mac","다른.txt")).length>=1); await w.go(other,"pc"); assert.equal((await w.done(other)).kind,"completed"); assert.equal(await w.where(other),"pc");
    const back=await w.say("해 줘\n실행:cp "+file+" 받음.txt"); await w.done(back); assert.equal(await w.where(back),"mac"); assert.deepEqual(lines(w.read("mac","받음.txt")).sort(),["끝","맥","옮긴뒤"].sort()); await w.close();
  },
  "작업마다 빈 폴더를 주는 중앙이 두 실행을 함께 이어받아도, 돌아온 컴퓨터가 겹쳤다고 잘못 보지 않는다":async()=>{
    const w=await world("mac",{temp:true}), git="git -c user.name=t -c user.email=t@example.invalid"; w.setup.home="own"; const seed=await w.say(`해 줘\n실행:git init -q repo; cd repo; echo 처음 > a.txt; ${git} add -A; ${git} commit -qm 첫\n실행:echo 처음 > 함께.txt`); await w.done(seed);
    const ask=k=>w.say(`해 줘\n실행:echo ${k} >> ${k}.txt\n실행:sleep $LAG; echo 이어서 >> ${k}.txt`,{conversationKey:k+w.n}), runs=[await ask("하나"),await ask("둘")];
    await until("둘 다 돎",()=>["하나","둘"].every(k=>lines(w.read("mac",k+".txt")).length===1)); await until("둘 다 지점",async()=>(await Promise.all(runs.map(r=>w.points(r)))).every(p=>p.some(x=>x.checkpoint.seal.bytes>0)));
    await w.cut("mac"); for (const r of runs) await w.expire(r); await Promise.all(runs.map(async r=>assert.equal(await takeOver(await leaseOf(r)),"started"))); for (const r of runs) assert.equal((await w.done(r)).kind,"completed"); assert.ok((await Promise.all(runs.map(r=>w.where(r)))).every(x=>x==="central"));
    w.online.mac=true; for (const [,p] of w.mine()) try { process.kill(-p.pid,"SIGCONT"); } catch {} const back=await w.say("해 줘\n실행:echo 돌아옴 >> repo/a.txt",{conversationKey:"back"+w.n}); await w.done(back); assert.equal(await w.where(back),"mac");
    const at=w.folder("mac").find(d=>existsSync(join(d,"repo"))); const walk=d=>readdirSync(d,{withFileTypes:true}).flatMap(x=>x.name===".git"?[]:x.isDirectory()?walk(join(d,x.name)):[join(d,x.name).slice(at.length+1)+"="+JSON.stringify(readFileSync(join(d,x.name),"utf8").slice(0,60))]); assert.deepEqual(readdirSync(at).filter(f=>f.startsWith("이어받은")).flatMap(f=>walk(join(at,f))),[],"겹치지 않았다. 지금: "+walk(at).join(" ")); assert.deepEqual(lines(w.read("mac","repo/a.txt")),["처음","돌아옴"]); for (const k of ["하나","둘"]) assert.deepEqual(lines(w.read("mac",k+".txt")),[k,"이어서"],"중앙의 두 폴더에서 한 것이 모두 왔다"); await w.close();
  },
};
const only=process.argv[2]; let failed=0;
try {
  await Promise.all(Object.entries(T).filter(([name])=>!only || name.includes(only)).map(async([name,run])=>{ const t=Date.now(); try { await run(); console.log("ok "+name+` (${((Date.now()-t)/1000).toFixed(1)}초)`); } catch (e) { failed++; console.error("not ok "+name+"\n "+(e.stack??e)); if (process.env.SHOW) { const walk=d=>readdirSync(d,{withFileTypes:true}).flatMap(x=>x.isDirectory()?walk(join(d,x.name)):[join(d,x.name)]); for (const f of walk(work)) console.error(f.slice(work.length),/\.(txt|err)$/.test(f) ? JSON.stringify(readFileSync(f,"utf8").slice(0,300)) : ""); console.error(JSON.stringify((await itemsPool.query("SELECT id,status,error,result,session_id,steps FROM org_agent_job ORDER BY id DESC LIMIT 2")).rows).slice(0,1500)); } } }));
} finally {
  if (process.env.KEEP) process.exit(failed ? 1 : 0);
  const c="SELECT id FROM org_agent_conversation WHERE installation_id LIKE 'pgm-%'", r=`SELECT id FROM org_agent_run WHERE conversation_id IN (${c})`, refs=`(SELECT 'r'||id FROM org_agent_run WHERE conversation_id IN (${c}))`;
  for (const t of ["org_execution_transfer","org_execution_lease","org_execution_confirm","org_execution_files","org_execution_effect"]) await sql(`DELETE FROM ${t} WHERE run_ref IN ${refs}`);
  await sql("DELETE FROM org_execution_folder WHERE folder LIKE 'agents/%'"); await sql("DELETE FROM org_agent_job WHERE run_segment IN (SELECT id FROM org_agent_run_segment WHERE run_id IN ("+r+"))"); await sql(`DELETE FROM org_agent_event WHERE conversation_id IN (${c})`);
  for (const t of ["org_agent_wait","org_agent_run_input","org_agent_run_segment"]) await sql(`DELETE FROM ${t} WHERE run_id IN (${r})`); await sql(`DELETE FROM org_agent_run WHERE conversation_id IN (${c})`); await sql("DELETE FROM org_agent_conversation WHERE installation_id LIKE 'pgm-%'"); await sql("DELETE FROM org_agent_inbound WHERE installation_id LIKE 'pgm-%'");
  await itemsPool.end(); sink.close(); rmSync(work,{recursive:true,force:true,maxRetries:5});
}
process.exit(failed ? 1 : 0);
