// 리터럴·템플릿과 + 연결식을 정적으로 읽는다. 인자로 전달한 SQL, 함수 반환값, 분기·반복으로
// 조립한 문장 등은 놓칠 수 있다. 소스는 실행하지 않으며 이 검사는 실행 시 권한 검사를 대신하지 않는다.
import ts from "typescript";

const sqlAction = /\b(create\s+(?:(?:temp(?:orary)?|unlogged)\s+)?table(?:\s+if\s+not\s+exists)?|alter\s+table(?:\s+if\s+exists)?|drop\s+table(?:\s+if\s+exists)?|insert\s+into|delete\s+from|update|truncate(?:\s+table)?|from|join)\s+(?:only\s+)?((?:[a-z_?][\w$?]*|"[^"]+")(?:\s*\.\s*(?:[a-z_?][\w$?]*|"[^"]+"))?)/gi;
const sqlHint = /\b(?:table|insert|delete|update|truncate|join|from(?!\s+['"]))\b/i;
const spaces = text => text.replace(/[^\n]/g, " ");
const lineAt = (text, offset) => text.slice(0, offset).split("\n").length;
function scanSql(text, start, constants) {
  const clean = text
    .replace(/--[^\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'/g, spaces)
    .replace(/\$\{([^}]*)\}/g, (chunk, name) =>
      (constants.get(name.trim()) ?? "?") + "\n".repeat(lineAt(chunk, chunk.length) - 1));
  const sql = [];
  for (const m of clean.matchAll(sqlAction)) {
    const op = m[1].split(/\s/)[0].toLowerCase();
    const kind = ["create", "alter", "drop"].includes(op) ? op :
      ["from", "join"].includes(op) ? "read" : "write";
    const table = m[2].replace(/\s+/g, "").replace(/^"?public"?\./i, "")
      .split(".").map(part => part.startsWith('"') ? part.slice(1, -1) : part.toLowerCase()).join(".");
    // ON CONFLICT DO UPDATE SET, FOR UPDATE SKIP LOCKED 등은 표 이름을 주지 않는다.
    if (/^(set|skip|of|nowait|where|returning|if|lateral|only|table|on|or|cascade)$/i.test(table)) continue;
    if (op === "update" && !/^\s+(?:(?:as\s+)?\w+\s+)?set\b/i.test(clean.slice(m.index + m[0].length))) {
      // "UPDATE " + makeSql(...)은 대상을 알 수 없는 쓰기다. FOR UPDATE 뒤의 구문은 제외한다.
      if (!/(?:^|;)\s*$/.test(clean.slice(0, m.index)) || !clean.slice(m.index).includes("?")) continue;
    }
    const temporary = /^create\s+temp/i.test(m[1]);
    sql.push({ kind, table: table.includes("?") ? null : table, temporary, line: start + lineAt(clean, m.index) - 1 });
  }
  return sql;
}

function key(node) {
  return node.name && (ts.isIdentifier(node.name) || ts.isStringLiteralLike(node.name)) ? node.name.text : null;
}

// sourceFile.getLineAndCharacterOfPosition은 파일 전체를 다시 나누지 않는다.
// 실행 시점에는 저장소 연결이 실제 SQL을 해석한다. 여기서는 그 연결을 빠뜨린 직접 호출도 검출한다.
// 동적으로 조립된 표와 초기화 절차는 실행 시점의 별도 검사 결과를 사용한다.
function writeReceiver(node, source) {
  for (let p = node.parent; p; p = p.parent) {
    if (ts.isFunctionLike(p) || ts.isStatement(p)) return;
    if (!ts.isCallExpression(p)) continue;
    const call = p.expression;
    if (ts.isPropertyAccessExpression(call) && call.name.text === "query") return call.expression.getText(source);
    if (ts.isIdentifier(call) && ["q", "one", "single"].includes(call.text))
      return p.arguments[0]?.getText(source);
  }
}

export function scanSource(file, text, onWrite) {
  const features = [], sql = [], schedules = [], unresolved = [];
  const provider = /^(?:src\/(?:(?:ee\/)?capabilities|asks\/kinds)\/|apps\/builtin\/[^/]+\/server\/|src\/(?:tools\/db|org\/delivery\/http-tool-presets)\.ts$)/.test(file);
  const exportsTools = ["src/agent-runtime/contract.ts", "src/v6/record/access-spec.ts", "src/apps/manifest.ts"].includes(file);
  const schedule = /(?:\bjobs\s*:|insertCronJobIfAbsent|upsertCronJob|setInterval\s*\()/.test(text);
  if (!provider && !exportsTools && !schedule && !sqlHint.test(text)) return { features, sql, schedules, unresolved };
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, !!onWrite || file === "src/org/delivery/http-tool-presets.ts", ts.ScriptKind.TS);
  const line = node => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
  const constants = new Map();
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement) || !(statement.declarationList.flags & ts.NodeFlags.Const)) continue;
    for (const item of statement.declarationList.declarations) {
      if (item.initializer && ts.isStringLiteralLike(item.initializer) && /^[a-z_][\w]*$/i.test(item.initializer.text))
        constants.set(key(item), item.initializer.text);
      if (exportsTools && ["ACCESS_TOOL", "CONVERSATION_AGENT_TOOL", "CONVERSATION_ASK_TOOL", "APP_CALL_TOOLS"].includes(key(item))) {
        const value = ts.isAsExpression(item.initializer) ? item.initializer.expression : item.initializer;
        for (const member of ts.isArrayLiteralExpression(value) ? value.elements : [value]) {
          if (ts.isStringLiteralLike(member)) features.push({ name: member.text, line: line(member) });
        }
      }
    }
  }
  const literal = node => node && (ts.isStringLiteralLike(node) ? node.text : constants.get(node.getText(source)));
  // 한 처리기가 조회·취소 등 두 이름으로 등록되기도 한다. 정적으로 읽을 수 있는
  // 양쪽 이름은 기록하고, 실행 중 조립하는 쪽은 계속 검토 대상으로 남긴다.
  function featureNames(node) {
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) return featureNames(node.expression);
    if (ts.isConditionalExpression(node)) return [...featureNames(node.whenTrue), ...featureNames(node.whenFalse)];
    return [literal(node)];
  }
  // 문자열을 잇는 + 식에서는 각 조각을 따로 읽으면 표 이름이 사라지거나 같은 쓰기를 두 번 센다.
  // 전체 식을 한 번 읽고, 이름을 해석할 수 없는 곳에는 ?를 남겨 검토 대상으로 보낸다.
  const joined = new WeakSet();
  const isJoin = node => ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken;
  function fragment(node) {
    joined.add(node);
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) return fragment(node.expression);
    if (isJoin(node)) return fragment(node.left) + fragment(node.right);
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isTemplateExpression(node)) return node.getText(source).slice(1, -1);
    return ts.isIdentifier(node) ? (constants.get(node.text) ?? "?") : "?";
  }
  function visit(node) {
    // 응답에서 보여 줄 필드 이름은 도구 등록이 아니다.
    const fieldName = file === "src/org/delivery/http-tool-presets.ts" && ts.isPropertyAssignment(node)
      && ts.isObjectLiteralExpression(node.parent) && (key(node.parent.parent) === "fields" || key(node.parent.parent) === "CLICKUP_TASK_FIELDS");
    if (provider && ts.isPropertyAssignment(node) && key(node) === "name" && !fieldName) {
      for (const name of new Set(featureNames(node.initializer))) {
        if (name) features.push({ name, line: line(node) });
        else unresolved.push({ kind: "feature", line: line(node) });
      }
    }
    if (ts.isCallExpression(node)) {
      const call = node.expression.getText(source).split(".").pop();
      if (provider && (/^rest(?:Only|Read|Work|Runtime)$/.test(call) ||
          (file === "src/capabilities/ai-accounts.ts" && ["login", "write"].includes(call)))) {
        const name = literal(node.arguments[0]);
        if (name) features.push({ name, line: line(node) });
        else unresolved.push({ kind: "helper", line: line(node) });
      }
      if (file === "src/capabilities/member-collect-apps.ts" && call === "fileAppCollect") {
        const app = literal(node.arguments[0]);
        if (app) for (const suffix of ["_collect", "_collect_set", "_connect", "_oauth_complete"])
          features.push({ name: "org_" + app + suffix, line: line(node) });
      }
      if (provider && call === "makeMemberTokenCollect" && node.arguments[0] && ts.isObjectLiteralExpression(node.arguments[0])) {
        const system = literal(node.arguments[0].properties.find(p => key(p) === "system")?.initializer);
        if (system) {
          for (const suffix of ["_collect", "_collect_set"]) features.push({ name: "org_" + system + suffix, line: line(node) });
        } else unresolved.push({ kind: "collector", line: line(node) });
      }
      if (["insertCronJobIfAbsent", "upsertCronJob", "setInterval"].includes(call))
        schedules.push({ call, line: line(node) });
    }
    if (ts.isVariableDeclaration(node) && key(node) === "jobs" && node.initializer && ts.isObjectLiteralExpression(node.initializer)) {
      for (const job of node.initializer.properties) schedules.push({ call: key(job) ?? "?", line: line(job) });
    }
    if (!joined.has(node) && (isJoin(node) || ts.isStringLiteralLike(node) || ts.isTemplateExpression(node))) {
      const raw = isJoin(node) ? fragment(node) : node.getText(source).slice(1, -1);
      if (sqlHint.test(raw)) {
        const refs = scanSql(raw, line(node), constants);
        sql.push(...refs);
        if (onWrite) for (const row of refs) {
          if (row.kind !== "write" || row.temporary || !row.table) continue;
          const receiver = writeReceiver(node, source);
          if (receiver) onWrite({file, table:row.table, line:row.line, receiver});
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return { features, sql, schedules, unresolved };
}
