// #7045 설치된 두 실행기의 실제 입력을 확인한다. 임시 홈과 루프백 시험 서버만 쓴다.
// node scripts/os-regression-baseline-harness.mjs [all|claude|codex] [native|file|isolated]
// node scripts/os-regression-baseline-harness.mjs [all|claude|codex] job (빌드한 업무 실행기의 인자와 배정 파일, 격리 실행)
// isolated는 Linux의 파일·프로세스 격리와 파일 자격을 함께 쓴다. 루프백 시험 서버에 접속할 네트워크는 공유한다.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const scratch = mkdtempSync(join(tmpdir(), "lively-session-probe-"));
const runner = fileURLToPath(new URL("../kit/hooks/run-custom.mjs", import.meta.url));
const pending = new Map();
const hits = new Map();
const write = (file, data) => {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, data, { mode: 0o600, flag: "wx" });
};
function sendJSON(res, status, value) {
  res.writeHead(status, { "content-type": "application/json", connection: "close" });
  res.end(JSON.stringify(value));
}
function response(res, claude) {
  res.writeHead(200, { "content-type": "text/event-stream", connection: "close" });
  const send = (type, body) => res.write("event: " + type + "\ndata: " + JSON.stringify({ type, ...body }) + "\n\n");
  if (claude) {
    send("message_start", { message: { id: "msg_1", type: "message", role: "assistant", model: "claude-sonnet-4-5",
      content: [], usage: { input_tokens: 1, output_tokens: 0 } } });
    send("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
    send("content_block_delta", { index: 0, delta: { type: "text_delta", text: "TEST_DONE" } });
    send("content_block_stop", { index: 0 });
    send("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } });
    send("message_stop", {});
  } else {
    const item = { type: "message", id: "msg_1", role: "assistant", status: "completed",
      content: [{ type: "output_text", text: "TEST_DONE", annotations: [] }] };
    send("response.created", { response: { id: "resp_1", object: "response", status: "in_progress", output: [] } });
    send("response.output_item.done", { output_index: 0, item });
    send("response.completed", { response: { id: "resp_1", object: "response", status: "completed", output: [item],
      usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } });
  }
  res.end();
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  if (url.pathname === "/api/ui/org/runner/hooks") {
    const state = pending.get(req.headers["x-lively-session"]);
    const q = url.searchParams;
    if (!state || req.headers.authorization !== "Bearer " + state.token || q.get("harness") !== state.harness
      || q.get("run_id") !== state.scope.runId || q.get("revision") !== state.scope.revision) return sendJSON(res, 403, {});
    const event = q.get("event");
    state.events.add(event);
    const source = "process.stdout.write(" + JSON.stringify(state.marker + event) + ");";
    return sendJSON(res, 200, { scope: { ...state.scope, skills: [state.skill] }, hooks: [{
      id: "probe", event, source_code: source, timeout_sec: 10, content_hash: createHash("sha256").update(source).digest("hex"),
    }] });
  }
  if (req.method === "POST" && ["/v1/responses", "/v1/messages"].includes(url.pathname)) {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const payload = Buffer.concat(chunks).toString();
    for (const [session, state] of pending) if (payload.includes(state.prompt)) {
      hits.set(session, {
        start: payload.includes(state.marker + "SessionStart"),
        prompt: payload.includes(state.marker + "UserPromptSubmit"),
        skill: payload.includes(state.skillFile ?? state.skill),
        peer: [...pending.values()].some(p => p !== state && (payload.includes(p.marker) || payload.includes(p.skill))),
      });
    }
    return response(res, url.pathname === "/v1/messages");
  }
  sendJSON(res, 404, {});
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const local = "http://127.0.0.1:" + server.address().port;
const cwd = join(scratch, "workspace");
mkdirSync(cwd);

const hiddenProbe = join(scratch, "outside");
write(hiddenProbe, "host");
function isolatedCommand(binary, args, env) {
  const own = join(scratch, env.LIVELY_SESSION_ID);
  const kit = dirname(dirname(runner));
  return ["--die-with-parent", "--new-session", "--unshare-user", "--unshare-pid", "--unshare-uts", "--unshare-ipc",
    "--ro-bind", "/usr", "/usr", "--symlink", "usr/bin", "/bin", "--symlink", "usr/lib", "/lib",
    "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp", "--dir", "/etc",
    "--ro-bind", kit, kit, "--bind", cwd, cwd, "--bind", env.HOME, env.HOME, "--ro-bind", own, own,
    "--chdir", cwd, "--", "/bin/sh", "-c",
    'test ! -e "$1" && test -d "$HOME" || exit 97; shift; exec "$@"', "probe", hiddenProbe, binary, ...args];
}
function run(binary, args, env, mode, input) {
  if (mode === "isolated") {
    args = isolatedCommand(binary, args, env);
    binary = "bwrap";
  }
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { cwd, env, timeout: 100_000, stdio: [input ? "pipe" : "ignore", "pipe", "pipe"] });
    let message = "", diagnostic = "";
    child.on("error", reject);
    if (input) {
      child.stdin.on("error", reject);
      child.stdin.end(input);
    }
    child.stdout.on("data", data => { message += data; });
    child.stderr.on("data", data => { diagnostic += data; });
    child.on("close", (status, signal) => resolve({
      status, signal, answered: message.includes("TEST_DONE"),
      hookError: /invalid .*hook|hook.*failed/i.test(diagnostic), configError: /error loading config/i.test(diagnostic),
    }));
  });
}

