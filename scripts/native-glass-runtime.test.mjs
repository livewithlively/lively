//  홈 입력 상자의 애플 유리판(#6920) — 앱이 통로를 열어 두면 웹이 칸의 크기와 모서리를 알리고, 앱이 판을 깔았다고 답한 뒤에만 CSS 유리를 끈다.
//   크기 · 라이트/다크가 바뀌면 다시 알리고, 판이 떨어지거나 칸이 사라지면 CSS 유리로 돌아간다. 통로가 없으면 아무것도 하지 않는다.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildSync } from 'esbuild';
import { dumpDom, findChrome, readOut, WAIT_FOR_PAGE_RESULT_PATH } from './headless-chrome.mjs';

const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const swift = read('mobile/ios/App/App/LivelyGlass.swift'), web = read('web/lib/native-glass.ts'), css = read('public/styles/91-controls.css');
assert.match(swift, /static let channel = "livelyGlass"/);
assert.match(swift, /UIGlassEffect\(style: \.regular\)/, '애플이 그리는 유리를 쓴다');
assert.match(swift, /lively:native-glass/);
assert.match(web, /messageHandlers\?: \{ livelyGlass/);
assert.match(read('mobile/ios/App/App.xcodeproj/project.pbxproj'), /LivelyGlass\.swift in Sources \*\/,/, '앱 묶음에 실린다');
assert.match(read('mobile/ios/App/App/LivelyBridgeViewController.swift'), /LivelyGlass\(webView: webView, acceptsURL: accepts\)/);
const [padX, padY] = /const PAD_X = (\d+), PAD_Y = (\d+)/.exec(web).slice(1).map(Number);
assert.match(css, new RegExp(`\\.lv-native-glass\\s*\\{[^}]*inset:\\s*-${padY}px -${padX}px`), '상자를 넓힌 만큼이 웹과 CSS 에서 같다');

for (const at of [':root[data-theme="dark"] .v2-home-launch {', '@media (prefers-color-scheme: dark) { :root:not([data-theme]) .v2-home-launch {'])
  assert.ok(css.includes(at + ' --glass:'), '다크의 유리 색은 직접 고른 다크와 시스템을 따르는 다크 둘 다에 있다');

const chrome = findChrome();
assert.ok(chrome, '실제 브라우저 검증에는 크롬이 필요합니다.');
const code = buildSync({ stdin: { resolveDir: process.cwd(), contents: "export {nativeGlass} from './web/lib/native-glass.ts'" }, bundle: true, format: 'iife', globalName: 'M', write: false }).outputFiles[0].text.replaceAll('</script', '<\\/script');
const html = `<!doctype html><html data-theme="light"><meta charset="utf-8"><style>.lv-native-glass{position:absolute;inset:-${padY}px -${padX}px;overflow-y:scroll;z-index:-1}.card{position:relative;isolation:isolate;width:300px;height:120px;border-radius:22px}</style><img src="${WAIT_FOR_PAGE_RESULT_PATH}" id="pending" alt="" hidden><div class="card" id="a"><p>글</p></div><div class="card" id="b"></div><pre id="out">PENDING</pre><script>${code}</script><script>
const wait=ms=>new Promise(r=>setTimeout(r,ms)),until=async ok=>{for(let i=0;i<250&&!ok();i++)await wait(20)};
(async()=>{const out={};try{
 const a=document.getElementById('a'),b=document.getElementById('b'),sent=[];
 M.nativeGlass([b]);await wait(60);out.plain=document.querySelectorAll('.lv-native-glass').length;
 window.webkit={messageHandlers:{livelyGlass:{postMessage:m=>sent.push(JSON.parse(JSON.stringify(m)))}}};
 M.nativeGlass([a]);await until(()=>sent.length);out.first=sent[0];out.before=a.classList.contains('is-native-glass');
 const host=a.querySelector('.lv-native-glass');out.height=host.scrollHeight;out.under=a.firstElementChild===host;
 const code=sent[0].code,tell=(type,c=code)=>window.dispatchEvent(new CustomEvent('lively:native-glass',{detail:{code:c,type}}));
 tell('ready',code+1);out.other=a.classList.contains('is-native-glass');
 tell('ready');out.ready=a.classList.contains('is-native-glass');
 a.style.height='160px';await until(()=>sent.length>1);out.size=[sent.length,sent[1].height];
 document.documentElement.dataset.theme='dark';await until(()=>sent.length>2);out.dark=[sent.length,sent[2].dark];
 tell('lost');out.lost=[a.classList.contains('is-native-glass'),a.querySelectorAll('.lv-native-glass').length,sent.at(-1).type];
 M.nativeGlass([a]);await until(()=>sent.at(-1).type==='set');a.remove();await until(()=>sent.at(-1).type==='remove');out.gone=sent.at(-1).type;
}catch(e){out.error=String(e&&e.stack||e)}
document.getElementById('out').textContent=JSON.stringify(out)+'END'+'RESULT';document.getElementById('pending').removeAttribute('src');})();
</script></html>`;
const result = readOut(await dumpDom(chrome, { html, prefix: 'native-glass-', serve: true, realTime: true }));
assert.ok(result.text, result.out);
const v = JSON.parse(result.text);
assert.equal(v.error, undefined, v.error);
assert.equal(v.plain, 0, '통로가 없으면 CSS 유리 그대로다');
assert.deepEqual([v.first.version, v.first.type, v.first.padX, v.first.padY, v.first.width, v.first.height, v.first.radius, v.first.dark], [1, 'set', padX, padY, 300, 120, 22, false]);
assert.equal(v.height, v.first.code, '앱은 상자 속 높이로 자리를 찾는다');
assert.equal(v.under, true, '판은 글과 단추 뒤에 깔린다');
assert.deepEqual([v.before, v.other, v.ready], [false, false, true], '앱이 이 칸의 판을 깔았다고 답한 뒤에만 CSS 유리를 끈다');
assert.deepEqual(v.size, [2, 160], '칸이 커지면 판도 따라간다');
assert.deepEqual(v.dark, [3, true], '다크로 바꾸면 판도 바뀐다');
assert.deepEqual(v.lost, [false, 0, 'remove'], '판이 떨어지면 CSS 유리로 돌아간다');
assert.equal(v.gone, 'remove', '칸이 사라지면 판도 거둔다');
console.log('홈 입력 상자의 애플 유리판: 자리 알림 · 준비 확인 · 크기와 테마 · 거두기');
