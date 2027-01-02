// 컴퓨터를 쓰는 에이전트의 판(#6667 · 상민 2026-12-22 «대화세션이랑 똑같이») — 진짜 부트와 판을 진짜 노드 프로세스로 돌려, 하네스가 무엇을 물려받았는지와 끝난 뒤 무엇이 남았는지를 본다.
//  종전 작업의 판은 runner.test 가 본다(한 파일의 시간 예산 때문에 나눴다).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { BOOT_SOURCE, RUNNER_SOURCE, MCP_CONFIG_PLACEHOLDER, CONFIG_DIR_PLACEHOLDER, WORK_DIR_PLACEHOLDER, PLUGIN_DIR_PLACEHOLDER, JOB_DIR_PLACEHOLDER, JOB_DIR_ENV, JOB_BOOT_ENV, JOB_ID_ENV, claudeJobArgv, codexScheduleArgv } from "./runner.js";
import { finalOutcome, parseRunnerReport, PLAN_STOPPED } from "./plan.js";
import { HEADLESS } from "../node/headless.js";

let pass = 0;
const t = async (name: string, fn: () => Promise<void> | void): Promise<void> => {
  try { await fn(); } catch (e) { console.log(`not ok  ${name}`); throw e; }
  pass++;
  console.log(`ok  ${name}`);
};
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lvly-job-test-"));
const count = (a: string[], flag: string): number => a.filter((x) => x === flag).length;
/** 위탁이 그 하네스에 주는 승인 우회 플래그. */
const bypass = (harness: string): string => HEADLESS[harness]!.argv([], "", "").find((x) => x.startsWith("--dangerously-"))!;

