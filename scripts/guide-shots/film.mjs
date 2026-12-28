// 사용 가이드의 영상을 찍고 굽는다.
//  ① 장면 파일(scenes/<이름>.mjs)이 실제 화면(가짜 게이트웨이 + 예시 데이터)을 움직이며 고비마다 사진을 찍는다.
//  ② 무대(stage.html)가 그 사진 위에 커서, 확대, 자막을 얹어 프레임마다 그리고, ffmpeg 가 mp4 로 묶는다.
//  화면이 바뀌면 다시 돌리기만 하면 지금 화면으로 된 영상이 나온다.
//
//   node scripts/build-web.mjs && cd scripts/guide-shots && npm install
//   node film.mjs look                    # public/media/guide/look.mp4 와 look.jpg
//   node film.mjs look ask follow         # 여러 편
//   node film.mjs --all                   # scenes/ 의 전부
//   node film.mjs look --sheet            # 굽지 않고 장면마다 한 장씩 모은 판(out/look/sheet.jpg)
//   node film.mjs look --keep             # 찍어 둔 사진을 다시 쓰고 굽기만 다시(자막과 시간만 고쳤을 때)
//
//  장면 파일은 `export default { name, out, size, capture, poster, run(s) }` 를 낸다. s 의 쓰임은 아래 Shoot 를 본다.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import ffmpegPath from 'ffmpeg-static';
import { go, here, openBrowser, startGateway } from './lib.mjs';
import { slidesOf } from './slides.mjs';

const root = path.resolve(here, '../..');
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf('--' + n); return i < 0 ? d : (args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : true); };
const FLAGS_WITH_VALUE = new Set(['port', 'base', 'fps', 'crf']);
const names = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && FLAGS_WITH_VALUE.has(args[i - 1].slice(2))));
const FPS = Number(opt('fps', 30));
const FONT = path.join(here, 'node_modules/pretendard/dist/web/variable/woff2/PretendardVariable.woff2');

