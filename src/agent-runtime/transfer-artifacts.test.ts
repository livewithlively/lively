import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { inspectSession, stoppedIn, versionOf } from "./transfer-artifacts.js";

const id=randomUUID();
const lines=(rows:unknown[])=>Buffer.from(rows.map(x=>JSON.stringify(x)+"\n").join(""));
const whole=(rows:unknown[],files?:ReadonlySet<string>|null,harness="claude")=>{ try { return !!inspectSession(harness,id,Array.isArray(rows) ? lines(rows) : rows,files); } catch { return false; } };

// ── 클로드 ──
const user=(content:unknown,o={})=>({sessionId:id,type:"user",message:{content},...o});
const call=(tool:string,o={})=>({sessionId:id,type:"assistant",message:{content:[{type:"tool_use",id:tool,name:"Read",input:{}}]},...o});
const result=(tool:string,content:unknown="완료")=>user([{type:"tool_result",tool_use_id:tool,content}]);
const answer={sessionId:id,type:"assistant",message:{content:[{type:"text",text:"결과"}]}};

test("클로드: 마지막 턴의 답까지 적힌 대화만 온전하다",()=>{
  assert.ok(whole([user("작업"),call("t"),result("t"),answer]));
  assert.ok(!whole([user("작업")]),"답이 없다");
  assert.ok(!whole([user("작업"),call("t"),answer]),"끝나지 않은 도구가 있다");
  assert.ok(!whole([user("작업"),call("t"),result("t")]),"도구의 결과에서 끊겼다");
  assert.ok(!whole([user("작업"),answer,user("하나 더")]),"새 턴의 답이 없다");
  assert.ok(!whole([answer]),"부탁한 말이 없다");
});
test("클로드: 마지막 줄이 잘렸거나 다른 대화가 섞였거나 비밀이 든 원본은 거부한다",()=>{
  const ok=lines([user("작업"),answer]);
  for (const broken of [ok.subarray(0,-1),Buffer.from(""),Buffer.from('{"type":"user"\n'),Buffer.concat([Buffer.from([0xff]),ok])]) assert.throws(()=>inspectSession("claude",id,broken));
  assert.ok(!whole([user("작업"),{...answer,sessionId:randomUUID()}]));
  assert.ok(!whole([user("작업"),{type:"meta",credentials:{}},answer]));
  assert.throws(()=>inspectSession("unknown",id,ok));
});
test("클로드: 오래 쓴 대화에 섞이는 중단, 화면 전용 명령, 하위 에이전트의 줄은 온전함을 깨지 않는다",()=>{
  assert.ok(whole([user("작업"),call("t"),user("[Request interrupted by user for tool use]")]),"사람이 멈춘 턴도 끝난 턴이다");
  assert.ok(whole([user("작업"),call("t"),user("다시"),answer]),"지난 턴의 짝은 따지지 않는다");
  assert.ok(whole([user("작업"),answer,user("<command-name>/cost</command-name>"),user("<local-command-stdout>0</local-command-stdout>")]));
  assert.ok(whole([user("작업"),answer,call("s",{isSidechain:true})]));
  assert.ok(whole([{type:"queue-operation"},user("작업"),{type:"last-prompt"},answer]));
});
test("클로드: 대화가 가리키는 큰 결과 파일이 없으면 거부한다. 다시 볼 때는 묻지 않는다",()=>{
  const big=[user("작업"),call("t"),result("t","Output has been saved to /work/"+id+"/tool-results/r.txt."),answer];
  assert.ok(whole(big,new Set(["tool-results/r.txt"]))); assert.ok(!whole(big,new Set(["tool-results/다른.txt"]))); assert.ok(!whole(big)); assert.ok(whole(big,null));
});

// ── 코덱스 ──
const meta={type:"session_meta",payload:{id}}, event=(type:string,turn_id="t1")=>({type:"event_msg",payload:{type,turn_id}}), item=(payload:unknown)=>({type:"response_item",payload});
const ask=item({type:"message",role:"user",content:[{type:"input_text",text:"요청"}]});
test("코덱스: 턴의 시작과 끝이 맞고 도구가 모두 끝난 대화만 온전하다",()=>{
  const codex=(rows:unknown[])=>whole(rows,undefined,"codex"), fn=item({type:"function_call",call_id:"c",name:"shell"}), out=item({type:"function_call_output",call_id:"c",output:"끝"});
  assert.ok(codex([meta,event("task_started"),ask,fn,out,event("task_complete")]));
  assert.ok(codex([meta,event("task_started"),ask,fn,event("turn_aborted")]),"사람이 멈춘 턴도 끝난 턴이다");
  assert.ok(codex([meta,{type:"session_meta",payload:{id:randomUUID()}},event("task_started"),ask,event("task_complete")]),"이어받은 앞 대화의 머리표는 지나간다");
  assert.ok(!codex([meta,event("task_started"),ask])); assert.ok(!codex([meta,event("task_started"),ask,event("task_complete","t2")])); assert.ok(!codex([meta,event("task_started"),ask,event("task_complete"),fn]));
  assert.ok(!codex([{type:"session_meta",payload:{id:randomUUID()}},event("task_started"),ask,event("task_complete")]),"다른 대화다");
});

