// 토스트의 움직임(#6919) — 언제 끊어도 지금 있는 자리에서 이어 간다. 기준: Emil Kowalski 스킬(gestures · interrupt-ui).
//  전환을 멈춰 세우고 정한 시각으로 옮긴 뒤 끊어 본다. 실제 프레임 속도에 기대지 않는다.
//  M1 들어오는 도중에 닫아도 튀지 않는다  M2 들어오는 도중에 잡아도 튀지 않고 손을 그대로 따른다  M3 둘째 손가락은 무시한다
//  M4 덜 밀고 놓으면 제자리로  M5 쓸어 넘기면 놓은 자리에서 이어 나간다  M6 나가는 전환이 지워지기 전에 끝난다  M7 움직임 줄이기에서는 옅어지기만 한다
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildSync } from 'esbuild';
import { dumpDom, findChrome, readOut, WAIT_FOR_PAGE_RESULT_PATH } from './headless-chrome.mjs';

const chrome = findChrome();
assert.ok(chrome, '토스트 움직임의 실제 브라우저 검증에는 크롬이 필요합니다.');
const root = process.env.TOAST_ROOT || process.cwd();   // 고치기 전 코드로 실패를 확인할 때만 바꾼다
const code = buildSync({ stdin: { resolveDir: root, contents: "export {toast} from './web/lib/overlay.ts'" }, bundle: true, format: 'iife', globalName: 'M', write: false }).outputFiles[0].text;
const css = ['01-base', '03-components'].map((f) => readFileSync(`${root}/public/styles/${f}.css`, 'utf8')).join('\n');
const still = css.replace(/\(prefers-reduced-motion: reduce\)/g, 'all').replace(/\(prefers-reduced-motion: no-preference\)/g, 'not all');   // 움직임 줄이기를 켠 화면

