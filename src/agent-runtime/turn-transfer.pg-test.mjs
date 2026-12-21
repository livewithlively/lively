// #6686. 장부와 실행권, 전송 중복 검사를 실제 저장소에서 검증한다.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { itemsPool } from "../../dist/db/client.js";
import { captureTurnCheckpoint } from "../../dist/agent-runtime/transfer-checkpoint.js";
import { sha256 } from "../../dist/agent-runtime/transfer-artifacts.js";
import { currentWorkspaceId } from "../../dist/agent-runtime/ports.js";
import { finishTransferSource, pendingTransfers, transferJournal, transferFor, attemptCanWrite, claimTransferEffect, finishTransferEffect } from "../../dist/agent-runtime/turn-transfer-store.js";

if (!process.env.ITEMS_DATABASE_URL) throw Error("ITEMS_DATABASE_URL 필요");
const run = "box-pgt-"+randomUUID();
const ws = currentWorkspaceId();
const from = {workspace:ws,conversation:run,run,attempt:run,place:{kind:"central"},identity:"pgt-transfer",account:"own",audience:"private",harness:"claude"};
const to={...from,attempt:randomUUID(),place:{kind:"node",id:"pc"}};
const seat={id:randomUUID(),attempt:to.attempt,place:to.place,expiresAt:Date.now()+120000};
const reserved={id:randomUUID(),from,to,seat,stage:"reserved",created:Date.now(),request:{reason:"test",remaining:"finish",tools:[]}};
const checkpoint={id:randomUUID(),attempt:from.attempt,transcript:"history",files:"v1",approvals:"approval",tools:"record",inputSeq:1,unknownWrites:0,runningJobs:0,conflicted:false};
const conversation=randomUUID();
const transcript=Buffer.from(["user","assistant"].map(type=>JSON.stringify({sessionId:conversation,type,message:{content:type}})).join("\n")+"\n");
const receipt={session:run,transcript:{bytes:transcript.length,sha256:sha256(transcript)},files:{project:null,digest:sha256("files")},
  runningJobs:0,unknownWrites:0,conflicted:false};
