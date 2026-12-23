// #6787 — 터미널에서 답을 고른 순간 «확인 필요» 를 끈다: 액자의 판정(web/standalone/ask-screen.ts · terminal.ts watchAsk)과 덧씌움(web/ask-answered.ts).
//  화면은 2026-12-23 Claude Code 2.1.357 실측(화면 끝 몇 줄)이고, 판정 규칙은 하네스 어댑터가 세션 메타로 보내는 그 값(termUiWire)을 쓴다.
//
//  판정 표 — 액자(readAsk)와 서버(askOnScreen)가 같은 답을 낸다:
//   A1 승인 · 질문 · 폴더 신뢰 창           → open
//   A2 답한 뒤(턴이 돈다 · 끝났다 · 글을 쳐 뒀다) → none, busy 는 턴이 돌 때만
//   A3 빈 화면 · 부팅 · 규칙 없음 · 규칙이 깨졌다 → null
//  덧씌움 표(목록 행 × 액자의 말):
//   B1 확인 필요 × none(턴이 돈다)  → awaiting 끔 · 작업 중          B2 〃 × none(끝났다) → awaiting 끔 · 쉬는 중
//   B3 확인 필요 × open · 모름       → 그대로(진짜 물음을 숨기지 않는다) B4 확인 필요가 아닌 행 × none → 받은 행 그대로
//   B5 같은 말은 한 번만 알리고, null 이면 앞의 말을 버린다
//   B6 말이 끊긴 지 20초(정확히)면 목록 값으로 돌아간다 · 그 안에 다시 말하면 이어진다(소켓이 열린 채 굳은 화면이 물음을 가리지 않게)
//  액자 표(watchAsk — 액자 안에서만):
//   F1 붙은 직후(새 출력 전) → 말하지 않는다   F2 묻는 창 → open   F3 답을 골랐다 → none(0.3초 안)
//   F7 같은 화면이라도 새 출력을 받으면 5초마다 다시 말하고, 출력이 없으면 말하지 않는다
//   F4 연결이 끊겼다 → null   F5 다시 붙었지만 새 출력 전 → 옛 화면으로 말하지 않는다   F6 단독 창(액자 아님) → 아무것도 안 보낸다
import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { buildSync } from 'esbuild';
import { askOnScreen, harnessIo } from '../dist/terminal/harness-io/adapter.js';
import { termUiWire } from '../dist/terminal/harness-io/term-ui.js';
import { askRuleOf, readAsk } from '../dist/standalone/ask-screen.js';
import { importTerminalModule } from './standalone-terminal-env.mjs';

const APPROVE = [' Do you want to proceed?', ' ❯ 1. Yes', '   2. Yes, and always allow access to /tmp/probe from this project', '   3. No', '', ' tab to amend · ctrl+x r to report unwanted prompt · esc to cancel'];
const QUESTION = ['❯ 1. 빨강', '  2. 파랑', '  3. Type something.', '────────', '  4. Chat about this', '', '↑/↓ to navigate · enter to select · esc to cancel'];
const TRUST = [' ❯ 1. Yes, I trust this folder', '   2. No, exit', '', ' enter to confirm · esc to cancel'];
const RUNNING = ['⏺ Bash(sleep 20)', '✳ Simmering… (3s)', '────────', '❯ ', '────────', '  ⏸ manual mode on · esc to interrupt'];
const DONE = ['⏺ 끝냈습니다.', '────────', '❯ ', '────────', '  ⏸ manual mode on · ? for shortcuts'];
const TYPED = ['────────', '❯ 1. 이렇게 쓴 글', '────────', '  ⏸ manual mode on'];
const io = harnessIo('claude').term;
const rule = askRuleOf(JSON.parse(JSON.stringify(termUiWire(io).ask)));
const padded = (lines) => [...lines, '', '  ', ''];

test('A1 A2 A3 액자와 서버가 같은 화면을 같게 읽는다', () => {
  for (const [name, lines, state, busy] of [['승인', APPROVE, 'open', false], ['질문', QUESTION, 'open', false], ['신뢰', TRUST, 'open', false],
    ['도는 중', RUNNING, 'none', true], ['끝', DONE, 'none', false], ['친 글', TYPED, 'none', false], ['빈 화면', [], null, false], ['부팅', ['Loading…'], null, false]]) {
    assert.deepEqual(readAsk(padded(lines), rule), { state, busy }, name);
    assert.equal(askOnScreen(padded(lines), io.ask), state, `${name} — 서버`);
  }
  assert.deepEqual(readAsk(RUNNING, null), { state: null, busy: false });
  for (const bad of [null, undefined, {}, { open: 'a' }, { open: '(', none: 'b' }]) assert.equal(askRuleOf(bad), null);
});

const mod = buildSync({ entryPoints: [path.resolve(import.meta.dirname, '../web/ask-answered.ts')], bundle: true, format: 'esm', write: false, platform: 'browser', target: 'es2020', logLevel: 'silent' }).outputFiles[0].text;
const { settleAsk, noteAsk, ASK_EVENT, ASK_HOLD_MS } = await import('data:text/javascript;base64,' + Buffer.from(mod).toString('base64'));

