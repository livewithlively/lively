// #7029 · 별도 사본에서 빌드한 뒤 실행한다. 설치·빌드·외부 계정 연결은 하지 않는다.
// node scripts/os-regression-baseline-measure.mjs run|collect lively|lvly-cloud <전체 커밋> <git 작업본> <빌드한 사본> <자료 폴더> [c8/package.json]
import { spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { userInfo } from "node:os";
import { pathToFileURL } from "node:url";
import { capture, inventory, totals } from "./os-regression-baseline.mjs";

export function collectionMethod(repository, c8Version) {
  const environment = [process.version, process.platform, process.arch, "Asia/Seoul", "C.UTF-8", "CI", "isolated-home"].join(" ");
  if (repository === "lively") return {
    environment,
    command: "node scripts/run-tests.mjs --budget=45 --verbose",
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
export function isolatedEnv(home) {
  const env = { HOME: home, PATH: "/usr/local/bin:/usr/bin:/bin", USER: userInfo().username,
    LANG: "C.UTF-8", TZ: "Asia/Seoul", CI: "true", GOMAXPROCS: "2" };
  for (const key of ["CHROME_BIN", "LD_LIBRARY_PATH"]) if (process.env[key]) env[key] = process.env[key];
  return env;
}

const out = (file, data) => writeFileSync(file, data, { flag: "wx", mode: 0o600 });
const script = file => resolve(import.meta.dirname, "os-regression-baseline-" + file + ".mjs");
function measure([action, repository, revision, gitDir, archive, destination, c8Pkg]) {
  if (!["run", "collect"].includes(action) || !gitDir || !archive || !destination || repository === "lively" && !c8Pkg)
    throw Error("run 또는 collect, 저장소 이름, 전체 커밋, git 작업본, 사본, 자료 폴더, 라이블리는 c8/package.json 경로까지 지정하세요.");
  const repoDir = resolve(gitDir);
  inventory(repository, revision, repoDir);
  const lively = repository === "lively";
  const c8 = lively && resolve(c8Pkg);
  const method = collectionMethod(repository, c8 && JSON.parse(readFileSync(c8, "utf8")).version);
  const cwd = resolve(archive, lively ? "." : "control");
  if (!existsSync(join(cwd, "dist")) || existsSync(resolve(archive, ".git")))
    throw Error("빌드한 별도 사본에서 실행하세요.");
  const root = resolve(destination), path = name => join(root, name);
  if (action === "run") mkdirSync(root, { mode: 0o700 });
  const scratch = mkdtempSync(path("capture-"));
  const env = isolatedEnv(mkdtempSync(join(scratch, "home-")));
  function node(args, file, extra = {}, runner = false) {
    const fd = openSync(file, "wx", 0o600);
    try {
      const child = spawnSync(process.execPath, args, { cwd, stdio: ["ignore", fd, fd], env: { ...env, ...extra } });
      if (child.error) throw child.error;
      if (child.signal || child.status == null || !runner && child.status !== 0)
        throw Error("완료하지 못했습니다. 자세한 결과는 " + file + "에서 확인하세요.");
      return child.status;
    } finally { closeSync(fd); }
  }
  const log = path("runner.log"), status = path("runner.status"), fileResults = path("files.ndjson");
  const effects = join(scratch, "effects.json");
  const lcov = lively ? join(scratch, "report", "lcov.info") : path("control.lcov");
  if (action === "run") {
    let code;
    if (lively) {
      mkdirSync(path("v8"), { mode: 0o700 });
      code = node(["scripts/run-tests.mjs", "-j", "2", "--budget=45", "--verbose"],
        log, { NODE_V8_COVERAGE: path("v8") }, true);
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
  }
  node([script(lively ? "effects" : "control"), cwd, effects], join(scratch, "effects.log"));
  if (lively) {
    const merged = join(scratch, "merged");
    node(["--max-old-space-size=1500", script("v8"), cwd, path("v8"), merged, c8], join(scratch, "merge.log"));
    node(["--max-old-space-size=1800", join(dirname(c8), "bin", "c8.js"), "report",
      "--temp-directory", merged, "--reports-dir", dirname(lcov), "--reporter=lcovonly",
      "--include=dist/**/*.js", "--exclude=**/*.test.js", "--exclude=**/node_modules/**",
      "--all", "--src", "dist"], join(scratch, "coverage.log"));
  }
  const snapshot = capture({ repository, revision, repoDir, method, status, log, fileResults, lcov, effects });
  out(path("baseline.json"), JSON.stringify(snapshot, null, 2) + "\n");
  console.log(repository, revision, "시험 종료 코드", snapshot.exit, totals(snapshot.coverage));
  process.exitCode = snapshot.exit ? 2 : 0;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.umask(0o077);
  measure(process.argv.slice(2));
}
