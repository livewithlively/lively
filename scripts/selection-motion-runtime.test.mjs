import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { dumpDom, findChrome, readOut } from './headless-chrome.mjs';

const chrome = findChrome();
assert.ok(chrome, '선택 표시의 실제 브라우저 검증에는 크롬이 필요합니다.');
const code = buildSync({ stdin: { resolveDir: process.cwd(), contents: "export {installSelectionMotion} from './web/lib/selection-motion.ts'" }, bundle: true, format: 'iife', globalName: 'M', write: false }).outputFiles[0].text;
const html = `<!doctype html><meta charset="utf-8"><iframe style="width:402px;height:300px"></iframe><pre id="out">PENDING</pre><script>
const frame=document.querySelector('iframe');
frame.srcdoc=${JSON.stringify('<style>[hidden]{display:none!important}.v2-seg{display:flex;position:relative}.v2-seg button{width:80px;height:44px}.lv-selection-indicator{position:absolute;pointer-events:none}</style><div class="v2-seg"><button class="on">전체</button><button>진행 중</button></div><script>'+code+'</script>').replace(/</g,'\\u003c')};
frame.onload=async()=>{try{
 const w=frame.contentWindow,d=frame.contentDocument,g=d.querySelector('.v2-seg');
 const pause=async()=>{for(let i=0;i<8;i++){await fetch('__LV_BREATHE_URL__');await new Promise(r=>setTimeout(r,20));}};
 let writes=0;new w.MutationObserver(rows=>writes+=rows.length).observe(g,{subtree:true,attributes:true,attributeFilter:['hidden']});
 w.M.installSelectionMotion(d);await pause();
 const indicator=g.querySelector('.lv-selection-indicator');if(!indicator||indicator.hidden)throw Error('최초 표시 없음');
 const settled=async()=>{await pause();const before=writes;await pause();if(writes!==before)throw Error('입력 없이 hidden 속성을 계속 변경함');};
 await settled();g.hidden=true;await settled();if(!indicator.hidden)throw Error('숨김 그룹의 표시가 남음');
 g.hidden=false;await pause();if(indicator.hidden)throw Error('그룹 복귀 표시 없음');
 frame.style.width='800px';await settled();if(!indicator.hidden)throw Error('데스크톱에 표시가 남음');
 frame.style.width='402px';await pause();if(indicator.hidden)throw Error('모바일 복귀 표시 없음');
 g.children[1].classList.remove('on');g.children[2].classList.add('on');await pause();await settled();
 document.getElementById('out').textContent=JSON.stringify({ok:true,writes})+'ENDRESULT';
}catch(e){document.getElementById('out').textContent=JSON.stringify({error:String(e)})+'ENDRESULT';}};
</script>`;
const result=readOut(await dumpDom(chrome,{html,prefix:'selection-motion-',virtualTimeBudget:5000}));
assert.ok(result.text,result.out);
const value=JSON.parse(result.text);
assert.equal(value.ok,true,JSON.stringify(value));
console.log('선택 표시: 숨김·복귀·화면 폭 전환 후 반복 갱신 없음');
