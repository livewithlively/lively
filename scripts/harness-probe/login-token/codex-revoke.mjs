// 코덱스가 빌린 로그인을 OpenAI 에서 거두나(#6999) — 빌린 파일의 auth_mode 두 모양을 나란히 잰다. 가짜 토큰과 가짜 서버만 쓴다.
//  거두면 중앙의 갱신 토큰까지 무효가 된다. ai-accounts/guest-login.ts 는 "chatgptAuthTokens" 에서 다음 셋에 기댄다: 로그인된 것으로 읽힌다(status 0) · 거두지 않는다(revoked 0) · 토큰이 끝나면 파일을 다시 읽는다(swap).
//   logout = codex logout · cancel = 기기 코드가 나온 뒤 그만둠 · done = 다른 계정으로 로그인을 마침 · relend = 코드를 기다리는 사이 빌린 파일을 다시 둔 뒤 마침 · swap = 도는 중 앞 토큰이 끝나고 새 토큰이 파일로 옴
//  컨테이너 밖에서도 돈다(임시 홈): node codex-revoke.mjs <이름>
import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import http from "node:http"; import zlib from "node:zlib"; import { spawn } from "node:child_process";
const name = process.argv[2]; if (!["logout", "cancel", "done", "relend", "swap"].includes(name)) { console.log("unknown", name); process.exit(2); }
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url"), wait = (ms) => new Promise((r) => setTimeout(r, ms));
const jwt = (label, who) => `${b64({ alg: "none" })}.${b64({ label, exp: Math.floor(Date.now() / 1000) + 8 * 3600, email: `${who}@example.com`, "https://api.openai.com/auth": { chatgpt_account_id: `acct_${who}`, chatgpt_plan_type: "pro", chatgpt_user_id: `user_${who}` } })}.${"s".repeat(20)}`;
const labelOf = (t) => { try { return JSON.parse(Buffer.from(String(t).split(".")[1], "base64url").toString()).label; } catch { return t || "none"; } };

