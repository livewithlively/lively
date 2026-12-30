import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { compare, controlResults, coverage, runnerResults, tapCounts, totals } from "./os-regression-baseline.mjs";
import controlReport from "./os-regression-baseline-control.mjs";
import { serialLog } from "./os-regression-baseline-serial.mjs";
import { collectionMethod, fingerprint, isolatedEnv, measure } from "./os-regression-baseline-measure.mjs";
import { parseReport, serverURL } from "./os-regression-baseline-v8.mjs";
import { collectEffects } from "./os-regression-baseline-effects.mjs";

const tap = "# tests 4\n# pass 3\n# fail 0\n# cancelled 0\n# skipped 1\n# todo 0\n";
const lcov = "TN:\nSF:dist/f.js\nFNF:2\nFNH:1\nBRF:4\nBRH:2\nLF:10\nLH:8\nend_of_record\n";
const running = "── ✓ dist/f.test.js (0.3s) ──\n" + tap;
const snapshot = () => ({
  schema: 1, repository: "lively", method: { command: "test", coverage: "v8", environment: "linux" },
  files: { "src/f.test.ts": { group: "unit", blob: "source" }, "src/f.pg-test.mjs": { group: "postgres", blob: "pg" } },
  results: runnerResults(running), exit: 0,
  coverage: coverage(lcov, "lively"), effects: { writes: 1, notifications: 0, sends: 1 },
});

test("직렬 러너의 실제 출력 구간만 구분해 여러 바이트의 글자·실패·빈 출력도 복원한다", () => {
  const prefix = Buffer.from("준비 중\n"), first = Buffer.from(tap + "글\n"), last = Buffer.from("오류\n");
  const bytes = Buffer.concat([prefix, first, last]);
  const row = (file, from, to, status = 0) => JSON.stringify({ file, from, to, status, ms: 208 });
  const stop = prefix.length + first.length;
  const report = [row("dist/ok.test.js", prefix.length, stop), row("kit/empty.test.mjs", stop, stop),
    row("dist/ng.test.js", stop, bytes.length, 1)].join("\n");
  const log = serialLog(bytes, report);
  const lint = "/tmp/archive/kit/testlib/test-isolation-lint.test.mjs";
  assert.equal(serialLog(bytes, row(lint, 0, prefix.length) + "\n" + report), log);
  assert.throws(() => serialLog(bytes, row(lint, 0, prefix.length, 1) + "\n" + report));
  assert.doesNotMatch(log, /준비 중/);
  assert.match(log, /글/);
  const results = runnerResults(log);
  assert.equal(results["src/ok.test.ts"].tap.pass, 3);
  assert.equal(results["kit/empty.test.mjs"].passed, true);
  assert.equal(results["src/ng.test.ts"].passed, false);
  assert.throws(() => serialLog(bytes.subarray(0, -1), report));
  assert.throws(() => serialLog(bytes, report + "\n" + report));
});

test("측정 원본 누락은 중단하고, 별도 조사에서만 파일명과 잘린 길이를 기록한다", () => {
  const reports = [];
  const broken = Buffer.from('{"result":[{"url":"unfinished');
  assert.throws(() => parseReport("a", broken), e => !e.message.includes("unfinished"));
  assert.equal(parseReport("a", broken, row => reports.push(row)), null);
  assert.equal(parseReport("b", Buffer.alloc(0), row => reports.push(row)), null);
  assert.deepEqual(reports, [{ name: "a", bytes: broken.length }, { name: "b", bytes: 0 }]);
  assert.throws(() => parseReport("a", Buffer.from("{}")), /형식/);
  assert.deepEqual(parseReport("c", Buffer.from('{"result":[]}')), { result: [] });
});

