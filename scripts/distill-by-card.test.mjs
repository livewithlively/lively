// 증류하는 AI를 고르는 카드와 업무의 칸(#6128 · #6131) — 고르는 칸의 값, 설명, 저장하는 값.
//  이게 틀리면: 라이블리 AI로 도는 곳의 화면이 «연결한 AI 계정» 이라고 말하고, 사람은 자료가 어디로 가는지 모른다.
import assert from 'node:assert/strict';
import test from 'node:test';
import { loadAppModule } from './app-ui-load.mjs';

const st = globalThis.__by = { calls: [], asked: [], toasts: [], agree: true };
const { byCard, byField, hasChoice, restingWhy } = await loadAppModule('apps/builtin/distill/ui/by-card.ts', {
  '@lively/ui': `const st = globalThis.__by;
    export const el = (tag, a = {}, ...kids) => ({ tag, a, kids: kids.flat(9).filter(Boolean), value: a.value ?? '', disabled: !!a.disabled, on: {},
      addEventListener(t, f) { (this.on[t] ??= []).push(f); }, dispatchEvent() { return true; }, fire(t) { return Promise.all((this.on[t] ?? []).map((f) => f({}))); } });
    export const toast = (t) => { st.toasts.push(t); }; export const confirmDialog = async (o) => { st.asked.push(o); return st.agree; };`,
  '@lively/shell': `export const hasScope = () => true; export const api = async (p, o) => { globalThis.__by.calls.push(JSON.parse(o?.body ?? 'null')); return {}; };`,
});
const OPEN = { state: 'open', reason: null, until: null, message: null, used: 0, limit: null, priced: false };
const view = (o = {}) => ({ workspace: null, others: 'account', use: OPEN, duties: [], ...o });
const all = (n) => [n, ...(n?.kids ?? []).flatMap(all)], pickOf = (c) => all(c).find((n) => n.tag === 'select'), textOf = (c) => all(c).map((n) => n.a?.text ?? '').join(' ');
const fresh = (o) => { Object.assign(st, { calls: [], asked: [], toasts: [], agree: true }); return byCard(view(o), () => {}); };

