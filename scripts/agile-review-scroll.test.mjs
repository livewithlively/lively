// Keep preceding review rows attached during typing; run the product renderer in Chrome.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { buildSync } from 'esbuild';
import { dumpDom, findChrome, readOut } from './headless-chrome.mjs';
const root = process.env.SRC_ROOT || path.resolve(import.meta.dirname, '..');
const source = readFileSync(process.env.AGILE_REVIEW_SOURCE || path.join(root, 'apps/builtin/agile/ui/scrum-retro.ts'), 'utf8');
const renderer = source.match(/function renderReview\(ctx[\s\S]*?\n\}/)?.[0];
assert.ok(renderer, 'product review renderer must be present');
const model = buildSync({ stdin: { contents: "export { simText, SIM } from './apps/builtin/agile/shared/model.ts'", resolveDir: root }, bundle: true, format: 'iife', globalName: 'Model', write: false }).outputFiles[0].text;
const script = ts.transpile(renderer, { target: ts.ScriptTarget.ES2020 });
const chrome = findChrome();
assert.ok(chrome, 'Chrome is required for this regression test (CHROME_BIN)');
const html = `<!doctype html><meta charset="utf-8"><div id="review"></div><div id="progress"></div><button id="carry"></button><span id="count"></span><textarea id="editor"></textarea><pre id="out"></pre><script>${model}\n${script}\n
const S={me:{id:'tester'}},doc = document, ICON = {check:'<i>check</i>',carry:'<i>carry</i>'};
let previous = [{t:'홈페이지 수정',l:0,d:false},{t:'세부 항목',l:1,d:false},{t:'모바일 앱 UI',l:0,d:false},{t:'온보딩 패널 검토',l:0,d:false}], today = [{t:'홈페이지 수정',l:0,d:false}];
const failures=[];const check=(v,m)=>{if(!v)failures.push(m)};
const parseItems=v=>JSON.parse(v||'[]'),simText=Model.simText,SIM=Model.SIM;
const scrumOf=()=>({plan:JSON.stringify(previous)}),mdw=()=> '12/15',md=()=> '12/8',richText=t=>doc.createTextNode(t),tops=a=>a.filter(x=>!x.l),renderPreview=()=>{};
function h(tag,a,...kids){const e=doc.createElement(tag);for(const [k,v] of Object.entries(a||{})){if(v===null||v===false)continue;if(k==='class')e.className=v.split(' ').map(s=>'aj-'+s).join(' ');else if(k==='html')e.innerHTML=v;else if(k.startsWith('on')&&typeof v==='function')e.addEventListener(k.slice(2),v);else e.setAttribute(k,String(v));}for(const k of kids.flat()){if(k==null||k===false)continue;e.append(k instanceof Node?k:doc.createTextNode(String(k)));}return e;}
const withSubs=(a,i)=>[a[i]], editReviewText=()=>{},toggleScrumItem=()=>{};
const ctx={pd:'2026-12-15',cur:true,word:'오늘',review:doc.querySelector('#review'),revProg:doc.querySelector('#progress'),carryAll:doc.querySelector('#carry'),planSub:doc.querySelector('#count'),plan:{get:()=>today}};
const uncarry=(c,it)=>{today=today.filter(x=>x.t!==it.t);renderReview(c);};
const carryToToday=a=>{today.push({...a[0]});renderReview(ctx);};
try{
 renderReview(ctx);const rows=[...ctx.review.children];const editor=doc.querySelector('#editor');editor.value='홈페이지 수정';editor.focus();editor.setSelectionRange(2,4);
 for(const text of ['홈페이지 수정 중','전혀 다른 일','홈페이지 수정']){today[0]={t:text,l:0,d:false};renderReview(ctx);check(rows.every((r,i)=>ctx.review.children[i]===r),'preceding rows detached during typing');check(doc.activeElement===editor&&editor.selectionStart===2&&editor.selectionEnd===4,'editor focus or selection changed');check(rows[0].classList.contains('aj-carried')===(simText(text,previous[0].t)>=SIM),'carry state stale');}
 let cy=rows[0].querySelector('.aj-cy');cy.click();check(!rows[0].classList.contains('aj-carried'),'uncarry handler stale');cy=rows[0].querySelector('.aj-cy');cy.click();check(rows[0].classList.contains('aj-carried'),'carry handler stale');check(ctx.review.children[0]===rows[0],'carry control detached preceding rows');
 editor.dispatchEvent(new CompositionEvent('compositionstart',{data:'수'}));today[0].t='한글 조합';renderReview(ctx);check(ctx.review.children[0]===rows[0]&&doc.activeElement===editor,'composition detached rows or focus');editor.dispatchEvent(new CompositionEvent('compositionend',{data:'수정'}));
 previous[0].t='바뀐 전날 제목';renderReview(ctx);check(ctx.review.children[0]!==rows[0]&&ctx.review.textContent.includes('바뀐 전날 제목'),'previous-day edits did not render');
 const edit=ctx.review.children[0];ctx.editing=true;previous[0].t='보류한 수정';renderReview(ctx);check(ctx.review.children[0]===edit,'active previous-day editor replaced');
}catch(e){failures.push(e.stack||String(e));}
doc.querySelector('#out').textContent=JSON.stringify({failures})+'ENDRESULT';</script>`;
const dom = await dumpDom(chrome, { html, virtualTimeBudget: 5000 });
const parsed = readOut(dom);
const result = JSON.parse(parsed.text || parsed.out || 'null');
assert.deepEqual(result?.failures, [], JSON.stringify(parsed));
console.log('PASS agile review: typing, composition, selection, carry controls, previous-day edits');