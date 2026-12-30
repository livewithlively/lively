// 빌린 Codex 로그인으로 도는 위탁의 폴더(#6830) — 구성원의 컴퓨터에서, 그 판만의 폴더(CODEX_HOME)로 돈다.
//    node --test dist/node/codex-run-home.test.js
//  여는 글과 닫는 글을 판의 본체와 같은 순서로 진짜 셸에서 돌리고, 그 사이의 가짜 codex 가 무엇을 보았고 끝난 뒤 무엇이 남았는지로 확인한다. 글귀는 보지 않는다.
//  본체가 이 글을 쓰는 것(끝을 알리기 전에 지우는 것 · 도중에 닫힌 것 · 토큰이 명령줄과 기록에 남지 않는 것)은 agent-jobs/work-runner.test 의 W14 · W26 이 본다.
//  이게 틀리면: 그 컴퓨터의 원래 로그인이 덮이거나, 라이블리 훅이 신뢰를 잃어 기록과 권한 검사 없이 돌거나, 끝난 뒤 토큰이 디스크에 남는다.
//  훅 신뢰가 경로만 바꾼 설정에서 그대로인 것은 진짜 codex-cli 0.180.0 에서 따로 확인했다(2026-12-24).
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { TMUX_PIN, tmuxPinBin } from "../terminal/mux-pin.js";
import { CODEX_LEASE_CAP, declaredCaps, NODE_WS_PATH } from "./protocol.js";
import { codexRunHome, sweepCodexRuns } from "./codex-run-home.js";
import { HEADLESS } from "./headless.js";

const TMP = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "cxrun-")), NONCE = "0123456789abcdef";
after(() => fs.rmSync(TMP, { recursive: true, force: true }));
const AUTH = JSON.stringify({ auth_mode: "chatgpt", tokens: { access_token: "eyJ.borrowed-access-token.sig", refresh_token: "" } }), MINE = '{"tokens":{"access_token":"my-own-token"}}';
const SHELLS = ["/bin/sh", "/bin/dash", "/bin/bash"].filter((s, i, a) => fs.existsSync(s) && a.findIndex((x) => fs.existsSync(x) && fs.realpathSync(x) === fs.realpathSync(s)) === i);

