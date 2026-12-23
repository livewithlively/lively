// #6213: phone options render readable HTML; the same change handlers still produce RunPick.
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { dumpDom, findChrome, readOut } from './headless-chrome.mjs';

const ROOT = process.env.SRC_ROOT || path.resolve(import.meta.dirname, '..');
const chrome = findChrome();
if (!chrome) { console.log('skip Chrome 없음: 폰 실행 선택 메뉴 런타임 미실행'); process.exit(0); }
const bundle = buildSync({ stdin: { resolveDir: ROOT, contents: `export {createRunPicker} from './web/v2/run-picker.ts'; export {renderHome} from './web/v2/views.ts';` },
  bundle: true, format: 'iife', globalName: 'APP', write: false, define: { 'import.meta.url': JSON.stringify('file:///runtime.js') }, logLevel: 'error' }).outputFiles[0].text;
const css = ['01-base.css','03-components.css','40-v2.css','43-v2-topbar-search.css','47-v2-rail.css','50-mobile.css','90-dark.css']
  .map(name => readFileSync(path.join(ROOT,'public/styles',name),'utf8')).join('\n');
const inner = `<!doctype html><html data-theme="dark"><meta charset="utf-8"><style>${css.replace(/<\/style/gi,'<\\/style')}html,body{margin:0}#host{padding:16px}</style>
  <div id="host"></div><div id="toasts"></div><script>${bundle.replace(/<\/script/gi,'<\\/script')}</script>`;

