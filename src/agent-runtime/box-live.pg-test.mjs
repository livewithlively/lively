// #6706. 고객 컴퓨터의 격리 실행(게스트)에서 도는 세션도 이동과 이어받기의 대상이다. 실제 Postgres를 쓴다.
import assert from "node:assert/strict";
if (!process.env.ITEMS_DATABASE_URL) throw Error("ITEMS_DATABASE_URL 필요");
const D=new URL("../../dist",import.meta.url).href, {itemsPool}=await import(D+"/db/client.js"), {boxRow}=await import(D+"/agent-runtime/box-live.js"), {trackedAt}=await import(D+"/agent-runtime/execution-watch.js"), {grantLease}=await import(D+"/agent-runtime/execution-lease.js"), P="blive-"+process.pid, sql=(s,a=[])=>itemsPool.query(s,a);
const clean=async()=>{ await sql("DELETE FROM org_execution_lease WHERE run_ref LIKE $1",["box-"+P+"%"]); await sql("DELETE FROM org_session_state WHERE owner=$1",[P]); await sql("DELETE FROM org_node WHERE owner_member=$1",[P]); };
let failed=0;
try {
  await clean(); const node=(id,guest)=>sql("INSERT INTO org_node(id,name,owner_member,guest) VALUES ($1,$1,$2,$3::jsonb)",[P+id,P,guest ? JSON.stringify(guest) : null]), box=async(n,id)=>{ await sql("INSERT INTO org_session_state(id,owner,harness,node_id) VALUES ($1,$2,'claude',$3)",[id,P,n && P+n]); return id; };
  await node("-pc"); await node("-guest",{state:"ready",base:P+"-pc"}); const [pc,guest,central]=[await box("-pc","box-"+P+"-1"),await box("-guest","box-"+P+"-2"),await box(null,"box-"+P+"-3")];
  assert.equal((await boxRow(pc))?.node_id,P+"-pc"); assert.equal((await boxRow(central))?.node_id,null); assert.equal((await boxRow(guest))?.node_id,P+"-guest"); console.log("ok 게스트의 세션도 이동과 이어받기의 대상이다");
  // 꺼진 컴퓨터의 세션에 건 말은 중앙이 이어받는 계기다. 쉬느라 꺼 둔 게스트는 그 자리를 켜서 되살려야 하므로 그 길로 보내지 않는다.
  const at=(state,ago=0)=>sql("UPDATE org_node SET guest=$2::jsonb WHERE id=$1",[P+"-guest",JSON.stringify({device:"a".repeat(16),os:"win32",state,reason:null,at:new Date(Date.now()-ago).toISOString()})]);
  for (const [s,n] of [[pc,"-pc"],[guest,"-guest"]]) await grantLease(itemsPool,{run:s,attempt:"a-"+s,place:{kind:"node",id:P+n}}); assert.deepEqual(await trackedAt(pc),{node:P+"-pc"});
  await at("idle"); assert.equal(await trackedAt(guest),null); await at("idle",10*60_000); assert.deepEqual(await trackedAt(guest),{node:P+"-guest"},"앱이 더는 알리지 않으면 꺼진 컴퓨터다"); await at("off"); assert.deepEqual(await trackedAt(guest),{node:P+"-guest"});
  await at("ready"); assert.deepEqual(await trackedAt(guest),{node:P+"-guest"},"켜져 있다는데 닿지 않으면 끊긴 것이다"); console.log("ok 쉬느라 꺼 둔 게스트의 세션에 건 말은 중앙이 가져가지 않는다");
} catch (e) { failed++; console.error("not ok",e); } finally { await clean(); await itemsPool.end(); }
process.exit(failed ? 1 : 0);
