// 위탁 판의 본체(#6830) — 묶은 글(dist/work-runner.js)을 진짜 노드 프로세스로 돌려, 하네스가 실제로 받은 것과 게이트웨이가 받은 보고를 본다.
//  부트가 하는 일(`new Function("job", "require", code)`)만 여기서 흉내 낸다. 하네스는 받은 것을 적고 시킨 대로 움직이는 스크립트다.
//  이게 틀리면: 다 한 일을 게이트웨이가 못 들어 처음부터 다시 돌거나, 끊은 위탁의 하네스가 그 컴퓨터에 남아 계속 일하거나, 빌린 계정의 토큰을 셸이 읽는다.
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { codexRunHome } from "../node/codex-run-home.js";
import { CARRY_ON, RENEW_BEFORE_MS, WORK_AT_ENV } from "./pane-terms.js";
import type { WorkReport, WorkSpec } from "./work-runner.js";

const root = fileURLToPath(new URL("../..", import.meta.url)), PACK = path.join(root, "dist/work-runner.js"), born = (f: string): number => (fs.existsSync(f) ? fs.statSync(f).mtimeMs : 0);
//  묶음이 없거나 지금 코드보다 오래됐으면 다시 만든다. 옛 묶음으로는 고친 것이 시험되지 않는다.
if (["agent-jobs/work-runner.js", "agent-jobs/work-runner-main.js", "agent-jobs/pane-terms.js", "node/headless.js", "node/model-line.js", "node/run-metrics.js"].some((n) => born(path.join(root, "dist", n)) > born(PACK))) execFileSync(process.execPath, [path.join(root, "scripts/build-work-runner.mjs")]);
const code = fs.readFileSync(PACK, "utf8");

