// #7029. 두 저장소의 원래 시험 명령을 그대로 실행한 뒤 그 결과와 커밋별 목록을 대조한다.
// node scripts/os-regression-baseline.mjs capture <입력.json> <새 결과.json>
// node scripts/os-regression-baseline.mjs compare <이전.json> <이후.json> [이전경로-새경로.json]
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { pathToFileURL } from "node:url";

const read = file => readFileSync(file, "utf8");
const json = file => JSON.parse(read(file));
const check = (condition, why) => { if (!condition) throw Error(why); };
const metrics = ["lines", "branches", "functions"];

export function inventory(repository, revision, cwd) {
  check(["lively", "lvly-cloud"].includes(repository), "저장소 이름을 확인하세요.");
  check(/^[a-f0-9]{40}$/.test(revision), "전체 커밋 번호가 필요합니다.");
  const tree = execFileSync("git", ["ls-tree", "-rz", "--full-tree", revision],
    { cwd, encoding: "utf8", maxBuffer: 16 * 1024 ** 2 });
  const files = {};
  for (const entry of tree.split("\0")) {
    const [meta, file] = entry.split("\t");
    if (!file || !/(?:\.(?:test|pg-test|itest|ci)\.(?:ts|mjs|sh|py)|_test\.(?:py|go)|-test\.swift|Test\.java)$/.test(file)) continue;
    let group = "other";
    if (repository === "lively") {
      if (/^(?:src|apps\/builtin)\/.+\.test\.ts$|^(?:kit|scripts|deploy|desktop|mobile)\/.+\.test\.mjs$/.test(file)) group = "unit";
      if (/^(?:src|apps\/builtin)\/.+\.pg-test\.mjs$/.test(file)) group = "postgres";
      if (/^scripts\/.+\.itest\.mjs$/.test(file)) group = "integration";
    } else if (/^control\/src\/[^/]+\.test\.ts$/.test(file)) group = "unit";
    files[file] = { group, blob: meta.split(" ")[2] };
  }
  check(Object.values(files).some(f => f.group === "unit"), "시험 목록을 읽지 못했습니다.");
  return files;
}

