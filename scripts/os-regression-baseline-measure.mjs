// #7029. git archive를 푼 새 사본에서 npm ci까지만 마친다. 원본과 이전 빌드에는 쓰지 않는다.
// node scripts/os-regression-baseline-measure.mjs run|run-serial|collect lively|lvly-cloud <전체 커밋> <git 작업본> <새 사본> <자료 폴더> [c8/package.json]
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync,
  readlinkSync, readSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, delimiter, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { userInfo } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { capture, inventory, totals } from "./os-regression-baseline.mjs";

const script = file => resolve(import.meta.dirname, "os-regression-baseline-" + file + ".mjs");
const runner = jobs => ["scripts/run-tests.mjs", "-j", String(jobs), "--budget=45", "--verbose"];

export function collectionMethod(repository, c8Version, jobs = 2) {
  const environment = [process.version, process.platform, process.arch, "Asia/Seoul", "C.UTF-8", "CI", "isolated-home"].join(" ");
  if (![1, 2].includes(jobs) || repository !== "lively" && jobs !== 2) throw Error("시험 병렬 수를 확인하세요.");
  if (repository === "lively") return {
    environment,
    command: ["node", ...(jobs === 1 ? ["--import=$MEASURE_DIR/os-regression-baseline-serial.mjs"] : []), ...runner(jobs)].join(" "),
    coverage: "NODE_V8_COVERAGE, per-file V8 merge, c8@" + c8Version + " --all --src dist --include=dist/**/*.js --exclude=**/*.test.js --exclude=**/node_modules/**, lcovonly",
  };
  if (repository !== "lvly-cloud") throw Error("저장소 이름을 확인하세요.");
  return {
    environment,
    command: "node --test --test-concurrency=2 dist/*.test.js",
    coverage: "--experimental-test-coverage --test-coverage-include=dist/*.js --test-coverage-exclude=dist/*.test.js, tap+lcov+file summaries",
  };
}

// 모든 실행에서 새 홈을 사용한다. 원래 터미널의 접속 정보·주소·비밀번호·프로그램 설정은 전달하지 않는다.
export function isolatedEnv(home, nodePath = process.execPath) {
  // 활성 Node와 같은 디렉터리의 npm을 쓴다. 로그인 셸의 PATH는 가져오지 않는다.
  const bin = dirname(nodePath);
  if (!isAbsolute(bin) || bin.includes(delimiter)) throw Error("Node 실행 경로를 확인하세요.");
  const path = [...new Set([bin, "/usr/local/bin", "/usr/bin", "/bin"])].join(delimiter);
  const env = { HOME: home, PATH: path, USER: userInfo().username,
    LANG: "C.UTF-8", TZ: "Asia/Seoul", CI: "true", GOMAXPROCS: "2" };
  for (const key of ["CHROME_BIN", "LD_LIBRARY_PATH"]) if (process.env[key]) env[key] = process.env[key];
  return env;
}

const out = (file, data) => writeFileSync(file, data, { flag: "wx", mode: 0o600 });
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");

// V8 원본은 수 GB일 수 있다. 경로·종류·실행 비트·내용을 고정된 순서로 한 파일씩 읽는다.
export function fingerprint(root, names, { modules, built = false } = {}) {
  const digest = createHash("sha256"), buffer = Buffer.allocUnsafe(256 * 1024);
  function visit(name) {
    const path = join(root, name);
    if (path === modules) return; // npm ci로 설치한 패키지. 커밋의 잠금 파일은 대조한다.
    const info = lstatSync(path);
    if (info.isDirectory()) {
      for (const child of readdirSync(path).sort()) visit(join(name, child));
      return;
    }
    // 앱 시험이 남긴 다운로드 사본과 환경변수 검사용 V8 파일은 빌드 결과에 속하지 않는다.
    if (built && info.isFile() && /^(?:data\/artifact-cache\/[^/]+\.pdf|값 NODE_V8_COVERAGE\/coverage-[\d-]+\.json)$/.test(name)) return;
    if (modules && info.isSymbolicLink()) {
      digest.update(JSON.stringify([name, "link", readlinkSync(path)]));
      return;
    }
    if (!info.isFile()) throw Error("사본과 기록의 파일 형식을 확인하세요.");
    const content = createHash("sha256"), fd = openSync(path, "r");
    try {
      let n;
      while ((n = readSync(fd, buffer))) content.update(buffer.subarray(0, n));
    } finally { closeSync(fd); }
    digest.update(JSON.stringify([name, "file", !!(info.mode & 0o111), content.digest("hex")]));
  }
  for (const name of names) visit(name);
  return digest.digest("hex");
}

