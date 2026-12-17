import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { join, dirname } from "node:path";
import { cpSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { sandboxEnv } from "../testlib/os-sandbox.mjs";
import { workspaceLinks, markSessionOff, writeScopeFile, workspaceRoute, rememberWorkspace, readScopeFile } from "./record-scope.mjs";

test("두 연결의 로그인, 시작 훅, 도구 요청, 해제가 각각의 서버에서만 처리된다", async t => {
  const home = mkdtempSync(join(tmpdir(), "workspace-pair-"));
  const root = join(home, ".lively"), dir = join(home, "work");
  mkdirSync(root); mkdirSync(dir);
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const requests = [];
  const kit = fileURLToPath(new URL("..", import.meta.url));
  const win = process.platform === "win32";
  const shim = join(root, "bin", win ? "lively.cmd" : "lively");
  mkdirSync(dirname(shim));
  if (win) {
    const bootstrap = readFileSync(join(kit, "cli", "bootstrap.ps1"), "utf8");
    const shell = bootstrap.split("$shim = @'")[1].split("'@")[0].trim();
    writeFileSync(shim, shell.replace(/\r?\n/g, "\r\n"));
  } else {
    const bootstrap = readFileSync(join(kit, "cli", "bootstrap.sh"), "utf8");
    const shell = bootstrap.slice(bootstrap.indexOf("#!/bin/sh\n# lively 런처"));
    assert.ok(shell.startsWith("#!/bin/sh"));
    writeFileSync(shim, shell.split('exec "$N" "$LV/lib/lively.mjs" "$@"')[0] + 'exec "$N" "$LV/lib/lively.mjs" "$@"\n', { mode: 0o700 });
  }
  for (const [from, to] of [["cli","lib"], ["hooks","hooks"], ["setup","setup"]])
    cpSync(join(kit, from), join(root, to), { recursive: true, filter: path => !path.endsWith(".test.mjs") });
  let online = true;
  const listen = async name => {
    const server = createServer((req, res) => {
      requests.push({ name, path: req.url, authenticated: req.headers.authorization === "Bearer fake-" + name });
      req.resume();
      res.setHeader("content-type", "application/json");
      if (req.url === "/api/ui/me/profile") return res.end(JSON.stringify({ email: "member@example.test", id: "member" }));
      if (req.url.startsWith("/api/ui/me/local-scope?")) {
        if (!online) { res.statusCode = 403; return res.end("{}"); }
        return res.end(JSON.stringify({ preference: { scope: "work_folders", work_roots: [dir], exclude_roots: [], off_roots: [] } }));
      }
      if (req.url === "/mcp") return res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { tools: [] } }));
      res.end("{}");
    });
    await new Promise((ok, fail) => server.once("error", fail).listen(0, "127.0.0.1", ok));
    t.after(() => { server.closeAllConnections(); server.close(); });
    return "http://127.0.0.1:" + server.address().port;
  };
  const a = await listen("a"), b = await listen("b");
  const run = async (file, args, env = {}, input = "") => {
    const batch = win && file === shim;
    const cmd = batch ? process.env.ComSpec : file === shim ? shim : process.execPath;
    const argv = batch ? ["/d", "/s", "/c", '"' + [shim, ...args].map(x => '"' + x + '"').join(" ") + '"']
      : file === shim ? args : [fileURLToPath(new URL(file, import.meta.url)), ...args];
    const child = spawn(cmd, argv, {
      windowsVerbatimArguments: batch,
      cwd: dir, env: { PATH: process.env.PATH, ...(win ? { SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec } : {}), ...sandboxEnv({ home }), LIVELY_HOME: home, LIVELY_HOST_EFFECTS_TEST_MODE: "sandbox", ...env },
      timeout: 12000, stdio: "pipe",
    });
    let out = "";
    child.stdout.on("data", buf => { out += buf; });
    child.stderr.on("data", buf => { out += buf; });
    if (args[0] === "mcp") {
      child.stdout.once("data", () => child.stdin.end());
      child.stdin.write(input);
    } else child.stdin.end(input);
    const code = await new Promise(resolve => child.on("close", resolve));
    return { code, out };
  };
  const cli = shim;
  writeFileSync(join(root, "token"), "fake-a");
  writeFileSync(join(root, "gateway-url"), a);
  writeFileSync(join(root, "workspace-name"), "개인");
  const original = "LIVELY_GATEWAY_URL=" + a + "\nLIVELY_NODE_ID=test-a\n";
  writeFileSync(join(root, "node-agent.env"), original);
  writeScopeFile(root, { scope: "work_folders", work_roots: [dir] });
  const login = email => run(cli, ["login", "--gateway", b, "--use-env-token"], {
    LIVELY_LINK_ADD: "1", LIVELY_LINK_ACCOUNT: email, LIVELY_LINK_NAME: "팀", LIVELY_TOKEN: "fake-b",
  });
  assert.notEqual((await login("other@example.test")).code, 0);
  assert.equal(workspaceLinks(root), null);
  assert.equal((await login("member@example.test")).code, 0);
  const links = workspaceLinks(root);
  assert.equal(links.length, 2);
  const team = links.find(l => l.gateway === b);
  assert.equal(readFileSync(join(root, "node-agent.env"), "utf8"), original);
  assert.equal(readFileSync(join(root, "gateway-url"), "utf8"), a);
  assert.equal(readFileSync(join(root, "token"), "utf8"), "fake-a");
  assert.equal(readFileSync(join(team.lively, "token"), "utf8"), "fake-b");
  assert.deepEqual(readScopeFile(team.lively).work_roots, [dir]);
  const start = (sid, name = "") => run("./session-preload.mjs", ["--harness", "claude"], {
    LIVELY_WORKSPACE: name, CLAUDE_CODE_SESSION_ID: sid,
  }, JSON.stringify({ session_id: sid, cwd: dir, source: "startup", hook_event_name: "SessionStart" }));
  requests.length = 0;
  // 로컬에는 A만 허용되어 있지만, 서버의 B도 이 폴더를 허용했다.
  writeScopeFile(team.lively, { scope: "work_folders", work_roots: [] });
  const closed = await start("closed");
  assert.match(closed.out, /꺼짐/);
  assert.match(closed.out, /개인/);
  assert.match(closed.out, /팀/);
  assert.deepEqual(requests.map(r => r.name).sort(), ["a", "b"]);
  assert.ok(requests.every(r => r.authenticated && r.path.startsWith("/api/ui/me/local-scope?machine_id=")));
  requests.length = 0;
  markSessionOff("codex-off", team.lively);
  const web = await run("./session-preload.mjs", ["--harness", "codex"], {
    LIVELY_MACHINE_HOME: home, LIVELY_HOME: dirname(team.lively), LIVELY_GATEWAY_URL: b,
    LIVELY_SESSION_ID: "web-team", LIVELY_LINK_KEY: team.id, LIVELY_TOKEN: "fake-b",
  }, JSON.stringify({ session_id: "codex-off", source: "resume", cwd: dir }));
  assert.match(web.out, /꺼짐/);
  assert.equal(requests.length, 0);
  assert.equal((await run(cli, ["on", "--remember", dir, "--json-events"], { LIVELY_TARGET_GATEWAY: b })).code, 0);
  requests.length = 0;
  assert.match((await start("closed")).out, /꺼짐/);
  assert.equal(requests.length, 0);
  assert.match((await start("team-session")).out, /팀/);
  assert.ok(requests.some(r => r.name === "b"));
  assert.ok(requests.every(r => r.name === "b" && r.authenticated));
  requests.length = 0;
  assert.match((await start("personal-session", "개인")).out, /개인/);
  assert.ok(requests.some(r => r.name === "a"));
  assert.ok(requests.every(r => r.name === "a" && r.authenticated));
  rememberWorkspace(root, dir, links.find(l => l.gateway === a).id);
  requests.length = 0;
  const call = sid => run(shim, ["mcp"], { CLAUDE_CODE_SESSION_ID: sid, LIVELY_HOME: dirname(team.lively), LIVELY_MACHINE_HOME: home },
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }) + "\n");
  await call("closed");
  assert.equal(requests.length, 0);
  await call("team-session");
  assert.ok(requests.some(r => r.name === "b" && r.path === "/mcp"));
  assert.ok(requests.every(r => r.name === "b" && r.authenticated));
  assert.equal((await run(cli, ["off", "--session", "team-session"])).code, 0);
  requests.length = 0;
  await call("team-session");
  assert.equal(requests.length, 0);
  assert.equal((await run(cli, ["off", "--remember", dir])).code, 0);
  assert.match((await start("folder-disabled")).out, /꺼짐/);
  assert.equal(requests.length, 0);
  // 프로젝트 실행은 처음 명령을 부른 폴더의 권한과 독립적이다.
  writeFileSync(join(root, "work.mjs"), 'console.log("project-launch", process.env.LIVELY_WORKSPACE, process.argv[2])');
  const project = await run(cli, ["run", "--ws", "팀", "42"]);
  assert.equal(project.code, 0);
  assert.ok(project.out.includes("project-launch " + team.id + " 42"));
  requests.length = 0;
  online = false;
  assert.match((await start("offline", "팀")).out, /꺼짐/);
  assert.ok(requests.every(r => r.name === "b" && r.path.startsWith("/api/ui/me/local-scope")));
  assert.equal((await run(cli, ["logout", "--ws", "팀"])).code, 0);
  assert.equal(existsSync(join(team.lively, "token")), false);
  assert.equal(workspaceRoute({ root, dir, sid: "team-session", env: {} }).inScope, false);
  assert.equal(workspaceRoute({ root, dir, sid: "personal-session", env: {} }).link.gateway, a);
  assert.equal(readFileSync(join(root, "node-agent.env"), "utf8"), original);
});
