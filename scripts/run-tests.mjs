#!/usr/bin/env node
// 테스트 러너 — package.json 의 수기 && 체인(5,591자·143건)을 자동 발견으로 대체 (#1313 R1)
//
// 수집은 **소스 글롭 기준**이다(dist 글롭 금지 — 파일 이동·삭제 뒤 스테일 dist 산출물이
// 남으면 옛+새 테스트를 이중 실행해 false-green/크래시가 난다):
//   src/**/*.test.ts                     → dist/**/*.test.js 로 매핑해 실행(없으면 빌드 누락으로 실패)
//   apps/builtin/**/*.test.ts            → dist/builtin-apps/**/*.test.js (#6759 — scripts/build-apps.mjs 가 짓는다)
//   kit|scripts|deploy|desktop|mobile/**/*.test.mjs → 그대로 실행(MJS_DIRS) — 어느 면이든 node_modules 안은 수집하지 않는다
// 제외: *.itest.mjs(수동·실DB) · *.pg-test.mjs(실 PG — CI 는 test.yml 에 파일마다 등록해 돌린다. 로컬은
//  ITEMS_DATABASE_URL 을 주고 `node <파일>` 로 직접) — scripts/README.md 테스트 계층 참조
// 특례: dist/org/delivery/static-context.test.js 는 --env-file-if-exists=.env (종전 체인과 동일)
//
// ── 실행 정책 (#1431) ─────────────────────────────────────────────────────────
// 종전은 **직렬 + 첫 실패에서 즉시 중단**(수기 && 체인의 의미 보존)이었다. 그게 두 가지를 망쳤다:
//  ① 실패 1건이 뒤쪽 100여 건을 통째로 가려, 한 번 고치고 전체를 다시 돌려야 다음 실패를 본다.
//  ② 파일당 프로세스 하나인데 전부 직렬이라 10코어에서 1코어만 쓴다(실측 160건 120초).
// 그래서 기본을 바꿨다:
//  · **끝까지 실행** — 실패해도 남은 파일을 계속 돌리고, 끝에 실패 목록을 한 번에 모아 보고한다.
//    (`--fail-fast` 로 종전 동작 복원. 종료코드는 종전처럼 첫 실패의 exit code 를 그대로 전파.)
//  · **병렬 실행** — 기본 동시 실행수 = min(availableParallelism, 8). 이 계층이 병렬 안전한 근거:
//    파일 하나 = 프로세스 하나 · 실 DB 를 안 쓴다(*.itest/*.pg-test 는 수집 제외) · temp 는 전부 mkdtemp
//    (고정 경로 0건) · 포트는 listen(0) · HOME 은 샌드박스. 이 관례들은 가드가 지킨다
//    (src/ops/state-dir.test.ts = cwd-상대 런타임 쓰기 차단 · kit/cli/bootstrap-node-gate.test.mjs = 실 HOME 무접촉).
//    병렬일 때 자식 출력은 **파일 단위로 버퍼링**해 완료 시 한 덩어리로 낸다(섞임 방지).
//  · `-j 1` 은 종전처럼 자식 출력을 그대로 흘린다(한 건 디버깅용).
//  · `--itest` 는 실 DB 를 공유하니 직렬 고정(명시적 -j 로만 덮어씀).
//  ⚠ 병렬은 경과시간을 단정하는 테스트(예: project-provision-async 의 `elapsed < 500`)를 부하로 흔들 수 있다.
//   그런 flake 가 보이면 -j 를 낮추지 말고 해당 테스트의 상한을 부하 내성 있게 고치는 쪽이 맞다.
//   다만 그 상한이 **제품의 마감 동작 자체**(훅이 1.2초에 끊는다 · 예산의 70% 에서 멈춘다)라 늘리면 사양이 바뀌는 시험은
//   머리에 `// @lively-test exclusive` 를 달아 병렬 묶음이 끝난 뒤 혼자 돌린다(#5029 — 2코어 중앙 박스에서 넷이 그랬다).
//  · **크롬 예열** — 브라우저 시험(헤드리스 크롬을 띄우는 시험)이 하나라도 있으면 시작하자마자 크롬을 한 번 띄워 두고, 그 예열이 끝날
//    때까지 브라우저 시험만 안 띄운다(다른 시험은 그대로 돈다). 갓 뜬 CI 러너의 첫 크롬 몇 개가 기동에서만 10~25초 막혀 «30초 안에
//    결과를 안 냈다» 로 빨갰다 — 근거·수치는 headless-chrome.mjs warmChrome. 끄기: LIVELY_TEST_CHROME_WARM=0.
//
// 사용: node scripts/run-tests.mjs                    전체 실행(병렬 · 끝까지)
//       node scripts/run-tests.mjs <부분문자열>…       경로 부분일치만(여러 개면 OR)
//       node scripts/run-tests.mjs --list             실행 없이 발견 목록만
//       node scripts/run-tests.mjs --itest            ②계층: scripts/**/*.itest.mjs(실 DB — .env 자동 적용)
//       node scripts/run-tests.mjs --build            빌드(npm run build)까지 이 러너가 실행 — 빌드가 깨져도
//                                                     돌 수 있는 테스트는 돌린다(`npm test` 가 쓰는 경로)
//       node scripts/run-tests.mjs -j 4 | --jobs=4    동시 실행수(1 = 직렬·출력 그대로 흘림)
//       node scripts/run-tests.mjs --fail-fast        첫 실패에서 중단(종전 기본)
//       node scripts/run-tests.mjs --verbose          통과한 파일의 출력도 전부 표시(병렬 모드)
//       node scripts/run-tests.mjs --slowest[=N]      끝에 느린 파일 N건 표시(기본 10 · 병렬화 상한 진단용)
//       node scripts/run-tests.mjs --scope=kit,desktop 지정 디렉터리의 *.test.mjs 만 수집(src→dist 매핑 생략)
//                                                     — 빌드 산출물이 없는 면(윈도우 CI)이 이 러너를 그대로 쓰게 한다
//       node scripts/run-tests.mjs --budget=45         유닛 파일당 상한(초). 넘으면 통과해도 실패로 본다(#2457)
//       node scripts/run-tests.mjs --shard=2/6         전체를 6조각으로 나눈 둘째 조각만(CI 가 잡 여럿으로 나눠 돈다 — 아래 «조각»)
//       node scripts/run-tests.mjs --pg                ⑤계층: src/**/*.pg-test.mjs(실 Postgres — ITEMS_DATABASE_URL 필수 · 직렬)
//       node scripts/run-tests.mjs --write-weights     이번 실행의 파일별 시간을 scripts/test-weights.json 에 적는다(조각 균형용)
//
// ── 조각 (#5603) ────────────────────────────────────────────────────────────────
// CI 는 이 러너를 **잡 여럿으로 나눠** 부른다(`--shard=i/N`). 한 잡이 1,200 파일을 혼자 돌던 때 유닛만 511초였다(4코어 · CPU 합
//  1749초) — 코어를 늘릴 수 없으니 러너를 늘린다. 나눔은 scripts/test-weights.json(파일별 초 — 2초 넘는 것만)을 보고 무거운 것부터
//  가벼운 조각에 얹는다. 그 표가 낡거나 비어도 **빠지는 파일은 없다**(균형만 흐트러진다 — test-runner-schedule.mjs shardFiles).
//  혼자 도는 시험은 러너 한 대를 통째로 쓰므로 비용을 코어 수만큼 곱해 센다.
import { readdirSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { availableParallelism } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { snapshotRealHome, verifyRealHome, formatChanges } from "./testguard-real-home.mjs";
import { testChildEnv } from "./test-runner-env.mjs";
import { readHead, isSoloTest, soloLast, mayStart, parseShard, shardFiles, usesBrowser, BROWSER_DIR } from "./test-runner-schedule.mjs";
import { findChrome, warmChrome } from "./headless-chrome.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ENV_FILE_TESTS = new Set(["dist/org/delivery/static-context.test.js"]);
// 기본 동시 실행수 — 코어 수를 그대로 쓰지 않고 8 에서 끊는다. 실측(160건 120초)에서 최장 1건이 36초라
//  병렬 상한이 그 파일에 걸려 j=4 와 j=10 의 wall 이 같다. 낮게 잡을수록 부하로 인한 타이밍 flake 가 적다.
const DEFAULT_JOBS = Math.min(availableParallelism(), 8);
const TEST_ENV = testChildEnv();

const opts = { list: false, itest: false, pg: false, build: false, failFast: false, verbose: false, slowest: 0, jobs: null, scope: [], budget: 0, shard: null, writeWeights: false };
// 조각 균형용 파일별 시간(초). 없거나 깨져 있어도 러너는 돈다 — 모르는 파일은 1초로 센다.
const WEIGHTS_FILE = path.join(ROOT, "scripts", "test-weights.json");
const WEIGHT_FLOOR_MS = 2000;   // 이보다 빠른 파일은 적지 않는다(1,000줄짜리 표가 PR 마다 흔들린다) — 기본값 1초로 센다
const SOLO_COST = 4;            // 혼자 도는 시험 1초 = 병렬 묶음의 4초(CI 러너 4코어를 통째로 쓴다)
const posix = (f) => f.split(path.sep).join("/");
const WEIGHTS = (() => { try { return JSON.parse(readFileSync(WEIGHTS_FILE, "utf8")); } catch { return {}; } })();
// --scope 가 고를 수 있는 면 — 여기 없는 이름은 오타로 보고 죽인다(0건 매치 = 거짓 green 방지, --list 와 같은 원칙).
//  #6197 mobile — 휴대폰 앱의 셸 · 설정 시험. 루트 npm ci 의 esbuild 를 함께 쓴다(윈도우 잡은 --scope=kit,desktop 이라 여기 안 닿는다).
const MJS_DIRS = ["kit", "scripts", "deploy", "desktop", "mobile"];
const filters = [];
const argv = process.argv.slice(2);
const die = (msg) => {
  console.error(msg);
  process.exit(2);
};
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  const eq = a.indexOf("=");
  const key = eq > 0 ? a.slice(0, eq) : a;
  const val = eq > 0 ? a.slice(eq + 1) : null;
  const num = (v, what) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1) die(`${what} 는 1 이상의 정수여야 합니다: ${v}`);
    return n;
  };
  if (key === "--list") opts.list = true;
  else if (key === "--itest") opts.itest = true;
  else if (key === "--pg") opts.pg = true;
  else if (key === "--write-weights") opts.writeWeights = true;
  else if (key === "--shard") {
    opts.shard = parseShard(val ?? argv[++i]);
    if (!opts.shard) die(`--shard 는 i/N 꼴이어야 합니다(1 ≤ i ≤ N): ${val ?? argv[i] ?? ""}`);
  }
  else if (key === "--build") opts.build = true;
  else if (key === "--fail-fast") opts.failFast = true;
  else if (key === "--verbose") opts.verbose = true;
  else if (key === "--slowest") opts.slowest = val === null ? 10 : num(val, "--slowest");
  else if (key === "--jobs" || key === "-j") opts.jobs = num(val ?? argv[++i], "--jobs");
  else if (key === "--budget") opts.budget = num(val ?? argv[++i], "--budget");
  else if (key === "--scope") {
    opts.scope = String(val ?? argv[++i] ?? "").split(",").map((x) => x.trim()).filter(Boolean);
    if (!opts.scope.length) die("--scope 에 디렉터리를 지정하세요 (예: --scope=kit,desktop)");
    const unknown = opts.scope.filter((d) => !MJS_DIRS.includes(d));
    if (unknown.length) die(`--scope 에 알 수 없는 면: ${unknown.join(", ")}\n(가능: ${MJS_DIRS.join(", ")})`);
  }
  else if (/^-j\d+$/.test(a)) opts.jobs = num(a.slice(2), "--jobs");
  // 알 수 없는 옵션을 부분문자열 필터로 삼으면 0 건 매치 → "✓ 0 test files passed" 로 **거짓 green** 이 된다.
  else if (a.startsWith("-")) die(`알 수 없는 옵션: ${a}\n(사용법은 ${path.relative(ROOT, fileURLToPath(import.meta.url))} 머리 주석)`);
  else filters.push(a);
}
if (opts.pg && (opts.itest || opts.scope.length)) die("--pg 는 --itest · --scope 와 함께 쓸 수 없습니다");
// 표는 전체를 한 번 돌린 결과로만 고친다 — 일부만 돌린 시간으로 덮으면 나머지 파일의 몫이 사라진다.
if (opts.writeWeights && (opts.shard || filters.length || opts.list)) die("--write-weights 는 전체 실행에서만 씁니다(--shard · 필터 · --list 없이)");
// 실 DB 주소 없이 돌리면 105건이 저마다 다른 말로 죽는다 — 원인 하나를 먼저 말한다.
if (opts.pg && !opts.list && !process.env.ITEMS_DATABASE_URL) die("--pg 는 실 Postgres 가 필요합니다 — ITEMS_DATABASE_URL 을 주세요(버려도 되는 DB · 스키마는 initAllSchemas 로 먼저)");

