// 코덱스 — 가짜 ChatGPT 토큰(서명 없는 JWT)과 가짜 응답 서버. exec 는 auth.json, app-server 는 chatgptAuthTokens.
import fs from "node:fs"; import path from "node:path"; import http from "node:http"; import zlib from "node:zlib"; import { spawn, execFileSync } from "node:child_process";
const name = process.argv[2], home = "/home/probe/h", cx = home + "/codex"; fs.mkdirSync(cx, { recursive: true }); fs.mkdirSync("/home/probe/w", { recursive: true });
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = (n, expSec = 8 * 3600) => `${b64({ alg: "none" })}.${b64({ tokenLabel: n, exp: Math.floor(Date.now() / 1000) + expSec, email: "fake@example.com", "https://api.openai.com/auth": { chatgpt_account_id: "acct_fake", chatgpt_plan_type: "pro", chatgpt_user_id: "user_fake" } })}.${"s".repeat(20)}`;
const label = (h) => { const t = String(h ?? "").replace(/^Bearer /, ""); try { return JSON.parse(Buffer.from(t.split(".")[1], "base64url").toString()).tokenLabel ?? "?"; } catch { return t ? "other" : "none"; } };
const authPath = path.join(cx, "auth.json");
const writeAuth = (n, expSec) => { const t = authPath + ".tmp"; fs.writeFileSync(t, JSON.stringify({ auth_mode: "chatgpt", OPENAI_API_KEY: null, tokens: { id_token: jwt(n, expSec), access_token: jwt(n, expSec), refresh_token: "", account_id: "acct_fake" }, last_refresh: new Date().toISOString() }), { mode: 0o600 }); fs.renameSync(t, authPath); };
const C = {
  "cx-exec-expire":      { exec: true, at: [[3, "expire"]] },
  "cx-exec-swap-expire": { exec: true, at: [[3, "swap"], [3.2, "expire"]] },
  "cx-exec-swap-keep":   { exec: true, at: [[3, "swap"]] },
  "cx-tui-swap":         { tui: true, file: true, at: [] },
  "cx-tui-never":        { tui: true, file: true, never: true, at: [] },
  "cx-app-refresh":      { app: true, at: [[3, "expire"]] },
  "cx-app-push":         { app: true, at: [[3, "login2"], [3.4, "expire"]] },
  "cx-app-refuse":       { app: true, refuse: true, at: [[3, "expire"]] },
  "cx-app-file-swap":    { app: true, file: true, at: [[3, "swap"], [3.2, "expire"]] },
}[name];
if (!C) { console.log("unknown", name); process.exit(2); }
const t0 = Date.now(), now = () => +((Date.now() - t0) / 1000).toFixed(1), log = [], valid = new Set(["T1", "T2"]), marks = [], results = [];
const srv = http.createServer((req, res) => { let b = []; req.on("data", (d) => b.push(d)); req.on("end", () => {
  const url = req.url.split("?")[0], tok = label(req.headers.authorization), raw = Buffer.concat(b);
  if (!(req.method === "POST" && url.endsWith("/responses"))) { log.push({ at: now(), other: `${req.method} ${url}`, tok }); res.writeHead(404, { "content-type": "application/json" }); return res.end("{}"); }
  let j = {}; const enc = String(req.headers["content-encoding"] ?? ""); try { j = JSON.parse((enc.includes("zstd") ? zlib.zstdDecompressSync(raw) : enc.includes("gzip") ? zlib.gunzipSync(raw) : raw).toString()); } catch (e) { log.push({ at: now(), other: "본문 해석 실패 enc=" + enc + " " + e.message, tok }); }
  const items = j.input ?? []; let done = 0; for (let i = items.length - 1; i >= 0; i--) { if (items[i].role === "user") break; if (/_output$/.test(items[i].type ?? "")) done++; }
  const ok = valid.has(tok), names = (j.tools ?? []).map((t) => t.name ?? t.type), clock = (j.input ?? []).some((x) => (x.tools ?? []).some((t) => t.name === "clock"));
  log.push({ at: now(), main: true, tok, status: ok ? 200 : 401, done, acct: req.headers["chatgpt-account-id"] });
  if (!ok) { res.writeHead(401, { "content-type": "application/json" }); return res.end(JSON.stringify({ error: { message: "Your authentication token has expired. Please try signing in again.", type: "invalid_request_error", code: "token_expired" } })); }
  res.writeHead(200, { "content-type": "text/event-stream" });
  const ev = (o) => res.write(`event: ${o.type}\ndata: ${JSON.stringify(o)}\n\n`), id = "resp_" + log.length;
  ev({ type: "response.created", response: { id } });
  const shell = clock ? ["sleep", { duration_ms: C?.tui ? 500 : 3000 }, "clock"] : names.includes("exec_command") ? ["exec_command", { cmd: "sleep 3; echo step", yield_time_ms: 8000 }] : names.includes("shell_command") ? ["shell_command", { command: "sleep 3; echo step" }] : names.includes("shell") ? ["shell", { command: ["sh", "-c", "sleep 3; echo step"] }] : null;
  if (done < 2 && shell) ev({ type: "response.output_item.done", item: { type: "function_call", call_id: "call_" + log.length, name: shell[0], ...(shell[2] ? { namespace: shell[2] } : {}), arguments: JSON.stringify(shell[1]) } });
  else ev({ type: "response.output_item.done", item: { type: "message", role: "assistant", id: "m" + log.length, content: [{ type: "output_text", text: `ANSWER-${tok}${shell ? "" : " (no shell tool: " + names.slice(0, 8) + ")"}` }] } });
  ev({ type: "response.completed", response: { id, usage: { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 } } }); res.end();
}); });
await new Promise((r) => srv.listen(9000, "127.0.0.1", r));
fs.writeFileSync(path.join(cx, "config.toml"), `model = "gpt-6.2-sol"\nmodel_provider = "fake"\nchatgpt_base_url = "http://127.0.0.1:9000/backend-api/"\ncli_auth_credentials_store = "file"\napproval_policy = "never"\nsandbox_mode = "danger-full-access"\n[model_providers.fake]\nname = "fake"\nbase_url = "http://127.0.0.1:9000/backend-api/codex"\nwire_api = "responses"\nrequires_openai_auth = true\n[analytics]\nenabled = false\n`);
if (C.exec || C.file) writeAuth("T1");
const env = { PATH: process.env.PATH, HOME: home, CODEX_HOME: cx, LANG: "C.UTF-8", CODEX_REFRESH_TOKEN_URL_OVERRIDE: "http://127.0.0.1:9000/oauth/token" };
const mark = (w) => marks.push({ at: now(), do: w }); let child, rpc = 100, err = "";
const send = (o) => child.stdin.write(JSON.stringify(o) + "\n");
const login = (n) => send({ id: ++rpc, method: "account/login/start", params: { type: "chatgptAuthTokens", accessToken: jwt(n), chatgptAccountId: "acct_fake", chatgptPlanType: "pro" } });
const act = (w) => { mark(w); if (w === "expire") valid.delete("T1"); if (w === "swap") writeAuth("T2"); if (w === "login2") login("T2"); };
for (const [s, w] of C.at) setTimeout(() => act(w), s * 1000);
const killer = setTimeout(() => { mark("killed-50s"); child.kill("SIGKILL"); }, 50_000);
let code, extra = {};
if (C.tui) {
  fs.appendFileSync(path.join(cx, "config.toml"), `[projects."/home/probe/w"]\ntrust_level = "trusted"\n[notice]\nhide_full_access_warning = true\n`);
  const E = Object.entries({ ...env, TERM: "xterm-256color" }).map(([k, v]) => `${k}='${v}'`).join(" "), T = (...a) => execFileSync("tmux", ["-L", "p", ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }), sl = (s) => new Promise((r) => setTimeout(r, s * 1000));
  fs.writeFileSync(home + "/run.sh", `env -i ${E} codex; echo EXIT=$?; sleep 30\n`); T("new-session", "-d", "-x", "130", "-y", "40", "-c", "/home/probe/w", "sh " + home + "/run.sh");
  const pane = () => { try { return T("capture-pane", "-p"); } catch { return "(끝남)"; } }, until = async (re, s = 10) => { for (let i = 0; i < s * 5; i++) { if (re.test(pane())) return true; await sl(0.2); } return false; }, sayT = async (t) => { T("send-keys", "-l", t); await sl(0.6); T("send-keys", "Enter"); };
  extra.ready = await until(/›/, 10); await sl(1.5); await sayT("first"); await sl(6.5); extra.first = await until(/ANSWER-T1/, 5); if (!C.never) act("swap"); act("expire"); await sl(0.3); await sayT("second"); extra.second = C.never ? await until(/expired|sign in|log ?in|refresh/i, 14) : await until(/ANSWER-T2/, 12);
  extra.pane = pane().split("\n").filter((l) => l.trim()).slice(-9).map((l) => l.slice(0, 112)); try { T("kill-server"); } catch { /* 끝남 */ } code = 0; child = { kill() {} };
} else if (C.exec) {
  child = spawn("codex", ["exec", "--json", "--ephemeral", "--skip-git-repo-check", "-"], { cwd: "/home/probe/w", env, stdio: ["pipe", "pipe", "pipe"] }); child.stdin.end("go");
  let buf = ""; child.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); let e; try { e = JSON.parse(l); } catch { continue; }
    if (e.type === "item.completed" && e.item?.type === "agent_message") results.push({ at: now(), is_error: false, text: e.item.text }); if (e.type === "error" || e.type === "turn.failed") results.push({ at: now(), is_error: true, text: e.type + ": " + (e.message ?? e.error?.message) }); } });
  child.stderr.on("data", (d) => (err += d)); code = await new Promise((r) => child.on("close", r));
} else {
  child = spawn("codex", ["app-server"], { cwd: "/home/probe/w", env, stdio: ["pipe", "pipe", "pipe"] }); child.stderr.on("data", (d) => (err += d));
  let buf = "", fin; const over = new Promise((r) => (fin = r));
  child.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); let m; try { m = JSON.parse(l); } catch { continue; }
    if (m.method === "account/chatgptAuthTokens/refresh") { mark("refresh asked: " + JSON.stringify(m.params)); if (C.refuse) send({ id: m.id, error: { code: -32000, message: "no token" } }); else send({ id: m.id, result: { accessToken: jwt("T2"), chatgptAccountId: "acct_fake", chatgptPlanType: "pro" } }); continue; }
    if (m.id === 1) { send({ method: "initialized" }); if (!C.file) login("T1"); else send({ id: 3, method: "thread/start", params: { cwd: "/home/probe/w" } }); }
    else if (m.id === 101) { mark("login1 " + JSON.stringify(m.result ?? m.error).slice(0, 120)); send({ id: 3, method: "thread/start", params: { cwd: "/home/probe/w" } }); }
    else if (m.id > 101) mark("login2 " + JSON.stringify(m.result ?? m.error).slice(0, 120));
    else if (m.id === 3) { if (m.error) { results.push({ at: now(), is_error: true, text: JSON.stringify(m.error) }); fin(); } else send({ id: 4, method: "turn/start", params: { threadId: m.result.thread.id, input: [{ type: "text", text: "go", text_elements: [] }] } }); }
    else if (m.id === 4 && m.error) { results.push({ at: now(), is_error: true, text: JSON.stringify(m.error) }); fin(); }
    else if (m.method === "item/completed" && m.params?.item?.type === "agentMessage") results.push({ at: now(), is_error: false, text: m.params.item.text });
    else if (m.method === "error") results.push({ at: now(), is_error: true, text: JSON.stringify(m.params).slice(0, 200) });
    else if (m.method === "turn/completed") { mark("turn " + m.params?.turn?.status); fin(); } } });
  send({ id: 1, method: "initialize", params: { clientInfo: { name: "probe", title: "probe", version: "0" }, capabilities: { experimentalApi: true } } });
  await Promise.race([over, new Promise((r) => child.on("close", r))]); code = 0; child.kill();
}
clearTimeout(killer);
let cred = "none"; try { const o = JSON.parse(fs.readFileSync(authPath, "utf8")); cred = { access: label(o.tokens?.access_token), refresh: o.tokens?.refresh_token === "" ? "(빈 글)" : typeof o.tokens?.refresh_token }; } catch { /* 없음 */ }
console.log(JSON.stringify({ name, extra, codes: [code], results, main: log.filter((x) => x.main).map((x) => `${x.at}s ${x.tok} ${x.status} done=${x.done}`), side: log.filter((x) => !x.main).map((x) => `${x.other} ${x.tok}`), marks, cred, err: err.slice(-500) }, null, 1)); process.exit(0);
