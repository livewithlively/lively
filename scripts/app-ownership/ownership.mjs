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
      if (!observed.has(name)) errors.push({ field, name, owner, issue: "absent" });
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

// 앱 서버의 직접 쓰기에는 예외를 두지 않는다. 다른 앱에 변경을 맡길 때는 해당 저장소를 사용한다.
export function appWrites(owners, sql) {
  const byApp = new Map();
  for (const [id, owner] of Object.entries(owners)) {
    for (const name of [owner.packageKey, ...(owner.aliases ?? [])]) if (name) byApp.set(name, id);
  }
  const { table } = indexTargets(owners);
  const review = [];
  for (const row of sql) {
    const match = /^apps\/builtin\/([^/]+)\/server\//.exec(row.file);
    if (!match || row.kind === "read" || row.temporary) continue;
    const owner = table.get(row.table);
    const app = byApp.get(match[1]);
    if (owner && owner === app) continue;
    review.push({ ...row, owner:owner??null, app:app??null, known:false });
  }
  return review;
}

/** 일반 저장소에서 표 이름이 드러난 직접 변경을 검사한다.
 * 기본 앱 서버는 appWrites, 스키마 초기화는 schemaClient가 별도로 검사한다. */
export function nativeWrites(owners, stores, rows) {
  const {table} = indexTargets(owners);
  const problems = [];
  for (const {file,line,table:name,receiver} of rows) {
    if (!file.startsWith("src/")) continue;
    if (/^src\/(?:(?:v6|org)\/schema\/|activity\/schema\.ts$)/.test(file) && ["pool","db"].includes(receiver)) continue;
    const target = owners[table.get(name)];
    const owner = target?.dataOwner ?? target?.packageKey;
    const match = /^dataStores\.(\w+)\(/.exec(receiver);
    const actual = match && stores.get(match[1]);
    if (!owner || owner !== actual)
      problems.push({field:"tables", issue:"native-write",file,line,name,owner:owner??null,actual:actual??null});
  }
  return problems;
}
