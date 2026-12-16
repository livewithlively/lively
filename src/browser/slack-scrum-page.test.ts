import assert from 'node:assert/strict';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';
import {slackScrumPageSource,type SlackPageInput} from './slack-scrum-page.js';
const target={channel:'C0TEST0001',ts:'1797375625.680249'},message={html:'<p>오늘 할 일</p><ul><li>작성한 일</li></ul>',editor_text:'오늘 할 일\n작성한 일'};
function fixture(){
 let replies:Array<{user:string;text:string;ts:string}>=[];
 let rootRendered=true,editorChannel=target.channel;
 let clock=100,text='',clicks=0,hasParent=true,hasPane=true,account='U0TEST0001';
 const editor={dataset:{} as Record<string,string>,closest:()=>({__quill:q})};
 const q={getText:()=>text,clipboard:{options:{getChannelId:()=>editorChannel,getThreadTs:()=>hasParent?target.ts:'1797289226.130289'},convert:()=>({text:message.editor_text})},setContents:(delta:{text:string})=>{text=delta.text;}};
 const send={disabled:false,getAttribute:()=>null,click:()=>{clicks++;}};
 const pane={querySelector:(selector:string)=>selector.startsWith('[data-ts=')?(rootRendered?{}:null):selector.includes('.ql-editor')?editor:selector.includes('texty_send_button')?send:null,querySelectorAll:(selector:string)=>selector==='[data-item-key]'?replies.map(reply=>({getAttribute:()=>reply.ts,querySelector:()=>({innerText:reply.text}),querySelectorAll:()=>[{getAttribute:()=>`https://ca.slack-edge.com/T0TEAM0001-${reply.user}-photo-48`}]})):[]};
 const button={querySelectorAll:()=>[{getAttribute:()=>`https://ca.slack-edge.com/T0TEAM0001-${account}-photo-48`}],getAttribute:()=> '사용자: 본인'};
 const document={querySelector:(selector:string)=>selector.includes('user-button')?button:null,querySelectorAll:()=>hasPane?[pane]:[]};
 const location={protocol:'https:',hostname:'app.slack.com',href:'https://app.slack.com/client/T0TEAM0001/'+target.channel,pathname:'/client/T0TEAM0001/'+target.channel};
 const run=(input:Partial<SlackPageInput>)=>runInNewContext(slackScrumPageSource({users:['U0TEST0001'],target,message,operation:'op-1',action:'open',...input}),{document,location,Date,performance:{now:()=>clock},MouseEvent:class {}}) as {code:string};
 return {run,set rootRendered(value:boolean){rootRendered=value;},set editorChannel(value:string){editorChannel=value;},set channel(value:string){location.href='https://app.slack.com/client/T0TEAM0001/'+value;location.pathname='/client/T0TEAM0001/'+value;},set replies(value:Array<{user:string;text:string;ts:string}>){replies=value;},advance:(ms:number)=>{clock+=ms;},get clicks(){return clicks;},set text(value:string){text=value;},get text(){return text;},set parent(value:boolean){hasParent=value;},set pane(value:boolean){hasPane=value;},set account(value:string){account=value;}};
}
test('본인 댓글창에서 준비한 같은 본문과 요청 표시가 있을 때만 보내기를 누른다',()=>{
 const f=fixture();assert.equal(f.run({action:'open'}).code,'ready');assert.equal(f.run({action:'prepare'}).code,'prepared');assert.equal(f.run({action:'send'}).code,'sending');assert.equal(f.clicks,1);
 assert.equal(f.run({action:'send'}).code,'expired');assert.equal(f.clicks,1);
});
test('다른 계정, 원문 없는 스레드, 채널 본문 입력창으로는 보내지 않는다',()=>{
 const wrong=fixture();wrong.account='U0OTHER001';assert.equal(wrong.run({action:'prepare'}).code,'wrong_account');assert.equal(wrong.clicks,0);
 for(const option of ['parent','pane'] as const){const f=fixture();f[option]=false;assert.equal(f.run({action:'send'}).code,'thread_missing');assert.equal(f.clicks,0);}
});
test('다른 초안을 덮지 않으며 준비 후 바뀐 본문이나 만료 요청은 보내지 않는다',()=>{
 const f=fixture();f.text='이미 작성 중인 글';assert.equal(f.run({action:'prepare'}).code,'draft_exists');assert.equal(f.text,'이미 작성 중인 글');
 f.text='';f.run({action:'prepare'});assert.equal((f.advance(10001),f.run({action:'send'})).code,'expired');f.text='';f.run({action:'prepare'});f.text='오늘 할 일\n바꾼 일';assert.equal(f.run({action:'send'}).code,'draft_changed');assert.equal(f.clicks,0);
});

test('이미 게시된 본인의 같은 글만 중복으로 보고 준비하거나 전송하지 않는다',()=>{
 const mine=fixture();mine.replies=[{user:'U0TEST0001',text:'오늘 할 일\n\n작성한 일',ts:'1797376000.000001'}];
 for(const action of ['open','prepare','send','check'] as const)assert.equal(mine.run({action}).code,'posted');
 assert.equal(mine.clicks,0);assert.equal(mine.text,'');
 for(const reply of [{user:'U0OTHER001',text:message.editor_text,ts:'1797376000.000001'},{user:'U0TEST0001',text:'오늘 할 일\n다른 일',ts:'1797376000.000001'}]){
  const other=fixture();other.replies=[reply];assert.equal(other.run({action:'open'}).code,'ready');assert.equal(other.run({action:'prepare'}).code,'prepared');assert.equal(other.run({action:'send'}).code,'sending');assert.equal(other.clicks,1);
 }
});
test('다른 요청은 새로 준비한 초안을 보낼 수 없다',()=>{
 const f=fixture();assert.equal(f.run({action:'prepare',operation:'new-operation'}).code,'prepared');assert.equal(f.run({action:'send',operation:'old-operation'}).code,'draft_changed');assert.equal(f.clicks,0);
});

test('본인 계정이 다른 채널을 보고 있으면 현재 워크스페이스에서 원문 스레드로 이동하도록 한다',()=>{
 const f=fixture();f.channel='C0OTHER001';const r=f.run({action:'open'}) as {code:string;team?:string};assert.equal(r.code,'navigate_thread');assert.equal(r.team,'T0TEAM0001');assert.equal(f.clicks,0);
});

test('같은 채널이어도 원문이 가상 스크롤 밖이면 원문 스레드로 이동한다',()=>{
 const f=fixture();f.pane=false;const r=f.run({action:'open'}) as {code:string;team?:string};assert.equal(r.code,'navigate_thread');assert.equal(r.team,'T0TEAM0001');assert.equal(f.clicks,0);
});

test('원문 행이 화면 밖이어도 편집기의 채널과 원문 시각으로 대상 스레드를 식별한다',()=>{
 const f=fixture();f.rootRendered=false;assert.equal(f.run({action:'open'}).code,'ready');assert.equal(f.run({action:'prepare'}).code,'prepared');assert.equal(f.run({action:'send'}).code,'sending');assert.equal(f.clicks,1);
 for(const mismatch of ['thread','channel']){const wrong=fixture();wrong.rootRendered=false;if(mismatch==='thread')wrong.parent=false;else wrong.editorChannel='C0OTHER001';assert.equal(wrong.run({action:'send'}).code,'thread_missing');assert.equal(wrong.clicks,0);}
});