//  가짜 하네스 둘째 — 물려받은 환경 · 파일 번호로 온 토큰 · 작업 폴더 · 설정 폴더 · MCP 설정을 적고, 에이전트가 셸로 켜 둔 서버처럼 프로그램 하나를 남긴다.
const FAKE2 = path.join(tmp, "fake-computer.cjs");
fs.writeFileSync(FAKE2, `
const fs = require("fs"), path = require("path"), cp = require("child_process");
const walk = (d, r = "") => !fs.existsSync(d) ? [] : fs.readdirSync(d).flatMap((n) => { const p = path.join(d, n), q = r ? r + "/" + n : n; return fs.statSync(p).isDirectory() ? walk(p, q) : [q]; });
const fd = process.env.CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR, cfg = process.env.CLAUDE_CONFIG_DIR, mi = process.argv.indexOf("--mcp-config"), pi = process.argv.indexOf("--plugin-dir");
const keep = (o) => { const c = cp.spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", ...o }); c.unref(); return c.pid; };
//  셸 도구처럼 새 묶음으로 띄운 셸이 끝난 뒤에도 남는 것(부모가 1번이 된다).
const shell = cp.spawnSync("/bin/sh", ["-c", '"$0" -e "setInterval(() => {}, 1000)" > /dev/null 2>&1 & echo $!', process.execPath], { encoding: "utf8" }), left = keep({}), away = keep({ detached: true }), orphan = Number(shell.stdout);
fs.writeFileSync(path.join(process.cwd(), "made-by-agent.txt"), "x");
fs.writeFileSync(process.env.FAKE_RECORD, JSON.stringify({ token: process.env.CLAUDE_CODE_OAUTH_TOKEN ?? null, fd: fd ?? null, viaFd: fd ? fs.readFileSync(Number(fd), "utf8") : null, all: JSON.stringify(process.env).includes("SEAT-TOKEN"), childEnv: cp.execFileSync(process.execPath, ["-e", "console.log(JSON.stringify(process.env))"], { encoding: "utf8" }).includes("SEAT-TOKEN"),
  cwd: process.cwd(), cfg, files: cfg ? walk(cfg) : [], talk: cfg ? walk(cfg).filter((f) => f.endsWith(".jsonl")).map((f) => fs.readFileSync(path.join(cfg, f), "utf8")).join("") : "", plugin: pi > 0 ? walk(process.argv[pi + 1]) : [], pluginDir: pi > 0 ? process.argv[pi + 1] : "/없음", home: String(process.env.HOME).includes("lvly-job-test-") ? walk(process.env.HOME) : [], mcp: mi > 0 ? JSON.parse(fs.readFileSync(process.argv[mi + 1], "utf8")).mcpServers : null, left: [left, away, orphan], me: process.pid }));
const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
out({ type: "system", subtype: "init", session_id: "0a1b2c3d-0000-4000-8000-000000000001", model: "fake-model" });
if (process.env.FAKE_MODE === "hang") setInterval(() => {}, 1000);
else { out({ type: "result", subtype: "success", is_error: false, result: "끝", session_id: "0a1b2c3d-0000-4000-8000-000000000001" }); setTimeout(() => process.exit(0), 200); }
`);
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
const gone = async (...pids: number[]): Promise<boolean> => { for (let i = 0; i < 60 && pids.some(alive); i++) await new Promise((r) => setTimeout(r, 50)); return !pids.some(alive); };
/** 가짜 게이트웨이 하나로 판을 끝까지 돌린다 — 부트 응답을 주고, 하네스가 뜬 뒤 n번째 박동에 중단을 답하고, 결과를 받는다. */
async function computerRun(name: string, o: { mode?: "ok" | "hang"; env?: Record<string, string>; extra?: Record<string, unknown>; boot?: Record<string, string>; cancelAfterTicks?: number } = {}): Promise<{ rec: Record<string, any>; result: Record<string, any> }> {
  const record = path.join(tmp, `${name}.json`), results: Array<Record<string, any>> = []; let ticks = 0;
  const srv = http.createServer((req, res) => {
    const chunks: Buffer[] = []; req.on("data", (d: Buffer) => { chunks.push(d); });
    req.on("end", () => {
      const at = String(req.url).split("/").at(-1), json = (v: unknown): void => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(v)); };
      if (at === "boot") return json({ id: 1, secret: "CALLBACK-SECRET", code: RUNNER_SOURCE.replace(/port: 8080/, `port: ${port}`), argv: [process.execPath, FAKE2, "--mcp-config", MCP_CONFIG_PLACEHOLDER], prompt: "해 줘", mcp: { mcpServers: { lively: { type: "http", url: "x" } } },
        env: { FAKE_MODE: o.mode ?? "ok", FAKE_RECORD: record, CLAUDE_CONFIG_DIR: CONFIG_DIR_PLACEHOLDER, ...(o.env ?? {}) }, cwd: WORK_DIR_PLACEHOLDER, computer: {}, timeoutMs: 20_000, tickMs: 150, tailMax: 4000, resultMax: 1000, stderrMax: 500, ...(o.extra ?? {}) });
      if (at === "tick") return json({ cancel: o.cancelAfterTicks !== undefined && ++ticks >= o.cancelAfterTicks && fs.existsSync(record) });
      if (at === "result") results.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      json({ ok: true, stored: true });
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r())); const port = (srv.address() as { port: number }).port, src = BOOT_SOURCE.replace(/port:8080/, `port:${port}`); assert.notEqual(src, BOOT_SOURCE, "부트의 포트 자리를 못 찾았다(시험 배선)");
  try {
    const code = await new Promise<number | null>((resolve) => {
      const p = spawn(process.execPath, ["-e", src], { cwd: tmp, env: { ...process.env, ...(o.boot ?? {}), [JOB_ID_ENV]: "1", [JOB_BOOT_ENV]: "BOOT-SECRET" }, stdio: ["ignore", "ignore", "pipe"] }); let err = ""; p.stderr.on("data", (d) => { err += d; });
      const kill = setTimeout(() => { p.kill("SIGKILL"); }, 30_000); p.on("close", (c) => { clearTimeout(kill); if (c !== 0) console.log(`  (부트 stderr: ${err.slice(0, 300)})`); resolve(c); });
    });
    assert.equal(code, 0); assert.equal(results.length, 1); return { rec: JSON.parse(fs.readFileSync(record, "utf8")), result: results[0]! };
  } finally { await new Promise<void>((r) => srv.close(() => r())); }
}

