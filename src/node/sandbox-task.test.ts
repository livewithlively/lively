// 맥락 잡 샌드박스 실행기 — 코어 쪽 (#4012 T3 L1). 사양 spec-sandbox-core 의 R·A·C·S·M·J·O·P·K 행.
//
//  왜 이렇게 재나: 이 모듈은 root op 에 **무엇을 넘기고**(자격·파일·env) 판이 **어떻게 끝났다고 믿는지**(종료 줄·상태)가
//   전부다. 둘 다 틀리면 조용하다 — 자격이 새거나, 멀쩡한 판을 실패로 닫거나, 죽은 판을 영원히 기다린다.
//  ★ 판 스크립트는 문자열 비교로 끝내지 않고 **실제 sh 로 돌린다**(가짜 curl·가짜 하네스) — 69·70·fd3 반환은 실행해야 보인다.
//  ★ op 는 가짜 유닉스 소켓 서버로 흉내 낸다 — 무엇이 어떤 순서로 도착했는지를 서버 쪽에서 기록한다.
import { strict as assert } from "node:assert";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import {
  schedulingRoute, sandboxAvailable, sandboxCoordsOfDir, sandboxRunScript, sandboxMcpConfig, judgeSandboxTask,
  callTaskOp, spawnSandboxTask, checkSandboxTask, SandboxBusyError, SandboxUnsureError, sandboxEnd, sandboxOutput, sandboxTaskDir, sandboxTaskLive, sandboxTaskUp, SANDBOX_EXIT_GATEWAY, SANDBOX_EXIT_NOCRED,
  type SandboxSpawnDeps, type TaskOpReply,
} from "./sandbox-task.js";
import { workedIn } from "../ai-accounts/delegate.js";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "sbx-core-"));
const GW = "https://acme.app.lvly.io";

// ── R: 경로 ─────────────────────────────────────────────────────────────────
assert.deepEqual(schedulingRoute(false, true), { central: "tmux", remotes: true }, "R1 op 없음 · 맥락");
assert.deepEqual(schedulingRoute(false, false), { central: "tmux", remotes: true }, "R1 op 없음 · 그 밖");
assert.deepEqual(schedulingRoute(true, true), { central: "sandbox", remotes: false }, "R2 매니지드 맥락 잡은 중앙 샌드박스만");
assert.deepEqual(schedulingRoute(true, false), { central: null, remotes: true }, "R3 매니지드 그 밖 위탁은 중앙이 후보 아님");

// ── A: 기능 탐지 ────────────────────────────────────────────────────────────
{
  const sockPath = path.join(TMP, "probe.sock");
  const srv = net.createServer(() => { /* 연결 안 받음 */ });
  await new Promise<void>((r) => srv.listen(sockPath, r));
  const plain = path.join(TMP, "plain.txt");
  fs.writeFileSync(plain, "x");
  const saved = { sock: process.env.LIVELY_TASK_OP_SOCK, sw: process.env.LIVELY_TASK_SANDBOX };
  process.env.LIVELY_TASK_OP_SOCK = sockPath; delete process.env.LIVELY_TASK_SANDBOX;
  assert.equal(sandboxAvailable(), true, "A1 소켓 있음");
  for (const v of ["off", " OFF ", "Off"]) {
    process.env.LIVELY_TASK_SANDBOX = v;
    assert.equal(sandboxAvailable(), false, `A3 되돌림 스위치(${JSON.stringify(v)})`);
  }
  delete process.env.LIVELY_TASK_SANDBOX;
  process.env.LIVELY_TASK_OP_SOCK = plain;
  assert.equal(sandboxAvailable(), false, "A2 일반 파일은 소켓이 아니다");
  process.env.LIVELY_TASK_OP_SOCK = path.join(TMP, "nope.sock");
  assert.equal(sandboxAvailable(), false, "A2 없음");
  process.env.LIVELY_TASK_OP_SOCK = saved.sock ?? "";
  if (saved.sock === undefined) delete process.env.LIVELY_TASK_OP_SOCK;
  if (saved.sw !== undefined) process.env.LIVELY_TASK_SANDBOX = saved.sw;
  await new Promise<void>((r) => srv.close(() => r()));
}

// ── C: 좌표 ─────────────────────────────────────────────────────────────────
{
  const root = "/var/lib/lvly/tasks";
  assert.deepEqual(sandboxCoordsOfDir(`${root}/acme/12-a1/out`, root),
    { slug: "acme", taskId: 12, attempt: 1, unit: "lvly-task-acme-12-a1", base: `${root}/acme/12-a1` }, "C1");
  assert.equal(sandboxCoordsOfDir(`${root}/lively-46e3/1234567890123456-a9999/out`, root)?.unit, "lvly-task-lively-46e3-1234567890123456-a9999", "C1 경계");
  for (const bad of [
    "/work/shared/delegated/task-12/.lively-task/12", `${root}/acme/12-a1`, `${root}x/acme/12-a1/out`, `${root}/../acme/12-a1/out`,
    `${root}/Acme/12-a1/out`, `${root}/acme/12-a0/out`, `${root}/acme/0-a1/out`, `${root}/acme/12345678901234567-a1/out`,
    `${root}/acme/12-a1/out/x`, `${root}/a/b/12-a1/out`, "", null, undefined,
  ]) {
    assert.equal(sandboxCoordsOfDir(bad as string, root), null, `C2 ${String(bad)}`);
  }
  const saved = process.env.LIVELY_TASK_DATA_ROOT;
  process.env.LIVELY_TASK_DATA_ROOT = "/srv/t/";
  assert.equal(sandboxCoordsOfDir("/srv/t/acme/3-a2/out")?.unit, "lvly-task-acme-3-a2", "C3 env 뿌리의 끝 슬래시");
  assert.equal(sandboxCoordsOfDir(`${root}/acme/3-a2/out`), null, "C3 env 뿌리를 따른다");
  if (saved === undefined) delete process.env.LIVELY_TASK_DATA_ROOT; else process.env.LIVELY_TASK_DATA_ROOT = saved;
}

