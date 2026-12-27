// #6706. 중앙에 둔 원문을 조각째 읽어 확인하는 것. 실제 DB의 조각(압축한 것과 그대로 둔 것)을 쓴다.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { itemsPool, q } from "../../dist/db/client.js";
import { readTalk, talkAt } from "../../dist/agent-runtime/talk-log.js";
import { sha256 } from "../../dist/agent-runtime/transfer-artifacts.js";
import { appendSessionLog } from "../../dist/v6/session-log-store.js";

if (!process.env.ITEMS_DATABASE_URL) throw Error("ITEMS_DATABASE_URL 필요");
const node="pgt-talk", made=[];
const line=(conv,type,content)=>Buffer.from(JSON.stringify({type,sessionId:conv,message:{content}})+"\n");
const turn=(conv,ask,say)=>Buffer.concat([line(conv,"user",ask),line(conv,"assistant",[{type:"text",text:say}])]);
// 압축되지 않는 글. 조각이 실제로 여러 MB로 저장된다.
const noise=n=>randomBytes(Math.ceil(n*3/4)).toString("base64").slice(0,n);

async function log(first) {
  const conv=randomUUID(), read=[]; let raw=Buffer.alloc(0); made.push(conv);
  const add=async (data,sizes=[])=>{ for (let at=0,i=0;at<data.length;i++) { const part=data.subarray(at,at+(sizes[i]??data.length)); const r=await appendSessionLog({nodeId:node,sessionId:conv,atOffset:raw.length,data:part,harness:"claude",owner:"pgt-talk"}); assert.ok(r.ok); raw=Buffer.concat([raw,part]); at+=part.length; } };
  await add(first(conv),[700,20,1_500_000,3_000_000,3_000_000]);
  // 원문을 실제로 읽어 온 자리만 적는다.
  const db={query:async (s,p)=>{ const r=await itemsPool.query(s,p); if (/at_offset,data/.test(s)) read.push(...r.rows.map(x=>Number(x.at_offset))); return r; }};
  return {conv,read,add,raw:()=>raw,at:()=>raw.length,look:(want=raw.length)=>readTalk(db,node,conv,"claude",want)};
}
const long=conv=>Buffer.concat([turn(conv,"처음","답"),line(conv,"user","길게"),line(conv,"assistant",[{type:"text",text:noise(9_000_000)}])]);
const cases={
  "여러 조각으로 나뉜 원문의 지문과 턴의 끝이 통째로 본 것과 같고, 다시 볼 때는 덧붙은 조각만 읽는다":async()=>{
    const w=await log(long), one=await w.look(); assert.equal(one.sha256,sha256(w.raw())); one.turn.end(); assert.ok(w.read.length>=5 && w.read[0]===0);
    w.read.length=0; assert.equal((await w.look()).sha256,one.sha256); assert.deepEqual(w.read,[],"달라진 것이 없으면 읽지 않는다");
    const had=w.at(); await w.add(line(w.conv,"user","더")); const open=await w.look(); assert.throws(()=>open.turn.end(),"답이 아직 없다"); assert.deepEqual(w.read,[had]);
    w.read.length=0; const next=w.at(); await w.add(line(w.conv,"assistant",[{type:"text",text:"더 했다"}])); const two=await w.look(); assert.equal(two.sha256,sha256(w.raw())); two.turn.end(); assert.deepEqual(w.read,[next]);
  },
  "확정한 길이가 조각 가운데이면 거기까지만 보고, 다시 볼 때는 그 조각부터 읽는다":async()=>{
    const w=await log(conv=>turn(conv,"처음","답")), sure=w.at(); await w.add(Buffer.concat([turn(w.conv,"둘째","답"),line(w.conv,"user","끊긴 턴")]));
    const want=sure+turn(w.conv,"둘째","답").length;
    for (const first of [true,false]) { w.read.length=0; const r=await w.look(want); assert.equal(r.sha256,sha256(w.raw().subarray(0,want))); r.turn.end(); assert.deepEqual(w.read.includes(0),first); }
    assert.equal(await w.look(w.at()+1),null,"그만큼 저장돼 있지 않다");
  },
  "앞부분이 같은 길이의 다른 글로 바뀌면 앞서 본 것을 쓰지 않는다":async()=>{
    const w=await log(conv=>turn(conv,"가나다","답")), was=await w.look(), other=turn(w.conv,"라마바","답"); assert.equal(other.length,w.at());
    for (const t of ["session_log_chunk","session_log"]) await itemsPool.query(`DELETE FROM ${t} WHERE node_id=$1 AND session_id=$2`,[node,w.conv]);
    await appendSessionLog({nodeId:node,sessionId:w.conv,atOffset:0,data:other,harness:"claude",owner:"pgt-talk"});
    const now=await w.look(other.length); assert.equal(now.sha256,sha256(other)); assert.notEqual(now.sha256,was.sha256);
  },
  "가운데 조각이 없거나 깨졌으면 확인하지 못한 것이다":async()=>{
    const w=await log(long), rows=await q(itemsPool,"SELECT at_offset,codec FROM session_log_chunk WHERE node_id=$1 AND session_id=$2 ORDER BY at_offset",[node,w.conv]), packed=rows.filter(r=>r.codec==="zstd").at(-1);
    assert.ok(packed && rows.some(r=>r.codec===null),"압축한 조각과 그대로 둔 조각이 함께 있다");
    await itemsPool.query("UPDATE session_log_chunk SET data='\\x00' WHERE node_id=$1 AND session_id=$2 AND at_offset=$3",[node,w.conv,packed.at_offset]); assert.equal(await w.look(),null);
    await itemsPool.query("DELETE FROM session_log_chunk WHERE node_id=$1 AND session_id=$2 AND at_offset=$3",[node,w.conv,rows[1].at_offset]); assert.equal(await w.look(),null);
  },
  "확정한 원문은 필요한 만큼만 읽고, 확정한 길이를 넘겨 읽지 않는다":async()=>{
    const w=await log(conv=>turn(conv,"처음","답")), want={bytes:w.at(),sha256:sha256(w.raw())}; await w.add(line(w.conv,"user","끊긴 턴"));
    const talk=talkAt(node,w.conv,want); assert.deepEqual(await talk.read(3,20),w.raw().subarray(3,20)); assert.deepEqual(await talk.read(5,1e9),w.raw().subarray(5,want.bytes)); assert.equal((await talk.read(want.bytes,1e9)).length,0);
  },
};
let failed=0;
try {
  for (const [name,run] of Object.entries(cases)) try { await run(); console.log("ok "+name); } catch (e) { failed++; console.error("not ok "+name+"\n",e); }
} finally {
  for (const t of ["session_log_chunk","session_log","session"]) await itemsPool.query(`DELETE FROM ${t} WHERE session_id=ANY($1)`,[made]);
  await itemsPool.end();
}
if (failed) process.exitCode=1;
