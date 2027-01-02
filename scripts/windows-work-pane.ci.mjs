// 윈도우 컴퓨터에서 위탁의 판과 에이전트의 판이 진짜 psmux 로 뜨고, 보고하고, 멈추는지 본다(#6830 · #5366). 가짜는 게이트웨이와 하네스뿐이다.
//  단위 시험(src/node/work-pane.test.ts)은 가짜 tmux 와 sh 스크립트로 돌아 윈도우를 건너뛴다 — 그래서 psmux 가 판의 명령을 다시 쪼개 판이 곧바로 끝나던 것을 시험이 보지 못했다.
//  엣지 표: W1 보통 위탁(폴더와 node 의 경로에 빈칸 · 대괄호 · 한글이 있다) | W2 하네스가 실패로 끝남 | W3 도는 판의 표시 · 세션을 닫으면 하네스까지 끝난다
//   W4 게이트웨이가 취소 | W5 하네스가 없다 | W6 에이전트의 판(job-pane) | W7 빌린 Claude 토큰 — 위탁의 판과 에이전트의 판
//  windows-workspace.ci.mjs 가 받아 둔 psmux 로 부른다: node scripts/windows-work-pane.ci.mjs <psmux.exe>
//  1부가 자리를 만들고, 빈칸이 든 경로로 옮긴 node 로 2부를 돌린다(Program Files 의 node 와 같은 꼴). 세션은 이 시험만의 폴더에 등록해 다른 psmux 세션과 섞이지 않는다.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

assert.equal(process.platform, "win32", "진짜 psmux 가 있는 윈도우에서만 돈다");
const self = fileURLToPath(import.meta.url), src = (f) => pathToFileURL(path.join(path.dirname(self), "..", "src", f)).href;
//  이 잡은 패키지를 받지 않는다. 노드가 src 의 .ts 를 그대로 읽게 하고, 판을 띄우는 데 쓰지 않는 패키지 넷은 무엇을 불러도 저를 돌려주는 빈 것으로 바꾼다.
const TS_HOOKS = `import fs from "node:fs"; import { registerHooks, stripTypeScriptTypes } from "node:module"; import { fileURLToPath } from "node:url";
const NONE = 'const any = new Proxy(class {}, { get: (t, k) => (k === "prototype" || typeof k === "symbol" ? t[k] : k === "then" ? undefined : any), apply: () => any, construct: () => any }); export default any; export const spawn = any, loadModule = any, parseSync = any;';
registerHooks({
  resolve: (s, c, next) => (/^(pg|pino|node-pty|libpg-query)$/.test(s) ? { url: "none:", shortCircuit: true } : next(/^\\.{1,2}\\//.test(s) && c.parentURL?.endsWith(".ts") ? s.replace(/\\.js$/, ".ts") : s, c)),
  load: (u, c, next) => (u === "none:" ? { format: "module", source: NONE, shortCircuit: true }
    : u.endsWith(".ts") ? { format: "module", source: stripTypeScriptTypes(fs.readFileSync(fileURLToPath(u), "utf8"), { mode: "transform" }), shortCircuit: true } : next(u, c)),
});`;

// ── 1부 — 자리를 만든다 ──
if (process.argv[2] !== "run") {
  const psmux = process.argv[2]; assert.ok(psmux && fs.existsSync(psmux), "psmux 의 경로를 준다");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "위탁 [test] ")), at = (...p) => path.join(home, ...p), node = at("Program Files", "node.exe");
  for (const d of ["Program Files", "bin", "공유 폴더", "psmux"]) fs.mkdirSync(at(d));
  fs.copyFileSync(process.execPath, node); fs.writeFileSync(at("ts.mjs"), TS_HOOKS);
  const { SystemRoot, ComSpec, PATHEXT, TEMP, TMP, PATH } = process.env;
  const env = { SystemRoot, ComSpec, PATHEXT, TEMP, TMP, PATH: at("bin") + path.delimiter + PATH, USERPROFILE: home, NODE_NO_WARNINGS: "1",
    TMUX_BIN: psmux, PSMUX_DATA_DIR: at("psmux"), PSMUX_NO_WARM: "1", TERMINAL_ROOT_SHARED: at("공유 폴더"), LIVELY_MULTIPROFILE: "0" };
  const r = spawnSync(node, [self, "run", home], { env, stdio: "inherit", timeout: 150_000 });
  try { fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch (e) { console.log(`(임시 폴더가 남았다: ${e.message})`); }
  process.exit(r.status ?? 1);
}

