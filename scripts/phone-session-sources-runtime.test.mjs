// #6213: run the real app modules in a phone-sized frame, then resize it to desktop.
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { readFileSync } from 'node:fs';
import { LIVELY_NAMES } from './app-ui-load.mjs';
import { findChrome } from './headless-chrome.mjs';
const chromePath=findChrome();
if(!chromePath){console.log('skip Chrome unavailable — phone runtime not executed');process.exit(0);}
const root = new URL('../', import.meta.url).pathname;
const bundle = buildSync({ stdin: { contents: `export {renderSessions} from './web/sessions-app.ts'; export {openSources} from './apps/builtin/sources/ui/app.ts'; export {renderPast} from './apps/builtin/archive/ui/app.ts'; export {renderSessAll} from './web/v2/sess-all-screen.ts'; export {state} from './web/core.ts';`, resolveDir: root }, alias: LIVELY_NAMES, bundle: true, format: 'iife', globalName: 'APP', write: false, define: { 'import.meta.url': JSON.stringify('file:///app.js') }, logLevel: 'error' }).outputFiles[0].text;
const css = ['01-base.css', '03-components.css', '40-v2.css', '50-mobile.css', '53-session-history.css'].map(f => 'public/styles/' + f).concat('apps/builtin/archive/ui/archive.css', 'apps/builtin/sources/ui/sources.css').map(f => readFileSync(new URL('../' + f, import.meta.url), 'utf8')).join('\n');
async function page() {
 const R = {}, errors = [], reqs = [];
 addEventListener('error', e => errors.push(e.message));
 addEventListener('unhandledrejection', e => errors.push(String(e.reason)));
 const nativeFetch = window.fetch.bind(window);
 const pause = async ms => {await nativeFetch('/__runtime_breathe');await new Promise(r => setTimeout(r, ms));};
 const wait = async f => { for(let i=0;i<120;i++){ if(f())return; await pause(15); } throw Error('timeout'); };
 const host = document.querySelector('#view');
 const $ = s => host.querySelector(s), $$ = s => [...host.querySelectorAll(s)];
 const shown = n => !!n?.getClientRects().length;
 const now = new Date().toISOString();
 const logs = [{ session_id:'c1',node_id:'',name:'모바일 화면 검토',title:'검색을 고쳐 주세요',owner:'me',harness:'codex',bytes:1000,last_seen:now,first_seen:now,project_id:6213,project_name:'모바일 앱' }];
 const source = id => ({id,name:'source-'+id,title:id===1?'검토 자료':'운영 안내',kind:'minutes',provenance:'authored',body_md:'## 원문\n자료 본문입니다.',fields:{},external_system:null,external_url:null,occurred_at:now,updated_at:now});
 const json = o => Promise.resolve(new Response(JSON.stringify(o), {headers:{'content-type':'application/json'}}));
 window.fetch = (u) => {
  u = String(u); reqs.push(u);
  if(u.includes('/sources/tree')) return json({nodes:[],uploaders:[]});
  if(/\/sources\/[12](?:$|\?)/.test(u)) return json({source:source(Number(u.match(/sources\/(\d+)/)[1])),knowledge:[]});
  if(u.includes('/sources?')) return json({entries:[source(1),source(2)],total:2,has_more:false});
  if(u.includes('session-search/messages')) return json({hits:[{session_id:'c1',node_id:'',name:'모바일 화면 검토',project:'모바일 앱',role:'user',ts:now,text:'검색을 고쳐 주세요',terms:1,before:null,after:null}],total:1,sessions:1,words:['검색']});
  if(u.includes('/terminal/sessions')) return json({sessions:[]});
  if(/\/v6\/sessions\/.+\/log/.test(u)) return json({items:[{role:'user',text:'검색을 고쳐 주세요',ts:now}],isOwner:true,from:0,bytes:100});
  if(u.includes('/v6/sessions')) return json({sessions:logs,truncated:false});
  if(u.includes('/session-journal')) return json({rows:[],truncated:false});
  if(u.includes('/app-instances')) return json({instances:[]});
  return json({});
 };
 localStorage.setItem('lively_ui_token','runtime-test');
 (0,eval)(document.querySelector('#bundle').textContent);
 APP.state.me = {userId:'me'};
 try {
  history.replaceState(null,'',location.pathname+'#/sessions');
  await APP.renderSessions(host); await wait(() => $('.shx-tr'));
  R.initialList = !$('#shx-panel-list').hidden && $('#shx-panel-find').hidden;
  R.phoneOnlyList = shown($('.shx-master')) && !shown($('.shx-pane')) && !shown($('.shx-head'));
  R.listHeight = $('.shx-master').offsetHeight > innerHeight * .65;
  R.font = getComputedStyle($('.shx-tname')).fontSize;
  $('.shx-mobile-head button[aria-label="대화 내용 검색"]').click();
  await wait(() => $('.shx-mobile-head h2').textContent==='대화 검색');
  const input = $('#shx-panel-find .shx-input'); input.value='검색'; input.dispatchEvent(new Event('input',{bubbles:true}));
  await wait(() => $('.shx-hit'));
  R.actualSearch = reqs.some(u => u.includes('session-search/messages')&&u.includes('q='));
  R.formalRoles = [...$('#shx-panel-find select[aria-label="말한 쪽"]').options].map(o=>o.textContent);
  $('.shx-hit').click(); await pause(30);
  R.hitRoute = location.hash.startsWith('#/sessions/c1') && new URLSearchParams(location.hash.split('?')[1]).get('q')==='검색';
  location.hash='#/sessions'; await APP.renderSessions(host); await wait(() => $('.shx-tr')); $('.shx-tr').click(); await pause(20);
  R.sessionRoute = location.hash.startsWith('#/sessions/c1');
  host.replaceChildren(); location.hash='#/sources'; APP.openSources(host,()=>location.hash); await wait(() => $$('.v2-srl-row').length===2);
  R.sourceInitial = location.hash==='#/sources' && shown($('.v2-srl')) && !shown($('.v2-src-reader'));
  R.sourceListHeight = $('.v2-srl').offsetHeight===host.offsetHeight;
  $('.v2-srl-row').click(); await wait(() => $('.v2-src.has-selection')); await wait(()=>$('.v2-src-h1'));
  R.sourceDetail = !shown($('.v2-srl')) && shown($('.v2-src-reader')) && $('.v2-src-h1').textContent==='검토 자료';
  $('.v2-src-back').click(); await wait(()=>!$('.v2-src.has-selection')); R.sourceBack = location.hash==='#/sources' && shown($('.v2-srl'));
  $('.v2-src-filter').click();await wait(()=>document.querySelector('.pn-ctx-i'));
  const sortRow=[...document.querySelectorAll('.pn-ctx-i')].find(b=>b.querySelector('.pn-ctx-l').textContent==='이름순');sortRow.click();await wait(()=>location.hash.includes('sort=title'));await pause(60);
  R.sourceSort = reqs.some(u=>u.includes('/sources?')&&u.includes('sort=title')) && new URLSearchParams(location.hash.split('?')[1]).get('sort')==='title';
  const find=$('.v2-srl-search');find.focus();find.dispatchEvent(new CompositionEvent('compositionstart'));find.value='검';find.dispatchEvent(new Event('input'));await pause(350);
  R.noComposingSearch = !location.hash.includes('q=');
  find.value='검토';find.dispatchEvent(new CompositionEvent('compositionend'));await wait(()=>location.hash.includes('q='));await pause(30);
  R.sourceQuery = new URLSearchParams(location.hash.split('?')[1]).get('q')==='검토' && document.activeElement===$('.v2-srl-search');
  const parkedSourcesHash=location.hash;
  const detailRequests=()=>reqs.filter(u=>/\/sources\/\d+(?:$|\?)/.test(u)).length;
  const beforeInactiveDetail=detailRequests();
  host.hidden=true;location.hash='#/home';await pause(30);
  parent.postMessage({resize:1200},'*');await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));await pause(80);
  R.inactiveSourceRoute=location.hash==='#/home';
  R.inactiveSourceUnselected=!$('.v2-src.has-selection') && detailRequests()===beforeInactiveDetail;
  host.hidden=false;location.hash=parkedSourcesHash;APP.openSources(host,()=>location.hash);await pause(30);
  parent.postMessage({resize:320},'*');await pause(80);
  R.narrowNoOverflow = innerWidth===320 && document.documentElement.scrollWidth<=innerWidth && host.scrollWidth<=host.clientWidth;
  parent.postMessage({resize:1200},'*');await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));await pause(100);await wait(()=>$('.v2-src.has-selection'));
  R.desktopPanes = shown($('.v2-srl')) && shown($('.v2-src-reader'));
  const title=()=>$('.v2-src-h1')?.textContent;
  const go=async(h,ms=60)=>{location.hash=h;await pause(ms);};
  await go('#/sources/1');let open=APP.openSources(host,()=>location.hash);await wait(()=>title()==='검토 자료');
  const screen=$('.v2-src');open.again();R.sourceAgainSameRoute=$('.v2-src')===screen;
  open.close();await go('#/sources/2');R.sourceClosedIgnoresRoute=title()==='검토 자료';
  await go('#/sources/1');open=APP.openSources(host,()=>location.hash);await wait(()=>title()==='검토 자료');
  await go('#/sources/2');await wait(()=>title()==='운영 안내');R.sourceReopenedFollowsRoute=true;open.close();
  location.hash='#/sessions?tab=list';await APP.renderSessions(host);await wait(()=>$('.shx-tr'));
  R.desktopSessionPanes = shown($('.shx-head')) && shown($('.shx-pane')) && !shown($('.shx-mobile-head'));
  parent.postMessage({resize:320},'*');await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));await pause(40);
  const data={projects:[],sessions:[
   {id:'past-review',label:'검토할 아이폰 화면과 매우 긴 세션 이름',owned:true,projectId:null,stateKey:'off',stateLabel:'멈춤',live:false,alive:false,lastSeen:Date.now(),raw:{owner:'me',harness:'codex',labelSource:'human'}},
   {id:'past-old',label:'지난 운영 안내',owned:true,projectId:null,stateKey:'off',stateLabel:'멈춤',live:false,alive:false,lastSeen:Date.now()-45*86400000,raw:{owner:'me',harness:'codex',labelSource:'human'}}
  ],lists:[],folders:[],loadedAt:Date.now()};
  location.hash='#/archive';APP.renderPast(host,data,()=>{},document.createElement('aside'));await pause(80);await wait(()=>$$('.v2-bin-tbl.past .c-name').length===2);
  R.pastNoOverflow = host.scrollWidth<=host.clientWidth && getComputedStyle($('.v2-bin-tbl.past .c-name a')).fontSize==='16px';
  //  #6920 — 폰의 한 줄은 «이름 / 상태와 시각» 두 줄(한 줄 109px 로 불어났던 자리), 묶음 머리에는 프로젝트 이름이 보이고, 골라도 글자 «null» 이 서지 않는다.
  R.pastTwoLines = $('.v2-bin-tbl.past tbody tr:not(.g)').getBoundingClientRect().height<=68;
  R.pastGroupName = [...$$('.v2-bin-tbl.past tr.g .v2-bin-gt b')].every(b=>b.getBoundingClientRect().width>20);
  $('.v2-bin-tbl.past tbody tr:not(.g) input').click();await pause(30);
  R.pastPickedNoNull = !$('.v2-bin-selbar').hidden && !/null/.test($('.v2-bin-selbar').textContent) && /1개 선택/.test($('.v2-bin-selbar').textContent);
  $('.v2-bin-tbl.past tbody tr:not(.g) input').click();await pause(30);
  let pastSearch=$('.v2-bin-search');pastSearch.focus();pastSearch.value='검토';pastSearch.dispatchEvent(new Event('input'));
  R.pastSearch = $$('.v2-bin-tbl.past .c-name').length===1 && document.activeElement===pastSearch;
  pastSearch.value='';pastSearch.dispatchEvent(new Event('input'));
  const period=$('select[aria-label="기간"]');period.value='older';period.dispatchEvent(new Event('change'));
  R.pastPeriod = $$('.v2-bin-tbl.past .c-name').length===1 && $('.v2-bin-tbl.past .c-name').textContent.includes('지난 운영 안내');
  $('.v2-bin-tbl.past .c-kind').click();await pause(30);R.pastRowRoute=location.hash==='#/s/past-old';
  APP.renderSessAll(host,data,{onOpen:()=>{},onDismiss:()=>{},verdict:()=>null});
  R.manageBodyRemoved = !$('.v2-bin-fine');
  $('.v2-session-manage-menu summary').click();R.manageMenuPreserved=shown($('.v2-session-manage-menu a')) && $('.v2-session-manage-menu a').getAttribute('href')==='#/terminal';

 } catch(e){R.error=String(e.stack||e)}
 R.errors=errors;
 parent.postMessage({result:R},'*');
}
const inner = `<meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}\nhtml,body{margin:0;height:100%;overflow:hidden}#view{height:100%;padding:0;}</style><div id="view"></div><script id="bundle" type="text/plain">${bundle.replace(/<\/script/gi,'<\\/script')}</script><script>(${page.toString()})().catch(e=>parent.postMessage({result:{error:String(e),errors:[]}},'*'))</script>`;
const frameFile = 'phone-frame.html';
const html = `<iframe id="phone" style="width:390px;height:760px;border:0" src="${frameFile.split('/').pop()}"></iframe><script>const f=document.querySelector('iframe');addEventListener('message',e=>{if(e.data.resize){f.style.width=e.data.resize+'px'}if(e.data.result){const p=document.createElement('pre');p.textContent='ENDRESULT'+JSON.stringify(e.data.result);document.body.append(p)}});</script>`;
// Use real time: virtual-time DOM dumps do not deliver frame media-query changes reliably.
const server=createServer((req,res)=>{if(req.url==='/__runtime_breathe'){res.end('ok');return;}res.setHeader('content-type','text/html; charset=utf-8');res.end(req.url?.includes(frameFile.split('/').pop())?inner:html);});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const url='http://127.0.0.1:'+server.address().port;
const dir=mkdtempSync(path.join(tmpdir(),'phone-ui-6213-'));
const chrome=spawn(chromePath,['--headless','--no-sandbox','--disable-gpu','--no-first-run','--use-mock-keychain','--password-store=basic','--disable-background-networking','--remote-debugging-port=0','--window-size=1400,900','--user-data-dir='+dir,'about:blank'],{env:{...process.env,HOME:dir},stdio:['ignore','ignore','pipe']});
const chromeClosed=new Promise(r=>chrome.once('close',r));
let socket,out;
try {
 const endpoint=await new Promise((resolve,reject)=>{let err='';const timer=setTimeout(()=>reject(Error('Chrome startup timeout')),15000);chrome.stderr.on('data',c=>{err+=c;const m=err.match(/DevTools listening on (ws:\/\/[^\s]+)/);if(m){clearTimeout(timer);resolve(m[1]);}});chrome.once('exit',()=>reject(Error('Chrome exited')));});
 const port=new URL(endpoint).port;
 const targets=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
 socket=new WebSocket(targets.find(t=>t.type==='page').webSocketDebuggerUrl);
 await new Promise(r=>socket.once('open',r));
 let id=0;const pending=new Map();socket.on('message',buf=>{const m=JSON.parse(buf);if(m.id){const p=pending.get(m.id);pending.delete(m.id);if(m.error)p.reject(Error(m.error.message));else p.resolve(m.result);}});
 const call=(method,params={})=>new Promise((resolve,reject)=>{const n=++id;pending.set(n,{resolve,reject});socket.send(JSON.stringify({id:n,method,params}));});
 await call('Page.navigate',{url:url+'/page.html'});
 for(let i=0;i<300;i++){const r=await call('Runtime.evaluate',{expression:"document.querySelector('pre')?.textContent",returnByValue:true});if(r.result?.value?.startsWith('ENDRESULT')){out=r.result.value;break;}await new Promise(r=>setTimeout(r,50));}
} finally {
 socket?.close();chrome.kill('SIGKILL');server.closeAllConnections();await new Promise(r=>server.close(r));
 await chromeClosed;
 rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});
}
const match=(out||'').match(/ENDRESULT(\{[^<]+\})/);assert.ok(match,'runtime result marker');
const r=JSON.parse(match[1].replace(/&quot;/g,'"').replace(/&amp;/g,'&').replace(/&gt;/g,'>').replace(/&lt;/g,'<'));
assert.equal(r.error,undefined,JSON.stringify(r));assert.deepEqual(r.errors,[]);
for(const [name,value] of Object.entries(r)){if(name==='errors')continue;if(name==='formalRoles'){assert.deepEqual(value,['전체 메시지','사용자 메시지','AI 응답']);}else if(name==='font'){assert.equal(value,'17px');}else assert.equal(value,true,name+': '+JSON.stringify(r));console.log('ok '+name);}
console.log('phone sessions + sources runtime passed');
