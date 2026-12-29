// 위탁이 에이전트의 실행으로 처음부터 끝까지 돈다 — 진짜 저장소 · 스케줄러 · 노드 프로그램 · 판 프로그램 · 콜백 라우트로(#6830).
//    npm run build && ITEMS_DATABASE_URL=… node src/agent-runtime/delegated-e2e.pg-test.mjs   (실제 Postgres 필요 — run-tests --pg 가 자동 수집)
//  가짜는 셋뿐이다: AI 하네스(claude · codex) · tmux(판을 새 프로세스 묶음으로 띄우고 닫는다) · 저장소의 원격. 갈래마다의 판정은 delegated-live.pg-test 와 work-pane.test 가 본다 — 여기서는 이음매를 본다.
//  이게 틀리면: 배포한 뒤에야 노드 프로그램과 게이트웨이의 말이 맞지 않는 것을 안다.
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "../../scripts/test-apps-root.mjs";
import { flowTest, J, until } from "../messenger/test-world.mjs";

const D = new URL("../../dist", import.meta.url).href.replace(/\/$/, ""), BUNDLE = fileURLToPath(new URL("../../dist/node-agent/agent.mjs", import.meta.url));
if (!fs.existsSync(BUNDLE)) { console.error("노드 번들이 없다 — npm run build:node-agent"); process.exit(1); }
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "deleg-e2e-"))), at = (...p) => path.join(TMP, ...p), read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8") : "");
for (const d of ["bin", "panes", "here/home", "here/shared", "mini/home", "mini/shared", "sock"]) fs.mkdirSync(at(d), { recursive: true });
const script = (file, body) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, body, { mode: 0o755 }); };

// ── 가짜 tmux 와 하네스 ──
const { TMUX_PIN, tmuxPinBin } = await import(`${D}/terminal/mux-pin.js`);
fs.writeFileSync(at("tmux.cjs"), `
const fs = require("fs"), cp = require("child_process"), a = process.argv.slice(2), i = a.findIndex((x) => x === "new-session" || x === "kill-session"), of = (k) => a[a.indexOf(k, i) + 1], file = (id) => ${J(at("panes"))} + "/" + id;
if (a[0] === "-V") { console.log("tmux ${TMUX_PIN.version}"); process.exit(0); }
if (i < 0) { console.error("no server running"); process.exit(a.includes("set-option") ? 0 : 1); }
if (a[i] === "new-session") {
  const env = { ...process.env }; let k = i + 1;
  for (; k < a.length && a[k].startsWith("-"); k++) { if (a[k] === "-e") { const kv = a[++k]; env[kv.slice(0, kv.indexOf("="))] = kv.slice(kv.indexOf("=") + 1); } else if (a[k] !== "-d") k++; }
  const p = cp.spawn(a[k], a.slice(k + 1), { cwd: of("-c"), env, detached: true, stdio: ["ignore", "ignore", fs.openSync(${J(at("panes.err"))}, "a")] }); p.unref();
  fs.writeFileSync(file(of("-s")), String(p.pid)); process.exit(0);
}
if (!fs.existsSync(file(of("-t")))) { console.error("can't find session: " + of("-t")); process.exit(1); }
try { process.kill(-Number(fs.readFileSync(file(of("-t")), "utf8")), "SIGHUP"); } catch {}
fs.rmSync(file(of("-t")));
`);
const TMUX = `#!/bin/sh\nexec "${process.execPath}" "${at("tmux.cjs")}" "$@"\n`; script(at("bin", "tmux"), TMUX); script(tmuxPinBin(at("mini", "home")), TMUX);
//  하네스 — 무엇으로 불렸는지 적고 지시대로 끝난다. codex 는 제 로그인의 계정을 말한다. 한도가 찬 계정이면 아무것도 하지 않고 그렇게 말한다.
fs.writeFileSync(at("harness.cjs"), `
const fs = require("fs"), path = require("path"), codex = process.argv[2] === "codex"; let said = "";
process.stdin.on("data", (d) => { said += d; }).on("end", () => {
  let who = null; if (codex) try { who = JSON.parse(fs.readFileSync(path.join(process.env.CODEX_HOME || path.join(process.env.HOME, ".codex"), "auth.json"), "utf8")).tokens.account_id; } catch {}
  fs.appendFileSync(${J(at("harness.log"))}, JSON.stringify({ codex, argv: process.argv.slice(3), cwd: process.cwd(), said, who, pid: process.pid, session: process.env.LIVELY_SESSION_ID, home: process.env.HOME, env: Object.keys(process.env), token: process.env.CLAUDE_CODE_OAUTH_TOKEN || process.env.CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR ? 1 : 0 }) + "\\n");
  if (said.includes("오래")) { console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "0197aaaa-0000-7000-8000-000000000001" })); return setInterval(() => {}, 1000); }
  if (codex && who === "acct-full") { const message = "You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at Dec 27th, 2099 2:26 PM."; for (const e of [{ type: "thread.started", thread_id: "0197bbbb-0000-7000-8000-000000000002" }, { type: "turn.started" }, { type: "error", message }, { type: "turn.failed", error: { message } }]) console.log(JSON.stringify(e)); process.exit(1); }
  if (codex) console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "끝 " + who } }));
  else console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "했습니다" }));
  process.exit(said.includes("실패") ? 3 : 0);
});`);
for (const h of ["claude", "codex"]) script(at("bin", h), `#!/bin/sh\ncase "$1" in -p|exec) exec "${process.execPath}" "${at("harness.cjs")}" ${h} "$@";; esac\necho 9.9.9\n`);
for (const p of ["here", "mini"]) { fs.writeFileSync(at(p, "home", ".profile"), `PATH="${at("bin")}:$PATH"\n`); fs.mkdirSync(at(p, "home", ".codex")); }
const jwt = (o) => `x.${Buffer.from(J(o)).toString("base64url")}.y`, chatgpt = (a) => J({ auth_mode: "chatgpt", tokens: { account_id: a, id_token: jwt({ "https://api.openai.com/auth": { chatgpt_account_id: a } }), access_token: jwt({ exp: Math.floor(Date.now() / 1000) + 9 * 86400, a }), refresh_token: `rt-${a}` } });
const OWN = chatgpt("acct-full"); fs.writeFileSync(at("mini", "home", ".codex", "auth.json"), OWN);