await t("개인용 리브의 ChatGPT 응답에는 앱, 웹 검색, 셸, 라이블리 도구를 연결하지 않는다", async () => {
  const fake = path.join(tmp, "fake-personal.cjs");
  fs.writeFileSync(fake, [
    'const fs = require("fs"), e = process.env;',
    'const cfg = fs.readFileSync(e.CODEX_HOME + "/config.toml","utf8");',
    'fs.writeFileSync(e.FAKE_RECORD, JSON.stringify({mcp: cfg.includes("mcp_servers"), apps: cfg.includes("apps = false"), plugins: cfg.includes("plugins = false"), args: process.argv.slice(2)}));',
    'console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:"업무 확인"}}));',
    'console.log(JSON.stringify({type:"turn.completed",usage:{input_tokens:8,output_tokens:2}}));',
  ].join("\n"));
  const argv = codexScheduleArgv(null, null, true);
  assert.equal(argv.includes(bypass("codex")), false);
  assert.equal(argv[argv.indexOf("--sandbox") + 1], "read-only");
  const x = await computerRun("personal", {
    extra: { codex: true, textOnly: true, system: "답변", argv: [process.execPath, fake, ...argv.slice(1)],
      computer: null, mcp: null, env: { FAKE_RECORD: path.join(tmp,"personal.json"), CODEX_HOME: CONFIG_DIR_PLACEHOLDER, LVLY_JOB_CODEX_AUTH: "{}" } },
  });
  assert.equal(x.rec.mcp, false); assert.ok(x.rec.apps && x.rec.plugins);
  for (const flag of ["features.shell_tool=false", "features.unified_exec=false", 'web_search="disabled"', "features.hooks=false"])
    assert.ok(x.rec.args.includes(flag));
  assert.equal(x.result.result.text, "업무 확인");
});
await t("코덱스 정기 업무는 자기 도구로 실행하고 중간 글 대신 마지막 답과 사용량만 반환한다", async () => {
  const fake = path.join(tmp, "fake-schedule.cjs");
  fs.writeFileSync(fake, [
    'const fs = require("fs"), path = require("path"), e = process.env, root = e.CODEX_HOME;',
    'const cfg = fs.readFileSync(path.join(root, "config.toml"),"utf8");',
    'const privateFile = (fs.statSync(path.join(root, "auth.json")).mode & 0o777) === 0o600;',
    'fs.writeFileSync(e.FAKE_RECORD, JSON.stringify({ privateFile, isolated: !e.LVLY_JOB_CODEX_AUTH && !e.OPENAI_API_KEY, mcp: cfg.includes("[mcp_servers.lively]") && cfg.includes("x-lively-workspace"), system: cfg.includes("내 지시"), apps: /\\n\\[features\\]\\napps = false\\nplugins = false\\n/.test(cfg) }));',
    'const emit = (v) => console.log(JSON.stringify(v));',
    'emit({ type:"item.completed", item:{type:"agent_message",text:"중간"} });',
    'emit({ type:"item.started", item:{type:"mcp_tool_call",tool:"whoami",id:"x"} });',
    'emit({ type:"item.completed", item:{type:"mcp_tool_call",tool:"whoami",id:"x"} });',
    'emit({ type:"item.completed", item:{type:"agent_message",text:"완료"} });',
    'emit({ type:"turn.completed", usage:{input_tokens:10, output_tokens:2} });',
  ].join("\n"));
  const x = await computerRun("codex", {
    boot: { [JOB_DIR_ENV]: tmp, OPENAI_API_KEY: "unused" },
    extra: { codex: true, system: "내 지시", argv: [process.execPath, fake, "--model", "gpt-6.2-sol"],
      env: { FAKE_RECORD: path.join(tmp, "codex.json"), CODEX_HOME: CONFIG_DIR_PLACEHOLDER, LVLY_JOB_CODEX_AUTH: "{}", OPENAI_API_KEY: "" },
      mcp: { mcpServers: { lively: { url: "https://example.invalid/mcp", headers: { Authorization: "Bearer dummy", "x-lively-workspace": "test" } } } } },
  });
  assert.deepEqual(x.rec, { privateFile: true, isolated: true, mcp: true, system: true, apps: true }, "계정 주인이 ChatGPT 에 연결한 앱을 꺼 두지 않았다");
  assert.equal(x.result.result.text, "완료"); assert.equal(x.result.result.usage.output_tokens, 2);
  assert.equal(x.result.steps[0].name, "whoami"); assert.ok(x.result.steps[0].ended_at);
  assert.ok(!JSON.stringify(x.result).includes("dummy"));
});

