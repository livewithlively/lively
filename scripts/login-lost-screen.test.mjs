// #6999 — 쓰던 중에 로그인이 끊겼다는 오류를 터미널 화면에서 알아본다(web/standalone/login-lost.ts · terminal.ts watchLogin).
//  화면은 2026-12-29 Codex 0.180.0 실측이다(모델 요청에만 401 을 주는 가짜 서버). 규칙은 하네스 어댑터가 세션 메타로 보내는 그 값(termUiWire)을 쓴다.
//
//  판정 표(«아니다» 는 입력칸이 떠 있으면 on, 아니면 ''):
//   T1 직접 한 로그인의 오류 뒤에 빈 입력칸          → 끊겼다        T2 빌려 쓰는 로그인의 오류 뒤에 빈 입력칸 → 끊겼다
//   T3 좁은 화면(38칸)에서 여러 줄로 접힌 두 오류     → 끊겼다        T4 오류 뒤에 새 말을 보냈다             → 아니다
//   T5 오류 뒤에 AI 의 답이 왔다                     → 아니다        T6 AI 나 사람의 글이 같은 문구를 썼다    → 아니다
//   T7 다른 오류(연결 끊김 · 한도)                   → 아니다        T8 규칙이 없다 · 깨졌다 · 빈 화면        → 아니다
//   T9 오류 뒤에 묻는 창이 떴다(번호 메뉴)            → 아니다        T10 다른 하네스에는 규칙이 없다          → null
//   T13 평소 입력칸(두 줄을 쓰는 중이어도)               → on            T14 시작하다 죽어 입력칸 자리에 오류가 남았다 → '' · 그 셸에서 다시 켰으면 on
//   T15 입력칸 없이 오류만 남았다(그리는 중 · 끝남)      → ''
//   T11 로그인이 없어 로그인 고르기가 떴다(꺼지지 않는다) → 로그인이 없다   T12 AI 나 사람의 글에 그 메뉴가 있다      → 아니다
//  액자 표(watchLogin — 액자 안에서만):
//   F0 첫 화면 → 무엇이든 한 번 알린다   F1 오류가 떴다 → lost 한 번(F1b 로그인 고르기도 같다)   F2 같은 화면이 다시 그려진다 → 말하지 않는다   F3 새 답이 왔다 → on
//   F4 단독 창 → 아무것도 안 보낸다   F5 화면이 먼저 그려지고 하네스 정보가 나중에 왔다 → 그때 읽어 알린다   F6 입력칸이 사라졌다 → ''
import assert from 'node:assert/strict';
import test from 'node:test';
import { harnessIo } from '../dist/terminal/harness-io/adapter.js';
import { termUiWire } from '../dist/terminal/harness-io/term-ui.js';
import { harnessFailNotice } from '../dist/terminal/catalog.js';
import { loginOnScreen, loginLostRuleOf } from '../dist/standalone/login-lost.js';
import { importTerminalModule } from './standalone-terminal-env.mjs';

