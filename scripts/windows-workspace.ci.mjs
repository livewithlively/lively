// 일회용 Windows 러너에서만 실제 psmux, 노드 런처 및 연결 해제를 검증한다.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

assert.equal(process.platform, "win32");
assert.equal(process.env.RUNNER_ENVIRONMENT, "github-hosted");
const home = mkdtempSync(join(tmpdir(), "연결 [test] "));
const key = randomBytes(12).toString("hex");
const primary = join(home, ".lively");
const link = join(primary, "workspace-links", key);
const secondary = join(link, ".lively");
const dataA = join(primary, "psmux-data");
const dataB = join(secondary, "psmux-data");
const scope = { LIVELY_HOME: link, LIVELY_MACHINE_HOME: home, LIVELY_LINK_KEY: key,
  LIVELY_PROFILES_ROOT: join(secondary, "profiles") };
Object.assign(process.env, scope);
const { nodeCommands, ensureWorkspacePsmux, nodeProcProbe, winRunnerCmd } = await import("../kit/cli/cmd-node.mjs");
const { cmdNode } = nodeCommands({ say: () => {}, green: String, dim: String, yellow: String, die: msg => { throw Error(msg); } });
const bin = await ensureWorkspacePsmux();
assert.equal(await ensureWorkspacePsmux(), bin);
const sha = createHash("sha256").update(readFileSync(bin)).digest("hex");
const mux = (root, ...args) => execFileSync(bin, args, {
  env: { SystemRoot: process.env.SystemRoot, USERPROFILE: home, PATH: process.env.PATH,
    ComSpec: process.env.ComSpec, PSMUX_DATA_DIR: root, PSMUX_NO_WARM: "1" },
  encoding: "utf8", timeout: 15000, stdio: ["ignore", "pipe", "pipe"],
}).trim();
const name = "box-same";
const hasSession = root => mux(root, "list-sessions", "-F", "#{session_name}").split(/\r?\n/).includes(name);
const list = () => {
  const { cmd, args } = nodeProcProbe();
  return execFileSync(cmd, args, { encoding: "utf8", timeout: 15000 }).trim();
};
const dir = join(secondary, "node-agent");
const entry = join(dir, "agent.mjs");
const original = join(primary, "node-agent", "agent.mjs");
const file = join(secondary, "node-agent.env");
const runner = join(secondary, "node-agent-run.cmd");
const log = join(secondary, "test.log");
const ready = join(secondary, "ready");
mkdirSync(dir, { recursive: true });
mkdirSync(dirname(original), { recursive: true });
mkdirSync(dataA);
writeFileSync(join(secondary, "package.json"), '{"type":"module"}');