let n = 0;
/** 가짜 codex — 받은 것을 적고, 대화 기록을 하나 남기고, 정한 코드로 끝난다. */
function world(o: { home?: string; task?: string; mine?: boolean; config?: string | null; lease?: boolean; code?: number; body?: string; codexHome?: string } = {}) {
  const root = path.join(TMP, `w${++n}`), home = path.join(root, o.home ?? "home"), dir = o.codexHome ? path.join(root, o.codexHome) : path.join(home, ".codex"), task = path.join(root, o.task ?? "task"), ws = path.join(root, "ws"), saw = path.join(root, "saw");
  for (const d of [home, task, ws, saw]) fs.mkdirSync(d, { recursive: true });
  if (o.mine !== false) {
    for (const d of ["skills/a", "agents", "sessions/2026/12/01", "plugins"]) fs.mkdirSync(path.join(dir, d), { recursive: true });
    for (const [f, v] of [["auth.json", MINE], ["AGENTS.md", "맥락"], ["skills/a/SKILL.md", "스킬"], ["state_5.sqlite", "db"], ["history.jsonl", "h"], ["requirements.toml", "x = 1"], ["sessions/2026/12/01/old.jsonl", "old"], ["config.toml.bak", "낡은 것"]]) fs.writeFileSync(path.join(dir, f!), v!);
    if (o.config !== null) fs.writeFileSync(path.join(dir, "config.toml"), o.config ?? 'model = "x"\n');
  }
  const bin = path.join(root, "codex");
  fs.writeFileSync(bin, `#!/bin/sh
printf '%s\\n' "$@" > "${saw}/argv"; env > "${saw}/env"; cat > "${saw}/prompt"; printf '%s' "$CODEX_HOME" > "${saw}/home"
if [ -n "$CODEX_HOME" ]; then ls -A "$CODEX_HOME" > "${saw}/ls"; cp "$CODEX_HOME/auth.json" "${saw}/auth" 2>/dev/null; cp "$CODEX_HOME/config.toml" "${saw}/config" 2>/dev/null; cat "$CODEX_HOME/AGENTS.md" "$CODEX_HOME/skills/a/SKILL.md" > "${saw}/assets" 2>/dev/null
ls -ld "$CODEX_HOME" "$CODEX_HOME/auth.json" > "${saw}/modes"; mkdir -p "$CODEX_HOME/sessions/2026/12/24"; echo '{"talk":1}' > "$CODEX_HOME/sessions/2026/12/24/rollout 1.jsonl"; fi
echo '{"type":"turn.completed"}'
${o.body ?? ""}
exit ${o.code ?? 0}
`); fs.chmodSync(bin, 0o755);
  const lease = path.join(task, "login"); if (o.lease !== false) fs.writeFileSync(lease, AUTH, { mode: 0o600 });
  const env = { PATH: process.env.PATH, HOME: home, ...(o.codexHome ? { CODEX_HOME: dir } : {}) }, read = (f: string): string => { try { return fs.readFileSync(path.join(saw, f), "utf8"); } catch { return ""; } };
  const runs = path.join(home, ".lively", "codex-run"), { open, close } = codexRunHome(NONCE), said = { err: "" };
  /** 판의 본체(agent-jobs/work-runner)의 순서 — 여는 글, 하네스, 닫는 글. 하네스의 끝 코드를 준다. 폴더를 열지 못했으면 «열지 못함» 이고 하네스를 띄우지 않는다. */
  const run = (sh = "/bin/sh"): string => {
    const opened = spawnSync(sh, ["-c", open], { env: { ...env, LV_LOGIN: lease }, encoding: "utf8", timeout: 60_000 }), [ch, src] = opened.stdout.split("\n"); said.err = opened.stderr;
    if (opened.status !== 0 || !ch) return "열지 못함";
    const r = spawnSync(bin, HEADLESS.codex!.argv(["--model", "m"], "", ""), { env: { ...env, CODEX_HOME: ch }, cwd: ws, input: "할 일", encoding: "utf8", timeout: 60_000 }); said.err += r.stderr;
    const closed = spawnSync(sh, ["-c", close], { env: { ...env, LV_CH: ch, LV_SRC: src ?? "" }, encoding: "utf8", timeout: 60_000 }); said.err += closed.stderr;
    return String(r.status);
  };
  return { root, home, dir, task, runs, lease, read, said, run, left: () => (fs.existsSync(runs) ? fs.readdirSync(runs) : []) };
}
/** 폴더 안의 모든 파일과 내용 — 바뀌었는지 볼 때. */
const print = (d: string): string => fs.readdirSync(d, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)).sort().map((p) => `${path.relative(d, p)}=${fs.readFileSync(p, "utf8")}`).join("\n");

for (const sh of SHELLS) {
  test(`C1 · C3 ★ [${sh}] 그 판만의 폴더에서 빌린 로그인으로 돈다 — 원래 폴더는 대화 기록 하나가 는 것 말고 그대로다`, () => {
    const w = world({ code: 7 }), before = print(w.dir);
    assert.equal(w.run(sh), "7", w.said.err); assert.equal(w.read("auth"), AUTH); assert.equal(w.read("prompt"), "할 일");
    assert.ok(w.read("home").startsWith(fs.realpathSync(w.home) + path.sep) && !w.read("home").startsWith(w.dir), w.read("home"));
    const talk = path.join(w.dir, "sessions/2026/12/24/rollout 1.jsonl"); assert.equal(fs.readFileSync(talk, "utf8"), '{"talk":1}\n'); fs.rmSync(path.dirname(talk), { recursive: true }); assert.equal(print(w.dir), before);
    assert.deepEqual(w.left(), []); assert.ok(!fs.existsSync(w.lease));
  });
  test(`C13 [${sh}] 홈과 작업 폴더의 경로에 공백 · 한글 · 따옴표가 있어도 된다`, () => { const w = world({ home: "내 홈 o'brien", task: "일 o'brien" }); assert.equal(w.run(sh), "0", w.said.err); assert.equal(w.read("auth"), AUTH); assert.equal(w.read("assets"), "맥락스킬"); assert.deepEqual(w.left(), []); });
}

