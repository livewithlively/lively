#!/usr/bin/env node
// 꺼 둔 앱이나 기능의 주소를 열면 무엇이 꺼져 있고 누가 어디서 켜는지 말한다(#6933).
//  B1 앱이 꺼져 있을 때  B2 앱 안의 기능만 꺼져 있을 때  B3 켤 수 없는 사람  B4 이 워크스페이스에 없는 화면  B5 화면 연결
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkScreen } from './product-ui-runtime.mjs';

const root = process.env.SRC_ROOT ? process.env.SRC_ROOT + '/' : new URL('../', import.meta.url).pathname;
const main = readFileSync(root + 'web/v2/main.ts', 'utf8');
assert(!main.includes('이 워크스페이스에서 사용할 수 없는 화면입니다.'), 'B5 까닭 없이 막힌 화면이 남아 있지 않다');
assert(/if \(!productOn\(state\.me, routeScreen\(tab\.route\)\)\) \{\s*leaveAppScreen\(tab\.center\);\s*tab\.center\.replaceChildren\(blockedScreen\(routeScreen\(tab\.route\)\)\);/.test(main), 'B5 막힌 주소는 모두 이 안내를 쓴다');
assert(/const blocked = blockedTitle\(routeScreen\(route\)\);\s*if \(blocked\) return \{ title: blocked/.test(main), 'B5 창 이름은 막힌 화면의 이름이다');
assert(/replaceChildren\(blockedTitle\(appId\) \? blockedScreen\(appId\)/.test(main), 'B5 꺼 둔 앱을 여는 주소도 여는 중에 머물지 않고 이 안내를 보인다');
assert(/change\.enabled \? open && tab\.center\.querySelector\(':scope > \[data-blocked\]'\)/.test(main), 'B5 켜면 안내하던 화면을 바로 다시 그린다');

await checkScreen('막힌 화면의 까닭', "export { blockedScreen, blockedTitle } from './web/v2/blocked-screen.ts'; export { state } from './web/core.ts';", async ({ wait, reply, check, click }) => {
  const asked = [];
  window.fetch = async href => {
    const u = new URL(href, location.href);
    asked.push(u.pathname + u.search);
    return reply({ kind: u.searchParams.get('kind'), id: u.searchParams.get('id'), title: '', groups: [] });
  };
  const item = (id, enabled, modules = {}) => ({ id, enabled, modules });
  const me = (scopes) => ({ userId: 'fixture', scopes, product_apps: [item('builder', false), item('connect', false), item('browser', true, { passwords: false }), item('projects', true, { agile: false }), item('agent-record', true, { agents: false })] });
  const show = (screen, scopes) => {
    UI.state.me = me(scopes);
    const box = UI.blockedScreen(screen);
    document.body.append(box);
    return box;
  };
  const lines = box => [...box.children].map(n => n.textContent).join(' / ');
  const all = ['admin', 'memory', 'items'], member = ['memory', 'items'], reader = ['items'];
  // B1
  check(lines(show('builder', member)) === '앱빌더가 꺼져 있습니다 / 앱 속성에서 켤 수 있습니다. / 저장한 내용은 그대로 있습니다. / 앱 속성 열기', lines(show('builder', member)));
  check(lines(show('connect', all)).startsWith('가져오기가 꺼져 있습니다 / '), lines(show('connect', all)));
  // B2
  check(lines(show('passwords', all)).startsWith('웹 브라우저의 암호 관리가 꺼져 있습니다 / 앱 속성에서 켤 수 있습니다.'), lines(show('passwords', all)));
  check(lines(show('agile', all)).startsWith('프로젝트의 계획이 꺼져 있습니다 / '), lines(show('agile', all)));
  check(lines(show('agents', all)).startsWith('에이전트의 담당과 업무가 꺼져 있습니다 / 앱 속성에서 켤 수 있습니다.'), lines(show('agents', all)));
  // B3
  check(lines(show('builder', reader)) === '앱빌더가 꺼져 있습니다 / ‘지식과 메모리’ 권한이 있는 구성원이 앱 속성에서 켤 수 있습니다. / 저장한 내용은 그대로 있습니다.', lines(show('builder', reader)));
  check(lines(show('passwords', member)) === '웹 브라우저의 암호 관리가 꺼져 있습니다 / 워크스페이스 관리자가 앱 속성에서 켤 수 있습니다. / 저장한 내용은 그대로 있습니다.', lines(show('passwords', member)));
  // B4
  check(lines(show('previews', all)) === '미리보기는 이 워크스페이스에서 제공하지 않습니다', lines(show('previews', all)));
  check(['builder', 'passwords', 'agile', 'browser'].map(UI.blockedTitle).join() === '앱빌더,암호 관리,계획,', '창 이름 ' + ['builder', 'passwords', 'agile', 'browser'].map(UI.blockedTitle).join());
  // B1 · B2 단추는 그 앱의 속성 창을 연다.
  for (const [screen, id] of [['builder', 'builder'], ['passwords', 'browser'], ['agile', 'projects'], ['agents', 'agent-record']]) {
    asked.length = 0;
    click(show(screen, all), '앱 속성 열기');
    await wait();
    check(asked.some(a => a.startsWith('/api/ui/app-properties?kind=installed&id=' + id)) && !!document.querySelector('[role=dialog][aria-label="앱 속성"]'), screen + ' 안내는 ' + id + '의 앱 속성을 엽니다. ' + asked.join());
    document.querySelector('[role=dialog][aria-label="앱 속성"] [aria-label="닫기"]').click();
  }
});
