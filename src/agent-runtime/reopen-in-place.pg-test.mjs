// #6827. 격리 실행은 붙어 있는데 그 안의 세션만 혼자 사라졌을 때. 가짜 게스트를 실제 접속 경로로 붙여, 언제 같은 번호로 다시 열고 언제 손대지
// 않는지 본다. 실제 Postgres를 쓴다. 앞의 번호는 프로젝트 6827의 엣지 표다(V). N은 짜면서 더한 경우다.
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import express from "express";
import { WebSocket } from "ws";
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
if (!process.env.ITEMS_DATABASE_URL) throw Error("ITEMS_DATABASE_URL 필요");
process.env.ANTHROPIC_API_KEY??="시험"; // 중앙에 AI 로그인이 있다
process.env.PUBLIC_URL??="http://127.0.0.1:1"; // 그 컴퓨터가 파일을 올릴 주소다. 가짜 컴퓨터는 올리지 않는다
const terminal = process.platform === "win32" ? "" : mkdtempSync(join(tmpdir(),"lively-session-gone-"));
if (terminal) {
  process.env.TMUX_BIN=join(terminal,"tmux");
  process.env.HOME=terminal; // 중앙이 읽고 쓰는 대화 기록도 시험용 폴더에 둔다
  // 번호가 a11fe로 시작하는 세션만 중앙에서 돌고 있다.
  writeFileSync(process.env.TMUX_BIN,`#!/bin/sh
case "$*" in
  *kill-session*) exit 0 ;;
  *has-session*-a11fe*) exit 0 ;;
  *) echo "can't find session" >&2; exit 1 ;;
esac
`,{mode:0o700});
  process.once("exit",()=>rmSync(terminal,{recursive:true,force:true}));
}
const D=new URL("../../dist",import.meta.url).href;
const {stampForNew}=await import(D+"/terminal/legacy-chat-session.js");
const [{itemsPool},{setupNodeUpgrade,nodeRpc,nodeSessionGone,nodeSupports},{NODE_OPS,NODE_WS_PATH,PROTO_VER},watch,{banLease,leaseOf,revokeLease},{appendSessionLog},{bindReopening},{restoreKey,restoreSerial},{REOPENED},{registerTerminal},{takeOver},{boxes,deliverQueued},{registerGatewayCapabilities},{kickOutbox}]=
  await Promise.all(["/db/client.js","/node/registry.js","/node/protocol.js","/agent-runtime/execution-watch.js","/agent-runtime/execution-lease.js","/v6/session-log-store.js",
    "/agent-runtime/reopen-in-place.js","/terminal/restore-line.js","/agent-runtime/transfer-texts.js","/terminal/routes.js","/agent-runtime/transfer-control.js",
    "/agent-runtime/box-live.js","/sessions/gateway-capabilities.js","/sessions/session-outbox.js"].map(f=>import(D+f)));

const P="reopen-"+process.pid, folder="project/"+P, sql=(s,a=[])=>itemsPool.query(s,a), wait=ms=>new Promise(f=>setTimeout(f,ms)), sha=s=>createHash("sha256").update(s).digest("hex");
const until=async(what,ok,ms=15_000)=>{ for (const end=Date.now()+ms;;await wait(50)) { const v=await ok(); if (v) return v; if (Date.now()>end) throw Error("오지 않는 상태: "+what); } };
const nodes=[], sockets=[], mine="box-"+P+"%";
const clean=async()=>{
  for (const t of ["org_execution_lease","org_execution_transfer","org_execution_confirm","org_execution_effect"]) await sql(`DELETE FROM ${t} WHERE run_ref LIKE $1`,[mine]);
  for (const t of ["session_log_chunk","session_log","session"]) await sql(`DELETE FROM ${t} WHERE node_id=ANY($1::text[])`,[nodes]);
  await sql("DELETE FROM org_session_outbox WHERE session_id LIKE $1",[mine]); await sql("DELETE FROM org_node_session_map WHERE box_id LIKE $1",[mine]);
  await sql("DELETE FROM org_session_assets WHERE session_id LIKE $1",[mine]);
  await sql("DELETE FROM org_session_conv WHERE box_id LIKE $1",[mine]);
  await sql("DELETE FROM org_session_trash WHERE owner=$1",[P]);
  await sql("DELETE FROM org_session_state WHERE id LIKE $1",[mine]); await sql("DELETE FROM org_node_state WHERE node_id=ANY($1::text[])",[nodes]);
  await sql("DELETE FROM org_node WHERE owner_member=$1",[P]); await sql("DELETE FROM auth_token WHERE user_id=$1",[P]);
  await sql("DELETE FROM project WHERE folder=$1",[folder]); await sql("DELETE FROM org_member WHERE id=$1",[P]);
};
const app=express(); app.use(express.json());
const server=createServer(app); setupNodeUpgrade(server);
// 화면이 부르는 실제 라우트다. 인증만 가짜다.
const reportAuth=new Map();
registerTerminal(app,server,{verifyAccessToken:async t=>({token:t,clientId:reportAuth.has(sha(t)) ? P : t,scopes:[],expiresAt:Math.floor(Date.now()/1000)+3600,
  extra:reportAuth.has(sha(t)) ? await reportAuth.get(sha(t))(t) : {userId:t,scopes:[],projects:[]}})});
server.listen(0,"127.0.0.1"); await once(server,"listening");
watch.bindExecution(); bindReopening();
registerGatewayCapabilities({trackedSession:{at:watch.trackedAt,movedTo:watch.movedTo,leaving:watch.leaving,lost:watch.promptForLost,deliver:(id,node)=>deliverQueued(id,{kind:"node",id:node})}}); // index.ts와 같다

/** 그 컴퓨터. rows가 지금 떠 있는 세션이고, push하면 목록을 올린다. 세션의 said에 적은 답을 먼저 쓴다. 답이 던지면 그 컴퓨터가 실패했다고 답한 것이다. knows가 거짓이라고 답한 연산은 모르는 컴퓨터다. */
async function computer(id="guest-"+randomBytes(8).toString("hex"), knows=()=>true) {
  const token="lvk_"+randomUUID().replaceAll("-",""), c={id,rows:new Map(),said:new Map(),heard:[],ws:null};
  nodes.push(id);
  await sql("INSERT INTO auth_token(token_hash,user_id,label,scopes) VALUES ($1,$2,$3,'[]')",[sha(token),P,"node:"+id]);
  await sql("INSERT INTO org_node(id,name,owner_member,token_hash,guest) VALUES ($1,$1,$2,$3,$4::jsonb)",[id,P,sha(token),id.startsWith("guest-") ? JSON.stringify({state:"ready",at:new Date().toISOString()}) : null]);
  const start=async a=>{
    await c.beforeCreate?.(a.input);
    if (c.rejectCreate) throw Error("열기 거절");
    const at=a.input.preissued.id, row=shown(at,{harness:a.input.harness,runtimeRaw:stampForNew(a.input.harness)});
    c.rows.set(at,row); c.push(); return {...row,dir:"/다시/"+at};
  };
  const usual={gone:a=>!c.rows.has(a.id),list:()=>[...c.rows.values()],create:start,createAppSession:start,kill:a=>{ c.rows.delete(a.id); c.push(); return {}; },
    forkStage:()=>({state:'done',created:true,file:'/tmp/converted.jsonl'}),observe:()=>({state:"running",at:Date.now()}),adopt:()=>({ok:true,marked:false,at:Date.now()}),stop:a=>{ c.rows.delete(a.session); c.push(); return {ok:true}; },
    read:()=>({size:0,data:""}),prepareTransfer:()=>({ok:false,code:"too-long"})};
  c.push=()=>c.ws.send(JSON.stringify({t:"state",sessions:[...c.rows.values()],res:null}));
  c.attach=async()=>{
    const ws=c.ws=new WebSocket(`ws://127.0.0.1:${server.address().port}${NODE_WS_PATH}`,{headers:{authorization:"Bearer "+token}}); sockets.push(ws);
    ws.on("message",async raw=>{
      const m=JSON.parse(String(raw)); if (m.t!=="req") return;
      const op=m.op==="exec" ? m.args.op : m.op, at=m.op==="exec" ? m.args.session : m.args?.input?.preissued?.id ?? m.args?.id, f=c.said.get(at)?.[op] ?? usual[op];
      c.heard.push({op,at,args:m.args});
      try { ws.send(JSON.stringify({t:"res",id:m.id,ok:true,data:f ? await f(m.args) : {}})); } catch (e) { if (ws.readyState===1) ws.send(JSON.stringify({t:"res",id:m.id,ok:false,error:e.message})); }
    });
    await once(ws,"open");
    // 로그인을 빌려주는 능력은 알리지 않는다. 시험을 돌리는 컴퓨터의 진짜 로그인을 읽지 않게 한다.
    ws.send(JSON.stringify({t:"hello",ver:PROTO_VER,caps:NODE_OPS.filter(o=>o!=="lendLogin" && knows(o)),harnesses:["claude","codex"],platform:"linux"}));
    await until("붙음",()=>nodeSupports(id,"exec")); c.push();
  };
  await c.attach();
  return c;
}
const shown=(id,o={})=>({id,label:id,harness:"claude",dir:"/w",autoApprove:false,owner:P,owned:false,created:1,attached:false,invites:[],flags:{},projectId:0,agentState:"offline",...o});
const idle=(o={})=>({phase:"idle",bg:0,wake:0,cron:0,harness:"claude",...o}), busy=(o={})=>idle({phase:"busy",...o});
const set=(id,k,v)=>sql(`UPDATE org_session_state SET ${k}=$2 WHERE id=$1`,[id,v]);
/** 그 컴퓨터에 있는 대화 원문. said에 넣는다. */
const talk=(...rows)=>{ const b=Buffer.from(rows.map(r=>JSON.stringify(r)+"\n").join("")); return {read:a=>({size:b.length,data:b.subarray(a.offset,a.offset+a.len).toString("base64")})}; };
const line=(type,text)=>({type,message:{role:type,content:[{type:"text",text}]}}), using={type:"assistant",message:{role:"assistant",content:[{type:"tool_use",id:"t",name:"Bash",input:{}}]}}, ended={type:"system",subtype:"turn_duration",durationMs:1};
const cut=talk(line("user","긴 일"),line("user","[Request interrupted by user]"));
/** 바빠서 원문을 끝내 주지 못하는 컴퓨터와, 두 번 못 주고 세 번째에 주는 컴퓨터. */
const deaf={read:()=>{ throw Error("바쁩니다"); }}, later=o=>{ let n=0; return {read:a=>{ if (n++<2) throw Error("바쁩니다"); return o.read(a); }}; };

let n=0;
/** 그 컴퓨터에서 도는 세션. phase가 null이면 훅이 이 서버에 알린 것이 없다. cols는 행에 적을 값, seen은 목록에 실릴 값이다. */
async function live(c,{phase=busy(),cols={},seen={},said={},recorded=true,id=`box-${P}-${++n}`}={}) {
  const conv=randomUUID(), s={id,conv,c};
  const v={owner:P,harness:"claude",node_id:c.id,claude_session_id:conv,root_key:"shared",subpath:folder,kind:"human",created:1,...cols};
  if (v.owner) await sql(`INSERT INTO org_session_state(id,${Object.keys(v).join()}) VALUES ($1,${Object.keys(v).map((_,i)=>"$"+(i+2)).join()})`,[id,...Object.values(v)]);
  if (recorded) await appendSessionLog({nodeId:c.id,sessionId:conv,atOffset:0,data:Buffer.from('{"type":"user"}\n'),harness:"claude",owner:P});
  c.said.set(id,said); c.rows.set(id,shown(id,{harness:v.harness,...seen})); c.push();
  await until("목록에 오름",()=>nodeSessionGone(c.id,id).then(x=>x===false));
  // 턴이 끝났다는 보고는 중앙에 확정하느라 오래 걸린다. 임대에 그 단계가 적힌 데까지만 기다린다.
  if (phase) { const p={...phase,harness:v.harness}; await Promise.race([watch.onPhase(id,p),until("단계",async()=>(await leaseOf(id))?.state.phase===p.phase)]); }
  return s;
}
const vanish=s=>{ s.c.rows.delete(s.id); s.c.push(); };
const heard=(s,op)=>s.c.heard.filter(h=>h.op===op && h.at===s.id);
const state=async s=>(await sql("SELECT *,end_note->>'why' AS why FROM org_session_state WHERE id=$1",[s.id])).rows[0];
const box=async s=>(await sql("SELECT text,status FROM org_session_outbox WHERE session_id=$1 ORDER BY seq,id",[s.id])).rows;
/** 입력함의 말이 다 닿기를 기다려, 닿은 차례대로 댄다. */
const reached=async s=>{ const rows=()=>sql("SELECT text,status FROM org_session_outbox WHERE session_id=$1 ORDER BY delivered_at",[s.id]).then(r=>r.rows); await until("다 닿음",async()=>(await rows()).every(r=>r.status==="delivered")); return (await rows()).map(r=>r.text); };
const reopened=async s=>{ await until("다시 엶",()=>heard(s,"create").length); await until("안내가 닿음",async()=>(await box(s)).some(r=>r.text.startsWith(REOPENED) && r.status==="delivered")); };
/** 다시 열지 않은 것을 본다. 그 컴퓨터가 올린 목록을 서버가 다 읽고, 다시 열지 정하는 일도 끝난 다음이다. 같은 줄의 뒤에 서서 기다린다. why는 적힌 까닭이다. */
const left=async(s,why)=>{ await nodeRpc(s.c.id,"list",{}).catch(()=>null); await restoreSerial.run(restoreKey(s.id),async()=>undefined); assert.equal(heard(s,"create").length,0,"다시 열지 않는다"); assert.equal((await state(s))?.why ?? null,why); assert.equal((await box(s)).filter(r=>r.text.startsWith(REOPENED) && r.status!=="sent").length,0,"안내도 없다"); };
/** 열었다가 되돌린 것을 본다. 새로 연 것을 끄고 이으라고 하지 않는다. 구운 토큰은 그 세션이 끝난 것일 때만 거둔다. */
const undone=async(s,{tokens=0}={})=>{
  await until("엶",()=>heard(s,"create").length); await until("끔",()=>heard(s,"kill").length); await restoreSerial.run(restoreKey(s.id),async()=>undefined);
  assert.ok(!s.c.rows.has(s.id),"새로 연 것을 끈다"); assert.deepEqual((await box(s)).filter(r=>r.text.startsWith(REOPENED)),[],"이으라고 하지 않는다");
  assert.equal((await sql("SELECT 1 FROM auth_token WHERE label LIKE $1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>now()+interval '1 hour')",["%"+s.id])).rowCount>0,tokens>0,"구운 토큰");
};
/** 서버가 그 컴퓨터의 목록을 여기까지 다 읽었다. */
const seenBy=c=>nodeRpc(c.id,"list",{});
/** 사람이 화면에서 누르는 것. */
const press=async(method,at,body,by=P)=>{
  const r=await fetch(`http://127.0.0.1:${server.address().port}/api/ui/terminal/${at}`,{method,headers:{authorization:"Bearer "+by,"content-type":"application/json"},...(body ? {body:JSON.stringify(body)} : {})}), said=await r.json().catch(()=>({}));
  assert.equal(r.status,200,JSON.stringify(said)); return said;
};
const shelve=s=>press("DELETE",`sessions/${s.id}?node=${s.c.id}&reclaim=1`);
const toss=async s=>assert.deepEqual((await press("POST","session-trash",{op:"trash",ids:[s.id]})).skipped,[]);
/** 사람이 끝냈거나 버린 세션이다. 끝낸 것은 임대를 거두고, 버린 것은 남아 있어도 중앙이 이어받지 않는다. */
const unheld=async s=>{ const l=await leaseOf(s.id); if (l && !l.revoked) await rests(s); };
/** 다시 할 일이 없는 세션이다. 임대가 끝나도 중앙이 이어받지 않는다. */
const rests=async s=>{ await sql("UPDATE org_execution_lease SET lease_until=now()-interval '1 minute' WHERE run_ref=$1",[s.id]); assert.equal(await takeOver(await leaseOf(s.id)),"idle","중앙이 그 일을 이어받으려 한다"); };
/** 다시 열려다 실패해 까닭이 적혔다. */
const lost2=s=>until("까닭",async()=>(await state(s)).why==="lost").then(()=>restoreSerial.run(restoreKey(s.id),async()=>undefined));
const lost=(s,ms)=>until("까닭",async()=>(await state(s)).why==="lost",ms).then(()=>left(s,"lost"));
/** 중앙으로 옮기는 중이다. */
const move=async(s,stage="fenced")=>{
  const id=randomUUID(), from=await boxes.resolve(s.id), to={...from,attempt:"다음",place:{kind:"central"}}, seat={id,attempt:to.attempt,place:to.place,expiresAt:Date.now()+600_000};
  await sql("INSERT INTO org_execution_transfer(move_id,run_ref,from_attempt,to_attempt,stage,payload) VALUES ($1,$2,$3,$4,$5,$6::jsonb)",[id,s.id,from.attempt,to.attempt,stage,JSON.stringify({id,stage,from,to,seat,request:{tools:[]},created:Date.now()})]);
};
const told=(s,ago)=>sql("INSERT INTO org_session_outbox(session_id,seq,text,status,created_at) VALUES ($1,(SELECT COALESCE(MAX(seq),0)+1 FROM org_session_outbox WHERE session_id=$1),$2,'sent',now()-$3::interval)",[s.id,REOPENED+" 앞서",ago]);

