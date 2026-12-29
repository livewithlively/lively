// codex **App Server** 실바이너리 E2E — 계정 없이 돈다. codex 가 없으면 건너뛴다.
//
//  제품은 `codex app-server` 에 로그인한 계정(node/ai-account-identity.ts), 우리 훅의 지문(terminal/codex-hook-trust-apply.ts),
//  연결한 ChatGPT 앱(terminal/member-ai-connector-probe-codex.ts · org/collect/direct/channel-codex.ts)을 묻는다.
//  그 코드의 시험은 codex 를 가짜로 갈아 끼운다. 문서가 `app-server` 를 experimental 로 못박아 codex 가 프로토콜을 바꿀 수 있고,
//  그 어긋남은 실바이너리로만 잡힌다. 그래서 여기서는 제품 코드가 진짜 codex 에 묻게 한다.
//
//  로그인 없는 홈이고 바깥 네트워크도 막는다. 로그인해야 오는 답(앱 목록의 내용 · 도구 결과)은 여기서 보지 못한다.
//
//   A1 계정 확인 — 이 프로세스의 CODEX_HOME 을 돌려주고, 로그인이 없다고 답하고, 자격 저장 방식을 읽는다
//   B1 훅 신뢰 — 우리 훅의 지문을 받아 config.toml 에 적으면 codex 가 신뢰한 것으로 본다
//   C1 앱 확인 — codex 가 0 으로 끝나며 묻는 것마다 답하고, 그 답을 «로그인 없음» 으로 읽는다
//   D1 직접 수집 — 로그인이 없으면 login 으로 멈추고, 앱과 도구 목록의 모양을 읽는다
//   D2 직접 수집 — 스레드와 도구 부르기가 우리 인자를 받는다
//   D3 직접 수집 — codex 가 모르는 요청에 주는 답을 «통로가 바뀌었다» 로 읽고, 스레드가 없다는 답은 그렇게 읽지 않는다
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { WIN, sandboxEnv } from "../testlib/os-sandbox.mjs";

if (WIN || spawnSync("codex", ["--version"]).status !== 0) { console.log("skip  codex 없음 — App Server E2E 건너뜀"); process.exit(0); }

const dist = (file) => import(new URL(`../../dist/${file}`, import.meta.url).href);
const { CodexAppServer, stdioTransport } = await dist("terminal/harness-io/codex-app-server.js");
const { ensureCodexHooksTrusted } = await dist("terminal/codex-hook-trust-apply.js");
const { codexProbeScript, parseCodexProbeOutput } = await dist("terminal/member-ai-connector-probe-codex.js");
const { CodexChannel, notUnderstood } = await dist("org/collect/direct/channel-codex.js");
const { harnessEnv } = await dist("org/collect/direct/channel-proc.js");

//  macOS 의 임시 폴더는 심볼릭 링크다 — codex 는 푼 경로로 답한다.
const SB = realpathSync(mkdtempSync(join(tmpdir(), "codex-as-e2e-")));
process.on("exit", () => rmSync(SB, { recursive: true, force: true }));
//  codex 는 로그인이 없어도 켜질 때 github.com 과 chatgpt.com 에 붙는다. 제품 코드가 환경을 process.env 에서 만들므로 여기에 둔다.
for (const k of ["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY"]) process.env[k] = process.env[k.toLowerCase()] = "http://127.0.0.1:9";
process.env.NO_PROXY = process.env.no_proxy = "";
const HOME = join(SB, "home"), CODEX_HOME = join(HOME, ".codex"), CONFIG = join(CODEX_HOME, "config.toml"), PROJ = join(SB, "proj");
mkdirSync(CODEX_HOME, { recursive: true });
mkdirSync(PROJ);
writeFileSync(CONFIG, `cli_auth_credentials_store = "file"

[[hooks.UserPromptSubmit]]
[[hooks.UserPromptSubmit.hooks]]
type = "command"
command = "node ${HOME}/.lively/hooks/none.mjs"
`);
const ENV = { ...harnessEnv(HOME), ...sandboxEnv({ home: HOME, tmp: SB }), CODEX_HOME };
const sh = async (cmd) => (await promisify(execFile)("sh", ["-c", cmd], { env: ENV, cwd: PROJ })).stdout;
/** 진짜 codex 에 붙은 제품의 클라이언트로 run 을 돌리고, 그 프로세스가 끝난 것까지 본다. */
async function withServer(run) {
  const transport = stdioTransport({ env: ENV, cwd: PROJ }), { onClose } = transport;
  const gone = new Promise((done) => { transport.onClose = (cb) => onClose((why) => { cb(why); done(); }); });
  const server = new CodexAppServer({ transport });
  try { return await run(server, await server.initialize()); } finally { server.close(); await gone; }
}