test("C2 ★ 폴더와 받은 로그인은 그 계정만 읽는다", () => {
  const w = world(); assert.equal(w.run(), "0"); assert.match(w.read("modes"), /^drwx------[\s\S]*\n-rw-------/);
});

test("C4 ★ 설정은 베껴 쓰되 훅 신뢰의 경로만 새 폴더로 바꾼다 — 적힌 경로와 진짜 경로 둘 다", () => {
  const w = world(), real = path.join(w.root, "진짜"); fs.renameSync(w.dir, real); fs.symlinkSync(real, w.dir);
  const conf = `model = "x"\n[hooks.state."${w.dir}/config.toml:session_start:0:0"]\ntrusted_hash = "sha256:a"\n[hooks.state."${real}/config.toml:stop:0:0"]\ntrusted_hash = "sha256:b"\n[hooks.state."${w.dir}-other/config.toml:stop:0:0"]\ntrusted_hash = "sha256:c"\n[projects."${w.dir}/x"]\ntrust_level = "trusted"\n# [hooks.state."${w.dir}/config.toml:x"]\n`;
  fs.writeFileSync(path.join(real, "config.toml"), conf); assert.equal(w.run(), "0", w.said.err); const at = w.read("home");
  assert.equal(w.read("config"), conf.replace(`"${w.dir}/config.toml:session_start`, `"${at}/config.toml:session_start`).replace(`"${real}/config.toml:stop`, `"${at}/config.toml:stop`)); assert.equal(fs.readFileSync(path.join(real, "config.toml"), "utf8"), conf);
});

