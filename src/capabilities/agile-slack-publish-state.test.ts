import assert from 'node:assert/strict';
import {test} from 'node:test';
import {build} from 'esbuild';
import {randomUUID} from 'node:crypto';
const fixtureKey='__slack_state_'+randomUUID();
const fixtureGlobal=globalThis as unknown as Record<string,Record<string,unknown>>;
const code=await build({entryPoints:['src/capabilities/agile-slack-publish-state.ts'],bundle:true,write:false,platform:'node',format:'esm',plugins:[{name:'private-preference-fixture',setup(b){
 b.onResolve({filter:/\/org\/store\/apps\.js$/},()=>({path:'prefs',namespace:'fixture'}));
 b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:`export async function getMemberPref(){return structuredClone(globalThis[${JSON.stringify(fixtureKey)}]||{});}
 export async function updateMemberPref(app,member,merge){const next=merge(structuredClone(globalThis[${JSON.stringify(fixtureKey)}]||{}));globalThis[${JSON.stringify(fixtureKey)}]=next.prefs;return structuredClone(next.prefs);}`}));
}}]});
const state=await import('data:text/javascript;base64,'+Buffer.from(code.outputFiles[0].text).toString('base64')) as typeof import('./agile-slack-publish-state.js');
const operation='00000000-0000-4000-8000-000000000001';
function seed(status='unknown',now=Date.now()) {
 fixtureGlobal[fixtureKey]={slack_publish:{config:{computer:'my-device',vault_item:null,channel:'C0TEST0001'},post:{operation,day:'2026-12-16',hash:'body-hash',status,phase:'sending',started_at:new Date(now).toISOString(),updated_at:new Date(now).toISOString(),retry_after:new Date(now+12000).toISOString()}}};
}
test('실제 상태 함수가 요청 번호·unknown 상태와 재시도 시각을 모두 확인한다',async()=>{
 const originalNow=Date.now,now=Date.now();Date.now=()=>now;
 try {
  seed('unknown',now);
  await assert.rejects(state.resolveScrumSlackPost('me','00000000-0000-4000-8000-000000000002',false),/상태가 바뀌었/);
  Date.now=()=>now+11999;await assert.rejects(state.resolveScrumSlackPost('me',operation,false),/12초/);
  Date.now=()=>now+12000;const resolved=await state.resolveScrumSlackPost('me',operation,false);assert.equal(resolved.post?.status,'failed');
  await assert.rejects(state.resolveScrumSlackPost('me',operation,true),/상태가 바뀌었/);
  const results=await Promise.all([state.beginScrumSlackPost('me','2026-12-16','body-hash'),state.beginScrumSlackPost('me','2026-12-16','body-hash')]);
  assert.equal(results.filter(r=>r.started).length,1);
 } finally {Date.now=originalNow;delete fixtureGlobal[fixtureKey];}
});
test('응답 불명은 자동으로 다시 보내지 않으며 본인 확인 후 이미 게시됨으로도 해결한다',async()=>{
 seed();const held=await state.beginScrumSlackPost('me','2026-12-16','body-hash');assert.equal(held.started,false);
 const resolved=await state.resolveScrumSlackPost('me',operation,true);assert.equal(resolved.post?.status,'sent');
 assert.equal((await state.beginScrumSlackPost('me','2026-12-16','body-hash')).started,false);
 await assert.rejects(state.beginScrumSlackPost('me','2026-12-16','changed-body'),/이미 올렸/);delete fixtureGlobal[fixtureKey];
});