test("대상 밖 소스와 개인 환경은 수집에서 제외한다", () => {
  assert.equal(serverURL("file:///work/dist/test.js?run=2", "/work"), "file:///work/dist/test.js");
  for (const path of ["file:///work/dist/x.test.js","file:///work/other/x.js","file:///work/dist/node_modules/x.js","node:fs"])
    assert.equal(serverURL(path, "/work"), null);
  const env = isolatedEnv("/tmp/local");
  assert.equal(env.HOME, "/tmp/local");
  assert.ok(Object.keys(env).every(key => ["HOME", "PATH", "USER", "LANG", "TZ", "CI", "GOMAXPROCS", "CHROME_BIN", "LD_LIBRARY_PATH"].includes(key)));
  assert.match(collectionMethod("lively", "10.1.3").coverage, /c8@10\.1\.3/);
  assert.match(collectionMethod("lvly-cloud").coverage, /test-coverage/);
  assert.throws(() => collectionMethod("other"));
});

test("별도로 설치한 Node와 함께 제공된 npm을 찾고 사용자의 검색 경로는 이어받지 않는다", () => {
  const bin = join(tmpdir(), "node 22", "bin");
  const env = isolatedEnv("/tmp/local", join(bin, "node"));
  assert.deepEqual(env.PATH.split(delimiter), [bin, "/usr/local/bin", "/usr/bin", "/bin"]);
  assert.equal(isolatedEnv("/tmp/local").PATH.split(delimiter)[0], dirname(process.execPath));
  assert.throws(() => isolatedEnv("/tmp/local", "node"), /실행 경로/);
  assert.throws(() => isolatedEnv("/tmp/local", join(bin + delimiter + "other", "node")), /실행 경로/);
});

test("실행기의 축약·상세·실패 출력을 파일별로 나누고 원본 경로로 되돌린다", () => {
  const results = runnerResults(running +
    "✓ (2/3) scripts/empty.test.mjs  0.2s\n" +
    "──── ✗ FAIL dist/builtin-apps/demo/server/send.test.js — exit 1 (0.4s) ────\n실패\n");
  assert.deepEqual(results["src/f.test.ts"].tap, { tests: 4, pass: 3, fail: 0, cancelled: 0, skipped: 1, todo: 0 });
  assert.equal(results["scripts/empty.test.mjs"].tap, null);
  const custom = runnerResults("── ✓ kit/check.test.mjs (0.5s) ──\nok  첫째\nok  둘째\n");
  assert.equal(custom["kit/check.test.mjs"].checks, 2);
  assert.ok(compare({ ...snapshot(), results: custom },
    { ...snapshot(), results: runnerResults("── ✓ kit/check.test.mjs (0.5s) ──\nok  첫째\n") }).length);
  assert.equal(results["apps/builtin/demo/server/send.test.ts"].passed, false);
  assert.throws(() => runnerResults(""), /파일별 결과/);
  assert.throws(() => runnerResults(running + running), /중복/);
  assert.throws(() => tapCounts("# tests 5"), /집계/);
  assert.throws(() => tapCounts(tap.replace("pass 3", "pass 2")), /합/);
});

test("여러 번 나눠 실행할 때 다시 찍힌 첫 격리 검사를 직전 파일에 더하지 않는다", () => {
  const lint = "ok  사전 검사 1\nok  사전 검사 2\ntest-isolation lint: 2 passed  (kit 스캔 3개)\n";
  const head = "── ✓ scripts/pane.test.mjs (1.0s) ──\nok  화면\n";
  const warm = "— 크롬 예열 4.7s — 브라우저 시험 2건\n";
  const read = s => runnerResults(s)["scripts/pane.test.mjs"].checks;
  assert.equal(read(lint + head + lint + warm), 1);
  assert.equal(read(lint + head + lint.replace("검사 1", "다른 검사") + warm), 3);
  assert.equal(read(lint + head + lint), 3);
  assert.equal(read(head + lint + warm), 3);
  const own = runnerResults(lint + "── ✓ kit/testlib/test-isolation-lint.test.mjs (1.0s) ──\n" + lint + warm);
  assert.equal(own["kit/testlib/test-isolation-lint.test.mjs"].checks, 2);
});

