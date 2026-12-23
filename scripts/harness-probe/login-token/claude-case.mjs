import fs from "node:fs"; import path from "node:path"; import { spawn, spawnSync } from "node:child_process"; import { startFake } from "./fake-claude.mjs";
const name = process.argv[2], home = "/home/probe/h", cfg = home + "/cfg"; fs.mkdirSync(cfg, { recursive: true }); fs.mkdirSync("/home/probe/w", { recursive: true });
const credPath = path.join(cfg, ".credentials.json"), H = 3600_000;
const tokenOf = (n) => `sk-ant-oat01-fake-access-${n}-${"x".repeat(60)}`;
const writeCred = (n, expMs = 8 * H, extra = {}) => { const t = credPath + ".tmp"; fs.writeFileSync(t, JSON.stringify({ claudeAiOauth: { accessToken: tokenOf(n), expiresAt: Date.now() + expMs, scopes: ["user:inference", "user:profile"], subscriptionType: "max", ...extra } }), { mode: 0o600 }); fs.renameSync(t, credPath); };
const C = {
  //  mode: env | file, at: [ [초, 할 일] ]
  "env-expire":        { env: true, at: [[3, "expire"]] },
  "env-expire-resume": { env: true, at: [[3, "expire"]], resume: true },
  "file-swap-expire":  { file: true, at: [[3, "swap"], [3.2, "expire"]] },
  "file-swap-keep":    { file: true, at: [[3, "swap"]] },
  "file-late-swap":    { file: true, at: [[3, "expire"], [8, "swap"]] },
  "file-clock-swap":   { file: true, exp: 4500, at: [[3, "swap"], [3.2, "expire"]] },
  "file-clock-none":   { file: true, exp: 4500, at: [] },
  "file-never":        { file: true, at: [[3, "expire"]] },
  "stream-file":       { file: true, stream: true, at: [[3, "swap"], [3.2, "expire"]] },
  "stream-env-msg":    { env: true, stream: true, at: [[3, "msg"], [3.2, "expire"]] },
  "stream-env-msg-turns": { env: true, stream: true, between: "msg" },
  "stream-file-turns": { file: true, stream: true, between: "swap" },
}[name];
if (!C) { console.log("unknown", name); process.exit(2); }
const f = await startFake({ steps: 2, sleepSec: 3 });
if (C.file) writeCred("T1", C.exp ?? 8 * H);
const base = { PATH: process.env.PATH, HOME: home, CLAUDE_CONFIG_DIR: cfg, ANTHROPIC_BASE_URL: "http://127.0.0.1:9000", DISABLE_TELEMETRY: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_AUTOUPDATER: "1", LANG: "C.UTF-8" };
const args = ["-p", "--output-format", "stream-json", "--verbose", "--dangerously-skip-permissions", "--settings", '{"disableAllHooks":true}', "--strict-mcp-config", "--model", "claude-sonnet-5-6", ...(C.stream ? ["--input-format", "stream-json", "--replay-user-messages"] : [])];
const marks = []; const mark = (w) => marks.push({ at: +((Date.now() - f.t0) / 1000).toFixed(1), do: w });
let child, sid = null; const results = []; let err = "";
const act = (w) => { mark(w); if (w === "expire") f.valid.delete("T1"); if (w === "swap") writeCred("T2"); if (w === "msg") child.stdin.write(JSON.stringify({ type: "update_environment_variables", variables: { CLAUDE_CODE_OAUTH_TOKEN: tokenOf("T2") } }) + "\n"); };
const say = (t) => child.stdin.write(JSON.stringify({ type: "user", message: { role: "user", content: t } }) + "\n");
const run = (extra, envTok) => new Promise((resolve) => {
  child = spawn("claude", [...args, ...extra], { cwd: "/home/probe/w", env: { ...base, ...(envTok ? { CLAUDE_CODE_OAUTH_TOKEN: envTok } : {}) }, stdio: ["pipe", "pipe", "pipe"] });
  if (C.stream) say("go"); else { child.stdin.end("go"); }
  let buf = "", turns = 0;
  child.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); let e; try { e = JSON.parse(l); } catch { continue; }
    if (e.type === "system" && e.subtype === "init") sid = e.session_id;
    if (e.type === "system" && !["init"].includes(e.subtype)) marks.push({ at: +((Date.now() - f.t0) / 1000).toFixed(1), ev: e.subtype, ...(e.error ? { error: e.error } : {}), ...(e.error_status ? { st: e.error_status } : {}), ...(e.attempt ? { attempt: e.attempt, max: e.max_retries } : {}) });
    if (e.type === "result") { results.push({ at: +((Date.now() - f.t0) / 1000).toFixed(1), sub: e.subtype, is_error: e.is_error, text: String(e.result ?? "").slice(0, 200) }); turns++;
      if (C.stream) { if (C.between && turns === 1) { act(C.between); f.valid.delete("T1"); mark("expire"); setTimeout(() => say("again"), 500); } else child.stdin.end(); } } } });
  child.stderr.on("data", (d) => (err += d)); child.on("close", (code) => resolve(code));
});
for (const [s, w] of C.at ?? []) setTimeout(() => act(w), s * 1000);
const killer = setTimeout(() => { mark("killed-55s"); child.kill("SIGKILL"); }, 55_000);
const codes = [await run([], C.env ? tokenOf("T1") : null)];
if (C.resume && sid) { mark("resume with T2"); codes.push(await run(["--resume", sid], tokenOf("T2"))); }
clearTimeout(killer);
let cred = null; try { const o = JSON.parse(fs.readFileSync(credPath, "utf8")).claudeAiOauth; cred = o ? { access: (/fake-access-(T\d)/.exec(o.accessToken) ?? [])[1] ?? "?", hasRefresh: "refreshToken" in o, keys: Object.keys(o) } : "no claudeAiOauth"; } catch { cred = fs.existsSync(credPath) ? "unreadable" : "none"; }
console.log(JSON.stringify({ name, codes, results, main: f.log.filter((x) => x.main).map((x) => `${x.at}s ${x.tok}${x.key ? "/key:" + x.key : ""} ${x.status} done=${x.done}${x.oauthBeta ? "" : " !beta"}`), side: f.log.filter((x) => !x.main).map((x) => x.other ? `${x.at}s ${x.other} ${x.tok}` : `${x.at}s small ${x.tok} ${x.status}`), marks, cred, err: err.slice(-300) }, null, 1));
f.close(); process.exit(0);
