// 같은 세션 안에서 AI 바꾸기(#6520)의 배선 — 화면과 서버가 같은 짝을 «제자리에서 바꿀 수 있다» 고 보나.
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { offeredAis, switchesInPlace } = await import(join(root, 'public/app/session-handoff-context.js'));
const { canSwitchInPlace } = await import(join(root, 'dist/terminal/session-switch-ai.js'));
const { HARNESSES } = await import(join(root, 'dist/terminal/catalog.js'));

const keys = HARNESSES.map((h) => h.key);
for (const a of keys) for (const b of keys) assert.equal(switchesInPlace(a, b), canSwitchInPlace(a, b), `화면과 서버가 다르다: ${a} → ${b}`);
assert.equal(switchesInPlace(undefined, 'claude'), false);
console.log('ok  제자리 AI 전환의 짝이 화면과 서버에서 같다');

//  상단 선택기의 목록 — Claude Code 와 Codex 만. 다른 AI 로 도는 세션은 지금 이름만 더한다.
const list = (now, live) => offeredAis(HARNESSES, now, live).map((h) => h.key).sort();
for (const now of ['claude', 'codex']) for (const live of [true, false]) assert.deepEqual(list(now, live), ['claude', 'codex'], `${now} · ${live ? '켜짐' : '꺼짐'}`);
const rest = keys.filter((k) => !['claude', 'codex', 'shell'].includes(k));
assert.ok(rest.length >= 4, '카탈로그에 다른 AI 가 있어야 이 시험이 뜻이 있다');
for (const now of rest) {
  assert.deepEqual(list(now, true), ['claude', 'codex', now].sort(), `${now} · 켜짐`);
  assert.deepEqual(list(now, false), [now], `${now} · 꺼짐 — 고를 것이 없으니 화면은 이름만 보인다`);
}
assert.deepEqual(list('shell', true), ['claude', 'codex']);
console.log('ok  상단 선택기에는 Claude Code 와 Codex 만 나온다');
