// 촬영 도구의 공통 부품. 가짜 게이트웨이를 띄우고, 시각을 고정한 브라우저 쪽을 연다.
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NOW } from './world.mjs';

export const here = path.dirname(fileURLToPath(import.meta.url));

/** 가짜 게이트웨이를 띄운다. stop() 으로 내린다. */
export async function startGateway(port, { passthru = false } = {}) {
  const child = spawn(process.execPath, [path.join(here, 'mock-gateway.mjs'), '--port', String(port), ...(passthru ? ['--passthru'] : [])], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((ok, fail) => {
    child.stdout.on('data', (b) => { const s = String(b); process.stdout.write(s); if (s.includes('http://127.0.0.1:')) ok(); });
    child.on('exit', (c) => fail(new Error('가짜 게이트웨이가 꺼졌습니다: ' + c)));
  });
  return { url: `http://127.0.0.1:${port}/ui/`, stop: () => child.kill() };
}

/** 브라우저 쪽 하나. 시각은 world.NOW 로 고정한다(«2시간 전» 같은 글이 찍을 때마다 달라지지 않게). */
export async function openBrowser({ width = 1440, height = 900, dpr = 2, dark = false, phone = false } = {}) {
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--force-color-profile=srgb', '--font-render-hinting=none', '--disable-lcd-text'] });
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: dpr, colorScheme: dark ? 'dark' : 'light', locale: 'ko-KR', timezoneId: 'Asia/Seoul', ...(phone ? { isMobile: true, hasTouch: true } : {}) });
  //  터미널 화면(xterm)의 캔버스 그리기(WebGL, Canvas)는 배율을 흉내 낸 브라우저에서 캔버스 크기를 잘못 잡아 글자가 두 배로 커진다.
  //   두 부품을 못 읽게 해 두면 화면 코드가 스스로 글자 요소로 그린다(web/standalone/terminal.ts loadRenderer 의 마지막 길). 어느 배율에서도 또렷하다.
  await ctx.addInitScript(() => {
    for (const name of ['WebglAddon', 'CanvasAddon']) { try { Object.defineProperty(window, name, { configurable: false, get() { return undefined; }, set() { /* 버린다 */ } }); } catch { /* 이미 있다 */ } }
  });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(NOW));
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message).slice(0, 300)));
  return { browser, ctx, page, errors };
}

/** 그 주소를 열고 화면이 가라앉을 때까지 기다린다. */
export async function go(page, base, route, wait = 2500) {
  await page.goto(base + route, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(wait);
  try { await page.evaluate(() => document.fonts.ready); } catch { /* 닫히는 중 */ }
}
