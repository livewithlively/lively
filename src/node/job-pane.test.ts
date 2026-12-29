// 노드에서 도는 에이전트 작업의 판(#6667) — 진짜 판 프로그램을 진짜 프로세스로 돌리고, 가짜 게이트웨이와 가짜 하네스로 부작용을 본다. tmux 만 «그 명령을 바로 띄우기» 로 바꾼다.
//  엣지 표: P1 보고는 그 작업의 것만 게이트웨이로 · 비밀은 명령줄에 없다 · 작업 폴더 | P2 대화만의 폴더 · 쉰 것 지우기 | P3 꼴이 틀리면 아무것도 만들지 않는다 | P4 끊으면 켜 둔 것까지 끝난다 | P5 띄우기 실패 | P6 끊기의 확답 | P7 윈도우의 경계
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { CONFIG_DIR_PLACEHOLDER, JOB_DIR_PLACEHOLDER, RUNNER_SOURCE } from "../agent-jobs/runner.js";
import { agentsRoot, jobDirOf, spawnJobPane, stopJobPane, type JobPaneInput } from "./job-pane.js";

let pass = 0;
const t = async (name: string, fn: () => Promise<void> | void): Promise<void> => { try { await fn(); } catch (e) { console.log(`not ok  ${name}`); throw e; } pass++; console.log(`ok  ${name}`); };
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lvly-pane-")));
const until = async (f: () => boolean, ms = 10_000): Promise<boolean> => { for (const end = Date.now() + ms; Date.now() < end;) { if (f()) return true; await new Promise((r) => setTimeout(r, 40)); } return f(); };
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
const FAKE = path.join(tmp, "fake.cjs");
fs.writeFileSync(FAKE, `
const fs = require("fs"), cp = require("child_process"), http = require("http");
const left = cp.spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", detached: true }); left.unref();
fs.writeFileSync(process.env.FAKE_RECORD, JSON.stringify({ cwd: process.cwd(), me: process.pid, left: left.pid, jobEnv: Object.keys(process.env).filter((k) => /^LVLY_JOB_(ID|BOOT|PORT|WS|DIR)$/.test(k)), boot: JSON.stringify(process.env).includes("BOOT-SECRET") }));
const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
out({ type: "system", subtype: "init", session_id: "0a1b2c3d-0000-4000-8000-000000000001", model: "fake" });
if (process.env.FAKE_MODE === "hang") setInterval(() => {}, 1000);
else setTimeout(() => { out({ type: "result", subtype: "success", is_error: false, result: "끝", session_id: "0a1b2c3d-0000-4000-8000-000000000001" }); process.exit(0); }, 300);
`);
async function world(mode = "ok") {
  const seen: Array<{ url: string; auth: string | undefined; host: string | undefined; ws: unknown }> = [], results: Array<Record<string, any>> = [], record = path.join(tmp, `r${Math.random().toString(16).slice(2)}.json`);
  const srv = http.createServer((q, r) => { let b = ""; q.on("data", (x) => { b += x; }); q.on("end", () => {
    seen.push({ url: String(q.url), auth: q.headers.authorization, host: q.headers.host, ws: q.headers["x-lively-workspace"] }); r.writeHead(200, { "content-type": "application/json" });
    if (String(q.url).endsWith("/result")) results.push(JSON.parse(b));
    r.end(JSON.stringify(String(q.url).endsWith("/boot") ? { id: 7, secret: "CB", code: RUNNER_SOURCE, argv: [process.execPath, FAKE], prompt: "일", mcp: null, env: { FAKE_RECORD: record, FAKE_MODE: mode, CLAUDE_CONFIG_DIR: CONFIG_DIR_PLACEHOLDER }, cwd: JOB_DIR_PLACEHOLDER, computer: {}, timeoutMs: 20_000, tickMs: 150, tailMax: 4000, resultMax: 1000, stderrMax: 500 } : { cancel: false }));
  }); });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  const home = fs.mkdtempSync(path.join(tmp, "home-")), calls: string[][] = [], procs = new Map<string, ChildProcess>();
  //  진짜 tmux 가 하는 일 — 판을 새 세션으로 띄우고, 끊으면 그 세션에 SIGHUP 을 보낸다.
  const tmux = async (a: string[]): Promise<unknown> => {
    calls.push(a);
    if (a[0] === "new-session") { const env: Record<string, string> = {}; a.forEach((x, i) => { if (a[i - 1] === "-e") env[x.slice(0, x.indexOf("="))] = x.slice(x.indexOf("=") + 1); }); procs.set(a[a.indexOf("-s") + 1]!, spawn("sh", ["-c", a.at(-1)!], { cwd: a[a.indexOf("-c") + 1]!, env: { ...process.env, ...env }, detached: true, stdio: "ignore" })); return; }
    const p = procs.get(a[2]!); if (!p) throw new Error(`can't find session: ${a[2]}`); process.kill(-p.pid!, "SIGHUP"); return;
  };
  const gatewayUrl = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  const input = (o: Partial<JobPaneInput> = {}): JobPaneInput => ({ jobId: 7, sessionId: "job-7-0a1b2c3d", boot: "BOOT-SECRET", gatewayUrl, workspace: "acme", agentKey: "ci-keeper", ...o });
  return { seen, results, home, calls, input, d: { tmux, home, node: process.execPath, now: () => Date.now() }, rec: () => JSON.parse(fs.readFileSync(record, "utf8")) as Record<string, any>, ready: () => fs.existsSync(record) && fs.readFileSync(record, "utf8").endsWith("}"), close: () => { srv.closeAllConnections(); srv.close(); } };
}

