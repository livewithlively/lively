// #6704. 세션 행을 읽는 길. 대화를 시작하기 전의 세션과 대화 번호가 노드 표에만 남은 세션은 다른 길을 지난다. 실제 표로 본다.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { itemsPool } from "../../dist/db/client.js";
import { boxRow } from "../../dist/agent-runtime/box-live.js";
import { setNodeSessionMap } from "../../dist/sessions/session-state.js";

if (!process.env.ITEMS_DATABASE_URL) throw Error("ITEMS_DATABASE_URL 필요");
const id="box-live-"+randomUUID().slice(0,8), conv=randomUUID();
try {
  await itemsPool.query(`INSERT INTO org_session_state(id,owner,harness,label,dir,root_key,subpath) VALUES($1,'kim','claude','시험','/w','shared','project/1')`,[id]);
  const fresh=await boxRow(id);
  assert.equal(fresh.conversation,null); assert.equal(fresh.node_id,null);
  console.log("ok 대화를 시작하지 않은 세션도 읽힌다");
  await setNodeSessionMap(id,"pc-1",conv,"kim",null);
  assert.equal((await boxRow(id)).conversation,conv);
  console.log("ok 대화 번호가 노드 표에만 있으면 그 번호를 쓴다");
  assert.equal(await boxRow("box-live-none"),null);
} finally {
  for (const [t,k] of [["org_node_session_map","box_id"],["org_session_conv","box_id"],["org_session_state","id"]]) await itemsPool.query(`DELETE FROM ${t} WHERE ${k}=$1`,[id]).catch(()=>undefined);
  await itemsPool.end();
}
process.exit(0);