// ── S: 판 스크립트(문자열) ──────────────────────────────────────────────────
{
  const claude = sandboxRunScript({ harness: "claude", flags: ["--model", "sonnet"], systemPrompt: false, bypassPermissions: true, gatewayUrl: GW });
  const gwAt = claude.indexOf("/healthz");
  const runAt = claude.indexOf('"$LVLY_HARNESS_BIN"');
  assert.ok(gwAt > 0 && runAt > gwAt, "S1 게이트웨이 확인이 하네스보다 먼저");
  assert.ok(claude.includes(`exit ${SANDBOX_EXIT_GATEWAY}`), "S1 69");
  assert.ok(claude.includes('CLAUDE_CODE_OAUTH_TOKEN=$(cat "$CREDENTIALS_DIRECTORY/anthropic"'), "S2 자격은 파일에서");
  assert.ok(claude.includes(`exit ${SANDBOX_EXIT_NOCRED}`), "S2 70");
  assert.ok(claude.includes("--mcp-config /task/in/mcp.json --strict-mcp-config"), "S3 MCP 설정");
  assert.ok(claude.includes('< "/task/in/prompt.txt"'), "S3 프롬프트는 stdin");
  assert.ok(claude.includes("--dangerously-skip-permissions"), "S3 무인 배치는 승인 우회");
  assert.ok(claude.includes("--model sonnet"), "S3 화이트리스트 플래그");
  assert.ok(!claude.includes("--append-system-prompt-file"), "S4 시스템 프롬프트 없으면 없음");
  const noBypass = sandboxRunScript({ harness: "claude", flags: [], systemPrompt: true, bypassPermissions: false, gatewayUrl: GW });
  assert.ok(!noBypass.includes("--dangerously-skip-permissions"), "S3 우회 끔");
  assert.ok(noBypass.includes("--append-system-prompt-file /task/in/system.md"), "S4");
  const codex = sandboxRunScript({ harness: "codex", flags: ["--config", "model_reasoning_effort=high"], systemPrompt: false, bypassPermissions: true, gatewayUrl: GW });
  assert.ok(codex.includes('install -m 600 "$CREDENTIALS_DIRECTORY/codex-auth" "$CODEX_HOME/auth.json"'), "S5 auth.json 0600");
  for (const piece of [
    `mcp_servers.lively.url="${GW}/mcp"`, 'mcp_servers.lively.bearer_token_env_var="LIVELY_MCP_TOKEN"',
    'mcp_servers.lively.env_http_headers={"x-lively-session"="LIVELY_SESSION_ID","x-lively-task"="LIVELY_TASK_ID"}', '"x-lively-harness"="codex"',
    "--skip-git-repo-check", "--dangerously-bypass-approvals-and-sandbox", "exec --json",
  ]) assert.ok(codex.includes(piece), `S5 ${piece}`);
  assert.ok(codex.includes('exit "$rc"'), "S5 종료코드 보존");
  assert.throws(() => sandboxRunScript({ harness: "grok", flags: [], systemPrompt: false, bypassPermissions: true, gatewayUrl: GW }), /하네스/, "S7 목록 밖 하네스");
  for (const bad of ["https://x/mcp", "https://x; rm", "ftp://x", ""]) {
    assert.throws(() => sandboxRunScript({ harness: "claude", flags: [], systemPrompt: false, bypassPermissions: true, gatewayUrl: bad }), /주소/, `S7 ${bad}`);
  }
  assert.ok(!/lvk_|sk-ant|Bearer [A-Za-z0-9]/.test(claude + codex), "S8 스크립트에 토큰 값이 없다");
}

// ── S6: 판 스크립트를 실제 sh 로 ────────────────────────────────────────────
interface Run { rc: number; argv: string; stdin: string; fd3: string; stdout: string; stderr: string; ran: boolean; env: string; asked: string }
function runScript(o: { harness: "claude" | "codex"; curlRc?: number; creds?: Record<string, string>; harnessRc?: number; rotate?: boolean; writeFd3?: boolean; flags?: string[]; models?: string }): Run {
  const root = fs.mkdtempSync(path.join(TMP, "run-"));
  const bin = path.join(root, "bin");
  const credDir = path.join(root, "cred");
  fs.mkdirSync(bin); fs.mkdirSync(credDir);
  fs.mkdirSync(path.join(root, "task", "in"), { recursive: true });
  fs.mkdirSync(path.join(root, "task", "work"), { recursive: true });
  fs.writeFileSync(path.join(root, "task", "in", "prompt.txt"), "PROMPT-BODY");
  for (const [k, v] of Object.entries(o.creds ?? {})) fs.writeFileSync(path.join(credDir, k), v);
  fs.writeFileSync(path.join(bin, "curl"), `#!/bin/sh\necho "$*" >> "${root}/curl.log"\nexit ${o.curlRc ?? 0}\n`, { mode: 0o755 });
  //  가짜 하네스 — 무엇으로 불렸나(argv)·무엇을 받았나(stdin)·env 를 남긴다. rotate 면 codex 처럼 auth.json 을 다시 쓴다.
  const harness = path.join(bin, "harness");
  fs.writeFileSync(path.join(root, "models"), o.models ?? "");
  fs.writeFileSync(harness, [
    "#!/bin/sh",
    //  쓸 수 있는 모델을 물으면 답한다 — 물은 때의 로그인을 적는다. 하네스와 같이 반환 채널에 쓰려 해 본다.
    `if [ "$1" = debug ]; then echo "$* $(cat "$CODEX_HOME/auth.json")" > "${root}/asked"; { printf "%s" "INJECTED" >&3; } 2>/dev/null; ${o.models ? `cat "${root}/models"; exit 0` : "exit 1"}; fi`,
    `printf '%s\\n' "$@" > "${root}/argv"`,
    `cat > "${root}/stdin"`,
    `echo "TOKEN=\${CLAUDE_CODE_OAUTH_TOKEN:-}|MCP=\${LIVELY_MCP_TOKEN:-}|CFG=\${CLAUDE_CONFIG_DIR:-}" > "${root}/env"`,
    o.rotate ? 'printf "%s" "rotated-auth" > "$CODEX_HOME/auth.json"' : ":",
    //  판 안 에이전트 흉내 — 반환 채널에 아무거나 쓰려 한다(F1: 막혀야 한다).
    o.writeFd3 ? '{ printf "%s" "INJECTED" >&3; } 2>/dev/null || true' : ":",
    `exit ${o.harnessRc ?? 0}`,
  ].join("\n") + "\n", { mode: 0o755 });
  const script = sandboxRunScript({ harness: o.harness, flags: o.flags ?? [], systemPrompt: false, bypassPermissions: true, gatewayUrl: GW })
    .split("/task/").join(`${root}/task/`);
  fs.writeFileSync(path.join(root, "run.sh"), script);
  const fd3Path = path.join(root, "fd3");
  const fd3 = fs.openSync(fd3Path, "w");
  const r = spawnSync("/bin/sh", [path.join(root, "run.sh")], {
    env: {
      PATH: `${bin}:${path.dirname(process.execPath)}:/usr/bin:/bin`, HOME: path.join(root, "task", "work", "home"), CREDENTIALS_DIRECTORY: credDir,
      LVLY_HARNESS_BIN: harness, LIVELY_GATEWAY_URL: GW, LIVELY_SESSION_ID: "box-x-0000abcd",
    },
    stdio: ["ignore", "pipe", "pipe", fd3],
    encoding: "utf8",
  });
  fs.closeSync(fd3);
  const read = (f: string): string => (fs.existsSync(path.join(root, f)) ? fs.readFileSync(path.join(root, f), "utf8") : "");
  return { rc: r.status ?? -1, argv: read("argv"), stdin: read("stdin"), fd3: read("fd3"), stdout: r.stdout ?? "", asked: read("asked"), stderr: r.stderr ?? "", ran: fs.existsSync(path.join(root, "argv")), env: read("env") };
}

