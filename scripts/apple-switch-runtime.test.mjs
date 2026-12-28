//  켜고 끄기(#6920) — 아이폰 웹 엔진에서만 애플 부품을 넣고, 켜졌는지는 늘 바깥 단추를 따른다.
//   누르면 화면 코드의 클릭이 한 번만 돌고, 화면 코드가 받아들이지 않으면 부품도 제자리로 돌아온다.
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { dumpDom, findChrome, readOut, WAIT_FOR_PAGE_RESULT_PATH } from './headless-chrome.mjs';
const chrome = findChrome();
assert.ok(chrome, '실제 브라우저 검증에는 크롬이 필요합니다.');
const code = buildSync({ stdin: { resolveDir: process.cwd(), contents: "export {installAppleSwitches} from './web/lib/apple-switch.ts'" }, bundle: true, format: 'iife', globalName: 'M', write: false }).outputFiles[0].text.replaceAll('</script', '<\\/script');
const body = `<button class="st-sw" role="switch" aria-checked="false" id="a"></button><button class="st-sw" role="switch" aria-checked="true" id="no"></button><div role="switch" aria-checked="false" id="row"><span class="pjv-switch" id="knob"></span></div><input type="checkbox" role="switch" class="cn-sw" id="box"><button class="pjv-draft-toggle" role="switch" aria-checked="false"><span class="pjv-switch" id="tiny"></span></button>`;
const html = `<!doctype html><meta charset="utf-8"><img id="pending" src="${WAIT_FOR_PAGE_RESULT_PATH}" alt="" hidden>${body}<pre id="out">PENDING</pre><script>${code}</script><script>
const $=id=>document.getElementById(id),wait=ms=>new Promise(r=>setTimeout(r,ms)),out={};
(async()=>{try{
 M.installAppleSwitches(document);out.elsewhere=document.querySelectorAll('.lv-apple-sw').length;
 Object.defineProperty(HTMLInputElement.prototype,'switch',{configurable:true,get(){return this.hasAttribute('switch')}});
 const real=CSS.supports;CSS.supports=(...a)=>a[0]==='-webkit-touch-callout'||real.apply(CSS,a);
 const n={a:0,no:0,row:0};
 $('a').addEventListener('click',()=>{n.a++;$('a').setAttribute('aria-checked',String($('a').getAttribute('aria-checked')!=='true'))});
 $('no').addEventListener('click',()=>{n.no++});
 $('row').addEventListener('click',()=>{n.row++;$('row').setAttribute('aria-checked','true')});
 M.installAppleSwitches(document);await wait(60);
 const box=id=>$(id).querySelector('.lv-apple-sw');
 out.start=[box('a').checked,box('no').checked,box('knob').checked,$('box').hasAttribute('switch'),!!box('tiny')];
 box('a').click();await wait(60);out.tapped=[n.a,box('a').checked];
 $('a').setAttribute('aria-checked','false');await wait(60);out.outside=[n.a,box('a').checked];
 box('no').click();await wait(300);out.refused=[n.no,box('no').checked];
 box('knob').click();await wait(60);out.row=[n.row,box('knob').checked];
 $('a').disabled=true;await wait(60);out.locked=box('a').disabled;
}catch(e){out.error=String(e&&e.stack||e)}
$('out').textContent=JSON.stringify(out)+'END'+'RESULT';$('pending').removeAttribute('src')})();
</script>`;
const result = readOut(await dumpDom(chrome, { html, prefix: 'apple-switch-', serve: true, realTime: true }));
assert.ok(result.text, result.out);
const v = JSON.parse(result.text);
assert.equal(v.error, undefined, v.error);
assert.equal(v.elsewhere, 0, '아이폰이 아니면 넣지 않는다');
assert.deepEqual(v.start, [false, true, false, true, false]);
assert.deepEqual(v.tapped, [1, true], '누르면 화면 코드가 한 번만 돈다');
assert.deepEqual(v.outside, [1, false], '바깥 상태가 바뀌면 클릭 없이 따라간다');
assert.deepEqual(v.refused, [1, true], '받아들이지 않으면 제자리로 돌아온다');
assert.deepEqual(v.row, [1, true]);
assert.equal(v.locked, true);
console.log('켜고 끄기: 애플 부품이 바깥 단추의 상태를 따른다');