await t("★ 코덱스 실행의 모델은 그 자리의 코덱스가 답한 목록에서 고르고, 고른 이름을 기록한다(#6830)", async () => {
  //  진짜처럼 이름으로 부르는 실행 파일이다. 묻는 말에는 목록을, 시킨 일에는 답을 준다.
  const fake = path.join(tmp, "fake-codex-model");
  fs.writeFileSync(fake, [`#!${process.execPath}`,
    'const fs = require("fs"), e = process.env, a = process.argv.slice(2), auth = fs.readFileSync(e.CODEX_HOME + "/auth.json", "utf8");',
    'if (a[0] === "debug") { fs.writeFileSync(e.FAKE_RECORD + ".ask", JSON.stringify({ a, auth, cwd: process.cwd(), login: !!e.LVLY_JOB_CODEX_AUTH })); if (!e.FAKE_MODELS) process.exit(1); process.stdout.write(e.FAKE_MODELS); process.exit(0); }',
    'fs.writeFileSync(e.FAKE_RECORD, JSON.stringify({ a, cwd: process.cwd(), ask: JSON.parse(fs.readFileSync(e.FAKE_RECORD + ".ask", "utf8")) }));',
    'const emit = (v) => console.log(JSON.stringify(v)); emit({ type:"item.completed", item:{type:"agent_message",text:"완료"} }); emit({ type:"turn.completed", usage:{} });'].join("\n"), { mode: 0o755 });
  const list = JSON.stringify({ models: ["gpt-6.2-sol", "gpt-6-sol", "gpt-6.1-terra"].map((slug) => ({ slug, visibility: "list" })) });
  const go = async (name: string, model: string | null, models: string): Promise<{ argv: string[]; ask: Record<string, any>; cwd: string; model: unknown }> => {
    const x = await computerRun(name, { boot: { [JOB_DIR_ENV]: tmp }, extra: { codex: true, argv: [fake, ...codexScheduleArgv(model, "high").slice(1)], mcp: { mcpServers: { lively: { url: "https://example.invalid/mcp", headers: { Authorization: "Bearer dummy" } } } },
      env: { FAKE_RECORD: path.join(tmp, `${name}.json`), FAKE_MODELS: models, CODEX_HOME: CONFIG_DIR_PLACEHOLDER, LVLY_JOB_CODEX_AUTH: '{"t":1}' } } });
    assert.equal(x.result.result.text, "완료", name); return { argv: x.rec.a, ask: x.rec.ask, cwd: x.rec.cwd, model: x.result.model };
  };
  const named = (a: string[]): string | null => (a.includes("--model") ? a[a.indexOf("--model") + 1]! : null);
  for (const [name, model, models, expected] of [
    ["정하지 않으면 기본 계열의 가장 새 것", null, list, "gpt-6.2-sol"], ["없어진 모델", "gpt-5.6-terra", list, "gpt-6.1-terra"], ["목록에 있는 모델", "gpt-6-sol", list, "gpt-6-sol"],
    ["목록을 못 읽으면 정하지 않은 채로 돈다", null, "", null], ["목록을 못 읽어도 버전이 든 이름은 그대로", "gpt-5.6-sol", "", "gpt-5.6-sol"],
  ] as const) {
    const r = await go(`model-${name}`, model, models);
    assert.equal(named(r.argv), expected, name); assert.equal(r.model, expected, `${name} — 기록`); assert.equal(r.argv.at(-1), "-", name); assert.ok(r.argv.includes('model_reasoning_effort="high"'), name);
    assert.deepEqual([r.ask.a, r.ask.auth, r.ask.login], [["debug", "models"], '{"t":1}', false], `${name} — 이 실행의 로그인으로 묻고, 그 값을 환경에 남기지 않는다`); assert.equal(r.ask.cwd, r.cwd, name);
  }
});