test('S1 고르는 칸은 정한 값을, 정하지 않았으면 기본값을 보여 준다', () => {
  for (const [o, want] of [[{}, 'account'], [{ base: 'account' }, 'account'], [{ base: 'lively', others: 'lively' }, 'lively'], [{ workspace: 'account', base: 'lively' }, 'account'], [{ workspace: 'lively', others: 'lively', base: 'account' }, 'lively']]) {
    const c = fresh(o); assert.equal(pickOf(c).value, want, JSON.stringify(o));
    assert.match(textOf(c), want === 'lively' ? /알맞은 모델을 골라/ : /연결한 AI 계정으로 돌립니다/, JSON.stringify(o));
  }
});
test('S2 기본값으로 라이블리 AI가 도는 곳에서 AI 계정으로 되돌린다 — 묻지 않고, 워크스페이스 값으로 적는다', async () => {
  const p = pickOf(fresh({ base: 'lively', others: 'lively' })); p.value = 'account'; await p.fire('change');
  assert.deepEqual(st.calls, [{ by: 'account' }]); assert.equal(st.asked.length, 0); assert.match(st.toasts[0], /연결한 AI 계정/);
});
test('S3 라이블리 AI로 바꿀 때는 묻고, 그만두면 전의 값으로 돌아온다', async () => {
  const p = pickOf(fresh({ workspace: 'account', base: 'lively' })); st.agree = false; p.value = 'lively'; await p.fire('change'); assert.deepEqual([p.value, st.calls.length, st.asked.length], ['account', 0, 1]);
  const q = pickOf(fresh({ base: 'account' })); q.value = 'lively'; await q.fire('change'); assert.deepEqual(st.calls, [{ by: 'lively' }]); assert.match(st.asked[0].message, /본문을 보관하지 않습니다/);
});
test('S4 따로 정한 업무만 센다 — 기본값과 같게 정한 업무는 빼고', () => {
  const duties = [{ id: 1, key: 'a', chosen: 'account', by: 'account' }, { id: 2, key: 'b', chosen: 'lively', by: 'lively' }, { id: 3, key: 'c', chosen: null, by: 'lively' }];
  assert.match(textOf(fresh({ base: 'lively', others: 'lively', duties })), /업무 1개는 따로/); assert.ok(!/따로 정했습니다/.test(textOf(fresh({ base: 'lively', others: 'lively', duties: duties.slice(1) }))));
});
test('S5 업무의 칸은 무엇을 따르는지 말하고, 비워 두면 지금 도는 쪽을 말한다', async () => {
  const f = byField(view({ base: 'lively', others: 'lively', duties: [{ id: 7, key: 'a', chosen: null, by: 'lively' }] }), 7);
  assert.match(f.sel.kids[0].a.text, /지금은 라이블리 AI/); assert.equal(f.now(), 'lively'); assert.equal(f.changed(), false);
  st.calls = []; f.sel.value = 'account'; assert.equal(f.now(), 'account'); assert.equal(f.changed(), true); await f.save('a'); assert.deepEqual(st.calls, [{ by: 'account', duty: 'a' }]);
  assert.match(byField(view({ workspace: 'account', base: 'lively' }), null).sel.kids[0].a.text, /지금은 연결한 AI 계정/); assert.match(byField(view(), null).sel.kids[0].a.text, /지금은 연결한 AI 계정/);
});
test('S6 쓸 수 없는 곳에는 그리지 않는다. 기본값으로 돌다가 쉬는 업무에는 까닭을 보여 준다', () => {
  const none = { ...OPEN, state: 'none', message: '쓸 수 없습니다' }, off = { ...OPEN, state: 'blocked', reason: 'daily', message: '오늘 쓸 수 있는 양을 다 썼습니다' };
  assert.equal(hasChoice(null), false); assert.equal(byCard(view({ use: none }), () => {}), null); assert.equal(byField(view({ use: none }), 7), null);
  const v = view({ base: 'lively', others: 'lively', use: off, duties: [{ id: 7, key: 'a', chosen: null, by: 'lively' }] }); assert.equal(restingWhy(v, 7), off.message); assert.match(textOf(byCard(v, () => {})), /쉬는 중/);
});
test('S7 기본값이 바뀔 날이 정해졌으면 아직 쓸 수 없는 곳에도 알리고, 연결한 AI 계정을 계속 쓰겠다고 고를 수 있다', async () => {
  const none = { ...OPEN, state: 'none', message: '쓸 수 없습니다' }, o = { base: 'account', from: '2027-01-06', use: none }, c = fresh(o);
  assert.equal(hasChoice(view(o)), true); assert.match(textOf(c), /1월 6일부터 라이블리 AI가 증류합니다/); assert.match(textOf(c), /라이블리 서버를 거쳐 AI 모델로/); assert.equal(pickOf(c), undefined, '아직 고를 수 없는 칸은 보이지 않는다');
  const keep = all(c).find((n) => n.tag === 'button'); assert.match(keep.a.text, /연결한 AI 계정 계속 쓰기/); await keep.fire('click'); assert.deepEqual(st.calls, [{ by: 'account' }]); assert.equal(st.asked.length, 0); assert.match(st.toasts[0], /연결한 AI 계정/);
  for (const x of [{ from: null }, {}, { workspace: 'account', from: null }]) assert.ok(!all(fresh({ base: 'account', ...x })).some((n) => n.tag === 'button'), '예고가 없으면 단추도 없다');
  const now = fresh({ base: 'account', from: '2027-01-06' }); assert.equal(pickOf(now).value, 'account', '이미 쓸 수 있는 곳에서는 지금 바꿀 수도 있다'); assert.ok(all(now).some((n) => n.tag === 'button'));
  assert.match(byField(view(o), null).sel.kids[0].a.text, /지금은 연결한 AI 계정/);
});