// 원문, 실패 메시지 또는 계정 정보는 기록하지 않는다. node:test 결과와 별도 출력만 내는 시험을 구분한다.
export function tapCounts(text) {
  const entries = [...text.matchAll(/^# (tests|pass|fail|cancelled|skipped|todo) (\d+)\s*$/gm)];
  if (!entries.length) return null;
  const counts = Object.fromEntries(entries.map(([, name, count]) => [name, Number(count)]));
  check(Object.keys(counts).length === 6 && entries.length === 6, "시험 집계가 잘렸거나 겹쳤습니다.");
  check(counts.tests === counts.pass + counts.fail + counts.cancelled + counts.skipped + counts.todo,
    "시험 집계의 합이 맞지 않습니다.");
  return counts;
}

function source(file) {
  return file.replace(/^dist\/builtin-apps\/(.*)\.js$/, "apps/builtin/$1.ts").replace(/^dist\/(.*)\.js$/, "src/$1.ts");
}

function individualChecks(body, preflight) {
  // 분할 실행을 합친 원본에서, 직전 파일의 출력 다음에 최초의 격리 검사와 똑같은 블록이
  // 브라우저 예열 직전에 한 번 더 붙을 수 있다. 격리 검사 자체의 실제 시험은 보존한다.
  if (preflight) {
    const tail = body.lastIndexOf(preflight + "— 크롬 예열 ");
    if (tail > 0 && body.slice(0, tail).trim()) body = body.slice(0, tail) + body.slice(tail + preflight.length);
  }
  const checks = (body.match(/^ok[ \t]+\S/gm) ?? []).length;
  if (checks) return checks;
  const summary = /^(?:✓[ \t]+)?[\w.-]+: (\d+) 통과 · \d+ 실패\r?$/m.exec(body);
  return Number(summary?.[1] ?? 0);
}

export function runnerResults(log) {
  const results = {};
  // --verbose 모드의 출력이 없는 통과 파일은 축약형 머리글만 찍힌다.
  const match = /^(?:── ✓ (.+?) \([\d.]+s\) ──|✓ \(\d+\/\d+\) (.+?)  [\d.]+s|──── ✗ FAIL (.+?) — .+ ────)\r?$/gm;
  const starts = [...log.matchAll(match)];
  const preflight = /^(?:ok[ \t]+[^\r\n]+\r?\n)+test-isolation lint: \d+ passed[ \t]+\(kit 스캔 \d+개\)\r?\n/m
    .exec(log.slice(0, starts[0]?.index ?? 0))?.[0];
  for (const [i, m] of starts.entries()) {
    const file = source(m[1] ?? m[2] ?? m[3]);
    const body = log.slice(m.index + m[0].length, starts[i + 1]?.index);
    check(!Object.hasOwn(results, file), "중복 실행 " + file);
    const tap = tapCounts(body);
    results[file] = {
      passed: !m[3], tap,
      // 기존 CI의 --budget=45는 종료 코드가 0인 파일에만 적용한다. 파일별 시간은 소수 첫째 자리까지 출력한다.
      ...(!m[3] && Number(/([\d.]+)s(?:\) ──)?$/.exec(m[0].trim())?.[1]) > 45 ? { overBudget: true } : {}),
      // 자체 러너의 확인 문구는 TAP 시험 수와 구분한다. 출력이 없던 파일에는 별도 수량 기준을 두지 않는다.
      checks: tap ? 0 : individualChecks(body, preflight),
      // 비표준 출력은 종류와 수만 기록한다. TAP이 보고한 skip과 합치지 않는다.
      skipNotes: (body.match(/^\s*(?:skip(?:ped)?\b|건너뜀|생략\b)/gim) ?? []).length,
    };
  }
  check(starts.length > 0, "시험 러너의 파일별 결과가 없습니다.");
  return results;
}

export function controlResults(log, overall) {
  const results = {};
  for (const line of log.trim().split(/\r?\n/)) {
    if (!line) continue;
    const { file, passed, tap } = JSON.parse(line);
    check(/^dist\/[^/\\]+\.test\.js$/.test(file) && typeof passed === "boolean", "제어 서버의 파일 경로와 결과를 확인하세요.");
    const key = "control/" + source(file);
    check(!Object.hasOwn(results, key), "중복 실행 " + key);
    if (tap !== null) {
      check(tap && ["tests", "pass", "fail", "cancelled", "skipped", "todo"]
        .every(k => Number.isSafeInteger(tap[k]) && tap[k] >= 0), "제어 서버의 파일별 시험 개수를 확인하세요.");
      check(tap.tests === tap.pass + tap.fail + tap.cancelled + tap.skipped + tap.todo, "파일별 집계의 합이 맞지 않습니다.");
    }
    results[key] = { passed, tap, skipNotes: 0 };
  }
  check(Object.keys(results).length > 0, "제어 서버의 파일별 결과가 없습니다.");
  if (overall) {
    // 개별 파일에 붙일 수 없는 항목이 남으면 전체 합계가 있어도 두 판의 시험 범위를 비교할 수 없다.
    const rows = Object.values(results);
    check(rows.every(row => row.tap), "제어 서버의 파일별 시험 집계가 누락됐습니다.");
    for (const name of ["tests", "pass", "fail", "cancelled", "skipped", "todo"]) {
      const sum = rows.reduce((total, row) => total + row.tap[name], 0);
      check(overall[name] === sum, "제어 서버의 파일별 집계와 전체 집계가 다릅니다. " + name);
    }
  }
  return results;
}

export function coverage(lcov, repository) {
  const files = {};
  const records = lcov.trim().split(/^end_of_record\s*$/m);
  check(!records.pop()?.trim(), "커버리지 파일이 잘렸습니다.");
  for (const record of records) {
    const name = /^SF:(.+)$/m.exec(record)?.[1]?.trim().replaceAll("\\", "/");
    check(name && !/^(?:\/|[A-Za-z]:|\.\.\/)/.test(name), "상대 경로로 기록된 소스가 필요합니다.");
    const file = repository === "lvly-cloud" ? "control/" + source(name) : source(name);
    check(!Object.hasOwn(files, file), "중복 커버리지 " + file);
    const values = [...record.matchAll(/^(LF|LH|BRF|BRH|FNF|FNH):(\d+)\s*$/gm)];
    const hit = Object.fromEntries(values.map(([, key, n]) => [key, Number(n)]));
    check(values.length === 6 && Object.keys(hit).length === 6, "커버리지 항목이 없습니다. " + file);
    files[file] = { lines: [hit.LH, hit.LF], branches: [hit.BRH, hit.BRF], functions: [hit.FNH, hit.FNF] };
    for (const [n, total] of Object.values(files[file])) check(n <= total, "커버리지 합이 맞지 않습니다. " + file);
  }
  check(Object.keys(files).length > 0, "커버리지 자료가 비어 있습니다.");
  return files;
}

export function totals(files) {
  const sum = { lines: [0, 0], branches: [0, 0], functions: [0, 0] };
  for (const row of Object.values(files)) {
    for (const metric of metrics) {
      sum[metric][0] += row[metric][0];
      sum[metric][1] += row[metric][1];
    }
  }
  return sum;
}

export function capture(input) {
  const { repository, revision, method } = input;
  check(method?.command && method?.coverage && method?.environment, "실행 명령, 수집 방식, 환경을 기록하세요.");
  const files = inventory(repository, revision, input.repoDir);
  const log = read(input.log);
  const exit = read(input.status).trim();
  check(/^\d+$/.test(exit), "러너의 종료 코드를 확인하세요.");
  const snapshot = {
    schema: 1, repository, revision, method, files, exit: Number(exit),
    coverage: coverage(read(input.lcov), repository),
  };
  snapshot.effects = json(input.effects);
  check(Object.keys(snapshot.effects).length > 0, "동작 자료가 없습니다.");
  const control = repository === "lvly-cloud" ? tapCounts(log) : null;
  if (repository === "lvly-cloud") check(control?.tests > 0, "제어 서버의 시험 결과가 없습니다.");
  snapshot.results = control ? controlResults(read(input.fileResults), control) : runnerResults(log);
  for (const [file, item] of Object.entries(files)) {
    if (item.group === "unit") check(snapshot.results[file], "실행 결과 누락 " + file);
  }
  for (const file of Object.keys(snapshot.results)) check(files[file]?.group === "unit", "대상 밖의 시험 " + file);
  if (control) snapshot.results.control = { passed: Number(exit) === 0, tap: control, skipNotes: 0 };
  return snapshot;
}

// 파일 이동은 명시적으로만 허용한다. 서로 다른 옛 파일 둘이 새 파일 하나의 결과를 공유하지 않는다.
export function compare(before, after, moves = {}) {
  check(before.schema === 1 && after.schema === 1 && before.repository === after.repository,
    "형식과 저장소가 같은 결과만 비교할 수 있습니다.");
  const errors = [];
  if (!isDeepStrictEqual(before.method, after.method)) errors.push("실행 명령·수집 방식·환경이 다릅니다.");
  const target = f => Object.hasOwn(moves, f) ? moves[f] : f;
  const names = [...new Set([...Object.keys(before.files), ...Object.keys(before.coverage)])];
  check(Object.keys(moves).every(file => names.includes(file)), "경로 대응표에 이전 판에 없는 파일이 있습니다.");
  check(new Set(names.map(target)).size === names.length, "경로 대응표에 중복 대상이 있습니다.");
  for (const [name, prev] of Object.entries(before.files)) {
    const next = after.files[target(name)];
    if (prev.group !== next?.group) errors.push("시험 누락 또는 분류 변경 " + name);
    else if (prev.blob !== next.blob) errors.push("기존 시험 내용 변경, 대체 범위 검토 필요 " + name);
  }
  for (const [name, prev] of Object.entries(before.results)) {
    const next = after.results[target(name)];
    if (!next || (prev.passed && !next.passed)) errors.push("미실행 또는 실패 " + name);
    else if (next.overBudget && !prev.overBudget) errors.push("시간 초과 " + name);
    else if (next.skipNotes > prev.skipNotes || (next.checks ?? 0) < (prev.checks ?? 0) || (prev.tap && (!next.tap ||
      prev.tap.tests > next.tap.tests || prev.tap.pass > next.tap.pass ||
      ["fail", "cancelled", "skipped", "todo"].some(key => next.tap[key] > prev.tap[key])))) {
      errors.push("실행 범위 감소 또는 건너뜀·실패 증가 " + name);
    }
  }
  for (const [name, result] of Object.entries(after.results)) {
    if (result.overBudget && !Object.keys(before.results).some(f => target(f) === name))
      errors.push("시간 초과 " + name);
    if (!result.passed && !Object.keys(before.results).some(f => target(f) === name && !before.results[f].passed))
      errors.push("새 실패 " + name);
  }
  if (!before.exit && after.exit) errors.push("러너가 실패했습니다.");
  if (!isDeepStrictEqual(before.effects, after.effects)) errors.push("동작 또는 쓰기·알림·발송 결과가 바뀌었습니다.");
  const measure = (name, prev, next) => {
    if (!next) { errors.push("커버리지 누락 " + name); return; }
    for (const metric of metrics) {
      const [p, pt] = prev[metric], [n, nt] = next[metric];
      if (n < p || (pt && !nt) || n * pt < p * nt) errors.push("커버리지 감소 " + name + " " + metric);
    }
  };
  for (const [name, prev] of Object.entries(before.coverage)) measure(name, prev, after.coverage[target(name)]);
  measure("전체", totals(before.coverage), totals(after.coverage));
  return errors;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [, , action, left, right, mapping] = process.argv;
  if (action === "capture") {
    const result = capture(json(left));
    writeFileSync(right, JSON.stringify(result, null, 2) + "\n", { flag: "wx" });
    console.log(result.repository, result.revision, "시험 종료 코드", result.exit, totals(result.coverage));
  } else if (action === "compare") {
    const current = json(right);
    const errors = compare(json(left), current, mapping ? json(mapping) : {});
    for (const item of errors) console.error(item);
    console.log("확인할 차이", errors.length, "시험 종료 코드", current.exit);
    process.exitCode = errors.length ? 1 : current.exit ? 2 : 0;
  } else throw Error("capture 또는 compare 명령을 선택하세요.");
}