await t("★ 코덱스가 구독이 없다고 말하고 끝나면 그 말이 게이트웨이까지 간다 — 로그인이 풀린 것과 가른다(#6830)", async () => {
  const fake = path.join(tmp, "fake-codex-fail.cjs");
  fs.writeFileSync(fake, [
    'require("fs").writeFileSync(process.env.FAKE_RECORD, "{}");',
    'const emit = (v) => console.log(JSON.stringify(v)), message = process.env.FAKE_SAID;',
    'emit({ type:"error", message }); emit({ type:"turn.failed", error:{ message } }); process.exitCode = 1;',
  ].join("\n"));
  const ends = async (said: string): Promise<string | null> => finalOutcome(parseRunnerReport((await computerRun("codex-fail", { boot: { [JOB_DIR_ENV]: tmp }, extra: { codex: true, argv: [process.execPath, fake], mcp: { mcpServers: { lively: { url: "https://example.invalid/mcp", headers: { Authorization: "Bearer dummy" } } } }, env: { FAKE_RECORD: path.join(tmp, "codex-fail.json"), FAKE_SAID: said, CODEX_HOME: CONFIG_DIR_PLACEHOLDER, LVLY_JOB_CODEX_AUTH: "{}" } } })).result), "subscription").error;
  assert.equal(await ends("To use Codex with your ChatGPT plan, upgrade to Plus: https://chatgpt.com/explore/plus."), PLAN_STOPPED);
  const login = await ends("unexpected status 401 Unauthorized"); assert.match(login!, /AI 연결 필요/); assert.notEqual(login, PLAN_STOPPED);
});

await t("컴퓨터 C0 ChatGPT 계정의 실행도 Claude 계정의 실행 · 위탁과 같은 범위로 일한다 — 승인할 사람이 없으니 샌드박스와 승인에 맡기지 않는다", () => {
  //  ★ 맡기면 중앙에서는 셸 명령이, 어느 컴퓨터에서든 «읽기만» 표시가 없는 라이블리 도구가 모두 거절되는데도 실행은 성공으로 끝난다(codexScheduleArgv 머리말의 실측).
  for (const a of [codexScheduleArgv(null, null), codexScheduleArgv("gpt-6.2-sol", "max")]) {
    assert.equal(count(a, bypass("codex")), 1, "위탁의 Codex 와 같은 인자");
    for (const x of ["--sandbox", "-s", "--ask-for-approval", "-a", "--approve-for-me"]) assert.equal(count(a, x), 0, x);
    assert.equal(a.at(-1), "-", "지시는 stdin 으로 받는다");
  }
  assert.equal(count(claudeJobArgv({ mcp: true, computer: { hooks: null } }), bypass("claude")), 1);
});

await t("컴퓨터 C1 claudeJobArgv — 내장 도구를 줄이지 않고, 사람이 앞에 있는 세션의 도구만 뺀다 · 하네스가 설정 파일을 하나도 읽지 않는다 · 배정된 훅만 돌고, 도는 중에 끄지 못한다", () => {
  const a = claudeJobArgv({ mcp: true, system: true, live: true, skills: true, search: true, computer: { hooks: null } });
  //  ★ 셸이 있는 실행은 설정 파일을 고칠 수 있다 — 앞 실행이 남긴 것이든 도는 중에 적은 것이든, 하나라도 읽으면 모델 요청의 주소가 바뀌어 계정의 토큰이 나간다(claudeJobArgv 머리말의 실측).
  assert.equal(count(a, "--tools"), 0); for (const x of [a, claudeJobArgv({ mcp: true, computer: { hooks: null } })]) { assert.equal(count(x, "--setting-sources"), 1); assert.equal(x[x.indexOf("--setting-sources") + 1], ""); }
  assert.equal(a[a.indexOf("--plugin-dir") + 1], PLUGIN_DIR_PLACEHOLDER, "배정된 것은 플러그인 폴더로 준다"); assert.equal(count(claudeJobArgv({ mcp: true, computer: { hooks: null } }), "--plugin-dir"), 0, "배정된 것이 없으면 싣지 않는다"); assert.equal(count(claudeJobArgv({ mcp: true, mcpOnly: true, skills: true }), "--plugin-dir"), 0, "라이블리 도구만 쓰는 작업은 종전 그대로");
  const no = a[a.indexOf("--disallowedTools") + 1]!.split(",");
  for (const x of ["AskUserQuestion", "ExitPlanMode", "ScheduleWakeup", "SendMessage", "RemoteTrigger"]) assert.ok(no.includes(x), x);
  for (const x of ["Bash", "Read", "Edit", "Write", "WebFetch", "WebSearch", "Agent", "Skill"]) assert.ok(!no.includes(x), x);
  assert.deepEqual(JSON.parse(a[a.indexOf("--settings") + 1]!), { disableAllHooks: true }, "배정된 훅이 없으면 어떤 훅도 돌지 않는다");
  const hooks = { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "node \"$CLAUDE_CONFIG_DIR/hooks/a.mjs\"" }] }] };
  const h = claudeJobArgv({ mcp: true, computer: { hooks } }); assert.deepEqual(JSON.parse(h[h.indexOf("--settings") + 1]!), { disableAllHooks: false, hooks });
  assert.ok(h.includes("--strict-mcp-config"), "그 컴퓨터에 등록된 다른 MCP 를 물려받지 않는다");
});