let pass = 0; const bad: unknown[] = [];
const t = (name: string, fn: () => Promise<void> | void) => async (): Promise<void> => { try { await fn(); pass++; console.log(`ok  ${name}`); } catch (e) { bad.push(e); console.log(`not ok  ${name}\n    ${String((e as Error)?.message ?? e).split("\n").slice(0, 4).join(" ")}`); } };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lvly-work-test-")), FAKE = path.join(tmp, "fake.cjs");
const CONV = "0a1b2c3d-0000-4000-8000-000000000001";
fs.writeFileSync(FAKE, `
const fs = require("fs"), cp = require("child_process"), rec = process.env.FAKE_RECORD, mode = process.env.FAKE_MODE || "";
const fd = Number(process.env.CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR || 0), log = { pid: process.pid, argv: process.argv.slice(2), env: { ...process.env }, cwd: process.cwd(), token: fd ? fs.readFileSync(fd, "utf8") : null, stdin: "", said: [], swaps: [], kid: 0, files: [] };
if (process.argv.includes("models")) {
  const h = process.env.CODEX_HOME; fs.writeFileSync(rec + ".ask", JSON.stringify({ argv: process.argv.slice(2), auth: h ? fs.readFileSync(h + "/auth.json", "utf8") : null, cwd: process.cwd(), env: process.env }));
  process.stdout.write(process.env.FAKE_MODELS || ""); process.exit(process.env.FAKE_MODELS ? 0 : 1);
}
const save = () => fs.writeFileSync(rec, JSON.stringify(log)), out = (o) => process.stdout.write(JSON.stringify(o) + "\\n"), kid = () => { const k = cp.spawn(process.execPath, ["-e", "setInterval(() => {}, 1e3)"], { detached: true, stdio: "ignore" }); log.kid = k.pid; k.unref(); };
const start = () => out({ type: "system", subtype: "init", session_id: "${CONV}" }), end = (text, bad) => out({ type: "result", subtype: bad ? "error" : "success", is_error: !!bad, result: text, session_id: "${CONV}", num_turns: 1 });
if (log.argv.includes("--input-format")) {
  let buf = "", token = log.token, closed = false, busy = false; save();
  const done = (ok) => { busy = false; end(ok ? "끝 " + token : "Failed to authenticate. API Error: 401 OAuth token revoked", !ok); save(); if (closed) process.exit(0); };
  const turn = () => { busy = true; if (mode !== "refuse") { const by = Date.now() + 20e3, wait = () => (log.swaps.length || Date.now() > by ? done(true) : setTimeout(wait, 50)); return wait(); } let n = 0; const again = () => { if (token !== "SEAT-1") return done(true); if (n++ === 1) return done(false); out({ type: "system", subtype: "api_retry", error_status: 401 }); setTimeout(again, 200); }; again(); };
  start(); process.stdin.setEncoding("utf8");
  process.stdin.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\\n")) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); if (m.type === "update_environment_variables") { token = m.variables.CLAUDE_CODE_OAUTH_TOKEN; log.swaps.push(token); save(); } else { log.said.push(m.message.content); save(); if (!busy) turn(); } } });
  process.stdin.on("end", () => { closed = true; save(); if (!busy) process.exit(0); });
} else {
  log.stdin = fs.readFileSync(0, "utf8"); if (process.env.CODEX_HOME) { log.files = fs.readdirSync(process.env.CODEX_HOME); log.auth = fs.readFileSync(process.env.CODEX_HOME + "/auth.json", "utf8"); fs.mkdirSync(process.env.CODEX_HOME + "/sessions/2026", { recursive: true }); fs.writeFileSync(process.env.CODEX_HOME + "/sessions/2026/talk.jsonl", "대화"); }
  if (mode === "mute") { save(); setInterval(() => {}, 1e3); }
  else if (mode === "hang") { start(); kid(); save(); setInterval(() => {}, 1e3); }
  else if (mode === "deaf") { process.on("SIGTERM", () => {}); start(); save(); setInterval(() => {}, 1e3); }
  else if (mode === "late") { start(); save(); setTimeout(() => end("늦은 답"), 7000); }
  else if (mode === "quiet") { save(); setTimeout(() => { start(); end("조용하던 답"); }, 2500); }
  else if (mode === "fail") { start(); end("You've hit your weekly limit · resets 9pm (UTC)", true); process.stderr.write("앞 줄\\n까닭"); save(); process.exitCode = 3; }
  else if (mode === "flood") { start(); for (let i = 0; i < 6000; i++) out({ type: "assistant", message: { content: [{ type: "text", text: "가".repeat(60) + i }] } }); end("You've hit your weekly limit · resets 9pm (UTC)", true); save(); process.exitCode = 3; }
  else if (mode === "codex") { out({ type: "thread.started", thread_id: "${CONV}" }); out({ type: "item.completed", item: { type: "agent_message", text: "코덱스 답" } }); out({ type: "turn.completed", usage: {} }); save(); }
  else { start(); if (mode === "serve") kid(); end("다 했습니다"); save(); }
}
`);
type Body = Record<string, any>;
interface Out { report: WorkReport; results: Body[]; /** 첫 결과가 온 때 */ told: number; ticks: Array<Body & { at: number }>; code: number | null; log: Body; dir: string; exit: string | null; auth: Set<string>; child: ChildProcess }
let seq = 0; const pids = new Set<number>();
async function run(o: Partial<WorkSpec> & { mode?: string; bin?: string[]; before?: (dir: string) => void; tick?: (body: Body, dir: string) => Body | number; reply?: (n: number) => number; during?: (p: ChildProcess, log: () => Body | null) => void; home?: string; tickMs?: number }): Promise<Out> {
  const dir = path.join(tmp, `t${++seq}`), ws = path.join(dir, "ws"), record = path.join(dir, "record.json"), ticks: Array<Body & { at: number }> = [], results: Body[] = [], auth = new Set<string>(); let told = 0;
  fs.mkdirSync(ws, { recursive: true }); o.before?.(dir);
  const srv = http.createServer((q, r) => {
    let b = ""; q.on("data", (d) => { b += d; }); q.on("end", () => {
      auth.add(`${q.headers.authorization} ${q.headers["x-lively-workspace"] ?? "-"}`);
      const say = (v: Body | number): void => { if (v === 0) return void r.destroy(); r.writeHead(typeof v === "number" ? v : 200, { "content-type": "application/json" }); r.end(JSON.stringify(typeof v === "number" ? {} : v)); }, body = JSON.parse(b) as Body;
      if (q.url === "/api/agent-jobs/7/tick") { ticks.push({ ...body, at: Date.now() }); return say(o.tick?.(body, dir) ?? { cancel: false }); }
      if (q.url === "/api/agent-jobs/7/result") { results.push(body); told ||= Date.now(); const c = o.reply?.(results.length) ?? 200; return say(c === 200 ? { ok: true } : c); }
      say(404);
    });
  });
  await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", () => ok()));
  const work: WorkSpec = { harness: o.harness ?? "claude", flags: o.flags ?? [], prompt: o.prompt ?? "할 일\n둘째 줄", timeoutMs: o.timeoutMs ?? 20_000, stallMs: o.stallMs ?? 0, env: { FAKE_MODE: o.mode ?? "", FAKE_RECORD: record, ...o.env }, ...(o.claude ? { claude: o.claude } : {}), ...(o.codex ? { codex: o.codex } : {}) };
  const at = { taskDir: dir, workspace: ws, bin: o.bin ?? [process.execPath, FAKE], port: (srv.address() as { port: number }).port, tenant: "acme" };
  //  파일로 준다 — 긴 지시를 실은 일은 인자 하나로 넘기지 못한다.
  const boot = `${dir}.cjs`; fs.writeFileSync(boot, `new Function("job","require",${JSON.stringify(code)})(${JSON.stringify({ id: 7, secret: "CALLBACK-SECRET", code: "", tickMs: o.tickMs ?? 100, work })},require)`);
  const child = spawn(process.execPath, [boot],
    { cwd: tmp, env: { ...process.env, ...(o.home ? { HOME: o.home, CODEX_HOME: "" } : {}), LVLY_JOB_ID: "7", LVLY_JOB_PORT: "1", LIVELY_SESSION_ID: "box-x-00000000", [WORK_AT_ENV]: JSON.stringify(at) }, stdio: ["ignore", "inherit", "inherit"] });
  const log = (): Body | null => { try { return JSON.parse(fs.readFileSync(record, "utf8")) as Body; } catch { return null; } };
  o.during?.(child, log);
  //  끝나지 않는 판은 닫는다 — 시험이 매달리지 않고 어느 행이 틀렸는지 남긴다.
  const late = [setTimeout(() => child.kill("SIGTERM"), 45_000), setTimeout(() => child.kill("SIGKILL"), 60_000)], ended = await new Promise<number | null>((ok) => child.on("close", ok));
  late.forEach(clearTimeout); for (const p of [log()?.pid, log()?.kid]) if (p) pids.add(p);
  srv.close(); srv.closeAllConnections();
  return { report: results.at(-1)?.work as WorkReport, results, told, ticks, code: ended, log: log() ?? {}, dir, exit: fs.existsSync(path.join(dir, "exit")) ? fs.readFileSync(path.join(dir, "exit"), "utf8").trim() : null, auth, child };
}
/** 도구가 모델을 물어 온 것을 적은 것 — 묻지 않았으면 null. */
const asked = (dir: string): Body | null => { try { return JSON.parse(fs.readFileSync(path.join(dir, "record.json.ask"), "utf8")) as Body; } catch { return null; } };
const CODEX_LIST = JSON.stringify({ models: ["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-sol"].map((slug) => ({ slug, visibility: "list" })) });
const alive = (pid: number): boolean => { try { process.kill(pid, 0); } catch { return false; } try { return !/^\d+ \(.*\) Z/.test(fs.readFileSync(`/proc/${pid}/stat`, "utf8")); } catch { return process.platform !== "linux"; } };
const gone = async (pid: number, ms = 3000): Promise<boolean> => { for (const by = Date.now() + ms; Date.now() < by;) { if (!alive(pid)) return true; await new Promise((ok) => setTimeout(ok, 50)); } return !alive(pid); };
const when = (f: () => boolean, then: () => void): void => { const i = setInterval(() => { if (f()) { clearInterval(i); then(); } }, 30); setTimeout(() => clearInterval(i), 40_000).unref(); };
const soon = (): number => Date.now() + RENEW_BEFORE_MS - 1000;
/** 제 Codex 로그인(MINE)이 있는 홈과, 그 컴퓨터에 빌려준 로그인. runs = 빌린 로그인으로 도는 판의 폴더. */
const lent = (name: string, nonce: string): { home: string; runs: () => string[]; codex: NonNullable<WorkSpec["codex"]> } => {
  const home = path.join(tmp, name), at = path.join(home, ".lively/codex-run");
  fs.mkdirSync(path.join(home, ".codex"), { recursive: true }); fs.writeFileSync(path.join(home, ".codex", "auth.json"), "MINE"); fs.writeFileSync(path.join(home, ".codex", "AGENTS.md"), "지침");
  return { home, runs: () => (fs.existsSync(at) ? fs.readdirSync(at) : []), codex: { login: "LENT-LOGIN", ...codexRunHome(nonce) } };
};