// ── 빌드(선택) — `npm test` 는 종전 `npm run build && …` 였다. && 라서 빌드가 깨지면 테스트 결과를 하나도
//  못 봤다(웹 tsc 타입오류 하나가 노드 테스트 160건을 가린다). 여기서 돌리면 빌드 실패를 **기억해두고**
//  돌 수 있는 테스트는 돌린 뒤, 마지막에 둘 다 보고한다(빌드 실패는 종료코드에 그대로 반영).
let buildFailed = null;
if (opts.build) {
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  // ⚠ shell:true 가 윈도우에선 필수다 — Node 는 CVE-2024-27980 이후 **shell 없는 .cmd/.bat 실행을 거부**한다
  //  (`spawnSync npm.cmd EINVAL`, status=null). 그래서 여기서 `npm test` 의 빌드 단계가 **출력 한 줄 없이**
  //  실패했고, 러너는 설계대로 "빌드 실패지만 계속"으로 넘어가 **스테일하거나 없는 dist 로** 테스트를 돌렸다
  //  (실측 2026-08-20: 첫 실행에서 src 테스트 190여 건이 전부 '빌드 산출물 없음'). CI 는 ubuntu 라 안 걸렸고,
  //  windows 잡은 러너 대신 PowerShell 로 kit·desktop 만 순회해서 이 경로를 지나지 않는다.
  //  같은 계열을 데스크톱 앱에서 이미 겪었다(#1541 — 심이 lively.cmd 라 앱이 CLI 를 한 번도 못 불렀다).
  //  인자가 고정 리터럴("run","build")이라 shell 경유로 인한 인젝션 여지는 없다.
  const r = spawnSync(npm, ["run", "build"], { cwd: ROOT, stdio: "inherit", shell: process.platform === "win32" });
  if (r.status !== 0) {
    buildFailed = r.signal ? `signal ${r.signal}` : `exit ${r.status ?? 1}`;
    console.error(`\n✗ 빌드 실패 (${buildFailed}) — 그래도 돌 수 있는 테스트는 계속 돌린다(#1431).`);
    console.error("  ⚠ dist 가 스테일하거나 빠져 있을 수 있다. 아래 테스트 결과는 그 전제에서 읽어라.\n");
  }
}

