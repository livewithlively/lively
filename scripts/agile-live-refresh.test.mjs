// #6578: the agile screen must keep showing the server's scrum and must not lose what was typed.
//  Bundles the app's mount (main.ts, app.ts, scrum-retro.ts) with a fake api and runs each scenario in headless Chrome.
//  SRC_ROOT can point at the old worktree to prove the test fails before the fix.
//  All scrum text here is made up.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';
import { BREATHE_URL, dumpDom, findChrome, readOut } from './headless-chrome.mjs';

const root = process.env.SRC_ROOT || path.resolve(import.meta.dirname, '..');
const chrome = findChrome();
if (!chrome) { console.log('SKIP: Chrome unavailable; agile live refresh regression not run'); process.exit(0); }

const STUBS = {
  '@lively/shell': (api) => `export const api=(...a)=>window[${JSON.stringify(api)}](...a), loadPeopleAvatars=async()=>{}, onPeopleChanged=()=>{}, peopleFaces=async()=>[],
    personDisplayName=()=>'검토자', personFace=()=>document.createElement('span'), state={me:{userId:'reviewer'}}, featureOn=()=>true,
    spawnSession=async()=>null, pickRunNode=async()=>null, runPrefs=()=>({}), runAi=()=>null, deviceStore=(b)=>b,
    canChooseAgent=()=>false, pickTaskRun=async()=>null;
    export { selectedWork, keepWorkInPlan } from './lib/project-navigation.js';`,
  '@lively/ui': () => `export const toast=(m)=>{(window.toasts||(window.toasts=[])).push(String(m))}, icon=()=>document.createElement('i');
    export { touchOnly, touchText } from './lib/touch-only.js';
    export { sayInto, sayPlain } from './lib/say.js';
    export { el, replaceKids } from './lib/dom.js';`,
};
async function bundle(apiName, globalName) {
  const out = await build({
    stdin: { contents: "export { mount, titleOf } from './apps/builtin/agile/ui/main.ts'", resolveDir: root },
    bundle: true, format: 'iife', globalName, write: false, loader: { '.css': 'empty' },
    plugins: [{ name: 'fixture', setup(b) {
      b.onResolve({ filter: /^@lively\// }, (a) => ({ path: a.path, namespace: 'fixture' }));
      b.onLoad({ filter: /./, namespace: 'fixture' }, ({ path: p }) => ({ contents: STUBS[p](apiName), resolveDir: path.join(root, 'web') }));
    } }],
  });
  return out.outputFiles[0].text;
}
const css = readFileSync(path.join(root, 'apps/builtin/agile/ui/agile.css'), 'utf8');
const bundles = { A: await bundle('fixtureApi', 'AgileA'), B: await bundle('fixtureApi2', 'AgileB') };

// ── page side (stringified) ──
function setup() {
  localStorage.clear();
  const FIXED = new Date(2026, 11, 16, 10, 0, 0).getTime(), RealDate = Date;   // a Wednesday (see agile-review-editor-runtime)
  window.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [FIXED])); } static now() { return FIXED; } };
  const key = (d) => [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
  const day = new Date(), today = key(day); day.setDate(day.getDate() - 1); const previous = key(day);
  const owner = { id: 'reviewer', kind: 'member', name: '검토자' };
  const fx = window.fx = { today, previous, calls: [], ops: {}, hook: null, nextId: 100,
    srv: { [previous]: [{ id: 1, body: '어제 한 일' }], [today]: [{ id: 2, body: '화면 검토' }, { id: 3, body: '앱 확인' }] } };
  //  the day's version (stands in for scrum_entry.updated_at): changes whenever the day's lines change, whoever wrote them
  const ver = (d) => { if (!fx.srv[d]) return ''; let h = 0; for (const ch of JSON.stringify(fx.srv[d])) h = (h * 31 + ch.charCodeAt(0)) | 0; return 'v' + (h >>> 0).toString(36); };
  fx.stale = 0;
  const entries = () => Object.keys(fx.srv).map((d) => ({ owner, day: d, updated_at: ver(d), plan: fx.srv[d].map((l) => ({ id: l.id, body: l.body, depth: 0, done: !!l.done })), extra: [] }));
  const serve = (url, opts) => {
    const m = String(opts && opts.method || 'GET'), u = url.split('?')[0], body = opts && opts.body ? JSON.parse(opts.body) : null;
    if (m === 'POST' && u.endsWith('/record/scrum')) {
      if (body.op_key && fx.ops[body.op_key]) return JSON.parse(JSON.stringify(fx.ops[body.op_key]));   // like record_op: replay, do not write again
      if (fx.oldServer && body.base_updated_at !== undefined) { const e = new Error('모르는 입력: base_updated_at'); e.status = 400; e.body = { code: 'unknown_input' }; return Promise.reject(e); }
      if (body.base_updated_at === '') delete body.base_updated_at;   // like REST restParse: an empty string is «not given»
      if (body.base_updated_at !== undefined && (body.base_updated_at === 'none' ? '' : body.base_updated_at) !== ver(body.day)) {   // like scrum_write base_updated_at (#6578 F)
        fx.stale++; const e = new Error('stale'); e.status = 409; e.body = { code: 'stale', updated_at: ver(body.day) || null }; return Promise.reject(e);
      }
      const prev = fx.srv[body.day] || [];
      if (body.plan) fx.srv[body.day] = body.plan.map((l) => ({ id: l.id != null && prev.some((p) => p.id === l.id) ? l.id : fx.nextId++, body: l.body, ...(l.done ? { done: true } : {}) }));
      const res = { line_ids: { plan: (fx.srv[body.day] || []).map((l) => l.id) }, updated_at: ver(body.day) };
      if (body.op_key) fx.ops[body.op_key] = res;
      return res;
    }
    if (u.endsWith('/record/scrum')) return { me: 'reviewer', entries: entries() };
    if (u.endsWith('/record/retro')) return { cycles: [], authors: [] };
    if (u.endsWith('/record/plan')) return { cycle: null, cycles: [], items: [], backlog: [], summary: {} };
    if (u.endsWith('/record/goals')) return { goals: [] };
    return {};
  };
  const make = (name) => async (url, opts) => {
    const c = { api: name, url, method: String(opts && opts.method || 'GET'), body: opts && opts.body ? JSON.parse(opts.body) : null };
    fx.calls.push(c);
    if (fx.hook) { const r = fx.hook(c); if (r !== undefined) return r; }
    return serve(url, opts);
  };
  fx.serve = serve;
  window.fixtureApi = make('A'); window.fixtureApi2 = make('B');
  window.sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  window.until = async (fn, ms) => { for (let t = 0; t < ms; t += 100) { if (fn()) return true; await sleep(100); } return !!fn(); };
  window.texts = (root) => [...root.querySelectorAll('.aj-today textarea')].map((t) => t.value);
  window.posts = () => fx.calls.filter((c) => c.method === 'POST' && c.url.split('?')[0].endsWith('/record/scrum'));
  window.scrumGets = () => fx.calls.filter((c) => c.method === 'GET' && c.url.split('?')[0].endsWith('/record/scrum')).length;
  window.pane = (id) => { const c = document.createElement('div'); c.id = id; c.className = 'pane'; document.body.prepend(c); return c; };
  //  like the shell: one box per pane; opening the standing app again moves the address and tells the app it was asked (web/app-ui.ts)
  const standing = new Map();
  window.open = async (A, c, tab, q) => {
    const route = '#/agile/' + tab + (q ? '?' + q : ''), at = standing.get(c);
    if (at) { at.route = route; at.hear(true); return; }
    const here = { route }, box = document.createElement('div');
    box.style.display = 'contents'; c.replaceChildren(box); standing.set(c, here);
    here.leave = A.mount(box, { app: 'agile', shell: { route: () => here.route, desk: { onData: (f) => { here.hear = f; return () => { here.hear = () => {}; }; } } } });
  };
  window.leave = (c) => { standing.get(c).leave(); standing.delete(c); c.replaceChildren(); };
  window.type = (root, i, value) => {
    const ta = root.querySelectorAll('.aj-today textarea')[i];
    ta.focus({ preventScroll: true }); ta.value = value; ta.setSelectionRange(value.length, value.length);
    ta.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: 'x' }));
    return ta;
  };
  window.newRow = (root, i) => {   // Enter at the end of line i opens a new line below it (focused)
    const ta = root.querySelectorAll('.aj-today textarea')[i];
    ta.focus({ preventScroll: true }); ta.setSelectionRange(ta.value.length, ta.value.length);
    ta.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertParagraph' }));
  };
  window.removeRow = (root, i) => {   // empty line i, then Backspace at its start joins it into the line above
    const ta = type(root, i, '');
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }));
  };
  window.stored = (needle) => Object.keys(localStorage).some((k) => String(localStorage.getItem(k)).includes(needle));
}
async function pageFocus(breathe) {
  for (let i = 0; !document.hasFocus(); i++) { if (i === 200) throw new Error('headless page never gained focus'); await fetch(breathe); }
}
const NEVER = () => new Promise(() => {});