// ── 게이트웨이 — 주소를 먼저 정하고 모듈을 부른다 ──
const server = http.createServer(); await new Promise((ok) => server.listen(0, "127.0.0.1", ok)); const PORT = server.address().port, GW = `http://127.0.0.1:${PORT}`;
//  고정 진입점(LIVELY_AGENT_JOBS_PORT)에 아무도 없는 설치다 — 중앙 컴퓨터의 판은 게이트웨이가 듣는 포트로 보고해야 한다.
const nobody = await new Promise((ok) => { const s = http.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => ok(port)); }); });
Object.assign(process.env, {
  PUBLIC_URL: GW, PORT: String(PORT), LIVELY_AGENT_JOBS_PORT: String(nobody), LIVELY_DELEGATE_AGENT_RUNS: "1", LIVELY_CENTRAL_TASK_CAP: "1", LIVELY_MEMBER_TASK_CAP: "4", LIVELY_TASK_SANDBOX: "off", LIVELY_MULTIPROFILE: "0",
  LIVELY_PROFILES_ROOT: at("profiles"), TERMINAL_ROOT_SHARED: at("here", "shared"), HOME: at("here", "home"), PATH: `${at("bin")}:${process.env.PATH}`, TMUX_BIN: at("bin", "tmux"), TMUX_TMPDIR: at("sock"), SHELL: "/bin/true",
});
for (const k of ["LIVELY_GATEWAY_URL", "LIVELY_SESSION_ID", "CODEX_HOME", "LIVELY_NODE_ID"]) delete process.env[k];
let agent = null; process.on("exit", () => { agent?.kill("SIGKILL"); for (const f of fs.readdirSync(at("panes"))) try { process.kill(-Number(read(at("panes", f))), "SIGKILL"); } catch { /* 이미 끝났다 */ } fs.rmSync(TMP, { recursive: true, force: true }); });
const startAgent = (token) => { agent = spawn(process.execPath, [BUNDLE], { stdio: ["ignore", fs.openSync(at("agent.log"), "a"), fs.openSync(at("agent.log"), "a")], env: { PATH: `${at("bin")}:${path.dirname(process.execPath)}:/usr/bin:/bin`, HOME: at("mini", "home"), SHELL: "/bin/true", TMUX_TMPDIR: at("sock"), TERMINAL_ROOT_SHARED: at("mini", "shared"), LIVELY_GATEWAY_URL: GW, LIVELY_NODE_TOKEN: token, LIVELY_NODE_ID: "mini" } }); };

