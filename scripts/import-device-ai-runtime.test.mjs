// Spec cases: device facts, offline, hidden selection, retained login and overlay geometry.
import assert from 'node:assert/strict';
import path from 'node:path';
import { buildSync } from 'esbuild';
import { CONNECT_CSS, livelyNames } from "./app-ui-load.mjs";
import { dumpDom, findChrome, readOut } from './headless-chrome.mjs';
const chrome = findChrome();
assert.ok(chrome, 'Chrome required for device-first Import verification');
const ROOT = process.env.SRC_ROOT || path.resolve(import.meta.dirname, '..');
const css = ['01-base.css','03-components.css','41-onboarding.css',CONNECT_CSS].map(f=>path.join(ROOT,'public/styles',f));
const bundle = buildSync({stdin:{contents:"export {mountDeviceAiList} from './apps/builtin/connect/ui/device-ai.ts';",resolveDir:ROOT,loader:'ts'},bundle:true,format:'iife',globalName:'IMP',alias:livelyNames(ROOT),write:false,platform:'browser',logLevel:'silent'}).outputFiles[0].text;
async function run() {
  const r={errors:[]}; window.addEventListener('error',e=>r.errors.push(e.message)); window.addEventListener('unhandledrejection',e=>r.errors.push(String(e.reason)));
  const sleep=ms=>new Promise(z=>setTimeout(z,ms));
  let localCalls=0,starts=0,importCalls=0,currentId='this',holdFacts=null;
  const keys=['claude','codex','antigravity','cursor','grok'];
  const devices=[{id:'this',name:'My laptop',online:true,harnesses:['claude','codex'],logins:{claude:false,codex:false}},
    {id:'other',name:'Office',online:true,harnesses:['claude','codex','grok'],logins:{claude:true,codex:false}},
    {id:'third',name:'Third',shared:true,mine:false,memberProfile:true,online:true,harnesses:[],logins:{}},
    {id:'offline',name:'Sleeping',online:false,harnesses:['claude'],logins:{claude:true}},
    {id:'fourth',name:'Fourth',online:true,harnesses:['codex'],logins:{codex:true}}];
  const actions=[];
  window.fetch=async (url,init)=>{const p=new URL(String(url),location.href).pathname; if(p.endsWith('/ai-login/start'))starts++;
    if (p.endsWith('/ai-accounts/device')) {
      const {node,ai,action,code}=JSON.parse(init.body);
      actions.push([node,ai,action]);
      if (!JSON.parse(init.body).memberProfile || node!=='third') throw Error('misrouted');
      const d=devices.find(x=>x.id===node);
      let out={state:'done'};
      if(action==='install') {d.harnesses.push(ai);d.logins[ai]=false;}
      if(action==='login') out=ai==='claude'?{state:'running',url:'https://claude.ai/oauth/authorize',paste:true}:{state:'running',url:'https://auth.openai.com/codex/device',code:'DEMO-ONLY'};
      if(action==='submit'&&code==='fixture'&&ai==='claude'||action==='poll'&&ai==='codex')d.logins[ai]=true;
      if(action==='logout')d.logins[ai]=false;
      return new Response(JSON.stringify(out),{headers:{'content-type':'application/json'}});
    }
    if(p.endsWith('/ai-accounts')&&holdFacts)await holdFacts;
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

  // Step the first pointer animation before retargeting, without depending on wall-clock cadence.
  const track=selector.querySelector('.cnh-device-tabs');
  const plate=track.querySelector('.cnh-device-plate');
  const tab=id=>track.querySelector(`[data-device-id="${id}"]`);
  const tap=id=>tab(id).dispatchEvent(new MouseEvent('click',{bubbles:true,detail:1}));
  let releaseFacts;
  holdFacts=new Promise(resolve=>{releaseFacts=resolve;});
  const from=plate.getBoundingClientRect().left;
  tap('other');
  const first=plate.getAnimations()[0];
  first.pause(); first.currentTime=65;
  const mid=plate.getBoundingClientRect().left;
  tap('third');
  const second=plate.getAnimations()[0];
  second.pause(); second.currentTime=0;
  r.slider={moved:mid>from,retargeted:Math.abs(plate.getBoundingClientRect().left-mid)<1,
    canceled:first.playState==='idle',selected:active().dataset.device};
  await sleep(0);
  r.firstSwitchCards=active().querySelectorAll('.ob-ai-card').length;
  holdFacts=null; releaseFacts();
  tab('third').dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,key:'Home'}));
  r.slider.keyboard={selected:active().dataset.device,focussed:document.activeElement===tab('@this'),
    aligned:Math.abs(plate.getBoundingClientRect().left-tab('@this').getBoundingClientRect().left)<1,
    animations:plate.getAnimations().length};
  await list.reload(); await sleep(30);
  r.slider.keptFocus=document.activeElement===tab('@this');
  const before=rect(document.getElementById('panel'));
  await list.focusPcLogin('this','codex');
  r.pcAction={selected:active().dataset.device, focus:document.activeElement.textContent, missing:item('grok').querySelector('.ob-ai-soon').textContent, localCalls};
  item('codex').querySelector('button').click();await sleep(50);
  const panel=active().querySelector('.aiacct-login'); r.localCalls=localCalls;
  r.overlay={before,after:rect(document.getElementById('panel')),panel:rect(panel),files:rect(document.getElementById('files')),card:rect(item('codex').querySelector('.ob-ai-card'))};
  // Re-rendering the inner panel (retry/fallback) must restore its close control.
  const button=panel.querySelector('.cnh-ai-close');button.remove();await sleep(20);r.closeRestored=!!panel.querySelector('.cnh-ai-close');
  panel.querySelector('.cnh-ai-close').click();r.closed=panel.hidden;
  item('codex').querySelector('.ob-ai-card').click();r.same=panel===active().querySelector('.aiacct-login')&&!panel.hidden;r.reopenCalls=localCalls;
  devices[0].id='registered';currentId='registered';await list.reload();await sleep(30);r.registrationPreserved=panel===active().querySelector('.aiacct-login')&&!panel.hidden;
  pick('Office');await sleep(30);r.hiddenDisplays=[...host.querySelectorAll('.cnh-device-cards[hidden]')].map(n=>getComputedStyle(n).display);r.office={on:!!item('claude').querySelector('.ob-ai-ok'),grok:item('grok').textContent};
  r.office.login=item('codex').querySelector('button').textContent;
  item('codex').querySelector('button').click();await sleep(20);r.remote={guide:!!active().querySelector('.cnh-device-guide'),starts,localCalls};
  selector.querySelector('.cnh-device-more').click();pick('Sleeping');await sleep(30);
  r.offline={id:active().dataset.device,disabled:active().querySelectorAll('.ob-ai-unavailable').length,buttons:active().querySelectorAll('.ob-ai-go').length,visible:[...selector.querySelectorAll('.cnh-device-tabs .cnh-device')].map(n=>n.textContent)};
  pick('이 컴퓨터');await sleep(20);item('codex').querySelector('.ob-ai-card').click();r.returnSame=panel===active().querySelector('.aiacct-login')&&!panel.hidden;r.returnCalls=localCalls;
  const more=selector.querySelector('.cnh-device-more');
  more.click();
  const menu=()=>selector.querySelector('.cnh-device-menu');
  r.menu={focused:menu().contains(document.activeElement),expanded:more.getAttribute('aria-expanded')};
  document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,key:'Escape'}));
  r.menu.escape=!menu()&&document.activeElement===more&&more.getAttribute('aria-expanded')==='false';
  more.click();
  devices.splice(devices.findIndex(d=>d.id==='offline'),1);
  await list.reload();await sleep(30);
  r.menu.refresh=!menu()&&document.activeElement===more&&active().dataset.device==='@this';
  document.getElementById('panel').style.width='300px';await list.reload();await sleep(50);
  const inside=(element,outer)=>{const a=rect(element),b=rect(outer);return a.w>0&&a.x>=b.x&&a.r<=b.r;};
  r.narrow=selector.scrollWidth<=selector.clientWidth+1&&track.scrollWidth<=track.clientWidth+1&&[...track.querySelectorAll('button')].every(b=>inside(b,track));
  more.click();
  const central=menu().querySelector('[data-device-id="third"]');
  r.centralAvailable=!!selector.querySelector('[data-device-id="@central"]');
  if (!central?.textContent.includes('공유받음') || !menu().textContent.includes('온라인')) throw Error('shared device missing');
  if(!central) throw new Error(JSON.stringify({width:selector.clientWidth,tabs:[...track.querySelectorAll('button')].map(b=>b.dataset.deviceId),menu:menu().textContent}));
  r.narrowMenu=inside(central,selector);
  const bounds=central.getBoundingClientRect();
  r.narrowHit=document.elementFromPoint(bounds.left+bounds.width/2,bounds.top+bounds.height/2)?.closest('button')===central;
  central.click();await sleep(30);r.narrowSelected=active().dataset.device;
  devices.find(x=>x.id==='third').remoteAi=true;
  await list.reload();
  r.phases=[];
  for(const provider of ['claude','codex']){
    const action=()=>item(provider).querySelector('.ob-ai-go,.cnh-account-open');
    r.phases.push(action().textContent);
    action().click();await sleep(50);
    const confirm=()=>[...document.querySelectorAll('.ov-confirm button')].find(b=>['설치','로그아웃','로그인'].includes(b.textContent));
    if(!document.querySelector('.ov-confirm')?.textContent.includes('Third'))throw Error('install target');
    confirm().click();await sleep(150);
    r.phases.push(action().textContent);
    action().click();await sleep(100);
    if(!document.querySelector('.ov-confirm')?.textContent.includes('Third'))throw Error('shared profile consent');
    confirm().click();await sleep(100);
    const form=item(provider).querySelector('.cnh-remote-login');
    //  #6631 — 다른 컴퓨터 로그인 칸도 이 컴퓨터의 칸과 같은 번호 걸음 · 같은 입력칸 · 같은 단추다(옛 칸은 맨 입력칸 · 글자 단추였다).
    (r.look||=[]).push({provider,guide:form.classList.contains('ob-guide'),steps:form.querySelectorAll('.ob-guide-steps > .ob-gs').length,
      title:form.querySelector('.cnh-remote-title')?.textContent,input:form.querySelector('input')?.className||null,
      buttons:[...form.querySelectorAll('.ob-guide-steps .btn')].map(b=>b.textContent),open:!form.querySelector('.ob-gs-open')?.hidden,
      foot:form.querySelector('.aiacct-foot .ob-linkbtn')?.textContent});
    if(provider==='claude'){form.querySelector('.ob-gs-in').value='fixture';form.querySelector('.ob-gs-put').click();}
    else if(!form.querySelector('.aiacct-code')?.textContent.includes('DEMO-ONLY'))throw Error('device code');
    await sleep(1600);
    r.phases.push(action().textContent);
    action().click();await sleep(40);
    document.querySelector('.cnh-account-out').click();await sleep(50);
    const text=document.querySelector('.ov-confirm')?.textContent||'';
    if(!text.includes('Third')||!text.includes(provider==='claude'?'Claude':'ChatGPT'))throw Error('logout target');
    confirm().click();await sleep(160);
    r.phases.push(action().textContent);
  }
  r.actions=actions;
  list.openCentral('codex');await sleep(100);r.central={on:active().querySelectorAll('.ob-ai-ok').length,cards:active().querySelectorAll('.ob-ai-card').length};r.centralRoute={starts,importCalls,localCalls};
  document.getElementById('panel').style.width='720px';
  await sleep(50);
  currentId='third';
  await list.reload();
  const allTabIds=()=>{
    if(!menu())more.click();
    const ids=[...selector.querySelectorAll('[data-device-id]')].map(b=>b.dataset.deviceId);
    if(menu())more.click();
    return ids;
  };
  const sharedIds=allTabIds();
  if(sharedIds.includes('@this') || !sharedIds.includes('third'))throw Error("shared computer mapped to owner");
  devices.splice(devices.findIndex(d=>d.id==='third'),1);
  await list.reload();
  const revokedIds=allTabIds();
  if(revokedIds.includes('@this') || revokedIds.includes('third'))throw Error("revoked device became local");
  list.destroy();
  delete window.livelyDesktop;
  for (const device of devices) device.online=false;
  const browserList=IMP.mountDeviceAiList(host,selector,{esc:s=>String(s),noneText:'none',alive:()=>true,onRows(){},onEmpty(){}});
  await browserList.reload();await sleep(30);
  r.browserFallback={device:active().dataset.device,centralListed:!!selector.querySelector('[data-device-id="@central"]'),canConnect:!!active().querySelector('.ob-ai-go')};
  browserList.destroy();
  //  #6707 — 도구가 없는 컴퓨터에 격리 실행이 있으면 그것을 먼저 고른다. 보는 사이에 준비가 끝나면 옮겨 가고, 사람이 고른 뒤에는 옮기지 않는다.
  let tools=[{id:'claude',detected:false}];
  window.livelyDesktop={computer:{state:async()=>({tools,node:{id:'pc',connected:true},gatewayUrl:location.origin}),onChange:()=>()=>{}}};
  const own={id:'pc',name:'W11',online:true,harnesses:[],logins:{}},guest={id:'guest-1',name:'W11 (격리)',online:true,remoteAi:true,harnesses:['claude','codex'],logins:{claude:false,codex:false},hostNode:'pc'};
  const open=async(...rows)=>{devices.splice(0,devices.length,...rows);const l=IMP.mountDeviceAiList(host,selector,{esc:s=>String(s),noneText:'none',alive:()=>true,onRows(){},onEmpty(){}});await l.reload();await sleep(30);return l;};
  const on=()=>active().dataset.device,again=async l=>{await l.reload();await sleep(30);};
  r.guest=[];let l=await open(own,guest);r.guest.push(on(),selector.querySelector('[aria-selected="true"]').textContent.includes('이 컴퓨터 (격리)'),item('claude').querySelector('button').textContent);l.destroy();
  l=await open(own);r.guest.push(on());devices.push(guest);await again(l);r.guest.push(on());pick('중앙 컴퓨터');await again(l);r.guest.push(on());l.destroy();
  l=await open(own);selector.querySelector('[data-device-id="@central"]').click();devices.push(guest);await again(l);r.guest.push(on());l.destroy();
  tools=[{id:'claude',detected:true}];l=await open(own,guest);r.guest.push(on());l.destroy();
  //  #6707 — 이 컴퓨터의 격리 실행에 도구를 받을 때는 앱이 제 창으로 묻는다. 화면이 먼저 묻지 않고, 그만두면 곧바로 닫는다. 다른 컴퓨터의 것이면 지금처럼 화면이 묻는다.
  tools=[{id:'claude',detected:false}];const bare={...guest,harnesses:['shell'],logins:{}};let says={ok:true};const told=[];
  window.livelyDesktop.guest={state:async()=>({node:'guest-1'}),enable:async()=>({ok:true}),onChange:()=>()=>{},tool:async id=>{told.push(id);return says;}};
  const send=window.fetch,posted=[];window.fetch=async(u,i)=>{if(!String(u).endsWith('/ai-accounts/device'))return send(u,i);const b=JSON.parse(i.body);posted.push([b.node,b.ai,b.action]);return new Response(JSON.stringify({state:'done'}),{headers:{'content-type':'application/json'}});};
  const press=async row=>{told.length=posted.length=0;const l=await open(own,{...row,harnesses:['shell']});pick(row.name.replace('W11','이 컴퓨터'));await sleep(20);item('claude').querySelector('button').click();await sleep(120);const box=document.querySelector('.ov-confirm'),out=[!!box,told.slice(),posted.map(x=>x[2]),!active().querySelector('.aiacct-login:not([hidden])')];[...document.querySelectorAll('.ov-confirm button')].find(b=>b.textContent==='취소')?.click();await sleep(60);l.destroy();return out;};
  r.oneAsk=[await press(bare)];says={ok:false,cancelled:true};r.oneAsk.push(await press(bare));says={ok:true};window.livelyDesktop.guest.state=async()=>({node:'guest-2'});r.oneAsk.push(await press(bare));
  //  몇 분 걸리는 설치를 지켜보는 동안 서버가 잠깐 답하지 못해도(504, 끊긴 회선) 실패로 끝내지 않는다. 서버가 거절한 것(409)은 되풀이하지 않는다.
  const shaky=async(...answers)=>{const asked=[];window.fetch=async(u,i)=>{if(!String(u).endsWith('/ai-accounts/device'))return send(u,i);const a=JSON.parse(i.body).action;asked.push(a);if(a!=='poll')return new Response(JSON.stringify({state:'running'}),{headers:{'content-type':'application/json'}});const x=answers.shift();if(x==='cut')throw new TypeError('Failed to fetch');return new Response(JSON.stringify(x===200?{state:'done'}:x===409?{error:'거절'}:null),{status:x,headers:{'content-type':'application/json'}});};
    window.livelyDesktop.guest.state=async()=>({node:'guest-1'});const l=await open(own,bare);pick('이 컴퓨터 (격리)');await sleep(20);item('claude').querySelector('button').click();await sleep(6500);const out=[asked.filter(a=>a!=='cancel'),active().querySelector('.ob-gs-fail:not([hidden])')?.textContent||''];l.destroy();return out;};
  r.shaky=[await shaky(504,'cut',200),await shaky(409,200)];
  document.getElementById('out').textContent=JSON.stringify(r)+'ENDRESULT';
}
const page=`<!doctype html><html data-theme="light"><meta charset="utf-8">${css.map(f=>`<link rel="stylesheet" href="${path.basename(f)}">`).join('')}<style>body{margin:0}</style><div class="cnh"><div class="cnh-scroll"><div class="cnh-wrap"><div class="cnh-duo"><section id="panel" data-sec="ai" class="cnh-panel"><div class="cnh-ph"><h2>AI</h2></div><p class="cnh-pd">기기마다 쓰는 AI로 로그인합니다.</p><div id="devices" class="cnh-device-selector"></div><div class="ob-root cnh-ai"><div id="cnhAiList"></div></div></section><section id="files" data-sec="files" class="cnh-panel"><div class="cnh-ph"><h2>파일</h2></div><p class="cnh-pd">파일과 폴더를 가져옵니다.</p><div class="cnh-fcols"><div class="cnh-fcol"><div class="cnh-drop">Files</div></div><div class="cnh-sync">폴더 동기화</div></div></section></div><section class="cnh-gal">Apps</section></div></div></div><pre id="out"></pre><script type="text/plain" id="src">${bundle.replace(/<\/script/gi,'<\\/script')}</script><script>(${run.toString()})().catch(e=>document.getElementById('out').textContent=JSON.stringify({fatal:String(e.stack)})+'ENDRESULT');</script>`;
const result=readOut(await dumpDom(chrome,{html:page,serve:true,copy:css,prefix:'import-device-',virtualTimeBudget:36000,timeoutMs:45000,args:[`--window-size=${process.env.TEST_WIDTH||1440},1000`]}));
const r=JSON.parse(result.text); console.log(JSON.stringify(r));
assert.deepEqual(r.errors,[]);
assert.deepEqual(r.phases,['설치','로그인','계정 관리','로그인','설치','로그인','계정 관리','로그인']);
assert.deepEqual(r.look,[
  {provider:'claude',guide:true,steps:3,title:'Third에서 Claude 로그인하기',input:'input ob-gs-in',buttons:['브라우저 열기 ↗','붙여넣기','넣기'],open:true,foot:'다시 시도'},
  {provider:'codex',guide:true,steps:3,title:'Third에서 ChatGPT 로그인하기',input:null,buttons:['브라우저 열기 ↗','복사'],open:true,foot:'다시 시도'}],
  'L1 다른 컴퓨터 로그인 칸 = 이 컴퓨터 칸과 같은 번호 걸음 · 입력칸 · 단추');
