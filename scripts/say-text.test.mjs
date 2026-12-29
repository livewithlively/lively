// 화면 문장 속의 단추 이름(#6894) — web/lib/say.ts. 코드의 [이름]이 화면에서는 대괄호 없이 굵은 글자가 된다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import ts from 'typescript';

const root = new URL('../', import.meta.url);
//  글자만 담는 작은 document — 구조(어느 조각이 이름인가)와 글만 본다.
class N { constructor(tag) { this.tag = tag; this.kids = []; this.own = ''; this.className = ''; } append(...k) { this.kids.push(...k); } replaceChildren(...k) { this.kids = k; } set textContent(v) { this.own = String(v); this.kids = []; } get textContent() { return this.own + this.kids.map((k) => k.textContent).join(''); } }
globalThis.document = { createElement: (t) => new N(t), createTextNode: (t) => { const n = new N('#text'); n.own = String(t); return n; } };
const out = await build({ entryPoints: [fileURLToPath(new URL('web/lib/say.ts', root))], bundle: true, format: 'esm', write: false });
const S = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
const names = (t) => S.sayParts(t).filter((p) => p.name).map((p) => p.t);
const shown = (t) => S.sayNode(t).textContent;

test('단추 이름은 대괄호 없이 굵은 조각이 된다', () => {
  const n = S.sayNode('세션이 끝났습니다. [이어서 열기]를 누르세요.');
  assert.equal(n.textContent, '세션이 끝났습니다. 이어서 열기를 누르세요.');
  assert.deepEqual(n.kids.filter((k) => k.tag === 'say-name').map((k) => k.textContent), ['이어서 열기']);
  assert.deepEqual(names('[휴지통]의 [자료] 탭에서 되살릴 수 있습니다.'), ['휴지통', '자료']);
  assert.deepEqual(names('위의 [＋]로 추가할 것을 고르세요.'), ['＋']);
});

test('이름이 없는 글은 글자 하나로 그대로 나온다', () => {
  const n = S.sayNode('저장하지 못했습니다.');
  assert.equal(n.tag, '#text');
  assert.equal(n.textContent, '저장하지 못했습니다.');
  assert.equal(shown(''), '');
  assert.equal(shown(null), '');
});

test('코드 · 좌표 · 링크의 대괄호는 이름이 아니다', () => {
  for (const t of ['tools 는 ["Read", "Edit"] 처럼 적습니다.', 'region 은 [x0, y0, x1, y1] 숫자 넷입니다.', '값은 [1] 입니다.', '[문서](https://lvly.io/help)를 보세요.', '빈 칸 [] 입니다.']) assert.deepEqual(names(t), [], t);
});

test('을(를) · 이(가)를 받침에 맞추고, 이름 뒤에 떨어진 조사를 붙인다', () => {
  assert.equal(shown('[저장]을(를) 누르세요.'), '저장을 누르세요.');
  assert.equal(shown('[다시 보기]을(를) 누르세요.'), '다시 보기를 누르세요.');
  assert.equal(shown('나중에 [주기 다시 열기] 로 이어 갑니다.'), '나중에 주기 다시 열기로 이어 갑니다.');
});

test('앞뒤 공백과 줄바꿈, 문장 끝을 바꾸지 않는다', () => {
  assert.equal(shown(' [다시 시도]를 눌러 보세요.'), ' 다시 시도를 눌러 보세요.');
  assert.equal(shown('로그인하세요.\n[허용]을 누르면 끝납니다.'), '로그인하세요.\n허용을 누르면 끝납니다.');
  assert.equal(shown('브라우저에서 [허용]을 누르세요'), '브라우저에서 허용을 누르세요');
});

test('굵게 할 수 없는 자리는 작은따옴표로 적는다', () => {
  assert.equal(S.sayPlain('[복원]을 누르세요.'), '‘복원’을 누르세요.');
});

test('화면 코드가 대괄호 이름이나 오류 글을 text 로 그리지 않는다', () => {
  //  el(…, { text: '[저장]을 누르세요.' }) 는 대괄호가 글자 그대로 보인다 — say 를 쓴다. 고르는 칸 · 입력칸은 굵은 글자를 담지 못해 뺀다.
  const files = execFileSync('git', ['ls-files', 'web', 'apps/builtin'], { cwd: fileURLToPath(root) }).toString().split('\n')
    .filter((f) => f.endsWith('.ts') && !/\.test\.|\/server\/|\.d\.ts|\/standalone\//.test(f));
  const bad = [];
  for (const f of files) {
    const src = readFileSync(new URL(f, root), 'utf8');
    if (!src.includes('text')) continue;
    const sf = ts.createSourceFile(f, src, ts.ScriptTarget.Latest, true);
    const lit = (n) => (ts.isStringLiteralLike(n) ? n.text : ts.isTemplateExpression(n) ? n.head.text + n.templateSpans.map((s) => '0' + s.literal.text).join('') : null);
    const named = (n) => { const t = lit(n); return (t !== null && /[가-힣]/.test(t) && names(t).length > 0) || !!ts.forEachChild(n, (k) => named(k) || undefined); };
    const walk = (n) => {
      if (ts.isCallExpression(n) && n.expression.getText(sf) === 'el' && n.arguments[1] && ts.isObjectLiteralExpression(n.arguments[1]) && !/^(option|textarea|title|style|input)$/.test(lit(n.arguments[0]) ?? '')) {
        for (const p of n.arguments[1].properties) if (ts.isPropertyAssignment(p) && p.name.getText(sf) === 'text' && named(p.initializer)) bad.push(`${f}:${sf.getLineAndCharacterOfPosition(p.getStart(sf)).line + 1}`);
      }
      ts.forEachChild(n, walk);
    };
    walk(sf);
  }
  assert.deepEqual(bad, []);
});