const SCENARIOS = {
  async 'T window names'(ok) {
    const got = ['#/agile', '#/agile?c=5&i=3', '#/agile/scrum?d=2026-12-16', '#/agile/retro', '#/agile/backlog', '#/agile/%zz'].map((r) => AgileA.titleOf(r)).join(' ');
    ok(got === '애자일 애자일 스크럼 회고 백로그 애자일', got);
  },
  // A: one save that never answers must not freeze the day's later saves nor the refresh, and its retry must be the same write.
  async 'A stuck save'(ok) {
    const c = pane('c1'); await open(AgileA, c, 'scrum', 'd=' + fx.today);
    if (!(await until(() => texts(c).length >= 2, 3000))) throw new Error('scrum editor did not mount');
    let stuck = 1;
    fx.hook = (call) => (call.method === 'POST' && stuck-- > 0 ? NEVER() : undefined);
    type(c, 0, '화면 검토 끝');
    await until(() => posts().length >= 1, 3000);
    await sleep(60000);
    const p = posts();
    ok(p.length >= 2, 'stuck save was never retried: posts=' + p.length);
    if (p.length >= 2) {
      ok(!!p[0].body.op_key && p[1].body.op_key === p[0].body.op_key, 'retry after a stuck save did not reuse the op_key: ' + JSON.stringify(p.map((x) => x.body.op_key)));
      ok(JSON.stringify({ ...p[1].body, op_key: 0 }) === JSON.stringify({ ...p[0].body, op_key: 0 }), 'retry after a stuck save changed the body');
    }
    document.activeElement.blur();
    fx.srv[fx.today].push({ id: 50, body: '다른 곳에서 적은 줄' });
    ok(await until(() => texts(c).includes('다른 곳에서 적은 줄'), 45000), 'visible scrum never showed the server change after a stuck save: ' + JSON.stringify(texts(c)));
    const n = posts().length;
    type(c, 1, '앱 확인 끝');
    await until(() => posts().length > n, 5000);
    const last = posts()[posts().length - 1];
    ok(posts().length > n && JSON.stringify(last.body).includes('앱 확인 끝'), 'next save of the same day never went out after a stuck save');
    if (posts().length > n) ok(last.body.op_key && last.body.op_key !== p[0].body.op_key, 'a new save reused the old op_key');
    ok(fx.srv[fx.today].filter((l) => l.body === '화면 검토 끝').length === 1, 'line written twice: ' + JSON.stringify(fx.srv[fx.today]));
  },
  // A (read): one read that never answers must not stop later reads.
  async 'A stuck read'(ok) {
    const c = pane('c1'); await open(AgileA, c, 'scrum', 'd=' + fx.today);
    if (!(await until(() => texts(c).length >= 2, 3000))) throw new Error('scrum editor did not mount');
    let stuck = 1;
    fx.hook = (call) => (call.method === 'GET' && call.url.includes('/record/scrum') && stuck-- > 0 ? NEVER() : undefined);
    fx.srv[fx.today].push({ id: 50, body: '다른 곳에서 적은 줄' });
    ok(await until(() => texts(c).includes('다른 곳에서 적은 줄'), 60000), 'a stuck read stopped later refreshes: ' + JSON.stringify(texts(c)));
  },
  // B: refresh failures after the first load must be visible (not after a single failure), with a reload button.
  async 'B silent refresh failure'(ok) {
    const c = pane('c1'); await open(AgileA, c, 'scrum', 'd=' + fx.today);
    if (!(await until(() => texts(c).length >= 2, 3000))) throw new Error('scrum editor did not mount');
    fx.hook = (call) => (call.method === 'GET' ? Promise.reject(new Error('network down')) : undefined);
    const banner = () => c.querySelector('#aj-banner');
    await sleep(21000);
    ok(banner().hidden, 'stale notice shown after a single failure');
    await sleep(60000);
    ok(!banner().hidden && /최신|불러오지/.test(banner().textContent), 'no stale notice after repeated refresh failures: ' + JSON.stringify(banner().textContent) + ' hidden=' + banner().hidden);
    const btn = banner().querySelector('button');
    ok(!!btn, 'stale notice has no reload button');
    fx.hook = null; fx.srv[fx.today].push({ id: 50, body: '다른 곳에서 적은 줄' });
    if (btn) { btn.click(); ok(await until(() => banner().hidden && texts(c).includes('다른 곳에서 적은 줄'), 5000), 'reload button did not reload'); }
  },
  async 'B all reads hang'(ok) {
    const c = pane('c1'); await open(AgileA, c, 'scrum', 'd=' + fx.today);
    if (!(await until(() => texts(c).length >= 2, 3000))) throw new Error('scrum editor did not mount');
    fx.hook = (call) => (call.method === 'GET' ? NEVER() : undefined);
    await sleep(90000);
    const b = c.querySelector('#aj-banner');
    ok(!b.hidden && /최신|불러오지/.test(b.textContent), 'no stale notice while every read hangs');
  },
  async 'B silent plan refresh failure'(ok) {
    const c = pane('c1'); await open(AgileA, c, 'plan', '');
    await sleep(500);
    fx.hook = (call) => (call.method === 'GET' && call.url.includes('/record/plan') ? Promise.reject(new Error('network down')) : undefined);
    await sleep(21000);
    const shown = () => [...c.querySelectorAll('#aj-banner, .aj-pl-stale')].find((b) => !b.hidden && /최신|불러오지/.test(b.textContent));
    ok(!shown(), 'plan stale notice shown after a single failure');
    await sleep(60000);
    ok(!!shown(), 'no stale notice on the plan tab after repeated refresh failures');
  },
  // C: two agile windows — coming back to the first one must keep it refreshing (and stop duplicate ids from mattering).
  async 'C second window'(ok) {
    const c1 = pane('c1'), c2 = pane('c2');
    await open(AgileA, c1, 'scrum', 'd=' + fx.today);
    if (!(await until(() => texts(c1).length >= 2, 3000))) throw new Error('scrum editor did not mount');
    c1.hidden = true;
    await open(AgileA, c2, 'plan', ''); await sleep(500);
    c2.hidden = true; c1.hidden = false;   // the shell re-activates the first window without rendering it again
    await sleep(300);
    fx.srv[fx.today].push({ id: 50, body: '다른 곳에서 적은 줄' });
    ok(await until(() => texts(c1).includes('다른 곳에서 적은 줄'), 45000), 'visible first window never refreshed: ' + JSON.stringify(texts(c1)));
  },
  // D: re-showing the window, or coming back to the app, refreshes right away (not on the next 20s tick). A pane the app has left stays quiet.
  async 'D reshow refresh'(ok) {
    const c = pane('c1'); await open(AgileA, c, 'scrum', 'd=' + fx.today);
    if (!(await until(() => texts(c).length >= 2, 3000))) throw new Error('scrum editor did not mount');
    await sleep(5000);
    c.hidden = true; await sleep(300);
    fx.srv[fx.today].push({ id: 50, body: '다른 곳에서 적은 줄' });
    c.hidden = false;
    ok(await until(() => texts(c).includes('다른 곳에서 적은 줄'), 2000), 're-shown window did not refresh right away');
    await sleep(3000);
    fx.srv[fx.today].push({ id: 51, body: '또 다른 곳의 줄' });
    leave(c); await open(AgileA, c, 'scrum', 'd=' + fx.today);
    ok(await until(() => texts(c).includes('또 다른 곳의 줄'), 2000), 'coming back to the app did not refresh');
    let stopped = 0; const stop = MutationObserver.prototype.disconnect;
    MutationObserver.prototype.disconnect = function () { stopped++; return stop.call(this); };
    const n = scrumGets(); leave(c); MutationObserver.prototype.disconnect = stop;
    ok(stopped > 0, 'leaving the app did not stop watching its pane');
    c.hidden = true; await sleep(300); c.hidden = false; await sleep(1000);
    ok(scrumGets() === n, 'a pane given to another screen still refreshed: ' + (scrumGets() - n));
  },
  // N: moving inside the standing app (another tab, another day) is drawn by the app itself — the shell only moves the address.
  async 'N moving inside the app'(ok) {
    const c = pane('c1'), seen = (sel) => !!c.querySelector(sel)?.offsetParent;
    fx.srv['2026-12-02'] = [{ id: 60, body: '지난날의 줄' }];
    await open(AgileA, c, 'scrum', 'd=' + fx.today);
    if (!(await until(() => texts(c).length >= 2, 3000))) throw new Error('scrum editor did not mount');
    ok(seen('#aj-scrumView') && !seen('#aj-planView'), 'the scrum tab is not on screen');
    await open(AgileA, c, 'plan', '');
    ok(await until(() => seen('#aj-planView') && !seen('#aj-scrumView'), 3000), 'the address moved to the plan but the screen stayed on the scrum');
    const n = scrumGets();
    await open(AgileA, c, 'scrum', 'd=2026-12-02');
    const shown = () => c.innerText + [...c.querySelectorAll('textarea')].map((t) => t.value).join(' ');
    ok(await until(() => seen('#aj-scrumView') && shown().includes('지난날의 줄'), 3000), 'the address moved to another day but the screen did not follow: ' + (scrumGets() - n) + ' reads, ' + shown().slice(0, 300));
  },
  // E: unsaved text stays on the device until the server confirms it, and comes back (and is saved) after a restart.
  async 'E unsaved text survives restart'(ok) {
    const c = pane('c1'); await open(AgileA, c, 'scrum', 'd=' + fx.today);
    if (!(await until(() => texts(c).length >= 2, 3000))) throw new Error('scrum editor did not mount');
    fx.hook = (call) => (call.api === 'A' && call.method === 'POST' ? Promise.reject(new Error('offline')) : undefined);
    type(c, 0, '기기에 남을 글');
    await sleep(1500);
    ok(stored('기기에 남을 글'), 'unsaved text is not kept on the device');
    // restart: the first app is gone, a fresh module instance opens the same screen
    document.activeElement.blur(); c.remove(); fx.hook = (call) => (call.api === 'A' ? NEVER() : undefined);
    const c2 = pane('c2'); await open(AgileB, c2, 'scrum', 'd=' + fx.today);
    ok(await until(() => fx.srv[fx.today].some((l) => l.body === '기기에 남을 글'), 5000), 'unsaved text was not saved after restart: ' + JSON.stringify(fx.srv[fx.today]));
    await sleep(1500);
    ok(!stored('기기에 남을 글'), 'device copy not cleared after the server confirmed it');
  },
  async 'E restart after the server changed'(ok) {
    const c = pane('c1'); await open(AgileA, c, 'scrum', 'd=' + fx.today);
    if (!(await until(() => texts(c).length >= 2, 3000))) throw new Error('scrum editor did not mount');
    fx.hook = (call) => (call.api === 'A' && call.method === 'POST' ? Promise.reject(new Error('offline')) : undefined);
    type(c, 0, '기기에 남을 글');
    await sleep(1500);
    document.activeElement.blur(); c.remove(); fx.hook = (call) => (call.api === 'A' ? NEVER() : undefined);
    fx.srv[fx.today].push({ id: 60, body: '다른 곳에서 적은 줄' });   // written elsewhere while the app was closed
    const c2 = pane('c2'); await open(AgileB, c2, 'scrum', 'd=' + fx.today);
    await until(() => fx.srv[fx.today].some((l) => l.body === '기기에 남을 글'), 5000);
    const bodies = fx.srv[fx.today].map((l) => l.body);
    ok(bodies.includes('기기에 남을 글') && bodies.includes('다른 곳에서 적은 줄'), 'restored draft and server change were not both kept: ' + JSON.stringify(bodies));
  },
  // F: an old screen must not wipe lines added elsewhere in the meantime — even while its editor stays focused.
  async 'F stale screen'(ok) {
    const c = pane('c1'); await open(AgileA, c, 'scrum', 'd=' + fx.today);
    if (!(await until(() => texts(c).length >= 2, 3000))) throw new Error('scrum editor did not mount');
    const ta = type(c, 0, '화면 검토 끝');
    fx.srv[fx.today].push({ id: 50, body: '다른 곳에서 적은 줄' });   // written elsewhere before this save goes out
    await sleep(3000);
    const bodies = () => fx.srv[fx.today].map((l) => l.body);
    ok(bodies().includes('다른 곳에서 적은 줄') && bodies().includes('화면 검토 끝') && !bodies().includes('화면 검토'), 'old screen overwrote a line added elsewhere: ' + JSON.stringify(bodies()));
    ok(document.activeElement === ta && ta.value === '화면 검토 끝' && ta.selectionStart === ta.value.length, 'merge moved focus or cursor of the line being written');
    ok(JSON.stringify(fx.srv[fx.today].map((l) => l.body).slice(0, 2)) === JSON.stringify(['화면 검토 끝', '앱 확인']), 'merge moved the edited line out of place: ' + JSON.stringify(fx.srv[fx.today]));
    type(c, 0, '화면 검토 끝나면 확인'); await sleep(3000);   // keep typing in the merged line: no second copy
    ok(bodies().filter((b) => b.startsWith('화면 검토')).length === 1 && bodies().includes('화면 검토 끝나면 확인'), 'typing on after a merge left a duplicate line: ' + JSON.stringify(bodies()));
    type(c, 0, '화면 검토 끝'); await sleep(3000);
    type(c, 1, '앱 확인 끝');   // the focused editor still does not show the merged line; its next save must not drop it
    await sleep(3000);
    ok(bodies().includes('다른 곳에서 적은 줄') && bodies().includes('앱 확인 끝') && !bodies().includes('앱 확인'), 'next save from the still-focused editor dropped the merged line: ' + JSON.stringify(bodies()));
    ok(fx.stale >= 1, 'server conflict check was never used');
    ok((window.toasts || []).filter((m) => m.includes('합쳐')).length === 1, 'merge notice should be shown once per day: ' + JSON.stringify(window.toasts));
    document.activeElement.blur();
    await sleep(25000);
    const n = posts().length;
    ok(texts(c).includes('다른 곳에서 적은 줄'), 'editor did not show the merged line after leaving it: ' + JSON.stringify(texts(c)));
    type(c, texts(c).indexOf('화면 검토 끝'), '화면 검토 완료'); await sleep(3000);
    ok(bodies().includes('다른 곳에서 적은 줄') && bodies().includes('화면 검토 완료') && posts().length === n + 1, 'save after the editor caught up should go through once: ' + JSON.stringify({ bodies: bodies(), posts: posts().length - n }));
  },
  // F: a done mark set while another place wrote the day is not lost in the merge.
  async 'F stale screen keeps done marks'(ok) {
    const c = pane('c1'); await open(AgileA, c, 'scrum', 'd=' + fx.today);
    if (!(await until(() => texts(c).length >= 2, 3000))) throw new Error('scrum editor did not mount');
    fx.srv[fx.previous].push({ id: 51, body: '다른 곳에서 어제에 더한 줄' });
    const cb = c.querySelector('.aj-review .aj-cb');
    if (!cb) throw new Error('no done control on the previous day');
    cb.click();
    await sleep(3000);
    const line = fx.srv[fx.previous].find((l) => l.body === '어제 한 일');
    ok(fx.stale >= 1 && !!line && line.done === true, 'done mark lost in the merge: ' + JSON.stringify(fx.srv[fx.previous]));
    ok(fx.srv[fx.previous].some((l) => l.body === '다른 곳에서 어제에 더한 줄'), 'merged save dropped the line added elsewhere: ' + JSON.stringify(fx.srv[fx.previous]));
  },
  // F: after a merge, keep writing in the same (still focused) editor with pauses between saves, delete a line, then leave.
  //  Each half-written save must not stay behind as its own line, and lines added elsewhere (before or after the merge) stay once.
  async 'F keep writing after a merge (new line)'(ok) {
    const c = pane('c1'); await open(AgileA, c, 'scrum', 'd=' + fx.today);
    if (!(await until(() => texts(c).length >= 2, 3000))) throw new Error('scrum editor did not mount');
    newRow(c, 1);
    if (texts(c).length !== 3) throw new Error('could not open a new line: ' + JSON.stringify(texts(c)));
    fx.srv[fx.today].push({ id: 50, body: '다른 곳에서 적은 줄' });   // written elsewhere before the first save goes out
    type(c, 2, '새 줄 초'); await sleep(1500);
    ok(fx.stale >= 1, 'first save did not hit the conflict check');
    type(c, 2, '새 줄 초안을'); await sleep(1500);
    fx.srv[fx.today].push({ id: 52, body: '합친 뒤 다른 곳에서 더한 줄' });   // written elsewhere after the merge
    type(c, 2, '새 줄 초안을 다 썼'); await sleep(1500);
    const ta = type(c, 2, '새 줄 초안을 다 썼다'); await sleep(1500);
    ok(document.activeElement === ta && ta.value === '새 줄 초안을 다 썼다' && ta.selectionStart === ta.value.length, 'saving moved focus or cursor of the line being written');
    removeRow(c, 1); await sleep(1500);   // delete «앱 확인»
    document.activeElement.blur();
    await sleep(25000);
    const b = fx.srv[fx.today].map((l) => l.body), n = (t) => b.filter((x) => x === t).length;
    ok(n('새 줄 초안을 다 썼다') === 1 && n('다른 곳에서 적은 줄') === 1 && n('합친 뒤 다른 곳에서 더한 줄') === 1 && n('화면 검토') === 1, 'final lines are not each kept once: ' + JSON.stringify(b));
    ok(!b.some((x) => x !== '새 줄 초안을 다 썼다' && x.startsWith('새 줄 초')), 'half-written saves stayed as lines: ' + JSON.stringify(b));
    ok(!b.includes('앱 확인'), 'deleted line came back: ' + JSON.stringify(b));
    ok(JSON.stringify(texts(c)) === JSON.stringify(b), 'editor does not show the server lines after leaving it: ' + JSON.stringify({ editor: texts(c), server: b }));
  },
  async 'F keep writing after a merge (existing line)'(ok) {
    const c = pane('c1'); await open(AgileA, c, 'scrum', 'd=' + fx.today);
    if (!(await until(() => texts(c).length >= 2, 3000))) throw new Error('scrum editor did not mount');
    fx.srv[fx.today].push({ id: 50, body: '다른 곳에서 적은 줄' });
    type(c, 0, '화면 검토 시'); await sleep(1500);
    ok(fx.stale >= 1, 'first save did not hit the conflict check');
    type(c, 0, '화면 검토 시작'); await sleep(1500);
    fx.srv[fx.today].push({ id: 52, body: '합친 뒤 다른 곳에서 더한 줄' });
    type(c, 0, '화면 검토 시작하고'); await sleep(1500);
    const ta = type(c, 0, '화면 검토 시작하고 끝냄'); await sleep(1500);
    ok(document.activeElement === ta && ta.value === '화면 검토 시작하고 끝냄' && ta.selectionStart === ta.value.length, 'saving moved focus or cursor of the line being written');
    removeRow(c, 1); await sleep(1500);   // delete «앱 확인»
    document.activeElement.blur();
    await sleep(25000);
    const b = fx.srv[fx.today].map((l) => l.body), n = (t) => b.filter((x) => x === t).length;
    ok(n('화면 검토 시작하고 끝냄') === 1 && n('다른 곳에서 적은 줄') === 1 && n('합친 뒤 다른 곳에서 더한 줄') === 1, 'final lines are not each kept once: ' + JSON.stringify(b));
    ok(!b.some((x) => x !== '화면 검토 시작하고 끝냄' && x.startsWith('화면 검토')), 'half-written saves stayed as lines: ' + JSON.stringify(b));
    ok(!b.includes('앱 확인'), 'deleted line came back: ' + JSON.stringify(b));
    ok(fx.srv[fx.today][0] && fx.srv[fx.today][0].id === 2, 'edited line lost its place or id: ' + JSON.stringify(fx.srv[fx.today]));
    ok(JSON.stringify(texts(c)) === JSON.stringify(b), 'editor does not show the server lines after leaving it: ' + JSON.stringify({ editor: texts(c), server: b }));
  },
  // F: a merged save that the server rejects is retried from my own text, not from the merged one — a line deleted elsewhere meanwhile stays deleted.
  async 'F rejected merged save'(ok) {
    const c = pane('c1'); await open(AgileA, c, 'scrum', 'd=' + fx.today);
    if (!(await until(() => texts(c).length >= 2, 3000))) throw new Error('scrum editor did not mount');
    let rejected = 0;
    fx.hook = (call) => {
      if (rejected || call.method !== 'POST' || !call.body || !(call.body.plan || []).some((l) => l.body === '다른 곳에서 적은 줄')) return undefined;
      rejected = 1;
      fx.srv[fx.today] = fx.srv[fx.today].filter((l) => l.id !== 50);   // deleted elsewhere meanwhile
      const e = new Error('거절'); e.status = 400; e.body = { code: 'invalid' }; return Promise.reject(e);
    };
    fx.srv[fx.today].push({ id: 50, body: '다른 곳에서 적은 줄' });
    type(c, 0, '화면 검토 끝'); await sleep(20000);
    const b = fx.srv[fx.today].map((l) => l.body);
    ok(rejected === 1, 'merged save was never sent');
    ok(b.includes('화면 검토 끝') && !b.includes('다른 곳에서 적은 줄'), 'line deleted elsewhere came back after a rejected merged save: ' + JSON.stringify(b));
  },
  // F on a day that had no entry when the screen read it (REST drops an empty base, so the client must send a real marker).
  async 'F stale new day'(ok) {
    delete fx.srv[fx.today];
    const c = pane('c1'); await open(AgileA, c, 'scrum', 'd=' + fx.today);
    await sleep(800);
    const ta = c.querySelector('.aj-today textarea'); if (!ta) throw new Error('no editor for an empty day');
    fx.srv[fx.today] = [{ id: 70, body: '세션이 먼저 적은 줄' }];
    type(c, 0, '화면에서 적은 줄'); await sleep(3000);
    const bodies = (fx.srv[fx.today] || []).map((l) => l.body);
    ok(bodies.includes('세션이 먼저 적은 줄') && bodies.includes('화면에서 적은 줄'), 'first save of an empty day wiped what was written elsewhere: ' + JSON.stringify(bodies));
  },
  // A newer edit typed while the same-key retry is in flight is not overwritten by the older one.
  async 'A newer edit during retry'(ok) {
    const c = pane('c1'); await open(AgileA, c, 'scrum', 'd=' + fx.today);
    if (!(await until(() => texts(c).length >= 2, 3000))) throw new Error('scrum editor did not mount');
    let n = 0;
    fx.hook = (call) => { if (call.method !== 'POST') return undefined; n++; if (n === 1) return Promise.reject(new Error('offline')); if (n === 2) return sleep(1500).then(() => fx.serve(call.url, { method: 'POST', body: JSON.stringify(call.body) })); return undefined; };
    type(c, 0, '첫째 고침'); await sleep(1000);
    type(c, 0, '둘째 고침'); await sleep(700);   // goes to later while the retry waits
    await until(() => posts().length >= 2, 10000);
    type(c, 0, '셋째 고침'); await sleep(8000);   // typed while the retry is in flight
    const bodies = fx.srv[fx.today].map((l) => l.body);
    ok(bodies.includes('셋째 고침') && !bodies.includes('둘째 고침'), 'newest edit lost after a retry: ' + JSON.stringify(bodies));
  },
  // A: an edit held back during a same-key retry is not left behind when that retry is rejected — it must not come back over a newer edit.
  async 'A held edit after a rejected retry'(ok) {
    const c = pane('c1'); await open(AgileA, c, 'scrum', 'd=' + fx.today);
    if (!(await until(() => texts(c).length >= 2, 3000))) throw new Error('scrum editor did not mount');
    let n = 0;
    fx.hook = (call) => {
      if (call.method !== 'POST') return undefined;
      n++;
      if (n === 1) return Promise.reject(new Error('offline'));   // unsure: retried with the same key
      if (n === 2) { const e = new Error('거절'); e.status = 400; e.body = { code: 'invalid' }; return Promise.reject(e); }   // the retry is rejected (nothing written)
      return undefined;
    };
    type(c, 0, '첫째 고침'); await sleep(1000);
    type(c, 0, '둘째 고침');   // held back while the same-key retry goes out
    await until(() => posts().length >= 2, 10000); await sleep(300);
    type(c, 0, '셋째 고침'); await sleep(20000);
    const bodies = fx.srv[fx.today].map((l) => l.body);
    ok(bodies.includes('셋째 고침') && !bodies.includes('둘째 고침') && !bodies.includes('첫째 고침'), 'older held edit overwrote the newest one: ' + JSON.stringify(bodies));
    document.activeElement.blur(); await sleep(25000);
    ok(texts(c)[0] === '셋째 고침', 'editor does not show the newest edit: ' + JSON.stringify(texts(c)));
  },
  // A: the same, when the retry hits a conflict and the day cannot be read again to merge.
  async 'A held edit after a failed merge read'(ok) {
    const c = pane('c1'); await open(AgileA, c, 'scrum', 'd=' + fx.today);
    if (!(await until(() => texts(c).length >= 2, 3000))) throw new Error('scrum editor did not mount');
    let n = 0, failRead = 0;
    fx.hook = (call) => {
      if (call.method === 'GET' && call.url.includes('/record/scrum') && failRead) { failRead = 0; return Promise.reject(new Error('network down')); }
      if (call.method !== 'POST') return undefined;
      n++;
      if (n === 1) return Promise.reject(new Error('offline'));
      if (n === 2) { failRead = 1; const e = new Error('stale'); e.status = 409; e.body = { code: 'stale', updated_at: null }; return Promise.reject(e); }
      return undefined;
    };
    type(c, 0, '첫째 고침'); await sleep(1000);
    type(c, 0, '둘째 고침');
    await until(() => posts().length >= 2 && !failRead, 10000); await sleep(300);
    type(c, 0, '셋째 고침'); await sleep(20000);
    const bodies = fx.srv[fx.today].map((l) => l.body);
    ok(bodies.includes('셋째 고침') && !bodies.includes('둘째 고침') && !bodies.includes('첫째 고침'), 'older held edit overwrote the newest one: ' + JSON.stringify(bodies));
    document.activeElement.blur(); await sleep(25000);
    ok(texts(c)[0] === '셋째 고침', 'editor does not show the newest edit: ' + JSON.stringify(texts(c)));
  },
  // A on an old server: the plain resend after unknown_input carries the held edit too, not the older text first.
  async 'A held edit on an old server'(ok) {
    fx.oldServer = true;
    const c = pane('c1'); await open(AgileA, c, 'scrum', 'd=' + fx.today);
    if (!(await until(() => texts(c).length >= 2, 3000))) throw new Error('scrum editor did not mount');
    let n = 0;
    fx.hook = (call) => (call.method === 'POST' && ++n === 1 ? Promise.reject(new Error('offline')) : undefined);
    type(c, 0, '첫째 고침'); await sleep(1000);
    type(c, 0, '둘째 고침'); await sleep(10000);
    const p = posts(), plain = p.filter((x) => x.body.base_updated_at === undefined);
    ok(plain.length >= 1 && JSON.stringify(plain[0].body).includes('둘째 고침'), 'resend after unknown_input left the held edit behind: ' + JSON.stringify(plain.map((x) => x.body.plan)));
    ok(fx.srv[fx.today].some((l) => l.body === '둘째 고침') && !fx.srv[fx.today].some((l) => l.body === '첫째 고침'), 'newest edit not saved: ' + JSON.stringify(fx.srv[fx.today]));
  },
  // F against a server that does not know base_updated_at yet: saves still go through (as before).
  async 'F old server'(ok) {
    fx.oldServer = true;
    const c = pane('c1'); await open(AgileA, c, 'scrum', 'd=' + fx.today);
    if (!(await until(() => texts(c).length >= 2, 3000))) throw new Error('scrum editor did not mount');
    type(c, 0, '화면 검토 끝'); await sleep(3000);
    ok(fx.srv[fx.today].some((l) => l.body === '화면 검토 끝'), 'save never landed on an old server: ' + JSON.stringify(fx.srv[fx.today]));
    const n = posts().length; await sleep(20000);
    ok(posts().length === n, 'saves kept repeating on an old server: ' + (posts().length - n));
    type(c, 1, '앱 확인 끝'); await sleep(3000);
    ok(fx.srv[fx.today].some((l) => l.body === '앱 확인 끝') && !posts()[posts().length - 1].body.base_updated_at, 'later saves should skip the check on an old server');
  },
};

