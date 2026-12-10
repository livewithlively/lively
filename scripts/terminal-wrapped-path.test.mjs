// #5952 — 화면 줄바꿈이 파일명에 공백을 만들어서는 안 된다.
import assert from 'node:assert/strict';
import { importTerminalModule } from './standalone-terminal-env.mjs';

const m = await importTerminalModule();
const cells = (s) => [...s].map((c) => /[가-힣]/.test(c) ? c + '\0' : c).join('');
const target = '/Users/lively/workspace/project/5918/에단_소개장표_초안_v1.md';
let pass = 0;
async function t(name, fn) { await fn(); pass++; console.log('ok ' + name); }

await t('E1 설명 뒤에서 잘린 경로 — 자체 길이가 창보다 짧아도 공백을 넣지 않는다', () => {
  const rows = [cells('  프로젝트 5918 에단 소개장표 초안 (' + target.slice(0, -9)), cells('  ' + target.slice(-9) + ')')];
  const cols = rows[0].length;
  assert.equal(m.urlAtCell(rows, [false, false], 1, 3, cols), target);
  assert.equal(m.urlAtCell(rows, [false, false], 0, rows[0].indexOf('/Users'), cols), target);
});

await t('E2 한글·밑줄·영문 경계와 오른쪽 한 칸 여백 — 클릭과 밑줄 모두 원래 경로', () => {
  for (let cut = 1; cut < target.length; cut++) {
    for (const margin of [0, 1]) {
      const rows = [cells('  파일 (' + target.slice(0, cut)), cells('  ' + target.slice(cut) + ')')];
      const cols = rows[0].length + margin;
      assert.equal(m.urlAtCell(rows, [false, false], 1, 2, cols), target);
      assert.equal(m.urlSpansAt(rows, [false, false], 1, cols)[0].url, target);
    }
  }
});

await t('E3 실제 공백에서 낱말 줄바꿈 — 충분한 오른쪽 여백은 공백 유지', () => {
  const a = cells('/work/shared/project/7/데모데이');
  const b = cells('  발표덱/원준수정/a.html 입니다');
  assert.equal(m.urlAtCell([a, b], [false, false], 1, 3, a.length + 3), '/work/shared/project/7/데모데이 발표덱/원준수정/a.html');
});

await t('E4 한 줄 경로의 실제 공백은 그대로', () => {
  const p = '/work/shared/project/7/발표 자료.html';
  assert.equal(m.urlAtCell([cells(p)], [false], 0, 2, 120), p);
});