let pass = 0;
const ok = (name) => { pass++; console.log(`ok  ${name}`); };

const account = () => withServer(async (server, init) => {
  assert.equal(init.codexHome, CODEX_HOME);
  assert.equal((await server.readAccount()).account, null);
  assert.equal(await server.accountStorage(), "file");
  ok("A1 계정 확인");

  const { thread } = await server.request("thread/start", { cwd: PROJ, sandbox: "read-only", approvalPolicy: "never", ephemeral: true });
  //  로그인이 없어 codex_apps 서버가 없다. 메서드 이름이나 인자의 모양이 바뀌면 이 답이 아니라 다른 오류가 온다.
  await assert.rejects(
    server.request("mcpServer/tool/call", { server: "codex_apps", tool: "none", threadId: thread.id, arguments: {} }),
    /unknown MCP server 'codex_apps'/,
  );
  ok("D2 직접 수집 — 스레드 열기 · 도구 부르기");
});

async function hookTrust() {
  const io = { read: async (f) => (existsSync(f) ? readFileSync(f, "utf8") : null), write: async (f, text) => writeFileSync(f, text) };
  assert.equal(await ensureCodexHooksTrusted({ io, configFile: CONFIG, codexHome: CODEX_HOME, sh }), true);
  const { data } = await withServer((server) => server.request("hooks/list", {}));
  assert.deepEqual(data.flatMap((d) => d.hooks.map((h) => h.trustStatus)), ["trusted"]);
  ok("B1 훅 신뢰");
}

async function appsCheck() {
  const out = await sh(codexProbeScript(HOME));
  assert.deepEqual(parseCodexProbeOutput(out), { servers: null, error: "not-logged-in" });
  //  로그인이 없으면 해석기는 계정 답(2)에서 멈춘다. 요구사항(3)과 앱 목록(4)의 답은 원문에서 본다.
  const answered = out.split("\n").filter((l) => l.startsWith("{")).map((l) => JSON.parse(l)).filter((m) => m.result).map((m) => m.id);
  assert.deepEqual(answered.sort(), [1, 2, 3, 4]);
  ok("C1 앱 확인");
}

async function collect() {
  const channel = new CodexChannel({ bin: "codex", home: HOME, cwd: PROJ, secrets: [], deadline: Date.now() + 60_000 });
  try {
    await assert.rejects(channel.open(), { code: "login" });
    assert.equal((await channel.apps(["gmail"])).get("gmail").status, "missing");
    ok("D1 직접 수집 — 로그인 없음 · 목록의 모양");

    const refusal = async (method, params) => (await channel.ask(method, params, 10_000)).msg.error;
    const call = { server: "codex_apps", tool: "none", threadId: "00000000-0000-7000-8000-000000000000", arguments: {} };
    assert.equal(notUnderstood(await refusal("lively/none", {})), true);
    assert.equal(notUnderstood(await refusal("mcpServer/tool/call", { ...call, tool: undefined })), true);
    assert.equal(notUnderstood(await refusal("mcpServer/tool/call", call)), false);
    ok("D3 직접 수집 — 알아듣지 못한 답 가리기");
  } finally { await channel.close(); }
}

//  하나가 실패해도 나머지가 끝나기를 기다린다 — 도는 codex 를 두고 나가면 지운 임시 폴더를 다시 만든다.
const failed = (await Promise.allSettled([account(), hookTrust(), appsCheck(), collect()])).filter((r) => r.status === "rejected");
for (const { reason } of failed) console.error(reason);
console.log(`\n${pass} passed, ${failed.length} failed`);
process.exitCode = failed.length ? 1 : 0;
