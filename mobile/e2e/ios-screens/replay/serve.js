// 녹화한 답을 돌려주는 시험 서버(#6915). node serve.js  (PORT · CERT · KEY · PUB=<public 폴더> · WSMOD=<ws 모듈>)
const fs = require('fs'), path = require('path'), https = require('https'), http = require('http'), zlib = require('zlib');
const HERE = __dirname, PUB = process.env.PUB, PORT = +(process.env.PORT || 8443), HOST = process.env.WS_HOST || 'demo.lively.test';
const fx = require(path.join(HERE, 'fixture.js'));
const pack = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(HERE, 'rec.json.gz'))));   // { t, scenes:{id:{t,mode,map}}, blobs:{hash:text} }
const wrapCjs = (n) => fs.readFileSync(path.join(HERE, n), 'utf8');
const SCN = `(()=>{const m={};const req=(n)=>m[n];const def=(n,f)=>{const mod={exports:{}};f(mod.exports,mod,req);m[n]=mod.exports};const Buffer={alloc:(n,c)=>new Uint8Array(n).fill(c.charCodeAt(0))};req.main=null;const require=req;
def('./helpers.js',(exports,module,require)=>{${wrapCjs('helpers.js')}});def('./scenes.js',(exports,module,require)=>{${wrapCjs('scenes.js')}});window.__scenes=m['./scenes.js'].scenes})();`;
const { scenes } = require(path.join(HERE, 'scenes.js'));
const DRV = fs.readFileSync(path.join(HERE, 'driver.js'), 'utf8');
let cur = { n: 0, id: null }, waiters = [], done = {}, misses = {}, ask = null;
const T = { '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.html': 'text/html; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.json': 'application/json', '.ico': 'image/x-icon', '.webp': 'image/webp', '.wasm': 'application/wasm', '.map': 'application/json' };
const byMode = {}; for (const [id, s] of Object.entries(pack.scenes)) for (const [k, v] of Object.entries(s.map)) { const m = byMode[s.mode] ||= {}; m[k] ||= v; (m['~' + k.split('?')[0]] ||= v); }
const find = (method, url) => { const s = pack.scenes[cur.id] || pack.scenes.home, k = method + ' ' + url, bare = k.split('?')[0]; if (s.map[k]) return s.map[k]; const same = Object.keys(s.map).find((x) => x.split('?')[0] === bare); if (same && method === 'GET') return s.map[same]; const m = byMode[s.mode] || {}; return m[k] || (s.mode === 'signedOut' ? null : m['~' + bare] || byMode.normal[k] || byMode.normal['~' + bare]) || null; };
const boot = () => { const s = scenes.find((x) => x.id === cur.id) || {}, rec = pack.scenes[cur.id] || pack.scenes.home; const SC = { n: cur.n, id: cur.id, theme: s.theme || 'light', now: rec.t + 20000 };
  return `<script>(()=>{const SC=${JSON.stringify(SC)};const top=window.top===window;if(top){window.__SC=SC;try{if(localStorage.getItem('__n')!==String(SC.n)){localStorage.clear();sessionStorage.clear();localStorage.setItem('__n',String(SC.n));localStorage.setItem('lv:theme',SC.theme)}}catch{}}
let o;try{o=top?(window.__CLK=Date.now()-SC.now):window.top.__CLK}catch{o=Date.now()-SC.now}const R=Date;const F=function(...a){return new.target?(a.length?new R(...a):new R(R.now()-o)):new R(R.now()-o).toString()};F.prototype=R.prototype;F.now=()=>R.now()-o;F.parse=R.parse;F.UTC=R.UTC;window.Date=F;})()</script>` + (0 ? '' : `<script>if(window.top===window){${'const d=document;for(const s of ["/__ctl/scenes.js","/__ctl/driver.js"])d.write("<script src="+s+"><\\/script>")'}}</script>`); };
const send = (res, code, type, body, extra) => { res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', ...extra }); res.end(body); };
const html = (res, body) => { const s = String(body); const i = s.search(/<head[^>]*>/i); const at = i < 0 ? 0 : i + s.match(/<head[^>]*>/i)[0].length; send(res, 200, 'text/html; charset=utf-8', s.slice(0, at) + boot() + s.slice(at)); };
const flush = (j) => { const w = waiters; waiters = []; for (const f of w) f(j); };
const body = (req) => new Promise((r) => { const b = []; req.on('data', (d) => b.push(d)); req.on('end', () => r(Buffer.concat(b).toString())); });
const on = async (req, res) => { const u = new URL(req.url, 'https://x'), p = u.pathname;
  if (p === '/__ctl/scenes.js') return send(res, 200, T['.js'], SCN);
  if (p === '/__ctl/driver.js') return send(res, 200, T['.js'], DRV);
  if (p === '/__ctl/list') return send(res, 200, T['.json'], JSON.stringify(scenes.map((s) => ({ id: s.id, title: s.title, term: !!s.term, theme: s.theme || 'light', route: s.route, menu: s.menu || null }))));
  if (p === '/__ctl/scene') { const s = scenes.find((x) => x.id === u.searchParams.get('id')); if (!s) return send(res, 404, 'text/plain', 'no scene'); cur = { n: cur.n + 1, id: s.id }; flush({ url: '/ui/' + (s.route.startsWith('?') ? s.route : s.route) }); return send(res, 200, T['.json'], JSON.stringify(cur)); }
  if (p === '/__ctl/report') { ask = u.searchParams.get('phase'); flush({ report: ask }); return send(res, 200, T['.json'], '{}'); }
  if (p === '/__ctl/next') { if (+u.searchParams.get('n') !== cur.n && cur.id) { const s = scenes.find((x) => x.id === cur.id); return send(res, 200, T['.json'], JSON.stringify({ url: '/ui/' + s.route })); } const f = (j) => { clearTimeout(t); try { send(res, 200, T['.json'], JSON.stringify(j)); } catch { /* 끊겼다 */ } }; const t = setTimeout(() => { waiters = waiters.filter((x) => x !== f); send(res, 204, 'text/plain', ''); }, 20000); waiters.push(f); req.on('close', () => { clearTimeout(t); waiters = waiters.filter((x) => x !== f); }); return; }
  if (p === '/__ctl/done') { const j = JSON.parse(await body(req)); done[j.n + ':' + j.phase] = j; if (process.env.DUMP) { fs.mkdirSync(process.env.DUMP, { recursive: true }); fs.writeFileSync(path.join(process.env.DUMP, `${process.env.KIND || 'k'}-${j.id}${j.phase === 'done' ? '' : '-' + j.phase}.json`), JSON.stringify({ ...j, unserved: misses[cur.n] || [] })); } return send(res, 200, T['.json'], '{}'); }
  if (p === '/__ctl/state') { const j = done[u.searchParams.get('n') + ':' + (u.searchParams.get('phase') || 'done')]; return send(res, 200, T['.json'], JSON.stringify(j ? { done: true, fail: j.fail || null, miss: j.miss, w: j.w, h: j.h } : { done: false })); }
  if (p === '/' || /^\/ws\/[^/]+\/enter$/.test(p)) return send(res, 302, 'text/plain', '', { location: `${process.env.PLAIN ? 'http' : 'https'}://${HOST}:${PORT}/ui/` });
  if (req.method !== 'GET') await body(req);
  const hit = find(req.method, req.url);
  if (p.startsWith('/ui/') && !p.includes('/api/')) { const f = path.join(PUB, path.normalize(p.slice(3))); const doc = p === '/ui/' || p.endsWith('.html');
    if (p === '/ui/' && u.searchParams.has('share')) return html(res, fs.readFileSync(path.join(PUB, 'app/share/index.html')));   // 스타일 파일 이름에 해시가 붙는다 — 녹화본이 아니라 지금 지은 문서를 준다
    if (doc && hit) return html(res, pack.blobs[hit.b]);
    if (f.startsWith(PUB) && fs.existsSync(f) && fs.statSync(f).isFile()) { const e = path.extname(f); if (e === '.html') return html(res, fs.readFileSync(f)); return send(res, 200, T[e] || 'application/octet-stream', fs.readFileSync(f)); } }
  if (hit) { if (hit.l) return send(res, hit.s, 'text/plain', '', { location: hit.l }); return send(res, hit.s, hit.t || T['.json'], hit.bin ? Buffer.from(pack.blobs[hit.b], 'base64') : pack.blobs[hit.b]); }
  (misses[cur.n] ||= []).push(req.method + ' ' + req.url.slice(0, 160));
  if (req.method !== 'GET') return send(res, 200, T['.json'], '{"ok":true}');
  return send(res, 404, T['.json'], '{"error":"not_found"}'); };
const h = (q, s) => on(q, s).catch((e) => { try { send(s, 500, 'text/plain', String(e)); } catch { /* 끝났다 */ } });
const server = process.env.PLAIN ? http.createServer(h) : https.createServer({ cert: fs.readFileSync(process.env.CERT), key: fs.readFileSync(process.env.KEY) }, h);
const { WebSocketServer } = require(process.env.WSMOD || 'ws'); const wss = new WebSocketServer({ server });
wss.on('connection', (ws, req) => { const id = (req.url.match(/session=([^&]+)/) || [])[1] || 'review-1'; let c = 46, r = 30, t; const paint = () => { try { ws.send(Buffer.from(fx.screen(id, c, r))); } catch { /* 닫혔다 */ } }; t = setTimeout(paint, 60);
  ws.on('message', (m) => { try { const j = JSON.parse(String(m)), C = j.cols || j.c, Q = j.rows || j.r; if (C && Q) { c = C; r = Q; clearTimeout(t); t = setTimeout(paint, 80); } } catch { /* 글자 입력 */ } }); });
server.listen(PORT, process.env.BIND || '127.0.0.1', () => console.log('listening', PORT));
