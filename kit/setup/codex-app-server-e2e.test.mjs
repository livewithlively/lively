// codex **App Server** 실바이너리 E2E — 계정 없이 돈다. codex 가 없으면 건너뛴다.
//
//  제품은 `codex app-server` 에 로그인한 계정(node/ai-account-identity.ts), 우리 훅의 지문(terminal/codex-hook-trust-apply.ts),
//  연결한 ChatGPT 앱(terminal/member-ai-connector-probe-codex.ts · org/collect/direct/channel-codex.ts)을 묻는다.
//  그 코드의 시험은 codex 를 가짜로 갈아 끼운다. 문서가 `app-server` 를 experimental 로 못박아 codex 가 프로토콜을 바꿀 수 있고,
//  그 어긋남은 실바이너리로만 잡힌다. 그래서 여기서는 제품 코드가 진짜 codex 에 묻게 한다.
//
//  로그인 없는 홈이라 모델을 부르지 않는다. 로그인해야 오는 답(앱 목록의 내용 · 도구 결과)은 여기서 보지 못한다.
//
//   A1 계정 확인 — 이 프로세스의 CODEX_HOME 을 돌려주고, 로그인이 없다고 답하고, 자격 저장 방식을 읽는다
//   B1 훅 신뢰 — 우리 훅의 지문을 받아 config.toml 에 적으면 codex 가 신뢰한 것으로 본다
//   C1 앱 확인 — codex 가 0 으로 끝나고, 그 답을 «로그인 없음» 으로 읽는다
//   D1 직접 수집 — 로그인이 없으면 login 으로 멈추고, 앱과 도구 목록의 모양을 읽는다
//   D2 직접 수집 — 스레드를 우리 인자로 열고, 도구를 부르는 메서드가 있다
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
const { CodexChannel } = await dist("org/collect/direct/channel-codex.js");
const { harnessEnv } = await dist("org/collect/direct/channel-proc.js");

//  macOS 의 임시 폴더는 심볼릭 링크다 — codex 는 푼 경로로 답한다.
const SB = realpathSync(mkdtempSync(join(tmpdir(), "codex-as-e2e-")));
process.on("exit", () => rmSync(SB, { recursive: true, force: true }));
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
const connect = async () => {
  const server = new CodexAppServer({ transport: stdioTransport({ env: ENV, cwd: PROJ }) });
  return { server, init: await server.initialize() };
};

let pass = 0;
const ok = (name) => { pass++; console.log(`ok  ${name}`); };

async function account() {
  const { server, init } = await connect();
  assert.equal(init.codexHome, CODEX_HOME);
  assert.equal((await server.readAccount()).account, null);
  assert.equal(await server.accountStorage(), "file");
  ok("A1 계정 확인");

  const { thread } = await server.request("thread/start", { cwd: PROJ, sandbox: "read-only", approvalPolicy: "never", ephemeral: true });
  assert.match(thread.id, /^[0-9a-f-]{36}$/);
  await assert.rejects(
    server.request("mcpServer/tool/call", { server: "codex_apps", tool: "none", threadId: thread.id, arguments: {} }),
    (e) => !/unknown variant|method not found/i.test(e.message),
  );
  ok("D2 직접 수집 — 스레드 열기 · 도구 부르기");
  server.close();
}

async function hookTrust() {
  const io = { read: async (f) => (existsSync(f) ? readFileSync(f, "utf8") : null), write: async (f, text) => writeFileSync(f, text) };
  assert.equal(await ensureCodexHooksTrusted({ io, configFile: CONFIG, codexHome: CODEX_HOME, sh }), true);
  const { server } = await connect();
  const { data } = await server.request("hooks/list", {});
  assert.deepEqual(data.flatMap((d) => d.hooks.map((h) => h.trustStatus)), ["trusted"]);
  server.close();
  ok("B1 훅 신뢰");
}

async function appsCheck() {
  assert.deepEqual(parseCodexProbeOutput(await sh(codexProbeScript(HOME))), { servers: null, error: "not-logged-in" });
  ok("C1 앱 확인");
}

async function collect() {
  const channel = new CodexChannel({ bin: "codex", home: HOME, cwd: PROJ, secrets: [], deadline: Date.now() + 60_000 });
  await assert.rejects(channel.open(), { code: "login" });
  assert.equal((await channel.apps(["gmail"])).get("gmail").status, "missing");
  await channel.close();
  ok("D1 직접 수집 — 로그인 없음 · 목록의 모양");
}

await Promise.all([account(), hookTrust(), appsCheck(), collect()]);
console.log(`\n${pass} passed`);