{
  const down = runScript({ harness: "claude", curlRc: 22, creds: { lively: "L", anthropic: "A" } });
  assert.equal(down.rc, SANDBOX_EXIT_GATEWAY, `S1 게이트웨이 실패 → 69 (${down.stderr})`);
  assert.equal(down.ran, false, "S1 하네스는 안 불린다");
  assert.match(down.stderr, /게이트웨이/, "S1 사유가 stderr 에");

  const noLively = runScript({ harness: "claude", creds: { anthropic: "A" } });
  assert.equal(noLively.rc, SANDBOX_EXIT_NOCRED, "S2 lively 자격 없음 → 70");
  assert.equal(noLively.ran, false, "S2 하네스 안 불림");
  const noAnth = runScript({ harness: "claude", creds: { lively: "L" } });
  assert.equal(noAnth.rc, SANDBOX_EXIT_NOCRED, "S2 claude 자격 없음 → 70");
  assert.equal(noAnth.ran, false);

  const ok = runScript({ harness: "claude", creds: { lively: "lvk_live", anthropic: "sk-ant-x" }, harnessRc: 0 });
  assert.equal(ok.rc, 0, `S3 정상 ${ok.stderr}`);
  assert.equal(ok.stdin, "PROMPT-BODY", "S3 프롬프트가 stdin 으로");
  const argv = ok.argv.trim().split("\n");
  assert.equal(argv[0], "-p", "S3 헤드리스");
  for (const a of ["--mcp-config", "--strict-mcp-config", "--output-format", "stream-json", "--verbose", "--dangerously-skip-permissions"]) {
    assert.ok(argv.includes(a), `S3 ${a}`);
  }
  //  배선: 자격이 파일에서 하네스 env 로 실제로 실렸다(export 가 빠지면 하네스는 미로그인으로 돈다).
  assert.match(ok.env, /TOKEN=sk-ant-x\|MCP=lvk_live\|CFG=.*\/\.claude/, `S2 자격이 하네스 env 로: ${ok.env}`);
  const failing = runScript({ harness: "claude", creds: { lively: "L", anthropic: "A" }, harnessRc: 3 });
  assert.equal(failing.rc, 3, "S3 하네스 종료코드가 그대로");

  const codexSame = runScript({ harness: "codex", creds: { lively: "L", "codex-auth": "orig-auth" } });
  assert.equal(codexSame.rc, 0, `S5 codex ${codexSame.stderr}`);
  assert.equal(codexSame.fd3, "", "S6 auth.json 이 그대로면 반환하지 않는다");
  assert.ok(codexSame.argv.split("\n").includes("--skip-git-repo-check"), "S5");
  const codexRot = runScript({ harness: "codex", creds: { lively: "L", "codex-auth": "orig-auth" }, rotate: true, harnessRc: 4 });
  assert.equal(codexRot.fd3, "rotated-auth", "S6 갱신본만 fd3 로");
  assert.equal(codexRot.rc, 4, "S5 반환 뒤에도 하네스 종료코드 보존");
  //  ★ F1 — 하네스(와 그 도구)가 fd3 에 써도 반환 파일에 안 남는다. 스크립트만 쓴다.
  const injClaude = runScript({ harness: "claude", creds: { lively: "L", anthropic: "A" }, writeFd3: true });
  assert.equal(injClaude.rc, 0, `F1 claude ${injClaude.stderr}`);
  assert.equal(injClaude.fd3, "", "F1 claude 하네스는 반환 채널에 못 쓴다");
  const injCodex = runScript({ harness: "codex", creds: { lively: "L", "codex-auth": "orig-auth" }, writeFd3: true });
  assert.equal(injCodex.fd3, "", "F1 codex 하네스도 못 쓴다");
  const injRot = runScript({ harness: "codex", creds: { lively: "L", "codex-auth": "orig-auth" }, writeFd3: true, rotate: true });
  assert.equal(injRot.fd3, "rotated-auth", "F2 갱신본만 — 하네스가 쓴 것은 섞이지 않는다");
  const codexNoAuth = runScript({ harness: "codex", creds: { lively: "L" } });
  assert.equal(codexNoAuth.rc, SANDBOX_EXIT_NOCRED, "S5 codex 자격 없음 → 70");
  assert.equal(codexNoAuth.ran, false);

  // ── S9: 모델(#6830) — 이 판의 codex 가 답한 목록에서 고르고, 하네스가 끝난 뒤 스트림에 적는다.
  const list = JSON.stringify({ models: ["gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-sol"].map((slug) => ({ slug, visibility: "list" })) });
  const model = (flags: string[], models?: string, more: Partial<Parameters<typeof runScript>[0]> = {}): Run & { used: string[] } => {
    const r = runScript({ harness: "codex", creds: { lively: "L", "codex-auth": "orig-auth" }, flags, ...(models ? { models } : {}), ...more });
    return { ...r, used: r.argv.trim().split("\n").slice(3, -9) };
  };
  const EFFORT = ["--config", "model_reasoning_effort=medium"], line = (m: string): string => `{"type":"lvly_model","model":"${m}"}\n`;
  for (const [row, flags, models, used, said] of [
    ["없어진 모델은 같은 계열의 가장 새 것", ["--model", "gpt-5.6-sol", ...EFFORT], list, ["--model", "gpt-6.2-sol", ...EFFORT], line("gpt-6.2-sol")],
    ["계열 이름", ["--model", "gpt-terra", ...EFFORT], list, ["--model", "gpt-6.1-terra", ...EFFORT], line("gpt-6.1-terra")],
    ["목록에 있으면 그대로", ["--model", "gpt-6-sol"], list, ["--model", "gpt-6-sol"], line("gpt-6-sol")],
    ["목록을 못 읽으면 계열 이름은 빼고 돈다", ["--model", "gpt-sol", ...EFFORT], undefined, EFFORT, ""],
    ["목록을 못 읽어도 버전이 든 이름은 그대로", ["--model", "gpt-5.6-sol"], undefined, ["--model", "gpt-5.6-sol"], line("gpt-5.6-sol")],
    ["모델을 정하지 않았으면 묻지 않는다", EFFORT, list, EFFORT, ""],
  ] as Array<[string, string[], string | undefined, string[], string]>) {
    const r = model(flags, models);
    assert.equal(r.rc, 0, `S9 ${row}: ${r.stderr}`); assert.deepEqual(r.used, used, `S9 ${row}`); assert.equal(r.stdout, said, `S9 ${row} — 스트림`);
    assert.equal(r.asked.trim(), flags.includes("--model") ? "debug models orig-auth" : "", `S9 ${row} — 이 판의 로그인으로 묻는다`); assert.equal(r.fd3, "", `S9 ${row} — 반환 채널`);
  }
  const died = model(["--model", "gpt-sol"], list, { harnessRc: 5, rotate: true });
  assert.deepEqual([died.rc, died.fd3, died.stdout], [5, "rotated-auth", line("gpt-6.2-sol")], "S9 실패한 판도 종료 코드와 갱신본이 그대로다");
}

// ── M: MCP 설정 ─────────────────────────────────────────────────────────────
{
  const m = JSON.parse(sandboxMcpConfig(GW)) as { mcpServers: { lively: { type: string; url: string; headers: Record<string, string> } } };
  assert.equal(m.mcpServers.lively.type, "http", "M1");
  assert.equal(m.mcpServers.lively.url, `${GW}/mcp`, "M1");
  assert.equal(m.mcpServers.lively.headers.Authorization, "Bearer ${LIVELY_MCP_TOKEN}", "M1 토큰은 자리표시");
  assert.equal(m.mcpServers.lively.headers["x-lively-session"], "${LIVELY_SESSION_ID}", "M1 세션 자리표시");
  assert.equal(m.mcpServers.lively.headers["x-lively-task"], "${LIVELY_TASK_ID}", "M2 #6114 위탁 자리표시 — 게이트웨이가 증류 판의 도구를 좁힌다");
  assert.equal(m.mcpServers.lively.headers["x-lively-harness"], "claude-code", "M1 하네스 도장");
  assert.throws(() => sandboxMcpConfig("https://x/mcp"), /주소/, "M1 형식 밖");
}

