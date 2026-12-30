import { capabilityRules, classes, directDbTools, knownDynamic, routeRules } from "./pair-reasons.mjs";

function indexRules(groups, issues) {
  const byName = new Map();
  for (const { names, kind, why, related = [] } of groups) {
    if (!Object.hasOwn(classes, kind) || !why.trim() || !names.length) issues.push({ issue: "invalid-reason", kind });
    for (const name of names) {
      if (byName.has(name)) issues.push({ issue: "duplicate-reason", name });
      byName.set(name, { kind, why, related });
    }
  }
  return byName;
}

function unique(rows, issue, issues) {
  const seen = new Set();
  for (const { name } of rows) {
    if (seen.has(name)) issues.push({ issue, name });
    seen.add(name);
  }
  return seen;
}

function summarize(rows) {
  const out = {};
  for (const row of rows) {
    const key = row.kind ?? "unclassified";
    out[key] = (out[key] ?? 0) + 1;
  }
  return out;
}

// 이름·주소가 같다는 사실만으로 호출자·권한·결과가 같은 것으로 처리하지 않는다.
// 사유 표는 노출 여부에 영향을 주지 않는다. 새 화면 전용 기능은 개별로 검토한다.
export function checkPairs(registry, http, { caps = capabilityRules, direct = routeRules } = {}) {
  const issues = [];
  const rules = indexRules(caps, issues), paths = indexRules(direct, issues);
  const features = [...registry, ...http.enterprise];
  const seen = unique(features, "duplicate-capability", issues);
  const endpoints = features.flatMap(f => (f.rest || []).map(name => ({ name })));
  const mounted = unique([...endpoints, ...http.routes], "duplicate-mount", issues);
  const api = [], paired = new Set(), mcpOnly = [];
  for (const { name, rest, mcp } of features) {
    if (!rest?.length) {
      issues.push({ issue: mcp ? "missing-api" : "no-entry", name });
      if (mcp) mcpOnly.push(name);
    } else if (mcp) paired.add(name);
    else {
      const rule = rules.get(name);
      if (!rule) issues.push({ issue: "unclassified-http", name });
      api.push({ name, rest, ...rule });
    }
  }
  for (const [name, rule] of rules) {
    if (!seen.has(name)) issues.push({ issue: "unknown-capability", name });
    else if (paired.has(name)) issues.push({ issue: "stale-exception", name });
    for (const target of rule.related) if (!paired.has(target))
      issues.push({ issue: "missing-related-tool", name, target });
  }
  const routes = http.routes.map(row => {
    const rule = paths.get(row.name);
    if (!rule || rule.kind === "fallback") issues.push({ issue: "unclassified-route", name: row.name });
    return { ...row, ...rule };
  });
  const fallbackNames = unique(http.fallbacks, "duplicate-fallback", issues);
  for (const name of fallbackNames) if (!mounted.has(name)) issues.push({ issue: "no-fallback-target", name });
  for (const [name, rule] of paths) {
    const found = rule.kind === "fallback" ? fallbackNames.has(name) : routes.some(r => r.name === name);
    if (!found) issues.push({ issue: "unknown-route", name });
  }
  const dbOnly = unique(http.db, "duplicate-db-tool", issues);
  for (const name of dbOnly) {
    if (seen.has(name)) issues.push({ issue: "duplicate-db-tool", name });
    if (!directDbTools.has(name)) issues.push({ issue: "unclassified-db-tool", name });
  }
  const dynamic = http.dynamic.map(row => ({ ...row, kind: knownDynamic(row) }));
  for (const row of dynamic) if (!row.kind) issues.push({ issue: "unclassified-dynamic", ...row });
  // 별도 등록된 DB 도구는 SQL·열 접근·감사 규칙까지 확인한 뒤에만 다룬다.
  const counts = {
    core: registry.length, enterprise: http.enterprise.length, paired: paired.size, mcpOnly: mcpOnly.length,
    httpOnly: api.length, httpOnlyPaths: api.reduce((n, r) => n + r.rest.length, 0),
    reasons: summarize(api), direct: routes.length, directReasons: summarize(routes),
    fallbacks: http.fallbacks.length, dynamic: dynamic.length, dbTools: dbOnly.size,
  };
  return { issues, counts, httpOnly: api, direct: routes, mcpOnly, db: http.db,
    fallbacks: http.fallbacks, dynamic };
}