let asks = [];
const originalFetch = globalThis.fetch;
function mockFetch(statusOf) {
  asks = [];
  globalThis.fetch = async (url, opts) => {
    asks.push({ url, opts });
    const u = new URL(url, 'https://test');
    const status = statusOf(u.searchParams.get('path'));
    if (status instanceof Error) throw status;
    return { status };
  };
}
const a = '/w/project/5918/초안_v1.md', b = '/w/project/5918/초안 _v1.md';
try {
  await t('E5 공백 없는 파일만 존재하면 그 파일 선택 · HEAD로 같은 프로젝트에서만 확인', async () => {
    mockFetch((p) => p === '초안_v1.md' ? 200 : 404);
    assert.equal(await m.resolveWrappedPath([a, b]), a);
    assert.equal(asks.length, 2);
    assert.ok(asks.every(({url, opts}) => new URL(url, 'https://test').pathname === '/api/ui/v6/projects/5918/file' && opts.method === 'HEAD'));
  });
  await t('E6 공백 있는 파일만 존재하면 실제 공백 유지', async () => {
    mockFetch((p) => p === '초안 _v1.md' ? 200 : 404);
    assert.equal(await m.resolveWrappedPath([a, b]), b);
  });
  await t('E7 둘 다 존재하면 다른 파일을 추측해서 열지 않는다', async () => {
    mockFetch(() => 200);
    assert.equal(await m.resolveWrappedPath([a, b]), null);
    assert.deepEqual(await m.probeWrappedPath([a, b]), { path: null, verdict: 'many' });
  });
  await t('E8 후보가 모두 없으면 열지 않는다 — «서버에 아직 없다» 로 가른다(어느 것인지 모르는 것과 다르다)', async () => {
    mockFetch(() => 404);
    assert.equal(await m.resolveWrappedPath([a, b]), null);
    assert.deepEqual(await m.probeWrappedPath([a, b]), { path: null, verdict: 'none' });
  });
  await t('E8b 확인하지 못한 후보가 있으면(403 · 통신 실패) «서버에 없다» 고 말하지 않는다', async () => {
    mockFetch((p) => p === '초안_v1.md' ? 403 : 404);
    assert.deepEqual(await m.probeWrappedPath([a, b]), { path: null, verdict: 'unknown' });
    mockFetch(() => new Error('offline'));
    assert.deepEqual(await m.probeWrappedPath([a, b]), { path: null, verdict: 'unknown' });
    mockFetch((p) => p === '초안_v1.md' ? 200 : 404);
    assert.deepEqual(await m.probeWrappedPath([a, b]), { path: a, verdict: 'one' });
  });
  await t('E9 빈 후보는 요청하지 않는다', async () => {
    mockFetch(() => 200);
    assert.equal(await m.resolveWrappedPath([]), null);
    assert.equal(asks.length, 0);
  });
  for (const status of [403, 500, new Error('offline')]) {
    await t('E10 일부 후보 확인 실패는 유일한 파일로 오인하지 않는다: ' + status, async () => {
      mockFetch((p) => p === '초안_v1.md' ? 200 : status);
      assert.equal(await m.resolveWrappedPath([a, b]), null);
    });
  }
  await t('E11 최대 8개는 확인하고 9개는 요청하지 않는다', async () => {
    const paths = Array.from({length: 9}, (_, i) => '/w/project/5918/a' + i + '.md');
    mockFetch((p) => p === 'a0.md' ? 200 : 404);
    assert.equal(await m.resolveWrappedPath(paths.slice(0, 8)), paths[0]);
    assert.equal(asks.length, 8);
    asks = [];
    assert.equal(await m.resolveWrappedPath(paths), null);
    assert.equal(asks.length, 0);
  });
  await t('E12 상대·상위 경로는 프로젝트 파일 API로 보내지 않는다', async () => {
    mockFetch(() => 200);
    assert.equal(await m.resolveWrappedPath(['docs/a.md', '/w/project/5918/../a.md']), null);
    assert.equal(asks.length, 0);
  });
  await t('E12b 절대 경로 앞부분이 달라도 같은 프로젝트 파일은 한 번만 확인한다', async () => {
    mockFetch(() => 200);
    assert.equal(await m.resolveWrappedPath([a, a.replace('/w/', '/other/'), a]), a);
    assert.equal(asks.length, 1);
  });
  await t('E13 요청이 멎어도 중단되어 끝난다', async () => {
    const set = window.setTimeout, clear = window.clearTimeout;
    let timeout;
    window.setTimeout = (fn, ms) => { assert.equal(ms, 2000); timeout = fn; return 1; };
    window.clearTimeout = () => {};
    globalThis.fetch = (_, opts) => new Promise((_, reject) => opts.signal.addEventListener('abort', () => reject(new Error('aborted'))));
    try {
      const pending = m.resolveWrappedPath([a, b]);
      timeout();
      assert.equal(await pending, null);
    } finally { window.setTimeout = set; window.clearTimeout = clear; }
  });
  await t('E14 줄바꿈 판정 → 존재 확인 → 다른 프로젝트 뷰어까지 실제 공백 있는 파일을 연다 · 연타는 한 번', async () => {
    const oldParent = window.parent, oldOpen = window.open;
    const opened = [];
    window.parent = window;
    window.open = (url) => opened.push(url);
    location.origin = 'https://test';
    mockFetch((p) => p === '초안 _v1.md' ? 200 : 404);
    const rows = ['  description (' + a.slice(0, -6), '  ' + a.slice(-6) + ')'];
    const clicked = m.urlAtCell(rows, [false, false], 1, 3, rows[0].length);
    assert.equal(clicked, a);
    try {
      m.openPathFromTerminal(clicked);
      m.openPathFromTerminal(clicked);
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(asks.length, 2);
      assert.equal(opened.length, 1);
      assert.equal(new URLSearchParams(new URL(opened[0]).hash.split('?')[1]).get('path'), 'project/5918/초안 _v1.md');
    } finally { window.parent = oldParent; window.open = oldOpen; }
  });
  await t('E15 확장자를 포함한 모든 글자 경계에서 실제 파일 확인 후 같은 뷰어 주소를 연다', async () => {
    const oldParent = window.parent, oldOpen = window.open;
    let opened;
    window.parent = window;
    window.open = (url) => { opened = url; };
    mockFetch((p) => p === target.split('/').pop() ? 200 : 404);
    try {
      for (let cut = 1; cut < target.length; cut++) {
        opened = undefined;
        const rows = [cells('  설명 (' + target.slice(0, cut)), cells('  ' + target.slice(cut) + ')')];
        m.openPathFromTerminal(m.urlAtCell(rows, [false, false], 1, 2, rows[0].length));
        await new Promise((resolve) => setImmediate(resolve));
        assert.ok(opened, 'cut=' + cut);
        assert.equal(new URLSearchParams(new URL(opened).hash.split('?')[1]).get('path'), 'project/5918/' + target.split('/').pop());
      }
    } finally { window.parent = oldParent; window.open = oldOpen; }
  });
} finally { globalThis.fetch = originalFetch; }
console.log(pass + ' wrapped path scenarios passed');
