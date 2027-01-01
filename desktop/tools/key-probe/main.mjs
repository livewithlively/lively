// 웹 칸 키 입력 하네스 (#6721) — «사람이 웹 칸의 글 칸을 누르고 치면 글이 그 칸에 들어가는가» 를 순서별로 잰다.
//  셸 창 + <webview> + 실제 초점 지킴이(소스) + 실제 keeper + 실제 게스트 preload. 맥은 탐침(probe.mm)으로 진짜 NSEvent 를 창에 보낸다.
//  --cells "이름=단계,단계;이름=…" 한 칸마다 새 창. 단계:
//   hs 셸 입력칸 누름 · hb 셸의 빈 곳(글자 · 단추 아닌 곳) 누름 · ga|gb 게스트 칸 누름 · k<글자> 사람 키 · Aa|Ab AI 누름(지킴 안) · E1 초점 흉내 켬 · Fa|Fb 페이지가 스스로 초점 ·
//   Md|Mw|Mc docked|warm|cold · Vh|Vs|Vr 보임 판정 강제 hidden|shown|실제 · N 다른 출처로 이동 · LN 사람이 링크로 다른 출처 이동 ·
//   RL 셸 다시 싣기 · RV 웹 칸 다시 세우기 · Hw|Sw 창 숨김|보임 · Bw|Fw 창 초점 잃음|얻음 ·
//   If 셸 안에 iframe(터미널 · 파일 보기 자리) 세움 · hi 사람이 그 안 글 칸 누름 · Ix 그 iframe 없앰 ·
//   In 안쪽 iframe 추가 · Inx 안쪽만 없앰 · Ha AI 누름 직후 사람에게 넘김 · Paste 붙여넣기 도착 칸 확인(내용을 읽거나 바꾸지 않음)
//   Ih|Iv 그 iframe 가림(display:none)|보임 · Ir 그 iframe 새로고침 · Im 그 iframe 을 다른 부모로 옮김 · Is 다른 프로세스 iframe(sandbox) 세움 · w<ms>
import { app, BrowserWindow } from 'electron';
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { createRequire, stripTypeScriptTypes } from 'node:module'; import { fileURLToPath, pathToFileURL } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url)); const REPO = path.resolve(HERE, '..', '..', '..');
const arg = (k, d) => { const m = process.argv.find((a) => a.startsWith(`--${k}=`)); return m ? m.slice(k.length + 3) : d; };
const CELLS = arg('cells', '').split(';').filter(Boolean).map((c) => { const i = c.indexOf('='); return { name: c.slice(0, i), seq: c.slice(i + 1).split(',').filter(Boolean) }; });
const STEP = Number(arg('step', '200')); const VERBOSE = arg('verbose', '') === '1';
const probe = arg('probe', '') ? createRequire(import.meta.url)(arg('probe', '')) : null;
const { createFocusKeeper, WEBVIEW_FORCED_PREFS, OCCLUDED_WINDOW_SWITCH } = await import(pathToFileURL(path.join(REPO, 'desktop/main/browser-surface.mjs')).href);
app.commandLine.appendSwitch(OCCLUDED_WINDOW_SWITCH); app.commandLine.appendSwitch('use-mock-keychain');
//  지킴이는 소스에서 바로 읽는다(형만 벗긴다) — 웹 빌드 없이 돈다. --guard 로 다른 판을 줄 수 있고, --ff=0 이면 액자 되맞춤(web/v2/frame-focus.ts)을 끈다(고치기 전후 견주기).
const guardSrc = arg('guard', path.join(REPO, 'web/v2/browser-focus-guard.ts')); const guardText = fs.readFileSync(guardSrc, 'utf8');
const guardJs = guardSrc.endsWith('.ts') ? stripTypeScriptTypes(guardText) : guardText;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
setTimeout(() => { console.log('시간 초과'); app.exit(2); }, Number(arg('limit', '150000')));
app.on('window-all-closed', () => { /* 다음 칸의 새 창까지 산다 */ });
const srv = http.createServer((q, r) => {
  const u = q.url.split('?')[0]; const h = (b, t = 'text/html') => { r.writeHead(200, { 'content-type': t + '; charset=utf-8' }); r.end(b); };
  if (u === '/browser-focus-guard.js') h(guardJs, 'text/javascript'); else if (u === '/frame-focus.js') h(stripTypeScriptTypes(fs.readFileSync(path.join(REPO, 'web/v2/frame-focus.ts'), 'utf8')), 'text/javascript'); else if (u === '/shell.html') h(fs.readFileSync(path.join(HERE, 'shell.html')));
  else if (u === '/frame.html') h('<!doctype html><body style="margin:0"><textarea id="fi" style="width:290px;height:50px"></textarea>');
  else if (u === '/guest.html') h(fs.readFileSync(path.join(HERE, 'guest.html'))); else { r.writeHead(404); r.end(); }
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const port = srv.address().port;
const G = { a: [170, 35], b: [170, 95], l: [60, 150] }; const MAC_KEY = { x: 7, y: 16, z: 6, q: 12, w: 13 };

async function runCell({ name, seq }) {
  const win = new BrowserWindow({ width: 900, height: 600, x: 60, y: 60, show: false, title: 'key-probe', webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, webviewTag: true } });
  win.on('page-title-updated', (e) => e.preventDefault());
  let guest = null;
  win.webContents.on('will-attach-webview', (_e, p) => { delete p.preload; delete p.preloadURL; Object.assign(p, WEBVIEW_FORCED_PREFS); p.preload = path.join(REPO, 'desktop/preload/surface-login.cjs'); p.partition = 'key-probe'; });
  win.webContents.on('did-attach-webview', (_e, wc) => { guest = wc; });
  const ready = async () => { for (let i = 0; i < 80; i++) { try { if (guest && !guest.isDestroyed() && !guest.isLoading() && guest.getURL().includes('guest.html')) break; } catch { /* 아직 */ } await sleep(100); } await sleep(300); };
  await win.loadURL(`http://127.0.0.1:${port}/shell.html?m=docked&ff=${arg('ff', '1')}&g=${encodeURIComponent(`http://localhost:${port}/guest.html`)}`);
  win.show(); win.focus(); await ready();
  if (probe) { probe.first(); await sleep(250); }   // 창이 갓 뜬 맥에서는 첫 응답자를 잡아 주자마자 보낸 첫 누르기가 사라진다(실측) — 잡고 한 박자 쉰다
  const sh = (c) => win.webContents.executeJavaScript(c, true); const d = win.webContents.debugger; d.attach('1.3'); const keeper = createFocusKeeper();
  // 윈도우에서는 창이 뜬 직후 첫 누름이 유실되기도 한다. 시험 동작을 시작하기 전에만 기다린다.
  if (process.platform === 'win32') await sleep(800);
  const click = async (x, y) => { if (probe) probe.first(); for (const [type, b] of [['mouseMoved', 'none'], ['mousePressed', 'left'], ['mouseReleased', 'left']]) await d.sendCommand('Input.dispatchMouseEvent', { type, x, y, button: b, clickCount: b === 'left' ? 1 : 0 }); };
  const key = async (ch) => {
    if (probe) { probe.key(ch, MAC_KEY[ch] ?? 7); return; }
    const vk = ch.toUpperCase().charCodeAt(0); const base = { key: ch, code: 'Key' + ch.toUpperCase(), windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk };
    await d.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', text: ch, unmodifiedText: ch, ...base }); await d.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  };
  const snap = async (st) => {
    const s = await sh('__s()'); let g; try { g = await guest.executeJavaScript('__g()', true); } catch (e) { g = { active: 'ERR', a: '', b: '', log: [String(e)] }; }
    const n = probe ? JSON.parse(probe.state()) : null; return { st, s, g, n };
  };
  const line = (r) => `    ${r.st.padEnd(4)} 셸=${r.s.active}/${r.s.hasFocus}/${r.s.vis} 사람칸=${JSON.stringify(r.s.human)} 액자=${JSON.stringify(r.s.frame)}·${r.s.fh} [${r.s.log}] | 게스트=${r.g.active}/${r.g.hasFocus} a=${JSON.stringify(r.g.a)} b=${JSON.stringify(r.g.b)} [${r.g.log}]${r.n ? ` | 첫응답자=${r.n.first.replace('RenderWidgetHostViewCocoa', 'web')} 종류=${r.n.tit} 입력기=${r.n.ctx} key=${r.n.key} 앱활성=${r.n.active} 가림없음=${r.n.occVisible} ${r.n.src.split('.').pop()}` : ''}`;
  const rows = [await snap('처음')]; const bad = []; let at = null;
  for (const st of seq) {
    if (st === 'In') {
      await sh(`(()=>{const d=document.getElementById('fr').contentDocument;const f=d.createElement('iframe');f.src='/frame.html';f.style.border='0';d.body.replaceChildren(f)})()`);
      await sleep(300);
    } else if (st === 'Inx') {
      const readyInside = await sh(`document.getElementById('fr').contentDocument.querySelector('iframe').contentDocument.activeElement.id === 'fi'`);
      if (!readyInside) throw new Error('안쪽 액자의 입력칸을 누르지 못함');
      await sh(`document.getElementById('fr').contentDocument.querySelector('iframe').remove()`);
    } else if (st === 'Ha') {
      await sh(`__aiClick(${G.a[0]},${G.a[1]}).then(()=>__guard.handoff(document.getElementById('wv')))`);
    } else if (st === 'Paste') {
      for (const type of ['rawKeyDown', 'keyUp']) await d.sendCommand('Input.dispatchKeyEvent', {
        type, key: 'v', code: 'KeyV', modifiers: process.platform === 'darwin' ? 4 : 2, windowsVirtualKeyCode: 86, nativeVirtualKeyCode: 86, commands: type === 'rawKeyDown' ? ['Paste'] : [],
      });
    } else if (st === 'If') { await sh('__frame(1)'); await sleep(300); } else if (st === 'Ix') await sh('__frame(0)'); else if (st === 'Ih') await sh(`document.getElementById('fr').style.display='none'`); else if (st === 'Iv') await sh(`document.getElementById('fr').style.display=''`); else if (st === 'Ir') { await sh(`document.getElementById('fr').contentWindow.location.reload()`); await sleep(300); } else if (st === 'Im') { await sh(`(()=>{const f=document.getElementById('fr');const d=document.createElement('div');document.body.append(d);d.append(f);})()`); await sleep(300); } else if (st === 'Is') { await sh(`__frame(1,true)`); await sleep(400); } else if (st === 'hi') { at = 'frame'; await click(500, 40); }
    else if (st === 'hb') { at = null; await click(850, 60); }
    else if (st === 'hs') { at = 'shell'; await click(100, 40); } else if (/^g[ab]$/.test(st)) { at = st[1]; await click(G[st[1]][0], 100 + G[st[1]][1]); }
    else if (/^A[ab]$/.test(st)) { await sh(`__aiClick(${G[st[1]][0]},${G[st[1]][1]})`); await sleep(400); }
    else if (/^F[ab]$/.test(st)) await guest.executeJavaScript(`document.getElementById('${st[1]}').focus();0`, false);
    else if (st === 'E1') await keeper(guest); else if (/^M[dwc]$/.test(st)) await sh(`__setMode('${{ d: 'docked', w: 'warm', c: 'cold' }[st[1]]}')`);
    else if (/^V[hsr]$/.test(st)) await sh(`window.__view='${{ h: 'hidden', s: 'shown', r: 'real' }[st[1]]}'`);
    else if (st === 'N') { await guest.loadURL(`http://127.0.0.1:${port}/guest.html?n`); await sleep(300); }
    else if (st === 'LN') { await guest.executeJavaScript(`document.getElementById('lnk').href='http://127.0.0.1:${port}/guest.html?ln';0`, true); await click(G.l[0], 100 + G.l[1]); await sleep(700); }
    else if (st === 'RL') { guest = null; win.webContents.reload(); await ready(); } else if (st === 'RV') { guest = null; await sh('__revive()'); await ready(); }
    else if (st === 'Hw') { win.hide(); await sleep(400); } else if (st === 'Sw') { win.show(); win.focus(); await sleep(400); }
    else if (st === 'Bw') { win.blur(); await sleep(200); } else if (st === 'Fw') { win.focus(); await sleep(200); }
    else if (/^k.$/.test(st)) await key(st[1]); else if (/^w\d+$/.test(st)) await sleep(+st.slice(1)); else throw new Error('모르는 단계 ' + st);
    await sleep(STEP); const r = await snap(st); rows.push(r);
    if (st === 'Paste' && !r.g.log.includes('paste:' + at)) bad.push('붙여넣기가 ' + at + ' 칸에 안 들어감');
    if (/^k.$/.test(st) && at) { const prev = rows[rows.length - 2]; const [now, was] = at === 'shell' ? [r.s.human, prev.s.human] : at === 'frame' ? [r.s.frame, prev.s.frame] : [r.g[at], prev.g[at]]; if (now === was) bad.push(`${st}→${at} 안 들어감(셸 칸 ${JSON.stringify(prev.s.human)}→${JSON.stringify(r.s.human)} · 게스트 키 ${r.g.log.filter((x) => x.startsWith('kd:')).length})`); }
  }
  console.log(`${bad.length ? 'BAD' : 'ok '} ${name.padEnd(16)} ${seq.join(',')}${bad.length ? '\n    ' + bad.join('\n    ') : ''}`);
  if (bad.length || VERBOSE) for (const r of rows) console.log(line(r));
  win.destroy(); await sleep(150); return bad.length;
}
app.whenReady().then(async () => {
  console.log(`Electron ${process.versions.electron} ${process.platform} · 키 = ${probe ? '맥 NSEvent' : 'CDP'}`); let n = 0;
  for (const c of CELLS) { try { n += await runCell(c); } catch (e) { n++; console.log(`ERR ${c.name} ${String((e && e.stack) || e).slice(0, 400)}`); } }
  console.log(`끝 — 칸 ${CELLS.length} · 안 들어간 키 ${n}`); app.exit(n ? 1 : 0);
});
