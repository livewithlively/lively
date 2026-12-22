import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { gzipSync } from "node:zlib";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, mkdir, writeFile, rm, link, symlink, rename, utimes } from "node:fs/promises";
import { inspectTranscript, measureTransferFile, projectRevision, readJobArchive, runnerTranscript, sha256, stoppedIn } from "./transfer-artifacts.js";

test("실제 마운트의 바이트, 빈 폴더, 경로를 검사하고 링크와 자격 파일은 거부한다",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"turn-tree-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const a=join(dir,"src"),b=join(dir,"dest");
  for (const root of [a,b]) {
    await mkdir(root);
    await writeFile(join(root,"파일"),"source");
    await mkdir(join(root,"empty"));
  }
  const source=await projectRevision(a);
  assert.equal(source,await projectRevision(b));
  const file=join(b,"파일");
  assert.deepEqual(await measureTransferFile(file),{bytes:6,sha256:sha256("source")});
  await writeFile(file,"target"); await utimes(file,100,100);
  assert.notEqual(source,await projectRevision(b));
  await writeFile(file,"source"); await utimes(file,100,100);
  assert.equal(source,await projectRevision(b));
  await rename(join(b,"empty"),join(b,"other"));
  assert.notEqual(source,await projectRevision(b));
  await symlink(join(a,"파일"),join(b,"alias"));
  await assert.rejects(projectRevision(b));
  await link(file,join(a,"hardlink"));
  await assert.rejects(projectRevision(a));
  const unsafe=join(dir,"unsafe");
  await mkdir(unsafe); await writeFile(join(unsafe,"auth.json"),"{}");
  await assert.rejects(projectRevision(unsafe));
});

const id=randomUUID();
const lines=(rows:unknown[])=>Buffer.from(rows.map(row=>JSON.stringify(row)).join("\n")+"\n");
const user={sessionId:id,type:"user",message:{content:"작업"}};
const call={sessionId:id,type:"assistant",message:{content:[{type:"tool_use",id:"t",name:"read",input:{}}]}};
const result={sessionId:id,type:"user",message:{content:[{type:"tool_result",tool_use_id:"t",content:"완료"}]}};
const answer={sessionId:id,type:"assistant",message:{content:[{type:"text",text:"결과"}]}};
const text=lines([user,call,result,answer]);
test("대화 전체와 도구의 요청·결과를 대조한다",()=>{
  assert.equal(inspectTranscript("claude",id,text).calls.get("t"),"read");
  for (const broken of [text.subarray(0,-1),lines([user,call,answer]),lines([user,result,answer]),
    lines([user,call,result,result,answer]),lines([user,call,result]),lines([user,{...answer,sessionId:randomUUID()}]),
    Buffer.from('{"type":"user"\n'),Buffer.from([0xff,10])]) {
    assert.throws(()=>inspectTranscript("claude",id,broken));
  }
  assert.throws(()=>inspectTranscript("unknown",id,text));
});
test("코덱스의 대화 번호와 함수·사용자 도구 쌍을 확인한다",()=>{
  const meta={type:"session_meta",payload:{id}};
  const item=(payload:unknown)=>({type:"response_item",payload});
  const start=item({type:"message",role:"user",content:[{type:"input_text",text:"요청"}]});
  const event=(type:string,turn_id="01a01491")=>({type:"event_msg",payload:{type,turn_id}});
  const begin=event("task_started"),complete=event("task_complete");
  const message=(phase:string)=>item({type:"message",role:"assistant",phase,content:[{type:"output_text",text:"답"}]});
  const end=message("final_answer"),progress=message("commentary");
  const prefix=[meta,begin,start];
  for(const tail of [[progress],[progress,complete],[end],[end,event("turn_aborted")],
    [end,event("turn_aborted"),complete],[end,complete,event("turn_aborted")],
    [end,event("task_complete","different")],[end,complete,event("task_started","next"),progress]]) {
    assert.throws(()=>inspectTranscript("codex",id,lines([...prefix,...tail])));
  }
  assert.doesNotThrow(()=>inspectTranscript("codex",id,lines([...prefix,progress,end,complete])));
  for (const type of ["function_call","custom_tool_call"]) {
    const request=item({type,name:"read",call_id:"c"});
    const output=item({type:type+"_output",call_id:"c",output:"읽음"});
    const full=lines([...prefix,request,output,end,complete]);
    assert.equal(inspectTranscript("codex",id,full).calls.get("c"),"read");
    assert.throws(()=>inspectTranscript("codex",randomUUID(),full));
    assert.throws(()=>inspectTranscript("codex",id,lines([...prefix,request,end,complete])));
  }
});
test("등록 실행 묶음에서 다른 대화·하네스 설정·비정상 경로·불완전한 바이트를 거부한다",async()=>{
  const main={p:"-work/"+id+".jsonl",d:text.toString("base64")};
  const unpack=(files:unknown[],v=1,delta=0)=>{
    const data=Buffer.from(JSON.stringify({v,cfg:"/unused",files}));
    return readJobArchive(gzipSync(data),data.length+delta,id);
  };
  assert.deepEqual((await unpack([main])).transcript,text);
  for (const p of ["../"+id+".jsonl","-work/auth.json","-work/"+randomUUID()+".jsonl","-work/"+id+"/tool-results/../escape.txt"]) {
    await assert.rejects(unpack([main,{p,d:""}]));
  }
  await assert.rejects(unpack([main,main]));
  await assert.rejects(unpack([{...main,d:main.d+"!"}]));
  await assert.rejects(unpack([main],2));
  await assert.rejects(unpack([main],1,1));
});
test("큰 도구 결과를 안내문만 남긴 채로 재개하거나 관계없는 파일을 싣지 않는다",()=>{
  const withFile=(filename:string)=>lines([user,call,{...result,message:{content:[
    {...result.message.content[0],content:"Output has been saved to /work/"+id+"/tool-results/"+filename+".\n"}
  ]}},answer]);
  const files=new Map([["r.txt",Buffer.from("긴 결과")]]);
  assert.equal(inspectTranscript("claude",id,withFile("r.txt"),files).calls.size,1);
  assert.throws(()=>inspectTranscript("claude",id,withFile("r.txt")));
  assert.throws(()=>inspectTranscript("claude",id,withFile("r.zip")));
  assert.throws(()=>inspectTranscript("claude",id,text,files));
  assert.throws(()=>inspectTranscript("claude",id,lines([user,{type:"meta",credentials:{}},answer])));
});
test("기존 실행기가 읽는 형식으로 복원하며 이전 설정 폴더와 묶음 메타데이터는 전달하지 않는다",async()=>{
  const cfg="/private/source-home";
  const path="-work/"+id+"/tool-results/r.txt";
  const artifact=Buffer.from("긴 결과");
  const raw=lines([user,call,{...result,message:{content:[
    {...result.message.content[0],content:"Output has been saved to "+cfg+"/projects/"+path+".\n"}
  ]}},answer]);
  const source=Buffer.from(JSON.stringify({v:1,cfg,ignore:"drop",files:[
    {p:"-work/"+id+".jsonl",d:raw.toString("base64")},{p:path,d:artifact.toString("base64")}
  ]}));
  const saved=await readJobArchive(gzipSync(source),source.length,id);
  inspectTranscript("claude",id,saved.transcript,saved.toolFiles);
  const packed=await runnerTranscript(saved.layout,id,saved.transcript,saved.toolFiles);
  const {gunzipSync}=await import("node:zlib");
  const restored=gunzipSync(Buffer.from(packed.gz,"base64"));
  const target=await readJobArchive(Buffer.from(packed.gz,"base64"),restored.length,id);
  assert.equal(JSON.parse(restored.toString()).ignore,undefined);
  assert.equal(target.transcript.includes(cfg),false);
  assert.ok(target.transcript.includes(target.layout.cfg+"/projects/"+path));
  assert.deepEqual(target.toolFiles.get("r.txt"),artifact);
  inspectTranscript("claude",id,target.transcript,target.toolFiles);
});