let failed=0, hook=false;
const only=process.env.ONLY?.split(","), tests=[], alone=[], test=(name,f,into=tests)=>{ if (!only || only.includes(name.split(" ")[0])) into.push({name,f}); };
const run=async({name,f})=>{ try { await f(); console.log("ok "+name); } catch (e) { failed++; console.error("not ok "+name+"\n   "+String(e?.message ?? e).split("\n").slice(0,6).join("\n   ")); } };
try {
  await clean(); await sql("INSERT INTO org_member(id,display_name) VALUES ($1,$1)",[P]); await sql("INSERT INTO project(name,folder) VALUES ($1,$2)",[P,folder]);
  hook=(await sql("INSERT INTO org_hook(id,label,event,harness,source_code,content_hash,enabled) VALUES ('session-log-capture','기록','Stop','all','x','x',true) ON CONFLICT DO NOTHING RETURNING id")).rowCount>0;
  const g=await computer(), pc=await computer(P+"-mac");
  test("V1 일하던 중 사라지면 같은 번호로 다시 열고 이으라고 한 번 말한다",async()=>{
    const s=await live(g); assert.ok(await leaseOf(s.id)); vanish(s); await reopened(s); await wait(2_500);
    const [made,...more]=heard(s,"create"); assert.equal(more.length,0,"한 번만 연다"); assert.equal(made.args.input.preissued.id,s.id); assert.equal(made.args.input.resume,s.conv); assert.equal(made.args.input.resumeAsIs,true,"줄여서 열지 묻는 창을 띄우지 않는다");
    assert.ok(made.args.input.preissued.hookToken,"훅이 쓸 토큰을 새로 굽는다"); assert.equal(made.args.input.subpath,folder); assert.deepEqual((await box(s)).map(r=>r.status),["delivered"]);
    const now=await state(s); assert.equal(now.why,null); assert.equal(now.node_id,g.id); assert.equal(now.dir,"/다시/"+s.id); assert.equal(now.claude_session_id,s.conv);
  });
  test("V2 쉬던 중 사라지면 열지 않고 까닭만 적는다",async()=>{ const s=await live(g,{phase:idle()}); vanish(s); await lost(s); });
  test("V2b 턴은 끝났어도 AI가 기다리는 작업이 남았으면 연다. 띄워 둔 서버뿐이면 열지 않는다",async()=>{
    const [a,b]=await Promise.all([live(g,{phase:idle({bg:1})}),live(g,{phase:idle({bg:1,waits:false})})]); vanish(a); vanish(b); await Promise.all([reopened(a),lost(b)]);
  });
  test("V3 라이블리가 끄라고 보낸 것이면 열지 않고 아무것도 적지 않는다. 끝낸 것도 옮긴 것도 같다",async()=>{
    const [a,b]=await Promise.all([live(g),live(g)]); // 끈 쪽은 노드의 답을 받은 다음에 행을 고친다. 목록이 먼저 온다.
    await nodeRpc(g.id,"kill",{user:{userId:P},id:a.id}); await nodeRpc(g.id,"exec",{op:"stop",session:b.id}); await Promise.all([left(a,null),left(b,null)]);
  });
  test("V3c 사라진 것을 안 다음에라도 끄라고 했으면 열지 않는다",async()=>{ const s=await live(g); vanish(s); await wait(300); await nodeRpc(g.id,"kill",{user:{userId:P},id:s.id}); await left(s,null); });
  test("V3b 끄라고 한 세션이 같은 번호로 다시 왔다가 혼자 사라지면 연다",async()=>{
    const s=await live(g); await nodeRpc(g.id,"kill",{user:{userId:P},id:s.id}); await wait(300); g.rows.set(s.id,shown(s.id)); g.push(); await wait(300); vanish(s); await reopened(s);
  });
  test("V3d 사양을 바꿔 같은 번호로 다시 연 뒤에 혼자 사라지면 연다. 앞서 끄라고 한 것은 지난 판의 일이다",async()=>{
    const s=await live(g,{said:{stop:()=>({ok:true}),start:()=>({state:"running"})}}); // 목록은 그 사이를 보지 못했다
    await nodeRpc(g.id,"exec",{op:"stop",session:s.id}); await nodeRpc(g.id,"exec",{op:"start",session:s.id}); vanish(s); await reopened(s);
  });
  test("V4 하네스가 스스로 정상으로 끝난 것이면 열지 않는다",async()=>{
    const [a,b]=await Promise.all([live(g),live(g)]); await set(a.id,"exited_at",new Date()); await set(b.id,"end_note",{v:1,why:"harness_exit",at:1}); vanish(a); vanish(b); await Promise.all([left(a,null),left(b,"harness_exit")]); await rests(b);
  });
  test("V5 일하던 하네스가 오류로 끝났으면 연다",async()=>{ const s=await live(g); await set(s.id,"end_note",{v:1,why:"harness_crash",at:1,code:137}); vanish(s); await reopened(s); assert.equal((await state(s)).why,null); });
  test("V5b 오류로 끝난 하네스가 까닭을 알리는 사이 셸만 남은 모습이 목록에 올랐어도 연다",async()=>{ const s=await live(g,{seen:{agentState:"exited"}}); await set(s.id,"end_note",{v:1,why:"harness_crash",at:1,code:137}); vanish(s); await reopened(s); });
  test("V6 뜨자마자 끝난 것이면 열지 않는다",async()=>{ const s=await live(g); await set(s.id,"end_note",{v:1,why:"launch_fail",at:1,prov:true}); vanish(s); await left(s,"launch_fail"); });
  test("V7 그 컴퓨터가 아직 있다고 하거나 답하지 못하면 열지도 적지도 않는다",async()=>{
    const [a,b]=await Promise.all([live(g,{said:{gone:()=>false}}),live(g,{said:{gone:()=>{ throw Error("바쁩니다"); }}})]); vanish(a); vanish(b); await Promise.all([left(a,null),left(b,null)]); assert.ok(heard(b,"gone").length>1,"한 번 답하지 못했다고 그만두지 않는다");
  });
  test("V8 격리 실행이 아닌 컴퓨터의 세션은 전과 같다",async()=>{ const s=await live(pc); vanish(s); await left(s,null); });
  test("V9 행이 다른 자리를 가리키거나, 옮기는 중이거나, 이어진 세션이 있거나, 행이 없으면 열지 않는다",async()=>{
    const [a,b,c,d]=await Promise.all([live(g),live(g),live(g),live(g)]);
    await set(a.id,"node_id",pc.id); await set(b.id,"superseded_by","box-다음"); await sql("DELETE FROM org_session_state WHERE id=$1",[c.id]);
    await move(d);
    for (const s of [a,b,c,d]) vanish(s); await Promise.all([left(a,null),left(b,null),left(c,null),left(d,null)]);
  });
  test("V10 끊겼다가 다시 붙은 뒤의 첫 목록에서 빠진 것은 사라진 것으로 보지 않는다",async()=>{
    const c=await computer(), s=await live(c); c.ws.terminate(); await until("끊김",()=>!nodeSupports(c.id,"exec")); c.rows.delete(s.id); await c.attach(); c.push(); await left(s,null);
  });
  test("V11 한 시간에 두 번까지만 연다",async()=>{
    const [a,b,c]=await Promise.all([live(g),live(g),live(g)]); await told(a,"10 minutes"); for (const ago of ["10 minutes","50 minutes"]) await told(b,ago); for (const ago of ["61 minutes","2 hours","10 minutes"]) await told(c,ago);
    for (const s of [a,b,c]) vanish(s); await Promise.all([reopened(a),lost(b),reopened(c)]);
  });
  test("V12 다시 열지 못하면 까닭을 적고 임대를 남겨 중앙이 이어받게 한다",async()=>{
    const s=await live(g,{said:{create:()=>{ throw Error("메모리가 모자랍니다"); }}}); vanish(s); await until("까닭",async()=>(await state(s)).why==="lost"); assert.equal(heard(s,"create").length,1,"거듭 열지 않는다");
    const l=await leaseOf(s.id); assert.ok(l && !l.revoked); assert.equal(l.state.phase,"busy"); assert.deepEqual(await box(s),[]); await wait(500); assert.equal((await sql("SELECT 1 FROM auth_token WHERE label LIKE $1 AND revoked_at IS NULL",["%"+s.id])).rowCount,0,"구운 토큰을 거둔다");
  });
  test("V13 대화 번호를 모르면 열지 않는다",async()=>{ const s=await live(g,{cols:{claude_session_id:null}}); vanish(s); await lost(s); });
  test("V14 먼저 줄을 선 복원이 살렸으면 열지 않고, 뒤에 선 복원은 이미 살아난 세션을 본다",async()=>{
    const [a,b]=await Promise.all([live(g),live(g)]);
    const person=restoreSerial.run(restoreKey(a.id),async()=>{ await wait(1_000); await set(a.id,"superseded_by","box-사람이-연-것"); }); vanish(a);
    vanish(b); await until("알아챔",()=>nodeSessionGone(g.id,b.id)); const later=restoreSerial.run(restoreKey(b.id),()=>nodeSessionGone(g.id,b.id));
    await person; await Promise.all([left(a,null),later.then(x=>assert.equal(x,false,"뒤에 선 복원은 살아 있다는 답을 듣는다")),reopened(b)]); assert.equal(heard(b,"create").length,1);
  });
  test("V17 사람이 연 종류가 아니면 열지 않는다",async()=>{ const all=await Promise.all(["task","auxiliary","managed"].map(kind=>live(g,{cols:{kind}}))); all.forEach(vanish); await Promise.all(all.map(s=>left(s,null))); });
  test("V19 밀린 말이 있으면 안내가 먼저 닿고 그다음에 밀린 말이 닿는다. 쉬던 세션도 밀린 말이 있으면 연다",async()=>{
    const both=await Promise.all([live(g),live(g,{phase:idle()})]); for (const s of both) await sql("INSERT INTO org_session_outbox(session_id,seq,text) VALUES ($1,7,'밀린 말')",[s.id]);
    for (const s of both) vanish(s); await Promise.all(both.map(reopened));
    for (const s of both) { const [first,...rest]=await reached(s); assert.ok(first.startsWith(REOPENED)); assert.deepEqual(rest,["밀린 말"]); }
  });
  test("V20 다시 연 뒤에는 앞의 임대가 남지 않고, 다음 단계 보고가 새로 맡긴다",async()=>{
    const s=await live(g), was=await leaseOf(s.id); vanish(s); await reopened(s); assert.equal(await leaseOf(s.id),null); await watch.onPhase(s.id,busy()); const l=await leaseOf(s.id); assert.ok(l && l.renewedAt>was.renewedAt); assert.equal(l.attempt,s.id);
    assert.equal((await sql("SELECT 1 FROM org_execution_transfer WHERE run_ref=$1",[s.id])).rowCount,0,"중앙이 이어받지 않는다");
  });
  test("N1 여는 사이에 사람이 끝내면 새로 연 것을 끈다. 지운 것도 같다",async()=>{
    const open=s=>a=>{ const at=a.input.preissued.id; g.rows.set(at,shown(at)); g.push(); return {...shown(at)}; };
    const a=await live(g), b=await live(g); g.said.set(a.id,{create:async x=>{ await set(a.id,"end_note",{v:1,why:"stop",at:1}); return open()(x); }}); g.said.set(b.id,{create:async x=>{ await sql("DELETE FROM org_session_state WHERE id=$1",[b.id]); return open()(x); }});
    vanish(a); vanish(b); for (const s of [a,b]) await undone(s); assert.equal((await state(a)).why,"stop");
  });
  test("N2 다른 번호로 뜨면 그것을 끄고 실패로 본다",async()=>{
    const s=await live(g), other=`box-${P}-other`; g.said.set(s.id,{create:()=>{ g.rows.set(other,shown(other)); g.push(); return shown(other); }}); vanish(s); await until("까닭",async()=>(await state(s)).why==="lost"); assert.ok(g.heard.some(h=>h.op==="kill" && h.at===other)); assert.deepEqual(await box(s),[]);
  });
  test("N3 답만 잃고 떠 있으면 연 것으로 본다",async()=>{ const s=await live(g); g.said.set(s.id,{create:()=>{ g.rows.set(s.id,shown(s.id)); g.push(); throw Error("node-rpc-timeout"); }}); vanish(s); await reopened(s); assert.equal((await state(s)).why,null); });
  test("N4 여는 사이에 끊기면 아무것도 적지 않고 임대를 남긴다. 중앙이 이어받는다. 떴다고 답하고 목록에 오르기 전에 끊겨도 같다",async()=>{
    await Promise.all([0,300].map(async ms=>{
      const c=await computer(), s=await live(c); c.said.set(s.id,{create:async()=>{ if (ms) setTimeout(()=>c.ws.terminate(),ms); else c.ws.terminate(); return shown(s.id); }}); vanish(s); await until("엶",()=>heard(s,"create").length); await wait(ms ? 9_000 : 3_000);
      assert.equal((await state(s)).why,null); const l=await leaseOf(s.id); assert.ok(l && !l.revoked); assert.deepEqual(await box(s),[]);
    }));
  });
  test("N5 사람이 턴을 멈춘 뒤였으면 그 일을 다시 시키지 않는다",async()=>{
    const s=await live(g,{said:cut}); vanish(s); await lost(s); await rests(s);
  });
  test("N6 하네스가 이미 끝나 셸만 남아 있던 것이면 열지 않는다",async()=>{ const s=await live(g,{seen:{agentState:"exited"}}); vanish(s); await left(s,null); await rests(s); });
  test("N7 중앙이 이미 거둔 임대면 열지도 까닭을 적지도 않는다. 쉬던 세션도 같다",async()=>{
    const [a,b]=await Promise.all([live(g),live(g,{phase:idle()})]); for (const s of [a,b]) { assert.ok(await leaseOf(s.id)); await revokeLease(itemsPool,{run:s.id,attempt:s.id,place:{kind:"node",id:g.id}}); vanish(s); } await Promise.all([left(a,null),left(b,null)]);
  });
  test("N8 이 서버가 다시 떠 훅에게 들은 것이 없으면 그 컴퓨터의 목록으로 안다. 아무 말도 없으면 열지 않는다",async()=>{
    const now=Math.floor(Date.now()/1000), [a,b,c]=await Promise.all([live(g,{phase:null,seen:{lastReport:{phase:"busy",at:now}}}),live(g,{phase:null,seen:{lastReport:{phase:"idle",at:now,bg:0,wake:0,cron:0}}}),live(g,{phase:null})]);
    for (const s of [a,b,c]) vanish(s); await Promise.all([reopened(a),lost(b),lost(c)]);
  });
  test("N9 오래 걸려도 여는 동안 임대가 끝나지 않는다",async()=>{
    const s=await live(g); let at=null; g.said.set(s.id,{create:async()=>{ at=(await leaseOf(s.id)).leaseUntil-Date.now(); g.rows.set(s.id,shown(s.id)); g.push(); return shown(s.id); }});
    await sql("UPDATE org_execution_lease SET lease_until=now()+interval '3 seconds' WHERE run_ref=$1",[s.id]); vanish(s); await reopened(s); assert.ok(at>50_000,"여는 때 남은 임대: "+at);
  });
  test("N10 codex는 대화에 적힌 모델로 이어 연다",async()=>{
    const s=await live(g,{cols:{harness:"codex",flags:{"--model":"옛 모델","--sandbox":"x"}},recorded:false});
    vanish(s); await reopened(s);
    assert.equal(g.rows.get(s.id).runtimeRaw,"terminal");
    assert.equal(heard(s,"sendKeys").length,1,"복원 안내를 터미널로 딱 한 번 보낸다");
    const {flags,savedFlags}=heard(s,"create")[0].args.input; assert.deepEqual([flags,savedFlags],[{"--sandbox":"x"},true],"저장해 둔 값이라고 알린다(#6830)");
  });
  test("N10b 새 격리 환경에서 코덱스의 중앙 로그인이 끊겼으면 자동으로 다시 열지 않는다",async()=>{
    const {guestLogins,createGuestLogins}=await import(D+"/ai-accounts/guest-login.js");
    const c=await computer(), s=await live(c,{cols:{harness:"codex"},recorded:false,phase:null,seen:{working:true}});
    const logins=await guestLogins(), before=logins.beforeSession;
    // 이 컴퓨터에만 중앙 로그인을 빌려준 상황을 만든다. 실제 계정 파일과 중앙 확인 서비스는 쓰지 않는다.
    const lent=createGuestLogins({
      file:async(_,provider)=>provider==="openai" ? {text:"{}",token:"시험",until:null} : null,
      send:async(_,ai)=>ai==="codex" ? "lent" : "none",online:()=>true,remember:async()=>{},
      workspace:()=>P,later:()=>{},now:Date.now,
    });
    let checked=0;
    logins.beforeSession=(node,member,check)=>node!==c.id ? before(node,member,check)
      : lent.beforeSession(node,member,check && (async()=>{ checked++; return "dead"; }));
    try {
      vanish(s); await left(s,"lost");
      assert.equal(checked,1,"세션을 만들기 전에 중앙 로그인을 확인한다");
      assert.ok(!c.heard.some(h=>h.op==="create" || h.op==="createAppSession"),"생성 요청을 보내지 않는다");
    } finally { logins.beforeSession=before; }
  });
  test("N11 기록은 남아도 이어 열 줄 모르는 AI는 까닭만 적는다",async()=>{ const s=await live(g,{cols:{harness:"antigravity"},recorded:false}); vanish(s); await lost(s); });
  test("N12 여럿이 한꺼번에 사라져도 저마다 한 번씩 연다",async()=>{ const c=await computer(), all=await Promise.all([live(c),live(c),live(c)]); c.rows.clear(); c.push(); await Promise.all(all.map(reopened)); for (const s of all) assert.equal(heard(s,"create").length,1); });
  const crash=s=>set(s.id,"end_note",{v:1,why:"harness_crash",at:1,code:137});
  /** 뜨는 사이에 일이 생긴다. */
  const meanwhile=(s,f)=>g.said.set(s.id,{create:async a=>{ await f(s); const at=a.input.preissued.id; g.rows.set(at,shown(at)); g.push(); return shown(at); }});
  for (const [what,act] of [["보관하면",shelve],["휴지통에 넣으면",toss]]) test(`N13 오류로 끝난 세션을 다시 여는 사이에 사람이 ${what} 열지 않고, 이미 떴으면 끈다. 맡긴 임대가 없는 세션도 같다`,async()=>{
    const bare={phase:null,seen:{lastReport:{phase:"busy",at:Math.floor(Date.now()/1000)}}}, all=await Promise.all([live(g),live(g),live(g,bare),live(g,bare)]), [a,b,c,d]=all;
    await Promise.all(all.map(crash)); for (const s of [b,d]) meanwhile(s,act); for (const s of all) vanish(s); await seenBy(g); await Promise.all([a,c].map(act));
    await Promise.all([left(a,"harness_crash"),undone(b),left(c,"harness_crash"),undone(d)]); await Promise.all(all.map(unheld));
  });
  for (const [what,act] of [["보관하면",shelve],["휴지통에 넣으면",toss]]) test(`N18 까닭이 이미 적힌 세션을 사람이 ${what} 중앙도 이어받지 않는다`,async()=>{
    const s=await live(g,{said:{create:()=>{ throw Error("메모리가 모자랍니다"); }}}); vanish(s); await lost2(s); assert.equal((await leaseOf(s.id))?.revoked,false); await act(s); await unheld(s);
    if (act===shelve) { const mac=await live(pc); await crash(mac); await act(mac); await unheld(mac); }
  });
  test("N14 여는 사이에 옮기기가 시작되면 새로 연 것을 끄고 그 이동에 맡긴다",async()=>{
    const s=await live(g); meanwhile(s,()=>move(s)); vanish(s); await undone(s,{tokens:1}); assert.equal((await state(s)).why,null);
  });
  test("N15 여는 사이에 끄라고 한 것은, 그 컴퓨터의 목록에서 그 까닭으로 빠진 다음에도 잊지 않는다",async()=>{
    const s=await live(g); g.said.set(s.id,{create:async()=>{ g.rows.set(s.id,shown(s.id)); g.push(); await seenBy(g); await nodeRpc(g.id,"kill",{user:{userId:P},id:s.id}); await seenBy(g); return shown(s.id); }}); vanish(s); await undone(s);
  });
  test("N16 끝을 알리지 않는 판은 사람이 끝낸 것과 가를 수 없다. 까닭을 적지 않는다",async()=>{
    const all=await Promise.all(["shell","opencode"].map(harness=>live(g,{cols:{harness},recorded:false,phase:null}))); all.forEach(vanish); await Promise.all(all.map(s=>left(s,null)));
  });
  test("N17 AI가 일하는 사이에 보내 하네스의 줄에 서 있던 말은 다시 전한다. 안내 다음이고 밀린 말보다 먼저다",async()=>{
    const op=(operation,content)=>({type:"queue-operation",operation,content});
    const s=await live(g,{said:talk(op("enqueue","읽은 말"),op("enqueue","첫째 말"),op("remove","읽은 말"),op("enqueue","둘째 말"))}); await sql("INSERT INTO org_session_outbox(session_id,seq,text) VALUES ($1,7,'밀린 말')",[s.id]);
    vanish(s); await reopened(s); const [first,...rest]=await reached(s); assert.ok(first.startsWith(REOPENED)); assert.deepEqual(rest,["첫째 말","둘째 말","밀린 말"]);
  });
  test("N19 턴이 끝난 것을 그 컴퓨터의 목록만 알고 임대에는 일하는 중으로 남았어도, 열지 않고 중앙도 이어받지 않는다",async()=>{
    const s=await live(g,{seen:{lastReport:{phase:"idle",at:Math.floor(Date.now()/1000)+60,bg:0,wake:0,cron:0}}}); assert.equal((await leaseOf(s.id)).state.phase,"busy"); vanish(s); await lost(s); await rests(s);
  });
  test("N20 뜨자마자 끝났거나 앞서 다시 열지 못한 세션에 하던 일이 남았으면 중앙이 이어받게 둔다",async()=>{
    const [a,b]=await Promise.all([live(g),live(g)]); await set(a.id,"end_note",{v:1,why:"launch_fail",at:1,prov:true}); await set(b.id,"end_note",{v:1,why:"lost",at:1}); vanish(a); vanish(b);
    await Promise.all([left(a,"launch_fail"),left(b,"lost")]); for (const s of [a,b]) assert.equal((await leaseOf(s.id)).state.resting,false);
  });
  test("N21 다시 연 다음 말을 전하다 실패해도, 남은 말은 밀린 말을 살피는 정비가 그 컴퓨터로 마저 전한다",async()=>{
    const s=await live(g); let down=true; g.said.set(s.id,{sendKeys:()=>{ if (down) throw Error("바쁩니다"); return {}; }}); await sql("INSERT INTO org_session_outbox(session_id,seq,text) VALUES ($1,7,'밀린 말')",[s.id]);
    vanish(s); await until("한 번 실패함",async()=>(await box(s)).map(r=>r.status).join()==="sent,queued"); assert.equal(await leaseOf(s.id),null,"맡긴 임대가 없어 이어받기의 정비는 이 세션을 보지 않는다");
    down=false; kickOutbox(s.id); await until("마저 닿음",async()=>(await box(s))[1].status==="delivered"); assert.equal(heard(s,"sendKeys").at(-1).args.text,"밀린 말");
  });
  test("N22 접은 이동이 남긴 거둔 임대는 이 세션의 실행권이 아니다. 그것이 있어도 다시 연다",async()=>{
    const all=await Promise.all([pc,g].map(async to=>{ const s=await live(g,{phase:null,seen:{lastReport:{phase:"busy",at:Math.floor(Date.now()/1000)}}}); await banLease({run:s.id,attempt:"접은-시도-"+s.id,place:{kind:"node",id:to.id}}); assert.ok((await leaseOf(s.id)).revoked); return s; }));
    all.forEach(vanish); await Promise.all(all.map(reopened));
  });
  test("N23 원문을 한두 번 읽지 못했다고 사람이 멈춘 일을 다시 시키지 않는다. 끝내 읽지 못하면 들은 말을 따른다",async()=>{
    const [a,b]=await Promise.all([live(g),live(g)]);
    g.said.set(a.id,later(cut)); g.said.set(b.id,deaf);
    vanish(a); vanish(b); await Promise.all([lost(a,30_000).then(()=>rests(a)),until("다시 엶",()=>heard(b,"create").length,30_000)]);
  });
  test("N24 다시 돈다고 적기 직전에 사람이 끝내도 끝냈다는 것이 남고, 새로 연 것을 끈다",async()=>{
    const s=await live(g), c=await itemsPool.connect(); meanwhile(s,async()=>{ await c.query("BEGIN"); await c.query("SELECT 1 FROM org_session_state WHERE id=$1 FOR UPDATE",[s.id]); }); vanish(s);
    try {
      await until("적으려 함",async()=>(await sql("SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%claude_session_id=COALESCE%'")).rowCount);
      await c.query("UPDATE org_session_state SET end_note='{\"v\":1,\"why\":\"stop\",\"at\":1}' WHERE id=$1",[s.id]); await c.query("COMMIT");
    } finally { c.release(); }
    await undone(s); assert.equal((await state(s)).why,"stop");
  });
  const open=talk(line("user","앞의 일"),line("assistant","했다"),ended,line("user","긴 일"),using), over=talk(line("user","긴 일"),using,line("assistant","했다"),ended);
  /** 훅이 이 서버에 단계를 알린다. ms를 주면 그만큼만 기다리고 끊는다. */
  const report=(s,state,ms)=>fetch(`http://127.0.0.1:${server.address().port}/api/ui/terminal/sessions/${s.id}/active`,{method:"POST",headers:{authorization:"Bearer "+P,"content-type":"application/json"},body:JSON.stringify({state,harness:"claude",...(state==="idle" ? {bg:0,wake:0,cron:0} : {})}),...(ms ? {signal:AbortSignal.timeout(ms)} : {})}).then(r=>r.status,()=>"끊음");
  test("N25 새 일을 시작했다는 보고를 듣지 못해 쉬는 중으로 알았어도, 원문에 끝나지 않은 턴이 있으면 연다",async()=>{
    const all=await Promise.all([live(g,{phase:idle(),said:open}),live(g,{phase:idle({bg:1,waits:false}),said:open}),live(g,{phase:idle(),said:later(open)}),live(g,{phase:null,said:open})]); all.forEach(vanish); await Promise.all(all.map(reopened));
  });
  test("N26 쉬는 중으로 알았고 원문의 턴도 끝났으면 열지 않는다. 사람이 멈춘 턴도, 원문을 끝내 읽지 못한 세션도 같다",async()=>{
    const all=await Promise.all([over,cut,deaf].map(said=>live(g,{phase:idle(),said}))); all.forEach(vanish); await Promise.all(all.map(s=>lost(s,30_000))); for (const s of all) await rests(s);
  });
  test("N27 훅이 답을 기다리다 끊은 보고도 듣는다. 그 보고를 늦게 다뤄도 뒤에 온 보고를 덮지 않는다",async()=>{
    const slow=a=>a.state==="busy" ? wait(900).then(()=>({})) : {}, [a,b]=await Promise.all([live(g,{phase:idle(),said:{markActive:slow}}),live(g,{phase:idle(),said:{markActive:slow}})]);
    assert.deepEqual(await Promise.all([a,b].map(s=>report(s,"busy",300))),["끊음","끊음"]); assert.equal(await report(b,"idle"),200); await until("들음",()=>watch.lastHeard(a.id)?.phase==="busy",5_000);
    await wait(500); assert.equal(watch.lastHeard(b.id).phase,"idle","먼저 보낸 보고가 나중 것을 덮었다"); vanish(a); vanish(b); await Promise.all([reopened(a),lost(b)]);
  });
  const before=[line("user","앞의 일"),line("assistant","했다"),ended], word=(text="취소한 일")=>({...line("user",text),uuid:randomUUID()}), sent=[{type:"attachment"},{type:"api-request"}]; // 답이 나오기 전에 취소한 원문은 여기서 끝난다(클로드 2.1.357 실측)
  test("N28 답이 나오기 전에 취소한 말은 이어서 시키지 않는다. 하네스가 알리지도 원문에 적지도 않으므로 멈추기를 누른 것으로 안다",async()=>{
    const w=word(), said=talk(...before,w,...sent), [a,b,c,d]=await Promise.all([live(g,{said}),live(g,{said,recorded:false}),live(g,{said,phase:null}),live(pc,{said,recorded:false})]);
    await sql("INSERT INTO org_session_outbox(session_id,seq,text,status,delivered_at) VALUES ($1,1,'취소한 일','delivered',now())",[a.id]);
    await Promise.all([a,b,d].map(s=>watch.stopPressed(s.id))); const l=(await leaseOf(a.id)).state; assert.equal(await leaseOf(b.id),null); assert.equal(heard(d,"read").length,0,"다시 열 세션도 이어받을 세션도 아니면 원문을 읽지 않는다");
    assert.deepEqual([l.resting,l.cancelled,l.confirmHeld ?? null,l.dropped ?? null],[true,w.uuid,null,null],"확정할 턴이 아니다. 잘못 보았을 수도 있어 그 말을 버리지는 않는다");
    await watch.onPhase(b.id,idle()); // 한참 쉬었다고 뒤늦게 알려 온다
    await watch.holdForMove(await boxes.resolve(c.id)); await sql("UPDATE org_execution_lease SET state=state||$2 WHERE run_ref=$1",[c.id,JSON.stringify(l)]); assert.equal(watch.lastHeard(c.id),null,"그 뒤에 서버가 다시 떴다");
    for (const s of [a,b,c]) vanish(s); await Promise.all([a,b,c].map(s=>lost(s))); await rests(a); await rests(c);
  });
  test("N34 멈추기를 눌렀어도 그 말이 돌고 있거나 새로 시킨 일이면 다시 연다",async()=>{
    const w=word(), again=word(), told=(s,...rows)=>g.said.set(s.id,talk(...before,...rows)), op=(operation,content)=>({type:"queue-operation",operation,content}), next=word("줄 선 말");
    const [other,resent,queued,twice]=await Promise.all([[w],[w],[using,op("enqueue","줄 선 말"),line("user","[Request interrupted by user]"),op("dequeue"),next],[w]].map(rows=>live(g,{recorded:false,said:talk(...before,...rows)})));
    const hits=[other,resent,queued,twice].map(s=>watch.stopPressed(s.id)); await wait(300); hits.push(watch.stopPressed(twice.id)); await wait(2_700); told(twice,w,again);
    await Promise.all(hits); told(other,w,using); told(resent,w,again); // 메뉴를 닫으려고 누른 것이었다 · 고쳐서 다시 보냈는데 그 보고를 듣지 못했다 · 멈추자 줄 서 있던 말이 돈다 · 두 번 누르고 곧바로 다시 보냈다
    for (const s of [other,resent,queued,twice]) vanish(s); await Promise.all([other,resent,queued,twice].map(reopened));
  });
  test("N35 취소한 것을 서버가 잊었어도, 답 없이 오래 남은 말은 취소하고 두고 간 것으로 보고 다시 시키지 않는다",async()=>{
    // 취소를 적어 두는 데는 서버의 기억이다. 서버가 다시 뜨면 그 말을 시작했다는 보고만 그 컴퓨터에 남는다.
    const ago=min=>new Date(Date.now()-min*60_000).toISOString(), busyAt=min=>({lastReport:{phase:"busy",at:Math.floor(Date.now()/1000)-min*60}});
    const at=(min,seen,...rows)=>live(g,{phase:null,recorded:false,seen,said:talk(...before,{...word(),timestamp:ago(min)},...rows)});
    const [told,silent,recent,fresh,queued]=await Promise.all([at(31,busyAt(31),...sent),at(31,{}),at(29,busyAt(29),...sent),at(1,{}),at(90,busyAt(1),{type:"attachment",timestamp:ago(1)})]); // 마지막은 오래 줄을 섰다가 방금 시작한 말이다
    for (const s of [told,silent,recent,fresh,queued]) vanish(s); await Promise.all([lost(told),lost(silent),...[recent,fresh,queued].map(reopened)]);
  });
  test("N36 답 없이 선 말은 클로드의 원문에서만 찾는다. 다른 하네스의 긴 원문을 멈추기를 누를 때마다 앞까지 읽지 않는다",async()=>{
    const said=talk(...Array(3_000).fill({type:"response_item",payload:{type:"reasoning",summary:"가".repeat(60)}})), size=said.read({offset:0,len:0}).size, s=await live(g,{cols:{harness:"codex"},recorded:false,said}); assert.ok(size>600_000);
    await watch.stopPressed(s.id); assert.deepEqual(heard(s,"read").filter(h=>h.args.len && h.args.offset<size-256*1024).map(h=>h.args.offset),[],"앞까지 읽었다");
  });
  test("N37 멈추기를 눌렀을 때 연결이 잠깐 끊겨 원문을 읽지 못했어도, 취소한 말은 이어서 시키지 않는다",async()=>{
    const at=ms=>({timestamp:new Date(Date.now()+ms).toISOString()}), w={...word(),...at(-1_000)}, all=await Promise.all([live(g,{recorded:false}),live(g),live(g,{recorded:false}),live(g)]), [dead,kept,resent,anew]=all;
    let off=true; const read=(s,...rows)=>{ const t=talk(...before,w,...sent,...rows); g.said.set(s.id,{read:a=>{ if (off) throw Error("node-rpc-timeout"); return t.read(a); }}); };
    for (const s of all) read(s); const hits=all.map(s=>watch.stopPressed(s.id)); await until("끊긴 동안 읽어 봄",()=>all.every((s,i)=>heard(s,"read").length>=(i%2 ? 3 : 1))); // 임대가 있으면 멈춘 자국도 함께 찾는다
    off=false; for (const s of [resent,anew]) read(s,{...word("다시 시킨 말"),...at(2_000)}); // 다시 붙은 다음 새로 시켰는데 그 보고를 듣지 못했다
    vanish(dead); vanish(resent); await Promise.all([lost(dead),reopened(resent),...hits]);
    const l=(await leaseOf(kept.id)).state; assert.deepEqual([l.resting,l.cancelled],[true,w.uuid],"컴퓨터가 꺼지면 중앙이 취소한 말을 이어받는다"); await rests(kept); assert.equal((await leaseOf(anew.id)).state.cancelled ?? null,null,"새로 시킨 말을 취소한 것으로 보았다");
  });
  test("N29 원문을 보고서야 일하던 것을 안 세션도, 다시 열지 못하면 중앙이 이어받는다",async()=>{
    const s=await live(g,{phase:idle(),said:{...open,create:()=>{ throw Error("메모리가 모자랍니다"); }}}); assert.equal((await leaseOf(s.id)).state.settled,true); vanish(s); await lost2(s); assert.equal(heard(s,"create").length,1);
    await sql("UPDATE org_execution_lease SET lease_until=now()-interval '1 minute' WHERE run_ref=$1",[s.id]); assert.equal(await takeOver(await leaseOf(s.id)),"unconfirmed","쉬던 세션으로 알고 이어받지 않는다");
  });
  test("N30 턴이 끝났다는 보고를 늦게 다뤄도 그사이 시작한 일을 덮지 않고, 끝난 턴의 확정은 그대로 한다",async()=>{
    const slow={markActive:a=>a.state==="idle" ? wait(900).then(()=>({})) : {}}, [s,m]=await Promise.all([live(g,{said:slow}),live(g,{said:slow})]), tried=async()=>(await leaseOf(s.id))?.state.confirmHeld?.code; assert.equal(await tried(),undefined);
    const open=()=>sql("SELECT 1 FROM org_execution_effect WHERE run_ref=$1 AND done_at IS NULL",[s.id]).then(r=>r.rowCount);
    await move(m,"reserved"); const ends=[s,m].map(x=>report(x,"idle")); await wait(200); assert.deepEqual(await Promise.all([s,m].map(x=>report(x,"busy"))),[200,200]);
    await watch.sessionEffect(s.id,{phase:"start",call:"c",digest:"a".repeat(64),label:"새 턴이 하는 일"}); assert.equal(await open(),1); assert.deepEqual(await Promise.all(ends),[200,200]); await until("확정해 봄",tried);
    assert.equal(watch.lastHeard(s.id).phase,"busy","먼저 보낸 보고가 나중 것을 덮었다"); assert.equal((await leaseOf(s.id)).state.phase,"busy"); assert.equal(await open(),1,"새 턴이 하는 일을 끝났다고 적었다");
    await until("옮기기로 한 세션도 재어 봄",()=>heard(m,"prepareTransfer").length); assert.ok(heard(m,"prepareTransfer").every(h=>h.args.peek===true),"새 턴을 멈추고 떠나려 했다");
    await report(s,"idle"); await until("새 턴도 끝남",async()=>!await open());
  });
  test("N31 방금 끝난 턴을 확정하는 사이에 꺼지면 그 확정이 끝난 다음에 열고, 여는 동안에는 새로 확정하지 않는다",async()=>{
    // 꺼진 세션의 폴더를 담으려고 그 컴퓨터는 같은 번호로 컨테이너를 잠깐 열었다 닫는다. 그 사이에 뜬 세션은 그 안에 들어갔다가 함께 닫힌다.
    const c=await computer(), s=await live(c), log='{"type":"user"}\n', seen=[], done={state:"done",result:{ok:false,code:"시험"}}; let packing=0, opening=0;
    c.said.set(s.id,{
      prepareTransfer:a=>({ok:true,marked:false,checkpointId:"c",conversation:a.conversation,transcript:{bytes:log.length,sha256:sha(log)},side:{digest:sha(""),files:[]},runningJobs:0,unknownWrites:0,conflicted:false,at:Date.now(),...(c.rows.has(s.id) ? {} : {rest:true})}),
      files:async a=>{ if (a.rest) { if (opening) seen.push("여는데 담음"); packing++; await wait(3_000); packing--; } return done; },
      create:async()=>{ if (packing) seen.push("담는데 엶"); opening++; await wait(2_500); opening--; c.rows.set(s.id,shown(s.id)); c.push(); return shown(s.id); }});
    void watch.onPhase(s.id,idle()); await wait(100); await watch.onPhase(s.id,busy()); c.rows.delete(s.id); await until("담음",()=>packing); c.push(); // 꺼지고 조금 뒤에 목록이 온다
    await reopened(s); await watch.settling(s.id,30_000); assert.deepEqual(seen,[]); assert.equal(heard(s,"create").length,1);
  });
  test("N32 다시 열자마자 목록에 오르기도 전에 또 사라지면 한 번 더 연다. 그래도 사라지면 까닭을 적고 중앙에 맡긴다",async()=>{
    const [a,b]=await Promise.all([live(g),live(g)]), gone=x=>shown(x.input.preissued.id); let n=0; // 떴다고 답하지만 남은 것이 없다
    g.said.set(a.id,{create:x=>{ if (n++) { g.rows.set(a.id,shown(a.id)); g.push(); } return gone(x); }}); g.said.set(b.id,{create:gone}); vanish(a); vanish(b);
    await until("다시 엶",()=>g.rows.has(a.id),40_000); await reopened(a); assert.equal(heard(a,"create").length,2); assert.equal((await box(a)).filter(r=>r.text.startsWith(REOPENED)).length,1); assert.equal((await state(a)).why,null);
    await until("까닭",async()=>(await state(b)).why==="lost",40_000); assert.equal(heard(b,"create").length,2); assert.deepEqual(await box(b),[]);
    await sql("UPDATE org_execution_lease SET lease_until=now()-interval '1 minute' WHERE run_ref=$1",[b.id]); assert.equal(await takeOver(await leaseOf(b.id)),"unconfirmed","중앙이 이어받지 않는다");
  });
  test("N33 다시 연 세션이 말을 다 듣기 전에 또 사라져도, 안내와 읽지 않은 말은 한 번씩만 닿는다",async()=>{
    // 앞의 것은 안내를 넣다가, 뒤의 것은 안내를 넣기도 전에 사라졌다.
    const unread=talk({type:"queue-operation",operation:"enqueue",content:"읽지 않은 말"}), all=await Promise.all([live(g,{said:{...unread}}),live(g,{said:{...unread}})]);
    for (const [i,s] of all.entries()) {
      const usual={...unread}; let first=true;
      g.said.set(s.id,{...usual,sendKeys:async()=>{ if (!first) return {}; first=false; g.rows.delete(s.id); throw Error("can't find session"); }}); vanish(s);
      await until("넣다가 사라짐",async()=>!first && (await box(s)).some(r=>r.text.startsWith(REOPENED) && r.status==="sent")); if (i) await sql("UPDATE org_session_outbox SET status='queued' WHERE session_id=$1",[s.id]); g.push();
    }
    for (const s of all) { await until("또 엶",()=>heard(s,"create").length===2); await reopened(s); await until("다 닿음",async()=>(await box(s)).every(r=>["sent","delivered"].includes(r.status))); assert.deepEqual((await box(s)).filter(r=>r.status==="delivered").map(r=>r.text.startsWith(REOPENED) ? "안내" : r.text),["안내","읽지 않은 말"]); }
    assert.equal(await watch.pendingWork(await boxes.resolve(all[1].id),{state:{phase:"idle",settled:true,phaseAt:Date.now()+5_000}}),false,"줄에서 치운 안내를 하던 일로 센다");   // 데이터베이스의 시계가 조금 앞설 수 있다
  });
  test("N38 그 컴퓨터가 적어 둔 까닭이 있으면 안내에서 말한다. 앞서 꺼진 까닭이거나, 까닭이 없거나, 답하지 못하거나 늦으면 모른다고 하고 그대로 연다(#6975)",async()=>{
    const at=1_000_000, said=(why,ago)=>({status:"observed",at,lastEnd:{why,at:at-ago,line:null}}), unknown=/왜 꺼졌는지는 알 수 없습니다/; // 그 컴퓨터의 시계는 어긋나 있다
    const rows=[[()=>said("processes",5_000),/한꺼번에 띄운 프로그램이 너무 많아 꺼졌습니다/],[()=>said("memory",5_000),/메모리가 모자라 꺼졌습니다/],[()=>said("processes",600_000),unknown],[()=>({status:"observed",at}),unknown],
      [()=>{ throw Error("실패"); },unknown],[async()=>{ await wait(8_000); return said("processes",5_000); },unknown]];
    const all=await Promise.all(rows.map(([resources])=>live(g,{said:{resources}}))); all.forEach(vanish); await Promise.all(all.map(reopened));
    for (const [i,s] of all.entries()) { const told=(await box(s)).filter(r=>r.text.startsWith(REOPENED)); assert.equal(told.length,1); assert.match(told[0].text,rows[i][1],"경우 "+i); assert.equal(heard(s,"create").length,1); }
  });
  test("N39 노드 보관·삭제·자동 회수와 이미 끝난 세션은 그 실행의 마지막 녹취만 남긴다",async()=>{
    const { prepareSessionAssets, resumeSessionAssets, sessionHooks, endSessionAssets }=await import(D+"/agent-runtime/session-assets.js");
    const { workspace }=await import(D+"/agent-runtime/session-asset-access.js");
    const { mintSessionHookToken, mintSessionMcpToken }=await import(D+"/terminal/profiles.js");
    const { verifyDbToken }=await import(D+"/org/store/tokens.js");
    const { reapNodeSession }=await import(D+"/sessions/node-stop-rule.js");
    const { prepareSessionTermination }=await import(D+"/agent-runtime/session-termination.js");
    const { killSession, reapCentralSession }=await import(D+"/terminal/sessions.js");
    registerGatewayCapabilities({sessionAssets:{controlRoot:()=>"",prepareEnd:prepareSessionTermination,resume:resumeSessionAssets,end:endSessionAssets}});
    const pc=await computer(P+"-scoped");
    assert.ok(nodeSupports(pc.id,"sessionAssetsV2"));
    const restore=s=>press("POST","sessions/"+s.id+"/restore",{fresh:true});
    const end="session-log-capture-end", other="close-"+P, harness="claude";
    const added=[];
    for (const id of [end,other]) if ((await sql(`INSERT INTO org_hook(id,label,event,harness,source_code,content_hash,enabled)
      VALUES ($1,$1,'SessionEnd','all','x','x',true) ON CONFLICT DO NOTHING RETURNING id`,[id])).rowCount) added.push(id);
    const issue=async id=>({id,hookToken:await mintSessionHookToken(P,id),mcpToken:await mintSessionMcpToken(P,id)});
    const configured=async (here=pc, guards=undefined)=>{
      const s=here ? await live(here,{phase:null,cols:{dir:"/w"}}) : {id:"box-"+P+"-"+randomBytes(4).toString("hex")};
      const id=s.id, preissued=await issue(id);
      if (!here) await sql("INSERT INTO org_session_state(id,owner,dir,harness) VALUES($1,$2,'/w','claude')",[id,P]);
      const plan={sessionId:id,workspaceId:workspace(),revision:"r1",settings:{values:{hooks:[other,end],tools:[],guards}}};
      const scope=await prepareSessionAssets({plan,runId:"session:"+id,preissued,memberId:P,harness});
      return {...s,scope,preissued,claim:{...scope,harness,event:"SessionEnd"}};
    };
    const delivered=async s=>sessionHooks(await verifyDbToken(s.preissued.hookToken),s.claim);
    const verifyEnded=async(s,kept)=>{
      assert.equal(!!await state(s),kept,"보관 여부");
      assert.equal(await verifyDbToken(s.preissued.mcpToken),null,"MCP는 그 즉시 닫힌다");
      const last=await delivered(s);
      assert.deepEqual(last.hooks.map(h=>h.id),[end],"제품 녹취만 허용한다");
      assert.equal(last.scope.finalCapture,true);
      await assert.rejects(sessionHooks(await verifyDbToken(s.preissued.hookToken),{...s.claim,event:"Stop"}),e=>e.status===403);
    };
    const verifyOpen=async s=>{
      assert.ok(await state(s));
      assert.ok(await verifyDbToken(s.preissued.mcpToken));
      assert.deepEqual((await delivered(s)).hooks.map(h=>h.id).sort(),[other,end].sort());
    };
    const erase=s=>press("DELETE",`sessions/${s.id}?node=${pc.id}`);
    try {
      for (const action of [shelve,erase,s=>reapNodeSession(pc.id,s.id,P)]) {
        const s=await configured();
        await verifyOpen(s);
        await action(s);
        assert.equal(heard(s,"kill").length,1);
        await verifyEnded(s,action!==erase);
        if (action!==erase) {
          const after={...s,preissued:await issue(s.id)};
          await resumeSessionAssets(s.id,P,harness);
          await verifyOpen(after);
          assert.equal(await verifyDbToken(s.preissued.hookToken),null,"복원 전 자격은 효력이 없다");
        }
      }
      if (terminal) for (const mode of ["reap","kill","absent","absent-keep"]) {
        const s=await configured(null);
        if (mode==="kill") await killSession({userId:P},s.id,{admin:true,preserveState:false});
        else if (mode==="reap") await reapCentralSession(s.id,{why:"reclaim",seen:true});
        else await press("DELETE","sessions/"+s.id+(mode==="absent-keep"?"?reclaim=1":""));
        await verifyEnded(s,mode==="reap" || mode==="absent-keep");
      }
      // AI 전환은 먼저 기록을 읽고, 원래 판을 닫고, 마지막 기록을 한 번 더 확인한 뒤 장부를 바꾼다.
      const sw=await configured();
      const body=Buffer.from([line("user","질문"),line("assistant","응답")].map(r=>JSON.stringify(r)+"\n").join(""));
      pc.said.set(sw.id,{chatTranscriptStored:({offset,len})=>({found:true,size:body.length,offset,
        data:body.subarray(offset,offset+len).toString("base64"),eof:offset+len>=body.length})});
      const required=await configured(pc,[other]);
      pc.said.set(required.id,pc.said.get(sw.id));
      for (const missing of [false,true]) {
        await sql("UPDATE org_hook SET enabled=$2,harness=$3 WHERE id=$1",[other,!missing,missing?"all":"claude"]);
        await assert.rejects(press("POST","sessions/"+required.id+"/switch-ai",{harness:"codex"}),/필수/);
        assert.equal(heard(required,"kill").length,0,"지원하지 않거나 빠진 필수 훅은 끄기 전에 거절한다");
      }
      await sql("UPDATE org_hook SET enabled=true,harness='all' WHERE id=$1",[other]);
      await verifyOpen(required);
      await assert.rejects(resumeSessionAssets(sw.id,P,"codex"),e=>e.status===403);
      await press("POST","sessions/"+sw.id+"/switch-ai",{harness:"codex"});
      assert.equal((await state(sw)).harness,"codex");
      await verifyEnded(sw,true);
      const switched=await restore(sw);
      const next=switched.session;
      const input=pc.heard.find(r=>r.at===next.id && r.op==="create").args.input;
      assert.equal(input.assetScope?.sessionId,next.id,"전환 후 다시 열 때 새 번호로 기존 선택을 전달한다");
      assert.equal(input.harness,"codex");
      assert.equal(input.assetScope.runId,"session:"+next.id);
      const user=await verifyDbToken(input.preissued.hookToken);
      const nextClaim={...input.assetScope,harness:"codex",event:"SessionEnd"};
      assert.deepEqual((await sessionHooks(user,nextClaim)).hooks.map(h=>h.id).sort(),[other,end].sort());
      await assert.rejects(sessionHooks(user,{...nextClaim,harness}),e=>e.status===403);
      await assert.rejects(sessionHooks(user,sw.claim),e=>e.status===403);
      await verifyEnded(sw,true);
      // 새 AI로 기록을 옮긴 직후 컴퓨터에서 열지 못해도 원래 AI로 돌아올 수 있다.
      const back=await configured();
      pc.said.set(back.id,pc.said.get(sw.id));
      const change=harness=>press("POST","sessions/"+back.id+"/switch-ai",{harness});
      await change("codex");
      pc.rejectCreate=true;
      try { await assert.rejects(restore(back)); } finally { pc.rejectCreate=false; }
      await verifyEnded(back,true);
      assert.equal((await state(back)).harness,"codex");
      const {checkSessionHarnessSwitch}=await import(D+"/agent-runtime/session-assets.js");
      await assert.rejects(checkSessionHarnessSwitch(back.id,P,"other",harness,true),e=>e.status===403);
      const converted=Buffer.from(["user","assistant"].map(role=>JSON.stringify({type:"response_item",payload:{
        type:"message",role,content:[{type:role==="user"?"input_text":"output_text",text:role==="user"?"질문":"응답"}]}})+"\n").join(""));
      pc.said.set(back.id,{chatTranscriptStored:({offset,len})=>({found:true,size:converted.length,offset,
        data:converted.subarray(offset,offset+len).toString("base64"),eof:offset+len>=converted.length})});
      await change(harness);
      const returned=(await restore(back)).session;
      const reopenedInput=pc.heard.find(r=>r.at===returned.id && r.op==="create").args.input;
      assert.equal(reopenedInput.harness,harness);
      assert.equal(reopenedInput.assetScope.sessionId,returned.id);
      const restoredUser=await verifyDbToken(reopenedInput.preissued.hookToken);
      assert.deepEqual((await sessionHooks(restoredUser,{...reopenedInput.assetScope,harness,event:"SessionEnd"})).hooks.map(h=>h.id).sort(),[other,end].sort());
      const previous=await configured();
      await shelve(previous);
      await assert.rejects(resumeSessionAssets(previous.id,P,"codex"),e=>e.status===403);
      await assert.rejects(resumeSessionAssets(previous.id,P,harness,next.id,true,previous.preissued),e=>e.status===403);
      pc.rejectCreate=true;
      try { await assert.rejects(restore(previous)); } finally { pc.rejectCreate=false; }
      await verifyEnded(previous,true);
      const bad=pc.heard.filter(r=>r.op==="create").at(-1).args.input;
      assert.notEqual(bad.preissued.id,next.id);
      assert.equal(await verifyDbToken(bad.preissued.hookToken),null);
      assert.equal(await verifyDbToken(bad.preissued.mcpToken),null);
      assert.equal((await sql("SELECT 1 FROM org_session_assets WHERE session_id=$1 AND ended_at IS NULL",[bad.preissued.id])).rowCount,0);
      const retry=(await restore(previous)).session;
      assert.equal(pc.heard.find(r=>r.at===retry.id && r.op==="create").args.input.assetScope?.sessionId,retry.id);
      const old=await computer(P+"-legacy",o=>!/^sessionAssetsV/.test(o));
      const prior=await configured(old);
      await shelve(prior);
      await assert.rejects(restore(prior));
      assert.equal(old.heard.filter(r=>r.op==="create").length,0);
      await verifyEnded(prior,true);
      const plain=await live(old,{phase:null});
      await shelve(plain);
      assert.ok((await restore(plain)).session.id,"자산을 고르지 않은 일반 복원은 구판도 지원한다");
      const moved=await configured();
      await assert.rejects(killSession({userId:P},moved.id,{admin:true,preserveState:false}),e=>e.status===409);
      await verifyOpen(moved);
      const gone=await configured();
      pc.rows.delete(gone.id);
      await erase(gone);
      assert.equal(heard(gone,"kill").length,0);
      await verifyEnded(gone,false);
      const failed=await configured();
      pc.said.set(failed.id,{kill:()=>{throw Error("실패");},gone:()=>null});
      await assert.rejects(erase(failed));
      await verifyOpen(failed);
      // 같은 번호·같은 판으로 다시 열리거나 다른 자리로 이관되면 늦게 도착한 kill의 답이 새 자격을 거두면 안 된다.
      for (const move of [false,true]) {
        const s=await configured(); let after;
        pc.said.set(s.id,{kill:async()=>{
          await endSessionAssets(s.id,s.scope.runId);
          after={...s,preissued:await issue(s.id)};
          await resumeSessionAssets(s.id,P,harness);
          if (move) await set(s.id,"node_id",g.id);
          return {};
        }});
        await assert.rejects(erase(s));
        await verifyOpen(after);
      }
    } finally {
      await sql("DELETE FROM org_hook WHERE id=ANY($1::text[])",[added]);
    }
  });
  test("N42 담당이 바뀌면 예전 대화에 새 지시를 보내지 않고 문답만 새 번호로 이어간다",async()=>{
    const {prepareSessionAssets,resumeSessionAssets,sessionToolFilter,sessionHooks}=await import(D+"/agent-runtime/session-assets.js");
    const {workspace,getStored}=await import(D+"/agent-runtime/session-asset-access.js");
    const {agentHistory}=await import(D+"/agent-runtime/session-agent-handoff.js");
    const {changeSessionAgent}=await import(D+"/agent-runtime/session-settings.js");
    const {boxRow,launch}=await import(D+"/agent-runtime/box-live.js");
    const {mintSessionHookToken,mintSessionMcpToken}=await import(D+"/terminal/profiles.js");
    const {verifyDbToken}=await import(D+"/org/store/tokens.js");
    const {getSessionState,nodeSessionMapFor}=await import(D+"/sessions/session-state.js");
    const pc=await computer(P+"-change"), key="agent-"+P, prior="prior-"+P, harness="claude";
    for (const agent of [key,prior]) await sql("INSERT INTO agent(key,name,sponsor_member,created_by,stage) VALUES($1,$1,$2,$2,'working')",[agent,P]);
    try {
      for (const [switchAi,undo] of [[false,false],[true,false],[false,true],[true,true]]) {
        const body=Buffer.from([line("user","사용자의 기존 질문"),{...line("user","개인기억"),isMeta:true},
          using,{type:"user",message:{role:"user",content:[{type:"tool_result",tool_use_id:"t",content:"도구비공개"}]}},
          line("assistant","보이던 답변")].map(row=>JSON.stringify(row)+"\n").join(""));
        const s=await live(pc,{phase:null,cols:{dir:"/w",transcript_path:"/private/old.jsonl"},said:{
          chatTranscriptStored:({offset,len})=>({found:true,size:body.length,offset,
            data:body.subarray(offset,offset+len).toString("base64"),eof:offset+len>=body.length}),
        }});
        const {id}=s, before=await boxRow(id);
        const {effectiveSessionAgentOf,sessionAgentOf,attachSessionAgent}=await import(D+"/v6/record/session-agent.js");
        if (undo) await attachSessionAgent(id,P,prior);
        const started=[];
        pc.beforeCreate=async input=>started.push([input.preissued.id,await effectiveSessionAgentOf(input.preissued.id,P)]);
        const preissued={id,hookToken:await mintSessionHookToken(P,id),mcpToken:await mintSessionMcpToken(P,id)};
        const plan={sessionId:id,agentKey:undo ? prior : null,workspaceId:workspace(),revision:"r1",settings:{values:{tools:["session_agent"]}}};
        const scope=await prepareSessionAssets({plan,runId:"session:"+id,preissued,memberId:P,harness});
        const old=await verifyDbToken(preissued.mcpToken), oldHook=await verifyDbToken(preissued.hookToken);
        assert.ok((await sessionToolFilter(old))("session_agent"));
        const chosen=await changeSessionAgent({userId:P},id,key);
        assert.ok(chosen.handoff_pending && chosen.restart_required);
        assert.equal((await sessionToolFilter(old))("session_agent"),false);
        await assert.rejects(sessionHooks(oldHook,{...scope,harness}),e=>e.status===403);
        await assert.rejects(press("POST","sessions/"+id+"/prompt",{text:"새 요청"}),/담당이 바뀌었습니다/);
        assert.equal(heard(s,"sendKeys").length,0);
        assert.equal(await boxRow(id),null);
        await assert.rejects(launch(before,{place:{kind:"central"}},s.conv),e=>e.status===409);
        await assert.rejects(resumeSessionAssets(id,P,harness),e=>e.status===409);
        await assert.rejects(agentHistory(await getSessionState(id),"other"),e=>e.status===403);
        await set(id,"invites",'["other"]');
        await assert.rejects(agentHistory(await getSessionState(id),P),e=>e.status===409);
        await set(id,"invites","[]");
        if (switchAi) await press("POST","sessions/"+id+"/switch-ai",{harness:"codex"});
        else await shelve(s);
        const restore=()=>press("POST","sessions/"+id+"/restore",{fresh:true});
        pc.rejectCreate=true;
        try { await assert.rejects(restore()); } finally { pc.rejectCreate=false; }
        const prepared=(await getStored(id)).applied.agentHandoff.prepared;
        assert.ok(prepared && prepared!==s.conv);
        if (undo) {
          await sql("UPDATE agent SET stage='paused' WHERE key=$1",[key]);
          await assert.rejects(changeSessionAgent({userId:P,sessionCredential:{sessionId:id}},id,prior),e=>e.status===403);
          const undone=await changeSessionAgent({userId:P},id,prior);
          assert.ok(undone.changed && !undone.handoff_pending && undone.archived);
          assert.ok((await getStored(id)).applied.agentBoundary);
          await sql("UPDATE agent SET stage='working' WHERE key=$1",[key]);
        }
        const restored=(await restore()).session;
        const input=pc.heard.find(r=>r.at===restored.id && r.op==="create").args.input;
        assert.equal(input.resume,prepared);
        assert.deepEqual(started.map(([,agent])=>agent),[key,undo ? prior : key],"처음 여는 순간부터 선택한 담당이다");
        assert.equal(await sessionAgentOf(started[0][0],P),null,"열기 거절 뒤 임시 담당 연결을 되돌린다");
        assert.equal(input.resumePick,undefined);
        assert.ok(!JSON.stringify(input).includes("/private/old.jsonl"));
        const chunks=pc.heard.filter(r=>r.op==="forkStage" && r.args.convId===prepared && r.args.data);
        assert.equal(chunks.length,1,"실패 후 재시도도 같은 새 파일로 연다");
        const stored=Buffer.concat(chunks.map(r=>Buffer.from(r.args.data,"base64"))).toString();
        assert.match(stored,/사용자의 기존 질문/);
        assert.match(stored,/보이던 답변/);
        assert.doesNotMatch(stored,/개인기억|도구비공개|old\.jsonl|tool_use|function_call/);
        assert.equal((await nodeSessionMapFor([restored.id])).get(restored.id)?.conv_uuid,prepared);
        assert.equal((await getStored(restored.id)).agentKey,undo ? prior : key);
        assert.ok((await agentHistory(await getSessionState(restored.id),P)).hideOriginals);
        const moved=await boxRow(restored.id);
        assert.equal(moved.conversation,prepared);
        const central={place:{kind:"central"}};
        assert.equal((await launch(moved,central,prepared)).input.resume,prepared);
        await assert.rejects(launch(moved,central,s.conv),e=>e.status===409);
        const kept=await sql("SELECT 1 FROM org_session_conv WHERE box_id=$1 AND owner=$2 AND conv_uuid=$3 AND transcript_path=$4",
          [id,P,s.conv,"/private/old.jsonl"]);
        assert.equal(kept.rowCount,1);
      }
    } finally {
      await sql("DELETE FROM org_session_agent WHERE agent_key=ANY($1::text[])",[[key,prior]]);
      await sql("DELETE FROM agent WHERE key=ANY($1::text[])",[[key,prior]]);
    }
  });
  test("N43 중앙에서 같은 세션 번호로 다시 열 때 이전 자격을 닫고 새 담당만 허용한다",async()=>{
    const {prepareSessionAssets,resumeSessionAssets,sessionToolFilter}=await import(D+"/agent-runtime/session-assets.js");
    const {workspace,getStored}=await import(D+"/agent-runtime/session-asset-access.js");
    const {confirmAgentCopy}=await import(D+"/agent-runtime/session-agent-handoff.js");
    const {changeSessionAgent}=await import(D+"/agent-runtime/session-settings.js");
    const {mintSessionHookToken,mintSessionMcpToken}=await import(D+"/terminal/profiles.js");
    const {verifyDbToken}=await import(D+"/org/store/tokens.js");
    const {getSessionState,switchSessionAi}=await import(D+"/sessions/session-state.js");
    const id="box-"+P+"-"+(++n), key="agent-center-"+P, harness="claude";
    const oldId=randomUUID(), next=randomUUID(), path="/private/"+oldId+".jsonl";
    await sql("INSERT INTO agent(key,name,sponsor_member,created_by,stage) VALUES($1,$1,$2,$2,'working')",[key,P]);
    try {
      await sql("INSERT INTO org_session_state(id,owner,harness,kind,dir,claude_session_id,transcript_path) VALUES($1,$2,$3,'human','/w',$4,$5)",
        [id,P,harness,oldId,path]);
      const preissued={id,hookToken:await mintSessionHookToken(P,id),mcpToken:await mintSessionMcpToken(P,id)};
      const plan={sessionId:id,agentKey:null,workspaceId:workspace(),revision:"r1",settings:{values:{tools:["session_agent"]}}};
      await prepareSessionAssets({plan,runId:"session:"+id,preissued,memberId:P,harness});
      await changeSessionAgent({userId:P},id,key);
      const stored=await getStored(id), original=await getSessionState(id);
      const commit=()=>switchSessionAi(id,P,{harness,flags:{},convId:next,transcriptPath:"/public/"+next+".jsonl",
        nodeId:null,whole:true,prev:{convId:oldId,transcriptPath:path},
        confirmCopy:confirmAgentCopy(original,stored.applied.agentHandoff,oldId,next)});
      await set(id,"invites",'["other"]');
      await assert.rejects(commit(),e=>e.status===409);
      assert.equal((await getSessionState(id)).claude_session_id,oldId);
      assert.equal((await getStored(id)).applied.agentHandoff.prepared,undefined);
      await set(id,"invites","[]");
      assert.ok(await commit());
      await sql("UPDATE agent SET stage='paused' WHERE key=$1",[key]);
      await assert.rejects(resumeSessionAssets(id,P,harness),e=>e.status===403);
      await sql("UPDATE agent SET stage='working' WHERE key=$1",[key]);
      await resumeSessionAssets(id,P,harness);
      assert.equal(await verifyDbToken(preissued.mcpToken),null);
      assert.equal(await verifyDbToken(preissued.hookToken),null);
      const active=await verifyDbToken(await mintSessionMcpToken(P,id));
      assert.ok((await sessionToolFilter(active))("session_agent"));
      assert.equal((await getStored(id)).agentKey,key);
      assert.equal((await getSessionState(id)).claude_session_id,next);
    } finally {
      await sql("DELETE FROM org_session_agent WHERE agent_key=$1",[key]);
      await sql("DELETE FROM agent WHERE key=$1",[key]);
    }
  });
  test("N50 첫 입력 전의 대화 번호는 원본이나 후보를 넘기지 않고 새 담당으로 연다. 번호가 사라진 대화는 말을 했는지 알 수 없어 막는다",async()=>{
    const {changeSessionAgent}=await import(D+"/agent-runtime/session-settings.js");
    const {getStored}=await import(D+"/agent-runtime/session-asset-access.js");
    const {effectiveSessionAgentOf}=await import(D+"/v6/record/session-agent.js");
    const pc=await computer(P+"-empty"), key="empty-"+P;
    await sql("INSERT INTO agent(key,name,sponsor_member,created_by,stage) VALUES($1,$1,$2,$2,'working')",[key,P]);
    try {
      for (const kind of ["no-id","empty","missing","history","offline","bad-stat","unreadable"]) {
        const missing=kind==="missing" || kind==="history", unreadable=kind==="unreadable";
        const body=Buffer.from(unreadable ? "{broken-json\n" : "");
        const s=await live(pc,{phase:null,recorded:kind==="history",cols:{dir:"/w"},said:{
          chatTranscriptStored:({offset,len})=>{
            if(kind==="offline") throw Error("연결 끊김");
            if(kind==="bad-stat") return {};
            return {found:!missing,size:body.length,offset,data:body.subarray(offset,offset+len).toString("base64"),eof:offset+len>=body.length};
          }
        }});
        const {id}=s, chosen=await changeSessionAgent({userId:P},id,key);
        assert.ok(chosen.handoff_pending);
        if(kind==="no-id") await set(id,"claude_session_id",null);
        const original=(await state(s)).claude_session_id;
        await shelve(s);
        const open=()=>press("POST","sessions/"+id+"/restore",{fresh:true});
        const already=pc.heard.filter(r=>r.op==="create").length;
        if(["no-id","history","offline","bad-stat","unreadable"].includes(kind)) {
          await assert.rejects(open(),undefined,kind);
          assert.equal(pc.heard.filter(r=>r.op==="create").length,already,kind);
          assert.ok((await getStored(id)).applied.agentHandoff);
        } else {
          const opened=(await open()).session, input=pc.heard.find(r=>r.op==="create" && r.at===opened.id).args.input;
          assert.notEqual(opened.id,id);
          assert.equal(await effectiveSessionAgentOf(opened.id,P),key,kind);
          assert.equal(input.resume,undefined);
          assert.equal(input.resumePick,undefined);
          assert.ok(!JSON.stringify(input).includes(s.conv));
          assert.ok((await getStored(opened.id)).applied.agentBoundary);
        }
        assert.equal((await state(s)).claude_session_id,original,kind);
      }
    } finally {
      await sql("DELETE FROM org_session_agent WHERE agent_key=$1",[key]);
      await sql("DELETE FROM agent WHERE key=$1",[key]);
    }
  });
  test("N60 담당은 대화를 연 사람이 정한다. 초대받은 사람은 예전에 붙여 둔 본인 배정만 떼고 주인의 설정과 인계 상태는 그대로다",async()=>{
    const {prepareSessionAssets}=await import(D+"/agent-runtime/session-assets.js"), {workspace,getStored}=await import(D+"/agent-runtime/session-asset-access.js");
    const {readPreferences}=await import(D+"/agent-runtime/conversation-settings.js"), {attachSessionAgent,sessionAgentOf}=await import(D+"/v6/record/session-agent.js");
    const {sessionAgentCapabilities}=await import(D+"/capabilities/session-agent.js"), {mintSessionHookToken,mintSessionMcpToken}=await import(D+"/terminal/profiles.js");
    const id="box-"+P+"-"+randomBytes(4).toString("hex"), guest="guest-"+P, stranger="other-"+P, [host,mine,next]=["host-"+P,"mine-"+P,"next-"+P], people=[guest,stranger];
    const call=(name,who,o={})=>sessionAgentCapabilities.find(c=>c.name===name).handler({session:id,...o},{userId:who,scopes:[],projects:[],tokenSource:"session"},{source:"web"})
      .then(out=>({status:200,...out}),e=>({status:e.status,code:e.body?.code,message:e.message}));
    // 주인의 것 전부. 초대받은 사람이 무엇을 하든 이 값은 바뀌지 않는다.
    const owners=async()=>JSON.stringify([await getStored(id),await readPreferences(id,P),await sessionAgentOf(id,P),(await sql("SELECT claude_session_id,flags,invites FROM org_session_state WHERE id=$1",[id])).rows]);
    try {
      for (const m of people) await sql("INSERT INTO org_member(id,display_name) VALUES ($1,$1)",[m]);
      for (const [key,name] of [[host,"진행 담당"],[mine,"손님이 고른 담당"],[next,"다음 담당"]]) await sql("INSERT INTO agent(key,name,sponsor_member,created_by,stage,charter_md) VALUES($1,$2,$3,$3,'working','비공개 역할 글')",[key,name,P]);
      await sql("INSERT INTO org_session_state(id,owner,harness,kind,dir,claude_session_id,invites) VALUES($1,$2,'claude','human','/w',$3,$4::jsonb)",[id,P,randomUUID(),JSON.stringify([guest])]);
      const preissued={id,hookToken:await mintSessionHookToken(P,id),mcpToken:await mintSessionMcpToken(P,id)};
      await prepareSessionAssets({plan:{sessionId:id,agentKey:host,workspaceId:workspace(),revision:"r1",settings:{values:{tools:["session_agent"]}}},runId:"session:"+id,preissued,memberId:P,harness:"claude"});
      await attachSessionAgent(id,P,host); await attachSessionAgent(id,guest,mine);
      for (const pending of [false,true]) {
        if (pending) { assert.equal((await call("session_agent_attach",P,{agent:next})).handoff_pending,true); await attachSessionAgent(id,guest,mine); }
        const before=await owners();
        const refused=await call("session_agent_attach",guest,{agent:next});
        assert.deepEqual([refused.status,refused.code],[403,"not_session_owner"]); assert.match(refused.message,/대화를 연 사람/);
        assert.equal(await sessionAgentOf(id,guest),mine,"거절한 요청은 아무것도 바꾸지 않는다"); assert.equal(await owners(),before);
        const seen=await call("session_agent",guest,{skill:"아무 스킬"});
        assert.deepEqual([seen.status,seen.agent,seen.usable,seen.can_change,seen.own_agent?.key,!!seen.handoff_pending],[200,pending ? {key:next,name:"다음 담당"} : {key:host,name:"진행 담당"},true,false,mine,pending],"지금 담당이 누구인지만 보인다");
        assert.doesNotMatch(JSON.stringify(seen),/비공개 역할 글|context_md|previous_agent|"skill"/);
        const left=await call("session_agent_detach",guest);
        assert.deepEqual([left.status,left.detached,left.handoff_pending,left.restart_required],[200,true,false,false]); assert.match(left.note,/대화를 연 사람이 정한 그대로/);
        assert.equal(await sessionAgentOf(id,guest),null); assert.equal(await owners(),before,"주인의 실행 설정과 인계 상태를 건드리지 않는다");
        const none=await call("session_agent_detach",guest); assert.equal(none.detached,false); assert.match(none.note,/붙여 둔 담당이 없습니다\. 이 대화의 담당은 대화를 연 사람이 정한 그대로/,"뗄 것이 없어도 대화의 담당이 바뀐다고 하지 않는다");
        assert.equal((await call("session_agent",guest)).own_agent,undefined);
        for (const name of ["session_agent","session_agent_attach","session_agent_detach"]) assert.equal((await call(name,stranger,{agent:next})).status,403,"초대받지 않은 사람은 보지도 못한다");
      }
      assert.equal((await call("session_agent",P)).can_restore_agent,true,"대화를 연 사람은 종전대로 되돌릴 수 있다");
    } finally {
      await sql("DELETE FROM org_session_agent WHERE session_id=$1",[id]); await sql("DELETE FROM agent WHERE key=ANY($1::text[])",[[host,mine,next]]); await sql("DELETE FROM org_member WHERE id=ANY($1::text[])",[people]);
    }
  });
  /** 그 컴퓨터가 들고 있는 대화 파일. body가 null이면 없다고 답한다. */
  const kept=body=>({chatTranscriptStored:({offset,len})=>({found:!!body,size:body?.length ?? 0,offset,data:body ? body.subarray(offset,offset+len).toString("base64") : "",eof:!body || offset+len>=body.length})});
  const rows=(...r)=>Buffer.from(r.map(x=>JSON.stringify(x)+"\n").join(""));
  /** 그 대화에서 요청 한 건을 처리했다. 접수표가 있으면 이력은 처음 연 대화의 번호로 쌓인다. */
  const ran=(id,later="0 seconds")=>sql(`INSERT INTO session_run(session_id,owner,source,revision,event_key,current_event,audience,state,request_ref,started_at)
    VALUES(COALESCE((SELECT origin_id FROM session_entry WHERE session_id=$1),$1),$2,'web','r1',$3,'session.user','private','done',$3,now()+$4::interval)`,[id,P,randomUUID(),later]);
  test("N61 담당을 고른 뒤 초대나 프로젝트가 바뀌어도 대화를 연 사람은 원래 담당으로 돌아간다. 원본을 새로 보게 되는 사람이 있을 때만 무엇을 되돌릴지 적어 막는다",async()=>{
    const {changeSessionAgent}=await import(D+"/agent-runtime/session-settings.js"), {getStored}=await import(D+"/agent-runtime/session-asset-access.js");
    const {agentHistory}=await import(D+"/agent-runtime/session-agent-handoff.js"), {getSessionState}=await import(D+"/sessions/session-state.js"), {effectiveSessionAgentOf}=await import(D+"/v6/record/session-agent.js");
    const pc=await computer(P+"-scope"), key="scope-"+P, [early,late]=["early-"+P,"late-"+P], place={};
    const talked=rows(line("user","기존 질문"),line("assistant","기존 답변"));
    const start=async(invites,project=null)=>{
      const s=await live(pc,{phase:null,cols:{dir:"/w",invites:JSON.stringify(invites),project_id:project},said:kept(talked)});
      assert.ok((await changeSessionAgent({userId:P},s.id,key)).handoff_pending); return s;
    };
    const back=s=>changeSessionAgent({userId:P},s.id,null), open=s=>press("POST","sessions/"+s.id+"/restore",{});
    const blocked=async(s,what)=>{
      const before=JSON.stringify(await getStored(s.id));
      await assert.rejects(back(s),e=>{ assert.deepEqual([e.status,e.body?.code],[409,"handoff_scope"],e.message); assert.match(e.message,what); return true; });
      assert.equal(JSON.stringify(await getStored(s.id)),before,"막은 되돌리기는 아무것도 바꾸지 않는다"); assert.equal(await effectiveSessionAgentOf(s.id,P),key);
    };
    const returned=async(s,hidden)=>{
      const r=await back(s); assert.ok(r.changed && !r.handoff_pending); assert.equal(await effectiveSessionAgentOf(s.id,P),null);
      assert.equal((await agentHistory(await getSessionState(s.id),P)).hideOriginals,hidden,"원본을 다시 보일지");
    };
    try {
      for (const [m,name] of [[early,"먼저 온 사람"],[late,"나중에 온 사람"]]) await sql("INSERT INTO org_member(id,display_name) VALUES ($1,$2)",[m,name]);
      await sql("INSERT INTO agent(key,name,sponsor_member,created_by,stage) VALUES($1,$1,$2,$2,'working')",[key,P]);
      for (const [name,closed] of [["열린 곳",false],["다른 곳",false],["닫힌 곳",true]]) place[name]=(await sql("INSERT INTO project(name,folder,invite_only,created_by) VALUES ($1,$2,$3,$4) RETURNING id",[name,folder,closed,P])).rows[0].id;

      // 사본을 만든 뒤 여는 데 실패하고, 그 사이 초대와 프로젝트가 바뀌었다. 새 담당으로는 열지 않지만 되돌리기는 열려 있고 원본은 계속 숨긴다.
      let s=await start([]); await shelve(s); pc.rejectCreate=true;
      try { await assert.rejects(open(s)); } finally { pc.rejectCreate=false; }
      const {prepared}=(await getStored(s.id)).applied.agentHandoff; assert.ok(prepared);
      await set(s.id,"invites",JSON.stringify([late]));
      const made=pc.heard.filter(r=>r.op==="create").length;
      const why=await open(s).then(()=>"열렸다",e=>e.message); assert.equal(pc.heard.filter(r=>r.op==="create").length,made,"새 담당에게는 넘기지 않는다");
      await returned(s,true); assert.match(why,/초대, 프로젝트, 공개 설정 가운데 하나가 바뀌었습니다/);
      const opened=(await open(s)).session; assert.equal(pc.heard.find(r=>r.op==="create" && r.at===opened.id).args.input.resume,prepared,"되돌린 뒤에는 옮겨 둔 사본을 잇는다");

      // 아직 사본이 없으면 원본을 다시 보인다. 그때 새로 보게 되는 사람이 있으면 막고, 누구의 초대를 취소할지 적는다.
      s=await start([]); await set(s.id,"invites",JSON.stringify([late])); await blocked(s,/초대받은 나중에 온 사람 님이 .*새로 보게 됩니다\. 초대를 취소한 뒤 되돌리세요\./);
      await set(s.id,"invites","[]"); await returned(s,false);
      s=await start([early]); await set(s.id,"invites",JSON.stringify([early,late])); await blocked(s,/초대받은 나중에 온 사람 님이/); await set(s.id,"invites",JSON.stringify([early])); await returned(s,false);
      s=await start([early]); await set(s.id,"invites","[]"); await returned(s,false);                                       // 보는 사람이 줄었다
      s=await start([],place["닫힌 곳"]); await set(s.id,"project_id",place["열린 곳"]); await returned(s,false);               // 초대받은 사람이 없다
      s=await start([early],place["열린 곳"]); await set(s.id,"project_id",place["다른 곳"]); await returned(s,false);          // 전에도 볼 수 있던 사람이다
      s=await start([early],place["열린 곳"]); await set(s.id,"project_id",place["닫힌 곳"]); await returned(s,false);          // 오히려 볼 수 없게 됐다
      s=await start([early],place["닫힌 곳"]); await set(s.id,"project_id",place["열린 곳"]); await blocked(s,/볼 수 없던 먼저 온 사람 님이 .*이전 프로젝트로 옮기거나 초대를 취소한 뒤 되돌리세요\./);
      await set(s.id,"project_id",place["닫힌 곳"]); await returned(s,false);
      s=await start([early]); await set(s.id,"write_vis","private"); await returned(s,false);                              // 결과물의 공개 범위는 대화를 보는 사람을 바꾸지 않는다
    } finally {
      await sql("DELETE FROM org_session_agent WHERE agent_key=$1",[key]); await sql("DELETE FROM agent WHERE key=$1",[key]); await sql("DELETE FROM org_member WHERE id=ANY($1::text[])",[[early,late]]);
      await sql("UPDATE org_session_state SET project_id=NULL WHERE id LIKE $1",[mine]); await sql("DELETE FROM project WHERE id=ANY($1::bigint[])",[Object.values(place)]);
    }
  });
  test("N62 담당을 바꿔 새로 연 빈 대화는 말을 하기 전에 꺼졌어도 다시 연다. 쓴 흔적이 있으면 빈 대화로 바꿔 열지 않는다",async()=>{
    const {changeSessionAgent}=await import(D+"/agent-runtime/session-settings.js"), {getStored}=await import(D+"/agent-runtime/session-asset-access.js"), {setClaudeSessionId}=await import(D+"/sessions/session-state.js");
    // 대화 파일이 있는지 서버가 확인할 수 있는 컴퓨터다. 사람의 컴퓨터는 확인할 수 없어 종전대로 번호로 잇는다.
    const pc=await computer(P+"-unused"), key="unused-"+P; await sql("UPDATE org_node SET kind='worker' WHERE id=$1",[pc.id]);
    await sql("INSERT INTO agent(key,name,sponsor_member,created_by,stage) VALUES($1,$1,$2,$2,'working')",[key,P]);
    const input=id=>pc.heard.find(r=>r.op==="create" && r.at===id).args.input, open=async id=>(await press("POST","sessions/"+id+"/restore",{})).session.id;
    /** 새 담당으로 연 빈 대화. 하네스가 번호만 알린 채 꺼졌다. */
    const empty=async()=>{
      const s=await live(pc,{phase:null,recorded:false,cols:{dir:"/w"},said:kept(Buffer.alloc(0))});
      await changeSessionAgent({userId:P},s.id,key); await shelve(s); return open(s.id);
    };
    const numbered=async id=>{ const conv=randomUUID(); assert.ok(await setClaudeSessionId(id,conv,P,"/w/"+conv+".jsonl")); await shelve({id,c:pc}); return conv; };
    try {
      let id=await empty();
      for (let i=0;i<2;i++) {   // 빈 채로 껐다 켜면 번호가 바뀐다
        const conv=await numbered(id); await set(id,"last_run_state",'{"at":1,"run":"done"}'); await set(id,"stop_note",'{"why":"done","at":1,"min":10}');
        id=await open(id); assert.deepEqual([input(id).resume,input(id).resumePick],[undefined,undefined],"새 대화로 연다"); assert.ok(!JSON.stringify(input(id)).includes(conv)); assert.ok((await getStored(id)).applied.agentBoundary);
      }
      const used=[
        ["이력에 요청이 있다",id=>ran(id)],
        ["기록이 서버에 있다",(id,conv)=>appendSessionLog({nodeId:pc.id,sessionId:conv,atOffset:0,data:Buffer.from('{"type":"user"}\n'),harness:"claude",owner:P})],
        ["시킨 말이 있다",id=>set(id,"last_prompt","물음")], ["보낸 지시가 있다",id=>sql("INSERT INTO org_session_outbox(session_id,seq,text,status) VALUES ($1,1,'지시','sent')",[id])],
        ["비공개 대화라 확인할 수 없다",id=>set(id,"incognito",true)], ["읽기 전용이라 확인할 수 없다",id=>set(id,"read_only",true)],
      ];
      for (const [why,use] of used) {
        id=await empty(); const conv=await numbered(id), made=pc.heard.filter(r=>r.op==="create").length; await use(id,conv);
        await assert.rejects(open(id),/넘길 대화 기록을 찾지 못했습니다/,why); assert.equal(pc.heard.filter(r=>r.op==="create").length,made,why);
      }
    } finally { await sql("DELETE FROM org_session_agent WHERE agent_key=$1",[key]); await sql("DELETE FROM agent WHERE key=$1",[key]); await sql("DELETE FROM session_run WHERE owner=$1",[P]); }
  });
  test("E3 노드에서 도는 대화를 종료하거나 지우면 하던 요청도 바로 닫는다. 컴퓨터가 꺼져 있어도 지운 대화의 요청은 닫는다. 대기열에 있는 글의 요청은 지울 때만 닫고, 곧바로 다시 열려고 닫을 때는 하던 요청도 둔다",async()=>{
    const {observeInput,recordNotice}=await import(D+"/agent-runtime/session-ledger.js"), {dispatchOwn}=await import(D+"/agent-runtime/dispatched-turn.js"), {getSessionState}=await import(D+"/sessions/session-state.js");
    const pc=await computer(P+"-closing"), erase=s=>press("DELETE",`sessions/${s.id}?node=${pc.id}`), rows=id=>sql("SELECT state,ended_at IS NOT NULL AS over FROM session_run WHERE session_id=$1 ORDER BY id",[id]).then(r=>r.rows);
    const asked=async()=>{ const s=await live(pc); await observeInput(await getSessionState(s.id),"m1",false,undefined,{request:"m1"}); assert.deepEqual(await rows(s.id),[{state:"running",over:false}]); return s; };
    try {
      for (const [name,close] of [["종료",shelve],["삭제",erase]]) {
        const s=await asked(); await close(s); await until(name+" 뒤 닫힘",async()=>(await rows(s.id))[0].over,4_000);
        assert.deepEqual(await rows(s.id),[{state:"cancelled",over:true}],name);
      }
      const gone={state:"cancelled",over:true}, open={state:"running",over:false};
      for (const [name,close,want] of [["대기열에 글이 있는 대화의 종료",shelve,[gone,open]],["대기열에 글이 있는 대화의 삭제",erase,[gone,gone]],["곧바로 다시 열려고 닫기",s=>press("DELETE",`sessions/${s.id}?node=${pc.id}&reclaim=1&reopen=1`),[open,open]]]) {
        const s=await asked(); await dispatchOwn(s.id,"앱이 보낸 글","event",async()=>({queued:true,outbox_id:Number((await sql("INSERT INTO org_session_outbox(session_id,seq,text,status) VALUES($1,1,'앱이 보낸 글','queued') RETURNING id",[s.id])).rows[0].id)}));
        await close(s); await recordNotice(s.id,async()=>{}); assert.deepEqual(await rows(s.id),want,name);
      }
      const s=await asked(); pc.ws.terminate(); await until("끊김",()=>!nodeSupports(pc.id,"exec"));
      await erase(s); await until("꺼진 컴퓨터의 대화를 지운 뒤 닫힘",async()=>(await rows(s.id))[0].over,4_000);
    } finally { await sql("DELETE FROM session_run_segment WHERE run_id IN (SELECT id FROM session_run WHERE owner=$1)",[P]); await sql("DELETE FROM session_run WHERE owner=$1",[P]); }
  });
  test("N70 말을 하지 않고 켜 두기만 한 클로드 대화는 정비가 «끝남»이나 «답을 기다림»으로 적었어도 새 담당으로 다시 연다. 말을 했는지 확인할 수 없거나 다른 대화를 이어받은 대화는 막고 할 일을 알린다. 번호가 없으면 대화를 닫기 전에 막는다",async()=>{
    const {changeSessionAgent}=await import(D+"/agent-runtime/session-settings.js"), {effectiveSessionAgentOf}=await import(D+"/v6/record/session-agent.js"), {getStored}=await import(D+"/agent-runtime/session-asset-access.js");
    const pc=await computer(P+"-idle"), key="idle-"+P, next="idle2-"+P; for (const k of [key,next]) await sql("INSERT INTO agent(key,name,sponsor_member,created_by,stage) VALUES($1,$1,$2,$2,'working')",[k,P]);
    const input=id=>pc.heard.find(r=>r.op==="create" && r.at===id).args.input, open=async id=>(await press("POST","sessions/"+id+"/restore",{})).session.id;
    /** 이력을 남기는 판에서 연 대화의 접수표. 표보다 먼저 만든 대화는 그 전부터 있던 대화다. */
    const entry=(id,at="s.created_at-interval '1 second'")=>sql(`INSERT INTO session_entry(session_id,owner,source,purpose,created_at) SELECT id,owner,'web','conversation',${at} FROM org_session_state s WHERE id=$1`,[id]);
    const idle=async(id,why="done")=>{ await set(id,"last_run_state",JSON.stringify({at:1,run:why})); await set(id,"stop_note",JSON.stringify({why,at:1,min:10})); };
    /** 클로드는 말을 하기 전에 번호를 알리고, 코덱스는 첫 말을 할 때 알린다. 둘 다 대화 파일은 없다. */
    const start=async({harness="claude",why="done",note=entry,heard=harness==="claude"}={})=>{
      const s=await live(pc,{phase:null,recorded:false,cols:{dir:"/w",harness,...(heard ? {} : {claude_session_id:null})},said:kept(null)});
      if (note) await note(s.id); await idle(s.id,why); return s;
    };
    const hand=async(s,to=key)=>{ assert.ok((await changeSessionAgent({userId:P},s.id,to)).handoff_pending); await shelve(s); };
    try {
      for (const why of ["done","asking"]) {
        const s=await start({why}); await hand(s); const id=await open(s.id);
        assert.deepEqual([input(id).resume,input(id).resumePick],[undefined,undefined],why+" · 새 대화로 연다"); assert.equal(await effectiveSessionAgentOf(id,P),key);
        // 새로 연 대화에서도 하네스가 번호를 알렸으면 말하지 않고 담당을 한 번 더 바꿀 수 있다.
        await set(id,"claude_session_id",randomUUID()); pc.said.set(id,kept(null)); await idle(id,why); await hand({id,c:pc},next); assert.equal(await effectiveSessionAgentOf(await open(id),P),next,why+" · 한 번 더");
      }
      const older=async id=>{ const from="box-"+P+"-from"+(++n); await sql("INSERT INTO org_session_state(id,owner,harness,kind,superseded_by) VALUES($1,$2,'claude','human',$3)",[from,P,id]); };
      const spoken=/이전 기록을 확인할 수 없습니다/, unsure=/말을 주고받았는지 확인할 수 없습니다.*새 세션에서 담당을 골라 주세요/, carried=/이어받은 내용을 아직 확인할 수 없습니다.*말을 한 번 주고받은 뒤/;
      const child=s=>sql("UPDATE session_entry SET parent_id='원래 대화' WHERE session_id=$1",[s.id]), as=()=>{};
      const blocked=[
        ["이력을 남기기 전에 연 대화",as,spoken,{note:null}], ["그 대화를 이력을 남기는 판에서 같은 번호로 다시 열었다",as,spoken,{note:id=>entry(id,"s.created_at+interval '1 day'")}],
        ["그 대화를 새 번호로 이었다",s=>older(s.id),spoken], ["이은 대화의 접수표",s=>sql("UPDATE session_entry SET origin_id='처음' WHERE session_id=$1",[s.id]),spoken],
        ["시킨 말이 있다",s=>set(s.id,"last_prompt","물음"),spoken], ["요청이 있다",s=>ran(s.id),spoken],
        ["번호를 알렸는데 기록이 없는 코덱스",as,unsure,{harness:"codex",heard:true}], ["복제하고 말을 하지 않은 클로드",child,carried],
      ];
      for (const [why,use,says,more] of blocked) {
        const s=await start(more); await use(s); await hand(s); const made=pc.heard.filter(r=>r.op==="create").length;
        await assert.rejects(open(s.id),e=>{ assert.equal(e.actual,409,why+" · "+e.message); assert.match(e.message,/"code":"handoff_history"/,why); assert.match(e.message,says,why); return true; });
        assert.equal(pc.heard.filter(r=>r.op==="create").length,made,why);
      }
      // 문답을 찾아갈 번호가 없으면 다시 열 때 반드시 막힌다. 저장하기 전에 알리고 대화와 담당을 그대로 둔다.
      const attach=id=>sql("INSERT INTO org_session_agent(session_id,member_id,agent_key) VALUES($1,$2,$3)",[id,P,next]);
      for (const [why,more,to=key] of [["훅이 번호를 알리지 않은 클로드",{heard:false}], ["첫 말 전에 번호를 알리지 않는 코덱스",{harness:"codex"}], ["그 코덱스가 답을 기다린다",{harness:"codex",why:"asking"}], ["붙인 담당을 뗀다",{harness:"codex"},null]]) {
        const s=await start(more); if (!to) await attach(s.id); const was=await effectiveSessionAgentOf(s.id,P); assert.equal(was===next,!to,why);
        await assert.rejects(changeSessionAgent({userId:P},s.id,to),e=>{ assert.deepEqual([e.status,e.body?.code],[409,"handoff_history"],why); assert.match(e.message,/말을 한 번 주고받은 뒤 바꾸거나 새 세션에서/,why); return true; });
        assert.deepEqual([await effectiveSessionAgentOf(s.id,P),!!await getStored(s.id),pc.rows.has(s.id),(await state(s)).exited_at ?? null],[was,false,true,null],why);
      }
    } finally { await sql("DELETE FROM org_session_agent WHERE agent_key=ANY($1)",[[key,next]]); await sql("DELETE FROM agent WHERE key=ANY($1)",[[key,next]]); await sql("DELETE FROM session_run WHERE owner=$1",[P]); }
  });
  test("N63 담당을 바꿔 다시 열어도 Codex 대화에서 마지막에 쓰던 모델과 추론 강도를 잇는다",async()=>{
    const {changeSessionAgent}=await import(D+"/agent-runtime/session-settings.js"), {getStored}=await import(D+"/agent-runtime/session-asset-access.js");
    const pc=await computer(P+"-model"), key="model-"+P; await sql("INSERT INTO agent(key,name,sponsor_member,created_by,stage) VALUES($1,$1,$2,$2,'working')",[key,P]);
    const say=(role,text)=>({type:"response_item",payload:{type:"message",role,content:[{type:role==="user" ? "input_text" : "output_text",text}]}}), turn=(model,effort)=>({type:"turn_context",payload:{turn_id:"t",cwd:"/w",model,...(effort ? {effort} : {})}});
    const asked=[{type:"session_meta",payload:{id:"x",cwd:"/w"}},turn("gpt-6-sol","low"),say("user","첫 질문"),say("assistant","첫 답변")], first={"--model":"gpt-6-sol","--effort":"low"}, last={"--model":"gpt-6.2-sol","--effort":"high"};
    const input=id=>pc.heard.find(r=>r.op==="create" && r.at===id).args.input, open=async id=>(await press("POST","sessions/"+id+"/restore",{})).session.id;
    try {
      for (const [body,flags,why] of [[rows(...asked,turn("gpt-6.2-sol","high"),say("user","다음 질문"),say("assistant","다음 답변")),last,"중간에 바꾼 값"],[rows(asked[0],turn("gpt-6.2-sol"),...asked.slice(2)),{"--model":"gpt-6.2-sol"},"강도를 정하지 않고 쓴 대화"],
        [rows(...asked.filter(r=>r.type!=="turn_context")),first,"기록에 모델이 없으면 세션의 설정"]]) for (const undo of [false,true]) {
        const s=await live(pc,{phase:null,cols:{harness:"codex",dir:"/w",flags:JSON.stringify(first)},said:kept(body)});
        await changeSessionAgent({userId:P},s.id,key); await shelve(s); pc.rejectCreate=true;
        try { await assert.rejects(open(s.id)); } finally { pc.rejectCreate=false; }
        const {prepared}=(await getStored(s.id)).applied.agentHandoff; assert.ok(prepared);
        if (undo) await changeSessionAgent({userId:P},s.id,null);   // 사본을 만든 뒤 원래 담당으로 돌아가도 같은 값으로 잇는다
        const next=await open(s.id); assert.equal(input(next).resume,prepared); assert.deepEqual(input(next).flags,flags,why+(undo ? " · 되돌린 뒤" : ""));
        // 사본으로 일한 다음부터는 그 기록에 모델이 적힌다. 종전대로 Codex가 기록에서 복원하게 둔다.
        await ran(next,"1 second");
        await shelve({id:next,c:pc}); const again=await open(next); assert.equal(input(again).resume,prepared); assert.equal(input(again).flags["--model"],undefined,"일한 다음에는 기록을 따른다");
      }
    } finally { await sql("DELETE FROM org_session_agent WHERE agent_key=$1",[key]); await sql("DELETE FROM agent WHERE key=$1",[key]); await sql("DELETE FROM session_run WHERE owner=$1",[P]); }
  });
  test("N64 이번 요청에만 적용할 답변 방식은 그 요청과 함께 한 번만 보내고, 다음 요청이나 대화의 설정에 남기지 않는다",async()=>{
    const {readPreferences}=await import(D+"/agent-runtime/conversation-settings.js");
    const pc=await computer(P+"-once"), s=await live(pc,{phase:null,cols:{dir:"/w"},id:"box-"+P+"-"+randomBytes(4).toString("hex")}), say=(text,o={})=>press("POST","sessions/"+s.id+"/prompt",{text,...o});
    const before=JSON.stringify(await readPreferences(s.id,P)), sent=()=>heard(s,"sendKeys").map(h=>h.args.text);
    await say("매출을 정리해 주세요",{request_settings:{response:"표로 답해 주세요"}}); await say("한 달 더 보태 주세요"); await say("다시 표로",{request_settings:{response:"  "}});
    assert.deepEqual(sent(),["매출을 정리해 주세요\n\n[이번 요청에만 적용할 답변 방식]\n표로 답해 주세요","한 달 더 보태 주세요","다시 표로"]);
    assert.equal(JSON.stringify(await readPreferences(s.id,P)),before,"대화에 저장한 답변 방식은 그대로다");
    for (const [text,settings,why] of [["  ",{response:"짧게"},/요청문을 함께 입력/],["물음",{response:"가".repeat(501)},/./],["물음",{tools:["write"]},/./]]) await assert.rejects(say(text,{request_settings:settings}),why);
    assert.equal(sent().length,3,"잘못 적은 설정으로는 요청을 보내지 않는다");
  });
  /** 기본 담당으로 쓸 두 담당과 기본 담당을 바꾸는 길. change는 관리자가 화면에서 고르는 것과 같다. 끝나면 원래 기본 담당으로 돌린다. */
  const withDefaults=async(tag,work)=>{
    const {setDefaultAgent}=await import(D+"/v6/record/default-agent-choice.js"), first="first-"+tag+"-"+P, next="next-"+tag+"-"+P;
    const before=(await sql("SELECT * FROM agent_default WHERE id=1")).rows[0], leader=(await sql("SELECT 1 FROM agent_memory_leadership")).rowCount;
    const reset=async()=>{
      await sql("DELETE FROM agent_default WHERE id=1");
      await sql("INSERT INTO agent_default(id,agent_id,source,set_by) SELECT 1,id,'chosen',$2 FROM agent WHERE key=$1",[first,P]);
    };
    for (const agent of [first,next]) await sql("INSERT INTO agent(key,name,sponsor_member,created_by,stage) VALUES($1,$1,$2,$2,'working')",[agent,P]);
    try { await reset(); await work({first,next,reset,change:(agent=next,was=first)=>setDefaultAgent(P,{agent,was})}); }
    finally {
      await sql("DELETE FROM agent_default WHERE id=1");
      if (before) await sql("INSERT INTO agent_default(id,agent_id,source,set_by) VALUES(1,$1,$2,$3)",[before.agent_id,before.source,before.set_by]);
      if (!leader) await sql("DELETE FROM agent_memory_leadership");
      await sql("DELETE FROM session_run WHERE owner=$1",[P]);
      await sql("DELETE FROM agent WHERE key=ANY($1::text[])",[[first,next]]);
    }
  };
  /** 그 대화를 맡고 있는 담당과 저장한 실행 설정. */
  const holding=async id=>{
    const {getStored}=await import(D+"/agent-runtime/session-asset-access.js"), {effectiveSessionAgentOf}=await import(D+"/v6/record/session-agent.js");
    const row=await getStored(id);
    return {agent:await effectiveSessionAgentOf(id,P),stored:row?.agentKey ?? null,waiting:!!row?.applied.agentHandoff,copied:!!row?.applied.agentBoundary};
  };
  /** 담당을 실행 설정과 함께 저장한 대화. 스킬이나 도구를 고른 대화가 이렇다. values가 비어 있으면 고른 것이 없는 대화다. */
  const settle=async(id,agentKey,harness="claude",values={skills:[]})=>{
    const {prepareSessionAssets}=await import(D+"/agent-runtime/session-assets.js"), {workspace}=await import(D+"/agent-runtime/session-asset-access.js"), {mintSessionHookToken,mintSessionMcpToken}=await import(D+"/terminal/profiles.js");
    const preissued={id,hookToken:await mintSessionHookToken(P,id),mcpToken:await mintSessionMcpToken(P,id)};
    await prepareSessionAssets({plan:{sessionId:id,agentKey,workspaceId:workspace(),revision:"r1",settings:{values}},runId:"session:"+id,preissued,memberId:P,harness,canGuard:true});
  };
  test("N69 고른 것 없이 꼭 실행할 훅만 있는 대화를 다시 열 때는, 설정 폴더를 바꾸지 않는 범위를 아는 컴퓨터에만 그 범위를 보낸다",async()=>{
    const {setHarnessRule}=await import(D+"/org/store/harness-rules.js"), guard="guard-"+P, must=rule=>setHarnessRule({kind:"hook",id:guard,subject:{kind:"member",id:P}},rule,null,{actor:P,source:"web"});
    await sql("INSERT INTO org_hook(id,label,event,harness,source_code,content_hash,enabled) VALUES ($1,$1,'SessionEnd','all','x','x',true)",[guard]);
    await must("require");
    try {
      for (const [name,knows,sent] of [["-guards",()=>true,[true,[guard]]],["-folders",o=>o!=="sessionAssetsV3",[undefined,undefined]]]) {
        const c=await computer(P+name,knows), s=await live(c,{phase:null,cols:{dir:"/w"}});
        await settle(s.id,null,"claude",{}); await shelve(s);
        const again=(await press("POST","sessions/"+s.id+"/restore",{fresh:true})).session.id, scope=c.heard.find(r=>r.op==="create" && r.at===again).args.input.assetScope;
        assert.deepEqual([scope?.sharedHome,scope?.requiredHooks],sent,name);
      }
    } finally { await must(null); await sql("DELETE FROM org_hook WHERE id=$1",[guard]); }
  },alone);
  test("N65 기본 담당이 바뀐 뒤 대화를 연 사람이 다시 열면 바뀐 담당이 문답을 이어받고, 옮길 수 없으면 지금까지의 담당으로 그대로 연다",async()=>{
    const pc=await computer(P+"-default"), boss="boss-"+P; reportAuth.set(sha(boss),async()=>({userId:boss,scopes:["admin"],projects:[]}));
    const {recordNotice}=await import(D+"/agent-runtime/session-ledger.js"), talked=rows(line("user","사용자의 기존 질문"),using,line("assistant","보이던 답변"));
    /** 끝났다는 보고를 잃은 요청. 하네스는 꺼졌는데 이력에는 실행 중으로 남아 있다. */
    const unended=id=>sql(`WITH r AS (INSERT INTO session_run(session_id,owner,source,revision,event_key,current_event,audience,state,settings,request_ref,started_at,updated_at)
      VALUES($1,$2,'web','r1',$3,'session.user','private','running','{}',$3,now()-interval '1 minute',now()-interval '1 minute') RETURNING id)
      INSERT INTO session_run_segment(run_id,session_id,n,harness,reason,events,started_at) SELECT id,$1,1,'claude','start','{}',now()-interval '1 minute' FROM r`,[id,P,randomUUID()]);
    const waiting=id=>sql("INSERT INTO org_session_outbox(session_id,seq,text,status) VALUES($1,1,'꺼진 뒤에 적은 말','queued')",[id]);
    const cases=[
      ["옮김",{},"next"],["실행 설정을 저장하지 않은 대화",{bare:true},"next"],["아직 보내지 않은 말이 있음",{before:waiting},"next"],["끝났다는 보고를 잃은 요청이 있음",{before:unended},"next"],
      ["기록 없음",{lost:true},"first"],["설정도 기록도 없음",{lost:true,bare:true},"first"],["관리자가 대신 엶",{by:boss},"first"],["그대로",{same:true},"first"],
    ];
    try {
      await withDefaults("move",async({first,next,reset,change})=>{
        for (const [kind,o,after] of cases) {
          await reset();
          const s=await live(pc,{phase:null,cols:{dir:"/w",transcript_path:"/private/old.jsonl"},said:kept(o.lost ? null : talked)}), {id}=s, to=after==="next" ? next : first;
          if (!o.bare) await settle(id,first);
          if (!o.same) await change();
          assert.deepEqual(await holding(id),{agent:first,stored:o.bare ? null : first,waiting:false,copied:false},kind+" · 열려 있는 동안은 지금까지의 담당");
          await shelve(s); await recordNotice(id,async()=>undefined); // 끝낸 세션의 요청을 닫는 일이 먼저 끝난다
          await o.before?.(id);
          const opened=(await press("POST","sessions/"+id+"/restore",{},o.by ?? P)).session, input=pc.heard.find(r=>r.op==="create" && r.at===opened.id).args.input, now=await holding(opened.id);
          assert.deepEqual([now.agent,now.waiting,now.copied],[to,false,after==="next"],kind);
          if (!o.bare || after==="next") assert.equal(now.stored,to,kind);
          if (after==="next") {
            assert.ok(input.resume && input.resume!==s.conv,kind);
            const moved=Buffer.concat(pc.heard.filter(r=>r.op==="forkStage" && r.args.convId===input.resume && r.args.data).map(r=>Buffer.from(r.args.data,"base64"))).toString();
            assert.match(moved,/사용자의 기존 질문/); assert.match(moved,/보이던 답변/); assert.doesNotMatch(moved,/tool_use|old\.jsonl/);
          } else assert.equal(input.resume,s.conv,kind+" · 원래 대화를 그대로 잇는다");
          if (o.before===waiting) await until("쌓인 말이 닿음",()=>pc.heard.some(h=>h.op==="sendKeys" && h.at===opened.id && h.args.text.includes("꺼진 뒤에 적은 말")));
          if (o.before===unended) assert.deepEqual((await sql("SELECT state,settings->>'closed' AS why FROM session_run WHERE session_id=$1 ORDER BY id LIMIT 1",[id])).rows,[{state:"interrupted",why:"quiet"}],"잃은 요청은 중단으로 닫는다");
        }
      });
    } finally { reportAuth.delete(sha(boss)); }
  },alone);
  test("N66 바뀐 기본 담당의 문답을 이어받은 대화는 그 담당이 멈춘 동안 관리자가 다시 열어도 열리고, 다른 기본 담당에게 넘어가지 않는다",async()=>{
    const pc=await computer(P+"-rest"), boss="keeper-"+P; reportAuth.set(sha(boss),async()=>({userId:boss,scopes:["admin"],projects:[]}));
    const stage=(key,value)=>sql("UPDATE agent SET stage=$2 WHERE key=$1",[key,value]), open=async(id,by)=>(await press("POST","sessions/"+id+"/restore",{},by)).session.id;
    try {
      await withDefaults("rest",async({first,next,change})=>{
        const s=await live(pc,{phase:null,cols:{dir:"/w"},said:kept(rows(line("user","기존 질문"),line("assistant","기존 답변")))});
        await settle(s.id,first); await change(); await shelve(s);
        const moved=await open(s.id,P); assert.deepEqual(await holding(moved),{agent:next,stored:next,waiting:false,copied:true});
        await change(first,next); await stage(next,"paused"); await shelve({id:moved,c:pc});
        const again=await open(moved,boss);
        assert.deepEqual(await holding(again),{agent:null,stored:null,waiting:false,copied:true},"담당 없이 본인 권한으로 연다");
        await stage(next,"working"); assert.equal((await holding(again)).agent,next,"돌아온 담당이 이어서 맡는다");
      });
    } finally { reportAuth.delete(sha(boss)); }
  },alone);
  test("N67 방금 고른 모델로 Codex 대화를 다시 열면 바뀐 기본 담당에게 문답을 넘겨도 고른 모델로 연다",async()=>{
    const pc=await computer(P+"-pick"), say=(role,text)=>({type:"response_item",payload:{type:"message",role,content:[{type:role==="user" ? "input_text" : "output_text",text}]}});
    const body=rows({type:"session_meta",payload:{id:"x",cwd:"/w"}},{type:"turn_context",payload:{turn_id:"t",cwd:"/w",model:"gpt-6-sol",effort:"low"}},say("user","첫 질문"),say("assistant","첫 답변"));
    const picked={"--model":"gpt-6.2-sol","--effort":"high"}, used={"--model":"gpt-6-sol","--effort":"low"};
    await withDefaults("pick",async({first,next,reset,change})=>{
      for (const [ask,flags] of [[{fresh:true},picked],[{},used]]) {
        await reset();
        const s=await live(pc,{phase:null,cols:{harness:"codex",dir:"/w",flags:JSON.stringify(picked)},said:kept(body)});
        await settle(s.id,first,"codex"); await change(); await shelve(s);
        const again=(await press("POST","sessions/"+s.id+"/restore",ask)).session.id, input=pc.heard.find(r=>r.op==="create" && r.at===again).args.input;
        assert.equal((await holding(again)).agent,next); assert.deepEqual(input.flags,flags,ask.fresh ? "방금 고른 모델" : "대화에서 마지막에 쓰던 모델");
      }
    });
  },alone);
  if (terminal) test("N68 중앙에서 같은 대화를 이미 이어 도는 세션이 있으면 기본 담당이 바뀌었어도 새로 만들거나 옮기지 않고 그 세션으로 간다",async()=>{
    await withDefaults("join",async({first,change})=>{
      const conv=randomUUID(), id=`box-${P}-0ff00001`, running=`box-${P}-a11fe001`, home=join(terminal,".claude","projects","-w"), file=join(home,conv+".jsonl");
      mkdirSync(home,{recursive:true}); writeFileSync(file,rows(line("user","사용자의 기존 질문"),line("assistant","보이던 답변")));
      for (const [at,busyAt] of [[id,1],[running,2]]) await sql(`INSERT INTO org_session_state(id,owner,harness,claude_session_id,transcript_path,root_key,subpath,dir,kind,created,last_busy)
        VALUES($1,$2,'claude',$3,$4,'shared',$5,'/w','human',1,$6)`,[at,P,conv,file,folder,busyAt]);
      await settle(id,first); await change();
      const before=readdirSync(home), opened=await press("POST","sessions/"+id+"/restore",{});
      assert.deepEqual([opened.movedTo,opened.already],[running,true],JSON.stringify(opened));
      assert.deepEqual(await holding(id),{agent:first,stored:first,waiting:false,copied:false},"담당을 넘기지 않는다"); assert.deepEqual(readdirSync(home),before,"사본을 만들지 않는다");
    });
  },alone);
  test("N41 원격 웍스 연결 실패 때 해당 시도에서 발급한 두 자격만 회수한다",async()=>{
    const {withPreissuedIdentity}=await import(D+"/terminal/node-session-preissue.js");
    const {verifyDbToken}=await import(D+"/org/store/tokens.js");
    const {mintSessionHookToken,mintSessionMcpToken}=await import(D+"/terminal/profiles.js");
    for (const replace of [false,true]) {
      let issued, release;
      await withPreissuedIdentity({userId:P},{kind:"human",harness:"claude"},async (created,revoke)=>{
        issued=created.preissued;
        release=revoke;
        return {id:issued.id};
      });
      const {id,hookToken,mcpToken}=issued;
      const same=async tok=>(await verifyDbToken(tok))?.sessionCredential?.sessionId===id;
      assert.equal(await same(hookToken),true);
      assert.equal(await same(mcpToken),true);
      const later=replace && [await mintSessionHookToken(P,id),await mintSessionMcpToken(P,id)];
      assert.equal(typeof release,"function");
      await release();
      assert.equal(!!await verifyDbToken(hookToken),false);
      assert.equal(!!await verifyDbToken(mcpToken),false);
      if (later) for (const token of later) assert.equal(await same(token),true,"늦게 온 종료 확인이 새 자격을 회수했다");
    }
  });
  test("N40 같은 번호로 다시 연 직후, 이전 실행에서 인증을 마친 종료 보고는 두 경로 모두 버린다",async()=>{
    const {mintSessionHookToken,mintSessionMcpToken,retireSessionTokens}=await import(D+"/terminal/profiles.js");
    const {verifyDbToken,mintToken}=await import(D+"/org/store/tokens.js");
    const t0=Math.floor(Date.now()/1000), id="box-"+P+"-"+randomBytes(4).toString("hex");
    await sql("INSERT INTO org_session_state(id,owner,harness,dir,created) VALUES ($1,$2,'claude','/w',$3)",[id,P,t0]);
    async function send(token,path,claimed=id,target=id,reportId) {
      const response=await fetch("http://127.0.0.1:"+server.address().port+"/api/ui/terminal/sessions/"+target+"/"+path,{
        method:"POST",headers:{"Content-Type":"application/json",authorization:"Bearer "+token,"x-lively-session":claimed,
          ...(reportId===undefined?{}:{"x-lively-session-report":reportId})},
        body:JSON.stringify(path==="exited"?{reason:"prompt_input_exit"}:{code:0,quick:0,t0})});
      assert.equal(response.status,200);
      return (await response.json()).ok;
    }
    const both=token=>Promise.all(["exited","ended"].map(path=>send(token,path)));
    const verified=async token=>{
      const u=await verifyDbToken(token); assert.ok(u);
      return {...u,tokenSource:"db",tokenHashPrefix:sha(token).slice(0,12)};
    };
    let release, reached=0;
    const waitForRestore=new Promise(resolve=>{release=resolve;});
    const old=await mintSessionHookToken(P,id);
    reportAuth.set(sha(old),async token=>{const u=await verified(token); reached++; await waitForRestore; return u;});
    const pending=both(old);
    let current;
    try {
      await until("두 종료 보고가 모두 첫 인증을 통과",()=>reached===2);
      current=await mintSessionHookToken(P,id);
      await sql("UPDATE org_session_state SET created=$2 WHERE id=$1",[id,t0+1]);
    } finally {release();}
    assert.deepEqual(await pending,[false,false]);
    const sibling=await mintSessionHookToken(P,id+"-other"), mcp=await mintSessionMcpToken(P,id);
    for(const token of [current,sibling,mcp]) reportAuth.set(sha(token),verified);
    for(const token of [sibling,mcp,P]) assert.deepEqual(await both(token),[false,false]);
    for(const path of ["exited","ended"]) assert.equal(await send(current,path,id+"-other"),false);
    const reportId=token=>sha(JSON.stringify(["session-end",token])).slice(0,32);
    // 세션 파일을 종료 순간에 읽은 옛 프로세스도 새 실행을 닫을 수 없다.
    for(const path of ["exited","ended"]) {
      assert.equal(await send(current,path,id,id,reportId(old)),false);
      assert.equal(await send(current,path,id,id,"bad"),false);
      assert.equal(await send(sibling,path,id,id,reportId(current)),false);
    }
    const untouched=await state({id});
    assert.equal(untouched.exited_at,null); assert.equal(untouched.end_note,null);
    for(const path of ["exited","ended"]) assert.equal(await send(current,path,id,id,reportId(current)),true);
    const ended=await state({id});
    assert.equal(ended.exit_reason,"prompt_input_exit"); assert.equal(ended.why,"harness_exit");
    await retireSessionTokens(id);
    const reset=()=>sql("UPDATE org_session_state SET end_note=NULL,exited_at=NULL,exit_reason=NULL WHERE id=$1",[id]);
    await reset();
    assert.deepEqual(await both(current),[false,false]);
    const grace=await state({id});
    assert.equal(grace.exited_at,null); assert.equal(grace.end_note,null);
    // 범위 칸을 쓰기 전에 발급한 세션의 훅도 자기 자격으로만 종료를 보고한다.
    const legacy=await mintSessionHookToken(P,id);
    await sql("UPDATE auth_token SET session_scope=NULL WHERE token_hash=$1",[sha(legacy)]);
    reportAuth.set(sha(legacy),verified);
    assert.deepEqual(await both(P),[false,false]);
    assert.deepEqual(await both(legacy),[true,true]);
    // 전용 자격을 쓴 적이 없는 옛 세션의 정상 종료도 유지한다.
    const unissued=id+"-legacy";
    await sql("INSERT INTO org_session_state(id,owner,harness,dir,created) VALUES ($1,$2,'claude','/w',$3)",[unissued,P,t0]);
    for(const path of ["exited","ended"]){
      assert.equal(await send(legacy,path,unissued,unissued),false);
      assert.equal(await send(P,path,unissued,unissued),true);
    }
    // 공용 로그인으로 열린 격리 대화도 같은 초 같은 번호로 복원될 때마다 판이 바뀐다.
    const {upsertSessionState,reviveSessionState,markSessionEnded,revertSessionEnded,getSessionState,
      sessionEndForRestore,restoreSessionEndNote}=await import(D+"/sessions/session-state.js");
    const start=async (report,shared=true,marked=true)=>{
      await upsertSessionState({id:unissued,owner:P,harness:"claude",dir:"/w",created:t0,
        end_mark:marked,end_report_id:report,end_report_shared:shared});
      await reviveSessionState(unissued,P);
    };
    const first=randomBytes(16).toString("hex"), second=randomBytes(16).toString("hex");
    const {noteSeat}=await import(D+"/agent-runtime/box-live.js");
    const moved={id:unissued,owner:P,conversation:null};
    // 별도 자격과 선택표가 없는 공용 대화도 같은 초에 다시 열면 이전 삭제는 거부한다.
    const {prepareSessionTermination}=await import(D+"/agent-runtime/session-termination.js");
    await start(first);
    const stale=await prepareSessionTermination(unissued,{owner:P,created:t0});
    await start(second);
    await assert.rejects(stale({forget:true}),{status:409});
    assert.equal((await state(moved)).end_note?.reportId,second);
    await start(first);
    assert.equal(await noteSeat(itemsPool,moved,g.id,"/node"),true);
    assert.equal((await state(moved)).end_note,null,"원격으로 가면 옛 중앙 보고 번호를 걷는다");
    const away=await mintSessionHookToken(P,unissued);
    reportAuth.set(sha(away),verified);
    await retireSessionTokens(unissued);
    await start(second);
    assert.equal(await noteSeat(itemsPool,moved,null,"/w"),true);
    assert.equal((await state(moved)).end_note?.reportId,second,"중앙으로 돌아오면 방금 생성한 판의 보고 번호를 보존한다");
    assert.deepEqual((await getSessionState(unissued)).end_note,{v:1},"외부에서 읽는 기존 종료 표식은 같다");
    const shared=async()=>{
      const {token}=await mintToken({userId:P,memberId:P,scopes:[],followMemberScopes:true,label:"test-shared-login"});
      const u=await verified(token);
      reportAuth.set(sha(token),async()=>u);
      return token;
    };
    const commonToken=await shared(), removed=await shared();
    await sql("UPDATE auth_token SET revoked_at=now() WHERE token_hash=$1",[sha(removed)]);
    const common=(path,report)=>send(commonToken,path,unissued,unissued,report);
    for(const path of ["exited","ended"]) {
      assert.equal(await common(path,first),false);
      assert.equal(await common(path),false);
      assert.equal(await send(removed,path,unissued,unissued,second),false);
      assert.equal(await send(away,path,unissued,unissued,second),false);
    }
    assert.equal(await markSessionEnded(unissued,{why:"stop"},{owner:P},t0),true);
    assert.equal(await revertSessionEnded(unissued,"stop",t0),true);
    assert.equal(await common("ended",second),true);
    assert.equal(await common("exited",first),false);
    assert.equal(await common("exited",second),true);
    // 다시 전용 자격으로 열면 공용 로그인으로는 이번 번호를 알아도 닫을 수 없다.
    const third=randomBytes(16).toString("hex"), fresh=await mintSessionHookToken(P,unissued);
    reportAuth.set(sha(fresh),verified);
    await start(third,false);
    for (const path of ["exited","ended"]) {
      assert.equal(await common(path,third),false);
      assert.equal(await send(fresh,path,unissued,unissued,second),false);
      assert.equal(await send(fresh,path,unissued,unissued,third),true);
    }
    // 자체 호스팅은 종료 훅만 있고 종료 규칙 런처가 없다. 내부 번호 때문에 고장 판정 대상이 되면 안 된다.
    await retireSessionTokens(unissued);
    const self=randomBytes(16).toString("hex");
    await start(self,true,false);
    assert.equal((await getSessionState(unissued)).end_note,null);
    const snapshot=await sessionEndForRestore(unissued);
    await start(randomBytes(16).toString("hex"));
    assert.equal(await restoreSessionEndNote(unissued,snapshot),true,"재시작 실패 시 원래 실행의 내부 번호도 돌아온다");
    assert.equal(await common("exited",third),false);
    assert.equal(await common("exited"),false);
    assert.equal(await common("exited",self),true);
    assert.equal((await getSessionState(unissued)).end_note,null);
  });
  // 서로 기대지 않고 기다리는 시간이 대부분이라 함께 돌린다. 한꺼번에 다 돌리면 느린 컴퓨터에서 저마다의 기다림이 밀린다.
  await Promise.all(Array.from({length:6},async()=>{ for (let t;(t=tests.shift());) await run(t); }));
  for (const t of alone) await run(t); // 웍스의 기본 담당이나 이 구성원의 훅 규칙을 바꾼다. 다른 시험의 대화도 그것을 따르므로 따로 돌린다.
} catch (e) { failed++; console.error("not ok",e); }
finally { for (const s of sockets) s.terminate(); await wait(200); await clean().catch(e=>console.error(e.message)); if (hook) await sql("DELETE FROM org_hook WHERE id='session-log-capture'"); server.close(); await itemsPool.end(); }
process.exit(failed ? 1 : 0);