async function jobArguments(state, plugin, env) {
  env.LIVELY_SESSION_KIND = "job";
  if (state.harness === "codex") {
    const { skillFiles } = await import("../dist/agent-runtime/job-bridge.js");
    const { codexScheduleArgv } = await import("../dist/agent-jobs/runner.js");
    // 코덱스의 첫 요청에는 스킬 이름과 파일 경로가 들어간다. 본문을 여는 도구는 호출하지 않는다.
    state.skillFile = state.skill + "/SKILL.md";
    const files = skillFiles([{ id: state.skill, description: "Assigned " + state.skill, body: "Read the test." }], true);
    for (const file of files) write(join(env.CODEX_HOME, file.path), file.text);
    const [cli, ...args] = codexScheduleArgv("stub-1", null);
    assert.equal(cli, "codex");
    assert.equal(args.at(-1), "-");
    // 업무처럼 표준 입력을 쓰되 시험에서는 읽기만 허용한다.
    const permission = args.indexOf("--dangerously-bypass-approvals-and-sandbox");
    assert.notEqual(permission, -1);
    args.splice(permission, 1, "--sandbox", "read-only");
    return args;
  }
  const { kitOf } = await import("../dist/v6/record/run-kit.js");
  const { claudeJobArgv, PLUGIN_DIR_PLACEHOLDER } = await import("../dist/agent-jobs/runner.js");
  const kit = kitOf(["SessionStart", "UserPromptSubmit"].map(event => ({
    id: "probe-" + event.toLowerCase(), kind: "hook", source: { hook: {
      event, timeout_sec: 10, source_code: "process.stdout.write(" + JSON.stringify(state.marker + event) + ");",
    } },
  })));
  assert.ok(kit.hooks?.SessionStart && kit.hooks?.UserPromptSubmit);
  for (const file of kit.files) write(join(env.CLAUDE_CONFIG_DIR, file.path), file.text);
  env.LVLY_NODE = process.execPath;
  const [cli, ...args] = claudeJobArgv({
    mcp: false, model: "claude-sonnet-4-5", skills: true, computer: { hooks: kit.hooks },
  });
  assert.equal(cli, "claude");
  assert.ok(args.includes(PLUGIN_DIR_PLACEHOLDER));
  // 실제 업무 인자를 쓰되 시험 서버는 도구를 실행하지 않으며 허용할 내장 도구를 스킬 하나로 좁힌다.
  return [...args.map(arg => arg === PLUGIN_DIR_PLACEHOLDER ? plugin : arg),
    "--no-session-persistence", "--tools", "Skill", "--", state.prompt];
}