async function page(inner) {
  const R={cases:[],errors:[]}, sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  for (const config of [{width:320,theme:'light'},{width:402,theme:'dark'},{width:640,theme:'dark'},{width:641,theme:'light'},{width:402,theme:'dark',empty:true}]) {
    const frame=document.createElement('iframe'); frame.style.cssText=`width:${config.width}px;height:750px;border:0;display:block`;
    frame.srcdoc=inner; document.body.append(frame); await new Promise(resolve=>frame.addEventListener('load',resolve,{once:true}));
    const W=frame.contentWindow,D=frame.contentDocument,A=W.APP,host=D.getElementById('host'),out={...config};
    D.documentElement.dataset.theme=config.theme;
    W.addEventListener('error',e=>R.errors.push(String(e.message))); W.addEventListener('unhandledrejection',e=>R.errors.push(String(e.reason)));
    const shown=n=>!!n?.getClientRects().length && W.getComputedStyle(n).visibility!=='hidden';
    const wait=async(fn,label)=>{for(let i=0;i<100;i++){if(fn())return;await sleep(20);}throw Error(label);};
    const json=o=>Promise.resolve(new W.Response(JSON.stringify(o),{headers:{'content-type':'application/json'}}));
    const codex={key:'codex',label:'Codex',flags:[{name:'--model',choices:['alpha','beta'],default:'alpha'},{name:'--effort',choices:['low','high'],default:'low'}],effortsByModel:{alpha:['low','high'],beta:['high']}};
    const claude={key:'claude',label:'Claude',flags:[{name:'--model',choices:['opus','sonnet'],default:'opus'},{name:'--effort',choices:['low','high'],default:'high'}]};
    const noFlags={key:'opencode',label:'OpenCode',flags:[]};
    const nodes=[{id:'pc',name:'내 컴퓨터',online:true,mine:true,harnesses:['codex','claude','opencode']},{id:'offline',name:'꺼진 컴퓨터',online:false,mine:true,harnesses:['codex']}];
    let writes=0,pendingNodeRefresh=null,holdNodeRefresh=false,nodeRefreshes=0;
    W.fetch=(url,options)=>{
      if(options?.method&&options.method!=='GET')writes++;
      if(String(url).includes('/terminal/config')){
        if(String(url).includes('?only=nodes')){
          nodeRefreshes++;
          if(holdNodeRefresh)return new Promise(resolve=>{pendingNodeRefresh=next=>resolve(json({nodes:next}));});
        }
        return config.empty?Promise.reject(Error('검토용 연결 실패')):json({harnesses:[codex,claude,noFlags],nodes,members:[]});
      }
      return json({accounts:[]});
    };
    W.localStorage.setItem('lively_term_create_prefs',JSON.stringify({harness:'codex'}));
    const prefsBefore=W.localStorage.getItem('lively_term_create_prefs');
    const changed=[],picker=A.createRunPicker({remember:false,onChange:value=>changed.push(value)});host.append(picker.el);
    const button=axis=>host.querySelector(`.v2-run-phone-button[data-run-axis="v2-run-${axis}"]`);
    const select=axis=>host.querySelector(`select.v2-run-${axis}`);
    const menu=()=>D.querySelector('.v2-run-phone-menu');
    const open=async axis=>{const b=button(axis);if(!b||!shown(b)||b.disabled)throw Error('축 입구 없음:'+axis);b.focus();b.click();await wait(()=>menu(),'메뉴 미표시:'+axis);return [...menu().querySelectorAll('[role="menuitemradio"]')];};
    const choose=async(axis,value)=>{const rows=await open(axis),row=rows.find(n=>n.dataset.value===value);if(!row||row.disabled)throw Error('고를 수 없는 값:'+axis+'/'+value);row.click();await sleep(30);};
    try {
      out.loading={text:button('prov')?.textContent.trim(),disabled:button('prov')?.disabled};
      picker.disable(true);
      await wait(()=>select('prov').options[0]?.textContent!=='불러오는 중…','카탈로그 응답'); await sleep(40);
      out.lockedDuringLoad=[...host.querySelectorAll('.v2-run-phone-button')].filter(shown).every(n=>n.disabled);picker.disable(false);
      out.controls={buttons:[...host.querySelectorAll('.v2-run-phone-button')].filter(shown).length,native:[...host.querySelectorAll('select.v2-run-sel')].filter(shown).length};
      if(config.width>640){R.cases.push(out);frame.remove();continue;}
      if(config.empty){out.unavailable={text:button('prov')?.textContent.trim(),disabled:button('prov')?.disabled,visibleAxes:out.controls.buttons};R.cases.push(out);frame.remove();continue;}
      out.buttonText=[...host.querySelectorAll('.v2-run-phone-button')].filter(shown).map(n=>n.textContent.trim());
      out.buttonNames=['node','prov','model','effort'].map(axis=>({name:button(axis).getAttribute('aria-label'),axis:select(axis).getAttribute('aria-label'),value:button(axis).querySelector('.v2-run-phone-label').textContent}));
      let rows=await open('node');
      out.nodeMenu={labels:rows.map(n=>n.textContent.trim()),checked:rows.filter(n=>n.getAttribute('aria-checked')==='true').map(n=>n.dataset.value),offlineDisabled:rows.find(n=>n.dataset.value==='offline')?.disabled,minHeight:Math.min(...rows.map(n=>n.getBoundingClientRect().height)),font:W.getComputedStyle(rows[0]).fontSize};
      const before=JSON.stringify(picker.value());
      menu().dispatchEvent(new W.KeyboardEvent('keydown',{key:'End',bubbles:true,cancelable:true}));out.endSkipsDisabled=!D.activeElement.disabled&&D.activeElement.dataset.value!=='offline';
      menu().dispatchEvent(new W.KeyboardEvent('keydown',{key:'Home',bubbles:true,cancelable:true}));out.homeFirst=D.activeElement===rows.find(n=>!n.disabled);
      menu().dispatchEvent(new W.KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}));out.arrowMoves=D.activeElement===rows.filter(n=>!n.disabled)[1];
      menu().dispatchEvent(new W.KeyboardEvent('keydown',{key:'Tab',bubbles:true,cancelable:true}));out.tabContained=menu().contains(D.activeElement);
      menu().dispatchEvent(new W.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));out.cancel={closed:!menu(),unchanged:JSON.stringify(picker.value())===before,focus:D.activeElement===button('node')};
      // Hold the actual on-open node request until a row has focus, then deliver changed availability.
      const now=W.Date.now.bind(W.Date);let clockOffset=0;W.Date.now=()=>now()+clockOffset;
      out.refreshedFocus=[];
      for(const change of ['unchanged','offline','removed']){
        clockOffset+=6000;holdNodeRefresh=true;pendingNodeRefresh=null;
        const initial=await open('node');await wait(()=>pendingNodeRefresh,'노드 재조회 미호출');
        const focused=initial.find(row=>row.dataset.value==='pc');focused.focus();
        const beforeRequests=nodeRefreshes;
        const next=change==='removed'?nodes.filter(node=>node.id!=='pc'):nodes.map(node=>node.id==='pc'&&change==='offline'?{...node,online:false}:node);
        holdNodeRefresh=false;pendingNodeRefresh(next);pendingNodeRefresh=null;
        await wait(()=>!focused.isConnected,'열린 메뉴 재조회 미반영');
        const fresh=[...menu().querySelectorAll('[role="menuitemradio"]')],pc=fresh.find(row=>row.dataset.value==='pc');
        out.refreshedFocus.push({change,requestDelivered:beforeRequests>0,inside:menu().contains(D.activeElement),value:D.activeElement.dataset.value,disabled:!!D.activeElement.disabled,pcPresent:!!pc,pcDisabled:!!pc?.disabled});
        menu().dispatchEvent(new W.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
        // Restore the source via its real refresh entry before testing the next transition.
        clockOffset+=6000;const restoring=await open('node');await wait(()=>!restoring[0].isConnected&&[...select('node').options].some(option=>option.value==='pc'&&!option.disabled),'노드 복구');
        menu().dispatchEvent(new W.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
      }
      // Exercise unavailable fallback candidates through the existing select value model.
      rows=await open('node');rows.find(row=>row.dataset.value==='pc').focus();
      const source=select('node'),savedOptions=[...source.options].map(option=>option.cloneNode(true));
      [...source.options].forEach(option=>{option.disabled=option.value!=='central';});picker.disable(false);
      out.noCheckedFocus={inside:menu().contains(D.activeElement),value:D.activeElement.dataset.value,disabled:!!D.activeElement.disabled};
      [...source.options].forEach(option=>{option.disabled=true;});picker.disable(false);
      out.noEnabledFocus={inside:menu().contains(D.activeElement),close:D.activeElement===menu().querySelector('.v2-run-phone-close')};
      source.replaceChildren(...savedOptions);picker.disable(false);menu().dispatchEvent(new W.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
      await choose('node','central');out.central=picker.value().node;
      await choose('model','beta');await choose('effort','high');out.flags=picker.value().flags;
      out.selectedNames={model:button('model').getAttribute('aria-label'),effort:button('effort').getAttribute('aria-label')};
      out.efforts=[...select('effort').options].map(n=>n.value);
      await choose('prov','claude');await choose('prov','codex');out.restored=picker.value().flags;
      await choose('prov','opencode');out.hiddenAxes={model:!shown(button('model')),effort:!shown(button('effort')),flags:picker.value().flags};
      await choose('prov','codex');await open('model');D.querySelector('.v2-run-phone-menu-back').click();out.outsideClosed=!menu();
      await open('model');picker.disable(true);out.locked={closed:!menu(),buttons:[...host.querySelectorAll('.v2-run-phone-button')].filter(shown).every(n=>n.disabled)};picker.disable(false);
      out.noRemember=W.localStorage.getItem('lively_term_create_prefs')===prefsBefore;out.changed=changed.length;out.writes=writes;
      await open('model');frame.style.width='641px';out.resizedWidth=W.innerWidth;
      // Virtual-time dumps can defer iframe resize delivery. The viewport really changed; deliver its resize event explicitly.
      W.dispatchEvent(new W.Event('resize'));await wait(()=>!menu(),'폭 변경 후 메뉴 잔존');out.desktopAfterResize={buttons:[...host.querySelectorAll('.v2-run-phone-button')].filter(shown).length,native:[...host.querySelectorAll('select.v2-run-sel')].filter(shown).length};
      frame.style.width=config.width+'px';await sleep(50);await open('model');picker.el.remove();await wait(()=>!menu(),'삭제 뒤 메뉴 잔존');out.detachedClosed=true;
      A.renderHome(host,{sessions:[],projects:[],folders:[],lists:[],loadedAt:Date.now()});await sleep(60);
      const parent=host.querySelector('.v2-phone-home-run-toggle');parent.click();await sleep(20);
      const child=host.querySelector('.v2-run-phone-button:not([hidden]):not(:disabled)');child.focus();child.click();await wait(()=>menu(),'홈 안 선택 메뉴');
      out.homeParentOpen=parent.getAttribute('aria-expanded')==='true';D.querySelector('.v2-run-phone-close').click();out.homeFocusRestored=D.activeElement===child&&parent.getAttribute('aria-expanded')==='true';
    } catch(error) {out.error=String(error.stack||error);}
    R.cases.push(out);frame.remove();
  }
  document.getElementById('out').textContent=JSON.stringify(R)+'ENDRESULT';
}
const html=`<!doctype html><meta charset="utf-8"><body><pre id="out">PENDING</pre><script>(${page.toString()})(${JSON.stringify(inner).replace(/</g,'\\u003c')}).catch(error=>document.getElementById('out').textContent=JSON.stringify({fatal:String(error.stack||error)})+'ENDRESULT');</script>`;
const dom=await dumpDom(chrome,{html,prefix:'run-picker-phone-',virtualTimeBudget:25000,args:['--window-size=900,1100']});
const result=readOut(dom);assert.notEqual(result.text,null,'런타임 결과 없음');const R=JSON.parse(result.text);if(process.env.DEBUG)console.log(JSON.stringify(R,null,2));assert.equal(R.fatal,undefined);assert.equal(R.cases.length,5);
for(const r of R.cases){
  const at=`${r.width}/${r.theme}${r.empty?'/empty':''}`;assert.equal(r.error,undefined,at);assert.ok(r.loading.disabled,at+' 로딩 잠금');assert.match(r.loading.text,/불러오는 중/,at+' 로딩 문구');assert.equal(r.lockedDuringLoad,true,at+' 로딩 중 입력 잠금 유지');
  if(r.width>640){assert.equal(r.controls.buttons,0,at+' 폰 버튼 숨김');assert.equal(r.controls.native,4,at+' 데스크톱 select 유지');continue;}
  if(r.empty){assert.deepEqual(r.unavailable,{text:'지난번 설정 그대로',disabled:true,visibleAxes:1},at+' 연결 실패 상태');continue;}
  assert.deepEqual(r.controls,{buttons:4,native:0},at+' 폰 HTML 선택기');assert.ok(r.buttonText.every(Boolean),at+' 빈 축 문구 없음');
  assert.ok(r.buttonNames.every(({name,axis,value})=>value&&name.includes(axis)&&name.includes(value)),at+' 닫힌 버튼이 축과 현재 값을 함께 읽음');
  assert.ok(r.nodeMenu.labels.every(Boolean)&&r.nodeMenu.labels.some(x=>x.includes('자동')),at+' 실제 옵션 이름');assert.deepEqual(r.nodeMenu.checked,[''],at+' 현재 선택');assert.equal(r.nodeMenu.offlineDisabled,true,at+' 꺼진 컴퓨터 잠금');assert.ok(r.nodeMenu.minHeight>=44,at+' 터치44');assert.equal(r.nodeMenu.font,'17px',at+' 글자17');
  assert.equal(r.endSkipsDisabled,true,at+' End는 잠긴 행 제외');assert.equal(r.homeFirst,true,at+' Home');assert.equal(r.arrowMoves,true,at+' 화살표 이동');assert.equal(r.tabContained,true,at+' Tab 초점 유지');assert.deepEqual(r.cancel,{closed:true,unchanged:true,focus:true},at+' 취소와 초점');
  assert.deepEqual(r.refreshedFocus,[
    {change:'unchanged',requestDelivered:true,inside:true,value:'pc',disabled:false,pcPresent:true,pcDisabled:false},
    {change:'offline',requestDelivered:true,inside:true,value:'',disabled:false,pcPresent:true,pcDisabled:true},
    {change:'removed',requestDelivered:true,inside:true,value:'',disabled:false,pcPresent:false,pcDisabled:false},
  ],at+' 열린 메뉴 비동기 노드 갱신 초점');
  assert.deepEqual(r.noCheckedFocus,{inside:true,value:'central',disabled:false},at+' 현재 선택이 잠겼으면 첫 사용 가능 행에 초점');
  assert.deepEqual(r.noEnabledFocus,{inside:true,close:true},at+' 사용 가능 행이 없으면 닫기에 초점');
  assert.equal(r.central,'',at+' 중앙 선택');assert.deepEqual(r.flags,{'--model':'beta','--effort':'high'},at+' 실제 RunPick');assert.deepEqual(r.efforts,['','high'],at+' 모델별 추론');assert.deepEqual(r.restored,r.flags,at+' AI별 현재 선택 보존');assert.deepEqual(r.hiddenAxes,{model:true,effort:true,flags:{}},at+' 없는 축 제외');
  assert.match(r.selectedNames.model,/Beta/,at+' 모델 변경을 접근성 이름에 반영');assert.match(r.selectedNames.effort,/높음/,at+' 추론 변경을 접근성 이름에 반영');
  assert.equal(r.outsideClosed,true,at+' 바깥 닫기');assert.deepEqual(r.locked,{closed:true,buttons:true},at+' 입력 잠금');assert.equal(r.noRemember,true,at+' remember false');assert.ok(r.changed>0,at+' 실제 change 배선');assert.equal(r.writes,0,at+' 서버 쓰기 없음');
  assert.deepEqual(r.desktopAfterResize,{buttons:0,native:4},at+' 폭 변경 복원');assert.equal(r.detachedClosed,true,at+' 메뉴 정리');assert.equal(r.homeParentOpen,true,at+' 홈 부모 유지');assert.equal(r.homeFocusRestored,true,at+' 홈 초점 복원');
}
assert.deepEqual(R.errors,[],'페이지 예외');
console.log('run-picker phone: 5개 폭·테마·실패 조건 통과');
