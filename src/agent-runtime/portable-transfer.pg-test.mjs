// #6686. 실행 기기의 상태만 가정한다. 원본 파일, 압축 묶음, 대기열, 실행·이동 장부는 실제로 쓴다.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync, gunzipSync, zstdCompressSync } from "node:zlib";
import { itemsPool, one } from "../../dist/db/client.js";
import { resolveAsk } from "../../dist/asks/store.js";
import { approvalAnswerText } from "../../dist/agent-runtime/plan.js";
import * as st from "../../dist/agent-runtime/store.js";
import { currentWorkspaceId } from "../../dist/agent-runtime/ports.js";
import { bindPortableTransferBackend, measureTurnReceipt, portableTransferBackend } from "../../dist/agent-runtime/portable-transfer.js";
import { projectRevision, versionOf } from "../../dist/agent-runtime/transfer-artifacts.js";
import { attemptCanWrite, transferJournal } from "../../dist/agent-runtime/turn-transfer-store.js";
import { recoverTransfers, requestTransfer, transferAtBoundary, transferEnabled } from "../../dist/agent-runtime/transfer-control.js";

if (!process.env.ITEMS_DATABASE_URL) throw Error("ITEMS_DATABASE_URL 필요");
const sql=(s,p=[])=>itemsPool.query(s,p);
const idOf=async(s,p=[])=>Number((await one(itemsPool,s+" RETURNING id",p)).id);
const work=await mkdtemp(join(tmpdir(),"turn-transfer-"));
const root=join(work,"source"), target=join(work,"target"), transcriptPath=join(work,"session.jsonl");
const workspace=currentWorkspaceId(), box="box-"+randomUUID(), conversation=randomUUID(), ask=randomUUID();
const account={kind:"workspace_key",provider:"anthropic"};
const audience={scope:"person",memberId:"pgt-human",placeKey:"pgt",hasExternal:false};
const identity={kind:"agent",memberId:"pgt-agent"};
const source={workspace,conversation:box,run:box,attempt:box,place:{kind:"central"},identity:"pgt-human",
  account:"own",audience:"private",harness:"claude"};
const request={destination:{kind:"node",id:"pgt-test"},reason:"동일 환경 시험",remaining:"남은 일",tools:[]};
const log=Buffer.from([
  {type:"user",message:{content:"대화 시작"}},
  {type:"assistant",message:{content:[{type:"tool_use",id:"tool1",name:"read",input:{}}]}},
  {type:"user",message:{content:[{type:"tool_result",tool_use_id:"tool1",content:"도구 결과"}]}},
  {type:"assistant",message:{content:[{type:"text",text:"마지막 답"}]}},
].map(row=>JSON.stringify({...row,sessionId:conversation})).join("\n")+"\n");

