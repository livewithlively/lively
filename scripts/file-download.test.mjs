// #6670 — 자료 뷰어와 목록에서 같은 파일을 받아도 저장 요청은 한 번만 한다.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const { outputFiles } = await build({
  stdin: { contents: "export { authDownload } from './web/projects/files-upload.ts'", resolveDir: process.cwd() },
  bundle: true, write: false, format: 'iife', globalName: 'files',
  plugins: [{ name: 'download-dom', setup(b) {
    b.onResolve({ filter: /\/(core|popover)\.js$/ }, args => ({ path: args.path, namespace: 'stub' }));
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
      contents: 'export const { el, toast, api, TOKEN_KEY, pjvPopover } = globalThis;'
    }));
  }}],
});

const saved = [], errors = [];
function el(tag, attrs, ...children) {
  return {
    tag, ...attrs, children, textContent: attrs?.text,
    get childElementCount() { return children.length; },
    append(n) { children.push(n); n.remove = () => children.splice(children.indexOf(n), 1); },
    prepend(n) { this.append(n); },
    removeAttribute(k) { delete this[k]; },
    click() { saved.push(this.download); },
  };
}
const body = el('body');
let calls = 0, reply;
const env = {
  URL, AbortController, TransformStream, Response, performance, el, setTimeout: fn => fn(),
  document: { body, baseURI: 'https://example.test/', querySelector: () => body.children[0] },
  localStorage: { getItem: () => null }, toast: msg => errors.push(msg),
  fetch: (_, { signal }) => new Promise((resolve, reject) => {
    calls++;
    reply = resolve;
    signal.addEventListener('abort', () => reject(signal.reason));
  }),
};
runInNewContext(outputFiles[0].text, env);
const name = '한글 문서 10%.pdf';
const get = () => env.files.authDownload('/file?path=a&download=1', name);
const row = () => body.children[0].children[0];
const first = get();
assert.match(row().children[0].children[1].textContent, /준비/);
await env.files.authDownload('https://example.test/file?download=1&path=a', name);
assert.equal(calls, 1);
let stream;
reply(new Response(new ReadableStream({ start(c) { stream = c; } }),
  { headers: { 'X-File-Size': '8', 'Content-Encoding': 'gzip', 'Content-Length': '3' } }));
stream.enqueue(new Uint8Array(4));
await new Promise(setImmediate);
assert.match(row().children[0].children[1].textContent, /50%/);
await get();
stream.enqueue(new Uint8Array(4));
stream.close();
await first;
assert.deepEqual(saved, [name]);
assert.equal(body.childElementCount, 0);
const cancel = get();
row().children[1].onclick();
await cancel;
assert.deepEqual(errors, []);
const failed = get();
reply(new Response(null, { status: 503 }));
await failed;
assert.equal(errors.length, 1);
const retry = get();
reply(new Response(new ReadableStream({ start(c) { stream = c; } })));
stream.enqueue(new Uint8Array(1024));
await new Promise(setImmediate);
assert.match(row().children[0].children[1].textContent, /KB/);
assert.equal(row().children[0].children[2].value, undefined);
stream.close();
await retry;
assert.deepEqual(saved, [name, name]);
assert.equal(body.childElementCount, 0);
for (const file of ['web/v2/panes-parts.ts', 'web/lib/file-preview.ts', 'web/v2/files.ts']) {
  assert.match(readFileSync(file, 'utf8'), /toolbar=0&view=FitH/, file);
}
console.log('자료 다운로드 진행률, 중복, 한글 파일명, 취소, 재시도, PDF 도구 모음 통과');