test("개별 출력 없이 통과 수만 남긴 시험도 감소를 잡고, 항목과 합계를 중복 집계하지 않는다", () => {
  const head = "── ✓ scripts/icon.test.mjs (0.7s) ──\n";
  const totals = n => runnerResults(head + "icon: " + n + " 통과 · 0 실패\n");
  assert.equal(totals(25)["scripts/icon.test.mjs"].checks, 25);
  assert.ok(compare({ ...snapshot(), results: totals(25) }, { ...snapshot(), results: totals(24) }).length);
  assert.equal(runnerResults(head + "ok  하나\n✓ icon: 1 통과 · 0 실패\n")["scripts/icon.test.mjs"].checks, 1);
  assert.equal(runnerResults(head + "✓ icon: 2 통과 · 0 실패\n")["scripts/icon.test.mjs"].checks, 2);
});

test("파일 실행 결과와 45초 초과 판정을 구분하고 새 초과를 잡는다", () => {
  const slow = runnerResults(running.replace("0.3s", "45.1s") +
    "✓ (2/3) scripts/short.test.mjs  45.0s\n" +
    "✓ (3/3) scripts/over.test.mjs  50.2s\n");
  assert.equal(slow["src/f.test.ts"].passed, true);
  assert.equal(slow["src/f.test.ts"].overBudget, true);
  assert.ok(!slow["scripts/short.test.mjs"].overBudget);
  assert.equal(slow["scripts/over.test.mjs"].overBudget, true);
  assert.match(compare(snapshot(), { ...snapshot(), results: slow }).join(" "), /시간 초과/);
});

test("제어 서버가 완료한 각 파일만 집계하고 개인 정보가 있는 시험 이름은 쓰지 않는다", async () => {
  const file = process.cwd() + "/dist/task.test.js";
  const counts = { tests: 3, passed: 1, failed: 1, cancelled: 0, skipped: 1, todo: 0 };
  const event = (name, file, passed) => ({ type: "test:complete", data: { file, name, nesting: 0, details: { passed } } });
  const events = [
    event("이름이 들어간 시험", file, true),
    { type: "test:summary", data: { file, counts } },
    event("dist/task.test.js", file, false),
    // 다른 파일과 동시에 실행하면 파일 완료가 요약보다 먼저 넘어올 수 있다.
    event("dist/early.test.js", process.cwd() + "/dist/early.test.js", true),
    event("dist/simple.test.js", process.cwd() + "/dist/simple.test.js", true),
    { type: "test:summary", data: { file: process.cwd() + "/dist/early.test.js",
      counts: { ...counts, passed: 2, failed: 0 } } },
    { type: "test:summary", data: { counts } },
  ];
  let log = "";
  for await (const row of controlReport(events)) log += row;
  assert.equal(log.includes("이름"), false);
  const result = controlResults(log);
  assert.equal(result["control/src/task.test.ts"].passed, false);
  assert.equal(result["control/src/task.test.ts"].tap.skipped, 1);
  assert.equal(result["control/src/early.test.ts"].tap?.pass, 2);
  assert.equal(result["control/src/early.test.ts"].tap?.skipped, 1);
  assert.equal(result["control/src/simple.test.ts"].tap, null);
  assert.throws(() => controlResults(log + log), /중복/);
  assert.throws(() => controlResults(log.replace('"tests":3', '"tests":4')), /합/);
  assert.throws(() => controlResults(log.replace("dist/task", "/tmp/task")), /경로/);
  assert.throws(() => controlResults(""), /파일별/);
});

test("제어 서버의 개별 집계가 빠지거나 전체와 어긋나면 측정을 확정하지 않는다", () => {
  const tap = { tests: 2, pass: 1, fail: 0, cancelled: 0, skipped: 1, todo: 0 };
  const row = (file, counts) => JSON.stringify({ file, passed: true, tap: counts });
  const first = row("dist/one.test.js", tap);
  const both = first + "\n" + row("dist/two.test.js", tap);
  const all = { ...tap, tests: 4, pass: 2, skipped: 2 };
  assert.equal(Object.keys(controlResults(both, all)).length, 2);
  assert.throws(() => controlResults(first + "\n" + row("dist/two.test.js", null), all), /누락/);
  assert.throws(() => controlResults(first, all), /전체/);
  assert.throws(() => controlResults(both, { ...all, pass: 3, skipped: 1 }), /전체/);
});

