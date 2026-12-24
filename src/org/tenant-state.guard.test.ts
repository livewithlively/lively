// 모듈 전역에 바뀌는 값을 새로 두면 걸린다(#4038).
//  한 프로세스가 여러 워크스페이스를 맡는 배포가 있다. 워크스페이스마다 다른 값(설정 · 정책 · 연결 · 구성원 id 나 이름으로 찾는 것)은
//  tenant-context.ts 의 perTenantState 로 둔다. 그 밖의 것만 tenant-state.allow.txt 에 까닭에 맞는 묶음 아래 적는다.
//  소스를 문법으로 읽는다(저장소 루트에서 돈다). 실행: npm run build && node --test dist/org/tenant-state.guard.test.js
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import ts from "typescript";

/** 만든 뒤 바뀌지 않거나, 부르는 문맥을 따라가는 것. */
const FIXED = /^(RegExp|URL|Error|TextEncoder|TextDecoder|Intl\..+|AsyncLocalStorage)$/;
/** 안에 기억을 쥔 것을 돌려주는 함수의 이름. */
const MAKES = /^(create(?!Require$)|make|once|memo|lazy|cache|debounce|throttle)|(Memo|ByKey|Cache|Queue|Serializer)$/i;
const PER_WORKSPACE = new Set(["perTenantState", "tenantTtlCache"]);
const CHANGES = new Set(["set", "add", "delete", "clear", "push", "pop", "shift", "unshift", "splice", "sort", "fill", "reverse"]);

/** 맨 바깥에 선언한 것 가운데 바뀔 수 있는 것의 이름 — `let`, `new …`, 기억을 만드는 함수, 이 파일이 고치는 표와 목록. */
function moduleState(source: string): string[] {
  const file = ts.createSourceFile("x.ts", source, ts.ScriptTarget.Latest, false), changed = new Set<string>();
  const inner = (n: ts.Expression): ts.Expression => ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n) || ts.isNonNullExpression(n) ? inner(n.expression) : n;
  const mark = (n: ts.Expression): void => { const at = inner(n); if (at !== n && ts.isIdentifier(at)) changed.add(at.text); };
  const visit = (n: ts.Node): void => {
    if (ts.isBinaryExpression(n) && n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && n.operatorToken.kind <= ts.SyntaxKind.LastAssignment) mark(n.left);
    else if (ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) { if (n.operator === ts.SyntaxKind.PlusPlusToken || n.operator === ts.SyntaxKind.MinusMinusToken) mark(n.operand); }
    else if (ts.isDeleteExpression(n)) mark(n.expression);
    else if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
      const to = n.expression.name.text === "assign" ? n.arguments[0] : CHANGES.has(n.expression.name.text) ? inner(n.expression) : undefined;
      if (to && ts.isIdentifier(to)) changed.add(to.text);
    }
    ts.forEachChild(n, visit);
  };
  visit(file);
  const bare = (n: ts.Expression): ts.Expression => ts.isAsExpression(n) || ts.isSatisfiesExpression(n) || ts.isParenthesizedExpression(n) || ts.isNonNullExpression(n) ? bare(n.expression) : n;
  const holds = (init: ts.Expression | undefined, name: string): boolean => {
    if (!init) return false;
    const n = bare(init);
    if (ts.isNewExpression(n)) { const of = n.expression.getText(file); return /^(Weak)?(Map|Set)$/.test(of) ? !n.arguments?.length || changed.has(name) : !FIXED.test(of); }
    if (ts.isConditionalExpression(n)) return holds(n.whenTrue, name) || holds(n.whenFalse, name);
    if (ts.isBinaryExpression(n)) return holds(n.left, name) || holds(n.right, name);
    if (ts.isCallExpression(n)) { const f = bare(n.expression); if (ts.isArrowFunction(f) || ts.isFunctionExpression(f)) return true; const of = ts.isIdentifier(f) ? f.text : ts.isPropertyAccessExpression(f) ? f.name.text : ""; return MAKES.test(of) && !PER_WORKSPACE.has(of); }
    if (ts.isObjectLiteralExpression(n)) return !n.properties.length || changed.has(name);
    if (ts.isArrayLiteralExpression(n)) return !n.elements.length || changed.has(name);
    return false;
  };
  const names = (n: ts.BindingName): string[] => ts.isIdentifier(n) ? [n.text] : n.elements.flatMap((e) => ts.isBindingElement(e) ? names(e.name) : []);
  return file.statements.flatMap((s) => ts.isVariableStatement(s) ? s.declarationList.declarations.flatMap((d) =>
    names(d.name).filter((name) => !(s.declarationList.flags & ts.NodeFlags.Const) || holds(d.initializer, name))) : []);
}