/** dir 아래의 pg-test 전부 — collect() 가 유닛 수집에서 빼는 바로 그 파일들이다. */
function collectPg(dir) {
  return readdirSync(path.join(ROOT, dir), { recursive: true })
    .filter((p) => /\.pg-test\.mjs$/.test(p))
    .map((p) => path.join(dir, p))
    .sort();
}

function collect(dir, re) {
  const base = path.join(ROOT, dir);
  if (!existsSync(base)) return [];
  return readdirSync(base, { recursive: true })
    //  #6197 — 앱 폴더(desktop · mobile)는 그 안에 node_modules 를 깐다. 거기 실린 남의 패키지 시험을 우리 시험으로 돌리지 않는다.
    .filter((p) => re.test(p) && !/\.itest\.mjs$|\.pg-test\.mjs$/.test(p) && !p.split(path.sep).includes("node_modules"))
    .map((p) => path.join(dir, p))
    .sort();
}

let files;
if (opts.pg) {
  // ⑤계층(pg-test) — 실 Postgres 를 요구해 유닛 수집에서 빠지는 파일들. 종전엔 CI 워크플로에 파일마다 스텝으로 손수 적었다
  //  (106 스텝 · 직렬 429초). 이제 여기서 자동으로 모으고 CI 는 조각으로 나눠 돈다 — 등록을 빠뜨릴 자리 자체가 없다.
  files = [...collectPg("src"), ...collectPg(path.join("apps", "builtin"))];
} else if (opts.itest) {
  // ②계층(itest) — 실 DB 필요. 기본 수집의 제외 규칙과 대칭이며, .env 를 자동 적용한다.
  files = readdirSync(path.join(ROOT, "scripts"), { recursive: true })
    .filter((p) => /\.itest\.mjs$/.test(p))
    .map((p) => path.join("scripts", p))
    .sort();
} else if (opts.scope.length) {
  // ③계층(면 한정) — src→dist 매핑을 건너뛴다. 윈도우 CI 는 `npm ci`·빌드를 하지 않으므로(kit/desktop 은
  //  node 내장 + 자기 모듈뿐) dist 를 수집하면 전부 '빌드 산출물 없음' 이 된다. 종전엔 그래서 러너를 아예
  //  안 쓰고 PowerShell foreach 로 직렬 순회했고, 그 바람에 **러너가 심는 가드(실 홈 오염·격리 preflight)가
  //  윈도우에서 하나도 안 돌았다**(#2457).
  files = opts.scope.flatMap((d) => collect(d, /\.test\.mjs$/));
} else {
  const srcTests = collect("src", /\.test\.ts$/).map((p) =>
    path.join("dist", path.relative("src", p).replace(/\.ts$/, ".js")),
  );
  const APPS = path.join("apps", "builtin");
  const appTests = collect(APPS, /\.test\.ts$/).map((p) => path.join("dist", "builtin-apps", path.relative(APPS, p).replace(/\.ts$/, ".js")));
  const mjsTests = MJS_DIRS.flatMap((d) => collect(d, /\.test\.mjs$/));
  files = [...srcTests, ...appTests, ...mjsTests];
}
if (filters.length) files = files.filter((f) => filters.some((s) => f.includes(s)));
// 혼자 도는 시험(`// @lively-test exclusive`, 근거는 test-runner-schedule.mjs) — 맨 뒤로 모아 병렬 묶음이 끝난 뒤 하나씩 돌린다.
const SOLO = new Set(files.filter((f) => { try { return isSoloTest(readHead(path.join(ROOT, f))); } catch { return false; } }));
const collected = files;   // 조각으로 나누기 전의 전체 — --write-weights 가 «이번 계층의 파일» 을 안다
if (opts.shard) {
  const costOf = (f) => Math.max(0.1, Number(WEIGHTS[posix(f)]) || 1) * (SOLO.has(f) ? SOLO_COST : 1);
  files = shardFiles(files, opts.shard.total, costOf)[opts.shard.index - 1];
}
files = soloLast(files, SOLO);

