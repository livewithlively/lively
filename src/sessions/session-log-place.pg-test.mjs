// 제 컴퓨터의 이름을 모르는 세션의 기록이 어느 이름으로 남나(#6820). 실제 Postgres와 실제 라우트로 본다.
//    npm run build && ITEMS_DATABASE_URL=<버려도 되는 DB> node src/sessions/session-log-place.pg-test.mjs
//
// 격리 실행(게스트)에는 ~/.lively/node-id가 없다. 훅이 빈 이름, 곧 중앙의 이름으로 올려서 이동과 이어받기가 그 컴퓨터의 이름으로 찾으면 기록이
// 없었다. 게이트웨이는 세션 행으로 어디서 도는지 이미 안다. 훅이 부르는 순서(워터마크 조회, 그 자리부터 올리기)를 그대로 따라 하고, 남은 행으로 판정한다.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import http from "node:http";
import express from "express";
import { itemsPool, q } from "../../dist/db/client.js";
import { registerSessionLogRoutes } from "../../dist/sessions/session-log-routes.js";
import { appendSessionLog, moveSessionLogKey, purgeSessionLog, readSessionLog } from "../../dist/v6/session-log-store.js";

const ME="pgt-place-me", OTHER="pgt-place-other", GUEST="guest-00000000000pgt01", MAC="pgt-place-mac"; // 토큰은 x(중앙·PC), guest(격리 실행에 심은 것), other(남)
const convs=[], boxes=[];
const talk=(conv,n)=>Buffer.from(Array.from({length:n},(_,i)=>JSON.stringify({type:"user",sessionId:conv,message:{role:"user",content:"부탁 "+i}})+"\n"+
  JSON.stringify({type:"assistant",sessionId:conv,message:{role:"assistant",content:[{type:"text",text:"답 "+i+" "+"가".repeat(60)}]}})+"\n").join(""));

const app=express();
registerSessionLogRoutes(app,{verifyAccessToken:async token=>{ const who=token==="other"?OTHER:ME;
  return {token,clientId:who,scopes:[],expiresAt:Math.floor(Date.now()/1000)+3600,extra:{userId:who,email:who+"@example.com",scopes:[],...(token==="guest"?{guestNode:GUEST}:{})}}; }});
app.use((err,_req,res,_next)=>res.status(err.status??500).json({error:err.message}));
const server=http.createServer(app);
await new Promise(r=>server.listen(0,"127.0.0.1",r));

/** 세션 하나. node는 세션 행이 아는 컴퓨터이고 null이면 중앙이다. */
async function session(o={}) {
  const id="box-pgt-"+randomUUID().slice(0,8), conv=randomUUID();
  convs.push(conv); boxes.push(id);
  await itemsPool.query("INSERT INTO org_session_state(id,owner,harness,claude_session_id,node_id,read_only) VALUES ($1,$2,'claude',$3,$4,$5)",[id,o.owner??ME,conv,o.node===undefined?GUEST:o.node,!!o.readOnly]);
  const call=async(path,init={})=>{
    const r=await fetch(`http://127.0.0.1:${server.address().port}/api/ui/v6/sessions/${path}`,{...init,headers:{authorization:"Bearer "+(o.token??"x"),...(o.bare?{}:{"x-lively-session":o.as??id}),...init.headers}});
    return {status:r.status,...await r.json()};
  };
  const mark=(sid=conv,node="")=>call(`${sid}/log/watermark?node=${node}`);
  /** 훅이 하는 대로 서버가 말한 자리부터 끝까지 올린다. */
  const upload=async(text,{sid=conv,node="",parent,step=text.length}={})=>{
    const m=await mark(sid,node);
    if (!m.capture?.enabled) return m;
    let r=m;
    for (let at=m.bytes,i=0;at<text.length && i<50;i++) {
      r=await call(`${sid}/log?at=${at}&node=${node}&harness=claude&execution=${id}${parent?"&parent="+parent:""}`,{method:"POST",body:text.subarray(at,at+step),headers:{"content-type":"application/octet-stream"}});
      if (r.status!==200 || r.bytes===at) break;
      at=r.bytes;
    }
    return r;
  };
  return {id,conv,mark,upload,call,
    at:node=>itemsPool.query("UPDATE org_session_state SET node_id=$2 WHERE id=$1",[id,node]),
    logs:async(sid=conv)=>(await q(itemsPool,"SELECT node_id,bytes FROM session_log WHERE session_id=$1 ORDER BY node_id",[sid])).map(r=>[r.node_id,Number(r.bytes)])};
}
const put=(node,conv,data,owner=ME)=>appendSessionLog({nodeId:node,sessionId:conv,atOffset:0,data,harness:"claude",owner});

