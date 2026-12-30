// #6704. 사람 세션을 옮기고 이어받는 전 과정. 컴퓨터만 모의하고 장부·임대·대화 기록·파일 저장·입력함은 실제 DB를 쓴다.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { itemsPool, one, q } from "../../dist/db/client.js";
import { boxDriver, NO_FILES } from "../../dist/agent-runtime/box-driver.js";
import { portableTransferBackend } from "../../dist/agent-runtime/portable-transfer.js";
import { transfers } from "../../dist/agent-runtime/turn-transfer.js";
import { sha256, versionOf } from "../../dist/agent-runtime/transfer-artifacts.js";
import { bindTransferBackend, cancelTransfer, placeStatus, moveBeside, recoverTransfers, requestRespec, requestTransfer, takeOver, transferAtBoundary } from "../../dist/agent-runtime/transfer-control.js";
import { attemptCanWrite, askedSessionEffect, beginSessionEffect, closeTurnEffects, departures, endSessionEffect, holdPick, inputClosed, lastTransfer, moveNote, movedRuns, replayedEffects, transferJournal } from "../../dist/agent-runtime/turn-transfer-store.js";
import { grantLease, lastConfirmed, leaseOf, noteLease, observedPhaseAt, overdueLeases, renewLeases } from "../../dist/agent-runtime/execution-lease.js";
import { beginFiles, blobFor, filesMerged, filesPlaced, issueTicket, localFiles, manifestFor, openTicket, putBlob, saveManifest } from "../../dist/agent-runtime/transfer-files.js";
import { currentWorkspaceId } from "../../dist/agent-runtime/ports.js";
import { appendSessionLog, purgeSessionLog, readSessionLog, sessionLogWatermark } from "../../dist/v6/session-log-store.js";
import { sideDigest } from "../../dist/node/seat-files.js";
import { seatCall } from "../../dist/agent-runtime/execution-target.js";

if (!process.env.ITEMS_DATABASE_URL) throw Error("ITEMS_DATABASE_URL 필요");
const sql=(s,p=[])=>itemsPool.query(s,p);
const made=[], project=990_706;
const line=(conv,type,content)=>Buffer.from(JSON.stringify({type,sessionId:conv,message:{content}})+"\n");
const turn=(conv,ask,say)=>Buffer.concat([line(conv,"user",ask),line(conv,"assistant",[{type:"text",text:say}])]);
const use=(conv,id)=>line(conv,"assistant",[{type:"tool_use",id,name:"Bash",input:{}}]), used=(conv,id)=>line(conv,"user",[{type:"tool_result",tool_use_id:id,content:"끝"}]);
/** 방금 끝난 도구들. 9초까지 다음 도구를 붙들어 둔다. */
const pause=(...calls)=>({calls:new Set(calls),until:Date.now()+9_000});

// 컴퓨터 하나. 세션마다 원문과 상태를 갖고, 프로젝트 폴더 하나를 갖는다. fail에 적은 연산은 그대로 던지거나 바꿔 답한다.
class Computer {
  constructor(place,name) { Object.assign(this,{place,name,mark:randomUUID(),online:true,sessions:new Map(),homes:new Map(),retired:new Set(),disk:new Map(),fail:{},log:[],stages:new Map(),seats:new Map(),full:false}); }
  /** 노드는 기록을 끈 표식을 보았다고 함께 답한다. old면 볼 줄 모르는 옛 판이다. */
  sees() { return this.place.kind==="node" && !this.old ? {marked:false} : {}; }
  digest() { return versionOf([...this.disk].sort()); }
  alive(id) { return this.sessions.get(id); }
  /** 턴이 끝나면 기록 훅이 대화를 올린다. off면 사람이 이 컴퓨터에서 이 세션의 기록을 껐다. 중앙은 그것을 모른다. */
  async hook(a,text) {
    const key=this.place.id??"", have=this.off || !text ? Infinity : await sessionLogWatermark(key,a.conversation);
    for (let at=have;at<text?.length;at+=8<<20) await appendSessionLog({nodeId:key,sessionId:a.conversation,atOffset:at,data:text.subarray(at,at+(8<<20)),harness:"claude",owner:a.owner});
  }
  type(id,data) { const s=this.sessions.get(id); assert.ok(s && !s.frozen && !s.lost,"멈춘 세션은 쓰지 못한다"); s.text=Buffer.concat([s.text,data]); this.homes.set(id,s.text); }
  call=async(op,a={})=>{
    if (!this.online) throw Object.assign(Error("node-offline"),{sent:false});
    this.log.push(op);
    if (this.fail[op]) { const f=this.fail[op]; const v=await f(a,()=>this.run(op,a)); if (v!==undefined) return v; }
    return this.run(op,a);
  };
  async run(op,a) {
    const s=this.sessions.get(a.session), at=Date.now();
    switch (op) {
      case "prepareTransfer":
        if (a.upto) { const t=this.whole ? s.text : s.text.subarray(0,a.upto); return {ok:true,checkpointId:"ck",conversation:a.conversation,transcript:{bytes:t.length,sha256:sha256(t)},side:{digest:sideDigest(s.side),files:s.side},runningJobs:0,unknownWrites:0,conflicted:false,at,...this.sees()}; } // 도중에는 기록 훅이 돌지 않는다
        await this.hook(a,s?.text??this.homes.get(a.session));
        if (!s) { const t=this.homes.get(a.session); return t ? {ok:true,rest:true,checkpointId:"ck",conversation:a.conversation,transcript:{bytes:t.length,sha256:sha256(t)},side:{digest:sideDigest([]),files:[]},runningJobs:0,unknownWrites:0,conflicted:false,at,...this.sees()} : {ok:false,code:"gone",at}; }
        if (s.jobs?.length && !a.peek) return {ok:false,code:"busy",reason:"jobs",jobs:s.jobs,at};
        if (!a.peek) s.frozen=true;
        return {ok:true,checkpointId:"ck",conversation:a.conversation,transcript:{bytes:s.text.length,sha256:sha256(s.text)},side:{digest:sideDigest(s.side),files:s.side},
          runningJobs:0,unknownWrites:0,conflicted:false,at,...this.sees()};
      case "resume": if (s) s.frozen=false; return {ok:true};
      case "read": { const b=a.part==="transcript"?(s?.text??this.homes.get(a.session)):s.sideBytes.get(a.part.slice(5)); return {size:b.length,data:b.subarray(a.offset,a.offset+a.len).toString("base64")}; }
      case "stop": this.retired.add(a.attempt); if (s?.attempt===a.attempt || s && !s.attempt) this.sessions.delete(a.session); return {state:"gone"};
      case "put": { const k=a.attempt+a.part, b=Buffer.from(a.data,"base64"); if (a.offset) this.stages.get(k).push(b); else this.stages.set(k,[b]); return {size:a.offset+b.length}; }
      case "commit": { const b=Buffer.concat(this.stages.get(a.attempt+a.part)); if (sha256(b)!==a.sha256) return {ok:false,code:"corrupt"};
        if (a.part==="transcript") this.homes.set(a.session,b); else this.homes.set(a.session+"/"+a.part.slice(5),b); return {ok:true}; }
      case "start": {
        if (this.retired.has(a.attempt)) return {state:"refused",code:"retired"};
        if (s) return {state:s.attempt===a.attempt?"running":"refused"};
        // 작업 폴더를 풀려고 먼저 연 컨테이너가 있으면 그대로 쓴다. 쓰지 않은 예약이 남아 있으면 브로커가 임대를 받지 않는다(lvly-cloud sessiontenure).
        const open=this.opened?.get(a.attempt); if (open) { if (a.leased && this.seats.has(a.attempt)) return {state:"refused",code:"retired"}; assert.equal(a.input.seat?.reservation,open); } else if (this.full!=="soft" && (a.input.seat?.attempt!==a.attempt || this.seats.get(a.attempt)!==a.input.seat.reservation)) return {state:"refused",code:"create",reason:"예약한 자리가 없습니다"};
        this.seats.delete(a.attempt);
        const text=this.homes.get(a.session);
        if (!text || sha256(text)!==a.transcript.sha256) return {state:"refused",code:"transcript"};
        const side=[...this.homes].filter(([k])=>k.startsWith(a.session+"/")).map(([k,b])=>[k.slice(a.session.length+1),b]);
        this.sessions.set(a.session,{attempt:a.attempt,reportAttempt:a.input.seat?.attempt ?? a.input.reportAttempt,text,model:a.input.resumeModel,asIs:a.input.resumeAsIs,side:side.map(([name,b])=>({name,size:b.length,sha256:sha256(b)})),sideBytes:new Map(side)});
        return {state:"running"};
      }
      // 예약은 한 번 쓰면 사라지고, 에이전트가 다시 떠도 사라진다. 같은 시도로 다시 부르면 같은 번호다.
      case "reserve": { const id=this.seats.get(a.attempt)??"rs."+randomUUID(); if (this.full) return {ok:false,at,code:"capacity",reason:"node-memory",...(this.full==="soft"?{soft:true}:{})}; this.seats.set(a.attempt,id);
        return {ok:true,at,reservation:{id,attempt:a.attempt,expiresAt:at+a.ttlMs,cpus:a.need.cpus,memMb:a.need.memMb,requestMb:1024}}; }
      case "release": if (this.seats.get(a.attempt)===a.reservation) this.seats.delete(a.attempt); return {ok:true};
      case "observe": return {state:s ? "running" : "gone",harness:s?.harness??true,dir:"/on/"+this.name,at};
      case "files": {
        if (a.action==="push") await beginFiles(a.ticket,this.mark);
        const t=await openTicket(a.ticket,a.action);
        if (a.action==="push") {
          const files=[];
          for (const [path,text] of [...this.disk].sort()) { const b=Buffer.from(text); await putBlob(sha256(b),b); files.push({path,size:b.length,sha256:sha256(b),exec:false}); }
          await saveManifest(t,{v:1,digest:this.digest(),files,dirs:[],repos:[],skipped:this.skipped ?? []});
          return {state:"done",result:{ok:true,digest:this.digest()}};
        }
        // 컨테이너로 띄우는 컴퓨터는 앞 시도의 컨테이너가 있는 동안 새 시도의 것을 열지 않는다(lvly-cloud sessiontenure assertAlone).
        if (this.opened && s && s.attempt!==a.attempt) return {state:"failed",code:"앞 세션이 아직 끝나지 않아 띄우지 않는다"};
        if (this.opened) { if (!this.opened.has(a.attempt)) this.opened.set(a.attempt,this.seats.get(a.attempt)??"rs."+randomUUID()); this.seats.delete(a.attempt); }
        const gone=(await manifestFor(t,this.mark)).open.here.filter(p=>!this.disk.has(p)); if (gone.length) await filesMerged(t,{root:this.mark,gone});
        const {manifest,base,open}=await manifestFor(t,this.mark), conflicts=[], kept=new Set();
        for (const f of manifest.files) { const have=this.disk.get(f.path), was=base?.files.find(x=>x.path===f.path), now=have===undefined?null:sha256(Buffer.from(have));
          if (now && now!==f.sha256 && now!==was?.sha256) was?.sha256===f.sha256 ? kept.add(f.path) : conflicts.push(f.path); }
        if (conflicts.length && !a.aside) return {state:"done",result:{ok:false,code:"conflict",conflicts}};
        for (const f of base?.files??[]) if (!manifest.files.some(x=>x.path===f.path)) this.disk.delete(f.path);
        for (const f of manifest.files.filter(f=>!kept.has(f.path)).map(f=>conflicts.includes(f.path)?{...f,path:a.aside+"/"+f.path}:f)) { const b=await blobFor(t,f.sha256), parts=[]; for await (const x of b.stream) parts.push(x); this.disk.set(f.path,Buffer.concat(parts).toString()); }
        await filesPlaced(t,{root:this.mark,aside:{folder:a.aside,paths:conflicts},left:[...open.here,...open.theirs].filter(p=>this.disk.has(p))});
        return {state:"done",result:{ok:true,digest:manifest.digest,...(this.opened?{seat:this.opened.get(a.attempt)}:{}),...(conflicts.length?{aside:conflicts}:{})}};
      }
    }
    throw Error("모르는 연산 "+op);
  }
}

async function world(o={}) {
  const id="box-pgt-"+randomUUID().slice(0,8), conv=randomUUID(), owner="pgt-mover";
  const {central,mac,pc}=o.with ?? {central:new Computer({kind:"central"},"central"),mac:new Computer({kind:"node",id:"pgt-mac"},"mac"),pc:new Computer({kind:"node",id:"pgt-pc"},"pc")};
  const all=[central,mac,pc], at=p=>p.kind==="central"?central:all.find(c=>c.place.id===p.id);
  made.push({id,conv});
  const start=o.at??central, text=turn(conv,"처음 부탁","처음 답");
  await sql(`INSERT INTO org_session_state(id,owner,harness,claude_session_id,project_id,root_key,subpath,node_id) VALUES ($1,$2,'claude',$3,$4,'shared',$5,$6)`,
    [id,owner,conv,o.project===null?null:project,o.project===null?"":o.folder??"project/"+id,start.place?.id??null]);
  const here=o.at==="mac"?mac:central;
  if (here===mac) await sql("UPDATE org_session_state SET node_id='pgt-mac' WHERE id=$1",[id]);
  here.sessions.set(id,{attempt:null,text,side:[],sideBytes:new Map()}); here.homes.set(id,text);
  if (!o.with) here.disk.set("notes.md","첫 판");
  const keep={on:true}, delivered=[], phases=o.with?.phases ?? {idle:true}, deny=new Set(), blocked={}, grown={};
  const driver=boxDriver({
    now:Date.now, get talkMax() { return o.talkMax; }, seat:p=>seatCall(at(p).call), online:p=>at(p).online, wake:async p=>{ const c=at(p); if (!c.asleep) return c.online; c.woken=(c.woken??0)+1; if (c.asleep!=="stuck") c.online=true; return c.online; }, sleep:async()=>{},
    row:async sid=>{ const r=await one(itemsPool,`SELECT id,owner,harness,node_id,COALESCE(claude_session_id,(SELECT conv_uuid FROM org_node_session_map WHERE box_id=org_session_state.id)) AS conversation,transcript_path,project_id,root_key,subpath,dir,kind,incognito,read_only,
      exited_at IS NOT NULL AS exited,superseded_by IS NOT NULL AS superseded FROM org_session_state WHERE id=$1`,[sid]); return r?{...r,was:o.was,project_id:r.project_id===null?null:Number(r.project_id),folder:r.subpath||null}:null; },
    keeps:async()=>keep.on,
    candidates:async a=>all.map(c=>({workspace:a.workspace,place:c.place,os:"linux",tools:[],harnesses:["claude"],online:c.online || !!c.asleep,isolated:c===central || c.isolated===true,availableCpus:8,availableMb:8192,...(blocked[c.name]?{blocked:blocked[c.name]}:{})})),
    allowed:async(a,b)=>!deny.has(at(b.place).name),
    launch:async(row,to)=>({user:{userId:row.owner},input:{rootKey:row.root_key,subpath:row.subpath,preissued:{id:row.id}},invites:[]}),
    hostProfile:async()=>undefined, repos:async()=>({}), origins:async()=>[], filesWay:async(_p,ticket)=>({ticket}),
    hold:async a=>{ if (a.place.kind==="node" && !await leaseOf(a.run)) await grantLease(itemsPool,a); }, letGo:async a=>{ if (o.project===null) await sql("DELETE FROM org_execution_lease WHERE run_ref=$1 AND attempt=$2 AND revoked_at IS NULL",[a.run,a.attempt]); },
    arrived:async(m,row,dir)=>{ await sql("UPDATE org_session_state SET node_id=$2,dir=$3 WHERE id=$1",[row.id,m.to.place.id??null,dir]); },
    arriving:(p,sid)=>{ assert.ok(!at(p).alive(sid),"띄우기 전에 알린다"); }, departed:()=>{}, deliver:(sid,p)=>delivered.push([sid,at(p).name]),
  });
  const backend={...portableTransferBackend(driver),idle:async()=>phases.idle,pendingWork:async()=>!phases.idle,placeName:async p=>at(p).name,grown:async()=>grown.spec??null};
  bindTransferBackend(ws=>ws===currentWorkspaceId()?backend:null);
  const go=(c,extra={})=>requestTransfer(id,undefined,owner,{reason:"시험",remaining:"이어서",tools:[],chosen:true,destination:c.place,...extra});
  const until=async(ok,what,sec=5)=>{ for(let i=0;i<sec*40;i++){ if(await ok()) return; await new Promise(r=>setTimeout(r,25)); } const m=await lastTransfer(id); assert.fail("기다린 상태가 오지 않는다: "+what+" "+JSON.stringify([m?.stage,m?.note])); };
  const stage=async()=>(await lastTransfer(id))?.stage;
  const where=()=>all.filter(c=>c.alive(id)).map(c=>c.name);
  return {id,conv,owner,central,mac,pc,all,keep,driver,backend,phases,deny,blocked,grown,delivered,go,until,stage,where,
    row:()=>one(itemsPool,"SELECT node_id,dir FROM org_session_state WHERE id=$1",[id]),
    lease:ms=>sql("UPDATE org_execution_lease SET lease_until=now()+make_interval(secs=>$2) WHERE run_ref=$1",[id,ms/1000]),
    logs:async()=>(await q(itemsPool,"SELECT node_id,bytes FROM session_log WHERE session_id=$1 ORDER BY node_id",[conv])).map(r=>[r.node_id,Number(r.bytes)]),
    say:async(t,status="delivered")=>Number((await one(itemsPool,`INSERT INTO org_session_outbox(session_id,seq,text,status) VALUES ($1,COALESCE((SELECT MAX(seq) FROM org_session_outbox WHERE session_id=$1),0)+1,$2,$3) RETURNING id`,[id,t,status])).id),
    inbox:async()=>(await q(itemsPool,"SELECT text,status FROM org_session_outbox WHERE session_id=$1 ORDER BY seq,id",[id])).map(r=>[r.status,r.text])};
}

// #7072. 대화의 마지막 줄까지 중앙에 닿은 뒤 폴더를 묶는 단계만 실패했다.
async function lostFolder() {
  const w=await world({at:"mac"}), a=await w.driver.resolve(w.id); knows(w);
  await grantLease(itemsPool,a);
  w.mac.fail.files=()=>({state:"done",result:{ok:false,code:"root-repo"}});
  const held=await w.driver.confirm(w.id);
  assert.deepEqual(held,{code:"files",detail:{code:"root-repo"}});
  await noteLease(w.id,w.id,{phase:"idle",phaseAt:await observedPhaseAt(w.id),settled:true,missed:3,confirmHeld:held,talk:w.conv});
  w.mac.online=false; await w.lease(-60_000);
  w.backend.pendingWork=async()=>!!(await w.inbox()).some(([status])=>status==="queued");
  return w;
}

/** 폴더 하나와 자리 둘. 판을 직접 적고 받는다. */
function folders() {
  const folder="project/"+randomUUID(), mac={place:{kind:"node",id:"pgt-mac"},mark:randomUUID()}, central={place:{kind:"central"},mark:randomUUID()};
  const start=async at=>{ const run="box-pgt-"+randomUUID().slice(0,8); made.push({id:run,conv:run}); const t=await issueTicket({run,attempt:run,place:at.place},"push",{folder}); await beginFiles(t,at.mark); return {run,t,folder}; };
  const save=async(p,m)=>{ const v={v:1,files:[],dirs:[],repos:[],skipped:[],...m}; return saveManifest(await openTicket(p.t,"push"),{...v,digest:sha256(JSON.stringify(v))}); };
  return {start,save,mac,central,pull:async(p,files,at)=>openTicket(await issueTicket({run:p.run,attempt:p.run,place:at.place},"pull",{files,folder}),"pull")};
}

/** 이 세션의 밀린 말을 전한 자리들. 정비는 앞 시험이 남긴 이동도 함께 처리하므로 제 것만 본다. */
const got=w=>w.delivered.filter(([s])=>s===w.id).map(([,at])=>at);
/** 원본을 재는 일을 붙들어 둔다. 단정이 어긋나 풀지 못해도 20초 뒤에는 저절로 풀려 뒤 시험을 막지 않는다. */
const paused=w=>{ const checkpoint=w.backend.checkpoint; let open; const gate=new Promise(r=>{ const t=setTimeout(r,20_000); open=()=>{ clearTimeout(t); r(); }; }); w.backend.checkpoint=async(...a)=>{ await gate; return checkpoint(...a); }; return open; };
// 뒤에서 이미 돌던 확인이 있으면 복구는 그 결과를 그대로 받는다. 그 확인은 조건이 바뀌기 전에 본 것일 수 있어, 한 번으로 단정하지 않는다.
const carried=w=>w.until(async()=>{ await recoverTransfers(); return await w.stage()==="running"; },"복구가 끝까지 잇는다");
/** 새 자리가 1분 넘게 받지 못한 것으로 해 두고, 다른 시도로 이어질 때까지 정비를 부른다. 막힌 때는 뒤에서 도는 다시 해 보기도 적으므로, 한 번만 적으면 지금 시각으로 덮일 수 있다. */
const giveUp=async(w,what)=>{ const {id}=await lastTransfer(w.id);
  await w.until(async()=>{ await sql("UPDATE org_execution_transfer SET note=COALESCE(note,'{}'::jsonb)||'{\"stuckAt\":1}' WHERE move_id=$1",[id]); await recoverTransfers(); return await w.stage()==="running"; },what); return id; };

