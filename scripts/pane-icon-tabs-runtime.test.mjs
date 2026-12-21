// #6229: 실제 CSS로 밀집 탭의 이름 숨김·아이콘·닫기 표시를 검사한다.
// hover:none 조건은 원본 CSS의 해당 media만 all로 치환해 cascade를 검증한다.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { dumpDom, findChrome, readOut } from './headless-chrome.mjs';
const root = process.env.SRC_ROOT || path.resolve(import.meta.dirname, '..');
const chrome = findChrome();
if (!chrome) { console.log('skip 정사각 탭 CSS 검증 미실행 — Chrome이 없습니다.'); process.exit(0); }
const css = ['01-base.css','42-v2-panes.css','42-v2-dock.css'].map(f=>readFileSync(path.join(root,'public/styles',f),'utf8')).join('\n');
const fixture = (dock, on = true) => `<div class="pn-wrap hd-hang"><section class="pn-pane ${dock?'dock-top dock-sub':''}"><div class="pn-tabbar compact${dock?'':' icon-tabs'}"><div class="pn-tabs"><span class="pn-tabwrap${on?' on':''}" style="width:${dock&&on?136:34}px;height:34px"><button class="pn-tab"><span class="pn-tab-lead"><svg class="pn-i sm" viewBox="0 0 24 24"><path d="M4 4h16v16H4z"/></svg></span><span class="pn-tab-t">긴 파일 이름</span></button><button class="pn-tab-x"><svg class="pn-i"/></button></span></div></div></section></div>`;
const variants=[];
//  #6629 독 아래 파일 줄(dock)은 아이콘으로 접지 않는다 — 켜진 탭이 아이콘 · 이름 · × 를 지키는지만 named 로 잰다. 정사각 검사는 옛 곁칸 줄로.
const sheet=(touch)=>touch?css.replace(/@media\s*\(hover:\s*none\)/g,'@media all'):css;
for(const dock of [false])for(const touch of [false,true])variants.push({dock,touch,html:`<style>${sheet(touch)}</style>${fixture(dock, !dock)}`});
variants.push({dock:true,touch:false,named:true,html:`<style>${sheet(false)}</style>${fixture(true, true)}`});
const html=`<!doctype html><pre id="out">PENDING</pre><script>
(async()=>{
 const cases=${JSON.stringify(variants)}, result=[];
 for(const c of cases){
  const f=document.createElement('iframe');f.style.cssText='width:600px;height:200px';
  const ready=new Promise(r=>f.onload=r);f.srcdoc=c.html;document.body.append(f);await ready;
  const d=f.contentDocument,w=f.contentWindow,t=d.querySelector('.pn-tabwrap'),lead=d.querySelector('.pn-tab-lead'),label=d.querySelector('.pn-tab-t'),x=d.querySelector('.pn-tab-x');
  const tr=t.getBoundingClientRect(),lr=lead.getBoundingClientRect(),xr=x.getBoundingClientRect();
  result.push({dock:c.dock,touch:c.touch,named:!!c.named,square:tr.width===34&&tr.height===34,labelHidden:w.getComputedStyle(label).display==='none',iconVisible:lr.width>0&&w.getComputedStyle(lead).visibility==='visible',centered:Math.abs((tr.left+tr.width/2)-(lr.left+lr.width/2))<1,closeVisible:w.getComputedStyle(x).opacity==='1',closeClear:!(tr.left+tr.width/2>=xr.left&&tr.left+tr.width/2<=xr.right&&tr.top+tr.height/2>=xr.top&&tr.top+tr.height/2<=xr.bottom)});
  f.remove();
 }
 document.getElementById('out').textContent=JSON.stringify(result)+'ENDRESULT';
})().catch(e=>document.getElementById('out').textContent=JSON.stringify({error:String(e)})+'ENDRESULT');
</script>`;
const output=readOut(await dumpDom(chrome,{html,prefix:'pane-icons-',virtualTimeBudget:10000}));
assert.notEqual(output.text,null,'Browser must produce measurements');
const rows=JSON.parse(output.text);assert.ok(Array.isArray(rows),JSON.stringify(rows));
let fail=0;
for(const row of rows){
 if(row.named){for(const [k,want] of [['labelHidden',false],['iconVisible',true],['closeVisible',true]]){const ok=row[k]===want;console.log(`${ok?'PASS':'FAIL'} dock 켜진 탭(이름 · × · #6629) ${k}=${want}`);if(!ok)fail++;}continue;}
 for(const k of ['square','labelHidden','iconVisible','centered','closeClear',...(row.touch&&!row.dock?['closeVisible']:[])]){const ok=row[k]===true;console.log(`${ok?'PASS':'FAIL'} dock=${row.dock} touch=${row.touch} ${k}`);if(!ok)fail++;}}
console.log(JSON.stringify(rows));process.exitCode=fail?1:0;