const only = process.env.ONLY;
let failed = 0;
for (const [name, fn] of Object.entries(SCENARIOS)) {
  if (only && !name.startsWith(only)) continue;
  const html = `<style>html,body{margin:0}.pane{width:420px;height:600px}${css}</style><pre id="out">PENDING</pre><script>
    (${setup})();${bundles.A}\n${bundles.B}
    const NEVER=${NEVER};
    const run=async()=>{const failures=[];const ok=(v,m)=>{if(!v)failures.push(m)};await (${fn.toString().replace(/^async '[^']*'/, 'async function')})(ok);return {failures,dupMain:document.querySelectorAll('#aj-main').length};};
    (${pageFocus})(${JSON.stringify(BREATHE_URL)}).then(run).then(r=>{document.querySelector('#out').textContent=JSON.stringify(r);document.body.append('ENDRESULT')},e=>{document.querySelector('#out').textContent=JSON.stringify({error:String(e&&e.stack||e)});document.body.append('ENDRESULT')});</script>`;
  const dom = await dumpDom(chrome, { html, marker: 'ENDRESULT', prefix: 'agile-live-', virtualTimeBudget: 400000, timeoutMs: 120000 });
  const parsed = readOut(dom);
  let result; try { result = parsed.text || JSON.parse(parsed.out); } catch (e) { result = { error: 'unreadable: ' + String(parsed.out).slice(0, 300) }; }
  const bad = !result || result.error || (result.failures && result.failures.length);
  if (bad) { failed++; console.log(`FAIL ${name}: ${JSON.stringify(result)}`); } else console.log(`PASS ${name}${result.dupMain > 1 ? ` (#aj-main x${result.dupMain})` : ''}`);
}
assert.equal(failed, 0, `${failed} agile live refresh scenario(s) failed`);
