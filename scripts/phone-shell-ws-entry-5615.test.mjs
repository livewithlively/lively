// #5615 · #6213 — 실제 모듈·Chrome으로 폰의 이름 붙은 입구를 누른다.
// API만 검토 데이터다. 사양 엣지:320/390/430/640/641,계정사진·워크스페이스명 없음,
// workspace→메뉴→설정,계정→나,홈종→받은알림,독검색→입력→닫기,네이티브브리지없음.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dumpDom, findChrome } from './headless-chrome.mjs';
const ROOT=path.resolve(fileURLToPath(new URL('..',import.meta.url)));
const SRC_ROOT=path.resolve(process.env.LIVELY_SRC_ROOT||process.env.SRC_ROOT||ROOT);
const chrome=findChrome();

test('폰 워크스페이스·계정·홈 알림·검색 독의 이름과 실제 동작이 일치한다',{skip:!chrome&&'Chrome 없음:폰 입구 런타임 미실행'},async()=>{
  const bundle=buildSync({stdin:{resolveDir:SRC_ROOT,contents:`
    export {mountMobileChrome} from './web/v2/mobile.ts';
    export {renderHome} from './web/v2/views.ts';
    export {state} from './web/core.ts';
    export {registerWorkspaceMenu} from './web/v2/switcher.ts';
    export {openWorkspacePopover} from './web/v2/rail.ts';
    export {setOmniHooks} from './web/v2/omni.ts';
  `},bundle:true,format:'iife',globalName:'APP',write:false,define:{'import.meta.url':JSON.stringify('file:///runtime.js')},logLevel:'error'}).outputFiles[0].text;
  const css=['01-base.css','03-components.css','36-chat.css','40-v2.css','43-v2-topbar-search.css','46-v2-me.css','47-v2-rail.css','50-mobile.css','90-dark.css'].map(n=>readFileSync(path.join(SRC_ROOT,'public/styles',n),'utf8')).join('\n');
  const inner=`<!doctype html><html lang="ko" data-theme="light"><meta charset="utf-8"><style>${css.replace(/<\/style/gi,'<\\/style')}
    html,body{margin:0;height:100%}*{transition:none!important;animation:none!important}</style>
    <div id="v2-root" class="has-topbar topbar-web rail-mode no-aside"><nav class="v2-side" id="v2-side"></nav><main class="v2-main"><div class="v2-tabpane" id="home"></div></main><aside class="v2-aside" id="v2-aside"></aside></div>
    <script>window.fetch=async()=>new Response(JSON.stringify({entries:[],nodes:[],sessions:[],members:[],workspaces:[],notifications:[],unread:0}),{headers:{'Content-Type':'application/json'}});</script>
    <script>${bundle.replace(/<\/script/gi,'<\\/script')}</script>`;
  async function page(inner){
    const R={cases:[],errors:[]},sleep=ms=>new Promise(r=>setTimeout(r,ms));
    for(const cfg of [{width:320},{width:390},{width:430},{width:640},{width:390,fallback:true},{width:641}]){
      const f=document.createElement('iframe');f.style.cssText=`width:${cfg.width}px;height:874px;border:0;display:block`;f.srcdoc=inner;document.body.append(f);await new Promise(r=>f.addEventListener('load',r,{once:true}));
      const W=f.contentWindow,D=f.contentDocument,A=W.APP,out={...cfg};
      W.addEventListener('error',e=>R.errors.push(String(e.message)));W.addEventListener('unhandledrejection',e=>R.errors.push(String(e.reason)));
      const shown=n=>!!n?.getClientRects().length&&W.getComputedStyle(n).visibility!=='hidden';
      const box=n=>{const r=n.getBoundingClientRect();return{x:r.x,y:r.y,w:r.width,h:r.height,bottom:r.bottom};};
      const click=async(n,label)=>{if(!n||!shown(n))throw Error('보이지 않는 입구:'+label);const r=box(n),t=D.elementFromPoint(r.x+r.w/2,r.y+r.h/2);if(!t||!(t===n||n.contains(t)))throw Error('가려진 입구:'+label);n.click();await sleep(40);};
      const wait=async(fn,label)=>{for(let i=0;i<80;i++){if(fn())return;await sleep(20);}throw Error(label);};
      const avatar='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
      const data={projects:[],sessions:[],folders:[],lists:[],people:{},loadedAt:Date.now()};
      A.state.me={userId:'runtime-user',display_name:'검토 사용자',displayName:'검토 사용자',email:'runtime@example.test',org_name:cfg.fallback?'':'검토 워크스페이스',avatar:cfg.fallback?null:avatar,avatar_char:'검',workspace:{kind:'team'}};
      A.registerWorkspaceMenu(A.openWorkspacePopover);A.setOmniHooks({data:()=>data,open:href=>{W.location.hash=href;}});
      const root=D.getElementById('v2-root'),mc=A.mountMobileChrome(root,D.getElementById('v2-side'),D.getElementById('v2-aside'));
      const top=D.createElement('header');top.className='v2-topbar v2-topbar--web';root.prepend(top);top.append(mc.menuBtn,mc.asideBtn,mc.wsBtn,mc.appsBtn,mc.profileBtn);root.append(mc.scrim,mc.tabs);
      mc.setAside(false);mc.setRoute('#/');A.renderHome(D.getElementById('home'),data);await sleep(80);
      try{
        out.header={workspace:shown(mc.wsBtn),profile:shown(mc.profileBtn),apps:shown(mc.appsBtn),bell:shown(top.querySelector('.v2-mbar-bell')),search:shown(top.querySelector('.v2-omnib'))};out.dockShown=shown(D.querySelector('.v2-phone-dock'));
        if(cfg.width>640){R.cases.push(out);f.remove();continue;}
        out.workspaceName=mc.wsBtn.querySelector('.v2-mws-name')?.textContent;out.profileAvatar=cfg.fallback?mc.profileBtn.querySelector('.pava')?.textContent==='검':mc.profileBtn.querySelector('img')?.getAttribute('src')===avatar;out.targets=[box(mc.wsBtn),box(mc.profileBtn)];
        await click(mc.wsBtn,'워크스페이스');await wait(()=>D.querySelector('.v2-wspop[role="menu"]'),'워크스페이스 메뉴 미표시');
        const menu=D.querySelector('.v2-wspop[role="menu"]'),mb=box(menu);out.menu={label:menu.getAttribute('aria-label'),current:menu.querySelector('[aria-checked="true"] b')?.textContent,bottom:Math.round(mb.bottom),width:Math.round(mb.w)};
        await click([...menu.querySelectorAll('button')].find(n=>n.querySelector('b')?.textContent==='워크스페이스 설정'),'워크스페이스 설정');await wait(()=>D.querySelector('.v2wss[role="dialog"]'),'설정 미표시');out.settingsName=D.querySelector('.v2wss input[aria-label="워크스페이스 이름"]')?.value;
        await click(D.querySelector('.v2wss button[aria-label="닫기"]'),'설정 닫기');await click(mc.profileBtn,'내 프로필과 설정');await wait(()=>D.querySelector('.v2-mepop:not([hidden])'),'내 메뉴 미표시');
        const me=D.querySelector('.v2-mepop'),mr=box(me),pr=box(mc.profileBtn);out.profile={name:me.querySelector('.v2-mepop-me b')?.textContent,items:[...me.querySelectorAll('.v2-mepop-row')].map(n=>n.textContent),under:Math.abs(mr.y-(pr.y+pr.h))<=16,right:cfg.width-(mr.x+mr.w),inside:mr.x>=0};
        const capsule=mc.menuBtn.getBoundingClientRect();out.avatarInCapsule=Math.abs((capsule.top+capsule.bottom)/2-(box(mc.profileBtn.querySelector('.pava')).y+box(mc.profileBtn.querySelector('.pava')).h/2))<=1;
        await click(mc.profileBtn,'내 메뉴 닫기');out.profile.closedByAvatar=me.hidden;await click(mc.profileBtn,'내 메뉴');out.profile.focused=me.contains(D.activeElement);{const behind=D.createElement('button');let hits=0;behind.onclick=()=>hits++;D.getElementById('home').append(behind);const press=()=>{behind.dispatchEvent(new W.PointerEvent('pointerdown',{bubbles:true}));behind.click();};press();out.profile.closedOutside=me.hidden&&hits===0;press();out.profile.nextTapWorks=hits===1;behind.remove();}
        const bell=D.querySelector('#home .v2-home-eyebrow .v2-bell');out.homeBells=[...D.querySelectorAll('#home .v2-bell')].filter(shown).length;out.bellLabel=bell?.getAttribute('aria-label');await click(bell,'홈 알림');out.bellRoute=W.location.hash;W.location.hash='#/';mc.setRoute('#/');await sleep(40);
        D.activeElement?.blur();await sleep(40);
        const buttons=[...D.querySelectorAll('.v2-phone-dock button[data-page]')];out.dock=buttons.map(n=>[n.dataset.page,n.textContent.trim()]);await click(buttons.find(n=>n.dataset.page==='search'),'검색 독');await wait(()=>D.querySelector('.v2-omni input[aria-label="통합검색"]'),'검색 입력 미표시');
        const input=D.querySelector('.v2-omni input[aria-label="통합검색"]');out.search={focused:D.activeElement===input,visible:shown(input),name:input.getAttribute('aria-label')};await click(D.querySelector('.v2-omni button[aria-label="통합검색 닫기"]'),'검색 닫기');out.searchClosed=!D.querySelector('.v2-omni');out.homeRemains=shown(D.querySelector('#home .v2-home-launch'));
      }catch(e){out.error=String(e.stack||e);}
      R.cases.push(out);f.remove();
    }
    document.getElementById('out').textContent='RESULT'+JSON.stringify(R)+'ENDRESULT';
  }
  const html=`<!doctype html><meta charset="utf-8"><body><pre id="out">PENDING</pre><script>(${page.toString()})(${JSON.stringify(inner).replace(/</g,'\\u003c')});</script>`;
  const dom=await dumpDom(chrome,{html,prefix:'phone-ws-entry-',virtualTimeBudget:25000,args:['--window-size=800,1100']});
  const match=/RESULT(\{.*\})ENDRESULT/s.exec(dom.replace(/&quot;/g,'"').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&'));assert.ok(match,'런타임 결과 없음:'+dom.slice(-700));
  const R=JSON.parse(match[1]);if(process.env.DEBUG)console.log(JSON.stringify(R,null,2));assert.deepEqual(R.errors,[],'페이지 예외');assert.equal(R.cases.length,6);
  for(const r of R.cases){
    const at=r.width+'px'+(r.fallback?' fallback':'');assert.equal(r.error,undefined,at);
    if(r.width>640){assert.equal(r.header.workspace,false,at+' 워크스페이스 폰 전용');assert.equal(r.header.profile,false,at+' 프로필 폰 전용');assert.equal(r.dockShown,false,at+' 독 폰 전용');continue;}
    const name=r.fallback?'워크스페이스':'검토 워크스페이스';assert.equal(r.workspaceName,name,at+' 현재 이름');assert.equal(r.profileAvatar,true,at+' 현재 계정 얼굴');assert.deepEqual(r.header,{workspace:true,profile:true,apps:false,bell:false,search:false},at+' 상단 입구');assert.ok(r.targets.every(b=>b.w>=44&&b.h>=44),at+' 터치44');
    assert.deepEqual(r.menu,{label:'워크스페이스',current:name,bottom:874,width:r.width},at+' 현재 워크스페이스의 아래 메뉴');assert.equal(r.settingsName,name,at+' 설정 대상');assert.deepEqual(r.profile,{name:'검토 사용자',items:['내 설정','사용 가이드'],under:true,right:12,inside:true,closedByAvatar:true,focused:true,closedOutside:true,nextTapWorks:true},at+' 내 메뉴 — 얼굴 아래 · 나에 관한 셋만');assert.equal(r.avatarInCapsule,true,at+' 얼굴이 유리 묶음 가운데');
    assert.equal(r.homeBells,1,at+' 홈 알림 하나');assert.match(r.bellLabel,/확인할 것/);assert.equal(r.bellRoute,'#/inbox',at+' 알림 목적지');assert.deepEqual(r.dock,[['home','홈'],['sessions','세션'],['projects','프로젝트'],['sources','자료'],['search','검색']],at+' 독 이름과 목적지');assert.deepEqual(r.search,{focused:true,visible:true,name:'통합검색'},at+' 검색 입력 열기');assert.equal(r.searchClosed,true,at+' 검색 닫기');assert.equal(r.homeRemains,true,at+' 홈 보존');
  }
});