const html = `<!doctype html><meta charset="utf-8"><img id="pending" src="${WAIT_FOR_PAGE_RESULT_PATH}" alt="" hidden><style id="css"></style><div id="toasts"></div><pre id="out">PENDING</pre>
<script>${code.replace(/<\/script/g, '<\\/script')}</script><script>
const CSS=${JSON.stringify({ move: css, still }).replace(/</g, '\\u003c')}, sheet=document.getElementById('css'), box=document.getElementById('toasts'), out={};
Element.prototype.setPointerCapture=()=>{};   // 지어낸 포인터라 브라우저가 거절한다
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const show=(msg='저장했습니다.')=>{ M.toast(msg,false,60000); return box.lastElementChild; };
const at=(el,ms)=>{ for(const a of el.getAnimations()){ a.pause(); a.currentTime=ms; } };   // 전환을 ms 시점에 세운다
const pos=el=>{ const r=el.getBoundingClientRect(); return {x:r.left,y:r.top,o:+getComputedStyle(el).opacity}; };
const gap=(a,b)=>Math.max(Math.abs(a.x-b.x),Math.abs(a.y-b.y));
const ptr=(el,type,x,y,id=1)=>el.dispatchEvent(new PointerEvent(type,{bubbles:true,clientX:x,clientY:y,pointerId:id,button:0}));
const clear=async()=>{ for(const e of [...box.children]) e.querySelector('.toast-x').click(); await sleep(260); };
const run=async()=>{
 sheet.textContent=CSS.move;
 let el=show(); at(el,0); const from=pos(el); at(el,399.9); const rest=pos(el); at(el,120); const mid=pos(el);
 out.enter={travel:from.y-rest.y,h:el.offsetHeight,mid:mid.y-rest.y,ms:Math.max(...el.getAnimations().map(a=>a.effect.getTiming().duration))};
 el.querySelector('.toast-x').click(); out.m1={jump:gap(mid,pos(el)),fade:Math.abs(mid.o-pos(el).o)};
 out.m6={ms:Math.max(...el.getAnimations().map(a=>a.effect.getTiming().duration)),key:el.getAnimations().some(a=>a instanceof CSSAnimation)};
 await sleep(260); out.m6.gone=!el.isConnected;

 el=show(); at(el,120); const m2=pos(el); ptr(el,'pointerdown',100,100); ptr(el,'pointermove',100,112);
 at(el,120); const held=pos(el); out.m2={moved:held.y-m2.y};
 ptr(el,'pointerdown',300,300,2); ptr(el,'pointermove',300,380,2); at(el,120); out.m3={moved:pos(el).y-held.y};
 for(const a of el.getAnimations()) a.finish();
 await sleep(200); ptr(el,'pointerup',100,112); await sleep(320); out.m4={off:gap(pos(el),rest),alive:el.isConnected&&!el.hasAttribute('data-swipe-out')};

 ptr(el,'pointerdown',100,100); ptr(el,'pointermove',130,100); ptr(el,'pointermove',170,100); const let0=pos(el); ptr(el,'pointerup',170,100);
 out.m5={jump:gap(let0,pos(el)),key:el.getAnimations().some(a=>a instanceof CSSAnimation),out:el.hasAttribute('data-swipe-out')};
 at(el,150); out.m5.on=pos(el).x-let0.x; await sleep(260); out.m5.gone=!el.isConnected;

 el=show(); for(const a of el.getAnimations()) a.finish(); el.querySelector('.toast-x').click(); out.m6.ms=Math.max(...el.getAnimations().map(a=>a.effect.getTiming().duration));
 await clear(); sheet.textContent=CSS.still; await sleep(30);
 el=show(); at(el,0); const s0=pos(el); at(el,90); const s1=pos(el); for(const a of el.getAnimations()) a.finish(); const s2=pos(el);
 el.querySelector('.toast-x').click(); at(el,90); const s3=pos(el);
 out.m7={move:Math.max(gap(s0,s2),gap(s1,s2),gap(s3,s2)),fadeIn:s0.o<.05&&s1.o>.05&&s1.o<1,fadeOut:s3.o>0&&s3.o<1};
};
run().then(()=>{},e=>{out.error=String(e&&e.stack||e);}).then(()=>{ document.getElementById('out').textContent=JSON.stringify(out)+'END'+'RESULT'; document.getElementById('pending').removeAttribute('src'); });
</script>`;
const got = readOut(await dumpDom(chrome, { html, prefix: 'toast-motion-', serve: true, realTime: true }));
assert.ok(got.text, got.out);
const r = JSON.parse(got.text);
assert.ok(!r.error, r.error);
const say = (k) => k + ' ' + JSON.stringify(r[k]);
assert.ok(Math.abs(r.enter.travel - r.enter.h) < 2 && r.enter.mid > 4 && r.enter.ms === 400, '들어오는 길이 다르다 ' + say('enter'));
assert.ok(r.m1.jump < 1 && r.m1.fade < .05, 'M1 닫는 순간 튀었다 ' + say('m1'));
assert.ok(Math.abs(r.m2.moved - 12) < 1.5, 'M2 잡는 순간 튀었다(12px 만 움직여야 한다) ' + say('m2'));
assert.ok(Math.abs(r.m3.moved) < 1, 'M3 둘째 손가락이 끌었다 ' + say('m3'));
assert.ok(r.m4.off < 1 && r.m4.alive, 'M4 제자리로 돌아오지 않았다 ' + say('m4'));
assert.ok(r.m5.out && r.m5.jump < 1 && r.m5.on > 40 && r.m5.gone && !r.m5.key, 'M5 놓은 자리에서 이어 나가지 않는다 ' + say('m5'));
assert.ok(r.m6.ms <= 200 && r.m6.gone && !r.m6.key, 'M6 나가는 전환이 지워지기 전에 끝나지 않는다 ' + say('m6'));
assert.ok(r.m7.move < 1 && r.m7.fadeIn && r.m7.fadeOut, 'M7 움직임 줄이기 ' + say('m7'));
console.log('ok  토스트 움직임 — 도중에 닫기 · 도중에 잡기 · 둘째 손가락 · 제자리 · 쓸어 넘기기 · 나가는 길이 · 움직임 줄이기');