await flowTest("delege2e", ({ chk, T1, withTenant }) => withTenant(T1, async () => {
  const mod = (p) => import(`${D}/${p}`);
  const { itemsPool } = await mod("db/client.js"), tasks = await mod("node/task-store.js"), sched = await mod("node/task-scheduler.js"), nodes = await mod("node/store.js"), { setupNodeUpgrade, nodeOnline } = await mod("node/registry.js"), manage = await mod("ai-accounts/manage.js");
  const { upsertMember } = await mod("org/store/members.js"), { setMemberSecret, memberOwner } = await mod("org/credentials/member-secret-store.js"), { delegateCapabilities } = await mod("capabilities/delegate.js"), svc = await mod("agent-jobs/service.js"), { liveAgentJobDeps } = await mod("agent-jobs/live.js");
  const express = (await import("express")).default, app = express(); { const { currentTenant } = await mod("org/tenant-context.js"); (await mod("terminal/catalog.js")).installTenantSlugResolver(() => currentTenant()?.slug ?? null); }
  //  매니지드의 중계가 하는 일 — 어느 워크스페이스의 말인지 붙인다. 판은 제 워크스페이스를 스스로 밝힌다.
  server.on("upgrade", (q) => Object.assign(q.headers, { "x-lvly-tenant": T1.slug, "x-lvly-tenant-id": T1.id, "x-lvly-tenant-auth": "relay-shared-secret" }));
  app.use((q, r, next) => (q.headers["x-lively-workspace"] === T1.slug ? withTenant(T1, next) : r.status(421).end())); app.use(express.json({ limit: "4mb" })); (await mod("agent-jobs/routes.js")).registerAgentJobRoutes(app); server.on("request", app); setupNodeUpgrade(server); sched.armTaskDoneHook();
  const rows = async (s, p = []) => (await itemsPool.query(s, p)).rows, task = async (id) => (await rows(`SELECT * FROM org_task WHERE id=$1`, [id]))[0], runOf = async (t) => (await rows(`SELECT r.state, r.ended_at, (SELECT json_agg(s ORDER BY s.n) FROM org_agent_run_segment s WHERE s.run_id=r.id) AS segs FROM org_agent_run r WHERE r.id=$1`, [t.agent_run]))[0];
  const call = (name, input) => delegateCapabilities.find((x) => x.name === name).handler(input, { userId: "sang", scopes: ["items", "context"] }, {});
  const seen = (word) => read(at("harness.log")).split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.said.includes(word)), alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } }, pane = (id) => fs.existsSync(at("panes", id));
  const give = async (prompt, o = {}) => { const r = await call("delegate_run", { prompt, harness: "claude", node: "mini", queue: true, wait: false, ...o }); return task(r.task.id); };
  const done = async (t, ms = 60_000) => { for (const end = Date.now() + ms; Date.now() < end;) { const x = await task(t.id); if (!["queued", "running"].includes(x.status)) return x; await sched.tickTasksAllTenants(); await new Promise((ok) => setTimeout(ok, 200)); } return task(t.id); };
  const say = (x) => ({ x, agent: read(at("agent.log")).slice(-1500), panes: read(at("panes.err")).slice(-800) });

  await itemsPool.query(`INSERT INTO org_runtime_config(id) VALUES (1) ON CONFLICT DO NOTHING`);
  await upsertMember({ id: "sang", display_name: "sang", state: "active", identities: [{ system: "lvly_account", external_id: "delege2e-sang" }], scopes: ["items", "context", "memory", "admin", "runtime"] }, "pgt");
  const { token } = await nodes.createNode({ id: "mini", owner: "sang", shared: true }); startAgent(token);
  chk("G0 ★ 진짜 노드 프로그램이 붙어 새 연산을 알린다", await until(async () => nodeOnline("mini") && !!(await nodes.getNode("mini"))?.agent_caps?.includes("runWork"), 60_000), say(await nodes.getNode("mini"))); if (!nodeOnline("mini")) return;

  // ── 연결한 컴퓨터에서 ──
  // 새 웍스와 이전 웍스를 각각 끝까지 실행한다. 원래 신원·장소와 원문 비교는 그대로 둔다.
  {
    const t=await give("주간 결산 부탁해"),x=await done(t),run=await runOf(x),hs=seen("주간 결산 부탁해");
    const {defaultGuide}=await mod("agent-runtime/guidance.js"),guide=defaultGuide(true);
    const expected="## 공통 안내\n"+guide.common+"\n\n## 이번 실행 안내\n"+guide.purposes.delegate+"\n\n주간 결산 부탁해";
    chk("G0a 새 웍스의 위탁은 공통 안내와 위탁 문구 한 벌 뒤에 원문을 그대로 넣는다",
      x.status==="done" && x.node_id==="mini" && x.attempt===1 && run.segs.length===1 &&
      run.segs[0].identity.memberId==="sang" && hs.length===1 && hs[0].said===expected &&
      hs[0].session===x.session_id && hs[0].cwd.startsWith(at("mini","shared")) && hs[0].home===at("mini","home"),say({x,run,hs}));
  }
  await itemsPool.query("UPDATE org_runtime_config SET use_run_guide=false WHERE id=1");
  { const t = await give("보고서 써 줘"), x = await done(t), run = await runOf(x), [h] = seen("보고서"), log = await call("delegate_logs", { id: Number(t.id) });
    chk("G1 ★ 접수부터 결과까지 — 그 컴퓨터의 제 자리에서 제 신원으로 돈다", x.status === "done" && x.node_id === "mini" && x.attempt === 1 && x.result.summary === "했습니다" && x.result.exit === 0 && run.state === "done" && run.segs.length === 1 && h.cwd.startsWith(at("mini", "shared")) && h.session === x.session_id && h.home === at("mini", "home") && h.said === "보고서 써 줘", say({ x, run, h }));
    chk("G1' 작업의 비밀은 하네스의 환경에 없다", h.env.length > 5 && !h.env.some((k) => /^(LVLY_JOB_(?!MARK$)|LV_|LIVELY_NODE_TOKEN|ITEMS_DATABASE|CONNECTOR_SECRET)/.test(k)), h.env);
    chk("G1'' ★ 진행 기록을 그 컴퓨터에서 읽는다", log.done === true && log.exit === 0 && log.chunk.includes("했습니다") && log.attempt === 1, log);
    chk("G1‴ 잘 끝난 판은 조금 뒤 닫힌다", await until(async () => !pane(x.session_id) && (await rows(`SELECT reaped FROM org_agent_job WHERE session_id=$1`, [x.session_id]))[0].reaped, 30_000)); }
  await itemsPool.query("UPDATE org_runtime_config SET use_run_guide=true WHERE id=1");
  { const t = await give("실패 해 줘"), x = await done(t); await until(async () => (await rows(`SELECT reaped FROM org_agent_job WHERE session_id=$1`, [x.session_id]))[0].reaped, 30_000);
    chk("G2 ★ 실패한 위탁의 세션은 남는다", x.status === "failed" && x.error === "exit=3" && x.result.exit === 3 && pane(x.session_id), say(x)); }
  { const t = await give("오래 걸리는 일"); await until(() => seen("오래").length === 1, 30_000); const [h] = seen("오래"); await call("delegate_cancel", { id: Number(t.id) }); const dead = await until(() => !alive(h.pid), 30_000); await until(async () => !!(await runOf(t)).ended_at, 30_000);
    chk("G3 ★ 취소하면 그 컴퓨터에서 도는 하네스가 멈추고 실행이 닫힌다", dead && (await task(t.id)).status === "canceled" && (await runOf(t)).state === "cancelled", say(await runOf(t))); }

  // ── 한도가 찬 계정 → 다음 계정 ──
  await setMemberSecret(memberOwner("sang"), "codex_auth_json", "", { secret: chatgpt("acct-next"), meta: {} }, "pgt"); await manage.shareAccount("sang", "login:openai:sang");
  { const t = await give("정리 해 줘", { harness: "codex" }), x = await done(t), run = await runOf(x), hs = seen("정리");
    chk("G4 ★ 그 컴퓨터의 로그인이 한도에 닿으면 같은 컴퓨터에서 워크스페이스의 다음 계정으로 끝낸다", x.status === "done" && x.result.summary === "끝 acct-next" && x.node_id === "mini" && x.attempt === 2 && x.result.account_moves?.length === 1 && run.segs.length === 2 && run.segs[1].account?.account?.id === "sang" && J(hs.map((h) => h.who)) === J(["acct-full", "acct-next"]), say({ x, run, hs }));
    const left = execFileSync("grep", ["-rl", "acct-next", at("mini")], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).split("\n").filter((f) => f && !f.endsWith("stream.jsonl")); chk("G4' ★ 빌린 로그인은 그 컴퓨터에 남지 않는다. 그 컴퓨터의 로그인은 그대로다", left.length === 0 && read(at("mini", "home", ".codex", "auth.json")) === OWN, left); }

  // ── 노드 프로그램이 죽어도 ──
  { const t = await give("오래 버티는 일"); await until(() => seen("버티는").length === 1, 30_000); const [h] = seen("버티는"); agent.kill("SIGKILL"); await until(() => !nodeOnline("mini"), 20_000); await new Promise((ok) => setTimeout(ok, 6_000));
    const mid = await task(t.id); process.kill(h.pid, "SIGTERM"); const x = await done(t);
    chk("G5 ★ 노드 프로그램이 멈춰도 판은 스스로 알려 끝까지 간다", mid.status === "running" && mid.attempt === 1 && x.status === "failed" && x.attempt === 1 && x.result.exit !== null, say({ mid, x }));
    startAgent(token); chk("G5' 다시 붙으면 남은 판을 걷는다", await until(async () => { await svc.sweepAgentJobs(await liveAgentJobDeps()); return nodeOnline("mini") && !(await rows(`SELECT 1 FROM org_agent_job WHERE NOT reaped`)).length; }, 60_000), await rows(`SELECT id, status, reaped, session_id FROM org_agent_job WHERE NOT reaped`)); }

  // ── 게이트웨이의 컴퓨터에서(셀프호스팅) ──
  { const t = await give("여기서 해 줘", { node: "central" }), x = await done(t), [h] = seen("여기서");
    chk("G6 ★ 게이트웨이의 컴퓨터에서도 같은 길로 돈다", x.status === "done" && x.node_id === "central" && x.result.summary === "했습니다" && h.cwd.startsWith(at("here", "shared")) && (await runOf(x)).state === "done", say({ x, h }));
    const bad = await give("저장소 일", { node: "central", repo: "없는저장소" }).catch((e) => ({ thrown: e.message })), y = bad.thrown ? bad : await done(bad); chk("G7 저장소를 준비하지 못하면 까닭과 함께 끝난다 — 하네스는 뜨지 않는다", (y.thrown || y.status === "failed") && seen("저장소 일").length === 0, y); }
  chk("★ 기록에 비밀이 없다", !/rt-acct|x\.[\w-]{40,}\.y/.test(read(at("agent.log")) + read(at("panes.err")) + J(await rows(`SELECT to_jsonb(t) AS t FROM org_task t`)) + J(await rows(`SELECT to_jsonb(j) AS j FROM org_agent_job j`))));
  server.closeAllConnections();
}));