test("실행 줄·분기·함수의 분자와 분모를 합하고 비어 있거나 중복된 보고를 거절한다", () => {
  assert.deepEqual(totals(coverage(lcov + lcov.replace("dist/f", "dist/g"), "lively")),
    { lines: [16, 20], branches: [4, 8], functions: [2, 4] });
  assert.ok(coverage(lcov, "lvly-cloud")["control/src/f.ts"]);
  assert.throws(() => coverage("", "lively"), /비어/);
  assert.throws(() => coverage(lcov + lcov, "lively"), /중복/);
  assert.throws(() => coverage(lcov.replace("BRF:4", ""), "lively"), /항목/);
  assert.throws(() => coverage(lcov.replace("LH:8", "LH:11"), "lively"), /합/);
  assert.throws(() => coverage(lcov.replace("end_of_record", ""), "lively"), /잘렸/);
});

test("기존 시험 대체·누락·건너뜀·새 실패·부수 효과 변경을 한 가지씩 넣어 회귀로 검출한다", () => {
  assert.deepEqual(compare(snapshot(), snapshot()), []);
  for (const change of [
    s => { delete s.files["src/f.pg-test.mjs"]; },
    s => { s.files["src/f.test.ts"].blob = "different"; },
    s => { delete s.results["src/f.test.ts"]; },
    s => { s.results["src/f.test.ts"].passed = false; },
    s => { s.results["src/f.test.ts"].tap.skipped++; },
    s => { s.results["src/f.test.ts"].tap.pass--; },
    s => { s.results["src/f.test.ts"].tap = null; },
    s => { s.results["src/f.test.ts"].skipNotes++; },
    s => { s.results["src/new.test.ts"] = { passed: false }; },
    s => { s.exit = 1; },
    s => { s.method.coverage = "narrower"; },
    s => { s.effects.sends++; },
    s => { s.effects.notifications++; },
    s => { s.effects.writes--; },
  ]) {
    const after = snapshot();
    change(after);
    assert.ok(compare(snapshot(), after).length > 0, String(change));
  }
});

test("전체 비율이 올라도 파일별 감소를 막고 새 파일 때문에 전체 비율이 내려가도 막는다", () => {
  const after = snapshot();
  after.coverage["src/g.ts"] = { lines: [20, 20], branches: [12, 12], functions: [8, 8] };
  after.coverage["src/f.ts"].branches = [1, 2]; // 동일 비율이어도 실행했던 분기가 빠졌다.
  assert.deepEqual(compare(snapshot(), after), ["커버리지 감소 src/f.ts branches"]);
  after.coverage["src/f.ts"].branches = [2, 4];
  after.coverage["src/g.ts"].lines = [0, 20];
  assert.deepEqual(compare(snapshot(), after), ["커버리지 감소 전체 lines"]);
  delete after.coverage["src/f.ts"];
  assert.ok(compare(snapshot(), after).some(s => s.includes("누락")));
});

test("명시한 경로 이동만 인정하고 여러 파일의 수치를 하나로 대체할 수 없다", () => {
  const after = snapshot();
  after.coverage["src/g.ts"] = after.coverage["src/f.ts"];
  delete after.coverage["src/f.ts"];
  assert.deepEqual(compare(snapshot(), after, { "src/f.ts": "src/g.ts" }), []);
  assert.throws(() => compare(snapshot(), after, { "src/f.ts": "src/f.test.ts" }), /중복/);
  assert.throws(() => compare(snapshot(), after, { "src/nonexistent.ts": "src/g.ts" }), /없는 파일/);
});

