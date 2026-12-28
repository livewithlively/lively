import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';

//  폭에 따라 구성이 다른 화면은, 그린 뒤에 폭이 바뀌면 다시 그려야 한다(#6920).
//  틀(iframe)이 아직 좁을 때 한 번만 재던 탓에 컴퓨터 화면에 「기간」「사람」이 두 번 나왔다.
let phone = true, fire = () => {}, bound = 0;
globalThis.window = { matchMedia: (q) => { assert.match(q, /max-width:\s*640px/); return { get matches() { return phone; }, addEventListener: (_t, f) => { bound++; fire = f; } }; } };
const code = buildSync({ stdin: { resolveDir: process.cwd(), contents: "export {phoneWidth} from './web/lib/phone-layout.ts'" }, bundle: true, format: 'cjs', platform: 'node', write: false }).outputFiles[0].text;
const mod = { exports: {} };
new Function('module', 'exports', code)(mod, mod.exports);
const { phoneWidth } = mod.exports;

const calls = [], shown = { isConnected: true }, gone = { isConnected: true };
assert.equal(phoneWidth(shown, () => calls.push('old')), true, '좁을 때는 휴대폰');
phoneWidth(shown, () => calls.push('new'));
phoneWidth(gone, () => calls.push('gone'));
assert.equal(bound, 1, '화면이 몇 개든 듣는 것은 하나');

gone.isConnected = false; phone = false; fire();
assert.deepEqual(calls, ['new'], '문턱을 넘으면 지금 화면만, 마지막에 맡긴 것으로 한 번 다시 그린다');
assert.equal(phoneWidth(shown, () => {}), false, '넓어지면 컴퓨터');
gone.isConnected = true; fire();
assert.deepEqual(calls, ['new'], '치운 화면은 다시 부르지 않는다');
console.log('ok phone-width-repaint');