const book=transferJournal();
const histories=[];
let cid,rid,sid,jid,job,session=box,from=source;
let project=197,starts=0,stops=0,stopChangesFiles=false;
const driver=()=>({
  now:Date.now, resolve:async id=>id===session?from:null, current:async a=>a.run===from.run?"active":"unknown",
  allowed:async(a,b)=>a.run===from.run&&b.identity===from.identity,
  relayAvailable:async()=>false,resizeAvailable:async()=>false,
  seats:async()=>[{workspace,place:request.destination,os:"linux",tools:[],harnesses:["claude"],online:true,
    isolated:true,availableCpus:2,availableMb:512}],
  reserve:async a=>({id:randomUUID(),attempt:a.attempt,expiresAt:Date.now()+120000,place:a.place}),
  valid:async()=>true,release:async()=>{},
  boundary:async()=>measureTurnReceipt({session,project,root,transcriptPath,runningJobs:0,unknownWrites:0,conflicted:false}),
  destinationFiles:async()=>({project,digest:await projectRevision(target)}),
  stop:async()=>{
    stops++;
    if (stopChangesFiles) await writeFile(join(target,"artifact.txt"),"stale");
    return "gone";
  },
  status:async()=>"gone",
  resume:async(m,turn)=>{
    starts++;
    assert.equal(turn.conversation,conversation);
    assert.deepEqual(turn.transcript,log);
    // 기동이 읽을 테스트 파일도 원본과 바이트 단위로 대조한다.
    const path=join(work,m.to.attempt+".jsonl");
    await writeFile(path,turn.transcript,{flag:"wx",mode:0o600});
    assert.deepEqual(await readFile(path),log);
    histories.push(turn);
    return "running";
  }
});
const bind=()=>bindPortableTransferBackend(ws=>ws===workspace?driver():null);
try {
  await mkdir(root); await mkdir(target);
  await writeFile(join(root,"artifact.txt"),"ready");
  await writeFile(join(target,"artifact.txt"),"ready");
  await writeFile(transcriptPath,log);
  await sql("INSERT INTO org_session_state(id,owner,harness,claude_session_id,project_id) VALUES ($1,$2,$3,$4,$5)",
    [box,from.identity,from.harness,conversation,project]);
  await sql("INSERT INTO session(node_id,session_id,owner,harness) VALUES ('',$1,$2,$3)",[conversation,from.identity,from.harness]);
  await sql("INSERT INTO session_log(node_id,session_id,bytes) VALUES ('',$1,$2)",[conversation,log.length]);
  const cut=107,tail=log.subarray(cut);
  await sql("INSERT INTO session_log_chunk(node_id,session_id,at_offset,data) VALUES ('',$1,0,$2)",[conversation,log.subarray(0,cut)]);
  const input=await idOf("INSERT INTO org_session_outbox(session_id,seq,text) VALUES ($1,1,'추가 입력')",[box]);
  await sql("INSERT INTO org_session_ask(id,member_id,session_id,kind,payload) VALUES ($1,$2,$3,'choice',$4)",[ask,from.identity,box,{label:"비공개 선택지"}]);
  assert.equal(transferEnabled(),false);
  bind();
  const plan=await requestTransfer(box,undefined,from.identity,request);
  assert.equal(plan.status,"reserved");
  const reserved=await book.load(plan.plan);
  const backend=portableTransferBackend(driver());
  const capture=()=>backend.checkpoint(from,reserved);
  assert.equal(await capture(),null,"부분 저장");
  await sql("INSERT INTO session_log_chunk(node_id,session_id,at_offset,data,raw_len,codec) VALUES ('',$1,$2,$3,$4,'zstd')",
    [conversation,cut+1,zstdCompressSync(tail),tail.length]);
  assert.equal(await capture(),null,"오프셋 누락");
  await sql("UPDATE session_log_chunk SET at_offset=$2 WHERE session_id=$1 AND at_offset>0",[conversation,cut]);
  await writeFile(transcriptPath,Buffer.concat([log,log]));
  assert.equal(await capture(),null,"중앙에 올라오지 않은 뒷부분");
  await writeFile(transcriptPath,log);
  await writeFile(join(target,"artifact.txt"),"stale");
  assert.equal(await capture(),null,"다른 파일 판으로 인계 금지");
  await writeFile(join(target,"artifact.txt"),"ready");
  await sql("UPDATE session SET owner='other' WHERE session_id=$1",[conversation]);
  assert.equal(await capture(),null,"타인 대화");
  await sql("UPDATE session SET owner=$2 WHERE session_id=$1",[conversation,from.identity]);
  const proof=await capture();
  assert.ok(proof); assert.deepEqual(proof,await capture(),"같은 판의 중복 준비");
  assert.equal(await backend.checkpoint({...from,identity:"foreign"},reserved),null);
  const fence=checkpoint=>book.replace(reserved,{...reserved,stage:"fenced",checkpoint});
  assert.equal(await fence({...proof,seal:{...proof.seal,v:2}}),false);
  await sql("UPDATE org_session_outbox SET text='경합 중 수정' WHERE id=$1",[input]);
  assert.equal(await fence(proof),false,"입력 변경과 인계 경합");
  await sql("UPDATE org_session_outbox SET status='sending' WHERE id=$1",[input]);
  assert.equal(await capture(),null,"미확인 전송");
  await sql("UPDATE org_session_outbox SET status='queued' WHERE id=$1",[input]);
  assert.equal(await attemptCanWrite(from),true);
  stopChangesFiles=true;
  assert.equal(await transferAtBoundary({session:box}),true);
  const blocked=await book.load(plan.plan);
  assert.equal(blocked.stage,"starting");
  assert.equal(starts,0); assert.equal(stops,1);
  assert.equal(await attemptCanWrite(from),false);
  assert.doesNotMatch(JSON.stringify(blocked),/비공개 선택지|마지막 답|도구 결과|경합 중 수정|artifact[.]txt|session[.]jsonl/);
  await writeFile(join(target,"artifact.txt"),"ready");
  const racing=driver();
  let sawAnswer=false;
  racing.allowed=async()=>{
    assert.equal(await resolveAsk("other",ask,"done",{selected:"bad"}),null);
    assert.ok(await resolveAsk(from.identity,ask,"done",{selected:"yes"}));
    return true;
  };
  racing.resume=async(_move,turn)=>{
    assert.deepEqual(turn.openWaitIds,[]);
    sawAnswer=true;
    return "refused"; // 기기 장애 후에도 중앙의 답은 그대로 남는다.
  };
  assert.equal(await portableTransferBackend(racing).start(blocked,blocked.checkpoint),"refused");
  assert.ok(sawAnswer,"권한 조회 중 정식 답변이 들어와도 재개 단계에 도달한다");
  const restart=async()=>{bindPortableTransferBackend(()=>null); bind(); await recoverTransfers();};
  assert.equal(await resolveAsk(from.identity,ask,"dismissed",null),null,"결정을 덮을 수 없다");
  await sql("UPDATE session_log_chunk SET data=$2 WHERE session_id=$1 AND at_offset=0",[conversation,Buffer.alloc(cut,32)]);
  await restart(); assert.equal(starts,0,"같은 길이의 변조");
  await sql("UPDATE session_log_chunk SET data=$2 WHERE session_id=$1 AND at_offset=0",[conversation,log.subarray(0,cut)]);
  await sql("INSERT INTO org_session_outbox(session_id,seq,text) VALUES ($1,2,'확정 이후 새 입력')",[box]);
  await restart();
  assert.equal((await book.load(plan.plan)).stage,"running");
  assert.equal(starts,1); assert.equal(stops,1);
  assert.deepEqual(histories[0].pendingInputIds,[input]);
  assert.equal(histories[0].inputSeq,input);
  assert.deepEqual(histories[0].openWaitIds,[]);
  assert.deepEqual(await one(itemsPool,"SELECT status,result FROM org_session_ask WHERE id=$1 AND member_id=$2",[ask,from.identity]),
    {status:"done",result:{selected:"yes"}});
  await restart(); assert.equal(starts,1);
  assert.equal(await backend.start(blocked,blocked.checkpoint),"refused","늦은 시작 요청");
  console.log("ok 대화형 • 부분 저장·신원·판 경합·중단·재기동·이후 입력·이중 시작");

  // 등록 실행의 마지막 보고 직전에는 구간과 작업이 모두 running이다.
  project=null; stopChangesFiles=false;
  cid=await idOf("INSERT INTO org_agent_conversation(system,installation_id,conversation_key,audience) VALUES ('pgt',$1,$2,$3)",[box,conversation,audience]);
  rid=await idOf(`INSERT INTO org_agent_run(conversation_id,state,requester,requester_key,mode,audience,prompt,identity,policy_version,account)
    VALUES ($1,'running','{}',$2,'personal',$3,'질문',$4,'v1',$5)`,[cid,box,audience,identity,account]);
  sid=await idOf(`INSERT INTO org_agent_run_segment(run_id,n,why,state,executor,policy_version,identity,tools,proxy_token_hash)
    VALUES ($1,1,'initial','running','job','v1',$2,'["read"]','fixture')`,[rid,identity]);
  const archive=Buffer.from(JSON.stringify({v:1,cfg:"/unused",files:[{p:"-work/"+conversation+".jsonl",d:log.toString("base64")}]}));
  jid=await idOf(`INSERT INTO org_agent_job(status,requester,account_kind,cwd,prompt,timeout_sec,run_segment,transcript,transcript_bytes,transcript_conv,steps)
    VALUES ('running',$1,'api_key','/work','질문',30,$2,$3,$4,$5,$6)`,[box,sid,gzipSync(archive),archive.length,conversation,JSON.stringify([{name:"read",id:"tool1",ended_at:null}])]);
  session="job-"+jid+"-abcdef01";
  await sql("UPDATE org_agent_job SET session_id=$2 WHERE id=$1",[jid,session]);
  await sql("UPDATE org_agent_run_segment SET exec_ref=$2 WHERE id=$1",[sid,String(jid)]);
  const extra=await idOf("INSERT INTO org_agent_run_input(run_id,kind,text) VALUES ($1,'followup','추가')",[rid]);
  const wait=await idOf(`INSERT INTO org_agent_wait(run_id,kind,ask,approval_id,answer_by)
    VALUES ($1,'approval','{}',$2,now()+interval '1 hour')`,[rid,ask]);
  job={...source,run:"r"+rid,conversation:"c"+cid,attempt:session,identity:identity.memberId,
    audience:versionOf(audience),account:versionOf(account)};
  from=job;
  const planned=await requestTransfer(session,job.run,undefined,request);
  assert.equal(planned.status,"reserved");
  const before=await book.load(planned.plan);
  const save=()=>backend.checkpoint(from,before);
  assert.equal(await save(),null,"끝나지 않은 도구");
  await sql("UPDATE org_agent_job SET steps=$2 WHERE id=$1",[jid,JSON.stringify([{name:"read",id:"tool1",ended_at:"2026-01-01T00:00:00Z"}])]);
  assert.ok(await save());
  await sql("UPDATE org_agent_run SET account=$2 WHERE id=$1",[rid,{kind:"member",provider:"anthropic",memberId:"other"}]);
  assert.equal(await save(),null,"다른 계정");
  await sql("UPDATE org_agent_run SET account=$2 WHERE id=$1",[rid,account]);
  await sql("UPDATE org_agent_run_segment SET policy_version='changed' WHERE id=$1",[sid]);
  assert.equal(await save(),null,"구간과 다른 정책 판");
  await sql("UPDATE org_agent_run_segment SET policy_version='v1' WHERE id=$1",[sid]);
  stopChangesFiles=true;
  assert.equal(await transferAtBoundary({job:jid}),true);
  assert.equal((await book.load(planned.plan)).stage,"starting");
  await writeFile(join(target,"artifact.txt"),"ready");
  assert.equal(await st.setWait(itemsPool,wait,["open"],"deciding"),true);
  await restart();
  assert.equal(starts,1,"승인 판정 중이면 보류한다");
  await st.withTx(async c=>{
    await st.lockConversation(c,cid);
    assert.equal(await st.setWait(c,wait,["deciding"],"answered",{by:"lively",value:{choice:"once"}}),true);
    await st.countApproval(c,rid);
    await st.addInput(c,rid,"approval",approvalAnswerText("","once"));
  });
  await restart();
  assert.equal((await book.load(planned.plan)).stage,"running");
  const packaged=histories[1].runnerTranscript;
  assert.equal(packaged.conv,conversation);
  const rebuilt=JSON.parse(gunzipSync(Buffer.from(packaged.gz,"base64")));
  assert.equal(rebuilt.v,1);
  assert.equal(rebuilt.files.length,1);
  assert.notEqual(rebuilt.cfg,"/unused");
  assert.deepEqual(Buffer.from(rebuilt.files[0].d,"base64"),log);
  assert.deepEqual(histories[1].pendingInputIds,[extra]);
  assert.deepEqual(histories[1].openWaitIds,[]);
  assert.deepEqual((await one(itemsPool,"SELECT answer FROM org_agent_wait WHERE id=$1 AND run_id=$2",[wait,rid])).answer,{choice:"once"});
  assert.equal(Number((await one(itemsPool,"SELECT approvals FROM org_agent_run WHERE id=$1",[rid])).approvals),1);
  const answers=await sql("SELECT id,text,read_at FROM org_agent_run_input WHERE run_id=$1 AND kind='approval'",[rid]);
  assert.equal(answers.rows.length,1);
  assert.ok(Number(answers.rows[0].id)>histories[1].inputSeq);
  assert.equal(answers.rows[0].read_at,null);
  assert.equal(answers.rows[0].text,approvalAnswerText("","once"));
  assert.equal((await one(itemsPool,"SELECT proxy_token_hash FROM org_agent_run_segment WHERE id=$1",[sid])).proxy_token_hash,null);
  assert.equal(starts,2); assert.equal(stops,2);
  console.log("ok 등록 실행 • 실제 gzip 대화·계정·도구·승인·추가 입력·이전 프록시 무효화");
} finally {
  bindPortableTransferBackend(()=>null);
  try {
    await sql("DELETE FROM org_execution_transfer WHERE run_ref=$1 OR run_ref=$2",[box,job?.run??null]);
    await sql("DELETE FROM org_agent_job WHERE id=$1",[jid]);
    for (const table of ["org_agent_run_input","org_agent_wait","org_agent_run_segment"]) await sql(`DELETE FROM ${table} WHERE run_id=$1`,[rid]);
    await sql("DELETE FROM org_agent_run WHERE id=$1",[rid]);
    await sql("DELETE FROM org_agent_conversation WHERE id=$1",[cid]);
    await sql("DELETE FROM org_session_ask WHERE session_id=$1",[box]);
    await sql("DELETE FROM org_session_outbox WHERE session_id=$1",[box]);
    await sql("DELETE FROM org_session_state WHERE id=$1",[box]);
    for (const table of ["session_log_chunk","session_log","session"]) await sql(`DELETE FROM ${table} WHERE session_id=$1`,[conversation]);
  } finally {
    await rm(work,{recursive:true,force:true});
    await itemsPool.end();
  }
}
