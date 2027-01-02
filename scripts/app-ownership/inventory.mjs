import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { appWrites, checkOwners, indexTargets, nativeWrites, risks } from "./ownership.mjs";
import { scanSource } from "./scan.mjs";

const read = path => readFileSync(path, "utf8");
const json = path => JSON.parse(read(path));
const extraProvider = /^(?:src\/ee\/capabilities\/|src\/tools\/db\.ts$|src\/org\/delivery\/http-tool-presets\.ts$)/;

export function walk(root, dir, visit) {
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (["fixtures", "fixture", "node_modules", "__tests__", "tests"].includes(entry.name)) continue;
    const file = dir + "/" + entry.name;
    if (entry.isDirectory()) walk(root, file, visit);
    else if (entry.isFile() && entry.name.endsWith(".ts") && !/\.(?:test|spec|d)\.ts$/.test(entry.name)) {
      visit(file, read(join(root, file)));
    }
  }
}

export function collect(root, cloud = null) {
  const features = [], sql = [], schedules = [], unresolved = [], apps = [], mutations = [];
  const stores = new Map([...read(join(root, "src/db/data-stores.ts")).matchAll(/(\w+):\s*store\("([^"]+)"\)/g)]
    .map(m => [m[1], m[2]]));
  if (!stores.size) throw new Error("표별 저장소 등록을 찾지 못했습니다.");
  const registry = json(join(root, "src/capabilities/surface-snapshot.json"));
  const routes = [...read(join(root, "web/v2/apps.ts")).matchAll(/^\s*\{\s*key:\s*'[^']+',.*?\broute:\s*'([^']+)'/gm)].map(m => m[1]);
  if (read(join(root, "web/v2/main.ts")).includes("'home'")) routes.push("home");
  for (const app of readdirSync(join(root, "apps/builtin"), { withFileTypes: true })) {
    if (!app.isDirectory() || app.name === "node_modules") continue;
    const file = "apps/builtin/" + app.name + "/lively-app.json";
    const data = json(join(root, file));
    const parts = data.system?.route?.split("/");
    const route = (parts?.[1] === "app" ? parts[2] : parts?.[1]) ?? data.system?.renderer;
    if (route) routes.push(route);
    apps.push({ id: data.id, version: data.version, route: data.system?.route, file });
    for (const table of data.data?.tables ?? []) {
      sql.push({ file, kind: "create", table: "app:" + data.id + "/" + table.name });
    }
    for (const job of data.jobs ?? []) schedules.push({ file, call: job.name ?? job.id });
    for (const tool of data.mcp_tools ?? []) features.push({ file, name: tool.name, extra: true });
  }
  function scan(file, text) {
    const found = scanSource(file, text, file.startsWith("src/") ? row => mutations.push(row) : undefined);
    for (const row of found.features) features.push({ file, ...row, extra: extraProvider.test(file) });
    for (const row of found.sql) sql.push({ file, ...row });
    for (const row of found.schedules) schedules.push({ file, ...row });
    for (const row of found.unresolved) unresolved.push({ file, ...row });
  }
  walk(root, "src", scan);
  walk(root, "apps/builtin", scan);
  if (cloud) walk(cloud, "control/src", scan);
  return { registry, features, sql, schedules, unresolved, apps, stores, mutations, routes: [...new Set(routes)].sort() };
}

export function report(owners, input, managed) {
  const { registry, features, sql, schedules, apps, routes } = input;
  const unresolved = [...input.unresolved];
  const surface = new Map(registry.map(row => [row.name, row]));
  const names = new Set([...surface.keys(), ...features.filter(row => row.extra).map(row => row.name)]);
  const appKeys = apps.map(app => app.id);
  const index = indexTargets(owners);
  const issues = nativeWrites(owners, input.stores, input.mutations ?? []);
  // 폴더는 직접 쓰기 검사, manifest의 id는 앱 설치에 쓰인다. 두 이름이 같아야 담당이 일치한다.
  const seen = new Set();
  for (const app of apps) {
    if (seen.has(app.id)) issues.push({ field: "apps", name: app.id, issue: "duplicate-package" });
    if (app.file !== "apps/builtin/" + app.id + "/lively-app.json")
      issues.push({ field: "apps", name: app.id, file: app.file, issue: "package-folder" });
    seen.add(app.id);
  }
  const featureRows = [...names].sort().map(name => {
    const locations = features.filter(row => row.name === name);
    if (locations.length !== 1) issues.push({ field: "features", name, issue: locations.length ? "duplicate-provider" : "missing-provider" });
    return { ...surface.get(name), name, owner: index.feature.get(name) ?? null, locations };
  });
  const managedTables = new Set(sql.filter(row => row.kind === "create" && row.file.startsWith("control/src/") && row.table && !row.temporary).map(row => row.table));
  const localTables = new Set(sql.filter(row => row.kind === "create" && !row.file.startsWith("control/src/") && row.table && !row.temporary).map(row => row.table));
  issues.push(...checkOwners(owners, { features: names, tables: localTables, apps: appKeys, routes }));
  if (managed) issues.push(...checkOwners(managed, { tables: managedTables }));
  const datasets = [["lively", localTables, index.table]];
  if (managed) datasets.push(["lvly-cloud", managedTables, indexTargets(managed).table]);
  const tables = [];
  for (const [repo, names, atlas] of datasets) {
    for (const name of [...names].sort()) {
      const refs = sql.filter(row => row.table === name && !row.temporary && (repo === "lvly-cloud"
        ? row.file.startsWith("control/src/") : !row.file.startsWith("control/src/") || !managedTables.has(name)));
      tables.push({ repo, name, owner: atlas.get(name) ?? null, risks: risks(refs), refs });
    }
  }
  for (const row of sql) {
    if (row.temporary || !row.table || (!managedTables.has(row.table) && !localTables.has(row.table) && row.kind !== "read")) {
      unresolved.push(row);
    }
  }
  const writes = appWrites(owners, sql);
  for (const row of writes) if (!row.known) issues.push({ field: "tables", issue: "direct-write", ...row });
  return { issues, apps, routes, features: featureRows, tables, schedules, unresolved, writes };
}
