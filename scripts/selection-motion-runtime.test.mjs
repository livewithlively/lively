import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { dumpDom, findChrome, readOut, WAIT_FOR_PAGE_RESULT_PATH } from './headless-chrome.mjs';

const chrome = findChrome();
assert.ok(chrome, '선택 표시의 실제 브라우저 검증에는 크롬이 필요합니다.');
const code = buildSync({ stdin: { resolveDir: process.cwd(), contents: "export {installSelectionMotion} from './web/lib/selection-motion.ts'" }, bundle: true, format: 'iife', globalName: 'M', write: false }).outputFiles[0].text;
const html = `<!doctype html><meta charset="utf-8"><img id="pending" src="${WAIT_FOR_PAGE_RESULT_PATH}" alt="" hidden>
<iframe style="width:402px;height:300px"></iframe><pre id="out">PENDING</pre><script>
const frame=document.querySelector('iframe');
const run=async()=>{
 const w=frame.contentWindow,d=frame.contentDocument,g=d.querySelector('.v2-seg');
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
 if(!indicator.hidden)throw Error('데스크톱에 표시가 남음');
 await assertQuiet();
 await resize(640);
 if(!isShown(indicator))throw Error('모바일 복귀 표시 없음');
 await assertQuiet();

 all.classList.remove('on');
 active.classList.add('on');
 await afterPaint();
 await assertQuiet();
 await Promise.all(indicator.getAnimations().map(animation=>animation.finished));
 const shown=indicator.getBoundingClientRect();
 const selected=active.getBoundingClientRect();
 if(['left','top','width','height'].some(key=>Math.abs(shown[key]-selected[key])>0.5))throw Error('새 선택에 표시가 옮겨오지 않음');
 if(writes===0)throw Error('숨김 변경을 한 번도 관측하지 못함');
};
frame.addEventListener('load',async()=>{
 let result;
 try{await run();result={ok:true};}catch(error){result={error:String(error)};}
 document.getElementById('out').textContent=JSON.stringify(result)+'END'+'RESULT';
 document.getElementById('pending').removeAttribute('src');
},{once:true});
frame.srcdoc=${JSON.stringify('<style>[hidden]{display:none!important}.v2-seg{display:flex;position:relative}.v2-seg button{width:80px;height:44px}.lv-selection-indicator{position:absolute;pointer-events:none}</style><div class="v2-seg"><button class="on">전체</button><button>진행 중</button></div><script>'+code+'</script>').replace(/</g,'\\u003c')};
</script>`;

// 가상 시간으로는 액자의 프레임과 화면 폭 변경이 제때 전달되지 않는다.
const result = readOut(await dumpDom(chrome, { html, prefix: 'selection-motion-', serve: true, realTime: true }));
assert.ok(result.text, result.out);
const value = JSON.parse(result.text);
assert.equal(value.ok, true, JSON.stringify(value));
console.log('선택 표시: 숨김·복귀·화면 폭 전환 후 반복 갱신 없음');