if (opts.list) {
  //  한 번에 쓰고 다 비운 뒤 끝낸다 — 줄마다 찍고 곧바로 process.exit 하면 파이프로 받는 쪽이 늦을 때 꼬리가 버려진다(리눅스 실측:
  //   파이프 용량을 넘는 몫은 비동기로 남고 exit 이 그것을 버린다. 사용자의 파이프 총량이 한도를 넘은 기계에선 새 파이프가 4KB 라
  //   39KB 목록도 잘린다 — 맨 뒤에 모인 혼자 도는 파일이 통째로 빠졌다, #5029 PR #1537 첫 판의 CI).
  const listing = files.map((f) => `${f}\n`).join("");
  await new Promise((done) => process.stdout.write(listing, done));
  process.exit(0);
}
if (!files.length) {
  console.error(filters.length ? `일치하는 테스트가 없습니다: ${filters.join(" ")}`
    : opts.shard ? `조각 ${opts.shard.index}/${opts.shard.total} 에 든 테스트가 없습니다 — 조각 수가 파일 수(${collected.length})보다 많다`
    : "발견된 테스트가 없습니다");
  process.exit(1);
}

// 테스트를 하나라도 띄우기 전에 격리 린트를 선행한다. R3 위반 테스트가 setup/에 추가돼도 알파벳 순서나
// 병렬 스케줄 때문에 린트보다 먼저 실행되어 capability를 얻는 창이 없어야 한다. 필터로 한 파일만 돌려도 동일하다.
if (!opts.itest && !opts.pg) {
  const isolationPreflight = path.join(ROOT, "kit", "testlib", "test-isolation-lint.test.mjs");
  const r = spawnSync(process.execPath, [isolationPreflight], { cwd: ROOT, stdio: "inherit", env: TEST_ENV });
  if (r.status !== 0) {
    console.error("\n✗ 테스트 격리 preflight 실패 — 어떤 테스트도 실행하지 않았습니다.");
    process.exit(r.status ?? 1);
  }
}

