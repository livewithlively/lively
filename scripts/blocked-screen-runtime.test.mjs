#!/usr/bin/env node
// 꺼 둔 앱이나 기능의 주소를 열면 무엇이 꺼져 있고 누가 어디서 켜는지 말한다(#6933).
//  B1 앱이 꺼져 있을 때  B2 앱 안의 기능만 꺼져 있을 때  B3 켤 수 없는 사람  B4 이 워크스페이스에 없는 화면  B5 화면 연결
//  B6 웹 브라우저를 꺼 둔 채 막힌 암호 관리  B7 담당을 꺼서 막힌 계획  B8 설치가 끝나지 않아 켜기로 열 수 없는 앱
//  B9 제목이 본문보다 작지 않다
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkScreen } from './product-ui-runtime.mjs';

const root = process.env.SRC_ROOT ? process.env.SRC_ROOT + '/' : new URL('../', import.meta.url).pathname;
const main = readFileSync(root + 'web/v2/main.ts', 'utf8');
assert(!main.includes('이 워크스페이스에서 사용할 수 없는 화면입니다.'), 'B5 까닭 없이 막힌 화면이 남아 있지 않다');
assert(/if \(!routeOn\(state\.me, tab\.route\)\) \{\s*leaveAppScreen\(tab\.center\);\s*tab\.center\.replaceChildren\(blockedScreen\(routeScreen\(tab\.route\)\)\);/.test(main), 'B5 막힌 주소는 모두 이 안내를 쓴다');
assert(/const blocked = blockedRoute\(route\);\s*if \(blocked\) return \{ title: blocked/.test(main), 'B5 창 이름은 막힌 화면의 이름이다');
assert(/replaceChildren\(blockedTitle\(appId\) \? blockedScreen\(appId\)/.test(main), 'B5 꺼 둔 앱을 여는 주소도 여는 중에 머물지 않고 이 안내를 보인다');
assert(/change\.enabled \? open && tab\.center\.querySelector\(':scope > \[data-blocked\]'\)/.test(main), 'B5 켜면 안내하던 화면을 바로 다시 그린다');
assert(/\nfollowAppChanges\(\);\nwindow\.addEventListener\('lively:app-enabled'/.test(main), 'B5 액자 안에서 켠 것도 셸이 듣는다');

await checkScreen('막힌 화면의 까닭', "export { blockedScreen, blockedTitle } from './web/v2/blocked-screen.ts'; export { state } from './web/core.ts';", async ({ wait, reply, check, click }) => {
  const asked = [];
  window.fetch = async href => {
    const u = new URL(href, location.href);
    asked.push(u.pathname + u.search);
    return reply({ kind: u.searchParams.get('kind'), id: u.searchParams.get('id'), title: '', groups: [] });
  };
  const item = (id, enabled, modules = {}) => ({ id, enabled, modules });
  const usual = [item('builder', false), item('connect', false), item('browser', true, { passwords: false }), item('projects', true, { agile: false }), item('agent-record', true, { agents: true })];
  const set = (...changed) => usual.map(app => changed.find(c => c.id === app.id) || app);
  const show = (screen, scopes, apps = usual) => {
    UI.state.me = { userId: 'fixture', scopes, product_apps: apps };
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
  const noAgents = set(item('agent-record', true, { agents: false }));
  check(lines(show('agents', all, noAgents)).startsWith('에이전트의 담당과 업무가 꺼져 있습니다 / 앱 속성에서 켤 수 있습니다.'), lines(show('agents', all, noAgents)));
  // B3
  check(lines(show('builder', reader)) === '앱빌더가 꺼져 있습니다 / ‘지식과 메모리’ 권한이 있는 구성원이 앱 속성에서 켤 수 있습니다. / 저장한 내용은 그대로 있습니다.', lines(show('builder', reader)));
  check(lines(show('passwords', member)) === '웹 브라우저의 암호 관리가 꺼져 있습니다 / 워크스페이스 관리자가 앱 속성에서 켤 수 있습니다. / 저장한 내용은 그대로 있습니다.', lines(show('passwords', member)));
  // B4
  check(lines(show('previews', all)) === '미리보기는 이 워크스페이스에서 제공하지 않습니다', lines(show('previews', all)));
  check(['builder', 'passwords', 'agile', 'browser'].map(UI.blockedTitle).join() === '앱빌더,암호 관리,계획,', '창 이름 ' + ['builder', 'passwords', 'agile', 'browser'].map(UI.blockedTitle).join());
  // B6 암호 관리의 켬·끔은 웹 브라우저와 별개다. 웹 브라우저가 꺼진 것으로 적지 않고, 켜는 권한도 관리자로 본다.
  const noBrowser = set(item('browser', false, { passwords: false }));
  check(lines(show('passwords', all, noBrowser)) === '웹 브라우저의 암호 관리가 꺼져 있습니다 / 앱 속성에서 켤 수 있습니다. / 저장한 내용은 그대로 있습니다. / 앱 속성 열기', 'B6 ' + lines(show('passwords', all, noBrowser)));
  check(lines(show('passwords', member, noBrowser)) === '웹 브라우저의 암호 관리가 꺼져 있습니다 / 워크스페이스 관리자가 앱 속성에서 켤 수 있습니다. / 저장한 내용은 그대로 있습니다.', 'B6 ' + lines(show('passwords', member, noBrowser)));
  // B7
  check(lines(show('agile', all, noAgents)) === '프로젝트의 계획이 꺼져 있습니다 / 담당 에이전트와 업무를 켜야 계획을 쓸 수 있습니다. / 에이전트의 앱 속성에서 켤 수 있습니다. / 저장한 내용은 그대로 있습니다. / 앱 속성 열기', 'B7 ' + lines(show('agile', all, noAgents)));
  check(lines(show('agile', member, noAgents)) === '프로젝트의 계획이 꺼져 있습니다 / 담당 에이전트와 업무를 켜야 계획을 쓸 수 있습니다. / 워크스페이스 관리자가 에이전트의 앱 속성에서 켤 수 있습니다. / 저장한 내용은 그대로 있습니다.', 'B7 ' + lines(show('agile', member, noAgents)));
  // B8 속성 창에 켤 단추가 없으므로 그 창으로 보내지 않는다. 암호 관리는 웹 브라우저의 설치와 관계없이 켠다.
  const unfinished = set({ ...item('connect', false), waiting: true }, { ...item('browser', false, { passwords: false }), waiting: true });
  check(lines(show('connect', all, unfinished)) === '가져오기를 사용할 수 없습니다 / 앱 설치가 끝나지 않았습니다. 6시간마다 자동으로 설치를 시도합니다. / 저장한 내용은 그대로 있습니다.', 'B8 ' + lines(show('connect', all, unfinished)));
  check(lines(show('passwords', all, unfinished)).startsWith('웹 브라우저의 암호 관리가 꺼져 있습니다 / 앱 속성에서 켤 수 있습니다.'), 'B8 ' + lines(show('passwords', all, unfinished)));
  // B9 제품 화면의 본문 글자는 15px, 휴대폰은 17px 이다.
  const sized = show('builder', member), px = q => parseFloat(getComputedStyle(sized.querySelector(q)).fontSize);
  check(px('b') > px('p') && px('p') >= 13, 'B9 제목 ' + px('b') + ' 본문 ' + px('p'));
  // B1 · B2 단추는 그 앱의 속성 창을 연다.
  for (const [screen, id, apps] of [['builder', 'builder'], ['passwords', 'browser'], ['agile', 'projects'], ['agents', 'agent-record', noAgents], ['passwords', 'browser', noBrowser], ['agile', 'agent-record', noAgents]]) {
    asked.length = 0;
    click(show(screen, all, apps), '앱 속성 열기');
    await wait();
    check(asked.some(a => a.startsWith('/api/ui/app-properties?kind=installed&id=' + id)) && !!document.querySelector('[role=dialog][aria-label="앱 속성"]'), screen + ' 안내는 ' + id + '의 앱 속성을 엽니다. ' + asked.join());
    document.querySelector('[role=dialog][aria-label="앱 속성"] [aria-label="닫기"]').click();
  }
}, 'body{font-size:15px}' + readFileSync(root + 'public/styles/42-v2-panes.css', 'utf8'));