/** 장면이 쓰는 손. 찍을 때마다 «장면(beat)» 하나가 시간표에 쌓인다. */
class Shoot {
  constructor(page, base, dir, size) { this.page = page; this.base = base; this.dir = dir; this.w = size[0]; this.h = size[1]; this.beats = []; this.n = 0; this.cam = undefined; this.lastSay = ''; }
  /** 주소를 연다. */
  async open(route, wait = 2200) { await go(this.page, this.base, route, wait); }
  async wait(ms) { await this.page.waitForTimeout(ms); }
  loc(sel) { return typeof sel === 'string' ? this.page.locator(sel).first() : sel; }
  /** 액자(iframe) 안에 사는 앱의 화면. 그 안의 요소는 s.app('projects2').locator('…') 로 찾아 넘긴다. */
  app(key) { return this.page.frameLocator(`.v2-tabpane:not([hidden]) iframe.v2-frame[data-app-key="${key}"]`); }
  /** 그 요소(들)의 자리. 여럿이면 다 덮는 네모. */
  async rect(sel, pad = 0) {
    if (!sel) return null;
    if (typeof sel === 'object' && 'x' in sel) return sel;
    const list = Array.isArray(sel) ? sel : [sel];
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const one of list) {
      const b = await this.loc(one).boundingBox();
      if (!b) throw new Error('화면에 없습니다: ' + String(one));
      x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y); x1 = Math.max(x1, b.x + b.width); y1 = Math.max(y1, b.y + b.height);
    }
    return { x: Math.max(0, x0 - pad), y: Math.max(0, y0 - pad), w: Math.min(this.w, x1 + pad) - Math.max(0, x0 - pad), h: Math.min(this.h, y1 + pad) - Math.max(0, y0 - pad) };
  }
  async snap() {
    const name = 'f' + String(++this.n).padStart(3, '0') + '.jpg';
    await this.page.screenshot({ path: path.join(this.dir, name), type: 'jpeg', quality: 93, animations: 'disabled', caret: 'hide' });
    return name;
  }
  /** focus 를 주면 그 자리를 확대한다. null 이면 전체로 돌아간다. 안 주면 앞 장면 그대로다. */
  async camOf(o) { if (o.focus === undefined) return undefined; return o.focus === null ? null : await this.rect(o.focus, o.pad ?? 56); }
  say(o) { if (o.say !== undefined) this.lastSay = o.say; return this.lastSay; }
  /** 지금 화면을 hold 초 동안 보여 준다. spot 을 주면 그 요소에 테두리를 두른다. */
  async shot(o = {}) {
    const cam = await this.camOf(o);
    const b = { img: await this.snap(), dur: o.hold ?? 2.6, say: this.say(o) };
    if (cam !== undefined) b.cam = cam;
    if (o.spot) b.spot = await this.rect(o.spot);
    if (o.cur === false) b.cur = { hide: true };
    this.beats.push(b);
  }
  /** 커서를 그 요소로 옮긴다(누르지 않는다). */
  async point(sel, o = {}) {
    const cam = await this.camOf(o);
    const r = await this.rect(sel);
    await this.loc(sel).hover({ force: true }).catch(() => {});
    const b = { img: await this.snap(), dur: (o.move ?? .75) + .25 + (o.hold ?? 1.4), say: this.say(o), cur: { to: [r.x + r.w * (o.at?.[0] ?? .5), r.y + r.h * (o.at?.[1] ?? .5)], move: o.move ?? .75 } };
    if (cam !== undefined) b.cam = cam;
    this.beats.push(b);
  }
  /** 커서를 옮겨 누른다. 누른 뒤의 화면은 다음 장면이 찍는다. */
  async click(sel, o = {}) {
    const cam = await this.camOf(o);
    const r = await this.rect(sel);
    const b = { img: await this.snap(), dur: (o.before ?? 0) + (o.move ?? .75) + .25 + (o.hold ?? .45), say: this.say(o), cur: { to: [r.x + r.w * (o.at?.[0] ?? .5), r.y + r.h * (o.at?.[1] ?? .5)], move: o.move ?? .75, delay: .25 + (o.before ?? 0), click: true } };
    if (cam !== undefined) b.cam = cam;
    this.beats.push(b);
    if (o.real !== false) { if (o.dbl) await this.loc(sel).dblclick({ force: !!o.force, timeout: 8000 }); else await this.loc(sel).click({ force: !!o.force, timeout: 8000 }); }
    //  진짜 마우스는 구석으로 치운다(누른 자리에 말풍선이나 올려놓음 표시가 남아 다음 사진에 찍히지 않게). stay 면 그대로 둔다.
    if (!o.stay) {
      await this.page.mouse.move(this.w - 2, this.h - 2);
      //  누른 단추에 남는 초점 표시와 말풍선도 걷는다. 글을 칠 칸은 그대로 둔다.
      await this.page.evaluate(() => { const a = document.activeElement; if (a && a !== document.body && !a.matches('input, textarea, [contenteditable=""], [contenteditable="true"], iframe')) a.blur(); }).catch(() => {});
    }
    await this.wait(o.wait ?? 700);
  }
  /** 글자를 친다. 몇 글자마다 한 장씩 찍어 이어 붙인다. */
  async type(text, o = {}) {
    const cam = await this.camOf(o);
    const say = this.say(o);
    const step = o.step ?? 2, per = o.per ?? .085;
    const chars = [...text];
    for (let i = 0; i < chars.length; i += step) {
      await this.page.keyboard.type(chars.slice(i, i + step).join(''));
      const b = { img: await this.snap(), dur: per * Math.min(step, chars.length - i), say, cut: 'cut', cur: { hide: true } };
      if (cam !== undefined && i === 0) b.cam = cam;
      this.beats.push(b);
    }
    this.beats[this.beats.length - 1].dur += o.hold ?? .7;
  }
  /** 화면을 바꾸는 일을 차례로 하며 한 장씩 찍는다(AI 의 답이 흘러나오는 모습 등). */
  async flow(steps, o = {}) {
    const cam = await this.camOf(o);
    const say = this.say(o);
    let first = true;
    for (const st of steps) {
      await st();
      await this.wait(o.settle ?? 160);
      const b = { img: await this.snap(), dur: o.per ?? .5, say, cut: 'cut' };
      if (cam !== undefined && first) b.cam = cam;
      first = false;
      this.beats.push(b);
    }
    this.beats[this.beats.length - 1].dur += o.hold ?? 1;
  }
  /** 터미널 화면에 글자를 더 흘려보낸다(가짜 게이트웨이의 /__term). reset 이면 처음 화면으로 돌린다. */
  async term(sessionId, text, reset = false) {
    await fetch(new URL('/__term/' + encodeURIComponent(sessionId), this.base), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(reset ? { reset: true } : { text }) });
  }
  /** 가짜 게이트웨이에 찍는 사람용 요청을 보낸다. 예: s.post('/__runtime', { flowDone: true }), s.post('/__session/reset'). */
  async post(pathname, body = {}) {
    await fetch(new URL(pathname, this.base), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  }
  /** 글만 있는 제목 장면. */
  card(o) { this.beats.push({ dur: o.hold ?? 2.6, card: { kicker: o.kicker || '', title: o.title, sub: o.sub || '' } }); this.lastSay = ''; }
}

