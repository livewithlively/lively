#!/usr/bin/env node
// 화면을 열 때 서버가 잠깐 답하지 못해도 로그인 창으로 보내지 않는다(web/lib/boot-user.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';

const root = fileURLToPath(new URL('../', import.meta.url));
const code = buildSync({ entryPoints: [root + 'web/lib/boot-user.ts'], bundle: true, write: false, format: 'esm', logLevel: 'silent' }).outputFiles[0].text;
const { readUser } = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));

const fail = (status) => Object.assign(new Error('실패 ' + status), status ? { status } : {});
/** 답을 차례로 준다. 던질 것은 오류로 넣는다. */
const run = async (...answers) => {
  const waits = []; let asks = 0;
  const ask = async () => { const a = answers[Math.min(asks++, answers.length - 1)]; if (a instanceof Error) throw a; return a; };
  const out = await readUser(ask, async (ms) => { waits.push(ms); }).then((value) => ({ value }), (error) => ({ error }));
  return { ...out, asks, waits };
};

test('서버가 잠깐 답하지 못하면 기다렸다가 다시 묻는다', async () => {
  const got = await run(fail(503), fail(), { userId: 'u' });
  assert.deepEqual([got.value, got.asks, got.waits], [{ userId: 'u' }, 3, [1000, 2000]]);
});
test('바로 답하면 한 번만 묻는다', async () => {
  const got = await run({ userId: 'u' });
  assert.deepEqual([got.value, got.asks, got.waits], [{ userId: 'u' }, 1, []]);
});
test('로그인이 끝났거나 권한이 없다는 답은 다시 묻지 않는다', async () => {
  for (const status of [401, 403, 404]) {
    const got = await run(fail(status), { userId: 'u' });
    assert.deepEqual([got.error?.status, got.asks, got.waits], [status, 1, []]);
  }
});
test('계속 답하지 못하면 마지막 오류를 돌려준다', async () => {
  const got = await run(fail(502));
  assert.deepEqual([got.error?.status, got.asks, got.waits.reduce((a, b) => a + b, 0)], [502, 5, 11_000]);
});
test('첫 화면이 이 길로 로그인한 사람을 읽는다', () => {
  const main = readFileSync(root + 'web/main.ts', 'utf8');
  assert.match(main, /state\.me = await readUser\(\(\) => api\('\/api\/ui\/me'\)\);/);
  assert.equal(main.split("api('/api/ui/me')").length, 2, '다른 자리에서 따로 읽지 않는다');
});
