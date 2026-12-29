// HTTP 직접 등록과 선택 배포 기능을 정적으로 대조한다. 서버나 앱을 실행하지 않는다.
import ts from "typescript";
import { walk } from "./inventory.mjs";

const routeCall = /\b(?:app|router)\s*\.\s*(?:get|post|put|patch|delete|all)\s*\(/;
const supported = new Set(["get", "post", "put", "patch", "delete", "all"]);
const vaultRoutes = "apps/builtin/passwords/server/routes.ts";
const publicPath = "/api/ui/";

function prop(node, name) {
  if (!node || !ts.isObjectLiteralExpression(node)) return;
  return node.properties.find(p => ts.isPropertyAssignment(p) && p.name.text === name)?.initializer;
}

function each(node, visit) {
  visit(node);
  ts.forEachChild(node, child => { each(child, visit); });
}

function literal(node) {
  return node && ts.isStringLiteralLike(node) ? node.text : undefined;
}

// 등록부의 동적 경로는 surface-snapshot으로 따로 검사한다. 정적 문자열과 상수,
// 실행 자료 전송 주소처럼 반복문의 리터럴 배열로 정의된 경로만 여기에서 펼친다.
function values(node, constants) {
  if (!node) return [];
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isIdentifier(node)) return constants.get(node.text) ?? [];
  if (ts.isTemplateExpression(node)) {
    return node.templateSpans.reduce((left, span) => {
      const right = values(span.expression, constants);
      return left.flatMap(prefix => right.map(s => prefix + s + span.literal.text));
    }, [node.head.text]);
  }
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) return values(node.expression, constants);
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const right = values(node.right, constants);
    return values(node.left, constants).flatMap(left => right.map(end => left + end));
  }
  if (ts.isArrayLiteralExpression(node)) return node.elements.flatMap(x => values(x, constants));
  return [];
}

function localPaths(source, exported) {
  const names = new Map(exported);
  const prefixes = new Set();
  each(source, node => {
    // 등록 함수의 호출 인자를 따른다. 중단한 예전 주소가 주석에 남아 있을 수 있다.
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "mountProjectRoutes") {
      const prefix = literal(prop(node.arguments[2], "prefix"));
      if (prefix) prefixes.add(prefix);
    }
    if (ts.isVariableDeclarationList(node) && (node.flags & ts.NodeFlags.Const)) {
      for (const item of node.declarations) {
        if (!ts.isIdentifier(item.name)) continue;
        const found = values(item.initializer, names);
        if (found.length) names.set(item.name.text, found);
      }
    }
  });
  if (prefixes.size) names.set("prefix", [...prefixes]);
  return names;
}

function directRoutes(source, exported, result) {
  const file = source.fileName;
  const line = node => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
  const names = localPaths(source, exported);
  function visit(node, scope) {
    if (ts.isForOfStatement(node) && ts.isVariableDeclarationList(node.initializer)) {
      const item = node.initializer.declarations[0].name;
      const rows = ts.isAsExpression(node.expression) ? node.expression.expression : node.expression;
      if (ts.isArrayBindingPattern(item) && ts.isArrayLiteralExpression(rows)) {
        const inner = new Map(scope);
        for (const [i, arg] of item.elements.entries()) {
          const options = rows.elements.flatMap(row => ts.isArrayLiteralExpression(row) ? values(row.elements[i], scope) : []);
          if (arg.name && options.length) inner.set(arg.name.text, options);
        }
        visit(node.statement, inner);
        return;
      }
    }
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const direct = ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)
        && ["app", "router"].includes(callee.expression.text);
      const vault = file === vaultRoutes && ts.isIdentifier(callee);
      const verb = direct ? callee.name.text : vault ? callee.text : "";
      if (supported.has(verb)) {
        const arg = node.arguments[0];
        const found = values(arg, scope);
        const ref = { file, line: line(node) };
        if (!found.length) {
          // 등록부의 마운트, 동적 주소, 다른 영역의 정규식 등을 임의로 분류하지 않는다.
          result.dynamic.push({ ...ref, method: verb.toUpperCase(), expression: arg?.getText(source).slice(0, 90) });
        }
        for (const raw of found) {
          const path = vault ? scope.get("VAULT_BASE")?.[0] + raw : raw;
          if (!path.startsWith(publicPath)) continue;
          const route = { ...ref, name: verb.toUpperCase() + " " + path };
          const handler = node.arguments.at(-1);
          if (handler && ts.isIdentifier(handler) && handler.text === "eeRequired") result.fallbacks.push(route);
          else result.routes.push(route);
        }
      }
    }
    ts.forEachChild(node, child => { visit(child, scope); });
  }
  visit(source, names);
}

function extraCapabilities(source, result) {
  const file = source.fileName;
  each(source, node => {
    if (!ts.isObjectLiteralExpression(node)) return;
    const name = literal(prop(node, "name"));
    if (!name) return;
    const ref = { file, name, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1 };
    if (file === "src/tools/db.ts" && prop(node, "handler")) {
      result.db.push(ref);
      return;
    }
    const expose = prop(node, "expose");
    if (!expose) return;
    const mounts = prop(expose, "rest");
    const rest = mounts && ts.isArrayLiteralExpression(mounts) ? mounts.elements.flatMap(mount => {
      const paths = prop(mount, "paths"), method = literal(prop(mount, "method"));
      if (!paths || !ts.isArrayLiteralExpression(paths) || !method) return [];
      return paths.elements.map(literal).filter(Boolean).map(path => method + " " + path);
    }) : [];
    result.enterprise.push({ ...ref, rest, mcp: prop(expose, "mcp")?.kind === ts.SyntaxKind.TrueKeyword });
  });
}

export function httpDeclarations(visitFiles) {
  const result = { routes: [], dynamic: [], fallbacks: [], enterprise: [], db: [] };
  const pages = [], exported = new Map();
  visitFiles((file, text) => {
    const extra = file.startsWith("src/ee/capabilities/") || file === "src/tools/db.ts";
    const direct = file === vaultRoutes || routeCall.test(text);
    const hasPaths = /export\s+const\s+[A-Z_]+\s*=\s*["'`]\/api\/ui\//.test(text);
    if (!extra && !direct && !hasPaths) return;
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
    if (extra) extraCapabilities(source, result);
    if (hasPaths) {
      for (const statement of source.statements) {
        if (!ts.isVariableStatement(statement) || !(statement.declarationList.flags & ts.NodeFlags.Const)) continue;
        for (const decl of statement.declarationList.declarations) {
          const path = literal(decl.initializer);
          if (!path?.startsWith(publicPath) || !ts.isIdentifier(decl.name) || !/^[A-Z_]+$/.test(decl.name.text)) continue;
          const name = decl.name.text;
          if (exported.has(name) && exported.get(name)[0] !== path) throw new Error("주소 상수 충돌 " + name);
          exported.set(name, [path]);
        }
      }
    }
    if (direct) pages.push(source);
  });
  for (const source of pages) directRoutes(source, exported, result);
  return result;
}

export function collectHttp(root) {
  return httpDeclarations(visit => {
    walk(root, "src", visit);
    walk(root, "apps/builtin", visit);
  });
}
