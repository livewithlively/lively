// 제품 화면 검사 공통 실행기. 실제 앱과 셸을 묶고 HTTP 응답만 각 검사에서 지정한다.
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { livelyNames } from './app-ui-load.mjs';
import { dumpDom, findChrome, readOut } from './headless-chrome.mjs';

export async function checkScreen(name, contents, run, styles = '') {
  const root = process.env.SRC_ROOT || fileURLToPath(new URL('../', import.meta.url));
  const chrome = findChrome();
  if (!chrome) { console.log('skip  크롬을 찾지 못했습니다. 검사를 생략합니다. ' + name); return; }
  const bundle = buildSync({
    stdin: { contents, loader: 'ts', resolveDir: root }, alias: livelyNames(root), absWorkingDir: root,
    bundle: true, write: false, format: 'iife', globalName: 'UI', target: 'es2022',
    define: { 'import.meta.url': 'location.href' }, logLevel: 'silent',
  }).outputFiles[0].text;
  const exec = async run => {
    const wait = (ms = 40) => new Promise(r => setTimeout(r, ms));
    const reply = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
    const errors = [];
    window.addEventListener('error', e => errors.push(String(e.error?.stack || e.message)));
    window.addEventListener('unhandledrejection', e => errors.push(String(e.reason?.stack || e.reason?.message || e.reason)));
    let checks = 0;
    const check = (ok, message) => { if (!ok) throw new Error(message); checks++; };
    const click = (node, title) => {
      const button = [...node.querySelectorAll('button,a')].find(b => b.textContent.trim() === title || b.getAttribute('aria-label') === title);
      if (!button || button.disabled) throw new Error('누를 수 없습니다. ' + title);
      button.click();
    };
    await run({ wait, reply, check, click });
    await wait();
    if (errors.length) throw new Error(errors.join('\n'));
    return { checks };
  };
  const html = '<!doctype html><meta charset="utf-8"><style>' + styles + '</style><pre id="out">PENDING</pre><script>' +
    bundle.replaceAll('</script', '<\\/script') + '\n;(' + exec.toString() + ')(' + run.toString() +
    ').catch(e => ({ error: e.stack })).then(v => document.querySelector("#out").textContent = JSON.stringify(v) + "ENDRESULT");</script>';
  const out = readOut(await dumpDom(chrome, { html, serve: true, prefix: 'product-ui-', timeoutMs: 90000 }));
  assert(out.text, out.out?.slice(-1000));
  const result = JSON.parse(out.text);
  assert(result.checks > 0, result.error);
  console.log(name, result.checks, '건 통과');
}