async function measure(auth_mode) {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), "codex-revoke-")), cx = path.join(top, ".codex"), file = path.join(cx, "auth.json"); fs.mkdirSync(cx);
  const revoked = [], models = [], dead = new Set(); let approve = false;
  const srv = http.createServer((req, res) => { const bs = []; req.on("data", (d) => bs.push(d)); req.on("end", () => {
    const url = req.url.split("?")[0], raw = Buffer.concat(bs), json = (code, o) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
    if (url === "/oauth/revoke") { revoked.push(labelOf(JSON.parse(raw.toString()).token)); return json(200, {}); }
    if (url === "/api/accounts/deviceauth/usercode") return json(200, { device_auth_id: "dev_1", user_code: "ABCD-1234", interval: "1" });
    if (url === "/api/accounts/deviceauth/token") return approve ? json(200, { authorization_code: "code_1", code_challenge: "c".repeat(43), code_verifier: "v".repeat(43) }) : json(403, {});
    if (url === "/oauth/token") return raw.toString().includes("authorization_code") ? json(200, { id_token: jwt("own-id", "other"), access_token: jwt("own", "other"), refresh_token: "refresh-own" }) : json(400, { error: { message: "Missing refresh token.", code: "invalid_request" } });
    if (!url.endsWith("/responses")) return json(404, {});
    const tok = labelOf(String(req.headers.authorization).replace(/^Bearer /, "")), enc = String(req.headers["content-encoding"] ?? ""), body = JSON.parse((enc.includes("zstd") ? zlib.zstdDecompressSync(raw) : raw).toString());
    models.push(`${tok} ${dead.has(tok) ? 401 : 200}`); if (dead.has(tok)) return json(401, { error: { message: "Provided authentication token is expired.", code: "token_expired" } });
    const ev = (o) => res.write(`event: ${o.type}\ndata: ${JSON.stringify(o)}\n\n`), names = (body.tools ?? []).map((t) => t.name ?? t.type), clock = body.input.some((x) => (x.tools ?? []).some((t) => t.name === "clock")), ran = body.input.some((x) => /_output$/.test(x.type ?? ""));
    const tool = clock ? { name: "sleep", namespace: "clock", arguments: JSON.stringify({ duration_ms: 3000 }) } : names.includes("exec_command") ? { name: "exec_command", arguments: JSON.stringify({ cmd: "sleep 3", yield_time_ms: 8000 }) } : { name: "shell_command", arguments: JSON.stringify({ command: "sleep 3" }) };
    res.writeHead(200, { "content-type": "text/event-stream" }); ev({ type: "response.created", response: { id: "r" } });
    ev({ type: "response.output_item.done", item: ran ? { type: "message", role: "assistant", id: "m", content: [{ type: "output_text", text: `ANSWER-${tok}` }] } : { type: "function_call", call_id: "c1", ...tool } });
    ev({ type: "response.completed", response: { id: "r", usage: { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 } } }); res.end();
  }); });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r)); const at = `http://127.0.0.1:${srv.address().port}`;
  const lend = (n) => { fs.writeFileSync(file + ".tmp", JSON.stringify({ auth_mode, tokens: { id_token: jwt(n + "-id", "central"), access_token: jwt(n, "central"), refresh_token: "", account_id: "acct_central" }, last_refresh: new Date().toISOString() }), { mode: 0o600 }); fs.renameSync(file + ".tmp", file); };
  fs.writeFileSync(path.join(cx, "config.toml"), `model = "gpt-6.2-sol"\nmodel_provider = "fake"\nchatgpt_base_url = "${at}/backend-api/"\ncli_auth_credentials_store = "file"\napproval_policy = "never"\nsandbox_mode = "danger-full-access"\n[model_providers.fake]\nname = "fake"\nbase_url = "${at}/backend-api/codex"\nwire_api = "responses"\nrequires_openai_auth = true\n`);
  const env = { PATH: process.env.PATH, HOME: top, CODEX_HOME: cx, LANG: "C.UTF-8", HTTPS_PROXY: "http://127.0.0.1:1", NO_PROXY: "127.0.0.1", CODEX_REFRESH_TOKEN_URL_OVERRIDE: `${at}/oauth/token`, CODEX_REVOKE_TOKEN_URL_OVERRIDE: `${at}/oauth/revoke` };
  const run = (args, { when, then, input = "" } = {}) => new Promise((done) => { let out = "", hit = false; const c = spawn("codex", args, { cwd: top, env, stdio: ["pipe", "pipe", "pipe"] }); c.stdin.end(input);
    const on = (d) => { out += d; if (when && !hit && when.test(out)) { hit = true; void then(c); } }; c.stdout.on("data", on); c.stderr.on("data", on);
    const t = setTimeout(() => c.kill("SIGKILL"), 40_000); c.on("close", (code, sig) => { clearTimeout(t); done({ code: code ?? sig, out }); }); });
  lend("lent"); const status = await run(["login", "status"]), login = (then) => run(["login", "--device-auth", "--experimental_issuer", at], { when: /ABCD-1234/, then });
  let r;
  if (name === "logout") r = await run(["logout"]);
  if (name === "cancel") r = await login((c) => c.kill("SIGINT"));
  if (name === "done") r = await login(() => { approve = true; });
  if (name === "relend") r = await login(async () => { lend("lent"); await wait(1500); approve = true; });
  if (name === "swap") { setTimeout(() => { lend("lent2"); dead.add("lent"); }, 2500); r = await run(["exec", "--skip-git-repo-check", "-"], { input: "go" }); }
  const left = (() => { try { const v = JSON.parse(fs.readFileSync(file, "utf8")); return `${v.auth_mode} ${labelOf(v.tokens?.access_token)}${v.tokens?.refresh_token ? " (갱신 토큰 있음)" : ""}`; } catch { return "none"; } })();
  srv.closeAllConnections(); srv.close(); fs.rmSync(top, { recursive: true, force: true, maxRetries: 5 });
  return { auth_mode, status: status.code, revoked, code: r.code, left, ...(name === "swap" ? { models, answered: /ANSWER-lent2/.test(r.out) } : {}) };
}
for (const mode of ["chatgpt", "chatgptAuthTokens"]) console.log(JSON.stringify(await measure(mode)));