// ── J: 종결 판정 ────────────────────────────────────────────────────────────
{
  const N = "a".repeat(32);
  const end = (o: Partial<Record<string, string>>): string =>
    JSON.stringify({ type: "lvly_task_end", nonce: N, exit_code: "exited", exit_status: "0", result: "success", ...o });
  const tail = (...lines: string[]): string => ['{"type":"result","result":"x"}', ...lines].join("\n") + "\n";
  const unit = (o: Partial<Record<string, string>>) => ({ load: "loaded", active: "active", result: "success", exec_code: "0", exec_status: "0", ...o });

  assert.deepEqual(judgeSandboxTask({ tail: tail(end({})), nonce: N, unit: null }), { state: "done", ok: true, exit: 0, reason: null }, "J1");
  assert.deepEqual(judgeSandboxTask({ tail: tail(end({ nonce: "b".repeat(32) })), nonce: N, unit: null }), { state: "running" }, "J2 위조 줄");
  assert.deepEqual(judgeSandboxTask({ tail: tail(end({})), nonce: null, unit: null }), { state: "running" }, "J3 nonce 모름");
  const cases: Array<[Partial<Record<string, string>>, RegExp, number | null]> = [
    [{ exit_code: "killed", exit_status: "TERM", result: "timeout" }, /시간 상한/, null],
    [{ exit_code: "killed", exit_status: "KILL", result: "oom-kill" }, /메모리 상한/, null],
    [{ exit_status: "69", result: "exit-code" }, /게이트웨이/, 69],
    [{ exit_status: "70", result: "exit-code" }, /자격이 없었다/, 70],
    [{ exit_code: "killed", exit_status: "SEGV", result: "signal" }, /신호로/, null],
    [{ exit_status: "3", result: "exit-code" }, /exit 3/, 3],
    [{ exit_status: "0", result: "exit-code" }, /exit 0/, 0],
  ];
  for (const [o, re, exit] of cases) {
    const v = judgeSandboxTask({ tail: tail(end(o)), nonce: N, unit: null });
    assert.equal(v.state, "done", `J4 ${JSON.stringify(o)}`);
    if (v.state === "done") {
      assert.equal(v.ok, false, `J4 ok=false ${JSON.stringify(o)}`);
      assert.equal(v.exit, exit, `J4 exit ${JSON.stringify(o)}`);
      assert.match(String(v.reason), re, `J4 사유 ${JSON.stringify(o)}`);
    }
  }
  const gone = judgeSandboxTask({ tail: tail(), nonce: N, unit: unit({ load: "not-found", active: "inactive" }) });
  assert.equal(gone.state === "done" && gone.ok === false && /사라졌다/.test(String(gone.reason)), true, "J5");
  const ns = judgeSandboxTask({ tail: "", nonce: N, unit: unit({ active: "failed", result: "exit-code", exec_code: "1", exec_status: "226" }) });
  assert.deepEqual(ns, { state: "done", ok: false, exit: 226, reason: "샌드박스를 세우지 못했다(226/NAMESPACE)" }, "J6");
  const odd = judgeSandboxTask({ tail: "", nonce: N, unit: unit({ active: "failed", result: "resources", exec_code: "1", exec_status: "999" }) });
  assert.equal(odd.state === "done" && /resources 1\/999/.test(String(odd.reason)), true, "J6 모르는 상태값");
  for (const active of ["active", "activating", "deactivating", "inactive"]) {
    assert.deepEqual(judgeSandboxTask({ tail: tail(), nonce: N, unit: unit({ active }) }), { state: "running" }, `J7 ${active}`);
  }
  const many = tail(end({ exit_status: "5", result: "exit-code" }), end({ nonce: "c".repeat(32), exit_status: "0" }), end({ exit_status: "0" }), end({ nonce: "d".repeat(32), exit_status: "9" }));
  const v8 = judgeSandboxTask({ tail: many, nonce: N, unit: null });
  assert.deepEqual(v8, { state: "done", ok: true, exit: 0, reason: null }, "J8 nonce 맞는 마지막 줄");
  assert.deepEqual(judgeSandboxTask({ tail: tail('{"type":"lvly_task_end","nonce":"' + N + '","exit_co'), nonce: N, unit: null }), { state: "running" }, "J9 깨진 줄");
}

// ── 가짜 op 서버 ────────────────────────────────────────────────────────────
interface Req { head: Record<string, unknown>; body: Buffer }
function fakeOp(reply: (req: Req) => TaskOpReply | "silent" | "close" | "garbage"): Promise<{ sock: string; reqs: Req[]; close: () => Promise<void> }> {
  const sock = path.join(TMP, `op-${Math.random().toString(16).slice(2)}.sock`);
  const reqs: Req[] = [];
  const open = new Set<net.Socket>();
  const srv = net.createServer({ allowHalfOpen: true }, (c) => {
    open.add(c);
    c.on("close", () => open.delete(c));
    const chunks: Buffer[] = [];
    c.on("data", (d) => chunks.push(d));
    c.on("end", () => {
      const all = Buffer.concat(chunks);
      const nl = all.indexOf(0x0a);
      const req: Req = { head: JSON.parse(all.subarray(0, nl).toString("utf8")), body: all.subarray(nl + 1) };
      reqs.push(req);
      const r = reply(req);
      if (r === "silent") return;
      if (r === "close") { c.end(); return; }
      if (r === "garbage") { c.end("not json\n"); return; }
      c.end(JSON.stringify(r) + "\n");
    });
  });
  //  닫을 때 남은 연결을 끊는다 — 무응답 흉내(silent)가 연결을 쥔 채라 close 가 영원히 안 끝난다.
  return new Promise((resolve) => srv.listen(sock, () => resolve({
    sock, reqs, close: () => new Promise((r) => { for (const c of open) c.destroy(); srv.close(() => r()); }),
  })));
}

// ── O: op 클라이언트 ────────────────────────────────────────────────────────
{
  const op = await fakeOp(() => ({ ok: true, unit: "u" }));
  const r = await callTaskOp({ op: "launch", slug: "acme" }, {
    files: [{ name: "prompt.txt", data: Buffer.from("AB") }, { name: "run.sh", data: Buffer.from("CDE") }],
    creds: [{ name: "lively", data: Buffer.from("Z") }],
  }, { sock: op.sock });
  assert.deepEqual(r, { ok: true, unit: "u" }, "O1 응답");
  assert.equal(op.reqs.length, 1);
  assert.equal(op.reqs[0]!.head.v, 1, "O1 계약 판");
  assert.deepEqual(op.reqs[0]!.head.files, [{ name: "prompt.txt", size: 2 }, { name: "run.sh", size: 3 }], "O1 파일 크기");
  assert.deepEqual(op.reqs[0]!.head.creds, [{ name: "lively", size: 1 }], "O1 자격 크기");
  assert.equal(op.reqs[0]!.body.toString(), "ABCDEZ", "O1 본문 순서 — 파일 다음 자격");
  const st = await callTaskOp({ op: "status", unit: "u" }, {}, { sock: op.sock });
  assert.equal(st.ok, true);
  assert.equal(op.reqs[1]!.head.files, undefined, "O1 launch 가 아니면 크기 목록을 안 붙인다");
  assert.equal(op.reqs[1]!.body.length, 0);
  await op.close();

  const unreachable = await callTaskOp({ op: "hello" }, {}, { sock: path.join(TMP, "none.sock") });
  assert.deepEqual([unreachable.code, unreachable.error], ["op_unreachable", "ENOENT"], "O2");
  const closer = await fakeOp(() => "close");
  assert.equal((await callTaskOp({ op: "hello" }, {}, { sock: closer.sock })).code, "op_bad_reply", "O3");
  await closer.close();
  const silent = await fakeOp(() => "silent");
  const t0 = Date.now();
  assert.equal((await callTaskOp({ op: "hello" }, {}, { sock: silent.sock, timeoutMs: 300 })).code, "op_timeout", "O4");
  assert.ok(Date.now() - t0 < 5000, "O4 상한 안에 끝난다");
  await silent.close();
  const garbage = await fakeOp(() => "garbage");
  assert.equal((await callTaskOp({ op: "hello" }, {}, { sock: garbage.sock })).code, "op_bad_reply", "O5 JSON 아님");
  await garbage.close();
  const noOk = await fakeOp(() => ({ nope: 1 } as unknown as TaskOpReply));
  assert.equal((await callTaskOp({ op: "hello" }, {}, { sock: noOk.sock })).code, "op_bad_reply", "O5 ok 없음");
  await noOk.close();
}