/** 어느 컴퓨터가 붙어 있는지 서버가 안다. */
const knows=w=>{ w.backend.online=p=>p.kind==="node" && w.all.find(c=>c.place.id===p.id).online; };
/** 맥에서 쉬다가 그 컴퓨터가 끊긴 세션. 정비가 이미 보고, 쉬던 것이라 이어받지 않기로 했다. left를 주면 임대가 아직 그만큼 남았다. */
const cutOff=async left=>{
  const w=await world({at:"mac"}); knows(w); await grantLease(itemsPool,await w.driver.resolve(w.id)); assert.equal(await w.driver.confirm(w.id),"confirmed"); w.mac.online=false; await w.lease(left ?? -60_000);
  if (left===undefined) assert.equal(await takeOver(await leaseOf(w.id)),"idle"); return w;
};
const moves=async w=>Number((await one(itemsPool,"SELECT count(*) AS n FROM org_execution_transfer WHERE run_ref=$1",[w.id])).n);

/** 같은 컴퓨터들의 같은 폴더를 쓰는 다른 세션. */
const beside=async(w,o={})=>world({...o,with:w,folder:(await one(itemsPool,"SELECT subpath FROM org_session_state WHERE id=$1",[w.id])).subpath});

const cases={
  "다시 열기 전의 번호로 만든 저장소도 담게 하고, 두고 온 저장소는 도착한 뒤에 알린다":async()=>{
    const w=await world({at:"mac",was:["box-앞"]}), asked=[]; w.mac.skipped=[{path:".lively",reason:"local-state"},{path:"lively",reason:"other-session"}];
    w.mac.fail.files=a=>{ asked.push(a.was); };
    await w.go(w.central,{chosen:undefined}); await w.until(async()=>await w.stage()==="running" && (await w.inbox()).length>0,"중앙에서 재개");
    assert.deepEqual(asked,[["box-앞","claude-"+w.conv]]);
    assert.match((await w.inbox())[0][1],/함께 왔습니다\. 이 폴더를 함께 쓰는 다른 세션의 저장소는 가져오지 않았습니다\(lively\)\. 셸은/);
  },
  "쉬는 세션을 고르면 곧바로 옮기고, 세 자리를 돌아 중앙으로 와도 같은 대화와 파일이다":async()=>{
    const w=await world();
    assert.equal((await w.go(w.mac)).status,"reserved");
    await w.until(async()=>await w.stage()==="running","맥에서 재개");
    assert.deepEqual(w.where(),["mac"],"한 곳에서만 돈다");
    assert.deepEqual(await w.row(),{node_id:"pgt-mac",dir:"/on/mac"});
    assert.equal(w.mac.disk.get("notes.md"),"첫 판");
    w.mac.type(w.id,turn(w.conv,"맥에서 고쳐","고쳤다")); w.mac.disk.set("notes.md","맥이 고친 판"); w.mac.disk.set("new.txt","새 파일");
    const attempts=[(await lastTransfer(w.id)).to.attempt];
    for (const [next,edit] of [[w.pc,"윈도우가 고친 판"],[w.central,"중앙이 고친 판"],[w.mac,"다시 맥"]]) {
      const text=w.all.find(c=>c.alive(w.id)).alive(w.id).text, had=w.all.find(c=>c.alive(w.id)).disk.get("notes.md");
      assert.equal((await w.go(next)).status,"reserved");
      const id=(await lastTransfer(w.id)).id;
      await w.until(async()=>{ const m=await lastTransfer(w.id); return m.id===id && m.stage==="running"; },next.name+"에서 재개");
      assert.deepEqual(w.where(),[next.name]);
      assert.deepEqual(next.alive(w.id).text,text,"원문이 바이트까지 같다");
      assert.equal(next.disk.get("notes.md"),had); assert.equal(next.disk.get("new.txt"),"새 파일");
      attempts.push((await lastTransfer(w.id)).to.attempt);
      next.type(w.id,turn(w.conv,"계속","계속했다")); next.disk.set("notes.md",edit);
    }
    assert.equal(new Set(attempts).size,4,"옮길 때마다 새 시도 번호");
    assert.equal((await w.logs()).length,1,"대화 기록은 한 벌로 자리를 따라간다");
    assert.equal((await w.logs())[0][0],"pgt-mac");
    assert.deepEqual((await departures()).filter(d=>d.run===w.id),[{node:"pgt-pc",run:w.id}],"다시 돌아온 맥은 떠난 자리로 치지 않는다");
    assert.deepEqual(await movedRuns([w.id,"box-other-00000000"]),[w.id]);
  },
  "옮긴 대화는 세션의 별칭이 아니라 쓰던 모델의 이름으로 잇는다 (#6782)":async()=>{
    const w=await world(), said=JSON.stringify({type:"assistant",sessionId:w.conv,timestamp:new Date().toISOString(),message:{model:"claude-opus-5-5",content:[{type:"text",text:"네"}]}})+"\n";
    w.central.type(w.id,Buffer.concat([line(w.conv,"user","안녕"),Buffer.from(said)]));
    await w.go(w.mac); await w.until(async()=>await w.stage()==="running","맥에서 재개");
    assert.equal(w.mac.alive(w.id).model,"claude-opus-5-5");
  },
  "턴이 도는 동안에는 자리만 잡아 두고, 끝났다는 보고가 오면 옮긴다":async()=>{
    const w=await world(); w.phases.idle=false;
    await w.go(w.mac); await recoverTransfers();
    assert.equal(await w.stage(),"reserved"); assert.deepEqual(w.where(),["central"]);
    const s=await placeStatus(w.id,w.owner);
    assert.deepEqual([s.name,s.move.toName,s.move.stage],["central","mac","reserved"]);
    assert.equal(await placeStatus(w.id,"someone"),null,"남에게는 자리를 보이지 않는다");
    w.central.type(w.id,turn(w.conv,"하던 일","끝냈다")); w.phases.idle=true;
    assert.equal(await transferAtBoundary({session:w.id}),true);
    assert.equal(await w.stage(),"running"); assert.deepEqual(w.where(),["mac"]);
    assert.match(w.mac.alive(w.id).text.toString(),/끝냈다/);
  },
  "옮기기 전에 취소하면 원래 자리에서 그대로 이어진다":async()=>{
    const w=await world(); w.phases.idle=false; await w.go(w.mac);
    assert.equal(await cancelTransfer(w.id,"someone"),"none");
    assert.equal(await cancelTransfer(w.id,w.owner),"cancelled");
    w.phases.idle=true; assert.equal(await transferAtBoundary({session:w.id}),false);
    assert.deepEqual(w.where(),["central"]); w.central.type(w.id,turn(w.conv,"계속","한다"));
    assert.equal(await attemptCanWrite(await w.driver.resolve(w.id)),true);
    assert.equal((await w.go(w.pc)).status,"reserved","다시 고를 수 있다");
    await w.until(async()=>await w.stage()==="running","윈도우에서 재개");
  },
  "하네스가 돌리는 작업이 남아 있으면 기다리고, 원본은 멈추지 않는다":async()=>{
    const w=await world(); w.central.alive(w.id).jobs=["node dev.js"];
    await w.go(w.mac); await w.until(async()=>(await placeStatus(w.id,w.owner)).move?.held,"사유");
    assert.deepEqual((await placeStatus(w.id,w.owner)).move.held,{code:"jobs",detail:{jobs:["node dev.js"]}});
    assert.ok(!w.central.alive(w.id).frozen); assert.deepEqual(w.where(),["central"]);
    w.central.alive(w.id).jobs=[]; await carried(w);
  },
  "AI가 청한 이동은 목적지의 파일이 다르게 바뀌어 있으면 원본을 끄지 않고 까닭을 남긴다":async()=>{
    const w=await world(); w.mac.isolated=true; w.mac.disk.set("notes.md","맥에서 따로 쓴 글");
    await w.go(w.mac,{chosen:undefined}); await w.until(async()=>(await placeStatus(w.id,w.owner)).move?.held?.code==="file-conflict","충돌");
    assert.deepEqual((await placeStatus(w.id,w.owner)).move.held.detail.conflicts,["notes.md"]);
    assert.ok(!w.central.alive(w.id).frozen); assert.equal(w.mac.disk.get("notes.md"),"맥에서 따로 쓴 글"); assert.deepEqual(w.where(),["central"]);
  },
  "사람이 고른 이동은 겹친 파일이 있어도 멈추지 않는다. 받는 쪽의 것은 그대로 두고 이 대화의 것은 새 폴더에 담아 가며, 합치라는 말을 기다리던 말보다 먼저 한 번 전한다":async()=>{
    const w=await world(); w.mac.disk.set("notes.md","맥에서 따로 쓴 글"); await w.say("바꾸기를 누르고 바로 보낸 말","queued");
    await w.go(w.mac); await w.until(async()=>await w.stage()==="running" && (await w.inbox()).length===2,"맥에서 재개");
    const folder=[...w.mac.disk.keys()].find(k=>k.endsWith("/notes.md")); assert.deepEqual([w.mac.disk.get("notes.md"),w.mac.disk.get(folder),w.central.disk.get("notes.md")],["맥에서 따로 쓴 글","첫 판","첫 판"]);
    const [[,text],[,said]]=await w.inbox(); assert.ok(text.startsWith("[라이블리]") && text.includes(folder.split("/")[0]) && text.includes("- notes.md"),text); assert.equal(said,"바꾸기를 누르고 바로 보낸 말"); assert.deepEqual(got(w),["mac"],"옛 자리에서는 돌지 않는다");
    // 이미 새 폴더에 담기로 한 것이라 화면은 그럴지 다시 묻지 않는다. AI가 청한 이동이면 묻는다.
    const [x,y]=[await world(),await world()]; for (const v of [x,y]) { v.mac.isolated=true; v.phases.idle=false; } await x.go(x.mac); await y.go(y.mac,{chosen:undefined});
    assert.deepEqual([(await placeStatus(x.id,x.owner)).move.beside,(await placeStatus(y.id,y.owner)).move.beside],[true,undefined]);
  },
  "겹친 파일 때문에 멈춘 이동을 따로 두고 가기로 하면, 받는 쪽의 것은 그대로 두고 합치라고 한 번 알린다":async()=>{
    const w=await world(); w.mac.isolated=true; w.mac.disk.set("notes.md","맥에서 따로 쓴 글"); assert.equal(await moveBeside(w.id,w.owner),false,"멈춘 이동이 없다");
    await w.go(w.mac,{chosen:undefined}); await w.until(async()=>(await placeStatus(w.id,w.owner)).move?.held?.code==="file-conflict","충돌");
    assert.equal(await moveBeside(w.id,"다른 사람"),false); assert.equal(await moveBeside(w.id,w.owner),true); await w.until(async()=>await w.stage()==="running","맥에서 재개");
    const folder=[...w.mac.disk.keys()].find(k=>k.endsWith("/notes.md")); assert.deepEqual([w.mac.disk.get("notes.md"),w.mac.disk.get(folder)],["맥에서 따로 쓴 글","첫 판"]);
    await w.until(async()=>(await w.inbox()).length===1,"안내"); const [[,text]]=await w.inbox(); assert.ok(text.startsWith("[라이블리]") && text.includes(folder.split("/")[0]) && text.includes("- notes.md"),text);
  },
  "쉬느라 하네스를 꺼 둔 세션도 고르면 그 자리에 열린다. 재는 사이 깨어났으면 옮기지 않는다":async()=>{
    const w=await world(); w.central.sessions.delete(w.id); const text=w.central.homes.get(w.id);
    // 재고 나서 파일을 담는 사이 되살아나 말을 받았다.
    w.central.fail.files=async()=>{ delete w.central.fail.files; w.central.sessions.set(w.id,{attempt:null,text,side:[],sideBytes:new Map()}); w.central.type(w.id,turn(w.conv,"새 말","새 답")); };
    await w.go(w.mac); await w.until(async()=>(await placeStatus(w.id,w.owner)).move?.held?.code==="changed","깨어남"); assert.deepEqual(w.where(),["central"]);
    w.central.sessions.delete(w.id); await recoverTransfers(); await w.until(async()=>await w.stage()==="running","맥에서 재개");
    assert.deepEqual(w.where(),["mac"]); assert.match(w.mac.alive(w.id).text.toString(),/새 답/); assert.equal(w.mac.disk.get("notes.md"),"첫 판");
    w.mac.homes.set(w.id,w.mac.alive(w.id).text); w.mac.sessions.delete(w.id); w.mac.disk.set("notes.md","맥이 고침");
    await w.go(w.central); await w.until(async()=>w.where()[0]==="central","중앙에서 재개"); assert.equal(w.central.disk.get("notes.md"),"맥이 고침");
  },
  "다른 번호로 다시 연 세션도 그 폴더가 마지막으로 합의한 판을 기준으로 돌아온다":async()=>{
    const w=await world(); await w.go(w.mac); await w.until(async()=>await w.stage()==="running","맥에서 재개"); w.mac.disk.set("notes.md","맥이 고침");
    const v=await beside(w,{at:"mac"});
    w.central.disk.set("남이 올린 파일","x"); await v.go(v.central); await v.until(async()=>await v.stage()==="running","중앙에서 재개");
    assert.deepEqual([v.central.disk.get("notes.md"),v.central.disk.get("남이 올린 파일")],["맥이 고침","x"]);
  },
  "한 폴더의 다른 세션이 올려 둔 판을 합의한 것으로 보고 받는 쪽의 수정을 덮거나 지우지 않는다":async()=>{
    const w=await world(); w.central.disk.set("공용","1"); await w.go(w.mac); await w.until(async()=>await w.stage()==="running","맥에서 재개");
    // 맥에서 고친 것을 확정해 두었다. 중앙은 이 판을 받은 적이 없다.
    w.mac.disk.set("notes.md","맥이 고침"); w.mac.disk.set("새 파일","맥이 만듦"); w.mac.type(w.id,turn(w.conv,"고쳐","고쳤다")); assert.equal(await w.driver.confirm(w.id),"confirmed");
    const v=await beside(w); await v.go(v.mac); await v.until(async()=>await v.stage()==="running","옆 세션도 맥에서 재개");
    assert.deepEqual([w.mac.disk.get("notes.md"),w.mac.disk.get("새 파일")],["맥이 고침","맥이 만듦"]);
    // 반대쪽도 같다. 중앙에서 고쳐 올린 뒤에 맥의 판이 와도, 맥이 손대지 않은 파일은 중앙의 것을 둔다.
    w.central.disk.set("공용","중앙이 고침"); const u=await beside(w); await u.go(u.pc); await u.until(async()=>await u.stage()==="running","옆 세션은 윈도우에서 재개");
    await w.go(w.central); await w.until(async()=>w.where()[0]==="central","중앙에서 재개");
    assert.deepEqual(["notes.md","새 파일","공용"].map(f=>w.central.disk.get(f)),["맥이 고침","맥이 만듦","중앙이 고침"]);
  },
  "여러 컴퓨터를 거쳐 돌아와도 처음 나눠 가진 판을 기준으로 양쪽의 수정을 합친다":async()=>{
    const w=await world(); w.central.disk.set("공용","1"); for (const c of [w.mac,w.pc]) { assert.equal((await w.go(c)).status,"reserved"); await w.until(async()=>w.where()[0]===c.name && await w.stage()==="running",c.name); }
    w.pc.disk.set("notes.md","윈도우가 고침"); w.central.disk.set("공용","중앙이 고침");
    await w.go(w.central); await w.until(async()=>w.where()[0]==="central","중앙에서 재개"); assert.deepEqual([w.central.disk.get("notes.md"),w.central.disk.get("공용")],["윈도우가 고침","중앙이 고침"]);
  },
  "오래 돌며 여러 번 확정한 세션이 끊겨도 처음 나눠 가진 판이 남아 있어 겹치지 않은 파일을 따로 두지 않는다":async()=>{
    const w=await world(); w.central.disk.set("공용","1"); await w.go(w.mac); await w.until(async()=>await w.stage()==="running","맥에서 재개");
    const v=await beside(w); await v.go(v.mac); await v.until(async()=>await v.stage()==="running","옆 세션도 맥에서 재개");
    for (let i=0;i<7;i++) { w.mac.disk.set("notes.md","맥 "+i); w.mac.type(w.id,turn(w.conv,"고쳐 "+i,"고쳤다")); assert.equal(await w.driver.confirm(w.id),"confirmed"); }
    w.central.disk.set("공용","중앙이 고침"); w.phases.idle=false; w.mac.online=false; await w.lease(-60_000); await takeOver(await leaseOf(w.id)); await w.until(async()=>w.where()[0]==="central","중앙에서 재개");
    assert.deepEqual([...w.central.disk].sort(),[["notes.md","맥 6"],["공용","중앙이 고침"]]);
  },
  "턴이 끝날 때의 확정과 옮기려고 담는 일이 겹쳐도, 여섯 방향을 돌아 제자리로 와서 겹친 것으로 보지 않는다":async()=>{
    const w=await world(); let at=w.central, text="첫 판";
    for (const to of [w.mac,w.pc,w.central,w.pc,w.mac,w.central]) {
      text+="·"+at.name; at.disk.set("notes.md",text); at.type(w.id,turn(w.conv,"고쳐 "+at.name,"고쳤다"));
      const [,moved]=await Promise.all([w.driver.confirm(w.id).catch(()=>null),w.go(to)]); assert.equal(moved.status,"reserved");
      await w.until(async()=>w.where()[0]===to.name && await w.stage()==="running",at.name+"→"+to.name); assert.equal(to.disk.get("notes.md"),text); at=to;
    }
  },
  "판의 순서는 재기 시작한 때로 정한다. 재는 사이 들어온 판까지 담았다고 적지 않는다":async()=>{
    const {start,save,pull,mac,central}=folders(), man=x=>({dirs:[x]}), base=async(p,files,at)=>(await manifestFor(await pull(p,files,at),at.mark)).base.dirs[0]??null, take=async(p,files,at)=>filesPlaced(await pull(p,files,at),{root:at.mark});
    const a=await start(mac), one=await save(a,man("처음")); await take(a,one,central); assert.equal(await save(a,man("처음")),one,"답을 받지 못해 다시 보내도 같은 판이다");
    // 맥에서 재기 시작한 다음 중앙의 판이 맥에 놓였다. 잰 것에는 그 판이 들어 있지 않다.
    const early=await start(mac), c=await start(central), two=await save(c,man("중앙의 둘째")); await take(c,two,mac); const mixed=await save(early,man("맥에서 먼저 잰 것"));
    assert.equal(await base(early,mixed,central),"처음","놓이기 전의 판이 기준이다");
    // 먼저 잰 것이 나중에 올라왔다. 나중 판을 이미 받은 자리에서는 그 자리의 것이 더 새것이다.
    const x=await start(mac), y=await start(mac), newer=await save(y,man("나중에 잰 것")); await take(y,newer,central); const older=await save(x,man("먼저 잰 것"));
    assert.equal(await base(x,older,central),"먼저 잰 것");
    // 재기만 하고 올리지 못한 판이 있어도 그 앞의 판에서 이어진다.
    await start(mac); const next=await start(mac), last=await save(next,man("그다음")); assert.equal(await base(next,last,central),"나중에 잰 것");
    // 폴더를 새로 만들었으면 앞서 받은 것이 여기 없다.
    assert.equal(await base(next,last,{...central,mark:randomUUID()}),null);
    const bare=await issueTicket({run:a.run,attempt:a.run,place:mac.place},"push",{folder:a.folder}); await assert.rejects(save({...a,t:bare},man("번호 없이")),e=>e.status===409);
  },
  "세션마다 제 저장소만 담는 폴더에서도 저장소마다 기준을 따로 찾고, 따로 둔 저장소는 합치기 전에는 담은 것으로 보지 않는다":async()=>{
    const {start,save,pull,mac,central}=folders(), hex=n=>String(n).padStart(40,"0"), repo=(path,n)=>({path,branch:"b",head:hex(n),index:hex(n),work:hex(n),origin:null,needs:[],bundle:null}), other=path=>({path,reason:"other-session"});
    const bases=async(p,files,at)=>Object.fromEntries((await manifestFor(await pull(p,files,at),at.mark)).base.repos.map(r=>[r.path,Number(r.head)])), take=async(p,files,at,more={})=>filesPlaced(await pull(p,files,at),{root:at.mark,...more});
    for (const [mine,theirs] of [["가","나"],["나","가"]]) { const p=await start(central); await take(p,await save(p,{repos:[repo(mine,1)],skipped:[other(theirs)]}),mac); }
    // 두 세션이 맥에서 저마다 제 저장소를 고쳤다. 맥이 끊겨 나중 것이 먼저 왔다.
    const a=await start(mac), av=await save(a,{repos:[repo("가",2)],skipped:[other("나")]}), b=await start(mac), bv=await save(b,{repos:[repo("나",2)],skipped:[other("가")]});
    assert.deepEqual(await bases(b,bv,central),{"나":1}); await take(b,bv,central); assert.deepEqual(await bases(a,av,central),{"가":1},"옆 세션의 판을 받았다고 이 저장소까지 받은 것은 아니다");
    // 중앙의 «가»도 바뀌어 있어 따로 두었다. 돌아갈 때는 다시 겹친 것이다. 중앙에서 합치고 따로 둔 것을 지우면 그때부터 담은 것이다.
    await take(a,av,central,{aside:{folder:"따로",paths:["가/"]},left:[]});
    // 맥에서 더 고친 판이 이어서 오면, 앞서 따로 둔 자리에 이어서 놓을 수 있다고 알려 준다.
    const e=await start(mac), ev=await save(e,{repos:[repo("가",5)],skipped:[other("나")]}), offer=await manifestFor(await pull(e,ev,central),central.mark); assert.deepEqual(offer.spots.map(s=>[s.path,s.at,s.repo,Number(s.base.head)]),[["가","따로/가",true,2]]); assert.deepEqual(offer.open,{here:["따로/가"],theirs:[]});
    const c=await start(central), cv=await save(c,{repos:[repo("가",3),repo("따로/가",2)],skipped:[other("나")]}); assert.deepEqual(await bases(c,cv,mac),{"가":1});
    const d=await start(central), dv=await save(d,{repos:[repo("가",4)],skipped:[other("나")]}); assert.deepEqual(await bases(d,dv,mac),{"가":2});
  },
  "프로젝트 밖의 세션은 대화만 옮기고 그 폴더의 파일은 두고 간다":async()=>{
    const w=await world({project:null});
    await w.go(w.mac); await w.until(async()=>await w.stage()==="running","맥에서 재개");
    assert.equal((await lastTransfer(w.id)).checkpoint.files,NO_FILES); assert.equal(w.mac.disk.size,0); assert.ok(!w.central.log.includes("files"));
    // 평소에 임대를 두지 않는 세션이다. 옮기려고 둔 것을 도착한 뒤에도 남기면, 연결이 끊길 때 이어받지도 못하면서 멈추기만 한다.
    await w.until(async()=>!await leaseOf(w.id),"임대 거둠"); await w.go(w.pc); await w.until(async()=>w.where().join()==="pc" && !await leaseOf(w.id),"윈도우에서 재개");
    const v=await world(); await v.go(v.mac); await v.until(async()=>(await moveNote((await lastTransfer(v.id)).id))?.told,"맥에서 재개"); assert.equal((await leaseOf(v.id))?.revoked,false,"이어받을 세션은 그대로 둔다");
  },
  "대화 곁의 파일도 함께 가고, 하나라도 없으면 옮기지 않는다":async()=>{
    const w=await world(), s=w.central.alive(w.id), big=Buffer.from("긴 결과"), sub=Buffer.from("{}\n");
    s.side=[["tool-results/a.txt",big],["subagents/agent-1.jsonl",sub]].map(([name,b])=>({name,size:b.length,sha256:sha256(b)}));
    s.sideBytes=new Map([["tool-results/a.txt",big],["subagents/agent-1.jsonl",sub]]);
    w.central.type(w.id,Buffer.concat([line(w.conv,"user","긴 작업"),line(w.conv,"assistant",[{type:"tool_use",id:"t",name:"Bash",input:{}}]),
      line(w.conv,"user",[{type:"tool_result",tool_use_id:"t",content:"saved to /home/x/"+w.conv+"/tool-results/a.txt"}]),line(w.conv,"assistant",[{type:"text",text:"끝"}])]));
    const kept=s.side; s.side=kept.slice(1);
    await w.go(w.mac); await w.until(async()=>w.central.log.filter(x=>x==="resume").length>0,"보류");
    assert.equal(await w.stage(),"reserved");
    s.side=kept; await recoverTransfers();
    assert.equal(await w.stage(),"running");
    assert.deepEqual(w.mac.alive(w.id).sideBytes.get("tool-results/a.txt"),big); assert.deepEqual(w.mac.alive(w.id).sideBytes.get("subagents/agent-1.jsonl"),sub);
  },
  "어느 단계에서 게이트웨이가 죽어도 한 번만 뜨고 끝까지 간다":async()=>{
    for (const [who,op,when] of [["mac","files","after"],["central","stop","before"],["central","stop","after"],["mac","commit","after"],["mac","start","before"],["mac","start","after"],["mac","observe","before"]]) {
      const w=await world(), c=w[who]; let cut=false;
      c.fail[op]=async(a,run)=>{ if (cut) return; cut=true; if (when==="after") await run(); throw Error("끊김"); };
      await w.go(w.mac);
      await w.until(()=>cut,op+" 끊김"); await new Promise(r=>setTimeout(r,60));
      for (let i=0;i<4 && await w.stage()!=="running";i++) await recoverTransfers();
      assert.equal(await w.stage(),"running",`${who}.${op} ${when}`); assert.deepEqual(w.where(),["mac"],`${who}.${op} ${when}`);
    }
  },
  "옮기는 도중 서버가 다시 떠도, 화면이 묻고 있으면 정비를 기다리지 않고 잇는다":async()=>{
    // 앞의 서버가 예약까지만 하고 멈췄다. 이 프로세스는 그 이동을 민 적이 없다.
    const w=await world(), a=await w.driver.resolve(w.id), move=await transfers(transferJournal(),w.backend).plan(randomUUID(),randomUUID(),a,{reason:"시험",remaining:"이어서",tools:[],chosen:true,destination:w.mac.place}); assert.ok(move);
    bindTransferBackend(()=>({...w.backend,later:run=>void setTimeout(()=>void run().catch(()=>undefined),5)}));
    assert.equal((await placeStatus(w.id,w.owner)).move.stage,"reserved"); await w.until(async()=>await w.stage()==="running","맥에서 재개"); assert.deepEqual(w.where(),["mac"]);
  },
  "원본을 멈춘 뒤 목적지가 끝내 받지 못하면 중앙에서 잇는다":async()=>{
    const w=await world({at:"mac"}); await grantLease(itemsPool,await w.driver.resolve(w.id));
    w.pc.fail.start=async()=>({state:"refused",code:"create"});
    await w.go(w.pc); await w.until(async()=>["starting","stopped"].includes(await w.stage()),"기동 실패");
    assert.deepEqual(w.where(),[]); await recoverTransfers();
    const id=await giveUp(w,"중앙에서 재개"), m=await lastTransfer(w.id);
    assert.deepEqual([m.stage,m.to.place.kind,m.redirected],["running","central",id]); assert.deepEqual(w.where(),["central"]);
    assert.equal((await transferJournal().load(id)).stage,"aborted");
  },
  "고른 자리가 받지 못해 중앙으로 돌린 이동은 중앙에 겹친 파일이 있어도 멈추지 않는다":async()=>{
    // 원본은 이미 멈췄다. 물으며 기다리면 그동안 어디서도 돌지 않는다. AI가 청한 이동도 같다.
    for (const chosen of [true,undefined]) {
      const w=await world({at:"mac"}); await grantLease(itemsPool,await w.driver.resolve(w.id)); w.pc.isolated=true;
      w.pc.fail.start=async()=>({state:"refused",code:"create"}); w.central.disk.set("notes.md","중앙에서 따로 쓴 글");
      await w.go(w.pc,{chosen}); await w.until(async()=>["starting","stopped"].includes(await w.stage()),"기동 실패");
      const id=await giveUp(w,"중앙에서 재개"), m=await lastTransfer(w.id), folder=[...w.central.disk.keys()].find(k=>k.endsWith("/notes.md"));
      assert.deepEqual([m.stage,m.to.place.kind,m.redirected],["running","central",id]); assert.deepEqual(w.where(),["central"]);
      assert.deepEqual([w.central.disk.get("notes.md"),w.central.disk.get(folder)],["중앙에서 따로 쓴 글","첫 판"]);
    }
  },
  "중앙도 원래 컴퓨터도 받지 못하면 고른 자리를 새 시도로 다시 연다":async()=>{
    const w=await world({at:"mac"}); let old; w.pc.fail.start=async(a,run)=>(old??=a.attempt)===a.attempt ? {state:"refused",code:"create"} : run();
    await w.go(w.pc); await w.until(async()=>["starting","stopped"].includes(await w.stage()) && !!old,"기동 실패"); w.blocked.central="login"; w.mac.online=false; const id=(await lastTransfer(w.id)).id;
    await w.until(async()=>{ await sql("UPDATE org_execution_transfer SET note=COALESCE(note,'{}'::jsonb)||'{\"stuckAt\":1}' WHERE move_id=$1",[id]); await recoverTransfers(); return await w.stage()==="running"; },"고른 자리에서 재개");
    const m=await lastTransfer(w.id); assert.deepEqual([m.to.place.id,m.redirected],["pgt-pc",id]); assert.notEqual(m.to.attempt,old); assert.deepEqual(w.where(),["pc"]);
    await w.until(async()=>(await moveNote(m.id)).told,"도착"); assert.deepEqual(await w.inbox(),[],"결국 고른 자리에서 열렸으니 못 열었다고 하지 않는다");
  },
  "오래 써서 수십 MB가 된 대화도 턴마다 확정하고, 두 자리를 거쳐도 바이트까지 같다. 한 번에 보내는 양은 늘지 않는다":async()=>{
    const w=await world({at:"mac"}); await grantLease(itemsPool,await w.driver.resolve(w.id)); let most=0;
    for (const c of w.all) c.fail.put=async a=>{ most=Math.max(most,a.data.length); };
    w.mac.type(w.id,Buffer.concat(Array.from({length:70},(_,i)=>turn(w.conv,"부탁 "+i,String(i).padEnd(1<<20,"가나다라 ")))));
    const text=w.mac.alive(w.id).text; assert.ok(text.length>70<<20); assert.equal(await w.driver.confirm(w.id),"confirmed");
    for (const c of [w.pc,w.central]) { assert.equal((await w.go(c)).status,"reserved"); await w.until(async()=>w.where()[0]===c.name && await w.stage()==="running",c.name+"에서 재개",60); assert.ok(c.alive(w.id).text.equals(text)); }
    assert.ok(most>0 && most<=Math.ceil((512<<10)/3)*4,"조각 하나는 512KB까지다");
  },
  "재는 사이 곁 파일이 자랐어도 잰 만큼 담는다. 그 컴퓨터가 재지 못했으면 까닭과 파일을 남긴다":async()=>{
    const w=await world({at:"mac"}), first=Buffer.from("하위 에이전트의 첫 줄\n"), s=w.mac.alive(w.id); await grantLease(itemsPool,await w.driver.resolve(w.id));
    s.side=[{name:"subagents/a.jsonl",size:first.length,sha256:sha256(first)}]; s.sideBytes.set("subagents/a.jsonl",Buffer.concat([first,Buffer.from("그 뒤에 자란 줄\n")]));
    assert.equal(await w.driver.confirm(w.id),"confirmed"); assert.equal((await w.go(w.pc)).status,"reserved"); await w.until(async()=>await w.stage()==="running","윈도우에서 재개"); assert.deepEqual(w.pc.homes.get(w.id+"/subagents/a.jsonl"),first,"새 자리에도 잰 만큼만 놓인다"); await w.go(w.mac); await w.until(async()=>w.where()[0]==="mac" && await w.stage()==="running","맥으로");
    w.mac.fail.prepareTransfer=async()=>({ok:false,at:Date.now(),code:"unmeasurable",reason:"file-changed:subagents/a.jsonl"}); assert.deepEqual(await w.driver.confirm(w.id),{code:"file-changed",detail:{file:"subagents/a.jsonl"}});
  },
  "확정할 수 없을 만큼 긴 대화는 읽어 오지 않고 까닭을 알리며, 끊긴 뒤에는 앞서 확정한 지점으로 잇게 둔다":async()=>{
    const o={at:"mac"}, w=await world(o), why=async()=>(await placeStatus(w.id,w.owner)).choices.map(c=>String(c.why)).sort(); await grantLease(itemsPool,await w.driver.resolve(w.id));
    assert.equal(await w.driver.confirm(w.id),"confirmed"); assert.deepEqual(await why(),["here","null","null"]);
    w.mac.type(w.id,turn(w.conv,"더","더 했다")); w.mac.log.length=0; o.talkMax=10;
    assert.equal((await w.driver.confirm(w.id)).code,"too-long"); assert.deepEqual(w.mac.log.filter(x=>["read","files"].includes(x)),[],"대화도 폴더도 가져오지 않는다");
    assert.deepEqual(await why(),["here","too-long","too-long"]); assert.notEqual((await w.go(w.pc)).status,"reserved"); assert.equal(await w.stage(),undefined);
    w.mac.online=false; assert.ok(!(await why()).includes("too-long"));
  },
  "기록을 남기지 않기로 한 세션은 옮기지도 이어받지도 않고, 대화와 파일을 중앙에 두지 않는다":async()=>{
    const w=await world({at:"mac"}), files=async()=>Number((await one(itemsPool,"SELECT count(*) AS n FROM org_execution_files WHERE run_ref=$1",[w.id])).n); w.mac.off=true; w.keep.on=false;
    assert.equal(await w.driver.resolve(w.id),null); assert.equal(await w.driver.confirm(w.id),"skipped"); assert.notEqual((await w.go(w.central)).status,"reserved"); assert.deepEqual([await w.logs(),await files()],[[],0]);
    // 도는 도중에 바뀌었다. 끊겨도 이어받지 않고, 임대만 없애 돌아온 컴퓨터가 하던 대로 쓰게 한다. 회수하면 그 세션이 꺼진다.
    w.mac.off=false; w.keep.on=true; const a=await w.driver.resolve(w.id); await grantLease(itemsPool,a); assert.equal(await w.driver.confirm(w.id),"confirmed"); const saved=[await w.logs(),await files()]; assert.equal(saved[1],1);
    w.mac.type(w.id,turn(w.conv,"남기지 마","네")); w.mac.disk.set("notes.md","둘째 판"); w.keep.on=false; assert.equal(await w.driver.unkept(w.id),true); assert.equal(await w.driver.confirm(w.id),"skipped");
    w.phases.idle=false; w.mac.online=false; await w.lease(-60_000); assert.equal(await takeOver(await leaseOf(w.id)),"unavailable"); assert.equal(await leaseOf(w.id),null); assert.equal(await lastTransfer(w.id),null); assert.deepEqual([await w.logs(),await files()],saved);
  },
  // 격리 실행의 훅은 제 컴퓨터의 이름을 몰라 중앙의 이름으로 올렸다. 서버가 이름을 채우기 전에 쌓인 기록이다(#6820).
  "중앙의 이름으로 남은 기록은 그 자리의 이름으로 옮겨 쓰고 이어서 옮긴다. 내용이 다르면 따로 두고 다시 채우며, 남의 기록은 건드리지 않는다":async()=>{
    const old=async(data,owner)=>{ const w=await world({at:"mac"}), a=await w.driver.resolve(w.id); w.mac.off=true; await grantLease(itemsPool,a);
      await appendSessionLog({nodeId:"",sessionId:w.conv,atOffset:0,data:data??w.mac.alive(w.id).text,harness:"claude",owner:owner??w.owner}); return w; };
    const w=await old(), text=w.mac.alive(w.id).text; assert.equal(await w.driver.confirm(w.id),"confirmed"); assert.deepEqual(await w.logs(),[["pgt-mac",text.length]]);
    assert.equal((await w.go(w.central)).status,"reserved"); await w.until(async()=>await w.stage()==="running","중앙에서 재개");
    assert.deepEqual([w.where(),w.central.alive(w.id).text,await w.logs()],[["central"],text,[["",text.length]]]);
    // 쉬는 세션을 곧바로 옮긴다. 임대를 확인한 적이 없어도 된다.
    const rest=await old(); assert.equal((await rest.go(rest.central)).status,"reserved"); await rest.until(async()=>await rest.stage()==="running","쉬던 세션도 옮긴다"); assert.deepEqual(rest.where(),["central"]);
    const other=turn("x","갈라진 말","갈라진 답"), split=await old(other); assert.equal(await split.driver.confirm(split.id),"confirmed");
    const [[here,bytes],[aside]]=await split.logs(); assert.deepEqual([here,bytes],["pgt-mac",split.mac.alive(split.id).text.length]);
    assert.match(aside,/^replaced:/); assert.deepEqual((await readSessionLog(aside,split.conv,0)).data.subarray(0,other.length),other,"갈라진 말은 지우지 않는다");
    const theirs=await old(null,"pgt-stranger"); assert.equal((await theirs.driver.confirm(theirs.id)).code,"unrecorded"); assert.deepEqual((await theirs.logs()).map(([n])=>n),[""]);
  },
  "한 번도 기록이 올라오지 않은 세션과, 그 컴퓨터가 기록을 껐다고 한 세션은 중앙에 두지 않는다. 멈춘 턴처럼 훅이 올리지 못한 것은 채운다":async()=>{
    const w=await world({at:"mac"}), a=await w.driver.resolve(w.id), files=async()=>Number((await one(itemsPool,"SELECT count(*) AS n FROM org_execution_files WHERE run_ref=$1",[w.id])).n); await grantLease(itemsPool,a);
    w.mac.off=true; assert.equal(await w.driver.recorded(a),false); assert.equal((await w.driver.confirm(w.id)).code,"unrecorded"); assert.deepEqual([await w.logs(),await files()],[[],0]);
    w.mac.off=false; assert.equal(await w.driver.confirm(w.id),"confirmed"); assert.equal(await w.driver.recorded(a),true);
    // 사람이 멈췄거나 사용 한도로 끝난 턴은 훅이 올리지 않는다. 기록을 끈 것이 아니다. 여기서 막으면 멈춘 뒤에 컴퓨터를 바꿀 수 없다.
    w.mac.off=true; w.mac.type(w.id,turn(w.conv,"하다가 멈춘 말","하던 답")); assert.equal(await w.driver.confirm(w.id),"confirmed"); assert.equal((await w.logs())[0][1],w.mac.alive(w.id).text.length);
    // 그 컴퓨터에 기록을 끈 표식이 있으면 아무것도 두지 않고, 옮기지도 않는다. 옮기면 표식이 따라가지 않는다.
    const saved=[await w.logs(),await files()]; w.mac.type(w.id,turn(w.conv,"이제 기록하지 마","네")); w.mac.disk.set("notes.md","둘째 판"); w.mac.fail.prepareTransfer=()=>({ok:false,code:"unmeasurable",reason:"not-kept",at:Date.now()});
    assert.equal((await w.driver.confirm(w.id)).code,"not-kept"); assert.equal((await w.go(w.central)).status,"reserved"); await w.until(async()=>(await placeStatus(w.id,w.owner)).failed,"기다려도 풀리지 않아 접힘");
    assert.deepEqual(w.where(),["mac"]); assert.equal((await placeStatus(w.id,w.owner)).failed.detail.code,"not-kept"); assert.deepEqual([await w.logs(),await files()],saved);
    // 옮기기로 한 다음 조직이 기록을 껐다. 아직 떠나지 않았으면 재지 않고 접는다. 끊겨도 이어받지 않는다.
    w.mac.fail={}; w.phases.idle=false; assert.equal((await w.go(w.central)).status,"reserved"); w.phases.idle=true; w.keep.on=false; await transferAtBoundary({session:w.id}); assert.deepEqual([await w.stage(),w.where()],[undefined,["mac"]]); assert.deepEqual([await w.logs(),await files()],saved); w.mac.online=false; await w.lease(-60_000); assert.equal(await takeOver(await leaseOf(w.id)),"unavailable"); assert.equal(await leaseOf(w.id),null);
  },
  "대화를 완전히 지우면 이어받으려고 둔 사본과 장부에 남은 명령의 글도 지워진다":async()=>{
    const w=await world({at:"mac"}), a=await w.driver.resolve(w.id), left=async()=>[await w.logs(),Number((await one(itemsPool,"SELECT count(*) AS n FROM org_execution_files WHERE run_ref=$1",[w.id])).n),Number((await one(itemsPool,"SELECT count(*) AS n FROM org_execution_confirm WHERE run_ref=$1",[w.id])).n)];
    await sql("INSERT INTO org_session_conv(box_id,conv_uuid,owner) VALUES ($1,$2,$3)",[w.id,w.conv,w.owner]); await grantLease(itemsPool,a); assert.equal(await w.driver.confirm(w.id),"confirmed"); assert.deepEqual((await left()).slice(1),[1,1]);
    await sql("INSERT INTO org_execution_effect(run_ref,op,attempt,intent_hash,call_id,label) VALUES ($1,1,$1,'h1','c1','git push origin 비밀-가지')",[w.id]);
    await purgeSessionLog("pgt-mac",w.conv,w.owner); assert.deepEqual(await left(),[[],0,0]); assert.deepEqual((await sql("SELECT label,intent_hash FROM org_execution_effect WHERE run_ref=$1",[w.id])).rows,[{label:"",intent_hash:"h1"}],"되풀이를 막는 지문은 남는다");
    await sql("DELETE FROM session_purged WHERE session_id=$1",[w.conv]);
  },
  "떠나지 못하고 접히면 사람이 고른 것은 화면에, AI가 청한 것은 대화에 까닭을 남기고 하던 자리에서 잇는다":async()=>{
    const stuck=async o=>{ const w=await world(); w.mac.isolated=true; w.central.fail.files=async()=>({state:"done",result:{ok:false,code:"git-operation",path:"app"}}); await w.go(w.mac,o); await w.until(async()=>(await placeStatus(w.id,w.owner)).move?.held?.code==="files","보류");
      await w.say("기다리던 말","queued"); await sql("UPDATE org_execution_transfer SET payload=jsonb_set(payload,'{seat,expiresAt}','1') WHERE run_ref=$1",[w.id]); await w.until(async()=>{ await recoverTransfers(); return (await one(itemsPool,"SELECT stage FROM org_execution_transfer WHERE run_ref=$1 ORDER BY id DESC LIMIT 1",[w.id])).stage==="aborted"; },"접힘"); return w; };
    const a=await stuck({}), s=await placeStatus(a.id,a.owner); assert.deepEqual([s.move,s.failed.toName,s.failed.detail],[null,"mac",{code:"files",detail:{code:"git-operation",path:"app"}}]); assert.deepEqual(await a.inbox(),[["queued","기다리던 말"]]);
    assert.deepEqual([a.where(),a.central.alive(a.id).frozen],[["central"],false]); await sql("UPDATE org_execution_transfer SET updated_at=now()-interval '2 hours' WHERE run_ref=$1",[a.id]); assert.equal((await placeStatus(a.id,a.owner)).failed,undefined);
    const b=await stuck({chosen:undefined,remaining:"보고서 마무리"}), [first,next]=await b.inbox(); assert.match(first[1],/^\[라이블리\] 다른 컴퓨터로 옮기지 못했습니다\(병합이나 리베이스를 하던 저장소가 있습니다: app\)\..*이어서 할 일: 보고서 마무리/); assert.equal(next[1],"기다리던 말"); assert.equal((await placeStatus(b.id,b.owner)).failed,undefined);
    // 사양만 바꾸는 것도 같다. 사람이 고른 것이 잘 됐으면 쉬던 AI에 말을 걸지 않는다.
    const spec=async(o,ok)=>{ const w=await world(); if (!ok) w.central.sessions.get(w.id).jobs=["node dev.js"]; assert.equal((await requestRespec(w.id,undefined,w.owner,{memMb:600,reason:"memory-in-use",...o})).status,"reserved");
      if (!ok) { await w.until(async()=>(await placeStatus(w.id,w.owner)).move?.held?.code==="jobs","보류"); await sql("UPDATE org_execution_transfer SET payload=jsonb_set(payload,'{seat,expiresAt}','1') WHERE run_ref=$1",[w.id]); }
      await w.until(async()=>{ await recoverTransfers(); return ["aborted","running"].includes((await one(itemsPool,"SELECT stage FROM org_execution_transfer WHERE run_ref=$1 ORDER BY id DESC LIMIT 1",[w.id])).stage); },"끝남"); return w; };
    const p=await spec({chosen:true}), f=(await placeStatus(p.id,p.owner)).failed; assert.deepEqual([f.respec,f.detail.code,await p.inbox()],[true,"jobs",[]]);
    const ai=await spec({}); assert.match((await ai.inbox())[0][1],/^\[라이블리\] 요청한 사양으로 다시 열지 못했습니다\(백그라운드 작업이 끝나지 않았습니다\)/); assert.equal((await placeStatus(ai.id,ai.owner)).failed,undefined);
    const good=await spec({chosen:true},true); assert.deepEqual([good.where(),await good.inbox(),(await placeStatus(good.id,good.owner)).failed],[["central"],[],undefined]);
    // 사람이 그만두라고 한 것에는 아무 말도 하지 않는다.
    const c=await world(); c.mac.isolated=true; c.phases.idle=false; assert.equal((await c.go(c.mac,{chosen:undefined})).status,"reserved"); assert.equal(await cancelTransfer(c.id,c.owner),"cancelled"); assert.deepEqual([await c.inbox(),(await placeStatus(c.id,c.owner)).failed],[[],undefined]);
  },
  "기다려도 풀리지 않는 까닭이면 예약이 끝나기를 기다리지 않고 접어 어느 컴퓨터의 무엇 때문인지 남긴다. 풀릴 수 있는 까닭이면 기다린다 (#6895)":async()=>{
    const fail=async(at,result,o)=>{ const w=await world(); w.mac.isolated=true; w[at].fail.files=async()=>({state:"done",result:{ok:false,...result}}); assert.equal((await w.go(w.mac,o)).status,"reserved"); return w; };
    for (const [at,result] of [["central",{code:"broken-repo",path:"app"}],["central",{code:"too-large"}],["mac",{code:"no-git"}]]) {
      const w=await fail(at,result); await w.until(async()=>(await placeStatus(w.id,w.owner)).failed,result.code); const s=await placeStatus(w.id,w.owner);
      assert.deepEqual([s.move,s.failed.detail],[null,{code:"files",detail:result,...(at==="mac" ? {there:true} : {})}]); assert.deepEqual([w.where(),w.central.alive(w.id).frozen,await inputClosed(w.id)],[["central"],false,false],"하던 자리에서 그대로 쓴다");
    }
    const ai=await fail("central",{code:"broken-repo",path:"app"},{chosen:undefined,remaining:"보고서 마무리"}); await ai.until(async()=>(await ai.inbox()).length,"AI에게 알림");
    assert.match((await ai.inbox())[0][1],/^\[라이블리\] 다른 컴퓨터로 옮기지 못했습니다\(지금 일하는 저장소의 git 정보가 망가져 있습니다: app\)\..*이어서 할 일: 보고서 마무리/);
    for (const code of ["git-operation","git-failed","network"]) {
      const w=await fail("central",{code}); await w.until(async()=>(await placeStatus(w.id,w.owner)).move?.held?.code==="files","보류"); await recoverTransfers(); const {move}=await placeStatus(w.id,w.owner);
      assert.deepEqual([move.stage,move.held],["reserved",{code:"files",detail:{code}}]); delete w.central.fail.files; await carried(w); assert.deepEqual(w.where(),["mac"],code);
    }
  },
  "git 정보가 망가져 두고 온 저장소가 있으면 옮긴 자리의 AI에게 알린다. 없으면 말을 걸지 않는다 (#6895)":async()=>{
    const gone=path=>({path,reason:"other-session",unreadable:true});
    for (const broken of [["app/api"],[]]) {
      const w=await world(); w.central.skipped=broken.map(gone); await w.go(w.mac); await w.until(async()=>(await lastTransfer(w.id))?.stage==="running" && (await moveNote((await lastTransfer(w.id)).id)).told,"도착"); const said=await w.inbox();
      if (broken.length) assert.match(said[0][1],/^\[라이블리\] 실행하는 컴퓨터를 옮겼습니다\(central → mac\)[^]*git 정보가 망가져 옮기지 못한 저장소가 있습니다\(app\/api\)\. central에 그대로 있고/); else assert.deepEqual(said,[]);
    }
    // 끊긴 컴퓨터에서 쉬던 세션을 이어받을 때도 같다.
    const w=await world({at:"mac"}); knows(w); w.mac.skipped=[gone("app/api")]; await grantLease(itemsPool,await w.driver.resolve(w.id)); assert.equal(await w.driver.confirm(w.id),"confirmed"); w.mac.online=false; await w.lease(-60_000);
    await w.go(w.pc); await w.until(async()=>(await w.inbox()).length,"알림"); assert.match((await w.inbox())[0][1],/^\[라이블리\] mac의 연결이 끊겨 pc에서 이어갑니다\.[^]*저장소가 있습니다\(app\/api\)\. mac에 그대로 있고/);
  },
  "고른 자리나 사양으로 열지 못해 돌리면 AI가 청한 것은 하던 일을 이으라고, 사람이 고른 것은 사용자에게 알리라고 말한다":async()=>{
    const refuse=()=>({state:"refused",code:"create"}), broken=w=>w.until(async()=>["starting","stopped"].includes(await w.stage()),"기동 실패"), told=async w=>{ await w.until(async()=>(await moveNote((await lastTransfer(w.id)).id)).told,"도착"); const [first,...more]=(await w.inbox()).map(([,t])=>t); assert.deepEqual(more,[]); return first; };
    const says=(text,chosen,to,rest="이어서")=>assert.match(text,chosen ? new RegExp(`^\\[라이블리\\] 사용자가 고른 컴퓨터나 사양으로 열지 못해 ${to}[^]*사용자에게 이 사실을 알려 주세요\\. 하던 일이 없었으면 새로 시작하지 마세요\\.$`) : new RegExp(`${to}[^]*이어서 할 일: ${rest}$`));
    for (const chosen of [undefined,true]) {
      // 중앙이 받지 못해 떠나온 맥으로 돌아간다. 맥은 격리하지 않은 컴퓨터라 AI가 고를 수는 없지만 돌아갈 수는 있다.
      const w=await world({at:"mac"}); await grantLease(itemsPool,await w.driver.resolve(w.id)); w.central.fail.start=refuse; await w.go(w.central,{chosen}); await broken(w); await giveUp(w,"맥으로 돌아감");
      const m=await lastTransfer(w.id); assert.deepEqual([w.where(),!!m.request.chosen,m.to.place.id,w.mac.alive(w.id).asIs],[["mac"],!!chosen,"pgt-mac",true]); says(await told(w),chosen,"mac에서 원래 사양으로 다시 열었습니다");
      // 고른 PC가 받지 못해 중앙으로 돌린 것도 같다.
      const v=await world({at:"mac"}); v.pc.isolated=true; await grantLease(itemsPool,await v.driver.resolve(v.id)); v.pc.fail.start=refuse; await v.go(v.pc,{chosen}); await broken(v); await giveUp(v,"중앙에서 재개"); assert.deepEqual([v.where(),v.central.alive(v.id).asIs],[["central"],true]);
      says(await told(v),chosen,chosen ? "central에서 다시 열었습니다" : "옮겼습니다\\(mac → central\\)");
      // 노드와 중앙에서 사양을 바꾸려다 안 된 것. 자리가 그대로라 화면은 말하지 않는다.
      for (const at of ["mac","central"]) { const r=await world({at}), c=r[at]; c.isolated=true; if (at==="mac") await grantLease(itemsPool,await r.driver.resolve(r.id)); c.fail.reserve=async a=>{ c.want=a.need.memMb; }; c.fail.start=async(a,run)=>c.want ? refuse() : run();
        assert.equal((await requestRespec(r.id,undefined,r.owner,{memMb:2304,reason:"memory-in-use",...(chosen ? {chosen} : {})})).status,"reserved"); await broken(r); await giveUp(r,"원래 사양"); assert.deepEqual(r.where(),[at]); says(await told(r),chosen,at+"에서 원래 사양으로 다시 열었습니다","사양을 바꾼 뒤 이어서 진행한다"); }
    }
  },
  "하던 일을 이으라는 말을 넣는 이동이면 오래된 대화를 줄일지 묻지 않고 연다. 사람이 고른 이동이면 종전대로 묻는다":async()=>{
    const arrived=async(w,c)=>{ await w.until(async()=>await w.stage()==="running","도착"); return c.alive(w.id).asIs; };
    const picked=await world(); await picked.go(picked.mac); assert.equal(await arrived(picked,picked.mac),undefined);
    const asked=await world(); asked.mac.isolated=true; await asked.go(asked.mac,{chosen:undefined}); assert.equal(await arrived(asked,asked.mac),true,"AI가 청했다");
    // 끊긴 자리를 이어받으면 사람이 골랐어도 안내가 들어간다.
    const cut=await cutOff(); await cut.go(cut.pc); assert.equal(await arrived(cut,cut.pc),true,"끊긴 컴퓨터에서 골랐다");
    const lost=await world({at:"mac"}); knows(lost); lost.phases.idle=false; await grantLease(itemsPool,await lost.driver.resolve(lost.id)); assert.equal(await lost.driver.confirm(lost.id),"confirmed");
    lost.mac.online=false; await lost.lease(-60_000); await takeOver(await leaseOf(lost.id)); assert.equal(await arrived(lost,lost.central),true,"저절로 이어받았다");
  },
  "원본의 입력을 막은 다음 온 말은 원본에 치지 않고, 치는 중인 말이 있으면 떠나지 않는다":async()=>{
    const w=await world(); let open; const gate=new Promise(r=>{ open=r; }); w.mac.fail.files=async()=>{ await gate; };
    const typing=await w.say("치는 중","sending"); await w.go(w.mac);
    await w.until(async()=>(await placeStatus(w.id,w.owner)).move?.held?.code==="sending","보내는 중"); assert.equal(await inputClosed(w.id),true,"곧 다시 해 볼 것이라 그사이 온 말은 줄에 둔다"); assert.ok(!w.central.alive(w.id).frozen);
    await sql("UPDATE org_session_outbox SET status='delivered' WHERE id=$1",[typing]); const pass=recoverTransfers();
    await w.until(async()=>w.mac.log.includes("files"),"파일을 받는 중"); assert.equal(await w.stage(),"reserved"); assert.equal(await inputClosed(w.id),true,"실행권을 거두기 전이라도 원본은 이미 막혀 있다");
    open(); await pass; await w.until(async()=>await w.stage()==="running","재개"); assert.equal(await inputClosed(w.id),false);
    // AI가 청한 이동이면 하던 대로 바로 연다.
    const v=await world(); v.mac.isolated=true; await v.say("치는 중","sending"); await v.go(v.mac,{chosen:undefined}); await v.until(async()=>(await placeStatus(v.id,v.owner)).move?.held?.code==="sending","보내는 중"); await v.until(async()=>!await inputClosed(v.id),"까닭을 적고 곧 연다",2);
  },
  "정비가 줄의 말을 집었다 놓는 사이와 겹쳐도 옛 자리로 보내지 않는다":async()=>{
    // 재는 동안 집혀 있던 말은 확정할 때 보인다. 놓은 다음 다시 해 보면 떠난다.
    const w=await world(), said=await w.say("기다리는 말","queued"), set=to=>sql("UPDATE org_session_outbox SET status=$2 WHERE id=$1",[said,to]);
    w.central.fail.prepareTransfer=async()=>{ delete w.central.fail.prepareTransfer; await set("sending"); };
    await w.go(w.mac); await w.until(async()=>(await placeStatus(w.id,w.owner)).move?.held?.detail?.code==="sending","확정하지 못함"); await w.until(()=>!w.central.alive(w.id).frozen,"원본은 멈춰 두지 않는다");
    assert.deepEqual([await inputClosed(w.id),got(w)],[true,[]]); await set("queued"); await carried(w); await w.until(()=>got(w).length,"전함"); assert.deepEqual(got(w),["mac"]);
  },
  "쉬는 세션을 고르면 재기 전부터 옛 자리의 입력을 닫는다. 그때 보낸 말은 도착한 다음 새 자리에서만 돈다":async()=>{
    // 켜 둔 채 쉬는 세션과, 쓰지 않아 회수된 세션이 같다.
    for (const off of [false,true]) {
      const w=await world(), open=paused(w);
      if (off) w.central.sessions.delete(w.id);
      assert.equal((await w.go(w.mac)).status,"reserved"); assert.equal(await inputClosed(w.id),true,"답하는 순간 이미 닫혀 있다"); assert.equal((await placeStatus(w.id,w.owner)).move.sealed,true,"화면도 안다");
      await w.say("바꾸기를 누르고 바로 보낸 말","queued"); open(); await w.until(async()=>await w.stage()==="running" && got(w).length,"맥에서 재개");
      assert.deepEqual([got(w),await inputClosed(w.id),w.where()],[["mac"],false,["mac"]],"옛 자리에는 한 번도 전하지 않는다");
    }
  },
  "답하는 중에 고른 이동과 AI가 청한 이동은 턴이 끝날 때까지 입력을 닫지 않는다":async()=>{
    const w=await world(); w.phases.idle=false; await w.go(w.mac); await recoverTransfers(); assert.deepEqual([await inputClosed(w.id),(await placeStatus(w.id,w.owner)).move.sealed],[false,undefined]);
    const v=await world(), open=paused(v); v.mac.isolated=true;
    await v.go(v.mac,{chosen:undefined}); assert.equal(await inputClosed(v.id),false); open(); await v.until(async()=>await v.stage()==="running","맥에서 재개");
  },
  "잠깐이면 풀리는 까닭이면 닫은 채 다시 해 보고, 오래 걸리는 까닭이면 풀어 원래 자리로 전한다":async()=>{
    // 재는 사이 꺼 둔 세션이 깨어났다. 곧 다시 재면 된다.
    const w=await world(); let n=0; w.central.fail.prepareTransfer=async()=>n++ ? undefined : {ok:false,code:"unmeasurable",reason:"file-changed",at:Date.now()};
    await w.say("기다리는 말","queued"); await w.go(w.mac); await w.until(async()=>(await placeStatus(w.id,w.owner)).move?.held?.code==="file-changed","다시 해 볼 까닭"); await w.until(()=>!w.central.alive(w.id).frozen,"원본은 멈춰 두지 않는다");
    assert.deepEqual([await inputClosed(w.id),got(w)],[true,[]]); await carried(w); await w.until(()=>got(w).length,"전함"); assert.deepEqual(got(w),["mac"]);
    // 끝날 때를 알 수 없는 작업이 남아 있다. 말을 붙들어 두지 않는다.
    const v=await world(); v.central.alive(v.id).jobs=["node dev.js"]; await v.say("기다리는 말","queued"); await v.go(v.mac); await v.until(()=>got(v).length,"풀림");
    assert.deepEqual([await inputClosed(v.id),got(v),(await placeStatus(v.id,v.owner)).move.sealed],[false,["central"],undefined]);
    // 잠깐이면 될 까닭도 되풀이되면 푼다.
    const u=await world(); u.central.fail.prepareTransfer=async()=>({ok:false,code:"unmeasurable",reason:"file-changed",at:Date.now()}); await u.say("기다리는 말","queued"); await u.go(u.mac);
    await u.until(async()=>{ await recoverTransfers(); return got(u).length; },"되풀이되면 푼다",10); assert.deepEqual([await inputClosed(u.id),got(u)[0]],[false,"central"]);
  },
  "닫아 둔 사이 원래 자리에서 턴이 시작되면 풀고, 그 턴이 끝난 다음 옮긴다":async()=>{
    const w=await world(); let n=0; w.central.fail.prepareTransfer=async()=>n++ ? undefined : {ok:false,code:"unmeasurable",reason:"file-changed",at:Date.now()};
    await w.go(w.mac); await w.until(async()=>(await placeStatus(w.id,w.owner)).move?.held?.code==="file-changed","다시 해 볼 까닭"); assert.equal(await inputClosed(w.id),true);
    w.phases.idle=false; await w.until(async()=>{ await recoverTransfers(); return got(w).length; },"터미널에서 바로 친 말이 돌고 있다"); assert.deepEqual([await inputClosed(w.id),got(w)],[false,["central"]]);
    w.phases.idle=true; assert.equal(await transferAtBoundary({session:w.id}),true); assert.deepEqual([await w.stage(),w.where()],["running",["mac"]]);
  },
  "닫은 입력을 푸는 사이 그 턴이 끝났다고 알려 와도 놓치지 않는다. 다 푼 다음 바로 옮긴다":async()=>{
    const w=await world(); let n=0, ask, answer; const asked=new Promise(f=>{ ask=f; }), gate=new Promise(f=>{ answer=f; }); w.central.fail.prepareTransfer=async()=>n++ ? undefined : {ok:false,code:"unmeasurable",reason:"file-changed",at:Date.now()};
    await w.go(w.mac); await w.until(async()=>(await one(itemsPool,"SELECT note->>'tries' AS n FROM org_execution_transfer WHERE run_ref=$1",[w.id])).n==="1","첫 시도가 끝남");
    // 터미널에서 바로 친 말로 턴이 시작돼 입력을 푸는데, 그 컴퓨터가 늦게 답한다.
    w.phases.idle=false; w.central.fail.resume=async()=>{ delete w.central.fail.resume; ask(); await gate; }; const opening=recoverTransfers(); await asked;
    w.phases.idle=true; const ended=transferAtBoundary({session:w.id}); await new Promise(f=>setTimeout(f,50)); assert.equal(await w.stage(),"reserved"); answer();
    assert.equal(await ended,true); assert.deepEqual([await w.stage(),w.where()],["running",["mac"]]); await opening;
  },
  "취소하거나 접히면 닫아 둔 입력을 풀고 기다리던 말을 원래 자리로 전한다":async()=>{
    const w=await world(), open=paused(w);
    await w.say("기다리는 말","queued"); await w.go(w.mac); assert.equal(await inputClosed(w.id),true); assert.equal(await cancelTransfer(w.id,w.owner),"cancelled"); assert.deepEqual([await inputClosed(w.id),got(w)],[false,["central"]]);
    const thawed=()=>w.central.log.filter(x=>x==="resume").length, n=thawed(); open(); await w.until(()=>thawed()>n,"재던 일이 끝나고 원본을 풂"); assert.deepEqual([w.where(),await inputClosed(w.id),!!w.central.alive(w.id).frozen],[["central"],false,false],"재는 사이 취소해도 원본은 멈춘 채 남지 않는다");
  },
  "이미 고른 컴퓨터를 다시 누르면 다음 확인을 기다리지 않고 바로 다시 해 본다":async()=>{
    const w=await world(); w.central.alive(w.id).jobs=["node dev.js"]; await w.go(w.mac); await w.until(async()=>(await placeStatus(w.id,w.owner)).move?.held?.code==="jobs","작업 대기"); await w.until(async()=>!await inputClosed(w.id),"풀림");
    w.central.alive(w.id).jobs=[]; const open=paused(w); assert.equal((await w.go(w.mac)).status,"reserved"); assert.equal(await inputClosed(w.id),true,"다시 누른 순간에도 닫는다"); open(); await w.until(async()=>await w.stage()==="running","맥에서 재개");
  },
  "옮기지 못하게 되면 막았던 입력을 풀고 기다리던 말을 다시 보낸다":async()=>{
    const w=await world(); w.mac.isolated=true; w.mac.disk.set("notes.md","맥에만 있는 수정"); await w.go(w.mac,{chosen:undefined});
    await w.until(async()=>(await placeStatus(w.id,w.owner)).move?.held?.code==="file-conflict","충돌"); await w.until(async()=>got(w).length,"풀림"); assert.equal(await inputClosed(w.id),false);
    assert.equal(got(w).at(-1),"central");
  },
  "이어 갈 말을 넣기 직전에 게이트웨이가 죽어도 다음 정비가 넣는다":async()=>{
    const w=await world(), finished=w.backend.finished; let died=false;
    w.backend.finished=async(...a)=>{ if (!died) { died=true; throw Error("게이트웨이가 다시 떴다"); } return finished(...a); };
    await w.say("기다리던 말","queued"); await w.go(w.mac); await w.until(async()=>await w.stage()==="running","재개"); await w.until(()=>died,"죽음");
    const mine=()=>w.delivered.filter(([id])=>id===w.id);
    w.delivered.length=0; await recoverTransfers(); assert.deepEqual(mine(),[[w.id,"mac"]],"새 자리에서 입력함을 비운다");
    w.delivered.length=0; await recoverTransfers(); assert.deepEqual(mine(),[],"한 번 넣은 이동은 다시 집지 않는다");
  },
  "버린 목적지에는 임대가 남지 않고, 원문을 옮긴 직후 멈췄어도 다른 자리에서 잇는다":async()=>{
    const w=await world(), settle=w.backend.settle; let died=false;
    w.backend.settle=async m=>{ await settle(m); if (!died) { died=true; w.mac.online=false; throw Error("게이트웨이와 맥이 함께 멈췄다"); } };
    const text=w.central.alive(w.id).text; await w.go(w.mac); await w.until(()=>died,"멈춤");
    assert.equal((await leaseOf(w.id)).revoked,false); assert.deepEqual((await w.logs()).map(([n])=>n),["pgt-mac"],"원문은 이미 새 자리의 것이다");
    await w.lease(-60_000); await giveUp(w,"다른 자리에서 재개");
    const m=await lastTransfer(w.id); assert.deepEqual([m.stage,m.to.place.kind],["running","central"]); assert.deepEqual(w.central.alive(w.id).text,text);
    assert.equal((await leaseOf(w.id)).revoked,true); assert.deepEqual((await w.logs()).map(([n])=>n),[""]);
  },
  "임대를 두지 않던 세션도 옮기는 동안에는 두어, 도중에 꺼진 원본을 기다리다 멈추지 않는다":async()=>{
    const w=await world({at:"mac",project:null}); assert.equal(await leaseOf(w.id),null);
    w.mac.fail.stop=async()=>{ w.mac.online=false; throw Error("꺼짐"); };
    await w.go(w.pc); await w.until(async()=>await w.stage()==="fenced","실행권 회수"); await recoverTransfers(); assert.equal(await w.stage(),"fenced");
    await w.lease(-20_000); await carried(w); assert.ok(w.pc.alive(w.id));
    // 옮기지 않기로 하면 임대도 사라진다.
    const v=await world({at:"mac",project:null}); v.mac.alive(v.id).jobs=["하던 작업"]; await v.go(v.pc); await v.until(async()=>(await placeStatus(v.id,v.owner)).move?.held,"작업 대기");
    assert.ok(await leaseOf(v.id)); await cancelTransfer(v.id,v.owner); await v.until(async()=>!await leaseOf(v.id),"임대 거둠");
  },
  "뜰 자리를 먼저 잡고, 자리가 없으면 옮기지 않으며, 그만두면 돌려준다":async()=>{
    const w=await world(); w.mac.full=true; assert.equal((await w.go(w.mac)).status,"unavailable"); assert.ok(!w.central.alive(w.id).frozen); w.mac.full=false;
    w.phases.idle=false; assert.equal((await w.go(w.mac)).status,"reserved"); assert.equal(w.mac.seats.size,1); assert.equal(await cancelTransfer(w.id,w.owner),"cancelled"); assert.equal(w.mac.seats.size,0,"예약을 돌려준다");
    // 예약한 뒤 그 컴퓨터의 에이전트가 다시 떠 예약이 사라졌다. 띄우기 직전에 다시 받는다.
    assert.equal((await w.go(w.mac)).status,"reserved"); w.mac.seats.clear(); w.phases.idle=true; await transferAtBoundary({session:w.id}); assert.equal(await w.stage(),"running"); assert.equal(w.mac.seats.size,0,"쓴 예약은 남지 않는다");
    // 원본을 끝낸 다음 자리가 차 있으면 까닭을 남기고 기다린다.
    w.pc.fail.files=async()=>{ delete w.pc.fail.files; w.pc.full=true; }; await w.go(w.pc); await w.until(async()=>(await placeStatus(w.id,w.owner)).move?.held?.code==="no-room","자리 없음"); assert.deepEqual(w.where(),[]);
    w.pc.full=false; await carried(w); assert.deepEqual(w.where(),["pc"]);
    // 상한을 걸 수 없는 컴퓨터의 «여유 부족»은 짐작이다. 새 세션처럼 막지 않는다.
    w.mac.full="soft"; assert.equal((await w.go(w.mac)).status,"reserved"); await w.until(async()=>await w.stage()==="running" && w.where()[0]==="mac","예약 없이 재개");
    assert.equal(w.mac.alive(w.id).reportAttempt,w.mac.alive(w.id).attempt,"예약 없이 옮겨도 새 시도 번호를 단계 보고에 전달한다");
    // 컨테이너로 띄우는 자리는 작업 폴더를 풀 때 먼저 연다. 띄울 때 그 예약을 그대로 댄다.
    w.central.opened=new Map(); await w.go(w.central); await w.until(async()=>w.where()[0]==="central","중앙에서 재개"); assert.ok(w.central.opened.size); assert.equal(w.central.seats.size,0,"쓰지 않은 예약이 남지 않는다");
    assert.equal(w.central.alive(w.id).reportAttempt,w.central.alive(w.id).attempt,"미리 연 자리도 실제 시도 번호를 전달한다");
  },
  "세션을 컨테이너로 띄우는 컴퓨터에는 작업 폴더를 풀려고 연 자리에 그대로 띄운다. 도중에 다시 해도 쓰지 않은 예약이 남아 임대를 막지 않는다":async()=>{
    const w=await world(); w.mac.opened=new Map(); assert.equal((await w.go(w.mac)).status,"reserved"); await w.until(async()=>await w.stage()==="running","맥에서 재개"); assert.deepEqual(w.where(),["mac"]); assert.equal(w.mac.seats.size,0); assert.equal((await leaseOf(w.id)).attempt,(await w.driver.resolve(w.id)).attempt);
    const v=await world(); v.pc.opened=new Map(); let n=0; v.pc.fail.commit=(_a,go)=>++n<2 ? {ok:false,code:"corrupt"} : go(); await v.go(v.pc); await v.until(async()=>{ await recoverTransfers(); return await v.stage()==="running"; },"윈도우에서 재개"); assert.deepEqual(v.where(),["pc"]); assert.ok(n>=2);
  },
  "사양만 바꾸면 턴이 끝난 뒤 같은 자리에서 새 시도로 다시 열고, 이어 갈 말을 한 번 넣는다":async()=>{
    const w=await world(), before=await w.driver.resolve(w.id), asked=[]; w.central.fail.reserve=async a=>{ asked.push(a.need); }; w.phases.idle=false;
    const r=await requestRespec(w.id,undefined,w.owner,{memMb:2304,reason:"memory-in-use"}); assert.deepEqual([r.status,r.appliesAt],["reserved","next-turn"]);
    w.phases.idle=true; await transferAtBoundary({session:w.id}); assert.equal(await w.stage(),"running"); assert.deepEqual(w.where(),["central"]);
    assert.ok(asked.length>=2 && asked.every(n=>n.memMb===2304),"예약과 기동이 같은 사양이다"); assert.notEqual((await w.driver.resolve(w.id)).attempt,before.attempt); assert.equal(await attemptCanWrite(before),false);
    const [box]=await w.inbox(); assert.match(box[1],/요청한 사양으로 central에서 다시 열었습니다/);
    // 새 사양으로 끝내 열리지 않으면 같은 자리에서 원래 사양으로 잇는다.
    const v=await world(); v.central.fail.start=async(a,run)=>v.central.want ? {state:"refused",code:"create"} : run(); v.central.fail.reserve=async a=>{ v.central.want=a.need.memMb; };
    await requestRespec(v.id,undefined,v.owner,{memMb:2304,reason:"memory-in-use"}); await v.until(async()=>["starting","stopped"].includes(await v.stage()),"기동 실패"); assert.deepEqual(v.where(),[]);
    const id=await giveUp(v,"원래 사양"), m=await lastTransfer(v.id); assert.deepEqual([m.stage,m.to.place.kind,m.redirected,m.request.memMb],["running","central",id,undefined]); assert.deepEqual(v.where(),["central"]);
  },
  "세션을 컨테이너로 띄우는 컴퓨터에서도 사양만 바꿔 같은 자리에서 다시 연다. 작업 폴더는 풀지 않고 중앙에 담아만 둔다":async()=>{
    const guest=async()=>{ const w=await world({at:"mac"}), acts=[]; Object.assign(w.mac,{isolated:true,opened:new Map()}); w.mac.fail.files=a=>{ acts.push(a.action); }; w.mac.disk.set("notes.md","맥에서 고친 판"); return {w,acts}; };
    const {w,acts}=await guest(), before=await w.driver.resolve(w.id); w.phases.idle=false;
    assert.equal((await requestRespec(w.id,undefined,w.owner,{memMb:600,reason:"memory-in-use"})).status,"reserved");
    w.phases.idle=true; await transferAtBoundary({session:w.id}); assert.equal(await w.stage(),"running",JSON.stringify((await lastTransfer(w.id)).note)); assert.deepEqual(w.where(),["mac"]);
    assert.notEqual((await w.driver.resolve(w.id)).attempt,before.attempt); assert.equal(await attemptCanWrite(before),false); assert.deepEqual([w.mac.disk.get("notes.md"),[...new Set(acts)]],["맥에서 고친 판",["push"]]);
    // 그 컴퓨터에서 끝내 열리지 않으면 담아 둔 폴더로 중앙에서 잇는다.
    const {w:v}=await guest(); v.mac.fail.start=()=>({state:"refused",code:"create"}); await requestRespec(v.id,undefined,v.owner,{memMb:600,reason:"memory-in-use"});
    await v.until(async()=>{ const m=await lastTransfer(v.id); if (m.stage==="running") return true; await sql("UPDATE org_execution_transfer SET note=COALESCE(note,'{}'::jsonb)||'{\"stuckAt\":1}' WHERE move_id=$1",[m.id]); await recoverTransfers(); },"중앙에서 재개");
    assert.deepEqual([v.where(),v.central.disk.get("notes.md")],[["central"],"맥에서 고친 판"]);
  },
  "쓰지 않아 꺼 둔 컴퓨터를 고르면 켜서 옮기고, 켜지지 않으면 옮기지 않는다":async()=>{
    const w=await world(); Object.assign(w.mac,{online:false,asleep:true}); assert.equal((await w.go(w.mac)).status,"reserved"); await w.until(async()=>await w.stage()==="running","맥에서 재개"); assert.deepEqual([w.where(),w.mac.woken],[["mac"],1]);
    // 턴이 끝나기를 기다리는 사이 다시 꺼졌어도, 옮길 때 켠다.
    const x=await world(); Object.assign(x.pc,{online:false,asleep:true}); x.phases.idle=false; assert.equal((await x.go(x.pc)).status,"reserved"); x.pc.online=false; x.phases.idle=true; await transferAtBoundary({session:x.id}); await x.until(async()=>await x.stage()==="running","윈도우에서 재개"); assert.equal(x.pc.woken,2);
    const y=await world(); Object.assign(y.mac,{online:false,asleep:"stuck"}); assert.equal((await y.go(y.mac)).status,"unavailable"); assert.deepEqual(y.where(),["central"]);
  },
  "늘려 쓰던 사양은 상한을 거는 자리로 함께 가고, 여유가 없으면 그 자리의 기본 사양으로 연다":async()=>{
    // 원본의 기본값을 그대로 청하면 기본이 더 작은 자리에서는 늘린 세션이 된다. 늘린 몫이 없으면 0으로 청한다.
    const w=await world({at:"mac"}), asks=[]; w.central.fail.reserve=(a,run)=>{ asks.push(a.need); return run(); };
    await w.go(w.central); await w.until(async()=>await w.stage()==="running","중앙에서 재개"); assert.ok(asks.length && asks.every(n=>n.cpus===0 && n.memMb===0),JSON.stringify(asks));
    for (const [room,want] of [[true,{cpus:0,memMb:3072}],[false,{cpus:0,memMb:0}]]) {
      const x=await world({at:"mac"}), seen=[]; x.grown.spec={memMb:3072}; x.central.fail.reserve=(a,run)=>{ if (a.need.memMb && !room) return {ok:false,at:Date.now(),code:"capacity",reason:"node-memory"}; seen.push(a.need); return run(); };
      const need={reason:"시험",remaining:"이어서",tools:[],chosen:true,destination:x.central.place}, r=await requestTransfer(x.id,undefined,x.owner,need); assert.equal(r.status,"reserved");
      assert.ok(["reserved","running","unavailable"].includes((await requestTransfer(x.id,undefined,x.owner,need)).status),"같은 요청을 다시 보내도 다른 이동으로 보지 않는다");
      await x.until(async()=>await x.stage()==="running","중앙에서 재개"); assert.ok(seen.every(n=>n.cpus===want.cpus && n.memMb===want.memMb),JSON.stringify([room,seen]));
    }
    // 하네스가 바로 뜨는 컴퓨터에는 걸 상한이 없다. 늘려 쓰던 양을 청해 자리가 없다고 막지 않는다.
    const n=await world(), at=[]; n.grown.spec={cpus:2,memMb:3072}; n.mac.fail.reserve=(a,run)=>{ at.push(a.need); return run(); }; await n.go(n.mac); await n.until(async()=>await n.stage()==="running","맥에서 재개"); assert.ok(at.every(x=>x.cpus===0 && x.memMb===0),JSON.stringify(at));
  },
  "중앙에 로그인이 없으면 이어받지 않고 그 컴퓨터를 기다리며, 로그인하면 이어받는다":async()=>{
    const w=await world({at:"mac"}); await w.driver.adoptable(w.id); const a=await w.driver.resolve(w.id); assert.ok(await grantLease(itemsPool,a)); assert.equal(await w.driver.confirm(w.id),"confirmed");
    w.phases.idle=false; w.mac.online=false; await w.lease(-20_000); w.blocked.central="login";
    assert.equal(await takeOver(await leaseOf(w.id)),"login"); const l=await leaseOf(w.id); assert.deepEqual([l.revoked,l.state.waiting],[false,"login"]); assert.ok(!(await overdueLeases()).some(x=>x.run===w.id),"로그인을 기다리는 세션을 정비마다 다시 보지 않는다");
    // 그대로 돌아오면 원래 컴퓨터가 잇는다.
    assert.ok((await renewLeases("pgt-mac",[{run:w.id,attempt:a.attempt}])).has(a.attempt)); assert.deepEqual(w.where(),["mac"]);
    await w.lease(-20_000); await sql("UPDATE org_execution_lease SET state=state||jsonb_build_object('waitingAt',0) WHERE run_ref=$1",[w.id]); assert.ok((await overdueLeases()).some(x=>x.run===w.id),"가끔은 다시 본다");
    delete w.blocked.central; assert.equal(await takeOver(await leaseOf(w.id)),"started"); await w.until(async()=>await w.stage()==="running","중앙에서 재개"); assert.ok(w.central.alive(w.id));
    // 지금 도는 자리의 사양을 바꾸는 것은 로그인 파일이 보이지 않아도 막지 않는다. 이미 거기서 답하고 있다.
    const c=await world(); c.blocked.central="login"; assert.equal((await requestRespec(c.id,undefined,c.owner,{memMb:2048,reason:"시험"})).status,"reserved"); await c.until(async()=>await c.stage()==="running","같은 자리에서 재개");
    const s=await placeStatus(c.id,c.owner); assert.deepEqual(s.choices.map(x=>[x.name,x.why]).sort(),[["central","here"],["mac",null],["pc",null]]);
    // 새 컨테이너가 거절될 중앙에서는 사양을 바꾸려고 끄지 않는다. 다시 열지 못한다.
    const e=await world(); e.blocked.central="compute"; assert.equal((await requestRespec(e.id,undefined,e.owner,{memMb:512,reason:"시험"})).status,"unavailable"); assert.deepEqual([e.where(),await e.stage()],[["central"],undefined]);
  },
  "중앙 자리는 자기 서버에 HTTP로 묻지 않고 같은 표와 저장소를 쓴다":async()=>{
    const w=await world(), a=await w.driver.resolve(w.id), dir=await mkdtemp(join(tmpdir(),"local-files-")), body=Buffer.from("내용"+w.id), sha=sha256(body);
    try {
      const push=localFiles(await issueTicket(a,"push")); assert.deepEqual(await push.json("POST","/missing",{sha256:[sha]}),{missing:[sha]});
      await writeFile(join(dir,"in"),body); await assert.rejects(push.upload({file:join(dir,"in"),sha256:sha256(Buffer.from("다름"))}),/바뀌었/); await push.upload({file:join(dir,"in"),sha256:sha});
      const m={v:1,digest:sha256(Buffer.from("판")),files:[{path:"a.txt",size:body.length,sha256:sha,exec:false}],dirs:[],repos:[],skipped:[]}, {id}=await push.json("PUT","/manifest",m);
      await assert.rejects(push.download(sha,join(dir,"no")),/표가 없거나/,"보내는 표로는 받지 못한다");
      const pull=localFiles(await issueTicket(a,"pull",{files:id})); assert.equal((await pull.json("GET","/manifest")).manifest.digest,m.digest);
      await pull.download(sha,join(dir,"out")); assert.deepEqual(await readFile(join(dir,"out")),body); await assert.rejects(pull.download("0".repeat(64),join(dir,"no")),/이 판에 없는/);
    } finally { await rm(dir,{recursive:true,force:true}); }
  },
  "실행권을 거둔 다음 사람이 닫으면 옮기지 않고, 다시 열면 새 시도로 쓰고 다시 옮긴다":async()=>{
    const w=await world(); w.mac.fail.start=async()=>({state:"refused",code:"create"}); await w.go(w.mac); await w.until(async()=>["starting","stopped"].includes(await w.stage()),"기동 실패");
    const first=(await lastTransfer(w.id)).from.attempt; await sql("UPDATE org_session_state SET exited_at=now() WHERE id=$1",[w.id]);
    await w.until(async()=>{ await recoverTransfers(); return await w.stage()==="aborted"; },"그만둠"); assert.equal(await w.driver.resolve(w.id),null);
    // 복원은 같은 번호로 중앙에 다시 연다.
    await sql("UPDATE org_session_state SET exited_at=NULL WHERE id=$1",[w.id]); w.central.sessions.set(w.id,{attempt:null,text:w.central.homes.get(w.id),side:[],sideBytes:new Map()}); delete w.mac.fail.start;
    const a=await w.driver.resolve(w.id); assert.notEqual(a.attempt,first); assert.deepEqual(a.place,{kind:"central"}); assert.equal(await attemptCanWrite(a),true); assert.equal(await attemptCanWrite({...a,attempt:first}),false);
    assert.equal((await w.go(w.mac)).status,"reserved"); await w.until(async()=>await w.stage()==="running","재개"); assert.deepEqual(w.where(),["mac"]); assert.equal(await attemptCanWrite(a),false);
  },
  "중앙이 띄우다 만 시도를 다시 받지 않으면 새 시도로 연다":async()=>{
    const w=await world({at:"mac"}), spent=new Set(); await grantLease(itemsPool,await w.driver.resolve(w.id)); await w.driver.confirm(w.id);
    w.central.fail.start=async(a,run)=>{ if (!spent.size || spent.has(a.attempt)) { spent.add(a.attempt); return {state:"refused",code:"create",reason:"이미 끝난 시도입니다"}; } return run(); };
    w.phases.idle=false; w.mac.online=false; await w.lease(-60_000); await takeOver(await leaseOf(w.id)); const id=(await lastTransfer(w.id)).id; assert.notEqual(await w.stage(),"running");
    await recoverTransfers(); assert.equal((await lastTransfer(w.id)).id,id,"잠깐이면 기다린다"); await giveUp(w,"새 시도"); const m=await lastTransfer(w.id); assert.deepEqual([m.to.place.kind,m.redirected,!!m.lost],["central",id,true]); assert.ok(w.central.alive(w.id));
  },
  "이어 열린 하네스가 곧바로 끝나면 재개로 치지 않는다":async()=>{
    const w=await world(); w.mac.fail.observe=async(a,run)=>({...await run(),harness:false});
    await w.go(w.mac); await w.until(async()=>(await placeStatus(w.id,w.owner)).move?.held?.code==="harness-exited","기동 확인");
    await w.until(async()=>!w.where().length,"곧 끝낸다"); assert.notEqual(await w.stage(),"running");
  },
};