// 빌드 산출물 누락 — 종전엔 여기서 즉시 exit 해 **한 건 때문에 전체가 안 돌았다**. 이제 누락분만 실패로
//  기록하고(조용히 건너뛰면 거짓 green) 나머지는 그대로 돌린다.
const missing = new Set(files.filter((f) => !existsSync(path.join(ROOT, f))));
if (missing.size) {
  console.error(`빌드 산출물이 없습니다 (npm run build 먼저?):\n  ${[...missing].join("\n  ")}\n`);
}

// ── 실 홈 오염 가드 (전역 안전망) ────────────────────────────────────────────
//  아래 LIVELY_NO_BROWSER 와 같은 자리의 같은 논리다 — 개별 테스트가 각자 격리하는 게 원칙이지만,
//  **관례를 모르는 새 테스트**가 뚫는 걸 러너에서 한 번 더 막는다. 다만 브라우저와 달리 홈 오염은
//  막을 지점이 하나가 아니라(env 상속·PATH·직접 쓰기…) 사전 차단이 불가능하다. 그래서 결과를 본다:
//  실행 전 지문을 떠 두고, 끝나고 달라졌으면 되돌린 뒤 실패로 보고한다. 상세 근거는 testguard-real-home.mjs.
const homeSnap = snapshotRealHome();
let homeChanges = null;
const checkRealHome = () => {
  if (homeChanges) return homeChanges;               // 한 번만 — exit 핸들러와 보고부가 둘 다 부른다
  homeChanges = verifyRealHome(homeSnap);
  return homeChanges;
};
//  어떤 경로로 끝나도(예외·중단 포함) 사람의 환경은 원상태로 돌려준다. 보고는 아래 정상 경로가 맡는다.
process.on("exit", () => {
  const c = checkRealHome();
  if (c.length) {
    console.error(formatChanges(c));
    if (!process.exitCode) process.exitCode = 1;
  }
});

