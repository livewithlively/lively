// Exercises the real web/native bridge and existing omni against a local browser fixture.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildSync } from 'esbuild';
import { dumpDom, findChrome, readOut } from './headless-chrome.mjs';
const chrome = findChrome();
assert.ok(chrome, 'Chrome is required for the phone bridge check');
const bundle = buildSync({ stdin: { contents: `export { mountPhoneChrome } from './web/v2/phone-chrome.ts'; export { showCtxMenu, closeCtxMenu } from './web/v2/ctx-menu.ts'; export { phoneDock } from './web/v2/phone-dock.ts'; export * from './web/v2/phone-native.ts'; export { omniOpen,omniClose,omniIsOpen,setOmniHooks,bindOmniKey } from './web/v2/omni.ts';`, resolveDir: process.cwd(), loader: 'ts' }, bundle: true, format: 'iife', globalName: 'PHONE', write: false, logLevel: 'silent' }).outputFiles[0].text;
const css = ['01-base','43-v2-topbar-search','49-v2-ctx','50-mobile'].map((f) => readFileSync(`public/styles/${f}.css`, 'utf8')).join('\n');
async function page(mode) {
  const out = { mode, checks: [] }, errors = [], requests = [], messages = [], selected = [];
  const check = (value, label) => out.checks.push([label, !!value]);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  window.addEventListener('error', (e) => errors.push(e.message));
  window.addEventListener('unhandledrejection', (e) => errors.push(String(e.reason)));
  window.webkit = { messageHandlers: { [mode === 'old' ? 'livelyPhoneDock' : 'livelyPhoneChrome']: { postMessage: (m) => messages.push(m) } } };
  window.fetch = async (url) => { requests.push(String(url)); return new Response(JSON.stringify({ items: [], sessions: [], projects: [], categories: [], total: 0, rows: [], entries: [], matches: [] }), { headers: { 'Content-Type': 'application/json' } }); };
  const P = new Function(SOURCE + '\nreturn PHONE')();
  const root = document.getElementById('v2-root'), workspace = document.getElementById('workspace'), profile = document.getElementById('profile');
  const dock = P.phoneDock((key) => selected.push(key));
  root.append(dock.el); dock.sync('home');
  P.mountPhoneChrome(root, dock.el, { workspace, profile, menu: document.getElementById('menu'), apps: document.getElementById('apps'), aside: document.getElementById('aside') }, (key) => selected.push(key), { closeSheets: () => { closedSheets++; document.querySelector('.v2-wspop')?.remove(); document.documentElement.classList.remove('v2-wspop-open'); root.classList.remove('m-me'); }, closePad: () => {}, profileMenu: () => ({ title: '준', subtitle: '', run: () => picks.push('me'), items: [{ action: 'settings', title: '내 설정', symbol: 'gearshape', icon: 'gear', run: () => picks.push('settings') }] }) });
  let picks = [], closedSheets = 0, workspaceClicks = 0; workspace.addEventListener('click', () => workspaceClicks++);
  const emit = (name, detail) => window.dispatchEvent(new CustomEvent(name, { detail }));
  const id = P.phoneDocumentId;
  P.setOmniHooks({ data: () => ({ projects: [], lists: [], folders: [], loadedAt: Date.now(), sessions: [{ id: 'test-session', label: '민트 화면 검토', projectId: null, node: null, live: true, alive: true, owned: true, stateKey: 'idle', stateLabel: '대기', lastSeen: Date.now(), raw: {} }] }), open: () => {} });
  P.bindOmniKey();
  await sleep(100);
  if (mode === 'fold') {
    //  #6915 — 접는 아이폰: 앱이 시계 · 메뉴 막대를 옆 열에 두면 웹은 폭만 보고 배치를 고른다.
    const html = document.documentElement, last = () => messages.filter((x) => x.type === 'state').pop();
    check(!html.classList.contains('v2-fold') && !html.classList.contains('v2-phone-app') && last()?.headerVisible === false, 'a wide window without a bar report stays the desktop layout');
    emit('lively:native-phone-ready', { version: 1, documentId: 'old-document', headerVisible: true, bars: 'side' }); await sleep(40);
    check(!html.classList.contains('v2-bars-side'), 'a stale document cannot switch the layout');
    emit('lively:native-phone-ready', { version: 1, documentId: id, headerVisible: true, bars: 'side', safeAreaTop: 0, keyboardInset: 0 }); await sleep(60);
    check(html.classList.contains('v2-fold') && html.classList.contains('v2-phone-app'), 'side bars on a wide window open the two-column layout');
    check(last().headerVisible === true && last().dockVisible === true, 'the side column keeps header and dock');
    check(!P.nativePhoneSearchAvailable(), 'search stays in the page when the bars are at the side');
    emit('lively:native-phone-action', { documentId: id, action: 'workspace' }); await sleep(20);
    check(workspaceClicks === 1, 'side column buttons work above the phone width');
    root.querySelector('.v2-tabpane').innerHTML = '<div class="sc-wrap sc-mode-term"></div>'; await sleep(60);
    check(last().headerVisible === true && last().dockVisible === true, 'the side column stays while a terminal is open');
    root.querySelector('.v2-tabpane').innerHTML = '';
    emit('lively:native-phone-ready', { version: 1, documentId: id, headerVisible: true, bars: 'side', fold: { start: 455.5, end: 495.5 } }); await sleep(40);
    check(html.classList.contains('v2-fold-split') && html.style.getPropertyValue('--v2-fold-b') === '495.5px', 'a half-folded screen splits at the crease');
    emit('lively:native-phone-ready', { version: 1, documentId: id, headerVisible: true, bars: 'side', fold: { start: 20, end: 60 } }); await sleep(40);
    check(!html.classList.contains('v2-fold-split') && !html.style.getPropertyValue('--v2-fold-a'), 'a crease outside the usable range is ignored');
    check(window.__livelyNativeBars === 'side', 'framed pages can read where the bars are');
    emit('lively:native-phone-ready', { version: 1, documentId: id, headerVisible: true }); await sleep(60);
    check(!html.classList.contains('v2-bars-side') && html.classList.contains('v2-phone-app'), 'an app that stops naming the side has moved its bars back to the top');
    emit('lively:native-phone-ready', { version: 1, documentId: id, headerVisible: true, bars: 'side' }); await sleep(60);
    emit('lively:native-phone-ready', { version: 1, documentId: id, headerVisible: false, bars: 'top' }); await sleep(60);
    check(!html.classList.contains('v2-fold') && !html.classList.contains('v2-bars-side') && last().headerVisible === false, 'turning the screen back to top bars restores the wide layout');
  } else if (mode === 'old') {
    check(messages.some((m) => m.visible === false), 'old wiki system dock is explicitly hidden');
    check(!dock.el.classList.contains('is-native'), 'old app uses the new web search dock');
    P.omniOpen(); check(!document.querySelector('.v2-omni--native'), 'old app retains its web input'); P.omniClose();
  } else {
    const m = messages.find((x) => x.type === 'state');
    check(m?.header.workspace.name === '긴 워크스페이스 이름', 'workspace name is preserved');
    check(m?.header.workspace.face.text === '팀' && m.header.workspace.face.background.toLowerCase() === '#227755', 'existing workspace face is preserved');
    check(m?.header.profile.face.text === '준', 'account avatar is preserved');
    emit('lively:native-phone-ready', { version: 1, documentId: 'old-document', headerVisible: true });
    check(!root.classList.contains('v2-native-header'), 'stale ACK cannot hide web header');
    emit('lively:native-phone-ready', { version: 1, documentId: id, headerVisible: true, safeAreaTop: 62, keyboardInset: 0 });
    check(root.classList.contains('v2-native-header'), 'only native ACK hides web header');
    const count = messages.length; await sleep(100); check(messages.length <= count + 1, 'ACK cannot create a state loop');
    emit('lively:native-dock-select', { documentId: 'old-document', page: 'search' });
    check(selected.length === 0, 'stale dock selection is rejected');
    emit('lively:native-dock-select', { documentId: id, page: 'search' });
    check(selected[0] === 'search', 'current document search selection reaches shell');
    P.omniOpen();
    check(!!document.querySelector('.v2-omni--native') && !document.activeElement.matches('.v2-omni-in'), 'native search does not steal focus into web input');
    emit('lively:native-phone-search', { documentId: 'old-document', action: 'query', query: '잘못된 검색', editSeq: 9, composing: false });
    check(document.querySelector('.v2-omni-in').value !== '잘못된 검색', 'stale search query is rejected');
    emit('lively:native-phone-search', { documentId: id, action: 'query', query: '민ㅌ', editSeq: 1, composing: true });
    await sleep(30);
    emit('lively:native-phone-search', { documentId: id, action: 'query', query: '민트', editSeq: 2, composing: false });
    await sleep(800);
    check(requests.some((url) => /q=/.test(url) && new URL(url, location.href).searchParams.get('q') === '민트'), 'confirmed Korean query reaches existing search API');
    check(!requests.some((url) => new URL(url, location.href).searchParams.get('q') === '민ㅌ'), 'composition fragment is not searched');
    check(P.phoneSearchState.editSeq === 2, 'native edit generation is echoed');
    emit('lively:native-phone-search', { documentId: id, action: 'query', query: '옛 입력', editSeq: 1, composing: false });
    check(document.querySelector('.v2-omni-in').value === '민트', 'late native edit cannot overwrite current query');
    emit('lively:native-phone-search', { documentId: id, action: 'submit', query: '민트', editSeq: 3, composing: false });
    check(P.omniIsOpen(), 'software Search keeps the result list open');
    document.querySelector('.v2-omni-tab[data-tab="proj"]').click(); await sleep(30);
    check(!document.activeElement.matches('.v2-omni-in') && /프로젝트/.test(P.phoneSearchState.placeholder), 'filter updates native placeholder without web focus');
    emit('lively:native-phone-search', { documentId: id, action: 'close' }); await sleep(60);
    check(!P.omniIsOpen() && P.phoneSearchState.open === false, 'native cancel closes both states');
    //  #6761 — 워크스페이스 판 · 창이 떠도 시스템 상단 바는 그 자리에 있다(영상 2.30s · 4.10s: 바가 사라지고 웹 줄이 겹쳐 그려졌다).
    const last = () => messages.filter((x) => x.type === 'state').pop();
    const webDockPainted = () => getComputedStyle(dock.el).opacity !== '0';
    check(last().dockVisible && !webDockPainted(), 'system dock replaces the web dock');
    const pop = document.createElement('div'); pop.className = 'v2-wspop'; pop.style.cssText = 'position:fixed;left:0;right:0;bottom:0;height:600px;background:white;z-index:80';
    document.body.append(pop); document.documentElement.classList.add('v2-wspop-open'); await sleep(40);
    check(last().headerVisible === true && root.classList.contains('v2-native-header'), 'workspace sheet keeps the system header');
    check(last().workspaceOpen === true && last().dockVisible === false, 'workspace sheet covers only the dock');
    check(!webDockPainted(), 'web dock never shows while the system dock is away');
    emit('lively:native-phone-action', { documentId: id, action: 'workspace' }); await sleep(40);
    check(closedSheets === 1 && workspaceClicks === 0 && last().workspaceOpen === false && last().dockVisible === true, 'second tap closes the sheet instead of reopening it');
    check(last().header.profile.menu?.items.map((x) => x.action).join() === 'settings', 'profile menu entries travel to the system menu');
    document.documentElement.classList.add('v2-wspop-open');
    emit('lively:native-phone-action', { documentId: id, action: 'settings' }); emit('lively:native-phone-action', { documentId: id, action: 'profile-open' }); await sleep(20);
    check(picks.join() === 'settings,me' && !document.documentElement.classList.contains('v2-wspop-open'), 'a system menu pick closes the sheet and still runs');
    const before = selected.length; dock.el.querySelector('[data-page="projects"]').click();
    check(selected.length === before, 'the invisible web dock cannot be tapped');
    //  화면 끝의 잔상이 독을 잠깐 가리면(내려가는 판) DOM 은 더 바뀌지 않는다 — 스스로 다시 보고 독을 되돌린다(영상 4.17 ~ 4.90s).
    const ghost = document.createElement('div'); ghost.style.cssText = 'position:fixed;left:0;right:0;bottom:0;height:200px;z-index:80'; document.body.append(ghost); await sleep(40);
    check(last().dockVisible === false && !webDockPainted(), 'a covered dock does not fall back to the web dock');
    ghost.style.height = '0'; await sleep(400);
    check(last().dockVisible === true, 'dock returns by itself once nothing covers it');
    ghost.remove();
    const modal = document.createElement('div'); modal.className = 'ov-back'; modal.style.cssText = 'position:fixed;inset:0;background:rgba(10,20,30,.4)'; document.body.append(modal); await sleep(40);
    check(last().headerVisible === true && last().dim?.color === '#0a141e' && Math.abs(last().dim.alpha - .4) < .01, 'dialog dims the system header with its own scrim');
    emit('lively:native-phone-action', { documentId: id, action: 'workspace' }); await sleep(20);
    check(workspaceClicks === 0 && document.contains(modal), 'header taps do nothing behind a dialog');
    modal.remove(); await sleep(40);
    check(last().dim === null, 'dim leaves with the dialog');
    //  #6920 — 전체 설정은 화면을 통째로 바꾼다: 바를 두면 흰 막만 덮여 시계 아래에 빈 띠가 남았다. 바를 걷고 시계 줄은 그 화면의 바탕색으로 잇는다.
    const full = document.createElement('div'); full.className = 'v2fs'; full.style.cssText = 'position:fixed;inset:0;background:rgb(255, 255, 255);z-index:65'; document.body.append(full); await sleep(40);
    check(last().headerVisible === false && last().terminal === false && last().dockVisible === false && last().header.background === '#ffffff', 'a full page takes the system header away and colours the clock row');
    emit('lively:native-phone-ready', { version: 1, documentId: id, headerVisible: false, terminal: false, safeAreaTop: 62 });
    full.remove(); await sleep(400);
    check(last().headerVisible === true && last().dockVisible === true && last().header.background.toLowerCase() === '#d0f5eb' && root.classList.contains('v2-native-header'), 'the system header returns without flashing the web header');
    emit('lively:native-phone-ready', { version: 1, documentId: id, headerVisible: true, safeAreaTop: 62 });
    //  #6565 — [⋯] 메뉴의 아래 판: 시스템 독을 걷고 상단 바에 같은 막을 얹는다. 바의 단추를 누르면 닫기만 하고, 시스템 메뉴에서 고른 것은 이어서 한다.
    const sheetUp = () => !!document.querySelector('.pn-ctx-scrim:not(.pop-out)');
    P.showCtxMenu(5, 5, [{ label: '내려받기', run() {} }]); await sleep(500);
    check(sheetUp() && last().dockVisible === false && last().headerVisible === true && last().dim?.alpha > 0, 'menu sheet hides the system dock and dims the header');
    emit('lively:native-phone-action', { documentId: id, action: 'workspace' }); await sleep(500);
    check(!sheetUp() && workspaceClicks === 0 && last().dim === null && last().dockVisible === true, 'a header tap only puts the menu sheet away');
    picks = []; P.showCtxMenu(5, 5, [{ label: '내려받기', run() {} }]); await sleep(40);
    emit('lively:native-phone-action', { documentId: id, action: 'settings' }); await sleep(20);
    check(!sheetUp() && picks.join() === 'settings', 'a system menu pick closes the menu sheet and still runs');
    root.querySelector('.v2-tabpane').innerHTML = '<div class="sc-wrap sc-mode-term"></div>'; await sleep(20);
    emit('lively:native-phone-ready', { version: 1, documentId: id, headerVisible: false, terminal: true, safeAreaTop: 62 });
    root.querySelector('.v2-tabpane').innerHTML = ''; await sleep(20);
    check(last().terminal === false && root.classList.contains('v2-native-header'), 'leaving the terminal does not flash the web header');
    emit('lively:native-phone-ready', { version: 1, documentId: id, headerVisible: false, terminal: true, safeAreaTop: 62 });
    check(root.classList.contains('v2-native-header'), 'a late terminal ACK does not bring the web header back');
    root.querySelector('.v2-tabpane').innerHTML = '<div class="sc-wrap sc-mode-term"></div>';
    P.omniOpen();
    check(!document.querySelector('.v2-omni--native') && document.activeElement.matches('.v2-omni-in'), 'terminal shortcut keeps the web search input');
    P.omniClose();
  }
  check(errors.length === 0, 'no browser errors: ' + errors.join('; '));
  out.messages = messages; out.width = innerWidth; out.ready = P.nativePhoneSearchAvailable();
  document.getElementById('out').textContent = JSON.stringify(out) + 'ENDRESULT';
}
for (const mode of ['new','old','fold']) {
  const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>${css}\nbody{margin:0}#v2-root{--v2-phone-header-bg:#D0F5EB;height:800px}#v2-root>.v2-phone-dock{position:fixed;bottom:16px;left:8px;right:8px;width:auto}</style><div id="v2-root"><button id="workspace"><span class="v2-mws-face" style="background:#227755;color:white">팀</span><span class="v2-mws-name">긴 워크스페이스 이름</span></button><button id="profile" aria-label="내 프로필"><span class="pava">준</span></button><button id="menu"></button><button id="apps"></button><button id="aside"></button><div class="v2-main"><div class="v2-tabpane"></div></div></div><pre id="out">PENDING</pre><script>const SOURCE=${JSON.stringify(bundle).replace(/<\/script/gi,'<\\/script')};(${page})(${JSON.stringify(mode)}).catch(e=>document.getElementById('out').textContent=JSON.stringify({fatal:String(e.stack)})+'ENDRESULT');</script>`;
  const dom = await dumpDom(chrome, { html, prefix: 'phone-native-chrome-', virtualTimeBudget: 12000, args: [`--window-size=${mode === 'fold' ? '867,669' : '402,874'}`] });
  const result = readOut(dom); assert.ok(result.text, dom.slice(-1500)); const r = JSON.parse(result.text);
  if (process.env.DEBUG) console.log(JSON.stringify(r, null, 1));
  assert.ok(!r.fatal, r.fatal);
  for (const [label, passed] of r.checks) { assert.ok(passed, mode + ': ' + label); console.log('ok ' + mode + ': ' + label); }
}