await t("P1 판이 제 작업의 보고만 게이트웨이로 잇고, 부트 비밀은 명령줄 · 하네스의 환경에 없고, 그 에이전트의 폴더에서 돈다", async () => {
  const w = await world(); const r = await spawnJobPane(w.input(), w.d); assert.ok(await until(() => w.results.length === 1), "결과가 오지 않았다");
  const rec = w.rec(); assert.equal(rec.cwd, path.join(w.home, "workspace", "agents", "ci-keeper")); assert.equal(r.dir, jobDirOf("ci-keeper", null, agentsRoot(w.home))); assert.deepEqual([rec.jobEnv, rec.boot], [[], false]);
  assert.ok(!JSON.stringify(w.calls).includes("BOOT-SECRET")); assert.deepEqual(fs.readdirSync(path.join(w.home, ".lively", "agent-jobs")), ["pane.cjs"], "부트 비밀 파일이 남았다");
  assert.equal(w.seen[0]!.auth, "Bearer BOOT-SECRET"); assert.ok(w.seen.every((x) => x.url.startsWith("/api/agent-jobs/7/") && x.ws === "acme")); assert.ok(w.seen.slice(1).every((x) => x.auth === "Bearer CB")); assert.equal(w.results[0]!.result.text, "끝");
  assert.ok(await until(() => !alive(rec.left)), "켜 둔 프로그램이 남았다"); const args = w.calls[0]!; assert.ok(args.includes("LIVELY_SESSION_KIND=task")); w.close();
});
await t("P1b 중계는 다른 주소로 가는 말을 잇지 않는다", async () => {
  const w = await world("hang"); await spawnJobPane(w.input(), w.d); assert.ok(await until(w.ready)); const pid = w.rec().me as number; const out = (await import("node:child_process")).execFileSync("/bin/sh", ["-c", `lsof -nP -iTCP -sTCP:LISTEN -a -p $(ps -o ppid= -p ${pid}) 2>/dev/null | awk 'NR>1{print $9}'`], { encoding: "utf8" }).trim(); const port = /:(\d+)$/.exec(out)?.[1];
  if (!port) { console.log("  (건너뜀 — 이 컴퓨터에 lsof 가 없다)"); } else {
    //  글자 그대로 보낸다 — fetch 는 보내기 전에 «..» 를 접어 버려 중계가 무엇을 받는지 재지 못한다.
    const code = (p: string): Promise<number> => new Promise((ok, no) => { const c = net.connect(Number(port), "127.0.0.1", () => c.write(`POST ${p} HTTP/1.1\r\nhost: x\r\ncontent-length: 0\r\nconnection: close\r\n\r\n`)); let b = ""; c.on("data", (d) => { b += d; }); c.on("close", () => ok(Number(/^HTTP\/1\.1 (\d+)/.exec(b)?.[1]))); c.on("error", no); }); const before = w.seen.length;
    for (const p of ["/mcp", "/api/agent-jobs/8/tick", "/api/agent-jobs/7", "/api/agent-jobs/7/", "/api/agent-jobs/7/../8/tick", "/api/agent-jobs/7/%2e%2e/8/tick", "/api/agent-jobs/7/tick?x=1", "/api/agent-jobs/7/tick/../../8/tick", "/api/agent-jobs/77/tick"]) assert.equal(await code(p), 404, p); assert.equal(await code("/api/agent-jobs/7/tick"), 200); assert.ok(w.seen.slice(before).every((x) => /^\/api\/agent-jobs\/7\/[a-z]+$/.test(x.url)));
  }
  await stopJobPane("job-7-0a1b2c3d", w.d); assert.ok(await until(() => !alive(pid))); w.close();
});
await t("P2 대화만의 폴더는 대화마다 다르고, 두 주를 쉰 것만 지운다 · 지우기를 기다리지 않고 판을 띄운다", async () => {
  const w = await world(), root = path.join(agentsRoot(w.home), ".conversations"), old = Date.now() / 1000 - (14 * 24 + 1) * 3600, young = Date.now() / 1000 - (14 * 24 - 1) * 3600; fs.mkdirSync(root, { recursive: true });
  for (const [n, at] of [["liv-c1", old], ["liv-c2", young], ["사람이 둔 폴더", old], ["ci-keeper-c5", old]] as const) { fs.mkdirSync(path.join(root, n)); fs.writeFileSync(path.join(root, n, "f"), "x"); fs.utimesSync(path.join(root, n), at, at); }
  fs.symlinkSync(w.home, path.join(root, "liv-c9")); const own = path.join(agentsRoot(w.home), "liv"); fs.mkdirSync(own); fs.utimesSync(own, old, old);
  const r = await spawnJobPane(w.input({ conversation: "c5" }), w.d); assert.equal(r.dir, path.join(root, "ci-keeper-c5")); assert.ok(await until(() => !fs.existsSync(path.join(root, "liv-c1")))); assert.deepEqual(fs.readdirSync(root).sort(), ["ci-keeper-c5", "liv-c2", "liv-c9", "사람이 둔 폴더"].sort()); assert.ok(fs.existsSync(path.join(root, "ci-keeper-c5", "f")), "이어 쓰는 폴더의 파일이 사라졌다"); assert.ok(fs.existsSync(own)); assert.ok(await until(() => w.results.length === 1)); w.close();
});
await t("P3 꼴이 틀린 부탁은 거절하고 아무것도 만들지 않는다", async () => {
  const w = await world();
  for (const o of [{ sessionId: "job-8-0a1b2c3d" }, { sessionId: "box-a-1" }, { sessionId: "job-7-0a1b2c3d;x" }, { agentKey: "../x" }, { agentKey: "" }, { conversation: "c1/../.." }, { conversation: "12" }, { gatewayUrl: "http://example.com" }, { gatewayUrl: "https://a.b/x?y" }, { gatewayUrl: "" }, { boot: "" }]) await assert.rejects(spawnJobPane(w.input(o), w.d), JSON.stringify(o));
  assert.equal(w.calls.length, 0); assert.deepEqual(fs.readdirSync(w.home), []); w.close();
});
await t("P4 판을 끊으면 하네스와 그것이 켜 둔 프로그램까지 끝난다", async () => {
  const w = await world("hang"); await spawnJobPane(w.input(), w.d); assert.ok(await until(w.ready)); const rec = w.rec(); assert.ok(alive(rec.me) && alive(rec.left)); await stopJobPane("job-7-0a1b2c3d", w.d); assert.ok(await until(() => !alive(rec.me) && !alive(rec.left)), "남았다"); assert.equal(w.results.length, 0); w.close();
});
await t("P5 띄우지 못하면 비밀 파일을 남기지 않고 던진다", async () => { const w = await world(); await assert.rejects(spawnJobPane(w.input(), { ...w.d, tmux: async () => { throw new Error("no space"); } }), /no space/); assert.deepEqual(fs.readdirSync(path.join(w.home, ".lively", "agent-jobs")), ["pane.cjs"]); w.close(); });
await t("P7 윈도우에서는 명령 앞에 경계를 둔다 — 없으면 psmux 가 PowerShell 글로 합쳐 다시 쪼갠다(진짜 psmux 로는 scripts/windows-work-pane.ci.mjs 의 W6)", async () => {
  const w = await world(), calls: string[][] = [], run = path.join(w.home, ".lively", "agent-jobs"); await spawnJobPane(w.input(), { ...w.d, platform: "win32", node: "C:\\Program Files\\nodejs\\node.exe", tmux: async (a) => { calls.push(a); } });
  assert.deepEqual(calls[0]!.slice(-4), ["--", "C:\\Program Files\\nodejs\\node.exe", path.join(run, "pane.cjs"), path.join(run, "job-7-0a1b2c3d.json")]); w.close();
});
await t("P6 이미 없는 판을 끊는 것은 조용히, 모르는 오류는 던진다 · 작업이 아닌 세션은 건드리지 않는다", async () => {
  const w = await world(); await stopJobPane("job-9-0a1b2c3d", w.d); await assert.rejects(stopJobPane("job-9-0a1b2c3d", { tmux: async () => { throw new Error("permission denied"); } }), /permission/); const n = w.calls.length; await assert.rejects(stopJobPane("box-sangmin-1", w.d)); assert.equal(w.calls.length, n); w.close();
});
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`# ${pass} pass`);