test("실제 앱 설치·권한·알림·게시·위탁 진입점의 결과와 부수 효과를 대역으로 고정한다", async () => {
  const { install, chat, notifications, post, delegate } = await collectEffects(process.cwd());
  const writes = ["install:sample-app", "version:sample-app@1.1.0"];
  assert.deepEqual(install.new.result.seeded, ["sample-app"]);
  assert.deepEqual(install.existing.result.updated, ["sample-app"]);
  assert.deepEqual(install.new.writes, writes);
  assert.deepEqual(install.existing.writes, writes);
  assert.deepEqual(install.off.writes, []);
  assert.deepEqual(install.custom.writes, []);
  assert.deepEqual(install.override.writes, writes.slice(1));

  assert.deepEqual(chat.sent.deliveries, [{ session: "box-a", member: "owner", text: "(앱 「sample-app」에서 보냄)\n안녕하세요" }]);
  for (const blocked of [chat.revoked, chat.detached, chat.wrongOwner]) {
    assert.equal(blocked.status, 403);
    assert.deepEqual(blocked.deliveries, []);
  }
  assert.deepEqual(chat.gone, { status: 409, draft: true, deliveries: [] });
  assert.deepEqual(notifications.waiting.calls, [{ memberId: "owner", href: "#/s/box-a", kind: "session", dedupe_key: "ai-session:awaiting:box-a" }]);
  assert.equal(notifications.waiting.first.notified, 1);
  assert.equal(notifications.waiting.again.notified, 0);
  assert.equal(notifications.answered.calls.length, 0);
  assert.equal(notifications.denied.first.denied, 1);
  assert.equal(notifications.denied.first.notified, 0);

  assert.deepEqual(Object.values(post).map(p => [p.status, p.actions.filter(a => a === "send").length, p.checks]), [
    ["sent", 1, 2], ["failed", 0, 2], ["unknown", 1, 2], ["preview", 0, 1], ["sent", 0, 1], ["sent", 1, 2],
  ]);
  assert.deepEqual(post.retry.actions, ["open", "open", "prepare", "send", "check"]);
  assert.deepEqual(delegate, {
    completed: { decision: "finish", ok: true }, canceled: { decision: "stopped", ok: null },
    retry: { decision: "again", ok: null }, timeout: { decision: "finish", ok: false },
    denied: { decision: "refuse", ok: null },
  });
});

test("라이블리 병렬 수와 직렬 러너를 실행 명령에 빠짐없이 기록한다", () => {
  assert.equal(collectionMethod("lively", "10.1.3").command, "node scripts/run-tests.mjs -j 2 --budget=45 --verbose");
  assert.match(collectionMethod("lively", "10.1.3", 1).command, /--import=.*serial\.mjs scripts\/run-tests\.mjs -j 1 --budget=45 --verbose$/);
});