const wireOf = (key) => JSON.parse(JSON.stringify(termUiWire(harnessIo(key).term)));
const rule = loginLostRuleOf(wireOf('codex').loginLost);
const HR = '─'.repeat(60);
const COMPOSER = [HR, '› Ask Codex to do anything', HR, '  GPT-6.3 Astra default · ~ · 안녕하세요', '  ← for agents · ? for shortcuts            ⚠ 3 warnings · f2 to view'];
const OWN = ['› 안녕하세요', '', '■ Your access token could not be refreshed because your refresh token was revoked. Please log out', 'and sign in again.', ''];
const LENT = ['› 안녕하세요', '', '■ unexpected status 401 Unauthorized: Your authentication token has been invalidated. Please try', 'signing in again., url: https://example.test/v1/responses', ''];
const OWN38 = ['› hi', '', '■ Your access token could not be', 'refreshed because your refresh token', 'was revoked. Please log out and sign', 'in again.', ''];
const LENT38 = ['› hi', '', '■ unexpected status 401 Unauthorized:', 'Your authentication token has been', 'invalidated. Please try signing in', 'again., url:', 'https://example.test/v1/responses', ''];
const MENU = ['', '  Welcome to Codex, OpenAI\'s command-line coding agent', '', '  Choose how you want to use Codex.', '', '> 1. Sign in with ChatGPT', '     Usage included with Plus, Pro, Business, and Enterprise plans', '', '  2. Sign in with Device Code', '     Sign in from another device with a one-time code', '', '  3. Sign in another way', '     Use an API key or another provider', '', '  Press enter to continue'];
const MENU44 = ['  Welcome to Codex, OpenAI\'s command-line', 'coding agent', '', '  Choose how you want to use Codex.', '', '> 1. Sign in with ChatGPT', '     Usage included with Plus, Pro,', 'Business, and Enterprise plans', '', '  2. Sign in with Device Code', '     Sign in from another device with a', 'one-time code', '', '  3. Sign in another way', '     Use an API key or another provider', '', '  Press enter to continue'];
//  시작하다 죽은 화면(0.180.0 · --no-alt-screen, 너비 100 과 48 에서 실제로 뜬 것). Codex 는 입력칸을 먼저 그리고, 죽을 때 그 줄을 지우지 않는다. 오류가 입력칸 줄에 덮여 남고 그 아래로 안내와 셸이 온다.
const NOTICE = [...harnessFailNotice('codex', { resume: '01a2c090-f320-7703-8668-909590941f4b' }).split('\n'), 'box_kim@acme:/work/shared/project/1$'];
const DIED = ['  >_ OpenAI Codex (v0.180.0)', '     /work/shared/project/1', '', '─'.repeat(100), '› Error: account/read failed: account/read failed: workspace routing discovery unauthorized (401) (c', 'ode -32603)' + '─'.repeat(89), '  ? for shortcuts', ...NOTICE];
const DIED48 = ['─'.repeat(48), '› Error: account/read failed: account/read faile', 'd: workspace routing discovery unauthorized (401', ') (code -32603)ts', '', ...NOTICE];
const seen = (...parts) => loginOnScreen(parts.flat(), rule);

test('T1 T2 T3 로그인이 끊긴 오류 뒤에 입력칸만 있으면 끊긴 것이다', () => {
  assert.ok(rule, '코덱스의 규칙이 실려 온다');
  for (const [name, error] of [['직접', OWN], ['빌림', LENT], ['직접 38칸', OWN38], ['빌림 38칸', LENT38]]) assert.equal(seen(error, COMPOSER), 'lost', name);
  assert.equal(seen(OWN, ['› Ask Codex to do anything', '  ? for shortcuts']), 'lost', '가름줄 없는 판');
});
test('T4 T5 그 뒤로 새 말이나 답이 오면 지난 오류다', () => {
  assert.equal(seen(OWN, ['› 다시 해 줘', '', '• Working (3s • esc to interrupt)', ''], COMPOSER), 'on', '새 말');
  assert.equal(seen(LENT, ['› 다시 해 줘', ''], COMPOSER), 'on', '새 말 · 아직 답 없음');
  assert.equal(seen(OWN, ['• 안녕하세요. 무엇을 도와드릴까요?', ''], COMPOSER), 'on', '답');
});
test('T6 T7 T9 오류 칸의 그 글이 아니면 아니다', () => {
  assert.equal(seen(['› 왜 안 돼', '', '• 화면에 Please log out and sign in again. 이라고 나오면 401 Unauthorized 입니다.', ''], COMPOSER), 'on', 'AI 의 글');
  assert.equal(seen(['› sign in again 이 뭐야', ''], COMPOSER), 'on', '사람의 말');
  assert.equal(seen(['■ stream disconnected before completion: error sending request', ''], COMPOSER), 'on', '연결 끊김');
  assert.equal(seen(["■ You've hit your usage limit. Try again later.", ''], COMPOSER), 'on', '한도');
  for (const error of [OWN, LENT]) assert.equal(seen(error, ['  Would you like to run the following command?', '› 1. Yes, proceed', '  2. No']), '', '묻는 창');
});
test('T11 T12 로그인 고르기가 떠 있으면 로그인이 없는 것이다 — 글에 적힌 메뉴는 아니다', () => {
  for (const [name, menu] of [['너비 100', MENU], ['너비 44', MENU44], ['다른 줄을 고름', MENU.map((l) => l.replace(/^> 1/, '  1').replace(/^  2/, '> 2'))]]) assert.equal(seen(menu), 'lost', name);
  assert.equal(seen(['› 로그인은 어떻게 해', '', '• 메뉴에서 고르세요.', '', '  1. Sign in with ChatGPT', '  2. Sign in with Device Code', ''], COMPOSER), 'on', 'AI 의 글');
  assert.equal(seen(['  Sign in another way', '', '> 1. Use an OpenAI API key', '  2. Use Amazon Bedrock', '', '  Press enter to continue']), '', '사람이 다른 방법을 고르는 중');
});
test('T13 T14 T15 입력칸이 떠 있을 때만 켜져 있다고 한다', () => {
  assert.equal(seen(COMPOSER), 'on', '빈 입력칸');
  assert.equal(seen(['› 안녕하세요', '', '• 안녕하세요.', ''], COMPOSER), 'on', '답을 마친 화면');
  assert.equal(seen(['› 첫 줄', '  둘째 줄', '─'.repeat(100), '']), 'on', '두 줄을 쓰는 중');
  assert.equal(seen(DIED), '', '시작하다 죽었다');
  assert.equal(seen(DIED48), '', '시작하다 죽었다 · 좁은 화면');
  assert.equal(seen(DIED, COMPOSER), 'on', '그 셸에서 다시 켰다');
  assert.equal(seen(OWN), '', '오류만 있고 입력칸이 없다');
});
test('T8 T10 규칙이나 화면이 없으면 아니다', () => {
  assert.equal(loginOnScreen([...OWN, ...COMPOSER], null), '');
  assert.equal(seen([]), '');
  assert.equal(loginOnScreen(MENU, null), '');
  for (const bad of [undefined, null, '', 3, '(', {}, { error: 'x' }, { error: '(', menu: 'x' }]) assert.equal(loginLostRuleOf(bad), null, String(bad));
  assert.equal(wireOf('claude').loginLost, null);
});

