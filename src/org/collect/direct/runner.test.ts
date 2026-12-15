// 통로 · 일감 · 출력 · 묶은 프로그램(#5999) — **진짜 프로세스 대역**(가짜 claude · 가짜 codex)을 띄워 본다. 실제 하네스 · 실제 로그인은 쓰지 않는다.
//  토큰은 미끼 글자다 — 출력 · 오류 · env · 명령줄 어디에도 없어야 하고, 하네스의 로그인 파일에만 있어야 한다.
//
//  엣지 표
//   ── H 통로(두 하네스 모두) ──
//   H1 답이 거꾸로 와도 제 물음의 답을 받는다      H2 하네스가 묻는 요청에 한 번씩 거절로 답한다(답해야 그 호출이 끝난다)      H3 도중에 죽음 → 기다리던 호출이 전부 harness-gone
//   H4 응답 없음 → 그 호출만 timeout · 늦게 온 답은 다음 호출의 답이 되지 않는다      H5 2MB 답이 한글 가운데서 잘린 조각으로 와도 글자 그대로      H6 실행 파일 없음
//   H7 닫으면 하네스와 그 자식이 남지 않는다 · TERM 을 무시해도 · 두 번 닫아도      H8 모르는 모양의 답 → channel-changed
//   ── A 앱 ──
//   A1 Claude — 붙는 중이면 기다린다 · 상한까지 안 붙으면 pending · 목록에 없으면 missing · 다시 로그인      A2 Codex — id 로 맞춘다(이름이 Gmail 인 다른 앱은 아니다) · 못 부르는 앱      A3 로그인 없음 · API 키 로그인
//   ── R 오류 → 사유(표) · 결과 꼴 ── R1 · R2 · R3 가리기
//   ── J 일감 · 로그인 · 출력 ──
//   J1 일감 왕복 · 경계(시간 상한) · 거절(모르는 앱 · 빈 단위 · 메일함 없음 · 깨진 글)      J2 로그인 — 갱신 토큰은 적지 않는다 · 감싼 꼴 · 만료(정확히 지금 = 만료) · 없음      J3 출력 읽기 — 남의 줄 · 깨진 줄 · 잘린 끝 · 수가 다름 · 빈 출력
//   ── M 묶은 프로그램(dist/collect-runner.mjs) ──
//   M1 Claude 끝까지 — 출력 → 저장 단계의 셈 · 토큰 없음 · 임시 홈 없음 · 프로세스 없음      M2 ChatGPT 끝까지      M3 하네스가 도중에 죽음 → 요약은 나온다 · 앞의 원문은 남는다
//   M4 일감 · 로그인 없음 → 하네스를 띄우지 않는다      M5 SIGTERM → canceled 요약 · 남는 것 없음      M6 하네스가 토큰을 되비춰도 출력에 없다      M7 연결 안 된 앱 → 호출 0건 · 사유
//   (판의 시간 상한은 read-order.test E7 · E8 이 가짜 시계로 본다)
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gmailQuery, harvestUnits, type CollectPlan, type PlannedUnit } from "../collect-plan.js";
import { readChatgptCaptures } from "../chatgpt-parse.js";
import { readCapture } from "../connector-parse.js";
import { ClaudeChannel } from "./channel-claude.js";
import { CodexChannel } from "./channel-codex.js";
import { callResultOf, ChannelError, classifyError, hookResponse, maskError, type HarnessChannel } from "./channel.js";
import { harnessEnv } from "./channel-proc.js";
import { captureLine, directJob, readDirectJob, readDirectOutput, summaryLine, type SummaryLine } from "./job.js";
import { loginFileOf } from "./login.js";

let pass = 0;
const t = async (name: string, fn: () => unknown): Promise<void> => { await fn(); pass++; console.log(`ok  ${name}`); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "direct-"));
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));

const TOKEN = "sk-ant-oat01-DECOYaccessDECOYaccess", REFRESH = "sk-ant-ort01-DECOYrefresh", GPT = "eyJDECOY.gptaccess.DECOY", GPTID = "eyJDECOY.gptid.DECOY", GPTREF = "rt_DECOYgptrefresh";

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
if (F.exitNow) process.exitCode = 1, process.stdin.destroy();
const say = (o) => process.stdout.write(JSON.stringify(o) + "\n");
let n = 0, status = 0, asked = 0;
const held = [], waiting = new Map();
const result = (r) => (r && r.raw !== undefined ? r.raw : r && r.err ? { content: [{ type: "text", text: r.err }], isError: true } : codex ? { content: [{ type: "text", text: "Action completed." }], structuredContent: r, isError: false } : { content: [{ type: "text", text: JSON.stringify(r) }] });
const answer = (id, r) => { const o = r && r.fail ? (codex ? { jsonrpc: "2.0", id, error: { code: r.code || -32000, message: r.fail } } : { type: "control_response", response: { subtype: "error", request_id: id, error: r.fail } })
  : codex ? { jsonrpc: "2.0", id, result: result(r) } : { type: "control_response", response: { subtype: "success", request_id: id, response: result(r) } }; return o; };