// ── P: 스폰 ─────────────────────────────────────────────────────────────────
interface SpawnLog { order: string[]; minted: number; revoked: string[]; calls: Array<Record<string, unknown>>; parts: Array<{ files: string[]; creds: Array<[string, string]>; data: Record<string, string> }> }
function deps(script: (head: Record<string, unknown>, n: number) => TaskOpReply, over: Partial<SandboxSpawnDeps> = {}): { d: Partial<SandboxSpawnDeps>; log: SpawnLog } {
  const log: SpawnLog = { order: [], minted: 0, revoked: [], calls: [], parts: [] };
  const d: Partial<SandboxSpawnDeps> = {
    mint: async (member, sid) => { log.minted++; log.order.push(`mint:${member}`); assert.match(sid, /^box-[a-z0-9-]+-[0-9a-f]{8}$/, "P 세션 id 규약"); return "lvk_session_token"; },
    revoke: async (sid) => { log.revoked.push(sid); log.order.push("revoke"); },
    bind: async () => { log.order.push("bind"); },
    call: async (head, parts = {}) => {
      log.order.push(`call:${String(head.op)}`);
      log.calls.push(head);
      log.parts.push({ files: (parts.files ?? []).map((f) => f.name), creds: (parts.creds ?? []).map((c) => [c.name, c.data.toString("utf8")]),
        data: Object.fromEntries((parts.files ?? []).map((f) => [f.name, f.data.toString("utf8")])) });
      return script(head, log.calls.length);
    },
    ...over,
  };
  return { d, log };
}
const INPUT = (o: Record<string, unknown> = {}) => ({
  user: { userId: "sangmin-yoon" }, taskId: 77, rootKey: "shared", subpath: "", prompt: "증류해", harness: "claude",
  flags: { "--model": "sonnet" }, env: { CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-lease" }, gatewayUrl: GW, tenantSlug: "acme",
  attempt: 1, timeoutSec: 600, ...o,
}) as never;

{
  const { d, log } = deps(() => ({ ok: true, unit: "lvly-task-acme-77-a1", task_dir: "/var/lib/lvly/tasks/acme/77-a1", state: "active" }));
  const r = await spawnSandboxTask(INPUT(), d);
  assert.equal(r.taskDir, "/var/lib/lvly/tasks/acme/77-a1/out", "P1 좌표");
  assert.match(r.sessionId, /^box-sangmin-yoon-[0-9a-f]{8}$/, "P1 세션 id");
  assert.deepEqual(log.order, ["mint:sangmin-yoon", "bind", "call:launch"], "P1 ★ 바인딩이 launch 보다 먼저 · 회수 없음");
  const h = log.calls[0]!;
  assert.equal(h.profile, "context"); assert.equal(h.harness, "claude"); assert.equal(h.task_id, 77); assert.equal(h.attempt, 1);
  assert.deepEqual(h.env, { LIVELY_GATEWAY_URL: GW, LIVELY_SESSION_ID: r.sessionId, LIVELY_TASK_ID: "77", LVLY_TENANT_SLUG: "acme", LIVELY_HARNESS: "claude" }, "P1 env");
  assert.deepEqual(h.limits, { runtime_sec: 660 }, "P10 시간 상한 = timeout + 60");
  assert.match(String(h.nonce), /^[0-9a-f]{32}$/, "P10 nonce");
  assert.deepEqual(log.parts[0]!.files, ["prompt.txt", "run.sh", "mcp.json"], "P1 파일");
  assert.deepEqual(log.parts[0]!.creds, [["anthropic", "sk-ant-lease"], ["lively", "lvk_session_token"]], "P1 자격(리스·판 전용 토큰)");
  assert.ok(!JSON.stringify(h).includes("sk-ant-lease") && !JSON.stringify(h).includes("lvk_session_token"), "P1 자격 값은 머리말에 없다");
  assert.ok(!log.parts[0]!.data["run.sh"]!.includes("--disallowedTools"), "P11 덧붙일 인자가 없으면 판 명령은 종전 그대로");
}
{
  //  P11 #6114 — 스케줄러가 증류 판에 붙인 인자(extraFlags)가 판 명령에 실린다. 가변인자 플래그라 뒤에 다른 `--플래그` 가 와야 끊긴다.
  const { d, log } = deps(() => ({ ok: true, task_dir: "/x/acme/80-a1" }));
  await spawnSandboxTask(INPUT({ taskId: 80, extraFlags: ["--disallowedTools", "Task,Write"] }), d);
  const sh = log.parts[0]!.data["run.sh"]!;
  assert.ok(sh.includes("--model sonnet --disallowedTools Task,Write --mcp-config /task/in/mcp.json --strict-mcp-config"),
    "P11 화이트리스트 플래그 뒤 · --mcp-config 앞에 실린다: " + sh.split("\n").find((l) => l.includes("--mcp-config")));
}
{
  const { d, log } = deps(() => ({ ok: true, task_dir: "/x/acme/78-a2" }));
  await spawnSandboxTask(INPUT({ taskId: 78, attempt: 2, systemPrompt: "역할" }), d);
  assert.deepEqual(log.parts[0]!.files, ["prompt.txt", "run.sh", "mcp.json", "system.md"], "P2 claude + systemPrompt");
  const c = deps(() => ({ ok: true, task_dir: "/x/acme/79-a1" }));
  await spawnSandboxTask(INPUT({ taskId: 79, harness: "codex", systemPrompt: "역할", env: { CODEX_AUTH_JSON: "{\"tokens\":1}" } }), c.d);
  assert.deepEqual(c.log.parts[0]!.files, ["prompt.txt", "run.sh"], "P2 codex 는 mcp.json·system.md 없음");
  assert.deepEqual(c.log.parts[0]!.creds, [["codex-auth", "{\"tokens\":1}"], ["lively", "lvk_session_token"]], "P2 codex 자격");
}
{
  for (const bad of [INPUT({ env: {} }), INPUT({ harness: "codex", env: { CLAUDE_CODE_OAUTH_TOKEN: "x" } })]) {
    const { d, log } = deps(() => ({ ok: true }));
    await assert.rejects(spawnSandboxTask(bad, d), /자격/, "P3 자격 없음");
    assert.equal(log.minted, 0, "P3 ★ 토큰 발급 전에 멈춘다");
    assert.equal(log.calls.length, 0);
  }
  const noTok = deps(() => ({ ok: true }), { mint: async () => null });
  await assert.rejects(spawnSandboxTask(INPUT(), noTok.d), /lively 토큰/, "P4");
  assert.equal(noTok.log.calls.length, 0, "P4 launch 0");
  for (const bad of [INPUT({ harness: "grok" }), INPUT({ gatewayUrl: null }), INPUT({ gatewayUrl: "https://x/mcp" }), INPUT({ tenantSlug: null }), INPUT({ taskId: "turn-1" }), INPUT({ taskId: 0 })]) {
    const { d, log } = deps(() => ({ ok: true }));
    await assert.rejects(spawnSandboxTask(bad, d), (e: unknown) => e instanceof Error, "P9 형식 밖");
    assert.equal(log.minted, 0, "P9 발급 0");
  }
}
{
  const busy = deps(() => ({ ok: false, code: "busy", error: "context 판이 가득 찼다(4/4)" }));
  await assert.rejects(spawnSandboxTask(INPUT(), busy.d), (e: Error) => e instanceof SandboxBusyError && /가득/.test(e.message), "P5 busy");
  assert.equal(busy.log.revoked.length, 1, "P5 토큰 회수");
  const again = deps((head, n) => n === 1 ? { ok: false, code: "exists", unit: "lvly-task-acme-77-a1", state: "failed" }
    : head.op === "reap" ? { ok: true } : { ok: true, task_dir: "/x/acme/77-a1" });
  await spawnSandboxTask(INPUT(), again.d);
  assert.deepEqual(again.log.calls.map((c) => c.op), ["launch", "reap", "launch"], "P6 끝난 옛 판 치우고 다시");
  assert.equal(again.log.calls[1]!.unit, "lvly-task-acme-77-a1");
  assert.equal(again.log.revoked.length, 0, "P6 성공이면 회수 없음");
  const live = deps(() => ({ ok: false, code: "exists", unit: "lvly-task-acme-77-a1", state: "active" }));
  await assert.rejects(spawnSandboxTask(INPUT(), live.d), (e: Error) => e instanceof SandboxBusyError, "P7 살아 있는 옛 판은 배압");
  assert.deepEqual(live.log.calls.map((c) => c.op), ["launch"], "P7 reap 안 함");
  for (const code of ["spawn_failed", "op_unreachable", "bad_harness"]) {
    const f = deps(() => ({ ok: false, code, error: "boom" }));
    await assert.rejects(spawnSandboxTask(INPUT(), f.d), (e: Error) => !(e instanceof SandboxBusyError) && e.message.includes(code), `P8 ${code}`);
    assert.equal(f.log.revoked.length, 1, `P8 ${code} 회수`);
  }
}

{
  //  P10 #6830 — 부르는 쪽이 세션 번호를 정해 두었으면 그것으로 띄우고, 실패해도 토큰을 거두지 않는다(떴는지 모르는 판의 것일 수 있다). 자리 없음도 같다.
  const sessionId = "box-alice-0a1b2c3d", won = deps(() => ({ ok: true, task_dir: "/x/acme/77-a3" }));
  assert.deepEqual(await spawnSandboxTask(INPUT({ sessionId, attempt: 3 }), won.d), { sessionId, taskDir: "/x/acme/77-a3/out", workspace: "/task/work" }, "P10");
  assert.equal((won.log.calls[0]!.env as Record<string, string>).LIVELY_SESSION_ID, sessionId, "P10 판도 그 번호를 안다");
  for (const code of ["busy", "spawn_failed", "op_timeout"]) {
    const f = deps(() => ({ ok: false, code, error: "x" }));
    await assert.rejects(spawnSandboxTask(INPUT({ sessionId }), f.d)); assert.deepEqual(f.log.revoked, [], `P10 ${code}`);
  }
  //  P11 #6830 — op 의 답을 들었나. 답을 듣지 못했으면 판이 떴을 수도 있어 «모른다» 로 알린다. 붙지도 못했으면 뜨지 않은 것이 확실하다.
  for (const [code, error, unsure] of [
    ["op_timeout", "45000ms", true], ["op_bad_reply", "", true], ["op_unreachable", "ECONNRESET", true], ["op_unreachable", "EPIPE", true], ["op_unreachable", undefined, true],
    ["op_unreachable", "ENOENT", false], ["op_unreachable", "ECONNREFUSED", false], ["op_unreachable", "EACCES", false], ["spawn_failed", "op_timeout", false],
  ] as const) {
    await assert.rejects(spawnSandboxTask(INPUT(), deps(() => ({ ok: false, code, error })).d), (e: Error) => e instanceof SandboxUnsureError === unsure && !(e instanceof SandboxBusyError), `P11 ${code} ${error}`);
  }
}

// ── K: 감시 ─────────────────────────────────────────────────────────────────
{
  const root = fs.mkdtempSync(path.join(TMP, "tasks-"));
  const N = "e".repeat(32);
  const mk = (id: number, stream: string, stderr = ""): string => {
    const dir = path.join(root, "acme", `${id}-a1`, "out");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "stream.jsonl"), stream);
    fs.writeFileSync(path.join(dir, "stderr.log"), stderr);
    fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify({ nonce: N }));
    return dir;
  };
  const endLine = (o: Record<string, string> = {}) => JSON.stringify({ type: "lvly_task_end", nonce: N, exit_code: "exited", exit_status: "0", result: "success", ...o }) + "\n";
  let statusReply: (req: Req) => TaskOpReply = () => ({ ok: true, load: "loaded", active: "active", result: "success", exec_code: "0", exec_status: "0" });
  const op = await fakeOp((req) => statusReply(req));
  process.env.LIVELY_TASK_OP_SOCK = op.sock;
  process.env.LIVELY_TASK_DATA_ROOT = root;
  const statusCalls = (): number => op.reqs.filter((r) => r.head.op === "status").length;

  const d1 = mk(101, '{"type":"system"}\n{"type":"result","subtype":"success","result":"지식 3건"}\n' + endLine());
  const o1 = await checkSandboxTask({ taskId: 101, taskDir: d1, harness: "claude" }, 1_000_000);
  const { metrics: m1, ...rest1 } = o1 ?? ({} as NonNullable<typeof o1>);
  assert.deepEqual(rest1, { taskId: 101, ok: true, exit: 0, summary: "지식 3건" }, "K1 종료 줄 → 성공 · 결과 추출");
  assert.equal(m1?.totals_from, null, "K1 #6111 usage 없는 result 줄 — 실행 기록은 있되 토큰 칸은 모른다(null)");
  assert.equal(statusCalls(), 0, "K1 op 호출 없음");

  //  K6 #6111 — 판이 끝나면 스트림에서 실행 기록을 잰다(성공한 판은 폴더째 치워지므로 이 자리가 유일한 기회다).
  const usageStream = [
    JSON.stringify({ type: "system", subtype: "init", model: "claude-sonnet-5-5" }),
    JSON.stringify({ type: "assistant", message: { id: "msg_1", content: [{ type: "tool_use", id: "tu1", name: "mcp__lively__knowledge_save", input: {} }], usage: { input_tokens: 3, output_tokens: 1 } } }),
    JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "tu1", content: "ok" }] } }),
    JSON.stringify({ type: "result", subtype: "success", result: "증류 1", total_cost_usd: 0.21, duration_ms: 9000, num_turns: 3,
      usage: { input_tokens: 4, cache_creation_input_tokens: 38000, cache_read_input_tokens: 74000, output_tokens: 600 } }),
  ].join("\n") + "\n";
  const d6 = mk(106, usageStream + endLine());
  const o6 = await checkSandboxTask({ taskId: 106, taskDir: d6, harness: "claude" }, 1_500_000);
  assert.equal(o6?.ok, true, "K6");
  assert.equal(o6?.summary, "증류 1");
  assert.deepEqual(
    [o6?.metrics?.input_tokens, o6?.metrics?.output_tokens, o6?.metrics?.cache_creation_tokens, o6?.metrics?.cache_read_tokens, o6?.metrics?.cost_usd, o6?.metrics?.api_calls],
    [4, 600, 38000, 74000, 0.21, 1], "K6 토큰 네 종류 · 비용 · 왕복");
  assert.deepEqual(o6?.metrics?.tools["mcp__lively__knowledge_save"], { calls: 1, errors: 0, result_chars: 2 }, "K6 도구별");

  const d2 = mk(102, '{"type":"system"}\n');
  assert.equal(await checkSandboxTask({ taskId: 102, taskDir: d2, harness: "claude" }, 2_000_000), null, "K2 진행 중");
  assert.equal(statusCalls(), 1, "K2 첫 조회는 status 를 본다");
  assert.equal(await checkSandboxTask({ taskId: 102, taskDir: d2, harness: "claude" }, 2_000_000 + 5_000), null);
  assert.equal(statusCalls(), 1, "K2 간격 안에서는 다시 안 묻는다");
  assert.equal(await checkSandboxTask({ taskId: 102, taskDir: d2, harness: "claude" }, 2_000_000 + 25_000), null);
  assert.equal(statusCalls(), 2, "K2 간격이 지나면 다시 묻는다");

  const d3 = mk(103, '{"type":"system"}\n');
  statusReply = () => {
    //  ★ 경합 — 상태를 묻는 사이 판이 끝나(종료 줄을 쓰고) 치워졌다.
    fs.appendFileSync(path.join(d3, "stream.jsonl"), '{"type":"result","result":"끝"}\n' + endLine());
    return { ok: true, load: "not-found", active: "inactive", result: "success", exec_code: "0", exec_status: "0" };
  };
  const o3 = await checkSandboxTask({ taskId: 103, taskDir: d3, harness: "claude" }, 3_000_000);
  const { metrics: _m3, ...rest3 } = o3 ?? ({} as NonNullable<typeof o3>);
  assert.deepEqual(rest3, { taskId: 103, ok: true, exit: 0, summary: "끝" }, "K3 ★ 두 번째 읽기로 성공 — «사라짐» 오판 없음");

  const d4 = mk(104, '{"type":"system"}\n' + endLine({ exit_status: "69", result: "exit-code" }), "lvly-task: 게이트웨이(https://acme.app.lvly.io)에 닿지 않는다\n");
  const o4 = await checkSandboxTask({ taskId: 104, taskDir: d4, harness: "claude" }, 4_000_000);
  assert.equal(o4?.ok, false, "K4");
  assert.equal(o4?.exit, 69);
  assert.match(String(o4?.error), /게이트웨이에 닿지 못했다\(exit 69\) — lvly-task: 게이트웨이/, "K4 사유 + stderr 꼬리");

  //  K7 #6830 — Codex 가 말한 까닭은 failure 로 따로 온다. 오류에는 섞지 않는다 — 오류의 인증 실패 문장은 업무를 끈다(#6745). 스트림은 org_task 31312 그대로다.
  const LIMIT = "You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at Dec 27th, 2026 5:26 AM.";
  const died = [{ type: "thread.started", thread_id: "t" }, { type: "turn.started" }, { type: "error", message: LIMIT }, { type: "turn.failed", error: { message: LIMIT } }].map((x) => JSON.stringify(x)).join("\n") + "\n";
  const failed = endLine({ exit_status: "1", result: "exit-code" });
  const o7 = await checkSandboxTask({ taskId: 107, taskDir: mk(107, died + failed, "Reading prompt from stdin...\n"), harness: "codex" }, 4_100_000);
  assert.equal(o7?.ok, false, "K7");
  assert.deepEqual([o7?.failure, o7?.error], [LIMIT, "exit 1 (exit-code) — Reading prompt from stdin..."], "K7");
  //  K8 한도가 아닌 까닭도 failure 에 온다 — 요약과 오류 어디에도 없다.
  const refused = "unexpected status 401 Unauthorized: Your access token could not be refreshed";
  const said = JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "노션을 확인하고 있습니다" } }) + "\n";
  const o8 = await checkSandboxTask({ taskId: 108, taskDir: mk(108, said + JSON.stringify({ type: "turn.failed", error: { message: refused } }) + "\n" + failed), harness: "codex" }, 4_200_000);
  assert.deepEqual([o8?.failure, o8?.summary, o8?.error], [refused, "노션을 확인하고 있습니다", "exit 1 (exit-code)"], "K8");
  //  K9 끝까지 잘 돈 판은 도중의 오류 줄이 있어도 까닭을 싣지 않는다. Claude 는 결과 줄이 곧 까닭이라 따로 없다.
  const o9 = await checkSandboxTask({ taskId: 109, taskDir: mk(109, died + said + endLine()), harness: "codex" }, 4_300_000);
  assert.deepEqual([o9?.ok, o9?.summary, o9?.error, o9?.failure], [true, "노션을 확인하고 있습니다", undefined, undefined], "K9");
  const o10 = await checkSandboxTask({ taskId: 110, taskDir: mk(110, JSON.stringify({ type: "result", is_error: true, result: "You've hit your weekly limit · resets 9pm (UTC)" }) + "\n" + failed), harness: "claude" }, 4_400_000);
  assert.deepEqual([o10?.summary, o10?.failure], ["You've hit your weekly limit · resets 9pm (UTC)", undefined], "K9 claude");

  //  K11 스스로 되살아난 끊김도 `error` 로 적힌다 — 다른 일로 끝난 판을 그 줄로 읽으면 멀쩡한 로그인이 거절된 것이 된다.
  const blip = JSON.stringify({ type: "error", message: refused }) + "\n", full = "context window exceeded";
  const o11 = await checkSandboxTask({ taskId: 111, taskDir: mk(111, JSON.stringify({ type: "turn.failed", error: { message: full } }) + "\n" + blip + failed), harness: "codex" }, 4_500_000);
  const o12 = await checkSandboxTask({ taskId: 112, taskDir: mk(112, blip + JSON.stringify({ type: "turn.failed", error: {} }) + "\n" + failed), harness: "codex" }, 4_600_000);
  assert.deepEqual([o11?.failure, o12?.failure], [full, refused], "K11 끝을 말하는 turn.failed 를 먼저 읽고, 거기 글이 없을 때만 마지막 error 를 읽는다");

  const d5 = mk(105, "");
  statusReply = () => ({ ok: true, load: "loaded", active: "failed", result: "exit-code", exec_code: "1", exec_status: "226" });
  const o5 = await checkSandboxTask({ taskId: 105, taskDir: d5, harness: "claude" }, 5_000_000);
  assert.equal(o5?.ok, false, "K4 기동 실패");
  assert.match(String(o5?.error), /226\/NAMESPACE/);

  //  K12 #6830 — 한 줄도 내지 못하고 끝난 판. 종료 줄은 판이 한 말이 아니다: 요약이 비고 실행 기록도 없어야 «시작도 못 했다» 로 읽힌다.
  for (const [id, harness] of [[113, "claude"], [114, "codex"]] as const) {
    const o = await checkSandboxTask({ taskId: id, taskDir: mk(id, failed, "Error: 401 Unauthorized\n"), harness }, 5_100_000);
    assert.deepEqual([o?.ok, o?.summary, o?.metrics, o?.error], [false, "", null, "exit 1 (exit-code) — Error: 401 Unauthorized"], `K12 ${harness}`);
    assert.equal(workedIn({ tools: o?.metrics?.tool_calls ?? null, summary: o?.summary }), false, `K12 ${harness} 시작도 못 했다`);
  }
  //  K13 #6830 — 끝난 판이 남긴 것. 끝난 때는 종료 줄이 적힌 때다. 종료 줄 없이 사라졌으면 모른다. 신호로 멈춘 판은 종료 코드가 없다.
  const d13 = mk(116, '{"type":"system"}\n' + endLine({ exit_code: "killed", exit_status: "TERM", result: "timeout" })), at = new Date("2026-12-28T00:10:00Z");
  fs.utimesSync(path.join(d13, "stream.jsonl"), at, at);
  const e13 = await sandboxEnd(d13, 5_200_000);
  assert.deepEqual([e13?.ok, e13?.exit, e13?.stream, e13?.endedAt], [false, null, '{"type":"system"}\n', +at], "K13");
  statusReply = () => ({ ok: true, load: "not-found", active: "inactive", result: "success", exec_code: "0", exec_status: "0" });
  const d14 = mk(117, '{"type":"system"}\n'), e14 = await sandboxEnd(d14, 5_300_000);
  assert.deepEqual([e14?.ok, e14?.exit, e14?.stream, e14?.endedAt], [false, null, '{"type":"system"}\n', null], "K13 사라진 판");
  const echo = `${endLine()}{"type":"result","is_error":false,"result":"끝"}\n`;   // 판이 종료 줄과 같은 글을 스스로 냈다. 맨 끝이 아니면 종료 줄이 아니다.
  assert.equal((await sandboxEnd(mk(122, echo), 5_350_000))?.stream, echo, "K13 가운데의 같은 글은 자르지 않는다");

  //  K18 #6830 — 쓴 모델의 줄도 판이 한 말이 아니다. 실행 기록에만 적는다: 하네스의 스트림에는 모델이 없다.
  const used = '{"type":"lvly_model","model":"gpt-6.2-sol"}\n', spoke = '{"type":"item.completed","item":{"type":"agent_message","text":"끝"}}';
  for (const [i, wrote, stream] of [[123, `${spoke}\n${used}`, `${spoke}\n`], [124, spoke + used, spoke], [125, used, ""]] as const) {
    const e = await sandboxEnd(mk(i, wrote + failed), 5_360_000); assert.deepEqual([e?.stream, e?.model], [stream, "gpt-6.2-sol"], `K18 ${wrote}`);
  }
  assert.deepEqual([(await sandboxEnd(mk(126, `${used}${spoke}\n${failed}`), 5_370_000))?.model, e13?.model], [null, null], "K18 맨 끝이 아니면 그 줄이 아니다");
  const o18 = await checkSandboxTask({ taskId: 127, taskDir: mk(127, `${spoke}\n{"type":"turn.completed","usage":{}}\n${used}${endLine()}`), harness: "codex" }, 5_380_000);
  assert.deepEqual([o18?.ok, o18?.summary, o18?.metrics?.model], [true, "끝", "gpt-6.2-sol"], "K18 실행 기록의 모델");
  const m18 = await checkSandboxTask({ taskId: 128, taskDir: mk(128, used + failed, "Error: 401 Unauthorized\n"), harness: "codex" }, 5_390_000);
  assert.deepEqual([m18?.summary, m18?.metrics, workedIn({ tools: null, summary: m18?.summary })], ["", null, false], "K18 한 줄도 내지 못한 판은 시작도 못 한 판이다");

  //  K14 #6830 — 띄웠는지 모르는 판이 떴나. 유닛이 없어도 글을 남겼으면 떴던 것이다 — op 가 답하지 않아도 안다. 글이 없는데 답도 없으면 모른다.
  const none = mk(119, ""), asked = statusCalls();
  assert.equal(await sandboxTaskUp(d13), true, "K14 이미 끝난 판"); assert.equal(await sandboxTaskUp(d14), true, "K14 글을 남기고 사라진 판"); assert.equal(statusCalls(), asked, "K14 글이 있으면 묻지 않는다");
  assert.equal(await sandboxTaskUp(none), false, "K14 유닛도 글도 없다");
  assert.equal(await sandboxTaskUp(sandboxTaskDir("acme", 999, 2)), false, "K14 폴더도 없다");
  for (const [reply, up] of [[{ ok: true, load: "loaded", active: "activating" }, true], [{ ok: true, load: "loaded", active: "failed" }, true], [{ ok: false, code: "op_unreachable" }, null]] as const) {
    statusReply = () => reply as TaskOpReply; assert.equal(await sandboxTaskUp(none), up, `K14 ${JSON.stringify(reply)}`);
  }
  statusReply = () => { fs.writeFileSync(path.join(none, "stream.jsonl"), endLine()); return { ok: true, load: "not-found", active: "inactive" }; };
  assert.equal(await sandboxTaskUp(none), true, "K14 묻는 사이 끝나 치워진 판");
  assert.equal(await sandboxTaskUp("/work/shared/delegated/task-9/.lively-task/9"), null, "K14 샌드박스 좌표 아님");
  assert.equal(sandboxTaskDir("acme", 117, 1), d14, "K14 op 가 만드는 폴더와 같은 자리다");
  //  K15 — 낸 글의 크기. 읽지 못한 것은 아무것도 내지 않은 것이 아니다.
  assert.deepEqual([await sandboxOutput(mk(118, "")), await sandboxOutput(d14), await sandboxOutput(path.join(root, "없음"))], [0, 18, null], "K15");
  //  K16 #6830 — 끝을 확인하지 못해도 끝난 것으로 본다(op 가 내내 답하지 않는다). 남긴 글은 그대로 준다. 방금 상태를 물었어도 기다리지 않는다. 종료 줄이 있으면 그것을 따른다.
  statusReply = () => ({ ok: false, code: "op_timeout" });
  const d16 = mk(120, '{"type":"system"}\n'), T16 = 5_400_000;
  assert.equal(await sandboxEnd(d16, T16), null, "K16 아직 기다린다"); assert.equal(await sandboxEnd(d16, T16 + 1), null, "K16 간격");
  const e16 = await sandboxEnd(d16, T16 + 1, true);
  assert.deepEqual([e16?.ok, e16?.exit, e16?.stream, e16?.endedAt, !!e16?.reason], [false, null, '{"type":"system"}\n', T16 + 1, true], "K16");
  assert.deepEqual([(await sandboxEnd(d13, T16 + 2, true))?.endedAt, (await sandboxEnd(mk(121, endLine()), T16 + 3, true))?.ok], [+at, true], "K16 종료 줄");
  //  K17 #6830 — 종료 줄이 있어도 유닛에 도는 것이 남아 있을 수 있다(멈추는 중). 답이 없으면 모른다.
  for (const [active, live] of [["active", true], ["activating", true], ["deactivating", true], ["reloading", true], ["failed", false], ["inactive", false], ["", false]] as const) {
    statusReply = () => ({ ok: true, load: "loaded", active }); assert.equal(await sandboxTaskLive(d13), live, `K17 ${active || "빈 값"}`);
  }
  statusReply = () => ({ ok: false, code: "op_timeout" }); assert.equal(await sandboxTaskLive(d13), null, "K17 답이 없다");
  assert.equal(await sandboxTaskLive("/work/shared/delegated/task-9/.lively-task/9"), null, "K17 샌드박스 좌표 아님");

  const before = statusCalls();
  assert.equal(await checkSandboxTask({ taskId: 9, taskDir: "/work/shared/delegated/task-9/.lively-task/9" }, 6_000_000), null, "K5 샌드박스 좌표 아님");
  assert.equal(statusCalls(), before, "K5 op 호출 없음");
  delete process.env.LIVELY_TASK_OP_SOCK;
  delete process.env.LIVELY_TASK_DATA_ROOT;
  await op.close();
}

fs.rmSync(TMP, { recursive: true, force: true });
console.log("✓ sandbox-task — 경로·탐지·좌표·판 스크립트(실행)·MCP·판정·op 클라이언트·스폰·감시 (R·A·C·S·M·J·O·P·K)");