async function probe(harness, mode, home, first) {
  const claude = harness === "claude";
  const codexJob = !claude && mode === "job";
  const tag = randomUUID().replaceAll("-", "").slice(0, 8);
  const sessionId = "box-probe-" + tag;
  const plugin = join(scratch, sessionId, "plugin");
  const scope = { sessionId, runId: "session:" + sessionId, revision: "r1", requiredEvents: [], requiredHooks: [],
    skillDir: join(plugin, "skills") };
  const state = { harness, scope, token: randomUUID(), events: new Set(), marker: "HOOK_" + tag + "_", skill: "hello-" + tag,
    prompt: "TEST_INPUT_" + tag };
  pending.set(sessionId, state);
  const config = join(home, codexJob ? "job-cfg" : ".codex");
  const commands = Object.fromEntries(["SessionStart", "UserPromptSubmit"].map(event => [event, [{ hooks: [
    { type: "command", command: JSON.stringify(process.execPath) + " " + JSON.stringify(runner) + " " + event + " --harness " + harness },
  ] }]]));
  const settings = JSON.stringify({ hooks: commands });
  write(join(plugin, ".claude-plugin/plugin.json"), JSON.stringify({ name: "lively", version: "1.0.0" }));
  if (!codexJob) write(join(scope.skillDir, state.skill, "SKILL.md"),
    "---\nname: " + state.skill + "\ndescription: Verify " + state.skill + "\n---\nRead the test.\n");
  const env = {
    HOME: home, LIVELY_HOME: home, LIVELY_SESSION_ID: sessionId, LIVELY_GATEWAY_URL: local, LIVELY_SESSION_KIND: "human",
    PATH: [dirname(process.execPath), "/usr/local/bin", "/usr/bin", "/bin"].join(":"), LANG: "C.UTF-8",
    CLAUDE_CONFIG_DIR: join(home, ".claude"), CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    DISABLE_TELEMETRY: "1", DISABLE_AUTOUPDATER: "1", DISABLE_ERROR_REPORTING: "1",
    ANTHROPIC_BASE_URL: local, ANTHROPIC_API_KEY: randomUUID(), CODEX_HOME: config, STUB_API_KEY: randomUUID(),
    HTTP_PROXY: local, HTTPS_PROXY: local, ALL_PROXY: local, NO_PROXY: "127.0.0.1,localhost",
    GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", TERM: "xterm", NO_COLOR: "1",
  };
  if (mode === "file" || mode === "isolated") write(join(home, ".lively/session-tokens", sessionId + ".json"),
    JSON.stringify({ assetScope: scope, hook: state.token }));
  else if (mode === "native") Object.assign(env, { LIVELY_ASSET_SCOPE: JSON.stringify(scope), LIVELY_TOKEN: state.token });
  const hooks = join(home, ".codex", "hooks.json");
  if (!claude && (first || codexJob)) {
    if (codexJob) {
      // 같은 홈에 있는 일반 대화의 스킬과 훅을 업무용 설정에서 읽으면 안 된다.
      const prior = [...pending.values()].find(p => p.harness === "codex" && p !== state);
      assert.ok(prior && hits.get(prior.scope.sessionId)?.skill);
      write(join(home, ".codex/skills", prior.skill, "SKILL.md"),
        readFileSync(join(prior.scope.skillDir, prior.skill, "SKILL.md")));
    } else write(hooks, settings);
    write(join(config, "config.toml"), [
      'model_provider = "stub"', 'model = "stub-1"',
      ...(codexJob ? ['[features]', 'apps = false', 'plugins = false'] : []),
      '[model_providers.stub]', 'name = "Stub"',
      'base_url = "' + local + '/v1"', 'wire_api = "responses"', 'env_key = "STUB_API_KEY"', 'requires_openai_auth = false',
    ].join("\n"));
  }
  const args = mode === "job" ? await jobArguments(state, plugin, env) : claude ? ["-p", "--no-session-persistence", "--setting-sources", "", "--settings", settings,
    "--plugin-dir", plugin, "--model", "claude-sonnet-4-5", "--tools", "Skill", "--", state.prompt]
    : ["exec", "--ephemeral", "--skip-git-repo-check", "--dangerously-bypass-hook-trust", "-s", "read-only", state.prompt];
  const result = await run(harness, args, env, mode === "job" ? "isolated" : mode, codexJob ? state.prompt : undefined);
  if (mode === "job") assert.equal(state.events.size, 0, "업무의 훅은 게이트웨이 요청 없이 실행 폴더에서 가져옵니다.");
  if (!claude) assert.equal(readFileSync(hooks, "utf8"), settings);
  const hit = hits.get(sessionId);
  console.log(JSON.stringify({ harness, mode, ...result, events: [...state.events], ...hit }));
  return result.status === 0 && result.answered && !result.configError && !result.hookError && hit?.skill && !hit.peer
    && hit.start === !codexJob && hit.prompt === !codexJob;
}

try {
  for (const harness of process.argv[2] && process.argv[2] !== "all" ? [process.argv[2]] : ["claude", "codex"]) {
    assert.ok(harness === "claude" || harness === "codex");
    const home = join(scratch, harness);
    mkdirSync(join(home, ".lively"), { recursive: true, mode: 0o700 });
    mkdirSync(join(home, ".claude"), { mode: 0o700 });
    const modes = process.argv[3] ? [process.argv[3]] : ["native", "file"];
    if (harness === "codex" && modes[0] === "job") modes.unshift("isolated");
    for (const mode of modes) {
      assert.ok(["native", "file", "isolated", "job"].includes(mode));
      if (!await probe(harness, mode, home, mode === modes[0])) process.exitCode = 1;
    }
  }
} finally {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
}
