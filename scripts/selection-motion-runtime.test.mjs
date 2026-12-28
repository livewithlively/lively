import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildSync } from 'esbuild';
import { dumpDom, findChrome, readOut, WAIT_FOR_PAGE_RESULT_PATH } from './headless-chrome.mjs';

//  모양(CSS)과 움직임(TS)의 목록이 어긋나면, 표시가 두 겹으로 겹치거나 아예 서지 않는다(#6920).
const css = readFileSync(new URL('../public/styles/91-controls.css', import.meta.url), 'utf8');
const ts = readFileSync(new URL('../web/lib/selection-motion.ts', import.meta.url), 'utf8');
const inTs = (name) => [...new RegExp(`export const ${name} = \\[([^\\]]+)\\]`).exec(ts)[1].matchAll(/'([\w-]+)'/g)].map((m) => m[1]).sort();
const inCss = (first) => [...new Set([...css.matchAll(new RegExp(`:is\\(#lv-ctl, (\\.${first}[^)]*)\\)\\s*\\{\\s*\\n\\s*position: relative; isolation`, 'g'))].flatMap((m) => m[1].split(',').map((c) => c.trim().slice(1))))].sort();
assert.deepEqual(inCss('v2-omni-tabs'), inTs('SEGMENTS'), '선택 탭 목록 — 91-controls.css 와 selection-motion.ts');
assert.deepEqual(inCss('aj-tabs'), inTs('PHONE_SEGMENTS'), '휴대폰 선택 탭 목록 — 91-controls.css 와 selection-motion.ts');

