// 기동 중인 웍스와 관리형 서비스는 선택 입력이다. 공개 저장소에 실데이터를 넣지 않는다.
// installed: [{ id, kind, version, builtinVersion, enabled, tables: string[], tools: string[] }]
export function compareReference(result, reference, installed, observed) {
  const by = (rows, key) => new Map(rows.map(r => [key(r), r]));
  const changes = [];
  function compare(field, names, rows) {
    for (const [name, old] of names) {
      const current = rows.get(name);
      if (!current) {
        changes.push({ field, name, change: "absent" });
        continue;
      }
      if (old.owner !== current.owner) changes.push({ field, name, change: "owner", from: old.owner, to: current.owner });
      if (field === "features" && old.mcp !== null) {
        for (const key of ["mcp", "mutates", "rest"]) {
          if (JSON.stringify(old[key]) !== JSON.stringify(current[key])) changes.push({ field, name, change: key });
        }
      }
    }
    for (const name of rows.keys()) if (!names.has(name)) changes.push({ field, name, change: "added" });
  }
  const features = by(result.features, r => r.name);
  const tables = by(result.tables, r => r.repo + "/" + r.name);
  if (installed) {
    const expected = new Set(reference.apps.filter(r => !r.screen).map(r => r.name));
    const actual = new Set();
    for (const app of installed) {
      actual.add(app.id);
      if (app.builtinVersion && app.version !== app.builtinVersion)
        changes.push({ field: "apps", name: app.id, change: "override" });
      for (const name of app.tools ?? []) {
        if (features.has(name)) result.issues.push({ field: "features", name, issue: "conflict" });
        else features.set(name, { name, owner: "W/" + app.id });
      }
      for (const table of app.tables ?? []) {
        const full = "lively/app:" + app.id + "/" + table;
        if (!tables.has(full)) tables.set(full, { owner: "W/" + app.id });
      }
    }
    for (const name of expected) if (!actual.has(name)) changes.push({ field: "apps", name, change: "absent" });
    for (const name of actual) if (!expected.has(name)) changes.push({ field: "apps", name, change: "added" });
  }
  for (const row of reference.apps) {
    if (row.screen && !result.routes.includes(row.name)) changes.push({ field: "routes", name: row.name, change: "absent" });
  }
  if (observed) {
    const before = new Set(reference.features.filter(f => f.visible).map(f => f.name));
    const now = new Set(observed);
    for (const name of before) if (!now.has(name)) changes.push({ field: "observed", name, change: "absent" });
    for (const name of now) if (!before.has(name)) changes.push({ field: "observed", name, change: "added" });
  }
  compare("features", by(reference.features, r => r.name), features);
  compare("tables", by(reference.tables, r => r.repo + "/" + r.name), tables);
  return changes;
}
