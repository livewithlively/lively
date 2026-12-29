// Spec: browser central device, measured install/login actions, planned providers and safe exit.
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';
import { CONNECT_CSS, livelyNames } from "./app-ui-load.mjs";
import { dumpDom, findChrome, readOut } from './headless-chrome.mjs';
const root = process.env.SRC_ROOT || process.cwd();
const oldRoot = process.env.IMPORT_FLOW_BASELINE;
const plugins = oldRoot ? [{ name: 'baseline', setup(b) { b.onLoad({ filter: /\.(ts|js)$/ }, (a) => {
  const p = path.join(oldRoot, path.relative(root, a.path));
  return existsSync(p) ? { contents: readFileSync(p, 'utf8'), loader: 'ts' } : undefined;
}); } }] : [];
const bundle = (await build({ stdin: { contents: "export {mountDeviceAiList} from './apps/builtin/connect/ui/device-ai.ts'; export {renderConnectHub} from './apps/builtin/connect/ui/app.ts'; export {state} from './web/core.ts';", resolveDir: root, loader: 'ts' }, bundle: true, format: 'iife', globalName: 'APP', write: false, alias: livelyNames(root), plugins, logOverride: { 'empty-import-meta': 'silent' } })).outputFiles[0].text;
const css = ['01-base.css', '03-components.css', '34-service-logins.css', '41-onboarding.css', CONNECT_CSS, '90-dark.css'].map((f) => {
  const p = path.join('public/styles', f); return readFileSync(oldRoot && existsSync(path.join(oldRoot, p)) ? path.join(oldRoot, p) : path.join(root, p), 'utf8');
}).join('\n');
async function run() {
  const results = [], errors = []; let apiMode = 'pending', release, starts = 0, localCalls = 0, completion = 0;
  window.addEventListener('error', (e) => errors.push(e.message)); window.addEventListener('unhandledrejection', (e) => errors.push(String(e.reason)));
  const sleep = () => new Promise((r) => setTimeout(r, 40));
  const check = (name, pass) => { results.push({ name, pass: !!pass }); if (!pass) throw Error(name); };
  const response = (data) => new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
  const keys = ['claude', 'codex', 'antigravity', 'cursor', 'grok'];
  let accounts = keys.map((key) => ({ key, label: key, installed: true, loggedIn: false, scope: 'member' })), devices = [];
  const centralLogouts = [], pcActions = [], changesCentral = [];
  let pendingPcIdentity, delayPcIdentity = false;
  const drawer = () => document.querySelector('.cnh-account-drawer');
  const press = async (box, label) => { [...box.querySelectorAll('button')].find(b => b.textContent === label || b.getAttribute('aria-label') === label).click(); await sleep(); };
  window.fetch = async (url, init) => {
    const target = new URL(String(url), location.href), p = target.pathname;
    if (p.endsWith('/ai-accounts/identity')) {
      const ai = target.searchParams.get('ai'), node = target.searchParams.get('node');
      if (delayPcIdentity && node) return new Promise(resolve => { pendingPcIdentity = resolve; });
      return response({ identity: ai === 'claude' && !node ? 'central@example.test'
        : ai === 'codex' && node === 'my-macbook' ? 'laptop@example.test' : null });
    }
    if (p.endsWith('/ai-accounts/logout')) {
      const { harness } = JSON.parse(init.body); centralLogouts.push(harness);
      accounts.find(a => a.key === harness).loggedIn = false;
      return response({ ok: true });
    }
    if (p.endsWith('/ai-accounts')) {
      if (apiMode === 'pending') return new Promise((r) => { release = r; });
      if (apiMode === 'fail') throw Error('fixture unavailable');
      return response({ accounts, devices });
    }
    if (p.endsWith('/ai-login/start')) { starts++; return response({ ok: true, state: 'waiting', url: 'https://example.test/login', code: 'TEST', step: 'open-url' }); }
    if (p.endsWith('/ai-login/state')) return response({ loggedIn: false, url: 'https://example.test/login', code: 'TEST', step: 'open-url' });
    if (p.endsWith('/connect-status')) return response({ apps: [] });
    if (p.endsWith('/headless')) return response({ needed: false, harnesses: [] });
    if (p.endsWith('/welcome')) { if (init?.method === 'POST') completion++; return response({ progress: null, first_run: true, uploads: { files: 0, folders: 0 } }); }
    return response({ ok: true, state: 'none', repos: [], sources: [], connectors: [] });
  };
  const host = document.getElementById('list'), selector = document.getElementById('devices');
  let mounted;
  const mount = () => { mounted?.destroy(); mounted = APP.mountDeviceAiList(host, selector, { alive: () => true, esc: String, noneText: 'none', onRows() {}, onEmpty() {}, changeCentral: key => changesCentral.push(key), usage: () => ({apps: ['노션'], distill: '별도 승인 완료'}) }); return mounted; };
  const active = () => host.querySelector('.cnh-device-cards:not([hidden])');
  const item = (i) => active().querySelectorAll('.ob-ai-item')[i];
  const go = (i) => item(i).querySelector('.ob-ai-go');
  mount();
  check('browser with no devices immediately shows central while account query is pending', selector.textContent.includes('중앙 컴퓨터'));
  apiMode = 'normal'; release(response({ accounts, devices })); await mounted.reload(); await sleep();
  check('zero registered PCs still leaves exactly one central device selected', selector.querySelectorAll('.cnh-device-tabs .cnh-device').length === 1 && active().dataset.device === '@central');
  check('browser central has login actions for preinstalled Claude and Codex', go(0)?.textContent === '로그인' && go(1)?.textContent === '로그인');
  check('planned providers stay visible with three coming-soon labels and no login actions', active().querySelectorAll('.ob-ai-soon').length === 3 && [2, 3, 4].every((i) => !go(i)));
  item(2).querySelector('.ob-ai-card').click(); item(3).querySelector('.ob-ai-card').click(); item(4).querySelector('.ob-ai-card').click(); await sleep();
  check('planned providers never start a login', starts === 0 && localCalls === 0);
  go(0).click(); await sleep(); check('browser central starts server login only', starts === 1 && localCalls === 0);
  accounts[0].loggedIn = true; await mounted.reload(); await sleep();
  check('confirmed login changes card to connected', !!item(0).querySelector('.ob-ai-ok'));
  await press(item(0), '계정 관리');
  check('no logout is offered without explicit central capability', drawer().textContent.includes('중앙 컴퓨터') && !drawer().querySelector('.cnh-account-out'));
  check('central account drawer shows the provider email', drawer().textContent.includes('로그인 계정') && drawer().textContent.includes('central@example.test'));
  await press(drawer(), '계정 관리 닫기');
  accounts[0].canLogout = true; await mounted.reload();
  await press(item(0), '계정 관리');
  check('central drawer shows connected app and distillation status', drawer().textContent.includes('노션') && drawer().textContent.includes('별도 승인 완료'));
  const confirmBox = () => document.querySelector('.ov-confirm-back:not(.closing) .ov-confirm');
  await press(drawer(), '로그아웃'); await press(confirmBox(), '취소');
  check('cancelled logout keeps the drawer and sends no request', !!drawer() && !centralLogouts.length);
  await press(drawer(), '로그아웃'); accounts[0].canLogout = false;
  await press(confirmBox(), '로그아웃');
  check('revoked central permission blocks an already open confirmation', !centralLogouts.length && !!drawer());
  accounts[0].canLogout = true;
  await press(drawer(), '계정 변경'); accounts[0].scope = 'shared';
  await press(confirmBox(), '다른 계정으로 로그인');
  check('switching to shared scope blocks a pending change', !changesCentral.length && !centralLogouts.length && !!drawer());
  accounts[0].scope = 'member';
  await press(drawer(), '계정 변경'); await press(confirmBox(), '다른 계정으로 로그인');
  check('central change starts explicit relogin without first removing the account', !drawer() && changesCentral.join() === 'claude' && !centralLogouts.length);
  await press(item(0), '계정 관리'); await press(drawer(), '로그아웃'); await press(confirmBox(), '로그아웃');
  check('central logout only signs out selected AI', centralLogouts.join() === 'claude' && go(0)?.textContent === '로그인' && !drawer());
  accounts[0].loggedIn = null; accounts[0].installed = null; await mounted.reload();
  check('missing install and login reports do not fabricate a connected account', !item(0).querySelector('.ob-ai-ok'));
  apiMode = 'fail'; await mounted.reload(); await sleep();
  check('failed account query keeps central device and a retry action', selector.textContent.includes('중앙 컴퓨터') && [...host.querySelectorAll('button')].some((b) => b.textContent === '다시 시도'));
  mounted.destroy(); apiMode = 'normal';
  let tools = [{ id: 'claude', detected: false }, { id: 'codex', detected: false }], changes = new Set();
  //  #6555 — 이름은 일부러 잰 배터리와 어긋나게 둔다(그림은 이름이 아니라 연결 프로그램이 잰 값을 따른다).
  devices = [{ id: 'my-macbook', name: 'My MacBook', online: true, harnesses: ['claude', 'codex'], logins: { claude: false, codex: false }, hardware: { battery: false, lid: false } }, { id: 'desktop-pc', name: 'Office Desktop', online: true, harnesses: [], logins: {}, hardware: { battery: true, lid: true } }];
  window.livelyDesktop = { computer: { state: async () => ({ tools, node: { id: 'my-macbook', running: true, connected: true }, gatewayUrl: location.origin }), onChange: (f) => { changes.add(f); return () => changes.delete(f); }, aiPcLogin: () => { localCalls++; return new Promise(() => {}); } } };
  accounts = keys.map((key) => ({ key, label: key, installed: true, loggedIn: false, scope: 'member' }));
  mount(); await mounted.reload(); await sleep();
  check('current PC with no detected tools offers install despite central installation', go(0)?.textContent === '설치' && go(1)?.textContent === '설치');
  check('installation warning and one-is-enough copy are absent', !host.textContent.includes('설치가 필요') && !host.closest('.cnh').textContent.includes('하나만'));
  check('server laptop and desktop have distinct device icons', new Set([...selector.querySelectorAll('.cnh-device-icon svg')].map((n) => n.dataset.kind)).size === 3);
  const kindOf = (id) => selector.querySelector(`.cnh-device[data-device-id="${id}"] .cnh-device-icon svg`)?.dataset.kind;
  check('measured battery beats the name: "My MacBook" without battery is a desktop, "Office Desktop" with battery is a laptop',
    kindOf('@this') === 'desktop' && kindOf('desktop-pc') === 'laptop' && kindOf('@central') === 'server');
  const rect = (n) => n.getBoundingClientRect();
  const local = selector.querySelector('.cnh-device');
  const left = (node) => { const range = document.createRange(); range.selectNodeContents(node); return rect(range).left; };
  //  (#6553) 두 줄 격자 — 1행: 아이콘 · 이름 / 2행: 켜짐 점(아이콘 바로 아래 가운데) · 연결 정보. 이름과 연결 정보는 같은 왼쪽 선.
  const mid = (r) => ({ x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 });
  const [dotR, iconR, nameR, statusR] = ['.cnh-device-dot', '.cnh-device-icon', 'b', '.cnh-device-status'].map((s) => rect(local.querySelector(s)));
  check('icon sits beside the name on the first line', iconR.right < nameR.left && Math.abs(mid(iconR).y - mid(nameR).y) < 2);
  check('dot sits under the icon on the second line, level with the status', dotR.top >= iconR.bottom && Math.abs(mid(dotR).x - mid(iconR).x) < 1 && Math.abs(mid(dotR).y - mid(statusR).y) < 2);
  check('name and status start on the same left edge', Math.abs(nameR.left - statusR.left) < 1);
  check('no empty logo gap before the status', Math.abs(left(local.querySelector('b')) - left(local.querySelector('.cnh-device-status').lastChild)) < 1);
  const tab = rect(selector.querySelector('.cnh-device')), more = rect(selector.querySelector('.cnh-device-more'));
  check('plus control matches the device card vertical position and height', Math.abs(tab.y - more.y) < 1 && Math.abs(tab.height - more.height) < 1);
  check('device selector stays within viewport', selector.scrollWidth <= selector.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1);
  go(0).click(); await sleep(); check('install action targets the current PC without central login', localCalls === 1 && starts === 1);
  tools = [{ id: 'claude', detected: true }, { id: 'codex', detected: true }];
  await mounted.reload(); await sleep(); check('new installation report updates existing card action to login', go(1)?.textContent === '로그인');
  devices[0].logins.codex = true; await mounted.reload(); check('device-specific successful login becomes connected', !!item(1).querySelector('.ob-ai-ok'));
  tools = []; await mounted.reload(); check('an omitted app tool probe preserves verified node login facts', !!item(1).querySelector('.ob-ai-ok'));
  await press(item(1), '계정 관리');
  check('old desktop cannot log out central by mistake', drawer().textContent.includes('업데이트') && !drawer().querySelector('.cnh-account-out'));
  check('current PC asks for the registered PC and provider', drawer().textContent.includes('laptop@example.test') && !drawer().textContent.includes('central@example.test'));
  await press(drawer(), '계정 관리 닫기');
  const pc = window.livelyDesktop.computer;
  pc.aiPcLogout = async ({harness}) => { pcActions.push('out ' + harness); return {ok:true}; };
  pc.aiPcLogin = async ({harness}) => { pcActions.push('in ' + harness); return {ok:true}; };
  await press(item(1), '계정 관리'); await press(drawer(), '계정 변경');
  check('PC account change runs local logout then login for the same provider', !drawer() && pcActions.join() === 'out codex,in codex' && centralLogouts.length === 1);
  pc.aiPcLogout = async () => ({ok:false,cancelled:true});
  await press(item(1), '계정 관리'); await press(drawer(), '계정 변경');
  check('native cancellation never starts re-login', !!drawer() && pcActions.length === 2 && centralLogouts.length === 1);
  await press(drawer(), '계정 관리 닫기');
  delayPcIdentity = true;
  await press(item(1), '계정 관리');
  check('account lookup stays pending in its own device drawer', drawer().textContent.includes('확인 중'));
  devices.shift(); await mounted.reload();
  pendingPcIdentity(response({ identity: 'previous@example.test' })); await sleep();
  check('device removal closes the drawer and drops its late identity', !drawer() && active().dataset.device === '@central' && !host.textContent.includes('previous@example.test'));
  mounted.destroy(); host.closest('.cnh').remove(); delete window.livelyDesktop;
  const hubRoot = document.getElementById('hub');
  APP.state.me = { userId: 'fixture', first_run: true, scopes: ['memory', 'terminal', 'context'] };
  accounts.forEach((a) => { a.loggedIn = false; }); devices = [];
  const hub = APP.renderConnectHub(hubRoot, { mode: 'onboarding' }); await sleep(); await sleep();
  check('file drop omits the removed format description', !hubRoot.querySelector('.cnh-drop-s'));
  const coach = hubRoot.querySelector('.cnh-coach');
  check('onboarding guide is present in the existing page', !!coach && hubRoot.querySelector('.cnh-lit'));
  const mint = (n, prop) => { const m = getComputedStyle(n)[prop].match(/[\d.]+/g)?.map(Number); return m && m[1] > m[0] && m[1] > m[2]; };
  check('guide badge background and spotlight border use mint hues', mint(hubRoot.querySelector('.cnh-coach-n'), 'backgroundColor') && mint(hubRoot.querySelector('.cnh-lit'), 'borderTopColor'));
  check('top onboarding step badge uses mint as well', mint(hubRoot.querySelector('.cnh-ck[data-state="cur"] i'), 'backgroundColor'));
  const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d'); canvas.width = canvas.height = 1;
  const luminance = (color) => { ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1); const rgb = [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3).map((n) => { n /= 255; return n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4; }); return rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722; };
  const readableGradient = (label, background, flat) => {
    const image = getComputedStyle(background).backgroundImage;
    const stops = image.match(/rgb\([^)]+\)/g) || [];
    const fg = luminance(getComputedStyle(label).color);
    return image.startsWith('linear-gradient') && (flat ? new Set(stops).size === 1 : new Set(stops).size >= 2) &&
      stops.every(color => luminance(color) < .07 && (fg + .05) / (luminance(color) + .05) >= 4.5);
  };
  // 다크에서는 초록으로 번지지 않는 한 색이다(#6920 원준 2026-12-29).
  for (const theme of ['light', 'dark']) {
    document.documentElement.dataset.theme = theme;
    const flat = theme === 'dark';
    check(theme + ' guide and welcome titles stay readable on their dark background', readableGradient(hubRoot.querySelector('.cnh-coach-t'), coach, flat) && readableGradient(hubRoot.querySelector('.cnh-w-t'), hubRoot.querySelector('.cnh-welcome'), flat));
  }
  document.documentElement.dataset.theme = 'light';
  const later = [...hubRoot.querySelectorAll('button')].find((b) => b.textContent === '나중에 할게요'); later.click(); await sleep();
  const modal = () => document.querySelector('.ov-confirm-back:not([data-out]) .ov-confirm') || document.querySelector('.ov-confirm');
  let box = modal(); const buttons = [...box.querySelectorAll('button')];
  check('exit confirmation uses the requested guide and navigation explanation', box.textContent.includes('지금 끝내면 이 화면에서 가이드의 도움을 받을 수 없어요.') && box.textContent.includes('좌측 홈 버튼 하단에 가져오기 버튼에서 똑같이 할 수 있어요.'));
  check('continue is the primary focused action and finish is secondary', buttons[0].textContent === '계속하기' && buttons[0].classList.contains('btn-primary') && document.activeElement === buttons[0] && buttons[1].textContent === '끝내기' && buttons[1].classList.contains('btn-ghost'));
  buttons[0].click(); await sleep(); check('continuing preserves onboarding without completion writes', completion === 0 && location.hash !== '#/');
  later.click(); await sleep(); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await sleep();
  check('escape preserves onboarding without completion writes', completion === 0 && location.hash !== '#/');
  later.click(); await sleep(); box = modal(); [...box.querySelectorAll('button')].find((b) => b.textContent === '끝내기').click(); await sleep();
  check('explicit finish completes onboarding once and returns home', completion === 1 && location.hash === '#/');
  hub.destroy(); check('browser runtime has no uncaught errors', errors.length === 0);
  document.getElementById('out').textContent = JSON.stringify(results) + 'ENDRESULT';
}
const html = `<!doctype html><html data-theme="light"><meta charset="utf-8"><style>${css}body{margin:0}#fixture{padding:20px}.fixture-panel{width:min(680px,100%);box-sizing:border-box}#hub{max-width:1240px;margin:auto}</style><body><div class="cnh" id="fixture"><section class="cnh-panel fixture-panel" data-sec="ai"><div id="devices" class="cnh-device-selector"></div><div class="ob-root cnh-ai"><div id="list"></div></div></section></div><div id="hub"></div><pre id="out"></pre><script>${bundle.replace(/<\/script/gi, '<\\/script')}</script><script>location.hash='#/welcome'; (${run.toString()})().catch(e=>document.getElementById('out').textContent=JSON.stringify({fatal:String(e.stack)})+'ENDRESULT');</script>`;
const chrome = findChrome(); assert.ok(chrome, 'Chrome required');
const result = readOut(await dumpDom(chrome, { html, serve: true, virtualTimeBudget: 15000, timeoutMs: 30000, args: [`--window-size=${process.env.TEST_WIDTH || 1440},1000`] }));
const rows = JSON.parse(result.text || '{}'); assert.ok(Array.isArray(rows), JSON.stringify(rows));
for (const r of rows) console.log(`${r.pass ? 'ok' : 'FAIL'} ${r.name}`);
assert.ok(rows.length >= 31); assert.ok(rows.every((r) => r.pass));