test("C5 원래 폴더가 없어도 뜬다", () => { const w = world({ mine: false }); assert.equal(w.run(), "0", w.said.err); assert.equal(w.read("auth"), AUTH); assert.deepEqual(w.left(), []); assert.ok(!fs.existsSync(w.dir)); });
test("C6 설정 파일이 없어도 뜬다", () => { const w = world({ config: null }); assert.equal(w.run(), "0", w.said.err); assert.equal(w.read("config"), ""); assert.equal(w.read("assets"), "맥락스킬"); });
test("C7 ★ 받은 로그인 파일이 없으면 codex 를 띄우지 않는다 — 원래 로그인으로 돌지 않고, 까닭이 남는다", () => {
  const w = world({ lease: false }); assert.equal(w.run(), "열지 못함"); assert.equal(w.read("argv"), ""); assert.notEqual(w.said.err.trim(), ""); assert.deepEqual(w.left(), []);
});
test("C8 ★ 하루 넘게 남은 폴더는 치우고, 지금 도는 다른 판의 것은 두고, 그 밖의 파일도 두고 간다", () => {
  const w = world(), old = path.join(w.runs, "dead"), live = path.join(w.runs, "live"), was = new Date(Date.now() - 25 * 3_600_000), soon = new Date(Date.now() - 23 * 3_600_000);
  for (const d of [old, live]) { fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, "auth.json"), "x"); } fs.utimesSync(old, was, was); fs.utimesSync(live, soon, soon);
  assert.equal(w.run(), "0"); assert.deepEqual(w.left(), ["live"]);
});
test("C12 ★ 원래 폴더의 로그인 · 상태 · 대화는 이 판에 보이지 않고, 지침 · 스킬은 보인다", () => {
  const w = world(); w.run(); const ls = w.read("ls").split("\n");
  for (const x of ["state_5.sqlite", "history.jsonl", "sessions", "config.toml.bak"]) assert.ok(!ls.includes(x), x);
  for (const x of ["AGENTS.md", "skills", "agents", "plugins", "requirements.toml", "config.toml", "auth.json"]) assert.ok(ls.includes(x), x); assert.equal(w.read("assets"), "맥락스킬");
});
test("C14 ★ 여럿이 쓰는 컴퓨터처럼 CODEX_HOME 이 따로 정해져 있으면 그 폴더의 것을 잇는다", () => {
  const w = world({ codexHome: "members/kim/codex" }); assert.equal(w.run(), "0", w.said.err); assert.equal(w.read("assets"), "맥락스킬"); assert.notEqual(w.read("home"), w.dir); assert.equal(fs.readFileSync(path.join(w.dir, "auth.json"), "utf8"), MINE);
  assert.ok(fs.existsSync(path.join(w.dir, "sessions/2026/12/24/rollout 1.jsonl")));
});
test("C15 ★ 다른 서비스(MCP)의 로그인은 원래 폴더와 같은 파일이다 — 이 판이 갱신하면 원래 자리에도 남고, 링크가 아니라 Codex 가 쓸 수 있다", () => {
  const seen = 'ls -ld "$CODEX_HOME/.credentials.json" > "$0.mcp"; cat "$CODEX_HOME/.credentials.json" >> "$0.mcp"';
  for (const swap of ['printf new > "$CODEX_HOME/.credentials.json"', 'printf new > "$CODEX_HOME/t" && mv "$CODEX_HOME/t" "$CODEX_HOME/.credentials.json"']) {
    const w = world({ body: `${seen}; ${swap}` }), f = path.join(w.dir, ".credentials.json"); fs.writeFileSync(f, "old", { mode: 0o600 }); assert.equal(w.run(), "0");
    assert.match(fs.readFileSync(path.join(w.root, "codex.mcp"), "utf8"), /^-rw-------[^\n]*\nold$/); assert.equal(fs.readFileSync(f, "utf8"), "new", swap); assert.equal(fs.statSync(f).mode & 0o777, 0o600); assert.deepEqual(w.left(), []);
  }
  const w = world(); w.run(); assert.ok(!fs.existsSync(path.join(w.dir, ".credentials.json")));
});
test("C16 ★ 그 사이 사람의 세션이 다른 서비스의 로그인을 새로 받았으면 이 판의 것으로 덮지 않는다", () => {
  for (const mine of ["", 'printf run > "$CODEX_HOME/t" && mv "$CODEX_HOME/t" "$CODEX_HOME/.credentials.json"; ']) {
    const w = world({ body: `${mine}printf person > "$HOME/.codex/t" && mv "$HOME/.codex/t" "$HOME/.codex/.credentials.json"` }), f = path.join(w.dir, ".credentials.json"); fs.writeFileSync(f, "old", { mode: 0o600 }); assert.equal(w.run(), "0"); assert.equal(fs.readFileSync(f, "utf8"), "person", mine);
  }
});

test("C18 ★ 강제로 끝난 판이 남긴 폴더는 하루가 지나면 치운다 — 도는 판의 것과 그 밖의 것은 두고, 링크를 따라가 지우지 않는다", async () => {
  const home = path.join(TMP, "sweep"), runs = path.join(home, ".lively", "codex-run"), away = path.join(TMP, "sweep-away"), at = (d: string, h: number) => { const t = new Date(Date.now() - h * 3_600_000); fs.utimesSync(d, t, t); };
  assert.equal(await sweepCodexRuns(home), 0, "폴더가 없으면 할 일이 없다"); assert.ok(!fs.existsSync(home));
  for (const d of [path.join(runs, "old"), path.join(runs, "running"), away]) { fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, "auth.json"), "x"); }
  fs.writeFileSync(path.join(runs, "note"), "x"); at(path.join(runs, "note"), 48); at(path.join(runs, "old"), 24.1); at(path.join(runs, "running"), 23.9); at(away, 48); fs.symlinkSync(away, path.join(runs, "link"));
  assert.equal(await sweepCodexRuns(home), 1); assert.deepEqual(fs.readdirSync(runs).sort(), ["link", "note", "running"]); assert.ok(fs.existsSync(path.join(away, "auth.json")));
});