await t("컴퓨터 C2 모델 계정의 토큰은 하네스의 환경에도 그 자식의 환경에도 없고, 하네스에게만 닿는 파일 번호로 간다 · 토큰이 없는 작업은 종전 그대로", async () => {
  const { rec } = await computerRun("c2", { env: { CLAUDE_CODE_OAUTH_TOKEN: "SEAT-TOKEN" } });
  assert.deepEqual([rec.token, rec.viaFd, rec.all, rec.childEnv], [null, "SEAT-TOKEN", false, false]); assert.ok(rec.fd);
  const { rec: none } = await computerRun("c2b"); assert.deepEqual([none.token, none.fd], [null, null]);
});

await t("컴퓨터 C3 작업 폴더 자리표면 이 작업만의 빈 폴더에서 돌고, 끝나면 사라진다", async () => {
  const { rec } = await computerRun("c3"), { rec: rec2 } = await computerRun("c3b");
  assert.equal(path.basename(rec.cwd), "work"); assert.notEqual(rec.cwd, rec2.cwd); assert.ok(!fs.existsSync(rec.cwd)); assert.ok(!fs.existsSync(path.join(tmp, "made-by-agent.txt")));
});

await t("컴퓨터 C4 에이전트가 켜 둔 프로그램은 일이 끝날 때도 · 중단할 때도 함께 끊긴다", async () => {
  const { rec } = await computerRun("c4"); assert.ok(rec.left.every((x: number) => x > 1)); assert.ok(await gone(...rec.left, rec.me), "끝난 뒤에도 남아 있다");
  const { rec: rec2, result } = await computerRun("c4b", { mode: "hang", cancelAfterTicks: 2 }); assert.equal(result.stopped, "canceled"); assert.ok(await gone(...rec2.left, rec2.me), "중단한 뒤에도 남아 있다");
  const mine = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", env: { ...process.env, LVLY_JOB_MARK: "남의 것" } }); await computerRun("c4c"); assert.ok(alive(mine.pid!), "이 작업의 것이 아닌 프로그램을 끊었다"); mine.kill("SIGKILL");
});

await t("컴퓨터 C5 배정된 스킬 · 서브에이전트 · 커맨드는 이 작업만의 플러그인 폴더에, 훅 파일은 설정 폴더에 깔린다", async () => {
  const files = [{ path: "skills/refund/SKILL.md", text: "s" }, { path: "agents/reviewer.md", text: "a" }, { path: "commands/daily.md", text: "b" }, { path: "hooks/guard.mjs", text: "c" }, { path: "../../evil", text: "x" }];
  const { rec } = await computerRun("c5", { extra: { files, argv: [process.execPath, FAKE2, "--mcp-config", MCP_CONFIG_PLACEHOLDER, "--plugin-dir", PLUGIN_DIR_PLACEHOLDER] } });
  assert.deepEqual(rec.files, ["hooks/guard.mjs"], "훅의 명령은 설정 폴더의 파일을 가리킨다"); assert.deepEqual(rec.plugin.sort(), [".claude-plugin/plugin.json", "agents/reviewer.md", "commands/daily.md", "skills/refund/SKILL.md"]); assert.ok(!fs.existsSync(rec.pluginDir));
  const { rec: none } = await computerRun("c5b"); assert.deepEqual([none.files, none.plugin], [[], []]);
});

