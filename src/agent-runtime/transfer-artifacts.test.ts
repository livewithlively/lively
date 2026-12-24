import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { stoppedIn, TurnReader, unreadOf, versionOf } from "./transfer-artifacts.js";

const id=randomUUID();
const inspectSession=(harness:string,talk:string,raw:Buffer,files?:ReadonlySet<string>|null)=>{ const r=new TurnReader(harness,talk); r.feed(raw); return r.end(files); };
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

// ── 조각째 읽기 ──
test("원문을 어디서 끊어 넣어도 통째로 넣은 것과 같고, 이어 보려고 복사한 것은 서로 섞이지 않는다",()=>{
  const raw=lines([user("작업"),call("t"),result("t","한글 결과"),answer]), want=inspectSession("claude",id,raw);
  for (let cut=0;cut<=raw.length;cut++) { const r=new TurnReader("claude",id); r.feed(raw.subarray(0,cut)); r.feed(raw.subarray(cut)); assert.deepEqual(r.end(),want,cut+"바이트에서 끊음"); }
  const bytes=new TurnReader("claude",id); for (const b of raw) bytes.feed(Buffer.from([b])); assert.deepEqual(bytes.end(),want);
  const first=new TurnReader("claude",id); first.feed(raw);
  const next=first.copy(), more=lines([user("다음"),call("u"),result("u"),answer]); next.feed(more.subarray(0,30));
  assert.throws(()=>next.end(),"줄이 끝나지 않았다"); assert.deepEqual(first.end(),want); next.feed(more.subarray(30));
  assert.deepEqual(next.end(),inspectSession("claude",id,Buffer.concat([raw,more]))); assert.deepEqual(first.end(),want); assert.notDeepEqual(next.end(),want);
  const broken=first.copy(); broken.feed(Buffer.from("깨진 줄\n")); broken.feed(more); assert.throws(()=>broken.end(),"깨진 줄 뒤에 온전한 턴이 와도 되살아나지 않는다");
});