test("C19 ★ 셀프호스팅의 게이트웨이도 켤 때 치운다 — 중앙에서 돈 위탁의 폴더는 게이트웨이의 홈에 있다", { timeout: 90_000 }, async () => {
  const home = path.join(TMP, "gateway"), old = path.join(home, ".lively", "codex-run", "old"), t = new Date(Date.now() - 48 * 3_600_000); fs.mkdirSync(old, { recursive: true }); fs.utimesSync(old, t, t);
  const p = spawn(process.execPath, ["--input-type=module", "-e", `(await import(${JSON.stringify(new URL("./task-scheduler.js", import.meta.url).href)})).startTaskScheduler(); setInterval(() => {}, 1000)`], { env: { PATH: process.env.PATH, HOME: home }, stdio: "ignore" });
  for (let i = 0; i < 300 && fs.existsSync(old) && p.exitCode === null; i++) await new Promise((ok) => setTimeout(ok, 200));
  p.kill("SIGKILL"); assert.ok(!fs.existsSync(old), `게이트웨이의 끝 코드 ${p.exitCode}`);
});

test("D1 빌린 Codex 로그인을 다룰 줄 안다는 표시 — 위탁을 받는 컴퓨터만 알린다. 게스트와 윈도우는 뺀다", () => {
  assert.deepEqual(declaredCaps(["list", "runWork"], ["action:x@1"], "darwin"), ["list", "runWork", "action:x@1", CODEX_LEASE_CAP]);
  assert.deepEqual(declaredCaps(["list"], ["action:x@1"], "linux"), ["list", "action:x@1"]); assert.deepEqual(declaredCaps(["runWork"], [], "win32"), ["runWork"]);
});

const BUNDLE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "node-agent", "agent.mjs");
test("D2 ★ [진짜 노드 프로그램] 붙으면 그 표시를 알리고, 강제로 끝난 판이 남긴 폴더는 다음 위탁이 오지 않아도 치운다", { skip: !fs.existsSync(BUNDLE) && "노드 번들 미빌드", timeout: 90_000 }, async () => {
  const root = path.join(TMP, "agent"), home = path.join(root, "home"), shared = path.join(root, "shared"), sock = path.join(root, "sock"), tmux = tmuxPinBin(home); for (const d of [home, shared, sock, path.dirname(tmux)]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(tmux, `#!/bin/sh\ncase "$1" in -V) echo "tmux ${TMUX_PIN.version}"; exit 0;; esac\necho "no server running" >&2; exit 1\n`, { mode: 0o755 });
  const runs = path.join(home, ".lively", "codex-run"), was = new Date(Date.now() - 25 * 3_600_000); for (const d of ["dead", "live"]) { fs.mkdirSync(path.join(runs, d), { recursive: true }); fs.writeFileSync(path.join(runs, d, "auth.json"), "x"); } fs.utimesSync(path.join(runs, "dead"), was, was);
  const wss = new WebSocketServer({ port: 0, path: NODE_WS_PATH }), got: Record<string, unknown>[] = []; await new Promise((ok) => wss.once("listening", ok));
  wss.on("connection", (ws) => ws.on("message", (raw, binary) => { if (!binary) got.push(JSON.parse(String(raw)) as Record<string, unknown>); }));
  const agent = spawn(process.execPath, [BUNDLE], { stdio: "ignore", env: { PATH: "/usr/bin:/bin", HOME: home, LIVELY_CODEX_AUTO_UPDATE: "0", TMUX_TMPDIR: sock, TERMINAL_ROOT_SHARED: shared, LIVELY_GATEWAY_URL: `http://127.0.0.1:${(wss.address() as { port: number }).port}`, LIVELY_NODE_TOKEN: "lvk_test", LIVELY_NODE_ID: "t6830" } });
  try {
    const hello = (): string[] | undefined => got.find((m) => m.t === "hello")?.caps as string[] | undefined;
    for (let i = 0; i < 700 && !(hello() && fs.readdirSync(runs).length === 1); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(hello()?.includes(CODEX_LEASE_CAP), JSON.stringify(got).slice(0, 1500)); assert.ok(!hello()!.includes("runTask")); assert.deepEqual(fs.readdirSync(runs), ["live"]);
  } finally { agent.kill("SIGKILL"); wss.close(); for (const c of wss.clients) c.terminate(); }
});
