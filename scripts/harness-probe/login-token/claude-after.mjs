// 턴이 401 로 실패한 뒤 — 같은 프로세스에 새 토큰과 말을 넣으면 이어 가나. 앞 대화(부탁 · 도구 결과)가 남나.
//  after-tool: 도구를 하나 쓴 뒤 앞 토큰이 끊긴다 · after-first: 첫 요청부터 끊겨 있다 · after-same: 다시 끊긴 토큰을 넣는다(또 실패해야 한다) · after-wait: 실패하고 25초 뒤에 준다
import fs from "node:fs"; import { spawn } from "node:child_process"; import { startFake } from "./fake-claude.mjs";
const name = process.argv[2], home = "/home/probe/h", cfg = home + "/cfg"; fs.mkdirSync(cfg, { recursive: true }); fs.mkdirSync("/home/probe/w", { recursive: true });
const tokenOf = (n) => `sk-ant-oat01-fake-access-${n}-${"x".repeat(60)}`, seen = [];
const brief = (m) => m.map((x) => { const c = Array.isArray(x.content) ? x.content : [{ type: "text", text: x.content }]; return x.role[0] + ":" + c.map((y) => (y.type === "text" ? "«" + y.text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").trim().slice(0, 40) + "»" : y.type)).join("+"); });
const f = await startFake({ steps: 2, sleepSec: 1, onMain: (m, ok, tok) => { seen.push([tok, ok, brief(m)]); if (name !== "after-first" && seen.length === 1) setTimeout(() => f.valid.delete("T1"), 100); } });
if (name === "after-first") f.valid.delete("T1");
const env = { PATH: process.env.PATH, HOME: home, CLAUDE_CONFIG_DIR: cfg, ANTHROPIC_BASE_URL: "http://127.0.0.1:9000", DISABLE_TELEMETRY: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_AUTOUPDATER: "1", LANG: "C.UTF-8", CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR: "4" };
const child = spawn("claude", ["-p", "--output-format", "stream-json", "--input-format", "stream-json", "--verbose", "--replay-user-messages", "--include-partial-messages", "--dangerously-skip-permissions", "--settings", '{"disableAllHooks":true}', "--setting-sources", "", "--strict-mcp-config", "--model", "claude-haiku-5-5"], { cwd: "/home/probe/w", env, stdio: ["pipe", "pipe", "pipe", "ignore", "pipe"] });
child.stdio[4].end(tokenOf("T1")); const send = (o) => child.stdin.write(JSON.stringify(o) + "\n"), at = () => +((Date.now() - f.t0) / 1000).toFixed(1), marks = [], results = []; let err = ""; child.stderr.on("data", (d) => (err += d));
send({ type: "user", message: { role: "user", content: "go" } }); let buf = "", tries = 0;
child.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); let e; try { e = JSON.parse(l); } catch { continue; }
  if (e.type === "system" && e.error_status) marks.push(`${at()}s 401 다시 ${e.attempt}/${e.max_retries}`);
  if (e.type === "result") { results.push({ at: at(), error: e.is_error, text: String(e.result).slice(0, 90), turns: e.num_turns, session: e.session_id?.slice(0, 8) });
    if (e.is_error && tries++ < (name === "after-same" ? 2 : 1)) setTimeout(() => { send({ type: "update_environment_variables", variables: { CLAUDE_CODE_OAUTH_TOKEN: tokenOf(name === "after-same" && tries === 1 ? "T1" : "T2") } }); send({ type: "user", message: { role: "user", content: "이어서 한다." } }); marks.push(at() + "s 새 토큰과 말"); }, name === "after-wait" ? 25_000 : 3000); else child.stdin.end(); } } });
const k = setTimeout(() => child.kill("SIGKILL"), 60_000); const code = await new Promise((r) => child.on("close", r)); clearTimeout(k);
console.log(JSON.stringify({ name, code, results, main: f.log.filter((x) => x.main).map((x) => `${x.at}s ${x.tok} ${x.status}`), marks, last: seen.at(-1), err: err.slice(0, 200) }, null, 1)); process.exit(0);
