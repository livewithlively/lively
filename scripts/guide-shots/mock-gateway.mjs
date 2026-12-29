// 사용 가이드 촬영용 가짜 게이트웨이.
//  실제 화면 코드(public/ 의 빌드 결과)를 그대로 띄우고, 서버 응답만 예시 데이터(world.mjs)로 준다.
//  화면이 바뀌어도 사진과 영상은 이 도구로 다시 찍으면 지금 화면이 된다. 실제 워크스페이스의 자료는 한 글자도 쓰지 않는다.
//
//   node scripts/build-web.mjs                       # 화면 빌드(public/app)
//   cd scripts/guide-shots && npm install
//   node mock-gateway.mjs --port 4400                # http://127.0.0.1:4400/ui/
//   node mock-gateway.mjs --port 4400 --passthru     # (만들 때만) 아직 흉내 내지 않은 GET 을 진짜 게이트웨이로 넘긴다
//
//  응답은 fixtures/*.mjs 가 낸다. 파일마다 `export default function routes(world)` 가 [방식, 경로, 처리기] 의 배열을 돌려준다.
//   · 경로는 글자(완전 일치) 또는 정규식. 물음표 뒤(쿼리)는 떼고 맞춘다.
//   · 처리기 (req, m) => 값. 값이 객체나 배열이면 200 JSON 으로 낸다. { __status, __body, __type } 이면 그대로 낸다. undefined 면 다음 처리기로 넘긴다.
//   · req = { method, path, query(URLSearchParams), body(JSON 이면 풀어서) }
//  터미널 화면(세션의 기본 화면)은 웹소켓으로 글자를 받는다. fixtures 파일이 `export function term(world)` 로
//   { 세션 id: 처음 화면에 쓸 글자(ANSI) } 를 내면 그 세션에 붙는 화면에 그대로 흘려보낸다.
//   찍는 동안 글자를 더 보내려면 POST /__term/<세션 id> 에 { text } 를 보낸다(붙어 있는 화면에 바로 쓰이고, 다시 붙어도 남는다).
//   POST /__term/<세션 id> 에 { reset: true } 를 보내면 처음 화면으로 돌아간다.
//  아무 처리기도 받지 않은 요청: GET 은 {} · 그 밖은 { ok: true } 를 준다(--passthru 면 GET 만 진짜 게이트웨이로). 받지 못한 경로는 끝날 때와 /__unmocked 에서 볼 수 있다.
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import https from 'node:https';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { world } from './world.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const PUB = path.join(root, 'public');
const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf('--' + name); return i < 0 ? dflt : (args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : true); };
const PORT = Number(opt('port', 4400));
const PASSTHRU = !!opt('passthru', false);
const QUIET = !!opt('quiet', false);

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.mjs': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2', '.mp4': 'video/mp4', '.ico': 'image/x-icon', '.map': 'application/json' };

/** 제품과 같은 글자로 찍는다. 이 컴퓨터에 Pretendard 가 없어도 같은 사진이 나오게 웹폰트로 건다. */
const FONT = [path.join(here, 'node_modules/pretendard/dist/web/variable/woff2/PretendardVariable.woff2')].find(existsSync) || '';
const HEAD_INJECT = `<script>try{localStorage.setItem('lively_ui_token','guide-shots')}catch(e){}</script>`
  + (FONT ? `<style>@font-face{font-family:"Pretendard";font-weight:45 920;font-display:block;src:url("/__font/pretendard.woff2") format("woff2-variations")}</style>` : '');

// ── 처리기 모으기 ──
const routes = [];
const termFirst = new Map();   // 세션 id → 처음 화면
const termNow = new Map();     // 세션 id → 지금까지 쓴 글자
const termSocks = new Map();   // 세션 id → 붙어 있는 소켓들
for (const f of readdirSync(path.join(here, 'fixtures')).filter((n) => n.endsWith('.mjs')).sort()) {
  //  파일 하나가 깨져도 나머지는 선다(여럿이 동시에 고치는 동안 서로를 막지 않게).
  try {
    const mod = await import(pathToFileURL(path.join(here, 'fixtures', f)).href);
    for (const r of mod.default(world)) routes.push({ method: r[0], path: r[1], fn: r[2], file: f });
    if (typeof mod.term === 'function') for (const [id, text] of Object.entries(mod.term(world) || {})) { termFirst.set(id, String(text)); termNow.set(id, String(text)); }
  } catch (e) { console.error('[mock] ' + f + ' 를 읽지 못했습니다:', e?.message || e); }
}
const unmocked = new Map();

function send(res, status, body, type = 'application/json; charset=utf-8', extra = {}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'Content-Length': buf.length, ...extra }).end(buf);
}

function serveStatic(req, res, rel) {
  const full = path.resolve(PUB, rel || 'index.html');
  if (!full.startsWith(PUB + path.sep) || !existsSync(full) || !statSync(full).isFile()) return send(res, 404, 'not found', 'text/plain');
  let body = readFileSync(full);
  const ext = path.extname(full);
  if (ext === '.html') body = Buffer.from(String(body).replace('<head>', '<head>' + HEAD_INJECT));
  if (req.headers.range && ext === '.mp4') {
    const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range); const s = Number(m[1]), e = m[2] ? Number(m[2]) : body.length - 1;
    res.writeHead(206, { 'Content-Type': 'video/mp4', 'Content-Range': `bytes ${s}-${e}/${body.length}`, 'Accept-Ranges': 'bytes', 'Content-Length': e - s + 1 }).end(body.subarray(s, e + 1));
    return;
  }
  send(res, 200, body, TYPES[ext] || 'application/octet-stream');
}

