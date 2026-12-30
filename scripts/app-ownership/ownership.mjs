// 기능명·표 이름·설치 키·화면 주소는 각각 다른 이름 공간이다.
// 대장은 이전 책임을 지정한다. 실제 접근 권한이나 설치 상태를 결정하는 데 사용하지 않는다.
export function attachTables(providers, tables) {
  const result = {};
  const pending = new Set(Object.keys(tables));
  for (const [id, owner] of Object.entries(providers)) {
    const key = owner.packageKey ?? owner.dataOwner;
    if (!pending.delete(key)) throw new Error("표 담당을 찾을 수 없거나 중복됩니다. " + key);
    result[id] = { ...owner, tables: tables[key] };
  }
  if (pending.size) throw new Error("대장에 없는 표 담당 " + [...pending].join(", "));
  return result;
}

// 이 세 키는 여러 기본 화면을 묶은 이름이다. 설치 폴더가 없는 묶음도 그 안의 각 앱은 확인한다.
const screenGroups = new Set(["works", "company-brain", "projects"]);

export function checkOwners(owners, actual) {
  const errors = [];
  for (const field of ["features", "tables", "apps", "routes"]) {
    const observed = new Set(actual[field]);
    const claimed = new Map();
    for (const [id, owner] of Object.entries(owners)) {
      const names = field === "apps"
        ? [...(owner.packageKey ? [owner.packageKey] : []), ...(owner.aliases ?? [])]
        : owner[field] ?? [];
      for (const name of names) {
        if (typeof name !== "string" || !name.trim() || name.trim() !== name) {
          errors.push({ field, name, owner: id, issue: "invalid" });
        } else if (claimed.has(name)) {
          errors.push({ field, name, owner: id, previous: claimed.get(name), issue: "conflict" });
        } else {
          claimed.set(name, id);
        }
      }
    }
    for (const name of observed) {
      if (!claimed.has(name)) errors.push({ field, name, issue: "unassigned" });
    }
    for (const [name, owner] of claimed) {
      const group = field === "apps" && owners[owner].packageKey === name && screenGroups.has(name);
      if (!group && !observed.has(name)) errors.push({ field, name, owner, issue: "absent" });
    }
  }
  for (const [id, owner] of Object.entries(owners)) {
    if (!id.trim() || !owner.label?.trim()) errors.push({ owner: id, issue: "invalid-owner" });
  }
  return errors;
}

export function indexTargets(owners) {
  const byName = field => new Map(Object.entries(owners).flatMap(([id, owner]) =>
    (owner[field] ?? []).map(name => [name, id])));
  return { feature: byName("features"), table: byName("tables"), route: byName("routes") };
}

// 여러 파일에서 바꾼 사실과 중복 실행은 다르다. 위치를 보고하고 자동으로 쓰기를 전환하지 않는다.
export function risks(rows) {
  const writes = new Set(rows.filter(r => r.kind === "write").map(r => r.file));
  const ddl = rows.filter(r => r.kind === "create" || r.kind === "alter");
  const result = [];
  if (ddl.filter(r => r.kind === "create").length > 1) result.push("multipleCreates");
  if (new Set(ddl.map(r => r.file)).size > 1) result.push("multipleSchemas");
  if (writes.size > 1) result.push("multipleWriters");
  return result;
}

// 기존에 증류 앱이 예약 원문과 깨우기 정보를 직접 고치는 세 문장만 유지한다.
// 나머지 동적 문장은 DUTY_TABLES 또는 두 종류의 처리 완료 표를 순회하는 기존 코드다.
// 새 파일이나 추가 문장은 대상 표를 확인하고 담당 기능으로 연결할 때까지 거부한다.
const knownWrites = new Map([
  ["distill/server/distill/preset-text-migrate.ts write org_cron", 2],
  ["distill/server/lively-ai/wake.ts write org_cron", 1],
  ["distill/server/agent/convert.ts write ?", 3],
  ["distill/server/agent/in-charge.ts write ?", 4],
  ["distill/server/lively-ai/batch.ts write ?", 1],
]);

export function appWrites(owners, sql) {
  const byApp = new Map();
  for (const [id, owner] of Object.entries(owners)) {
    for (const name of [owner.packageKey, ...(owner.aliases ?? [])]) if (name) byApp.set(name, id);
  }
  const { table } = indexTargets(owners);
  const remaining = new Map(knownWrites);
  const review = [];
  for (const row of sql) {
    const match = /^apps\/builtin\/([^/]+)\/server\//.exec(row.file);
    if (!match || row.kind === "read" || row.temporary) continue;
    const owner = table.get(row.table);
    const app = byApp.get(match[1]);
    if (owner && owner === app) continue;
    const key = [row.file.slice("apps/builtin/".length), row.kind, row.table ?? "?"].join(" ");
    const left = remaining.get(key) ?? 0;
    if (left) remaining.set(key, left - 1);
    review.push({ ...row, owner: owner ?? null, app: app ?? null, known: left > 0 });
  }
  return review;
}
