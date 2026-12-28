//  아이폰 앱의 선택 탭(#6920) — 앱이 통로를 열어 두면 웹이 자리를 알리고, 앱이 준비됐다고 답한 뒤에만 웹 그림을 숨긴다.
//   앱에서 고른 번호는 웹 단추의 클릭이 되고, 묶음이 사라지면 자리도 거둔다. 통로가 없으면 웹 부품 그대로다.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildSync } from 'esbuild';
import { dumpDom, findChrome, readOut, WAIT_FOR_PAGE_RESULT_PATH } from './headless-chrome.mjs';

const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const swift = read('mobile/ios/App/App/LivelySegments.swift'), web = read('web/lib/native-segment.ts');
assert.match(swift, /static let channel = "livelySegments"/);
assert.match(web, /messageHandlers\?: \{ livelySegments/);
assert.match(swift, /lively:native-segment/);
assert.match(read('mobile/ios/App/App.xcodeproj/project.pbxproj'), /LivelySegments\.swift in Sources \*\/,/, '앱 묶음에 실린다');
assert.match(read('mobile/ios/App/App/LivelyBridgeViewController.swift'), /LivelySegments\(webView: webView, acceptsURL: accepts\)/);

const chrome = findChrome();
assert.ok(chrome, '실제 브라우저 검증에는 크롬이 필요합니다.');
const code = buildSync({ stdin: { resolveDir: process.cwd(), contents: "export {installSelectionMotion} from './web/lib/selection-motion.ts'" }, bundle: true, format: 'iife', globalName: 'M', write: false }).outputFiles[0].text.replaceAll('</script', '<\\/script');
const inner = `<!doctype html><style>[hidden]{display:none!important}.lv-native-seg,.lv-selection-indicator{position:absolute;inset:0;overflow-y:scroll}.v2set-seg{display:flex;position:relative;width:360px;height:44px}.v2set-seg button{flex:1}</style><div class="v2set-seg"><button class="on">오늘</button><button>이번 주</button></div><script>${code}</script>`;
const html = `<!doctype html><meta charset="utf-8"><img id="pending" src="${WAIT_FOR_PAGE_RESULT_PATH}" alt="" hidden><iframe style="width:402px;height:300px"></iframe><iframe style="width:402px;height:300px"></iframe><pre id="out">PENDING</pre><script>
const wait=ms=>new Promise(r=>setTimeout(r,ms));
// 바쁜 컴퓨터에서도 같은 결과가 나오게, 될 때까지 기다린다(5초). 안 되면 그대로 지나가 아래 검사가 말한다.
const until=async ok=>{for(let i=0;i<250&&!ok();i++)await wait(20)};
const run=async()=>{
 const out={},[f,plain]=document.querySelectorAll('iframe');
 {const w=plain.contentWindow,d=plain.contentDocument;w.M.installSelectionMotion(d);await until(()=>d.querySelector('.lv-selection-indicator'));out.plain=[d.querySelectorAll('.lv-native-seg').length,d.querySelectorAll('.lv-selection-indicator').length];}
 const w=f.contentWindow,d=f.contentDocument,g=d.querySelector('.v2set-seg'),[a,b]=g.querySelectorAll('button'),sent=[];
 let clicks=0;g.addEventListener('click',e=>{const x=e.target.closest('button');if(!x)return;clicks++;a.classList.toggle('on',x===a);b.classList.toggle('on',x===b);});
 w.webkit={messageHandlers:{livelySegments:{postMessage:m=>sent.push(JSON.parse(JSON.stringify(m)))}}};
 w.M.installSelectionMotion(d);await until(()=>sent.length);
 out.first=sent.slice();out.before=g.classList.contains('is-native');
 const code=sent[0]&&sent[0].code,host=g.querySelector('.lv-native-seg');out.height=host&&host.scrollHeight;
 const tell=detail=>w.dispatchEvent(new w.CustomEvent('lively:native-segment',{detail}));
 tell({code,type:'ready'});await until(()=>g.classList.contains('is-native'));await wait(80);out.ready=g.classList.contains('is-native');out.quiet=sent.length;
 tell({code,type:'select',index:1});await until(()=>sent[sent.length-1].selected===1);await wait(60);out.picked=[clicks,b.classList.contains('on'),sent.length,sent[sent.length-1].selected];
 tell({code,type:'select',index:1});await wait(60);out.again=clicks;
 g.hidden=true;await until(()=>!g.querySelector('.lv-native-seg'));out.gone=[sent[sent.length-1].type,g.classList.contains('is-native'),g.querySelectorAll('.lv-native-seg').length];
 return out;
};
let left=2;for(const f of document.querySelectorAll('iframe')){f.addEventListener('load',async()=>{if(--left)return;let r;try{r=await run()}catch(e){r={error:String(e&&e.stack||e)}}
 document.getElementById('out').textContent=JSON.stringify(r)+'END'+'RESULT';document.getElementById('pending').removeAttribute('src');},{once:true});f.srcdoc=${JSON.stringify(inner).replaceAll('</script', '<\\/script')};}
</script>`;
const result = readOut(await dumpDom(chrome, { html, prefix: 'native-segment-', serve: true, realTime: true }));
assert.ok(result.text, result.out);
const v = JSON.parse(result.text);
assert.equal(v.error, undefined, v.error);
assert.deepEqual(v.plain, [0, 1], '통로가 없으면 웹 부품만 선다');
assert.equal(v.first.length, 1, JSON.stringify(v.first));
assert.deepEqual([v.first[0].version, v.first[0].type, v.first[0].selected, v.first[0].width, v.first[0].height, v.first[0].items.map((i) => i.title)], [1, 'set', 0, 360, 44, ['오늘', '이번 주']]);
assert.equal(v.height, v.first[0].code, '앱은 상자 속 높이로 자리를 찾는다');
assert.equal(v.before, false, '앱이 답하기 전에는 웹 그림을 숨기지 않는다');
assert.equal(v.ready, true);
assert.equal(v.quiet, 1, '바뀐 것이 없으면 다시 알리지 않는다');
assert.deepEqual(v.picked, [1, true, 2, 1]);
assert.equal(v.again, 1, '이미 고른 것을 다시 누르지 않는다');
assert.deepEqual(v.gone, ['remove', false, 0], '묶음이 접히면 자리도 거둔다');
console.log('아이폰 앱의 선택 탭: 자리 알림 · 준비 확인 · 고르기 · 거두기');
