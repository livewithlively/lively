// Exercises the real web/native bridge and existing omni against a local browser fixture.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildSync } from 'esbuild';
import { dumpDom, findChrome, readOut } from './headless-chrome.mjs';
const chrome = findChrome();
assert.ok(chrome, 'Chrome is required for the phone bridge check');
const bundle = buildSync({ stdin: { contents: `export { mountPhoneChrome } from './web/v2/phone-chrome.ts'; export { phoneDock } from './web/v2/phone-dock.ts'; export * from './web/v2/phone-native.ts'; export { omniOpen,omniClose,omniIsOpen,setOmniHooks,bindOmniKey } from './web/v2/omni.ts';`, resolveDir: process.cwd(), loader: 'ts' }, bundle: true, format: 'iife', globalName: 'PHONE', write: false, logLevel: 'silent' }).outputFiles[0].text;
const css = ['01-base','43-v2-topbar-search','49-v2-ctx','50-mobile'].map((f) => readFileSync(`public/styles/${f}.css`, 'utf8')).join('\n');
async function page(mode) {
  const out = { mode, checks: [] }, errors = [], requests = [], messages = [], selected = [];
  const check = (value, label) => out.checks.push([label, !!value]);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  window.addEventListener('error', (e) => errors.push(e.message));
  window.addEventListener('unhandledrejection', (e) => errors.push(String(e.reason)));
  window.webkit = { messageHandlers: { [mode === 'new' ? 'livelyPhoneChrome' : 'livelyPhoneDock']: { postMessage: (m) => messages.push(m) } } };
  window.fetch = async (url) => { requests.push(String(url)); return new Response(JSON.stringify({ items: [], sessions: [], projects: [], categories: [], total: 0, rows: [], entries: [], matches: [] }), { headers: { 'Content-Type': 'application/json' } }); };
  const P = new Function(SOURCE + '\nreturn PHONE')();
  const root = document.getElementById('v2-root'), workspace = document.getElementById('workspace'), profile = document.getElementById('profile');
  const dock = P.phoneDock((key) => selected.push(key));
  root.append(dock.el); dock.sync('home');
  P.mountPhoneChrome(root, dock.el, { workspace, profile, menu: document.getElementById('menu'), apps: document.getElementById('apps'), aside: document.getElementById('aside') }, (key) => selected.push(key));
  const emit = (name, detail) => window.dispatchEvent(new CustomEvent(name, { detail }));
  const id = P.phoneDocumentId;
  P.setOmniHooks({ data: () => ({ projects: [], lists: [], folders: [], loadedAt: Date.now(), sessions: [{ id: 'test-session', label: '민트 화면 검토', projectId: null, node: null, live: true, alive: true, owned: true, stateKey: 'idle', stateLabel: '대기', lastSeen: Date.now(), raw: {} }] }), open: () => {} });
  P.bindOmniKey();
  await sleep(100);
  if (mode === 'old') {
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
    root.querySelector('.v2-tabpane').innerHTML = '<div class="sc-wrap sc-mode-term"></div>';
    P.omniOpen();
    check(!document.querySelector('.v2-omni--native') && document.activeElement.matches('.v2-omni-in'), 'terminal shortcut keeps the web search input');
    P.omniClose();
  }
  check(errors.length === 0, 'no browser errors: ' + errors.join('; '));
  out.messages = messages; out.width = innerWidth; out.ready = P.nativePhoneSearchAvailable();
  document.getElementById('out').textContent = JSON.stringify(out) + 'ENDRESULT';
}
for (const mode of ['new','old']) {
  const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>${css}\nbody{margin:0}#v2-root{--v2-phone-header-bg:#D0F5EB;height:800px}#v2-root>.v2-phone-dock{position:fixed;bottom:16px;left:8px;right:8px;width:auto}</style><div id="v2-root"><button id="workspace"><span class="v2-mws-face" style="background:#227755;color:white">팀</span><span class="v2-mws-name">긴 워크스페이스 이름</span></button><button id="profile" aria-label="내 프로필"><span class="pava">준</span></button><button id="menu"></button><button id="apps"></button><button id="aside"></button><div class="v2-main"><div class="v2-tabpane"></div></div></div><pre id="out">PENDING</pre><script>const SOURCE=${JSON.stringify(bundle).replace(/<\/script/gi,'<\\/script')};(${page})(${JSON.stringify(mode)}).catch(e=>document.getElementById('out').textContent=JSON.stringify({fatal:String(e.stack)})+'ENDRESULT');</script>`;
  const dom = await dumpDom(chrome, { html, prefix: 'phone-native-chrome-', virtualTimeBudget: 12000, args: ['--window-size=402,874'] });
  const result = readOut(dom); assert.ok(result.text, dom.slice(-1500)); const r = JSON.parse(result.text);
  if (process.env.DEBUG) console.log(JSON.stringify(r, null, 1));
  assert.ok(!r.fatal, r.fatal);
  for (const [label, passed] of r.checks) { assert.ok(passed, mode + ': ' + label); console.log('ok ' + mode + ': ' + label); }
}
