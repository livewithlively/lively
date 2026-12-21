// #6686. 장부와 실행권, 전송 중복 검사를 실제 저장소에서 검증한다.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { itemsPool } from "../../dist/db/client.js";
import { currentWorkspaceId } from "../../dist/agent-runtime/ports.js";
import { transferJournal, transferFor, attemptCanWrite, claimTransferEffect, finishTransferEffect } from "../../dist/agent-runtime/turn-transfer-store.js";

if (!process.env.ITEMS_DATABASE_URL) throw Error("ITEMS_DATABASE_URL 필요");
const run = "box-pgt-"+randomUUID();
const ws = currentWorkspaceId();
const from = {workspace:ws,conversation:run,run,attempt:run,place:{kind:"central"},identity:"pgt-transfer",account:"own",audience:"private",harness:"claude"};
const to={...from,attempt:randomUUID(),place:{kind:"node",id:"pc"}};
const seat={id:randomUUID(),attempt:to.attempt,place:to.place,expiresAt:Date.now()+120000};
const reserved={id:randomUUID(),from,to,seat,stage:"reserved",created:Date.now(),request:{reason:"test",remaining:"finish",tools:[]}};
const checkpoint={id:randomUUID(),attempt:from.attempt,transcript:"history",files:"v1",approvals:"approval",tools:"record",inputSeq:1,unknownWrites:0,runningJobs:0,conflicted:false};
const fenced={...reserved,stage:"fenced",checkpoint};
const book=transferJournal();
try {
  await itemsPool.query("INSERT INTO org_session_state(id,owner,harness) VALUES ($1,$2,$3)",[run,from.identity,from.harness]);
  assert.equal(await attemptCanWrite({...from,workspace:"other"}),false);
  assert.equal(await attemptCanWrite({...from,identity:"other"}),false);
  assert.equal(await attemptCanWrite(to),false);
  assert.equal(await attemptCanWrite({...from,attempt:"box-other"}),false);
  const abandoned={...reserved,id:randomUUID(),to:{...to,attempt:"unused"},seat:{...seat,attempt:"unused"}};
  assert.equal(await book.insert(abandoned),true);
  assert.equal(await book.replace(abandoned,{...abandoned,stage:"aborted"}),true);
  assert.equal(await attemptCanWrite(from),true);
  assert.equal(await book.insert(reserved),true);
  assert.equal(await book.insert({...reserved,id:randomUUID()}),false);
  assert.equal(await claimTransferEffect(from,1),"claimed");
  assert.equal(await claimTransferEffect(from,1),"uncertain");
  assert.equal(await book.replace(reserved,fenced),false);
  assert.equal(await finishTransferEffect(from,1),true);
  assert.equal(await book.replace(reserved,fenced),true);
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
  const secondFence={...second,stage:"fenced",checkpoint:{...checkpoint,attempt:to.attempt}};
  assert.equal(await book.insert(second),true);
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
  } finally { await itemsPool.end(); }
}