test("사람이 멈춘 자국은 원문에서 찾고, 그 뒤로 이어진 말이 있는지 가른다",()=>{
  const user=(text:string,x={})=>({type:"user",message:{content:[{type:"text",text}]},...x}), say={type:"assistant",message:{content:[{type:"text",text:"했다"}]}}, event=(type:string)=>({type:"event_msg",payload:{type}});
  const look=(harness:string,...rows:(object|string)[])=>{ const lines=rows.map(r=>typeof r==="string" ? r : JSON.stringify(r)), m=stoppedIn(harness,Buffer.from(lines.join("\n")+"\n")); return m && [lines.findIndex((_,i)=>Buffer.byteLength(lines.slice(0,i).map(l=>l+"\n").join(""))===m.at),m.end,m.asked,m.after]; };
  const stop=user("[Request interrupted by user for tool use]");
  assert.equal(look("claude",user("해 줘"),say),null); assert.deepEqual(look("claude",'"앞이 잘린 줄"}',user("앞의 일"),say,user("해 줘"),stop),[4,true,"해 줘",[]],"멈춘 턴을 연 말만 댄다"); assert.deepEqual(look("claude",stop,user("해 줘"),user("[Request interrupted by user]")),[2,true,"해 줘",[]],"마지막 것을 본다");
  assert.deepEqual(look("claude",user("해 줘"),stop,user("<command-name>/model</command-name>"),user("훅의 말",{isMeta:true}),{...say,isSidechain:true}),[1,true,"해 줘",["/model"]],"화면에서 끝나는 명령은 턴을 열지 않는다"); assert.deepEqual(look("claude",stop,user("다른 일"),say),[0,false,null,["다른 일"]]); assert.deepEqual(look("claude",stop,say),[0,false,null,[]]);
  // 명령은 친 글로 되돌려 읽고, 작업 알림은 사람의 말이 아니다. 끝난 턴의 말은 멈춘 턴을 연 말이 아니다.
  const command=(args:string)=>user(`<command-message>fixit</command-message>\n<command-name>/fixit</command-name>\n<command-args>${args}</command-args>`), ended={type:"system",subtype:"turn_duration",durationMs:1};
  assert.deepEqual(look("claude",user("앞의 일"),say,ended,command("9 가"),stop,command("10")),[4,true,"/fixit 9 가",["/fixit 10"]]); assert.deepEqual(look("claude",user("앞의 일"),say,ended,user("깨움",{isMeta:true}),say,stop,user("<task-notification>\n<task-id>b1</task-id>")),[5,false,null,[]],"하네스가 스스로 연 턴이다");
  assert.deepEqual(look("codex",event("task_started"),{type:"event_msg",payload:{type:"user_message",message:"앞의 일"}},event("task_complete"),event("task_started"),event("turn_aborted")),[4,true,null,[]]);
  const codexSaid=(message:string)=>({type:"event_msg",payload:{type:"user_message",message}});
  assert.equal(look("claude",user("«[Request interrupted by user]» 라고 나와요")),null); assert.deepEqual(look("codex",event("task_started"),codexSaid("해 줘"),event("turn_aborted")),[2,true,"해 줘",[]]); assert.deepEqual(look("codex",event("turn_aborted"),event("task_started"),codexSaid("다른 일")),[0,false,null,["다른 일"]]); assert.equal(look("codex",event("task_complete")),null);
});