// ── 크롬 예열 — 브라우저 시험은 예열이 끝난 뒤에 띄운다(근거: headless-chrome.mjs warmChrome · 판정: test-runner-schedule.mjs usesBrowser) ──
//  병렬일 땐 예열이 다른 시험과 나란히 돈다. 차례는 바꾸지 않는다 — 예열 중에 차례가 브라우저 시험에 오면 그 뒤 파일도 함께 기다린다.
//   CI 조각에선 첫 브라우저 시험이 시작 13~61초 뒤에야 차례가 오고 예열은 3~12초라 대개 아무도 안 기다린다.
//   직렬(-j 1)에선 spawnSync 가 이벤트 루프를 막아 예열이 첫 브라우저 시험 앞에서 차례로 돈다.
//  예열이 실패하거나 상한(90초)에 걸려도 브라우저 시험은 그대로 띄운다 — 판정은 시험이 제 상한으로 한다(예열은 시험을 바꾸지 않는다).
//  중단(SIGINT·SIGTERM)이나 --fail-fast 로 멈추면 예열 크롬을 거둔다(warmAbort) — 남은 예열을 기다리며 매달리지 않는다.
const BROWSER = new Set(files.filter((f) => {
  if (!posix(f).startsWith(BROWSER_DIR) || missing.has(f)) return false;
  try { return usesBrowser(readFileSync(path.join(ROOT, f), "utf8")); } catch { return false; }
}));
const warm = { pending: false, done: null, heldAt: 0 };
const warmAbort = new AbortController();
const chromeBin = BROWSER.size && process.env.LIVELY_TEST_CHROME_WARM !== "0" ? findChrome() : null;
if (chromeBin) {
  warm.pending = true;
  warm.done = warmChrome(chromeBin, { signal: warmAbort.signal }).then((r) => {
    warm.pending = false;
    if (warmAbort.signal.aborted) return;   // 중단·첫 실패로 거둔 예열 — 알릴 것이 없다
    const secs = (r.ms / 1000).toFixed(1);
    const held = warm.heldAt ? ` · 그동안 브라우저 시험이 ${((Date.now() - warm.heldAt) / 1000).toFixed(1)}s 기다렸다` : "";
    console.log(r.ok
      ? `— 크롬 예열 ${secs}s — 브라우저 시험 ${BROWSER.size}건은 이 뒤에 띄운다${held}`
      : `— 크롬 예열 실패 ${secs}s(${r.note}) — 브라우저 시험 ${BROWSER.size}건은 그대로 띄운다${held}`);
  });
}
const heldForWarm = (f) => warm.pending && BROWSER.has(f);

// --pg 도 --itest 처럼 실 DB 하나를 나눠 쓰니 직렬 고정이다(명시적 -j 로만 덮는다).
const jobs = Math.max(1, Math.min(opts.jobs ?? (opts.itest || opts.pg ? 1 : DEFAULT_JOBS), files.length));
const argsFor = (f) => (opts.itest || ENV_FILE_TESTS.has(f) ? ["--env-file-if-exists=.env", f] : [f]);
const label = (r) => (r.missing ? "빌드 산출물 없음" : r.signal ? `signal ${r.signal}` : `exit ${r.status ?? 1}`);

const results = new Array(files.length).fill(null);
const live = new Map(); // child → idx (중단 시 자식 정리용)
let done = 0;
let failed = 0;
let interrupted = false;
const t0 = Date.now();
let wake = () => {};   // 병렬 펌프를 다시 돌린다 — 예열을 기다리던 중(돌고 있는 자식 0)에 중단돼도 끝나게

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    if (interrupted) return;
    interrupted = true;
    console.error(`\n${sig} — 실행 중인 테스트 ${live.size}건 정리 후 중단합니다.`);
    for (const c of live.keys()) c.kill("SIGKILL");
    warmAbort.abort();
    wake();
  });
}

const record = (idx, r) => {
  results[idx] = r;
  done++;
  if (r.status !== 0) failed++;
};