const chrome = findChrome();
assert.ok(chrome, '선택 표시의 실제 브라우저 검증에는 크롬이 필요합니다.');
const code = buildSync({ stdin: { resolveDir: process.cwd(), contents: "export {installSelectionMotion} from './web/lib/selection-motion.ts'" }, bundle: true, format: 'iife', globalName: 'M', write: false }).outputFiles[0].text;
const html = `<!doctype html><meta charset="utf-8"><img id="pending" src="${WAIT_FOR_PAGE_RESULT_PATH}" alt="" hidden>
<iframe style="width:402px;height:300px"></iframe><pre id="out">PENDING</pre><script>
const frame=document.querySelector('iframe');
const run=async()=>{
 const w=frame.contentWindow,d=frame.contentDocument,g=d.querySelector('.v2set-seg'),phoneOnly=d.querySelector('.aj-tabs');
 const [all,active]=g.querySelectorAll('button');
 const afterPaint=()=>new Promise(resolve=>w.requestAnimationFrame(()=>w.requestAnimationFrame(resolve)));
 const isShown=indicator=>indicator&&!indicator.hidden&&indicator.offsetWidth>0&&indicator.offsetHeight>0
   &&w.getComputedStyle(indicator).visibility==='visible';
 const resize=async width=>{
   const resized=new Promise(resolve=>w.addEventListener('resize',resolve,{once:true}));
   frame.style.width=width+'px';
   await resized;
   await afterPaint();
 };
 w.M.installSelectionMotion(d);
 await afterPaint();
 const indicator=g.querySelector('.lv-selection-indicator');
 if(!isShown(indicator))throw Error('최초 표시 없음');

 let writes=0;
 new w.MutationObserver(rows=>writes+=rows.length).observe(indicator,{attributes:true,attributeFilter:['hidden']});
 const assertQuiet=async()=>{
   // 숨김 변경이 다시 그리기를 예약한다면 다음 프레임에도 변경이 기록된다.
   const before=writes;
   await afterPaint();
   if(writes!==before)throw Error('입력 없이 hidden 속성을 계속 변경함');
 };
 await assertQuiet();

 g.hidden=true;
 await afterPaint();
 if(!indicator.hidden)throw Error('숨김 그룹의 표시가 남음');
 await assertQuiet();
 g.hidden=false;
 await afterPaint();
 if(!isShown(indicator))throw Error('그룹 복귀 표시 없음');
 await assertQuiet();

 await resize(641);
 if(!isShown(indicator))throw Error('컴퓨터 폭에서 표시가 사라짐');
 if(!phoneOnly.querySelector('.lv-selection-indicator').hidden)throw Error('컴퓨터의 밑줄 탭에 표시가 남음');
 await assertQuiet();
 await resize(640);
 if(!isShown(indicator)||!isShown(phoneOnly.querySelector('.lv-selection-indicator')))throw Error('모바일 복귀 표시 없음');
 await assertQuiet();

 all.classList.remove('on');
 active.classList.add('on');
 await afterPaint();
 await assertQuiet();
 await Promise.all(indicator.getAnimations().map(animation=>animation.finished));
 const shown=indicator.getBoundingClientRect();
 const selected=active.getBoundingClientRect();
 if(['left','top','width','height'].some(key=>Math.abs(shown[key]-selected[key])>0.5))throw Error('새 선택에 표시가 옮겨오지 않음');
 // 표시를 쥐고 옆으로 끌어 놓으면 놓은 자리의 것이 한 번만 골라진다.
 let picks=0;all.addEventListener('click',()=>{picks++;active.classList.remove('on');all.classList.add('on');});
 const at=el=>{const r=el.getBoundingClientRect();return {clientX:r.left+r.width/2,clientY:r.top+r.height/2,pointerId:7,isPrimary:true,button:0,bubbles:true};};
 active.dispatchEvent(new w.PointerEvent('pointerdown',at(active)));
 if(!g.classList.contains('is-pressing'))throw Error('쥔 표시가 없음');
 active.dispatchEvent(new w.PointerEvent('pointermove',at(all)));
 active.dispatchEvent(new w.PointerEvent('pointerup',at(all)));
 if(picks!==1||g.classList.contains('is-pressing'))throw Error('끌어 고르기 '+picks);
 // 끌지 않고 누르기만 하면 대신 누르지 않는다(원래 클릭이 그대로 간다).
 all.dispatchEvent(new w.PointerEvent('pointerdown',at(all)));
 all.dispatchEvent(new w.PointerEvent('pointerup',at(all)));
 if(picks!==1)throw Error('누르기만 했는데 또 골라짐');
 if(writes===0)throw Error('숨김 변경을 한 번도 관측하지 못함');
 // 고른 것이 없는 묶음 · 접힌 묶음 · 컴퓨터의 밑줄 탭이 있어도, 아무 일이 없으면 다시 그리지 않는다.
 const idle=async why=>{
   await new Promise(resolve=>setTimeout(resolve,450));   // 미끄러짐이 끝나기를 기다린다
   const real=w.requestAnimationFrame;let frames=0;
   w.requestAnimationFrame=fn=>{frames++;return real.call(w,fn);};
   await new Promise(resolve=>setTimeout(resolve,250));
   w.requestAnimationFrame=real;
   if(frames)throw Error(why+' — 입력 없이 '+frames+'번 다시 그림');
 };
 await idle('보통');
 all.classList.remove('on');active.classList.remove('on');await idle('고른 것이 없는 묶음');
 active.classList.add('on');g.hidden=true;await idle('접힌 묶음');
 g.hidden=false;await resize(641);await idle('컴퓨터의 밑줄 탭');
 // 선택지가 아주 많으면 그 묶음 안에서만 옆으로 밀린다.
 await resize(402);
 for(let i=0;i<14;i++){const b=d.createElement('button');b.textContent='선택지 '+i;g.append(b);}
 g.style.width='300px';await afterPaint();await afterPaint();
 if(!g.classList.contains('is-long'))throw Error('넘치는 묶음에 표시가 없음');
};
frame.addEventListener('load',async()=>{
 let result;
 try{await run();result={ok:true};}catch(error){result={error:String(error)};}
 document.getElementById('out').textContent=JSON.stringify(result)+'END'+'RESULT';
 document.getElementById('pending').removeAttribute('src');
},{once:true});
frame.srcdoc=${JSON.stringify('<style>[hidden]{display:none!important}.v2set-seg{display:flex;position:relative}.v2set-seg button{width:80px;height:44px}.lv-selection-indicator{position:absolute;pointer-events:none}</style><div class="v2set-seg"><button class="on">전체</button><button>진행 중</button></div><div class="aj-tabs" style="position:relative;display:flex"><button class="on">계획</button><button>스크럼</button></div><script>'+code+'</script>').replace(/</g,'\\u003c')};
</script>`;

// 가상 시간으로는 액자의 프레임과 화면 폭 변경이 제때 전달되지 않는다.
const result = readOut(await dumpDom(chrome, { html, prefix: 'selection-motion-', serve: true, realTime: true }));
assert.ok(result.text, result.out);
const value = JSON.parse(result.text);
assert.equal(value.ok, true, JSON.stringify(value));
assert.match(css, /\.is-long \{[^}]*overflow-x: auto/);
assert.match(css, /@media \(max-width: 1200px\) \{ :is\(#lv-ctl, \.cnh-fchips\) \{ display: none; \}/, '가져오기의 거르기 칩은 넓은 화면에서만 선다');
console.log('선택 표시: 숨김·복귀·화면 폭 전환 후 반복 갱신 없음');
