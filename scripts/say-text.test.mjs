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

test('함수나 자료를 거쳐 그리는 글에도 대괄호가 남지 않는다', () => {
  //  text: 리터럴만 보면 emptyBox({ text: '…[관리]…' })나 empty(touchText('…')) 처럼 건너 그리는 자리를 놓친다(세션 목록에서 실제로 새었다).
  //  대괄호 글이 어느 이름(속성 · 변수 · 함수 · 몇 번째 인자)에 담기는지 모으고, 그 이름을 say 없이 그리는 자리를 찾는다. 이름은 같은 파일이거나 import 로 이어질 때만 같다고 본다.
  const dir = fileURLToPath(root), files = execFileSync('git', ['ls-files', 'web', 'apps/builtin'], { cwd: dir }).toString().split('\n').filter((f) => f.endsWith('.ts') && !/\.test\.|\/server\/|\.d\.ts|\/standalone\//.test(f));
  const has = (t) => t !== null && /[가-힣]/.test(t) && names(t).some((x) => /^[가-힣＋+✨]/.test(x));
  const lit = (n) => (ts.isStringLiteralLike(n) ? n.text : ts.isTemplateExpression(n) ? n.head.text + n.templateSpans.map((s) => '0' + s.literal.text).join('') : null);
  const P = new Map(files.map((f) => [f, ts.createSourceFile(f, readFileSync(new URL(f, root), 'utf8'), ts.ScriptTarget.Latest, true)]));
  //  import { a as b } from './x.js' → 이 파일의 b 는 x.ts 의 a. 다시 내보내기(core.js 따위)는 이름이 같으므로 이름만 본다.
  const imports = new Map([...P].map(([f, sf]) => [f, new Map(sf.statements.filter((s) => ts.isImportDeclaration(s) && s.importClause?.namedBindings && ts.isNamedImports(s.importClause.namedBindings)).flatMap((s) => s.importClause.namedBindings.elements.map((e) => [e.name.text, (e.propertyName ?? e.name).text])))]));
  const same = (f, name, from) => from.has(f) || (imports.get(f).has(name) && from.size > 0);
  const add = (m, k, f) => (m.get(k) ?? m.set(k, new Set()).get(k)).add(f);
  const props = new Map(), vars = new Set(), funcs = new Map(), args = new Map();
  //  그 이름을 선언한 자리(가장 가까운 묶음의 const · let) — 같은 파일의 다른 함수가 같은 이름을 쓴다.
  const declOf = (id) => { for (let g = id.parent; g; g = g.parent) for (const st of g.statements ?? []) if (ts.isVariableStatement(st)) for (const d of st.declarationList.declarations) if (d.name.getText() === id.text) return d; return null; };
  const nameOf = (g) => g?.name?.getText() ?? (g?.parent && (ts.isVariableDeclaration(g.parent) || ts.isPropertyAssignment(g.parent)) ? g.parent.name.getText() : null);
  const through = (p) => ts.isConditionalExpression(p) || (ts.isBinaryExpression(p) && p.operatorToken.kind !== ts.SyntaxKind.EqualsToken) || ts.isParenthesizedExpression(p) || ts.isAsExpression(p) || ts.isTemplateSpan(p) || ts.isTemplateExpression(p) || ts.isArrayLiteralExpression(p) || (ts.isCallExpression(p) && /(^|\.)(touchText|filter|join|concat)$/.test(p.expression.getText()));
  const argOf = (f, call, i, tail) => { const nm = call.expression.text, to = imports.get(f).get(nm); add(args, `${to ?? nm}#${i}${tail}`, to ? '*' : f); };
  for (const [f, sf] of P) {
    const w = (n) => {
      if (has(lit(n))) {
        let c = n, p = n.parent; while (p && through(p)) { c = p; p = p.parent; }
        if (ts.isPropertyAssignment(p)) { const k = p.name.getText().replace(/['"]/g, ''); if (!/^(title|text)$/.test(k)) add(props, k, f);   // title · text 는 사람이 지은 이름 · 사람이 쓴 글과 겹친다
          const o = p.parent, q = o.parent; if (ts.isCallExpression(q) && ts.isIdentifier(q.expression)) argOf(f, q, q.arguments.indexOf(o), '.' + k); }
        else if (ts.isVariableDeclaration(p)) vars.add(p);
        else if (ts.isBinaryExpression(p) && ts.isIdentifier(p.left)) { const d = declOf(p.left); if (d) vars.add(d); }
        else if (ts.isCallExpression(p) && ts.isIdentifier(p.expression)) argOf(f, p, p.arguments.indexOf(c), '');
        else if (ts.isReturnStatement(p) || ts.isArrowFunction(p)) { let g = p; while (g && !ts.isFunctionLike(g)) g = g.parent; const nm = nameOf(g); if (nm) add(funcs, nm, f); }
      }
      ts.forEachChild(n, w);
    };
    w(sf);
  }
  const SAID = /^(uiText|say\w*|withCode|told|md|renderMarkdown|renderInline|stepsList|el)$/;
  const bad = [];
  for (const [f, sf] of P) {
    const at = (n) => `${f}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}`;
    //  이 이름이 감싼 함수의 몇 번째 인자인가 — 그 자리에 대괄호 글을 넘긴 곳이 있는가.
    const given = (id, tail) => {
      for (let g = id.parent; g; g = g.parent) if (ts.isFunctionLike(g)) {
        const i = g.parameters.findIndex((q) => q.name.getText() === id.text);
        if (i < 0) continue;
        const from = args.get(`${nameOf(g)}#${i}${tail}`), out = [g, g.parent?.parent?.parent].some((x) => x?.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) || new RegExp(`export \\{[^}]*\\b${nameOf(g)}\\b`).test(sf.text);
        return !!from && (from.has(f) || (out && from.has('*')));
      }
      return false;
    };
    const carries = (e) => {
      if (has(lit(e))) return true;
      if (ts.isFunctionLike(e) || ts.isObjectLiteralExpression(e)) return false;
      if (ts.isConditionalExpression(e)) return carries(e.whenTrue) || carries(e.whenFalse);
      if (ts.isPropertyAccessExpression(e)) return !!props.get(e.name.text)?.has(f) || (ts.isIdentifier(e.expression) && given(e.expression, '.' + e.name.text));
      if (ts.isCallExpression(e)) {
        const nm = e.expression.getText().split('.').pop();
        if (SAID.test(nm)) return false;
        if (ts.isIdentifier(e.expression) && funcs.has(nm) && same(f, nm, funcs.get(nm))) return true;
        //  다른 부품에 넘긴 글은 그 부품 안에서 본다(위의 args) — 여기서는 글을 그대로 돌려주는 것만 들여다본다.
        return /^(touchText|String|filter|join|concat|replace|trim)$/.test(nm) && (e.arguments.some(carries) || (ts.isPropertyAccessExpression(e.expression) && carries(e.expression.expression)));
      }
      if (ts.isIdentifier(e)) {
        const d = declOf(e); if (d) return vars.has(d);
        return given(e, '');
      }
      return !!ts.forEachChild(e, (k) => carries(k) || undefined);
    };
    const w = (n) => {
      if (ts.isCallExpression(n) && n.expression.getText() === 'el') {
        const tag = lit(n.arguments[0]) ?? '', attrs = n.arguments[1] && ts.isObjectLiteralExpression(n.arguments[1]) ? n.arguments[1] : null;
        for (const p of attrs?.properties ?? []) if (ts.isPropertyAssignment(p) && /^(text|title|placeholder|'aria-label')$/.test(p.name.getText()) && !(p.name.getText() === 'text' && /^(option|textarea|title|style|input)$/.test(tag)) && carries(p.initializer)) bad.push(at(p));
        for (const k of n.arguments.slice(attrs ? 2 : 1)) if (carries(k)) bad.push(at(k));
      }
      if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && /\.(textContent|innerText|title|placeholder)$/.test(n.left.getText()) && carries(n.right)) bad.push(at(n));
      if (ts.isCallExpression(n) && /^(window\.)?(confirm|alert|prompt)$/.test(n.expression.getText()) && n.arguments.some(carries)) bad.push(at(n));
      ts.forEachChild(n, w);
    };
    w(sf);
  }
  //  예시로 적은 제목 형식("[제품] 결정 한 줄")은 단추 이름이 아니다.
  assert.deepEqual([...new Set(bad)].filter((x) => !x.startsWith('apps/builtin/distill/ui/distillers.ts')), []);
});