function call(id, tool, args) {
  n++; log({ call: tool, args });
  const list = F.tools && F.tools[tool.replace(/^mcp__claude_ai_\w+?__/, "").replace(/^gmail\./, "")];
  const r = Array.isArray(list) ? list[Math.min(list.length, (waiting.get(tool) || 0) + 1) - 1] : list;
  waiting.set(tool, (waiting.get(tool) || 0) + 1);
  if (F.dieAt === n) process.exit(3);
  if (F.silentAt === n) { if (F.lateMs) setTimeout(() => say(answer(id, { late: true })), F.lateMs); return; }
  if (F.reverse) { held.push([id, args]); if (held.length === F.reverse) for (const [i, a] of held.reverse()) say(answer(i, { echo: a.q })); return; }
  if (F.ask) { const q = "q" + (++asked); waiting.set(q, () => say(answer(id, { ok: 1 })));
    if (codex) { say({ jsonrpc: "2.0", id: q, method: asked === 1 ? "mcpServer/elicitation/request" : "item/commandExecution/requestApproval", params: {} }); }
    else say({ type: "control_request", request_id: q, request: { subtype: asked === 1 ? "elicitation" : "can_use_tool" } });
    return; }
  if (F.big) { const b = Buffer.from(JSON.stringify(answer(id, { text: "한".repeat(F.big) })) + "\n"); let i = 0; const next = () => { if (i >= b.length) return; process.stdout.write(b.subarray(i, i += 65521), next); }; next(); return; }
  say(answer(id, r === undefined ? { ok: 1 } : r));
}
let buf = "";
process.stdin.on("end", () => { if (!F.stubborn) process.exit(0); });
if (!F.exitNow) process.stdin.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); on(m); } });
function on(m) {
  if (codex) {
    if (!m.method) { log({ answered: m }); const w = waiting.get(m.id); if (w) { waiting.delete(m.id); w(); } return; }
    const ok = (result) => say({ jsonrpc: "2.0", id: m.id, result });
    if (m.method === "initialize") { say({ jsonrpc: "2.0", method: "some/notification", params: {} }); return ok({}); }
    if (m.method === "account/read") return ok({ account: F.account === undefined ? { type: "chatgpt", email: "me@example.com" } : F.account });
    if (m.method === "thread/start") return ok({ thread: { id: "th-1" } });
    if (m.method === "app/installed") return ok({ apps: F.apps || [{ id: "connector_2128aebfecb84f64a069897515042a44", runtimeName: "Gmail", enabled: true, callable: true }] });
    if (m.method === "mcpServerStatus/list") return ok({ data: [{ name: "codex_apps", tools: Object.fromEntries((F.listed || ["get_profile", "search_emails", "read_email", "send_email!"]).map((x) => ["gmail." + x.replace("!", ""), { annotations: { readOnlyHint: !x.endsWith("!") } }])) }] });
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
const bins = path.join(tmp, "bin");
fs.mkdirSync(bins);
for (const n of ["claude", "codex"]) fs.writeFileSync(path.join(bins, n), FAKE_JS.replace("#!/usr/bin/env node", `#!${process.execPath}`), { mode: 0o755 });

let seq = 0;
const readLog = (f: string): Array<Record<string, any>> => (fs.existsSync(f) ? fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
const goneSoon = async (pid: number): Promise<boolean> => { for (let i = 0; i < 40; i++) { if (!alive(pid)) return true; await new Promise((ok) => setTimeout(ok, 50)); } return false; };
type Kind = "claude" | "codex";
const KINDS: Kind[] = ["claude", "codex"];
/** 통로 하나를 가짜 하네스로 열어 쓰고 닫는다. */
async function withChannel<T>(kind: Kind, fake: Record<string, unknown>, fn: (ch: HarnessChannel, log: () => Array<Record<string, any>>) => Promise<T>, o: { appsWaitMs?: number } = {}): Promise<T> {
  const home = path.join(tmp, `h${++seq}`), logFile = path.join(tmp, `log${seq}`);
  fs.mkdirSync(home);
  process.env.FAKE = JSON.stringify(fake);
  process.env.FAKE_LOG = logFile;
  const ch = new (kind === "claude" ? ClaudeChannel : CodexChannel)({ bin: path.join(bins, kind), home, cwd: home, secrets: [TOKEN], openMs: 15_000, ...o });
  try { return await fn(ch, () => readLog(logFile)); } finally { await ch.close(); }
}
const codeOf = async (p: Promise<unknown>): Promise<string> => { try { await p; return "ok"; } catch (e) { return e instanceof ChannelError ? e.code : String(e); } };
const call = (ch: HarnessChannel, args: Record<string, unknown> = {}, ms = 15_000) => ch.call("gmail", "x", args, ms);

// ═══ H ═══
await t("H1 거꾸로 온 답도 제 물음에 간다 · 다른 줄(알림 · JSON 이 아닌 줄)은 건너뛴다", async () => {
  for (const k of KINDS) await withChannel(k, { reverse: 3 }, async (ch, log) => {
    await ch.open();
    const r = await Promise.all(["가", "나", "다"].map((q) => call(ch, { q })));
    assert.deepEqual(r.map((x) => JSON.parse(x.ok ? (typeof x.response === "string" ? x.response : (x.response as Array<{ text: string }>)[0].text) : "null").echo), ["가", "나", "다"], k);
    assert.equal(log().filter((l) => l.call).length, 3, "배선 — 가짜 하네스에 세 번 닿았다");
    assert.equal(log().find((l) => l.user), undefined, "사용자 말을 보내지 않는다(모델이 돌지 않는다)");
    if (k === "claude") assert.ok(log().filter((l) => "nfm" in l).every((l) => l.nfm === true), "큰 결과를 줄이지 말라는 표시");
    else assert.ok(log().some((l) => l.thread === "th-1" && l.server === "codex_apps"));
  });
});
await t("H2 하네스가 묻는 요청마다 한 번 거절로 답한다 — 답을 받은 하네스가 그 호출을 끝낸다", async () => {
  for (const k of KINDS) await withChannel(k, { ask: true }, async (ch, log) => {
    await ch.open();
    assert.deepEqual([(await call(ch)).ok, (await call(ch)).ok], [true, true], k);
    const a = log().filter((l) => l.answered).map((l) => l.answered);
    assert.equal(a.length, 2);
    if (k === "claude") assert.deepEqual(a.map((x) => [x.response.request_id, x.response.response?.action ?? x.response.subtype]), [["q1", "decline"], ["q2", "error"]]);
    else assert.deepEqual(a.map((x) => [x.id, x.result?.action ?? x.error.message]), [["q1", "decline"], ["q2", "declined"]]);
  });
});
await t("H3 도중에 죽으면 기다리던 호출도 그 뒤 호출도 곧바로 harness-gone", async () => {
  for (const k of KINDS) await withChannel(k, { dieAt: 2, silentAt: 1 }, async (ch) => {
    await ch.open();
    const r = await Promise.all([call(ch), call(ch)]);
    assert.deepEqual([...r, await call(ch)].map((x) => (x.ok ? "ok" : x.code)), ["harness-gone", "harness-gone", "harness-gone"], k);
  });
});
await t("H4 응답이 없으면 그 호출만 timeout · 늦게 온 답이 다음 호출의 답이 되지 않는다", async () => {
  for (const k of KINDS) await withChannel(k, { silentAt: 1, lateMs: 150 }, async (ch) => {
    await ch.open();
    const a = await call(ch, {}, 60);
    await new Promise((ok) => setTimeout(ok, 250));
    const b = await call(ch);
    assert.deepEqual([a.ok ? "ok" : a.code, b.ok && JSON.stringify(b.response).includes("late")], ["timeout", false], k);
  });
});
await t("H5 큰 답(한글 70만 자 · 2MB)이 글자 가운데서 잘린 조각으로 와도 그대로다", async () => {
  for (const k of KINDS) await withChannel(k, { big: 700_000 }, async (ch) => {
    await ch.open();
    const r = await call(ch);
    const s = r.ok ? (typeof r.response === "string" ? r.response : (r.response as Array<{ text: string }>)[0].text) : "";
    assert.equal(JSON.parse(s).text === "한".repeat(700_000), true, k);
  });
});
await t("H6 실행 파일이 없으면 harness-missing · 뜨자마자 죽으면 harness-gone · 로그인하라며 죽으면 login", async () => {
  for (const C of [ClaudeChannel, CodexChannel]) {
    const ch = new C({ bin: path.join(bins, "없음"), home: tmp, cwd: tmp, secrets: [] });
    assert.equal(await codeOf(ch.open()), "harness-missing");
    await ch.close();
    const dead = new C({ bin: "/usr/bin/false", home: tmp, cwd: tmp, secrets: [] });
    assert.equal(await codeOf(dead.open()), "harness-gone");
    await dead.close();
  }
  for (const k of KINDS) assert.equal(await withChannel(k, { exitNow: true, stderr: "Not logged in · Please run /login" }, (ch) => codeOf(ch.open())), "login", k);
});
await t("H7 닫으면 하네스도 그 자식도 남지 않는다 — TERM 을 무시하는 하네스도 · 두 번 닫아도", async () => {
  for (const k of KINDS) for (const stubborn of [false, true]) {
    const s = await withChannel(k, { kid: true, stubborn }, async (ch, log) => { await ch.open(); return log()[0]; });
    assert.ok(s.start > 0 && s.kid > 0, "배선 — 프로세스 둘이 떴다");
    assert.deepEqual([await goneSoon(s.start), await goneSoon(s.kid)], [true, true], `${k} stubborn=${stubborn}`);
  }
  await withChannel("claude", {}, async (ch) => { await ch.open(); await ch.close(); await ch.close(); });
});
await t("H8 모르는 모양의 답 → channel-changed · Codex 의 «그런 메서드 없음» 도 같다", async () => {
  for (const k of KINDS) await withChannel(k, { tools: { x: [{ raw: { answer: 1 } }, { raw: null }] } }, async (ch) => {
    await ch.open();
    for (let i = 0; i < 2; i++) { const r = await call(ch); assert.equal(r.ok ? "ok" : r.code, "channel-changed", k); }
  });
  await withChannel("codex", { tools: { x: { fail: "Method not found", code: -32601 } } }, async (ch) => { await ch.open(); const r = await call(ch); assert.equal(r.ok ? "ok" : r.code, "channel-changed"); });
});

// ═══ A ═══
const appsOf = async (kind: Kind, fake: Record<string, unknown>, want: string[], o = {}) => withChannel(kind, fake, async (ch) => { await ch.open(); return Object.fromEntries([...await ch.apps(want)].map(([k, v]) => [k, [v.status, [...v.readTools], [...v.tools]]])); }, o);
await t("A1 Claude 커넥터 — 붙는 중이면 기다린다 · 읽기 표시가 있는 도구만 · 상한까지 안 붙으면 pending · 목록에 없으면 missing", async () => {
  const S = "claude.ai Slack";
  assert.deepEqual(await appsOf("claude", { status: [[], [[S, "pending"]], [[S, "connected", ["slack_read_channel", "slack_send_message!"]]]] }, ["slack"]), { slack: ["connected", ["slack_read_channel"], ["slack_read_channel", "slack_send_message"]] });
  assert.deepEqual((await appsOf("claude", { status: [[[S, "pending"]]] }, ["slack"], { appsWaitMs: 700 })).slack[0], "pending");
  const r = await appsOf("claude", { status: [[["claude.ai Notion", "needs-auth"], ["Slack", "connected"], ["claude.ai Gmail", "disabled"]]] }, ["slack", "notion", "gmail"]);
  assert.deepEqual([r.slack[0], r.notion[0], r.gmail[0]], ["missing", "needs-auth", "failed"], "이름이 같은 다른 MCP 서버(Slack)는 커넥터가 아니다");
});
await t("A2 ChatGPT 앱 — id 로 맞춘다 · 못 부르는 앱은 failed · 다른 앱의 도구는 세지 않는다", async () => {
  assert.deepEqual(await appsOf("codex", {}, ["gmail"]), { gmail: ["connected", ["get_profile", "search_emails", "read_email"], ["get_profile", "search_emails", "read_email", "send_email"]] });
  assert.equal((await appsOf("codex", { apps: [{ id: "asdk_app_fake", runtimeName: "Gmail", callable: true }, { id: "constructor", callable: true }, { id: "asdk_app_69a1d78e929881919bba0dbda1f6436d", runtimeName: "Gmail", callable: true }] }, ["gmail"])).gmail[0], "missing", "모르는 id · 슬랙의 id");
  assert.equal((await appsOf("codex", { apps: [{ id: "connector_2128aebfecb84f64a069897515042a44", enabled: true, callable: false }] }, ["gmail"])).gmail[0], "failed");
});
await t("A3 ChatGPT — 로그인이 없거나 ChatGPT 계정 로그인이 아니면 login", async () => {
  for (const account of [null, { type: "apiKey" }]) assert.equal(await withChannel("codex", { account }, (ch) => codeOf(ch.open())), "login");
});

// ═══ R ═══
await t("R1 오류 글 → 사유", () => {
  for (const [text, code] of [
    ["Invalid API key · Please run /login", "login"], ["OAuth token has been revoked", "login"], ["Your access token could not be refreshed because your refresh token was already used", "login"],
    ["execution_failed: ratelimited", "quota"], ["HTTP status: 429. Retryable: yes", "quota"], ["Too Many Requests", "quota"],
    ["MCP server \"claude.ai Slack\" requires authentication — send mcp_authenticate and retry mcp_call", "app-auth"], ["execution_failed: invalid_auth", "app-auth"], ["HTTP status: 401", "app-auth"],
    ["Unknown tool: gmail.read_email", "tool-missing"], ["Tool mcp__x__y not found", "tool-missing"], ["MCP error -32602: Invalid arguments for tool", "bad-args"], ["request timed out", "timeout"],
    ["Gmail API request failed. HTTP status: 404. Retryable: no.", "other"], ["execution_failed: thread_not_found", "other"], ["", "other"], ["주문 4290 건", "other"],
  ] as const) assert.equal(classifyError(text), code, text);
});
await t("R2 결과 → 종전 훅의 꼴 — 글이 JSON 이면 글 · 아니면 구조 · 둘 다 아니면 글 그대로 · 글 여러 조각 · 그림 조각은 뺀다 · 모양이 다르면 실패", () => {
  const txt = (...x: string[]) => x.map((text) => ({ type: "text", text }));
  assert.deepEqual(hookResponse({ content: txt('{"a":1}'), structuredContent: { b: 2 } }), txt('{"a":1}'));
  assert.equal(hookResponse({ content: txt("Action completed."), structuredContent: { b: 2 } }), '{"b":2}');
  assert.equal(hookResponse({ content: [], structuredContent: {} }), "{}");
  assert.deepEqual(hookResponse({ content: txt("Error: x") }), txt("Error: x"));
  assert.deepEqual(hookResponse({ content: [...txt("가"), { type: "image", data: "…" }, ...txt("나")] }), txt("가\n나"));
  assert.deepEqual(hookResponse({ content: '{"a":1}' }), txt('{"a":1}'));
  for (const bad of [undefined, null, "글", [], {}, { content: 3 }]) { const r = callResultOf(bad, []); assert.equal(r.ok ? "ok" : r.code, "channel-changed", JSON.stringify(bad)); }
  const e = callResultOf({ content: [], structuredContent: { error: "HTTP status: 429" }, isError: true }, []);
  assert.equal(e.ok ? "ok" : e.code, "quota", "글 없이 구조로만 온 오류");
});
await t("R3 오류 글 가리기 — 빌린 토큰 · 토큰 모양 · 메일 주소 · 길이", () => {
  const s = maskError(`boom ${TOKEN} ${GPT} my-odd-secret kim@example.com ${"a".repeat(41)} thread_not_found 1787193938.792269`, ["my-odd-secret"]);
  for (const bad of [TOKEN, GPT, "my-odd-secret", "kim@", "a".repeat(41)]) assert.ok(!s.includes(bad), bad);
  assert.match(s, /thread_not_found 1787193938\.792269/, "판정에 쓰는 글은 남는다");
  assert.equal(maskError("가 ".repeat(900)).length, 500);
});
await t("R4 물려주는 환경 — 토큰 · 다른 로그인을 가리키는 값은 없고 나머지는 그대로", () => {
  const e = harnessEnv("/h", { PATH: "/bin", HTTPS_PROXY: "http://p", CLAUDE_CODE_OAUTH_TOKEN: "x", CLAUDE_CONFIG_DIR: "x", CLAUDECODE: "1", ANTHROPIC_API_KEY: "x", OPENAI_API_KEY: "x", CODEX_HOME: "x", LIVELY_SESSION_ID: "x", GH_TOKEN: "x", CREDENTIALS_DIRECTORY: "/c", HOME: "/원래" });
  assert.deepEqual(e, { PATH: "/bin", HTTPS_PROXY: "http://p", HOME: "/h", LIVELY_OFF: "1", LIVELY_HOOKS_OFF: "1" });
});

// ═══ J ═══
const BOX = "me@example.com", CH = "C0AAAAAAA1", MID = "18f0a1b2c3d4e5f6";
const SLACK: PlannedUnit = { id: 1, app: "slack", instance: "T0", ref: CH, kind: "channel", connector: "Slack", since: "1787000000.000000", until: "1787604800.000000" };
const GMAIL: PlannedUnit = { id: 2, app: "gmail", instance: "default", ref: BOX, kind: "mailbox", connector: "Gmail", since: "1790900000", until: "1790986400" };
const planOf = (units: PlannedUnit[], provider?: "chatgpt"): CollectPlan => ({ mode: "collect", units, planned_at: 1792144800, ...(provider ? { provider } : {}) });
await t("J1 일감 — 만들어 읽으면 같다 · 시간 상한의 경계 · 읽을 수 없는 일감은 만들 때도 읽을 때도 거절", () => {
  const j = directJob({ plan: planOf([GMAIL], "chatgpt"), mailbox: " Me@Example.com ", timeoutSec: 900 });
  assert.deepEqual(readDirectJob(JSON.stringify(j)), j);
  assert.deepEqual([j.mailbox, j.timeoutSec], [BOX, 900]);
  const sec = (timeoutSec?: number | null) => directJob({ plan: planOf([SLACK]), timeoutSec }).timeoutSec;
  assert.deepEqual([sec(), sec(null), sec(0), sec(NaN), sec(29), sec(30), sec(3600), sec(3601)], [600, 600, 600, 600, 30, 30, 3600, 3600]);
  for (const [label, plan, mailbox] of [["메일함 없음", planOf([GMAIL]), null], ["메일함이 주소가 아님", planOf([GMAIL]), "나"], ["빈 단위", planOf([]), BOX], ["ChatGPT 슬랙", planOf([SLACK], "chatgpt"), BOX], ["모르는 앱", { mode: "listing", app: "jira" }, BOX],
    ["앱 없음", { mode: "listing" }, BOX], ["모르는 제공자", { ...planOf([SLACK]), provider: "gemini" }, BOX], ["단위 주소가 이상함", planOf([{ ...SLACK, ref: "x y" }]), BOX], ["점검 판", { mode: "probe" }, BOX]] as Array<[string, CollectPlan, string | null]>) {
    assert.throws(() => directJob({ plan, mailbox }), label);
    assert.throws(() => readDirectJob(JSON.stringify({ v: 1, plan, mailbox, timeoutSec: 60 })), label);
  }
  for (const bad of ["", "{", "null", "[]", "{}", JSON.stringify({ ...j, v: 2 })]) assert.throws(() => readDirectJob(bad), bad);
});
const CLAUDE_LOGIN = { accessToken: TOKEN, refreshToken: REFRESH, expiresAt: 4102444800000, scopes: ["user:inference"], subscriptionType: "max", rateLimitTier: "x" };
const GPT_LOGIN = { auth_mode: "chatgpt", OPENAI_API_KEY: "sk-DECOYkey", tokens: { id_token: GPTID, access_token: GPT, refresh_token: GPTREF, account_id: "acc" }, last_refresh: "2020-01-01T00:00:00Z" };
await t("J2 로그인 파일 — 갱신 토큰 · API 키는 안 적는다 · 감싼 꼴도 속만도 · 만료는 정확히 지금부터 · 토큰이 없으면 null", () => {
  const now = Date.parse("2026-12-15T00:00:00Z");
  const a = loginFileOf("claude", { claudeAiOauth: CLAUDE_LOGIN }, now)!;
  assert.deepEqual(a, loginFileOf("claude", CLAUDE_LOGIN, now));
  assert.deepEqual([a.path, JSON.parse(a.text).claudeAiOauth.accessToken, a.text.includes(REFRESH), a.expired], [".claude/.credentials.json", TOKEN, false, false]);
  assert.deepEqual([now - 1, now, now + 1].map((expiresAt) => loginFileOf("claude", { accessToken: "x", expiresAt }, now)!.expired), [true, true, false]);
  const g = loginFileOf("chatgpt", GPT_LOGIN, now)!;
  assert.deepEqual([g.path, JSON.parse(g.text)], [".codex/auth.json", { auth_mode: "chatgpt", OPENAI_API_KEY: null, tokens: { id_token: GPTID, access_token: GPT, refresh_token: "", account_id: "acc" }, last_refresh: "2026-12-15T00:00:00.000Z" }]);
  for (const bad of [null, [], "x", {}, { claudeAiOauth: {} }, { tokens: { access_token: "x" } }, { accessToken: "" }]) for (const p of ["claude", "chatgpt"] as const) assert.equal(loginFileOf(p, bad, now), null, JSON.stringify(bad));
  assert.equal(loginFileOf("chatgpt", CLAUDE_LOGIN, now), null, "다른 제공자의 로그인");
});
await t("J3 출력 읽기 — 남의 줄 · 깨진 줄은 건너뛴다 · 요약이 없거나 수가 다르면 잘린 것", () => {
  const cap = (n: number) => captureLine({ tool_name: `t${n}`, tool_input: {}, tool_response: `줄\n바꿈 ${n}` });
  const sum = (captures: number) => summaryLine({ provider: "claude", done: true, code: null, apps: [], calls: 2, retried: 0, failed: 0, failures: {}, captures, ms: 1 });
  const end = '{"type":"lvly_task_end","code":0}';
  const ok = readDirectOutput(["경고: 남의 줄", cap(1), '{"type":"other","kind":"capture"}', cap(2), sum(2), end].join("\n"));
  assert.deepEqual([ok.files.map((f) => f.tool_name), ok.summary?.done, ok.truncated], [["t1", "t2"], true, false]);
  assert.ok(!cap(1).includes("\n"), "한 줄이다");
  const cut = readDirectOutput([cap(1), cap(2).slice(0, 30)].join("\n"));
  assert.deepEqual([cut.files.length, cut.summary, cut.truncated], [1, null, true]);
  assert.equal(readDirectOutput([cap(1), cap(2).slice(0, 40), sum(2), end].join("\n")).truncated, true, "가운데 줄이 깨졌다");
  assert.deepEqual(readDirectOutput(""), { files: [], summary: null, truncated: true });
  assert.equal(readDirectOutput(sum(0)).truncated, false, "원문 0건으로 끝까지 간 판");
});

// ═══ M ═══ 묶은 프로그램을 node 로
const BUNDLE = fileURLToPath(new URL("../../../collect-runner.mjs", import.meta.url));
async function runBundle(o: { job?: unknown; login?: unknown; kind: Kind; fake: Record<string, unknown>; killAfterCall?: number }) {
  const dir = path.join(tmp, `run${++seq}`), work = path.join(dir, "work"), creds = path.join(dir, "creds"), log = path.join(dir, "log");
  for (const d of [dir, work, creds]) fs.mkdirSync(d);
  fs.copyFileSync(BUNDLE, path.join(dir, "run.mjs"));
  if (o.job !== undefined) fs.writeFileSync(path.join(dir, "job.json"), JSON.stringify(o.job));
  if (o.login !== undefined) fs.writeFileSync(path.join(creds, "login"), JSON.stringify(o.login));
  const c = spawn(process.execPath, [path.join(dir, "run.mjs")], { cwd: work, stdio: ["ignore", "pipe", "pipe"], env: {
    PATH: process.env.PATH, HOME: "/nonexistent", CREDENTIALS_DIRECTORY: creds, LVLY_HARNESS_BIN: path.join(bins, o.kind), FAKE: JSON.stringify(o.fake), FAKE_LOG: log, CLAUDE_CODE_OAUTH_TOKEN: TOKEN, OPENAI_API_KEY: GPT } });
  let out = "", err = "";
  c.stdout.setEncoding("utf8").on("data", (d) => { out += d; });
  c.stderr.setEncoding("utf8").on("data", (d) => { err += d; });
  if (o.killAfterCall) void (async () => { while (readLog(log).filter((l) => l.call).length < o.killAfterCall!) await new Promise((ok) => setTimeout(ok, 30)); c.kill("SIGTERM"); })();
  const code = await new Promise<number | null>((ok) => c.on("close", ok));
  const L = readLog(log);
  for (const s of [TOKEN, REFRESH, GPT, GPTID, GPTREF, "sk-DECOYkey"]) assert.ok(!out.includes(s) && !err.includes(s), `토큰이 출력에 있다: ${s.slice(0, 12)}`);
  assert.deepEqual(fs.readdirSync(work), [], "임시 홈이 남지 않는다");
  for (const s of L.filter((l) => l.start)) {
    assert.equal(await goneSoon(s.start), true, "하네스가 남지 않는다");
    for (const x of [TOKEN, REFRESH, GPT, GPTID, GPTREF]) assert.ok(!JSON.stringify([s.argv, s.env]).includes(x), "토큰이 env · 명령줄에 있다");
  }
  return { out, err, code, log: L, start: L.find((l) => l.start), calls: L.filter((l) => l.call), read: readDirectOutput(`${out}{"type":"lvly_task_end"}\n`) };
}
const slackPage = { messages: `Channel: #g (${CH})\n\n=== Message from Kim <kim@example.com> (U0AAAAAAA1) at x ===\nMessage TS: 1787193938.792269\n한글 본문\n`, pagination_info: "There are no more messages available.\n" };
const CLAUDE_FAKE = { kid: true, status: [[["claude.ai Slack", "pending"]], [["claude.ai Slack", "connected", ["slack_read_channel", "slack_read_thread"]]]], tools: { slack_read_channel: slackPage } };
const short = (s: SummaryLine | null) => [s?.provider, s?.done, s?.code, s?.calls, s?.captures];
await t("M1 묶은 프로그램 · Claude — 끝까지 가고, 그 출력이 저장 단계의 셈에서 «다 읽음» 이 된다", async () => {
  const r = await runBundle({ kind: "claude", job: directJob({ plan: planOf([SLACK]) }), login: { claudeAiOauth: CLAUDE_LOGIN }, fake: CLAUDE_FAKE });
  assert.deepEqual([r.code, r.err, ...short(r.read.summary), r.read.truncated], [0, "", "claude", true, null, 1, 1, false]);
  assert.deepEqual(r.calls.map((c) => [c.call, c.args]), [["mcp__claude_ai_Slack__slack_read_channel", { channel_id: CH, oldest: SLACK.since, latest: SLACK.until, limit: 100 }]]);
  const h = harvestUnits(r.read.files.map((f) => readCapture(f)!), [SLACK], { plannedAt: 1792144800 }).byUnit.get(1)!;
  assert.deepEqual([h.complete, h.nextCursor, h.items[0].body], [true, { ts: SLACK.until }, "한글 본문"]);
  const oauth = JSON.parse(r.start!.login).claudeAiOauth;
  assert.deepEqual([oauth.accessToken, "refreshToken" in oauth, r.start!.env.HOME.startsWith("/nonexistent")], [TOKEN, false, false], "배선 — 로그인은 임시 홈의 파일로 갔다");
  assert.equal(await goneSoon(r.start!.kid), true, "하네스의 자식도 없다");
});
const gptMail = { id: MID, thread_id: MID, label_ids: [], snippet: "요약", internal_date: "1790989200000", payload: { mime_type: "text/plain", filename: "", headers: [{ name: "Subject", value: "제목" }], body: { content: "메일 본문", attachment_id: null }, parts: null } };
await t("M2 묶은 프로그램 · ChatGPT 지메일 — 주소 · 검색 · 본문 · 다 읽음", async () => {
  const r = await runBundle({ kind: "codex", job: directJob({ plan: planOf([GMAIL], "chatgpt"), mailbox: BOX }), login: GPT_LOGIN, fake: { tools: { get_profile: { email: BOX }, search_emails: { emails: [{ id: MID, thread_id: MID }], next_page_token: null }, read_email: gptMail } } });
  assert.deepEqual([r.code, r.err, ...short(r.read.summary)], [0, "", "chatgpt", true, null, 3, 3]);
  assert.deepEqual(r.calls.map((c) => [c.call, c.args]), [["gmail.get_profile", {}], ["gmail.search_emails", { query: gmailQuery(GMAIL), max_results: 50 }], ["gmail.read_email", { message_id: MID }]]);
  const h = harvestUnits(readChatgptCaptures(r.read.files), [GMAIL], { plannedAt: 1792144800 }).byUnit.get(2)!;
  assert.deepEqual([h.complete, h.items[0].body], [true, "메일 본문"]);
  assert.deepEqual([JSON.parse(r.start!.login).tokens.access_token, JSON.parse(r.start!.login).tokens.refresh_token], [GPT, ""]);
});
await t("M3 하네스가 둘째 호출에서 죽으면 요약에 사유가 남고 앞의 원문은 남는다", async () => {
  const r = await runBundle({ kind: "claude", job: directJob({ plan: planOf([SLACK, { ...SLACK, id: 3, ref: "C0BBBBBBB2" }]) }), login: CLAUDE_LOGIN, fake: { ...CLAUDE_FAKE, dieAt: 2 } });
  assert.deepEqual([r.code, ...short(r.read.summary), r.read.truncated, r.read.files.map((f) => f.failed ?? false)], [0, "claude", false, "harness-gone", 2, 2, false, [false, true]]);
});
await t("M4 일감이 없거나 · 로그인이 없거나 깨졌거나 · 만료됐으면 하네스를 띄우지 않는다", async () => {
  const job = directJob({ plan: planOf([SLACK]) });
  for (const [label, o, code] of [["일감 없음", { login: CLAUDE_LOGIN }, "bad-job"], ["로그인 없음", { job }, "bad-login"], ["로그인이 빔", { job, login: {} }, "bad-login"], ["만료", { job, login: { ...CLAUDE_LOGIN, expiresAt: 1 } }, "login"]] as const) {
    const r = await runBundle({ kind: "claude", fake: CLAUDE_FAKE, ...o });
    assert.deepEqual([r.code, r.read.summary?.code, r.read.summary?.done, r.log.length], [0, code, false, 0], label);
  }
});
await t("M5 SIGTERM — 기다리던 호출을 버리고 canceled 요약을 낸다", async () => {
  const r = await runBundle({ kind: "claude", job: directJob({ plan: planOf([SLACK]) }), login: CLAUDE_LOGIN, fake: { ...CLAUDE_FAKE, silentAt: 1, stubborn: true }, killAfterCall: 1 });
  assert.deepEqual([r.code, ...short(r.read.summary)], [0, "claude", false, "canceled", 1, 0]);
});
await t("M6 하네스가 토큰을 오류 글 · 결과에 되비춰도 출력에는 없다(단언은 runBundle 안)", async () => {
  const r = await runBundle({ kind: "claude", job: directJob({ plan: planOf([SLACK, { ...SLACK, id: 3, ref: "C0BBBBBBB2" }]) }), login: CLAUDE_LOGIN,
    fake: { ...CLAUDE_FAKE, stderr: "@@TOKEN", tools: { slack_read_channel: [{ fail: "boom @@TOKEN kim@example.com" }, { ...slackPage, messages: `${slackPage.messages}@@TOKEN` }] } } });
  assert.deepEqual([r.read.files.length, String(r.read.files[0].error)], [2, "boom <token> <email>"]);
  assert.ok(JSON.stringify(r.read.files[1]).includes("<token>"), "배선 — 결과에 되비친 자리가 있었다");
});
await t("M7 연결이 끊긴 앱은 부르지 않고 사유만 — 판은 끝까지 간 것이다", async () => {
  const r = await runBundle({ kind: "claude", job: directJob({ plan: planOf([SLACK]) }), login: CLAUDE_LOGIN, fake: { ...CLAUDE_FAKE, status: [[["claude.ai Slack", "needs-auth"]]] } });
  assert.deepEqual([...short(r.read.summary), r.read.summary?.apps, r.calls.length], ["claude", true, "app-auth", 0, 0, [{ app: "slack", status: "needs-auth", code: "app-auth" }], 0]);
});
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\ncollect-runner: ${pass} passed`);