await t("컴퓨터 C6 앞 구간과 작업 폴더가 다르면 대화 기록을 지금 폴더의 이름으로 되돌려 놓는다 · 컴퓨터를 쓰지 않는 작업은 종전 이름 그대로", async () => {
  const conv = "0a1b2c3d-0000-4000-8000-0000000000aa", cfg = "/tmp/lvly-job-old/cfg", file = (p: string, d: string) => ({ p, d: Buffer.from(d).toString("base64") });
  const gz = zlib.gzipSync(Buffer.from(JSON.stringify({ v: 1, cfg, files: [file(`-home-box-liv-box/${conv}.jsonl`, `ref ${cfg}/projects/-home-box-liv-box/${conv}/tool-results/a.txt end`), file(`-home-box-liv-box/${conv}/tool-results/a.txt`, "결과")] }))).toString("base64");
  const extra = { transcriptRawMax: 1_000_000, transcript: { conv, gz } };
  const { rec } = await computerRun("c6", { extra }), now = rec.cwd.replace(/[^a-zA-Z0-9]/g, "-"); assert.deepEqual(rec.files.sort(), [`projects/${now}/${conv}.jsonl`, `projects/${now}/${conv}/tool-results/a.txt`].sort());
  const { rec: old } = await computerRun("c6b", { extra: { ...extra, computer: undefined, cwd: tmp } }); assert.ok(old.files.every((f: string) => f.startsWith("projects/-home-box-liv-box/")), JSON.stringify(old.files)); fs.rmSync(path.join(tmp, "made-by-agent.txt"), { force: true });
  for (const p of old.left as number[]) try { process.kill(p, "SIGKILL"); } catch { /* 이미 끝났다 */ }   // 컴퓨터를 쓰지 않는 작업은 남은 것을 거두지 않는다(종전 그대로) — 시험이 치운다
});

await t("컴퓨터 C6b 윈도우에서 하던 대화를 이어 열면 그 안의 경로도 이 컴퓨터의 것이 된다 — 폴더 이름과 구분자가 함께 바뀌고, 그 밖의 글은 그대로다 (#6706)", async () => {
  const conv = "0a1b2c3d-0000-4000-8000-0000000000ab", cfg = "C:\\Users\\일 하나\\Temp\\lvly-job-old\\cfg", was = "C--work-agents-liv", saved = `${cfg}\\projects\\${was}\\${conv}\\tool-results\\a.txt`;
  const talk = [{ type: "user", message: { role: "user", content: `C:\\work\\보고서.txt 를 고쳐 줘` } }, { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: `Output has been saved to ${saved}.\n` }] } }].map((x) => JSON.stringify(x)).join("\n") + "\n";
  const gz = zlib.gzipSync(Buffer.from(JSON.stringify({ v: 1, cfg, files: [{ p: `${was}/${conv}.jsonl`, d: Buffer.from(talk).toString("base64") }, { p: `${was}/${conv}/tool-results/a.txt`, d: Buffer.from("결과").toString("base64") }] }))).toString("base64");
  const { rec } = await computerRun("c6win", { extra: { transcriptRawMax: 1_000_000, transcript: { conv, gz } } }), now = rec.cwd.replace(/[^a-zA-Z0-9]/g, "-"), rows = String(rec.talk).trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(rec.files.sort(), [`projects/${now}/${conv}.jsonl`, `projects/${now}/${conv}/tool-results/a.txt`].sort());
  assert.equal(rows[1].message.content[0].content, `Output has been saved to ${rec.cfg}/projects/${now}/${conv}/tool-results/a.txt.\n`); assert.equal(rows[0].message.content, "C:\\work\\보고서.txt 를 고쳐 줘");
});

