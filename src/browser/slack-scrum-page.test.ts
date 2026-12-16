import assert from 'node:assert/strict';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';
import {slackScrumPageSource,type SlackPageInput} from './slack-scrum-page.js';
const target={channel:'C0TEST0001',ts:'1797375625.680249'},message={html:'<p>오늘 할 일</p><ul><li>작성한 일</li></ul>',editor_text:'오늘 할 일\n작성한 일'};
function fixture(){
 let clock=100,text='',clicks=0,hasParent=true,hasPane=true,account='U0TEST0001';
 const editor={dataset:{} as Record<string,string>,closest:()=>({__quill:q})};
 const q={getText:()=>text,clipboard:{convert:()=>({text:message.editor_text})},setContents:(delta:{text:string})=>{text=delta.text;}};
 const send={disabled:false,getAttribute:()=>null,click:()=>{clicks++;}};
 const pane={querySelector:(selector:string)=>selector.startsWith('[data-ts=')?(hasParent?{}:null):selector.includes('.ql-editor')?editor:selector.includes('texty_send_button')?send:null,querySelectorAll:()=>[]};
 const button={querySelectorAll:()=>[{getAttribute:()=>`https://ca.slack-edge.com/T0TEAM0001-${account}-photo-48`}],getAttribute:()=> '사용자: 본인'};
 const document={querySelector:(selector:string)=>selector.includes('user-button')?button:null,querySelectorAll:()=>hasPane?[pane]:[]};
 const run=(input:Partial<SlackPageInput>)=>runInNewContext(slackScrumPageSource({users:['U0TEST0001'],target,message,operation:'op-1',action:'open',...input}),{document,location:{protocol:'https:',hostname:'app.slack.com',href:'https://app.slack.com/client/T0TEAM0001/'+target.channel,pathname:'/client/T0TEAM0001/'+target.channel},Date,performance:{now:()=>clock},MouseEvent:class {}}) as {code:string};
 return {run,advance:(ms:number)=>{clock+=ms;},get clicks(){return clicks;},set text(value:string){text=value;},get text(){return text;},set parent(value:boolean){hasParent=value;},set pane(value:boolean){hasPane=value;},set account(value:string){account=value;}};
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