// git archive가 반영하는 줄바꿈 속성까지 같은 기준으로 대조한다. 입력 사본은 수정하지 않는다.
function exportedSource(repoDir, revision, scratch, env) {
  if (execFileSync("git", ["cat-file", "-t", revision], { cwd: repoDir, env, encoding: "utf8" }).trim() !== "commit")
    throw Error("커밋 번호를 확인하세요.");
  const reference = mkdtempSync(join(scratch, "tree-"));
  try {
    const tar = join(reference, "source.tar"), expected = join(reference, "source");
    mkdirSync(expected);
    execFileSync("git", ["archive", "--format=tar", "--output=" + tar, revision], { cwd: repoDir, env });
    execFileSync("tar", ["xf", tar, "-C", expected], { env });
    return fingerprint(expected, ["."], { modules: join(expected, "node_modules") });
  } finally { rmSync(reference, { recursive: true, force: true }); }
}

export function measure([action, repository, revision, gitDir, copy, destination, c8Pkg]) {
  const collect = action === "collect", lively = repository === "lively";
  if (!["run", "run-serial", "collect"].includes(action) || !gitDir || !copy || !destination || lively && !c8Pkg)
    throw Error("run, run-serial 또는 collect, 저장소 이름, 전체 커밋, git 작업본, 사본, 자료 폴더, 라이블리는 c8/package.json 경로까지 지정하세요.");
  const repoDir = resolve(gitDir), archive = realpathSync(copy);
  inventory(repository, revision, repoDir);
  const cwd = lively ? archive : join(archive, "control"), modules = join(cwd, "node_modules");
  if (realpathSync(cwd) !== cwd || existsSync(modules) && !lstatSync(modules).isDirectory())
    throw Error("별도 사본 안의 실행 경로를 확인하세요.");
  const fresh = "git archive로 새 사본을 만들고 그곳에서 npm ci까지만 실행하세요.";
  if (!collect && (existsSync(join(archive, ".git")) || existsSync(join(cwd, "dist")))) throw Error(fresh);
  const dir = resolve(destination);
  const root = collect ? realpathSync(dir) : join(realpathSync(dirname(dir)), basename(dir));
  const path = name => join(root, name);
  if (root === archive || root.startsWith(archive + sep)) throw Error("자료 폴더는 사본 밖에 두세요.");
  if (!collect) mkdirSync(root, { mode: 0o700 });
  const record = path("run.json");
  if (collect && !existsSync(record)) throw Error("검증한 실행 출처가 없습니다. 이전 자료는 그대로 두고 새 사본에서 run을 실행하세요.");
  const { run, ...receipt } = collect ? JSON.parse(readFileSync(record, "utf8")) : {};
  if (collect && run !== hash(receipt)) throw Error("실행 출처 기록이 바뀌었습니다.");
  const jobs = collect ? receipt.jobs : action === "run-serial" ? 1 : 2;
  const c8 = lively && realpathSync(c8Pkg);
  const method = collectionMethod(repository, c8 && JSON.parse(readFileSync(c8, "utf8")).version, jobs);
  const tools = [fileURLToPath(import.meta.url), resolve(import.meta.dirname, "os-regression-baseline.mjs"),
    ...(lively ? [script("effects"), script("v8"), script("serial"), c8, join(dirname(c8), "bin/c8.js")] : [script("control")])];
  const toolHash = () => hash(tools.map(file => readFileSync(file, "utf8")));
  const inputs = { version: 1, repository, revision, method, jobs, location: hash([archive, root]), tools: toolHash() };
  const scratch = mkdtempSync(path("capture-"));
  const env = isolatedEnv(mkdtempSync(join(scratch, "home-")));
  function execute(program, args, file, extra = {}, runner = false) {
    const fd = openSync(file, "wx", 0o600);
    try {
      const child = spawnSync(program, args, { cwd, stdio: ["ignore", fd, fd], env: { ...env, ...extra } });
      if (child.error) throw child.error;
      if (child.signal || child.status == null || !runner && child.status !== 0)
        throw Error("완료하지 못했습니다. 자세한 결과는 " + file + "에서 확인하세요.");
      return child.status;
    } finally { closeSync(fd); }
  }
  const node = (...args) => execute(process.execPath, ...args);
  const log = path("runner.log"), status = path("runner.status"), fileResults = path("files.ndjson");
  const effects = path("effects.json");
  const lcov = lively ? join(scratch, "report", "lcov.info") : path("control.lcov");
  const built = () => fingerprint(archive, ["."], { modules, built: true });
  const evidence = () => fingerprint(root, ["build.log", "runner.log", "runner.status", "effects.json",
    ...(lively ? ["v8"] : ["control.lcov", "files.ndjson", "runner-errors.log"]),
    ...(jobs === 1 ? ["runner.out", "runner.ndjson"] : [])]);
  let proof = receipt;
  if (!collect) {
    const source = exportedSource(repoDir, revision, scratch, env);
    if (source !== fingerprint(archive, ["."], { modules })) throw Error("지정한 커밋과 사본이 다릅니다. " + fresh);
    // 격리된 빌드에서도 중앙 컴퓨터의 메모리 안에 들어오도록 Go 컴파일러의 동시 작업 수와 힙을 제한한다.
    // 시험 실행기와 실행률 수집기의 환경은 모든 판에서 동일하게 유지한다.
    execute("npm", ["run", "build"], path("build.log"), lively ? { GOMAXPROCS:"1", GOMEMLIMIT:"1030MiB" } : {});
    if (!lstatSync(join(cwd, "dist")).isDirectory()) throw Error("빌드 결과가 없습니다.");
    const build = built();
    let code;
    if (lively) {
      mkdirSync(path("v8"), { mode: 0o700 });
      const v8 = { NODE_V8_COVERAGE: path("v8") };
      if (jobs === 1) {
        const serial = script("serial"), trace = path("runner.ndjson"), raw = path("runner.out");
        code = node(["--import=" + serial, ...runner(jobs)], raw, { ...v8, LIVELY_BASELINE_SERIAL_LOG: trace }, true);
        node([serial, raw, trace, log], join(scratch, "serial.log"));
      } else code = node(runner(jobs), log, v8, true);
    } else {
      const files = readdirSync(join(cwd, "dist")).filter(f => f.endsWith(".test.js")).sort().map(f => "dist/" + f);
      code = node(["--test", "--test-concurrency=2", "--experimental-test-coverage",
        "--test-coverage-include=dist/*.js", "--test-coverage-exclude=dist/*.test.js",
        "--test-reporter=tap", "--test-reporter-destination=" + log,
        "--test-reporter=lcov", "--test-reporter-destination=" + lcov,
        "--test-reporter=" + script("control"), "--test-reporter-destination=" + fileResults,
        ...files], path("runner-errors.log"), {}, true);
    }
    out(status, code + "\n");
    node([script(lively ? "effects" : "control"), cwd, effects], join(scratch, "effects.log"));
    if (built() !== build || toolHash() !== inputs.tools) throw Error("시험 중 사본이나 수집 도구가 바뀌었습니다.");
    proof = { ...inputs, source, build, evidence: evidence() };
    out(record, JSON.stringify({ ...proof, run: hash(proof) }, null, 2) + "\n");
  } else {
    const { source, build, evidence: recorded, ...actual } = proof;
    if (!isDeepStrictEqual(actual, inputs) || source !== exportedSource(repoDir, revision, scratch, env) || built() !== build)
      throw Error("지정한 커밋·사본·수집 도구와 실행 출처가 다릅니다.");
    if (evidence() !== recorded) throw Error("시험 기록이나 동작 측정값이 바뀌었습니다.");
  }
  if (lively) {
    const merged = join(scratch, "merged");
    node(["--max-old-space-size=1500", script("v8"), cwd, path("v8"), merged, c8], join(scratch, "merge.log"));
    node(["--max-old-space-size=1800", join(dirname(c8), "bin", "c8.js"), "report",
      "--temp-directory", merged, "--reports-dir", dirname(lcov), "--reporter=lcovonly",
      "--include=dist/**/*.js", "--exclude=**/*.test.js", "--exclude=**/node_modules/**",
      "--all", "--src", "dist"], join(scratch, "coverage.log"));
  }
  const snapshot = capture({ repository, revision, repoDir, method, status, log, fileResults, lcov, effects });
  if (built() !== proof.build || evidence() !== proof.evidence || toolHash() !== inputs.tools)
    throw Error("수집 중 사본이나 실행 기록, 수집 도구가 바뀌었습니다.");
  snapshot.provenance = { version: proof.version, source: proof.source, build: proof.build, evidence: proof.evidence, run: hash(proof) };
  out(path("baseline.json"), JSON.stringify(snapshot, null, 2) + "\n");
  return snapshot;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.umask(0o077);
  const snapshot = measure(process.argv.slice(2));
  console.log(snapshot.repository, snapshot.revision, "시험 종료 코드", snapshot.exit, totals(snapshot.coverage));
  process.exitCode = snapshot.exit ? 2 : 0;
}
