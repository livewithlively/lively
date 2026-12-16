// Exercise the existing film and three-step footer. AI setup belongs only to the import page.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { buildSync } from 'esbuild';
import { dumpDom, findChrome, readOut } from './headless-chrome.mjs';
const root = process.env.SRC_ROOT || process.cwd();
const chrome = findChrome();
if (!chrome) { console.log('skip Chrome unavailable (set CHROME_BIN)'); process.exit(0); }
const source = process.env.SETUP_FILM_SOURCE;
const bundle = buildSync({ stdin: { contents: source ? readFileSync(source, 'utf8') : "export * from './web/v2/setup-film.ts';", resolveDir: source ? path.join(root, 'web/v2') : root, loader: 'ts' }, bundle: true, format: 'iife', globalName: 'SF', write: false }).outputFiles[0].text;
async function run() {
  const results = [], calls = [];
  const check = (name, pass) => { results.push({ name, pass: !!pass }); if (!pass) throw new Error(name); };
  const sleep = () => new Promise((r) => setTimeout(r, 40));
  const nativeSet = window.setTimeout.bind(window), nativeClear = window.clearTimeout.bind(window);
  let now = Date.now(), id = 1_000_000; const timers = new Map(); Date.now = () => now;
  window.setTimeout = (fn, ms = 0) => { if (ms < 2000) return nativeSet(fn, ms); const n = id++; timers.set(n, { fn, at: now + ms, every: 0 }); return n; };
  window.setInterval = (fn, ms) => { const n = id++; timers.set(n, { fn, at: now + ms, every: ms }); return n; };
  window.clearTimeout = window.clearInterval = (n) => { timers.delete(n); nativeClear(n); };
  const advance = async (ms) => {
    const until = now + ms;
    for (;;) { const entry = [...timers].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at)[0]; if (!entry) break;
      const [n, t] = entry; now = t.at; if (t.every) t.at += t.every; else timers.delete(n); t.fn(); for (let i = 0; i < 20; i++) await Promise.resolve(); }
    now = until;
  };
  const freshModule = () => (new Function(document.getElementById('source').textContent + '\n;return SF;'))();
  const q = (s) => document.querySelector(s);
  const film = () => !!q('.wf-modal');
  const line = () => q('.sf-prep-t')?.textContent || '';
  const dismiss = () => q('.wf-remind button')?.click();
  const base = () => ({ appVersion: 'test', cli: { found: false }, setup: { done: false }, tools: [], node: {}, gatewayUrl: location.origin, busy: 'tool-install' });
  const ready = () => ({ ...base(), cli: { found: true }, setup: { done: true }, node: { id: 'new-mac', running: true, connected: true }, busy: null });
  let profile = { welcome_film_seen_at: 'seen-on-other-computer' }, profileFail = false, profilePending = null, aiCalls = 0, nodeCalls = 0;
  window.fetch = async (url, init) => {
    const p = new URL(String(url), location.href).pathname; calls.push({ p, method: init?.method || 'GET' });
    if (p === '/api/ui/me/liv-profile') { if (profilePending && !init?.method) return profilePending; return new Response(JSON.stringify(profileFail ? { error: 'unavailable' } : profile), { status: profileFail ? 500 : 200, headers: { 'content-type': 'application/json' } }); }
    return new Response('{}', { headers: { 'content-type': 'application/json' } });
  };
  localStorage.setItem('lively_ui_token', 'test'); localStorage.setItem('lv:film-remind-seen', '1');
  const bridge = () => {
    const b = { value: base(), changes: new Set(), progress: new Set(), next: null, fail: false, failNode: true };
    b.emit = (s) => { b.value = s; b.changes.forEach((f) => f(s)); };
    b.step = (step, status) => b.progress.forEach((f) => f({ step, text: `${step} — ${status}` }));
    b.api = { state: async () => { if (b.next) { const n = b.next; b.next = null; return n; } if (b.fail) throw new Error('offline'); return b.value; },
      onChange: (f) => { b.changes.add(f); return () => b.changes.delete(f); }, onProgress: (f) => { b.progress.add(f); return () => b.progress.delete(f); },
      nodeStart: async () => { nodeCalls++; if (b.failNode) return { ok: false }; b.emit(ready()); return { ok: true }; },
      setupApply: async () => { aiCalls++; throw new Error('must stay in import'); }, aiTool: async () => { aiCalls++; throw new Error('must stay in import'); } };
    return b;
  };
  const finish = async (b) => { b.step('node', '완료'); b.emit(ready()); await sleep(); dismiss(); q('.wf-close')?.click(); await sleep(); dismiss(); };

  window.livelyDesktop = undefined; const before = calls.filter((c) => c.p === '/api/ui/me/liv-profile').length;
  await freshModule().maybeOpenSetupFilm(); check('browser has no preparation film or profile query', !film() && before === calls.filter((c) => c.p === '/api/ui/me/liv-profile').length);

  let b = bridge(); window.livelyDesktop = { computer: b.api }; location.hash = '#/';
  await freshModule().maybeOpenSetupFilm(); await sleep();
  check('seen account on new computer uses original film over home', film() && !!q('.wf-modal video') && !q('.ds-screen') && line().includes('1/3'));
  check('workspace stays locked behind the original modal', document.getElementById('v2-root').inert);
  q('.wf-close').click(); await sleep(); check('X before readiness is blocked with existing wait notice', film() && !!q('.wf-remind')); dismiss();
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await sleep(); check('Escape cannot bypass preparation', film() && !!q('.wf-remind')); dismiss();
  q('.wf-modal').click(); await sleep(); check('backdrop cannot bypass preparation', film()); dismiss();
  b.step('cli', '완료'); b.step('workroot', '진행 중');
  check('existing footer reports 2/3 workroot and exactly three segments', line().includes('2/3') && document.querySelectorAll('.sf-prep-bar i').length === 3);
  b.step('workroot', '완료'); b.step('node', '진행 중'); check('existing footer advances to 3/3 node connection', line().includes('3/3'));
  b.step('node', '완료'); b.emit({ ...ready(), node: { id: 'new-mac', running: true, connected: false } });
  q('.wf-close').click(); await sleep(); check('a completed progress event cannot replace actual node connection', film()); dismiss();
  await advance(11 * 60_000); q('.wf-close').click(); await sleep(); check('eleven minutes including scheduled timers never unlocks setup', film()); dismiss();
  await finish(b);
  check('node readiness closes film without any Codex or Claude installed', !film() && aiCalls === 0);
  check('returning new computer continues in existing import AI section', location.hash === '#/connect/ai');
  check('closing releases listeners, polling and workspace lock', b.changes.size === 0 && b.progress.size === 0 && !document.getElementById('v2-root').inert);

  b = bridge(); window.livelyDesktop = { computer: b.api }; location.hash = '#/welcome'; profile = {};
  await freshModule().maybeOpenSetupFilm(); b.step('node', '실패'); q('.wf-close').click(); await sleep();
  check('failure stays in same video with status footer and retry', film() && q('.sf-prep').dataset.kind === 'fail' && !q('.sf-retry').hidden); dismiss();
  b.step('node', '완료'); b.emit({ ...ready(), node: { id: 'new-mac', running: false, connected: false } }); q('.sf-retry').click(); await sleep();
  check('reconnect failure keeps the film and uses nodeStart only', film() && nodeCalls === 1 && aiCalls === 0);
  b.failNode = false; q('.sf-retry').click(); await sleep(); await finish(b);
  check('new-account import onboarding route is preserved', !film() && location.hash === '#/welcome' && nodeCalls === 2);

  b = bridge(); window.livelyDesktop = { computer: b.api }; await freshModule().maybeOpenSetupFilm();
  b.step('cli', '실패'); b.step('node', '실패'); b.emit(ready()); await sleep();
  check('a verified recovery snapshot clears stale CLI and node failures', q('.sf-prep').dataset.kind === 'done');
  q('.wf-close').click(); await sleep(); check('recovered connection can close without another installation or progress event', !film());

  b = bridge(); window.livelyDesktop = { computer: b.api }; await freshModule().maybeOpenSetupFilm();
  b.step('workroot', '실패'); b.step('cli', '진행 중'); b.emit(ready());
  check('CLI restart cannot erase an unverified workroot failure', q('.sf-prep').dataset.kind === 'fail');
  b.step('workroot', '진행 중'); q('.wf-close').click(); await sleep();
  check('workroot retry stays blocked until its own success event', film() && q('.sf-prep').dataset.kind === 'fail'); dismiss();
  b.step('workroot', '완료'); q('.wf-close').click(); await sleep();
  check('workroot success releases its own failure and permits closing', !film());

  b = bridge(); window.livelyDesktop = { computer: b.api }; profileFail = true; location.hash = '#/s/deep-link';
  await freshModule().maybeOpenSetupFilm(); check('failed profile read cannot hide preparation on a deep link', film());
  b.fail = true; await advance(2000); await sleep(); q('.wf-close').click(); await sleep();
  check('failed state query stays locked instead of passing unknown state', film() && q('.sf-prep').dataset.kind === 'fail'); dismiss();
  b.fail = false; q('.sf-retry').click(); await sleep(); await finish(b); profileFail = false;
  check('finishing setup preserves an explicitly opened session', location.hash === '#/s/deep-link');

  b = bridge(); b.value = ready(); window.livelyDesktop = { computer: b.api }; profile = { welcome_film_seen_at: 'already-seen' };
  const oldRoute = location.hash; await freshModule().maybeOpenSetupFilm(); check('prepared seen computer has no repeated film or route change', !film() && oldRoute === location.hash && b.changes.size === 0);
  profilePending = new Promise(() => {}); await freshModule().maybeOpenSetupFilm();
  check('unavailable profile cannot leave a prepared computer in a blank boot', !film() && b.changes.size === 0); profilePending = null;
  let resolveProfile; profilePending = new Promise((r) => { resolveProfile = r; }); const opening = freshModule().maybeOpenSetupFilm(); await sleep();
  b.emit({ ...ready(), node: { id: 'new-mac', running: true, connected: false } });
  resolveProfile(new Response(JSON.stringify(profile), { headers: { 'content-type': 'application/json' } })); await opening;
  check('disconnect while reading film history still opens the preparation film', film()); profilePending = null; await finish(b);
  profile = {}; await freshModule().maybeOpenSetupFilm(); check('unseen profile still receives the original welcome film', film()); await finish(b);

  b = bridge(); window.livelyDesktop = { computer: b.api }; profile = {}; await freshModule().maybeOpenSetupFilm();
  q('video').dispatchEvent(new Event('error')); check('video load failure leaves preparation footer visible and locked', film() && !!q('.sf-prep') && !q('.wf-note').hidden); await finish(b);

  b = bridge(); window.livelyDesktop = { computer: b.api }; await freshModule().maybeOpenSetupFilm(); b.emit(ready());
  let resolveStale; b.next = new Promise((r) => { resolveStale = r; }); await advance(2000); q('.wf-close').click();
  b.emit({ ...ready(), node: { id: 'new-mac', running: false, connected: false } }); resolveStale(ready()); await sleep();
  check('fresh close verification rejects late healthy state after disconnect', film()); dismiss(); await finish(b);
  check('all film scenarios leave AI installation and login untouched', aiCalls === 0);
  document.getElementById('out').textContent = JSON.stringify(results) + 'ENDRESULT';
}
const css = ['01-base.css', '03-components.css', '41-onboarding.css', '59-setup-film.css'].map((f) => readFileSync(path.join(root, 'public/styles', f), 'utf8')).join('\n');
const html = `<!doctype html><html><meta charset="utf-8"><style>${css}</style><body><main id="v2-root"><button>Existing import page</button></main><pre id="out"></pre><script type="text/plain" id="source">${bundle.replace(/<\/script/gi, '<\\/script')}</script><script>(${run})().catch(e=>document.getElementById('out').textContent=JSON.stringify([{name:String(e.stack),pass:false}])+'ENDRESULT')</script></body></html>`;
const dom = await dumpDom(chrome, { html, serve: true, virtualTimeBudget: 30000, timeoutMs: 30000 });
const parsed = readOut(dom); assert.ok(parsed.text, `runtime did not finish: ${parsed.out}`);
const results = JSON.parse(parsed.text); for (const r of results) console.log(`${r.pass ? 'ok' : 'FAIL'} ${r.name}`);
assert.equal(results.filter((r) => !r.pass).length, 0); assert.ok(results.length >= 30);