async function capture(scene, dir) {
  rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true });
  const size = scene.size || [1280, 800];
  const gw = opt('base', '') ? null : await startGateway(Number(opt('port', 4410)));
  const base = opt('base', '') || gw.url;
  const { browser, page, errors } = await openBrowser({ width: size[0], height: size[1], dpr: scene.capture?.dpr ?? 2 });
  const s = new Shoot(page, base, dir, size);
  try { await scene.run(s); }
  finally { await browser.close(); gw?.stop(); }
  if (errors.length) console.log('  페이지 오류: ' + [...new Set(errors)].slice(0, 5).join(' | '));
  const out = scene.out || size;
  //  사진은 찍은 크기(size)의 좌표로 적혀 있다. 무대는 내보내는 크기(out)로 그리므로 좌표를 그 비율로 옮긴다.
  const k = out[0] / size[0];
  const sc = (r) => (r ? { x: r.x * k, y: r.y * k, w: r.w * k, h: r.h * k } : r);
  for (const b of s.beats) { if (b.cam) b.cam = sc(b.cam); if (b.spot) b.spot = sc(b.spot); if (b.cur?.to) b.cur.to = [b.cur.to[0] * k, b.cur.to[1] * k]; }
  const tl = { name: scene.name, w: out[0], h: out[1], fps: FPS, maxZoom: scene.maxZoom ?? 2.1, capSize: scene.capSize, beats: s.beats };
  writeFileSync(path.join(dir, 'timeline.json'), JSON.stringify(tl, null, 1));
  return tl;
}

/** 장면 시간표(slides.mjs 의 slidesOf)를 가이드가 읽는 파일에 적는다. 영상 이름마다 한 칸이다. */
const SLIDES_FILE = path.join(root, 'apps/builtin/learn/ui/clip-slides.ts');
function writeSlides(name, slides) {
  let all = {};
  if (existsSync(SLIDES_FILE)) { const m = /CLIP_SLIDES: Record<string, ClipSlide\[\]> = (\{[\s\S]*\});\n/.exec(readFileSync(SLIDES_FILE, 'utf8')); if (m) all = JSON.parse(m[1]); }
  all[name] = slides;
  const sorted = Object.fromEntries(Object.keys(all).sort().map((k) => [k, all[k]]));
  const body = '{\n' + Object.entries(sorted).map(([k, v]) => '  ' + JSON.stringify(k) + ': [\n' + v.map((s) => '    ' + JSON.stringify(s)).join(',\n') + '\n  ]').join(',\n') + '\n}';
  writeFileSync(SLIDES_FILE, '// 단계 영상의 장면 시간표. scripts/guide-shots/film.mjs 가 구울 때 적는다. 손으로 고치지 않는다.\n'
    + '//  한 장면은 자막 한 줄이다. 영상에는 자막을 굽지 않고, 가이드가 이 글을 영상 아래에 크게 적는다.\n'
    + 'export interface ClipSlide { t0: number; t1: number; say: string }\n'
    + 'export const CLIP_SLIDES: Record<string, ClipSlide[]> = ' + body + ';\n');
}