// 실제 윈도우 경로에서 TOML의 역슬래시, 따옴표와 기존 훅 승인을 검증한다.
// 이 작업에는 npm 설치가 없으므로 런처와 마찬가지로 필요한 모듈의 타입만 지운다.
const hooks = join(secondary, "terminal");
const copied = new Set();
// 시험이 불러오는 모듈을 따라가며 함께 둔다. 목록을 손으로 적으면 새로 불러온 모듈이 빠져 시험을 시작하지 못한다.
const copy = name => {
  if (copied.has(name)) return;
  copied.add(name);
  const js = stripTypeScriptTypes(readFileSync("src/" + name + ".ts", "utf8"));
  mkdirSync(dirname(join(secondary, name)), { recursive: true });
  writeFileSync(join(secondary, name + ".js"), js);
  for (const [, to] of js.matchAll(/^(?:import|export)\s[^;]*?\sfrom\s+"(\.[^"]+)\.js"/gm)) copy(posix.join(posix.dirname(name), to));
};
copy("terminal/session-harness-home.test");
const hookTest = execFileSync(process.execPath, [
  "--test", "--test-reporter=tap", "--test-name-pattern=코덱스 훅의 윈도우 경로",
  "session-harness-home.test.js",
], { cwd: hooks, encoding: "utf8", timeout: 50_000 });
assert.match(hookTest, /^# pass 1\r?$/m, "코덱스 훅 경로 시험 한 건이 실제로 통과해야 한다");
// 이름이 일치하지 않아도 Node 22가 파일 자체를 통과 1건으로 세는 경우가 있다.
assert.match(hookTest, /^ok \d+ - 코덱스 훅의 윈도우 경로와 작은따옴표를 세션 설정 사본으로 옮긴다\r?$/m);
console.log("윈도우 대화의 기존 코덱스 훅 승인과 비활성 상태를 확인했습니다.");

for (const file of ["exec-topology", "node/workspace-env"]) {
  writeFileSync(join(secondary, file.replace("node/", "node-agent/") + ".js"),
    stripTypeScriptTypes(readFileSync("src/" + file + ".ts", "utf8")));
}
writeFileSync(original, 'setInterval(() => {}, 1000);');
writeFileSync(entry, [
  'import "./workspace-env.js";',
  'import { writeFileSync } from "node:fs";',
  'import { execFileSync } from "node:child_process";',
  'const { PSMUX_DATA_DIR, TMUX_BIN } = process.env;',
  'if (PSMUX_DATA_DIR !== ' + JSON.stringify(dataB) + ' || process.env.PSMUX_SESSION) throw Error("wrong workspace");',
  'execFileSync(TMUX_BIN, ["new-session", "-d", "-s", "box-same", "--", "cmd.exe"], {stdio:"ignore", timeout:15000});',
  'writeFileSync(' + JSON.stringify(ready) + ', "ok");',
  'setInterval(() => {}, 1000);',
].join("\n"));
const env = { USERPROFILE: home, SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, ComSpec: process.env.ComSpec,
  LIVELY_HOME: home, TMUX_BIN: "wrong.exe", PSMUX_DATA_DIR: dataA, PSMUX_SESSION: "wrong", PSMUX_NO_WARM: "1" };
const agentEnv = { ...scope, TMUX_BIN: bin, LIVELY_NODE_TOKEN: "fake", LIVELY_PSMUX_SHA256: sha };
writeFileSync(file, Object.entries(agentEnv).map(([k,v]) => k + "='" + v + "'").join("\n"));
writeFileSync(runner, winRunnerCmd({ nodeBin: process.execPath, agentJs: entry, envFile: file, logFile: log }));
const bad = spawnSync(process.execPath, [entry], { env: { ...env, ...agentEnv, LIVELY_PSMUX_SHA256: "wrong" }, encoding: "utf8" });
assert.match(bad.stderr, /workspace-isolation-win-v1/);
const a = spawn(process.execPath, [original], { env, stdio: "ignore" });
let b;
try {
  mux(dataA, "new-session", "-d", "-s", name, "--", "cmd.exe");
  assert.equal(list(), "0");
  b = spawn(process.env.ComSpec, ["/d", "/s", "/c", '""' + runner + '""'], { env, windowsVerbatimArguments: true, stdio: "ignore" });
  for (let i = 0; i < 120 && !existsSync(ready); i++) await wait(250);
  assert.ok(existsSync(ready), existsSync(log) ? readFileSync(log, "utf8").slice(-700) : "runner failed");
  assert.equal(list(), "1");
  assert.ok(hasSession(dataA) && hasSession(dataB));
  await cmdNode(["stop"]);
  assert.equal(list(), "0");
  // 중지와 조회가 모두 동기 호출이라 자식의 exit 이벤트는 이벤트 루프로 돌아가야 전달된다.
  const exited = child => child.exitCode !== null || child.signalCode !== null;
  for (let i = 0; i < 50 && !exited(b); i++) await wait(100);
  assert.ok(exited(b), "추가 연결의 실행기가 남아 있습니다.");
  assert.ok(!exited(a), "기존 연결이 함께 종료됐습니다.");
  assert.ok(hasSession(dataB), "노드를 중지해도 해당 터미널은 유지돼야 합니다.");
  mux(dataB, "kill-session", "-t", name);
  assert.ok(hasSession(dataA));
  console.log("두 워크스페이스 동명 세션 및 개별 노드 종료 확인");
} finally {
  a.kill();
  b?.kill();
  for (const data of [dataA, dataB]) {
    try { mux(data, "kill-session", "-t", name); } catch { /* 이미 닫힌 세션 */ }
  }
}

// 위탁과 에이전트의 판도 방금 받은 psmux 로 띄워 본다(#6830).
execFileSync(process.execPath, ["scripts/windows-work-pane.ci.mjs", bin], { stdio: "inherit" });