const cases={
  "이름 없이 올린 기록은 그 세션이 도는 컴퓨터의 이름으로 남고, 다음 조회도 그 자리를 답한다":async()=>{
    const s=await session(), text=talk(s.conv,3);
    assert.equal((await s.upload(text)).bytes,text.length);
    assert.deepEqual(await s.logs(),[[GUEST,text.length]]); assert.equal((await s.mark()).bytes,text.length);
    const more=talk(s.conv,5); await s.upload(more); assert.deepEqual(await s.logs(),[[GUEST,more.length]]);
  },
  "하위 에이전트의 기록도 같은 이름으로 남는다":async()=>{
    const s=await session(), sub="agent-"+randomUUID().slice(0,8); convs.push(sub);
    await s.upload(talk(s.conv,2)); await s.upload(talk(sub,2),{sid:sub,parent:s.conv});
    assert.equal((await s.logs(sub))[0][0],GUEST);
  },
  "중앙의 이름으로 남아 있던 기록은 다음에 올릴 때 한 벌 그대로 옮겨 잇는다":async()=>{
    const s=await session(), full=talk(s.conv,9), old=talk(s.conv,6);
    await put("",s.conv,old); await s.upload(full,{step:700});
    assert.deepEqual(await s.logs(),[[GUEST,full.length]]); assert.ok((await readSessionLog(GUEST,s.conv)).data.equals(full));
  },
  "중앙의 세션은 종전대로 중앙의 이름이다":async()=>{
    const s=await session({node:null}); await s.upload(talk(s.conv,2)); assert.deepEqual((await s.logs()).map(r=>r[0]),[""]);
  },
  "훅이 밝힌 이름은 그대로 쓴다":async()=>{
    const s=await session(); await s.upload(talk(s.conv,2),{node:MAC}); assert.deepEqual((await s.logs()).map(r=>r[0]),[MAC]);
  },
  "남의 세션 번호를 적었거나 세션을 밝히지 않았으면 이름을 채우지 않는다":async()=>{
    const theirs=await session({owner:OTHER});
    for (const o of [{as:theirs.id},{bare:true}]) { const s=await session(o); await s.upload(talk(s.conv,2)); assert.deepEqual((await s.logs()).map(r=>r[0]),[""]); }
  },
  "옮긴 뒤 떠난 자리에서 늦게 온 것이 기록을 되돌려 놓지 않는다":async()=>{
    // 중앙에서 격리 실행으로 옮겼다. 세션 행과 기록이 함께 그 컴퓨터를 가리킨다.
    const s=await session({node:null}), text=talk(s.conv,4); await s.upload(text);
    await moveSessionLogKey({from:"",to:GUEST,sessionId:s.conv,owner:ME,expectBytes:text.length}); await s.at(GUEST);
    await s.upload(text); const more=talk(s.conv,6); await s.upload(more); assert.deepEqual(await s.logs(),[[GUEST,more.length]]);
    // 다시 중앙으로 왔다.
    await moveSessionLogKey({from:GUEST,to:"",sessionId:s.conv,owner:ME,expectBytes:more.length}); await s.at(null);
    await s.upload(more); assert.deepEqual(await s.logs(),[["",more.length]]);
  },
  "중앙이 이어받은 뒤 옛 격리 실행에서 늦게 온 답은 중앙의 기록에 섞이지 않고, 이름을 밝혀도 그 기록을 가져가지 않는다":async()=>{
    const s=await session({token:"guest"}), text=talk(s.conv,4), late=talk(s.conv,9); await s.upload(text); assert.deepEqual(await s.logs(),[[GUEST,text.length]]);
    await moveSessionLogKey({from:GUEST,to:"",sessionId:s.conv,owner:ME,expectBytes:text.length}); await s.at(null);
    for (const node of ["",GUEST]) {
      const r=await s.upload(late,{node}); assert.deepEqual(await s.logs(),[["",text.length]],"중앙의 기록은 그대로다"); assert.equal(r.capture?.enabled,false,"훅은 이 답을 보고 올리지 않는다");
      assert.equal((await s.call(`${s.conv}/log?at=${node?0:text.length}&node=${node}&harness=claude`,{method:"POST",body:node?text:late.subarray(text.length),headers:{"content-type":"application/octet-stream"}})).status,409);
    }
    assert.deepEqual(await s.logs(),[["",text.length]]); assert.ok((await readSessionLog("",s.conv)).data.equals(text));
    const sub="agent-"+randomUUID().slice(0,8); convs.push(sub); await s.upload(talk(sub,2),{sid:sub,parent:s.conv}); assert.deepEqual(await s.logs(sub),[],"하위 에이전트의 것도 받지 않는다");
    // 그 세션이 다시 그 격리 실행으로 가면 전처럼 받는다.
    await moveSessionLogKey({from:"",to:GUEST,sessionId:s.conv,owner:ME,expectBytes:text.length}); await s.at(GUEST); await s.upload(late); assert.deepEqual(await s.logs(),[[GUEST,late.length]]);
  },
  "컴퓨터를 모르고 찾는 도구에는 대화가 있는 자리를 알려 준다. 훅이 묻는 답은 그대로다":async()=>{
    const s=await session({token:"guest"}), find=sid=>s.call(`${sid}/log/watermark?node=&find=1`);
    for (const node of ["",MAC]) { const far=randomUUID(), text=talk(far,2); convs.push(far); await put(node,far,text); const r=await find(far); assert.deepEqual([r.node,r.bytes],[node,text.length]); const plain=await s.mark(far); assert.deepEqual([plain.node,plain.bytes],[undefined,0]); }
    await s.upload(talk(s.conv,2)); assert.equal((await find(s.conv)).node,GUEST);
    const theirs=randomUUID(); convs.push(theirs); await put(MAC,theirs,talk(theirs,2),OTHER); assert.equal((await find(theirs)).status,403);
  },
  "컴퓨터 이름이 없는 공유 주소는 그 대화가 있는 곳을 연다. 남의 사본이 더 커도 제 것을 열고, 볼 수 없는 사람에게는 열지 않는다":async()=>{
    const s=await session(), text=talk(s.conv,3), open=token=>fetch(`http://127.0.0.1:${server.address().port}/api/ui/v6/sessions/${s.conv}/log`,{headers:{authorization:"Bearer "+token}});
    await s.upload(text); await put(MAC,s.conv,talk(s.conv,9),OTHER); const r=await open("x"); assert.equal(r.status,200); assert.ok(Buffer.from(await r.arrayBuffer()).equals(text));
    const sub="agent-"+randomUUID().slice(0,8); convs.push(sub); await s.upload(talk(sub,2),{sid:sub,parent:s.conv}); assert.ok(JSON.stringify(await s.call(`${s.conv}/subagents`)).includes(sub));
    assert.equal((await s.call(`${s.conv}/resume`,{method:"POST"})).status,409,"이어 열기도 기록을 찾는다. 시험의 대화에는 폴더가 없어 거기서 멈춘다");
    await itemsPool.query("DELETE FROM session WHERE node_id=$1 AND session_id=$2",[MAC,s.conv]); await itemsPool.query("DELETE FROM session_log WHERE node_id=$1 AND session_id=$2",[MAC,s.conv]);
    const no=await open("other"); assert.ok(no.status===403 || no.status===404,String(no.status)); assert.ok(!(await no.text()).includes("부탁"));
  },
  "완전히 지운 대화는 어느 이름으로 지웠든 다시 받지 않는다":async()=>{
    for (const node of ["",GUEST]) {
      const s=await session(), text=talk(s.conv,3); await put(node,s.conv,text); await purgeSessionLog(node,s.conv,ME);
      assert.equal((await s.mark()).capture.enabled,false,"훅은 이 답을 보고 올리지 않는다");
      const r=await s.call(`${s.conv}/log?at=0&node=&harness=claude`,{method:"POST",body:text,headers:{"content-type":"application/octet-stream"}});
      assert.equal(r.status,410); assert.deepEqual(await s.logs(),[]);
    }
  },
  "훅이 이름을 밝혔으면 다른 이름의 묘비는 보지 않는다":async()=>{
    // 두 벌 가운데 낡은 벌만 지운 사람의 도는 세션은 계속 기록된다.
    const s=await session(), text=talk(s.conv,3); await put("",s.conv,text); await purgeSessionLog("",s.conv,ME);
    await s.upload(text,{node:MAC}); assert.deepEqual(await s.logs(),[[MAC,text.length]]);
  },
  "기록을 남기지 않는 세션은 어느 이름으로도 남기지 않는다":async()=>{
    const s=await session({readOnly:true}), text=talk(s.conv,2);
    assert.equal((await s.upload(text)).capture.enabled,false);
    assert.equal((await s.call(`${s.conv}/log?at=0&node=&harness=claude`,{method:"POST",body:text,headers:{"content-type":"application/octet-stream"}})).status,403);
    assert.deepEqual(await s.logs(),[]);
  },
};

let failed=0;
try {
  await itemsPool.query("INSERT INTO org_runtime_config(id) VALUES (1) ON CONFLICT DO NOTHING");
  for (const [name,run] of Object.entries(cases)) {
    try { await run(); console.log("ok  "+name); } catch (e) { failed++; console.error("FAIL "+name+"\n"+(e.stack??e)); }
  }
} finally {
  await new Promise(r=>setTimeout(r,2_500)); // 올린 뒤 2초에 도는 검색 색인이 지운 행을 다시 만들지 않게 기다린다
  for (const t of ["session_log_chunk","session_log","session_msg","session_msg_cursor","session_card","session","session_purged","session_project"]) await itemsPool.query(`DELETE FROM ${t} WHERE session_id = ANY($1::text[])`,[convs]);
  await itemsPool.query("DELETE FROM org_session_state WHERE id = ANY($1::text[])",[boxes]);
  server.close(); await itemsPool.end();
}
console.log(`${Object.keys(cases).length-failed}/${Object.keys(cases).length} 통과`);
process.exit(failed ? 1 : 0);
