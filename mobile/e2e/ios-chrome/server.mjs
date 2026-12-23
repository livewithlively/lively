// #6761 전후 촬영용 — 빌드된 public/ 을 /ui/ 로 내고 API 는 지어낸 자료로 답한다. 실제 워크스페이스 · 사람 정보는 없다.
//  node server.mjs <public 폴더> <포트>
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, normalize, extname } from 'node:path';
const [root, port] = [process.argv[2], +process.argv[3]];
const T = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.ttf': 'font/ttf' };
const now = Date.now();
const me = { userId: 'review-8', display_name: '원준', displayName: '원준', nickname: '원준', use_nickname: false, email: 'review@example.test', org_name: process.env.LONG ? '이름이 아주 긴 워크스페이스 이름이 아주 긴' : 'Lively', avatar: null, avatar_char: null, avatar_color: null, share_guide_seen_at: '2026-01-01', scopes: ['memory', 'admin'], role: 'owner', ui_mode: 'v2', workspace: { kind: 'team', name: process.env.LONG ? '이름이 아주 긴 워크스페이스 이름이 아주 긴' : 'Lively' }, workspace_registry: { active: true, name: process.env.LONG ? '이름이 아주 긴 워크스페이스 이름이 아주 긴' : 'Lively', kind: 'team', slug: 'lively', current: 'lively' }, onboarded: true, liv_onboarded: true };
const ws = (slug, name, kind, color, cur) => ({ id: slug, slug, name, display_name: name, kind, kind_effective: kind, role: 'owner', color, icon_color: color, avatar_color: color, is_current: !!cur, active: !!cur, face: { color }, tenant_state: 'active', member_count: 3 });
const spaces = [ws('lively', process.env.LONG ? '이름이 아주 긴 워크스페이스 이름이 아주 긴' : 'Lively', 'team', '#D6287B', true), ws('design', '디자인 검토', 'team', '#2F6FEB'), ws('mine', '내 워크스페이스', 'personal', '#16243B'), ws('study', '시험 공부', 'personal', '#16A34A')];
const sess = ['로그인 화면 점검', '주간 정리 초안', '아이콘 비교 자료'].map((title, i) => ({ id: 'box-review-' + i, session_id: 'box-review-' + i, name: title, title, label: title, owner: me.userId, owner_id: me.userId, owned: true, alive: true, live: true, state: i ? 'idle' : 'working', status: i ? 'idle' : 'working', created_at: new Date(now - 36e5 * (i + 1)).toISOString(), last_activity: new Date(now - 6e4 * (i + 1)).toISOString(), last_seen: now - 6e4 * (i + 1), harness: 'claude' }));
const api = (p) => {
  if (p === '/api/ui/me') return me;
  if (p === '/api/ui/me/profile') return { member: { id: me.userId, display_name: '원준', email: me.email, body_md: '', avatar: null, avatar_char: '원', avatar_color: null } };
  if (p === '/api/ui/me/liv-profile') return { profile: { share_guide_seen_at: '2026-01-01', onboarded_at: '2026-01-01' }, share_guide_seen_at: '2026-01-01' };
  if (p === '/api/ui/me/workspaces') return { workspaces: spaces, items: spaces, current: 'lively' };
  if (p === '/api/ui/dash/members') return { members: [{ id: me.userId, display_name: '원준', avatar: null, avatar_char: '원', avatar_color: null }] };
  if (p.startsWith('/api/ui/terminal/sessions')) return { sessions: sess, items: sess };
  if (p === '/api/ui/terminal/config') return { enabled: true, nodes: [], harnesses: [] };
  return { items: [], entries: [], sessions: [], projects: [], lists: [], folders: [], members: [], workspaces: [], notifications: [], nodes: [], apps: [], groups: [], categories: [], rows: [], invites: [], promotions: [], linked: [], unread: 0, total: 0, ok: true };
};
createServer(async (q, r) => {
  const p = decodeURIComponent(new URL(q.url, 'http://x').pathname);
  if (p.startsWith('/api/') && /stream|events/.test(p)) { r.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' }); r.write(': ok\n\n'); return; }
  if (p.startsWith('/api/')) { if (process.env.LOG) console.log(q.method, p); r.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); r.end(JSON.stringify(api(p))); return; }
  let f = normalize(p.replace(/^\/ui(\/|$)/, '/')); if (f === '/' || f.endsWith('/')) f += 'index.html';
  try { const b = await readFile(join(root, f)); r.writeHead(200, { 'content-type': T[extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' }); r.end(b); } catch { if (process.env.LOG) console.log('404', p); r.writeHead(404); r.end(); }
}).listen(port, '127.0.0.1', () => console.log('listening ' + port));