try {
  const rows = [
    t("W1 ★ 하네스는 표의 인자 · 지시 · 작업 폴더로 뜨고, 끝난 모양이 한 번 보고된다", async () => {
      const r = await run({ flags: ["--model", "opus"] });
      assert.deepEqual(r.log.argv, ["-p", "--model", "opus", "--output-format", "stream-json", "--verbose", "--dangerously-skip-permissions"]);
      assert.equal(r.log.stdin, "할 일\n둘째 줄"); assert.equal(fs.realpathSync(r.log.cwd), fs.realpathSync(path.join(r.dir, "ws")));
      assert.equal(r.results.length, 1);
      assert.deepEqual({ ...r.report, metrics: !!r.report.metrics, tz: typeof r.report.tz }, { exit: 0, stop: null, summary: "다 했습니다", failure: "", said: "", conversation: CONV, error: "", metrics: true, tz: "string" });
      assert.equal(r.exit, "0"); assert.equal(r.code, 0); assert.deepEqual([...r.auth], ["Bearer CALLBACK-SECRET acme"]);
    }),
    t("W2 하네스가 0이 아닌 수로 끝나면 그 수와 표준 오류의 끝, 한도의 말을 알리고 판은 실패로 끝난다", async () => {
      const r = await run({ mode: "fail" });
      assert.equal(r.report.exit, 3); assert.equal(r.report.error, "앞 줄\n까닭"); assert.match(r.report.summary, /weekly limit/); assert.match(r.report.said, /weekly limit/); assert.equal(r.exit, "3"); assert.equal(r.code, 1);
    }),
    t("W3 실행 파일이 없으면 127과 까닭을 알린다 — 요약은 비워 둔다", async () => {
      const r = await run({ bin: [path.join(tmp, "없는-하네스")] });
      assert.equal(r.report.exit, 127); assert.match(r.report.error, /ENOENT/); assert.equal(r.report.summary, ""); assert.equal(r.report.conversation, null); assert.equal(r.code, 1);
    }),
    t("W4 ★ 한 바이트도 내지 않은 하네스만 무출력으로 끊는다", async () => {
      const mute = await run({ mode: "mute", stallMs: 700 });
      assert.equal(mute.report.stop, "stall"); assert.equal(mute.report.summary, ""); assert.ok(await gone(mute.log.pid));
      const [spoke, off] = await Promise.all([run({ mode: "late", stallMs: 6000 }), run({ mode: "quiet", stallMs: 0 })]);
      assert.deepEqual([spoke.report.stop, spoke.report.summary], [null, "늦은 답"]); assert.deepEqual([off.report.stop, off.report.summary], [null, "조용하던 답"]);
    }),
    t("W5 ★ 시간 상한이면 하네스와 그것이 새 묶음으로 띄운 것까지 끝난다", async () => {
      const r = await run({ mode: "hang", timeoutMs: 8000 });
      assert.equal(r.report.stop, "timeout"); assert.ok(r.log.kid > 0); assert.ok(await gone(r.log.pid)); assert.ok(await gone(r.log.kid), "하네스가 띄운 것이 남았다"); assert.equal(r.code, 1);
    }),
    t("W6 취소라는 답을 받으면 끊고 취소로 알린다 — 판은 0으로 끝난다", async () => {
      let up = false;
      const r = await run({ mode: "hang", during: (_p, log) => when(() => !!log(), () => { up = true; }), tick: () => ({ cancel: up }) });
      assert.equal(r.report.stop, "canceled"); assert.ok(await gone(r.log.pid)); assert.equal(r.code, 0);
    }),
    t("W7 ★ 이미 끝난 작업(410)이면 하네스를 끊고 곧 빠진다", async () => {
      let up = false; const at = Date.now(), r = await run({ mode: "hang", during: (_p, log) => when(() => !!log(), () => { up = true; }), tick: () => (up ? 410 : { cancel: false }), reply: () => 410 });
      assert.ok(await gone(r.log.pid)); assert.equal(r.code, 0); assert.ok(r.results.length <= 1); assert.ok(Date.now() - at < 40_000);
    }),
    t("W8 ★ 게이트웨이가 결과를 못 받으면 받을 때까지 다시 보내고, 그동안 박동도 이어 간다", async () => {
      const r = await run({ reply: (n) => (n < 3 ? 503 : n < 5 ? 0 : 200), tickMs: 200 });
      assert.equal(r.results.length, 5); assert.deepEqual(r.results[0], r.results[4]); assert.equal(r.code, 0);
      assert.ok(r.ticks.filter((x) => x.at > r.told).length >= 2, "알리는 동안 박동이 없다");
    }),
    t("W9 ★ 판의 자리와 비밀은 하네스에 닿지 않는다", async () => {
      const r = await run({}), text = JSON.stringify({ env: r.log.env, argv: r.log.argv });
      assert.ok(!text.includes("CALLBACK-SECRET")); assert.deepEqual(Object.keys(r.log.env).filter((k) => k === WORK_AT_ENV || (/^LVLY_JOB_/.test(k) && k !== "LVLY_JOB_MARK")), []); assert.equal(r.log.env.LIVELY_SESSION_ID, "box-x-00000000");
    }),
    t("W10 ★ 오래가는 빌린 토큰은 파일 번호로만 간다 — 지시는 그대로 표준 입력이다", async () => {
      const r = await run({ claude: { token: "SEAT-1", until: null }, env: { ENABLE_CLAUDEAI_MCP_SERVERS: "false" } });
      assert.equal(r.log.token, "SEAT-1"); assert.ok(!JSON.stringify([r.log.env, r.log.argv]).includes("SEAT-1")); assert.equal(r.log.stdin, "할 일\n둘째 줄"); assert.equal(r.log.env.ENABLE_CLAUDEAI_MCP_SERVERS, "false"); assert.ok(r.ticks.every((x) => !x.renew));
      for (const f of fs.readdirSync(r.dir)) if (f !== "record.json" && f !== "ws") assert.ok(!fs.readFileSync(path.join(r.dir, f), "utf8").includes("SEAT-1"), `${f}에 토큰이 남았다`);
    }),
    t("W11 ★ 곧 끝나는 토큰이면 새 토큰을 청해 도는 하네스에 바꿔 넣고, 답이 나오면 입력을 닫는다", async () => {
      const r = await run({ claude: { token: "SEAT-1", until: soon() }, tick: (b) => (b.renew ? { cancel: false, token: "SEAT-2", token_until: Date.now() + 8 * 3600_000 } : { cancel: false }) });
      assert.deepEqual(r.log.argv.slice(-2), ["--input-format", "stream-json"]); assert.deepEqual(r.log.said, ["할 일\n둘째 줄"]); assert.deepEqual(r.log.swaps, ["SEAT-2"]); assert.equal(r.report.summary, "끝 SEAT-2"); assert.equal(r.code, 0); assert.equal(r.ticks.filter((x) => x.renew).length, 1);
    }),
    t("W12 ★ 토큰이 끊겨 턴이 실패해도 새 토큰이 오면 같은 하네스가 이어 간다", async () => {
      //  새 토큰은 턴이 실패로 끝난 뒤에야 온다.
      const failed = (dir: string): boolean => fs.readFileSync(path.join(dir, "stream.jsonl"), "utf8").includes('"is_error":true');
      const r = await run({ mode: "refuse", claude: { token: "SEAT-1", until: Date.now() + 8 * 3600_000 }, tick: (b, dir) => (b.renew && failed(dir) ? { cancel: false, token: "SEAT-2", token_until: null } : { cancel: false }) });
      assert.deepEqual(r.log.said, ["할 일\n둘째 줄", CARRY_ON]); assert.equal(r.report.summary, "끝 SEAT-2"); assert.equal(r.report.exit, 0); assert.equal(r.code, 0);
    }),
    t("W13 ★ 줄 토큰이 없다면 기다리지 않는다 — 하네스가 0으로 끝나도 실패로 알린다", async () => {
      const at = Date.now(), r = await run({ mode: "refuse", claude: { token: "SEAT-1", until: Date.now() + 8 * 3600_000 }, tick: (b) => (b.renew ? { cancel: false, token_gone: true } : { cancel: false }) });
      assert.deepEqual(r.log.said, ["할 일\n둘째 줄"]); assert.equal(r.report.exit, 1); assert.match(r.report.said, /OAuth token revoked/); assert.equal(r.code, 1); assert.ok(Date.now() - at < 30_000, "줄 토큰이 없다는데 기다렸다");
    }),
    t("W14 ★ 빌린 Codex 로그인은 그 판만의 폴더에 두고 끝나면 지운다 — 원래 로그인은 그대로고 대화 기록은 원래 자리에 남는다", async () => {
      const { home, runs, codex } = lent("home-codex", "abc123"); let left: string[] | null = null;
      const r = await run({ harness: "codex", mode: "codex", home, codex, flags: ["--model", "gpt-6-sol"], reply: () => { left ??= runs(); return 200; } });
      assert.deepEqual(left, [], "끝을 알리는 순간 판이 걷힐 수 있다 — 그 전에 지운다"); assert.equal(r.log.env.LIVELY_NO_AUTO_UPDATE, "1");
      assert.ok(!JSON.stringify([r.log.env, r.log.argv]).includes("LENT-LOGIN")); for (const f of fs.readdirSync(r.dir)) if (!f.startsWith("record.json") && f !== "ws") assert.ok(!fs.readFileSync(path.join(r.dir, f), "utf8").includes("LENT-LOGIN"), `${f}에 로그인이 남았다`);
      assert.deepEqual(r.log.argv, ["exec", "--json", "--dangerously-bypass-approvals-and-sandbox", "--model", "gpt-6-sol"]); assert.equal(r.log.auth, "LENT-LOGIN"); assert.ok(r.log.files.includes("AGENTS.md")); assert.equal(r.report.summary, "코덱스 답"); assert.equal(r.report.conversation, CONV); assert.equal(r.code, 0);
      assert.equal(fs.readFileSync(path.join(home, ".codex", "auth.json"), "utf8"), "MINE"); assert.equal(fs.readFileSync(path.join(home, ".codex", "sessions/2026/talk.jsonl"), "utf8"), "대화"); assert.deepEqual(runs(), []);
    }),
    t("W15 ★ 판이 밖에서 닫히면 하네스와 그것이 띄운 것까지 끝내고 닫혔다고 알린다", async () => {
      const r = await run({ mode: "hang", during: (p, log) => when(() => !!log()?.kid, () => p.kill("SIGHUP")) });
      assert.equal(r.report.stop, "closed"); assert.ok(await gone(r.log.pid)); assert.ok(await gone(r.log.kid)); assert.equal(r.code, 1);
    }),
    t("W16 ★ 앞 판의 스트림이 남아 있어도 이번 판의 답으로 읽지 않는다", async () => {
      const r = await run({ bin: [path.join(tmp, "없는-하네스")], before: (dir) => fs.writeFileSync(path.join(dir, "stream.jsonl"), `${JSON.stringify({ type: "result", result: "앞 판의 답", session_id: CONV })}\n`) });
      assert.equal(r.report.summary, ""); assert.equal(r.report.conversation, null);
    }),
    t("W17 스스로 끝난 하네스가 켜 둔 프로그램은 그대로 둔다", async () => {
      const r = await run({ mode: "serve" });
      assert.equal(r.code, 0); await new Promise((ok) => setTimeout(ok, 300)); assert.ok(alive(r.log.kid)); process.kill(r.log.kid, "SIGKILL");
    }),
    t("W18 지시가 비었으면 하네스를 띄우지 않고 실패로 알린다", async () => {
      const r = await run({ prompt: " \n" });
      assert.deepEqual(r.log, {}); assert.equal(r.report.exit, 127); assert.match(r.report.error, /지시/); assert.equal(r.code, 1);
    }),
    t("W19 끊는 신호를 못 들은 하네스도 끝내 끊는다", async () => {
      const r = await run({ mode: "deaf", timeoutMs: 8000 });
      assert.equal(r.report.stop, "timeout"); assert.equal(r.report.exit, 128 + 9); assert.ok(await gone(r.log.pid));
    }),
    t("W20 다음 판이 작업 폴더를 이어받았으면 끝 표시를 적지 않는다 — 그 판이 끝난 것으로 읽힌다", async () => {
      const stream = (dir: string): string => path.join(dir, "stream.jsonl"); let taken = "";
      const r = await run({ mode: "quiet", tick: (_b, dir) => { if (!taken && fs.existsSync(path.join(dir, "record.json"))) { taken = dir; fs.rmSync(stream(dir)); fs.writeFileSync(stream(dir), "다음 판의 줄\n"); } return { cancel: false }; } });
      assert.ok(taken); assert.equal(r.results.length, 1); assert.equal(r.exit, null); assert.equal(fs.readFileSync(stream(r.dir), "utf8"), "다음 판의 줄\n");
    }),
    ...([
      ["없어진 모델은 같은 계열의 가장 새 것", "codex", ["--model", "gpt-5.6-sol", "--config", "model_reasoning_effort=high"], CODEX_LIST, ["--model", "gpt-6.2-sol", "--config", "model_reasoning_effort=high"], "gpt-6.2-sol"],
      ["계열 이름도 같다", "codex", ["--config", "a=1", "--model", "gpt-sol"], CODEX_LIST, ["--config", "a=1", "--model", "gpt-6.2-sol"], "gpt-6.2-sol"],
      ["목록에 있으면 그대로", "codex", ["--model", "gpt-6-sol"], CODEX_LIST, ["--model", "gpt-6-sol"], "gpt-6-sol"],
      ["목록을 못 읽으면 계열 이름은 빼고 돈다", "codex", ["--model", "gpt-sol", "--config", "a=1"], "", ["--config", "a=1"], null],
      ["목록을 못 읽어도 버전이 든 이름은 그대로", "codex", ["--model", "gpt-5.6-sol"], "", ["--model", "gpt-5.6-sol"], "gpt-5.6-sol"],
      ["다른 도구도 제 목록에서", "grok", ["--model", "grok"], "  * grok-4.6 (default)\n  - grok-4.5\n", ["--model", "grok-4.6"], "grok-4.6"],
      ["별칭을 스스로 푸는 도구에게는 묻지 않는다", "claude", ["--model", "opus"], CODEX_LIST, ["--model", "opus"], null],
    ] as Array<[string, string, string[], string, string[], string | null]>).map(([name, harness, flags, models, expected, used]) => t(`W21 ★ 모델 — ${name}`, async () => {
      const r = await run({ harness, flags, mode: harness === "codex" ? "codex" : "", env: { FAKE_MODELS: models } }), fixed = ["exec", "--json", "--dangerously-bypass-approvals-and-sandbox", "-p", "--output-format", "stream-json", "--verbose", "--dangerously-skip-permissions", "--always-approve", "--prompt-file", path.join(r.dir, "prompt.txt"), "streaming-messages-json"];
      assert.deepEqual((r.log.argv as string[]).filter((a) => !fixed.includes(a)), expected); assert.equal(r.report.metrics?.model, used); assert.equal(r.code, 0);
      assert.equal(asked(r.dir) === null, harness === "claude");
    })),
    ...([
      ["없어진 모델이 적혀 있으면 같은 계열의 가장 새 것으로 정해 준다", 'model = "gpt-5.6-sol"\nmodel_reasoning_effort = "high"\n', ["--model", "gpt-6.2-sol"], "gpt-6.2-sol", true],
      ["쓸 수 있는 모델이면 아무것도 넘기지 않는다", 'model = "gpt-6-sol"\n', [], "gpt-6-sol", true],
      ["다른 회사의 서버를 쓰면 건드리지 않는다", 'model = "gpt-5.6-sol"\nmodel_provider = "azure"\n', [], null, false],
      ["묶음 설정을 쓰면 건드리지 않는다", 'model = "gpt-5.6-sol"\nprofile = "work"\n', [], null, false],
      ["표 안의 모델은 이 실행의 것이 아니다", '[profiles.work]\nmodel = "gpt-5.6-sol"\n', [], null, false],
      ["설정이 없다", null, [], null, false],
    ] as Array<[string, string | null, string[], string | null, boolean]>).map(([name, config, expected, used, asks], i) => t(`W22 ★ 모델을 정하지 않은 Codex 위탁 — ${name}`, async () => {
      const home = path.join(tmp, `home-config-${i}`); fs.mkdirSync(path.join(home, ".codex"), { recursive: true }); if (config !== null) fs.writeFileSync(path.join(home, ".codex", "config.toml"), config);
      const r = await run({ harness: "codex", mode: "codex", home, env: { FAKE_MODELS: CODEX_LIST } });
      assert.deepEqual((r.log.argv as string[]).slice(3), expected); assert.equal(r.report.metrics?.model, used); assert.equal(asked(r.dir) !== null, asks);
    })),
    t("W23 ★ 돌릴 때와 같은 로그인 · 설정 · 작업 폴더로 묻고, 판의 비밀은 주지 않는다", async () => {
      const { home, codex } = lent("home-ask", "abd124");
      const r = await run({ harness: "codex", mode: "codex", home, codex, flags: ["--model", "gpt-sol", "-c", 'cli_auth_credentials_store="file"', "--config", "b=2"], env: { FAKE_MODELS: CODEX_LIST } }), q = asked(r.dir)!;
      assert.deepEqual(q.argv, ["-c", 'cli_auth_credentials_store="file"', "--config", "b=2", "debug", "models"]); assert.equal(q.auth, "LENT-LOGIN"); assert.equal(fs.realpathSync(q.cwd), fs.realpathSync(path.join(r.dir, "ws")));
      assert.ok(!JSON.stringify(q).includes("CALLBACK-SECRET")); assert.deepEqual(Object.keys(q.env).filter((k) => k === WORK_AT_ENV || (/^LVLY_JOB_/.test(k) && k !== "LVLY_JOB_MARK")), []);
    }),
    t("W24 ★ 지시가 인자로 가는 하네스는 상한을 넘는 지시로 띄우지 않고 까닭을 알린다 — 꼭 상한이면 뜬다", async () => {
      const over = await run({ harness: "antigravity", prompt: `${"가".repeat(33_333)}xy` });
      assert.deepEqual(over.log, {}); assert.equal(over.report.exit, 127); assert.match(over.report.error, /100,001B/); assert.equal(over.code, 1);
      const edge = await run({ harness: "antigravity", prompt: `${"가".repeat(33_333)}x` });
      assert.equal(Buffer.byteLength(edge.log.argv[1]), 100_000); assert.equal(edge.report.exit, 0); assert.equal(edge.report.error, "");
    }),
    t("W25 ★ 지시를 표준 입력으로 받는 하네스는 인자의 상한보다 긴 지시도 통째로 받는다", async () => {
      const long = "가".repeat(60_000), r = await run({ prompt: long });
      assert.ok(Buffer.byteLength(long) > 131_072); assert.equal(r.log.stdin, long); assert.equal(r.code, 0);
    }),
    t("W27 ★ 기록이 아주 길어도 맨 앞의 대화 번호와 맨 끝의 까닭을 알린다 — 이어 갈 계정과 대화를 여기서 안다", async () => {
      const r = await run({ mode: "flood" });
      assert.ok(fs.statSync(path.join(r.dir, "stream.jsonl")).size > 1_000_000); assert.equal(r.report.conversation, CONV); assert.match(r.report.said, /weekly limit/); assert.match(r.report.summary, /weekly limit/); assert.equal(r.report.exit, 3);
    }),
    ...(["SIGHUP", "SIGINT", "SIGTERM"] as const).map((sig, i) => t(`W26 ★ [${sig}] 빌린 Codex 로그인으로 도는 판이 도중에 닫혀도 그 폴더는 남지 않는다`, async () => {
      const { home, runs, codex } = lent(`home-cut-${i}`, `cut${i}`); let during: string[] = [];
      const r = await run({ harness: "codex", mode: "hang", home, codex, during: (p, log) => when(() => !!log()?.kid, () => { during = runs(); p.kill(sig); }) });
      assert.equal(during.length, 1); assert.equal(r.report.stop, "closed"); assert.deepEqual(runs(), []); assert.equal(fs.readFileSync(path.join(home, ".codex", "auth.json"), "utf8"), "MINE"); assert.ok(await gone(r.log.pid));
    })),
  ];
  //  한 줄이 프로세스 두셋을 띄운다 — 여섯 줄씩 함께 돌린다.
  await Promise.all(Array.from({ length: 6 }, async () => { for (let f; (f = rows.shift());) await f(); }));
  console.log(`통과 ${pass}`);
  if (bad.length) throw bad[0];
} finally { for (const p of pids) if (alive(p)) process.kill(p, "SIGKILL"); fs.rmSync(tmp, { recursive: true, force: true }); }
