// #6229: 자료 검색(미리 받기·0건·실패·재시도), 폴더(실패·빈 목록·이동 대기),
// 지식 검색(초성·이름·0건·Esc·한글 조합), 앱 선택(늦은 목록·선택 제거·Esc)을 실제 부품으로 검증한다.
// SRC_ROOT 로 변경 전 소스를 주입해 red 를 재현한다.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { buildSync } from 'esbuild';
import { dumpDom, findChrome, readOut } from './headless-chrome.mjs';
const root = process.cwd(), src = process.env.SRC_ROOT || root;
const chrome = findChrome();
if (!chrome) { console.log('skip 곁칸 브라우저 검증 미실행 — Chrome이 없습니다(CHROME_BIN 지정 가능).'); process.exit(0); }
const bundle = buildSync({ stdin: { contents: `export {filesPart} from './web/v2/panes-files.ts'; export {knowledgePart} from './web/v2/panes-knowledge.ts'; export {openAppDrawer} from './web/v2/pane-drawer.ts'; export {consolePart} from './web/v2/panes-console.ts';`, resolveDir: src, loader: 'ts' }, bundle: true, format: 'iife', globalName: 'P', logLevel: 'silent', write: false }).outputFiles[0].text;
const css = ['01-base.css','03-components.css','42-v2-panes.css','42-v2-dock.css','49-v2-console.css'].map(f=>readFileSync(path.join(src,'public/styles',f),'utf8')).join('\n');
async function main() {
 const R = {}, errors=[];
 window.addEventListener('error',e=>errors.push(e.message));
 window.addEventListener('unhandledrejection',e=>errors.push(String(e.reason)));
 localStorage.setItem('lively_ui_token','test');
 const sleep = () => new Promise(r=>setTimeout(r,0));
 const settle = async()=>{ for(let i=0;i<12;i++)await sleep(); };
 const J = (x,status=200)=>new Response(JSON.stringify(x),{status,headers:{'content-type':'application/json'}});
 let manifestReply, manifestCalls=0, failManifest=false, failDir=false, dirReply;
 let entries=[{name:'report.txt',type:'file',size:1,mtime:1}];
 window.fetch=async(url)=>{
   const u=new URL(url,location.href);
   if(u.pathname.endsWith('/shared/manifest')) {manifestCalls++; if(failManifest)return J({error:'offline'},503); return new Promise(r=>manifestReply=()=>r(J({files:[{path:'docs/보고서.txt',size:1,mtime:1}],directories:['docs','docs/빈 폴더']})));}
   if(u.pathname.endsWith('/files')) {if(failDir)return J({error:'offline'},503);if(u.searchParams.get('path')==='docs')return new Promise(r=>dirReply=()=>r(J({items:[]}))); return J({items:entries});}
   return J({});
 };
 let pid=76000;
 const mount=async()=>{let dead=false; const p=P.filesPart({id:++pid,dead:()=>dead,noNote:true});document.body.append(p.root);await settle();return {p,close:()=>{dead=true;p.destroy?.();p.root.remove();}};};
 const type=(input,value)=>{input.value=value;input.dispatchEvent(new Event('input',{bubbles:true}));};
 const key=(node,k)=>node.dispatchEvent(new KeyboardEvent('keydown',{key:k,bubbles:true}));
 const files=await mount(), input=files.p.root.querySelector('input[type=search]');
 input.focus(); type(input,'보고서'); await settle();
 const calls=manifestCalls; manifestReply(); await settle();
 R.prefetch=files.p.root.querySelectorAll('[data-fp="docs/보고서.txt"]').length===1 && calls===1;
 type(input,'존재하지않음'); R.noMatches=files.p.root.querySelectorAll('[data-fp]').length===0;
 type(input,'ㅂㅍㄷ');R.emptyFolderSearch=files.p.root.querySelectorAll('[data-fp="docs/빈 폴더"]').length===1;
 files.p.root.querySelector('[data-fp="docs/빈 폴더"]')?.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await settle();
 R.openFolderClearsSearch=input.value==='' && files.p.root.querySelector('.pn-fcrumbs')?.textContent.includes('빈 폴더');
 files.close();
 failManifest=true;
 const badSearch=await mount(), si=badSearch.p.root.querySelector('input[type=search]');
 si.focus(); type(si,'보고서'); await settle();
 const retry=Array.from(badSearch.p.root.querySelectorAll('button')).find(b=>b.textContent==='다시 시도');
 R.searchFailure=!!retry && !badSearch.p.root.textContent.includes('찾는 자료가 없습니다');
 failManifest=false;retry?.click();await settle();manifestReply?.();await settle();
 R.searchRetry=badSearch.p.root.querySelectorAll('[data-fp="docs/보고서.txt"]').length===1;
 badSearch.close();
 failDir=true; const failed=await mount();
 const dr=Array.from(failed.p.root.querySelectorAll('button')).find(b=>b.textContent==='다시 시도');
 R.dirFailure=!!dr && !failed.p.root.textContent.includes('아직 자료가 없습니다');
 const enter=new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}), space=new KeyboardEvent('keydown',{key:' ',bubbles:true,cancelable:true});dr?.dispatchEvent(enter);dr?.dispatchEvent(space);R.retryKeyboard=!!dr && !enter.defaultPrevented && !space.defaultPrevented;
 failDir=false;dr?.click();await settle();R.dirRetry=failed.p.root.querySelectorAll('[data-fp="report.txt"]').length===1;failed.close();
 entries=[];const empty=await mount();R.empty=empty.p.root.textContent.includes('아직 자료가 없습니다');empty.close();
 entries=[{name:'docs',type:'dir'},{name:'report.txt',type:'file',size:1,mtime:1}];
 const move=await mount();move.p.root.querySelector('[data-fp="docs"]').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await settle();
 R.folderPending=!!dirReply && move.p.root.querySelectorAll('[data-fp="report.txt"]').length===0;dirReply?.();await settle();move.close();
 const kn=P.knowledgePart({id:1,dead:()=>false,detail:()=>({project:{knowledge:{required:[{name:'alpha',title:'보고서',type:'reference'},{name:'beta',title:'설계',type:'concept'}]}}}),paneRoot:()=>document.body});document.body.append(kn.root);
 const ks=kn.root.querySelector('input[type=search]');
 if(ks){type(ks,'ㅂㄱㅅ');R.knInitial=kn.root.querySelectorAll('.pn-knrow').length===1;type(ks,'beta');R.knName=kn.root.querySelector('.pn-knrow')?.dataset.kn==='beta';type(ks,'없음');R.knZero=kn.root.querySelectorAll('.pn-knrow').length===0;key(ks,'Escape');R.knEscape=kn.root.querySelectorAll('.pn-knrow').length===2;ks.dispatchEvent(new CompositionEvent('compositionstart'));type(ks,'ㅂㄱㅅ');R.knComposing=kn.root.querySelectorAll('.pn-knrow').length===2;ks.dispatchEvent(new CompositionEvent('compositionend'));R.knComposed=kn.root.querySelectorAll('.pn-knrow').length===1;} kn.root.remove();
 const anchor=document.createElement('button');document.body.append(anchor);
 const item={id:'alpha',name:'앱',hint:'설명',ic:()=>document.createElementNS('http://www.w3.org/2000/svg','svg'),pick:()=>{}};
 const drawer=P.openAppDrawer(anchor,{label:'앱',placeholder:'앱 찾기',sections:[{title:'기본',note:'',items:[item]},{title:'추가',note:'',items:null}],foot:[]});
 const tile=document.getElementById('pn-adraw-0-alpha');tile.focus();drawer.setSection(1,{title:'추가',note:'',items:[]});R.drawerFocus=document.activeElement?.id==='pn-adraw-0-alpha';
 document.getElementById('pn-adraw-0-alpha').focus();drawer.setSection(0,{title:'기본',note:'',items:[]});R.drawerMissing=document.activeElement?.getAttribute('role')==='combobox';key(document.activeElement,'Escape');R.drawerEscape=document.activeElement===anchor && !document.querySelector('.pn-adraw');drawer.close();anchor.remove();
 const con=P.consolePart({id:1,dead:()=>false,detail:()=>({project:{id:1}}),data:()=>({sessions:[]}),trailItems:()=>[{kind:'say',label:'질문'},{kind:'reply',label:'답'}],onSession:()=>()=>{},curSession:()=> 'test-session'});
 con.root.style.width='180px';document.body.append(con.root);await settle();
 const chips=con.root.querySelector('.pn-con-chips');
 if(chips){const wheel=new WheelEvent('wheel',{deltaY:80,bubbles:true,cancelable:true});chips.dispatchEvent(wheel);R.consoleWheel=chips.scrollWidth>chips.clientWidth && chips.scrollLeft>0 && wheel.defaultPrevented;chips.scrollLeft=chips.scrollWidth;const end=new WheelEvent('wheel',{deltaY:80,bubbles:true,cancelable:true});chips.dispatchEvent(end);R.consoleEnd=!end.defaultPrevented;const horizontal=new WheelEvent('wheel',{deltaX:80,deltaY:1,bubbles:true,cancelable:true});chips.dispatchEvent(horizontal);R.consoleHorizontal=!horizontal.defaultPrevented;chips.scrollLeft=0;const pinch=new WheelEvent('wheel',{deltaY:80,ctrlKey:true,bubbles:true,cancelable:true});chips.dispatchEvent(pinch);R.consoleZoom=!pinch.defaultPrevented && chips.scrollLeft===0;}
 con.destroy?.();con.root.remove();
 // #6308: 이어짐 표시가 없는 일반 세션에서도 앞이 잘렸으면 확인된 첫 지시만 표시한다.
 const current = { id: 'test-session', logTitle: '새 대화의 제목' };
 const cutConsole = (headTitle) => P.consolePart({
   id: 1, dead: () => false, detail: () => ({project: {id: 1}}),
   data: () => ({sessions: [current]}), onSession: () => () => {}, curSession: () => current.id,
   trailItems: () => [{kind: 'say', label: '새 대화의 질문'}, {kind: 'reply', label: '답'}],
   trailHeadCut: () => true, trailHeadTitle: () => headTitle,
 });
 const exact = cutConsole('보존된 첫 지시');
 const missing = cutConsole(null);
 document.body.append(exact.root, missing.root);
 await settle();
 R.consoleOriginalPrompt = exact.root.querySelector('.pn-con-sum .ell3')?.textContent === '보존된 첫 지시';
 R.consoleUnknownPrompt = !Array.from(missing.root.querySelectorAll('.pn-con-sum b')).some(el => el.textContent === '처음 시킨 것');
 for (const p of [exact, missing]) { p.destroy?.(); p.root.remove(); }
 R.errors=errors;document.getElementById('out').textContent=JSON.stringify(R)+'ENDRESULT';
}
const html=`<!doctype html><meta charset="utf-8"><style>${css}</style><pre id="out">PENDING</pre><script>${bundle}</script><script>(${main.toString()})().catch(e=>document.getElementById('out').textContent=JSON.stringify({fatal:String(e)})+'ENDRESULT')</script>`;
const dom=await dumpDom(chrome,{html,virtualTimeBudget:12000,prefix:'side-usability-'});
const parsed=readOut(dom); assert.notEqual(parsed.text, null, `Browser did not finish: ${parsed.out}`); const r=JSON.parse(parsed.text);let failed=0;
for(const name of ['prefetch','emptyFolderSearch','openFolderClearsSearch','noMatches','searchFailure','searchRetry','dirFailure','retryKeyboard','dirRetry','empty','folderPending','knInitial','knName','knZero','knEscape','knComposing','knComposed','drawerFocus','drawerMissing','drawerEscape','consoleWheel','consoleEnd','consoleHorizontal','consoleZoom','consoleOriginalPrompt','consoleUnknownPrompt']){const ok=r[name]===true;console.log(`${ok?'PASS':'FAIL'} ${name}`);if(!ok)failed++;}
try{assert.deepEqual(r.errors,[]);}catch{failed++;console.log('FAIL errors',r);}
console.log(JSON.stringify(r));process.exitCode=failed?1:0;
