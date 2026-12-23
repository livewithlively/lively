import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { createRequire } from 'node:module';
const bundle = buildSync({ entryPoints: ['web/lib/import-devices.ts'], bundle: true, platform: 'node', format: 'cjs', write: false }).outputFiles[0].text;
const mod = { exports: {} }; new Function('module', 'exports', 'require', bundle)(mod, mod.exports, createRequire(import.meta.url));
const { readImportDevices, visibleImportDevices, deviceLogin, firstImportDevice } = mod.exports;
const { pcDevicesOf } = await import('../dist/terminal/pc-login.js');
const pc = (id, more = {}) => ({ id, name: id, online: true, local: false, central: false, harnesses: ['claude'], logins: { claude: false }, ...more });
assert.deepEqual(readImportDevices(null), []);
assert.deepEqual(readImportDevices([{id:'@central'}, {}, {id:'a', logins:{claude:'true',codex:true}}])[0].logins, {codex:true});
//  #6745 중앙의 로그인을 빌려 쓰는 AI — 글자만 받는다. 없으면 칸이 없다.
assert.deepEqual(readImportDevices([{id:'a', lent:['claude', 3]}, {id:'b', lent:[]}, {id:'c'}]).map((d) => d.lent), [['claude'], undefined, undefined]);
const ds = [pc('this',{local:true}), pc('a'),pc('b'),pc('off',{online:false}),pc('c'),pc('@central',{central:true})];
assert.deepEqual(visibleImportDevices(ds, 'this').map(d=>d.id), ['this','a','b','@central']);
assert.deepEqual(visibleImportDevices(ds, 'off').map(d=>d.id), ['this','a','off','@central']);
assert.equal(visibleImportDevices(ds.slice(0,3), 'b').length, 3);
const four = [ds[0], ds[1], ds[3], ds[5]];
assert.deepEqual(visibleImportDevices(four, 'this').map(d=>d.id), ['this','a','off','@central']);
assert.equal(deviceLogin(pc('a',{logins:{claude:true}}),'claude'), true);
assert.equal(deviceLogin(pc('b'),'claude'), false);
assert.equal(deviceLogin(pc('off',{online:false,logins:{claude:true}}),'claude'), null);
assert.equal(deviceLogin(pc('unknown',{logins:null}),'claude'), null);
assert.equal(deviceLogin(pc('unsupported'),'grok'), null);
assert.equal(deviceLogin(pc('absent',{harnesses:[],logins:{claude:true}}),'claude'), null);
//  #6707 처음 고를 기기 — 이 컴퓨터. 도구가 없고 그 안에 격리 실행이 있으면 그것. 도구가 이미 있거나, 모르거나, 다른 컴퓨터의 격리 실행이면 이 컴퓨터.
{
  const here = (harnesses) => pc('@this', { local: true, harnesses }), inside = (host, more) => pc('guest-1', { hostNode: host, ...more }), all = (a, b) => [a, b, pc('@central', { central: true })];
  //  서버가 실제로 보내는 줄을 그대로 읽는다. 화면이 아는 칸을 시험이 지어내면 서버가 싣지 않는 것을 놓친다.
  const row = (id, more) => ({ id, name: id, owner_member: 'kim', kind: 'member', enabled: true, shared: false, agent_harnesses: [], ...more }), sent = (host, me = 'kim') => JSON.parse(JSON.stringify(pcDevicesOf(me, [row('pc'), row('guest-1', { host_node: host, shared: me !== 'kim' })], [{ id: 'pc', online: true }, { id: 'guest-1', online: true }])));
  assert.equal(readImportDevices(sent('pc')).find((d) => d.id === 'guest-1').hostNode, 'pc'); assert.equal(readImportDevices(sent('pc')).some((d) => d.id === 'pc' && 'hostNode' in d), false);
  assert.equal(readImportDevices(sent(null)).some((d) => 'hostNode' in d), false); assert.equal(readImportDevices(sent('pc', 'lee')).some((d) => 'hostNode' in d), false, '남의 컴퓨터를 알려 준다');
  const real = readImportDevices(sent('pc')); Object.assign(real.find((d) => d.id === 'pc'), { id: '@this', local: true }); assert.equal(firstImportDevice(real, 'pc'), 'guest-1');
  for (const [why, list, node, want] of [['도구가 없다', all(here([]), inside('pc')), 'pc', 'guest-1'], ['셸만 있다', all(here(['shell']), inside('pc')), 'pc', 'guest-1'], ['이미 쓰던 도구가 있다', all(here(['codex']), inside('pc')), 'pc', '@this'],
    ['도구를 모른다', all(here(null), inside('pc')), 'pc', '@this'], ['다른 컴퓨터의 격리 실행', all(here([]), inside('other')), 'pc', '@this'], ['꺼져 있다', all(here([]), inside('pc', { online: false })), 'pc', '@this'],
    ['이 컴퓨터의 노드를 모른다', all(here([]), inside('pc')), undefined, '@this'], ['브라우저', [inside('pc'), pc('@central', { central: true })], undefined, '@central']]) assert.equal(firstImportDevice(list, node), want, why);
}
//  #6555 배터리 — 서버가 실은 hardware.battery(참·거짓)만 읽는다. 모르면 칸이 없다.
assert.equal(readImportDevices([{id:'a', hardware:{battery:true, lid:true}}])[0].battery, true);
assert.equal(readImportDevices([{id:'a', hardware:{battery:false, lid:false}}])[0].battery, false);
assert.equal('battery' in readImportDevices([{id:'a'}])[0], false, '옛 서버 · 못 잰 컴퓨터에 배터리를 지어낸다');
assert.equal('battery' in readImportDevices([{id:'a', hardware:{battery:'false'}}])[0], false, '참·거짓이 아닌 값을 믿는다');
//  #6555 그림 종류 — 내 컴퓨터 · 가져오기가 같이 쓴다. 잰 값이 이름을 이기고, 못 쟀을 때만 이름을 본다.
const kindMod = { exports: {} };
new Function('module', 'exports', buildSync({ entryPoints: ['web/lib/computer-kind.ts'], bundle: true, platform: 'node', format: 'cjs', write: false }).outputFiles[0].text)(kindMod, kindMod.exports);
const { computerKind } = kindMod.exports;
assert.equal(computerKind(true, 'DESKTOP-7Q2 desktop-7q2'), 'laptop', 'C1 배터리가 있으면 이름이 DESKTOP 이어도 노트북');
assert.equal(computerKind(false, 'Jang MacBook Pro jang-macbook-pro'), 'desktop', 'C2 배터리가 없으면 이름이 MacBook 이어도 데스크톱');
assert.equal(computerKind(null, '옛 MacBook Air old-mba'), 'laptop', 'C3 못 쟀으면 이름 — macbook');
assert.equal(computerKind(undefined, '회의실 노트북 pc-1'), 'laptop', 'C3 못 쟀으면 이름 — 노트북');
assert.equal(computerKind(undefined, '원준 PC desktop-h5vvtbv'), 'desktop', 'C4 못 쟀고 이름에도 없으면 데스크톱');
//  #6631 화면 이름 — 주소 꼴로 저장된 이름(맥 기본 네트워크 이름)은 기기 종류 이름으로. 사람이 지은 이름은 그대로.
const names = (rows) => readImportDevices(rows.map(([id, name]) => ({ id, name }))).map((d) => d.name);
assert.deepEqual(names([['laibeulliui-macmini', 'laibeulliui-Macmini.local']]), ['Mac mini'], 'N1 맥미니 주소 꼴 → Mac mini');
assert.deepEqual(names([['verui-macbookpro', 'verui-MacBookPro.local'], ['x-mba', 'x-MacBook-Air.local'], ['y', 'y-iMac.local']]), ['MacBook Pro', 'MacBook Air', 'iMac'], 'N2 맥 기기 종류');
assert.deepEqual(names([['verui-macbookpro', '장원준의 MacBookPro'], ['desktop-h5vvtbv', '사무실 모니터 PC'], ['m', 'Studio Mac mini']]), ['장원준의 MacBookPro', '사무실 모니터 PC', 'Studio Mac mini'], 'N3 사람이 지은 이름은 그대로');
assert.deepEqual(names([['desktop-7q2', 'DESKTOP-7Q2.local'], ['123', '123'], ['srv', 'build-box']]), ['DESKTOP-7Q2', '123', 'build-box'], 'N4 종류를 모르면 꼬리만 떼고 · 꼬리 없는 이름은 그대로');
assert.deepEqual(names([['a-macmini', 'a-Macmini.local'], ['b-macmini', 'b-Macmini.local']]), ['Mac mini (a-Macmini)', 'Mac mini (b-Macmini)'], 'N5 같은 종류 둘이면 주소로 가른다');
assert.deepEqual(names([['a-macmini', 'a-Macmini.local'], ['m', 'Mac mini']]), ['Mac mini (a-Macmini)', 'Mac mini'], 'N6 사람이 지은 같은 이름이 있으면 지은 쪽은 그대로');
console.log('import-devices: 26 device selection, probe, computer-kind and display-name assertions passed');