test('B1 B2 B3 B4 확인 필요를 끄기만 한다', () => {
  const row = { id: 's1', awaiting: true, agentState: 'waiting', working: false, label: '세션' };
  assert.deepEqual(settleAsk(row, { state: 'none', busy: true }), { ...row, awaiting: false, agentState: 'busy', working: true });
  assert.deepEqual(settleAsk(row, { state: 'none', busy: false }), { ...row, awaiting: false, agentState: 'idle' });
  assert.equal(settleAsk(row, { state: 'open', busy: false }), row);
  assert.equal(settleAsk(row, undefined), row);
  const calm = { id: 's1', awaiting: false, agentState: 'busy' };
  assert.equal(settleAsk(calm, { state: 'none', busy: false }), calm);
  assert.equal(settleAsk(null), null);
});

test('B5 같은 말은 한 번만 알리고 null 이면 앞의 말을 버린다', () => {
  const heard = [];
  globalThis.window = { dispatchEvent: (e) => heard.push([e.type, e.detail]) };
  const row = { id: 's2', awaiting: true, agentState: 'waiting' };
  noteAsk('s2', { state: 'none', busy: false });
  noteAsk('s2', { state: 'none', busy: false });
  assert.equal(settleAsk(row).awaiting, false);
  assert.equal(settleAsk({ ...row, id: 's3' }).awaiting, true);
  noteAsk('s2', null);
  noteAsk('s2', null);
  assert.equal(settleAsk(row), row);
  assert.deepEqual(heard, [[ASK_EVENT, { id: 's2', state: 'none' }], [ASK_EVENT, { id: 's2', state: undefined }]]);
});

/** Date.now 를 앞으로 민다 — 실제로 기다리지 않는다. */
async function ahead(run) { const real = Date.now; let add = 0; const base = real(); Date.now = () => base + add; try { await run((ms) => { add += ms; }); } finally { Date.now = real; } }

test('B6 ★ 말이 끊기면 목록 값으로 돌아간다', async () => {
  globalThis.window = { dispatchEvent() {} };
  const row = { id: 's4', awaiting: true, agentState: 'waiting' };
  await ahead((pass) => {
    noteAsk('s4', { state: 'none', busy: false });
    pass(ASK_HOLD_MS - 1);
    assert.equal(settleAsk(row).awaiting, false);
    noteAsk('s4', { state: 'none', busy: false });
    pass(ASK_HOLD_MS - 1);
    assert.equal(settleAsk(row).awaiting, false, '다시 말하면 이어진다');
    pass(1);
    assert.equal(settleAsk(row), row, '굳은 화면은 물음을 가리지 못한다');
  });
});

async function frame(search) {
  const m = await importTerminalModule({ search });
  const said = [];
  Object.defineProperty(globalThis, 'parent', { configurable: true, writable: true, value: { postMessage: (d) => { if (d.type === 'lively-term-ask') said.push([d.state, d.busy, d.id]); } } });
  let lines = [], parse = null;
  const term = { rows: 24, onWriteParsed(fn) { parse = fn; },
    buffer: { active: { baseY: 0, viewportY: 0, cursorX: 0, cursorY: 0, getLine: (i) => ({ translateToString: () => lines[i] || '' }) } } };
  const ws = { readyState: 1 };
  m.__injectRefsForTest({ term, ws, termMeta: { harness: 'claude', termUi: termUiWire(io) } });
  m.watchAsk();
  const wait = () => new Promise((z) => setTimeout(z, 300));
  return { said, ws, wait, show: (x) => { lines = x; }, write: async (x) => { lines = x; parse?.(); await wait(); }, meta: () => m.__injectRefsForTest({ termMeta: { harness: 'claude', termUi: termUiWire(io) } }) };
}

test('F1 F2 F3 F4 F5 액자는 새 출력을 본 화면만 말하고 끊기면 «모른다» 로 바꾼다', async () => {
  const f = await frame('?session=s9&embed=1');
  f.show(DONE); f.meta(); await f.wait();
  assert.equal(f.said.filter(([s]) => s).length, 0, 'F1');
  f.said.length = 0;
  await f.write(QUESTION);
  assert.deepEqual(f.said, [['open', false, 's9']], 'F2');
  await f.write(RUNNING);
  await f.write([...RUNNING]);
  assert.deepEqual(f.said.slice(1), [['none', true, 's9']], 'F3');
  f.ws.readyState = 3; f.meta(); await f.wait();
  assert.deepEqual(f.said.slice(2), [[null, false, 's9']], 'F4');
  f.ws.readyState = 1; f.meta(); await f.wait();
  assert.equal(f.said.length, 3, 'F5');
});

test('F7 같은 화면은 새 출력을 받았을 때만 5초마다 다시 말한다', async () => {
  const f = await frame('?session=s9&embed=1');
  await ahead(async (pass) => {
    await f.write(DONE);
    await f.write(DONE);
    assert.equal(f.said.length, 1, '5초 안');
    pass(5_000);
    f.meta(); await f.wait();
    assert.equal(f.said.length, 1, '새 출력이 없다');
    await f.write(DONE);
    assert.equal(f.said.length, 2);
  });
});

test('F6 단독 창은 아무것도 보내지 않는다', async () => {
  const f = await frame('?session=s9');
  await f.write(QUESTION);
  assert.deepEqual(f.said, []);
});
