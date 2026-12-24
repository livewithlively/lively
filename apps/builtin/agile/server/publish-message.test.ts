import assert from 'node:assert/strict';
import {test} from 'node:test';
import {assertSlackRetrySafe,scrumMessage,reminderTarget,isScrumReminder,checkPublishDay,previousBusinessDay,dayInZone} from './publish-message.js';
const day='2026-12-16', channel='C0TEST0001', ts='1797375625.680249';
const row={external_id:channel+':'+ts,external_url:'https://team.slack.com/archives/'+channel+'/p'+ts.replace('.',''),body_md:'10:30까지 스크럼 내용을 적어주세요. 앱에서 바로 쓰기',fields:{bot_id:'B0WORKFLOW',ts}};
const current={day,plan:[{body:'A < B & C',depth:0},{body:'세부 항목',depth:1}],extra:[]};
test('직전 영업일은 끝낸 일과 추가 기록만, 오늘은 세부 항목까지 서식과 빈 줄을 보존한다',()=>{
 const message=scrumMessage({day:'2026-12-15',plan:[{body:'끝낸 일',depth:0,done:true},{body:'제외할 세부',depth:1,done:true},{body:'미완료',depth:0}],extra:[{body:'추가로 한 일',depth:0}]},current);
 assert.match(message.text,/직전 영업일 한 일\n• 끝낸 일\n• 추가로 한 일\n\n오늘 할 일/);
 assert(!message.text.includes('미완료'));assert(!message.text.includes('제외할 세부'));assert.match(message.html,/A &lt; B &amp; C<\/li><li class="ql-indent-1">세부 항목/);assert.match(message.html,/<div>&nbsp;<\/div>/);
 assert.equal(message.hash,scrumMessage({day:'2026-12-15',plan:[{body:'끝낸 일',depth:0,done:true}],extra:[{body:'추가로 한 일',depth:0}]},current).hash);
});
test('빈 오늘 계획은 게시하지 않고 본문 변경에 따라 중복 방지 지문이 달라진다',()=>{
 assert.throws(()=>scrumMessage(undefined,{...current,plan:[]}),/오늘 할 일/);
 assert.notEqual(scrumMessage(undefined,current).hash,scrumMessage(undefined,{...current,plan:[{body:'바뀐 일',depth:0}]}).hash);
});
test('오늘 같은 채널의 봇 리마인더만 찾아 원문 스레드 주소를 만든다',()=>{
 const target=reminderTarget([row,{...row,fields:{ts}},{...row,external_id:'C0OTHER001:'+ts}],channel,day,'Asia/Seoul');
 assert.equal(target.ts,ts);assert.equal(new URL(target.url).searchParams.get('thread_ts'),ts);
});
test('봇이 올린 스크럼 리마인더만 리마인더로 본다 — 이런 글이 없는 워크스페이스에는 게시 단추를 내지 않는다',()=>{
 assert.equal(isScrumReminder(row),true);assert.equal(isScrumReminder({...row,fields:{},body_md:'',raw:{raw:{bot_id:'B0WORKFLOW',text:row.body_md}}}),true);
 for(const other of [{...row,fields:{ts}},{...row,body_md:'10:30 회의가 있습니다.'},{...row,body_md:'스크럼은 오후에 합니다.'},{...row,body_md:''}])assert.equal(isScrumReminder(other),false);
});
test('다른 날, 가짜 주소, 개인이 쓴 글, 서로 다른 두 리마인더는 자동 선택하지 않는다',()=>{
 for(const bad of [{...row,external_url:'https://slack.com.evil.test/archives/'+channel+'/p'+ts.replace('.','')},{...row,fields:{ts}}, {...row,external_url:'https://team.slack.com/archives/C0OTHER001/p'+ts.replace('.','')}])assert.throws(()=>reminderTarget([bad],channel,day,'Asia/Seoul'));
 assert.throws(()=>reminderTarget([row],channel,'2026-12-17','Asia/Seoul'));
 const ts2='1797375685.680249';assert.throws(()=>reminderTarget([row,{...row,external_id:channel+':'+ts2,external_url:row.external_url.replace(ts.replace('.',''),ts2.replace('.','')),fields:{bot_id:'B0WORKFLOW',ts:ts2}}],channel,day,'Asia/Seoul'),/여러 개/);
});
test('조직 시간대의 당일 평일만 게시하며 월요일은 금요일을 읽는다',()=>{
 assert.equal(previousBusinessDay('2026-12-14'),'2026-12-11');
 assert.equal(dayInZone(new Date('2026-12-15T16:00:00Z'),'Asia/Seoul'),day);
 assert.doesNotThrow(()=>checkPublishDay(day,new Date('2026-12-15T16:00:00Z'),'Asia/Seoul'));
 assert.throws(()=>checkPublishDay('2026-12-15',new Date('2026-12-15T16:00:00Z'),'Asia/Seoul'));
 assert.throws(()=>checkPublishDay('2026-12-19',new Date('2026-12-19T00:00:00Z'),'Asia/Seoul'),/영업일/);
});

test('응답이 즉시 끊겨도 직전 전송 유효기간 안에는 미게시 해결과 재시도를 막는다',()=>{
 const sending=100000, safeAfter=new Date(sending+12000).toISOString();
 assert.throws(()=>assertSlackRetrySafe(safeAfter,sending+1000),/12초/);
 assert.throws(()=>assertSlackRetrySafe(safeAfter,sending+10001),/12초/);
 assert.doesNotThrow(()=>assertSlackRetrySafe(safeAfter,sending+12000));
 assert.throws(()=>assertSlackRetrySafe(undefined,sending+12000));
});
