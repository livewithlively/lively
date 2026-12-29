//  글자 아이콘(#6920) — ① 화면 코드에 아이콘으로 적은 글자는 el() 의 glyph 로 적는다(text 로 적으면 글꼴마다 다른 글자가 그대로 선다).
//   ② el() 의 text 와 자식은 글을 바꾸지 않는다. 사람이 쓴 이름과 문서의 굵은 글 · 링크가 저장할 때 사라지던 자리다.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { buildSync } from 'esbuild';
import ts from 'typescript';
import { dumpDom, findChrome, readOut, WAIT_FOR_PAGE_RESULT_PATH } from './headless-chrome.mjs';

const GLYPH = '✕×✖⨯+＋⋯⋮▾▼⌄▴▲⌃▸›◂‹→←↑↓↗⤢⛶⟳↻↺⬆⬇⏎↵▶►✎⚙✓✔🔍📁📄🔗📎🗑🖥💻■';
const WHOLE = new RegExp(`^\\s*[${GLYPH}]\\uFE0F?\\s*$`, 'u');
const LEAD = /^\s*[＋+←‹⬆⬇⚙✎🔗📎📁📄🖥💻🔍⟳↻▶▸▾🗑]️?\s?(?=[^\s\d]).+$/su, TRAIL = /^.*\S\s[→↗▾▴›⏎]\s*$/su;
//  대화와 터미널을 흉내 낸 줄에서는 글자가 내용이다(프롬프트 · 단축키 안내).
const CONTENT = /(^|[\s'"`])(tui|livc|xterm|kbd|key|mono)/;
const literals = (e) => {
  if (ts.isParenthesizedExpression(e)) return literals(e.expression);
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return [e.text];
  if (!ts.isConditionalExpression(e)) return null;
  const a = literals(e.whenTrue), b = literals(e.whenFalse);
  return a && b ? [...a, ...b] : null;
};
const found = [];
const files = execFileSync('git', ['ls-files', 'web', 'apps/builtin'], { encoding: 'utf8' }).split('\n').filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
for (const file of files) {
  const source = readFileSync(file, 'utf8');
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const visit = (node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'el' && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) {
      const tag = node.arguments[0].text, attrs = node.arguments[1];
      const prop = (name) => attrs && ts.isObjectLiteralExpression(attrs) ? attrs.properties.find((p) => ts.isPropertyAssignment(p) && p.name.getText(sf) === name)?.initializer : undefined;
      const value = prop('text') ?? (node.arguments.length === 3 ? node.arguments[2] : undefined);
      const wide = ['button', 'a', 'summary', 'span'].includes(tag);
      if (value && (wide || ['i', 'b', 'em', 'strong', 'div', 'label'].includes(tag)) && !CONTENT.test(prop('class')?.getText(sf) || '')) {
        const bad = literals(value)?.find((t) => WHOLE.test(t) || (wide && (LEAD.test(t) || TRAIL.test(t))));
        if (bad) found.push(`${file}:${sf.getLineAndCharacterOfPosition(value.getStart(sf)).line + 1}  ${bad}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
}
assert.deepEqual(found, [], "아이콘 글자는 text 대신 glyph 로 적는다 — el('button', { glyph: '＋ 추가' })");

const chrome = findChrome();
assert.ok(chrome, '글자 아이콘의 실제 브라우저 검증에는 크롬이 필요합니다.');
const code = buildSync({ stdin: { resolveDir: process.cwd(), contents: "export {el} from './web/lib/dom.ts';export {setGlyph} from './web/lib/glyph-icon.ts';export {renderInline} from './web/lib/markdown.ts';export {inlineDomToMd} from './web/editor/serialize.ts'" }, bundle: true, format: 'iife', globalName: 'M', write: false }).outputFiles[0].text;
const html = `<!doctype html><meta charset="utf-8"><img id="pending" src="${WAIT_FOR_PAGE_RESULT_PATH}" alt="" hidden><pre id="out">PENDING</pre><script>${code.replaceAll('</script', '<\\/script')}</script><script>
const out={};try{
 const {el,setGlyph,renderInline,inlineDomToMd}=M;
 out.names=['+alpha','📁자료','설계 → 구현 →','→','✓'].map(t=>[t,el('span',{text:t}).textContent,el('button',{text:t}).textContent,el('a',{},t).textContent]);
 out.docs=['a **✓** b','**+**','[더 보기 →](https://a.example/)','[↗](https://a.example/)','*→*'].map(t=>{const h=document.createElement('p');h.append(...[renderInline(t)].flat());return [t,inlineDomToMd(h)];});
 const x=el('button',{glyph:'✕',type:'button'}),add=el('button',{glyph:'＋ 추가'}),mix=el('span',{glyph:['+alpha','▾']});
 out.icons=[x.querySelectorAll('svg').length,x.getAttribute('aria-label'),add.querySelectorAll('svg').length,add.textContent,mix.querySelectorAll('svg').length,mix.textContent];
 setGlyph(x,'접기');out.renamed=[x.textContent,x.getAttribute('aria-label')];
 const own=el('button',{glyph:'✕','aria-label':'태그 빼기'});out.own=own.getAttribute('aria-label');
}catch(e){out.error=String(e&&e.stack||e)}
document.getElementById('out').textContent=JSON.stringify(out)+'END'+'RESULT';document.getElementById('pending').removeAttribute('src');
</script>`;
const result = readOut(await dumpDom(chrome, { html, prefix: 'glyph-literals-', serve: true, realTime: true }));
assert.ok(result.text, result.out);
const v = JSON.parse(result.text);
assert.equal(v.error, undefined, v.error);
for (const [want, ...got] of v.names) for (const g of got) assert.equal(g, want, '사람이 쓴 이름은 그대로 보인다');
for (const [want, got] of v.docs) assert.equal(got, want, '문서의 글자는 다시 저장해도 그대로다');
assert.deepEqual(v.icons, [1, '닫기', 1, '추가', 1, '+alpha']);
assert.deepEqual(v.renamed, ['접기', null], '글자가 바뀌면 붙여 준 이름도 거둔다');
assert.equal(v.own, '태그 빼기');
console.log('글자 아이콘: 코드에 적은 것만 그림이 되고, 사람이 쓴 글은 그대로다');
