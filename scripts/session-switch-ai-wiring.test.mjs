// 같은 세션 안에서 AI 바꾸기(#6520)의 배선 — 화면과 서버가 같은 짝을 «제자리에서 바꿀 수 있다» 고 보나.
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { switchesInPlace } = await import(join(root, 'public/app/session-handoff-context.js'));
const { canSwitchInPlace } = await import(join(root, 'dist/terminal/session-switch-ai.js'));
const { HARNESSES } = await import(join(root, 'dist/terminal/catalog.js'));

const keys = HARNESSES.map((h) => h.key);
for (const a of keys) for (const b of keys) assert.equal(switchesInPlace(a, b), canSwitchInPlace(a, b), `화면과 서버가 다르다: ${a} → ${b}`);
assert.equal(switchesInPlace(undefined, 'claude'), false);
console.log('ok  제자리 AI 전환의 짝이 화면과 서버에서 같다');
