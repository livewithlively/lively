// #6448 — Codex 0.172.0 · 0.177.4 실측 화면. 본문과 실제 답할 수 있는 대기열을 구별한다.
import assert from 'node:assert/strict';
import test from 'node:test';
import { codexQuestion, questionShortcut } from '../dist/standalone/codex-questions.js';
import { importTerminalModule } from './standalone-terminal-env.mjs';

const history = ['? 어떤 방식으로 진행할까요?', '', '  • 수정과 검증만 진행', '  • 검증 후 반영', '◦ Working (3s • esc to interrupt)'];
const queue = '• Queued follow-up inputs';
const composer = [' ', '› Ask Codex to do anything    ', '', '  ← for agents · ? for shortcuts'];
const pending = [...history, queue, '  ? 1 question', '    ⇧← to answer', ...composer];
const menu = [queue, '', '  어떤 방식으로 진행할까요?', '', '  › 1. 수정과 검증만', '       진행', '    2. 검증 후 반영', '    3. Other', '',
  '  enter submit   ⌃] skip   ⇧→ main prompt', ''];
const left = { type: 'keydown', key: 'ArrowLeft', shiftKey: true };
const right = { ...left, key: 'ArrowRight' };

test('지난 질문, 글머리표, 승인 메뉴, 대기 0개, 답변이 끝난 화면은 그대로 둔다', () => {
  for (const lines of [[], history, [...history, ...composer], pending.slice(0, -4), pending.filter(x => x !== queue),
    pending.map(s => s.replace('1 question', '0 questions')), [...history, '› 1. Yes', '  2. No', 'Press enter to confirm or esc to cancel'],
    [...menu, ...composer]]) assert.equal(codexQuestion(lines), null);
  assert.equal(questionShortcut(left, null), null);
});

test('대기 중엔 ⇧←만, 다른 수정자나 한글 조합 중에는 가로채지 않는다', () => {
  const q = codexQuestion(pending);
  assert.deepEqual(q, { kind: 'pending', count: 1 });
  assert.equal(questionShortcut(left, q), '\x1b[1;2D');
  for (const e of [right, { ...left, altKey: true }, { ...left, ctrlKey: true }, { ...left, metaKey: true },
    { ...left, shiftKey: false }, { ...left, isComposing: true }, { ...left, keyCode: 229 }]) assert.equal(questionShortcut(e, q), null);
});

test('코덱스가 질문 옆에 남은 초를 표시해도 답변 버튼과 단축키를 유지한다', () => {
  const timed = text => codexQuestion(pending.map(s => s.replace('1 question', text)));
  for (const line of ['1 question · 11s', '1 question · 6s', '1 question · 0s', '1 question']) {
    const q = timed(line);
    assert.deepEqual(q, { kind: 'pending', count: 1 });
    assert.equal(questionShortcut(left, q), '\x1b[1;2D');
  }
  assert.deepEqual(timed('2 questions · 1s'), { kind: 'pending', count: 2 });
  assert.equal(timed('0 questions · 9s'), null);
  assert.equal(timed('1 question · answered'), null);
});

test('여러 질문은 안내가 있는 방향으로 전환한다', () => {
  assert.equal(codexQuestion(pending.map(s => s.replace('1 question', '2 questions'))).count, 2);
  assert.equal(questionShortcut(left, codexQuestion([...menu, '  ⇧← next question'])), '\x1b[1;2D');
  const last = codexQuestion(menu.map(s => s.replace('main prompt', 'prev question')));
  assert.equal(last.previous, true);
  assert.equal(questionShortcut(right, last), '\x1b[1;2C');
  assert.equal(questionShortcut(left, last), null);
});

test('여러 줄 선택지와 9번의 클릭 위치를 맞춘다', () => {
  const q = codexQuestion(menu);
  assert.deepEqual(q.choices[0], { number: 1, label: '수정과 검증만 진행', row: 4, height: 2 });
  assert.equal(q.choices[1].row, 6);
  const nine = [...menu.slice(0, 8), ...Array.from({length: 6}, (_, i) => '    ' + (4+i) + '. 답'), ...menu.slice(8)];
  assert.equal(codexQuestion(nine).choices[8].row, 13);
});

test('좁은 화면의 자유 입력은 선택지 없이 입력창으로 돌아갈 수 있다', () => {
  const free = codexQuestion([queue, '  직접 입력해 주세요', '  Type your answer', '  enter submit   ⌃] skip', '  ⇧→ main prompt']);
  assert.deepEqual(free.choices, []);
  assert.equal(questionShortcut(right, free), '\x1b[1;2C');
});

test('터미널 키와 버튼은 실제 질문에만 전달한다. 번호 한 글자 뒤에 Enter를 더 보내지 않는다', async () => {
  const m = await importTerminalModule();
  function node() {
    return { children: [], style: {}, append(...xs) { this.children.push(...xs); },
      replaceChildren(...xs) { this.children = xs; }, remove() { this.removed = true; },
      addEventListener(k, fn) { this[k] = fn; }, setAttribute(k, v) { this[k] = v; } };
  }
  document.createElement = node;
  const pane = node(), screen = node(), sent = [];
  let lines = pending, handle, parse;
  const term = {
    rows: 24, element: { querySelector: () => screen }, hasSelection: () => false, focus() {}, onScroll() {}, onResize() {},
    onWriteParsed(fn) { parse = fn; }, attachCustomKeyEventHandler(fn) { handle = fn; },
    buffer: { active: { baseY: 0, viewportY: 0, cursorX: 2, cursorY: 19, getLine: i => ({ translateToString: () => lines[i] || '' }) } },
  };
  const ws = { readyState: 1, send: s => sent.push(JSON.parse(s).d) };
  m.__injectRefsForTest({ term, ws, termMeta: { harness: 'codex', termUi: { choiceNeedsEnter: true } } });
  m.setupClipboard();
  m.setupQuestionBar(pane);
  const scan = async () => { parse(); await new Promise(resolve => setTimeout(resolve, 180)); };
  await scan();
  const bar = pane.children[0];
  assert.equal(bar.hidden, false);
  bar.children[1].click({ detail: 1 });
  assert.equal(handle({ ...left, preventDefault() {} }), false);
  assert.deepEqual(sent, ['\x1b[1;2D', '\x1b[1;2D']);
  lines = menu;
  await scan();
  const rows = screen.children[0];
  const second = rows.children[1];
  assert.equal(second['aria-label'], '2. 검증 후 반영');
  second.click({ detail: 1 });
  second.click({ detail: 2 });
  ws.readyState = 3;
  second.click({ detail: 1 });
  ws.readyState = 1;
  term.buffer.active.baseY = 1;
  second.click({ detail: 1 });
  term.buffer.active.baseY = 0;
  lines = [...history, ...composer];
  second.click({ detail: 1 });
  assert.deepEqual(sent.slice(2), ['2']);
  await scan();
  assert.equal(bar.hidden, true);
  assert.equal(rows.removed, true);
  lines = pending;
  m.__injectRefsForTest({ termMeta: { harness: 'claude', termUi: {} } });
  await scan();
  assert.equal(bar.hidden, true);
});