assert.deepEqual(r.actions,['claude','codex'].flatMap(k=>['install','login',k==='claude'?'submit':'poll','logout'].map(a=>['third',k,a])));assert.deepEqual(r.pcAction,{selected:'@this',focus:'설치',missing:'준비 중',localCalls:0});assert.equal(r.firstSwitchCards,5);assert.deepEqual(r.slider,{moved:true,retargeted:true,canceled:true,selected:'third',keyboard:{selected:'@this',focussed:true,aligned:true,animations:0},keptFocus:true});assert.equal(r.initial.tabs,4);assert.equal(r.initial.cards,5);assert.equal(r.initial.which,'@this');
assert.ok(r.cards.every(c=>c.h===150&&c.y===r.cards[0].y));
assert.equal(r.localCalls,1);assert.ok(r.closed&&r.same&&r.closeRestored);assert.equal(r.reopenCalls,1);assert.ok(r.registrationPreserved);
assert.equal(r.overlay.before.h,r.overlay.after.h);assert.ok(r.overlay.panel.y>=r.overlay.card.b);assert.ok(r.overlay.panel.r<=r.overlay.files.x||r.overlay.panel.y>=r.overlay.files.b);
assert.ok(r.hiddenDisplays.every(s=>s==='none'));assert.ok(r.office.on);assert.match(r.office.grok,/준비 중/);assert.equal(r.office.login,'로그인');assert.deepEqual(r.remote,{guide:true,starts:0,localCalls:1});
assert.equal(r.offline.disabled,2);assert.equal(r.offline.buttons,0);assert.ok(r.offline.visible.some(t=>t.includes('Sleeping')));
assert.ok(r.returnSame);assert.equal(r.returnCalls,1);assert.deepEqual(r.menu,{focused:true,expanded:'true',escape:true,refresh:true});assert.ok(r.narrow&&r.narrowMenu&&r.narrowHit&&r.centralAvailable);assert.equal(r.narrowSelected,'third');assert.deepEqual(r.central,{on:0,cards:5});assert.deepEqual(r.centralRoute,{starts:1,importCalls:0,localCalls:1});assert.deepEqual(r.browserFallback,{device:'@central',centralListed:true,canConnect:true});
assert.deepEqual(r.guest,['guest-1',true,'로그인','@this','guest-1','@central','@central','@this'],'격리 실행을 준비한 컴퓨터에서 처음 고르는 기기');
assert.deepEqual(r.oneAsk[0].slice(0,3),[false,['claude'],['install']],'이 컴퓨터의 격리 실행에 도구를 받을 때 두 번 묻는다');
assert.deepEqual(r.oneAsk[1],[false,['claude'],[],true],'앱의 창에서 그만뒀는데 설치하는 중이라고 한다');
assert.deepEqual(r.oneAsk[2].slice(0,3),[true,[],[]],'다른 컴퓨터의 격리 실행인데 묻지 않거나 이 컴퓨터의 앱에 시킨다');
assert.deepEqual(r.shaky[0],[['install','poll','poll','poll'],''],'잠깐 답이 없었을 뿐인데 설치에 실패했다고 한다');
assert.deepEqual(r.shaky[1][0],['install','poll']);assert.match(r.shaky[1][1],/거절/);
console.log('import-device-ai-runtime: device selection, isolation, progress preservation and overlay geometry passed');