test("같은 이름의 다른 시험·이전 빌드·다른 사본이나 실행 기록과 섞일 때 수집을 중단한다", t => {
  const top = mkdtempSync(join(tmpdir(), "measure-source-"));
  t.after(() => rmSync(top, { recursive: true, force: true }));
  const repo = join(top, "repo"), copy = join(top, "archive"), output = join(top, "run");
  const env = isolatedEnv(top);
  const put = (name, data) => writeFileSync(join(repo, name), data);
  mkdirSync(join(repo, "control/src"), { recursive: true });
  const git = (...args) => execFileSync("git", args, { cwd: repo, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git("init", "-q");
  put(".gitattributes", "*.bat text eol=crlf\n");
  put("sample.bat", "echo test\n");
  put("control/package.json", JSON.stringify({ type: "module", scripts: { build: "node build.js" } }));
  put("control/build.js", [
    'import { copyFileSync, mkdirSync, readdirSync } from "node:fs";',
    'mkdirSync("dist");',
    'for (const f of readdirSync("src")) copyFileSync("src/" + f, "dist/" + f.slice(0, -2) + "js");',
  ].join("\n"));
  put("control/src/sessionend.ts", "export function endOf() { return 1; }\n");
  put("control/src/sessionapps.ts", "export async function releaseAppsHolder() { return 2; }\n");
  put("control/src/appfolderquota.ts", "export async function applyAppFolderQuotas() { return 3; }\n");
  put("control/src/meter.ts", [
    "export class StorageSnapshotError extends Error { result = 3; }",
    "let first = true;",
    "export function runStorageSnapshot() { if (first) { first = false; throw new StorageSnapshotError(); } return 4; }",
  ].join("\n"));
  put("control/src/a.test.ts", 'import {test} from "node:test"; import {endOf} from "./sessionend.js"; test("ok", () => { endOf(); });\n');
  const commit = () => {
    git("add", ".");
    git("-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "fixture");
    return git("rev-parse", "HEAD");
  };
  const first = commit();
  mkdirSync(copy);
  git("archive", "--output=" + join(top, "first.tar"), first);
  execFileSync("tar", ["xf", join(top, "first.tar"), "-C", copy], { env });
  put("control/src/a.test.ts", "throw Error('other');\n");
  const second = commit();
  const invoke = (action, revision = first, archive = copy, dest = output) =>
    measure([action, "lvly-cloud", revision, repo, archive, dest]);
  assert.throws(() => invoke("run", second, copy, join(top, "wrong")), /커밋.*사본/);
  const extra = join(copy, "control/src/new.ts");
  writeFileSync(extra, "export {};");
  assert.throws(() => invoke("run", first, copy, join(top, "extra")), /커밋.*사본/);
  unlinkSync(extra);
  const stale = join(copy, "control/dist");
  mkdirSync(stale);
  writeFileSync(join(stale, "old.js"), "old");
  assert.throws(() => invoke("run", first, copy, join(top, "stale")), /새 사본/);
  assert.equal(readFileSync(join(stale, "old.js"), "utf8"), "old");
  rmSync(stale, { recursive: true });
  assert.equal(invoke("run").exit, 0);
  const result = join(output, "baseline.json");
  const saved = readFileSync(result, "utf8");
  assert.equal(JSON.parse(saved).revision, first);
  assert.ok(JSON.parse(saved).provenance?.run);
  unlinkSync(result); // 보고서 생성 직전 중단한 상태를 재현한다.
  const other = join(top, "other");
  cpSync(copy, other, { recursive: true });
  assert.throws(() => invoke("collect", first, other), /사본|출처/);
  assert.throws(() => invoke("collect", second), /커밋|출처/);
  const receipt = join(output, "run.json"), originalReceipt = readFileSync(receipt, "utf8");
  writeFileSync(receipt, originalReceipt.replace(first, second));
  assert.throws(() => invoke("collect", second), /커밋|출처/);
  writeFileSync(receipt, originalReceipt);
  const missing = join(top, "legacy");
  mkdirSync(missing);
  assert.throws(() => invoke("collect", first, copy, missing), /출처/);
  for (const path of [join(copy, "control/src/a.test.ts"), join(copy, "control/dist/sessionend.js"),
    ...["runner.log", "runner.status", "control.lcov", "files.ndjson", "effects.json"].map(name => join(output, name))]) {
    const old = readFileSync(path);
    appendFileSync(path, " ");
    assert.throws(() => invoke("collect"), /사본|출처|기록/);
    assert.equal(existsSync(result), false);
    writeFileSync(path, old);
  }
  assert.equal(invoke("collect").exit, 0);
  assert.equal(readFileSync(result, "utf8"), saved);
});

test("V8 원본을 바꾸거나 빼거나 다른 실행 파일을 더하면 기록 검증값이 달라진다", t => {
  const root = mkdtempSync(join(tmpdir(), "measure-evidence-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "v8"));
  const digest = () => fingerprint(root, ["v8"]);
  const first = join(root, "v8/one.json"), next = join(root, "v8/two.json");
  writeFileSync(first, Buffer.alloc(300_000, 1));
  const original = digest();
  appendFileSync(first, " ");
  assert.notEqual(digest(), original);
  writeFileSync(first, Buffer.alloc(300_000, 1));
  assert.equal(digest(), original);
  writeFileSync(next, "");
  assert.notEqual(digest(), original);
  unlinkSync(next);
  unlinkSync(first);
  assert.notEqual(digest(), original);
});