// ── 2부 — 판을 띄워 본다 ──
const home = process.argv[3], at = (...p) => path.join(home, ...p), hooks = pathToFileURL(at("ts.mjs")).href;
//  npm 이 깐 하네스와 같은 꼴이다: 확장자 없는 sh 스크립트와 .cmd 껍데기가 나란히 있고, 진짜 것은 그 안의 js 다.
fs.mkdirSync(at("bin", "node_modules", "fake"), { recursive: true });
fs.writeFileSync(at("bin", "claude"), "#!/bin/sh\nexit 9\n");
fs.writeFileSync(at("bin", "claude.cmd"), ["@ECHO off", "SETLOCAL", "SET dp0=%~dp0", 'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ") ELSE (", '  SET "_prog=node"', ")", '"%_prog%"  "%dp0%\\node_modules\\fake\\cli.js" %*', ""].join("\r\n"));
fs.writeFileSync(at("bin", "node_modules", "fake", "cli.js"), `
const fs = require("fs"); let said = ""; process.stdin.on("data", (d) => { said += d; }).on("end", () => {
  fs.appendFileSync(${JSON.stringify(at("harness.log"))}, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), said, pid: process.pid, session: process.env.LIVELY_SESSION_ID, gateway: process.env.LIVELY_GATEWAY_URL, token: process.env.CLAUDE_CODE_OAUTH_TOKEN ?? null,
    leak: /BOOT-SECRET|CALLBACK-SECRET/.test(JSON.stringify(process.env)) }) + "\\n");
  if (said.includes("오래")) return setInterval(() => {}, 1000);
  console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "했습니다" })); process.exit(said.includes("실패") ? 3 : 0);
});`);
await import(hooks);
const { startWork, stopWork, worksSettled } = await import(src("node/work-pane.ts")), { spawnJobPane, stopJobPane } = await import(src("node/job-pane.ts"));
const { CONFIG_DIR_PLACEHOLDER, JOB_DIR_PLACEHOLDER, RUNNER_SOURCE } = await import(src("agent-jobs/runner.ts"));
//  게이트웨이는 묶은 본체(dist/work-runner.js)를 준다. 여기서는 같은 소스를 그 자리에서 읽어 돌린다.
const RUNNER = `import(${JSON.stringify(hooks)}).then(() => import(${JSON.stringify(src("agent-jobs/work-runner.ts"))})).then((m) => m.runWork(job))`;
const nap = (ms) => new Promise((r) => setTimeout(r, ms));
const mux = (...a) => { try { return execFileSync(process.env.TMUX_BIN, a, { encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return ""; } };
const seen = (fmt) => mux("list-sessions", "-F", `#{session_name}${fmt}`).split(/\r?\n/), up = (id) => seen("").includes(id);
const screen = (id) => mux("capture-pane", "-p", "-t", id).split(/\r?\n/).filter((l) => l.trim()).slice(-12).join("\n    ") || "없음";
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const runs = () => (fs.existsSync(at("harness.log")) ? fs.readFileSync(at("harness.log"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const opened = [];

let no = 0;
/** 가짜 게이트웨이 하나와 그 게이트웨이의 작업 하나. */
async function world(prompt, o = {}) {
  const n = ++no, said = [], sessionId = `${o.job ? "job" : "box"}-${o.job ? n : "kim"}-${String(n).padStart(8, "0")}`, w = { n, sessionId, cancel: false };
  const srv = http.createServer((q, r) => { let b = ""; q.on("data", (d) => { b += d; }); q.on("end", () => {
    const kind = String(q.url).split("/").pop(); said.push({ kind, auth: q.headers.authorization, ws: q.headers["x-lively-workspace"], body: JSON.parse(b) });
    r.writeHead(200, { "content-type": "application/json" });
    r.end(JSON.stringify(kind === "boot" ? { id: n, secret: "CALLBACK-SECRET", code: o.code ?? RUNNER, tickMs: 300, work: { harness: o.harness ?? "claude", flags: ["--model", "haiku"], prompt, timeoutMs: 120_000, stallMs: 0, env: {}, ...o.work }, ...o.boot } : { cancel: w.cancel }));
  }); });
  await new Promise((ok) => { srv.listen(0, "127.0.0.1", ok); });
  w.report = `http://127.0.0.1:${srv.address().port}`; opened.push(sessionId);
  w.of = (kind) => said.filter((s) => s.kind === kind);
  w.start = () => startWork({ user: { userId: "kim" }, taskId: 100 + n, jobId: n, sessionId, boot: `BOOT-SECRET-${n}`, subpath: "", harness: o.harness ?? "claude", report: w.report, gatewayUrl: "https://hooks.example.com", tenantSlug: "acme" });
  w.dir = path.join(process.env.TERMINAL_ROOT_SHARED, "delegated", `task-${100 + n}`); w.task = path.join(w.dir, ".lively-task", String(100 + n));
  w.close = () => { srv.closeAllConnections(); srv.close(); };
  /** 기다린다 — 판이 뜨지 못했다는 말이 오면 그 까닭으로 곧바로 실패한다. 첫 말까지 한 판이 일을 먼저 마쳐 표시를 못 붙인 것은 실패가 아니다(게이트웨이도 버린다). */
  w.until = async (what, f, ms = 25_000) => {
    for (const end = Date.now() + ms; Date.now() < end;) { if (f()) return; const bad = !w.of("boot").length && w.of("boot-failed")[0]; assert.ok(!bad, `${what} — 판이 뜨지 못했다: ${JSON.stringify(bad?.body)}`); await nap(100); }
    assert.fail(`${what} — ${ms}ms 안에 일어나지 않았다. 온 말: ${said.map((s) => s.kind).join(" ") || "없음"} · 판의 화면:\n    ${screen(sessionId)}`);
  };
  return w;
}
let pass = 0; const failed = [];
const t = async (name, fn) => { const t0 = Date.now(); try { await fn(); pass++; console.log(`ok  ${name} (${Date.now() - t0}ms)`); } catch (e) { failed.push(name); console.log(`not ok  ${name} (${Date.now() - t0}ms)\n${e?.stack ?? e}`); } };

try {
  await t("W1 판이 떠서 자리를 알리고, 하네스가 그 자리에서 돌고, 결과를 보고한 뒤 닫힌다", async () => {
    const w = await world("지시"); w.start(); await w.until("결과", () => w.of("result").length === 1);
    const [boot] = w.of("boot"), [end] = w.of("result"), run = runs().at(-1);
    assert.deepEqual([boot.auth, boot.ws, boot.body], [`Bearer BOOT-SECRET-${w.n}`, "acme", { task_dir: w.task, workspace: w.dir }]);
    assert.deepEqual([end.auth, end.body.exit_code, end.body.work.summary, end.body.work.stop], ["Bearer CALLBACK-SECRET", 0, "했습니다", null]);
    assert.deepEqual([run.cwd, run.said, run.session, run.gateway, run.leak], [w.dir, "지시", w.sessionId, "https://hooks.example.com", false]); assert.ok(run.argv.includes("haiku"), String(run.argv));
    assert.equal(fs.readFileSync(path.join(w.task, "exit"), "utf8").trim(), "0"); await w.until("판이 닫힘", () => !up(w.sessionId));
    await worksSettled(30_000); assert.deepEqual(fs.readdirSync(w.task).filter((f) => f.startsWith(".lease-")), []); assert.equal(w.of("boot").length, 1); w.close();
  });
  await t("W2 하네스가 실패로 끝나면 그 종료 코드를 보고한다", async () => {
    const w = await world("실패할 일"); w.start(); await w.until("결과", () => w.of("result").length === 1); assert.equal(w.of("result")[0].body.exit_code, 3); await w.until("판이 닫힘", () => !up(w.sessionId)); w.close();
  });
  await t("W3 도는 판에는 표시가 있고, 세션을 닫으면 하네스까지 끝난다", async () => {
    const w = await world("오래 걸리는 일"); w.start(); await w.until("하네스", () => runs().at(-1)?.session === w.sessionId); await worksSettled(30_000);
    const marks = ["@box_owner", "@box_kind", "@box_task", "@box_harness", "@box_dir"].map((k) => `\t#{${k}}`).join(""); assert.ok(seen(marks).includes([w.sessionId, "kim", "task", 100 + w.n, "claude", w.dir].join("\t")), seen(marks).join(" | "));
    const { pid } = runs().at(-1); assert.ok(alive(pid)); assert.deepEqual(await stopWork(w.sessionId), { ok: true });
    await w.until("하네스가 끝남", () => !alive(pid), 20_000); assert.equal(up(w.sessionId), false); assert.deepEqual(await stopWork(w.sessionId), { ok: true }, "이미 없는 판"); w.close();
  });
  await t("W4 게이트웨이가 취소하면 하네스를 끊고 판이 닫힌다", async () => {
    const w = await world("오래 걸리는 일"); w.start(); await w.until("하네스", () => runs().at(-1)?.session === w.sessionId); const { pid } = runs().at(-1); w.cancel = true;
    await w.until("결과", () => w.of("result").length === 1); assert.equal(w.of("result")[0].body.work.stop, "canceled"); assert.equal(alive(pid), false); await w.until("판이 닫힘", () => !up(w.sessionId)); w.close();
  });
  await t("W5 하네스가 없으면 그 까닭을 보고한다", async () => {
    const w = await world("지시", { harness: "codex" }); w.start(); await w.until("결과", () => w.of("result").length === 1); const { exit_code, work } = w.of("result")[0].body; assert.equal(exit_code, 127); assert.match(work.error, /ENOENT/); w.close();
  });
  await t("W6 에이전트의 판도 뜬다 · 멈추면 닫힌다", async () => {
    //  본체 대신 제 자리를 보고하고 기다리는 글을 준다.
    const code = 'const q=require("http").request({host:"127.0.0.1",port:+process.env.LVLY_JOB_PORT,path:"/api/agent-jobs/"+job.id+"/result",method:"POST",headers:{"content-type":"application/json"}},r=>r.resume());q.end(JSON.stringify({cwd:process.cwd(),pid:process.pid}));setInterval(()=>{},1000)';
    const w = await world("", { code, job: true }), { sessionId } = w;
    const { dir } = await spawnJobPane({ jobId: w.n, sessionId, boot: "BOOT-SECRET", gatewayUrl: w.report, workspace: "acme", agentKey: "liv" });
    await w.until("첫 보고", () => w.of("result").length === 1); const { cwd, pid } = w.of("result")[0].body; assert.equal(cwd, dir); assert.equal(up(sessionId), true);
    await stopJobPane(sessionId); assert.equal(up(sessionId), false); await w.until("판이 끝남", () => !alive(pid), 20_000); w.close();
  });
  await t("W7 빌린 Claude 토큰은 두 판 모두 환경으로 간다 — 윈도우의 하네스는 파일 번호로 받지 못해 «Not logged in» 으로 끝나고, 멀쩡한 계정이 거절로 적힌다", async () => {
    const a = await world("지시", { work: { claude: { token: "SEAT-1", until: null } } }); a.start(); await a.until("위탁의 결과", () => a.of("result").length === 1); assert.equal(runs().at(-1).token, "SEAT-1"); a.close();
    const boot = { argv: ["claude", "-p"], prompt: "지시", mcp: null, computer: {}, cwd: JOB_DIR_PLACEHOLDER, env: { CLAUDE_CODE_OAUTH_TOKEN: "SEAT-2", CLAUDE_CONFIG_DIR: CONFIG_DIR_PLACEHOLDER }, timeoutMs: 60_000, tailMax: 4000, resultMax: 1000, stderrMax: 500 };
    const b = await world("", { job: true, code: RUNNER_SOURCE, boot }), { dir } = await spawnJobPane({ jobId: b.n, sessionId: b.sessionId, boot: "BOOT-SECRET", gatewayUrl: b.report, workspace: "acme", agentKey: "liv" });
    await b.until("에이전트의 결과", () => b.of("result").length === 1); const run = runs().at(-1); assert.deepEqual([run.cwd, run.said, run.token], [dir, "지시", "SEAT-2"]); await b.until("판이 닫힘", () => !up(b.sessionId)); b.close();
  });
} finally {
  for (const id of opened) if (up(id)) mux("kill-session", "-t", id);
}
console.log(`# ${pass} pass · ${failed.length} fail`);
process.exit(failed.length ? 1 : 0);
