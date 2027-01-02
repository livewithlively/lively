// #6213: keep the preceding review rows attached during today's typing.
// Actual iOS 26.3 / Capacitor keyboard regression: replacing those rows moved
// #aj-main by 180pt, with field-sizing supported and native scrolling unchanged.
// This DOM regression covers both sizing branches; iOS keyboard evidence is separate.
// SRC_ROOT can point at the old worktree to prove the test fails before the fix.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';
import { BREATHE_URL, dumpDom, findChrome, readOut } from './headless-chrome.mjs';

const root = process.env.SRC_ROOT || path.resolve(import.meta.dirname, '..');
const chrome = findChrome();
if (!chrome) { console.log('SKIP: Chrome unavailable; agile review DOM regression not run'); process.exit(0); }
const bundle = await build({
  stdin: { contents: "export { showAgile } from './apps/builtin/agile/ui/scrum-retro.ts'", resolveDir: root },
  bundle: true, format: 'iife', globalName: 'Agile', write: false,
  plugins: [{ name: 'fixture-server', setup(b) {
    b.onResolve({ filter: /^@lively\// }, (a) => ({ path: a.path, namespace: 'fixture' }));
    b.onLoad({ filter: /./, namespace: 'fixture' }, ({ path: p }) => ({ resolveDir: root, contents: p === '@lively/ui'
      ? 'export const toast=()=>{}, touchOnly=()=>false, touchText=(_phone,pc)=>pc, sayPlain=(t)=>String(t);'
      : `export const api=(...a)=>window.fixtureApi(...a), loadPeopleAvatars=async()=>{}, onPeopleChanged=()=>{},
          personDisplayName=()=> '검토자', personFace=()=>document.createElement('span'),
          state={me:{userId:'reviewer'}}, deviceStore=(b)=>b;
          export { keepWorkInPlan } from './web/lib/project-navigation.js';` }));
  } }],
});
const css = readFileSync(path.join(root, 'apps/builtin/agile/ui/agile.css'), 'utf8');
async function scenario(fallback, rowCount) {
  localStorage.clear();
  // Pin the page clock to a weekday. On Saturday and Sunday the scrum page writes the next business day's plan
  // (scrum-retro planDay), so today's entry has no carry controls and this fixture stopped matching (CI red on 2026-12-19/20).
  const FIXED = new Date(2026, 11, 16, 10, 0, 0).getTime(), RealDate = Date;
  window.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [FIXED])); } static now() { return FIXED; } };
  if (fallback) {
    const supports = CSS.supports.bind(CSS);
    CSS.supports = (...args) => args[0] === 'field-sizing' ? false : supports(...args);
    const style = document.createElement('style');
    style.textContent = '.aj-le-ta{field-sizing:fixed!important}'; document.head.appendChild(style);
  }
  const day = new Date(), key = d => [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
  const today = key(day); day.setDate(day.getDate() - (day.getDay() === 1 ? 3 : day.getDay() === 0 ? 2 : 1));
  const previous = key(day), owner = {id:'reviewer',kind:'member',name:'검토자'};
  const lines = ['모바일 앱 UI','온보딩 패널 검토','홈페이지 수정','클로드 로그인 여부에 따라 온보딩 시작 화면 확인'];
  const entry = (date, texts) => ({owner,day:date,plan:texts.map((body,i)=>({id:i+1,body,depth:0,done:false})),extra:[]});
  window.fixtureApi = async url => url.split('?')[0].endsWith('/scrum')
    ? {me:'reviewer',entries:[entry(previous,rowCount===1?['홈페이지 수정']:lines.slice(0,rowCount)),entry(today,['화면 검토','앱 확인','홈페이지 수정'])]}
    : {cycles:[],items:[],authors:[],line_ids:{}};
  window.fixtureToday = today; window.fixtureRowCount = rowCount;
}
// Headless Chrome grants page focus a few ms after the inline script starts. Until then it dispatches no
// focus/blur events, so editor.blur() would leave the editor open although real users always have page focus.
async function pageFocus(breathe) {
  for (let i = 0; !document.hasFocus(); i++) {
    if (i === 200) throw new Error('headless page never gained focus');
    await fetch(breathe);
  }
}
async function check() {
  await Agile.showAgile(document.querySelector('#center'),'scrum',new URLSearchParams({d:fixtureToday}),{renderPlan:async()=>{}});
  const sc = document.querySelector('#aj-main'), ta = document.querySelector('.aj-today .aj-le-row:nth-child(3) textarea');
  if (!ta || document.querySelectorAll('.aj-review .aj-rv').length !== fixtureRowCount) throw new Error('fixture did not mount real scrum editor');
  sc.scrollTop = 250; ta.focus({preventScroll:true}); ta.setSelectionRange(ta.value.length,ta.value.length);
  const rows = [...document.querySelectorAll('.aj-review .aj-rv')], initial = sc.scrollTop, selection = ta.selectionStart;
  const failures = [], ok = (v,m) => {if(!v)failures.push(m);};
  const input = (value, composing=false) => {
    ta.value=value;ta.setSelectionRange(value.length,value.length);
    ta.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:composing?'insertCompositionText':'insertText',data:'정',isComposing:composing}));
    ok(rows.every(r=>r.isConnected),'preceding rows detached while typing');
    ok(document.activeElement===ta && ta.selectionStart===value.length,'focus or selection changed');
    ok(Math.abs(sc.scrollTop-initial)<1,'scroll position changed for a one-line edit');
  };
  input('홈페이지 수정 중'); input('완전히 다른 일');
  const linkedRow = rows.find(r=>r.querySelector('.aj-rv-t').textContent==='홈페이지 수정');
  if (linkedRow) ok(linkedRow.querySelector('.aj-cy').getAttribute('aria-pressed')==='false','carry marker did not clear');
  input('홈페이지 수정',true);
  if (linkedRow) ok(linkedRow.querySelector('.aj-cy').getAttribute('aria-pressed')==='true','carry marker did not update during composition');
  input('홈페이지 수정');
  // Unchanged predecessor content still has working controls after repeated edits.
  if (linkedRow) linkedRow.querySelector('.aj-cy').click();
  if (linkedRow) ok(!ta.isConnected || !ta.value.includes('홈페이지 수정'),'carry control retained a stale action');
  for (const action of rows.length ? ['Escape','Enter','blur'] : []) {
    const text = document.querySelector('.aj-review .aj-rv-t'), before = text.textContent;
    text.click();
    const editor = text.querySelector('textarea');
    ok(!!editor, 'previous-day edit did not open');
    ok(document.activeElement===editor,'previous-day editor did not receive focus: '+action);
    if (action==='blur') editor.blur();
    else editor.dispatchEvent(new KeyboardEvent('keydown',{key:action,bubbles:true}));
    ok(!document.querySelector('.aj-review .aj-rv-ed'),'unchanged previous-day edit did not close: '+action);
    ok(document.querySelector('.aj-review .aj-rv-t').textContent===before,'previous-day text changed: '+action);
  }
  ok(selection>0,'selection observation was not exercised');
  return {failures,rows:rows.length,fallback:!CSS.supports('field-sizing','content')};
}
for (const rowCount of [0,1,4]) for (const fallback of [false,true]) {
  const html = `<style>html,body{margin:0}#center{width:402px;height:500px}${css}</style><div id="center"></div><pre id="out">PENDING</pre><script>
    (${scenario})(${fallback},${rowCount});${bundle.outputFiles[0].text}
    (${pageFocus})(${JSON.stringify(BREATHE_URL)}).then(${check}).then(r=>{document.querySelector('#out').textContent=JSON.stringify(r);document.body.append('ENDRESULT')},e=>{document.querySelector('#out').textContent=JSON.stringify({error:String(e)});document.body.append('ENDRESULT')});</script>`;
  const dom = await dumpDom(chrome,{html,marker:'ENDRESULT',prefix:'agile-review-',virtualTimeBudget:5000});
  const parsed = readOut(dom);
  const result = parsed.text || JSON.parse(parsed.out);
  assert.ok(result && !result.error,JSON.stringify(result));
  assert.deepEqual(result.failures,[],JSON.stringify(result));
  assert.equal(result.fallback,fallback);
  console.log(`PASS agile review: ${fallback ? 'fallback' : 'native sizing'}, ${rowCount} prior rows, typing, composition, selection, carry control`);
}