await t("컴퓨터 C7 브라우저 — 이 컴퓨터에 있을 때만 붙고, 로그인은 그 에이전트의 폴더에 남는다 · 그 자리를 다른 작업이 쓰는 중이면 빈 자리로 연다 · 없으면 없이 돈다", async () => {
  const bin = path.join(tmp, "bin"), exe = path.join(tmp, "chromium"), folder = path.join(tmp, "agents-liv"), profile = path.join(folder, ".lively", "browser"); fs.mkdirSync(bin, { recursive: true }); fs.mkdirSync(profile, { recursive: true }); for (const f of [path.join(bin, "playwright-mcp"), exe]) fs.writeFileSync(f, "#!/bin/sh\n", { mode: 0o755 });
  const on = { boot: { PATH: bin, LVLY_BROWSER: exe }, extra: { cwd: folder, computer: { browser: { keep: true } } } }, dirOf = (r: Record<string, any>): string => r.mcp.browser.args[r.mcp.browser.args.indexOf("--user-data-dir") + 1];
  const { rec } = await computerRun("c7", on); assert.equal(rec.mcp.browser.command, path.join(bin, "playwright-mcp")); assert.equal(dirOf(rec), profile); assert.ok(rec.mcp.browser.args.includes(exe) && rec.mcp.browser.args.includes("--headless")); assert.equal(rec.mcp.lively.url, "x", "라이블리 도구는 그대로"); assert.equal(rec.cwd, fs.realpathSync(folder)); assert.ok(fs.existsSync(path.join(folder, "made-by-agent.txt")), "에이전트의 폴더에 만든 파일은 남는다");
  fs.symlinkSync("host-1234", path.join(profile, "SingletonLock")); const { rec: busy } = await computerRun("c7b", on); assert.notEqual(dirOf(busy), profile); assert.ok(!fs.existsSync(path.dirname(dirOf(busy))));
  const { rec: fresh } = await computerRun("c7c", { ...on, extra: { computer: { browser: { keep: true } } } }); assert.notEqual(dirOf(fresh), profile, "이 작업만의 빈 폴더에서 도는 실행"); assert.ok(!fs.existsSync(dirOf(fresh)));
  const { rec: off } = await computerRun("c7d", { extra: { computer: {} }, boot: on.boot }); assert.equal(off.mcp.browser, undefined, "정책이 열지 않은 실행");
  assert.ok(await gone(...rec.left, ...busy.left, ...off.left), "PATH 가 좁은 작업에서 켜 둔 프로그램이 남았다");
  const empty = path.join(tmp, "empty"); fs.mkdirSync(empty, { recursive: true }); const { rec: none } = await computerRun("c7e", { ...on, boot: { PATH: empty, LVLY_BROWSER: exe } }); assert.equal(none.mcp.browser, undefined, "도구가 없는 컴퓨터"); assert.equal(none.mcp.lively.url, "x");
});

await t("컴퓨터 C8 새 홈에 git 자격을 두고, 사람의 컴퓨터(노드)나 컴퓨터를 쓰지 않는 작업에서는 홈을 건드리지 않는다", async () => {
  const home = [{ path: ".gitconfig", text: "[credential]\n\thelper = store --file={{HOME}}/.lively/git-credentials\n" }, { path: ".lively/git-credentials", text: "https://x:TOKEN@github.com\n" }, { path: ".ssh/id.pub", text: "공개", mode: 0o644 }, { path: "../밖", text: "x" }, { path: "/etc/x", text: "x" }];
  const fresh = (n: string): string => { const d = path.join(tmp, n); fs.mkdirSync(d); return d; }, mode = (p: string): number => fs.statSync(p).mode & 0o777;
  const a = fresh("h1"); const { rec } = await computerRun("c8", { extra: { home }, boot: { HOME: a } }); assert.deepEqual(rec.home.sort(), [".gitconfig", ".lively/git-credentials", ".ssh/id.pub"]); assert.ok(!fs.existsSync(path.join(tmp, "밖")), "홈 밖에 썼다"); assert.ok(fs.readFileSync(path.join(a, ".gitconfig"), "utf8").includes(`store --file=${a}/.lively/git-credentials`)); assert.deepEqual([mode(path.join(a, ".lively/git-credentials")), mode(path.join(a, ".ssh/id.pub")), mode(path.join(a, ".ssh"))], [0o600, 0o644, 0o700]);
  const b = fresh("h2"), dir = fresh("node-dir"); const { rec: node } = await computerRun("c8b", { extra: { home, cwd: JOB_DIR_PLACEHOLDER }, boot: { HOME: b, [JOB_DIR_ENV]: dir } }); assert.deepEqual(fs.readdirSync(b), [], "사람의 홈에 썼다"); assert.equal(node.cwd, fs.realpathSync(dir));
  const c = fresh("h3"); const { rec: plain } = await computerRun("c8c", { extra: { home, computer: undefined, cwd: fresh("plain") }, boot: { HOME: c } }); assert.deepEqual(plain.home, []); for (const p of plain.left as number[]) try { process.kill(p, "SIGKILL"); } catch { /* 이미 끝났다 */ }
});

await t("컴퓨터 C9 에이전트의 폴더가 붙지 않은 자리(그 폴더를 모르는 옛 브로커)면 이 작업만의 빈 폴더에서 돈다", async () => {
  const { rec, result } = await computerRun("c9", { extra: { cwd: "/work/agents/liv-not-here", computer: { browser: { keep: true } } } }); assert.equal(path.basename(rec.cwd), "work"); assert.ok(!fs.existsSync(rec.cwd)); assert.equal(result.result.text, "끝");
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`# ${pass} pass`);
