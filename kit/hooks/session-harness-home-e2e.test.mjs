// 같은 사용자 홈에서 일반 대화 → 빈 선택 → 원래 대화. 로컬 모의 응답만 쓴다.
// 설치된 실행 파일이 없는 개발 PC에서는 해당 하네스의 실행 시험만 건너뛴다.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { sandboxEnv, WIN } from "../testlib/os-sandbox.mjs";

const exec = promisify(execFile);
const sync = fileURLToPath(new URL("./sync-harness-assets.mjs", import.meta.url));
const name = "scope-paired";
const asset = { id: name, kind: "skill", description: "test paired", body: "run paired", content_hash: "1", frontmatter: {}, paired_hook_id: "scope-check" };
const write = (file, data) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, data);
};
const personal = "---\nname: scope-personal\ndescription: test personal\n---\nrun personal";
const mock = (req, res, current) => {
  req.resume();
  if (req.url.startsWith("/v1/messages")) {
    // 한 번만 답한다. 실제 API 키나 외부 응답을 쓰지 않는다.
    const send = (type, extra) => res.write("event: " + type + "\ndata: " + JSON.stringify({ type, ...extra }) + "\n\n");
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    send("message_start", { message: { id: "mock", type: "message", role: "assistant", content: [], model: "claude-sonnet-4-6", usage: { input_tokens: 50, output_tokens: 1 } } });
    send("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
    send("content_block_delta", { index: 0, delta: { type: "text_delta", text: "OK" } });
    send("content_block_stop", { index: 0 });
    send("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } });
    send("message_stop", {});
    res.end();
    return;
  }
  const body = req.url.startsWith("/api/ui/org/runner/assets") ? { assets: [current] }
    : req.url.startsWith("/api/ui/me/workspaces") ? { mode: "single", workspaces: [], current: "primary" } : {};
  res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(body));
};

async function codexState(env, cwd) {
  const { CodexAppServer, stdioTransport } = await import("../../dist/terminal/harness-io/codex-app-server.js");
  const transport = stdioTransport({ env, cwd });
  const { onClose } = transport;
  const closed = new Promise(resolve => { transport.onClose = cb => onClose(why => { cb(why); resolve(); }); });
  const server = new CodexAppServer({ transport });
  try {
    const init = await server.initialize();
    assert.equal(init.codexHome, env.CODEX_HOME);
    const result = await server.request("skills/list", { cwds: [cwd], forceReload: true });
    const { data } = await server.request("hooks/list", {});
    assert.deepEqual(data.flatMap(d => d.hooks.map(h => h.trustStatus)), ["trusted"]);
    return result.data[0].skills.filter(s => s.name.startsWith("scope-")).map(s => s.name).sort();
  } finally { server.close(); await closed; }
}

async function claudeState(env, cwd, home, plugin = []) {
  const marker = join(home, "hook");
  write(marker, "");
  const { stdout } = await exec("claude", ["-p", "--verbose", "--output-format", "stream-json",
    "--model", "claude-sonnet-4-6", "--no-session-persistence", ...plugin, "test"], { cwd, env, timeout: 70_000 });
  const rows = stdout.trim().split("\n").map(line => JSON.parse(line));
  assert.equal(rows.find(r => r.type === "result")?.is_error, false);
  assert.ok(readFileSync(marker, "utf8").includes("start"));
  return rows.find(r => r.subtype === "init").skills.filter(s => s.includes("scope-")).sort();
}

for (const harness of ["claude", "codex"]) {
  test(harness + " · 설치된 웍스 스킬은 대화별로 가리고 개인 스킬과 훅을 유지한다", { skip: WIN }, async t => {
    // 윈도우의 키트 시험은 게이트웨이를 빌드하지 않는다. 실행 시험 안에서만 빌드한 모듈을 읽는다.
    const { sessionHarnessHome, prepareSessionHome, sessionHomeEnv } = await import("../../dist/terminal/session-harness-home.js");
    const { appPluginArgs, materializePreparedAppAssets } = await import("../../dist/apps/session-assets.js");
    const tmp = realpathSync(mkdtempSync(join(tmpdir(), "lively-session-home-")));
    t.after(() => rmSync(tmp, { recursive: true, force: true }));
    const home = join(tmp, "home"), source = join(home, "." + harness), cwd = join(tmp, "workspace");
    mkdirSync(cwd);
    mkdirSync(source, { recursive: true });
    const offline = "http://127.0.0.1:9";
    const env = {
      ...sandboxEnv({ home, tmp }), PATH: process.env.PATH, LANG: "C.UTF-8", TERM: "dumb",
      LIVELY_HOME: home, LIVELY_HOST_EFFECTS_TEST_MODE: "sandbox", LIVELY_SESSION_ID: "box-owner-0a0a0a0a", LIVELY_TOKEN: "offline",
      HTTP_PROXY: offline, HTTPS_PROXY: offline, ALL_PROXY: offline, NO_PROXY: "127.0.0.1,localhost",
      DISABLE_TELEMETRY: "1", DISABLE_AUTOUPDATER: "1", DISABLE_ERROR_REPORTING: "1",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
    };
    try { await exec(harness, ["--version"], { env, cwd, timeout: 30_000 }); }
    catch (e) { if (e.code === "ENOENT") return t.skip("실행 파일 없음"); throw e; }
    let current = asset;
    const server = createServer((req, res) => mock(req, res, current)).listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());
    env.LIVELY_GATEWAY_URL = "http://127.0.0.1:" + server.address().port;
    write(join(home, ".lively", "gateway-url"), env.LIVELY_GATEWAY_URL);
    write(join(source, "skills", "scope-personal", "SKILL.md"), personal);
    if (harness === "claude") {
      env.ANTHROPIC_BASE_URL = env.LIVELY_GATEWAY_URL;
      env.ANTHROPIC_API_KEY = "offline";
      write(join(home, ".claude.json"), '{"hasCompletedOnboarding":true}');
      write(join(source, "settings.json"), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: 'echo start >> "$HOME/hook"' }] }] } }));
    } else {
      const { ensureCodexHooksTrusted } = await import("../../dist/terminal/codex-hook-trust-apply.js");
      env.CODEX_HOME = source;
      const configFile = join(source, "config.toml");
      // 설치기가 관리하는 블록만 신뢰해야 한다. 같은 명령도 밖에서 직접 쓴 것은 대상이 아니다.
      write(configFile, 'cli_auth_credentials_store = "file"\n'
        + '# >>> lively-managed (auto-generated by workflow-std/adapters/codex — do not edit) >>>\n'
        + '[[hooks.UserPromptSubmit]]\n[[hooks.UserPromptSubmit.hooks]]\ntype = "command"\n'
        + 'command = "node ' + home + '/.lively/hooks/none.mjs"\n# <<< lively-managed <<<\n');
      const io = { read: async file => existsSync(file) ? readFileSync(file, "utf8") : null, write: async (file, value) => write(file, value) };
      const sh = async command => (await exec("sh", ["-c", command], { env, cwd })).stdout;
      assert.equal(await ensureCodexHooksTrusted({ io, configFile, codexHome: source, sh }), true);
    }

    // 실제 키트의 일반 설치 경로가 만든 파일과 같은 홈을 새 판과 동시에 쓴다.
    await exec(process.execPath, [sync, "--harness", harness, "--preload"], { cwd, env });
    const old = join(source, "skills", name, "SKILL.md");
    const contents = readFileSync(old, "utf8");
    const view = sessionHarnessHome({ home, harness, scope: { fileKinds: ["skill"], activeHookIds: [] } });
    const clear = await prepareSessionHome(view, null);
    const isolated = { ...env, LIVELY_SESSION_ID: "box-owner-0b0b0b0b", LIVELY_SESSION_ASSET_FILE: "1" };
    for (const pair of sessionHomeEnv(view)) isolated[pair.split("=")[0]] = pair.slice(pair.indexOf("=") + 1);
    await exec(process.execPath, [sync, "--harness", harness, "--preload"], { cwd, env: isolated });
    const state = harness === "claude" ? claudeState : codexState;
    assert.deepEqual(await state(env, cwd, home), [name, "scope-personal"]);
    assert.deepEqual(await state(isolated, cwd, home), ["scope-personal"]);
    if (harness === "claude") {
      const app = join(tmp, "app");
      await materializePreparedAppAssets(app, [
        { path: "plugin/.claude-plugin/plugin.json", body: '{"name":"sample"}' },
        { path: "plugin/skills/scope-new/SKILL.md", body: personal.replace("scope-personal", "scope-new") },
      ]);
      assert.deepEqual(await state(isolated, cwd, home, appPluginArgs("claude", app)), ["sample:scope-new", "scope-personal"]);
    }
    assert.equal(readFileSync(old, "utf8"), contents);
    const activeHookIds = ["scope-check"];
    const optional = sessionHarnessHome({ home, harness, scope: { activeHookIds, requiredHooks: [], requiredEvents: [] } });
    const clearOptional = await prepareSessionHome(optional, null);
    assert.ok(!existsSync(join(optional.dir, "skills", name, "SKILL.md")));
    await clearOptional();
    const selected = () => sessionHarnessHome({ home, harness, scope: {
      activeHookIds, requiredHooks: ["scope-check"], requiredEvents: ["PreToolUse"], requiredByEvent: { PreToolUse: ["scope-check"] },
    } });
    const kept = selected(), release = await prepareSessionHome(kept, null);
    // 같은 사용자의 일반 대화가 다른 짝훅을 요구하는 새 판을 받은 뒤에도 먼저 연 대화는 그대로다.
    current = { ...asset, paired_hook_id: "changed", content_hash: "2", body: "changed immediately after launch" };
    await exec(process.execPath, [sync, "--harness", harness, "--preload"], { cwd, env });
    const later = selected(), releaseLater = await prepareSessionHome(later, null);
    assert.match(readFileSync(old, "utf8"), /changed immediately after launch/);
    const at = dir => join(dir, "skills", name, "SKILL.md");
    assert.equal(readFileSync(at(kept.dir), "utf8"), contents);
    assert.ok(!existsSync(at(view.dir)));
    assert.ok(!existsSync(at(later.dir)));
    await release();
    await releaseLater();
    await clear();
    assert.match(readFileSync(old, "utf8"), /changed immediately after launch/);
    assert.ok(!existsSync(view.dir));
  });
}