async function append(node) {
  await itemsPool.query("INSERT INTO session(node_id,session_id,owner,harness) VALUES ($1,$2,$3,$4)",[node,conversation,from.identity,from.harness]);
  await itemsPool.query("INSERT INTO session_log(node_id,session_id,bytes) VALUES ($1,$2,$3)",[node,conversation,transcript.length]);
  await itemsPool.query("INSERT INTO session_log_chunk(node_id,session_id,at_offset,data) VALUES ($1,$2,0,$3)",[node,conversation,transcript]);
}
const book=transferJournal();
try {
  await itemsPool.query("INSERT INTO org_session_state(id,owner,harness,claude_session_id) VALUES ($1,$2,$3,$4)",[run,from.identity,from.harness,conversation]);
  await append("");
  assert.equal(await attemptCanWrite({...from,workspace:"other"}),false);
  assert.equal(await attemptCanWrite({...from,identity:"other"}),false);
  assert.equal(await attemptCanWrite(to),false);
  assert.equal(await attemptCanWrite({...from,attempt:"box-other"}),false);
  const abandoned={...reserved,id:randomUUID(),to:{...to,attempt:"unused"},seat:{...seat,attempt:"unused"}};
  assert.equal(await book.insert(abandoned),true);
  assert.equal(await book.replace(abandoned,{...abandoned,stage:"aborted"}),true);
  assert.equal(await attemptCanWrite(from),true);
  const incomplete={...reserved,id:randomUUID(),to:{...to,attempt:"incomplete"},seat:{...seat,id:randomUUID(),attempt:"incomplete"}};
  assert.equal(await book.insert(incomplete),true);
  const failRelease={release:async()=>{throw Error("unreachable");}};
  assert.equal(await finishTransferSource({...from,identity:"someone"},incomplete,failRelease),"retry");
  assert.equal(await finishTransferSource(from,incomplete,failRelease),"source");
  assert.equal(await attemptCanWrite(from),true);
  assert.equal((await pendingTransfers()).some(m=>m.id===incomplete.id && m.releasePending),true);
  assert.equal(await book.replace(incomplete,{...incomplete,stage:"fenced",checkpoint}),false);
  let recovered=0;
  const cleanup={release:async()=>{recovered++;}};
  assert.equal(await finishTransferSource(from,incomplete,cleanup),"source");
  assert.equal(recovered,1);
  assert.equal((await pendingTransfers()).some(m=>m.id===incomplete.id),false);
  assert.equal(await book.insert(reserved),true);
  assert.equal(await book.insert({...reserved,id:randomUUID()}),false);
  assert.equal(await book.replace(reserved,{...reserved,stage:"fenced",checkpoint}),false,"장부는 검증할 수 없는 문자열을 받지 않는다");
  const beforeEffect=await captureTurnCheckpoint(reserved,receipt);
  assert.ok(beforeEffect);
  assert.equal(await claimTransferEffect(from,1),"claimed");
  assert.equal(await claimTransferEffect(from,1),"uncertain");
  assert.equal(await book.replace(reserved,{...reserved,stage:"fenced",checkpoint:beforeEffect}),false);
  assert.equal(await finishTransferEffect(from,1),true);
  assert.equal(await book.replace(reserved,{...reserved,stage:"fenced",checkpoint:beforeEffect}),false,"동작 기록이 바뀌었다");
  const fenced={...reserved,stage:"fenced",checkpoint:await captureTurnCheckpoint(reserved,receipt)};
  assert.ok(fenced.checkpoint);
  assert.equal(await book.replace(reserved,fenced),true);
  assert.equal(await finishTransferSource(from,reserved,cleanup),"moved");
  assert.equal(recovered,1);
  assert.equal(await transferJournal().replace(reserved,fenced),false);
  assert.equal(await attemptCanWrite(from),false);
  assert.equal(await attemptCanWrite(to),false);
  assert.equal(await claimTransferEffect(from,2),"blocked");
  const stopped = {...fenced,stage:"stopped"}, starting={...fenced,stage:"starting"}, running={...fenced,stage:"running"};
  assert.equal(await book.replace(fenced,running),false);
  assert.equal(await book.replace(fenced,stopped),true);
  assert.equal(await book.replace(stopped,starting),true);
  assert.equal(await book.replace(starting,running),true);
  assert.deepEqual(await transferFor(to),running);
  assert.equal(await attemptCanWrite(from),false);
  assert.equal(await attemptCanWrite(to),true);
  assert.equal(await claimTransferEffect(to,1),"done");
  assert.equal(await claimTransferEffect(to,2),"claimed");
  assert.equal(await finishTransferEffect(from,2),false);
  assert.equal(await finishTransferEffect(to,2),true);
  const next={...from,attempt:randomUUID()};
  await itemsPool.query("UPDATE org_session_state SET node_id='pc' WHERE id=$1",[run]);
  const second={...reserved,id:randomUUID(),from:to,to:next,seat:{...seat,id:randomUUID(),attempt:next.attempt,place:next.place}};
  await append("pc");
  assert.equal(await book.insert(second),true);
  const secondFence={...second,stage:"fenced",checkpoint:await captureTurnCheckpoint(second,receipt)};
  assert.ok(secondFence.checkpoint);
  assert.equal(await book.replace(second,secondFence),true);
  const secondStopped={...secondFence,stage:"stopped"};
  assert.equal(await book.replace(secondFence,secondStopped),true);
  assert.equal(await book.replace(secondStopped,{...secondStopped,stage:"aborted"}),true);
  assert.equal(await attemptCanWrite(to),false);
  assert.equal(await attemptCanWrite(from),false);
  assert.equal(await attemptCanWrite(next),false);
  assert.deepEqual(await transferFor(from),running);
  console.log("ok 이동 장부, 이전 실행 차단, 미확인 동작 보존");
} finally {
  try {
    await itemsPool.query("DELETE FROM org_execution_effect WHERE run_ref=$1",[run]);
    await itemsPool.query("DELETE FROM org_execution_transfer WHERE run_ref=$1",[run]);
    await itemsPool.query("DELETE FROM org_session_state WHERE id=$1",[run]);
    for (const table of ["session_log_chunk","session_log","session"]) await itemsPool.query(`DELETE FROM ${table} WHERE session_id=$1`,[conversation]);
  } finally { await itemsPool.end(); }
}