async function frame(search, meta = true) {
  const m = await importTerminalModule({ search });
  const said = [];
  Object.defineProperty(globalThis, 'parent', { configurable: true, writable: true, value: { postMessage: (d) => { if (d.type === 'lively-term-login') said.push([d.seen, d.id]); } } });
  let lines = [], parse = null;
  const term = { rows: 30, onWriteParsed(fn) { parse = fn; },
    buffer: { active: { baseY: 0, viewportY: 0, cursorX: 0, cursorY: 0, getLine: (i) => ({ translateToString: () => lines[i] || '' }) } } };
  const termMeta = { harness: 'codex', termUi: wireOf('codex') };
  m.__injectRefsForTest({ term, ws: { readyState: 1 }, termMeta: meta ? termMeta : { harness: 'codex', termUi: { ...termMeta.termUi, loginLost: null } } });
  m.watchLogin();
  return { said, meta: async () => { m.__injectRefsForTest({ termMeta }); await new Promise((z) => setTimeout(z, 600)); }, write: async (x) => { lines = x; parse?.(); await new Promise((z) => setTimeout(z, 600)); } };
}

test('F0 F1 F2 F3 F6 액자는 첫 화면과 달라진 화면을 한 번씩 알린다', async () => {
  const f = await frame('?session=s6&embed=1'), last = () => f.said.splice(0);
  await f.write(COMPOSER);
  assert.deepEqual(last(), [['on', 's6']], 'F0');
  await f.write([...OWN, ...COMPOSER]);
  assert.deepEqual(last(), [['lost', 's6']], 'F1');
  await f.write([...OWN, ...COMPOSER]);
  assert.deepEqual(last(), [], 'F2');
  await f.write([...OWN, '• 안녕하세요.', '', ...COMPOSER]);
  assert.deepEqual(last(), [['on', 's6']], 'F3');
  await f.write(MENU);
  assert.deepEqual(last(), [['lost', 's6']], 'F1b');
  await f.write(DIED);
  assert.deepEqual(last(), [['', 's6']], 'F6');
});
test('F0 시작하지 못한 화면이 첫 화면이어도 알린다', async () => {
  const f = await frame('?session=s6&embed=1');
  await f.write(DIED);
  assert.deepEqual(f.said, [['', 's6']]);
});
test('F5 하네스 정보가 화면보다 늦게 오면 그때 읽는다', async () => {
  const f = await frame('?session=s6&embed=1', false);
  await f.write(MENU);
  assert.deepEqual(f.said, [], '규칙이 없으면 읽지 않는다');
  await f.meta();
  assert.deepEqual(f.said, [['lost', 's6']]);
});
test('F4 단독 창은 아무것도 보내지 않는다', async () => {
  const f = await frame('?session=s6');
  await f.write([...OWN, ...COMPOSER]);
  assert.deepEqual(f.said, []);
});
