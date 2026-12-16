import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runSlackScrumPost, type SlackRunDeps } from './agile-slack-publish-run.js';
const input = { users: ['U0TEST0001'], target: { channel: 'C0TEST0001', ts: '1797375625.680249', team: null, url: 'https://example.slack.com/archives/C0TEST0001/p1797375625680249' }, message: { text: '본문', html: '<div>본문</div>', editor_text: '본문', hash: 'digest' }, operation: 'operation-1' };
function fixture(overrides: Partial<SlackRunDeps> = {}) {
  const calls: string[] = [];
  const deps: SlackRunDeps = { open: async () => '1', login: async () => false, active: async () => { calls.push('active'); }, phase: async p => { calls.push(p); }, wait: async () => {}, now: () => 1000,
    page: async (_tab, a) => { calls.push(a.action); return a.action === 'open' ? { code: 'ready' } : a.action === 'prepare' ? { code: 'prepared' } : a.action === 'send' ? { code: 'sending' } : { code: 'posted', ts: '1797376000.000001' }; }, ...overrides };
  return { deps, calls };
}
test('본인 계정과 스레드가 준비되고 보내기 전 권한을 다시 확인한 뒤 한 번만 게시한다', async () => {
  const { deps, calls } = fixture(); const r = await runSlackScrumPost(input, deps);
  assert.equal(r.status, 'sent'); assert.equal(calls.filter(c => c === 'send').length, 1); assert.equal(calls.filter(c => c === 'active').length, 2);
});
test('다른 계정이거나 작성 중인 글이 있으면 보내지 않는다', async () => {
  for (const code of ['wrong_account', 'draft_exists', 'context_changed']) {
    const f = fixture({ page: async (_t, a) => ({ code: a.action === 'open' ? code : 'prepared' }) });
    assert.equal((await runSlackScrumPost(input, f.deps)).status, 'failed'); assert(!f.calls.includes('sending'));
  }
});
test('보내기 응답이 끊기면 결과 불명으로 남기고 재전송하지 않는다', async () => {
  const f = fixture(); let sends = 0; f.deps.page = async (_t, a) => { if (a.action === 'send') { sends++; throw Error('timeout'); } return { code: a.action === 'open' ? 'ready' : 'prepared' }; };
  const r = await runSlackScrumPost(input, f.deps); assert.equal(r.status, 'unknown'); assert.equal(sends, 1);
});
test('미리보기에서는 보내기와 최종 게시 권한 호출을 하지 않는다', async () => {
  const f = fixture(); const r = await runSlackScrumPost({ ...input, dry_run: true }, f.deps);
  assert.equal(r.status, 'preview'); assert(!f.calls.includes('send')); assert.equal(f.calls.filter(c => c === 'active').length, 1);
});
test('이미 같은 본문이 있으면 중복으로 준비하거나 보내지 않는다', async () => {
  const f = fixture({ page: async () => ({ code: 'posted', ts: '1797376000.000001' }) });
  assert.equal((await runSlackScrumPost(input, f.deps)).status, 'sent'); assert(!f.calls.includes('prepare')); assert(!f.calls.includes('send'));
});
test('보내기 직전에 권한이 사라지면 게시하지 않는다', async () => {
  const f = fixture(); let checks = 0; f.deps.active = async () => { if (++checks > 1) throw Error('revoked'); };
  assert.equal((await runSlackScrumPost(input, f.deps)).status, 'failed'); assert(!f.calls.includes('send'));
});

test('슬랙 원문 리디렉션 대신 로그인된 웹에서 대상 채널과 스레드로 이동한다',async()=>{
 const opened:string[]=[];const f=fixture();let checks=0;
 f.deps.open=async(url)=>{opened.push(url);return '1';};
 const original=f.deps.page;f.deps.page=async(tab,a)=>a.action==='open'&&checks++<2?{code:'navigate_thread',team:'T0TEAM0001'}:original(tab,a);
 assert.equal((await runSlackScrumPost(input,f.deps)).status,'sent');
 assert.equal(opened.length,2);assert.equal(opened[0],'https://app.slack.com/client/');assert.equal(opened[1],'https://app.slack.com/client/T0TEAM0001/C0TEST0001/thread/C0TEST0001-1797375625.680249');
});
