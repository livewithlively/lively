// 시험용 가짜 하네스(#5999) — 진짜 프로세스로 뜨는 claude · codex 대역과 그 기록 읽기. 시험 파일만 불러온다(실제 하네스 · 실제 로그인은 쓰지 않는다).
//  무엇을 할지는 env FAKE(JSON) · 본 것은 env FAKE_LOG 에 한 줄씩 적는다.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** 시험이 끝나면 지워지는 임시 폴더. */
export const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "direct-"));
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));

/** 미끼 토큰 — 하네스의 로그인 파일에만 있어야 하고, 출력 · 오류 · env · 명령줄에는 없어야 한다. */
export const DECOY = {
  claude: "sk-ant-oat01-DECOYaccessDECOYaccess", claudeRefresh: "sk-ant-ort01-DECOYrefresh",
  gpt: "eyJDECOY.gptaccess.DECOY", gptId: "eyJDECOY.gptid.DECOY", gptRefresh: "rt_DECOYgptrefresh", gptKey: "sk-DECOYkey",
};

// ── 가짜 하네스 — 한 파일이 이름(claude · codex)으로 갈린다. 무엇을 할지는 FAKE(JSON) · 본 것은 FAKE_LOG 에 적는다. ──
const FAKE_JS = String.raw`#!/usr/bin/env node
const fs = require("fs"), path = require("path"), cp = require("child_process");
const codex = path.basename(process.argv[1]) === "codex";
const log = (o) => fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify(o) + "\n");
const rd = (f) => { try { return fs.readFileSync(path.join(process.env.HOME, f), "utf8"); } catch { return null; } };
//  @@TOKEN = 로그인 파일에서 읽은 토큰 — 시험이 env 에 토큰을 적지 않고도 하네스가 되비추게 한다.
const F = JSON.parse((process.env.FAKE || "{}").replace(/@@TOKEN/g, () => JSON.parse(rd(".claude/.credentials.json")).claudeAiOauth.accessToken));
let kid = null;
if (F.kid) kid = cp.spawn("sleep", ["300"], { stdio: "ignore" }).pid;
log({ start: process.pid, kid, argv: process.argv.slice(2), env: process.env, cwd: process.cwd(), login: rd(codex ? ".codex/auth.json" : ".claude/.credentials.json") });
if (F.stubborn) { process.on("SIGTERM", () => {}); setInterval(() => {}, 1000); }
if (F.stderr) process.stderr.write(F.stderr);
if (F.mute) process.stdin.resume();
if (F.exitNow) process.exitCode = 1, process.stdin.destroy();
const say = (o) => process.stdout.write(JSON.stringify(o) + "\n");
let n = 0, status = 0, asked = 0, lateId = null;
const held = [], waiting = new Map();
const result = (r) => (r && r.raw !== undefined ? r.raw : r && r.err ? { content: [{ type: "text", text: r.err }], isError: true } : codex ? { content: [{ type: "text", text: "Action completed." }], structuredContent: r, isError: false } : { content: [{ type: "text", text: JSON.stringify(r) }] });
const answer = (id, r) => { const o = r && r.fail ? (codex ? { jsonrpc: "2.0", id, error: { code: r.code || -32000, message: r.fail } } : { type: "control_response", response: { subtype: "error", request_id: id, error: r.fail } })
  : codex ? { jsonrpc: "2.0", id, result: result(r) } : { type: "control_response", response: { subtype: "success", request_id: id, response: result(r) } }; return o; };
function call(id, tool, args) {
  n++; log({ call: tool, args });
  const list = F.tools && F.tools[tool.replace(/^mcp__claude_ai_\w+?__/, "").replace(/^(gmail|slack)\./, "")];
  const r = Array.isArray(list) ? list[Math.min(list.length, (waiting.get(tool) || 0) + 1) - 1] : list;
  waiting.set(tool, (waiting.get(tool) || 0) + 1);
  if (F.dieAt === n) process.exit(3);
  if (F.silentAt === n) { if (F.lateOnNext) lateId = id; return; }
  if (lateId !== null) { say(answer(lateId, { late: true })); lateId = null; }
  if (F.reverse) { held.push([id, args]); if (held.length === F.reverse) for (const [i, a] of held.reverse()) say(answer(i, { echo: a.q })); return; }
  if (F.ask) { const q = "q" + (++asked); waiting.set(q, () => say(answer(id, { ok: 1 })));
    if (codex) { say({ jsonrpc: "2.0", id: q, method: asked === 1 ? "mcpServer/elicitation/request" : "item/commandExecution/requestApproval", params: {} }); }
    else say({ type: "control_request", request_id: q, request: { subtype: asked === 1 ? "elicitation" : "can_use_tool" } });
    return; }
  if (F.big && (F.bigAt == null || F.bigAt === n)) { const b = Buffer.from(JSON.stringify(answer(id, { text: "한".repeat(F.big) })) + "\n"); let i = 0; const next = () => { if (i >= b.length) return; process.stdout.write(b.subarray(i, i += 65521), next); }; next(); return; }
  say(answer(id, r === undefined ? { ok: 1 } : r));
}
let buf = "";
process.stdin.on("end", () => { if (!F.stubborn) process.exit(0); });
if (!F.exitNow && !F.mute) process.stdin.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); on(m); } });
function on(m) {
  if (codex) {
    if (!m.method) { log({ answered: m }); const w = waiting.get(m.id); if (w) { waiting.delete(m.id); w(); } return; }
    const ok = (result) => say({ jsonrpc: "2.0", id: m.id, result });
    if (m.method === "initialize") { say({ jsonrpc: "2.0", method: "some/notification", params: {} }); return ok({}); }
    if (m.method === "account/read") return ok({ account: F.account === undefined ? { type: "chatgpt", email: "me@example.com" } : F.account });
    if (m.method === "thread/start") return ok({ thread: { id: "th-1" } });
    if (m.method === "app/installed") return ok({ apps: F.apps || [{ id: "connector_2128aebfecb84f64a069897515042a44", runtimeName: "Gmail", enabled: true, callable: true }] });
    if (m.method === "mcpServerStatus/list") return ok({ data: [{ name: "codex_apps", tools: Object.fromEntries((F.listed || ["get_profile", "search_emails", "read_email", "send_email!"]).map((x) => [(x.includes(".") ? "" : "gmail.") + x.replace("!", ""),
      { annotations: { readOnlyHint: !x.endsWith("!") }, ...(x.startsWith("no_meta") ? {} : { _meta: { connector_id: (F.owners || {})[x.split(".")[0]] || (x.startsWith("other.") ? "connector_other" : "connector_2128aebfecb84f64a069897515042a44"), connector_name: "Gmail" } }) }])) }] });
    if (m.method === "mcpServer/tool/call") { log({ thread: m.params.threadId, server: m.params.server }); return call(m.id, m.params.tool, m.params.arguments); }
    return;
  }
  if (m.type === "control_response") { log({ answered: m }); const w = waiting.get(m.response.request_id); if (w) { waiting.delete(m.response.request_id); w(); } return; }
  if (m.type !== "control_request") { log({ user: m }); return; }
  const id = m.request_id, r = m.request;
  if (r.subtype === "initialize") { say({ type: "system", subtype: "init" }); process.stdout.write("not json\n"); return say({ type: "control_response", response: { subtype: "success", request_id: id, response: { account: {} } } }); }
  if (r.subtype === "mcp_status") { const s = (F.status || [[]])[Math.min(status++, (F.status || [[]]).length - 1)];
    return say({ type: "control_response", response: { subtype: "success", request_id: id, response: { mcpServers: s.map(([name, st, tools]) => ({ name, status: st, tools: (tools || []).map((x) => ({ name: x.replace("!", ""), annotations: x.endsWith("!") ? {} : { readOnly: true } })) })) } } }); }
  if (r.subtype === "mcp_call") { log({ nfm: r.result_not_for_model }); return call(id, r.tool, r.arguments); }
}
`;
/** 가짜 실행 파일이 있는 폴더 — claude · codex. */
export const bins = path.join(tmp, "bin");
fs.mkdirSync(bins);
for (const n of ["claude", "codex"]) fs.writeFileSync(path.join(bins, n), FAKE_JS.replace("#!/usr/bin/env node", `#!${process.execPath}`), { mode: 0o755 });

export const readLog = (f: string): Array<Record<string, any>> => (fs.existsSync(f) ? fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
export const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
export const goneSoon = async (pid: number): Promise<boolean> => { for (let i = 0; i < 40; i++) { if (!alive(pid)) return true; await new Promise((ok) => setTimeout(ok, 50)); } return false; };
export type Kind = "claude" | "codex";
export const KINDS: Kind[] = ["claude", "codex"];