async function openStage(tl, dir) {
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--force-color-profile=srgb', '--font-render-hinting=none', '--disable-lcd-text', '--allow-file-access-from-files'] });
  const ctx = await browser.newContext({ viewport: { width: tl.w, height: tl.h }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('  무대 오류: ' + e.message));
  await page.goto(pathToFileURL(path.join(here, 'stage.html')).href);
  if (existsSync(FONT)) await page.addStyleTag({ content: `@font-face{font-family:"Pretendard";font-weight:45 920;src:url("${pathToFileURL(FONT).href}") format("woff2-variations")}` });
  const total = await page.evaluate((t) => window.__load(t), { ...tl, dir: pathToFileURL(dir).href });
  return { browser, page, total };
}

async function render(scene, tl, dir) {
  tl.noCap = scene.captions === false;   // 자막을 굽지 않는 영상(가이드가 글로 적는다)
  const { browser, page, total } = await openStage(tl, dir);
  const outDir = path.join(root, scene.dest || 'public/media/guide'); mkdirSync(outDir, { recursive: true });
  const mp4 = path.join(outDir, (scene.file || scene.name) + '.mp4'), jpg = path.join(outDir, (scene.posterFile || scene.file || scene.name) + '.jpg');
  if (opt('sheet', false)) {
    //  장면마다 가운데 시각의 그림을 한 장씩. 굽기 전에 흐름을 눈으로 본다.
    let t = 0; const shots = [];
    for (const [i, b] of tl.beats.entries()) { if (b.cut !== 'cut' || i === tl.beats.length - 1) { await page.evaluate((x) => window.__seek(x), t + Math.min(b.dur * .8, b.dur - .05)); const f = path.join(dir, 'sheet-' + String(shots.length).padStart(2, '0') + '.jpg'); await page.screenshot({ path: f, type: 'jpeg', quality: 80 }); shots.push(f); } t += b.dur; }
    await browser.close();
    const cols = 4, rows = Math.ceil(shots.length / cols);
    await run(ffmpegPath, ['-y', '-loglevel', 'error', '-framerate', '1', '-i', path.join(dir, 'sheet-%02d.jpg'), '-vf', `scale=${Math.round(tl.w / 2)}:-2,tile=${cols}x${rows}:padding=6:color=0x222222`, '-frames:v', '1', '-q:v', '3', path.join(dir, 'sheet.jpg')]);
    console.log(`  모아 보기 ${path.join(dir, 'sheet.jpg')}  (${shots.length}장, ${total.toFixed(1)}초)`);
    return;
  }
  const ff = spawn(ffmpegPath, ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'mjpeg', '-i', '-',
    '-c:v', 'libx264', '-preset', 'slow', '-crf', String(opt('crf', scene.crf ?? 23)), '-pix_fmt', 'yuv420p', '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', '-movflags', '+faststart', '-an', mp4], { stdio: ['pipe', 'inherit', 'inherit'] });
  const done = new Promise((ok, fail) => ff.on('exit', (c) => (c === 0 ? ok() : fail(new Error('ffmpeg ' + c)))));
  const frames = Math.round(total * FPS);
  let lastSig = null, buf = null, shot = 0;
  for (let i = 0; i < frames; i++) {
    const sig = await page.evaluate((x) => window.__seek(x), i / FPS);
    if (sig !== lastSig || !buf) { buf = await page.screenshot({ type: 'jpeg', quality: 96 }); lastSig = sig; shot++; }   // 멈춘 그림은 다시 찍지 않는다
    if (!ff.stdin.write(buf)) await new Promise((r) => ff.stdin.once('drain', r));
  }
  ff.stdin.end(); await done;
  await page.evaluate((x) => window.__seek(x), Math.min(scene.poster ?? 1.2, total - .1));
  await page.screenshot({ path: jpg, type: 'jpeg', quality: 86 });
  await browser.close();
  if (scene.captions === false) writeSlides(scene.name, slidesOf(tl));
  console.log(`  구움 ${path.relative(root, mp4)}  ${total.toFixed(1)}초 · ${(statSync(mp4).size / 1048576).toFixed(2)}MB · 그림 ${shot}/${frames}장`);
}

const run = (cmd, a) => new Promise((ok, fail) => spawn(cmd, a, { stdio: 'inherit' }).on('exit', (c) => (c === 0 ? ok() : fail(new Error(path.basename(cmd) + ' ' + c)))));

const list = opt('all', false) ? readdirSync(path.join(here, 'scenes')).filter((f) => f.endsWith('.mjs') && !f.startsWith('_')).map((f) => f.slice(0, -4)).sort() : names;
if (!list.length) { console.log('장면 이름을 주세요. 예: node film.mjs look'); process.exit(1); }
for (const name of list) {
  const scene = (await import(pathToFileURL(path.join(here, 'scenes', name + '.mjs')).href)).default;
  const dir = path.join(here, 'out', name);
  console.log('▶ ' + name);
  const tl = opt('keep', false) && existsSync(path.join(dir, 'timeline.json')) ? JSON.parse(readFileSync(path.join(dir, 'timeline.json'), 'utf8')) : await capture(scene, dir);
  await render(scene, tl, dir);
}