const lost={
  "이어받을 때 중앙에서도 고친 파일은 그대로 두고, 세션이 고친 것은 따로 두고 알린다":async()=>{
    const w=await world(); await w.go(w.mac); await w.until(async()=>await w.stage()==="running","맥에서 재개"); w.mac.disk.set("notes.md","맥이 고침"); w.mac.type(w.id,turn(w.conv,"고쳐","고쳤다")); assert.equal(await w.driver.confirm(w.id),"confirmed");
    w.central.disk.set("notes.md","중앙에서 남이 고침"); w.phases.idle=false; w.mac.online=false; await w.lease(-60_000); await takeOver(await leaseOf(w.id)); await w.until(async()=>w.where()[0]==="central","중앙에서 재개");
    const folder=[...w.central.disk.keys()].find(k=>k.endsWith("/notes.md")); assert.match(folder,/^이어받은 파일 \d{4}-\d\d-\d\d \d\d\.\d\d [0-9a-f]{4}\/notes\.md$/);
    assert.deepEqual([w.central.disk.get("notes.md"),w.central.disk.get(folder)],["중앙에서 남이 고침","맥이 고침"]); assert.ok((await w.inbox())[0][1].includes(folder.split("/")[0]),(await w.inbox())[0][1]);
  },
  "끊기면 마지막 확정 지점에서 중앙이 잇고, 확정하지 못한 말은 순서대로 다시 전한다":async()=>{
    const w=await world({at:"mac"}), a=await w.driver.resolve(w.id);
    await grantLease(itemsPool,a); await w.say("처음 부탁");
    assert.equal(await w.driver.confirm(w.id),"confirmed");
    const settled=w.mac.alive(w.id).text;
    w.phases.idle=false; const [x,y]=[await w.say("둘째 부탁"),await w.say("셋째 부탁","queued")]; assert.ok(x<y);
    w.mac.type(w.id,line(w.conv,"user","둘째 부탁")); w.mac.disk.set("notes.md","확정 전 수정"); w.mac.online=false;
    await takeOver(await leaseOf(w.id)); assert.equal(await w.stage(),undefined,"임대가 남아 있으면 이어받지 않는다"); assert.ok(!w.central.alive(w.id));
    await w.lease(-10_000); assert.equal(await takeOver(await leaseOf(w.id)),"started"); assert.equal(await w.stage(),"reserved"); assert.ok(!w.central.alive(w.id),"여유 시간이 지나기 전이다");
    await w.lease(-16_000); await recoverTransfers();
    const m=await lastTransfer(w.id);
    assert.deepEqual([m.stage,m.to.place.kind,!!m.lost],["running","central",true]);
    assert.deepEqual(w.central.alive(w.id).text,settled,"끝나지 않은 턴은 되감는다"); assert.equal(w.central.disk.get("notes.md"),"첫 판");
    const box=await w.inbox();
    assert.equal(box.length,4); assert.deepEqual(box.filter(([s])=>s==="queued").map(([,t])=>t.startsWith("[라이블리]")?"안내":t),["안내","둘째 부탁","셋째 부탁"]);
    assert.deepEqual(box.filter(([s])=>s!=="queued"),[["delivered","처음 부탁"]],"확정된 말은 다시 전하지 않는다");
    assert.deepEqual((await w.row()).node_id,null);
    // 원래 컴퓨터가 돌아왔다.
    w.mac.online=true;
    assert.deepEqual([...await renewLeases("pgt-mac",[{run:w.id,attempt:a.attempt}])],[],"거둔 임대는 다시 주지 않는다");
    assert.equal(await attemptCanWrite(a),false); assert.equal(await attemptCanWrite(await w.driver.resolve(w.id)),true);
    await recoverTransfers(); assert.equal((await w.inbox()).length,4,"안내는 한 번만 넣는다");
  },
  "실행권을 거두기 전에 돌아오면 원래 컴퓨터가 계속한다":async()=>{
    const w=await world({at:"mac"}), a=await w.driver.resolve(w.id); await grantLease(itemsPool,a); await w.driver.confirm(w.id);
    w.phases.idle=false; w.mac.online=false; await w.lease(-5_000);
    assert.equal(await takeOver(await leaseOf(w.id)),"started"); assert.equal(await w.stage(),"reserved");
    w.mac.online=true; assert.deepEqual([...await renewLeases("pgt-mac",[{run:w.id,attempt:a.attempt}])],[a.attempt]);
    await recoverTransfers();
    assert.equal(await w.stage(),undefined); assert.deepEqual(w.where(),["mac"]); assert.equal(await attemptCanWrite(a),true); w.mac.type(w.id,turn(w.conv,"계속","한다"));
  },
  "쉬던 세션은 끊겨도 옮기지 않고, 말을 걸면 그때 잇는다":async()=>{
    const w=await world({at:"mac"}), a=await w.driver.resolve(w.id); await grantLease(itemsPool,a); await w.driver.confirm(w.id);
    w.mac.online=false; await w.lease(-60_000);
    assert.equal(await takeOver(await leaseOf(w.id)),"idle"); assert.equal(await w.stage(),undefined);
    assert.equal((await placeStatus(w.id,w.owner)).guard.waiting,"idle");
    await w.say("이어서 해줘","queued"); assert.equal(await takeOver(await leaseOf(w.id),true),"started");
    assert.equal(await w.stage(),"running"); assert.deepEqual((await w.inbox()).map(([s])=>s),["queued","queued"]);
  },
  "사람이 버린 세션은 하던 일이 있어도 끊겼다고 중앙이 되살리지 않는다. 말을 걸거나 중앙을 고르면 잇는다":async()=>{
    const w=await world({at:"mac"}), a=await w.driver.resolve(w.id); await grantLease(itemsPool,a); await w.driver.confirm(w.id); Object.assign(w.backend,{discarded:async run=>run===w.id,pendingWork:async()=>true});
    w.mac.online=false; await w.lease(-60_000); assert.equal(await takeOver(await leaseOf(w.id)),"idle"); assert.equal(await w.stage(),undefined); assert.equal((await leaseOf(w.id)).state.waiting,"idle","되풀이해 보지 않는다");
    assert.equal(await takeOver(await leaseOf(w.id),true),"started"); assert.equal(await w.stage(),"running"); assert.ok(w.central.alive(w.id));
  },
  "쓰지 않아 꺼 둔 컴퓨터의 세션은 줄 선 말이 있어도 중앙이 가져가지 않고, 끊겼다고 하지도 않는다. 사람이 중앙을 고르면 잇는다":async()=>{
    const w=await world({at:"mac"}), a=await w.driver.resolve(w.id); await grantLease(itemsPool,a); await w.driver.confirm(w.id); Object.assign(w.backend,{resting:async p=>p.id===w.mac.place.id && w.mac.resting,pendingWork:async()=>true});
    Object.assign(w.mac,{online:false,resting:true}); await w.lease(-60_000); await w.say("이어서 해줘","queued"); assert.equal(await takeOver(await leaseOf(w.id)),"idle"); assert.equal(await w.stage(),undefined); assert.equal((await placeStatus(w.id,w.owner)).guard.overdue,false);
    w.mac.resting=false; assert.equal((await placeStatus(w.id,w.owner)).guard.overdue,true,"컴퓨터를 끈 것이면 끊긴 것이다");
    // #6909 쉬느라 끈 세션은 임대를 더 청하지 않는다. 컴퓨터가 붙어 있으면 끊긴 것이 아니다.
    w.backend.online=p=>p.id===w.mac.place.id; assert.equal((await placeStatus(w.id,w.owner)).guard.overdue,false,"붙어 있는 컴퓨터를 끊겼다고 했다"); delete w.backend.online;
    w.backend.settling=p=>p.id===w.mac.place.id; assert.equal((await placeStatus(w.id,w.owner)).guard.overdue,false,"막 끊긴 컴퓨터를 곧바로 끊겼다고 했다"); delete w.backend.settling; w.mac.resting=true; assert.equal(await takeOver(await leaseOf(w.id),true),"started"); assert.equal(await w.stage(),"running"); assert.ok(w.central.alive(w.id));
  },
  "쉬던 세션을 사람이 중앙에서 이으면 할 일이 없으므로 말을 걸지 않는다":async()=>{
    const w=await world({at:"mac"}), a=await w.driver.resolve(w.id); await grantLease(itemsPool,a); await w.driver.confirm(w.id);
    w.mac.online=false; await w.lease(-60_000); assert.equal(await takeOver(await leaseOf(w.id),true),"started");
    assert.equal(await w.stage(),"running"); assert.ok(w.central.alive(w.id)); assert.deepEqual(await w.inbox(),[]);
  },
  "같은 끊김을 여러 곳이 함께 이어받아도 이동은 하나이고, 어느 쪽도 이을 수 없다고 하지 않는다":async()=>{
    const w=await world({at:"mac"}), a=await w.driver.resolve(w.id); await grantLease(itemsPool,a); await w.driver.confirm(w.id); w.mac.online=false; await w.lease(-60_000);
    // 셋 다 이동이 없는 것을 보고 자리를 고르러 온 다음에 함께 나아간다.
    let come=0, go; const all=new Promise(ok=>{ go=ok; }), seats=w.driver.seats; w.driver.seats=async x=>{ if (++come===3) go(); await all; return seats(x); };
    const l=await leaseOf(w.id); assert.deepEqual(await Promise.all([1,2,3].map(()=>takeOver(l,true))),["started","started","started"]); assert.equal(await w.stage(),"running"); assert.ok(w.central.alive(w.id));
    assert.equal(Number((await sql("SELECT count(*) AS n FROM org_execution_transfer WHERE run_ref=$1",[w.id])).rows[0].n),1); assert.equal((await leaseOf(w.id))?.state.waiting ?? null,null);
  },
  "옮기기로 예약한 컴퓨터가 끊기면 쉬던 세션이라도 확정 지점에서 고른 곳으로 간다":async()=>{
    const w=await world({at:"mac"}), a=await w.driver.resolve(w.id); await grantLease(itemsPool,a); await w.driver.confirm(w.id);
    w.mac.fail.prepareTransfer=async()=>{ throw Error("끊김"); }; await w.go(w.pc); await w.until(async()=>(await placeStatus(w.id,w.owner)).move?.held,"예약");
    w.mac.online=false; await w.lease(-60_000); assert.equal(await takeOver(await leaseOf(w.id)),"started");
    const m=await lastTransfer(w.id); assert.deepEqual([m.stage,m.to.place.id,!!m.lost,m.request.chosen],["running","pgt-pc",true,true]); assert.ok(w.pc.alive(w.id) && !w.central.alive(w.id)); assert.deepEqual(await w.inbox(),[]);
    // 고른 곳도 꺼져 있으면 중앙이다.
    const v=await world({at:"mac"}), b=await v.driver.resolve(v.id); await grantLease(itemsPool,b); await v.driver.confirm(v.id);
    v.mac.fail.prepareTransfer=async()=>{ throw Error("끊김"); }; await v.go(v.pc); await v.until(async()=>(await placeStatus(v.id,v.owner)).move?.held,"예약");
    v.mac.online=v.pc.online=false; await v.lease(-60_000); assert.equal(await takeOver(await leaseOf(v.id)),"started"); assert.ok(v.central.alive(v.id));
  },
  "끊긴 컴퓨터에서 쉬던 세션을 바꾸면 그 컴퓨터를 기다리지 않고, 마지막 확정 지점에서 고른 곳으로 바로 잇는다. 그사이 보낸 말도 거기서만 돈다 (#6895)":async()=>{
    for (const to of ["pc","central"]) {
      const w=await cutOff(); assert.equal((await w.go(w[to])).status,"reserved"); assert.equal(await inputClosed(w.id),true,"끊긴 컴퓨터로 말을 보내려 하지 않는다"); await w.say("바꾸기를 누르고 바로 보낸 말","queued");
      await w.until(async()=>await w.stage()==="running" && got(w).length,to+"에서 재개"); const m=await lastTransfer(w.id);
      assert.deepEqual([m.to.place,!!m.lost,m.request.chosen,got(w)],[w[to].place,true,true,[to]]); assert.ok(w[to].alive(w.id)); assert.equal(await moves(w),1,"접었다 다시 잡으면 그 틈에 다른 자리가 가져간다");
    }
    // 고르는 사이나 고른 뒤에 정비와 말을 받은 쪽이 함께 이어받아도 고른 곳으로 간다.
    const v=await cutOff(), l=await leaseOf(v.id), all=()=>Promise.all([1,2,3].map(()=>takeOver(l,true))), free=holdPick(v.id); await v.say("고르는 사이에 보낸 말","queued"); assert.deepEqual([await all(),await moves(v)],[["idle","idle","idle"],0],"자리를 잡기 전이다");
    await v.go(v.pc); free(); await all(); await carried(v); assert.deepEqual([(await lastTransfer(v.id)).to.place.id,await moves(v),!!v.central.alive(v.id)],["pgt-pc",1,false]);
    // 쓰지 않아 꺼 둔 자리면 켜 본 다음에 정한다.
    const u=await world({at:"mac"}); knows(u); u.backend.resting=async p=>p.id==="pgt-mac"; await grantLease(itemsPool,await u.driver.resolve(u.id)); await u.driver.confirm(u.id); u.mac.online=false; await u.lease(-60_000);
    await u.go(u.pc); await u.until(async()=>await u.stage()==="running","켜지지 않는 자리에서 떠남"); assert.deepEqual([u.mac.log.at(-1)!=="start",!!(await lastTransfer(u.id)).lost,await moves(u)],[true,true,1]);
  },
  "막 끊긴 컴퓨터에서 고르면 그 컴퓨터가 더 쓰지 못하게 된 다음 잇고, 그 전에 돌아오면 평소처럼 옮긴다 (#6895)":async()=>{
    for (const back of [false,true]) {
      const w=await cutOff(20_000); await w.go(w.pc); await w.say("바꾸기를 누르고 바로 보낸 말","queued"); await w.until(async()=>(await placeStatus(w.id,w.owner)).move?.held?.code==="cut-off","끊긴 까닭"); await recoverTransfers();
      assert.deepEqual([await w.stage(),await inputClosed(w.id),got(w)],["reserved",true,[]],"아직 쓸 수 있을지 모르는 동안에는 띄우지 않는다"); if (back) w.mac.online=true; else await w.lease(-60_000);
      await carried(w); await w.until(()=>got(w).length,"전함"); const m=await lastTransfer(w.id); assert.deepEqual([m.to.place.id,!!m.lost,got(w),await moves(w)],["pgt-pc",!back,["pc"],1]);
    }
  },
  "막 끊긴 컴퓨터를 기다리는 동안 [취소]하면 고른 곳으로 가지 않는다. 그동안 보낸 말은 버리지 않는다 (#6895)":async()=>{
    const w=await cutOff(20_000); await w.go(w.pc); await w.say("기다리는 동안 보낸 말","queued"); await w.until(async()=>(await placeStatus(w.id,w.owner)).move?.held?.code==="cut-off","끊긴 까닭"); assert.equal(await cancelTransfer(w.id,w.owner),"cancelled");
    assert.deepEqual([(await placeStatus(w.id,w.owner)).move,await inputClosed(w.id),await w.inbox()],[null,false,[["queued","기다리는 동안 보낸 말"]]]);
    // 그 말은 평소처럼 중앙이 이어받아 답한다.
    await w.lease(-60_000); assert.equal(await takeOver(await leaseOf(w.id),true),"started"); await carried(w); assert.deepEqual([!!w.central.alive(w.id),!!w.pc.alive(w.id),(await lastTransfer(w.id)).to.place],[true,false,{kind:"central"}]);
  },
  "끊긴 다음에 골랐으면 그 컴퓨터가 더 쓰지 못하게 되기 전이었어도, 끝난 턴이 여럿 저장되지 않았어도 저장된 곳부터 잇는다 (#6895)":async()=>{
    for (const to of ["pc","central"]) {
      const w=await cutOff(20_000); await noteLease(w.id,w.id,{missed:2}); await w.go(w[to]); await w.say("바꾸기를 누르고 바로 보낸 말","queued"); await w.until(async()=>(await placeStatus(w.id,w.owner)).move?.held?.code==="cut-off","끊긴 까닭"); assert.equal(await w.stage(),"reserved");
      await w.lease(-60_000); await carried(w); await w.until(()=>got(w).length,"전함"); const m=await lastTransfer(w.id); assert.deepEqual([m.to.place,!!m.lost,got(w),await moves(w)],[w[to].place,true,[to],1]);
    }
    // 정비가 먼저 보아도 같다.
    const v=await cutOff(20_000); await noteLease(v.id,v.id,{missed:2}); await v.go(v.pc); await v.lease(-60_000); assert.equal(await takeOver(await leaseOf(v.id)),"started"); await carried(v); assert.ok(v.pc.alive(v.id));
  },
  "끊긴 컴퓨터에서 고른 곳이 받을 수 없는 폴더면 기다리지 않고 접으며 까닭을 남긴다. 저절로 이어받는 이동은 접지 않는다 (#6895)":async()=>{
    const no=async a=>a.action==="pull" ? {state:"done",result:{ok:false,code:"unsafe-path",path:"a:b.txt"}} : undefined;
    const w=await cutOff(); w.pc.fail.files=no; await w.go(w.pc); await w.until(async()=>(await placeStatus(w.id,w.owner)).failed,"까닭"); const {move,failed}=await placeStatus(w.id,w.owner);
    assert.deepEqual([move,failed.to,failed.detail],[null,w.pc.place,{code:"files",detail:{code:"unsafe-path",path:"a:b.txt"},there:true}]); await w.say("그다음 말","queued"); assert.equal(await takeOver(await leaseOf(w.id),true),"started"); await carried(w); assert.ok(w.central.alive(w.id));
    const v=await world({at:"mac"}); knows(v); await grantLease(itemsPool,await v.driver.resolve(v.id)); await v.driver.confirm(v.id); v.phases.idle=false; v.mac.online=false; await v.lease(-60_000); v.central.fail.files=no; await takeOver(await leaseOf(v.id)); await recoverTransfers();
    assert.deepEqual([await v.stage(),(await placeStatus(v.id,v.owner)).failed],["reserved",undefined]); delete v.central.fail.files; await carried(v); assert.ok(v.central.alive(v.id));
  },
  "끊긴 컴퓨터가 떠나기 전에 돌아오면 고른 대로 거기서 떠난다. 저장되지 않았던 답도 함께 간다 (#6895)":async()=>{
    const w=await cutOff(); w.mac.type(w.id,turn(w.conv,"끊긴 사이 한 말","그 답")); const full=w.mac.alive(w.id).text; let asked=0;
    w.pc.fail.files=async a=>{ if (a.action!=="pull" || asked++) return; assert.ok((await lastTransfer(w.id)).lost,"끊긴 이동으로 바꾼 다음이다"); w.mac.online=true; await w.lease(60_000); return {state:"failed",code:"network"}; };
    await w.go(w.pc); await w.say("바꾸기를 누르고 바로 보낸 말","queued"); await carried(w); await w.until(()=>got(w).length,"전함"); const m=await lastTransfer(w.id);
    assert.deepEqual([m.to.place.id,!!m.lost,await moves(w),got(w),w.where()],["pgt-pc",false,1,["pc"],["pc"]]); assert.deepEqual(w.pc.alive(w.id).text,full);
  },
  "끊기기 전에 고른 이동은 끝난 턴이 여럿 저장되지 않았으면 되감지 않고 그 컴퓨터를 기다린다. 끊긴 것을 알고 고르면 저장된 곳부터 잇는다 (#6895)":async()=>{
    const w=await world({at:"mac"}), a=await w.driver.resolve(w.id); knows(w); await grantLease(itemsPool,a); await w.driver.confirm(w.id); w.mac.fail.prepareTransfer=async()=>{ throw Error("끊김"); };
    await w.go(w.pc); await w.until(async()=>(await placeStatus(w.id,w.owner)).move?.held,"예약"); w.mac.online=false; await noteLease(w.id,a.attempt,{missed:2}); await w.lease(-15_000);
    await recoverTransfers(); assert.equal(await takeOver(await leaseOf(w.id)),"behind"); const m=await lastTransfer(w.id); assert.deepEqual([m.stage,m.to.place.id,!!m.lost],["reserved","pgt-pc",false],"고른 것을 버리지 않는다");
    delete w.mac.fail.prepareTransfer; w.mac.online=true; await carried(w); assert.deepEqual([w.where(),!!(await lastTransfer(w.id)).lost],[["pc"],false]);
    const v=await cutOff(); await noteLease(v.id,v.id,{missed:2}); await v.go(v.pc); await v.until(async()=>await v.stage()==="running","저장된 곳부터 잇는다"); assert.ok(v.pc.alive(v.id));
    // 저장한 적이 없으면 고른 다음에도 지어내지 않는다.
    const u=await world({at:"mac"}); knows(u); await grantLease(itemsPool,await u.driver.resolve(u.id)); u.mac.online=false; await u.lease(-60_000); await u.go(u.pc); await u.until(async()=>(await leaseOf(u.id)).state.waiting==="unconfirmed","저장된 것이 없다"); assert.equal(await u.stage(),"reserved");
  },
  "폴더 저장 실패 뒤 꺼진 컴퓨터에 보낸 말은 끝난 대화 원문과 함께 한 번만 이어진다":async()=>{
    const w=await lostFolder(), a=await w.driver.resolve(w.id);
    assert.equal(await lastConfirmed(a),null);
    assert.equal(await takeOver(await leaseOf(w.id)),"idle","새 말이 없으면 열지 않는다");
    await w.say("새 부탁","queued");
    await noteLease(w.id,w.id,{waiting:"unconfirmed"});
    assert.ok((await overdueLeases()).some(l=>l.run===w.id),"이미 기다리던 말도 정비가 다시 본다");
    assert.equal(await takeOver(await leaseOf(w.id)),"started");
    await carried(w);
    assert.deepEqual(w.central.homes.get(w.id),w.mac.homes.get(w.id));
    assert.equal(w.central.log.filter(op=>op==="start").length,1);
    assert.deepEqual(got(w),["central"]);
    assert.ok(!w.central.log.includes("files"));
    assert.equal(w.mac.disk.get("notes.md"),"첫 판");
    const inbox=await w.inbox();
    assert.equal(inbox.length,2); assert.match(inbox[0][1],/파일.*옮기지 못/);
    assert.deepEqual(inbox[1],["queued","새 부탁"]);
    assert.equal((await leaseOf(w.id)).revoked,true);
    assert.equal(await lastConfirmed(a),null,"파일까지 저장한 지점으로 남기지 않는다");
  },
  "폴더 저장 실패 뒤 중앙이 꽉 차면 격리된 컴퓨터에서 잇는다":async()=>{
    const w=await lostFolder(); w.blocked.central="memory"; w.pc.isolated=true;
    await w.say("이어서","queued");
    assert.equal(await takeOver(await leaseOf(w.id),true),"started"); await carried(w);
    assert.deepEqual(got(w),["pc"]);
  },
  "폴더 저장 실패 뒤 코덱스의 대기 요청이 둘이어도 한 자리에서 순서대로 잇는다":async()=>{
    const w=await world({at:"mac"}); knows(w);
    await sql("UPDATE org_session_state SET harness='codex' WHERE id=$1",[w.id]);
    const a=await w.driver.resolve(w.id), text=Buffer.from([
      {type:"session_meta",payload:{id:w.conv}},
      {type:"event_msg",payload:{type:"task_started",turn_id:"one"}},
      {type:"response_item",payload:{type:"message",role:"user"}},
      {type:"event_msg",payload:{type:"task_complete",turn_id:"one"}},
      {type:"event_msg",payload:{type:"item_completed"}},
    ].map(x=>JSON.stringify(x)+"\n").join(""));
    await appendSessionLog({nodeId:w.mac.place.id,sessionId:w.conv,atOffset:0,data:text,harness:"codex",owner:w.owner});
    await grantLease(itemsPool,a,-60_000,{phase:"idle",phaseAt:await observedPhaseAt(w.id),settled:true,missed:2,talk:w.conv,confirmHeld:{code:"files",detail:{code:"root-repo"}}});
    w.mac.online=false; w.phases.idle=false;
    const seats=w.backend.seats; w.backend.seats=async x=>(await seats(x)).map(c=>({...c,harnesses:["codex"]}));
    await w.say("첫 말","queued"); await w.say("둘째 말","queued");
    const l=await leaseOf(w.id);
    await Promise.all([takeOver(l),takeOver(l)]);
    await carried(w);
    assert.deepEqual(w.central.homes.get(w.id),text);
    assert.equal(w.central.log.filter(op=>op==="start").length,1);
    assert.deepEqual((await w.inbox()).slice(1),[["queued","첫 말"],["queued","둘째 말"]]);
  },
  "폴더 저장 실패 뒤 재개 직전에 원래 컴퓨터가 돌아오면 그곳에 둔다":async()=>{
    const w=await lostFolder(); await w.say("이어서","queued");
    const release=paused(w), moving=takeOver(await leaseOf(w.id));
    await w.until(async()=>await w.stage()==="reserved","자리 예약");
    w.mac.online=true;
    await renewLeases(w.mac.place.id,[{run:w.id,attempt:w.id}]);
    release(); await moving; await recoverTransfers();
    assert.equal((await leaseOf(w.id)).revoked,false); assert.deepEqual(w.where(),["mac"]);
    assert.deepEqual(await w.inbox(),[["queued","이어서"]]);
  },
  "폴더 저장 실패 뒤 이전 단계에 이미 대기하던 말은 새 요청으로 이어받지 않는다":async()=>{
    const w=await lostFolder();
    await w.say("지난 단계에서 보낸 말","queued");
    await sql("UPDATE org_session_outbox SET created_at=to_timestamp($2::float8/1000)-interval '1 millisecond' WHERE session_id=$1",
      [w.id,(await leaseOf(w.id)).state.phaseAt]);
    assert.equal(await takeOver(await leaseOf(w.id),true),"unconfirmed");
    assert.equal(await w.stage(),undefined);
    assert.deepEqual(await w.inbox(),[["queued","지난 단계에서 보낸 말"]]);
  },
  "폴더 저장 실패만으로 끝나지 않은 대화나 취소한 말을 다시 실행하지 않는다":async()=>{
    for (const reason of ["cancelled","busy","deleted","incomplete","sending","different","renew"]) {
      const w=await lostFolder(); await w.say("다음",reason==="cancelled"?"cancelled":"queued");
      if (reason==="busy") await noteLease(w.id,w.id,{phase:"busy",settled:false});
      if (reason==="different") await noteLease(w.id,w.id,{talk:randomUUID()});
      if (reason==="deleted") await purgeSessionLog(w.mac.place.id,w.conv,w.owner);
      if (reason==="incomplete") {
        w.mac.type(w.id,line(w.conv,"user","미완료"));
        await w.mac.hook({conversation:w.conv,owner:w.owner},w.mac.homes.get(w.id));
      }
      if (reason==="sending") await w.say("아직 전송 중","sending");
      if (reason==="renew") await w.lease(60_000);
      assert.notEqual(await takeOver(await leaseOf(w.id),true),"started",reason);
      assert.equal(await w.stage(),undefined,reason); assert.equal((await leaseOf(w.id)).revoked,false);
    }
  },
  "한 번도 확정하지 못했으면 지어내지 않고 기다린다":async()=>{
    const w=await world({at:"mac"}); await grantLease(itemsPool,await w.driver.resolve(w.id)); w.phases.idle=false; w.mac.online=false; await w.lease(-60_000);
    assert.equal(await takeOver(await leaseOf(w.id)),"unconfirmed"); assert.equal(await w.stage(),undefined);
    assert.equal((await placeStatus(w.id,w.owner)).guard.waiting,"unconfirmed");
  },
  "옮기는 도중 원본이 끊기면 임대가 끝난 다음에 이어 간다":async()=>{
    const w=await world({at:"mac"}); await grantLease(itemsPool,await w.driver.resolve(w.id));
    w.mac.fail.stop=async()=>{ w.mac.online=false; throw Error("끊김"); };
    await w.go(w.pc); await w.until(async()=>await w.stage()==="fenced","실행권 회수"); await recoverTransfers();
    assert.equal(await w.stage(),"fenced"); assert.ok(!w.pc.alive(w.id),"아직 쓸 수 있을지 모르는 동안에는 띄우지 않는다");
    await w.lease(-20_000); await recoverTransfers();
    assert.equal(await w.stage(),"running"); assert.ok(w.pc.alive(w.id));
  },
  "이어받은 중앙에서 다시 노드로 옮기고, 그 노드가 또 끊겨도 이어받는다":async()=>{
    const w=await world({at:"mac"}); await grantLease(itemsPool,await w.driver.resolve(w.id)); await w.driver.confirm(w.id);
    w.phases.idle=false; w.mac.online=false; await w.lease(-60_000); await takeOver(await leaseOf(w.id)); assert.equal(await w.stage(),"running");
    w.phases.idle=true; w.central.type(w.id,turn(w.conv,"중앙에서","했다"));
    await sql("UPDATE org_session_outbox SET status='delivered' WHERE session_id=$1",[w.id]);
    await w.go(w.pc); await w.until(async()=>(await lastTransfer(w.id)).to.place.id==="pgt-pc" && await w.stage()==="running","윈도우에서 재개");
    const b=await w.driver.resolve(w.id), l=await leaseOf(w.id); assert.deepEqual([l.node,l.attempt,l.revoked],["pgt-pc",b.attempt,false]);
    w.pc.type(w.id,turn(w.conv,"윈도우에서","했다")); assert.equal(await w.driver.confirm(w.id),"confirmed");
    const settled=w.pc.alive(w.id).text; w.phases.idle=false; w.pc.online=false; await w.lease(-60_000);
    assert.equal(await takeOver(await leaseOf(w.id)),"started"); assert.equal(await w.stage(),"running"); assert.deepEqual(w.central.alive(w.id).text,settled);
  },
  "옮겨 온 컴퓨터가 첫 턴을 마치기 전에 끊겨도 옮겨 온 지점에서 중앙이 잇고, 그 뒤에 받은 말을 다시 전한다":async()=>{
    const w=await world(); await w.say("처음 부탁"); await w.say("옮기는 사이 온 말","queued"); await w.go(w.mac,{remaining:"표를 마저 고친다"}); await w.until(async()=>await w.stage()==="running","맥에서 재개"); const came=w.mac.alive(w.id).text;
    await sql("UPDATE org_session_outbox SET status='delivered' WHERE session_id=$1",[w.id]); await w.say("맥에서 한 부탁"); w.phases.idle=false; w.mac.type(w.id,line(w.conv,"user","맥에서 한 부탁")); w.mac.disk.set("notes.md","확정 전 수정");
    w.mac.online=false; await w.lease(-60_000); assert.equal(await takeOver(await leaseOf(w.id)),"started"); assert.equal(await w.stage(),"running"); assert.deepEqual(w.central.alive(w.id).text,came,"옮겨 온 지점으로 되감는다"); assert.equal(w.central.disk.get("notes.md"),"첫 판");
    const box=await w.inbox(); assert.deepEqual(box.filter(([s])=>s!=="queued").map(([,t])=>t),["처음 부탁"],"옮기기 전에 처리한 말은 다시 전하지 않는다"); const again=box.filter(([s])=>s==="queued").map(([,t])=>t); assert.ok(again[0].includes("연결이 끊겨")); assert.deepEqual(again.slice(-2),["옮기는 사이 온 말","맥에서 한 부탁"]);
  },
  "앞서 들른 컴퓨터에 짧은 옛 원문이 남아 있어도, 옮겨 온 지점의 원문을 찾아 중앙이 잇는다":async()=>{
    // 떠난 뒤에 늦게 온 훅이 그 컴퓨터의 이름으로 원문을 다시 올린다. 그러면 다시 들를 때 원문이 옮겨 적히지 않는다.
    const late=(w,node,b)=>appendSessionLog({nodeId:node,sessionId:w.conv,atOffset:0,data:b,harness:"claude",owner:w.owner}), reach=(w,c)=>w.until(async()=>(await lastTransfer(w.id)).to.place.id===c.place.id && await w.stage()==="running",c.name+"에서 재개");
    for (const via of ["central","pc"]) {
      const w=await world(); await w.go(w.mac); await reach(w,w.mac); const old=w.mac.alive(w.id).text; w.mac.type(w.id,turn(w.conv,"맥에서","했다"));
      await w.go(w[via]); await reach(w,w[via]); await late(w,"pgt-mac",old); w[via].type(w.id,turn(w.conv,"그다음 자리에서","했다")); const full=w[via].alive(w.id).text; assert.ok(full.length>old.length);
      await w.go(w.mac); await reach(w,w.mac); assert.deepEqual((await w.logs()).find(([n])=>n==="pgt-mac"),["pgt-mac",old.length],"맥의 이름으로는 옛 원문이 남아 있다");
      w.phases.idle=false; w.mac.type(w.id,line(w.conv,"user","긴 일")); w.mac.online=false; await w.lease(-60_000); assert.equal(await takeOver(await leaseOf(w.id)),"started",via); assert.equal(await w.stage(),"running",via+"를 거쳐 다시 왔다가 끊겼다"); assert.deepEqual(w.central.alive(w.id).text,full); assert.deepEqual((await w.logs()).find(([n])=>n===""),["",full.length],"중앙의 기록도 온전한 원문이다");
    }
  },
  "띄우기 전에 자리가 거둬졌으면 그 번호를 버리고 새 번호로 다시 연다":async()=>{
    const w=await world({at:"mac"}); await grantLease(itemsPool,await w.driver.resolve(w.id)); await w.driver.confirm(w.id); let dead=null;
    w.central.fail.files=async(a,go)=>{ if (a.action!=="pull") return; dead??=a.attempt; return a.attempt===dead ? {state:"failed",code:"seat-gone"} : undefined; };
    w.phases.idle=false; w.mac.online=false; await w.lease(-60_000); await takeOver(await leaseOf(w.id)); assert.notEqual(await w.stage(),"running"); const first=await lastTransfer(w.id);
    await recoverTransfers(); assert.equal((await transferJournal().load(first.id)).stage,"aborted","끝난 자리를 붙들고 기다리지 않는다"); assert.equal((await leaseOf(w.id)).revoked,false); await takeOver(await leaseOf(w.id)); assert.equal(await w.stage(),"running"); assert.notEqual((await lastTransfer(w.id)).to.attempt,first.to.attempt);
  },
  "백그라운드 작업이 한 바깥 동작은 그 작업이 끝날 때까지 확정하지 않아, 이어받은 다음 되풀이되지 않는다":async()=>{
    const w=await world({at:"mac"}), a=await w.driver.resolve(w.id), d=s=>sha256(s), op=(who,call,what)=>beginSessionEffect(who,{call,digest:d(what),label:what,checked:false}); await grantLease(itemsPool,a);
    await op(a,"c1","앞 턴에 보냄"); await closeTurnEffects(a); assert.equal(await w.driver.confirm(w.id),"confirmed"); await op(a,"c2","하위 에이전트가 보냄"); await op(a,"c3","본 대화가 보냄"); await endSessionEffect(a,"c3");
    w.mac.type(w.id,turn(w.conv,"에이전트에게 맡겨 줘","맡겼다")); assert.equal(await w.driver.confirm(w.id),"confirmed","결과를 모르는 동작이 있어도 확정한다"); assert.equal((await lastConfirmed(a)).checkpoint.seal.ops,1);
    w.phases.idle=false; w.mac.online=false; await w.lease(-60_000); assert.equal(await takeOver(await leaseOf(w.id)),"started"); assert.equal(await w.stage(),"running"); const b=await w.driver.resolve(w.id);
    assert.deepEqual((await replayedEffects((await lastTransfer(w.id)).id)).map(x=>[x.label,x.done]),[["하위 에이전트가 보냄",false],["본 대화가 보냄",true]]); assert.equal((await op(b,"d1","하위 에이전트가 보냄")).go,false); assert.deepEqual(await op(b,"d2","앞 턴에 보냄"),{go:true});
    const v=await world({at:"mac"}), x=await v.driver.resolve(v.id); await grantLease(itemsPool,x); await op(x,"c1","맡긴 일"); await v.driver.confirm(v.id); assert.equal((await lastConfirmed(x)).checkpoint.seal.ops,0); await closeTurnEffects(x); v.mac.type(v.id,turn(v.conv,"끝났나","끝났다")); await v.driver.confirm(v.id); assert.equal((await lastConfirmed(x)).checkpoint.seal.ops,1,"작업이 끝나면 함께 확정한다");
  },
  "사람이 멈춘 턴은 원문에서 알아보고, 확정하지 못한 채 끊겨도 멈춘 지시를 다시 전하지 않는다":async()=>{
    const w=await world({at:"mac"}), a=await w.driver.resolve(w.id); await grantLease(itemsPool,a); await w.driver.confirm(w.id); assert.equal(await w.driver.stopped(w.id),null);
    await w.say("지워 줘"); w.mac.type(w.id,line(w.conv,"user","지워 줘")); assert.equal(await w.driver.stopped(w.id),null,"도는 턴이다"); w.mac.type(w.id,line(w.conv,"user","[Request interrupted by user]")); const mark=await w.driver.stopped(w.id); assert.equal(mark.end,true);
    assert.equal(mark.asked,"지워 줘"); const before=await w.say("멈추기 전에 끝낸 일"), gone=Number((await one(itemsPool,"SELECT id FROM org_session_outbox WHERE session_id=$1 AND text='지워 줘'",[w.id])).id); await noteLease(w.id,a.attempt,{phase:"idle",settled:false,resting:true,dropped:[gone],missed:1}); await w.say("다른 일을 해 줘","queued"); assert.ok(before);
    w.mac.online=false; await w.lease(-60_000); w.phases.idle=false; assert.equal(await takeOver(await leaseOf(w.id)),"started"); assert.equal(await w.stage(),"running"); const box=await w.inbox(), next=box.filter(([s])=>s==="queued").map(([,t])=>t);
    assert.ok(!next.includes("지워 줘"),"멈춘 지시는 다시 전하지 않는다"); assert.match(next[0],/사용자가 멈춘 요청이 있습니다/); assert.deepEqual(next.slice(1),["멈추기 전에 끝낸 일","다른 일을 해 줘"],"멈추지 않은 말은 순서대로 전한다");
  },
  "끝을 모르는 바깥 동작이 남아 있으면 떠나지 않고 까닭을 남긴다. 그 컴퓨터가 도는 작업을 보지 못할 수 있다":async()=>{
    const w=await world({at:"mac"}), a=await w.driver.resolve(w.id), held=async()=>(await one(itemsPool,"SELECT note->'held' AS h FROM org_execution_transfer WHERE run_ref=$1 ORDER BY id DESC LIMIT 1",[w.id])).h; await grantLease(itemsPool,a);
    await beginSessionEffect(a,{call:"c1",digest:sha256("배포"),label:"npm run deploy",checked:false}); await w.go(w.central); await w.until(async()=>(await held())?.detail?.code==="effects","까닭"); assert.equal(await w.stage(),"reserved");
    await closeTurnEffects(a); await recoverTransfers(); await w.until(async()=>await w.stage()==="running","끝난 것을 알면 떠난다");
  },
  "확정하지 못한 까닭을 남긴다":async()=>{
    const w=await world({at:"mac"}), a=await w.driver.resolve(w.id), held=async()=>(await one(itemsPool,"SELECT note->'held' AS h FROM org_execution_transfer WHERE run_ref=$1 ORDER BY id DESC LIMIT 1",[w.id])).h; await grantLease(itemsPool,a);
    w.mac.type(w.id,line(w.conv,"user","아직 답이 없다")); assert.deepEqual(await w.driver.confirm(w.id),{code:"not-settled",detail:{code:"turn"}});
    await w.go(w.central); await w.until(async()=>(await held())?.detail?.code==="turn","이동에도 까닭"); assert.equal(await w.stage(),"reserved");
    w.mac.type(w.id,line(w.conv,"assistant","답했다")); await recoverTransfers(); await w.until(async()=>await w.stage()==="running","답이 끝나면 떠난다");
  },
  "대화 번호가 세션 행에 없고 노드의 매핑에만 있어도 확정하고 옮긴다":async()=>{
    // 노드에서 연 세션은 하네스의 첫 보고가 세션 행보다 먼저 올 수 있다. 그 보고는 매핑에만 적히고 다시 오지 않는다.
    const w=await world({at:"mac"}), a=await w.driver.resolve(w.id); await grantLease(itemsPool,a); await itemsPool.query("UPDATE org_session_state SET claude_session_id=NULL WHERE id=$1",[w.id]);
    assert.equal(await w.driver.confirm(w.id),"skipped","번호를 모르면 맡지 않는다"); await itemsPool.query("INSERT INTO org_node_session_map(box_id,node_id,conv_uuid,owner) VALUES ($1,$2,$3,$4)",[w.id,w.mac.place.id,w.conv,w.owner]); assert.equal(await w.driver.confirm(w.id),"confirmed");
    await w.go(w.central); await w.until(async()=>await w.stage()==="running","중앙에서 재개"); assert.ok(w.central.alive(w.id));
  },
  "멈춘 턴이 길면 그 턴을 연 말이 나올 때까지 원문을 앞으로 넓혀 읽는다":async()=>{
    const w=await world({at:"mac"}), says=n=>w.mac.type(w.id,line(w.conv,"assistant","x".repeat(n))), stop=()=>w.mac.type(w.id,line(w.conv,"user","[Request interrupted by user]")), look=async far=>{ const m=await w.driver.stopped(w.id,true,far); return [m.end,m.last,m.at]; };
    w.mac.type(w.id,line(w.conv,"user","긴 일")); says(300*1024); const at=Buffer.byteLength(w.mac.alive(w.id).text); stop(); assert.deepEqual(await look(false),[true,null,at],"끝자락만 읽었다"); assert.deepEqual(await look(true),[true,"긴 일",at]);
    w.mac.type(w.id,line(w.conv,"user","더 긴 일")); says(3*1024*1024); const far=Buffer.byteLength(w.mac.alive(w.id).text); stop(); assert.deepEqual(await look(true),[true,"더 긴 일",far],"두 번 넓힌다");
  },
  "하네스가 꺼진 세션은 결과를 모르던 바깥 동작이 남아 있어도 옮긴다":async()=>{
    const w=await world({at:"mac"}), a=await w.driver.resolve(w.id); await grantLease(itemsPool,a); await beginSessionEffect(a,{call:"c1",digest:sha256("서버"),label:"서버",checked:false}); w.mac.sessions.delete(w.id);
    await w.go(w.central); await w.until(async()=>await w.stage()==="running","중앙에서 재개"); assert.ok(w.central.alive(w.id));
  },
  "끝난 턴이 둘 이상 중앙에 남지 않았으면 스스로 되감지 않고, 알고 고르면 저장된 곳부터 잇는다":async()=>{
    const w=await world({at:"mac"}), a=await w.driver.resolve(w.id); await grantLease(itemsPool,a); await w.driver.confirm(w.id); w.phases.idle=false; w.mac.online=false; await w.lease(-60_000);
    const why={code:"files",detail:{code:"no-git",path:"app"}}; await noteLease(w.id,a.attempt,{missed:1,confirmHeld:{...why,detail:{...why.detail,note:"보내지 않는 칸"}}}); assert.equal((await placeStatus(w.id,w.owner)).guard.unsaved,null,"한 번은 곧 풀릴 수 있다"); await noteLease(w.id,a.attempt,{missed:2}); assert.deepEqual((await placeStatus(w.id,w.owner)).guard.unsaved,why);
    assert.equal(await takeOver(await leaseOf(w.id)),"behind"); assert.equal((await placeStatus(w.id,w.owner)).guard.waiting,"behind"); assert.ok(!(await overdueLeases(500)).some(l=>l.run===w.id),"거듭 묻지 않는다");
    assert.equal(await takeOver(await leaseOf(w.id),true),"started"); assert.equal(await w.stage(),"running");
    const v=await world({at:"mac"}), b=await v.driver.resolve(v.id); await grantLease(itemsPool,b); await v.driver.confirm(v.id); await noteLease(v.id,b.attempt,{missed:1}); v.phases.idle=false; v.mac.online=false; await v.lease(-60_000); assert.equal(await takeOver(await leaseOf(v.id)),"started","하나까지는 다시 한다");
  },
  "백그라운드 작업이 도는 세션도 턴마다 확정한다. 띄워 둔 서버만 남았으면 스스로 이어받지 않고, 중앙을 고르면 마지막 턴에서 잇는다":async()=>{
    const w=await world({at:"mac"}), a=await w.driver.resolve(w.id); await grantLease(itemsPool,a); assert.equal(await w.driver.confirm(w.id),"confirmed"); w.mac.alive(w.id).jobs=["npm run dev"];
    w.mac.type(w.id,turn(w.conv,"서버를 띄운 뒤 시킨 일","했다")); w.mac.disk.set("notes.md","서버를 띄운 뒤 고침"); assert.equal(await w.driver.confirm(w.id),"confirmed"); const last=w.mac.alive(w.id).text;
    await noteLease(w.id,a.attempt,{phase:"idle",settled:false,resting:true}); w.mac.online=false; await w.lease(-60_000); assert.equal(await takeOver(await leaseOf(w.id)),"idle"); assert.equal((await leaseOf(w.id)).revoked,false);
    assert.equal(await takeOver(await leaseOf(w.id),true),"started"); assert.equal(await w.stage(),"running"); assert.deepEqual(w.central.alive(w.id).text,last,"서버를 띄우기 전으로 되감지 않는다"); assert.equal(w.central.disk.get("notes.md"),"서버를 띄운 뒤 고침");
    assert.match((await w.inbox())[0][1],/백그라운드로 돌리던 작업과 예약도 이어지지 않으니/,"서버가 없어진 것을 AI에게 알린다");
  },
  "확정 뒤에 시작한 바깥 동작은 중앙이 이어받은 다음 확인 없이 되풀이되지 않는다":async()=>{
    const w=await world({at:"mac"}), a=await w.driver.resolve(w.id), d=s=>sha256(s), op=(who,call,what,checked=false)=>beginSessionEffect(who,{call,digest:d(what),label:what,checked});
    await grantLease(itemsPool,a);
    assert.deepEqual(await op(a,"c1","확정 전에 보냄"),{go:true}); await closeTurnEffects(a); assert.equal(await w.driver.confirm(w.id),"confirmed");
    assert.deepEqual(await op(a,"c2","끝낸 동작"),{go:true}); await endSessionEffect(a,"c2"); assert.deepEqual(await op(a,"c3","하던 동작"),{go:true}); assert.deepEqual(await op(a,"c3","하던 동작"),{go:true},"같은 호출의 재보고는 하나다");
    w.phases.idle=false; w.mac.online=false; await w.lease(-60_000); assert.equal(await takeOver(await leaseOf(w.id)),"started"); assert.equal(await w.stage(),"running");
    const b=await w.driver.resolve(w.id), move=(await lastTransfer(w.id)).id;
    assert.deepEqual(await replayedEffects(move),[{label:"끝낸 동작",done:true,asked:false},{label:"하던 동작",done:false,asked:false}],"확정한 턴의 동작은 되감지 않았다");
    assert.match((await w.inbox()).find(([,t])=>t.startsWith("[라이블리]"))[1],/끝낸 동작 \(끝남\)\n- 하던 동작 \(끝났는지 모름\)/);
    assert.deepEqual(await op(a,"c9","원기기의 늦은 동작"),{go:false,moved:true},"거둔 시도는 새 동작을 시작하지 못한다");
    const held=await op(b,"d1","하던 동작"); assert.deepEqual([held.go,held.done,held.label],[false,false,"하던 동작"]); assert.equal((await op(b,"d2","끝낸 동작")).done,true); assert.equal((await op(b,"d1","하던 동작")).go,false);
    assert.deepEqual(await op(b,"d3","확정 전에 보냄"),{go:true},"확정한 동작을 다시 하는 것은 새 부탁이다");
    assert.deepEqual(await op(b,"d4","하던 동작",true),{go:true}); assert.deepEqual(await op(b,"d5","하던 동작"),{go:true},"확인한 표시는 한 번으로 끝난다");
    assert.deepEqual(await replayedEffects(move),[{label:"끝낸 동작",done:true,asked:false}]);
  },
  "이어받은 다음 같은 도구를 다른 인자로 부르면, 결과를 모르는 동작을 보여 주며 한 번만 세운다":async()=>{
    const w=await world({at:"mac"}), a=await w.driver.resolve(w.id), op=(who,call,kinds,what,checked=false)=>beginSessionEffect(who,{call,digest:sha256(what),label:what,kinds:[kinds].flat(),checked}); await grantLease(itemsPool,a);
    await op(a,"c0","send","앞 턴에 보냄"); await closeTurnEffects(a); assert.equal(await w.driver.confirm(w.id),"confirmed"); await op(a,"c1","send","안녕하세요"); await endSessionEffect(a,"c1"); await op(a,"c2","send","두 번째"); await op(a,"c3",["git push","gh pr"],"git push && gh pr create");
    w.phases.idle=false; w.mac.online=false; await w.lease(-60_000); assert.equal(await takeOver(await leaseOf(w.id)),"started"); assert.equal(await w.stage(),"running"); const b=await w.driver.resolve(w.id);
    const held=await op(b,"d1","send","안녕하세요!"); assert.deepEqual([held.go,held.alike?.map(x=>[x.label,x.done])],[false,[["안녕하세요",true],["두 번째",false]]],"확정한 턴의 것은 들지 않는다"); assert.equal((await op(b,"d1b","send","안녕히!")).alike?.length,2,"한꺼번에 부른 것은 함께 세운다");
    const ago=s=>sql("UPDATE org_execution_effect SET warned_at=now()-make_interval(secs=>$2) WHERE run_ref=$1 AND warned_at IS NOT NULL",[w.id,s]); await ago(6); assert.equal((await op(b,"d1","send","안녕하세요!")).alike?.length,2,"답을 받지 못해 다시 물은 같은 호출이다"); assert.deepEqual(await op(b,"d2","send","안녕하세요!"),{go:true},"다른 일이면 다시 불러 지나간다");
    await ago(20); assert.deepEqual(await op(b,"d1","send","안녕하세요!"),{go:true},"호출 번호를 주지 않는 하네스도 계속 막히지 않는다"); assert.deepEqual(await op(b,"d3","curl","curl -d x"),{go:true},"다른 도구는 세우지 않는다"); assert.equal((await op(b,"d4","send","두 번째")).go,false,"똑같은 동작은 보여 준 다음에도 막는다");
    assert.deepEqual((await op(b,"d5","gh pr","gh pr create --draft")).alike?.map(x=>x.label),["git push && gh pr create"],"이어 쓴 명령 가운데 하나만 다시 해도 안다");
  },
  "끝을 모르는 동작이 있던 세션도 이어받은 다음 다시 확정하고 옮긴다":async()=>{
    const w=await world({at:"mac"}), a=await w.driver.resolve(w.id); await grantLease(itemsPool,a); assert.equal(await w.driver.confirm(w.id),"confirmed");
    assert.deepEqual(await beginSessionEffect(a,{call:"c1",digest:sha256("보냄"),label:"보냄",checked:false}),{go:true});
    w.phases.idle=false; w.mac.online=false; await w.lease(-60_000); assert.equal(await takeOver(await leaseOf(w.id)),"started"); assert.equal(await w.stage(),"running");
    w.phases.idle=true; w.central.type(w.id,turn(w.conv,"중앙에서","했다")); await sql("UPDATE org_session_outbox SET status='delivered' WHERE session_id=$1",[w.id]);
    await w.go(w.pc); await w.until(async()=>(await lastTransfer(w.id)).to.place.id==="pgt-pc" && await w.stage()==="running","윈도우에서 재개");
    w.pc.type(w.id,turn(w.conv,"윈도우에서","했다")); assert.equal(await w.driver.confirm(w.id),"confirmed");
  },
  "쉬느라 남은 임대가 많아도 방금 끊긴 세션을 가리지 않는다":async()=>{
    const idle=await world({at:"mac"}), busy=await world({at:"mac"});
    for (const w of [idle,busy]) { const a=await w.driver.resolve(w.id); await grantLease(itemsPool,a); await w.lease(w===idle?-900_000:-20_000); }
    await noteLease(idle.id,(await idle.driver.resolve(idle.id)).attempt,{waiting:"idle"}); const seen=async()=>(await overdueLeases(500)).map(l=>l.run).filter(r=>[idle.id,busy.id].includes(r));
    assert.deepEqual(await seen(),[busy.id]); await idle.say("할 일","queued"); assert.deepEqual(await seen(),[busy.id,idle.id],"할 일이 생기면 다시 본다");
  },
  "승인 창에서 멈춰 있던 동작은 이어받은 자리에서 사람에게 다시 묻는다":async()=>{
    const w=await world({at:"mac"}), a=await w.driver.resolve(w.id), op=(who,call,what)=>beginSessionEffect(who,{call,digest:sha256(what),label:what,checked:false});
    await grantLease(itemsPool,a); assert.equal(await w.driver.confirm(w.id),"confirmed");
    await op(a,"c1","도는 것"); await op(a,"c2","둘째"); await askedSessionEffect(a); assert.equal((await sql("SELECT 1 FROM org_execution_effect WHERE run_ref=$1 AND asked_at IS NOT NULL",[w.id])).rowCount,0,"둘 가운데 어느 것인지 모르면 표시하지 않는다");
    await endSessionEffect(a,"c1"); await askedSessionEffect(a);
    w.phases.idle=false; w.mac.online=false; await w.lease(-60_000); assert.equal(await takeOver(await leaseOf(w.id)),"started");
    const b=await w.driver.resolve(w.id); assert.match((await w.inbox()).find(([,t])=>t.startsWith("[라이블리]"))[1],/- 둘째 \(승인을 기다리던 중\)/);
    const again=await op(b,"d1","둘째"); assert.equal(again.go,true); assert.ok(again.ask?.at>0); assert.deepEqual(await op(b,"d2","둘째"),{go:true}); assert.equal((await op(b,"d3","도는 것")).done,true);
  },
  "답을 하던 도중에 저장하면, 끊겼을 때 그 턴을 처음부터 다시 하지 않고 마지막 도구 다음부터 잇는다":async()=>{
    const w=await world({at:"mac"}), a=await w.driver.resolve(w.id); await grantLease(itemsPool,a); await w.say("처음 부탁"); assert.equal(await w.driver.confirm(w.id),"confirmed");
    const cut=async(more={})=>{ w.phases.idle=false; w.mac.online=false; await noteLease(w.id,a.attempt,more); await w.lease(-60_000); await takeOver(await leaseOf(w.id)); await w.until(async()=>await w.stage()==="running" && (await moveNote((await lastTransfer(w.id)).id)).told,"중앙에서 재개"); };
    // 일하는 사이 보낸 말 둘 가운데 하나만 도구 사이에 읽었다. 저장한 뒤에는 모델이 다음 말을 쓰고 둘째 도구가 파일을 고치던 중이다.
    await w.say("긴 일"); await w.say("읽은 말"); await w.say("줄에 선 말"); const queued=JSON.stringify({type:"attachment",sessionId:w.conv,attachment:{type:"queued_command",commandMode:"prompt",prompt:"읽은 말"}})+"\n";
    w.mac.type(w.id,Buffer.concat([line(w.conv,"user","긴 일"),use(w.conv,"t1"),used(w.conv,"t1"),Buffer.from(queued)])); w.mac.disk.set("notes.md","첫 도구까지"); const kept=w.mac.alive(w.id).text;
    w.mac.type(w.id,line(w.conv,"assistant",[{type:"text",text:"이제"}])); assert.equal(await w.driver.halfway(w.id,pause("t1")),"confirmed"); w.mac.type(w.id,use(w.conv,"t2")); w.mac.disk.set("notes.md","둘째 도구가 고치는 중"); await w.say("저장한 뒤에 보낸 말");
    const p=(await lastConfirmed(a)).checkpoint; assert.deepEqual([p.seal.halfway,p.seal.bytes,(await w.logs())[0]],[true,kept.length,["pgt-mac",kept.length]]);
    await cut(); assert.deepEqual([w.central.alive(w.id).text,w.central.disk.get("notes.md")],[kept,"첫 도구까지"]);
    const box=await w.inbox(), told=box.find(([,t])=>t.startsWith("[라이블리]")); assert.match(told[1],/위 기록에 이어서 하던 일을 계속하세요.*위 기록에 없는 요청은/s);
    assert.deepEqual(box.filter(([s])=>s==="queued").map(([,t])=>t).filter(t=>t!==told[1]),["줄에 선 말","저장한 뒤에 보낸 말"]); assert.deepEqual(box.filter(([s])=>s==="delivered").map(([,t])=>t),["처음 부탁","긴 일","읽은 말"]); assert.equal((await lastTransfer(w.id)).lost.idle,undefined);
  },
  "답을 하던 도중에 저장한 뒤 그 턴이 끝나면 끝난 턴으로 다시 확정하고, 사람이 멈춘 답은 이어서 하지 않게 한다":async()=>{
    const long=async()=>{ const w=await world({at:"mac"}), a=await w.driver.resolve(w.id); await grantLease(itemsPool,a); await w.say("긴 일"); assert.equal(await w.driver.confirm(w.id),"confirmed"); w.mac.type(w.id,Buffer.concat([line(w.conv,"user","긴 일"),use(w.conv,"t1"),used(w.conv,"t1")])); assert.equal(await w.driver.halfway(w.id,pause("t1")),"confirmed"); return {w,a}; };
    const {w,a}=await long(); w.mac.type(w.id,line(w.conv,"assistant",[{type:"text",text:"다 했다"}])); assert.equal(await w.driver.confirm(w.id),"confirmed"); const p=(await lastConfirmed(a)).checkpoint; assert.deepEqual([p.seal.halfway,p.seal.queued,p.seal.bytes],[undefined,[],w.mac.alive(w.id).text.length]);
    // 저장한 다음에 멈췄고, 멈춘 턴은 확정하지 못한 채 끊겼다. 쉬는 세션이라 스스로 이어받지 않고, 사람이 고르면 잇는다.
    const {w:v,a:b}=await long(); v.mac.online=false; await v.lease(-60_000); await noteLease(v.id,b.attempt,{phase:"idle",settled:false,resting:true,stopMark:v.mac.alive(v.id).text.length}); assert.equal(await takeOver(await leaseOf(v.id)),"idle"); await takeOver(await leaseOf(v.id),true); await v.until(async()=>await v.stage()==="running" && (await moveNote((await lastTransfer(v.id)).id)).told,"중앙에서 재개");
    const [[,told]]=(await v.inbox()).filter(([s])=>s==="queued"); assert.match(told,/이어서 하지 말고 사용자의 다음 말을 따르세요/); assert.doesNotMatch(told,/계속하세요/);
    // 답은 끝났지만 끝난 턴을 확정하기 전에 끊겼다. 사람이 본 답을 처음부터 되풀이하지 않게 한다.
    const {w:y,a:c}=await long(); y.mac.online=false; await y.lease(-60_000); await noteLease(y.id,c.attempt,{phase:"idle",settled:true,resting:true}); await takeOver(await leaseOf(y.id),true); await y.until(async()=>await y.stage()==="running" && (await moveNote((await lastTransfer(y.id)).id)).told,"중앙에서 재개"); assert.match((await y.inbox()).find(([s])=>s==="queued")[1],/없는 것만 이어서 하세요/);
  },
  "대화를 새로 시작한 뒤에도 앞 대화의 자리와 섞지 않고 읽은 말과 읽지 않은 말을 가린다":async()=>{
    const w=await world({at:"mac"}), a=await w.driver.resolve(w.id), next=randomUUID(); made.push({id:w.id,conv:next}); await grantLease(itemsPool,a); w.mac.type(w.id,turn(w.conv,"긴 말 "+"가".repeat(5_000),"답")); await w.say("앞 대화의 말"); assert.equal(await w.driver.confirm(w.id),"confirmed");
    await sql("UPDATE org_session_state SET claude_session_id=$2 WHERE id=$1",[w.id,next]); const text=Buffer.concat([line(next,"user","새 일"),use(next,"t1"),used(next,"t1")]); Object.assign(w.mac.alive(w.id),{text}); assert.ok(text.length<(await lastConfirmed(a)).checkpoint.seal.bytes);
    await appendSessionLog({nodeId:"pgt-mac",sessionId:next,atOffset:0,data:text.subarray(0,20),harness:"claude",owner:w.owner}); await w.say("새 일"); const left=await w.say("줄에 선 말"); assert.equal(await w.driver.halfway(w.id,pause("t1")),"confirmed"); assert.deepEqual((await lastConfirmed(a)).checkpoint.seal.queued,[left]);
  },
  "도중의 저장은 부른 도구가 모두 끝난 자리에서만 하고, 다음 도구를 붙들어 둔 때를 넘기거나 턴이 끝나면 버린다":async()=>{
    const w=await world({at:"mac"}), a=await w.driver.resolve(w.id), half=(o={},...calls)=>w.driver.halfway(w.id,{...pause(...(calls.length ? calls : ["t1"])),...o}), code=async(...x)=>(await half(...x)).code, points=async()=>Number((await one(itemsPool,"SELECT count(*) AS n FROM org_execution_confirm WHERE run_ref=$1",[w.id])).n);
    assert.equal(await half(),"skipped","맡아 두지 않은 세션이다"); await grantLease(itemsPool,a); w.mac.type(w.id,Buffer.concat([line(w.conv,"user","긴 일"),use(w.conv,"t1")]));
    assert.equal(await code(),"unrecorded","기록 훅이 올린 적이 없다"); await w.mac.hook({conversation:w.conv,owner:w.owner},w.mac.alive(w.id).text);
    // 결과는 도구 뒤의 훅이 끝난 다음에 적힌다. 함께 부른 도구가 남았으면 저장하지 않고, 기다리는 도구가 있으면 바로 그만둔다.
    assert.equal(await code({until:Date.now()+200}),"slow"); w.mac.type(w.id,Buffer.concat([use(w.conv,"t2"),used(w.conv,"t1")])); const t=Date.now(); assert.equal(await code({pressed:true}),"tools"); assert.ok(Date.now()-t<900); assert.equal(await code(),"tools"); assert.equal(await points(),0);
    let n=0; w.mac.fail.read=(_a,go)=>{ if (++n===4) w.mac.type(w.id,used(w.conv,"t2")); return go(); }; assert.equal(await half({},"t1","t2"),"confirmed"); delete w.mac.fail.read; assert.equal(await points(),1);
    // 담는 데 오래 걸려 다음 도구가 시작했거나, 그사이 턴이 끝났다.
    w.mac.type(w.id,Buffer.concat([use(w.conv,"t3"),used(w.conv,"t3")])); for (const [o,want] of [[{until:0},"slow"],[{over:true},"ended"]]) { const h=pause("t3"); w.mac.fail.files=async()=>{ delete w.mac.fail.files; Object.assign(h,o); w.mac.disk.set("notes.md","다음 도구가 고침"); }; assert.equal((await w.driver.halfway(w.id,h)).code,want); }
    assert.equal(await points(),1); w.mac.type(w.id,line(w.conv,"assistant",[{type:"text",text:"이제"}])); w.mac.whole=true; assert.equal(await code({},"t3"),"old-node","앞부분만 잴 줄 모르는 판"); w.mac.whole=false;
    // 말을 전하는 중이면 읽었는지 가릴 수 없다. 중앙의 기록이 원문과 다르면 턴이 끝난 다음에 맞춘다.
    const id=await w.say("보내는 중","sending"); assert.deepEqual(await half({},"t3"),{code:"not-settled",detail:{code:"sending"}}); await sql("DELETE FROM org_session_outbox WHERE id=$1",[id]);
    const real=w.mac.alive(w.id); w.mac.type(w.id,Buffer.concat([use(w.conv,"t4"),used(w.conv,"t4")])); const text=real.text; real.text=Buffer.from(text.toString().replace("처음 부탁","다른 부탁")); assert.equal(await code({},"t4"),"changed"); real.text=text; assert.equal((await w.logs()).length,1,"중앙의 기록은 그대로 둔다");
    // 세션이 혼자 사라졌다. 폴더를 담으려고 같은 번호의 컨테이너를 새로 열게 하지 않는다. 그 자리에서 다시 여는 세션이 거기에 들어간다.
    let opens; w.mac.fail.prepareTransfer=async(_a,go)=>({...await go(),rest:true}); w.mac.fail.files=x=>{ opens=x.rest; }; await half({},"t4"); assert.equal(opens,false); for (const op of ["prepareTransfer","files"]) delete w.mac.fail[op];
    assert.equal(await half({},"t4"),"confirmed"); w.keep.on=false; assert.equal(await half({},"t4"),"skipped","기록을 남기지 않기로 했다");
  },
  "확정하는 사이 새 턴이 시작되면 그 판은 확정하지 않는다":async()=>{
    const w=await world({at:"mac"}), a=await w.driver.resolve(w.id); await grantLease(itemsPool,a);
    w.mac.fail.files=async()=>{ delete w.mac.fail.files; w.mac.type(w.id,line(w.conv,"user","끼어든 말")); };
    assert.deepEqual(await w.driver.confirm(w.id),{code:"changed"}); assert.equal(await lastConfirmed(a),null);
  },
};

const only=process.argv[2];
let failed=0;
try {
  for (const [name,run] of [...Object.entries(cases),...Object.entries(lost)]) {
    if (only && !name.includes(only)) continue;
    try { await run(); console.log("ok "+name); } catch (e) { failed++; console.error("not ok "+name+"\n",e); }
  }
} finally {
  bindTransferBackend(()=>null);
  for (const {id,conv} of made) {
    for (const t of ["org_execution_effect","org_execution_transfer","org_execution_lease","org_execution_confirm","org_execution_files","org_execution_ticket"]) await sql(`DELETE FROM ${t} WHERE run_ref=$1`,[id]);
    await sql("DELETE FROM org_session_outbox WHERE session_id=$1",[id]); await sql("DELETE FROM org_session_state WHERE id=$1",[id]); await sql("DELETE FROM org_node_session_map WHERE box_id=$1",[id]);
    for (const t of ["session_log_chunk","session_log","session"]) await sql(`DELETE FROM ${t} WHERE session_id=$1`,[conv]);
  }
  await itemsPool.end();
}
if (failed) process.exitCode=1;
