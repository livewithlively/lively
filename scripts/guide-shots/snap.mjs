// 주소 몇 개를 그대로 찍어 본다(확인용).
//   node snap.mjs --port 4400 --out out/check --size 1440x900 home=#/ wiki=#/knowledge
//   --base http://127.0.0.1:4317/ui/ 를 주면 이미 떠 있는 다른 서버를 찍는다(가짜 게이트웨이를 띄우지 않는다).
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { go, openBrowser, startGateway } from './lib.mjs';
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf('--' + n); return i < 0 ? d : args[i + 1]; };
const flags = new Set(['port', 'out', 'size', 'base', 'dpr', 'wait']);
const routes = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && flags.has(args[i - 1].slice(2))));
const out = path.resolve(opt('out', 'out/check')); mkdirSync(out, { recursive: true });
const [w, h] = String(opt('size', '1440x900')).split('x').map(Number);
const gw = opt('base', '') ? null : await startGateway(Number(opt('port', 4400)), { passthru: args.includes('--passthru') });
const base = opt('base', '') || gw.url;
const { browser, page, errors } = await openBrowser({ width: w, height: h, dpr: Number(opt('dpr', 1)), dark: args.includes('--dark') });
for (const r of routes) {
  const i = r.indexOf('=');
  const name = i > 0 && !r.startsWith('#') ? r.slice(0, i) : (r.replace(/[^a-z0-9]+/gi, '_').replace(/^_|_$/g, '') || 'home');
  await go(page, base, i > 0 && !r.startsWith('#') ? r.slice(i + 1) : r, Number(opt('wait', 3000)));
  await page.screenshot({ path: path.join(out, name + '.png') });
  console.log('찍음 ' + name);
}
if (errors.length) console.log('페이지 오류:\n  ' + [...new Set(errors)].join('\n  '));
await browser.close(); gw?.stop();