// ── 답을 하던 도중 ──
test("클로드: 부른 도구가 모두 끝나고 모델이 다음 말을 쓰기 전까지가 저장할 자리다",()=>{
  const text=(t:string)=>({sessionId:id,type:"assistant",message:{content:[{type:"text",text:t}]}}), meta={type:"last-prompt",lastPrompt:"x"};
  /** 저장할 자리를 «앞에서 몇 줄»로 읽는다. */
  const at=(rows:unknown[],...calls:string[])=>{ const r=new TurnReader("claude",id); r.feed(lines(rows)); const v=r.pause(calls); return v ? rows.findIndex((_,i)=>lines(rows.slice(0,i+1)).length===v)+1 : v; };
  const done=[user("작업"),call("a"),result("a")];
  assert.equal(at([user("작업"),call("a")],"a"),null,"결과가 아직 적히지 않았다"); assert.equal(at(done,"a"),3); assert.equal(at([...done,meta],"a"),4,"하네스가 뒤에 적는 줄은 함께 담는다");
  assert.equal(at([...done,text("이제 "),meta],"a"),3,"모델이 쓰기 시작한 말은 담지 않는다"); assert.equal(at([...done,call("b")],"a"),3,"막 부른 도구도 담지 않는다"); assert.equal(at([...done,call("b"),result("b")],"a"),5);
  assert.equal(at([user("작업"),call("a"),call("b"),result("a")],"a"),0,"함께 부른 도구가 더 돈다"); assert.equal(at([user("작업"),call("a"),call("b"),result("a"),result("b")],"a","b"),5); assert.equal(at([...done,call("b"),call("c"),result("b")],"b"),0,"앞의 자리로 되돌아가지 않는다");
  assert.equal(at([...done,call("s",{isSidechain:true})],"a"),4,"하위 에이전트의 줄은 본 대화의 도구가 아니다"); assert.equal(at([...done,"깨진 줄"],"a"),null,"읽지 못하는 원문에는 저장할 자리가 없다");
  // 그 자리까지 자르면 도중의 저장으로는 온전하고, 끝난 턴으로는 아니다. 도는 도구가 남은 데서는 둘 다 아니다.
  const r=(rows:unknown[])=>{ const x=new TurnReader("claude",id); x.feed(lines(rows)); return x; }, end=(rows:unknown[],half:boolean)=>{ try { return r(rows).end(undefined,half).halfway; } catch { return "아님"; } };
  assert.deepEqual([end(done,true),end(done,false),end([...done,call("b")],true),end([...done,answer],true),end([...done,answer],false),end([...done,text("이제 ")],true)],[true,"아님","아님",false,false,false]);
  assert.equal(end([user("작업")],true),true,"아직 아무 도구도 부르지 않은 턴의 처음");
});
test("코덱스: 도구의 결과가 모두 적힌 데가 저장할 자리다",()=>{
  const fn=(c:string)=>item({type:"function_call",call_id:c,name:"shell"}), out=(c:string)=>item({type:"function_call_output",call_id:c,output:"끝"}), start=[meta,event("task_started")], count=event("token_count"), think=item({type:"reasoning",summary:[]});
  const at=(rows:unknown[],...calls:string[])=>{ const r=new TurnReader("codex",id); r.feed(lines(rows)); const v=r.pause(calls); return v ? rows.findIndex((_,i)=>lines(rows.slice(0,i+1)).length===v)+1 : v; };
  assert.equal(at([...start,fn("a")],"a"),null); assert.equal(at([...start,fn("a"),out("a"),count],"a"),5); assert.equal(at([...start,fn("a"),out("a"),count,think],"a"),5); assert.equal(at([...start,fn("a"),fn("b"),out("a")],"a"),0); for (const next of [event("agent_message"),event("item_completed"),item({type:"message",role:"developer"})]) assert.equal(at([...start,fn("a"),out("a"),next],"a"),4);
  const patch=item({type:"custom_tool_call",call_id:"p",name:"apply_patch"}), patched=item({type:"custom_tool_call_output",call_id:"p",output:"됨"}); assert.equal(at([...start,patch,event("item_completed"),patched,count],"p"),6);
  const r=new TurnReader("codex",id); r.feed(lines([...start,fn("a"),out("a")])); assert.equal(r.end(null,true).halfway,true); assert.throws(()=>r.end(null));
});
test("전했지만 원문에 없는 말만 가린다. 하네스는 받은 차례대로 읽는다",()=>{
  const read=(...rows:unknown[])=>{ const r=new TurnReader("claude",id); r.feed(lines(rows)); return r; }, queued=(prompt:unknown,o={})=>({type:"attachment",attachment:{type:"queued_command",commandMode:"prompt",prompt,...o}});
  const left=(given:string[],...rows:unknown[])=>unreadOf(given.map((text,i)=>({id:i+1,text})),read(...rows).saidSince(0));
  assert.deepEqual(left(["해 줘","하나 더"],user("해  줘\n"),call("a"),result("a")),[2],"빈칸의 차이는 보지 않는다"); assert.deepEqual(left(["해 줘","하나 더"],user("해 줘"),call("a"),result("a"),queued("하나 더")),[],"도구 사이에 읽은 말");
  assert.deepEqual(left(["해 줘","하나 더"],user("해 줘"),{type:"queue-operation",operation:"enqueue",content:"하나 더"}),[2],"줄에 서 있기만 하다"); assert.deepEqual(left(["해 줘","하나 더"],user("해 줘"),queued("하나 더",{commandMode:"task-notification"}),queued("하나 더",{isMeta:true})),[2]);
  assert.deepEqual(left(["계속","계속"],user("계속")),[2],"같은 글을 거듭 보냈다"); assert.deepEqual(left(["가","나","다"],user("가"),queued("다")),[],"뒤의 것을 읽었으면 앞의 것도 읽었다"); assert.deepEqual(left(["가"],user("터미널에 친 말")),[1]); assert.deepEqual(left([],user("가")),[]);
  const shot=[{type:"text",text:"[Image #1] 이거 봐"},{type:"image",source:{}}]; assert.deepEqual(left(["/tmp/a.png 이거 봐","다음"],user(shot)),[2],"그림을 붙인 말은 다르게 적힌다"); assert.deepEqual(left(["글만 있는 말"],user(shot)),[1],"터미널에 붙인 그림은 다른 말의 짝이 아니다");
  assert.deepEqual(left(["/fixit 9"],user("<command-name>/fixit</command-name>\n<command-args>9</command-args>")),[]); assert.deepEqual(left(["완료"],user("해 줘"),call("a"),result("a","완료")),[1],"도구의 결과는 사람의 말이 아니다");
  // 앞서 저장한 데서부터만 본다. 같은 말을 그 앞에서 읽은 것과 섞지 않는다.
  const first=lines([user("계속"),call("a"),result("a"),answer]), r=new TurnReader("claude",id); r.feed(first); r.feed(lines([user("새 일"),call("b"),result("b")])); assert.deepEqual(unreadOf([{id:7,text:"새 일"},{id:8,text:"계속"}],r.saidSince(first.length)),[8]);
  const c=new TurnReader("codex",id); c.feed(lines([meta,event("task_started"),{type:"event_msg",payload:{type:"user_message",message:"해 줘",images:[]}}])); assert.deepEqual(unreadOf([{id:1,text:"해 줘"},{id:2,text:"또"}],c.saidSince(0)),[2]);
});
test("저장할 자리와 들은 말은 원문을 어디서 끊어 넣어도 같다",()=>{
  const raw=lines([user("한글 작업"),call("a"),result("a","결과 값"),{type:"attachment",attachment:{type:"queued_command",prompt:"더 해 줘"}},call("b")]), one=new TurnReader("claude",id); one.feed(raw); const want=[one.pause(["a"]),one.saidSince(0)]; assert.ok(want[0]);
  for (let cut=0;cut<=raw.length;cut++) { const r=new TurnReader("claude",id); r.feed(raw.subarray(0,cut)); const c=r.copy(); c.feed(raw.subarray(cut)); assert.deepEqual([c.pause(["a"]),c.saidSince(0)],want,cut+"바이트에서 끊음"); }
});