const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name);
  if (e.isDirectory()) return ["node_modules", "ui", "__fixtures__"].includes(e.name) ? [] : files(p);
  return e.name.endsWith(".ts") && !e.name.endsWith(".test.ts") ? [p] : [];
});

test("모듈 전역의 바뀌는 값은 모두 까닭이 적혀 있다", () => {
  const allowed = new Set(readFileSync("src/org/tenant-state.allow.txt", "utf8").split("\n").filter((l) => l && !l.startsWith("#")).map((l) => l.split(" ", 2).join(" ")));
  const found = [...files("src"), ...files("apps/builtin")].flatMap((f) => { const at = f.split(path.sep).join("/"); return allowed.has(`${at} *`) ? [] : moduleState(readFileSync(f, "utf8")).map((name) => `${at} ${name}`); });
  assert.ok(found.length > 300, `배선: 훑지 못했다(${found.length}곳)`);
  assert.deepEqual(found.filter((x) => !allowed.has(x)), [], [
    "모듈 전역에 바뀌는 값이 새로 생겼다.",
    "  워크스페이스마다 다른 값이면: src/org/tenant-context.ts 의 perTenantState 로 둔다.",
    "  아니면: src/org/tenant-state.allow.txt 의 까닭에 맞는 묶음 아래 «경로 이름» 한 줄을 더한다(옮긴 것이면 그 줄의 경로를 고친다).",
  ].join("\n"));
});

test("찾아내는 꼴과 넘기는 꼴", () => {
  const hit: Array<[string, string]> = [
    ["let cache: { at: number } | null = null;", "cache"], ["export let later: string;", "later"], ["let a = 1, b = 2;", "a b"], ["let { x, y: [z] } = f();", "x z"],
    ["const m = new Map<string, { v: Set<string> }>();", "m"], ["const memo: Record<string, number> = {};", "memo"], ["export const hooks: Array<() => void> = [];", "hooks"],
    ["const perMember = new RateWindow(40);", "perMember"], ["const menus = makeMenuMemo(async () => null);", "menus"], ["const line = { ...queue.create() }, gate = createGate();", "gate"],
    ["const recent = livRecentMemo();", "recent"], ["const next = (() => { let n = 0; return () => ++n; })();", "next"], ["const m = on ? new Map() : null;", "m"], ["const m = given ?? new Map();", "m"],
    ["const MS = 5, caps = new Map<string, number>(), seen = new Set();", "caps seen"], ["const last = { at: 0 };\nfunction f() { last.at = 1; }", "last"], ["const busy = { n: 0 };\nfunction f() { busy.n++; }", "busy"],
    ["const list = [1];\nfunction f() { list.push(2); }", "list"], ["const T = new Map([[1, 2]]);\nfunction f() { T.set(3, 4); }", "T"], ["const s = { v: 1 };\nfunction f() { Object.assign(s, { v: 2 }); }", "s"],
    ["// 홀수 개의 ` 가 앞에 있어도\nconst SCRIPT = `let inside = 0;`;\nlet outside = 0;", "outside"],
  ];
  const miss = ["const state = perTenantState(() => new Map<string, string>());", "const ttl = tenantTtlCache<number>(5, () => 0);", "const NAMES = new Set([\"a\"]);", "const TABLE = { a: 1, b: [2] };", "const TTL_MS = 5_000;",
    "function f() { let inner = 0; const m = new Map(); return [inner, m]; }", "const f = (): Map<string, string> => new Map();", "const RE = new RegExp(\"a\");", "const SCRIPT = `\nlet inside = 0;\n`;", "class C { static n = 0; }"];
  for (const [source, names] of hit) assert.equal(moduleState(source).join(" "), names, source);
  for (const source of miss) assert.deepEqual(moduleState(source), [], source);
});
