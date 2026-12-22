// #6706. 고객 컴퓨터의 격리 실행(게스트)에서 도는 세션은 이동과 이어받기의 대상이 아니다. 대상으로 읽으면 연결이 끊길 때 임대 때문에 멈추기만 한다. 실제 Postgres를 쓴다.
import assert from "node:assert/strict";
if (!process.env.ITEMS_DATABASE_URL) throw Error("ITEMS_DATABASE_URL 필요");
const D=new URL("../../dist",import.meta.url).href, {itemsPool}=await import(D+"/db/client.js"), {boxRow,boxes}=await import(D+"/agent-runtime/box-live.js"), P="blive-"+process.pid, sql=(s,a=[])=>itemsPool.query(s,a);
const clean=async()=>{ await sql("DELETE FROM org_session_state WHERE owner=$1",[P]); await sql("DELETE FROM org_node WHERE owner_member=$1",[P]); };
let failed=0;
try {
  await clean(); const node=(id,guest)=>sql("INSERT INTO org_node(id,name,owner_member,guest) VALUES ($1,$1,$2,$3::jsonb)",[P+id,P,guest ? JSON.stringify(guest) : null]), box=async(n,id)=>{ await sql("INSERT INTO org_session_state(id,owner,harness,node_id) VALUES ($1,$2,'claude',$3)",[id,P,n && P+n]); return id; };
  await node("-pc"); await node("-guest",{state:"ready",base:P+"-pc"}); const [pc,guest,central]=[await box("-pc","box-"+P+"-1"),await box("-guest","box-"+P+"-2"),await box(null,"box-"+P+"-3")];
  assert.equal((await boxRow(pc))?.node_id,P+"-pc"); assert.equal((await boxRow(central))?.node_id,null); assert.equal(await boxRow(guest),null); assert.equal(await boxes.resolve(guest),null); console.log("ok 게스트의 세션은 이동과 이어받기의 대상이 아니다");
} catch (e) { failed++; console.error("not ok",e); } finally { await clean(); await itemsPool.end(); }
process.exit(failed ? 1 : 0);
