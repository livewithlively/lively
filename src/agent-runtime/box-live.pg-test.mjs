// #6704. 세션 행을 읽는 길. 대화를 시작하기 전의 세션과 대화 번호가 노드 표에만 남은 세션은 다른 길을 지난다. 실제 표로 본다.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

if (!process.env.ITEMS_DATABASE_URL) throw Error("ITEMS_DATABASE_URL 필요");
// 이 컴퓨터의 tmux에 묻지 않는다. 설치되지 않았거나 다른 서버가 남아 있으면 «끝났는지 모른다»가 답이 된다. 환경은 불러올 때 읽으므로 먼저 정한다.
const bin=mkdtempSync(join(tmpdir(),"box-live-")); writeFileSync(join(bin,"tmux"),"#!/bin/sh\necho \"can't find session\" >&2\nexit 1\n",{mode:0o755});
delete process.env.TMUX; Object.assign(process.env,{PATH:bin+":"+process.env.PATH,TMUX_TMPDIR:bin});
const { itemsPool }=await import("../../dist/db/client.js");
const { boxRow }=await import("../../dist/agent-runtime/box-live.js");
const { leaving, restoreGate }=await import("../../dist/agent-runtime/execution-watch.js");
const { filesPlaced, forgetOldFiles }=await import("../../dist/agent-runtime/transfer-files.js");
const { purgeSessionLog }=await import("../../dist/v6/session-log-store.js");
const { setNodeSessionMap }=await import("../../dist/sessions/session-state.js");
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

  const drop=()=>itemsPool.query("DELETE FROM org_execution_transfer WHERE run_ref=$1",[id]);
  const set=async(stage,note)=>{ await drop(); await itemsPool.query(`INSERT INTO org_execution_transfer(move_id,run_ref,from_attempt,to_attempt,stage,payload,note) VALUES ($1,$1,'a','b',$2,'{"from":{"place":{"kind":"central"}}}',$3)`,[id,stage,note]); };
  assert.deepEqual([await restoreGate(id,0),await leaving([id])],["go",[]]);
  await set("reserved",{}); assert.deepEqual([await restoreGate(id,0),await leaving([id,"box-live-none"])],["go",[id]],"턴을 기다리는 동안은 원래 자리에서 다시 열 수 있다");
  await set("reserved",{sealed:true}); assert.equal(await restoreGate(id,0),"moving","재기 시작한 뒤에는 열지 않는다");
  await set("fenced",null); assert.equal(await restoreGate(id,0),"moving"); await set("aborted",{sealed:true}); assert.deepEqual([await restoreGate(id,0),await leaving([id])],["go",[]]);
  await set("running",null); assert.equal(await restoreGate(id,25_000),"go","도착한 자리에 물어 이미 끝났다고 하면 다시 연다");
  console.log("ok 떠날 자리를 재는 동안에는 되살리지 않고, 옮기기로 한 세션을 알려 준다");

  await drop();
  const add=async(run,days)=>Number((await itemsPool.query(`INSERT INTO org_execution_files(run_ref,attempt,digest,manifest,created_at) VALUES ($1,'a','d','{}',now()-make_interval(days=>$2)) RETURNING id`,[run,days])).rows[0].id);
  const left=async()=>(await itemsPool.query("SELECT run_ref,id FROM org_execution_files WHERE run_ref LIKE $1 ORDER BY id",[id+"%"])).rows.map(r=>Number(r.id));
  const [live,old,base,recent]=[await add(id,30),await add(id+"-gone",30),await add(id+"-gone",30),await add(id+"-gone",3)];
  await itemsPool.query("UPDATE org_execution_files SET folder=$1,root='central',said=jsonb_build_object('seen',jsonb_build_object('',jsonb_build_object('central',id)),'open','[]'::jsonb) WHERE id=$2",["project/"+id,base]);
  await filesPlaced({folder:"project/"+id,place:"central",files:base}); await forgetOldFiles(); assert.deepEqual(await left(),[live,base,recent],"도는 세션, 폴더의 기준, 최근 것은 남는다"); assert.ok(old);
  console.log("ok 끝난 지 오래된 세션의 파일 판만 지운다");
  await purgeSessionLog("pc-1",conv,"kim"); assert.deepEqual(await left(),[base,recent],"대화를 완전히 지우면 곁 파일의 사본도 지운다");
  console.log("ok 대화를 완전히 지우면 옮기며 둔 사본도 지운다");
  // 새 서버가 먼저 뜨고 이관이 뒤따르는 배포에서는 잠깐 이 표들이 없다. 그동안에도 대화는 지워져야 한다. 이름만 잠깐 바꿨다가 되돌린다.
  const swap=(from,to)=>itemsPool.query(`ALTER TABLE org_execution_files${from} RENAME TO org_execution_files${to}`);
  await swap("","_pgt"); try { await purgeSessionLog("pc-1",conv+"-2","kim"); } finally { await swap("_pgt",""); }
  console.log("ok 이관이 끝나기 전에도 대화를 완전히 지울 수 있다");
} finally {
  await itemsPool.query("DELETE FROM org_execution_folder WHERE folder=$1",["project/"+id]); await itemsPool.query("DELETE FROM org_execution_files WHERE run_ref LIKE $1",[id+"%"]); await itemsPool.query("DELETE FROM session_purged WHERE session_id=ANY($1)",[[conv,conv+"-2"]]);
  for (const [t,k] of [["org_node_session_map","box_id"],["org_session_conv","box_id"],["org_session_state","id"],["org_execution_transfer","run_ref"]]) await itemsPool.query(`DELETE FROM ${t} WHERE ${k}=$1`,[id]).catch(()=>undefined);
  await itemsPool.end(); rmSync(bin,{recursive:true,force:true});
}
process.exit(0);