// --pg 는 직렬이어도 아래 버퍼링 경로로 돈다 — CI 로그가 통과 105줄 + 실패한 파일의 전문으로 읽힌다(종전엔 스텝 106개가 그 일을 했다).
//  한 파일을 눈으로 따라가려면 `node <파일>` 로 직접 돌린다.
if (jobs === 1 && !opts.pg) {
  // 직렬 — 종전과 같이 자식 출력을 그대로 흘린다(버퍼링 없음). 한 건을 눈으로 따라갈 때 이 모드.
  for (let idx = 0; idx < files.length; idx++) {
    if (interrupted) break;
    const f = files[idx];
    if (missing.has(f)) {
      record(idx, { f, ms: 0, status: 1, signal: null, missing: true });
    } else {
      if (heldForWarm(f)) { warm.heldAt ||= Date.now(); await warm.done; if (interrupted) break; }
      const t = Date.now();
      const r = spawnSync(process.execPath, argsFor(f), { cwd: ROOT, stdio: "inherit", env: TEST_ENV });
      record(idx, { f, ms: Date.now() - t, status: r.status, signal: r.signal });
    }
    const r = results[idx];
    if (r.status !== 0) console.error(`\n✗ FAIL (${done}/${files.length}) ${f} — ${label(r)}`);
    if (failed && opts.failFast) break;
  }
} else {
  const report = (r) => {
    const secs = `${(r.ms / 1000).toFixed(1)}s`;
    if (r.status === 0) {
      if (opts.verbose && r.out?.trim()) console.log(`\n── ✓ ${r.f} (${secs}) ──\n${r.out.trimEnd()}`);
      else console.log(`✓ (${done}/${files.length}) ${r.f}  ${secs}`);
      return;
    }
    console.error(`\n──── ✗ FAIL ${r.f} — ${label(r)} (${secs}) ────`);
    if (r.out?.trim()) process.stderr.write(r.out.endsWith("\n") ? r.out : `${r.out}\n`);
    console.error(`──── ✗ FAIL 끝: ${r.f} ────`);
  };

  let next = 0;
  let soloAnnounced = false;
  await new Promise((resolve) => {
    const pump = () => {
      let holding = false;
      while (!interrupted && !(opts.failFast && failed) && next < files.length && mayStart(SOLO.has(files[next]), live.size, jobs)) {
        //  예열이 안 끝났으면 브라우저 시험에서 멈춘다(차례는 바꾸지 않는다 — 뒤의 파일도 함께 기다린다). 예열이 끝나면 다시 돈다.
        if (heldForWarm(files[next])) { warm.heldAt ||= Date.now(); holding = true; break; }
        const idx = next++;
        if (SOLO.has(files[idx]) && !soloAnnounced) {
          soloAnnounced = true;
          console.log(`— 혼자 도는 시험 ${files.length - idx}건(벽시계 마감 단언 · @lively-test exclusive) — 하나씩 돌린다`);
        }
        const f = files[idx];
        if (missing.has(f)) {
          record(idx, { f, ms: 0, status: 1, signal: null, missing: true });
          report(results[idx]);
          continue;
        }
        const t = Date.now();
        // LIVELY_NO_BROWSER: 어떤 테스트가 lively CLI 를 프로세스로 띄우든 **실행한 사람의 브라우저를 못 열게**
        //  한다(#1717 — device 로그인이 승인 URL 을 `open` 으로 띄워 `npm test` 한 번에 실 탭 5개가 떴다).
        //  개별 테스트도 noBrowserEnv() 로 각자 거는 게 원칙이지만(직접 실행 경로), 여기서 한 번 더 덮어
        //  **새로 추가되는 테스트가 이 관례를 몰라도** 러너 경로에선 안 뚫린다.
        const child = spawn(process.execPath, argsFor(f), { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"], env: TEST_ENV });
        live.set(child, idx);
        const chunks = [];
        child.stdout.on("data", (d) => chunks.push(d));
        child.stderr.on("data", (d) => chunks.push(d));
        let settled = false;
        const finish = (status, signal, err) => {
          if (settled) return;
          settled = true;
          live.delete(child);
          const out = Buffer.concat(chunks).toString() + (err ? `\n[러너] 자식 실행 실패: ${err.message}\n` : "");
          record(idx, { f, ms: Date.now() - t, status, signal, out });
          report(results[idx]);
          pump();
        };
        child.on("error", (err) => finish(err.code === "ENOENT" ? 127 : 1, null, err));
        child.on("close", (status, signal) => finish(status, signal));
      }
      if (live.size === 0 && !holding) resolve();
    };
    wake = pump;
    warm.done?.then(pump);
    pump();
  });
}
//  여기까지 예열이 안 끝났다면 브라우저 시험에 차례가 안 온 실행이다(--fail-fast · 중단) — 예열 크롬을 거둔다.
if (warm.pending) warmAbort.abort();

// ── 보고 ──
const wall = `${((Date.now() - t0) / 1000).toFixed(1)}s`;
const ran = results.filter(Boolean);
const fails = ran.filter((r) => r.status !== 0);
const notRun = files.length - ran.length;
// 실 홈이 더럽혀졌으면 **테스트가 전부 통과해도 green 이 아니다** — 격리 실패는 그 자체로 결함이다.
//  상세 출력·원복은 exit 핸들러가 한다(여기선 판정만 — 두 번 찍지 않도록).
const homeDirty = checkRealHome();

// ── 파일당 시간 예산 (#2457) ─────────────────────────────────────────────────
//  유닛 파일 하나가 상한을 넘으면 **통과해도 실패**로 본다. 넘는다는 건 그 파일이 유닛이 아니라
//  통합이거나(계층을 옮겨라), 뭔가를 기다리고 있다는 뜻이다 — 후자가 이번 사고였다. 실측: DB 주소가
//  없는데도 pg 기본값(localhost:5432)으로 붙어 6개 파일이 CI 에서 60초씩 대기했고, 그게 **넉 달간**
//  아무도 눈치채지 못한 채 매 PR 의 CPU 를 태웠다. 예산이 있었다면 첫날 잡혔다.
//  ⚠ 기본은 끔(0) — 면마다 정상 속도가 다르다(윈도우는 프로세스 기동이 훨씬 비싸다). CI 리눅스 잡이
//   명시적으로 켠다(.github/workflows/test.yml).
const overBudget = opts.budget
  ? ran.filter((r) => !r.missing && r.status === 0 && r.ms > opts.budget * 1000).sort((a, b) => b.ms - a.ms)
  : [];

if (opts.slowest) {
  const top = ran.filter((r) => !r.missing).sort((a, b) => b.ms - a.ms).slice(0, opts.slowest);
  const sum = ran.reduce((s, r) => s + r.ms, 0) || 1;
  console.log(`\n느린 ${top.length}건 (합계 ${(sum / 1000).toFixed(1)}s — 병렬 wall 의 하한은 최장 1건):`);
  for (const r of top) console.log(`  ${((r.ms / 1000).toFixed(1) + "s").padStart(7)}  ${((r.ms / sum) * 100).toFixed(1).padStart(4)}%  ${r.f}`);
}

// ── 조각 균형용 시간표 갱신(선택) — 전부 통과한 전체 실행에서만. 다른 계층(유닛 ↔ pg)의 몫은 건드리지 않는다. ──
if (opts.writeWeights && ran.length === collected.length && ran.every((r) => r.status === 0)) {
  const mine = new Set(collected.map(posix));
  const next = Object.fromEntries(Object.entries(WEIGHTS).filter(([k]) => !mine.has(k)));
  for (const r of ran) if (r.ms >= WEIGHT_FLOOR_MS) next[posix(r.f)] = Math.round(r.ms / 1000);
  const sorted = Object.fromEntries(Object.keys(next).sort().map((k) => [k, next[k]]));
  writeFileSync(WEIGHTS_FILE, `${JSON.stringify(sorted, null, 1)}\n`);
  console.log(`\n시간표 갱신: ${path.relative(ROOT, WEIGHTS_FILE)} (${Object.keys(sorted).length}건 · ${WEIGHT_FLOOR_MS / 1000}초 이상만)`);
} else if (opts.writeWeights) {
  console.error("\n시간표는 그대로 둡니다 — 전부 통과한 전체 실행의 시간만 적습니다(실패 · 중단 · 미실행이 있었다).");
}

const shardNote = opts.shard ? `, 조각 ${opts.shard.index}/${opts.shard.total}` : "";
const suffix = `${wall}${jobs > 1 ? `, -j ${jobs}` : ", 직렬"}${shardNote}`;
if (!fails.length && !buildFailed && !interrupted && !homeDirty.length && !overBudget.length) {
  console.log(`\n✓ ${ran.length} test files passed (${suffix})`);
  process.exitCode = 0;
} else {
  // 테스트는 다 통과했는데 빌드만 깨졌거나 중간에 중단된 경우가 있다 — 그때 "0/N 실패"는 오독을 부른다.
  const onlyCause = buildFailed ? "빌드 실패" : interrupted ? "중단"
    : overBudget.length ? `시간 예산 초과(${opts.budget}s)` : "실 홈 오염(테스트 격리 실패)";
  console.error(
    fails.length
      ? `\n✗ ${fails.length}/${files.length} 실패 (${suffix})`
      : `\n✗ ${onlyCause} — 실행한 ${ran.length}건은 전부 통과 (${suffix})`,
  );
  for (const r of fails) console.error(`   ${r.f} — ${label(r)}`);
  if (buildFailed) console.error(`   [빌드] npm run build — ${buildFailed}`);
  if (overBudget.length) {
    console.error(`\n   ⏱ 파일당 예산 ${opts.budget}s 초과 ${overBudget.length}건 — 통과했지만 너무 느리다:`);
    for (const r of overBudget) console.error(`      ${(r.ms / 1000).toFixed(1)}s  ${r.f}`);
    console.error("   → 무언가를 기다리는 중이거나(그게 결함이다) 유닛이 아니라 통합이다(*.itest.mjs 로).");
  }
  if (notRun) console.error(`   … ${notRun}건 미실행 (${interrupted ? "중단" : "--fail-fast"})`);
  if (fails.length) console.error(`\n   실패분만 재실행: node scripts/run-tests.mjs ${fails.map((r) => r.f).join(" ")}`);
  // 종료코드: 종전과 같이 **첫 실패의 exit code** 를 전파(빌드 실패뿐이면 1, 중단은 130).
  process.exitCode = fails[0]?.status ?? (buildFailed ? 1 : interrupted ? 130 : 1);
}