test("값의 판은 속성의 순서를 가리지 않고 값의 차이는 가린다",()=>{
  assert.equal(versionOf({a:1,b:{c:2,d:[1,2]}}),versionOf({b:{d:[1,2],c:2},a:1})); assert.notEqual(versionOf({a:[1,2]}),versionOf({a:[2,1]}));
});

test("사람이 멈춘 자국은 원문에서 찾고, 그 뒤로 이어진 말이 있는지 가른다",()=>{
  const user=(text:string,x={})=>({type:"user",message:{content:[{type:"text",text}]},...x}), say={type:"assistant",message:{content:[{type:"text",text:"했다"}]}}, event=(type:string)=>({type:"event_msg",payload:{type}});
  const look=(harness:string,...rows:(object|string)[])=>{ const lines=rows.map(r=>typeof r==="string" ? r : JSON.stringify(r)), m=stoppedIn(harness,Buffer.from(lines.join("\n")+"\n")); return m && [lines.findIndex((_,i)=>Buffer.byteLength(lines.slice(0,i).map(l=>l+"\n").join(""))===m.at),m.end,m.asked,m.after]; };
  const stop=user("[Request interrupted by user for tool use]");
  assert.equal(look("claude",user("해 줘"),say),null); assert.deepEqual(look("claude",'"앞이 잘린 줄"}',user("앞의 일"),say,user("해 줘"),stop),[4,true,"해 줘",[]],"멈춘 턴을 연 말만 댄다"); assert.deepEqual(look("claude",stop,user("해 줘"),user("[Request interrupted by user]")),[2,true,"해 줘",[]],"마지막 것을 본다");
  assert.deepEqual(look("claude",user("해 줘"),stop,user("<command-name>/model</command-name>"),user("훅의 말",{isMeta:true}),{...say,isSidechain:true}),[1,true,"해 줘",["/model"]],"화면에서 끝나는 명령은 턴을 열지 않는다"); assert.deepEqual(look("claude",stop,user("다른 일"),say),[0,false,null,["다른 일"]]); assert.deepEqual(look("claude",stop,say),[0,false,null,[]]);
  // 도는 중에 멈춘 호출만 댄다. 백그라운드로 띄운 명령은 결과를 이미 받았고 계속 돌 수 있다.
  const result=(id:string,content:unknown)=>({type:"user",message:{content:[{type:"tool_result",tool_use_id:id,content}]}}), no="The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit).", cut=(...rows:object[])=>stoppedIn("claude",Buffer.from(rows.map(r=>JSON.stringify(r)+"\n").join("")))?.cut;
  assert.deepEqual(cut(user("앞의 일"),result("t0",no),user("해 줘"),result("t1","Command running in background with ID: b1"),result("t2",no),result("t3",[{type:"text",text:no}]),stop),["t2","t3"]); assert.deepEqual(cut(user("해 줘"),result("t1",[{type:"image"}]),stop),[]);
  // 그림만 보낸 말에는 글이 없다. 그래도 턴을 연 말이다. 도구의 결과로 온 그림은 사람의 말이 아니다.
  const picture=(inner:object)=>({type:"user",message:{content:[inner]}}); assert.deepEqual(look("claude",stop,picture({type:"image",source:{}})),[0,false,null,[]]); assert.deepEqual(look("claude",stop,picture({type:"tool_result",tool_use_id:"t",content:[{type:"image",source:{}}]})),[0,true,null,[]]);
  const last=(...rows:object[])=>stoppedIn("claude",Buffer.from(rows.map(r=>JSON.stringify(r)+"\n").join("")))?.last; assert.equal(last(user("앞의 일"),say,user("해 줘"),stop),"해 줘"); assert.equal(last(user("해 줘"),stop,user("다른 일"),say),"다른 일"); assert.equal(last(stop),null);
  // 명령은 친 글로 되돌려 읽고, 작업 알림은 사람의 말이 아니다. 끝난 턴의 말은 멈춘 턴을 연 말이 아니다.
  const command=(args:string)=>user(`<command-message>fixit</command-message>\n<command-name>/fixit</command-name>\n<command-args>${args}</command-args>`), ended={type:"system",subtype:"turn_duration",durationMs:1};
  assert.deepEqual(look("claude",user("앞의 일"),say,ended,command("9 가"),stop,command("10")),[4,true,"/fixit 9 가",["/fixit 10"]]); assert.deepEqual(look("claude",user("앞의 일"),say,ended,user("깨움",{isMeta:true}),say,stop,user("<task-notification>\n<task-id>b1</task-id>")),[5,false,null,[]],"하네스가 스스로 연 턴이다");
  assert.deepEqual(look("codex",event("task_started"),{type:"event_msg",payload:{type:"user_message",message:"앞의 일"}},event("task_complete"),event("task_started"),event("turn_aborted")),[4,true,null,[]]);
  const codexSaid=(message:string)=>({type:"event_msg",payload:{type:"user_message",message}});
  assert.equal(look("claude",user("«[Request interrupted by user]» 라고 나와요")),null); assert.deepEqual(look("codex",event("task_started"),codexSaid("해 줘"),event("turn_aborted")),[2,true,"해 줘",[]]); assert.deepEqual(look("codex",event("turn_aborted"),event("task_started"),codexSaid("다른 일")),[0,false,null,["다른 일"]]); assert.equal(look("codex",event("task_complete")),null);
});
