// 세션 화면에서 셸의 토스트가 글을 치는 칸 바로 위, 오른쪽 끝에 서는지(#6919) 실제 크롬에서 잰다.
//  P1 터미널: 알려 준 입력칸 위에 선다  P2 입력칸이 자라면 따라간다  P3 가로줄이 잠깐 없는 것은 따르지 않는다  P4 드나드는 동안 입력칸 쪽을 잘라 낸다
//  P5 다 닫히면 그만 듣는다  P6 대화 보기: 입력칸 위에 선다  P7 세션 화면이 아니면 원래 자리(오른쪽 아래)다
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildSync } from 'esbuild';
import { dumpDom, findChrome, readOut, WAIT_FOR_PAGE_RESULT_PATH } from './headless-chrome.mjs';

const chrome = findChrome();
assert.ok(chrome, '토스트 자리의 실제 브라우저 검증에는 크롬이 필요합니다.');
const code = buildSync({ stdin: { resolveDir: process.cwd(), contents: "export {toast} from './web/lib/overlay.ts'" }, bundle: true, format: 'iife', globalName: 'M', write: false }).outputFiles[0].text;
const css = ['01-base', '03-components'].map((f) => readFileSync(`public/styles/${f}.css`, 'utf8')).join('\n');
const html = `<!doctype html><meta charset="utf-8"><img id="pending" src="${WAIT_FOR_PAGE_RESULT_PATH}" alt="" hidden><style>${css}
 body{margin:0} .sc-wrap{position:absolute;left:100px;top:50px;width:600px;height:500px} .sc-wrap>*{display:block;border:0;width:100%;height:100%} .livc-scroller{height:400px;background:#eee}</style>
<div id="host"></div><div id="toasts"></div><pre id="out">PENDING</pre>
<script>${code.replace(/<\/script/g, '<\\/script')}</script><script>
const out={}, host=document.getElementById('host'), box=document.getElementById('toasts'), sleep=ms=>new Promise(r=>setTimeout(r,ms));
const show=()=>{ M.toast('저장했습니다.',false,60000); return box.lastElementChild; };
const rest=el=>{ for(const a of el.getAnimations()) a.finish(); const r=el.getBoundingClientRect(); return {bottom:Math.round(r.bottom),right:Math.round(innerWidth-r.right)}; };
const shut=async()=>{ for(const e of [...box.children]) e.querySelector('.toast-x').click(); await sleep(260); };
const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
const run=async()=>{
 host.innerHTML='<div class="sc-wrap"><iframe class="sc-term-frame"></iframe></div>'; await sleep(80);
 const w=host.querySelector('iframe').contentWindow, hears=new Set(); let spot={side:'input',y:420,right:590,gap:8,line:true};
 w.livelyNoticeSpot=()=>spot; w.livelyNoticeWatch=f=>{ hears.add(f); return ()=>hears.delete(f); };
 const tell=async()=>{
   hears.forEach(f=>f());
   await frame(); // 알림이 위치를 다시 잴 프레임을 먼저 예약했다.
 };
 let el=show(); out.p4={under:(()=>{ const r=el.getBoundingClientRect(), hit=document.elementFromPoint(r.left+100,50+420+4); return !!(hit&&box.contains(hit)); })(),start:el.getBoundingClientRect().bottom};
 out.p1={...rest(el),edge:innerWidth-690,hears:hears.size};
 spot={...spot,y:360}; await tell(); out.p2=rest(el);
 spot={side:'input',y:480,right:590,gap:8,line:false}; await tell(); out.p3={lineMissing:rest(el).bottom};
 spot={side:'bottom',y:500,right:600,gap:12,line:false}; await tell(); out.p3.bottomMode=rest(el).bottom;
 await shut(); out.p5={hears:hears.size};
 host.innerHTML='<div class="sc-wrap"><div class="sc-chat"><div class="livc-scroller"></div><div class="livc-foot">입력칸</div></div></div>';
 el=show(); out.p6={...rest(el),edge:innerWidth-700+16};
 const scroller=host.querySelector('.livc-scroller');
 await new Promise(resolve=>{
   const observer=new ResizeObserver(([entry])=>{
     if(entry.contentRect.height!==340) return;
     observer.disconnect();
     resolve();
   });
   observer.observe(scroller);
   scroller.style.height='340px';
 });
 // 어느 높이 관찰자가 먼저 통지를 받든 알림이 예약한 위치 갱신까지 기다린다.
 await frame();
 await frame();
 out.p6.grown=rest(el).bottom; await shut();
 host.innerHTML=''; el=show(); out.p7={...rest(el),h:innerHeight,cut:box.style.clipPath};
};
run().then(()=>{},e=>{out.error=String(e&&e.stack||e);}).then(()=>{ document.getElementById('out').textContent=JSON.stringify(out)+'END'+'RESULT'; document.getElementById('pending').removeAttribute('src'); });
</script>`;
const got = readOut(await dumpDom(chrome, { html, prefix: 'toast-spot-', serve: true, realTime: true, args: ['--window-size=1000,800'] }));
assert.ok(got.text, got.out);
const r = JSON.parse(got.text);
assert.ok(!r.error, r.error);
assert.deepEqual([r.p1.bottom, r.p1.right, r.p1.hears], [50 + 420 - 8, r.p1.edge, 1], 'P1 ' + JSON.stringify(r.p1));
assert.equal(r.p2.bottom, 50 + 360 - 8, 'P2 ' + JSON.stringify(r.p2));
assert.deepEqual(r.p3, { lineMissing: 50 + 360 - 8, bottomMode: 50 + 360 - 8 }, 'P3 ' + JSON.stringify(r.p3));
assert.ok(r.p4.start > 50 + 420 && !r.p4.under, 'P4 들어오는 동안 입력칸을 덮었다 ' + JSON.stringify(r.p4));
assert.equal(r.p5.hears, 0, 'P5');
assert.deepEqual([r.p6.bottom, r.p6.right, r.p6.grown], [50 + 400 - 8, r.p6.edge, 50 + 340 - 8], 'P6 ' + JSON.stringify(r.p6));
assert.deepEqual([r.p7.bottom, r.p7.right, r.p7.cut], [r.p7.h - 24, 24, ''], 'P7 ' + JSON.stringify(r.p7));
console.log('ok  세션 화면의 토스트 자리 — 입력칸 위 · 따라가기 · 잘라 내기 · 대화 보기 · 원래 자리');
