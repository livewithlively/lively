// Spec cases: device facts, offline, hidden selection, retained login and overlay geometry.
import assert from 'node:assert/strict';
import path from 'node:path';
import { buildSync } from 'esbuild';
import { dumpDom, findChrome, readOut } from './headless-chrome.mjs';
const chrome = findChrome();
assert.ok(chrome, 'Chrome required for device-first Import verification');
const ROOT = process.env.SRC_ROOT || path.resolve(import.meta.dirname, '..');
const css = ['01-base.css','03-components.css','41-onboarding.css','57-connect-hub.css'].map(f=>path.join(ROOT,'public/styles',f));
const bundle = buildSync({stdin:{contents:"export {mountDeviceAiList} from './web/v2/import-device-ai.ts';",resolveDir:ROOT,loader:'ts'},bundle:true,format:'iife',globalName:'IMP',write:false,platform:'browser',logLevel:'silent'}).outputFiles[0].text;
async function run() {
  const r={errors:[]}; window.addEventListener('error',e=>r.errors.push(e.message)); window.addEventListener('unhandledrejection',e=>r.errors.push(String(e.reason)));
  const sleep=ms=>new Promise(z=>setTimeout(z,ms));
  let localCalls=0,starts=0,importCalls=0,currentId='this';
  const keys=['claude','codex','antigravity','cursor','grok'];
  const devices=[{id:'this',name:'My laptop',online:true,harnesses:['claude','codex'],logins:{claude:false,codex:false}},
    {id:'other',name:'Office',online:true,harnesses:['claude','grok'],logins:{claude:false}},
    {id:'third',name:'Third',online:true,harnesses:[],logins:{}},
    {id:'offline',name:'Sleeping',online:false,harnesses:['claude'],logins:{claude:true}},
    {id:'fourth',name:'Fourth',online:true,harnesses:['codex'],logins:{codex:true}}];
  window.fetch=async (url,init)=>{const p=new URL(String(url),location.href).pathname; if(p.endsWith('/ai-login/start'))starts++;
    return new Response(JSON.stringify(p.endsWith('/ai-accounts')?{accounts:keys.map(key=>({key,label:key,installed:true,loggedIn:false,scope:'member',appLogin:key==='codex'})),devices}:p.endsWith('/headless')?{needed:false}:p.endsWith('/ai-login/state')?{loggedIn:false,url:'https://auth.openai.com/codex/device',code:'TEST-ONLY',step:'open-url'}:{ok:true,state:'none'}),{headers:{'content-type':'application/json'}});};
  window.confirm=()=>true;
  window.livelyDesktop={computer:{state:async()=>({tools:[{id:'claude',installed:true}],node:{id:currentId,connected:true},gatewayUrl:location.origin}),onChange:()=>()=>{},aiLogin:()=>{importCalls++;return new Promise(()=>{});},aiPcLogin:()=>{localCalls++;return new Promise(()=>{});}}};
  const IMP=(new Function(document.getElementById('src').textContent+';return IMP;'))();
  const host=document.getElementById('cnhAiList'),selector=document.getElementById('devices');
  const list=IMP.mountDeviceAiList(host,selector,{esc:s=>String(s),noneText:'none',alive:()=>true,onRows(){},onEmpty(){}});
  await list.reload(); await sleep(50);
  const active=()=>host.querySelector('.cnh-device-cards:not([hidden])');
  const item=k=>[...active().querySelectorAll('.ob-ai-item')].find(w=>w.querySelector('.ob-oc-t').textContent==={claude:'Claude',codex:'ChatGPT',antigravity:'Gemini',cursor:'Cursor',grok:'Grok'}[k]);
  const pick=name=>[...selector.querySelectorAll('button')].find(b=>b.textContent.includes(name)).click();
  r.initial={tabs:selector.querySelectorAll('.cnh-device-tabs .cnh-device').length,cards:active().querySelectorAll('.ob-ai-card').length,which:active().dataset.device};
  const rect=n=>{const b=n.getBoundingClientRect();return {x:b.x,y:b.y,w:b.width,h:b.height,b:b.bottom,r:b.right};};
  r.cards=[...active().querySelectorAll('.ob-ai-card')].map(rect);
  const before=rect(document.getElementById('panel'));
  await list.focusPcLogin('this','codex');
  r.pcAction={selected:active().dataset.device, focus:document.activeElement.textContent, missing:item('grok').querySelector('.ob-ai-go').textContent, localCalls};
  item('codex').querySelector('button').click();await sleep(50);
  const panel=active().querySelector('.aiacct-login'); r.localCalls=localCalls;
  r.overlay={before,after:rect(document.getElementById('panel')),panel:rect(panel),files:rect(document.getElementById('files')),card:rect(item('codex').querySelector('.ob-ai-card'))};
  // Re-rendering the inner panel (retry/fallback) must restore its close control.
  const button=panel.querySelector('.cnh-ai-close');button.remove();await sleep(20);r.closeRestored=!!panel.querySelector('.cnh-ai-close');
  panel.querySelector('.cnh-ai-close').click();r.closed=panel.hidden;
  item('codex').querySelector('.ob-ai-card').click();r.same=panel===active().querySelector('.aiacct-login')&&!panel.hidden;r.reopenCalls=localCalls;
  devices[0].id='registered';currentId='registered';await list.reload();await sleep(30);r.registrationPreserved=panel===active().querySelector('.aiacct-login')&&!panel.hidden;
  await list.focusPcLogin('other','claude');
  r.hiddenDisplays=[...host.querySelectorAll('.cnh-device-cards[hidden]')].map(n=>getComputedStyle(n).display);
  r.office={id:active().dataset.device, focus:document.activeElement.textContent, grok:item('grok').textContent, signedIn:list.pcStatus('other','claude').loggedIn};
  item('claude').querySelector('button').click();await sleep(20);r.remote={guide:active().querySelector('.cnh-device-guide')?.textContent,starts,localCalls};
  selector.querySelector('.cnh-device-more').click();pick('Sleeping');await sleep(30);
  r.offline={id:active().dataset.device,disabled:active().querySelectorAll('.ob-ai-unavailable').length,buttons:active().querySelectorAll('.ob-ai-go').length,visible:[...selector.querySelectorAll('.cnh-device-tabs .cnh-device')].map(n=>n.textContent)};
  pick('이 컴퓨터');await sleep(20);item('codex').querySelector('.ob-ai-card').click();r.returnSame=panel===active().querySelector('.aiacct-login')&&!panel.hidden;r.returnCalls=localCalls;
  document.getElementById('panel').style.width='300px';await sleep(30);r.narrow=selector.scrollWidth<=selector.clientWidth+1;
  pick('중앙 컴퓨터');await sleep(30);r.central={on:active().querySelectorAll('.ob-ai-ok').length,cards:active().querySelectorAll('.ob-ai-card').length};item('codex').querySelector('.ob-ai-go').click();await sleep(100);r.centralRoute={starts,importCalls,localCalls};
  list.destroy();document.getElementById('out').textContent=JSON.stringify(r)+'ENDRESULT';
}
const page=`<!doctype html><html data-theme="light"><meta charset="utf-8">${css.map(f=>`<link rel="stylesheet" href="${path.basename(f)}">`).join('')}<style>body{margin:0}.cnh-device-menu{min-width:250px}</style><div class="cnh"><div class="cnh-scroll"><div class="cnh-wrap"><div class="cnh-duo"><section id="panel" data-sec="ai" class="cnh-panel"><div class="cnh-ph"><h2>AI</h2></div><p class="cnh-pd">기기마다 쓰는 AI로 로그인합니다.</p><div id="devices" class="cnh-device-selector"></div><div class="ob-root cnh-ai"><div id="cnhAiList"></div></div></section><section id="files" data-sec="files" class="cnh-panel"><div class="cnh-ph"><h2>파일</h2></div><p class="cnh-pd">파일과 폴더를 가져옵니다.</p><div class="cnh-fcols"><div class="cnh-fcol"><div class="cnh-drop">Files</div></div><div class="cnh-sync">폴더 동기화</div></div></section></div><section class="cnh-gal">Apps</section></div></div></div><pre id="out"></pre><script type="text/plain" id="src">${bundle.replace(/<\/script/gi,'<\\/script')}</script><script>(${run.toString()})().catch(e=>document.getElementById('out').textContent=JSON.stringify({fatal:String(e.stack)})+'ENDRESULT');</script>`;
const result=readOut(await dumpDom(chrome,{html:page,serve:true,copy:css,prefix:'import-device-',virtualTimeBudget:10000,timeoutMs:30000,args:[`--window-size=${process.env.TEST_WIDTH||1440},1000`]}));
const r=JSON.parse(result.text); console.log(JSON.stringify(r));
assert.deepEqual(r.errors,[]);assert.equal(r.initial.tabs,4);assert.equal(r.initial.cards,5);assert.equal(r.initial.which,'@this');
assert.ok(r.cards.every(c=>c.h===150&&c.y===r.cards[0].y));
assert.equal(r.localCalls,1);assert.ok(r.closed&&r.same&&r.closeRestored);assert.equal(r.reopenCalls,1);assert.ok(r.registrationPreserved);
assert.equal(r.overlay.before.h,r.overlay.after.h);assert.ok(r.overlay.panel.y>=r.overlay.card.b);assert.ok(r.overlay.panel.r<=r.overlay.files.x||r.overlay.panel.y>=r.overlay.files.b);
assert.deepEqual(r.pcAction,{selected:'@this',focus:'로그인',missing:'연결',localCalls:0});
assert.ok(r.hiddenDisplays.every(s=>s==='none'));assert.equal(r.office.id,'other');assert.equal(r.office.focus,'로그인');assert.equal(r.office.signedIn,false);assert.match(r.office.grok,/확인 안 됨/);
assert.match(r.remote.guide,/Office에서 Lively 앱을 열고.*\[로그인\]/);assert.equal(r.remote.starts,0);assert.equal(r.remote.localCalls,1);
assert.equal(r.offline.disabled,5);assert.equal(r.offline.buttons,0);assert.ok(r.offline.visible.some(t=>t.includes('Sleeping')));
assert.ok(r.returnSame);assert.equal(r.returnCalls,1);assert.ok(r.narrow);assert.deepEqual(r.central,{on:0,cards:5});assert.deepEqual(r.centralRoute,{starts:1,importCalls:0,localCalls:1});
console.log('import-device-ai-runtime: device selection, isolation, progress preservation and overlay geometry passed');