function passthru(req, res, raw) {
  const gw = new URL(process.env.LIVELY_GATEWAY_URL || '');
  const headers = { accept: 'application/json', host: gw.host, authorization: 'Bearer ' + (process.env.LIVELY_TOKEN || '') };
  const p = https.request({ host: gw.hostname, port: 443, path: req.url, method: 'GET', headers }, (r) => { res.writeHead(r.statusCode || 502, { 'Content-Type': r.headers['content-type'] || 'application/json' }); r.pipe(res); });
  p.on('error', () => send(res, 502, {}));
  p.end(raw);
}

const server = createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const p = u.pathname;
  if (p === '/') { res.writeHead(302, { Location: '/ui/' }).end(); return; }
  if (p === '/__font/pretendard.woff2' && FONT) return send(res, 200, readFileSync(FONT), 'font/woff2', { 'Cache-Control': 'max-age=86400' });
  if (p === '/__unmocked') return send(res, 200, [...unmocked.entries()].map(([k, n]) => ({ path: k, n })));
  if (p.startsWith('/__term/') && req.method === 'POST') {
    const id = decodeURIComponent(p.slice('/__term/'.length));
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { /* 빈 몸 */ }
      if (body.reset) { termNow.set(id, termFirst.get(id) || ''); for (const sk of termSocks.get(id) || []) wsSend(sk, '\x1b[H\x1b[2J\x1b[3J' + (termFirst.get(id) || '')); }
      if (typeof body.text === 'string') { termNow.set(id, (termNow.get(id) || '') + body.text); for (const sk of termSocks.get(id) || []) wsSend(sk, body.text); }
      send(res, 200, { ok: true, viewers: (termSocks.get(id) || new Set()).size });
    });
    return;
  }
  if (p === '/ui' || p.startsWith('/ui/')) return serveStatic(req, res, decodeURIComponent(p.replace(/^\/ui\/?/, '')));
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', async () => {
    const raw = Buffer.concat(chunks);
    let body = null;
    try { body = raw.length ? JSON.parse(raw.toString('utf8')) : null; } catch { body = raw; }
    const rq = { method: req.method, path: p, query: u.searchParams, body, headers: req.headers };
    for (const r of routes) {
      if (r.method !== req.method && r.method !== '*') continue;
      const m = typeof r.path === 'string' ? (r.path === p ? [p] : null) : r.path.exec(p);
      if (!m) continue;
      let out;
      try { out = await r.fn(rq, m, res); } catch (e) { console.error('[mock] 처리기 오류', r.file, p, e); return send(res, 500, { error: String(e?.message || e) }); }
      if (out === undefined) continue;
      if (out === null) return;   // 처리기가 응답을 직접 썼다(스트림 등)
      if (out && typeof out === 'object' && '__status' in out) return send(res, out.__status, out.__body ?? {}, out.__type);
      return send(res, 200, out);
    }
    const key = req.method + ' ' + p;
    unmocked.set(key, (unmocked.get(key) || 0) + 1);
    if (!QUIET && unmocked.get(key) === 1) console.log('[mock] 받지 못한 요청 ' + key + (PASSTHRU && req.method === 'GET' ? ' (진짜 게이트웨이로 넘김)' : ''));
    if (PASSTHRU && req.method === 'GET') return passthru(req, res, raw);
    //  이벤트 스트림을 기다리는 요청은 열어 둔다(닫으면 화면이 계속 다시 붙는다).
    if (String(req.headers.accept || '').includes('text/event-stream')) { res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' }); res.write(': ok\n\n'); return; }
    send(res, 200, req.method === 'GET' ? {} : { ok: true });
  });
});
// ── 터미널 웹소켓 ──
//  화면(web/standalone/terminal.ts)은 받은 바이트를 그대로 터미널에 쓴다(tmux 제어 도입자가 없으면 날것으로 읽는다).
//  화면이 보내는 것(크기, 키 입력)은 읽지 않는다. 닫힘만 알아챈다.
function wsSend(socket, text) {
  const data = Buffer.from(text, 'utf8');
  const head = data.length < 126 ? Buffer.from([0x82, data.length]) : data.length < 65536 ? Buffer.from([0x82, 126, data.length >> 8, data.length & 255]) : Buffer.concat([Buffer.from([0x82, 127]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(data.length)); return b; })()]);
  try { socket.write(Buffer.concat([head, data])); } catch { /* 닫힌 소켓 */ }
}
server.on('upgrade', (req, socket) => {
  const u = new URL(req.url, 'http://x');
  const key = req.headers['sec-websocket-key'];
  if (!u.pathname.endsWith('/terminal/ws') || !key) { socket.destroy(); return; }
  const id = u.searchParams.get('session') || '';
  const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  if (!termSocks.has(id)) termSocks.set(id, new Set());
  termSocks.get(id).add(socket);
  const drop = () => termSocks.get(id)?.delete(socket);
  socket.on('close', drop); socket.on('error', drop);
  socket.on('data', (buf) => { if ((buf[0] & 0x0f) === 0x8) { try { socket.end(Buffer.from([0x88, 0])); } catch { /* 이미 닫힘 */ } drop(); } });
  //  화면이 크기를 맞춘 뒤에 쓰도록 조금 늦게 보낸다.
  setTimeout(() => wsSend(socket, termNow.get(id) || ''), 350);
});
server.listen(PORT, '127.0.0.1', () => console.log(`[mock] http://127.0.0.1:${PORT}/ui/  처리기 ${routes.length}개` + (PASSTHRU ? ' · 넘기기 켬' : '')));
